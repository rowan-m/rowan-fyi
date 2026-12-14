import { compareRuns } from "./_engine";
import { getPreviousUtcDate } from "./_prng";
import type { GameState, PlannedMove, SavedDailyAttempt, SavedDailyRun, StoredStats } from "./_types";

const STORAGE_KEY = "atoll:v4:stats";
const MAX_STORED_ATTEMPTS = 50;

export function createEmptyStats(): StoredStats {
  return {
    played: 0,
    escaped: 0,
    currentStreak: 0,
    maxStreak: 0,
    bestScore: 0,
    bestEfficiency: 0,
    lastCompletedDate: null,
    dailyRuns: {},
  };
}

function getSafeStorage(explicit?: Storage): Storage | null {
  if (explicit) return explicit;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function parseMoveList(raw: unknown): PlannedMove[] {
  if (!Array.isArray(raw)) return [];
  const moves: PlannedMove[] = [];
  for (const item of raw) {
    if (
      typeof item === "object" &&
      item !== null &&
      typeof (item as PlannedMove).to === "number" &&
      typeof (item as PlannedMove).usedGust === "boolean"
    ) {
      moves.push({ to: (item as PlannedMove).to, usedGust: (item as PlannedMove).usedGust });
    }
  }
  return moves;
}

function parseSavedAttempt(raw: unknown): SavedDailyAttempt | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const c = raw as Partial<SavedDailyAttempt>;
  const moves = parseMoveList(c.moves);
  if (
    moves.length > 0 &&
    typeof c.finalScore === "number" &&
    typeof c.hops === "number" &&
    c.hops > 0 &&
    typeof c.tryNumber === "number" &&
    c.tryNumber >= 1 &&
    typeof c.efficiencyPct === "number" &&
    (c.status === "escaped" || c.status === "stranded")
  ) {
    return {
      moves,
      finalScore: c.finalScore,
      hops: c.hops,
      tryNumber: c.tryNumber,
      efficiencyPct: c.efficiencyPct,
      status: c.status,
    };
  }
  return null;
}

function sanitizeSavedRuns(rawRuns: unknown): Record<string, SavedDailyRun> {
  if (typeof rawRuns !== "object" || rawRuns === null) {
    return {};
  }
  const cleanMap = new Map<string, SavedDailyRun>();
  for (const [dateKey, entry] of Object.entries(rawRuns)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || typeof entry !== "object" || entry === null) continue;
    const rawRun = entry as Partial<SavedDailyRun>;
    const attempts = Array.isArray(rawRun.attempts)
      ? rawRun.attempts.map(parseSavedAttempt).filter((a): a is SavedDailyAttempt => a !== null)
      : [];
    const parsedBest = parseSavedAttempt(rawRun.best);
    const activeMoves = parseMoveList(rawRun.activeMoves);
    const activeTryNumber =
      activeMoves.length > 0 && typeof rawRun.activeTryNumber === "number" && rawRun.activeTryNumber >= 1
        ? rawRun.activeTryNumber
        : null;
    const fallbackTries = attempts.length + (activeTryNumber ? 1 : 0);
    const totalTries =
      typeof rawRun.totalTries === "number" && rawRun.totalTries >= fallbackTries ? rawRun.totalTries : fallbackTries;

    if (!parsedBest && attempts.length === 0 && activeMoves.length === 0) {
      continue;
    }

    let best = parsedBest;
    for (const item of attempts) {
      if (!best || compareRuns(item, best) > 0) {
        best = item;
      }
    }

    cleanMap.set(dateKey, {
      best,
      totalTries,
      attempts: attempts.slice(-MAX_STORED_ATTEMPTS),
      activeMoves,
      activeTryNumber,
    });
  }
  return Object.fromEntries(cleanMap);
}

/**
 * Loads saved unlimited multi-try Atoll statistics from Storage, safely returning defaults on errors.
 */
export function loadStats(explicitStorage?: Storage): StoredStats {
  const storage = getSafeStorage(explicitStorage);
  if (!storage) return createEmptyStats();

  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyStats();
    const parsed = JSON.parse(raw) as Partial<StoredStats>;
    if (typeof parsed !== "object" || parsed === null) return createEmptyStats();

    return {
      played: typeof parsed.played === "number" && parsed.played >= 0 ? parsed.played : 0,
      escaped: typeof parsed.escaped === "number" && parsed.escaped >= 0 ? parsed.escaped : 0,
      currentStreak: typeof parsed.currentStreak === "number" && parsed.currentStreak >= 0 ? parsed.currentStreak : 0,
      maxStreak: typeof parsed.maxStreak === "number" && parsed.maxStreak >= 0 ? parsed.maxStreak : 0,
      bestScore: typeof parsed.bestScore === "number" && parsed.bestScore >= 0 ? parsed.bestScore : 0,
      bestEfficiency:
        typeof parsed.bestEfficiency === "number" && parsed.bestEfficiency >= 0 ? parsed.bestEfficiency : 0,
      lastCompletedDate:
        typeof parsed.lastCompletedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.lastCompletedDate)
          ? parsed.lastCompletedDate
          : null,
      dailyRuns: sanitizeSavedRuns(parsed.dailyRuns),
    };
  } catch {
    return createEmptyStats();
  }
}

function saveStats(stats: StoredStats, explicitStorage?: Storage): void {
  const storage = getSafeStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

/**
 * Returns true if candidate attempt outranks previous best attempt (Score -> Escaped -> Fewer Hops -> Fewer Tries).
 */
export function isBetterAttempt(candidate: SavedDailyAttempt, prev: SavedDailyAttempt): boolean {
  return compareRuns(candidate, prev) > 0;
}

/**
 * Returns a saved daily run for the given UTC date if one exists.
 */
export function getSavedDailyRun(dateStr: string, explicitStorage?: Storage): SavedDailyRun | null {
  const stats = loadStats(explicitStorage);
  const runsMap = new Map<string, SavedDailyRun>(Object.entries(stats.dailyRuns));
  return runsMap.get(dateStr) ?? null;
}

function pruneOldRuns(runsMap: Map<string, SavedDailyRun>): void {
  const sortedDates = [...runsMap.keys()].sort();
  while (sortedDates.length > 60) {
    const oldest = sortedDates.shift();
    if (oldest) runsMap.delete(oldest);
  }
}

/**
 * Persists an in-progress daily run after at least 1 hop so tab reloads resume cleanly without losing try count.
 */
export function recordDailyProgress(state: GameState, explicitStorage?: Storage): SavedDailyRun | null {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) {
    return getSavedDailyRun(state.board.dateStr, explicitStorage);
  }

  const stats = loadStats(explicitStorage);
  const runsMap = new Map<string, SavedDailyRun>(Object.entries(stats.dailyRuns));
  const existing = runsMap.get(state.board.dateStr) ?? null;

  const activeTryNumber = existing?.activeTryNumber ?? (existing?.totalTries ?? 0) + 1;
  const totalTries = Math.max(existing?.totalTries ?? 0, activeTryNumber);
  const activeMoves: PlannedMove[] = state.moves.map((step) => ({ to: step.to, usedGust: step.usedGust }));

  const updatedRun: SavedDailyRun = {
    best: existing?.best ?? null,
    totalTries,
    attempts: existing?.attempts ?? [],
    activeMoves,
    activeTryNumber,
  };

  runsMap.set(state.board.dateStr, updatedRun);
  pruneOldRuns(runsMap);
  saveStats({ ...stats, dailyRuns: Object.fromEntries(runsMap) }, explicitStorage);
  return updatedRun;
}

function persistAttempt(
  state: GameState,
  attemptStatus: "escaped" | "stranded",
  finalScore: number,
  efficiencyPct: number,
  explicitStorage?: Storage,
): StoredStats {
  const stats = loadStats(explicitStorage);
  if (state.board.mode !== "daily" || state.moves.length === 0) {
    return stats;
  }

  const dateStr = state.board.dateStr;
  const runsMap = new Map<string, SavedDailyRun>(Object.entries(stats.dailyRuns));
  const existing = runsMap.get(dateStr) ?? null;

  const tryNumber = existing?.activeTryNumber ?? (existing?.totalTries ?? 0) + 1;
  const totalTries = Math.max(existing?.totalTries ?? 0, tryNumber);
  const attempt: SavedDailyAttempt = {
    moves: state.moves.map((step) => ({ to: step.to, usedGust: step.usedGust })),
    finalScore,
    hops: state.moves.length,
    tryNumber,
    efficiencyPct,
    status: attemptStatus,
  };

  let played = stats.played;
  let escaped = stats.escaped;
  let currentStreak = stats.currentStreak;
  let maxStreak = stats.maxStreak;
  let lastCompletedDate = stats.lastCompletedDate;

  const priorAttempts = existing?.attempts ?? [];
  if (priorAttempts.length === 0) {
    played += 1;
    if (attempt.status === "escaped") escaped += 1;
    const yesterday = getPreviousUtcDate(dateStr);
    if (stats.lastCompletedDate === dateStr) {
      currentStreak = Math.max(1, stats.currentStreak);
    } else if (yesterday !== null && stats.lastCompletedDate === yesterday) {
      currentStreak = stats.currentStreak + 1;
    } else {
      currentStreak = 1;
    }
    maxStreak = Math.max(stats.maxStreak, currentStreak);
    lastCompletedDate = dateStr;
  } else {
    const alreadyEscaped = priorAttempts.some((a) => a.status === "escaped");
    if (!alreadyEscaped && attempt.status === "escaped") {
      escaped += 1;
    }
  }

  const nextBest = existing?.best && !isBetterAttempt(attempt, existing.best) ? existing.best : attempt;
  const nextAttempts = [...priorAttempts, attempt].slice(-MAX_STORED_ATTEMPTS);

  runsMap.set(dateStr, {
    best: nextBest,
    totalTries,
    attempts: nextAttempts,
    activeMoves: [],
    activeTryNumber: null,
  });
  pruneOldRuns(runsMap);

  const nextStats: StoredStats = {
    played,
    escaped,
    currentStreak,
    maxStreak,
    bestScore: Math.max(stats.bestScore, attempt.finalScore),
    bestEfficiency: Math.max(stats.bestEfficiency, attempt.efficiencyPct),
    lastCompletedDate,
    dailyRuns: Object.fromEntries(runsMap),
  };

  saveStats(nextStats, explicitStorage);
  return nextStats;
}

/**
 * Records a finished daily attempt (escaped or stranded), promoting Best Record via Score -> Hops -> Tries.
 */
export function recordDailyCompletion(state: GameState, explicitStorage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status === "playing") {
    return loadStats(explicitStorage);
  }
  return persistAttempt(state, state.status, state.finalScore, state.efficiencyPct, explicitStorage);
}

/**
 * Finalizes an abandoned mid-try run after >= 1 hop as stranded (50% salvage) and advances try count.
 */
export function abandonDailyTry(state: GameState, explicitStorage?: Storage): StoredStats {
  if (state.board.mode !== "daily" || state.status !== "playing" || state.moves.length === 0) {
    return loadStats(explicitStorage);
  }
  const salvagedScore = Math.floor(state.rawPoints * 0.5);
  const maxScore = state.board.solution.maxScore;
  const efficiencyPct = maxScore > 0 ? Math.min(100, Math.round((salvagedScore / maxScore) * 100)) : 0;
  return persistAttempt(state, "stranded", salvagedScore, efficiencyPct, explicitStorage);
}
