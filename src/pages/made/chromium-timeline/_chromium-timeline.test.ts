import { describe, expect, it } from "vitest";
import {
  formatPct,
  getAdoptionAtTime,
  getMilestoneAtTime,
  getStageAtTime,
  hydrateCompactData,
  isSafeHttpUrl,
  parseMs,
  sliceDataset,
} from "./_data";
import { buildFeatureRoute, computeMacroNetwork, computeMapMetrics, sampleRouteAtTime } from "./_transit-layout";
import type { CompactCorePayload, CompactEventsPayload } from "./_types";
import { validateFeatureId } from "./feature.json";

function makeCompactFixture(): { core: CompactCorePayload; events: CompactEventsPayload } {
  const core: CompactCorePayload = {
    v: 2,
    base: "2024-01-01",
    gen: "2026-12-28T10:00:00Z",
    range: { start: "2026-01-01", end: "2026-12-28" },
    cats: ["CSS", "DOM"],
    cov: {
      totalFeatures: 2,
      shippedIn2026: 1,
      withOriginTrial: 1,
      withLgtms: 1,
      withBlinkDevReplies: 1,
      withGithubActivity: 1,
      withAdoption: 1,
      totalEvents: 4,
    },
    // Day offsets from 2024-01-01: 2026-01-13 = 743, 2026-09-08 = 981
    ms: [
      [144, 700, 743, 28],
      [153, 959, 981, 14],
    ],
    f: [
      {
        i: 101,
        n: "Sample Web Feature",
        c: 0,
        t: 0,
        m: 153,
        ot: [147, 150],
        // 2026-01-05 (735), 2026-02-01 (762), 2026-04-01 (821), 2026-08-10 (952), 2026-09-08 (981)
        s: [
          [0, 735],
          [1, 762],
          [2, 821, 147],
          [3, 952, 153],
          [4, 981, 153],
        ],
        k: [3, 2, 5, 4],
        a: [
          "sample",
          2.5,
          [
            [983, 0.5],
            [993, 2.5],
          ],
        ],
        b: "https://groups.google.com/a/chromium.org/g/blink-dev/c/abc",
        g: "w3c/sample",
      },
      {
        i: 202,
        n: "In-Flight Proposal",
        c: 1,
        t: 0,
        s: [
          [0, 800],
          [1, 860],
        ],
        k: [0, 0, 1, 2],
      },
    ],
  };

  const events: CompactEventsPayload = {
    v: 2,
    base: "2024-01-01",
    e: [
      [
        101,
        [
          [790, 3],
          [954, 2, 2],
          [957, 0],
        ],
      ],
    ],
  };

  return { core, events };
}

describe("chromium-timeline compact data & transit layout", () => {
  it("hydrates compact core + events tuples accurately", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);

    expect(data.milestonesSource).toBe("cached");
    expect(data.milestones).toHaveLength(2);
    expect(data.milestones[1].cadenceDays).toBe(14);

    const f = data.featureById.get(101);
    expect(f).toBeDefined();
    expect(f?.category).toBe("CSS");
    expect(f?.githubUrl).toBe("https://github.com/w3c/sample");
    expect(f?.events.map((e) => e.type)).toEqual(["github_issue", "blink_dev", "lgtm"]);
    expect(f?.events[1].count).toBe(2);
  });

  it("resolves active stage, adoption interpolation, and date slicing", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const f = data.featureById.get(101)!;

    expect(getStageAtTime(f, parseMs("2026-01-01"))).toBeNull();
    expect(getStageAtTime(f, parseMs("2026-02-15"))).toBe("prototype");
    expect(getStageAtTime(f, parseMs("2026-05-01"))).toBe("origin_trial");
    expect(getStageAtTime(f, parseMs("2026-09-15"))).toBe("shipped");

    expect(getAdoptionAtTime(f, parseMs("2026-09-01"))).toBeNull();
    expect(getAdoptionAtTime(f, parseMs("2026-09-15"))).toBeCloseTo(1.5, 4);

    const sliced = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"), "CSS");
    expect(sliced.features).toHaveLength(1);
    expect(getMilestoneAtTime(sliced.milestones, parseMs("2026-09-10"))?.mstone).toBe(153);
  });

  it("builds explicit Start -> Launch 45-degree octilinear subway routes and macro station counts", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const startMs = parseMs("2026-01-01");
    const endMs = parseMs("2026-12-28");
    const metrics = computeMapMetrics(1400, 760);

    const shippedFeature = data.featureById.get(101)!;
    const activeFeature = data.featureById.get(202)!;

    const rShipped = buildFeatureRoute(shippedFeature, startMs, endMs, metrics, 0);
    expect(rShipped).not.toBeNull();
    expect(rShipped?.startedBeforeRange).toBe(false);
    expect(rShipped?.endKind).toBe("shipped");
    expect(rShipped?.endMilestone).toBe(153);
    expect(rShipped?.segments.some((seg) => seg.isRamp)).toBe(true);

    const sampleMid = sampleRouteAtTime(rShipped!, parseMs("2026-05-01"));
    expect(sampleMid?.stage).toBe("origin_trial");

    const rActive = buildFeatureRoute(activeFeature, startMs, endMs, metrics, 0);
    expect(rActive?.endKind).toBe("active");

    const macro = computeMacroNetwork(data.features, data.milestones, startMs, endMs, metrics);
    const m153Station = macro.stations.find((st) => st.milestone.mstone === 153);
    expect(m153Station?.shippedFeatures).toHaveLength(1);
    expect(macro.totalsByFlow.get("shipping->shipped")).toBe(1);
  });

  it("validates feature ids, percentages, and safe URLs", () => {
    expect(validateFeatureId("5162859838046208")).toBe("5162859838046208");
    expect(validateFeatureId("../etc/passwd")).toBeNull();
    expect(validateFeatureId("abc")).toBeNull();
    expect(validateFeatureId("")).toBeNull();

    expect(formatPct(null)).toBe("—");
    expect(formatPct(0.0521)).toBe("0.052%");
    expect(isSafeHttpUrl("https://chromestatus.com/feature/101")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});
