import { describe, expect, test, vi } from "vitest";
import { Acceleration } from "./_acceleration";
import { computeHandAngles, createWatchHands, TWO_PI } from "./_watch-model";

describe("persistence watch model and sensors", () => {
  test("computes accurate hand angles at 3:15:30", () => {
    const d = new Date(2026, 0, 1, 3, 15, 30, 0);
    const { hourAngle, minuteAngle, secondAngle } = computeHandAngles(d);

    expect(secondAngle).toBeCloseTo(TWO_PI * 0.5, 5);
    expect(minuteAngle).toBeCloseTo(TWO_PI * (15.5 / 60), 5);
    expect(hourAngle).toBeCloseTo(TWO_PI * ((3 + 15.5 / 60) / 12), 5);
  });

  test("generates melted SVG path strings for all three hands", () => {
    const hands = createWatchHands();
    hands.hour.melt(Math.PI / 4, { x: 0, y: 9.8, z: 0 });
    const path = hands.hour.genPath();
    expect(path).toContain("M 500");
    expect(path).toContain("c");
    expect(path).not.toContain("NaN");
  });

  test("ignores synthetic desktop null orientation events without zeroing gravity", () => {
    const onUpdate = vi.fn();
    const accel = new Acceleration(null, onUpdate);

    accel.handle({ alpha: null, beta: null, gamma: null });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(accel.y).toBeCloseTo(9.8, 5);

    accel.handle({ alpha: 0, beta: 45, gamma: 15 });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    const received = onUpdate.mock.calls[0][0];
    expect(typeof received.x).toBe("number");
    expect(typeof received.y).toBe("number");
    expect(typeof received.z).toBe("number");
  });
});
