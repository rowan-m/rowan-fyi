import { describe, expect, test } from "vitest";
import { getNoteForCrankChange, NOTE_FREQUENCIES, TUNE_NOTES } from "./_tune";

describe("jake-in-the-box tune logic", () => {
  test("maps all tune notes to valid frequencies", () => {
    for (const note of Object.values(TUNE_NOTES)) {
      expect(NOTE_FREQUENCIES[note]).toBeGreaterThan(100);
    }
  });

  test("returns note only when crossing into a mapped integer step", () => {
    expect(getNoteForCrankChange(0.9, 1.0)).toBe("C4");
    expect(getNoteForCrankChange(1.1, 1.9)).toBeNull();
    expect(getNoteForCrankChange(6.8, 7.0)).toBeNull();
    expect(getNoteForCrankChange(34.9, 35.0)).toBe("A4");
    expect(getNoteForCrankChange(42.9, 43.1)).toBe("C4");
  });
});
