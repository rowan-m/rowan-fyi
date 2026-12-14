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

export function hexLineRelation(
  fromIndex: number,
  toIndex: number,
): { onAxis: boolean; distance: number; direction: HexDirection | null } {
  const from = HEX_COORDS.at(fromIndex);
  const to = HEX_COORDS.at(toIndex);
  if (!from || !to) {
    return { onAxis: false, distance: 0, direction: null };
  }

  const dq = to.q - from.q;
  const dr = to.r - from.r;
  const ds = -dq - dr;
  const distance = (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) / 2;
  if (distance === 0) {
    return { onAxis: false, distance: 0, direction: null };
  }

  if (dr === 0 && dq > 0) return { onAxis: true, distance, direction: "E" };
  if (dr === 0 && dq < 0) return { onAxis: true, distance, direction: "W" };
  if (ds === 0 && dq > 0) return { onAxis: true, distance, direction: "NE" };
  if (ds === 0 && dq < 0) return { onAxis: true, distance, direction: "SW" };
  if (dq === 0 && dr < 0) return { onAxis: true, distance, direction: "NW" };
  if (dq === 0 && dr > 0) return { onAxis: true, distance, direction: "SE" };

  return { onAxis: false, distance, direction: null };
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

export type ReefConditionId =
  "calm-lagoon" | "twin-beacons" | "timber-rafts" | "deep-trench" | "trade-winds" | "sunken-galleon" | "king-tide";

export interface ReefConditionSpec {
  id: ReefConditionId;
  name: string;
  weekdayLabel: string;
  shortRule: string;
  waterCount: number;
  gemCount: number;
  pearlCount: number;
  beaconCount: number;
  raftCount: number;
  windGusts: number;
}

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

export interface PlannedMove {
  to: number;
  usedGust: boolean;
}

export interface MoveStep {
  from: number;
  to: number;
  distance: number;
  usedGust: boolean;
  pointsEarned: number;
  beaconEarned: boolean;
}

export interface LegalMove {
  to: number;
  distance: number;
  usedGust: boolean;
}

export interface BoardSolution {
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: PlannedMove[];
  minEscapeJumps: number;
  safeBailoutScore: number;
  escapeRouteCount: number;
}

export interface GeneratedBoard {
  seedKey: string;
  mode: "daily" | "practice";
  puzzleNumber: number | null;
  dateStr: string;
  condition: ReefConditionSpec;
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
  gustsRemaining: number;
  gustArmed: boolean;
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

export interface GhostRun extends RunMetrics {
  mode: "daily" | "practice";
  seedKey: string;
  conditionId: ReefConditionId;
  moves: PlannedMove[];
  totalTries: number;
}

export interface SavedDailyAttempt extends RunMetrics {
  moves: PlannedMove[];
  efficiencyPct: number;
}

export interface SavedDailyRun {
  best: SavedDailyAttempt | null;
  totalTries: number;
  attempts: SavedDailyAttempt[];
  activeMoves: PlannedMove[];
  activeTryNumber: number | null;
}

export interface StoredStats {
  played: number;
  escaped: number;
  currentStreak: number;
  bestScore: number;
  lastCompletedDate: string | null;
  dailyRuns: Record<string, SavedDailyRun>;
}

export const CELL_POINTS: Record<CellKind, number> = {
  start: 0,
  pier: 0,
  water: 0,
  stone: 0,
  raft: 0,
  beacon: 50,
  pearl: 60,
  gem: 150,
};
