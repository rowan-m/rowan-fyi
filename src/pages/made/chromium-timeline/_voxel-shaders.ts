/**
 * GPU-offloaded InstancedMesh shaders and buffer builders for Chromium Transit.
 * All per-frame motion (604 voxel trains, 12k+ bubbling event cubes, adoption towers,
 * and the running/jumping Voxel Chrome Dino) evaluates on the GPU from a single `uPlayheadDay` uniform.
 */

import * as THREE from "three";
import { EVENT_VISUALS, STAGE_LINES, STAGE_ORDER } from "./_data";
import {
  DINO_RAIL_Z,
  HALF_SPAN_X,
  LANE_SPREAD_Z,
  STAGE_Z,
  STAGE_Z_ARRAY,
  SWITCH_DAYS,
  WORLD_SPAN_X,
  evaluateTrainWorldPos,
  type TransitWorldLayout,
} from "./_transit-layout";
import type { EventType } from "./_types";

const EVENT_TYPE_IDX: Record<EventType, number> = {
  lgtm: 0,
  gate_review: 1,
  blink_dev: 2,
  github_issue: 3,
  github_comment: 4,
};

/** Flat 3-tone architectural voxel lighting shared across all custom shaders (sRGB color-managed, crisp matte blocks). */
const VOXEL_FRAG_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.01) discard;
    vec3 n = normalize(vNormal);
    // Top face brightest, front/left mid, right/bottom cool shaded — authentic voxel diorama feel
    vec3 lightDir = normalize(vec3(-0.35, 0.88, 0.42));
    float diff = dot(n, lightDir) * 0.5 + 0.5;
    float shade = mix(0.62, 1.12, smoothstep(0.15, 0.92, diff));
    gl_FragColor = vec4(vColor * shade, vAlpha);
    #include <colorspace_fragment>
  }
`;

export function buildStageColorUniforms(isNight: boolean): THREE.Color[] {
  return STAGE_ORDER.map((k) => new THREE.Color(isNight ? STAGE_LINES[k].hexNight : STAGE_LINES[k].hexDay));
}

export function buildEventColorUniforms(isNight: boolean): THREE.Color[] {
  const order: EventType[] = ["lgtm", "gate_review", "blink_dev", "github_issue", "github_comment"];
  return order.map((k) => new THREE.Color(isNight ? EVENT_VISUALS[k].hexNight : EVENT_VISUALS[k].hexDay));
}

export interface GpuTrainsHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uDimColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const SHARED_TRAIN_EVAL_GLSL = /* glsl */ `
  const float HALF_SPAN = ${HALF_SPAN_X.toFixed(1)};
  const float FULL_SPAN = ${WORLD_SPAN_X.toFixed(1)};
  const float SWITCH_D = ${SWITCH_DAYS.toFixed(2)};
  const float LANE_Z = ${LANE_SPREAD_Z.toFixed(2)};

  float stageToZ(int idx) {
    if (idx == 0) return ${STAGE_Z_ARRAY[0].toFixed(1)};
    if (idx == 1) return ${STAGE_Z_ARRAY[1].toFixed(1)};
    if (idx == 2) return ${STAGE_Z_ARRAY[2].toFixed(1)};
    if (idx == 3) return ${STAGE_Z_ARRAY[3].toFixed(1)};
    if (idx == 4) return ${STAGE_Z_ARRAY[4].toFixed(1)};
    return ${STAGE_Z_ARRAY[5].toFixed(1)};
  }

  vec3 stageToColor(int idx) {
    if (idx == 0) return uStageColors[0];
    if (idx == 1) return uStageColors[1];
    if (idx == 2) return uStageColors[2];
    if (idx == 3) return uStageColors[3];
    if (idx == 4) return uStageColors[4];
    return uStageColors[5];
  }

  float dayToX(float d) {
    float span = max(1.0, uEndDay - uStartDay);
    return -HALF_SPAN + ((d - uStartDay) / span) * FULL_SPAN;
  }

  struct TrainEval {
    bool visible;
    vec3 pos;
    vec3 col;
    bool shippedNow;
    float shipSurgeFrac;
  };

  TrainEval evalTrainAtDay(float evalDay) {
    TrainEval res;
    res.visible = false;
    res.pos = vec3(0.0);
    res.col = vec3(0.0);
    res.shippedNow = false;
    res.shipSurgeFrac = 0.0;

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
    if (evalDay >= aTime45ShipLane.x) { activeIdx = 4; prevStage = curStage; curStage = int(aStage45Dock.x + 0.5); enteredDay = aTime45ShipLane.x; nextRaw = aTime45ShipLane.y; }
    if (evalDay >= aTime45ShipLane.y) { activeIdx = 5; prevStage = curStage; curStage = int(aStage45Dock.y + 0.5); enteredDay = aTime45ShipLane.y; nextRaw = 1e9; }

    float nextDay = nextRaw < 1e8 ? nextRaw : (uEndDay + 45.0);
    float switchFrac = activeIdx > 0 ? smoothstep(0.0, SWITCH_D, evalDay - enteredDay) : 1.0;
    float shipDay = aTime45ShipLane.z;
    float laneJitter = aTime45ShipLane.w;
    bool isShippedNow = shipDay > -1e8 && evalDay >= shipDay;
    float shipSurgeFrac = isShippedNow ? smoothstep(0.0, SWITCH_D, evalDay - shipDay) : 0.0;

    float segStart = max(uStartDay, enteredDay);
    float segEnd = max(segStart + 1.0, nextDay);
    float segFrac = clamp((evalDay - segStart) / (segEnd - segStart), 0.0, 1.0);
    float xDay = mix(segStart, segEnd, pow(segFrac, aFeatMeta.y));

    float wx = dayToX(xDay);
    float wz = mix(stageToZ(prevStage), stageToZ(curStage), switchFrac) + laneJitter * LANE_Z;
    float hop = (activeIdx > 0 && prevStage != curStage) ? sin(switchFrac * 3.14159265) * 2.4 : 0.0;
    float wy = 0.72 + hop;

    if (isShippedNow) {
      float stationX = dayToX(max(uStartDay, shipDay));
      float targetX = stationX + aStage45Dock.z;
      float targetZ = ${STAGE_Z_ARRAY[5].toFixed(1)} + aStage45Dock.w;
      float fromZ = stageToZ(prevStage) + laneJitter * LANE_Z;
      wx = mix(stationX, targetX, shipSurgeFrac);
      wz = mix(fromZ, targetZ, shipSurgeFrac);
      wy = 0.72 + sin(shipSurgeFrac * 3.14159265) * 3.1;
    }

    res.visible = true;
    res.pos = vec3(wx, wy, wz);
    res.col = mix(stageToColor(prevStage), stageToColor(curStage), switchFrac);
    res.shippedNow = isShippedNow;
    res.shipSurgeFrac = shipSurgeFrac;
    return res;
  }
`;

const TRAINS_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec4 aStage45Dock;
  attribute vec2 aFeatMeta; // x=featIdx, y=paceExp

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform vec3 uStageColors[6];
  uniform vec3 uDimColor;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  ${SHARED_TRAIN_EVAL_GLSL}

  void main() {
    TrainEval tr = evalTrainAtDay(uPlayheadDay);
    if (!tr.visible) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float spawnScale = smoothstep(0.0, 2.0, uPlayheadDay - aTime0123.x);
    bool isSelected = abs(aFeatMeta.x - uSelectedIdx) < 0.25;
    bool docked = tr.shippedNow && tr.shipSurgeFrac > 0.98;
    float scaleMul = isSelected ? 1.65 : (docked ? 0.92 : 1.0);
    // Elongate moving voxel trains slightly along X so they read unmistakably as miniature trains/ants!
    vec3 localScale = vec3(docked ? 0.88 : 1.55, 0.95, 0.92) * scaleMul * spawnScale;

    vec3 worldPos = position * localScale + tr.pos;
    vNormal = normal;

    if (uDimOthers > 0.5 && !isSelected) {
      vColor = mix(tr.col, uDimColor, 0.78);
      vAlpha = 0.32;
    } else {
      vColor = tr.col;
      vAlpha = 1.0;
    }

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuTrainsMesh(layout: TransitWorldLayout, isNight: boolean): GpuTrainsHandle {
  const count = Math.max(1, layout.packed.length);
  const geom = new THREE.BoxGeometry(1.0, 0.82, 0.86);

  const aTime0123 = new Float32Array(count * 4);
  const aTime45ShipLane = new Float32Array(count * 4);
  const aStage0123 = new Float32Array(count * 4);
  const aStage45Dock = new Float32Array(count * 4);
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

    aStage45Dock[i4] = p.stageIds[4];
    aStage45Dock[i4 + 1] = p.stageIds[5];
    aStage45Dock[i4 + 2] = p.dockOffsetX;
    aStage45Dock[i4 + 3] = p.dockOffsetZ;

    aFeatMeta[i * 2] = i;
    aFeatMeta[i * 2 + 1] = p.paceExp;
  }

  geom.setAttribute("aTime0123", new THREE.InstancedBufferAttribute(aTime0123, 4));
  geom.setAttribute("aTime45ShipLane", new THREE.InstancedBufferAttribute(aTime45ShipLane, 4));
  geom.setAttribute("aStage0123", new THREE.InstancedBufferAttribute(aStage0123, 4));
  geom.setAttribute("aStage45Dock", new THREE.InstancedBufferAttribute(aStage45Dock, 4));
  geom.setAttribute("aFeatMeta", new THREE.InstancedBufferAttribute(aFeatMeta, 2));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStartDay: { value: layout.startDay },
    uEndDay: { value: layout.endDay },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uDimColor: { value: new THREE.Color(isNight ? 0x3b3d42 : 0xd8d8d8) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: TRAINS_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
    transparent: true,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 1-DRAW-CALL GPU FADING WAKE TRAILS (ZERO FUTURE CLUTTER) ==================== */

const WAKES_VERT_SHADER = /* glsl */ `
  attribute vec4 aTime0123;
  attribute vec4 aTime45ShipLane;
  attribute vec4 aStage0123;
  attribute vec4 aStage45Dock;
  attribute vec2 aFeatMeta;
  attribute vec3 aWakeSpec; // x=lagDays, y=scale, z=alpha

  uniform float uPlayheadDay;
  uniform float uStartDay;
  uniform float uEndDay;
  uniform vec3 uStageColors[6];
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  ${SHARED_TRAIN_EVAL_GLSL}

  void main() {
    float shipDay = aTime45ShipLane.z;
    bool settledDocked = shipDay > -1e8 && uPlayheadDay > shipDay + SWITCH_D + aWakeSpec.x + 1.0;
    bool isSelected = abs(aFeatMeta.x - uSelectedIdx) < 0.25;
    if (settledDocked || (uDimOthers > 0.5 && !isSelected)) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float evalDay = uPlayheadDay - aWakeSpec.x;
    TrainEval tr = evalTrainAtDay(evalDay);
    if (!tr.visible) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float sz = aWakeSpec.y * (isSelected ? 1.4 : 1.0);
    vec3 worldPos = position * vec3(sz * 1.15, sz * 0.75, sz * 0.75) + tr.pos;
    vNormal = normal;
    vColor = tr.col;
    vAlpha = aWakeSpec.z;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export interface GpuWakesHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uStartDay: { value: number };
    uEndDay: { value: number };
    uStageColors: { value: THREE.Color[] };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const WAKE_BEADS: readonly [number, number, number][] = [
  [2.8, 0.7, 0.48],
  [6.0, 0.5, 0.3],
  [9.5, 0.34, 0.16],
];

export function createGpuWakesMesh(layout: TransitWorldLayout, isNight: boolean): GpuWakesHandle {
  const nFeat = layout.packed.length;
  const count = Math.max(1, nFeat * WAKE_BEADS.length);
  const geom = new THREE.BoxGeometry(1, 1, 1);

  const aTime0123 = new Float32Array(count * 4);
  const aTime45ShipLane = new Float32Array(count * 4);
  const aStage0123 = new Float32Array(count * 4);
  const aStage45Dock = new Float32Array(count * 4);
  const aFeatMeta = new Float32Array(count * 2);
  const aWakeSpec = new Float32Array(count * 3);

  let idx = 0;
  for (let i = 0; i < nFeat; i++) {
    const p = layout.packed[i];
    for (const [lagDays, sc, alpha] of WAKE_BEADS) {
      const i4 = idx * 4;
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

      aStage45Dock[i4] = p.stageIds[4];
      aStage45Dock[i4 + 1] = p.stageIds[5];
      aStage45Dock[i4 + 2] = p.dockOffsetX;
      aStage45Dock[i4 + 3] = p.dockOffsetZ;

      aFeatMeta[idx * 2] = i;
      aFeatMeta[idx * 2 + 1] = p.paceExp;

      const i3 = idx * 3;
      aWakeSpec[i3] = lagDays;
      aWakeSpec[i3 + 1] = sc;
      aWakeSpec[i3 + 2] = alpha;
      idx++;
    }
  }

  geom.setAttribute("aTime0123", new THREE.InstancedBufferAttribute(aTime0123, 4));
  geom.setAttribute("aTime45ShipLane", new THREE.InstancedBufferAttribute(aTime45ShipLane, 4));
  geom.setAttribute("aStage0123", new THREE.InstancedBufferAttribute(aStage0123, 4));
  geom.setAttribute("aStage45Dock", new THREE.InstancedBufferAttribute(aStage45Dock, 4));
  geom.setAttribute("aFeatMeta", new THREE.InstancedBufferAttribute(aFeatMeta, 2));
  geom.setAttribute("aWakeSpec", new THREE.InstancedBufferAttribute(aWakeSpec, 3));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uStartDay: { value: layout.startDay },
    uEndDay: { value: layout.endDay },
    uStageColors: { value: buildStageColorUniforms(isNight) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: WAKES_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 1-DRAW-CALL GPU MILESTONE RELEASE PULSE ==================== */

export interface GpuStationPulseHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uPulseColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const PULSE_VERT_SHADER = /* glsl */ `
  attribute vec4 aStation; // x=worldX, y=stationDay, z=platW, w=shippedCount

  uniform float uPlayheadDay;
  uniform vec3 uPulseColor;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  void main() {
    float age = uPlayheadDay - aStation.y;
    if (age < -0.5 || age > 9.0 || aStation.w < 0.5) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float frac = clamp((age + 0.5) / 9.5, 0.0, 1.0);
    float expand = 1.0 + frac * 0.55;
    float riseY = 0.35 + sin(frac * 3.14159265) * 1.4;
    vec3 local = vec3(position.x * aStation.z * expand, position.y * 0.45, position.z * 7.6 * expand);
    vec3 worldPos = local + vec3(aStation.x, riseY, ${STAGE_Z.shipped.toFixed(1)});

    vNormal = normal;
    vColor = uPulseColor;
    vAlpha = (1.0 - frac) * 0.42;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuStationPulseMesh(layout: TransitWorldLayout, isNight: boolean): GpuStationPulseHandle {
  const count = Math.max(1, layout.stations.length);
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const aStation = new Float32Array(count * 4);

  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const i4 = i * 4;
    aStation[i4] = st.x;
    aStation[i4 + 1] = st.milestone.stableDay;
    aStation[i4 + 2] = st.milestone.cadenceDays <= 16 ? 4.4 : 5.6;
    aStation[i4 + 3] = st.shippedFeatures.length;
  }
  if (!layout.stations.length) aStation[1] = 1e9;

  geom.setAttribute("aStation", new THREE.InstancedBufferAttribute(aStation, 4));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uPulseColor: { value: new THREE.Color(isNight ? 0x34d399 : 0x00782a) },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: PULSE_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

export interface GpuBubblesHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uEventColors: { value: THREE.Color[] };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const BUBBLES_VERT_SHADER = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec4 aMeta; // x=eventDay, y=typeIdx, z=seed, w=featIdx

  uniform float uPlayheadDay;
  uniform vec3 uEventColors[5];
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  const float LIFE_DAYS = 8.5;

  vec3 eventColor(int idx) {
    if (idx == 0) return uEventColors[0];
    if (idx == 1) return uEventColors[1];
    if (idx == 2) return uEventColors[2];
    if (idx == 3) return uEventColors[3];
    return uEventColors[4];
  }

  void main() {
    float age = uPlayheadDay - aMeta.x;
    if (age < 0.0 || age > LIFE_DAYS) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    int ty = int(aMeta.y + 0.5);
    bool isSelected = abs(aMeta.w - uSelectedIdx) < 0.25;
    if (uDimOthers > 0.5 && !isSelected && ty != 0) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float frac = age / LIFE_DAYS;
    float seed = aMeta.z;
    float heightBoost = ty == 0 ? 5.8 : 4.1;
    float hopY = sin(frac * 3.14159265) * heightBoost + frac * 1.6;
    float driftX = sin(seed * 19.7) * frac * 1.4;
    float driftZ = cos(seed * 13.3) * frac * 1.4;

    // Pop up crisp then shrink cleanly
    float sz = (ty == 0 ? 0.82 : 0.56) * (1.0 - frac * 0.58) * (isSelected ? 1.45 : 1.0);
    vec3 worldPos = position * sz + aOrigin + vec3(driftX, hopY, driftZ);

    vNormal = normal;
    vColor = eventColor(ty);
    vAlpha = 1.0 - smoothstep(0.65, 1.0, frac);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuBubblesMesh(layout: TransitWorldLayout, isNight: boolean): GpuBubblesHandle {
  const origins: number[] = [];
  const metas: number[] = [];
  const MAX_GPU_EVENTS = 14000;

  for (const p of layout.packed) {
    for (const ev of p.feature.events) {
      if (ev.day < layout.startDay || ev.day > layout.endDay) continue;
      const pos = evaluateTrainWorldPos(p, ev.day, layout.startDay, layout.endDay);
      if (!pos.visible) continue;
      origins.push(pos.x, pos.y + 0.6, pos.z);
      const seed = ((p.feature.id * 31 + Math.round(ev.day * 7)) % 997) / 997;
      metas.push(ev.day, EVENT_TYPE_IDX[ev.type], seed, p.index);
      if (origins.length / 3 >= MAX_GPU_EVENTS) break;
    }
    if (origins.length / 3 >= MAX_GPU_EVENTS) break;
  }

  const count = Math.max(1, origins.length / 3);
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const originArr = origins.length ? new Float32Array(origins) : new Float32Array([0, -100, 0]);
  const metaArr = metas.length ? new Float32Array(metas) : new Float32Array([1e9, 0, 0, -1]);

  geom.setAttribute("aOrigin", new THREE.InstancedBufferAttribute(originArr, 3));
  geom.setAttribute("aMeta", new THREE.InstancedBufferAttribute(metaArr, 4));

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uEventColors: { value: buildEventColorUniforms(isNight) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: BUBBLES_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

export interface GpuAdoptionHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uPlayheadDay: { value: number };
    uTowerColor: { value: THREE.Color };
    uDimColor: { value: THREE.Color };
    uSelectedIdx: { value: number };
    uDimOthers: { value: number };
  };
  dispose: () => void;
}

const ADOPTION_VERT_SHADER = /* glsl */ `
  attribute vec3 aBasePos;
  attribute vec4 aAdoptMeta; // x=startDay, y=peakDay, z=maxHeight, w=featIdx

  uniform float uPlayheadDay;
  uniform vec3 uTowerColor;
  uniform vec3 uDimColor;
  uniform float uSelectedIdx;
  uniform float uDimOthers;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  void main() {
    if (uPlayheadDay < aAdoptMeta.x) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float grow = smoothstep(aAdoptMeta.x, max(aAdoptMeta.x + 10.0, aAdoptMeta.y), uPlayheadDay);
    float h = max(0.3, aAdoptMeta.z * grow);
    bool isSelected = abs(aAdoptMeta.w - uSelectedIdx) < 0.25;
    float w = isSelected ? 0.95 : 0.62;

    vec3 local = vec3(position.x * w, (position.y + 0.5) * h, position.z * w);
    vec3 worldPos = local + aBasePos;

    vNormal = normal;
    if (uDimOthers > 0.5 && !isSelected) {
      vColor = uDimColor;
      vAlpha = 0.25;
    } else {
      vColor = uTowerColor;
      vAlpha = 0.92;
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuAdoptionMesh(layout: TransitWorldLayout, isNight: boolean): GpuAdoptionHandle {
  const basePos: number[] = [];
  const metas: number[] = [];

  for (const p of layout.packed) {
    const ad = p.feature.adoption;
    if (!ad || !ad.pts.length || p.shipDay < -1e8) continue;
    const dockPos = evaluateTrainWorldPos(p, p.shipDay + 20, layout.startDay, layout.endDay);
    const maxH = Math.max(1.2, Math.min(11.5, Math.log10(1 + ad.peakPct * 80) * 5.2));
    const startAdopt = Math.max(p.shipDay + 2, ad.pts[0].day);
    const peakAdopt = Math.max(startAdopt + 14, ad.pts[ad.pts.length - 1].day);

    basePos.push(dockPos.x, 1.05, dockPos.z);
    metas.push(startAdopt, peakAdopt, maxH, p.index);
  }

  const count = Math.max(1, basePos.length / 3);
  const geom = new THREE.BoxGeometry(1, 1, 1);
  geom.setAttribute(
    "aBasePos",
    new THREE.InstancedBufferAttribute(basePos.length ? new Float32Array(basePos) : new Float32Array([0, -100, 0]), 3),
  );
  geom.setAttribute(
    "aAdoptMeta",
    new THREE.InstancedBufferAttribute(metas.length ? new Float32Array(metas) : new Float32Array([1e9, 1e9, 0, -1]), 4),
  );

  const uniforms = {
    uPlayheadDay: { value: layout.startDay },
    uTowerColor: { value: new THREE.Color(isNight ? 0x6ee7b7 : 0x22c55e) },
    uDimColor: { value: new THREE.Color(isNight ? 0x3b3d42 : 0xd8d8d8) },
    uSelectedIdx: { value: -1 },
    uDimOthers: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: ADOPTION_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
    transparent: true,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}

/* ==================== 3D VOXEL CHROME DINO RUNNER (1 GPU DRAW CALL) ==================== */

const DINO_UPPER: readonly string[] = [
  "..........########..",
  ".........##########.",
  ".........##.#######.",
  ".........##########.",
  ".........##########.",
  ".........#####......",
  ".........#########..",
  "........######......",
  "#......#######......",
  "#.....#########.....",
  "##...###########.##.",
  "###.############..#.",
  "################....",
  ".###############....",
  "..#############.....",
  "...###########......",
  "....#########.......",
];

const DINO_LEGS_BY_POSE: readonly { partId: number; rows: readonly string[] }[] = [
  { partId: 1, rows: [".....###..###.......", ".....##....##.......", ".....##....##.......", ".....###...###......"] },
  { partId: 2, rows: [".....###..###.......", ".....##....###......", ".....##.............", ".....###............"] },
  { partId: 3, rows: [".....###..###.......", ".....###...##.......", "...........##.......", "...........###......"] },
];

export interface GpuDinoHandle {
  mesh: THREE.InstancedMesh;
  uniforms: {
    uDinoX: { value: number };
    uDinoJumpY: { value: number };
    uPoseId: { value: number };
    uDinoColor: { value: THREE.Color };
  };
  dispose: () => void;
}

const DINO_VERT_SHADER = /* glsl */ `
  attribute vec3 aVoxelPos;
  attribute float aPartId;

  uniform float uDinoX;
  uniform float uDinoJumpY;
  uniform float uPoseId; // 1=idle/jump, 2=stepA, 3=stepB
  uniform vec3 uDinoColor;

  varying vec3 vColor;
  varying vec3 vNormal;
  varying float vAlpha;

  void main() {
    bool visible = aPartId < 0.5 || abs(aPartId - uPoseId) < 0.25;
    if (!visible) {
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vNormal = normal;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float vox = 0.34;
    vec3 worldPos = position * vox + aVoxelPos * vox + vec3(uDinoX, uDinoJumpY + 0.2, ${DINO_RAIL_Z.toFixed(1)});
    vNormal = normal;
    vColor = uDinoColor;
    vAlpha = 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export function createGpuDinoMesh(isNight: boolean): GpuDinoHandle {
  const positions: number[] = [];
  const partIds: number[] = [];
  const totalRows = DINO_UPPER.length + 4;

  const pushGrid = (rows: readonly string[], rowOffset: number, partId: number) => {
    for (let r = 0; r < rows.length; r++) {
      const line = rows[r];
      const y = totalRows - 1 - (rowOffset + r);
      for (let c = 0; c < line.length; c++) {
        if (line.charCodeAt(c) === 35) {
          // Extrude 2 voxels deep along Z for true chunky 3D voxel silhouette
          const x = c - 10;
          positions.push(x, y, -0.5, x, y, 0.5);
          partIds.push(partId, partId);
        }
      }
    }
  };

  pushGrid(DINO_UPPER, 0, 0);
  for (const pose of DINO_LEGS_BY_POSE) {
    pushGrid(pose.rows, DINO_UPPER.length, pose.partId);
  }

  const count = partIds.length;
  const geom = new THREE.BoxGeometry(1, 1, 1);
  geom.setAttribute("aVoxelPos", new THREE.InstancedBufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute("aPartId", new THREE.InstancedBufferAttribute(new Float32Array(partIds), 1));

  const uniforms = {
    uDinoX: { value: -HALF_SPAN_X },
    uDinoJumpY: { value: 0 },
    uPoseId: { value: 1 },
    uDinoColor: { value: new THREE.Color(isNight ? 0xe8eaed : 0x535353) },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: DINO_VERT_SHADER,
    fragmentShader: VOXEL_FRAG_SHADER,
    uniforms,
  });

  const mesh = new THREE.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  return {
    mesh,
    uniforms,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}
