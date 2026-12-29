/**
 * Curated 2026 Chrome + Blink editorial storytelling layer:
 *  - Live "Race Broadcast" beats tied to verified feature IDs in core.json
 *  - 6 developer-native Story Lenses
 *  - Per-milestone headline feature picker for Dino Game Over cards
 *  - Feature journey verdicts (Speedrun / Marathon / Hot Debate / Removal)
 */

import { DAY_MS } from "./_data";
import { isExpressStartStation, type MilestoneStation } from "./_transit-layout";
import type { Feature } from "./_types";

export interface BroadcastBeat {
  id: string;
  mstone: number;
  dayOffsetHint: number;
  featureId: number | null;
  badge: string;
  headline: string;
  accent?: "express";
}

export const BROADCAST_BEATS: readonly BroadcastBeat[] = [
  {
    id: "m144-temporal",
    mstone: 144,
    dayOffsetHint: -2,
    featureId: 5668291307634688,
    badge: "M144",
    headline: "Temporal in ECMA262 ships after 4.6 years (1,664d)",
  },
  {
    id: "m144-geo",
    mstone: 144,
    dayOffsetHint: 10,
    featureId: 5125006551416832,
    badge: "M144",
    headline: "The <geolocation> element lands (279 GitHub signals)",
  },
  {
    id: "m145-trusted",
    mstone: 145,
    dayOffsetHint: 0,
    featureId: 5163792014245888,
    badge: "M145",
    headline: "Trusted Types spec alignment & 32 features ship in M145",
  },
  {
    id: "m146-sanitizer",
    mstone: 146,
    dayOffsetHint: -1,
    featureId: 5814067399491584,
    badge: "M146",
    headline: "Sanitizer API ships (237 GitHub signals)",
  },
  {
    id: "m146-cache",
    mstone: 146,
    dayOffsetHint: 11,
    featureId: 5202380930678784,
    badge: "M146",
    headline: "Cache Sharing sparks 48 blink-dev replies",
  },
  {
    id: "m147-vt",
    mstone: 147,
    dayOffsetHint: -1,
    featureId: 5109852273377280,
    badge: "M147",
    headline: "Element-scoped View Transitions & CSS contrast-color()",
  },
  {
    id: "m148-prompt",
    mstone: 148,
    dayOffsetHint: -1,
    featureId: 5134603979063296,
    badge: "M148",
    headline: "Built-in AI: Prompt API ships (22 blink-dev, 191 GitHub)",
  },
  {
    id: "m149-gap",
    mstone: 149,
    dayOffsetHint: 0,
    featureId: 5157805733183488,
    badge: "M149",
    headline: "CSS Gap Decorations ships (134 GitHub signals)",
  },
  {
    id: "m150-focusgroup",
    mstone: 150,
    dayOffsetHint: -1,
    featureId: 5637601087193088,
    badge: "M150",
    headline: "Focusgroup finishes a 4.5-year marathon (1,631d)",
  },
  {
    id: "m151-usermedia",
    mstone: 151,
    dayOffsetHint: 0,
    featureId: 4926233538330624,
    badge: "M151",
    headline: "Capability Elements <usermedia> MVP ships",
  },
  {
    id: "m152-cpu",
    mstone: 152,
    dayOffsetHint: 0,
    featureId: 5189864286978048,
    badge: "M152",
    headline: "CPU Performance API sparks 39 blink-dev replies",
  },
  {
    id: "m153-cadence",
    mstone: 153,
    dayOffsetHint: -2,
    featureId: 6552486106234880,
    badge: "2W SHIFT",
    headline: "M153: 2-week releases begin (+16% pace!) · Privacy Sandbox sunset",
    accent: "express",
  },
  {
    id: "m153-rust",
    mstone: 153,
    dayOffsetHint: 6,
    featureId: 5309598397497344,
    badge: "M153",
    headline: "XML parsing in Rust ships in Blink",
  },
  {
    id: "m155-jxl",
    mstone: 155,
    dayOffsetHint: -1,
    featureId: 5114042131808256,
    badge: "M155",
    headline: "JPEG XL (image/jxl) returns in Blink!",
  },
  {
    id: "m156-random",
    mstone: 156,
    dayOffsetHint: -1,
    featureId: 5324559251275776,
    badge: "M156",
    headline: "CSS random() ships · FencedFrame removed",
  },
  {
    id: "m157-html-canvas",
    mstone: 157,
    dayOffsetHint: -1,
    featureId: 5172548013916160,
    badge: "M157",
    headline: "HTML-in-canvas ships after 860 days",
  },
  {
    id: "m158-install",
    mstone: 158,
    dayOffsetHint: -1,
    featureId: 5183481574850560,
    badge: "M158",
    headline: "Web Install API & HTML <install> element ship",
  },
  {
    id: "m159-prerender",
    mstone: 159,
    dayOffsetHint: -1,
    featureId: 5112398709129216,
    badge: "M159",
    headline: "Prerendering cross-origin iframes caps 2026",
  },
];

export const HEADLINER_IDS: ReadonlySet<number> = new Set([
  5668291307634688, 5125006551416832, 5163792014245888, 5814067399491584, 5181996801982464, 5202380930678784,
  5109852273377280, 4841046007742464, 5134603979063296, 5110744177836032, 5157805733183488, 5637601087193088,
  4926233538330624, 5189864286978048, 5175745573945344, 6552486106234880, 5076349064708096, 5309598397497344,
  5108373464547328, 5114042131808256, 5099333963874304, 5324559251275776, 6366274495053824, 5172548013916160,
  5183481574850560, 5152834368700416, 5112398709129216, 5117755740913664,
]);

export interface StoryLens {
  id: string;
  label: string;
  blurb: string;
  match: (f: Feature) => boolean;
}

const AI_TERMS_RE = /\b(?:ai|prompt|translator|summarizer|writer|rewriter|proofreader|webnn|webmcp)\b/i;
const CAP_TERMS_RE =
  /\b(?:writing assistance|language ?detector|geolocation|usermedia|web install|digital credential)/i;
const CAP_ELEM_RE = /<(?:install|camera|microphone)>/i;

function isAiOrCapabilityFeature(name: string): boolean {
  return AI_TERMS_RE.test(name) || CAP_TERMS_RE.test(name) || CAP_ELEM_RE.test(name);
}

export const STORY_LENSES: readonly StoryLens[] = [
  { id: "all", label: "All 2026", blurb: "Every tracked Chrome & Blink feature across the year.", match: () => true },
  {
    id: "lens:headliners",
    label: "⭐ Headliners",
    blurb: "28 landmark web platform ships, removals, and 2027 cliffhangers.",
    match: (f) => HEADLINER_IDS.has(f.id),
  },
  {
    id: "lens:css",
    label: "🎨 CSS & UI",
    blurb:
      "The biggest shipping category: Gap Decorations, contrast-color(), random(), View Transitions, and Scroll Triggered Animations.",
    match: (f) => f.category === "CSS" || f.category === "DOM" || f.category === "Layout",
  },
  {
    id: "lens:ai",
    label: "🤖 AI & Capabilities",
    blurb: "Built-in AI (Prompt API, Language Detector, WebMCP) plus <geolocation>, <usermedia>, and <install>.",
    match: (f) => isAiOrCapabilityFeature(f.name),
  },
  {
    id: "lens:removals",
    label: "💀 Removals",
    blurb:
      "Deprecations and removals, including the Privacy Sandbox sunset across M153 and M156 (Protected Audience, Shared Storage, Attribution Reporting, and FencedFrame).",
    match: (f) => f.featureType === "deprecation",
  },
  {
    id: "lens:marathons",
    label: "🐢 Marathons",
    blurb: "Long-haul web platform journeys running over a year from first incubation.",
    match: (f) => {
      const endMs = f.shippedMs ?? f.lastActiveMs;
      return (endMs - f.firstMs) / DAY_MS >= 450;
    },
  },
];

export function matchCategoryOrLens(feature: Feature, filterValue: string): boolean {
  if (!filterValue || filterValue === "all") return true;
  if (filterValue.startsWith("lens:")) {
    const lens = STORY_LENSES.find((l) => l.id === filterValue);
    return lens ? lens.match(feature) : true;
  }
  return feature.category === filterValue;
}

export function pickMilestoneHeadlineFeature(station: MilestoneStation): Feature | null {
  if (!station.shippedFeatures.length) return null;
  return station.shippedFeatures.find((f) => HEADLINER_IDS.has(f.id)) ?? station.shippedFeatures[0];
}

export interface FeatureVerdict {
  label: string;
  tone: "speed" | "marathon" | "hot" | "removal" | "default";
}

export function computeFeatureVerdict(f: Feature): FeatureVerdict {
  if (f.featureType === "deprecation") {
    return { label: "💀 Deprecation / Removal", tone: "removal" };
  }
  const days = f.shippedMs ? Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS)) : null;
  if (days !== null && days >= 730) {
    return { label: `🐢 ${(days / 365).toFixed(1)}-Year Marathon (${days.toLocaleString()}d)`, tone: "marathon" };
  }
  if (f.counts.blinkDevReplies >= 20) {
    return { label: `🔥 Hot blink-dev Thread (${f.counts.blinkDevReplies} replies)`, tone: "hot" };
  }
  if (days !== null && days <= 55) {
    return { label: `⚡ Speedrun Ship (${days}d start → stable)`, tone: "speed" };
  }
  if (f.counts.githubTotal >= 200) {
    return { label: `⚙️ Heavy Spec Churn (${f.counts.githubTotal} GitHub)`, tone: "hot" };
  }
  if (days !== null) {
    return { label: `🚀 Shipped in ${days} days`, tone: "default" };
  }
  return { label: "🏁 Active in flight", tone: "default" };
}

/** Resolves which curated Broadcast Beat is active at `playheadDay` using a pre-indexed milestone day map. */
export function resolveActiveBroadcast(
  playheadDay: number,
  stationDayByMstone: ReadonlyMap<number, number>,
  featureById: ReadonlyMap<number, Feature>,
): { beat: BroadcastBeat; feature: Feature | null } | null {
  let best: { beat: BroadcastBeat; triggerDay: number } | null = null;
  for (const beat of BROADCAST_BEATS) {
    const baseDay = stationDayByMstone.get(beat.mstone);
    if (baseDay === undefined) continue;
    const triggerDay = baseDay + beat.dayOffsetHint;
    if (playheadDay >= triggerDay && (!best || triggerDay >= best.triggerDay)) {
      best = { beat, triggerDay };
    }
  }
  if (!best) return null;
  const feature = best.beat.featureId ? (featureById.get(best.beat.featureId) ?? null) : null;
  return { beat: best.beat, feature };
}

/* ==================== COMPOSABLE F1 RACE COMMENTARY ENGINE ==================== */

export interface CommentarySegment {
  text: string;
  isFeature: boolean;
}

export interface CommentaryCue {
  id: string;
  triggerDay: number;
  badge: string;
  text: string;
  segments: readonly CommentarySegment[];
  accent?: "express" | "finish" | "start";
}

const FEAT_OPEN = "\uE000";
const FEAT_CLOSE = "\uE001";

function parseMarkedCommentary(marked: string): { text: string; segments: CommentarySegment[] } {
  const segments: CommentarySegment[] = [];
  let plain = "";
  let pos = 0;
  while (pos < marked.length) {
    const openIdx = marked.indexOf(FEAT_OPEN, pos);
    if (openIdx < 0) {
      const tail = marked.slice(pos).replaceAll("..", ".");
      if (tail) {
        segments.push({ text: tail, isFeature: false });
        plain += tail;
      }
      break;
    }
    if (openIdx > pos) {
      const before = marked.slice(pos, openIdx).replaceAll("..", ".");
      if (before) {
        segments.push({ text: before, isFeature: false });
        plain += before;
      }
    }
    const closeIdx = marked.indexOf(FEAT_CLOSE, openIdx + 1);
    if (closeIdx < 0) {
      const rest = marked.slice(openIdx + 1);
      if (rest) {
        segments.push({ text: rest, isFeature: true });
        plain += rest;
      }
      break;
    }
    const featText = marked.slice(openIdx + 1, closeIdx);
    if (featText) {
      segments.push({ text: featText, isFeature: true });
      plain += featText;
    }
    pos = closeIdx + 1;
  }
  return { text: plain, segments };
}

function makeCue(
  id: string,
  triggerDay: number,
  badge: string,
  markedText: string,
  accent?: CommentaryCue["accent"],
): CommentaryCue {
  const { text, segments } = parseMarkedCommentary(markedText);
  return { id, triggerDay, badge, text, segments, accent };
}

function pickOne<T>(items: readonly T[], rng: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

const REMOVAL_PREFIXES: readonly RegExp[] = [
  /^intent to /i,
  /^deprecation and removal of /i,
  /^deprecate and remove\b/i,
  /^chrome \d+ removes support for /i,
  /^chrome removes support for /i,
  /^chrome \d+ removes /i,
  /^chrome removes /i,
  /^remove\b/i,
];
const TRAILING_PUNCT_CHARS = new Set([".", "!", ":", ",", ";", " "]);

function stripTrailingPunct(s: string): string {
  let end = s.length;
  while (end > 0 && TRAILING_PUNCT_CHARS.has(s[end - 1])) end--;
  return s.slice(0, end);
}

function stripLeadingSeparators(s: string): string {
  let start = 0;
  while (start < s.length && ": -–—".includes(s[start])) start++;
  return s.slice(start);
}

function stripRemovalLead(raw: string): string {
  let cur = raw;
  for (const re of REMOVAL_PREFIXES) {
    if (re.test(cur)) {
      cur = stripLeadingSeparators(cur.replace(re, ""));
    }
  }
  if (/^deprecate\b/i.test(cur) && !/^deprecate and stop\b/i.test(cur)) {
    cur = stripLeadingSeparators(cur.replace(/^deprecate\b/i, ""));
  }
  return cur.length >= 4 ? cur : raw;
}

function plural(n: number, singular: string, pluralWord: string): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function capitalizeFirst(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function cleanFeatureName(name: string, stripRemovalPrefix = false): string {
  let clean = name.replace(/\s+/g, " ").trim();
  if (stripRemovalPrefix) clean = stripRemovalLead(clean);
  return stripTrailingPunct(clean);
}

function markFeature(name: string, stripRemovalPrefix = false): string {
  return `${FEAT_OPEN}${cleanFeatureName(name, stripRemovalPrefix)}${FEAT_CLOSE}`;
}

function featureJourneyDays(f: Feature): number | null {
  if (!f.shippedMs) return null;
  return Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS));
}

function pickDistinctFeatures(features: readonly Feature[], rng: () => number): [Feature, Feature | null] {
  // Weight headliners, removals, marathons, and hot threads higher, while still mixing the full grid each run!
  const scored = features.map((f) => {
    const days = featureJourneyDays(f) ?? 0;
    let weight = 1.0;
    if (HEADLINER_IDS.has(f.id)) weight += 2.6;
    if (f.featureType === "deprecation") weight += 1.2;
    if (days >= 600) weight += 1.1;
    if (f.counts.blinkDevReplies >= 15 || f.counts.githubTotal >= 120) weight += 1.0;
    return { f, score: weight * (0.35 + rng()) };
  });
  scored.sort((a, b) => b.score - a.score);
  const first = scored[0].f;
  const second = scored.length > 1 ? scored[1].f : null;
  return [first, second];
}

const GRID_OPENERS: readonly string[] = [
  "Cars lined up on the starting grid for Chromium 2026. Eyes on the lights.",
  "Engines idling on the grid as the 2026 Chromium field waits for the green.",
  "Formation lap complete. Hundreds of Chrome and Blink features ready on the grid.",
  "Final checks on the grid for Chromium 2026. Watch the lights.",
];

const LIGHTS_OUT_OPENERS: readonly string[] = [
  "Lights out and away we go for Chromium 2026!",
  "It's lights out and the 2026 Chromium field blasts off the line!",
  "Green light! A packed grid of Chrome features charges into 2026!",
  "And they're off! The Chromium 2026 pack tears away from the starting grid!",
];

const LIGHTS_OUT_FOLLOWUPS: readonly ((n: number, firstM: number) => string)[] = [
  (n, firstM) => `${plural(n, "Chrome release", "Chrome releases")} ahead, starting with M${firstM}.`,
  (_n, firstM) => `Clean getaway across all six lanes on the run down to Chrome M${firstM}.`,
  (n) => `All ${plural(n, "shipping milestone", "shipping milestones")} waiting down the circuit.`,
  (_n, firstM) => `Everyone fighting for track position before the M${firstM} braking zone.`,
];

const EXPRESS_OPENERS: readonly ((m: number) => string)[] = [
  (m) => `Big strategy shift at Chrome M${m}! Two-week releases kick in right here,`,
  (m) => `Pace ramps up at M${m} as Chrome switches to a two-week cadence,`,
  (m) => `Pit wall rules change at Chrome M${m} with two-week milestones starting now,`,
  (m) => `Here comes the M${m} cadence shift to two-week releases,`,
];

const EXPRESS_DUO_TAILS: readonly ((a: string, b: string) => string)[] = [
  (a, b) => `and ${a} leads ${b} straight through the fast chicane!`,
  (a, b) => `with ${a} and ${b} diving into stable together.`,
  (a, b) => `as ${a} and ${b} both nail the pit entry.`,
  (a, b) => `as ${a} hits the apex with ${b} right on its gearbox.`,
];

const EXPRESS_SOLO_TAILS: readonly ((a: string) => string)[] = [
  (a) => `and ${a} blasts straight through into stable!`,
  (a) => `with ${a} setting the pace on the quicker calendar.`,
];

const EXPRESS_REMOVAL_TAILS: readonly ((a: string, b: string) => string)[] = [
  (a, b) => `as the hearses roll out to retire ${a} and ${b}!`,
  (a, b) => `with ${a} and ${b} pulling into retirement together.`,
];

const MILESTONE_LEAD_INS: readonly ((m: number) => string)[] = [
  (m) => `Into Chrome M${m} now:`,
  (m) => `Down the straight to M${m}:`,
  (m) => `Braking hard for Chrome M${m},`,
  (m) => `Through sector M${m},`,
  (m) => `Here comes the M${m} pit window:`,
  (m) => `Approaching the M${m} hairpin,`,
  (m) => `Clean exit into Chrome M${m}:`,
  (m) => `Big run into M${m} now,`,
];

const DUO_ACTIONS: readonly ((a: string, b: string) => string)[] = [
  (a, b) => `${a} dives up the inside of ${b} to cross the line.`,
  (a, b) => `${a} and ${b} go wheel to wheel into the pit lane.`,
  (a, b) => `${a} leads the charge with ${b} right in its slipstream.`,
  (a, b) => `${a} nails the apex, followed closely by ${b}.`,
  (a, b) => `${a} pulls cleanly past ${b} to lock in stable.`,
  (a, b) => `${a} and ${b} go side by side into the box for stable.`,
  (a, b) => `${a} gets the tow off ${b} and sweeps into the tower.`,
];

const REMOVAL_DUO_FIRST: readonly ((rem: string, other: string) => string)[] = [
  (rem, other) => `the hearse for ${rem} retires from the race while ${other} takes the flag.`,
  (rem, other) => `${rem} bows out for good as ${other} sweeps into stable.`,
];

const REMOVAL_DUO_SECOND: readonly ((other: string, rem: string) => string)[] = [
  (other, rem) => `${other} claims stable while the black hearse rolls in to retire ${rem}.`,
  (other, rem) => `${other} hits the line cleanly as ${rem} pulls into retirement.`,
];

const REMOVAL_DUO_BOTH: readonly ((a: string, b: string) => string)[] = [
  (a, b) => `the hearses are busy, retiring both ${a} and ${b}.`,
  (a, b) => `double retirement lap as ${a} and ${b} bow out for good.`,
];

const MID_SECTOR_LINES: readonly ((m: number, a: string, b: string | null) => string)[] = [
  (m, a, b) =>
    b
      ? `Heading down the straight toward M${m}, keep an eye on ${a} and ${b} lining up their LGTMs.`
      : `Heading down the straight toward M${m}, ${a} is already weaving toward the shipping lane.`,
  (m, a, b) =>
    b
      ? `Busy traffic on the approach to Chrome M${m}, with ${a} and ${b} making up places.`
      : `Busy traffic on the approach to Chrome M${m}, and ${a} looks quick through the middle sector.`,
  (m, a, b) =>
    b
      ? `Yellow-to-green lane swaps ahead of M${m} as ${a} and ${b} close in on approval.`
      : `Clean overtaking ahead of M${m} as ${a} pushes for its final sign-off.`,
];

const FINISH_LINES: readonly ((shipped: number, releases: number) => string)[] = [
  (s, r) =>
    `Chequered flag! ${plural(s, "feature crosses", "features cross")} the line across ${plural(r, "Chrome release", "Chrome releases")}.`,
  (s, r) =>
    `And across the line they come! ${plural(s, "feature", "features")} delivered over ${plural(r, "Chrome milestone", "Chrome milestones")}.`,
  (s, r) =>
    `That's the flag! ${plural(s, "feature", "features")} safely parked across ${plural(r, "release tower", "release towers")}.`,
  (s, r) =>
    `What a run! ${plural(s, "Chromium feature makes", "Chromium features make")} it home across ${plural(r, "Chrome release", "Chrome releases")}.`,
];

function buildMilestoneCloser(f1: Feature, mstone: number, count: number, rng: () => number): string {
  const days = featureJourneyDays(f1);
  const options: string[] = [];
  if (count >= 22) {
    options.push(`A huge ${count}-feature haul for M${mstone}.`, `${count} cars stacking up at that tower.`);
  } else {
    options.push(
      `${plural(count, "feature", "features")} banked in M${mstone}.`,
      `Another ${plural(count, "feature", "features")} home safely.`,
    );
  }
  if (days !== null && days >= 600) {
    options.push(`That wraps up a ${(days / 365).toFixed(1)}-year stint on track.`);
  } else if (days !== null && days <= 55) {
    options.push(`Blistering ${days}-day sprint from intent to ship.`);
  } else if (f1.counts.blinkDevReplies >= 15) {
    options.push(`${f1.counts.blinkDevReplies} blink-dev replies along the way.`);
  }
  // Keep ~35% of calls extra crisp without a trailing tag
  if (rng() < 0.35) return "";
  return ` ${pickOne(options, rng)}`;
}

function buildSingleSpotlightLine(f1: Feature, mstone: number, count: number, rng: () => number): string {
  const isRemoval = f1.featureType === "deprecation";
  const name = markFeature(f1.name, isRemoval);
  const days = featureJourneyDays(f1);
  if (isRemoval) {
    return pickOne(
      [
        `Out comes the black hearse at Chrome M${mstone}: ${name} retires from the circuit (${plural(count, "change", "changes")} in total).`,
        `Retirement lap at M${mstone} as ${name} leaves the track, part of ${plural(count, "update", "updates")} in this release.`,
      ],
      rng,
    );
  }
  if (days !== null && days >= 600) {
    return pickOne(
      [
        `What a stint into Chrome M${mstone}! ${name} finally takes the flag after ${days.toLocaleString()} days on track.`,
        `Chrome M${mstone} belongs to ${name}, finishing a ${(days / 365).toFixed(1)}-year marathon.`,
      ],
      rng,
    );
  }
  if (days !== null && days <= 55) {
    return `Purple sector at M${mstone}! ${name} rockets from first intent to stable in just ${days} days.`;
  }
  if (f1.counts.blinkDevReplies >= 15) {
    return `Plenty of radio traffic on blink-dev (${f1.counts.blinkDevReplies} replies), and ${name} brings it home in M${mstone}!`;
  }
  return pickOne(
    [
      `${name} hooks up the exit at Chrome M${mstone}, leading ${plural(count, "shipped feature", "shipped features")} into the tower.`,
      `Smooth run through M${mstone} for ${name}, anchoring a ${count}-feature release.`,
    ],
    rng,
  );
}

function composeStationCommentary(station: MilestoneStation, isExpress: boolean, rng: () => number): string {
  const m = station.milestone.mstone;
  const count = station.shippedFeatures.length;
  if (count === 0) {
    return `Through Chrome M${m} now, with the pack keeping up momentum toward the next milestone.`;
  }

  const [f1, f2] = pickDistinctFeatures(station.shippedFeatures, rng);
  const rem1 = f1.featureType === "deprecation";
  const rem2 = f2?.featureType === "deprecation";
  const raw1 = cleanFeatureName(f1.name, rem1);
  const raw2 = f2 ? cleanFeatureName(f2.name, rem2) : null;
  const n1 = `${FEAT_OPEN}${raw1}${FEAT_CLOSE}`;
  const n2 = raw2 ? `${FEAT_OPEN}${raw2}${FEAT_CLOSE}` : null;

  if (isExpress) {
    const opener = pickOne(EXPRESS_OPENERS, rng)(m);
    const keepSecond = Boolean(n2 && raw2 && raw1.length + raw2.length <= 92);
    let tail: string;
    if (keepSecond && n2 && rem1 && rem2) {
      tail = pickOne(EXPRESS_REMOVAL_TAILS, rng)(n1, n2);
    } else if (keepSecond && n2 && rem1) {
      tail = `with ${n2} pushing into stable while ${n1} bows out.`;
    } else if (keepSecond && n2 && rem2) {
      tail = `with ${n1} pushing into stable while ${n2} bows out.`;
    } else if (keepSecond && n2) {
      tail = pickOne(EXPRESS_DUO_TAILS, rng)(n1, n2);
    } else if (rem1) {
      tail = `as the hearse rolls in to retire ${n1}.`;
    } else {
      tail = pickOne(EXPRESS_SOLO_TAILS, rng)(n1);
    }
    return `${opener} ${tail}`;
  }

  // Show a single-feature spotlight when a title is long (no truncation!) or on ~30% of milestones
  const tooLongForDuo = raw1.length > 52 || Boolean(raw2 && raw1.length + raw2.length > 88);
  if (!f2 || !n2 || tooLongForDuo || rng() < 0.3) {
    return buildSingleSpotlightLine(f1, m, count, rng);
  }

  const lead = pickOne(MILESTONE_LEAD_INS, rng)(m);
  let body: string;
  if (rem1 && rem2) {
    body = pickOne(REMOVAL_DUO_BOTH, rng)(n1, n2);
  } else if (rem1) {
    body = pickOne(REMOVAL_DUO_FIRST, rng)(n1, n2);
  } else if (rem2) {
    body = pickOne(REMOVAL_DUO_SECOND, rng)(n1, n2);
  } else {
    body = pickOne(DUO_ACTIONS, rng)(n1, n2);
  }
  if (lead.endsWith(":")) body = capitalizeFirst(body);
  const closer = buildMilestoneCloser(f1, m, count, rng);
  return `${lead} ${body}${closer}`;
}

export function pickPreStartGridLine(rng: () => number = Math.random): CommentaryCue {
  return makeCue("grid-ready", -1e9, "GRID", pickOne(GRID_OPENERS, rng), "start");
}

function buildMidSectorCue(prevDay: number, st: MilestoneStation, rng: () => number): CommentaryCue | null {
  if (st.shippedFeatures.length === 0) return null;
  if (st.milestone.stableDay - prevDay < 24 || rng() >= 0.7) return null;
  const nonRemovals = st.shippedFeatures.filter((f) => f.featureType !== "deprecation");
  const midPool = nonRemovals.length > 0 ? nonRemovals : st.shippedFeatures;
  const [nf1, nf2] = pickDistinctFeatures(midPool, rng);
  const rawMid1 = cleanFeatureName(nf1.name, nf1.featureType === "deprecation");
  const rawMid2 = nf2 ? cleanFeatureName(nf2.name, nf2.featureType === "deprecation") : null;
  const includeSecond = Boolean(
    rawMid2 && rawMid1.length <= 46 && rawMid1.length + rawMid2.length <= 82 && rng() < 0.65,
  );
  return makeCue(
    `sector-m${st.milestone.mstone}`,
    prevDay + (st.milestone.stableDay - prevDay) * 0.48,
    `→ M${st.milestone.mstone}`,
    pickOne(MID_SECTOR_LINES, rng)(
      st.milestone.mstone,
      `${FEAT_OPEN}${rawMid1}${FEAT_CLOSE}`,
      includeSecond && rawMid2 ? `${FEAT_OPEN}${rawMid2}${FEAT_CLOSE}` : null,
    ),
  );
}

/** Builds a fresh, randomised F1-style commentary script for a race run from real milestone & feature data. */
export function buildRunCommentaryScript(
  stations: readonly MilestoneStation[],
  startDay: number,
  endDay: number,
  rng: () => number = Math.random,
): CommentaryCue[] {
  const cues: CommentaryCue[] = [];
  const firstM = stations[0]?.milestone.mstone ?? null;
  const startFollowup =
    firstM !== null
      ? pickOne(LIGHTS_OUT_FOLLOWUPS, rng)(stations.length, firstM)
      : "Tracking active Chrome and Blink features through this slice.";
  cues.push(makeCue("lights-out", startDay, "LIVE", `${pickOne(LIGHTS_OUT_OPENERS, rng)} ${startFollowup}`, "start"));

  let totalShipped = 0;
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    totalShipped += st.shippedFeatures.length;
    const isExp = isExpressStartStation(stations, i);
    const triggerDay = Math.max(startDay + 1.5, st.milestone.stableDay - 2.2);

    // Add a mid-sector build-up call on wider 4-week gaps so commentary flows naturally between releases
    if (i > 0) {
      const midCue = buildMidSectorCue(stations[i - 1].milestone.stableDay, st, rng);
      if (midCue) cues.push(midCue);
    }

    cues.push(
      makeCue(
        `m${st.milestone.mstone}`,
        triggerDay,
        isExp ? `M${st.milestone.mstone} · 2W` : `M${st.milestone.mstone}`,
        composeStationCommentary(st, isExp, rng),
        isExp ? "express" : undefined,
      ),
    );
  }

  cues.push(
    makeCue(
      "finish",
      endDay + 0.5,
      "FINISH",
      stations.length > 0
        ? pickOne(FINISH_LINES, rng)(totalShipped, stations.length)
        : "Chequered flag! No Chrome stable releases fell inside this date window.",
      "finish",
    ),
  );

  cues.sort((a, b) => a.triggerDay - b.triggerDay);
  return cues;
}

export function resolveCommentaryAtDay(cues: readonly CommentaryCue[], playheadDay: number): CommentaryCue | null {
  let active: CommentaryCue | null = null;
  for (const cue of cues) {
    if (playheadDay >= cue.triggerDay) active = cue;
    else break;
  }
  return active;
}
