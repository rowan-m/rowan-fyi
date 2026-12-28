/**
 * Three.js 16-bit SNES Overworld + Micro Machines Winding Circuit Scene Engine.
 *  - Full-bleed endless seasonal island surrounded by GPU-animated ocean, Great River & cascading waterfall
 *  - High-contrast dark SNES Grand Prix circuit with red/cream Mario Kart kerbs & stage-colored lane guides
 *  - 32-day rolling slipstream trails, curve-banking vehicles, fixed DoubleSide ground shadows, wind-swaying groves
 *  - Seasonal ambient biome weather motes, release-day Milestone shockwaves, 3 distinct drifting clouds & bobbing sailboat
 *  - Dynamic anti-spoiler Milestone brick-count badges rising atop each tower as features ship
 *  - Official Chromium T-Rex running on the Shipped stack lane in arcade mini-game mode with squash/stretch & bonk shake
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3, parseMs } from "./_data";
import {
  CASTLE_FINISH_U,
  MODE7_ORIGIN_X,
  MODE7_ORIGIN_Z,
  MODE7_PLANE_D,
  MODE7_PLANE_W,
  buildOverworldProps,
  createMode7GroundTexture,
} from "./_overworld-map";
import {
  createEventAtlasTexture,
  createFeatureAtlasTexture,
  createOverworldPropsAtlasTexture,
  createPixelCloudRingTexture,
  createSailboatTexture,
  createSnesSkyTexture,
  createSpotlightCursorTexture,
  loadOfficialDinoTexture,
} from "./_snes-assets";
import {
  BRICK_LAYER_STEP,
  BRICK_STAGGER_DAYS,
  DINO_LAG_DAYS,
  DINO_RAIL_OFFSET,
  SHIP_SURGE_DAYS,
  STAGE_Z,
  buildSpotlightWaypoints,
  courseFrame,
  coursePoint,
  dayToU,
  dinoTrackPoint,
  evaluateTrainWorldPos,
  type MilestoneStation,
  type PackedFeatureLayout,
  type TransitWorldLayout,
} from "./_transit-layout";
import {
  applyBrickThemeUniforms,
  buildStageColorUniforms,
  createGpuActiveTrailsMesh,
  createGpuDinoBillboardMesh,
  createGpuFeatureSpritesMesh,
  createGpuFeatureStacksMesh,
  createGpuOverworldPropsMesh,
  createGpuPopupsMesh,
  createGpuShadowsMesh,
  createGpuShockwavesMesh,
  createGpuSpotlightCarMesh,
  createGpuSpotlightRibbon,
  createGpuWeatherMesh,
  createMode7WaterMaterial,
  type GpuActiveTrailsHandle,
  type GpuDinoBillboardHandle,
  type GpuFeatureStacksHandle,
  type GpuFeaturesHandle,
  type GpuOverworldPropsHandle,
  type GpuPopupsHandle,
  type GpuShadowsHandle,
  type GpuShockwavesHandle,
  type GpuSpotlightCarHandle,
  type GpuSpotlightRibbonHandle,
  type GpuWeatherHandle,
  type Mode7FloorHandle,
} from "./_voxel-shaders";
import type { Feature } from "./_types";

const PICK_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);

interface ThemePalette {
  bg: number;
  skyTop: number;
  ink: string;
  inkHex: number;
  muted: string;
  cardBg: string;
  cardInner: string;
  cardShadow: string;
  expressAccent: string;
  countBorder: string;
}

function getTheme(isNight: boolean): ThemePalette {
  if (isNight) {
    return {
      bg: 0x0f1f38,
      skyTop: 0x0b101d,
      ink: "#f3eedc",
      inkHex: 0x7e96c4,
      muted: "#9db0d4",
      cardBg: "#151c30",
      cardInner: "#37466b",
      cardShadow: "#060912",
      expressAccent: "#f87171",
      countBorder: "#4ade80",
    };
  }
  return {
    bg: 0x2a66ad,
    skyTop: 0x6baee2,
    ink: "#2a2118",
    inkHex: 0x5c4b37,
    muted: "#6b5a45",
    cardBg: "#f6eedc",
    cardInner: "#d4c39e",
    cardShadow: "#1e1610",
    expressAccent: "#c81e1e",
    countBorder: "#15803d",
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

function computeCameraFov(aspect: number): number {
  return aspect < 0.85 ? 44 : 30;
}

function computeIdealCamera(
  flat: boolean,
  aspect: number,
  drawerOpen = false,
): { pos: [number, number, number]; target: [number, number, number] } {
  const fovDeg = computeCameraFov(aspect);
  const halfFovRad = THREE.MathUtils.degToRad(fovDeg * 0.5);
  const tanHalfY = Math.tan(halfFovRad);
  const safeAspect = Math.max(0.42, aspect);
  const tanHalfX = tanHalfY * safeAspect;
  const isPortrait = aspect < 0.85;
  const distW = (isPortrait ? 130 : 132) / tanHalfX;
  const distH = (flat ? 66 : 58) / tanHalfY;
  const dist = Math.max(distW, distH, isPortrait ? 320 : 264);
  // Nudge target right when Quest Card sits on the right on desktop; keep centered on mobile!
  const targetX = drawerOpen && !isPortrait ? 22 : -3;
  const target: [number, number, number] = [targetX, 0, isPortrait ? 6 : 2];
  if (flat) {
    return { pos: [targetX, dist * 1.02, 2.5], target };
  }
  const heightMult = isPortrait ? 0.68 : 0.56;
  const zMult = isPortrait ? 0.72 : 0.8;
  return { pos: [targetX, dist * heightMult, target[2] + dist * zMult], target };
}

function drawPlateCanvas(
  canvas: HTMLCanvasElement,
  text: string,
  subtext: string | null,
  borderColor: string,
  innerColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  shadowColor: string,
  fixedWidth?: number,
): void {
  const ctx = canvas.getContext("2d");
  const fontMain = '700 22px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  const fontSub = '700 13px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

  let w = fixedWidth ?? 80;
  if (ctx && fixedWidth === undefined) {
    ctx.font = fontMain;
    w = Math.ceil(ctx.measureText(text).width) + 28;
    if (subtext) {
      ctx.font = fontSub;
      w = Math.max(w, Math.ceil(ctx.measureText(subtext).width) + 26);
    }
  }
  const targetW = fixedWidth ?? Math.max(48, w);
  const targetH = subtext ? 52 : 38;
  // Never resize an already-allocated fixed-width CanvasTexture (avoids WebGL texSubImage2D dimension mismatch!).
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  } else if (ctx) {
    ctx.clearRect(0, 0, targetW, targetH);
  }

  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  const cw = canvas.width - 3;
  const ch = canvas.height - 3;

  ctx.fillStyle = shadowColor;
  ctx.fillRect(3, 3, cw - 1, ch - 1);

  ctx.fillStyle = bgColor;
  ctx.fillRect(2, 0, cw - 4, ch);
  ctx.fillRect(0, 2, cw, ch - 4);

  ctx.fillStyle = borderColor;
  ctx.fillRect(2, 0, cw - 4, 2);
  ctx.fillRect(2, ch - 2, cw - 4, 2);
  ctx.fillRect(0, 2, 2, ch - 4);
  ctx.fillRect(cw - 2, 2, 2, ch - 4);

  ctx.fillStyle = innerColor;
  ctx.fillRect(3, 2, cw - 6, 1);
  ctx.fillRect(3, ch - 3, cw - 6, 1);
  ctx.fillRect(2, 3, 1, ch - 6);
  ctx.fillRect(cw - 3, 3, 1, ch - 6);

  ctx.fillStyle = textColor;
  ctx.font = fontMain;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cw * 0.5, subtext ? 19 : ch * 0.5 + 1);
  if (subtext) {
    ctx.fillStyle = subColor;
    ctx.font = fontSub;
    ctx.fillText(subtext, cw * 0.5, 38);
  }
}

function makePlateSprite(
  text: string,
  subtext: string | null,
  borderColor: string,
  innerColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  shadowColor: string,
  scaleFactor = 0.08,
): THREE.Sprite {
  const canvas = document.createElement("canvas");
  drawPlateCanvas(canvas, text, subtext, borderColor, innerColor, textColor, subColor, bgColor, shadowColor);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(canvas.width * scaleFactor, canvas.height * scaleFactor, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function makeWaypointGem(colorHex: number, borderHex: number, radius: number): THREE.Group {
  const g = new THREE.Group();
  const outer = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 4),
    new THREE.MeshBasicMaterial({ color: borderHex, side: THREE.DoubleSide }),
  );
  outer.rotation.x = -Math.PI * 0.5;
  outer.renderOrder = 8;

  const inner = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.68, 4),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide }),
  );
  inner.rotation.x = -Math.PI * 0.5;
  inner.position.y = 0.04;
  inner.renderOrder = 9;

  const glint = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.28, 4),
    new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
  );
  glint.rotation.x = -Math.PI * 0.5;
  glint.position.y = 0.08;
  glint.renderOrder = 9;

  g.add(outer, inner, glint);
  return g;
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
  const shortDate = formatShortMon3(parseMs(date));
  if (isFirst) return startedBefore ? `« START ${shortDate}` : `START ${shortDate}`;
  if (stage === "shipped") return `M${milestone ?? ""} · ${shortDate}`;
  return `${STAGE_LINES[stage].short} · ${shortDate}`;
}

export interface ManualDinoPose {
  y: number;
  ducking: boolean;
  bonked: boolean;
  squashX?: number;
  squashY?: number;
}

function resolveDinoPose(
  dinoX: number,
  dinoZ: number,
  elapsedSec: number,
  playing: boolean,
  stations: readonly MilestoneStation[],
  manualDino?: ManualDinoPose | null,
): { y: number; frame: number; squashX: number; squashY: number } {
  const stride = Math.floor(elapsedSec * 12) % 2;
  if (manualDino) {
    const sx = manualDino.squashX ?? 1;
    const sy = manualDino.squashY ?? 1;
    if (manualDino.bonked) return { y: manualDino.y, frame: 3, squashX: 1.12, squashY: 0.9 };
    if (manualDino.y > 0.35) return { y: manualDino.y, frame: 0, squashX: sx, squashY: sy };
    if (manualDino.ducking) return { y: manualDino.y, frame: stride === 0 ? 4 : 5, squashX: sx, squashY: sy };
    return { y: manualDino.y, frame: stride === 0 ? 1 : 2, squashX: sx, squashY: sy };
  }

  let dinoY = 0;
  for (const st of stations) {
    if (st.shippedFeatures.length === 0) continue;
    const dx = dinoX - st.x;
    const dz = dinoZ - st.z;
    const along = Math.abs(dx * st.tx + dz * st.tz);
    const across = Math.abs(dx * st.nx + dz * st.nz);
    const jumpSpan = Math.max(4.8, st.pileWidth * 1.55);
    if (along < jumpSpan && across < 6.0) {
      const arc = Math.cos((along / jumpSpan) * (Math.PI * 0.5));
      dinoY = Math.max(dinoY, arc * (st.pileHeight + 2.0));
    }
  }

  if (dinoY > 0.35) return { y: dinoY, frame: 0, squashX: 0.94, squashY: 1.06 };
  if (playing) return { y: dinoY, frame: stride === 0 ? 1 : 2, squashX: 1, squashY: 1 };
  return { y: dinoY, frame: 0, squashX: 1, squashY: 1 };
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

interface DynamicCountBadge {
  station: MilestoneStation;
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  lastCount: number;
}

export class VoxelTransitScene {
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
  private propsAtlas: THREE.CanvasTexture;
  private readonly cursorTex: THREE.CanvasTexture;
  private readonly dinoAtlas: THREE.Texture;
  private skyTex: THREE.CanvasTexture;
  private cloudRingTex: THREE.CanvasTexture;
  private sailboatTex: THREE.CanvasTexture;
  private mode7Tex: THREE.CanvasTexture | null = null;
  private floorHandle: Mode7FloorHandle | null = null;

  private trailsHandle: GpuActiveTrailsHandle | null = null;
  private featuresHandle: GpuFeaturesHandle | null = null;
  private shadowsHandle: GpuShadowsHandle | null = null;
  private stacksHandle: GpuFeatureStacksHandle | null = null;
  private popupsHandle: GpuPopupsHandle | null = null;
  private propsHandle: GpuOverworldPropsHandle | null = null;
  private weatherHandle: GpuWeatherHandle | null = null;
  private shockwavesHandle: GpuShockwavesHandle | null = null;
  private spotlightRibbon: GpuSpotlightRibbonHandle | null = null;
  private spotlightCar: GpuSpotlightCarHandle | null = null;
  private spotlightCursor: THREE.Sprite | null = null;
  private readonly dinoHandle: GpuDinoBillboardHandle;

  private cloudRingMesh: THREE.Mesh | null = null;
  private sailboatSprite: THREE.Sprite | null = null;
  private countBadges: DynamicCountBadge[] = [];

  private layout: TransitWorldLayout | null = null;
  private isNight = false;
  private flatMode = false;
  private actionCamActive = false;
  private onActionCamAutoExit: (() => void) | null = null;
  private dinoGameActive = false;
  private drawerOpen = false;
  private spotlightFeatureId: number | null = null;
  private playheadDay = 0;
  private dinoWorldX = -104;
  private dinoWorldY = 0;
  private dinoWorldZ = 20;
  private shakeTimer = 0;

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
    const rect = container.getBoundingClientRect();
    const w = Math.max(320, rect.width || window.innerWidth);
    const h = Math.max(240, rect.height || window.innerHeight);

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
      "Interactive 16-bit seasonal Chromium 2026 feature overworld. Drag to pan, right-drag to tilt, scroll to zoom, click a feature or release tower to inspect, or press Up to jump the 2026 release towers as Chrome Dino.",
    );
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pal = getTheme(false);
    this.scene.background = new THREE.Color(pal.bg);

    const aspect = w / h;
    const ideal = computeIdealCamera(false, aspect);
    this.camera = new THREE.PerspectiveCamera(computeCameraFov(aspect), aspect, 1, 2400);
    this.camera.position.set(...ideal.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.43;
    this.controls.minDistance = 32;
    this.controls.maxDistance = 950;
    this.controls.target.set(...ideal.target);
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.addEventListener("start", () => {
      this.camLerpActive = false;
      if (this.actionCamActive) {
        this.actionCamActive = false;
        this.onActionCamAutoExit?.();
      }
    });
    this.controls.addEventListener("change", () => {
      this.dirty = true;
    });

    const hemi = new THREE.HemisphereLight(0xffffff, 0xc8d2c0, 1.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(-55, 110, 75);
    this.scene.add(hemi, dir);

    // Clean perpendicular calendar frontier sweep bar
    const beamGeom = new THREE.PlaneGeometry(0.36, 36.5);
    beamGeom.rotateX(-Math.PI * 0.5);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.34 });
    this.playheadBeam = new THREE.Mesh(beamGeom, beamMat);
    this.playheadBeam.position.set(-104, 0.1, 0);
    this.playheadBeam.renderOrder = 2;
    this.scene.add(this.playheadBeam);

    this.featureAtlas = createFeatureAtlasTexture(false);
    this.eventAtlas = createEventAtlasTexture(false);
    this.propsAtlas = createOverworldPropsAtlasTexture(false);
    this.cursorTex = createSpotlightCursorTexture();
    this.dinoAtlas = loadOfficialDinoTexture(() => {
      this.dirty = true;
    });
    this.skyTex = createSnesSkyTexture(false);
    this.cloudRingTex = createPixelCloudRingTexture(false);
    this.sailboatTex = createSailboatTexture(false);

    this.weatherHandle = createGpuWeatherMesh(false);
    this.dinoHandle = createGpuDinoBillboardMesh(this.dinoAtlas);
    this.scene.add(
      this.mode7Group,
      this.horizonGroup,
      this.sceneryGroup,
      this.labelGroup,
      this.spotlightGroup,
      this.weatherHandle.mesh,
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
    this.featuresHandle = createGpuFeatureSpritesMesh(layout, this.featureAtlas, this.isNight);
    this.shadowsHandle = createGpuShadowsMesh(layout);
    this.stacksHandle = createGpuFeatureStacksMesh(layout, this.isNight);
    this.popupsHandle = createGpuPopupsMesh(layout, this.eventAtlas);
    this.propsHandle = createGpuOverworldPropsMesh(buildOverworldProps(layout), this.propsAtlas);
    this.shockwavesHandle = createGpuShockwavesMesh(layout, this.isNight);

    this.scene.add(
      this.shadowsHandle.mesh,
      this.shockwavesHandle.mesh,
      this.trailsHandle.mesh,
      this.propsHandle.group,
      this.stacksHandle.mesh,
      this.featuresHandle.mesh,
      this.popupsHandle.mesh,
    );

    this.rebuildCircuitFloor();
    this.rebuildScenery();
    this.rebuildLabels();
    this.applyTrafficOpacity();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  private disposeDynamicHandles(): void {
    const meshes = [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.stacksHandle,
      this.popupsHandle,
      this.shockwavesHandle,
    ];
    for (const h of meshes) {
      if (!h) continue;
      this.scene.remove(h.mesh);
      h.dispose();
    }
    if (this.propsHandle) {
      this.scene.remove(this.propsHandle.group);
      this.propsHandle.dispose();
    }
    this.trailsHandle = null;
    this.featuresHandle = null;
    this.shadowsHandle = null;
    this.stacksHandle = null;
    this.popupsHandle = null;
    this.shockwavesHandle = null;
    this.propsHandle = null;
  }

  private rebuildCircuitFloor(): void {
    disposeGroup(this.mode7Group);
    disposeGroup(this.horizonGroup);
    this.cloudRingMesh = null;
    this.mode7Tex?.dispose();
    this.mode7Tex = null;
    this.floorHandle = null;
    if (!this.layout) return;

    const pal = getTheme(this.isNight);
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.mode7Tex = createMode7GroundTexture(this.layout, this.isNight, maxAniso);
    const geom = new THREE.PlaneGeometry(MODE7_PLANE_W, MODE7_PLANE_D);
    geom.rotateX(-Math.PI * 0.5);

    this.floorHandle = createMode7WaterMaterial(this.mode7Tex, this.isNight, pal.bg);
    const floor = new THREE.Mesh(geom, this.floorHandle.material);
    floor.position.set(MODE7_ORIGIN_X, 0, MODE7_ORIGIN_Z);
    floor.renderOrder = 0;
    this.mode7Group.add(floor);

    // Wide outer deep-ocean apron below y=0 so panning, orbiting, or portrait mobile zoom never exposes gaps!
    const apronGeom = new THREE.CircleGeometry(1100, 64);
    apronGeom.rotateX(-Math.PI * 0.5);
    const apronMat = new THREE.MeshBasicMaterial({ color: pal.bg, fog: false });
    const apron = new THREE.Mesh(apronGeom, apronMat);
    apron.position.set(MODE7_ORIGIN_X, -0.35, MODE7_ORIGIN_Z);
    apron.renderOrder = -1;
    this.mode7Group.add(apron);

    // Wide 360-degree seamless SNES parallax sky & gentle seasonal mountain panorama wrapping ALL around!
    const skyRx = 278;
    const skyRz = 162;
    const skyGeom = new THREE.CylinderGeometry(skyRx, skyRx, 72, 72, 1, true);
    const skyMat = new THREE.MeshBasicMaterial({ map: this.skyTex, side: THREE.BackSide, fog: false });
    const skyRing = new THREE.Mesh(skyGeom, skyMat);
    skyRing.scale.set(1, 1, skyRz / skyRx);
    skyRing.position.set(MODE7_ORIGIN_X, 31, MODE7_ORIGIN_Z);
    skyRing.renderOrder = 0;
    this.horizonGroup.add(skyRing);

    // Seamless upper zenith sky band stacked flush atop skyRing so tall portrait mobile screens stay solid sky!
    const skyCapGeom = new THREE.CylinderGeometry(skyRx, skyRx, 340, 72, 1, true);
    const skyCapMat = new THREE.MeshBasicMaterial({ color: pal.skyTop, side: THREE.BackSide, fog: false });
    const skyCap = new THREE.Mesh(skyCapGeom, skyCapMat);
    skyCap.scale.set(1, 1, skyRz / skyRx);
    skyCap.position.set(MODE7_ORIGIN_X, 66 + 170, MODE7_ORIGIN_Z);
    skyCap.renderOrder = 0;
    this.horizonGroup.add(skyCap);

    // Inner BackSide 360-degree drifting pixel-cloud cylinder (automatically culls camera-side hemisphere!)
    const cloudRx = skyRx - 8;
    const cloudRz = skyRz - 6;
    const cloudGeom = new THREE.CylinderGeometry(cloudRx, cloudRx, 42, 72, 1, true);
    const cloudMat = new THREE.MeshBasicMaterial({
      map: this.cloudRingTex,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    const cloudRing = new THREE.Mesh(cloudGeom, cloudMat);
    cloudRing.scale.set(1, 1, cloudRz / cloudRx);
    cloudRing.position.set(MODE7_ORIGIN_X, 33, MODE7_ORIGIN_Z);
    cloudRing.renderOrder = 1;
    this.cloudRingMesh = cloudRing;
    this.horizonGroup.add(cloudRing);

    // Matching upper sky zenith dome so tilting upward or rotating 360 degrees stays continuous sky!
    const domeGeom = new THREE.SphereGeometry(980, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.52);
    const domeMat = new THREE.MeshBasicMaterial({ color: pal.skyTop, side: THREE.BackSide, fog: false });
    const skyDome = new THREE.Mesh(domeGeom, domeMat);
    skyDome.position.set(MODE7_ORIGIN_X, -4, MODE7_ORIGIN_Z);
    skyDome.renderOrder = -2;
    this.horizonGroup.add(skyDome);

    this.horizonGroup.visible = !this.flatMode || this.dinoGameActive;
  }

  private rebuildScenery(): void {
    disposeGroup(this.sceneryGroup);
    this.sailboatSprite = null;
    if (!this.layout) return;

    // Tiny bobbing 16-bit sailboat in the Eastern Sapphire Bay
    const boatMat = new THREE.SpriteMaterial({ map: this.sailboatTex, transparent: true });
    const boat = new THREE.Sprite(boatMat);
    boat.scale.set(6.2, 6.2, 1);
    boat.position.set(122, 2.2, 42);
    boat.renderOrder = 4;
    this.sailboatSprite = boat;
    this.sceneryGroup.add(boat);
  }

  private createDynamicCountBadge(st: MilestoneStation, pal: ThemePalette): DynamicCountBadge {
    const canvas = document.createElement("canvas");
    // Fixed 64x38 backing buffer fits 1-, 2-, and 3-digit counts without resizing the WebGL texture!
    drawPlateCanvas(
      canvas,
      "0",
      null,
      pal.countBorder,
      pal.cardInner,
      pal.ink,
      pal.muted,
      pal.cardBg,
      pal.cardShadow,
      64,
    );
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const badge = new THREE.Sprite(mat);
    badge.scale.set(64 * 0.058, 38 * 0.058, 1);
    badge.position.set(st.x, 2.2, st.z);
    badge.renderOrder = 21;
    badge.visible = false;
    this.labelGroup.add(badge);
    return { station: st, sprite: badge, canvas, tex, lastCount: -1 };
  }

  private addMilestonePlate(
    st: MilestoneStation,
    anchor: { x: number; z: number },
    tier: number,
    isExpressStart: boolean,
    pal: ThemePalette,
  ): void {
    const liftZ = tier === 0 ? 4.4 : 10.6;
    const border = isExpressStart ? pal.expressAccent : pal.ink;
    const plate = makePlateSprite(
      `M${st.milestone.mstone}`,
      isExpressStart ? "2W SHIFT" : null,
      border,
      pal.cardInner,
      isExpressStart ? border : pal.ink,
      pal.expressAccent,
      pal.cardBg,
      pal.cardShadow,
      0.078,
    );
    plate.position.set(anchor.x, 1.8, anchor.z - liftZ);
    this.labelGroup.add(plate);

    if (tier === 1) {
      const lineGeom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(anchor.x, 0.25, anchor.z + 0.4),
        new THREE.Vector3(anchor.x, 0.25, anchor.z - liftZ + 1.8),
      ]);
      const lineMat = new THREE.LineBasicMaterial({
        color: isExpressStart ? 0xdc2626 : pal.inkHex,
        transparent: true,
        opacity: isExpressStart ? 0.72 : 0.42,
      });
      this.labelGroup.add(new THREE.Line(lineGeom, lineMat));
    }
  }

  private rebuildLabels(): void {
    disposeGroup(this.labelGroup);
    this.countBadges = [];
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // Clean diegetic Milestone plates — max 2 neat staggered rows (no 5-tier flagpoles, no blurry micro-dates!)
    let expressMarked = false;
    let lastX = -999;
    let lastTier = 0;

    for (let i = 0; i < this.layout.stations.length; i++) {
      const st = this.layout.stations[i];
      const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
      if (isExpressStart) expressMarked = true;

      const anchor = coursePoint(st.u, STAGE_Z.incubating - 2.6);
      const tooClose = Math.abs(anchor.x - lastX) < 12.2;
      let tier = 0;
      if (tooClose) tier = lastTier === 0 ? 1 : 0;
      lastX = anchor.x;
      lastTier = tier;

      this.addMilestonePlate(st, anchor, tier, isExpressStart, pal);
      this.countBadges.push(this.createDynamicCountBadge(st, pal));
    }
  }

  private updateDynamicCountBadges(): void {
    const pal = getTheme(this.isNight);
    for (const b of this.countBadges) {
      const total = b.station.shippedFeatures.length;
      if (total === 0) {
        b.sprite.visible = false;
        continue;
      }
      let landed = 0;
      if (this.dinoGameActive) {
        landed = total;
      } else if (this.playheadDay >= b.station.milestone.stableDay) {
        const elapsed = this.playheadDay - b.station.milestone.stableDay;
        landed = Math.min(total, Math.floor((elapsed - SHIP_SURGE_DAYS * 0.35) / BRICK_STAGGER_DAYS) + 1);
        landed = Math.max(0, landed);
      }

      if (landed <= 0) {
        b.sprite.visible = false;
        continue;
      }

      b.sprite.visible = true;
      const curLayers = Math.max(1, Math.ceil(landed / 4));
      b.sprite.position.set(b.station.x, curLayers * BRICK_LAYER_STEP + 2.1, b.station.z);

      if (landed !== b.lastCount) {
        b.lastCount = landed;
        drawPlateCanvas(
          b.canvas,
          String(landed),
          null,
          pal.countBorder,
          pal.cardInner,
          pal.ink,
          pal.muted,
          pal.cardBg,
          pal.cardShadow,
          64,
        );
        b.tex.needsUpdate = true;
      }
    }
  }

  private stageHex(stage: keyof typeof STAGE_LINES): number {
    return this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
  }

  private stageCssColor(stage: keyof typeof STAGE_LINES): string {
    return this.isNight ? STAGE_LINES[stage].colorNight : STAGE_LINES[stage].colorDay;
  }

  private clearSpotlightMeshes(): void {
    if (this.spotlightRibbon) {
      this.spotlightGroup.remove(this.spotlightRibbon.mesh);
      this.spotlightRibbon.dispose();
      this.spotlightRibbon = null;
    }
    if (this.spotlightCar) {
      this.spotlightGroup.remove(this.spotlightCar.mesh);
      this.spotlightCar.dispose();
      this.spotlightCar = null;
    }
    this.spotlightCursor = null;
    disposeGroup(this.spotlightGroup);
  }

  private addSpotlightRoute(packed: PackedFeatureLayout, layout: TransitWorldLayout): void {
    const pal = getTheme(this.isNight);
    const borderHex = this.isNight ? 0x0b0f1a : 0x161d2e;
    const { points, stops, startedBefore } = buildSpotlightWaypoints(packed, layout.startDay, layout.endDay);

    this.spotlightRibbon = createGpuSpotlightRibbon(points, this.isNight, this.playheadDay);
    if (this.spotlightRibbon) {
      this.spotlightGroup.add(this.spotlightRibbon.mesh);
    }

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const gem = makeWaypointGem(this.stageHex(st.stage), borderHex, isFirst || isLast ? 1.05 : 0.74);
      gem.position.set(st.x, 0.5, st.z);
      this.spotlightGroup.add(gem);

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
          pal.cardShadow,
          0.06,
        );
        const liftY = isLast && st.stage === "shipped" ? Math.max(5.8, packed.pileHeight + 4.4) : 4.2;
        const shiftZ = isFirst ? 3.2 : 0;
        lbl.position.set(st.x, liftY, st.z + shiftZ);
        this.spotlightGroup.add(lbl);
      }
    }

    const cursorMat = new THREE.SpriteMaterial({ map: this.cursorTex, transparent: true, depthTest: false });
    const cursor = new THREE.Sprite(cursorMat);
    cursor.scale.set(3.1, 3.1, 1);
    cursor.renderOrder = 22;
    this.spotlightCursor = cursor;
    this.spotlightGroup.add(cursor);

    // Dedicated 100%-opaque 4-direction car sprite on top of dimmed traffic (never looks transparent!)
    this.spotlightCar = createGpuSpotlightCarMesh(this.featureAtlas);
    this.spotlightCar.uniforms.uTypeIdx.value = packed.vehicleTypeIdx;
    this.spotlightGroup.add(this.spotlightCar.mesh);

    this.updateSpotlightCursor(0);
  }

  private updateSpotlightCursor(elapsedSec: number): void {
    if (!this.spotlightCursor || this.spotlightFeatureId === null || !this.layout) return;
    const packed = this.layout.packedByFid.get(this.spotlightFeatureId);
    if (!packed) {
      this.spotlightCursor.visible = false;
      if (this.spotlightCar) this.spotlightCar.mesh.visible = false;
      return;
    }
    const pos = evaluateTrainWorldPos(packed, this.playheadDay, this.layout.startDay, this.layout.endDay);
    if (!pos.visible && !pos.docked) {
      this.spotlightCursor.visible = false;
      if (this.spotlightCar) this.spotlightCar.mesh.visible = false;
      return;
    }
    const bob = Math.sin(elapsedSec * 7.0) * 0.45;
    const baseLift = pos.docked ? pos.y + 2.7 : pos.y + 3.4;
    this.spotlightCursor.visible = true;
    this.spotlightCursor.position.set(pos.x, baseLift + bob, pos.z);

    if (this.spotlightCar) {
      const clampedDay = Math.max(this.layout.startDay, Math.min(this.layout.endDay, this.playheadDay));
      const fr = courseFrame(dayToU(clampedDay, this.layout.startDay, this.layout.endDay));
      const stageColors = buildStageColorUniforms(this.isNight);
      this.spotlightCar.mesh.visible = true;
      this.spotlightCar.uniforms.uAtlas.value = this.featureAtlas;
      this.spotlightCar.uniforms.uPos.value.set(pos.x, pos.y, pos.z);
      this.spotlightCar.uniforms.uTangentXZ.value.set(fr.tx, fr.tz);
      this.spotlightCar.uniforms.uTypeIdx.value = packed.vehicleTypeIdx;
      this.spotlightCar.uniforms.uStageCol.value.copy(stageColors[pos.stageIdx] ?? stageColors[0]);
      this.spotlightCar.uniforms.uScale.value = pos.docked || pos.staging ? 2.9 : 3.35;
    }
  }

  private applyTrafficOpacity(): void {
    const op = this.dinoGameActive ? 0.14 : 1.0;
    if (this.trailsHandle) this.trailsHandle.uniforms.uTrafficOpacity.value = op;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uTrafficOpacity.value = op;
      const dimmed = this.dinoGameActive || this.spotlightFeatureId !== null;
      this.featuresHandle.material.depthWrite = !dimmed;
    }
    if (this.shadowsHandle) this.shadowsHandle.uniforms.uTrafficOpacity.value = op;
    if (this.popupsHandle) this.popupsHandle.uniforms.uTrafficOpacity.value = op;
  }

  setSpotlight(featureId: number | null): void {
    this.spotlightFeatureId = featureId;
    this.clearSpotlightMeshes();

    const packed = featureId !== null && this.layout ? this.layout.packedByFid.get(featureId) : undefined;
    const idx = packed ? packed.index : -1;
    const dim = packed ? 1 : 0;

    for (const h of [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.stacksHandle,
      this.popupsHandle,
    ]) {
      if (!h) continue;
      h.uniforms.uSelectedIdx.value = idx;
      h.uniforms.uDimOthers.value = dim;
    }

    this.applyTrafficOpacity();
    if (packed && this.layout) {
      this.addSpotlightRoute(packed, this.layout);
    }

    this.dirty = true;
  }

  setDrawerOpen(open: boolean): void {
    if (this.drawerOpen === open) return;
    this.drawerOpen = open;
    if (!this.dinoGameActive) {
      const ideal = computeIdealCamera(this.flatMode, this.camera.aspect, open);
      this.targetLookAt.set(...ideal.target);
      this.targetCamPos.set(...ideal.pos);
      this.camLerpActive = true;
      this.dirty = true;
    }
  }

  setNightMode(isNight: boolean): void {
    this.isNight = isNight;
    const pal = getTheme(isNight);
    this.scene.background = new THREE.Color(pal.bg);

    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.propsAtlas.dispose();
    this.skyTex.dispose();
    this.cloudRingTex.dispose();
    this.sailboatTex.dispose();

    this.featureAtlas = createFeatureAtlasTexture(isNight);
    this.eventAtlas = createEventAtlasTexture(isNight);
    this.propsAtlas = createOverworldPropsAtlasTexture(isNight);
    this.skyTex = createSnesSkyTexture(isNight);
    this.cloudRingTex = createPixelCloudRingTexture(isNight);
    this.sailboatTex = createSailboatTexture(isNight);

    this.dinoHandle.uniforms.uNightMode.value = isNight ? 1 : 0;
    if (this.weatherHandle) this.weatherHandle.uniforms.uIsNight.value = isNight ? 1 : 0;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uAtlas.value = this.featureAtlas;
      this.featuresHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    }
    if (this.spotlightCar) this.spotlightCar.uniforms.uAtlas.value = this.featureAtlas;
    if (this.popupsHandle) this.popupsHandle.uniforms.uAtlas.value = this.eventAtlas;
    if (this.propsHandle) this.propsHandle.uniforms.uAtlas.value = this.propsAtlas;
    if (this.trailsHandle) {
      this.trailsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
      this.trailsHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0b0f1a : 0x1e293b);
    }
    if (this.stacksHandle) applyBrickThemeUniforms(this.stacksHandle.uniforms, isNight);
    if (this.shockwavesHandle) {
      this.shockwavesHandle.uniforms.uNormalColor.value.setHex(isNight ? 0x4ade80 : 0x22c55e);
      this.shockwavesHandle.uniforms.uExpressColor.value.setHex(isNight ? 0xf87171 : 0xdc2626);
    }

    this.rebuildCircuitFloor();
    this.rebuildScenery();
    this.rebuildLabels();
    this.updateDynamicCountBadges();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  setViewMode(flat: boolean, instant = false): void {
    this.flatMode = flat;
    if (flat && this.actionCamActive) {
      this.actionCamActive = false;
      this.onActionCamAutoExit?.();
    }
    this.horizonGroup.visible = !flat || this.dinoGameActive;
    if (this.dinoGameActive) return;
    const ideal = computeIdealCamera(flat, this.camera.aspect, this.drawerOpen);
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

  setActionCam(active: boolean, onAutoExit?: () => void): void {
    if (onAutoExit) this.onActionCamAutoExit = onAutoExit;
    this.actionCamActive = active;
    if (active) {
      this.flatMode = false;
      this.horizonGroup.visible = true;
      this.camLerpActive = true;
    } else if (!this.dinoGameActive) {
      this.setViewMode(this.flatMode);
    }
    this.dirty = true;
  }

  setDinoGameMode(active: boolean): void {
    this.dinoGameActive = active;
    if (active && this.actionCamActive) {
      this.actionCamActive = false;
      this.onActionCamAutoExit?.();
    }
    this.horizonGroup.visible = active || !this.flatMode;
    this.playheadBeam.visible = !active;
    if (this.stacksHandle) {
      this.stacksHandle.uniforms.uForceFull.value = active ? 1 : 0;
    }
    this.applyTrafficOpacity();
    this.updateDynamicCountBadges();
    if (!active) {
      this.shakeTimer = 0;
      this.setViewMode(this.flatMode);
    }
    this.dirty = true;
  }

  triggerBonkShake(): void {
    this.shakeTimer = 0.24;
    this.dirty = true;
  }

  resetCamera(): void {
    if (this.dinoGameActive) return;
    if (this.actionCamActive) {
      this.actionCamActive = false;
      this.onActionCamAutoExit?.();
    }
    this.setViewMode(this.flatMode);
  }

  /** Keeps ocean shimmer, river flow, waterfall, clouds, sailboat, weather, breeze & spotlight cursor alive even when paused! */
  updateAmbient(elapsedSec: number, dt: number, reducedMotion = false): void {
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      this.dirty = true;
    }

    if (reducedMotion) return;

    if (this.floorHandle) this.floorHandle.uniforms.uTime.value = elapsedSec;
    if (this.propsHandle) this.propsHandle.uniforms.uTime.value = elapsedSec;
    if (this.weatherHandle) this.weatherHandle.uniforms.uTime.value = elapsedSec;
    if (this.spotlightRibbon) this.spotlightRibbon.uniforms.uTime.value = elapsedSec;
    this.updateSpotlightCursor(elapsedSec);
    if (this.actionCamActive && !this.dinoGameActive) {
      this.updateActionCamTarget(elapsedSec, this.playheadDay);
    }

    if (this.cloudRingMesh) {
      this.cloudRingTex.offset.x = (this.cloudRingTex.offset.x + dt * 0.006) % 1;
    }

    if (this.sailboatSprite) {
      this.sailboatSprite.position.y = 2.2 + Math.sin(elapsedSec * 2.2) * 0.24;
      this.sailboatSprite.material.rotation = Math.sin(elapsedSec * 1.6) * 0.06;
    }

    this.dirty = true;
  }

  private updateActionCamTarget(elapsedSec: number, playheadDay: number): void {
    if (!this.layout) return;
    const clampedDay = Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay));
    const u = dayToU(clampedDay, this.layout.startDay, this.layout.endDay);
    const fr = courseFrame(u);

    // If a specific feature is spotlighted, lock right onto that car for a driver-follow cam!
    let anchorX = fr.x;
    let anchorY = 1.6;
    let anchorZ = fr.z;
    if (this.spotlightFeatureId !== null) {
      const packed = this.layout.packedByFid.get(this.spotlightFeatureId);
      if (packed) {
        const pos = evaluateTrainWorldPos(packed, clampedDay, this.layout.startDay, this.layout.endDay);
        if (pos.visible) {
          anchorX = pos.x;
          anchorY = Math.max(1.2, pos.y);
          anchorZ = pos.z;
        }
      }
    }

    // Generous broadcast Action Cam distance (scales wider on portrait mobile so the whole pack & track stay in frame!)
    const portraitScale = this.camera.aspect < 0.85 ? 1.38 : 1.0;
    const shotIdx = Math.floor(elapsedSec / 8.5) % 4;
    const sway = Math.sin(elapsedSec * 0.45) * 6.0;
    if (shotIdx === 0) {
      // 1. Mid-range Chase Cam behind the peloton showing rear taillights & upcoming circuit
      this.targetCamPos.set(
        anchorX - fr.tx * 76 * portraitScale + fr.nx * (18 + sway * 0.5) * portraitScale,
        40 * portraitScale,
        anchorZ - fr.tz * 76 * portraitScale + fr.nz * (18 + sway * 0.5) * portraitScale,
      );
      this.targetLookAt.set(anchorX + fr.tx * 22, anchorY + 1.4, anchorZ + fr.tz * 22);
    } else if (shotIdx === 1) {
      // 2. Sunny Southern Heli Tracking Sweep framing cars, Milestone stacks, parked cars & mountains
      this.targetCamPos.set(
        anchorX - fr.tx * 18 * portraitScale + fr.nx * 92 * portraitScale + sway,
        48 * portraitScale,
        anchorZ - fr.tz * 18 * portraitScale + fr.nz * 92 * portraitScale,
      );
      this.targetLookAt.set(anchorX + fr.tx * 8, anchorY + 1.8, anchorZ + fr.tz * 8);
    } else if (shotIdx === 2) {
      // 3. Ahead-of-the-pack Apex Cam watching headlights & trails charge into the curve
      this.targetCamPos.set(
        anchorX + fr.tx * 78 * portraitScale + fr.nx * (42 + sway * 0.5) * portraitScale,
        42 * portraitScale,
        anchorZ + fr.tz * 78 * portraitScale + fr.nz * (42 + sway * 0.5) * portraitScale,
      );
      this.targetLookAt.set(anchorX - fr.tx * 8, anchorY + 1.6, anchorZ - fr.tz * 8);
    } else {
      // 4. Elevated Broadcast Crane showcasing the weave of permanent trails & parked roadside cars
      this.targetCamPos.set(
        anchorX - fr.tx * 46 * portraitScale + fr.nx * 76 * portraitScale,
        62 * portraitScale,
        anchorZ - fr.tz * 46 * portraitScale + fr.nz * 76 * portraitScale,
      );
      this.targetLookAt.set(anchorX + fr.tx * 12, anchorY + 1.0, anchorZ + fr.tz * 12);
    }
    this.camLerpActive = true;
  }

  private computeAmbientDinoU(playheadDay: number): number {
    if (!this.layout) return -1;
    const { startDay, endDay } = this.layout;
    // Over the final 22 days of the year, Dino smoothly trots past M159 across the finish line into the Castle Plaza!
    const rampStart = endDay - 22;
    if (playheadDay <= rampStart) {
      const dinoDay = Math.max(startDay, playheadDay - DINO_LAG_DAYS);
      return dayToU(dinoDay, startDay, endDay);
    }
    const startU = dayToU(Math.max(startDay, rampStart - DINO_LAG_DAYS), startDay, endDay);
    const t = Math.max(0, Math.min(1, (playheadDay - rampStart) / 22));
    const smoothT = t * t * (3 - 2 * t);
    return startU + (CASTLE_FINISH_U - startU) * smoothT;
  }

  updatePlayhead(playheadDay: number, elapsedSec: number, playing: boolean, manualDino?: ManualDinoPose | null): void {
    this.playheadDay = playheadDay;
    const animFrame = Math.floor(elapsedSec * 5) % 2;

    if (this.trailsHandle) this.trailsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uPlayheadDay.value = playheadDay;
      this.featuresHandle.uniforms.uAnimFrame.value = animFrame;
    }
    if (this.shadowsHandle) this.shadowsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.stacksHandle) this.stacksHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.popupsHandle) this.popupsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.shockwavesHandle) this.shockwavesHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.spotlightRibbon) {
      this.spotlightRibbon.uniforms.uPlayheadDay.value = playheadDay;
      this.spotlightRibbon.uniforms.uTime.value = elapsedSec;
    }
    this.updateSpotlightCursor(elapsedSec);

    if (this.layout) {
      const frontierU = dayToU(
        Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay)),
        this.layout.startDay,
        this.layout.endDay,
      );
      const fr = courseFrame(frontierU);
      this.playheadBeam.position.set(fr.x, 0.1, fr.z);
      this.playheadBeam.rotation.y = -fr.headingRad;

      const dinoU = manualDino
        ? dayToU(
            Math.max(this.layout.startDay - 26, Math.min(this.layout.endDay + 6, playheadDay)),
            this.layout.startDay,
            this.layout.endDay,
          )
        : this.computeAmbientDinoU(playheadDay);
      const arrivedAtCastle = !manualDino && dinoU >= CASTLE_FINISH_U - 0.015;
      // Smoothly curve Dino from the Shipped rail into the Castle Courtyard across u in [0.98, CASTLE_FINISH_U] (zero teleport!)
      const castleMergeT = !manualDino ? Math.max(0, Math.min(1, (dinoU - 0.98) / (CASTLE_FINISH_U - 0.98))) : 0;
      const smoothMerge = castleMergeT * castleMergeT * (3 - 2 * castleMergeT);
      const ambientLane = DINO_RAIL_OFFSET + (4.5 - DINO_RAIL_OFFSET) * smoothMerge;
      const dinoPt = manualDino ? dinoTrackPoint(dinoU, true) : coursePoint(dinoU, ambientLane);
      const pose = arrivedAtCastle
        ? { y: 0, frame: 0, squashX: 1, squashY: 1 }
        : resolveDinoPose(dinoPt.x, dinoPt.z, elapsedSec, playing, this.layout.stations, manualDino);

      this.dinoWorldX = dinoPt.x;
      this.dinoWorldY = pose.y;
      this.dinoWorldZ = dinoPt.z;
      this.dinoHandle.uniforms.uDinoX.value = dinoPt.x;
      this.dinoHandle.uniforms.uDinoY.value = pose.y;
      this.dinoHandle.uniforms.uDinoZ.value = dinoPt.z;
      this.dinoHandle.uniforms.uFrame.value = pose.frame;
      this.dinoHandle.uniforms.uSquashX.value = pose.squashX;
      this.dinoHandle.uniforms.uSquashY.value = pose.squashY;

      this.updateDynamicCountBadges();

      if (this.dinoGameActive) {
        // Aspect-aware arcade chase camera so Dino stays cleanly visible in the left quarter on BOTH desktop AND portrait mobile!
        const isPortrait = this.camera.aspect < 0.85;
        const leadDist = isPortrait ? 4.5 : 15;
        const camZ = isPortrait ? 68 : 52;
        const camY = 27;
        const aheadX = dinoPt.x + dinoPt.frame.tx * leadDist;
        const aheadZ = dinoPt.z + dinoPt.frame.tz * leadDist;
        this.targetCamPos.set(aheadX - dinoPt.frame.tx * (isPortrait ? 1.2 : 3), camY, aheadZ + camZ);
        this.targetLookAt.set(aheadX + dinoPt.frame.tx * (isPortrait ? 1.2 : 5), 3.6, aheadZ - 2);
        this.camLerpActive = true;
      } else if (this.actionCamActive) {
        this.updateActionCamTarget(elapsedSec, playheadDay);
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

    let bestFeat: Feature | null = null;
    let bestFeatDist = 2.8;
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

    for (const st of this.layout.stations) {
      if (Math.hypot(hx - st.x, hz - st.z) < 4.0) {
        return { dino: false, station: st, feature: null };
      }
    }

    return { dino: false, station: null, feature: null };
  }

  resize(width: number, height: number): void {
    if (width < 10 || height < 10) return;
    const aspect = width / height;
    const prevPortrait = this.camera.aspect < 0.85;
    const nextPortrait = aspect < 0.85;
    this.camera.aspect = aspect;
    this.camera.fov = computeCameraFov(aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    if (!this.dinoGameActive && !this.actionCamActive && prevPortrait !== nextPortrait) {
      this.setViewMode(this.flatMode, true);
    }
    this.dirty = true;
  }

  render(dt = 0.016): void {
    if (this.contextLost) return;

    if (this.camLerpActive) {
      // Frame-rate independent exponential smoothing (cinematic ease for Action Cam, snappy for Dino & views!)
      let k = 8.5;
      if (this.dinoGameActive) k = 10.5;
      else if (this.actionCamActive) k = 3.2;
      const alpha = 1 - Math.exp(-k * Math.min(0.08, Math.max(0.001, dt)));
      this.camera.position.lerp(this.targetCamPos, alpha);
      this.controls.target.lerp(this.targetLookAt, alpha);
      if (!this.dinoGameActive && !this.actionCamActive && this.camera.position.distanceTo(this.targetCamPos) < 0.25) {
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.camLerpActive = false;
      }
      this.dirty = true;
    }

    const dampingChanged = this.controls.update();
    if (!this.dirty && !dampingChanged) return;

    if (this.shakeTimer > 0) {
      const mag = (this.shakeTimer / 0.24) * 1.4;
      const ox = (Math.random() - 0.5) * mag;
      const oy = (Math.random() - 0.5) * mag;
      this.camera.position.x += ox;
      this.camera.position.y += oy;
      this.renderer.render(this.scene, this.camera);
      this.camera.position.x -= ox;
      this.camera.position.y -= oy;
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.dirty = false;
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener("webglcontextlost", this.boundContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.boundContextRestored);
    this.controls.dispose();
    this.disposeDynamicHandles();
    this.clearSpotlightMeshes();
    this.weatherHandle?.dispose();
    this.dinoHandle.dispose();
    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.propsAtlas.dispose();
    this.cursorTex.dispose();
    this.dinoAtlas.dispose();
    this.skyTex.dispose();
    this.cloudRingTex.dispose();
    this.sailboatTex.dispose();
    this.mode7Tex?.dispose();
    disposeGroup(this.mode7Group);
    disposeGroup(this.horizonGroup);
    disposeGroup(this.sceneryGroup);
    disposeGroup(this.labelGroup);
    this.playheadBeam.geometry.dispose();
    (this.playheadBeam.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
