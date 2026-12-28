/**
 * DOM-safe flat transit UI components (no innerHTML) following Modern Web Guidance:
 *  - Quantified Chrome Dino loading progress screen (ReadableStream bytes + step)
 *  - Top bar (presets, start/end dates, category, search, 3D/Flat toggle, Dino Night toggle)
 *  - Live Dino Scoreboard HUD (mutated only when discrete day changes)
 *  - Bottom playback bar + 6-line Tube legend + rowan.fyi footer
 *  - Interactive hover ticket, Station Departures Board, and live Feature Route Sheet
 */

import {
  DATE_PRESETS,
  DAY_MS,
  EVENT_VISUALS,
  STAGE_LINES,
  formatIsoDate,
  formatNiceDate,
  formatPct,
  isSafeHttpUrl,
  loadLiveFeatureDetail,
} from "./_data";
import { drawDino } from "./_sprites";
import { TRUNK_DISPLAY_ORDER, type MilestoneStation } from "./_transit-layout";
import type {
  AdoptionData,
  Feature,
  LiveFeatureDetail,
  LoadProgress,
  StageKey,
  TimelineDataset,
  UrlState,
} from "./_types";

const SVG_NS = "http://www.w3.org/2000/svg";
const CLS_SECTION_LABEL = "ct-section-label";
const CLS_LINK_TAG = "ct-link-tag";
const CLS_BTN = "ct-btn";
const STYLE_MONO_MUTED = "font-family:var(--font-mono);font-size:11px;color:var(--ink-muted);";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | null | undefined>,
  children?: (Node | string | null | undefined)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "className") node.className = String(val);
      else if (key === "style") node.setAttribute("style", String(val));
      else if (val === true) node.setAttribute(key, "");
      else node.setAttribute(key, String(val));
    }
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      node.append(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function safeLink(label: string, url: string | null | undefined, className?: string): HTMLAnchorElement | null {
  if (!isSafeHttpUrl(url)) return null;
  return el("a", { href: url, target: "_blank", rel: "noopener noreferrer", className }, [label]);
}

export interface LoaderHandle {
  update: (progress: LoadProgress) => void;
  showError: (message: string) => void;
  hide: () => void;
}

export function mountQuantifiedLoader(): LoaderHandle {
  const dinoCanvas = el("canvas", { width: "60", height: "48", "aria-hidden": "true" });
  const ctx = dinoCanvas.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    drawDino(ctx, 30, 44, 2, "#535353", "idle");
  }

  const pctEl = el("span", { className: "ct-loader-pct" }, ["0%"]);
  const fillEl = el("div", { className: "ct-progress-fill" });
  const labelEl = el("span", {}, ["Connecting…"]);
  const detailEl = el("span", {}, ["0 KB"]);

  const card = el("div", { className: "ct-loader-card", role: "status", "aria-live": "polite" }, [
    el("div", { className: "ct-loader-top" }, [
      el("div", { style: "display:flex;align-items:flex-end;gap:10px;" }, [
        dinoCanvas,
        el("h2", { className: "ct-loader-title" }, ["Chromium Transit"]),
      ]),
      pctEl,
    ]),
    el("div", { className: "ct-progress-track" }, [fillEl]),
    el("div", { className: "ct-loader-meta" }, [labelEl, detailEl]),
  ]);

  const root = el("div", { className: "ct-loader", id: "ct-loader" }, [card]);
  document.body.append(root);

  return {
    update(p) {
      pctEl.textContent = `${p.percent}%`;
      fillEl.style.width = `${Math.max(2, Math.min(100, p.percent))}%`;
      labelEl.textContent = p.label;
      detailEl.textContent = p.detail;
    },
    showError(message) {
      pctEl.textContent = "ERR";
      labelEl.textContent = "Unable to start visualiser";
      detailEl.textContent = message;
    },
    hide() {
      root.classList.add("hidden");
      root.setAttribute("inert", "");
    },
  };
}

function buildAdoptionSvg(adoption: AdoptionData | null, isNight: boolean): HTMLElement {
  if (!adoption || !adoption.pts.length) {
    return el("div", { className: "ct-adopt-panel", style: STYLE_MONO_MUTED }, [
      "Not yet publicly instrumented via WebDX UseCounter on webstatus.dev.",
    ]);
  }
  const pts = adoption.pts;
  const W = 336;
  const H = 64;
  const padX = 4;
  const padY = 8;
  const minT = pts[0].tMs;
  const maxT = Math.max(minT + DAY_MS, pts[pts.length - 1].tMs);
  const maxP = Math.max(0.0001, ...pts.map((p) => p.pct));
  const stroke = isNight ? "#34D399" : "#00782A";

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", String(H));
  svg.style.display = "block";

  const barW = Math.max(6, Math.floor((W - padX * 2) / Math.max(pts.length, 1)) - 2);
  for (const pt of pts) {
    const x = padX + ((pt.tMs - minT) / (maxT - minT)) * (W - padX * 2 - barW);
    const barH = Math.max(2, Math.round((pt.pct / maxP) * (H - padY * 2)));
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(Math.round(x)));
    rect.setAttribute("y", String(H - padY - barH));
    rect.setAttribute("width", String(barW));
    rect.setAttribute("height", String(barH));
    rect.setAttribute("fill", stroke);
    svg.append(rect);
  }

  return el("div", { className: "ct-adopt-panel" }, [
    el(
      "div",
      {
        style:
          "display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:11px;margin-bottom:4px;",
      },
      [
        el("strong", {}, [`web_feature: ${adoption.webFeature}`]),
        el("strong", { style: `color:${stroke};` }, [`${formatPct(adoption.latestPct)} page loads`]),
      ],
    ),
    svg,
    el(
      "div",
      {
        style:
          "display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:10px;color:var(--ink-muted);margin-top:2px;",
      },
      [
        el("span", {}, [formatIsoDate(pts[0].tMs)]),
        el("span", {}, [`Peak ${formatPct(adoption.peakPct)}`]),
        el("span", {}, [formatIsoDate(pts[pts.length - 1].tMs)]),
      ],
    ),
  ]);
}

function renderLiveDetailSection(container: HTMLElement, feature: Feature, detail: LiveFeatureDetail): void {
  const parts: HTMLElement[] = [];

  if (detail.summary) {
    parts.push(
      el("p", { style: "margin:0;font-size:12.5px;line-height:1.45;color:var(--ink-strong);" }, [detail.summary]),
    );
  }

  const sigNodes: (HTMLElement | null)[] = [];
  if (detail.signals.firefox) {
    sigNodes.push(
      detail.signals.firefox.url
        ? safeLink(`Firefox: ${detail.signals.firefox.text} ↗`, detail.signals.firefox.url, CLS_LINK_TAG)
        : el("span", { className: CLS_LINK_TAG }, [`Firefox: ${detail.signals.firefox.text}`]),
    );
  }
  if (detail.signals.safari) {
    sigNodes.push(
      detail.signals.safari.url
        ? safeLink(`Safari: ${detail.signals.safari.text} ↗`, detail.signals.safari.url, CLS_LINK_TAG)
        : el("span", { className: CLS_LINK_TAG }, [`Safari: ${detail.signals.safari.text}`]),
    );
  }
  if (detail.signals.baseline) {
    sigNodes.push(el("span", { className: CLS_LINK_TAG }, [`Baseline: ${detail.signals.baseline.status}`]));
  }
  const cleanSigs = sigNodes.filter((n): n is HTMLElement => n !== null);
  if (cleanSigs.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Ecosystem Signals (Live)"]),
        el("div", { className: "ct-link-row" }, cleanSigs),
      ]),
    );
  }

  const extraLinks: (HTMLAnchorElement | null)[] = [
    safeLink("Spec ↗", detail.specUrl, CLS_LINK_TAG),
    ...detail.explainerUrls.map((u, i) => safeLink(i === 0 ? "Explainer ↗" : `Explainer ${i + 1} ↗`, u, CLS_LINK_TAG)),
    ...detail.blinkDevUrls.map((b) => safeLink(`blink-dev (${b.stage}) ↗`, b.url, CLS_LINK_TAG)),
    safeLink("W3C TAG ↗", detail.tagReviewUrl, CLS_LINK_TAG),
    safeLink("Chromium Bug ↗", detail.bugUrl, CLS_LINK_TAG),
    feature.adoption
      ? safeLink("WebStatus.dev ↗", `https://webstatus.dev/features/${feature.adoption.webFeature}`, CLS_LINK_TAG)
      : null,
  ];
  const validExtra = extraLinks.filter((a): a is HTMLAnchorElement => a !== null);
  if (validExtra.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Live Spec, Thread & Issue Links"]),
        el("div", { className: "ct-link-row" }, validExtra),
      ]),
    );
  }

  if (detail.recentActivity.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Live ChromeStatus Gates & Comments"]),
        el(
          "div",
          { className: "ct-activity-list" },
          detail.recentActivity
            .slice(0, 12)
            .map((item) =>
              el("div", { className: "ct-activity-row" }, [
                el("span", { style: "color:var(--ink-muted);flex-shrink:0;" }, [item.date]),
                el("span", { style: "font-weight:700;flex-shrink:0;" }, [item.author]),
                el("span", { style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, [item.text]),
              ]),
            ),
        ),
      ]),
    );
  }

  if (!parts.length) {
    parts.push(
      el("div", { style: STYLE_MONO_MUTED }, [
        "Live ChromeStatus detail unavailable right now — use the direct ChromeStatus link above.",
      ]),
    );
  }
  container.replaceChildren(...parts);
}

export interface TransitShellCallbacks {
  onRangeChange: (start: string, end: string) => void;
  onCategoryChange: (category: string) => void;
  onSelectFeature: (feature: Feature) => void;
  onHoverFeaturePreview: (feature: Feature | null) => void;
  onClearSelection: () => void;
  onThemeToggle: (isNight: boolean) => void;
  onViewModeToggle: (flat: boolean) => void;
  onZoomFactor: (factor: number) => void;
  onCameraReset: () => void;
}

export interface TransitShellHandle {
  playBtn: HTMLButtonElement;
  speedBtn: HTMLButtonElement;
  restartBtn: HTMLButtonElement;
  scrubber: HTMLInputElement;
  playheadReadout: HTMLElement;
  setScoreboard: (shipped: number, approved: number, total: number, mstoneLabel: string) => void;
  setStageCounts: (counts: Record<StageKey, number>) => void;
  setFeaturesForSearch: (features: readonly Feature[]) => void;
  showTooltip: (feature: Feature, clientX: number, clientY: number) => void;
  hideTooltip: (immediate?: boolean) => void;
  openFeatureSheet: (feature: Feature | null, isNight: boolean) => void;
  openStationBoard: (station: MilestoneStation) => void;
  closeDrawer: () => void;
}

export function createTransitShell(
  data: TimelineDataset,
  initialState: UrlState,
  cb: TransitShellCallbacks,
): TransitShellHandle {
  const brand = el("a", { className: "ct-brand", href: "/made/chromium-timeline/" }, [
    el("span", { className: "ct-roundel-mini", "aria-hidden": "true" }),
    "Chromium Transit",
  ]);

  const presetEl = el("select", { className: "ct-field", id: "ct-preset", "aria-label": "Date range preset" }, [
    ...DATE_PRESETS.map((p) => el("option", { value: p.id }, [p.label])),
    el("option", { value: "custom" }, ["Custom dates"]),
  ]);
  const startEl = el("input", {
    type: "date",
    id: "ct-start",
    value: initialState.start,
    min: "2024-01-01",
    max: "2026-12-31",
    "aria-label": "Start date",
  });
  const endEl = el("input", {
    type: "date",
    id: "ct-end",
    value: initialState.end,
    min: "2024-01-01",
    max: "2026-12-31",
    "aria-label": "End date",
  });
  const datePair = el("div", { className: "ct-date-pair" }, [startEl, el("span", {}, ["→"]), endEl]);

  const catEl = el("select", { className: "ct-field", id: "ct-category", "aria-label": "Filter by category" }, [
    el("option", { value: "all" }, ["All areas"]),
    ...data.categories.map((c) => el("option", { value: c }, [c])),
  ]);
  catEl.value = initialState.category || "all";

  const searchInput = el("input", {
    type: "search",
    id: "ct-search",
    className: "ct-field",
    placeholder: "Find feature route…",
    autocomplete: "off",
    "aria-label": "Search features",
  });
  const searchResults = el("div", { className: "ct-search-results", role: "listbox" });
  const searchWrap = el("div", { className: "ct-search-wrap" }, [searchInput, searchResults]);

  const viewBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-view-btn", title: "Toggle 3D Voxel / Top-Down Flat" },
    ["Flat Map"],
  );
  const themeBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-theme-btn", title: "Toggle Dino Night Mode" },
    ["☾ Night"],
  );

  const topbar = el("header", { className: "ct-topbar" }, [
    brand,
    el("div", { className: "ct-controls" }, [presetEl, datePair, catEl, searchWrap, viewBtn, themeBtn]),
  ]);

  // Top-right Chrome Dino Scoreboard (DOM-contained, updates only on integer day change!)
  const scoreboard = el("div", { className: "ct-scoreboard", id: "ct-scoreboard", "aria-live": "off" }, [
    "SHP 0000  APR 0000  TOT 0000",
  ]);

  // Bottom-left camera zoom + gesture hint
  const zoomOutBtn = el("button", { type: "button", className: CLS_BTN, "aria-label": "Zoom out" }, ["−"]);
  const zoomInBtn = el("button", { type: "button", className: CLS_BTN, "aria-label": "Zoom in" }, ["+"]);
  const zoomResetBtn = el("button", { type: "button", className: CLS_BTN }, ["Reset"]);
  const hintChip = el("span", { className: "ct-hint-chip" }, [
    "Drag: pan · Right-drag: tilt · Scroll: zoom · Click train or station",
  ]);
  const zoomControls = el("div", { className: "ct-zoom-controls" }, [zoomOutBtn, zoomInBtn, zoomResetBtn, hintChip]);

  const followName = el("strong", {
    style: "max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
  });
  const unfollowBtn = el(
    "button",
    { type: "button", className: CLS_BTN, style: "height:22px;padding:0 6px;font-size:10.5px;" },
    ["Clear"],
  );
  const followBanner = el("div", { className: "ct-follow-banner" }, [
    el("span", { style: "color:var(--ink-muted);" }, ["ROUTE:"]),
    followName,
    unfollowBtn,
  ]);

  const drawer = el("aside", { className: "ct-drawer hidden", inert: true, "aria-label": "Route details" });
  const tooltip = el("div", { className: "ct-tooltip" });

  // Bottom playback + 6-line Tube legend with live counts + rowan.fyi footer
  const playBtn = el("button", { type: "button", className: CLS_BTN, id: "ct-play-btn" }, ["⏸ Pause"]);
  const speedBtn = el("button", { type: "button", className: CLS_BTN, id: "ct-speed-btn", style: "min-width:44px;" }, [
    "1×",
  ]);
  const restartBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-restart-btn", title: "Restart timeline" },
    ["↺"],
  );
  const scrubber = el("input", {
    type: "range",
    className: "ct-scrubber",
    id: "ct-scrubber",
    min: "0",
    max: "1000",
    value: "0",
    "aria-label": "Timeline scrubber",
  });
  const playheadReadout = el("span", { className: "ct-playhead-readout" }, ["—"]);

  const stageCountEls = new Map<StageKey, HTMLElement>();
  const legendItems: HTMLElement[] = [
    ...TRUNK_DISPLAY_ORDER.map((k) => {
      const cntEl = el("strong", { style: "font-variant-numeric:tabular-nums;" }, ["0"]);
      stageCountEls.set(k, cntEl);
      return el("span", { className: "ct-legend-item" }, [
        el("span", { className: "ct-line-swatch", style: `background:${STAGE_LINES[k].colorDay};` }),
        `${STAGE_LINES[k].short} `,
        cntEl,
      ]);
    }),
    el("span", {}, ["|"]),
    el("span", { className: "ct-legend-item" }, [
      el("span", { className: "ct-cube-swatch", style: `background:${EVENT_VISUALS.lgtm.colorDay};` }),
      "LGTM",
    ]),
    el("span", { className: "ct-legend-item" }, [
      el("span", { className: "ct-cube-swatch", style: `background:${EVENT_VISUALS.blink_dev.colorDay};` }),
      "blink-dev",
    ]),
    el("span", { className: "ct-legend-item" }, [
      el("span", { className: "ct-cube-swatch", style: `background:${EVENT_VISUALS.github_issue.colorDay};` }),
      "GitHub",
    ]),
  ];

  const footerLinks = el("div", { className: "ct-footer-links" }, [
    el("a", { href: "https://rowan.fyi" }, ["🌐 rowan.fyi"]),
    safeLink("🦋 @rowan.fyi", "https://bsky.app/profile/rowan.fyi"),
    safeLink("🦣 @rowan_m@mastodon.social", "https://mastodon.social/@rowan_m"),
    safeLink("🐙 Code", "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/chromium-timeline"),
  ]);

  const bottombar = el("footer", { className: "ct-bottombar" }, [
    el("div", { className: "ct-playback-row" }, [playBtn, speedBtn, restartBtn, scrubber, playheadReadout]),
    el("div", { className: "ct-legend-row" }, [el("div", { className: "ct-legend-items" }, legendItems), footerLinks]),
  ]);

  document.body.append(topbar, scoreboard, zoomControls, followBanner, drawer, tooltip, bottombar);

  const matchedPreset = DATE_PRESETS.find((p) => p.start === initialState.start && p.end === initialState.end);
  presetEl.value = matchedPreset ? matchedPreset.id : "custom";

  const emitRange = () => {
    const s = startEl.value;
    const e = endEl.value;
    if (!s || !e || s >= e) return;
    const m = DATE_PRESETS.find((p) => p.start === s && p.end === e);
    presetEl.value = m ? m.id : "custom";
    cb.onRangeChange(s, e);
  };
  presetEl.addEventListener("change", () => {
    const p = DATE_PRESETS.find((x) => x.id === presetEl.value);
    if (!p) return;
    startEl.value = p.start;
    endEl.value = p.end;
    cb.onRangeChange(p.start, p.end);
  });
  startEl.addEventListener("change", emitRange);
  endEl.addEventListener("change", emitRange);
  catEl.addEventListener("change", () => cb.onCategoryChange(catEl.value));

  let isFlat = initialState.view === "flat";
  if (isFlat) {
    viewBtn.textContent = "Voxel 3D";
    viewBtn.classList.add("active");
  }
  viewBtn.addEventListener("click", () => {
    isFlat = !isFlat;
    viewBtn.textContent = isFlat ? "Voxel 3D" : "Flat Map";
    viewBtn.classList.toggle("active", isFlat);
    cb.onViewModeToggle(isFlat);
  });

  let isNight = initialState.theme === "night";
  if (isNight) {
    document.documentElement.dataset.theme = "night";
    themeBtn.textContent = "☀ Day";
    themeBtn.classList.add("active");
  }
  themeBtn.addEventListener("click", () => {
    isNight = !isNight;
    document.documentElement.dataset.theme = isNight ? "night" : "";
    themeBtn.textContent = isNight ? "☀ Day" : "☾ Night";
    themeBtn.classList.toggle("active", isNight);
    cb.onThemeToggle(isNight);
  });

  zoomInBtn.addEventListener("click", () => cb.onZoomFactor(0.76));
  zoomOutBtn.addEventListener("click", () => cb.onZoomFactor(1.3));
  zoomResetBtn.addEventListener("click", () => cb.onCameraReset());

  const closeDrawer = () => {
    drawer.classList.add("hidden");
    drawer.setAttribute("inert", "");
    followBanner.classList.remove("visible");
    cb.onClearSelection();
  };
  unfollowBtn.addEventListener("click", closeDrawer);

  // Search autocomplete
  let searchable: readonly Feature[] = data.features;
  const renderSearch = () => {
    const q = searchInput.value.trim().toLowerCase();
    if (!q) {
      searchResults.classList.remove("open");
      return;
    }
    const hits: Feature[] = [];
    for (const f of searchable) {
      const hay = `${f.name} ${f.category} M${f.shippedMilestone ?? ""}`.toLowerCase();
      if (hay.includes(q)) {
        hits.push(f);
        if (hits.length >= 20) break;
      }
    }
    if (!hits.length) {
      searchResults.replaceChildren(el("div", { style: `padding:10px;${STYLE_MONO_MUTED}` }, ["No matching features"]));
    } else {
      searchResults.replaceChildren(
        ...hits.map((f) => {
          const mLabel = f.shippedMilestone ? `M${f.shippedMilestone}` : STAGE_LINES[f.currentStage].short;
          const btn = el("button", { type: "button", className: "ct-search-item" }, [
            el("span", { className: "ct-search-title" }, [f.name]),
            el("span", { className: "ct-search-meta" }, [
              el("strong", {}, [mLabel]),
              el("span", {}, [`Start ${f.firstDate}`]),
              el("span", {}, [f.shippedDate ? `Ship ${f.shippedDate}` : "In flight"]),
              el("span", {}, [f.category]),
            ]),
          ]);
          btn.addEventListener("click", () => {
            searchResults.classList.remove("open");
            searchInput.value = "";
            cb.onSelectFeature(f);
          });
          return btn;
        }),
      );
    }
    searchResults.classList.add("open");
  };
  searchInput.addEventListener("input", renderSearch);
  searchInput.addEventListener("focus", () => {
    if (searchInput.value.trim()) renderSearch();
  });
  document.addEventListener("click", (ev) => {
    if (ev.target instanceof Node && !topbar.contains(ev.target)) {
      searchResults.classList.remove("open");
    }
  });

  // Hover ticket
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipHover = false;
  tooltip.addEventListener("pointerenter", () => {
    tooltipHover = true;
    if (hideTimer) clearTimeout(hideTimer);
  });
  tooltip.addEventListener("pointerleave", () => {
    tooltipHover = false;
    tooltip.classList.remove("visible");
  });

  const showTooltip = (feature: Feature, clientX: number, clientY: number) => {
    if (hideTimer) clearTimeout(hideTimer);
    const launchStr = feature.shippedDate
      ? `Shipped M${feature.shippedMilestone} (${feature.shippedDate})`
      : STAGE_LINES[feature.currentStage].label;
    const links: (HTMLAnchorElement | null)[] = [
      safeLink("ChromeStatus ↗", feature.chromestatusUrl),
      safeLink("blink-dev ↗", feature.blinkDevUrl),
      safeLink("GitHub ↗", feature.githubUrl),
    ];

    tooltip.replaceChildren(
      el("div", { className: "ct-tt-title" }, [feature.name]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", {}, [`Start: ${feature.firstDate}`]),
        el("span", {}, ["→"]),
        el("strong", {}, [launchStr]),
      ]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", {}, [`${feature.counts.lgtms} LGTM`]),
        el("span", {}, [`${feature.counts.blinkDevReplies} blink-dev`]),
        el("span", {}, [`${feature.counts.githubTotal} GH`]),
        feature.adoption ? el("span", {}, [`${formatPct(feature.adoption.latestPct)} usage`]) : null,
      ]),
      el(
        "div",
        { className: "ct-tt-links" },
        links.filter((a): a is HTMLAnchorElement => a !== null),
      ),
    );
    tooltip.classList.add("visible");

    const rect = tooltip.getBoundingClientRect();
    let x = clientX + 14;
    let y = clientY + 14;
    if (x + rect.width + 12 > window.innerWidth) x = Math.max(12, clientX - rect.width - 14);
    if (y + rect.height + 72 > window.innerHeight) y = Math.max(58, clientY - rect.height - 14);
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  };

  const hideTooltip = (immediate = false) => {
    if (immediate) {
      tooltipHover = false;
      tooltip.classList.remove("visible");
      return;
    }
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!tooltipHover) tooltip.classList.remove("visible");
    }, 180);
  };

  const openFeatureSheet = (feature: Feature | null, nightMode: boolean) => {
    if (!feature) {
      drawer.classList.add("hidden");
      drawer.setAttribute("inert", "");
      followBanner.classList.remove("visible");
      return;
    }
    followName.textContent = feature.name;
    followBanner.classList.add("visible");

    const closeBtn = el("button", { type: "button", className: CLS_BTN, style: "height:24px;padding:0 7px;" }, ["✕"]);
    closeBtn.addEventListener("click", closeDrawer);

    const statusLine = feature.shippedMilestone
      ? `Chrome ${feature.shippedMilestone} · Shipped ${feature.shippedDate}`
      : `Active · ${STAGE_LINES[feature.currentStage].label}`;

    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", { style: "min-width:0;" }, [
        el("div", { className: "ct-drawer-kicker" }, [`${feature.category} · ${statusLine}`]),
        el("h2", { className: "ct-drawer-title" }, [feature.name]),
      ]),
      closeBtn,
    ]);

    const statGrid = el("div", { className: "ct-stat-grid" }, [
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.lgtms)]),
        el("div", { className: "ct-stat-lbl" }, ["LGTMs"]),
      ]),
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.blinkDevReplies)]),
        el("div", { className: "ct-stat-lbl" }, ["blink-dev"]),
      ]),
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.githubTotal)]),
        el("div", { className: "ct-stat-lbl" }, ["GitHub"]),
      ]),
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.gateReviews)]),
        el("div", { className: "ct-stat-lbl" }, ["Gates"]),
      ]),
    ]);

    const stopsList = el(
      "div",
      { className: "ct-route-stops" },
      feature.stages.map((s) => {
        const line = STAGE_LINES[s.stage];
        const col = nightMode ? line.colorNight : line.colorDay;
        const mTag = s.milestone ? ` (M${s.milestone})` : "";
        return el("div", { className: "ct-route-stop", style: `--stop-color:${col};` }, [
          el("strong", {}, [`${line.label}${mTag}`]),
          el("span", { style: STYLE_MONO_MUTED }, [s.date]),
        ]);
      }),
    );

    const primaryLinks = el(
      "div",
      { className: "ct-link-row" },
      [
        safeLink("ChromeStatus ↗", feature.chromestatusUrl, CLS_LINK_TAG),
        safeLink("blink-dev ↗", feature.blinkDevUrl, CLS_LINK_TAG),
        safeLink("GitHub ↗", feature.githubUrl, CLS_LINK_TAG),
      ].filter((a): a is HTMLAnchorElement => a !== null),
    );

    const liveBox = el("div", { style: "display:flex;flex-direction:column;gap:10px;" }, [
      el("div", { style: STYLE_MONO_MUTED }, ["Fetching live ChromeStatus & WebStatus details…"]),
    ]);

    const body = el("div", { className: "ct-drawer-body" }, [
      statGrid,
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Route Stops (Start → Launch)"]), stopsList]),
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Chrome Adoption"]),
        buildAdoptionSvg(feature.adoption, nightMode),
      ]),
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Direct Links"]), primaryLinks]),
      liveBox,
    ]);

    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");

    const requestedId = feature.id;
    drawer.dataset.activeFid = String(requestedId);
    loadLiveFeatureDetail(feature)
      .then((detail) => {
        if (drawer.dataset.activeFid !== String(requestedId)) return;
        renderLiveDetailSection(liveBox, feature, detail);
      })
      .catch(() => {
        if (drawer.dataset.activeFid !== String(requestedId)) return;
        liveBox.replaceChildren(el("div", { style: STYLE_MONO_MUTED }, ["Live detail fetch timed out."]));
      });
  };

  const openStationBoard = (station: MilestoneStation) => {
    delete drawer.dataset.activeFid;
    const closeBtn = el("button", { type: "button", className: CLS_BTN, style: "height:24px;padding:0 7px;" }, ["✕"]);
    closeBtn.addEventListener("click", closeDrawer);

    const cadenceTag = station.milestone.cadenceDays <= 16 ? " · 2-Week Express" : " · 4-Week Cadence";
    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", {}, [
        el("div", { className: "ct-drawer-kicker" }, [
          `STATION BOARD · ${formatNiceDate(station.milestone.stableMs)}${cadenceTag}`,
        ]),
        el("h2", { className: "ct-drawer-title" }, [
          `Chrome M${station.milestone.mstone} (${station.shippedFeatures.length} shipped)`,
        ]),
      ]),
      closeBtn,
    ]);

    const rows = station.shippedFeatures.map((f) => {
      const days = f.shippedMs ? Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS)) : 0;
      const otBadge = f.otMilestones ? `OT M${f.otMilestones[0]}` : null;
      const row = el("button", { type: "button", className: "ct-station-row" }, [
        el("span", { className: "ct-station-row-name" }, [f.name]),
        el("span", { className: "ct-station-row-meta" }, [
          el("span", {}, [`Start ${f.firstDate}`]),
          el("span", {}, [`${days}d`]),
          otBadge ? el("strong", { style: "color:var(--accent-orange);" }, [otBadge]) : null,
          el("span", {}, [`${f.counts.lgtms} LGTM`]),
          f.adoption ? el("strong", { style: "color:var(--accent-green);" }, [formatPct(f.adoption.latestPct)]) : null,
        ]),
      ]);
      row.addEventListener("pointerenter", () => cb.onHoverFeaturePreview(f));
      row.addEventListener("pointerleave", () => cb.onHoverFeaturePreview(null));
      row.addEventListener("click", () => cb.onSelectFeature(f));
      return row;
    });

    const body = el("div", { className: "ct-drawer-body" }, [
      el("div", { style: STYLE_MONO_MUTED }, [
        "Hover a feature to trace its full Start → Launch 3D route across the board. Click to inspect live details.",
      ]),
      rows.length
        ? el("div", { className: "ct-station-list" }, rows)
        : el("div", { style: STYLE_MONO_MUTED }, ["No features in this category filter shipped in this milestone."]),
    ]);

    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
  };

  return {
    playBtn,
    speedBtn,
    restartBtn,
    scrubber,
    playheadReadout,
    setScoreboard(shipped, approved, total, mstoneLabel) {
      const s = String(shipped).padStart(4, "0");
      const a = String(approved).padStart(4, "0");
      const t = String(total).padStart(4, "0");
      scoreboard.textContent = `SHP ${s}  APR ${a}  TOT ${t}  ${mstoneLabel}`;
    },
    setStageCounts(counts) {
      for (const [k, node] of stageCountEls) {
        node.textContent = String(counts[k]);
      }
    },
    setFeaturesForSearch(feats) {
      searchable = feats;
    },
    showTooltip,
    hideTooltip,
    openFeatureSheet,
    openStationBoard,
    closeDrawer,
  };
}
