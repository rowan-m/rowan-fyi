export type StageKey = "incubating" | "prototype" | "origin_trial" | "shipping" | "approved" | "shipped";

export type EventType = "lgtm" | "gate_review" | "blink_dev" | "github_issue" | "github_comment";

export type FeatureType = "new" | "existing" | "psa" | "deprecation" | "enterprise";

export interface Milestone {
  mstone: number;
  branch: string | null;
  stable: string;
  branchMs: number;
  stableMs: number;
  branchDay: number;
  stableDay: number;
  cadenceDays: number;
}

export interface StageEntry {
  stage: StageKey;
  date: string;
  tMs: number;
  day: number;
  milestone: number | null;
}

export interface TimelineEvent {
  id: string;
  featureId: number;
  featureName: string;
  tMs: number;
  day: number;
  date: string;
  type: EventType;
  count: number;
}

export interface AdoptionPoint {
  tMs: number;
  day: number;
  date: string;
  pct: number;
}

export interface AdoptionData {
  webFeature: string;
  latestPct: number;
  peakPct: number;
  pts: AdoptionPoint[];
}

export interface FeatureCounts {
  lgtms: number;
  gateReviews: number;
  blinkDevReplies: number;
  githubTotal: number;
  totalActivity: number;
}

export interface Feature {
  id: number;
  name: string;
  category: string;
  featureType: FeatureType;
  shippedMilestone: number | null;
  shippedDate: string | null;
  shippedMs: number | null;
  shippedDay: number | null;
  otMilestones: [number, number | null] | null;
  currentStage: StageKey;
  firstMs: number;
  firstDay: number;
  firstDate: string;
  lastActiveMs: number;
  stages: StageEntry[];
  events: TimelineEvent[];
  counts: FeatureCounts;
  adoption: AdoptionData | null;
  chromestatusUrl: string;
  blinkDevUrl: string | null;
  githubUrl: string | null;
}

export interface DatasetCoverage {
  totalFeatures: number;
  shippedIn2026: number;
  withOriginTrial: number;
  withI2sApproved?: number;
  withLgtms: number;
  withBlinkDevReplies: number;
  withGithubActivity: number;
  withAdoption: number;
  totalEvents: number;
}

export interface TimelineDataset {
  baseMs: number;
  generatedAt: string;
  defaultRange: { start: string; end: string };
  coverage: DatasetCoverage;
  milestones: Milestone[];
  milestonesSource: "live" | "cached";
  features: Feature[];
  featureById: Map<number, Feature>;
  categories: string[];
}

export interface DatasetSlice {
  baseMs: number;
  startMs: number;
  endMs: number;
  startDay: number;
  endDay: number;
  milestones: Milestone[];
  features: Feature[];
  allEvents: TimelineEvent[];
}

export interface LoadProgress {
  step: number;
  totalSteps: number;
  percent: number;
  label: string;
  detail: string;
}

export interface LiveSignal {
  text: string;
  url: string | null;
}

export interface LiveActivityItem {
  date: string;
  kind: "lgtm" | "gate" | "comment";
  author: string;
  text: string;
}

export interface LiveFeatureDetail {
  id: number;
  summary: string;
  blinkComponents: string[];
  starCount: number;
  specUrl: string | null;
  explainerUrls: string[];
  bugUrl: string | null;
  tagReviewUrl: string | null;
  blinkDevUrls: { stage: string; url: string }[];
  signals: {
    firefox: LiveSignal | null;
    safari: LiveSignal | null;
    webdev: LiveSignal | null;
    baseline: { status: string; lowDate: string | null } | null;
  };
  recentActivity: LiveActivityItem[];
  source: "live" | "fallback";
}

/* Compact wire formats stored in public/data/chromium-timeline/{core,events}.json */

export type CompactStageTuple = [number, number] | [number, number, number];
export type CompactEventTuple = [number, number] | [number, number, number];
export type CompactAdoptionTuple = [string, number, [number, number][]];

export interface CompactFeatureRecord {
  i: number;
  n: string;
  c: number;
  t: number;
  m?: number;
  ot?: [number, number | null];
  s: CompactStageTuple[];
  k: [number, number, number, number];
  a?: CompactAdoptionTuple;
  b?: string;
  g?: string;
  u?: string;
}

export interface CompactCorePayload {
  v: number;
  base: string;
  gen: string;
  range: { start: string; end: string };
  cats: string[];
  cov: DatasetCoverage;
  ms: [number, number | null, number, number][];
  f: CompactFeatureRecord[];
}

export interface CompactEventsPayload {
  v: number;
  base: string;
  e: [number, CompactEventTuple[]][];
}

export interface UrlState {
  start: string;
  end: string;
  featureId: number | null;
  category: string;
  at?: string | null;
  view?: "flat" | "3d";
  theme?: "night" | "day";
}
