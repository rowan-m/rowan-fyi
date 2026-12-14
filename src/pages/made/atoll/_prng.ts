const EPOCH_UTC_MS = Date.UTC(2026, 11, 1); // 2026-12-01 = #1
const MS_PER_DAY = 86_400_000;

/** The single reef composition every board is generated from. */
export const REEF_SPEC = {
  waterCount: 6,
  gemCount: 4,
  pearlCount: 4,
  raftCount: 1,
} as const;

/**
 * Computes an unsigned 32-bit FNV-1a hash from an arbitrary UTF-16 string.
 */
export function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1). Math.random() cannot be seeded,
 * and the daily board must be identical for every player.
 */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace<T>(rng: () => number, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const current = items.at(i) as T;
    items.splice(i, 1, items.at(j) as T);
    items.splice(j, 1, current);
  }
  return items;
}

export function formatUtcDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getPreviousUtcDate(dateStr: string): string {
  return formatUtcDate(new Date(Date.parse(dateStr) - MS_PER_DAY));
}

export function getPuzzleNumber(dateStr: string): number {
  const diffDays = Math.floor((Date.parse(dateStr) - EPOCH_UTC_MS) / MS_PER_DAY);
  return Math.max(1, diffDays + 1);
}
