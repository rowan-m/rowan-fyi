import { describe, expect, it } from "vitest";
import * as game from "./_game";
import type { BoardCell, GeneratedBoard, SavedDailyAttempt } from "./_game";
import * as store from "./_storage";

const DATE = "2026-12-14";

function makeBoard(overrides: Record<number, Partial<BoardCell>> = {}, mode: GeneratedBoard["mode"] = "daily") {
  const patches = new Map(Object.entries(overrides).map(([k, v]) => [Number(k), v]));
  const cells: BoardCell[] = game.HEX_COORDS.map((coord) => {
    const isPier = game.PIER_INDICES.some((p) => p === coord.index);
    let kind: BoardCell["kind"] = coord.index === game.START_INDEX ? "start" : "stone";
    if (isPier) kind = "pier";
    return { ...coord, kind, jump: isPier ? 0 : 1, points: 0, maxDurability: 1, ...patches.get(coord.index) };
  });
  return {
    seedKey: DATE,
    mode,
    puzzleNumber: mode === "daily" ? game.getPuzzleNumber(DATE) : null,
    dateStr: DATE,
    cells,
    solution: { maxScore: 1000, minHopsForMax: 4, optimalMoves: [], escapeRouteCount: 1 },
  } satisfies GeneratedBoard;
}

const treasureBoard = () =>
  makeBoard({
    19: { kind: "gem", points: game.CELL_POINTS.get("gem") },
    20: { kind: "beacon", points: game.CELL_POINTS.get("beacon") },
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
    expect(game.TOTAL_CELLS).toBe(37);
    expect(game.axialToIndex(0, 0)).toBe(game.START_INDEX);
    expect(game.axialToIndex(4, 0)).toBeUndefined();
    for (const pier of game.PIER_INDICES) expect(game.hexDistance(game.START_INDEX, pier)).toBe(3);
    expect(game.hexDirection(game.START_INDEX, 19)).toBe("E");
    expect(game.hexDirection(game.START_INDEX, 15)).toBe("W");
    expect(game.hexDirection(game.START_INDEX, game.START_INDEX)).toBeNull();
    expect(game.findAdjacentHexIndex(game.START_INDEX, "ArrowRight")).toBe(19);
    expect(game.findAdjacentHexIndex(21, "ArrowRight")).toBeNull();
  });

  it("handles deterministic PRNG and UTC dates", () => {
    expect(game.getPuzzleNumber("2026-12-02")).toBe(game.getPuzzleNumber("2026-12-01") + 1);
    expect(game.getPreviousUtcDate("2026-03-01")).toBe("2026-02-28");
    expect(game.fnv1aHash("atoll")).toBe(game.fnv1aHash("atoll"));
    const a = game.createMulberry32(42);
    const b = game.createMulberry32(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("board generator & solver", () => {
  const board = game.generateDailyBoard(DATE);

  it("generates a deterministic, solvable daily board whose optimal route hits Reef Max", () => {
    expect(board.cells).toHaveLength(37);
    expect(board.puzzleNumber).toBe(game.getPuzzleNumber(DATE));
    expect(board.solution.maxScore).toBeGreaterThanOrEqual(500);
    expect(board.solution.minHopsForMax).toBeGreaterThanOrEqual(5);
    expect(game.generateDailyBoard(DATE)).toEqual(board);

    const final = game.replayRoute(board, board.solution.optimalMoves);
    expect(final.status).toBe("escaped");
    expect(final.finalScore).toBe(board.solution.maxScore);
    expect(final.efficiencyPct).toBe(100);
  });

  it("generates solvable practice boards independently of date", () => {
    const practice = game.generatePracticeBoard("abc");
    expect(practice.mode).toBe("practice");
    expect(practice.puzzleNumber).toBeNull();
    expect(game.solveBoard(practice.cells)?.maxScore).toBe(practice.solution.maxScore);
  });
});

describe("game engine", () => {
  it("collects treasure, doubles with a beacon, docks, and ignores illegal hops", () => {
    const start = game.createGameState(treasureBoard());
    expect(game.applyMove(start, 3)).toBe(start);
    expect(game.getLegalMoves(start)).toHaveLength(6);

    const final = game.replayRoute(treasureBoard(), [19, 20, 21, 3]);
    expect(final.status).toBe("escaped");
    expect(final.beaconsHit).toBe(1);
    expect(final.finalScore).toBe(400);
    expect(final.efficiencyPct).toBe(40);
    expect(game.getLegalMoves(final)).toEqual([]);
  });

  it("strands with 50% salvage and scouts as if the current tile had sunk", () => {
    expect(game.computeSalvagedScore(155)).toBe(77);
    expect(game.computeEfficiencyPct(10, 0)).toBe(0);

    const stranded = game.applyMove(
      game.createGameState(
        makeBoard({ 15: { kind: "water", jump: 0, maxDurability: 0 }, 19: { kind: "gem", points: 150, jump: 4 } }),
      ),
      19,
    );
    expect(stranded.status).toBe("stranded");
    expect(stranded.finalScore).toBe(75);

    const state = game.createGameState(makeBoard());
    expect(game.getScoutMovesFromTile(state, 19)).not.toContain(game.START_INDEX);
    expect(game.routeToSegments([19, 20])).toEqual([
      { from: game.START_INDEX, to: 19 },
      { from: 19, to: 20 },
    ]);
  });

  it("ranks runs and assigns titles", () => {
    const base = { finalScore: 500, hops: 8, tryNumber: 2, status: "escaped" as const };
    expect(game.compareRuns({ ...base, finalScore: 600 }, base)).toBeGreaterThan(0);
    expect(game.compareRuns({ ...base, status: "stranded" }, base)).toBeLessThan(0);
    expect(game.compareRuns({ ...base, hops: 7 }, base)).toBeGreaterThan(0);
    expect(game.compareRuns({ ...base, tryNumber: 1 }, base)).toBeGreaterThan(0);
    expect(game.getRankTitle("escaped", 100).title).toBe("Reef Sovereign");
    expect(game.getRankTitle("stranded", 90).title).toBe("Stranded at Sea");
  });
});

describe("storage & sharing", () => {
  const playTo = (route: number[]) => game.replayRoute(treasureBoard(), route);

  it("persists progress, completions, abandoned tries, streaks, and resets stale versions", () => {
    const storage = new MemoryStorage();
    storage.setItem("atoll:stats", JSON.stringify({ v: 1, played: 9 }));
    expect(store.loadStats(storage)).toEqual(store.createEmptyStats());

    store.recordDailyProgress(playTo([19, 20]), storage);
    expect(store.getSavedDailyRun(DATE, storage)).toEqual({ attempts: [], activeMoves: [19, 20] });

    const done = store.recordDailyCompletion(playTo([19, 20, 21, 3]), storage);
    expect(done).toMatchObject({ played: 1, escaped: 1, currentStreak: 1, bestScore: 400 });

    const abandoned = store.abandonDailyTry(playTo([19]), storage);
    expect(abandoned.played).toBe(1);
    expect(store.getSavedDailyRun(DATE, storage)?.attempts.at(-1)).toMatchObject({
      status: "stranded",
      finalScore: 75,
    });

    const a = (finalScore: number, tryNumber: number): SavedDailyAttempt => ({
      moves: [],
      finalScore,
      hops: 5,
      tryNumber,
      efficiencyPct: 0,
      status: "escaped",
    });
    expect(store.bestAttempt([a(300, 1), a(500, 2), a(500, 3)])?.tryNumber).toBe(2);
  });

  it("formats concise share receipts and condenses long trails", () => {
    const state = playTo([19, 20, 21, 3]);
    const num = game.getPuzzleNumber(DATE);
    const receipt = game.formatShareReceipt(state, 3);
    expect(game.shareTitle(state)).toBe(`Atoll No. ${num}`);
    expect(receipt).toContain(`#Atoll No. ${num}`);
    expect(receipt).toContain("(3 tries)");
    expect(game.formatShareReceipt(state, 1)).toContain("(1 try)");
    expect(receipt).not.toMatch(/#\d/);
    expect(receipt).toContain("🚤 💰 🏮 🏝️ ⚓");
    expect(receipt.endsWith(game.ATOLL_URL)).toBe(true);
    expect([...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(receipt)].length).toBeLessThan(300);

    const trail = game.formatAttemptTrail(
      makeBoard().cells,
      Array.from({ length: 20 }, () => 5),
      "stranded",
    );
    expect(trail.split(" ")).toHaveLength(12);
    expect(trail.endsWith("🌊")).toBe(true);
  });

  it("formats countdown to the next UTC daily reef and finds exact max scores on branchy boards", () => {
    expect(game.formatTimeUntilNextUtcDay(new Date("2026-12-15T21:45:30Z"))).toBe("02:14:30");
    expect(game.formatTimeUntilNextUtcDay(new Date("2026-12-15T23:59:59Z"))).toBe("00:00:01");
    expect(game.generateDailyBoard("2026-12-19").solution.maxScore).toBe(630);
  });
});
