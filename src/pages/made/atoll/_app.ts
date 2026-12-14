import {
  applyMove,
  compareRuns,
  createGameState,
  formatHaulHeading,
  getLegalMoves,
  getRankTitle,
  getScoutMovesFromTile,
  plannedMovesToSegments,
  toggleWindGust,
} from "./_engine";
import { generateDailyBoard, generatePracticeBoard } from "./_generator";
import { formatUtcDate, getConditionById, getPuzzleNumber, getStoneTier } from "./_prng";
import {
  buildSharePayload,
  decodeAndVerifyGhostRun,
  extractGhostTokenFromHash,
  formatAttemptTrail,
  type SharePayloadParts,
} from "./_share";
import {
  abandonDailyTry,
  getSavedDailyRun,
  isBetterAttempt,
  loadStats,
  recordDailyCompletion,
  recordDailyProgress,
} from "./_storage";
import {
  HEX_COORDS,
  ROW_SIZES,
  START_INDEX,
  TOTAL_CELLS,
  hexLineRelation,
  type BoardCell,
  type GameState,
  type GeneratedBoard,
  type GhostRun,
  type HexDirection,
  type LegalMove,
  type MoveStep,
  type PlannedMove,
  type ReefConditionId,
  type RunMetrics,
  type SavedDailyAttempt,
  type SavedDailyRun,
  type StoredStats,
} from "./_types";

const SVG_NS = "http://www.w3.org/2000/svg";
const ATTR_TRUE = "true";
const ATTR_FALSE = "false";
const ATTR_ARIA_PRESSED = "aria-pressed";
const ATTR_ARIA_HIDDEN = "aria-hidden";
const TAG_SPAN = "span";
const STROKE_NONE = "none";
const STROKE_ROUND = "round";
const STATUS_PLAYING = "playing" as const;
const STATUS_ESCAPED = "escaped" as const;
const STATUS_STRANDED = "stranded" as const;

interface UiRefs {
  modeBadge: HTMLElement;
  guideBtn: HTMLButtonElement;
  guidePopover: HTMLElement;
  guideCloseBtn: HTMLButtonElement;
  rulesBtn: HTMLButtonElement;
  statsBtn: HTMLButtonElement;
  modeToggleBtn: HTMLButtonElement;
  modeToggleLabel: HTMLElement;
  practiceBar: HTMLElement;
  practiceSelect: HTMLSelectElement;
  newPracticeBtn: HTMLButtonElement;
  ghostBanner: HTMLElement;
  ghostBannerText: HTMLElement;
  tideBarometer: HTMLElement;
  divePill: HTMLElement;
  sailsPill: HTMLElement;
  tideSep2: HTMLElement;
  tidePill: HTMLElement;
  statScoreLabel: HTMLElement;
  statScoreValue: HTMLElement;
  statMultiplier: HTMLElement;
  haulProgressBar: HTMLProgressElement;
  haulTargetNote: HTMLElement;
  helmBar: HTMLElement;
  windBtn: HTMLButtonElement;
  prevRouteBtn: HTMLButtonElement;
  resetDiveBtn: HTMLButtonElement;
  signalStrip: HTMLElement;
  signalText: HTMLElement;
  announcer: HTMLElement;
  reefGrid: HTMLElement;
  routeOverlay: SVGSVGElement;
  boatCarrier: HTMLElement;
  playerBoat: HTMLElement;
  playerBoatHull: HTMLElement;
  postDiveBar: HTMLElement;
  nextDiveBtn: HTMLButtonElement;
  togglePlayerRouteBtn: HTMLButtonElement;
  toggleGhostRouteBtn: HTMLButtonElement;
  openResultsBtn: HTMLButtonElement;
  tryPracticeBtn: HTMLButtonElement;
  rulesDialog: HTMLDialogElement;
  rulesCloseBtn: HTMLButtonElement;
  rulesXBtn: HTMLButtonElement;
  resultsDialog: HTMLDialogElement;
  resultsCloseBtn: HTMLButtonElement;
  resultsDiveSection: HTMLElement;
  resultsTitle: HTMLElement;
  resultsSubtitle: HTMLElement;
  resultsScoreNum: HTMLElement;
  resultsMaxNum: HTMLElement;
  resultsEfficiencyBar: HTMLProgressElement;
  resultsGhostCompare: HTMLElement;
  receiptPreview: HTMLElement;
  receiptCode: HTMLElement;
  receiptCopyBtn: HTMLButtonElement;
  receiptShareBtn: HTMLButtonElement;
  shareStatus: HTMLElement;
  attemptsLegend: HTMLElement;
  attemptsEmpty: HTMLElement;
  attemptsTableWrap: HTMLElement;
  attemptsTbody: HTMLElement;
  pastDaysDetails: HTMLDetailsElement;
  pastDaysSummary: HTMLElement;
  pastDaysTbody: HTMLElement;
  statsPlayed: HTMLElement;
  statsEscaped: HTMLElement;
  statsStreak: HTMLElement;
  statsBest: HTMLElement;
  resultsInspectBtn: HTMLButtonElement;
  resultsNextBtn: HTMLButtonElement;
}

function getReqEl<T extends HTMLElement | SVGSVGElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function collectUiRefs(): UiRefs {
  return {
    modeBadge: getReqEl<HTMLElement>("mode-badge"),
    guideBtn: getReqEl<HTMLButtonElement>("guide-btn"),
    guidePopover: getReqEl<HTMLElement>("guide-popover"),
    guideCloseBtn: getReqEl<HTMLButtonElement>("guide-close-btn"),
    rulesBtn: getReqEl<HTMLButtonElement>("rules-btn"),
    statsBtn: getReqEl<HTMLButtonElement>("stats-btn"),
    modeToggleBtn: getReqEl<HTMLButtonElement>("mode-toggle-btn"),
    modeToggleLabel: getReqEl<HTMLElement>("mode-toggle-label"),
    practiceBar: getReqEl<HTMLElement>("practice-bar"),
    practiceSelect: getReqEl<HTMLSelectElement>("practice-condition"),
    newPracticeBtn: getReqEl<HTMLButtonElement>("new-practice-btn"),
    ghostBanner: getReqEl<HTMLElement>("ghost-banner"),
    ghostBannerText: getReqEl<HTMLElement>("ghost-banner-text"),
    tideBarometer: getReqEl<HTMLElement>("tide-barometer"),
    divePill: getReqEl<HTMLElement>("dive-pill"),
    sailsPill: getReqEl<HTMLElement>("sails-pill"),
    tideSep2: getReqEl<HTMLElement>("tide-sep-2"),
    tidePill: getReqEl<HTMLElement>("tide-pill"),
    statScoreLabel: getReqEl<HTMLElement>("stat-score-label"),
    statScoreValue: getReqEl<HTMLElement>("stat-score-value"),
    statMultiplier: getReqEl<HTMLElement>("stat-multiplier"),
    haulProgressBar: getReqEl<HTMLProgressElement>("haul-progress-bar"),
    haulTargetNote: getReqEl<HTMLElement>("haul-target-note"),
    helmBar: getReqEl<HTMLElement>("helm-bar"),
    windBtn: getReqEl<HTMLButtonElement>("wind-btn"),
    prevRouteBtn: getReqEl<HTMLButtonElement>("prev-route-btn"),
    resetDiveBtn: getReqEl<HTMLButtonElement>("reset-dive-btn"),
    signalStrip: getReqEl<HTMLElement>("signal-strip"),
    signalText: getReqEl<HTMLElement>("signal-text"),
    announcer: getReqEl<HTMLElement>("game-announcer"),
    reefGrid: getReqEl<HTMLElement>("reef-grid"),
    routeOverlay: getReqEl<SVGSVGElement>("route-overlay"),
    boatCarrier: getReqEl<HTMLElement>("boat-carrier"),
    playerBoat: getReqEl<HTMLElement>("player-boat"),
    playerBoatHull: getReqEl<HTMLElement>("player-boat-hull"),
    postDiveBar: getReqEl<HTMLElement>("post-dive-bar"),
    nextDiveBtn: getReqEl<HTMLButtonElement>("next-dive-btn"),
    togglePlayerRouteBtn: getReqEl<HTMLButtonElement>("toggle-player-route"),
    toggleGhostRouteBtn: getReqEl<HTMLButtonElement>("toggle-ghost-route"),
    openResultsBtn: getReqEl<HTMLButtonElement>("open-results-btn"),
    tryPracticeBtn: getReqEl<HTMLButtonElement>("try-practice-btn"),
    rulesDialog: getReqEl<HTMLDialogElement>("rules-dialog"),
    rulesCloseBtn: getReqEl<HTMLButtonElement>("rules-close-btn"),
    rulesXBtn: getReqEl<HTMLButtonElement>("rules-x-btn"),
    resultsDialog: getReqEl<HTMLDialogElement>("results-dialog"),
    resultsCloseBtn: getReqEl<HTMLButtonElement>("results-close-btn"),
    resultsDiveSection: getReqEl<HTMLElement>("results-dive-section"),
    resultsTitle: getReqEl<HTMLElement>("results-title"),
    resultsSubtitle: getReqEl<HTMLElement>("results-subtitle"),
    resultsScoreNum: getReqEl<HTMLElement>("results-score-num"),
    resultsMaxNum: getReqEl<HTMLElement>("results-max-num"),
    resultsEfficiencyBar: getReqEl<HTMLProgressElement>("results-efficiency-bar"),
    resultsGhostCompare: getReqEl<HTMLElement>("results-ghost-compare"),
    receiptPreview: getReqEl<HTMLElement>("receipt-preview"),
    receiptCode: getReqEl<HTMLElement>("receipt-code"),
    receiptCopyBtn: getReqEl<HTMLButtonElement>("receipt-copy-btn"),
    receiptShareBtn: getReqEl<HTMLButtonElement>("receipt-share-btn"),
    shareStatus: getReqEl<HTMLElement>("share-status"),
    attemptsLegend: getReqEl<HTMLElement>("attempts-legend"),
    attemptsEmpty: getReqEl<HTMLElement>("attempts-empty"),
    attemptsTableWrap: getReqEl<HTMLElement>("attempts-table-wrap"),
    attemptsTbody: getReqEl<HTMLElement>("attempts-tbody"),
    pastDaysDetails: getReqEl<HTMLDetailsElement>("past-days-details"),
    pastDaysSummary: getReqEl<HTMLElement>("past-days-summary"),
    pastDaysTbody: getReqEl<HTMLElement>("past-days-tbody"),
    statsPlayed: getReqEl<HTMLElement>("stats-played"),
    statsEscaped: getReqEl<HTMLElement>("stats-escaped"),
    statsStreak: getReqEl<HTMLElement>("stats-streak"),
    statsBest: getReqEl<HTMLElement>("stats-best"),
    resultsInspectBtn: getReqEl<HTMLButtonElement>("results-inspect-btn"),
    resultsNextBtn: getReqEl<HTMLButtonElement>("results-next-btn"),
  };
}

function createSvgElement(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createHiddenSpan(className: string): HTMLElement {
  const el = document.createElement(TAG_SPAN);
  el.className = className;
  el.setAttribute(ATTR_ARIA_HIDDEN, ATTR_TRUE);
  return el;
}

function friendlyKindLabel(kind: BoardCell["kind"]): string {
  switch (kind) {
    case "gem":
      return "treasure chest";
    case "stone":
      return "islet";
    case "pearl":
      return "pearl";
    case "raft":
      return "timber raft";
    case "beacon":
      return "tide beacon";
    case "pier":
      return "exit pier";
    case "start":
      return "start buoy";
    case "water":
      return "deep water";
  }
}

function appendCellAccessibleDetails(parts: string[], cell: BoardCell, durability: number, visited: boolean): void {
  if (cell.kind === "pier") {
    parts.push("Exit Pier, dock to bank haul");
    return;
  }
  if (cell.kind === "raft") {
    parts.push(`timber raft, hop ${cell.jump}, ${durability === 1 ? "1 visit left" : "2 visits left"}`);
    return;
  }
  if (cell.kind === "start") {
    parts.push(`start buoy, hop ${cell.jump}`);
    return;
  }
  parts.push(`${friendlyKindLabel(cell.kind)} hex, hop ${cell.jump}`);
  if (!visited) {
    if (cell.points > 0) parts.push(`plus ${cell.points} points`);
    if (cell.kind === "beacon") parts.push("doubles docked score");
  }
}

function buildAccessibleTileLabel(
  cell: BoardCell,
  durability: number,
  visited: boolean,
  isCurrent: boolean,
  legalMove: LegalMove | undefined,
): string {
  const parts: string[] = [`Row ${cell.row + 1} tile ${cell.col + 1}`];
  if (cell.kind === "water") {
    parts.push("Deep water, impassable");
    return parts.join(", ");
  }
  if (durability <= 0 && !isCurrent) {
    parts.push(`Visited ${friendlyKindLabel(cell.kind)}, submerged, impassable`);
    return parts.join(", ");
  }

  appendCellAccessibleDetails(parts, cell, durability, visited);

  if (isCurrent) parts.push("current position");
  if (legalMove) parts.push(legalMove.usedGust ? "valid Wind Gust hop" : "valid hop");
  return parts.join(", ");
}

function explainInvalidTap(state: GameState, targetIndex: number): { message: string; shouldShake: boolean } {
  const target = state.board.cells.at(targetIndex);
  const current = state.board.cells.at(state.currentIndex);
  if (!target || !current) {
    return { message: "", shouldShake: false };
  }

  if (targetIndex === state.currentIndex) {
    const hopUnit = current.jump === 1 ? "hex" : "hexes";
    return {
      message: `Hop ${current.jump} ${hopUnit} straight along any compass ray (water & sunk hexes are leaped).`,
      shouldShake: false,
    };
  }

  const dur = state.durability.at(targetIndex) ?? 0;
  if (dur <= 0 || target.kind === "water") {
    return {
      message: "Open water — land on intact tiles, Corner Piers, or floating rafts.",
      shouldShake: true,
    };
  }

  const rel = hexLineRelation(state.currentIndex, targetIndex);
  if (!rel.onAxis) {
    return {
      message: "Steer straight along any of the 6 flat compass rays.",
      shouldShake: true,
    };
  }

  const expected = current.jump;
  if (Math.abs(rel.distance - expected) === 1 && state.gustsRemaining > 0 && !state.gustArmed) {
    return {
      message: `${rel.distance} hexes away — arm Wind Gust to adjust hop from ${expected} to ${rel.distance}.`,
      shouldShake: true,
    };
  }

  const hopUnit = expected === 1 ? "hex" : "hexes";
  return {
    message: `Current tile jumps ${expected} ${hopUnit} straight (that tile is ${rel.distance} away).`,
    shouldShake: true,
  };
}

function canAnimateTopLayerNatively(): boolean {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return true;
  }
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("transition-behavior: allow-discrete") &&
    CSS.supports("overlay: auto")
  );
}

function closeTopLayer(dialog: HTMLDialogElement): void {
  if (!dialog.open) return;
  if (canAnimateTopLayerNatively()) {
    dialog.close();
    return;
  }
  if (dialog.dataset.closing === ATTR_TRUE) return;
  dialog.dataset.closing = ATTR_TRUE;
  let finished = false;
  const finalize = (): void => {
    if (finished) return;
    finished = true;
    delete dialog.dataset.closing;
    if (dialog.open) dialog.close();
  };
  dialog.addEventListener("transitionend", finalize, { once: true });
  window.setTimeout(finalize, 260);
}

function installClosedByFallback(dialog: HTMLDialogElement): void {
  dialog.addEventListener("cancel", (e) => {
    if (!canAnimateTopLayerNatively()) {
      e.preventDefault();
      closeTopLayer(dialog);
    }
  });

  if ("closedBy" in HTMLDialogElement.prototype) return;

  const isOutside = (e: PointerEvent): boolean => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && isOutside(e)) {
      closeTopLayer(dialog);
    }
    pressedOutside = false;
  });
}

function tileCenter(index: number): { x: number; y: number } {
  const coord = HEX_COORDS.at(index);
  if (!coord) {
    return { x: 366, y: 333.5 };
  }
  return {
    x: 366 + 100 * (coord.q + coord.r * 0.5),
    y: 333.5 + 86.60254 * coord.r,
  };
}

function boatPercentCoords(index: number): { xPct: number; yPct: number } {
  const c = tileCenter(index);
  return {
    xPct: (c.x / 732) * 100,
    yPct: (c.y / 667) * 100,
  };
}

function createCurvedPathD(from: number, to: number, lateralShift: number): string {
  const p1 = tileCenter(from);
  const p2 = tileCenter(to);
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const mx = (p1.x + p2.x) * 0.5 + nx * (14 + lateralShift);
  const my = (p1.y + p2.y) * 0.5 + ny * (14 + lateralShift);
  return `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`;
}

function replayMovesOntoBoard(board: GeneratedBoard, moves: readonly PlannedMove[]): GameState {
  let sim = createGameState(board);
  for (const step of moves) {
    if (step.usedGust && !sim.gustArmed) {
      sim = toggleWindGust(sim);
    }
    sim = applyMove(sim, step.to);
  }
  return sim;
}

function describeGhostComparison(player: RunMetrics, ghost: GhostRun): string {
  const diff = player.finalScore - ghost.finalScore;
  if (diff > 0) {
    return `You beat your friend’s ghost by +${diff.toLocaleString("en-US")} pts!`;
  }
  if (diff < 0) {
    return `Friend’s ghost edged you by ${Math.abs(diff).toLocaleString("en-US")} pts.`;
  }

  const scoreStr = player.finalScore.toLocaleString("en-US");
  if (player.status !== ghost.status) {
    return player.status === STATUS_ESCAPED
      ? `Tied at ${scoreStr} pts — your docked finish beats stranded!`
      : `Tied at ${scoreStr} pts — your friend’s ghost docked cleanly.`;
  }
  if (player.hops !== ghost.hops) {
    return player.hops < ghost.hops
      ? `Tied at ${scoreStr} pts — you won in fewer hops (${player.hops} vs ${ghost.hops})!`
      : `Tied at ${scoreStr} pts — ghost won in fewer hops (${ghost.hops} vs ${player.hops}).`;
  }
  if (player.tryNumber !== ghost.tryNumber) {
    return player.tryNumber < ghost.tryNumber
      ? `Tied at ${scoreStr} pts in ${player.hops}h — you won in fewer tries (Try #${player.tryNumber} vs #${ghost.tryNumber})!`
      : `Tied at ${scoreStr} pts in ${player.hops}h — ghost won in fewer tries (Try #${ghost.tryNumber} vs #${player.tryNumber}).`;
  }
  return `Dead tie with your friend’s ghost (${scoreStr} pts · ${player.hops}h · Try #${player.tryNumber})!`;
}

class AtollApp {
  private readonly ui: UiRefs;
  private readonly tileCells: HTMLElement[] = [];
  private readonly tileButtons: HTMLButtonElement[] = [];
  private readonly todayUtc: string;
  private readonly sinkRippleTimers = new Map<number, number>();

  private state: GameState;
  private dailyRun: SavedDailyRun | null;
  private activeGhost: GhostRun | null = null;
  private focusedIndex = START_INDEX;
  private boatFacing: HexDirection = "SE";
  private feedbackNote: string | null = null;
  private practiceCounter = 1;

  private activeTryNumber = 1;
  private displayedTryNumber = 1;
  private newBestNotice = false;
  private practiceTotalTries = 0;
  private practiceBest: SavedDailyAttempt | null = null;
  private practiceAttempts: SavedDailyAttempt[] = [];

  private scoutOriginIndex: number | null = null;
  private mobileArmedHopIndex: number | null = null;
  private lastPointerType = "mouse";
  private activeTouchPointerId: number | null = null;
  private touchStartX = 0;
  private touchStartY = 0;
  private touchScrubbing = false;
  private suppressNextClick = false;
  private suppressClickTimer: number | null = null;

  private showPrevRoute = false;
  private showPlayerRoute = true;
  private showGhostRoute = false;
  private readonly shareButtonTimers = new Map<HTMLButtonElement, number>();
  private lastShareAnnouncement = "";
  private shakeTimer: number | null = null;
  private resultsOpenTimer: number | null = null;
  private activeShakeBtn: HTMLButtonElement | null = null;

  constructor() {
    this.ui = collectUiRefs();
    this.todayUtc = formatUtcDate(new Date());
    this.dailyRun = getSavedDailyRun(this.todayUtc);

    const initial = this.resolveInitialSession();
    this.state = initial.state;
    this.activeGhost = initial.ghost;
    this.activeTryNumber = initial.activeTry;
    this.displayedTryNumber = initial.displayedTry;
    this.boatFacing = this.deriveFacingFromMoves();
  }

  private deriveFacingFromMoves(): HexDirection {
    const last = this.state.moves.at(-1);
    return (last ? hexLineRelation(last.from, last.to).direction : null) ?? "SE";
  }

  public mount(): void {
    this.buildGridDom();
    this.syncInputModality("mouse");
    this.bindEvents();
    this.syncConditionSelector();
    this.render();
  }

  private resolveBoardSession(
    board: GeneratedBoard,
    saved: SavedDailyRun | null,
  ): { state: GameState; activeTry: number; displayedTry: number } {
    if (saved && saved.activeMoves.length > 0) {
      const resumed = replayMovesOntoBoard(board, saved.activeMoves);
      const tryNum = saved.activeTryNumber ?? Math.max(1, saved.totalTries);
      return { state: resumed, activeTry: tryNum, displayedTry: tryNum };
    }
    if (saved?.best) {
      const bestState = replayMovesOntoBoard(board, saved.best.moves);
      return { state: bestState, activeTry: saved.totalTries + 1, displayedTry: saved.best.tryNumber };
    }
    return { state: createGameState(board), activeTry: 1, displayedTry: 1 };
  }

  private resolveInitialSession(): {
    state: GameState;
    ghost: GhostRun | null;
    activeTry: number;
    displayedTry: number;
  } {
    const hashToken = extractGhostTokenFromHash(window.location.hash);
    const verifiedGhost = hashToken ? decodeAndVerifyGhostRun(hashToken) : null;

    if (verifiedGhost) {
      const board =
        verifiedGhost.mode === "daily"
          ? generateDailyBoard(verifiedGhost.seedKey)
          : generatePracticeBoard(verifiedGhost.seedKey, verifiedGhost.conditionId);

      if (verifiedGhost.mode === "daily") {
        const saved = getSavedDailyRun(verifiedGhost.seedKey);
        const resolved = this.resolveBoardSession(board, saved);
        return { ...resolved, ghost: verifiedGhost };
      }
      return { state: createGameState(board), ghost: verifiedGhost, activeTry: 1, displayedTry: 1 };
    }

    const dailyBoard = generateDailyBoard(this.todayUtc);
    const resolved = this.resolveBoardSession(dailyBoard, this.dailyRun);
    return { ...resolved, ghost: null };
  }

  private buildGridDom(): void {
    const rows: HTMLElement[] = [];
    let idx = 0;

    for (const rowSize of ROW_SIZES) {
      const rowEl = document.createElement("div");
      rowEl.className = "reef-row";
      rowEl.setAttribute("role", "row");

      for (let c = 0; c < rowSize; c++) {
        const cellWrap = document.createElement("div");
        cellWrap.className = "reef-cell";
        cellWrap.setAttribute("role", "gridcell");

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "reef-tile";
        btn.dataset.index = String(idx);
        btn.tabIndex = idx === this.focusedIndex ? 0 : -1;

        this.tileCells.push(cellWrap);
        this.tileButtons.push(btn);
        cellWrap.append(btn);
        rowEl.append(cellWrap);
        idx++;
      }
      rows.push(rowEl);
    }
    this.ui.reefGrid.replaceChildren(...rows);
  }

  private bindEvents(): void {
    installClosedByFallback(this.ui.rulesDialog);
    installClosedByFallback(this.ui.resultsDialog);

    if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
      this.ui.guidePopover.hidden = true;
      this.ui.guideBtn.addEventListener("click", () => {
        this.ui.guidePopover.hidden = !this.ui.guidePopover.hidden;
      });
      this.ui.guideCloseBtn.addEventListener("click", () => {
        this.ui.guidePopover.hidden = true;
      });
    }

    const wireDialogClose = (btn: HTMLButtonElement, dialog: HTMLDialogElement): void => {
      btn.addEventListener("click", (e) => {
        if (canAnimateTopLayerNatively()) {
          if (btn.type !== "submit") {
            dialog.close();
          }
          return;
        }
        e.preventDefault();
        closeTopLayer(dialog);
      });
    };

    if (!("command" in HTMLButtonElement.prototype)) {
      this.ui.rulesBtn.addEventListener("click", () => {
        if (!this.ui.rulesDialog.open) {
          this.ui.rulesDialog.showModal();
        }
      });
    }
    wireDialogClose(this.ui.rulesCloseBtn, this.ui.rulesDialog);
    wireDialogClose(this.ui.rulesXBtn, this.ui.rulesDialog);

    this.ui.statsBtn.addEventListener("click", () => this.openResultsDialog());
    this.ui.openResultsBtn.addEventListener("click", () => this.openResultsDialog());
    wireDialogClose(this.ui.resultsCloseBtn, this.ui.resultsDialog);
    wireDialogClose(this.ui.resultsInspectBtn, this.ui.resultsDialog);

    this.ui.modeToggleBtn.addEventListener("click", () => this.handleModeToggle());
    this.ui.tryPracticeBtn.addEventListener("click", () => this.startNewPracticeBoard());
    this.ui.newPracticeBtn.addEventListener("click", () => this.startNewPracticeBoard());
    this.ui.practiceSelect.addEventListener("change", () => this.startNewPracticeBoard());

    this.ui.resetDiveBtn.addEventListener("click", () => this.handleResetDive());
    this.ui.nextDiveBtn.addEventListener("click", () => this.handleNextOrRetryDive());
    this.ui.resultsNextBtn.addEventListener("click", () => {
      closeTopLayer(this.ui.resultsDialog);
      if (this.state.status === STATUS_PLAYING && this.state.moves.length > 0) {
        this.handleResetDive();
        return;
      }
      this.handleNextOrRetryDive();
    });

    this.ui.windBtn.addEventListener("click", () => {
      this.feedbackNote = null;
      this.mobileArmedHopIndex = null;
      this.state = toggleWindGust(this.state);
      this.render();
    });

    this.ui.prevRouteBtn.addEventListener("click", () => {
      this.showPrevRoute = !this.showPrevRoute;
      const prevAttempt = this.getPreviousAttempt();
      if (this.showPrevRoute && prevAttempt) {
        const hopsLabel = prevAttempt.hops === 1 ? "1 hop" : `${prevAttempt.hops} hops`;
        this.ui.announcer.textContent = `Showing previous route from Try #${prevAttempt.tryNumber} (${hopsLabel}).`;
      } else {
        this.ui.announcer.textContent = "Hidden previous route.";
      }
      this.render();
    });

    this.ui.togglePlayerRouteBtn.addEventListener("click", () => {
      this.showPlayerRoute = !this.showPlayerRoute;
      this.render();
    });
    this.ui.toggleGhostRouteBtn.addEventListener("click", () => {
      this.showGhostRoute = !this.showGhostRoute;
      this.render();
    });

    this.ui.receiptCopyBtn.addEventListener("click", () => void this.copyReceiptDirectly(this.ui.receiptCopyBtn));
    this.ui.receiptShareBtn.addEventListener("click", () => void this.shareResult(this.ui.receiptShareBtn));

    this.ui.reefGrid.addEventListener("pointerover", (e) => this.handleGridPointerOver(e));
    this.ui.reefGrid.addEventListener("pointerleave", (e) => this.handleGridPointerLeave(e));
    this.ui.reefGrid.addEventListener("focusin", (e) => this.handleGridFocusIn(e));
    this.ui.reefGrid.addEventListener("focusout", (e) => this.handleGridFocusOut(e));
    this.ui.reefGrid.addEventListener("pointerdown", (e) => this.handleGridPointerDown(e));
    window.addEventListener("pointermove", (e) => this.handleWindowPointerMove(e));
    window.addEventListener("pointerup", (e) => this.handleWindowPointerEnd(e));
    window.addEventListener("pointercancel", (e) => this.handleWindowPointerEnd(e));
    document.addEventListener("pointerdown", (e) => this.handleDocumentPointerDown(e));
    this.ui.reefGrid.addEventListener("click", (e) => this.handleGridClick(e));
    this.ui.reefGrid.addEventListener("keydown", (e) => this.handleGridKeyDown(e));
  }

  private getActiveDailyRun(): SavedDailyRun | null {
    if (this.state.board.mode !== "daily") return null;
    if (this.state.board.dateStr === this.todayUtc) {
      return this.dailyRun;
    }
    return getSavedDailyRun(this.state.board.dateStr);
  }

  private getCurrentChartBest(): SavedDailyAttempt | null {
    const daily = this.getActiveDailyRun();
    if (daily?.best) return daily.best;
    return this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc ? null : this.practiceBest;
  }

  private getCurrentTotalTries(): number {
    const daily = this.getActiveDailyRun();
    if (this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc) {
      return daily?.totalTries ?? 0;
    }
    return daily?.totalTries ?? this.practiceTotalTries;
  }

  private getCurrentAttempts(): readonly SavedDailyAttempt[] | undefined {
    const daily = this.getActiveDailyRun();
    if (this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc) {
      return daily?.attempts;
    }
    return daily?.attempts ?? this.practiceAttempts;
  }

  private getPreviousAttempt(): SavedDailyAttempt | null {
    const attempts = this.getCurrentAttempts();
    if (!attempts || attempts.length === 0) return null;
    for (let i = attempts.length - 1; i >= 0; i--) {
      const candidate = attempts.at(i);
      if (candidate && candidate.moves.length > 0) {
        return candidate;
      }
    }
    return null;
  }

  private handleResetDive(): void {
    if (this.state.status !== STATUS_PLAYING || this.state.moves.length === 0) return;
    this.clearTransientEffects();
    this.feedbackNote = null;

    if (this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc) {
      abandonDailyTry(this.state);
      this.dailyRun = getSavedDailyRun(this.todayUtc);
    } else if (this.state.board.mode === "practice") {
      this.practiceTotalTries += 1;
      const salvagedScore = Math.floor(this.state.rawPoints * 0.5);
      const maxScore = this.state.board.solution.maxScore;
      const efficiencyPct = maxScore > 0 ? Math.min(100, Math.round((salvagedScore / maxScore) * 100)) : 0;
      const abandonedAttempt: SavedDailyAttempt = {
        moves: this.state.moves.map((step) => ({ to: step.to, usedGust: step.usedGust })),
        finalScore: salvagedScore,
        hops: this.state.moves.length,
        tryNumber: this.practiceTotalTries,
        efficiencyPct,
        status: STATUS_STRANDED,
      };
      this.practiceAttempts.push(abandonedAttempt);
      if (!this.practiceBest || isBetterAttempt(abandonedAttempt, this.practiceBest)) {
        this.practiceBest = abandonedAttempt;
      }
    }

    const nextTry = this.getCurrentTotalTries() + 1;
    this.state = createGameState(this.state.board);
    this.activeTryNumber = nextTry;
    this.displayedTryNumber = nextTry;
    this.newBestNotice = false;
    this.mobileArmedHopIndex = null;
    this.scoutOriginIndex = null;
    this.focusedIndex = START_INDEX;
    this.boatFacing = "SE";
    this.ui.announcer.textContent = `Run abandoned — starting Try #${nextTry}.`;
    this.render();
  }

  private handleNextOrRetryDive(): void {
    this.clearTransientEffects();
    this.feedbackNote = null;
    const nextTry = this.getCurrentTotalTries() + 1;
    this.state = createGameState(this.state.board);
    this.activeTryNumber = nextTry;
    this.displayedTryNumber = nextTry;
    this.newBestNotice = false;
    this.mobileArmedHopIndex = null;
    this.scoutOriginIndex = null;
    this.focusedIndex = START_INDEX;
    this.boatFacing = "SE";
    this.showPlayerRoute = true;
    this.showGhostRoute = false;
    this.ui.announcer.textContent = `Starting Try #${nextTry}.`;
    this.render();
  }

  private clearTransientEffects(): void {
    this.clearTouchSuppression();
    this.activeTouchPointerId = null;
    this.touchScrubbing = false;
    for (const [idx, timer] of this.sinkRippleTimers.entries()) {
      window.clearTimeout(timer);
      const cell = this.tileCells.at(idx);
      if (cell) delete cell.dataset.justSunk;
    }
    this.sinkRippleTimers.clear();
    for (const cell of this.tileCells) {
      cell.querySelector(".haul-pop")?.remove();
    }
    for (const anim of this.ui.boatCarrier.getAnimations()) {
      anim.cancel();
    }
    for (const anim of this.ui.playerBoatHull.getAnimations()) {
      anim.cancel();
    }
    if (this.shakeTimer !== null) {
      window.clearTimeout(this.shakeTimer);
      this.shakeTimer = null;
    }
    if (this.resultsOpenTimer !== null) {
      window.clearTimeout(this.resultsOpenTimer);
      this.resultsOpenTimer = null;
    }
    if (this.activeShakeBtn) {
      delete this.activeShakeBtn.dataset.shake;
      this.activeShakeBtn = null;
    }
  }

  private syncConditionSelector(): void {
    this.ui.practiceSelect.value = this.state.board.condition.id;
  }

  private handleModeToggle(): void {
    if (this.state.board.mode === "daily") {
      this.startNewPracticeBoard();
      return;
    }
    this.loadDailyDive();
  }

  private loadDailyDive(): void {
    this.clearTransientEffects();
    this.dailyRun = getSavedDailyRun(this.todayUtc);
    const dailyBoard = generateDailyBoard(this.todayUtc);
    const resolved = this.resolveBoardSession(dailyBoard, this.dailyRun);
    this.state = resolved.state;
    this.activeTryNumber = resolved.activeTry;
    this.displayedTryNumber = resolved.displayedTry;
    this.newBestNotice = false;
    this.mobileArmedHopIndex = null;
    this.scoutOriginIndex = null;
    this.focusedIndex = this.state.currentIndex;
    this.boatFacing = this.deriveFacingFromMoves();
    this.feedbackNote = null;
    this.showPlayerRoute = true;
    this.showPrevRoute = false;
    this.showGhostRoute = this.matchesActiveGhost() && this.state.status !== STATUS_PLAYING;
    this.syncConditionSelector();
    this.render();
  }

  private startNewPracticeBoard(): void {
    this.clearTransientEffects();
    const chosenId = (this.ui.practiceSelect.value || "calm-lagoon") as ReefConditionId;
    const validCondition = getConditionById(chosenId);
    const seedKey = `p-${Date.now().toString(36)}-${this.practiceCounter++}`;
    const board = generatePracticeBoard(seedKey, validCondition.id);
    this.state = createGameState(board);
    this.practiceTotalTries = 0;
    this.practiceBest = null;
    this.practiceAttempts = [];
    this.activeTryNumber = 1;
    this.displayedTryNumber = 1;
    this.newBestNotice = false;
    this.mobileArmedHopIndex = null;
    this.scoutOriginIndex = null;
    this.focusedIndex = START_INDEX;
    this.boatFacing = "SE";
    this.feedbackNote = null;
    this.showPlayerRoute = true;
    this.showPrevRoute = false;
    this.showGhostRoute = false;
    this.render();
  }

  private matchesActiveGhost(): boolean {
    if (!this.activeGhost) return false;
    return (
      this.activeGhost.mode === this.state.board.mode &&
      this.activeGhost.seedKey === this.state.board.seedKey &&
      this.activeGhost.conditionId === this.state.board.condition.id
    );
  }

  private syncInputModality(pointerType: string): void {
    const isCoarse = window.matchMedia("(pointer: coarse)").matches;
    if (pointerType === "touch" || pointerType === "pen") {
      this.ui.reefGrid.dataset.modality = "touch";
      return;
    }
    this.ui.reefGrid.dataset.modality = isCoarse ? "touch" : "mouse";
  }

  private isTouchSession(): boolean {
    return (
      this.lastPointerType === "touch" ||
      this.lastPointerType === "pen" ||
      window.matchMedia("(pointer: coarse)").matches
    );
  }

  private isTouchPointerEvent(e: PointerEvent): boolean {
    return e.pointerType === "touch" || e.pointerType === "pen" || window.matchMedia("(pointer: coarse)").matches;
  }

  private isTouchInput(e: MouseEvent): boolean {
    if (e.detail === 0) return false;
    return this.isTouchSession();
  }

  private clearTouchSuppression(): void {
    this.suppressNextClick = false;
    if (this.suppressClickTimer !== null) {
      window.clearTimeout(this.suppressClickTimer);
      this.suppressClickTimer = null;
    }
  }

  private canScoutTile(idx: number): boolean {
    const cell = this.state.board.cells.at(idx);
    if (!cell || cell.kind === "water") return false;
    const dur = this.state.durability.at(idx) ?? 0;
    return dur > 0 || idx === this.state.currentIndex;
  }

  private handleGridPointerOver(e: PointerEvent): void {
    if (this.isTouchPointerEvent(e) || this.state.status !== STATUS_PLAYING) return;
    const tile = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".reef-tile");
    if (!tile) return;
    const idx = Number(tile.dataset.index);
    const nextScout = Number.isInteger(idx) && this.canScoutTile(idx) ? idx : null;
    if (nextScout !== this.scoutOriginIndex) {
      this.scoutOriginIndex = nextScout;
      this.renderTiles();
    }
  }

  private handleGridPointerLeave(e: PointerEvent): void {
    if (this.isTouchPointerEvent(e) || this.scoutOriginIndex === null) return;
    this.scoutOriginIndex = null;
    this.renderTiles();
  }

  private handleGridFocusIn(e: FocusEvent): void {
    if (this.state.status !== STATUS_PLAYING) return;
    const tile = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".reef-tile");
    if (!tile || !tile.matches(":focus-visible")) return;
    const idx = Number(tile.dataset.index);
    if (Number.isInteger(idx) && this.canScoutTile(idx) && idx !== this.scoutOriginIndex) {
      this.scoutOriginIndex = idx;
      this.renderTiles();
    }
  }

  private handleGridFocusOut(e: FocusEvent): void {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && this.ui.reefGrid.contains(nextTarget)) return;
    if (!this.ui.reefGrid.matches(":hover") && this.scoutOriginIndex !== null) {
      this.scoutOriginIndex = null;
      this.renderTiles();
    }
  }

  private handleGridPointerDown(e: PointerEvent): void {
    this.lastPointerType = e.pointerType || "mouse";
    this.syncInputModality(this.lastPointerType);
    if (this.lastPointerType !== "touch" && this.lastPointerType !== "pen") return;
    if (this.state.status !== STATUS_PLAYING) return;

    this.activeTouchPointerId = e.pointerId;
    this.touchStartX = e.clientX;
    this.touchStartY = e.clientY;
    this.touchScrubbing = false;
  }

  private handleWindowPointerMove(e: PointerEvent): void {
    if (e.pointerType === "mouse") {
      if (window.matchMedia("(pointer: coarse)").matches) return;
      this.lastPointerType = "mouse";
      this.syncInputModality("mouse");
      if (this.mobileArmedHopIndex !== null) {
        this.mobileArmedHopIndex = null;
        this.renderTiles();
      }
      return;
    }

    if (e.pointerId !== this.activeTouchPointerId || this.state.status !== STATUS_PLAYING) return;
    if (!this.touchScrubbing && Math.hypot(e.clientX - this.touchStartX, e.clientY - this.touchStartY) >= 10) {
      this.touchScrubbing = true;
    }
    if (!this.touchScrubbing) return;

    const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLButtonElement>(".reef-tile");
    const hitIdx = hit ? Number(hit.dataset.index) : -1;
    const validIdx = Number.isInteger(hitIdx) && this.canScoutTile(hitIdx) ? hitIdx : null;
    const isPlayable = validIdx !== null && getLegalMoves(this.state).some((m) => m.to === validIdx);
    const nextArmed = isPlayable ? validIdx : null;

    if (validIdx !== this.scoutOriginIndex || nextArmed !== this.mobileArmedHopIndex) {
      this.scoutOriginIndex = validIdx;
      this.mobileArmedHopIndex = nextArmed;
      this.renderTiles();
    }
  }

  private handleWindowPointerEnd(e: PointerEvent): void {
    if (e.pointerId !== this.activeTouchPointerId) return;
    if (this.touchScrubbing && e.type === "pointerup") {
      this.clearTouchSuppression();
      this.suppressNextClick = true;
      this.suppressClickTimer = window.setTimeout(() => this.clearTouchSuppression(), 360);
    }
    this.activeTouchPointerId = null;
    this.touchScrubbing = false;
  }

  private handleDocumentPointerDown(e: PointerEvent): void {
    const target = e.target as Node | null;
    if (
      target &&
      !this.ui.reefGrid.contains(target) &&
      (this.scoutOriginIndex !== null || this.mobileArmedHopIndex !== null)
    ) {
      this.scoutOriginIndex = null;
      this.mobileArmedHopIndex = null;
      this.renderTiles();
    }
  }

  private resolveTouchScout(idx: number, cell: BoardCell, dur: number, target: HTMLButtonElement): void {
    if (idx === this.state.currentIndex) {
      this.scoutOriginIndex = this.scoutOriginIndex === idx ? null : idx;
      this.mobileArmedHopIndex = null;
      this.feedbackNote = null;
      this.render();
      return;
    }

    if (cell.kind !== "water" && cell.kind !== "pier" && dur > 0) {
      if (this.scoutOriginIndex !== idx) {
        this.scoutOriginIndex = idx;
        this.mobileArmedHopIndex = null;
        this.feedbackNote = null;
        this.ui.announcer.textContent = `Showing valid moves from Row ${cell.row + 1} tile ${cell.col + 1}.`;
        this.render();
        return;
      }
      this.scoutOriginIndex = null;
      this.mobileArmedHopIndex = null;
      this.renderTiles();
      this.handleInvalidTileTap(idx, target);
      return;
    }

    const hadActiveHighlight = this.scoutOriginIndex !== null || this.mobileArmedHopIndex !== null;
    this.scoutOriginIndex = null;
    this.mobileArmedHopIndex = null;
    if ((cell.kind === "water" || dur <= 0) && hadActiveHighlight) {
      this.feedbackNote = null;
      this.render();
      return;
    }
    this.renderTiles();
    this.handleInvalidTileTap(idx, target);
  }

  private handleTouchGridClick(idx: number, target: HTMLButtonElement): void {
    if (getLegalMoves(this.state).some((m) => m.to === idx)) {
      if (this.mobileArmedHopIndex === idx) {
        this.mobileArmedHopIndex = null;
        this.scoutOriginIndex = null;
        this.commitMove(idx);
        return;
      }
      this.mobileArmedHopIndex = idx;
      this.scoutOriginIndex = idx;
      this.feedbackNote = null;
      this.ui.announcer.textContent = "Valid hop — showing moves from here. Tap again to sail.";
      this.render();
      return;
    }

    const cell = this.state.board.cells.at(idx);
    if (!cell) return;
    const dur = this.state.durability.at(idx) ?? 0;
    this.resolveTouchScout(idx, cell, dur, target);
  }

  private handleGridClick(e: MouseEvent): void {
    if (this.suppressNextClick) {
      this.clearTouchSuppression();
      return;
    }

    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".reef-tile");
    if (!target) return;
    const idx = Number(target.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= TOTAL_CELLS) return;

    this.setRovingFocus(idx);
    if (this.state.status !== STATUS_PLAYING) {
      return;
    }

    if (this.isTouchInput(e)) {
      this.handleTouchGridClick(idx, target);
      return;
    }

    if (getLegalMoves(this.state).some((m) => m.to === idx)) {
      this.commitMove(idx);
      return;
    }

    this.handleInvalidTileTap(idx, target);
  }

  private handleInvalidTileTap(idx: number, targetBtn: HTMLButtonElement): void {
    const { message, shouldShake } = explainInvalidTap(this.state, idx);
    if (!message) return;
    this.feedbackNote = message;
    this.ui.announcer.textContent = message;
    this.updateSignalStrip();
    if (shouldShake) {
      this.triggerTileShake(targetBtn);
    }
  }

  private triggerTileShake(btn: HTMLButtonElement): void {
    if (this.shakeTimer !== null) {
      window.clearTimeout(this.shakeTimer);
      this.shakeTimer = null;
    }
    if (this.activeShakeBtn) {
      delete this.activeShakeBtn.dataset.shake;
    }
    this.activeShakeBtn = btn;
    window.requestAnimationFrame(() => {
      btn.dataset.shake = ATTR_TRUE;
      this.shakeTimer = window.setTimeout(() => {
        delete btn.dataset.shake;
        if (this.activeShakeBtn === btn) {
          this.activeShakeBtn = null;
        }
        this.shakeTimer = null;
      }, 320);
    });
  }

  private triggerSinkRipple(tileIndex: number): void {
    const cellEl = this.tileCells.at(tileIndex);
    if (!cellEl) return;

    const existing = this.sinkRippleTimers.get(tileIndex);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    delete cellEl.dataset.justSunk;
    window.requestAnimationFrame(() => {
      cellEl.dataset.justSunk = ATTR_TRUE;
      const timer = window.setTimeout(() => {
        delete cellEl.dataset.justSunk;
        this.sinkRippleTimers.delete(tileIndex);
      }, 420);
      this.sinkRippleTimers.set(tileIndex, timer);
    });
  }

  private spawnHaulPop(targetIndex: number, step: MoveStep | undefined, stateAfter: GameState): void {
    const cellEl = this.tileCells.at(targetIndex);
    if (!cellEl) return;

    cellEl.querySelector(".haul-pop")?.remove();
    let text = "";
    let tone = "neutral";

    if (stateAfter.status === STATUS_ESCAPED) {
      text = "BANKED!";
      tone = "good";
    } else if (stateAfter.status === STATUS_STRANDED) {
      text = "STRANDED";
      tone = "alert";
    } else if (step?.beaconEarned) {
      text = `×${1 + stateAfter.beaconsHit} ⚡`;
      tone = "boost";
    } else if (step && step.pointsEarned > 0) {
      text = `+${step.pointsEarned}`;
      tone = step.pointsEarned >= 150 ? "boost" : "good";
    }

    if (!text) return;

    const pop = createHiddenSpan("haul-pop");
    pop.dataset.tone = tone;
    pop.textContent = text;
    cellEl.append(pop);
    window.setTimeout(() => {
      pop.remove();
    }, 750);
  }

  private animateBoatHop(fromIndex: number, toIndex: number, distance: number): number {
    if (!window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      return 0;
    }

    for (const anim of this.ui.boatCarrier.getAnimations()) {
      anim.cancel();
    }
    for (const anim of this.ui.playerBoatHull.getAnimations()) {
      anim.cancel();
    }

    const duration = Math.min(480, 240 + Math.max(1, distance) * 55);
    const from = boatPercentCoords(fromIndex);
    const to = boatPercentCoords(toIndex);
    const midX = (from.xPct + to.xPct) * 0.5;
    const midY = (from.yPct + to.yPct) * 0.5 - (0.9 + distance * 0.25);

    this.ui.boatCarrier.animate(
      [
        { transform: `translate3d(${from.xPct.toFixed(4)}%, ${from.yPct.toFixed(4)}%, 0)` },
        { transform: `translate3d(${midX.toFixed(4)}%, ${midY.toFixed(4)}%, 0)`, offset: 0.5 },
        { transform: `translate3d(${to.xPct.toFixed(4)}%, ${to.yPct.toFixed(4)}%, 0)` },
      ],
      { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );

    this.ui.playerBoatHull.animate(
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

  private finalizeFinishedAttempt(): void {
    if (this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc) {
      const prevBest = this.dailyRun?.best ?? null;
      recordDailyCompletion(this.state);
      this.dailyRun = getSavedDailyRun(this.todayUtc);
      const latest = this.dailyRun?.attempts.at(-1);
      this.displayedTryNumber = latest?.tryNumber ?? this.activeTryNumber;
      this.newBestNotice = latest !== undefined && (prevBest === null || isBetterAttempt(latest, prevBest));
      this.activeTryNumber = (this.dailyRun?.totalTries ?? this.displayedTryNumber) + 1;
      return;
    }

    this.practiceTotalTries += 1;
    const tryNum = this.practiceTotalTries;
    const attempt: SavedDailyAttempt = {
      moves: this.state.moves.map((step) => ({ to: step.to, usedGust: step.usedGust })),
      finalScore: this.state.finalScore,
      hops: this.state.moves.length,
      tryNumber: tryNum,
      efficiencyPct: this.state.efficiencyPct,
      status: this.state.status === STATUS_ESCAPED ? STATUS_ESCAPED : STATUS_STRANDED,
    };
    this.practiceAttempts.push(attempt);
    const improved = !this.practiceBest || isBetterAttempt(attempt, this.practiceBest);
    if (improved) {
      this.practiceBest = attempt;
    }
    this.displayedTryNumber = tryNum;
    this.newBestNotice = improved;
    this.activeTryNumber = this.practiceTotalTries + 1;
  }

  private commitMove(targetIndex: number): void {
    const departedIndex = this.state.currentIndex;
    const nextState = applyMove(this.state, targetIndex);
    if (nextState === this.state) return;

    const rel = hexLineRelation(departedIndex, targetIndex);
    if (rel.direction) {
      this.boatFacing = rel.direction;
    }

    this.feedbackNote = null;
    this.mobileArmedHopIndex = null;
    this.newBestNotice = false;
    this.state = nextState;
    this.scoutOriginIndex = this.state.status === STATUS_PLAYING && !this.isTouchSession() ? targetIndex : null;
    this.setRovingFocus(targetIndex);

    const lastStep = this.state.moves.at(-1);
    if ((this.state.durability.at(departedIndex) ?? 0) === 0) {
      this.triggerSinkRipple(departedIndex);
    }

    this.announceMoveResult(targetIndex);

    if (this.state.status === STATUS_PLAYING) {
      if (this.state.board.mode === "daily" && this.state.board.dateStr === this.todayUtc) {
        const updated = recordDailyProgress(this.state);
        if (updated) {
          this.dailyRun = updated;
          this.displayedTryNumber = updated.activeTryNumber ?? this.activeTryNumber;
        }
      }
    } else {
      this.finalizeFinishedAttempt();
      if (this.matchesActiveGhost()) {
        this.showGhostRoute = true;
      }
    }

    this.render();
    const hopMs = this.animateBoatHop(departedIndex, targetIndex, rel.distance);
    this.spawnHaulPop(targetIndex, lastStep, this.state);

    const shouldAutoOpenLogbook = this.state.status !== STATUS_PLAYING;
    if (shouldAutoOpenLogbook) {
      if (this.resultsOpenTimer !== null) {
        window.clearTimeout(this.resultsOpenTimer);
      }
      this.resultsOpenTimer = window.setTimeout(
        () => {
          this.resultsOpenTimer = null;
          this.openResultsDialog();
        },
        hopMs > 0 ? hopMs + 240 : 80,
      );
    }
  }

  private announceMoveResult(targetIndex: number): void {
    const landedCell = this.state.board.cells.at(targetIndex);
    const landedLabel = landedCell ? friendlyKindLabel(landedCell.kind) : "tile";
    const hops = this.state.moves.length;

    if (this.state.status === STATUS_ESCAPED) {
      this.ui.announcer.textContent = `Docked at Exit Pier with ${this.state.finalScore} points in ${hops} hops!`;
    } else if (this.state.status === STATUS_STRANDED) {
      this.ui.announcer.textContent = `Stranded on ${landedLabel}. Half salvaged: ${this.state.finalScore} points in ${hops} hops.`;
    } else {
      const nextJump = landedCell?.jump ?? 1;
      this.ui.announcer.textContent = `Landed on ${landedLabel}, hop ${nextJump}, haul ${this.state.finalScore} points.`;
    }
  }

  private setRovingFocus(index: number): void {
    const prevBtn = this.tileButtons.at(this.focusedIndex);
    if (prevBtn) prevBtn.tabIndex = -1;
    this.focusedIndex = index;
    const nextBtn = this.tileButtons.at(index);
    if (nextBtn) nextBtn.tabIndex = 0;
  }

  private handleGridKeyDown(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
      return;
    }

    const origin = e.composedPath().at(0);
    if (!(origin instanceof HTMLButtonElement) || !origin.classList.contains("reef-tile")) {
      return;
    }

    const best = this.findSpatialCandidate(origin, e.key);
    if (!best) {
      return;
    }

    e.preventDefault();
    const nextIdx = Number(best.dataset.index);
    if (Number.isInteger(nextIdx)) {
      this.setRovingFocus(nextIdx);
      if (this.state.status === STATUS_PLAYING) {
        this.scoutOriginIndex = nextIdx;
        this.renderTiles();
      }
    }
    best.focus();
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private findSpatialCandidate(
    origin: HTMLButtonElement,
    key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  ): HTMLButtonElement | null {
    const cur = origin.getBoundingClientRect();
    const curCx = cur.left + cur.width * 0.5;
    const curCy = cur.top + cur.height * 0.5;
    const tolerance = 4;

    let alignedBest: HTMLButtonElement | null = null;
    let alignedScore = Infinity;
    let alignedTie = Infinity;

    let fallbackBest: HTMLButtonElement | null = null;
    let fallbackScore = Infinity;

    for (const cand of this.tileButtons) {
      if (cand === origin) continue;
      if (typeof cand.checkVisibility === "function" && !cand.checkVisibility()) continue;

      const r = cand.getBoundingClientRect();
      const candCx = r.left + r.width * 0.5;
      const candCy = r.top + r.height * 0.5;

      const metrics = this.computeDirectionMetrics(cur, curCx, curCy, r, candCx, candCy, key, tolerance);
      if (!metrics) continue;

      if (metrics.overlaps) {
        if (metrics.gap < alignedScore || (metrics.gap === alignedScore && metrics.perpOffset < alignedTie)) {
          alignedScore = metrics.gap;
          alignedTie = metrics.perpOffset;
          alignedBest = cand;
        }
      } else {
        const weighted = metrics.gap + 2 * metrics.perpOffset;
        if (weighted < fallbackScore) {
          fallbackScore = weighted;
          fallbackBest = cand;
        }
      }
    }

    return alignedBest ?? fallbackBest;
  }

  private computeDirectionMetrics(
    cur: DOMRect,
    curCx: number,
    curCy: number,
    cand: DOMRect,
    candCx: number,
    candCy: number,
    key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
    tolerance: number,
  ): { gap: number; perpOffset: number; overlaps: boolean } | null {
    switch (key) {
      case "ArrowRight":
        if (cand.left < cur.right - tolerance) return null;
        return {
          gap: Math.max(0, cand.left - cur.right),
          perpOffset: Math.abs(candCy - curCy),
          overlaps: Math.min(cand.bottom, cur.bottom) > Math.max(cand.top, cur.top),
        };
      case "ArrowLeft":
        if (cand.right > cur.left + tolerance) return null;
        return {
          gap: Math.max(0, cur.left - cand.right),
          perpOffset: Math.abs(candCy - curCy),
          overlaps: Math.min(cand.bottom, cur.bottom) > Math.max(cand.top, cur.top),
        };
      case "ArrowDown":
        if (cand.top < cur.bottom - tolerance) return null;
        return {
          gap: Math.max(0, cand.top - cur.bottom),
          perpOffset: Math.abs(candCx - curCx),
          overlaps: Math.min(cand.right, cur.right) > Math.max(cand.left, cur.left),
        };
      case "ArrowUp":
        if (cand.bottom > cur.top + tolerance) return null;
        return {
          gap: Math.max(0, cur.top - cand.bottom),
          perpOffset: Math.abs(candCx - curCx),
          overlaps: Math.min(cand.right, cur.right) > Math.max(cand.left, cur.left),
        };
    }
  }

  private syncBoatPosition(): void {
    this.ui.playerBoat.dataset.facing = this.boatFacing;
    this.ui.playerBoat.dataset.status = this.state.status;
    const pos = boatPercentCoords(this.state.currentIndex);
    this.ui.boatCarrier.style.transform = `translate3d(${pos.xPct.toFixed(4)}%, ${pos.yPct.toFixed(4)}%, 0)`;
  }

  private render(): void {
    this.renderHeaderAndBanners();
    this.renderTelemetry();
    this.renderTiles();
    this.renderOverlay();
    this.syncBoatPosition();
    this.renderPostDiveBar();
  }

  private renderHeaderAndBanners(): void {
    const isDaily = this.state.board.mode === "daily";
    this.ui.modeBadge.textContent = isDaily
      ? `No. ${this.state.board.puzzleNumber ?? 1} · ${this.state.board.condition.name}`
      : `Practice · ${this.state.board.condition.name}`;
    this.ui.modeToggleLabel.textContent = isDaily ? "Practice" : "Daily";
    this.ui.modeToggleBtn.setAttribute(
      "aria-label",
      isDaily ? "Switch to Practice Reefs" : "Return to Today's Daily Reef",
    );
    this.ui.practiceBar.hidden = isDaily;

    const ghostMatches = this.matchesActiveGhost();
    this.ui.ghostBanner.hidden = !ghostMatches;
    if (ghostMatches && this.activeGhost) {
      if (this.state.status === STATUS_PLAYING) {
        this.ui.ghostBannerText.textContent = "Friend’s Ghost awaits — finish a run to compare Score, Hops & Tries";
      } else {
        const g = this.activeGhost;
        const gLabel = g.status === STATUS_ESCAPED ? "Docked" : "Stranded";
        this.ui.ghostBannerText.textContent = `Friend’s Ghost: ${g.finalScore.toLocaleString("en-US")} pts · ${g.hops}h · Try #${g.tryNumber} (${gLabel})`;
      }
    }
  }

  private formatWindLabel(): string {
    if (this.state.gustsRemaining <= 0) {
      return "🌬 Gust (0)";
    }
    return this.state.gustArmed ? `🌬 Armed (${this.state.gustsRemaining})` : `🌬 Gust (${this.state.gustsRemaining})`;
  }

  private renderTideBarometer(): void {
    const hops = this.state.moves.length;
    const best = this.getCurrentChartBest();
    this.ui.sailsPill.textContent = hops === 1 ? "1 Hop" : `${hops} Hops`;

    if (this.state.status === STATUS_PLAYING) {
      this.ui.divePill.textContent = `Try #${this.activeTryNumber}`;
      if (best) {
        this.ui.tideSep2.hidden = false;
        this.ui.tidePill.hidden = false;
        this.ui.tidePill.dataset.urgent = ATTR_FALSE;
        this.ui.tidePill.textContent = `Best ${best.finalScore.toLocaleString("en-US")} · ${best.hops}h (#${best.tryNumber})`;
      } else {
        this.ui.tideSep2.hidden = true;
        this.ui.tidePill.hidden = true;
        this.ui.tidePill.textContent = "";
      }
      return;
    }

    this.ui.divePill.textContent = `Try #${this.displayedTryNumber}`;
    this.ui.tideSep2.hidden = false;
    this.ui.tidePill.hidden = false;
    if (this.newBestNotice) {
      this.ui.tidePill.dataset.urgent = ATTR_TRUE;
      this.ui.tidePill.textContent = "New Best!";
    } else if (best) {
      this.ui.tidePill.dataset.urgent = ATTR_FALSE;
      this.ui.tidePill.textContent = `Best ${best.finalScore.toLocaleString("en-US")} · ${best.hops}h (#${best.tryNumber})`;
    } else {
      this.ui.tidePill.dataset.urgent = ATTR_FALSE;
      this.ui.tidePill.textContent = this.state.status === STATUS_ESCAPED ? "Docked" : "Stranded";
    }
  }

  private renderTelemetry(): void {
    const finished = this.state.status !== STATUS_PLAYING;
    this.ui.statScoreLabel.textContent = formatHaulHeading(this.state.status);
    this.ui.statScoreValue.textContent = this.state.finalScore.toLocaleString("en-US");

    const maxScore = this.state.board.solution.maxScore;
    this.ui.haulTargetNote.textContent = `/ ${maxScore.toLocaleString("en-US")} MAX`;

    if (this.state.beaconsHit > 0) {
      this.ui.statMultiplier.hidden = false;
      this.ui.statMultiplier.textContent = `×${1 + this.state.beaconsHit}`;
    } else {
      this.ui.statMultiplier.hidden = true;
    }

    const pct = maxScore > 0 ? Math.min(100, Math.round((this.state.finalScore / maxScore) * 100)) : 100;
    this.ui.haulProgressBar.value = pct;
    this.ui.haulProgressBar.setAttribute(
      "aria-valuetext",
      `${pct}% of Reef Max (${this.state.finalScore} of ${maxScore} points)`,
    );
    this.ui.haulProgressBar.style.setProperty("--haul-pct", String(pct));

    this.renderTideBarometer();

    this.ui.helmBar.hidden = finished;
    if (!finished) {
      this.ui.resetDiveBtn.disabled = this.state.moves.length === 0;
      const prevAttempt = this.getPreviousAttempt();
      this.ui.prevRouteBtn.hidden = prevAttempt === null;
      if (prevAttempt) {
        const hopsLabel = prevAttempt.hops === 1 ? "1h" : `${prevAttempt.hops}h`;
        this.ui.prevRouteBtn.setAttribute(ATTR_ARIA_PRESSED, this.showPrevRoute ? ATTR_TRUE : ATTR_FALSE);
        this.ui.prevRouteBtn.title = `Toggle route from Try #${prevAttempt.tryNumber} (${prevAttempt.finalScore.toLocaleString("en-US")} pts · ${hopsLabel})`;
      }
      const hasGust = this.state.board.condition.windGusts > 0;
      this.ui.windBtn.hidden = !hasGust;
      if (hasGust) {
        this.ui.windBtn.disabled = this.state.gustsRemaining <= 0;
        this.ui.windBtn.setAttribute(ATTR_ARIA_PRESSED, this.state.gustArmed ? ATTR_TRUE : ATTR_FALSE);
        this.ui.windBtn.textContent = this.formatWindLabel();
      }
    }

    this.updateSignalStrip();
  }

  private updateSignalStrip(): void {
    if (this.state.status === STATUS_PLAYING) {
      if (this.feedbackNote) {
        this.ui.signalStrip.hidden = false;
        this.ui.signalStrip.dataset.tone = "alert";
        this.ui.signalText.textContent = this.feedbackNote;
        return;
      }
      this.ui.signalStrip.hidden = true;
      this.ui.signalText.textContent = "";
      return;
    }

    this.ui.signalStrip.hidden = false;
    const hops = this.state.moves.length;
    const hopLabel = hops === 1 ? "1 hop" : `${hops} hops`;
    if (this.state.status === STATUS_ESCAPED) {
      const rank = getRankTitle(STATUS_ESCAPED, this.state.efficiencyPct);
      const bestNote = this.newBestNotice ? " · New Best!" : "";
      this.ui.signalStrip.dataset.tone = "good";
      this.ui.signalText.textContent = `${rank.title} — ${this.state.efficiencyPct}% in ${hopLabel}${bestNote}`;
      return;
    }

    this.ui.signalStrip.dataset.tone = "alert";
    this.ui.signalText.textContent = `Stranded in ${hopLabel} — 50% salvaged by rescue launch`;
  }

  private rebuildTileContent(btn: HTMLButtonElement, cell: BoardCell, sunk: boolean): void {
    if (cell.kind === "water") {
      btn.replaceChildren();
      return;
    }

    const children: Node[] = [createHiddenSpan("tile-sprite")];
    if (!sunk) {
      if (cell.kind === "pier") {
        const el = document.createElement(TAG_SPAN);
        el.className = "tile-jump tile-jump--pier";
        el.textContent = "EXIT";
        children.push(el);
      } else if (cell.jump > 0) {
        const el = document.createElement(TAG_SPAN);
        el.className = cell.kind === "raft" ? "tile-jump tile-jump--raft" : "tile-jump";
        el.textContent = String(cell.jump);
        children.push(el);
      }
    }

    btn.replaceChildren(...children);
  }

  private syncArmedHopPill(
    idx: number,
    cellKind: BoardCell["kind"],
    legalMove: LegalMove | undefined,
    isArmedHop: boolean,
  ): void {
    const cellEl = this.tileCells.at(idx);
    if (!cellEl) return;

    const existingPill = cellEl.querySelector<HTMLElement>(".hop-confirm-pill");
    if (!isArmedHop || !legalMove) {
      existingPill?.remove();
      return;
    }

    const pill = existingPill ?? createHiddenSpan("hop-confirm-pill");
    pill.dataset.gust = legalMove.usedGust ? ATTR_TRUE : ATTR_FALSE;
    if (cellKind === "pier") {
      pill.textContent = "DOCK ✓";
    } else {
      pill.textContent = legalMove.usedGust ? "GUST ✓" : "HOP ✓";
    }
    if (!existingPill) {
      cellEl.append(pill);
    }
  }

  private renderSingleTile(
    btn: HTMLButtonElement,
    cell: BoardCell,
    legalMove: LegalMove | undefined,
    scoutMove: LegalMove | undefined,
  ): void {
    const idx = cell.index;
    const dur = this.state.durability.at(idx) ?? 0;
    const visited = this.state.collected.at(idx) ?? false;
    const isCurrent = idx === this.state.currentIndex;
    const sunk = (dur <= 0 && !isCurrent) || cell.kind === "water";
    const isArmedHop = legalMove !== undefined && this.mobileArmedHopIndex === idx;
    const isScoutOrigin = this.state.status === STATUS_PLAYING && this.scoutOriginIndex === idx;

    btn.dataset.kind = cell.kind;
    if (cell.kind === "stone") {
      btn.dataset.tier = String(getStoneTier(cell.jump));
    } else {
      delete btn.dataset.tier;
    }
    btn.dataset.jump = String(cell.jump);
    btn.dataset.durability = String(dur);
    btn.dataset.sunk = sunk ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.visited = visited ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.current = isCurrent ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.legal = legalMove !== undefined ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.gustMove = legalMove?.usedGust ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.armedHop = isArmedHop ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.scoutOrigin = isScoutOrigin ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.scoutTarget = scoutMove !== undefined ? ATTR_TRUE : ATTR_FALSE;
    btn.dataset.scoutGust = scoutMove?.usedGust ? ATTR_TRUE : ATTR_FALSE;

    const nextLabel = buildAccessibleTileLabel(cell, dur, visited, isCurrent, legalMove);
    if (btn.getAttribute("aria-label") !== nextLabel) {
      btn.setAttribute("aria-label", nextLabel);
    }

    const renderKey = `${this.state.board.seedKey}:${cell.kind}:${cell.jump}:${sunk ? 1 : 0}`;
    if (btn.dataset.renderKey !== renderKey) {
      this.rebuildTileContent(btn, cell, sunk);
      btn.dataset.renderKey = renderKey;
    }

    this.syncArmedHopPill(idx, cell.kind, legalMove, isArmedHop);
  }

  private renderTiles(): void {
    const legalMap = new Map<number, LegalMove>();
    const scoutMap = new Map<number, LegalMove>();
    if (this.state.status === STATUS_PLAYING) {
      for (const m of getLegalMoves(this.state)) {
        legalMap.set(m.to, m);
      }
      if (this.scoutOriginIndex !== null) {
        for (const m of getScoutMovesFromTile(this.state, this.scoutOriginIndex)) {
          scoutMap.set(m.to, m);
        }
      }
    }

    for (const btn of this.tileButtons) {
      const idx = Number(btn.dataset.index);
      const cell = this.state.board.cells.at(idx);
      if (cell) {
        this.renderSingleTile(btn, cell, legalMap.get(idx), scoutMap.get(idx));
      }
    }
  }

  private appendActiveWakeToOverlay(out: SVGElement[], segments: { from: number; to: number }[]): void {
    for (const seg of segments) {
      const pathD = createCurvedPathD(seg.from, seg.to, 0);
      out.push(
        createSvgElement("path", {
          d: pathD,
          fill: STROKE_NONE,
          stroke: "var(--route-casing)",
          "stroke-width": "5",
          "stroke-opacity": "0.75",
          "stroke-linecap": STROKE_ROUND,
        }),
      );
      out.push(
        createSvgElement("path", {
          d: pathD,
          fill: STROKE_NONE,
          stroke: "var(--route-player)",
          "stroke-width": "2.6",
          "stroke-opacity": "0.86",
          "stroke-linecap": STROKE_ROUND,
        }),
      );

      const dotCenter = tileCenter(seg.from);
      out.push(
        createSvgElement("circle", {
          cx: String(dotCenter.x),
          cy: String(dotCenter.y),
          r: "4.5",
          fill: "var(--route-player)",
          stroke: "var(--route-casing)",
          "stroke-width": "1.5",
        }),
      );
    }
  }

  private renderOverlay(): void {
    const children: SVGElement[] = [];

    if (this.state.status === STATUS_PLAYING) {
      if (this.showPrevRoute) {
        const prevAttempt = this.getPreviousAttempt();
        if (prevAttempt && prevAttempt.moves.length > 0) {
          this.appendRouteToOverlay(
            children,
            plannedMovesToSegments(prevAttempt.moves),
            "var(--route-prev)",
            "#1f1100",
            -9,
            true,
          );
        }
      }
      if (this.showPlayerRoute && this.state.moves.length > 0) {
        this.appendActiveWakeToOverlay(
          children,
          this.state.moves.map((m) => ({ from: m.from, to: m.to })),
        );
      }
      this.ui.routeOverlay.replaceChildren(...children);
      return;
    }

    if (this.showPlayerRoute && this.state.moves.length > 0) {
      this.appendRouteToOverlay(
        children,
        this.state.moves.map((m) => ({ from: m.from, to: m.to })),
        "var(--route-player)",
        "#031d14",
        0,
        false,
      );
    }

    if (this.showGhostRoute && this.matchesActiveGhost() && this.activeGhost && this.activeGhost.moves.length > 0) {
      const ghostSteps = plannedMovesToSegments(this.activeGhost.moves);
      this.appendRouteToOverlay(children, ghostSteps, "var(--route-ghost)", "#260015", -10, true);
    }

    this.ui.routeOverlay.replaceChildren(...children);
  }

  private appendRouteToOverlay(
    out: SVGElement[],
    segments: { from: number; to: number }[],
    strokeColor: string,
    labelColor: string,
    lateralShift: number,
    dashed: boolean,
  ): void {
    segments.forEach((seg, idx) => {
      const pathD = createCurvedPathD(seg.from, seg.to, lateralShift);
      const dashProps: Record<string, string> = dashed ? { "stroke-dasharray": "7 5" } : {};

      out.push(
        createSvgElement("path", {
          d: pathD,
          fill: STROKE_NONE,
          stroke: "var(--route-casing)",
          "stroke-width": dashed ? "5.6" : "6.5",
          "stroke-linecap": STROKE_ROUND,
          ...dashProps,
        }),
      );

      out.push(
        createSvgElement("path", {
          d: pathD,
          fill: STROKE_NONE,
          stroke: strokeColor,
          "stroke-width": dashed ? "3.2" : "4",
          "stroke-linecap": STROKE_ROUND,
          "stroke-opacity": dashed ? "0.94" : "0.92",
          ...dashProps,
        }),
      );

      const dest = tileCenter(seg.to);
      const bx = dest.x + (lateralShift === 0 ? 0 : lateralShift * 0.7);
      const by = dest.y - 24;
      out.push(
        createSvgElement("circle", {
          cx: String(bx),
          cy: String(by),
          r: "10",
          fill: strokeColor,
          stroke: "var(--route-casing)",
          "stroke-width": "1.5",
        }),
      );
      const num = createSvgElement("text", {
        x: String(bx),
        y: String(by + 3.5),
        "text-anchor": "middle",
        "font-size": "11",
        "font-weight": "700",
        fill: labelColor,
      });
      num.textContent = String(idx + 1);
      out.push(num);
    });
  }

  private renderPostDiveBar(): void {
    const finished = this.state.status !== STATUS_PLAYING;
    this.ui.postDiveBar.hidden = !finished;
    if (!finished) return;

    this.ui.nextDiveBtn.hidden = false;
    this.ui.nextDiveBtn.textContent = "Try Again";
    this.ui.togglePlayerRouteBtn.setAttribute(ATTR_ARIA_PRESSED, this.showPlayerRoute ? ATTR_TRUE : ATTR_FALSE);

    const ghostMatches = this.matchesActiveGhost();
    this.ui.toggleGhostRouteBtn.hidden = !ghostMatches;
    if (ghostMatches && this.activeGhost) {
      this.ui.toggleGhostRouteBtn.setAttribute(ATTR_ARIA_PRESSED, this.showGhostRoute ? ATTR_TRUE : ATTR_FALSE);
      this.ui.toggleGhostRouteBtn.textContent = `Ghost (${this.activeGhost.finalScore.toLocaleString("en-US")})`;
    }

    this.ui.tryPracticeBtn.textContent = this.state.board.mode === "daily" ? "Practice" : "New Chart";
  }

  private resolveShareTargetState(): {
    shareState: GameState;
    tryNumber: number;
    totalTries: number;
    attempts?: readonly SavedDailyAttempt[];
  } {
    const best = this.getCurrentChartBest();
    const totalTries = this.getCurrentTotalTries();
    const attempts = this.getCurrentAttempts();

    if (best) {
      return {
        shareState: replayMovesOntoBoard(this.state.board, best.moves),
        tryNumber: best.tryNumber,
        totalTries: Math.max(best.tryNumber, totalTries),
        attempts,
      };
    }

    return {
      shareState: this.state,
      tryNumber: this.displayedTryNumber,
      totalTries: Math.max(this.displayedTryNumber, totalTries),
      attempts,
    };
  }

  private getCanonicalGameHref(): string | undefined {
    const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    return link?.href || undefined;
  }

  private buildCurrentSharePayload(): SharePayloadParts {
    const { shareState, tryNumber, totalTries, attempts } = this.resolveShareTargetState();
    return buildSharePayload(shareState, {
      baseHref: window.location.href,
      canonicalHref: this.getCanonicalGameHref(),
      tryNumber,
      totalTries,
      attempts,
    });
  }

  private createAttemptRow(params: {
    tryNumber: number;
    finalScore: number;
    efficiencyPct: number;
    hops: number;
    status: "escaped" | "stranded" | "playing";
    moves: readonly PlannedMove[];
    isBest: boolean;
    isActive: boolean;
  }): HTMLTableRowElement {
    const row = document.createElement("tr");
    if (params.isBest) row.dataset.best = ATTR_TRUE;
    if (params.isActive) row.dataset.active = ATTR_TRUE;

    const tryCell = document.createElement("th");
    tryCell.scope = "row";
    tryCell.className = "attempt-try-cell";
    tryCell.append(document.createTextNode(`#${params.tryNumber}`));
    if (params.isBest) {
      const badge = document.createElement(TAG_SPAN);
      badge.className = "attempt-best-badge";
      badge.textContent = "Best";
      tryCell.append(badge);
    }

    const scoreCell = document.createElement("td");
    scoreCell.className = "attempt-score-cell";
    scoreCell.append(document.createTextNode(params.finalScore.toLocaleString("en-US")));
    const pctSpan = document.createElement(TAG_SPAN);
    pctSpan.className = "attempt-pct";
    pctSpan.textContent = ` (${params.efficiencyPct}%)`;
    scoreCell.append(pctSpan);

    const hopsCell = document.createElement("td");
    hopsCell.className = "attempt-hops-cell";
    hopsCell.textContent = String(params.hops);

    const routeCell = document.createElement("td");
    routeCell.className = "attempt-route-cell";
    const outcomeSpan = document.createElement(TAG_SPAN);
    outcomeSpan.className = "attempt-outcome";
    outcomeSpan.dataset.status = params.status;
    if (params.status === STATUS_ESCAPED) {
      outcomeSpan.textContent = "Docked";
    } else if (params.status === STATUS_STRANDED) {
      outcomeSpan.textContent = "Salvaged";
    } else {
      outcomeSpan.textContent = "In progress";
    }

    const trailSpan = document.createElement(TAG_SPAN);
    trailSpan.className = "attempt-trail";
    trailSpan.textContent = formatAttemptTrail(this.state.board.cells, params.moves, params.status);
    routeCell.append(outcomeSpan, trailSpan);

    row.append(tryCell, scoreCell, hopsCell, routeCell);
    return row;
  }

  private renderAttemptsLog(): void {
    const attempts = this.getCurrentAttempts() ?? [];
    const best = this.getCurrentChartBest();
    const chartLabel =
      this.state.board.mode === "daily" ? `Reef #${this.state.board.puzzleNumber ?? 1} Attempts` : "Practice Attempts";
    this.ui.attemptsLegend.textContent = chartLabel;

    const rows: HTMLTableRowElement[] = [];
    for (const attempt of attempts) {
      rows.push(
        this.createAttemptRow({
          tryNumber: attempt.tryNumber,
          finalScore: attempt.finalScore,
          efficiencyPct: attempt.efficiencyPct,
          hops: attempt.hops,
          status: attempt.status,
          moves: attempt.moves,
          isBest: best !== null && attempt.tryNumber === best.tryNumber,
          isActive: false,
        }),
      );
    }

    if (this.state.status === STATUS_PLAYING && this.state.moves.length > 0) {
      rows.push(
        this.createAttemptRow({
          tryNumber: this.activeTryNumber,
          finalScore: this.state.finalScore,
          efficiencyPct: this.state.efficiencyPct,
          hops: this.state.moves.length,
          status: STATUS_PLAYING,
          moves: this.state.moves.map((m) => ({ to: m.to, usedGust: m.usedGust })),
          isBest: false,
          isActive: true,
        }),
      );
    }

    const hasRows = rows.length > 0;
    this.ui.attemptsEmpty.hidden = hasRows;
    this.ui.attemptsTableWrap.hidden = !hasRows;
    this.ui.attemptsTbody.replaceChildren(...rows);
  }

  private renderPastDailyLogs(stats: StoredStats): void {
    const entries = Object.entries(stats.dailyRuns)
      .filter(([dateKey, run]) => {
        if (!run.best) return false;
        return this.state.board.mode !== "daily" || dateKey !== this.state.board.dateStr;
      })
      .sort(([a], [b]) => b.localeCompare(a));

    if (entries.length === 0) {
      this.ui.pastDaysDetails.hidden = true;
      this.ui.pastDaysTbody.replaceChildren();
      return;
    }

    this.ui.pastDaysDetails.hidden = false;
    this.ui.pastDaysSummary.textContent = `Past Daily Reefs (${entries.length})`;

    const rows: HTMLTableRowElement[] = [];
    for (const [dateKey, run] of entries) {
      const best = run.best;
      if (!best) continue;
      const row = document.createElement("tr");

      const reefCell = document.createElement("th");
      reefCell.scope = "row";
      reefCell.className = "attempt-try-cell";
      reefCell.textContent = `#${getPuzzleNumber(dateKey)} · ${dateKey}`;

      const bestCell = document.createElement("td");
      bestCell.className = "attempt-score-cell";
      bestCell.textContent = `${best.finalScore.toLocaleString("en-US")} (${best.efficiencyPct}%)`;

      const hopsCell = document.createElement("td");
      hopsCell.className = "attempt-hops-cell";
      hopsCell.textContent = `${best.hops}h ${best.status === STATUS_ESCAPED ? "🚤" : "🌊"}`;

      const triesCell = document.createElement("td");
      triesCell.textContent = String(run.totalTries);

      row.append(reefCell, bestCell, hopsCell, triesCell);
      rows.push(row);
    }
    this.ui.pastDaysTbody.replaceChildren(...rows);
  }

  private renderReceiptPreview(payload: SharePayloadParts): void {
    const linkEl = document.createElement("a");
    linkEl.className = "receipt-link";
    linkEl.href = payload.shareUrl;
    linkEl.target = "_blank";
    linkEl.rel = "noopener";
    linkEl.textContent = payload.shareUrl;

    this.ui.receiptCode.replaceChildren(document.createTextNode(`${payload.textWithoutUrl}\n`), linkEl);
  }

  private renderResultsSummarySection(shareState: GameState, tryNumber: number, totalTries: number): void {
    const justFinished = this.state.status !== STATUS_PLAYING;
    const headerState = justFinished ? this.state : shareState;
    const rank = getRankTitle(headerState.status, headerState.efficiencyPct);
    const hopsText = shareState.moves.length === 1 ? "1 hop" : `${shareState.moves.length} hops`;

    this.ui.resultsTitle.textContent = rank.title;
    this.ui.resultsSubtitle.textContent = rank.summary;

    if (justFinished && tryNumber !== this.displayedTryNumber) {
      this.ui.resultsScoreNum.textContent = `Try #${this.displayedTryNumber}: ${this.state.finalScore.toLocaleString("en-US")} pts (${this.state.efficiencyPct}%) · Best: ${shareState.finalScore.toLocaleString("en-US")} pts (#${tryNumber})`;
    } else {
      const bestTag = justFinished && this.newBestNotice && totalTries > 1 ? " · New Best!" : "";
      this.ui.resultsScoreNum.textContent = `${shareState.finalScore.toLocaleString("en-US")} pts (${shareState.efficiencyPct}%) · ${hopsText} · Try #${tryNumber}/${totalTries}${bestTag}`;
    }

    this.ui.resultsMaxNum.textContent = `Reef Max: ${shareState.board.solution.maxScore.toLocaleString("en-US")} pts (Route Hidden)`;
    this.ui.resultsEfficiencyBar.value = justFinished ? this.state.efficiencyPct : shareState.efficiencyPct;

    if (this.matchesActiveGhost() && this.activeGhost) {
      const playerMetrics: RunMetrics = {
        finalScore: shareState.finalScore,
        hops: shareState.moves.length,
        tryNumber,
        status: shareState.status === STATUS_ESCAPED ? STATUS_ESCAPED : STATUS_STRANDED,
      };
      const verdict = describeGhostComparison(playerMetrics, this.activeGhost);
      this.ui.resultsGhostCompare.hidden = false;
      this.ui.resultsGhostCompare.textContent = `👻 ${verdict} (${compareRuns(playerMetrics, this.activeGhost) >= 0 ? "Ahead" : "Behind"})`;
    } else {
      this.ui.resultsGhostCompare.hidden = true;
    }

    this.renderReceiptPreview(this.buildCurrentSharePayload());
  }

  private openResultsDialog(): void {
    const best = this.getCurrentChartBest();
    const hasCompletedRecord = this.state.status !== STATUS_PLAYING || best !== null;

    this.ui.shareStatus.textContent = "";
    delete this.ui.shareStatus.dataset.tone;
    this.ui.resultsDiveSection.hidden = !hasCompletedRecord;
    this.ui.resultsNextBtn.hidden = this.state.status === STATUS_PLAYING && this.state.moves.length === 0;
    this.ui.resultsNextBtn.textContent = "Try Again";

    if (hasCompletedRecord) {
      const { shareState, tryNumber, totalTries } = this.resolveShareTargetState();
      this.renderResultsSummarySection(shareState, tryNumber, totalTries);
    } else {
      this.ui.resultsTitle.textContent = "Captain’s Logbook";
    }

    const stats = loadStats();
    const escapeRate = stats.played > 0 ? Math.round((stats.escaped / stats.played) * 100) : 0;
    this.ui.statsPlayed.textContent = String(stats.played);
    this.ui.statsEscaped.textContent = `${escapeRate}%`;
    this.ui.statsStreak.textContent = String(stats.currentStreak);
    this.ui.statsBest.textContent = stats.bestScore.toLocaleString("en-US");

    this.renderAttemptsLog();
    this.renderPastDailyLogs(stats);

    if (!this.ui.resultsDialog.open) {
      this.ui.resultsDialog.showModal();
    }
  }

  private showShareFeedback(
    triggerBtn: HTMLButtonElement,
    buttonLabel: string,
    statusText: string,
    isAlert = false,
  ): void {
    const defaultLabel = triggerBtn.dataset.defaultLabel ?? (triggerBtn.textContent?.trim() || "Share");
    triggerBtn.dataset.defaultLabel = defaultLabel;
    triggerBtn.textContent = buttonLabel;

    const prevTimer = this.shareButtonTimers.get(triggerBtn);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timer = window.setTimeout(() => {
      triggerBtn.textContent = defaultLabel;
      this.shareButtonTimers.delete(triggerBtn);
    }, 2200);
    this.shareButtonTimers.set(triggerBtn, timer);

    let announced = statusText;
    if (announced === this.lastShareAnnouncement) {
      announced += "\u00A0";
    }
    this.lastShareAnnouncement = statusText;

    if (this.ui.resultsDialog.open) {
      if (isAlert) {
        this.ui.shareStatus.dataset.tone = "alert";
      } else {
        delete this.ui.shareStatus.dataset.tone;
      }
      this.ui.shareStatus.textContent = announced;
    }
    this.ui.announcer.textContent = announced;
  }

  private legacyExecCommandCopy(text: string): boolean {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const host = this.ui.resultsDialog.open ? this.ui.resultsDialog : document.body;
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.setAttribute(ATTR_ARIA_HIDDEN, ATTR_TRUE);
    field.tabIndex = -1;
    field.style.cssText =
      "position:fixed;inset-block-start:0;inset-inline-start:0;inline-size:1px;block-size:1px;opacity:0;pointer-events:none;";
    host.append(field);
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, text.length);
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      prevFocus?.focus({ preventScroll: true });
    }
  }

  private selectReceiptTextFallback(triggerBtn: HTMLButtonElement): void {
    if (!this.ui.resultsDialog.open) {
      this.openResultsDialog();
    }

    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(this.ui.receiptCode);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    this.ui.receiptPreview.focus({ preventScroll: true });

    this.showShareFeedback(triggerBtn, "Selected", "Press Ctrl+C or ⌘C to copy", true);
  }

  private async copyPayloadToClipboard(text: string, triggerBtn: HTMLButtonElement): Promise<void> {
    let copied = false;
    if (typeof navigator.clipboard?.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      copied = this.legacyExecCommandCopy(text);
    }

    if (copied) {
      this.showShareFeedback(triggerBtn, "Copied!", "Copied to clipboard");
      return;
    }

    this.selectReceiptTextFallback(triggerBtn);
  }

  private async copyReceiptDirectly(triggerBtn: HTMLButtonElement): Promise<void> {
    const payload = this.buildCurrentSharePayload();
    await this.copyPayloadToClipboard(payload.fullText, triggerBtn);
  }

  private selectWebShareData(payload: SharePayloadParts): ShareData | null {
    const shareData: ShareData = {
      title: payload.title,
      text: payload.textWithoutUrl,
      url: payload.shareUrl,
    };
    const textOnlyData: ShareData = { title: payload.title, text: payload.fullText };
    const canShare = typeof navigator.canShare === "function" ? (d: ShareData) => navigator.canShare(d) : () => true;

    if (canShare(shareData)) return shareData;
    if (canShare(textOnlyData)) return textOnlyData;
    return null;
  }

  private async shareResult(triggerBtn: HTMLButtonElement): Promise<void> {
    const payload = this.buildCurrentSharePayload();

    if (typeof navigator.share === "function") {
      const chosenData = this.selectWebShareData(payload);
      if (chosenData) {
        try {
          await navigator.share(chosenData);
          this.showShareFeedback(triggerBtn, "Shared!", "Shared expedition result");
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") {
            return;
          }
        }
      }
    }

    await this.copyPayloadToClipboard(payload.fullText, triggerBtn);
  }
}

export function initAtoll(): void {
  const start = (): void => {
    const app = new AtollApp();
    app.mount();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
    return;
  }
  start();
}
