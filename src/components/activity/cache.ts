import type { ActivityDataMap, ActivityKind } from "@/utils/activity-types";
import { asRecord } from "./format";
import { sanitizeCachedActivity } from "./parsers";

export const ACTIVITY_CACHE_TTL_MS = 15 * 60 * 1000;
export const ACTIVITY_STALE_MAX_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
const CACHE_KEY_PREFIX = "rowan-fyi-activity-v2:";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface CachedActivityRead<K extends ActivityKind> {
  status: "fresh" | "stale";
  data: ActivityDataMap[K];
  savedAt: number;
  backoffActive: boolean;
}

function getStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function cacheKey(kind: ActivityKind): string {
  return `${CACHE_KEY_PREFIX}${kind}`;
}

function safeRemove(store: StorageLike, key: string): void {
  try {
    store.removeItem(key);
  } catch {
    // Ignore storage removal errors in restricted modes.
  }
}

/**
 * Reads and strictly validates a cached activity entry.
 * - Corrupt, malformed, or future-skewed entries are evicted immediately.
 * - Expired entries within the stale grace window are retained (not destroyed)
 *   so offline or rate-limited loads can still display the last known item.
 */
export function readActivityCache<K extends ActivityKind>(
  kind: K,
  storage?: StorageLike,
  nowMs = Date.now(),
): CachedActivityRead<K> | null {
  const store = getStorage(storage);
  if (!store) return null;

  const key = cacheKey(kind);
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    safeRemove(store, key);
    return null;
  }

  const envelope = asRecord(parsed);
  const savedAt = envelope?.savedAt;
  const retryAfter = envelope?.retryAfter;
  const hasValidRetry =
    typeof retryAfter === "number" &&
    Number.isFinite(retryAfter) &&
    retryAfter > nowMs &&
    retryAfter - nowMs <= 60 * 60 * 1000;

  if (typeof savedAt !== "number" || !Number.isFinite(savedAt) || savedAt > nowMs + MAX_CLOCK_SKEW_MS) {
    safeRemove(store, key);
    return null;
  }

  const ageMs = nowMs - savedAt;
  if (ageMs >= ACTIVITY_STALE_MAX_MS) {
    safeRemove(store, key);
    return null;
  }

  const data = sanitizeCachedActivity(kind, envelope?.data);
  if (!data) {
    if (envelope?.data !== null || !hasValidRetry) {
      safeRemove(store, key);
    }
    return null;
  }

  return {
    status: ageMs < ACTIVITY_CACHE_TTL_MS ? "fresh" : "stale",
    data,
    savedAt,
    backoffActive: hasValidRetry,
  };
}

export function isBackoffActive(kind: ActivityKind, storage?: StorageLike, nowMs = Date.now()): boolean {
  const store = getStorage(storage);
  if (!store) return false;
  try {
    const raw = store.getItem(cacheKey(kind));
    if (!raw) return false;
    const envelope = asRecord(JSON.parse(raw));
    const retryAfter = envelope?.retryAfter;
    return (
      typeof retryAfter === "number" &&
      Number.isFinite(retryAfter) &&
      retryAfter > nowMs &&
      retryAfter - nowMs <= 60 * 60 * 1000
    );
  } catch {
    return false;
  }
}

export function writeActivityCache<K extends ActivityKind>(
  kind: K,
  data: ActivityDataMap[K],
  storage?: StorageLike,
  nowMs = Date.now(),
): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.setItem(cacheKey(kind), JSON.stringify({ savedAt: nowMs, data }));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

/**
 * Records a temporary backoff window (e.g. on HTTP 403/429) while preserving any
 * previously cached valid data for stale fallback.
 */
export function writeActivityBackoff(
  kind: ActivityKind,
  backoffMs = ACTIVITY_RATE_LIMIT_BACKOFF_MS,
  storage?: StorageLike,
  nowMs = Date.now(),
): void {
  const store = getStorage(storage);
  if (!store) return;

  const existing = readActivityCache(kind, store, nowMs);
  const rawBackoff = Number.isFinite(backoffMs) ? backoffMs : ACTIVITY_RATE_LIMIT_BACKOFF_MS;
  const clampedBackoff = Math.min(Math.max(rawBackoff, 30_000), 60 * 60 * 1000);
  const payload = existing
    ? { savedAt: existing.savedAt, data: existing.data, retryAfter: nowMs + clampedBackoff }
    : { savedAt: nowMs, data: null, retryAfter: nowMs + clampedBackoff };

  try {
    store.setItem(cacheKey(kind), JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
