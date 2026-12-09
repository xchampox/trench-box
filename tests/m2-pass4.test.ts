import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTerrainFootprint,
  evaluateMovePath3D,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../src/engine/geometry";
import {
  EngineStore,
  parseAndValidateMatchStateJson,
} from "../src/engine/state";
import type { TerrainPiece } from "../src/engine/types";
import {
  buildUnitSpatialOverlaySpec,
  canCastDistinctSpell,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeDashRollModifiers,
  computeStandardMoveAllowance,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  evaluateEndOfActivationSearingFlames,
  evaluateSideMoraleStatus,
  evaluateStartOfActivationHooks,
  getEligibleSinBatteries,
  resolveUnitChargeBonusSpec,
  unitIgnoresDifficultTerrain,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

function makeTerrain(
  id: string,
  presetId: string,
  floorZ: number,
  tags: string[],
  center = { x: 20, y: 20 }
): TerrainPiece {
  return {
    id,
    label: id,
    presetId,
    floorZ,
    blockingZ: floorZ,
    tags,
    locked: false,
    points: buildTerrainFootprint("box_6x6", center), // [17..23] x [17..23]
  };
}

describe("Milestone 2 Pass 4 — LoS Pin, Turn Economy, Activation Rules & Morale", () => {
  it("1. enforces Down Stand-Up halving across Move, Retreat, Dash, Charge (+D6/+D3/+0 HEAVY), and Charge of Hatred flat 12\" -> 6\"", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Standard 6" Infantry
    const stdId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 10,
      y: 10,
    });
    const stdProfile = store.findUnitProfile(stdId)!;

    assert.equal(computeStandardMoveAllowance(stdProfile, false), 6);
    assert.equal(computeStandardMoveAllowance(stdProfile, true), 3);
    assert.equal(computeDashMoveAllowance(stdProfile, v1_0Ruleset, false), 6);
    assert.equal(computeDashMoveAllowance(stdProfile, v1_0Ruleset, true), 3);

    // Charge (6" + D6=4 -> 10" normal; 5.0" when stood up from Down)
    assert.equal(
      computeChargeMoveAllowance(stdProfile, v1_0Ruleset, false, 4),
      10
    );
    assert.equal(
      computeChargeMoveAllowance(stdProfile, v1_0Ruleset, true, 4),
      5
    );
    // Charge capped at 12" (8" + D6=6 -> 12" normal; 6.0" when stood up)
    const fastId = store.spawnUnit({
      side: "south",
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.75,
      move: 8,
      x: 14,
      y: 10,
    });
    const fastProfile = store.findUnitProfile(fastId)!;
    assert.equal(
      computeChargeMoveAllowance(fastProfile, v1_0Ruleset, false, 6),
      12
    );
    assert.equal(
      computeChargeMoveAllowance(fastProfile, v1_0Ruleset, true, 6),
      6
    );

    // Charge of Hatred: flat 12" normal -> 6.0" when stood up from Down
    const hatredId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 3.55,
      move: 6,
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_chargeofhatred", name: "Charge of Hatred" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 18,
      y: 36,
    });
    const hatredProfile = store.findUnitProfile(hatredId)!;
    assert.equal(
      resolveUnitChargeBonusSpec(hatredProfile, v1_0Ruleset.catalog, v1_0Ruleset)
        .kind,
      "flat_max"
    );
    assert.equal(
      computeChargeMoveAllowance(hatredProfile, v1_0Ruleset, false, null),
      12
    );
    assert.equal(
      computeChargeMoveAllowance(hatredProfile, v1_0Ruleset, true, null),
      6
    );

    // Non-STRONG carrying HEAVY battlekit -> +0" Charge Bonus (baseMove 6" only; 3.0" when stood up)
    const heavyCarrierId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      loadout: {
        equipment: [{ id: "eq_greathammer", name: "Great Hammer/Maul" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 20,
      y: 10,
    });
    const heavyProfile = store.findUnitProfile(heavyCarrierId)!;
    assert.equal(
      resolveUnitChargeBonusSpec(heavyProfile, v1_0Ruleset.catalog, v1_0Ruleset)
        .kind,
      "heavy_zero"
    );
    assert.equal(
      computeChargeMoveAllowance(heavyProfile, v1_0Ruleset, false, 6),
      6
    );
    assert.equal(
      computeChargeMoveAllowance(heavyProfile, v1_0Ruleset, true, 6),
      3
    );

    // Machine Armour & Tank Palanquin -> +D3" Charge Bonus (1..3")
    const mhiId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      move: 6,
      keywords: ["STRONG"],
      loadout: {
        equipment: [
          { id: "eq_machinearmour", name: "Machine Armour" },
          { id: "eq_heavyshotgun", name: "Heavy Shotgun" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_strong", name: "STRONG" }],
      },
      x: 24,
      y: 10,
    });
    const mhiProfile = store.findUnitProfile(mhiId)!;
    assert.equal(
      resolveUnitChargeBonusSpec(mhiProfile, v1_0Ruleset.catalog, v1_0Ruleset)
        .kind,
      "d3"
    );
    assert.equal(
      computeChargeMoveAllowance(mhiProfile, v1_0Ruleset, false, 3),
      9
    );
    assert.equal(
      computeChargeMoveAllowance(mhiProfile, v1_0Ruleset, true, 3),
      4.5
    );

    const palanquinId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.5,
      move: 6,
      loadout: {
        equipment: [{ id: "eq_tankpalanquin", name: "Tank Palanquin" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 28,
      y: 36,
    });
    const palanquinProfile = store.findUnitProfile(palanquinId)!;
    assert.equal(
      resolveUnitChargeBonusSpec(
        palanquinProfile,
        v1_0Ruleset.catalog,
        v1_0Ruleset
      ).kind,
      "d3"
    );

    // Store integration: starting Down -> Stand Up (1/2 Move) vs Free Stand Up vs Stay Down
    store.toggleUnitFlag(stdId, "down");
    store.startUnitActivation({
      unitId: stdId,
      moveAllowanceInches: 0,
      dashAllowanceInches: 0,
      isStartingDown: true,
    });
    assert.equal(store.getState().activeActivation?.downDecision, "pending");
    assert.equal(store.getState().activeActivation?.moveAllowanceInches, 0);

    store.resolveActivationDownStand("stood_half", {
      moveAllowanceInches: computeStandardMoveAllowance(stdProfile, true),
      dashAllowanceInches: computeDashMoveAllowance(
        stdProfile,
        v1_0Ruleset,
        true
      ),
    });
    assert.equal(store.getState().units[stdId].flags.includes("down"), false);
    assert.equal(store.getState().activeActivation?.stoodUpFromDown, true);
    assert.equal(store.getState().activeActivation?.moveAllowanceInches, 3);
    assert.equal(store.getState().activeActivation?.dashAllowanceInches, 3);
  });

  it("2. enforces SLOW 3.0\" base Dash allowance (and 1.5\" when stood up from Down)", () => {
    const store = new EngineStore(v1_0Ruleset);
    const slowId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.15,
      move: 6,
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_slow", name: "Slow" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 12,
      y: 12,
    });
    const slowProfile = store.findUnitProfile(slowId)!;

    assert.equal(computeStandardMoveAllowance(slowProfile, false), 6);
    assert.equal(computeDashMoveAllowance(slowProfile, v1_0Ruleset, false), 3);
    assert.equal(computeDashMoveAllowance(slowProfile, v1_0Ruleset, true), 1.5);

    // Trench Ghosts subfaction (`Slow and Creeping`) also resolves 3.0" Dash
    assert.equal(
      computeDashMoveAllowance(
        {
          ...slowProfile,
          loadout: {
            equipment: [],
            abilities: [],
            upgrades: [],
            advancements: [],
            injuries: [],
            keywords: [],
          },
        },
        v1_0Ruleset,
        false,
        "fc_hereticlegion_fv_trenchghosts"
      ),
      3
    );
  });

  it("3. charges 2.0x movement cost across Difficult terrain for ground units while FLYING, NEGATE DIFFICULT TERRAIN / Undead Horror, and Teleport bypass it", () => {
    // Difficult ground box [17..23] x [17..23] at floorZ = 0
    const swamp = makeTerrain("swamp_diff", "difficult", 0, [
      "difficult",
      "cover",
    ]);

    // A) Standard 6" Infantry dragging 4" across difficult terrain (y=18 -> y=22):
    //    4.0" * 2.0 = 8.0" effective cost -> clamps at y=21.0 (3.0" horiz = 6.0" cap spent)!
    const groundEval = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 18 },
        { x: 20, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      ignoreDifficultTerrain: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [swamp],
      movementRules: v1_0Ruleset.movement,
    });

    assert.equal(groundEval.horizLength, 4);
    assert.equal(groundEval.effectiveMoveDist, 8);
    assert.equal(groundEval.traversedDifficultPenalty, true);
    assert.equal(groundEval.isClamped, true);
    assert.equal(groundEval.clampedEffectiveDist, 6);
    assert.ok(Math.abs(groundEval.landingPos.y - 21) < 1e-3);

    // B) FLYING unit crossing same 4" difficult polygon -> 4.0" cost, no clamp, no penalty
    const flyEval = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 18 },
        { x: 20, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [swamp],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(flyEval.effectiveMoveDist, 4);
    assert.equal(flyEval.traversedDifficultPenalty, false);
    assert.equal(flyEval.isClamped, false);

    // C) NEGATE DIFFICULT TERRAIN / Undead Horror detection & 1.0x bypass
    const store = new EngineStore(v1_0Ruleset);
    const ghostId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_undeadhorror", name: "Undead Horror" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [
          {
            id: "kw_negatedifficultterrain",
            name: "NEGATE DIFFICULT TERRAIN",
          },
        ],
      },
    });
    const ghostProfile = store.findUnitProfile(ghostId)!;
    assert.equal(
      unitIgnoresDifficultTerrain(ghostProfile, v1_0Ruleset.catalog),
      true
    );

    const ghostEval = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 18 },
        { x: 20, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: ghostProfile.base,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      ignoreDifficultTerrain: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [swamp],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(ghostEval.effectiveMoveDist, 4);
    assert.equal(ghostEval.traversedDifficultPenalty, false);
    assert.equal(ghostEval.isClamped, false);

    // D) Teleport Forced Move ignores sheer climb AND difficult terrain
    const sheerRuin = makeTerrain("tall_ruin", "ruin", 4, [
      "difficult",
      "climbable",
      "elevated",
    ]);
    const teleportEval = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 96,
      fly: false,
      ignoreDifficultTerrain: true,
      ignoreClimbAndFall: true,
      autoSnapZ: true,
      clampToMove: false,
      terrain: [sheerRuin],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(teleportEval.landingZ, 4);
    assert.equal(teleportEval.totalClimbCost, 0);
    assert.equal(teleportEval.climbEvents.length, 0);
    assert.equal(teleportEval.traversedDifficultPenalty, false);

    // E) 1.0" Enemy Engagement Buffer pushes Move/Dash landing >1.0" away from non-exempt enemy
    const enemyBlocker = {
      id: "enemy_1",
      side: "north" as const,
      center: { x: 20, y: 20 },
      rot: 0,
      base: { kind: "round" as const, mm: 32 },
      z: 0,
      effHeight: 1.5,
    };
    const bufferedMove = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 19.2 }, // Within <1.0" of enemy at (20,20)
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [],
      movementRules: v1_0Ruleset.movement,
      blockers: [enemyBlocker],
      enemyEngagementBuffer: {
        opposingSide: "north",
        bufferInches: 1.0,
      },
    });
    assert.equal(bufferedMove.clampedByEngagementBuffer, true);
    const gap2D = measureBaseEdgeGap2D(
      {
        center: bufferedMove.landingPos,
        rot: 0,
        base: { kind: "round", mm: 32 },
      },
      enemyBlocker
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, bufferedMove.landingZ, 0);
    assert.ok(gap3D >= 1.0);
  });

  it("4. enforces symmetric HEAVY Move/Dash <-> Shoot lockouts (negated by STRONG), non-ASSAULT vs ASSAULT Shoot -> Charge lockouts, and Referee Override", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Non-STRONG gunner carrying Machine Gun (HEAVY) + Automatic Pistol (ASSAULT) + Bolt Action Rifle (standard)
    const gunnerId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      loadout: {
        equipment: [
          { id: "eq_machinegun", name: "Machine Gun" },
          { id: "eq_automaticpistol", name: "Automatic Pistol" },
          { id: "eq_boltactionrifle", name: "Bolt Action Rifle" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 12,
      y: 12,
    });

    store.startUnitActivation({
      unitId: gunnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });

    // Direction A: Dash first -> HEAVY weapon (Machine Gun) becomes locked!
    store.updateActiveActivation({ dashAttempted: true, dashPassed: true });
    let econ = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      gunnerId
    )!;
    const mgAfterDash = econ.rangedWeapons.find(
      (w) => w.id === "eq_machinegun"
    )!;
    const pistolAfterDash = econ.rangedWeapons.find(
      (w) => w.id === "eq_automaticpistol"
    )!;
    assert.equal(mgAfterDash.locked, true);
    assert.equal(pistolAfterDash.locked, false);

    // Direction B (symmetric): Reset & fire HEAVY weapon first -> Move, Charge, Retreat, AND Dash are ALL locked out!
    store.startUnitActivation({
      unitId: gunnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation({
      shootUsed: true,
      shootWasHeavy: true,
      shootWasAssault: false,
    });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, gunnerId)!;
    assert.equal(econ.moveStatus.enabled, false);
    assert.equal(econ.chargeStatus.enabled, false);
    assert.equal(econ.retreatStatus.enabled, false);
    assert.equal(econ.dashStatus.enabled, false);

    // Referee Override unlocks everything immediately
    store.updateActiveActivation({ refereeOverride: true });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, gunnerId)!;
    assert.equal(econ.moveStatus.enabled, true);
    assert.equal(econ.chargeStatus.enabled, true);
    assert.equal(econ.dashStatus.enabled, true);

    // ASSAULT Shoot keeps Charge unlocked; Non-ASSAULT Shoot locks Charge
    store.startUnitActivation({
      unitId: gunnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation({
      shootUsed: true,
      shootWasAssault: true,
      shootWasHeavy: false,
    });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, gunnerId)!;
    assert.equal(econ.chargeStatus.enabled, true);

    store.updateActiveActivation({
      shootUsed: true,
      shootWasAssault: false,
      shootWasHeavy: false,
    });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, gunnerId)!;
    assert.equal(econ.chargeStatus.enabled, false);

    // STRONG unit ignores HEAVY Move/Dash <-> Shoot lockouts in both directions!
    const strongGunnerId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      move: 6,
      keywords: ["STRONG"],
      loadout: {
        equipment: [{ id: "eq_machinegun", name: "Machine Gun" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_strong", name: "STRONG" }],
      },
      x: 16,
      y: 12,
    });
    store.startUnitActivation({
      unitId: strongGunnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation({
      movementSlot: "move",
      moveUsedInches: 4,
    });
    let strongEcon = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      strongGunnerId
    )!;
    assert.equal(strongEcon.rangedWeapons[0].locked, false);

    // Firing HEAVY on STRONG still leaves Dash unlocked!
    store.startUnitActivation({
      unitId: strongGunnerId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation({
      shootUsed: true,
      shootWasHeavy: true,
      shootWasAssault: false,
    });
    strongEcon = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      strongGunnerId
    )!;
    assert.equal(strongEcon.moveStatus.enabled, true);
    assert.equal(strongEcon.dashStatus.enabled, true);
    assert.equal(strongEcon.chargeStatus.enabled, false); // non-ASSAULT still blocks Charge
  });

  it("5. enforces Shroud of Balak (disables Dash + allows double-casting the same spell) and Court Sin economies (Taedium Operandi, Beacon, Totemic, Entropy's Arrow Defer, Crown of Hellfire)", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Sloth Desecrated Saint (Totemic, DEMONIC, Sloth) + Sorcerer with Shroud of Balak, Beacon of Corruption, Crown of Hellfire
    const saintId = store.spawnUnit({
      side: "south",
      modelId: "md_desecratedsaint_sloth",
      base: { kind: "round", mm: 60 },
      silhouetteHeight: 4.0,
      move: 6,
      keywords: ["DEMONIC", "ELITE", "TOUGH"],
      initialMarkers: { sin: 3 },
      x: 20,
      y: 20,
    });
    const sorcId = store.spawnUnit({
      side: "south",
      modelId: "md_sorcerer",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.8,
      move: 6,
      fly: true,
      keywords: ["DEMONIC", "ELITE"],
      loadout: {
        equipment: [
          { id: "eq_shroudofbalak", name: "Shroud of Balak" },
          { id: "eq_crownofhellfire", name: "Crown of Hellfire" },
        ],
        abilities: [
          { id: "ab_beaconofcorruption", name: "Beacon of Corruption" },
        ],
        upgrades: [
          { id: "up_goetic_burninginferno", name: "Burning Inferno" },
          { id: "up_goetic_sloth_charmofacedia", name: "Charm of Acedia" },
        ],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
      },
      x: 22.4, // Within <=1.0" of 60mm Saint (r1=1.181", r2=0.984", centerDist=2.4" -> gap=0.235" <= 1.0"!)
      y: 20,
    });

    // Two enemies within <=1.0" of Sorcerer: one mortal, one with NEGATE FIRE
    const mortalEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 24.1,
      y: 20,
    });
    const fireImmuneEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      keywords: ["NEGATE FIRE"],
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_negate_kw_fire", name: "NEGATE FIRE" }],
      },
      x: 22.4,
      y: 21.8,
    });

    store.startUnitActivation({
      unitId: sorcId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });

    // A) Start-of-activation hooks detect both Beacon of Corruption (+1 Sin) and Totemic (+1 Sin <=1")
    const hooks = evaluateStartOfActivationHooks(
      store.getState(),
      v1_0Ruleset,
      sorcId
    );
    assert.ok(hooks.some((h) => h.key === "beacon_of_corruption"));
    assert.ok(hooks.some((h) => h.key === "totemic_sin"));

    store.applyActivationTrigger({
      triggerKey: "beacon_of_corruption",
      unitPatches: [{ unitId: sorcId, markerDeltas: { sin: 1 } }],
    });
    assert.equal(store.getState().units[sorcId].markers.sin, 1);

    // B) Shroud of Balak disables Dash while allowing 2 casts of Burning Inferno (3rd blocked!)
    let econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, sorcId)!;
    assert.equal(econ.hasShroudOfBalak, true);
    assert.equal(econ.dashStatus.enabled, false);
    assert.equal(econ.maxCastsPerSpell, 2);

    // Eligible Sin batteries include both Sorcerer (1 Sin) and Saint (3 Sin)
    const batteries = getEligibleSinBatteries(
      store.getState(),
      v1_0Ruleset,
      "south",
      sorcId
    );
    assert.equal(batteries.length, 2);

    // Cast Burning Inferno twice spending Sin from Saint
    store.castActivationSpell({
      spellId: "up_goetic_burninginferno",
      deductions: [{ unitId: saintId, markerId: "sin", amount: 1 }],
    });
    assert.equal(
      canCastDistinctSpell(
        store.getState().activeActivation!.spellsCastIds,
        "up_goetic_burninginferno",
        true
      ).allowed,
      true
    );
    // Without Shroud of Balak, 2nd cast of same spell would be rejected
    assert.equal(
      canCastDistinctSpell(
        store.getState().activeActivation!.spellsCastIds,
        "up_goetic_burninginferno",
        false
      ).allowed,
      false
    );

    store.castActivationSpell({
      spellId: "up_goetic_burninginferno",
      deductions: [{ unitId: saintId, markerId: "sin", amount: 1 }],
    });
    assert.equal(store.getState().units[saintId].markers.sin, 1);
    assert.equal(
      canCastDistinctSpell(
        store.getState().activeActivation!.spellsCastIds,
        "up_goetic_burninginferno",
        true
      ).allowed,
      false
    );

    // C) Taedium Operandi (+2 Sin -> flags next normal roll as Risky; strictly rejected during Dash / Climb!)
    assert.equal(econ.taediumStatus.visible, true);
    assert.equal(econ.taediumStatus.enabled, true);

    // Rejected when activeDragMode === "dash" or Climb prompt open
    store.updateActiveActivation({ activeDragMode: "dash" });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, sorcId)!;
    assert.equal(econ.taediumStatus.enabled, false);

    store.updateActiveActivation({ activeDragMode: "idle" });
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, sorcId, {
      isClimbPromptOpen: true,
    })!;
    assert.equal(econ.taediumStatus.enabled, false);

    // Valid on normal state -> adds +2 Sin (1 -> 3) and marks isRollForcedRisky = true
    store.applyActivationTrigger({
      triggerKey: "taedium_operandi",
      unitPatches: [{ unitId: sorcId, markerDeltas: { sin: 2 } }],
      activationPatch: { taediumRiskyPending: true },
    });
    assert.equal(store.getState().units[sorcId].markers.sin, 3);
    econ = evaluateActivationEconomy(store.getState(), v1_0Ruleset, sorcId)!;
    assert.equal(econ.isRollForcedRisky, true);
    assert.equal(econ.riskyReason, "Taedium Operandi (+2 Sin)");

    // D) Crown of Hellfire / Searing Flames end-of-activation check flags NEGATE FIRE enemy
    const searing = evaluateEndOfActivationSearingFlames(
      store.getState(),
      v1_0Ruleset,
      sorcId
    );
    assert.equal(searing.length, 2);
    const mortalTgt = searing.find((t) => t.unitId === mortalEnemyId)!;
    const immuneTgt = searing.find((t) => t.unitId === fireImmuneEnemyId)!;
    assert.equal(mortalTgt.negatesFire, false);
    assert.equal(immuneTgt.negatesFire, true);

    store.endUnitActivation({
      unitId: sorcId,
      enemyBloodUnitIds: [mortalEnemyId],
    });
    assert.equal(store.getState().units[mortalEnemyId].markers.blood, 1);
    assert.equal(
      store.getState().units[fireImmuneEnemyId].markers.blood ?? 0,
      0
    );
    assert.equal(
      store.getState().units[sorcId].flags.includes("activated"),
      true
    );
    assert.equal(store.getState().activeActivation, null);

    // E) Entropy's Arrow Defer on Saint: sets `deferred` without `activated`, then clears on next Turn
    store.startUnitActivation({
      unitId: saintId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    store.deferActiveUnit({
      deduction: { unitId: saintId, markerId: "sin", amount: 1 },
    });
    assert.equal(store.getState().units[saintId].markers.sin ?? 0, 0);
    assert.equal(
      store.getState().units[saintId].flags.includes("deferred"),
      true
    );
    assert.equal(
      store.getState().units[saintId].flags.includes("activated"),
      false
    );
  });

  it("6. detects Musical Instrument <=4\" Dash +1D (suppressed when musician is Down) and Interposing <1\" enemy Charge screens", () => {
    const store = new EngineStore(v1_0Ruleset);
    const musicianId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      loadout: {
        equipment: [{ id: "eq_musicalinstrument", name: "Musical Instrument" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 10,
      y: 10,
    });
    const runnerId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 13.5, // Base-edge gap ~2.38" <= 4.0"
      y: 10,
    });

    assert.equal(
      computeDashRollModifiers(store.getState(), v1_0Ruleset, runnerId).diceMod,
      1
    );
    // If musician is Down, Musical Instrument aura does not grant +1D
    store.toggleUnitFlag(musicianId, "down");
    assert.equal(
      computeDashRollModifiers(store.getState(), v1_0Ruleset, runnerId).diceMod,
      0
    );

    // Interposing <1" enemy Wretched screen in front of enemy Boss
    const wretchedScreenId = store.spawnUnit({
      side: "north",
      code: "WR1",
      name: "Wretched Screen",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.4,
      move: 6,
      x: 13.5,
      y: 14.5,
    });
    const bossBehindId = store.spawnUnit({
      side: "north",
      code: "BOS",
      name: "Heretic Priest",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.6,
      move: 6,
      x: 13.5,
      y: 18.0,
    });

    const chargeCands = evaluateChargeTargetCandidates(
      store.getState(),
      v1_0Ruleset,
      runnerId
    );
    const bossCand = chargeCands.find((c) => c.targetId === bossBehindId)!;
    assert.equal(bossCand.within12Inches, true);
    assert.equal(bossCand.interposingScreens.length, 1);
    assert.equal(bossCand.interposingScreens[0].unitId, wretchedScreenId);
  });

  it("7. computes Morale Math.ceil(total / 2) threshold, Shaken Risky-roll conversion, and single-Undo-commit Turn transitions", () => {
    const store = new EngineStore(v1_0Ruleset);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(
        store.spawnUnit({
          side: "south",
          base: { kind: "round", mm: 25 },
          silhouetteHeight: 1.5,
          move: 6,
          x: 6 + i * 3,
          y: 6,
        })
      );
    }

    // 5 models -> threshold = Math.ceil(5 / 2) = 3!
    // 2 casualties (1 Down + 1 OoA) -> 2/3 below threshold
    store.toggleUnitFlag(ids[0], "down");
    store.toggleUnitFlag(ids[1], "ooa");
    let morale = evaluateSideMoraleStatus(
      store.getState(),
      v1_0Ruleset,
      "south"
    );
    assert.equal(morale.totalDeployed, 5);
    assert.equal(morale.threshold, 3);
    assert.equal(morale.casualties, 2);
    assert.equal(morale.thresholdMet, false);
    assert.equal(morale.requiresMoraleCheck, false);

    // 3rd casualty (Down) -> 3/3 meets threshold!
    store.toggleUnitFlag(ids[2], "down");
    morale = evaluateSideMoraleStatus(store.getState(), v1_0Ruleset, "south");
    assert.equal(morale.casualties, 3);
    assert.equal(morale.thresholdMet, true);
    assert.equal(morale.requiresMoraleCheck, true);

    // Mark warband Shaken -> all normal Success Rolls for that warband default to Risky!
    store.setSideWarbandState("south", { shaken: true, moraleCheckedTurn: 1 });
    store.startUnitActivation({
      unitId: ids[3],
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    const econ = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      ids[3]
    )!;
    assert.equal(econ.isRollForcedRisky, true);
    assert.equal(econ.riskyReason, "Warband SHAKEN");

    // Mark ids[3] Activated and ids[4] Deferred, then advance Turn -> clears BOTH in 1 Undo step!
    store.endUnitActivation({ unitId: ids[3] });
    store.toggleUnitFlag(ids[4], "deferred");
    assert.equal(
      store.getState().units[ids[3]].flags.includes("activated"),
      true
    );
    assert.equal(
      store.getState().units[ids[4]].flags.includes("deferred"),
      true
    );

    const undoBeforeTurnAdvance = store.getUndoCount();
    store.advanceTurnAndClearActivated();
    assert.equal(store.getUndoCount(), undoBeforeTurnAdvance + 1);
    assert.equal(store.getState().turn, 2);
    assert.equal(
      store.getState().units[ids[3]].flags.includes("activated"),
      false
    );
    assert.equal(
      store.getState().units[ids[4]].flags.includes("deferred"),
      false
    );

    // Single Ctrl+Z reverts Turn 2 -> Turn 1 and restores both Activated & Deferred flags
    store.undo();
    assert.equal(store.getState().turn, 1);
    assert.equal(
      store.getState().units[ids[3]].flags.includes("activated"),
      true
    );
    assert.equal(
      store.getState().units[ids[4]].flags.includes("deferred"),
      true
    );
  });

  it("8. auto-dismisses unpinned LoS while retaining pinned LoS, builds spatial contours, and loads BOM-prefixed legacy saves cleanly", () => {
    const store = new EngineStore(v1_0Ruleset);
    assert.equal(Object.keys(store.getState().units).length, 0);

    const uA = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 10,
      y: 10,
    });
    const uB = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 10,
      y: 22,
    });

    // Unpinned LoS (default false) auto-dismisses
    store.setLoSPair({ observerId: uA, targetId: uB });
    assert.equal(store.getLoSPinned(), false);
    assert.deepEqual(store.getLoSPair(), { observerId: uA, targetId: uB });
    assert.equal(store.dismissUnpinnedLoS(), true);
    assert.equal(store.getLoSPair(), null);

    // Pinned LoS (losPinned === true) stays live across dismissUnpinnedLoS, selection changes, and drags
    store.setLoSPair({ observerId: uA, targetId: uB });
    store.setLoSPinned(true);
    assert.equal(store.getLoSPinned(), true);
    assert.equal(store.dismissUnpinnedLoS(), false);
    store.selectEntity(null);
    store.moveUnit(uA, 12, 10);
    assert.deepEqual(store.getLoSPair(), { observerId: uA, targetId: uB });

    // Spatial two-tone Move / Move+Dash overlay spec updates live
    const idleSpec = buildUnitSpatialOverlaySpec(
      store.getState(),
      v1_0Ruleset,
      uA,
      store.getForcedMoveConfig()
    )!;
    assert.equal(idleSpec.innerMoveRadiusInches, 6);
    assert.equal(idleSpec.outerDashRadiusInches, 12);
    assert.equal(idleSpec.threatRadiusInches, 13); // min(12, 6+6) + 1" melee

    // Backward-compatible legacy MatchState JSON (with \uFEFF BOM and no sideState)
    const legacyRaw =
      "\uFEFF" +
      JSON.stringify({
        schemaVersion: 1,
        rulesetId: "v1_0",
        board: { width: 48, height: 48 },
        turn: 3,
        maxTurns: 6,
        vp: { south: 2, north: 1 },
        deedsVp: { south: 0, north: 0 },
        sidePools: { south: {}, north: {} },
        deploymentZones: [],
        terrain: [],
        scenarioMarkers: [],
        rosters: {
          south: { name: "South", profiles: [] },
          north: { name: "North", profiles: [] },
        },
        units: {},
        rollLog: [],
        note: "legacy save",
      });

    const parsedLegacy = parseAndValidateMatchStateJson(legacyRaw);
    assert.equal(parsedLegacy.ok, true);
    if (parsedLegacy.ok) {
      assert.equal(parsedLegacy.state.sideState?.south.shaken, false);
      assert.equal(parsedLegacy.state.sideState?.north.shaken, false);
      assert.equal(parsedLegacy.state.activeActivation, null);
    }
  });

  it("9. preserves landed (x, y, z) across multi-segment activated movement (2.5\" + 3.0\" of 6.0\") and restores both position and moveUsedInches on Ctrl+Z", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Add an elevated platform at x=[11.5..14.0], y=[12.0..15.0] (floorZ = +1.0", free step <=1")
    // so segment 2 also verifies landed z preservation!
    store.spawnTerrain({
      presetId: "low_wall",
      label: "Step Platform",
      points: [
        { x: 11.5, y: 12.0 },
        { x: 14.0, y: 12.0 },
        { x: 14.0, y: 15.0 },
        { x: 11.5, y: 15.0 },
      ],
    });
    const platId = store.getState().terrain[0].id;
    store.updateTerrainPiece(platId, {
      floorZ: 1.0,
      blockingZ: 1.0,
      tags: ["elevated", "climbable"],
    });

    const unitId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 10,
      y: 10,
      z: 0,
    });
    const profile = store.findUnitProfile(unitId)!;

    store.startUnitActivation({
      unitId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    assert.equal(store.getState().activeActivation?.movementSlot, null);
    assert.equal(store.getState().activeActivation?.activeDragMode, "idle");
    const undoBeforeDrags = store.getUndoCount();

    // Helper simulating exact BattlefieldCanvas pointerdown -> pointermove -> pointerup drag lifecycle
    const simulateCanvasActivatedDrag = (desiredX: number, desiredY: number) => {
      const startU = store.getState().units[unitId];
      const startPos = { x: startU.x, y: startU.y };
      const startZ = startU.z;

      store.beginGesture();
      const preAct = store.getState().activeActivation!;
      if (preAct.movementSlot === null && preAct.activeDragMode === "idle") {
        store.updateActiveActivation(
          { movementSlot: "move", activeDragMode: "move" },
          { commit: false }
        );
      }

      const actAtStart = store.getState().activeActivation!;
      const usedAtDragStart = actAtStart.moveUsedInches;
      const specAtStart = buildUnitSpatialOverlaySpec(
        store.getState(),
        v1_0Ruleset,
        unitId,
        store.getForcedMoveConfig()
      )!;
      const remainingAtDragStart =
        specAtStart.activeDragAllowance!.maxMoveInches;

      const eval3D = evaluateMovePath3D({
        rawPoints: [startPos, { x: desiredX, y: desiredY }],
        startZ,
        rot: startU.rot,
        base: profile.base,
        effHeight: profile.silhouetteHeight,
        maxMove: remainingAtDragStart,
        fly: profile.fly,
        autoSnapZ: true,
        clampToMove: true,
        terrain: store.getState().terrain,
        movementRules: v1_0Ruleset.movement,
        blockers: store.getActiveUnitFootprints(unitId),
        board: store.getState().board,
      });

      // Live pointermove intermediate update
      store.moveUnit(unitId, eval3D.landingPos.x, eval3D.landingPos.y, {
        commit: false,
        z: eval3D.landingZ,
        approachFrom: startPos,
      });

      // Pointerup atomic single-Undo commit
      store.commitActivatedUnitMove({
        unitId,
        x: eval3D.landingPos.x,
        y: eval3D.landingPos.y,
        z: eval3D.landingZ,
        spentInches: eval3D.clampedEffectiveDist,
        usedAtDragStart,
        mode: actAtStart.activeDragMode,
        approachFrom: startPos,
      });
    };

    // 0. Tiny <0.01" jitter / click in place spends 0", pushes 0 Undo steps, and keeps movementSlot null
    simulateCanvasActivatedDrag(10.004, 10);
    assert.equal(store.getUndoCount(), undoBeforeDrags);
    assert.equal(store.getState().units[unitId].x, 10);
    assert.equal(store.getState().activeActivation?.moveUsedInches, 0);
    assert.equal(store.getState().activeActivation?.movementSlot, null);

    // 1. Segment 1: Drag 2.5" East from (10, 10, 0) -> (12.5, 10, 0) (auto-arming "move")
    simulateCanvasActivatedDrag(12.5, 10);
    assert.equal(store.getUndoCount(), undoBeforeDrags + 1);
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 12.5, y: 10, z: 0 }
    );
    assert.equal(store.getState().activeActivation?.movementSlot, "move");
    assert.equal(store.getState().activeActivation?.moveUsedInches, 2.5);

    const specAfterSeg1 = buildUnitSpatialOverlaySpec(
      store.getState(),
      v1_0Ruleset,
      unitId,
      store.getForcedMoveConfig()
    )!;
    assert.equal(specAfterSeg1.innerMoveRadiusInches, 3.5);

    // 2. Segment 2: Drag 3.0" North onto +1.0" platform -> (12.5, 13.0, 1.0)
    simulateCanvasActivatedDrag(12.5, 13.0);
    assert.equal(store.getUndoCount(), undoBeforeDrags + 2);
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 12.5, y: 13, z: 1 }
    );
    assert.equal(store.getState().activeActivation?.moveUsedInches, 5.5);

    // 3. Segment 3: Oversized 4.0" drag North clamps cleanly to remaining 0.5" -> (12.5, 13.5, 1.0)
    simulateCanvasActivatedDrag(12.5, 17.0);
    assert.equal(store.getUndoCount(), undoBeforeDrags + 3);
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 12.5, y: 13.5, z: 1 }
    );
    assert.equal(store.getState().activeActivation?.moveUsedInches, 6);

    // 4. Ctrl+Z (Undo #1) restores both (12.5, 13.0, 1.0) AND moveUsedInches = 5.5"
    store.undo();
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 12.5, y: 13, z: 1 }
    );
    assert.equal(store.getState().activeActivation?.moveUsedInches, 5.5);

    // 5. Ctrl+Z (Undo #2) restores both (12.5, 10, 0) AND moveUsedInches = 2.5"
    store.undo();
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 12.5, y: 10, z: 0 }
    );
    assert.equal(store.getState().activeActivation?.moveUsedInches, 2.5);

    // 6. Ctrl+Z (Undo #3) restores initial (10, 10, 0), moveUsedInches = 0", and movementSlot = null
    store.undo();
    assert.deepEqual(
      {
        x: store.getState().units[unitId].x,
        y: store.getState().units[unitId].y,
        z: store.getState().units[unitId].z,
      },
      { x: 10, y: 10, z: 0 }
    );
    assert.equal(store.getState().activeActivation?.moveUsedInches, 0);
    assert.equal(store.getState().activeActivation?.movementSlot, null);
  });
});
