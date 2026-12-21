export function computeDashPattern(radius: number, divisions: number, dashLength: number): [number, number] {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 1;
  const safeDivisions = Number.isFinite(divisions) && divisions > 0 ? divisions : 1;
  const circumference = 2 * Math.PI * safeRadius;
  const gap = Math.max(0, circumference / safeDivisions - dashLength);
  return [dashLength, gap];
}
