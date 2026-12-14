import { describe, expect, it } from "vitest";
import {
  applyMove,
  compareRuns,
  computeEfficiencyPct,
  computeSalvagedScore,
  createGameState,
  formatHaulHeading,
  getLegalMoves,
  getRankTitle,
  getScoutMovesFromTile,
  plannedMovesToSegments,
  replayPlannedMoves,
  toggleWindGust,
} from "./_engine";
import { generateDailyBoard, generatePracticeBoard, solveBoard } from "./_generator";
import {
  createMulberry32,
  fnv1aHash,
  formatUtcDate,
  getConditionForUtcDate,
  getPuzzleNumber,
  getStoneTier,
  REEF_CONDITION_LIST,
} from "./_prng";
import {
  BLUESKY_MAX_GRAPHEMES,
  buildGhostChallengeUrl,
  buildSharePayload,
  countGraphemes,
  decodeAndVerifyGhostRun,
  DEFAULT_ATOLL_URL,
  encodeGhostRun,
  extractGhostTokenFromHash,
  formatAttemptTrail,
  formatShareReceipt,
  resolveShareBaseUrl,
} from "./_share";
import {
  abandonDailyTry,
  createEmptyStats,
  getSavedDailyRun,
  isBetterAttempt,
  loadStats,
  recordDailyCompletion,
  recordDailyProgress,
} from "./_storage";
import {
  CELL_POINTS,
  HEX_COORDS,
  PIER_INDICES,
  START_INDEX,
  TOTAL_CELLS,
  axialToIndex,
  findAdjacentHexIndex,
  hexLineRelation,
  type BoardCell,
  type GeneratedBoard,
  type MoveStep,
} from "./_types";

const SAMPLE_DATE = "2026-12-12";
const FRIDAY_DATE = "2026-12-11";
const SUNDAY_DATE = "2026-12-13";

function makeSyntheticBoard(
  overrides: Partial<Record<number, Partial<BoardCell>>>,
  windGusts = 0,
  mode: "daily" | "practice" = "practice",
): GeneratedBoard {
  const patchMap = new Map<number, Partial<BoardCell>>(Object.entries(overrides).map(([k, v]) => [Number(k), v ?? {}]));

  const cells: BoardCell[] = HEX_COORDS.map((coord) => {
    const i = coord.index;
    const isPier = (PIER_INDICES as readonly number[]).includes(i);
    const isStart = i === START_INDEX;
    let defaultKind: BoardCell["kind"] = "stone";
    if (isPier) defaultKind = "pier";
    else if (isStart) defaultKind = "start";

    const base: BoardCell = {
      index: i,
      q: coord.q,
      r: coord.r,
      row: coord.row,
      col: coord.col,
      kind: defaultKind,
      jump: isPier ? 0 : 1,
      points: isPier || isStart ? 0 : CELL_POINTS.stone,
      maxDurability: 1,
    };
    const patch = patchMap.get(i);
    return patch ? { ...base, ...patch } : base;
  });

  return {
    seedKey: SAMPLE_DATE,
    mode,
    puzzleNumber: mode === "daily" ? getPuzzleNumber(SAMPLE_DATE) : null,
    dateStr: SAMPLE_DATE,
    condition: {
      id: windGusts > 0 ? "trade-winds" : "calm-lagoon",
      name: windGusts > 0 ? "Trade Winds" : "Calm Lagoon",
      weekdayLabel: "Sat",
      shortRule: "Test rule",
      waterCount: 0,
      gemCount: 0,
      pearlCount: 0,
      beaconCount: 0,
      raftCount: 1,
      windGusts,
    },
    cells,
    solution: {
      maxScore: 1000,
      minHopsForMax: 4,
      optimalMoves: [],
      minEscapeJumps: 2,
      safeBailoutScore: 100,
      escapeRouteCount: 1,
    },
  };
}

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.store.keys()].at(index) ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

describe("Atoll Hex Geometry & Axial Coordinates (_types.ts)", () => {
  it("models a 37-hex radius-3 lagoon with D4 center start and 4 corner piers", () => {
    expect(TOTAL_CELLS).toBe(37);
    expect(HEX_COORDS).toHaveLength(37);
    expect(HEX_COORDS.at(START_INDEX)).toEqual({ index: 18, q: 0, r: 0, row: 3, col: 3 });
    expect(PIER_INDICES.map((i) => [HEX_COORDS.at(i)?.row, HEX_COORDS.at(i)?.col])).toEqual([
      [0, 0],
      [0, 3],
      [6, 0],
      [6, 3],
    ]);

    expect(axialToIndex(0, 0)).toBe(START_INDEX);
    expect(axialToIndex(3, 0)).toBe(21);
    expect(HEX_COORDS.at(21)).toMatchObject({ row: 3, col: 6 });
    expect(axialToIndex(4, 0)).toBeUndefined();

    expect(hexLineRelation(START_INDEX, 5)).toEqual({ onAxis: true, distance: 2, direction: "NW" });
    expect(hexLineRelation(START_INDEX, 2)).toEqual({ onAxis: false, distance: 3, direction: null });
    expect(hexLineRelation(START_INDEX, START_INDEX)).toEqual({ onAxis: false, distance: 0, direction: null });
    expect(hexLineRelation(-1, 99)).toEqual({ onAxis: false, distance: 0, direction: null });

    expect(findAdjacentHexIndex(START_INDEX, "ArrowLeft")).toBe(17);
    expect(findAdjacentHexIndex(START_INDEX, "ArrowRight")).toBe(19);
    expect(findAdjacentHexIndex(START_INDEX, "ArrowUp")).toBe(11);
    expect(findAdjacentHexIndex(START_INDEX, "ArrowDown")).toBe(24);
    expect(findAdjacentHexIndex(0, "ArrowLeft")).toBeNull();
    expect(findAdjacentHexIndex(0, "ArrowUp")).toBeNull();
    expect(findAdjacentHexIndex(36, "ArrowRight")).toBeNull();
    expect(findAdjacentHexIndex(36, "ArrowDown")).toBeNull();
    expect(findAdjacentHexIndex(99, "ArrowUp")).toBeNull();
  });
});

describe("Atoll PRNG & Schedule (_prng.ts)", () => {
  it("produces deterministic FNV-1a hashes and Mulberry32 sequences", () => {
    expect(fnv1aHash(SAMPLE_DATE)).toBe(fnv1aHash(SAMPLE_DATE));
    expect(fnv1aHash(SAMPLE_DATE)).not.toBe(fnv1aHash(SUNDAY_DATE));

    const rngA = createMulberry32(fnv1aHash("seed-alpha"));
    const rngB = createMulberry32(fnv1aHash("seed-alpha"));
    const seqA = [rngA(), rngA(), rngA(), rngA()];
    const seqB = [rngB(), rngB(), rngB(), rngB()];
    expect(seqA).toEqual(seqB);
    expect(seqA.every((val) => val >= 0 && val < 1)).toBe(true);
  });

  it("formats UTC dates and computes puzzle numbers from 2026-12-01", () => {
    expect(formatUtcDate(new Date("2026-12-12T23:59:59Z"))).toBe(SAMPLE_DATE);
    expect(getPuzzleNumber("2026-12-01")).toBe(1);
    expect(getPuzzleNumber(SAMPLE_DATE)).toBe(12);
    expect(getPuzzleNumber("2026-11-20")).toBe(1);
  });

  it("assigns distinct reef conditions across all 7 UTC weekdays", () => {
    const weekDates = [
      "2026-12-07", // Mon
      "2026-12-08", // Tue
      "2026-12-09", // Wed
      "2026-12-10", // Thu
      FRIDAY_DATE, // Fri
      SAMPLE_DATE, // Sat
      SUNDAY_DATE, // Sun
    ];
    const conditionIds = weekDates.map((d) => getConditionForUtcDate(d).id);
    expect(conditionIds).toEqual([
      "calm-lagoon",
      "twin-beacons",
      "timber-rafts",
      "deep-trench",
      "trade-winds",
      "sunken-galleon",
      "king-tide",
    ]);
    expect(REEF_CONDITION_LIST).toHaveLength(7);
  });
});

describe("Atoll Generator & Exact Solver (_generator.ts)", () => {
  it("generates identical boards deterministically for the same UTC date", () => {
    const boardA = generateDailyBoard(SAMPLE_DATE);
    const boardB = generateDailyBoard(SAMPLE_DATE);
    expect(boardA).toEqual(boardB);

    const dec14 = generateDailyBoard("2026-12-14");
    expect(dec14.solution.maxScore).toBe(1660);
    expect(dec14.solution.minHopsForMax).toBe(12);
  });

  it("generates valid, fast, and engine-verified optimal boards across all 7 weekly conditions", () => {
    const weekDates = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", FRIDAY_DATE, SAMPLE_DATE, SUNDAY_DATE];

    for (const dateStr of weekDates) {
      const t0 = performance.now();
      const board = generateDailyBoard(dateStr);
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(1000);
      expect(board.cells).toHaveLength(TOTAL_CELLS);
      expect(board.cells.at(START_INDEX)?.kind).toBe("start");
      for (const pierIdx of PIER_INDICES) {
        expect(board.cells.at(pierIdx)?.kind).toBe("pier");
      }
      expect(getLegalMoves(createGameState(board)).length).toBeGreaterThanOrEqual(3);
      expect(board.solution.escapeRouteCount).toBeGreaterThanOrEqual(2);
      expect(board.solution.optimalMoves).toHaveLength(board.solution.minHopsForMax);

      const finalState = replayPlannedMoves(board, board.solution.optimalMoves);
      expect(finalState.status).toBe("escaped");
      expect(finalState.finalScore).toBe(board.solution.maxScore);
      expect(finalState.efficiencyPct).toBe(100);
    }
  });

  it("supports unlimited practice boards across any chosen reef condition", () => {
    const practiceA = generatePracticeBoard("practice-test-1", "trade-winds");
    const practiceB = generatePracticeBoard("practice-test-2", "timber-rafts");

    expect(practiceA.mode).toBe("practice");
    expect(practiceA.puzzleNumber).toBeNull();
    expect(practiceA.condition.windGusts).toBe(2);
    expect(practiceB.cells.filter((c) => c.kind === "raft")).toHaveLength(4);

    const solvedState = replayPlannedMoves(practiceA, practiceA.solution.optimalMoves);
    expect(solvedState.status).toBe("escaped");
    expect(solvedState.finalScore).toBe(practiceA.solution.maxScore);
  });
});

describe("Atoll Exact-Jump Game Engine (_engine.ts)", () => {
  it("enforces exact cell.jump distance along the 6 hex rays while leaping water/sunk gaps", () => {
    // From D4 (18) with jump=2:
    // East 2 steps lands on D6 (20), leaping right over D5 (19, water)!
    // East 1 step (19) and East 3 steps (21) are illegal without Wind Gust.
    const board = makeSyntheticBoard({
      18: { kind: "start", jump: 2, points: 0, maxDurability: 1 },
      19: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
      20: { kind: "gem", jump: 1, points: CELL_POINTS.gem, maxDurability: 1 },
    });

    const state = createGameState(board);
    const legal = new Set(getLegalMoves(state).map((m) => m.to));
    expect(legal.has(20)).toBe(true); // exact 2-hex leap across water!
    expect(legal.has(19)).toBe(false);
    expect(legal.has(21)).toBe(false);
    expect(applyMove(state, 21)).toBe(state);
  });

  it("sinks departed tiles, allows 2 visits on Timber Rafts, multiplies Beacons, and salvages 50% if stranded", () => {
    // Route: D4 (18, jump=1) -> D5 (19, gem +150, jump=1) -> E5 (26, raft +0, jump=1)
    // -> E4 (25, beacon +50 & x2, jump=1) -> E5 (26, revisit raft +0, jump=1) -> F4 (31, pearl +60, jump=1) -> SE Pier (36)
    const board = makeSyntheticBoard({
      18: { kind: "start", jump: 1, points: 0, maxDurability: 1 },
      19: { kind: "gem", jump: 1, points: CELL_POINTS.gem, maxDurability: 1 },
      26: { kind: "raft", jump: 1, points: CELL_POINTS.raft, maxDurability: 2 },
      25: { kind: "beacon", jump: 1, points: CELL_POINTS.beacon, maxDurability: 1 },
      31: { kind: "pearl", jump: 1, points: CELL_POINTS.pearl, maxDurability: 1 },
    });

    let state = createGameState(board);
    state = applyMove(state, 19); // Hop 1 -> D5 (+150); D4 sunk
    expect(state.durability.at(18)).toBe(0);
    expect(state.finalScore).toBe(150);

    state = applyMove(state, 26); // Hop 2 -> E5 raft (+0); raft durability still 2 on arrival
    expect(state.durability.at(26)).toBe(2);
    expect(state.finalScore).toBe(150);

    state = applyMove(state, 25); // Hop 3 -> E4 beacon (+50, x2); raft left once -> durability 1
    expect(state.durability.at(26)).toBe(1);
    expect(state.beaconsHit).toBe(1);
    expect(state.finalScore).toBe(400); // 200 * 2

    state = applyMove(state, 26); // Hop 4 -> revisit E5 raft (+0 pts)
    expect(state.rawPoints).toBe(200);
    expect(state.moves).toHaveLength(4);

    state = applyMove(state, 31); // Hop 5 -> F4 pearl (+60); E5 raft now sinks to 0
    expect(state.durability.at(26)).toBe(0);
    expect(state.finalScore).toBe(520); // 260 * 2

    const docked = applyMove(state, 36); // Hop 6 -> SE Pier
    expect(docked.status).toBe("escaped");
    expect(docked.finalScore).toBe(520);
    expect(getRankTitle(docked.status, docked.efficiencyPct).title).toBe("Reef Comber");

    // Stranded case: isolate D5 (19) with all jump=1 neighbors water so arriving from D4 strands boat
    const trapBoard = makeSyntheticBoard({
      18: { kind: "start", jump: 1, points: 0, maxDurability: 1 },
      19: { kind: "gem", jump: 1, points: CELL_POINTS.gem, maxDurability: 1 },
      12: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
      13: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
      20: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
      25: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
      26: { kind: "water", jump: 0, points: 0, maxDurability: 0 },
    });
    const stranded = applyMove(createGameState(trapBoard), 19);
    expect(stranded.status).toBe("stranded");
    expect(stranded.finalScore).toBe(75); // floor(150 * 0.5)
    expect(getRankTitle(stranded.status, stranded.efficiencyPct).title).toBe("Stranded at Sea");
  });

  it("allows Wind Gust ±1 hop adjustment without consuming a gust on exact-jump hops", () => {
    const board = makeSyntheticBoard(
      {
        18: { kind: "start", jump: 2, points: 0, maxDurability: 1 },
        17: { kind: "gem", jump: 1, points: CELL_POINTS.gem, maxDurability: 1 }, // D3 = 1 hex W (needs gust 2-1)
        19: { kind: "stone", jump: 1, points: CELL_POINTS.stone, maxDurability: 1 }, // D5 = 1 hex E (needs gust)
        20: { kind: "stone", jump: 1, points: CELL_POINTS.stone, maxDurability: 1 }, // D6 = 2 hex E (exact jump=2)
      },
      1,
    );

    let state = createGameState(board);
    state = toggleWindGust(state);
    expect(state.gustArmed).toBe(true);

    const exactHop = applyMove(state, 20);
    expect(exactHop.gustsRemaining).toBe(1);
    expect(exactHop.moves.at(-1)?.usedGust).toBe(false);

    const gustHop = applyMove(state, 17);
    expect(gustHop.gustsRemaining).toBe(0);
    expect(gustHop.moves.at(-1)?.usedGust).toBe(true);
    expect(gustHop.moves.at(-1)?.distance).toBe(1);
  });

  it("ranks runs strictly by Highest Score -> Docked Status -> Fewest Hops -> Fewest Tries", () => {
    const base = { finalScore: 500, hops: 7, tryNumber: 2, status: "escaped" as const };
    expect(compareRuns({ ...base, finalScore: 520 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, status: "stranded" }, base)).toBeLessThan(0);
    expect(compareRuns({ ...base, hops: 6 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, hops: 9 }, base)).toBeLessThan(0);
    expect(compareRuns({ ...base, tryNumber: 1 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, tryNumber: 5 }, base)).toBeLessThan(0);
    expect(compareRuns(base, base)).toBe(0);
  });
});

describe("Atoll Social Share & v4 Ghost Verification (_share.ts)", () => {
  it("formats spoiler-free receipts and verifies round-tripped v4 Ghost-Run tokens", () => {
    const board = generateDailyBoard(FRIDAY_DATE);
    const solved = replayPlannedMoves(board, board.solution.optimalMoves);
    const shareUrl = buildGhostChallengeUrl("https://rowan.fyi/made/atoll/", solved, 2, 3);
    expect(shareUrl).toBeDefined();

    const receipt = formatShareReceipt(solved, {
      shareUrl,
      tryNumber: 2,
      totalTries: 3,
      attempts: [
        {
          moves: [{ to: 0, usedGust: false }],
          finalScore: 120,
          hops: 1,
          tryNumber: 1,
          efficiencyPct: 10,
          status: "stranded",
        },
        {
          moves: board.solution.optimalMoves,
          finalScore: solved.finalScore,
          hops: solved.moves.length,
          tryNumber: 2,
          efficiencyPct: 100,
          status: "escaped",
        },
        {
          moves: [{ to: 3, usedGust: false }],
          finalScore: 300,
          hops: 3,
          tryNumber: 3,
          efficiencyPct: 30,
          status: "escaped",
        },
      ],
    });
    const scoreStr = solved.finalScore.toLocaleString("en-US");
    expect(receipt).toContain(`🚤 ATOLL #${board.puzzleNumber} — Perfect ${scoreStr}/`);
    expect(receipt).toContain("Reef Max!");
    expect(receipt).toContain(`Cleared Trade Winds in ${solved.moves.length} hops on try #2/3`);
    expect(receipt).toContain("★");
    expect(receipt).toContain(`Can you hit Reef Max in fewer tries or under ${solved.moves.length} hops?`);
    expect(countGraphemes(receipt)).toBeLessThanOrEqual(BLUESKY_MAX_GRAPHEMES);
    if (shareUrl) {
      expect(receipt).toContain(shareUrl);
    }

    const token = encodeGhostRun(solved, 2, 3);
    expect(extractGhostTokenFromHash(`#vs=${token}`)).toBe(token);

    const verified = decodeAndVerifyGhostRun(token);
    expect(verified).not.toBeNull();
    expect(verified?.finalScore).toBe(solved.finalScore);
    expect(verified?.hops).toBe(board.solution.minHopsForMax);
    expect(verified?.tryNumber).toBe(2);
    expect(verified?.totalTries).toBe(3);
    expect(verified?.status).toBe("escaped");
    expect(verified?.moves).toEqual(board.solution.optimalMoves);
  });

  it("rejects tampered ghost tokens and impossible all-water boards", () => {
    const board = generateDailyBoard(SAMPLE_DATE);
    const solved = replayPlannedMoves(board, board.solution.optimalMoves);
    const token = encodeGhostRun(solved, 1, 1);

    const lastChar = token.at(-1) === "A" ? "B" : "A";
    const tampered = token.slice(0, -1) + lastChar;
    expect(decodeAndVerifyGhostRun(tampered)).toBeNull();
    expect(decodeAndVerifyGhostRun("not-valid-base64!!!")).toBeNull();

    const allWater = makeSyntheticBoard({}).cells.map((c) => ({
      ...c,
      kind: c.index === START_INDEX ? ("start" as const) : ("water" as const),
      jump: c.index === START_INDEX ? 1 : 0,
      maxDurability: c.index === START_INDEX ? 1 : 0,
    }));
    expect(solveBoard(allWater, 0)).toBeNull();
  });
});

describe("Atoll Unlimited Multi-Try Storage (_storage.ts)", () => {
  it("tracks in-progress tries, counts abandoned tries, and promotes Best Record via Score -> Hops -> Tries", () => {
    const mock = new MemoryStorage();
    expect(loadStats(mock)).toEqual(createEmptyStats());

    const dayBoard = generateDailyBoard(FRIDAY_DATE);
    const firstHop = getLegalMoves(createGameState(dayBoard)).at(0)?.to;
    expect(firstHop).toBeDefined();
    if (firstHop === undefined) return;

    // Try 1: 1 hop -> mid-run persistence, then abandoned!
    const midTry1 = applyMove(createGameState(dayBoard), firstHop);
    const savedProgress = recordDailyProgress(midTry1, mock);
    expect(savedProgress?.totalTries).toBe(1);
    expect(savedProgress?.activeTryNumber).toBe(1);
    expect(savedProgress?.activeMoves).toHaveLength(1);

    const afterAbandon = abandonDailyTry(midTry1, mock);
    expect(afterAbandon.played).toBe(1);
    expect(afterAbandon.escaped).toBe(0);
    expect(afterAbandon.currentStreak).toBe(1);
    const runAfterTry1 = getSavedDailyRun(FRIDAY_DATE, mock);
    expect(runAfterTry1?.totalTries).toBe(1);
    expect(runAfterTry1?.activeMoves).toHaveLength(0);
    expect(runAfterTry1?.best?.tryNumber).toBe(1);
    expect(runAfterTry1?.best?.status).toBe("stranded");

    // Try 2: Escapes with optimal route (Try #2)
    const optimalRun = replayPlannedMoves(dayBoard, dayBoard.solution.optimalMoves);
    const statsAfterTry2 = recordDailyCompletion(optimalRun, mock);
    expect(statsAfterTry2.played).toBe(1);
    expect(statsAfterTry2.escaped).toBe(1);
    const runAfterTry2 = getSavedDailyRun(FRIDAY_DATE, mock);
    expect(runAfterTry2?.totalTries).toBe(2);
    expect(runAfterTry2?.best?.tryNumber).toBe(2);
    expect(runAfterTry2?.best?.finalScore).toBe(dayBoard.solution.maxScore);

    // Try 3: Matches same Score & same Hops -> Try #2 must remain Best (fewer tries!)
    recordDailyCompletion(optimalRun, mock);
    const runAfterTry3 = getSavedDailyRun(FRIDAY_DATE, mock);
    expect(runAfterTry3?.totalTries).toBe(3);
    expect(runAfterTry3?.best?.tryNumber).toBe(2);
    expect(isBetterAttempt(runAfterTry3!.attempts[2], runAfterTry3!.best!)).toBe(false);

    // Next UTC day increments streak
    const day2Board = generateDailyBoard(SAMPLE_DATE);
    const day2Run = replayPlannedMoves(day2Board, day2Board.solution.optimalMoves);
    const statsDay2 = recordDailyCompletion(day2Run, mock);
    expect(statsDay2.played).toBe(2);
    expect(statsDay2.currentStreak).toBe(2);
  });

  it("maps jump values 1–4 to matching progressive palm-cay sprite tiers via getStoneTier", () => {
    expect(getStoneTier(1)).toBe(1);
    expect(getStoneTier(2)).toBe(2);
    expect(getStoneTier(3)).toBe(3);
    expect(getStoneTier(4)).toBe(4);
    expect(getStoneTier(0)).toBe(1);
    expect(getStoneTier(6)).toBe(4);

    const seenTiers = new Set<1 | 2 | 3 | 4>();
    for (const dateStr of ["2026-12-07", "2026-12-08", "2026-12-09", SUNDAY_DATE]) {
      const board = generateDailyBoard(dateStr);
      for (const cell of board.cells) {
        if (cell.kind !== "stone") continue;
        const tier = getStoneTier(cell.jump);
        expect(tier).toBe(cell.jump);
        seenTiers.add(tier);
      }
    }
    expect([...seenTiers].sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
  });

  it("computes salvage/efficiency math and maps all rank title & haul heading tiers", () => {
    expect(formatHaulHeading("playing")).toBe("Haul");
    expect(formatHaulHeading("escaped")).toBe("Banked");
    expect(formatHaulHeading("stranded")).toBe("Salvaged");

    expect(computeSalvagedScore(151)).toBe(75);
    expect(computeEfficiencyPct(850, 1000)).toBe(85);
    expect(computeEfficiencyPct(1200, 1000)).toBe(100);
    expect(computeEfficiencyPct(50, 0)).toBe(100);
    expect(computeEfficiencyPct(50, 0, 0)).toBe(0);

    expect(getRankTitle("playing", 50).title).toBe("Sailing");
    expect(getRankTitle("escaped", 100).title).toBe("Reef Sovereign");
    expect(getRankTitle("escaped", 85).title).toBe("Master Navigator");
    expect(getRankTitle("escaped", 65).title).toBe("Deep Diver");
    expect(getRankTitle("escaped", 40).title).toBe("Reef Comber");
    expect(getRankTitle("escaped", 15).title).toBe("Shore Wader");
    expect(getRankTitle("stranded", 90).title).toBe("Stranded at Sea");
  });

  it("converts previous try moves into directed route segments for multi-try overlays", () => {
    const board = generateDailyBoard(SAMPLE_DATE);
    const mock = new MemoryStorage();

    // Abandoned Try #1 retains its exact moves in attempts history for Try #2 Prev Route toggle
    const step1 = getLegalMoves(createGameState(board))[0]!;
    const afterHop1 = applyMove(createGameState(board), step1.to);
    abandonDailyTry(afterHop1, mock);

    // Completed Try #2 retains optimal route moves for Try #3 Prev Route toggle
    const optimalRun = replayPlannedMoves(board, board.solution.optimalMoves);
    recordDailyCompletion(optimalRun, mock);

    const saved = getSavedDailyRun(SAMPLE_DATE, mock);
    expect(saved?.attempts).toHaveLength(2);
    expect(plannedMovesToSegments(saved!.attempts.at(0)!.moves)).toEqual([{ from: START_INDEX, to: step1.to }]);

    const optSegments = plannedMovesToSegments(saved!.attempts.at(1)!.moves);
    expect(optSegments).toHaveLength(board.solution.optimalMoves.length);
    expect(optSegments.at(0)?.from).toBe(START_INDEX);
    for (let i = 1; i < optSegments.length; i++) {
      expect(optSegments.at(i)?.from).toBe(optSegments.at(i - 1)?.to);
    }
    expect(plannedMovesToSegments([])).toEqual([]);
  });

  it("computes outgoing valid hops from hovered or scouted tiles via getScoutMovesFromTile", () => {
    const startIdx = START_INDEX; // q=0, r=0, jump=1
    const raftNeighbor = startIdx + 1; // E: q=1, r=0, jump=1 pointing back W
    const dist2Tile = 16; // W distance 2 from START_INDEX (q=-2, r=0)

    const synth = makeSyntheticBoard({
      15: { kind: "water" },
      [raftNeighbor]: { kind: "raft", jump: 1, maxDurability: 2 },
      [dist2Tile]: { kind: "gem", jump: 2, points: 150, maxDurability: 1 },
    });
    const initialState = createGameState(synth);

    // Scouting current tile matches getLegalMoves directly
    expect(getScoutMovesFromTile(initialState, startIdx)).toEqual(getLegalMoves(initialState));

    // Scouting dist2Tile (jump=2) projects departing 1-visit startIdx so startIdx is NOT listed as a return hop
    const scoutFromDist2 = getScoutMovesFromTile(initialState, dist2Tile);
    expect(scoutFromDist2.some((m) => m.to === startIdx)).toBe(false);
    expect(scoutFromDist2.length).toBeGreaterThan(0);

    // Move onto the 2-visit raft neighbor -> startIdx is now sunk (0 dur), returns empty
    const onRaft = applyMove(initialState, raftNeighbor);
    expect(getScoutMovesFromTile(onRaft, startIdx)).toEqual([]);

    // Scouting from an intact tile when sitting on a fresh 2-visit raft allows bouncing back to the raft
    const dist1ToRaft = raftNeighbor + 1; // q=2, r=0 -> distance 1 W hits raftNeighbor (dur 2 -> 1)
    const scoutNearRaft = getScoutMovesFromTile(onRaft, dist1ToRaft);
    expect(scoutNearRaft.some((m) => m.to === raftNeighbor)).toBe(true);

    // Water and Pier tiles always return empty outgoing scout moves
    expect(getScoutMovesFromTile(initialState, PIER_INDICES[0])).toEqual([]);
    expect(getScoutMovesFromTile(initialState, 15)).toEqual([]);
  });

  it("rejects blob/sandbox/loopback share URLs, builds clean Web Share payloads, and round-trips v5 daily & v5p practice tokens", () => {
    expect(resolveShareBaseUrl("blob:https://example.com/uuid-1234", DEFAULT_ATOLL_URL)).toBe(DEFAULT_ATOLL_URL);
    expect(resolveShareBaseUrl("about:blank", "https://rowan.fyi/made/atoll/")).toBe(DEFAULT_ATOLL_URL);
    expect(resolveShareBaseUrl("http://127.0.0.1:4321/made/atoll/#old", DEFAULT_ATOLL_URL)).toBe(DEFAULT_ATOLL_URL);
    expect(
      resolveShareBaseUrl("http://localhost:4321/made/atoll/", "https://preview.example.run.app/made/atoll/"),
    ).toBe("https://preview.example.run.app/made/atoll/");
    expect(
      resolveShareBaseUrl("https://preview-42.europe-west1.run.app/made/atoll/?q=1#vs=old", DEFAULT_ATOLL_URL),
    ).toBe("https://preview-42.europe-west1.run.app/made/atoll/");

    const dailyBoard = generateDailyBoard(FRIDAY_DATE);
    const dailySolved = replayPlannedMoves(dailyBoard, dailyBoard.solution.optimalMoves);
    const dailyToken = encodeGhostRun(dailySolved, 2, 4);
    expect(dailyToken.startsWith("v5_")).toBe(true);

    const dailyDecoded = decodeAndVerifyGhostRun(dailyToken);
    expect(dailyDecoded).not.toBeNull();
    expect(dailyDecoded?.mode).toBe("daily");
    expect(dailyDecoded?.finalScore).toBe(dailySolved.finalScore);
    expect(dailyDecoded?.tryNumber).toBe(2);
    expect(dailyDecoded?.totalTries).toBe(4);

    // Mutate valid hex digit in v5 tag -> checksum must reject
    const lastHex = dailyToken.at(-1) === "0" ? "1" : "0";
    expect(decodeAndVerifyGhostRun(dailyToken.slice(0, -1) + lastHex)).toBeNull();

    // Practice boards use compact URL-safe v5p_ tokens (safely escaping underscores)
    const practiceBoard = generatePracticeBoard("custom_seed_with_underscores", "calm-lagoon");
    const practiceSolved = replayPlannedMoves(practiceBoard, practiceBoard.solution.optimalMoves);
    const practiceToken = encodeGhostRun(practiceSolved, 1, 1);
    expect(practiceToken.startsWith("v5p_")).toBe(true);
    const practiceDecoded = decodeAndVerifyGhostRun(practiceToken);
    expect(practiceDecoded?.mode).toBe("practice");
    expect(practiceDecoded?.seedKey).toBe("custom_seed_with_underscores");

    // Web Share payload strips blob URLs and separates textWithoutUrl vs fullText
    const payload = buildSharePayload(dailySolved, {
      baseHref: "blob:https://sandbox.invalid/1234",
      canonicalHref: DEFAULT_ATOLL_URL,
      tryNumber: 2,
      totalTries: 4,
    });
    expect(payload.shareUrl).toBe(`${DEFAULT_ATOLL_URL}#vs=${dailyToken}`);
    expect(payload.shareUrl.startsWith("blob:")).toBe(false);
    expect(payload.textWithoutUrl).not.toContain("https://");
    expect(payload.fullText).toContain(payload.shareUrl);
    expect(payload.title).toContain(`Atoll #${dailyBoard.puzzleNumber}`);

    // formatAttemptTrail preserves wind gusts and stranded wave marker
    const strandedBoard = makeSyntheticBoard({ 19: { kind: "stone", jump: 1 } }, 1);
    let strandedState = toggleWindGust(createGameState(strandedBoard));
    strandedState = applyMove(strandedState, 20);
    expect(formatAttemptTrail(strandedState.board.cells, strandedState.moves, "stranded")).toBe("🌬️●─🌊");
  });

  it("enforces Bluesky 300-grapheme budget and formats tailored escape/stranded challenge hooks", () => {
    // All 7 weekly daily conditions stay within Bluesky's 300-grapheme ceiling including v5_ challenge URLs
    for (let day = 7; day <= 13; day++) {
      const utcDate = `2026-12-${String(day).padStart(2, "0")}`;
      const board = generateDailyBoard(utcDate);
      const solved = replayPlannedMoves(board, board.solution.optimalMoves);
      const url = buildGhostChallengeUrl(DEFAULT_ATOLL_URL, solved, 2, 4);
      const receipt = formatShareReceipt(solved, { shareUrl: url, tryNumber: 2, totalTries: 4 });
      expect(countGraphemes(receipt)).toBeLessThanOrEqual(BLUESKY_MAX_GRAPHEMES);
      expect(receipt).toContain(`ATOLL #${board.puzzleNumber}`);
      expect(receipt).toContain(board.condition.name);
      if (url) {
        expect(receipt).toContain(url);
      }
    }

    // Practice mode with full v5p token URL stays within budget
    const practiceBoard = generatePracticeBoard("bluesky-practice-seed", "trade-winds");
    const practiceSolved = replayPlannedMoves(practiceBoard, practiceBoard.solution.optimalMoves);
    const practiceUrl = buildGhostChallengeUrl(DEFAULT_ATOLL_URL, practiceSolved, 1, 1);
    const practiceReceipt = formatShareReceipt(practiceSolved, { shareUrl: practiceUrl });
    expect(countGraphemes(practiceReceipt)).toBeLessThanOrEqual(BLUESKY_MAX_GRAPHEMES);
    expect(practiceReceipt).toContain("ATOLL Practice — Perfect");
    expect(practiceReceipt).toContain("on my 1st try");

    // Escape score tiers: >= 80%, >= 45%, < 45%
    const daily = generateDailyBoard(FRIDAY_DATE);
    const solvedDaily = replayPlannedMoves(daily, daily.solution.optimalMoves);
    const highTier = formatShareReceipt({
      ...solvedDaily,
      finalScore: 850,
      efficiencyPct: 85,
    });
    expect(highTier).toContain("Escaped with 850/");
    expect(highTier).toContain("(85%)!");
    expect(highTier).toContain("crack 100% Reef Max?");

    const midTier = formatShareReceipt({
      ...solvedDaily,
      finalScore: 520,
      efficiencyPct: 52,
    });
    expect(midTier).toContain("Made it out with 520/");
    expect(midTier).toContain("Greedier routes sink fast");

    const lowTier = formatShareReceipt({
      ...solvedDaily,
      finalScore: 150,
      efficiencyPct: 15,
    });
    expect(lowTier).toContain("Escaped alive with 150/");
    expect(lowTier).toContain("Dare to push deeper");

    // Stranded outcomes: salvaged points vs 0 pts boxed in
    const strandedSalvaged = formatShareReceipt({
      ...solvedDaily,
      status: "stranded",
      finalScore: 340,
      efficiencyPct: 28,
    });
    expect(strandedSalvaged).toContain("🌊 ATOLL #");
    expect(strandedSalvaged).toContain("Stranded! 340/");
    expect(strandedSalvaged).toContain("pts salvaged (28%).");
    expect(strandedSalvaged).toContain("Can you reach a pier & beat 340?");

    const strandedZero = formatShareReceipt({
      ...solvedDaily,
      status: "stranded",
      finalScore: 0,
      efficiencyPct: 0,
    });
    expect(strandedZero).toContain("Stranded empty-handed!");
    expect(strandedZero).toContain(`Boxed in on ${daily.condition.name}`);
    expect(strandedZero).toContain("Can you make it out to a pier?");

    // Multi-try history arc with > 4 tries truncates cleanly to recent 4 with leading ellipsis
    const manyAttempts = [
      {
        moves: [{ to: 0, usedGust: false }],
        finalScore: 100,
        hops: 1,
        tryNumber: 1,
        efficiencyPct: 10,
        status: "stranded" as const,
      },
      {
        moves: [{ to: 1, usedGust: false }],
        finalScore: 200,
        hops: 2,
        tryNumber: 2,
        efficiencyPct: 20,
        status: "stranded" as const,
      },
      {
        moves: [{ to: 2, usedGust: false }],
        finalScore: 350,
        hops: 3,
        tryNumber: 3,
        efficiencyPct: 35,
        status: "escaped" as const,
      },
      {
        moves: [{ to: 3, usedGust: false }],
        finalScore: 600,
        hops: 4,
        tryNumber: 4,
        efficiencyPct: 60,
        status: "escaped" as const,
      },
      {
        moves: solvedDaily.moves,
        finalScore: solvedDaily.finalScore,
        hops: solvedDaily.moves.length,
        tryNumber: 5,
        efficiencyPct: 100,
        status: "escaped" as const,
      },
      {
        moves: [{ to: 4, usedGust: false }],
        finalScore: 420,
        hops: 3,
        tryNumber: 6,
        efficiencyPct: 42,
        status: "escaped" as const,
      },
    ];
    const multiTryReceipt = formatShareReceipt(solvedDaily, {
      shareUrl: buildGhostChallengeUrl(DEFAULT_ATOLL_URL, solvedDaily, 5, 6),
      tryNumber: 5,
      totalTries: 6,
      attempts: manyAttempts,
    });
    expect(countGraphemes(multiTryReceipt)).toBeLessThanOrEqual(BLUESKY_MAX_GRAPHEMES);
    expect(multiTryReceipt).toContain("…🚤350→🚤600→🚤");
    expect(multiTryReceipt).not.toContain("🌊100");
    expect(multiTryReceipt).not.toContain("🌊200");

    // Synthetic 22-hop route condenses trail middle with ellipsis and fits well inside 290/300 graphemes
    const longMoves: MoveStep[] = Array.from({ length: 22 }, (_, idx) => ({
      from: idx === 0 ? START_INDEX : ((idx - 1) % 30) + 1,
      to: idx === 21 ? 0 : (idx % 30) + 1,
      distance: 1,
      usedGust: idx % 3 === 0,
      pointsEarned: 20,
      beaconEarned: false,
    }));
    const longState = {
      ...solvedDaily,
      moves: longMoves,
    };
    const longUrl = buildGhostChallengeUrl(DEFAULT_ATOLL_URL, longState, 1, 1);
    const longReceipt = formatShareReceipt(longState, {
      shareUrl: longUrl,
      tryNumber: 1,
      totalTries: 1,
    });
    expect(longReceipt).toContain("─…─");
    expect(countGraphemes(longReceipt)).toBeLessThanOrEqual(290);
    expect(countGraphemes(longReceipt)).toBeLessThanOrEqual(BLUESKY_MAX_GRAPHEMES);
  });
});
