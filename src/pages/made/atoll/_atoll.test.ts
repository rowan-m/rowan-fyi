import { describe, expect, it } from "vitest";
import {
  applyMove,
  ATOLL_URL,
  axialToIndex,
  CELL_POINTS,
  compareRuns,
  computeEfficiencyPct,
  computeSalvagedScore,
  createGameState,
  createMulberry32,
  findAdjacentHexIndex,
  fnv1aHash,
  formatAttemptTrail,
  formatShareReceipt,
  generateDailyBoard,
  generatePracticeBoard,
  getLegalMoves,
  getPreviousUtcDate,
  getPuzzleNumber,
  getRankTitle,
  getScoutMovesFromTile,
  HEX_COORDS,
  hexDirection,
  hexDistance,
  PIER_INDICES,
  replayRoute,
  routeToSegments,
  shareTitle,
  solveBoard,
  START_INDEX,
  TOTAL_CELLS,
  type BoardCell,
  type GeneratedBoard,
  type SavedDailyAttempt,
} from "./_game";
import {
  abandonDailyTry,
  bestAttempt,
  createEmptyStats,
  getSavedDailyRun,
  loadStats,
  recordDailyCompletion,
  recordDailyProgress,
} from "./_storage";

const DATE = "2026-12-14";

function makeBoard(overrides: Record<number, Partial<BoardCell>> = {}, mode: GeneratedBoard["mode"] = "daily") {
  const patches = new Map(Object.entries(overrides).map(([k, v]) => [Number(k), v]));
  const cells: BoardCell[] = HEX_COORDS.map((coord) => {
    const isPier = PIER_INDICES.some((p) => p === coord.index);
    let kind: BoardCell["kind"] = coord.index === START_INDEX ? "start" : "stone";
    if (isPier) kind = "pier";
    return { ...coord, kind, jump: isPier ? 0 : 1, points: 0, maxDurability: 1, ...patches.get(coord.index) };
  });
  return {
    seedKey: DATE,
    mode,
    puzzleNumber: mode === "daily" ? getPuzzleNumber(DATE) : null,
    dateStr: DATE,
    cells,
    solution: { maxScore: 1000, minHopsForMax: 4, optimalMoves: [], escapeRouteCount: 1 },
  } satisfies GeneratedBoard;
}

const treasureBoard = () =>
  makeBoard({
    19: { kind: "gem", points: CELL_POINTS.get("gem") },
    20: { kind: "beacon", points: CELL_POINTS.get("beacon") },
    21: { jump: 3 },
  });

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

describe("hex geometry & seeding", () => {
  it("models a 37-hex lagoon with straight-ray directions and arrow navigation", () => {
    expect(TOTAL_CELLS).toBe(37);
    expect(axialToIndex(0, 0)).toBe(START_INDEX);
    expect(axialToIndex(4, 0)).toBeUndefined();
    for (const pier of PIER_INDICES) expect(hexDistance(START_INDEX, pier)).toBe(3);
    expect(hexDirection(START_INDEX, 19)).toBe("E");
    expect(hexDirection(START_INDEX, 15)).toBe("W");
    expect(hexDirection(START_INDEX, START_INDEX)).toBeNull();
    expect(findAdjacentHexIndex(START_INDEX, "ArrowRight")).toBe(19);
    expect(findAdjacentHexIndex(21, "ArrowRight")).toBeNull();
  });

  it("handles deterministic PRNG and UTC dates", () => {
    expect(getPuzzleNumber("2026-12-02")).toBe(getPuzzleNumber("2026-12-01") + 1);
    expect(getPreviousUtcDate("2026-03-01")).toBe("2026-02-28");
    expect(fnv1aHash("atoll")).toBe(fnv1aHash("atoll"));
    const a = createMulberry32(42);
    const b = createMulberry32(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("board generator & solver", () => {
  const board = generateDailyBoard(DATE);

  it("generates a deterministic, solvable daily board whose optimal route hits Reef Max", () => {
    expect(board.cells).toHaveLength(37);
    expect(board.puzzleNumber).toBe(getPuzzleNumber(DATE));
    expect(board.solution.maxScore).toBeGreaterThanOrEqual(500);
    expect(board.solution.minHopsForMax).toBeGreaterThanOrEqual(5);
    expect(generateDailyBoard(DATE)).toEqual(board);

    const final = replayRoute(board, board.solution.optimalMoves);
    expect(final.status).toBe("escaped");
    expect(final.finalScore).toBe(board.solution.maxScore);
    expect(final.efficiencyPct).toBe(100);
  });

  it("generates solvable practice boards independently of date", () => {
    const practice = generatePracticeBoard("abc");
    expect(practice.mode).toBe("practice");
    expect(practice.puzzleNumber).toBeNull();
    expect(solveBoard(practice.cells)?.maxScore).toBe(practice.solution.maxScore);
  });
});

describe("game engine", () => {
  it("collects treasure, doubles with a beacon, docks, and ignores illegal hops", () => {
    const start = createGameState(treasureBoard());
    expect(applyMove(start, 3)).toBe(start);
    expect(getLegalMoves(start)).toHaveLength(6);

    const final = replayRoute(treasureBoard(), [19, 20, 21, 3]);
    expect(final.status).toBe("escaped");
    expect(final.beaconsHit).toBe(1);
    expect(final.finalScore).toBe(400);
    expect(final.efficiencyPct).toBe(40);
    expect(getLegalMoves(final)).toEqual([]);
  });

  it("strands with 50% salvage and scouts as if the current tile had sunk", () => {
    expect(computeSalvagedScore(155)).toBe(77);
    expect(computeEfficiencyPct(10, 0)).toBe(0);

    const stranded = applyMove(
      createGameState(
        makeBoard({ 15: { kind: "water", jump: 0, maxDurability: 0 }, 19: { kind: "gem", points: 150, jump: 4 } }),
      ),
      19,
    );
    expect(stranded.status).toBe("stranded");
    expect(stranded.finalScore).toBe(75);

    const state = createGameState(makeBoard());
    expect(getScoutMovesFromTile(state, 19)).not.toContain(START_INDEX);
    expect(routeToSegments([19, 20])).toEqual([
      { from: START_INDEX, to: 19 },
      { from: 19, to: 20 },
    ]);
  });

  it("ranks runs and assigns titles", () => {
    const base = { finalScore: 500, hops: 8, tryNumber: 2, status: "escaped" as const };
    expect(compareRuns({ ...base, finalScore: 600 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, status: "stranded" }, base)).toBeLessThan(0);
    expect(compareRuns({ ...base, hops: 7 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, tryNumber: 1 }, base)).toBeGreaterThan(0);
    expect(getRankTitle("escaped", 100).title).toBe("Reef Sovereign");
    expect(getRankTitle("stranded", 90).title).toBe("Stranded at Sea");
  });
});

describe("storage & sharing", () => {
  const playTo = (route: number[]) => replayRoute(treasureBoard(), route);

  it("persists progress, completions, abandoned tries, streaks, and resets stale versions", () => {
    const storage = new MemoryStorage();
    storage.setItem("atoll:stats", JSON.stringify({ v: 1, played: 9 }));
    expect(loadStats(storage)).toEqual(createEmptyStats());

    recordDailyProgress(playTo([19, 20]), storage);
    expect(getSavedDailyRun(DATE, storage)).toEqual({ attempts: [], activeMoves: [19, 20] });

    const done = recordDailyCompletion(playTo([19, 20, 21, 3]), storage);
    expect(done).toMatchObject({ played: 1, escaped: 1, currentStreak: 1, bestScore: 400 });

    const abandoned = abandonDailyTry(playTo([19]), storage);
    expect(abandoned.played).toBe(1);
    expect(getSavedDailyRun(DATE, storage)?.attempts.at(-1)).toMatchObject({ status: "stranded", finalScore: 75 });

    const a = (finalScore: number, tryNumber: number): SavedDailyAttempt => ({
      moves: [],
      finalScore,
      hops: 5,
      tryNumber,
      efficiencyPct: 0,
      status: "escaped",
    });
    expect(bestAttempt([a(300, 1), a(500, 2), a(500, 3)])?.tryNumber).toBe(2);
  });

  it("formats concise share receipts and condenses long trails", () => {
    const state = playTo([19, 20, 21, 3]);
    const receipt = formatShareReceipt(state, 1, 1);
    expect(shareTitle(state)).toBe(`Atoll #${getPuzzleNumber(DATE)}`);
    expect(receipt).toContain("💎─⚡─●─🚤");
    expect(receipt.endsWith(ATOLL_URL)).toBe(true);
    expect([...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(receipt)].length).toBeLessThan(300);

    const trail = formatAttemptTrail(
      makeBoard().cells,
      Array.from({ length: 20 }, () => 5),
      "stranded",
    );
    expect(trail.split("─")).toHaveLength(12);
    expect(trail.endsWith("🌊")).toBe(true);
  });
});
