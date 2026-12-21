import { describe, expect, it } from "vitest";
import {
  TWO_PI,
  computeNextKnobState,
  normalizeAngle,
  parseFiniteAttr,
  parseScaleAttr,
  valueToKnobState,
} from "./_input-knob";

describe("input-knob math utilities", () => {
  it("normalizes unsigned angles into [0, 2π) and signed angles into [-π, π)", () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2);
    expect(normalizeAngle(TWO_PI + 0.5)).toBeCloseTo(0.5);
    expect(normalizeAngle(Number.NaN)).toBe(0);

    expect(normalizeAngle(Math.PI * 1.5, true)).toBeCloseTo(-Math.PI / 2);
    expect(normalizeAngle(-Math.PI * 1.5, true)).toBeCloseTo(Math.PI / 2);
  });

  it("parses finite attributes and guarantees positive scale defaults", () => {
    expect(parseFiniteAttr(null)).toBeNull();
    expect(parseFiniteAttr("")).toBeNull();
    expect(parseFiniteAttr("abc")).toBeNull();
    expect(parseFiniteAttr("2.5")).toBe(2.5);

    // Defaults to 1 (fixing step-08 division-by-zero bug when scale is omitted)
    expect(parseScaleAttr(null)).toBe(1);
    expect(parseScaleAttr("0")).toBe(1);
    expect(parseScaleAttr("-5")).toBe(1);
    expect(parseScaleAttr("10")).toBe(10);
    expect(parseScaleAttr(null, true)).toBeCloseTo(TWO_PI);
  });

  it("maps values to angles and multi-rotation counts accurately", () => {
    const state = valueToKnobState(50, 10);
    expect(state.angle).toBeCloseTo(0);
    expect(state.rotations).toBe(5);

    const quarter = valueToKnobState(2.5, 10);
    expect(quarter.angle).toBeCloseTo(Math.PI / 2);
    expect(quarter.rotations).toBe(0);

    const rad = valueToKnobState(2.5, TWO_PI);
    expect(rad.angle).toBeCloseTo(2.5);
  });

  it("handles multi-rotation boundary crossings and min/max clamping", () => {
    // Crossing 0 clockwise increments rotations from 5 -> 6
    const cw = computeNextKnobState({
      initialAngle: 5.5,
      initialTouchAngle: 0,
      currentTouchAngle: 1.0,
      previousAttemptedAngle: 5.8,
      attemptedRotations: 5,
      scale: 10,
      min: 0,
      max: 100,
      signed: false,
    });
    expect(cw.inBounds).toBe(true);
    expect(cw.rotations).toBe(6);
    expect(cw.value).toBeGreaterThan(60);

    // Dragging below min=0 is rejected
    const belowMin = computeNextKnobState({
      initialAngle: 0.2,
      initialTouchAngle: 0,
      currentTouchAngle: -0.5,
      previousAttemptedAngle: 0.2,
      attemptedRotations: 0,
      scale: 13,
      min: 0,
      max: 11,
      signed: false,
    });
    expect(belowMin.inBounds).toBe(false);
    expect(belowMin.rotations).toBe(-1);

    // Dragging above max=11 on scale=13 is rejected
    const aboveMax = computeNextKnobState({
      initialAngle: (TWO_PI / 13) * 10.5,
      initialTouchAngle: 0,
      currentTouchAngle: 0.5,
      previousAttemptedAngle: (TWO_PI / 13) * 10.5,
      attemptedRotations: 0,
      scale: 13,
      min: 0,
      max: 11,
      signed: false,
    });
    expect(aboveMax.inBounds).toBe(false);
  });
});
