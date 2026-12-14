import { compareRuns, computeEfficiencyPct, computeSalvagedScore } from "./_engine";
import { getPreviousUtcDate } from "./_prng";
import type { GameState, SavedDailyAttempt, SavedDailyRun, StoredStats } from "./_types";

/** Bump VERSION whenever the stored shape changes; mismatched data is simply discarded. */
const STORAGE_KEY = "atoll:stats";
const VERSION = 5;
const MAX_STORED_DAYS = 60;

export const createEmptyStats = (): StoredStats => ({
  played: 0,
  escaped: 0,
  currentStreak: 0,
  bestScore: 0,
  lastCompletedDate: null,
  dailyRuns: {},
});

export function loadStats(storage?: Storage): StoredStats {
  try {
    const { v, ...stats } = JSON.parse((storage ?? localStorage).getItem(STORAGE_KEY) ?? "{}") as StoredStats & {
      v?: number;
    };
    return v === VERSION ? stats : createEmptyStats();
  } catch {
    return createEmptyStats();
  }
}

function saveStats(stats: StoredStats, storage?: Storage): StoredStats {
  try {
    (storage ?? localStorage).setItem(STORAGE_KEY, JSON.stringify({ v: VERSION, ...stats }));
  } catch {
    // Storage may be full or unavailable (private browsing); the game still works for this session.
  }
  return stats;
}

export const bestAttempt = (attempts: readonly SavedDailyAttempt[]): SavedDailyAttempt | null =>
  attempts.reduce<SavedDailyAttempt | null>((best, a) => (!best || compareRuns(a, best) > 0 ? a : best), null);

export function getSavedDailyRun(dateStr: string, storage?: Storage): SavedDailyRun | null {
  return new Map(Object.entries(loadStats(storage).dailyRuns)).get(dateStr) ?? null;
}

function withRun(stats: StoredStats, dateStr: string, run: SavedDailyRun): StoredStats {
  const runs = Object.entries({ ...stats.dailyRuns, [dateStr]: run })
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-MAX_STORED_DAYS);
  return { ...stats, dailyRuns: Object.fromEntries(runs) };
}

/**
 * Persists the in-progress daily route after each hop so a reload resumes the same try.
 */
export function recordDailyProgress(state: GameState, storage?: Storage): void {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) return;
  const stats = loadStats(storage);
  const attempts = getSavedDailyRun(state.board.dateStr, storage)?.attempts ?? [];
  saveStats(withRun(stats, state.board.dateStr, { attempts, activeMoves: state.moves.map((m) => m.to) }), storage);
}

function nextStreak(stats: StoredStats, dateStr: string): number {
  if (stats.lastCompletedDate === dateStr) return Math.max(1, stats.currentStreak);
  return stats.lastCompletedDate === getPreviousUtcDate(dateStr) ? stats.currentStreak + 1 : 1;
}

export function createAttempt(
  state: GameState,
  status: SavedDailyAttempt["status"],
  finalScore: number,
  tryNumber: number,
): SavedDailyAttempt {
  return {
    moves: state.moves.map((m) => m.to),
    finalScore,
    hops: state.moves.length,
    tryNumber,
    efficiencyPct: computeEfficiencyPct(finalScore, state.board.solution.maxScore),
    status,
  };
}

function persistAttempt(state: GameState, status: SavedDailyAttempt["status"], finalScore: number, storage?: Storage) {
  const stats = loadStats(storage);
  const { dateStr } = state.board;
  const prior = getSavedDailyRun(dateStr, storage)?.attempts ?? [];
  const attempt = createAttempt(state, status, finalScore, prior.length + 1);
  const firstFinish = prior.length === 0;
  const firstEscape = status === "escaped" && !prior.some((a) => a.status === "escaped");
  const next: StoredStats = {
    played: stats.played + Number(firstFinish),
    escaped: stats.escaped + Number(firstEscape),
    currentStreak: firstFinish ? nextStreak(stats, dateStr) : stats.currentStreak,
    lastCompletedDate: firstFinish ? dateStr : stats.lastCompletedDate,
    bestScore: Math.max(stats.bestScore, finalScore),
    dailyRuns: stats.dailyRuns,
  };
  return saveStats(withRun(next, dateStr, { attempts: [...prior, attempt], activeMoves: [] }), storage);
}

/**
 * Records a finished daily attempt (escaped or stranded).
 */
export function recordDailyCompletion(state: GameState, storage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status === "playing" || state.moves.length === 0) return loadStats(storage);
  return persistAttempt(state, state.status, state.finalScore, storage);
}

/**
 * Finalizes an abandoned mid-try run (>= 1 hop) as stranded with the 50% salvage.
 */
export function abandonDailyTry(state: GameState, storage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) return loadStats(storage);
  return persistAttempt(state, "stranded", computeSalvagedScore(state.rawPoints), storage);
}
