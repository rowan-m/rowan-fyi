export type StageKey = "incubating" | "prototype" | "origin_trial" | "shipping" | "shipped";

export type EventType = "lgtm" | "gate_review" | "blink_dev" | "github_issue" | "github_comment";

export type FeatureType = "new" | "existing" | "psa" | "deprecation" | "enterprise";

export type ProtoId = "b" | "c" | "d";

export interface RawMilestone {
  mstone: number;
  branch: string | null;
  beta: string | null;
  earlyStable: string | null;
  stable: string;
  cadenceDays: number;
}

export interface Milestone extends RawMilestone {
  branchMs: number;
  betaMs: number;
  earlyStableMs: number;
  stableMs: number;
}

export interface RawStageEntry {
  stage: StageKey;
  date: string;
  milestone?: number | null;
  endMilestone?: number | null;
  endDate?: string | null;
  threadUrl?: string | null;
}

export interface StageEntry extends RawStageEntry {
  tMs: number;
  endMs: number | null;
}

export interface RawTimelineEvent {
  t: string;
  type: EventType;
  label: string;
  author: string;
  url?: string;
}

export interface TimelineEvent extends RawTimelineEvent {
  id: string;
  featureId: number;
  featureName: string;
  tMs: number;
  url: string;
}

export interface SignalView {
  text: string;
  url: string | null;
}

export interface BaselineInfo {
  status: string;
  lowDate?: string | null;
}

export interface BlinkDevThreadLink {
  stage: string;
  url: string;
  replies?: number;
}

export interface FeatureLinks {
  chromestatus: string;
  spec: string | null;
  explainers: string[];
  bug: string | null;
  tagReview: string | null;
  webstatus: string | null;
  githubRepos: string[];
  githubIssues: string[];
  blinkDevThreads: BlinkDevThreadLink[];
}

export interface FeatureCounts {
  lgtms: number;
  gateReviews: number;
  blinkDevReplies: number;
  githubIssues: number;
  githubComments: number;
  totalActivity: number;
}

export interface RawAdoptionData {
  webFeature: string;
  source: string;
  latestPct: number | null;
  peakPct: number | null;
  points: [string, number][];
}

export interface AdoptionPoint {
  tMs: number;
  pct: number;
}

export interface AdoptionData extends RawAdoptionData {
  pts: AdoptionPoint[];
}

export interface RawFeature {
  id: number;
  name: string;
  summary: string;
  category: string;
  featureType: FeatureType;
  blinkComponents: string[];
  starCount: number;
  createdAt: string;
  updatedAt: string;
  shippedMilestone: number | null;
  shippedDate: string | null;
  otMilestones: [number, number | null] | null;
  currentStage: StageKey;
  signals: {
    firefox: SignalView | null;
    safari: SignalView | null;
    webdev: SignalView | null;
    baseline: BaselineInfo | null;
  };
  links: FeatureLinks;
  stages: RawStageEntry[];
  events: RawTimelineEvent[];
  counts: FeatureCounts;
  adoption: RawAdoptionData | null;
}

export interface Feature extends Omit<RawFeature, "stages" | "events" | "adoption"> {
  createdMs: number;
  updatedMs: number;
  shippedMs: number | null;
  firstMs: number;
  lastActiveMs: number;
  stages: StageEntry[];
  events: TimelineEvent[];
  adoption: AdoptionData | null;
}

export interface DatasetCoverage {
  totalFeatures: number;
  shippedIn2026: number;
  withOriginTrial: number;
  withLgtms: number;
  withBlinkDevReplies: number;
  withGithubActivity: number;
  withAdoption: number;
  totalEvents: number;
}

export interface RawTimelineDataset {
  generatedAt: string;
  defaultRange: { start: string; end: string };
  coverage: DatasetCoverage;
  milestones: RawMilestone[];
  features: RawFeature[];
}

export interface TimelineDataset {
  generatedAt: string;
  defaultRange: { start: string; end: string };
  coverage: DatasetCoverage;
  milestones: Milestone[];
  features: Feature[];
  featureById: Map<number, Feature>;
  categories: string[];
}

export interface SliceFilters {
  category?: string;
  featureType?: string;
  onlyAdopted?: boolean;
}

export interface DatasetSlice {
  startMs: number;
  endMs: number;
  milestones: Milestone[];
  features: Feature[];
  allEvents: TimelineEvent[];
}

export interface StageFlowPoint {
  tMs: number;
  counts: Record<StageKey, number>;
  total: number;
}

export interface StageFlowSummary {
  series: StageFlowPoint[];
  transitions: Map<string, number>;
}

export interface UrlState {
  start: string;
  end: string;
  featureId: number | null;
  category: string;
}
