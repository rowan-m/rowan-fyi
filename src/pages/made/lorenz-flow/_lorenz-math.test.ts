import { describe, expect, it } from "vitest";
import { advanceMergedTracers, createMergedTracerBuffers, initLorenzSegments, stepLorenz } from "./_lorenz-math";

describe("lorenz-flow math helpers", () => {
  it("computes deterministic Lorenz Euler steps and bounded RGB colors", () => {
    const step = stepLorenz(1, 2, 3, 0.005);
    // dx = 10*(2-1) = 10 -> x = 1.05
    // dy = 1*(28-3) - 2 = 23 -> y = 2.115
    // dz = 1*2 - (8/3)*3 = -6 -> z = 2.97
    expect(step.x).toBeCloseTo(1.05);
    expect(step.y).toBeCloseTo(2.115);
    expect(step.z).toBeCloseTo(2.97);
    expect(step.r).toBeGreaterThanOrEqual(0);
    expect(step.r).toBeLessThanOrEqual(0.5);
    expect(step.g).toBeGreaterThanOrEqual(0);
    expect(step.b).toBeGreaterThanOrEqual(0);
  });

  it("allocates exact merged buffer lengths and shifts trails in-place without NaNs", () => {
    const rng = () => 0.6; // x=y=z=2
    const { positions, colors, verticesPerTracer } = createMergedTracerBuffers(3, 10, rng);
    expect(verticesPerTracer).toBe(20);
    expect(positions).toHaveLength(3 * 20 * 3);
    expect(colors).toHaveLength(3 * 20 * 3);

    advanceMergedTracers(positions, colors, 3, verticesPerTracer, 0.005);
    // Vertex 0 updated, vertex 1 holds previous vertex 0
    expect(positions[3]).toBeCloseTo(2);
    expect(positions[4]).toBeCloseTo(2);
    expect(positions[5]).toBeCloseTo(2);
    expect(positions[0]).toBeCloseTo(2); // dx = 10*(2-2)=0
    expect(positions[1]).not.toBeCloseTo(2); // dy != 0
    expect(Number.isFinite(colors[0])).toBe(true);
  });

  it("initializes equal-length WebGPU segment points and colors", () => {
    const { points, colors } = initLorenzSegments(5, 10, () => 0.25);
    expect(points).toHaveLength(5 * 10 * 2 * 3);
    expect(colors).toHaveLength(points.length);
  });
});
