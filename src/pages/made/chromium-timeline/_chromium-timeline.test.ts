import { describe, expect, it } from "vitest";
import {
  STAGE_LINES,
  getMilestoneAtTime,
  getStageAtTime,
  hydrateCompactData,
  isSafeHttpUrl,
  parseMs,
  sliceDataset,
} from "./_data";
import { DinoBarGame } from "./_dino-game";
import {
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  buildSpotlightWaypoints,
  buildTransitWorldLayout,
  computeLaneJitter,
  computePaceExp,
  coursePoint,
  dayToU,
  evaluateTrainWorldPos,
  getSeasonBlendAtMs,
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
        // 0=incubating(735), 1=prototype(762), 2=OT(821), 3=Intent to Ship(930), 4=Approved(945), 5=Shipped(981)
        s: [
          [0, 735],
          [1, 762],
          [2, 821, 147],
          [3, 930, 153],
          [4, 945, 153],
          [5, 981, 153],
        ],
        k: [3, 2, 5, 4],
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

describe("chromium-timeline SNES Mode 7 lifecycle model", () => {
  it("orders lifecycle stages chronologically top-to-bottom with human-readable labels", () => {
    expect(TRUNK_DISPLAY_ORDER).toEqual(["incubating", "prototype", "origin_trial", "shipping", "approved", "shipped"]);
    expect(STAGE_LINES.prototype.label).toBe("Prototyping");
    expect(STAGE_LINES.shipping.label).toBe("Intent to Ship");
    expect(STAGE_LINES.approved.label).toBe("Approved (3× LGTM)");
    expect(STAGE_Z.incubating).toBeLessThan(STAGE_Z.prototype);
    expect(STAGE_Z.prototype).toBeLessThan(STAGE_Z.origin_trial);
    expect(STAGE_Z.origin_trial).toBeLessThan(STAGE_Z.shipping);
    expect(STAGE_Z.shipping).toBeLessThan(STAGE_Z.approved);
    expect(STAGE_Z.approved).toBeLessThan(STAGE_Z.shipped);
  });

  it("hydrates compact v3 core + events cleanly without usage stats", () => {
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

    expect(getStageAtTime(f!, parseMs("2026-01-01"))).toBeNull();
    expect(getStageAtTime(f!, parseMs("2026-05-01"))).toBe("origin_trial");
    expect(getStageAtTime(f!, parseMs("2026-07-22"))).toBe("shipping");
    expect(getStageAtTime(f!, parseMs("2026-08-15"))).toBe("approved");
    expect(getStageAtTime(f!, parseMs("2026-09-15"))).toBe("shipped");

    const sliced = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"), "CSS");
    expect(sliced.features).toHaveLength(1);
    expect(getMilestoneAtTime(sliced.milestones, parseMs("2026-09-10"))?.mstone).toBe(153);
  });

  it("builds parabolic mid-cycle jump arcs, bar heights, and well-distributed 53-bit lanes", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const packed101 = layout.packedByFid.get(101)!;
    // Generates explicit mid-cycle transitions, permanent active trail segments, and individual stacked bricks!
    expect(layout.transitions.filter((t) => t.featureIndex === packed101.index).length).toBeGreaterThanOrEqual(3);
    expect(layout.trailSegments.filter((s) => s.featureIndex === packed101.index).length).toBeGreaterThan(5);
    expect(layout.bricks.filter((b) => b.feature.id === 101)).toHaveLength(1);

    // Airborne mid-jump from Prototyping -> Origin Trial (day 826 is inside 13-day jump starting at 821)
    const jumpingPos = evaluateTrainWorldPos(packed101, 826, slice.startDay, slice.endDay);
    expect(jumpingPos.visible).toBe(true);
    expect(jumpingPos.airborne).toBe(true);
    expect(jumpingPos.y).toBeGreaterThan(2.0);

    // Absorbed cleanly into the curved M153 stacked brick pile after ship surge finishes (day 1000)
    const dockedPos = evaluateTrainWorldPos(packed101, 1000, slice.startDay, slice.endDay);
    expect(dockedPos.docked).toBe(true);
    const m153Pt = coursePoint(dayToU(981, slice.startDay, slice.endDay), STAGE_Z.shipped);
    expect(Math.hypot(dockedPos.x - m153Pt.x, dockedPos.z - m153Pt.z)).toBeLessThan(0.5);

    // Calendar seasonal biome mapping reflects actual release months
    expect(getSeasonBlendAtMs(parseMs("2026-01-15")).primary).toBe("winter");
    expect(getSeasonBlendAtMs(parseMs("2026-04-15")).primary).toBe("spring");
    expect(getSeasonBlendAtMs(parseMs("2026-07-15")).primary).toBe("summer");
    expect(getSeasonBlendAtMs(parseMs("2026-10-15")).primary).toBe("autumn");
    expect(getSeasonBlendAtMs(parseMs("2026-12-15")).primary).toBe("winter");

    // Real 53-bit ChromeStatus IDs hash to distinct lanes and paces
    const sampleIds = [5162859838046208, 5149982495473664, 5172185950027776, 5113519903342592, 5094270291673088];
    expect(new Set(sampleIds.map((id) => computeLaneJitter(id).toFixed(3))).size).toBe(sampleIds.length);
    expect(new Set(sampleIds.map((id) => computePaceExp(id).toFixed(3))).size).toBe(sampleIds.length);

    const spot = buildSpotlightWaypoints(packed101, slice.startDay, slice.endDay);
    expect(spot.stops.map((s) => s.stage)).toContain("approved");
    expect(spot.stops[spot.stops.length - 1].stage).toBe("shipped");
  });

  it("runs the hidden Dino Bar-Chart Jumper physics: jump, clear milestone, and bonk", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const game = new DinoBarGame();
    let day = game.start(975, slice.startDay);
    expect(game.active).toBe(true);

    // Running straight into M153 bar without jumping bonks!
    let bonked = false;
    for (let i = 0; i < 60; i++) {
      const step = game.step(0.05, day, slice.startDay, slice.endDay, layout.stations);
      day = step.nextDay;
      if (step.didBonk) {
        bonked = true;
        break;
      }
    }
    expect(bonked).toBe(true);
    expect(game.hitStation?.mstone).toBe(153);

    // Jumping over M153 clears it cleanly and awards +100!
    day = game.start(978, slice.startDay);
    game.requestJump();
    let cleared: number | null = null;
    for (let i = 0; i < 60; i++) {
      const step = game.step(0.05, day, slice.startDay, slice.endDay, layout.stations);
      day = step.nextDay;
      if (step.clearedMstone) cleared = step.clearedMstone;
    }
    expect(cleared).toBe(153);
    expect(game.gameOver).toBe(false);
    expect(game.score).toBeGreaterThanOrEqual(100);
  });

  it("validates feature ids and safe URLs", () => {
    expect(validateFeatureId("5162859838046208")).toBe("5162859838046208");
    expect(validateFeatureId("../etc/passwd")).toBeNull();
    expect(validateFeatureId("")).toBeNull();
    expect(isSafeHttpUrl("https://chromestatus.com/feature/101")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});
