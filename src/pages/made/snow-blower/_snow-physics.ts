export interface GravityVector {
  x: number;
  y: number;
  xdir: number;
}

export interface AccelReading {
  x?: number | null;
  y?: number | null;
  z?: number | null;
}

export function applyDeviceMotionGravity(
  gravity: GravityVector,
  accel: AccelReading | null | undefined,
  orientation: string | undefined,
): void {
  if (!accel || accel.x == null || accel.y == null || accel.z == null) {
    return;
  }
  const { x, y, z } = accel;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return;
  }

  switch (orientation) {
    case "portrait-primary":
      gravity.x = gravity.xdir * x;
      gravity.y = y + z * 0.1;
      break;
    case "landscape-primary":
      gravity.y = -(gravity.xdir * x);
      gravity.x = y + z * 0.1;
      break;
    case "landscape-secondary":
      gravity.y = gravity.xdir * x;
      gravity.x = -(y + z * 0.1);
      break;
    case "portrait-secondary":
      gravity.x = gravity.xdir * x;
      gravity.y = -(y + z * 0.1);
      break;
  }
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

export class FrictionMap {
  private readonly precision = 25;
  private readonly max = 20;
  private cellX = 1;
  private cellY = 1;
  private grid: Float32Array;

  constructor(width: number, height: number) {
    this.grid = new Float32Array(this.precision * this.precision);
    this.resize(width, height);
  }

  resize(width: number, height: number): void {
    this.cellX = Math.max(1, Math.ceil(width / this.precision));
    this.cellY = Math.max(1, Math.ceil(height / this.precision));
    this.grid = new Float32Array(this.precision * this.precision);
  }

  private indexOf(fx: number, fy: number): number {
    if (fx < 0 || fy < 0 || fx >= this.precision || fy >= this.precision) {
      return -1;
    }
    return fx * this.precision + fy;
  }

  reduce(x: number, y: number): void {
    const fx = Math.floor(x / this.cellX);
    const fy = Math.floor(y / this.cellY);
    const center = this.indexOf(fx, fy);
    if (center !== -1 && this.grid[center] > 0) {
      this.grid[center] = Math.max(0, this.grid[center] - 1);
    }

    for (const [dx, dy] of NEIGHBOURS) {
      const idx = this.indexOf(fx + dx, fy + dy);
      if (idx !== -1 && this.grid[idx] > 0) {
        this.grid[idx] = Math.max(0, this.grid[idx] - 0.5);
      }
    }
  }

  increase(x: number, y: number): void {
    const fx = Math.floor(x / this.cellX);
    const fy = Math.floor(y / this.cellY);
    const center = this.indexOf(fx, fy);
    if (center !== -1) {
      this.grid[center] += 1;
    }

    for (const [dx, dy] of NEIGHBOURS) {
      const idx = this.indexOf(fx + dx, fy + dy);
      if (idx !== -1 && this.grid[idx] > 0) {
        this.grid[idx] += 0.5;
      }
    }
  }

  get(x: number, y: number): number {
    const fx = Math.floor(x / this.cellX);
    const fy = Math.floor(y / this.cellY);
    const idx = this.indexOf(fx, fy);
    if (idx === -1) return 0;

    const val = this.grid[idx];
    if (val >= this.max) {
      return 0.9;
    }
    return val > 0 ? val / this.max : 0;
  }
}

export interface SnowFlake {
  x: number;
  y: number;
  dx: number;
  dy: number;
  age: number;
  inceptDate: number;
  mass: number;
  rotation: number;
  scale: number;
  alpha: number;
  melted: boolean;
}

export interface WindState {
  angle: number;
  v: number;
  vmax: number;
  x: number;
  y: number;
}

export function createSnowFlake(x: number, y: number, rng: () => number = Math.random): SnowFlake {
  const inceptBase = 1200;
  return {
    x,
    y,
    dx: rng() * 10 - 5,
    dy: rng() * -7 - 14,
    age: 0,
    inceptDate: inceptBase + rng() * inceptBase,
    mass: 0.7 + rng() * 0.3,
    rotation: rng() * Math.PI * 2,
    scale: 1,
    alpha: 1,
    melted: false,
  };
}

export function stepSnowFlakes(
  flakes: SnowFlake[],
  deltaFrames: number,
  width: number,
  height: number,
  gravity: GravityVector,
  wind: WindState,
  frictionMap: FrictionMap,
  rng: () => number = Math.random,
): void {
  const dt = deltaFrames / 10;

  for (let i = flakes.length - 1; i >= 0; i--) {
    const flake = flakes[i];
    const lifeProgress = flake.age / flake.inceptDate;

    if (lifeProgress > 0.01) {
      frictionMap.reduce(flake.x, flake.y);
    }

    if (flake.age >= flake.inceptDate) {
      flake.melted = true;
      flakes.splice(i, 1);
      continue;
    }

    const scaleBase = (width + height) / (6000 * flake.mass);
    flake.scale = Math.max(0.01, scaleBase * (1 - lifeProgress * lifeProgress));
    flake.alpha = Math.max(0, 1 - lifeProgress * lifeProgress);
    flake.rotation += flake.dx * 0.03 * deltaFrames;

    const gravityFactor = (rng() * 0.2 + 0.2) * dt;
    flake.dy += gravity.y * gravityFactor;
    flake.dx += gravity.x * gravityFactor;

    const windFactor = rng() * 0.2 + 0.2 + dt * lifeProgress;
    flake.dx += wind.x * windFactor;
    flake.dy += wind.y * windFactor * 1.1;

    if (lifeProgress > 0.02) {
      const drag = frictionMap.get(flake.x, flake.y) * (rng() * 0.2 + 0.3) * (1 - lifeProgress);
      flake.dx -= flake.dx * drag;
      flake.dy -= flake.dy * drag;
    }

    flake.x += flake.dx * deltaFrames;
    flake.y += flake.dy * deltaFrames;

    const radius = scaleBase * flake.scale * 120;
    if (flake.x < 0) {
      flake.x = width;
    } else if (flake.x > width) {
      flake.x = 0;
    }

    if (flake.y < radius) {
      flake.y = radius;
      flake.dy *= -0.1;
    } else if (flake.y > height - radius) {
      flake.y = height - radius;
      flake.dy *= -0.1;
    }

    flake.age += deltaFrames;
    if (flake.age / flake.inceptDate > 0.01 && flake.age < flake.inceptDate) {
      frictionMap.increase(flake.x, flake.y);
    }
  }
}
