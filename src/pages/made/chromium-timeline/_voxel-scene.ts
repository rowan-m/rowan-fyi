/**
 * Three.js Voxel Subway Diorama Scene Engine for Chromium Transit.
 * - Minimal WebGL draw calls (~6 total): faint railway lines, static diorama voxels (stations/cacti/clouds),
 *   GPU-animated voxel trains, GPU-animated bubbling event cubes, GPU adoption towers, and GPU Voxel Dino.
 * - Isometric tilt-shift 3D diorama camera with OrbitControls + smooth Flat Top-Down mode toggle.
 * - Zero per-frame JS array mutations or allocations; sub-millisecond plane-projection hit-testing.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3 } from "./_data";
import {
  DINO_RAIL_Z,
  HALF_SPAN_X,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  buildSpotlightWaypoints,
  dayToWorldX,
  evaluateTrainWorldPos,
  type MilestoneStation,
  type PackedFeatureLayout,
  type TransitWorldLayout,
} from "./_transit-layout";
import {
  buildEventColorUniforms,
  buildStageColorUniforms,
  createGpuAdoptionMesh,
  createGpuBubblesMesh,
  createGpuDinoMesh,
  createGpuStationPulseMesh,
  createGpuTrainsMesh,
  createGpuWakesMesh,
  type GpuAdoptionHandle,
  type GpuBubblesHandle,
  type GpuDinoHandle,
  type GpuStationPulseHandle,
  type GpuTrainsHandle,
  type GpuWakesHandle,
} from "./_voxel-shaders";
import type { Feature } from "./_types";

const CACTUS_SMALL_GRID: readonly string[] = [
  "....##....",
  "....##....",
  ".#..##....",
  "##..##..#.",
  "##..##..##",
  "######..##",
  ".#####.##.",
  "....#####.",
  "....##....",
  "....##....",
];

const CLOUD_GRID: readonly string[] = ["....######......", "..##......##....", ".#..........###.", "###############."];

const RAIL_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.65);

interface ThemePalette {
  bg: number;
  rail: number;
  railAccent: number;
  ink: string;
  inkHex: number;
  muted: string;
  cardBg: string;
  platformHex: number;
  platformBorder: number;
  cactusHex: number;
  cloudHex: number;
  dimHex: number;
}

function getTheme(isNight: boolean): ThemePalette {
  if (isNight) {
    return {
      bg: 0x202124,
      rail: 0x45484f,
      railAccent: 0xf87171,
      ink: "#e8eaed",
      inkHex: 0xe8eaed,
      muted: "#9aa0a6",
      cardBg: "#2b2c30",
      platformHex: 0x2d3138,
      platformBorder: 0x34d399,
      cactusHex: 0x8a8f98,
      cloudHex: 0x35373d,
      dimHex: 0x3b3d42,
    };
  }
  return {
    bg: 0xf7f7f7,
    rail: 0xd0d0d0,
    railAccent: 0xe32017,
    ink: "#2b2b2b",
    inkHex: 0x535353,
    muted: "#767676",
    cardBg: "#ffffff",
    platformHex: 0xedf0ed,
    platformBorder: 0x00782a,
    cactusHex: 0x535353,
    cloudHex: 0xdedede,
    dimHex: 0xd8d8d8,
  };
}

function isWebGLAvailable(): boolean {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function computeIdealCamera(
  flat: boolean,
  aspect: number,
): { pos: [number, number, number]; target: [number, number, number] } {
  const halfFovRad = THREE.MathUtils.degToRad(14);
  const tanHalfY = Math.tan(halfFovRad);
  const tanHalfX = tanHalfY * Math.max(0.85, aspect);
  // Fit X in [-96, +84] (half-span ~95) and Z in [-42, +44] (half-span ~46) cleanly inside viewport
  const distW = 97 / tanHalfX;
  const distH = (flat ? 48 : 44) / tanHalfY;
  const dist = Math.max(distW, distH, 206);
  const target: [number, number, number] = [-6, 0, 3];
  if (flat) {
    return { pos: [-6, dist * 1.04, 3.4], target };
  }
  return { pos: [-6, dist * 0.72, 3 + dist * 0.69], target };
}

function makeSpritePlate(
  text: string,
  subtext: string | null,
  borderColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  leftSwatchColor: string | null = null,
): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const padX = leftSwatchColor ? 22 : 14;
  const fontMain = '700 22px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  const fontSub = '700 16px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

  let w = 160;
  if (ctx) {
    ctx.font = fontMain;
    w = Math.ceil(ctx.measureText(text).width) + padX + 16;
    if (subtext) {
      ctx.font = fontSub;
      w = Math.max(w, Math.ceil(ctx.measureText(subtext).width) + padX + 16);
    }
  }
  const h = subtext ? 54 : 38;
  canvas.width = Math.max(64, w);
  canvas.height = h;

  if (ctx) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    if (leftSwatchColor) {
      ctx.fillStyle = leftSwatchColor;
      ctx.fillRect(2, 2, 12, canvas.height - 4);
    }
    ctx.fillStyle = textColor;
    ctx.font = fontMain;
    ctx.textAlign = leftSwatchColor ? "left" : "center";
    ctx.textBaseline = "middle";
    const tx = leftSwatchColor ? 20 : canvas.width * 0.5;
    ctx.fillText(text, tx, subtext ? 19 : canvas.height * 0.5 + 1);
    if (subtext) {
      ctx.fillStyle = subColor;
      ctx.font = fontSub;
      ctx.fillText(subtext, tx, 40);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  const scale = 0.074;
  sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      obj.geometry.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    } else if (obj instanceof THREE.Sprite) {
      obj.material.map?.dispose();
      obj.material.dispose();
    }
  });
  group.clear();
}

interface BoxSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  hex: number;
}

function appendGridVoxels(
  specs: BoxSpec[],
  grid: readonly string[],
  originX: number,
  baseY: number,
  z: number,
  vox: number,
  depthScale: number,
  hex: number,
): void {
  const halfCols = grid[0].length * 0.5;
  for (let r = 0; r < grid.length; r++) {
    const line = grid[r];
    const vy = baseY + (grid.length - 1 - r) * vox;
    for (let c = 0; c < line.length; c++) {
      if (line.charCodeAt(c) !== 35) continue;
      specs.push({
        x: originX + (c - halfCols) * vox,
        y: vy,
        z,
        sx: vox,
        sy: vox,
        sz: vox * depthScale,
        hex,
      });
    }
  }
}

function formatStopTag(
  stage: keyof typeof STAGE_LINES,
  date: string,
  milestone: number | null,
  isFirst: boolean,
  startedBefore: boolean,
): string {
  if (isFirst) return startedBefore ? `« START ${date}` : `START ${date}`;
  if (stage === "shipped") return `LAUNCH M${milestone ?? ""} · ${date}`;
  return `${STAGE_LINES[stage].short} · ${date}`;
}

export class WebGLUnavailableError extends Error {
  constructor() {
    super("WebGL is unavailable in this browser.");
    this.name = "WebGLUnavailableError";
  }
}

export interface PickResult {
  station: MilestoneStation | null;
  feature: Feature | null;
}

export class VoxelTransitScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly staticGroup = new THREE.Group();
  private readonly labelGroup = new THREE.Group();
  private readonly spotlightGroup = new THREE.Group();
  private readonly playheadBeam: THREE.Mesh;

  private trainsHandle: GpuTrainsHandle | null = null;
  private wakesHandle: GpuWakesHandle | null = null;
  private pulseHandle: GpuStationPulseHandle | null = null;
  private bubblesHandle: GpuBubblesHandle | null = null;
  private adoptionHandle: GpuAdoptionHandle | null = null;
  private readonly dinoHandle: GpuDinoHandle;

  private layout: TransitWorldLayout | null = null;
  private isNight = false;
  private flatMode = false;
  private spotlightFeatureId: number | null = null;
  private playheadDay = 0;

  private readonly targetCamPos = new THREE.Vector3();
  private readonly targetLookAt = new THREE.Vector3();
  private camLerpActive = false;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  private readonly boundContextLost: (e: Event) => void;
  private readonly boundContextRestored: () => void;
  private contextLost = false;
  private dirty = true;

  constructor(container: HTMLElement) {
    this.container = container;
    const rect = container.getBoundingClientRect();
    const w = Math.max(320, rect.width || window.innerWidth);
    const h = Math.max(240, rect.height || window.innerHeight - 112);

    if (!isWebGLAvailable()) {
      throw new WebGLUnavailableError();
    }

    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: "high-performance",
        alpha: false,
      });
    } catch {
      throw new WebGLUnavailableError();
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute(
      "aria-label",
      "Interactive 3D voxel subway map of Chromium feature releases. Drag to pan or orbit, scroll to zoom, click a train or milestone station to inspect.",
    );
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pal = getTheme(false);
    this.scene.background = new THREE.Color(pal.bg);

    // Low-FOV architectural tilt-shift diorama camera sized responsively to fit all labels + stations
    const aspect = w / h;
    const ideal = computeIdealCamera(false, aspect);
    this.camera = new THREE.PerspectiveCamera(28, aspect, 1, 1200);
    this.camera.position.set(...ideal.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.minDistance = 32;
    this.controls.maxDistance = 420;
    this.controls.target.set(...ideal.target);
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.addEventListener("start", () => {
      this.camLerpActive = false;
    });
    this.controls.addEventListener("change", () => {
      this.dirty = true;
    });

    // Bright daylight architectural lighting calibrated for Three.js physically-based intensity
    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d8d8, 1.95);
    const dir = new THREE.DirectionalLight(0xffffff, 1.55);
    dir.position.set(-55, 115, 70);
    this.scene.add(hemi, dir);

    // Subtle thin vertical ground scan bar tracking the Dino playhead
    const beamGeom = new THREE.BoxGeometry(0.24, 0.14, 72);
    const beamMat = new THREE.MeshBasicMaterial({ color: pal.inkHex, transparent: true, opacity: 0.32 });
    this.playheadBeam = new THREE.Mesh(beamGeom, beamMat);
    this.playheadBeam.position.set(-HALF_SPAN_X, 0.08, 5);
    this.scene.add(this.playheadBeam);

    this.dinoHandle = createGpuDinoMesh(false);
    this.scene.add(this.dinoHandle.mesh, this.staticGroup, this.labelGroup, this.spotlightGroup);

    this.boundContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
    };
    this.boundContextRestored = () => {
      this.contextLost = false;
      this.dirty = true;
    };
    this.renderer.domElement.addEventListener("webglcontextlost", this.boundContextLost);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.boundContextRestored);
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  setLayout(layout: TransitWorldLayout): void {
    this.layout = layout;
    this.trainsHandle?.dispose();
    this.wakesHandle?.dispose();
    this.pulseHandle?.dispose();
    this.bubblesHandle?.dispose();
    this.adoptionHandle?.dispose();
    if (this.trainsHandle) this.scene.remove(this.trainsHandle.mesh);
    if (this.wakesHandle) this.scene.remove(this.wakesHandle.mesh);
    if (this.pulseHandle) this.scene.remove(this.pulseHandle.mesh);
    if (this.bubblesHandle) this.scene.remove(this.bubblesHandle.mesh);
    if (this.adoptionHandle) this.scene.remove(this.adoptionHandle.mesh);

    this.trainsHandle = createGpuTrainsMesh(layout, this.isNight);
    this.wakesHandle = createGpuWakesMesh(layout, this.isNight);
    this.pulseHandle = createGpuStationPulseMesh(layout, this.isNight);
    this.bubblesHandle = createGpuBubblesMesh(layout, this.isNight);
    this.adoptionHandle = createGpuAdoptionMesh(layout, this.isNight);

    this.scene.add(
      this.wakesHandle.mesh,
      this.trainsHandle.mesh,
      this.pulseHandle.mesh,
      this.bubblesHandle.mesh,
      this.adoptionHandle.mesh,
    );
    this.rebuildStaticDiorama();
    this.rebuildLabels();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  private buildRailLines(layout: TransitWorldLayout, pal: ThemePalette): void {
    const verts: number[] = [];
    const cols: number[] = [];
    const railCol = new THREE.Color(pal.rail);
    const expressCol = new THREE.Color(pal.railAccent);

    const pushSeg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, col: THREE.Color) => {
      verts.push(x1, y1, z1, x2, y2, z2);
      cols.push(col.r, col.g, col.b, col.r, col.g, col.b);
    };

    // Faint double-rail railway tracks for the 6 stages (very light — future rails only, never heavy blobs!)
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const z = STAGE_Z[stage];
      pushSeg(-HALF_SPAN_X - 2, 0.04, z - 0.55, HALF_SPAN_X + 2, 0.04, z - 0.55, railCol);
      pushSeg(-HALF_SPAN_X - 2, 0.04, z + 0.55, HALF_SPAN_X + 2, 0.04, z + 0.55, railCol);
    }

    // Foreground Dino desert horizon rail
    const dinoLineCol = new THREE.Color(pal.inkHex);
    pushSeg(-HALF_SPAN_X - 4, 0.06, DINO_RAIL_Z, HALF_SPAN_X + 4, 0.06, DINO_RAIL_Z, dinoLineCol);

    // Subtle vertical milestone grid lines + 45° schematic switch guide rails into Shipped stations
    let expressMarked = false;
    let expressIdx = 0;
    for (let i = 0; i < layout.stations.length; i++) {
      const st = layout.stations[i];
      const isExpressZone = st.milestone.cadenceDays <= 16 && i > 0;
      const isExpressStart = !expressMarked && isExpressZone;
      if (isExpressStart) expressMarked = true;
      const col = isExpressStart ? expressCol : railCol;

      const backZ = isExpressZone && expressIdx % 2 === 1 ? STAGE_Z.origin_trial - 11.4 : STAGE_Z.origin_trial - 6.0;
      if (isExpressZone) expressIdx++;
      pushSeg(st.x, 0.02, backZ, st.x, 0.02, DINO_RAIL_Z + 1, col);
      // Faint 45° boarding ramp guide from I2S Approved -> Shipped station
      const rampW = Math.min(7.5, Math.abs(STAGE_Z.shipped - STAGE_Z.approved) * 0.65);
      pushSeg(st.x - rampW, 0.05, STAGE_Z.approved, st.x, 0.05, STAGE_Z.shipped, railCol);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geom.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72 });
    this.staticGroup.add(new THREE.LineSegments(geom, mat));
  }

  private buildStaticVoxels(layout: TransitWorldLayout, pal: ThemePalette): void {
    // Batch ALL static diorama voxels (station platforms, cacti, clouds, line sign posts) into ONE InstancedMesh!
    const specs: BoxSpec[] = [];

    // 1. Left-end colored voxel track bumpers for the 6 Subway Lines
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const hex = this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
      specs.push({ x: -HALF_SPAN_X - 3.2, y: 0.55, z: STAGE_Z[stage], sx: 1.8, sy: 1.1, sz: 2.2, hex });
    }

    // 2. Milestone station platforms on the Shipped line + voxel cacti along the foreground Dino rail
    for (const st of layout.stations) {
      const isExpress = st.milestone.cadenceDays <= 16;
      const platW = isExpress ? 4.4 : 5.6;
      specs.push({ x: st.x, y: 0.16, z: st.z, sx: platW, sy: 0.32, sz: 7.2, hex: pal.platformHex });
      specs.push({ x: st.x, y: 0.36, z: st.z + 3.5, sx: platW, sy: 0.18, sz: 0.28, hex: pal.platformBorder });
      specs.push({ x: st.x, y: 0.36, z: st.z - 3.5, sx: platW, sy: 0.18, sz: 0.28, hex: pal.platformBorder });
      appendGridVoxels(specs, CACTUS_SMALL_GRID, st.x, 0.17, DINO_RAIL_Z, 0.34, 1.4, pal.cactusHex);
    }

    // 3. Subtle low-profile voxel clouds in the far back sky
    const cloudXs = [-56, -12, 22];
    for (let ci = 0; ci < cloudXs.length; ci++) {
      const cz = STAGE_Z.origin_trial - 15 - (ci % 2) * 2.5;
      appendGridVoxels(specs, CLOUD_GRID, cloudXs[ci], 4.5, cz, 0.62, 0.8, pal.cloudHex);
    }

    const geom = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const mesh = new THREE.InstancedMesh(geom, mat, specs.length);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let i = 0; i < specs.length; i++) {
      const b = specs[i];
      dummy.position.set(b.x, b.y, b.z);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      color.setHex(b.hex);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.staticGroup.add(mesh);
  }

  private rebuildStaticDiorama(): void {
    disposeGroup(this.staticGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);
    this.buildRailLines(this.layout, pal);
    this.buildStaticVoxels(this.layout, pal);
  }

  private rebuildLabels(): void {
    disposeGroup(this.labelGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Left-edge Tube Line nameplates
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const line = STAGE_LINES[stage];
      const col = this.isNight ? line.colorNight : line.colorDay;
      const sprite = makeSpritePlate(line.short.toUpperCase(), null, pal.ink, pal.ink, pal.muted, pal.cardBg, col);
      sprite.position.set(-HALF_SPAN_X - 9.8, 1.2, STAGE_Z[stage]);
      this.labelGroup.add(sprite);
    }

    // 2. Milestone release plates along the back edge (staggered cleanly in 2-week M153+ express zone!)
    let expressMarked = false;
    let expressIdx = 0;
    const expressBorder = this.isNight ? "#f87171" : "#e32017";
    for (let i = 0; i < this.layout.stations.length; i++) {
      const st = this.layout.stations[i];
      const isExpressZone = st.milestone.cadenceDays <= 16 && i > 0;
      const isExpressStart = !expressMarked && isExpressZone;
      if (isExpressStart) expressMarked = true;

      const border = isExpressStart ? expressBorder : pal.ink;
      const sub = formatShortMon3(st.milestone.stableMs);
      const plate = makeSpritePlate(
        `M${st.milestone.mstone}`,
        sub,
        border,
        isExpressStart ? border : pal.ink,
        pal.muted,
        pal.cardBg,
      );
      const labelZ = isExpressZone && expressIdx % 2 === 1 ? STAGE_Z.origin_trial - 11.4 : STAGE_Z.origin_trial - 6.0;
      if (isExpressZone) expressIdx++;
      plate.position.set(st.x, 1.4, labelZ);
      this.labelGroup.add(plate);

      if (isExpressStart) {
        const badge = makeSpritePlate("2-WK CADENCE →", null, expressBorder, expressBorder, pal.muted, pal.cardBg);
        badge.scale.multiplyScalar(0.78);
        badge.position.set(st.x + 12, 1.6, STAGE_Z.origin_trial - 16.5);
        this.labelGroup.add(badge);
      }

      // Compact shipped count badge right on the front edge of each Shipped station platform
      const countPlate = makeSpritePlate(
        String(st.shippedFeatures.length),
        null,
        this.isNight ? "#34d399" : "#00782a",
        pal.ink,
        pal.muted,
        pal.cardBg,
      );
      countPlate.scale.multiplyScalar(0.8);
      countPlate.position.set(st.x, 0.9, STAGE_Z.shipped + 4.9);
      this.labelGroup.add(countPlate);
    }
  }

  private stageHex(stage: keyof typeof STAGE_LINES): number {
    return this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
  }

  private stageCssColor(stage: keyof typeof STAGE_LINES): string {
    return this.isNight ? STAGE_LINES[stage].colorNight : STAGE_LINES[stage].colorDay;
  }

  private addSpotlightRoute(packed: PackedFeatureLayout, layout: TransitWorldLayout): void {
    const pal = getTheme(this.isNight);
    const { points, stops, startedBefore } = buildSpotlightWaypoints(packed, layout.startDay, layout.endDay);

    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const segMesh = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.42, 0.65),
        new THREE.MeshLambertMaterial({ color: this.stageHex(b.stage) }),
      );
      segMesh.position.set((a.x + b.x) * 0.5, 0.85, (a.z + b.z) * 0.5);
      segMesh.rotation.y = -Math.atan2(dz, dx);
      this.spotlightGroup.add(segMesh);
    }

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const sz = isLast && st.stage === "shipped" ? 1.5 : 1.0;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(sz, 2.2, sz),
        new THREE.MeshLambertMaterial({ color: this.stageHex(st.stage) }),
      );
      post.position.set(st.x, 1.3, st.z);
      this.spotlightGroup.add(post);

      if (isFirst || isLast) {
        const tag = formatStopTag(st.stage, st.date, st.milestone, isFirst, startedBefore);
        const lbl = makeSpritePlate(tag, null, this.stageCssColor(st.stage), pal.ink, pal.muted, pal.cardBg);
        lbl.scale.multiplyScalar(0.86);
        lbl.position.set(st.x, 4.4, st.z);
        this.spotlightGroup.add(lbl);
      }
    }
  }

  setSpotlight(featureId: number | null): void {
    this.spotlightFeatureId = featureId;
    disposeGroup(this.spotlightGroup);

    const packed = featureId !== null && this.layout ? this.layout.packedByFid.get(featureId) : undefined;
    const idx = packed ? packed.index : -1;
    const dim = packed ? 1 : 0;

    if (this.trainsHandle) {
      this.trainsHandle.uniforms.uSelectedIdx.value = idx;
      this.trainsHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.wakesHandle) {
      this.wakesHandle.uniforms.uSelectedIdx.value = idx;
      this.wakesHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.bubblesHandle) {
      this.bubblesHandle.uniforms.uSelectedIdx.value = idx;
      this.bubblesHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.adoptionHandle) {
      this.adoptionHandle.uniforms.uSelectedIdx.value = idx;
      this.adoptionHandle.uniforms.uDimOthers.value = dim;
    }

    if (packed && this.layout) {
      this.addSpotlightRoute(packed, this.layout);
    }

    this.dirty = true;
  }

  setNightMode(isNight: boolean): void {
    this.isNight = isNight;
    const pal = getTheme(isNight);
    this.scene.background = new THREE.Color(pal.bg);
    (this.playheadBeam.material as THREE.MeshBasicMaterial).color.setHex(pal.inkHex);
    this.dinoHandle.uniforms.uDinoColor.value.setHex(pal.inkHex);

    if (this.trainsHandle) {
      this.trainsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
      this.trainsHandle.uniforms.uDimColor.value.setHex(pal.dimHex);
    }
    if (this.wakesHandle) {
      this.wakesHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    }
    if (this.pulseHandle) {
      this.pulseHandle.uniforms.uPulseColor.value.setHex(isNight ? 0x34d399 : 0x00782a);
    }
    if (this.bubblesHandle) {
      this.bubblesHandle.uniforms.uEventColors.value = buildEventColorUniforms(isNight);
    }
    if (this.adoptionHandle) {
      this.adoptionHandle.uniforms.uTowerColor.value.setHex(isNight ? 0x6ee7b7 : 0x22c55e);
      this.adoptionHandle.uniforms.uDimColor.value.setHex(pal.dimHex);
    }

    this.rebuildStaticDiorama();
    this.rebuildLabels();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  setViewMode(flat: boolean, instant = false): void {
    this.flatMode = flat;
    const ideal = computeIdealCamera(flat, this.camera.aspect);
    this.targetLookAt.set(...ideal.target);
    this.targetCamPos.set(...ideal.pos);
    if (instant) {
      this.camera.position.copy(this.targetCamPos);
      this.controls.target.copy(this.targetLookAt);
      this.controls.update();
      this.camLerpActive = false;
    } else {
      this.camLerpActive = true;
    }
    this.dirty = true;
  }

  resetCamera(): void {
    this.setViewMode(this.flatMode);
  }

  zoomBy(factor: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const len = offset.length();
    const nextLen = Math.max(32, Math.min(420, len * factor));
    offset.setLength(nextLen);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camLerpActive = false;
    this.dirty = true;
  }

  /** Updates single GPU playhead uniform + Dino position/jump — O(1) CPU work! */
  updatePlayhead(playheadDay: number, elapsedSec: number, playing: boolean): void {
    this.playheadDay = playheadDay;
    if (this.trainsHandle) this.trainsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.wakesHandle) this.wakesHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.pulseHandle) this.pulseHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.bubblesHandle) this.bubblesHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.adoptionHandle) this.adoptionHandle.uniforms.uPlayheadDay.value = playheadDay;

    if (this.layout) {
      const px = dayToWorldX(playheadDay, this.layout.startDay, this.layout.endDay);
      this.playheadBeam.position.x = px;
      this.dinoHandle.uniforms.uDinoX.value = px;

      // Parabolic Dino jump whenever approaching a milestone cactus!
      let jumpY = 0;
      for (const st of this.layout.stations) {
        const dist = Math.abs(px - st.x);
        if (dist < 4.6) {
          const arc = Math.cos((dist / 4.6) * (Math.PI * 0.5));
          jumpY = Math.max(jumpY, arc * 4.8);
        }
      }
      this.dinoHandle.uniforms.uDinoJumpY.value = jumpY;
      let poseId = 1;
      if (playing && jumpY < 0.5) {
        poseId = Math.floor(elapsedSec * 11) % 2 === 0 ? 2 : 3;
      }
      this.dinoHandle.uniforms.uPoseId.value = poseId;
    }

    this.dirty = true;
  }

  /** Sub-millisecond plane-projection hit-testing matching GPU shader positions. */
  pickAtClientCoords(clientX: number, clientY: number): PickResult {
    if (!this.layout) return { station: null, feature: null };
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { station: null, feature: null };

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    if (!this.raycaster.ray.intersectPlane(RAIL_PLANE, this.hitPoint)) {
      return { station: null, feature: null };
    }

    const hx = this.hitPoint.x;
    const hz = this.hitPoint.z;

    // 1. Check active & docked trains first (tight precision so users can inspect individual docked trains too!)
    let bestFeat: Feature | null = null;
    let bestFeatDist = 2.6;
    for (const p of this.layout.packed) {
      const pos = evaluateTrainWorldPos(p, this.playheadDay, this.layout.startDay, this.layout.endDay);
      if (!pos.visible) continue;
      const d = Math.hypot(hx - pos.x, hz - pos.z);
      if (d < bestFeatDist) {
        bestFeatDist = d;
        bestFeat = p.feature;
      }
    }
    if (bestFeat) return { station: null, feature: bestFeat };

    // 2. Check Milestone Station platforms & front badges
    for (const st of this.layout.stations) {
      if (Math.abs(hx - st.x) < 3.4 && Math.abs(hz - (st.z + 0.8)) < 4.6) {
        return { station: st, feature: null };
      }
    }

    return { station: null, feature: null };
  }

  resize(width: number, height: number): void {
    if (width < 10 || height < 10) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.dirty = true;
  }

  render(): void {
    if (this.contextLost) return;

    if (this.camLerpActive) {
      this.camera.position.lerp(this.targetCamPos, 0.14);
      this.controls.target.lerp(this.targetLookAt, 0.14);
      if (this.camera.position.distanceTo(this.targetCamPos) < 0.25) {
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.camLerpActive = false;
      }
      this.dirty = true;
    }

    const dampingChanged = this.controls.update();
    if (!this.dirty && !dampingChanged) return;
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener("webglcontextlost", this.boundContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.boundContextRestored);
    this.controls.dispose();
    this.trainsHandle?.dispose();
    this.wakesHandle?.dispose();
    this.pulseHandle?.dispose();
    this.bubblesHandle?.dispose();
    this.adoptionHandle?.dispose();
    this.dinoHandle.dispose();
    disposeGroup(this.staticGroup);
    disposeGroup(this.labelGroup);
    disposeGroup(this.spotlightGroup);
    this.playheadBeam.geometry.dispose();
    (this.playheadBeam.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
