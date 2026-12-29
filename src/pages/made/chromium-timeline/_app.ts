/**
 * Coordinator wiring the quantified loader, mobile-safe WebGL2 SNES overworld scene,
 * smart frame pacing (0 FPS behind open modals / reduced-motion idle, 30 FPS mobile playback,
 * 60 FPS Dino arcade), AbortController/bfcache lifecycle, and accessible keyboard controls.
 */

import {
  dayOffsetToMs,
  formatIsoDate,
  formatMonthYearUpper,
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
import {
  STORY_LENSES,
  buildRunCommentaryScript,
  pickPreStartGridLine,
  resolveCommentaryAtDay,
  type CommentaryCue,
} from "./_stories";
import {
  buildTransitWorldLayout,
  findExpressStartDay,
  isExpressStartStation,
  type TransitWorldLayout,
} from "./_transit-layout";
import { VoxelTransitScene } from "./_voxel-scene";
import type { DatasetSlice, Feature, StageKey, TimelineDataset } from "./_types";

const GEAR_MULTS = [1, 2, 4] as const;
const BASE_DURATION_SEC = 104;
const REPLAY_DURATION_SEC = 4.5;
const THEME_STORAGE_KEY = "chromium-timeline-theme";
const MUTE_STORAGE_KEY = "chromium-timeline-muted";
const SUBTITLES_STORAGE_KEY = "chromium-timeline-subtitles";

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
}

/** Keeps the display awake via the Screen Wake Lock API while the race or Dino game is running. */
export class ScreenWakeLockController {
  private sentinel: WakeLockSentinelLike | null = null;
  private desired = false;
  private pending = false;
  private disposed = false;

  get isActive(): boolean {
    return this.sentinel !== null;
  }

  sync(shouldKeepAwake: boolean): void {
    this.desired = shouldKeepAwake && !this.disposed;
    if (!this.desired) {
      this.releaseNow();
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    this.requestNow();
  }

  handleVisibilityChange(): void {
    if (this.disposed) return;
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      if (this.desired && !this.sentinel) this.requestNow();
    } else {
      this.releaseNow();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.desired = false;
    this.releaseNow();
  }

  private requestNow(): void {
    if (this.sentinel || this.pending || this.disposed) return;
    const nav = typeof navigator === "undefined" ? null : (navigator as unknown as NavigatorWithWakeLock);
    if (!nav?.wakeLock || typeof nav.wakeLock.request !== "function") return;
    this.pending = true;
    nav.wakeLock
      .request("screen")
      .then((sentinel) => {
        this.pending = false;
        if (
          !this.desired ||
          this.disposed ||
          (typeof document !== "undefined" && document.visibilityState === "hidden")
        ) {
          void sentinel.release().catch(() => {});
          return;
        }
        this.sentinel = sentinel;
        sentinel.addEventListener?.("release", () => {
          if (this.sentinel === sentinel) this.sentinel = null;
        });
      })
      .catch(() => {
        this.pending = false;
      });
  }

  private releaseNow(): void {
    const active = this.sentinel;
    this.sentinel = null;
    if (active && !active.released) {
      void active.release().catch(() => {});
    }
  }
}

type ThemeOverride = "night" | "day" | null;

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
  wakeLock: ScreenWakeLockController;
  startDate: string;
  endDate: string;
  category: string;
  slice: DatasetSlice;
  layout: TransitWorldLayout;
  totalShippedInRange: number;
  expressStartDay: number | null;
  viewMode: "flat" | "3d";
  themeOverride: ThemeOverride;
  isNight: boolean;
  subtitlesEnabled: boolean;
  commentary: CommentaryCue[];
  preStartCue: CommentaryCue;
  prefersReducedMotion: boolean;
  modalOpen: boolean;
  awaitingFirstStart: boolean;

  playing: boolean;
  gearIdx: number;
  actionCam: boolean;
  playheadDay: number;
  lastHudDay: number;
  lastAudioDay: number;
  lastLaneWaveCount: number;
  lastOtCount: number;
  lastShippingCount: number;
  lastApprovedCount: number;
  elapsedSec: number;
  replay: FeatureReplayState | null;
  startLightsTimer: number | null;
  startLightsStage: number;
  finishDelayTimer: number | null;

  selectedFeature: Feature | null;
  hoveredFeature: Feature | null;
  previewFeature: Feature | null;
  wakeLoop: () => void;
}

function readStoredTheme(): ThemeOverride {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return v === "night" || v === "day" ? v : null;
  } catch {
    return null;
  }
}

function saveStoredTheme(v: "night" | "day"): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, v);
  } catch {
    // Ignore storage unavailability
  }
}

function readStoredMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveStoredMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? "1" : "0");
  } catch {
    // Ignore storage unavailability
  }
}

function readStoredSubtitles(): boolean {
  try {
    return window.localStorage.getItem(SUBTITLES_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function saveStoredSubtitles(enabled: boolean): void {
  try {
    window.localStorage.setItem(SUBTITLES_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage unavailability
  }
}

function syncWakeLock(s: CoordinatorState): void {
  const activeRun =
    !s.modalOpen &&
    (s.playing || s.startLightsTimer !== null || Boolean(s.replay) || (s.game.active && !s.game.gameOver));
  s.wakeLock.sync(activeRun);
}

function sanitizeCategory(raw: string, data: TimelineDataset): string {
  if (!raw || raw === "all") return "all";
  if (STORY_LENSES.some((l) => l.id === raw)) return raw;
  return data.categories.includes(raw) ? raw : "all";
}

function computeExpressFrac(layout: TransitWorldLayout, expressDay: number | null): number | null {
  if (expressDay === null) return null;
  const f = (expressDay - layout.startDay) / Math.max(1, layout.endDay - layout.startDay);
  return f > 0.02 && f < 0.98 ? f : null;
}

function countTotalShippedInRange(layout: TransitWorldLayout): number {
  let total = 0;
  for (const st of layout.stations) total += st.shippedFeatures.length;
  return total;
}

function syncThemeColorMeta(night: boolean): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = night ? "#0f1f38" : "#2a66ad";
}

function syncUrl(s: CoordinatorState): void {
  writeUrlState(
    {
      start: s.startDate,
      end: s.endDate,
      featureId: s.selectedFeature?.id ?? null,
      category: s.category,
      view: s.viewMode,
      theme: s.themeOverride,
    },
    s.data.defaultRange,
  );
}

function updateHudIfDayChanged(s: CoordinatorState, force = false): void {
  const dayInt = Math.floor(s.playheadDay);
  if (!force && dayInt === s.lastHudDay) return;
  s.lastHudDay = dayInt;

  const clampedDay = Math.max(s.slice.startDay, Math.min(s.slice.endDay, s.playheadDay));
  const tMs = dayOffsetToMs(s.data.baseMs, clampedDay);
  const frac = Math.max(
    0,
    Math.min(1, (clampedDay - s.slice.startDay) / Math.max(1, s.slice.endDay - s.slice.startDay)),
  );
  const dateText = formatNiceDate(tMs);

  const m = getMilestoneAtTime(s.data.milestones, tMs);
  const firstKnownM = s.data.milestones[0]?.mstone ?? 144;
  const mLabel = m ? `M${m.mstone}` : `PRE-M${firstKnownM}`;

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

  s.shell.setPlayingUi(Boolean(s.playing || s.replay));
  s.shell.setScrubberState(frac, dateText, `${dateText}, Chrome ${mLabel}, ${counts.shipped} shipped`);
  s.shell.setStageCounts(counts, s.layout.stagePeaks);

  const liveAudioActive = (s.playing || (s.game.active && !s.game.gameOver)) && !s.modalOpen && !force;
  if (liveAudioActive) {
    if (counts.approved > s.lastApprovedCount) s.sfx.play("overtake");
    else if (counts.origin_trial > s.lastOtCount) s.sfx.play("ot");
    else if (counts.shipping > s.lastShippingCount) s.sfx.play("lane");
  }
  s.lastOtCount = counts.origin_trial;
  s.lastShippingCount = counts.shipping;
  s.lastApprovedCount = counts.approved;
  s.lastLaneWaveCount = counts.shipping + counts.approved;

  if (!s.game.active) {
    s.shell.setHudStats(counts.shipped, s.totalShippedInRange, mLabel, formatMonthYearUpper(tMs));
    const activeCue =
      s.awaitingFirstStart || (s.startLightsTimer !== null && s.startLightsStage < 4)
        ? s.preStartCue
        : resolveCommentaryAtDay(s.commentary, s.playheadDay);
    s.shell.setCommentary(activeCue);
  }
}

function refreshSpotlight(s: CoordinatorState): void {
  const spot = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;
  s.scene.setSpotlight(spot ? spot.id : null);
  s.wakeLoop();
}

function startFeatureReplay(s: CoordinatorState, feature: Feature): void {
  if (s.game.active) exitDinoMiniGame(s);
  cancelRaceTransitions(s);
  s.awaitingFirstStart = false;
  s.selectedFeature = feature;
  s.previewFeature = null;
  s.playing = false;
  const fStart = Math.max(s.slice.startDay, feature.firstDay - 4);
  const fEndRaw = feature.shippedDay ?? msToDayOffset(s.data.baseMs, feature.lastActiveMs);
  const fEnd = Math.min(s.slice.endDay + 2, Math.max(fStart + 25, fEndRaw + 4));
  s.replay = { startDay: fStart, endDay: fEnd, elapsed: 0 };
  s.playheadDay = fStart;
  s.lastAudioDay = fStart;
  s.sfx.play("start", true);
  refreshSpotlight(s);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true);
  updateHudIfDayChanged(s, true);
  syncWakeLock(s);
  s.wakeLoop();
}

function cancelRaceTransitions(s: CoordinatorState): void {
  if (s.startLightsTimer !== null) {
    s.startLightsTimer = null;
    s.startLightsStage = 0;
    s.shell.setStartLights("off");
  }
  s.finishDelayTimer = null;
  syncWakeLock(s);
}

function beginRaceStartSequence(s: CoordinatorState, fromUserGesture = true): void {
  if (s.game.active) exitDinoMiniGame(s);
  cancelRaceTransitions(s);
  s.awaitingFirstStart = false;
  s.replay = null;
  s.playheadDay = s.slice.startDay;
  s.lastAudioDay = s.slice.startDay;
  // Generate a fresh randomised F1 commentary track on every new race run!
  s.commentary = buildRunCommentaryScript(s.layout.stations, s.slice.startDay, s.slice.endDay);
  s.preStartCue = pickPreStartGridLine();
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, false);

  if (s.prefersReducedMotion) {
    s.playing = true;
    updateHudIfDayChanged(s, true);
    syncWakeLock(s);
    s.wakeLoop();
    return;
  }

  // Start on full 2D overview with traditional 3-red -> green race start lights!
  s.playing = false;
  s.actionCam = false;
  s.viewMode = "flat";
  s.shell.setActionCamActive(false);
  s.shell.setViewModeUi(true);
  s.scene.setViewMode(true, true);
  s.startLightsTimer = 0;
  s.startLightsStage = 1;
  s.shell.setStartLights("red1");
  s.sfx.play("light", fromUserGesture);
  s.sfx.play("rev", fromUserGesture);
  updateHudIfDayChanged(s, true);
  syncWakeLock(s);
  s.wakeLoop();
}

function focusGameCanvas(s: CoordinatorState): void {
  try {
    s.scene.domElement.focus({ preventScroll: true });
  } catch {
    // Ignore focus errors in restricted contexts
  }
}

function startDinoMiniGame(s: CoordinatorState, fromUserGesture = true): void {
  cancelRaceTransitions(s);
  s.awaitingFirstStart = false;
  s.playing = false;
  s.replay = null;
  s.selectedFeature = null;
  s.hoveredFeature = null;
  s.previewFeature = null;
  s.shell.hideTooltip(true);
  s.shell.closeDrawer(false);
  s.scene.setDrawerOpen(false);
  refreshSpotlight(s);

  s.playheadDay = s.game.start(s.playheadDay, s.slice.startDay, s.layout.stations, s.slice.endDay);
  s.lastAudioDay = s.playheadDay;
  s.scene.setDinoGameMode(true);
  if (fromUserGesture) s.sfx.play("start", true);
  s.shell.updateDinoGameHud(s.game.snapshot(null), false);
  // Move focus onto the canvas after closing any modal so Space jumps immediately instead of activating a HUD button
  focusGameCanvas(s);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, true, {
    y: 0,
    ducking: false,
    bonked: false,
    squashX: 1,
    squashY: 1,
  });
  syncWakeLock(s);
  s.wakeLoop();
}

function exitDinoMiniGame(s: CoordinatorState): void {
  if (!s.game.active) return;
  s.game.exit();
  s.playheadDay = Math.max(s.slice.startDay, Math.min(s.slice.endDay, s.playheadDay));
  s.lastAudioDay = s.playheadDay;
  s.scene.setDinoGameMode(false);
  s.shell.updateDinoGameHud(s.game.snapshot(null), false);
  s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, s.playing);
  updateHudIfDayChanged(s, true);
  syncWakeLock(s);
  s.wakeLoop();
}

function releaseActionCamInPlace(s: CoordinatorState): void {
  if (!s.actionCam) return;
  s.actionCam = false;
  s.shell.setActionCamActive(false);
  s.scene.setActionCam(false, undefined, false, true);
}

function bindPointerInteractions(s: CoordinatorState, signal: AbortSignal): void {
  const dom = s.scene.domElement;
  let downX = 0;
  let downY = 0;
  let moved = false;
  let hoverQueued = false;
  let lastHoverX = 0;
  let lastHoverY = 0;

  dom.addEventListener(
    "pointerdown",
    (ev) => {
      downX = ev.clientX;
      downY = ev.clientY;
      moved = false;
      if (!s.shell.isAnyModalOpen() && !s.shell.isExploreOpen()) {
        focusGameCanvas(s);
      }
      if (s.game.active && !s.game.gameOver) {
        s.game.requestJump();
      }
    },
    { signal },
  );

  dom.addEventListener(
    "pointerup",
    (ev) => {
      if (s.game.active) {
        s.game.releaseJump();
        return;
      }
      if (moved || ev.button !== 0) return;
      const picked = s.scene.pickAtClientCoords(ev.clientX, ev.clientY);
      if (picked.dino) {
        startDinoMiniGame(s, true);
      } else if (picked.feature) {
        cancelRaceTransitions(s);
        releaseActionCamInPlace(s);
        s.replay = null;
        s.selectedFeature = picked.feature;
        s.previewFeature = null;
        s.sfx.play("select", true);
        s.shell.hideTooltip(true);
        s.shell.openFeatureSheet(picked.feature, false);
        s.scene.setDrawerOpen(true);
        refreshSpotlight(s);
        syncUrl(s);
      } else if (picked.station) {
        cancelRaceTransitions(s);
        releaseActionCamInPlace(s);
        s.replay = null;
        s.selectedFeature = null;
        s.sfx.play("select", true);
        s.shell.hideTooltip(true);
        s.shell.openStationBoard(picked.station, false);
        s.scene.setDrawerOpen(true);
        refreshSpotlight(s);
      }
    },
    { signal },
  );

  // Skip hover raycasting on touch devices and coalesce pointermove to 1 pick/frame on desktop!
  dom.addEventListener(
    "pointermove",
    (ev) => {
      if (s.game.active) return;
      if (ev.buttons > 0) {
        if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) {
          moved = true;
          cancelRaceTransitions(s);
        }
        return;
      }
      if (ev.pointerType === "touch") return;
      lastHoverX = ev.clientX;
      lastHoverY = ev.clientY;
      if (hoverQueued) return;
      hoverQueued = true;
      requestAnimationFrame(() => {
        hoverQueued = false;
        if (s.game.active || s.modalOpen) return;
        const picked = s.scene.pickAtClientCoords(lastHoverX, lastHoverY);
        const hitWorld = Boolean(picked.dino || picked.feature || picked.station);
        dom.classList.toggle("pointer", hitWorld);
        // Hover only interrupts Action Cam when the race is paused; dragging/clicking always interrupt!
        if (hitWorld && !s.playing) releaseActionCamInPlace(s);
        if (picked.dino) {
          if (s.hoveredFeature) {
            s.hoveredFeature = null;
            refreshSpotlight(s);
          }
          s.shell.showDinoHintTooltip(lastHoverX, lastHoverY);
          return;
        }
        if (picked.feature?.id !== s.hoveredFeature?.id) {
          s.hoveredFeature = picked.feature;
          refreshSpotlight(s);
        }
        if (picked.feature) s.shell.showTooltip(picked.feature, lastHoverX, lastHoverY);
        else s.shell.hideTooltip();
      });
    },
    { signal, passive: true },
  );

  dom.addEventListener(
    "pointerleave",
    () => {
      if (s.hoveredFeature) {
        s.hoveredFeature = null;
        refreshSpotlight(s);
      }
      s.shell.hideTooltip();
    },
    { signal },
  );
}

function isInteractiveFocusTarget(target: Element | null): boolean {
  if (!target) return false;
  return Boolean(
    target.closest(
      'input, select, textarea, button, a[href], summary, [role="button"], .ct-drawer, .ct-explore-popover, dialog',
    ),
  );
}

function isDinoKeyBlockedTarget(target: Element | null): boolean {
  if (!target) return false;
  if (target.closest("input, select, textarea, .ct-drawer, .ct-explore-popover, dialog")) return true;
  const ctrl = target.closest('button, a[href], summary, [role="button"]');
  if (!ctrl) return false;
  try {
    return ctrl.matches(":focus-visible");
  } catch {
    return false;
  }
}

function isJumpKey(ev: KeyboardEvent): boolean {
  return ev.code === "Space" || ev.key === " " || ev.code === "ArrowUp" || ev.code === "KeyW";
}

function handleGameKeyDown(s: CoordinatorState, ev: KeyboardEvent): boolean {
  if (!s.game.active) return false;
  const activeEl = document.activeElement;
  if (s.game.gameOver) {
    // Allow Space/Enter on focused modal buttons (WCAG 2.1.1), while blocking stray jump keys on the dialog heading
    const onControl = Boolean(activeEl?.closest("button, a[href], input, select, textarea"));
    if (!onControl && isJumpKey(ev)) {
      ev.preventDefault();
      return true;
    }
    const onInput = Boolean(activeEl?.closest("input, textarea, select"));
    if (!onInput && (ev.key === "r" || ev.key === "R") && !ev.repeat) {
      ev.preventDefault();
      startDinoMiniGame(s, true);
      return true;
    }
    return false;
  }
  if (s.shell.isAnyModalOpen() || s.shell.isExploreOpen() || isDinoKeyBlockedTarget(activeEl)) {
    return false;
  }
  if (isJumpKey(ev)) {
    ev.preventDefault();
    if (!ev.repeat) {
      s.sfx.unlock();
      s.game.requestJump();
    }
    return true;
  }
  if (ev.code === "ArrowDown" || ev.code === "KeyS") {
    ev.preventDefault();
    if (!ev.repeat) s.sfx.play("duck", true);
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

function bindPlaybackAndKeyboard(s: CoordinatorState, signal: AbortSignal): void {
  const togglePlay = () => {
    s.sfx.unlock();
    if (s.game.active) exitDinoMiniGame(s);
    cancelRaceTransitions(s);
    s.awaitingFirstStart = false;
    s.replay = null;
    if (!s.playing && s.playheadDay >= s.slice.endDay) {
      s.playheadDay = s.slice.startDay;
      s.lastAudioDay = s.slice.startDay;
    }
    s.playing = !s.playing;
    updateHudIfDayChanged(s, true);
    syncWakeLock(s);
    s.wakeLoop();
  };

  s.shell.playBtn.addEventListener("click", togglePlay, { signal });
  s.shell.restartBtn.addEventListener(
    "click",
    () => {
      s.sfx.unlock();
      beginRaceStartSequence(s);
    },
    { signal },
  );
  s.shell.scrubber.addEventListener(
    "input",
    () => {
      if (s.game.active) exitDinoMiniGame(s);
      cancelRaceTransitions(s);
      s.awaitingFirstStart = false;
      s.replay = null;
      const frac = Number(s.shell.scrubber.value) / 1000;
      s.playheadDay = s.slice.startDay + frac * (s.slice.endDay - s.slice.startDay);
      s.lastAudioDay = s.playheadDay;
      s.scene.updatePlayhead(s.playheadDay, s.elapsedSec, s.playing);
      updateHudIfDayChanged(s, true);
      s.wakeLoop();
    },
    { signal },
  );

  // Unlock WebAudio strictly on first real user gesture (eliminates autoplay console spam & burst audio!)
  const unlockOnce = () => {
    s.sfx.unlock();
  };
  window.addEventListener("pointerdown", unlockOnce, { signal, capture: true, once: true });
  window.addEventListener("keydown", unlockOnce, { signal, capture: true, once: true });

  window.addEventListener(
    "keydown",
    (ev) => {
      // Never hijack browser/OS shortcuts (Cmd+C, Ctrl+W, Alt+1) or IME composition!
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
      if (handleGameKeyDown(s, ev)) return;
      if (s.shell.isAnyModalOpen()) return;

      const activeEl = document.activeElement;
      if (ev.key === "Escape") {
        // Let the native Explore popover close first without wiping an open drawer underneath
        if (s.shell.isExploreOpen()) return;
        s.shell.hideTooltip(true);
        if (s.shell.isDrawerOpenOrMinimised()) {
          s.replay = null;
          s.selectedFeature = null;
          s.previewFeature = null;
          s.shell.closeDrawer(true);
          s.scene.setDrawerOpen(false);
          refreshSpotlight(s);
          syncUrl(s);
        }
        return;
      }

      if (isInteractiveFocusTarget(activeEl)) return;

      if (ev.key === "1" || ev.key === "2" || ev.key === "3") {
        s.gearIdx = Number(ev.key) - 1;
        s.shell.setActiveGear(s.gearIdx);
        s.sfx.play("gear", true);
        s.shell.announce(`Playback speed set to gear ${s.gearIdx + 1}`);
      } else if (ev.key === "m" || ev.key === "M") {
        s.sfx.muted = !s.sfx.muted;
        if (s.sfx.muted) s.sfx.stopEngine();
        else s.sfx.unlock();
        saveStoredMuted(s.sfx.muted);
        s.shell.setMutedUi(s.sfx.muted);
        s.shell.announce(s.sfx.muted ? "Sound effects muted" : "Sound effects enabled");
      } else if (ev.key === "s" || ev.key === "S") {
        s.subtitlesEnabled = !s.subtitlesEnabled;
        saveStoredSubtitles(s.subtitlesEnabled);
        s.shell.setSubtitlesUi(s.subtitlesEnabled);
        s.shell.announce(s.subtitlesEnabled ? "Commentary subtitles enabled" : "Commentary subtitles hidden");
      } else if (ev.key === "c" || ev.key === "C") {
        cancelRaceTransitions(s);
        s.actionCam = !s.actionCam;
        s.sfx.play("cam", true);
        if (s.actionCam) {
          s.viewMode = "3d";
          s.shell.setViewModeUi(false);
        }
        s.shell.setActionCamActive(s.actionCam);
        s.scene.setActionCam(s.actionCam, () => {
          s.actionCam = false;
          s.shell.setActionCamActive(false);
        });
        s.wakeLoop();
      } else if (ev.code === "ArrowUp" || ev.code === "KeyW") {
        ev.preventDefault();
        startDinoMiniGame(s, true);
        s.game.requestJump();
      } else if (ev.code === "Space") {
        ev.preventDefault();
        togglePlay();
      }
    },
    { signal },
  );

  window.addEventListener(
    "keyup",
    (ev) => {
      if (ev.code === "ArrowDown" || ev.code === "KeyS") {
        s.game.setDucking(false);
      } else if (s.game.active && isJumpKey(ev)) {
        s.game.releaseJump();
      }
    },
    { signal },
  );
}

function triggerStationAudioCrossings(state: CoordinatorState, prevDay: number, curDay: number): void {
  const stations = state.layout.stations;
  for (let i = 0; i < stations.length; i++) {
    const mDay = stations[i].milestone.stableDay;
    if (mDay > prevDay && mDay <= curDay) {
      state.sfx.play(isExpressStartStation(stations, i) ? "express" : "milestone");
      if (stations[i].shippedFeatures.some((f) => f.featureType === "deprecation")) {
        state.sfx.play("removal");
      }
      break;
    }
  }
}

function stepStartLights(state: CoordinatorState, dt: number): void {
  if (state.startLightsTimer === null) return;
  state.startLightsTimer += dt;
  const t = state.startLightsTimer;
  if (state.startLightsStage < 4) {
    state.sfx.updateEngine(true, dt, state.elapsedSec, state.gearIdx, 0.35, false, "grid");
  }
  if (t >= 0.9 && state.startLightsStage < 2) {
    state.startLightsStage = 2;
    state.shell.setStartLights("red2");
    state.sfx.play("light");
    state.sfx.play("rev");
  } else if (t >= 1.8 && state.startLightsStage < 3) {
    state.startLightsStage = 3;
    state.shell.setStartLights("red3");
    state.sfx.play("light");
    state.sfx.play("rev");
  } else if (t >= 2.7 && state.startLightsStage < 4) {
    state.startLightsStage = 4;
    state.shell.setStartLights("go");
    state.sfx.play("go");
    state.playing = true;
    state.viewMode = "3d";
    state.shell.setViewModeUi(false);
    state.actionCam = true;
    state.shell.setActionCamActive(true);
    state.scene.setActionCam(
      true,
      () => {
        state.actionCam = false;
        state.shell.setActionCamActive(false);
      },
      false,
    );
    updateHudIfDayChanged(state, true);
  } else if (t >= 3.6) {
    state.startLightsTimer = null;
    state.startLightsStage = 0;
    state.shell.setStartLights("off");
  }
}

function stepFinishDelay(state: CoordinatorState, dt: number): void {
  if (state.finishDelayTimer === null) return;
  state.finishDelayTimer -= dt;
  if (state.finishDelayTimer > 0) return;
  state.finishDelayTimer = null;
  state.shell.openFinishModal(state.totalShippedInRange, state.layout.stations.length, state.startDate, state.endDate);
}

function stepDinoGameFrame(state: CoordinatorState, dt: number): void {
  const prevDay = state.lastAudioDay;
  const res = state.game.step(dt, state.playheadDay, state.slice.startDay, state.slice.endDay, state.layout.stations);
  state.playheadDay = res.nextDay;
  if (res.justCompletedLap) state.lastAudioDay = state.playheadDay;
  else {
    triggerStationAudioCrossings(state, prevDay, state.playheadDay);
    state.lastAudioDay = state.playheadDay;
  }

  if (res.didJump) state.sfx.play("jump");
  if (res.justCompletedLap) state.sfx.play("lap");
  else if (res.justHitTurbo) state.sfx.play("turbo");
  else if (res.clearedMstone) state.sfx.play("clear");

  if (res.didBonk) {
    state.sfx.stopEngine();
    state.sfx.play("bonk");
    state.scene.triggerBonkShake();
    syncWakeLock(state);
  }

  const snap = state.game.snapshot(res.clearedMstone);
  if (state.game.gameOver) {
    state.sfx.stopEngine();
  } else {
    const activeIntensity = Math.min(1, state.lastLaneWaveCount / Math.max(1, state.slice.features.length * 0.25));
    state.sfx.updateEngine(
      true,
      dt,
      state.elapsedSec,
      state.game.turboActive ? 2 : 1,
      Math.max(0.55, activeIntensity),
      state.game.turboActive,
      "dino",
      snap.speedMult,
    );
  }

  state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, !state.game.gameOver, {
    y: state.game.dinoY,
    ducking: state.game.ducking,
    bonked: state.game.gameOver,
    squashX: state.game.squashX,
    squashY: state.game.squashY,
  });
  state.shell.updateDinoGameHud(snap, res.justHitTurbo, res.justCompletedLap);
  updateHudIfDayChanged(state, false);
}

function stepPlayingRaceFrame(state: CoordinatorState, dt: number): void {
  const prevDay = state.lastAudioDay;
  const daysPerSec = (state.slice.endDay - state.slice.startDay) / BASE_DURATION_SEC;
  state.playheadDay += dt * daysPerSec * GEAR_MULTS[state.gearIdx];
  const maxPlayDay = state.slice.endDay + 3.0;

  // Milestone, 2-week cadence shift, and deprecation/removal audio cues
  triggerStationAudioCrossings(state, prevDay, state.playheadDay);
  state.lastAudioDay = state.playheadDay;

  if (state.playheadDay >= maxPlayDay) {
    state.playheadDay = maxPlayDay;
    state.playing = false;
    state.actionCam = false;
    state.viewMode = "flat";
    state.sfx.stopEngine();
    state.sfx.play("finish");
    state.shell.setActionCamActive(false);
    state.shell.setViewModeUi(true);
    state.scene.setViewMode(true, false, true);
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, false);
    updateHudIfDayChanged(state, true);
    syncWakeLock(state);
    // Let the camera glide back slowly to the full 2D course before presenting the Finish modal
    state.finishDelayTimer = state.prefersReducedMotion ? 0.01 : 2.6;
    return;
  }
  updateHudIfDayChanged(state, false);
  const activeIntensity = Math.min(1, state.lastLaneWaveCount / Math.max(1, state.slice.features.length * 0.25));
  const isExpressEra = state.expressStartDay !== null && state.playheadDay >= state.expressStartDay;
  state.sfx.updateEngine(true, dt, state.elapsedSec, state.gearIdx, activeIntensity, isExpressEra);
  state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, state.playing);
}

function stepFrame(state: CoordinatorState, dt: number): void {
  state.scene.updateAmbient(state.elapsedSec, dt);

  if (state.startLightsTimer !== null) {
    stepStartLights(state, dt);
  }

  if (state.finishDelayTimer !== null) {
    stepFinishDelay(state, dt);
    return;
  }

  if (state.game.active) {
    stepDinoGameFrame(state, dt);
    return;
  }

  if (state.replay) {
    state.replay.elapsed += dt;
    const frac = Math.min(1, state.replay.elapsed / REPLAY_DURATION_SEC);
    state.playheadDay = state.replay.startDay + frac * (state.replay.endDay - state.replay.startDay);
    state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, frac < 1);
    updateHudIfDayChanged(state, frac >= 1);
    if (frac >= 1) {
      state.replay = null;
      syncWakeLock(state);
    }
    return;
  }

  if (state.playing && dt > 0) {
    stepPlayingRaceFrame(state, dt);
  } else if (state.startLightsTimer === null) {
    state.sfx.stopEngine();
  }
}

export function initChromiumTransit(): void {
  const mount = document.getElementById("voxel-mount");
  if (!mount) return;

  const reducedMql = window.matchMedia("(prefers-reduced-motion: reduce)");

  const urlTheme = new URLSearchParams(window.location.search).get("theme");
  const initialOverride: "night" | "day" | null =
    urlTheme === "night" || urlTheme === "day" ? urlTheme : readStoredTheme();
  // Always default to light (day) mode even on dark-mode devices unless explicitly opted into night mode.
  const initialNight = initialOverride === "night";
  const initialMuted = readStoredMuted();
  const initialSubtitles = readStoredSubtitles();
  if (initialNight) document.documentElement.dataset.theme = "night";
  syncThemeColorMeta(initialNight);

  const loader = mountQuantifiedLoader();
  const controller = new AbortController();
  const { signal } = controller;

  let stopLoop = () => {};
  let startLoop = () => {};
  let handleContextLostChange = (lost: boolean) => {
    if (lost) stopLoop();
    else startLoop();
  };

  let scene: VoxelTransitScene;
  try {
    scene = new VoxelTransitScene(mount, (lost) => handleContextLostChange(lost));
  } catch (err: unknown) {
    loader.showError(err instanceof Error ? err.message : "WebGL unavailable");
    return;
  }

  loadTimelineProgressive((progress) => loader.update(progress))
    .then(async (data) => {
      const initial = readUrlState(data.defaultRange.start, data.defaultRange.end);
      const safeCat = sanitizeCategory(initial.category, data);
      const slice = sliceDataset(data, parseMs(initial.start), parseMs(initial.end), safeCat);
      const layout = buildTransitWorldLayout(slice);
      const prefersReducedMotion = reducedMql.matches;
      const expressStartDay = findExpressStartDay(layout.stations);

      let startPlayhead = prefersReducedMotion ? slice.endDay : slice.startDay;
      if (initial.at) {
        const atDay = msToDayOffset(data.baseMs, parseMs(initial.at));
        if (Number.isFinite(atDay)) {
          startPlayhead = Math.max(slice.startDay, Math.min(slice.endDay + 3, atDay));
        }
      }

      const preFeature = initial.featureId ? (layout.packedByFid.get(initial.featureId)?.feature ?? null) : null;
      // Always show the intro modal on normal load/reload so the user gesture unlocks WebAudio cleanly!
      const shouldShowAbout = !initial.at && !preFeature && !initial.dinoGame;
      const shouldRunRaceIntro =
        !prefersReducedMotion && initial.view !== "flat" && !initial.at && !preFeature && !initial.dinoGame;
      const defaultActionCam =
        !prefersReducedMotion && initial.view !== "flat" && !initial.dinoGame && !shouldRunRaceIntro;

      const applySlice = async (newStart: string, newEnd: string, newCat: string) => {
        if (state.game.active) exitDinoMiniGame(state);
        cancelRaceTransitions(state);
        state.awaitingFirstStart = false;
        state.replay = null;
        state.category = sanitizeCategory(newCat, data);
        state.slice = sliceDataset(data, parseMs(newStart), parseMs(newEnd), state.category);
        state.startDate = formatIsoDate(dayOffsetToMs(data.baseMs, state.slice.startDay));
        state.endDate = formatIsoDate(dayOffsetToMs(data.baseMs, state.slice.endDay));
        state.shell.syncRange(state.startDate, state.endDate);
        state.layout = buildTransitWorldLayout(state.slice);
        state.totalShippedInRange = countTotalShippedInRange(state.layout);
        state.expressStartDay = findExpressStartDay(state.layout.stations);
        state.commentary = buildRunCommentaryScript(state.layout.stations, state.slice.startDay, state.slice.endDay);
        state.preStartCue = pickPreStartGridLine();
        state.playheadDay = state.playing ? state.slice.startDay : state.slice.endDay;
        state.lastAudioDay = state.playheadDay;
        state.hoveredFeature = null;
        state.previewFeature = null;

        // Close stale selection or Station Board when slice/lens changes
        const staleFeature = Boolean(state.selectedFeature && !state.layout.packedByFid.has(state.selectedFeature.id));
        const staleStation = state.selectedFeature === null && state.shell.isDrawerOpenOrMinimised();
        if (staleFeature || staleStation) {
          state.selectedFeature = null;
          state.shell.closeDrawer(false);
          state.scene.setDrawerOpen(false);
        }

        await state.scene.setLayout(state.layout);
        state.scene.updatePlayhead(state.playheadDay, state.elapsedSec, state.playing);
        state.shell.setFeaturesForSearch(state.slice.features);
        state.shell.setStationsForExplore(state.layout.stations);
        state.shell.setSeismograph(
          state.layout.activityBins,
          computeExpressFrac(state.layout, state.expressStartDay),
          state.isNight,
        );
        updateHudIfDayChanged(state, true);
        state.shell.announce(`Showing ${state.slice.features.length} features`);
        syncUrl(state);
        state.wakeLoop();
      };

      const applyTheme = async (night: boolean, persist: boolean) => {
        state.isNight = night;
        if (persist) {
          state.themeOverride = night ? "night" : "day";
          document.documentElement.dataset.theme = state.themeOverride;
          saveStoredTheme(state.themeOverride);
        }
        syncThemeColorMeta(night);
        state.shell.setNightUi(night);
        await state.scene.setNightMode(night);
        state.shell.setSeismograph(
          state.layout.activityBins,
          computeExpressFrac(state.layout, state.expressStartDay),
          night,
        );
        syncUrl(state);
        state.wakeLoop();
      };

      const shell = createTransitShell(
        data,
        { ...initial, category: safeCat },
        initialNight,
        initialMuted,
        initialSubtitles,
        {
          onRangeChange: (sDate, eDate) => void applySlice(sDate, eDate, state.category),
          onCategoryChange: (cat) => void applySlice(state.startDate, state.endDate, cat),
          onGearChange: (gearIdx) => {
            state.gearIdx = Math.max(0, Math.min(GEAR_MULTS.length - 1, gearIdx));
            state.shell.setActiveGear(state.gearIdx);
            state.sfx.play("gear", true);
          },
          onSelectFeature: (f, fromKeyboard) => {
            if (state.game.active) exitDinoMiniGame(state);
            cancelRaceTransitions(state);
            state.awaitingFirstStart = false;
            releaseActionCamInPlace(state);
            state.replay = null;
            state.selectedFeature = f;
            state.previewFeature = null;
            state.sfx.play("select", true);
            state.shell.openFeatureSheet(f, fromKeyboard);
            state.scene.setDrawerOpen(true);
            refreshSpotlight(state);
            syncUrl(state);
          },
          onSelectStation: (st, fromKeyboard) => {
            if (state.game.active) exitDinoMiniGame(state);
            cancelRaceTransitions(state);
            state.awaitingFirstStart = false;
            releaseActionCamInPlace(state);
            state.replay = null;
            state.selectedFeature = null;
            state.sfx.play("select", true);
            state.shell.openStationBoard(st, fromKeyboard);
            state.scene.setDrawerOpen(true);
            refreshSpotlight(state);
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
            syncUrl(state);
          },
          onThemeToggle: (night) => void applyTheme(night, true),
          onViewModeToggle: (flat) => {
            if (state.game.active) exitDinoMiniGame(state);
            cancelRaceTransitions(state);
            state.sfx.play("cam", true);
            state.viewMode = flat ? "flat" : "3d";
            state.scene.setViewMode(flat);
            syncUrl(state);
            state.wakeLoop();
          },
          onActionCamToggle: (active) => {
            if (state.game.active) exitDinoMiniGame(state);
            cancelRaceTransitions(state);
            state.sfx.play("cam", true);
            state.actionCam = active;
            if (active) {
              state.viewMode = "3d";
              state.shell.setViewModeUi(false);
            }
            state.scene.setActionCam(active, () => {
              state.actionCam = false;
              state.shell.setActionCamActive(false);
            });
            state.wakeLoop();
          },
          onDrawerMinimiseChange: (minimised) => {
            state.scene.setDrawerOpen(!minimised);
            state.wakeLoop();
          },
          onAboutFirstDismiss: () => {
            state.awaitingFirstStart = false;
            state.sfx.unlock();
            if (shouldRunRaceIntro && !state.game.active) {
              beginRaceStartSequence(state);
            } else if (!state.prefersReducedMotion && !state.game.active) {
              state.playing = true;
              updateHudIfDayChanged(state, true);
              syncWakeLock(state);
              state.wakeLoop();
            } else {
              updateHudIfDayChanged(state, true);
            }
          },
          onRestartTimeline: () => {
            state.sfx.unlock();
            beginRaceStartSequence(state);
          },
          onModalOpenChange: (open) => {
            state.modalOpen = open;
            if (open) state.sfx.stopEngine();
            syncWakeLock(state);
            if (open) stopLoop();
            else startLoop();
          },
          onStartDinoGame: () => startDinoMiniGame(state, true),
          onDinoRetry: () => startDinoMiniGame(state, true),
          onDinoExit: () => exitDinoMiniGame(state),
          onMuteToggle: (muted) => {
            state.sfx.muted = muted;
            if (muted) state.sfx.stopEngine();
            else state.sfx.unlock();
            saveStoredMuted(muted);
          },
          onSubtitlesToggle: (enabled) => {
            state.subtitlesEnabled = enabled;
            saveStoredSubtitles(enabled);
          },
        },
      );

      const sfx = new RetroSfx();
      sfx.muted = initialMuted;
      const state: CoordinatorState = {
        data,
        scene,
        shell,
        game: new DinoBarGame(),
        sfx,
        wakeLock: new ScreenWakeLockController(),
        startDate: formatIsoDate(dayOffsetToMs(data.baseMs, slice.startDay)),
        endDate: formatIsoDate(dayOffsetToMs(data.baseMs, slice.endDay)),
        category: safeCat,
        slice,
        layout,
        totalShippedInRange: countTotalShippedInRange(layout),
        expressStartDay,
        viewMode: initial.view === "flat" || shouldRunRaceIntro ? "flat" : "3d",
        themeOverride: initialOverride,
        isNight: initialNight,
        subtitlesEnabled: initialSubtitles,
        commentary: buildRunCommentaryScript(layout.stations, slice.startDay, slice.endDay),
        preStartCue: pickPreStartGridLine(),
        prefersReducedMotion,
        modalOpen: false,
        awaitingFirstStart: shouldShowAbout,
        playing: !prefersReducedMotion && !initial.at && !shouldShowAbout && !shouldRunRaceIntro,
        gearIdx: 1,
        actionCam: defaultActionCam,
        playheadDay: startPlayhead,
        lastHudDay: -99999,
        lastAudioDay: startPlayhead,
        lastLaneWaveCount: 0,
        lastOtCount: 0,
        lastShippingCount: 0,
        lastApprovedCount: 0,
        elapsedSec: 0,
        replay: null,
        startLightsTimer: null,
        startLightsStage: 0,
        finishDelayTimer: null,
        selectedFeature: null,
        hoveredFeature: null,
        previewFeature: null,
        wakeLoop: () => startLoop(),
      };

      handleContextLostChange = (lost) => {
        if (lost) {
          stopLoop();
          state.sfx.suspend();
          state.wakeLock.sync(false);
        } else {
          syncWakeLock(state);
          startLoop();
        }
      };

      scene.setReducedMotion(prefersReducedMotion);
      if (initialNight) await scene.setNightMode(true);
      if (state.viewMode === "flat") {
        scene.setViewMode(true, true);
        shell.setViewModeUi(true);
      }

      // Non-blocking chunked terrain & GPU setup with live Step 2/2 progress!
      await scene.setLayout(layout, (frac) => {
        loader.update({
          percent: Math.round(78 + frac * 21),
          label: "Step 2/2 · Building circuit & seasonal map",
          detail: `${Math.round(frac * 100)}%`,
        });
      });

      shell.setActiveGear(state.gearIdx);
      scene.updatePlayhead(state.playheadDay, 0, state.playing);
      if (state.actionCam) {
        shell.setActionCamActive(true);
        // Snap Action Cam immediately after syncing playhead so Frame 1 centers on the active peloton!
        scene.setActionCam(
          true,
          () => {
            state.actionCam = false;
            shell.setActionCamActive(false);
          },
          true,
        );
      }
      shell.setFeaturesForSearch(slice.features);
      shell.setStationsForExplore(layout.stations);
      shell.setSeismograph(layout.activityBins, computeExpressFrac(layout, expressStartDay), state.isNight);
      bindPointerInteractions(state, signal);
      bindPlaybackAndKeyboard(state, signal);
      updateHudIfDayChanged(state, true);

      if (preFeature) {
        state.selectedFeature = preFeature;
        shell.openFeatureSheet(preFeature, false);
        scene.setDrawerOpen(true);
        refreshSpotlight(state);
      } else if (initial.dinoGame) {
        startDinoMiniGame(state, false);
      }

      // rAF-debounced ResizeObserver (with no-op guard inside scene.resize -> zero Frame-2 flash!)
      let resizeRaf = 0;
      const ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (!cr) return;
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          scene.resize(cr.width, cr.height);
        });
      });
      ro.observe(mount);

      // Live OS preference listener (reduced motion)
      reducedMql.addEventListener(
        "change",
        (ev) => {
          state.prefersReducedMotion = ev.matches;
          scene.setReducedMotion(ev.matches);
          if (ev.matches && state.actionCam) {
            state.actionCam = false;
            shell.setActionCamActive(false);
            scene.setActionCam(false);
          }
          state.wakeLoop();
        },
        { signal },
      );

      // Paint Frame 1 cleanly BEFORE revealing canvas (and BEFORE opening About modal!)
      loader.update({ percent: 100, label: "Ready", detail: `${data.features.length} features` });
      scene.render(0.016);
      loader.hide();

      /* ---- SMART FRAME-PACED RAF LOOP (0 FPS behind modals / reduced-motion idle, 30 FPS mobile!) ---- */
      let rafId = 0;
      let lastTs = performance.now();
      let lastRenderTs = lastTs;

      stopLoop = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const shouldRunLoop = () => {
        if (document.visibilityState === "hidden" || state.modalOpen || scene.isContextLost) return false;
        if (
          state.prefersReducedMotion &&
          !state.playing &&
          !state.replay &&
          !state.game.active &&
          state.startLightsTimer === null &&
          state.finishDelayTimer === null &&
          !scene.isCameraAnimating
        ) {
          return false;
        }
        return true;
      };

      const tick = (ts: number) => {
        if (!shouldRunLoop()) {
          rafId = 0;
          return;
        }
        rafId = requestAnimationFrame(tick);

        const activeMotion =
          state.playing ||
          Boolean(state.replay) ||
          state.game.active ||
          state.actionCam ||
          state.startLightsTimer !== null ||
          state.finishDelayTimer !== null ||
          scene.isCameraAnimating;
        let minFrameMs = 0;
        if (!activeMotion) {
          minFrameMs = scene.isMobile ? 84 : 66; // ~12-15fps gentle idle ocean/cloud shimmer
        } else if (scene.isMobile && !state.game.active) {
          minFrameMs = 32; // Smooth 30fps on mobile (prevents 120Hz PowerVR GPU saturation!)
        }

        if (minFrameMs > 0 && ts - lastRenderTs < minFrameMs) return;
        const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
        lastTs = ts;
        lastRenderTs = ts;
        state.elapsedSec += dt;

        stepFrame(state, dt);
        scene.render(dt);
      };

      startLoop = () => {
        if (rafId !== 0 || !shouldRunLoop()) return;
        lastTs = performance.now();
        lastRenderTs = lastTs - 100;
        rafId = requestAnimationFrame(tick);
      };

      document.addEventListener(
        "visibilitychange",
        () => {
          state.wakeLock.handleVisibilityChange();
          if (document.visibilityState === "hidden") {
            stopLoop();
            state.sfx.suspend();
          } else {
            state.sfx.resumeIfUnlocked();
            startLoop();
          }
        },
        { signal },
      );

      // bfcache-safe pagehide / pageshow lifecycle
      window.addEventListener(
        "pagehide",
        (ev) => {
          stopLoop();
          state.sfx.suspend();
          state.wakeLock.sync(false);
          if (!ev.persisted) {
            if (resizeRaf) cancelAnimationFrame(resizeRaf);
            ro.disconnect();
            controller.abort();
            state.wakeLock.dispose();
            state.sfx.close();
            shell.dispose();
            scene.dispose();
          }
        },
        { signal },
      );

      window.addEventListener(
        "pageshow",
        (ev) => {
          if (ev.persisted) {
            syncWakeLock(state);
            startLoop();
          }
        },
        { signal },
      );

      if (shouldShowAbout) {
        // Opening About pauses RAF until user taps "Start watching" (zero background GPU burn!)
        shell.openAbout(true);
      } else if (shouldRunRaceIntro) {
        beginRaceStartSequence(state);
      } else {
        syncWakeLock(state);
        startLoop();
      }
    })
    .catch((err: unknown) => {
      loader.showError(err instanceof Error ? err.message : String(err));
    });
}
