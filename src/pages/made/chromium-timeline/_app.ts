/**
 * Thin coordinator wiring the quantified loader, GPU-offloaded SNES Mode 7 scene,
 * zero-thrash playback HUD updates, visibilitychange pausing, prefers-reduced-motion,
 * pointer hit-testing, and the hidden Chrome Dino Bar-Chart Jumper mini-game.
 */

import {
  dayOffsetToMs,
  formatNiceDate,
  getMilestoneAtTime,
  getStageAtTime,
  loadTimelineProgressive,
  msToDayOffset,
  parseMs,
  readUrlState,
  sliceDataset,
  writeUrlState,
} from "./_data";
import { DinoBarGame } from "./_dino-game";
import { createTransitShell, mountQuantifiedLoader, type TransitShellHandle } from "./_panels";
import { RetroSfx } from "./_snes-assets";
import { DINO_LAG_DAYS, buildTransitWorldLayout, type TransitWorldLayout } from "./_transit-layout";
import { VoxelTransitScene } from "./_voxel-scene";
import type { DatasetSlice, Feature, StageKey, TimelineDataset } from "./_types";

const SPEEDS = [0.5, 1, 2, 4] as const;
const DURATION_SEC = 42;

interface CoordinatorState {
  data: TimelineDataset;
  scene: VoxelTransitScene;
  shell: TransitShellHandle;
  game: DinoBarGame;
  sfx: RetroSfx;
  startDate: string;
  endDate: string;
  category: string;
  slice: DatasetSlice;
  layout: TransitWorldLayout;
  isNight: boolean;

  playing: boolean;
  speedIdx: number;
  playheadDay: number;
  lastHudDay: number;
  elapsedSec: number;

  selectedFeature: Feature | null;
  hoveredFeature: Feature | null;
  previewFeature: Feature | null;
}

function updateHudIfDayChanged(s: CoordinatorState, force = false): void {
  const dayInt = Math.floor(s.playheadDay);
  if (!force && dayInt === s.lastHudDay) return;
  s.lastHudDay = dayInt;

  const tMs = dayOffsetToMs(s.data.baseMs, Math.min(s.slice.endDay, s.playheadDay));
  const span = Math.max(1, s.slice.endDay - s.slice.startDay);
  const frac = Math.max(0, Math.min(1, (s.playheadDay - s.slice.startDay) / span));

  s.shell.playBtn.textContent = s.playing ? "⏸ Pause" : "▶ Play";
  s.shell.scrubber.value = String(Math.round(frac * 1000));

  const m = getMilestoneAtTime(s.slice.milestones, tMs);
  const mLabel = m ? `M${m.mstone}` : "—";
  const mPrefix = m ? `M${m.mstone} · ` : "";
  s.shell.playheadReadout.textContent = `${mPrefix}${formatNiceDate(tMs)}`;

  const counts: Record<StageKey, number> = {
    incubating: 0,
    prototype: 0,
    origin_trial: 0,
    shipping: 0,
    approved: 0,
    shipped: 0,
  };
  for (const f of s.slice.features) {
    const st = getStageAtTime(f, tMs);
    if (st) counts[st]++;
  }
  s.shell.setStageCounts(counts);
  if (!s.game.active) {
    s.shell.setScoreboard(counts.shipped, counts.approved, s.slice.features.length, mLabel);
  }
}

function refreshSpotlight(s: CoordinatorState): void {
  const spot = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;
  s.scene.setSpotlight(spot ? spot.id : null);
}

function startDinoMiniGame(s: CoordinatorState): void {
  s.selectedFeature = null;
  s.hoveredFeature = null;
  s.previewFeature = null;
  s.shell.hideTooltip(true);
  s.shell.closeDrawer();
  refreshSpotlight(s);

  s.playheadDay = s.game.start(s.playheadDay, s.slice.startDay);
  s.scene.setDinoGameMode(true);
  s.sfx.play("start");
  s.shell.updateDinoGameHud(s.game.snapshot(s.playheadDay, s.slice.startDay, s.slice.endDay, null));
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true, { y: 0, ducking: false, bonked: false });
}

function exitDinoMiniGame(s: CoordinatorState): void {
  if (!s.game.active) return;
  s.game.exit();
  s.scene.setDinoGameMode(false);
  s.shell.updateDinoGameHud(s.game.snapshot(s.playheadDay, s.slice.startDay, s.slice.endDay, null));
  updateHudIfDayChanged(s, true);
}

function bindPointerInteractions(s: CoordinatorState): void {
  const dom = s.scene.domElement;
  let downX = 0;
  let downY = 0;
  let moved = false;

  dom.addEventListener("pointerdown", (ev) => {
    downX = ev.clientX;
    downY = ev.clientY;
    moved = false;
    if (s.game.active) {
      if (s.game.gameOver) startDinoMiniGame(s);
      else s.game.requestJump();
    }
  });

  dom.addEventListener("pointermove", (ev) => {
    if (s.game.active) return;
    if (ev.buttons > 0) {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) moved = true;
      return;
    }

    const picked = s.scene.pickAtClientCoords(ev.clientX, ev.clientY);
    dom.classList.toggle("pointer", Boolean(picked.dino || picked.feature || picked.station));

    if (picked.dino) {
      if (s.hoveredFeature) {
        s.hoveredFeature = null;
        refreshSpotlight(s);
      }
      s.shell.showDinoHintTooltip(ev.clientX, ev.clientY);
      return;
    }

    if (picked.feature?.id !== s.hoveredFeature?.id) {
      s.hoveredFeature = picked.feature;
      refreshSpotlight(s);
    }

    if (picked.feature) {
      s.shell.showTooltip(picked.feature, ev.clientX, ev.clientY);
    } else {
      s.shell.hideTooltip();
    }
  });

  dom.addEventListener("pointerup", (ev) => {
    if (s.game.active || moved || ev.button !== 0) return;
    const picked = s.scene.pickAtClientCoords(ev.clientX, ev.clientY);
    if (picked.dino) {
      startDinoMiniGame(s);
    } else if (picked.feature) {
      s.selectedFeature = picked.feature;
      s.previewFeature = null;
      s.shell.hideTooltip(true);
      s.shell.openFeatureSheet(picked.feature, s.isNight);
      refreshSpotlight(s);
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: picked.feature.id, category: s.category });
    } else if (picked.station) {
      s.selectedFeature = null;
      s.shell.hideTooltip(true);
      s.shell.openStationBoard(picked.station);
      refreshSpotlight(s);
    }
  });

  dom.addEventListener("pointerleave", () => {
    if (s.hoveredFeature) {
      s.hoveredFeature = null;
      refreshSpotlight(s);
    }
    s.shell.hideTooltip();
  });
}

function handleGameKeyDown(s: CoordinatorState, ev: KeyboardEvent): boolean {
  if (!s.game.active) return false;
  if (ev.code === "Space" || ev.code === "ArrowUp" || ev.code === "KeyW") {
    ev.preventDefault();
    if (s.game.gameOver) startDinoMiniGame(s);
    else s.game.requestJump();
    return true;
  }
  if (ev.code === "ArrowDown" || ev.code === "KeyS") {
    ev.preventDefault();
    s.game.setDucking(true);
    return true;
  }
  if (ev.key === "Escape") {
    ev.preventDefault();
    exitDinoMiniGame(s);
    return true;
  }
  return false;
}

function bindPlaybackAndKeyboard(s: CoordinatorState): void {
  const togglePlay = () => {
    if (s.game.active) exitDinoMiniGame(s);
    if (!s.playing && s.playheadDay >= s.slice.endDay) {
      s.playheadDay = s.slice.startDay;
    }
    s.playing = !s.playing;
    updateHudIfDayChanged(s, true);
  };

  s.shell.playBtn.addEventListener("click", togglePlay);
  s.shell.speedBtn.addEventListener("click", () => {
    s.speedIdx = (s.speedIdx + 1) % SPEEDS.length;
    s.shell.speedBtn.textContent = `${SPEEDS[s.speedIdx]}×`;
  });
  s.shell.restartBtn.addEventListener("click", () => {
    if (s.game.active) exitDinoMiniGame(s);
    s.playheadDay = s.slice.startDay;
    s.playing = true;
    s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true);
    updateHudIfDayChanged(s, true);
  });
  s.shell.scrubber.addEventListener("input", () => {
    if (s.game.active) exitDinoMiniGame(s);
    const frac = Number(s.shell.scrubber.value) / 1000;
    s.playheadDay = s.slice.startDay + frac * (s.slice.endDay - s.slice.startDay);
    s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, s.playing);
    updateHudIfDayChanged(s, true);
  });

  window.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName ?? "";
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
    if (handleGameKeyDown(s, ev)) return;

    if (ev.code === "ArrowUp" || ev.code === "KeyW") {
      ev.preventDefault();
      startDinoMiniGame(s);
      s.game.requestJump();
    } else if (ev.code === "Space") {
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === "Escape") {
      s.selectedFeature = null;
      s.previewFeature = null;
      s.shell.closeDrawer();
      refreshSpotlight(s);
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: null, category: s.category });
    }
  });

  window.addEventListener("keyup", (ev) => {
    if (ev.code === "ArrowDown" || ev.code === "KeyS") {
      s.game.setDucking(false);
    }
  });
}

function stepFrame(state: CoordinatorState, dt: number): void {
  if (state.game.active) {
    const res = state.game.step(dt, state.playheadDay, state.slice.startDay, state.slice.endDay, state.layout.stations);
    state.playheadDay = res.nextDay;
    if (res.didJump) state.sfx.play("jump");
    if (res.clearedMstone) state.sfx.play("clear");
    if (res.didBonk) state.sfx.play("bonk");
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, !state.game.gameOver, {
      y: state.game.dinoY,
      ducking: state.game.ducking,
      bonked: state.game.gameOver,
    });
    state.shell.updateDinoGameHud(
      state.game.snapshot(state.playheadDay, state.slice.startDay, state.slice.endDay, res.clearedMstone),
    );
    updateHudIfDayChanged(state, false);
    return;
  }

  if (state.playing) {
    if (dt > 0) {
      const daysPerSec = (state.slice.endDay - state.slice.startDay) / DURATION_SEC;
      state.playheadDay += dt * daysPerSec * SPEEDS[state.speedIdx];
      const maxPlayDay = state.slice.endDay + DINO_LAG_DAYS;
      if (state.playheadDay >= maxPlayDay) {
        state.playheadDay = maxPlayDay;
        state.playing = false;
        updateHudIfDayChanged(state, true);
      } else {
        updateHudIfDayChanged(state, false);
      }
    }
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, state.playing);
  }
}

export function initChromiumTransit(): void {
  const mount = document.getElementById("voxel-mount");
  if (!mount) return;

  const loader = mountQuantifiedLoader();

  let scene: VoxelTransitScene;
  try {
    scene = new VoxelTransitScene(mount);
  } catch (err: unknown) {
    loader.showError(err instanceof Error ? err.message : "WebGL unavailable");
    return;
  }

  loadTimelineProgressive((progress) => loader.update(progress))
    .then((data) => {
      const initial = readUrlState(data.defaultRange.start, data.defaultRange.end);
      const startMs = parseMs(initial.start);
      const endMs = parseMs(initial.end);
      const slice = sliceDataset(data, startMs, endMs, initial.category);
      const layout = buildTransitWorldLayout(slice);
      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let startPlayhead = prefersReducedMotion ? slice.endDay : slice.startDay;
      if (initial.at) {
        const atDay = msToDayOffset(data.baseMs, parseMs(initial.at));
        if (Number.isFinite(atDay)) {
          startPlayhead = Math.max(slice.startDay, Math.min(slice.endDay, atDay));
        }
      }

      const state: CoordinatorState = {
        data,
        scene,
        shell: null as unknown as TransitShellHandle,
        game: new DinoBarGame(),
        sfx: new RetroSfx(),
        startDate: initial.start,
        endDate: initial.end,
        category: initial.category,
        slice,
        layout,
        isNight: initial.theme === "night",
        playing: !prefersReducedMotion,
        speedIdx: 1,
        playheadDay: startPlayhead,
        lastHudDay: -99999,
        elapsedSec: 0,
        selectedFeature: null,
        hoveredFeature: null,
        previewFeature: null,
      };

      const applySlice = (newStart: string, newEnd: string, newCat: string) => {
        if (state.game.active) exitDinoMiniGame(state);
        state.startDate = newStart;
        state.endDate = newEnd;
        state.category = newCat;
        state.slice = sliceDataset(data, parseMs(newStart), parseMs(newEnd), newCat);
        state.layout = buildTransitWorldLayout(state.slice);
        state.playheadDay = state.playing ? state.slice.startDay : state.slice.endDay;
        state.scene.setLayout(state.layout);
        state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, state.playing);
        state.shell.setFeaturesForSearch(state.slice.features);
        updateHudIfDayChanged(state, true);
        writeUrlState({
          start: state.startDate,
          end: state.endDate,
          featureId: state.selectedFeature?.id ?? null,
          category: state.category,
        });
      };

      state.shell = createTransitShell(data, initial, {
        onRangeChange: (sDate, eDate) => applySlice(sDate, eDate, state.category),
        onCategoryChange: (cat) => applySlice(state.startDate, state.endDate, cat),
        onSelectFeature: (f) => {
          state.selectedFeature = f;
          state.previewFeature = null;
          state.shell.openFeatureSheet(f, state.isNight);
          refreshSpotlight(state);
          writeUrlState({ start: state.startDate, end: state.endDate, featureId: f.id, category: state.category });
        },
        onHoverFeaturePreview: (f) => {
          state.previewFeature = f;
          refreshSpotlight(state);
        },
        onClearSelection: () => {
          state.selectedFeature = null;
          state.previewFeature = null;
          refreshSpotlight(state);
          writeUrlState({ start: state.startDate, end: state.endDate, featureId: null, category: state.category });
        },
        onThemeToggle: (night) => {
          state.isNight = night;
          state.scene.setNightMode(night);
          if (state.selectedFeature) state.shell.openFeatureSheet(state.selectedFeature, night);
        },
        onViewModeToggle: (flat) => state.scene.setViewMode(flat),
        onZoomFactor: (factor) => state.scene.zoomBy(factor),
        onCameraReset: () => state.scene.resetCamera(),
        onDinoRetry: () => startDinoMiniGame(state),
        onDinoExit: () => exitDinoMiniGame(state),
        onDinoMuteToggle: (muted) => {
          state.sfx.muted = muted;
        },
      });

      if (state.isNight) state.scene.setNightMode(true);
      if (initial.view === "flat") state.scene.setViewMode(true, true);
      state.scene.setLayout(layout);
      state.scene.updatePlayhead(state.playheadDay, 0, state.playing);
      state.shell.setFeaturesForSearch(slice.features);
      bindPointerInteractions(state);
      bindPlaybackAndKeyboard(state);
      updateHudIfDayChanged(state, true);

      if (initial.featureId) {
        const pre = data.featureById.get(initial.featureId);
        if (pre) {
          state.selectedFeature = pre;
          state.shell.openFeatureSheet(pre, state.isNight);
          refreshSpotlight(state);
        }
      } else if (initial.dinoGame) {
        startDinoMiniGame(state);
      }

      const ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr) state.scene.resize(cr.width, cr.height);
      });
      ro.observe(mount);

      loader.hide();

      // Visibility-aware GPU animation loop (0% CPU when tab is hidden)
      let rafId = 0;
      let lastTs = performance.now();
      const tick = (ts: number) => {
        if (document.visibilityState === "hidden") {
          rafId = 0;
          return;
        }
        const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
        lastTs = ts;
        state.elapsedSec += dt;

        stepFrame(state, dt);
        state.scene.render();
        rafId = requestAnimationFrame(tick);
      };

      const startLoop = () => {
        if (rafId !== 0 || document.visibilityState === "hidden") return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      };

      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") startLoop();
      });

      startLoop();
    })
    .catch((err: unknown) => {
      loader.showError(err instanceof Error ? err.message : String(err));
    });
}
