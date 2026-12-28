/**
 * GPU-offloaded 16-bit SNES / Mega Drive InstancedMesh shaders for Chromium Timeline:
 *  1. Animated Mode 7 overworld floor material (GPU ocean shimmer, river flow, waterfall cascade + horizon fog)
 *  2. Crisp 32-day rolling slipstream trails for active features (1 draw call, zero WIP spaghetti)
 *  3. Curve-banking 24x24 pixel-art Micro Machines billboard vehicles with honest chronological motion (1 draw call)
 *  4. Ground shadows with DoubleSide fix along the winding 2D curve (1 draw call)
 *  5. Feature-type colored 16-bit stacked bricks (emerald New API / cobalt Enhancement / crimson striped Removal — 1 draw call)
 *  6. Clean LGTM-first activity popups (brief global checkmarks; full LGTM/blink-dev/GitHub when spotlighted — 1 draw call)
 *  7. Wind-swaying 16-bit seasonal overworld props + DoubleSide shadows (1 draw call)
 *  8. Seasonal biome weather motes (snow, sakura petals, sunlit dust, autumn leaves — 1 draw call)
 *  9. Release-day pixel shockwave rings pulsing on each Milestone stone pad (1 draw call)
 * 10. Bold continuous 16-bit pixel-outlined single-feature spotlight ribbon
 * 11. Exact official Chromium T-Rex billboard with takeoff/landing squash & DoubleSide shadow
 */

import * as THREE from "three";
import { STAGE_LINES, STAGE_ORDER } from "./_data";
import type { OverworldPropSpec } from "./_overworld-map";
import {
  BRICK_D,
  BRICK_H,
  BRICK_W,
  CURVE_AMP1,
  CURVE_AMP2,
  CURVE_FREQ1,
  CURVE_FREQ2,
  CURVE_PHASE1,
  CURVE_PHASE2,
  CURVE_Z_BIAS,
  HALF_SPAN_X,
  LANE_SPREAD_Z,
  PARK_DRIVE_DAYS,
  PIT_MERGE_DAYS,
  PIT_WAIT_DAYS,
  STAGE_Z_ARRAY,
  SWITCH_DAYS,
  evaluateTrainWorldPos,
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

const SHARED_CURVE_AND_EVAL_GLSL = /* glsl */ `
  const float HALF_SPAN = ${HALF_SPAN_X.toFixed(1)};
  const float SWITCH_D = ${SWITCH_DAYS.toFixed(2)};
  const float LANE_Z = ${LANE_SPREAD_Z.toFixed(2)};
  const float PIT_WAIT = ${PIT_WAIT_DAYS.toFixed(2)};
  const float PIT_MERGE = ${PIT_MERGE_DAYS.toFixed(2)};
  const float PARK_DRIVE = ${PARK_DRIVE_DAYS.toFixed(2)};
  const float PI = 3.14159265;

  float dayToU(float d) {
    float span = max(1.0, uEndDay - uStartDay);
    return -1.0 + ((d - uStartDay) / span) * 2.0;
  }

  struct CourseFrame {
    vec2 center;
    vec2 tangent;
    vec2 normal;
  };

  CourseFrame evalCourseFrame(float u) {
    float a1 = u * PI * ${CURVE_FREQ1.toFixed(4)} + ${CURVE_PHASE1.toFixed(4)};
    float a2 = u * PI * ${CURVE_FREQ2.toFixed(4)} + ${CURVE_PHASE2.toFixed(4)};
    float cx = u * HALF_SPAN;
    float cz = sin(a1) * ${CURVE_AMP1.toFixed(3)} + cos(a2) * ${CURVE_AMP2.toFixed(3)} + (${CURVE_Z_BIAS.toFixed(3)});

    float dx = HALF_SPAN;
    float dz = cos(a1) * ${(CURVE_AMP1 * Math.PI * CURVE_FREQ1).toFixed(5)}
             - sin(a2) * ${(CURVE_AMP2 * Math.PI * CURVE_FREQ2).toFixed(5)};
    vec2 t = normalize(vec2(dx, dz));
    vec2 n = vec2(-t.y, t.x);

    CourseFrame fr;
    fr.center = vec2(cx, cz);
    fr.tangent = t;
    fr.normal = n;
    return fr;
  }

  float stageToOff(int idx) {
    if (idx == 0) return ${STAGE_Z_ARRAY[0].toFixed(2)};
    if (idx == 1) return ${STAGE_Z_ARRAY[1].toFixed(2)};
    if (idx == 2) return ${STAGE_Z_ARRAY[2].toFixed(2)};
    if (idx == 3) return ${STAGE_Z_ARRAY[3].toFixed(2)};
    if (idx == 4) return ${STAGE_Z_ARRAY[4].toFixed(2)};
    return ${STAGE_Z_ARRAY[5].toFixed(2)};
  }

  struct FeatureEval {
    bool visible;
    bool dormant;
    bool staging;
    bool parked;
    vec3 pos;
    vec2 tangentXZ;
    int stageIdx;
    float airborneFrac;
    float tiltRad;
    float squashX;
    float squashY;
  };

  FeatureEval evalFeature(float evalDay) {
    FeatureEval res;
    res.visible = false;
    res.dormant = false;
    res.staging = false;
    res.parked = false;
    res.pos = vec3(0.0);
    res.tangentXZ = vec2(1.0, 0.0);
    res.stageIdx = 0;
    res.airborneFrac = 0.0;
    res.tiltRad = 0.0;
    res.squashX = 1.0;
    res.squashY = 1.0;

    float t0 = aTime0123.x;
    float laneJitter = aTime45ShipLane.w;
    if (evalDay < t0) {
      // Stage neatly on the northern paddock shoulder before joining the circuit!
      if (t0 > uStartDay + 1.0 && t0 <= uEndDay && evalDay >= t0 - PIT_WAIT) {
        int entryStage = int(aStage0123.x + 0.5);
        CourseFrame fr = evalCourseFrame(dayToU(min(uEndDay, t0)));
        float pitOff = stageToOff(0) - 4.0 - abs(laneJitter) * 1.9;
        float entryOff = stageToOff(entryStage) + laneJitter * LANE_Z;
        float mergeFrac = smoothstep(t0 - PIT_MERGE, t0, evalDay);
        float laneOff = mix(pitOff, entryOff, mergeFrac);
        vec2 xz = fr.center + fr.normal * laneOff;
        float wy = 0.36 + sin(mergeFrac * PI) * 0.7;
        res.visible = true;
        res.staging = true;
        res.pos = vec3(xz.x, wy, xz.y);
        res.tangentXZ = fr.tangent;
        res.stageIdx = entryStage;
        res.tiltRad = -0.14 * (1.0 - mergeFrac);
      }
      return res;
    }

    int activeIdx = 0;
    float enteredDay = t0;
    float nextRaw = aTime0123.y;
    int curStage = int(aStage0123.x + 0.5);
    int prevStage = curStage;

    if (evalDay >= aTime0123.y) { activeIdx = 1; prevStage = curStage; curStage = int(aStage0123.y + 0.5); enteredDay = aTime0123.y; nextRaw = aTime0123.z; }
    if (evalDay >= aTime0123.z) { activeIdx = 2; prevStage = curStage; curStage = int(aStage0123.z + 0.5); enteredDay = aTime0123.z; nextRaw = aTime0123.w; }
    if (evalDay >= aTime0123.w) { activeIdx = 3; prevStage = curStage; curStage = int(aStage0123.w + 0.5); enteredDay = aTime0123.w; nextRaw = aTime45ShipLane.x; }
    if (evalDay >= aTime45ShipLane.x) { activeIdx = 4; prevStage = curStage; curStage = int(aStage45.x + 0.5); enteredDay = aTime45ShipLane.x; nextRaw = aTime45ShipLane.y; }
    if (evalDay >= aTime45ShipLane.y) { activeIdx = 5; prevStage = curStage; curStage = int(aStage45.y + 0.5); enteredDay = aTime45ShipLane.y; nextRaw = 1e9; }

    float shipHandoff = aTime45ShipLane.z;
    if (shipHandoff > -1e8 && evalDay >= shipHandoff) {
      // Pull cleanly off the Shipped lane into the winner's paddock beside the shipping Milestone!
      CourseFrame fr = evalCourseFrame(dayToU(max(uStartDay, shipHandoff)));
      vec2 stXZ = fr.center + fr.normal * stageToOff(5);
      float parkFrac = smoothstep(shipHandoff, shipHandoff + PARK_DRIVE, evalDay);
      vec2 xz = mix(stXZ, aParkPos.xy, parkFrac);
      float wy = 0.36 + sin(parkFrac * PI) * 0.65;
      res.visible = true;
      res.parked = true;
      res.pos = vec3(xz.x, wy, xz.y);
      res.tangentXZ = fr.tangent;
      res.stageIdx = 5;
      res.tiltRad = 0.14 * (1.0 - parkFrac);
      return res;
    }

    float microLag = aFeatMeta.y;
    float nextDay = nextRaw < 1e8 ? nextRaw : uEndDay;

    bool stageChanged = activeIdx > 0 && prevStage != curStage;
    float stageGap = max(1.8, nextDay - enteredDay);
    float switchDur = min(SWITCH_D, max(1.6, stageGap * 0.72));
    float switchAge = evalDay - enteredDay;
    float switchFrac = stageChanged ? smoothstep(0.0, switchDur, switchAge) : 1.0;

    bool isDormant = false;
    float clampedDay = min(uEndDay, evalDay);
    float xDay = max(uStartDay, max(enteredDay, clampedDay - microLag));

    CourseFrame fr = evalCourseFrame(dayToU(min(uEndDay, xDay)));
    float fromOff = stageToOff(prevStage) + laneJitter * LANE_Z;
    float toOff = stageToOff(curStage) + laneJitter * LANE_Z;
    float laneOff = mix(fromOff, toOff, switchFrac);
    float arcSway = stageChanged ? sin(switchFrac * PI) * laneJitter * 1.1 : 0.0;

    vec2 xz = fr.center + fr.normal * laneOff + fr.tangent * arcSway;
    float laneSpan = abs(toOff - fromOff);
    float arcH = stageChanged ? min(6.8, 2.6 + laneSpan * 0.16) : 0.0;
    float wy = 0.48 + sin(switchFrac * PI) * arcH;

    if (stageChanged && switchAge >= switchDur && switchAge < switchDur + 3.0) {
      float bFrac = (switchAge - switchDur) / 3.0;
      float b = sin(bFrac * PI) * (1.0 - bFrac);
      res.squashX = 1.0 + b * 0.2;
      res.squashY = 1.0 - b * 0.16;
    }

    res.visible = true;
    res.dormant = isDormant;
    res.pos = vec3(xz.x, wy, xz.y);
    res.tangentXZ = fr.tangent;
    res.stageIdx = switchFrac > 0.35 ? curStage : prevStage;
    res.airborneFrac = stageChanged ? sin(switchFrac * PI) : 0.0;
    res.tiltRad = stageChanged && switchFrac < 0.99 ? (0.5 - switchFrac) * 0.28 : 0.0;
    return res;
  }
`;

function attachFeatureAttributes(geom: THREE.BufferGeometry, layout: TransitWorldLayout): void {
  const count = Math.max(1, layout.packed.length);
  const aTime0123 = new Float32Array(count * 4);
  const aTime45ShipLane = new Float32Array(count * 4);
  const aStage0123 = new Float32Array(count * 4);
  const aStage45 = new Float32Array(count * 2);
  const aFeatMeta = new Float32Array(count * 3);
  const aParkPos = new Float32Array(count * 2);

  for (let i = 0; i < layout.packed.length; i++) {
    const p = layout.packed[i];
    const i4 = i * 4;
    aTime0123[i4] = p.times[0];
    aTime0123[i4 + 1] = p.times[1];
    aTime0123[i4 + 2] = p.times[2];
    aTime0123[i4 + 3] = p.times[3];

    aTime45ShipLane[i4] = p.times[4];
    aTime45ShipLane[i4 + 1] = p.times[5];
    aTime45ShipLane[i4 + 2] = p.shipHandoffDay;
    aTime45ShipLane[i4 + 3] = p.laneJitter;

    aStage0123[i4] = p.stageIds[0];
    aStage0123[i4 + 1] = p.stageIds[1];
    aStage0123[i4 + 2] = p.stageIds[2];
    aStage0123[i4 + 3] = p.stageIds[3];

    aStage45[i * 2] = p.stageIds[4];
    aStage45[i * 2 + 1] = p.stageIds[5];

    const i3 = i * 3;
    aFeatMeta[i3] = i;
    aFeatMeta[i3 + 1] = p.microLagDays;
    aFeatMeta[i3 + 2] = p.vehicleTypeIdx;

    aParkPos[i * 2] = p.parkX;
    aParkPos[i * 2 + 1] = p.parkZ;
  }

  geom.setAttribute("aTime0123", new THREE.InstancedBufferAttribute(aTime0123, 4));
  geom.setAttribute("aTime45ShipLane", new THREE.InstancedBufferAttribute(aTime45ShipLane, 4));
  geom.setAttribute("aStage0123", new THREE.InstancedBufferAttribute(aStage0123, 4));
  geom.setAttribute("aStage45", new THREE.InstancedBufferAttribute(aStage45, 2));
  geom.setAttribute("aFeatMeta", new THREE.InstancedBufferAttribute(aFeatMeta, 3));
  geom.setAttribute("aParkPos", new THREE.InstancedBufferAttribute(aParkPos, 2));
}

/* ==================== 1. ANIMATED MODE 7 WATER + HORIZON FOG FLOOR MATERIAL ==================== */

export interface Mode7FloorHandle {
  material: THREE.ShaderMaterial;
  uniforms: {
    uMap: { value: THREE.Texture };
    uTime: { value: number };
    uIsNight: { value: number };
    uFogColor: { value: THREE.Color };
    uFogNear: { value: number };
    uFogFar: { value: number };
  };
}

const MODE7_FLOOR_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vCamDist;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec4 mvPos = viewMatrix * wp;
    vCamDist = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const MODE7_FLOOR_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uTime;
  uniform float uIsNight;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vCamDist;

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    vec3 col = tex.rgb;
    float mask = tex.a;

    // Alpha masks encoded by _overworld-map.ts:
    // ~0.55 waterfall, ~0.71 river, ~0.86 ocean/lake, 1.0 land
    if (mask < 0.62) {
      // Pure vertical downward cascading 16-bit SNES waterfall streams!
      float colId = floor(vWorldPos.x * 1.8);
      float colPhase = fract(sin(colId * 12.9898) * 43758.5453);
      float rush = fract(vWorldPos.z * 0.68 - uTime * 3.1 + colPhase);
      float streak = step(0.54, rush);
      vec3 foamCol = uIsNight > 0.5 ? vec3(0.55, 0.82, 0.98) : vec3(0.97, 1.0, 1.0);
      col = mix(col, foamCol, streak * 0.52);
    } else if (mask < 0.78) {
      // Scrolling Great River downstream shimmer flecks
      float cellX = floor(vWorldPos.x * 1.4);
      float flow = fract(vWorldPos.z * 0.22 - uTime * 0.85 + fract(sin(cellX * 12.9898) * 43758.5453));
      float glint = step(0.84, flow) * step(0.4, fract(vWorldPos.x * 0.7));
      vec3 riverHi = uIsNight > 0.5 ? vec3(0.32, 0.62, 0.82) : vec3(0.85, 0.96, 1.0);
      col = mix(col, riverHi, glint * 0.36);
    } else if (mask < 0.92) {
      // Gentle stepped 16-bit SNES ocean & lake wave crests (2.2 fps classic tile cadence)
      float stepT = floor(uTime * 2.2);
      vec2 grid = floor(vWorldPos.xz * vec2(0.18, 0.32) + vec2(stepT * 0.35, 0.0));
      float h = fract(sin(dot(grid, vec2(127.1, 311.7))) * 43758.5453);
      float localX = fract(vWorldPos.x * 0.18 + stepT * 0.35);
      float localZ = fract(vWorldPos.z * 0.32);
      float crest = step(0.86, h) * step(0.2, localX) * step(localX, 0.78) * step(localZ, 0.28);
      vec3 waveHi = uIsNight > 0.5 ? vec3(0.28, 0.52, 0.78) : vec3(0.74, 0.92, 1.0);
      col = mix(col, waveHi, crest * 0.32);
    }

    float fogAmt = smoothstep(uFogNear, uFogFar, vCamDist) * 0.82;
    col = mix(col, uFogColor, fogAmt);

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createMode7WaterMaterial(tex: THREE.Texture, isNight: boolean, fogColorHex: number): Mode7FloorHandle {
  const uniforms = {
    uMap: { value: tex },
    uTime: { value: 0 },
    uIsNight: { value: isNight ? 1 : 0 },
    uFogColor: { value: new THREE.Color(fogColorHex) },
    uFogNear: { value: 820 },
    uFogFar: { value: 1480 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: MODE7_FLOOR_VERT,
    fragmentShader: MODE7_FLOOR_FRAG,
    uniforms,
    transparent: false,
    depthWrite: true,
  });

  return { material, uniforms };
}

/* ==================== 2. ROLLING 32-DAY 16-BIT SLIPSTREAM ACTIVE TRAILS (1 DRAW CALL) ==================== */

export interface GpuActiveTrailsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uBorderColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const ACTIVE_TRAILS_VERT = /* glsl */ `
  attribute vec3 aP1;
  attribute vec3 aP2;
  attribute vec4 aSegTiming; // x=day1, y=day2, z=shipDay, w=isTransition
  attribute vec4 aSegMeta;   // x=stageIdx, y=featureIdx, z=dist1, w=dist2

  uniform float uPlayheadDay;
  uniform vec3 uStageColors[6];
  uniform float uSelectedIdx;
  uniform float uDimOthers;
  uniform float uTrafficOpacity;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vAcross;
  varying float vDist;
  varying float vIsTrans;

  vec3 stageColor(int idx) {
    if (idx == 0) return uStageColors[0];
    if (idx == 1) return uStageColors[1];
    if (idx == 2) return uStageColors[2];
    if (idx == 3) return uStageColors[3];
    if (idx == 4) return uStageColors[4];
    return uStageColors[5];
  }

  void main() {
    float day1 = aSegTiming.x;
    float day2 = aSegTiming.y;
    bool isSelected = abs(aSegMeta.y - uSelectedIdx) < 0.25;

    // Permanent past trails: once traveled, trails remain visible on the bright circuit!
    if (isSelected || uPlayheadDay < day1) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vAcross = 0.0;
      vDist = 0.0;
      vIsTrans = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float growFrac = clamp((uPlayheadDay - day1) / max(0.01, day2 - day1), 0.0, 1.0);
    vec3 p2 = mix(aP1, aP2, growFrac);
    vec3 diff = p2 - aP1;
    float len = length(diff.xz);
    if (len < 0.02) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vAcross = 0.0;
      vDist = 0.0;
      vIsTrans = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    bool isTrans = aSegTiming.w > 0.5;
    float width = isTrans ? 0.38 : 0.22;
    vec2 perp = vec2(-diff.z, diff.x) / len;

    float along = position.x + 0.5;
    vec3 center = mix(aP1, p2, along);
    vec3 worldPos = center + vec3(perp.x * position.y * width, 0.0, perp.y * position.y * width);

    int stIdx = int(aSegMeta.x + 0.5);
    vColor = stageColor(stIdx);
    float baseAlpha = isTrans ? 0.74 : 0.36;
    if (uDimOthers > 0.5) baseAlpha *= 0.14;
    vAlpha = baseAlpha * uTrafficOpacity;
    vAcross = position.y * 2.0;
    vDist = mix(aSegMeta.z, mix(aSegMeta.z, aSegMeta.w, growFrac), along);
    vIsTrans = isTrans ? 1.0 : 0.0;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const ACTIVE_TRAILS_FRAG = /* glsl */ `
  uniform vec3 uBorderColor;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vAcross;
  varying float vDist;
  varying float vIsTrans;

  void main() {
    if (vAlpha <= 0.015) discard;

    // Solid crisp pixel-outlined 16-bit trails (no dashes!)
    float edge = abs(vAcross);
    bool isBorder = edge > 0.68;
    vec3 rimCol = mix(vColor * 0.45, uBorderColor, 0.38);
    float boost = vIsTrans > 0.5 ? 1.12 : 1.0;
    vec3 col = isBorder ? rimCol : min(vec3(1.0), vColor * boost);
    float a = isBorder ? vAlpha * 0.8 : vAlpha;

    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
  }
`;

export function createGpuActiveTrailsMesh(layout: TransitWorldLayout, isNight: boolean): GpuActiveTrailsHandle {
  const n = layout.trailSegments.length;
  const count = Math.max(1, n);
  const geom = new THREE.PlaneGeometry(1, 1);

  const aP1 = new Float32Array(count * 3);
  const aP2 = new Float32Array(count * 3);
  const aSegTiming = new Float32Array(count * 4);
  const aSegMeta = new Float32Array(count * 4);

  for (let i = 0; i < n; i++) {
    const s = layout.trailSegments[i];
    const i3 = i * 3;
    aP1[i3] = s.x1;
    aP1[i3 + 1] = s.y1;
    aP1[i3 + 2] = s.z1;

    aP2[i3] = s.x2;
    aP2[i3 + 1] = s.y2;
    aP2[i3 + 2] = s.z2;

    const i4 = i * 4;
    aSegTiming[i4] = s.day1;
    aSegTiming[i4 + 1] = s.day2;
    aSegTiming[i4 + 2] = s.shipDay;
    aSegTiming[i4 + 3] = s.isTransition ? 1 : 0;

    aSegMeta[i4] = s.stageIdx;
    aSegMeta[i4 + 1] = s.featureIndex;
    aSegMeta[i4 + 2] = s.dist1;
    aSegMeta[i4 + 3] = s.dist2;
  }
  if (!n) aSegTiming[0] = 1e9;

  geom.setAttribute("aP1", new THREE.InstancedBufferAttribute(aP1, 3));
  geom.setAttribute("aP2", new THREE.InstancedBufferAttribute(aP2, 3));
  geom.setAttribute("aSegTiming", new THREE.InstancedBufferAttribute(aSegTiming, 4));
  geom.setAttribute("aSegMeta", new THREE.InstancedBufferAttribute(aSegMeta, 4));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uBorderColor: { value: new THREE.Color(isNight ? 0x0b0f1a : 0x1e293b) },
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
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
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

/* ==================== 3. 4-DIRECTION FEATURE-TYPE VEHICLES WITH STAGE-COLORED ACCENT (1 DRAW CALL) ==================== */

export interface GpuFeaturesHandle {
  mesh: THREE.InstancedMesh;
  material: THREE.ShaderMaterial;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uStageColors: { value: THREE.Color[] };
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uAnimFrame: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const FEATURES_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec2 aStage45;
  attribute vec3 aFeatMeta; // x=featIdx, y=microLagDays, z=vehicleTypeIdx (0..3)
  attribute vec2 aParkPos;

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform float uAnimFrame;
  uniform vec3 uStageColors[6];
  uniform float uSelectedIdx;
  uniform float uDimOthers;
  uniform float uTrafficOpacity;

  varying vec2 vUv;
  varying vec3 vStageCol;
  varying float vAlpha;

  ${SHARED_CURVE_AND_EVAL_GLSL}

  vec3 lookupStageColor(int idx) {
    if (idx == 0) return uStageColors[0];
    if (idx == 1) return uStageColors[1];
    if (idx == 2) return uStageColors[2];
    if (idx == 3) return uStageColors[3];
    if (idx == 4) return uStageColors[4];
    return uStageColors[5];
  }

  void main() {
    bool isSelected = abs(aFeatMeta.x - uSelectedIdx) < 0.25;
    // When a feature is selected, a dedicated 100%-opaque spotlight car mesh renders it on top of dimmed traffic!
    if (uDimOthers > 0.5 && isSelected) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vStageCol = vec3(1.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    FeatureEval fe = evalFeature(uPlayheadDay);
    if (!fe.visible) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vStageCol = vec3(1.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float spawnScale = fe.staging
      ? smoothstep(0.0, 2.5, uPlayheadDay - (aTime0123.x - PIT_WAIT)) * 0.80
      : (fe.parked ? 0.86 : smoothstep(0.0, 2.0, uPlayheadDay - aTime0123.x));

    float baseSz = 2.65 * spawnScale * (1.0 + fe.airborneFrac * 0.22);
    float sx = baseSz * fe.squashX;
    float sy = baseSz * fe.squashY;

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    // Super Mario Kart style 4-way directional sprite selection (Right / Left / Front / Back)!
    vec2 toCam = normalize(cameraPosition.xz - fe.pos.xz + vec2(0.0001));
    vec2 fwd = normalize(fe.tangentXZ);
    vec2 rightNormal = vec2(-fwd.y, fwd.x);
    float fwdDot = dot(toCam, fwd);
    float sideDot = dot(toCam, rightNormal);

    float dirRow = 0.0; // 0=Right, 1=Left, 2=Front, 3=Back (canvas top->bottom)
    bool isSideView = true;
    if (abs(fwdDot) > abs(sideDot) * 1.12) {
      dirRow = fwdDot > 0.0 ? 2.0 : 3.0;
      isSideView = false;
    } else {
      dirRow = sideDot >= 0.0 ? 0.0 : 1.0;
    }

    // Subtle 2-step engine bounce while driving (steady when parked or staging!)
    float bobY = (fe.staging || fe.parked) ? 0.0 : mod(uAnimFrame + floor(aFeatMeta.x), 2.0) * 0.07;

    // Natural SNES curve banking on side profiles only (front/back stay level on the road!)
    float totalTilt = 0.0;
    if (isSideView) {
      vec3 tan3 = vec3(fe.tangentXZ.x, 0.0, fe.tangentXZ.y);
      float curveTilt = clamp(atan(dot(tan3, camUp), max(0.25, dot(tan3, camRight))) * 0.48, -0.28, 0.28);
      totalTilt = curveTilt + fe.tiltRad;
    }

    float c = cos(totalTilt);
    float s = sin(totalTilt);
    vec2 local = vec2(position.x * sx, (position.y + 0.44) * sy);
    vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
    vec3 worldPos = fe.pos + vec3(0.0, bobY, 0.0) + camRight * rot.x + camUp * rot.y;

    // WebGL UV v=1 is canvas top (row 0 = Right), v=0 is canvas bottom (row 3 = Back)
    float typeCol = aFeatMeta.z;
    float vBase = (3.0 - dirRow) * 0.25;
    vUv = vec2((typeCol + uv.x) * 0.25, vBase + uv.y * 0.25);

    vStageCol = lookupStageColor(fe.stageIdx);
    float baseA = fe.staging ? 0.94 : (fe.parked ? 0.98 : 1.0);
    if (uDimOthers > 0.5) baseA = 0.16;
    vAlpha = baseA * uTrafficOpacity;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const VEHICLE_FRAG_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying vec3 vStageCol;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.015) discard;
    vec4 tex = texture2D(uAtlas, vUv);
    if (tex.a < 0.45) discard;

    vec3 rgb = tex.rgb;
    // Detect magenta sentinel pixels (M=#ff00ff stripe/beacon, P=#ff77ff glowing roof lamp highlight)
    // Note: texture2D converts sRGB -> linear automatically, so pure magenta has high R & B and low G!
    if (rgb.r > 0.72 && rgb.b > 0.72 && rgb.g < 0.45) {
      float hiMix = smoothstep(0.05, 0.28, rgb.g);
      rgb = mix(vStageCol, min(vec3(1.0), vStageCol * 1.45 + vec3(0.28)), hiMix);
    }

    gl_FragColor = vec4(rgb, tex.a * vAlpha);
    #include <colorspace_fragment>
  }
`;

const SPRITE_FRAG_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    if (vAlpha <= 0.015) discard;
    vec4 tex = texture2D(uAtlas, vUv);
    if (tex.a < 0.45) discard;
    vec3 rgb = mix(tex.rgb, vec3(1.0), vFlash);
    gl_FragColor = vec4(rgb, tex.a * vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createGpuFeatureSpritesMesh(
  layout: TransitWorldLayout,
  atlas: THREE.Texture,
  isNight: boolean,
): GpuFeaturesHandle {
  const count = Math.max(1, layout.packed.length);
  const geom = new THREE.PlaneGeometry(1, 1);
  attachFeatureAttributes(geom, layout);

  const uniforms = {
    uAtlas: { value: atlas },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uPlayheadDay: { value: layout.startDay },
    uStartDay: { value: layout.startDay },
    uEndDay: { value: layout.endDay },
    uAnimFrame: { value: 0 },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
    uTrafficOpacity: { value: 1 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: FEATURES_VERT_SHADER,
    fragmentShader: VEHICLE_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthTest: true,
    depthWrite: true,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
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

/** Dedicated 100%-opaque 4-direction spotlight car mesh so the selected feature NEVER turns transparent! */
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

const SPOTLIGHT_CAR_VERT_SHADER = /* glsl */ `
  uniform vec3 uPos;
  uniform vec2 uTangentXZ;
  uniform float uTypeIdx;
  uniform vec3 uStageCol;
  uniform float uScale;

  varying vec2 vUv;
  varying vec3 vStageCol;
  varying float vAlpha;

  void main() {
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

    vec2 toCam = normalize(cameraPosition.xz - uPos.xz + vec2(0.0001));
    vec2 fwd = normalize(uTangentXZ);
    vec2 rightNormal = vec2(-fwd.y, fwd.x);
    float fwdDot = dot(toCam, fwd);
    float sideDot = dot(toCam, rightNormal);

    float dirRow = 0.0;
    if (abs(fwdDot) > abs(sideDot) * 1.12) {
      dirRow = fwdDot > 0.0 ? 2.0 : 3.0;
    } else {
      dirRow = sideDot >= 0.0 ? 0.0 : 1.0;
    }

    vec3 worldPos = uPos + camRight * (position.x * uScale) + camUp * ((position.y + 0.44) * uScale);
    float vBase = (3.0 - dirRow) * 0.25;
    vUv = vec2((uTypeIdx + uv.x) * 0.25, vBase + uv.y * 0.25);
    vStageCol = uStageCol;
    vAlpha = 1.0;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuSpotlightCarMesh(atlas: THREE.Texture): GpuSpotlightCarHandle {
  const geom = new THREE.PlaneGeometry(1, 1);
  const uniforms = {
    uAtlas: { value: atlas },
    uPos: { value: new THREE.Vector3() },
    uTangentXZ: { value: new THREE.Vector2(1, 0) },
    uTypeIdx: { value: 0 },
    uStageCol: { value: new THREE.Color(0x22c55e) },
    uScale: { value: 3.4 },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: SPOTLIGHT_CAR_VERT_SHADER,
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

/* ==================== 4. WINDING OVERWORLD GROUND SHADOWS (DOUBLESIDE FIX, 1 DRAW CALL) ==================== */

export interface GpuShadowsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const SHADOWS_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec2 aStage45;
  attribute vec3 aFeatMeta;
  attribute vec2 aParkPos;

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;
  uniform float uTrafficOpacity;

  varying vec2 vUv;
  varying float vAlpha;

  ${SHARED_CURVE_AND_EVAL_GLSL}

  void main() {
    FeatureEval fe = evalFeature(uPlayheadDay);
    if (!fe.visible) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    bool isSelected = abs(aFeatMeta.x - uSelectedIdx) < 0.25;
    float parkedScale = (fe.staging || fe.parked) && !isSelected ? 0.72 : 1.0;
    float dormantScale = (fe.dormant && !isSelected) ? 0.68 : parkedScale;
    float heightFactor = clamp(1.0 - fe.pos.y * 0.055, 0.4, 1.0);
    float rx = 2.05 * dormantScale * heightFactor * (isSelected ? 1.25 : 1.0);
    float rz = 1.2 * dormantScale * heightFactor * (isSelected ? 1.25 : 1.0);

    vec3 worldPos = vec3(fe.pos.x + position.x * rx, 0.09, fe.pos.z + position.y * rz);
    vUv = uv;
    float baseA = (fe.dormant && !isSelected) ? 0.16 : 0.34;
    if (uDimOthers > 0.5 && !isSelected) baseA = 0.06;
    vAlpha = baseA * heightFactor * (isSelected ? 1.0 : uTrafficOpacity);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const SHADOW_FRAG_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 p = vUv - 0.5;
    float r = dot(p, p);
    if (r > 0.23) discard;
    gl_FragColor = vec4(0.04, 0.06, 0.12, vAlpha);
  }
`;

export function createGpuShadowsMesh(layout: TransitWorldLayout): GpuShadowsHandle {
  const count = Math.max(1, layout.packed.length);
  const geom = new THREE.PlaneGeometry(1, 1);
  attachFeatureAttributes(geom, layout);

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStartDay: { value: layout.startDay },
    uEndDay: { value: layout.endDay },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
    uTrafficOpacity: { value: 1 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: SHADOWS_VERT_SHADER,
    fragmentShader: SHADOW_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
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

/* ==================== 5. FEATURE-TYPE COLORED 16-BIT STACKED BRICKS (1 DRAW CALL) ==================== */

export interface GpuFeatureStacksHandle {
  mesh: THREE.InstancedMesh;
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
  attribute vec4 aTargetPosYaw; // x=targetX, y=targetY, z=targetZ, w=yawRad
  attribute vec4 aFlightSpec;   // x=launchDay, y=landDay, z=fromX, w=fromZ
  attribute vec3 aBrickMeta;    // x=featureIdx, y=tintMix (0..1), z=brickKind (0=new, 1=enh, 2=removal)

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

  void main() {
    float launchDay = aFlightSpec.x;
    float landDay = aFlightSpec.y;
    bool forced = uForceFull > 0.5;

    if (!forced && uPlayheadDay < launchDay) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      vUv = uv;
      vIsRemoval = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float dur = max(0.8, landDay - launchDay);
    float rawT = forced ? 1.0 : clamp((uPlayheadDay - launchDay) / dur, 0.0, 1.0);
    float t = rawT * rawT * (3.0 - 2.0 * rawT);

    vec3 startPos = vec3(aFlightSpec.z, 0.9, aFlightSpec.w);
    vec3 endPos = aTargetPosYaw.xyz;
    vec3 pos = mix(startPos, endPos, t);
    float arcPeak = max(4.2, endPos.y + 2.6);
    pos.y += sin(t * 3.14159265) * arcPeak;

    float postLand = forced ? 99.0 : (uPlayheadDay - landDay);
    float sx = ${BRICK_W.toFixed(2)};
    float sy = ${BRICK_H.toFixed(2)};
    float sz = ${BRICK_D.toFixed(2)};
    if (postLand >= 0.0 && postLand < 2.2) {
      float b = sin((postLand / 2.2) * 3.14159265) * (1.0 - postLand / 2.2);
      sx *= (1.0 + b * 0.16);
      sy *= (1.0 - b * 0.22);
      sz *= (1.0 + b * 0.16);
    }

    bool isSelected = abs(aBrickMeta.x - uSelectedIdx) < 0.25;
    if (isSelected) {
      sx *= 1.14;
      sy *= 1.14;
      sz *= 1.14;
    }

    float yaw = aTargetPosYaw.w + (1.0 - t) * 0.8;
    float cy = cos(yaw);
    float sya = sin(yaw);
    vec3 scaled = position * vec3(sx, sy, sz);
    vec3 rotated = vec3(scaled.x * cy - scaled.z * sya, scaled.y, scaled.x * sya + scaled.z * cy);
    vec3 rotNorm = vec3(normal.x * cy - normal.z * sya, normal.y, normal.x * sya + normal.z * cy);

    vec3 worldPos = rotated + pos;
    vNormal = rotNorm;
    vUv = uv;

    float kind = aBrickMeta.z;
    vec3 baseCol = mix(uNewColorA, uNewColorB, aBrickMeta.y);
    if (kind > 1.5) baseCol = mix(uRemColorA, uRemColorB, aBrickMeta.y);
    else if (kind > 0.5) baseCol = mix(uEnhColorA, uEnhColorB, aBrickMeta.y);

    vIsRemoval = (!isSelected && kind > 1.5) ? 1.0 : 0.0;
    if (isSelected) {
      vColor = uHighlightColor;
      vAlpha = 1.0;
    } else if (uDimOthers > 0.5) {
      vColor = baseCol;
      vAlpha = 0.26;
    } else {
      vColor = baseCol;
      vAlpha = 1.0;
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const BRICKS_FRAG_SHADER = /* glsl */ `
  uniform vec3 uBorderColor;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vIsRemoval;

  void main() {
    if (vAlpha <= 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 lightDir = normalize(vec3(-0.35, 0.88, 0.48));
    float diff = dot(n, lightDir) * 0.5 + 0.5;
    float shade = diff > 0.72 ? 1.16 : (diff > 0.42 ? 0.94 : 0.72);

    float bx = step(0.09, vUv.x) * step(vUv.x, 0.91);
    float by = step(0.12, vUv.y) * step(vUv.y, 0.88);
    float inner = bx * by;
    float hiRim = (step(0.09, vUv.x) * step(vUv.x, 0.22) + step(0.76, vUv.y) * step(vUv.y, 0.88)) * inner;

    vec3 base = vColor;
    // Crisp 16-bit crimson/amber diagonal hazard stripe on Deprecation & Removal bricks!
    if (vIsRemoval > 0.5) {
      float stripe = step(0.55, fract((vUv.x + vUv.y) * 2.4));
      base = mix(base, vec3(0.98, 0.75, 0.14), stripe * 0.62);
    }

    vec3 face = base * shade + vec3(0.08) * clamp(hiRim, 0.0, 1.0);
    vec3 finalCol = mix(uBorderColor, face, inner);
    gl_FragColor = vec4(finalCol, vAlpha);
    #include <colorspace_fragment>
  }
`;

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
  const geom = new THREE.BoxGeometry(1, 1, 1);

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
    transparent: true,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 6. LGTM-FIRST 16x16 PIXEL-ART ACTIVITY POPUPS (1 DRAW CALL) ==================== */

export interface GpuPopupsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uPlayheadDay: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
    uTrafficOpacity: { value: number };
  };
  dispose: () => void;
}

const POPUPS_VERT_SHADER = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec4 aMeta; // x=day, y=iconCol (0=lgtm,1=blink,2=gh,3=gate), z=seed (+2.0 if global burst), w=featIdx

  uniform float uPlayheadDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;
  uniform float uTrafficOpacity;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    bool isSelected = abs(aMeta.w - uSelectedIdx) < 0.25;
    bool isLgtm = aMeta.y < 0.5;
    bool isGlobalBurst = aMeta.z >= 1.5;

    // Global view shows crisp LGTM checkmarks plus rate-limited high-activity GitHub & blink-dev bursts (zero confetti!).
    // Spotlight mode unlocks ALL LGTM, blink-dev, GitHub, and Gate signals for the chosen feature!
    if (!isSelected && ((!isLgtm && !isGlobalBurst) || uDimOthers > 0.5)) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vFlash = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float lifeDays = isSelected ? 4.4 : (isLgtm ? 2.8 : 2.3);
    float age = uPlayheadDay - aMeta.x;
    if (age < 0.0 || age > lifeDays) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vFlash = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float frac = age / lifeDays;
    float seed = fract(aMeta.z);
    float hopY = sin(frac * 3.14159265) * (isLgtm ? 3.8 : 2.6) + frac * 1.1;
    float driftX = sin(seed * 19.7) * frac * 0.9;
    float driftZ = cos(seed * 13.3) * frac * 0.7;

    float baseSz = isLgtm ? 1.8 : (isSelected ? 1.45 : 1.32);
    float sz = baseSz * (1.0 - frac * 0.28) * (isSelected ? 1.22 : 1.0);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 center = aOrigin + vec3(driftX, hopY, driftZ);
    vec3 worldPos = center + camRight * (position.x * sz) + camUp * (position.y * sz);

    vUv = vec2((aMeta.y + uv.x) / 4.0, uv.y);
    float alphaScale = isSelected ? 1.0 : ((isLgtm ? 1.0 : 0.84) * uTrafficOpacity);
    vAlpha = (1.0 - smoothstep(0.65, 1.0, frac)) * alphaScale;
    vFlash = 0.0;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuPopupsMesh(layout: TransitWorldLayout, atlas: THREE.Texture): GpuPopupsHandle {
  const origins: number[] = [];
  const metas: number[] = [];

  for (const p of layout.packed) {
    let lastGlobalGhDay = -999;
    let lastGlobalBlinkDay = -999;
    for (const ev of p.feature.events) {
      if (ev.day < layout.startDay || ev.day > layout.endDay) continue;
      // Never emit floating popups on already-parked / docked cars!
      const pos = evaluateTrainWorldPos(p, ev.day, layout.startDay, layout.endDay);
      if (!pos.visible || pos.docked) continue;

      let globalBurst = false;
      if (
        (ev.type === "github_issue" || ev.type === "github_comment") &&
        ev.count >= 4 &&
        ev.day - lastGlobalGhDay >= 28
      ) {
        globalBurst = true;
        lastGlobalGhDay = ev.day;
      } else if (ev.type === "blink_dev" && ev.count >= 3 && ev.day - lastGlobalBlinkDay >= 28) {
        globalBurst = true;
        lastGlobalBlinkDay = ev.day;
      }

      origins.push(pos.x, Math.max(1.2, pos.y + 0.9), pos.z);
      const seed = ((p.feature.id * 31 + Math.round(ev.day * 7)) % 997) / 997;
      metas.push(ev.day, EVENT_ICON_COL[ev.type], globalBurst ? seed + 2.0 : seed, p.index);
    }
  }

  const count = Math.max(1, origins.length / 3);
  const geom = new THREE.PlaneGeometry(1, 1);
  geom.setAttribute(
    "aOrigin",
    new THREE.InstancedBufferAttribute(origins.length ? new Float32Array(origins) : new Float32Array([0, -100, 0]), 3),
  );
  geom.setAttribute(
    "aMeta",
    new THREE.InstancedBufferAttribute(metas.length ? new Float32Array(metas) : new Float32Array([1e9, 0, 0, -1]), 4),
  );

  const uniforms = {
    uAtlas: { value: atlas },
    uPlayheadDay: { value: layout.startDay },
    uSelectedIdx: { value: -1 },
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

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 7. WIND-SWAYING 16-BIT OVERWORLD PROPS + DOUBLESIDE SHADOWS (1 DRAW CALL) ==================== */

export interface GpuOverworldPropsHandle {
  group: THREE.Group;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uTime: { value: number };
  };
  dispose: () => void;
}

const PROPS_VERT_SHADER = /* glsl */ `
  attribute vec4 aPropSpec; // x=wx, y=wz, z=kind (0..5), w=scale

  uniform float uTime;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    float sz = aPropSpec.w;
    float kind = aPropSpec.z;
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 anchor = vec3(aPropSpec.x, 0.06, aPropSpec.y);

    // Subtle quantized 16-bit breeze shear on tree crowns & castle flags (solid bases stay rooted!)
    float sway = 0.0;
    if (kind < 3.5 && uv.y > 0.42) {
      float phase = aPropSpec.x * 0.13 + aPropSpec.y * 0.09;
      float qTime = floor(uTime * 3.0) / 3.0;
      sway = sin(qTime * 1.9 + phase) * 0.12 * (uv.y - 0.42) * sz;
    } else if (kind > 4.5 && uv.y > 0.78) {
      float qTime = floor(uTime * 5.0) / 5.0;
      sway = sin(qTime * 4.5 + aPropSpec.x * 0.3) * 0.16 * sz;
    }

    vec3 worldPos = anchor + camRight * (position.x * sz + sway) + camUp * ((position.y + 0.45) * sz);

    vUv = vec2((kind + uv.x) / 6.0, uv.y);
    vAlpha = 1.0;
    vFlash = 0.0;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const PROPS_SHADOW_VERT_SHADER = /* glsl */ `
  attribute vec4 aPropSpec; // x=wx, y=wz, z=kind, w=scale

  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    float rx = aPropSpec.w * 0.66;
    float rz = aPropSpec.w * 0.36;
    vec3 worldPos = vec3(aPropSpec.x + position.x * rx, 0.07, aPropSpec.y + 0.32 + position.y * rz);
    vUv = uv;
    vAlpha = 0.25;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuOverworldPropsMesh(
  props: readonly OverworldPropSpec[],
  atlas: THREE.Texture,
): GpuOverworldPropsHandle {
  const count = Math.max(1, props.length);
  const specData = new Float32Array(count * 4);
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    const i4 = i * 4;
    specData[i4] = p.x;
    specData[i4 + 1] = p.z;
    specData[i4 + 2] = p.kind;
    specData[i4 + 3] = p.scale;
  }

  const propAttr = new THREE.InstancedBufferAttribute(specData, 4);

  const geom = new THREE.PlaneGeometry(1, 1);
  geom.setAttribute("aPropSpec", propAttr);
  const uniforms = { uAtlas: { value: atlas }, uTime: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: PROPS_VERT_SHADER,
    fragmentShader: SPRITE_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthTest: true,
    depthWrite: true,
  });
  const propMesh = new THREE.InstancedMesh(geom, mat, count);
  propMesh.frustumCulled = false;
  propMesh.renderOrder = 3;

  const shGeom = new THREE.PlaneGeometry(1, 1);
  shGeom.setAttribute("aPropSpec", propAttr);
  const shMat = new THREE.ShaderMaterial({
    vertexShader: PROPS_SHADOW_VERT_SHADER,
    fragmentShader: SHADOW_FRAG_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shMesh = new THREE.InstancedMesh(shGeom, shMat, count);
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

/* ==================== 8. AMBIENT SEASONAL BIOME WEATHER MOTES (1 DRAW CALL) ==================== */

export interface GpuWeatherHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uTime: { value: number };
    uIsNight: { value: number };
  };
  dispose: () => void;
}

const WEATHER_VERT_SHADER = /* glsl */ `
  attribute vec4 aMoteSpec; // x=baseX, y=baseZ, z=seed, w=biome (0=snow,1=sakura,2=dust,3=leaf)

  uniform float uTime;
  uniform float uIsNight;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float seed = aMoteSpec.z;
    float biome = aMoteSpec.w;
    float speed = biome < 0.5 ? 0.14 : (biome < 1.5 ? 0.18 : (biome < 2.5 ? 0.1 : 0.2));
    float cycle = fract(seed + uTime * speed);

    float y = biome > 1.5 && biome < 2.5 ? (1.5 + cycle * 11.0) : (14.0 - cycle * 13.5);
    float driftX = sin(uTime * 1.1 + seed * 31.4) * 3.4 + (biome > 0.5 ? cycle * 6.0 : -cycle * 2.4);
    float driftZ = cos(uTime * 0.8 + seed * 19.2) * 2.2;

    vec3 center = vec3(aMoteSpec.x + driftX, y, aMoteSpec.y + driftZ);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float sz = biome > 2.5 ? 0.58 : (biome < 0.5 ? 0.44 : 0.48);

    vec3 worldPos = center + camRight * (position.x * sz) + camUp * (position.y * sz);

    if (biome < 0.5) {
      vColor = uIsNight > 0.5 ? vec3(0.78, 0.88, 1.0) : vec3(0.96, 0.99, 1.0);
    } else if (biome < 1.5) {
      vColor = uIsNight > 0.5 ? vec3(0.86, 0.58, 0.78) : vec3(0.99, 0.72, 0.85);
    } else if (biome < 2.5) {
      vColor = uIsNight > 0.5 ? vec3(0.92, 0.72, 0.42) : vec3(0.99, 0.88, 0.55);
    } else {
      vColor = mod(floor(seed * 10.0), 2.0) < 0.5 ? vec3(0.94, 0.56, 0.16) : vec3(0.82, 0.26, 0.18);
    }

    float edgeFade = sin(cycle * 3.14159265);
    vAlpha = edgeFade * (uIsNight > 0.5 ? 0.65 : 0.78);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const FLAT_MOTE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.02) discard;
    gl_FragColor = vec4(vColor, vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createGpuWeatherMesh(isNight: boolean): GpuWeatherHandle {
  const count = 144;
  const spec = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const u = ((i * 73 + 17) % count) / count;
    const v = ((i * 41 + 29) % count) / count;
    const wx = -132 + u * 264;
    const wz = -50 + v * 106;
    let biome = 3;
    if (wx < -62 || wx > 94) biome = 0;
    else if (wx < 8) biome = 1;
    else if (wx < 52) biome = 2;

    const i4 = i * 4;
    spec[i4] = wx;
    spec[i4 + 1] = wz;
    spec[i4 + 2] = ((i * 97 + 13) % 997) / 997;
    spec[i4 + 3] = biome;
  }

  const geom = new THREE.PlaneGeometry(1, 1);
  geom.setAttribute("aMoteSpec", new THREE.InstancedBufferAttribute(spec, 4));
  const uniforms = { uTime: { value: 0 }, uIsNight: { value: isNight ? 1 : 0 } };

  const mat = new THREE.ShaderMaterial({
    vertexShader: WEATHER_VERT_SHADER,
    fragmentShader: FLAT_MOTE_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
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

/* ==================== 9. RELEASE-DAY MILESTONE PAD SHOCKWAVE RINGS (1 DRAW CALL) ==================== */

export interface GpuShockwavesHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uNormalColor: { value: THREE.Color };
    uExpressColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const SHOCKWAVE_VERT = /* glsl */ `
  attribute vec4 aPadSpec; // x=wx, y=wz, z=stableDay, w=isExpress (0 or 1)

  uniform float uPlayheadDay;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vIsExpress;

  void main() {
    float age = uPlayheadDay - aPadSpec.z;
    float dur = 7.0;
    if (age < 0.0 || age > dur) {
      vAlpha = 0.0;
      vUv = uv;
      vIsExpress = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float t = age / dur;
    float radius = 3.2 + (1.0 - (1.0 - t) * (1.0 - t)) * (aPadSpec.w > 0.5 ? 11.5 : 7.8);
    vec3 worldPos = vec3(aPadSpec.x + position.x * radius, 0.13, aPadSpec.y + position.y * radius);
    vUv = uv;
    vAlpha = (1.0 - smoothstep(0.25, 1.0, t)) * 0.85;
    vIsExpress = aPadSpec.w;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const SHOCKWAVE_FRAG = /* glsl */ `
  uniform vec3 uNormalColor;
  uniform vec3 uExpressColor;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vIsExpress;

  void main() {
    if (vAlpha <= 0.02) discard;
    vec2 p = vUv - 0.5;
    float r = length(p);
    if (r < 0.36 || r > 0.49) discard;
    vec3 col = vIsExpress > 0.5 ? uExpressColor : uNormalColor;
    gl_FragColor = vec4(col, vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createGpuShockwavesMesh(layout: TransitWorldLayout, isNight: boolean): GpuShockwavesHandle {
  const n = layout.stations.length;
  const count = Math.max(1, n);
  const spec = new Float32Array(count * 4);
  let expressMarked = false;
  for (let i = 0; i < n; i++) {
    const st = layout.stations[i];
    const isExpress = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpress) expressMarked = true;
    const i4 = i * 4;
    spec[i4] = st.x;
    spec[i4 + 1] = st.z;
    spec[i4 + 2] = st.milestone.stableDay;
    spec[i4 + 3] = isExpress ? 1 : 0;
  }
  if (!n) spec[2] = 1e9;

  const geom = new THREE.PlaneGeometry(1, 1);
  geom.setAttribute("aPadSpec", new THREE.InstancedBufferAttribute(spec, 4));
  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uNormalColor: { value: new THREE.Color(isNight ? 0x4ade80 : 0x22c55e) },
    uExpressColor: { value: new THREE.Color(isNight ? 0xf87171 : 0xdc2626) },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: SHOCKWAVE_VERT,
    fragmentShader: SHOCKWAVE_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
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

/* ==================== 10. BOLD CONTINUOUS 16-BIT SINGLE-FEATURE SPOTLIGHT RIBBON ==================== */

export interface GpuSpotlightRibbonHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uTime: { value: number };
    uBorderColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const SPOTLIGHT_RIBBON_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aRibbonMeta; // x=across (-1..1), y=dist, z=day

  varying vec3 vColor;
  varying float vAcross;
  varying float vDist;
  varying float vDay;

  void main() {
    vColor = aColor;
    vAcross = aRibbonMeta.x;
    vDist = aRibbonMeta.y;
    vDay = aRibbonMeta.z;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SPOTLIGHT_RIBBON_FRAG = /* glsl */ `
  uniform float uPlayheadDay;
  uniform float uTime;
  uniform vec3 uBorderColor;

  varying vec3 vColor;
  varying float vAcross;
  varying float vDist;
  varying float vDay;

  void main() {
    bool isFuture = vDay > uPlayheadDay + 0.5;
    float edge = abs(vAcross);

    if (isFuture) {
      if (edge > 0.55) discard;
      vec3 col = edge > 0.38 ? uBorderColor : vColor;
      gl_FragColor = vec4(col, 0.42);
      #include <colorspace_fragment>
      return;
    }

    if (edge > 0.68) {
      gl_FragColor = vec4(uBorderColor, 0.98);
      #include <colorspace_fragment>
      return;
    }

    float pulse = mod(floor(vDist * 1.1 - uTime * 3.8), 4.0);
    bool isCoreGlint = edge < 0.3 && pulse < 1.1;
    vec3 col = isCoreGlint ? mix(vColor, vec3(1.0, 0.97, 0.78), 0.85) : vColor;
    gl_FragColor = vec4(col, 0.99);
    #include <colorspace_fragment>
  }
`;

export function createGpuSpotlightRibbon(
  points: readonly SpotlightPathPoint[],
  isNight: boolean,
  playheadDay: number,
): GpuSpotlightRibbonHandle | null {
  if (points.length < 2) return null;

  const halfW = 0.62;
  const n = points.length;
  const positions = new Float32Array(n * 2 * 3);
  const colors = new Float32Array(n * 2 * 3);
  const metas = new Float32Array(n * 2 * 3);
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
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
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

/* ==================== 11. OFFICIAL CHROMIUM DINO BILLBOARD + SQUASH/STRETCH + DOUBLESIDE SHADOW ==================== */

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
  dispose: () => void;
}

const DINO_BILLBOARD_VERT = /* glsl */ `
  uniform float uDinoX;
  uniform float uDinoY;
  uniform float uDinoZ;
  uniform float uFrame;
  uniform float uSquashX;
  uniform float uSquashY;

  varying vec2 vUv;

  void main() {
    float w = 6.25 * uSquashX;
    float h = 5.0 * uSquashY;
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 anchor = vec3(uDinoX, uDinoY + 0.08, uDinoZ);
    vec3 worldPos = anchor + camRight * (position.x * w) + camUp * ((position.y + 0.5) * h);

    vUv = vec2((uFrame + uv.x) / 6.0, uv.y);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const DINO_BILLBOARD_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uNightMode;

  varying vec2 vUv;

  void main() {
    vec4 tex = texture2D(uAtlas, vUv);
    if (tex.a < 0.4) discard;
    vec3 rgb = tex.rgb;
    if (uNightMode > 0.5) {
      // Crisp warm ivory silhouette with deep midnight eye cutout for Dark World contrast!
      rgb = tex.r < 0.5 ? vec3(0.94, 0.91, 0.84) : vec3(0.06, 0.08, 0.14);
    }
    gl_FragColor = vec4(rgb, tex.a);
    #include <colorspace_fragment>
  }
`;

const DINO_SHADOW_VERT = /* glsl */ `
  uniform float uDinoX;
  uniform float uDinoY;
  uniform float uDinoZ;

  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    float s = clamp(1.0 - uDinoY * 0.055, 0.35, 1.0);
    vec3 worldPos = vec3(uDinoX + position.x * 3.6 * s, 0.11, uDinoZ + position.y * 1.8 * s);
    vUv = uv;
    vAlpha = 0.36 * s;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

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
    vertexShader: DINO_BILLBOARD_VERT,
    fragmentShader: DINO_BILLBOARD_FRAG,
    uniforms,
    transparent: true,
    depthTest: true,
    depthWrite: true,
  });
  const dinoMesh = new THREE.Mesh(geom, mat);
  dinoMesh.frustumCulled = false;
  dinoMesh.renderOrder = 10;

  const shadowGeom = new THREE.PlaneGeometry(1, 1);
  const shadowMat = new THREE.ShaderMaterial({
    vertexShader: DINO_SHADOW_VERT,
    fragmentShader: SHADOW_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
  shadowMesh.frustumCulled = false;
  shadowMesh.renderOrder = 2;

  const group = new THREE.Group();
  group.add(shadowMesh, dinoMesh);

  return {
    group,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
      shadowGeom.dispose();
      shadowMat.dispose();
    },
  };
}
