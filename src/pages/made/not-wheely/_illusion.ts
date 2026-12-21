export type DirectionKey = "rl" | "lr" | "du" | "ud" | "oi" | "io";

export interface EllipseMask {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface DirectionSpec {
  d: DirectionKey;
  ariaLabel: string;
  buttonHtml: string;
  label: { one: string; two: string };
  mask: {
    one: { inner: EllipseMask; outer: EllipseMask };
    two: { inner: EllipseMask; outer: EllipseMask };
  };
}

export const MIN_DURATION = 0.1;
export const MAX_DURATION = 10;

/**
 * Adjusts animation duration by factor (e.g. 0.75 to speed up, 1.25 to slow down)
 * with 2-decimal precision so values never lock permanently at 0.1.
 */
export function adjustDuration(current: number, factor: number): number {
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 0.7;
  const next = Math.round(safeCurrent * factor * 100) / 100;
  let nudged = next;
  if (next === safeCurrent) {
    nudged = safeCurrent + (factor > 1 ? 0.05 : -0.05);
  }
  return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(nudged * 100) / 100));
}

export const DIRECTIONS: Readonly<Record<DirectionKey, DirectionSpec>> = {
  rl: {
    d: "rl",
    ariaLabel: "Wheels appear to move inward",
    buttonHtml: "👉👈",
    label: { one: "👉", two: "👈" },
    mask: {
      one: {
        inner: { cx: 49.5, cy: 50, rx: 32, ry: 31 },
        outer: { cx: 49.5, cy: 50, rx: 48, ry: 49 },
      },
      two: {
        inner: { cx: 50.5, cy: 50, rx: 32, ry: 31 },
        outer: { cx: 50.5, cy: 50, rx: 48, ry: 49 },
      },
    },
  },
  lr: {
    d: "lr",
    ariaLabel: "Wheels appear to move outward",
    buttonHtml: "👈👉",
    label: { one: "👈", two: "👉" },
    mask: {
      one: {
        inner: { cx: 50.5, cy: 50, rx: 32, ry: 31 },
        outer: { cx: 50.5, cy: 50, rx: 48, ry: 49 },
      },
      two: {
        inner: { cx: 49.5, cy: 50, rx: 32, ry: 31 },
        outer: { cx: 49.5, cy: 50, rx: 48, ry: 49 },
      },
    },
  },
  du: {
    d: "du",
    ariaLabel: "Left wheel appears to move down, right wheel up",
    buttonHtml: "👇☝️",
    label: { one: "👇", two: "☝️" },
    mask: {
      one: {
        inner: { cx: 50, cy: 49.5, rx: 31, ry: 32 },
        outer: { cx: 50, cy: 49.5, rx: 49, ry: 48 },
      },
      two: {
        inner: { cx: 50, cy: 50.5, rx: 31, ry: 32 },
        outer: { cx: 50, cy: 50.5, rx: 49, ry: 48 },
      },
    },
  },
  ud: {
    d: "ud",
    ariaLabel: "Left wheel appears to move up, right wheel down",
    buttonHtml: "☝️👇",
    label: { one: "☝️", two: "👇" },
    mask: {
      one: {
        inner: { cx: 50, cy: 50.5, rx: 31, ry: 32 },
        outer: { cx: 50, cy: 50.5, rx: 49, ry: 48 },
      },
      two: {
        inner: { cx: 50, cy: 49.5, rx: 31, ry: 32 },
        outer: { cx: 50, cy: 49.5, rx: 49, ry: 48 },
      },
    },
  },
  oi: {
    d: "oi",
    ariaLabel: "Left wheel appears to expand, right wheel shrink",
    buttonHtml: "🖐️✊",
    label: { one: "🖐️", two: "✊" },
    mask: {
      one: {
        inner: { cx: 50, cy: 50, rx: 31, ry: 31 },
        outer: { cx: 50, cy: 50, rx: 48, ry: 48 },
      },
      two: {
        inner: { cx: 50, cy: 50, rx: 32, ry: 32 },
        outer: { cx: 50, cy: 50, rx: 49, ry: 49 },
      },
    },
  },
  io: {
    d: "io",
    ariaLabel: "Left wheel appears to shrink, right wheel expand",
    buttonHtml: "✊🖐️",
    label: { one: "✊", two: "🖐️" },
    mask: {
      one: {
        inner: { cx: 50, cy: 50, rx: 32, ry: 32 },
        outer: { cx: 50, cy: 50, rx: 49, ry: 49 },
      },
      two: {
        inner: { cx: 50, cy: 50, rx: 31, ry: 31 },
        outer: { cx: 50, cy: 50, rx: 48, ry: 48 },
      },
    },
  },
};
