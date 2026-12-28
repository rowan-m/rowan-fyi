/**
 * GPU-offloaded SNES Mode 7 InstancedMesh shaders for Chromium Transit:
 *  - Camera-facing pixel-art billboard feature sprites (6 stages x 2 anim frames, 1 draw call)
 *  - Mode 7 ground shadows beneath every feature (1 draw call)
 *  - Sweeping parabolic dotted transition-arc trails across stage medians (1 draw call, zero future trails)
 *  - Super FX flat-shaded low-poly Milestone Shipped Bar-Chart towers with spring-bounce growth (1 draw call)
 *  - Pixel-art RPG activity icon popups (LGTM, blink-dev, GitHub, Gates — 1 draw call)
 *  - True-proportion SNES Chrome Dino billboard + shadow (2 tiny quads)
 */

import * as THREE from "three";
import { STAGE_LINES, STAGE_ORDER } from "./_data";
import {
  DINO_RAIL_Z,
  HALF_SPAN_X,
  LANE_SPREAD_Z,
  SHIP_SURGE_DAYS,
  STAGE_Z,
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

const SHARED_EVAL_GLSL = /* glsl */ `
  const float HALF_SPAN = ${HALF_SPAN_X.toFixed(1)};
  const float FULL_SPAN = ${WORLD_SPAN_X.toFixed(1)};
  const float SWITCH_D = ${SWITCH_DAYS.toFixed(2)};
  const float SHIP_D = ${SHIP_SURGE_DAYS.toFixed(2)};
  const float LANE_Z = ${LANE_SPREAD_Z.toFixed(2)};
  const float SHIPPED_Z = ${STAGE_Z.shipped.toFixed(1)};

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
    if (evalDay >= aTime45ShipLane.x) { activeIdx = 4; prevStage = curStage; curStage = int(aStage45Bar.x + 0.5); enteredDay = aTime45ShipLane.x; nextRaw = aTime45ShipLane.y; }
    if (evalDay >= aTime45ShipLane.y) { activeIdx = 5; prevStage = curStage; curStage = int(aStage45Bar.y + 0.5); enteredDay = aTime45ShipLane.y; nextRaw = 1e9; }

    float shipDay = aTime45ShipLane.z;
    float laneJitter = aTime45ShipLane.w;
    float barH = aStage45Bar.z;

    if (shipDay > -1e8 && evalDay >= shipDay) {
      float shipAge = evalDay - shipDay;
      if (shipAge > SHIP_D + 1.5 || shipDay < uStartDay) {
        return res;
      }
      float shipFrac = smoothstep(0.0, SHIP_D, shipAge);
      float stationX = dayToX(max(uStartDay, shipDay));
      float fromZ = stageToZ(prevStage) + laneJitter * LANE_Z;
      float wz = mix(fromZ, SHIPPED_Z, shipFrac);
      float peakY = max(6.5, barH + 2.8);
      float wy = 0.6 + sin(shipFrac * 3.14159265) * peakY + shipFrac * (barH * 0.45);
      res.visible = true;
      res.pos = vec3(stationX, wy, wz);
      res.stageIdx = shipFrac > 0.45 ? 5 : prevStage;
      res.airborneFrac = sin(shipFrac * 3.14159265);
      res.tiltRad = (0.5 - shipFrac) * 0.45;
      return res;
    }

    float nextDay = nextRaw < 1e8 ? nextRaw : (uEndDay + 45.0);
    bool stageChanged = activeIdx > 0 && prevStage != curStage;
    float switchAge = evalDay - enteredDay;
    float switchFrac = stageChanged ? smoothstep(0.0, SWITCH_D, switchAge) : 1.0;

    float segStart = max(uStartDay, enteredDay);
    float segEnd = max(segStart + 1.0, nextDay);
    float segFrac = clamp((evalDay - segStart) / (segEnd - segStart), 0.0, 1.0);
    float eased = 0.35 * segFrac + 0.65 * pow(segFrac, aFeatMeta.y);
    float xDay = mix(segStart, segEnd, eased);

    float fromZ = stageToZ(prevStage) + laneJitter * LANE_Z;
    float toZ = stageToZ(curStage) + laneJitter * LANE_Z;
    float wz = mix(fromZ, toZ, switchFrac);
    float laneSpan = abs(toZ - fromZ);
    float arcH = stageChanged ? min(10.8, 4.8 + laneSpan * 0.17) : 0.0;
    float arcSwayX = stageChanged ? sin(switchFrac * 3.14159265) * laneJitter * 2.2 : 0.0;
    float wx = dayToX(xDay) + arcSwayX;
    float wy = 0.55 + sin(switchFrac * 3.14159265) * arcH;

    // Tactile SNES squash-and-stretch on touchdown right after a stage jump
    if (stageChanged && switchAge >= SWITCH_D && switchAge < SWITCH_D + 3.8) {
      float bFrac = (switchAge - SWITCH_D) / 3.8;
      float b = sin(bFrac * 3.14159265) * (1.0 - bFrac);
      res.squashX = 1.0 + b * 0.28;
      res.squashY = 1.0 - b * 0.22;
    }

    res.visible = true;
    res.pos = vec3(wx, wy, wz);
    res.stageIdx = switchFrac > 0.35 ? curStage : prevStage;
    res.airborneFrac = stageChanged ? sin(switchFrac * 3.14159265) : 0.0;
    res.tiltRad = stageChanged && switchFrac < 0.99 ? (0.5 - switchFrac) * 0.42 : 0.0;
    return res;
  }
`;

function attachFeatureAttributes(geom: THREE.BufferGeometry, layout: TransitWorldLayout): void {
  const count = Math.max(1, layout.packed.length);
  const aTime0123 = new Float32Array(count * 4);
  const aTime45ShipLane = new Float32Array(count * 4);
  const aStage0123 = new Float32Array(count * 4);
  const aStage45Bar = new Float32Array(count * 3);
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

    const i3 = i * 3;
    aStage45Bar[i3] = p.stageIds[4];
    aStage45Bar[i3 + 1] = p.stageIds[5];
    aStage45Bar[i3 + 2] = p.barHeight;

    aFeatMeta[i * 2] = i;
    aFeatMeta[i * 2 + 1] = p.paceExp;
  }

  geom.setAttribute("aTime0123", new THREE.InstancedBufferAttribute(aTime0123, 4));
  geom.setAttribute("aTime45ShipLane", new THREE.InstancedBufferAttribute(aTime45ShipLane, 4));
  geom.setAttribute("aStage0123", new THREE.InstancedBufferAttribute(aStage0123, 4));
  geom.setAttribute("aStage45Bar", new THREE.InstancedBufferAttribute(aStage45Bar, 3));
  geom.setAttribute("aFeatMeta", new THREE.InstancedBufferAttribute(aFeatMeta, 2));
}

/* ==================== 1. SNES BILLBOARD FEATURE SPRITES (1 DRAW CALL) ==================== */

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
  attribute vec3 aStage45Bar;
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

  ${SHARED_EVAL_GLSL}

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

    // Crisp sprites on the road, gently enlarged during parabolic stage jumps (no washed-out fog!)
    float baseSz = 2.25 * spawnScale * (1.0 + fe.airborneFrac * 0.25) * (isSelected ? 1.65 : 1.0);
    float sx = baseSz * fe.squashX;
    float sy = baseSz * fe.squashY;

    // Rotate quad slightly in screen plane while arcing between tracks
    float c = cos(fe.tiltRad);
    float s = sin(fe.tiltRad);
    vec2 local = vec2(position.x * sx, (position.y + 0.48) * sy);
    vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    // Camera-facing billboard basis from viewMatrix
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = fe.pos + camRight * rot.x + camUp * rot.y;

    // Atlas UV: 6 cols (stages), 2 rows (frames)
    float col = float(fe.stageIdx);
    float frame = mod(uAnimFrame + floor(aFeatMeta.x), 2.0);
    // CanvasTexture flips Y by default: row 0 (top) is v in [0.5, 1.0], row 1 (bottom) is v in [0.0, 0.5]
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
    if (tex.a < 0.5) discard;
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

/* ==================== 2. MODE 7 GROUND SHADOWS (1 DRAW CALL) ==================== */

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
  attribute vec3 aStage45Bar;
  attribute vec2 aFeatMeta;

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec2 vUv;
  varying float vAlpha;

  ${SHARED_EVAL_GLSL}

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
    float rx = 2.1 * heightFactor * (isSelected ? 1.5 : 1.0);
    float rz = 1.25 * heightFactor * (isSelected ? 1.5 : 1.0);

    vec3 worldPos = vec3(fe.pos.x + position.x * rx, 0.09, fe.pos.z + position.y * rz);
    vUv = uv;
    vAlpha = (uDimOthers > 0.5 && !isSelected) ? 0.08 : (0.34 * heightFactor);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const SHADOW_FRAG_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    // Crisp quantized 16-bit pixel-oval shadow on the Mode 7 tarmac
    vec2 q = floor(vUv * 10.0) / 10.0 - 0.45;
    if (dot(q, q) > 0.21) discard;
    gl_FragColor = vec4(0.06, 0.08, 0.12, vAlpha);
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

/* ==================== 3. PARABOLIC STAGE-JUMP ARC TRAILS (1 DRAW CALL, ZERO FUTURE CLUTTER) ==================== */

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
  attribute vec4 aArcFromTo; // x=fromX, y=fromZ, z=toX, w=toZ
  attribute vec4 aArcTiming; // x=startDay, y=durationDays, z=peakY, w=beadT (0..1)
  attribute vec4 aArcMeta;   // x=fromStageIdx, y=toStageIdx, z=featureIdx, w=swayX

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
    float fadeTail = 12.0;

    // Never show future arcs; fade cleanly away 12 days after touchdown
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
    float wy = 0.65 + sin(smoothT * 3.14159265) * aArcTiming.z;

    // Fade from tail to head cleanly after touchdown
    float postAge = max(0.0, age - dur);
    float fadeOut = 1.0 - smoothstep(t * 4.5, fadeTail, postAge);
    float headBoost = smoothstep(max(0.0, flightFrac - 0.35), flightFrac, t);

    float sz = (0.72 + headBoost * 0.42) * (isSelected ? 1.4 : 1.0) * fadeOut;
    vec3 worldPos = position * sz + vec3(wx, wy, wz);

    int fromS = int(aArcMeta.x + 0.5);
    int toS = int(aArcMeta.y + 0.5);
    vColor = mix(stageColor(fromS), stageColor(toS), smoothstep(0.15, 0.85, t));
    vAlpha = (0.62 + headBoost * 0.34) * fadeOut;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const JUMP_ARC_FRAG_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.02) discard;
    gl_FragColor = vec4(vColor, vAlpha);
    #include <colorspace_fragment>
  }
`;

const ARC_BEADS_PER_JUMP = 12;

export function createGpuJumpArcsMesh(layout: TransitWorldLayout, isNight: boolean): GpuJumpArcsHandle {
  const nArcs = layout.transitions.length;
  const count = Math.max(1, nArcs * ARC_BEADS_PER_JUMP);
  const geom = new THREE.BoxGeometry(1, 1, 1);

  const aArcFromTo = new Float32Array(count * 4);
  const aArcTiming = new Float32Array(count * 4);
  const aArcMeta = new Float32Array(count * 4);

  let idx = 0;
  for (const tr of layout.transitions) {
    const packed = layout.packed[tr.featureIndex];
    const swayX = tr.toStageIdx === 5 ? 0 : (packed?.laneJitter ?? 0) * 2.2;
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
      aArcMeta[i4 + 3] = swayX;
      idx++;
    }
  }
  if (!nArcs) {
    aArcTiming[0] = 1e9;
  }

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
    fragmentShader: JUMP_ARC_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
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

/* ==================== 4. LOW-POLY SUPER FX MILESTONE BAR-CHART TOWERS (1 DRAW CALL) ==================== */

export interface GpuMilestoneBarsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uForceFull: { value: number };
    uBarColor: { value: THREE.Color };
    uBarExpressColor: { value: THREE.Color };
    uBorderColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const BARS_VERT_SHADER = /* glsl */ `
  attribute vec4 aBarSpec; // x=worldX, y=stableDay, z=targetH, w=barW
  attribute float aBarExpress;

  uniform float uPlayheadDay;
  uniform float uForceFull;
  uniform vec3 uBarColor;
  uniform vec3 uBarExpressColor;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vPulse;

  float easeOutBack(float t) {
    float c1 = 1.70158;
    float c3 = c1 + 1.0;
    float u = t - 1.0;
    return 1.0 + c3 * u * u * u + c1 * u * u;
  }

  void main() {
    float age = uPlayheadDay - aBarSpec.y;
    float grow = 0.0;
    float pulse = 0.0;
    if (uForceFull > 0.5) {
      grow = 1.0;
    } else if (age >= 0.0) {
      float t = clamp(age / 7.5, 0.0, 1.0);
      grow = easeOutBack(t);
      pulse = (1.0 - clamp(age / 9.0, 0.0, 1.0)) * 0.45;
    }

    float h = max(0.32, aBarSpec.z * grow);
    float w = aBarSpec.w;
    float d = 3.4;

    vec3 local = vec3(position.x * w, (position.y + 0.5) * h, position.z * d);
    vec3 worldPos = local + vec3(aBarSpec.x, 0.05, ${STAGE_Z.shipped.toFixed(1)});

    vNormal = normal;
    vUv = uv;
    vColor = aBarExpress > 0.5 ? uBarExpressColor : uBarColor;
    vPulse = pulse;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const BARS_FRAG_SHADER = /* glsl */ `
  uniform vec3 uBorderColor;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vPulse;

  void main() {
    // Crisp Super FX flat-shaded 3-tone faces + dark 16-bit edge outline
    vec3 n = normalize(vNormal);
    float shade = n.y > 0.5 ? 1.15 : (n.z > 0.5 ? 0.94 : 0.72);

    float edge = step(0.06, vUv.x) * step(vUv.x, 0.94) * step(0.05, vUv.y) * step(vUv.y, 0.95);
    // Subtle retro stepped horizontal graduation lines on column faces
    float band = (n.y < 0.5 && fract(vUv.y * 5.0) < 0.08) ? 0.86 : 1.0;

    vec3 faceCol = mix(vColor * shade * band, vec3(1.0), vPulse);
    vec3 finalCol = mix(uBorderColor, faceCol, edge);
    gl_FragColor = vec4(finalCol, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createGpuMilestoneBarsMesh(layout: TransitWorldLayout, isNight: boolean): GpuMilestoneBarsHandle {
  const count = Math.max(1, layout.stations.length);
  const geom = new THREE.BoxGeometry(1, 1, 1);

  const aBarSpec = new Float32Array(count * 4);
  const aBarExpress = new Float32Array(count);

  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const i4 = i * 4;
    aBarSpec[i4] = st.x;
    aBarSpec[i4 + 1] = st.milestone.stableDay;
    aBarSpec[i4 + 2] = st.barHeight;
    aBarSpec[i4 + 3] = st.barWidth;
    aBarExpress[i] = st.milestone.cadenceDays <= 16 && i > 0 ? 1 : 0;
  }
  if (!layout.stations.length) aBarSpec[1] = 1e9;

  geom.setAttribute("aBarSpec", new THREE.InstancedBufferAttribute(aBarSpec, 4));
  geom.setAttribute("aBarExpress", new THREE.InstancedBufferAttribute(aBarExpress, 1));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uForceFull: { value: 0 },
    uBarColor: { value: new THREE.Color(isNight ? 0x34d399 : 0x16a34a) },
    uBarExpressColor: { value: new THREE.Color(isNight ? 0x2dd4bf : 0x0d9488) },
    uBorderColor: { value: new THREE.Color(isNight ? 0x0f172a : 0x14532d) },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: BARS_VERT_SHADER,
    fragmentShader: BARS_FRAG_SHADER,
    uniforms,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 5. SNES PIXEL-ART ACTIVITY POPUPS (1 DRAW CALL) ==================== */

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
  attribute vec4 aMeta; // x=eventDay, y=iconCol, z=seed, w=featIdx

  uniform float uPlayheadDay;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  const float LIFE_DAYS = 9.0;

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
    float hopY = sin(frac * 3.14159265) * (isLgtm ? 5.2 : 3.8) + frac * 1.8;
    float driftX = sin(seed * 19.7) * frac * 1.4;
    float driftZ = cos(seed * 13.3) * frac * 1.1;

    float sz = (isLgtm ? 2.15 : 1.55) * (1.0 - frac * 0.35) * (isSelected ? 1.45 : 1.0);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 center = aOrigin + vec3(driftX, hopY, driftZ);
    vec3 worldPos = center + camRight * (position.x * sz) + camUp * (position.y * sz);

    vUv = vec2((aMeta.y + uv.x) / 4.0, uv.y);
    vAlpha = 1.0 - smoothstep(0.68, 1.0, frac);
    vFlash = isLgtm && frac < 0.25 ? 0.28 : 0.0;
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
      origins.push(pos.x, Math.max(1.2, pos.y + 1.0), pos.z);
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

/* ==================== 6. TRUE-PROPORTION CHROME DINO BILLBOARD + SHADOW ==================== */

export interface GpuDinoBillboardHandle {
  group: THREE.Group;
  uniforms: {
    uAtlas: { value: THREE.Texture };
    uDinoX: { value: number };
    uDinoY: { value: number };
    uFrame: { value: number };
  };
  dispose: () => void;
}

const DINO_BILLBOARD_VERT = /* glsl */ `
  uniform float uDinoX;
  uniform float uDinoY;
  uniform float uFrame;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vFlash;

  void main() {
    // True slim upright Chrome Dino proportions (24:26 cell ratio, zero perspective squash!)
    float w = 4.6;
    float h = 5.0;
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 anchor = vec3(uDinoX, uDinoY + 0.12, ${DINO_RAIL_Z.toFixed(1)});
    vec3 worldPos = anchor + camRight * (position.x * w) + camUp * ((position.y + 0.5) * h);

    vUv = vec2((uFrame + uv.x) / 6.0, uv.y);
    vAlpha = 1.0;
    vFlash = 0.0;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const DINO_SHADOW_VERT = /* glsl */ `
  uniform float uDinoX;
  uniform float uDinoY;

  varying vec2 vUv;
  varying float vAlpha;

  void main() {
    float s = clamp(1.0 - uDinoY * 0.055, 0.35, 1.0);
    vec3 worldPos = vec3(uDinoX + position.x * 3.4 * s, 0.1, ${DINO_RAIL_Z.toFixed(1)} + position.y * 1.8 * s);
    vUv = uv;
    vAlpha = 0.38 * s;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuDinoBillboardMesh(atlas: THREE.Texture): GpuDinoBillboardHandle {
  const uniforms = {
    uAtlas: { value: atlas },
    uDinoX: { value: -HALF_SPAN_X },
    uDinoY: { value: 0 },
    uFrame: { value: 0 },
  };

  const geom = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.ShaderMaterial({
    vertexShader: DINO_BILLBOARD_VERT,
    fragmentShader: SPRITE_FRAG_SHADER,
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
