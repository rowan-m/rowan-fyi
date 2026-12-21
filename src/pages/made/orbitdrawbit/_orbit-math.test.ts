import { describe, expect, it } from "vitest";
import { computeDashPattern } from "./_orbit-math";

describe("orbitdrawbit dash pattern math", () => {
  it("clamps negative dash gaps to 0 for small radii", () => {
    const [dash, gap] = computeDashPattern(50, 60, 15);
    expect(dash).toBe(15);
    expect(gap).toBe(0);
  });

  it("computes positive gaps for large radii", () => {
    const [dash, gap] = computeDashPattern(460, 60, 15);
    expect(dash).toBe(15);
    expect(gap).toBeCloseTo((2 * Math.PI * 460) / 60 - 15);
  });
});
