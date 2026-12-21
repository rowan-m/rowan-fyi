import { describe, expect, it } from "vitest";
import { computeWatchHands, parseTimeValue } from "./_watch-math";

describe("gradient-watch time math", () => {
  it("advances hour hand smoothly by minute / 60", () => {
    const hands = computeWatchHands(1, 30);
    expect(hands.hourPosition).toBeCloseTo(1.5);
    expect(hands.minutePosition).toBe(30);

    const late = computeWatchHands(13, 55);
    expect(late.hourPosition).toBeCloseTo(1 + 55 / 60);
    expect(late.minutePosition).toBe(55);
  });

  it("parses HH:MM strings and rejects empty or invalid input", () => {
    expect(parseTimeValue("09:45")).toEqual({ hour: 9, minute: 45 });
    expect(parseTimeValue("")).toBeNull();
    expect(parseTimeValue("invalid")).toBeNull();
  });
});
