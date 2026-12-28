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
import {
  STAGE_Z,
  buildSpotlightWaypoints,
  buildTransitWorldLayout,
  computeLaneJitter,
  computePaceExp,
  dayToWorldX,
  evaluateTrainWorldPos,
} from "./_transit-layout";
import type { CompactCorePayload, CompactEventsPayload } from "./_types";
import { validateFeatureId } from "./feature.json";

function makeCompactFixture(): { core: CompactCorePayload; events: CompactEventsPayload } {
  const core: CompactCorePayload = {
    v: 3,
    base: "2024-01-01",
    gen: "2026-12-28T10:00:00Z",
    range: { start: "2026-01-01", end: "2026-12-28" },
    cats: ["CSS", "DOM"],
    cov: {
      totalFeatures: 2,
      shippedIn2026: 1,
      withOriginTrial: 1,
      withI2sApproved: 1,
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
        // 0=incubating(735), 1=prototype(762), 2=OT(821), 3=I2S sent(930), 4=I2S approved(945), 5=shipped(981)
        s: [
          [0, 735],
          [1, 762],
          [2, 821, 147],
          [3, 930, 153],
          [4, 945, 153],
          [5, 981, 153],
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
    v: 3,
    base: "2024-01-01",
    e: [
      [
        101,
        [
          [790, 3],
          [932, 2, 2],
          [945, 0],
        ],
      ],
    ],
  };

  return { core, events };
}

describe("chromium-timeline 6-stage voxel transit model", () => {
  it("hydrates compact v3 core + events including I2S Approved stage", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);

    expect(data.milestonesSource).toBe("cached");
    expect(data.milestones[1].cadenceDays).toBe(14);

    const f = data.featureById.get(101);
    expect(f).toBeDefined();
    expect(f?.stages.map((s) => s.stage)).toEqual([
      "incubating",
      "prototype",
      "origin_trial",
      "shipping",
      "approved",
      "shipped",
    ]);
    expect(f?.events[1].count).toBe(2);
  });

  it("resolves active stage across I2S Sent -> Approved -> Shipped and interpolates adoption", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const f = data.featureById.get(101)!;

    expect(getStageAtTime(f, parseMs("2026-01-01"))).toBeNull();
    expect(getStageAtTime(f, parseMs("2026-05-01"))).toBe("origin_trial");
    expect(getStageAtTime(f, parseMs("2026-07-22"))).toBe("shipping");
    expect(getStageAtTime(f, parseMs("2026-08-15"))).toBe("approved");
    expect(getStageAtTime(f, parseMs("2026-09-15"))).toBe("shipped");

    expect(getAdoptionAtTime(f, parseMs("2026-09-01"))).toBeNull();
    expect(getAdoptionAtTime(f, parseMs("2026-09-15"))).toBeCloseTo(1.5, 4);

    const sliced = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"), "CSS");
    expect(sliced.features).toHaveLength(1);
    expect(getMilestoneAtTime(sliced.milestones, parseMs("2026-09-10"))?.mstone).toBe(153);
  });

  it("evaluates GPU-parity train motion across boarding yard and milestone docking", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const packed101 = layout.packedByFid.get(101)!;

    // Hidden before feature starts (day 730 < 735)
    expect(evaluateTrainWorldPos(packed101, 730, slice.startDay, slice.endDay).visible).toBe(false);

    // Cruising on I2S Approved boarding yard after 3rd LGTM (day 960, between 945 and 981)
    const approvedPos = evaluateTrainWorldPos(packed101, 960, slice.startDay, slice.endDay);
    expect(approvedPos.visible).toBe(true);
    expect(approvedPos.docked).toBe(false);
    expect(Math.abs(approvedPos.z - STAGE_Z.approved)).toBeLessThan(3.5);

    // Real 53-bit ChromeStatus IDs must hash to well-distributed lanes and paces
    const sampleIds = [5162859838046208, 5149982495473664, 5172185950027776, 5113519903342592, 5094270291673088];
    const uniqueLanes = new Set(sampleIds.map((id) => computeLaneJitter(id).toFixed(3)));
    const uniquePaces = new Set(sampleIds.map((id) => computePaceExp(id).toFixed(3)));
    expect(uniqueLanes.size).toBe(sampleIds.length);
    expect(uniquePaces.size).toBe(sampleIds.length);

    // Docked cleanly at M153 station after release surge (day 1000 > 981 + 6.5)
    const dockedPos = evaluateTrainWorldPos(packed101, 1000, slice.startDay, slice.endDay);
    expect(dockedPos.visible).toBe(true);
    expect(dockedPos.docked).toBe(true);
    const stationX = dayToWorldX(981, slice.startDay, slice.endDay);
    expect(Math.abs(dockedPos.x - stationX)).toBeLessThan(4);
    expect(Math.abs(dockedPos.z - STAGE_Z.shipped)).toBeLessThan(4);

    // Spotlight octilinear waypoints capture Start -> Stops -> Launch cleanly
    const spot = buildSpotlightWaypoints(packed101, slice.startDay, slice.endDay);
    expect(spot.startedBefore).toBe(false);
    expect(spot.stops.map((s) => s.stage)).toContain("approved");
    expect(spot.stops[spot.stops.length - 1].stage).toBe("shipped");
  });

  it("validates feature ids, percentages, and safe URLs", () => {
    expect(validateFeatureId("5162859838046208")).toBe("5162859838046208");
    expect(validateFeatureId("../etc/passwd")).toBeNull();
    expect(validateFeatureId("")).toBeNull();

    expect(formatPct(null)).toBe("—");
    expect(formatPct(0.0521)).toBe("0.052%");
    expect(isSafeHttpUrl("https://chromestatus.com/feature/101")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});
