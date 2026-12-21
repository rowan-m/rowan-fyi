import { describe, expect, test } from "vitest";
import { adjustDuration, DIRECTIONS, MAX_DURATION, MIN_DURATION } from "./_illusion";

describe("not-wheely illusion controls", () => {
  test("never locks at minimum duration 0.1 when slowing back down", () => {
    let dur = 0.7;
    for (let i = 0; i < 20; i++) {
      dur = adjustDuration(dur, 0.75);
    }
    expect(dur).toBe(MIN_DURATION);

    const slower = adjustDuration(dur, 1.25);
    expect(slower).toBeGreaterThan(MIN_DURATION);
  });

  test("clamps duration to MAX_DURATION", () => {
    expect(adjustDuration(9.5, 1.25)).toBe(MAX_DURATION);
  });

  test("defines all six direction presets", () => {
    expect(Object.keys(DIRECTIONS)).toEqual(["rl", "lr", "du", "ud", "oi", "io"]);
  });
});
