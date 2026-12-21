export type WatchTheme = "day" | "night";

export interface AccelVector {
  x: number;
  y: number;
  z: number;
}

export interface WatchHandConfig {
  handL: number;
  faceR: number;
  pointXR: number;
  pointYR: number;
  pivotOR: number;
  pivotIR: number;
  armW: number;
}

interface ControlPoint {
  x: number;
  y: number;
  orig: number;
}

export const TWO_PI = Math.PI * 2;

export class WatchHand {
  readonly handL: number;
  readonly faceR: number;
  readonly pointXR: number;
  readonly pointYR: number;
  readonly pivotOR: number;
  readonly pivotIR: number;
  readonly armW: number;
  readonly armL: number;
  readonly offset: number;
  readonly points: Record<"l1" | "l2" | "r3" | "r4", ControlPoint>;
  readonly path: readonly [string, string, string];

  constructor(config: WatchHandConfig) {
    this.handL = config.handL;
    this.faceR = config.faceR;
    this.pointXR = config.pointXR;
    this.pointYR = config.pointYR;
    this.pivotOR = config.pivotOR;
    this.pivotIR = config.pivotIR;
    this.armW = config.armW;

    this.armL = this.handL - this.pointYR * 2 - this.pivotOR * 0.9;

    this.points = {
      l1: { x: 0, y: this.armL * 0.5, orig: this.armL * 0.5 },
      l2: { x: 0, y: this.armL * 0.5, orig: this.armL * 0.5 },
      r3: { x: 0, y: -this.armL * 0.5, orig: -this.armL * 0.5 },
      r4: { x: 0, y: -this.armL * 0.5, orig: -this.armL * 0.5 },
    };

    this.offset = this.faceR - this.handL;

    this.path = [
      `M ${this.faceR} ${this.faceR - this.handL}` +
        `a${this.pointXR} ${this.pointYR} 1 0 1 ${-this.pointXR} ${this.pointYR}` +
        `a${this.pointXR - this.armW / 2} ${this.pointYR} 1 0 1 ${this.pointXR - this.armW / 2} ${this.pointYR}`,
      `a${this.pivotOR} ${this.pivotOR} 0 1 0 ${this.armW} 0`,
      `a${this.pointXR - this.armW / 2} ${this.pointYR} 1 0 1 ${this.pointXR - this.armW / 2} ${-this.pointYR}` +
        `a${this.pointXR} ${this.pointYR} 1 0 1 ${-this.pointXR} ${-this.pointYR}` +
        `z` +
        `M${this.faceR} ${this.faceR + this.pivotIR}` +
        `a${this.pivotIR} ${this.pivotIR} 0 1 1 0 ${-this.pivotIR * 2}` +
        `a${this.pivotIR} ${this.pivotIR} 0 1 1 0 ${this.pivotIR * 2}` +
        `z`,
    ];
  }

  melt(angle: number, accel: AccelVector): void {
    const aX = accel.x * Math.cos(-angle) - accel.y * Math.sin(-angle);
    const aY = accel.y * Math.cos(-angle) + accel.x * Math.sin(-angle);
    const radG = Math.atan2(aX, aY);
    const sradG = Math.sin(radG);
    const cradG = Math.cos(radG);

    for (const pt of Object.values(this.points)) {
      const xFactor = (pt.orig > 0 && aX < 0) || (pt.orig < 0 && aX > 0) ? 1.15 : 1;
      pt.x = sradG * this.armL * xFactor;
      pt.y = pt.orig + cradG * this.armL * 0.4;
    }
  }

  genPath(): string {
    return (
      `${this.path[0]}` +
      `c${this.points.l1.x} ${this.points.l1.y} ${this.points.l2.x} ${this.points.l2.y} 0 ${this.armL}` +
      `${this.path[1]}` +
      `c${this.points.r3.x} ${this.points.r3.y} ${this.points.r4.x} ${this.points.r4.y} 0 ${-this.armL}` +
      `${this.path[2]}`
    );
  }
}

export interface WatchHands {
  second: WatchHand;
  minute: WatchHand;
  hour: WatchHand;
}

export function createWatchHands(): WatchHands {
  return {
    second: new WatchHand({
      handL: 390,
      faceR: 500,
      pointXR: 10,
      pointYR: 10,
      pivotOR: 30,
      pivotIR: 10,
      armW: 5,
    }),
    minute: new WatchHand({
      handL: 410,
      faceR: 500,
      pointXR: 35,
      pointYR: 55,
      pivotOR: 35,
      pivotIR: 10,
      armW: 33,
    }),
    hour: new WatchHand({
      handL: 310,
      faceR: 500,
      pointXR: 35,
      pointYR: 55,
      pivotOR: 35,
      pivotIR: 10,
      armW: 33,
    }),
  };
}

export function computeHandAngles(time: Date): { hourAngle: number; minuteAngle: number; secondAngle: number } {
  const hour = time.getHours() % 12;
  const minute = time.getMinutes();
  const second = time.getSeconds();
  const millis = time.getMilliseconds();

  const secondAngle = (TWO_PI / 60) * second + (TWO_PI / 60 / 1000) * millis;
  const minuteAngle = (TWO_PI / 60) * minute + (TWO_PI / 60 / 60) * second + (TWO_PI / 60 / 60 / 1000) * millis;
  const hourAngle =
    (TWO_PI / 12) * hour +
    (TWO_PI / 12 / 60) * minute +
    (TWO_PI / 12 / 60 / 60) * second +
    (TWO_PI / 12 / 60 / 60 / 1000) * millis;

  return { hourAngle, minuteAngle, secondAngle };
}

export interface WatchRenderer {
  render(watch: Watch, hourAngle: number, minuteAngle: number, secondAngle: number): void;
}

export class Watch {
  readonly hands: WatchHands;
  private readonly renderer: WatchRenderer;
  accel: AccelVector = { x: 0, y: 9.8, z: 0 };
  private rafId: number | null = null;
  private intervalId: number | null = null;
  private hidden = false;
  private reducedMotion = false;

  constructor(hands: WatchHands, renderer: WatchRenderer) {
    this.hands = hands;
    this.renderer = renderer;
  }

  setAccel(accel: AccelVector): void {
    this.accel = accel;
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) {
      this.stop();
    } else {
      this.start();
    }
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (!this.hidden) {
      this.stop();
      this.start();
    }
  }

  renderNow(now = new Date()): void {
    const { hourAngle, minuteAngle, secondAngle } = computeHandAngles(now);
    this.hands.second.melt(secondAngle, this.accel);
    this.hands.minute.melt(minuteAngle, this.accel);
    this.hands.hour.melt(hourAngle, this.accel);
    this.renderer.render(this, hourAngle, minuteAngle, secondAngle);
  }

  start(): void {
    if (this.hidden) return;
    this.renderNow();
    if (this.reducedMotion) {
      if (this.intervalId === null) {
        this.intervalId = self.setInterval(() => this.renderNow(), 1000);
      }
      return;
    }
    if (this.rafId === null) {
      const tick = (): void => {
        if (this.hidden || this.reducedMotion) {
          this.rafId = null;
          return;
        }
        this.renderNow();
        this.rafId = self.requestAnimationFrame(tick);
      };
      this.rafId = self.requestAnimationFrame(tick);
    }
  }

  stop(): void {
    if (this.rafId !== null) {
      self.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.intervalId !== null) {
      self.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}
