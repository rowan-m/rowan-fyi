import { describe, expect, test } from "vitest";
import { buildShareText, formatElapsedMs, PauseableTimer } from "./_game";

describe("peg-solo game helpers", () => {
  test("formats elapsed milliseconds as MM:SS", () => {
    expect(formatElapsedMs(0)).toBe("00:00");
    expect(formatElapsedMs(65_400)).toBe("01:05");
    expect(formatElapsedMs(-500)).toBe("00:00");
  });

  test("PauseableTimer excludes idle pause time after resuming (undo after endgame)", () => {
    const timer = new PauseableTimer();
    timer.start(1000);
    expect(timer.getElapsedMs(11_000)).toBe(10_000);

    timer.pause(11_000);
    // 60 seconds pass while viewing endgame dialog
    expect(timer.getElapsedMs(71_000)).toBe(10_000);

    // Undo resumes timer without adding the 60 idle seconds
    timer.start(71_000);
    expect(timer.getElapsedMs(76_000)).toBe(15_000);

    timer.reset();
    expect(timer.getElapsedMs(80_000)).toBe(0);
  });

  test("includes trailing slash in share text URL", () => {
    const text = buildShareText("😻 Win! (01:12)", "🔹😻🔹", true);
    expect(text).toContain("https://rowan.fyi/made/peg-solo/");
    expect(text).toContain("Can you beat my time?");
  });
});
