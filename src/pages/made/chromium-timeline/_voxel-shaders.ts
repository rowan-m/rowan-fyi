/**
 * GPU-offloaded Micro Machines + Super Mario InstancedMesh shaders for Chromium Transit:
 *  1. Permanent curved past trails for active features (1 draw call, zero future trails)
 *  2. Crisp 64x64 Micro Machines billboard vehicles following the winding S-curve (1 draw call)
 *  3. Soft ground shadows along the winding S-curve (1 draw call)
 *  4. Parabolic dotted stage-jump arcs for live transitions (1 draw call)
 *  5. Individual 3D stacked feature bricks cascading onto each Milestone pile (1 draw call)
 *  6. Crisp 32x32 activity popups (LGTM, blink-dev, GitHub, Gates — 1 draw call)
 *  7. Exact official Chromium T-Rex billboard + shadow trailing along the winding Shipped track
 */

import * as THREE from "three";
import { STAGE_LINES, STAGE_ORDER } from "./_data";
import {
  BRICK_D,
  BRICK_H,
  BRICK_W,
  HALF_SPAN_X,
  LANE_SPREAD_Z,
  STAGE_Z_ARRAY,
  SWITCH_DAYS,
  WORLD_SPAN_X,
  evaluateTrainWorldPos,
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
  const float FULL_SPAN = ${WORLD_SPAN_X.toFixed(1)};
  const float SWITCH_D = ${SWITCH_DAYS.toFixed(2)};
  const float LANE_Z = ${LANE_SPREAD_Z.toFixed(2)};

  float trackCurveZ(float wx) {
    float u = wx / HALF_SPAN;
    return sin(u * 3.14159265 * 1.1) * 7.8 + cos(u * 3.14159265 * 0.55) * 2.2 - 1.2;
  }

  float stageToZ(int idx) {
    if (idx == 0) return ${STAGE_Z_ARRAY[0].toFixed(1)};
    if (idx == 1) return ${STAGE_Z_ARRAY[1].toFixed(1)};
    if (idx == 2) return ${STAGE_Z_ARRAY[2].toFixed(1)};
    if (idx == 3) return ${STAGE_Z_ARRAY[3].toFixed(1)};
    if (idx == 4) return ${STAGE_Z_ARRAY[4].toFixed(1)};
    return ${STAGE_Z_ARRAY[5].toFixed(1)};
  }

  float dayToX(float d) {
    float span = max(1.0, uEndDay - uStartDay);
    return -HALF_SPAN + ((d - uStartDay) / span) * FULL_SPAN;
  }

  struct FeatureEval {
    bool visible;
    vec3 pos;
    int stageIdx;
    float airborneFrac;
    float tiltRad;
    float squashX;
    float squashY;
  };

  FeatureEval evalFeature(float evalDay) {
    FeatureEval res;
    res.visible = false;
    res.pos = vec3(0.0);
    res.stageIdx = 0;
    res.airborneFrac = 0.0;
    res.tiltRad = 0.0;
    res.squashX = 1.0;
    res.squashY = 1.0;

    float t0 = aTime0123.x;
    if (evalDay < t0) return res;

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

    float shipDay = aTime45ShipLane.z;
    if (shipDay > -1e8 && evalDay >= shipDay) {
      // Handed off cleanly to the 3D Stacked Feature Bricks mesh!
      return res;
    }

    float laneJitter = aTime45ShipLane.w;
    float nextDay = nextRaw < 1e8 ? nextRaw : (uEndDay + 45.0);
    bool stageChanged = activeIdx > 0 && prevStage != curStage;
    float switchAge = evalDay - enteredDay;
    float switchFrac = stageChanged ? smoothstep(0.0, SWITCH_D, switchAge) : 1.0;

    float segStart = max(uStartDay, enteredDay);
    float segEnd = max(segStart + 1.0, nextDay);
    float segFrac = clamp((evalDay - segStart) / (segEnd - segStart), 0.0, 1.0);
    float eased = 0.38 * segFrac + 0.62 * pow(segFrac, aFeatMeta.y);
    float xDay = mix(segStart, segEnd, eased);

    float arcSwayX = stageChanged ? sin(switchFrac * 3.14159265) * laneJitter * 1.6 : 0.0;
    float wx = dayToX(xDay) + arcSwayX;
    float curveZ = trackCurveZ(wx);

    float fromZ = stageToZ(prevStage) + laneJitter * LANE_Z;
    float toZ = stageToZ(curStage) + laneJitter * LANE_Z;
    float wz = mix(fromZ, toZ, switchFrac) + curveZ;
    float laneSpan = abs(toZ - fromZ);
    float arcH = stageChanged ? min(9.5, 4.0 + laneSpan * 0.16) : 0.0;
    float wy = 0.48 + sin(switchFrac * 3.14159265) * arcH;

    if (stageChanged && switchAge >= SWITCH_D && switchAge < SWITCH_D + 3.5) {
      float bFrac = (switchAge - SWITCH_D) / 3.5;
      float b = sin(bFrac * 3.14159265) * (1.0 - bFrac);
      res.squashX = 1.0 + b * 0.25;
      res.squashY = 1.0 - b * 0.2;
    }

    res.visible = true;
    res.pos = vec3(wx, wy, wz);
    res.stageIdx = switchFrac > 0.35 ? curStage : prevStage;
    res.airborneFrac = stageChanged ? sin(switchFrac * 3.14159265) : 0.0;
    res.tiltRad = stageChanged && switchFrac < 0.99 ? (0.5 - switchFrac) * 0.38 : 0.0;
    return res;
  }
`;

function attachFeatureAttributes(geom: THREE.BufferGeometry, layout: TransitWorldLayout): void {
  const count = Math.max(1, layout.packed.length);
  const aTime0123 = new Float32Array(count * 4);
  const aTime45ShipLane = new Float32Array(count * 4);
  const aStage0123 = new Float32Array(count * 4);
  const aStage45 = new Float32Array(count * 2);
  const aFeatMeta = new Float32Array(count * 2);

  for (let i = 0; i < layout.packed.length; i++) {
    const p = layout.packed[i];
    const i4 = i * 4;
    aTime0123[i4] = p.times[0];
    aTime0123[i4 + 1] = p.times[1];
    aTime0123[i4 + 2] = p.times[2];
    aTime0123[i4 + 3] = p.times[3];

    aTime45ShipLane[i4] = p.times[4];
    aTime45ShipLane[i4 + 1] = p.times[5];
    aTime45ShipLane[i4 + 2] = p.shipDay;
    aTime45ShipLane[i4 + 3] = p.laneJitter;

    aStage0123[i4] = p.stageIds[0];
    aStage0123[i4 + 1] = p.stageIds[1];
    aStage0123[i4 + 2] = p.stageIds[2];
    aStage0123[i4 + 3] = p.stageIds[3];

    aStage45[i * 2] = p.stageIds[4];
    aStage45[i * 2 + 1] = p.stageIds[5];

    aFeatMeta[i * 2] = i;
    aFeatMeta[i * 2 + 1] = p.paceExp;
  }

  geom.setAttribute("aTime0123", new THREE.InstancedBufferAttribute(aTime0123, 4));
  geom.setAttribute("aTime45ShipLane", new THREE.InstancedBufferAttribute(aTime45ShipLane, 4));
  geom.setAttribute("aStage0123", new THREE.InstancedBufferAttribute(aStage0123, 4));
  geom.setAttribute("aStage45", new THREE.InstancedBufferAttribute(aStage45, 2));
  geom.setAttribute("aFeatMeta", new THREE.InstancedBufferAttribute(aFeatMeta, 2));
}

/* ==================== 1. PERMANENT CURVED PAST TRAILS FOR ACTIVE FEATURES (1 DRAW CALL) ==================== */

export interface GpuActiveTrailsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const ACTIVE_TRAILS_VERT = /* glsl */ `
  attribute vec3 aP1;
  attribute vec3 aP2;
  attribute vec4 aSegTiming; // x=day1, y=day2, z=shipDay, w=isTransition
  attribute vec2 aSegMeta;   // x=stageIdx, y=featureIdx

  uniform float uPlayheadDay;
  uniform vec3 uStageColors[6];
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying float vAlpha;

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
    float shipDay = aSegTiming.z;
    bool isSelected = abs(aSegMeta.y - uSelectedIdx) < 0.25;

    // Never draw future trail segments
    if (uPlayheadDay < day1) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    // Active (unshipped) features keep their full past journey visible!
    // Shipped features retire smoothly over 32 days so the board stays focused on active work.
    float shipFade = 1.0;
    if (shipDay > -1e8 && !isSelected) {
      float postShip = uPlayheadDay - (shipDay + 8.0);
      if (postShip > 32.0) {
        vAlpha = 0.0;
        vColor = vec3(0.0);
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      shipFade = 1.0 - smoothstep(0.0, 32.0, postShip);
    }

    float growFrac = clamp((uPlayheadDay - day1) / max(0.01, day2 - day1), 0.0, 1.0);
    vec3 p2 = mix(aP1, aP2, growFrac);
    vec3 diff = p2 - aP1;
    float len = length(diff.xz);
    if (len < 0.02) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    bool isTrans = aSegTiming.w > 0.5;
    // Delicate refined Micro Machines thread: slightly crisper on stage-to-stage crossovers without overpowering vehicles
    float width = (isTrans ? 0.26 : 0.14) * (isSelected ? 2.1 : 1.0);
    vec2 perp = vec2(-diff.z, diff.x) / len;

    // PlaneGeometry(1, 1) has position.x in [-0.5, 0.5] along segment and position.y in [-0.5, 0.5] across width
    float along = position.x + 0.5;
    vec3 center = mix(aP1, p2, along);
    vec3 worldPos = center + vec3(perp.x * position.y * width, 0.0, perp.y * position.y * width);

    int stIdx = int(aSegMeta.x + 0.5);
    vColor = stageColor(stIdx);
    float baseAlpha = isSelected ? 0.96 : (isTrans ? 0.56 : 0.24);
    if (uDimOthers > 0.5 && !isSelected) baseAlpha *= 0.2;
    vAlpha = baseAlpha * shipFade;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const FLAT_COLOR_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.015) discard;
    gl_FragColor = vec4(vColor, vAlpha);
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
  const aSegMeta = new Float32Array(count * 2);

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

    aSegMeta[i * 2] = s.stageIdx;
    aSegMeta[i * 2 + 1] = s.featureIndex;
  }
  if (!n) aSegTiming[0] = 1e9;

  geom.setAttribute("aP1", new THREE.InstancedBufferAttribute(aP1, 3));
  geom.setAttribute("aP2", new THREE.InstancedBufferAttribute(aP2, 3));
  geom.setAttribute("aSegTiming", new THREE.InstancedBufferAttribute(aSegTiming, 4));
  geom.setAttribute("aSegMeta", new THREE.InstancedBufferAttribute(aSegMeta, 2));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: ACTIVE_TRAILS_VERT,
    fragmentShader: FLAT_COLOR_FRAG,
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

/* ==================== 2. MICRO MACHINES BILLBOARD VEHICLES (1 DRAW CALL) ==================== */

export interface GpuFeaturesHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uAnimFrame: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const FEATURES_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec2 aStage45;
  attribute vec2 aFeatMeta;

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform float uAnimFrame;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  ${SHARED_CURVE_AND_EVAL_GLSL}

  void main() {
    FeatureEval fe = evalFeature(uPlayheadDay);
    if (!fe.visible) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vFlash = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float spawnScale = smoothstep(0.0, 2.0, uPlayheadDay - aTime0123.x);
    bool isSelected = abs(aFeatMeta.x - uSelectedIdx) < 0.25;

    float baseSz = 2.3 * spawnScale * (1.0 + fe.airborneFrac * 0.24) * (isSelected ? 1.65 : 1.0);
    float sx = baseSz * fe.squashX;
    float sy = baseSz * fe.squashY;

    float c = cos(fe.tiltRad);
    float s = sin(fe.tiltRad);
    vec2 local = vec2(position.x * sx, (position.y + 0.45) * sy);
    vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = fe.pos + camRight * rot.x + camUp * rot.y;

    float col = float(fe.stageIdx);
    float frame = mod(uAnimFrame + floor(aFeatMeta.x), 2.0);
    float vOff = frame < 0.5 ? 0.5 : 0.0;
    vUv = vec2((col + uv.x) / 6.0, vOff + uv.y * 0.5);

    vFlash = isSelected ? 0.14 : 0.0;
    vAlpha = (uDimOthers > 0.5 && !isSelected) ? 0.22 : 1.0;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPRITE_FRAG_SHADER = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec4 tex = texture2D(uAtlas, vUv);
    if (tex.a < 0.35) discard;
    vec3 rgb = mix(tex.rgb, vec3(1.0), vFlash);
    gl_FragColor = vec4(rgb, tex.a * vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createGpuFeatureSpritesMesh(layout: TransitWorldLayout, atlas: THREE.Texture): GpuFeaturesHandle {
  const count = Math.max(1, layout.packed.length);
  const geom = new THREE.PlaneGeometry(1, 1);
  attachFeatureAttributes(geom, layout);

  const uniforms = {
    uAtlas: { value: atlas },
    uPlayheadDay: { value: layout.startDay },
    uStartDay: { value: layout.startDay },
    uEndDay: { value: layout.endDay },
    uAnimFrame: { value: 0 },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: FEATURES_VERT_SHADER,
    fragmentShader: SPRITE_FRAG_SHADER,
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
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 3. WINDING TRACK GROUND SHADOWS (1 DRAW CALL) ==================== */

export interface GpuShadowsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const SHADOWS_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec2 aStage45;
  attribute vec2 aFeatMeta;

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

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
    float heightFactor = clamp(1.0 - fe.pos.y * 0.045, 0.45, 1.0);
    float rx = 1.9 * heightFactor * (isSelected ? 1.5 : 1.0);
    float rz = 1.15 * heightFactor * (isSelected ? 1.5 : 1.0);

    vec3 worldPos = vec3(fe.pos.x + position.x * rx, 0.08, fe.pos.z + position.y * rz);
    vUv = uv;
    vAlpha = (uDimOthers > 0.5 && !isSelected) ? 0.07 : (0.3 * heightFactor);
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
    float soft = 1.0 - smoothstep(0.14, 0.23, r);
    gl_FragColor = vec4(0.05, 0.08, 0.14, vAlpha * soft);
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
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: SHADOWS_VERT_SHADER,
    fragmentShader: SHADOW_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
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

/* ==================== 4. LIVE STAGE-JUMP PARABOLIC ARC BEADS (1 DRAW CALL) ==================== */

export interface GpuJumpArcsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const JUMP_ARC_VERT_SHADER = /* glsl */ `
  attribute vec4 aArcFromTo;
  attribute vec4 aArcTiming;
  attribute vec4 aArcMeta;

  uniform float uPlayheadDay;
  uniform vec3 uStageColors[6];
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying float vAlpha;

  vec3 stageColor(int idx) {
    if (idx == 0) return uStageColors[0];
    if (idx == 1) return uStageColors[1];
    if (idx == 2) return uStageColors[2];
    if (idx == 3) return uStageColors[3];
    if (idx == 4) return uStageColors[4];
    return uStageColors[5];
  }

  void main() {
    float age = uPlayheadDay - aArcTiming.x;
    float dur = max(1.0, aArcTiming.y);
    float fadeTail = 10.0;

    if (age < 0.0 || age > dur + fadeTail) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float flightFrac = clamp(age / dur, 0.0, 1.0);
    float t = aArcTiming.w;
    if (t > flightFrac) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    bool isSelected = abs(aArcMeta.z - uSelectedIdx) < 0.25;
    if (uDimOthers > 0.5 && !isSelected) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float smoothT = t * t * (3.0 - 2.0 * t);
    float sway = sin(smoothT * 3.14159265) * aArcMeta.w;
    float wx = mix(aArcFromTo.x, aArcFromTo.z, t) + sway;
    float wz = mix(aArcFromTo.y, aArcFromTo.w, smoothT);
    float wy = 0.55 + sin(smoothT * 3.14159265) * aArcTiming.z;

    float postAge = max(0.0, age - dur);
    float fadeOut = 1.0 - smoothstep(t * 4.0, fadeTail, postAge);
    float headBoost = smoothstep(max(0.0, flightFrac - 0.35), flightFrac, t);

    float sz = (0.58 + headBoost * 0.36) * (isSelected ? 1.4 : 1.0) * fadeOut;
    vec3 worldPos = position * sz + vec3(wx, wy, wz);

    int fromS = int(aArcMeta.x + 0.5);
    int toS = int(aArcMeta.y + 0.5);
    vColor = mix(stageColor(fromS), stageColor(toS), smoothstep(0.15, 0.85, t));
    vAlpha = (0.55 + headBoost * 0.38) * fadeOut;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const ARC_BEADS_PER_JUMP = 10;

export function createGpuJumpArcsMesh(layout: TransitWorldLayout, isNight: boolean): GpuJumpArcsHandle {
  const nArcs = layout.transitions.length;
  const count = Math.max(1, nArcs * ARC_BEADS_PER_JUMP);
  const geom = new THREE.BoxGeometry(1, 1, 1);

  const aArcFromTo = new Float32Array(count * 4);
  const aArcTiming = new Float32Array(count * 4);
  const aArcMeta = new Float32Array(count * 4);

  let idx = 0;
  for (const tr of layout.transitions) {
    for (let b = 1; b <= ARC_BEADS_PER_JUMP; b++) {
      const i4 = idx * 4;
      aArcFromTo[i4] = tr.fromX;
      aArcFromTo[i4 + 1] = tr.fromZ;
      aArcFromTo[i4 + 2] = tr.toX;
      aArcFromTo[i4 + 3] = tr.toZ;

      aArcTiming[i4] = tr.startDay;
      aArcTiming[i4 + 1] = tr.durationDays;
      aArcTiming[i4 + 2] = tr.peakY;
      aArcTiming[i4 + 3] = b / (ARC_BEADS_PER_JUMP + 1);

      aArcMeta[i4] = tr.fromStageIdx;
      aArcMeta[i4 + 1] = tr.toStageIdx;
      aArcMeta[i4 + 2] = tr.featureIndex;
      aArcMeta[i4 + 3] = tr.swayX;
      idx++;
    }
  }
  if (!nArcs) aArcTiming[0] = 1e9;

  geom.setAttribute("aArcFromTo", new THREE.InstancedBufferAttribute(aArcFromTo, 4));
  geom.setAttribute("aArcTiming", new THREE.InstancedBufferAttribute(aArcTiming, 4));
  geom.setAttribute("aArcMeta", new THREE.InstancedBufferAttribute(aArcMeta, 4));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: JUMP_ARC_VERT_SHADER,
    fragmentShader: FLAT_COLOR_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 5. STACKED INDIVIDUAL FEATURE BRICKS FORMING MILESTONE PILES (1 DRAW CALL) ==================== */

export interface GpuFeatureStacksHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uForceFull: { value: number };
    uBrickColorA: { value: THREE.Color };
    uBrickColorB: { value: THREE.Color };
    uHighlightColor: { value: THREE.Color };
    uBorderColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const BRICKS_VERT_SHADER = /* glsl */ `
  attribute vec4 aTargetPosYaw; // x=targetX, y=targetY, z=targetZ, w=yawRad
  attribute vec4 aFlightSpec;   // x=launchDay, y=landDay, z=stationX, w=fromZ
  attribute vec2 aBrickMeta;    // x=featureIdx, y=tintMix (0..1)

  uniform float uPlayheadDay;
  uniform float uForceFull;
  uniform vec3 uBrickColorA;
  uniform vec3 uBrickColorB;
  uniform vec3 uHighlightColor;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    float launchDay = aFlightSpec.x;
    float landDay = aFlightSpec.y;
    bool forced = uForceFull > 0.5;

    if (!forced && uPlayheadDay < launchDay) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      vUv = uv;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float dur = max(1.0, landDay - launchDay);
    float rawT = forced ? 1.0 : clamp((uPlayheadDay - launchDay) / dur, 0.0, 1.0);
    float t = rawT * rawT * (3.0 - 2.0 * rawT);

    // Arc gracefully from Approved track onto its exact layer slot on top of the growing Milestone pile!
    vec3 startPos = vec3(aFlightSpec.z, 0.9, aFlightSpec.w);
    vec3 endPos = aTargetPosYaw.xyz;
    vec3 pos = mix(startPos, endPos, t);
    float arcPeak = max(4.8, endPos.y + 3.2);
    pos.y += sin(t * 3.14159265) * arcPeak;

    // Tactile brick-landing squash bounce right on touchdown!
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
      sx *= 1.18;
      sy *= 1.18;
      sz *= 1.18;
    }

    // Subtle organic stacked-pile yaw + slight spin while airborne
    float yaw = aTargetPosYaw.w + (1.0 - t) * 0.85;
    float cy = cos(yaw);
    float sya = sin(yaw);
    vec3 scaled = position * vec3(sx, sy, sz);
    vec3 rotated = vec3(scaled.x * cy - scaled.z * sya, scaled.y, scaled.x * sya + scaled.z * cy);
    vec3 rotNorm = vec3(normal.x * cy - normal.z * sya, normal.y, normal.x * sya + normal.z * cy);

    vec3 worldPos = rotated + pos;
    vNormal = rotNorm;
    vUv = uv;

    vec3 baseCol = mix(uBrickColorA, uBrickColorB, aBrickMeta.y);
    if (isSelected) {
      vColor = uHighlightColor;
      vAlpha = 1.0;
    } else if (uDimOthers > 0.5) {
      vColor = baseCol;
      vAlpha = 0.28;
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

  void main() {
    if (vAlpha <= 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 lightDir = normalize(vec3(-0.35, 0.88, 0.48));
    float diff = dot(n, lightDir) * 0.5 + 0.5;
    float shade = mix(0.72, 1.14, smoothstep(0.15, 0.9, diff));

    // Crisp individual brick bevel seam so every landed feature block reads clearly inside the pile!
    float bx = step(0.08, vUv.x) * step(vUv.x, 0.92);
    float by = step(0.11, vUv.y) * step(vUv.y, 0.89);
    float inner = bx * by;

    vec3 face = vColor * shade;
    vec3 finalCol = mix(uBorderColor, face, inner);
    gl_FragColor = vec4(finalCol, vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createGpuFeatureStacksMesh(layout: TransitWorldLayout, isNight: boolean): GpuFeatureStacksHandle {
  const n = layout.bricks.length;
  const count = Math.max(1, n);
  const geom = new THREE.BoxGeometry(1, 1, 1);

  const aTargetPosYaw = new Float32Array(count * 4);
  const aFlightSpec = new Float32Array(count * 4);
  const aBrickMeta = new Float32Array(count * 2);

  for (let i = 0; i < n; i++) {
    const b = layout.bricks[i];
    const i4 = i * 4;
    aTargetPosYaw[i4] = b.targetX;
    aTargetPosYaw[i4 + 1] = b.targetY;
    aTargetPosYaw[i4 + 2] = b.targetZ;
    aTargetPosYaw[i4 + 3] = b.yawRad;

    aFlightSpec[i4] = b.launchDay;
    aFlightSpec[i4 + 1] = b.landDay;
    aFlightSpec[i4 + 2] = b.stationX;
    aFlightSpec[i4 + 3] = b.fromZ;

    aBrickMeta[i * 2] = b.featureIndex;
    aBrickMeta[i * 2 + 1] = b.tintMix;
  }
  if (!n) aFlightSpec[0] = 1e9;

  geom.setAttribute("aTargetPosYaw", new THREE.InstancedBufferAttribute(aTargetPosYaw, 4));
  geom.setAttribute("aFlightSpec", new THREE.InstancedBufferAttribute(aFlightSpec, 4));
  geom.setAttribute("aBrickMeta", new THREE.InstancedBufferAttribute(aBrickMeta, 2));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uForceFull: { value: 0 },
    uBrickColorA: { value: new THREE.Color(isNight ? 0x22c55e : 0x15803d) },
    uBrickColorB: { value: new THREE.Color(isNight ? 0x34d399 : 0x22c55e) },
    uHighlightColor: { value: new THREE.Color(0xfacc15) },
    uBorderColor: { value: new THREE.Color(isNight ? 0x0f172a : 0x14532d) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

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

/* ==================== 6. CRISP 32x32 ACTIVITY POPUPS (1 DRAW CALL) ==================== */

export interface GpuPopupsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uPlayheadDay: { value: number };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const POPUPS_VERT_SHADER = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec4 aMeta;

  uniform float uPlayheadDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  const float LIFE_DAYS = 8.5;

  void main() {
    float age = uPlayheadDay - aMeta.x;
    if (age < 0.0 || age > LIFE_DAYS) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vFlash = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    bool isSelected = abs(aMeta.w - uSelectedIdx) < 0.25;
    if (uDimOthers > 0.5 && !isSelected && aMeta.y > 0.5) {
      vAlpha = 0.0;
      vUv = vec2(0.0);
      vFlash = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float frac = age / LIFE_DAYS;
    float seed = aMeta.z;
    bool isLgtm = aMeta.y < 0.5;
    float hopY = sin(frac * 3.14159265) * (isLgtm ? 4.8 : 3.4) + frac * 1.5;
    float driftX = sin(seed * 19.7) * frac * 1.2;
    float driftZ = cos(seed * 13.3) * frac * 1.0;

    float sz = (isLgtm ? 1.85 : 1.35) * (1.0 - frac * 0.35) * (isSelected ? 1.45 : 1.0);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 center = aOrigin + vec3(driftX, hopY, driftZ);
    vec3 worldPos = center + camRight * (position.x * sz) + camUp * (position.y * sz);

    vUv = vec2((aMeta.y + uv.x) / 4.0, uv.y);
    vAlpha = 1.0 - smoothstep(0.68, 1.0, frac);
    vFlash = 0.0;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuPopupsMesh(layout: TransitWorldLayout, atlas: THREE.Texture): GpuPopupsHandle {
  const origins: number[] = [];
  const metas: number[] = [];
  const MAX_GPU_EVENTS = 12000;

  for (const p of layout.packed) {
    for (const ev of p.feature.events) {
      if (ev.day < layout.startDay || ev.day > layout.endDay) continue;
      const pos = evaluateTrainWorldPos(p, ev.day, layout.startDay, layout.endDay);
      if (!pos.visible && !pos.docked) continue;
      origins.push(pos.x, Math.max(1.1, pos.y + 0.9), pos.z);
      const seed = ((p.feature.id * 31 + Math.round(ev.day * 7)) % 997) / 997;
      metas.push(ev.day, EVENT_ICON_COL[ev.type], seed, p.index);
      if (origins.length / 3 >= MAX_GPU_EVENTS) break;
    }
    if (origins.length / 3 >= MAX_GPU_EVENTS) break;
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

/* ==================== 7. EXACT OFFICIAL CHROMIUM DINO BILLBOARD + SHADOW ==================== */

export interface GpuDinoBillboardHandle {
  group: THREE.Group;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uDinoX: { value: number };
    uDinoY: { value: number };
    uDinoZ: { value: number };
    uFrame: { value: number };
    uNightMode: { value: number };
  };
  dispose: () => void;
}

const DINO_BILLBOARD_VERT = /* glsl */ `
  uniform float uDinoX;
  uniform float uDinoY;
  uniform float uDinoZ;
  uniform float uFrame;

  varying vec2 vUv;

  void main() {
    // Exact 120:96 (1.25:1) cell aspect ratio matching official Chromium 200-offline-sprite.png T-Rex!
    float w = 6.25;
    float h = 5.0;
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
      // Official chrome://dino night-cycle inversion: #535353 body -> crisp light silver, white eye -> dark cutout
      rgb = tex.r < 0.5 ? vec3(0.84, 0.86, 0.90) : vec3(0.03, 0.04, 0.06);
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
    vec3 worldPos = vec3(uDinoX + position.x * 3.4 * s, 0.1, uDinoZ + position.y * 1.7 * s);
    vUv = uv;
    vAlpha = 0.34 * s;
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
