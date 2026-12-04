import * as THREE from "three";
import { TrackballControls } from "three/addons/controls/TrackballControls.js";
import createGraph, { type Graph } from "ngraph.graph";
import createLayout, { type Layout } from "ngraph.forcelayout";
import type { InteractionType, NetworkNode, NodeType } from "./_types";
import type { InteractionNetwork } from "./_timeline";

export const COLORS = {
  ROOT: 0x0085ff,
  REPLY: 0xffffff,
  QUOTE: 0xffaa00,
  LIKE: 0xff0055,
  REPOST: 0x00ff88,
  SELECTED: 0x38bdf8,
} as const;

const BASE_EDGE_COLORS = new Map<NodeType, THREE.Color>([
  ["root", new THREE.Color(COLORS.ROOT)],
  ["reply", new THREE.Color(COLORS.REPLY)],
  ["quote", new THREE.Color(COLORS.QUOTE)],
]);

const DEFAULT_EDGE_COLOR = new THREE.Color(0x444444);
const WHITE_COLOR = new THREE.Color(1, 1, 1);
const CURVE_SEGMENTS = 16;
const CURVE_POINT_COUNT = CURVE_SEGMENTS + 1;
const FIXED_PHYSICS_STEP = 1 / 60;
const MAX_PHYSICS_STEPS_PER_FRAME = 3;

export class WebGLUnavailableError extends Error {
  constructor(message = "WebGL is unavailable in this browser or device.") {
    super(message);
    this.name = "WebGLUnavailableError";
  }
}

interface ActiveParticle {
  sprite: THREE.Sprite;
  startTime: number;
  duration: number;
  startY: number;
  baseX: number;
  nodeId: string;
}

interface EdgeUserData {
  type: NodeType;
  sourceId: string;
  targetId: string;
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

/**
 * 3D Three.js + ngraph force-directed graph renderer with Auto Tour,
 * interaction particle effects, and raycasted node picking.
 */
export class Visualizer {
  private readonly container: HTMLElement;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: TrackballControls;

  private readonly nodeMeshes = new Map<string, THREE.Sprite>();
  private readonly haloMeshes = new Map<string, THREE.Sprite>();
  private readonly edgeLines = new Map<string, THREE.Line>();
  private readonly targetScales = new Map<string, number>();
  private readonly selectedOriginIds = new Set<string>();
  private visibleNodes = new Set<string>();
  private inspectedNodeId: string | null = null;

  private readonly textureLoader = new THREE.TextureLoader();
  private readonly textureCache = new Map<string, THREE.Texture>();
  private readonly inFlightTextures = new Map<string, Promise<THREE.Texture | null>>();
  private readonly placeholderTextures: Record<"ROOT" | "REPLY" | "QUOTE", THREE.CanvasTexture>;
  private readonly circleAlphaTexture: THREE.CanvasTexture;
  private readonly haloTexture: THREE.CanvasTexture;
  private readonly heartTexture: THREE.CanvasTexture;
  private readonly repostTexture: THREE.CanvasTexture;

  private activeParticles: ActiveParticle[] = [];
  private readonly nodeDiscoveryTimes = new Map<string, number>();
  private readonly edgeDiscoveryTimes = new Map<string, number>();
  private readonly nodeInteractionTimes = new Map<string, { time: number; type: InteractionType }>();

  private physicsGraph: Graph;
  private physicsLayout: Layout<Graph>;
  private physicsAwakeUntil = Date.now() + 5000;
  private physicsAccumulator = 0;

  autoTour = false;
  onTourChange: ((enabled: boolean) => void) | null = null;
  onNodeSelect: ((nodeId: string | null) => void) | null = null;

  private readonly tourCurrentVelocity = new THREE.Vector3();
  private readonly tourTargetVelocity = new THREE.Vector3();
  private readonly tourRotation = new THREE.Quaternion();
  private tourSpeedChangeTimer = 0;
  private readonly graphBoundingBox = new THREE.Box3();
  private readonly graphCenter = new THREE.Vector3();
  private readonly currentTourTarget = new THREE.Vector3();
  private graphRadius = 100;

  private readonly _scratchVec3_1 = new THREE.Vector3();
  private readonly _scratchVec3_2 = new THREE.Vector3();
  private readonly _scratchTargetPos = new THREE.Vector3();
  private readonly _scratchTargetScale = new THREE.Vector3();
  private readonly _scratchStart = new THREE.Vector3();
  private readonly _scratchEnd = new THREE.Vector3();
  private readonly _scratchMid = new THREE.Vector3();
  private readonly _scratchDir = new THREE.Vector3();
  private readonly _scratchNormal = new THREE.Vector3();
  private readonly _scratchControl = new THREE.Vector3();
  private readonly _scratchDirToControl = new THREE.Vector3();
  private readonly _scratchOffsetStart = new THREE.Vector3();
  private readonly _scratchDirFromControl = new THREE.Vector3();
  private readonly _scratchOffsetEnd = new THREE.Vector3();
  private readonly _scratchPoint = new THREE.Vector3();
  private readonly _scratchQuat = new THREE.Quaternion();
  private readonly _scratchEuler = new THREE.Euler();
  private readonly _scratchOffset = new THREE.Vector3();
  private readonly _scratchUp = new THREE.Vector3();
  private readonly _scratchAxisY = new THREE.Vector3(0, 1, 0);
  private readonly _scratchAxisZ = new THREE.Vector3(0, 0, 1);
  private readonly _scratchCurve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  );

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();
  private pointerDownPos: { x: number; y: number } | null = null;

  private clearGeneration = 0;
  private _lastFrameTime = 0;
  private _geometryNeedsUpdate = true;
  private needsRender = true;
  private rafId: number | null = null;
  private disposed = false;

  private readonly boundResizeHandler: () => void;
  private readonly boundPointerMoveHandler: (e: PointerEvent) => void;
  private readonly boundPointerDownHandler: (e: PointerEvent) => void;
  private readonly boundPointerUpHandler: (e: PointerEvent) => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(75, width / height, 0.1, 10000);
    this.camera.position.z = 100;

    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      throw new WebGLUnavailableError();
    }

    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(this.renderer.domElement);

    this.controls = new TrackballControls(this.camera, this.renderer.domElement);
    this.controls.rotateSpeed = 2.0;
    this.controls.zoomSpeed = 1.2;
    this.controls.panSpeed = 0.8;
    this.controls.staticMoving = false;
    this.controls.dynamicDampingFactor = 0.1;

    this.controls.addEventListener("start", () => this.stopAutoTour());
    this.controls.addEventListener("change", () => {
      this.needsRender = true;
    });

    this.textureLoader.setCrossOrigin("anonymous");
    this.circleAlphaTexture = this.createCircleAlphaTexture();
    this.placeholderTextures = this.createPlaceholders();
    this.haloTexture = this.createHaloTexture();
    this.heartTexture = this.createEmojiTexture("❤️");
    this.repostTexture = this.createEmojiTexture("♻️");

    this.physicsGraph = createGraph();
    this.physicsLayout = createPhysicsLayout(this.physicsGraph);

    this.boundResizeHandler = () => this.onWindowResize();
    this.boundPointerMoveHandler = (e) => this.handlePointerMove(e);
    this.boundPointerDownHandler = (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    };
    this.boundPointerUpHandler = (e) => this.handlePointerUp(e);

    window.addEventListener("resize", this.boundResizeHandler);
    this.renderer.domElement.addEventListener("pointermove", this.boundPointerMoveHandler);
    this.renderer.domElement.addEventListener("pointerdown", this.boundPointerDownHandler);
    this.renderer.domElement.addEventListener("pointerup", this.boundPointerUpHandler);
  }

  private pickNodeAtPointer(clientX: number, clientY: number): string | null {
    if (this.visibleNodes.size === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    this.pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNDC, this.camera);

    const targets: THREE.Object3D[] = [];
    for (const id of this.visibleNodes) {
      const sprite = this.nodeMeshes.get(id);
      if (sprite?.visible) {
        targets.push(sprite);
      }
    }
    if (targets.length === 0) return null;

    const hits = this.raycaster.intersectObjects(targets, false);
    const hitId = hits[0]?.object?.userData?.nodeId;
    return typeof hitId === "string" ? hitId : null;
  }

  private handlePointerMove(e: PointerEvent): void {
    const hovered = this.pickNodeAtPointer(e.clientX, e.clientY);
    this.renderer.domElement.style.cursor = hovered ? "pointer" : "grab";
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
  }

  wakePhysics(duration = 5000): void {
    this.physicsAwakeUntil = Date.now() + duration;
    this._geometryNeedsUpdate = true;
    this.needsRender = true;
  }

  startAutoTour(): void {
    if (this.autoTour) return;
    this.autoTour = true;
    this.tourCurrentVelocity.set(0, 0, 0);
    this.tourTargetVelocity.set(0, 0, 0);
    this.tourSpeedChangeTimer = 0;
    this.currentTourTarget.copy(this.controls.target);

    const offset = this._scratchVec3_1.subVectors(this.camera.position, this.currentTourTarget);
    if (offset.lengthSq() > 1e-6) {
      this.tourRotation.setFromUnitVectors(this._scratchAxisZ, offset.normalize());
    } else {
      this.tourRotation.set(0, 0, 0, 1);
    }

    this.needsRender = true;
    this.onTourChange?.(true);
  }

  stopAutoTour(): void {
    if (!this.autoTour) return;
    this.autoTour = false;

    // Fold any Tour zoom factor back into camera distance so TrackballControls dolly stays intuitive
    if (this.camera.zoom !== 1) {
      const offset = this._scratchVec3_1.subVectors(this.camera.position, this.controls.target);
      offset.divideScalar(Math.max(0.1, this.camera.zoom));
      this.camera.position.copy(this.controls.target).add(offset);
      this.camera.zoom = 1;
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }

    this.needsRender = true;
    this.onTourChange?.(false);
  }

  private updateAutoTourBounds(): void {
    if (this.visibleNodes.size === 0) return;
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

  private updateAutoTour(delta: number): void {
    if (!this.autoTour) {
      this.controls.update();
      return;
    }

    this.tourSpeedChangeTimer -= delta;
    if (this.tourSpeedChangeTimer <= 0) {
      this.tourTargetVelocity.set(Math.random() * 0.4 - 0.2, Math.random() * 0.4 - 0.2, Math.random() * 0.4 - 0.2);
      this.tourSpeedChangeTimer = 8.0 + Math.random() * 4.0;
    }

    const velSmooth = 1 - Math.exp(-0.5 * delta);
    this.tourCurrentVelocity.lerp(this.tourTargetVelocity, velSmooth);

    this._scratchEuler.set(
      this.tourCurrentVelocity.x * delta,
      this.tourCurrentVelocity.y * delta,
      this.tourCurrentVelocity.z * delta,
      "XYZ",
    );
    this._scratchQuat.setFromEuler(this._scratchEuler);
    this.tourRotation.multiply(this._scratchQuat);

    const radius = this.graphRadius * 3;
    this._scratchOffset.set(0, 0, radius).applyQuaternion(this.tourRotation);
    this._scratchVec3_1.copy(this.graphCenter).add(this._scratchOffset);

    const targetSmooth = 1 - Math.exp(-2.0 * delta);
    this.currentTourTarget.lerp(this.graphCenter, targetSmooth);
    this.controls.target.copy(this.currentTourTarget);

    const posSmooth = 1 - Math.exp(-1.5 * delta);
    this.camera.position.lerp(this._scratchVec3_1, posSmooth);

    this._scratchUp.copy(this._scratchAxisY).applyQuaternion(this.tourRotation);
    this.camera.up.copy(this._scratchUp);

    this.camera.lookAt(this.currentTourTarget);
    this.camera.updateMatrixWorld();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const viewMatrix = this.camera.matrixWorldInverse;
    const tempVec = this._scratchVec3_2;

    for (const nodeId of this.visibleNodes) {
      const mesh = this.nodeMeshes.get(nodeId);
      if (!mesh) continue;
      tempVec.copy(mesh.position).applyMatrix4(viewMatrix);
      minX = Math.min(minX, tempVec.x);
      maxX = Math.max(maxX, tempVec.x);
      minY = Math.min(minY, tempVec.y);
      maxY = Math.max(maxY, tempVec.y);
    }

    const width = Math.max(0.1, maxX - minX);
    const height = Math.max(0.1, maxY - minY);

    const dist = this.camera.position.distanceTo(this.currentTourTarget);
    const frustumHeight = 2 * dist * Math.tan((this.camera.fov * Math.PI) / 360);
    const frustumWidth = frustumHeight * this.camera.aspect;

    const targetZoomX = frustumWidth / (width * 1.4);
    const targetZoomY = frustumHeight / (height * 1.8);
    const targetZoom = Math.min(10.0, Math.min(targetZoomX, targetZoomY));

    this.camera.zoom += (targetZoom - this.camera.zoom) * targetSmooth;
    this.camera.updateProjectionMatrix();
  }

  clear(): void {
    this.clearGeneration++;
    this.stopAutoTour();
    this.inspectedNodeId = null;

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

    for (const line of this.edgeLines.values()) {
      this.scene.remove(line);
      if (line.material instanceof THREE.Material) {
        line.material.dispose();
      }
      line.geometry.dispose();
    }
    this.edgeLines.clear();

    this.targetScales.clear();
    this.selectedOriginIds.clear();
    this.visibleNodes.clear();
    this.nodeDiscoveryTimes.clear();
    this.edgeDiscoveryTimes.clear();
    this.nodeInteractionTimes.clear();

    this.tourCurrentVelocity.set(0, 0, 0);
    this.tourTargetVelocity.set(0, 0, 0);
    this.tourRotation.set(0, 0, 0, 1);
    this.tourSpeedChangeTimer = 0;
    this.graphBoundingBox.makeEmpty();
    this.graphCenter.set(0, 0, 0);
    this.currentTourTarget.set(0, 0, 0);
    this.graphRadius = 100;
    this.physicsAccumulator = 0;

    this.physicsLayout.dispose();
    this.physicsGraph = createGraph();
    this.physicsLayout = createPhysicsLayout(this.physicsGraph);

    this.camera.position.set(0, 0, 100);
    this.camera.up.set(0, 1, 0);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    this.wakePhysics();
    this.renderer.render(this.scene, this.camera);
  }

  private createCircleAlphaTexture(): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(64, 64, 62, 0, Math.PI * 2);
      ctx.fill();
    }
    return new THREE.CanvasTexture(canvas);
  }

  private createPlaceholders(): Record<"ROOT" | "REPLY" | "QUOTE", THREE.CanvasTexture> {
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
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };
    return {
      ROOT: create(COLORS.ROOT),
      REPLY: create(COLORS.REPLY),
      QUOTE: create(COLORS.QUOTE),
    };
  }

  private createHaloTexture(): THREE.CanvasTexture {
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
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createEmojiTexture(emoji: string): THREE.CanvasTexture {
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
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  spawnInteractionParticle(nodeId: string, type: InteractionType, reducedMotion = false): void {
    const now = Date.now();
    const existing = this.nodeInteractionTimes.get(nodeId);
    const duration = 1500;

    if (!existing || now - existing.time > duration / 2) {
      this.nodeInteractionTimes.set(nodeId, {
        time: now,
        type: existing?.type === "repost" ? "repost" : type,
      });
      this.needsRender = true;
    }

    if (reducedMotion) return;

    const nodeMesh = this.nodeMeshes.get(nodeId);
    if (!nodeMesh || !nodeMesh.visible) return;

    let countForNode = 0;
    for (const p of this.activeParticles) {
      if (p.nodeId === nodeId) countForNode++;
    }
    if (countForNode > 2) return;

    const material = new THREE.SpriteMaterial({
      map: type === "like" ? this.heartTexture : this.repostTexture,
      transparent: true,
      opacity: 1,
    });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(nodeMesh.position);
    sprite.position.y += nodeMesh.scale.y * 0.5;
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
  }

  onWindowResize(): void {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.controls.handleResize();
    this.needsRender = true;
  }

  private loadTextureAsync(url: string): Promise<THREE.Texture | null> {
    return new Promise((resolve) => {
      this.textureLoader.load(
        url,
        (texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          resolve(texture);
        },
        undefined,
        () => resolve(null),
      );
    });
  }

  private async loadAvatarTexture(url: string, nodeId: string): Promise<void> {
    const cached = this.textureCache.get(url);
    if (cached) {
      this.updateNodeTexture(nodeId, cached);
      return;
    }

    const generation = this.clearGeneration;
    let pending = this.inFlightTextures.get(url);
    if (!pending) {
      pending = (async () => {
        const proxiedUrl = `https://images.weserv.nl/?url=${encodeURIComponent(url)}&w=256&h=256&fit=cover`;
        // cdn.bsky.app omits Access-Control-Allow-Origin for WebGL textures; proxy directly to avoid CORS console noise
        const preferProxy = url.startsWith("https://cdn.bsky.app/");
        let tex = await this.loadTextureAsync(preferProxy ? proxiedUrl : url);
        if (!tex && !preferProxy) {
          tex = await this.loadTextureAsync(proxiedUrl);
        }
        if (tex) {
          if (generation !== this.clearGeneration || this.disposed) {
            tex.dispose();
            return null;
          }
          this.textureCache.set(url, tex);
        }
        this.inFlightTextures.delete(url);
        return tex;
      })();
      this.inFlightTextures.set(url, pending);
    }

    const texture = await pending;
    if (texture && generation === this.clearGeneration && !this.disposed) {
      this.updateNodeTexture(nodeId, texture);
    }
  }

  private updateNodeTexture(nodeId: string, texture: THREE.Texture): void {
    const sprite = this.nodeMeshes.get(nodeId);
    if (sprite) {
      sprite.material.map = texture;
      sprite.material.alphaMap = this.circleAlphaTexture;
      sprite.material.needsUpdate = true;
      this.needsRender = true;
    }
  }

  private createNodeMesh(node: NetworkNode): THREE.Sprite {
    let placeholderMap = this.placeholderTextures.REPLY;
    if (node.type === "root") {
      placeholderMap = this.placeholderTextures.ROOT;
    } else if (node.type === "quote") {
      placeholderMap = this.placeholderTextures.QUOTE;
    }

    const mat = new THREE.SpriteMaterial({
      map: placeholderMap,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.setScalar(0.001);
    sprite.userData = { nodeId: node.id };
    this.scene.add(sprite);
    this.nodeMeshes.set(node.id, sprite);

    const haloMat = new THREE.SpriteMaterial({
      map: this.haloTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const halo = new THREE.Sprite(haloMat);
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

  private createEdgeLine(id: string, type: NodeType, sourceId: string, targetId: string): THREE.Line {
    const color = BASE_EDGE_COLORS.get(type) ?? DEFAULT_EDGE_COLOR;
    const material = new THREE.LineBasicMaterial({
      color: color.clone(),
      transparent: true,
      opacity: 0,
    });

    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(CURVE_POINT_COUNT * 3);
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));

    const line = new THREE.Line(geometry, material);
    const data: EdgeUserData = { type, sourceId, targetId };
    line.userData = data;
    this.scene.add(line);
    this.edgeLines.set(id, line);
    return line;
  }

  private addPhysicsNode(nodeId: string, node: NetworkNode, network: InteractionNetwork): void {
    const mesh = this.createNodeMesh(node);
    this.nodeDiscoveryTimes.set(nodeId, Date.now());
    this.physicsGraph.addNode(nodeId);

    const parentId = network.parentByTarget.get(nodeId);
    const parentInPhysics = parentId ? this.physicsGraph.getNode(parentId) : undefined;
    if (parentId && parentInPhysics) {
      const pPos = this.physicsLayout.getNodePosition(parentId);
      let hash = 0;
      for (let j = 0; j < nodeId.length; j++) {
        hash = (hash << 5) - hash + nodeId.charCodeAt(j);
        hash |= 0;
      }
      const offsetX = ((hash % 100) / 100 - 0.5) * 5;
      const offsetY = (((hash >> 8) % 100) / 100 - 0.5) * 5;
      const offsetZ = (((hash >> 16) % 100) / 100 - 0.5) * 5;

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

  private addPhysicsEdges(network: InteractionNetwork, visibleNodeIds: Set<string>): void {
    for (const edge of network.edges) {
      if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) {
        continue;
      }
      const edgeId = `${edge.source}\0${edge.target}`;
      if (this.edgeLines.has(edgeId)) continue;

      const sourceInPhysics = this.physicsGraph.getNode(edge.source);
      const targetInPhysics = this.physicsGraph.getNode(edge.target);
      if (sourceInPhysics && targetInPhysics) {
        this.physicsGraph.addLink(edge.source, edge.target);
        this.createEdgeLine(edgeId, edge.type, edge.source, edge.target);
        this.edgeDiscoveryTimes.set(edgeId, Date.now());
      }
    }
  }

  update(network: InteractionNetwork, visibleNodeIds: Set<string>): void {
    const oldSize = this.visibleNodes.size;
    this.visibleNodes = visibleNodeIds;
    if (visibleNodeIds.size !== oldSize) {
      this.wakePhysics();
    }

    for (const nodeId of visibleNodeIds) {
      const node = network.nodes.get(nodeId);
      if (!node) continue;

      const baseRadius = node.type === "root" ? 8.0 : 5.0;
      const totalVolume = Math.pow(baseRadius, 3) + (node.metrics.likes + node.metrics.reposts) * 10.0;
      const newScale = Math.pow(totalVolume, 1 / 3);
      if (this.targetScales.get(nodeId) !== newScale) {
        this.targetScales.set(nodeId, newScale);
        this._geometryNeedsUpdate = true;
      }

      if (!this.nodeMeshes.has(nodeId)) {
        this.addPhysicsNode(nodeId, node, network);
      }
    }

    this.addPhysicsEdges(network, visibleNodeIds);
    this.needsRender = true;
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
    halo: THREE.Sprite,
    mesh: THREE.Sprite,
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
        this._scratchTargetPos.set(pos.x, pos.y, pos.z || 0);
        mesh.position.lerp(this._scratchTargetPos, smooth);
        this._scratchTargetScale.set(targetS, targetS, 1.0);
        mesh.scale.lerp(this._scratchTargetScale, smooth);
        if (
          Math.abs(mesh.scale.x - targetS) > 0.01 ||
          mesh.position.distanceToSquared(this._scratchTargetPos) > 0.001
        ) {
          anyMoving = true;
        }
      }

      if (Math.abs(mesh.material.opacity - targetO) > 0.005) {
        mesh.material.opacity = THREE.MathUtils.lerp(mesh.material.opacity, targetO, smooth);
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

  private updateEdgeGeometry(line: THREE.Line, sMesh: THREE.Sprite, tMesh: THREE.Sprite): void {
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

    const posAttr = line.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < CURVE_POINT_COUNT; i++) {
      this._scratchCurve.getPoint(i / CURVE_SEGMENTS, this._scratchPoint);
      posAttr.setXYZ(i, this._scratchPoint.x, this._scratchPoint.y, this._scratchPoint.z);
    }
    posAttr.needsUpdate = true;
    line.geometry.computeBoundingSphere();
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

  private animateEdgeLine(id: string, line: THREE.Line, now: number, smooth: number, updateGeometry: boolean): boolean {
    const { type, sourceId, targetId } = line.userData as EdgeUserData;
    const isVisible = this.visibleNodes.has(sourceId) && this.visibleNodes.has(targetId);
    const pulse = this.getEdgeDiscoveryPulse(id, isVisible, now);
    let animating = pulse > 0;

    const mat = line.material as THREE.LineBasicMaterial;
    if (pulse > 0) {
      mat.color.copy(WHITE_COLOR);
    } else {
      const baseColor = BASE_EDGE_COLORS.get(type) ?? DEFAULT_EDGE_COLOR;
      const colorDelta =
        Math.abs(mat.color.r - baseColor.r) + Math.abs(mat.color.g - baseColor.g) + Math.abs(mat.color.b - baseColor.b);
      if (colorDelta > 0.015) {
        mat.color.lerp(baseColor, smooth);
        animating = true;
      } else {
        mat.color.copy(baseColor);
      }
    }

    const targetO = isVisible ? 0.3 + pulse * 0.7 : 0.0;
    if (Math.abs(mat.opacity - targetO) > 0.005) {
      mat.opacity = THREE.MathUtils.lerp(mat.opacity, targetO, smooth);
      animating = true;
    } else {
      mat.opacity = targetO;
    }
    line.visible = mat.opacity > 0.01;

    if (line.visible && updateGeometry) {
      const sMesh = this.nodeMeshes.get(sourceId);
      const tMesh = this.nodeMeshes.get(targetId);
      if (sMesh && tMesh) {
        this.updateEdgeGeometry(line, sMesh, tMesh);
      }
    }
    return animating;
  }

  private animateEdges(now: number, smooth: number, updateGeometry: boolean): boolean {
    let anyAnimating = false;
    for (const [id, line] of this.edgeLines) {
      if (this.animateEdgeLine(id, line, now, smooth, updateGeometry)) {
        anyAnimating = true;
      }
    }
    return anyAnimating;
  }

  start(): void {
    if (this.rafId !== null || this.disposed) return;
    this.animate();
  }

  private animate(): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this.animate());

    const now = Date.now();
    const rawDelta = this._lastFrameTime ? (now - this._lastFrameTime) / 1000 : 0.016;
    const delta = Math.min(Math.max(rawDelta, 0.001), 0.1);
    this._lastFrameTime = now;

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
    const edgesAnimating = this.animateEdges(now, smooth, updateGeometry || nodesMoving);

    if (nodesMoving) {
      this._geometryNeedsUpdate = true;
    }

    if (this.autoTour) {
      if (updateGeometry || nodesMoving) {
        this.updateAutoTourBounds();
      }
      this.updateAutoTour(delta);
      this.needsRender = true;
    } else {
      this.controls.update();
    }

    if (this.needsRender || physicsActive || nodesMoving || edgesAnimating || this.activeParticles.length > 0) {
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener("resize", this.boundResizeHandler);
    this.renderer.domElement.removeEventListener("pointermove", this.boundPointerMoveHandler);
    this.renderer.domElement.removeEventListener("pointerdown", this.boundPointerDownHandler);
    this.renderer.domElement.removeEventListener("pointerup", this.boundPointerUpHandler);

    this.clear();
    this.circleAlphaTexture.dispose();
    this.placeholderTextures.ROOT.dispose();
    this.placeholderTextures.REPLY.dispose();
    this.placeholderTextures.QUOTE.dispose();
    this.haloTexture.dispose();
    this.heartTexture.dispose();
    this.repostTexture.dispose();
    this.physicsLayout.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
