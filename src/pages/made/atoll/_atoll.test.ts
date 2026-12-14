import { describe, expect, it } from "vitest";
import {
  applyMove,
  compareRuns,
  computeEfficiencyPct,
  computeSalvagedScore,
  createGameState,
  getLegalMoves,
  getRankTitle,
  getScoutMovesFromTile,
  replayRoute,
  routeToSegments,
} from "./_engine";
import { generateDailyBoard, generatePracticeBoard, solveBoard } from "./_generator";
import { createMulberry32, fnv1aHash, getPreviousUtcDate, getPuzzleNumber } from "./_prng";
import { ATOLL_URL, formatAttemptTrail, formatShareReceipt, shareTitle } from "./_share";
import {
  abandonDailyTry,
  bestAttempt,
  createEmptyStats,
  getSavedDailyRun,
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
  hexDirection,
  hexDistance,
  type BoardCell,
  type GeneratedBoard,
  type SavedDailyAttempt,
} from "./_types";

const DATE = "2026-12-14";

/** All-stone board (jump 1, single visit) with optional per-cell overrides. */
function makeBoard(overrides: Record<number, Partial<BoardCell>> = {}, mode: GeneratedBoard["mode"] = "daily") {
  const patches = new Map(Object.entries(overrides).map(([k, v]) => [Number(k), v]));
  const cells: BoardCell[] = HEX_COORDS.map((coord) => {
    const isPier = PIER_INDICES.some((p) => p === coord.index);
    let kind: BoardCell["kind"] = coord.index === START_INDEX ? "start" : "stone";
    if (isPier) kind = "pier";
    return {
      ...coord,
      kind,
      jump: isPier ? 0 : 1,
      points: 0,
      maxDurability: 1,
      ...patches.get(coord.index),
    };
  });
  return {
    seedKey: DATE,
    mode,
    puzzleNumber: mode === "daily" ? getPuzzleNumber(DATE) : null,
    dateStr: DATE,
    cells,
    solution: {
      maxScore: 1000,
      minHopsForMax: 4,
      optimalMoves: [],
      minEscapeJumps: 2,
      safeBailoutScore: 0,
      escapeRouteCount: 1,
    },
  } satisfies GeneratedBoard;
}

/** Start → gem (19) → beacon (20) → 21, which jumps 3 to the corner pier (3). */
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

describe("hex geometry", () => {
  it("models a 37-hex lagoon with a centre start and four corner piers", () => {
    expect(TOTAL_CELLS).toBe(37);
    expect(HEX_COORDS.at(START_INDEX)).toMatchObject({ q: 0, r: 0 });
    expect(axialToIndex(0, 0)).toBe(START_INDEX);
    expect(axialToIndex(4, 0)).toBeUndefined();
    for (const pier of PIER_INDICES) expect(hexDistance(START_INDEX, pier)).toBe(3);
  });

  it("measures distance and straight-ray direction", () => {
    expect(hexDistance(START_INDEX, START_INDEX)).toBe(0);
    expect(hexDistance(START_INDEX, 21)).toBe(3);
    expect(hexDirection(START_INDEX, 19)).toBe("E");
    expect(hexDirection(START_INDEX, 15)).toBe("W");
    expect(hexDirection(21, 3)).not.toBeNull();
    expect(hexDirection(START_INDEX, START_INDEX)).toBeNull();
  });

  it("maps arrow keys to neighbouring hexes and stops at the edge", () => {
    expect(findAdjacentHexIndex(START_INDEX, "ArrowRight")).toBe(19);
    expect(findAdjacentHexIndex(START_INDEX, "ArrowLeft")).toBe(17);
    expect(findAdjacentHexIndex(START_INDEX, "ArrowUp")).not.toBeNull();
    expect(findAdjacentHexIndex(21, "ArrowRight")).toBeNull();
  });
});

describe("dates and seeding", () => {
  it("numbers puzzles and steps back across month boundaries", () => {
    expect(getPuzzleNumber("2026-12-02")).toBe(getPuzzleNumber("2026-12-01") + 1);
    expect(getPreviousUtcDate("2026-03-01")).toBe("2026-02-28");
  });

  it("produces deterministic hashes and random streams", () => {
    expect(fnv1aHash("atoll")).toBe(fnv1aHash("atoll"));
    const a = createMulberry32(42);
    const b = createMulberry32(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("board generation", () => {
  const board = generateDailyBoard(DATE);

  it("generates a stable, solvable daily board", () => {
    expect(board.cells).toHaveLength(37);
    expect(board.puzzleNumber).toBe(getPuzzleNumber(DATE));
    expect(board.solution.maxScore).toBe(1660);
    expect(board.solution.minHopsForMax).toBe(12);
    expect(PIER_INDICES.map((i) => board.cells.at(i)?.kind)).toEqual(["pier", "pier", "pier", "pier"]);
    expect(board.cells.at(START_INDEX)?.kind).toBe("start");
    expect(generateDailyBoard(DATE)).toEqual(board);
  });

  it("replays the solver's optimal route to a Reef Max escape", () => {
    const final = replayRoute(board, board.solution.optimalMoves);
    expect(final.status).toBe("escaped");
    expect(final.finalScore).toBe(board.solution.maxScore);
    expect(final.efficiencyPct).toBe(100);
  });

  it("seeds practice boards independently of the date", () => {
    const practice = generatePracticeBoard("abc");
    expect(practice.mode).toBe("practice");
    expect(practice.puzzleNumber).toBeNull();
    expect(practice.solution.maxScore).toBe(940);
    expect(solveBoard(practice.cells)?.maxScore).toBe(940);
  });
});

describe("game engine", () => {
  it("scores salvage and efficiency", () => {
    expect(computeSalvagedScore(155)).toBe(77);
    expect(computeEfficiencyPct(500, 1000)).toBe(50);
    expect(computeEfficiencyPct(2000, 1000)).toBe(100);
    expect(computeEfficiencyPct(10, 0)).toBe(0);
  });

  it("collects treasure, doubles with a beacon and docks", () => {
    const board = treasureBoard();
    let state = createGameState(board);
    expect(getLegalMoves(state)).toHaveLength(6);
    state = applyMove(state, 19);
    expect(state.rawPoints).toBe(150);
    expect(state.durability.at(START_INDEX)).toBe(0);
    state = applyMove(state, 20);
    expect(state.beaconsHit).toBe(1);
    expect(state.moves.at(-1)).toEqual({ from: 19, to: 20, pointsEarned: 50, beaconEarned: true });
    state = applyMove(state, 21);
    expect(getLegalMoves(state)).toContain(3);
    state = applyMove(state, 3);
    expect(state.status).toBe("escaped");
    expect(state.finalScore).toBe(400);
    expect(state.efficiencyPct).toBe(40);
    expect(getLegalMoves(state)).toEqual([]);
  });

  it("ignores illegal hops", () => {
    const state = createGameState(treasureBoard());
    expect(applyMove(state, 3)).toBe(state);
  });

  it("strands with half the raw haul when no hop remains", () => {
    const board = makeBoard({
      15: { kind: "water", jump: 0, maxDurability: 0 },
      19: { kind: "gem", points: 150, jump: 4 },
    });
    const state = applyMove(createGameState(board), 19);
    expect(state.status).toBe("stranded");
    expect(state.finalScore).toBe(75);
  });

  it("scouts from other tiles as if the current tile had already sunk", () => {
    const state = createGameState(makeBoard());
    expect(getScoutMovesFromTile(state, START_INDEX)).toEqual(getLegalMoves(state));
    expect(getScoutMovesFromTile(state, 19)).not.toContain(START_INDEX);
    expect(getScoutMovesFromTile(state, 19).length).toBeGreaterThan(0);
  });

  it("converts and replays routes", () => {
    expect(routeToSegments([19, 20])).toEqual([
      { from: START_INDEX, to: 19 },
      { from: 19, to: 20 },
    ]);
    expect(replayRoute(treasureBoard(), [19, 20, 21, 3]).finalScore).toBe(400);
  });

  it("ranks runs by score, docking, hops then tries", () => {
    const base = { finalScore: 500, hops: 8, tryNumber: 2, status: "escaped" as const };
    expect(compareRuns({ ...base, finalScore: 600 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, status: "stranded" }, base)).toBeLessThan(0);
    expect(compareRuns({ ...base, hops: 7 }, base)).toBeGreaterThan(0);
    expect(compareRuns({ ...base, tryNumber: 1 }, base)).toBeGreaterThan(0);
    expect(compareRuns(base, { ...base })).toBe(0);
  });

  it("titles results by status and efficiency", () => {
    expect(getRankTitle("escaped", 100).title).toBe("Reef Sovereign");
    expect(getRankTitle("escaped", 50).title).toBe("Reef Comber");
    expect(getRankTitle("escaped", 0).title).toBe("Shore Wader");
    expect(getRankTitle("stranded", 90).title).toBe("Stranded at Sea");
  });
});

describe("storage", () => {
  const playTo = (route: number[]) => replayRoute(treasureBoard(), route);

  it("starts empty and discards blobs from other versions or bad JSON", () => {
    const storage = new MemoryStorage();
    expect(loadStats(storage)).toEqual(createEmptyStats());
    storage.setItem("atoll:stats", JSON.stringify({ v: 1, played: 9 }));
    expect(loadStats(storage)).toEqual(createEmptyStats());
    storage.setItem("atoll:stats", "{oops");
    expect(loadStats(storage)).toEqual(createEmptyStats());
  });

  it("saves in-progress routes and finished attempts", () => {
    const storage = new MemoryStorage();
    recordDailyProgress(playTo([19, 20]), storage);
    expect(getSavedDailyRun(DATE, storage)).toEqual({ attempts: [], activeMoves: [19, 20] });

    const stats = recordDailyCompletion(playTo([19, 20, 21, 3]), storage);
    expect(stats).toMatchObject({ played: 1, escaped: 1, currentStreak: 1, bestScore: 400, lastCompletedDate: DATE });
    const run = getSavedDailyRun(DATE, storage);
    expect(run?.activeMoves).toEqual([]);
    expect(run?.attempts).toEqual([
      { moves: [19, 20, 21, 3], finalScore: 400, hops: 4, tryNumber: 1, efficiencyPct: 40, status: "escaped" },
    ]);
  });

  it("counts a day once and finalizes abandoned tries as stranded salvage", () => {
    const storage = new MemoryStorage();
    recordDailyCompletion(playTo([19, 20, 21, 3]), storage);
    const stats = abandonDailyTry(playTo([19]), storage);
    expect(stats.played).toBe(1);
    expect(getSavedDailyRun(DATE, storage)?.attempts.at(-1)).toMatchObject({
      tryNumber: 2,
      status: "stranded",
      finalScore: 75,
    });
  });

  it("extends streaks on consecutive days and ignores practice runs", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      "atoll:stats",
      JSON.stringify({ ...createEmptyStats(), v: 5, currentStreak: 3, lastCompletedDate: getPreviousUtcDate(DATE) }),
    );
    expect(recordDailyCompletion(playTo([19, 20, 21, 3]), storage).currentStreak).toBe(4);

    const practice = replayRoute(makeBoard({}, "practice"), [19]);
    expect(abandonDailyTry(practice, storage).played).toBe(1);
  });

  it("picks the best attempt", () => {
    const attempt = (finalScore: number, tryNumber: number): SavedDailyAttempt => ({
      moves: [],
      finalScore,
      hops: 5,
      tryNumber,
      efficiencyPct: 0,
      status: "escaped",
    });
    expect(bestAttempt([])).toBeNull();
    expect(bestAttempt([attempt(300, 1), attempt(500, 2), attempt(500, 3)])?.tryNumber).toBe(2);
  });
});

describe("share receipt", () => {
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  const graphemes = (text: string) => [...segmenter.segment(text)].length;

  it("summarizes a docked run with the canonical link", () => {
    const state = replayRoute(treasureBoard(), [19, 20, 21, 3]);
    const receipt = formatShareReceipt(state, { tryNumber: 1, totalTries: 1 });
    expect(shareTitle(state)).toBe(`Atoll #${getPuzzleNumber(DATE)}`);
    expect(receipt).toContain("Docked in 4 hops on my 1st try");
    expect(receipt).toContain("💎─⚡─●─🚤");
    expect(receipt.endsWith(ATOLL_URL)).toBe(true);
    expect(graphemes(receipt)).toBeLessThan(300);
  });

  it("stays Bluesky-sized for long multi-try runs", () => {
    const board = generateDailyBoard(DATE);
    const state = replayRoute(board, board.solution.optimalMoves);
    const attempts = Array.from({ length: 9 }, (_, i) => ({
      moves: [],
      finalScore: 1000 + i,
      hops: 12,
      tryNumber: i + 1,
      efficiencyPct: 60,
      status: "escaped" as const,
    }));
    const receipt = formatShareReceipt(state, { tryNumber: 9, totalTries: 9, attempts });
    expect(receipt).toContain("Cleared the lagoon");
    expect(graphemes(receipt)).toBeLessThan(300);
  });

  it("condenses long trails and marks strandings", () => {
    const cells = makeBoard().cells;
    const trail = formatAttemptTrail(
      cells,
      Array.from({ length: 20 }, () => 5),
      "stranded",
    );
    expect(trail.split("─")).toHaveLength(12);
    expect(trail).toContain("…");
    expect(trail.endsWith("🌊")).toBe(true);
  });
});
