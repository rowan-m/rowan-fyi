/**
 * GPU-offloaded 16-bit SNES / Mega Drive InstancedMesh shaders for Chromium Timeline:
 *  1. 16-bit pixel-stitched curved past trails for active features (1 draw call, zero future clutter)
 *  2. Crisp 24x24 pixel-art Micro Machines billboard vehicles following the 2D overworld curve (1 draw call)
 *  3. Soft ground shadows along the winding 2D curve (1 draw call)
 *  4. Parabolic pixel-bead stage-jump arcs for live transitions (1 draw call)
 *  5. 16-bit cel-shaded stacked individual feature bricks cascading onto each Milestone pile (1 draw call)
 *  6. Crisp 16x16 pixel-art activity popups (LGTM, blink-dev, GitHub, Gates — 1 draw call)
 *  7. 16-bit seasonal overworld props (trees, cacti, cottages, castle turrets — 1 draw call)
 *  8. Sleek continuous 16-bit pixel-outlined single-feature spotlight ribbon (replaces clunky 3D boxes!)
 *  9. Exact official Chromium T-Rex billboard + shadow trailing along the winding Shipped curve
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
  const float PI = 3.14159265;

  float dayToU(float d) {
    float span = max(1.0, uEndDay - uStartDay);
    return -1.0 + ((d - uStartDay) / span) * 2.0;
  }

  // Exact analytical Frenet frame matching courseFrame(u) in _transit-layout.ts!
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

    CourseFrame fr = evalCourseFrame(dayToU(xDay));
    float fromOff = stageToOff(prevStage) + laneJitter * LANE_Z;
    float toOff = stageToOff(curStage) + laneJitter * LANE_Z;
    float laneOff = mix(fromOff, toOff, switchFrac);
    float arcSway = stageChanged ? sin(switchFrac * PI) * laneJitter * 1.4 : 0.0;

    vec2 xz = fr.center + fr.normal * laneOff + fr.tangent * arcSway;
    float laneSpan = abs(toOff - fromOff);
    float arcH = stageChanged ? min(9.0, 3.6 + laneSpan * 0.2) : 0.0;
    float wy = 0.48 + sin(switchFrac * PI) * arcH;

    if (stageChanged && switchAge >= SWITCH_D && switchAge < SWITCH_D + 3.5) {
      float bFrac = (switchAge - SWITCH_D) / 3.5;
      float b = sin(bFrac * PI) * (1.0 - bFrac);
      res.squashX = 1.0 + b * 0.22;
      res.squashY = 1.0 - b * 0.18;
    }

    res.visible = true;
    res.pos = vec3(xz.x, wy, xz.y);
    res.stageIdx = switchFrac > 0.35 ? curStage : prevStage;
    res.airborneFrac = stageChanged ? sin(switchFrac * PI) : 0.0;
    res.tiltRad = stageChanged && switchFrac < 0.99 ? (0.5 - switchFrac) * 0.34 : 0.0;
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

/* ==================== 1. 16-BIT PIXEL-STITCHED ACTIVE FEATURE TRAILS (1 DRAW CALL) ==================== */

export interface GpuActiveTrailsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uBorderColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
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
    float shipDay = aSegTiming.z;
    bool isSelected = abs(aSegMeta.y - uSelectedIdx) < 0.25;

    // Selected feature uses the dedicated sleek spotlight ribbon (never double-draw!)
    if (isSelected || uPlayheadDay < day1) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vAcross = 0.0;
      vDist = 0.0;
      vIsTrans = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float shipFade = 1.0;
    if (shipDay > -1e8) {
      float postShip = uPlayheadDay - (shipDay + 8.0);
      if (postShip > 30.0) {
        vAlpha = 0.0;
        vColor = vec3(0.0);
        vAcross = 0.0;
        vDist = 0.0;
        vIsTrans = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      shipFade = 1.0 - smoothstep(0.0, 30.0, postShip);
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
    float width = isTrans ? 0.36 : 0.22;
    vec2 perp = vec2(-diff.z, diff.x) / len;

    float along = position.x + 0.5;
    vec3 center = mix(aP1, p2, along);
    vec3 worldPos = center + vec3(perp.x * position.y * width, 0.0, perp.y * position.y * width);

    int stIdx = int(aSegMeta.x + 0.5);
    vColor = stageColor(stIdx);
    float baseAlpha = isTrans ? 0.72 : 0.36;
    if (uDimOthers > 0.5) baseAlpha *= 0.16;
    vAlpha = baseAlpha * shipFade;
    vAcross = position.y * 2.0; // [-1, 1] across ribbon width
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

    // Authentic 16-bit SNES / Mega Drive pixel-stitched trail:
    // Crisp dark edge outline + stepped pixel dashes so lines feel retro 16-bit, never glossy vector!
    float stitch = mod(floor(vDist * 1.45), 3.0);
    if (vIsTrans < 0.5 && stitch > 1.5) discard;

    float edge = abs(vAcross);
    bool isBorder = edge > 0.58;
    // Slight 16-bit two-tone pixel shimmer along crossovers
    float boost = (vIsTrans > 0.5 && stitch < 0.5) ? 1.18 : 1.0;
    vec3 col = isBorder ? uBorderColor : min(vec3(1.0), vColor * boost);
    float a = isBorder ? vAlpha * 0.72 : vAlpha;

    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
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

/* ==================== 2. 24x24 PIXEL-ART MICRO MACHINES BILLBOARD VEHICLES (1 DRAW CALL) ==================== */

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

    // Refined highlight scale (1.26x instead of clumsy bloated 1.65x!)
    float baseSz = 2.6 * spawnScale * (1.0 + fe.airborneFrac * 0.22) * (isSelected ? 1.26 : 1.0);
    float sx = baseSz * fe.squashX;
    float sy = baseSz * fe.squashY;

    float c = cos(fe.tiltRad);
    float s = sin(fe.tiltRad);
    vec2 local = vec2(position.x * sx, (position.y + 0.44) * sy);
    vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = fe.pos + camRight * rot.x + camUp * rot.y;

    float col = float(fe.stageIdx);
    float frame = mod(uAnimFrame + floor(aFeatMeta.x), 2.0);
    float vOff = frame < 0.5 ? 0.5 : 0.0;
    vUv = vec2((col + uv.x) / 6.0, vOff + uv.y * 0.5);

    vFlash = isSelected ? 0.1 : 0.0;
    vAlpha = (uDimOthers > 0.5 && !isSelected) ? 0.16 : 1.0;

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
    if (tex.a < 0.45) discard;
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

/* ==================== 3. WINDING OVERWORLD GROUND SHADOWS (1 DRAW CALL) ==================== */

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
    float rx = 2.0 * heightFactor * (isSelected ? 1.25 : 1.0);
    float rz = 1.2 * heightFactor * (isSelected ? 1.25 : 1.0);

    vec3 worldPos = vec3(fe.pos.x + position.x * rx, 0.08, fe.pos.z + position.y * rz);
    vUv = uv;
    vAlpha = (uDimOthers > 0.5 && !isSelected) ? 0.05 : (0.3 * heightFactor);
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
    gl_FragColor = vec4(0.05, 0.08, 0.14, vAlpha);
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
  attribute vec2 aArcSway;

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
    float fadeTail = 9.0;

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
    float swaySin = sin(smoothT * 3.14159265);
    float wx = mix(aArcFromTo.x, aArcFromTo.z, smoothT) + swaySin * aArcSway.x;
    float wz = mix(aArcFromTo.y, aArcFromTo.w, smoothT) + swaySin * aArcSway.y;
    float wy = 0.55 + swaySin * aArcTiming.z;

    float postAge = max(0.0, age - dur);
    float fadeOut = 1.0 - smoothstep(t * 4.0, fadeTail, postAge);
    float headBoost = smoothstep(max(0.0, flightFrac - 0.35), flightFrac, t);

    float sz = (0.54 + headBoost * 0.34) * (isSelected ? 1.25 : 1.0) * fadeOut;
    vec3 worldPos = position * sz + vec3(wx, wy, wz);

    int fromS = int(aArcMeta.x + 0.5);
    int toS = int(aArcMeta.y + 0.5);
    vColor = mix(stageColor(fromS), stageColor(toS), smoothstep(0.15, 0.85, t));
    vAlpha = (0.58 + headBoost * 0.36) * fadeOut;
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
  const aArcSway = new Float32Array(count * 2);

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
      aArcMeta[i4 + 3] = 0;

      aArcSway[idx * 2] = tr.swayX;
      aArcSway[idx * 2 + 1] = tr.swayZ;
      idx++;
    }
  }
  if (!nArcs) aArcTiming[0] = 1e9;

  geom.setAttribute("aArcFromTo", new THREE.InstancedBufferAttribute(aArcFromTo, 4));
  geom.setAttribute("aArcTiming", new THREE.InstancedBufferAttribute(aArcTiming, 4));
  geom.setAttribute("aArcMeta", new THREE.InstancedBufferAttribute(aArcMeta, 4));
  geom.setAttribute("aArcSway", new THREE.InstancedBufferAttribute(aArcSway, 2));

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

/* ==================== 5. 16-BIT CEL-SHADED STACKED INDIVIDUAL FEATURE BRICKS (1 DRAW CALL) ==================== */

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
  attribute vec4 aFlightSpec;   // x=launchDay, y=landDay, z=fromX, w=fromZ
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

    vec3 startPos = vec3(aFlightSpec.z, 0.9, aFlightSpec.w);
    vec3 endPos = aTargetPosYaw.xyz;
    vec3 pos = mix(startPos, endPos, t);
    float arcPeak = max(4.6, endPos.y + 3.0);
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
      sx *= 1.12;
      sy *= 1.12;
      sz *= 1.12;
    }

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
      vAlpha = 0.24;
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
    // Quantized 3-step 16-bit SNES cel shading + crisp top-left pixel bevel highlight!
    float shade = diff > 0.72 ? 1.15 : (diff > 0.42 ? 0.94 : 0.72);

    float bx = step(0.09, vUv.x) * step(vUv.x, 0.91);
    float by = step(0.12, vUv.y) * step(vUv.y, 0.88);
    float inner = bx * by;
    float hiRim = (step(0.09, vUv.x) * step(vUv.x, 0.22) + step(0.76, vUv.y) * step(vUv.y, 0.88)) * inner;

    vec3 face = vColor * shade + vec3(0.08) * clamp(hiRim, 0.0, 1.0);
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
    aFlightSpec[i4 + 2] = b.fromX;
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
    uBorderColor: { value: new THREE.Color(isNight ? 0x0b0f1a : 0x14532d) },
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

/* ==================== 6. 16x16 PIXEL-ART ACTIVITY POPUPS (1 DRAW CALL) ==================== */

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

    float sz = (isLgtm ? 1.9 : 1.4) * (1.0 - frac * 0.35) * (isSelected ? 1.3 : 1.0);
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

/* ==================== 7. 16-BIT SEASONAL OVERWORLD PROPS BILLBOARD INSTANCED MESH (1 DRAW CALL) ==================== */

export interface GpuOverworldPropsHandle {
  group: THREE.Group;
  uniforms: {
    uAtlas: { value: THREE.Texture };
  };
  dispose: () => void;
}

const PROPS_VERT_SHADER = /* glsl */ `
  attribute vec4 aPropSpec; // x=wx, y=wz, z=kind (0..5), w=scale

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    float sz = aPropSpec.w;
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 anchor = vec3(aPropSpec.x, 0.06, aPropSpec.y);
    vec3 worldPos = anchor + camRight * (position.x * sz) + camUp * ((position.y + 0.45) * sz);

    vUv = vec2((aPropSpec.z + uv.x) / 6.0, uv.y);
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
    float rx = aPropSpec.w * 0.65;
    float rz = aPropSpec.w * 0.36;
    vec3 worldPos = vec3(aPropSpec.x + position.x * rx, 0.05, aPropSpec.y + 0.3 + position.y * rz);
    vUv = uv;
    vAlpha = 0.24;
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
  const uniforms = { uAtlas: { value: atlas } };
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

/* ==================== 8. SLEEK CONTINUOUS 16-BIT SINGLE-FEATURE SPOTLIGHT RIBBON ==================== */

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
      // Delicate 16-bit dotted preview for the upcoming portion of the selected feature!
      float dotPat = mod(floor(vDist * 1.15), 2.0);
      if (dotPat > 0.5 || edge > 0.72) discard;
      vec3 col = edge > 0.45 ? uBorderColor : vColor;
      gl_FragColor = vec4(col, 0.52);
      #include <colorspace_fragment>
      return;
    }

    // Crisp 16-bit SNES glowing journey ribbon:
    // 1-px dark pixel outline + vivid stage color + gentle marching bright center pulse!
    if (edge > 0.7) {
      gl_FragColor = vec4(uBorderColor, 0.96);
      #include <colorspace_fragment>
      return;
    }

    float pulse = mod(floor(vDist * 1.2 - uTime * 3.4), 4.0);
    bool isCoreGlint = edge < 0.28 && pulse < 1.0;
    vec3 col = isCoreGlint ? mix(vColor, vec3(1.0, 0.98, 0.85), 0.78) : vColor;
    gl_FragColor = vec4(col, 0.98);
    #include <colorspace_fragment>
  }
`;

/** Builds a sleek, continuous flat pixel-outlined ribbon following the feature's EXACT curved journey. */
export function createGpuSpotlightRibbon(
  points: readonly SpotlightPathPoint[],
  isNight: boolean,
  playheadDay: number,
): GpuSpotlightRibbonHandle | null {
  if (points.length < 2) return null;

  const halfW = 0.34;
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

/* ==================== 9. EXACT OFFICIAL CHROMIUM DINO BILLBOARD + SHADOW ==================== */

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
