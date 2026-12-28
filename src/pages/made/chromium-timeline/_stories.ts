/**
 * Curated 2026 Chrome + Blink editorial storytelling layer:
 *  - Live "Race Broadcast" beats tied to verified feature IDs in core.json
 *  - 6 developer-native Story Lenses (replacing the 19-option "Miscellaneous" junk drawer)
 *  - Per-milestone headline feature picker (powers viral feature-named Dino Game Over cards!)
 *  - Feature journey verdicts (Speedrun / Marathon / Hot Debate / Removal)
 *  - Year-End "World Clear" 2026 Receipt stats & true 4-week vs 2-week weekly velocity calculation
 */

import { DAY_MS } from "./_data";
import type { MilestoneStation } from "./_transit-layout";
import type { DatasetSlice, Feature } from "./_types";

export interface BroadcastBeat {
  id: string;
  mstone: number;
  dayOffsetHint: number; // relative offset from milestone stableDay (0 = on release day)
  featureId: number | null;
  badge: string;
  headline: string;
  accent?: "express" | "removal" | "default";
}

/** Curated, data-verified 2026 Chrome + Blink moments that chime in as the timeline plays. */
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
    badge: "HOT",
    headline: "Spiciest blink-dev debate: Cache Sharing (48 replies)",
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

/** Curated headliner IDs prioritized for Story Lens, Dino Bonk Punchlines, and Quick-Jump! */
export const HEADLINER_IDS: ReadonlySet<number> = new Set([
  5668291307634688, // Temporal
  5125006551416832, // <geolocation>
  5163792014245888, // Trusted Types
  5814067399491584, // Sanitizer API
  5181996801982464, // Scroll Triggered Animations
  5202380930678784, // Cache sharing
  5109852273377280, // Element-scoped view transitions
  4841046007742464, // CSS contrast-color()
  5134603979063296, // Prompt API
  5110744177836032, // CSS at-rule feature detection
  5157805733183488, // CSS Gap Decorations
  5637601087193088, // Focusgroup
  4926233538330624, // <usermedia>
  5189864286978048, // CPU Performance API
  5175745573945344, // Connection Allowlists
  6552486106234880, // Remove Protected Audience
  5076349064708096, // Remove Shared Storage
  5309598397497344, // Rust XML
  5108373464547328, // Responsively-sized iframe
  5114042131808256, // JPEG XL
  5099333963874304, // Digital Credentials
  5324559251275776, // CSS random()
  6366274495053824, // Remove FencedFrame
  5172548013916160, // HTML-in-canvas
  5183481574850560, // Web Install API
  5152834368700416, // <install>
  5112398709129216, // Prerendering cross-origin iframes
  5149560434589696, // CSS Grid-Lanes (Masonry)
  5117755740913664, // WebMCP
]);

export interface StoryLens {
  id: string;
  label: string;
  blurb: string;
  match: (f: Feature) => boolean;
}

const AI_CAP_RE =
  /\b(ai|prompt|translator|summarizer|writer|rewriter|proofreader|language\s?detector|webnn|webmcp|geolocation|usermedia|install|digital credentials)\b/i;

export const STORY_LENSES: readonly StoryLens[] = [
  { id: "all", label: "All 2026", blurb: "Every tracked Chrome & Blink feature across the year.", match: () => true },
  {
    id: "lens:headliners",
    label: "⭐ Headliners",
    blurb: "29 landmark web platform ships, removals, and 2027 cliffhangers.",
    match: (f) => HEADLINER_IDS.has(f.id),
  },
  {
    id: "lens:css",
    label: "🎨 CSS & UI",
    blurb: "The biggest shipping category — Gap Decorations, contrast-color(), random(), View Transitions & Masonry.",
    match: (f) => f.category === "CSS" || f.category === "DOM" || f.category === "Layout",
  },
  {
    id: "lens:ai",
    label: "🤖 AI & Capabilities",
    blurb: "Built-in AI (Prompt API, Language Detector, WebMCP) plus <geolocation>, <usermedia> & <install>.",
    match: (f) => AI_CAP_RE.test(f.name),
  },
  {
    id: "lens:removals",
    label: "💀 Removals",
    blurb:
      "Deprecations & removals — including M153's Privacy Sandbox sunset (Protected Audience, Shared Storage, FencedFrame).",
    match: (f) => f.featureType === "deprecation",
  },
  {
    id: "lens:debated",
    label: "🔥 Spiciest Debates",
    blurb: "The highest-heat blink-dev standards threads (14+ replies).",
    match: (f) => f.counts.blinkDevReplies >= 14,
  },
  {
    id: "lens:marathons",
    label: "🐢 Marathons",
    blurb: "Long-haul web platform journeys spanning 1.2 to 7+ years from first incubation to launch.",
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

/** Picks the most recognizable feature inside a Milestone pile for Dino Game Over punchlines. */
export function pickMilestoneHeadlineFeature(station: MilestoneStation): Feature | null {
  if (!station.shippedFeatures.length) return null;
  const curated = station.shippedFeatures.find((f) => HEADLINER_IDS.has(f.id));
  if (curated) return curated;
  return station.shippedFeatures[0];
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

export interface VelocityComparison {
  preRatePerWeek: number;
  postRatePerWeek: number;
  pctChange: number;
  hasShift: boolean;
}

/** Computes truthful weekly feature velocity before vs after the M153 2-week cadence shift! */
export function computeVelocityStats(stations: readonly MilestoneStation[]): VelocityComparison {
  let preCount = 0;
  let preDays = 0;
  let postCount = 0;
  let postDays = 0;

  for (const st of stations) {
    if (st.milestone.cadenceDays <= 16 || st.milestone.mstone >= 153) {
      postCount += st.shippedFeatures.length;
      postDays += st.milestone.cadenceDays;
    } else {
      preCount += st.shippedFeatures.length;
      preDays += st.milestone.cadenceDays;
    }
  }

  const preRatePerWeek = preDays > 0 ? (preCount / preDays) * 7 : 0;
  const postRatePerWeek = postDays > 0 ? (postCount / postDays) * 7 : 0;
  const hasShift = preDays >= 28 && postDays >= 28 && preRatePerWeek > 0;
  const pctChange = hasShift ? Math.round(((postRatePerWeek - preRatePerWeek) / preRatePerWeek) * 100) : 0;

  return { preRatePerWeek, postRatePerWeek, pctChange, hasShift };
}

export interface YearRecapData {
  releaseCount: number;
  shippedCount: number;
  removalCount: number;
  signalCount: number;
  velocity: VelocityComparison;
  longestMarathon: { feature: Feature; days: number } | null;
  spiciestDebate: Feature | null;
  fastestShip: { feature: Feature; days: number } | null;
  cliffhangers: Feature[];
}

export function computeYearRecap(slice: DatasetSlice, stations: readonly MilestoneStation[]): YearRecapData {
  const shipped: Feature[] = [];
  for (const st of stations) shipped.push(...st.shippedFeatures);

  let removalCount = 0;
  let longestMarathon: { feature: Feature; days: number } | null = null;
  let fastestShip: { feature: Feature; days: number } | null = null;
  let spiciestDebate: Feature | null = null;

  for (const f of shipped) {
    if (f.featureType === "deprecation") removalCount++;
    if (f.shippedMs !== null) {
      const days = Math.max(1, Math.round((f.shippedMs - f.firstMs) / DAY_MS));
      if (!longestMarathon || days > longestMarathon.days) longestMarathon = { feature: f, days };
      if (days >= 14 && (!fastestShip || days < fastestShip.days)) fastestShip = { feature: f, days };
    }
    if (!spiciestDebate || f.counts.blinkDevReplies > spiciestDebate.counts.blinkDevReplies) {
      spiciestDebate = f;
    }
  }

  const cliffhangers = slice.features
    .filter((f) => f.shippedDay === null || f.shippedDay > slice.endDay)
    .sort((a, b) => {
      const aHead = HEADLINER_IDS.has(a.id) ? 1 : 0;
      const bHead = HEADLINER_IDS.has(b.id) ? 1 : 0;
      return bHead - aHead || b.counts.totalActivity - a.counts.totalActivity;
    })
    .slice(0, 2);

  let signalCount = 0;
  for (const ev of slice.allEvents) signalCount += ev.count;

  return {
    releaseCount: stations.length,
    shippedCount: shipped.length,
    removalCount,
    signalCount,
    velocity: computeVelocityStats(stations),
    longestMarathon,
    spiciestDebate,
    fastestShip,
    cliffhangers,
  };
}

/** Resolves which curated Broadcast Beat is active at `playheadDay` given the current slice's milestones. */
export function resolveActiveBroadcast(
  playheadDay: number,
  stations: readonly MilestoneStation[],
  featureById: ReadonlyMap<number, Feature>,
): { beat: BroadcastBeat; feature: Feature | null } | null {
  const mstoneDay = new Map<number, number>();
  for (const st of stations) mstoneDay.set(st.milestone.mstone, st.milestone.stableDay);

  let best: { beat: BroadcastBeat; triggerDay: number } | null = null;
  for (const beat of BROADCAST_BEATS) {
    const baseDay = mstoneDay.get(beat.mstone);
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
