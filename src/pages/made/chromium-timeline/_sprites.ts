/**
 * Crisp integer-snapped pixel-art sprites inspired by Chrome's offline Dino runner.
 * Drawn directly to Canvas 2D with zero antialiasing blur.
 */

import type { EventType } from "./_types";

/* 20x22 Chrome T-Rex upper body (shared across standing/running/jumping frames) */
const DINO_BODY: readonly string[] = [
  "..........########..",
  ".........##########.",
  ".........##.#######.",
  ".........##########.",
  ".........##########.",
  ".........#####......",
  ".........#########..",
  "........######......",
  "#......#######......",
  "#.....#########.....",
  "##...###########.##.",
  "###.############..#.",
  "################....",
  ".###############....",
  "..#############.....",
  "...###########......",
  "....#########.......",
];

const DINO_LEGS_IDLE: readonly string[] = [
  ".....###..###.......",
  ".....##....##.......",
  ".....##....##.......",
  ".....###...###......",
];

const DINO_LEGS_STEP_A: readonly string[] = [
  ".....###..###.......",
  ".....##....###......",
  ".....##.............",
  ".....###............",
];

const DINO_LEGS_STEP_B: readonly string[] = [
  ".....###..###.......",
  ".....###...##.......",
  "...........##.......",
  "...........###......",
];

const CACTUS_STEM = "....##....";

const CACTUS_SMALL: readonly string[] = [
  CACTUS_STEM,
  CACTUS_STEM,
  ".#..##....",
  "##..##..#.",
  "##..##..##",
  "##..##..##",
  "######..##",
  ".#####.##.",
  "....#####.",
  CACTUS_STEM,
  CACTUS_STEM,
  CACTUS_STEM,
];

const CACTUS_TALL: readonly string[] = [
  CACTUS_STEM,
  "....##..#.",
  "....##..##",
  ".#..##..##",
  "##..##..##",
  "##..##..##",
  "##..#####.",
  "######....",
  ".#####....",
  CACTUS_STEM,
  CACTUS_STEM,
  CACTUS_STEM,
  CACTUS_STEM,
  CACTUS_STEM,
];

const PIXEL_CLOUD: readonly string[] = [
  "......######........",
  "....##......##......",
  "..##..........###...",
  ".#...............##.",
  "###################.",
];

/* 7x7 crisp pixel micro-icons for bubbling activity */
const ICON_CHECK: readonly string[] = [".......", ".....##", "....##.", "##.##..", ".###...", "..#....", "......."];

const ICON_BUBBLE: readonly string[] = [".#####.", "#######", "##.#.##", "#######", ".#####.", "..##...", ".#....."];

const ICON_HASH: readonly string[] = [".#...#.", "#######", ".#...#.", ".#...#.", "#######", ".#...#.", "......."];

const ICON_SHIELD: readonly string[] = [".#####.", "#######", "#######", ".#####.", "..###..", "...#...", "......."];

function drawGrid(
  ctx: CanvasRenderingContext2D,
  rows: readonly string[],
  x: number,
  y: number,
  px: number,
  color: string,
): void {
  ctx.fillStyle = color;
  const rx = Math.round(x);
  const ry = Math.round(y);
  for (let r = 0; r < rows.length; r++) {
    const line = rows[r];
    for (let c = 0; c < line.length; c++) {
      if (line.charCodeAt(c) === 35) {
        ctx.fillRect(rx + c * px, ry + r * px, px, px);
      }
    }
  }
}

export type DinoPose = "idle" | "stepA" | "stepB" | "jump";

/** Draws the Chrome Dino standing on baseline y = groundY, centered horizontally on centerX. */
export function drawDino(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  groundY: number,
  px: number,
  color: string,
  pose: DinoPose,
): void {
  let legs = DINO_LEGS_IDLE;
  if (pose === "stepA") legs = DINO_LEGS_STEP_A;
  else if (pose === "stepB") legs = DINO_LEGS_STEP_B;

  const totalH = (DINO_BODY.length + legs.length) * px;
  const totalW = 20 * px;
  const left = centerX - totalW * 0.5;
  const top = groundY - totalH;

  drawGrid(ctx, DINO_BODY, left, top, px, color);
  drawGrid(ctx, legs, left, top + DINO_BODY.length * px, px, color);
}

/** Draws a small or tall pixel cactus planted at (centerX, groundY). */
export function drawCactus(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  groundY: number,
  px: number,
  color: string,
  tall = false,
): void {
  const grid = tall ? CACTUS_TALL : CACTUS_SMALL;
  const w = 10 * px;
  const h = grid.length * px;
  drawGrid(ctx, grid, centerX - w * 0.5, groundY - h, px, color);
}

/** Draws a subtle pixel cloud in the upper sky band. */
export function drawCloud(ctx: CanvasRenderingContext2D, x: number, y: number, px: number, color: string): void {
  drawGrid(ctx, PIXEL_CLOUD, x, y, px, color);
}

/** Draws a crisp 7x7 pixel event icon centered at (cx, cy). */
export function drawEventSprite(
  ctx: CanvasRenderingContext2D,
  type: EventType,
  cx: number,
  cy: number,
  px: number,
  color: string,
): void {
  let grid = ICON_SHIELD;
  if (type === "lgtm") grid = ICON_CHECK;
  else if (type === "blink_dev") grid = ICON_BUBBLE;
  else if (type === "github_issue" || type === "github_comment") grid = ICON_HASH;
  const half = 3.5 * px;
  drawGrid(ctx, grid, cx - half, cy - half, px, color);
}
