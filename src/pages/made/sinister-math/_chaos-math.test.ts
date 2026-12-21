import { describe, expect, it } from "vitest";
import { stepChaosGame, toggleChaosPoint, type Point2D } from "./_chaos-math";

describe("sinister-math chaos game helpers", () => {
  it("adds, removes the last point cleanly, and allows re-adding without crashing", () => {
    const pts: Point2D[] = [];
    expect(toggleChaosPoint(pts, 100, 100)).toEqual({ removed: false });
    expect(pts).toHaveLength(1);

    // Clicking within sensitivity removes the only point
    expect(toggleChaosPoint(pts, 104, 98)).toEqual({ removed: true });
    expect(pts).toHaveLength(0);

    // Adding a new point afterwards succeeds cleanly
    expect(toggleChaosPoint(pts, 200, 200)).toEqual({ removed: false });
    expect(pts).toEqual([{ x: 200, y: 200 }]);
  });

  it("advances toward target by dx / (n - 1) without redundant trig", () => {
    const triangle: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 100 },
    ];
    // rng=0.4 -> index 1 -> target (100, 0); divisor = 2 -> midpoint (50, 0)
    const step = stepChaosGame(triangle, { x: 0, y: 0 }, () => 0.4);
    expect(step.prev).toEqual({ x: 0, y: 0 });
    expect(step.next.x).toBeCloseTo(50);
    expect(step.next.y).toBeCloseTo(0);
  });
});
