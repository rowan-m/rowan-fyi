import * as game from "./_game";
import type {
  BoardCell,
  CellKind,
  DiveStatus,
  GameState,
  GeneratedBoard,
  GridArrowKey,
  HexDirection,
  SavedDailyAttempt,
  SavedDailyRun,
} from "./_game";
import { plural, pluralTries } from "./_game";
import * as store from "./_storage";

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T;
const isTouch = (pointerType: string): boolean =>
  pointerType === "touch" || (!pointerType && matchMedia("(pointer: coarse)").matches);
const setAttr = (el: Element, name: string, value: string): void => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};
const toggleAttr = (el: Element, name: string, on: boolean): void => {
  if (el.hasAttribute(name) !== on) el.toggleAttribute(name, on);
};
const setText = (el: Element, value: string): void => {
  if (el.textContent !== value) el.textContent = value;
};

const KIND_LABELS = new Map<CellKind, string>([
  ["start", "start buoy"],
  ["pier", "exit pier"],
  ["water", "deep water"],
  ["stone", "islet"],
  ["pearl", "pearl"],
  ["gem", "treasure chest"],
  ["beacon", "tide beacon"],
  ["raft", "timber raft"],
]);

const HAUL_HEADINGS = new Map<DiveStatus, string>([
  ["playing", "Haul"],
  ["escaped", "Banked"],
  ["stranded", "Salvaged"],
]);

const WARM_SPRITE_VARS = [
  "--sp-sprite-boat-e",
  "--sp-sprite-boat-ne",
  "--sp-sprite-boat-nw",
  "--sp-sprite-boat-w",
  "--sp-sprite-boat-sw",
  "--sp-sprite-raft-worn",
] as const;

const CSS_URL_RE = /url\(["']?([^"')]+)["']?\)/;

function warmActiveThemeSprites(): void {
  const styles = getComputedStyle(document.documentElement);
  for (const prop of WARM_SPRITE_VARS) {
    const match = CSS_URL_RE.exec(styles.getPropertyValue(prop));
    if (match?.[1]) {
      const img = new Image();
      img.src = match[1];
    }
  }
}

function scheduleWarmSprites(): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warmActiveThemeSprites, { timeout: 2000 });
  } else {
    window.setTimeout(warmActiveThemeSprites, 1000);
  }
}

function tileCenter(index: number): { x: number; y: number } {
  const { q, r } = game.HEX_COORDS.at(index) ?? { q: 0, r: 0 };
  return { x: 366 + 100 * (q + r * 0.5), y: 333.5 + 86.60254 * r };
}

function curvedPath(from: number, to: number, shift: number): string {
  const a = tileCenter(from);
  const b = tileCenter(to);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const bend = 14 + shift;
  return `M ${a.x} ${a.y} Q ${(a.x + b.x) / 2 - ((b.y - a.y) / len) * bend} ${(a.y + b.y) / 2 + ((b.x - a.x) / len) * bend} ${b.x} ${b.y}`;
}

function canNativeShare(): boolean {
  if (typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return true;
  try {
    return navigator.canShare({ title: "Atoll", text: "Atoll" });
  } catch {
    return false;
  }
}

function selectElementText(el: Element): void {
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function tileLabel(cell: BoardCell, durability: number, collected: boolean, current: boolean, legal: boolean): string {
  const sunk = cell.kind === "water" || (durability <= 0 && !current);
  const kind = KIND_LABELS.get(cell.kind) ?? cell.kind;
  const parts = [`Row ${cell.row + 1} tile ${cell.col + 1}`];
  if (cell.kind === "water") {
    parts.push("deep water, impassable");
  } else if (sunk) {
    parts.push(`sunk ${kind}, impassable`);
  } else if (cell.kind === "pier") {
    parts.push("exit pier, dock to bank haul");
  } else {
    parts.push(`${kind}, hop ${cell.jump}`);
    if (cell.points > 0) {
      if (collected) parts.push("collected");
      else if (cell.kind === "beacon") parts.push(`+${cell.points} pts, doubles docked haul`);
      else parts.push(`+${cell.points} pts`);
    }
    if (cell.kind === "raft") parts.push(`${plural(durability, "visit")} left`);
  }
  if (current) parts.push("current position");
  if (legal) parts.push("valid hop");
  return parts.join(", ");
}

function bindDialogFallbacks(): void {
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const isOutside = (dialog: HTMLDialogElement, e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll("dialog")) {
      let backdropDown = false;
      dialog.addEventListener("pointerdown", (e) => {
        backdropDown = e.target === dialog && isOutside(dialog, e);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (backdropDown && e.target === dialog && isOutside(dialog, e)) dialog.close();
        backdropDown = false;
      });
    }
  }
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    for (const btn of document.querySelectorAll<HTMLButtonElement>('[command="show-modal"]')) {
      const target = btn.getAttribute("commandfor");
      if (target) btn.addEventListener("click", () => $<HTMLDialogElement>(target).showModal());
    }
  }
}

export function initAtoll(): void {
  const grid = $("reef-grid");
  const boardCanvas = grid.parentElement as HTMLElement;
  const tileRefs = [...grid.querySelectorAll<HTMLButtonElement>(".reef-tile")].map((tile) => ({
    tile,
    jumpEl: tile.querySelector<HTMLElement>(".tile-jump") as HTMLElement,
    pillEl: tile.nextElementSibling as HTMLElement,
  }));
  const tileRefAt = (index: number) => tileRefs.at(index) as (typeof tileRefs)[number];
  const tileIndexOf = (target: EventTarget | null): number | null => {
    if (!(target instanceof Element)) return null;
    const tile =
      target.closest<HTMLButtonElement>(".reef-tile") ??
      (target.closest(".hop-confirm-pill")
        ? target.closest(".reef-cell")?.querySelector<HTMLButtonElement>(".reef-tile")
        : null);
    return tile ? Number(tile.dataset.index) : null;
  };

  const els = {
    announcer: $("game-announcer"),
    modeBadge: $("mode-badge"),
    modeToggleBtn: $("mode-toggle-btn"),
    modeToggleLabel: $("mode-toggle-label"),
    themeToggleBtn: $("theme-toggle-btn"),
    themeToggleLabel: $("theme-toggle-label"),
    newPracticeBtn: $("new-practice-btn"),
    statScoreLabel: $("stat-score-label"),
    statScoreValue: $("stat-score-value"),
    haulTargetNote: $("haul-target-note"),
    statMultiplier: $("stat-multiplier"),
    statMultiplierValue: $("stat-multiplier-value"),
    haulProgress: $<HTMLProgressElement>("haul-progress-bar"),
    divePill: $("dive-pill"),
    sailsPill: $("sails-pill"),
    tidePill: $("tide-pill"),
    helmBar: $("helm-bar"),
    resetDiveBtn: $<HTMLButtonElement>("reset-dive-btn"),
    prevRouteBtn: $("prev-route-btn"),
    postDiveBar: $("post-dive-bar"),
    togglePlayerRoute: $("toggle-player-route"),
    tryPracticeBtn: $("try-practice-btn"),
    signalStrip: $("signal-strip"),
    playerBoat: $("player-boat"),
    resultsDialog: $<HTMLDialogElement>("results-dialog"),
    rulesDialog: $<HTMLDialogElement>("rules-dialog"),
    resultsDiveSection: $("results-dive-section"),
    resultsTitle: $("results-title"),
    resultsSubtitle: $("results-subtitle"),
    resultsScoreNum: $("results-score-num"),
    resultsMaxNum: $("results-max-num"),
    resultsEfficiencyBar: $<HTMLProgressElement>("results-efficiency-bar"),
    resultsReceipt: $("results-receipt"),
    resultsNextBtn: $("results-next-btn"),
    receiptShareBtn: $("receipt-share-btn"),
    shareStatus: $("share-status"),
    statsPlayed: $("stats-played"),
    statsEscaped: $("stats-escaped"),
    statsStreak: $("stats-streak"),
    statsBest: $("stats-best"),
    nextReefCountdown: $("next-reef-countdown"),
  };

  const makeRouteLayer = (id: string) => {
    const group = $<SVGGElement>(id);
    return { group, paths: [...group.querySelectorAll("path")], lastKey: "" };
  };
  const routePrev = makeRouteLayer("route-layer-prev");
  const routePlayer = makeRouteLayer("route-layer-player");

  let state: GameState;
  let attempts: SavedDailyAttempt[] = [];
  let shownTry = 1;
  let newBest = false;
  let facing: HexDirection = "SE";
  let note = "";
  let scout: number | null = null;
  let armed: number | null = null;
  let showPrev = false;
  let showWake = true;
  let lastPointer = "mouse";
  let resultsTimer = 0;
  let countdownTimer = 0;
  let shareStatusTimer = 0;
  let announceRaf = 0;
  let practiceCounter = 0;

  const playing = (): boolean => state.status === "playing";
  const announce = (msg: string): void => {
    window.cancelAnimationFrame(announceRaf);
    els.announcer.textContent = "";
    if (!msg) return;
    announceRaf = window.requestAnimationFrame(() => {
      els.announcer.textContent = msg;
    });
  };
  const setFocus = (index: number): void => {
    for (const [i, { tile }] of tileRefs.entries()) {
      const next = i === index ? 0 : -1;
      if (tile.tabIndex !== next) tile.tabIndex = next;
    }
  };
  const clearScorePops = (): void => {
    for (const pop of boardCanvas.querySelectorAll(".score-pop")) pop.remove();
  };

  function spawnScorePop(index: number, pointsEarned: number, beaconEarned: boolean): void {
    if ((pointsEarned <= 0 && !beaconEarned) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const pop = document.createElement("span");
    pop.className = "score-pop";
    pop.ariaHidden = "true";
    pop.textContent = beaconEarned ? `+${pointsEarned} · ×2!` : `+${pointsEarned}`;
    if (beaconEarned || pointsEarned >= 150) pop.dataset.tone = "gold";
    const pos = tileCenter(index);
    pop.style.insetInlineStart = `${(pos.x / 732) * 100}%`;
    pop.style.insetBlockStart = `${(pos.y / 667) * 100}%`;
    const removePop = () => pop.remove();
    pop.addEventListener("animationend", removePop, { once: true });
    pop.addEventListener("animationcancel", removePop, { once: true });
    boardCanvas.append(pop);
  }

  /* ---------- Session flow ---------- */

  function loadChart(board: GeneratedBoard, saved: SavedDailyRun | null): void {
    window.clearTimeout(resultsTimer);
    clearScorePops();
    attempts = saved?.attempts ?? [];
    const active = saved?.activeMoves ?? [];
    const latest = attempts.at(-1);
    if (active.length > 0) {
      state = game.replayRoute(board, active);
      shownTry = attempts.length + 1;
    } else if (latest) {
      state = game.replayRoute(board, latest.moves);
      shownTry = latest.tryNumber;
    } else {
      state = game.createGameState(board);
      shownTry = 1;
    }
    const last = state.moves.at(-1);
    facing = (last && game.hexDirection(last.from, last.to)) || "SE";
    newBest = showPrev = false;
    showWake = true;
    note = "";
    scout = armed = null;
    setFocus(state.currentIndex);
    if (document.activeElement instanceof HTMLElement && grid.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    render();
  }

  const loadDaily = (): void => {
    const today = game.formatUtcDate();
    loadChart(game.generateDailyBoard(today), store.getSavedDailyRun(today));
  };

  const loadPractice = (): void => {
    practiceCounter++;
    loadChart(game.generatePracticeBoard(`${Date.now()}-${practiceCounter}`), null);
    announce("New practice chart ready.");
  };

  function rolloverDailyIfNeeded(): boolean {
    if (state.board.mode !== "daily" || game.formatUtcDate() === state.board.dateStr) return false;
    if (els.resultsDialog.open) els.resultsDialog.close();
    loadDaily();
    announce("A new daily reef has arrived!");
    return true;
  }

  function recordAttempt(abandoned: boolean): void {
    const prevBest = store.bestAttempt(attempts);
    if (state.board.mode === "daily") {
      const updated = abandoned ? store.abandonDailyTry(state) : store.recordDailyCompletion(state);
      attempts = store.findDailyRun(updated, state.board.dateStr)?.attempts ?? attempts;
    } else {
      const status = abandoned || state.status === "stranded" ? "stranded" : "escaped";
      const score = abandoned ? game.computeSalvagedScore(state.rawPoints) : state.finalScore;
      attempts = [...attempts, store.createAttempt(state, status, score, attempts.length + 1)];
    }
    const latest = attempts.at(-1);
    shownTry = latest?.tryNumber ?? attempts.length;
    newBest = Boolean(latest && prevBest && latest.finalScore > 0 && game.compareRuns(latest, prevBest) > 0);
  }

  function startNewTry(prefix = "", fromKeyboard = false): void {
    window.clearTimeout(resultsTimer);
    clearScorePops();
    state = game.createGameState(state.board);
    shownTry = attempts.length + 1;
    newBest = showPrev = false;
    showWake = true;
    facing = "SE";
    note = "";
    scout = armed = null;
    setFocus(game.START_INDEX);
    if (fromKeyboard) {
      tileRefAt(game.START_INDEX).tile.focus();
    } else if (document.activeElement instanceof HTMLElement && grid.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    announce(`${prefix}Try #${shownTry} ready from the start buoy.`);
    render();
  }

  function abandonTry(fromKeyboard = false): void {
    if (!playing() || state.moves.length === 0) return;
    recordAttempt(true);
    startNewTry(`Try #${attempts.length} ended early (50% salvaged). `, fromKeyboard);
  }

  function commitMove(target: number): void {
    const next = game.applyMove(state, target);
    if (next === state) return;
    facing = game.hexDirection(state.currentIndex, target) ?? facing;
    state = next;
    note = "";
    armed = null;
    scout = playing() && !isTouch(lastPointer) ? target : null;
    setFocus(target);
    const move = state.moves.at(-1);
    if (move) spawnScorePop(target, move.pointsEarned, move.beaconEarned);

    if (playing()) {
      store.recordDailyProgress(state);
      announce(`Sailed to row ${(state.board.cells.at(target)?.row ?? 0) + 1}. Haul ${state.finalScore}.`);
    } else {
      recordAttempt(false);
      announce(signalText());
      resultsTimer = window.setTimeout(() => {
        if (!document.querySelector("dialog[open]")) openResults();
      }, 500);
    }
    render();
  }

  /* ---------- Input ---------- */

  const canScout = (index: number): boolean => index === state.currentIndex || (state.durability.at(index) ?? 0) > 0;

  function setScout(next: number | null, nextArmed = armed): void {
    if (next === scout && nextArmed === armed) return;
    scout = next;
    armed = nextArmed;
    renderScout();
  }

  function onGridClick(e: MouseEvent): void {
    const index = tileIndexOf(e.target);
    if (index === null) return;
    setFocus(index);
    if (!playing()) return;

    const legalSet = new Set(game.getLegalMoves(state));
    const legal = legalSet.has(index);
    const touchInput = e.detail !== 0 && isTouch(lastPointer);

    if (legal && (!touchInput || armed === index)) {
      commitMove(index);
    } else if (legal) {
      armed = scout = index;
      note = "";
      announce("Previewing moves from here. Tap again to jump.");
      renderScout(legalSet);
      renderSignal();
    } else if (touchInput && canScout(index)) {
      armed = null;
      scout = scout === index ? null : index;
      note = "";
      renderScout(legalSet);
      renderSignal();
    } else {
      const jump = state.board.cells.at(state.currentIndex)?.jump ?? 1;
      armed = scout = null;
      note = `Jump exactly ${plural(jump, "space")} in a straight line to an active tile.`;
      announce(note);
      renderScout(legalSet);
      renderSignal();
    }
  }

  function onGridKeyDown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.key.startsWith("Arrow")) return;
    const from = tileIndexOf(e.target);
    const next = from === null ? null : game.findAdjacentHexIndex(from, e.key as GridArrowKey);
    if (next === null) return;
    e.preventDefault();
    setFocus(next);
    if (playing()) setScout(next);
    tileRefAt(next).tile.focus();
  }

  function bindEvents(): void {
    grid.addEventListener("click", onGridClick);
    grid.addEventListener("keydown", onGridKeyDown);
    grid.addEventListener("pointerdown", (e) => (lastPointer = e.pointerType));
    grid.addEventListener("pointerover", (e) => {
      if (isTouch(e.pointerType) || !playing()) return;
      const i = tileIndexOf(e.target);
      setScout(i !== null && canScout(i) ? i : null);
    });
    grid.addEventListener("pointerleave", (e) => !isTouch(e.pointerType) && setScout(null));
    grid.addEventListener("focusin", (e) => {
      const i = tileIndexOf(e.target);
      if (playing() && i !== null && canScout(i) && (e.target as Element).matches(":focus-visible")) setScout(i);
    });
    grid.addEventListener("focusout", (e) => {
      if (!grid.contains(e.relatedTarget as Node | null) && !grid.matches(":hover")) setScout(null);
    });
    document.addEventListener("pointerdown", (e) => !grid.contains(e.target as Node) && setScout(null, null));

    const applyTheme = (cdrom: boolean): void => {
      if (cdrom) document.documentElement.dataset.theme = "cdrom";
      else delete document.documentElement.dataset.theme;
      els.themeToggleBtn.ariaPressed = String(cdrom);
      els.themeToggleBtn.ariaLabel = cdrom ? "Switch to hi-res mode" : "Switch to low-res mode";
      els.themeToggleLabel.textContent = cdrom ? "Hi-Res" : "Low-Res";
      try {
        localStorage.setItem("atoll:theme", cdrom ? "cdrom" : "modern");
      } catch {
        // Storage unavailable.
      }
      scheduleWarmSprites();
    };
    applyTheme(document.documentElement.dataset.theme === "cdrom");

    const clicks: [string, (e: MouseEvent) => void][] = [
      ["mode-toggle-btn", () => (state.board.mode === "daily" ? loadPractice() : loadDaily())],
      [
        "theme-toggle-btn",
        () => {
          const next = document.documentElement.dataset.theme !== "cdrom";
          applyTheme(next);
          announce(next ? "Low-res mode enabled." : "Hi-res mode enabled.");
        },
      ],
      ["new-practice-btn", loadPractice],
      ["try-practice-btn", loadPractice],
      ["reset-dive-btn", (e) => abandonTry(e.detail === 0)],
      ["next-dive-btn", (e) => startNewTry("", e.detail === 0)],
      ["stats-btn", openResults],
      ["open-results-btn", openResults],
      [
        "results-next-btn",
        (e) => {
          const fromKeyboard = e.detail === 0;
          els.resultsDialog.close();
          if (playing() && state.moves.length > 0) abandonTry(fromKeyboard);
          else startNewTry("", fromKeyboard);
        },
      ],
      [
        "prev-route-btn",
        () => {
          showPrev = !showPrev;
          announce(showPrev ? "Showing previous route." : "Hid previous route.");
          render();
        },
      ],
      [
        "toggle-player-route",
        () => {
          showWake = !showWake;
          render();
        },
      ],
      ["receipt-copy-btn", () => void copyReceipt()],
      ["receipt-share-btn", () => void shareReceipt()],
    ];
    for (const [id, fn] of clicks) $(id).addEventListener("click", fn);
    els.receiptShareBtn.hidden = !canNativeShare();

    bindDialogFallbacks();

    els.resultsDialog.addEventListener("close", () => {
      window.clearInterval(countdownTimer);
      window.clearTimeout(shareStatusTimer);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") rolloverDailyIfNeeded();
    });
  }

  /* ---------- Rendering ---------- */

  function renderScout(legal = new Set(game.getLegalMoves(state))): void {
    const scouted = new Set(playing() && scout !== null ? game.getScoutMovesFromTile(state, scout) : []);
    for (const cell of state.board.cells) {
      const { tile, pillEl } = tileRefAt(cell.index);
      const isArmed = armed === cell.index && legal.has(cell.index);
      toggleAttr(tile, "data-armed-hop", isArmed);
      toggleAttr(tile, "data-scout-origin", playing() && scout === cell.index);
      toggleAttr(tile, "data-scout-target", scouted.has(cell.index));
      if (pillEl.hidden !== !isArmed) pillEl.hidden = !isArmed;
      if (isArmed) setText(pillEl, cell.kind === "pier" ? "DOCK ✓" : "HOP ✓");
    }
  }

  function renderTiles(): void {
    const legal = new Set(game.getLegalMoves(state));
    for (const cell of state.board.cells) {
      const { tile, jumpEl } = tileRefAt(cell.index);
      const durability = state.durability.at(cell.index) ?? 0;
      const collected = Boolean(state.collected.at(cell.index));
      const current = cell.index === state.currentIndex;
      const sunk = cell.kind === "water" || (durability <= 0 && !current);
      setAttr(tile, "data-kind", cell.kind);
      if (cell.jump > 0) setAttr(tile, "data-tier", String(Math.min(4, cell.jump)));
      else tile.removeAttribute("data-tier");
      setAttr(tile, "data-durability", String(durability));
      toggleAttr(tile, "data-sunk", sunk);
      toggleAttr(tile, "data-current", current);
      if (sunk) setAttr(tile, "aria-disabled", "true");
      else tile.removeAttribute("aria-disabled");
      setAttr(tile, "aria-label", tileLabel(cell, durability, collected, current, legal.has(cell.index)));
      let jumpText = cell.kind === "pier" ? "EXIT" : String(cell.jump);
      if (sunk) jumpText = "";
      setText(jumpEl, jumpText);
    }
    renderScout(legal);
  }

  function drawRoute(layer: typeof routePrev, segments: readonly { from: number; to: number }[], shift: number): void {
    const hide = segments.length === 0;
    if (layer.group.hasAttribute("hidden") !== hide) layer.group.toggleAttribute("hidden", hide);
    if (hide) {
      layer.lastKey = "";
      return;
    }
    const key = segments.map((s) => `${s.from}-${s.to}`).join(",");
    if (key === layer.lastKey) return;
    layer.lastKey = key;
    const d = segments.map((s) => curvedPath(s.from, s.to, shift)).join(" ");
    for (const path of layer.paths) setAttr(path, "d", d);
  }

  function signalText(): string {
    const hops = plural(state.moves.length, "hop");
    if (state.status === "stranded") return `Stranded after ${hops} — 50% salvaged`;
    if (state.status === "playing") return note;
    const { title } = game.getRankTitle("escaped", state.efficiencyPct);
    return `${title} — ${state.efficiencyPct}% in ${hops}${newBest ? " · New Best!" : ""}`;
  }

  function renderSignal(): void {
    const signal = signalText();
    els.signalStrip.hidden = !signal;
    els.signalStrip.dataset.tone = state.status === "escaped" ? "good" : "alert";
    setText(els.signalStrip, signal);
  }

  function render(): void {
    const { board, status, moves, finalScore, efficiencyPct, beaconsHit } = state;
    const isDaily = board.mode === "daily";
    const best = store.bestAttempt(attempts);
    const prev = playing() ? attempts.at(-1) : undefined;

    setText(els.modeBadge, isDaily ? `No. ${board.puzzleNumber}` : "Practice");
    setText(els.modeToggleLabel, isDaily ? "Practice" : "Daily");
    els.modeToggleBtn.ariaLabel = isDaily ? "Switch to Practice mode" : "Return to Daily puzzle";
    els.newPracticeBtn.hidden = isDaily;

    setText(els.statScoreLabel, HAUL_HEADINGS.get(status) ?? "");
    setText(els.statScoreValue, game.formatScore(finalScore));
    setText(els.haulTargetNote, `/ ${game.formatScore(board.solution.maxScore)} MAX`);
    els.statMultiplier.hidden = beaconsHit === 0;
    setText(els.statMultiplierValue, `×${1 + beaconsHit}`);
    els.haulProgress.value = efficiencyPct;
    els.haulProgress.style.setProperty("--haul-pct", String(efficiencyPct));

    setText(els.divePill, `Try #${playing() ? attempts.length + 1 : shownTry}`);
    setText(els.sailsPill, plural(moves.length, "Hop"));
    const urgent = !playing() && newBest;
    let tideText = best ? `Best ${game.formatScore(best.finalScore)} · ${plural(best.hops, "hop")}` : "";
    if (urgent) tideText = "New Best!";
    setText(els.tidePill, tideText);
    toggleAttr(els.tidePill, "data-urgent", urgent);
    els.tidePill.hidden = !tideText;

    els.helmBar.hidden = !playing();
    els.resetDiveBtn.disabled = moves.length === 0;
    els.prevRouteBtn.hidden = !prev;
    els.prevRouteBtn.ariaPressed = String(showPrev);
    els.postDiveBar.hidden = playing();
    els.togglePlayerRoute.ariaPressed = String(showWake);
    setText(els.tryPracticeBtn, isDaily ? "Practice" : "New Chart");

    renderSignal();
    renderTiles();
    drawRoute(routePrev, prev && showPrev ? game.routeToSegments(prev.moves) : [], -9);
    drawRoute(routePlayer, showWake ? moves : [], 0);
    Object.assign(els.playerBoat.dataset, { facing, status });
    const pos = tileCenter(state.currentIndex);
    els.playerBoat.style.setProperty("--bx", `${(pos.x / 732) * 100}cqi`);
    els.playerBoat.style.setProperty("--by", `${(pos.y / 732) * 100}cqi`);
  }

  /* ---------- Logbook & sharing ---------- */

  function setShareStatus(msg: string): void {
    window.clearTimeout(shareStatusTimer);
    setText(els.shareStatus, msg);
    if (msg) {
      shareStatusTimer = window.setTimeout(() => {
        setText(els.shareStatus, "");
      }, 3000);
    }
  }

  function buildShareData(): { title: string; text: string } | null {
    const best = store.bestAttempt(attempts);
    if (!best) return null;
    const target = game.replayRoute(state.board, best.moves);
    return {
      title: game.shareTitle(target),
      text: game.formatShareReceipt(target, attempts.length),
    };
  }

  function openResults(): void {
    window.clearTimeout(resultsTimer);
    const stats = store.loadStats();
    const best = store.bestAttempt(attempts);
    els.resultsDiveSection.hidden = !best;

    if (best) {
      const bestState = game.replayRoute(state.board, best.moves);
      const header = playing() ? bestState : state;
      const rank = game.getRankTitle(header.status, header.efficiencyPct);
      setText(els.resultsTitle, rank.title);
      setText(els.resultsSubtitle, rank.summary);
      const bestLine = `${game.formatScore(best.finalScore)} pts (${best.efficiencyPct}%)`;
      const bestTag = newBest ? " · New Best!" : "";
      setText(
        els.resultsScoreNum,
        !playing() && shownTry !== best.tryNumber
          ? `This try: ${game.formatScore(state.finalScore)} pts · Best: ${bestLine}`
          : `${bestLine} · ${plural(best.hops, "hop")} · ${pluralTries(attempts.length)}${bestTag}`,
      );
      setText(els.resultsMaxNum, `Max: ${game.formatScore(state.board.solution.maxScore)} pts`);
      els.resultsEfficiencyBar.value = header.efficiencyPct;
      setText(els.resultsReceipt, game.formatShareReceipt(bestState, attempts.length));
    } else {
      setText(els.resultsTitle, "Captain’s Logbook");
      setText(els.resultsReceipt, "");
    }

    setText(els.statsPlayed, String(stats.played));
    setText(els.statsEscaped, stats.played > 0 ? `${Math.round((stats.escaped / stats.played) * 100)}%` : "0%");
    setText(els.statsStreak, String(stats.currentStreak));
    setText(els.statsBest, game.formatScore(stats.bestScore));
    setShareStatus("");

    els.resultsNextBtn.hidden = playing() && state.moves.length === 0;
    setText(els.resultsNextBtn, playing() ? "New Try" : "Try Again");

    window.clearInterval(countdownTimer);
    if (state.board.mode === "daily") {
      const tick = () => {
        if (rolloverDailyIfNeeded()) return;
        setText(els.nextReefCountdown, `Next daily reef in ${game.formatTimeUntilNextUtcDay()}`);
      };
      tick();
      els.nextReefCountdown.hidden = false;
      countdownTimer = window.setInterval(tick, 1000);
    } else {
      els.nextReefCountdown.hidden = true;
    }

    if (!els.resultsDialog.open) els.resultsDialog.showModal();
  }

  async function copyReceipt(): Promise<void> {
    const data = buildShareData();
    if (!data) return;
    try {
      if (typeof navigator.clipboard?.writeText === "function") {
        await navigator.clipboard.writeText(data.text);
        setShareStatus("Copied to clipboard!");
        return;
      }
    } catch {
      // Fall back to selecting the receipt preview.
    }
    selectElementText(els.resultsReceipt);
    setShareStatus("Selected — press Ctrl/Cmd+C to copy.");
  }

  async function shareReceipt(): Promise<void> {
    const data = buildShareData();
    if (!data || typeof navigator.share !== "function") return;
    try {
      // Trailing newline prevents OS share-sheet copy actions that split off a
      // trailing URL from discarding the rest of the receipt text.
      await navigator.share({ title: data.title, text: `${data.text}\n` });
      setShareStatus("Shared!");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setShareStatus("Could not share.");
    }
  }

  bindEvents();
  loadDaily();
  window.requestAnimationFrame(() => {
    toggleAttr(els.playerBoat, "data-ready", true);
  });
  const initialStats = store.loadStats();
  let isEmbedded: boolean;
  try {
    isEmbedded = window.self !== window.top;
  } catch {
    isEmbedded = true;
  }
  if (!isEmbedded && initialStats.played === 0 && Object.keys(initialStats.dailyRuns).length === 0) {
    els.rulesDialog.showModal();
  }
}
