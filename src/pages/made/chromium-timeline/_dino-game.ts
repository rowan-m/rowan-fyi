/**
 * Hidden Chrome Dino Bar-Chart Jumper Mini-Game!
 * Triggered unobtrusively by clicking the Dino sprite or pressing ArrowUp / W.
 * The player leaps the Chrome Dino over every real 2026 Chromium release bar (M144..M159),
 * feeling the actual release-height rhythm and the 2x speed-up when hitting M153's 2-week cadence!
 */

import { dayToWorldX, type MilestoneStation } from "./_transit-layout";

export interface DinoObstacle {
  mstone: number;
  x: number;
  halfWidth: number;
  height: number;
  shippedCount: number;
}

export interface DinoGameSnapshot {
  active: boolean;
  gameOver: boolean;
  dinoX: number;
  dinoY: number;
  ducking: boolean;
  score: number;
  highScore: number;
  lap: number;
  clearedMstone: number | null;
  hitStation: DinoObstacle | null;
}

const STORAGE_KEY = "chromium-transit-dino-hi";
const GRAVITY = 56;
const JUMP_VELOCITY = 29.5;
const FAST_FALL_GRAVITY = 135;
const BASE_SPEED_DAYS_PER_SEC = 21;

function readHighScore(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function saveHighScore(score: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Math.floor(score)));
  } catch {
    // Ignore storage unavailability
  }
}

export class DinoBarGame {
  active = false;
  gameOver = false;
  dinoY = 0;
  private vy = 0;
  ducking = false;
  score = 0;
  highScore = 0;
  lap = 1;
  hitStation: DinoObstacle | null = null;
  private clearedSet = new Set<number>();
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;

  constructor() {
    this.highScore = readHighScore();
  }

  start(currentDay: number, startDay: number): number {
    this.active = true;
    this.gameOver = false;
    this.dinoY = 0;
    this.vy = 0;
    this.ducking = false;
    this.score = 0;
    this.lap = 1;
    this.hitStation = null;
    this.clearedSet.clear();
    this.coyoteTimer = 0.1;
    this.jumpBufferTimer = 0;
    // Start cleanly from the beginning of the year if near the end, otherwise right before current day
    return currentDay > startDay + 300 ? startDay : Math.max(startDay, currentDay - 6);
  }

  exit(): void {
    this.active = false;
    this.gameOver = false;
    this.dinoY = 0;
    this.vy = 0;
    this.ducking = false;
    this.hitStation = null;
  }

  requestJump(): void {
    this.jumpBufferTimer = 0.14;
  }

  setDucking(duck: boolean): void {
    this.ducking = duck;
  }

  step(
    dt: number,
    playheadDay: number,
    startDay: number,
    endDay: number,
    stations: readonly MilestoneStation[],
  ): { nextDay: number; didJump: boolean; clearedMstone: number | null; didBonk: boolean } {
    if (!this.active || this.gameOver) {
      return { nextDay: playheadDay, didJump: false, clearedMstone: null, didBonk: false };
    }

    const speedDays = BASE_SPEED_DAYS_PER_SEC * (1 + (this.lap - 1) * 0.16);
    let nextDay = playheadDay + dt * speedDays;
    if (nextDay >= endDay) {
      nextDay = startDay;
      this.lap += 1;
      this.clearedSet.clear();
    }

    if (this.dinoY <= 0.01) {
      this.coyoteTimer = 0.1;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    let didJump = false;
    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
      if (this.coyoteTimer > 0) {
        this.vy = JUMP_VELOCITY;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        this.ducking = false;
        didJump = true;
      }
    }

    const g = this.ducking && this.dinoY > 0 ? FAST_FALL_GRAVITY : GRAVITY;
    this.dinoY += this.vy * dt;
    this.vy -= g * dt;
    if (this.dinoY <= 0) {
      this.dinoY = 0;
      this.vy = 0;
    }

    // Distance score ticks cleanly as you run
    this.score += dt * 18;
    const dinoX = dayToWorldX(nextDay, startDay, endDay);
    let clearedMstone: number | null = null;
    let didBonk = false;

    for (const st of stations) {
      if (st.shippedFeatures.length === 0) continue;
      // Forgiving SNES arcade hitbox (slightly narrower & shorter than visual column so near-misses feel awesome!)
      const hitHalfW = Math.max(1.1, st.pileWidth * 0.36);
      const hitH = Math.max(1.4, st.pileHeight * 0.84);

      if (Math.abs(dinoX - st.x) < hitHalfW + 1.0 && this.dinoY < hitH) {
        this.gameOver = true;
        didBonk = true;
        this.hitStation = {
          mstone: st.milestone.mstone,
          x: st.x,
          halfWidth: hitHalfW,
          height: st.pileHeight,
          shippedCount: st.shippedFeatures.length,
        };
        break;
      }

      if (dinoX > st.x + hitHalfW + 1.4 && !this.clearedSet.has(st.milestone.mstone)) {
        this.clearedSet.add(st.milestone.mstone);
        this.score += 100;
        clearedMstone = st.milestone.mstone;
      }
    }

    const rounded = Math.floor(this.score);
    if (rounded > this.highScore) {
      this.highScore = rounded;
      saveHighScore(rounded);
    }

    return { nextDay, didJump, clearedMstone, didBonk };
  }

  snapshot(playheadDay: number, startDay: number, endDay: number, clearedMstone: number | null): DinoGameSnapshot {
    return {
      active: this.active,
      gameOver: this.gameOver,
      dinoX: dayToWorldX(playheadDay, startDay, endDay),
      dinoY: this.dinoY,
      ducking: this.ducking,
      score: Math.floor(this.score),
      highScore: this.highScore,
      lap: this.lap,
      clearedMstone,
      hitStation: this.hitStation,
    };
  }
}
