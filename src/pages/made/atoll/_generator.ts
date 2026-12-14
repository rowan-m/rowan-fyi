import {
  createMulberry32,
  fnv1aHash,
  getConditionById,
  getConditionForUtcDate,
  getPuzzleNumber,
  shuffleInPlace,
} from "./_prng";
import {
  CELL_POINTS,
  HEX_COORDS,
  HEX_DIRECTIONS,
  PIER_INDICES,
  START_INDEX,
  TOTAL_CELLS,
  axialToIndex,
  type BoardCell,
  type BoardSolution,
  type CellKind,
  type GeneratedBoard,
  type PlannedMove,
  type ReefConditionId,
  type ReefConditionSpec,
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

const KIND_STONE = 0;
const KIND_PIER = 1;
const KIND_BEACON = 2;
const KIND_PEARL = 3;
const KIND_GEM = 4;
const KIND_RAFT = 5;

const PIER_SET = new Set<number>(PIER_INDICES);
const BIT_MASK = new BigUint64Array(TOTAL_CELLS);
const BIT_TO_INDEX = new Map<bigint, number>();
let initPierMask = 0n;

for (let i = 0; i < TOTAL_CELLS; i++) {
  const bit = 1n << BigInt(i);
  BIT_MASK.fill(bit, i, i + 1);
  BIT_TO_INDEX.set(bit, i);
}
for (const p of PIER_INDICES) {
  initPierMask |= BIT_MASK.at(p) ?? 0n;
}
const PIER_MASK = initPierMask;

const START_JUMPS = [1, 2, 2] as const;
const RING1_JUMPS = [1, 2, 2, 3, 3] as const;
const RING2_JUMPS = [1, 2, 2, 3, 3, 4] as const;
const RING3_JUMPS = [1, 2, 3, 3, 4] as const;

function pointsForKind(kind: CellKind): number {
  switch (kind) {
    case "pearl":
      return CELL_POINTS.pearl;
    case "gem":
      return CELL_POINTS.gem;
    case "beacon":
      return CELL_POINTS.beacon;
    default:
      return 0;
  }
}

function kindCodeForCell(kind: CellKind): number {
  switch (kind) {
    case "pier":
      return KIND_PIER;
    case "beacon":
      return KIND_BEACON;
    case "pearl":
      return KIND_PEARL;
    case "gem":
      return KIND_GEM;
    case "raft":
      return KIND_RAFT;
    default:
      return KIND_STONE;
  }
}

function hexDistanceFromCenter(q: number, r: number): number {
  return (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
}

function pickFromPool<T>(rng: () => number, pool: readonly T[], fallback: T): T {
  return pool.at(Math.floor(rng() * pool.length)) ?? fallback;
}

function chooseJumpValue(rng: () => number, distFromCenter: number): number {
  if (distFromCenter === 0) return pickFromPool(rng, START_JUMPS, 2);
  if (distFromCenter === 1) return pickFromPool(rng, RING1_JUMPS, 2);
  if (distFromCenter === 2) return pickFromPool(rng, RING2_JUMPS, 2);
  return pickFromPool(rng, RING3_JUMPS, 2);
}

function pickBeaconIndices(rng: () => number, available: number[], beaconCount: number): number[] {
  if (beaconCount <= 0 || available.length === 0) return [];
  const first = available.at(0);
  if (first === undefined) return [];
  if (beaconCount === 1) return [first];

  const firstCoord = HEX_COORDS.at(first);
  const opposingHalf = firstCoord
    ? available.filter((idx) => {
        if (idx === first) return false;
        const candCoord = HEX_COORDS.at(idx);
        return candCoord !== undefined && candCoord.q * firstCoord.q + candCoord.r * firstCoord.r <= 0;
      })
    : [];

  if (opposingHalf.length > 0) {
    const chosenSecond = opposingHalf.at(Math.floor(rng() * opposingHalf.length)) ?? available.at(1);
    return chosenSecond !== undefined ? [first, chosenSecond] : [first];
  }

  const second = available.at(1);
  return second !== undefined ? [first, second] : [first];
}

function collectProtectedIndices(rng: () => number): Set<number> {
  const safeSet = new Set<number>();
  const startNeighbors: number[] = [];
  for (const dir of HEX_DIRECTIONS) {
    const idx = axialToIndex(dir.dq, dir.dr);
    if (idx !== undefined && !PIER_SET.has(idx)) {
      startNeighbors.push(idx);
    }
  }
  shuffleInPlace(rng, startNeighbors);
  for (const idx of startNeighbors.slice(0, 4)) {
    safeSet.add(idx);
  }

  for (const pierIdx of PIER_INDICES) {
    const pierCoord = HEX_COORDS.at(pierIdx);
    if (!pierCoord) continue;
    const pierNeighbors: number[] = [];
    for (const dir of HEX_DIRECTIONS) {
      const nIdx = axialToIndex(pierCoord.q + dir.dq, pierCoord.r + dir.dr);
      if (nIdx !== undefined && nIdx !== START_INDEX && !PIER_SET.has(nIdx)) {
        pierNeighbors.push(nIdx);
      }
    }
    shuffleInPlace(rng, pierNeighbors);
    const guardIdx = pierNeighbors.at(0);
    if (guardIdx !== undefined) {
      safeSet.add(guardIdx);
    }
  }

  return safeSet;
}

function buildCandidateCells(rng: () => number, condition: ReefConditionSpec): BoardCell[] {
  const protectedIndices = collectProtectedIndices(rng);

  const interiorPool: number[] = [];
  for (let i = 0; i < TOTAL_CELLS; i++) {
    if (i !== START_INDEX && !PIER_SET.has(i)) {
      interiorPool.push(i);
    }
  }
  shuffleInPlace(rng, interiorPool);

  const waterSet = new Set<number>();
  for (const idx of interiorPool) {
    if (waterSet.size >= condition.waterCount) break;
    if (!protectedIndices.has(idx)) {
      waterSet.add(idx);
    }
  }

  const landPool = interiorPool.filter((idx) => !waterSet.has(idx));
  const beaconIndices = pickBeaconIndices(rng, landPool, condition.beaconCount);
  const kindByIndex = new Map<number, CellKind>();

  for (const idx of beaconIndices) {
    kindByIndex.set(idx, "beacon");
  }

  const remainingLand = landPool.filter((idx) => !kindByIndex.has(idx));
  let cursor = 0;

  const assignBatch = (kind: CellKind, count: number): void => {
    for (let i = 0; i < count && cursor < remainingLand.length; i++, cursor++) {
      const targetIdx = remainingLand.at(cursor);
      if (targetIdx !== undefined) {
        kindByIndex.set(targetIdx, kind);
      }
    }
  };

  assignBatch("raft", condition.raftCount);
  assignBatch("gem", condition.gemCount);
  assignBatch("pearl", condition.pearlCount);

  return HEX_COORDS.map((coord) => {
    const i = coord.index;
    if (PIER_SET.has(i)) {
      return {
        index: i,
        q: coord.q,
        r: coord.r,
        row: coord.row,
        col: coord.col,
        kind: "pier",
        jump: 0,
        points: 0,
        maxDurability: 1,
      };
    }
    if (i === START_INDEX) {
      return {
        index: i,
        q: coord.q,
        r: coord.r,
        row: coord.row,
        col: coord.col,
        kind: "start",
        jump: chooseJumpValue(rng, 0),
        points: 0,
        maxDurability: 1,
      };
    }
    if (waterSet.has(i)) {
      return {
        index: i,
        q: coord.q,
        r: coord.r,
        row: coord.row,
        col: coord.col,
        kind: "water",
        jump: 0,
        points: 0,
        maxDurability: 0,
      };
    }

    const kind = kindByIndex.get(i) ?? "stone";
    const distFromCenter = hexDistanceFromCenter(coord.q, coord.r);
    const jump = chooseJumpValue(rng, distFromCenter);
    return {
      index: i,
      q: coord.q,
      r: coord.r,
      row: coord.row,
      col: coord.col,
      kind,
      jump,
      points: pointsForKind(kind),
      maxDurability: kind === "raft" ? 2 : 1,
    };
  });
}

interface SolverGraph {
  points: Int16Array;
  kinds: Uint8Array;
  raftSlot: Int8Array;
  useExactStateCache: boolean;
  normalEdges: number[][];
  gustEdges: number[][];
  outNorm: BigUint64Array;
  outGust: BigUint64Array;
  inNorm: BigUint64Array;
  inGust: BigUint64Array;
}

interface OrderedCandidate {
  to: number;
  usedGust: boolean;
  prio: number;
}

interface SolverWorkspace {
  graph: SolverGraph;
  durability: Uint8Array;
  collected: Uint8Array;
  afloatMask: bigint;
  collectedMask: bigint;
  raftTwoMask: number;
  visitedMaxGusts: Map<bigint, number>;
  pathTo: Int8Array;
  pathGust: Uint8Array;
  nodesVisited: number;
  maxNodes: number;
  aborted: boolean;
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: PlannedMove[];
  minEscapeJumps: number;
  safeBailoutScore: number;
  escapeRouteCount: number;
}

function populateEdgesForCell(
  q: number,
  r: number,
  jump: number,
  durability: Uint8Array,
  normalOut: number[],
  gustOut: number[],
): void {
  for (const dir of HEX_DIRECTIONS) {
    const exactIdx = axialToIndex(q + dir.dq * jump, r + dir.dr * jump);
    if (exactIdx !== undefined && (durability.at(exactIdx) ?? 0) > 0) {
      normalOut.push(exactIdx);
    }
    if (jump > 1) {
      const shortIdx = axialToIndex(q + dir.dq * (jump - 1), r + dir.dr * (jump - 1));
      if (shortIdx !== undefined && (durability.at(shortIdx) ?? 0) > 0) {
        gustOut.push(shortIdx);
      }
    }
    if (jump < 6) {
      const longIdx = axialToIndex(q + dir.dq * (jump + 1), r + dir.dr * (jump + 1));
      if (longIdx !== undefined && (durability.at(longIdx) ?? 0) > 0) {
        gustOut.push(longIdx);
      }
    }
  }
}

function buildSolverGraph(cells: readonly BoardCell[], initialDurability: Uint8Array): SolverGraph {
  const points = new Int16Array(TOTAL_CELLS);
  const kinds = new Uint8Array(TOTAL_CELLS);
  const raftSlot = new Int8Array(TOTAL_CELLS).fill(-1);
  let raftCount = 0;

  for (const cell of cells) {
    const i = cell.index;
    points.fill(cell.points, i, i + 1);
    kinds.fill(kindCodeForCell(cell.kind), i, i + 1);
    if (cell.maxDurability >= 2) {
      if (raftCount < MAX_TRACKED_RAFTS) {
        raftSlot.fill(raftCount, i, i + 1);
      }
      raftCount++;
    }
  }

  const normalEdges: number[][] = Array.from({ length: TOTAL_CELLS }, () => []);
  const gustEdges: number[][] = Array.from({ length: TOTAL_CELLS }, () => []);
  const outNorm = new BigUint64Array(TOTAL_CELLS);
  const outGust = new BigUint64Array(TOTAL_CELLS);
  const inNorm = new BigUint64Array(TOTAL_CELLS);
  const inGust = new BigUint64Array(TOTAL_CELLS);

  for (const cell of cells) {
    const u = cell.index;
    if ((initialDurability.at(u) ?? 0) === 0 || cell.kind === "pier" || cell.jump <= 0) {
      continue;
    }

    const nList = normalEdges.at(u);
    const gList = gustEdges.at(u);
    if (!nList || !gList) continue;

    populateEdgesForCell(cell.q, cell.r, cell.jump, initialDurability, nList, gList);
    const uBit = BIT_MASK.at(u) ?? 0n;

    let nMask = 0n;
    for (const v of nList) {
      nMask |= BIT_MASK.at(v) ?? 0n;
      inNorm.fill((inNorm.at(v) ?? 0n) | uBit, v, v + 1);
    }

    let gMask = 0n;
    for (const v of gList) {
      gMask |= BIT_MASK.at(v) ?? 0n;
      inGust.fill((inGust.at(v) ?? 0n) | uBit, v, v + 1);
    }

    outNorm.fill(nMask, u, u + 1);
    outGust.fill(gMask, u, u + 1);
  }

  return {
    points,
    kinds,
    raftSlot,
    useExactStateCache: raftCount <= MAX_TRACKED_RAFTS,
    normalEdges,
    gustEdges,
    outNorm,
    outGust,
    inNorm,
    inGust,
  };
}

function stepMask(src: bigint, allow: bigint, adj: BigUint64Array): bigint {
  let next = 0n;
  let rem = src;
  while (rem !== 0n) {
    const lsb = rem & -rem;
    rem ^= lsb;
    const idx = BIT_TO_INDEX.get(lsb);
    if (idx !== undefined) {
      next |= adj.at(idx) ?? 0n;
    }
  }
  return next & allow;
}

function floodMask(seed: bigint, allow: bigint, adj: BigUint64Array): bigint {
  let visited = seed;
  let frontier = seed;
  while (frontier !== 0n) {
    frontier = stepMask(frontier, allow, adj) & ~visited;
    visited |= frontier;
  }
  return visited;
}

function advanceGustLayer(prev: bigint, allow: bigint, norm: BigUint64Array, gust: BigUint64Array): bigint {
  const seed = stepMask(prev, allow, gust) & ~prev;
  if (seed === 0n) {
    return prev;
  }
  return floodMask(seed, allow, norm) | prev;
}

function sumUncollectedMask(
  mask: bigint,
  points: Int16Array,
  kinds: Uint8Array,
): { pts: number; beacons: number; scoringTiles: number } {
  let rem = mask;
  let pts = 0;
  let beacons = 0;
  let scoringTiles = 0;
  while (rem !== 0n) {
    const lsb = rem & -rem;
    rem ^= lsb;
    const idx = BIT_TO_INDEX.get(lsb);
    if (idx === undefined) continue;
    const cellPts = points.at(idx) ?? 0;
    pts += cellPts;
    if (cellPts > 0) {
      scoringTiles++;
    }
    if (kinds.at(idx) === KIND_BEACON) {
      beacons++;
    }
  }
  return { pts, beacons, scoringTiles };
}

function computeViableStats(
  ws: SolverWorkspace,
  pos: number,
  gustsLeft: number,
): { canReachPier: boolean; extraPoints: number; extraBeacons: number; scoringTiles: number } {
  const posBit = BIT_MASK.at(pos) ?? 0n;
  const posDur = ws.durability.at(pos) ?? 0;
  const allow = posDur > 1 ? ws.afloatMask : ws.afloatMask & ~posBit;
  const { outNorm, outGust, inNorm, inGust } = ws.graph;

  const f0 = floodMask(posBit, allow, outNorm);
  let f1 = f0;
  let f2 = f0;

  if (gustsLeft >= 1) {
    f1 = advanceGustLayer(f0, allow, outNorm, outGust);
    f2 = gustsLeft >= 2 ? advanceGustLayer(f1, allow, outNorm, outGust) : f1;
  }

  const pierReach = f2 & PIER_MASK;
  if (pierReach === 0n) {
    return { canReachPier: false, extraPoints: 0, extraBeacons: 0, scoringTiles: 0 };
  }

  const bwdAllow = f2 & ~PIER_MASK;
  const b0 = floodMask(pierReach, bwdAllow, inNorm);
  let via = f2 & b0;

  if (gustsLeft >= 1) {
    const b1 = advanceGustLayer(b0, bwdAllow, inNorm, inGust);
    if (gustsLeft === 1) {
      via |= f0 & b1;
    } else {
      const b2 = advanceGustLayer(b1, bwdAllow, inNorm, inGust);
      via |= (f0 & b2) | (f1 & b1);
    }
  }

  const sum = sumUncollectedMask(via & ~ws.collectedMask, ws.graph.points, ws.graph.kinds);
  return {
    canReachPier: true,
    extraPoints: sum.pts,
    extraBeacons: sum.beacons,
    scoringTiles: sum.scoringTiles,
  };
}

function encodeExactVisitKey(ws: SolverWorkspace, pos: number): bigint {
  return ws.afloatMask | (BigInt(ws.raftTwoMask) << 37n) | (BigInt(pos) << 45n);
}

function recordEscape(ws: SolverWorkspace, hops: number, rawPoints: number, beaconsHit: number): void {
  const escapedScore = rawPoints * (1 + beaconsHit);
  ws.escapeRouteCount++;
  if (hops < ws.minEscapeJumps) {
    ws.minEscapeJumps = hops;
  }
  if (hops <= 4 && escapedScore > ws.safeBailoutScore) {
    ws.safeBailoutScore = escapedScore;
  }

  const strictlyBetterScore = escapedScore > ws.maxScore;
  const tiedScoreFewerHops = escapedScore === ws.maxScore && hops < ws.minHopsForMax;
  if (strictlyBetterScore || tiedScoreFewerHops) {
    ws.maxScore = escapedScore;
    ws.minHopsForMax = hops;
    const best: PlannedMove[] = [];
    for (let i = 0; i < hops; i++) {
      best.push({
        to: ws.pathTo.at(i) ?? 0,
        usedGust: (ws.pathGust.at(i) ?? 0) === 1,
      });
    }
    ws.optimalMoves = best;
  }
}

function computeCandidatePriority(ws: SolverWorkspace, to: number, usedGust: boolean, rawPoints: number): number {
  const kind = ws.graph.kinds.at(to) ?? KIND_STONE;
  let base = 10;
  if (kind === KIND_PIER) {
    base = rawPoints >= 200 ? 640 : 280;
  } else if ((ws.collected.at(to) ?? 0) === 0) {
    if (kind === KIND_BEACON) base = 950;
    else if (kind === KIND_GEM) base = 760;
    else if (kind === KIND_PEARL) base = 660;
    else if (kind === KIND_RAFT) base = 160;
    else base = 40;
  }
  return usedGust ? base - 110 : base;
}

function appendCandidates(
  out: OrderedCandidate[],
  ws: SolverWorkspace,
  targets: readonly number[],
  usedGust: boolean,
  rawPoints: number,
): void {
  for (const to of targets) {
    if (out.length >= MAX_CANDS_PER_DEPTH) break;
    if ((ws.durability.at(to) ?? 0) === 0) continue;
    out.push({
      to,
      usedGust,
      prio: computeCandidatePriority(ws, to, usedGust, rawPoints),
    });
  }
}

function getOrderedMoves(ws: SolverWorkspace, pos: number, gustsLeft: number, rawPoints: number): OrderedCandidate[] {
  const out: OrderedCandidate[] = [];
  appendCandidates(out, ws, ws.graph.normalEdges.at(pos) ?? [], false, rawPoints);
  if (gustsLeft > 0) {
    appendCandidates(out, ws, ws.graph.gustEdges.at(pos) ?? [], true, rawPoints);
  }
  out.sort((a, b) => b.prio - a.prio);
  return out;
}

function decrementCurrentDurability(ws: SolverWorkspace, pos: number): number {
  const posDur = ws.durability.at(pos) ?? 0;
  const nextDur = Math.max(0, posDur - 1);
  ws.durability.fill(nextDur, pos, pos + 1);
  const rSlot = ws.graph.raftSlot.at(pos) ?? -1;
  if (rSlot >= 0 && nextDur < 2) {
    ws.raftTwoMask &= ~(1 << rSlot);
  }
  if (nextDur === 0) {
    ws.afloatMask &= ~(BIT_MASK.at(pos) ?? 0n);
  }
  return posDur;
}

function restoreCurrentDurability(ws: SolverWorkspace, pos: number, prevDur: number): void {
  ws.durability.fill(prevDur, pos, pos + 1);
  const rSlot = ws.graph.raftSlot.at(pos) ?? -1;
  if (rSlot >= 0 && prevDur >= 2) {
    ws.raftTwoMask |= 1 << rSlot;
  }
  if (prevDur > 0) {
    ws.afloatMask |= BIT_MASK.at(pos) ?? 0n;
  }
}

function markCollected(ws: SolverWorkspace, idx: number): void {
  ws.collected.fill(1, idx, idx + 1);
  ws.collectedMask |= BIT_MASK.at(idx) ?? 0n;
}

function unmarkCollected(ws: SolverWorkspace, idx: number): void {
  ws.collected.fill(0, idx, idx + 1);
  ws.collectedMask &= ~(BIT_MASK.at(idx) ?? 0n);
}

interface ScoutLimits {
  maxDepth: number;
  maxBranch: number;
  maxNodes: number;
}

function runScoutPass(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
  limits: ScoutLimits,
): void {
  if (ws.nodesVisited >= limits.maxNodes || depth >= limits.maxDepth) {
    return;
  }
  ws.nodesVisited++;

  const posDur = decrementCurrentDurability(ws, pos);
  const moves = getOrderedMoves(ws, pos, gustsLeft, rawPoints);
  const limit = Math.min(limits.maxBranch, moves.length);
  const nextDepth = depth + 1;

  for (let i = 0; i < limit && ws.nodesVisited < limits.maxNodes; i++) {
    const cand = moves.at(i);
    if (!cand) continue;
    ws.pathTo.fill(cand.to, depth, depth + 1);
    ws.pathGust.fill(cand.usedGust ? 1 : 0, depth, depth + 1);

    const firstVisit = (ws.collected.at(cand.to) ?? 0) === 0;
    const gainPts = firstVisit ? (ws.graph.points.at(cand.to) ?? 0) : 0;
    const gainBeacon = firstVisit && ws.graph.kinds.at(cand.to) === KIND_BEACON ? 1 : 0;

    if (ws.graph.kinds.at(cand.to) === KIND_PIER) {
      recordEscape(ws, nextDepth, rawPoints + gainPts, beaconsHit + gainBeacon);
      continue;
    }

    if (firstVisit) markCollected(ws, cand.to);
    runScoutPass(
      ws,
      cand.to,
      rawPoints + gainPts,
      beaconsHit + gainBeacon,
      cand.usedGust ? gustsLeft - 1 : gustsLeft,
      nextDepth,
      limits,
    );
    if (firstVisit) unmarkCollected(ws, cand.to);
  }

  restoreCurrentDurability(ws, pos, posDur);
}

function tryEarlyPierShortcut(
  ws: SolverWorkspace,
  moves: readonly OrderedCandidate[],
  depth: number,
  rawPoints: number,
  beaconsHit: number,
): boolean {
  for (const cand of moves) {
    if (ws.graph.kinds.at(cand.to) !== KIND_PIER) continue;
    ws.pathTo.fill(cand.to, depth, depth + 1);
    ws.pathGust.fill(cand.usedGust ? 1 : 0, depth, depth + 1);
    recordEscape(ws, depth + 1, rawPoints, beaconsHit);
    return true;
  }
  return false;
}

function exploreDfsCandidates(
  ws: SolverWorkspace,
  moves: readonly OrderedCandidate[],
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  const nextDepth = depth + 1;
  for (const cand of moves) {
    if (ws.aborted) break;
    ws.pathTo.fill(cand.to, depth, depth + 1);
    ws.pathGust.fill(cand.usedGust ? 1 : 0, depth, depth + 1);

    const firstVisit = (ws.collected.at(cand.to) ?? 0) === 0;
    const gainPts = firstVisit ? (ws.graph.points.at(cand.to) ?? 0) : 0;
    const gainBeacon = firstVisit && ws.graph.kinds.at(cand.to) === KIND_BEACON ? 1 : 0;

    if (ws.graph.kinds.at(cand.to) === KIND_PIER) {
      recordEscape(ws, nextDepth, rawPoints + gainPts, beaconsHit + gainBeacon);
      continue;
    }

    if (firstVisit) markCollected(ws, cand.to);
    const nextGusts = cand.usedGust ? gustsLeft - 1 : gustsLeft;
    dfsStep(ws, cand.to, rawPoints + gainPts, beaconsHit + gainBeacon, nextGusts, nextDepth);
    if (firstVisit) unmarkCollected(ws, cand.to);
  }
}

function dfsStepNext(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  const viable = computeViableStats(ws, pos, gustsLeft);
  if (!viable.canReachPier) {
    return;
  }

  const upperScore = (rawPoints + viable.extraPoints) * (1 + beaconsHit + viable.extraBeacons);
  if (upperScore < ws.maxScore) {
    return;
  }
  if (upperScore === ws.maxScore && depth + viable.scoringTiles + 1 >= ws.minHopsForMax) {
    return;
  }

  const posDur = decrementCurrentDurability(ws, pos);
  const moves = getOrderedMoves(ws, pos, gustsLeft, rawPoints);

  if (moves.length === 0) {
    restoreCurrentDurability(ws, pos, posDur);
    return;
  }

  const canSkipRest =
    viable.extraPoints === 0 &&
    viable.extraBeacons === 0 &&
    ws.escapeRouteCount >= 6 &&
    tryEarlyPierShortcut(ws, moves, depth, rawPoints, beaconsHit);

  if (!canSkipRest) {
    exploreDfsCandidates(ws, moves, rawPoints, beaconsHit, gustsLeft, depth);
  }

  restoreCurrentDurability(ws, pos, posDur);
}

function dfsStep(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  if (ws.aborted || depth >= MAX_SEARCH_DEPTH) return;
  ws.nodesVisited++;
  if (ws.nodesVisited > ws.maxNodes) {
    ws.aborted = true;
    return;
  }

  if (ws.graph.useExactStateCache) {
    const stateKey = encodeExactVisitKey(ws, pos);
    const prevGusts = ws.visitedMaxGusts.get(stateKey);
    if (prevGusts !== undefined && prevGusts >= gustsLeft) {
      return;
    }
    ws.visitedMaxGusts.set(stateKey, gustsLeft);
  }

  dfsStepNext(ws, pos, rawPoints, beaconsHit, gustsLeft, depth);
}

/**
 * Exact Scout + 64-bit BigInt Viable-Subgraph Branch-and-Bound solver computing Reef Max and minHopsForMax.
 * Returns null if the search tree exceeds maxNodes or has no escape route.
 */
export function solveBoard(
  cells: readonly BoardCell[],
  windGusts: number,
  maxNodes: number = MAX_DFS_NODES,
): BoardSolution | null {
  const durability = new Uint8Array(TOTAL_CELLS);
  const collected = new Uint8Array(TOTAL_CELLS);
  let afloatMask = 0n;

  for (const cell of cells) {
    const i = cell.index;
    durability.fill(cell.maxDurability, i, i + 1);
    if (cell.maxDurability > 0) {
      afloatMask |= BIT_MASK.at(i) ?? 0n;
    }
  }
  collected.fill(1, START_INDEX, START_INDEX + 1);

  const graph = buildSolverGraph(cells, durability);
  let raftTwoMask = 0;
  for (let i = 0; i < TOTAL_CELLS; i++) {
    const slot = graph.raftSlot.at(i) ?? -1;
    if (slot >= 0) {
      raftTwoMask |= 1 << slot;
    }
  }

  const ws: SolverWorkspace = {
    graph,
    durability,
    collected,
    afloatMask,
    collectedMask: BIT_MASK.at(START_INDEX) ?? 0n,
    raftTwoMask,
    visitedMaxGusts: new Map<bigint, number>(),
    pathTo: new Int8Array(MAX_SEARCH_DEPTH),
    pathGust: new Uint8Array(MAX_SEARCH_DEPTH),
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

  runScoutPass(ws, START_INDEX, 0, 0, windGusts, 0, {
    maxDepth: 4,
    maxBranch: MAX_CANDS_PER_DEPTH,
    maxNodes: MAX_SCOUT_NODES,
  });
  ws.nodesVisited = 0;
  runScoutPass(ws, START_INDEX, 0, 0, windGusts, 0, {
    maxDepth: 18,
    maxBranch: 2,
    maxNodes: MAX_GREEDY_NODES,
  });
  ws.nodesVisited = 0;
  dfsStep(ws, START_INDEX, 0, 0, windGusts, 0);

  if (ws.aborted || ws.escapeRouteCount === 0 || ws.maxScore < 0) {
    return null;
  }

  return {
    maxScore: ws.maxScore,
    minHopsForMax: ws.minHopsForMax,
    optimalMoves: ws.optimalMoves,
    minEscapeJumps: ws.minEscapeJumps,
    safeBailoutScore: ws.safeBailoutScore,
    escapeRouteCount: ws.escapeRouteCount,
  };
}

function countOpeningMoves(cells: readonly BoardCell[], windGusts: number): number {
  const startCell = cells.at(START_INDEX);
  if (!startCell || startCell.jump <= 0) return 0;

  const reached = new Set<number>();
  const distances = [startCell.jump];
  if (windGusts > 0) {
    if (startCell.jump > 1) distances.push(startCell.jump - 1);
    distances.push(startCell.jump + 1);
  }
  for (const dir of HEX_DIRECTIONS) {
    for (const dist of distances) {
      const idx = axialToIndex(startCell.q + dir.dq * dist, startCell.r + dir.dr * dist);
      if (idx !== undefined && (cells.at(idx)?.maxDurability ?? 0) > 0) {
        reached.add(idx);
      }
    }
  }
  return reached.size;
}

function meetsQualityGate(
  cells: readonly BoardCell[],
  solution: BoardSolution,
  windGusts: number,
  strict: boolean,
): boolean {
  const openingCount = countOpeningMoves(cells, windGusts);
  if (strict) {
    return (
      openingCount >= 4 &&
      solution.escapeRouteCount >= 6 &&
      solution.minEscapeJumps >= 2 &&
      solution.optimalMoves.length >= 5 &&
      solution.maxScore >= 360 &&
      solution.maxScore >= Math.max(120, solution.safeBailoutScore * 1.4)
    );
  }
  return (
    openingCount >= 3 && solution.escapeRouteCount >= 2 && solution.maxScore >= 240 && solution.optimalMoves.length >= 3
  );
}

function generateFromSeed(
  seedKey: string,
  mode: "daily" | "practice",
  puzzleNumber: number | null,
  dateStr: string,
  condition: ReefConditionSpec,
): GeneratedBoard {
  let bestFallback: { cells: BoardCell[]; solution: BoardSolution } | null = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const rng = createMulberry32(fnv1aHash(`${seedKey}#v4-jump#${attempt}`));
    const cells = buildCandidateCells(rng, condition);
    const solution = solveBoard(cells, condition.windGusts, FAST_CANDIDATE_NODES);
    if (!solution) {
      continue;
    }

    if (!bestFallback || solution.maxScore > bestFallback.solution.maxScore) {
      bestFallback = { cells, solution };
    }

    const strict = attempt < STRICT_ATTEMPTS;
    if (meetsQualityGate(cells, solution, condition.windGusts, strict)) {
      return {
        seedKey,
        mode,
        puzzleNumber,
        dateStr,
        condition,
        cells,
        solution,
      };
    }
  }

  if (bestFallback) {
    return {
      seedKey,
      mode,
      puzzleNumber,
      dateStr,
      condition,
      cells: bestFallback.cells,
      solution: bestFallback.solution,
    };
  }

  for (let extra = 0; extra < 16; extra++) {
    const rng = createMulberry32(fnv1aHash(`${seedKey}#v4-fallback#${extra}`));
    const cells = buildCandidateCells(rng, condition);
    const solution = solveBoard(cells, condition.windGusts, MAX_DFS_NODES * 3);
    if (solution) {
      return {
        seedKey,
        mode,
        puzzleNumber,
        dateStr,
        condition,
        cells,
        solution,
      };
    }
  }

  throw new Error(`Unable to generate solvable Atoll board for seed ${seedKey}`);
}

/**
 * Generates the shared deterministic Daily Reef board for a given UTC YYYY-MM-DD date.
 */
export function generateDailyBoard(dateStr: string): GeneratedBoard {
  const condition = getConditionForUtcDate(dateStr);
  const puzzleNumber = getPuzzleNumber(dateStr);
  return generateFromSeed(dateStr, "daily", puzzleNumber, dateStr, condition);
}

/**
 * Generates an unlimited Practice Reef board from a seed string and optional condition.
 */
export function generatePracticeBoard(seedKey: string, conditionId: ReefConditionId = "calm-lagoon"): GeneratedBoard {
  const condition = getConditionById(conditionId);
  return generateFromSeed(seedKey, "practice", null, seedKey, condition);
}
