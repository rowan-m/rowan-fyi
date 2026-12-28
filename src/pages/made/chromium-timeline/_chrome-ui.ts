/**
 * Shared DOM-safe UI shell and PlaybackEngine for Chromium Timeline prototypes.
 * Uses explicit DOM construction (no innerHTML) to satisfy strict sanitization lint rules.
 */

import {
  DATE_PRESETS,
  DAY_MS,
  EVENT_META,
  STAGE_META,
  STAGE_ORDER,
  formatIsoDate,
  formatNiceDate,
  formatPct,
  getMilestoneAtTime,
  isSafeHttpUrl,
} from "./_data";
import type { AdoptionData, Feature, Milestone, ProtoId, TimelineDataset, TimelineEvent, UrlState } from "./_types";

const BASE_PATH = "/made/chromium-timeline/";

const PROTOS: readonly { id: ProtoId; label: string; href: string }[] = [
  { id: "b", label: "B · Sankey + Swimlanes", href: `${BASE_PATH}proto-b/` },
  { id: "c", label: "C · 3D Milestone Tunnel", href: `${BASE_PATH}proto-c/` },
  { id: "d", label: "D · Pipeline Archipelago", href: `${BASE_PATH}proto-d/` },
];

const SPEEDS = [0.5, 1, 2, 4] as const;
const SVG_NS = "http://www.w3.org/2000/svg";
const CLS_LEGEND_ITEM = "ct-legend-item";
const CLS_SECTION_TITLE = "ct-insp-section-title";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | null | undefined>,
  children?: (Node | string | null | undefined)[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "className") {
        node.className = String(val);
      } else if (key === "style") {
        node.setAttribute("style", String(val));
      } else if (val === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(val));
      }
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

function externalLink(label: string, url: string, className?: string): HTMLAnchorElement | null {
  if (!isSafeHttpUrl(url)) return null;
  return el(
    "a",
    {
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
      className,
    },
    [label],
  );
}

export function readUrlState(defaultStart = "2026-01-01", defaultEnd = "2026-12-28"): UrlState {
  const params = new URLSearchParams(window.location.search);
  const start = params.get("start") || defaultStart;
  const end = params.get("end") || defaultEnd;
  const rawFid = params.get("feature");
  const parsedFid = rawFid ? Number(rawFid) : Number.NaN;
  const featureId = Number.isFinite(parsedFid) ? parsedFid : null;
  const category = params.get("cat") || "all";
  return { start, end, featureId, category };
}

export function writeUrlState({ start, end, featureId, category }: UrlState): void {
  const params = new URLSearchParams();
  if (start) params.set("start", start);
  if (end) params.set("end", end);
  if (featureId) params.set("feature", String(featureId));
  if (category && category !== "all") params.set("cat", category);
  const qs = params.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, "", next);
  document.querySelectorAll<HTMLAnchorElement>(".ct-switcher a[data-base-href]").forEach((a) => {
    const base = a.dataset.baseHref ?? "";
    a.setAttribute("href", qs ? `${base}?${qs}` : base);
  });
}

export interface SharedShellOptions {
  protoId: ProtoId;
  data: TimelineDataset;
  initialState: UrlState;
  onRangeChange: (start: string, end: string) => void;
  onFilterChange: (patch: { category?: string }) => void;
  onSelectFeature: (feature: Feature, follow: boolean) => void;
  onClearFollow: () => void;
  extraControls?: HTMLElement[];
}

export interface SharedShellHandle {
  topbar: HTMLElement;
  bottombar: HTMLElement;
  inspector: HTMLElement;
  tooltip: HTMLElement;
  showTooltip: (feature: Feature, clientX: number, clientY: number, extraEvent?: TimelineEvent | null) => void;
  hideTooltip: (immediate?: boolean) => void;
  openInspector: (feature: Feature | null, isFollowing?: boolean) => void;
  setFeaturesForSearch: (feats: readonly Feature[]) => void;
  setRangeInputs: (start: string, end: string) => void;
  setInlineStats: (text: string) => void;
}

function buildAdoptionBox(adoption: AdoptionData | null): HTMLElement {
  if (!adoption || !adoption.pts.length) {
    return el("div", { className: "ct-adoption-box empty" }, [
      "Not yet publicly instrumented via WebDX UseCounter on webstatus.dev.",
    ]);
  }
  const pts = adoption.pts;
  const W = 330;
  const H = 68;
  const padX = 4;
  const padY = 8;
  const minT = pts[0].tMs;
  const maxT = Math.max(minT + DAY_MS, pts[pts.length - 1].tMs);
  const maxP = Math.max(0.0001, ...pts.map((p) => p.pct));

  const coords = pts.map((p) => {
    const x = padX + ((p.tMs - minT) / (maxT - minT)) * (W - padX * 2);
    const y = H - padY - (p.pct / maxP) * (H - padY * 2);
    return [x, y] as const;
  });

  const linePath = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1][0].toFixed(1)},${H - padY} L${coords[0][0].toFixed(1)},${H - padY} Z`;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", String(H));
  svg.style.display = "block";

  const areaEl = document.createElementNS(SVG_NS, "path");
  areaEl.setAttribute("d", areaPath);
  areaEl.setAttribute("fill", "rgba(16,185,129,0.18)");

  const strokeEl = document.createElementNS(SVG_NS, "path");
  strokeEl.setAttribute("d", linePath);
  strokeEl.setAttribute("fill", "none");
  strokeEl.setAttribute("stroke", "#10b981");
  strokeEl.setAttribute("stroke-width", "2");
  strokeEl.setAttribute("stroke-linejoin", "round");

  svg.append(areaEl, strokeEl);

  const headerRow = el(
    "div",
    { style: "display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px;" },
    [
      el("span", { style: "font-size:11px;color:#a7f3d0;font-weight:700;" }, ["Chrome Page-Load Adoption"]),
      el("span", { style: "font-family:var(--font-mono);font-size:12px;font-weight:700;color:#34d399;" }, [
        `${formatPct(adoption.latestPct)} `,
        el("span", { style: "color:var(--fg-muted);font-weight:400;" }, [`(peak ${formatPct(adoption.peakPct)})`]),
      ]),
    ],
  );

  const footerRow = el(
    "div",
    {
      style:
        "display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:10px;color:var(--fg-muted);margin-top:2px;",
    },
    [
      el("span", {}, [formatIsoDate(pts[0].tMs)]),
      el("span", {}, [`${adoption.webFeature} (${adoption.source})`]),
      el("span", {}, [formatIsoDate(pts[pts.length - 1].tMs)]),
    ],
  );

  return el("div", { className: "ct-adoption-box" }, [headerRow, svg, footerRow]);
}

function collectFeatureLinks(feature: Feature): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [{ label: "ChromeStatus", url: feature.links.chromestatus }];

  for (const t of feature.links.blinkDevThreads || []) {
    const shortStage = STAGE_META[t.stage as keyof typeof STAGE_META]?.short ?? t.stage;
    const suffix = t.replies ? ` · ${t.replies}` : "";
    links.push({ label: `blink-dev (${shortStage}${suffix})`, url: t.url });
  }
  if (feature.links.spec) links.push({ label: "Spec", url: feature.links.spec });
  (feature.links.explainers || []).forEach((u, i) => {
    links.push({ label: i === 0 ? "Explainer" : `Explainer ${i + 1}`, url: u });
  });
  for (const r of feature.links.githubRepos || []) {
    links.push({ label: `GH: ${r}`, url: `https://github.com/${r}` });
  }
  for (const u of (feature.links.githubIssues || []).slice(0, 3)) {
    const num = u.split("/").pop() ?? "";
    links.push({ label: `GH Issue #${num}`, url: u });
  }
  if (feature.links.tagReview) links.push({ label: "W3C TAG", url: feature.links.tagReview });
  if (feature.links.bug) links.push({ label: "Chromium Bug", url: feature.links.bug });
  if (feature.links.webstatus) links.push({ label: "WebStatus.dev", url: feature.links.webstatus });
  return links;
}

function buildTopbar(protoId: ProtoId, data: TimelineDataset, initialState: UrlState, extraControls: HTMLElement[]) {
  const brand = el("a", { className: "ct-brand", href: BASE_PATH }, [
    el("span", {}, ["chromium", el("span", { className: "ct-brand-slash" }, ["/"]), "timeline"]),
    el("span", { className: "ct-brand-sub" }, ["rowan.fyi/made"]),
  ]);

  const switcher = el(
    "nav",
    { className: "ct-switcher", "aria-label": "Visualisation prototype switcher" },
    PROTOS.map((p) =>
      el(
        "a",
        {
          href: p.href,
          "data-base-href": p.href,
          "aria-current": p.id === protoId ? "page" : undefined,
        },
        [p.label],
      ),
    ),
  );

  const presetEl = el(
    "select",
    { className: "ct-select", id: "ct-preset", "aria-label": "Date range preset", title: "Date range preset" },
    [
      ...DATE_PRESETS.map((p) => el("option", { value: p.id }, [p.label])),
      el("option", { value: "custom" }, ["Custom range"]),
    ],
  );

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
  const dateRange = el("div", { className: "ct-date-range", "aria-label": "Start and end dates" }, [
    startEl,
    el("span", { className: "ct-date-sep" }, ["→"]),
    endEl,
  ]);

  const catEl = el(
    "select",
    { className: "ct-select", id: "ct-category", "aria-label": "Filter by category", title: "Filter by category" },
    [
      el("option", { value: "all" }, ["All categories"]),
      ...data.categories.map((c) => el("option", { value: c }, [c])),
    ],
  );

  const searchEl = el("input", {
    type: "search",
    id: "ct-search",
    className: "ct-search-input",
    placeholder: "Find & follow feature…",
    autocomplete: "off",
    "aria-label": "Search features",
  });
  const searchClearEl = el(
    "button",
    { type: "button", id: "ct-search-clear", className: "ct-search-clear", "aria-label": "Clear search" },
    ["✕"],
  );
  const searchResultsEl = el("div", { id: "ct-search-results", className: "ct-search-results", role: "listbox" });
  const searchWrap = el("div", { className: "ct-search-wrap" }, [searchEl, searchClearEl, searchResultsEl]);

  const controlsGroup = el("div", { className: "ct-controls-group" }, [
    ...extraControls,
    presetEl,
    dateRange,
    catEl,
    searchWrap,
  ]);

  const topbar = el("header", { className: "ct-topbar" }, [brand, switcher, controlsGroup]);
  return { topbar, presetEl, startEl, endEl, catEl, searchEl, searchClearEl, searchResultsEl };
}

function buildBottombar() {
  const playBtn = el(
    "button",
    { type: "button", className: "ct-btn ct-btn-primary", id: "ct-play-btn", "aria-label": "Pause or play timeline" },
    ["⏸ Pause"],
  );
  const speedBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn",
      id: "ct-speed-btn",
      "aria-label": "Playback speed",
      style: "min-width:46px;font-family:var(--font-mono);",
    },
    ["1×"],
  );
  const restartBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn",
      id: "ct-restart-btn",
      title: "Restart from start date",
      "aria-label": "Restart",
    },
    ["↺"],
  );
  const scrubber = el("input", {
    type: "range",
    id: "ct-scrubber",
    className: "ct-scrubber",
    min: "0",
    max: "1000",
    value: "0",
    "aria-label": "Timeline playback position",
  });
  const dateEl = el("span", { className: "ct-playhead-date", id: "ct-playhead-date" }, ["—"]);
  const playbackRow = el("div", { className: "ct-playback-row" }, [
    playBtn,
    speedBtn,
    restartBtn,
    el("div", { className: "ct-scrubber-wrap" }, [scrubber, dateEl]),
  ]);

  const legendItems: HTMLElement[] = [
    ...STAGE_ORDER.map((k) =>
      el("span", { className: CLS_LEGEND_ITEM }, [
        el("span", { className: "ct-swatch square", style: `background:${STAGE_META[k].color}` }),
        STAGE_META[k].short,
      ]),
    ),
    el("span", { style: "color:var(--border-strong);" }, ["|"]),
    el("span", { className: CLS_LEGEND_ITEM }, [
      el("span", { className: "ct-swatch", style: `background:${EVENT_META.lgtm.color}` }),
      "LGTM",
    ]),
    el("span", { className: CLS_LEGEND_ITEM }, [
      el("span", { className: "ct-swatch", style: `background:${EVENT_META.blink_dev.color}` }),
      "blink-dev",
    ]),
    el("span", { className: CLS_LEGEND_ITEM }, [
      el("span", { className: "ct-swatch", style: `background:${EVENT_META.github_issue.color}` }),
      "GitHub",
    ]),
    el("span", { className: CLS_LEGEND_ITEM }, [
      el("span", { className: "ct-swatch", style: `background:${EVENT_META.gate_review.color}` }),
      "Gates",
    ]),
  ];

  const statsInlineEl = el("div", { className: "ct-stats-inline", id: "ct-stats-inline" });
  const legendRow = el("div", { className: "ct-legend-row" }, [
    el("div", { className: "ct-legend-group" }, legendItems),
    statsInlineEl,
  ]);

  const bottombar = el("footer", { className: "ct-bottombar" }, [playbackRow, legendRow]);
  return { bottombar, statsInlineEl };
}

function populateInspectorDom(inspector: HTMLElement, feature: Feature, onClose: () => void): void {
  const st = STAGE_META[feature.currentStage] ?? STAGE_META.incubating;
  const badges: HTMLElement[] = [
    el("span", { className: "ct-pill", style: `background:${st.color}26;color:${st.color};` }, [st.label]),
  ];
  if (feature.shippedMilestone) {
    badges.push(el("span", { className: "ct-pill" }, [`Chrome ${feature.shippedMilestone}`]));
  }
  if (feature.otMilestones) {
    badges.push(
      el("span", { className: "ct-pill", style: "background:rgba(245,158,11,0.18);color:#fbbf24;" }, [
        `OT M${feature.otMilestones[0]}–${feature.otMilestones[1] ?? "?"}`,
      ]),
    );
  }
  badges.push(el("span", { className: "ct-pill" }, [feature.category]));

  const closeBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn",
      id: "ct-insp-close",
      "aria-label": "Close details",
      style: "padding:4px 8px;",
    },
    ["✕"],
  );
  closeBtn.addEventListener("click", onClose);

  const head = el("div", { className: "ct-insp-head" }, [
    el("div", { style: "min-width:0;" }, [
      el("div", { className: "ct-insp-badges" }, badges),
      el("h2", { className: "ct-insp-title" }, [feature.name]),
    ]),
    closeBtn,
  ]);

  const kpis = [
    { val: String(feature.counts.lgtms), lbl: "LGTMs", color: "var(--ev-lgtm)" },
    { val: String(feature.counts.blinkDevReplies), lbl: "blink-dev", color: "var(--ev-blink)" },
    {
      val: String(feature.counts.githubIssues + feature.counts.githubComments),
      lbl: "GitHub",
      color: "var(--ev-gh-issue)",
    },
    { val: String(feature.counts.gateReviews), lbl: "Reviews", color: "var(--ev-gate)" },
  ];
  const kpiStrip = el(
    "div",
    { className: "ct-kpi-strip" },
    kpis.map((k) =>
      el("div", { className: "ct-kpi" }, [
        el("div", { className: "ct-kpi-val", style: `color:${k.color};` }, [k.val]),
        el("div", { className: "ct-kpi-lbl" }, [k.lbl]),
      ]),
    ),
  );

  const stageSteps = el(
    "div",
    { className: "ct-stage-stepper" },
    feature.stages.map((s) => {
      const sm = STAGE_META[s.stage] ?? STAGE_META.incubating;
      let mTag = "";
      if (s.milestone) {
        const endPart = s.endMilestone ? `–M${s.endMilestone}` : "";
        mTag = ` · M${s.milestone}${endPart}`;
      }
      return el("div", { className: "ct-stage-step", style: `border-left-color:${sm.color};` }, [
        el("span", {}, [el("strong", {}, [sm.label]), el("span", { style: "color:var(--fg-muted);" }, [mTag])]),
        el("span", { className: "ct-stage-step-date" }, [s.date]),
      ]);
    }),
  );

  const bodyChildren: (HTMLElement | null)[] = [
    feature.summary ? el("p", { className: "ct-insp-summary" }, [feature.summary]) : null,
    kpiStrip,
    el("div", {}, [el("h3", { className: CLS_SECTION_TITLE }, ["Lifecycle Stages"]), stageSteps]),
    el("div", {}, [
      el("h3", { className: CLS_SECTION_TITLE }, ["Public Adoption"]),
      buildAdoptionBox(feature.adoption),
    ]),
  ];

  const signals: { label: string; url: string | null }[] = [];
  if (feature.signals.firefox) {
    signals.push({ label: `Firefox: ${feature.signals.firefox.text}`, url: feature.signals.firefox.url });
  }
  if (feature.signals.safari) {
    signals.push({ label: `Safari: ${feature.signals.safari.text}`, url: feature.signals.safari.url });
  }
  if (feature.signals.baseline) {
    signals.push({ label: `Baseline: ${feature.signals.baseline.status}`, url: feature.links.webstatus });
  }
  if (signals.length) {
    bodyChildren.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_TITLE }, ["Ecosystem Signals"]),
        el(
          "div",
          { className: "ct-signals-row" },
          signals.map((sg) =>
            sg.url && isSafeHttpUrl(sg.url)
              ? externalLink(`${sg.label} ↗`, sg.url, "ct-signal-chip")
              : el("span", { className: "ct-signal-chip" }, [sg.label]),
          ),
        ),
      ]),
    );
  }

  const linkNodes = collectFeatureLinks(feature)
    .map((l) => externalLink(`${l.label} ↗`, l.url, "ct-link-chip"))
    .filter((n): n is HTMLAnchorElement => n !== null);
  bodyChildren.push(
    el("div", {}, [
      el("h3", { className: CLS_SECTION_TITLE }, ["Public Links"]),
      el("div", { className: "ct-links-grid" }, linkNodes),
    ]),
  );

  if (feature.events.length) {
    const rows = feature.events
      .slice()
      .reverse()
      .slice(0, 30)
      .map((ev) => {
        const em = EVENT_META[ev.type] ?? EVENT_META.gate_review;
        const href = isSafeHttpUrl(ev.url) ? ev.url : feature.links.chromestatus;
        return el("a", { className: "ct-event-row", href, target: "_blank", rel: "noopener noreferrer" }, [
          el("span", { className: "ct-swatch", style: `background:${em.color};align-self:center;` }),
          el("span", { className: "ct-event-date" }, [ev.t.slice(0, 10)]),
          el("span", { className: "ct-event-txt", title: ev.label }, [ev.label]),
        ]);
      });
    bodyChildren.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_TITLE }, [`Activity Feed (${feature.events.length} events)`]),
        el("div", { className: "ct-events-list" }, rows),
      ]),
    );
  }

  inspector.replaceChildren(head, el("div", { className: "ct-insp-body" }, bodyChildren));
}

export function createSharedShell({
  protoId,
  data,
  initialState,
  onRangeChange,
  onFilterChange,
  onSelectFeature,
  onClearFollow,
  extraControls = [],
}: SharedShellOptions): SharedShellHandle {
  const { topbar, presetEl, startEl, endEl, catEl, searchEl, searchClearEl, searchResultsEl } = buildTopbar(
    protoId,
    data,
    initialState,
    extraControls,
  );
  const { bottombar, statsInlineEl } = buildBottombar();

  const followNameEl = el("span", {
    id: "ct-follow-name",
    style: "max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;",
  });
  const unfollowBtn = el(
    "button",
    { type: "button", className: "ct-btn", id: "ct-unfollow-btn", style: "padding:2px 7px;font-size:11px;" },
    ["Unfollow"],
  );
  const followBanner = el("div", { className: "ct-follow-banner", id: "ct-follow-banner" }, [
    el("span", { style: "color:var(--accent);font-weight:700;" }, ["Following"]),
    followNameEl,
    unfollowBtn,
  ]);

  const inspector = el("aside", {
    className: "ct-inspector hidden",
    id: "ct-inspector",
    "aria-label": "Feature details",
  });
  const tooltip = el("div", { className: "ct-tooltip", id: "ct-tooltip" });

  document.body.append(topbar, followBanner, inspector, tooltip, bottombar);

  catEl.value = initialState.category || "all";
  const matchedPreset = DATE_PRESETS.find((p) => p.start === initialState.start && p.end === initialState.end);
  presetEl.value = matchedPreset ? matchedPreset.id : "custom";

  let currentFeatures: readonly Feature[] = data.features;

  const emitRange = () => {
    const s = startEl.value;
    const e = endEl.value;
    if (!s || !e || s >= e) return;
    const m = DATE_PRESETS.find((p) => p.start === s && p.end === e);
    presetEl.value = m ? m.id : "custom";
    onRangeChange(s, e);
  };

  presetEl.addEventListener("change", () => {
    const p = DATE_PRESETS.find((x) => x.id === presetEl.value);
    if (!p) return;
    startEl.value = p.start;
    endEl.value = p.end;
    onRangeChange(p.start, p.end);
  });
  startEl.addEventListener("change", emitRange);
  endEl.addEventListener("change", emitRange);
  catEl.addEventListener("change", () => onFilterChange({ category: catEl.value }));

  const renderSearchMatches = (query: string) => {
    const q = query.trim().toLowerCase();
    searchClearEl.classList.toggle("visible", q.length > 0);
    if (!q) {
      searchResultsEl.classList.remove("open");
      return;
    }
    const matches: Feature[] = [];
    for (const f of currentFeatures) {
      const hay =
        `${f.name} ${f.category} ${(f.blinkComponents || []).join(" ")} M${f.shippedMilestone ?? ""}`.toLowerCase();
      if (hay.includes(q)) {
        matches.push(f);
        if (matches.length >= 20) break;
      }
    }
    if (!matches.length) {
      searchResultsEl.replaceChildren(
        el("div", { style: "padding:10px;color:var(--fg-muted);font-size:12px;" }, [
          "No matching features in current range",
        ]),
      );
    } else {
      searchResultsEl.replaceChildren(
        ...matches.map((f) => {
          const st = STAGE_META[f.currentStage] ?? STAGE_META.incubating;
          const mLabel = f.shippedMilestone ? `M${f.shippedMilestone}` : st.short;
          const item = el("button", { type: "button", className: "ct-search-item", "data-fid": String(f.id) }, [
            el("span", { className: "ct-search-item-title" }, [f.name]),
            el("span", { className: "ct-search-item-meta" }, [
              el("span", { className: "ct-swatch square", style: `background:${st.color}` }),
              el("span", {}, [mLabel]),
              el("span", {}, ["·"]),
              el("span", {}, [f.category]),
              el("span", {}, ["·"]),
              el("span", {}, [`${f.counts.lgtms} LGTM · ${f.counts.totalActivity} events`]),
            ]),
          ]);
          item.addEventListener("click", () => {
            searchResultsEl.classList.remove("open");
            searchEl.value = "";
            searchClearEl.classList.remove("visible");
            onSelectFeature(f, true);
          });
          return item;
        }),
      );
    }
    searchResultsEl.classList.add("open");
  };

  searchEl.addEventListener("input", () => renderSearchMatches(searchEl.value));
  searchEl.addEventListener("focus", () => {
    if (searchEl.value.trim()) renderSearchMatches(searchEl.value);
  });
  searchClearEl.addEventListener("click", () => {
    searchEl.value = "";
    searchClearEl.classList.remove("visible");
    searchResultsEl.classList.remove("open");
    searchEl.focus();
  });
  document.addEventListener("click", (ev) => {
    if (ev.target instanceof Node && !topbar.contains(ev.target)) {
      searchResultsEl.classList.remove("open");
    }
  });

  const clearFollowUi = () => {
    followBanner.classList.remove("visible");
    inspector.classList.add("hidden");
    onClearFollow();
  };
  unfollowBtn.addEventListener("click", clearFollowUi);

  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipPinnedHover = false;
  tooltip.addEventListener("pointerenter", () => {
    tooltipPinnedHover = true;
    if (hideTimer) clearTimeout(hideTimer);
  });
  tooltip.addEventListener("pointerleave", () => {
    tooltipPinnedHover = false;
    tooltip.classList.remove("visible");
  });

  const showTooltip = (feature: Feature, clientX: number, clientY: number, extraEvent: TimelineEvent | null = null) => {
    if (hideTimer) clearTimeout(hideTimer);
    const st = STAGE_META[feature.currentStage] ?? STAGE_META.incubating;
    const mStr = feature.shippedMilestone ? `M${feature.shippedMilestone}` : st.short;
    const adoptStr = feature.adoption ? ` · ${formatPct(feature.adoption.latestPct)} page loads` : "";

    const linkEls: (Node | string)[] = [];
    const pushLink = (label: string, url: string | null | undefined) => {
      const a = url ? externalLink(label, url) : null;
      if (!a) return;
      if (linkEls.length) linkEls.push(" · ");
      linkEls.push(a);
    };
    pushLink("ChromeStatus ↗", feature.links.chromestatus);
    pushLink("blink-dev ↗", feature.links.blinkDevThreads?.[0]?.url);
    if (feature.links.spec) pushLink("Spec ↗", feature.links.spec);
    else pushLink("Explainer ↗", feature.links.explainers?.[0]);
    if (feature.links.githubRepos?.[0]) {
      pushLink("GitHub ↗", `https://github.com/${feature.links.githubRepos[0]}`);
    }

    const ttChildren: (HTMLElement | null)[] = [
      el("div", { className: "ct-tt-title" }, [feature.name]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", { style: `color:${st.color};font-weight:700;` }, [mStr]),
        el("span", {}, [feature.category]),
        el("span", {}, [`${feature.counts.lgtms} LGTM`]),
        el("span", {}, [`${feature.counts.blinkDevReplies} replies`]),
        el("span", {}, [`${feature.counts.githubIssues + feature.counts.githubComments} GH${adoptStr}`]),
      ]),
    ];

    if (extraEvent) {
      const em = EVENT_META[extraEvent.type] ?? EVENT_META.gate_review;
      ttChildren.push(
        el(
          "div",
          {
            style:
              "margin:4px 0 6px;padding:4px 6px;border-radius:4px;background:rgba(255,255,255,0.06);font-size:11px;color:#e2e8f0;",
          },
          [
            el("strong", { style: `color:${em.color};` }, [em.short]),
            ` · ${extraEvent.label} (${extraEvent.t.slice(0, 10)})`,
          ],
        ),
      );
    }

    ttChildren.push(el("div", { className: "ct-tt-links" }, linkEls));
    tooltip.replaceChildren(...ttChildren.filter((n): n is HTMLElement => n !== null));
    tooltip.classList.add("visible");

    const pad = 14;
    const rect = tooltip.getBoundingClientRect();
    let x = clientX + 14;
    let y = clientY + 14;
    if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, clientX - rect.width - 14);
    if (y + rect.height + pad > window.innerHeight - 64) y = Math.max(60, clientY - rect.height - 14);
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  };

  const hideTooltip = (immediate = false) => {
    if (immediate) {
      tooltipPinnedHover = false;
      tooltip.classList.remove("visible");
      return;
    }
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!tooltipPinnedHover) tooltip.classList.remove("visible");
    }, 180);
  };

  const openInspector = (feature: Feature | null, isFollowing = true) => {
    if (!feature) {
      inspector.classList.add("hidden");
      followBanner.classList.remove("visible");
      return;
    }
    if (isFollowing) {
      followNameEl.textContent = feature.name;
      followBanner.classList.add("visible");
    }
    populateInspectorDom(inspector, feature, clearFollowUi);
    inspector.classList.remove("hidden");
  };

  return {
    topbar,
    bottombar,
    inspector,
    tooltip,
    showTooltip,
    hideTooltip,
    openInspector,
    setFeaturesForSearch(feats) {
      currentFeatures = feats;
    },
    setRangeInputs(start, end) {
      startEl.value = start;
      endEl.value = end;
      const m = DATE_PRESETS.find((p) => p.start === start && p.end === end);
      presetEl.value = m ? m.id : "custom";
    },
    setInlineStats(text) {
      statsInlineEl.textContent = text;
    },
  };
}

export interface PlaybackEngineOptions {
  startMs: number;
  endMs: number;
  milestones: readonly Milestone[];
  allEvents: readonly TimelineEvent[];
  onTick: (currentMs: number, dtSec: number) => void;
  onEvents?: (batch: TimelineEvent[]) => void;
  durationSec?: number;
}

export class PlaybackEngine {
  startMs: number;
  endMs: number;
  milestones: readonly Milestone[];
  allEvents: readonly TimelineEvent[];
  onTick: (currentMs: number, dtSec: number) => void;
  onEvents?: (batch: TimelineEvent[]) => void;
  durationSec: number;

  playing = true;
  speedIdx = 1;
  currentMs: number;
  eventCursor = 0;
  lastFrameTs = 0;

  private readonly playBtn: HTMLElement | null;
  private readonly speedBtn: HTMLElement | null;
  private readonly restartBtn: HTMLElement | null;
  private readonly scrubber: HTMLInputElement | null;
  private readonly dateEl: HTMLElement | null;

  constructor({ startMs, endMs, milestones, allEvents, onTick, onEvents, durationSec = 36 }: PlaybackEngineOptions) {
    this.startMs = startMs;
    this.endMs = endMs;
    this.milestones = milestones;
    this.allEvents = allEvents;
    this.onTick = onTick;
    this.onEvents = onEvents;
    this.durationSec = durationSec;
    this.currentMs = startMs;

    this.playBtn = document.getElementById("ct-play-btn");
    this.speedBtn = document.getElementById("ct-speed-btn");
    this.restartBtn = document.getElementById("ct-restart-btn");
    this.scrubber = document.getElementById("ct-scrubber") as HTMLInputElement | null;
    this.dateEl = document.getElementById("ct-playhead-date");

    this.bindControls();
    this.syncHud();
    requestAnimationFrame((ts) => this.loop(ts));
  }

  private bindControls(): void {
    this.playBtn?.addEventListener("click", () => this.toggle());
    this.speedBtn?.addEventListener("click", () => {
      this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      if (this.speedBtn) this.speedBtn.textContent = `${SPEEDS[this.speedIdx]}×`;
    });
    this.restartBtn?.addEventListener("click", () => {
      this.seek(this.startMs);
      if (!this.playing) this.play();
    });
    this.scrubber?.addEventListener("input", () => {
      if (!this.scrubber) return;
      const frac = Number(this.scrubber.value) / 1000;
      this.seek(this.startMs + frac * (this.endMs - this.startMs));
    });
    window.addEventListener("keydown", (ev) => {
      const tag = document.activeElement?.tagName ?? "";
      if (ev.code === "Space" && !["INPUT", "SELECT", "TEXTAREA"].includes(tag)) {
        ev.preventDefault();
        this.toggle();
      }
    });
  }

  updateSlice({
    startMs,
    endMs,
    milestones,
    allEvents,
    resetToStart = true,
  }: {
    startMs: number;
    endMs: number;
    milestones: readonly Milestone[];
    allEvents: readonly TimelineEvent[];
    resetToStart?: boolean;
  }): void {
    this.startMs = startMs;
    this.endMs = endMs;
    this.milestones = milestones;
    this.allEvents = allEvents;
    if (resetToStart || this.currentMs < startMs || this.currentMs > endMs) {
      this.currentMs = startMs;
      this.eventCursor = 0;
    } else {
      this.realignCursor();
    }
    this.syncHud();
    this.onTick(this.currentMs, 0);
  }

  private realignCursor(): void {
    let lo = 0;
    let hi = this.allEvents.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.allEvents[mid].tMs <= this.currentMs) lo = mid + 1;
      else hi = mid;
    }
    this.eventCursor = lo;
  }

  seek(tMs: number): void {
    this.currentMs = Math.max(this.startMs, Math.min(this.endMs, tMs));
    this.realignCursor();
    this.syncHud();
    this.onTick(this.currentMs, 0);
  }

  play(): void {
    if (this.currentMs >= this.endMs) {
      this.currentMs = this.startMs;
      this.eventCursor = 0;
    }
    this.playing = true;
    this.lastFrameTs = performance.now();
    this.syncHud();
  }

  pause(): void {
    this.playing = false;
    this.syncHud();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  private syncHud(): void {
    if (this.playBtn) this.playBtn.textContent = this.playing ? "⏸ Pause" : "▶ Play";
    const span = Math.max(1, this.endMs - this.startMs);
    const frac = Math.max(0, Math.min(1, (this.currentMs - this.startMs) / span));
    if (this.scrubber) this.scrubber.value = String(Math.round(frac * 1000));
    if (this.dateEl) {
      const m = getMilestoneAtTime(this.milestones, this.currentMs);
      const mStr = m ? `M${m.mstone} · ` : "";
      this.dateEl.textContent = `${mStr}${formatNiceDate(this.currentMs)}`;
    }
  }

  private drainEvents(): void {
    const batch: TimelineEvent[] = [];
    while (this.eventCursor < this.allEvents.length && this.allEvents[this.eventCursor].tMs <= this.currentMs) {
      batch.push(this.allEvents[this.eventCursor++]);
    }
    if (batch.length && this.onEvents) this.onEvents(batch);
  }

  private loop(ts: number): void {
    const dtSec = this.lastFrameTs ? Math.min(0.1, (ts - this.lastFrameTs) / 1000) : 0;
    this.lastFrameTs = ts;

    if (this.playing && dtSec > 0) {
      const speed = SPEEDS[this.speedIdx];
      const msPerSec = (this.endMs - this.startMs) / this.durationSec;
      const nextMs = this.currentMs + dtSec * msPerSec * speed;

      if (nextMs >= this.endMs) {
        this.currentMs = this.endMs;
        this.drainEvents();
        this.playing = false;
        this.syncHud();
        this.onTick(this.currentMs, dtSec);
      } else {
        this.currentMs = nextMs;
        this.drainEvents();
        this.syncHud();
        this.onTick(this.currentMs, dtSec);
      }
    } else {
      this.onTick(this.currentMs, dtSec);
    }

    requestAnimationFrame((t) => this.loop(t));
  }
}
