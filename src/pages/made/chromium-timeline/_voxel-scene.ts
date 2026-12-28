/**
 * Three.js SNES Mode 7 + Billboard Sprite + Low-Poly Super FX Scene Engine.
 * - Sweeping Mode 7 pixel-art tiled highway plane (NearestFilter) with banded SNES horizon sky & low-poly mesas
 * - Minimal WebGL draw calls (~8 total): Mode 7 floor, static low-poly structures, 604 billboard feature sprites,
 *   Mode 7 ground shadows, 1,000+ parabolic stage-jump arc trails, 16 rising Milestone Bar-Chart towers,
 *   pixel-art activity popups, and the true-proportion Chrome Dino billboard sprite.
 * - Supports 3D Mode 7 camera, overhead Flat Map toggle, and dynamic side-scroll tracking for the hidden Dino mini-game.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3 } from "./_data";
import {
  MODE7_ORIGIN_X,
  MODE7_ORIGIN_Z,
  MODE7_PLANE_D,
  MODE7_PLANE_W,
  createDinoAtlasTexture,
  createEventAtlasTexture,
  createFeatureAtlasTexture,
  createMode7GroundTexture,
  createPixelCloudTexture,
  createSnesSkyTexture,
} from "./_snes-assets";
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
  buildStageColorUniforms,
  createGpuDinoBillboardMesh,
  createGpuFeatureSpritesMesh,
  createGpuJumpArcsMesh,
  createGpuMilestoneBarsMesh,
  createGpuPopupsMesh,
  createGpuShadowsMesh,
  type GpuDinoBillboardHandle,
  type GpuFeaturesHandle,
  type GpuJumpArcsHandle,
  type GpuMilestoneBarsHandle,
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
  archHex: number;
}

function getTheme(isNight: boolean): ThemePalette {
  if (isNight) {
    return {
      bg: 0x181b24,
      ink: "#e8eaed",
      inkHex: 0xe8eaed,
      muted: "#94a3b8",
      cardBg: "#232632",
      cardInner: "#373c4d",
      mesaHex: 0x2a2e3d,
      archHex: 0xf87171,
    };
  }
  return {
    bg: 0xedf2f6,
    ink: "#1e293b",
    inkHex: 0x535353,
    muted: "#64748b",
    cardBg: "#ffffff",
    cardInner: "#cbd5e1",
    mesaHex: 0xd9d1bf,
    archHex: 0xdc2626,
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
  // Fit X in [-99, +83] and Z in [-42, +42] cleanly with room for SNES horizon & left lifecycle signs
  const distW = 99 / tanHalfX;
  const distH = (flat ? 50 : 42) / tanHalfY;
  const dist = Math.max(distW, distH, 204);
  const target: [number, number, number] = [-7, 0, 2];
  if (flat) {
    return { pos: [-7, dist * 1.05, 2.5], target };
  }
  // Sweeping SNES Mode 7 ~35 deg elevation so road perspective, horizon mesas, jump arcs, and bar chart all shine
  return { pos: [-7, dist * 0.58, 2 + dist * 0.82], target };
}

/** Crisp 16-bit SNES RPG dialogue-style nameplate sprite (double pixel bevel border). */
function makeSnesPlate(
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
  const fontMain = '700 21px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  const fontSub = '700 15px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

  let w = 140;
  if (ctx) {
    ctx.font = fontMain;
    w = Math.ceil(ctx.measureText(text).width) + padX + 16;
    if (subtext) {
      ctx.font = fontSub;
      w = Math.max(w, Math.ceil(ctx.measureText(subtext).width) + padX + 16);
    }
  }
  const h = subtext ? 54 : 38;
  canvas.width = Math.max(60, w);
  canvas.height = h;

  if (ctx) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Outer 16-bit pixel border + inner bevel
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    ctx.strokeStyle = innerColor;
    ctx.lineWidth = 2;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);

    if (leftSwatchColor) {
      ctx.fillStyle = leftSwatchColor;
      ctx.fillRect(4, 4, 12, canvas.height - 8);
    }
    ctx.fillStyle = textColor;
    ctx.font = fontMain;
    ctx.textAlign = leftSwatchColor ? "left" : "center";
    ctx.textBaseline = "middle";
    const tx = leftSwatchColor ? 22 : canvas.width * 0.5;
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
  const scale = 0.072;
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

function resolveDinoPose(
  px: number,
  elapsedSec: number,
  playing: boolean,
  stations: readonly MilestoneStation[],
  manualDino?: { y: number; ducking: boolean; bonked: boolean } | null,
): { y: number; frame: number } {
  if (manualDino) {
    let frame = Math.floor(elapsedSec * 12) % 2 === 0 ? 1 : 2;
    if (manualDino.bonked) frame = 5;
    else if (manualDino.y > 0.35) frame = 3;
    else if (manualDino.ducking) frame = 4;
    return { y: manualDino.y, frame };
  }

  let dinoY = 0;
  for (const st of stations) {
    if (st.shippedFeatures.length === 0) continue;
    const jumpSpan = Math.max(4.6, st.barWidth * 1.45);
    const dist = Math.abs(px - st.x);
    if (dist < jumpSpan) {
      const arc = Math.cos((dist / jumpSpan) * (Math.PI * 0.5));
      dinoY = Math.max(dinoY, arc * (st.barHeight + 2.4));
    }
  }

  if (dinoY > 0.4) return { y: dinoY, frame: 3 };
  if (playing) return { y: dinoY, frame: Math.floor(elapsedSec * 11) % 2 === 0 ? 1 : 2 };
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
  private dinoAtlas: THREE.CanvasTexture;
  private skyTex: THREE.CanvasTexture;
  private cloudTex: THREE.CanvasTexture;
  private mode7Tex: THREE.CanvasTexture | null = null;

  private featuresHandle: GpuFeaturesHandle | null = null;
  private shadowsHandle: GpuShadowsHandle | null = null;
  private jumpArcsHandle: GpuJumpArcsHandle | null = null;
  private barsHandle: GpuMilestoneBarsHandle | null = null;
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
      "Interactive SNES Mode 7 timeline of Chromium feature development. Drag to pan, right-drag to tilt, scroll to zoom, click a feature or milestone bar to inspect, or click the Chrome Dino to play.",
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

    // Bright flat-shaded Super FX lighting
    const hemi = new THREE.HemisphereLight(0xffffff, 0xd4d0c5, 1.9);
    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(-55, 110, 75);
    this.scene.add(hemi, dir);

    // Subtle vertical scanline on the Mode 7 tarmac tracking playhead date
    const beamGeom = new THREE.PlaneGeometry(0.45, 76);
    beamGeom.rotateX(-Math.PI * 0.5);
    const beamMat = new THREE.MeshBasicMaterial({ color: pal.inkHex, transparent: true, opacity: 0.25 });
    this.playheadBeam = new THREE.Mesh(beamGeom, beamMat);
    this.playheadBeam.position.set(-HALF_SPAN_X, 0.07, 2);
    this.playheadBeam.renderOrder = 1;
    this.scene.add(this.playheadBeam);

    // Procedural SNES NearestFilter sprite atlases
    this.featureAtlas = createFeatureAtlasTexture(false);
    this.eventAtlas = createEventAtlasTexture(false);
    this.dinoAtlas = createDinoAtlasTexture(false);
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

    this.featuresHandle = createGpuFeatureSpritesMesh(layout, this.featureAtlas);
    this.shadowsHandle = createGpuShadowsMesh(layout);
    this.jumpArcsHandle = createGpuJumpArcsMesh(layout, this.isNight);
    this.barsHandle = createGpuMilestoneBarsMesh(layout, this.isNight);
    this.popupsHandle = createGpuPopupsMesh(layout, this.eventAtlas);

    this.scene.add(
      this.shadowsHandle.mesh,
      this.barsHandle.mesh,
      this.jumpArcsHandle.mesh,
      this.featuresHandle.mesh,
      this.popupsHandle.mesh,
    );

    this.rebuildMode7Floor();
    this.rebuildLowPolyScenery();
    this.rebuildLabels();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  private disposeDynamicHandles(): void {
    const handles = [this.featuresHandle, this.shadowsHandle, this.jumpArcsHandle, this.barsHandle, this.popupsHandle];
    for (const h of handles) {
      if (!h) continue;
      this.scene.remove(h.mesh);
      h.dispose();
    }
    this.featuresHandle = null;
    this.shadowsHandle = null;
    this.jumpArcsHandle = null;
    this.barsHandle = null;
    this.popupsHandle = null;
  }

  private rebuildMode7Floor(): void {
    disposeGroup(this.mode7Group);
    this.mode7Tex?.dispose();
    this.mode7Tex = null;
    if (!this.layout) return;

    this.mode7Tex = createMode7GroundTexture(this.layout, this.isNight);
    const geom = new THREE.PlaneGeometry(MODE7_PLANE_W, MODE7_PLANE_D);
    geom.rotateX(-Math.PI * 0.5);
    const mat = new THREE.MeshBasicMaterial({ map: this.mode7Tex });
    const floor = new THREE.Mesh(geom, mat);
    floor.position.set(MODE7_ORIGIN_X, 0, MODE7_ORIGIN_Z);
    floor.renderOrder = 0;
    this.mode7Group.add(floor);

    // Banded SNES horizon sky wall behind the far edge of the Mode 7 plane (hidden in flat overhead view)
    disposeGroup(this.horizonGroup);
    const skyGeom = new THREE.PlaneGeometry(360, 74);
    const skyMat = new THREE.MeshBasicMaterial({ map: this.skyTex, fog: false });
    const skyWall = new THREE.Mesh(skyGeom, skyMat);
    skyWall.position.set(MODE7_ORIGIN_X, 34, MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 - 8);
    skyWall.renderOrder = 0;
    this.horizonGroup.add(skyWall);
    this.horizonGroup.visible = !this.flatMode || this.dinoGameActive;
  }

  /** Simple flat-shaded Super FX low-poly mesas, stage starting pylons, M153 express gantry, and pixel clouds. */
  private rebuildLowPolyScenery(): void {
    disposeGroup(this.sceneryGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Simple flat-shaded low-poly desert mesas along the far SNES horizon
    const mesaSpecs: readonly [number, number, number, number][] = [
      [-82, -55, 13, 12],
      [-46, -57, 17, 16],
      [-10, -56, 11, 10],
      [28, -58, 16, 14],
      [68, -56, 14, 13],
      [96, -55, 11, 9],
    ];
    const mesaMat = new THREE.MeshLambertMaterial({ color: pal.mesaHex, flatShading: true });
    for (const [mx, mz, rad, h] of mesaSpecs) {
      const geom = new THREE.CylinderGeometry(rad * 0.32, rad, h, 4);
      geom.rotateY(Math.PI * 0.25);
      const mesh = new THREE.Mesh(geom, mesaMat);
      mesh.position.set(mx, h * 0.5, mz);
      this.horizonGroup.add(mesh);
    }

    // 2. Simple faceted polygon start pylons at the left entrance of each lifecycle highway
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const hex = this.isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay;
      const pylonMat = new THREE.MeshLambertMaterial({ color: hex, flatShading: true });
      const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.35, 2.4, 6), pylonMat);
      pylon.position.set(-HALF_SPAN_X - 4.5, 1.2, STAGE_Z[stage]);
      this.sceneryGroup.add(pylon);
    }

    // 3. Low-poly crimson gantry arch at M153 marking the shift to the 2-week Chrome release cadence!
    const expressStation = this.layout.stations.find((st, i) => i > 0 && st.milestone.cadenceDays <= 16);
    if (expressStation) {
      const archMat = new THREE.MeshLambertMaterial({ color: pal.archHex, flatShading: true });
      const backZ = STAGE_Z.incubating - 4.4;
      const frontZ = STAGE_Z.approved + 4.4;
      const postH = 11.5;

      const postBack = new THREE.Mesh(new THREE.BoxGeometry(1.1, postH, 1.1), archMat);
      postBack.position.set(expressStation.x, postH * 0.5, backZ);
      const postFront = new THREE.Mesh(new THREE.BoxGeometry(1.1, postH, 1.1), archMat);
      postFront.position.set(expressStation.x, postH * 0.5, frontZ);
      const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.1, frontZ - backZ + 1.2), archMat);
      crossBeam.position.set(expressStation.x, postH, (backZ + frontZ) * 0.5);
      this.sceneryGroup.add(postBack, postFront, crossBeam);
    }

    // 4. Crisp NearestFilter pixel-art SNES clouds floating above the horizon
    const cloudCoords: readonly [number, number, number, number][] = [
      [-64, 15, -49, 13],
      [-18, 19, -51, 15],
      [34, 16, -50, 12],
      [78, 18, -48, 13],
    ];
    for (const [cx, cy, cz, cw] of cloudCoords) {
      const mat = new THREE.SpriteMaterial({ map: this.cloudTex, transparent: true });
      const spr = new THREE.Sprite(mat);
      spr.scale.set(cw, cw / 3, 1);
      spr.position.set(cx, cy, cz);
      this.horizonGroup.add(spr);
    }
  }

  private rebuildLabels(): void {
    disposeGroup(this.labelGroup);
    if (!this.layout) return;
    const pal = getTheme(this.isNight);

    // 1. Left-edge human-readable lifecycle highway plates (standard top-to-bottom order!)
    for (const stage of TRUNK_DISPLAY_ORDER) {
      const line = STAGE_LINES[stage];
      const col = this.isNight ? line.colorNight : line.colorDay;
      const plate = makeSnesPlate(
        line.short.toUpperCase(),
        null,
        pal.ink,
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
        col,
      );
      plate.position.set(-HALF_SPAN_X - 13.5, 1.4, STAGE_Z[stage]);
      this.labelGroup.add(plate);
    }

    // 2. Milestone release plates along the back edge (staggered cleanly in 2-week M153+ express zone)
    let expressMarked = false;
    let expressIdx = 0;
    const expressBorder = this.isNight ? "#f87171" : "#dc2626";
    for (let i = 0; i < this.layout.stations.length; i++) {
      const st = this.layout.stations[i];
      const isExpressZone = st.milestone.cadenceDays <= 16 && i > 0;
      const isExpressStart = !expressMarked && isExpressZone;
      if (isExpressStart) expressMarked = true;

      const border = isExpressStart ? expressBorder : pal.ink;
      const sub = formatShortMon3(st.milestone.stableMs);
      const plate = makeSnesPlate(
        `M${st.milestone.mstone}`,
        sub,
        border,
        pal.cardInner,
        isExpressStart ? border : pal.ink,
        pal.muted,
        pal.cardBg,
      );
      const labelZ = isExpressZone && expressIdx % 2 === 1 ? STAGE_Z.incubating - 11.4 : STAGE_Z.incubating - 6.0;
      if (isExpressZone) expressIdx++;
      plate.position.set(st.x, 1.6, labelZ);
      this.labelGroup.add(plate);

      if (isExpressStart) {
        const badge = makeSnesPlate(
          "2-WK EXPRESS →",
          null,
          expressBorder,
          pal.cardInner,
          expressBorder,
          pal.muted,
          pal.cardBg,
        );
        badge.scale.multiplyScalar(0.8);
        badge.position.set(st.x + 12, 2.2, STAGE_Z.incubating - 16.5);
        this.labelGroup.add(badge);
      }

      // Foreground bar-chart shipped feature count badge right in front of each Milestone bar
      const countPlate = makeSnesPlate(
        String(st.shippedFeatures.length),
        null,
        this.isNight ? "#4ade80" : "#15803d",
        pal.cardInner,
        pal.ink,
        pal.muted,
        pal.cardBg,
      );
      countPlate.scale.multiplyScalar(0.76);
      countPlate.position.set(st.x, 1.1, STAGE_Z.shipped + 5.2);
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
        new THREE.BoxGeometry(len, 0.45, 0.72),
        new THREE.MeshLambertMaterial({ color: this.stageHex(b.stage), flatShading: true }),
      );
      segMesh.position.set((a.x + b.x) * 0.5, 1.0, (a.z + b.z) * 0.5);
      segMesh.rotation.y = -Math.atan2(dz, dx);
      this.spotlightGroup.add(segMesh);
    }

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const sz = isLast && st.stage === "shipped" ? 1.6 : 1.0;
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(sz, 2.4, sz),
        new THREE.MeshLambertMaterial({ color: this.stageHex(st.stage), flatShading: true }),
      );
      post.position.set(st.x, 1.4, st.z);
      this.spotlightGroup.add(post);

      if (isFirst || isLast) {
        const tag = formatStopTag(st.stage, st.date, st.milestone, isFirst, startedBefore);
        const lbl = makeSnesPlate(
          tag,
          null,
          this.stageCssColor(st.stage),
          pal.cardInner,
          pal.ink,
          pal.muted,
          pal.cardBg,
        );
        lbl.scale.multiplyScalar(0.88);
        lbl.position.set(st.x, 4.6, st.z);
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

    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uSelectedIdx.value = idx;
      this.featuresHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.shadowsHandle) {
      this.shadowsHandle.uniforms.uSelectedIdx.value = idx;
      this.shadowsHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.jumpArcsHandle) {
      this.jumpArcsHandle.uniforms.uSelectedIdx.value = idx;
      this.jumpArcsHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.popupsHandle) {
      this.popupsHandle.uniforms.uSelectedIdx.value = idx;
      this.popupsHandle.uniforms.uDimOthers.value = dim;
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

    // Rebuild NearestFilter SNES atlases for Night/Day palette
    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.dinoAtlas.dispose();
    this.skyTex.dispose();
    this.cloudTex.dispose();

    this.featureAtlas = createFeatureAtlasTexture(isNight);
    this.eventAtlas = createEventAtlasTexture(isNight);
    this.dinoAtlas = createDinoAtlasTexture(isNight);
    this.skyTex = createSnesSkyTexture(isNight);
    this.cloudTex = createPixelCloudTexture(isNight);

    this.dinoHandle.uniforms.uAtlas.value = this.dinoAtlas;
    if (this.featuresHandle) this.featuresHandle.uniforms.uAtlas.value = this.featureAtlas;
    if (this.popupsHandle) this.popupsHandle.uniforms.uAtlas.value = this.eventAtlas;
    if (this.jumpArcsHandle) {
      this.jumpArcsHandle.uniforms.uStageColors.value = buildStageColorUniforms(isNight);
    }
    if (this.barsHandle) {
      this.barsHandle.uniforms.uBarColor.value.setHex(isNight ? 0x34d399 : 0x16a34a);
      this.barsHandle.uniforms.uBarExpressColor.value.setHex(isNight ? 0x2dd4bf : 0x0d9488);
      this.barsHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0f172a : 0x14532d);
    }

    this.rebuildMode7Floor();
    this.rebuildLowPolyScenery();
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
    if (this.barsHandle) {
      this.barsHandle.uniforms.uForceFull.value = active ? 1 : 0;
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
    const nextLen = Math.max(28, Math.min(420, len * factor));
    offset.setLength(nextLen);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camLerpActive = false;
    this.dirty = true;
  }

  /** Updates single GPU playhead uniform + Chrome Dino animation/bar-jumping — O(1) CPU work! */
  updatePlayhead(
    playheadDay: number,
    elapsedSec: number,
    playing: boolean,
    manualDino?: { y: number; ducking: boolean; bonked: boolean } | null,
  ): void {
    this.playheadDay = playheadDay;
    const animFrame = Math.floor(elapsedSec * 5) % 2;

    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uPlayheadDay.value = playheadDay;
      this.featuresHandle.uniforms.uAnimFrame.value = animFrame;
    }
    if (this.shadowsHandle) this.shadowsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.jumpArcsHandle) this.jumpArcsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.barsHandle) this.barsHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.popupsHandle) this.popupsHandle.uniforms.uPlayheadDay.value = playheadDay;

    if (this.layout) {
      const px = dayToWorldX(playheadDay, this.layout.startDay, this.layout.endDay);
      this.dinoWorldX = px;
      this.playheadBeam.position.x = px;
      this.dinoHandle.uniforms.uDinoX.value = px;

      const pose = resolveDinoPose(px, elapsedSec, playing, this.layout.stations, manualDino);
      this.dinoWorldY = pose.y;
      this.dinoHandle.uniforms.uDinoY.value = pose.y;
      this.dinoHandle.uniforms.uFrame.value = pose.frame;

      // Smooth side-angle Mode 7 action camera tracking during hidden Dino Bar-Chart Jumper!
      if (this.dinoGameActive) {
        const camX = Math.max(-HALF_SPAN_X + 10, Math.min(HALF_SPAN_X - 4, px + 11));
        this.targetCamPos.set(camX, 24, DINO_RAIL_Z + 44);
        this.targetLookAt.set(camX + 2, 4.2, STAGE_Z.shipped - 4);
        this.camLerpActive = true;
      }
    }

    this.dirty = true;
  }

  /** Sub-millisecond plane-projection hit-testing matching GPU shader positions (Dino, Features, Milestone Bars). */
  pickAtClientCoords(clientX: number, clientY: number): PickResult {
    if (!this.layout) return { dino: false, station: null, feature: null };
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { dino: false, station: null, feature: null };

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1. Check Chrome Dino screen-projected hitbox first (for hidden mini-game trigger!)
    const dinoWorld = new THREE.Vector3(this.dinoWorldX, this.dinoWorldY + 2.5, DINO_RAIL_Z);
    const dinoProj = dinoWorld.project(this.camera);
    const dinoScreenX = (dinoProj.x + 1) * 0.5 * rect.width + rect.left;
    const dinoScreenY = (1 - dinoProj.y) * 0.5 * rect.height + rect.top;
    if (Math.hypot(clientX - dinoScreenX, clientY - dinoScreenY) < 26) {
      return { dino: true, station: null, feature: null };
    }

    if (!this.raycaster.ray.intersectPlane(PICK_PLANE, this.hitPoint)) {
      return { dino: false, station: null, feature: null };
    }

    const hx = this.hitPoint.x;
    const hz = this.hitPoint.z;

    // 2. Check active / airborne feature sprites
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

    // 3. Check Milestone Bar-Chart towers & count badges
    for (const st of this.layout.stations) {
      if (Math.abs(hx - st.x) < st.barWidth * 0.85 && Math.abs(hz - (st.z + 1.2)) < 5.6) {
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
