import { describe, expect, it } from "vitest";
import {
  computeStageFlows,
  formatPct,
  getAdoptionAtTime,
  getMilestoneAtTime,
  getStageAtTime,
  hydrateTimelineData,
  isSafeHttpUrl,
  parseMs,
  sliceDataset,
} from "./_data";
import type { RawTimelineDataset } from "./_types";

function makeFixture(): RawTimelineDataset {
  return {
    generatedAt: "2026-12-28T10:00:00Z",
    defaultRange: { start: "2026-01-01", end: "2026-12-28" },
    coverage: {
      totalFeatures: 2,
      shippedIn2026: 1,
      withOriginTrial: 1,
      withLgtms: 1,
      withBlinkDevReplies: 1,
      withGithubActivity: 1,
      withAdoption: 1,
      totalEvents: 3,
    },
    milestones: [
      {
        mstone: 144,
        branch: "2025-12-01",
        beta: "2025-12-03",
        earlyStable: "2026-01-07",
        stable: "2026-01-13",
        cadenceDays: 28,
      },
      {
        mstone: 153,
        branch: "2026-08-17",
        beta: "2026-08-19",
        earlyStable: "2026-08-26",
        stable: "2026-09-08",
        cadenceDays: 14,
      },
    ],
    features: [
      {
        id: 101,
        name: "Sample Web Feature",
        summary: "Test feature with full lifecycle.",
        category: "CSS",
        featureType: "new",
        blinkComponents: ["Blink>CSS"],
        starCount: 12,
        createdAt: "2026-01-05T00:00:00Z",
        updatedAt: "2026-09-10T00:00:00Z",
        shippedMilestone: 153,
        shippedDate: "2026-09-08",
        otMilestones: [147, 150],
        currentStage: "shipped",
        signals: {
          firefox: { text: "Positive", url: "https://github.com/mozilla/standards-positions/issues/1" },
          safari: null,
          webdev: null,
          baseline: { status: "newly", lowDate: "2026-10-01" },
        },
        links: {
          chromestatus: "https://chromestatus.com/feature/101",
          spec: "https://w3c.github.io/sample/",
          explainers: [],
          bug: "https://issues.chromium.org/issues/101",
          tagReview: null,
          webstatus: "https://webstatus.dev/features/sample",
          githubRepos: [],
          githubIssues: [],
          blinkDevThreads: [{ stage: "shipping", url: "https://groups.google.com/a/chromium.org/g/blink-dev/c/abc" }],
        },
        stages: [
          { stage: "incubating", date: "2026-01-05" },
          { stage: "prototype", date: "2026-02-01" },
          { stage: "origin_trial", date: "2026-04-01", milestone: 147, endMilestone: 150 },
          { stage: "shipping", date: "2026-08-10", milestone: 153 },
          { stage: "shipped", date: "2026-09-08", milestone: 153 },
        ],
        events: [
          { t: "2026-08-12T10:00:00Z", type: "blink_dev", label: "blink-dev reply", author: "alice" },
          { t: "2026-08-15T12:00:00Z", type: "lgtm", label: "LGTM (Intent to Ship)", author: "bob" },
          {
            t: "2026-03-01T09:00:00Z",
            type: "github_issue",
            label: "Issue #1",
            author: "carol",
            url: "https://github.com/w3c/sample/issues/1",
          },
        ],
        counts: {
          lgtms: 1,
          gateReviews: 0,
          blinkDevReplies: 1,
          githubIssues: 1,
          githubComments: 0,
          totalActivity: 3,
        },
        adoption: {
          webFeature: "sample",
          source: "webstatus.dev",
          latestPct: 2.5,
          peakPct: 2.5,
          points: [
            ["2026-09-10", 0.5],
            ["2026-09-20", 2.5],
          ],
        },
      },
      {
        id: 202,
        name: "Early Proposal",
        summary: "Still incubating.",
        category: "DOM",
        featureType: "new",
        blinkComponents: ["Blink>DOM"],
        starCount: 2,
        createdAt: "2026-06-01T00:00:00Z",
        updatedAt: "2026-06-05T00:00:00Z",
        shippedMilestone: null,
        shippedDate: null,
        otMilestones: null,
        currentStage: "incubating",
        signals: { firefox: null, safari: null, webdev: null, baseline: null },
        links: {
          chromestatus: "https://chromestatus.com/feature/202",
          spec: null,
          explainers: [],
          bug: null,
          tagReview: null,
          webstatus: null,
          githubRepos: [],
          githubIssues: [],
          blinkDevThreads: [],
        },
        stages: [{ stage: "incubating", date: "2026-06-01" }],
        events: [],
        counts: { lgtms: 0, gateReviews: 0, blinkDevReplies: 0, githubIssues: 0, githubComments: 0, totalActivity: 0 },
        adoption: null,
      },
    ],
  };
}

describe("chromium-timeline data utilities", () => {
  it("hydrates features, backfills compacted event URLs, and sorts events chronologically", () => {
    const data = hydrateTimelineData(makeFixture());
    const f = data.featureById.get(101);
    expect(f).toBeDefined();
    expect(f?.events.map((e) => e.type)).toEqual(["github_issue", "blink_dev", "lgtm"]);
    expect(f?.events[1].url).toBe("https://groups.google.com/a/chromium.org/g/blink-dev/c/abc");
    expect(f?.events[2].url).toBe("https://chromestatus.com/feature/101");
    expect(data.categories).toEqual(["CSS", "DOM"]);
  });

  it("resolves active stage and linearly interpolates adoption percentages", () => {
    const data = hydrateTimelineData(makeFixture());
    const f = data.featureById.get(101)!;

    expect(getStageAtTime(f, parseMs("2026-01-01"))).toBeNull();
    expect(getStageAtTime(f, parseMs("2026-02-15"))).toBe("prototype");
    expect(getStageAtTime(f, parseMs("2026-05-01"))).toBe("origin_trial");
    expect(getStageAtTime(f, parseMs("2026-09-15"))).toBe("shipped");

    expect(getAdoptionAtTime(f, parseMs("2026-09-01"))).toBeNull();
    expect(getAdoptionAtTime(f, parseMs("2026-09-15"))).toBeCloseTo(1.5, 5);
    expect(getAdoptionAtTime(f, parseMs("2026-10-01"))).toBeCloseTo(2.5, 5);
  });

  it("slices datasets by category/adoption and computes stage transition flows", () => {
    const data = hydrateTimelineData(makeFixture());
    const startMs = parseMs("2026-01-01");
    const endMs = parseMs("2026-12-28");

    const all = sliceDataset(data, startMs, endMs);
    expect(all.features).toHaveLength(2);
    expect(all.allEvents).toHaveLength(3);

    const cssOnly = sliceDataset(data, startMs, endMs, { category: "CSS", onlyAdopted: true });
    expect(cssOnly.features).toHaveLength(1);
    expect(cssOnly.features[0].id).toBe(101);

    const flows = computeStageFlows(all.features, startMs, endMs, 12);
    expect(flows.series).toHaveLength(12);
    expect(flows.transitions.get("prototype->origin_trial")).toBe(1);
    expect(flows.transitions.get("shipping->shipped")).toBe(1);

    expect(getMilestoneAtTime(data.milestones, parseMs("2026-09-10"))?.mstone).toBe(153);
  });

  it("formats percentages and validates outbound HTTP(S) URLs safely", () => {
    expect(formatPct(null)).toBe("—");
    expect(formatPct(12.34)).toBe("12.3%");
    expect(formatPct(1.234)).toBe("1.23%");
    expect(formatPct(0.0521)).toBe("0.052%");
    expect(formatPct(0.00123)).toBe("0.0012%");

    expect(isSafeHttpUrl("https://chromestatus.com/feature/1")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpUrl("")).toBe(false);
  });
});
