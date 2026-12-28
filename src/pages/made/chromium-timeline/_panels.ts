/**
 * DOM-safe 16-bit SNES Parchment / Royal Midnight Floating UI (zero innerHTML):
 *  - Full-bleed floating cartridges with zero load flash
 *  - Top-left: Official Dino badge + [Jump] + [Explore] popover (Search, 6 Story Lenses, Presets) + 2D/Night/Zoom
 *  - Top-center: Clickable Live 2026 Race Broadcast chyron (doubles as Dino Runner HUD during gameplay)
 *  - Top-right: SNES Racing Dashboard Cluster with live sweeping SVG dials (Shipped Odometer + Pace/RPM Boost Gauge)
 *  - Bottom-center: Floating transport dock with 3-Gear Racing Shifter (1ST / 2ND / 3RD), 64-bin Activity Seismograph,
 *    and car-power-level segmented stage bar gauges
 *  - Right 328px SNES Quest Card: Feature Verdict, [Replay Journey], [Copy Link], collapsible ChromeStatus Gate Log
 *  - Viral Feature-Named Dino Game Over Card
 */

import { DAY_MS, STAGE_LINES, formatNiceDate, isSafeHttpUrl, loadLiveFeatureDetail } from "./_data";
import type { DinoGameSnapshot } from "./_dino-game";
import { OFFICIAL_DINO_SPRITE_URL } from "./_snes-assets";
import { STORY_LENSES, computeFeatureVerdict, type BroadcastBeat } from "./_stories";
import { TRUNK_DISPLAY_ORDER, type ActivityBin, type MilestoneStation } from "./_transit-layout";
import type { Feature, LiveFeatureDetail, LoadProgress, StageKey, TimelineDataset, UrlState } from "./_types";

const CLS_SECTION_LABEL = "ct-section-label";
const CLS_LINK_TAG = "ct-link-tag";
const CLS_BTN = "ct-btn";
const CLS_BTN_XS = "ct-btn ct-btn-xs";
const STYLE_MONO_MUTED = "font-family:var(--font-mono);font-size:11px;color:var(--ink-muted);";
const SVG_NS = "http://www.w3.org/2000/svg";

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

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function safeLink(label: string, url: string | null | undefined, className?: string): HTMLAnchorElement | null {
  if (!isSafeHttpUrl(url)) return null;
  return el("a", { href: url, target: "_blank", rel: "noopener noreferrer", className }, [label]);
}

function createOfficialDinoIcon(heightPx: number): HTMLElement {
  const widthPx = Math.round(heightPx * (120 / 96));
  return el("span", {
    className: "ct-brand-dino",
    "aria-hidden": "true",
    style: `width:${widthPx}px;height:${heightPx}px;background-image:url('${OFFICIAL_DINO_SPRITE_URL}');background-size:${widthPx * 6}px ${heightPx}px;background-position:0 0;`,
  });
}

function copyTextWithFlash(text: string, btn: HTMLButtonElement, doneLabel: string): void {
  const original = btn.textContent ?? "";
  const flash = () => {
    btn.textContent = doneLabel;
    setTimeout(() => {
      btn.textContent = original;
    }, 1600);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(flash).catch(flash);
  } else {
    flash();
  }
}

/* ==================== HORIZONTAL 3-SPEED CAR GEAR SHIFT WIDGET ==================== */

interface GearShiftHandle {
  root: HTMLElement;
  setGear: (gearIdx: number) => void;
}

const GEAR_KNOB_X: readonly number[] = [16, 42, 68];

function createGearShiftWidget(onGearChange: (gearIdx: number) => void): GearShiftHandle {
  const svg = svgEl("svg", {
    class: "ct-shifter-svg",
    viewBox: "0 0 84 28",
    width: 84,
    height: 28,
    "aria-hidden": "true",
  });

  // Recessed horizontal metallic shift gate with 3 notched detents (1 — 2 — 3)
  svg.append(
    svgEl("rect", { x: 1, y: 1, width: 82, height: 26, fill: "#1b2230", stroke: "var(--border)", "stroke-width": 2 }),
    svgEl("path", {
      d: "M 16 12 H 68 M 16 8 V 16 M 42 8 V 16 M 68 8 V 16",
      fill: "none",
      stroke: "#090d16",
      "stroke-width": 4.5,
      "stroke-linecap": "round",
    }),
    svgEl("path", {
      d: "M 16 12 H 68 M 16 8 V 16 M 42 8 V 16 M 68 8 V 16",
      fill: "none",
      stroke: "#4b5a73",
      "stroke-width": 1.3,
      "stroke-linecap": "round",
    }),
  );

  // Crisp gear labels beneath each detent notch
  const gearLabels: readonly [number, string][] = [
    [16, "1"],
    [42, "2"],
    [68, "3"],
  ];
  for (const [gx, label] of gearLabels) {
    const t = svgEl("text", {
      x: gx,
      y: 24.5,
      "text-anchor": "middle",
      fill: "#94a3b8",
      "font-size": 7.5,
      "font-weight": 700,
      "font-family": "ui-monospace, monospace",
    });
    t.textContent = label;
    svg.append(t);
  }

  // Glossy crimson shift knob gliding horizontally along the slot
  const knobGroup = svgEl("g", { class: "ct-shifter-knob", transform: "translate(16 11)" });
  knobGroup.append(
    svgEl("circle", { cx: 0, cy: 1.4, r: 5.8, fill: "rgba(0,0,0,0.45)" }),
    svgEl("circle", { cx: 0, cy: 0, r: 5.5, fill: "#dc2626", stroke: "#0b101d", "stroke-width": 1.4 }),
    svgEl("circle", { cx: -1.6, cy: -1.6, r: 1.6, fill: "#fecaca" }),
  );
  svg.append(knobGroup);

  const labels = ["1st gear (slow)", "2nd gear (medium)", "3rd gear (fast)"] as const;
  const slotClasses = ["ct-gear-slot ct-gear-1", "ct-gear-slot ct-gear-2", "ct-gear-slot ct-gear-3"] as const;
  const btns = labels.map((aria, idx) => {
    const b = el("button", {
      type: "button",
      className: idx === 0 ? `${slotClasses[idx]} active` : slotClasses[idx],
      "aria-label": aria,
      "aria-pressed": idx === 0 ? "true" : "false",
      title: `${aria} (key ${idx + 1})`,
    });
    b.addEventListener("click", () => onGearChange(idx));
    return b;
  });

  const root = el("div", { className: "ct-gearshift", role: "group", "aria-label": "Playback speed gear shift" }, [
    svg,
    ...btns,
  ]);

  return {
    root,
    setGear(gearIdx) {
      const clamped = Math.max(0, Math.min(2, gearIdx));
      knobGroup.setAttribute("transform", `translate(${GEAR_KNOB_X[clamped]} 11)`);
      btns.forEach((b, i) => {
        b.classList.toggle("active", i === clamped);
        b.setAttribute("aria-pressed", i === clamped ? "true" : "false");
      });
    },
  };
}

/* ==================== NATIVE <dialog> ABOUT MODAL (ROWAN'S VOICE + SHARE) ==================== */

const ABOUT_SEEN_KEY = "chromium-timeline-about-seen";

function markAboutSeen(): void {
  try {
    window.localStorage.setItem(ABOUT_SEEN_KEY, "1");
  } catch {
    // Ignore storage unavailability
  }
}

export function hasSeenAboutModal(): boolean {
  try {
    return window.localStorage.getItem(ABOUT_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

async function triggerShareLink(btn: HTMLButtonElement): Promise<void> {
  const shareUrl = window.location.href;
  const shareTitle = "Chromium 2026 — The Year the Web Sped Up";
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: shareTitle, url: shareUrl });
      return;
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  copyTextWithFlash(shareUrl, btn, "✓ Copied!");
}

function createAboutDialog(onFirstDismiss: () => void): {
  dialog: HTMLDialogElement;
  open: (isFirstLaunch: boolean) => void;
  toggle: () => void;
} {
  let firstLaunchPending = false;

  const closeX = el("button", { type: "button", className: CLS_BTN_XS, "aria-label": "Close about dialog" }, ["✕"]);
  const primaryBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary" }, ["▶ Start watching"]);
  const shareBtn = el("button", { type: "button", className: CLS_BTN }, ["↗ Share"]);

  const dialog = el(
    "dialog",
    { className: "ct-cartridge ct-about-dialog", closedby: "any", "aria-labelledby": "ct-about-title" },
    [
      el("div", { className: "ct-about-head" }, [
        el("div", { style: "display:flex;align-items:center;gap:8px;" }, [
          createOfficialDinoIcon(26),
          el("h2", { id: "ct-about-title", className: "ct-about-title" }, ["Chromium 2026"]),
        ]),
        closeX,
      ]),
      el("div", { className: "ct-about-body" }, [
        el("p", {}, ["This page plots public Chrome and Blink feature data from 2026 onto a timeline."]),
        el("p", {}, [
          "Each vehicle is a feature from ",
          safeLink("ChromeStatus", "https://chromestatus.com/"),
          ". Its shape shows the feature type (new feature, update, PSA, or removal), and its stripe and roof light show its current stage: incubating, prototyping, origin trial, intent to ship, approved, or shipped. Features wait beside the start of the track before they begin, change lanes as intents and API Owner LGTMs land, and stack onto their milestone tower and pull over beside the road once they ship.",
        ]),
        el("p", {}, [
          "Select any vehicle, milestone tower, or headline banner to see its timeline and links to ChromeStatus, blink-dev, and GitHub. You can minimise that panel to keep a feature highlighted while the timeline plays.",
        ]),
        el("ul", { className: "ct-about-list" }, [
          el("li", {}, [
            el("strong", {}, ["Speed (1, 2, 3): "]),
            "change playback speed with the gear selector in the bottom bar.",
          ]),
          el("li", {}, [
            el("strong", {}, ["Action Cam (C): "]),
            "follow the active features, or a selected feature, along the track. Drag the map to switch back to manual control.",
          ]),
          el("li", {}, [
            el("strong", {}, ["Jump (↑): "]),
            "play the Chrome Dino mini-game over 2026's milestone towers.",
          ]),
        ]),
        el("div", { className: "ct-about-signals" }, [
          el("span", {}, ["On-track popups: "]),
          el("span", { className: "ct-sig-chip" }, ["✓ LGTM"]),
          el("span", { className: "ct-sig-chip" }, ["💬 blink-dev"]),
          el("span", { className: "ct-sig-chip" }, ["⚙ GitHub"]),
        ]),
        el("p", { className: "ct-about-foot-note" }, [
          "Built from public data on ChromeStatus, Chromium Dash, blink-dev, and GitHub. Source on ",
          safeLink("GitHub", "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/chromium-timeline"),
          ".",
        ]),
      ]),
      el("div", { className: "ct-about-actions" }, [primaryBtn, shareBtn]),
    ],
  );

  const dismiss = () => {
    markAboutSeen();
    if (dialog.open) dialog.close();
  };

  closeX.addEventListener("click", dismiss);
  primaryBtn.addEventListener("click", dismiss);
  shareBtn.addEventListener("click", () => {
    void triggerShareLink(shareBtn);
  });
  dialog.addEventListener("close", () => {
    markAboutSeen();
    if (firstLaunchPending) {
      firstLaunchPending = false;
      onFirstDismiss();
    }
  });

  const open = (isFirstLaunch: boolean) => {
    firstLaunchPending = isFirstLaunch;
    primaryBtn.textContent = isFirstLaunch ? "▶ Start watching" : "Close";
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
  };

  return {
    dialog,
    open,
    toggle() {
      if (dialog.open) dismiss();
      else open(false);
    },
  };
}

/* ==================== SNES RACING DIAL GAUGE (DOM-SAFE INLINE SVG) ==================== */

const DIAL_ARC_LEN = Math.PI * 24; // semicircle radius 24 -> ~75.4

interface DialGaugeHandle {
  root: HTMLElement;
  set: (frac: number, valueText: string, labelText: string, redline?: boolean) => void;
}

function createRacingDial(initialLabel: string, arcColorVar: string, hasRedline = false): DialGaugeHandle {
  const svg = svgEl("svg", {
    class: "ct-dial-svg",
    viewBox: "0 0 68 42",
    width: 68,
    height: 42,
    "aria-hidden": "true",
  });

  // Outer semicircle background track
  svg.append(
    svgEl("path", {
      d: "M 10 36 A 24 24 0 0 1 58 36",
      fill: "none",
      stroke: "var(--rule)",
      "stroke-width": 5,
      "stroke-linecap": "butt",
    }),
  );

  // Optional crimson redline zone on the right 30% of the Pace/RPM dial
  if (hasRedline) {
    svg.append(
      svgEl("path", {
        d: "M 48 16.5 A 24 24 0 0 1 58 36",
        fill: "none",
        stroke: "var(--accent-red)",
        "stroke-width": 5,
        opacity: 0.4,
      }),
    );
  }

  // Dynamic filled power arc
  const fillArc = svgEl("path", {
    class: "ct-dial-fill",
    d: "M 10 36 A 24 24 0 0 1 58 36",
    fill: "none",
    stroke: arcColorVar,
    "stroke-width": 5,
    "stroke-dasharray": DIAL_ARC_LEN.toFixed(1),
    "stroke-dashoffset": DIAL_ARC_LEN.toFixed(1),
  });
  svg.append(fillArc);

  // 5 crisp tick notches around the bezel
  for (let i = 0; i <= 4; i++) {
    const a = Math.PI + (i / 4) * Math.PI;
    const x1 = 34 + Math.cos(a) * 19;
    const y1 = 36 + Math.sin(a) * 19;
    const x2 = 34 + Math.cos(a) * 26.5;
    const y2 = 36 + Math.sin(a) * 26.5;
    svg.append(
      svgEl("line", {
        x1: x1.toFixed(1),
        y1: y1.toFixed(1),
        x2: x2.toFixed(1),
        y2: y2.toFixed(1),
        stroke: "var(--border)",
        "stroke-width": 1.3,
      }),
    );
  }

  // Sweeping tachometer needle
  const needle = svgEl("line", {
    class: "ct-dial-needle",
    x1: 34,
    y1: 36,
    x2: 34,
    y2: 15,
    stroke: "var(--accent-red)",
    "stroke-width": 2.2,
    "stroke-linecap": "round",
    transform: "rotate(-90 34 36)",
  });
  svg.append(needle);
  svg.append(svgEl("circle", { cx: 34, cy: 36, r: 3.2, fill: "var(--border)" }));

  const valEl = el("div", { className: "ct-dial-val" }, ["0"]);
  const lblEl = el("div", { className: "ct-dial-lbl" }, [initialLabel]);
  const root = el("div", { className: "ct-dial" }, [svg, valEl, lblEl]);

  return {
    root,
    set(frac, valueText, labelText, redline = false) {
      const clamped = Math.max(0, Math.min(1, frac));
      const deg = -90 + clamped * 180;
      fillArc.setAttribute("stroke-dashoffset", (DIAL_ARC_LEN * (1 - clamped)).toFixed(1));
      fillArc.setAttribute("stroke", redline ? "var(--accent-red)" : arcColorVar);
      needle.setAttribute("transform", `rotate(${deg.toFixed(1)} 34 36)`);
      valEl.textContent = valueText;
      valEl.classList.toggle("redline", redline);
      lblEl.textContent = labelText;
    },
  };
}

export interface LoaderHandle {
  update: (progress: LoadProgress) => void;
  showError: (message: string) => void;
  hide: () => void;
}

export function mountQuantifiedLoader(): LoaderHandle {
  const dinoIcon = createOfficialDinoIcon(46);
  const pctEl = el("span", { className: "ct-loader-pct" }, ["0%"]);
  const fillEl = el("div", { className: "ct-progress-fill" });
  const labelEl = el("span", {}, ["Connecting…"]);
  const detailEl = el("span", {}, ["0 KB"]);

  const card = el("div", { className: "ct-loader-card", role: "status", "aria-live": "polite" }, [
    el("div", { className: "ct-loader-top" }, [
      el("div", { style: "display:flex;align-items:flex-end;gap:10px;" }, [
        dinoIcon,
        el("h2", { className: "ct-loader-title" }, ["Chromium 2026"]),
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

function paintSeismograph(
  canvas: HTMLCanvasElement,
  bins: readonly ActivityBin[],
  expressFrac: number | null,
  isNight: boolean,
): void {
  const w = 320;
  const h = 28;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx || !bins.length) return;

  ctx.clearRect(0, 0, w, h);
  let maxTotal = 1;
  for (const b of bins) {
    if (b.total > maxTotal) maxTotal = b.total;
  }

  const colW = w / bins.length;
  const colGh = isNight ? "rgba(251,191,36,0.55)" : "rgba(217,119,6,0.48)";
  const colBlink = isNight ? "rgba(96,165,250,0.68)" : "rgba(37,99,235,0.55)";
  const colLgtm = isNight ? "rgba(74,222,128,0.82)" : "rgba(21,128,61,0.72)";

  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (b.total <= 0) continue;
    const x = Math.floor(i * colW);
    const bw = Math.max(2, Math.ceil(colW) - 1);
    const totalH = Math.max(2, Math.round(Math.sqrt(b.total / maxTotal) * (h - 4)));

    const ghH = Math.round((b.github / b.total) * totalH);
    const blinkH = Math.round((b.blinkDev / b.total) * totalH);
    const lgtmH = Math.max(0, totalH - ghH - blinkH);

    let y = h;
    if (ghH > 0) {
      ctx.fillStyle = colGh;
      ctx.fillRect(x, y - ghH, bw, ghH);
      y -= ghH;
    }
    if (blinkH > 0) {
      ctx.fillStyle = colBlink;
      ctx.fillRect(x, y - blinkH, bw, blinkH);
      y -= blinkH;
    }
    if (lgtmH > 0) {
      ctx.fillStyle = colLgtm;
      ctx.fillRect(x, y - lgtmH, bw, lgtmH);
    }
  }

  if (expressFrac !== null && expressFrac > 0.02 && expressFrac < 0.98) {
    const ex = Math.round(expressFrac * w);
    ctx.fillStyle = isNight ? "#f87171" : "#c81e1e";
    ctx.fillRect(ex, 0, 2, h);
  }
}

function renderLiveDetailSection(container: HTMLElement, detail: LiveFeatureDetail): void {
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
  const cleanSigs = sigNodes.filter((n): n is HTMLElement => n !== null);
  if (cleanSigs.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Vendor Signals"]),
        el("div", { className: "ct-link-row" }, cleanSigs),
      ]),
    );
  }

  const extraLinks: (HTMLAnchorElement | null)[] = [
    safeLink("Spec ↗", detail.specUrl, CLS_LINK_TAG),
    ...detail.explainerUrls.map((u, i) => safeLink(i === 0 ? "Explainer ↗" : `Explainer ${i + 1} ↗`, u, CLS_LINK_TAG)),
    ...detail.blinkDevUrls.map((b) => safeLink(`blink-dev (${b.stage}) ↗`, b.url, CLS_LINK_TAG)),
    safeLink("W3C TAG ↗", detail.tagReviewUrl, CLS_LINK_TAG),
    safeLink("Bug ↗", detail.bugUrl, CLS_LINK_TAG),
  ];
  const validExtra = extraLinks.filter((a): a is HTMLAnchorElement => a !== null);
  if (validExtra.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Specs & Threads"]),
        el("div", { className: "ct-link-row" }, validExtra),
      ]),
    );
  }

  if (detail.recentActivity.length) {
    const logRows = detail.recentActivity
      .slice(0, 12)
      .map((item) =>
        el("div", { className: "ct-activity-row" }, [
          el("span", { style: "color:var(--ink-muted);flex-shrink:0;" }, [item.date]),
          el("span", { style: "font-weight:700;flex-shrink:0;" }, [item.author]),
          el("span", { style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, [item.text]),
        ]),
      );
    parts.push(
      el("details", { className: "ct-details" }, [
        el("summary", { className: "ct-details-summary" }, [`ChromeStatus Gate Log (${detail.recentActivity.length})`]),
        el("div", { className: "ct-activity-list" }, logRows),
      ]),
    );
  }

  if (!parts.length) {
    parts.push(
      el("div", { style: STYLE_MONO_MUTED }, [
        "Live ChromeStatus detail unavailable — use the direct ChromeStatus link above.",
      ]),
    );
  }
  container.replaceChildren(...parts);
}

function brickDotColor(featureType: Feature["featureType"]): string {
  if (featureType === "deprecation") return "#dc2626";
  if (featureType === "existing" || featureType === "psa" || featureType === "enterprise") return "#0284c7";
  return "#15803d";
}

export interface TransitShellCallbacks {
  onRangeChange: (start: string, end: string) => void;
  onCategoryChange: (category: string) => void;
  onGearChange: (gearIdx: number) => void;
  onSelectFeature: (feature: Feature) => void;
  onReplayFeature: (feature: Feature) => void;
  onHoverFeaturePreview: (feature: Feature | null) => void;
  onClearSelection: () => void;
  onThemeToggle: (isNight: boolean) => void;
  onViewModeToggle: (flat: boolean) => void;
  onActionCamToggle: (active: boolean) => void;
  onCameraReset: () => void;
  onDrawerMinimiseChange: (minimised: boolean) => void;
  onAboutFirstDismiss: () => void;
  onStartDinoGame: () => void;
  onDinoRetry: () => void;
  onDinoExit: () => void;
  onDinoMuteToggle: (muted: boolean) => void;
}

export interface TransitShellHandle {
  playBtn: HTMLButtonElement;
  restartBtn: HTMLButtonElement;
  scrubber: HTMLInputElement;
  playheadReadout: HTMLElement;
  setActiveGear: (gearIdx: number) => void;
  setActionCamActive: (active: boolean) => void;
  openAbout: (isFirstLaunch?: boolean) => void;
  setHudStats: (shipped: number, totalShippedInRange: number, mstoneLabel: string, monthLabel: string) => void;
  setBroadcast: (active: { beat: BroadcastBeat; feature: Feature | null } | null) => void;
  setSeismograph: (bins: readonly ActivityBin[], expressFrac: number | null, isNight: boolean) => void;
  setStageCounts: (counts: Record<StageKey, number>, peaks: Record<StageKey, number>) => void;
  setFeaturesForSearch: (features: readonly Feature[]) => void;
  showTooltip: (feature: Feature, clientX: number, clientY: number) => void;
  showDinoHintTooltip: (clientX: number, clientY: number) => void;
  hideTooltip: (immediate?: boolean) => void;
  openFeatureSheet: (feature: Feature | null, isNight: boolean) => void;
  openStationBoard: (station: MilestoneStation) => void;
  closeDrawer: () => void;
  updateDinoGameHud: (snap: DinoGameSnapshot, justHitTurbo?: boolean) => void;
}

function buildExplorePopover(
  data: TimelineDataset,
  initialState: UrlState,
  cb: TransitShellCallbacks,
  closePopover: () => void,
): {
  popover: HTMLElement;
  setSearchable: (features: readonly Feature[]) => void;
  syncActiveLens: (val: string) => void;
} {
  let searchable: readonly Feature[] = data.features;
  let activeCat = initialState.category || "all";

  const searchInput = el("input", {
    type: "search",
    id: "ct-search",
    className: "ct-field",
    placeholder: "Search 500+ Chrome & Blink features…",
    autocomplete: "off",
    "aria-label": "Search features",
  });
  const searchResults = el("div", { className: "ct-search-results", role: "listbox" });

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
        if (hits.length >= 16) break;
      }
    }
    if (!hits.length) {
      searchResults.replaceChildren(el("div", { style: `padding:8px;${STYLE_MONO_MUTED}` }, ["No matching features"]));
    } else {
      searchResults.replaceChildren(
        ...hits.map((f) => {
          const mLabel = f.shippedMilestone ? `M${f.shippedMilestone}` : STAGE_LINES[f.currentStage].short;
          const btn = el("button", { type: "button", className: "ct-search-item" }, [
            el("span", { className: "ct-search-title" }, [f.name]),
            el("span", { className: "ct-search-meta" }, [
              el("strong", {}, [mLabel]),
              el("span", {}, [f.shippedDate ? `Shipped ${f.shippedDate}` : `Active · ${f.firstDate}`]),
              el("span", {}, [f.category]),
            ]),
          ]);
          btn.addEventListener("click", () => {
            searchResults.classList.remove("open");
            searchInput.value = "";
            closePopover();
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

  const lensBlurb = el("div", { className: "ct-lens-blurb" }, [STORY_LENSES[0].blurb]);
  const lensBtns = new Map<string, HTMLButtonElement>();
  const lensRow = el(
    "div",
    { className: "ct-lens-grid" },
    STORY_LENSES.map((lens) => {
      const b = el("button", { type: "button", className: "ct-pill" }, [lens.label]);
      lensBtns.set(lens.id, b);
      b.addEventListener("click", () => {
        activeCat = lens.id;
        syncActiveLens(lens.id);
        cb.onCategoryChange(lens.id);
      });
      return b;
    }),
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
  const resetDatesBtn = el("button", { type: "button", className: CLS_BTN_XS, title: "Reset to full 2026 year" }, [
    "2026",
  ]);
  const emitCustomRange = () => {
    if (!startEl.value || !endEl.value || startEl.value >= endEl.value) return;
    cb.onRangeChange(startEl.value, endEl.value);
  };
  startEl.addEventListener("change", emitCustomRange);
  endEl.addEventListener("change", emitCustomRange);
  resetDatesBtn.addEventListener("click", () => {
    startEl.value = data.defaultRange.start;
    endEl.value = data.defaultRange.end;
    cb.onRangeChange(data.defaultRange.start, data.defaultRange.end);
  });

  const catEl = el("select", { className: "ct-field", id: "ct-category", "aria-label": "Filter by Blink area" }, [
    el("option", { value: "all" }, ["All Blink areas"]),
    ...data.categories.map((c) => el("option", { value: c }, [c])),
  ]);
  catEl.addEventListener("change", () => {
    activeCat = catEl.value;
    syncActiveLens(catEl.value);
    cb.onCategoryChange(catEl.value);
  });

  const syncActiveLens = (val: string) => {
    activeCat = val;
    for (const [id, btn] of lensBtns) {
      btn.classList.toggle("active", id === val);
    }
    const found = STORY_LENSES.find((l) => l.id === val);
    if (found) {
      lensBlurb.textContent = found.blurb;
      catEl.value = "all";
    } else {
      lensBlurb.textContent = `Filtered to Blink area: ${val}`;
      catEl.value = val;
    }
  };
  syncActiveLens(activeCat);

  const popover = el("div", { className: "ct-explore-popover", role: "dialog", "aria-label": "Explore & filter" }, [
    el("div", { className: "ct-search-wrap" }, [searchInput, searchResults]),
    el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Story Lenses"]), lensRow, lensBlurb]),
    el("div", {}, [
      el("h3", { className: CLS_SECTION_LABEL }, ["Date Range"]),
      el("div", { style: "display:flex;align-items:center;gap:6px;" }, [
        el("div", { className: "ct-date-pair", style: "flex:1;" }, [startEl, el("span", {}, ["→"]), endEl]),
        resetDatesBtn,
      ]),
    ]),
    el("details", { className: "ct-details" }, [
      el("summary", { className: "ct-details-summary" }, ["Filter by Blink area"]),
      el("div", { style: "padding-top:6px;" }, [catEl]),
    ]),
  ]);

  return {
    popover,
    setSearchable(f) {
      searchable = f;
    },
    syncActiveLens,
  };
}

export function createTransitShell(
  data: TimelineDataset,
  initialState: UrlState,
  cb: TransitShellCallbacks,
): TransitShellHandle {
  let isNight = initialState.theme === "night";
  let currentBroadcastFeature: Feature | null = null;
  let lastHitFeature: Feature | null = null;
  let lastSnap: DinoGameSnapshot | null = null;

  /* ---- 1. TOP-LEFT FLOATING CARTRIDGE ---- */
  const brandBtn = el("a", { className: "ct-brand", href: "/made/chromium-timeline/" }, [
    createOfficialDinoIcon(22),
    el("span", { className: "ct-brand-text" }, ["CHROMIUM 2026"]),
  ]);
  const playDinoBtn = el(
    "button",
    { type: "button", className: "ct-btn ct-btn-dino", id: "ct-dino-btn", title: "Jump 2026 Chrome releases (↑)" },
    ["🦖 Jump"],
  );
  const actionCamBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      id: "ct-action-btn",
      "aria-pressed": "false",
      title: "Toggle Action Cam following the cars (C)",
    },
    ["🎥 Cam"],
  );
  const exploreBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-explore-btn", "aria-expanded": "false" },
    ["🔍 Explore"],
  );
  const viewBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-view-btn", title: "Toggle Mode 7 3D / Flat 2D" },
    ["2D"],
  );
  const themeBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-theme-btn", title: "Toggle Dark World Night Mode" },
    ["☾"],
  );
  const resetCamBtn = el("button", { type: "button", className: CLS_BTN, title: "Reset camera view" }, ["⌖"]);
  const aboutBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-about-btn", title: "About Chromium 2026" },
    ["?"],
  );

  let popoverOpen = false;
  const setPopoverOpen = (open: boolean) => {
    popoverOpen = open;
    explore.popover.classList.toggle("open", open);
    exploreBtn.classList.toggle("active", open);
    exploreBtn.setAttribute("aria-expanded", String(open));
  };
  const explore = buildExplorePopover(data, initialState, cb, () => setPopoverOpen(false));
  const about = createAboutDialog(() => cb.onAboutFirstDismiss());

  const floatTL = el("div", { className: "ct-float-tl" }, [
    el("div", { className: "ct-cartridge ct-tl-bar" }, [
      brandBtn,
      playDinoBtn,
      actionCamBtn,
      exploreBtn,
      el("span", { className: "ct-sep ct-hide-sm" }),
      viewBtn,
      themeBtn,
      resetCamBtn,
      aboutBtn,
    ]),
    explore.popover,
  ]);

  /* ---- 2. TOP-CENTER LIVE BROADCAST CHYRON & DINO RUNNER BAR ---- */
  const broadcastBadge = el("span", { className: "ct-bc-badge" }, ["2026"]);
  const broadcastText = el("span", { className: "ct-bc-text" }, ["Watch 284 Chrome & Blink features ship across 2026"]);
  const broadcastBtn = el(
    "button",
    { type: "button", className: "ct-cartridge ct-broadcast", id: "ct-broadcast", title: "Click to inspect feature" },
    [broadcastBadge, broadcastText],
  );
  broadcastBtn.addEventListener("click", () => {
    if (currentBroadcastFeature) cb.onSelectFeature(currentBroadcastFeature);
  });

  const defaultDinoPrompt = () =>
    window.innerWidth <= 780 ? "★ TAP: JUMP · HOLD: HIGH" : "★ SPACE / ↑: JUMP · TAP: SHORT-HOP · ↓: FAST-FALL";
  const dinoStatusText = el("span", {}, [defaultDinoPrompt()]);
  const dinoMuteBtn = el("button", { type: "button", className: CLS_BTN_XS }, ["♪ SFX"]);
  const dinoExitBtn = el("button", { type: "button", className: CLS_BTN_XS }, ["Exit"]);
  const dinoHud = el("div", { className: "ct-cartridge ct-dino-hud" }, [dinoStatusText, dinoMuteBtn, dinoExitBtn]);

  /* ---- 3. TOP-RIGHT SHIPPED GAUGE CLUSTER ---- */
  const hudTitle = el("div", { className: "ct-dash-header" }, ["M144 · JAN 2026"]);
  const shippedDial = createRacingDial("SHIPPED", "var(--accent-green)", false);
  const hudBox = el("div", { className: "ct-cartridge ct-hud", id: "ct-scoreboard", "aria-live": "off" }, [
    hudTitle,
    el("div", { className: "ct-dash-dials" }, [shippedDial.root]),
  ]);

  /* ---- 4. VIRAL FEATURE-NAMED DINO GAME OVER CARD ---- */
  const gameOverTitle = el("h2", { className: "ct-gameover-title" }, ["GAME OVER"]);
  const gameOverDetail = el("p", { className: "ct-gameover-detail" }, [""]);
  const retryBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary" }, ["↺ Retry (Space)"]);
  const inspectBonkBtn = el("button", { type: "button", className: CLS_BTN }, ["🔍 Inspect Feature"]);
  const shareScoreBtn = el("button", { type: "button", className: CLS_BTN }, ["📋 Copy Score"]);
  const exitModalBtn = el("button", { type: "button", className: CLS_BTN }, ["Resume"]);
  const gameOverCard = el(
    "div",
    { className: "ct-cartridge ct-gameover-card", role: "dialog", "aria-label": "Dino mini-game over" },
    [
      gameOverTitle,
      gameOverDetail,
      el("div", { className: "ct-gameover-actions" }, [retryBtn, inspectBonkBtn, shareScoreBtn, exitModalBtn]),
    ],
  );

  /* ---- 5. RIGHT 328PX QUEST CARD, MINIMISED SELECTION BAR & HOVER TOOLTIP ---- */
  const drawer = el("aside", {
    className: "ct-cartridge ct-drawer hidden",
    inert: true,
    "aria-label": "Feature and release details",
  });
  const miniTitle = el("span", { className: "ct-mini-title" }, [""]);
  const miniExpandBtn = el("button", { type: "button", className: CLS_BTN_XS, title: "Show feature details" }, [
    "▲ Details",
  ]);
  const miniCloseBtn = el("button", { type: "button", className: CLS_BTN_XS, "aria-label": "Clear selection" }, ["✕"]);
  const miniBar = el("div", { className: "ct-cartridge ct-mini-bar hidden", inert: true }, [
    miniTitle,
    miniExpandBtn,
    miniCloseBtn,
  ]);
  const tooltip = el("div", { className: "ct-cartridge ct-tooltip" });

  /* ---- 6. BOTTOM-CENTER FLOATING TRANSPORT DOCK + 3-GEAR SHIFTER + POWER BAR STAGE GAUGES ---- */
  const playBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary", id: "ct-play-btn" }, ["⏸"]);
  const restartBtn = el(
    "button",
    { type: "button", className: CLS_BTN, id: "ct-restart-btn", title: "Restart timeline" },
    ["↺"],
  );

  // 3-Speed H-Gate Car Gear Shift (1st = 0.25x equiv, 2nd = 0.5x equiv, 3rd = 1x equiv)
  const gearShift = createGearShiftWidget((idx) => cb.onGearChange(idx));

  const seismoCanvas = el("canvas", { className: "ct-seismo", "aria-hidden": "true" });
  const scrubber = el("input", {
    type: "range",
    className: "ct-scrubber",
    id: "ct-scrubber",
    min: "0",
    max: "1000",
    value: "0",
    "aria-label": "Timeline scrubber",
  });
  const scrubberWrap = el("div", { className: "ct-scrubber-wrap" }, [seismoCanvas, scrubber]);
  const playheadReadout = el("span", { className: "ct-playhead-readout" }, ["1 Jan 2026"]);

  // Car-power-level segmented stage bar gauges (normalized to each stage's peak over the course!)
  const stageGaugeEls = new Map<StageKey, { item: HTMLElement; val: HTMLElement; fill: HTMLElement }>();
  const legendItems: HTMLElement[] = [
    ...TRUNK_DISPLAY_ORDER.map((k) => {
      const cntEl = el("strong", { className: "ct-pwr-val" }, ["0"]);
      const fillEl = el("span", {
        className: "ct-pwr-fill",
        style: `background:${STAGE_LINES[k].colorDay};width:0%;`,
      });
      const item = el("span", { className: "ct-pwr-item", title: STAGE_LINES[k].label }, [
        el("span", { className: "ct-pwr-lbl" }, [STAGE_LINES[k].short]),
        el("span", { className: "ct-pwr-track" }, [fillEl]),
        cntEl,
      ]);
      stageGaugeEls.set(k, { item, val: cntEl, fill: fillEl });
      return item;
    }),
    el("span", { className: "ct-legend-sep ct-hide-sm" }, ["|"]),
    el("span", { className: "ct-legend-item ct-hide-sm", title: "Brick colors on Milestone towers" }, [
      el("span", { className: "ct-brick-swatch", style: "background:#15803d;" }),
      "New",
      el("span", { className: "ct-brick-swatch", style: "background:#0284c7;margin-left:3px;" }),
      "Upd",
      el("span", { className: "ct-brick-swatch ct-brick-removal", style: "margin-left:3px;" }),
      "Rem",
    ]),
  ];

  const footerLinks = el("div", { className: "ct-footer-links" }, [
    el("a", { href: "https://rowan.fyi" }, ["rowan.fyi"]),
    safeLink("Bluesky", "https://bsky.app/profile/rowan.fyi"),
    safeLink("Mastodon", "https://mastodon.social/@rowan_m"),
    safeLink("Code", "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/chromium-timeline"),
  ]);

  const dock = el("footer", { className: "ct-cartridge ct-dock" }, [
    el("div", { className: "ct-playback-row" }, [playBtn, gearShift.root, restartBtn, scrubberWrap, playheadReadout]),
    el("div", { className: "ct-legend-row" }, [el("div", { className: "ct-legend-items" }, legendItems), footerLinks]),
  ]);

  const topHudRow = el("div", { className: "ct-top-hud-row" }, [
    floatTL,
    el("div", { className: "ct-top-center" }, [broadcastBtn, dinoHud]),
    hudBox,
  ]);

  document.body.append(topHudRow, gameOverCard, drawer, miniBar, tooltip, dock, about.dialog);

  /* ---- WIRING ---- */
  playDinoBtn.addEventListener("click", () => {
    setPopoverOpen(false);
    cb.onStartDinoGame();
  });
  exploreBtn.addEventListener("click", () => setPopoverOpen(!popoverOpen));
  document.addEventListener("click", (ev) => {
    if (popoverOpen && ev.target instanceof Node && !floatTL.contains(ev.target)) {
      setPopoverOpen(false);
    }
  });

  let isFlat = initialState.view === "flat";
  if (isFlat) {
    viewBtn.textContent = "3D";
    viewBtn.classList.add("active");
  }
  viewBtn.addEventListener("click", () => {
    isFlat = !isFlat;
    viewBtn.textContent = isFlat ? "3D" : "2D";
    viewBtn.classList.toggle("active", isFlat);
    cb.onViewModeToggle(isFlat);
  });

  if (isNight) {
    document.documentElement.dataset.theme = "night";
    themeBtn.textContent = "☀";
    themeBtn.classList.add("active");
  }
  themeBtn.addEventListener("click", () => {
    isNight = !isNight;
    document.documentElement.dataset.theme = isNight ? "night" : "";
    themeBtn.textContent = isNight ? "☀" : "☾";
    themeBtn.classList.toggle("active", isNight);
    cb.onThemeToggle(isNight);
  });

  let actionCamOn = false;
  const setActionCamActive = (active: boolean) => {
    actionCamOn = active;
    actionCamBtn.classList.toggle("active", active);
    actionCamBtn.setAttribute("aria-pressed", active ? "true" : "false");
  };
  actionCamBtn.addEventListener("click", () => {
    setPopoverOpen(false);
    setActionCamActive(!actionCamOn);
    cb.onActionCamToggle(actionCamOn);
  });
  resetCamBtn.addEventListener("click", () => cb.onCameraReset());
  aboutBtn.addEventListener("click", () => {
    setPopoverOpen(false);
    about.toggle();
  });

  let sfxMuted = false;
  dinoMuteBtn.addEventListener("click", () => {
    sfxMuted = !sfxMuted;
    dinoMuteBtn.textContent = sfxMuted ? "✕ Mute" : "♪ SFX";
    cb.onDinoMuteToggle(sfxMuted);
  });
  dinoExitBtn.addEventListener("click", () => cb.onDinoExit());
  exitModalBtn.addEventListener("click", () => cb.onDinoExit());
  retryBtn.addEventListener("click", () => cb.onDinoRetry());
  inspectBonkBtn.addEventListener("click", () => {
    if (!lastHitFeature) return;
    cb.onDinoExit();
    cb.onSelectFeature(lastHitFeature);
  });
  shareScoreBtn.addEventListener("click", () => {
    if (!lastSnap?.hitStation) return;
    const st = lastSnap.hitStation;
    const featName = st.headlineFeature ? `"${st.headlineFeature.name}" in ` : "";
    const msg = `🦖 I scored ${String(lastSnap.score).padStart(5, "0")} jumping Chrome 2026 releases before bonking on ${featName}Chrome M${st.mstone}! https://rowan.fyi/made/chromium-timeline/`;
    copyTextWithFlash(msg, shareScoreBtn, "✓ Copied!");
  });

  const hideMiniBar = () => {
    miniBar.classList.add("hidden");
    miniBar.setAttribute("inert", "");
  };

  const minimiseDrawer = (title: string) => {
    drawer.classList.add("hidden");
    drawer.setAttribute("inert", "");
    miniTitle.textContent = title;
    miniBar.removeAttribute("inert");
    miniBar.classList.remove("hidden");
    cb.onDrawerMinimiseChange(true);
  };

  const restoreDrawer = () => {
    hideMiniBar();
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
    cb.onDrawerMinimiseChange(false);
  };

  const closeDrawer = () => {
    hideMiniBar();
    drawer.classList.add("hidden");
    drawer.setAttribute("inert", "");
    cb.onClearSelection();
  };

  miniExpandBtn.addEventListener("click", restoreDrawer);
  miniTitle.addEventListener("click", restoreDrawer);
  miniCloseBtn.addEventListener("click", closeDrawer);

  /* ---- TOOLTIP ---- */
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

  const placeTooltip = (clientX: number, clientY: number) => {
    const rect = tooltip.getBoundingClientRect();
    let x = clientX + 14;
    let y = clientY + 14;
    if (x + rect.width + 12 > window.innerWidth) x = Math.max(12, clientX - rect.width - 14);
    if (y + rect.height + 80 > window.innerHeight) y = Math.max(58, clientY - rect.height - 14);
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  };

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
        el("span", {}, [`Start ${feature.firstDate}`]),
        el("span", {}, ["→"]),
        el("strong", {}, [launchStr]),
      ]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", {}, [`${feature.counts.lgtms} LGTM`]),
        el("span", {}, [`${feature.counts.blinkDevReplies} blink-dev`]),
        el("span", {}, [`${feature.counts.githubTotal} GH`]),
      ]),
      el(
        "div",
        { className: "ct-tt-links" },
        links.filter((a): a is HTMLAnchorElement => a !== null),
      ),
    );
    tooltip.classList.add("visible");
    placeTooltip(clientX, clientY);
  };

  const showDinoHintTooltip = (clientX: number, clientY: number) => {
    if (hideTimer) clearTimeout(hideTimer);
    tooltip.replaceChildren(
      el("div", { className: "ct-tt-title" }, ["Chrome Dino"]),
      el("div", { className: "ct-tt-meta" }, ["Click or press ↑ to leap the 2026 release towers!"]),
    );
    tooltip.classList.add("visible");
    placeTooltip(clientX, clientY);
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

  /* ---- 328px SNES QUEST CARD (FEATURE SHEET) ---- */
  const openFeatureSheet = (feature: Feature | null, nightMode: boolean) => {
    if (!feature) {
      drawer.classList.add("hidden");
      drawer.setAttribute("inert", "");
      return;
    }

    const minBtn = el(
      "button",
      { type: "button", className: CLS_BTN_XS, title: "Minimise panel while keeping feature selected" },
      ["—"],
    );
    minBtn.addEventListener("click", () => minimiseDrawer(feature.name));
    const closeBtn = el(
      "button",
      { type: "button", className: CLS_BTN_XS, "aria-label": "Close and clear selection" },
      ["✕"],
    );
    closeBtn.addEventListener("click", closeDrawer);

    const statusLine = feature.shippedMilestone
      ? `Chrome M${feature.shippedMilestone} · ${feature.shippedDate}`
      : `Active · ${STAGE_LINES[feature.currentStage].label}`;

    const verdict = computeFeatureVerdict(feature);
    const replayBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary ct-btn-xs" }, [
      "▶ Replay Journey",
    ]);
    replayBtn.addEventListener("click", () => cb.onReplayFeature(feature));

    const copyLinkBtn = el("button", { type: "button", className: CLS_BTN_XS }, ["🔗 Copy link"]);
    copyLinkBtn.addEventListener("click", () => {
      const shareUrl = `${window.location.origin}${window.location.pathname}?feature=${feature.id}`;
      copyTextWithFlash(shareUrl, copyLinkBtn, "✓ Copied!");
    });

    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", { style: "min-width:0;" }, [
        el("div", { className: "ct-drawer-kicker" }, [`${feature.category} · ${statusLine}`]),
        el("h2", { className: "ct-drawer-title" }, [feature.name]),
      ]),
      el("div", { className: "ct-drawer-head-btns" }, [minBtn, closeBtn]),
    ]);

    const statGrid = el("div", { className: "ct-stat-grid" }, [
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.lgtms)]),
        el("div", { className: "ct-stat-lbl" }, ["LGTM"]),
      ]),
      el("div", { className: "ct-stat-box" }, [
        el("div", { className: "ct-stat-val" }, [String(feature.counts.blinkDevReplies)]),
        el("div", { className: "ct-stat-lbl" }, ["blink"]),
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

    const liveBox = el("div", { style: "display:flex;flex-direction:column;gap:8px;" }, [
      el("div", { style: STYLE_MONO_MUTED }, ["Fetching live ChromeStatus details…"]),
    ]);

    const body = el("div", { className: "ct-drawer-body" }, [
      el("div", { className: `ct-verdict ct-verdict-${verdict.tone}` }, [verdict.label]),
      el("div", { style: "display:flex;gap:6px;" }, [replayBtn, copyLinkBtn]),
      statGrid,
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Lifecycle"]), stopsList]),
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Links"]), primaryLinks]),
      liveBox,
    ]);

    hideMiniBar();
    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");

    const requestedId = feature.id;
    drawer.dataset.activeFid = String(requestedId);
    loadLiveFeatureDetail(feature)
      .then((detail) => {
        if (drawer.dataset.activeFid !== String(requestedId)) return;
        renderLiveDetailSection(liveBox, detail);
      })
      .catch(() => {
        if (drawer.dataset.activeFid !== String(requestedId)) return;
        liveBox.replaceChildren(el("div", { style: STYLE_MONO_MUTED }, ["Live detail fetch timed out."]));
      });
  };

  /* ---- MILESTONE RELEASE TOWER BOARD ---- */
  const openStationBoard = (station: MilestoneStation) => {
    delete drawer.dataset.activeFid;
    hideMiniBar();
    const minBtn = el("button", { type: "button", className: CLS_BTN_XS, title: "Minimise panel" }, ["—"]);
    minBtn.addEventListener("click", () => minimiseDrawer(`Chrome M${station.milestone.mstone}`));
    const closeBtn = el("button", { type: "button", className: CLS_BTN_XS, "aria-label": "Close" }, ["✕"]);
    closeBtn.addEventListener("click", closeDrawer);

    let newCnt = 0;
    let enhCnt = 0;
    let remCnt = 0;
    for (const f of station.shippedFeatures) {
      if (f.featureType === "deprecation") remCnt++;
      else if (f.featureType === "new") newCnt++;
      else enhCnt++;
    }

    const cadenceTag = station.milestone.cadenceDays <= 16 ? " · 2-Week Cadence" : " · 4-Week Cadence";
    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", {}, [
        el("div", { className: "ct-drawer-kicker" }, [`${formatNiceDate(station.milestone.stableMs)}${cadenceTag}`]),
        el("h2", { className: "ct-drawer-title" }, [
          `Chrome M${station.milestone.mstone} (${station.shippedFeatures.length})`,
        ]),
      ]),
      el("div", { className: "ct-drawer-head-btns" }, [minBtn, closeBtn]),
    ]);

    const breakdown = el("div", { className: "ct-verdict ct-verdict-default" }, [
      `${newCnt} New · ${enhCnt} Updates · ${remCnt} Removals`,
    ]);

    const rows = station.shippedFeatures.map((f) => {
      const days = f.shippedMs ? Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS)) : 0;
      const row = el("button", { type: "button", className: "ct-station-row" }, [
        el("span", { className: "ct-station-row-name" }, [
          el("span", { className: "ct-brick-dot", style: `background:${brickDotColor(f.featureType)};` }),
          f.name,
        ]),
        el("span", { className: "ct-station-row-meta" }, [
          el("span", {}, [`${days}d`]),
          el("span", {}, [`${f.counts.lgtms} LGTM`]),
          el("span", {}, [`${f.counts.blinkDevReplies} blink`]),
          el("span", {}, [`${f.counts.githubTotal} GH`]),
        ]),
      ]);
      row.addEventListener("pointerenter", () => cb.onHoverFeaturePreview(f));
      row.addEventListener("pointerleave", () => cb.onHoverFeaturePreview(null));
      row.addEventListener("click", () => cb.onSelectFeature(f));
      return row;
    });

    const body = el("div", { className: "ct-drawer-body" }, [
      breakdown,
      rows.length
        ? el("div", { className: "ct-station-list" }, rows)
        : el("div", { style: STYLE_MONO_MUTED }, ["No features in this filter shipped in this milestone."]),
    ]);

    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
  };

  let lastClearedBanner = "";
  const updateDinoGameHud = (snap: DinoGameSnapshot, justHitTurbo = false) => {
    lastSnap = snap;
    dinoHud.classList.toggle("visible", snap.active);
    broadcastBtn.classList.toggle("hidden-by-dino", snap.active);
    dock.classList.toggle("hidden-by-dino", snap.active);
    gameOverCard.classList.toggle("visible", snap.active && snap.gameOver);
    if (!snap.active) return;

    const hi = String(snap.highScore).padStart(5, "0");
    const sc = String(snap.score).padStart(5, "0");
    hudTitle.textContent = `DINO · LAP ${snap.lap} · HI ${hi}`;
    const scoreFrac =
      snap.highScore > 0 ? Math.min(1, snap.score / Math.max(500, snap.highScore)) : Math.min(1, snap.score / 1000);
    shippedDial.set(scoreFrac, sc, "SCORE", false);

    if (justHitTurbo) {
      lastClearedBanner = "⚡ M153 2-WEEK CADENCE! (+150 PTS · TAP FOR SHORT-HOPS)";
      dinoStatusText.textContent = lastClearedBanner;
    } else if (snap.clearedMstone) {
      const pts = snap.turboActive ? 150 : 100;
      lastClearedBanner = `★ CLEARED M${snap.clearedMstone} (+${pts})!`;
      dinoStatusText.textContent = lastClearedBanner;
    } else if (!lastClearedBanner) {
      dinoStatusText.textContent = defaultDinoPrompt();
    }

    if (snap.gameOver && snap.hitStation) {
      const st = snap.hitStation;
      lastHitFeature = st.headlineFeature;
      inspectBonkBtn.style.display = lastHitFeature ? "" : "none";
      gameOverTitle.textContent = lastHitFeature
        ? `BONKED BY ${lastHitFeature.name.toUpperCase()}!`
        : `BONKED ON CHROME M${st.mstone}!`;
      const turboNote = snap.turboActive ? " · ⚡ Reached 2w Turbo!" : "";
      gameOverDetail.textContent = `Chrome M${st.mstone} (${st.shippedCount} shipped) · Score ${sc} · Best ${hi}${turboNote}`;
      lastClearedBanner = "";
    }
  };

  return {
    playBtn,
    restartBtn,
    scrubber,
    playheadReadout,
    setActiveGear(gearIdx) {
      gearShift.setGear(gearIdx);
    },
    setActionCamActive,
    openAbout(isFirstLaunch = false) {
      about.open(isFirstLaunch);
    },
    setHudStats(shipped, totalShippedInRange, mstoneLabel, monthLabel) {
      hudTitle.textContent = `${mstoneLabel} · ${monthLabel}`;
      const shipFrac = totalShippedInRange > 0 ? shipped / totalShippedInRange : 0;
      shippedDial.set(shipFrac, String(shipped), "SHIPPED", false);
    },
    setBroadcast(active) {
      if (!active) {
        currentBroadcastFeature = null;
        broadcastBadge.textContent = "2026";
        broadcastBadge.className = "ct-bc-badge";
        broadcastText.textContent = "Watch 284 Chrome & Blink features ship across 2026";
        broadcastBtn.disabled = true;
        return;
      }
      currentBroadcastFeature = active.feature;
      broadcastBadge.textContent = active.beat.badge;
      broadcastBadge.className = active.beat.accent === "express" ? "ct-bc-badge express" : "ct-bc-badge";
      broadcastText.textContent = active.beat.headline;
      broadcastBtn.disabled = active.feature === null;
    },
    setSeismograph(bins, expressFrac, nightMode) {
      paintSeismograph(seismoCanvas, bins, expressFrac, nightMode);
    },
    setStageCounts(counts, peaks) {
      for (const k of TRUNK_DISPLAY_ORDER) {
        const gauge = stageGaugeEls.get(k);
        if (!gauge) continue;
        const n = counts[k];
        const peak = Math.max(1, peaks[k]);
        gauge.val.textContent = String(n);
        gauge.fill.style.width = `${Math.min(100, Math.round((n / peak) * 100))}%`;
        gauge.item.title = `${STAGE_LINES[k].label} (${n} / peak ${peak})`;
      }
    },
    setFeaturesForSearch(features) {
      explore.setSearchable(features);
    },
    showTooltip,
    showDinoHintTooltip,
    hideTooltip,
    openFeatureSheet,
    openStationBoard,
    closeDrawer,
    updateDinoGameHud,
  };
}
