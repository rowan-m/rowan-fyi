import {
  HEX_DIRECTIONS,
  START_INDEX,
  axialToIndex,
  type BoardCell,
  type DiveStatus,
  type GameState,
  type GeneratedBoard,
  type LegalMove,
  type PlannedMove,
  type RunMetrics,
} from "./_types";

export function computeSalvagedScore(rawPoints: number): number {
  return Math.floor(rawPoints * 0.5);
}

export function computeEfficiencyPct(score: number, maxScore: number, zeroMaxFallback = 100): number {
  return maxScore > 0 ? Math.min(100, Math.round((score / maxScore) * 100)) : zeroMaxFallback;
}

/**
 * Finds all legal straight-ray hops matching cell.jump (or cell.jump ± 1 when a Wind Gust is armed).
 * Exact hops leap cleanly over intermediate open water or sunk hexes.
 */
function findMovesForCell(
  cells: readonly BoardCell[],
  durability: readonly number[],
  cellIndex: number,
  gustArmed: boolean,
  gustsRemaining: number,
): LegalMove[] {
  const cell = cells.at(cellIndex);
  if (!cell || cell.kind === "pier" || cell.kind === "water" || cell.jump <= 0) {
    return [];
  }

  const distances: number[] = [cell.jump];
  if (gustArmed && gustsRemaining > 0) {
    if (cell.jump > 1) distances.push(cell.jump - 1);
    if (cell.jump < 6) distances.push(cell.jump + 1);
  }

  const moves: LegalMove[] = [];
  for (const dir of HEX_DIRECTIONS) {
    for (const dist of distances) {
      const to = axialToIndex(cell.q + dir.dq * dist, cell.r + dir.dr * dist);
      if (to === undefined || (durability.at(to) ?? 0) <= 0) {
        continue;
      }
      moves.push({
        to,
        distance: dist,
        usedGust: dist !== cell.jump,
      });
    }
  }

  return moves;
}

/**
 * Initializes a fresh GameState for a generated board.
 */
export function createGameState(board: GeneratedBoard): GameState {
  const durability = board.cells.map((cell) => cell.maxDurability);
  const collected = board.cells.map((cell) => cell.index === START_INDEX);

  return {
    board,
    currentIndex: START_INDEX,
    durability,
    collected,
    moves: [],
    rawPoints: 0,
    beaconsHit: 0,
    gustsRemaining: board.condition.windGusts,
    gustArmed: false,
    status: "playing",
    finalScore: 0,
    efficiencyPct: 0,
  };
}

/**
 * Returns currently playable landing moves for the active player position.
 */
export function getLegalMoves(state: GameState): LegalMove[] {
  if (state.status !== "playing") {
    return [];
  }
  return findMovesForCell(
    state.board.cells,
    state.durability,
    state.currentIndex,
    state.gustArmed,
    state.gustsRemaining,
  );
}

/**
 * Returns outgoing legal moves *from* any active tile on the board for hover/touch scouting lookahead.
 * When inspecting ahead of state.currentIndex, simulates departing state.currentIndex first so 1-visit
 * occupied tiles are not shown as return targets unless a raft retains remaining durability.
 */
export function getScoutMovesFromTile(state: GameState, originIndex: number): LegalMove[] {
  if (state.status !== "playing") {
    return [];
  }
  const originCell = state.board.cells.at(originIndex);
  if (!originCell || originCell.kind === "water" || originCell.kind === "pier") {
    return [];
  }
  const originDur = state.durability.at(originIndex) ?? 0;
  if (originDur <= 0 && originIndex !== state.currentIndex) {
    return [];
  }
  if (originIndex === state.currentIndex) {
    return findMovesForCell(state.board.cells, state.durability, originIndex, state.gustArmed, state.gustsRemaining);
  }
  const projectedDurability = [...state.durability];
  const currentDur = projectedDurability.at(state.currentIndex) ?? 0;
  projectedDurability.splice(state.currentIndex, 1, Math.max(0, currentDur - 1));
  return findMovesForCell(state.board.cells, projectedDurability, originIndex, state.gustArmed, state.gustsRemaining);
}

/**
 * Toggles whether the next hop may consume a Wind Gust (adjusting hop distance by ±1 hex).
 */
export function toggleWindGust(state: GameState): GameState {
  if (state.status !== "playing" || state.gustsRemaining <= 0) {
    return state;
  }
  return {
    ...state,
    gustArmed: !state.gustArmed,
  };
}

function resolvePostMoveStatus(
  cells: readonly BoardCell[],
  durability: readonly number[],
  targetIndex: number,
  targetKind: BoardCell["kind"],
  rawPoints: number,
  beaconsHit: number,
  gustsRemaining: number,
): { status: DiveStatus; gustArmed: boolean; finalScore: number } {
  if (targetKind === "pier") {
    return {
      status: "escaped",
      gustArmed: false,
      finalScore: rawPoints * (1 + beaconsHit),
    };
  }

  const normalMoves = findMovesForCell(cells, durability, targetIndex, false, gustsRemaining);
  const gustMoves = gustsRemaining > 0 ? findMovesForCell(cells, durability, targetIndex, true, gustsRemaining) : [];

  if (normalMoves.length === 0 && gustMoves.length === 0) {
    return {
      status: "stranded",
      gustArmed: false,
      finalScore: computeSalvagedScore(rawPoints),
    };
  }

  return {
    status: "playing",
    gustArmed: normalMoves.length === 0 && gustMoves.length > 0,
    finalScore: rawPoints * (1 + beaconsHit),
  };
}

/**
 * Applies a player hop to targetIndex and returns the next immutable GameState.
 */
export function applyMove(state: GameState, targetIndex: number): GameState {
  if (state.status !== "playing") {
    return state;
  }

  const move = getLegalMoves(state).find((candidate) => candidate.to === targetIndex);
  if (!move) {
    return state;
  }

  const targetCell = state.board.cells.at(targetIndex);
  if (!targetCell) {
    return state;
  }

  const nextDurability = [...state.durability];
  const prevDurability = nextDurability.at(state.currentIndex) ?? 0;
  nextDurability.splice(state.currentIndex, 1, Math.max(0, prevDurability - 1));

  const nextCollected = [...state.collected];
  const firstVisit = !(nextCollected.at(targetIndex) ?? false);
  nextCollected.splice(targetIndex, 1, true);

  const pointsEarned = firstVisit ? targetCell.points : 0;
  const beaconEarned = firstVisit && targetCell.kind === "beacon";
  const nextRawPoints = state.rawPoints + pointsEarned;
  const nextBeaconsHit = state.beaconsHit + (beaconEarned ? 1 : 0);
  const nextGustsRemaining = move.usedGust ? Math.max(0, state.gustsRemaining - 1) : state.gustsRemaining;

  const nextMoves = [
    ...state.moves,
    {
      from: state.currentIndex,
      to: targetIndex,
      distance: move.distance,
      usedGust: move.usedGust,
      pointsEarned,
      beaconEarned,
    },
  ];

  const resolution = resolvePostMoveStatus(
    state.board.cells,
    nextDurability,
    targetIndex,
    targetCell.kind,
    nextRawPoints,
    nextBeaconsHit,
    nextGustsRemaining,
  );

  const efficiencyPct = computeEfficiencyPct(resolution.finalScore, state.board.solution.maxScore);

  return {
    board: state.board,
    currentIndex: targetIndex,
    durability: nextDurability,
    collected: nextCollected,
    moves: nextMoves,
    rawPoints: nextRawPoints,
    beaconsHit: nextBeaconsHit,
    gustsRemaining: nextGustsRemaining,
    gustArmed: resolution.gustArmed,
    status: resolution.status,
    finalScore: resolution.finalScore,
    efficiencyPct,
  };
}

/**
 * Ranks two completed runs by: 1. Highest score -> 2. Docked status -> 3. Fewest hops -> 4. Fewest tries.
 * Returns > 0 when a outranks b, < 0 when b outranks a, and 0 when tied on all axes.
 */
export function compareRuns(a: RunMetrics, b: RunMetrics): number {
  if (a.finalScore !== b.finalScore) {
    return a.finalScore - b.finalScore;
  }
  if (a.status !== b.status) {
    return a.status === "escaped" ? 1 : -1;
  }
  if (a.hops !== b.hops) {
    return b.hops - a.hops;
  }
  return b.tryNumber - a.tryNumber;
}

/**
 * Returns the player's rank title and summary message for a dive state.
 */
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
  if (efficiencyPct >= 100) {
    return {
      title: "Reef Sovereign",
      summary: "100% Reef Max matched! Can you shave a hop or match it in fewer tries?",
    };
  }
  if (efficiencyPct >= 85) {
    return {
      title: "Master Navigator",
      summary: "Sharply plotted — try another run to close the final gap to Reef Max.",
    };
  }
  if (efficiencyPct >= 65) {
    return {
      title: "Deep Diver",
      summary: "Strong haul banked cleanly. Probe deeper treasure pockets on your next try!",
    };
  }
  if (efficiencyPct >= 40) {
    return {
      title: "Reef Comber",
      summary: "Safe harbor! Chain chests and Tide Beacons before docking to chase Reef Max.",
    };
  }
  return {
    title: "Shore Wader",
    summary: "Early dock! Venture farther across the lagoon before heading to a corner Pier.",
  };
}

/**
 * Returns a single archival haul heading for the cathode readout.
 */
export function formatHaulHeading(status: DiveStatus): string {
  if (status === "escaped") return "Banked";
  if (status === "stranded") return "Salvaged";
  return "Haul";
}

/**
 * Converts sequential PlannedMove destinations into directed { from, to } route segments starting at startIndex.
 */
export function plannedMovesToSegments(
  moves: readonly PlannedMove[],
  startIndex = START_INDEX,
): { from: number; to: number }[] {
  let prev = startIndex;
  return moves.map((step) => {
    const seg = { from: prev, to: step.to };
    prev = step.to;
    return seg;
  });
}

/**
 * Replays planned move destinations onto a fresh board state.
 */
export function replayPlannedMoves(board: GeneratedBoard, moves: readonly PlannedMove[]): GameState {
  let sim = createGameState(board);
  for (const step of moves) {
    if (step.usedGust && !sim.gustArmed) {
      sim = toggleWindGust(sim);
    }
    sim = applyMove(sim, step.to);
  }
  return sim;
}
