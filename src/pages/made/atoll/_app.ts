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
import * as store from "./_storage";

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T;
const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
const isTouch = (pointerType: string): boolean =>
  pointerType === "touch" || pointerType === "pen" || matchMedia("(pointer: coarse)").matches;
const setAttr = (el: Element, name: string, value: string): void => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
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

export function initAtoll(): void {
  const grid = $("reef-grid");
  const tiles = [...grid.querySelectorAll<HTMLButtonElement>(".reef-tile")];
  const tileAt = (index: number): HTMLButtonElement => tiles.at(index) as HTMLButtonElement;
  const tileIndexOf = (target: EventTarget | null): number | null => {
    const tile = target instanceof Element ? target.closest<HTMLButtonElement>(".reef-tile") : null;
    return tile ? Number(tile.dataset.index) : null;
  };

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
  let practiceCounter = 0;

  const playing = (): boolean => state.status === "playing";
  const announce = (msg: string): void => {
    $("game-announcer").textContent = msg;
  };
  const setFocus = (index: number): void => {
    for (const [i, tile] of tiles.entries()) {
      const next = i === index ? 0 : -1;
      if (tile.tabIndex !== next) tile.tabIndex = next;
    }
  };

  function spawnScorePop(index: number, pointsEarned: number, beaconEarned: boolean): void {
    if ((pointsEarned <= 0 && !beaconEarned) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const pop = document.createElement("span");
    pop.className = "score-pop";
    pop.ariaHidden = "true";
    pop.textContent = beaconEarned ? `+${pointsEarned} · ×2!` : `+${pointsEarned}`;
    if (beaconEarned || pointsEarned >= 150) pop.dataset.tone = "gold";
    const pos = tileCenter(index);
    pop.style.left = `${(pos.x / 732) * 100}%`;
    pop.style.top = `${(pos.y / 667) * 100}%`;
    pop.addEventListener("animationend", () => pop.remove(), { once: true });
    grid.parentElement?.append(pop);
  }

  /* ---------- Session flow ---------- */

  function loadChart(board: GeneratedBoard, saved: SavedDailyRun | null): void {
    window.clearTimeout(resultsTimer);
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

  function recordAttempt(abandoned: boolean): void {
    const prevBest = store.bestAttempt(attempts);
    if (state.board.mode === "daily") {
      if (abandoned) store.abandonDailyTry(state);
      else store.recordDailyCompletion(state);
      attempts = store.getSavedDailyRun(state.board.dateStr)?.attempts ?? attempts;
    } else {
      const status = abandoned || state.status === "stranded" ? "stranded" : "escaped";
      const score = abandoned ? game.computeSalvagedScore(state.rawPoints) : state.finalScore;
      attempts = [...attempts, store.createAttempt(state, status, score, attempts.length + 1)];
    }
    const latest = attempts.at(-1);
    shownTry = latest?.tryNumber ?? attempts.length;
    newBest = Boolean(latest && (!prevBest || game.compareRuns(latest, prevBest) > 0));
  }

  function startNewTry(prefix = ""): void {
    window.clearTimeout(resultsTimer);
    state = game.createGameState(state.board);
    shownTry = attempts.length + 1;
    newBest = showPrev = false;
    showWake = true;
    facing = "SE";
    note = "";
    scout = armed = null;
    setFocus(game.START_INDEX);
    announce(`${prefix}Try #${shownTry} ready from the start buoy.`);
    render();
  }

  function abandonTry(): void {
    if (!playing() || state.moves.length === 0) return;
    recordAttempt(true);
    startNewTry(`Try #${attempts.length} ended early (50% salvaged). `);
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
      resultsTimer = window.setTimeout(openResults, 500);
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

    const legal = game.getLegalMoves(state).includes(index);
    const touchInput = e.detail !== 0 && isTouch(lastPointer);

    if (legal && (!touchInput || armed === index)) {
      commitMove(index);
    } else if (legal) {
      armed = scout = index;
      note = "";
      announce("Previewing moves from here. Tap again to jump.");
      render();
    } else if (touchInput && canScout(index)) {
      armed = null;
      scout = scout === index ? null : index;
      note = "";
      render();
    } else {
      const jump = state.board.cells.at(state.currentIndex)?.jump ?? 1;
      armed = scout = null;
      note = `Jump exactly ${plural(jump, "space")} in a straight line to an active tile.`;
      announce(note);
      render();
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
    tileAt(next).focus();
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
      const btn = $("theme-toggle-btn");
      btn.ariaPressed = String(cdrom);
      btn.ariaLabel = cdrom ? "Switch to hi-res mode" : "Switch to low-res mode";
      $("theme-toggle-label").textContent = cdrom ? "Hi-Res" : "Low-Res";
      for (const img of document.querySelectorAll<HTMLImageElement>("img[data-cdrom-src]")) {
        const nextSrc = cdrom ? img.dataset.cdromSrc : img.dataset.hiSrc;
        if (nextSrc && img.getAttribute("src") !== nextSrc) img.src = nextSrc;
      }
      try {
        localStorage.setItem("atoll:theme", cdrom ? "cdrom" : "modern");
      } catch {
        // Storage unavailable.
      }
    };
    applyTheme(document.documentElement.dataset.theme === "cdrom");

    const clicks: [string, () => void][] = [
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
      ["reset-dive-btn", abandonTry],
      ["next-dive-btn", () => startNewTry()],
      ["stats-btn", openResults],
      ["open-results-btn", openResults],
      [
        "results-next-btn",
        () => {
          $<HTMLDialogElement>("results-dialog").close();
          if (playing() && state.moves.length > 0) abandonTry();
          else startNewTry();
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
    $("receipt-share-btn").hidden = !canNativeShare();

    // Fallbacks for browsers without dialog[closedby] or invoker commands.
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      for (const dialog of document.querySelectorAll("dialog")) {
        dialog.addEventListener("click", (e) => {
          if (e.target !== dialog) return;
          const r = dialog.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
        });
      }
    }
    if (!("commandForElement" in HTMLButtonElement.prototype)) {
      for (const btn of document.querySelectorAll<HTMLButtonElement>('[command="show-modal"]')) {
        const target = btn.getAttribute("commandfor");
        if (target) btn.addEventListener("click", () => $<HTMLDialogElement>(target).showModal());
      }
    }

    $<HTMLDialogElement>("results-dialog").addEventListener("close", () => {
      window.clearInterval(countdownTimer);
      window.clearTimeout(shareStatusTimer);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || state.board.mode !== "daily") return;
      if (game.formatUtcDate() === state.board.dateStr) return;
      const resultsDialog = $<HTMLDialogElement>("results-dialog");
      if (resultsDialog.open) resultsDialog.close();
      loadDaily();
      announce("A new daily reef has arrived!");
    });
  }

  /* ---------- Rendering ---------- */

  function tileLabel(cell: BoardCell, durability: number, current: boolean, legal: boolean): string {
    const sunk = cell.kind === "water" || (durability <= 0 && !current);
    const kind = KIND_LABELS.get(cell.kind) ?? cell.kind;
    const parts = [`Row ${cell.row + 1} tile ${cell.col + 1}`];
    if (cell.kind === "water") parts.push("deep water, impassable");
    else if (sunk) parts.push(`sunk ${kind}, impassable`);
    else if (cell.kind === "pier") parts.push("exit pier, dock to bank haul");
    else parts.push(`${kind}, hop ${cell.jump}`);
    if (current) parts.push("current position");
    if (legal) parts.push("valid hop");
    return parts.join(", ");
  }

  function renderScout(): void {
    const legal = new Set(game.getLegalMoves(state));
    const scouted = new Set(playing() && scout !== null ? game.getScoutMovesFromTile(state, scout) : []);
    for (const cell of state.board.cells) {
      const tile = tileAt(cell.index);
      const isArmed = armed === cell.index && legal.has(cell.index);
      setAttr(tile, "data-armed-hop", String(isArmed));
      setAttr(tile, "data-scout-origin", String(playing() && scout === cell.index));
      setAttr(tile, "data-scout-target", String(scouted.has(cell.index)));
      const pill = tile.nextElementSibling as HTMLElement;
      if (pill.hidden !== !isArmed) pill.hidden = !isArmed;
      if (isArmed) setText(pill, cell.kind === "pier" ? "DOCK ✓" : "HOP ✓");
    }
  }

  function renderTiles(): void {
    const legal = new Set(game.getLegalMoves(state));
    for (const cell of state.board.cells) {
      const tile = tileAt(cell.index);
      const durability = state.durability.at(cell.index) ?? 0;
      const current = cell.index === state.currentIndex;
      const sunk = cell.kind === "water" || (durability <= 0 && !current);
      setAttr(tile, "data-kind", cell.kind);
      setAttr(tile, "data-tier", String(Math.min(4, cell.jump)));
      setAttr(tile, "data-durability", String(durability));
      setAttr(tile, "data-sunk", String(sunk));
      setAttr(tile, "data-current", String(current));
      setAttr(tile, "aria-label", tileLabel(cell, durability, current, legal.has(cell.index)));
      let jumpText = cell.kind === "pier" ? "EXIT" : String(cell.jump);
      if (sunk) jumpText = "";
      setText(tile.querySelector(".tile-jump") as HTMLElement, jumpText);
    }
    renderScout();
  }

  function drawRoute(layerId: string, segments: { from: number; to: number }[], shift: number): void {
    const layer = $<SVGGElement>(layerId);
    const hide = segments.length === 0;
    if (layer.hasAttribute("hidden") !== hide) layer.toggleAttribute("hidden", hide);
    if (hide) return;
    const d = segments.map((s) => curvedPath(s.from, s.to, shift)).join(" ");
    for (const path of layer.querySelectorAll("path")) setAttr(path, "d", d);
  }

  function signalText(): string {
    const hops = plural(state.moves.length, "hop");
    if (state.status === "stranded") return `Stranded after ${hops} — 50% salvaged`;
    if (state.status === "playing") return note;
    const { title } = game.getRankTitle("escaped", state.efficiencyPct);
    return `${title} — ${state.efficiencyPct}% in ${hops}${newBest ? " · New Best!" : ""}`;
  }

  function render(): void {
    const { board, status, moves, finalScore, efficiencyPct, beaconsHit } = state;
    const isDaily = board.mode === "daily";
    const best = store.bestAttempt(attempts);
    const prev = playing() ? attempts.at(-1) : undefined;

    $("mode-badge").textContent = isDaily ? `No. ${board.puzzleNumber}` : "Practice";
    $("mode-toggle-label").textContent = isDaily ? "Practice" : "Daily";
    $("mode-toggle-btn").ariaLabel = isDaily ? "Switch to Practice mode" : "Return to Daily puzzle";
    $("new-practice-btn").hidden = isDaily;

    $("stat-score-label").textContent = HAUL_HEADINGS.get(status) ?? "";
    $("stat-score-value").textContent = game.formatScore(finalScore);
    $("haul-target-note").textContent = `/ ${game.formatScore(board.solution.maxScore)} MAX`;
    $("stat-multiplier").hidden = beaconsHit === 0;
    $("stat-multiplier").textContent = `×${1 + beaconsHit}`;
    const progress = $<HTMLProgressElement>("haul-progress-bar");
    progress.value = efficiencyPct;
    progress.style.setProperty("--haul-pct", String(efficiencyPct));

    $("dive-pill").textContent = `Try #${playing() ? attempts.length + 1 : shownTry}`;
    $("sails-pill").textContent = plural(moves.length, "Hop");
    const tide = $("tide-pill");
    tide.textContent = best ? `Best ${game.formatScore(best.finalScore)} · ${plural(best.hops, "hop")}` : "";
    if (!playing() && newBest) tide.textContent = "New Best!";
    tide.dataset.urgent = String(!playing() && newBest);
    tide.hidden = !tide.textContent;

    $("helm-bar").hidden = !playing();
    $<HTMLButtonElement>("reset-dive-btn").disabled = moves.length === 0;
    const prevBtn = $("prev-route-btn");
    prevBtn.hidden = !prev;
    prevBtn.ariaPressed = String(showPrev);
    $("post-dive-bar").hidden = playing();
    $("toggle-player-route").ariaPressed = String(showWake);
    $("try-practice-btn").textContent = isDaily ? "Practice" : "New Chart";

    const signal = signalText();
    const strip = $("signal-strip");
    strip.hidden = !signal;
    strip.dataset.tone = status === "escaped" ? "good" : "alert";
    strip.textContent = signal;

    renderTiles();
    drawRoute("route-layer-prev", prev && showPrev ? game.routeToSegments(prev.moves) : [], -9);
    drawRoute("route-layer-player", showWake ? moves : [], 0);
    Object.assign($("player-boat").dataset, { facing, status });
    const pos = tileCenter(state.currentIndex);
    $("boat-carrier").style.transform = `translate3d(${(pos.x / 732) * 100}%, ${(pos.y / 667) * 100}%, 0)`;
  }

  /* ---------- Logbook & sharing ---------- */

  function setShareStatus(msg: string): void {
    window.clearTimeout(shareStatusTimer);
    const status = $("share-status");
    status.textContent = msg;
    if (msg) {
      shareStatusTimer = window.setTimeout(() => {
        status.textContent = "";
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
    $("results-dive-section").hidden = !best;

    if (best) {
      const bestState = game.replayRoute(state.board, best.moves);
      const header = playing() ? bestState : state;
      const rank = game.getRankTitle(header.status, header.efficiencyPct);
      $("results-title").textContent = rank.title;
      $("results-subtitle").textContent = rank.summary;
      const bestLine = `${game.formatScore(best.finalScore)} pts (${best.efficiencyPct}%)`;
      const bestTag = newBest ? " · New Best!" : "";
      const triesLabel = attempts.length === 1 ? "1 try" : `${attempts.length} tries`;
      $("results-score-num").textContent =
        !playing() && shownTry !== best.tryNumber
          ? `This try: ${game.formatScore(state.finalScore)} pts · Best: ${bestLine}`
          : `${bestLine} · ${plural(best.hops, "hop")} · ${triesLabel}${bestTag}`;
      $("results-max-num").textContent = `Max: ${game.formatScore(state.board.solution.maxScore)} pts`;
      $<HTMLProgressElement>("results-efficiency-bar").value = header.efficiencyPct;
      $("results-receipt").textContent = game.formatShareReceipt(bestState, attempts.length);
    } else {
      $("results-title").textContent = "Captain’s Logbook";
      $("results-receipt").textContent = "";
    }

    $("stats-played").textContent = String(stats.played);
    $("stats-escaped").textContent = stats.played > 0 ? `${Math.round((stats.escaped / stats.played) * 100)}%` : "0%";
    $("stats-streak").textContent = String(stats.currentStreak);
    $("stats-best").textContent = game.formatScore(stats.bestScore);
    setShareStatus("");

    const nextBtn = $("results-next-btn");
    nextBtn.hidden = playing() && state.moves.length === 0;
    nextBtn.textContent = playing() ? "New Try" : "Try Again";

    window.clearInterval(countdownTimer);
    const countdown = $("next-reef-countdown");
    if (state.board.mode === "daily") {
      const tick = () => {
        countdown.textContent = `Next daily reef in ${game.formatTimeUntilNextUtcDay()}`;
      };
      tick();
      countdown.hidden = false;
      countdownTimer = window.setInterval(tick, 1000);
    } else {
      countdown.hidden = true;
    }

    const dialog = $<HTMLDialogElement>("results-dialog");
    if (!dialog.open) dialog.showModal();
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
    selectElementText($("results-receipt"));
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
  const initialStats = store.loadStats();
  if (initialStats.played === 0 && Object.keys(initialStats.dailyRuns).length === 0) {
    $<HTMLDialogElement>("rules-dialog").showModal();
  }
}
