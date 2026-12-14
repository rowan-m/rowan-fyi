import {
  HEX_DIRECTIONS,
  START_INDEX,
  axialToIndex,
  type BoardCell,
  type DiveStatus,
  type GameState,
  type GeneratedBoard,
  type Route,
  type RunMetrics,
} from "./_types";

export function computeSalvagedScore(rawPoints: number): number {
  return Math.floor(rawPoints * 0.5);
}

export function computeEfficiencyPct(score: number, maxScore: number): number {
  return maxScore > 0 ? Math.min(100, Math.round((score / maxScore) * 100)) : 0;
}

/**
 * Finds every afloat tile exactly cell.jump hexes away along the 6 straight rays.
 */
function findMovesForCell(cells: readonly BoardCell[], durability: readonly number[], cellIndex: number): number[] {
  const cell = cells.at(cellIndex);
  if (!cell || cell.jump <= 0) return [];
  const moves: number[] = [];
  for (const dir of HEX_DIRECTIONS) {
    const to = axialToIndex(cell.q + dir.dq * cell.jump, cell.r + dir.dr * cell.jump);
    if (to !== undefined && (durability.at(to) ?? 0) > 0) moves.push(to);
  }
  return moves;
}

function departDurability(state: GameState): number[] {
  const current = state.durability.at(state.currentIndex) ?? 0;
  return state.durability.with(state.currentIndex, Math.max(0, current - 1));
}

export function createGameState(board: GeneratedBoard): GameState {
  return {
    board,
    currentIndex: START_INDEX,
    durability: board.cells.map((cell) => cell.maxDurability),
    collected: board.cells.map((cell) => cell.index === START_INDEX),
    moves: [],
    rawPoints: 0,
    beaconsHit: 0,
    status: "playing",
    finalScore: 0,
    efficiencyPct: 0,
  };
}

export function getLegalMoves(state: GameState): number[] {
  if (state.status !== "playing") return [];
  return findMovesForCell(state.board.cells, state.durability, state.currentIndex);
}

/**
 * Returns the hops available from any tile for scouting lookahead. Looking ahead from another tile
 * simulates leaving the current one first, so a sunk origin can't be offered as a return target.
 */
export function getScoutMovesFromTile(state: GameState, originIndex: number): number[] {
  if (state.status !== "playing") return [];
  if (originIndex === state.currentIndex) return getLegalMoves(state);
  if ((state.durability.at(originIndex) ?? 0) <= 0) return [];
  return findMovesForCell(state.board.cells, departDurability(state), originIndex);
}

/**
 * Applies a player hop to targetIndex and returns the next immutable GameState.
 */
export function applyMove(state: GameState, targetIndex: number): GameState {
  const targetCell = state.board.cells.at(targetIndex);
  if (!targetCell || !getLegalMoves(state).includes(targetIndex)) return state;

  const durability = departDurability(state);
  const firstVisit = !state.collected.at(targetIndex);
  const pointsEarned = firstVisit ? targetCell.points : 0;
  const beaconEarned = firstVisit && targetCell.kind === "beacon";
  const rawPoints = state.rawPoints + pointsEarned;
  const beaconsHit = state.beaconsHit + Number(beaconEarned);

  let status: DiveStatus = "playing";
  if (targetCell.kind === "pier") status = "escaped";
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

/**
 * Ranks two completed runs by: 1. Highest score -> 2. Docked status -> 3. Fewest hops -> 4. Fewest tries.
 * Returns > 0 when a outranks b, < 0 when b outranks a, and 0 when tied on all axes.
 */
export function compareRuns(a: RunMetrics, b: RunMetrics): number {
  if (a.finalScore !== b.finalScore) return a.finalScore - b.finalScore;
  if (a.status !== b.status) return a.status === "escaped" ? 1 : -1;
  if (a.hops !== b.hops) return b.hops - a.hops;
  return b.tryNumber - a.tryNumber;
}

const RANKS: readonly [minPct: number, title: string, summary: string][] = [
  [100, "Reef Sovereign", "100% Reef Max matched! Can you shave a hop or match it in fewer tries?"],
  [85, "Master Navigator", "Sharply plotted — try another run to close the final gap to Reef Max."],
  [65, "Deep Diver", "Strong haul banked cleanly. Probe deeper treasure pockets on your next try!"],
  [40, "Reef Comber", "Safe harbor! Chain chests and the Tide Beacon before docking to chase Reef Max."],
  [0, "Shore Wader", "Early dock! Venture farther across the lagoon before heading to a corner Pier."],
];

export function getRankTitle(status: DiveStatus, efficiencyPct: number): { title: string; summary: string } {
  if (status === "stranded") {
    return {
      title: "Stranded at Sea",
      summary: "No valid hops left — the rescue launch salvaged half your raw haul. Try another line!",
    };
  }
  if (status === "playing") {
    return {
      title: "Sailing",
      summary: "Hop the exact tile number along any of the 6 compass rays and dock at a corner Pier.",
    };
  }
  const [, title, summary] = RANKS.find(([min]) => efficiencyPct >= min) ?? (RANKS.at(-1) as (typeof RANKS)[number]);
  return { title, summary };
}

/**
 * Converts a route into directed { from, to } segments starting at START_INDEX.
 */
export function routeToSegments(route: Route): { from: number; to: number }[] {
  const froms = [START_INDEX, ...route];
  return route.map((to, i) => ({ from: froms.at(i) ?? START_INDEX, to }));
}

/**
 * Replays a saved route onto a fresh board state.
 */
export function replayRoute(board: GeneratedBoard, route: Route): GameState {
  return route.reduce(applyMove, createGameState(board));
}
