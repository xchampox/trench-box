import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { initializeScenarioMatch } from "../src/engine/matchLoop";
import {
  MovementContourCache,
  sampleMovementContourReachAlongRay,
} from "../src/engine/movementContour";
import {
  createStagedMoveGhost,
  evaluateStagedMoveGhost,
} from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Point2D,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildEffectiveMoveTerrainForUnit,
  buildSupplyCacheTerrainSignature,
  buildUnitSpatialOverlaySpec,
  clearSupplyCacheZoneCache,
  evaluateMove,
  getCachedSupplyCacheLegalZone,
  getScenarioDescriptor,
  getSupplyCacheZoneCacheBuildCount,
  resolveLockedChargeDestination,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeRectPoly(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: "south" | "north";
  move?: number;
  baseMm?: number;
  equipmentIds?: string[];
  abilityIds?: string[];
  modelId?: string;
}): UnitProfile {
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    side: opts.side,
    modelId: opts.modelId ?? "md_heretictrooper",
    base: { kind: "round", mm: opts.baseMm ?? 32 },
    silhouetteHeight: 1.5,
    move: opts.move ?? 6,
    fly: false,
    rangedDice: 0,
    meleeDice: 0,
    armour: 0,
    weapons: [],
    loadout: {
      equipment: (opts.equipmentIds ?? []).map((id) => ({
        id,
        name: id,
        count: 1,
      })),
      abilities: (opts.abilityIds ?? []).map((id) => ({
        id,
        name: id,
      })),
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    abilities: [],
    keywords: [],
    auras: [],
  };
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("Milestone M7E.5a — Hygiene, Bundle Trim, Geometry Cycle Flatten & Dynamic-Terrain Preview Parity", () => {
  it("1. verifies 0 cycle between movePath3d.ts and pathfinding.ts, 0 src/** imports of matchFuzzer.ts, and src/ui/legendCard.ts deleted", () => {
    // 1a. legendCard.ts must be deleted
    const legendCardPath = path.join(REPO_ROOT, "src", "ui", "legendCard.ts");
    assert.equal(
      fs.existsSync(legendCardPath),
      false,
      "src/ui/legendCard.ts must be deleted"
    );

    // 1b. pathfinding.ts must NOT import or re-export movePath3d; geometry.ts must re-export movePath3d directly
    const pathfindingSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "engine", "geometry", "pathfinding.ts"),
      "utf8"
    );
    assert.equal(
      /\bfrom\s+["'][^"']*movePath3d["']/.test(pathfindingSrc),
      false,
      "pathfinding.ts must not import or re-export movePath3d"
    );

    const geometryBarrelSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "engine", "geometry.ts"),
      "utf8"
    );
    assert.match(
      geometryBarrelSrc,
      /export\s+\*\s+from\s+["']\.\/geometry\/movePath3d["'];?/,
      "src/engine/geometry.ts must re-export ./geometry/movePath3d directly"
    );

    // 1c. Zero files under src/** (outside matchFuzzer.ts itself) may import or re-export matchFuzzer
    const srcFiles = collectTsFiles(path.join(REPO_ROOT, "src"));
    const offenders: string[] = [];
    for (const filePath of srcFiles) {
      if (path.basename(filePath) === "matchFuzzer.ts") continue;
      const src = fs.readFileSync(filePath, "utf8");
      if (/\b(?:import|export)\b[^;\n]*["'][^"']*matchFuzzer["']/.test(src)) {
        offenders.push(path.relative(REPO_ROOT, filePath));
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Expected 0 src/** imports/re-exports of matchFuzzer, found: ${offenders.join(", ")}`
    );

    // 1d. First-paint shell sync: index.html and vite.config.ts match :root --bg-void (#0b0d10)
    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");
    const viteCfg = fs.readFileSync(path.join(REPO_ROOT, "vite.config.ts"), "utf8");
    assert.match(indexHtml, /#0b0d10/i);
    assert.match(indexHtml, /#e6e2d8/i);
    assert.match(viteCfg, /theme_color:\s*["']#0b0d10["']/i);
    assert.match(viteCfg, /background_color:\s*["']#0b0d10["']/i);
  });

  it("2. enforces Abyssal Armour (water difficult-stripped) and enemy Golden Calf Altar (3\" Difficult aura) parity across evaluateMove, movementContour, stagedMove, resolveLockedChargeDestination, and MOVE_UNIT", () => {
    // 2A. Abyssal Armour water stripping parity
    const waterStrip: TerrainPiece = {
      id: "t_water",
      label: "Flooded Trench",
      points: makeRectPoly(12, 10, 10, 12),
      floorZ: 0,
      blockingZ: 0,
      tags: ["difficult", "water"],
      locked: true,
    };

    const abyssalMover = makeUnit({
      id: "u_abyssal",
      code: "AB1",
      name: "Abyssal Commando",
      side: "south",
      move: 6,
      modelId: "md_abyssalcommando",
      equipmentIds: ["eq_reinforcedarmour"],
      abilityIds: ["ab_abyssalarmour"],
    });
    const plainMover = makeUnit({
      id: "u_plain",
      code: "PL1",
      name: "Plain Trooper",
      side: "south",
      move: 6,
    });
    const northTarget = makeUnit({
      id: "u_north_tgt",
      code: "NT1",
      name: "North Target",
      side: "north",
      move: 6,
    });

    const waterState: MatchState = createBlankMatchState(v1_0Ruleset);
    waterState.terrain = [waterStrip];
    waterState.rosters.south.profiles = [abyssalMover, plainMover];
    waterState.rosters.north.profiles = [northTarget];
    waterState.units = {
      u_abyssal: {
        x: 11,
        y: 16,
        z: 0,
        rot: 0,
        markers: {},
        flags: [],
        activated: false,
      },
      u_plain: {
        x: 11,
        y: 20,
        z: 0,
        rot: 0,
        markers: {},
        flags: [],
        activated: false,
      },
      u_north_tgt: {
        x: 17.5,
        y: 16,
        z: 0,
        rot: 180,
        markers: {},
        flags: [],
        activated: false,
      },
    };
    waterState.matchConfig = {
      scenarioId: "claim_no_mans_land",
      boardSizeId: "36x36",
      seed: 101,
      controllers: { south: "human", north: "human" },
    };
    waterState.scenarioState = {
      scenarioId: "claim_no_mans_land",
      phase: "activation",
      turn: 1,
      maxTurns: 4,
      activeSide: "south",
      firstPlayerSide: "south",
      vp: { south: 0, north: 0 },
      deedsClaimed: {},
      objectiveControlHistory: {},
      deploymentsRemaining: { south: 0, north: 0 },
      turnUnitsActivated: { south: 0, north: 0 },
      moraleCheckedThisTurn: { south: false, north: false },
      routedSides: [],
    };
    waterState.activeActivation = {
      unitId: "u_abyssal",
      side: "south",
      turn: 1,
      refereeOverride: false,
      startedDown: false,
      downDecision: "none",
      stoodUpFromDown: false,
      movementSlot: "move",
      activeDragMode: "move",
      moveAllowanceInches: 6,
      moveUsedInches: 0,
      dashAllowanceInches: 6,
      dashUsedInches: 0,
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      chargeTargetIds: [],
      declaredChargeTargetId: null,
      chargeSucceeded: null,
      shootUsed: false,
      shootWasHeavy: false,
      meleeUsed: false,
      spellsCastIds: [],
      specialActionsUsedIds: [],
      appliedTriggers: [],
      reloadEndPending: false,
    };

    const evalAbyssal = evaluateMove(waterState, "u_abyssal", {
      ruleset: v1_0Ruleset,
      intent: "move",
    });
    assert.equal(evalAbyssal.abyssalArmourWaterOpen, true);

    const effTerrainAbyssal = buildEffectiveMoveTerrainForUnit(
      waterState,
      abyssalMover,
      v1_0Ruleset,
      evalAbyssal
    );
    assert.notEqual(effTerrainAbyssal, waterState.terrain);
    assert.equal(effTerrainAbyssal[0].tags.includes("difficult"), false);

    const overlayAbyssal = buildUnitSpatialOverlaySpec(
      waterState,
      v1_0Ruleset,
      "u_abyssal",
      { active: false, mode: "push" }
    );
    assert.ok(overlayAbyssal?.activeDragAllowance?.effectiveTerrain);

    // Contour parity: Abyssal Armour reaches ~6" across water vs Plain Trooper halved (~3.5")
    const contourCache = new MovementContourCache();
    const abyssalContour = contourCache.getContour({
      state: waterState,
      ruleset: v1_0Ruleset,
      unitId: "u_abyssal",
      anchorPos: { x: 11, y: 16 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6,
      moveKind: "move",
      effectiveTerrain: overlayAbyssal?.activeDragAllowance?.effectiveTerrain,
    }).contour;
    const plainContour = contourCache.getContour({
      state: waterState,
      ruleset: v1_0Ruleset,
      unitId: "u_plain",
      anchorPos: { x: 11, y: 20 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6,
      moveKind: "move",
    }).contour;
    assert.ok(abyssalContour && plainContour);
    const abyssalEastReach = sampleMovementContourReachAlongRay(abyssalContour, {
      x: 1,
      y: 0,
    });
    const plainEastReach = sampleMovementContourReachAlongRay(plainContour, {
      x: 1,
      y: 0,
    });
    assert.ok(
      abyssalEastReach > plainEastReach + 1.5,
      `Abyssal Armour contour reach (${abyssalEastReach}") must exceed plain Difficult-water reach (${plainEastReach}") by > 1.5"`
    );

    // StagedMoveGhost parity
    const waterStore = new EngineStore(v1_0Ruleset);
    waterStore.replaceMatchState(waterState);
    const stagedAbyssal = createStagedMoveGhost({
      store: waterStore,
      unitId: "u_abyssal",
      desiredPos: { x: 15, y: 16 },
      overlaySpec: overlayAbyssal,
    });
    assert.ok(stagedAbyssal?.effectiveTerrain);
    const evalStagedAbyssal = evaluateStagedMoveGhost({
      store: waterStore,
      staged: stagedAbyssal!,
    });
    assert.ok(evalStagedAbyssal);
    assert.equal(evalStagedAbyssal!.traversedDifficultPenalty, false);
    assert.ok(
      Math.abs(evalStagedAbyssal!.landingPos.x - 15) < 0.15,
      `Expected Abyssal staged ghost to reach x=15, got ${evalStagedAbyssal!.landingPos.x}`
    );

    // resolveLockedChargeDestination (with terrainOverride omitted!) parity
    const lockedAbyssalCharge = resolveLockedChargeDestination({
      state: waterState,
      ruleset: v1_0Ruleset,
      chargerId: "u_abyssal",
      targetUnitId: "u_north_tgt",
      chargeBudget: 6,
    });
    const lockedPlainCharge = resolveLockedChargeDestination({
      state: waterState,
      ruleset: v1_0Ruleset,
      chargerId: "u_plain",
      targetUnitId: "u_north_tgt",
      chargeBudget: 6,
    });
    assert.equal(lockedAbyssalCharge.chargeSucceeded, true);
    assert.equal(lockedPlainCharge.chargeSucceeded, false);

    // MOVE_UNIT execution parity
    const moveResAbyssal = applyMatchAction(
      waterState,
      {
        type: "move_unit",
        side: "south",
        unitId: "u_abyssal",
        mode: "move",
        x: 15,
        y: 16,
      },
      v1_0Ruleset,
      getScenarioDescriptor("claim_no_mans_land")
    );
    assert.equal(moveResAbyssal.ok, true, moveResAbyssal.reason ?? "move_unit failed");
    assert.ok(
      Math.abs(moveResAbyssal.state.units.u_abyssal.x - evalStagedAbyssal!.landingPos.x) < 0.05,
      "MOVE_UNIT landing X must match stagedMove preview X for Abyssal Armour across water"
    );

    // 2B. Enemy Golden Calf Altar 3" Difficult Terrain aura parity
    const southRunner = makeUnit({
      id: "u_runner",
      code: "RN1",
      name: "South Runner",
      side: "south",
      move: 6,
    });
    const altarBearer = makeUnit({
      id: "u_altar",
      code: "GC1",
      name: "Altar Bearer",
      side: "north",
      move: 6,
      equipmentIds: ["eq_goldencalfaltar"],
    });

    const altarState: MatchState = createBlankMatchState(v1_0Ruleset);
    altarState.terrain = [];
    altarState.rosters.south.profiles = [southRunner];
    altarState.rosters.north.profiles = [altarBearer];
    altarState.units = {
      u_runner: {
        x: 12,
        y: 18,
        z: 0,
        rot: 0,
        markers: {},
        flags: [],
        activated: false,
      },
      u_altar: {
        x: 18,
        y: 18,
        z: 0,
        rot: 180,
        markers: {},
        flags: [],
        activated: false,
      },
    };
    altarState.matchConfig = waterState.matchConfig;
    altarState.scenarioState = structuredClone(waterState.scenarioState);
    altarState.activeActivation = {
      ...waterState.activeActivation!,
      unitId: "u_runner",
    };

    const overlayAltar = buildUnitSpatialOverlaySpec(
      altarState,
      v1_0Ruleset,
      "u_runner",
      { active: false, mode: "push" }
    );
    assert.ok(
      overlayAltar?.activeDragAllowance?.effectiveTerrain &&
        overlayAltar.activeDragAllowance.effectiveTerrain.length > 0,
      "Golden Calf Altar must populate activeDragAllowance.effectiveTerrain"
    );

    // Movement contour must shrink toward the enemy Golden Calf Altar vs raw empty terrain
    const rawContour = contourCache.getContour({
      state: altarState,
      ruleset: v1_0Ruleset,
      unitId: "u_runner",
      anchorPos: { x: 12, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6,
      moveKind: "move",
    }).contour;
    const altarContour = contourCache.getContour({
      state: altarState,
      ruleset: v1_0Ruleset,
      unitId: "u_runner",
      anchorPos: { x: 12, y: 18 },
      anchorZ: 0,
      anchorRot: 0,
      remainingMove: 6,
      moveKind: "move",
      effectiveTerrain: overlayAltar?.activeDragAllowance?.effectiveTerrain,
    }).contour;
    assert.ok(rawContour && altarContour);
    assert.notEqual(
      rawContour.key,
      altarContour.key,
      "MovementContourCache key must differ when effectiveTerrain includes Golden Calf Altar overlays"
    );
    const rawEast = sampleMovementContourReachAlongRay(rawContour, { x: 1, y: 0 });
    const altarEast = sampleMovementContourReachAlongRay(altarContour, { x: 1, y: 0 });
    assert.ok(
      altarEast < rawEast - 0.5,
      `Golden Calf Altar contour reach (${altarEast}") must shrink vs raw terrain (${rawEast}")`
    );

    // StagedMoveGhost vs MOVE_UNIT parity through Golden Calf Altar aura
    const altarStore = new EngineStore(v1_0Ruleset);
    altarStore.replaceMatchState(altarState);
    const stagedRunner = createStagedMoveGhost({
      store: altarStore,
      unitId: "u_runner",
      desiredPos: { x: 16.5, y: 18 },
      overlaySpec: overlayAltar,
    });
    assert.ok(stagedRunner?.effectiveTerrain);
    const evalStagedRunner = evaluateStagedMoveGhost({
      store: altarStore,
      staged: stagedRunner!,
    });
    assert.ok(evalStagedRunner);
    assert.equal(evalStagedRunner!.traversedDifficultPenalty, true);

    const moveResRunner = applyMatchAction(
      altarState,
      {
        type: "move_unit",
        side: "south",
        unitId: "u_runner",
        mode: "move",
        x: 16.5,
        y: 18,
      },
      v1_0Ruleset,
      getScenarioDescriptor("claim_no_mans_land")
    );
    assert.equal(moveResRunner.ok, true, moveResRunner.reason ?? "move_unit failed");
    assert.ok(
      Math.abs(moveResRunner.state.units.u_runner.x - evalStagedRunner!.landingPos.x) < 0.05,
      `MOVE_UNIT X (${moveResRunner.state.units.u_runner.x}) must match stagedMove X (${evalStagedRunner!.landingPos.x}) under Golden Calf Altar aura`
    );

    // resolveLockedChargeDestination (terrainOverride omitted) vs explicit effectiveTerrain parity
    // Base-edge gap is ~4.74": succeeds on raw open terrain with 4.8" budget, fails under 3" Golden Calf Difficult aura
    const lockedAltarChargeRaw = resolveLockedChargeDestination({
      state: altarState,
      ruleset: v1_0Ruleset,
      chargerId: "u_runner",
      targetUnitId: "u_altar",
      chargeBudget: 4.8,
      terrainOverride: [],
    });
    const lockedAltarChargeOmitted = resolveLockedChargeDestination({
      state: altarState,
      ruleset: v1_0Ruleset,
      chargerId: "u_runner",
      targetUnitId: "u_altar",
      chargeBudget: 4.8,
    });
    const lockedAltarChargeExplicit = resolveLockedChargeDestination({
      state: altarState,
      ruleset: v1_0Ruleset,
      chargerId: "u_runner",
      targetUnitId: "u_altar",
      chargeBudget: 4.8,
      terrainOverride: buildEffectiveMoveTerrainForUnit(
        altarState,
        southRunner,
        v1_0Ruleset
      ),
    });
    assert.equal(lockedAltarChargeRaw.chargeSucceeded, true);
    assert.equal(
      lockedAltarChargeOmitted.chargeSucceeded,
      lockedAltarChargeExplicit.chargeSucceeded
    );
    assert.equal(lockedAltarChargeOmitted.chargeSucceeded, false);
    assert.ok(
      Math.abs(
        lockedAltarChargeOmitted.landingPos.x -
          lockedAltarChargeExplicit.landingPos.x
      ) < 0.01
    );
  });

  it("3. invalidates buildSupplyCacheTerrainSignature and getCachedSupplyCacheLegalZone on interior polygon vertex or tag mutation during pre_deploy_markers", () => {
    clearSupplyCacheZoneCache();

    const polyPiece: TerrainPiece = {
      id: "t_poly_ruin",
      label: "Irregular Ruin",
      points: [
        { x: 14, y: 14 },
        { x: 20, y: 14 }, // interior vertex [1]
        { x: 20, y: 20 }, // interior vertex [2]
        { x: 14, y: 20 },
      ],
      floorZ: 0,
      blockingZ: 4,
      tags: ["impassable", "cover"],
      locked: false,
    };
    const state = createBlankMatchState(v1_0Ruleset);
    const southU = makeUnit({ id: "sr_s1", code: "S1", name: "South 1", side: "south" });
    const northU = makeUnit({ id: "sr_n1", code: "N1", name: "North 1", side: "north" });

    initializeScenarioMatch(
      state,
      v1_0Ruleset,
      getScenarioDescriptor("supply_raid"),
      {
        matchConfig: {
          scenarioId: "supply_raid",
          boardSizeId: "36x36",
          seed: 777,
          controllers: { south: "human", north: "human" },
        },
        terrain: [polyPiece],
        deploymentZones: [
          {
            id: "dz_south",
            side: "south",
            label: "South DZ",
            points: makeRectPoly(0, 0, 36, 6),
          },
          {
            id: "dz_north",
            side: "north",
            label: "North DZ",
            points: makeRectPoly(0, 30, 36, 6),
          },
        ],
        scenarioMarkers: [],
        southRoster: { name: "South", profiles: [southU] },
        northRoster: { name: "North", profiles: [northU] },
      }
    );
    // Ensure pre_deploy_markers phase for Supply Raid cache placement
    state.scenarioState!.phase = "pre_deploy_markers";

    const sigBefore = buildSupplyCacheTerrainSignature(state);
    const zone1 = getCachedSupplyCacheLegalZone(state, v1_0Ruleset, "south");
    assert.ok(zone1);
    const buildsAfterFirst = getSupplyCacheZoneCacheBuildCount();
    assert.equal(buildsAfterFirst, 1);

    // Same state -> O(1) cache hit
    getCachedSupplyCacheLegalZone(state, v1_0Ruleset, "south");
    assert.equal(getSupplyCacheZoneCacheBuildCount(), 1);

    // Mutate an interior vertex (index 1, keeping points[0] and points[last] identical!)
    const stateMutatedVertex = structuredClone(state);
    stateMutatedVertex.terrain[0].points[1] = { x: 23, y: 14 };
    const sigAfterVertex = buildSupplyCacheTerrainSignature(stateMutatedVertex);
    assert.notEqual(
      sigAfterVertex,
      sigBefore,
      "Interior polygon vertex mutation must change buildSupplyCacheTerrainSignature"
    );
    getCachedSupplyCacheLegalZone(stateMutatedVertex, v1_0Ruleset, "south");
    assert.equal(
      getSupplyCacheZoneCacheBuildCount(),
      2,
      "Interior polygon vertex mutation must invalidate supplyCacheZoneCache"
    );

    // Mutate terrain tags (keeping all vertices, floorZ, blockingZ identical!)
    const stateMutatedTag = structuredClone(state);
    stateMutatedTag.terrain[0].tags = ["cover"];
    const sigAfterTag = buildSupplyCacheTerrainSignature(stateMutatedTag);
    assert.notEqual(
      sigAfterTag,
      sigBefore,
      "Terrain tag mutation must change buildSupplyCacheTerrainSignature"
    );
    getCachedSupplyCacheLegalZone(stateMutatedTag, v1_0Ruleset, "south");
    assert.equal(
      getSupplyCacheZoneCacheBuildCount(),
      3,
      "Terrain tag mutation must invalidate supplyCacheZoneCache"
    );
  });
});
