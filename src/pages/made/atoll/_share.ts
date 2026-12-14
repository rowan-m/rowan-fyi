import { compareRuns } from "./_engine";
import type { BoardCell, CellKind, GameState, Route, SavedDailyAttempt } from "./_types";

export const ATOLL_URL = "https://rowan.fyi/made/atoll/";

const SCORE_FORMATTER = new Intl.NumberFormat("en-US");
export const formatScore = (value: number): string => SCORE_FORMATTER.format(value);

const TRAIL_SYMBOLS = new Map<CellKind | undefined, string>([
  ["pier", "🚤"],
  ["raft", "🪵"],
  ["pearl", "⚪"],
  ["gem", "💎"],
  ["beacon", "⚡"],
]);
const MAX_TRAIL_STEPS = 12;

/**
 * Formats an emoji trail of the tiles visited (condensed for long routes), ending in 🌊 when stranded.
 */
export function formatAttemptTrail(cells: readonly BoardCell[], route: Route, status: GameState["status"]): string {
  const parts = route.map((to) => TRAIL_SYMBOLS.get(cells.at(to)?.kind) ?? "●");
  if (status === "stranded") parts.push("🌊");
  if (parts.length > MAX_TRAIL_STEPS) parts.splice(8, parts.length - 11, "…");
  return parts.join("─");
}

function headline(prefix: string, state: GameState): string {
  const score = `${formatScore(state.finalScore)}/${formatScore(state.board.solution.maxScore)}`;
  const pct = state.efficiencyPct;
  if (state.status === "stranded") {
    return state.finalScore <= 0
      ? `🌊 ${prefix} — Stranded empty-handed!`
      : `🌊 ${prefix} — Stranded! ${score} pts salvaged (${pct}%).`;
  }
  if (pct >= 100) return `🚤 ${prefix} — Perfect ${score} Reef Max!`;
  if (pct >= 80) return `🚤 ${prefix} — Escaped with ${score} pts (${pct}%)!`;
  return `🚤 ${prefix} — Made it out with ${score} pts (${pct}%).`;
}

function triesArc(attempts: readonly SavedDailyAttempt[]): string {
  if (attempts.length <= 1) return "";
  const best = attempts.reduce((a, b) => (compareRuns(b, a) > 0 ? b : a));
  const parts = attempts.slice(-3).map((a) => {
    const icon = a.status === "escaped" ? "🚤" : "🌊";
    return `${icon}${formatScore(a.finalScore)}${a === best ? "★" : ""}`;
  });
  return ` (${attempts.length > 3 ? "…" : ""}${parts.join("→")})`;
}

function detail(state: GameState, tryNumber: number, totalTries: number, arc: string): string {
  const hops = state.moves.length === 1 ? "1 hop" : `${state.moves.length} hops`;
  let tries = `on try #${tryNumber}/${totalTries}`;
  if (totalTries <= 1) tries = "on my 1st try";
  else if (tryNumber === totalTries) tries = `in ${totalTries} tries`;

  if (state.status === "stranded") return `Ran out of hops after ${hops} (${tries})${arc}.`;
  const verb = state.efficiencyPct >= 100 ? "Cleared the lagoon" : "Docked";
  return `${verb} in ${hops} ${tries}${arc}.`;
}

function challenge(state: GameState, totalTries: number): string {
  const score = formatScore(state.finalScore);
  const hops = state.moves.length;
  if (state.status === "stranded") {
    return state.finalScore > 0 ? `Can you reach a pier & beat ${score}?` : "Can you make it out to a pier?";
  }
  if (state.efficiencyPct >= 100) {
    return totalTries > 1
      ? `Can you hit Reef Max in fewer tries or under ${hops} hops?`
      : `Think you can match Reef Max in under ${hops} hops?`;
  }
  if (state.efficiencyPct >= 80) return `Can you beat ${score}—or crack 100% Reef Max?`;
  return `Greedier routes sink fast—can you beat ${score}?`;
}

export interface ShareReceiptOptions {
  tryNumber?: number;
  totalTries?: number;
  attempts?: readonly SavedDailyAttempt[];
}

export const shareTitle = (state: GameState): string =>
  state.board.mode === "daily" ? `Atoll #${state.board.puzzleNumber}` : "Atoll Practice";

/**
 * Formats a short, Bluesky-safe (< 300 graphemes) share post with a hook and the game link.
 */
export function formatShareReceipt(state: GameState, options: ShareReceiptOptions = {}): string {
  const { tryNumber = 1, totalTries = tryNumber, attempts = [] } = options;
  const route = state.moves.map((m) => m.to);
  return [
    headline(shareTitle(state).toUpperCase(), state),
    detail(state, tryNumber, totalTries, triesArc(attempts)),
    `🧭 ${formatAttemptTrail(state.board.cells, route, state.status)}`,
    challenge(state, totalTries),
    ATOLL_URL,
  ].join("\n");
}
