const HEX_RADIUS = 3;
export const ROW_SIZES = [4, 5, 6, 7, 6, 5, 4] as const;
export const TOTAL_CELLS = 37;
export const START_INDEX = 18;
export const PIER_INDICES = [0, 3, 33, 36] as const;

export const HEX_DIRECTIONS: readonly { dq: number; dr: number }[] = [
  { dq: 1, dr: 0 },
  { dq: -1, dr: 0 },
  { dq: 1, dr: -1 },
  { dq: -1, dr: 1 },
  { dq: 0, dr: -1 },
  { dq: 0, dr: 1 },
];

export type HexDirection = "E" | "W" | "NE" | "SW" | "NW" | "SE";

export interface HexCoord {
  index: number;
  q: number;
  r: number;
  row: number;
  col: number;
}

const AXIAL_KEY_TO_INDEX = new Map<string, number>();
const hexCoordsList: HexCoord[] = [];

for (let r = -HEX_RADIUS; r <= HEX_RADIUS; r++) {
  const row = r + HEX_RADIUS;
  const qMin = Math.max(-HEX_RADIUS, -HEX_RADIUS - r);
  const qMax = Math.min(HEX_RADIUS, HEX_RADIUS - r);
  let col = 0;
  for (let q = qMin; q <= qMax; q++, col++) {
    const index = hexCoordsList.length;
    hexCoordsList.push({ index, q, r, row, col });
    AXIAL_KEY_TO_INDEX.set(`${q},${r}`, index);
  }
}

export const HEX_COORDS: readonly HexCoord[] = hexCoordsList;

export function axialToIndex(q: number, r: number): number | undefined {
  return AXIAL_KEY_TO_INDEX.get(`${q},${r}`);
}

export function hexDistance(fromIndex: number, toIndex: number): number {
  const a = HEX_COORDS.at(fromIndex);
  const b = HEX_COORDS.at(toIndex);
  if (!a || !b) return 0;
  const dq = b.q - a.q;
  const dr = b.r - a.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/**
 * Returns the compass direction of a straight hex ray between two tiles, or null when off-axis.
 */
export function hexDirection(fromIndex: number, toIndex: number): HexDirection | null {
  const from = HEX_COORDS.at(fromIndex);
  const to = HEX_COORDS.at(toIndex);
  if (!from || !to || fromIndex === toIndex) return null;
  const dq = to.q - from.q;
  const dr = to.r - from.r;
  if (dr === 0) return dq > 0 ? "E" : "W";
  if (dq === 0) return dr > 0 ? "SE" : "NW";
  if (dq === -dr) return dq > 0 ? "NE" : "SW";
  return null;
}

export type GridArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/**
 * Resolves the neighboring hex tile index for keyboard arrow navigation without DOM layout reads.
 */
export function findAdjacentHexIndex(fromIndex: number, key: GridArrowKey): number | null {
  const cur = HEX_COORDS.at(fromIndex);
  if (!cur) return null;

  if (key === "ArrowLeft" || key === "ArrowRight") {
    const targetCol = key === "ArrowLeft" ? cur.col - 1 : cur.col + 1;
    return HEX_COORDS.find((c) => c.row === cur.row && c.col === targetCol)?.index ?? null;
  }

  const targetRow = key === "ArrowUp" ? cur.row - 1 : cur.row + 1;
  const curX = cur.q + cur.r * 0.5;
  let bestIdx: number | null = null;
  let bestDist = Infinity;
  for (const cand of HEX_COORDS) {
    if (cand.row !== targetRow) continue;
    const dist = Math.abs(cand.q + cand.r * 0.5 - curX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = cand.index;
    }
  }
  return bestIdx;
}

export type CellKind = "start" | "pier" | "water" | "stone" | "pearl" | "gem" | "beacon" | "raft";

export interface BoardCell extends HexCoord {
  kind: CellKind;
  jump: number;
  points: number;
  maxDurability: number;
}

/** A route is the ordered list of tile indices landed on, starting after START_INDEX. */
export type Route = number[];

export interface MoveStep {
  from: number;
  to: number;
  pointsEarned: number;
  beaconEarned: boolean;
}

export interface BoardSolution {
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: Route;
  minEscapeJumps: number;
  safeBailoutScore: number;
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

export type DiveStatus = "playing" | "escaped" | "stranded";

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

export interface RunMetrics {
  finalScore: number;
  hops: number;
  tryNumber: number;
  status: "escaped" | "stranded";
}

export interface SavedDailyAttempt extends RunMetrics {
  moves: Route;
  efficiencyPct: number;
}

export interface SavedDailyRun {
  attempts: SavedDailyAttempt[];
  activeMoves: Route;
}

export interface StoredStats {
  played: number;
  escaped: number;
  currentStreak: number;
  bestScore: number;
  lastCompletedDate: string | null;
  dailyRuns: Record<string, SavedDailyRun>;
}

/** Points for first landing on each tile kind (anything unlisted scores 0). */
export const CELL_POINTS: ReadonlyMap<CellKind, number> = new Map<CellKind, number>([
  ["beacon", 50],
  ["pearl", 60],
  ["gem", 150],
]);
