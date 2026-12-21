import {
  TOTAL_CELLS,
  compareRuns,
  computeEfficiencyPct,
  computeSalvagedScore,
  getPreviousUtcDate,
  type GameState,
  type SavedDailyAttempt,
  type SavedDailyRun,
  type StoredStats,
} from "./_game";

const STORAGE_KEY = "atoll:stats";
const VERSION = 6;
const MAX_STORED_DAYS = 60;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNonNegNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isCellIndex = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < TOTAL_CELLS;

function parseAttempt(raw: unknown): SavedDailyAttempt | null {
  if (!isRecord(raw)) return null;
  if (raw.status !== "escaped" && raw.status !== "stranded") return null;
  if (!Array.isArray(raw.moves) || !raw.moves.every(isCellIndex)) return null;
  if (
    !isNonNegNumber(raw.finalScore) ||
    !isNonNegNumber(raw.hops) ||
    !isNonNegNumber(raw.tryNumber) ||
    !isNonNegNumber(raw.efficiencyPct)
  ) {
    return null;
  }
  return {
    moves: [...raw.moves],
    finalScore: raw.finalScore,
    hops: raw.hops,
    tryNumber: raw.tryNumber,
    efficiencyPct: raw.efficiencyPct,
    status: raw.status,
  };
}

function parseDailyRun(raw: unknown): SavedDailyRun | null {
  if (!isRecord(raw) || !Array.isArray(raw.attempts) || !Array.isArray(raw.activeMoves)) return null;
  if (!raw.activeMoves.every(isCellIndex)) return null;
  const attempts: SavedDailyAttempt[] = [];
  for (const item of raw.attempts) {
    const parsed = parseAttempt(item);
    if (parsed) attempts.push(parsed);
  }
  return { attempts, activeMoves: [...raw.activeMoves] };
}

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
    const raw: unknown = JSON.parse((storage ?? localStorage).getItem(STORAGE_KEY) ?? "{}");
    if (!isRecord(raw) || raw.v !== VERSION) return createEmptyStats();
    const dailyRuns: Record<string, SavedDailyRun> = isRecord(raw.dailyRuns)
      ? Object.fromEntries(
          Object.entries(raw.dailyRuns).flatMap(([dateKey, entry]) => {
            const parsed = parseDailyRun(entry);
            return parsed && dateKey !== "__proto__" ? [[dateKey, parsed] as const] : [];
          }),
        )
      : {};
    return {
      played: isNonNegNumber(raw.played) ? raw.played : 0,
      escaped: isNonNegNumber(raw.escaped) ? raw.escaped : 0,
      currentStreak: isNonNegNumber(raw.currentStreak) ? raw.currentStreak : 0,
      bestScore: isNonNegNumber(raw.bestScore) ? raw.bestScore : 0,
      lastCompletedDate: typeof raw.lastCompletedDate === "string" ? raw.lastCompletedDate : null,
      dailyRuns,
    };
  } catch {
    return createEmptyStats();
  }
}

function saveStats(stats: StoredStats, storage?: Storage): StoredStats {
  try {
    (storage ?? localStorage).setItem(STORAGE_KEY, JSON.stringify({ v: VERSION, ...stats }));
  } catch {
    // Storage may be full or unavailable (private browsing).
  }
  return stats;
}

export const bestAttempt = (attempts: readonly SavedDailyAttempt[]): SavedDailyAttempt | null =>
  attempts.reduce<SavedDailyAttempt | null>((best, a) => (!best || compareRuns(a, best) > 0 ? a : best), null);

export const findDailyRun = (stats: StoredStats, dateStr: string): SavedDailyRun | null =>
  Object.entries(stats.dailyRuns).find(([k]) => k === dateStr)?.[1] ?? null;

export const getSavedDailyRun = (dateStr: string, storage?: Storage): SavedDailyRun | null =>
  findDailyRun(loadStats(storage), dateStr);

function withRun(stats: StoredStats, dateStr: string, run: SavedDailyRun): StoredStats {
  const nextRuns: StoredStats["dailyRuns"] = { ...stats.dailyRuns, [dateStr]: run };
  const entries = Object.entries(nextRuns);
  if (entries.length <= MAX_STORED_DAYS) return { ...stats, dailyRuns: nextRuns };
  const trimmed = entries.sort(([a], [b]) => (a < b ? -1 : Number(a > b))).slice(-MAX_STORED_DAYS);
  return { ...stats, dailyRuns: Object.fromEntries(trimmed) };
}

export function recordDailyProgress(state: GameState, storage?: Storage): void {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) return;
  const stats = loadStats(storage);
  const attempts = findDailyRun(stats, state.board.dateStr)?.attempts ?? [];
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
  const prior = findDailyRun(stats, dateStr)?.attempts ?? [];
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

export function recordDailyCompletion(state: GameState, storage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status === "playing" || state.moves.length === 0) return loadStats(storage);
  return persistAttempt(state, state.status, state.finalScore, storage);
}

export function abandonDailyTry(state: GameState, storage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) return loadStats(storage);
  return persistAttempt(state, "stranded", computeSalvagedScore(state.rawPoints), storage);
}
