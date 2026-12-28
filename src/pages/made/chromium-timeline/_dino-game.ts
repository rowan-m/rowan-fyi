/**
 * Arcade-tuned Chrome Dino 2026 Release Stack Jumper!
 *  - Runs directly on the Shipped stack lane (zero phantom-air collisions!)
 *  - Tight 0.55s full-arc physics + variable jump height (`releaseJump()`) so 14-day M153–M159 hurdles play rhythmically!
 *  - Safe 1.2s launch runway before M144's first skyscraper
 *  - +20% M153 "2-Week Cadence Turbo" speed-up mid-lap!
 *  - Viral feature-named Game Over obstacles ("Bonked by JPEG XL in Chrome M155!")
 */

import { pickMilestoneHeadlineFeature } from "./_stories";
import { dayToU, dinoTrackPoint, type MilestoneStation } from "./_transit-layout";
import type { Feature } from "./_types";

export interface DinoObstacle {
  mstone: number;
  x: number;
  halfWidth: number;
  height: number;
  shippedCount: number;
  headlineFeature: Feature | null;
}

export interface DinoGameSnapshot {
  active: boolean;
  gameOver: boolean;
  dinoX: number;
  dinoY: number;
  squashX: number;
  squashY: number;
  ducking: boolean;
  turboActive: boolean;
  score: number;
  highScore: number;
  lap: number;
  clearedMstone: number | null;
  hitStation: DinoObstacle | null;
}

const STORAGE_KEY = "chromium-transit-dino-hi";
// Constant true world-space ground speed along the Shipped lane (eliminates curve speed distortion!).
// peakY = 51^2 / (2*158) = 8.23u, hang = 0.646s -> steady ~8.7u horizontal arc on straights AND inside curves!
const GRAVITY = 158;
const JUMP_VELOCITY = 51.0;
const FAST_FALL_GRAVITY = 310;
const WORLD_SPEED_UNITS_PER_SEC = 13.5;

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

function findExpressStartDay(stations: readonly MilestoneStation[]): number {
  for (let i = 1; i < stations.length; i++) {
    const m = stations[i].milestone;
    if (m.cadenceDays <= 16 || m.mstone >= 153) return m.stableDay;
  }
  return 1e9;
}

export class DinoBarGame {
  active = false;
  gameOver = false;
  dinoY = 0;
  squashX = 1;
  squashY = 1;
  private vy = 0;
  private wasAirborne = false;
  ducking = false;
  turboActive = false;
  private announcedTurboThisLap = false;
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

  start(currentDay: number, startDay: number, stations?: readonly MilestoneStation[]): number {
    this.active = true;
    this.gameOver = false;
    this.dinoY = 0;
    this.vy = 0;
    this.wasAirborne = false;
    this.squashX = 1;
    this.squashY = 1;
    this.ducking = false;
    this.turboActive = false;
    this.announcedTurboThisLap = false;
    this.score = 0;
    this.lap = 1;
    this.hitStation = null;
    this.clearedSet.clear();
    this.coyoteTimer = 0.1;
    this.jumpBufferTimer = 0;

    if (stations && stations.length > 0) {
      const firstHurdle = stations.find((st) => st.shippedFeatures.length > 0);
      if (firstHurdle) {
        // Give a crisp ~1.25s launch runway before M144's first tower!
        return Math.min(startDay - 10, firstHurdle.milestone.stableDay - 26);
      }
    }
    return currentDay > startDay + 300 ? startDay - 10 : Math.max(startDay - 10, currentDay - 6);
  }

  exit(): void {
    this.active = false;
    this.gameOver = false;
    this.dinoY = 0;
    this.vy = 0;
    this.wasAirborne = false;
    this.squashX = 1;
    this.squashY = 1;
    this.ducking = false;
    this.turboActive = false;
    this.hitStation = null;
  }

  requestJump(): void {
    this.jumpBufferTimer = 0.14;
  }

  /** Variable jump height: releasing jump early cuts upward velocity for tight 14-day M153–M159 short hops! */
  releaseJump(): void {
    if (this.vy > 12) {
      this.vy *= 0.45;
    }
  }

  setDucking(duck: boolean): void {
    this.ducking = duck;
  }

  private updateVerticalPhysics(dt: number): boolean {
    if (this.dinoY <= 0.01) {
      this.coyoteTimer = 0.11;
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
        this.squashX = 0.84;
        this.squashY = 1.22;
        didJump = true;
      }
    }

    const g = this.ducking && this.dinoY > 0 ? FAST_FALL_GRAVITY : GRAVITY;
    this.dinoY += this.vy * dt;
    this.vy -= g * dt;
    if (this.dinoY <= 0) {
      this.dinoY = 0;
      this.vy = 0;
      if (this.wasAirborne) {
        this.squashX = 1.2;
        this.squashY = 0.82;
      }
      this.wasAirborne = false;
    } else {
      this.wasAirborne = true;
    }

    const decay = 1 - Math.exp(-14 * dt);
    this.squashX += (1 - this.squashX) * decay;
    this.squashY += (1 - this.squashY) * decay;
    return didJump;
  }

  step(
    dt: number,
    playheadDay: number,
    startDay: number,
    endDay: number,
    stations: readonly MilestoneStation[],
  ): { nextDay: number; didJump: boolean; clearedMstone: number | null; didBonk: boolean; justHitTurbo: boolean } {
    if (!this.active || this.gameOver) {
      return { nextDay: playheadDay, didJump: false, clearedMstone: null, didBonk: false, justHitTurbo: false };
    }

    const expressDay = findExpressStartDay(stations);
    const inTurbo = playheadDay >= expressDay;
    let justHitTurbo = false;
    if (inTurbo && !this.announcedTurboThisLap) {
      this.announcedTurboThisLap = true;
      justHitTurbo = true;
    }
    this.turboActive = inTurbo;

    // Arc-length parameterized constant world speed along the Shipped lane (no slowing/speeding on curves or M153!).
    const curU = dayToU(playheadDay, startDay, endDay);
    const epsU = 0.002;
    const p0 = dinoTrackPoint(curU, true);
    const p1 = dinoTrackPoint(curU + epsU, true);
    const dsPerU = Math.max(40, Math.hypot(p1.x - p0.x, p1.z - p0.z) / epsU);
    const duPerDay = 2 / Math.max(1, endDay - startDay);
    const dsPerDay = Math.max(0.1, dsPerU * duPerDay);
    let nextDay = playheadDay + (WORLD_SPEED_UNITS_PER_SEC * dt) / dsPerDay;
    if (nextDay >= endDay + 6) {
      nextDay = startDay - 12;
      this.lap += 1;
      this.clearedSet.clear();
      this.turboActive = false;
      this.announcedTurboThisLap = false;
    }

    const didJump = this.updateVerticalPhysics(dt);
    this.score += dt * (inTurbo ? 24 : 18);
    // Runs directly on STAGE_Z.shipped so Dino physically leaps over every brick tower!
    const dinoPt = dinoTrackPoint(dayToU(nextDay, startDay, endDay), true);
    let clearedMstone: number | null = null;
    let didBonk = false;

    for (const st of stations) {
      if (st.shippedFeatures.length === 0) continue;
      const dx = dinoPt.x - st.x;
      const dz = dinoPt.z - st.z;
      const along = dx * st.tx + dz * st.tz;
      const hitHalfW = Math.max(0.85, st.pileWidth * 0.28);
      const hitH = Math.min(4.0, Math.max(1.0, st.pileHeight * 0.72));

      if (Math.abs(along) < hitHalfW + 0.75 && this.dinoY < hitH) {
        this.gameOver = true;
        didBonk = true;
        this.hitStation = {
          mstone: st.milestone.mstone,
          x: st.x,
          halfWidth: hitHalfW,
          height: st.pileHeight,
          shippedCount: st.shippedFeatures.length,
          headlineFeature: pickMilestoneHeadlineFeature(st),
        };
        break;
      }

      if (along > hitHalfW + 1.3 && !this.clearedSet.has(st.milestone.mstone)) {
        this.clearedSet.add(st.milestone.mstone);
        this.score += inTurbo ? 150 : 100;
        clearedMstone = st.milestone.mstone;
      }
    }

    const rounded = Math.floor(this.score);
    if (rounded > this.highScore) {
      this.highScore = rounded;
      saveHighScore(rounded);
    }

    return { nextDay, didJump, clearedMstone, didBonk, justHitTurbo };
  }

  snapshot(playheadDay: number, startDay: number, endDay: number, clearedMstone: number | null): DinoGameSnapshot {
    const dinoPt = dinoTrackPoint(dayToU(playheadDay, startDay, endDay), true);
    return {
      active: this.active,
      gameOver: this.gameOver,
      dinoX: dinoPt.x,
      dinoY: this.dinoY,
      squashX: this.squashX,
      squashY: this.squashY,
      ducking: this.ducking,
      turboActive: this.turboActive,
      score: Math.floor(this.score),
      highScore: this.highScore,
      lap: this.lap,
      clearedMstone,
      hitStation: this.hitStation,
    };
  }
}
