import { describe, expect, test } from "vitest";
import {
  computeDragResolution,
  computeWheelZoom,
  createDefaultConfig,
  exponent10ToZoom,
  formatScreenshotFilename,
  MAX_ITERATIONS,
  MIN_ITERATIONS,
  MIN_ZOOM_VALUE,
  parseFractiousParams,
  zoomToExponent10,
} from "./_config";

describe("fractious configuration and math", () => {
  test("sanitizes NaN and out-of-range URL parameters safely", () => {
    const defaults = createDefaultConfig();
    const parsed = parseFractiousParams("?x=abc&y=NaN&i=99999999&z=-5&h=1.25&s=2.5", defaults);

    expect(parsed.center.x).toBe(defaults.center.x);
    expect(parsed.center.y).toBe(defaults.center.y);
    expect(parsed.iterations).toBe(MAX_ITERATIONS);
    expect(parsed.zoom).toBe(defaults.zoom);
    expect(parsed.hue).toBeCloseTo(0.25, 5);
    expect(parsed.huestep).toBe(2.5);

    const lowIter = parseFractiousParams("?i=0", defaults);
    expect(lowIter.iterations).toBe(MIN_ITERATIONS);
  });

  test("round-trips base-10 zoom display and internal zoom consistently", () => {
    const zoom = 0.0025;
    const exp10 = zoomToExponent10(zoom);
    expect(exp10).toBeCloseTo(Math.log10(0.0025), 6);
    expect(exponent10ToZoom(exp10)).toBeCloseTo(zoom, 8);
  });

  test("never upsamples below resolution 1 during drag", () => {
    expect(computeDragResolution(300, 300, 32, 8_000_000)).toBe(1);
    expect(computeDragResolution(2000, 2000, 500, 8_000_000)).toBeGreaterThan(1);
  });

  test("computes positive exponential wheel zoom even for large negative deltaY", () => {
    const next = computeWheelZoom(1, -5000, 500);
    expect(next).toBeGreaterThanOrEqual(MIN_ZOOM_VALUE);
    expect(next).toBeLessThan(1);
  });

  test("formats ISO screenshot filename with exact calendar date", () => {
    const filename = formatScreenshotFilename(new Date(Date.UTC(2026, 3, 16, 13, 12, 3)));
    expect(filename).toBe("fractious-2026-04-16T13-12-03-000Z.png");
  });
});
