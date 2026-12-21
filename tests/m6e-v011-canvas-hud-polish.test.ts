import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DIMMED_COLLISION_PILL_ALPHA,
  makeCenteredScreenRect,
  placeRayMidpointCallout,
  placeTerrainElevationPill,
  placeUnitZMicroTag,
  pointInScreenPolygon,
  screenRectsOverlap,
  type ScreenRect,
} from "../src/engine/canvas/labelDecollision";
import { computeSightlineMidpointPillPlacement } from "../src/engine/canvas/drawOverlays";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Point2D } from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  evaluateLastBotActionLifecycle,
  MemoizedAiPreviewCache,
  type LastBotActionRecord,
} from "../src/rulesets/v1_0/sparringController";
import {
  computeBottomHudClearancePx,
  DEFAULT_BOTTOM_HUD_CLEARANCE_PX,
} from "../src/ui/bottomHudClearance";

function readBundledStylesFollowingImports(entryCssPath: string): string {
  const dir = path.dirname(entryCssPath);
  const entry = fs.readFileSync(entryCssPath, "utf8");
  const chunks: string[] = [entry];
  const importRe = /@import\s+["']([^"']+)["']\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(entry)) !== null) {
    const resolved = path.resolve(dir, match[1]);
    chunks.push(fs.readFileSync(resolved, "utf8"));
  }
  return chunks.join("\n");
}

function makeSyntheticMatchState(): MatchState {
  const st = createBlankMatchState(v1_0Ruleset);
  st.turn = 1;
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    seed: 1337,
    controllers: {
      south: "human",
      north: "ai",
    },
    boardWidth: 36,
    boardHeight: 36,
    terrainDensity: "standard",
    symmetry: "rotational_180",
  };
  st.scenarioState = {
    scenarioId: "claim_no_mans_land",
    phase: "activation",
    initiativeWinner: "north",
    firstActivationSide: "north",
    vp: { south: 0, north: 0 },
    turnHistory: [],
    deployment: {
      rollOffWinner: "north",
      nextSide: "south",
      wave: "standard",
      infiltratorBandInches: 6,
      infiltratorMode: "standard",
    },
  };
  st.rosters.south.profiles.push({
    id: "south_mhi",
    side: "south",
    name: "Mechanised Heavy Infantry",
    code: "MHI",
    factionId: "new_antioch",
    base: { kind: "round", diameterMm: 40 },
    silhouetteHeight: 2.0,
    move: 6,
    ranged: 1,
    melee: 0,
    armour: -2,
    fly: false,
    keywords: [],
    weapons: [],
    equipment: [],
    abilities: [],
    auras: [],
    ducats: 120,
    glory: 0,
  });
  st.rosters.north.profiles.push({
    id: "north_pr",
    side: "north",
    name: "Arch-Praetor Samael",
    code: "PR",
    factionId: "court_of_the_seven_headed_serpent",
    base: { kind: "round", diameterMm: 50 },
    silhouetteHeight: 2.6,
    move: 8,
    ranged: 3,
    melee: 3,
    armour: -2,
    fly: true,
    keywords: ["ELITE"],
    weapons: [],
    equipment: [],
    abilities: [],
    auras: [],
    ducats: 200,
    glory: 0,
  });
  st.units.south_mhi = {
    x: 10,
    y: 4,
    z: 0,
    rot: 0,
    flags: [],
    markers: {},
  };
  st.units.north_pr = {
    x: 20,
    y: 28,
    z: 0,
    rot: 180,
    flags: ["activated"],
    markers: {},
  };
  return st;
}

describe("Milestone M6E (v0.1.1) — Canvas Label De-Collision, #bot-last-action-pill & Toast Clearance", () => {
  it("1. Screen-space terrain elevation, compound ramp, unit z-tag & ray-midpoint de-collision", () => {
    // A) Unit rect overlapping a terrain `z+2.5"` pill nudges the terrain pill to a non-overlapping polygon-interior candidate
    const platformPoly: Point2D[] = [
      { x: 100, y: 100 },
      { x: 260, y: 100 },
      { x: 260, y: 220 },
      { x: 100, y: 220 },
    ];
    const unitAtAnchor = makeCenteredScreenRect(180, 160, 44, 44, {
      kind: "unit",
      id: "u_lt",
      text: "LT",
    });

    const nudgedElev = placeTerrainElevationPill({
      anchor: { x: 180, y: 160 },
      width: 46,
      height: 14,
      polygonScreen: platformPoly,
      occupiedRects: [unitAtAnchor],
      meta: { kind: "terrain_elev", text: 'Z +2.5"' },
    });
    assert.equal(nudgedElev.nudged, true, "Terrain pill must nudge off unit center");
    assert.equal(nudgedElev.collidedFallback, false);
    assert.equal(nudgedElev.dimmed, false);
    assert.equal(nudgedElev.alpha, 1);
    assert.equal(
      pointInScreenPolygon({ x: nudgedElev.x, y: nudgedElev.y }, platformPoly),
      true,
      "Nudged elevation pill center must remain inside the terrain polygon"
    );
    assert.equal(
      screenRectsOverlap(nudgedElev.rect, unitAtAnchor, 2),
      false,
      "Nudged elevation pill must not overlap the unit rect"
    );

    // Determinism check (zero frame-to-frame jitter on identical inputs)
    const nudgedRepeat = placeTerrainElevationPill({
      anchor: { x: 180, y: 160 },
      width: 46,
      height: 14,
      polygonScreen: platformPoly,
      occupiedRects: [unitAtAnchor],
      meta: { kind: "terrain_elev", text: 'Z +2.5"' },
    });
    assert.deepEqual(
      { x: nudgedRepeat.x, y: nudgedRepeat.y },
      { x: nudgedElev.x, y: nudgedElev.y }
    );

    // B) Crowded small platform with multiple units covering all interior space gracefully dims pill to ~0.22
    const tinyPlatformPoly: Point2D[] = [
      { x: 140, y: 140 },
      { x: 220, y: 140 },
      { x: 220, y: 190 },
      { x: 140, y: 190 },
    ];
    const crowdedUnits: ScreenRect[] = [
      makeCenteredScreenRect(160, 165, 48, 48, { kind: "unit", id: "u1", text: "CR" }),
      makeCenteredScreenRect(200, 165, 48, 48, { kind: "unit", id: "u2", text: "LT" }),
    ];
    const dimmedElev = placeTerrainElevationPill({
      anchor: { x: 180, y: 165 },
      width: 46,
      height: 14,
      polygonScreen: tinyPlatformPoly,
      occupiedRects: crowdedUnits,
      meta: { kind: "terrain_elev", text: 'Z +2.5"' },
    });
    assert.equal(dimmedElev.collidedFallback, true);
    assert.equal(dimmedElev.dimmed, true);
    assert.equal(dimmedElev.alpha, DIMMED_COLLISION_PILL_ALPHA);
    assert.ok(dimmedElev.alpha <= 0.25 && dimmedElev.alpha >= 0.18);

    // C) Two overlapping compound terrain pills (`Z +3"` and `Ramp -> +3"`) resolve to non-intersecting ScreenRects
    const deckPoly: Point2D[] = [
      { x: 300, y: 120 },
      { x: 420, y: 120 },
      { x: 420, y: 200 },
      { x: 300, y: 200 },
    ];
    const rampPoly: Point2D[] = [
      { x: 320, y: 150 },
      { x: 410, y: 150 },
      { x: 410, y: 210 },
      { x: 320, y: 210 },
    ];
    const deckPlaced = placeTerrainElevationPill({
      anchor: { x: 360, y: 165 },
      width: 44,
      height: 14,
      polygonScreen: deckPoly,
      occupiedRects: [],
      meta: { kind: "terrain_elev", text: 'Z +3"' },
    });
    const rampPlaced = placeTerrainElevationPill({
      anchor: { x: 360, y: 165 },
      width: 68,
      height: 14,
      polygonScreen: rampPoly,
      occupiedRects: [deckPlaced.rect],
      tangentDir: { x: 1, y: 0 },
      normalDir: { x: 0, y: 1 },
      outsideTolerancePx: 10,
      meta: { kind: "terrain_ramp", text: '⇈ RAMP →+3"' },
    });
    assert.equal(rampPlaced.collidedFallback, false);
    assert.equal(
      screenRectsOverlap(deckPlaced.rect, rampPlaced.rect, 2),
      false,
      'Compound "Z +3"" and "Ramp -> +3"" pills must never intersect'
    );

    // D) Per-unit `z+2.5"` micro-tag nudges clear of an adjacent unit's base disc / OoA marker
    const neighborDisc = makeCenteredScreenRect(240, 165, 36, 36, {
      kind: "unit",
      id: "u_ooa",
      text: "OOA",
    });
    const zTagPlaced = placeUnitZMicroTag({
      unitId: "u_cr",
      unitCenter: { x: 200, y: 160 },
      rxPx: 16,
      ryPx: 16,
      isDown: false,
      pillWidth: 38,
      pillHeight: 14,
      otherUnitRects: [neighborDisc],
      placedTagRects: [],
    });
    assert.equal(zTagPlaced.nudged, true);
    assert.equal(
      screenRectsOverlap(zTagPlaced.rect, neighborDisc, 2),
      false,
      "Unit z+2.5\" micro-tag must not overlap neighboring unit disc / OoA marker"
    );

    // E) Ray-midpoint callout colliding with a `Move+Dash 12.0"` ring label shifts cleanly to a 30%/70% ray fallback
    const ringLabelRect = makeCenteredScreenRect(400, 300, 108, 15, {
      kind: "ring_label",
      text: 'Move+Dash 12.0"',
    });
    const rayCallout = placeRayMidpointCallout({
      p1: { x: 100, y: 300 },
      p2: { x: 700, y: 300 },
      pillWidth: 120,
      pillHeight: 22,
      occupiedRects: [ringLabelRect],
      defaultOffsetY: 0,
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    assert.equal(rayCallout.nudged, true);
    assert.ok(
      Math.abs(rayCallout.rayT - 0.3) < 1e-6 || Math.abs(rayCallout.rayT - 0.7) < 1e-6,
      `Expected deterministic 30% or 70% ray fallback, got rayT=${rayCallout.rayT}`
    );
    assert.equal(
      screenRectsOverlap(rayCallout.rect, ringLabelRect, 3),
      false,
      'Ray callout must not overlap "Move+Dash 12.0"" ring label'
    );

    // Wide callout on a tighter horizontal ray also clears via 30%/70% + vertical pill-height nudge
    const tightRayCallout = placeRayMidpointCallout({
      p1: { x: 220, y: 300 },
      p2: { x: 580, y: 300 },
      pillWidth: 164,
      pillHeight: 22,
      occupiedRects: [ringLabelRect],
      defaultOffsetY: 0,
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    assert.equal(tightRayCallout.nudged, true);
    assert.ok(
      Math.abs(tightRayCallout.rayT - 0.3) < 1e-6 ||
        Math.abs(tightRayCallout.rayT - 0.7) < 1e-6
    );
    assert.equal(
      screenRectsOverlap(tightRayCallout.rect, ringLabelRect, 3),
      false
    );

    // Also verify sightline midpoint helper honors extraObstacleRects (ring labels) with 30%/70% ray fallback
    const sightlinePlaced = computeSightlineMidpointPillPlacement({
      p1: { x: 160, y: 300 },
      p2: { x: 640, y: 300 },
      pillWidth: 150,
      pillHeight: 22,
      defaultOffsetY: 0,
      obstacles: [],
      extraObstacleRects: [ringLabelRect],
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    assert.equal(sightlinePlaced.displaced, true);
    const sightlineRect = makeCenteredScreenRect(
      sightlinePlaced.x,
      sightlinePlaced.y,
      150,
      22
    );
    assert.equal(
      screenRectsOverlap(sightlineRect, ringLabelRect, 2),
      false,
      "Sightline midpoint pill must clear Move+Dash ring label"
    );
  });

  it("2. #bot-last-action-pill stays visible during handoff & inspection, then auto-dismisses on human activation, Undo, manual ✕, or Clear Table", () => {
    const baseState = makeSyntheticMatchState();
    const record: LastBotActionRecord = {
      side: "north",
      unitId: "north_pr",
      unitCode: "PR",
      unitName: "Arch-Praetor Samael",
      steps: ["Shot Serpent Assault Gun → Crit 12 (+2D)", "Moved", "Dashed"],
      summaryText:
        "[PR] Arch-Praetor Samael — Shot Serpent Assault Gun → Crit 12 (+2D) + Moved + Dashed",
      turn: 1,
      completedAtRev: 12,
      completedAtUndoCount: 3,
      matchSeed: 1337,
    };

    // 2a. Stays visible immediately after bot turn ends (activeActivation === null)
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: baseState,
        undoCount: 3,
      }),
      "visible"
    );

    // 2b. Stays visible during passive unit selection/inspection (activeActivation still null)
    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(baseState);
    store.selectUnit("south_mhi");
    assert.equal(store.getState().activeActivation, null);
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: store.getState(),
        undoCount: 3,
      }),
      "visible"
    );
    store.selectUnit("north_pr");
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: store.getState(),
        undoCount: 3,
      }),
      "visible"
    );

    // 2c. Auto-dismisses the moment a human-controlled unit activates
    store.startUnitActivation({
      unitId: "south_mhi",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    assert.equal(store.getState().activeActivation?.unitId, "south_mhi");
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: store.getState(),
        undoCount: 4,
      }),
      "dismiss_human_activation"
    );

    // 2d. Clears on Undo back past that bot action
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: baseState,
        undoCount: 2,
      }),
      "clear_reset_or_undo"
    );

    // 2e. Clears on Clear Table (matchConfig == null)
    const cleared = createBlankMatchState(v1_0Ruleset);
    assert.equal(
      evaluateLastBotActionLifecycle({
        record,
        dismissed: false,
        state: cleared,
      }),
      "clear_reset_or_undo"
    );

    // 2f. Manual ✕ dismiss via MemoizedAiPreviewCache & auto-dismiss latch
    const cache = new MemoizedAiPreviewCache();
    (cache as unknown as { lastBotAction: LastBotActionRecord | null }).lastBotAction = {
      ...record,
      completedAtUndoCount: 1,
    };
    const liveStore = new EngineStore(v1_0Ruleset);
    liveStore.replaceMatchState(baseState);
    assert.ok(cache.getLastBotAction(liveStore), "Visible before human activation");

    // Passive selection does not dismiss
    liveStore.selectUnit("south_mhi");
    assert.ok(cache.getLastBotAction(liveStore), "Remains visible on passive selection");

    // Human activation auto-dismisses & latches dismissed even after ending activation
    liveStore.startUnitActivation({
      unitId: "south_mhi",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    assert.equal(
      cache.getLastBotAction(liveStore),
      null,
      "Must auto-dismiss as soon as a human unit activates"
    );
    liveStore.endUnitActivation();
    assert.equal(
      cache.getLastBotAction(liveStore),
      null,
      "Auto-dismiss must stay latched until next Bot activation"
    );

    // Manual ✕ dismiss & Clear Table
    (cache as unknown as { lastBotAction: LastBotActionRecord | null; lastBotActionDismissed: boolean }).lastBotAction = {
      ...record,
      completedAtUndoCount: 1,
    };
    (cache as unknown as { lastBotActionDismissed: boolean }).lastBotActionDismissed = false;
    cache.dismissLastBotAction();
    assert.equal(cache.getLastBotAction(liveStore), null);
  });

  it("3. Bottom-HUD clearance math and @import-aware stylesheet contract", () => {
    // A) Dynamic bottom-HUD clearance calculator
    assert.equal(
      computeBottomHudClearancePx({
        stageBottomPx: 900,
        stageHeightPx: 860,
        bottomHudRect: null,
      }),
      DEFAULT_BOTTOM_HUD_CLEARANCE_PX
    );

    // Human turn prompt + bot pill (~94px tall, bottom 10px from stage bottom) -> clearance floats 12px above top edge
    const clearanceWithPrompt = computeBottomHudClearancePx({
      stageBottomPx: 900,
      stageHeightPx: 860,
      bottomHudRect: { top: 796, bottom: 890, height: 94 },
    });
    assert.equal(clearanceWithPrompt, 116);

    // Top-docked BenchTourBar must NOT inflate bottom toast clearance
    const clearanceWithTopTour = computeBottomHudClearancePx({
      stageBottomPx: 900,
      stageHeightPx: 860,
      bottomHudRect: null,
      extraBottomBarRects: [{ top: 68, bottom: 112, height: 44 }],
    });
    assert.equal(clearanceWithTopTour, DEFAULT_BOTTOM_HUD_CLEARANCE_PX);

    // B) @import-aware CSS contract across src/style.css -> src/styles/*.css
    const bundledCss = readBundledStylesFollowingImports(
      path.resolve("src/style.css")
    );

    const botPillBlock = /\.bot-last-action-pill\s*\{([^}]+)\}/.exec(bundledCss);
    assert.ok(botPillBlock, "Must define .bot-last-action-pill rule");
    assert.match(
      botPillBlock[1],
      /width\s*:\s*fit-content\s*;/,
      ".bot-last-action-pill must declare width: fit-content"
    );
    assert.match(
      botPillBlock[1],
      /max-width\s*:\s*calc\(100%\s*-\s*24px\)\s*;/,
      ".bot-last-action-pill must declare max-width: calc(100% - 24px)"
    );
    assert.match(
      botPillBlock[1],
      /margin-inline\s*:\s*auto\s*;/,
      ".bot-last-action-pill must center via margin-inline: auto"
    );

    const toastBlock = /\.toast-container\s*\{([^}]+)\}/.exec(bundledCss);
    assert.ok(toastBlock, "Must define .toast-container rule");
    assert.match(
      toastBlock[1],
      /bottom\s*:\s*var\(--bottom-hud-clearance\s*,\s*12px\)\s*;/,
      ".toast-container must bind bottom to var(--bottom-hud-clearance, 12px)"
    );
    assert.match(
      toastBlock[1],
      /pointer-events\s*:\s*none\s*;/,
      ".toast-container must keep pointer-events: none so bottom bar buttons stay clickable"
    );
  });
});
