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
import { STORY_LENSES, computeVelocityStats, matchCategoryOrLens, resolveActiveBroadcast } from "./_stories";
import {
  BRICK_LAYER_STEP,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  buildSpotlightWaypoints,
  buildTransitWorldLayout,
  computeLaneJitter,
  computePaceExp,
  coursePoint,
  dayToU,
  dinoTrackPoint,
  evaluateTrainWorldPos,
  featureTypeToVehicleIdx,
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
      totalFeatures: 4,
      shippedIn2026: 2,
      withOriginTrial: 1,
      withI2sApproved: 1,
      withLgtms: 2,
      withBlinkDevReplies: 2,
      withGithubActivity: 2,
      totalEvents: 4,
    },
    // Day offsets from 2024-01-01: 2026-01-13 = 743, 2026-09-08 = 981, 2026-09-22 = 995
    ms: [
      [144, 700, 743, 28],
      [153, 959, 981, 14],
      [154, 973, 995, 14],
    ],
    f: [
      {
        i: 100,
        n: "Early M144 Feature",
        c: 0,
        t: 1,
        m: 144,
        s: [
          [0, 710],
          [5, 743, 144],
        ],
        k: [3, 1, 2, 4],
      },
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
        k: [3, 2, 18, 40],
        b: "https://groups.google.com/a/chromium.org/g/blink-dev/c/abc",
        g: "w3c/sample",
      },
      {
        i: 202,
        n: "In-Flight Proposal",
        c: 1,
        t: 3, // deprecation
        s: [
          [0, 800],
          [1, 860],
        ],
        k: [0, 0, 1, 2],
      },
      {
        // Pre-range already-shipped ghost (shipped in 2025, day 500) — must be purged from 2026 slice!
        i: 303,
        n: "Legacy 2025 Feature",
        c: 0,
        t: 0,
        m: 135,
        s: [
          [0, 400],
          [5, 500, 135],
        ],
        k: [3, 1, 2, 1],
      },
      {
        // Dirty legacy milestone record tagged M80 with a 2026 timestamp — must be quarantined!
        i: 404,
        n: "Legacy M80 Metadata Artifact",
        c: 1,
        t: 3,
        m: 80,
        s: [
          [0, 100],
          [5, 810, 80],
        ],
        k: [1, 0, 0, 0],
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
      [303, [[810, 2]]],
    ],
  };

  return { core, events };
}

describe("chromium-timeline 2026 SNES overworld & editorial model", () => {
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

  it("purges pre-range shipped ghosts and dirty legacy milestones while supporting story lenses", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);

    expect(data.milestonesSource).toBe("cached");
    expect(data.milestones[1].cadenceDays).toBe(14);

    const slicedAll = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"), "all");
    // Only 100, 101, and 202 remain (303 pre-range shipped ghost & 404 legacy M80 record are purged!)
    expect(slicedAll.features.map((f) => f.id)).toEqual([100, 101, 202]);

    const f = data.featureById.get(101)!;
    expect(getStageAtTime(f, parseMs("2026-01-01"))).toBeNull();
    expect(getStageAtTime(f, parseMs("2026-05-01"))).toBe("origin_trial");
    expect(getStageAtTime(f, parseMs("2026-07-22"))).toBe("shipping");
    expect(getStageAtTime(f, parseMs("2026-08-15"))).toBe("approved");
    expect(getStageAtTime(f, parseMs("2026-09-15"))).toBe("shipped");

    expect(matchCategoryOrLens(f, "lens:css")).toBe(true);
    expect(STORY_LENSES.some((l) => l.id === "lens:debated")).toBe(false);
    expect(matchCategoryOrLens(f, "lens:removals")).toBe(false);
    expect(matchCategoryOrLens(data.featureById.get(202)!, "lens:removals")).toBe(true);
    expect(getMilestoneAtTime(slicedAll.milestones, parseMs("2026-09-10"))?.mstone).toBe(153);
  });

  it("uses truthful chronological motion, zero-gap brick handoffs, dormant parking, and seismograph bins", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const packed101 = layout.packedByFid.get(101)!;
    const packed202 = layout.packedByFid.get(202)!;

    expect(layout.trailSegments.filter((s) => s.featureIndex === packed101.index).length).toBeGreaterThan(5);
    const brick101 = layout.bricks.find((b) => b.feature.id === 101);
    expect(brick101).toBeDefined();
    expect(brick101?.brickKind).toBe(0); // New API emerald brick
    expect(layout.activityBins).toHaveLength(64);
    expect(layout.activityBins.reduce((acc, b) => acc + b.total, 0)).toBeGreaterThan(0);

    // Airborne during clamped snappy hop from Prototyping -> Origin Trial (day 824 is inside 7.5d hop starting at 821)
    const jumpingPos = evaluateTrainWorldPos(packed101, 824, slice.startDay, slice.endDay);
    expect(jumpingPos.visible).toBe(true);
    expect(jumpingPos.airborne).toBe(true);
    expect(jumpingPos.y).toBeGreaterThan(1.5);

    // Zero-gap handoff right at launchDay (day 981) -> cleanly docked & parked on roadside shoulder next to M153!
    const dockedPos = evaluateTrainWorldPos(packed101, 982, slice.startDay, slice.endDay);
    expect(dockedPos.docked).toBe(true);
    expect(dockedPos.visible).toBe(true);
    const m153Pt = coursePoint(dayToU(981, slice.startDay, slice.endDay), STAGE_Z.shipped);
    expect(Math.hypot(dockedPos.x - m153Pt.x, dockedPos.z - m153Pt.z)).toBeLessThan(9.0);

    // Feature-type vehicle mapping assigns distinct 4-direction car silhouettes per feature type
    expect(featureTypeToVehicleIdx("new")).toBe(0);
    expect(featureTypeToVehicleIdx("existing")).toBe(1);
    expect(featureTypeToVehicleIdx("psa")).toBe(2);
    expect(featureTypeToVehicleIdx("deprecation")).toBe(3);
    expect(packed101.vehicleTypeIdx).toBe(0);
    expect(packed202.vehicleTypeIdx).toBe(3);

    // Feature 202 starts at day 800 -> waits in northern pit-lane paddock at day 790 before merging!
    const stagingPos = evaluateTrainWorldPos(packed202, 790, slice.startDay, slice.endDay);
    expect(stagingPos.visible).toBe(true);
    expect(stagingPos.staging).toBe(true);

    // Active unshipped feature continues advancing smoothly in its lane (never freezes mid-track!)
    const activeLatePos = evaluateTrainWorldPos(packed202, 1080, slice.startDay, slice.endDay);
    expect(activeLatePos.visible).toBe(true);
    expect(activeLatePos.dormant).toBe(false);

    // Velocity comparison & broadcast beats work cleanly
    const vel = computeVelocityStats(layout.stations);
    expect(vel.hasShift).toBe(true);
    const beat = resolveActiveBroadcast(982, layout.stations, data.featureById);
    expect(beat?.beat.mstone).toBe(153);

    // Calendar seasonal biome mapping reflects actual release months
    expect(getSeasonBlendAtMs(parseMs("2026-01-15")).primary).toBe("winter");
    expect(getSeasonBlendAtMs(parseMs("2026-04-15")).primary).toBe("spring");
    expect(getSeasonBlendAtMs(parseMs("2026-07-15")).primary).toBe("summer");
    expect(getSeasonBlendAtMs(parseMs("2026-10-15")).primary).toBe("autumn");
    expect(getSeasonBlendAtMs(parseMs("2026-12-15")).primary).toBe("winter");

    // 53-bit ChromeStatus IDs hash to distinct lanes and micro-staggers (bounded <= 8.5d)
    const sampleIds = [5162859838046208, 5149982495473664, 5172185950027776, 5113519903342592, 5094270291673088];
    expect(new Set(sampleIds.map((id) => computeLaneJitter(id).toFixed(3))).size).toBe(sampleIds.length);
    for (const id of sampleIds) {
      const lag = computePaceExp(id);
      expect(lag).toBeGreaterThanOrEqual(0);
      expect(lag).toBeLessThanOrEqual(8.5);
    }

    const spot = buildSpotlightWaypoints(packed101, slice.startDay, slice.endDay);
    expect(spot.stops.map((s) => s.stage)).toContain("approved");
    expect(spot.stops[spot.stops.length - 1].stage).toBe("shipped");
  });

  it("runs arcade Dino physics: feature-named bonk, variable jump height, M153 turbo, and clearing hurdles", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const game = new DinoBarGame();
    let day = game.start(970, slice.startDay);
    expect(game.active).toBe(true);

    // Running straight into M153 without jumping bonks and names the headline feature!
    let bonked = false;
    for (let i = 0; i < 60; i++) {
      const step = game.step(0.04, day, slice.startDay, slice.endDay, layout.stations);
      day = step.nextDay;
      if (step.didBonk) {
        bonked = true;
        break;
      }
    }
    expect(bonked).toBe(true);
    expect(game.hitStation?.mstone).toBe(153);
    expect(game.hitStation?.headlineFeature?.id).toBe(101);

    // Jumping over M153 clears it cleanly, activates M153 2-week Turbo, and awards points!
    day = game.start(979, slice.startDay);
    game.requestJump();
    let cleared: number | null = null;
    let sawTurbo = false;
    for (let i = 0; i < 60; i++) {
      const step = game.step(0.03, day, slice.startDay, slice.endDay, layout.stations);
      day = step.nextDay;
      if (step.clearedMstone) cleared = step.clearedMstone;
      if (step.justHitTurbo) sawTurbo = true;
    }
    expect(cleared).toBe(153);
    expect(sawTurbo).toBe(true);
    expect(game.gameOver).toBe(false);
    expect(game.score).toBeGreaterThanOrEqual(100);

    // Variable jump height (short-hop via releaseJump) produces lower apex than full jump
    const fullGame = new DinoBarGame();
    const shortGame = new DinoBarGame();
    let dFull = fullGame.start(800, slice.startDay);
    let dShort = shortGame.start(800, slice.startDay);
    fullGame.requestJump();
    shortGame.requestJump();
    let maxFull = 0;
    let maxShort = 0;
    for (let i = 0; i < 20; i++) {
      if (i === 2) shortGame.releaseJump();
      dFull = fullGame.step(0.025, dFull, slice.startDay, slice.endDay, layout.stations).nextDay;
      dShort = shortGame.step(0.025, dShort, slice.startDay, slice.endDay, layout.stations).nextDay;
      maxFull = Math.max(maxFull, fullGame.dinoY);
      maxShort = Math.max(maxShort, shortGame.dinoY);
    }
    // Full jump clears a 32-feature (8-layer) M144 tower with >2u visual clearance!
    const tower32Height = 8 * BRICK_LAYER_STEP + 0.18;
    expect(maxFull).toBeGreaterThan(tower32Height + 2.0);
    expect(maxShort).toBeLessThan(maxFull * 0.78);

    // Constant true world-space speed across straights, inside curves, and M153 2-week era!
    const speedCheckGame = new DinoBarGame();
    const samples = [slice.startDay + 30, slice.startDay + 120, slice.startDay + 260];
    const dists: number[] = [];
    for (const d0 of samples) {
      speedCheckGame.start(d0, slice.startDay);
      const pA = dinoTrackPoint(dayToU(d0, slice.startDay, slice.endDay), true);
      const d1 = speedCheckGame.step(0.05, d0, slice.startDay, slice.endDay, []).nextDay;
      const pB = dinoTrackPoint(dayToU(d1, slice.startDay, slice.endDay), true);
      dists.push(Math.hypot(pB.x - pA.x, pB.z - pA.z));
    }
    expect(Math.max(...dists) - Math.min(...dists)).toBeLessThan(0.08);
  });

  it("normalizes stage peaks, computes dynamic moves/week, and keeps unshipped cars advancing continuously", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events, null);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    // Stage peaks reflect true max reached in range (shipped peak matches shipped station totals)
    expect(layout.stagePeaks.shipped).toBe(2);
    expect(layout.stagePeaks.prototype).toBeGreaterThanOrEqual(1);
    expect(layout.peakMovesPerWeek).toBeGreaterThan(0);
    expect(layout.dailyMovesPerWeek.length).toBeGreaterThan(300);

    // Unshipped feature keeps advancing with playhead all the way to endDay (never freezes mid-track!)
    const unshipped = layout.packedByFid.get(202);
    expect(unshipped).toBeDefined();
    if (unshipped) {
      const mid = evaluateTrainWorldPos(unshipped, slice.startDay + 140, slice.startDay, slice.endDay);
      const late = evaluateTrainWorldPos(unshipped, slice.endDay - 2, slice.startDay, slice.endDay);
      expect(mid.visible).toBe(true);
      expect(late.visible).toBe(true);
      expect(mid.dormant).toBe(false);
      expect(late.dormant).toBe(false);
      expect(late.x).toBeGreaterThan(mid.x + 40);
    }
  });

  it("validates feature ids and safe URLs", () => {
    expect(validateFeatureId("5162859838046208")).toBe("5162859838046208");
    expect(validateFeatureId("../etc/passwd")).toBeNull();
    expect(validateFeatureId("")).toBeNull();
    expect(isSafeHttpUrl("https://chromestatus.com/feature/101")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});
