import type { ReefConditionId, ReefConditionSpec } from "./_types";

const EPOCH_UTC_MS = Date.UTC(2026, 11, 1); // 2026-12-01 = #1
const MS_PER_DAY = 86_400_000;

export const REEF_CONDITIONS: Record<ReefConditionId, ReefConditionSpec> = {
  "calm-lagoon": {
    id: "calm-lagoon",
    name: "Calm Lagoon",
    weekdayLabel: "Mon",
    shortRule: "Classic atoll: 4 treasure chests, 4 pearls, 1 Tide Beacon, and 1 two-visit raft.",
    waterCount: 6,
    gemCount: 4,
    pearlCount: 4,
    beaconCount: 1,
    raftCount: 1,
    windGusts: 0,
  },
  "twin-beacons": {
    id: "twin-beacons",
    name: "Twin Beacons",
    weekdayLabel: "Tue",
    shortRule: "Two Tide Beacons on opposite quarters — light both for a 3× docked haul.",
    waterCount: 6,
    gemCount: 4,
    pearlCount: 4,
    beaconCount: 2,
    raftCount: 1,
    windGusts: 0,
  },
  "timber-rafts": {
    id: "timber-rafts",
    name: "Timber Rafts",
    weekdayLabel: "Wed",
    shortRule: "Four sturdy Timber Rafts hold 2 visits each before sinking beneath your wake.",
    waterCount: 7,
    gemCount: 4,
    pearlCount: 4,
    beaconCount: 1,
    raftCount: 4,
    windGusts: 0,
  },
  "deep-trench": {
    id: "deep-trench",
    name: "Deep Trench",
    weekdayLabel: "Thu",
    shortRule: "Deep-water channels split the reef — includes 1 Wind Gust (±1 hop distance).",
    waterCount: 9,
    gemCount: 4,
    pearlCount: 4,
    beaconCount: 1,
    raftCount: 2,
    windGusts: 1,
  },
  "trade-winds": {
    id: "trade-winds",
    name: "Trade Winds",
    weekdayLabel: "Fri",
    shortRule: "Two Wind Gusts let you adjust any hop by ±1 hex to thread tight channels.",
    waterCount: 10,
    gemCount: 4,
    pearlCount: 4,
    beaconCount: 1,
    raftCount: 1,
    windGusts: 2,
  },
  "sunken-galleon": {
    id: "sunken-galleon",
    name: "Sunken Galleon",
    weekdayLabel: "Sat",
    shortRule: "Six treasure chests scattered across the reef — chart a greedy line and still dock.",
    waterCount: 6,
    gemCount: 6,
    pearlCount: 3,
    beaconCount: 1,
    raftCount: 1,
    windGusts: 0,
  },
  "king-tide": {
    id: "king-tide",
    name: "King Tide",
    weekdayLabel: "Sun",
    shortRule: "Weekend showpiece: 2 Tide Beacons, 2 Timber Rafts, 5 chests, and 1 Wind Gust.",
    waterCount: 9,
    gemCount: 5,
    pearlCount: 4,
    beaconCount: 2,
    raftCount: 2,
    windGusts: 1,
  },
};

export const WEEKLY_CONDITION_ORDER: ReefConditionId[] = [
  "king-tide", // 0 = Sun
  "calm-lagoon", // 1 = Mon
  "twin-beacons", // 2 = Tue
  "timber-rafts", // 3 = Wed
  "deep-trench", // 4 = Thu
  "trade-winds", // 5 = Fri
  "sunken-galleon", // 6 = Sat
];

export const REEF_CONDITION_LIST: ReefConditionSpec[] = [
  REEF_CONDITIONS["calm-lagoon"],
  REEF_CONDITIONS["twin-beacons"],
  REEF_CONDITIONS["timber-rafts"],
  REEF_CONDITIONS["deep-trench"],
  REEF_CONDITIONS["trade-winds"],
  REEF_CONDITIONS["sunken-galleon"],
  REEF_CONDITIONS["king-tide"],
];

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
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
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

export function randInt(rng: () => number, minInclusive: number, maxInclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxInclusive - minInclusive + 1));
}

export function shuffleInPlace<T>(rng: () => number, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const current = items.at(i);
    const swapVal = items.at(j);
    if (current !== undefined && swapVal !== undefined) {
      items.splice(i, 1, swapVal);
      items.splice(j, 1, current);
    }
  }
  return items;
}

export function formatUtcDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function parseUtcDateMs(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

export function getPreviousUtcDate(dateStr: string): string | null {
  const ms = parseUtcDateMs(dateStr);
  if (ms === null) return null;
  return formatUtcDate(new Date(ms - MS_PER_DAY));
}

export function getPuzzleNumber(dateStr: string): number {
  const ms = parseUtcDateMs(dateStr);
  if (ms === null) return 1;
  const diffDays = Math.floor((ms - EPOCH_UTC_MS) / MS_PER_DAY);
  return Math.max(1, diffDays + 1);
}

export function getConditionById(id: ReefConditionId): ReefConditionSpec {
  switch (id) {
    case "calm-lagoon":
      return REEF_CONDITIONS["calm-lagoon"];
    case "twin-beacons":
      return REEF_CONDITIONS["twin-beacons"];
    case "timber-rafts":
      return REEF_CONDITIONS["timber-rafts"];
    case "deep-trench":
      return REEF_CONDITIONS["deep-trench"];
    case "trade-winds":
      return REEF_CONDITIONS["trade-winds"];
    case "sunken-galleon":
      return REEF_CONDITIONS["sunken-galleon"];
    case "king-tide":
      return REEF_CONDITIONS["king-tide"];
  }
}

export function getConditionForUtcDate(dateStr: string): ReefConditionSpec {
  const ms = parseUtcDateMs(dateStr);
  const dayOfWeek = ms === null ? 1 : new Date(ms).getUTCDay();
  const conditionId = WEEKLY_CONDITION_ORDER.at(dayOfWeek) ?? "calm-lagoon";
  return getConditionById(conditionId);
}

/**
 * Maps an islet's hop number (1–4) to its matching 1–4 palm-cay sprite tier.
 */
export function getStoneTier(jump: number): 1 | 2 | 3 | 4 {
  if (jump <= 1) return 1;
  if (jump === 2) return 2;
  if (jump === 3) return 3;
  return 4;
}
