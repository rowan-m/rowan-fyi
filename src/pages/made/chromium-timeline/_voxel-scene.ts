/**
 * Three.js Micro Machines + Super Mario Winding Circuit Scene Engine.
 * - High-DPI winding S-curve circuit floor with slim delicate lifecycle roads & understated cadence shift
 * - Permanent thin curved past trails for active features (1 GPU draw call, zero future clutter)
 * - Stacked individual 3D feature bricks forming each Milestone pile (1 GPU draw call)
 * - Exact official Chromium T-Rex billboard trailing 16 days behind the frontier so it leaps COMPLETED piles!
 * - Supports 3D diorama camera, overhead Flat Map toggle, and winding side-scroll camera for Dino Jumper mini-game.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3 } from "./_data";
import {
  MODE7_ORIGIN_X,
  MODE7_ORIGIN_Z,
  MODE7_PLANE_D,
  MODE7_PLANE_W,
  createEventAtlasTexture,
  createFeatureAtlasTexture,
  createMode7GroundTexture,
  createPixelCloudTexture,
  createSnesSkyTexture,
  loadOfficialDinoTexture,
} from "./_snes-assets";
import {
  DINO_LAG_DAYS,
  HALF_SPAN_X,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  buildSpotlightWaypoints,
  dayToWorldX,
  dinoTrackZ,
  evaluateTrainWorldPos,
  laneWorldZ,
  type MilestoneStation,
  type PackedFeatureLayout,
  type TransitWorldLayout,
} from "./_transit-layout";
import {
  buildStageColorUniforms,
  createGpuActiveTrailsMesh,
  createGpuDinoBillboardMesh,
  createGpuFeatureSpritesMesh,
  createGpuFeatureStacksMesh,
  createGpuJumpArcsMesh,
  createGpuPopupsMesh,
  createGpuShadowsMesh,
  type GpuActiveTrailsHandle,
  type GpuDinoBillboardHandle,
  type GpuFeatureStacksHandle,
  type GpuFeaturesHandle,
  type GpuJumpArcsHandle,
  type GpuPopupsHandle,
  type GpuShadowsHandle,
} from "./_voxel-shaders";
import type { Feature } from "./_types";

const PICK_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);

interface ThemePalette {
  bg: number;
  ink: string;
  inkHex: number;
  muted: string;
  cardBg: string;
  cardInner: string;
  mesaHex: number;
  expressAccent: string;
}

function getTheme(isNight: boolean): ThemePalette {
  if (isNight) {
    return {
      bg: 0x161922,
      ink: "#e8eaed",
      inkHex: 0x94a3b8,
      muted: "#94a3b8",
      cardBg: "#222633",
      cardInner: "#343a4d",
      mesaHex: 0x262b3a,
      expressAccent: "#fca5a5",
    };
  }
  return {
    bg: 0xedf2f6,
    ink: "#1e293b",
    inkHex: 0x64748b,
    muted: "#64748b",
    cardBg: "#ffffff",
    cardInner: "#cbd5e1",
    mesaHex: 0xdfd8c7,
    expressAccent: "#b91c1c",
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
  const halfFovRad = THREE.MathUtils.degToRad(15);
  const tanHalfY = Math.tan(halfFovRad);
  const tanHalfX = tanHalfY * Math.max(0.85, aspect);
  const distW = 99 / tanHalfX;
  const distH = (flat ? 54 : 46) / tanHalfY;
  const dist = Math.max(distW, distH, 212);
  const target: [number, number, number] = [-7, 0, 2];
  if (flat) {
    return { pos: [-7, dist * 1.06, 2.5], target };
  }
  return { pos: [-7, dist * 0.6, 2 + dist * 0.8], target };
}

function makePlateSprite(
  text: string,
  subtext: string | null,
  borderColor: string,
  innerColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  leftSwatchColor: string | null = null,
): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const padX = leftSwatchColor ? 24 : 16;
  const fontMain = '700 20px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  const fontSub = '700 14px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

  let w = 128;
  if (ctx) {
    ctx.font = fontMain;
    w = Math.ceil(ctx.measureText(text).width) + padX + 16;
    if (subtext) {
      ctx.font = fontSub;
      w = Math.max(w, Math.ceil(ctx.measureText(subtext).width) + padX + 16);
    }
  }
  const h = subtext ? 50 : 36;
  canvas.width = Math.max(56, w);
  canvas.height = h;

  if (ctx) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 3.5;
    ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    ctx.strokeStyle = innerColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);

    if (leftSwatchColor) {
      ctx.fillStyle = leftSwatchColor;
      ctx.fillRect(4, 4, 10, canvas.height - 8);
    }
    ctx.fillStyle = textColor;
    ctx.font = fontMain;
    ctx.textAlign = leftSwatchColor ? "left" : "center";
    ctx.textBaseline = "middle";
    const tx = leftSwatchColor ? 20 : canvas.width * 0.5;
    ctx.fillText(text, tx, subtext ? 18 : canvas.height * 0.5 + 1);
    if (subtext) {
      ctx.fillStyle = subColor;
      ctx.font = fontSub;
      ctx.fillText(subtext, tx, 37);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  const scale = 0.068;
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

function formatStopTag(
  stage: keyof typeof STAGE_LINES,
  date: string,
  milestone: number | null,
  isFirst: boolean,
  startedBefore: boolean,
): string {
  if (isFirst) return startedBefore ? `« START ${date}` : `START ${date}`;
  if (stage === "shipped") return `SHIPPED M${milestone ?? ""} · ${date}`;
  return `${STAGE_LINES[stage].short} · ${date}`;
}

/** Resolves official Chromium T-Rex sprite frame (0=idle/jump, 1=runA, 2=runB, 3=bonk, 4=duckA, 5=duckB). */
function resolveDinoPose(
  dinoX: number,
  elapsedSec: number,
  playing: boolean,
  stations: readonly MilestoneStation[],
  manualDino?: { y: number; ducking: boolean; bonked: boolean } | null,
): { y: number; frame: number } {
  const stride = Math.floor(elapsedSec * 12) % 2;
  if (manualDino) {
    if (manualDino.bonked) return { y: manualDino.y, frame: 3 };
    if (manualDino.y > 0.35) return { y: manualDino.y, frame: 0 };
    if (manualDino.ducking) return { y: manualDino.y, frame: stride === 0 ? 4 : 5 };
    return { y: manualDino.y, frame: stride === 0 ? 1 : 2 };
  }

  // Trailing Dino leaps cleanly over every COMPLETED Milestone feature pile!
  let dinoY = 0;
  for (const st of stations) {
    if (st.shippedFeatures.length === 0) continue;
    const jumpSpan = Math.max(4.8, st.pileWidth * 1.55);
    const dist = Math.abs(dinoX - st.x);
    if (dist < jumpSpan) {
      const arc = Math.cos((dist / jumpSpan) * (Math.PI * 0.5));
      dinoY = Math.max(dinoY, arc * (st.pileHeight + 2.2));
    }
  }

  if (dinoY > 0.35) return { y: dinoY, frame: 0 };
  if (playing) return { y: dinoY, frame: stride === 0 ? 1 : 2 };
  return { y: dinoY, frame: 0 };
}

export class WebGLUnavailableError extends Error {
  constructor() {
    super("WebGL is unavailable in this browser.");
    this.name = "WebGLUnavailableError";
  }
}

export interface PickResult {
  dino: boolean;
  station: MilestoneStation | null;
  feature: Feature | null;
}

export class VoxelTransitScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly mode7Group = new THREE.Group();
  private readonly horizonGroup = new THREE.Group();
  private readonly sceneryGroup = new THREE.Group();
  private readonly labelGroup = new THREE.Group();
  private readonly spotlightGroup = new THREE.Group();
  private readonly playheadBeam: THREE.Mesh;

  private featureAtlas: THREE.CanvasTexture;
  private eventAtlas: THREE.CanvasTexture;
  private readonly dinoAtlas: THREE.Texture;
  private skyTex: THREE.CanvasTexture;
  private cloudTex: THREE.CanvasTexture;
  private mode7Tex: THREE.CanvasTexture | null = null;

  private trailsHandle: GpuActiveTrailsHandle | null = null;
  private featuresHandle: GpuFeaturesHandle | null = null;
  private shadowsHandle: GpuShadowsHandle | null = null;
  private jumpArcsHandle: GpuJumpArcsHandle | null = null;
  private stacksHandle: GpuFeatureStacksHandle | null = null;
  private popupsHandle: GpuPopupsHandle | null = null;
  private readonly dinoHandle: GpuDinoBillboardHandle;

  private layout: TransitWorldLayout | null = null;
  private isNight = false;
  private flatMode = false;
  private dinoGameActive = false;
  private spotlightFeatureId: number | null = null;
  private playheadDay = 0;
  private dinoWorldX = -HALF_SPAN_X;
  private dinoWorldY = 0;
  private dinoWorldZ = 28;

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
      "Interactive winding Chromium feature timeline circuit. Drag to pan, right-drag to tilt, scroll to zoom, click a feature or release pile to inspect, or click the Chrome Dino to play.",
    );
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pal = getTheme(false);
    this.scene.background = new THREE.Color(pal.bg);

    const aspect = w / h;
    const ideal = computeIdealCamera(false, aspect);
    this.camera = new THREE.PerspectiveCamera(30, aspect, 1, 1400);
    this.camera.position.set(...ideal.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.45;
    this.controls.minDistance = 28;
    this.controls.maxDistance = 430;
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

    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d4c8, 1.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(-55, 110, 75);
    this.scene.add(hemi, dir);

    // Subtle thin frontier marker tracking playhead date
    const beamGeom = new THREE.PlaneGeometry(0.28, 62);
    beamGeom.rotateX(-Math.PI * 0.5);
    const beamMat = new THREE.MeshBasicMaterial({ color: pal.inkHex, transparent: true, opacity: 0.2 });
    this.playheadBeam = new THREE.Mesh(beamGeom, beamMat);
    this.playheadBeam.position.set(-HALF_SPAN_X, 0.06, 0);
    this.playheadBeam.renderOrder = 1;
    this.scene.add(this.playheadBeam);

    this.featureAtlas = createFeatureAtlasTexture(false);
    this.eventAtlas = createEventAtlasTexture(false);
    this.dinoAtlas = loadOfficialDinoTexture(() => {
      this.dirty = true;
    });
    this.skyTex = createSnesSkyTexture(false);
    this.cloudTex = createPixelCloudTexture(false);

    this.dinoHandle = createGpuDinoBillboardMesh(this.dinoAtlas);
    this.scene.add(
      this.mode7Group,
      this.horizonGroup,
      this.sceneryGroup,
      this.labelGroup,
      this.spotlightGroup,
      this.dinoHandle.group,
    );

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
    this.disposeDynamicHandles();

    this.trailsHandle = createGpuActiveTrailsMesh(layout, this.isNight);
    this.featuresHandle = createGpuFeatureSpritesMesh(layout, this.featureAtlas);
    this.shadowsHandle = createGpuShadowsMesh(layout);
    this.jumpArcsHandle = createGpuJumpArcsMesh(layout, this.isNight);
    this.stacksHandle = createGpuFeatureStacksMesh(layout, this.isNight);
    this.popupsHandle = createGpuPopupsMesh(layout, this.eventAtlas);

    this.scene.add(
      this.shadowsHandle.mesh,
      this.trailsHandle.mesh,
      this.stacksHandle.mesh,
      this.jumpArcsHandle.mesh,
      this.featuresHandle.mesh,
      this.popupsHandle.mesh,
    );

    this.rebuildCircuitFloor();
    this.rebuildScenery();
    this.rebuildLabels();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  private disposeDynamicHandles(): void {
    const handles = [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.jumpArcsHandle,
      this.stacksHandle,
      this.popupsHandle,
    ];
    for (const h of handles) {
      if (!h) continue;
      this.scene.remove(h.mesh);
      h.dispose();
    }
    this.trailsHandle = null;
    this.featuresHandle = null;
    this.shadowsHandle = null;
    this.jumpArcsHandle = null;
    this.stacksHandle = null;
    this.popupsHandle = null;
  }

  private rebuildCircuitFloor(): void {
    disposeGroup(this.mode7Group);
    disposeGroup(this.horizonGroup);
    this.mode7Tex?.dispose();
    this.mode7Tex = null;
    if (!this.layout) return;

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.mode7Tex = createMode7GroundTexture(this.layout, this.isNight, maxAniso);
    const geom = new THREE.PlaneGeometry(MODE7_PLANE_W, MODE7_PLANE_D);
    geom.rotateX(-Math.PI * 0.5);
    const mat = new THREE.MeshBasicMaterial({ map: this.mode7Tex });
    const floor = new THREE.Mesh(geom, mat);
    floor.position.set(MODE7_ORIGIN_X, 0, MODE7_ORIGIN_Z);
    floor.renderOrder = 0;
    this.mode7Group.add(floor);

    const skyGeom = new THREE.PlaneGeometry(360, 74);
    const skyMat = new THREE.MeshBasicMaterial({ map: this.skyTex, fog: false });
    const skyWall = new THREE.Mesh(skyGeom, skyMat);
    skyWall.position.set(MODE7_ORIGIN_X, 34, MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 - 8);
    skyWall.renderOrder = 0;
    this.horizonGroup.add(skyWall);
    this.horizonGroup.visible = !this.flatMode || this.dinoGameActive;
  }

  private rebuildScenery(): void {
    disposeGroup(this.sceneryGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Subtle flat-shaded low-poly desert mesas along the far horizon (hidden in Flat Map)
    const mesaSpecs: readonly [number, number, number, number][] = [
      [-84, -58, 12, 10],
      [-46, -60, 15, 13],
      [-8, -59, 10, 8],
      [30, -61, 15, 12],
      [70, -59, 13, 11],
      [98, -58, 10, 8],
    ];
    const mesaMat = new THREE.MeshLambertMaterial({ color: pal.mesaHex, flatShading: true });
    for (const [mx, mz, rad, h] of mesaSpecs) {
      const geom = new THREE.CylinderGeometry(rad * 0.34, rad, h, 5);
      const mesh = new THREE.Mesh(geom, mesaMat);
      mesh.position.set(mx, h * 0.5, mz);
      this.horizonGroup.add(mesh);
    }

    // 2. Refined compact lane start markers aligned to the left end of the winding S-curve
    const startX = -HALF_SPAN_X - 4.2;
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const hex = this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
      const pylonMat = new THREE.MeshLambertMaterial({ color: hex, flatShading: true });
      const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.95, 1.8, 6), pylonMat);
      pylon.position.set(startX, 0.9, laneWorldZ(STAGE_Z[stage], startX));
      this.sceneryGroup.add(pylon);
    }

    // 3. Soft Super Mario puffy clouds above the far horizon
    const cloudCoords: readonly [number, number, number, number][] = [
      [-64, 15, -52, 12],
      [-18, 18, -54, 14],
      [34, 16, -53, 12],
      [78, 17, -51, 12],
    ];
    for (const [cx, cy, cz, cw] of cloudCoords) {
      const mat = new THREE.SpriteMaterial({ map: this.cloudTex, transparent: true });
      const spr = new THREE.Sprite(mat);
      spr.scale.set(cw, cw * 0.375, 1);
      spr.position.set(cx, cy, cz);
      this.horizonGroup.add(spr);
    }
  }

  private rebuildLabels(): void {
    disposeGroup(this.labelGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Left-edge human-readable lifecycle plates following the curved left entrance
    const leftX = -HALF_SPAN_X - 13.0;
    const entryX = -HALF_SPAN_X - 4.0;
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const line = STAGE_LINES[stage];
      const col = this.isNight ? line.colorNight : line.colorDay;
      const plate = makePlateSprite(
        line.short.toUpperCase(),
        null,
        pal.ink,
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
        col,
      );
      plate.position.set(leftX, 1.3, laneWorldZ(STAGE_Z[stage], entryX));
      this.labelGroup.add(plate);
    }

    // 2. Milestone plates curving gracefully behind Incubating (subtle M153 2w note, zero loud banners!)
    let expressMarked = false;
    let expressIdx = 0;
    for (let i = 0; i < this.layout.stations.length; i++) {
      const st = this.layout.stations[i];
      const isExpressZone = st.milestone.cadenceDays <= 16 && i > 0;
      const isExpressStart = !expressMarked && isExpressZone;
      if (isExpressStart) expressMarked = true;

      const border = isExpressStart ? pal.expressAccent : pal.ink;
      const sub = isExpressStart
        ? `${formatShortMon3(st.milestone.stableMs)} · 2w`
        : formatShortMon3(st.milestone.stableMs);
      const plate = makePlateSprite(
        `M${st.milestone.mstone}`,
        sub,
        border,
        pal.cardInner,
        isExpressStart ? border : pal.ink,
        pal.muted,
        pal.cardBg,
      );
      const stagger = isExpressZone && expressIdx % 2 === 1 ? -12.2 : -7.0;
      if (isExpressZone) expressIdx++;
      plate.position.set(st.x, 1.4, laneWorldZ(STAGE_Z.incubating + stagger, st.x));
      this.labelGroup.add(plate);

      // Compact shipped feature stack count tag neatly in front of each Milestone pile
      const countPlate = makePlateSprite(
        String(st.shippedFeatures.length),
        null,
        this.isNight ? "#34d399" : "#15803d",
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
      );
      countPlate.scale.multiplyScalar(0.74);
      countPlate.position.set(st.x, 0.9, dinoTrackZ(st.x) + 2.8);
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
        new THREE.BoxGeometry(len, 0.38, 0.62),
        new THREE.MeshLambertMaterial({ color: this.stageHex(b.stage), flatShading: true }),
      );
      segMesh.position.set((a.x + b.x) * 0.5, 0.95, (a.z + b.z) * 0.5);
      segMesh.rotation.y = -Math.atan2(dz, dx);
      this.spotlightGroup.add(segMesh);
    }

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const sz = isLast && st.stage === "shipped" ? 1.4 : 0.9;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(sz, 2.2, sz),
        new THREE.MeshLambertMaterial({ color: this.stageHex(st.stage), flatShading: true }),
      );
      post.position.set(st.x, 1.3, st.z);
      this.spotlightGroup.add(post);

      if (isFirst || isLast) {
        const tag = formatStopTag(st.stage, st.date, st.milestone, isFirst, startedBefore);
        const lbl = makePlateSprite(
          tag,
          null,
          this.stageCssColor(st.stage),
          pal.cardInner,
          pal.ink,
          pal.muted,
          pal.cardBg,
        );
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

    for (const h of [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.jumpArcsHandle,
      this.stacksHandle,
      this.popupsHandle,
    ]) {
      if (!h) continue;
      h.uniforms.uSelectedIdx.value = idx;
      h.uniforms.uDimOthers.value = dim;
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

    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.skyTex.dispose();
    this.cloudTex.dispose();

    this.featureAtlas = createFeatureAtlasTexture(isNight);
    this.eventAtlas = createEventAtlasTexture(isNight);
    this.skyTex = createSnesSkyTexture(isNight);
    this.cloudTex = createPixelCloudTexture(isNight);

    this.dinoHandle.uniforms.uNightMode.value = isNight ? 1 : 0;
    if (this.featuresHandle) this.featuresHandle.uniforms.uAtlas.value = this.featureAtlas;
    if (this.popupsHandle) this.popupsHandle.uniforms.uAtlas.value = this.eventAtlas;
    if (this.trailsHandle) this.trailsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    if (this.jumpArcsHandle) this.jumpArcsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    if (this.stacksHandle) {
      this.stacksHandle.uniforms.uBrickColorA.value.setHex(isNight ? 0x22c55e : 0x15803d);
      this.stacksHandle.uniforms.uBrickColorB.value.setHex(isNight ? 0x34d399 : 0x22c55e);
      this.stacksHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0f172a : 0x14532d);
    }

    this.rebuildCircuitFloor();
    this.rebuildScenery();
    this.rebuildLabels();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  setViewMode(flat: boolean, instant = false): void {
    this.flatMode = flat;
    this.horizonGroup.visible = !flat || this.dinoGameActive;
    if (this.dinoGameActive) return;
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

  setDinoGameMode(active: boolean): void {
    this.dinoGameActive = active;
    this.horizonGroup.visible = active || !this.flatMode;
    if (this.stacksHandle) {
      this.stacksHandle.uniforms.uForceFull.value = active ? 1 : 0;
    }
    if (!active) {
      this.setViewMode(this.flatMode);
    }
    this.dirty = true;
  }

  resetCamera(): void {
    if (this.dinoGameActive) return;
    this.setViewMode(this.flatMode);
  }

  zoomBy(factor: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const len = offset.length();
    const nextLen = Math.max(28, Math.min(430, len * factor));
    offset.setLength(nextLen);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camLerpActive = false;
    this.dirty = true;
  }

  /** Updates single GPU playhead uniform + trailing Chrome Dino leaping over COMPLETED feature piles! */
  updatePlayhead(
    playheadDay: number,
    elapsedSec: number,
    playing: boolean,
    manualDino?: { y: number; ducking: boolean; bonked: boolean } | null,
  ): void {
    this.playheadDay = playheadDay;
    const animFrame = Math.floor(elapsedSec * 5) % 2;

    if (this.trailsHandle) this.trailsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uPlayheadDay.value = playheadDay;
      this.featuresHandle.uniforms.uAnimFrame.value = animFrame;
    }
    if (this.shadowsHandle) this.shadowsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.jumpArcsHandle) this.jumpArcsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.stacksHandle) this.stacksHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.popupsHandle) this.popupsHandle.uniforms.uPlayheadDay.value = playheadDay;

    if (this.layout) {
      const frontierX = dayToWorldX(
        Math.min(this.layout.endDay, playheadDay),
        this.layout.startDay,
        this.layout.endDay,
      );
      this.playheadBeam.position.set(frontierX, 0.06, laneWorldZ(0, frontierX));

      // In timeline mode, Dino trails DINO_LAG_DAYS behind the frontier so every Milestone stack is 100% built first!
      const dinoDay = manualDino
        ? Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay))
        : Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay - DINO_LAG_DAYS));
      const dinoX = dayToWorldX(dinoDay, this.layout.startDay, this.layout.endDay);
      const dinoZ = dinoTrackZ(dinoX);
      const pose = resolveDinoPose(dinoX, elapsedSec, playing, this.layout.stations, manualDino);

      this.dinoWorldX = dinoX;
      this.dinoWorldY = pose.y;
      this.dinoWorldZ = dinoZ;
      this.dinoHandle.uniforms.uDinoX.value = dinoX;
      this.dinoHandle.uniforms.uDinoY.value = pose.y;
      this.dinoHandle.uniforms.uDinoZ.value = dinoZ;
      this.dinoHandle.uniforms.uFrame.value = pose.frame;

      if (this.dinoGameActive) {
        const camX = Math.max(-HALF_SPAN_X + 10, Math.min(HALF_SPAN_X - 4, dinoX + 11));
        const camZ = dinoTrackZ(camX);
        this.targetCamPos.set(camX, 24, camZ + 44);
        this.targetLookAt.set(camX + 2, 4.0, camZ - 6);
        this.camLerpActive = true;
      }
    }

    this.dirty = true;
  }

  pickAtClientCoords(clientX: number, clientY: number): PickResult {
    if (!this.layout) return { dino: false, station: null, feature: null };
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { dino: false, station: null, feature: null };

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1. Check Chrome Dino screen-projected hitbox first (for hidden mini-game trigger!)
    const dinoWorld = new THREE.Vector3(this.dinoWorldX, this.dinoWorldY + 2.5, this.dinoWorldZ);
    const dinoProj = dinoWorld.project(this.camera);
    const dinoScreenX = (dinoProj.x + 1) * 0.5 * rect.width + rect.left;
    const dinoScreenY = (1 - dinoProj.y) * 0.5 * rect.height + rect.top;
    if (Math.hypot(clientX - dinoScreenX, clientY - dinoScreenY) < 28) {
      return { dino: true, station: null, feature: null };
    }

    if (!this.raycaster.ray.intersectPlane(PICK_PLANE, this.hitPoint)) {
      return { dino: false, station: null, feature: null };
    }

    const hx = this.hitPoint.x;
    const hz = this.hitPoint.z;

    // 2. Active & jumping feature vehicles along the winding circuit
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
    if (bestFeat) return { dino: false, station: null, feature: bestFeat };

    // 3. Stacked Milestone feature piles along the winding Shipped curve
    for (const st of this.layout.stations) {
      if (Math.abs(hx - st.x) < 2.6 && Math.abs(hz - (st.z + 1.2)) < 4.8) {
        return { dino: false, station: st, feature: null };
      }
    }

    return { dino: false, station: null, feature: null };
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
      const rate = this.dinoGameActive ? 0.16 : 0.14;
      this.camera.position.lerp(this.targetCamPos, rate);
      this.controls.target.lerp(this.targetLookAt, rate);
      if (!this.dinoGameActive && this.camera.position.distanceTo(this.targetCamPos) < 0.25) {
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
    this.disposeDynamicHandles();
    this.dinoHandle.dispose();
    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.dinoAtlas.dispose();
    this.skyTex.dispose();
    this.cloudTex.dispose();
    this.mode7Tex?.dispose();
    disposeGroup(this.mode7Group);
    disposeGroup(this.horizonGroup);
    disposeGroup(this.sceneryGroup);
    disposeGroup(this.labelGroup);
    disposeGroup(this.spotlightGroup);
    this.playheadBeam.geometry.dispose();
    (this.playheadBeam.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
