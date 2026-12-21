import { describe, expect, it } from "vitest";
import {
  computeSafeScale,
  formatDownloadTimestamp,
  parseFiniteNumber,
  parseScalarUrlParams,
  stepDeJong,
  stepSymmetric,
} from "./_attractor-engine";

describe("attractor-engine utilities", () => {
  it("formats UTC ISO timestamps cleanly instead of getDay() day-of-week", () => {
    const ts = formatDownloadTimestamp(new Date("2025-09-16T08:05:09.123Z"));
    expect(ts).toBe("20250916080509");
  });

  it("guards invalid/NaN URL parameters with defaults", () => {
    const defaults = { a: -0.88, b: 1.13, c: -1.56, d: 1.3, hueOffset: 0, xOff: 0, yOff: 0, zoom: 0 };
    expect(parseFiniteNumber("abc", 1.5)).toBe(1.5);
    expect(parseFiniteNumber("", 1.5)).toBe(1.5);
    expect(parseFiniteNumber("2.25", 1.5)).toBe(2.25);

    const parsed = parseScalarUrlParams("?a=notanumber&b=2.5&z=Infinity&x=-50", defaults);
    expect(parsed.a).toBeCloseTo(-0.88);
    expect(parsed.b).toBeCloseTo(2.5);
    expect(parsed.zoom).toBe(0);
    expect(parsed.xOff).toBe(-50);
  });

  it("never divides by zero when zoom equals or exceeds maxRadius", () => {
    const s1 = computeSafeScale(800, 600, 3, 3, 2.1);
    const s2 = computeSafeScale(800, 600, 3, 10, 2.1);
    expect(Number.isFinite(s1)).toBe(true);
    expect(s1).toBeGreaterThan(0);
    expect(Number.isFinite(s2)).toBe(true);
    expect(s2).toBeGreaterThan(0);
  });

  it("computes direct de Jong and symmetric steps without trig round-trip", () => {
    const dj = stepDeJong(0, 0, -0.88, 1.13, -1.56, 1.3);
    expect(dj.x).toBeCloseTo(1.56);
    expect(dj.y).toBeCloseTo(1.3);
    expect(dj.dist).toBeCloseTo(Math.hypot(1.56, 1.3));

    const sym = stepSymmetric(0, 0, 1.15, 1.77, -1.6, -0.31);
    expect(sym.x).toBeCloseTo(-1.91);
    expect(sym.y).toBeCloseTo(-1.91);
    expect(sym.dist).toBeCloseTo(Math.hypot(1.91, 1.91));
  });
});
