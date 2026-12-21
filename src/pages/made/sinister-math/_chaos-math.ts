export interface Point2D {
  x: number;
  y: number;
}

export function toggleChaosPoint(points: Point2D[], x: number, y: number, sensitivity = 10): { removed: boolean } {
  const existingIdx = points.findIndex((p) => Math.abs(p.x - x) < sensitivity && Math.abs(p.y - y) < sensitivity);
  if (existingIdx !== -1) {
    points.splice(existingIdx, 1);
    return { removed: true };
  }
  points.push({ x, y });
  return { removed: false };
}

export function stepChaosGame(
  points: readonly Point2D[],
  current: Point2D,
  rng: () => number = Math.random,
): { prev: Point2D; next: Point2D } {
  if (points.length < 2) {
    return { prev: { ...current }, next: { ...current } };
  }

  let target = points[Math.floor(rng() * points.length)];
  let guard = 0;
  while (target.x === current.x && target.y === current.y && guard < 16) {
    target = points[Math.floor(rng() * points.length)];
    guard += 1;
  }

  const divisor = points.length - 1;
  const dx = target.x - current.x;
  const dy = target.y - current.y;

  return {
    prev: { x: current.x, y: current.y },
    next: {
      x: current.x + dx / divisor,
      y: current.y + dy / divisor,
    },
  };
}
