import {
  AdditiveBlending,
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  PerspectiveCamera,
  QuadraticBezierCurve3,
  Raycaster,
  Scene,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Object3D,
  type Texture,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import createGraph, { type Graph } from "ngraph.graph";
import createLayout, { type Layout } from "ngraph.forcelayout";
import { createConcurrencyLimiter, fetchWithTimeout, isAbortError } from "./_concurrency";
import type { InteractionNetwork } from "./_timeline";
import type { InteractionType, NetworkEdge, NetworkNode, NodeType } from "./_types";
import { isSafePublicHttpsUrl } from "./_url";

const COLORS = {
  ROOT: 0x0085ff,
  REPLY: 0xffffff,
  QUOTE: 0xffaa00,
  LIKE: 0xff0055,
  REPOST: 0x00ff88,
  SELECTED: 0x38bdf8,
} as const;

const BASE_EDGE_COLORS = new Map<NodeType, Color>([
  ["root", new Color(COLORS.ROOT)],
  ["reply", new Color(COLORS.REPLY)],
  ["quote", new Color(COLORS.QUOTE)],
]);

const DEFAULT_EDGE_COLOR = new Color(0x444444);
const CURVE_SEGMENTS = 16;
const VERTS_PER_EDGE = CURVE_SEGMENTS * 2;
const INITIAL_EDGE_CAPACITY = 64;
const FIXED_PHYSICS_STEP = 1 / 60;
const MAX_PHYSICS_STEPS_PER_FRAME = 3;
const AVATAR_SIZE = 128;
const MAX_CONCURRENT_AVATARS = 6;
const AVATAR_FETCH_TIMEOUT_MS = 10_000;

export class WebGLUnavailableError extends Error {
  constructor(message = "WebGL is unavailable in this browser or device.") {
    super(message);
    this.name = "WebGLUnavailableError";
  }
}

interface ActiveParticle {
  sprite: Sprite;
  startTime: number;
  duration: number;
  startY: number;
  baseX: number;
  nodeId: string;
}

interface EdgeRecord {
  id: string;
  slot: number;
  type: NodeType;
  sourceId: string;
  targetId: string;
  r: number;
  g: number;
  b: number;
  opacity: number;
  visible: boolean;
  geometryDirty: boolean;
  colorDirty: boolean;
}

/**
 * Computes a deterministic, unbiased 3D offset in `[-2.5, +2.45]` per axis for spawning
 * a child node near its parent before force relaxation.
 */
export function computeChildOffset(nodeId: string): [number, number, number] {
  let hash = 0;
  for (let j = 0; j < nodeId.length; j++) {
    hash = (hash << 5) - hash + nodeId.charCodeAt(j);
    hash >>>= 0;
  }
  const offsetX = ((hash % 100) / 100 - 0.5) * 5;
  const offsetY = (((hash >>> 8) % 100) / 100 - 0.5) * 5;
  const offsetZ = (((hash >>> 16) % 100) / 100 - 0.5) * 5;
  return [offsetX, offsetY, offsetZ];
}

function createPhysicsLayout(graph: Graph): Layout<Graph> {
  return createLayout(graph, {
    dimensions: 3,
    springLength: 8,
    springCoefficient: 0.005,
    dragCoefficient: 0.04,
    gravity: -1.2,
    theta: 0.8,
  });
}

function drawCircularAvatarCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.beginPath();
  ctx.arc(AVATAR_SIZE / 2, AVATAR_SIZE / 2, AVATAR_SIZE / 2 - 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  const minSide = Math.min(sourceWidth, sourceHeight);
  const sx = (sourceWidth - minSide) / 2;
  const sy = (sourceHeight - minSide) / 2;
  ctx.drawImage(source, sx, sy, minSide, minSide, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  return canvas;
}

function loadBlobAsImage(blob: Blob): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

async function blobToAvatarTexture(blob: Blob): Promise<CanvasTexture | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = drawCircularAvatarCanvas(bitmap, bitmap.width, bitmap.height);
        const texture = new CanvasTexture(canvas);
        texture.colorSpace = SRGBColorSpace;
        return texture;
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall back to HTMLImageElement for formats createImageBitmap cannot decode (e.g. SVG)
    }
  }

  const img = await loadBlobAsImage(blob);
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return null;
  }
  const canvas = drawCircularAvatarCanvas(img, img.naturalWidth, img.naturalHeight);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/**
 * 3D Three.js + ngraph force-directed graph renderer with batched LineSegments edges,
 * demand-driven animation loop, Auto Tour, interaction particles, and WebGL context resilience.
 */
export class Visualizer {
  private readonly container: HTMLElement;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly renderer: WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver | null = null;
  private containerRect = { left: 0, top: 0, width: 1, height: 1 };

  private readonly nodeMeshes = new Map<string, Sprite>();
  private readonly haloMeshes = new Map<string, Sprite>();
  private readonly edgeRecords = new Map<string, EdgeRecord>();
  private readonly targetScales = new Map<string, number>();
  private readonly lastMetricTotals = new Map<string, number>();
  private readonly selectedOriginIds = new Set<string>();
  private readonly dirtyNodeIds = new Set<string>();
  private visibleNodes: ReadonlySet<string> = new Set<string>();
  private indexedNetwork: InteractionNetwork | null = null;
  private readonly edgesByNode = new Map<string, NetworkEdge[]>();
  private inspectedNodeId: string | null = null;

  private edgeCapacity = INITIAL_EDGE_CAPACITY;
  private edgePositions: Float32Array;
  private edgeColors: Float32Array;
  private readonly edgeBatchGeometry: BufferGeometry;
  private readonly edgeBatchMaterial: LineBasicMaterial;
  private readonly edgeBatch: LineSegments;

  private readonly avatarLimiter = createConcurrencyLimiter(MAX_CONCURRENT_AVATARS);
  private avatarAbortController = new AbortController();
  private readonly textureCache = new Map<string, Texture>();
  private readonly inFlightTextures = new Map<string, Promise<Texture | null>>();
  private readonly placeholderTextures: Record<"ROOT" | "REPLY" | "QUOTE", CanvasTexture>;
  private readonly haloTexture: CanvasTexture;
  private readonly heartTexture: CanvasTexture;
  private readonly repostTexture: CanvasTexture;

  private activeParticles: ActiveParticle[] = [];
  private readonly nodeDiscoveryTimes = new Map<string, number>();
  private readonly edgeDiscoveryTimes = new Map<string, number>();
  private readonly nodeInteractionTimes = new Map<string, { time: number; type: InteractionType }>();

  private physicsGraph: Graph;
  private physicsLayout: Layout<Graph>;
  private physicsAwakeUntil = 0;
  private physicsAccumulator = 0;

  autoTour = false;
  onTourChange: ((enabled: boolean) => void) | null = null;
  onNodeSelect: ((nodeId: string | null) => void) | null = null;
  onContextStatusChange: ((lost: boolean) => void) | null = null;

  private readonly graphBoundingBox = new Box3();
  private readonly graphCenter = new Vector3();
  private graphRadius = 100;

  private readonly _scratchVec3_1 = new Vector3();
  private readonly _scratchVec3_2 = new Vector3();
  private readonly _scratchTargetPos = new Vector3();
  private readonly _scratchTargetScale = new Vector3();
  private readonly _scratchStart = new Vector3();
  private readonly _scratchEnd = new Vector3();
  private readonly _scratchMid = new Vector3();
  private readonly _scratchDir = new Vector3();
  private readonly _scratchNormal = new Vector3();
  private readonly _scratchControl = new Vector3();
  private readonly _scratchDirToControl = new Vector3();
  private readonly _scratchOffsetStart = new Vector3();
  private readonly _scratchDirFromControl = new Vector3();
  private readonly _scratchOffsetEnd = new Vector3();
  private readonly _scratchPrevPoint = new Vector3();
  private readonly _scratchCurrPoint = new Vector3();
  private readonly _scratchCurve = new QuadraticBezierCurve3(new Vector3(), new Vector3(), new Vector3());

  private readonly raycaster = new Raycaster();
  private readonly pointerNDC = new Vector2();
  private readonly raycastTargets: Object3D[] = [];
  private pointerDownPos: { x: number; y: number } | null = null;
  private pendingHoverPointer: { x: number; y: number } | null = null;

  private clearGeneration = 0;
  private _lastFrameTime = 0;
  private _geometryNeedsUpdate = true;
  private needsRender = true;
  private contextLost = false;
  private rafId: number | null = null;
  private disposed = false;

  private readonly boundAnimate: (now: number) => void;
  private readonly boundResizeFallbackHandler: () => void;
  private readonly boundVisibilityChangeHandler: () => void;
  private readonly boundContextLostHandler: (e: Event) => void;
  private readonly boundContextRestoredHandler: () => void;
  private readonly boundPointerMoveHandler: (e: PointerEvent) => void;
  private readonly boundPointerDownHandler: (e: PointerEvent) => void;
  private readonly boundPointerUpHandler: (e: PointerEvent) => void;
  private readonly boundWheelHandler: () => void;
  private readonly boundCanvasKeydownHandler: (e: KeyboardEvent) => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new Scene();

    const initialRect = container.getBoundingClientRect();
    const width = Math.max(1, initialRect.width || container.clientWidth || window.innerWidth);
    const height = Math.max(1, initialRect.height || container.clientHeight || window.innerHeight);
    this.containerRect = { left: initialRect.left, top: initialRect.top, width, height };

    this.camera = new PerspectiveCamera(75, width / height, 0.1, 10000);
    this.camera.position.z = 100;

    try {
      this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      throw new WebGLUnavailableError();
    }

    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute(
      "aria-label",
      "Interactive 3D interaction graph. Drag to orbit, scroll to zoom, use W, A, S, D to pan, click a node to inspect.",
    );
    container.appendChild(this.renderer.domElement);

    this.edgePositions = new Float32Array(this.edgeCapacity * VERTS_PER_EDGE * 3);
    this.edgeColors = new Float32Array(this.edgeCapacity * VERTS_PER_EDGE * 4);
    this.edgeBatchGeometry = new BufferGeometry();
    this.edgeBatchGeometry.setAttribute("position", new BufferAttribute(this.edgePositions, 3));
    this.edgeBatchGeometry.setAttribute("color", new BufferAttribute(this.edgeColors, 4));
    this.edgeBatchGeometry.setDrawRange(0, 0);
    this.edgeBatchMaterial = new LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    this.edgeBatch = new LineSegments(this.edgeBatchGeometry, this.edgeBatchMaterial);
    this.edgeBatch.frustumCulled = false;
    this.scene.add(this.edgeBatch);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 4000;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 1.2;
    this.controls.keys = { LEFT: "KeyA", UP: "KeyW", RIGHT: "KeyD", BOTTOM: "KeyS" };
    this.controls.keyPanSpeed = 18;
    this.controls.listenToKeyEvents(this.renderer.domElement);

    this.controls.addEventListener("start", () => {
      this.stopAutoTour();
      this.scheduleFrame();
    });
    this.controls.addEventListener("change", () => {
      this.needsRender = true;
      this.scheduleFrame();
    });
    this.controls.addEventListener("end", () => {
      this.scheduleFrame();
    });

    this.placeholderTextures = this.createPlaceholders();
    this.haloTexture = this.createHaloTexture();
    this.heartTexture = this.createEmojiTexture("❤️");
    this.repostTexture = this.createEmojiTexture("♻️");

    this.physicsGraph = createGraph();
    this.physicsLayout = createPhysicsLayout(this.physicsGraph);

    this.boundAnimate = (now) => this.animate(now);
    this.boundResizeFallbackHandler = () => this.onContainerResize();
    this.boundVisibilityChangeHandler = () => this.handleVisibilityChange();
    this.boundContextLostHandler = (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.cancelScheduledFrame();
      this.onContextStatusChange?.(true);
    };
    this.boundContextRestoredHandler = () => {
      this.contextLost = false;
      this.needsRender = true;
      this._geometryNeedsUpdate = true;
      for (const rec of this.edgeRecords.values()) {
        rec.geometryDirty = true;
        rec.colorDirty = true;
      }
      this.onContextStatusChange?.(false);
      this.scheduleFrame();
    };
    this.boundPointerMoveHandler = (e) => this.handlePointerMove(e);
    this.boundPointerDownHandler = (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      this.renderer.domElement.focus({ preventScroll: true });
      this.scheduleFrame();
    };
    this.boundPointerUpHandler = (e) => this.handlePointerUp(e);
    this.boundWheelHandler = () => this.scheduleFrame();
    this.boundCanvasKeydownHandler = (e) => {
      if (e.code === "KeyW" || e.code === "KeyA" || e.code === "KeyS" || e.code === "KeyD") {
        this.stopAutoTour();
        this.scheduleFrame();
      }
    };

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.onContainerResize());
      this.resizeObserver.observe(container);
    } else {
      window.addEventListener("resize", this.boundResizeFallbackHandler);
    }

    document.addEventListener("visibilitychange", this.boundVisibilityChangeHandler);
    const domEl = this.renderer.domElement;
    domEl.addEventListener("webglcontextlost", this.boundContextLostHandler);
    domEl.addEventListener("webglcontextrestored", this.boundContextRestoredHandler);
    domEl.addEventListener("pointermove", this.boundPointerMoveHandler);
    domEl.addEventListener("pointerdown", this.boundPointerDownHandler);
    domEl.addEventListener("pointerup", this.boundPointerUpHandler);
    domEl.addEventListener("wheel", this.boundWheelHandler, { passive: true });
    domEl.addEventListener("keydown", this.boundCanvasKeydownHandler);
  }

  focusCanvas(): void {
    if (!this.disposed) {
      this.renderer.domElement.focus({ preventScroll: true });
    }
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._lastFrameTime = 0;
  }

  private scheduleFrame(): void {
    if (this.disposed || this.contextLost || this.rafId !== null || document.hidden) {
      return;
    }
    this.rafId = requestAnimationFrame(this.boundAnimate);
  }

  private handleVisibilityChange(): void {
    if (document.hidden) {
      this.cancelScheduledFrame();
    } else if (!this.disposed && !this.contextLost) {
      this.needsRender = true;
      this.scheduleFrame();
    }
  }

  private pickNodeAtPointer(clientX: number, clientY: number): string | null {
    if (this.visibleNodes.size === 0) return null;
    const { left, top, width, height } = this.containerRect;
    if (width <= 0 || height <= 0) return null;

    this.pointerNDC.x = ((clientX - left) / width) * 2 - 1;
    this.pointerNDC.y = -((clientY - top) / height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);

    this.raycastTargets.length = 0;
    for (const id of this.visibleNodes) {
      const sprite = this.nodeMeshes.get(id);
      if (sprite?.visible) {
        this.raycastTargets.push(sprite);
      }
    }
    if (this.raycastTargets.length === 0) return null;

    const hits = this.raycaster.intersectObjects(this.raycastTargets, false);
    this.raycastTargets.length = 0;
    const hitId = hits[0]?.object?.userData?.nodeId;
    return typeof hitId === "string" ? hitId : null;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (e.buttons !== 0) {
      this.pendingHoverPointer = null;
      this.scheduleFrame();
      return;
    }
    if (this.visibleNodes.size === 0) return;
    this.pendingHoverPointer = { x: e.clientX, y: e.clientY };
    this.scheduleFrame();
  }

  private handlePointerUp(e: PointerEvent): void {
    if (!this.pointerDownPos) return;
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    this.pointerDownPos = null;
    if (dx * dx + dy * dy > 36) return;

    const picked = this.pickNodeAtPointer(e.clientX, e.clientY);
    this.onNodeSelect?.(picked);
  }

  setInspectedNode(nodeId: string | null): void {
    this.inspectedNodeId = nodeId;
    this.needsRender = true;
    this.scheduleFrame();
  }

  wakePhysics(duration = 5000): void {
    this.physicsAwakeUntil = performance.now() + duration;
    this._geometryNeedsUpdate = true;
    this.needsRender = true;
    this.scheduleFrame();
  }

  startAutoTour(): void {
    if (this.autoTour) return;
    this.autoTour = true;
    this.controls.autoRotate = true;
    this.needsRender = true;
    this.onTourChange?.(true);
    this.scheduleFrame();
  }

  stopAutoTour(): void {
    if (!this.autoTour) return;
    this.autoTour = false;
    this.controls.autoRotate = false;
    this.needsRender = true;
    this.onTourChange?.(false);
    this.scheduleFrame();
  }

  private updateGraphBounds(): void {
    if (this.visibleNodes.size === 0) {
      this.graphCenter.set(0, 0, 0);
      this.graphRadius = 100;
      return;
    }
    this.graphBoundingBox.makeEmpty();
    for (const nodeId of this.visibleNodes) {
      const mesh = this.nodeMeshes.get(nodeId);
      if (mesh) {
        this.graphBoundingBox.expandByPoint(mesh.position);
      }
    }
    this.graphBoundingBox.getCenter(this.graphCenter);
    const size = this._scratchVec3_2;
    this.graphBoundingBox.getSize(size);
    let radius = size.length() * 0.5;
    if (Number.isNaN(radius) || radius <= 0 || !Number.isFinite(radius)) {
      radius = 100;
    }
    this.graphRadius = radius + 2;
  }

  private getIdealFramingDistance(): number {
    const halfFov = (this.camera.fov * Math.PI) / 360;
    const tanHalfFov = Math.tan(halfFov);
    const fitHeight = (this.graphRadius * 1.4) / tanHalfFov;
    const fitWidth = (this.graphRadius * 1.2) / (tanHalfFov * Math.max(0.5, this.camera.aspect));
    return Math.min(3500, Math.max(25, Math.max(fitHeight, fitWidth)));
  }

  private updateAutoTourFraming(delta: number): void {
    const targetSmooth = 1 - Math.exp(-2.0 * delta);
    this.controls.target.lerp(this.graphCenter, targetSmooth);

    const idealDistance = this.getIdealFramingDistance();
    const offset = this._scratchVec3_1.subVectors(this.camera.position, this.controls.target);
    const currentDistance = offset.length();
    if (currentDistance > 1e-4) {
      const nextDistance = MathUtils.lerp(currentDistance, idealDistance, 1 - Math.exp(-1.5 * delta));
      offset.multiplyScalar(nextDistance / currentDistance);
      this.camera.position.copy(this.controls.target).add(offset);
    }
  }

  resetView(): void {
    this.stopAutoTour();
    this.updateGraphBounds();
    this.controls.target.copy(this.graphCenter);
    const dist = this.visibleNodes.size > 0 ? this.getIdealFramingDistance() : 100;
    this.camera.position.set(this.graphCenter.x, this.graphCenter.y, this.graphCenter.z + dist);
    this.camera.up.set(0, 1, 0);
    this.controls.update();
    this.needsRender = true;
    this.scheduleFrame();
  }

  private clearSceneObjects(): void {
    this.clearGeneration++;
    this.avatarAbortController.abort();
    this.inspectedNodeId = null;
    this.pendingHoverPointer = null;

    for (const texture of this.textureCache.values()) {
      texture.dispose();
    }
    this.textureCache.clear();
    this.inFlightTextures.clear();

    // Never call sprite.geometry.dispose() — Three.js Sprites share a module-level quad geometry
    for (const p of this.activeParticles) {
      this.scene.remove(p.sprite);
      p.sprite.material.dispose();
    }
    this.activeParticles = [];

    for (const mesh of this.nodeMeshes.values()) {
      this.scene.remove(mesh);
      mesh.material.dispose();
    }
    this.nodeMeshes.clear();

    for (const halo of this.haloMeshes.values()) {
      this.scene.remove(halo);
      halo.material.dispose();
    }
    this.haloMeshes.clear();

    this.edgeRecords.clear();
    this.edgeBatchGeometry.setDrawRange(0, 0);

    this.targetScales.clear();
    this.lastMetricTotals.clear();
    this.selectedOriginIds.clear();
    this.dirtyNodeIds.clear();
    this.visibleNodes = new Set<string>();
    this.indexedNetwork = null;
    this.edgesByNode.clear();
    this.nodeDiscoveryTimes.clear();
    this.edgeDiscoveryTimes.clear();
    this.nodeInteractionTimes.clear();

    this.graphBoundingBox.makeEmpty();
    this.graphCenter.set(0, 0, 0);
    this.graphRadius = 100;
    this.physicsAwakeUntil = 0;
    this.physicsAccumulator = 0;
  }

  clear(): void {
    if (this.disposed) return;
    this.stopAutoTour();
    this.clearSceneObjects();
    this.avatarAbortController = new AbortController();

    this.physicsLayout.dispose();
    this.physicsGraph = createGraph();
    this.physicsLayout = createPhysicsLayout(this.physicsGraph);

    this.camera.position.set(0, 0, 100);
    this.camera.up.set(0, 1, 0);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    this.cancelScheduledFrame();
    this.needsRender = false;
    if (!this.contextLost) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private createPlaceholders(): Record<"ROOT" | "REPLY" | "QUOTE", CanvasTexture> {
    const create = (color: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
        ctx.beginPath();
        ctx.arc(32, 32, 30, 0, Math.PI * 2);
        ctx.fill();
      }
      const tex = new CanvasTexture(canvas);
      tex.colorSpace = SRGBColorSpace;
      return tex;
    };
    return {
      ROOT: create(COLORS.ROOT),
      REPLY: create(COLORS.REPLY),
      QUOTE: create(COLORS.QUOTE),
    };
  }

  private createHaloTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 60);
      grad.addColorStop(0, "rgba(255, 255, 255, 1.0)");
      grad.addColorStop(0.4, "rgba(255, 255, 255, 0.4)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    return tex;
  }

  private createEmojiTexture(emoji: string): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.font = "48px serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(emoji, 32, 32);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    return tex;
  }

  spawnInteractionParticle(nodeId: string, type: InteractionType, reducedMotion = false): void {
    const now = performance.now();
    const existing = this.nodeInteractionTimes.get(nodeId);
    const duration = 1500;

    if (!existing || now - existing.time > duration / 2) {
      this.nodeInteractionTimes.set(nodeId, {
        time: now,
        type: existing?.type === "repost" ? "repost" : type,
      });
      this.needsRender = true;
      this.scheduleFrame();
    }

    if (reducedMotion) return;

    const nodeMesh = this.nodeMeshes.get(nodeId);
    if (!nodeMesh || !this.visibleNodes.has(nodeId)) return;

    let countForNode = 0;
    for (const p of this.activeParticles) {
      if (p.nodeId === nodeId) countForNode++;
    }
    if (countForNode > 2) return;

    const material = new SpriteMaterial({
      map: type === "like" ? this.heartTexture : this.repostTexture,
      transparent: true,
      opacity: 1,
    });
    const sprite = new Sprite(material);
    sprite.position.copy(nodeMesh.position);
    const scaleY = Math.max(nodeMesh.scale.y, this.targetScales.get(nodeId) ?? 3);
    sprite.position.y += scaleY * 0.5;
    sprite.scale.setScalar(4);
    this.scene.add(sprite);

    this.activeParticles.push({
      sprite,
      startTime: now,
      duration,
      startY: sprite.position.y,
      baseX: sprite.position.x,
      nodeId,
    });
    this.needsRender = true;
    this.scheduleFrame();
  }

  private onContainerResize(): void {
    if (this.disposed) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(1, rect.width || this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, rect.height || this.container.clientHeight || window.innerHeight);
    this.containerRect = { left: rect.left, top: rect.top, width, height };
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.needsRender = true;
    this.scheduleFrame();
  }

  private async fetchAvatarTextureOnce(targetUrl: string, signal: AbortSignal): Promise<Texture | null> {
    try {
      const resp = await this.avatarLimiter(
        () => fetchWithTimeout(globalThis.fetch, targetUrl, signal, AVATAR_FETCH_TIMEOUT_MS, { mode: "cors" }),
        signal,
      );
      if (!resp.ok || signal.aborted) return null;
      const blob = await resp.blob();
      if (signal.aborted) return null;
      return await blobToAvatarTexture(blob);
    } catch (err) {
      if (isAbortError(err)) return null;
      return null;
    }
  }

  private async fetchAvatarWithFallback(url: string, generation: number, signal: AbortSignal): Promise<Texture | null> {
    const proxiedUrl = `https://images.weserv.nl/?url=${encodeURIComponent(url)}&w=256&h=256&fit=cover`;
    // cdn.bsky.app omits Access-Control-Allow-Origin for WebGL textures; proxy directly to avoid CORS console noise
    const preferProxy = url.startsWith("https://cdn.bsky.app/");
    let tex = await this.fetchAvatarTextureOnce(preferProxy ? proxiedUrl : url, signal);
    if (!tex && !preferProxy && !signal.aborted) {
      tex = await this.fetchAvatarTextureOnce(proxiedUrl, signal);
    }
    if (tex) {
      if (generation !== this.clearGeneration || this.disposed) {
        tex.dispose();
        return null;
      }
      this.textureCache.set(url, tex);
    }
    return tex;
  }

  private async loadAvatarTexture(rawUrl: string, nodeId: string): Promise<void> {
    if (!isSafePublicHttpsUrl(rawUrl)) return;
    const url = rawUrl.trim();

    const cached = this.textureCache.get(url);
    if (cached) {
      this.updateNodeTexture(nodeId, cached);
      return;
    }

    const generation = this.clearGeneration;
    const signal = this.avatarAbortController.signal;
    let pending = this.inFlightTextures.get(url);
    if (!pending) {
      const created = this.fetchAvatarWithFallback(url, generation, signal);
      this.inFlightTextures.set(url, created);
      pending = created;
      void created.finally(() => {
        if (this.inFlightTextures.get(url) === created) {
          this.inFlightTextures.delete(url);
        }
      });
    }

    const texture = await pending;
    if (texture && generation === this.clearGeneration && !this.disposed) {
      this.updateNodeTexture(nodeId, texture);
    }
  }

  private updateNodeTexture(nodeId: string, texture: Texture): void {
    const sprite = this.nodeMeshes.get(nodeId);
    if (sprite) {
      sprite.material.map = texture;
      sprite.material.needsUpdate = true;
      this.needsRender = true;
      this.scheduleFrame();
    }
  }

  private createNodeMesh(node: NetworkNode): Sprite {
    let placeholderMap = this.placeholderTextures.REPLY;
    if (node.type === "root") {
      placeholderMap = this.placeholderTextures.ROOT;
    } else if (node.type === "quote") {
      placeholderMap = this.placeholderTextures.QUOTE;
    }

    const mat = new SpriteMaterial({
      map: placeholderMap,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const sprite = new Sprite(mat);
    sprite.scale.setScalar(0.001);
    sprite.userData = { nodeId: node.id };
    this.scene.add(sprite);
    this.nodeMeshes.set(node.id, sprite);

    const haloMat = new SpriteMaterial({
      map: this.haloTexture,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const halo = new Sprite(haloMat);
    this.scene.add(halo);
    this.haloMeshes.set(node.id, halo);

    if (node.isSelected && node.type !== "root") {
      this.selectedOriginIds.add(node.id);
    }

    const avatar = node.data.author.avatar;
    if (avatar) {
      void this.loadAvatarTexture(avatar, node.id);
    }

    return sprite;
  }

  private ensureEdgeCapacity(neededEdges: number): void {
    if (neededEdges <= this.edgeCapacity) return;
    const nextCapacity = Math.max(this.edgeCapacity * 2, neededEdges);
    const nextPositions = new Float32Array(nextCapacity * VERTS_PER_EDGE * 3);
    const nextColors = new Float32Array(nextCapacity * VERTS_PER_EDGE * 4);
    nextPositions.set(this.edgePositions);
    nextColors.set(this.edgeColors);

    this.edgeCapacity = nextCapacity;
    this.edgePositions = nextPositions;
    this.edgeColors = nextColors;
    this.edgeBatchGeometry.setAttribute("position", new BufferAttribute(nextPositions, 3));
    this.edgeBatchGeometry.setAttribute("color", new BufferAttribute(nextColors, 4));
  }

  private addEdgeRecord(id: string, type: NodeType, sourceId: string, targetId: string): void {
    const slot = this.edgeRecords.size;
    this.ensureEdgeCapacity(slot + 1);
    const baseColor = BASE_EDGE_COLORS.get(type) ?? DEFAULT_EDGE_COLOR;

    const record: EdgeRecord = {
      id,
      slot,
      type,
      sourceId,
      targetId,
      r: baseColor.r,
      g: baseColor.g,
      b: baseColor.b,
      opacity: 0,
      visible: false,
      geometryDirty: true,
      colorDirty: true,
    };
    this.edgeRecords.set(id, record);
    this.edgeBatchGeometry.setDrawRange(0, this.edgeRecords.size * VERTS_PER_EDGE);
  }

  private addPhysicsNode(nodeId: string, node: NetworkNode, network: InteractionNetwork): void {
    const mesh = this.createNodeMesh(node);
    this.nodeDiscoveryTimes.set(nodeId, performance.now());
    this.physicsGraph.addNode(nodeId);

    const parentId = network.parentByTarget.get(nodeId);
    const parentInPhysics = parentId ? this.physicsGraph.getNode(parentId) : undefined;
    if (parentId && parentInPhysics) {
      const pPos = this.physicsLayout.getNodePosition(parentId);
      const [offsetX, offsetY, offsetZ] = computeChildOffset(nodeId);

      this.physicsLayout.setNodePosition(nodeId, pPos.x + offsetX, pPos.y + offsetY, (pPos.z || 0) + offsetZ);
      const parentMesh = this.nodeMeshes.get(parentId);
      if (parentMesh) {
        mesh.position.copy(parentMesh.position);
      } else {
        mesh.position.set(pPos.x, pPos.y, pPos.z || 0);
      }
    } else {
      this.physicsLayout.setNodePosition(nodeId, 0, 0, 0);
      if (node.type === "root") {
        const gNode = this.physicsGraph.getNode(nodeId);
        if (gNode) {
          this.physicsLayout.pinNode(gNode, true);
        }
      }
    }
  }

  private indexNetworkEdges(network: InteractionNetwork): void {
    if (this.indexedNetwork === network) return;
    this.indexedNetwork = network;
    this.edgesByNode.clear();

    for (const edge of network.edges) {
      let srcList = this.edgesByNode.get(edge.source);
      if (!srcList) {
        srcList = [];
        this.edgesByNode.set(edge.source, srcList);
      }
      srcList.push(edge);

      let dstList = this.edgesByNode.get(edge.target);
      if (!dstList) {
        dstList = [];
        this.edgesByNode.set(edge.target, dstList);
      }
      dstList.push(edge);
    }
  }

  private addIncidentPhysicsEdges(newlyAddedNodeIds: string[], visibleNodeIds: ReadonlySet<string>): void {
    const now = performance.now();
    for (const nodeId of newlyAddedNodeIds) {
      const incident = this.edgesByNode.get(nodeId);
      if (!incident) continue;

      for (const edge of incident) {
        if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) {
          continue;
        }
        const edgeId = `${edge.source}\0${edge.target}`;
        if (this.edgeRecords.has(edgeId)) continue;

        if (this.physicsGraph.getNode(edge.source) && this.physicsGraph.getNode(edge.target)) {
          this.physicsGraph.addLink(edge.source, edge.target);
          this.addEdgeRecord(edgeId, edge.type, edge.source, edge.target);
          this.edgeDiscoveryTimes.set(edgeId, now);
        }
      }
    }
  }

  update(network: InteractionNetwork, visibleNodeIds: ReadonlySet<string>): void {
    if (this.disposed) return;
    this.indexNetworkEdges(network);

    const prevCount = this.visibleNodes.size;
    this.visibleNodes = visibleNodeIds;

    const newlyAddedNodeIds: string[] = [];
    for (const nodeId of visibleNodeIds) {
      const node = network.nodes.get(nodeId);
      if (!node) continue;

      const metricTotal = node.metrics.likes + node.metrics.reposts;
      if (this.lastMetricTotals.get(nodeId) !== metricTotal) {
        this.lastMetricTotals.set(nodeId, metricTotal);
        const baseRadius = node.type === "root" ? 8.0 : 5.0;
        const totalVolume = baseRadius ** 3 + metricTotal * 10.0;
        const newScale = Math.cbrt(totalVolume);
        if (this.targetScales.get(nodeId) !== newScale) {
          this.targetScales.set(nodeId, newScale);
          this._geometryNeedsUpdate = true;
        }
      }

      if (!this.nodeMeshes.has(nodeId)) {
        this.addPhysicsNode(nodeId, node, network);
        newlyAddedNodeIds.push(nodeId);
      }
    }

    if (newlyAddedNodeIds.length > 0) {
      this.addIncidentPhysicsEdges(newlyAddedNodeIds, visibleNodeIds);
      this.wakePhysics();
    } else if (visibleNodeIds.size !== prevCount) {
      this.wakePhysics();
    }

    this.needsRender = true;
    this.scheduleFrame();
  }

  private animateParticles(now: number): void {
    if (this.activeParticles.length === 0) return;

    let writeIdx = 0;
    for (const pData of this.activeParticles) {
      const elapsed = now - pData.startTime;
      const progress = elapsed / pData.duration;
      if (progress >= 1) {
        this.scene.remove(pData.sprite);
        pData.sprite.material.dispose();
      } else {
        pData.sprite.position.y = pData.startY + progress * 15;
        pData.sprite.material.opacity = 1 - progress;
        pData.sprite.position.x = pData.baseX + Math.sin(progress * 10) * 0.6;
        this.activeParticles[writeIdx++] = pData;
      }
    }
    this.activeParticles.length = writeIdx;
    this.needsRender = true;
  }

  private getNodeDiscoveryPulse(id: string, isVisible: boolean, now: number): number {
    const started = this.nodeDiscoveryTimes.get(id);
    if (isVisible && started !== undefined) {
      const elapsed = now - started;
      if (elapsed < 1200) {
        return Math.sin((elapsed / 1200) * Math.PI);
      }
      this.nodeDiscoveryTimes.delete(id);
    }
    return 0;
  }

  private getNodeInteractionPulse(id: string, now: number): { pulse: number; type: InteractionType } | null {
    const data = this.nodeInteractionTimes.get(id);
    if (!data) return null;
    const elapsed = now - data.time;
    if (elapsed < 1500) {
      return {
        pulse: Math.sin((elapsed / 1500) * Math.PI),
        type: data.type,
      };
    }
    this.nodeInteractionTimes.delete(id);
    return null;
  }

  private updateNodeHalo(
    id: string,
    halo: Sprite,
    mesh: Sprite,
    discPulse: number,
    intPulse: number,
    intType: InteractionType | null,
  ): void {
    halo.position.copy(mesh.position);
    const isInspected = this.inspectedNodeId === id;
    const isSelectedOrigin = this.selectedOriginIds.has(id);

    if (isInspected) {
      halo.scale.copy(mesh.scale).multiplyScalar(2.6);
      halo.material.opacity = 0.55;
      halo.material.color.setHex(COLORS.SELECTED);
      halo.visible = mesh.visible;
      return;
    }

    halo.scale.copy(mesh.scale).multiplyScalar(2.2);
    if (intPulse > 0) {
      halo.material.opacity = intPulse * 0.35;
      halo.material.color.setHex(intType === "like" ? COLORS.LIKE : COLORS.REPOST);
      halo.visible = mesh.visible;
    } else if (discPulse > 0) {
      halo.material.opacity = discPulse * 0.25;
      halo.material.color.setHex(0xffffff);
      halo.visible = mesh.visible;
    } else if (isSelectedOrigin) {
      halo.material.opacity = 0.22;
      halo.material.color.setHex(COLORS.SELECTED);
      halo.visible = mesh.visible;
    } else {
      halo.visible = false;
    }
  }

  private animateNodes(now: number, smooth: number, updateGeometry: boolean): boolean {
    let anyMoving = false;
    this.dirtyNodeIds.clear();

    for (const [id, mesh] of this.nodeMeshes) {
      const isVisible = this.visibleNodes.has(id);
      const pos = this.physicsLayout.getNodePosition(id);
      const halo = this.haloMeshes.get(id);

      const discPulse = this.getNodeDiscoveryPulse(id, isVisible, now);
      const intData = this.getNodeInteractionPulse(id, now);
      const intPulse = intData ? intData.pulse : 0;
      const intType = intData ? intData.type : null;

      const baseS = isVisible ? (this.targetScales.get(id) ?? 3.0) : 0.001;
      const targetS = baseS * (1 + discPulse * 0.3 + intPulse * 0.1);
      const targetO = isVisible ? 1.0 : 0.0;

      if (updateGeometry || discPulse > 0 || intPulse > 0 || Math.abs(mesh.scale.x - targetS) > 0.01) {
        const prevX = mesh.position.x;
        const prevY = mesh.position.y;
        const prevZ = mesh.position.z;
        const prevScale = mesh.scale.x;

        this._scratchTargetPos.set(pos.x, pos.y, pos.z || 0);
        mesh.position.lerp(this._scratchTargetPos, smooth);
        this._scratchTargetScale.set(targetS, targetS, 1.0);
        mesh.scale.lerp(this._scratchTargetScale, smooth);

        const moved =
          Math.abs(mesh.position.x - prevX) > 1e-4 ||
          Math.abs(mesh.position.y - prevY) > 1e-4 ||
          Math.abs(mesh.position.z - prevZ) > 1e-4 ||
          Math.abs(mesh.scale.x - prevScale) > 1e-4;
        if (moved) {
          this.dirtyNodeIds.add(id);
        }

        if (
          Math.abs(mesh.scale.x - targetS) > 0.01 ||
          mesh.position.distanceToSquared(this._scratchTargetPos) > 0.001
        ) {
          anyMoving = true;
        }
      }

      if (Math.abs(mesh.material.opacity - targetO) > 0.005) {
        mesh.material.opacity = MathUtils.lerp(mesh.material.opacity, targetO, smooth);
        anyMoving = true;
      } else {
        mesh.material.opacity = targetO;
      }
      mesh.visible = mesh.material.opacity > 0.01;

      if (halo) {
        this.updateNodeHalo(id, halo, mesh, discPulse, intPulse, intType);
      }
    }
    return anyMoving;
  }

  private writeEdgeCurve(slot: number, sMesh: Sprite, tMesh: Sprite): void {
    this._scratchStart.copy(sMesh.position);
    this._scratchEnd.copy(tMesh.position);

    this._scratchMid.copy(this._scratchStart).add(this._scratchEnd).multiplyScalar(0.5);
    this._scratchDir.copy(this._scratchEnd).sub(this._scratchStart);

    const dirLen = this._scratchDir.length();
    if (dirLen < 1e-4) return;

    this._scratchNormal
      .set(-this._scratchDir.y, this._scratchDir.x, this._scratchDir.z * 0.5)
      .normalize()
      .multiplyScalar(dirLen * 0.15);

    this._scratchControl.copy(this._scratchMid).add(this._scratchNormal);

    const rS = sMesh.scale.x * 0.5;
    const rT = tMesh.scale.x * 0.5;

    this._scratchDirToControl.copy(this._scratchControl).sub(this._scratchStart).normalize();
    this._scratchOffsetStart.copy(this._scratchStart).addScaledVector(this._scratchDirToControl, rS);

    this._scratchDirFromControl.copy(this._scratchEnd).sub(this._scratchControl).normalize();
    this._scratchOffsetEnd.copy(this._scratchEnd).addScaledVector(this._scratchDirFromControl, -rT);

    this._scratchCurve.v0.copy(this._scratchOffsetStart);
    this._scratchCurve.v1.copy(this._scratchControl);
    this._scratchCurve.v2.copy(this._scratchOffsetEnd);

    const positions = this.edgePositions;
    let offset = slot * VERTS_PER_EDGE * 3;
    this._scratchCurve.getPoint(0, this._scratchPrevPoint);
    for (let i = 1; i <= CURVE_SEGMENTS; i++) {
      this._scratchCurve.getPoint(i / CURVE_SEGMENTS, this._scratchCurrPoint);
      positions[offset++] = this._scratchPrevPoint.x;
      positions[offset++] = this._scratchPrevPoint.y;
      positions[offset++] = this._scratchPrevPoint.z;
      positions[offset++] = this._scratchCurrPoint.x;
      positions[offset++] = this._scratchCurrPoint.y;
      positions[offset++] = this._scratchCurrPoint.z;
      this._scratchPrevPoint.copy(this._scratchCurrPoint);
    }
  }

  private writeEdgeColor(slot: number, r: number, g: number, b: number, a: number): void {
    const colors = this.edgeColors;
    let offset = slot * VERTS_PER_EDGE * 4;
    const end = offset + VERTS_PER_EDGE * 4;
    while (offset < end) {
      colors[offset++] = r;
      colors[offset++] = g;
      colors[offset++] = b;
      colors[offset++] = a;
    }
  }

  private getEdgeDiscoveryPulse(id: string, isVisible: boolean, now: number): number {
    const started = this.edgeDiscoveryTimes.get(id);
    if (!isVisible || started === undefined) return 0;
    const elapsed = now - started;
    if (elapsed < 1200) {
      return Math.sin((elapsed / 1200) * Math.PI);
    }
    this.edgeDiscoveryTimes.delete(id);
    return 0;
  }

  private animateEdgeRecord(
    record: EdgeRecord,
    now: number,
    smooth: number,
  ): {
    animating: boolean;
    wrotePosition: boolean;
    wroteColor: boolean;
  } {
    const isVisible = this.visibleNodes.has(record.sourceId) && this.visibleNodes.has(record.targetId);
    const pulse = this.getEdgeDiscoveryPulse(record.id, isVisible, now);
    let animating = pulse > 0;
    let colorChanged = record.colorDirty;

    if (pulse > 0) {
      if (record.r !== 1 || record.g !== 1 || record.b !== 1) {
        record.r = 1;
        record.g = 1;
        record.b = 1;
        colorChanged = true;
      }
    } else {
      const baseColor = BASE_EDGE_COLORS.get(record.type) ?? DEFAULT_EDGE_COLOR;
      const colorDelta =
        Math.abs(record.r - baseColor.r) + Math.abs(record.g - baseColor.g) + Math.abs(record.b - baseColor.b);
      if (colorDelta > 0.015) {
        record.r = MathUtils.lerp(record.r, baseColor.r, smooth);
        record.g = MathUtils.lerp(record.g, baseColor.g, smooth);
        record.b = MathUtils.lerp(record.b, baseColor.b, smooth);
        animating = true;
        colorChanged = true;
      } else if (colorDelta > 0) {
        record.r = baseColor.r;
        record.g = baseColor.g;
        record.b = baseColor.b;
        colorChanged = true;
      }
    }

    const targetO = isVisible ? 0.3 + pulse * 0.7 : 0.0;
    if (Math.abs(record.opacity - targetO) > 0.005) {
      record.opacity = MathUtils.lerp(record.opacity, targetO, smooth);
      animating = true;
      colorChanged = true;
    } else if (record.opacity !== targetO) {
      record.opacity = targetO;
      colorChanged = true;
    }

    const nowVisible = record.opacity > 0.01;
    const becameVisible = nowVisible && !record.visible;
    let wroteColor = false;
    if (colorChanged || nowVisible !== record.visible) {
      this.writeEdgeColor(record.slot, record.r, record.g, record.b, nowVisible ? record.opacity : 0);
      record.colorDirty = false;
      wroteColor = true;
    }
    record.visible = nowVisible;

    let wrotePosition = false;
    if (
      nowVisible &&
      (becameVisible ||
        record.geometryDirty ||
        this.dirtyNodeIds.has(record.sourceId) ||
        this.dirtyNodeIds.has(record.targetId))
    ) {
      const sMesh = this.nodeMeshes.get(record.sourceId);
      const tMesh = this.nodeMeshes.get(record.targetId);
      if (sMesh && tMesh) {
        this.writeEdgeCurve(record.slot, sMesh, tMesh);
        record.geometryDirty = false;
        wrotePosition = true;
      }
    }

    return { animating, wrotePosition, wroteColor };
  }

  private animateEdges(now: number, smooth: number): boolean {
    if (this.edgeRecords.size === 0) return false;

    let anyAnimating = false;
    let positionsDirty = false;
    let colorsDirty = false;

    for (const record of this.edgeRecords.values()) {
      const res = this.animateEdgeRecord(record, now, smooth);
      if (res.animating) anyAnimating = true;
      if (res.wrotePosition) positionsDirty = true;
      if (res.wroteColor) colorsDirty = true;
    }

    if (positionsDirty) {
      (this.edgeBatchGeometry.getAttribute("position") as BufferAttribute).needsUpdate = true;
    }
    if (colorsDirty) {
      (this.edgeBatchGeometry.getAttribute("color") as BufferAttribute).needsUpdate = true;
    }
    return anyAnimating;
  }

  private processPendingHover(): void {
    if (!this.pendingHoverPointer) return;
    const { x, y } = this.pendingHoverPointer;
    this.pendingHoverPointer = null;
    const hovered = this.pickNodeAtPointer(x, y);
    this.renderer.domElement.style.cursor = hovered ? "pointer" : "grab";
  }

  private animate(now: number): void {
    this.rafId = null;
    if (this.disposed || this.contextLost || document.hidden) return;

    const rawDelta = this._lastFrameTime ? (now - this._lastFrameTime) / 1000 : 0.016;
    const delta = Math.min(Math.max(rawDelta, 0.001), 0.1);
    this._lastFrameTime = now;

    this.processPendingHover();

    const smooth = 1 - Math.exp(-6 * delta);
    this.animateParticles(now);

    const physicsActive = now < this.physicsAwakeUntil;
    if (physicsActive) {
      this.physicsAccumulator += delta;
      let steps = 0;
      while (this.physicsAccumulator >= FIXED_PHYSICS_STEP && steps < MAX_PHYSICS_STEPS_PER_FRAME) {
        this.physicsLayout.step();
        this.physicsAccumulator -= FIXED_PHYSICS_STEP;
        steps++;
      }
    }

    const updateGeometry =
      physicsActive ||
      this._geometryNeedsUpdate ||
      this.nodeDiscoveryTimes.size > 0 ||
      this.nodeInteractionTimes.size > 0;
    this._geometryNeedsUpdate = false;

    const nodesMoving = this.animateNodes(now, smooth, updateGeometry);
    const edgesAnimating = this.animateEdges(now, smooth);

    if (nodesMoving) {
      this._geometryNeedsUpdate = true;
    }

    if (this.autoTour) {
      if (updateGeometry || nodesMoving) {
        this.updateGraphBounds();
      }
      this.updateAutoTourFraming(delta);
    }
    const controlsMoved = this.controls.update(delta);

    const hasActiveWork =
      controlsMoved ||
      this.autoTour ||
      physicsActive ||
      nodesMoving ||
      edgesAnimating ||
      this.activeParticles.length > 0 ||
      this.nodeDiscoveryTimes.size > 0 ||
      this.nodeInteractionTimes.size > 0 ||
      this.edgeDiscoveryTimes.size > 0;

    if (this.needsRender || hasActiveWork) {
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
    }

    if (hasActiveWork || this.pendingHoverPointer !== null) {
      this.scheduleFrame();
    } else {
      this._lastFrameTime = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelScheduledFrame();

    this.resizeObserver?.disconnect();
    window.removeEventListener("resize", this.boundResizeFallbackHandler);
    document.removeEventListener("visibilitychange", this.boundVisibilityChangeHandler);

    const domEl = this.renderer.domElement;
    domEl.removeEventListener("webglcontextlost", this.boundContextLostHandler);
    domEl.removeEventListener("webglcontextrestored", this.boundContextRestoredHandler);
    domEl.removeEventListener("pointermove", this.boundPointerMoveHandler);
    domEl.removeEventListener("pointerdown", this.boundPointerDownHandler);
    domEl.removeEventListener("pointerup", this.boundPointerUpHandler);
    domEl.removeEventListener("wheel", this.boundWheelHandler);
    domEl.removeEventListener("keydown", this.boundCanvasKeydownHandler);

    this.clearSceneObjects();
    this.scene.remove(this.edgeBatch);
    this.edgeBatchGeometry.dispose();
    this.edgeBatchMaterial.dispose();

    this.placeholderTextures.ROOT.dispose();
    this.placeholderTextures.REPLY.dispose();
    this.placeholderTextures.QUOTE.dispose();
    this.haloTexture.dispose();
    this.heartTexture.dispose();
    this.repostTexture.dispose();
    this.physicsLayout.dispose();
    this.controls.stopListenToKeyEvents();
    this.controls.dispose();
    this.renderer.dispose();
    domEl.remove();
  }
}
