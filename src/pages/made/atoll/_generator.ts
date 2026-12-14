import { REEF_SPEC, createMulberry32, fnv1aHash, getPuzzleNumber, shuffleInPlace } from "./_prng";
import {
  CELL_POINTS,
  HEX_COORDS,
  HEX_DIRECTIONS,
  PIER_INDICES,
  START_INDEX,
  TOTAL_CELLS,
  axialToIndex,
  hexDistance,
  type BoardCell,
  type BoardSolution,
  type CellKind,
  type GeneratedBoard,
  type Route,
} from "./_types";

const MAX_DFS_NODES = 25_000;
const FAST_CANDIDATE_NODES = 6_000;
const MAX_SCOUT_NODES = 1_200;
const MAX_GREEDY_NODES = 800;
const STRICT_ATTEMPTS = 14;
const MAX_ATTEMPTS = 24;
const MAX_CANDS_PER_DEPTH = 18;
const MAX_SEARCH_DEPTH = 42;
const MAX_TRACKED_RAFTS = 8;

const PIER_SET = new Set<number>(PIER_INDICES);
const BIT_MASK = new BigUint64Array(TOTAL_CELLS);
const BIT_TO_INDEX = new Map<bigint, number>();
for (let i = 0; i < TOTAL_CELLS; i++) {
  const bit = 1n << BigInt(i);
  BIT_MASK.fill(bit, i, i + 1);
  BIT_TO_INDEX.set(bit, i);
}
const bitOf = (i: number): bigint => BIT_MASK.at(i) ?? 0n;
const PIER_MASK = PIER_INDICES.reduce((mask, p) => mask | bitOf(p), 0n);

/** Hop values weighted by ring distance from the start tile (0 = centre … 3 = rim). */
const JUMPS_BY_RING: readonly (readonly number[])[] = [
  [1, 2, 2],
  [1, 2, 2, 3, 3],
  [1, 2, 2, 3, 3, 4],
  [1, 2, 3, 3, 4],
];

function chooseJumpValue(rng: () => number, index: number): number {
  const pool = JUMPS_BY_RING.at(hexDistance(START_INDEX, index)) ?? [2];
  return pool.at(Math.floor(rng() * pool.length)) ?? 2;
}

function neighboursOf(q: number, r: number): number[] {
  return HEX_DIRECTIONS.map((d) => axialToIndex(q + d.dq, r + d.dr)).filter(
    (i): i is number => i !== undefined && i !== START_INDEX && !PIER_SET.has(i),
  );
}

/** Keeps 4 start neighbours and one tile beside each pier on land so every board has an opening and exits. */
function collectProtectedIndices(rng: () => number): Set<number> {
  const safe = new Set(shuffleInPlace(rng, neighboursOf(0, 0)).slice(0, 4));
  for (const pierIdx of PIER_INDICES) {
    const { q, r } = HEX_COORDS.at(pierIdx) as BoardCell;
    const guard = shuffleInPlace(rng, neighboursOf(q, r)).at(0);
    if (guard !== undefined) safe.add(guard);
  }
  return safe;
}

function buildCandidateCells(rng: () => number): BoardCell[] {
  const protectedIndices = collectProtectedIndices(rng);
  const interior = shuffleInPlace(
    rng,
    HEX_COORDS.map((c) => c.index).filter((i) => i !== START_INDEX && !PIER_SET.has(i)),
  );
  const water = new Set(interior.filter((i) => !protectedIndices.has(i)).slice(0, REEF_SPEC.waterCount));
  const [beacon, ...land] = interior.filter((i) => !water.has(i));

  const kindByIndex = new Map<number | undefined, CellKind>([[beacon, "beacon"]]);
  const batches: [CellKind, number][] = [
    ["raft", REEF_SPEC.raftCount],
    ["gem", REEF_SPEC.gemCount],
    ["pearl", REEF_SPEC.pearlCount],
  ];
  for (const [kind, count] of batches) {
    for (const idx of land.splice(0, count)) kindByIndex.set(idx, kind);
  }

  return HEX_COORDS.map((coord) => {
    const i = coord.index;
    let kind: CellKind = kindByIndex.get(i) ?? "stone";
    if (PIER_SET.has(i)) kind = "pier";
    else if (i === START_INDEX) kind = "start";
    else if (water.has(i)) kind = "water";
    const sails = kind !== "pier" && kind !== "water";
    return {
      ...coord,
      kind,
      jump: sails ? chooseJumpValue(rng, i) : 0,
      points: CELL_POINTS.get(kind) ?? 0,
      maxDurability: durabilityFor(kind),
    };
  });
}

function durabilityFor(kind: CellKind): number {
  if (kind === "water") return 0;
  return kind === "raft" ? 2 : 1;
}

interface SolverGraph {
  points: Int16Array;
  kinds: CellKind[];
  raftSlot: Int8Array;
  useExactStateCache: boolean;
  edges: number[][];
  outMask: BigUint64Array;
  inMask: BigUint64Array;
}

interface SolverWorkspace {
  graph: SolverGraph;
  durability: Uint8Array;
  collected: Uint8Array;
  afloatMask: bigint;
  collectedMask: bigint;
  raftTwoMask: number;
  visited: Set<bigint>;
  pathTo: Int8Array;
  nodesVisited: number;
  maxNodes: number;
  aborted: boolean;
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: Route;
  minEscapeJumps: number;
  safeBailoutScore: number;
  escapeRouteCount: number;
}

function buildSolverGraph(cells: readonly BoardCell[]): SolverGraph {
  const points = new Int16Array(cells.map((c) => c.points));
  const raftSlot = new Int8Array(TOTAL_CELLS).fill(-1);
  const edges: number[][] = cells.map(() => []);
  const outMask = new BigUint64Array(TOTAL_CELLS);
  const inMask = new BigUint64Array(TOTAL_CELLS);
  let raftCount = 0;

  for (const cell of cells) {
    const u = cell.index;
    if (cell.maxDurability >= 2) {
      if (raftCount < MAX_TRACKED_RAFTS) raftSlot.fill(raftCount, u, u + 1);
      raftCount++;
    }
    if (cell.jump <= 0) continue;
    const list = edges.at(u) as number[];
    for (const dir of HEX_DIRECTIONS) {
      const v = axialToIndex(cell.q + dir.dq * cell.jump, cell.r + dir.dr * cell.jump);
      if (v === undefined || (cells.at(v)?.maxDurability ?? 0) === 0) continue;
      list.push(v);
      outMask.fill((outMask.at(u) ?? 0n) | bitOf(v), u, u + 1);
      inMask.fill((inMask.at(v) ?? 0n) | bitOf(u), v, v + 1);
    }
  }

  return {
    points,
    kinds: cells.map((c) => c.kind),
    raftSlot,
    useExactStateCache: raftCount <= MAX_TRACKED_RAFTS,
    edges,
    outMask,
    inMask,
  };
}

function* bitsOf(mask: bigint): Generator<number> {
  let rem = mask;
  while (rem !== 0n) {
    const lsb = rem & -rem;
    rem ^= lsb;
    yield BIT_TO_INDEX.get(lsb) as number;
  }
}

function floodMask(seed: bigint, allow: bigint, adj: BigUint64Array): bigint {
  let visited = seed;
  let frontier = seed;
  while (frontier !== 0n) {
    let next = 0n;
    for (const idx of bitsOf(frontier)) next |= adj.at(idx) ?? 0n;
    frontier = next & allow & ~visited;
    visited |= frontier;
  }
  return visited;
}

/**
 * Upper-bounds what is still reachable on a route that ends at a pier: the uncollected tiles that are
 * both forward-reachable from pos and backward-reachable from a pier.
 */
function computeViableStats(
  ws: SolverWorkspace,
  pos: number,
): { canReachPier: boolean; extraPoints: number; extraBeacons: number; scoringTiles: number } {
  const posBit = bitOf(pos);
  const allow = (ws.durability.at(pos) ?? 0) > 1 ? ws.afloatMask : ws.afloatMask & ~posBit;
  const forward = floodMask(posBit, allow, ws.graph.outMask);
  const pierReach = forward & PIER_MASK;
  const stats = { canReachPier: pierReach !== 0n, extraPoints: 0, extraBeacons: 0, scoringTiles: 0 };
  if (!stats.canReachPier) return stats;

  const viable = forward & floodMask(pierReach, forward & ~PIER_MASK, ws.graph.inMask);
  for (const idx of bitsOf(viable & ~ws.collectedMask)) {
    const pts = ws.graph.points.at(idx) ?? 0;
    stats.extraPoints += pts;
    stats.scoringTiles += Number(pts > 0);
    stats.extraBeacons += Number(ws.graph.kinds.at(idx) === "beacon");
  }
  return stats;
}

function recordEscape(ws: SolverWorkspace, hops: number, rawPoints: number, beaconsHit: number): void {
  const score = rawPoints * (1 + beaconsHit);
  ws.escapeRouteCount++;
  ws.minEscapeJumps = Math.min(ws.minEscapeJumps, hops);
  if (hops <= 4) ws.safeBailoutScore = Math.max(ws.safeBailoutScore, score);
  if (score > ws.maxScore || (score === ws.maxScore && hops < ws.minHopsForMax)) {
    ws.maxScore = score;
    ws.minHopsForMax = hops;
    ws.optimalMoves = Array.from(ws.pathTo.subarray(0, hops));
  }
}

const UNCOLLECTED_PRIORITY = new Map<CellKind | undefined, number>([
  ["beacon", 950],
  ["gem", 760],
  ["pearl", 660],
  ["raft", 160],
]);

function getOrderedMoves(ws: SolverWorkspace, pos: number, rawPoints: number): number[] {
  const priority = (to: number): number => {
    const kind = ws.graph.kinds.at(to);
    if (kind === "pier") return rawPoints >= 200 ? 640 : 280;
    if (ws.collected.at(to)) return 10;
    return UNCOLLECTED_PRIORITY.get(kind) ?? 40;
  };
  return (ws.graph.edges.at(pos) ?? [])
    .filter((to) => (ws.durability.at(to) ?? 0) > 0)
    .slice(0, MAX_CANDS_PER_DEPTH)
    .map((to) => ({ to, prio: priority(to) }))
    .sort((a, b) => b.prio - a.prio)
    .map((c) => c.to);
}

function decrementDurability(ws: SolverWorkspace, pos: number): number {
  const prev = ws.durability.at(pos) ?? 0;
  const next = Math.max(0, prev - 1);
  ws.durability.fill(next, pos, pos + 1);
  const slot = ws.graph.raftSlot.at(pos) ?? -1;
  if (slot >= 0 && next < 2) ws.raftTwoMask &= ~(1 << slot);
  if (next === 0) ws.afloatMask &= ~bitOf(pos);
  return prev;
}

function restoreDurability(ws: SolverWorkspace, pos: number, prev: number): void {
  ws.durability.fill(prev, pos, pos + 1);
  const slot = ws.graph.raftSlot.at(pos) ?? -1;
  if (slot >= 0 && prev >= 2) ws.raftTwoMask |= 1 << slot;
  if (prev > 0) ws.afloatMask |= bitOf(pos);
}

type Recurse = (pos: number, rawPoints: number, beaconsHit: number, depth: number) => void;

/** Lands on `to` (recording an escape when it's a pier), recursing with collection state applied. */
function visitCandidate(
  ws: SolverWorkspace,
  to: number,
  rawPoints: number,
  beaconsHit: number,
  depth: number,
  recurse: Recurse,
): void {
  ws.pathTo.fill(to, depth, depth + 1);
  const firstVisit = !ws.collected.at(to);
  const gainPts = firstVisit ? (ws.graph.points.at(to) ?? 0) : 0;
  const gainBeacon = Number(firstVisit && ws.graph.kinds.at(to) === "beacon");
  if (ws.graph.kinds.at(to) === "pier") {
    recordEscape(ws, depth + 1, rawPoints + gainPts, beaconsHit + gainBeacon);
    return;
  }
  if (firstVisit) {
    ws.collected.fill(1, to, to + 1);
    ws.collectedMask |= bitOf(to);
  }
  recurse(to, rawPoints + gainPts, beaconsHit + gainBeacon, depth + 1);
  if (firstVisit) {
    ws.collected.fill(0, to, to + 1);
    ws.collectedMask &= ~bitOf(to);
  }
}

/** Bounded greedy pass that seeds a good maxScore so the exact search can prune early. */
function runScoutPass(ws: SolverWorkspace, maxDepth: number, maxBranch: number, maxNodes: number): void {
  ws.nodesVisited = 0;
  const step: Recurse = (pos, rawPoints, beaconsHit, depth) => {
    if (ws.nodesVisited >= maxNodes || depth >= maxDepth) return;
    ws.nodesVisited++;
    const prev = decrementDurability(ws, pos);
    for (const to of getOrderedMoves(ws, pos, rawPoints).slice(0, maxBranch)) {
      if (ws.nodesVisited >= maxNodes) break;
      visitCandidate(ws, to, rawPoints, beaconsHit, depth, step);
    }
    restoreDurability(ws, pos, prev);
  };
  step(START_INDEX, 0, 0, 0);
}

type ViableStats = ReturnType<typeof computeViableStats>;

/** Returns the viability bound for pos, or null when this branch cannot beat the best route found so far. */
function boundOrPrune(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  depth: number,
): ViableStats | null {
  const viable = computeViableStats(ws, pos);
  if (!viable.canReachPier) return null;
  const upper = (rawPoints + viable.extraPoints) * (1 + beaconsHit + viable.extraBeacons);
  const pruned = upper < ws.maxScore || (upper === ws.maxScore && depth + viable.scoringTiles + 1 >= ws.minHopsForMax);
  return pruned ? null : viable;
}

/** Exact branch-and-bound search with a reachability bound and a visited-state cache. */
const dfsStep: (ws: SolverWorkspace) => Recurse = (ws) => {
  const step: Recurse = (pos, rawPoints, beaconsHit, depth) => {
    if (ws.aborted || depth >= MAX_SEARCH_DEPTH) return;
    if (++ws.nodesVisited > ws.maxNodes) {
      ws.aborted = true;
      return;
    }
    if (ws.graph.useExactStateCache) {
      const key = ws.afloatMask | (BigInt(ws.raftTwoMask) << 37n) | (BigInt(pos) << 45n);
      if (ws.visited.has(key)) return;
      ws.visited.add(key);
    }
    const viable = boundOrPrune(ws, pos, rawPoints, beaconsHit, depth);
    if (!viable) return;

    const prev = decrementDurability(ws, pos);
    const moves = getOrderedMoves(ws, pos, rawPoints);
    const pier = moves.find((to) => ws.graph.kinds.at(to) === "pier");
    if (viable.extraPoints === 0 && viable.extraBeacons === 0 && ws.escapeRouteCount >= 6 && pier !== undefined) {
      ws.pathTo.fill(pier, depth, depth + 1);
      recordEscape(ws, depth + 1, rawPoints, beaconsHit);
    } else {
      for (const to of moves) {
        if (ws.aborted) break;
        visitCandidate(ws, to, rawPoints, beaconsHit, depth, step);
      }
    }
    restoreDurability(ws, pos, prev);
  };
  return step;
};

/**
 * Computes Reef Max and the fewest hops achieving it. Returns null if the search exceeds maxNodes
 * or the board has no escape route.
 */
export function solveBoard(cells: readonly BoardCell[], maxNodes: number = MAX_DFS_NODES): BoardSolution | null {
  const graph = buildSolverGraph(cells);
  const ws: SolverWorkspace = {
    graph,
    durability: new Uint8Array(cells.map((c) => c.maxDurability)),
    collected: new Uint8Array(TOTAL_CELLS).fill(1, START_INDEX, START_INDEX + 1),
    afloatMask: cells.reduce((mask, c) => (c.maxDurability > 0 ? mask | bitOf(c.index) : mask), 0n),
    collectedMask: bitOf(START_INDEX),
    raftTwoMask: graph.raftSlot.reduce((mask, slot) => (slot >= 0 ? mask | (1 << slot) : mask), 0),
    visited: new Set<bigint>(),
    pathTo: new Int8Array(MAX_SEARCH_DEPTH),
    nodesVisited: 0,
    maxNodes,
    aborted: false,
    maxScore: -1,
    minHopsForMax: Infinity,
    optimalMoves: [],
    minEscapeJumps: Infinity,
    safeBailoutScore: 0,
    escapeRouteCount: 0,
  };

  runScoutPass(ws, 4, MAX_CANDS_PER_DEPTH, MAX_SCOUT_NODES);
  runScoutPass(ws, 18, 2, MAX_GREEDY_NODES);
  ws.nodesVisited = 0;
  dfsStep(ws)(START_INDEX, 0, 0, 0);

  if (ws.aborted || ws.escapeRouteCount === 0 || ws.maxScore < 0) return null;
  const { maxScore, minHopsForMax, optimalMoves, minEscapeJumps, safeBailoutScore, escapeRouteCount } = ws;
  return { maxScore, minHopsForMax, optimalMoves, minEscapeJumps, safeBailoutScore, escapeRouteCount };
}

function meetsQualityGate(cells: readonly BoardCell[], solution: BoardSolution, strict: boolean): boolean {
  const openings = buildSolverGraph(cells).edges.at(START_INDEX)?.length ?? 0;
  if (strict) {
    return (
      openings >= 4 &&
      solution.escapeRouteCount >= 6 &&
      solution.minEscapeJumps >= 2 &&
      solution.optimalMoves.length >= 5 &&
      solution.maxScore >= 360 &&
      solution.maxScore >= Math.max(120, solution.safeBailoutScore * 1.4)
    );
  }
  return (
    openings >= 3 && solution.escapeRouteCount >= 2 && solution.maxScore >= 240 && solution.optimalMoves.length >= 3
  );
}

function generateFromSeed(seedKey: string): Pick<GeneratedBoard, "cells" | "solution"> {
  let bestFallback: Pick<GeneratedBoard, "cells" | "solution"> | null = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const cells = buildCandidateCells(createMulberry32(fnv1aHash(`${seedKey}#v4-jump#${attempt}`)));
    const solution = solveBoard(cells, FAST_CANDIDATE_NODES);
    if (!solution) continue;
    if (meetsQualityGate(cells, solution, attempt < STRICT_ATTEMPTS)) return { cells, solution };
    if (!bestFallback || solution.maxScore > bestFallback.solution.maxScore) bestFallback = { cells, solution };
  }
  if (bestFallback) return bestFallback;

  for (let extra = 0; extra < 16; extra++) {
    const cells = buildCandidateCells(createMulberry32(fnv1aHash(`${seedKey}#v4-fallback#${extra}`)));
    const solution = solveBoard(cells, MAX_DFS_NODES * 3);
    if (solution) return { cells, solution };
  }
  throw new Error(`Unable to generate solvable Atoll board for seed ${seedKey}`);
}

/**
 * Generates the shared deterministic Daily Reef board for a given UTC YYYY-MM-DD date.
 */
export function generateDailyBoard(dateStr: string): GeneratedBoard {
  return {
    seedKey: dateStr,
    mode: "daily",
    puzzleNumber: getPuzzleNumber(dateStr),
    dateStr,
    ...generateFromSeed(dateStr),
  };
}

/**
 * Generates an unlimited Practice Reef board from a seed string.
 */
export function generatePracticeBoard(seedKey: string): GeneratedBoard {
  return { seedKey, mode: "practice", puzzleNumber: null, dateStr: seedKey, ...generateFromSeed(seedKey) };
}
