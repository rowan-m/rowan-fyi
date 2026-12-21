import { describe, expect, it } from "vitest";
import {
  FrictionMap,
  applyDeviceMotionGravity,
  createSnowFlake,
  stepSnowFlakes,
  type GravityVector,
  type WindState,
} from "./_snow-physics";

describe("snow-blower physics", () => {
  it("ignores null or non-finite devicemotion readings instead of producing NaN gravity", () => {
    const gravity: GravityVector = { x: 0, y: 9.8, xdir: -1 };
    applyDeviceMotionGravity(gravity, { x: null, y: null, z: null }, "portrait-primary");
    expect(gravity.x).toBe(0);
    expect(gravity.y).toBeCloseTo(9.8);

    applyDeviceMotionGravity(gravity, undefined, "landscape-primary");
    expect(gravity.x).toBe(0);
    expect(gravity.y).toBeCloseTo(9.8);

    applyDeviceMotionGravity(gravity, { x: 2, y: 8, z: 10 }, "portrait-primary");
    expect(gravity.x).toBe(-2);
    expect(gravity.y).toBeCloseTo(9);
  });

  it("decays FrictionMap cells all the way back to 0", () => {
    const map = new FrictionMap(500, 500);
    expect(map.get(100, 100)).toBe(0);

    map.increase(100, 100);
    expect(map.get(100, 100)).toBeGreaterThan(0);

    map.reduce(100, 100);
    expect(map.get(100, 100)).toBe(0);
  });

  it("culls multiple melted flakes cleanly without skipping and updates rotation/alpha", () => {
    const map = new FrictionMap(800, 600);
    const gravity: GravityVector = { x: 0, y: 9.8, xdir: 1 };
    const wind: WindState = { angle: 0, v: 0.5, vmax: 1, x: 0.25, y: 0.5 };

    const expired1 = createSnowFlake(100, 100, () => 0.5);
    expired1.age = expired1.inceptDate;
    const expired2 = createSnowFlake(200, 100, () => 0.5);
    expired2.age = expired2.inceptDate;
    const alive = createSnowFlake(300, 200, () => 0.5);
    alive.dx = 4;
    const initialRot = alive.rotation;

    const flakes = [expired1, expired2, alive];
    stepSnowFlakes(flakes, 1, 800, 600, gravity, wind, map, () => 0.5);

    expect(flakes).toHaveLength(1);
    expect(flakes[0]).toBe(alive);
    expect(alive.rotation).not.toBe(initialRot);
    expect(alive.alpha).toBeGreaterThan(0);
    expect(alive.alpha).toBeLessThanOrEqual(1);
  });
});
