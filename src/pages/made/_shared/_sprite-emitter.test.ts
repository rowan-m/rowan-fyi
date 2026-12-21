import { describe, expect, it } from "vitest";
import { computeSpriteSize, createSpriteParticle, stepSpriteParticles, type SpriteParticle } from "./_sprite-emitter";

describe("sprite-emitter physics", () => {
  it("removes consecutive expired particles cleanly without skipping any", () => {
    const particles: SpriteParticle[] = [
      { x: 10, y: 10, dx: 0, dy: 0, life: 0.05, bounce: -0.8, lowRatio: 0.85, spriteKey: "a" },
      { x: 20, y: 20, dx: 0, dy: 0, life: 0.05, bounce: -0.8, lowRatio: 0.85, spriteKey: "a" },
      { x: 30, y: 30, dx: 0, dy: 0, life: 5.0, bounce: -0.8, lowRatio: 0.85, spriteKey: "a" },
    ];

    stepSpriteParticles(particles, 1, { width: 400, height: 400 }, 32);
    expect(particles).toHaveLength(1);
    expect(particles[0].x).toBe(30);
  });

  it("bounces off walls and invokes custom sprite selector", () => {
    const p = createSpriteParticle(0, 390, "grin", () => 0.5);
    p.dx = -50;
    p.dy = 200;
    const list = [p];

    stepSpriteParticles(list, 1, { width: 400, height: 400 }, 40, (item, bounds) => {
      if (item.y > bounds.height * item.lowRatio) return "scared";
      return item.dy > 0 ? "grincry" : "grin";
    });

    expect(p.x).toBe(0);
    expect(p.dx).toBeGreaterThan(0);
    expect(p.y).toBeLessThanOrEqual(360);
    expect(p.dy).toBeLessThan(0);
    expect(p.spriteKey).toBe("scared");
  });

  it("enforces a sensible minimum sprite size", () => {
    expect(computeSpriteSize(10, 10)).toBe(16);
    expect(computeSpriteSize(1000, 800)).toBeCloseTo(44);
  });
});
