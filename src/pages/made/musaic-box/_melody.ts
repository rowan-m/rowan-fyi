export interface MelodyNote {
  note: string;
  duration: number;
}

export const NOTE_PATTERN = /^[A-G][#b]?[2-9]$/;
export const MAX_NOTES = 64;
export const MIN_DURATION = 0.05;
export const MAX_DURATION = 8;

/**
 * Validates an untrusted note list (from URL params or LLM output).
 * Returns a sanitized array of 1–64 notes with pitches in octaves 2–9
 * and finite durations in [0.05, 8] seconds, or null if invalid.
 */
export function validateNotes(raw: unknown): MelodyNote[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_NOTES) {
    return null;
  }

  const valid: MelodyNote[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      return null;
    }
    const candidate = item as { note?: unknown; duration?: unknown };
    if (typeof candidate.note !== "string" || !NOTE_PATTERN.test(candidate.note)) {
      return null;
    }
    if (
      typeof candidate.duration !== "number" ||
      !Number.isFinite(candidate.duration) ||
      candidate.duration < MIN_DURATION ||
      candidate.duration > MAX_DURATION
    ) {
      return null;
    }
    valid.push({ note: candidate.note, duration: candidate.duration });
  }

  return valid;
}

/**
 * Safely parses and validates a JSON-encoded `?notes=` query parameter.
 */
export function parseNotesParam(rawParam: string | null): MelodyNote[] | null {
  if (!rawParam) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(rawParam);
    return validateNotes(parsed);
  } catch {
    return null;
  }
}

export interface ScheduledNote {
  time: number;
  note: string;
  duration: number;
}

/**
 * Computes sequential start times and loop end duration for a validated melody.
 */
export function buildSchedule(notes: readonly MelodyNote[]): { events: ScheduledNote[]; loopEnd: number } {
  let currentTime = 0;
  const events: ScheduledNote[] = notes.map((item) => {
    const ev = { time: currentTime, note: item.note, duration: item.duration };
    currentTime += item.duration;
    return ev;
  });
  return { events, loopEnd: currentTime + 1 };
}
