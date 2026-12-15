import {
  applyMove,
  computeSalvagedScore,
  createGameState,
  getLegalMoves,
  getRankTitle,
  getScoutMovesFromTile,
  replayRoute,
  routeToSegments,
} from "./_engine";
import { generateDailyBoard, generatePracticeBoard } from "./_generator";
import { formatUtcDate, getPuzzleNumber } from "./_prng";
import { ATOLL_URL, formatAttemptTrail, formatScore, formatShareReceipt, shareTitle } from "./_share";
import {
  abandonDailyTry,
  bestAttempt,
  createAttempt,
  getSavedDailyRun,
  loadStats,
  recordDailyCompletion,
  recordDailyProgress,
} from "./_storage";
import {
  HEX_COORDS,
  START_INDEX,
  findAdjacentHexIndex,
  hexDirection,
  hexDistance,
  type BoardCell,
  type CellKind,
  type DiveStatus,
  type GameState,
  type GeneratedBoard,
  type GridArrowKey,
  type HexDirection,
  type Route,
  type SavedDailyAttempt,
  type SavedDailyRun,
} from "./_types";

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T;
const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
const hexes = (n: number): string => (n === 1 ? "1 hex" : `${n} hexes`);
const reducedMotion = (): boolean => !matchMedia("(prefers-reduced-motion: no-preference)").matches;
const isTouch = (pointerType: string): boolean =>
  pointerType === "touch" || pointerType === "pen" || matchMedia("(pointer: coarse)").matches;

const KIND_LABELS = new Map<CellKind, string>([
  ["gem", "treasure chest"],
  ["stone", "islet"],
  ["pearl", "pearl"],
  ["raft", "timber raft"],
  ["beacon", "tide beacon"],
  ["pier", "exit pier"],
  ["start", "start buoy"],
  ["water", "deep water"],
]);
const HAUL_HEADINGS = new Map<DiveStatus, string>([
  ["playing", "Haul"],
  ["escaped", "Banked"],
  ["stranded", "Salvaged"],
]);
const OUTCOMES = new Map<DiveStatus, string>([
  ["playing", "In progress"],
  ["escaped", "Docked"],
  ["stranded", "Salvaged"],
]);

/* ---------- Board geometry (matches the 732×667 route overlay viewBox) ---------- */

function tileCenter(index: number): { x: number; y: number } {
  const { q, r } = HEX_COORDS.at(index) ?? { q: 0, r: 0 };
  return { x: 366 + 100 * (q + r * 0.5), y: 333.5 + 86.60254 * r };
}

/** Positions the boat at a point in overlay coordinates, optionally lifted (in % of board height) mid-hop. */
function boatTransform({ x, y }: { x: number; y: number }, lift = 0): string {
  return `translate3d(${(x / 732) * 100}%, ${(y / 667) * 100 - lift}%, 0)`;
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

function svg(tag: string, attrs: Record<string, string | number>, text = ""): SVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.textContent = text;
  return el;
}

function fillFields(root: Element, fields: Record<string, string>): void {
  for (const [field, text] of Object.entries(fields)) {
    const el = root.querySelector(`[data-field="${field}"]`);
    if (el) el.textContent = text;
  }
}

export function initAtoll(): void {
  const today = formatUtcDate();
  const grid = $("reef-grid");
  const tiles = [...grid.querySelectorAll<HTMLButtonElement>(".reef-tile")];
  const tileAt = (i: number): HTMLButtonElement => tiles.at(i) as HTMLButtonElement;
  const tileIndexOf = (target: EventTarget | null): number | null => {
    const tile = target instanceof Element ? target.closest<HTMLElement>(".reef-tile") : null;
    return tile ? Number(tile.dataset.index) : null;
  };

  let state: GameState = createGameState(generateDailyBoard(today));
  let attempts: SavedDailyAttempt[] = [];
  let shownTry = 1; // Try number displayed once a run has finished
  let newBest = false;
  let facing: HexDirection = "SE";
  let note = ""; // Feedback for an invalid tap
  let scout: number | null = null; // Tile whose outgoing hops are previewed
  let armed: number | null = null; // Touch: first tap arms a hop, second tap sails
  let showPrev = false;
  let showWake = true;
  let focused = START_INDEX;
  let practiceCount = 0;
  let resultsTimer = 0;
  let lastPointer = "mouse";
  let touch: { id: number; x: number; y: number; scrubbing: boolean } | null = null;
  let suppressClick = false;

  const announce = (message: string): void => {
    $("game-announcer").textContent = message;
  };
  const playing = (): boolean => state.status === "playing";
  const canScout = (i: number): boolean =>
    state.board.cells.at(i)?.kind !== "water" && ((state.durability.at(i) ?? 0) > 0 || i === state.currentIndex);

  function setFocus(index: number): void {
    tileAt(focused).tabIndex = -1;
    focused = index;
    tileAt(index).tabIndex = 0;
  }

  function clearEffects(): void {
    window.clearTimeout(resultsTimer);
    touch = null;
    suppressClick = false;
    for (const el of grid.querySelectorAll(".haul-pop, .sink-ripple")) el.remove();
    const animated = [$("boat-carrier"), $("player-boat-hull"), ...tiles];
    for (const anim of animated.flatMap((el) => el.getAnimations())) {
      if (anim.constructor === Animation) anim.cancel(); // Leave CSS animations (idle bobbing) running
    }
  }

  /* ---------- Session flow ---------- */

  function loadChart(board: GeneratedBoard, saved: SavedDailyRun | null): void {
    clearEffects();
    attempts = saved?.attempts ?? [];
    const best = bestAttempt(attempts);
    if (saved?.activeMoves.length) state = replayRoute(board, saved.activeMoves);
    else state = best ? replayRoute(board, best.moves) : createGameState(board);
    shownTry = best?.tryNumber ?? 1;
    newBest = false;
    note = "";
    scout = armed = null;
    showPrev = false;
    showWake = true;
    const last = state.moves.at(-1);
    facing = (last && hexDirection(last.from, last.to)) ?? "SE";
    setFocus(state.currentIndex);
    render();
  }

  const loadDaily = (): void => loadChart(generateDailyBoard(today), getSavedDailyRun(today));
  const loadPractice = (): void =>
    loadChart(generatePracticeBoard(`p-${Date.now().toString(36)}-${++practiceCount}`), null);

  function recordAttempt(abandoned: boolean): void {
    if (state.board.mode === "daily") {
      (abandoned ? abandonDailyTry : recordDailyCompletion)(state);
      attempts = getSavedDailyRun(state.board.dateStr)?.attempts ?? [];
    } else {
      const status = abandoned || state.status === "stranded" ? "stranded" : "escaped";
      const score = abandoned ? computeSalvagedScore(state.rawPoints) : state.finalScore;
      attempts = [...attempts, createAttempt(state, status, score, attempts.length + 1)];
    }
    const latest = attempts.at(-1);
    shownTry = latest?.tryNumber ?? 1;
    newBest = attempts.length > 1 && bestAttempt(attempts) === latest;
  }

  function startNewTry(prefix = ""): void {
    clearEffects();
    state = createGameState(state.board);
    newBest = false;
    note = "";
    scout = armed = null;
    showWake = true;
    facing = "SE";
    setFocus(START_INDEX);
    announce(`${prefix}Starting Try #${attempts.length + 1}.`);
    render();
  }

  function abandonTry(): void {
    if (!playing() || state.moves.length === 0) return;
    recordAttempt(true);
    startNewTry("Run abandoned — ");
  }

  function commitMove(target: number): void {
    const from = state.currentIndex;
    const next = applyMove(state, target);
    if (next === state) return;
    state = next;
    facing = hexDirection(from, target) ?? facing;
    note = "";
    armed = null;
    newBest = false;
    scout = playing() && !isTouch(lastPointer) ? target : null;
    setFocus(target);
    if (!state.durability.at(from)) sinkRipple(from);

    const cell = state.board.cells.at(target) as BoardCell;
    const label = KIND_LABELS.get(cell.kind);
    const hops = plural(state.moves.length, "hop");
    if (playing()) {
      recordDailyProgress(state);
      announce(`Landed on ${label}, hop ${cell.jump}, haul ${state.finalScore} points.`);
    } else {
      recordAttempt(false);
      announce(
        state.status === "escaped"
          ? `Docked at the exit pier with ${state.finalScore} points in ${hops}!`
          : `Stranded on ${label}. Half salvaged: ${state.finalScore} points in ${hops}.`,
      );
    }

    render();
    const hopMs = animateBoat(from, target);
    haulPop(target);
    if (!playing()) resultsTimer = window.setTimeout(openResults, hopMs ? hopMs + 240 : 80);
  }

  /* ---------- Input ---------- */

  function explainInvalid(target: number): string {
    const jump = state.board.cells.at(state.currentIndex)?.jump ?? 0;
    if (target === state.currentIndex) {
      return `Hop ${hexes(jump)} straight along any compass ray (water & sunk hexes are leaped).`;
    }
    if (!state.durability.at(target)) return "Open water — land on intact tiles, corner piers, or floating rafts.";
    if (!hexDirection(state.currentIndex, target)) return "Steer straight along any of the 6 compass rays.";
    return `This tile hops exactly ${hexes(jump)} (that one is ${hexDistance(state.currentIndex, target)} away).`;
  }

  function invalidTap(target: number): void {
    note = explainInvalid(target);
    announce(note);
    render();
    if (target !== state.currentIndex && !reducedMotion()) {
      tileAt(target).animate(
        [
          { transform: "translateX(0)" },
          { transform: "translateX(-4px)", offset: 0.25 },
          { transform: "translateX(4px)", offset: 0.75 },
          { transform: "translateX(0)" },
        ],
        { duration: 260, easing: "ease" },
      );
    }
  }

  /** Touch taps on non-playable tiles toggle a scout preview. Returns false when the tap is simply invalid. */
  function touchScout(index: number): boolean {
    const cell = state.board.cells.at(index) as BoardCell;
    const afloat = (state.durability.at(index) ?? 0) > 0;
    const hadHighlight = scout !== null || armed !== null;
    armed = null;
    note = "";
    if (index === state.currentIndex || (afloat && cell.kind !== "pier" && scout !== index)) {
      scout = scout === index ? null : index;
      if (scout !== null) announce(`Showing valid moves from row ${cell.row + 1} tile ${cell.col + 1}.`);
      render();
      return true;
    }
    scout = null;
    if (!afloat && hadHighlight) {
      render();
      return true;
    }
    return false;
  }

  function onGridClick(e: MouseEvent): void {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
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
    } else if (!touchInput || !touchScout(index)) {
      invalidTap(index);
    }
  }

  function setScout(next: number | null, nextArmed = armed): void {
    if (next === scout && nextArmed === armed) return;
    scout = next;
    armed = nextArmed;
    renderTiles();
  }

  function onPointerMove(e: PointerEvent): void {
    if (e.pointerType === "mouse") {
      if (matchMedia("(pointer: coarse)").matches) return;
      lastPointer = "mouse";
      setScout(scout, null);
      return;
    }
    if (touch?.id !== e.pointerId || !playing()) return;
    touch.scrubbing ||= Math.hypot(e.clientX - touch.x, e.clientY - touch.y) >= 10;
    if (!touch.scrubbing) return;
    const index = tileIndexOf(document.elementFromPoint(e.clientX, e.clientY));
    const next = index !== null && canScout(index) ? index : null;
    setScout(next, next !== null && getLegalMoves(state).includes(next) ? next : null);
  }

  function onPointerEnd(e: PointerEvent): void {
    if (touch?.id !== e.pointerId) return;
    if (touch.scrubbing && e.type === "pointerup") {
      suppressClick = true;
      window.setTimeout(() => (suppressClick = false), 360);
    }
    touch = null;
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
      if (isTouch(e.pointerType) && playing())
        touch = { id: e.pointerId, x: e.clientX, y: e.clientY, scrubbing: false };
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
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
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
    $("receipt-copy-btn").addEventListener("click", (e) => void copyReceipt(e.currentTarget as HTMLButtonElement));
    $("receipt-share-btn").addEventListener("click", (e) => void shareReceipt(e.currentTarget as HTMLButtonElement));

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
    const kind = KIND_LABELS.get(cell.kind);
    const parts = [`Row ${cell.row + 1} tile ${cell.col + 1}`];
    const fresh = !state.collected.at(cell.index);
    if (cell.kind === "water") parts.push("deep water, impassable");
    else if (durability <= 0 && !current) parts.push(`sunk ${kind}, impassable`);
    else if (cell.kind === "pier") parts.push("exit pier, dock to bank haul");
    else {
      parts.push(`${kind}, hop ${cell.jump}`);
      if (cell.kind === "raft") parts.push(`${plural(durability, "visit")} left`);
      if (fresh && cell.points > 0) parts.push(`plus ${cell.points} points`);
      if (fresh && cell.kind === "beacon") parts.push("doubles docked score");
    }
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

  function drawRoute(layerId: string, segments: { from: number; to: number }[], numbered: boolean, shift: number) {
    const layer = $<SVGGElement>(layerId);
    layer.toggleAttribute("hidden", segments.length === 0);
    layer.dataset.mode = numbered ? "numbered" : "wake";
    const d = segments.map((s) => curvedPath(s.from, s.to, shift)).join(" ");
    for (const path of layer.querySelectorAll("path")) path.setAttribute("d", d);
    const markers = segments.flatMap(({ from, to }, i) => {
      if (!numbered) {
        const dot = tileCenter(from);
        return [svg("circle", { cx: dot.x, cy: dot.y, r: 4.5 })];
      }
      const { x, y } = tileCenter(to);
      const bx = x + shift * 0.7;
      return [
        svg("circle", { cx: bx, cy: y - 24, r: 10 }),
        svg("text", { x: bx, y: y - 20.5, class: "route-badge-text" }, String(i + 1)),
      ];
    });
    layer.querySelector(".route-markers")?.replaceChildren(...markers);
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
    $("practice-bar").hidden = isDaily;

    $("stat-score-label").textContent = HAUL_HEADINGS.get(status) ?? "";
    $("stat-score-value").textContent = formatScore(finalScore);
    $("haul-target-note").textContent = `/ ${formatScore(board.solution.maxScore)} MAX`;
    $("stat-multiplier").hidden = beaconsHit === 0;
    $("stat-multiplier").textContent = `×${1 + beaconsHit}`;
    const progress = $<HTMLProgressElement>("haul-progress-bar");
    progress.value = efficiencyPct;
    progress.ariaValueText = `${efficiencyPct}% of Reef Max (${finalScore} of ${board.solution.maxScore} points)`;
    progress.style.setProperty("--haul-pct", String(efficiencyPct));

    $("dive-pill").textContent = `Try #${playing() ? attempts.length + 1 : shownTry}`;
    $("sails-pill").textContent = plural(moves.length, "Hop");
    const tide = $("tide-pill");
    tide.textContent = best ? `Best ${formatScore(best.finalScore)} · ${best.hops}h (#${best.tryNumber})` : "";
    if (!playing() && newBest) tide.textContent = "New Best!";
    tide.dataset.urgent = String(!playing() && newBest);
    tide.hidden = $("tide-sep-2").hidden = !tide.textContent;

    $("helm-bar").hidden = !playing();
    $<HTMLButtonElement>("reset-dive-btn").disabled = moves.length === 0;
    const prevBtn = $("prev-route-btn");
    prevBtn.hidden = !prev;
    prevBtn.ariaPressed = String(showPrev);
    if (prev) prevBtn.title = `Toggle route from Try #${prev.tryNumber} (${formatScore(prev.finalScore)} pts)`;
    $("post-dive-bar").hidden = playing();
    $("toggle-player-route").ariaPressed = String(showWake);
    $("try-practice-btn").textContent = isDaily ? "Practice" : "New Chart";

    const signal = signalText();
    $("signal-strip").hidden = !signal;
    $("signal-strip").dataset.tone = status === "escaped" ? "good" : "alert";
    $("signal-text").textContent = signal;

    renderTiles();
    drawRoute("route-layer-prev", prev && showPrev ? routeToSegments(prev.moves) : [], true, -9);
    drawRoute("route-layer-player", showWake ? moves : [], !playing(), 0);
    Object.assign($("player-boat").dataset, { facing, status });
    $("boat-carrier").style.transform = boatTransform(tileCenter(state.currentIndex));
  }

  /* ---------- Effects ---------- */

  function flash(index: number, className: string, text: string, keyframes: Keyframe[], duration: number): HTMLElement {
    const host = tileAt(index).parentElement as HTMLElement;
    host.querySelector(`.${className}`)?.remove();
    const el = document.createElement("span");
    el.className = className;
    el.ariaHidden = "true";
    el.textContent = text;
    host.append(el);
    if (reducedMotion()) {
      window.setTimeout(() => el.remove(), 750);
    } else {
      const anim = el.animate(keyframes, { duration, easing: "ease-out", fill: "forwards" });
      anim.onfinish = anim.oncancel = () => el.remove();
    }
    return el;
  }

  function sinkRipple(index: number): void {
    flash(
      index,
      "sink-ripple",
      "",
      [
        { transform: "scale(0.7)", opacity: 0.85 },
        { transform: "scale(1.16)", opacity: 0 },
      ],
      360,
    );
  }

  function haulPop(index: number): void {
    const step = state.moves.at(-1);
    let text = step?.pointsEarned ? `+${step.pointsEarned}` : "";
    let tone = (step?.pointsEarned ?? 0) >= 150 ? "boost" : "good";
    if (step?.beaconEarned) [text, tone] = [`×${1 + state.beaconsHit} ⚡`, "boost"];
    if (state.status === "escaped") [text, tone] = ["BANKED!", "good"];
    if (state.status === "stranded") [text, tone] = ["STRANDED", "alert"];
    if (!text) return;
    const pop = flash(
      index,
      "haul-pop",
      text,
      [
        { transform: "translate(-50%, 4px) scale(0.9)", opacity: 0 },
        { transform: "translate(-50%, -4px) scale(1)", opacity: 1, offset: 0.22 },
        { transform: "translate(-50%, -18px) scale(1)", opacity: 0 },
      ],
      720,
    );
    pop.dataset.tone = tone;
  }

  function animateBoat(from: number, to: number): number {
    if (reducedMotion()) return 0;
    const distance = hexDistance(from, to);
    const duration = Math.min(480, 240 + distance * 55);
    const a = tileCenter(from);
    const b = tileCenter(to);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    $("boat-carrier").animate(
      [
        { transform: boatTransform(a) },
        { transform: boatTransform(mid, 0.9 + distance * 0.25), offset: 0.5 },
        { transform: boatTransform(b) },
      ],
      { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    $("player-boat-hull").animate(
      [
        { transform: "translateY(0) scale(1)" },
        { transform: "translateY(-10%) scale(1.07)", offset: 0.45 },
        { transform: "translateY(3%) scale(0.97)", offset: 0.85 },
        { transform: "translateY(0) scale(1)" },
      ],
      { duration: duration + 80, easing: "ease-out" },
    );
    return duration;
  }

  /* ---------- Logbook & sharing ---------- */

  function receiptFor(best: SavedDailyAttempt): string {
    return formatShareReceipt(replayRoute(state.board, best.moves), {
      tryNumber: best.tryNumber,
      totalTries: attempts.length,
      attempts,
    });
  }

  function attemptRow(
    attempt: Pick<SavedDailyAttempt, "tryNumber" | "finalScore" | "efficiencyPct" | "hops"> & {
      status: DiveStatus;
      moves: Route;
    },
    flag: "best" | "active" | "",
  ): HTMLTableRowElement {
    const tpl = $<HTMLTemplateElement>("attempt-row-tpl");
    const row = tpl.content.firstElementChild?.cloneNode(true) as HTMLTableRowElement;
    if (flag) row.setAttribute(`data-${flag}`, "true");
    fillFields(row, {
      "try-num": `#${attempt.tryNumber}`,
      score: formatScore(attempt.finalScore),
      pct: ` (${attempt.efficiencyPct}%)`,
      hops: String(attempt.hops),
      outcome: OUTCOMES.get(attempt.status) ?? "",
      trail: formatAttemptTrail(state.board.cells, attempt.moves, attempt.status),
    });
    (row.querySelector('[data-field="best-badge"]') as HTMLElement).hidden = flag !== "best";
    (row.querySelector('[data-field="outcome"]') as HTMLElement).dataset.status = attempt.status;
    return row;
  }

  function renderAttempts(best: SavedDailyAttempt | null): void {
    $("attempts-legend").textContent =
      state.board.mode === "daily" ? `Reef #${state.board.puzzleNumber} Attempts` : "Practice Attempts";
    const rows = attempts.map((a) => attemptRow(a, a === best ? "best" : ""));
    if (playing() && state.moves.length > 0) {
      const { finalScore, efficiencyPct, moves } = state;
      const active = { tryNumber: attempts.length + 1, finalScore, efficiencyPct, hops: moves.length };
      rows.push(attemptRow({ ...active, status: "playing", moves: moves.map((m) => m.to) }, "active"));
    }
    $("attempts-empty").hidden = rows.length > 0;
    $("attempts-table-wrap").hidden = rows.length === 0;
    $("attempts-tbody").replaceChildren(...rows);
  }

  function renderPastDays(runs: Record<string, SavedDailyRun>): void {
    const past = Object.entries(runs)
      .filter(([date, run]) => date !== state.board.dateStr && run.attempts.length > 0)
      .toSorted(([a], [b]) => b.localeCompare(a));
    $("past-days-details").hidden = past.length === 0;
    $("past-days-summary").textContent = `Past Daily Reefs (${past.length})`;
    const tpl = $<HTMLTemplateElement>("past-day-row-tpl");
    const rows = past.map(([date, run]) => {
      const best = bestAttempt(run.attempts) as SavedDailyAttempt;
      const row = tpl.content.firstElementChild?.cloneNode(true) as HTMLTableRowElement;
      fillFields(row, {
        reef: `#${getPuzzleNumber(date)} · ${date}`,
        best: `${formatScore(best.finalScore)} (${best.efficiencyPct}%)`,
        hops: `${best.hops}h ${best.status === "escaped" ? "🚤" : "🌊"}`,
        tries: String(run.attempts.length),
      });
      return row;
    });
    $("past-days-tbody").replaceChildren(...rows);
  }

  function renderSummary(best: SavedDailyAttempt): void {
    const bestState = replayRoute(state.board, best.moves);
    const header = playing() ? bestState : state;
    const rank = getRankTitle(header.status, header.efficiencyPct);
    $("results-title").textContent = rank.title;
    $("results-subtitle").textContent = rank.summary;
    const bestLine = `${formatScore(best.finalScore)} pts (${best.efficiencyPct}%)`;
    const bestTag = newBest ? " · New Best!" : "";
    $("results-score-num").textContent =
      !playing() && shownTry !== best.tryNumber
        ? `Try #${shownTry}: ${formatScore(state.finalScore)} pts (${state.efficiencyPct}%) · Best: ${bestLine} (#${best.tryNumber})`
        : `${bestLine} · ${plural(best.hops, "hop")} · Try #${best.tryNumber}/${attempts.length}${bestTag}`;
    $("results-max-num").textContent = `Reef Max: ${formatScore(state.board.solution.maxScore)} pts (Route Hidden)`;
    $<HTMLProgressElement>("results-efficiency-bar").value = header.efficiencyPct;

    const link = Object.assign(document.createElement("a"), {
      className: "receipt-link",
      href: ATOLL_URL,
      target: "_blank",
      rel: "noopener",
      textContent: ATOLL_URL,
    });
    $("receipt-code").replaceChildren(receiptFor(best).slice(0, -ATOLL_URL.length), link);
  }

  function openResults(): void {
    window.clearTimeout(resultsTimer);
    const best = bestAttempt(attempts);
    $("share-status").textContent = "";
    $("results-dive-section").hidden = !best;
    $("results-next-btn").hidden = playing() && state.moves.length === 0;
    if (best) renderSummary(best);
    else $("results-title").textContent = "Captain’s Logbook";

    const stats = loadStats();
    $("stats-played").textContent = String(stats.played);
    $("stats-escaped").textContent = `${stats.played ? Math.round((stats.escaped / stats.played) * 100) : 0}%`;
    $("stats-streak").textContent = String(stats.currentStreak);
    $("stats-best").textContent = formatScore(stats.bestScore);
    renderAttempts(best);
    renderPastDays(stats.dailyRuns);

    const dialog = $<HTMLDialogElement>("results-dialog");
    if (!dialog.open) dialog.showModal();
  }

  function shareFeedback(btn: HTMLButtonElement, label: string, status: string, alert = false): void {
    btn.dataset.label ??= btn.textContent.trim();
    btn.textContent = label;
    window.clearTimeout(Number(btn.dataset.timer));
    btn.dataset.timer = String(window.setTimeout(() => (btn.textContent = btn.dataset.label ?? ""), 2200));
    const statusEl = $("share-status");
    statusEl.dataset.tone = alert ? "alert" : "";
    statusEl.textContent = status;
    announce(status);
  }

  async function copyReceipt(btn: HTMLButtonElement): Promise<void> {
    const best = bestAttempt(attempts);
    if (!best) return;
    try {
      await navigator.clipboard.writeText(receiptFor(best));
      shareFeedback(btn, "Copied!", "Copied to clipboard");
    } catch {
      shareFeedback(btn, "Copy failed", "Copy failed — select the text below", true);
    }
  }

  async function shareReceipt(btn: HTMLButtonElement): Promise<void> {
    const best = bestAttempt(attempts);
    if (!best) return;
    if ("share" in navigator) {
      try {
        const text = receiptFor(best).slice(0, -ATOLL_URL.length).trimEnd();
        await navigator.share({ title: shareTitle(state), text, url: ATOLL_URL });
        shareFeedback(btn, "Shared!", "Shared expedition result");
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    await copyReceipt(btn);
  }

  bindEvents();
  loadDaily();
}
