/**
 * DOM-safe, CSP-strict (`style-src 'self'`), WCAG 2.2 AA Floating SNES UI:
 *  - Native Popover API (`popover="auto"`) for Explore + keyboard-accessible Milestones
 *  - Native `<dialog>` for About modal (with `closedBy` fallback) & Dino Game Over modal
 *  - Native `<progress>` loader + shared `role="status"` polite live announcer
 *  - Horizontal 1–2–3 gear shift, single SHIPPED dial, compositor-only stage power bars
 *  - Focus-managed minimisable feature/milestone detail sheets
 */

import {
  DAY_MS,
  MAX_RANGE_DATE,
  MIN_RANGE_DATE,
  STAGE_LINES,
  STAGE_ORDER,
  formatNiceDate,
  loadLiveFeatureDetail,
  normalizeSafeUrl,
  parseMs,
} from "./_data";
import type { DinoGameSnapshot } from "./_dino-game";
import { STORY_LENSES, computeFeatureVerdict, type CommentaryCue } from "./_stories";
import type { ActivityBin, MilestoneStation } from "./_transit-layout";
import type { Feature, LiveFeatureDetail, LoadProgress, StageKey, TimelineDataset, UrlState } from "./_types";

const CLS_SECTION_LABEL = "ct-section-label";
const CLS_LINK_TAG = "ct-link-tag";
const CLS_BTN = "ct-btn";
const CLS_BTN_XS = "ct-btn ct-btn-xs";
const CLS_MONO_MUTED = "ct-mono-muted";
const CLS_KBD_GROUP = "ct-kbd-group";
const SVG_NS = "http://www.w3.org/2000/svg";
const ABOUT_SEEN_KEY = "chromium-timeline-about-seen";
const SOURCE_CODE_URL = "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/chromium-timeline";
const DIAL_ARC_LEN = Math.PI * 24;
const GEAR_KNOB_X: readonly number[] = [16, 42, 68];

function setPressed(btn: Element, on: boolean): void {
  btn.setAttribute("aria-pressed", String(on));
}

function setAriaLabel(btn: Element, label: string): void {
  btn.setAttribute("aria-label", label);
}

function pluralCount(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

function makeMonoIcon(kind: "play" | "pause" | "cam" | "search", extraClass = ""): SVGElement {
  const svg = svgEl("svg", {
    class: extraClass ? `ct-ico ${extraClass}` : "ct-ico",
    viewBox: "0 0 16 16",
    "aria-hidden": "true",
  });
  if (kind === "play") {
    svg.append(svgEl("path", { d: "M4 2.5 L13.5 8 L4 13.5 Z" }));
  } else if (kind === "pause") {
    svg.append(
      svgEl("rect", { x: 3.5, y: 2.5, width: 3.2, height: 11 }),
      svgEl("rect", { x: 9.3, y: 2.5, width: 3.2, height: 11 }),
    );
  } else if (kind === "cam") {
    svg.append(
      svgEl("rect", { x: 1.5, y: 4, width: 9, height: 8, rx: 1 }),
      svgEl("path", { d: "M10.5 6.8 L14.5 4.4 V11.6 L10.5 9.2 Z" }),
    );
  } else {
    svg.append(
      svgEl("circle", { cx: 6.8, cy: 6.8, r: 4.1, fill: "none", stroke: "currentColor", "stroke-width": 2 }),
      svgEl("path", {
        d: "M10 10 L14 14",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 2,
        "stroke-linecap": "square",
      }),
    );
  }
  return svg;
}

const copyTimers = new WeakMap<HTMLButtonElement, { timer: ReturnType<typeof setTimeout>; orig: string }>();

/** Strict DOM-safe element factory: blocks `on*`, `srcdoc`, and inline `style` attributes for strict CSP. */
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
        continue;
      }
      const lower = key.toLowerCase();
      if (lower.startsWith("on") || lower === "srcdoc" || lower === "style") continue;
      if (val === true) node.setAttribute(key, "");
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
  const safe = normalizeSafeUrl(url);
  if (!safe) return null;
  return el("a", { href: safe, target: "_blank", rel: "noopener noreferrer", className }, [label]);
}

function glyph(text: string): HTMLElement {
  return el("span", { "aria-hidden": "true" }, [text]);
}

function createDinoIcon(size: "sm" | "md" | "lg"): HTMLElement {
  return el("span", { className: `ct-brand-dino ct-brand-dino--${size}`, "aria-hidden": "true" });
}

function wireDialogBackdropFallback(dialog: HTMLDialogElement, onDismiss: () => void): void {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  let downOnBackdrop = false;
  dialog.addEventListener("pointerdown", (ev) => {
    downOnBackdrop = ev.target === dialog;
  });
  dialog.addEventListener("pointerup", (ev) => {
    if (!downOnBackdrop || ev.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const outside = ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
    if (outside) onDismiss();
  });
}

function copyTextWithFlash(
  text: string,
  btn: HTMLButtonElement,
  doneLabel: string,
  announce?: (msg: string) => void,
): void {
  const prev = copyTimers.get(btn);
  const orig = prev ? prev.orig : (btn.textContent ?? "");
  if (prev) clearTimeout(prev.timer);

  const showTemp = (label: string, announcement: string) => {
    btn.textContent = label;
    announce?.(announcement);
    const timer = setTimeout(() => {
      btn.textContent = orig;
      copyTimers.delete(btn);
    }, 1600);
    copyTimers.set(btn, { timer, orig });
  };

  if (!navigator.clipboard?.writeText) {
    showTemp("Copy unavailable", "Clipboard copy unavailable");
    return;
  }
  navigator.clipboard
    .writeText(text)
    .then(() => showTemp(doneLabel, "Copied to clipboard"))
    .catch(() => showTemp("Copy failed", "Copy to clipboard failed"));
}

const DEFAULT_SHARE_TEXT =
  "A retro racing retrospective on Chromium's 2026 feature delivery, turning ChromeStatus, blink-dev, and GitHub data into cars racing from prototype to shipping milestone.";

/** Builds a clean share URL (`/made/chromium-timeline/`), preserving date params only when customised. */
export function buildCleanShareUrl(
  origin: string,
  pathname: string,
  currentStart: string,
  currentEnd: string,
  defaultStart: string,
  defaultEnd: string,
  featureId?: number | null,
): string {
  const params = new URLSearchParams();
  if (currentStart !== defaultStart || currentEnd !== defaultEnd) {
    params.set("start", currentStart);
    params.set("end", currentEnd);
  }
  if (featureId !== undefined && featureId !== null) {
    params.set("feature", String(featureId));
  }
  const qs = params.toString();
  return qs ? `${origin}${pathname}?${qs}` : `${origin}${pathname}`;
}

export async function triggerShareLink(
  btn: HTMLButtonElement,
  announce?: (msg: string) => void,
  custom?: { title?: string; text?: string; url?: string; doneLabel?: string },
): Promise<void> {
  const url = custom?.url ?? `${window.location.origin}${window.location.pathname}`;
  const text = custom?.text ?? DEFAULT_SHARE_TEXT;
  const combined = `${text}\n${url}`;
  // Trailing newline prevents OS share-sheet copy actions that split off a
  // trailing URL from discarding the rest of the share text!
  const payload = { title: custom?.title ?? "Chromium 2026", text: `${combined}\n` };
  if (
    typeof navigator.share === "function" &&
    (typeof navigator.canShare !== "function" || navigator.canShare(payload))
  ) {
    try {
      await navigator.share(payload);
      return;
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  copyTextWithFlash(combined, btn, custom?.doneLabel ?? "✓ Copied!", announce);
}

/* ==================== HORIZONTAL 3-SPEED GEAR SHIFT ==================== */

function createGearShiftWidget(onGearChange: (gearIdx: number) => void): {
  root: HTMLElement;
  setGear: (gearIdx: number) => void;
} {
  const svg = svgEl("svg", { class: "ct-shifter-svg", viewBox: "0 0 84 28", "aria-hidden": "true" });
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

  for (const [gx, label] of [
    [16, "1"],
    [42, "2"],
    [68, "3"],
  ] as const) {
    const t = svgEl("text", {
      x: gx,
      y: 24.5,
      "text-anchor": "middle",
      fill: "#cbd5e1",
      "font-size": 7.5,
      "font-weight": 700,
      "font-family": "ui-monospace, monospace",
    });
    t.textContent = label;
    svg.append(t);
  }

  const knob = svgEl("g", { class: "ct-shifter-knob", transform: `translate(${GEAR_KNOB_X[1]} 11)` });
  knob.append(
    svgEl("circle", { cx: 0, cy: 1.4, r: 5.8, fill: "rgba(0,0,0,0.45)" }),
    svgEl("circle", { cx: 0, cy: 0, r: 5.5, fill: "#dc2626", stroke: "#0b101d", "stroke-width": 1.4 }),
    svgEl("circle", { cx: -1.6, cy: -1.6, r: 1.6, fill: "#fecaca" }),
  );
  svg.append(knob);

  const labels = ["1st gear (slow)", "2nd gear (medium)", "3rd gear (fast)"] as const;
  const slots = ["ct-gear-slot ct-gear-1", "ct-gear-slot ct-gear-2", "ct-gear-slot ct-gear-3"] as const;
  const btns = labels.map((aria, idx) => {
    const b = el("button", {
      type: "button",
      className: idx === 1 ? `${slots[idx]} active` : slots[idx],
      "aria-label": aria,
      "aria-pressed": idx === 1 ? "true" : "false",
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
      const c = Math.max(0, Math.min(2, gearIdx));
      knob.setAttribute("transform", `translate(${GEAR_KNOB_X[c]} 11)`);
      btns.forEach((b, i) => {
        b.classList.toggle("active", i === c);
        setPressed(b, i === c);
      });
    },
  };
}

/* ==================== NATIVE <dialog> ABOUT MODAL ==================== */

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

function kbd(label: string): HTMLElement {
  return el("kbd", {}, [label]);
}

function createAboutDialog(
  onFirstDismiss: () => void,
  onStartDinoGame: () => void,
  onModalOpenChange: (open: boolean) => void,
  getShareUrl: () => string,
  announce: (msg: string) => void,
): {
  dialog: HTMLDialogElement;
  open: (isFirstLaunch: boolean) => void;
  toggle: () => void;
} {
  let firstLaunchPending = false;

  const closeX = el("button", { type: "submit", className: CLS_BTN_XS, "aria-label": "Close about dialog" }, [
    glyph("✕"),
  ]);
  const primaryBtn = el("button", { type: "submit", className: "ct-btn ct-btn-primary", autofocus: true }, [
    makeMonoIcon("play"),
    " Start watching",
  ]);
  const shareBtn = el("button", { type: "button", className: CLS_BTN }, [glyph("↗"), " Share"]);
  const bonusDinoBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn ct-btn-dino ct-btn-xs",
      "aria-label": "Play Chrome Dino bonus game",
    },
    [glyph("🦖"), " Play Dino"],
  );

  const dialog = el(
    "dialog",
    { className: "ct-cartridge ct-about-dialog", closedby: "any", "aria-labelledby": "ct-about-title" },
    [
      el("form", { method: "dialog", className: "ct-about-form" }, [
        el("div", { className: "ct-about-head" }, [
          el("div", { className: "ct-row-gap-8" }, [
            createDinoIcon("md"),
            el("h2", { id: "ct-about-title", className: "ct-about-title" }, ["Chromium 2026"]),
          ]),
          closeX,
        ]),
        el("div", { className: "ct-about-body" }, [
          el("p", {}, [
            "A retro racing retrospective on Chromium's 2026 feature delivery. Chromium development all happens in the open, so this takes public data from ",
            safeLink("ChromeStatus", "https://chromestatus.com/"),
            ", ",
            safeLink("blink-dev", "https://groups.google.com/a/chromium.org/g/blink-dev"),
            ", and ",
            safeLink("GitHub", "https://github.com/w3c"),
            " and turns it into a little circuit race.",
          ]),
          el("p", {}, [
            "Each car is a web feature moving through its dev stages until it ships. Watch the whole pack, or pick any car to follow its run.",
          ]),
          el("ul", { className: "ct-about-list" }, [
            el("li", {}, [
              el("span", { className: CLS_KBD_GROUP }, [kbd("1"), kbd("2"), kbd("3")]),
              el("span", {}, ["Playback speed"]),
            ]),
            el("li", {}, [el("span", { className: CLS_KBD_GROUP }, [kbd("Space")]), el("span", {}, ["Play or pause"])]),
            el("li", {}, [
              el("span", { className: CLS_KBD_GROUP }, [kbd("C")]),
              el("span", {}, ["Action Cam (drag the map or hover while paused to take over)"]),
            ]),
            el("li", {}, [
              el("span", { className: CLS_KBD_GROUP }, [kbd("M")]),
              el("span", {}, ["Mute or unmute SFX"]),
            ]),
            el("li", {}, [
              el("span", { className: CLS_KBD_GROUP }, [kbd("S")]),
              el("span", {}, ["Toggle commentary subtitles"]),
            ]),
            el("li", {}, [
              el("span", { className: CLS_KBD_GROUP }, [kbd("Esc")]),
              el("span", {}, ["Close open panels"]),
            ]),
          ]),
          el("div", { className: "ct-about-bonus" }, [
            el("span", { className: "ct-bonus-desktop" }, [
              "Bonus game: click the Dino or press ",
              kbd("↑"),
              " on the map to jump the 2026 release towers.",
            ]),
            el("span", { className: "ct-bonus-touch" }, ["Bonus game: jump the 2026 release towers as the Dino."]),
            bonusDinoBtn,
          ]),
          el("p", { className: "ct-about-foot-note" }, [
            "Source on ",
            safeLink("GitHub", SOURCE_CODE_URL),
            " · ",
            el("a", { href: "/" }, ["rowan.fyi"]),
          ]),
        ]),
        el("div", { className: "ct-about-actions" }, [primaryBtn, shareBtn]),
      ]),
    ],
  );

  const dismiss = () => {
    markAboutSeen();
    if (dialog.open) dialog.close();
  };
  wireDialogBackdropFallback(dialog, dismiss);

  bonusDinoBtn.addEventListener("click", () => {
    firstLaunchPending = false;
    dismiss();
    onStartDinoGame();
  });
  shareBtn.addEventListener("click", () => {
    void triggerShareLink(shareBtn, announce, { url: getShareUrl() });
  });
  dialog.addEventListener("close", () => {
    markAboutSeen();
    onModalOpenChange(false);
    if (firstLaunchPending) {
      firstLaunchPending = false;
      onFirstDismiss();
    }
  });

  const open = (isFirstLaunch: boolean) => {
    firstLaunchPending = isFirstLaunch;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (isFirstLaunch) {
      if (reducedMotion) primaryBtn.replaceChildren("Explore 2026");
      else primaryBtn.replaceChildren(makeMonoIcon("play"), " Start watching");
    } else {
      primaryBtn.replaceChildren("Close");
    }
    if (!dialog.open) {
      onModalOpenChange(true);
      dialog.showModal();
      primaryBtn.focus();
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

function createFinishDialog(
  onRestart: () => void,
  onModalOpenChange: (open: boolean) => void,
  getShareUrl: () => string,
  defaultRange: { start: string; end: string },
  announce: (msg: string) => void,
): {
  dialog: HTMLDialogElement;
  open: (shipped: number, releaseCount: number, startIso: string, endIso: string) => void;
} {
  const closeX = el("button", { type: "submit", className: CLS_BTN_XS, "aria-label": "Close finish dialog" }, [
    glyph("✕"),
  ]);
  const titleEl = el("h2", { id: "ct-finish-title", className: "ct-about-title" }, ["2026 Complete"]);
  const summaryEl = el("p", {}, [""]);
  const shippedVal = el("strong", {}, ["0"]);
  const releasesVal = el("strong", {}, ["0"]);
  const restartBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary" }, [glyph("↺"), " Restart"]);
  const shareBtn = el("button", { type: "button", className: CLS_BTN }, [glyph("↗"), " Share"]);
  const exploreBtn = el("button", { type: "submit", className: CLS_BTN }, ["Keep exploring"]);

  const dialog = el(
    "dialog",
    { className: "ct-cartridge ct-finish-dialog", closedby: "any", "aria-labelledby": "ct-finish-title" },
    [
      el("form", { method: "dialog", className: "ct-about-form" }, [
        el("div", { className: "ct-about-head" }, [
          el("div", { className: "ct-row-gap-8" }, [createDinoIcon("md"), titleEl]),
          closeX,
        ]),
        el("div", { className: "ct-finish-body" }, [
          summaryEl,
          el("div", { className: "ct-finish-stats" }, [
            el("div", { className: "ct-finish-stat" }, [shippedVal, el("span", {}, ["Features shipped"])]),
            el("div", { className: "ct-finish-stat" }, [releasesVal, el("span", {}, ["Chrome releases"])]),
          ]),
        ]),
        el("div", { className: "ct-about-actions" }, [restartBtn, shareBtn, exploreBtn]),
      ]),
    ],
  );

  const dismiss = () => {
    if (dialog.open) dialog.close();
  };
  wireDialogBackdropFallback(dialog, dismiss);

  let lastShippedCount = 0;
  let lastReleaseCount = 0;
  let lastStartIso = defaultRange.start;
  let lastEndIso = defaultRange.end;

  restartBtn.addEventListener("click", () => {
    dismiss();
    onRestart();
  });
  shareBtn.addEventListener("click", () => {
    const isDefault = lastStartIso === defaultRange.start && lastEndIso === defaultRange.end;
    const featStr = pluralCount(lastShippedCount, "feature", "features");
    const relStr = pluralCount(lastReleaseCount, "Chrome release", "Chrome releases");
    const shareText = isDefault
      ? `A retro racing retrospective on Chromium's 2026 feature delivery: ${featStr} across ${relStr}, pulled from ChromeStatus, blink-dev, and GitHub.`
      : `A retro racing retrospective on Chromium feature delivery (${formatNiceDate(parseMs(lastStartIso))} to ${formatNiceDate(parseMs(lastEndIso))}): ${featStr} across ${relStr}, pulled from ChromeStatus, blink-dev, and GitHub.`;
    void triggerShareLink(shareBtn, announce, { text: shareText, url: getShareUrl() });
  });
  dialog.addEventListener("close", () => {
    onModalOpenChange(false);
  });

  return {
    dialog,
    open(shipped, releaseCount, startIso, endIso) {
      lastShippedCount = shipped;
      lastReleaseCount = releaseCount;
      lastStartIso = startIso;
      lastEndIso = endIso;
      const isDefault = startIso === defaultRange.start && endIso === defaultRange.end;
      titleEl.textContent = isDefault ? "2026 Complete" : "Run Complete";
      shippedVal.textContent = String(shipped);
      releasesVal.textContent = String(releaseCount);
      summaryEl.textContent = `That wraps up Chromium from ${formatNiceDate(parseMs(startIso))} to ${formatNiceDate(parseMs(endIso))}.`;
      if (!dialog.open) {
        onModalOpenChange(true);
        dialog.showModal();
        restartBtn.focus();
      }
    },
  };
}

/* ==================== SINGLE SHIPPED / SCORE RACING DIAL ==================== */

function createRacingDial(initialLabel: string): {
  root: HTMLElement;
  set: (frac: number, valueText: string, labelText: string) => void;
} {
  const svg = svgEl("svg", {
    class: "ct-dial-svg",
    viewBox: "0 0 68 42",
    width: 68,
    height: 42,
    "aria-hidden": "true",
  });
  svg.append(
    svgEl("path", { d: "M 10 36 A 24 24 0 0 1 58 36", fill: "none", stroke: "var(--rule)", "stroke-width": 5 }),
  );
  const fillArc = svgEl("path", {
    class: "ct-dial-fill",
    d: "M 10 36 A 24 24 0 0 1 58 36",
    fill: "none",
    stroke: "var(--accent-green)",
    "stroke-width": 5,
    "stroke-dasharray": DIAL_ARC_LEN.toFixed(1),
    "stroke-dashoffset": DIAL_ARC_LEN.toFixed(1),
  });
  svg.append(fillArc);

  for (let i = 0; i <= 4; i++) {
    const a = Math.PI + (i / 4) * Math.PI;
    svg.append(
      svgEl("line", {
        x1: (34 + Math.cos(a) * 19).toFixed(1),
        y1: (36 + Math.sin(a) * 19).toFixed(1),
        x2: (34 + Math.cos(a) * 26.5).toFixed(1),
        y2: (36 + Math.sin(a) * 26.5).toFixed(1),
        stroke: "var(--border)",
        "stroke-width": 1.3,
      }),
    );
  }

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
  svg.append(needle, svgEl("circle", { cx: 34, cy: 36, r: 3.2, fill: "var(--border)" }));

  const valEl = el("div", { className: "ct-dial-val" }, ["0"]);
  const lblEl = el("div", { className: "ct-dial-lbl" }, [initialLabel]);
  const root = el("div", { className: "ct-dial" }, [svg, valEl, lblEl]);

  return {
    root,
    set(frac, valueText, labelText) {
      const c = Math.max(0, Math.min(1, frac));
      fillArc.setAttribute("stroke-dashoffset", (DIAL_ARC_LEN * (1 - c)).toFixed(1));
      needle.setAttribute("transform", `rotate(${(-90 + c * 180).toFixed(1)} 34 36)`);
      valEl.textContent = valueText;
      lblEl.textContent = labelText;
    },
  };
}

/* ==================== NATIVE <progress> QUANTIFIED LOADER ==================== */

export interface LoaderHandle {
  update: (progress: LoadProgress) => void;
  showError: (message: string) => void;
  hide: () => void;
}

export function mountQuantifiedLoader(): LoaderHandle {
  const pctEl = el("span", { className: "ct-loader-pct" }, ["0%"]);
  const progressEl = el("progress", {
    className: "ct-progress",
    max: "100",
    value: "0",
    "aria-label": "Loading Chromium 2026",
  });
  const labelEl = el("span", {}, ["Connecting…"]);
  const detailEl = el("span", {}, ["0 KB"]);

  const card = el("div", { className: "ct-cartridge ct-loader-card" }, [
    el("div", { className: "ct-loader-top" }, [
      el("div", { className: "ct-loader-brand" }, [
        createDinoIcon("lg"),
        el("h2", { className: "ct-loader-title" }, ["Chromium 2026"]),
      ]),
      pctEl,
    ]),
    progressEl,
    el("div", { className: "ct-loader-meta" }, [labelEl, detailEl]),
  ]);

  const root = el("div", { className: "ct-loader" }, [card]);
  document.body.append(root);

  return {
    update(p) {
      const clamped = Math.max(2, Math.min(100, Math.round(p.percent)));
      pctEl.textContent = `${clamped}%`;
      progressEl.value = clamped;
      labelEl.textContent = p.label;
      detailEl.textContent = p.detail;
    },
    showError(message) {
      card.classList.add("is-error");
      card.setAttribute("role", "alert");
      progressEl.hidden = true;
      pctEl.textContent = "ERR";
      labelEl.textContent = "Unable to start visualiser";
      detailEl.replaceChildren(
        `${message} Check that WebGL / hardware acceleration is enabled, or head back to `,
        el("a", { href: "/" }, ["rowan.fyi"]),
        ".",
      );
    },
    hide() {
      root.classList.add("hidden");
      root.setAttribute("inert", "");
    },
  };
}

/* ==================== SEISMOGRAPH & LIVE FEATURE DETAIL ==================== */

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
  for (const b of bins) if (b.total > maxTotal) maxTotal = b.total;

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
    ctx.fillStyle = isNight ? "#f87171" : "#b21818";
    ctx.fillRect(Math.round(expressFrac * w), 0, 2, h);
  }
}

function renderLiveDetailSection(container: HTMLElement, detail: LiveFeatureDetail): void {
  if (detail.source === "fallback") {
    container.replaceChildren(
      el("div", { className: CLS_MONO_MUTED }, [
        "Live ChromeStatus detail unavailable. Use the ChromeStatus link above.",
      ]),
    );
    return;
  }

  const parts: HTMLElement[] = [];
  if (detail.summary) parts.push(el("p", { className: "ct-live-summary" }, [detail.summary]));

  const sigNodes = (
    [
      ["Firefox", detail.signals.firefox],
      ["Safari", detail.signals.safari],
    ] as const
  )
    .filter(([, sig]) => sig !== null)
    .map(([name, sig]) =>
      sig!.url
        ? safeLink(`${name}: ${sig!.text} ↗`, sig!.url, CLS_LINK_TAG)
        : el("span", { className: CLS_LINK_TAG }, [`${name}: ${sig!.text}`]),
    )
    .filter((n): n is HTMLElement => n !== null);

  if (sigNodes.length) {
    parts.push(
      el("div", {}, [
        el("h3", { className: CLS_SECTION_LABEL }, ["Vendor Signals"]),
        el("div", { className: "ct-link-row" }, sigNodes),
      ]),
    );
  }

  const validExtra = [
    safeLink("Spec ↗", detail.specUrl, CLS_LINK_TAG),
    ...detail.explainerUrls.map((u, i) => safeLink(i === 0 ? "Explainer ↗" : `Explainer ${i + 1} ↗`, u, CLS_LINK_TAG)),
    ...detail.blinkDevUrls.map((b) => safeLink(`blink-dev (${b.stage}) ↗`, b.url, CLS_LINK_TAG)),
    safeLink("W3C TAG ↗", detail.tagReviewUrl, CLS_LINK_TAG),
    safeLink("Bug ↗", detail.bugUrl, CLS_LINK_TAG),
  ].filter((a): a is HTMLAnchorElement => a !== null);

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
          el("span", { className: "ct-act-date" }, [item.date]),
          el("span", { className: "ct-act-author" }, [item.author]),
          el("span", { className: "ct-act-text" }, [item.text]),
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
      el("div", { className: CLS_MONO_MUTED }, [
        "Live ChromeStatus detail unavailable. Use the ChromeStatus link above.",
      ]),
    );
  }
  container.replaceChildren(...parts);
}

function featureTypeBadge(ft: Feature["featureType"]): { cls: string; label: string } {
  if (ft === "deprecation") return { cls: "ct-brick-dot ct-dot-rem", label: "Removal" };
  if (ft === "existing" || ft === "psa" || ft === "enterprise")
    return { cls: "ct-brick-dot ct-dot-enh", label: "Update" };
  return { cls: "ct-brick-dot ct-dot-new", label: "New" };
}

/* ==================== NATIVE POPOVER API EXPLORE PANEL ==================== */

function buildExplorePopover(
  data: TimelineDataset,
  initialState: UrlState,
  cb: TransitShellCallbacks,
  announce: (msg: string) => void,
  onSelectFromExplore: () => void,
): {
  popover: HTMLElement;
  searchInput: HTMLInputElement;
  hide: () => void;
  setSearchable: (features: readonly Feature[]) => void;
  setStations: (stations: readonly MilestoneStation[]) => void;
  syncActiveLens: (val: string) => void;
  syncDateInputs: (start: string, end: string) => void;
  dispose: () => void;
} {
  let searchable: readonly Feature[] = data.features;
  let activeCat = initialState.category || "all";
  let searchAnnounceTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleSearchAnnounce = (msg: string) => {
    if (searchAnnounceTimer) clearTimeout(searchAnnounceTimer);
    searchAnnounceTimer = setTimeout(() => {
      searchAnnounceTimer = null;
      announce(msg);
    }, 300);
  };

  const hide = () => {
    if (popover.matches(":popover-open")) popover.hidePopover();
  };

  const searchInput = el("input", {
    type: "search",
    className: "ct-field",
    placeholder: "Search Chrome & Blink features…",
    autocomplete: "off",
    "aria-label": "Search features",
  });
  const searchList = el("ul", { className: "ct-search-results" });

  const renderSearch = () => {
    const q = searchInput.value.trim().toLowerCase();
    if (!q) {
      searchList.classList.remove("open");
      return;
    }
    const hits: Feature[] = [];
    for (const f of searchable) {
      const mText = f.shippedMilestone ?? f.targetMilestone ?? "";
      if (`${f.name} ${f.category} M${mText}`.toLowerCase().includes(q)) {
        hits.push(f);
        if (hits.length >= 40) break;
      }
    }
    if (!hits.length) {
      searchList.replaceChildren(el("li", { className: "ct-search-empty ct-mono-muted" }, ["No matching features"]));
      scheduleSearchAnnounce("No matching features");
    } else {
      searchList.replaceChildren(
        ...hits.map((f) => {
          let mLabel: string;
          if (f.shippedDate && f.shippedMilestone) mLabel = `M${f.shippedMilestone}`;
          else if (f.targetMilestone) mLabel = `Target M${f.targetMilestone}`;
          else mLabel = STAGE_LINES[f.currentStage].short;
          const btn = el("button", { type: "button", className: "ct-search-item" }, [
            el("span", { className: "ct-search-title" }, [f.name]),
            el("span", { className: "ct-search-meta" }, [
              el("strong", {}, [mLabel]),
              el("span", {}, [f.shippedDate ? `Shipped ${f.shippedDate}` : `Active · ${f.firstDate}`]),
              el("span", {}, [f.category]),
            ]),
          ]);
          btn.addEventListener("click", () => {
            searchList.classList.remove("open");
            searchInput.value = "";
            onSelectFromExplore();
            hide();
            cb.onSelectFeature(f, true);
          });
          return el("li", {}, [btn]);
        }),
      );
      const countMsg =
        hits.length >= 40
          ? "Showing first 40 matching features"
          : `${pluralCount(hits.length, "matching feature", "matching features")}`;
      scheduleSearchAnnounce(countMsg);
    }
    searchList.classList.add("open");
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
      const b = el("button", { type: "button", className: "ct-pill", "aria-pressed": "false" }, [lens.label]);
      lensBtns.set(lens.id, b);
      b.addEventListener("click", () => {
        activeCat = lens.id;
        syncActiveLens(lens.id);
        cb.onCategoryChange(lens.id);
      });
      return b;
    }),
  );

  // Keyboard-accessible Milestones section (solves WCAG 2.1.1 canvas-only tower reachability!)
  const milestoneGrid = el("div", { className: "ct-milestone-grid" });
  const setStations = (stations: readonly MilestoneStation[]) => {
    milestoneGrid.replaceChildren(
      ...stations.map((st) => {
        const b = el(
          "button",
          {
            type: "button",
            className: "ct-pill ct-pill-ms",
            "aria-label": `Chrome M${st.milestone.mstone}, ${st.shippedFeatures.length} shipped`,
          },
          [`M${st.milestone.mstone} (${st.shippedFeatures.length})`],
        );
        b.addEventListener("click", () => {
          onSelectFromExplore();
          hide();
          cb.onSelectStation(st, true);
        });
        return b;
      }),
    );
  };

  const startEl = el("input", {
    type: "date",
    value: initialState.start,
    min: MIN_RANGE_DATE,
    max: MAX_RANGE_DATE,
    "aria-label": "Start date",
  });
  const endEl = el("input", {
    type: "date",
    value: initialState.end,
    min: MIN_RANGE_DATE,
    max: MAX_RANGE_DATE,
    "aria-label": "End date",
  });
  const resetDatesBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN_XS,
      "aria-label": "Reset date range to full 2026 year",
      title: "Reset to 2026",
    },
    ["2026"],
  );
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

  const catEl = el("select", { className: "ct-field", "aria-label": "Filter by Blink area" }, [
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
      const on = id === val;
      btn.classList.toggle("active", on);
      setPressed(btn, on);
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

  const popover = el(
    "div",
    {
      id: "ct-explore-popover",
      className: "ct-cartridge ct-explore-popover",
      role: "dialog",
      popover: "auto",
      "aria-label": "Explore, search, and filter",
    },
    [
      el("search", { className: "ct-search-wrap" }, [searchInput, searchList]),
      el("section", {}, [el("h2", { className: CLS_SECTION_LABEL }, ["Story Lenses"]), lensRow, lensBlurb]),
      el("section", {}, [el("h2", { className: CLS_SECTION_LABEL }, ["Releases"]), milestoneGrid]),
      el("section", {}, [
        el("h2", { className: CLS_SECTION_LABEL }, ["Date Range"]),
        el("div", { className: "ct-row-gap-6 ct-date-row" }, [
          el("div", { className: "ct-date-pair" }, [startEl, el("span", { "aria-hidden": "true" }, ["→"]), endEl]),
          resetDatesBtn,
        ]),
      ]),
      el("details", { className: "ct-details" }, [
        el("summary", { className: "ct-details-summary" }, ["Filter by Blink area"]),
        el("div", { className: "ct-pad-t6" }, [catEl]),
      ]),
    ],
  );

  return {
    popover,
    searchInput,
    hide,
    setSearchable(f) {
      searchable = f;
    },
    setStations,
    syncActiveLens,
    syncDateInputs(start, end) {
      startEl.value = start;
      endEl.value = end;
    },
    dispose() {
      if (searchAnnounceTimer) clearTimeout(searchAnnounceTimer);
    },
  };
}

/* ==================== PUBLIC SHELL API ==================== */

export interface TransitShellCallbacks {
  onRangeChange: (start: string, end: string) => void;
  onCategoryChange: (category: string) => void;
  onGearChange: (gearIdx: number) => void;
  onSelectFeature: (feature: Feature, fromKeyboard?: boolean) => void;
  onSelectStation: (station: MilestoneStation, fromKeyboard?: boolean) => void;
  onReplayFeature: (feature: Feature) => void;
  onHoverFeaturePreview: (feature: Feature | null) => void;
  onClearSelection: () => void;
  onThemeToggle: (isNight: boolean) => void;
  onViewModeToggle: (flat: boolean) => void;
  onActionCamToggle: (active: boolean) => void;
  onDrawerMinimiseChange: (minimised: boolean) => void;
  onAboutFirstDismiss: () => void;
  onRestartTimeline: () => void;
  onModalOpenChange: (open: boolean) => void;
  onStartDinoGame: () => void;
  onDinoRetry: () => void;
  onDinoExit: () => void;
  onMuteToggle: (muted: boolean) => void;
  onSubtitlesToggle: (enabled: boolean) => void;
}

export type StartLightsPhase = "off" | "red1" | "red2" | "red3" | "go";

export interface TransitShellHandle {
  playBtn: HTMLButtonElement;
  restartBtn: HTMLButtonElement;
  scrubber: HTMLInputElement;
  announce: (msg: string) => void;
  setPlayingUi: (playing: boolean) => void;
  setScrubberState: (frac: number, dateText: string, ariaValueText: string) => void;
  setActiveGear: (gearIdx: number) => void;
  setActionCamActive: (active: boolean) => void;
  setViewModeUi: (flat: boolean) => void;
  setNightUi: (isNight: boolean) => void;
  setMutedUi: (muted: boolean) => void;
  setSubtitlesUi: (enabled: boolean) => void;
  setCommentary: (cue: CommentaryCue | null) => void;
  setStartLights: (phase: StartLightsPhase) => void;
  openAbout: (isFirstLaunch?: boolean) => void;
  openFinishModal: (shipped: number, releaseCount: number, startIso: string, endIso: string) => void;
  isAnyModalOpen: () => boolean;
  isExploreOpen: () => boolean;
  isDrawerOpenOrMinimised: () => boolean;
  isDrawerMinimised: () => boolean;
  syncRange: (start: string, end: string) => void;
  setHudStats: (shipped: number, totalShippedInRange: number, mstoneLabel: string, monthLabel: string) => void;
  setSeismograph: (bins: readonly ActivityBin[], expressFrac: number | null, isNight: boolean) => void;
  setStageCounts: (counts: Record<StageKey, number>, peaks: Record<StageKey, number>) => void;
  setFeaturesForSearch: (features: readonly Feature[]) => void;
  setStationsForExplore: (stations: readonly MilestoneStation[]) => void;
  showTooltip: (feature: Feature, clientX: number, clientY: number) => void;
  showDinoHintTooltip: (clientX: number, clientY: number) => void;
  hideTooltip: (immediate?: boolean) => void;
  openFeatureSheet: (feature: Feature | null, moveFocus?: boolean) => void;
  openStationBoard: (station: MilestoneStation, moveFocus?: boolean) => void;
  closeDrawer: (restoreFocus?: boolean) => void;
  updateDinoGameHud: (snap: DinoGameSnapshot, justHitTurbo?: boolean, justCompletedLap?: boolean) => void;
  dispose: () => void;
}

export function createTransitShell(
  data: TimelineDataset,
  initialState: UrlState,
  initialNight: boolean,
  initialMuted: boolean,
  initialSubtitles: boolean,
  cb: TransitShellCallbacks,
): TransitShellHandle {
  let isNight = initialNight;
  let isMuted = initialMuted;
  let subtitlesEnabled = initialSubtitles;
  let currentStart = initialState.start;
  let currentEnd = initialState.end;
  let lastHitFeature: Feature | null = null;
  let lastSnap: DinoGameSnapshot | null = null;
  let lastTriggerEl: HTMLElement | null = null;
  let drawerMinimised = false;
  let announceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPlayingUi: boolean | null = null;

  const getCleanShareUrl = (featureId?: number | null) =>
    buildCleanShareUrl(
      window.location.origin,
      window.location.pathname,
      currentStart,
      currentEnd,
      data.defaultRange.start,
      data.defaultRange.end,
      featureId,
    );

  const shellCb: TransitShellCallbacks = {
    ...cb,
    onRangeChange: (start, end) => {
      currentStart = start;
      currentEnd = end;
      cb.onRangeChange(start, end);
    },
  };

  const liveRegion = el("div", {
    className: "ct-sr-only",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
  });
  const announce = (msg: string) => {
    if (announceTimer) clearTimeout(announceTimer);
    liveRegion.textContent = "";
    announceTimer = setTimeout(() => {
      announceTimer = null;
      liveRegion.textContent = msg;
    }, 40);
  };

  /* ---- 1. TOP BAR (<header> + <nav>, prepended before <main> for logical Tab order) ---- */
  const brandBtn = el(
    "a",
    { className: "ct-brand", href: "/made/chromium-timeline/", "aria-label": "Chromium 2026 home" },
    [createDinoIcon("sm"), el("span", { className: "ct-brand-text" }, ["CHROMIUM 2026"])],
  );
  const actionCamBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      "aria-pressed": "false",
      "aria-label": "Action Cam",
      title: "Toggle Action Cam following the cars (C)",
    },
    [makeMonoIcon("cam", "ct-btn-icon"), " Cam"],
  );
  const exploreBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      popovertarget: "ct-explore-popover",
      "aria-controls": "ct-explore-popover",
      "aria-expanded": "false",
    },
    [makeMonoIcon("search", "ct-btn-icon"), " Explore"],
  );
  const viewBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      "aria-label": initialState.view === "flat" ? "Switch to 3D Mode 7 view" : "Switch to 2D flat view",
      title: "Toggle Mode 7 3D / Flat 2D",
    },
    [initialState.view === "flat" ? "3D" : "2D"],
  );
  const themeBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      "aria-pressed": isNight ? "true" : "false",
      "aria-label": "Night mode",
      title: "Toggle Dark World Night Mode",
    },
    [glyph(isNight ? "☀" : "☾")],
  );
  const muteBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      "aria-pressed": isMuted ? "true" : "false",
      "aria-label": "Mute sound effects",
      title: "Toggle sound effects (M)",
    },
    [glyph(isMuted ? "🔇" : "🔊")],
  );
  const subtitlesBtn = el(
    "button",
    {
      type: "button",
      className: subtitlesEnabled ? `${CLS_BTN} active` : CLS_BTN,
      "aria-pressed": subtitlesEnabled ? "true" : "false",
      "aria-label": "Commentary subtitles (CC)",
      title: "Toggle race commentary subtitles (S)",
    },
    ["CC"],
  );
  const aboutBtn = el(
    "button",
    {
      type: "button",
      className: CLS_BTN,
      "aria-haspopup": "dialog",
      "aria-label": "About Chromium 2026",
      title: "About Chromium 2026",
    },
    [glyph("?")],
  );

  const explore = buildExplorePopover(data, initialState, shellCb, announce, () => {
    lastTriggerEl = exploreBtn;
  });
  explore.popover.addEventListener("toggle", (ev) => {
    const isOpen = (ev as ToggleEvent).newState === "open";
    exploreBtn.classList.toggle("active", isOpen);
    exploreBtn.setAttribute("aria-expanded", String(isOpen));
    if (isOpen) explore.searchInput.focus();
  });

  const about = createAboutDialog(
    cb.onAboutFirstDismiss,
    cb.onStartDinoGame,
    cb.onModalOpenChange,
    () => getCleanShareUrl(),
    announce,
  );
  const finishDialog = createFinishDialog(
    cb.onRestartTimeline,
    cb.onModalOpenChange,
    () => getCleanShareUrl(),
    data.defaultRange,
    announce,
  );

  const floatTL = el("nav", { className: "ct-float-tl", "aria-label": "Timeline controls" }, [
    el("div", { className: "ct-cartridge ct-tl-bar" }, [
      brandBtn,
      actionCamBtn,
      exploreBtn,
      el("span", { className: "ct-sep ct-hide-sm", "aria-hidden": "true" }),
      viewBtn,
      themeBtn,
      muteBtn,
      subtitlesBtn,
      aboutBtn,
    ]),
  ]);

  /* ---- 2. DINO HUD ---- */
  const defaultDinoPrompt = () =>
    window.matchMedia("(pointer: coarse)").matches || window.innerWidth <= 780
      ? "★ TAP: JUMP · HOLD: HIGH"
      : "★ SPACE / ↑: JUMP · TAP: SHORT-HOP · ↓: FAST-FALL";
  const dinoInlineScore = el("span", { className: "ct-dino-score-inline" }, ["00000 · L1"]);
  const dinoStatusText = el("span", {}, [defaultDinoPrompt()]);
  const dinoMuteBtn = el(
    "button",
    {
      type: "button",
      className: isMuted ? `${CLS_BTN_XS} active` : CLS_BTN_XS,
      "aria-pressed": isMuted ? "true" : "false",
      "aria-label": "Mute SFX",
    },
    [glyph(isMuted ? "✕" : "♪"), " SFX"],
  );
  const dinoExitBtn = el("button", { type: "button", className: CLS_BTN_XS }, ["Exit"]);
  const dinoHud = el("div", { className: "ct-cartridge ct-dino-hud" }, [
    dinoInlineScore,
    dinoStatusText,
    dinoMuteBtn,
    dinoExitBtn,
  ]);

  /* ---- 3. TOP-RIGHT SHIPPED GAUGE ---- */
  const hudTitle = el("div", { className: "ct-dash-header" }, ["M144 · JAN 2026"]);
  const shippedDial = createRacingDial("SHIPPED");
  const hudBox = el("div", { className: "ct-cartridge ct-hud", "aria-live": "off" }, [hudTitle, shippedDial.root]);

  /* ---- 4. NATIVE <dialog> DINO GAME OVER MODAL ---- */
  const gameOverTitle = el("h2", { id: "ct-gameover-title", className: "ct-gameover-title", tabindex: "-1" }, [
    "GAME OVER",
  ]);
  const gameOverDetail = el("p", { id: "ct-gameover-detail", className: "ct-gameover-detail" }, [""]);
  const retryBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary" }, [
    glyph("↺"),
    " Retry ",
    kbd("R"),
  ]);
  const inspectBonkBtn = el("button", { type: "button", className: CLS_BTN }, [
    makeMonoIcon("search"),
    " Inspect Feature",
  ]);
  const shareScoreBtn = el("button", { type: "button", className: CLS_BTN }, [glyph("↗"), " Share Score"]);
  const exitModalBtn = el("button", { type: "button", className: CLS_BTN }, ["Resume"]);
  const gameOverDialog = el(
    "dialog",
    {
      className: "ct-cartridge ct-gameover-card",
      "aria-labelledby": "ct-gameover-title",
      "aria-describedby": "ct-gameover-detail",
    },
    [
      gameOverTitle,
      gameOverDetail,
      el("div", { className: "ct-gameover-actions" }, [retryBtn, inspectBonkBtn, shareScoreBtn, exitModalBtn]),
    ],
  );
  gameOverDialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    cb.onDinoExit();
  });

  /* ---- 5. DETAIL DRAWER, MINIMISED BAR & HOVER TOOLTIP ---- */
  const drawer = el("aside", {
    className: "ct-cartridge ct-drawer hidden",
    inert: true,
    "aria-label": "Feature and release details",
  });
  const miniTitleBtn = el("button", { type: "button", className: "ct-mini-title" }, [""]);
  const miniExpandBtn = el("button", { type: "button", className: CLS_BTN_XS, "aria-label": "Show details panel" }, [
    glyph("▲"),
    " Details",
  ]);
  const miniCloseBtn = el(
    "button",
    { type: "button", className: CLS_BTN_XS, "aria-label": "Close and clear selection" },
    [glyph("✕")],
  );
  const miniBar = el(
    "div",
    { className: "ct-cartridge ct-mini-bar hidden", role: "region", "aria-label": "Minimised selection", inert: true },
    [miniTitleBtn, miniExpandBtn, miniCloseBtn],
  );
  const tooltip = el("div", { className: "ct-cartridge ct-tooltip" });

  /* ---- 6. BOTTOM TRANSPORT DOCK ---- */
  const playBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary", "aria-label": "Pause timeline" }, [
    makeMonoIcon("pause"),
  ]);
  const restartBtn = el(
    "button",
    { type: "button", className: CLS_BTN, "aria-label": "Restart timeline", title: "Restart timeline" },
    [glyph("↺")],
  );
  const gearShift = createGearShiftWidget((idx) => {
    cb.onGearChange(idx);
    announce(`Playback speed set to gear ${idx + 1}`);
  });
  const seismoCanvas = el("canvas", { className: "ct-seismo", "aria-hidden": "true" });
  const scrubber = el("input", {
    type: "range",
    className: "ct-scrubber",
    id: "ct-scrubber",
    min: "0",
    max: "1000",
    step: "3",
    value: "0",
    "aria-label": "Timeline scrubber",
    "aria-valuetext": "1 Jan 2026",
  });
  const scrubberWrap = el("div", { className: "ct-scrubber-wrap" }, [seismoCanvas, scrubber]);
  const playheadReadout = el("span", { className: "ct-playhead-readout", "aria-hidden": "true" }, ["1 Jan 2026"]);

  const stageGaugeEls = new Map<StageKey, { item: HTMLElement; val: HTMLElement; fill: HTMLElement }>();
  const legendItems: HTMLElement[] = [
    ...STAGE_ORDER.map((k) => {
      const cntEl = el("strong", { className: "ct-pwr-val" }, ["0"]);
      const fillEl = el("span", { className: `ct-pwr-fill ct-stage-bg-${k}` });
      const item = el("span", { className: "ct-pwr-item", title: STAGE_LINES[k].label }, [
        el("span", { className: "ct-pwr-lbl ct-lbl-full" }, [STAGE_LINES[k].short]),
        el("span", { className: "ct-pwr-lbl ct-lbl-compact", "aria-hidden": "true" }, [STAGE_LINES[k].compact]),
        el("span", { className: "ct-pwr-track" }, [fillEl]),
        cntEl,
      ]);
      stageGaugeEls.set(k, { item, val: cntEl, fill: fillEl });
      return item;
    }),
    el("span", { className: "ct-legend-sep ct-hide-sm", "aria-hidden": "true" }, ["|"]),
    el("span", { className: "ct-legend-item ct-hide-sm", title: "Brick colours on milestone towers" }, [
      el("span", { className: "ct-brick-swatch ct-dot-new" }),
      "New",
      el("span", { className: "ct-brick-swatch ct-dot-enh" }),
      "Upd",
      el("span", { className: "ct-brick-swatch ct-brick-removal" }),
      "Rem",
    ]),
  ];

  const footerLinks = el("div", { className: "ct-footer-links" }, [
    el("a", { href: "/" }, ["rowan.fyi"]),
    safeLink("Bluesky", "https://bsky.app/profile/rowan.fyi"),
    safeLink("Mastodon", "https://mastodon.social/@rowan_m"),
    safeLink("Code", SOURCE_CODE_URL),
  ]);

  const dock = el(
    "section",
    { className: "ct-cartridge ct-dock", "aria-label": "Timeline playback and stage counts" },
    [
      el("div", { className: "ct-playback-row" }, [playBtn, gearShift.root, restartBtn, scrubberWrap, playheadReadout]),
      el("div", { className: "ct-legend-row" }, [
        el("div", { className: "ct-legend-items" }, legendItems),
        footerLinks,
      ]),
    ],
  );

  const topHudRow = el("header", { className: "ct-top-hud-row" }, [
    floatTL,
    el("div", { className: "ct-top-center" }, [dinoHud]),
    hudBox,
  ]);

  // Prepend <header> before <main> so keyboard Tab order matches top-to-bottom visual hierarchy!
  document.body.prepend(liveRegion, topHudRow);
  const startLamps = [
    el("span", { className: "ct-lamp", "aria-hidden": "true" }),
    el("span", { className: "ct-lamp", "aria-hidden": "true" }),
    el("span", { className: "ct-lamp", "aria-hidden": "true" }),
  ];
  const startLightsLabel = el("span", { className: "ct-lights-label" }, [""]);
  const startLightsGantry = el(
    "div",
    { className: "ct-start-lights", role: "status", "aria-live": "polite", "aria-atomic": "true" },
    [el("div", { className: "ct-lights-row" }, startLamps), startLightsLabel],
  );

  const subtitleBadge = el("span", { className: "ct-sub-badge" }, ["LIVE"]);
  const subtitleText = el("span", { className: "ct-sub-text" }, [""]);
  const subtitleBar = el(
    "div",
    {
      className: "ct-subtitles hidden",
      role: "region",
      "aria-label": "Race commentary subtitles",
      "aria-live": "off",
    },
    [subtitleBadge, subtitleText],
  );
  let lastCueRef: CommentaryCue | null = null;
  let currentCue: CommentaryCue | null = null;

  document.body.append(
    explore.popover,
    startLightsGantry,
    subtitleBar,
    dock,
    drawer,
    miniBar,
    tooltip,
    gameOverDialog,
    about.dialog,
    finishDialog.dialog,
  );

  /* ---- WIRING ---- */
  let flatMode = initialState.view === "flat";
  let actionCamActive = false;

  const setActionCamActive = (active: boolean) => {
    actionCamActive = active;
    actionCamBtn.classList.toggle("active", active);
    setPressed(actionCamBtn, active);
  };

  const setViewModeUi = (flat: boolean) => {
    flatMode = flat;
    viewBtn.textContent = flatMode ? "3D" : "2D";
    setAriaLabel(viewBtn, flatMode ? "Switch to 3D Mode 7 view" : "Switch to 2D flat view");
  };

  const setStartLights = (phase: StartLightsPhase) => {
    if (phase === "off") {
      startLightsGantry.classList.remove("visible");
      for (const lamp of startLamps) lamp.className = "ct-lamp";
      startLightsLabel.textContent = "";
      startLightsLabel.classList.remove("go");
      return;
    }
    startLightsGantry.classList.add("visible");
    if (phase === "go") {
      for (const lamp of startLamps) lamp.className = "ct-lamp green";
      startLightsLabel.textContent = "GO!";
      startLightsLabel.classList.add("go");
      return;
    }
    let litCount = 3;
    if (phase === "red1") litCount = 1;
    else if (phase === "red2") litCount = 2;
    startLamps.forEach((lamp, i) => {
      lamp.className = i < litCount ? "ct-lamp red" : "ct-lamp";
    });
    startLightsLabel.classList.remove("go");
    startLightsLabel.textContent = String(4 - litCount);
  };

  const setNightUi = (night: boolean) => {
    isNight = night;
    themeBtn.replaceChildren(glyph(night ? "☀" : "☾"));
    setPressed(themeBtn, night);
  };

  const setMutedUi = (muted: boolean) => {
    isMuted = muted;
    muteBtn.replaceChildren(glyph(muted ? "🔇" : "🔊"));
    setPressed(muteBtn, muted);
    dinoMuteBtn.replaceChildren(glyph(muted ? "✕" : "♪"), " SFX");
    dinoMuteBtn.classList.toggle("active", muted);
    setPressed(dinoMuteBtn, muted);
  };

  const syncSubtitleVisibility = () => {
    subtitleBar.classList.toggle("hidden", !(subtitlesEnabled && currentCue !== null));
  };

  const setSubtitlesUi = (enabled: boolean) => {
    subtitlesEnabled = enabled;
    subtitlesBtn.classList.toggle("active", enabled);
    setPressed(subtitlesBtn, enabled);
    syncSubtitleVisibility();
  };

  const setCommentary = (cue: CommentaryCue | null) => {
    currentCue = cue;
    if (!cue) {
      lastCueRef = null;
      syncSubtitleVisibility();
      return;
    }
    if (cue !== lastCueRef || cue.text !== subtitleText.textContent || cue.badge !== subtitleBadge.textContent) {
      lastCueRef = cue;
      subtitleBadge.textContent = cue.badge;
      subtitleBadge.className = cue.accent ? `ct-sub-badge ${cue.accent}` : "ct-sub-badge";
      subtitleText.replaceChildren(
        ...cue.segments.map((seg) =>
          seg.isFeature ? el("span", { className: "ct-sub-feat" }, [seg.text]) : document.createTextNode(seg.text),
        ),
      );
    }
    syncSubtitleVisibility();
  };

  const handleMuteClick = () => {
    setMutedUi(!isMuted);
    cb.onMuteToggle(isMuted);
    announce(isMuted ? "Sound effects muted" : "Sound effects enabled");
  };

  subtitlesBtn.addEventListener("click", () => {
    setSubtitlesUi(!subtitlesEnabled);
    cb.onSubtitlesToggle(subtitlesEnabled);
    announce(subtitlesEnabled ? "Commentary subtitles enabled" : "Commentary subtitles hidden");
  });

  actionCamBtn.addEventListener("click", () => {
    setActionCamActive(!actionCamActive);
    cb.onActionCamToggle(actionCamActive);
    announce(actionCamActive ? "Action Cam enabled" : "Action Cam disabled");
  });
  viewBtn.addEventListener("click", () => {
    setViewModeUi(!flatMode);
    cb.onViewModeToggle(flatMode);
  });
  themeBtn.addEventListener("click", () => {
    setNightUi(!isNight);
    cb.onThemeToggle(isNight);
  });
  muteBtn.addEventListener("click", handleMuteClick);
  aboutBtn.addEventListener("click", () => {
    explore.hide();
    about.toggle();
  });
  dinoExitBtn.addEventListener("click", () => cb.onDinoExit());
  dinoMuteBtn.addEventListener("click", handleMuteClick);

  retryBtn.addEventListener("click", () => cb.onDinoRetry());
  exitModalBtn.addEventListener("click", () => cb.onDinoExit());
  inspectBonkBtn.addEventListener("click", () => {
    if (!lastHitFeature) return;
    const f = lastHitFeature;
    cb.onDinoExit();
    cb.onSelectFeature(f, true);
  });
  shareScoreBtn.addEventListener("click", () => {
    if (!lastSnap) return;
    const lapsLabel = pluralCount(lastSnap.lap, "lap", "laps");
    const st = lastSnap.hitStation;
    let crashedText = "finishing the circuit";
    if (st) {
      const feat = st.headlineFeature ? ` (${st.headlineFeature.name})` : "";
      crashedText = `crashing into Chrome M${st.mstone}${feat}`;
    }
    const text = `🦖 Scored ${lastSnap.score} over ${lapsLabel} in the Chromium 2026 Dino bonus game before ${crashedText}.`;
    void triggerShareLink(shareScoreBtn, announce, {
      title: "Chromium 2026 Dino Score",
      text,
      url: getCleanShareUrl(),
      doneLabel: "✓ Score Copied!",
    });
  });

  /* ---- DRAWER & MINIMISED BAR WITH FOCUS MANAGEMENT ---- */
  const hideMiniBar = () => {
    drawerMinimised = false;
    miniBar.classList.add("hidden");
    miniBar.setAttribute("inert", "");
  };

  const minimiseDrawer = (title: string) => {
    drawerMinimised = true;
    drawer.classList.add("hidden");
    drawer.setAttribute("inert", "");
    miniTitleBtn.textContent = title;
    miniBar.removeAttribute("inert");
    miniBar.classList.remove("hidden");
    cb.onDrawerMinimiseChange(true);
    miniExpandBtn.focus();
  };

  const restoreDrawer = () => {
    hideMiniBar();
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
    cb.onDrawerMinimiseChange(false);
    (drawer.querySelector("h2") as HTMLElement | null)?.focus();
  };

  const closeDrawer = (restoreFocus = false) => {
    hideMiniBar();
    drawer.classList.add("hidden");
    drawer.setAttribute("inert", "");
    cb.onClearSelection();
    if (restoreFocus && lastTriggerEl?.isConnected) {
      lastTriggerEl.focus();
    }
    lastTriggerEl = null;
  };

  miniExpandBtn.addEventListener("click", restoreDrawer);
  miniTitleBtn.addEventListener("click", restoreDrawer);
  miniCloseBtn.addEventListener("click", () => closeDrawer(true));

  /* ---- HOVER TOOLTIP (COMPOSITOR-ONLY `translate`) ---- */
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipHover = false;
  let ttW = 240;
  let ttH = 90;
  tooltip.addEventListener("pointerenter", () => {
    tooltipHover = true;
    if (hideTimer) clearTimeout(hideTimer);
  });
  tooltip.addEventListener("pointerleave", () => {
    tooltipHover = false;
    tooltip.classList.remove("visible");
  });

  const placeTooltip = (clientX: number, clientY: number) => {
    let x = clientX + 14;
    let y = clientY + 14;
    if (x + ttW + 12 > window.innerWidth) x = Math.max(12, clientX - ttW - 14);
    if (y + ttH + 80 > window.innerHeight) y = Math.max(58, clientY - ttH - 14);
    tooltip.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  };

  const showTooltip = (feature: Feature, clientX: number, clientY: number) => {
    if (hideTimer) clearTimeout(hideTimer);
    const launchStr = feature.shippedDate
      ? `Shipped M${feature.shippedMilestone} (${feature.shippedDate})`
      : STAGE_LINES[feature.currentStage].label;
    const links = [
      safeLink("ChromeStatus ↗", feature.chromestatusUrl),
      safeLink("blink-dev ↗", feature.blinkDevUrl),
      safeLink("GitHub ↗", feature.githubUrl),
    ].filter((a): a is HTMLAnchorElement => a !== null);

    tooltip.replaceChildren(
      el("div", { className: "ct-tt-title" }, [feature.name]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", {}, [`Start ${feature.firstDate}`]),
        el("span", { "aria-hidden": "true" }, ["→"]),
        el("strong", {}, [launchStr]),
      ]),
      el("div", { className: "ct-tt-meta" }, [
        el("span", {}, [`${feature.counts.lgtms} LGTM`]),
        el("span", {}, [`${feature.counts.blinkDevReplies} blink-dev`]),
        el("span", {}, [`${feature.counts.githubTotal} GH`]),
      ]),
      el("div", { className: "ct-tt-links" }, links),
    );
    tooltip.classList.add("visible");
    const r = tooltip.getBoundingClientRect();
    ttW = r.width || 240;
    ttH = r.height || 90;
    placeTooltip(clientX, clientY);
  };

  const showDinoHintTooltip = (clientX: number, clientY: number) => {
    if (hideTimer) clearTimeout(hideTimer);
    tooltip.replaceChildren(
      el("div", { className: "ct-tt-title" }, ["Chrome Dino"]),
      el("div", { className: "ct-tt-meta" }, ["Click or press ↑ to leap the 2026 release towers!"]),
    );
    tooltip.classList.add("visible");
    const r = tooltip.getBoundingClientRect();
    ttW = r.width || 220;
    ttH = r.height || 64;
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

  /* ---- FEATURE SHEET & STATION BOARD ---- */
  const openFeatureSheet = (feature: Feature | null, moveFocus = false) => {
    if (!feature) {
      hideMiniBar();
      drawer.classList.add("hidden");
      drawer.setAttribute("inert", "");
      return;
    }
    if (document.activeElement instanceof HTMLElement && !drawer.contains(document.activeElement)) {
      lastTriggerEl = document.activeElement;
    }

    const minBtn = el(
      "button",
      { type: "button", className: CLS_BTN_XS, "aria-label": "Minimise details panel", title: "Minimise panel" },
      [glyph("−")],
    );
    minBtn.addEventListener("click", () => minimiseDrawer(feature.name));
    const closeBtn = el(
      "button",
      { type: "button", className: CLS_BTN_XS, "aria-label": "Close and clear selection" },
      [glyph("✕")],
    );
    closeBtn.addEventListener("click", () => closeDrawer(true));

    let statusLine: string;
    if (feature.shippedDate && feature.shippedMilestone) {
      statusLine = `Chrome M${feature.shippedMilestone} · ${feature.shippedDate}`;
    } else if (feature.targetMilestone) {
      statusLine = `Target M${feature.targetMilestone} · ${STAGE_LINES[feature.currentStage].label}`;
    } else {
      statusLine = `Active · ${STAGE_LINES[feature.currentStage].label}`;
    }
    const verdict = computeFeatureVerdict(feature);
    const replayBtn = el("button", { type: "button", className: "ct-btn ct-btn-primary ct-btn-xs" }, [
      makeMonoIcon("play"),
      " Replay Journey",
    ]);
    replayBtn.addEventListener("click", () => cb.onReplayFeature(feature));
    const copyLinkBtn = el("button", { type: "button", className: CLS_BTN_XS }, [glyph("↗"), " Share"]);
    copyLinkBtn.addEventListener("click", () => {
      void triggerShareLink(copyLinkBtn, announce, {
        text: `Watch ${feature.name} race from prototype to shipping in this retro racing retrospective on Chromium's 2026 feature delivery.`,
        url: getCleanShareUrl(feature.id),
      });
    });

    const heading = el("h2", { className: "ct-drawer-title", tabindex: "-1" }, [feature.name]);
    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", { className: "ct-min-w0" }, [
        el("div", { className: "ct-drawer-kicker" }, [`${feature.category} · ${statusLine}`]),
        heading,
      ]),
      el("div", { className: "ct-drawer-head-btns" }, [minBtn, closeBtn]),
    ]);

    const stats: readonly [string, number][] = [
      ["LGTM", feature.counts.lgtms],
      ["blink", feature.counts.blinkDevReplies],
      ["GitHub", feature.counts.githubTotal],
      ["Gates", feature.counts.gateReviews],
    ];
    const statGrid = el(
      "div",
      { className: "ct-stat-grid" },
      stats.map(([lbl, val]) =>
        el("div", { className: "ct-stat-box" }, [
          el("div", { className: "ct-stat-val" }, [String(val)]),
          el("div", { className: "ct-stat-lbl" }, [lbl]),
        ]),
      ),
    );

    const stopsList = el(
      "div",
      { className: "ct-route-stops" },
      feature.stages.map((s) => {
        const line = STAGE_LINES[s.stage];
        const mTag = s.milestone ? ` (M${s.milestone})` : "";
        return el("div", { className: `ct-route-stop ct-stop-${s.stage}` }, [
          el("strong", {}, [`${line.label}${mTag}`]),
          el("span", { className: CLS_MONO_MUTED }, [s.date]),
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

    const liveBox = el("div", { className: "ct-live-box" }, [
      el("div", { className: CLS_MONO_MUTED }, ["Fetching live ChromeStatus details…"]),
    ]);

    const body = el("div", { className: "ct-drawer-body" }, [
      el("div", { className: `ct-verdict ct-verdict-${verdict.tone}` }, [verdict.label]),
      el("div", { className: "ct-row-gap-6" }, [replayBtn, copyLinkBtn]),
      statGrid,
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Lifecycle"]), stopsList]),
      el("div", {}, [el("h3", { className: CLS_SECTION_LABEL }, ["Links"]), primaryLinks]),
      liveBox,
    ]);

    hideMiniBar();
    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
    if (moveFocus) heading.focus();

    const requestedId = feature.id;
    drawer.dataset.activeFid = String(requestedId);
    void loadLiveFeatureDetail(feature).then((detail) => {
      if (drawer.dataset.activeFid !== String(requestedId)) return;
      renderLiveDetailSection(liveBox, detail);
    });
  };

  const openStationBoard = (station: MilestoneStation, moveFocus = false) => {
    delete drawer.dataset.activeFid;
    if (document.activeElement instanceof HTMLElement && !drawer.contains(document.activeElement)) {
      lastTriggerEl = document.activeElement;
    }
    hideMiniBar();

    const minBtn = el(
      "button",
      { type: "button", className: CLS_BTN_XS, "aria-label": "Minimise milestone panel", title: "Minimise panel" },
      [glyph("−")],
    );
    minBtn.addEventListener("click", () => minimiseDrawer(`Chrome M${station.milestone.mstone}`));
    const closeBtn = el("button", { type: "button", className: CLS_BTN_XS, "aria-label": "Close" }, [glyph("✕")]);
    closeBtn.addEventListener("click", () => closeDrawer(true));

    let newCnt = 0;
    let enhCnt = 0;
    let remCnt = 0;
    for (const f of station.shippedFeatures) {
      if (f.featureType === "deprecation") remCnt++;
      else if (f.featureType === "new") newCnt++;
      else enhCnt++;
    }

    const cadenceTag = station.milestone.cadenceDays <= 16 ? " · 2-Week Cadence" : " · 4-Week Cadence";
    const heading = el("h2", { className: "ct-drawer-title", tabindex: "-1" }, [
      `Chrome M${station.milestone.mstone} (${station.shippedFeatures.length})`,
    ]);
    const head = el("div", { className: "ct-drawer-head" }, [
      el("div", { className: "ct-min-w0" }, [
        el("div", { className: "ct-drawer-kicker" }, [`${formatNiceDate(station.milestone.stableMs)}${cadenceTag}`]),
        heading,
      ]),
      el("div", { className: "ct-drawer-head-btns" }, [minBtn, closeBtn]),
    ]);

    const rows = station.shippedFeatures.map((f) => {
      const days = f.shippedMs ? Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS)) : 0;
      const badge = featureTypeBadge(f.featureType);
      const row = el("button", { type: "button", className: "ct-station-row" }, [
        el("span", { className: "ct-station-row-name" }, [
          el("span", { className: badge.cls, "aria-hidden": "true" }),
          f.name,
        ]),
        el("span", { className: "ct-station-row-meta" }, [
          el("span", {}, [badge.label]),
          el("span", {}, [`${days}d`]),
          el("span", {}, [`${f.counts.lgtms} LGTM`]),
          el("span", {}, [`${f.counts.blinkDevReplies} blink`]),
          el("span", {}, [`${f.counts.githubTotal} GH`]),
        ]),
      ]);
      row.addEventListener("pointerenter", () => cb.onHoverFeaturePreview(f));
      row.addEventListener("pointerleave", () => cb.onHoverFeaturePreview(null));
      row.addEventListener("click", () => cb.onSelectFeature(f, true));
      return row;
    });

    const body = el("div", { className: "ct-drawer-body" }, [
      el("div", { className: "ct-verdict ct-verdict-default" }, [
        `${newCnt} New · ${enhCnt} Updates · ${remCnt} Removals`,
      ]),
      rows.length
        ? el("div", { className: "ct-station-list" }, rows)
        : el("div", { className: CLS_MONO_MUTED }, ["No features in this filter shipped in this milestone."]),
    ]);

    drawer.replaceChildren(head, body);
    drawer.removeAttribute("inert");
    drawer.classList.remove("hidden");
    if (moveFocus) heading.focus();
  };

  /* ---- DINO MINI-GAME HUD + NATIVE <dialog> GAME OVER ---- */
  let lastClearedBanner = "";
  const updateDinoGameHud = (snap: DinoGameSnapshot, justHitTurbo = false, justCompletedLap = false) => {
    lastSnap = snap;
    dinoHud.classList.toggle("visible", snap.active);
    dock.classList.toggle("hidden-by-dino", snap.active);
    subtitleBar.classList.toggle("hidden-by-dino", snap.active);

    if (!snap.active) {
      lastClearedBanner = "";
      if (gameOverDialog.open) {
        gameOverDialog.close();
        cb.onModalOpenChange(false);
      }
      return;
    }

    const hi = String(snap.highScore).padStart(5, "0");
    const sc = String(snap.score).padStart(5, "0");
    dinoInlineScore.textContent = `${sc} · L${snap.lap} · HI ${hi}`;
    hudTitle.textContent = `DINO · LAP ${snap.lap} · HI ${hi}`;
    const scoreFrac =
      snap.highScore > 0 ? Math.min(1, snap.score / Math.max(500, snap.highScore)) : Math.min(1, snap.score / 1000);
    shippedDial.set(scoreFrac, sc, "SCORE");

    if (justCompletedLap) {
      lastClearedBanner = `🏁 LAP ${snap.lap} · SPEED UP (${snap.speedMult.toFixed(1)}×)!`;
      dinoStatusText.textContent = lastClearedBanner;
      announce(`Lap ${snap.lap}, speed increased`);
    } else if (justHitTurbo) {
      lastClearedBanner = "⚡ M153 2-WEEK CADENCE! (+150 PTS)";
      dinoStatusText.textContent = lastClearedBanner;
      announce("Entered M153 two-week release cadence");
    } else if (snap.clearedMstone) {
      const pts = Math.round((snap.turboActive ? 150 : 100) * snap.speedMult);
      lastClearedBanner = `★ CLEARED M${snap.clearedMstone} (+${pts})!`;
      dinoStatusText.textContent = lastClearedBanner;
      announce(`Cleared Chrome M${snap.clearedMstone}`);
    } else if (!lastClearedBanner) {
      dinoStatusText.textContent = defaultDinoPrompt();
    }

    if (snap.gameOver && snap.hitStation) {
      const st = snap.hitStation;
      lastHitFeature = st.headlineFeature;
      inspectBonkBtn.hidden = !lastHitFeature;
      gameOverTitle.textContent = lastHitFeature
        ? `BONKED BY ${lastHitFeature.name.toUpperCase()}!`
        : `BONKED ON CHROME M${st.mstone}!`;
      const compPart = st.component && st.component !== "Miscellaneous" ? ` · ${st.component}` : "";
      gameOverDetail.textContent = `Chrome M${st.mstone}${compPart} · Lap ${snap.lap} · Score ${sc} · Best ${hi}`;
      lastClearedBanner = "";
      if (!gameOverDialog.open) {
        cb.onModalOpenChange(true);
        gameOverDialog.showModal();
        // Focus the heading (not Retry) so a lingering jump Space keypress cannot immediately restart!
        gameOverTitle.focus();
      }
    } else if (gameOverDialog.open) {
      gameOverDialog.close();
      cb.onModalOpenChange(false);
    }
  };

  return {
    playBtn,
    restartBtn,
    scrubber,
    announce,
    setPlayingUi(playing) {
      if (lastPlayingUi === playing) return;
      lastPlayingUi = playing;
      playBtn.replaceChildren(makeMonoIcon(playing ? "pause" : "play"));
      setAriaLabel(playBtn, playing ? "Pause timeline" : "Play timeline");
    },
    setScrubberState(frac, dateText, ariaValueText) {
      scrubber.value = String(Math.round(frac * 1000));
      scrubber.setAttribute("aria-valuetext", ariaValueText);
      playheadReadout.textContent = dateText;
    },
    setActiveGear(gearIdx) {
      gearShift.setGear(gearIdx);
    },
    setActionCamActive,
    setViewModeUi,
    setNightUi,
    setMutedUi,
    setSubtitlesUi,
    setCommentary,
    setStartLights,
    openAbout(isFirstLaunch = false) {
      about.open(isFirstLaunch);
    },
    openFinishModal(shipped, releaseCount, startIso, endIso) {
      finishDialog.open(shipped, releaseCount, startIso, endIso);
    },
    isAnyModalOpen() {
      return about.dialog.open || gameOverDialog.open || finishDialog.dialog.open;
    },
    isExploreOpen() {
      return explore.popover.matches(":popover-open");
    },
    isDrawerOpenOrMinimised() {
      return !drawer.classList.contains("hidden") || !miniBar.classList.contains("hidden");
    },
    isDrawerMinimised() {
      return drawerMinimised;
    },
    syncRange(start, end) {
      currentStart = start;
      currentEnd = end;
      explore.syncDateInputs(start, end);
    },
    setHudStats(shipped, totalShippedInRange, mstoneLabel, monthLabel) {
      hudTitle.textContent = `${mstoneLabel} · ${monthLabel}`;
      shippedDial.set(totalShippedInRange > 0 ? shipped / totalShippedInRange : 0, String(shipped), "SHIPPED");
    },
    setSeismograph(bins, expressFrac, nightMode) {
      paintSeismograph(seismoCanvas, bins, expressFrac, nightMode);
    },
    setStageCounts(counts, peaks) {
      for (const k of STAGE_ORDER) {
        const gauge = stageGaugeEls.get(k);
        if (!gauge) continue;
        const n = counts[k];
        const peak = Math.max(1, peaks[k]);
        gauge.val.textContent = String(n);
        gauge.fill.style.transform = `scaleX(${Math.min(1, n / peak).toFixed(3)})`;
        gauge.item.title = `${STAGE_LINES[k].label} (${n} / peak ${peak})`;
      }
    },
    setFeaturesForSearch(features) {
      explore.setSearchable(features);
    },
    setStationsForExplore(stations) {
      explore.setStations(stations);
    },
    showTooltip,
    showDinoHintTooltip,
    hideTooltip,
    openFeatureSheet,
    openStationBoard,
    closeDrawer,
    updateDinoGameHud,
    dispose() {
      if (hideTimer) clearTimeout(hideTimer);
      if (announceTimer) clearTimeout(announceTimer);
      explore.dispose();
      for (const node of [
        liveRegion,
        topHudRow,
        explore.popover,
        startLightsGantry,
        subtitleBar,
        dock,
        drawer,
        miniBar,
        tooltip,
        gameOverDialog,
        about.dialog,
        finishDialog.dialog,
      ]) {
        node.remove();
      }
    },
  };
}
