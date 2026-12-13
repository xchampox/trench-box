import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyMultiFloorAperturePiece,
  computeOpenXRayLedgeSegments,
  computeOuterMarginNameplateBox,
  computeUnderDeckUnitVisualStyle,
  computeXRayElevatedUnitVisualStyle,
  placeNonOverlappingXRayBadge,
  type ScreenBadgeBox,
  shouldUseOuterMarginNameplate,
  sortStackedUnitHitsForPicking,
} from "../src/engine/canvas";
import { rollDicePool } from "../src/engine/dice";
import { computeActionOdds } from "../src/engine/diceOdds";
import {
  computeLoS25D,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInPolygon,
  polygonCentroid,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type { UnitProfile } from "../src/engine/types";
import {
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  buildUnitSpatialOverlaySpec,
  computeChargeMoveAllowance,
  computeDashRollModifiers,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  evaluateStartOfActivationHooks,
  executeCombatSubAttack,
  executeV1DivingCharge,
  executeV1GapJump,
  executeV1LedgeKnockdown,
  executeV1SheerClimb,
  extractUnitCombatActions,
  getEligibleSinBatteries,
  getSideCritThreshold,
  resolveUnitChargeBonusSpec,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";

function spawnCatalogUnit(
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
    const existing = loadout.equipment.find((e) => e.id === eqId);
    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
    } else {
      loadout.equipment.push({
        id: eq.id,
        name: eq.name,
        count: 1,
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
  const draftProfile: UnitProfile = {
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

describe("Milestone 2 Pre-Commit Audit — Multi-Floor Apertures, X-Ray Focus & v1.1 RAW / 3D Distance Suite", () => {
  it("Part A: applies X-Ray depth blur & Z<=0.5\" click priority, and enforces single-floor (@0\", @+3\", @+6\") vs both-floor (0\"&+3\") aperture vertical intervals", () => {
    const store = new EngineStore(v1_0Ruleset);

    // 1) X-Ray depth-of-field blur & focus exceptions
    assert.deepEqual(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 0,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
      }),
      { blurred: false, filter: "none", alphaMultiplier: 1 }
    );
    assert.deepEqual(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 3.0,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
      }),
      { blurred: true, filter: "blur(0.9px)", alphaMultiplier: 0.76 }
    );
    assert.deepEqual(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 6.0,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
      }),
      { blurred: true, filter: "blur(1.15px)", alphaMultiplier: 0.76 }
    );
    // Crisp focus preserved when elevated unit is actively dragged, hovered, or locked as a combat target
    assert.equal(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 6.0,
        isActivelyDragged: true,
        isHoveredCombatTarget: false,
      }).blurred,
      false
    );
    assert.equal(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 3.0,
        isActivelyDragged: false,
        isHoveredCombatTarget: true,
      }).blurred,
      false
    );
    assert.equal(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 6.0,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
        isHoveredUnit: true,
      }).blurred,
      false
    );

    // 2) Lower-elevation (Z <= 0.5") click-picking priority in X-Ray
    const groundId = store.spawnUnit({
      side: "south",
      code: "G0",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24,
      y: 24,
      z: 0,
    });
    const deck3Id = store.spawnUnit({
      side: "north",
      code: "D3",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24,
      y: 24,
      z: 3.0,
    });
    const deck6Id = store.spawnUnit({
      side: "north",
      code: "D6",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 24,
      y: 24,
      z: 6.0,
    });
    const stackedCandidates = [
      { profile: store.findUnitProfile(groundId)!, z: 0, order: 0 },
      { profile: store.findUnitProfile(deck3Id)!, z: 3.0, order: 1 },
      { profile: store.findUnitProfile(deck6Id)!, z: 6.0, order: 2 },
    ];
    assert.deepEqual(
      sortStackedUnitHitsForPicking(stackedCandidates, false).map((p) => p.id),
      [deck6Id, deck3Id, groundId],
      "Normal view picks topmost Z first"
    );
    assert.deepEqual(
      sortStackedUnitHitsForPicking(stackedCandidates, true).map((p) => p.id),
      [groundId, deck3Id, deck6Id],
      "X-Ray view prioritizes lower-elevation (Z <= 0.5\") ground/underpass units first"
    );

    // 3) Showcase aperture classification across `ruin_l_corner`, `ruin_sniper_tower`, and `ruin_u_breached`
    store.clearTable();
    store.spawnTerrainPrefab("ruin_l_corner", { center: { x: 12, y: 12 } });
    store.spawnTerrainPrefab("ruin_sniper_tower", { center: { x: 24, y: 24 } });
    store.spawnTerrainPrefab("ruin_u_breached", { center: { x: 36, y: 36 } });
    const allShowcaseTerrain = store.getState().terrain;
    const primaryPills = allShowcaseTerrain
      .map((p) => classifyMultiFloorAperturePiece(p, allShowcaseTerrain))
      .filter((c) => c !== null && !c.isSecondaryHiddenPart)
      .map((c) => c!.pillText);

    assert.ok(primaryPills.includes('DOOR @0"'));
    assert.ok(primaryPills.includes('WIN @0"'));
    assert.ok(primaryPills.includes('WIN @+3"'));
    assert.ok(primaryPills.includes('WIN @+6"'));
    assert.ok(primaryPills.includes('WIN 0"&+3"'));
    assert.ok(primaryPills.includes('BREACH 0"&+3"'));

    // Upper-only `@+3"` / `@+6"` windows flag `isUpperOnly = true` (fade in X-Ray), whereas `@0"` and `0"&+3"` stay crisp (`isUpperOnly = false`)
    for (const piece of allShowcaseTerrain) {
      const cls = classifyMultiFloorAperturePiece(piece, allShowcaseTerrain);
      if (!cls || cls.isSecondaryHiddenPart) continue;
      if (cls.pillText === 'WIN @+3"' || cls.pillText === 'WIN @+6"') {
        assert.equal(cls.isUpperOnly, true);
      } else {
        assert.equal(cls.isUpperOnly, false);
      }
      if (cls.pillText.includes('0"&+3"')) {
        assert.equal(cls.dualTierTicks, true);
      }
    }

    // 4) Vertical-interval physics proof on `ruin_u_breached` centered at (24, 24):
    //    - East wall (`x in [27.75..28.20], y in [23.45..24.55]`) is `DOOR @0"` (`undersideZ: 2.5, floorZ: 3.0, blockingZ: 5.5`).
    //    - West wall (`x in [19.80..20.25], y in [23.45..24.55]`) is `BREACH 0"&+3"` (un-linteled full-height breach).
    //    - SW walkway face (`x in [20.55..22.35], y in [21.15..21.60]`) is `WIN @+3"` (`floorZ: 0, blockingZ: 4.0`).
    //    - SE walkway face (`x in [25.65..27.45], y in [21.15..21.60]`) is `WIN 0"&+3"` (`[0..1]` + `[2.75..4.0]`).
    store.clearTable();
    store.spawnTerrainPrefab("ruin_u_breached", { center: { x: 24, y: 24 } });

    // A) `DOOR @0"` at East doorway (`y = 24.0`):
    //    - Z = 0" 32mm unit walks straight through under `undersideZ: 2.5"` into the ground underpass (0 climb, 0 detour) and traces CLEAR LoS!
    const doorPassAtZ0 = evaluateMovePath3D({
      rawPoints: [
        { x: 29.4, y: 24.0 },
        { x: 26.6, y: 24.0 },
      ],
      startZ: 0,
      rot: 270,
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
    assert.equal(doorPassAtZ0.landingZ, 0);
    assert.equal(doorPassAtZ0.gapTooNarrow, false);
    assert.ok(
      Math.abs(doorPassAtZ0.landingPos.x - 26.6) < 0.05,
      `Expected Z=0 unit to pass cleanly under DOOR @0" lintel to x=26.6, got ${doorPassAtZ0.landingPos.x}`
    );

    //    - Z = +3.0" unit on `east_walkway` trying to exit straight East at `y = 24.0` is BLOCKED by the `[2.5..5.5]` upper wall lintel!
    const doorBlockedAtZ3 = evaluateMovePath3D({
      rawPoints: [
        { x: 26.8, y: 24.0 },
        { x: 28.0, y: 24.0 },
      ],
      startZ: 3.0,
      rot: 90,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 4,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: store.getState().board,
    });
    assert.equal(doorBlockedAtZ3.landingZ, 3.0);
    assert.ok(
      doorBlockedAtZ3.landingPos.x < 27.2,
      "Z=+3\" unit must be stopped flush inside the upper wall lintel above DOOR @0\""
    );

    // LoS across `DOOR @0"` (`x: 29.5 <-> 26.6, y = 24.0`): CLEAR at Z=0", BLOCKED at Z=+3.0"!
    const obsId = store.spawnUnit({
      side: "south",
      code: "O",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 29.5,
      y: 24.0,
      z: 0,
    });
    const tgtId = store.spawnUnit({
      side: "north",
      code: "T",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 26.6,
      y: 24.0,
      z: 0,
    });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "CLEAR"
    );
    store.updateUnitState(obsId, { z: 3.0 });
    store.updateUnitState(tgtId, { z: 3.0 });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "BLOCKED"
    );

    // B) `BREACH 0"&+3"` at West breach (`x: 18.5 <-> 21.4, y = 24.0`): CLEAR LoS at BOTH Z=0" and Z=+3.0"!
    store.moveUnit(obsId, 18.5, 24.0, { z: 0 });
    store.moveUnit(tgtId, 21.4, 24.0, { z: 0 });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "CLEAR"
    );
    store.updateUnitState(obsId, { z: 3.0 });
    store.updateUnitState(tgtId, { z: 3.0 });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "CLEAR"
    );

    // C) Contrast `WIN @+3"` (SW face `x = 21.5`) vs `WIN 0"&+3"` (SE face `x = 26.5`):
    //    - At Z = 0": `WIN @+3"` (`[0..4.0]` solid lower wall) BLOCKS LoS, while `WIN 0"&+3"` (`[1.0..2.75]` gap) grants PARTIAL LoS + Cover!
    store.moveUnit(obsId, 21.5, 19.0, { z: 0 });
    store.moveUnit(tgtId, 21.5, 22.35, { z: 0 });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "BLOCKED"
    );

    store.moveUnit(obsId, 26.5, 19.0, { z: 0 });
    store.moveUnit(tgtId, 26.5, 22.35, { z: 0 });
    assert.equal(
      computeLoS25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).status,
      "PARTIAL"
    );
    assert.equal(
      evaluateTargetCover25D({
        observerProfile: store.findUnitProfile(obsId)!,
        observerState: store.getState().units[obsId],
        targetProfile: store.findUnitProfile(tgtId)!,
        targetState: store.getState().units[tgtId],
        terrain: store.getState().terrain,
        statusFlags: v1_0Ruleset.statusFlags,
      }).hasCover,
      true
    );

    //    - At Z = +3.0": BOTH `WIN @+3"` and `WIN 0"&+3"` grant PARTIAL LoS + Cover and <=1" free vaulting!
    for (const wx of [21.5, 26.5]) {
      store.moveUnit(obsId, wx, 19.0, { z: 3.0 });
      store.moveUnit(tgtId, wx, 22.35, { z: 3.0 });
      assert.equal(
        computeLoS25D({
          observerProfile: store.findUnitProfile(obsId)!,
          observerState: store.getState().units[obsId],
          targetProfile: store.findUnitProfile(tgtId)!,
          targetState: store.getState().units[tgtId],
          terrain: store.getState().terrain,
          statusFlags: v1_0Ruleset.statusFlags,
        }).status,
        "PARTIAL"
      );
      assert.equal(
        evaluateTargetCover25D({
          observerProfile: store.findUnitProfile(obsId)!,
          observerState: store.getState().units[obsId],
          targetProfile: store.findUnitProfile(tgtId)!,
          targetState: store.getState().units[tgtId],
          terrain: store.getState().terrain,
          statusFlags: v1_0Ruleset.statusFlags,
        }).hasCover,
        true
      );
    }

    //    - From Z = 0": crossing `WIN @+3"` onto `+3"` deck requires Risky Sheer Climb, whereas `WIN 0"&+3"` lets Z=0" vault into the Z=0" underpass with 0 climb!
    const climbWinAt3 = evaluateMovePath3D({
      rawPoints: [
        { x: 21.5, y: 19.8 },
        { x: 21.5, y: 22.5 },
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
      blockers: [
        {
          id: "none",
          side: "north",
          center: { x: 1, y: 1 },
          rot: 0,
          base: { kind: "round", mm: 25 },
          z: 0,
          effHeight: 1.5,
        },
      ],
      board: store.getState().board,
    });
    assert.equal(climbWinAt3.landingZ, 3.0);
    assert.equal(climbWinAt3.climbEvents.length, 1);
    assert.equal(climbWinAt3.climbEvents[0].requiresRiskyRoll, true);

    const vaultWinBothAtZ0 = evaluateMovePath3D({
      rawPoints: [
        { x: 26.5, y: 19.8 },
        { x: 26.5, y: 22.5 },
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
    assert.equal(vaultWinBothAtZ0.landingZ, 0);
    assert.equal(vaultWinBothAtZ0.climbEvents.length, 0);
    assert.equal(vaultWinBothAtZ0.totalClimbCost, 0);
  });

  it("Audit 1: gates unit-to-unit base collision strictly on |z1 - z2| < 2.0\" and measures 1\" engagement, Shoot locks, Free Strikes, weapon Ranges & Auras in 3D", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.spawnTerrainPrefab("ramshackle_bridge", { center: { x: 24, y: 24 } });

    // Overhead rifleman standing on +3.0" bridge at (24, 24, z = 3.0)
    const bridgeEnemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "BE",
      x: 24.0,
      y: 24.0,
      z: 3.0,
      equipmentIds: ["eq_boltactionrifle"],
    });

    // 50mm Hell Knight (`silhouetteHeight: 2.15"`) walking at Z = 0" directly under (24, 24) (`undersideZ: 2.75"`):
    // |0 - 3.0| = 3.0" >= 2.0" -> ZERO unit-to-unit collision!
    const underWalkerId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_hellknight",
      code: "HK",
      x: 24.0,
      y: 20.0,
      z: 0,
      equipmentIds: ["eq_pistol"],
    });
    const underMove = evaluateMovePath3D({
      rawPoints: [
        { x: 24.0, y: 20.0 },
        { x: 24.0, y: 24.0 },
      ],
      startZ: 0,
      rot: 0,
      base: store.findUnitProfile(underWalkerId)!.base,
      effHeight: store.findUnitProfile(underWalkerId)!.silhouetteHeight,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: store.getState().terrain,
      movementRules: v1_0Ruleset.movement,
      blockers: store.getActiveUnitFootprints(underWalkerId),
      board: store.getState().board,
    });
    assert.deepEqual(
      underMove.landingPos,
      { x: 24, y: 24 },
      "Z=0\" underpass unit must park directly under Z=+3.0\" bridge unit without colliding (|Δz| = 3.0\" >= 2.0\")"
    );
    assert.equal(underMove.landingZ, 0);
    store.moveUnit(underWalkerId, 24.0, 24.0, { z: 0 });
    assert.deepEqual(
      {
        x: store.getState().units[underWalkerId].x,
        y: store.getState().units[underWalkerId].y,
        z: store.getState().units[underWalkerId].z,
      },
      { x: 24, y: 24, z: 0 }
    );

    // Even when a tall 3.55" Winged Praetor at Z = 0" (`[0..3.55"]`) stands directly below a Z = +3.0" unit (`[3.0..4.5"]`)
    // on a high-clearance viaduct (`undersideZ: 3.70"`), |0 - 3.0| = 3.0" >= 2.0" still blocks false vertical-span unit collision!
    const tallPraetorId = store.spawnUnit({
      side: "south",
      code: "TP",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 3.55,
      x: 34.0,
      y: 34.0,
      z: 0,
    });
    const overheadDeckUnitId = store.spawnUnit({
      side: "north",
      code: "OD",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 34.0,
      y: 34.0,
      z: 3.0,
    });
    assert.deepEqual(
      {
        x: store.getState().units[overheadDeckUnitId].x,
        y: store.getState().units[overheadDeckUnitId].y,
        z: store.getState().units[overheadDeckUnitId].z,
      },
      { x: 34, y: 34, z: 3 }
    );
    store.deleteUnit(tallPraetorId);
    store.deleteUnit(overheadDeckUnitId);

    // Conversely, two units with |z1 - z2| = 1.5" < 2.0" DO collide to 0.00" flush contact!
    const lowStepBlockerId = store.spawnUnit({
      side: "north",
      code: "LB",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 10.0,
      y: 10.0,
      z: 1.5,
    });
    const sameTierMoverId = store.spawnUnit({
      side: "south",
      code: "SM",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 10.0,
      y: 10.0,
      z: 0,
    });
    const g2SameTier = measureBaseEdgeGap2D(
      {
        center: {
          x: store.getState().units[sameTierMoverId].x,
          y: store.getState().units[sameTierMoverId].y,
        },
        rot: 0,
        base: { kind: "round", mm: 32 },
      },
      {
        center: {
          x: store.getState().units[lowStepBlockerId].x,
          y: store.getState().units[lowStepBlockerId].y,
        },
        rot: 0,
        base: { kind: "round", mm: 32 },
      }
    ).gap2D;
    assert.ok(
      Math.abs(g2SameTier) < 0.02,
      `Expected |Δz| = 1.5" < 2.0" bases to push flush (0.00" 2D gap), got ${g2SameTier}`
    );
    store.deleteUnit(lowStepBlockerId);
    store.deleteUnit(sameTierMoverId);

    // 3D Engagement & Shoot Lock check: `bridgeEnemyId` at (24, 24, z=3) vs `underWalkerId` at (24, 24, z=0)
    // has 2D gap = 0" but 3D gap = 3.0" > 1.0" -> NOT engaged! Bridge rifleman CAN take Shoot ACTION and Move without Free Strikes!
    store.startUnitActivation({
      unitId: bridgeEnemyId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const bridgeEcon = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      bridgeEnemyId
    )!;
    assert.equal(bridgeEcon.isEngaged, false);
    assert.equal(bridgeEcon.shootStatus.enabled, true);
    assert.equal(bridgeEcon.moveStatus.enabled, true);

    // 3D Weapon Range check: 12" Pistol from (24, 24, z=0) to target at horizontal edge gap 11.7" and z=+3.0":
    // 2D gap = 11.7" <= 12", but 3D gap = hypot(11.7, 3.0) = 12.08" > 12.0" -> OUT OF RANGE!
    const highFarTargetId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "HF",
      x: 24.0,
      y: 24.0 + 11.7 + (40 + 25) / (2 * 25.4), // exact 2D edge-to-edge gap = 11.70" (<= 12.0"), 3D = 12.08" (> 12.0")!
      z: 3.0,
    });
    const g2Range = measureBaseEdgeGap2D(
      {
        center: { x: 24, y: 24 },
        rot: 0,
        base: store.findUnitProfile(underWalkerId)!.base,
      },
      {
        center: {
          x: store.getState().units[highFarTargetId].x,
          y: store.getState().units[highFarTargetId].y,
        },
        rot: 0,
        base: store.findUnitProfile(highFarTargetId)!.base,
      }
    ).gap2D;
    const g3Range = measureBaseEdgeGap3D(g2Range, 0, 3.0);
    assert.ok(g2Range <= 11.75 && g3Range > 12.05);

    const pistolShoot = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      underWalkerId,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "shoot" && a.sourceId === "eq_pistol")!;
    const rangePreview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: underWalkerId,
      action: pistolShoot,
      targetUnitId: highFarTargetId,
    });
    assert.equal(rangePreview.legality.legal, false);
    assert.ok(rangePreview.legality.gap2D <= 11.75);
    assert.ok(rangePreview.legality.gap3D > 12.05);
    assert.match(rangePreview.legality.reason ?? "", /range/i);

    // 3D Aura check: Musical Instrument <= 4" Dash +1D:
    // Musician at z=+6.0" above friendly runner at z=0" (`gap2D = 0"`, `gap3D = 6.0" > 4.0"`) -> NO Dash +1D!
    store.clearTable();
    const musicianId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "MU",
      x: 20,
      y: 20,
      z: 6.0,
      equipmentIds: ["eq_musicalinstrument"],
    });
    const runnerId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "RN",
      x: 20.1,
      y: 20,
      z: 0,
    });
    store.startUnitActivation({
      unitId: runnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const dashOut3DAura = computeDashRollModifiers(
      store.getState(),
      v1_0Ruleset,
      runnerId
    );
    assert.equal(dashOut3DAura.diceMod, 0);

    // Lower musician to z=+3.0" (`gap3D ~ 3.0" <= 4.0"`) -> Dash +1D applies!
    store.updateUnitState(musicianId, { z: 3.0 });
    const dashIn3DAura = computeDashRollModifiers(
      store.getState(),
      v1_0Ruleset,
      runnerId
    );
    assert.equal(dashIn3DAura.diceMod, 1);
  });

  it("Audit 2: enforces Pride Proud Standard (11+ Crit on Attacks ONLY in live rolls & combinatorics), Non Pavebo (Open + No Cover), and Goetic Sin-spend block", () => {
    const store = new EngineStore(v1_0Ruleset);
    const prideFid = COURT_SIN_FACTION_IDS.pride;

    const flagBearerId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_hellknight",
      factionId: prideFid,
      code: "FG",
      x: 10,
      y: 10,
      z: 0,
      equipmentIds: ["eq_troopflag", "eq_ophidianrifle"],
    });
    const prideCasterId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sorcerer",
      factionId: prideFid,
      code: "SC",
      x: 14,
      y: 10,
      z: 0,
      equipmentIds: ["eq_tortureinstrument"],
    });
    const wretchVictimId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_wretched",
      factionId: prideFid,
      code: "WR",
      x: 15.1,
      y: 10,
      z: 0,
    });
    const enemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_yeoman",
      code: "EN",
      x: 14,
      y: 20,
      z: 0,
    });
    store.adjustUnitMarker(prideCasterId, "sin", 3);

    // 1) Attacks get 11+ Crit in BOTH closed-form combinatorics AND live rolls!
    assert.equal(
      getSideCritThreshold(store.getState(), v1_0Ruleset, "south", undefined, true),
      11
    );
    assert.equal(
      getSideCritThreshold(store.getState(), v1_0Ruleset, "south", undefined, false),
      12
    );

    const baseOdds12 = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
    });
    const proudOdds11 = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      critTargetOverride: 11,
    });
    assert.ok(Math.abs(baseOdds12.critProb - 1 / 36) < 1e-9);
    assert.ok(Math.abs(proudOdds11.critProb - 3 / 36) < 1e-9);

    // `dice.ts` pool roller with `critTargetOverride: 11` classifies [6, 5] = 11 as CRITICAL, while default stays SUCCESS
    const deterministic65 = (() => {
      const seq = [5 / 6 + 0.01, 4 / 6 + 0.01];
      let idx = 0;
      return () => seq[idx++ % seq.length];
    })();
    const attackPoolRoll = rollDicePool({
      rulesetDice: v1_0Ruleset.dice,
      mode: "action",
      diceMod: 0,
      critTargetOverride: 11,
      turn: 1,
      actorLabel: "Attack",
      rng: deterministic65,
    });
    assert.equal(attackPoolRoll.total, 11);
    assert.equal(attackPoolRoll.outcome, "CRITICAL");

    const nonAttackPoolRoll = rollDicePool({
      rulesetDice: v1_0Ruleset.dice,
      mode: "action",
      diceMod: 0,
      turn: 1,
      actorLabel: "Dash",
      rng: (() => {
        const seq = [5 / 6 + 0.01, 4 / 6 + 0.01];
        let idx = 0;
        return () => seq[idx++ % seq.length];
      })(),
    });
    assert.equal(nonAttackPoolRoll.total, 11);
    assert.equal(nonAttackPoolRoll.outcome, "SUCCESS");

    // Live Ranged Attack (`Burning Inferno` / `Ophidian Rifle`) crits on 11 ([6, 5]), whereas non-attack `Torture ACTION`, `Dash`, `Climb`, `Morale` keep 12+!
    const casterActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      prideCasterId,
      { ignoreActivationLocks: true }
    );
    const inferno1 = casterActions.find(
      (a) => a.actionKey === "spell:up_goetic_burninginferno:1"
    )!;
    const tortureAct = casterActions.find((a) => a.actionMode === "torture")!;

    const infernoPreview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: prideCasterId,
      action: inferno1,
      targetUnitId: enemyId,
    });
    assert.equal(infernoPreview.critThreshold, 11);
    const infernoExec11 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: prideCasterId,
      action: inferno1,
      targetUnitId: enemyId,
      manualActionDice: [6, 5, 1], // +1D -> keeps 6+5 = 11 -> CRITICAL!
      perTargetDecisions: { [enemyId]: { manualInjuryDice: [2, 2, 1, 1] } },
    });
    assert.equal(infernoExec11.actionRoll.isCrit, true);

    const torturePreview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: prideCasterId,
      action: tortureAct,
      targetUnitId: wretchVictimId,
    });
    assert.equal(
      torturePreview.critThreshold,
      12,
      "Non-attack Torture ACTION must stay at 12+ Crit even under Proud Standard"
    );

    store.startUnitActivation({
      unitId: prideCasterId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });

    const climbRes11 = executeV1SheerClimb(
      store.getState(),
      v1_0Ruleset,
      prideCasterId,
      {
        at: { x: 14, y: 10 },
        climbHeight: 2.0,
        fromZ: 0,
        toZ: 2.0,
        startZ: 0,
        direction: "up",
        edgeKind: "sheer",
        requiresRiskyRoll: true,
        wallBasePos: { x: 14, y: 10 },
        fullLedgePos: { x: 14, y: 11 },
      },
      { manualActionDice: [6, 5] }
    )!;
    assert.equal(climbRes11.actionRoll!.outcome, "SUCCESS");

    const jumpRes11 = executeV1GapJump(
      store.getState(),
      v1_0Ruleset,
      prideCasterId,
      {
        takeoffPos: { x: 14, y: 10 },
        takeoffZ: 3.0,
        landingPos: { x: 16, y: 10 },
        landingZ: 3.0,
        gapWidthInches: 2.0,
        depthInches: 3.0,
        upwardDeltaZ: 0,
        downwardDropZ: 0,
        totalJumpCostInches: 2.0,
      },
      { manualActionDice: [6, 5] }
    )!;
    assert.equal(jumpRes11.actionRoll!.outcome, "SUCCESS");

    const diveRes11 = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      prideCasterId,
      {
        dropInches: 3.0,
        landingPos: { x: 14, y: 10 },
        landingZ: 0,
      },
      { manualActionDice: [6, 5] }
    )!;
    assert.equal(diveRes11.actionRoll!.outcome, "SUCCESS");

    const ledgeRes11 = executeV1LedgeKnockdown(
      store.getState(),
      v1_0Ruleset,
      prideCasterId,
      {
        withinThreshold: true,
        gapToLedgeInches: 0.4,
        ledgeEdgePoint: { x: 14, y: 10.4 },
        outwardNormal: { x: 0, y: 1 },
        fromZ: 3.0,
        fromTerrainId: "t1",
        fromTerrainLabel: "Ledge",
        fallLandingPos: { x: 14, y: 11.4 },
        fallLandingZ: 0,
        dropInches: 3.0,
        bonusInjuryDice: 1,
      },
      { manualActionDice: [6, 5], applyTriggeringDownDirectly: false }
    )!;
    assert.equal(ledgeRes11.actionRoll!.outcome, "SUCCESS");

    // Knocking the `Troop Flag` bearer `Down` immediately reverts Attack Crit threshold to 12+!
    store.toggleUnitFlag(flagBearerId, "down");
    const infernoAfterFlagDown = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: prideCasterId,
      action: inferno1,
      targetUnitId: enemyId,
    });
    assert.equal(infernoAfterFlagDown.critThreshold, 12);
    store.toggleUnitFlag(flagBearerId, "down");

    // 2) `Non Pavebo` (+2 Sin): requires Open terrain (NOT Difficult/Dangerous) AND NO Cover!
    // Standing in Open terrain at (10, 10) -> grants `non_pavebo`!
    assert.equal(
      evaluateStartOfActivationHooks(store.getState(), v1_0Ruleset, flagBearerId).some(
        (h) => h.key === "non_pavebo"
      ),
      true
    );

    // Move >50% into pure DANGEROUS `barbed_wire_roll` (has NO `"cover"` tag, NO `"difficult"` tag!) -> NOT Open terrain -> NO `non_pavebo`!
    store.spawnTerrainPrefab("barbed_wire_roll", { center: { x: 24, y: 10 } });
    store.moveUnit(flagBearerId, 24, 10, { z: 0 });
    assert.equal(
      evaluateStartOfActivationHooks(store.getState(), v1_0Ruleset, flagBearerId).some(
        (h) => h.key === "non_pavebo"
      ),
      false,
      "Dangerous terrain is NOT Open terrain and must block Non Pavebo +2 Sin"
    );

    // Move >50% into DIFFICULT `shallow_stream_ford` (has NO `"cover"` tag!) -> NOT Open terrain -> NO `non_pavebo`!
    store.clearTable();
    const fb2 = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_hellknight",
      factionId: prideFid,
      code: "FB",
      x: 24,
      y: 24,
      z: 0,
    });
    store.spawnTerrainPrefab("shallow_stream_ford", { center: { x: 24, y: 24 } });
    assert.equal(
      evaluateStartOfActivationHooks(store.getState(), v1_0Ruleset, fb2).some(
        (h) => h.key === "non_pavebo"
      ),
      false,
      "Difficult terrain is NOT Open terrain and must block Non Pavebo +2 Sin"
    );

    // Hugging <=0.5" flush against a 1.0" Sandbag Barricade on Open ground -> in Cover -> NO `non_pavebo`!
    store.clearTable();
    store.spawnTerrainPrefab("sandbag_barricade", { center: { x: 24, y: 24 } });
    const fbCover = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_hellknight",
      factionId: prideFid,
      code: "FC",
      x: 24,
      y: 22.4, // 50mm base radius ~0.984", sandbag South edge at y=23.5 -> gap ~0.12" <= 0.5" Cover!
      z: 0,
    });
    assert.equal(
      evaluateStartOfActivationHooks(store.getState(), v1_0Ruleset, fbCover).some(
        (h) => h.key === "non_pavebo"
      ),
      false,
      "Pride ELITE hugging <=0.5\" of a Cover wall must NOT gain Non Pavebo +2 Sin"
    );
    // Step 1.5" back into the open (`gap > 0.5"`) -> regains `non_pavebo`!
    store.moveUnit(fbCover, 24, 21.0, { z: 0 });
    assert.equal(
      evaluateStartOfActivationHooks(store.getState(), v1_0Ruleset, fbCover).some(
        (h) => h.key === "non_pavebo"
      ),
      true
    );

    // 3) Pride Goetic Sin-battery restriction: blocks spending Sin off other friendly models with ANY Goetic Powers (including Goetic Warlock!)
    store.clearTable();
    const caster = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sorcerer",
      factionId: prideFid,
      code: "CS",
      x: 10,
      y: 10,
    });
    const yokeNoGoetic = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yokefiend",
      factionId: prideFid,
      code: "YK",
      x: 12,
      y: 10,
    });
    const saintNoGoetic = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_desecratedsaint",
      factionId: prideFid,
      code: "ST",
      x: 14,
      y: 10,
    });
    const hkWithBloodMagic = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_hellknight",
      factionId: prideFid,
      code: "HK",
      x: 16,
      y: 10,
      upgradeIds: ["up_bloodmagic"],
    });
    const warlockWithPortal = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_goeticwarlock",
      factionId: prideFid,
      code: "GW",
      x: 18,
      y: 10,
      upgradeIds: ["up_goeticportal"],
    });
    for (const uid of [
      caster,
      yokeNoGoetic,
      saintNoGoetic,
      hkWithBloodMagic,
      warlockWithPortal,
    ]) {
      store.adjustUnitMarker(uid, "sin", 2);
    }

    const eligibleIds = getEligibleSinBatteries(
      store.getState(),
      v1_0Ruleset,
      "south",
      caster
    ).map((b) => b.unitId);
    assert.deepEqual(
      new Set(eligibleIds),
      new Set([caster, yokeNoGoetic, saintNoGoetic]),
      "Pride caster can spend own Sin and 0-Goetic friendlies, but NEVER other friendlies with Goetic Powers"
    );
  });

  it("Audit 3: halves (min(12, baseMove + chargeBonus)) * 0.5 retaining .5\" fractions when standing from Down (unless Relentless / Nimble)", () => {
    const store = new EngineStore(v1_0Ruleset);
    const yeomanId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "Y1",
      x: 10,
      y: 10,
    });
    const yeomanProf = store.findUnitProfile(yeomanId)!;

    // 6" Move + 5" Charge = 11" -> stood up from Down = 5.5" (exact .5" fraction retained!)
    assert.equal(
      computeChargeMoveAllowance(yeomanProf, v1_0Ruleset, true, 5),
      5.5
    );
    // 6" Move + 3" Charge = 9" -> stood up from Down = 4.5"
    assert.equal(
      computeChargeMoveAllowance(yeomanProf, v1_0Ruleset, true, 3),
      4.5
    );

    // 8" Pit Locust + 6" Charge -> capped at 12.0" BEFORE halving -> 6.0" when stood up
    const locustId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_pitlocust",
      code: "PL",
      x: 12,
      y: 10,
    });
    assert.equal(
      computeChargeMoveAllowance(
        store.findUnitProfile(locustId)!,
        v1_0Ruleset,
        true,
        6
      ),
      6.0
    );

    // `Nimble` / `Relentless` stands up without penalty -> full 11.0"!
    const nimbleId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "NB",
      x: 14,
      y: 10,
      advancementIds: ["sk_nimble"],
    });
    assert.equal(
      computeChargeMoveAllowance(
        store.findUnitProfile(nimbleId)!,
        v1_0Ruleset,
        true,
        5
      ),
      11.0
    );
  });

  it("Audit 4: enforces bidirectional HEAVY locks & max-1 HEAVY cap on non-STRONG (negated by STRONG), and non-ASSAULT PISTOL Shoot vs Fight locks & <=1\" Ranged melee shot", () => {
    const store = new EngineStore(v1_0Ruleset);
    const antiochFid = "fc_principalityofnewantioch";

    // 1) Non-STRONG Yeoman: max 1 HEAVY item, +0" Charge Bonus, bidirectional Move/Dash <-> HEAVY Shoot lockouts
    const heavyYeomanId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      factionId: antiochFid,
      code: "HY",
      x: 10,
      y: 10,
      equipmentIds: ["eq_heavyshotgun"],
    });
    const hyProf = store.findUnitProfile(heavyYeomanId)!;

    // Equipping a 2nd HEAVY item (`eq_greathammer`) on non-STRONG fails validation!
    const nonStrongTwoHeavy = validateUnitLoadout({
      state: store.getState(),
      catalog: v1_0Ruleset.catalog,
      factionId: antiochFid,
      profile: hyProf,
      equipmentList: [
        { id: "eq_heavyshotgun", name: "Heavy Shotgun", count: 1 },
        { id: "eq_greathammer", name: "Great Hammer", count: 1 },
      ],
    });
    assert.equal(nonStrongTwoHeavy.valid, false);
    assert.ok(
      nonStrongTwoHeavy.violations.some((v) => v.includes("Max 1 HEAVY"))
    );

    // STRONG Mechanised Heavy Infantry (`NEGATE HEAVY`) CAN carry 2 HEAVY items (Heavy Shotgun + Great Hammer)!
    const mhiId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_mechanisedheavyinfantry",
      factionId: antiochFid,
      code: "MH",
      x: 12,
      y: 10,
    });
    const strongTwoHeavy = validateUnitLoadout({
      state: store.getState(),
      catalog: v1_0Ruleset.catalog,
      factionId: antiochFid,
      profile: store.findUnitProfile(mhiId)!,
      equipmentList: [
        { id: "eq_heavyshotgun", name: "Heavy Shotgun", count: 1 },
        { id: "eq_greathammer", name: "Great Hammer", count: 1 },
      ],
    });
    assert.equal(strongTwoHeavy.valid, true);

    // Non-STRONG carrying HEAVY gets 0 Charge Bonus
    assert.equal(
      resolveUnitChargeBonusSpec(hyProf, v1_0Ruleset.catalog, v1_0Ruleset).kind,
      "heavy_zero"
    );

    // Direction A: Firing HEAVY weapon first locks Move, Dash, Charge, Retreat AND zeroes canvas drag allowance!
    const targetId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "HT",
      x: 10,
      y: 18,
    });
    store.startUnitActivation({
      unitId: heavyYeomanId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const heavyShootAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      heavyYeomanId
    ).find((a) => a.actionMode === "shoot" && a.sourceId === "eq_heavyshotgun")!;
    assert.equal(heavyShootAct.enabled, true);

    const shotPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: heavyYeomanId,
      action: heavyShootAct,
      targetUnitId: targetId,
      manualActionDice: [2, 2],
    });
    store.commitCombatSubAttack({
      attackerId: heavyYeomanId,
      actionMode: "shoot",
      weaponSlotKey: heavyShootAct.slotKey,
      isHeavyWeapon: true,
      isAssaultWeapon: false,
      unitDeltas: shotPlan.unitDeltas,
      combatLogEntry: shotPlan.combatLogEntry,
      rollLogEntries: shotPlan.rollLogEntries,
    });

    const econAfterHeavyShot = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      heavyYeomanId
    )!;
    assert.equal(econAfterHeavyShot.moveStatus.enabled, false);
    assert.equal(econAfterHeavyShot.dashStatus.enabled, false);
    assert.equal(econAfterHeavyShot.chargeStatus.enabled, false);
    assert.equal(econAfterHeavyShot.retreatStatus.enabled, false);
    assert.equal(
      buildUnitSpatialOverlaySpec(
        store.getState(),
        v1_0Ruleset,
        heavyYeomanId,
        store.getForcedMoveConfig()
      )?.activeDragAllowance?.maxMoveInches,
      0
    );
    store.endUnitActivation();

    // Direction B: Moving (or even failing a Dash attempt!) first locks HEAVY Shoot action in BOTH economy & combat extractor!
    const heavyYeoman2Id = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      factionId: antiochFid,
      code: "H2",
      x: 14,
      y: 10,
      equipmentIds: ["eq_heavyshotgun"],
    });
    store.startUnitActivation({
      unitId: heavyYeoman2Id,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.commitActivatedUnitMove({
      unitId: heavyYeoman2Id,
      x: 14,
      y: 12,
      z: 0,
      spentInches: 2,
      mode: "move",
    });
    assert.equal(
      extractUnitCombatActions(store.getState(), v1_0Ruleset, heavyYeoman2Id).find(
        (a) => a.actionMode === "shoot" && a.sourceId === "eq_heavyshotgun"
      )?.enabled,
      false
    );
    store.endUnitActivation();

    // 2) Non-ASSAULT PISTOL (`eq_pistol`):
    //    - Firing via `Shoot ACTION` locks `Charge` and `Fight`.
    //    - Firing inside `Fight` at <= 1" uses Ranged Characteristic (+2D vs +0D Melee) WITHOUT `Shooting into Melee` and ignores `FEAR`!
    const gunslingerId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sniperpriest", // Ranged +2 DICE, Melee -1 DICE!
      factionId: antiochFid,
      code: "SP",
      x: 20,
      y: 10,
      equipmentIds: ["eq_pistol"],
    });
    store.startUnitActivation({
      unitId: gunslingerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const pistolRangedShoot = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      gunslingerId
    ).find((a) => a.actionMode === "shoot" && a.sourceId === "eq_pistol")!;
    assert.equal(pistolRangedShoot.parsed.hasAssault, false);

    const pShot = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: gunslingerId,
      action: pistolRangedShoot,
      targetUnitId: targetId,
      manualActionDice: [2, 2, 1, 1],
    });
    store.commitCombatSubAttack({
      attackerId: gunslingerId,
      actionMode: "shoot",
      weaponSlotKey: pistolRangedShoot.slotKey,
      isHeavyWeapon: false,
      isAssaultWeapon: pistolRangedShoot.parsed.hasAssault,
      unitDeltas: pShot.unitDeltas,
      combatLogEntry: pShot.combatLogEntry,
      rollLogEntries: pShot.rollLogEntries,
    });
    const econAfterPistolShoot = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      gunslingerId
    )!;
    assert.equal(econAfterPistolShoot.chargeStatus.enabled, false);
    assert.equal(econAfterPistolShoot.fightStatus.enabled, false);
    store.endUnitActivation();

    // Now test PISTOL inside `Fight` at <= 1" against a FEAR enemy engaged with a friendly ally!
    const gunslinger2Id = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sniperpriest", // Ranged +2 DICE, Melee -1 DICE
      factionId: antiochFid,
      code: "S2",
      x: 26.0,
      y: 10.0,
      equipmentIds: ["eq_pistol"],
    });
    const allyInMeleeId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      factionId: antiochFid,
      code: "AL",
      x: 27.6,
      y: 10.7,
    });
    void allyInMeleeId;
    const fearEnemyInMeleeId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_hellknight", // Has FEAR!
      code: "FE",
      x: 27.4,
      y: 10.0, // <= 1" of both gunslinger2Id and allyInMeleeId!
    });

    store.startUnitActivation({
      unitId: gunslinger2Id,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const pistolInFight = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      gunslinger2Id
    ).find((a) => a.actionMode === "fight" && a.isPistolInMelee)!;
    assert.ok(pistolInFight);
    assert.equal(pistolInFight.enabled, true);

    const fightPistolPreview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: gunslinger2Id,
      action: pistolInFight,
      targetUnitId: fearEnemyInMeleeId,
    });
    assert.equal(fightPistolPreview.legality.legal, true);
    assert.equal(
      fightPistolPreview.legality.shootingIntoMelee.applies,
      false,
      "PISTOL fired inside Fight at <= 1\" must NOT trigger Shooting into Melee"
    );
    assert.equal(
      fightPistolPreview.totalActionDiceMod,
      2,
      "PISTOL fired inside Fight must use Ranged Characteristic (+2D Sniper Priest) and ignore Melee FEAR (-1D)"
    );
  });

  it("Audit 5: enforces BLAST X\" 3D center-to-edge radius & blast-center LoS, friendly <=1\" melee chain-splash, primary/scatter-base-only Crit/3-Sin Burning Inferno, and Grenade enemy-only targeting", () => {
    const store = new EngineStore(v1_0Ruleset);

    // 1) BLAST Grenade (`eq_grenades` — BLAST 2") forbids ground-point targeting; non-grenade `Burning Inferno` allows it!
    const grenadierId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "GR",
      x: 20,
      y: 10,
      equipmentIds: ["eq_grenades"],
    });
    const fragAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      grenadierId,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_grenades")!;
    assert.equal(fragAct.isGrenade, true);
    assert.equal(fragAct.allowGroundPointTarget, false);

    const groundTargetPreview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: grenadierId,
      action: fragAct,
      targetPoint: { x: 20, y: 15, z: 0 },
    });
    assert.equal(groundTargetPreview.legality.legal, false);

    // 2) 3-Sin `Burning Inferno` (`BLAST 3"`, `ARMOUR PIERCING`, `FIRE`, `SCATTER`):
    //    - Primary enemy target at (20, 20, z=0) wearing -2 Armour
    //    - Secondary enemy within <=3" 3D at (22.2, 20, z=0) wearing -2 Armour
    //    - Elevated enemy at (20, 22.0, z=3.5) -> 2D center-to-edge ~ 1.37" <= 3.0", BUT 3D center-to-edge = hypot(1.37, 3.5) = 3.76" > 3.0" -> NOT HIT!
    //    - Wall-shielded enemy at (17.8, 20, z=0) behind a solid 6" wall -> within 2.2", BUT NO LoS to blast center -> NOT HIT!
    //    - Friendly trooper at (23.6, 20, z=0) -> center-to-edge from (20, 20) = 3.6 - 0.63 = 2.97"? Let's put friendly at x = 23.9 (`3.9 - 0.63 = 3.27" > 3.0"` outside blast!),
    //      while <= 1.0" (3D) from the secondary enemy at x = 22.2 (`3.9 - 2.2 - 1.26 = 0.44" <= 1.0"`) -> SPLASH HIT via friendly 1" chain!
    store.clearTable();
    const casterId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sorcerer",
      code: "CS",
      x: 20,
      y: 10,
      z: 0,
    });
    store.adjustUnitMarker(casterId, "sin", 4);

    // Solid 6" wall between x=18.7..19.1, y=18.5..21.5 blocking blast center (20, 20) -> (17.8, 20)
    store.spawnTerrain("landmark", {
      center: { x: 18.9, y: 20 },
      floorZ: 6,
      blockingZ: 6,
      tags: ["impassable", "blocking", "wall"],
      points: [
        { x: 18.7, y: 18.5 },
        { x: 19.1, y: 18.5 },
        { x: 19.1, y: 21.5 },
        { x: 18.7, y: 21.5 },
      ],
    });

    const primaryEnemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "E1",
      x: 20.0,
      y: 20.0,
      z: 0,
      equipmentIds: ["eq_reinforcedarmour"], // -2 Armour!
    });
    const secondaryEnemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "E2",
      x: 22.2,
      y: 20.0,
      z: 0,
      equipmentIds: ["eq_reinforcedarmour"], // -2 Armour!
    });
    const highOut3DEnemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "EH",
      x: 20.0,
      y: 22.0,
      z: 3.5, // 3D center-to-edge > 3.0"!
    });
    const wallHiddenEnemyId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_heretictrooper",
      code: "EW",
      x: 17.8,
      y: 20.0,
      z: 0, // Blocked from blast center by solid wall!
    });
    const friendlyChainSplashId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "FR",
      x: 23.9, // 3.9 - 0.63 = 3.27" > 3.0" from primary center, AND 0.44" <= 1.0" from secondaryEnemyId!
      y: 20.0,
      z: 0,
    });

    const inferno3 = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      casterId,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionKey === "spell:up_goetic_burninginferno:3")!;

    const blastCritPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: casterId,
      action: inferno3,
      targetUnitId: primaryEnemyId,
      manualActionDice: [6, 6, 6], // CRITICAL!
      perTargetDecisions: {
        [primaryEnemyId]: { manualInjuryDice: [4, 4, 1] }, // +1 Crit InjD (3d6 keep 2) AND IGNORE ARMOUR (netFlatMod = 0)!
        [secondaryEnemyId]: { manualInjuryDice: [4, 4] }, // 0 Crit InjD (2d6) AND keeps -1 Armour (-2 + 1 AP = -1)!
        [friendlyChainSplashId]: { manualInjuryDice: [2, 2] },
      },
    });

    const hitIds = blastCritPlan.targetInjuries.map((t) => t.targetProfile.id);
    assert.deepEqual(
      new Set(hitIds),
      new Set([primaryEnemyId, secondaryEnemyId, friendlyChainSplashId]),
      "BLAST 3\" hits primary + in-3D-radius LoS enemy + friendly within <=1\" of hit enemy, while excluding >3\" 3D elevated & LoS-blocked models"
    );
    assert.equal(hitIds.includes(highOut3DEnemyId), false);
    assert.equal(hitIds.includes(wallHiddenEnemyId), false);

    const primInj = blastCritPlan.targetInjuries.find(
      (t) => t.targetProfile.id === primaryEnemyId
    )!.injury;
    const secInj = blastCritPlan.targetInjuries.find(
      (t) => t.targetProfile.id === secondaryEnemyId
    )!.injury;
    assert.equal(
      primInj.totalInjuryDiceMod,
      1,
      "Only primary target gets +1 INJURY DICE on BLAST Critical"
    );
    assert.equal(
      primInj.netFlatMod,
      0,
      "Only primary target (or scattered-onto base) suffers 3-Sin Burning Inferno IGNORE ARMOUR"
    );
    assert.equal(secInj.totalInjuryDiceMod, 0);
    assert.equal(
      secInj.netFlatMod,
      -1,
      "Secondary BLAST splash victim retains -2 Reinforced Armour + 1 ARMOUR PIERCING = -1"
    );
  });

  it("Audit 6: disables Taedium Operandi on already-Risky / Shaken / Charm / roll-less actions, and supports all partial Perversion Sin-vs-Blood splits (0 <= k <= min(N, S))", () => {
    const store = new EngineStore(v1_0Ruleset);
    const slothFid = COURT_SIN_FACTION_IDS.sloth;

    const slothCasterId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_sorcerer",
      factionId: slothFid,
      code: "SL",
      x: 10,
      y: 10,
      equipmentIds: ["eq_pistol"],
      upgradeIds: [
        "up_dispassionategaze",
        "up_goetic_sloth_charmofacedia",
      ],
    });
    const enemyDemonicId = spawnCatalogUnit(store, {
      side: "north",
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      code: "WR",
      x: 10,
      y: 16,
    });
    store.adjustUnitMarker(slothCasterId, "sin", 2);
    store.adjustUnitMarker(enemyDemonicId, "sin", 2); // S = 2 Sin on DEMONIC target
    // Mark enemy as already Activated so Dispassionate Gaze deals 2 Blood, and also test 3-Blood already-Down + FIRE injury!
    store.toggleUnitFlag(enemyDemonicId, "activated");

    store.startUnitActivation({
      unitId: slothCasterId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });

    const actions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      slothCasterId
    );
    const normalPistol = actions.find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_pistol"
    )!;
    const rollLessGaze = actions.find((a) => a.isDispassionateGaze)!;
    const alreadyRiskyWeapon = {
      ...normalPistol,
      keywords: [...normalPistol.keywords, "RISKY"],
      parsed: { ...normalPistol.parsed, hasRisky: true },
    };

    // Normal 2d6 attack -> Taedium IS eligible
    assert.equal(
      buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: slothCasterId,
        action: normalPistol,
        targetUnitId: enemyDemonicId,
      }).taediumEligible,
      true
    );

    // Already-Risky attack -> Taedium DISABLED in both CombatPreview AND ActivationEconomy!
    assert.equal(
      buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: slothCasterId,
        action: alreadyRiskyWeapon,
        targetUnitId: enemyDemonicId,
      }).taediumEligible,
      false
    );
    assert.equal(
      evaluateActivationEconomy(store.getState(), v1_0Ruleset, slothCasterId, {
        isAlreadyRiskyAction: true,
      })!.taediumStatus.enabled,
      false
    );

    // Roll-less Dispassionate Gaze -> Taedium DISABLED
    assert.equal(
      buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: slothCasterId,
        action: rollLessGaze,
        targetUnitId: enemyDemonicId,
      }).taediumEligible,
      false
    );

    // Charm of Acedia pending (auto-success without rolling) -> Taedium DISABLED
    store.updateActiveActivation({ charmOfAcediaPending: true });
    assert.equal(
      buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: slothCasterId,
        action: normalPistol,
        targetUnitId: enemyDemonicId,
      }).taediumEligible,
      false
    );
    assert.equal(
      evaluateActivationEconomy(store.getState(), v1_0Ruleset, slothCasterId)!
        .taediumStatus.enabled,
      false
    );
    store.updateActiveActivation({ charmOfAcediaPending: false });

    // Warband SHAKEN (all rolls already Risky) -> Taedium DISABLED in both CombatPreview & ActivationEconomy!
    store.setSideWarbandState("south", { shaken: true });
    assert.equal(
      buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: slothCasterId,
        action: normalPistol,
        targetUnitId: enemyDemonicId,
      }).taediumEligible,
      false
    );
    assert.equal(
      evaluateActivationEconomy(store.getState(), v1_0Ruleset, slothCasterId)!
        .taediumStatus.enabled,
      false
    );
    store.setSideWarbandState("south", { shaken: false });

    // Perversion of God's Laws partial integer splits `0 <= k <= min(N, S)`:
    // 1) Roll-less `Dispassionate Gaze` against already-Activated DEMONIC target (`N = 2` Blood, `S = 2` Sin) -> partial split `k = 1` -> 1 Blood placed + 1 Sin stripped!
    const gazePartial1 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: slothCasterId,
      action: rollLessGaze,
      targetUnitId: enemyDemonicId,
      perTargetDecisions: {
        [enemyDemonicId]: { perversionSinStripped: 1 },
      },
    });
    assert.equal(
      gazePartial1.targetInjuries[0].injury.totalBloodBeforeConversions,
      2
    );
    assert.equal(gazePartial1.targetInjuries[0].injury.perversionSinStripped, 1);
    assert.equal(
      gazePartial1.targetInjuries[0].injury.finalBloodPlacedOnTarget,
      1
    );

    // 2) Standard attack dealing `N = 3` Blood at once (already-Down target suffers 7-8 Down = 2 Blood + SHRAPNEL rider = 3 Blood) against `S = 2` Sin:
    //    Verify all legal partial splits k in {0, 1, 2} (and verify k = 5 clamps to min(3, 2) = 2)!
    store.toggleUnitFlag(enemyDemonicId, "down");
    const shrapnelShooterId = spawnCatalogUnit(store, {
      side: "south",
      modelId: "md_yeoman",
      code: "SH",
      x: 12,
      y: 10,
      equipmentIds: ["eq_grenades"], // SHRAPNEL (+1 Blood on non-immune; DEMONIC only negates FIRE, NOT SHRAPNEL!)
    });
    const fragShoot = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      shrapnelShooterId,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_grenades")!;

    for (const [reqK, expSinStripped, expBloodPlaced] of [
      [0, 0, 3],
      [1, 1, 2],
      [2, 2, 1],
      [5, 2, 1],
    ] as const) {
      const plan = executeCombatSubAttack({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: shrapnelShooterId,
        action: fragShoot,
        targetUnitId: enemyDemonicId,
        manualActionDice: [6, 5], // Hit
        perTargetDecisions: {
          [enemyDemonicId]: {
            manualInjuryDice: [5, 5], // 10 - 2 (Infernal Iron Armour) = 8 -> DOWN on already-Down (2 Blood) + SHRAPNEL (1 Blood) = 3 Blood!
            perversionSinStripped: reqK,
          },
        },
      });
      const inj = plan.targetInjuries[0].injury;
      assert.equal(inj.totalBloodBeforeConversions, 3);
      assert.equal(inj.perversionSinStripped, expSinStripped);
      assert.equal(inj.finalBloodPlacedOnTarget, expBloodPlaced);
    }
  });

  it("Final Visual & Multi-Floor Readability Polish: symmetric light DoF blur, outer-margin standalone nameplates, wall-filtered/+6\"-prioritized X-Ray climb pills, un-jammed North apertures & shared Z+3\" inward nudge", () => {
    // 1) Symmetric light depth-of-field blur:
    //    Normal view under-deck -> blur(0.85px) + 0.78 alpha; snaps to 0px / 1.0 when X-Ray ON, dragged, or hovered/targeted
    assert.deepEqual(
      computeUnderDeckUnitVisualStyle({
        xrayActive: false,
        isUnderOverhangingDeck: true,
        isActivelyDragged: false,
      }),
      {
        isUnderDeckShaded: true,
        blurred: true,
        filter: "blur(0.85px)",
        alphaMultiplier: 0.78,
        discAlphaMultiplier: 1,
        coolShadowOverlayAlpha: 0.14,
      }
    );
    assert.deepEqual(
      computeUnderDeckUnitVisualStyle({
        xrayActive: false,
        isUnderOverhangingDeck: true,
        isActivelyDragged: true,
      }),
      {
        isUnderDeckShaded: false,
        blurred: false,
        filter: "none",
        alphaMultiplier: 1,
        discAlphaMultiplier: 1,
        coolShadowOverlayAlpha: 0,
      }
    );
    assert.deepEqual(
      computeUnderDeckUnitVisualStyle({
        xrayActive: false,
        isUnderOverhangingDeck: true,
        isActivelyDragged: false,
        isHoveredOrTargeted: true,
      }),
      {
        isUnderDeckShaded: false,
        blurred: false,
        filter: "none",
        alphaMultiplier: 1,
        discAlphaMultiplier: 1,
        coolShadowOverlayAlpha: 0,
      }
    );
    assert.deepEqual(
      computeUnderDeckUnitVisualStyle({
        xrayActive: true,
        isUnderOverhangingDeck: true,
        isActivelyDragged: false,
      }),
      {
        isUnderDeckShaded: false,
        blurred: false,
        filter: "none",
        alphaMultiplier: 1,
        discAlphaMultiplier: 1,
        coolShadowOverlayAlpha: 0,
      }
    );

    // 2) Outer-margin nameplate eligibility & South/North flip for single-part walkable decks & area terrain
    const store = new EngineStore(v1_0Ruleset);
    const bridgeIds = store.spawnTerrainPrefab("ramshackle_bridge", {
      center: { x: 24, y: 24 },
    });
    const trenchBlockIds = store.spawnTerrainPrefab("trench_revetment_block", {
      center: { x: 10, y: 24 },
    });
    const plateauIds = store.spawnTerrainPrefab("rocky_plateau", {
      center: { x: 38, y: 24 },
    });
    const rubbleIds = store.spawnTerrainPrefab("rubble_field", {
      center: { x: 38, y: 38 },
    });
    const craterIds = store.spawnTerrainPrefab("shell_crater", {
      center: { x: 10, y: 10 },
    });
    const bogIds = store.spawnTerrainPrefab("mustard_gas_bog", {
      center: { x: 38, y: 10 },
    });
    const wallIds = store.spawnTerrainPrefab("high_curtain_wall", {
      center: { x: 24, y: 10 },
    });
    const shrineIds = store.spawnTerrainPrefab("desecrated_shrine", {
      center: { x: 24, y: 38 },
    });
    const compoundIds = store.spawnTerrainPrefab("ruin_sniper_tower", {
      center: { x: 10, y: 38 },
    });

    const byId = new Map(store.getState().terrain.map((t) => [t.id, t]));
    for (const id of [
      bridgeIds[0],
      trenchBlockIds[0],
      rubbleIds[0],
      craterIds[0],
      bogIds[0],
    ]) {
      assert.equal(
        shouldUseOuterMarginNameplate(byId.get(id)!),
        true,
        `Expected outer-margin nameplate on standalone walkable/area piece ${byId.get(id)!.presetId}`
      );
    }
    assert.equal(shouldUseOuterMarginNameplate(byId.get(wallIds[0])!), false);
    assert.equal(shouldUseOuterMarginNameplate(byId.get(shrineIds[0])!), false);
    assert.equal(
      shouldUseOuterMarginNameplate(byId.get(plateauIds[0])!),
      false,
      "Multi-part rocky_plateau uses unified compound outer-margin nameplate"
    );
    assert.equal(
      shouldUseOuterMarginNameplate(byId.get(compoundIds[0])!),
      false,
      "Compound sub-parts use their unified compound outer-margin nameplate"
    );

    const southAnchor = computeOuterMarginNameplateBox({
      anchorScreenX: 400,
      southScreenY: 320,
      northScreenY: 240,
      minWorldY: 18,
      boxHeightPx: 28,
      viewportHeightPx: 720,
    });
    assert.equal(southAnchor.side, "south");
    assert.ok(southAnchor.cy > 320);

    const northFlipAnchor = computeOuterMarginNameplateBox({
      anchorScreenX: 400,
      southScreenY: 705,
      northScreenY: 625,
      minWorldY: 1.5,
      boxHeightPx: 28,
      viewportHeightPx: 720,
    });
    assert.equal(northFlipAnchor.side, "north");
    assert.ok(northFlipAnchor.cy < 625);

    // 3) Screen-space X-Ray badge deduplication & collision nudging (`🧗 +6.0"` vs `🧗 +3.0"`)
    const placedBoxes: ScreenBadgeBox[] = [];
    const first6 = placeNonOverlappingXRayBadge({
      cx: 200,
      cy: 150,
      width: 52,
      height: 15,
      text: '🧗 +6.0"',
      placedBoxes,
      tangentDir: { x: 1, y: 0 },
      normalDir: { x: 0, y: 1 },
      edgeLenPx: 95,
    });
    assert.deepEqual(first6, { x: 200, y: 150 });

    // Identical seam badge within 18px is deduplicated (`null`)
    const duplicateSeam = placeNonOverlappingXRayBadge({
      cx: 206,
      cy: 152,
      width: 52,
      height: 15,
      text: '🧗 +6.0"',
      placedBoxes,
      tangentDir: { x: 1, y: 0 },
      normalDir: { x: 0, y: 1 },
      edgeLenPx: 95,
    });
    assert.equal(duplicateSeam, null);

    // Different-tier badge (`🧗 +3.0"`) at the exact same `(200, 150)` is nudged cleanly with zero AABB overlap!
    const nudged3 = placeNonOverlappingXRayBadge({
      cx: 200,
      cy: 150,
      width: 52,
      height: 15,
      text: '🧗 +3.0"',
      placedBoxes,
      tangentDir: { x: 1, y: 0 },
      normalDir: { x: 0, y: 1 },
      edgeLenPx: 95,
    });
    assert.ok(nudged3 !== null, "Expected colliding 🧗 +3.0\" pill to nudge cleanly");
    assert.equal(placedBoxes.length, 2);
    const [b0, b1] = placedBoxes;
    const overlaps =
      b0.maxX >= b1.minX &&
      b0.minX <= b1.maxX &&
      b0.maxY >= b1.minY &&
      b0.minY <= b1.maxY;
    assert.equal(overlaps, false, "Placed X-Ray badge boxes must not overlap");

    // 4) Explicit symmetric apertures on `ruin_u_breached` & `ruin_l_corner` + `.tc-match.json` round-trip
    store.clearTable();
    const uIds = store.spawnTerrainPrefab("ruin_u_breached", {
      center: { x: 24, y: 24 },
    });
    const lIds = store.spawnTerrainPrefab("ruin_l_corner", {
      center: { x: 10, y: 10 },
    });
    const allParts = store.getState().terrain;
    const uParts = allParts.filter((t) => uIds.includes(t.id));
    const lParts = allParts.filter((t) => lIds.includes(t.id));

    // Verify symmetric aperture count & roles on `ruin_u_breached`:
    // - 2 full-height breaches (`west_breach_both`, `south_courtyard_breach`) -> `BREACH 0"&+3"`
    // - 2 lintelled doorways (`east_door_lintel`, `north_center_door`) -> `DOOR @0"`
    // - 2 North ground windows -> `WIN @0"`
    // - 1 SW upper window (`WIN @+3"`) + 1 SE stacked window (`WIN 0"&+3"`)
    const uPrimaryLabels = uParts
      .map((p) => classifyMultiFloorAperturePiece(p, allParts))
      .filter((c) => c !== null && !c.isSecondaryHiddenPart)
      .map((c) => c!.pillText)
      .sort();
    assert.deepEqual(uPrimaryLabels, [
      'BREACH 0"&+3"',
      'BREACH 0"&+3"',
      'DOOR @0"',
      'DOOR @0"',
      'WIN 0"&+3"',
      'WIN @+3"',
      'WIN @0"',
      'WIN @0"',
    ]);

    // Verify `ruin_l_corner` has all 4 explicit perimeter aperture labels (zero mystery gaps):
    const lPrimaryLabels = lParts
      .map((p) => classifyMultiFloorAperturePiece(p, allParts))
      .filter((c) => c !== null && !c.isSecondaryHiddenPart)
      .map((c) => c!.pillText)
      .sort();
    assert.deepEqual(lPrimaryLabels, [
      'BREACH 0"&+3"',
      'DOOR @0"',
      'WIN 0"&+3"',
      'WIN @+3"',
    ]);

    // Verify `schemaVersion: 1` `.tc-match.json` export/import round-trips `"doorway"` and `"breach"` partRoles intact
    const exportedJson = store.serializePrettyMatchJson();
    const freshStore = new EngineStore(v1_0Ruleset);
    const importRes = freshStore.importMatchStateJson(exportedJson);
    assert.equal(importRes.ok, true);
    const importedRoles = new Set(
      freshStore
        .getState()
        .terrain.map((t) => t.partRole)
        .filter(Boolean)
    );
    assert.equal(importedRoles.has("doorway"), true);
    assert.equal(importedRoles.has("breach"), true);
    assert.equal(importedRoles.has("window"), true);

    // 5) Wall-filtered X-Ray climb pills on `ruin_l_corner` + `+6.0"` outer-edge priority on `ruin_sniper_tower`
    // A) `ruin_l_corner` centered at (10, 10):
    //    - Solid West wall (`x ~ 6.7`) & NW wall corner have ZERO red ledge rims and ZERO `🧗` climb pills!
    //    - Only the two open interior L-courtyard ledges emit `🧗 +3.0"` (at most 1 per open ledge direction).
    const lXRay = computeOpenXRayLedgeSegments(lParts);
    assert.equal(
      lXRay.rimSegments.some((s) => s.outNormal.x < -0.5),
      false,
      "Wall-backed West/NW perimeter of L-Corner Ruin must have 0 red ledge drop-off rims"
    );
    assert.equal(
      lXRay.climbPillSegments.some((s) => s.outNormal.x < -0.5),
      false,
      "Wall-backed West/NW perimeter of L-Corner Ruin must have 0 bogus 🧗 climb pills"
    );
    assert.equal(
      lXRay.climbPillSegments.length,
      2,
      "L-Corner Ruin emits exactly 1 climb pill on each of its 2 open interior courtyard ledge directions"
    );

    // B) `ruin_sniper_tower` centered at (24, 24):
    //    - Along the West outer edge (`outNormal.x < -0.8`), `+6.0"` Crow's Nest sits over the narrow `0.20"` `+3.0"` lip:
    //      must compute `dropDelta = 6.0` (`🧗 +6.0"`) and emit ONLY 1 West-facing climb pill (`+6.0"` beating `+3.0"`)!
    store.clearTable();
    const towerOnlyIds = store.spawnTerrainPrefab("ruin_sniper_tower", {
      center: { x: 24, y: 24 },
    });
    const towerParts = store
      .getState()
      .terrain.filter((t) => towerOnlyIds.includes(t.id));
    const towerXRay = computeOpenXRayLedgeSegments(towerParts);
    const westOuterClimbPills = towerXRay.climbPillSegments.filter(
      (s) => s.outNormal.x < -0.8
    );
    assert.equal(
      westOuterClimbPills.length,
      1,
      "Max 1 climb pill along continuous West outer ledge of 2-Story Sniper Tower"
    );
    assert.equal(westOuterClimbPills[0].dropDelta, 6.0);
    assert.equal(westOuterClimbPills[0].badgeText, '🧗 +6.0"');

    // Unit-overlap skip: if an active unit token blocks all candidate slots on the ledge, `placeNonOverlappingXRayBadge` skips the `🧗` pill
    const blockedByUnit = placeNonOverlappingXRayBadge({
      cx: 300,
      cy: 300,
      width: 48,
      height: 13,
      text: '🧗 +3.0"',
      placedBoxes: [],
      edgeLenPx: 24,
      isValidCandidate: () => false,
    });
    assert.equal(blockedByUnit, null);

    // 6) Un-jammed North wall openings (`>= 3.0"` center spacing) & shared `BREACH 0"&+3"` + `Z +3"` inward nudge on `ruin_u_breached`
    const northDoor = uParts.find(
      (p) =>
        p.partRole === "doorway" && polygonCentroid(p.points).y > 26.0
    )!;
    const northWindows = uParts.filter(
      (p) =>
        p.partRole === "window" && polygonCentroid(p.points).y > 26.0
    );
    assert.equal(northWindows.length, 2);
    const doorC = polygonCentroid(northDoor.points);
    for (const nw of northWindows) {
      const winC = polygonCentroid(nw.points);
      assert.ok(
        Math.abs(winC.x - doorC.x) >= 3.0,
        `Expected >= 3.0" spacing between North DOOR @0" and WIN @0", got ${Math.abs(
          winC.x - doorC.x
        ).toFixed(2)}"`
      );
    }

    // Shared screen-space collision pass at zoomed-out 18 px/in: `Z +3"` on `west_walkway` nudges inward away from `BREACH 0"&+3"` while staying inside `west_walkway`!
    const pxPerIn = 18;
    const toSc = (wx: number, wy: number) => ({
      x: 60 + wx * pxPerIn,
      y: 60 + (48 - wy) * pxPerIn,
    });
    const toWorld = (sx: number, sy: number) => ({
      x: (sx - 60) / pxPerIn,
      y: 48 - (sy - 60) / pxPerIn,
    });
    const westBreach = uParts.find(
      (p) => p.partRole === "breach" && polygonCentroid(p.points).x < 21.0
    )!;
    const westWalkway = uParts.find(
      (p) => p.partRole === "floor" && polygonCentroid(p.points).x < 23.0
    )!;
    const sharedBoxes: ScreenBadgeBox[] = [];
    const breachSc = toSc(
      polygonCentroid(westBreach.points).x,
      polygonCentroid(westBreach.points).y
    );
    const placedBreach = placeNonOverlappingXRayBadge({
      cx: breachSc.x,
      cy: breachSc.y,
      width: 74,
      height: 13,
      text: 'BREACH 0"&+3"',
      placedBoxes: sharedBoxes,
    });
    assert.ok(placedBreach !== null);

    const floorSc = toSc(
      polygonCentroid(westWalkway.points).x,
      polygonCentroid(westWalkway.points).y
    );
    const placedFloorZ = placeNonOverlappingXRayBadge({
      cx: floorSc.x,
      cy: floorSc.y,
      width: 38,
      height: 14,
      text: 'Z +3"',
      placedBoxes: sharedBoxes,
      normalDir: { x: 1, y: 0 }, // inward East away from West breach
      tangentDir: { x: 0, y: 1 }, // along West walkway
      inwardStepsPx: [8, 15, 22, 30],
      isValidCandidate: (cand) =>
        pointInPolygon(toWorld(cand.x, cand.y), westWalkway.points),
    });
    assert.ok(
      placedFloorZ !== null,
      'Expected Z +3" floor pill to nudge cleanly inside west_walkway away from BREACH 0"&+3"'
    );
    assert.equal(
      pointInPolygon(toWorld(placedFloorZ!.x, placedFloorZ!.y), westWalkway.points),
      true
    );
    const [bb, zb] = sharedBoxes;
    const touches =
      bb.maxX >= zb.minX &&
      bb.minX <= zb.maxX &&
      bb.maxY >= zb.minY &&
      bb.minY <= zb.maxY;
    assert.equal(
      touches,
      false,
      'Z +3" and BREACH 0"&+3" screen boxes must not touch or overlap'
    );
  });
});
