import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ScreenWakeLockController } from "./_app";
import {
  STAGE_LINES,
  STAGE_ORDER,
  getMilestoneAtTime,
  getStageAtTime,
  hydrateCompactData,
  isSafeHttpUrl,
  normalizeSafeUrl,
  parseMs,
  readUrlState,
  sliceDataset,
  writeUrlState,
} from "./_data";
import { DinoBarGame, computeLapSpeedMult } from "./_dino-game";
import { buildCleanShareUrl, triggerShareLink } from "./_panels";
import {
  BROADCAST_BEATS,
  HEADLINER_IDS,
  STORY_LENSES,
  buildRunCommentaryScript,
  matchCategoryOrLens,
  pickPreStartGridLine,
  resolveActiveBroadcast,
  resolveCommentaryAtDay,
} from "./_stories";
import {
  BRICK_LAYER_STEP,
  FEATURE_DYN_STRIDE,
  STAGE_Z,
  buildSpotlightWaypoints,
  buildTransitWorldLayout,
  computeLaneJitter,
  computeMicroLagDays,
  coursePoint,
  dayToU,
  dinoTrackPoint,
  evaluateAllFeaturesIntoBuffer,
  evaluateTrainWorldPos,
  featureTypeToVehicleIdx,
  getSeasonAtMs,
} from "./_transit-layout";
import type { CompactCorePayload, CompactEventsPayload } from "./_types";
import { computeActionCamPortraitScale, computeIdealCamera } from "./_voxel-scene";
import { ALL, GET, buildFeatureDetailPayload, sanitizeExternalUrl, validateFeatureId } from "./feature.json";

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
        // Retroactively updated M143 record with a 2026 timestamp — shipped before 2026 (M144), must be excluded!
        i: 405,
        n: "Restricting spelling and grammar highlights",
        c: 0,
        t: 0,
        m: 143,
        s: [
          [0, 647],
          [3, 769],
          [5, 769, 143],
        ],
        k: [1, 3, 4, 20],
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
    expect(STAGE_ORDER).toEqual(["incubating", "prototype", "origin_trial", "shipping", "approved", "shipped"]);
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
    const data = hydrateCompactData(core, events);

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

  it("uses truthful chronological motion, zero-gap brick handoffs, sorted trails, and shared flat-buffer parity", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const packed101 = layout.packedByFid.get(101)!;
    const packed202 = layout.packedByFid.get(202)!;

    // Trail segments are sorted ascending by day1 for GPU instanceCount clamping
    expect(layout.trailSegments.filter((s) => s.featureIndex === packed101.index).length).toBeGreaterThan(5);
    for (let i = 1; i < layout.trailSegments.length; i++) {
      expect(layout.trailSegments[i].day1).toBeGreaterThanOrEqual(layout.trailSegments[i - 1].day1);
    }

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

    // Shared flat-buffer evaluator matches evaluateTrainWorldPos for moving, staging, and parked cars
    const buf = new Float32Array(layout.packed.length * FEATURE_DYN_STRIDE);
    for (const testDay of [790, 824, 982]) {
      evaluateAllFeaturesIntoBuffer(layout, testDay, buf);
      for (const p of layout.packed) {
        const ref = evaluateTrainWorldPos(p, testDay, slice.startDay, slice.endDay);
        const o = p.index * FEATURE_DYN_STRIDE;
        if (!ref.visible) {
          expect(buf[o + 3]).toBe(0);
        } else {
          expect(buf[o]).toBeCloseTo(ref.x, 4);
          expect(buf[o + 1]).toBeCloseTo(ref.y, 4);
          expect(buf[o + 2]).toBeCloseTo(ref.z, 4);
          expect(buf[o + 8]).toBe(ref.stageIdx);
        }
      }
    }

    // 8 distinct 4-direction vehicle silhouettes across feature types & Chrome components (Hearse for Deprecations!)
    expect(featureTypeToVehicleIdx("new", "CSS")).toBe(0); // Sports coupe
    expect(featureTypeToVehicleIdx("existing", "JavaScript")).toBe(1); // Rally hatchback
    expect(featureTypeToVehicleIdx("psa", "Security")).toBe(2); // Armoured van
    expect(featureTypeToVehicleIdx("deprecation", "CSS")).toBe(3); // Black hearse (always wins for deprecations)
    expect(featureTypeToVehicleIdx("new", "Graphics")).toBe(4); // Dune buggy
    expect(featureTypeToVehicleIdx("new", "User input")).toBe(5); // Quad bike
    expect(featureTypeToVehicleIdx("new", "Network / Connectivity")).toBe(6); // Formula racer
    expect(featureTypeToVehicleIdx("new", "DOM")).toBe(7); // Pickup truck
    expect(packed101.vehicleTypeIdx).toBe(0);
    expect(packed202.vehicleTypeIdx).toBe(3);

    // Feature 202 starts at day 800 -> waits in northern pit-lane paddock at day 790 before merging!
    const stagingPos = evaluateTrainWorldPos(packed202, 790, slice.startDay, slice.endDay);
    expect(stagingPos.visible).toBe(true);
    expect(stagingPos.staging).toBe(true);

    // Active unshipped feature continues advancing smoothly in its lane (never freezes mid-track!)
    const activeLatePos = evaluateTrainWorldPos(packed202, 1080, slice.startDay, slice.endDay);
    expect(activeLatePos.visible).toBe(true);
    expect(activeLatePos.docked).toBe(false);

    // Broadcast beats resolve via indexed station day map
    const beat = resolveActiveBroadcast(982, layout.stationDayByMstone, data.featureById);
    expect(beat?.beat.mstone).toBe(153);

    // Calendar seasonal biome mapping reflects actual release months
    expect(getSeasonAtMs(parseMs("2026-01-15"))).toBe("winter");
    expect(getSeasonAtMs(parseMs("2026-04-15"))).toBe("spring");
    expect(getSeasonAtMs(parseMs("2026-07-15"))).toBe("summer");
    expect(getSeasonAtMs(parseMs("2026-10-15"))).toBe("autumn");
    expect(getSeasonAtMs(parseMs("2026-12-15"))).toBe("winter");

    // 53-bit ChromeStatus IDs hash to distinct lanes and drafting staggers (bounded <= 24d)
    const sampleIds = [5162859838046208, 5149982495473664, 5172185950027776, 5113519903342592, 5094270291673088];
    expect(new Set(sampleIds.map((id) => computeLaneJitter(id).toFixed(3))).size).toBe(sampleIds.length);
    for (const id of sampleIds) {
      const lag = computeMicroLagDays(id);
      expect(lag).toBeGreaterThanOrEqual(0);
      expect(lag).toBeLessThanOrEqual(24.0);
    }

    const spot = buildSpotlightWaypoints(packed101, slice.startDay, slice.endDay);
    expect(spot.stops.map((s) => s.stage)).toContain("approved");
    expect(spot.stops[spot.stops.length - 1].stage).toBe("shipped");
  });

  it("runs arcade Dino physics: feature-named bonk, variable jump height, M153 turbo, and clearing hurdles", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events);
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
    expect(game.hitStation?.component).toBe("CSS");
    expect(game.hitStation?.headlineFeature?.id).toBe(101);
    expect(game.snapshot(null).hitStation?.mstone).toBe(153);

    // Completing a full circuit increments lap and escalates ground speed on subsequent laps
    expect(computeLapSpeedMult(1)).toBe(1);
    expect(computeLapSpeedMult(2)).toBeGreaterThan(computeLapSpeedMult(1));
    expect(computeLapSpeedMult(3)).toBeGreaterThan(computeLapSpeedMult(2));

    const lapGame = new DinoBarGame();
    lapGame.start(slice.startDay, slice.startDay);
    let lapDay = slice.endDay + 4.5;
    let completedLap = false;
    for (let i = 0; i < 20; i++) {
      const s = lapGame.step(0.05, lapDay, slice.startDay, slice.endDay, []);
      lapDay = s.nextDay;
      if (s.justCompletedLap) {
        completedLap = true;
        break;
      }
    }
    expect(completedLap).toBe(true);
    expect(lapGame.lap).toBe(2);
    expect(lapGame.snapshot(null).speedMult).toBeGreaterThan(1);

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
    expect(game.snapshot(cleared).clearedMstone).toBe(153);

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

  it("normalizes stage peaks via sweep-line and keeps unshipped cars advancing continuously", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    // Stage peaks reflect true max reached in range (shipped peak matches shipped station totals)
    expect(layout.stagePeaks.shipped).toBe(2);
    expect(layout.stagePeaks.prototype).toBeGreaterThanOrEqual(1);

    // Unshipped feature keeps advancing with playhead all the way to endDay (never freezes mid-track!)
    const unshipped = layout.packedByFid.get(202);
    expect(unshipped).toBeDefined();
    if (unshipped) {
      const mid = evaluateTrainWorldPos(unshipped, slice.startDay + 140, slice.startDay, slice.endDay);
      const late = evaluateTrainWorldPos(unshipped, slice.endDay - 2, slice.startDay, slice.endDay);
      expect(mid.visible).toBe(true);
      expect(late.visible).toBe(true);
      expect(mid.docked).toBe(false);
      expect(late.docked).toBe(false);
      expect(late.x).toBeGreaterThan(mid.x + 40);
    }
  });

  it("clamps URL query dates and preserves theme & view parameters safely", () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: {
        pathname: "/made/chromium-timeline/",
        search: "?start=1999-01-01&end=2099-12-31&theme=night&view=flat&feature=5162859838046208&cat=lens:css",
      },
      history: { replaceState },
    });
    try {
      const parsed = readUrlState();
      expect(parsed.start).toBe("2024-01-01");
      expect(parsed.end).toBe("2026-12-31");
      expect(parsed.theme).toBe("night");
      expect(parsed.view).toBe("flat");
      expect(parsed.featureId).toBe(5162859838046208);
      expect(parsed.category).toBe("lens:css");

      writeUrlState(parsed);
      expect(replaceState).toHaveBeenCalledWith(
        null,
        "",
        "/made/chromium-timeline/?start=2024-01-01&end=2026-12-31&feature=5162859838046208&cat=lens%3Acss&view=flat&theme=night",
      );

      // Inverted dates fall back safely to default range
      vi.stubGlobal("window", {
        location: { pathname: "/made/chromium-timeline/", search: "?start=2026-12-01&end=2026-01-01&feature=0123" },
        history: { replaceState },
      });
      const fallback = readUrlState();
      expect(fallback.start).toBe("2026-01-01");
      expect(fallback.end).toBe("2026-12-29");
      expect(fallback.featureId).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("validates feature ids, sanitizes external URLs, and enforces feature.json security controls", async () => {
    expect(validateFeatureId("5162859838046208")).toBe("5162859838046208");
    expect(validateFeatureId("0123")).toBeNull();
    expect(validateFeatureId("99999999999999999999")).toBeNull();
    expect(validateFeatureId("../etc/passwd")).toBeNull();
    expect(validateFeatureId("")).toBeNull();

    expect(isSafeHttpUrl("https://chromestatus.com/feature/101")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(normalizeSafeUrl("https://user:pass@example.com/")).toBeNull();
    expect(
      sanitizeExternalUrl("https://groups.google.com/a/chromium.org/g/blink-dev/c/abc", "https://groups.google.com"),
    ).toBe("https://groups.google.com/a/chromium.org/g/blink-dev/c/abc");
    expect(sanitizeExternalUrl("https://evil.example/blink-dev", "https://groups.google.com")).toBeNull();
    expect(sanitizeExternalUrl("https://tracker.corp.example/issues/123")).toBeNull();
    expect(sanitizeExternalUrl("https://localhost:8080/debug")).toBeNull();
    expect(sanitizeExternalUrl("https://issues.chromium.org/issues/123456")).toBe(
      "https://issues.chromium.org/issues/123456",
    );

    const payload = buildFeatureDetailPayload(
      101,
      {
        summary: "  Summary text  ",
        spec_link: "https://w3c.github.io/spec/",
        explainer_links: ["javascript:alert(1)", "https://github.com/w3c/explainer"],
        stages: [
          { stage_type: 160, intent_thread_url: "https://evil.example/thread" },
          { stage_type: 160, intent_thread_url: "https://groups.google.com/a/chromium.org/g/blink-dev/c/xyz" },
        ],
      },
      null,
      null,
      null,
    );
    expect(payload.summary).toBe("Summary text");
    expect(payload.explainerUrls).toEqual(["https://github.com/w3c/explainer"]);
    expect(payload.blinkDevUrls).toEqual([
      { stage: "I2S", url: "https://groups.google.com/a/chromium.org/g/blink-dev/c/xyz" },
    ]);

    const crossSiteRes = await GET({
      request: new Request("https://rowan.fyi/made/chromium-timeline/feature.json?id=5162859838046208", {
        headers: { "sec-fetch-site": "cross-site" },
      }),
      url: new URL("https://rowan.fyi/made/chromium-timeline/feature.json?id=5162859838046208"),
    } as Parameters<typeof GET>[0]);
    expect(crossSiteRes.status).toBe(403);
    expect(crossSiteRes.headers.get("vary")).toBe("Sec-Fetch-Site");

    const badIdRes = await GET({
      request: new Request("https://rowan.fyi/made/chromium-timeline/feature.json?id=000"),
      url: new URL("https://rowan.fyi/made/chromium-timeline/feature.json?id=000"),
    } as Parameters<typeof GET>[0]);
    expect(badIdRes.status).toBe(400);
    expect(badIdRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(badIdRes.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");

    // Unknown feature IDs outside core.json are rejected locally with 404 before calling upstream fetch
    const fetchSpy = vi.fn().mockResolvedValue(new Response("Service Unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const unknownRes = await GET({
        request: new Request("https://rowan.fyi/made/chromium-timeline/feature.json?id=123456"),
        url: new URL("https://rowan.fyi/made/chromium-timeline/feature.json?id=123456"),
      } as Parameters<typeof GET>[0]);
      expect(unknownRes.status).toBe(404);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Transient upstream 503 for a known ID returns 502 (no-store) and is never negative-cached as 404
      const knownUrl = "https://rowan.fyi/made/chromium-timeline/feature.json?id=5668291307634688";
      const err1 = await GET({
        request: new Request(knownUrl),
        url: new URL(knownUrl),
      } as Parameters<typeof GET>[0]);
      expect(err1.status).toBe(502);
      expect(err1.headers.get("cache-control")).toBe("no-store");

      const err2 = await GET({
        request: new Request(knownUrl),
        url: new URL(knownUrl),
      } as Parameters<typeof GET>[0]);
      expect(err2.status).toBe(502);
    } finally {
      vi.unstubAllGlobals();
    }

    const methodRes = await ALL({
      request: new Request("https://rowan.fyi/made/chromium-timeline/feature.json", { method: "POST" }),
      url: new URL("https://rowan.fyi/made/chromium-timeline/feature.json"),
    } as Parameters<typeof ALL>[0]);
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get("allow")).toBe("GET, HEAD");
  });

  it("verifies live 2026 dataset integrity, milestone parity, and multi-seed F1 commentary grammar", () => {
    const core = JSON.parse(fs.readFileSync("public/data/chromium-timeline/core.json", "utf8")) as CompactCorePayload;
    const events = JSON.parse(
      fs.readFileSync("public/data/chromium-timeline/events.json", "utf8"),
    ) as CompactEventsPayload;
    const data = hydrateCompactData(core, events);
    const slice = sliceDataset(data, parseMs(data.defaultRange.start), parseMs(data.defaultRange.end), "all");
    const layout = buildTransitWorldLayout(slice);

    expect(data.defaultRange.end).toBe("2026-12-29");
    expect(layout.stations).toHaveLength(16);
    const totalShipped = layout.stations.reduce((acc, st) => acc + st.shippedFeatures.length, 0);
    expect(totalShipped).toBe(284);

    // Zero unshipped features may claim a shippedMilestone (prevents "Chrome M162 · null" in drawer!)
    for (const f of data.features) {
      if (f.shippedDate === null) expect(f.shippedMilestone).toBeNull();
      if (f.shippedMilestone !== null) expect(f.shippedDate).not.toBeNull();
    }
    const webMcp = data.featureById.get(5117755740913664);
    expect(webMcp?.shippedMilestone).toBeNull();
    expect(webMcp?.targetMilestone).toBe(162);

    // Cumulative station tower counts match live getStageAtTime("shipped") with zero drift at every milestone
    let cumulative = 0;
    for (const st of layout.stations) {
      cumulative += st.shippedFeatures.length;
      const hudShipped = slice.features.filter((f) => getStageAtTime(f, st.milestone.stableMs) === "shipped").length;
      expect(hudShipped).toBe(cumulative);
    }

    // All curated headliners & broadcast beats survive the default 2026 slice
    const slicedIds = new Set(slice.features.map((f) => f.id));
    for (const id of HEADLINER_IDS) expect(slicedIds.has(id)).toBe(true);
    for (const beat of BROADCAST_BEATS) {
      if (beat.featureId !== null) expect(slicedIds.has(beat.featureId)).toBe(true);
    }

    // 30-seed F1 commentary stress test against all real 2026 stations: clean punctuation and no leaked removal verbs
    for (let seed = 1; seed <= 30; seed++) {
      let s = (seed * 2654435761) >>> 0;
      const rng = () => {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        return s / 4294967296;
      };
      const cues = buildRunCommentaryScript(layout.stations, slice.startDay, slice.endDay, rng);
      for (const cue of cues) {
        expect(cue.text).not.toContain("—");
        expect(cue.text).not.toContain("..");
        expect(cue.text).not.toContain("…");
        expect(cue.segments.map((seg) => seg.text).join("")).toBe(cue.text);
        if (cue.id.startsWith("m")) {
          expect(cue.segments.some((seg) => seg.isFeature)).toBe(true);
        }
        expect(cue.text).not.toMatch(/retire (?:deprecate|remove|chrome )/i);
        expect(cue.text).not.toMatch(/to a two-week cadence, (?!and\b|with\b|as\b)/i);
      }
    }
  });

  it("keeps 2D camera North-up on mobile portrait and builds clean share URLs with full share text", async () => {
    // Both portrait (mobile) and landscape 2D views must keep pos.z > target.z so the track is never upside down!
    for (const aspect of [0.46, 0.72, 1.6]) {
      const flatCam = computeIdealCamera(true, aspect, false);
      expect(flatCam.pos[2]).toBeGreaterThan(flatCam.target[2]);
      expect(flatCam.pos[0]).toBe(flatCam.target[0]);
    }

    // Mobile portrait Action Cam uses tighter distance/height scaling so cars stay large under 44° portrait FOV
    const mobileScale = computeActionCamPortraitScale(0.46);
    const desktopScale = computeActionCamPortraitScale(1.6);
    expect(mobileScale.dist).toBeLessThan(desktopScale.dist);
    expect(mobileScale.height).toBeLessThan(desktopScale.height);

    // Clean share URLs omit view/theme/cat clutter and only keep dates when non-default
    expect(
      buildCleanShareUrl(
        "https://rowan.fyi",
        "/made/chromium-timeline/",
        "2026-01-01",
        "2026-12-28",
        "2026-01-01",
        "2026-12-28",
      ),
    ).toBe("https://rowan.fyi/made/chromium-timeline/");
    expect(
      buildCleanShareUrl(
        "https://rowan.fyi",
        "/made/chromium-timeline/",
        "2026-03-01",
        "2026-09-01",
        "2026-01-01",
        "2026-12-28",
      ),
    ).toBe("https://rowan.fyi/made/chromium-timeline/?start=2026-03-01&end=2026-09-01");
    expect(
      buildCleanShareUrl(
        "https://rowan.fyi",
        "/made/chromium-timeline/",
        "2026-01-01",
        "2026-12-28",
        "2026-01-01",
        "2026-12-28",
        101,
      ),
    ).toBe("https://rowan.fyi/made/chromium-timeline/?feature=101");

    // Share passes full text + clean URL to navigator.share, and falls back to copying both text + URL
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    const fakeBtn = { textContent: "Share" } as unknown as HTMLButtonElement;
    vi.stubGlobal("window", {
      location: {
        origin: "https://rowan.fyi",
        pathname: "/made/chromium-timeline/",
        href: "https://rowan.fyi/made/chromium-timeline/?view=flat&theme=night",
      },
    });
    try {
      vi.stubGlobal("navigator", { share: shareSpy, canShare: () => true, clipboard: { writeText: writeTextSpy } });
      await triggerShareLink(fakeBtn);
      expect(shareSpy).toHaveBeenCalledTimes(1);
      const sharedArg = shareSpy.mock.calls[0][0] as { title: string; text: string; url?: string };
      expect(sharedArg.url).toBeUndefined();
      expect(sharedArg.text).toContain("retro racing retrospective");
      expect(sharedArg.text).toContain("https://rowan.fyi/made/chromium-timeline/");
      expect(sharedArg.text.endsWith("\n")).toBe(true);
      expect(sharedArg.text).not.toContain("view=flat");

      // Without navigator.share, clipboard fallback copies BOTH share text and clean URL
      vi.stubGlobal("navigator", { clipboard: { writeText: writeTextSpy } });
      await triggerShareLink(fakeBtn);
      expect(writeTextSpy).toHaveBeenCalledTimes(1);
      const copied = writeTextSpy.mock.calls[0][0] as string;
      expect(copied).toContain("retro racing retrospective");
      expect(copied).toContain("https://rowan.fyi/made/chromium-timeline/");
      expect(copied).not.toContain("view=flat");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("acquires, releases, and re-acquires Screen Wake Lock cleanly across play/pause and visibility changes", async () => {
    const releaseSpy = vi.fn().mockResolvedValue(undefined);
    const requestSpy = vi.fn().mockResolvedValue({
      released: false,
      release: releaseSpy,
      addEventListener: vi.fn(),
    });
    let visState = "visible";
    vi.stubGlobal("navigator", { wakeLock: { request: requestSpy } });
    vi.stubGlobal("document", {
      get visibilityState() {
        return visState;
      },
    });
    try {
      const wl = new ScreenWakeLockController();
      wl.sync(true);
      await Promise.resolve();
      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(requestSpy).toHaveBeenCalledWith("screen");
      expect(wl.isActive).toBe(true);

      // Tab hidden releases lock; returning visible re-acquires while race is running
      visState = "hidden";
      wl.handleVisibilityChange();
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(wl.isActive).toBe(false);

      visState = "visible";
      wl.handleVisibilityChange();
      await Promise.resolve();
      expect(requestSpy).toHaveBeenCalledTimes(2);
      expect(wl.isActive).toBe(true);

      // Pausing releases cleanly and does not re-acquire on visibility change
      wl.sync(false);
      expect(releaseSpy).toHaveBeenCalledTimes(2);
      expect(wl.isActive).toBe(false);
      wl.handleVisibilityChange();
      await Promise.resolve();
      expect(requestSpy).toHaveBeenCalledTimes(2);

      wl.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("composes varied F1-style race commentary referencing real milestones and features across runs", () => {
    const { core, events } = makeCompactFixture();
    const data = hydrateCompactData(core, events);
    const slice = sliceDataset(data, parseMs("2026-01-01"), parseMs("2026-12-28"));
    const layout = buildTransitWorldLayout(slice);

    const makeRng = (seed: number) => {
      let s = seed >>> 0;
      return () => {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    };

    const runA = buildRunCommentaryScript(layout.stations, slice.startDay, slice.endDay, makeRng(11));
    const runB = buildRunCommentaryScript(layout.stations, slice.startDay, slice.endDay, makeRng(99));

    expect(runA[0].id).toBe("lights-out");
    expect(runA[runA.length - 1].id).toBe("finish");
    expect(pickPreStartGridLine(makeRng(7)).badge).toBe("GRID");

    const m153A = runA.find((c) => c.id === "m153");
    const m153B = runB.find((c) => c.id === "m153");
    expect(m153A).toBeDefined();
    expect(m153B).toBeDefined();
    expect(m153A?.accent).toBe("express");
    expect(m153A?.text).toContain("M153");
    expect(m153A?.text).toContain("Sample Web Feature");

    // Different seeds compose different commentary phrasing on separate runs
    expect(runA.map((c) => c.text).join("|")).not.toBe(runB.map((c) => c.text).join("|"));

    // No em-dashes in generated commentary lines
    for (const cue of [...runA, ...runB]) {
      expect(cue.text).not.toContain("—");
    }

    // Playhead resolution advances cleanly from start -> milestone -> finish
    expect(resolveCommentaryAtDay(runA, slice.startDay)?.id).toBe("lights-out");
    expect(resolveCommentaryAtDay(runA, 982)?.id).toBe("m153");
    expect(resolveCommentaryAtDay(runA, slice.endDay + 2)?.id).toBe("finish");

    // Deprecation stations strip repetitive "Deprecate and Remove:" prefixes cleanly
    const removalStations = layout.stations.map((st) =>
      st.milestone.mstone === 153
        ? {
            ...st,
            shippedFeatures: [
              {
                ...data.features[0],
                id: 9001,
                name: "Deprecate and Remove: Protected Audience",
                featureType: "deprecation" as const,
              },
              {
                ...data.features[1],
                id: 9002,
                name: "Deprecate and Remove Shared Storage API",
                featureType: "deprecation" as const,
              },
            ],
          }
        : st,
    );
    const remRun = buildRunCommentaryScript(removalStations, slice.startDay, slice.endDay, makeRng(42));
    const remM153 = remRun.find((c) => c.id === "m153");
    expect(remM153?.text).toContain("Protected Audience");
    expect(remM153?.text).toContain("Shared Storage API");
    expect(remM153?.text).not.toMatch(/Deprecate and Remove/i);
  });
});
