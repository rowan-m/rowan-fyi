/**
 * Three.js 16-bit SNES Overworld + Micro Machines Winding Circuit Scene Engine.
 * - Calendar-driven seasonal 16-bit pixel-art overworld map (Winter -> Spring -> Summer -> Autumn -> Winter)
 * - Dramatic multi-bend 2D course with constant-width normal-offset lanes & 16-bit wooden plank river bridges
 * - 16-bit pixel-stitched active feature trails (1 GPU draw call, zero future clutter)
 * - Sleek single-feature glowing pixel-outlined ribbon + diamond waypoint gems + bouncing 16-bit golden cursor
 * - 16-bit cel-shaded individual stacked feature bricks cascading onto curve-aligned 2x2 Milestone piles
 * - Exact official Chromium T-Rex trailing 16 days behind the frontier so it leaps COMPLETED piles!
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3, parseMs } from "./_data";
import {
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
  createPixelCloudTexture,
  createSnesSkyTexture,
  createSpotlightCursorTexture,
  loadOfficialDinoTexture,
} from "./_snes-assets";
import {
  DINO_LAG_DAYS,
  DINO_RAIL_OFFSET,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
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
  buildStageColorUniforms,
  createGpuActiveTrailsMesh,
  createGpuDinoBillboardMesh,
  createGpuFeatureSpritesMesh,
  createGpuFeatureStacksMesh,
  createGpuJumpArcsMesh,
  createGpuOverworldPropsMesh,
  createGpuPopupsMesh,
  createGpuShadowsMesh,
  createGpuSpotlightRibbon,
  type GpuActiveTrailsHandle,
  type GpuDinoBillboardHandle,
  type GpuFeatureStacksHandle,
  type GpuFeaturesHandle,
  type GpuJumpArcsHandle,
  type GpuOverworldPropsHandle,
  type GpuPopupsHandle,
  type GpuShadowsHandle,
  type GpuSpotlightRibbonHandle,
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
  cardShadow: string;
  expressAccent: string;
}

function getTheme(isNight: boolean): ThemePalette {
  if (isNight) {
    return {
      bg: 0x161d31,
      ink: "#e8eef8",
      inkHex: 0x94a3b8,
      muted: "#94a3b8",
      cardBg: "#1e2436",
      cardInner: "#3b4661",
      cardShadow: "#090c14",
      expressAccent: "#fca5a5",
    };
  }
  return {
    bg: 0xcbe4f6,
    ink: "#161d2e",
    inkHex: 0x475569,
    muted: "#475569",
    cardBg: "#fdfbf4",
    cardInner: "#c4bfa8",
    cardShadow: "#161d2e",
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
  const distW = 132 / tanHalfX;
  const distH = (flat ? 70 : 60) / tanHalfY;
  const dist = Math.max(distW, distH, 268);
  const target: [number, number, number] = [-5, 0, 2];
  if (flat) {
    return { pos: [-5, dist * 1.04, 2.5], target };
  }
  return { pos: [-5, dist * 0.62, 2 + dist * 0.78], target };
}

/** Crisp 16-bit SNES RPG-box label plate (notched pixel corners + inner bevel + pixel drop shadow). */
function makePlateSprite(
  text: string,
  subtext: string | null,
  borderColor: string,
  innerColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  shadowColor: string,
  leftSwatchColor: string | null = null,
): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const padX = leftSwatchColor ? 24 : 16;
  const fontMain = '700 20px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  const fontSub = '700 13px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

  let w = 112;
  if (ctx) {
    ctx.font = fontMain;
    w = Math.ceil(ctx.measureText(text).width) + padX + 18;
    if (subtext) {
      ctx.font = fontSub;
      w = Math.max(w, Math.ceil(ctx.measureText(subtext).width) + padX + 18);
    }
  }
  const h = subtext ? 50 : 36;
  canvas.width = Math.max(54, w);
  canvas.height = h;

  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    const cw = canvas.width - 3;
    const ch = canvas.height - 3;

    // 16-bit pixel drop shadow
    ctx.fillStyle = shadowColor;
    ctx.fillRect(4, 4, cw - 2, ch - 2);

    // Notched 16-bit dialog box body
    ctx.fillStyle = bgColor;
    ctx.fillRect(2, 0, cw - 4, ch);
    ctx.fillRect(0, 2, cw, ch - 4);

    // Outer 2-px pixel frame with notched corners
    ctx.fillStyle = borderColor;
    ctx.fillRect(2, 0, cw - 4, 3);
    ctx.fillRect(2, ch - 3, cw - 4, 3);
    ctx.fillRect(0, 2, 3, ch - 4);
    ctx.fillRect(cw - 3, 2, 3, ch - 4);

    // Inner 16-bit bevel rim
    ctx.fillStyle = innerColor;
    ctx.fillRect(4, 3, cw - 8, 2);
    ctx.fillRect(4, ch - 5, cw - 8, 2);
    ctx.fillRect(3, 4, 2, ch - 8);
    ctx.fillRect(cw - 5, 4, 2, ch - 8);

    if (leftSwatchColor) {
      ctx.fillStyle = leftSwatchColor;
      ctx.fillRect(3, 3, 10, ch - 6);
    }
    ctx.fillStyle = textColor;
    ctx.font = fontMain;
    ctx.textAlign = leftSwatchColor ? "left" : "center";
    ctx.textBaseline = "middle";
    const tx = leftSwatchColor ? 19 : cw * 0.5;
    ctx.fillText(text, tx, subtext ? 18 : ch * 0.5 + 1);
    if (subtext) {
      ctx.fillStyle = subColor;
      ctx.font = fontSub;
      ctx.fillText(subtext, tx, 36);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  const scale = 0.082;
  sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
  sprite.renderOrder = 20;
  return sprite;
}

/** Builds a delicate flat 16-bit diamond waypoint gem resting neatly on the road (replaces chunky 3D square posts!). */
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

/** Resolves official Chromium T-Rex sprite frame using exact tangent-projected distance along the winding curve. */
function resolveDinoPose(
  dinoX: number,
  dinoZ: number,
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

  let dinoY = 0;
  for (const st of stations) {
    if (st.shippedFeatures.length === 0) continue;
    const dx = dinoX - st.x;
    const dz = dinoZ - st.z;
    const along = Math.abs(dx * st.tx + dz * st.tz);
    const across = Math.abs(dx * st.nx + dz * st.nz);
    const jumpSpan = Math.max(5.0, st.pileWidth * 1.6);
    if (along < jumpSpan && across < 6.0) {
      const arc = Math.cos((along / jumpSpan) * (Math.PI * 0.5));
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
  private propsAtlas: THREE.CanvasTexture;
  private readonly cursorTex: THREE.CanvasTexture;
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
  private propsHandle: GpuOverworldPropsHandle | null = null;
  private spotlightRibbon: GpuSpotlightRibbonHandle | null = null;
  private spotlightCursor: THREE.Sprite | null = null;
  private readonly dinoHandle: GpuDinoBillboardHandle;

  private layout: TransitWorldLayout | null = null;
  private isNight = false;
  private flatMode = false;
  private dinoGameActive = false;
  private spotlightFeatureId: number | null = null;
  private playheadDay = 0;
  private dinoWorldX = -104;
  private dinoWorldY = 0;
  private dinoWorldZ = 20;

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
      "Interactive 16-bit seasonal Chromium feature timeline overworld. Drag to pan, right-drag to tilt, scroll to zoom, click a feature or release pile to inspect, or click the Chrome Dino to play.",
    );
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pal = getTheme(false);
    this.scene.background = new THREE.Color(pal.bg);

    const aspect = w / h;
    const ideal = computeIdealCamera(false, aspect);
    this.camera = new THREE.PerspectiveCamera(30, aspect, 1, 1600);
    this.camera.position.set(...ideal.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.45;
    this.controls.minDistance = 32;
    this.controls.maxDistance = 520;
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

    const hemi = new THREE.HemisphereLight(0xffffff, 0xc8d2c0, 1.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(-55, 110, 75);
    this.scene.add(hemi, dir);

    // Subtle perpendicular frontier sweep bar rotated dynamically along the winding course
    const beamGeom = new THREE.PlaneGeometry(0.32, 36);
    beamGeom.rotateX(-Math.PI * 0.5);
    const beamMat = new THREE.MeshBasicMaterial({ color: pal.inkHex, transparent: true, opacity: 0.24 });
    this.playheadBeam = new THREE.Mesh(beamGeom, beamMat);
    this.playheadBeam.position.set(-104, 0.07, 0);
    this.playheadBeam.renderOrder = 1;
    this.scene.add(this.playheadBeam);

    this.featureAtlas = createFeatureAtlasTexture(false);
    this.eventAtlas = createEventAtlasTexture(false);
    this.propsAtlas = createOverworldPropsAtlasTexture(false);
    this.cursorTex = createSpotlightCursorTexture();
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
    this.propsHandle = createGpuOverworldPropsMesh(buildOverworldProps(layout), this.propsAtlas);

    this.scene.add(
      this.shadowsHandle.mesh,
      this.trailsHandle.mesh,
      this.propsHandle.group,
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
    const meshes = [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.jumpArcsHandle,
      this.stacksHandle,
      this.popupsHandle,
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
    this.jumpArcsHandle = null;
    this.stacksHandle = null;
    this.popupsHandle = null;
    this.propsHandle = null;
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

    const skyGeom = new THREE.PlaneGeometry(440, 96);
    const skyMat = new THREE.MeshBasicMaterial({ map: this.skyTex, fog: false });
    const skyWall = new THREE.Mesh(skyGeom, skyMat);
    skyWall.position.set(MODE7_ORIGIN_X, 44, MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 - 6);
    skyWall.renderOrder = 0;
    this.horizonGroup.add(skyWall);
    this.horizonGroup.visible = !this.flatMode || this.dinoGameActive;
  }

  private rebuildScenery(): void {
    disposeGroup(this.sceneryGroup);
    if (!this.layout) return;

    // 1. Compact 16-bit lane entry bollards aligned perpendicularly along the west entrance
    const entryU = -1.04;
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const hex = this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
      const pt = coursePoint(entryU, STAGE_Z[stage]);
      const pylonMat = new THREE.MeshLambertMaterial({ color: hex, flatShading: true });
      const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.8, 1.5, 6), pylonMat);
      pylon.position.set(pt.x, 0.75, pt.z);
      this.sceneryGroup.add(pylon);
    }

    // 2. Authentic 16-bit pixel clouds drifting in front of the pixel mountain panorama
    const cloudCoords: readonly [number, number, number, number][] = [
      [-98, 28, -68, 16],
      [-34, 32, -70, 18],
      [36, 30, -69, 16],
      [98, 31, -67, 17],
    ];
    for (const [cx, cy, cz, cw] of cloudCoords) {
      const mat = new THREE.SpriteMaterial({ map: this.cloudTex, transparent: true });
      const spr = new THREE.Sprite(mat);
      spr.scale.set(cw, cw * 0.5, 1);
      spr.position.set(cx, cy, cz);
      this.horizonGroup.add(spr);
    }
  }

  private rebuildLabels(): void {
    disposeGroup(this.labelGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Left-edge human-readable lifecycle plates stacked neatly near the curved SW entrance
    const entryU = -1.05;
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const line = STAGE_LINES[stage];
      const col = this.isNight ? line.colorNight : line.colorDay;
      const pt = coursePoint(entryU, STAGE_Z[stage]);
      const plate = makePlateSprite(
        line.short.toUpperCase(),
        null,
        pal.ink,
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
        pal.cardShadow,
        col,
      );
      plate.position.set(pt.x - 12.0, 1.4, pt.z);
      this.labelGroup.add(plate);
    }

    // 2. Milestone plates lifted cleanly along -Z (strictly left-to-right chronological, zero radial spoke convergence!)
    let expressMarked = false;
    const placedPlates: { x: number; z: number }[] = [];
    const liftTiers = [5.8, 14.6, 23.4, 32.2, 41.0];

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
        pal.cardShadow,
      );

      const anchor = coursePoint(st.u, STAGE_Z.incubating - 2.2);
      let px = anchor.x;
      let pz = anchor.z - liftTiers[0];
      let chosenTier = 0;
      for (let t = 0; t < liftTiers.length; t++) {
        const candZ = anchor.z - liftTiers[t];
        const collides = placedPlates.some((p) => Math.abs(anchor.x - p.x) < 13.6 && Math.abs(candZ - p.z) < 6.8);
        if (!collides || t === liftTiers.length - 1) {
          px = anchor.x;
          pz = candZ;
          chosenTier = t;
          break;
        }
      }
      placedPlates.push({ x: px, z: pz });
      plate.position.set(px, 1.5, pz);
      this.labelGroup.add(plate);

      // Clean parallel vertical stem when a milestone steps up to tier 1 or 2
      if (chosenTier > 0) {
        const lineGeom = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(anchor.x, 0.25, anchor.z),
          new THREE.Vector3(px, 0.25, pz + 2.2),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
          color: isExpressStart ? 0xdc2626 : pal.inkHex,
          transparent: true,
          opacity: isExpressStart ? 0.78 : 0.45,
        });
        this.labelGroup.add(new THREE.Line(lineGeom, lineMat));
      }

      // Compact shipped feature stack count tag neatly along the foreground normal of each Milestone pile
      const countPlate = makePlateSprite(
        String(st.shippedFeatures.length),
        null,
        this.isNight ? "#34d399" : "#15803d",
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
        pal.cardShadow,
      );
      countPlate.scale.multiplyScalar(0.68);
      const countPt = coursePoint(st.u, DINO_RAIL_OFFSET + 3.4);
      countPlate.position.set(countPt.x, 1.0, countPt.z);
      this.labelGroup.add(countPlate);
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
    this.spotlightCursor = null;
    disposeGroup(this.spotlightGroup);
  }

  /** Renders a sleek, delicate single-feature 16-bit map ribbon + flat diamond waypoint gems + bouncing cursor! */
  private addSpotlightRoute(packed: PackedFeatureLayout, layout: TransitWorldLayout): void {
    const pal = getTheme(this.isNight);
    const borderHex = this.isNight ? 0x0b0f1a : 0x161d2e;
    const { points, stops, startedBefore } = buildSpotlightWaypoints(packed, layout.startDay, layout.endDay);

    // 1. Continuous thin 16-bit pixel-outlined route ribbon hugging the feature's exact curve!
    this.spotlightRibbon = createGpuSpotlightRibbon(points, this.isNight, this.playheadDay);
    if (this.spotlightRibbon) {
      this.spotlightGroup.add(this.spotlightRibbon.mesh);
    }

    // 2. Delicate flat 16-bit diamond waypoint gems (zero chunky square pillars!)
    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const gem = makeWaypointGem(this.stageHex(st.stage), borderHex, isFirst || isLast ? 0.92 : 0.68);
      gem.position.set(st.x, 0.48, st.z);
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
        );
        lbl.scale.multiplyScalar(0.62);
        const liftY = isLast && st.stage === "shipped" ? Math.max(5.6, packed.pileHeight + 4.4) : 4.2;
        const shiftZ = isFirst ? 3.2 : 0;
        lbl.position.set(st.x, liftY, st.z + shiftZ);
        this.spotlightGroup.add(lbl);
      }
    }

    // 3. Classic bouncing 16-bit golden SNES selection cursor arrow above the feature's live position!
    const cursorMat = new THREE.SpriteMaterial({ map: this.cursorTex, transparent: true, depthTest: false });
    const cursor = new THREE.Sprite(cursorMat);
    cursor.scale.set(2.8, 2.8, 1);
    cursor.renderOrder = 22;
    this.spotlightCursor = cursor;
    this.spotlightGroup.add(cursor);
    this.updateSpotlightCursor(0);
  }

  private updateSpotlightCursor(elapsedSec: number): void {
    if (!this.spotlightCursor || this.spotlightFeatureId === null || !this.layout) return;
    const packed = this.layout.packedByFid.get(this.spotlightFeatureId);
    if (!packed) {
      this.spotlightCursor.visible = false;
      return;
    }
    const pos = evaluateTrainWorldPos(packed, this.playheadDay, this.layout.startDay, this.layout.endDay);
    if (!pos.visible && !pos.docked) {
      this.spotlightCursor.visible = false;
      return;
    }
    const bob = Math.sin(elapsedSec * 7.0) * 0.45;
    const baseLift = pos.docked ? pos.y + 2.2 : pos.y + 3.1;
    this.spotlightCursor.visible = true;
    this.spotlightCursor.position.set(pos.x, baseLift + bob, pos.z);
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
    this.propsAtlas.dispose();
    this.skyTex.dispose();
    this.cloudTex.dispose();

    this.featureAtlas = createFeatureAtlasTexture(isNight);
    this.eventAtlas = createEventAtlasTexture(isNight);
    this.propsAtlas = createOverworldPropsAtlasTexture(isNight);
    this.skyTex = createSnesSkyTexture(isNight);
    this.cloudTex = createPixelCloudTexture(isNight);

    this.dinoHandle.uniforms.uNightMode.value = isNight ? 1 : 0;
    if (this.featuresHandle) this.featuresHandle.uniforms.uAtlas.value = this.featureAtlas;
    if (this.popupsHandle) this.popupsHandle.uniforms.uAtlas.value = this.eventAtlas;
    if (this.propsHandle) this.propsHandle.uniforms.uAtlas.value = this.propsAtlas;
    if (this.trailsHandle) {
      this.trailsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
      this.trailsHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0b0f1a : 0x1e293b);
    }
    if (this.jumpArcsHandle) this.jumpArcsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    if (this.stacksHandle) {
      this.stacksHandle.uniforms.uBrickColorA.value.setHex(isNight ? 0x22c55e : 0x15803d);
      this.stacksHandle.uniforms.uBrickColorB.value.setHex(isNight ? 0x34d399 : 0x22c55e);
      this.stacksHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0b0f1a : 0x14532d);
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
    const nextLen = Math.max(32, Math.min(520, len * factor));
    offset.setLength(nextLen);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camLerpActive = false;
    this.dirty = true;
  }

  /** Updates single GPU playhead uniform + animated spotlight pulse/cursor + trailing Chrome Dino along the 2D curve! */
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
    if (this.spotlightRibbon) {
      this.spotlightRibbon.uniforms.uPlayheadDay.value = playheadDay;
      this.spotlightRibbon.uniforms.uTime.value = elapsedSec;
    }
    this.updateSpotlightCursor(elapsedSec);

    if (this.layout) {
      const frontierU = dayToU(Math.min(this.layout.endDay, playheadDay), this.layout.startDay, this.layout.endDay);
      const fr = courseFrame(frontierU);
      this.playheadBeam.position.set(fr.x, 0.07, fr.z);
      this.playheadBeam.rotation.y = -fr.headingRad;

      const dinoDay = manualDino
        ? Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay))
        : Math.max(this.layout.startDay, Math.min(this.layout.endDay, playheadDay - DINO_LAG_DAYS));
      const dinoU = dayToU(dinoDay, this.layout.startDay, this.layout.endDay);
      const dinoPt = dinoTrackPoint(dinoU);
      const pose = resolveDinoPose(dinoPt.x, dinoPt.z, elapsedSec, playing, this.layout.stations, manualDino);

      this.dinoWorldX = dinoPt.x;
      this.dinoWorldY = pose.y;
      this.dinoWorldZ = dinoPt.z;
      this.dinoHandle.uniforms.uDinoX.value = dinoPt.x;
      this.dinoHandle.uniforms.uDinoY.value = pose.y;
      this.dinoHandle.uniforms.uDinoZ.value = dinoPt.z;
      this.dinoHandle.uniforms.uFrame.value = pose.frame;

      if (this.dinoGameActive) {
        const aheadX = dinoPt.x + dinoPt.frame.tx * 12;
        const aheadZ = dinoPt.z + dinoPt.frame.tz * 12;
        this.targetCamPos.set(aheadX, 26, aheadZ + 48);
        this.targetLookAt.set(aheadX + dinoPt.frame.tx * 3, 4.0, aheadZ - 5);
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

    // 1. Check Chrome Dino screen-projected hitbox first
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

    // 2. Active & jumping feature vehicles along the winding overworld course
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

    // 3. Stacked Milestone feature piles along the winding Shipped curve
    for (const st of this.layout.stations) {
      if (Math.hypot(hx - st.x, hz - st.z) < 3.6) {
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
    this.clearSpotlightMeshes();
    this.dinoHandle.dispose();
    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.propsAtlas.dispose();
    this.cursorTex.dispose();
    this.dinoAtlas.dispose();
    this.skyTex.dispose();
    this.cloudTex.dispose();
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
