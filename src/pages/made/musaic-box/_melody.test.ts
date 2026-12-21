import { describe, expect, test } from "vitest";
import { buildSchedule, MAX_NOTES, parseNotesParam, validateNotes } from "./_melody";

describe("musaic-box melody validation", () => {
  test("accepts valid melodies from octaves 2-9 with finite durations", () => {
    const notes = [
      { note: "F4", duration: 0.5 },
      { note: "D#4", duration: 1 },
      { note: "Fb2", duration: 0.25 },
    ];
    expect(validateNotes(notes)).toEqual(notes);
    expect(parseNotesParam(JSON.stringify(notes))).toEqual(notes);
  });

  test("rejects invalid pitches, out-of-range durations, non-arrays, and oversized arrays", () => {
    expect(validateNotes([])).toBeNull();
    expect(validateNotes("not-an-array")).toBeNull();
    expect(validateNotes([{ note: "D#1", duration: 1 }])).toBeNull();
    expect(validateNotes([{ note: "H4", duration: 1 }])).toBeNull();
    expect(validateNotes([{ note: "C4", duration: -1 }])).toBeNull();
    expect(validateNotes([{ note: "C4", duration: "0.5" }])).toBeNull();
    expect(validateNotes([{ note: "C4", duration: Number.NaN }])).toBeNull();
    expect(validateNotes([{ note: "C4", duration: 20 }])).toBeNull();

    const tooMany = Array.from({ length: MAX_NOTES + 1 }, () => ({ note: "C4", duration: 0.25 }));
    expect(validateNotes(tooMany)).toBeNull();

    expect(parseNotesParam("{bad json")).toBeNull();
    expect(parseNotesParam(null)).toBeNull();
  });

  test("builds cumulative note schedule with 1s loop tail", () => {
    const schedule = buildSchedule([
      { note: "C4", duration: 0.5 },
      { note: "E4", duration: 0.25 },
    ]);
    expect(schedule).toEqual({
      events: [
        { time: 0, note: "C4", duration: 0.5 },
        { time: 0.5, note: "E4", duration: 0.25 },
      ],
      loopEnd: 1.75,
    });
  });
});
