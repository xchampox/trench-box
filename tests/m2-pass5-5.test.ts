import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeFloorPillWorldAnchor,
  isFloorElevationPillCandidate,
  selectRepresentativeFloorPillIds,
} from "../src/engine/canvas";
import {
  computeBasePolygonOverlapRatio,
  computeLoS25D,
  computeUnitCoverHugContacts,
  detectLedgeDropOffProximity,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  getStackedWalkableFloorsAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  isUnitUnderOverhangingDeck,
  mmToInches,
  pointInPolygon,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type { TerrainPiece } from "../src/engine/types";
import {
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  buildUnitSpatialOverlaySpec,
  checkDivingChargeEligibility,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateStartOfActivationHooks,
  executeCombatSubAttack,
  executeV1DangerousTerrain,
  executeV1DivingCharge,
  executeV1FallingInjury,
  executeV1GapJump,
  executeV1LedgeKnockdown,
  executeV1SheerClimb,
  extractUnitCombatActions,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

function makeBoxTerrain(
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
    locked: false,
    points: [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ],
  };
}

function spawnCatalogUnitForTest(
  store: EngineStore,
  opts: {
    side: "south" | "north";
    modelId: string;
    factionId?: string;
    code: string;
    x: number;
    y: number;
    z?: number;
    equipmentIds?: string[];
    abilityIds?: string[];
    upgradeIds?: string[];
    advancementIds?: string[];
    extraKeywords?: string[];
  }
): string {
  const { catalog } = v1_0Ruleset;
  const model = catalog.models[opts.modelId];
  assert.ok(model, `Missing catalog model ${opts.modelId}`);
  const fid = opts.factionId ?? model.factionId ?? null;
  const loadout = buildStarterCatalogUnitLoadout(catalog, model, fid);

  for (const eqId of opts.equipmentIds ?? []) {
    const eq = catalog.equipment[eqId];
    assert.ok(eq, `Missing catalog equipment ${eqId}`);
    if (!loadout.equipment.some((e) => e.id === eqId)) {
      loadout.equipment.push({
        id: eq.id,
        name: eq.name,
        ...(eq.abilityIds ? { abilityIds: [...eq.abilityIds] } : {}),
      });
    }
  }
  for (const abId of opts.abilityIds ?? []) {
    const ab = catalog.abilities[abId] ?? { id: abId, name: abId };
    if (!loadout.abilities.some((a) => a.id === abId)) {
      loadout.abilities.push({ id: ab.id, name: ab.name });
    }
  }
  for (const upId of opts.upgradeIds ?? []) {
    const up = catalog.upgrades[upId] ?? { id: upId, name: upId };
    if (!loadout.upgrades.some((u) => u.id === upId)) {
      loadout.upgrades.push({ id: up.id, name: up.name });
    }
  }
  for (const advId of opts.advancementIds ?? []) {
    const adv = catalog.advancements[advId] ?? { id: advId, name: advId };
    if (!loadout.advancements.some((a) => a.id === advId)) {
      loadout.advancements.push({ id: adv.id, name: adv.name });
    }
  }

  const baseKeywords = [
    ...(model.keywords ?? []),
    ...(opts.extraKeywords ?? []),
  ];
  const draftProfile = {
    id: "preview",
    code: opts.code,
    name: model.name,
    unitType: model.name,
    modelId: model.id,
    ...(fid ? { factionId: fid } : {}),
    side: opts.side,
    base: model.base,
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.defaultMove ?? 6,
    fly: Boolean(model.fly),
    keywords: baseKeywords,
    auras: [],
    loadout,
  };
  const metrics = computeUnitWeregildAndStats({
    state: store.getState(),
    ruleset: v1_0Ruleset,
    factionId: fid,
    profile: draftProfile,
  });
  loadout.keywords = metrics.keywordRefs;

  return store.spawnUnit({
    side: opts.side,
    code: opts.code,
    name: model.name,
    unitType: model.name,
    modelId: model.id,
    ...(fid ? { factionId: fid } : {}),
    base: model.base,
    silhouetteHeight: draftProfile.silhouetteHeight,
    move: draftProfile.move,
    fly: metrics.fly,
    keywords: Array.from(
      new Set([...metrics.keywords, ...(opts.extraKeywords ?? [])])
    ),
    auras: metrics.auras,
    x: opts.x,
    y: opts.y,
    z: opts.z,
    stats: {
      meleeDice: metrics.meleeDice,
      rangedDice: metrics.rangedDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    },
    loadout,
  });
}

describe("M2 Pass 5.5 — Compound Ruins, 20-Prefab v1.1 Terrain Roster, 3D Verticality Stunts & X-Ray State", () => {
  it("1. boots blank, validates all 20 v1.1 prefabs + pure DANGEROUS vs DIFFICULT (Fix #1), compound LoS/Cover, 50% doorway squeeze, unified transforms & schemaVersion 1 round-trip", () => {
    const store = new EngineStore(v1_0Ruleset);
    const boot = store.getState();
    assert.equal(Object.keys(boot.units).length, 0);
    assert.equal(boot.terrain.length, 0);
    assert.equal(boot.deploymentZones.length, 0);
    assert.equal(boot.scenarioMarkers.length, 0);

    // X-Ray toggle & momentary Hold-V state
    assert.equal(store.isXRayActive(), false);
    store.toggleXRay();
    assert.equal(store.isXRayActive(), true);
    store.toggleXRay();
    assert.equal(store.isXRayActive(), false);
    store.setXRayMomentary(true);
    assert.equal(store.isXRayActive(), true);
    store.setXRayMomentary(false);
    assert.equal(store.isXRayActive(), false);

    // Validate Expanded (>=34) v1.1 Terrain Roster across all 6 Rulebook pp. 29-31 categories
    const prefabs = v1_0Ruleset.terrainPrefabs ?? [];
    assert.ok(
      prefabs.length >= 34,
      `Expected >=34 terrain prefabs, got ${prefabs.length}`
    );
    const categories = new Set(prefabs.map((p) => p.category));
    assert.deepEqual(
      categories,
      new Set([
        "ruined_buildings",
        "trenches_raised",
        "linear_cover",
        "difficult_terrain",
        "dangerous_terrain",
        "landmarks_smoke",
      ])
    );

    // Fix #1: Pure DANGEROUS (`barbed_wire_roll`, `burning_hellfire_crater`) omits `"difficult"`,
    // while `mustard_gas_bog` is hybrid `difficult + dangerous + gas`
    const wirePrefab = prefabs.find((p) => p.id === "barbed_wire_roll")!;
    const firePrefab = prefabs.find((p) => p.id === "burning_hellfire_crater")!;
    const gasPrefab = prefabs.find((p) => p.id === "mustard_gas_bog")!;
    assert.equal(wirePrefab.parts[0].tags.includes("dangerous"), true);
    assert.equal(wirePrefab.parts[0].tags.includes("difficult"), false);
    assert.equal(firePrefab.parts[0].tags.includes("dangerous"), true);
    assert.equal(firePrefab.parts[0].tags.includes("dangerous_fire"), true);
    assert.equal(firePrefab.parts[0].tags.includes("difficult"), false);
    assert.equal(gasPrefab.parts[0].tags.includes("dangerous"), true);
    assert.equal(gasPrefab.parts[0].tags.includes("dangerous_gas"), true);
    assert.equal(gasPrefab.parts[0].tags.includes("difficult"), true);

    // Spawn all 20 prefabs cleanly and verify geometry invariants
    for (const p of prefabs) {
      const ids = store.spawnTerrainPrefab(p.id, { center: { x: 24, y: 24 } });
      assert.equal(ids.length, p.parts.length);
      for (const id of ids) {
        const piece = store.getState().terrain.find((t) => t.id === id)!;
        assert.ok(piece.points.length >= 3);
        assert.ok(piece.blockingZ >= piece.floorZ - 1e-6);
      }
      store.clearTable();
    }

    // Verify 1x movement cost across pure DANGEROUS barbed wire vs 2x across hybrid Mustard Gas Bog
    store.spawnTerrainPrefab("barbed_wire_roll", { center: { x: 24, y: 24 } });
    const moveAcrossWire = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 20 },
        { x: 24, y: 28 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(moveAcrossWire.traversedDifficultPenalty, false);
    assert.ok(Math.abs(moveAcrossWire.effectiveMoveDist - 8.0) < 0.05);
    assert.equal(moveAcrossWire.dangerousTerrainEvents.length, 1);

    store.clearTable();
    store.spawnTerrainPrefab("mustard_gas_bog", { center: { x: 24, y: 24 } });
    const moveAcrossGas = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 18 },
        { x: 24, y: 30 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 20,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(moveAcrossGas.traversedDifficultPenalty, true);
    assert.ok(moveAcrossGas.effectiveMoveDist > 13.5);
    assert.equal(moveAcrossGas.dangerousTerrainEvents.length, 1);
    assert.equal(moveAcrossGas.dangerousTerrainEvents[0].hasGas, true);

    // Compound L-Corner Ruin 2.5D LoS & Compound Cover AND-Logic
    store.clearTable();
    const lRuinIds = store.spawnTerrainPrefab("ruin_l_corner", {
      center: { x: 24, y: 24 },
    });
    assert.ok(lRuinIds.length > 1);
    const firstPart = store
      .getState()
      .terrain.find((t) => t.id === lRuinIds[0])!;
    assert.ok(firstPart.compoundId);

    // Unified footprint check across compound parts
    assert.equal(
      isBaseOnOrInUnifiedTerrain(
        { center: { x: 22.0, y: 23.0 }, rot: 0, base: { kind: "round", mm: 32 } },
        3.0,
        lRuinIds[0],
        store.getState().terrain
      ),
      true
    );

    // South wall of `ruin_l_corner` at center (24, 24) runs along y in [21.25, 21.70]:
    // - SW solid wall x in [20.25, 23.60] has blockingZ 6.0 -> BLOCKED
    // - South Mezzanine Window Sill x in [23.60, 25.40] has floorZ 3.0, blockingZ 4.0 (1.0" sill above +3.0" deck!) -> PARTIAL + Cover!
    const shooterId = store.spawnUnit({
      side: "south",
      code: "S1",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 22.0,
      y: 17.5,
      z: 0,
    });
    const deckDefenderId = store.spawnUnit({
      side: "north",
      code: "N1",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 22.0,
      y: 22.4,
      z: 3.0,
    });

    const st1 = store.getState();
    const losThroughSolidWall = computeLoS25D({
      observerProfile: store.findUnitProfile(shooterId)!,
      observerState: st1.units[shooterId],
      targetProfile: store.findUnitProfile(deckDefenderId)!,
      targetState: st1.units[deckDefenderId],
      terrain: st1.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(losThroughSolidWall.status, "BLOCKED");

    // Shift shooter & defender to align through the Z=4.0" (1.0" above +3.0" deck) window sill at x = 24.5
    store.moveUnit(shooterId, 24.5, 17.5, { z: 3.0 });
    store.moveUnit(deckDefenderId, 24.5, 22.35, { z: 3.0 });
    const st2 = store.getState();
    const losThroughWindow = computeLoS25D({
      observerProfile: store.findUnitProfile(shooterId)!,
      observerState: st2.units[shooterId],
      targetProfile: store.findUnitProfile(deckDefenderId)!,
      targetState: st2.units[deckDefenderId],
      terrain: st2.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(losThroughWindow.status, "PARTIAL");

    const coverThroughCompoundWindow = evaluateTargetCover25D({
      observerProfile: store.findUnitProfile(shooterId)!,
      observerState: st2.units[shooterId],
      targetProfile: store.findUnitProfile(deckDefenderId)!,
      targetState: st2.units[deckDefenderId],
      terrain: st2.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: v1_0Ruleset.los!.coverContactToleranceInches,
      minHeightInches: v1_0Ruleset.los!.coverMinHeightInches,
    });
    assert.equal(coverThroughCompoundWindow.hasCover, true);

    // Unified Group Transform (move, rotate, duplicate, delete, undo) + schemaVersion 1 export/import
    const beforeX = store.getState().terrain.map((t) => t.points[0].x);
    store.moveTerrain(lRuinIds[0], 3.0, -2.0);
    const afterX = store.getState().terrain.map((t) => t.points[0].x);
    for (let i = 0; i < lRuinIds.length; i++) {
      assert.ok(Math.abs(afterX[i] - (beforeX[i] + 3.0)) < 1e-4);
    }
    store.rotateTerrain(lRuinIds[0], 90);
    const exportedJson = store.serializePrettyMatchJson();
    const parsedExport = JSON.parse(exportedJson);
    assert.equal(parsedExport.schemaVersion, 1);

    const dupIds = store.duplicateTerrain(lRuinIds[0]);
    assert.equal(dupIds.length, lRuinIds.length);
    assert.equal(store.getState().terrain.length, lRuinIds.length * 2);
    store.deleteTerrain(dupIds[0]);
    assert.equal(store.getState().terrain.length, lRuinIds.length);

    const freshStore = new EngineStore(v1_0Ruleset);
    const impRes = freshStore.importMatchStateJson(exportedJson);
    assert.equal(impRes.ok, true);
    assert.equal(freshStore.getState().terrain.length, lRuinIds.length);
    assert.equal(
      freshStore.getState().terrain[0].compoundId,
      firstPart.compoundId
    );

    // 50% Base Squeeze through 1.10" doorway breach (`Moving through Openings`, Rulebook p. 19)
    store.clearTable();
    store.spawnTerrainPrefab("ruin_u_breached", { center: { x: 24, y: 24 } });
    // North wall of `ruin_u_breached` (at y in [26.55, 27.0]) has a 1.10" central doorway breach at x in [23.45, 24.55]
    // bounded by ground-floor 1.0"/6.0" walls? Wait: let's test the West 6.0" impassable doorway breach at x in [19.8, 20.25], y in [23.45, 24.55],
    // OR two 6.0" impassable pillars flanking a 1.10" doorway breach on flat ground!
    // On `ruin_l_corner` at (24, 24), the 6.0" impassable West wall (`x in [20.25, 20.70]`) has a 1.10" doorway breach at `y in [24.55, 25.65]` onto the +3.0" deck,
    // while on flat ground let's test two 6.0" impassable ruin wall pillars flanking an exact 1.10" doorway gap at y in [21.5, 22.0], x gap [23.45, 24.55]!
    store.clearTable();
    const westDoorPillar = makeBoxTerrain(
      "door_w",
      "landmark",
      6.0,
      6.0,
      ["impassable", "blocking", "cover", "wall"],
      { minX: 10.0, maxX: 23.45, minY: 21.5, maxY: 22.0 }
    );
    const eastDoorPillar = makeBoxTerrain(
      "door_e",
      "landmark",
      6.0,
      6.0,
      ["impassable", "blocking", "cover", "wall"],
      { minX: 24.55, maxX: 38.0, minY: 21.5, maxY: 22.0 }
    );
    const breachTerrain = [westDoorPillar, eastDoorPillar];

    const squeeze40mm = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 19.5 },
        { x: 24.0, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 40 }, // 1.575" wide -> 50% = 0.787" <= 1.10" -> PASSES!
      effHeight: 2.0,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: breachTerrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(squeeze40mm.gapTooNarrow, false);
    assert.ok(squeeze40mm.landingPos.y > 23.5);

    // Trying to END inside the 1.10" doorway pinch with a 40mm (1.575") base backs off cleanly out of the pinch
    const endMidPinch40mm = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 19.5 },
        { x: 24.0, y: 21.75 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 40 },
      effHeight: 2.0,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: breachTerrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.ok(endMidPinch40mm.landingPos.y < 21.1);

    // 60mm base (2.362" wide -> 50% = 1.181" > 1.10" breach) CANNOT squeeze through!
    const blocked60mm = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 19.5 },
        { x: 24.0, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 3.0,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: breachTerrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(blocked60mm.gapTooNarrow, true);
    assert.ok(blocked60mm.landingPos.y < 20.6);
  });

  it("2. differentiates Open Trench Walls (<=3\") & Ladders from Risky Sheer Climbs, including Climb Down & startZ failure relocation (Fix #3)", () => {
    const store = new EngineStore(v1_0Ruleset);

    // A) 3.0" Trench Revetment Block tagged `trench_wall` -> Open traversal (0 Risky Climb events)
    store.spawnTerrainPrefab("trench_revetment_block", {
      center: { x: 24, y: 24 },
    });
    const trenchClimb = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 19.5 },
        { x: 24, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(trenchClimb.landingZ, 3.0);
    assert.equal(trenchClimb.climbEvents.length, 0);
    assert.ok(trenchClimb.openClimbEvents.length >= 1);

    // B) Assault Ladder attached to a +3.5" Rocky Plateau -> Open Climb up & safe 0-Fall descent!
    store.clearTable();
    store.spawnTerrainPrefab("rocky_plateau", { center: { x: 24, y: 24 } });
    // Rocky plateau spans roughly y ~ 21.5..26.5; place an Assault Ladder bridging its South face at (24, 21.4)
    store.spawnTerrainPrefab("assault_ladder", { center: { x: 24, y: 21.3 } });

    const ladderUp = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 19.5 },
        { x: 24, y: 23.5 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(ladderUp.landingZ, 3.5);
    assert.equal(ladderUp.climbEvents.length, 0);
    assert.ok(ladderUp.openClimbEvents.length >= 1);

    const ladderDown = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 23.5 },
        { x: 24, y: 19.5 },
      ],
      startZ: 3.5,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(ladderDown.landingZ, 0);
    assert.equal(ladderDown.fallEvents.length, 0);
    assert.equal(ladderDown.climbEvents.length, 0);

    // C) Unladdered North sheer face of +3.5" Rocky Plateau -> Risky Sheer Climb Up & Climb Down (Fix #3)
    const climberId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "YM",
      x: 24,
      y: 28.5,
      z: 0,
      equipmentIds: ["eq_mountaineerkit"],
      advancementIds: ["sk_athletic"],
    });
    store.startUnitActivation({
      unitId: climberId,
      moveAllowanceInches: 10,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });

    const sheerUp = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 28.5 },
        { x: 24, y: 24.5 },
      ],
      startZ: 0,
      rot: 180,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(sheerUp.landingZ, 3.5);
    assert.equal(sheerUp.climbEvents.length, 1);

    // Mountaineer Kit (+1D) + Athletic (+1D) = +2D (4d6 keep highest 2): [2, 2, 1, 1] -> total 4 -> FAIL!
    const failUp = executeV1SheerClimb(
      store.getState(),
      v1_0Ruleset,
      climberId,
      sheerUp.climbEvents[0],
      { manualActionDice: [2, 2, 1, 1] }
    )!;
    assert.equal(failUp.passed, false);
    assert.equal(failUp.actionRoll!.allDice.length, 4);
    assert.equal(failUp.injuryResult, null); // Failing a Climb NEVER causes a Fall!
    assert.equal(failUp.endsActivation, true);
    assert.equal(failUp.relocateTo?.z, 0);
    assert.ok((failUp.relocateTo?.y ?? 0) > 26.5);

    // Fix #3: Climbing DOWN the unladdered +3.5" sheer face (`preferClimbDown: true`)
    store.moveUnit(climberId, 24, 24.5, { z: 3.5 });
    const sheerDown = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 24.5 },
        { x: 24, y: 28.5 },
      ],
      startZ: 3.5,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      preferClimbDown: true,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(sheerDown.landingZ, 0);
    assert.equal(sheerDown.fallEvents.length, 0);
    assert.equal(sheerDown.climbEvents.length, 1);
    assert.equal(sheerDown.climbEvents[0].direction, "down");
    assert.equal(sheerDown.climbEvents[0].startZ, 3.5);

    // Failing a downward climb relocates back to the TOP LEDGE (`z = 3.5"`), NOT `z = 0"`!
    const failDown = executeV1SheerClimb(
      store.getState(),
      v1_0Ruleset,
      climberId,
      sheerDown.climbEvents[0],
      { manualActionDice: [2, 3, 1, 1] }
    )!;
    assert.equal(failDown.passed, false);
    assert.equal(failDown.relocateTo?.z, 3.5);
    assert.equal(failDown.injuryResult, null);
    assert.equal(failDown.endsActivation, true);

    store.commitStuntOutcome(climberId, failDown);
    assert.equal(store.getState().units[climberId].z, 3.5);
    assert.equal(store.getState().activeActivation, null);
    assert.equal(
      store.getState().units[climberId].flags.includes("activated"),
      true
    );
  });

  it("3. enforces Gap Jump 0.5 * effectiveMoveCharacteristic width (Fix #6 Down halving, Relentless free stand & Charge scaling), upward Z tax, and opponent-chosen edge Fall", () => {
    const store = new EngineStore(v1_0Ruleset);
    const westDeck = makeBoxTerrain(
      "deck_west",
      "ruin",
      3.0,
      3.0,
      ["elevated", "climbable"],
      { minX: 16, maxX: 22, minY: 20, maxY: 28 }
    );
    // 2.5" chasm between x=22.0 and x=24.5
    const eastDeck25 = makeBoxTerrain(
      "deck_east_25",
      "ruin",
      3.0,
      3.0,
      ["elevated", "climbable"],
      { minX: 24.5, maxX: 31, minY: 20, maxY: 28 }
    );

    // 1) Normal 6" mover (max gap = 3.0") leaps the 2.5" gap with FREE base placement on far ledge!
    const jumpOk = evaluateMovePath3D({
      rawPoints: [
        { x: 21.2, y: 24 },
        { x: 26.0, y: 24 },
      ],
      startZ: 3.0,
      rot: 90,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      effectiveMoveCharacteristic: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [westDeck, eastDeck25],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(jumpOk.gapJumpEvents.length, 1);
    assert.ok(Math.abs(jumpOk.gapJumpEvents[0].gapWidthInches - 2.5) < 0.05);
    assert.equal(jumpOk.landingZ, 3.0);

    // 2) Fix #6: Same mover after standing up from Down (`effectiveMoveCharacteristic = 3.0"` -> max gap 1.5") CANNOT jump 2.5" gap!
    const jumpHalvedDown = evaluateMovePath3D({
      rawPoints: [
        { x: 21.2, y: 24 },
        { x: 26.0, y: 24 },
      ],
      startZ: 3.0,
      rot: 90,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 3,
      effectiveMoveCharacteristic: 3,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [westDeck, eastDeck25],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(jumpHalvedDown.gapJumpEvents.length, 0);

    // 3) Fix #6: Charging mover with 10" Charge allowance (`effectiveMoveCharacteristic = 10"` -> max gap 5.0") CAN jump a 4.2" gap!
    const eastDeck42 = makeBoxTerrain(
      "deck_east_42",
      "ruin",
      4.0, // Also +1.0" higher ledge to test upward Z tax!
      4.0,
      ["elevated", "climbable"],
      { minX: 26.2, maxX: 33, minY: 20, maxY: 28 }
    );
    const chargerId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "CH",
      x: 21.2,
      y: 24,
      z: 3.0,
      advancementIds: ["sk_nimble"],
    });
    const enemyId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "EN",
      x: 29.0,
      y: 24,
      z: 4.0,
    });
    store.startUnitActivation({
      unitId: chargerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: true,
    });
    // Relentless free stand-up preserves 100% Move, then declare Charge with +4" bonus -> 10" total Charge Move Characteristic
    store.resolveActivationDownStand("stood_free", {
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation({
      movementSlot: "charge",
      activeDragMode: "charge",
      chargeTargetIds: [enemyId],
      chargeBonusRoll: 4,
      moveAllowanceInches: 10,
    });
    const overlay = buildUnitSpatialOverlaySpec(
      store.getState(),
      v1_0Ruleset,
      chargerId,
      store.getForcedMoveConfig()
    );
    assert.equal(
      overlay?.activeDragAllowance?.effectiveMoveCharacteristicInches,
      10
    );

    const chargeJumpUp = evaluateMovePath3D({
      rawPoints: [
        { x: 21.2, y: 24 },
        { x: 27.5, y: 24 },
      ],
      startZ: 3.0,
      rot: 90,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      effectiveMoveCharacteristic:
        overlay!.activeDragAllowance!.effectiveMoveCharacteristicInches,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [westDeck, eastDeck42],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(chargeJumpUp.gapJumpEvents.length, 1);
    assert.ok(
      Math.abs(chargeJumpUp.gapJumpEvents[0].upwardDeltaZ - 1.0) < 1e-4
    );
    assert.ok(
      Math.abs(
        chargeJumpUp.gapJumpEvents[0].totalJumpCostInches -
          (chargeJumpUp.gapJumpEvents[0].gapWidthInches + 1.0)
      ) < 0.05
    );

    // 4) Failed Gap Jump: Opponent chooses Far Edge (`z = 4.0"` -> `-4.0"` Fall = +1 INJURY DICE) & Activation ends
    const failedJump = executeV1GapJump(
      store.getState(),
      v1_0Ruleset,
      chargerId,
      chargeJumpUp.gapJumpEvents[0],
      {
        failedFallSide: "landing",
        manualActionDice: [2, 3], // 5 -> FAIL
        manualInjuryDice: [4, 3, 2], // +1 InjD (3d6 keep highest 2) -> 4+3 = 7 -> DOWN
      }
    )!;
    assert.equal(failedJump.passed, false);
    assert.equal(failedJump.endsActivation, true);
    assert.equal(failedJump.relocateTo?.z, 0);
    assert.ok((failedJump.relocateTo?.x ?? 0) > 24.0); // Landed beneath far edge (x=26.2), not takeoff edge (x=22.0)!
    assert.equal(failedJump.injuryResult?.finalOutcome, "DOWN");
  });

  it("4. resolves Diving Charge strictly from fallLandingPos (Fix #5), supports perched FLYING opt-in, grants +1D next Melee on Pass, and Taken Down + already-Down Fall Injury on Fail", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.spawnTerrainPrefab("ruin_l_corner", { center: { x: 24, y: 24 } });

    const diverId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_stigmaticnun",
      code: "SN",
      x: 24.5,
      y: 23.6,
      z: 3.0, // Standing on +3.0" mezzanine deck near open interior North edge (y = 24.1)
    });
    const closeEnemyId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "E1",
      x: 24.5,
      y: 25.4,
      z: 0, // Right at the base of the +3.0" drop into the courtyard!
    });
    const farEnemyId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "E2",
      x: 24.5,
      y: 29.5,
      z: 0, // 4"+ away across flat ground post-drop!
    });

    // Fix #5: Charging `farEnemyId` by dropping at y ~ 24.7 and running 3.5" across flat ground is REJECTED for Diving Charge!
    store.startUnitActivation({
      unitId: diverId,
      moveAllowanceInches: 10,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.updateActiveActivation({
      movementSlot: "charge",
      activeDragMode: "charge",
      chargeTargetIds: [farEnemyId],
      chargeBonusRoll: 4,
      moveAllowanceInches: 10,
    });
    const ineligibleAfterFlatRun = checkDivingChargeEligibility(
      store.getState(),
      v1_0Ruleset,
      diverId,
      {
        dropInches: 3.0,
        fallLandingPos: { x: 24.5, y: 24.7 },
        fallLandingZ: 0,
      }
    );
    assert.equal(ineligibleAfterFlatRun.eligible, false);

    // Charging `closeEnemyId` right at the base of the +3.0" drop IS eligible!
    store.updateActiveActivation({
      movementSlot: "charge",
      activeDragMode: "charge",
      chargeTargetIds: [closeEnemyId],
      chargeBonusRoll: 4,
      moveAllowanceInches: 10,
    });
    const eligibleAtDropBase = checkDivingChargeEligibility(
      store.getState(),
      v1_0Ruleset,
      diverId,
      {
        dropInches: 3.0,
        fallLandingPos: { x: 24.5, y: 24.7 },
        fallLandingZ: 0,
      }
    );
    assert.equal(eligibleAtDropBase.eligible, true);

    // A) Diving Charge PASS -> skips Fall Injury, sets `divingChargeBonusPending`, grants +1D to next Melee Attack, then clears!
    store.moveUnit(diverId, 24.5, 24.7, { z: 0 });
    const divePass = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      diverId,
      {
        dropInches: 3.0,
        landingPos: { x: 24.5, y: 24.7 },
        landingZ: 0,
      },
      { manualActionDice: [5, 4] }
    )!;
    assert.equal(divePass.passed, true);
    assert.equal(divePass.injuryResult, null);
    assert.equal(divePass.setsDivingChargeBonusPending, true);
    store.commitStuntOutcome(diverId, divePass);
    assert.equal(
      store.getState().activeActivation?.divingChargeBonusPending,
      true
    );

    const meleeActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      diverId
    );
    const meleeWeapon = meleeActions.find((a) => a.actionMode === "fight")!;
    const preview1 = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: diverId,
      action: meleeWeapon,
      targetUnitId: closeEnemyId,
    });
    assert.equal(preview1.divingChargeBonusActive, true);
    assert.ok(
      preview1.actionModifiers.some(
        (m) => m.label.includes("Diving Charge") && m.value === 1
      )
    );

    const atkPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: diverId,
      action: meleeWeapon,
      targetUnitId: closeEnemyId,
      manualActionDice: [4, 4, 3, 2],
      perTargetDecisions: { [closeEnemyId]: { manualInjuryDice: [2, 2] } },
    });
    assert.equal(atkPlan.consumesDivingChargeBonus, true);
    store.commitCombatSubAttack({
      attackerId: diverId,
      actionMode: "fight",
      weaponSlotKey: meleeWeapon.slotKey,
      unitDeltas: atkPlan.unitDeltas,
      consumesDivingChargeBonus: atkPlan.consumesDivingChargeBonus,
      combatLogEntry: atkPlan.combatLogEntry,
      rollLogEntries: atkPlan.rollLogEntries,
    });
    assert.equal(
      store.getState().activeActivation?.divingChargeBonusPending,
      false
    );

    // B) Diving Charge FAIL -> Taken Down (+1 Blood + Down + End Activation) THEN already-Down Falling Injury (7-8 Down = +2 Blood -> +3 total!)
    const diver2Id = store.spawnUnit({
      side: "south",
      code: "D2",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 25.0,
      y: 23.8,
      z: 0,
    });
    store.startUnitActivation({
      unitId: diver2Id,
      moveAllowanceInches: 8,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const diveFail = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      diver2Id,
      {
        dropInches: 3.0,
        landingPos: { x: 25.0, y: 23.8 },
        landingZ: 0,
      },
      {
        manualActionDice: [2, 3], // 5 -> FAIL Diving Charge -> immediately Taken Down (+1 Blood + Down)
        manualInjuryDice: [4, 3, 1], // +1 InjD -> 4+3 = 7 (DOWN against already-Down model -> +2 Blood!)
      }
    )!;
    assert.equal(diveFail.passed, false);
    assert.equal(diveFail.endsActivation, true);
    assert.equal(diveFail.addFlags.includes("down"), true);
    assert.equal(diveFail.markerDeltas.blood, 3); // 1 from Taken Down + 2 from 7-8 Down on already-Down!

    // C) Fix #5: Perched FLYING unit opting into Diving Charge skips Falling Injury on failure!
    const flyerId = store.spawnUnit({
      side: "south",
      code: "FLY",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      fly: true,
      x: 24.5,
      y: 23.4,
      z: 3.0,
    });
    store.startUnitActivation({
      unitId: flyerId,
      moveAllowanceInches: 10,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.updateActiveActivation({
      movementSlot: "charge",
      activeDragMode: "charge",
      chargeTargetIds: [closeEnemyId],
      chargeBonusRoll: 2,
      moveAllowanceInches: 10,
    });
    const flyElig = checkDivingChargeEligibility(
      store.getState(),
      v1_0Ruleset,
      flyerId,
      {
        dropInches: 3.0,
        fallLandingPos: { x: 25.3, y: 24.7 },
        fallLandingZ: 0,
      }
    );
    assert.equal(flyElig.eligible, true);
    assert.equal(flyElig.isPerchedFlyer, true);

    const flyDiveFail = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      flyerId,
      {
        dropInches: 3.0,
        landingPos: { x: 25.3, y: 24.7 },
        landingZ: 0,
      },
      { manualActionDice: [2, 2] }
    )!;
    assert.equal(flyDiveFail.passed, false);
    assert.equal(flyDiveFail.injuryResult, null); // FLYING skips Falling Injury!
    assert.equal(flyDiveFail.markerDeltas.blood, 1); // Only the +1 Blood from Taken Down
    assert.equal(flyDiveFail.addFlags.includes("down"), true);
    assert.equal(flyDiveFail.endsActivation, true);
  });

  it("5. resolves Ledge Knockdowns within <=1.0\" of open ledges while blocking walls (Fix #4), respecting Oracle Cloak, Torture, Lance of Asmoday AoE, Tormentor Chain pulls (Fix #6) & 1-step Undo", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.spawnTerrainPrefab("ruin_l_corner", { center: { x: 24, y: 24 } });

    // Fix #4: On `ruin_l_corner` at (24, 24), the +3.0" mezzanine spans x=[20.7..26.8], y=[21.7..24.1] (South arm)
    // and x=[20.7..23.1], y=[24.1..26.3] (West arm), with +6.0" solid SW corner walls along y=[21.25..21.7] & x=[20.25..20.7].
    // A 25mm model tucked deep in the SW corner at (21.5, 22.3, z=3.0) is 0.6" from the +6.0" outer walls
    // (`blockingZ = 6.0 >= 3.0 + 1.5`) and >1.3" from the open interior edges (y=24.1, x=23.1), so it MUST NOT fall backward through the wall!
    const walledProx = detectLedgeDropOffProximity({
      unitPos: { x: 21.5, y: 22.3, z: 3.0, rot: 0 },
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(walledProx, null);

    // Also test a climbable (non-impassable!) +5.0" outer wall directly behind a +3.0" ledge (`blockingZ: 5.0 >= 3.0 + 1.5`):
    const climbableBackWall = makeBoxTerrain(
      "climbable_back_wall",
      "ruin",
      0,
      5.0,
      ["climbable", "blocking", "cover"], // NOT impassable!
      { minX: 10, maxX: 16, minY: 9.5, maxY: 10.0 }
    );
    const smallBalcony = makeBoxTerrain(
      "balcony_3",
      "ruin",
      3.0,
      3.0,
      ["elevated", "climbable"],
      { minX: 10, maxX: 16, minY: 10.0, maxY: 14.0 }
    );
    const againstClimbableWallProx = detectLedgeDropOffProximity({
      unitPos: { x: 13.0, y: 10.65, z: 3.0, rot: 0 }, // 0.15" from South climbable wall, >2.8" from open North edge!
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      terrain: [smallBalcony, climbableBackWall],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(againstClimbableWallProx, null);

    // Unit standing near the open interior North mezzanine edge of `ruin_l_corner` at (25.2, 23.45, z=3.0) IS within <=1.0" of a 3.0" drop!
    const openProx = detectLedgeDropOffProximity({
      unitPos: { x: 25.2, y: 23.45, z: 3.0, rot: 0 },
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.ok(openProx);
    assert.equal(openProx.withinThreshold, true);
    assert.equal(openProx.dropInches, 3.0);

    // Direct Ledge Save check: rolled BEFORE Down applies (so 0 Down penalty -> exact 2d6!)
    const victimId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust,
      code: "YK",
      x: 25.2,
      y: 23.45,
      z: 3.0,
      upgradeIds: ["up_oraclebeastcloak"],
    });
    store.adjustUnitMarker(victimId, "sin", 4);

    const savePass = executeV1LedgeKnockdown(
      store.getState(),
      v1_0Ruleset,
      victimId,
      openProx,
      {
        manualActionDice: [4, 3], // 7 -> PASS without -1D Down penalty!
        applyTriggeringDownDirectly: true,
      }
    )!;
    assert.equal(savePass.passed, true);
    assert.equal(savePass.actionRoll!.allDice.length, 2);
    assert.equal(savePass.relocateTo, null);
    assert.equal(savePass.addFlags.includes("down"), true);

    // Fix #6: Oracle Beast Cloak (3 Sin -> No Effect) cancels Down BEFORE Ledge Knockdown triggers!
    const riflemanId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "RF",
      x: 25.2,
      y: 30.0,
      z: 0,
      equipmentIds: ["eq_boltactionrifle"],
    });
    const shootRifle = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      riflemanId,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "shoot")!;

    const cloakCancelPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: shootRifle,
      targetUnitId: victimId,
      manualActionDice: [5, 5, 5, 5], // Deterministic Hit
      perTargetDecisions: {
        [victimId]: {
          manualInjuryDice: [4, 4, 4], // 8 -> would be DOWN, but Oracle Cloak cancels to NO_EFFECT!
          oracleBeastCloakUsed: true,
        },
      },
    });
    assert.equal(cloakCancelPlan.targetInjuries[0].injury.finalOutcome, "NO_EFFECT");
    assert.equal(cloakCancelPlan.combatLogEntry.targets[0].ledgeCheck, undefined);

    // Manual Physical Dice Pause-and-Commit + 1-Step Ctrl+Z Undo when knocked Down on ledge
    const pausedPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: shootRifle,
      targetUnitId: victimId,
      manualActionDice: [5, 5, 5, 5],
      pauseBeforeUnfilledManualLedgeChecks: true,
      perTargetDecisions: {
        [victimId]: {
          manualInjuryDice: [4, 4, 4], // 8 -> DOWN!
        },
      },
    });
    assert.equal(pausedPlan.pendingManualLedgeChecks?.length, 1);

    const undoBefore = store.getUndoCount();
    const fullLedgeFailPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: shootRifle,
      targetUnitId: victimId,
      manualActionDice: [5, 5, 5, 5],
      perTargetDecisions: {
        [victimId]: {
          manualInjuryDice: [4, 4, 4], // 8 -> DOWN (+1 Blood)
          manualLedgeSaveDice: [2, 3, 2], // 5 -> FAIL Ledge Save -> Falls -3.0"!
          manualLedgeFallInjuryDice: [3, 2, 1], // +1 InjD -> 3+2 = 5 -> MINOR HIT (+1 Blood) BEFORE Down applies!
        },
      },
    });
    assert.equal(
      fullLedgeFailPlan.combatLogEntry.targets[0].ledgeCheck?.passed,
      false
    );
    store.commitCombatSubAttack({
      attackerId: riflemanId,
      actionMode: "shoot",
      weaponSlotKey: shootRifle.slotKey,
      unitDeltas: fullLedgeFailPlan.unitDeltas,
      combatLogEntry: fullLedgeFailPlan.combatLogEntry,
      rollLogEntries: fullLedgeFailPlan.rollLogEntries,
    });
    assert.equal(store.getUndoCount(), undoBefore + 1);
    assert.equal(store.getState().units[victimId].z, 0);
    assert.equal(store.getState().units[victimId].flags.includes("down"), true);
    assert.equal(store.getState().units[victimId].markers.blood, 2);

    // Single-step Ctrl+Z restores victim back onto the +3.0" ledge with 0 Blood and standing!
    store.undo();
    assert.equal(store.getState().units[victimId].z, 3.0);
    assert.equal(
      store.getState().units[victimId].flags.includes("down"),
      false
    );
    assert.equal(store.getState().units[victimId].markers.blood ?? 0, 0);

    // Fix #6: Roll-less `Torture ACTION` (`Taken Down` on friendly non-DEMONIC Wretched) triggers Ledge Knockdown!
    const wretchId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.lust,
      code: "WR",
      x: 23.8,
      y: 23.5,
      z: 3.0,
    });
    const torturerId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust,
      code: "TR",
      x: 23.8,
      y: 22.35,
      z: 3.0,
      equipmentIds: ["eq_tortureinstrument"],
    });
    const tortureAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      torturerId,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "torture")!;
    const tortureLedgePlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: torturerId,
      action: tortureAct,
      targetUnitId: wretchId,
      manualActionDice: [5, 5, 5],
      perTargetDecisions: {
        [wretchId]: {
          manualLedgeSaveDice: [2, 2], // Fail Ledge Save -> Falls off +3.0" deck!
          manualLedgeFallInjuryDice: [1, 1, 1],
        },
      },
    });
    assert.equal(
      tortureLedgePlan.combatLogEntry.targets[0].ledgeCheck?.passed,
      false
    );
    const victimTortureDelta = tortureLedgePlan.unitDeltas.find(
      (d) => d.unitId === wretchId
    )!;
    assert.equal(victimTortureDelta.movedTo?.z, 0);
    assert.equal(victimTortureDelta.addFlags.includes("down"), true);

    // Fix #6: `Lance of Asmoday` Ranged Crit (`New Sensations` 2" AoE Taken Down) triggers Ledge Knockdown on bystander!
    const bystanderId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "BY",
      x: 26.2,
      y: 23.45,
      z: 3.0, // <=2" from victimId and <=1.0" from the +3.0" open North mezzanine ledge!
    });
    const lancerId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_sorcerer",
      factionId: COURT_SIN_FACTION_IDS.lust,
      code: "LA",
      x: 25.2,
      y: 29.0,
      z: 0,
      equipmentIds: ["eq_lanceofasmoday"],
    });
    const lanceShoot = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      lancerId,
      { ignoreActivationLocks: true }
    ).find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_lanceofasmoday"
    )!;
    assert.ok(lanceShoot);

    const lanceCritPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: lancerId,
      action: lanceShoot,
      targetUnitId: victimId,
      manualActionDice: [6, 6, 6, 6], // 12 CRITICAL -> triggers New Sensations 2" AoE Taken Down!
      perTargetDecisions: {
        [victimId]: { manualInjuryDice: [2, 2] }, // Minor Hit on primary, then New Sensations knocks Down!
        [bystanderId]: {
          manualLedgeSaveDice: [2, 3], // Fail -> bystander Falls off +3.0" ledge!
          manualLedgeFallInjuryDice: [2, 2, 1],
        },
      },
    });
    const byLog = lanceCritPlan.combatLogEntry.targets.find(
      (t) => t.unitId === bystanderId
    )!;
    assert.ok(byLog);
    assert.equal(byLog.ledgeCheck?.passed, false);

    // Fix #6: `Tormentor Chain` pulling an elevated target off a +3.0" ledge triggers Falling Injury!
    const pullerId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_hellknight",
      code: "HK",
      x: 25.2,
      y: 28.0,
      z: 0,
      equipmentIds: ["eq_tormentorchain"],
    });
    const chainShoot = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      pullerId,
      { ignoreActivationLocks: true }
    ).find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_tormentorchain"
    )!;
    const pullPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: pullerId,
      action: chainShoot,
      targetUnitId: victimId,
      manualActionDice: [5, 5, 5, 5], // Deterministic Hit
      perTargetDecisions: {
        [victimId]: {
          manualInjuryDice: [1, 1], // No Effect on chain hit itself
          tormentorPullInches: 6, // Pulls victim from z=3.0 off the deck onto z=0 ground!
          manualPullFallInjuryDice: [3, 3, 1], // 6 -> MINOR HIT (+1 Blood) from -3.0" Fall!
        },
      },
    });
    const pullTgtLog = pullPlan.combatLogEntry.targets[0];
    assert.ok(pullTgtLog.forcedPullFall);
    assert.equal(pullTgtLog.forcedPullFall?.dropInches, 3.0);
    assert.equal(pullTgtLog.forcedPullFall?.fallOutcomeLabel, "Minor Hit");
    // 1+1=2 Minor Hit (+1 Blood) + Tormentor Chain SHRAPNEL (+1 Blood) + -3.0" Fall Minor Hit (+1 Blood) = 3 Blood
    assert.equal(pullTgtLog.bloodPlaced, 3);
  });

  it("6. enforces Dangerous Terrain >50% entry trigger, entryPos failure clamping (Fix #2), FLYING overflight vs landing, NEGATE DANGEROUS TERRAIN, and DEMONIC/NEGATE FIRE rider immunity", () => {
    const store = new EngineStore(v1_0Ruleset);
    // Spawn Burning Hellfire Crater (`DANGEROUS (FIRE)`) at (24, 24) (radius ~2.2")
    store.spawnTerrainPrefab("burning_hellfire_crater", {
      center: { x: 24, y: 24 },
    });

    // 1) Fix #2: Walking INTO `burning_hellfire_crater` emits 1 `DangerousTerrainEvent` at the >50% overlap entryPos
    const walkIn = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 19.0 },
        { x: 24, y: 29.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(walkIn.dangerousTerrainEvents.length, 1);
    assert.equal(walkIn.dangerousTerrainEvents[0].hasFire, true);
    assert.ok(walkIn.dangerousTerrainEvents[0].entryPos.y < 23.0);

    // 2) Fix #2: Walking OUT of a Dangerous piece the unit already started >50% inside emits 0 move hazard events!
    // (Instead, Start-of-Activation hook detects starting in Dangerous Terrain!)
    const walkOut = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 24.0 },
        { x: 24, y: 29.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(walkOut.dangerousTerrainEvents.length, 0);

    // 3) FLYING overflight (`19 -> 29`) emits 0 events, whereas FLYING landing (`19 -> 24`) emits 1 event!
    const flyOver = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 19.0 },
        { x: 24, y: 29.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(flyOver.dangerousTerrainEvents.length, 0);

    const flyLand = evaluateMovePath3D({
      rawPoints: [
        { x: 24, y: 19.0 },
        { x: 24, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(flyLand.dangerousTerrainEvents.length, 1);

    // 4) Non-immune mortal failing `DANGEROUS (FIRE)` Risky Roll clamps to `entryPos`, ends Activation,
    // and suffers FIRE Injury Roll (+1 extra Fire Blood Marker -> Minor Hit = +2 Blood)!
    const mortalId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "M1",
      x: 24,
      y: 29.0,
      z: 0,
    });
    store.startUnitActivation({
      unitId: mortalId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const mortalFail = executeV1DangerousTerrain(
      store.getState(),
      v1_0Ruleset,
      mortalId,
      walkIn.dangerousTerrainEvents[0],
      "move_entry",
      {
        manualActionDice: [2, 3], // 5 -> FAIL
        manualInjuryDice: [2, 2], // 4 -> MINOR HIT (+1 Blood) + FIRE rider (+1 Blood) = +2 Blood!
      }
    )!;
    assert.equal(mortalFail.passed, false);
    assert.equal(mortalFail.endsActivation, true);
    assert.equal(mortalFail.markerDeltas.blood, 2);
    assert.deepEqual(mortalFail.relocateTo, {
      x: walkIn.dangerousTerrainEvents[0].entryPos.x,
      y: walkIn.dangerousTerrainEvents[0].entryPos.y,
      z: walkIn.dangerousTerrainEvents[0].entryZ,
    });

    store.commitStuntOutcome(mortalId, mortalFail, { usedAtMoveStart: 0 });
    assert.ok(store.getState().units[mortalId].y < 23.0);
    assert.equal(store.getState().units[mortalId].markers.blood, 2);
    assert.equal(store.getState().activeActivation, null);

    // 5) DEMONIC unit (`NEGATE FIRE`) failing `DANGEROUS (FIRE)` Risky Roll blocks the extra Fire Blood Marker!
    const demonId = spawnCatalogUnitForTest(store, {
      side: "north",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      code: "DM",
      x: 24,
      y: 24.0,
      z: 0,
    });
    store.startUnitActivation({
      unitId: demonId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const startHooks = evaluateStartOfActivationHooks(
      store.getState(),
      v1_0Ruleset,
      demonId
    );
    assert.ok(startHooks.some((h) => h.key === "start_dangerous_terrain"));

    const demonFail = executeV1DangerousTerrain(
      store.getState(),
      v1_0Ruleset,
      demonId,
      walkIn.dangerousTerrainEvents[0],
      "activation_start",
      {
        manualActionDice: [2, 2], // 4 -> FAIL
        manualInjuryDice: [2, 2], // 4 -> MINOR HIT (+1 Blood; DEMONIC negates +1 Fire Blood -> only 1 Blood!)
      }
    )!;
    assert.equal(demonFail.passed, false);
    assert.equal(demonFail.markerDeltas.blood, 1);

    // 6) NEGATE DANGEROUS TERRAIN skips the check completely; mid-move Jump Down `Down` clamps to `fallLandingPos`!
    const immuneId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "IM",
      x: 24,
      y: 24.0,
      z: 0,
      extraKeywords: ["NEGATE DANGEROUS TERRAIN"],
    });
    const immuneRes = executeV1DangerousTerrain(
      store.getState(),
      v1_0Ruleset,
      immuneId,
      walkIn.dangerousTerrainEvents[0],
      "move_entry"
    )!;
    assert.equal(immuneRes.skippedRoll, true);
    assert.equal(immuneRes.passed, true);

    const midMoveFallClamp = executeV1FallingInjury(
      store.getState(),
      v1_0Ruleset,
      immuneId,
      {
        dropInches: 3.5,
        fallLandingPos: { x: 20.0, y: 20.0 },
        fallLandingZ: 0,
        spentInchesAtDrop: 1.5,
      },
      { manualInjuryDice: [4, 4, 1] } // 8 -> DOWN -> clamps unit back to `fallLandingPos` (20, 20)!
    )!;
    assert.equal(midMoveFallClamp.injuryResult?.finalOutcome, "DOWN");
    assert.deepEqual(midMoveFallClamp.relocateTo, { x: 20.0, y: 20.0, z: 0 });
    assert.equal(midMoveFallClamp.clampedMoveSpentInches, 1.5);
  });

  it("7. filters Z elevation badges strictly by partRole, eliminates phantom Cover-Hug pips on elevated decks/ladders, matches Down drag cap to halved Move, and toggles Legend state", () => {
    const store = new EngineStore(v1_0Ruleset);

    // 1) Legend toggle transient state
    assert.equal(store.isLegendOpen(), false);
    assert.equal(store.toggleLegend(), true);
    assert.equal(store.isLegendOpen(), true);
    store.setLegendOpen(false);
    assert.equal(store.isLegendOpen(), false);

    // 2) Strict `partRole` Z-pill filtering & uncovered lower-deck anchor on `2-Story Sniper Tower`
    const towerIds = store.spawnTerrainPrefab("ruin_sniper_tower", {
      center: { x: 24, y: 24 },
    });
    assert.equal(towerIds.length, 8);
    const towerParts = store
      .getState()
      .terrain.filter((t) => towerIds.includes(t.id));

    const pillIds = selectRepresentativeFloorPillIds(towerParts);
    const pillParts = towerParts.filter((p) => pillIds.has(p.id));
    assert.equal(
      pillParts.length,
      2,
      "Only Tier-1 (+3\") and Crow's Nest (+6\") walkable floors receive Z pills (never parapets, ladders, walls, or 0\" plinth)"
    );
    assert.deepEqual(
      pillParts.map((p) => p.floorZ).sort((a, b) => a - b),
      [3, 6]
    );
    for (const part of towerParts) {
      if (
        part.partRole === "window" ||
        part.partRole === "ladder" ||
        part.partRole === "wall" ||
        part.partRole === "footprint"
      ) {
        assert.equal(isFloorElevationPillCandidate(part), false);
      }
    }

    const tier1Deck = pillParts.find((p) => p.floorZ === 3)!;
    const tier2Deck = pillParts.find((p) => p.floorZ === 6)!;
    const tier1Anchor = computeFloorPillWorldAnchor(tier1Deck, towerParts);
    assert.equal(pointInPolygon(tier1Anchor, tier1Deck.points), true);
    assert.equal(
      pointInPolygon(tier1Anchor, tier2Deck.points),
      false,
      "Tier-1 Z +3\" badge anchor sits on exposed +3\" floor, NOT inside the +6\" Crow's Nest"
    );

    // Co-elevated touching floor slabs merge into 1 pill, whereas separated walkways across a 2.5" chasm both keep theirs
    const uIds = store.spawnTerrainPrefab("ruin_u_breached", {
      center: { x: 10, y: 10 },
    });
    const uParts = store.getState().terrain.filter((t) => uIds.includes(t.id));
    const uPillIds = selectRepresentativeFloorPillIds(uParts);
    assert.equal(
      uPillIds.size,
      2,
      "Separated West & East +3\" walkways across 2.5\" gap each retain their Z +3\" pill"
    );

    const touchingA = makeBoxTerrain("deck_a", "ruin", 3.0, 3.0, ["elevated"], {
      minX: 34,
      maxX: 37,
      minY: 10,
      maxY: 14,
    });
    touchingA.partRole = "floor";
    const touchingB = makeBoxTerrain("deck_b", "ruin", 3.0, 3.0, ["elevated"], {
      minX: 37,
      maxX: 39,
      minY: 10,
      maxY: 14,
    });
    touchingB.partRole = "floor";
    const mergedPills = selectRepresentativeFloorPillIds([touchingA, touchingB]);
    assert.equal(mergedPills.size, 1);
    assert.equal(mergedPills.has("deck_a"), true);

    // 3) No phantom Cover-Hug pips from ladders or floor slabs on +6" Crow's Nest or +3" Deck
    const sniperId = spawnCatalogUnitForTest(store, {
      side: "south",
      modelId: "md_sniperpriest",
      code: "SP",
      x: 24.15, // Near east edge of +6" Crow's Nest (x=24.7) right beside `ladder_3_to_6` (x=24.35..25.15, z=3..3.5)!
      y: 25.1,
      z: 6.0,
    });
    const sniperProfile = store.findUnitProfile(sniperId)!;
    const contactsNearLadderAtZ6 = computeUnitCoverHugContacts({
      unitProfile: sniperProfile,
      unitPos: store.getState().units[sniperId],
      terrain: towerParts,
    });
    assert.equal(
      contactsNearLadderAtZ6.length,
      0,
      "Model at z=+6.0\" beside +3\"->+6\" ladder and lower +3\" deck must get ZERO phantom Cover pips"
    );

    // Even at z=+3.0" right next to `ladder_3_to_6` (`blockingZ: 3.5`), `"ladder"` partRole never grants Cover
    store.moveUnit(sniperId, 25.5, 25.1, { z: 3.0 });
    const contactsBesideLadderAtZ3 = computeUnitCoverHugContacts({
      unitProfile: sniperProfile,
      unitPos: store.getState().units[sniperId],
      terrain: towerParts,
    });
    assert.equal(
      contactsBesideLadderAtZ3.some((c) => {
        const p = towerParts.find((tp) => tp.id === c.terrainId);
        return p?.partRole === "ladder" || p?.partRole === "floor";
      }),
      false
    );

    // Hugging NW corner of +6" Crow's Nest where `nw_bell_pillar` (Z 8.5") & `tier2_parapet_north` (Z 7.0") meet deduplicates overlapping corner pips
    store.moveUnit(sniperId, 22.25, 25.75, { z: 6.0 });
    const nwCornerContacts = computeUnitCoverHugContacts({
      unitProfile: sniperProfile,
      unitPos: store.getState().units[sniperId],
      terrain: towerParts,
    });
    assert.ok(nwCornerContacts.length >= 1 && nwCornerContacts.length <= 2);
    for (const c of nwCornerContacts) {
      const p = towerParts.find((tp) => tp.id === c.terrainId)!;
      assert.ok(p.blockingZ >= 6.5);
      assert.notEqual(p.partRole, "ladder");
      assert.notEqual(p.partRole, "floor");
    }

    // 4) Idle `Down` unit drag allowance matches effective halved `Stand+Move 3.0"` cap
    store.toggleUnitFlag(sniperId, "down");
    const downSpec = buildUnitSpatialOverlaySpec(
      store.getState(),
      v1_0Ruleset,
      sniperId,
      store.getForcedMoveConfig()
    )!;
    assert.equal(downSpec.innerMoveRadiusInches, 3);
    assert.equal(downSpec.innerMoveLabel, 'Stand+Move 3.0"');
    assert.equal(
      downSpec.activeDragAllowance?.maxMoveInches,
      3,
      "Idle Down 6\" unit must expose maxMoveInches = 3.0\" (not unhalved 6\")"
    );
  });

  it("8. blocks resting overlap on non-standable parapets/sills/linear walls (clamping 0.00\" flush for Cover) while allowing full Open/Jump-Down/Sheer vaulting onto the far side", () => {
    const store = new EngineStore(v1_0Ruleset);
    const r32 = mmToInches(32) * 0.5; // ~0.6299"

    // 1) Sandbag Barricade (1.0" high, y in [23.5 .. 24.5] when centered at (24, 24)):
    const [sandbagId] = store.spawnTerrainPrefab("sandbag_barricade", {
      center: { x: 24, y: 24 },
    });
    const sandbag = store
      .getState()
      .terrain.find((t) => t.id === sandbagId)!;
    assert.equal(isNonStandableBarrierPiece(sandbag), true);

    // Spawning directly on top of `sandbag_barricade` pushes unit 0.00" flush outside at z = 0"
    const spawnedOnWallId = store.spawnUnit({
      side: "south",
      code: "SW",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24.0,
      y: 24.0,
    });
    const spawnedState = store.getState().units[spawnedOnWallId];
    assert.equal(spawnedState.z, 0);
    assert.ok(
      computeBasePolygonOverlapRatio(
        {
          center: { x: spawnedState.x, y: spawnedState.y },
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        sandbag.points
      ) < 1e-4,
      "Unit spawned on sandbag must be pushed completely clear of the non-standable barrier"
    );
    store.deleteUnit(spawnedOnWallId);

    // Dragging from South (24, 21.0) onto the middle of the sandbag (24, 24.1) clamps flush against the South near face & claims Cover!
    const clampNearSandbag = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 21.0 },
        { x: 24.0, y: 24.1 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(clampNearSandbag.landingZ, 0);
    assert.ok(
      Math.abs(clampNearSandbag.landingPos.y - (23.5 - r32)) < 0.03,
      `Expected flush South near-face clamp ~${(23.5 - r32).toFixed(3)}, got ${clampNearSandbag.landingPos.y}`
    );
    assert.ok(
      computeBasePolygonOverlapRatio(
        {
          center: clampNearSandbag.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        sandbag.points
      ) < 1e-4
    );

    const trooperId = store.spawnUnit({
      side: "south",
      code: "TR",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: clampNearSandbag.landingPos.x,
      y: clampNearSandbag.landingPos.y,
      z: 0,
    });
    const hugSandbag = computeUnitCoverHugContacts({
      unitProfile: store.findUnitProfile(trooperId)!,
      unitPos: store.getState().units[trooperId],
      terrain: store.getState().terrain,
    });
    assert.equal(hugSandbag.length, 1);
    assert.equal(hugSandbag[0].terrainId, sandbagId);
    assert.ok(hugSandbag[0].gap2D <= 0.03);

    // Clamped mid-vault stop: starting 5.0" South (y = 18.5) with Move = 6.0" cannot clear North face (needs >6.63"), so backs off flush!
    const shortMidVault = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 18.5 },
        { x: 24.0, y: 27.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(shortMidVault.isClamped, true);
    assert.ok(Math.abs(shortMidVault.landingPos.y - (23.5 - r32)) < 0.04);
    assert.ok(
      computeBasePolygonOverlapRatio(
        {
          center: shortMidVault.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        sandbag.points
      ) < 1e-4
    );

    // Vaulting completely across 1.0" sandbag onto far walkable ground (24, 21.0 -> 24, 25.6) passes as Open terrain (0 climb cost, 0 Risky Roll)!
    const vaultOverSandbag = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 21.0 },
        { x: 24.0, y: 25.6 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(vaultOverSandbag.landingZ, 0);
    assert.ok(Math.abs(vaultOverSandbag.landingPos.y - 25.6) < 0.02);
    assert.equal(vaultOverSandbag.climbEvents.length, 0);
    assert.equal(vaultOverSandbag.totalClimbCost, 0);

    // 2) Vaulting >1.0" `ruined_stone_wall` (1.5" sheer height) requires +1.5" Risky Sheer Climb while landing clear on far side
    store.clearTable();
    store.spawnTerrainPrefab("ruined_stone_wall", { center: { x: 24, y: 24 } });
    const vaultStoneWall = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 22.0 },
        { x: 24.0, y: 25.6 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(vaultStoneWall.landingZ, 0);
    assert.ok(vaultStoneWall.landingPos.y > 25.1);
    assert.equal(vaultStoneWall.climbEvents.length, 1);
    assert.equal(vaultStoneWall.climbEvents[0].climbHeight, 1.5);
    assert.equal(vaultStoneWall.climbEvents[0].requiresRiskyRoll, true);

    // 3) Elevated Sniper Tower +6" Parapet (`tier2_parapet_north` at y in [26.15 .. 26.60] when tower is at (24, 24)):
    //    - Dragging into parapet (23.4, 26.45) clamps flush on +6" Crow's Nest without falling off!
    //    - Dragging completely past parapet (23.4, 27.6) vaults the 1.0" parapet for 0" climb and Jumps Down -6.0" (+2 InjD)!
    store.clearTable();
    const towerIds = store.spawnTerrainPrefab("ruin_sniper_tower", {
      center: { x: 24, y: 24 },
    });
    const northParapet = store
      .getState()
      .terrain.find(
        (t) => towerIds.includes(t.id) && t.partRole === "window" && t.floorZ === 6
      )!;
    assert.equal(isNonStandableBarrierPiece(northParapet), true);

    const clampAtCrowsNestParapet = evaluateMovePath3D({
      rawPoints: [
        { x: 23.4, y: 24.9 },
        { x: 23.4, y: 26.45 },
      ],
      startZ: 6.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(clampAtCrowsNestParapet.landingZ, 6.0);
    assert.equal(clampAtCrowsNestParapet.fallEvents.length, 0);
    assert.ok(
      Math.abs(clampAtCrowsNestParapet.landingPos.y - (26.15 - r32)) < 0.04
    );
    assert.ok(
      computeBasePolygonOverlapRatio(
        {
          center: clampAtCrowsNestParapet.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        northParapet.points
      ) < 1e-4
    );

    const vaultOffCrowsNestParapet = evaluateMovePath3D({
      rawPoints: [
        { x: 23.4, y: 24.9 },
        { x: 23.4, y: 27.6 },
      ],
      startZ: 6.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(vaultOffCrowsNestParapet.landingZ, 0);
    assert.equal(vaultOffCrowsNestParapet.climbEvents.length, 0);
    assert.equal(vaultOffCrowsNestParapet.fallEvents.length, 1);
    assert.equal(vaultOffCrowsNestParapet.fallEvents[0].dropInches, 6.0);
    assert.equal(vaultOffCrowsNestParapet.fallEvents[0].bonusInjuryDice, 2);

    // Flat area terrain (craters, rubble, barbed wire) remain 100% standable
    store.clearTable();
    const [craterId] = store.spawnTerrainPrefab("shell_crater", {
      center: { x: 24, y: 24 },
    });
    const crater = store.getState().terrain.find((t) => t.id === craterId)!;
    assert.equal(isNonStandableBarrierPiece(crater), false);
  });

  it("9. supports hollow underpasses (`undersideZ`) under bridges & Sniper Tower overhangs: clear under-bridge 2.5D LoS, layer-sticky Z=0\" underpass walk, +3\"->+3\" bank crossing, and [Alt] target-Z floor switching", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Place `ramshackle_bridge` (`floorZ: 3.0, blockingZ: 3.0, undersideZ: 2.75`, 7.0"x2.4") at (24, 24)
    const [bridgeId] = store.spawnTerrainPrefab("ramshackle_bridge", {
      center: { x: 24, y: 24 },
    });
    const bridge = store.getState().terrain.find((t) => t.id === bridgeId)!;
    assert.equal(bridge.undersideZ, 2.75);

    // Stacked walkable floors at (24, 24): [0, 3] for 1.5" infantry, [3] for 3.0" tall giant
    assert.deepEqual(
      getStackedWalkableFloorsAtPoint(
        { x: 24, y: 24 },
        1.5,
        store.getState().terrain,
        v1_0Ruleset.movement
      ),
      [0, 3]
    );
    assert.deepEqual(
      getStackedWalkableFloorsAtPoint(
        { x: 24, y: 24 },
        3.0,
        store.getState().terrain,
        v1_0Ruleset.movement
      ),
      [3]
    );

    // 1) Ground unit (Z = 0", h = 1.5") stops directly under bridge -> stays on Z = 0" underpass & exposes [0, 3] for [Alt] toggle!
    const stopUnderBridge = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 21.0 },
        { x: 24.0, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(stopUnderBridge.landingZ, 0);
    assert.deepEqual(stopUnderBridge.landingPos, { x: 24, y: 24 });
    assert.equal(stopUnderBridge.climbEvents.length, 0);
    assert.equal(stopUnderBridge.totalClimbCost, 0);
    assert.deepEqual(stopUnderBridge.availableTargetFloors, [0, 3]);
    assert.equal(
      isUnitUnderOverhangingDeck(
        stopUnderBridge.landingPos,
        stopUnderBridge.landingZ,
        store.getState().terrain
      )?.id,
      bridgeId
    );

    // Walking straight through underneath the bridge (24, 21.0 -> 24, 27.0) costs flat 6.0" Open ground movement (0 climb, 0 fall)!
    const walkThroughUnderBridge = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 21.0 },
        { x: 24.0, y: 27.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(walkThroughUnderBridge.landingZ, 0);
    assert.deepEqual(walkThroughUnderBridge.landingPos, { x: 24, y: 27 });
    assert.equal(walkThroughUnderBridge.climbEvents.length, 0);
    assert.equal(walkThroughUnderBridge.fallEvents.length, 0);
    assert.ok(Math.abs(walkThroughUnderBridge.effectiveMoveDist - 6.0) < 1e-4);

    // 2) Pressing [Alt] (`preferredTargetZ: 3.0`) climbs onto the +3.0" bridge deck (+3.0" Risky Sheer Climb)!
    const altClimbOntoBridge = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 21.5 },
        { x: 24.0, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      preferredTargetZ: 3.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(altClimbOntoBridge.landingZ, 3.0);
    assert.equal(altClimbOntoBridge.climbEvents.length, 1);
    assert.equal(altClimbOntoBridge.climbEvents[0].climbHeight, 3.0);

    // 3) Co-elevated +3.0" -> +3.0" bank entry onto `ramshackle_bridge` stays seamlessly at Z = +3.0"!
    store.spawnTerrainPrefab("trench_revetment_block", {
      center: { x: 17.0, y: 24.0 }, // East edge at x = 20.5 meets bridge West edge at x = 20.5!
    });
    const bankOntoBridge = evaluateMovePath3D({
      rawPoints: [
        { x: 19.2, y: 24.0 },
        { x: 23.5, y: 24.0 },
      ],
      startZ: 3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(bankOntoBridge.landingZ, 3.0);
    assert.equal(bankOntoBridge.climbEvents.length, 0);
    assert.equal(bankOntoBridge.fallEvents.length, 0);
    assert.ok(Math.abs(bankOntoBridge.effectiveMoveDist - 4.3) < 1e-4);

    // 4) 2.5D LoS passes CLEAR underneath `[2.75, 3.0]` bridge between two Z = 0" units, while `[2.75, 3.0]` slab blocks rays passing through the planks!
    const southUnderShooter = store.spawnUnit({
      side: "south",
      code: "GS",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24.0,
      y: 20.0,
      z: 0,
    });
    const northUnderTarget = store.spawnUnit({
      side: "north",
      code: "GN",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24.0,
      y: 28.0,
      z: 0,
    });
    const losUnderBridge = computeLoS25D({
      observerProfile: store.findUnitProfile(southUnderShooter)!,
      observerState: store.getState().units[southUnderShooter],
      targetProfile: store.findUnitProfile(northUnderTarget)!,
      targetState: store.getState().units[northUnderTarget],
      terrain: store.getState().terrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(
      losUnderBridge.status,
      "CLEAR",
      "Ground sightline [0..1.5\"] passes cleanly underneath suspended [2.75..3.0\"] bridge"
    );
    assert.equal(losUnderBridge.topRay.clear, true);
    assert.equal(losUnderBridge.baseRay.clear, true);
    assert.ok(losUnderBridge.intervals.some((iv) => (iv.slabs?.length ?? 0) > 0));

    // Observer whose eye sits inside/at slab height (z = 1.4, h = 1.5 -> eyeZ = 2.9" inside [2.75, 3.0] across the bridge) has rays through the slab blocked!
    store.updateUnitState(southUnderShooter, { z: 1.4 });
    store.updateUnitState(northUnderTarget, { z: 1.4 });
    const losClippedByBridgePlanks = computeLoS25D({
      observerProfile: store.findUnitProfile(southUnderShooter)!,
      observerState: store.getState().units[southUnderShooter],
      targetProfile: store.findUnitProfile(northUnderTarget)!,
      targetState: store.getState().units[northUnderTarget],
      terrain: store.getState().terrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(losClippedByBridgePlanks.topRay.clear, false);

    // 5) 2-Story Sniper Tower: +3.0" Tier-1 unit walks underneath +6.0" Crow's Nest (`undersideZ: 5.75`) staying at Z = +3.0" unless [Alt] (`preferredTargetZ: 6.0`) or ladder is used!
    store.clearTable();
    store.spawnTerrainPrefab("ruin_sniper_tower", { center: { x: 24, y: 24 } });
    const underCrowsNest = evaluateMovePath3D({
      rawPoints: [
        { x: 22.8, y: 22.2 }, // South-West on Tier-1 +3.0" deck (away from East ladder at x=24.35..25.15)
        { x: 22.8, y: 24.8 }, // Directly underneath NW +6.0" Crow's Nest!
      ],
      startZ: 3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(underCrowsNest.landingZ, 3.0);
    assert.equal(underCrowsNest.climbEvents.length, 0);
    assert.deepEqual(underCrowsNest.availableTargetFloors, [3, 6]);

    // `schemaVersion: 1` round-trip preserves `undersideZ`
    const json = store.serializePrettyMatchJson();
    const reimported = new EngineStore(v1_0Ruleset);
    assert.equal(reimported.importMatchStateJson(json).ok, true);
    assert.ok(
      reimported.getState().terrain.some((t) => t.undersideZ === 5.75)
    );
  });
});
