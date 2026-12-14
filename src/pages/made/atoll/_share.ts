import { applyMove, compareRuns, createGameState, getLegalMoves, toggleWindGust } from "./_engine";
import { generateDailyBoard, generatePracticeBoard } from "./_generator";
import { fnv1aHash, parseUtcDateMs, REEF_CONDITION_LIST, REEF_CONDITIONS } from "./_prng";
import {
  TOTAL_CELLS,
  type BoardCell,
  type CellKind,
  type GameState,
  type GhostRun,
  type PlannedMove,
  type ReefConditionId,
  type SavedDailyAttempt,
} from "./_types";

export const DEFAULT_ATOLL_URL = "https://rowan.fyi/made/atoll/";

const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const VALID_CONDITION_IDS = new Set<string>(Object.keys(REEF_CONDITIONS));

export interface ShareReceiptOptions {
  shareUrl?: string;
  tryNumber?: number;
  totalTries?: number;
  attempts?: readonly SavedDailyAttempt[];
}

export interface SharePayloadParts {
  title: string;
  textWithoutUrl: string;
  fullText: string;
  shareUrl: string;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".localhost")
  );
}

function cleanShareableHttpUrl(candidate: string | undefined): string | null {
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (isLoopbackHost(parsed.hostname)) {
      return null;
    }
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Resolves a clean canonical HTTPS/HTTP game URL, rejecting blob:, data:, file:, and loopback dev origins.
 */
export function resolveShareBaseUrl(rawHref: string, canonicalHref?: string): string {
  return cleanShareableHttpUrl(rawHref) ?? cleanShareableHttpUrl(canonicalHref) ?? DEFAULT_ATOLL_URL;
}

function symbolForCellKind(kind: CellKind): string {
  switch (kind) {
    case "pier":
      return "🚤";
    case "raft":
      return "🪵";
    case "pearl":
      return "⚪";
    case "gem":
      return "💎";
    case "beacon":
      return "⚡";
    case "stone":
    case "start":
    case "water":
      return "●";
  }
}

/**
 * Formats an emoji trail representing cell types visited, Wind Gusts triggered, and any stranded termination.
 */
export function formatAttemptTrail(
  cells: readonly BoardCell[],
  moves: readonly PlannedMove[],
  status: "escaped" | "stranded" | "playing",
): string {
  const trailParts: string[] = [];
  for (const step of moves) {
    const cell = cells.at(step.to);
    const sym = cell ? symbolForCellKind(cell.kind) : "●";
    trailParts.push(step.usedGust ? `🌬️${sym}` : sym);
  }
  if (status === "stranded") {
    trailParts.push("🌊");
  }
  return trailParts.join("─");
}

export const BLUESKY_MAX_GRAPHEMES = 300;
const TARGET_SHARE_GRAPHEMES = 290;
const FALLBACK_URL_GRAPHEME_RESERVE = 88;

/**
 * Counts Unicode grapheme clusters (matching Bluesky's 300-grapheme post limit).
 */
export function countGraphemes(text: string): number {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    let count = 0;
    for (const seg of segmenter.segment(text)) {
      if (seg.segment.length > 0) count += 1;
    }
    return count;
  }
  return [...text].length;
}

function buildReceiptHeadline(headerPrefix: string, state: GameState): string {
  const scoreStr = state.finalScore.toLocaleString("en-US");
  const maxStr = state.board.solution.maxScore.toLocaleString("en-US");
  const pct = state.efficiencyPct;

  if (state.status === "stranded") {
    return state.finalScore <= 0
      ? `🌊 ${headerPrefix} — Stranded empty-handed!`
      : `🌊 ${headerPrefix} — Stranded! ${scoreStr}/${maxStr} pts salvaged (${pct}%).`;
  }
  if (pct >= 100) {
    return `🚤 ${headerPrefix} — Perfect ${scoreStr}/${maxStr} Reef Max!`;
  }
  if (pct >= 80) {
    return `🚤 ${headerPrefix} — Escaped with ${scoreStr}/${maxStr} pts (${pct}%)!`;
  }
  if (pct >= 45) {
    return `🚤 ${headerPrefix} — Made it out with ${scoreStr}/${maxStr} pts (${pct}%)!`;
  }
  return `🚤 ${headerPrefix} — Escaped alive with ${scoreStr}/${maxStr} pts (${pct}%).`;
}

function formatTryPhrase(tryNumber: number, totalTries: number): string {
  if (totalTries <= 1 && tryNumber <= 1) return "on my 1st try";
  if (tryNumber === totalTries) return `in ${totalTries} tries`;
  return `on try #${tryNumber}/${totalTries}`;
}

function buildCompactTriesArc(attempts: readonly SavedDailyAttempt[] | undefined): string {
  if (!attempts || attempts.length <= 1) return "";
  let best = attempts.at(0);
  for (const item of attempts) {
    if (!best || compareRuns(item, best) > 0) {
      best = item;
    }
  }
  const shown = attempts.length > 4 ? attempts.slice(-4) : attempts;
  const prefix = attempts.length > 4 ? "…" : "";
  const parts = shown.map((a) => {
    const icon = a.status === "escaped" ? "🚤" : "🌊";
    const isBest = best !== undefined && a.tryNumber === best.tryNumber;
    return `${icon}${a.finalScore.toLocaleString("en-US")}${isBest ? "★" : ""}`;
  });
  return `${prefix}${parts.join("→")}`;
}

function buildReceiptDetailLine(state: GameState, tryNumber: number, totalTries: number, arc: string): string {
  const reefName = state.board.condition.name;
  const maxStr = state.board.solution.maxScore.toLocaleString("en-US");
  const hops = state.moves.length;
  const hopsLabel = hops === 1 ? "1 hop" : `${hops} hops`;
  const tryPhrase = formatTryPhrase(tryNumber, totalTries);
  const arcSuffix = arc ? ` (${arc})` : "";

  if (state.status === "stranded") {
    return state.finalScore <= 0
      ? `Boxed in on ${reefName} after ${hopsLabel} (${tryPhrase} · Max ${maxStr})${arcSuffix}.`
      : `Ran out of hops in ${reefName} after ${hopsLabel} (${tryPhrase})${arcSuffix}.`;
  }
  if (state.efficiencyPct >= 100) {
    return `Cleared ${reefName} in ${hopsLabel} ${tryPhrase}${arcSuffix}.`;
  }
  return `Docked in ${reefName} in ${hopsLabel} ${tryPhrase}${arcSuffix}.`;
}

function buildReceiptChallengeLine(state: GameState, totalTries: number): string {
  const scoreStr = state.finalScore.toLocaleString("en-US");
  const hops = state.moves.length;

  if (state.status === "stranded") {
    return state.finalScore > 0 ? `Can you reach a pier & beat ${scoreStr}?` : "Can you make it out to a pier?";
  }
  if (state.efficiencyPct >= 100) {
    return totalTries > 1
      ? `Can you hit Reef Max in fewer tries or under ${hops} hops?`
      : `Think you can match Reef Max in under ${hops} hops?`;
  }
  if (state.efficiencyPct >= 80) {
    return `Can you beat ${scoreStr}—or crack 100% Reef Max?`;
  }
  if (state.efficiencyPct >= 45) {
    return `Greedier routes sink fast—can you beat ${scoreStr}?`;
  }
  return `Dare to push deeper & beat ${scoreStr} without sinking?`;
}

function assembleReceiptLines(
  headline: string,
  detail: string,
  trail: string,
  challenge: string,
  shareUrl?: string,
): string {
  const lines = [headline, detail, `🧭 ${trail}`, challenge];
  if (shareUrl) {
    lines.push(shareUrl);
  }
  return lines.join("\n");
}

function condenseTrail(trail: string, headCount: number, tailCount: number): string {
  const segments = trail.split("─");
  if (segments.length <= headCount + tailCount + 1) {
    return trail;
  }
  return `${segments.slice(0, headCount).join("─")}─…─${segments.slice(-tailCount).join("─")}`;
}

/**
 * Formats a concise, Bluesky-safe social hook highlighting escape/stranded fate, score quality, and challenge link.
 */
export function formatShareReceipt(state: GameState, options: ShareReceiptOptions = {}): string {
  const { shareUrl, tryNumber = 1, totalTries = Math.max(1, tryNumber), attempts } = options;
  const headerPrefix = state.board.mode === "daily" ? `ATOLL #${state.board.puzzleNumber ?? 1}` : "ATOLL Practice";
  const headline = buildReceiptHeadline(headerPrefix, state);
  const fullTrail = formatAttemptTrail(state.board.cells, state.moves, state.status);
  const challenge = buildReceiptChallengeLine(state, totalTries);
  const urlBudgetCost = shareUrl ? countGraphemes(shareUrl) + 1 : FALLBACK_URL_GRAPHEME_RESERVE;
  const textBudget = Math.max(80, TARGET_SHARE_GRAPHEMES - urlBudgetCost);

  const arc = buildCompactTriesArc(attempts);
  const detailWithArc = buildReceiptDetailLine(state, tryNumber, totalTries, arc);
  const detailNoArc = buildReceiptDetailLine(state, tryNumber, totalTries, "");

  const withArcBody = assembleReceiptLines(headline, detailWithArc, fullTrail, challenge);
  const chosenDetail = arc && countGraphemes(withArcBody) <= textBudget ? detailWithArc : detailNoArc;

  let chosenTrail = fullTrail;
  for (const [headCount, tailCount] of [
    [4, 2],
    [3, 2],
    [2, 1],
    [1, 1],
  ] as const) {
    const candidateBody = assembleReceiptLines(headline, chosenDetail, chosenTrail, challenge);
    if (countGraphemes(candidateBody) <= textBudget) {
      break;
    }
    chosenTrail = condenseTrail(fullTrail, headCount, tailCount);
  }

  return assembleReceiptLines(headline, chosenDetail, chosenTrail, challenge, shareUrl);
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  let encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
  while (encoded.endsWith("=")) {
    encoded = encoded.slice(0, -1);
  }
  return encoded;
}

function fromBase64Url(token: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    return null;
  }
  const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((token.length + 3) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes.fill(binary.charCodeAt(i), i, i + 1);
    }
    const decoded = new TextDecoder().decode(bytes);
    return toBase64Url(decoded) === token ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Encodes a completed run plus try metadata into a compact tamper-evident ghost token (`v5_` for daily, `v4` for practice).
 */
export function encodeGhostRun(state: GameState, tryNumber = 1, totalTries = Math.max(1, tryNumber)): string {
  if (state.status === "playing" || state.moves.length === 0) {
    return "";
  }

  const safeTry = Math.max(1, Math.min(999, Math.trunc(tryNumber)));
  const safeTotal = Math.max(safeTry, Math.min(999, Math.trunc(totalTries)));

  let encodedMoves = "";
  for (const step of state.moves) {
    const cellChar = BASE62_ALPHABET.charAt(step.to);
    if (!cellChar) return "";
    encodedMoves += `${cellChar}${step.usedGust ? "1" : "0"}`;
  }

  if (state.board.mode === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(state.board.seedKey)) {
    const compactDate = state.board.seedKey.replace(/-/g, "");
    const condIdx = REEF_CONDITION_LIST.findIndex((c) => c.id === state.board.condition.id);
    if (condIdx >= 0) {
      const body = `v5_${compactDate}_${condIdx}_${safeTry}_${safeTotal}_${encodedMoves}`;
      const tag = (fnv1aHash(body) & 0xffff).toString(16).padStart(4, "0");
      return `${body}_${tag}`;
    }
  }

  const modeChar = state.board.mode === "daily" ? "D" : "P";
  const safeSeed = state.board.seedKey.replace(/\|/g, "_");
  const body = `v4|${modeChar}|${safeSeed}|${state.board.condition.id}|${safeTry}|${safeTotal}|${encodedMoves}`;
  const tag = (fnv1aHash(body) & 0xffff).toString(16).padStart(4, "0");
  return toBase64Url(`${body}|${tag}`);
}

function parseEncodedMoves(encoded: string): PlannedMove[] | null {
  if (encoded.length === 0 || encoded.length % 2 !== 0) {
    return null;
  }
  const moves: PlannedMove[] = [];
  for (let i = 0; i < encoded.length; i += 2) {
    const idx = BASE62_ALPHABET.indexOf(encoded.charAt(i));
    const flag = encoded.charAt(i + 1);
    if (idx < 0 || idx >= TOTAL_CELLS || (flag !== "0" && flag !== "1")) {
      return null;
    }
    moves.push({ to: idx, usedGust: flag === "1" });
  }
  return moves;
}

function parseTryCounts(rawTry: string, rawTotal: string): { tryNumber: number; totalTries: number } | null {
  if (!/^\d+$/.test(rawTry) || !/^\d+$/.test(rawTotal)) {
    return null;
  }
  const tryNumber = Number(rawTry);
  const totalTries = Number(rawTotal);
  if (tryNumber < 1 || totalTries < tryNumber || totalTries > 999) {
    return null;
  }
  return { tryNumber, totalTries };
}

function replayAndVerifyGhostMoves(
  board: ReturnType<typeof generateDailyBoard>,
  moves: readonly PlannedMove[],
): GameState | null {
  let sim = createGameState(board);
  for (const step of moves) {
    if (sim.status !== "playing") return null;
    if (step.usedGust && !sim.gustArmed) {
      sim = toggleWindGust(sim);
    }
    if (step.usedGust && !sim.gustArmed) {
      return null;
    }
    const legal = getLegalMoves(sim).some((move) => move.to === step.to && move.usedGust === step.usedGust);
    if (!legal) return null;
    const nextSim = applyMove(sim, step.to);
    if (nextSim === sim || nextSim.moves.at(-1)?.usedGust !== step.usedGust) {
      return null;
    }
    sim = nextSim;
  }

  return sim.status === "escaped" || sim.status === "stranded" ? sim : null;
}

function decodeV5DailyGhostRun(token: string): GhostRun | null {
  const match = /^v5_(\d{4})(\d{2})(\d{2})_([0-6])_(\d{1,3})_(\d{1,3})_([0-9A-Za-z]+)_([0-9a-f]{4})$/.exec(token);
  if (!match) return null;

  const [, yr, mo, dy, condIdxStr, rawTry, rawTotal, encodedMoves, tag] = match;
  const seedKey = `${yr}-${mo}-${dy}`;
  if (parseUtcDateMs(seedKey) === null) return null;

  const counts = parseTryCounts(rawTry, rawTotal);
  if (!counts) return null;

  const conditionSpec = REEF_CONDITION_LIST.at(Number(condIdxStr));
  if (!conditionSpec) return null;

  const compactDate = `${yr}${mo}${dy}`;
  const body = `v5_${compactDate}_${condIdxStr}_${rawTry}_${rawTotal}_${encodedMoves}`;
  const expectedTag = (fnv1aHash(body) & 0xffff).toString(16).padStart(4, "0");
  if (tag !== expectedTag) return null;

  const moves = parseEncodedMoves(encodedMoves);
  if (!moves) return null;

  const board = generateDailyBoard(seedKey);
  if (board.condition.id !== conditionSpec.id) return null;

  const sim = replayAndVerifyGhostMoves(board, moves);
  if (!sim || (sim.status !== "escaped" && sim.status !== "stranded")) {
    return null;
  }

  return {
    mode: "daily",
    seedKey,
    conditionId: conditionSpec.id,
    moves,
    finalScore: sim.finalScore,
    hops: sim.moves.length,
    tryNumber: counts.tryNumber,
    totalTries: counts.totalTries,
    status: sim.status,
  };
}

function decodeV4GhostRun(token: string): GhostRun | null {
  const decoded = fromBase64Url(token);
  if (!decoded) return null;

  const parts = decoded.split("|");
  if (parts.length !== 8) return null;

  const [version, modeChar, seedKey, rawConditionId, rawTry, rawTotal, encodedMoves, tag] = parts;
  if (
    version !== "v4" ||
    (modeChar !== "D" && modeChar !== "P") ||
    !seedKey ||
    !VALID_CONDITION_IDS.has(rawConditionId)
  ) {
    return null;
  }
  const conditionId = rawConditionId as ReefConditionId;
  const counts = parseTryCounts(rawTry, rawTotal);
  if (!counts) return null;

  const body = `${version}|${modeChar}|${seedKey}|${conditionId}|${rawTry}|${rawTotal}|${encodedMoves}`;
  const expectedTag = (fnv1aHash(body) & 0xffff).toString(16).padStart(4, "0");
  if (tag !== expectedTag) {
    return null;
  }

  const moves = parseEncodedMoves(encodedMoves);
  if (!moves) return null;

  const mode = modeChar === "D" ? "daily" : "practice";
  const board = mode === "daily" ? generateDailyBoard(seedKey) : generatePracticeBoard(seedKey, conditionId);
  if (mode === "daily" && board.condition.id !== conditionId) {
    return null;
  }

  const sim = replayAndVerifyGhostMoves(board, moves);
  if (!sim || (sim.status !== "escaped" && sim.status !== "stranded")) {
    return null;
  }

  return {
    mode,
    seedKey,
    conditionId,
    moves,
    finalScore: sim.finalScore,
    hops: sim.moves.length,
    tryNumber: counts.tryNumber,
    totalTries: counts.totalTries,
    status: sim.status,
  };
}

/**
 * Decodes a v5 daily or legacy v4 ghost token, validates its integrity tag, and replays every hop through the engine.
 */
export function decodeAndVerifyGhostRun(token: string): GhostRun | null {
  if (token.startsWith("v5_")) {
    return decodeV5DailyGhostRun(token);
  }
  return decodeV4GhostRun(token);
}

/**
 * Extracts a `#vs=...` ghost token from a URL hash string.
 */
export function extractGhostTokenFromHash(hash: string): string | null {
  const trimmed = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!trimmed) return null;
  const params = new URLSearchParams(trimmed);
  const vs = params.get("vs");
  return vs && vs.length > 0 ? vs : null;
}

/**
 * Builds a canonical share URL embedding the player's ghost challenge token in `#vs=`.
 */
export function buildGhostChallengeUrl(
  baseHref: string,
  state: GameState,
  tryNumber = 1,
  totalTries = Math.max(1, tryNumber),
  canonicalHref?: string,
): string {
  const cleanBase = resolveShareBaseUrl(baseHref, canonicalHref);
  const token = encodeGhostRun(state, tryNumber, totalTries);
  if (!token) return cleanBase;
  const url = new URL(cleanBase);
  url.hash = `vs=${token}`;
  return url.toString();
}

/**
 * Builds clean Web Share and clipboard payload variants without blob/sandbox URLs.
 */
export function buildSharePayload(
  state: GameState,
  options: ShareReceiptOptions & { baseHref: string; canonicalHref?: string },
): SharePayloadParts {
  const { baseHref, canonicalHref, tryNumber = 1, totalTries = Math.max(1, tryNumber), attempts } = options;
  const shareUrl = buildGhostChallengeUrl(baseHref, state, tryNumber, totalTries, canonicalHref);
  const prefix = state.board.mode === "daily" ? `Atoll #${state.board.puzzleNumber ?? 1}` : "Atoll Practice";
  const title = `${prefix} · ${state.board.condition.name}`;
  const textWithoutUrl = formatShareReceipt(state, { tryNumber, totalTries, attempts });
  const fullText = formatShareReceipt(state, { shareUrl, tryNumber, totalTries, attempts });
  return { title, textWithoutUrl, fullText, shareUrl };
}
