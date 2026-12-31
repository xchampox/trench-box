import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  formatTerrainTagLabel,
  formatTerrainTagsForDisplay,
  isInternalProceduralTerrainTag,
  shouldShowDzReshapeTooltip,
} from "../src/engine/canvas/canvasTypes";
import { computeOpenClimbBadgeInches } from "../src/engine/canvas/drawOverlays";
import {
  distance2D,
  evaluateMovePath3D,
  mmToInches,
  type UnitFootprint3D,
} from "../src/engine/geometry";
import {
  computePolygonUnsignedArea,
  despeckleMovementMarginGrid,
  isPointInsideMovementContour,
  MovementContourCache,
  sampleMovementContourReachAlongRay,
} from "../src/engine/movementContour";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";

function makeBox(
  id: string,
  presetId: string,
  floorZ: number,
  blockingZ: number,
  tags: string[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
): TerrainPiece {
  return {
    id,
    label: id,
    presetId,
    floorZ,
    blockingZ,
    tags,
    points: [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ],
  };
}

function makeTestProfile(opts: {
  id: string;
  side: "south" | "north";
  code: string;
  mm?: number;
  move?: number;
  fly?: boolean;
}): UnitProfile {
  const mm = opts.mm ?? 32;
  return {
    id: opts.id,
    side: opts.side,
    code: opts.code,
    name: opts.code,
    unitType: "infantry",
    base: { kind: "round", mm },
    silhouetteHeight: mm >= 60 ? 3.0 : mm >= 40 ? 2.0 : 1.5,
    move: opts.move ?? 6,
    fly: Boolean(opts.fly),
    keywords: opts.fly ? ["FLYING"] : [],
    auras: [],
  };
}

function makeTestState(
  profiles: UnitProfile[],
  placements: Record<string, { x: number; y: number; z: number; rot?: number }>,
  terrain: TerrainPiece[]
): MatchState {
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  state.terrain = terrain;
  for (const p of profiles) {
    state.rosters[p.side].profiles.push(p);
    const pos = placements[p.id];
    if (pos) {
      state.units[p.id] = {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        rot: pos.rot ?? 0,
        markers: {},
        flags: [],
      };
    }
  }
  return state;
}

describe("Milestone M7B.1 — RAW v1.1 2.5D Vertical Movement, Safe Walk vs Gap Jump, Accurate Open Climb Pill & Dynamic 1st Movement Ring", () => {
  it("1. charges +ΔZ on ascending open_trench (-2.0\" -> 0\") with 0 Risky rolls, free +R lip placement, and p. 17 horizontal displacement cap across 25mm and 60mm bases", () => {
    const trench = makeBox(
      "trench_south",
      "trench",
      -2.0,
      0,
      ["cover", "trench"],
      { minX: 12, maxX: 24, minY: 16, maxY: 22 }
    );

    // A) 25mm round base (R = 0.492", 2R = 0.984") starting 2.0" south of north lip (y=20 -> y=22 lip -> y=24)
    const r25 = mmToInches(25) * 0.5;
    const exit25 = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 20 },
        { x: 18, y: 24 },
      ],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench],
      movementRules: v1_0Ruleset.movement,
    });
    // d_approach = (2.0 - R), climb = +2.0", free lip placement +R, post-lip = (2.0 - R) -> 4.0 - 2R + 2.0 = 5.016"
    const expected25 = 4.0 - 2 * r25 + 2.0;
    assert.equal(exit25.landingZ, 0);
    assert.equal(exit25.isClamped, false);
    assert.equal(exit25.climbEvents.length, 0);
    assert.equal(exit25.openClimbEvents.length, 1);
    assert.equal(exit25.openClimbEvents[0].edgeKind, "open_trench");
    assert.equal(exit25.openClimbEvents[0].climbHeight, 2.0);
    assert.equal(exit25.openClimbEvents[0].requiresRiskyRoll, false);
    assert.equal(exit25.totalClimbCost, 2.0);
    assert.ok(
      Math.abs(exit25.effectiveMoveDist - expected25) < 1e-3,
      `Expected ~${expected25.toFixed(3)}", got ${exit25.effectiveMoveDist.toFixed(3)}"`
    );
    assert.ok(
      distance2D({ x: 18, y: 20 }, exit25.landingPos) <= 6.0 + 1e-3
    );

    // B) 60mm round base (R = 1.181", 2R = 2.362" > 2.0" climb):
    //    Starting flush against the north inner wall (y = 22 - R = 20.819") and dragging 6.4" North to y = 27.219"
    //    must be capped by Rulebook p. 17 so final horizontal base displacement <= 6.00" (never gaining net reach off a shallow climb!)
    const r60 = mmToInches(60) * 0.5;
    const start60 = { x: 18, y: 22 - r60 };
    const exit60Far = evaluateMovePath3D({
      rawPoints: [start60, { x: 18, y: start60.y + 6.4 }],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 3.0,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench],
      movementRules: v1_0Ruleset.movement,
    });
    const disp60Far = distance2D(start60, exit60Far.landingPos);
    assert.equal(exit60Far.landingZ, 0);
    assert.equal(exit60Far.isClamped, true);
    assert.equal(exit60Far.climbEvents.length, 0);
    assert.ok(
      disp60Far <= 6.0 + 1e-3,
      `60mm base must not exceed 6.0" horizontal displacement under p. 17 (got ${disp60Far.toFixed(3)}")`
    );

    // Even when effectiveMoveDist would otherwise be <= 6.0" (e.g. 6.25" horiz -> 6.25 - 2.362 + 2.0 = 5.888" <= 6.0"),
    // p. 17 still clamps horizontal displacement <= 6.00"!
    const exit60Sneaky = evaluateMovePath3D({
      rawPoints: [start60, { x: 18, y: start60.y + 6.25 }],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 3.0,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench],
      movementRules: v1_0Ruleset.movement,
    });
    const disp60Sneaky = distance2D(start60, exit60Sneaky.landingPos);
    assert.equal(exit60Sneaky.isClamped, true);
    assert.ok(
      disp60Sneaky <= 6.0 + 1e-3,
      `60mm base sneaky shallow climb must be clamped <= 6.0" (got ${disp60Sneaky.toFixed(3)}")`
    );
  });

  it("2. treats descending open_trench (0\" -> -2.0\") as a free <3\" Jump Down (0\" cost, 0 openClimbEvents) and reports +4.0\" (not +6.0\") on multi-trench traverse", () => {
    const trenchA = makeBox(
      "trench_a",
      "trench",
      -2.0,
      0,
      ["cover", "trench"],
      { minX: 12, maxX: 24, minY: 14, maxY: 17 }
    );
    // Second trench 3.2" wide (> 3.0" max Gap Jump for 6" Move) separated by a 1.0" parapet strip [17..18]
    const trenchB = makeBox(
      "trench_b",
      "trench",
      -2.0,
      0,
      ["cover", "trench"],
      { minX: 12, maxX: 24, minY: 18, maxY: 21.2 }
    );

    // A) Dropping 0" -> -2.0" into trenchA: 0" vertical cost, 0 Fall, 0 openClimbEvents, 0 badge climb!
    const dropIn = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 12 },
        { x: 18, y: 15.5 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trenchA],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(dropIn.landingZ, -2.0);
    assert.equal(dropIn.totalClimbCost, 0);
    assert.equal(dropIn.fallEvents.length, 0);
    assert.equal(dropIn.climbEvents.length, 0);
    assert.equal(dropIn.openClimbEvents.length, 0);
    assert.equal(computeOpenClimbBadgeInches(dropIn.openClimbEvents), 0);
    assert.ok(Math.abs(dropIn.effectiveMoveDist - 3.5) < 1e-4);

    // B) Multi-trench traverse: -2.0" (y=16.2) -> 0" (y=17..18) -> -2.0" (y=18..21.2) -> 0" (y=21.95)
    //    2D distance = 5.75", two +2.0" upward trench climbs + one free -2.0" drop!
    //    Must exceed 6.0" Move budget and report +4.0" upward open climb (NEVER +6.0"!)
    const multiTraverse = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 16.2 },
        { x: 18, y: 21.95 },
      ],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trenchA, trenchB],
      movementRules: v1_0Ruleset.movement,
    });
    assert.ok(
      multiTraverse.effectiveMoveDist > 6.0,
      `Multi-trench 5.75" 2D traverse with 2 upward climbs must exceed 6.0" (got ${multiTraverse.effectiveMoveDist.toFixed(2)}")`
    );
    assert.equal(multiTraverse.isClamped, true);
    assert.equal(multiTraverse.totalClimbCost, 4.0);
    assert.equal(
      computeOpenClimbBadgeInches(multiTraverse.previewOpenClimbEvents),
      4.0,
      "Badge math must count only the two +2.0\" upward climbs (+4.0\"), never the free -2.0\" drop (+6.0\")"
    );

    // Unclamped check with 9.0" budget confirms live openClimbEvents also sum to exact +4.0"
    const multiUnclamped = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 16.2 },
        { x: 18, y: 21.95 },
      ],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 9.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trenchA, trenchB],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(multiUnclamped.isClamped, false);
    assert.equal(multiUnclamped.landingZ, 0);
    assert.equal(multiUnclamped.openClimbEvents.length, 2);
    assert.equal(computeOpenClimbBadgeInches(multiUnclamped.openClimbEvents), 4.0);
  });

  it("3. charges 3D Euclidean slope length sqrt(Δxy^2 + Δz^2) on ascending open_slope ramps and 0 extra vertical cost on descending ramps", () => {
    // Classic 3-4-5 ramp: 4.0" horizontal ramp (y=16..20, floorZ=1.5", tags=["slope","ramp"])
    // bridging z=0" ground (y<16) to a z=+3.0" upper platform (y=20..26)
    const ramp = makeBox(
      "ramp_345",
      "hill",
      1.5,
      1.5,
      ["elevated", "slope", "ramp"],
      { minX: 16, maxX: 22, minY: 16, maxY: 20 }
    );
    const upperDeck = makeBox(
      "upper_deck_3",
      "ruin",
      3.0,
      3.0,
      ["elevated", "climbable"],
      { minX: 16, maxX: 22, minY: 20, maxY: 26 }
    );

    // Ascent: 1.0" flat (15->16) + 4.0" ramp rising 3.0" (sqrt(4^2+3^2)=5.0") + 1.0" on deck (20->21) = 7.00" exact!
    const rampUp = evaluateMovePath3D({
      rawPoints: [
        { x: 19, y: 15 },
        { x: 19, y: 21 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ramp, upperDeck],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(rampUp.landingZ, 3.0);
    assert.equal(rampUp.isClamped, false);
    assert.equal(rampUp.climbEvents.length, 0);
    assert.ok(
      Math.abs(rampUp.effectiveMoveDist - 7.0) < 1e-3,
      `Expected exact 1.0 + sqrt(4^2+3^2) + 1.0 = 7.00", got ${rampUp.effectiveMoveDist.toFixed(4)}"`
    );
    assert.ok(Math.abs(rampUp.totalClimbCost - 1.0) < 1e-3);
    assert.equal(computeOpenClimbBadgeInches(rampUp.openClimbEvents), 3.0);

    // Descent back down the exact same ramp: 6.0" 2D horizontal distance -> 6.00" exact (0 extra vertical cost, 0 Fall, 0 openClimbEvents)!
    const rampDown = evaluateMovePath3D({
      rawPoints: [
        { x: 19, y: 21 },
        { x: 19, y: 15 },
      ],
      startZ: 3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ramp, upperDeck],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(rampDown.landingZ, 0);
    assert.equal(rampDown.isClamped, false);
    assert.equal(rampDown.fallEvents.length, 0);
    assert.equal(rampDown.climbEvents.length, 0);
    assert.equal(rampDown.openClimbEvents.length, 0);
    assert.equal(rampDown.totalClimbCost, 0);
    assert.ok(
      Math.abs(rampDown.effectiveMoveDist - 6.0) < 1e-4,
      `Descending ramp must charge exact 2D 6.00", got ${rampDown.effectiveMoveDist.toFixed(4)}"`
    );
  });

  it("4. defaults narrow -2.0\" trench crossing to roll-free Safe Walk-Through when walkCost <= budget, and switches to Risky Gap Jump when jumpCost <= budget < walkCost or floor is hazardous/occupied", () => {
    // 2.0"-wide, -2.0"-deep open trench [y=16..18]: legally jumpable by a 6" mover (maxGap = 3.0", 25mm base diam = 0.984")
    const narrowTrench = makeBox(
      "narrow_trench",
      "trench",
      -2.0,
      0,
      ["cover", "trench"],
      { minX: 12, maxX: 24, minY: 16, maxY: 18 }
    );
    const base25 = { kind: "round" as const, mm: 25 };

    // A) Short cross (y=14.5 -> y=19.2, 4.7" 2D): walkCost = 4.7 - 0.984 + 2.0 = 5.716" <= 6.0" -> Safe Walk-Through (0 Risky rolls)!
    const safeWalk = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14.5 },
        { x: 18, y: 19.2 },
      ],
      startZ: 0,
      rot: 0,
      base: base25,
      effHeight: 1.5,
      maxMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(safeWalk.landingZ, 0);
    assert.equal(safeWalk.isClamped, false);
    assert.equal(safeWalk.gapJumpEvents.length, 0);
    assert.equal(safeWalk.climbEvents.length, 0);
    assert.equal(safeWalk.openClimbEvents.length, 1);
    assert.equal(safeWalk.openClimbEvents[0].edgeKind, "open_trench");

    // B) Extended cross (y=14.5 -> y=20.0, 5.5" 2D):
    //    walkCost = 5.5 - 0.984 + 2.0 = 6.516" > 6.0", while jumpCost = 5.5 - 0.984 = 4.516" <= 6.0"
    //    -> Automatically switches to Risky Gap Jump!
    const extendedJump = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14.5 },
        { x: 18, y: 20.0 },
      ],
      startZ: 0,
      rot: 0,
      base: base25,
      effHeight: 1.5,
      maxMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(extendedJump.landingZ, 0);
    assert.equal(extendedJump.isClamped, false);
    assert.equal(extendedJump.gapJumpEvents.length, 1);
    assert.ok(Math.abs(extendedJump.gapJumpEvents[0].gapWidthInches - 2.0) < 0.05);
    assert.equal(extendedJump.openClimbEvents.length, 0);

    // C) Hazardous (DANGEROUS) trench floor switches to Risky Gap Jump even at short 4.7" reach so model avoids Dangerous entry!
    const dangerousTrench = makeBox(
      "dangerous_trench",
      "trench",
      -2.0,
      0,
      ["cover", "trench", "dangerous"],
      { minX: 12, maxX: 24, minY: 16, maxY: 18 }
    );
    const jumpHazard = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14.5 },
        { x: 18, y: 19.2 },
      ],
      startZ: 0,
      rot: 0,
      base: base25,
      effHeight: 1.5,
      maxMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [dangerousTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(jumpHazard.gapJumpEvents.length, 1);
    assert.equal(jumpHazard.dangerousTerrainEvents.length, 0);

    // D) Occupied trench floor (blocker standing inside the trench) switches to Risky Gap Jump even at short 4.7" reach!
    const blockerInTrench: UnitFootprint3D = {
      id: "enemy_in_trench",
      side: "north",
      center: { x: 18, y: 17.0 },
      rot: 0,
      base: { kind: "round", mm: 32 },
      z: -2.0,
      effHeight: 1.5,
    };
    const jumpOccupied = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14.5 },
        { x: 18, y: 19.2 },
      ],
      startZ: 0,
      rot: 0,
      base: base25,
      effHeight: 1.5,
      maxMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
      blockers: [blockerInTrench],
      enemyEngagementBuffer: {
        opposingSide: "north",
        bufferInches: 1.0,
      },
    });
    assert.equal(jumpOccupied.gapJumpEvents.length, 1);
  });

  it("5. shrinks dynamic 1st movement ring across trench climbs, DIFFICULT craters, sheer ledges & enemy 1\" zones, preserves full FLYING air reach, hits pose-keyed cache on repeated reads, and matches hover validation", () => {
    // North (+Y): -2.0" sunken trench [y=20..22] -> shrinks ground reach northward!
    const northTrench = makeBox(
      "trench_n",
      "trench",
      -2.0,
      0,
      ["cover", "trench"],
      { minX: 12, maxX: 24, minY: 20, maxY: 22 }
    );
    // East (+X): DIFFICULT crater [x=20..25] -> 2x cost shrinks ground reach eastward!
    const eastCrater = makeBox(
      "crater_e",
      "difficult",
      0,
      0,
      ["difficult", "cover"],
      { minX: 20, maxX: 25, minY: 15, maxY: 19 }
    );
    // West (-X): +3.5" sheer ruin wall [x=11..15] -> Risky Climb shrinks roll-free safe reach westward!
    const westRuin = makeBox(
      "ruin_w",
      "ruin",
      3.5,
      3.5,
      ["elevated", "climbable", "blocking"],
      { minX: 11, maxX: 15, minY: 15, maxY: 19 }
    );
    // South (-Y): Open flat ground (full 6.0" reach!)

    const groundUnit = makeTestProfile({
      id: "u_ground",
      side: "south",
      code: "GRD",
      mm: 25,
      move: 6,
      fly: false,
    });
    const flyUnit = makeTestProfile({
      id: "u_fly",
      side: "south",
      code: "FLY",
      mm: 25,
      move: 6,
      fly: true,
    });
    const enemyUnit = makeTestProfile({
      id: "u_enemy",
      side: "north",
      code: "ENM",
      mm: 32,
      move: 6,
      fly: false,
    });

    const state = makeTestState(
      [groundUnit, flyUnit, enemyUnit],
      {
        u_ground: { x: 18, y: 17, z: 0 },
        u_fly: { x: 18, y: 17, z: 0 },
        // Enemy sits Southeast at (21.5, 13.5, z=0) inside groundUnit's 6" radius
        u_enemy: { x: 21.5, y: 13.5, z: 0 },
      },
      [northTrench, eastCrater, westRuin]
    );

    const cache = new MovementContourCache();

    // Remove u_fly from board while inspecting u_ground so they don't occupy the exact same center
    delete state.units["u_fly"];

    const res1 = cache.getContour({
      state,
      ruleset: v1_0Ruleset,
      unitId: "u_ground",
      anchorPos: { x: 18, y: 17 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
      enforceEnemyEngagementBuffer: true,
    });
    assert.ok(res1.contour, "Expected non-null dynamic movement contour");
    assert.equal(res1.fromCache, false);
    assert.equal(cache.builds, 1);
    assert.equal(cache.cacheHits, 0);
    assert.equal(res1.contour.isShrunkFromFlat, true);

    const contour = res1.contour;
    const southFlatReach = sampleMovementContourReachAlongRay(contour, {
      x: 0,
      y: -1,
    });
    const northTrenchReach = sampleMovementContourReachAlongRay(contour, {
      x: 0,
      y: 1,
    });
    const eastDifficultReach = sampleMovementContourReachAlongRay(contour, {
      x: 1,
      y: 0,
    });
    const westSheerReach = sampleMovementContourReachAlongRay(contour, {
      x: -1,
      y: 0,
    });

    // Open South stays near full 6.0" + R (outer base-rim envelope), while North (trench climb), East (DIFFICULT 2x), and West (sheer wall) all visibly shrink!
    const unit25R = 12.5 / 25.4;
    assert.ok(
      southFlatReach >= 6.0 + unit25R - 0.25,
      `Expected open South outer-rim reach ~${(6.0 + unit25R).toFixed(2)}", got ${southFlatReach}"`
    );
    assert.ok(
      northTrenchReach < southFlatReach - 0.6,
      `Expected North trench climb reach (${northTrenchReach}") to shrink noticeably below open South (${southFlatReach}")`
    );
    assert.ok(
      eastDifficultReach < southFlatReach - 1.2,
      `Expected East DIFFICULT crater reach (${eastDifficultReach}") to shrink noticeably below open South (${southFlatReach}")`
    );
    assert.ok(
      westSheerReach <= 3.05,
      `Expected West sheer ruin wall (at x=15.0, 3.00" West) to stop outer-rim contour flush <= 3.05" (got ${westSheerReach}")`
    );

    // Enemy 1" engagement exclusion zone at (21.5, 13.5) must be OUTSIDE the roll-free contour!
    assert.equal(
      isPointInsideMovementContour({ x: 21.5, y: 13.5 }, contour.loops),
      false,
      "Enemy 1\" engagement exclusion center must be excluded from dynamic movement contour"
    );

    // Hover validation parity check: points strictly inside the contour must be roll-free reachable in evaluateMovePath3D,
    // while points in the shrunken band outside the contour (e.g. 5.6" North across trench, 5.2" East in crater) require Gap Jump or clamp!
    const insidePoints = [
      { x: 18, y: 12.0 }, // 5.0" South open
      { x: 18, y: 21.5 }, // 4.5" North (inside trench / short safe reach)
      { x: 21.0, y: 17.0 }, // 3.0" East (1" into DIFFICULT -> 4.0" <= 6.0")
    ];
    const activeBlockers: UnitFootprint3D[] = [
      {
        id: "u_enemy",
        side: "north",
        center: { x: 21.5, y: 13.5 },
        rot: 0,
        base: enemyUnit.base,
        z: 0,
        effHeight: 1.5,
      },
    ];
    for (const pt of insidePoints) {
      assert.equal(
        isPointInsideMovementContour(pt, contour.loops),
        true,
        `Expected (${pt.x}, ${pt.y}) inside contour`
      );
      const hoverEval = evaluateMovePath3D({
        rawPoints: [{ x: 18, y: 17 }, pt],
        startZ: 0,
        rot: 0,
        base: groundUnit.base,
        effHeight: 1.5,
        maxMove: 6.0,
        effectiveMoveCharacteristic: 6.0,
        fly: false,
        autoSnapZ: true,
        clampToMove: true,
        terrain: state.terrain,
        movementRules: v1_0Ruleset.movement,
        blockers: activeBlockers,
        board: state.board,
        enemyEngagementBuffer: { opposingSide: "north", bufferInches: 1.0 },
      });
      assert.equal(hoverEval.isClamped, false, `Inside point (${pt.x},${pt.y}) must not clamp`);
      assert.equal(hoverEval.climbEvents.length, 0);
      assert.equal(hoverEval.gapJumpEvents.length, 0);
      assert.equal(hoverEval.fallEvents.length, 0);
    }

    // Outside point in the shrunken North band (5.7" North across the 2.0"-wide trench) triggers Gap Jump instead of safe walk!
    const northBandPt = { x: 18, y: 22.7 };
    assert.equal(
      isPointInsideMovementContour(northBandPt, contour.loops),
      false,
      "5.7\" North across -2.0\" trench must lie outside roll-free cyan contour"
    );
    const northBandHover = evaluateMovePath3D({
      rawPoints: [{ x: 18, y: 17 }, northBandPt],
      startZ: 0,
      rot: 0,
      base: groundUnit.base,
      effHeight: 1.5,
      maxMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: state.terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: activeBlockers,
      board: state.board,
      enemyEngagementBuffer: { opposingSide: "north", bufferInches: 1.0 },
    });
    assert.equal(
      northBandHover.gapJumpEvents.length,
      1,
      "Hovering in shrunken band between safe cyan contour and flat dashed 6\" circle switches cleanly to Risky Gap Jump"
    );

    // Pose-keyed cache hit verification: repeated reads (even across unrelated EngineStore stateRevision bumps!) hit cache in O(1)
    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(state);
    const revBefore = store.getStateRevision();
    store.adjustUnitMarker("u_ground", "blood", 1); // Bumps stateRevision without moving any unit or terrain!
    assert.ok(store.getStateRevision() > revBefore);

    const res2 = cache.getContour({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: "u_ground",
      anchorPos: { x: 18, y: 17 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
      enforceEnemyEngagementBuffer: true,
    });
    assert.equal(res2.fromCache, true);
    assert.equal(cache.builds, 1);
    assert.equal(cache.cacheHits, 1);

    // FLYING model at same anchor ignores North trench climb and East DIFFICULT crater (retaining full ~6.0" reach!)
    const flyState = makeTestState(
      [flyUnit],
      { u_fly: { x: 18, y: 17, z: 0 } },
      [northTrench, eastCrater]
    );
    const flyRes = cache.getContour({
      state: flyState,
      ruleset: v1_0Ruleset,
      unitId: "u_fly",
      anchorPos: { x: 18, y: 17 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
    });
    assert.ok(flyRes.contour);
    const flyNorth = sampleMovementContourReachAlongRay(flyRes.contour, {
      x: 0,
      y: 1,
    });
    const flyEast = sampleMovementContourReachAlongRay(flyRes.contour, {
      x: 1,
      y: 0,
    });
    assert.ok(
      flyNorth >= 5.75,
      `FLYING model must retain full ~6.0" reach over North trench (got ${flyNorth}")`
    );
    assert.ok(
      flyEast >= 5.75,
      `FLYING model must retain full ~6.0" reach over East DIFFICULT crater (got ${flyEast}")`
    );

    // Rules-agnostic engine boundary check on new src/engine/movementContour.ts
    const contourSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "engine", "movementContour.ts"),
      "utf8"
    );
    assert.equal(
      /\b(fc_|md_|up_goetic|claim_no_mans_land|hunt_for_heroes|fields_of_glory|the_high_ground|great_war|eq_binoculars|trench_pilgrim|heretic_legion|new_antioch)\b/i.test(
        contourSrc
      ),
      false,
      "src/engine/movementContour.ts must remain 100% rules-agnostic"
    );
  });

  it("6. M7B.1b: despeckles 1-cell pinholes/islands, prunes <0.30 sq in micro-loops while keeping >=1.5\" pillar cutouts, and smooths circular arcs with O(1) cache hits", () => {
    // A) Direct unit test of single-pass orthogonal despeckling:
    //    Fills 1-cell unreachable pinhole surrounded by 4 compatible-Z reachable cells,
    //    and drops 1-cell isolated reachable island surrounded by 4 unreachable cells.
    const cols = 7;
    const rows = 7;
    const xs = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0];
    const ys = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0];
    const marginGrid = new Float32Array(cols * rows).fill(-0.25);
    const cellZGrid = new Float32Array(cols * rows).fill(Number.NaN);
    for (let r = 1; r <= 3; r++) {
      for (let c = 1; c <= 3; c++) {
        if (r === 2 && c === 2) continue;
        marginGrid[r * cols + c] = 1.2;
        cellZGrid[r * cols + c] = 2.0;
      }
    }
    marginGrid[5 * cols + 5] = 0.8;
    cellZGrid[5 * cols + 5] = 0.0;

    const cleaned = despeckleMovementMarginGrid({
      marginGrid,
      cellZGrid,
      xs,
      ys,
      cols,
      rows,
      step: 0.5,
      anchorPos: { x: 1.0, y: 1.0 },
    });
    assert.ok(
      cleaned[2 * cols + 2] > 0,
      "Isolated 1-cell unreachable pinhole with 4 compatible-Z neighbors must be filled"
    );
    assert.ok(
      cleaned[5 * cols + 5] <= 0,
      "Isolated 1-cell reachable island surrounded by 4 unreachable neighbors must be dropped"
    );

    // B) Plateau with a walkable rear ramp seam + genuine 1.8"x1.8" impassable pillar inside 6" radius:
    //    Must produce 0 micro-loops with unsigned area < 0.30 sq in while preserving the real >= 1.5" pillar cutout!
    const plateau = makeBox(
      "plateau_top",
      "ruin",
      2.0,
      2.0,
      ["elevated", "climbable", "raised_ground"],
      { minX: 12, maxX: 24, minY: 12, maxY: 24 }
    );
    const rampSeam = makeBox(
      "plateau_ramp",
      "hill",
      1.0,
      1.0,
      ["elevated", "slope", "ramp", "climb_device"],
      { minX: 16.5, maxX: 19.5, minY: 10.5, maxY: 12.0 }
    );
    const pillar = makeBox(
      "plateau_pillar",
      "landmark",
      4.5,
      4.5,
      ["blocking", "impassable"],
      { minX: 20.4, maxX: 22.2, minY: 17.1, maxY: 18.9 }
    );
    const walker = makeTestProfile({
      id: "u_plateau",
      side: "south",
      code: "PLT",
      mm: 25,
      move: 6,
    });
    const plateauState = makeTestState(
      [walker],
      { u_plateau: { x: 18, y: 18, z: 2.0 } },
      [plateau, rampSeam, pillar]
    );
    const cache = new MovementContourCache();
    const res = cache.getContour({
      state: plateauState,
      ruleset: v1_0Ruleset,
      unitId: "u_plateau",
      anchorPos: { x: 18, y: 18 },
      anchorZ: 2.0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
    });
    assert.ok(res.contour, "Expected non-null plateau contour");
    assert.ok(
      res.contour.loops.length >= 2,
      "Expected outer contour plus genuine pillar cutout loop"
    );
    for (const loop of res.contour.loops) {
      const area = computePolygonUnsignedArea(loop);
      assert.ok(
        area >= 0.3,
        `Every kept closed loop must have unsigned area >= 0.30 sq in (got ${area.toFixed(3)})`
      );
    }
    assert.equal(
      isPointInsideMovementContour({ x: 21.3, y: 18.0 }, res.contour.loops),
      false,
      "Genuine >=1.5\" impassable pillar interior must remain excluded as a real cutout"
    );

    // C) Open-ground circularity check (grid-sampled path triggered by a small far-edge prop):
    //    Open South/East/West arc vertices must have low radial variance vs remainingMove=6.0",
    //    beating naive binary 0.5-midpoint 45° faceting, while hitting cache in O(1) on repeat reads.
    const smallEdgeProp = makeBox(
      "edge_crate",
      "ruin",
      3.5,
      3.5,
      ["elevated", "impassable"],
      { minX: 17.5, maxX: 18.5, minY: 22.8, maxY: 23.8 }
    );
    const arcUnit = makeTestProfile({
      id: "u_arc",
      side: "south",
      code: "ARC",
      mm: 25,
      move: 6,
    });
    const arcState = makeTestState(
      [arcUnit],
      { u_arc: { x: 18, y: 18, z: 0 } },
      [smallEdgeProp]
    );
    const arcRes1 = cache.getContour({
      state: arcState,
      ruleset: v1_0Ruleset,
      unitId: "u_arc",
      anchorPos: { x: 18, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
    });
    assert.ok(arcRes1.contour && arcRes1.contour.loops.length >= 1);
    const buildsBeforeRepeat = cache.builds;
    const hitsBeforeRepeat = cache.cacheHits;
    const arcRes2 = cache.getContour({
      state: arcState,
      ruleset: v1_0Ruleset,
      unitId: "u_arc",
      anchorPos: { x: 18, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6.0,
      effectiveMoveCharacteristic: 6.0,
      moveKind: "move",
    });
    assert.equal(arcRes2.fromCache, true);
    assert.equal(cache.builds, buildsBeforeRepeat);
    assert.equal(cache.cacheHits, hitsBeforeRepeat + 1);

    const mainLoop = arcRes1.contour.loops.reduce((best, cur) =>
      computePolygonUnsignedArea(cur) > computePolygonUnsignedArea(best)
        ? cur
        : best
    );
    const southRadii: number[] = [];
    for (const pt of mainLoop) {
      if (pt.y < 17.5) {
        southRadii.push(Math.hypot(pt.x - 18, pt.y - 18));
      }
    }
    assert.ok(
      southRadii.length >= 16,
      "Expected smooth multi-vertex southern arc"
    );
    const expectedOuterRimR = 6.0 + 12.5 / 25.4;
    const meanR = southRadii.reduce((a, b) => a + b, 0) / southRadii.length;
    const variance =
      southRadii.reduce((s, r) => s + (r - meanR) * (r - meanR), 0) /
      southRadii.length;
    const stdDev = Math.sqrt(variance);
    const maxAbsErr = Math.max(
      ...southRadii.map((r) => Math.abs(r - expectedOuterRimR))
    );
    assert.ok(
      stdDev < 0.08,
      `Open-ground arc radial stdDev should be < 0.08" (got ${stdDev.toFixed(4)}")`
    );
    assert.ok(
      maxAbsErr < 0.22,
      `Open-ground outer-rim arc max radial deviation from ${(expectedOuterRimR).toFixed(3)}" should be < 0.22" (got ${maxAbsErr.toFixed(4)}")`
    );
  });

  it("7. M7B.1b: scrubs raw procedural terrain tags & formats Title Case labels, and suppresses DZ reshape hover tooltip outside Spawner editing", () => {
    assert.equal(isInternalProceduralTerrainTag("carved_earthwork_sector"), true);
    assert.equal(isInternalProceduralTerrainTag("compound_cloister"), true);
    assert.equal(isInternalProceduralTerrainTag("stitched_ruin_shell"), true);
    assert.equal(isInternalProceduralTerrainTag("plaza_skirt"), true);
    assert.equal(isInternalProceduralTerrainTag("climb_device"), false);
    assert.equal(formatTerrainTagLabel("climb_device"), "Climb Device");
    assert.equal(formatTerrainTagLabel("trench_wall"), "Trench Wall");
    assert.equal(formatTerrainTagLabel("dangerous_fire"), "Dangerous (Fire)");

    const rawTags = [
      "elevated",
      "cover",
      "climb_device",
      "carved_earthwork_sector",
      "compound_courtyard",
      "stitched_wall",
      "plaza_skirt",
      "owner_south",
    ];
    const cleanLabels = formatTerrainTagsForDisplay(rawTags, {
      includeInternal: false,
    });
    assert.deepEqual(cleanLabels, ["Elevated", "Cover", "Climb Device"]);
    assert.equal(
      cleanLabels.some((lbl) =>
        /_|carved|compound|stitched|plaza|owner/i.test(lbl)
      ),
      false,
      "User-facing terrain tooltip tags must contain zero raw snake_case or procedural generator tags"
    );

    const debugLabels = formatTerrainTagsForDisplay(rawTags, {
      includeInternal: true,
    });
    assert.ok(
      debugLabels.includes("Carved Earthwork Sector"),
      "Spawner/Referee debug editing mode retains procedural tags in readable Title Case"
    );

    const dzPoints = [
      { x: 0, y: 30 },
      { x: 36, y: 30 },
      { x: 36, y: 36 },
      { x: 0, y: 36 },
    ];
    const cornerCursor = { x: 0.3, y: 35.7 };

    const sandboxState = createBlankMatchState(v1_0Ruleset, {
      width: 36,
      height: 36,
    });
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: sandboxState,
        dzPoints,
        cursorWorld: cornerCursor,
        editTerrainActive: false,
        spawnerOpen: false,
      }),
      false,
      "DZ reshape hover card must stay suppressed when Spawner editing is closed"
    );
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: sandboxState,
        dzPoints,
        cursorWorld: cornerCursor,
        editTerrainActive: false,
        spawnerOpen: true,
      }),
      true
    );

    const reviewState = createBlankMatchState(v1_0Ruleset, {
      width: 36,
      height: 36,
    });
    reviewState.matchConfig = {
      scenarioId: "claim_no_mans_land",
      mode: "standard",
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      seed: 1,
      controllers: { south: "human", north: "ai" },
    };
    reviewState.scenarioState = {
      scenarioId: "claim_no_mans_land",
      phase: "terrain_review",
      maxTurns: 4,
      vp: { south: 0, north: 0 },
      deedsClaimed: { south: [], north: [] },
      objectives: {},
    };
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: reviewState,
        dzPoints,
        cursorWorld: cornerCursor,
        editTerrainActive: false,
        spawnerOpen: false,
      }),
      false,
      "DZ reshape hover card must be suppressed during terrain_review when Spawner is closed"
    );
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: reviewState,
        dzPoints,
        cursorWorld: cornerCursor,
        editTerrainActive: false,
        spawnerOpen: true,
      }),
      true,
      "DZ reshape hover card activates in terrain_review only when Spawner editing is explicitly opened"
    );

    const activeMatchState = structuredClone(reviewState);
    activeMatchState.scenarioState!.phase = "activation";
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: activeMatchState,
        dzPoints,
        cursorWorld: cornerCursor,
        editTerrainActive: false,
        spawnerOpen: true,
      }),
      false,
      "DZ reshape hover card must always stay suppressed during locked match play"
    );
  });
});
