import { HEX_DIRECTIONS } from "./_engine";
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
const BIT_LO = new Int32Array(TOTAL_CELLS);
const BIT_HI = new Int32Array(TOTAL_CELLS);
let initPierLo = 0;
let initPierHi = 0;

for (let i = 0; i < TOTAL_CELLS; i++) {
  if (i < 32) {
    BIT_LO.fill(1 << i, i, i + 1);
  } else {
    BIT_HI.fill(1 << (i - 32), i, i + 1);
  }
}
for (const p of PIER_INDICES) {
  initPierLo |= BIT_LO.at(p) ?? 0;
  initPierHi |= BIT_HI.at(p) ?? 0;
}
const PIER_LO = initPierLo;
const PIER_HI = initPierHi;

const START_JUMPS = [1, 2, 2] as const;
const RING1_JUMPS = [1, 2, 2, 3, 3] as const;
const RING2_JUMPS = [1, 2, 2, 3, 3, 4] as const;
const RING3_JUMPS = [1, 2, 3, 3, 4] as const;

function pointsForKind(kind: CellKind): number {
  switch (kind) {
    case "stone":
      return CELL_POINTS.stone;
    case "raft":
      return CELL_POINTS.raft;
    case "pearl":
      return CELL_POINTS.pearl;
    case "gem":
      return CELL_POINTS.gem;
    case "beacon":
      return CELL_POINTS.beacon;
    case "start":
    case "pier":
    case "water":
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

function chooseJumpValue(rng: () => number, kind: CellKind, distFromCenter: number): number {
  if (kind === "pier" || kind === "water") {
    return 0;
  }
  if (kind === "start" || distFromCenter === 0) {
    return pickFromPool(rng, START_JUMPS, 2);
  }
  if (distFromCenter === 1) {
    return pickFromPool(rng, RING1_JUMPS, 2);
  }
  if (distFromCenter === 2) {
    return pickFromPool(rng, RING2_JUMPS, 2);
  }
  return pickFromPool(rng, RING3_JUMPS, 2);
}

function pickBeaconIndices(rng: () => number, available: number[], beaconCount: number): number[] {
  if (beaconCount <= 0 || available.length === 0) {
    return [];
  }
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
        coordLabel: coord.coordLabel,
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
        coordLabel: coord.coordLabel,
        kind: "start",
        jump: chooseJumpValue(rng, "start", 0),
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
        coordLabel: coord.coordLabel,
        kind: "water",
        jump: 0,
        points: 0,
        maxDurability: 0,
      };
    }

    const kind = kindByIndex.get(i) ?? "stone";
    const distFromCenter = hexDistanceFromCenter(coord.q, coord.r);
    const jump = chooseJumpValue(rng, kind, distFromCenter);
    return {
      index: i,
      q: coord.q,
      r: coord.r,
      row: coord.row,
      col: coord.col,
      coordLabel: coord.coordLabel,
      kind,
      jump,
      points: pointsForKind(kind),
      maxDurability: kind === "raft" ? 2 : 1,
    };
  });
}

interface SolverGraph {
  jumps: Int8Array;
  points: Int16Array;
  kinds: Uint8Array;
  raftSlot: Int8Array;
  useExactStateCache: boolean;
  normalEdges: number[][];
  gustEdges: number[][];
  outNormLo: Int32Array;
  outNormHi: Int32Array;
  outGustLo: Int32Array;
  outGustHi: Int32Array;
  inNormLo: Int32Array;
  inNormHi: Int32Array;
  inGustLo: Int32Array;
  inGustHi: Int32Array;
}

interface SolverWorkspace {
  graph: SolverGraph;
  durability: Uint8Array;
  collected: Uint8Array;
  afloatLo: number;
  afloatHi: number;
  collectedLo: number;
  collectedHi: number;
  raftTwoMask: number;
  visitedMaxGusts: Map<number, number>;
  pathTo: Int8Array;
  pathGust: Uint8Array;
  candTo: Int8Array;
  candGust: Uint8Array;
  candPrio: Int16Array;
  tmpLo: number;
  tmpHi: number;
  nodesVisited: number;
  maxNodes: number;
  aborted: boolean;
  maxScore: number;
  minHopsForMax: number;
  optimalMoves: PlannedMove[];
  minEscapeJumps: number;
  safeBailoutScore: number;
  escapeRouteCount: number;
  strandedTrapCount: number;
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
  const jumps = new Int8Array(TOTAL_CELLS);
  const points = new Int16Array(TOTAL_CELLS);
  const kinds = new Uint8Array(TOTAL_CELLS);
  const raftSlot = new Int8Array(TOTAL_CELLS);
  raftSlot.fill(-1);
  let raftCount = 0;

  for (const cell of cells) {
    const i = cell.index;
    jumps.fill(cell.jump, i, i + 1);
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
  const outNormLo = new Int32Array(TOTAL_CELLS);
  const outNormHi = new Int32Array(TOTAL_CELLS);
  const outGustLo = new Int32Array(TOTAL_CELLS);
  const outGustHi = new Int32Array(TOTAL_CELLS);
  const inNormLo = new Int32Array(TOTAL_CELLS);
  const inNormHi = new Int32Array(TOTAL_CELLS);
  const inGustLo = new Int32Array(TOTAL_CELLS);
  const inGustHi = new Int32Array(TOTAL_CELLS);

  for (const coord of HEX_COORDS) {
    const u = coord.index;
    const jump = jumps.at(u) ?? 0;
    const kind = kinds.at(u) ?? KIND_STONE;
    if ((initialDurability.at(u) ?? 0) === 0 || kind === KIND_PIER || jump <= 0) {
      continue;
    }

    const nList = normalEdges.at(u);
    const gList = gustEdges.at(u);
    if (!nList || !gList) continue;

    populateEdgesForCell(coord.q, coord.r, jump, initialDurability, nList, gList);
    const uLo = BIT_LO.at(u) ?? 0;
    const uHi = BIT_HI.at(u) ?? 0;
    let nLo = 0;
    let nHi = 0;
    for (const v of nList) {
      nLo |= BIT_LO.at(v) ?? 0;
      nHi |= BIT_HI.at(v) ?? 0;
      inNormLo.fill((inNormLo.at(v) ?? 0) | uLo, v, v + 1);
      inNormHi.fill((inNormHi.at(v) ?? 0) | uHi, v, v + 1);
    }

    let gLo = 0;
    let gHi = 0;
    for (const v of gList) {
      gLo |= BIT_LO.at(v) ?? 0;
      gHi |= BIT_HI.at(v) ?? 0;
      inGustLo.fill((inGustLo.at(v) ?? 0) | uLo, v, v + 1);
      inGustHi.fill((inGustHi.at(v) ?? 0) | uHi, v, v + 1);
    }

    outNormLo.fill(nLo, u, u + 1);
    outNormHi.fill(nHi, u, u + 1);
    outGustLo.fill(gLo, u, u + 1);
    outGustHi.fill(gHi, u, u + 1);
  }

  return {
    jumps,
    points,
    kinds,
    raftSlot,
    useExactStateCache: raftCount <= MAX_TRACKED_RAFTS,
    normalEdges,
    gustEdges,
    outNormLo,
    outNormHi,
    outGustLo,
    outGustHi,
    inNormLo,
    inNormHi,
    inGustLo,
    inGustHi,
  };
}

function stepMaskInto(
  ws: SolverWorkspace,
  srcLo: number,
  srcHi: number,
  allowLo: number,
  allowHi: number,
  adjLo: Int32Array,
  adjHi: Int32Array,
): void {
  let nextLo = 0;
  let nextHi = 0;

  let remLo = srcLo;
  while (remLo !== 0) {
    const lsb = remLo & -remLo;
    remLo ^= lsb;
    const idx = 31 - Math.clz32(lsb);
    nextLo |= adjLo.at(idx) ?? 0;
    nextHi |= adjHi.at(idx) ?? 0;
  }

  let remHi = srcHi;
  while (remHi !== 0) {
    const lsb = remHi & -remHi;
    remHi ^= lsb;
    const idx = 63 - Math.clz32(lsb);
    nextLo |= adjLo.at(idx) ?? 0;
    nextHi |= adjHi.at(idx) ?? 0;
  }

  ws.tmpLo = nextLo & allowLo;
  ws.tmpHi = nextHi & allowHi;
}

function floodMaskInto(
  ws: SolverWorkspace,
  seedLo: number,
  seedHi: number,
  allowLo: number,
  allowHi: number,
  adjLo: Int32Array,
  adjHi: Int32Array,
): void {
  let visLo = seedLo;
  let visHi = seedHi;
  let fLo = seedLo;
  let fHi = seedHi;

  while (fLo !== 0 || fHi !== 0) {
    stepMaskInto(ws, fLo, fHi, allowLo, allowHi, adjLo, adjHi);
    fLo = ws.tmpLo & ~visLo;
    fHi = ws.tmpHi & ~visHi;
    visLo |= fLo;
    visHi |= fHi;
  }

  ws.tmpLo = visLo;
  ws.tmpHi = visHi;
}

function sumUncollectedMask(
  mask: number,
  bitOffset: number,
  points: Int16Array,
  kinds: Uint8Array,
): { pts: number; beacons: number; scoringTiles: number } {
  let rem = mask;
  let pts = 0;
  let beacons = 0;
  let scoringTiles = 0;
  while (rem !== 0) {
    const lsb = rem & -rem;
    rem ^= lsb;
    const idx = bitOffset + (31 - Math.clz32(lsb));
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

function advanceGustLayerInto(
  ws: SolverWorkspace,
  prevLo: number,
  prevHi: number,
  allowLo: number,
  allowHi: number,
  normLo: Int32Array,
  normHi: Int32Array,
  gustLo: Int32Array,
  gustHi: Int32Array,
): void {
  stepMaskInto(ws, prevLo, prevHi, allowLo, allowHi, gustLo, gustHi);
  const seedLo = ws.tmpLo & ~prevLo;
  const seedHi = ws.tmpHi & ~prevHi;
  if (seedLo === 0 && seedHi === 0) {
    ws.tmpLo = prevLo;
    ws.tmpHi = prevHi;
    return;
  }
  floodMaskInto(ws, seedLo, seedHi, allowLo, allowHi, normLo, normHi);
  ws.tmpLo |= prevLo;
  ws.tmpHi |= prevHi;
}

function computeViableStats(
  ws: SolverWorkspace,
  pos: number,
  gustsLeft: number,
): { canReachPier: boolean; extraPoints: number; extraBeacons: number; scoringTiles: number } {
  const posLo = BIT_LO.at(pos) ?? 0;
  const posHi = BIT_HI.at(pos) ?? 0;
  const posDur = ws.durability.at(pos) ?? 0;
  const allowLo = posDur > 1 ? ws.afloatLo : ws.afloatLo & ~posLo;
  const allowHi = posDur > 1 ? ws.afloatHi : ws.afloatHi & ~posHi;
  const { outNormLo, outNormHi, outGustLo, outGustHi, inNormLo, inNormHi, inGustLo, inGustHi } = ws.graph;

  floodMaskInto(ws, posLo, posHi, allowLo, allowHi, outNormLo, outNormHi);
  const f0Lo = ws.tmpLo;
  const f0Hi = ws.tmpHi;
  let f1Lo = f0Lo;
  let f1Hi = f0Hi;
  let f2Lo = f0Lo;
  let f2Hi = f0Hi;

  if (gustsLeft >= 1) {
    advanceGustLayerInto(ws, f0Lo, f0Hi, allowLo, allowHi, outNormLo, outNormHi, outGustLo, outGustHi);
    f1Lo = ws.tmpLo;
    f1Hi = ws.tmpHi;
    f2Lo = f1Lo;
    f2Hi = f1Hi;
    if (gustsLeft >= 2) {
      advanceGustLayerInto(ws, f1Lo, f1Hi, allowLo, allowHi, outNormLo, outNormHi, outGustLo, outGustHi);
      f2Lo = ws.tmpLo;
      f2Hi = ws.tmpHi;
    }
  }

  const pierReachLo = f2Lo & PIER_LO;
  const pierReachHi = f2Hi & PIER_HI;
  if (pierReachLo === 0 && pierReachHi === 0) {
    return { canReachPier: false, extraPoints: 0, extraBeacons: 0, scoringTiles: 0 };
  }

  const bwdAllowLo = f2Lo & ~PIER_LO;
  const bwdAllowHi = f2Hi & ~PIER_HI;
  floodMaskInto(ws, pierReachLo, pierReachHi, bwdAllowLo, bwdAllowHi, inNormLo, inNormHi);
  const b0Lo = ws.tmpLo;
  const b0Hi = ws.tmpHi;
  let viaLo = f2Lo & b0Lo;
  let viaHi = f2Hi & b0Hi;

  if (gustsLeft >= 1) {
    advanceGustLayerInto(ws, b0Lo, b0Hi, bwdAllowLo, bwdAllowHi, inNormLo, inNormHi, inGustLo, inGustHi);
    const b1Lo = ws.tmpLo;
    const b1Hi = ws.tmpHi;
    if (gustsLeft === 1) {
      viaLo |= f0Lo & b1Lo;
      viaHi |= f0Hi & b1Hi;
    } else {
      advanceGustLayerInto(ws, b1Lo, b1Hi, bwdAllowLo, bwdAllowHi, inNormLo, inNormHi, inGustLo, inGustHi);
      viaLo |= (f0Lo & ws.tmpLo) | (f1Lo & b1Lo);
      viaHi |= (f0Hi & ws.tmpHi) | (f1Hi & b1Hi);
    }
  }

  const loSum = sumUncollectedMask(viaLo & ~ws.collectedLo, 0, ws.graph.points, ws.graph.kinds);
  const hiSum = sumUncollectedMask(viaHi & ~ws.collectedHi, 32, ws.graph.points, ws.graph.kinds);

  return {
    canReachPier: true,
    extraPoints: loSum.pts + hiSum.pts,
    extraBeacons: loSum.beacons + hiSum.beacons,
    scoringTiles: loSum.scoringTiles + hiSum.scoringTiles,
  };
}

function encodeExactVisitKey(ws: SolverWorkspace, pos: number): number {
  const hiWord = (ws.afloatHi & 0x1f) | ((ws.raftTwoMask & 0xff) << 5) | ((pos & 0x3f) << 13);
  return hiWord * 4294967296 + (ws.afloatLo >>> 0);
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

function sortOrderedMoves(ws: SolverWorkspace, baseOffset: number, count: number): void {
  for (let i = 1; i < count; i++) {
    const keyTo = ws.candTo.at(baseOffset + i) ?? 0;
    const keyGust = ws.candGust.at(baseOffset + i) ?? 0;
    const keyPrio = ws.candPrio.at(baseOffset + i) ?? 0;
    let j = i - 1;
    while (j >= 0 && (ws.candPrio.at(baseOffset + j) ?? 0) < keyPrio) {
      ws.candTo.fill(ws.candTo.at(baseOffset + j) ?? 0, baseOffset + j + 1, baseOffset + j + 2);
      ws.candGust.fill(ws.candGust.at(baseOffset + j) ?? 0, baseOffset + j + 1, baseOffset + j + 2);
      ws.candPrio.fill(ws.candPrio.at(baseOffset + j) ?? 0, baseOffset + j + 1, baseOffset + j + 2);
      j--;
    }
    ws.candTo.fill(keyTo, baseOffset + j + 1, baseOffset + j + 2);
    ws.candGust.fill(keyGust, baseOffset + j + 1, baseOffset + j + 2);
    ws.candPrio.fill(keyPrio, baseOffset + j + 1, baseOffset + j + 2);
  }
}

function appendCandidateGroup(
  ws: SolverWorkspace,
  targets: readonly number[],
  usedGust: boolean,
  rawPoints: number,
  baseOffset: number,
  startCount: number,
): number {
  let count = startCount;
  for (const to of targets) {
    if ((ws.durability.at(to) ?? 0) === 0 || count >= MAX_CANDS_PER_DEPTH) {
      continue;
    }
    const prio = computeCandidatePriority(ws, to, usedGust, rawPoints);
    const slot = baseOffset + count;
    ws.candTo.fill(to, slot, slot + 1);
    ws.candGust.fill(usedGust ? 1 : 0, slot, slot + 1);
    ws.candPrio.fill(prio, slot, slot + 1);
    count++;
  }
  return count;
}

function collectOrderedMoves(
  ws: SolverWorkspace,
  pos: number,
  gustsLeft: number,
  rawPoints: number,
  depth: number,
): number {
  const baseOffset = depth * MAX_CANDS_PER_DEPTH;
  const normalTargets = ws.graph.normalEdges.at(pos) ?? [];
  let count = appendCandidateGroup(ws, normalTargets, false, rawPoints, baseOffset, 0);

  if (gustsLeft > 0) {
    const gustTargets = ws.graph.gustEdges.at(pos) ?? [];
    count = appendCandidateGroup(ws, gustTargets, true, rawPoints, baseOffset, count);
  }

  sortOrderedMoves(ws, baseOffset, count);
  return count;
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
    ws.afloatLo &= ~(BIT_LO.at(pos) ?? 0);
    ws.afloatHi &= ~(BIT_HI.at(pos) ?? 0);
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
    ws.afloatLo |= BIT_LO.at(pos) ?? 0;
    ws.afloatHi |= BIT_HI.at(pos) ?? 0;
  }
}

function markCollected(ws: SolverWorkspace, idx: number): void {
  ws.collected.fill(1, idx, idx + 1);
  ws.collectedLo |= BIT_LO.at(idx) ?? 0;
  ws.collectedHi |= BIT_HI.at(idx) ?? 0;
}

function unmarkCollected(ws: SolverWorkspace, idx: number): void {
  ws.collected.fill(0, idx, idx + 1);
  ws.collectedLo &= ~(BIT_LO.at(idx) ?? 0);
  ws.collectedHi &= ~(BIT_HI.at(idx) ?? 0);
}

function scoutEarlyBoard(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  if (ws.nodesVisited >= MAX_SCOUT_NODES || depth >= 4) {
    if (depth >= 4 && rawPoints >= 80) ws.strandedTrapCount++;
    return;
  }
  ws.nodesVisited++;

  const posDur = decrementCurrentDurability(ws, pos);
  const count = collectOrderedMoves(ws, pos, gustsLeft, rawPoints, depth);

  if (count === 0) {
    if (rawPoints >= 80) ws.strandedTrapCount++;
    restoreCurrentDurability(ws, pos, posDur);
    return;
  }

  const nextDepth = depth + 1;
  const baseOffset = depth * MAX_CANDS_PER_DEPTH;
  for (let i = 0; i < count && ws.nodesVisited < MAX_SCOUT_NODES; i++) {
    const to = ws.candTo.at(baseOffset + i) ?? 0;
    const usedGust = (ws.candGust.at(baseOffset + i) ?? 0) === 1;
    ws.pathTo.fill(to, depth, depth + 1);
    ws.pathGust.fill(usedGust ? 1 : 0, depth, depth + 1);

    const firstVisit = (ws.collected.at(to) ?? 0) === 0;
    const gainPts = firstVisit ? (ws.graph.points.at(to) ?? 0) : 0;
    const gainBeacon = firstVisit && ws.graph.kinds.at(to) === KIND_BEACON ? 1 : 0;

    if (ws.graph.kinds.at(to) === KIND_PIER) {
      recordEscape(ws, nextDepth, rawPoints + gainPts, beaconsHit + gainBeacon);
      continue;
    }

    if (firstVisit) markCollected(ws, to);
    scoutEarlyBoard(
      ws,
      to,
      rawPoints + gainPts,
      beaconsHit + gainBeacon,
      usedGust ? gustsLeft - 1 : gustsLeft,
      nextDepth,
    );
    if (firstVisit) unmarkCollected(ws, to);
  }

  restoreCurrentDurability(ws, pos, posDur);
}

function greedyDeepScout(
  ws: SolverWorkspace,
  pos: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  if (ws.nodesVisited >= MAX_GREEDY_NODES || depth >= 18) return;
  ws.nodesVisited++;

  const posDur = decrementCurrentDurability(ws, pos);
  const count = collectOrderedMoves(ws, pos, gustsLeft, rawPoints, depth);
  const limit = Math.min(2, count);
  const nextDepth = depth + 1;
  const baseOffset = depth * MAX_CANDS_PER_DEPTH;

  for (let i = 0; i < limit && ws.nodesVisited < MAX_GREEDY_NODES; i++) {
    const to = ws.candTo.at(baseOffset + i) ?? 0;
    const usedGust = (ws.candGust.at(baseOffset + i) ?? 0) === 1;
    ws.pathTo.fill(to, depth, depth + 1);
    ws.pathGust.fill(usedGust ? 1 : 0, depth, depth + 1);

    const firstVisit = (ws.collected.at(to) ?? 0) === 0;
    const gainPts = firstVisit ? (ws.graph.points.at(to) ?? 0) : 0;
    const gainBeacon = firstVisit && ws.graph.kinds.at(to) === KIND_BEACON ? 1 : 0;

    if (ws.graph.kinds.at(to) === KIND_PIER) {
      recordEscape(ws, nextDepth, rawPoints + gainPts, beaconsHit + gainBeacon);
      continue;
    }

    if (firstVisit) markCollected(ws, to);
    greedyDeepScout(
      ws,
      to,
      rawPoints + gainPts,
      beaconsHit + gainBeacon,
      usedGust ? gustsLeft - 1 : gustsLeft,
      nextDepth,
    );
    if (firstVisit) unmarkCollected(ws, to);
  }

  restoreCurrentDurability(ws, pos, posDur);
}

function tryEarlyPierShortcut(
  ws: SolverWorkspace,
  count: number,
  depth: number,
  rawPoints: number,
  beaconsHit: number,
): boolean {
  const baseOffset = depth * MAX_CANDS_PER_DEPTH;
  for (let i = 0; i < count; i++) {
    const to = ws.candTo.at(baseOffset + i) ?? 0;
    if (ws.graph.kinds.at(to) !== KIND_PIER) continue;
    const usedGust = (ws.candGust.at(baseOffset + i) ?? 0) === 1;
    ws.pathTo.fill(to, depth, depth + 1);
    ws.pathGust.fill(usedGust ? 1 : 0, depth, depth + 1);
    recordEscape(ws, depth + 1, rawPoints, beaconsHit);
    return true;
  }
  return false;
}

function exploreDfsCandidates(
  ws: SolverWorkspace,
  count: number,
  rawPoints: number,
  beaconsHit: number,
  gustsLeft: number,
  depth: number,
): void {
  const nextDepth = depth + 1;
  const baseOffset = depth * MAX_CANDS_PER_DEPTH;
  for (let i = 0; i < count; i++) {
    if (ws.aborted) break;
    const to = ws.candTo.at(baseOffset + i) ?? 0;
    const usedGust = (ws.candGust.at(baseOffset + i) ?? 0) === 1;

    ws.pathTo.fill(to, depth, depth + 1);
    ws.pathGust.fill(usedGust ? 1 : 0, depth, depth + 1);

    const firstVisit = (ws.collected.at(to) ?? 0) === 0;
    const gainPts = firstVisit ? (ws.graph.points.at(to) ?? 0) : 0;
    const gainBeacon = firstVisit && ws.graph.kinds.at(to) === KIND_BEACON ? 1 : 0;

    if (ws.graph.kinds.at(to) === KIND_PIER) {
      recordEscape(ws, nextDepth, rawPoints + gainPts, beaconsHit + gainBeacon);
      continue;
    }

    if (firstVisit) markCollected(ws, to);
    const nextGusts = usedGust ? gustsLeft - 1 : gustsLeft;
    dfsStep(ws, to, rawPoints + gainPts, beaconsHit + gainBeacon, nextGusts, nextDepth);
    if (firstVisit) unmarkCollected(ws, to);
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
    if (rawPoints >= 80) ws.strandedTrapCount++;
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
  const count = collectOrderedMoves(ws, pos, gustsLeft, rawPoints, depth);

  if (count === 0) {
    if (rawPoints >= 80) ws.strandedTrapCount++;
    restoreCurrentDurability(ws, pos, posDur);
    return;
  }

  const canSkipRest =
    viable.extraPoints === 0 &&
    viable.extraBeacons === 0 &&
    ws.escapeRouteCount >= 6 &&
    tryEarlyPierShortcut(ws, count, depth, rawPoints, beaconsHit);

  if (!canSkipRest) {
    exploreDfsCandidates(ws, count, rawPoints, beaconsHit, gustsLeft, depth);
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
 * Exact Scout + 32-bit Lo/Hi Viable-Subgraph Branch-and-Bound solver computing Reef Max and minHopsForMax.
 * Returns null if the search tree exceeds maxNodes or has no escape route.
 */
export function solveBoard(
  cells: readonly BoardCell[],
  windGusts: number,
  maxNodes: number = MAX_DFS_NODES,
): BoardSolution | null {
  const durability = new Uint8Array(TOTAL_CELLS);
  const collected = new Uint8Array(TOTAL_CELLS);
  let afloatLo = 0;
  let afloatHi = 0;

  for (const cell of cells) {
    const i = cell.index;
    durability.fill(cell.maxDurability, i, i + 1);
    if (cell.maxDurability > 0) {
      afloatLo |= BIT_LO.at(i) ?? 0;
      afloatHi |= BIT_HI.at(i) ?? 0;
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
    afloatLo,
    afloatHi,
    collectedLo: BIT_LO.at(START_INDEX) ?? 0,
    collectedHi: BIT_HI.at(START_INDEX) ?? 0,
    raftTwoMask,
    visitedMaxGusts: new Map<number, number>(),
    pathTo: new Int8Array(MAX_SEARCH_DEPTH),
    pathGust: new Uint8Array(MAX_SEARCH_DEPTH),
    candTo: new Int8Array(MAX_SEARCH_DEPTH * MAX_CANDS_PER_DEPTH),
    candGust: new Uint8Array(MAX_SEARCH_DEPTH * MAX_CANDS_PER_DEPTH),
    candPrio: new Int16Array(MAX_SEARCH_DEPTH * MAX_CANDS_PER_DEPTH),
    tmpLo: 0,
    tmpHi: 0,
    nodesVisited: 0,
    maxNodes,
    aborted: false,
    maxScore: -1,
    minHopsForMax: Infinity,
    optimalMoves: [],
    minEscapeJumps: Infinity,
    safeBailoutScore: 0,
    escapeRouteCount: 0,
    strandedTrapCount: 0,
  };

  scoutEarlyBoard(ws, START_INDEX, 0, 0, windGusts, 0);
  ws.nodesVisited = 0;
  greedyDeepScout(ws, START_INDEX, 0, 0, windGusts, 0);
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
    strandedTrapCount: ws.strandedTrapCount,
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
