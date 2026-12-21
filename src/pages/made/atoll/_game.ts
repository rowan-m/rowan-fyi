/* ============================================================================
 * Atoll — Core game types, hex geometry, PRNG, engine, DFS solver & sharing
 * ============================================================================ */

export const ROW_SIZES = [4, 5, 6, 7, 6, 5, 4] as const;
export const TOTAL_CELLS = 37;
export const START_INDEX = 18;
export const PIER_INDICES = [0, 3, 33, 36] as const;
export const ATOLL_URL = "https://rowan.fyi/made/atoll/";
export const ATOLL_DESCRIPTION =
  "Sail across a 37-hex lagoon of sinking islets—collect pearls and treasure chests, trigger Tide Beacons, and dock at a corner pier before getting stranded.";
export const SOLVER_MAX_NODES = 250_000;

export const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
export const pluralTries = (n: number): string => (n <= 1 ? "1 try" : `${n} tries`);

export const HEX_DIRECTIONS = [
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, 1],
  [0, -1],
  [0, 1],
] as const;

export type HexDirection = "E" | "W" | "NE" | "SW" | "NW" | "SE";
export type GridArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
export type CellKind = "start" | "pier" | "water" | "stone" | "pearl" | "gem" | "beacon" | "raft";
export type DiveStatus = "playing" | "escaped" | "stranded";

export interface BoardCell {
  index: number;
  q: number;
  r: number;
  row: number;
  col: number;
  kind: CellKind;
  jump: number;
  points: number;
  maxDurability: number;
}

export interface MoveStep {
  from: number;
  to: number;
  pointsEarned: number;
  beaconEarned: boolean;
}

export interface BoardSolution {
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: number[];
  escapeRouteCount: number;
}

export interface GeneratedBoard {
  seedKey: string;
  mode: "daily" | "practice";
  puzzleNumber: number | null;
  dateStr: string;
  cells: BoardCell[];
  solution: BoardSolution;
}

export interface GameState {
  board: GeneratedBoard;
  currentIndex: number;
  durability: number[];
  collected: boolean[];
  moves: MoveStep[];
  rawPoints: number;
  beaconsHit: number;
  status: DiveStatus;
  finalScore: number;
  efficiencyPct: number;
}

export interface SavedDailyAttempt {
  moves: number[];
  finalScore: number;
  hops: number;
  tryNumber: number;
  efficiencyPct: number;
  status: "escaped" | "stranded";
}

export interface SavedDailyRun {
  attempts: SavedDailyAttempt[];
  activeMoves: number[];
}

export interface StoredStats {
  played: number;
  escaped: number;
  currentStreak: number;
  bestScore: number;
  lastCompletedDate: string | null;
  dailyRuns: Record<string, SavedDailyRun>;
}

export const CELL_POINTS: ReadonlyMap<CellKind, number> = new Map<CellKind, number>([
  ["beacon", 50],
  ["pearl", 60],
  ["gem", 150],
]);

/* ---------- Hex geometry ---------- */

const HEX_KEY_MAP = new Map<string, number>();
export const HEX_COORDS: readonly Pick<BoardCell, "index" | "q" | "r" | "row" | "col">[] = (() => {
  const coords: Pick<BoardCell, "index" | "q" | "r" | "row" | "col">[] = [];
  for (let row = 0, index = 0; row < ROW_SIZES.length; row++) {
    const r = row - 3;
    for (let col = 0, q = Math.max(-3, -3 - r); q <= Math.min(3, 3 - r); q++, col++, index++) {
      HEX_KEY_MAP.set(`${q},${r}`, index);
      coords.push({ index, q, r, row, col });
    }
  }
  return coords;
})();

export const axialToIndex = (q: number, r: number): number | undefined => HEX_KEY_MAP.get(`${q},${r}`);

export function hexDistance(fromIndex: number, toIndex: number): number {
  const a = HEX_COORDS.at(fromIndex);
  const b = HEX_COORDS.at(toIndex);
  if (!a || !b) return 0;
  const dq = b.q - a.q;
  const dr = b.r - a.r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

export function hexDirection(fromIndex: number, toIndex: number): HexDirection | null {
  const a = HEX_COORDS.at(fromIndex);
  const b = HEX_COORDS.at(toIndex);
  if (!a || !b) return null;
  const dq = b.q - a.q;
  const dr = b.r - a.r;
  if (dq === 0 && dr === 0) return null;
  if (dr === 0) return dq > 0 ? "E" : "W";
  if (dq === 0) return dr > 0 ? "SE" : "NW";
  if (dq + dr === 0) return dq > 0 ? "NE" : "SW";
  return null;
}

export function findAdjacentHexIndex(fromIndex: number, key: GridArrowKey): number | null {
  const cell = HEX_COORDS.at(fromIndex);
  if (!cell) return null;
  if (key === "ArrowLeft") return axialToIndex(cell.q - 1, cell.r) ?? null;
  if (key === "ArrowRight") return axialToIndex(cell.q + 1, cell.r) ?? null;
  const dr = key === "ArrowUp" ? -1 : 1;
  const a = axialToIndex(cell.q, cell.r + dr);
  const b = axialToIndex(cell.q - dr, cell.r + dr);
  if (a !== undefined && b !== undefined) return cell.q + cell.r * 0.5 >= 0 ? b : a;
  return a ?? b ?? null;
}

/* ---------- PRNG & UTC dates ---------- */

const EPOCH_MS = Date.UTC(2026, 11, 1);
const DAY_MS = 86_400_000;

export function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(rng: () => number, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const a = items.at(i) as T;
    const b = items.at(j) as T;
    items.fill(b, i, i + 1);
    items.fill(a, j, j + 1);
  }
  return items;
}

export const formatUtcDate = (date: Date = new Date()): string => date.toISOString().slice(0, 10);

export const getPreviousUtcDate = (dateStr: string): string =>
  formatUtcDate(new Date(Date.parse(`${dateStr}T00:00:00Z`) - DAY_MS));

export const getPuzzleNumber = (dateStr: string): number =>
  Math.max(1, Math.round((Date.parse(`${dateStr}T00:00:00Z`) - EPOCH_MS) / DAY_MS) + 1);

export function formatTimeUntilNextUtcDay(now: Date = new Date()): string {
  const ms = Math.max(0, Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime());
  const totalSec = Math.floor(ms / 1000);
  const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

/* ---------- Game engine ---------- */

export const computeSalvagedScore = (rawPoints: number): number => Math.floor(rawPoints * 0.5);

export const computeEfficiencyPct = (score: number, maxScore: number): number =>
  maxScore > 0 ? Math.min(100, Math.round((score / maxScore) * 100)) : 0;

function findMovesForCell(cells: readonly BoardCell[], durability: readonly number[], index: number): number[] {
  const cell = cells.at(index);
  if (!cell || cell.jump <= 0) return [];
  const moves: number[] = [];
  for (const [dq, dr] of HEX_DIRECTIONS) {
    const to = axialToIndex(cell.q + dq * cell.jump, cell.r + dr * cell.jump);
    if (to !== undefined && (durability.at(to) ?? 0) > 0) moves.push(to);
  }
  return moves;
}

const departDurability = (state: GameState): number[] =>
  state.durability.with(state.currentIndex, Math.max(0, (state.durability.at(state.currentIndex) ?? 0) - 1));

export function createGameState(board: GeneratedBoard): GameState {
  return {
    board,
    currentIndex: START_INDEX,
    durability: board.cells.map((c) => c.maxDurability),
    collected: board.cells.map((c) => c.index === START_INDEX),
    moves: [],
    rawPoints: 0,
    beaconsHit: 0,
    status: "playing",
    finalScore: 0,
    efficiencyPct: 0,
  };
}

export const getLegalMoves = (state: GameState): number[] =>
  state.status === "playing" ? findMovesForCell(state.board.cells, state.durability, state.currentIndex) : [];

export function getScoutMovesFromTile(state: GameState, originIndex: number): number[] {
  if (state.status !== "playing") return [];
  if (originIndex === state.currentIndex) return getLegalMoves(state);
  if ((state.durability.at(originIndex) ?? 0) <= 0) return [];
  return findMovesForCell(state.board.cells, departDurability(state), originIndex);
}

export function applyMove(state: GameState, targetIndex: number): GameState {
  const target = state.board.cells.at(targetIndex);
  if (!target || !getLegalMoves(state).includes(targetIndex)) return state;

  const durability = departDurability(state);
  const firstVisit = !state.collected.at(targetIndex);
  const pointsEarned = firstVisit ? target.points : 0;
  const beaconEarned = firstVisit && target.kind === "beacon";
  const rawPoints = state.rawPoints + pointsEarned;
  const beaconsHit = state.beaconsHit + Number(beaconEarned);

  let status: DiveStatus = "playing";
  if (target.kind === "pier") status = "escaped";
  else if (findMovesForCell(state.board.cells, durability, targetIndex).length === 0) status = "stranded";
  const finalScore = status === "stranded" ? computeSalvagedScore(rawPoints) : rawPoints * (1 + beaconsHit);

  return {
    ...state,
    currentIndex: targetIndex,
    durability,
    collected: state.collected.with(targetIndex, true),
    moves: [...state.moves, { from: state.currentIndex, to: targetIndex, pointsEarned, beaconEarned }],
    rawPoints,
    beaconsHit,
    status,
    finalScore,
    efficiencyPct: computeEfficiencyPct(finalScore, state.board.solution.maxScore),
  };
}

export function compareRuns(
  a: Pick<SavedDailyAttempt, "finalScore" | "hops" | "tryNumber" | "status">,
  b: Pick<SavedDailyAttempt, "finalScore" | "hops" | "tryNumber" | "status">,
): number {
  if (a.finalScore !== b.finalScore) return a.finalScore - b.finalScore;
  if (a.status !== b.status) return a.status === "escaped" ? 1 : -1;
  if (a.hops !== b.hops) return b.hops - a.hops;
  return b.tryNumber - a.tryNumber;
}

const RANKS: readonly [number, string, string][] = [
  [100, "Reef Sovereign", "Maximum score matched! Try another route to finish in fewer hops."],
  [85, "Master Navigator", "Great route — you’re close to the maximum score."],
  [65, "Deep Diver", "Solid haul. Try another route to reach more treasure."],
  [40, "Reef Comber", "Safely docked. Look for chests and the Tide Beacon before heading to a pier."],
  [0, "Shore Wader", "Docked early. Explore further across the lagoon before exiting."],
];

export function getRankTitle(status: DiveStatus, efficiencyPct: number): { title: string; summary: string } {
  if (status === "stranded") {
    return {
      title: "Stranded at Sea",
      summary: "No valid moves left — you salvaged half your points. Try another route!",
    };
  }
  if (status === "playing") {
    return {
      title: "Sailing",
      summary: "Jump the exact tile number in any straight direction and dock at a corner pier.",
    };
  }
  const [, title, summary] = RANKS.find(([min]) => efficiencyPct >= min) ?? (RANKS.at(-1) as (typeof RANKS)[number]);
  return { title, summary };
}

export function routeToSegments(route: number[]): { from: number; to: number }[] {
  let prev = START_INDEX;
  return route.map((to) => {
    const from = prev;
    prev = to;
    return { from, to };
  });
}

export const replayRoute = (board: GeneratedBoard, route: number[]): GameState =>
  route.reduce(applyMove, createGameState(board));

/* ---------- Board generator & DFS solver ---------- */

const PIER_SET = new Set<number>(PIER_INDICES);
const JUMPS_BY_RING: readonly (readonly number[])[] = [
  [1, 1, 2, 2, 2, 3],
  [1, 1, 2, 2, 2, 3, 3],
  [1, 2, 2, 3, 3, 3, 4],
  [1, 2, 3, 3, 3, 4, 4],
];
const MOVE_PRIORITY = new Map<CellKind | undefined, number>([
  ["beacon", 5],
  ["gem", 4],
  ["pearl", 3],
  ["raft", 2],
  ["stone", 1],
]);

function buildCandidateCells(rng: () => number): BoardCell[] {
  const kinds: CellKind[] = Array.from({ length: TOTAL_CELLS }, (_, i) => {
    if (i === START_INDEX) return "start";
    return PIER_SET.has(i) ? "pier" : "stone";
  });

  // Protect one neighbour of start and each pier so water cannot immediately isolate them.
  const protectedTiles = new Set<number>([START_INDEX, ...PIER_INDICES]);
  for (const anchor of [START_INDEX, ...PIER_INDICES]) {
    const c = HEX_COORDS.at(anchor);
    if (!c) continue;
    const adj = HEX_DIRECTIONS.map(([dq, dr]) => axialToIndex(c.q + dq, c.r + dr)).filter(
      (i): i is number => i !== undefined && i !== START_INDEX && !PIER_SET.has(i),
    );
    const keep = adj.at(Math.floor(rng() * adj.length));
    if (keep !== undefined) protectedTiles.add(keep);
  }

  const place = (pool: number[], kind: CellKind, count: number): void => {
    for (const i of pool.splice(0, count)) kinds.fill(kind, i, i + 1);
  };

  place(
    shuffleInPlace(
      rng,
      HEX_COORDS.map((c) => c.index).filter((i) => !protectedTiles.has(i)),
    ),
    "water",
    6,
  );

  const landPool = shuffleInPlace(
    rng,
    HEX_COORDS.map((c) => c.index).filter((i) => kinds.at(i) === "stone"),
  );
  place(landPool, "beacon", 1);
  place(landPool, "gem", 4);
  place(landPool, "pearl", 4);
  place(landPool, "raft", 1);

  return HEX_COORDS.map((coord, i) => {
    const kind = kinds.at(i) ?? "stone";
    const ring = JUMPS_BY_RING.at(hexDistance(START_INDEX, i)) ?? (JUMPS_BY_RING.at(3) as readonly number[]);
    const jump = kind === "water" || kind === "pier" ? 0 : (ring.at(Math.floor(rng() * ring.length)) ?? 2);
    let maxDurability = 1;
    if (kind === "water") maxDurability = 0;
    else if (kind === "raft") maxDurability = 2;
    return { ...coord, kind, jump, points: CELL_POINTS.get(kind) ?? 0, maxDurability };
  });
}

interface SolverNode {
  index: number;
  bit: bigint;
  points: number;
  isPier: boolean;
  isBeacon: boolean;
  isRaft: boolean;
  prioHi: number;
  prioLo: number;
  edgesHi: SolverNode[];
  edgesLo: SolverNode[];
}

function buildSolverGraph(cells: readonly BoardCell[]): { nodes: SolverNode[]; deadMask: bigint } {
  let deadMask = 0n;
  const nodes: SolverNode[] = cells.map((cell) => {
    const bit = 1n << BigInt(cell.index);
    if (cell.maxDurability <= 0) deadMask |= bit;
    const basePrio = MOVE_PRIORITY.get(cell.kind) ?? 1;
    return {
      index: cell.index,
      bit,
      points: cell.points,
      isPier: cell.kind === "pier",
      isBeacon: cell.kind === "beacon",
      isRaft: cell.kind === "raft",
      prioHi: cell.kind === "pier" ? 4.5 : basePrio,
      prioLo: cell.kind === "pier" ? 2.5 : basePrio,
      edgesHi: [],
      edgesLo: [],
    };
  });

  for (const cell of cells) {
    if (cell.jump <= 0) continue;
    const node = nodes.at(cell.index);
    if (!node) continue;
    const list: SolverNode[] = [];
    for (const [dq, dr] of HEX_DIRECTIONS) {
      const to = axialToIndex(cell.q + dq * cell.jump, cell.r + dr * cell.jump);
      if (to === undefined) continue;
      const target = nodes.at(to);
      if (target && (deadMask & target.bit) === 0n) list.push(target);
    }
    node.edgesHi = [...list].sort((a, b) => b.prioHi - a.prioHi);
    node.edgesLo = [...list].sort((a, b) => b.prioLo - a.prioLo);
  }

  return { nodes, deadMask };
}

export function solveBoard(cells: readonly BoardCell[], maxNodes = SOLVER_MAX_NODES): BoardSolution | null {
  const { nodes: solverNodes, deadMask: initialDeadMask } = buildSolverGraph(cells);
  let deadMask = initialDeadMask;
  let raftUsedMask = 0n;
  let collectedMask = 1n << BigInt(START_INDEX);
  const path: number[] = [];
  let remPoints = cells.reduce((sum, c) => sum + c.points, 0);
  let remBeacons = cells.filter((c) => c.kind === "beacon").length;
  let visited = 0;
  let bestScore = -1;
  let minHops = Infinity;
  let optimalMoves: number[] = [];
  let escapeRouteCount = 0;

  function visit(next: SolverNode, raw: number, beacons: number): void {
    if (next.isPier) {
      escapeRouteCount++;
      const score = raw * (1 + beacons);
      if (score > bestScore || (score === bestScore && path.length < minHops)) {
        bestScore = score;
        minHops = path.length;
        optimalMoves = [...path];
      }
      return;
    }
    const fresh = (collectedMask & next.bit) === 0n;
    const pts = fresh ? next.points : 0;
    const bcn = fresh && next.isBeacon ? 1 : 0;
    if (fresh) {
      collectedMask |= next.bit;
      remPoints -= pts;
      remBeacons -= bcn;
    }
    dfs(next, raw + pts, beacons + bcn);
    if (fresh) {
      collectedMask ^= next.bit;
      remPoints += pts;
      remBeacons += bcn;
    }
  }

  function dfs(node: SolverNode, raw: number, beacons: number): void {
    if (++visited > maxNodes) return;
    const maxPossible = (raw + remPoints) * (1 + beacons + remBeacons);
    if (maxPossible < bestScore || (maxPossible === bestScore && path.length + 1 >= minHops)) return;

    const prevDead = deadMask;
    const prevRaftUsed = raftUsedMask;
    if (node.isRaft && (raftUsedMask & node.bit) === 0n) raftUsedMask |= node.bit;
    else deadMask |= node.bit;

    const nexts = raw >= 200 ? node.edgesHi : node.edgesLo;
    for (const next of nexts) {
      if (visited > maxNodes) break;
      if ((deadMask & next.bit) !== 0n) continue;
      path.push(next.index);
      visit(next, raw, beacons);
      path.pop();
    }

    deadMask = prevDead;
    raftUsedMask = prevRaftUsed;
  }

  const startNode = solverNodes.at(START_INDEX);
  if (startNode) dfs(startNode, 0, 0);
  return escapeRouteCount > 0 ? { maxScore: bestScore, minHopsForMax: minHops, optimalMoves, escapeRouteCount } : null;
}

function generateFromSeed(seedKey: string): Pick<GeneratedBoard, "cells" | "solution"> {
  let fallback: Pick<GeneratedBoard, "cells" | "solution"> | null = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const cells = buildCandidateCells(createMulberry32(fnv1aHash(`${seedKey}#v5#${attempt}`)));
    const sol = solveBoard(cells, 12_000);
    if (!sol) continue;
    if (sol.maxScore >= 500 && sol.minHopsForMax >= 5 && sol.escapeRouteCount >= 3) {
      return { cells, solution: solveBoard(cells, SOLVER_MAX_NODES) ?? sol };
    }
    if (!fallback || sol.maxScore > fallback.solution.maxScore) fallback = { cells, solution: sol };
  }
  if (fallback) return fallback;
  const cells = buildCandidateCells(createMulberry32(fnv1aHash(`${seedKey}#fallback`)));
  const solution = solveBoard(cells, SOLVER_MAX_NODES) ?? {
    maxScore: 0,
    minHopsForMax: 0,
    optimalMoves: [],
    escapeRouteCount: 0,
  };
  return { cells, solution };
}

export const generateDailyBoard = (dateStr: string): GeneratedBoard => ({
  seedKey: dateStr,
  mode: "daily",
  puzzleNumber: getPuzzleNumber(dateStr),
  dateStr,
  ...generateFromSeed(dateStr),
});

export const generatePracticeBoard = (seedKey: string): GeneratedBoard => ({
  seedKey,
  mode: "practice",
  puzzleNumber: null,
  dateStr: formatUtcDate(),
  ...generateFromSeed(`practice:${seedKey}`),
});

/* ---------- Share receipt ---------- */

const SCORE_FORMATTER = new Intl.NumberFormat("en-US");
export const formatScore = (value: number): string => SCORE_FORMATTER.format(value);

const TRAIL_SYMBOLS = new Map<CellKind | undefined, string>([
  ["pier", "⚓"],
  ["raft", "🪵"],
  ["pearl", "🦪"],
  ["gem", "💰"],
  ["beacon", "🏮"],
  ["stone", "🏝️"],
]);

export function formatAttemptTrail(cells: readonly BoardCell[], route: number[], status: DiveStatus): string {
  const parts = route.map((to) => TRAIL_SYMBOLS.get(cells.at(to)?.kind) ?? "🏝️");
  if (status === "stranded") parts.push("🌊");
  if (parts.length > 12) parts.splice(8, parts.length - 11, "…");
  return parts.join(" ");
}

export const shareTitle = (state: GameState): string =>
  state.board.mode === "daily" ? `Atoll No. ${state.board.puzzleNumber}` : "Atoll Practice";

export function formatShareReceipt(state: GameState, totalTries = 1): string {
  const score = `${formatScore(state.finalScore)}/${formatScore(state.board.solution.maxScore)}`;
  const pct = state.efficiencyPct;
  const title = `#${shareTitle(state)}`;
  const hops = plural(state.moves.length, "hop");
  const tries = pluralTries(totalTries);
  const trail = formatAttemptTrail(
    state.board.cells,
    state.moves.map((m) => m.to),
    state.status,
  );

  let head = `🚤 ${title} — ${score} pts (${pct}%)`;
  if (state.status === "stranded") head = `🌊 ${title} — Stranded! ${score} pts salvaged (${pct}%)`;
  else if (pct >= 100) head = `🚤 ${title} — Perfect ${score} Reef Max!`;

  const line2 =
    state.status === "stranded" ? `Ran out of hops after ${hops} (${tries}).` : `Docked in ${hops} (${tries}).`;
  return `${head}\n${line2}\n🚤 ${trail}\n${ATOLL_URL}`;
}
