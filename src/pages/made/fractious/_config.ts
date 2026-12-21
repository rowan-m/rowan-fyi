export interface FractiousConfig {
  aspect: number;
  center: { x: number; y: number };
  iterations: number;
  resolution: number;
  zoom: number;
  hue: number;
  huestep: number;
}

export const MIN_ZOOM_VALUE = Math.exp(-25);
export const MAX_ZOOM_VALUE = 100;
export const MIN_ITERATIONS = 1;
export const MAX_ITERATIONS = 10_000;

export function createDefaultConfig(): FractiousConfig {
  return {
    aspect: 1,
    center: { x: -1.7891458354168943, y: 0 },
    iterations: 256,
    resolution: 1,
    zoom: Math.exp(2),
    hue: 0.6,
    huestep: 1.0,
  };
}

export function clampIterations(value: number, fallback = 256): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(MAX_ITERATIONS, Math.max(MIN_ITERATIONS, Math.trunc(value)));
}

export function clampZoom(value: number, fallback = Math.exp(2)): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_ZOOM_VALUE, Math.max(MIN_ZOOM_VALUE, value));
}

export function normalizeHue(value: number, fallback = 0.6): number {
  if (!Number.isFinite(value)) return fallback;
  return ((value % 1) + 1) % 1;
}

export function parseFractiousParams(
  searchOrHash: string,
  base: FractiousConfig = createDefaultConfig(),
): FractiousConfig {
  const config: FractiousConfig = {
    ...base,
    center: { ...base.center },
  };
  const cleaned = searchOrHash.startsWith("#") ? searchOrHash.slice(1) : searchOrHash;
  const urlParams = new URLSearchParams(cleaned);

  urlParams.forEach((value, key) => {
    const num = Number.parseFloat(value);
    switch (key) {
      case "x":
        if (Number.isFinite(num)) config.center.x = Math.min(10, Math.max(-10, num));
        break;
      case "y":
        if (Number.isFinite(num)) config.center.y = Math.min(10, Math.max(-10, num));
        break;
      case "i":
        if (Number.isFinite(num)) config.iterations = clampIterations(num, config.iterations);
        break;
      case "h":
        if (Number.isFinite(num)) config.hue = normalizeHue(num, config.hue);
        break;
      case "s":
        if (Number.isFinite(num)) config.huestep = Math.min(100, Math.max(-100, num));
        break;
      case "z":
        if (Number.isFinite(num)) config.zoom = clampZoom(num, config.zoom);
        break;
    }
  });

  return config;
}

export function zoomToExponent10(zoom: number): number {
  return Math.log10(clampZoom(zoom));
}

export function exponent10ToZoom(exp10: number): number {
  if (!Number.isFinite(exp10)) return Math.exp(2);
  const clampedExp = Math.min(Math.log10(MAX_ZOOM_VALUE), Math.max(Math.log10(MIN_ZOOM_VALUE), exp10));
  return clampZoom(10 ** clampedExp);
}

export function computeDragResolution(width: number, height: number, iterations: number, maxOps: number): number {
  if (width <= 0 || height <= 0 || maxOps <= 0) return 1;
  return Math.max(1, Math.sqrt((width * height * Math.max(1, iterations)) / maxOps));
}

export function computeWheelZoom(currentZoom: number, deltaY: number, viewportHeight: number): number {
  const safeHeight = Math.max(1, viewportHeight);
  const factor = Math.exp(Math.min(5, Math.max(-5, deltaY / safeHeight)));
  return clampZoom(currentZoom * factor, currentZoom);
}

export function formatScreenshotFilename(date: Date): string {
  const iso = date.toISOString().replace(/[:.]/g, "-");
  return `fractious-${iso}.png`;
}
