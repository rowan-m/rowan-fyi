import {
  applyMove,
  compareRuns,
  computeSalvagedScore,
  createGameState,
  findAdjacentHexIndex,
  formatScore,
  formatShareReceipt,
  formatUtcDate,
  generateDailyBoard,
  generatePracticeBoard,
  getLegalMoves,
  getRankTitle,
  getScoutMovesFromTile,
  HEX_COORDS,
  hexDirection,
  replayRoute,
  routeToSegments,
  shareTitle,
  START_INDEX,
  type BoardCell,
  type CellKind,
  type DiveStatus,
  type GameState,
  type GeneratedBoard,
  type GridArrowKey,
  type HexDirection,
  type SavedDailyAttempt,
  type SavedDailyRun,
} from "./_game";
import {
  abandonDailyTry,
  bestAttempt,
  createAttempt,
  getSavedDailyRun,
  loadStats,
  recordDailyCompletion,
  recordDailyProgress,
} from "./_storage";

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T;
const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
const isTouch = (pointerType: string): boolean =>
  pointerType === "touch" || pointerType === "pen" || matchMedia("(pointer: coarse)").matches;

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
  const { q, r } = HEX_COORDS.at(index) ?? { q: 0, r: 0 };
  return { x: 366 + 100 * (q + r * 0.5), y: 333.5 + 86.60254 * r };
}

function curvedPath(from: number, to: number, shift: number): string {
  const a = tileCenter(from);
  const b = tileCenter(to);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const bend = 14 + shift;
  const mx = (a.x + b.x) / 2 - ((b.y - a.y) / len) * bend;
  const my = (a.y + b.y) / 2 + ((b.x - a.x) / len) * bend;
  return `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`;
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
  let practiceCounter = 0;

  const playing = (): boolean => state.status === "playing";
  const announce = (msg: string): void => {
    $("game-announcer").textContent = msg;
  };

  function setFocus(index: number): void {
    for (const [i, tile] of tiles.entries()) tile.tabIndex = i === index ? 0 : -1;
  }

  /* ---------- Session flow ---------- */

  function loadChart(board: GeneratedBoard, saved: SavedDailyRun | null): void {
    window.clearTimeout(resultsTimer);
    attempts = saved?.attempts ?? [];
    const active = saved?.activeMoves ?? [];
    const latest = attempts.at(-1);
    if (active.length > 0) {
      state = replayRoute(board, active);
      shownTry = attempts.length + 1;
    } else if (latest) {
      state = replayRoute(board, latest.moves);
      shownTry = latest.tryNumber;
    } else {
      state = createGameState(board);
      shownTry = 1;
    }
    const last = state.moves.at(-1);
    facing = (last && hexDirection(last.from, last.to)) || "SE";
    newBest = false;
    note = "";
    scout = armed = null;
    showPrev = false;
    showWake = true;
    setFocus(state.currentIndex);
    render();
  }

  const loadDaily = (): void => {
    const today = formatUtcDate();
    loadChart(generateDailyBoard(today), getSavedDailyRun(today));
  };

  const loadPractice = (): void => {
    practiceCounter++;
    loadChart(generatePracticeBoard(`${Date.now()}-${practiceCounter}`), null);
    announce("New practice chart ready.");
  };

  function recordAttempt(abandoned: boolean): void {
    const prevBest = bestAttempt(attempts);
    if (state.board.mode === "daily") {
      if (abandoned) abandonDailyTry(state);
      else recordDailyCompletion(state);
      attempts = getSavedDailyRun(state.board.dateStr)?.attempts ?? attempts;
    } else {
      const status = abandoned || state.status === "stranded" ? "stranded" : "escaped";
      const score = abandoned ? computeSalvagedScore(state.rawPoints) : state.finalScore;
      attempts = [...attempts, createAttempt(state, status, score, attempts.length + 1)];
    }
    const latest = attempts.at(-1);
    shownTry = latest?.tryNumber ?? attempts.length;
    newBest = Boolean(latest && (!prevBest || compareRuns(latest, prevBest) > 0));
  }

  function startNewTry(prefix = ""): void {
    window.clearTimeout(resultsTimer);
    state = createGameState(state.board);
    shownTry = attempts.length + 1;
    newBest = false;
    facing = "SE";
    note = "";
    scout = armed = null;
    showPrev = false;
    showWake = true;
    setFocus(START_INDEX);
    announce(`${prefix}Try #${shownTry} ready from the start buoy.`);
    render();
  }

  function abandonTry(): void {
    if (!playing() || state.moves.length === 0) return;
    recordAttempt(true);
    startNewTry(`Try #${attempts.length} recorded as stranded salvage. `);
  }

  function commitMove(target: number): void {
    const next = applyMove(state, target);
    if (next === state) return;
    facing = hexDirection(state.currentIndex, target) ?? facing;
    state = next;
    note = "";
    armed = null;
    scout = playing() && !isTouch(lastPointer) ? target : null;
    setFocus(target);

    if (playing()) {
      recordDailyProgress(state);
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
    renderTiles();
  }

  function onGridClick(e: MouseEvent): void {
    const index = tileIndexOf(e.target);
    if (index === null) return;
    setFocus(index);
    if (!playing()) return;

    const legal = getLegalMoves(state).includes(index);
    const touchInput = e.detail !== 0 && isTouch(lastPointer);

    if (legal && (!touchInput || armed === index)) {
      commitMove(index);
    } else if (legal) {
      armed = scout = index;
      note = "";
      announce("Valid hop — showing moves from here. Tap again to sail.");
      render();
    } else if (touchInput && canScout(index)) {
      armed = null;
      scout = scout === index ? null : index;
      note = "";
      render();
    } else {
      const jump = state.board.cells.at(state.currentIndex)?.jump ?? 1;
      armed = scout = null;
      note = `Hop exactly ${jump} along a straight hex ray to an afloat tile.`;
      announce(note);
      render();
    }
  }

  function onGridKeyDown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.key.startsWith("Arrow")) return;
    const from = tileIndexOf(e.target);
    const next = from === null ? null : findAdjacentHexIndex(from, e.key as GridArrowKey);
    if (next === null) return;
    e.preventDefault();
    setFocus(next);
    if (playing()) setScout(next);
    tileAt(next).focus();
  }

  function bindEvents(): void {
    grid.addEventListener("click", onGridClick);
    grid.addEventListener("keydown", onGridKeyDown);
    grid.addEventListener("pointerdown", (e) => {
      lastPointer = e.pointerType;
    });
    grid.addEventListener("pointerover", (e) => {
      if (isTouch(e.pointerType) || !playing()) return;
      const index = tileIndexOf(e.target);
      setScout(index !== null && canScout(index) ? index : null);
    });
    grid.addEventListener("pointerleave", (e) => {
      if (!isTouch(e.pointerType)) setScout(null);
    });
    grid.addEventListener("focusin", (e) => {
      const index = tileIndexOf(e.target);
      if (playing() && index !== null && canScout(index) && (e.target as Element).matches(":focus-visible")) {
        setScout(index);
      }
    });
    grid.addEventListener("focusout", (e) => {
      if (!grid.contains(e.relatedTarget as Node | null) && !grid.matches(":hover")) setScout(null);
    });
    document.addEventListener("pointerdown", (e) => {
      if (!grid.contains(e.target as Node)) setScout(null, null);
    });

    $("mode-toggle-btn").addEventListener("click", () => (state.board.mode === "daily" ? loadPractice() : loadDaily()));
    $("new-practice-btn").addEventListener("click", loadPractice);
    $("try-practice-btn").addEventListener("click", loadPractice);
    $("reset-dive-btn").addEventListener("click", abandonTry);
    $("next-dive-btn").addEventListener("click", () => startNewTry());
    $("stats-btn").addEventListener("click", openResults);
    $("open-results-btn").addEventListener("click", openResults);
    $("results-next-btn").addEventListener("click", () => {
      $<HTMLDialogElement>("results-dialog").close();
      if (playing() && state.moves.length > 0) abandonTry();
      else startNewTry();
    });
    $("prev-route-btn").addEventListener("click", () => {
      showPrev = !showPrev;
      announce(showPrev ? "Showing previous route." : "Hid previous route.");
      render();
    });
    $("toggle-player-route").addEventListener("click", () => {
      showWake = !showWake;
      render();
    });
    $("receipt-share-btn").addEventListener("click", () => void shareReceipt());

    // Fallbacks for browsers without dialog[closedby] or invoker commands.
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      for (const dialog of document.querySelectorAll("dialog")) {
        dialog.addEventListener("click", (e) => {
          if (e.target !== dialog) return;
          const r = dialog.getBoundingClientRect();
          const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          if (!inside) dialog.close();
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

  function renderTiles(): void {
    const legal = new Set(getLegalMoves(state));
    const scouted = new Set(playing() && scout !== null ? getScoutMovesFromTile(state, scout) : []);
    for (const cell of state.board.cells) {
      const tile = tileAt(cell.index);
      const durability = state.durability.at(cell.index) ?? 0;
      const current = cell.index === state.currentIndex;
      const sunk = cell.kind === "water" || (durability <= 0 && !current);
      const isArmed = armed === cell.index && legal.has(cell.index);
      Object.assign(tile.dataset, {
        kind: cell.kind,
        tier: String(Math.min(4, cell.jump)),
        durability: String(durability),
        sunk: String(sunk),
        current: String(current),
        armedHop: String(isArmed),
        scoutOrigin: String(playing() && scout === cell.index),
        scoutTarget: String(scouted.has(cell.index)),
      });
      tile.ariaLabel = tileLabel(cell, durability, current, legal.has(cell.index));
      let jumpText = cell.kind === "pier" ? "EXIT" : String(cell.jump);
      if (sunk) jumpText = "";
      (tile.querySelector(".tile-jump") as HTMLElement).textContent = jumpText;
      const pill = tile.nextElementSibling as HTMLElement;
      pill.hidden = !isArmed;
      pill.textContent = cell.kind === "pier" ? "DOCK ✓" : "HOP ✓";
    }
  }

  function drawRoute(layerId: string, segments: { from: number; to: number }[], shift: number): void {
    const layer = $<SVGGElement>(layerId);
    layer.toggleAttribute("hidden", segments.length === 0);
    const d = segments.map((s) => curvedPath(s.from, s.to, shift)).join(" ");
    for (const path of layer.querySelectorAll("path")) path.setAttribute("d", d);
  }

  function signalText(): string {
    const hops = plural(state.moves.length, "hop");
    if (state.status === "stranded") return `Stranded in ${hops} — 50% salvaged by rescue launch`;
    if (state.status === "playing") return note;
    const { title } = getRankTitle("escaped", state.efficiencyPct);
    return `${title} — ${state.efficiencyPct}% in ${hops}${newBest ? " · New Best!" : ""}`;
  }

  function render(): void {
    const { board, status, moves, finalScore, efficiencyPct, beaconsHit } = state;
    const isDaily = board.mode === "daily";
    const best = bestAttempt(attempts);
    const prev = playing() ? attempts.at(-1) : undefined;

    $("mode-badge").textContent = isDaily ? `No. ${board.puzzleNumber}` : "Practice";
    $("mode-toggle-label").textContent = isDaily ? "Practice" : "Daily";
    $("mode-toggle-btn").ariaLabel = isDaily ? "Switch to Practice Reefs" : "Return to Today's Daily Reef";
    $("new-practice-btn").hidden = isDaily;

    $("stat-score-label").textContent = HAUL_HEADINGS.get(status) ?? "";
    $("stat-score-value").textContent = formatScore(finalScore);
    $("haul-target-note").textContent = `/ ${formatScore(board.solution.maxScore)} MAX`;
    $("stat-multiplier").hidden = beaconsHit === 0;
    $("stat-multiplier").textContent = `×${1 + beaconsHit}`;
    const progress = $<HTMLProgressElement>("haul-progress-bar");
    progress.value = efficiencyPct;
    progress.style.setProperty("--haul-pct", String(efficiencyPct));

    $("dive-pill").textContent = `Try #${playing() ? attempts.length + 1 : shownTry}`;
    $("sails-pill").textContent = plural(moves.length, "Hop");
    const tide = $("tide-pill");
    tide.textContent = best ? `Best ${formatScore(best.finalScore)} · ${best.hops}h (#${best.tryNumber})` : "";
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
    drawRoute("route-layer-prev", prev && showPrev ? routeToSegments(prev.moves) : [], -9);
    drawRoute("route-layer-player", showWake ? moves : [], 0);
    Object.assign($("player-boat").dataset, { facing, status });
    const pos = tileCenter(state.currentIndex);
    $("boat-carrier").style.transform = `translate3d(${(pos.x / 732) * 100}%, ${(pos.y / 667) * 100}%, 0)`;
  }

  /* ---------- Logbook & sharing ---------- */

  function openResults(): void {
    window.clearTimeout(resultsTimer);
    const stats = loadStats();
    const best = bestAttempt(attempts);
    $("results-dive-section").hidden = !best;

    if (best) {
      const header = playing() ? replayRoute(state.board, best.moves) : state;
      const rank = getRankTitle(header.status, header.efficiencyPct);
      $("results-title").textContent = rank.title;
      $("results-subtitle").textContent = rank.summary;
      const bestLine = `${formatScore(best.finalScore)} pts (${best.efficiencyPct}%)`;
      const bestTag = newBest ? " · New Best!" : "";
      $("results-score-num").textContent =
        !playing() && shownTry !== best.tryNumber
          ? `Try #${shownTry}: ${formatScore(state.finalScore)} pts · Best: ${bestLine}`
          : `${bestLine} · ${plural(best.hops, "hop")} · Try #${best.tryNumber}/${attempts.length}${bestTag}`;
      $("results-max-num").textContent = `Reef Max: ${formatScore(state.board.solution.maxScore)} pts`;
      $<HTMLProgressElement>("results-efficiency-bar").value = header.efficiencyPct;
    } else {
      $("results-title").textContent = "Captain’s Logbook";
    }

    $("stats-played").textContent = String(stats.played);
    $("stats-escaped").textContent = stats.played > 0 ? `${Math.round((stats.escaped / stats.played) * 100)}%` : "0%";
    $("stats-streak").textContent = String(stats.currentStreak);
    $("stats-best").textContent = formatScore(stats.bestScore);
    $("share-status").textContent = "";

    const nextBtn = $("results-next-btn");
    nextBtn.hidden = playing() && state.moves.length === 0;
    nextBtn.textContent = playing() ? "New Try" : "Try Again";

    const dialog = $<HTMLDialogElement>("results-dialog");
    if (!dialog.open) dialog.showModal();
  }

  async function shareReceipt(): Promise<void> {
    const best = bestAttempt(attempts);
    if (!best) return;
    const target = replayRoute(state.board, best.moves);
    const text = formatShareReceipt(target, best.tryNumber, attempts.length);
    const status = $("share-status");
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: shareTitle(target), text });
        status.textContent = "Shared!";
        return;
      }
      await navigator.clipboard.writeText(text);
      status.textContent = "Copied to clipboard!";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      status.textContent = "Could not share.";
    }
  }

  bindEvents();
  loadDaily();
}
