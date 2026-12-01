import { describe, expect, test } from "vitest";
import {
  COLORS,
  LOGO_HEIGHT_VMIN,
  LOGO_WIDTH_VMIN,
  computeBounceDurations,
  computeRandomDelay,
  pickInitialColorIndex,
  pickNextColorIndex,
  pickSpeedVmin,
} from "./_bounce";

describe("Bouncing DVD logo math", () => {
  describe("pickSpeedVmin", () => {
    test("maps [0, 1) onto [14, 20) vmin/s", () => {
      expect(pickSpeedVmin(() => 0)).toBe(14);
      expect(pickSpeedVmin(() => 0.5)).toBe(17);
      expect(pickSpeedVmin(() => 0.9999)).toBeCloseTo(19.9994, 6);
    });
  });

  describe("computeBounceDurations", () => {
    test("returns null for non-positive viewport or speed", () => {
      expect(computeBounceDurations(0, 800, 16)).toBeNull();
      expect(computeBounceDurations(800, 0, 16)).toBeNull();
      expect(computeBounceDurations(-100, 800, 16)).toBeNull();
      expect(computeBounceDurations(800, 600, 0)).toBeNull();
    });

    test("produces an exact 45-degree velocity ratio across aspect ratios", () => {
      const viewports: Array<[number, number]> = [
        [1600, 900],
        [560, 350],
        [400, 400],
        [390, 844],
      ];

      for (const [width, height] of viewports) {
        const result = computeBounceDurations(width, height, 16);
        expect(result).not.toBeNull();

        const vmin = Math.min(width, height) / 100;
        const travelX = width - LOGO_WIDTH_VMIN * vmin;
        const travelY = height - LOGO_HEIGHT_VMIN * vmin;
        const vx = travelX / result!.xDuration;
        const vy = travelY / result!.yDuration;

        expect(vx).toBeCloseTo(vy, 6);
      }
    });

    test("keeps duration invariant when scaling viewport uniformly", () => {
      const desktop = computeBounceDurations(1600, 1000, 16);
      const tile = computeBounceDurations(560, 350, 16);

      expect(desktop).not.toBeNull();
      expect(tile).not.toBeNull();
      expect(tile!.xDuration).toBeCloseTo(desktop!.xDuration, 6);
      expect(tile!.yDuration).toBeCloseTo(desktop!.yDuration, 6);
    });
  });

  describe("computeRandomDelay", () => {
    test("returns a negative delay within one full alternating cycle", () => {
      expect(computeRandomDelay(5, () => 0)).toBe(-0);
      expect(computeRandomDelay(5, () => 0.5)).toBe(-5);
      expect(computeRandomDelay(5, () => 0.99)).toBeCloseTo(-9.9, 6);
      expect(computeRandomDelay(0, () => 0.5)).toBe(0);
    });
  });

  describe("color selection", () => {
    test("reaches every color including the last entry (magenta)", () => {
      const count = COLORS.length;
      const reached = new Set<number>();

      for (let i = 0; i < count; i++) {
        reached.add(pickInitialColorIndex(count, () => i / count));
      }

      expect(reached.size).toBe(count);
      expect(COLORS.at(count - 1)).toBe("magenta");
      expect(reached.has(count - 1)).toBe(true);
    });

    test("never repeats the current color and reaches all remaining colors uniformly", () => {
      const count = COLORS.length;

      for (let current = 0; current < count; current++) {
        const seen = new Set<number>();
        for (let step = 0; step < count - 1; step++) {
          const next = pickNextColorIndex(current, count, () => step / (count - 1));
          expect(next).not.toBe(current);
          expect(next).toBeGreaterThanOrEqual(0);
          expect(next).toBeLessThan(count);
          seen.add(next);
        }
        expect(seen.size).toBe(count - 1);
      }
    });

    test("handles degenerate counts safely", () => {
      expect(pickInitialColorIndex(1)).toBe(0);
      expect(pickNextColorIndex(0, 1)).toBe(0);
      expect(pickNextColorIndex(-1, COLORS.length, () => 0)).toBe(0);
    });
  });
});
