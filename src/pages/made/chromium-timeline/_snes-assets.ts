/**
 * 16-bit SNES pixel-art sprite sheets, stepped pixel sky & clouds, official Chromium T-Rex
 * sprite loader, and lifecycle-managed WebAudio retro SFX.
 */

import * as THREE from "three";

export const OFFICIAL_DINO_SPRITE_URL = "/data/chromium-timeline/dino-trex.png";

export function loadOfficialDinoTexture(onLoaded?: () => void): THREE.Texture {
  const loader = new THREE.TextureLoader();
  const tex = loader.load(OFFICIAL_DINO_SPRITE_URL, () => {
    tex.needsUpdate = true;
    onLoaded?.();
  });
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeNearestCanvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  repeatX?: number,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    draw(ctx);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeatX !== undefined) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(repeatX, 1);
  }
  return tex;
}

function stampPixelGrid(
  ctx: CanvasRenderingContext2D,
  grid: string,
  palette: Readonly<Record<string, string>>,
  ox: number,
  oy: number,
): void {
  const rows = grid.trim().split("\n");
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y].trim();
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ".") continue;
      const col = palette[ch];
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  }
}

/* ==================== 24x24 4-DIRECTION VEHICLES (8 SILHOUETTES: 192x96) ==================== */

export const VEHICLE_TYPE_COUNT = 8;

const VEHICLE_BODIES_DAY: readonly [string, string, string][] = [
  ["#f2f7f4", "#cfe2d6", "#84a18f"], // 0: Sports coupe (CSS / default new)
  ["#e6f2ff", "#93c2f2", "#4778b3"], // 1: Rally hatchback (JS / Web Components / updates)
  ["#faf4e6", "#ded0b2", "#9a8a69"], // 2: Armoured van (Security / Storage / PSA)
  ["#3f4859", "#212734", "#10141d"], // 3: Black hearse (Deprecations & Removals)
  ["#ffedd5", "#fb923c", "#c2410c"], // 4: Dune buggy (Graphics / Media / WebRTC / Wasm)
  ["#ccfbf1", "#2dd4bf", "#0f766e"], // 5: Quad bike / ATV (Input / Device / Capabilities)
  ["#fee2e2", "#e11d48", "#881337"], // 6: Formula racer (Network / Perf / SW / Realtime)
  ["#e2e8f0", "#94a3b8", "#475569"], // 7: Pickup truck (DOM / general updates)
];

const VEHICLE_BODIES_NIGHT: readonly [string, string, string][] = [
  ["#8fb3a2", "#59786b", "#31453e"],
  ["#7eb0e6", "#4b74a6", "#294366"],
  ["#b3a996", "#787061", "#454037"],
  ["#4b566d", "#293142", "#131824"],
  ["#e6965c", "#b55a24", "#6e3212"],
  ["#67bfb5", "#2d8a82", "#174f4d"],
  ["#d9627e", "#9e2a47", "#571426"],
  ["#98a6ba", "#616f85", "#353f52"],
];

function getVehicleTypePalette(typeIdx: number, isNight: boolean): Record<string, string> {
  const [H, B, D] = (isNight ? VEHICLE_BODIES_NIGHT : VEHICLE_BODIES_DAY)[typeIdx % VEHICLE_TYPE_COUNT];
  return {
    K: isNight ? "#090d16" : "#161d2e",
    H,
    B,
    D,
    W: isNight ? "#c8ecff" : "#f2fbff",
    S: "#7aa6cc",
    Y: "#fef08a",
    R: "#ef4444",
    T: "#1e293b",
    G: "#cbd5e1",
    C: "#6b4f3a", // Wood coffin / engine / bed accent
    M: "#ff00ff", // Dynamic stage stripe sentinel (replaced in shader)
    P: "#ff77ff", // Dynamic stage roof beacon highlight
  };
}

function mirrorGrid(grid: string): string {
  return grid
    .trim()
    .split("\n")
    .map((line) => [...line.trim()].reverse().join(""))
    .join("\n");
}

// 0: Retro Sports Coupe
const COUPE_R = `
.........KKKK...........
........KMPPMK..........
.......KKKKKKKK.........
......KHHHHWWWWK........
....KKHBBBBWSSWWKK......
...KBBBBBBBBBBBBBBKK....
..KHMMMMMMMMMMMMMMMBYK..
..KBBBBBBBBBBBBBBBBBYK..
..KDDDDDDDDDDDDDDDDDDK..
...KKKTTKDDDDDDKTTKKK...
....KTTGTK....KTTGTK....
....KTGTTK....KTGTTK....
.....KTTK......KTTK.....
......KK........KK......`;

const COUPE_F = `
.........KKKK...........
........KMPPMK..........
.......KKKKKKKK.........
......KHHHHHHHHK........
.....KHWWWWWWWWBK.......
....KBBWSSWWSSWBBK......
...KBBBBBBBBBBBBBBK.....
..KBBMMMMMMMMMMMMBBK....
..KYYKGGKGGGGKGGKYYK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
...KK............KK.....`;

const COUPE_B = `
.........KKKK...........
........KMPPMK..........
.......KKKKKKKK.........
......KHHHHHHHHK........
.....KHBSSSSSSBBK.......
....KBBBBBBBBBBBBK......
...KBBMMMMMMMMMMBBK.....
..KRRKBBBBBBBBBBKRRK....
..KRRKDDDDGGDDDDKRRK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
...KK............KK.....`;

// 1: Rally Hatchback (boxy hot-hatch with spoiler)
const HATCH_R = `
........KKKK............
.......KMPPMK...........
..KK.KKKKKKKKKK.........
..KHHHHHHHHHHHHK........
...KHBBWWWKWWWBK........
..KBBBBWSSKWSSBBKK......
..KBBBBBBBBBBBBBBBK.....
..KHMMMMMMMMMMMMMBYK....
..KBBBBBBBBBBBBBBBYK....
..KDDDDDDDDDDDDDDDDK....
...KKKTTKDDDDKTTKKK.....
....KTTGTK..KTTGTK......
.....KTTK....KTTK.......
......KK......KK........`;

const HATCH_F = `
.........KKKK...........
........KMPPMK..........
......KKKKKKKKKK........
.....KHHHHHHHHHHK.......
....KHBWWWWWWWWBBK......
....KBBWSSWWSSWBBK......
...KBBBBBBBBBBBBBBK.....
...KBBMMMMMMMMMMBBK.....
..KYYKGGGGGGGGGGKYYK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
..KTTK..........KTTK....
...KK............KK.....`;

const HATCH_B = `
.........KKKK...........
........KMPPMK..........
.....KKKKKKKKKKKK.......
.....KHHHHHHHHHHK.......
....KHBBSSSSSSBBBK......
....KBBBBBBBBBBBBK......
...KBBBBBBBBBBBBBBK.....
...KBBMMMMMMMMMMBBK.....
..KRRKBBBBGGBBBBKRRK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
..KTTK..........KTTK....
...KK............KK.....`;

// 2: Armoured Van / Utility Bus
const VAN_R = `
........KKKK............
.......KMPPMK...........
...KKKKKKKKKKKKKK.......
..KHHHHHHHHHHHHHHK......
..KHBWWWKWWWKWWWWBK.....
..KBBWSSKWSSKWSSWBBK....
..KBBBBBBBBBBBBBBBBK....
..KMMMMMMMMMMMMMMMBYK...
..KBBBBBBBBBBBBBBBBYK...
..KDDDDDDDDDDDDDDDDK....
...KKTTKDDDDDDKTTKK.....
...KTTGTK....KTTGTK.....
....KTTK......KTTK......
.....KK........KK.......`;

const VAN_F = `
.........KKKK...........
........KMPPMK..........
.....KKKKKKKKKKKK.......
....KHHHHHHHHHHHHK......
....KHWWWWWWWWWWBK......
....KBWSSWWWWSSWBK......
....KBBBBBBBBBBBBK......
...KBBMMMMMMMMMMBBK.....
...KBBBBBBBBBBBBBBK.....
...KYYKGGGGGGGGKYYK.....
...KDDDDDDDDDDDDDDK.....
...KTTKDDDDDDDDKTTK.....
...KTTK........KTTK.....
...KTTK........KTTK.....
....KK..........KK......`;

const VAN_B = `
.........KKKK...........
........KMPPMK..........
.....KKKKKKKKKKKK.......
....KHHHHHHHHHHHHK......
....KHBSSSKKSSSBK.......
....KBBBBBKBBBBBK.......
....KBBBBBKBBBBBK.......
...KBBMMMMKMMMMBBK......
...KBBBBBBKBBBBBBK......
...KRRKDDDKDDDKRRK......
...KDDDDDDDDDDDDDDK.....
...KTTKDDDDDDDDKTTK.....
...KTTK........KTTK.....
...KTTK........KTTK.....
....KK..........KK......`;

// 3: Black Hearse (Deprecations & Removals — long cabin, chrome landau trim, casket silhouette)
const HEARSE_R = `
...........KKKK.........
..........KMPPMK........
..KGGGGGGGGGGKKKK.......
..KHHHHHHHHHHHHHHK......
.KHBWWWGWWWBKWWWWBK.....
.KBWCCCGWCCBKWSSWBBKK...
.KBBBBBBBBBBBBBBBBBBBK..
.KGGGGMMMMMMMMMMMMGGYK..
.KBBBBBBBBBBBBBBBBBBYK..
.KDDDDDDDDDDDDDDDDDDDK..
..KKKTTKDDDDDDDDKTTKK...
...KTTGTK......KTTGTK...
....KTTK........KTTK....
.....KK..........KK.....`;

const HEARSE_F = `
.........KKKK...........
........KMPPMK..........
.....KGGGGGGGGGGK.......
.....KHHHHHHHHHHK.......
....KHBWWWWWWWWBBK......
....KBBWSSWWSSWBBK......
...KBBBBBBBBBBBBBBK.....
..KGGMMMMMMMMMMMMGGK....
..KYYKGKGKGKGKGKGYYK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
...KK............KK.....`;

const HEARSE_B = `
.........KKKK...........
........KMPPMK..........
.....KGGGGGGGGGGK.......
.....KHHHHHHHHHHK.......
....KHBWWSSSSWWBBK......
....KBBWCCCCCCWBBK......
....KBBWCCCCCCWBBK......
...KBBMMMMMMMMMMBBK.....
..KRRKGGGGGGGGGGKRRK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
...KK............KK.....`;

// 4: Open-Frame Dune Buggy (exposed roll-cage, rear engine, giant knobby tires)
const BUGGY_R = `
........KKKK............
.......KMPPMK...........
......KKKKKKKK..........
.....KH......HK.........
....KH...KK...HK........
..KKH...KPPK...HK.......
.KCCK..KBBBBK..KHHKK....
.KCCKKKKMMMMKKKKBBBYK...
..KBBBBBBBBBBBBBBBBK....
..KKTTTKDDDDKTTTKK......
.KTTTGTK....KTTGTK......
.KTTGTTK....KTGTTK......
..KTTTK......KTTK.......
...KKK........KK........`;

const BUGGY_F = `
.........KKKK...........
........KMPPMK..........
......KKKKKKKKKK........
.....KH........HK.......
.....K...KKKK...K.......
....KH..KWWWWK..HK......
...KBBBBBBBBBBBBBBK.....
..KYYKMMMMMMMMMMKYYK....
.KTTTKKDDDDDDDDKKTTTK...
.KTTTK.KGGGGGGK.KTTTK...
.KTTTK..........KTTTK...
..KKK............KKK....`;

const BUGGY_B = `
.........KKKK...........
........KMPPMK..........
......KKKKKKKKKK........
.....KH........HK.......
.....K...KKKK...K.......
....KH..KCCCCK..HK......
...KBBBBCCCCCCBBBBK.....
..KRRKMMMMMMMMMMKRRK....
.KTTTKKDDDDDDDDKKTTTK...
.KTTTK..KCCCCK..KTTTK...
.KTTTK..........KTTTK...
..KKK............KKK....`;

// 5: Quad Bike / ATV (oversized wheels, handlebars, helmeted rider)
const QUAD_R = `
........KKKK............
.......KMPPMK...........
.......KPMWWK...........
........KKKK............
.......KBBBBK..KK.......
......KBBBBBKKGGK.......
.....KKBBBBBBK..K.......
...KKHHMMMMMMHHKK.......
..KBBBBBBBBBBBBBBK......
..KKTTTKDDDDKTTTKK......
.KTTTGTK....KTTTGTK.....
.KTTGTTK....KTTGTTK.....
..KTTTK......KTTTK......
...KKK........KKK.......`;

const QUAD_F = `
.........KKKK...........
........KMPPMK..........
........KMWWMK..........
.........KKKK...........
.....KK.KBBBBK.KK.......
....KGGKKBBBBKKGGK......
......KKBBBBBBKK........
...KKHHMMMMMMMMHHKK.....
..KTTTKKYYGGYYKKTTTK....
..KTTTK.KDDDDK.KTTTK....
..KTTTK........KTTTK....
...KKK..........KKK.....`;

const QUAD_B = `
.........KKKK...........
........KMPPMK..........
........KMMMMK..........
.........KKKK...........
.....KK.KBBBBK.KK.......
....KGGKKBBBBKKGGK......
......KKBBBBBBKK........
...KKHHMMMMMMMMHHKK.....
..KTTTKKRRDDRRKKTTTK....
..KTTTK.KDDDDK.KTTTK....
..KTTTK........KTTTK....
...KKK..........KKK.....`;

// 6: Open-Wheel Formula Racer (pointed nose, exposed slicks, tall rear wing)
const FORMULA_R = `
..KKKK..................
..KBBK.....KKKK.........
..KBBK....KMPPMK........
...KK.....KWWBBK........
...KKKKKKKBBBBBBKK......
..KHHMMMMMMMMMMMMMBKK...
..KBBBBBBBBBBBBBBBBBYK..
..KKTTTKKDDDDDDKTTTKK...
..KTTTGTK......KTTGTK...
..KTTGTTK......KTGTTK...
...KTTTK........KTTK....
....KKK..........KK.....`;

const FORMULA_F = `
....KKKKKKKKKKKKKK......
....KHHHHHHHHHHHHK......
.........KKKK...........
........KMPPMK..........
........KWWWWK..........
.......KBBBBBBK.........
..KKK.KBBMMMMBBK.KKK....
.KTTTKBBBBBBBBBBKTTTK...
.KTTTK..KMMMMK..KTTTK...
.KTTTK..KDDDDK..KTTTK...
..KKK.KKKKKKKKKK.KKK....
......KGGGGGGGGK........`;

const FORMULA_B = `
....KKKKKKKKKKKKKK......
....KMMMMMMMMMMMMK......
....KHHHHHHHHHHHHK......
.......K.KKKK.K.........
.......KKMPPMKK.........
......KBBBBBBBBK........
..KKK.KBBMMMMBBK.KKK....
.KTTTKBBBRRRRBBBKTTTK...
.KTTTK.KDDDDDDK.KTTTK...
.KTTTK..KCCCCK..KTTTK...
..KKK....KKKK....KKK....`;

// 7: Utility Pickup Truck (cab + open cargo bed)
const PICKUP_R = `
...........KKKK.........
..........KMPPMK........
.........KKKKKKKK.......
........KHHHHWWWWK......
..KKKKKKHBBBBWSSWBK.....
..KCCCCCKBBBBBBBBBBK....
..KCCCCCKBBBBBBBBBBYK...
..KMMMMMMMMMMMMMMMMYK...
..KBBBBBBBBBBBBBBBBBK...
..KDDDDDDDDDDDDDDDDDK...
...KKKTTKDDDDDDKTTKKK...
....KTTGTK....KTTGTK....
.....KTTK......KTTK.....
......KK........KK......`;

const PICKUP_F = `
.........KKKK...........
........KMPPMK..........
......KKKKKKKKKK........
.....KHHHHHHHHHHK.......
....KHBWWWWWWWWBBK......
....KBBWSSWWSSWBBK......
...KBBBBBBBBBBBBBBK.....
..KBBMMMMMMMMMMMMBBK....
..KYYKGGKGGGGKGGKYYK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
..KTTK..........KTTK....
...KK............KK.....`;

const PICKUP_B = `
.........KKKK...........
........KMPPMK..........
......KKKKKKKKKK........
.....KHHHHHHHHHHK.......
....KHBSSSSSSSSBBK......
...KKCCCCCCCCCCCCKK.....
...KCCCCCCCCCCCCCCK.....
..KBBMMMMMMMMMMMMBBK....
..KRRKBBBBBBBBBBKRRK....
..KDDDDDDDDDDDDDDDDK....
..KTTKDDDDDDDDDDKTTK....
..KTTK..........KTTK....
..KTTK..........KTTK....
...KK............KK.....`;

const VEHICLE_VIEWS: readonly [string, string, string, string][] = [
  [COUPE_R, mirrorGrid(COUPE_R), COUPE_F, COUPE_B],
  [HATCH_R, mirrorGrid(HATCH_R), HATCH_F, HATCH_B],
  [VAN_R, mirrorGrid(VAN_R), VAN_F, VAN_B],
  [HEARSE_R, mirrorGrid(HEARSE_R), HEARSE_F, HEARSE_B],
  [BUGGY_R, mirrorGrid(BUGGY_R), BUGGY_F, BUGGY_B],
  [QUAD_R, mirrorGrid(QUAD_R), QUAD_F, QUAD_B],
  [FORMULA_R, mirrorGrid(FORMULA_R), FORMULA_F, FORMULA_B],
  [PICKUP_R, mirrorGrid(PICKUP_R), PICKUP_F, PICKUP_B],
];

export function createFeatureAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 24;
  return makeNearestCanvasTexture(cell * VEHICLE_TYPE_COUNT, cell * 4, (ctx) => {
    for (let t = 0; t < VEHICLE_VIEWS.length; t++) {
      const pal = getVehicleTypePalette(t, isNight);
      const views = VEHICLE_VIEWS[t];
      for (let dir = 0; dir < 4; dir++) {
        const rowCount = views[dir].trim().split("\n").length;
        // Bottom-align every vehicle right onto row 23 so tires sit directly on the road!
        stampPixelGrid(ctx, views[dir], pal, t * cell, dir * cell + (cell - rowCount));
      }
    }
  });
}

/* ==================== 16x16 ACTIVITY POPUPS (64x16) ==================== */

const POPUP_GRIDS: readonly string[] = [
  `....KKKKKKKK....
..KKHHHHHHHHKK..
.KHHBBBBBBBBBBK.
.KHBBBBBBBBBBBK.
KHHBBBBBBBWWBBBK
KHBBBBBBBWWBBBBK
KBBBBWBBWWBBBBBK
KBBBWWBWWBBBBBBK
KBBBBWWWBBBBBBBK
KBBBBBWBBBBBBBBK
KBBBBBBBBBBDDDDK
.KBBBBBBBBDDDDK.
.KDDDDDDDDDDDDK.
..KKDDDDDDDDKK..
....KKKKKKKK....`,
  `..KKKKKKKKKKKK..
.KHHHHHHHHHHHHK.
KHHBBBBBBBBBBBBK
KHBBBBBBBBBBBBBK
KHBBWBBWBBWBBBBK
KHBBWBBWBBWBBBBK
KBBBBBBBBBBBBBBK
KBBBBBBBBBBDDDDK
.KBBBBBBBBDDDDK.
..KKKKKBBKKKKK..
....KBBBK.......
...KBBKK........
...KKK..........`,
  `......KKKK......
....KKHHHHKK....
..KKHHBBBBHHKK..
..KHBBBBBBBBHK..
.KHHBBKKKKBBHHK.
.KHBBKWWWWKBBHK.
KHBBKWSSSSWKBBHK
KHBBKWSWWWSKBBHK
KHBBKWSSSSWKBBHK
.KHBBKWWWWKBBDK.
.KBBBBKKKKBBDDK.
..KBBBBBBBBDDK..
..KKDDDDDDDDKK..
....KKDDDDKK....
......KKKK......`,
  `......KKKK......
...KKKHHHHKKK...
..KHHBBBBBBHHK..
..KHBBBBBBBBHK..
..KHBBWWWWBBHK..
..KHBBWBBWBBHK..
..KBBBWWWWBBBK..
..KBBBBBBBBBBK..
...KBBBBBBBDDK..
...KBBBBBBDDK...
....KBBBBDDK....
.....KBBDDK.....
......KDDK......
.......KK.......`,
];

export function createEventAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 16;
  const cols: readonly [string, string, string][] = isNight
    ? [
        ["#4ade80", "#bbf7d0", "#15803d"],
        ["#60a5fa", "#bfdbfe", "#1d4ed8"],
        ["#fbbf24", "#fef08a", "#b45309"],
        ["#c084fc", "#e9d5ff", "#7e22ce"],
      ]
    : [
        ["#16a34a", "#86efac", "#14532d"],
        ["#2563eb", "#93c5fd", "#1e3a8a"],
        ["#d97706", "#fde047", "#92400e"],
        ["#64748b", "#cbd5e1", "#334155"],
      ];
  return makeNearestCanvasTexture(cell * 4, cell, (ctx) => {
    for (let i = 0; i < POPUP_GRIDS.length; i++) {
      const [B, H, D] = cols[i];
      stampPixelGrid(ctx, POPUP_GRIDS[i], { K: "#0f172a", B, H, D, W: "#ffffff", S: "#cbd5e1" }, i * cell, 0);
    }
  });
}

/* ==================== 24x24 SEASONAL OVERWORLD PROPS (144x24) ==================== */

const PROP_PINE = `
...........KK...........
..........KWWK..........
.........KWWWWK.........
........KWWSSWWK........
.......KWWGGGGWWK.......
......KKGGDDDDGGKK......
.......KWWGGGGWWK.......
......KWWSSGGSSWWK......
.....KWWGGGGGGGGWWK.....
....KKGGGGDDDDGGGGKK....
.....KWWGGGGGGGGWWK.....
....KWWSSGGGGGGSSWWK....
...KWWGGGGGGGGGGGGWWK...
..KGGGGGGDDDDDDGGGGGGK..
..KDDDDDDDDDDDDDDDDDDK..
...KKKKKKKKKKKKKKKKKK...
.........KTTBK..........
.........KTTBK..........
.........KTTBK..........
........KKTTBKK.........
........KKKKKKK.........`;

// Shared canopy silhouette for both Spring Blossom Oak and Autumn Fiery Maple!
const PROP_CANOPY_TREE = `
.......KKKKKKKKKK.......
.....KKHHHHHHHHHHKK.....
....KHHHPPPGGGGHHHHK....
...KHHGGGGGGGGGGPPGHK...
..KHHGGHHHHHHHHGGGGGHK..
..KHGGGGGGGGGGGGGGGGGK..
.KHHGPPGGGGGGGGGGHGGGHK.
.KHGGGGGGDDDDGGGGGGGGDK.
.KGGGGGGDDDDDDGGGGGGDDK.
.KGGGGGGGGGGGGGGPPPDDDK.
..KGGGDDDDGGGGGGDDDDDK..
..KDDDDDDDDDDDDDDDDDDK..
...KKDDDDDDDDDDDDDDKK...
.....KKKKKTTTTKKKKK.....
........KTTTTBBK........
........KTTTTBBK........
........KTTTTBBK........
.......KTTTTTBBBK.......
......KKKTTTTBBBKK......
......KKKKKKKKKKKK......`;

const PROP_CACTUS = `
..........KKKK..........
.........KYYYYK.........
..........KKKK..........
.........KHHGGK.........
...KKK..KHHGGGDK........
..KHHGK.KHGGGGDK..KKK...
..KHGGK.KHGGGGDK.KHHGK..
..KHGGK.KHGGGGDK.KHGGK..
..KHGGKKKHGGGGDK.KHGGK..
..KGGGGGKHGGGGDKKHGGDK..
...KGGGGGGGGGDDGGGGDK...
....KKKKKHGGGGDKKKKK....
........KHGGGGDK........
........KHGGGGDK........
........KHGGGGDK........
........KHGGGGDK........
........KHGGGGDK........
........KGGGGDDK........
.......KKGGGGDDKK.......
.......KKKKKKKKKK.......`;

const PROP_COTTAGE = `
...............KKK......
..............KSSK......
..........KKKKKSSK......
........KKRRRRRSSK......
......KKRRRRRRRRRK......
....KKRRRRRRHRRRRRKK....
..KKRRRRRRRRHRRRRRRRKK..
.KRRRRRRRRRRRRRRRRRRRRK.
KDDDDDDDDDDDDDDDDDDDDDDK
.KKKKKKKKKKKKKKKKKKKKKK.
..KWWWWWWWWWWWWWWWWWWK..
..KWKKKKWWTTTTWWKKKKWK..
..KWKYYKWWTTTTWWKYYKWK..
..KWKYYKWWTTBTWWKYYKWK..
..KWKKKKWWTTTTWWKKKKWK..
..KWWWWWWWTTTTWWWWWWWK..
..KWWWWWWWTTTTWWWWWWWK..
..KSSSSSSSTTTTSSSSSSSK..
..KKKKKKKKKKKKKKKKKKKK..`;

const PROP_TURRET = `
...........KRRRRKK......
...........KRRRRRK......
...........KRRRRKK......
...........K............
....KKK..KKKKK..KKK.....
....KHK..KHHHK..KHK.....
....KHK..KHHHK..KHK.....
....KHHKKKHHHKKKHHK.....
....KHHHHHHHHHHHHHK.....
....KSSSSSSSSSSSSSK.....
.....KSSSDDDDDSSSK......
.....KSSSKKKKKSSSK......
.....KSSSKYYYKSSSK......
.....KSSSKYYYKSSSK......
.....KSSSKKKKKSSSK......
.....KSSSDDDDDSSSK......
....KSSSSSDDDSSSSSK.....
....KSSSSSSSSSSSSSK.....
....KDDDDDDDDDDDDDK.....
...KKKKKKKKKKKKKKKKK....`;

export function createOverworldPropsAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 24;
  const K = isNight ? "#0a0e18" : "#1a2233";
  const entries: readonly [string, Record<string, string>, number][] = [
    [
      PROP_PINE,
      isNight
        ? { K, W: "#9cb8d9", S: "#6c8db5", G: "#2a5256", D: "#1a383e", T: "#5c4234", B: "#3c2a22" }
        : { K, W: "#f4f9ff", S: "#c4daee", G: "#2e7359", D: "#1d5240", T: "#7a5136", B: "#523420" },
      2,
    ],
    [
      PROP_CANOPY_TREE,
      isNight
        ? { K, H: "#458867", G: "#2e684f", D: "#1e4738", P: "#d88cb4", T: "#6b4a33", B: "#462f20" }
        : { K, H: "#80cc5e", G: "#4ea346", D: "#2f7833", P: "#f9a8d4", T: "#8c5b37", B: "#5c3920" },
      2,
    ],
    [
      PROP_CACTUS,
      isNight
        ? { K, H: "#4b9c6e", G: "#327551", D: "#205238", Y: "#fbbf24" }
        : { K, H: "#6cc268", G: "#3f9648", D: "#266b33", Y: "#facc15" },
      2,
    ],
    [
      PROP_CANOPY_TREE,
      isNight
        ? { K, H: "#d98842", G: "#b55233", D: "#7c2d25", P: "#f2be54", T: "#5c3c2b", B: "#3a2419" }
        : { K, H: "#f59e0b", G: "#dc5a28", D: "#9f2a1d", P: "#fde047", T: "#7a4c2d", B: "#51301b" },
      2,
    ],
    [
      PROP_COTTAGE,
      isNight
        ? {
            K,
            R: "#8c3535",
            H: "#b54a4a",
            D: "#5c2020",
            W: "#666b7d",
            S: "#494d5c",
            T: "#5c3c24",
            B: "#3b2415",
            Y: "#fde047",
          }
        : {
            K,
            R: "#c94238",
            H: "#ef6b5b",
            D: "#8f2720",
            W: "#f3ebd8",
            S: "#c4bba6",
            T: "#8a5632",
            B: "#5c371e",
            Y: "#93c5fd",
          },
      3,
    ],
    [
      PROP_TURRET,
      isNight
        ? { K, H: "#68748f", S: "#4c566e", D: "#32394c", R: "#ef4444", Y: "#fde047" }
        : { K, H: "#e2e8f0", S: "#cbd5e1", D: "#94a3b8", R: "#dc2626", Y: "#334155" },
      2,
    ],
  ];
  return makeNearestCanvasTexture(cell * 6, cell, (ctx) => {
    for (let i = 0; i < entries.length; i++) {
      stampPixelGrid(ctx, entries[i][0], entries[i][1], i * cell, entries[i][2]);
    }
  });
}

/* ==================== 16x16 CURSOR ARROW & SAILBOAT ==================== */

const CURSOR_GRID = `
.....KKKKKK.....
....KYYYYYYK....
....KYFFFFYK....
....KYYYYYYK....
....KYYYYYYK....
.KKKKYYYYYYKKKK.
KYYYYYYYYYYYYYYK
.KYFFFFYYYYYYDK.
..KYYYYYYYYYDK..
...KYYYYYYYDK...
....KYYYYYDK....
.....KYYYDK.....
......KYDK......
.......KK.......`;

export function createSpotlightCursorTexture(): THREE.CanvasTexture {
  return makeNearestCanvasTexture(16, 16, (ctx) => {
    stampPixelGrid(ctx, CURSOR_GRID, { K: "#0f172a", Y: "#facc15", F: "#fef9c3", D: "#ca8a04" }, 0, 1);
  });
}

const SAILBOAT_GRID = `
.......KRRR.....
.......KRR......
.......K........
.......KWK......
.......KWWK.....
.......KWWWK....
.......KWWWWK...
.......KWWWWWK..
.......KWWWWWWK.
.......K........
..KKKKKKKKKKKK..
..KBBBBBBBBBBK..
...KDDDDDDDDK...
....KKKKKKKK....
..FF..FF..FF....`;

export function createSailboatTexture(isNight: boolean): THREE.CanvasTexture {
  return makeNearestCanvasTexture(16, 16, (ctx) => {
    stampPixelGrid(
      ctx,
      SAILBOAT_GRID,
      isNight
        ? { K: "#0b101d", R: "#ef4444", W: "#cbd5e1", B: "#8a5a36", D: "#5c3920", F: "#7bc4de" }
        : { K: "#1e293b", R: "#dc2626", W: "#fffdf5", B: "#b56e3b", D: "#7c4723", F: "#e6f7ff" },
      0,
      0,
    );
  });
}

/* ==================== COMPACT 512x128 SKY & 512x32 PIXEL CLOUD RING (4x LESS VRAM) ==================== */

function lerpRgb(hexA: number, hexB: number, t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(((hexA >>> 16) & 0xff) * (1 - c) + ((hexB >>> 16) & 0xff) * c);
  const g = Math.round(((hexA >>> 8) & 0xff) * (1 - c) + ((hexB >>> 8) & 0xff) * c);
  const b = Math.round((hexA & 0xff) * (1 - c) + (hexB & 0xff) * c);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function horizonPalAt(x: number, w: number, isNight: boolean): { rim: string; light: string; shade: string } {
  const u = x / w;
  const stops: readonly [number, number, number, number][] = isNight
    ? [
        [0.0, 0x527099, 0x314569, 0x202e4a],
        [0.25, 0x3b695e, 0x24453f, 0x18302d],
        [0.5, 0x5c436b, 0x3d2c4f, 0x2a1d38],
        [0.75, 0x6b404d, 0x472838, 0x301b27],
        [1.0, 0x527099, 0x314569, 0x202e4a],
      ]
    : [
        [0.0, 0x6a86a3, 0xa2bcd6, 0x7e9ab5],
        [0.25, 0x4b8540, 0x76b85e, 0x589647],
        [0.5, 0xa67c44, 0xdcb872, 0xba924e],
        [0.75, 0x945934, 0xcf8c50, 0xad6b38],
        [1.0, 0x6a86a3, 0xa2bcd6, 0x7e9ab5],
      ];
  let idx = 0;
  while (idx < stops.length - 2 && u > stops[idx + 1][0]) idx++;
  const [u0, r0, l0, s0] = stops[idx];
  const [u1, r1, l1, s1] = stops[idx + 1];
  const t = (u - u0) / Math.max(0.001, u1 - u0);
  return { rim: lerpRgb(r0, r1, t), light: lerpRgb(l0, l1, t), shade: lerpRgb(s0, s1, t) };
}

function paintSkyBandsAndStars(ctx: CanvasRenderingContext2D, w: number, h: number, isNight: boolean): void {
  const bands = isNight
    ? ["#0b101d", "#0f1629", "#131e36", "#182745", "#1e3154", "#243b63"]
    : ["#6baee2", "#82bfea", "#9ad0f2", "#b4dff7", "#cdebf9", "#e2f3fa"];
  const bandH = Math.ceil(h / bands.length);
  for (let i = 0; i < bands.length; i++) {
    ctx.fillStyle = bands[i];
    ctx.fillRect(0, i * bandH, w, bandH);
    if (i === 0) continue;
    ctx.fillStyle = bands[i - 1];
    for (let x = 0; x < w; x += 4) {
      ctx.fillRect(x, i * bandH, 2, 1);
      ctx.fillRect(x + 2, i * bandH + 1, 2, 1);
    }
  }
  if (!isNight) return;
  ctx.fillStyle = "#e2e8f0";
  for (let i = 0; i < 48; i++) {
    const sz = i % 7 === 0 ? 2 : 1;
    ctx.fillRect((i * 137 + 17) % (w - 4), (i * 29 + 7) % 60, sz, sz);
  }
  ctx.fillStyle = "#fef08a";
  ctx.fillRect(415, 13, 11, 11);
  ctx.fillStyle = bands[0];
  ctx.fillRect(419, 12, 9, 9);
}

function paintSkyRidges(ctx: CanvasRenderingContext2D, w: number, h: number, isNight: boolean): void {
  const farCol = isNight ? "#1a253d" : "#9dc6e3";
  const farHi = isNight ? "#243252" : "#bad9ee";
  const capCol = isNight ? "#7d9bc7" : "#f5faff";
  const capShade = isNight ? "#4f688f" : "#d0e1f0";
  const evalRidge = (px: number) => {
    const a = ((((px % w) + w) % w) / w) * Math.PI * 2;
    return Math.max(
      10,
      18 +
        Math.sin(a * 3 + 0.4) * 6.5 +
        Math.cos(a * 5 - 0.8) * 4.2 +
        Math.sin(a * 8 + 1.2) * 2.5 +
        Math.cos(a * 2) * 3.5,
    );
  };

  for (let x = 0; x < w; x += 2) {
    const a = (x / w) * Math.PI * 2;
    const fh = Math.round((24 + Math.sin(a * 4 + 0.6) * 7 + Math.cos(a * 7) * 3.5) * 0.72);
    ctx.fillStyle = farHi;
    ctx.fillRect(x, h - fh, 2, 2);
    ctx.fillStyle = farCol;
    ctx.fillRect(x, h - fh + 2, 2, fh - 2);
  }
  for (let x = 0; x < w; x += 2) {
    const rawH = evalRidge(x);
    const rh = Math.round(rawH * 0.72);
    const topY = h - rh;
    const pal = horizonPalAt(x, w, isNight);
    const sunlit = evalRidge(x + 2) - evalRidge(x - 2) >= -0.2;
    const u = x / w;
    const capH = (u < 0.14 || u > 0.86) && rawH > 22 ? Math.max(3, Math.round((rh - 12) * 0.5)) : 0;
    ctx.fillStyle = pal.rim;
    ctx.fillRect(x, topY, 2, 1);
    if (capH > 0) {
      ctx.fillStyle = sunlit ? capCol : capShade;
      ctx.fillRect(x, topY + 1, 2, capH);
    }
    ctx.fillStyle = sunlit ? pal.light : pal.shade;
    ctx.fillRect(x, topY + 1 + capH, 2, Math.max(0, rh - 1 - capH));
  }
  ctx.fillStyle = isNight ? "#0f1f38" : "#2a66ad";
  ctx.fillRect(0, h - 5, w, 5);
}

export function createSnesSkyTexture(isNight: boolean): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  return makeNearestCanvasTexture(
    w,
    h,
    (ctx) => {
      paintSkyBandsAndStars(ctx, w, h, isNight);
      paintSkyRidges(ctx, w, h, isNight);
    },
    3,
  );
}

const CLOUD_GRIDS: readonly string[] = [
  `..........KKKKKK................
........KKWWWWWWKK..............
.......KWWWWWWWWWWK...KKKK......
......KWWWWWWWWWWWWKKKWWWWKK....
....KKWWWWWWWWWWWWWWWWWWWWWWK...
..KKWWWWWWWWWWWWWWWWWWWWWWWWWK..
.KWWWWWWWWWWWWWWWWWWWWWWWWWWWWK.
KWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWK
KSSWWWWWWWWWWWWWWWWWWWWWWWWWWSSK
.KSSSSWWWWWWWWWWWWWWWWWWWWSSSSK.
..KKSSSSSSSSSSSSSSSSSSSSSSSSKK..
....KKKKKKKKKKKKKKKKKKKKKKKK....`,
  `..............KKKKKK............
...........KKKWWWWWWKKK.........
.........KKWWWWWWWWWWWWKK.......
......KKKWWWWWWWWWWWWWWWWK......
....KKWWWWWWWWWWWWWWWWWWWWKK....
...KWWWWWWWWWWWWWWWWWWWWWWWWK...
..KSSWWWWWWWWWWWWWWWWWWWWWWSSK..
...KKSSSSSSSSSSSSSSSSSSSSSSKK...
.....KKKKKKKKKKKKKKKKKKKKKK.....`,
];

export function createPixelCloudRingTexture(isNight: boolean): THREE.CanvasTexture {
  const pal = isNight ? { K: "#121724", W: "#333f59", S: "#222b40" } : { K: "#5b7899", W: "#ffffff", S: "#d8ebfa" };
  return makeNearestCanvasTexture(
    512,
    32,
    (ctx) => {
      const spots: readonly [number, number, number][] = [
        [16, 6, 0],
        [136, 14, 1],
        [264, 5, 0],
        [394, 13, 1],
      ];
      for (const [cx, cy, idx] of spots) {
        stampPixelGrid(ctx, CLOUD_GRIDS[idx], pal, cx, cy);
      }
    },
    3,
  );
}

/* ==================== LIFECYCLE-MANAGED WEBAUDIO RETRO SFX ==================== */

export type RetroSfxKind =
  | "jump"
  | "clear"
  | "bonk"
  | "start"
  | "light"
  | "go"
  | "milestone"
  | "express"
  | "lane"
  | "gear"
  | "finish"
  | "rev"
  | "ot"
  | "overtake"
  | "removal"
  | "select"
  | "cam"
  | "turbo"
  | "lap"
  | "duck";

export type EngineMode = "race" | "grid" | "dino";

function playNoteSequence(
  ctx: AudioContext,
  wave: OscillatorType,
  notes: readonly [number, number][],
  peakGain: number,
  tailSec: number,
): void {
  const now = ctx.currentTime;
  const startOffset = notes[0]?.[0] ?? 0;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = wave;
  osc.connect(gain);
  gain.connect(ctx.destination);
  for (const [offsetSec, freq] of notes) {
    osc.frequency.setValueAtTime(freq, now + offsetSec);
  }
  const endOffset = notes[notes.length - 1][0] + tailSec;
  gain.gain.setValueAtTime(0.0001, now + startOffset);
  gain.gain.linearRampToValueAtTime(peakGain, now + startOffset + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + endOffset);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(now + startOffset);
  osc.stop(now + endOffset + 0.02);
}

interface SequenceSpec {
  wave: OscillatorType;
  notes: readonly [number, number][];
  gain: number;
  tail: number;
}

const SEQUENCE_SFX: Partial<Record<RetroSfxKind, SequenceSpec>> = {
  milestone: {
    wave: "triangle",
    notes: [
      [0, 523.25],
      [0.065, 659.25],
      [0.13, 783.99],
    ],
    gain: 0.052,
    tail: 0.14,
  },
  express: {
    wave: "triangle",
    notes: [
      [0, 523.25],
      [0.055, 659.25],
      [0.11, 783.99],
      [0.165, 1046.5],
    ],
    gain: 0.062,
    tail: 0.2,
  },
  finish: {
    wave: "triangle",
    notes: [
      [0, 523.25],
      [0.08, 659.25],
      [0.16, 783.99],
      [0.25, 1046.5],
    ],
    gain: 0.064,
    tail: 0.3,
  },
  lane: {
    wave: "sine",
    notes: [
      [0, 349.23],
      [0.032, 440],
    ],
    gain: 0.024,
    tail: 0.06,
  },
  ot: {
    wave: "sine",
    notes: [
      [0, 587.33],
      [0.04, 783.99],
      [0.08, 987.77],
    ],
    gain: 0.026,
    tail: 0.09,
  },
  removal: {
    wave: "triangle",
    notes: [
      [0.14, 293.66],
      [0.25, 220],
    ],
    gain: 0.046,
    tail: 0.2,
  },
  gear: {
    wave: "triangle",
    notes: [
      [0, 240],
      [0.025, 340],
    ],
    gain: 0.038,
    tail: 0.05,
  },
  select: {
    wave: "square",
    notes: [
      [0, 620],
      [0.025, 880],
    ],
    gain: 0.03,
    tail: 0.05,
  },
  cam: {
    wave: "triangle",
    notes: [
      [0, 480],
      [0.022, 360],
    ],
    gain: 0.028,
    tail: 0.045,
  },
  start: {
    wave: "square",
    notes: [
      [0, 440],
      [0.06, 554.37],
      [0.12, 659.25],
    ],
    gain: 0.062,
    tail: 0.14,
  },
  clear: {
    wave: "square",
    notes: [
      [0, 587.33],
      [0.055, 880],
    ],
    gain: 0.06,
    tail: 0.12,
  },
  turbo: {
    wave: "square",
    notes: [
      [0, 523.25],
      [0.045, 659.25],
      [0.09, 783.99],
      [0.135, 1046.5],
      [0.18, 1318.5],
    ],
    gain: 0.064,
    tail: 0.16,
  },
  lap: {
    wave: "square",
    notes: [
      [0, 587.33],
      [0.06, 739.99],
      [0.12, 880],
      [0.19, 1174.66],
    ],
    gain: 0.066,
    tail: 0.22,
  },
  light: {
    wave: "square",
    notes: [[0, 392]],
    gain: 0.052,
    tail: 0.14,
  },
  go: {
    wave: "square",
    notes: [
      [0, 784],
      [0.075, 1046.5],
    ],
    gain: 0.068,
    tail: 0.22,
  },
};

function playSweepTone(
  ctx: AudioContext,
  wave: OscillatorType,
  f0: number,
  f1: number,
  peakGain: number,
  rampSec: number,
  durSec: number,
): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = wave;
  osc.frequency.setValueAtTime(f0, now);
  osc.frequency.exponentialRampToValueAtTime(f1, now + rampSec);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(now);
  osc.stop(now + durSec + 0.02);
}

interface EngineVoiceNodes {
  oscMain: OscillatorNode;
  oscSub: OscillatorNode;
  oscPack: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  subGain: GainNode;
  packGain: GainNode;
}

const GEAR_BASE_HZ = [76, 98, 128] as const;
const GEAR_FILTER_HZ = [360, 500, 680] as const;
const THROTTLE_MS: Partial<Record<RetroSfxKind, number>> = {
  lane: 850,
  ot: 1600,
  overtake: 1300,
  duck: 240,
};

export class RetroSfx {
  private ctx: AudioContext | null = null;
  private engine: EngineVoiceNodes | null = null;
  private engineRunning = false;
  private engineShiftDip = 0;
  private engineRevKick = 0;
  private readonly lastPlayedMs = new Map<RetroSfxKind, number>();
  private unlocked = false;
  muted = false;

  /** Unlocks/resumes WebAudio strictly from a real user gesture (pointerdown/keydown/click). */
  unlock(): void {
    if (typeof window === "undefined") return;
    this.unlocked = true;
    try {
      this.ctx ??= new AudioContext();
      if ((this.ctx.state as string) !== "running") {
        void this.ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore WebAudio restrictions in headless/restricted environments
    }
  }

  suspend(): void {
    this.stopEngine();
    if (this.ctx && (this.ctx.state as string) === "running") {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resumeIfUnlocked(): void {
    if (!this.unlocked || this.muted || !this.ctx) return;
    if ((this.ctx.state as string) !== "running") {
      void this.ctx.resume().catch(() => {});
    }
  }

  close(): void {
    this.disposeEngine();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.unlocked = false;
  }

  private ensureEngine(ctx: AudioContext): EngineVoiceNodes {
    if (this.engine) return this.engine;
    const oscMain = ctx.createOscillator();
    const oscSub = ctx.createOscillator();
    const oscPack = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const subGain = ctx.createGain();
    const packGain = ctx.createGain();
    const gain = ctx.createGain();

    oscMain.type = "sawtooth";
    oscSub.type = "triangle";
    oscPack.type = "square";
    oscMain.frequency.value = GEAR_BASE_HZ[1];
    oscSub.frequency.value = GEAR_BASE_HZ[1] * 0.5;
    oscPack.frequency.value = GEAR_BASE_HZ[1] * 1.25;

    filter.type = "lowpass";
    filter.frequency.value = GEAR_FILTER_HZ[1];
    filter.Q.value = 2.6;

    subGain.gain.value = 0.62;
    packGain.gain.value = 0.24;
    gain.gain.value = 0.0001;

    oscMain.connect(filter);
    oscSub.connect(subGain);
    subGain.connect(filter);
    oscPack.connect(packGain);
    packGain.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    oscMain.start();
    oscSub.start();
    oscPack.start();

    this.engine = { oscMain, oscSub, oscPack, filter, gain, subGain, packGain };
    return this.engine;
  }

  private disposeEngine(): void {
    if (!this.engine) return;
    try {
      this.engine.oscMain.stop();
      this.engine.oscSub.stop();
      this.engine.oscPack.stop();
      this.engine.oscMain.disconnect();
      this.engine.oscSub.disconnect();
      this.engine.oscPack.disconnect();
      this.engine.subGain.disconnect();
      this.engine.packGain.disconnect();
      this.engine.filter.disconnect();
      this.engine.gain.disconnect();
    } catch {
      // Ignore already-stopped nodes
    }
    this.engine = null;
    this.engineRunning = false;
  }

  /** Smoothly modulates the 3-voice retro racing engine across grid idle, race pack, and Dino runs. */
  updateEngine(
    active: boolean,
    dt: number,
    elapsedSec: number,
    gearIdx: number,
    packIntensity: number,
    isExpressEra: boolean,
    mode: EngineMode = "race",
    lapSpeedMult = 1,
  ): void {
    if (!active || this.muted || !this.unlocked || !this.ctx || typeof window === "undefined") {
      this.stopEngine();
      return;
    }
    try {
      const ctx = this.ctx;
      if ((ctx.state as string) !== "running") return;
      const eng = this.ensureEngine(ctx);
      this.engineRunning = true;
      this.engineShiftDip = Math.max(0, this.engineShiftDip - dt * 3.6);
      this.engineRevKick = Math.max(0, this.engineRevKick - dt * 2.8);

      const g = Math.max(0, Math.min(2, gearIdx));
      const baseHz = GEAR_BASE_HZ[g];
      const baseCut = GEAR_FILTER_HZ[g];
      const clampedIntensity = Math.max(0, Math.min(1, packIntensity));
      const expressBoost = isExpressEra ? 1.14 : 1.0;
      const dinoBoost = mode === "dino" ? 0.96 + Math.min(0.45, (lapSpeedMult - 1) * 0.65) : 1.0;

      let mainHz: number;
      let packRatio: number;
      let packLevel: number;
      let cutHz: number;
      let targetVol: number;

      if (mode === "grid") {
        // Throaty starting-grid idle with periodic throttle blips
        const idlePulse = Math.sin(elapsedSec * 9.5) * 0.035 + Math.sin(elapsedSec * 2.4) * 0.06;
        mainHz = baseHz * (0.64 + idlePulse + this.engineRevKick * 0.42);
        packRatio = 1.19 + Math.sin(elapsedSec * 1.7) * 0.04;
        packLevel = 0.16 + this.engineRevKick * 0.14;
        cutHz = baseCut * (0.6 + this.engineRevKick * 0.65);
        targetVol = 0.038 + this.engineRevKick * 0.026;
      } else {
        // Virtual gear-climb ramps + corner lift-offs + peloton passing swells
        const climbRate = 0.24 + g * 0.08 + (isExpressEra ? 0.05 : 0);
        const gearCycle = (elapsedSec * climbRate) % 1;
        // Smooth upshift drop at the end of each climb cycle
        const upshiftDrop = gearCycle > 0.9 ? (gearCycle - 0.9) * 1.9 : 0;
        const revRamp = (gearCycle * 0.26 - upshiftDrop) * (mode === "dino" ? 0.72 : 1.0);
        const cornerMod = Math.sin(elapsedSec * 0.68) * 0.12 + Math.sin(elapsedSec * 1.85 + 1.1) * 0.06;
        const flutter = Math.sin(elapsedSec * 15.2) * 0.022;
        const activityLift = clampedIntensity * 0.16;
        const shiftFactor = 1 - this.engineShiftDip * 0.22 + this.engineRevKick * 0.24;

        mainHz = baseHz * expressBoost * dinoBoost * (1 + revRamp + cornerMod + activityLift + flutter) * shiftFactor;
        // Secondary pack car sweeps through passing Doppler intervals
        const passWave = 0.5 + 0.5 * Math.sin(elapsedSec * 0.92 + 0.4);
        packRatio = 1.16 + passWave * 0.24 + Math.sin(elapsedSec * 3.1) * 0.03;
        packLevel = 0.14 + passWave * (0.16 + clampedIntensity * 0.12);
        cutHz =
          baseCut * expressBoost * dinoBoost * (1 + revRamp * 1.4 + cornerMod * 1.1 + activityLift * 1.2) * shiftFactor;
        targetVol = (0.048 + clampedIntensity * 0.022 + passWave * 0.008) * (1 - this.engineShiftDip * 0.28);
      }

      const subHz = mainHz * (0.495 + Math.sin(elapsedSec * 2.1) * 0.014);
      const now = ctx.currentTime;
      eng.oscMain.frequency.setTargetAtTime(Math.max(42, mainHz), now, 0.05);
      eng.oscSub.frequency.setTargetAtTime(Math.max(24, subHz), now, 0.05);
      eng.oscPack.frequency.setTargetAtTime(Math.max(54, mainHz * packRatio), now, 0.065);
      eng.packGain.gain.setTargetAtTime(packLevel, now, 0.07);
      eng.filter.frequency.setTargetAtTime(Math.max(170, cutHz), now, 0.06);
      eng.gain.gain.setTargetAtTime(targetVol, now, 0.07);
    } catch {
      // Ignore WebAudio restrictions in headless/muted environments
    }
  }

  stopEngine(): void {
    if (!this.engineRunning || !this.engine || !this.ctx) return;
    this.engineRunning = false;
    try {
      const now = this.ctx.currentTime;
      this.engine.gain.gain.cancelScheduledValues(now);
      this.engine.gain.gain.setTargetAtTime(0.0001, now, 0.04);
    } catch {
      // Ignore closed context
    }
  }

  play(kind: RetroSfxKind, fromUserGesture = false): void {
    if (this.muted || typeof window === "undefined") return;
    if (kind === "gear") this.engineShiftDip = 1.0;
    if (kind === "rev" || kind === "go" || kind === "overtake") this.engineRevKick = 1.0;

    const minGap = THROTTLE_MS[kind];
    if (minGap !== undefined) {
      const nowMs = performance.now();
      const prev = this.lastPlayedMs.get(kind) ?? -1e9;
      if (nowMs - prev < minGap) return;
      this.lastPlayedMs.set(kind, nowMs);
    }

    if (fromUserGesture) this.unlock();
    if (!this.ctx) return;
    try {
      const ctx = this.ctx;
      if ((ctx.state as string) !== "running") {
        // Drop non-gesture ambient sounds silently so they never spam warnings or burst on first click
        if (!fromUserGesture) return;
        const queuedAt = performance.now();
        void ctx
          .resume()
          .then(() => {
            if (this.muted || (ctx.state as string) !== "running" || performance.now() - queuedAt > 250) return;
            this.triggerTone(ctx, kind);
          })
          .catch(() => {});
        return;
      }
      this.triggerTone(ctx, kind);
    } catch {
      // Ignore WebAudio restrictions in headless/muted environments
    }
  }

  private triggerTone(ctx: AudioContext, kind: RetroSfxKind): void {
    const seq = SEQUENCE_SFX[kind];
    if (seq) {
      playNoteSequence(ctx, seq.wave, seq.notes, seq.gain, seq.tail);
      return;
    }
    if (kind === "jump") {
      playSweepTone(ctx, "square", 320, 680, 0.068, 0.09, 0.11);
    } else if (kind === "duck") {
      playSweepTone(ctx, "triangle", 420, 170, 0.044, 0.07, 0.085);
    } else if (kind === "overtake") {
      playSweepTone(ctx, "sawtooth", 210, 520, 0.028, 0.13, 0.16);
    } else if (kind === "rev") {
      playSweepTone(ctx, "sawtooth", 92, 215, 0.048, 0.12, 0.18);
    } else {
      playSweepTone(ctx, "sawtooth", 190, 68, 0.084, 0.22, 0.24);
    }
  }
}
