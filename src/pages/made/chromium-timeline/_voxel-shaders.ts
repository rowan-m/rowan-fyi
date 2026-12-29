/**
 * Lean, PowerVR/mobile-friendly WebGL2 InstancedBufferGeometry shaders:
 *  - Zero THREE.InstancedMesh (eliminates ~1.4 MB of unused instanceMatrix VBOs)
 *  - Single CPU-evaluated feature buffer shared by Vehicles, Shadows, Picking, and Spotlight Car
 *  - Hardware HSR-friendly opaque cutout rendering (Bricks/Vehicles/Props/Dino) & zero-discard geometry for Shadows/Shockwaves/Trails/Weather
 *  - Day-sorted draw-count clamping on Trails & Global Popups (0 trail instances on Frame 1, ~20 active popups/frame)
 *  - Batched 1-draw-call Milestone Plate & Dynamic Count Badge billboard atlases
 */

import * as THREE from "three";
import { STAGE_LINES, STAGE_ORDER } from "./_data";
import type { OverworldPropSpec } from "./_overworld-map";
import {
  BRICK_D,
  BRICK_H,
  BRICK_W,
  FEATURE_DYN_STRIDE,
  HALF_SPAN_X,
  evaluateAllFeaturesIntoBuffer,
  evaluateTrainWorldPos,
  isExpressStartStation,
  type PackedFeatureLayout,
  type SpotlightPathPoint,
  type TransitWorldLayout,
} from "./_transit-layout";
import type { EventType } from "./_types";

const EVENT_ICON_COL: Record<EventType, number> = {
  lgtm: 0,
  blink_dev: 1,
  github_issue: 2,
  github_comment: 2,
  gate_review: 3,
};

export function buildStageColorUniforms(isNight: boolean): THREE.Color[] {
  return STAGE_ORDER.map((k) => new THREE.Color(isNight ? STAGE_LINES[k].hexNight : STAGE_LINES[k].hexDay));
}

function makeInstancedGeometry(base: THREE.BufferGeometry, instanceCount: number): THREE.InstancedBufferGeometry {
  const geom = new THREE.InstancedBufferGeometry();
  geom.index = base.index;
  geom.attributes.position = base.attributes.position;
  if (base.attributes.uv) geom.attributes.uv = base.attributes.uv;
  if (base.attributes.normal) geom.attributes.normal = base.attributes.normal;
  geom.instanceCount = instanceCount;
  base.dispose();
  return geom;
}

function upperBound(sorted: Float32Array, target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const GLSL_STAGE_LOOKUP = /* glsl */ `
uniform vec3 uStageColors[6];
vec3 lookupStageColor(int idx){
  if(idx==0)return uStageColors[0];
  if(idx==1)return uStageColors[1];
  if(idx==2)return uStageColors[2];
  if(idx==3)return uStageColors[3];
  if(idx==4)return uStageColors[4];
  return uStageColors[5];
}`;

const GLSL_DIR_ROW = /* glsl */ `
float pickDirRow(vec2 posXZ,vec2 tanXZ,out bool isSide){
  vec2 toCam=normalize(cameraPosition.xz-posXZ+vec2(0.0001));
  vec2 fwd=normalize(tanXZ);
  vec2 rn=vec2(-fwd.y,fwd.x);
  float fd=dot(toCam,fwd);
  float sd=dot(toCam,rn);
  if(abs(fd)>abs(sd)*1.12){isSide=false;return fd>0.0?2.0:3.0;}
  isSide=true;return sd>=0.0?0.0:1.0;
}`;

/* ==================== 0. SHARED CPU->GPU DYNAMIC FEATURE POOL ==================== */

export interface GpuFeaturePoolHandle {
  data: Float32Array;
  interleaved: THREE.InstancedInterleavedBuffer;
  dyn0: THREE.InterleavedBufferAttribute; // (x, y, z, sx)
  dyn1: THREE.InterleavedBufferAttribute; // (tx, tz, sy, tiltRad)
  dyn2: THREE.InterleavedBufferAttribute; // (stageIdx, flags)
  staticMeta: THREE.InstancedBufferAttribute; // (index, vehicleTypeIdx)
  count: number;
  sync: (playheadDay: number, force?: boolean) => void;
}

export function createFeaturePool(layout: TransitWorldLayout): GpuFeaturePoolHandle {
  const count = Math.max(1, layout.packed.length);
  const data = new Float32Array(count * FEATURE_DYN_STRIDE);
  const interleaved = new THREE.InstancedInterleavedBuffer(data, FEATURE_DYN_STRIDE, 1);
  interleaved.setUsage(THREE.DynamicDrawUsage);

  const dyn0 = new THREE.InterleavedBufferAttribute(interleaved, 4, 0, false);
  const dyn1 = new THREE.InterleavedBufferAttribute(interleaved, 4, 4, false);
  const dyn2 = new THREE.InterleavedBufferAttribute(interleaved, 2, 8, false);

  const staticArr = new Float32Array(count * 3);
  for (let i = 0; i < layout.packed.length; i++) {
    staticArr[i * 3] = i;
    staticArr[i * 3 + 1] = layout.packed[i].vehicleTypeIdx;
    staticArr[i * 3 + 2] = layout.packed[i].paintVariant;
  }
  const staticMeta = new THREE.InstancedBufferAttribute(staticArr, 3);

  let lastDay = Number.NaN;
  const sync = (playheadDay: number, force = false) => {
    if (!force && playheadDay === lastDay) return;
    lastDay = playheadDay;
    evaluateAllFeaturesIntoBuffer(layout, playheadDay, data);
    interleaved.needsUpdate = true;
  };
  sync(layout.startDay, true);

  return { data, interleaved, dyn0, dyn1, dyn2, staticMeta, count, sync };
}

/* ==================== 1. ANIMATED MODE 7 WATER FLOOR (MEDIUMP, FAST HASH) ==================== */

export interface Mode7FloorHandle {
  material: THREE.ShaderMaterial;
  uniforms: {
    uMap: { value: THREE.Texture };
    uTime: { value: number };
    uIsNight: { value: number };
  };
}

const MODE7_FLOOR_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPos;
void main(){
  vUv=uv;
  vec4 wp=modelMatrix*vec4(position,1.0);
  vWorldPos=wp.xyz;
  gl_Position=projectionMatrix*viewMatrix*wp;
}`;

const MODE7_FLOOR_FRAG = /* glsl */ `
precision mediump float;
uniform sampler2D uMap;
uniform float uTime;
uniform float uIsNight;
varying vec2 vUv;
varying vec3 vWorldPos;
float hash21(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*0.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
void main(){
  vec4 tex=texture2D(uMap,vUv);
  vec3 col=tex.rgb;
  float mask=tex.a;
  if(mask<0.62){
    float stepT=floor(uTime*7.0);
    float band=mod(floor(vWorldPos.z*1.7-stepT*1.35)+floor(vWorldPos.x*0.9),4.0);
    col=mix(col,uIsNight>0.5?vec3(0.75,0.95,1.0):vec3(0.98,1.0,1.0),step(2.6,band)*0.32);
  }else if(mask<0.78){
    float stepT=floor(uTime*4.5);
    vec2 cell=vec2(floor(vWorldPos.x*0.85),floor(vWorldPos.z*0.75-stepT*0.8));
    float rip=step(0.84,hash21(cell));
    col=mix(col,uIsNight>0.5?vec3(0.42,0.74,0.92):vec3(0.88,0.97,1.0),rip*0.44);
  }else if(mask<0.93){
    float stepT=floor(uTime*2.2);
    vec2 cell=vec2(floor(vWorldPos.x*0.26+stepT*0.35),floor(vWorldPos.z*0.55));
    float h=hash21(cell);
    float wave=step(0.92,h)*step(0.18,fract(vWorldPos.x*0.26+stepT*0.35));
    col=mix(col,uIsNight>0.5?vec3(0.36,0.62,0.84):vec3(0.84,0.96,1.0),wave*0.52);
  }
  gl_FragColor=vec4(col,1.0);
  #include <colorspace_fragment>
}`;

export function createMode7WaterMaterial(map: THREE.Texture, isNight: boolean): Mode7FloorHandle {
  const uniforms = {
    uMap: { value: map },
    uTime: { value: 0 },
    uIsNight: { value: isNight ? 1 : 0 },
  };
  const material = new THREE.ShaderMaterial({
    vertexShader: MODE7_FLOOR_VERT,
    fragmentShader: MODE7_FLOOR_FRAG,
    uniforms,
    transparent: false,
  });
  return { material, uniforms };
}

/* ==================== 2. FEATURE TRAILS (DAY-SORTED INSTANCE CLAMP, FRONTSIDE, ZERO DISCARD) ==================== */

export interface GpuActiveTrailsHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uStageColors: { value: THREE.Color[] };
    uBorderColor: { value: THREE.Color };
    uPlayheadDay: { value: number };
    uMaxAge: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  setPlayheadDay: (day: number) => void;
  dispose: () => void;
}

const ACTIVE_TRAILS_VERT = /* glsl */ `
attribute vec3 aP1;
attribute vec3 aP2;
attribute vec3 aSegTiming;
attribute vec2 aSegMeta;
${GLSL_STAGE_LOOKUP}
uniform float uPlayheadDay;
uniform float uMaxAge;
uniform float uSelectedIdx;
uniform float uDimOthers;
uniform float uTrafficOpacity;
varying vec3 vColor;
varying float vAlpha;
varying float vAcross;
varying float vIsTrans;
void main(){
  float day1=aSegTiming.x;
  float day2=aSegTiming.y;
  bool isSelected=abs(aSegMeta.y-uSelectedIdx)<0.25;
  float age=uPlayheadDay-day2;
  if(uPlayheadDay<day1||isSelected||age>uMaxAge){
    vAlpha=0.0;vColor=vec3(0.0);vAcross=0.0;vIsTrans=0.0;
    gl_Position=vec4(2.0,2.0,2.0,1.0);return;
  }
  float growFrac=clamp((uPlayheadDay-day1)/max(0.01,day2-day1),0.0,1.0);
  vec3 p2=mix(aP1,aP2,growFrac);
  vec3 diff=p2-aP1;
  float len=length(diff.xz);
  if(len<0.02){
    vAlpha=0.0;vColor=vec3(0.0);vAcross=0.0;vIsTrans=0.0;
    gl_Position=vec4(2.0,2.0,2.0,1.0);return;
  }
  bool isTrans=aSegTiming.z>0.5;
  float width=isTrans?0.38:0.22;
  vec2 perp=vec2(-diff.z,diff.x)/len;
  float along=position.x+0.5;
  vec3 center=mix(aP1,p2,along);
  // Base plane lies flat in XZ (normal +Y), so position.z spans [-0.5, 0.5] across track
  vec3 worldPos=center+vec3(perp.x*position.z*width,0.0,perp.y*position.z*width);
  vColor=lookupStageColor(int(aSegMeta.x+0.5));
  float ageFade=1.0-smoothstep(uMaxAge*0.75,uMaxAge,age);
  float baseAlpha=(isTrans?0.74:0.36)*ageFade;
  if(uDimOthers>0.5)baseAlpha*=0.14;
  vAlpha=baseAlpha*uTrafficOpacity;
  vAcross=position.z*2.0;
  vIsTrans=isTrans?1.0:0.0;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

const ACTIVE_TRAILS_FRAG = /* glsl */ `
precision mediump float;
uniform vec3 uBorderColor;
varying vec3 vColor;
varying float vAlpha;
varying float vAcross;
varying float vIsTrans;
void main(){
  float edge=abs(vAcross);
  vec3 col=vColor;
  if(vIsTrans>0.5&&edge>0.72)col=uBorderColor;
  else if(edge<0.28)col=mix(vColor,vec3(1.0),0.22);
  gl_FragColor=vec4(col,vAlpha);
  #include <colorspace_fragment>
}`;

export function createGpuActiveTrailsMesh(
  layout: TransitWorldLayout,
  isNight: boolean,
  isMobile: boolean,
): GpuActiveTrailsHandle {
  const segs = layout.trailSegments;
  const n = segs.length;
  const count = Math.max(1, n);

  const aP1 = new Float32Array(count * 3);
  const aP2 = new Float32Array(count * 3);
  const aSegTiming = new Float32Array(count * 3);
  const aSegMeta = new Float32Array(count * 2);
  const sortedDay1 = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const s = segs[i];
    const i3 = i * 3;
    aP1[i3] = s.x1;
    aP1[i3 + 1] = s.y1;
    aP1[i3 + 2] = s.z1;
    aP2[i3] = s.x2;
    aP2[i3 + 1] = s.y2;
    aP2[i3 + 2] = s.z2;
    aSegTiming[i3] = s.day1;
    aSegTiming[i3 + 1] = s.day2;
    aSegTiming[i3 + 2] = s.isTransition ? 1 : 0;
    aSegMeta[i * 2] = s.stageIdx;
    aSegMeta[i * 2 + 1] = s.featureIndex;
    sortedDay1[i] = s.day1;
  }
  if (!n) aSegTiming[0] = 1e9;

  // Rotate base quad flat (+Y normal) so FrontSide suffices with zero DoubleSide overhead
  const base = new THREE.PlaneGeometry(1, 1);
  base.rotateX(-Math.PI * 0.5);
  const geom = makeInstancedGeometry(base, 0);
  geom.setAttribute("aP1", new THREE.InstancedBufferAttribute(aP1, 3));
  geom.setAttribute("aP2", new THREE.InstancedBufferAttribute(aP2, 3));
  geom.setAttribute("aSegTiming", new THREE.InstancedBufferAttribute(aSegTiming, 3));
  geom.setAttribute("aSegMeta", new THREE.InstancedBufferAttribute(aSegMeta, 2));

  const uniforms = {
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uBorderColor: { value: new THREE.Color(isNight ? 0x0b0f1a : 0x1e293b) },
    uPlayheadDay: { value: layout.startDay },
    uMaxAge: { value: isMobile ? 95.0 : 1e9 },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
    uTrafficOpacity: { value: 1 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: ACTIVE_TRAILS_VERT,
    fragmentShader: ACTIVE_TRAILS_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  const setPlayheadDay = (day: number) => {
    uniforms.uPlayheadDay.value = day;
    geom.instanceCount = n > 0 ? upperBound(sortedDay1, day) : 0;
  };
  setPlayheadDay(layout.startDay);

  return {
    mesh,
    uniforms,
    setPlayheadDay,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 3. 4-WAY FEATURE-TYPE VEHICLES & OPAQUE SPOTLIGHT CAR ==================== */

export interface GpuFeaturesHandle {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uStageColors: { value: THREE.Color[] };
    uAnimFrame: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const FEATURES_VERT_SHADER = /* glsl */ `
attribute vec4 aDyn0;
attribute vec4 aDyn1;
attribute vec2 aDyn2;
attribute vec3 aStaticMeta;
${GLSL_STAGE_LOOKUP}
${GLSL_DIR_ROW}
uniform float uAnimFrame;
uniform float uSelectedIdx;
uniform float uDimOthers;
uniform float uTrafficOpacity;
varying vec2 vUv;
varying vec3 vStageCol;
varying vec3 vPaintTint;
varying float vAlpha;
vec3 lookupPaintTint(float variant, float vType){
  if(abs(vType-3.0)<0.25)return vec3(1.0);
  int idx=int(variant+0.5);
  if(idx==1)return vec3(1.06,0.92,0.90);
  if(idx==2)return vec3(0.90,0.98,1.08);
  if(idx==3)return vec3(1.06,1.03,0.86);
  if(idx==4)return vec3(0.90,1.05,0.93);
  if(idx==5)return vec3(1.02,0.92,1.08);
  return vec3(1.0);
}
void main(){
  float sx=aDyn0.w;
  bool isSelected=abs(aStaticMeta.x-uSelectedIdx)<0.25;
  if(sx<=0.001||(isSelected&&uDimOthers>0.5)){
    vAlpha=0.0;vUv=vec2(0.0);vStageCol=vec3(1.0);vPaintTint=vec3(1.0);
    gl_Position=vec4(2.0,2.0,2.0,1.0);return;
  }
  vec3 pos=aDyn0.xyz;
  vec2 tanXZ=aDyn1.xy;
  float sy=aDyn1.z;
  float tiltRad=aDyn1.w;
  bool isSide;
  float dirRow=pickDirRow(pos.xz,tanXZ,isSide);
  float bobY=aDyn2.y>0.5?0.0:mod(uAnimFrame+aStaticMeta.x,2.0)*0.07;
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float totalTilt=0.0;
  if(isSide){
    vec3 tan3=vec3(tanXZ.x,0.0,tanXZ.y);
    float ct=clamp(atan(dot(tan3,camUp),max(0.25,dot(tan3,camRight)))*0.48,-0.28,0.28);
    totalTilt=ct+tiltRad;
  }
  float c=cos(totalTilt);
  float s=sin(totalTilt);
  vec2 local=vec2(position.x*sx,(position.y+0.5)*sy);
  vec2 rot=vec2(local.x*c-local.y*s,local.x*s+local.y*c);
  vec3 worldPos=pos+vec3(0.0,bobY,0.0)+camRight*rot.x+camUp*rot.y;
  float vBase=(3.0-dirRow)*0.25;
  vUv=vec2((aStaticMeta.y+uv.x)*0.125,vBase+uv.y*0.25);
  vStageCol=lookupStageColor(int(aDyn2.x+0.5));
  vPaintTint=lookupPaintTint(aStaticMeta.z,aStaticMeta.y);
  vAlpha=(uDimOthers>0.5?0.16:1.0)*uTrafficOpacity;
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

const VEHICLE_FRAG_SHADER = /* glsl */ `
precision mediump float;
uniform sampler2D uAtlas;
varying vec2 vUv;
varying vec3 vStageCol;
varying vec3 vPaintTint;
varying float vAlpha;
void main(){
  if(vAlpha<=0.015)discard;
  vec4 tex=texture2D(uAtlas,vUv);
  if(tex.a<0.45)discard;
  vec3 rgb=tex.rgb;
  if(rgb.r>0.72&&rgb.b>0.72&&rgb.g<0.45){
    float hi=smoothstep(0.05,0.28,rgb.g);
    rgb=mix(vStageCol,min(vec3(1.0),vStageCol*1.45+vec3(0.28)),hi);
  }else if(max(rgb.r,max(rgb.g,rgb.b))>0.24){
    rgb=clamp(rgb*vPaintTint,0.0,1.0);
  }
  gl_FragColor=vec4(rgb,vAlpha);
  #include <colorspace_fragment>
}`;

const SPRITE_FRAG_SHADER = /* glsl */ `
precision mediump float;
uniform sampler2D uAtlas;
varying vec2 vUv;
varying float vAlpha;
void main(){
  if(vAlpha<=0.015)discard;
  vec4 tex=texture2D(uAtlas,vUv);
  if(tex.a<0.45)discard;
  gl_FragColor=vec4(tex.rgb,vAlpha);
  #include <colorspace_fragment>
}`;

export function createGpuFeatureSpritesMesh(
  pool: GpuFeaturePoolHandle,
  atlas: THREE.Texture,
  isNight: boolean,
): GpuFeaturesHandle {
  const geom = makeInstancedGeometry(new THREE.PlaneGeometry(1, 1), pool.count);
  geom.setAttribute("aDyn0", pool.dyn0);
  geom.setAttribute("aDyn1", pool.dyn1);
  geom.setAttribute("aDyn2", pool.dyn2);
  geom.setAttribute("aStaticMeta", pool.staticMeta);

  const uniforms = {
    uAtlas: { value: atlas },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uAnimFrame: { value: 0 },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
    uTrafficOpacity: { value: 1 },
  };

  // Opaque cutout by default (Hardware HSR friendly); switches to transparent only when dimmed!
  const mat = new THREE.ShaderMaterial({
    vertexShader: FEATURES_VERT_SHADER,
    fragmentShader: VEHICLE_FRAG_SHADER,
    uniforms,
    transparent: false,
    depthTest: true,
    depthWrite: true,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  return {
    mesh,
    material: mat,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

export interface GpuSpotlightCarHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uPos: { value: THREE.Vector3 };
    uTangentXZ: { value: THREE.Vector2 };
    uTypeIdx: { value: number };
    uStageCol: { value: THREE.Color };
    uScale: { value: number };
  };
  dispose: () => void;
}

const SPOTLIGHT_CAR_VERT = /* glsl */ `
${GLSL_DIR_ROW}
uniform vec3 uPos;
uniform vec2 uTangentXZ;
uniform float uTypeIdx;
uniform vec3 uStageCol;
uniform float uScale;
varying vec2 vUv;
varying vec3 vStageCol;
varying vec3 vPaintTint;
varying float vAlpha;
void main(){
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  bool isSide;
  float dirRow=pickDirRow(uPos.xz,uTangentXZ,isSide);
  vec3 worldPos=uPos+camRight*(position.x*uScale)+camUp*((position.y+0.5)*uScale);
  vUv=vec2((uTypeIdx+uv.x)*0.125,(3.0-dirRow)*0.25+uv.y*0.25);
  vStageCol=uStageCol;
  vPaintTint=vec3(1.0);
  vAlpha=1.0;
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

export function createGpuSpotlightCarMesh(atlas: THREE.Texture): GpuSpotlightCarHandle {
  const geom = new THREE.PlaneGeometry(1, 1);
  const uniforms = {
    uAtlas: { value: atlas },
    uPos: { value: new THREE.Vector3() },
    uTangentXZ: { value: new THREE.Vector2(1, 0) },
    uTypeIdx: { value: 0 },
    uStageCol: { value: new THREE.Color(0x22c55e) },
    uScale: { value: 2.95 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SPOTLIGHT_CAR_VERT,
    fragmentShader: VEHICLE_FRAG_SHADER,
    uniforms,
    transparent: false,
    depthTest: true,
    depthWrite: true,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 15;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 4. GROUND SHADOWS (8-GON GEOMETRY, FRONTSIDE, ZERO DISCARD) ==================== */

export interface GpuShadowsHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const SHADOWS_VERT_SHADER = /* glsl */ `
attribute vec4 aDyn0;
attribute vec2 aDyn2;
attribute vec3 aStaticMeta;
uniform float uSelectedIdx;
uniform float uDimOthers;
uniform float uTrafficOpacity;
varying float vAlpha;
void main(){
  if(aDyn0.w<=0.001){vAlpha=0.0;gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  bool isSel=abs(aStaticMeta.x-uSelectedIdx)<0.25;
  float ps=(aDyn2.y>0.5&&!isSel)?0.78:1.0;
  float hf=clamp(1.0-aDyn0.y*0.055,0.4,1.0);
  float s=ps*hf*(isSel?1.25:1.0);
  vec3 worldPos=vec3(aDyn0.x+position.x*1.75*s,0.09,aDyn0.z+position.z*1.02*s);
  float baseA=(uDimOthers>0.5&&!isSel)?0.06:0.34;
  vAlpha=baseA*hf*(isSel?1.0:uTrafficOpacity);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

const FLAT_SHADOW_FRAG = /* glsl */ `
precision mediump float;
varying float vAlpha;
void main(){
  gl_FragColor=vec4(0.04,0.06,0.12,vAlpha);
}`;

export function createGpuShadowsMesh(pool: GpuFeaturePoolHandle): GpuShadowsHandle {
  const base = new THREE.CircleGeometry(0.5, 8);
  base.rotateX(-Math.PI * 0.5);
  const geom = makeInstancedGeometry(base, pool.count);
  geom.setAttribute("aDyn0", pool.dyn0);
  geom.setAttribute("aDyn2", pool.dyn2);
  geom.setAttribute("aStaticMeta", pool.staticMeta);

  const uniforms = { uSelectedIdx: { value: -1 }, uDimOthers: { value: 0 }, uTrafficOpacity: { value: 1 } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SHADOWS_VERT_SHADER,
    fragmentShader: FLAT_SHADOW_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 5. FEATURE-TYPE STACKED BRICKS (OPAQUE HSR DEFAULT, ZERO DISCARD) ==================== */

export interface GpuFeatureStacksHandle {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  uniforms: {
    uPlayheadDay: { value: number };
    uForceFull: { value: number };
    uNewColorA: { value: THREE.Color };
    uNewColorB: { value: THREE.Color };
    uEnhColorA: { value: THREE.Color };
    uEnhColorB: { value: THREE.Color };
    uRemColorA: { value: THREE.Color };
    uRemColorB: { value: THREE.Color };
    uHighlightColor: { value: THREE.Color };
    uBorderColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const BRICKS_VERT_SHADER = /* glsl */ `
attribute vec4 aTargetPosYaw;
attribute vec4 aFlightSpec;
attribute vec3 aBrickMeta;
uniform float uPlayheadDay;
uniform float uForceFull;
uniform vec3 uNewColorA;
uniform vec3 uNewColorB;
uniform vec3 uEnhColorA;
uniform vec3 uEnhColorB;
uniform vec3 uRemColorA;
uniform vec3 uRemColorB;
uniform vec3 uHighlightColor;
uniform float uSelectedIdx;
uniform float uDimOthers;
varying vec3 vColor;
varying vec3 vNormal;
varying vec2 vUv;
varying float vAlpha;
varying float vIsRemoval;
void main(){
  float launchDay=aFlightSpec.x;
  float landDay=aFlightSpec.y;
  bool forced=uForceFull>0.5;
  if(!forced&&uPlayheadDay<launchDay){
    vAlpha=0.0;vColor=vec3(0.0);vNormal=normal;vUv=uv;vIsRemoval=0.0;
    gl_Position=vec4(2.0,2.0,2.0,1.0);return;
  }
  float rawT=forced?1.0:clamp((uPlayheadDay-launchDay)/max(0.8,landDay-launchDay),0.0,1.0);
  float t=rawT*rawT*(3.0-2.0*rawT);
  vec3 pos=mix(vec3(aFlightSpec.z,0.9,aFlightSpec.w),aTargetPosYaw.xyz,t);
  pos.y+=sin(t*3.14159265)*max(4.2,aTargetPosYaw.y+2.6);
  float postLand=forced?99.0:(uPlayheadDay-landDay);
  float sx=${BRICK_W.toFixed(2)};
  float sy=${BRICK_H.toFixed(2)};
  float sz=${BRICK_D.toFixed(2)};
  if(postLand>=0.0&&postLand<2.2){
    float b=sin((postLand/2.2)*3.14159265)*(1.0-postLand/2.2);
    sx*=1.0+b*0.16;sy*=1.0-b*0.22;sz*=1.0+b*0.16;
  }
  bool isSel=abs(aBrickMeta.x-uSelectedIdx)<0.25;
  if(isSel){sx*=1.14;sy*=1.14;sz*=1.14;}
  float yaw=aTargetPosYaw.w+(1.0-t)*0.8;
  float cy=cos(yaw);float sya=sin(yaw);
  vec3 sc=position*vec3(sx,sy,sz);
  vec3 rot=vec3(sc.x*cy-sc.z*sya,sc.y,sc.x*sya+sc.z*cy);
  vNormal=vec3(normal.x*cy-normal.z*sya,normal.y,normal.x*sya+normal.z*cy);
  vUv=uv;
  float kind=aBrickMeta.z;
  vec3 baseCol=kind>1.5?mix(uRemColorA,uRemColorB,aBrickMeta.y):(kind>0.5?mix(uEnhColorA,uEnhColorB,aBrickMeta.y):mix(uNewColorA,uNewColorB,aBrickMeta.y));
  vIsRemoval=(!isSel&&kind>1.5)?1.0:0.0;
  vColor=isSel?uHighlightColor:baseCol;
  vAlpha=isSel?1.0:(uDimOthers>0.5?0.26:1.0);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(rot+pos,1.0);
}`;

const BRICKS_FRAG_SHADER = /* glsl */ `
precision mediump float;
uniform vec3 uBorderColor;
varying vec3 vColor;
varying vec3 vNormal;
varying vec2 vUv;
varying float vAlpha;
varying float vIsRemoval;
void main(){
  vec3 n=normalize(vNormal);
  float diff=dot(n,normalize(vec3(-0.35,0.88,0.48)))*0.5+0.5;
  float shade=diff>0.72?1.16:(diff>0.42?0.94:0.72);
  float inner=step(0.09,vUv.x)*step(vUv.x,0.91)*step(0.12,vUv.y)*step(vUv.y,0.88);
  float hiRim=(step(0.09,vUv.x)*step(vUv.x,0.22)+step(0.76,vUv.y)*step(vUv.y,0.88))*inner;
  vec3 base=vColor;
  if(vIsRemoval>0.5){
    float stripe=step(0.55,fract((vUv.x+vUv.y)*2.4));
    base=mix(base,vec3(0.98,0.75,0.14),stripe*0.62);
  }
  vec3 face=base*shade+vec3(0.08)*clamp(hiRim,0.0,1.0);
  gl_FragColor=vec4(mix(uBorderColor,face,inner),vAlpha);
  #include <colorspace_fragment>
}`;

export function applyBrickThemeUniforms(u: GpuFeatureStacksHandle["uniforms"], isNight: boolean): void {
  u.uNewColorA.value.setHex(isNight ? 0x16a34a : 0x15803d);
  u.uNewColorB.value.setHex(isNight ? 0x4ade80 : 0x22c55e);
  u.uEnhColorA.value.setHex(isNight ? 0x0284c7 : 0x0369a1);
  u.uEnhColorB.value.setHex(isNight ? 0x38bdf8 : 0x0ea5e9);
  u.uRemColorA.value.setHex(isNight ? 0xdc2626 : 0xb91c1c);
  u.uRemColorB.value.setHex(isNight ? 0xf87171 : 0xdc2626);
  u.uBorderColor.value.setHex(isNight ? 0x0b0f1a : 0x16241b);
}

export function createGpuFeatureStacksMesh(layout: TransitWorldLayout, isNight: boolean): GpuFeatureStacksHandle {
  const n = layout.bricks.length;
  const count = Math.max(1, n);
  const aTargetPosYaw = new Float32Array(count * 4);
  const aFlightSpec = new Float32Array(count * 4);
  const aBrickMeta = new Float32Array(count * 3);

  for (let i = 0; i < n; i++) {
    const b = layout.bricks[i];
    const i4 = i * 4;
    aTargetPosYaw[i4] = b.targetX;
    aTargetPosYaw[i4 + 1] = b.targetY;
    aTargetPosYaw[i4 + 2] = b.targetZ;
    aTargetPosYaw[i4 + 3] = b.yawRad;
    aFlightSpec[i4] = b.launchDay;
    aFlightSpec[i4 + 1] = b.landDay;
    aFlightSpec[i4 + 2] = b.fromX;
    aFlightSpec[i4 + 3] = b.fromZ;
    const i3 = i * 3;
    aBrickMeta[i3] = b.featureIndex;
    aBrickMeta[i3 + 1] = b.tintMix;
    aBrickMeta[i3 + 2] = b.brickKind;
  }
  if (!n) aFlightSpec[0] = 1e9;

  const geom = makeInstancedGeometry(new THREE.BoxGeometry(1, 1, 1), count);
  geom.setAttribute("aTargetPosYaw", new THREE.InstancedBufferAttribute(aTargetPosYaw, 4));
  geom.setAttribute("aFlightSpec", new THREE.InstancedBufferAttribute(aFlightSpec, 4));
  geom.setAttribute("aBrickMeta", new THREE.InstancedBufferAttribute(aBrickMeta, 3));

  const uniforms: GpuFeatureStacksHandle["uniforms"] = {
    uPlayheadDay: { value: layout.startDay },
    uForceFull: { value: 0 },
    uNewColorA: { value: new THREE.Color() },
    uNewColorB: { value: new THREE.Color() },
    uEnhColorA: { value: new THREE.Color() },
    uEnhColorB: { value: new THREE.Color() },
    uRemColorA: { value: new THREE.Color() },
    uRemColorB: { value: new THREE.Color() },
    uHighlightColor: { value: new THREE.Color(0xfacc15) },
    uBorderColor: { value: new THREE.Color() },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };
  applyBrickThemeUniforms(uniforms, isNight);

  const mat = new THREE.ShaderMaterial({
    vertexShader: BRICKS_VERT_SHADER,
    fragmentShader: BRICKS_FRAG_SHADER,
    uniforms,
    transparent: false,
    depthTest: true,
    depthWrite: true,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return {
    mesh,
    material: mat,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 6. LEAN GLOBAL POPUPS (~753 SORTED, WINDOW-CLAMPED) + ON-DEMAND SPOTLIGHT POPUPS ==================== */

export interface GpuPopupsHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uPlayheadDay: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  setPlayheadDay: (day: number) => void;
  dispose: () => void;
}

const POPUPS_VERT_SHADER = /* glsl */ `
attribute vec3 aOrigin;
attribute vec3 aMeta;
uniform float uPlayheadDay;
uniform float uDimOthers;
uniform float uTrafficOpacity;
varying vec2 vUv;
varying float vAlpha;
void main(){
  float age=uPlayheadDay-aMeta.x;
  float dur=2.6;
  if(age<0.0||age>dur){vAlpha=0.0;vUv=vec2(0.0);gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  float t=age/dur;
  float popScale=smoothstep(0.0,0.16,t)*(1.0-smoothstep(0.74,1.0,t));
  float sz=1.9*popScale;
  float rise=1.0+t*4.0;
  float drift=sin(aMeta.z*6.28318+t*3.2)*0.45;
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 worldPos=aOrigin+vec3(drift,rise,0.0)+camRight*(position.x*sz)+camUp*(position.y*sz);
  vUv=vec2((aMeta.y+uv.x)*0.25,uv.y);
  vAlpha=(1.0-smoothstep(0.65,1.0,t))*(uDimOthers>0.5?0.12:1.0)*uTrafficOpacity;
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

interface PopupRec {
  x: number;
  y: number;
  z: number;
  day: number;
  col: number;
  seed: number;
}

function buildPopupMeshFromRecords(recs: PopupRec[], atlas: THREE.Texture, startDay: number): GpuPopupsHandle {
  recs.sort((a, b) => a.day - b.day);
  const n = recs.length;
  const count = Math.max(1, n);
  const origins = new Float32Array(count * 3);
  const metas = new Float32Array(count * 3);
  const sortedDays = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = recs[i];
    origins[i * 3] = r.x;
    origins[i * 3 + 1] = r.y;
    origins[i * 3 + 2] = r.z;
    metas[i * 3] = r.day;
    metas[i * 3 + 1] = r.col;
    metas[i * 3 + 2] = r.seed;
    sortedDays[i] = r.day;
  }
  if (!n) metas[0] = 1e9;

  const geom = makeInstancedGeometry(new THREE.PlaneGeometry(1, 1), 0);
  geom.setAttribute("aOrigin", new THREE.InstancedBufferAttribute(origins, 3));
  geom.setAttribute("aMeta", new THREE.InstancedBufferAttribute(metas, 3));

  const uniforms = {
    uAtlas: { value: atlas },
    uPlayheadDay: { value: startDay },
    uDimOthers: { value: 0 },
    uTrafficOpacity: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: POPUPS_VERT_SHADER,
    fragmentShader: SPRITE_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;

  const setPlayheadDay = (day: number) => {
    uniforms.uPlayheadDay.value = day;
    geom.instanceCount = n > 0 ? upperBound(sortedDays, day) : 0;
  };
  setPlayheadDay(startDay);

  return {
    mesh,
    uniforms,
    setPlayheadDay,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/** Packs ONLY global popups (LGTMs + rate-limited major bursts — ~753 vs 6,685, 89% reduction!). */
export function createGpuPopupsMesh(layout: TransitWorldLayout, atlas: THREE.Texture): GpuPopupsHandle {
  const recs: PopupRec[] = [];
  for (const p of layout.packed) {
    let lastGh = -999;
    let lastBlink = -999;
    for (const ev of p.feature.events) {
      if (ev.day < layout.startDay || ev.day > layout.endDay) continue;
      let keep = ev.type === "lgtm";
      if (
        !keep &&
        (ev.type === "github_issue" || ev.type === "github_comment") &&
        ev.count >= 4 &&
        ev.day - lastGh >= 28
      ) {
        keep = true;
        lastGh = ev.day;
      } else if (!keep && ev.type === "blink_dev" && ev.count >= 3 && ev.day - lastBlink >= 28) {
        keep = true;
        lastBlink = ev.day;
      }
      if (!keep) continue;
      const pos = evaluateTrainWorldPos(p, ev.day, layout.startDay, layout.endDay);
      if (!pos.visible || pos.docked) continue;
      recs.push({
        x: pos.x,
        y: Math.max(1.2, pos.y + 0.9),
        z: pos.z,
        day: ev.day,
        col: EVENT_ICON_COL[ev.type],
        seed: ((p.feature.id * 31 + Math.round(ev.day * 7)) % 997) / 997,
      });
    }
  }
  return buildPopupMeshFromRecords(recs, atlas, layout.startDay);
}

/** Tiny on-demand popup mesh showing ALL events for the currently spotlighted feature only! */
export function createGpuSpotlightPopupsMesh(
  packed: PackedFeatureLayout,
  layout: TransitWorldLayout,
  atlas: THREE.Texture,
  playheadDay: number,
): GpuPopupsHandle | null {
  const recs: PopupRec[] = [];
  for (const ev of packed.feature.events) {
    if (ev.day < layout.startDay || ev.day > layout.endDay) continue;
    const pos = evaluateTrainWorldPos(packed, ev.day, layout.startDay, layout.endDay);
    if (!pos.visible || pos.docked) continue;
    recs.push({
      x: pos.x,
      y: Math.max(1.2, pos.y + 0.9),
      z: pos.z,
      day: ev.day,
      col: EVENT_ICON_COL[ev.type],
      seed: ((packed.feature.id * 31 + Math.round(ev.day * 7)) % 997) / 997,
    });
  }
  if (!recs.length) return null;
  const h = buildPopupMeshFromRecords(recs, atlas, playheadDay);
  h.mesh.renderOrder = 14;
  return h;
}

/* ==================== 7. WIND-SWAYING OVERWORLD PROPS + ZERO-DISCARD SHADOWS ==================== */

export interface GpuOverworldPropsHandle {
  group: THREE.Group;
  uniforms: { uAtlas: { value: THREE.Texture }; uTime: { value: number } };
  dispose: () => void;
}

const PROPS_VERT_SHADER = /* glsl */ `
attribute vec4 aPropSpec;
uniform float uTime;
varying vec2 vCellUv;
varying float vKind;
varying float vPhase;
void main(){
  float sz=aPropSpec.w;
  float kind=aPropSpec.z;
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float sway=0.0;
  // Trees/cacti sway gently; cottages and castles stay completely rigid stone!
  if(kind<3.5&&uv.y>0.42){
    sway=sin(floor(uTime*3.0)/3.0*1.9+aPropSpec.x*0.13+aPropSpec.y*0.09)*0.12*(uv.y-0.42)*sz;
  }
  vec3 worldPos=vec3(aPropSpec.x,0.06,aPropSpec.y)+camRight*(position.x*sz+sway)+camUp*((position.y+0.45)*sz);
  vCellUv=uv;
  vKind=kind;
  vPhase=aPropSpec.x*0.37+aPropSpec.y*0.19;
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

const PROPS_FRAG_SHADER = /* glsl */ `
precision mediump float;
uniform sampler2D uAtlas;
uniform highp float uTime;
varying vec2 vCellUv;
varying float vKind;
varying float vPhase;
void main(){
  vec2 cellUv=vCellUv;
  // Castle turrets stay 100% rigid; ONLY the pennant banner right of the flagpole ripples in 16-bit steps!
  if(vKind>4.5&&cellUv.y>0.785&&cellUv.x>0.48){
    float stepT=floor(uTime*6.0);
    float dist=cellUv.x-0.48;
    float flutter=sin(stepT*1.35-dist*28.0+vPhase);
    float pxOff=floor(flutter*1.35+0.5)/24.0;
    cellUv.y=clamp(cellUv.y+pxOff,0.785,0.99);
  }
  vec2 atlasUv=vec2((vKind+cellUv.x)/6.0,cellUv.y);
  vec4 tex=texture2D(uAtlas,atlasUv);
  if(tex.a<0.45)discard;
  gl_FragColor=vec4(tex.rgb,1.0);
  #include <colorspace_fragment>
}`;

const PROPS_SHADOW_VERT = /* glsl */ `
attribute vec4 aPropSpec;
varying float vAlpha;
void main(){
  vec3 worldPos=vec3(aPropSpec.x+position.x*aPropSpec.w*0.66,0.07,aPropSpec.y+0.32+position.z*aPropSpec.w*0.36);
  vAlpha=0.25;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

export function createGpuOverworldPropsMesh(
  props: readonly OverworldPropSpec[],
  atlas: THREE.Texture,
): GpuOverworldPropsHandle {
  const count = Math.max(1, props.length);
  const specData = new Float32Array(count * 4);
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    specData[i * 4] = p.x;
    specData[i * 4 + 1] = p.z;
    specData[i * 4 + 2] = p.kind;
    specData[i * 4 + 3] = p.scale;
  }
  const propAttr = new THREE.InstancedBufferAttribute(specData, 4);

  const geom = makeInstancedGeometry(new THREE.PlaneGeometry(1, 1), count);
  geom.setAttribute("aPropSpec", propAttr);
  const uniforms = { uAtlas: { value: atlas }, uTime: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: PROPS_VERT_SHADER,
    fragmentShader: PROPS_FRAG_SHADER,
    uniforms,
    transparent: false,
    depthTest: true,
    depthWrite: true,
  });
  const propMesh = new THREE.Mesh(geom, mat);
  propMesh.frustumCulled = false;
  propMesh.renderOrder = 3;

  const shBase = new THREE.CircleGeometry(0.5, 8);
  shBase.rotateX(-Math.PI * 0.5);
  const shGeom = makeInstancedGeometry(shBase, count);
  shGeom.setAttribute("aPropSpec", propAttr);
  const shMat = new THREE.ShaderMaterial({
    vertexShader: PROPS_SHADOW_VERT,
    fragmentShader: FLAT_SHADOW_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const shMesh = new THREE.Mesh(shGeom, shMat);
  shMesh.frustumCulled = false;
  shMesh.renderOrder = 1;

  const group = new THREE.Group();
  group.add(shMesh, propMesh);
  return {
    group,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
      shGeom.dispose();
      shMat.dispose();
    },
  };
}

/* ==================== 8. AMBIENT WEATHER MOTES (ZERO DISCARD, ADAPTIVE COUNT) ==================== */

export interface GpuWeatherHandle {
  mesh: THREE.Mesh;
  uniforms: { uTime: { value: number }; uIsNight: { value: number } };
  dispose: () => void;
}

const WEATHER_VERT_SHADER = /* glsl */ `
attribute vec4 aMoteSpec;
uniform float uTime;
uniform float uIsNight;
varying vec3 vColor;
varying float vAlpha;
void main(){
  float seed=aMoteSpec.z;
  float biome=aMoteSpec.w;
  float speed=biome<0.5?0.14:(biome<1.5?0.18:(biome<2.5?0.1:0.2));
  float cycle=fract(seed+uTime*speed);
  float y=biome>1.5&&biome<2.5?(1.5+cycle*11.0):(14.0-cycle*13.5);
  float dx=sin(uTime*1.1+seed*31.4)*3.4+(biome>0.5?cycle*6.0:-cycle*2.4);
  float dz=cos(uTime*0.8+seed*19.2)*2.2;
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float sz=biome>2.5?0.58:(biome<0.5?0.44:0.48);
  vec3 worldPos=vec3(aMoteSpec.x+dx,y,aMoteSpec.y+dz)+camRight*(position.x*sz)+camUp*(position.y*sz);
  if(biome<0.5)vColor=uIsNight>0.5?vec3(0.78,0.88,1.0):vec3(0.96,0.99,1.0);
  else if(biome<1.5)vColor=uIsNight>0.5?vec3(0.86,0.58,0.78):vec3(0.99,0.72,0.85);
  else if(biome<2.5)vColor=uIsNight>0.5?vec3(0.92,0.72,0.42):vec3(0.99,0.88,0.55);
  else vColor=mod(floor(seed*10.0),2.0)<0.5?vec3(0.94,0.56,0.16):vec3(0.82,0.26,0.18);
  vAlpha=sin(cycle*3.14159265)*(uIsNight>0.5?0.65:0.78);
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

const FLAT_COLOR_FRAG = /* glsl */ `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
void main(){
  gl_FragColor=vec4(vColor,vAlpha);
  #include <colorspace_fragment>
}`;

export function createGpuWeatherMesh(isNight: boolean, isMobile: boolean): GpuWeatherHandle {
  const count = isMobile ? 64 : 128;
  const spec = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const wx = -132 + (((i * 73 + 17) % count) / count) * 264;
    const wz = -50 + (((i * 41 + 29) % count) / count) * 106;
    let biome = 3;
    if (wx < -62 || wx > 94) biome = 0;
    else if (wx < 8) biome = 1;
    else if (wx < 52) biome = 2;
    spec[i * 4] = wx;
    spec[i * 4 + 1] = wz;
    spec[i * 4 + 2] = ((i * 97 + 13) % 997) / 997;
    spec[i * 4 + 3] = biome;
  }
  const geom = makeInstancedGeometry(new THREE.PlaneGeometry(1, 1), count);
  geom.setAttribute("aMoteSpec", new THREE.InstancedBufferAttribute(spec, 4));
  const uniforms = { uTime: { value: 0 }, uIsNight: { value: isNight ? 1 : 0 } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: WEATHER_VERT_SHADER,
    fragmentShader: FLAT_COLOR_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 9. RELEASE SHOCKWAVE RINGS (RING GEOMETRY, FRONTSIDE, ZERO DISCARD) ==================== */

export interface GpuShockwavesHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uNormalColor: { value: THREE.Color };
    uExpressColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const SHOCKWAVE_VERT = /* glsl */ `
attribute vec4 aPadSpec;
uniform float uPlayheadDay;
uniform vec3 uNormalColor;
uniform vec3 uExpressColor;
varying vec3 vColor;
varying float vAlpha;
void main(){
  float age=uPlayheadDay-aPadSpec.z;
  float dur=7.0;
  if(age<0.0||age>dur){vAlpha=0.0;vColor=vec3(0.0);gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  float t=age/dur;
  float radius=3.2+(1.0-(1.0-t)*(1.0-t))*(aPadSpec.w>0.5?11.5:7.8);
  vec3 worldPos=vec3(aPadSpec.x+position.x*radius,0.13,aPadSpec.y+position.z*radius);
  vColor=aPadSpec.w>0.5?uExpressColor:uNormalColor;
  vAlpha=(1.0-smoothstep(0.25,1.0,t))*0.85;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

export function createGpuShockwavesMesh(layout: TransitWorldLayout, isNight: boolean): GpuShockwavesHandle {
  const n = layout.stations.length;
  const count = Math.max(1, n);
  const spec = new Float32Array(count * 4);
  for (let i = 0; i < n; i++) {
    const st = layout.stations[i];
    spec[i * 4] = st.x;
    spec[i * 4 + 1] = st.z;
    spec[i * 4 + 2] = st.milestone.stableDay;
    spec[i * 4 + 3] = isExpressStartStation(layout.stations, i) ? 1 : 0;
  }
  if (!n) spec[2] = 1e9;

  const base = new THREE.RingGeometry(0.36, 0.49, 16);
  base.rotateX(-Math.PI * 0.5);
  const geom = makeInstancedGeometry(base, count);
  geom.setAttribute("aPadSpec", new THREE.InstancedBufferAttribute(spec, 4));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uNormalColor: { value: new THREE.Color(isNight ? 0x4ade80 : 0x22c55e) },
    uExpressColor: { value: new THREE.Color(isNight ? 0xf87171 : 0xdc2626) },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SHOCKWAVE_VERT,
    fragmentShader: FLAT_COLOR_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 10. SINGLE-FEATURE SPOTLIGHT RIBBON ==================== */

export interface GpuSpotlightRibbonHandle {
  mesh: THREE.Mesh;
  uniforms: { uPlayheadDay: { value: number }; uTime: { value: number }; uBorderColor: { value: THREE.Color } };
  dispose: () => void;
}

const SPOTLIGHT_RIBBON_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aRibbonMeta;
varying vec3 vColor;
varying float vAcross;
varying float vDist;
varying float vDay;
void main(){
  vColor=aColor;vAcross=aRibbonMeta.x;vDist=aRibbonMeta.y;vDay=aRibbonMeta.z;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
}`;

const SPOTLIGHT_RIBBON_FRAG = /* glsl */ `
precision mediump float;
uniform float uPlayheadDay;
uniform float uTime;
uniform vec3 uBorderColor;
varying vec3 vColor;
varying float vAcross;
varying float vDist;
varying float vDay;
void main(){
  float edge=abs(vAcross);
  if(vDay>uPlayheadDay+0.5){
    if(edge>0.55)discard;
    gl_FragColor=vec4(edge>0.38?uBorderColor:vColor,0.42);
    #include <colorspace_fragment>
    return;
  }
  if(edge>0.68){
    gl_FragColor=vec4(uBorderColor,0.98);
    #include <colorspace_fragment>
    return;
  }
  float pulse=mod(floor(vDist*1.1-uTime*3.8),4.0);
  vec3 col=(edge<0.3&&pulse<1.1)?mix(vColor,vec3(1.0,0.97,0.78),0.85):vColor;
  gl_FragColor=vec4(col,0.99);
  #include <colorspace_fragment>
}`;

export function createGpuSpotlightRibbon(
  points: readonly SpotlightPathPoint[],
  isNight: boolean,
  playheadDay: number,
): GpuSpotlightRibbonHandle | null {
  if (points.length < 2) return null;
  const halfW = 0.62;
  const n = points.length;
  const positions = new Float32Array(n * 6);
  const colors = new Float32Array(n * 6);
  const metas = new Float32Array(n * 6);
  const indices: number[] = [];
  const tmpCol = new THREE.Color();

  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)];
    const cur = points[i];
    const next = points[Math.min(n - 1, i + 1)];
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const px = -dz * halfW;
    const pz = dx * halfW;
    tmpCol.setHex(isNight ? STAGE_LINES[cur.stage].hexNight : STAGE_LINES[cur.stage].hexDay);

    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? -1 : 1;
      const vIdx = (i * 2 + side) * 3;
      positions[vIdx] = cur.x + px * sign;
      positions[vIdx + 1] = cur.y;
      positions[vIdx + 2] = cur.z + pz * sign;
      colors[vIdx] = tmpCol.r;
      colors[vIdx + 1] = tmpCol.g;
      colors[vIdx + 2] = tmpCol.b;
      metas[vIdx] = sign;
      metas[vIdx + 1] = cur.dist;
      metas[vIdx + 2] = cur.day;
    }
    if (i < n - 1) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
  geom.setAttribute("aRibbonMeta", new THREE.BufferAttribute(metas, 3));
  geom.setIndex(indices);

  const uniforms = {
    uPlayheadDay: { value: playheadDay },
    uTime: { value: 0 },
    uBorderColor: { value: new THREE.Color(isNight ? 0x0b0f1a : 0x161d2e) },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SPOTLIGHT_RIBBON_VERT,
    fragmentShader: SPOTLIGHT_RIBBON_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 7;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 11. OFFICIAL CHROMIUM DINO BILLBOARD + ZERO-DISCARD SHADOW ==================== */

export interface GpuDinoBillboardHandle {
  group: THREE.Group;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uDinoX: { value: number };
    uDinoY: { value: number };
    uDinoZ: { value: number };
    uFrame: { value: number };
    uNightMode: { value: number };
    uSquashX: { value: number };
    uSquashY: { value: number };
  };
  setRenderOrder: (order: number) => void;
  dispose: () => void;
}

const DINO_VERT = /* glsl */ `
uniform float uDinoX;
uniform float uDinoY;
uniform float uDinoZ;
uniform float uFrame;
uniform float uSquashX;
uniform float uSquashY;
varying vec2 vUv;
void main(){
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 worldPos=vec3(uDinoX,uDinoY+0.08,uDinoZ)+camRight*(position.x*6.25*uSquashX)+camUp*((position.y+0.5)*5.0*uSquashY);
  vUv=vec2((uFrame+0.002+uv.x*0.996)/6.0,uv.y);
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

const DINO_FRAG = /* glsl */ `
precision mediump float;
uniform sampler2D uAtlas;
uniform float uNightMode;
varying vec2 vUv;
void main(){
  vec4 tex=texture2D(uAtlas,vUv);
  if(tex.a<0.85)discard;
  vec3 rgb=tex.rgb;
  if(uNightMode>0.5){
    // Crisp nearest-filtered remap: dark dino body -> warm parchment, white outline -> dark ink (zero edge flicker)
    rgb=tex.r<0.65?vec3(0.92,0.89,0.80):vec3(0.06,0.08,0.14);
  }
  gl_FragColor=vec4(rgb,1.0);
  #include <colorspace_fragment>
}`;

const DINO_SHADOW_VERT = /* glsl */ `
uniform float uDinoX;
uniform float uDinoY;
uniform float uDinoZ;
varying float vAlpha;
void main(){
  float s=clamp(1.0-uDinoY*0.055,0.35,1.0);
  vec3 worldPos=vec3(uDinoX+position.x*3.6*s,0.11,uDinoZ+position.z*1.8*s);
  vAlpha=0.36*s;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

export function createGpuDinoBillboardMesh(atlas: THREE.Texture): GpuDinoBillboardHandle {
  const uniforms = {
    uAtlas: { value: atlas },
    uDinoX: { value: -HALF_SPAN_X },
    uDinoY: { value: 0 },
    uDinoZ: { value: 28 },
    uFrame: { value: 0 },
    uNightMode: { value: 0 },
    uSquashX: { value: 1 },
    uSquashY: { value: 1 },
  };
  const geom = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.ShaderMaterial({
    vertexShader: DINO_VERT,
    fragmentShader: DINO_FRAG,
    uniforms,
    transparent: false,
    depthTest: true,
    depthWrite: true,
  });
  const dinoMesh = new THREE.Mesh(geom, mat);
  dinoMesh.frustumCulled = false;
  dinoMesh.renderOrder = 10;

  const shBase = new THREE.CircleGeometry(0.5, 8);
  shBase.rotateX(-Math.PI * 0.5);
  const shadowMat = new THREE.ShaderMaterial({
    vertexShader: DINO_SHADOW_VERT,
    fragmentShader: FLAT_SHADOW_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  const shadowMesh = new THREE.Mesh(shBase, shadowMat);
  shadowMesh.frustumCulled = false;
  shadowMesh.renderOrder = 2;

  const group = new THREE.Group();
  group.add(shadowMesh, dinoMesh);
  return {
    group,
    uniforms,
    setRenderOrder(order: number) {
      dinoMesh.renderOrder = order;
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      shBase.dispose();
      shadowMat.dispose();
    },
  };
}

/* ==================== 12. BATCHED 1-DRAW-CALL BILLBOARD PLATE ATLAS ==================== */

export interface BatchedPlateItem {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface GpuBatchedPlatesHandle {
  mesh: THREE.Mesh;
  posScaleAttr: THREE.InstancedBufferAttribute;
  posScaleArr: Float32Array;
  uvAttr: THREE.InstancedBufferAttribute;
  uvArr: Float32Array;
  texture: THREE.CanvasTexture;
  dispose: () => void;
}

const PLATE_ATLAS_VERT = /* glsl */ `
attribute vec4 aPosW;
attribute vec4 aUvRect;
attribute float aHeight;
varying vec2 vUv;
varying float vAlpha;
void main(){
  if(aPosW.w<=0.001){vAlpha=0.0;vUv=vec2(0.0);gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  vec3 camRight=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 camUp=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 worldPos=aPosW.xyz+camRight*(position.x*aPosW.w)+camUp*(position.y*aHeight);
  vUv=vec2(mix(aUvRect.x,aUvRect.z,uv.x),mix(aUvRect.y,aUvRect.w,uv.y));
  vAlpha=1.0;
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPos,1.0);
}`;

const PLATE_ATLAS_FRAG = /* glsl */ `
precision mediump float;
uniform sampler2D uAtlas;
varying vec2 vUv;
varying float vAlpha;
void main(){
  if(vAlpha<=0.01)discard;
  vec4 tex=texture2D(uAtlas,vUv);
  if(tex.a<0.1)discard;
  gl_FragColor=tex;
  #include <colorspace_fragment>
}`;

export function createGpuBatchedPlatesMesh(
  items: readonly BatchedPlateItem[],
  texture: THREE.CanvasTexture,
  renderOrder: number,
): GpuBatchedPlatesHandle {
  const count = Math.max(1, items.length);
  const posScaleArr = new Float32Array(count * 4);
  const heightArr = new Float32Array(count);
  const uvArr = new Float32Array(count * 4);

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    posScaleArr[i * 4] = it.x;
    posScaleArr[i * 4 + 1] = it.y;
    posScaleArr[i * 4 + 2] = it.z;
    posScaleArr[i * 4 + 3] = it.w;
    heightArr[i] = it.h;
    uvArr[i * 4] = it.u0;
    uvArr[i * 4 + 1] = it.v0;
    uvArr[i * 4 + 2] = it.u1;
    uvArr[i * 4 + 3] = it.v1;
  }

  const posScaleAttr = new THREE.InstancedBufferAttribute(posScaleArr, 4);
  const heightAttr = new THREE.InstancedBufferAttribute(heightArr, 1);
  const uvAttr = new THREE.InstancedBufferAttribute(uvArr, 4);

  const geom = makeInstancedGeometry(new THREE.PlaneGeometry(1, 1), count);
  geom.setAttribute("aPosW", posScaleAttr);
  geom.setAttribute("aHeight", heightAttr);
  geom.setAttribute("aUvRect", uvAttr);

  const mat = new THREE.ShaderMaterial({
    vertexShader: PLATE_ATLAS_VERT,
    fragmentShader: PLATE_ATLAS_FRAG,
    uniforms: { uAtlas: { value: texture } },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  return {
    mesh,
    posScaleAttr,
    posScaleArr,
    uvAttr,
    uvArr,
    texture,
    dispose() {
      geom.dispose();
      mat.dispose();
      texture.dispose();
    },
  };
}
