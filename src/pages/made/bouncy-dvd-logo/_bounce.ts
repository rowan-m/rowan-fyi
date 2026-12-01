export const COLORS = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"] as const;

export const LOGO_SCALE = 6;
export const LOGO_WIDTH_VMIN = LOGO_SCALE * 5;
export const LOGO_HEIGHT_VMIN = LOGO_SCALE * 3;

const MIN_SPEED_VMIN_PER_SEC = 14;
const SPEED_RANGE_VMIN_PER_SEC = 6;

export interface BounceDurations {
  xDuration: number;
  yDuration: number;
}

/**
 * Picks a uniform random speed in vmin/s so the logo moves at a consistent
 * pace relative to its own size across fullscreen and embedded viewports.
 */
export function pickSpeedVmin(random: () => number = Math.random): number {
  return MIN_SPEED_VMIN_PER_SEC + SPEED_RANGE_VMIN_PER_SEC * random();
}

/**
 * Computes X and Y CSS animation durations (in seconds) that produce an exact
 * 45-degree trajectory using each axis's actual travel distance.
 */
export function computeBounceDurations(
  viewportWidth: number,
  viewportHeight: number,
  speedVminPerSec: number,
): BounceDurations | null {
  if (viewportWidth <= 0 || viewportHeight <= 0 || speedVminPerSec <= 0) {
    return null;
  }

  const vmin = Math.min(viewportWidth, viewportHeight) / 100;
  const speedPxPerSec = speedVminPerSec * vmin;
  const travelX = viewportWidth - LOGO_WIDTH_VMIN * vmin;
  const travelY = viewportHeight - LOGO_HEIGHT_VMIN * vmin;

  if (travelX <= 0 || travelY <= 0) {
    return null;
  }

  return {
    xDuration: travelX / speedPxPerSec,
    yDuration: travelY / speedPxPerSec,
  };
}

/**
 * Returns a negative CSS animation-delay (in seconds) placing an alternating
 * animation at a random position and direction from frame 0.
 */
export function computeRandomDelay(durationSeconds: number, random: () => number = Math.random): number {
  if (durationSeconds <= 0) {
    return 0;
  }
  return -(random() * durationSeconds * 2);
}

/**
 * Picks a uniformly random initial index in [0, count).
 */
export function pickInitialColorIndex(count: number, random: () => number = Math.random): number {
  if (count <= 1) {
    return 0;
  }
  return Math.floor(random() * count);
}

/**
 * Picks a uniformly random index in [0, count) guaranteed to differ from currentIndex.
 */
export function pickNextColorIndex(currentIndex: number, count: number, random: () => number = Math.random): number {
  if (count <= 1) {
    return 0;
  }
  const normalized = ((currentIndex % count) + count) % count;
  const offset = 1 + Math.floor(random() * (count - 1));
  return (normalized + offset) % count;
}
