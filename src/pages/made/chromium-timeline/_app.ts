/**
 * Coordinator wiring the quantified loader, GPU-offloaded 16-bit SNES overworld scene,
 * live 2026 Race Broadcast chyron, weekly Activity Seismograph, 3-Gear Racing Speeds
 * (1ST=0.25x, 2ND=0.5x, 3RD=1x equiv), 4.5s Feature Replay, car dashboard gauges,
 * ambient paused-state life, and the Chrome Dino arcade runner.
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
import { createTransitShell, hasSeenAboutModal, mountQuantifiedLoader, type TransitShellHandle } from "./_panels";
import { RetroSfx } from "./_snes-assets";
import { computeVelocityStats, resolveActiveBroadcast, type VelocityComparison } from "./_stories";
import { buildTransitWorldLayout, type TransitWorldLayout } from "./_transit-layout";
import { VoxelTransitScene } from "./_voxel-scene";
import type { DatasetSlice, Feature, StageKey, TimelineDataset } from "./_types";

// 1ST gear = 104s (old 0.25x), 2ND gear = 52s (old 0.5x), 3RD gear = 26s (old 1x)
const GEAR_MULTS = [1, 2, 4] as const;
const BASE_DURATION_SEC = 104;
const REPLAY_DURATION_SEC = 4.5;
const MONTHS_UPPER = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

interface FeatureReplayState {
  startDay: number;
  endDay: number;
  elapsed: number;
}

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
  totalShippedInRange: number;
  velocity: VelocityComparison;
  expressStartDay: number;
  isNight: boolean;
  prefersReducedMotion: boolean;

  playing: boolean;
  gearIdx: number;
  actionCam: boolean;
  playheadDay: number;
  lastHudDay: number;
  elapsedSec: number;
  replay: FeatureReplayState | null;

  selectedFeature: Feature | null;
  hoveredFeature: Feature | null;
  previewFeature: Feature | null;
}

function findExpressDay(layout: TransitWorldLayout): number {
  for (let i = 1; i < layout.stations.length; i++) {
    const m = layout.stations[i].milestone;
    if (m.cadenceDays <= 16 || m.mstone >= 153) return m.stableDay;
  }
  return 1e9;
}

function computeExpressFrac(layout: TransitWorldLayout, expressDay: number): number | null {
  if (expressDay > 1e8) return null;
  const span = Math.max(1, layout.endDay - layout.startDay);
  const f = (expressDay - layout.startDay) / span;
  return f > 0.02 && f < 0.98 ? f : null;
}

function countTotalShippedInRange(layout: TransitWorldLayout): number {
  let total = 0;
  for (const st of layout.stations) total += st.shippedFeatures.length;
  return total;
}

function updateHudIfDayChanged(s: CoordinatorState, force = false): void {
  const dayInt = Math.floor(s.playheadDay);
  if (!force && dayInt === s.lastHudDay) return;
  s.lastHudDay = dayInt;

  const clampedDay = Math.max(s.slice.startDay, Math.min(s.slice.endDay, s.playheadDay));
  const tMs = dayOffsetToMs(s.data.baseMs, clampedDay);
  const span = Math.max(1, s.slice.endDay - s.slice.startDay);
  const frac = Math.max(0, Math.min(1, (clampedDay - s.slice.startDay) / span));

  s.shell.playBtn.textContent = s.playing || s.replay ? "⏸" : "▶";
  s.shell.scrubber.value = String(Math.round(frac * 1000));
  s.shell.playheadReadout.textContent = formatNiceDate(tMs);

  const m = getMilestoneAtTime(s.slice.milestones, tMs);
  const mLabel = m ? `M${m.mstone}` : "PRE-M144";
  const dt = new Date(tMs);
  const monthLabel = `${MONTHS_UPPER[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;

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
  s.shell.setStageCounts(counts, s.layout.stagePeaks);

  if (!s.game.active) {
    const isExpressEra = clampedDay >= s.expressStartDay;
    const dayIdx = Math.max(
      0,
      Math.min(s.layout.dailyMovesPerWeek.length - 1, Math.floor(clampedDay - s.layout.startDay)),
    );
    const movesPerWeek = s.layout.dailyMovesPerWeek[dayIdx] ?? 0;
    s.shell.setHudStats(
      counts.shipped,
      s.totalShippedInRange,
      mLabel,
      monthLabel,
      s.velocity,
      isExpressEra,
      movesPerWeek,
      s.layout.peakMovesPerWeek,
    );
    const activeBeat = resolveActiveBroadcast(clampedDay, s.layout.stations, s.data.featureById);
    s.shell.setBroadcast(activeBeat);
  }
}

function refreshSpotlight(s: CoordinatorState): void {
  const spot = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;
  s.scene.setSpotlight(spot ? spot.id : null);
}

function startFeatureReplay(s: CoordinatorState, feature: Feature): void {
  if (s.game.active) exitDinoMiniGame(s);
  s.selectedFeature = feature;
  s.previewFeature = null;
  s.playing = false;
  const fStart = Math.max(s.slice.startDay, feature.firstDay - 4);
  const fEndRaw = feature.shippedDay ?? msToDayOffset(s.data.baseMs, feature.lastActiveMs);
  const fEnd = Math.min(s.slice.endDay + 2, Math.max(fStart + 25, fEndRaw + 4));
  s.replay = { startDay: fStart, endDay: fEnd, elapsed: 0 };
  s.playheadDay = fStart;
  refreshSpotlight(s);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true);
  updateHudIfDayChanged(s, true);
}

function startDinoMiniGame(s: CoordinatorState): void {
  s.replay = null;
  s.selectedFeature = null;
  s.hoveredFeature = null;
  s.previewFeature = null;
  s.shell.hideTooltip(true);
  s.shell.closeDrawer();
  s.scene.setDrawerOpen(false);
  refreshSpotlight(s);

  s.playheadDay = s.game.start(s.playheadDay, s.slice.startDay, s.layout.stations);
  s.scene.setDinoGameMode(true);
  s.sfx.play("start");
  s.shell.updateDinoGameHud(s.game.snapshot(s.playheadDay, s.slice.startDay, s.slice.endDay, null), false);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true, {
    y: 0,
    ducking: false,
    bonked: false,
    squashX: 1,
    squashY: 1,
  });
}

function exitDinoMiniGame(s: CoordinatorState): void {
  if (!s.game.active) return;
  s.game.exit();
  s.playheadDay = Math.max(s.slice.startDay, Math.min(s.slice.endDay, s.playheadDay));
  s.scene.setDinoGameMode(false);
  s.shell.updateDinoGameHud(s.game.snapshot(s.playheadDay, s.slice.startDay, s.slice.endDay, null), false);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, s.playing);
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

  dom.addEventListener("pointerup", (ev) => {
    if (s.game.active) {
      s.game.releaseJump();
      return;
    }
    if (moved || ev.button !== 0) return;
    const picked = s.scene.pickAtClientCoords(ev.clientX, ev.clientY);
    if (picked.dino) {
      startDinoMiniGame(s);
    } else if (picked.feature) {
      s.replay = null;
      s.selectedFeature = picked.feature;
      s.previewFeature = null;
      s.shell.hideTooltip(true);
      s.shell.openFeatureSheet(picked.feature, s.isNight);
      s.scene.setDrawerOpen(true);
      refreshSpotlight(s);
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: picked.feature.id, category: s.category });
    } else if (picked.station) {
      s.replay = null;
      s.selectedFeature = null;
      s.shell.hideTooltip(true);
      s.shell.openStationBoard(picked.station);
      s.scene.setDrawerOpen(true);
      refreshSpotlight(s);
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
    if (ev.repeat) return true;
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
    s.replay = null;
    if (!s.playing && s.playheadDay >= s.slice.endDay) {
      s.playheadDay = s.slice.startDay;
    }
    s.playing = !s.playing;
    updateHudIfDayChanged(s, true);
  };

  s.shell.playBtn.addEventListener("click", togglePlay);
  s.shell.restartBtn.addEventListener("click", () => {
    if (s.game.active) exitDinoMiniGame(s);
    s.replay = null;
    s.playheadDay = s.slice.startDay;
    s.playing = true;
    s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true);
    updateHudIfDayChanged(s, true);
  });
  s.shell.scrubber.addEventListener("input", () => {
    if (s.game.active) exitDinoMiniGame(s);
    s.replay = null;
    const frac = Number(s.shell.scrubber.value) / 1000;
    s.playheadDay = s.slice.startDay + frac * (s.slice.endDay - s.slice.startDay);
    s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, s.playing);
    updateHudIfDayChanged(s, true);
  });

  window.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName ?? "";
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
    if (handleGameKeyDown(s, ev)) return;

    if (ev.key === "1" || ev.key === "2" || ev.key === "3") {
      s.gearIdx = Number(ev.key) - 1;
      s.shell.setActiveGear(s.gearIdx);
    } else if (ev.key === "c" || ev.key === "C") {
      s.actionCam = !s.actionCam;
      s.shell.setActionCamActive(s.actionCam);
      s.scene.setActionCam(s.actionCam, () => {
        s.actionCam = false;
        s.shell.setActionCamActive(false);
      });
    } else if (ev.code === "ArrowUp" || ev.code === "KeyW") {
      ev.preventDefault();
      startDinoMiniGame(s);
      s.game.requestJump();
    } else if (ev.code === "Space") {
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === "Escape") {
      s.replay = null;
      s.selectedFeature = null;
      s.previewFeature = null;
      s.shell.closeDrawer();
      s.scene.setDrawerOpen(false);
      refreshSpotlight(s);
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: null, category: s.category });
    }
  });

  window.addEventListener("keyup", (ev) => {
    if (ev.code === "ArrowDown" || ev.code === "KeyS") {
      s.game.setDucking(false);
    } else if (s.game.active && (ev.code === "Space" || ev.code === "ArrowUp" || ev.code === "KeyW")) {
      s.game.releaseJump();
    }
  });
}

function stepFrame(state: CoordinatorState, dt: number): void {
  state.scene.updateAmbient(state.elapsedSec, dt, state.prefersReducedMotion);

  if (state.game.active) {
    const res = state.game.step(dt, state.playheadDay, state.slice.startDay, state.slice.endDay, state.layout.stations);
    state.playheadDay = res.nextDay;
    if (res.didJump) state.sfx.play("jump");
    if (res.clearedMstone || res.justHitTurbo) state.sfx.play("clear");
    if (res.didBonk) {
      state.sfx.play("bonk");
      state.scene.triggerBonkShake();
    }
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, !state.game.gameOver, {
      y: state.game.dinoY,
      ducking: state.game.ducking,
      bonked: state.game.gameOver,
      squashX: state.game.squashX,
      squashY: state.game.squashY,
    });
    state.shell.updateDinoGameHud(
      state.game.snapshot(state.playheadDay, state.slice.startDay, state.slice.endDay, res.clearedMstone),
      res.justHitTurbo,
    );
    updateHudIfDayChanged(state, false);
    return;
  }

  if (state.replay) {
    state.replay.elapsed += dt;
    const frac = Math.min(1, state.replay.elapsed / REPLAY_DURATION_SEC);
    state.playheadDay = state.replay.startDay + frac * (state.replay.endDay - state.replay.startDay);
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, frac < 1);
    updateHudIfDayChanged(state, frac >= 1);
    if (frac >= 1) state.replay = null;
    return;
  }

  if (state.playing) {
    if (dt > 0) {
      const daysPerSec = (state.slice.endDay - state.slice.startDay) / BASE_DURATION_SEC;
      state.playheadDay += dt * daysPerSec * GEAR_MULTS[state.gearIdx];
      const maxPlayDay = state.slice.endDay + 3.0;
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

  // Apply Night theme immediately before loader mounts so Night mode has zero flash too!
  const urlTheme = new URLSearchParams(window.location.search).get("theme");
  if (urlTheme === "night") {
    document.documentElement.dataset.theme = "night";
  }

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
      const expressStartDay = findExpressDay(layout);

      let startPlayhead = prefersReducedMotion ? slice.endDay : slice.startDay;
      if (initial.at) {
        const atDay = msToDayOffset(data.baseMs, parseMs(initial.at));
        if (Number.isFinite(atDay)) {
          startPlayhead = Math.max(slice.startDay, Math.min(slice.endDay + 3, atDay));
        }
      }

      const shouldShowAbout = !hasSeenAboutModal() && !initial.at && !initial.featureId && !initial.dinoGame;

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
        totalShippedInRange: countTotalShippedInRange(layout),
        velocity: computeVelocityStats(layout.stations),
        expressStartDay,
        isNight: initial.theme === "night",
        prefersReducedMotion,
        playing: !prefersReducedMotion && !initial.at && !shouldShowAbout,
        gearIdx: 0, // Start in 1ST gear (previous 0.25x pace)
        actionCam: false,
        playheadDay: startPlayhead,
        lastHudDay: -99999,
        elapsedSec: 0,
        replay: null,
        selectedFeature: null,
        hoveredFeature: null,
        previewFeature: null,
      };

      const applySlice = (newStart: string, newEnd: string, newCat: string) => {
        if (state.game.active) exitDinoMiniGame(state);
        state.replay = null;
        state.startDate = newStart;
        state.endDate = newEnd;
        state.category = newCat;
        state.slice = sliceDataset(data, parseMs(newStart), parseMs(newEnd), newCat);
        state.layout = buildTransitWorldLayout(state.slice);
        state.totalShippedInRange = countTotalShippedInRange(state.layout);
        state.velocity = computeVelocityStats(state.layout.stations);
        state.expressStartDay = findExpressDay(state.layout);
        state.playheadDay = state.playing ? state.slice.startDay : state.slice.endDay;
        state.scene.setLayout(state.layout);
        state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, state.playing);
        state.shell.setFeaturesForSearch(state.slice.features);
        state.shell.setSeismograph(
          state.layout.activityBins,
          computeExpressFrac(state.layout, state.expressStartDay),
          state.isNight,
        );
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
        onGearChange: (gearIdx) => {
          state.gearIdx = Math.max(0, Math.min(GEAR_MULTS.length - 1, gearIdx));
          state.shell.setActiveGear(state.gearIdx);
        },
        onSelectFeature: (f) => {
          state.replay = null;
          state.selectedFeature = f;
          state.previewFeature = null;
          state.shell.openFeatureSheet(f, state.isNight);
          state.scene.setDrawerOpen(true);
          refreshSpotlight(state);
          writeUrlState({ start: state.startDate, end: state.endDate, featureId: f.id, category: state.category });
        },
        onReplayFeature: (f) => startFeatureReplay(state, f),
        onHoverFeaturePreview: (f) => {
          state.previewFeature = f;
          refreshSpotlight(state);
        },
        onClearSelection: () => {
          state.replay = null;
          state.selectedFeature = null;
          state.previewFeature = null;
          state.scene.setDrawerOpen(false);
          refreshSpotlight(state);
          writeUrlState({ start: state.startDate, end: state.endDate, featureId: null, category: state.category });
        },
        onThemeToggle: (night) => {
          state.isNight = night;
          state.scene.setNightMode(night);
          state.shell.setSeismograph(
            state.layout.activityBins,
            computeExpressFrac(state.layout, state.expressStartDay),
            night,
          );
          if (state.selectedFeature) state.shell.openFeatureSheet(state.selectedFeature, night);
        },
        onViewModeToggle: (flat) => state.scene.setViewMode(flat),
        onActionCamToggle: (active) => {
          state.actionCam = active;
          state.scene.setActionCam(active, () => {
            state.actionCam = false;
            state.shell.setActionCamActive(false);
          });
        },
        onCameraReset: () => state.scene.resetCamera(),
        onAboutFirstDismiss: () => {
          if (!state.prefersReducedMotion && !state.game.active) {
            state.playing = true;
            updateHudIfDayChanged(state, true);
          }
        },
        onStartDinoGame: () => startDinoMiniGame(state),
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
      state.shell.setSeismograph(layout.activityBins, computeExpressFrac(layout, expressStartDay), state.isNight);
      bindPointerInteractions(state);
      bindPlaybackAndKeyboard(state);
      updateHudIfDayChanged(state, true);

      if (initial.featureId) {
        const pre = data.featureById.get(initial.featureId);
        if (pre) {
          state.selectedFeature = pre;
          state.shell.openFeatureSheet(pre, state.isNight);
          state.scene.setDrawerOpen(true);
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

      // Paint the first WebGL frame synchronously before hiding the loader (zero blank frame transition!)
      state.scene.render(0.016);
      loader.hide();
      if (shouldShowAbout) {
        state.shell.openAbout(true);
      }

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
        state.scene.render(dt);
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
