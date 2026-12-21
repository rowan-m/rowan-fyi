const TWO_PI = Math.PI * 2;
const SIGMA = 10;
const RHO = 28;
const BETA = 8 / 3;

export interface LorenzStep {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
}

export function stepLorenz(x: number, y: number, z: number, dt = 0.005): LorenzStep {
  const dx = SIGMA * (y - x);
  const dy = x * (RHO - z) - y;
  const dz = x * y - BETA * z;

  return {
    x: x + dt * dx,
    y: y + dt * dy,
    z: z + dt * dz,
    r: Math.abs(Math.atan2(dx, dy) / TWO_PI),
    g: Math.abs(Math.atan2(dy, dz) / TWO_PI),
    b: Math.abs(Math.atan2(dz, dx) / TWO_PI),
  };
}

export interface MergedTracerBuffers {
  positions: Float32Array;
  colors: Float32Array;
  verticesPerTracer: number;
}

export function createMergedTracerBuffers(
  tracerCount: number,
  segmentsPerTracer: number,
  rng: () => number = Math.random,
): MergedTracerBuffers {
  const verticesPerTracer = segmentsPerTracer * 2;
  const totalFloats = tracerCount * verticesPerTracer * 3;
  const positions = new Float32Array(totalFloats);
  const colors = new Float32Array(totalFloats);

  for (let i = 0; i < tracerCount; i++) {
    const x = rng() * 20 - 10;
    const y = rng() * 20 - 10;
    const z = rng() * 20 - 10;
    const base = i * verticesPerTracer * 3;

    for (let v = 0; v < verticesPerTracer; v++) {
      const idx = base + v * 3;
      positions[idx] = x;
      positions[idx + 1] = y;
      positions[idx + 2] = z;
    }
  }

  return { positions, colors, verticesPerTracer };
}

export function advanceMergedTracers(
  positions: Float32Array,
  colors: Float32Array,
  tracerCount: number,
  verticesPerTracer: number,
  dt = 0.005,
): void {
  const stride = verticesPerTracer * 3;
  for (let i = 0; i < tracerCount; i++) {
    const base = i * stride;
    const x = positions[base];
    const y = positions[base + 1];
    const z = positions[base + 2];
    const next = stepLorenz(x, y, z, dt);

    positions.copyWithin(base + 3, base, base + stride - 3);
    positions[base] = next.x;
    positions[base + 1] = next.y;
    positions[base + 2] = next.z;

    colors.copyWithin(base + 3, base, base + stride - 3);
    colors[base] = next.r;
    colors[base + 1] = next.g;
    colors[base + 2] = next.b;
  }
}

export function initLorenzSegments(
  numTracers: number,
  numSegments: number,
  rng: () => number = Math.random,
): { points: Float32Array; colors: Float32Array } {
  const totalVerts = numTracers * numSegments * 2;
  const points = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let pIdx = 0;
  let cIdx = 0;

  for (let i = 0; i < numTracers; i++) {
    let x0 = rng() * 20 - 10;
    let y0 = rng() * 20 - 10;
    let z0 = rng() * 20 - 10;

    for (let j = 0; j < numSegments; j++) {
      const next = stepLorenz(x0, y0, z0, 0.005);

      points[pIdx++] = x0;
      points[pIdx++] = y0;
      points[pIdx++] = z0;
      points[pIdx++] = next.x;
      points[pIdx++] = next.y;
      points[pIdx++] = next.z;

      colors[cIdx++] = next.r;
      colors[cIdx++] = next.g;
      colors[cIdx++] = next.b;
      colors[cIdx++] = next.r;
      colors[cIdx++] = next.g;
      colors[cIdx++] = next.b;

      x0 = next.x;
      y0 = next.y;
      z0 = next.z;
    }
  }

  return { points, colors };
}
