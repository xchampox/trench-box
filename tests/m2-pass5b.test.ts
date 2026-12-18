import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeNetInjuryModifier,
  getInjuryKeepCount,
} from "../src/engine/combat";
import {
  computeActionOdds,
  computeCombinedAttackOdds,
  formatOddsPercent,
  getOrderStatSumPmf,
   type KeepDiceCount,
} from "../src/engine/diceOdds";
import {
  computeLoS25D,
  computeUnitCoverHugContacts,
  evaluateTargetCover25D,
  mmToInches,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type { TerrainPiece } from "../src/engine/types";
import {
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  computeUnitWeregildAndStats,
  COURT_BASE_FACTION_ID,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  executeCombatSubAttack,
  extractUnitCombatActions,
  resolveDefenderArmourSplit,
  resolveUnitGoeticSlotsAndChoices,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";
import { parseTrenchCompanionWarband } from "../src/importers/trenchCompanion";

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

function bruteForceOrderStatPmf(
  keepCount: KeepDiceCount,
  signedDiceMod: number
): Map<number, number> {
  const n = keepCount + Math.abs(signedDiceMod);
  const total = Math.pow(6, n);
  const pmf = new Map<number, number>();
  const faces = new Array<number>(n).fill(1);

  const step = (idx: number): void => {
    if (idx === n) {
      const sorted = [...faces].sort((a, b) =>
        signedDiceMod >= 0 ? b - a : a - b
      );
      let s = 0;
      for (let i = 0; i < keepCount; i++) s += sorted[i];
      pmf.set(s, (pmf.get(s) ?? 0) + 1 / total);
      return;
    }
    for (let f = 1; f <= 6; f++) {
      faces[idx] = f;
      step(idx + 1);
    }
  };

  step(0);
  return pmf;
}

describe("Milestone 2 Pass 5B — v1.1 Combat Engine, Loadout Editor & XCOM Hover Odds", () => {
  it("1. computes exact closed-form order-statistic D6 sum PMFs for k in {1, 2, 3, 4} (including 4D6 DEADLY + Bloodbath)", () => {
    const cases: Array<{ k: KeepDiceCount; mod: number }> = [
      { k: 1, mod: 0 },
      { k: 1, mod: 2 },
      { k: 2, mod: 0 },
      { k: 2, mod: 2 },
      { k: 2, mod: -2 },
      { k: 3, mod: 1 },
      { k: 3, mod: -1 },
      { k: 4, mod: 0 },
      { k: 4, mod: 1 },
      { k: 4, mod: -1 },
    ];

    for (const { k, mod } of cases) {
      const closed = getOrderStatSumPmf(k, mod);
      const brute = bruteForceOrderStatPmf(k, mod);
      assert.equal(closed.size, brute.size, `PMF domain size for k=${k}, mod=${mod}`);
      let sumProb = 0;
      for (const [sumVal, expectedP] of brute.entries()) {
        const actualP = closed.get(sumVal) ?? 0;
        sumProb += actualP;
        assert.ok(
          Math.abs(actualP - expectedP) < 1e-12,
          `Mismatch at k=${k}, mod=${mod}, sum=${sumVal}: got ${actualP}, expected ${expectedP}`
        );
      }
      assert.ok(Math.abs(sumProb - 1) < 1e-12);
    }

    // Exact 2D6 flat targets: 7+ = 21/36, 12+ = 1/36, Fumble <= 2 = 1/36
    const flat2d6 = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      hasFumble: true,
      isRisky: true,
    });
    assert.ok(Math.abs(flat2d6.hitProb - 21 / 36) < 1e-12);
    assert.ok(Math.abs(flat2d6.critProb - 1 / 36) < 1e-12);
    assert.ok(Math.abs(flat2d6.fumbleProb - 1 / 36) < 1e-12);
    assert.ok(Math.abs(flat2d6.riskyEndActivationProb - 15 / 36) < 1e-12);

    // Pride Proud Standard lowers Crit target to 11+ (3/36 on flat 2D6)
    const proud2d6 = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      critTargetOverride: 11,
    });
    assert.ok(Math.abs(proud2d6.critProb - 3 / 36) < 1e-12);

    // Shooting into Melee halves effective target hit probability (50% gate)
    const intoMelee = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      shootingIntoMelee: true,
    });
    assert.ok(Math.abs(intoMelee.hitProb - (21 / 36) * 0.5) < 1e-12);

    // Soporific Smog overrides Machine Armour Standfast in closed-form Injury Odds
    const combined = computeCombinedAttackOdds({
      action: {
        rulesetDice: v1_0Ruleset.dice,
        diceMod: 0,
        autoSuccess: true,
      },
      injuryOnNormalHit: {
        rulesetDice: v1_0Ruleset.dice,
        keepCount: 2,
        injuryDiceMod: 0,
        netFlatMod: 0,
        soporificSmogMinorToDown: true,
        standfastDownToMinor: true,
      },
    });
    assert.equal(combined.minorHitProb, 0);
    // 2..6 (Minor -> Down via Smog) + 7..8 (Down stays Down because Smog overrides Standfast) = 26/36
    assert.ok(Math.abs(combined.downProb - 26 / 36) < 1e-12);
  });

  it("2. enforces Fix #1 strict Cover & Defended Obstacle AND-logic and infinite-height Smoke LoS blocking", () => {
    const store = new EngineStore(v1_0Ruleset);
    const atkId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 10,
      z: 0,
    });
    const tgtId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 22,
      z: 0,
    });

    const atkProf = store.findUnitProfile(atkId)!;
    const tgtProf = store.findUnitProfile(tgtId)!;

    // A) Mid-field 1" low parapet at y=15..16 (target is at y=22, 6" away -> NOT in contact!)
    const midWall = makeBoxTerrain("mid_wall", "low_wall", 0, 1.0, ["cover"], {
      minX: 16,
      maxX: 24,
      minY: 15,
      maxY: 16,
    });
    const losMid = computeLoS25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(losMid.status, "PARTIAL", "Mid-field parapet causes PARTIAL LoS");

    const coverMid = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall],
      statusFlags: v1_0Ruleset.statusFlags,
      los: losMid,
    });
    assert.equal(
      coverMid.hasCover,
      false,
      "PARTIAL LoS alone NEVER grants Cover when target is not in contact with that piece"
    );

    // B) Target touches a rear wall behind it (y=22.7..24) while midWall is between them -> STILL NO COVER (A !== B)!
    const rearWall = makeBoxTerrain("rear_wall", "low_wall", 0, 1.0, ["cover"], {
      minX: 16,
      maxX: 24,
      minY: 22.63,
      maxY: 24,
    });
    const coverTwoDifferent = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall, rearWall],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(
      coverTwoDifferent.hasCover,
      false,
      "Touching rearWall while midWall blocks LoS must NOT grant Cover"
    );

    // C) 0.5" Cover Contact Tolerance & Directional Intervening Check:
    //    - 0.45" BEHIND midWall (y = 16 + r + 0.45) -> Cover GRANTED + Cover-Hug contact detected
    //    - 0.45" IN FRONT of midWall (y = 15 - r - 0.45) -> Cover DENIED (wall not between attacker & target)
    //    - 0.75" BEHIND midWall (y = 16 + r + 0.75) -> Cover DENIED (> 0.5" tolerance)
    assert.equal(v1_0Ruleset.los?.coverContactToleranceInches, 0.5);
    const r32 = mmToInches(32) / 2;

    // C1: 0.45" behind midWall
    store.moveUnit(tgtId, 20, 16 + r32 + 0.45);
    const hugBehind045 = computeUnitCoverHugContacts({
      unitProfile: tgtProf,
      unitPos: store.getState().units[tgtId],
      terrain: [midWall],
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
      minHeightInches: v1_0Ruleset.los?.coverMinHeightInches,
    });
    assert.equal(hugBehind045.length, 1);
    assert.equal(hugBehind045[0].terrainId, "mid_wall");
    assert.ok(Math.abs(hugBehind045[0].gap2D - 0.45) < 1e-3);

    const coverBehind045 = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall],
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
    });
    assert.equal(
      coverBehind045.hasCover,
      true,
      '0.45" behind qualifying wall (<= 0.5" tolerance) MUST grant Cover'
    );
    assert.equal(coverBehind045.terrainId, "mid_wall");

    // C2: 0.45" IN FRONT of midWall (between attacker at y=10 and wall at y=15..16)
    store.moveUnit(tgtId, 20, 15 - r32 - 0.45);
    const hugFront045 = computeUnitCoverHugContacts({
      unitProfile: tgtProf,
      unitPos: store.getState().units[tgtId],
      terrain: [midWall],
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
    });
    assert.equal(
      hugFront045.length,
      1,
      'Unit 0.45" in front of wall still sees adjacent cover-hug contact behind it'
    );
    const coverInFront045 = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall],
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
    });
    assert.equal(
      coverInFront045.hasCover,
      false,
      '0.45" IN FRONT of wall must NOT grant Cover when shot from in front'
    );

    // C3: 0.75" behind midWall (> 0.5" tolerance)
    store.moveUnit(tgtId, 20, 16 + r32 + 0.75);
    const hugBehind075 = computeUnitCoverHugContacts({
      unitProfile: tgtProf,
      unitPos: store.getState().units[tgtId],
      terrain: [midWall],
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
    });
    assert.equal(hugBehind075.length, 0);
    const coverBehind075 = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [midWall],
      statusFlags: v1_0Ruleset.statusFlags,
      contactToleranceInches: v1_0Ruleset.los?.coverContactToleranceInches,
    });
    assert.equal(
      coverBehind075.hasCover,
      false,
      '0.75" behind wall (> 0.5" tolerance) must NOT grant Cover even with PARTIAL LoS'
    );

    // Restore flush contact for subsequent narrow-pillar check
    store.moveUnit(tgtId, 20, 16.65);

    // D) Narrow 0.4" pillar (< 1.26" target base width) -> NO COVER
    const narrowPost = makeBoxTerrain("post", "low_wall", 0, 1.0, ["cover"], {
      minX: 19.8,
      maxX: 20.2,
      minY: 15,
      maxY: 16.05,
    });
    const coverNarrow = evaluateTargetCover25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [narrowPost],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(coverNarrow.hasCover, false);

    // E) Dug In grants Ranged Cover (`allowDugIn: true`), NOT Melee Defended Obstacle (`allowDugIn: false`)
    store.toggleUnitFlag(tgtId, "dug_in");
    assert.equal(
      evaluateTargetCover25D({
        observerProfile: atkProf,
        observerState: store.getState().units[atkId],
        targetProfile: tgtProf,
        targetState: store.getState().units[tgtId],
        terrain: [],
        statusFlags: v1_0Ruleset.statusFlags,
        allowDugIn: true,
      }).hasCover,
      true
    );
    assert.equal(
      evaluateTargetCover25D({
        observerProfile: atkProf,
        observerState: store.getState().units[atkId],
        targetProfile: tgtProf,
        targetState: store.getState().units[tgtId],
        terrain: [],
        statusFlags: v1_0Ruleset.statusFlags,
        allowDugIn: false,
      }).hasCover,
      false
    );

    // F) Infinite-height `smoke` blocks LoS even when both units perch at z = +10"
    store.updateUnitState(atkId, { z: 10 });
    store.updateUnitState(tgtId, { z: 10 });
    const smokeCloud = makeBoxTerrain("smoke_1", "difficult", 0, 0, ["smoke"], {
      minX: 18,
      maxX: 22,
      minY: 12,
      maxY: 14,
    });
    const smokeLoS = computeLoS25D({
      observerProfile: atkProf,
      observerState: store.getState().units[atkId],
      targetProfile: tgtProf,
      targetState: store.getState().units[tgtId],
      terrain: [smokeCloud],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(smokeLoS.status, "BLOCKED");
  });

  it("3. enforces Fix #2 (Shotgun no ASSAULT), Fix #3 (Unit Upgrades), Fix #4 (Witch Knight) & Fix #5 (HELD Bow of Lethe & Pride Saint)", () => {
    const cat = v1_0Ruleset.catalog;

    // Fix #2: Standard Shotgun has NO ASSAULT (only Automatic Shotgun has ASSAULT)
    assert.deepEqual(cat.equipment.eq_shotgun.keywords, ["+1 DICE", "SHOTGUN"]);
    assert.ok(cat.equipment.eq_automaticshotgun.keywords?.includes("ASSAULT"));

    // Fix #5: Hunter of the Left-Hand Path innate Bow of Lethe (1-Handed + HELD) uses 1 Ranged + 1 Melee hand (not 2 Ranged!)
    const store = new EngineStore(v1_0Ruleset);
    const hunterModel = cat.models.md_hunterofthelefthandpath;
    const hunterLoadout = buildStarterCatalogUnitLoadout(
      cat,
      hunterModel,
      "fc_courtofthesevenheadedserpent"
    );
    const hunterId = store.spawnUnit({
      side: "south",
      base: hunterModel.base,
      silhouetteHeight: 1.5,
      modelId: hunterModel.id,
      factionId: "fc_courtofthesevenheadedserpent",
      loadout: hunterLoadout,
    });
    let hunterProf = store.findUnitProfile(hunterId)!;
    const baseVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_courtofthesevenheadedserpent",
      profile: hunterProf,
    });
    assert.equal(baseVal.valid, true);
    assert.equal(baseVal.rangedHandsUsed, 1, "Bow of Lethe uses 1 Ranged hand, not 2");
    assert.equal(baseVal.meleeHandsUsed, 1, "Bow of Lethe HELD uses 1 Melee hand");

    // Pairing Bow of Lethe with 1H Pistol + 1H Sword/Axe -> 2/2 Ranged, 2/2 Melee -> VALID!
    const dualVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_courtofthesevenheadedserpent",
      profile: hunterProf,
      equipmentList: [
        ...hunterLoadout.equipment,
        { id: "eq_pistol", name: "Pistol", count: 1 },
        { id: "eq_swordaxe", name: "Sword/Axe", count: 1 },
      ],
    });
    assert.equal(dualVal.valid, true);
    assert.equal(dualVal.rangedHandsUsed, 2);
    assert.equal(dualVal.meleeHandsUsed, 2);

    // Pairing HELD Bow of Lethe with a Shield -> INVALID (HELD prohibits Weapon + Shield) unless Sandbox Override
    const shieldVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_courtofthesevenheadedserpent",
      profile: hunterProf,
      equipmentList: [
        ...hunterLoadout.equipment,
        { id: "eq_trenchshield", name: "Trench Shield", count: 1 },
      ],
    });
    assert.equal(shieldVal.valid, false);
    assert.equal(
      validateUnitLoadout({
        state: store.getState(),
        catalog: cat,
        factionId: "fc_courtofthesevenheadedserpent",
        profile: hunterProf,
        equipmentList: [
          ...hunterLoadout.equipment,
          { id: "eq_trenchshield", name: "Trench Shield", count: 1 },
        ],
        sandboxOverride: true,
      }).valid,
      true
    );

    // Fix #5: Pride Desecrated Saint with Troop Flag (HELD) + 2H Hellblade + 1H Sword/Axe = 3/3 arms VALID!
    const prideFid = "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride";
    const saintModel = cat.models.md_desecratedsaint;
    const saintId = store.spawnUnit({
      side: "south",
      base: saintModel.base,
      silhouetteHeight: 3,
      modelId: saintModel.id,
      factionId: prideFid,
      keywords: saintModel.keywords,
      loadout: {
        equipment: [
          { id: "eq_troopflag", name: "Troop Flag", count: 1 },
          { id: "eq_hellblade", name: "Hellblade", count: 1 },
          { id: "eq_swordaxe", name: "Sword/Axe", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const saintVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: prideFid,
      profile: store.findUnitProfile(saintId)!,
    });
    assert.equal(saintVal.valid, true);
    assert.equal(saintVal.saintArmsUsed, 3);

    // Fix #3 & Fix #4: Sloth Hell Knight (`Witch Knight`: 2 Goetic slots, +1D Ranged) + Corpse Candles (+5D -> FEAR)
    const slothFid = "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth";
    const hkModel = cat.models.md_hellknight;
    const hkLoadout = buildStarterCatalogUnitLoadout(cat, hkModel, slothFid);
    const hkId = store.spawnUnit({
      side: "south",
      base: hkModel.base,
      silhouetteHeight: 2,
      modelId: hkModel.id,
      factionId: slothFid,
      loadout: hkLoadout,
    });
    const hkProf = store.findUnitProfile(hkId)!;
    const hkMetricsBefore = computeUnitWeregildAndStats({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      factionId: slothFid,
      profile: hkProf,
    });
    assert.equal(hkMetricsBefore.rangedDice, 1, "Sloth Witch Knight grants +1 DICE Ranged");
    assert.equal(hkMetricsBefore.costDucats, 100);
    assert.equal(
      hkMetricsBefore.keywords.includes("FEAR"),
      false,
      "Unpurchased Corpse Candles must NOT grant FEAR"
    );

    const hkGoetic = resolveUnitGoeticSlotsAndChoices({
      state: store.getState(),
      catalog: cat,
      factionId: slothFid,
      profile: hkProf,
    });
    assert.equal(hkGoetic.maxPurchasableSlots, 2, "Sloth Witch Knight grants 2 purchasable Goetic slots");

    // Purchase Corpse Candles (+5D) -> 105 Ducats & FEAR unlocked!
    hkLoadout.upgrades.push({ id: "ab_corpsecandles", name: "Corpse Candles" });
    store.updateUnitLoadout(hkId, { loadout: hkLoadout });
    const hkMetricsAfter = computeUnitWeregildAndStats({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      factionId: slothFid,
      profile: store.findUnitProfile(hkId)!,
    });
    assert.equal(hkMetricsAfter.costDucats, 105);
    assert.equal(hkMetricsAfter.keywords.includes("FEAR"), true);

    // Fix #3: Wrath Pit Locust swaps SHRAPNEL -> FIRE on Insectile Stingers and unlocks Hellfire Spit at 2+ Sin
    const wrathFid = "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath";
    const locModel = cat.models.md_pitlocust;
    const locLoadout = buildStarterCatalogUnitLoadout(cat, locModel, wrathFid);
    locLoadout.upgrades.push({ id: "ab_hellfirespit", name: "Hellfire Spit" });
    const locId = store.spawnUnit({
      side: "south",
      base: locModel.base,
      silhouetteHeight: 1.75,
      modelId: locModel.id,
      factionId: wrathFid,
      loadout: locLoadout,
    });
    const locMetrics = computeUnitWeregildAndStats({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      factionId: wrathFid,
      profile: store.findUnitProfile(locId)!,
    });
    assert.equal(locMetrics.costDucats, 90 + 10);

    const locActs0Sin = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      locId
    );
    const spit0 = locActs0Sin.find((a) => a.sourceId === "ab_hellfirespit")!;
    assert.equal(spit0.enabled, false, "Hellfire Spit locked below 2 Sin");
    const stingers = locActs0Sin.find((a) => a.sourceId === "ab_insectilestingers")!;
    assert.equal(stingers.parsed.hasFire, true, "Wrath Pit Locust swaps SHRAPNEL for FIRE");
    assert.equal(stingers.parsed.hasShrapnel, false);

    store.setUnitMarker(locId, "sin", 2);
    const spit2 = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      locId
    ).find((a) => a.sourceId === "ab_hellfirespit")!;
    assert.equal(spit2.enabled, true, "Hellfire Spit enabled at 2+ Sin");
  });

  it("4. computes Ophidian Rifle Unnatural Inversion (+2D in Cover + Long Range) and Fix #4 Court passives", () => {
    const store = new EngineStore(v1_0Ruleset);
    const envyFid = "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy";
    const prideFid = "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride";

    // Envy Hell Knight with Ophidian Rifle (30" range; >15" is Long Range) and 3 Sin (+1D Envious Fury)
    const hkId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2,
      modelId: "md_hellknight",
      factionId: envyFid,
      x: 20,
      y: 6,
      z: 0,
      initialMarkers: { sin: 3 },
      loadout: {
        equipment: [{ id: "eq_ophidianrifle", name: "Ophidian Rifle", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Pride target 20" away (Long Range!) Dug In (Cover!) wearing Glorious Light (-1D to attacks targeting bearer)
    const tgtId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      modelId: "md_sorcerer",
      factionId: prideFid,
      x: 20,
      y: 28,
      z: 0,
      loadout: {
        equipment: [{ id: "eq_gloriouslight", name: "Glorious Light", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    store.toggleUnitFlag(tgtId, "dug_in");

    const ophAction = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      hkId
    ).find((a) => a.isOphidianRifle)!;

    const preview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: hkId,
      action: ophAction,
      targetUnitId: tgtId,
    })!;

    assert.equal(preview.legality.legal, true);
    assert.equal(preview.legality.isLongRange, true);
    assert.equal(preview.cover.hasCover, true);
    // Hell Knight Ranged Stat (0) + Ophidian Cover (+1) + Ophidian Long Range (+1) + Envy 3+ Sin (+1) + Glorious Light (-1) = +2 DICE!
    assert.equal(preview.totalActionDiceMod, 2);

    // Fix #4: Yoke Fiend Muzzle (+1D Ranged) vs Glory Lost (+1D Melee at 3+ Yoke Sin) vs Slothful (+1D vs Activated)
    const slothFid = "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth";
    const yoke1 = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      modelId: "md_yokefiend",
      factionId: slothFid,
      x: 10,
      y: 10,
      z: 0,
      initialMarkers: { sin: 3 },
      loadout: {
        equipment: [
          { id: "eq_pistol", name: "Pistol", count: 1 },
          { id: "eq_swordaxe", name: "Sword/Axe", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const enemyNear = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 10,
      y: 11.4,
      z: 0,
    });
    store.toggleUnitFlag(enemyNear, "activated");

    const yokeActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      yoke1
    );
    const swordAct = yokeActions.find((a) => a.sourceId === "eq_sword")!;
    const yokeMeleePrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: yoke1,
      action: swordAct,
      targetUnitId: enemyNear,
    })!;
    // Yoke Melee (+1) + Glory Lost 3+ Yoke Sin (+1) + Slothful unmuzzled vs Activated (+1) = +3 DICE!
    assert.equal(yokeMeleePrev.totalActionDiceMod, 3);
  });

  it("5. enforces Fix #6 (PISTOL in Fight/Free Strike uses Ranged stat & ignores FEAR; Flail Off-Hand drops +1D)", () => {
    const store = new EngineStore(v1_0Ruleset);
    const shooterId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 15,
      y: 15,
      z: 0,
      stats: { rangedDice: 2, meleeDice: -1, armour: 0 },
      loadout: {
        equipment: [
          { id: "eq_pistol", name: "Pistol", count: 1 },
          { id: "eq_flail", name: "Flail/Scourge", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const fearEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2,
      x: 15,
      y: 16.5,
      z: 0,
      keywords: ["FEAR"],
    });

    store.startUnitActivation({
      unitId: shooterId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });

    const fightActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      shooterId
    );
    const pistolShotInFight = fightActions.find(
      (a) => a.actionKey.startsWith("fight:pistol:")
    )!;
    const pistolClubInFight = fightActions.find(
      (a) => a.actionKey.startsWith("fight:melee:eq_pistol")
    )!;

    const shotPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: pistolShotInFight,
      targetUnitId: fearEnemyId,
    })!;
    assert.equal(shotPrev.legality.legal, true);
    // Uses Ranged (+2) and suffers NO FEAR penalty!
    assert.equal(shotPrev.totalActionDiceMod, 2);

    const clubPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: pistolClubInFight,
      targetUnitId: fearEnemyId,
    })!;
    // Uses Melee (-1) AND suffers FEAR (-1) = -2 DICE!
    assert.equal(clubPrev.totalActionDiceMod, -2);

    // Resolve Primary Pistol Shot, then check Off-Hand Flail loses its Unwieldy +1 DICE!
    const plan1 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: pistolShotInFight,
      targetUnitId: fearEnemyId,
      manualActionDice: [4, 4, 2, 1],
      perTargetDecisions: { [fearEnemyId]: { manualInjuryDice: [2, 2] } },
    });
    store.commitCombatSubAttack({
      attackerId: shooterId,
      actionMode: "fight",
      weaponSlotKey: pistolShotInFight.slotKey,
      unitDeltas: plan1.unitDeltas,
      combatLogEntry: plan1.combatLogEntry,
    });

    const offHandFlail = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      shooterId
    ).find((a) => a.sourceId === "eq_flail" && a.enabled)!;
    assert.equal(offHandFlail.isOffHand, true);
    assert.equal(
      offHandFlail.parsed.actionDiceMod,
      0,
      "Flail Unwieldy drops +1 DICE when used Off-Hand"
    );
  });

  it("6. enforces Fix #7 (FUMBLE self-BLAST overriding SCATTER) & Fix #8 (3-Sin Burning Inferno target-only IGNORE ARMOUR + BLAST deduplication)", () => {
    const store = new EngineStore(v1_0Ruleset);
    const sorcId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      x: 20,
      y: 10,
      z: 0,
      initialMarkers: { sin: 6 },
      loadout: {
        equipment: [
          {
            id: "eq_demonicauragrenade",
            name: "Demonic Aura Grenade",
            count: 1,
          },
        ],
        abilities: [],
        upgrades: [{ id: "up_goetic_burninginferno", name: "Burning Inferno" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Primary target (Pit Locust: -2 non-IMPERVIOUS profile armour) at (20, 22)
    const primaryEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.75,
      modelId: "md_pitlocust",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      x: 20,
      y: 22,
      z: 0,
    });
    // Secondary enemy within 3" blast (also Pit Locust: -2 profile armour) at (22.2, 22)
    const secondaryEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.75,
      modelId: "md_pitlocust",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      x: 22.2,
      y: 22,
      z: 0,
    });
    // Friendly model #1: BOTH inside 3" blast AND within 1" of primaryEnemy -> MUST BE HIT ONLY ONCE (Fix #8)!
    const friendlyBothId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 20.4,
      z: 0,
    });
    // Friendly model #2: OUTSIDE 3" blast of primaryEnemy (>3" away from (20,22)), but within 1" of secondaryEnemy!
    const friendlyChainId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 23.9,
      y: 22,
      z: 0,
    });

    const inferno3 = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      sorcId
    ).find((a) => a.actionKey === "spell:up_goetic_burninginferno:3")!;

    const hitPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: sorcId,
      action: inferno3,
      targetUnitId: primaryEnemyId,
      manualRedirectDie: 5, // 4-6 keeps primaryEnemyId (deterministic vs friendlyBothId within 1")
      manualActionDice: [4, 4], // keptSum = 8 -> SUCCESS
      perTargetDecisions: {
        [primaryEnemyId]: { manualInjuryDice: [4, 4] },
        [secondaryEnemyId]: { manualInjuryDice: [4, 4] },
        [friendlyBothId]: { manualInjuryDice: [2, 2] },
        [friendlyChainId]: { manualInjuryDice: [2, 2] },
      },
    });

    // Verify deduplication: 4 unique models hit (primary, secondary, friendlyBoth once, friendlyChain via 1" melee chain!)
    assert.equal(hitPlan.targetInjuries.length, 4);
    const uniqueHitIds = new Set(
      hitPlan.targetInjuries.map((t) => t.targetProfile.id)
    );
    assert.equal(uniqueHitIds.size, 4);
    assert.equal(
      hitPlan.targetInjuries.find((t) => t.targetProfile.id === friendlyChainId)
        ?.isMeleeChainSplash,
      true
    );

    // Fix #8: Primary Pit Locust (-2 non-IMPERVIOUS armour) got 3-Sin IGNORE ARMOUR -> netFlatMod === 0!
    // Secondary Pit Locust (-2 non-IMPERVIOUS armour) only got ARMOUR PIERCING -> netFlatMod === -1!
    const primInj = hitPlan.targetInjuries.find(
      (t) => t.targetProfile.id === primaryEnemyId
    )!.injury;
    const secInj = hitPlan.targetInjuries.find(
      (t) => t.targetProfile.id === secondaryEnemyId
    )!.injury;
    assert.equal(primInj.netFlatMod, 0, "3-Sin Burning Inferno applies IGNORE ARMOUR to primary target");
    assert.equal(secInj.netFlatMod, -1, "Secondary blast target only gets ARMOUR PIERCING, not IGNORE ARMOUR");

    // Fix #7: FUMBLE (1, 1 = 2) on Demonic Aura Grenade (BLAST 3", FUMBLE, SCATTER) centers blast on attacker (20, 10) overriding SCATTER!
    const allyNextToAttacker = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 21.8,
      y: 10,
      z: 0,
    });
    // Move attacker within 8" range of friendlyBoth's opponent or spawn a close enemy at (20, 16)
    const closeEnemyId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 16,
      z: 0,
    });
    const dagAction = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      sorcId,
      { ignoreActivationLocks: true }
    ).find((a) => a.isDemonicAuraGrenade)!;

    const fumblePlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: sorcId,
      action: dagAction,
      targetUnitId: closeEnemyId,
      manualActionDice: [1, 1], // keptSum = 2 -> FUMBLE!
      scatterAngleDeg: 0,
    });
    assert.equal(fumblePlan.actionRoll?.outcome, "FUMBLE");
    assert.equal(fumblePlan.blastOutcome?.scatterApplied, false, "FUMBLE overrides SCATTER");
    assert.equal(fumblePlan.blastOutcome?.blastCenter?.x, 20);
    assert.equal(fumblePlan.blastOutcome?.blastCenter?.y, 10);
    const fumbledHitIds = fumblePlan.targetInjuries.map(
      (t) => t.targetProfile.id
    );
    assert.ok(fumbledHitIds.includes(sorcId), "Attacker is hit by own fumbled BLAST");
    assert.ok(
      fumbledHitIds.includes(allyNextToAttacker),
      "Nearby model within 3\" of attacker is splashed by fumbled BLAST"
    );
    assert.ok(!fumbledHitIds.includes(closeEnemyId), "Original target 6\" away is untouched");
  });

  it("7. enforces Fix #9 (4D6 DEADLY+Bloodbath, Bloodbath + extra Blood dice, -3 cap after summing, IMPERVIOUS vs profile armour)", () => {
    // 4D6 keepCount when DEADLY + Bloodbath combine
    assert.equal(
      getInjuryKeepCount({
        isBloodbath: true,
        isDeadly: true,
        isTortureInstrument: false,
      }),
      4
    );

    const store = new EngineStore(v1_0Ruleset);
    const slothFid = "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth";

    // Desecrated Saint (-3 profile armour, NOT IMPERVIOUS) vs Hell Knight (-2 Infernal Iron Armour, IMPERVIOUS)
    const saintId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 60 },
      silhouetteHeight: 3,
      modelId: "md_desecratedsaint",
      factionId: slothFid,
    });
    const hkId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2,
      modelId: "md_hellknight",
      factionId: slothFid,
      loadout: buildStarterCatalogUnitLoadout(
        v1_0Ruleset.catalog,
        v1_0Ruleset.catalog.models.md_hellknight,
        slothFid
      ),
    });

    const saintSplit = resolveDefenderArmourSplit(
      store.getState(),
      v1_0Ruleset,
      store.findUnitProfile(saintId)!
    );
    assert.equal(saintSplit.nonImperviousArmourMod, -3);
    assert.equal(saintSplit.imperviousArmourMod, 0);

    const hkSplit = resolveDefenderArmourSplit(
      store.getState(),
      v1_0Ruleset,
      store.findUnitProfile(hkId)!
    );
    assert.equal(hkSplit.nonImperviousArmourMod, 0);
    assert.equal(hkSplit.imperviousArmourMod, -2);

    // Against IGNORE ARMOUR: Saint drops to 0, while Hell Knight stays -2 (and becomes -1 vs IGNORE ARMOUR + ARMOUR PIERCING)!
    assert.equal(
      computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        ...saintSplit,
        ignoreArmour: true,
        armourPiercingCount: 0,
        weaponFlatMod: 0,
      }).netFlatMod,
      0
    );
    assert.equal(
      computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        ...hkSplit,
        ignoreArmour: true,
        armourPiercingCount: 0,
        weaponFlatMod: 0,
      }).netFlatMod,
      -2
    );
    assert.equal(
      computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        ...hkSplit,
        ignoreArmour: true,
        armourPiercingCount: 1,
        weaponFlatMod: 0,
      }).netFlatMod,
      -1
    );

    // Sum ALL + and - modifiers FIRST before capping negative total at -3:
    // -4 total armour + +2 Headtaker = -2 (NOT -3 + 2 = -1), whereas -3 armour + -2 Serpent Moon = -5 -> capped at -3!
    assert.equal(
      computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        nonImperviousArmourMod: -4,
        imperviousArmourMod: 0,
        ignoreArmour: false,
        armourPiercingCount: 0,
        weaponFlatMod: 2,
      }).netFlatMod,
      -2
    );
    assert.equal(
      computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        nonImperviousArmourMod: -3,
        imperviousArmourMod: 0,
        ignoreArmour: false,
        armourPiercingCount: 0,
        weaponFlatMod: 0,
        defenderReactionFlatMod: -2,
      }).netFlatMod,
      -3
    );

    // Bloodbath (3 Blood vs Down) + 2 remaining extra Blood Markers (+2 INJURY DICE -> 5D6 keep 3, spending all 5 Blood!)
    store.setUnitMarker(saintId, "blood", 5);
    store.toggleUnitFlag(saintId, "down");
    store.moveUnit(saintId, 10, 11.8);

    const attackerId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 10,
      y: 10,
      z: 0,
      stats: { meleeDice: 2, rangedDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_trenchclub", name: "Trench Club", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const clubAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      attackerId,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_trenchclub")!;

    const bbPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId,
      action: clubAct,
      targetUnitId: saintId,
      manualActionDice: [5, 5, 1, 1],
      perTargetDecisions: {
        [saintId]: {
          useBloodbath: true,
          extraBloodDiceSpent: 2,
          // Melee vs Down (+1) + 2 extra Blood (+2) = +3 INJURY DICE on 3D6 Bloodbath -> 6D6 keep 3!
          manualInjuryDice: [6, 5, 4, 2, 1, 1],
        },
      },
    });

    const saintInj = bbPlan.targetInjuries[0].injury;
    assert.equal(saintInj.keepCount, 3);
    assert.equal(saintInj.bloodSpentFromTarget, 5, "3 Bloodbath + 2 extra Blood = 5 spent");
    assert.equal(saintInj.keptSum, 15);
    assert.equal(saintInj.rawOutcome, "OUT_OF_ACTION");
    // Desecrated Saint has TOUGH: first Out of Action becomes Down and spends TOUGH!
    assert.equal(saintInj.finalOutcome, "DOWN");
    assert.equal(saintInj.spendsToughFlag, true);

    // Once TOUGH is spent, a second lethal hit takes the Desecrated Saint Out of Action!
    store.toggleUnitFlag(saintId, "tough_spent");
    const finishPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId,
      action: clubAct,
      targetUnitId: saintId,
      manualActionDice: [5, 5, 1, 1],
      perTargetDecisions: {
        [saintId]: {
          manualInjuryDice: [6, 6, 4],
        },
      },
    });
    assert.equal(finishPlan.targetInjuries[0].injury.finalOutcome, "OUT_OF_ACTION");
  });

  it("8. enforces Fix #10 (sequential AUTOMATIC/RELOAD commits & Mortal Suffering on Down), Perversion, Tormentor Pull & Fix #11 (Taedium restrictions)", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Base Court Praetor (DEMONIC, STRONG) with Machine Gun (AUTOMATIC 3, HEAVY, RELOAD) & Tormentor Chain
    const praetorId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.5,
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent",
      x: 20,
      y: 10,
      z: 0,
      loadout: {
        equipment: [
          { id: "eq_machinegun", name: "Machine Gun", count: 1 },
          { id: "eq_tormentorchain", name: "Tormentor Chain", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Opposing DEMONIC Court Sorcerer with 2 Sin (eligible for opponent Perversion Sin-stripping!)
    const enemySorcId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      x: 20,
      y: 18,
      z: 0,
      initialMarkers: { sin: 2 },
      loadout: {
        equipment: [{ id: "eq_swordaxe", name: "Sword/Axe", count: 1 }],
        abilities: [],
        upgrades: [{ id: "up_rainingblood", name: "Raining Blood" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    store.startUnitActivation({
      unitId: praetorId,
      moveAllowanceInches: 8,
      dashAllowanceInches: 8,
      isStartingDown: false,
    });

    const mgAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      praetorId
    ).find((a) => a.sourceId === "eq_machinegun")!;
    assert.equal(mgAct.subAttackCount, 3);

    // Sub-attack 1/3: roll Down (keptSum 7 on Injury) AND convert 1 Blood -> +1 Sin via Base Court Mortal Suffering!
    // Fix #10: Target MUST STILL BE PLACED DOWN, and Activation MUST NOT end on RELOAD until 3/3!
    const sub1 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: praetorId,
      action: mgAct,
      targetUnitId: enemySorcId,
      manualActionDice: [5, 4, 2, 1],
      subAttackIndex: 1,
      subAttackTotal: 3,
      perTargetDecisions: {
        [enemySorcId]: {
          manualInjuryDice: [4, 3], // 7 -> DOWN (+1 Blood)
          mortalSufferingSinConverted: 1,
        },
      },
    });
    assert.equal(sub1.endsAttackerActivationReason, null, "RELOAD waits until sub-attack 3/3");
    assert.equal(sub1.nextSubAttackRecommended, true);
    store.commitCombatSubAttack({
      attackerId: praetorId,
      actionMode: "shoot",
      weaponSlotKey: mgAct.slotKey,
      unitDeltas: sub1.unitDeltas,
      combatLogEntry: sub1.combatLogEntry,
    });

    assert.ok(
      store.getState().units[enemySorcId].flags.includes("down"),
      "Fix #10: Mortal Suffering on a Down result STILL places target Down!"
    );
    assert.equal(store.getState().units[enemySorcId].markers.blood ?? 0, 0);
    assert.equal(store.getState().units[praetorId].markers.sin ?? 0, 1);
    assert.ok(store.getState().activeActivation !== null, "Activation still open after 1/3");

    // Sub-attack 2/3: already Down -> Down result generates 2 Blood; opponent uses Perversion of God's Laws to strip 2 Sin!
    const sub2 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: praetorId,
      action: mgAct,
      targetUnitId: enemySorcId,
      manualActionDice: [5, 4, 2, 1],
      subAttackIndex: 2,
      subAttackTotal: 3,
      perTargetDecisions: {
        [enemySorcId]: {
          manualInjuryDice: [4, 3, 2], // +1 InjD (Target Down): 7 -> DOWN on already-Down target -> 2 Blood
          perversionSinStripped: 2,
        },
      },
    });
    store.commitCombatSubAttack({
      attackerId: praetorId,
      actionMode: "shoot",
      weaponSlotKey: mgAct.slotKey,
      unitDeltas: sub2.unitDeltas,
      combatLogEntry: sub2.combatLogEntry,
    });
    assert.equal(store.getState().units[enemySorcId].markers.sin ?? 0, 0, "Opponent stripped 2 Sin");
    assert.equal(store.getState().units[enemySorcId].markers.blood ?? 0, 0);

    // Sub-attack 3/3: completes sequence -> RELOAD immediately ends Praetor's Activation!
    const sub3 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: praetorId,
      action: mgAct,
      targetUnitId: enemySorcId,
      manualActionDice: [1, 2, 1, 1, 1], // Miss
      subAttackIndex: 3,
      subAttackTotal: 3,
    });
    assert.equal(sub3.endsAttackerActivationReason, "RELOAD completed");
    store.commitCombatSubAttack({
      attackerId: praetorId,
      actionMode: "shoot",
      weaponSlotKey: mgAct.slotKey,
      unitDeltas: sub3.unitDeltas,
      marksReloadEndAfterSequence: sub3.marksReloadEndAfterSequence,
      endsAttackerActivation: true,
      combatLogEntry: sub3.combatLogEntry,
    });
    assert.equal(store.getState().activeActivation, null, "Activation ended after 3/3 RELOAD");

    // Tormentor Chain: auto-Minor Hit (+1 Roll Blood + +1 SHRAPNEL Blood) + straight-line pull flush to attacker!
    const tcAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      praetorId,
      { ignoreActivationLocks: true }
    ).find((a) => a.isTormentorChain)!;
    const tcPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: praetorId,
      action: tcAct,
      targetUnitId: enemySorcId,
      manualActionDice: [5, 5, 2, 1, 1],
      perTargetDecisions: {
        [enemySorcId]: { tormentorPullInches: 12 },
      },
    });
    assert.equal(tcPlan.targetInjuries[0].injury.finalOutcome, "MINOR_HIT");
    assert.equal(tcPlan.targetInjuries[0].injury.finalBloodPlacedOnTarget, 2);
    assert.ok((tcPlan.targetInjuries[0].pulledTo?.movedInches ?? 0) > 5.0);

    // Fix #11: Taedium Operandi disabled during out-of-activation Free Strikes and on roll-less Raining Blood!
    store.commitCombatSubAttack({
      attackerId: praetorId,
      actionMode: "shoot",
      unitDeltas: tcPlan.unitDeltas,
      combatLogEntry: tcPlan.combatLogEntry,
    });
    const freeStrikeAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      enemySorcId,
      { freeStrikeOnly: true }
    )[0];
    const fsPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: enemySorcId,
      action: freeStrikeAct,
      targetUnitId: praetorId,
    })!;
    assert.equal(
      fsPrev.taediumEligible,
      false,
      "Fix #11: Taedium Operandi disabled during out-of-activation Free Strikes"
    );

    store.setUnitMarker(enemySorcId, "sin", 2);
    store.startUnitActivation({
      unitId: enemySorcId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const rainingAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      enemySorcId
    ).find((a) => a.isRainingBlood)!;
    const rainPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: enemySorcId,
      action: rainingAct,
      targetUnitId: praetorId,
    })!;
    assert.equal(
      rainPrev.taediumEligible,
      false,
      "Fix #11: Taedium Operandi never offered on roll-less Raining Blood"
    );
  });

  it("9. verifies blank boot state, Shooting-into-Melee 1D6 redirect/auto-fail, Oracle Beast Cloak once/turn, and Serpent Moon", () => {
    const store = new EngineStore(v1_0Ruleset);
    const boot = store.getState();
    assert.equal(boot.board.width, 48);
    assert.equal(boot.board.height, 48);
    assert.equal(Object.keys(boot.units).length, 0);
    assert.equal(boot.terrain.length, 0);
    assert.equal((boot.combatLog ?? []).length, 0);

    // Shooter at (20, 6) with Bolt-Action Rifle (24")
    const shooterId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 6,
      z: 0,
      stats: { rangedDice: 1, meleeDice: 0, armour: 0 },
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt-Action Rifle", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Enemy Hunter of the Left-Hand Path at (20, 18) with 4 Sin (innate Oracle Beast Cloak)
    const hunterModel = v1_0Ruleset.catalog.models.md_hunterofthelefthandpath;
    const enemyHunterId = store.spawnUnit({
      side: "north",
      base: hunterModel.base,
      silhouetteHeight: 1.5,
      modelId: hunterModel.id,
      factionId: "fc_courtofthesevenheadedserpent",
      x: 20,
      y: 18,
      z: 0,
      initialMarkers: { sin: 4 },
      loadout: buildStarterCatalogUnitLoadout(
        v1_0Ruleset.catalog,
        hunterModel,
        "fc_courtofthesevenheadedserpent"
      ),
    });

    // Friendly brawler engaged within 1" of enemyHunter at (22, 18), initially in clear LoS
    const allyEngagedId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 21.6,
      y: 18,
      z: 0,
    });

    const rifleAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      shooterId,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_boltactionrifle")!;

    // A) 1D6 = 2 -> redirects onto allyEngagedId!
    const redPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: rifleAct,
      targetUnitId: enemyHunterId,
      manualRedirectDie: 2,
      manualActionDice: [5, 4, 1],
      perTargetDecisions: { [allyEngagedId]: { manualInjuryDice: [2, 2] } },
    });
    assert.equal(redPlan.meleeRedirect?.redirectedToUnitId, allyEngagedId);
    assert.equal(redPlan.targetInjuries[0].targetProfile.id, allyEngagedId);

    // B) Place solid blocker wall hiding allyEngagedId while enemyHunter stays visible; 1D6 = 2 -> auto-FAILS!
    store.spawnTerrain({
      presetId: "blocker",
      points: [
        { x: 21.0, y: 12 },
        { x: 24.0, y: 12 },
        { x: 24.0, y: 16 },
        { x: 21.0, y: 16 },
      ],
    });
    const autoFailPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: rifleAct,
      targetUnitId: enemyHunterId,
      manualRedirectDie: 2,
    });
    assert.equal(autoFailPlan.meleeRedirect?.autoFailed, true);
    assert.equal(autoFailPlan.actionRoll, null);
    assert.equal(autoFailPlan.targetInjuries.length, 0);

    // C) 1D6 = 5 -> hits enemyHunter; Hunter spends 3 Sin on Oracle Beast Cloak (once/Turn) -> No Effect!
    const cloakPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: rifleAct,
      targetUnitId: enemyHunterId,
      manualRedirectDie: 5,
      manualActionDice: [5, 4, 1],
      perTargetDecisions: {
        [enemyHunterId]: {
          manualInjuryDice: [6, 6],
          oracleBeastCloakUsed: true,
        },
      },
    });
    assert.equal(cloakPlan.targetInjuries[0].injury.finalOutcome, "NO_EFFECT");
    store.commitCombatSubAttack({
      attackerId: shooterId,
      actionMode: "shoot",
      unitDeltas: cloakPlan.unitDeltas,
      combatLogEntry: cloakPlan.combatLogEntry,
    });
    assert.equal(
      store.getState().units[enemyHunterId].oracleCloakUsedTurn,
      store.getState().turn
    );

    // Verify Oracle Beast Cloak is locked for the rest of Turn 1 even after topping up Sin!
    store.setUnitMarker(enemyHunterId, "sin", 4);
    const postCloakPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: rifleAct,
      targetUnitId: enemyHunterId,
    })!;
    assert.equal(
      postCloakPrev.targetDefense?.oracleBeastCloakAvailable,
      false,
      "Oracle Beast Cloak is strictly once per Turn"
    );
  });

  it("10. enforces Taedium Operandi (+0 DICE, +2/+1 Sin before Injury -> Blood Magic chaining), unit-level faction isolation (Base Court vs Sloth vs other 6 Sins), standalone Sloth Witch Knight +1D Ranged, and Shoot arming / AUTOMATIC mid-sequence sanity", () => {
    const store = new EngineStore(v1_0Ruleset);
    const cat = v1_0Ruleset.catalog;
    const slothFid = COURT_SIN_FACTION_IDS.sloth;

    // Confirm blank board with NO roster-level faction set
    assert.equal(store.getState().rosters.south.faction, undefined);

    // Spawn standalone Sloth Hell Knight on blank board at 0 Sin with Ophidian Rifle
    const hkModel = cat.models.md_hellknight;
    const hkLoadout = buildStarterCatalogUnitLoadout(cat, hkModel, slothFid);
    hkLoadout.equipment.push({
      id: "eq_ophidianrifle",
      name: "Ophidian Rifle",
      count: 1,
    });
    const slothHkId = store.spawnUnit({
      side: "south",
      base: hkModel.base,
      silhouetteHeight: 2.0,
      modelId: hkModel.id,
      factionId: slothFid,
      x: 20,
      y: 6,
      z: 0,
      loadout: hkLoadout,
    });

    // Enemy target at y = 26 (Long Range > 15" of 30" Ophidian Rifle) behind a 1" parapet (Cover)
    store.spawnTerrain({
      presetId: "low_wall",
      points: [
        { x: 16, y: 24.5 },
        { x: 24, y: 24.5 },
        { x: 24, y: 25.2 },
        { x: 16, y: 25.2 },
      ],
    });
    const enemyId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 26,
      z: 0,
    });

    store.startUnitActivation({
      unitId: slothHkId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });

    // Sanity check #3: Arming combat targeting (clicking Shoot/Fight/Spell) NEVER marks shootUsed/fightUsed/spellsCastIds
    const ophidianAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      slothHkId
    ).find((a) => a.isOphidianRifle)!;
    store.setCombatTargeting({
      attackerId: slothHkId,
      actionMode: "shoot",
      actionKey: ophidianAct.actionKey,
      lockedTargetUnitId: enemyId,
      subAttackIndex: 1,
      subAttackTotal: 1,
    });
    assert.equal(store.getState().activeActivation?.shootUsed, false);
    assert.equal(store.getState().activeActivation?.fightUsed, false);
    assert.equal(store.getState().activeActivation?.spellsCastIds.length, 0);

    // Baseline Sloth Hell Knight Ophidian shot in Cover + Long Range:
    // Witch Knight (+1D Ranged) + Ophidian Cover (+1D) + Ophidian Long Range (+1D) = +3 DICE (96% Hit / 20% Crit)
    const basePrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: slothHkId,
      action: ophidianAct,
      targetUnitId: enemyId,
    })!;
    assert.equal(
      basePrev.totalActionDiceMod,
      3,
      "Standalone Sloth Hell Knight gets +1D Witch Knight + +2D Ophidian = +3D"
    );
    assert.equal(formatOddsPercent(basePrev.odds!.action.hitProb), "96%");
    assert.equal(formatOddsPercent(basePrev.odds!.action.critProb), "20%");
    assert.equal(basePrev.isRisky, false);
    assert.equal(basePrev.taediumEligible, true);
    assert.equal(basePrev.taediumSinGain, 2, "ELITE Hell Knight gains +2 Sin");
    assert.equal(
      basePrev.mortalSufferingAvailable,
      false,
      "Sloth NEVER enables Base Court Mortal Suffering"
    );
    assert.equal(
      basePrev.bloodMagicAvailable,
      false,
      "At 0 Sin without Taedium, Blood Magic cannot yet be afforded"
    );

    // Toggling Taedium ON: adds +0 DICE (still +3D!), sets isRisky = true, and unlocks Blood Magic via +2 pre-Injury Sin!
    const taediumPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: slothHkId,
      action: ophidianAct,
      targetUnitId: enemyId,
      toggles: { useTaediumRisky: true, useBloodMagic: true },
    })!;
    assert.equal(
      taediumPrev.totalActionDiceMod,
      3,
      "Taedium Operandi adds +0 DICE (must NOT add +1D)"
    );
    assert.equal(taediumPrev.isRisky, true);
    assert.equal(
      taediumPrev.bloodMagicAvailable,
      true,
      "Taedium +2 Sin at Success Roll step unlocks Blood Magic before Injury Rolls"
    );
    assert.equal(taediumPrev.targetDefense?.baseInjuryDiceMod, 1);

    // Execute attack from 0 Sin with Taedium (+2 Sin) + Blood Magic (-1 Sin) -> net 1 Sin remaining!
    const execPlan = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: slothHkId,
      action: ophidianAct,
      targetUnitId: enemyId,
      toggles: { useTaediumRisky: true, useBloodMagic: true },
      manualActionDice: [5, 4, 3, 2, 1], // Hit (9)
      perTargetDecisions: {
        [enemyId]: { manualInjuryDice: [4, 3, 1] }, // 3D6 keep 2 (+1 InjD from Blood Magic) = 7 -> Down
      },
    });
    assert.equal(execPlan.targetInjuries[0].injury.totalInjuryDiceMod, 1);
    store.commitCombatSubAttack({
      attackerId: slothHkId,
      actionMode: "shoot",
      weaponSlotKey: ophidianAct.slotKey,
      isHeavyWeapon: true,
      unitDeltas: execPlan.unitDeltas,
      consumesTaediumRisky: execPlan.consumesTaediumRisky,
      combatLogEntry: execPlan.combatLogEntry,
    });
    assert.equal(
      store.getState().units[slothHkId].markers.sin,
      1,
      "0 Sin + 2 (Taedium) - 1 (Blood Magic) = 1 Sin on Hell Knight"
    );
    assert.equal(store.getState().activeActivation?.shootUsed, true);

    // Shared once-per-Activation lock: both ActivationBar economy AND Combat preview lock out a 2nd Taedium
    const econAfter = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      slothHkId
    )!;
    assert.equal(econAfter.taediumStatus.enabled, false);
    assert.equal(econAfter.shootStatus.enabled, false);

    // Non-ELITE Sloth Yoke Fiend: Taedium grants +1 Sin and +0 DICE
    const yokeModel = cat.models.md_yokefiend;
    const slothYokeId = store.spawnUnit({
      side: "south",
      base: yokeModel.base,
      silhouetteHeight: 1.5,
      modelId: yokeModel.id,
      factionId: slothFid,
      x: 16,
      y: 25,
      z: 0,
      loadout: {
        equipment: [{ id: "eq_pistol", name: "Pistol", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    store.startUnitActivation({
      unitId: slothYokeId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const yokePistol = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      slothYokeId
    ).find((a) => a.actionMode === "shoot")!;
    const yokePrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: slothYokeId,
      action: yokePistol,
      targetUnitId: enemyId,
      toggles: { useTaediumRisky: true },
    })!;
    assert.equal(yokePrev.taediumEligible, true);
    assert.equal(yokePrev.taediumSinGain, 1);
    assert.equal(yokePrev.totalActionDiceMod, 0, "Non-ELITE Taedium also adds +0 DICE");
    assert.equal(yokePrev.mortalSufferingAvailable, false);

    // Unit-level faction isolation on the SAME side:
    // A) Base Court (`fc_courtofthesevenheadedserpent`) enables Mortal Suffering and NEVER shows Taedium (even with Sloth units on board!)
    const baseHkId = store.spawnUnit({
      side: "south",
      base: hkModel.base,
      silhouetteHeight: 2.0,
      modelId: hkModel.id,
      factionId: COURT_BASE_FACTION_ID,
      x: 24,
      y: 20,
      z: 0,
      loadout: {
        equipment: [{ id: "eq_arquebus", name: "Arquebus", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    store.startUnitActivation({
      unitId: baseHkId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const baseArq = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      baseHkId
    ).find((a) => a.actionMode === "shoot")!;
    const baseCourtPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: baseHkId,
      action: baseArq,
      targetUnitId: enemyId,
    })!;
    assert.equal(baseCourtPrev.mortalSufferingAvailable, true);
    assert.equal(baseCourtPrev.taediumEligible, false);
    assert.equal(
      evaluateActivationEconomy(store.getState(), v1_0Ruleset, baseHkId)!
        .taediumStatus.visible,
      false
    );

    // B) All other 6 Deadly Sin variants disable BOTH Mortal Suffering AND Taedium
    for (const sin of [
      "pride",
      "lust",
      "wrath",
      "envy",
      "gluttony",
      "greed",
    ] as const) {
      store.updateUnitLoadout(baseHkId, {
        factionId: COURT_SIN_FACTION_IDS[sin],
      });
      const sinPrev = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: baseHkId,
        action: baseArq,
        targetUnitId: enemyId,
      })!;
      assert.equal(
        sinPrev.mortalSufferingAvailable,
        false,
        `${sin} must disable Mortal Suffering`
      );
      assert.equal(
        sinPrev.taediumEligible,
        false,
        `${sin} must disable Taedium Operandi`
      );
    }

    // C) AUTOMATIC (X) mid-sequence sanity: sub-attack 2/2 stays enabled after sub-attack 1/2 sets shootUsed = true
    const autoShooterId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 20,
      y: 20,
      z: 0,
      stats: { rangedDice: 1, meleeDice: 0, armour: 0 },
      loadout: {
        equipment: [
          { id: "eq_automaticpistol", name: "Automatic Pistol", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    store.startUnitActivation({
      unitId: autoShooterId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    const autoAct1 = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      autoShooterId
    ).find((a) => a.sourceId === "eq_automaticpistol")!;
    assert.equal(autoAct1.subAttackCount, 2);
    const burst1 = executeCombatSubAttack({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: autoShooterId,
      action: autoAct1,
      targetUnitId: enemyId,
      manualActionDice: [2, 1, 1],
      subAttackIndex: 1,
      subAttackTotal: 2,
    });
    store.commitCombatSubAttack({
      attackerId: autoShooterId,
      actionMode: "shoot",
      weaponSlotKey: autoAct1.slotKey,
      isAssaultWeapon: true,
      subAttackIndex: 1,
      unitDeltas: burst1.unitDeltas,
      combatLogEntry: burst1.combatLogEntry,
    });
    const autoActMid = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      autoShooterId,
      { activeSequenceActionKey: autoAct1.actionKey }
    ).find((a) => a.actionKey === autoAct1.actionKey)!;
    assert.equal(
      autoActMid.enabled,
      true,
      "AUTOMATIC sub-attack 2/2 must remain enabled mid-sequence"
    );
    const autoActAfterClosed = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      autoShooterId
    ).find((a) => a.actionKey === autoAct1.actionKey)!;
    assert.equal(autoActAfterClosed.enabled, false);

    // D) Trench Companion Sloth warband import infers Sloth subfaction (not Base Court) and grants Witch Knight +1D Ranged
    const parsedSloth = parseTrenchCompanionWarband(
      JSON.stringify({
        "warband-name": "Cabal of the Drowsy Serpent",
        models: [
          {
            "model-id": "md_sorcerer",
            "model-name": "Sorcerer",
            "stat-move": '6"/Flying',
            "stat-ranged": "+1",
            "stat-melee": "+1",
            "stat-armour": "0",
            equipment: [{ "equipment-id": "eq_shroudofbalak", "equipment-name": "Shroud of Balak" }],
            upgrades: [{ "upgrade-id": "up_goetic_sloth_charmofacedia", "upgrade-name": "Charm of Acedia" }],
          },
          {
            "model-id": "md_hellknight",
            "model-name": "Hell Knight",
            "stat-move": '6"/Infantry',
            "stat-ranged": "0",
            "stat-melee": "+2",
            "stat-armour": "-2",
            equipment: [{ "equipment-id": "eq_ophidianrifle", "equipment-name": "Ophidian Rifle" }],
          },
        ],
      }),
      v1_0Ruleset
    );
    assert.equal(parsedSloth.ok, true);
    if (parsedSloth.ok) {
      assert.equal(parsedSloth.warband.inferredFactionId, slothFid);
      const importedHk = parsedSloth.warband.models.find(
        (m) => m.modelId === "md_hellknight"
      )!;
      assert.equal(importedHk.stats.rangedDice, 1);
    }
  });

  it("11. Decoupled Inspected Unit vs Acting/Attacking Unit & live target state preview sync", () => {
    const store = new EngineStore(v1_0Ruleset);
    const actorId = store.spawnUnit({
      side: "south",
      code: "I2",
      name: "Acting Trooper",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      x: 10,
      y: 10,
      z: 0,
      stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
          { id: "eq_sword", name: "Sword/Axe", count: 1 },
        ],
        upgrades: [],
        abilities: [],
        keywords: [],
        advancements: [],
        injuries: [],
      },
    });
    const targetId = store.spawnUnit({
      side: "north",
      code: "E1",
      name: "Enemy Target",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      x: 11.4,
      y: 10,
      z: 0,
      stats: { rangedDice: 0, meleeDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_trenchclub", name: "Trench Club", count: 1 }],
        upgrades: [],
        abilities: [],
        keywords: [],
        advancements: [],
        injuries: [],
      },
    });

    store.selectEntity({ kind: "unit", id: actorId }, { forceFocus: true });
    store.startUnitActivation({
      unitId: actorId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.setForcedMoveConfig({ active: true, mode: "push_pull" });

    const fightAct = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      actorId
    ).find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    store.setCombatTargeting({
      attackerId: actorId,
      actionMode: "fight",
      actionKey: fightAct.actionKey,
      lockedTargetUnitId: targetId,
      subAttackIndex: 1,
      subAttackTotal: 1,
    });

    const seqBefore = store.getSelectionFocusSeq();

    // Inspecting the target in the Right Sidebar must NOT cancel/hijack activeActivation, combatTargeting, or forcedMoveConfig!
    store.selectEntity({ kind: "unit", id: targetId }, { forceFocus: true });
    assert.deepEqual(store.getSelection(), { kind: "unit", id: targetId });
    assert.ok(store.getSelectionFocusSeq() > seqBefore);
    assert.equal(store.getState().activeActivation?.unitId, actorId);
    assert.equal(store.getCombatTargeting()?.attackerId, actorId);
    assert.equal(store.getCombatTargeting()?.lockedTargetUnitId, targetId);
    assert.equal(store.getForcedMoveConfig().active, true);

    // Clicking the badge for an already-selected unit with forceFocus increments focusSeq
    const seqMid = store.getSelectionFocusSeq();
    store.selectEntity({ kind: "unit", id: targetId }, { forceFocus: true });
    assert.equal(store.getSelectionFocusSeq(), seqMid + 1);

    // Live-editing target flags/markers/loadout while inspected immediately updates combat preview math
    const prevStanding = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: actorId,
      action: fightAct,
      targetUnitId: targetId,
    });
    assert.equal(prevStanding.targetDefense?.bloodbathAvailable, false);

    store.adjustUnitMarker(targetId, "blood", 3);
    store.toggleUnitFlag(targetId, "down");

    const prevDown3Blood = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: actorId,
      action: fightAct,
      targetUnitId: targetId,
    });
    assert.equal(prevDown3Blood.targetDefense?.bloodbathAvailable, true);
    assert.equal(prevDown3Blood.targetDefense?.bloodbathCost, 3);
    assert.ok(
      (prevDown3Blood.odds?.outOfActionProb ?? 0) >
        (prevStanding.odds?.outOfActionProb ?? 0),
      "Toggling Down on inspected target immediately increases Melee vs Down Injury odds"
    );
  });
});
