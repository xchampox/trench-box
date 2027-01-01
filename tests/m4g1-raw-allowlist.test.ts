import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { computeNetInjuryModifier } from "../src/engine/combat";
import { EngineStore } from "../src/engine/state";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
  UNSCRIPTED_DESCRIPTOR_BOOKKEEPING,
  UNSCRIPTED_LORE_QUIPS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildEnvironmentalTargetDefenseSpec,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  extractUnitCombatActions,
  extractUnitKnownSpells,
  getScenarioDescriptor,
  resolveCatalogAbility,
  resolveCatalogAdvancement,
  resolveCatalogEquipment,
  resolveDefenderArmourSplit,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveEquipmentDetails,
  resolveRuleEntryDetails,
  resolveUnitGoeticSlotsAndChoices,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";

describe("Milestone 4G-1: v1.1 RAW Math, Campaign Loadout Parity, TC Aliases & 3-Set Allowlist", () => {
  it("1. fixes innate -2 Armour double-dip on Pit Locust & Anointed Heavy Infantry while preserving Body of Gold, Infernal Iron, and Damascus Armour", () => {
    const store = new EngineStore(v1_0Ruleset);

    const pitLocustId = store.spawnUnit({
      side: "north",
      code: "PL",
      name: "Pit Locust",
      modelId: "md_pitlocust",
      factionId: "fc_courtofthesevenheadedserpent",
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.7,
      move: 8,
      fly: true,
      x: 16,
      y: 12,
      stats: { meleeDice: 2, rangedDice: 0, armour: -2 },
      loadout: {
        equipment: [
          { id: "eq_reinforcedarmour", name: "Reinforced Armour" },
          { id: "eq_unarmed_nopenalty", name: "Unarmed" },
        ],
        abilities: [{ id: "ab_insectilestingers", name: "Insectile Stingers" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
      },
    });

    const anointedId = store.spawnUnit({
      side: "north",
      code: "AH",
      name: "Anointed Heavy Infantry",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.65,
      move: 6,
      fly: false,
      x: 18,
      y: 12,
      stats: { meleeDice: 1, rangedDice: 1, armour: -2 },
      loadout: {
        equipment: [
          { id: "eq_reinforcedarmour", name: "Reinforced Armour" },
          { id: "eq_infernalbrand", name: "Infernal Brand" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [
          { id: "kw_heretic", name: "HERETIC" },
          { id: "kw_strong", name: "STRONG" },
        ],
      },
    });

    const bodyOfGoldId = store.spawnUnit({
      side: "north",
      code: "BG",
      name: "Greed Praetor",
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.3,
      move: 8,
      fly: true,
      x: 20,
      y: 12,
      stats: { meleeDice: 3, rangedDice: 3, armour: -3 },
      loadout: {
        equipment: [
          { id: "eq_reinforcedarmour", name: "Reinforced Armour" },
          { id: "eq_trenchshield", name: "Trench Shield" },
        ],
        abilities: [],
        upgrades: [{ id: "up_goetic_greed_bodyofgold", name: "Body of Gold" }],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });

    const hellKnightId = store.spawnUnit({
      side: "north",
      code: "HK",
      name: "Hell Knight",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      move: 6,
      fly: false,
      x: 22,
      y: 12,
      stats: { meleeDice: 2, rangedDice: 0, armour: -2 },
      loadout: {
        equipment: [{ id: "eq_infernalironarmour", name: "Infernal Iron Armour" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
      },
    });

    const damascusId = store.spawnUnit({
      side: "north",
      code: "DM",
      name: "Yuzbasi Captain",
      modelId: "md_yuzbasicaptain",
      factionId: "fc_ironsultanate",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 24,
      y: 12,
      stats: { meleeDice: 2, rangedDice: 2, armour: -3 },
      loadout: {
        equipment: [
          { id: "eq_damascusarmour", name: "Damascus Armour" },
          { id: "eq_trenchshield", name: "Trench Shield" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });

    const state = store.getState();

    const checkArmourTriplet = (
      unitId: string,
      expectedNormal: number,
      expectedAp: number,
      expectedIgnore: number,
      label: string
    ) => {
      const prof = store.findUnitProfile(unitId)!;
      const split = resolveDefenderArmourSplit(state, v1_0Ruleset, prof);
      const norm = computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        nonImperviousArmourMod: split.nonImperviousArmourMod,
        imperviousArmourMod: split.imperviousArmourMod,
        ignoreArmour: false,
        armourPiercingCount: 0,
        weaponFlatMod: 0,
      }).netFlatMod;
      const ap = computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        nonImperviousArmourMod: split.nonImperviousArmourMod,
        imperviousArmourMod: split.imperviousArmourMod,
        ignoreArmour: false,
        armourPiercingCount: 1,
        weaponFlatMod: 0,
      }).netFlatMod;
      const ign = computeNetInjuryModifier({
        rulesetDice: v1_0Ruleset.dice,
        nonImperviousArmourMod: split.nonImperviousArmourMod,
        imperviousArmourMod: split.imperviousArmourMod,
        ignoreArmour: true,
        armourPiercingCount: 0,
        weaponFlatMod: 0,
      }).netFlatMod;
      assert.deepEqual(
        [norm, ap, ign],
        [expectedNormal, expectedAp, expectedIgnore],
        `${label}: expected (${expectedNormal} / ${expectedAp} AP / ${expectedIgnore} Ignore)`
      );
    };

    checkArmourTriplet(pitLocustId, -2, -1, 0, "Pit Locust (-2 innate Reinforced Armour)");
    checkArmourTriplet(anointedId, -2, -1, 0, "Anointed Heavy Infantry (-2 innate Reinforced Armour)");
    checkArmourTriplet(bodyOfGoldId, -3, -2, 0, "Body of Gold + Reinforced Armour + Trench Shield");
    checkArmourTriplet(hellKnightId, -2, -1, -2, "Hell Knight Infernal Iron Armour");
    checkArmourTriplet(damascusId, -3, -2, -2, "Damascus Armour + Trench Shield");

    // Pit Locust ignores synthetic eq_unarmed_nopenalty in both loadout validation and combat actions
    const locProfile = store.findUnitProfile(pitLocustId)!;
    const locVal = validateUnitLoadout({
      state,
      catalog: v1_0Ruleset.catalog,
      factionId: "fc_courtofthesevenheadedserpent",
      profile: locProfile,
    });
    assert.equal(locVal.valid, true, `Pit Locust innate Reinforced Armour + synthetic Unarmed must validate: ${locVal.violations.join("; ")}`);
    const locActions = extractUnitCombatActions(state, v1_0Ruleset, pitLocustId, { ignoreActivationLocks: true });
    assert.equal(
      locActions.some((a) => a.sourceId === "eq_unarmed_nopenalty"),
      false,
      "Synthetic eq_unarmed_nopenalty must be ignored on Pit Locust"
    );
  });

  it("2. enforces War Wolf Loping Dash +1D, Heavy Flamethrower split-target AUTOMATIC 2, and Entropy's Arrow 2 Sin + Slavemaster 1 Sin", () => {
    const store = new EngineStore(v1_0Ruleset);

    // A) War Wolf Loping Dash = +1D (v1.1 Heretic Compendium p. 13)
    const wolfId = store.spawnUnit({
      side: "south",
      code: "WW",
      name: "War Wolf",
      modelId: "md_warwolfassaultbeast",
      factionId: "fc_hereticlegion",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.4,
      move: 8,
      fly: false,
      x: 10,
      y: 10,
      stats: { meleeDice: 2, rangedDice: null, armour: -3 },
      loadout: {
        equipment: [
          { id: "eq_chainsawmouth", name: "Chainsaw Mouth" },
          { id: "eq_shreddingclaws", name: "Shredding Claws" },
        ],
        abilities: [{ id: "ab_lopingdash", name: "Loping Dash" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const dashMods = computeDashRollModifiers(store.getState(), v1_0Ruleset, wolfId);
    assert.equal(dashMods.diceMod, 1, "War Wolf Loping Dash must grant +1D (not +2D)");
    assert.ok(dashMods.badges.some((b) => b.includes("+1D")), "Loping Dash badge must read +1D");

    // B) Heavy Flamethrower AUTOMATIC 2 is NOT Focused Fire (only Automatic Rifle locks same target)
    const flamerUnitId = store.spawnUnit({
      side: "south",
      code: "HF",
      name: "Anointed Flamer",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.65,
      move: 6,
      fly: false,
      x: 14,
      y: 10,
      stats: { meleeDice: 1, rangedDice: 1, armour: -2 },
      loadout: {
        equipment: [
          { id: "eq_heavyflamethrower", name: "Heavy Flamethrower" },
          { id: "eq_automaticrifle", name: "Automatic Rifle" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_strong", name: "STRONG" }],
      },
    });
    const flamerActions = extractUnitCombatActions(store.getState(), v1_0Ruleset, flamerUnitId, {
      ignoreActivationLocks: true,
    });
    const heavyFlamer = flamerActions.find((a) => a.sourceId === "eq_heavyflamethrower")!;
    const autoRifle = flamerActions.find((a) => a.sourceId === "eq_automaticrifle")!;
    assert.ok(heavyFlamer && heavyFlamer.subAttackCount === 2, "Heavy Flamethrower must have AUTOMATIC 2");
    assert.equal(
      heavyFlamer.focusedFireSameTargetOnly,
      false,
      "Heavy Flamethrower must allow split-target AUTOMATIC 2"
    );
    assert.equal(
      autoRifle.focusedFireSameTargetOnly,
      true,
      "Automatic Rifle must retain Focused Fire same-target lock"
    );

    // C) Entropy's Arrow = 2 Sin + extractUnitKnownSpells surfaces combat-panel spells + Slavemaster = 1 Sin
    const casterId = store.spawnUnit({
      side: "south",
      code: "PR",
      name: "Sloth Praetor",
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.3,
      move: 8,
      fly: true,
      x: 18,
      y: 10,
      stats: { meleeDice: 3, rangedDice: 3, armour: -2 },
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [
          { id: "up_goetic_sloth_entropysarrow", name: "Entropy's Arrow" },
          { id: "up_goetic_rainingblood", name: "Raining Blood" },
          { id: "up_goetic_sloth_dispassionategaze", name: "Dispassionate Gaze" },
          { id: "up_goetic_slavemaster", name: "Slavemaster" },
        ],
        advancements: [],
        injuries: [],
        keywords: [
          { id: "kw_demonic", name: "DEMONIC" },
          { id: "kw_elite", name: "ELITE" },
        ],
      },
    });
    const yokeId = store.spawnUnit({
      side: "south",
      code: "YF",
      name: "Yoke Fiend",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.8,
      move: 6,
      fly: false,
      x: 20,
      y: 10,
      stats: { meleeDice: 1, rangedDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_arquebus", name: "Arquebus" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
      },
    });
    const enemyId = store.spawnUnit({
      side: "north",
      code: "EN",
      name: "Target",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 20,
      y: 16,
      stats: { meleeDice: 0, rangedDice: 0, armour: 0 },
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    const knownSpells = extractUnitKnownSpells(store.findUnitProfile(casterId)!, v1_0Ruleset.catalog);
    const eaSpell = knownSpells.find((s) => s.id === "up_entropysarrow");
    const rbSpell = knownSpells.find((s) => s.id === "up_rainingblood");
    const dgSpell = knownSpells.find((s) => s.id === "up_dispassionategaze");
    assert.ok(eaSpell && eaSpell.costHint === 2, "Entropy's Arrow must appear with costHint === 2");
    assert.ok(rbSpell && rbSpell.usageHint?.includes("Shoot / Fight"), "Raining Blood must surface with Shoot / Fight panel hint");
    assert.ok(dgSpell && dgSpell.usageHint?.includes("Shoot / Fight"), "Dispassionate Gaze must surface with Shoot / Fight panel hint");

    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const makeMatchState = () => {
      const base = structuredClone(store.getState());
      return {
        ...base,
        activeSide: "south" as const,
        matchConfig: {
          mode: "pvp" as const,
          scenarioId: descriptor.id,
          southController: "human" as const,
          northController: "human" as const,
          provingGround: true,
        },
        scenarioState: {
          scenarioId: descriptor.id,
          phase: "activation" as const,
          turn: 1,
          initiativeWinner: "south" as const,
          deployment: {
            stage: "done" as const,
            activeSide: "south" as const,
            pendingSouthUnitIds: [],
            pendingNorthUnitIds: [],
          },
          objectives: [],
          scoredObjectiveTurnKeys: [],
          claimedDeeds: {},
        },
      };
    };

    // With only 1 Sin, defer_activation must FAIL
    store.setUnitMarker(casterId, "sin", 1);
    store.startUnitActivation({ unitId: casterId, moveAllowanceInches: 8, dashAllowanceInches: 8 });
    const deferFail = applyMatchAction(
      makeMatchState(),
      { type: "defer_activation", side: "south", unitId: casterId },
      v1_0Ruleset,
      descriptor
    );
    assert.equal(deferFail.ok, false, "Entropy's Arrow must fail with only 1 Sin");

    // With 1 Sin, Slavemaster Shoot command must SUCCEED
    const slaveShoot = applyMatchAction(
      makeMatchState(),
      {
        type: "cast_slavemaster",
        side: "south",
        unitId: casterId,
        yokeFiendId: yokeId,
        command: "shoot",
        targetUnitId: enemyId,
      },
      v1_0Ruleset,
      descriptor
    );
    assert.equal(slaveShoot.ok, true, `Slavemaster Shoot must succeed for 1 Sin: ${slaveShoot.reason ?? ""}`);
    assert.equal(slaveShoot.state.units[casterId].markers.sin ?? 0, 0, "Slavemaster must deduct 1 Sin");

    // With 2 Sin, defer_activation must SUCCEED and deduct 2 Sin
    store.setUnitMarker(casterId, "sin", 2);
    const deferOk = applyMatchAction(
      makeMatchState(),
      { type: "defer_activation", side: "south", unitId: casterId },
      v1_0Ruleset,
      descriptor
    );
    assert.equal(deferOk.ok, true, `Entropy's Arrow must succeed with 2 Sin: ${deferOk.reason ?? ""}`);
    assert.equal(deferOk.state.units[casterId].markers.sin ?? 0, 0, "Entropy's Arrow must deduct 2 Sin");
    assert.equal(deferOk.state.units[casterId].flags.includes("deferred"), true);
  });

  it("3. enforces Heavy Ballistic Shield COVER + Machine Armour legality, Ducal Winged / Tank Palanquin Standfast, and Saint's Reliquary Move LoS parity", () => {
    const store = new EngineStore(v1_0Ruleset);

    // Low wall between shooter (15, 6) and reliquary bearer (15, 13.4)
    store.spawnTerrain({
      presetId: "low_wall",
      points: [
        { x: 14, y: 12 },
        { x: 16, y: 12 },
        { x: 16, y: 12.6 },
        { x: 14, y: 12.6 },
      ],
    });

    const riflemanId = store.spawnUnit({
      side: "south",
      code: "RF",
      name: "Rifleman",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 15,
      y: 6,
      stats: { meleeDice: 0, rangedDice: 1, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    const grenadeLauncherId = store.spawnUnit({
      side: "south",
      code: "GL",
      name: "Grenadier",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 22,
      y: 6,
      stats: { meleeDice: 0, rangedDice: 1, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_grenadelauncher", name: "Grenade Launcher" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Open-field target with Machine Armour + Heavy Ballistic Shield (no terrain cover)
    const mhiId = store.spawnUnit({
      side: "north",
      code: "MH",
      name: "MHI Shield",
      modelId: "md_mechanisedheavyinfantry",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      move: 6,
      fly: false,
      x: 22,
      y: 14,
      stats: { meleeDice: 1, rangedDice: 1, armour: -3 },
      loadout: {
        equipment: [
          { id: "eq_machinearmour", name: "Machine Armour" },
          { id: "eq_heavyballisticshield", name: "Heavy Ballistic Shield" },
          { id: "eq_heavyshotgun", name: "Heavy Shotgun" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_strong", name: "STRONG" }],
      },
    });

    // Target behind low wall carrying Saint's Reliquary
    const relicBearerId = store.spawnUnit({
      side: "north",
      code: "SR",
      name: "Reliquary Bearer",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 15,
      y: 13.4,
      stats: { meleeDice: 2, rangedDice: 2, armour: -1 },
      loadout: {
        equipment: [{ id: "eq_saintsreliquary", name: "Saint's Reliquary" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });

    // Ducal Winged Armour & Tank Palanquin Standfast models
    const ducalId = store.spawnUnit({
      side: "north",
      code: "DW",
      name: "Ducal Lieutenant",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 10,
      fly: true,
      x: 28,
      y: 14,
      stats: { meleeDice: 2, rangedDice: 2, armour: -3 },
      loadout: {
        equipment: [{ id: "eq_ducalwingedarmour", name: "Ducal Winged Armour" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const tankPriestId = store.spawnUnit({
      side: "north",
      code: "TP",
      name: "Tank Priest",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion_fv_trenchghosts",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.3,
      move: 6,
      fly: false,
      x: 31,
      y: 14,
      stats: { meleeDice: 2, rangedDice: 2, armour: -3 },
      loadout: {
        equipment: [{ id: "eq_tankpalanquin", name: "Tank Palanquin" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });

    // Holy Icon Shield carrier (verify IMPERVIOUS does NOT leak to unit keywords)
    const iconCarrierId = store.spawnUnit({
      side: "north",
      code: "HI",
      name: "Icon Knight",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 33,
      y: 14,
      stats: { meleeDice: 2, rangedDice: 2, armour: -2 },
      loadout: {
        equipment: [
          { id: "eq_standardarmour", name: "Standard Armour" },
          { id: "eq_holyiconshield", name: "Holy Icon Shield" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });

    const state = store.getState();

    // Machine Armour + Heavy Ballistic Shield validates cleanly; Machine Armour + Trench Shield is banned
    const mhiProf = store.findUnitProfile(mhiId)!;
    const mhiVal = validateUnitLoadout({
      state,
      catalog: v1_0Ruleset.catalog,
      factionId: "fc_newantioch",
      profile: mhiProf,
    });
    assert.equal(mhiVal.valid, true, `Machine Armour + Heavy Ballistic Shield must be valid: ${mhiVal.violations.join("; ")}`);

    const badTrenchShieldVal = validateUnitLoadout({
      state,
      catalog: v1_0Ruleset.catalog,
      factionId: "fc_newantioch",
      profile: mhiProf,
      equipmentList: [
        { id: "eq_machinearmour", name: "Machine Armour" },
        { id: "eq_trenchshield", name: "Trench Shield" },
      ],
    });
    assert.equal(badTrenchShieldVal.valid, false, "Machine Armour + Trench Shield must remain illegal");

    // Heavy Ballistic Shield grants COVER keyword, while Holy Icon Shield does not leak IMPERVIOUS
    const mhiKws = resolveEffectiveUnitKeywords(state, v1_0Ruleset.catalog, "fc_newantioch", mhiProf);
    assert.equal(mhiKws.has("COVER"), true, "Heavy Ballistic Shield must grant COVER keyword");

    const iconKws = resolveEffectiveUnitKeywords(
      state,
      v1_0Ruleset.catalog,
      "fc_newantioch",
      store.findUnitProfile(iconCarrierId)!
    );
    assert.equal(iconKws.has("IMPERVIOUS"), false, "Holy Icon Shield IMPERVIOUS must stay item-scoped, not unit-wide");

    // Combat preview: Rifleman vs open-field Heavy Ballistic Shield gets -1D Cover; Grenade Launcher (IGNORE COVER) bypasses it
    const rifleAct = extractUnitCombatActions(state, v1_0Ruleset, riflemanId, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const prevVsHbs = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: rifleAct,
      targetUnitId: mhiId,
    })!;
    assert.equal(prevVsHbs.cover.hasCover, true, "Heavy Ballistic Shield target must count as in Cover");
    assert.equal(
      prevVsHbs.actionModifiers.some((m) => m.label === "Cover" && m.value === -1),
      true,
      "Bolt-Action Rifle vs Heavy Ballistic Shield must take -1D Cover"
    );

    const glAct = extractUnitCombatActions(state, v1_0Ruleset, grenadeLauncherId, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_grenadelauncher"
    )!;
    const prevGlVsHbs = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: grenadeLauncherId,
      action: glAct,
      targetUnitId: mhiId,
    })!;
    assert.equal(
      prevGlVsHbs.actionModifiers.some((m) => m.label === "Cover"),
      false,
      "IGNORE COVER weapon must bypass Heavy Ballistic Shield Cover"
    );

    // Move LoS sightlines: Heavy Ballistic Shield shows coverEffect "penalty", Saint's Reliquary shows "ignored"
    const sightlines = computeMoveLoSSightlines({
      state,
      ruleset: v1_0Ruleset,
      unitId: riflemanId,
      originPos: { x: 15, y: 6, z: 0, rot: 0 },
      originStage: "move",
    })!;
    const hbsLine = sightlines.targets.find((t) => t.targetUnitId === mhiId)!;
    const relLine = sightlines.targets.find((t) => t.targetUnitId === relicBearerId)!;
    assert.ok(hbsLine && hbsLine.hasCover && hbsLine.coverEffect === "penalty", "Move LoS must flag Heavy Ballistic Shield COVER as penalty");
    assert.ok(relLine && relLine.hasCover && relLine.coverEffect === "ignored", "Move LoS must ignore Cover on Saint's Reliquary bearer");

    // Standfast on Ducal Winged Armour & Tank Palanquin (both combatRules and stuntRules)
    const ducalPreview = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: rifleAct,
      targetUnitId: ducalId,
    })!;
    assert.equal(ducalPreview.targetDefense?.hasStandfast, true, "Ducal Winged Armour must grant Standfast in combatRules");
    const tankPreview = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: riflemanId,
      action: rifleAct,
      targetUnitId: tankPriestId,
    })!;
    assert.equal(tankPreview.targetDefense?.hasStandfast, true, "Tank Palanquin must grant Standfast in combatRules");
    assert.equal(
      buildEnvironmentalTargetDefenseSpec(state, v1_0Ruleset, ducalId)?.targetHasStandfast,
      true,
      "Ducal Winged Armour must grant Standfast in stuntRules"
    );
    assert.equal(
      buildEnvironmentalTargetDefenseSpec(state, v1_0Ruleset, tankPriestId)?.targetHasStandfast,
      true,
      "Tank Palanquin must grant Standfast in stuntRules"
    );
  });

  it("4. canonicalizes TC equipment aliases at import time and validates Lieutenant Machine Armour, Master Assassin Dagger, Homunculus Additional Arm, Naval Raiders Tormentor Chain, 2x Grail Devotee & Koraktor 4/4 cross-Sin Goetic", () => {
    // A) Import-time alias canonicalization
    const aliasJson = JSON.stringify({
      "warband-id": "alias-test",
      "warband-name": "Alias Brigade",
      models: [
        {
          "model-id": "md_hereticpriest",
          "model-name": "Heretic Priest",
          name: "Alias Carrier",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          "stat-ranged": "+2",
          "stat-armour": "0",
          equipment: [
            { "equipment-id": "eq_sacrificialknife", "equipment-name": "Sacrificial Knife" },
            { "equipment-id": "eq_knifedagger", "equipment-name": "Knife/Dagger" },
            { "equipment-id": "eq_doublehandedbluntweapon", "equipment-name": "Double-Handed Blunt Weapon" },
            { "equipment-id": "eq_trenchpolearm", "equipment-name": "Trench Polearm" },
            { "equipment-id": "eq_scourgewhipflail", "equipment-name": "Scourge/Whip/Flail" },
            { "equipment-id": "eq_antimaterialrifle", "equipment-name": "Anti-Material Rifle" },
            { "equipment-id": "eq_pistolrevolver", "equipment-name": "Pistol/Revolver" },
            { "equipment-id": "eq_infernalbrandmark", "equipment-name": "Infernal Brand Mark" },
            { "equipment-id": "eq_artillerywitchinfernalbomb", "equipment-name": "Infernal Bomb" },
            { "equipment-id": "eq_warwolfshreddingclaws", "equipment-name": "Shredding Claws" },
            { "equipment-id": "eq_trenchdog", "equipment-name": "Trench Dog" },
          ],
        },
      ],
    });
    const parsed = parseTrenchCompanionWarband(aliasJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const eqIds = parsed.warband.models[0].loadout.equipment.map((e) => e.id);
    const expectedCanon = [
      "eq_sacrificialblade",
      "eq_trenchknife",
      "eq_greathammer",
      "eq_polearm",
      "eq_flail",
      "eq_antimaterielrifle",
      "eq_pistol",
      "eq_infernalbrand",
      "eq_infernalbomb",
      "eq_shreddingclaws",
      "eq_trenchcompanion",
    ];
    assert.deepEqual(eqIds, expectedCanon, "All TC equipment aliases must canonicalize at import time");

    const store = new EngineStore(v1_0Ruleset);
    const cat = v1_0Ruleset.catalog;

    // B) Lieutenant + Machine Armour
    const ltId = store.spawnUnit({
      side: "south",
      code: "LT",
      name: "Lieutenant",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 5,
      y: 5,
      keywords: ["NEW ANTIOCH", "ELITE", "LEADER", "TOUGH"],
      loadout: {
        equipment: [{ id: "eq_machinearmour", name: "Machine Armour" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const ltVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_newantioch",
      profile: store.findUnitProfile(ltId)!,
    });
    assert.equal(ltVal.valid, true, `Lieutenant on Machine Armour must validate: ${ltVal.violations.join("; ")}`);

    // C) Master Assassin + Assassin's Dagger
    const maId = store.spawnUnit({
      side: "south",
      code: "MA",
      name: "Master Assassin",
      modelId: "md_sultanateassassin_mv_masterassassin",
      factionId: "fc_ironsultanate_fv_assassinsofalamut",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.4,
      move: 6,
      fly: false,
      x: 7,
      y: 5,
      loadout: {
        equipment: [{ id: "eq_assassinsdagger", name: "Assassin's Dagger" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const maVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_ironsultanate_fv_assassinsofalamut",
      profile: store.findUnitProfile(maId)!,
    });
    assert.equal(maVal.valid, true, `Master Assassin on Assassin's Dagger must validate: ${maVal.violations.join("; ")}`);

    // D) Homunculus Human Hands + Additional Arm -> 3 Ranged / 3 Melee hands
    const homId = store.spawnUnit({
      side: "south",
      code: "HM",
      name: "Takwin Homunculus",
      modelId: "md_homunculus",
      factionId: "fc_ironsultanate_fv_thehouseofwisdom",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 9,
      y: 5,
      loadout: {
        equipment: [
          { id: "eq_sword", name: "Sword", count: 3 },
          { id: "eq_pistol", name: "Pistol", count: 3 },
        ],
        abilities: [],
        upgrades: [
          { id: "up_alchemicalformulae_humanhands", name: "Human Hands" },
          { id: "up_alchemicalformulae_additionalarm", name: "Additional Arm" },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const homVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_ironsultanate_fv_thehouseofwisdom",
      profile: store.findUnitProfile(homId)!,
    });
    assert.equal(homVal.valid, true, `Homunculus Human Hands + Additional Arm must allow 3 hands: ${homVal.violations.join("; ")}`);
    assert.equal(homVal.meleeHandsMax, 3);
    assert.equal(homVal.rangedHandsMax, 3);

    // E) Naval Raiders Tormentor Chain
    const nrId = store.spawnUnit({
      side: "south",
      code: "NR",
      name: "Raider Priest",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 11,
      y: 5,
      loadout: {
        equipment: [{ id: "eq_tormentorchain", name: "Tormentor Chain" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const nrVal = validateUnitLoadout({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_hereticlegion_fv_hereticnavalraiders",
      profile: store.findUnitProfile(nrId)!,
    });
    assert.equal(nrVal.valid, true, `Naval Raiders Tormentor Chain must validate: ${nrVal.violations.join("; ")}`);

    // F) Grail Devotee maxPerModel: 2
    const gdId = store.spawnUnit({
      side: "south",
      code: "PK",
      name: "Plague Knight",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 13,
      y: 5,
      keywords: ["BLACK GRAIL", "ELITE"],
      loadout: {
        equipment: [{ id: "eq_graildevotee", name: "Grail Devotee", count: 2 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const gdProf = store.findUnitProfile(gdId)!;
    assert.equal(
      validateUnitLoadout({ state: store.getState(), catalog: cat, factionId: "fc_cultoftheblackgrail", profile: gdProf }).valid,
      true,
      "2x Grail Devotee on 1 ELITE model must validate"
    );
    assert.equal(
      validateUnitLoadout({
        state: store.getState(),
        catalog: cat,
        factionId: "fc_cultoftheblackgrail",
        profile: gdProf,
        equipmentList: [{ id: "eq_graildevotee", name: "Grail Devotee", count: 3 }],
      }).valid,
      false,
      "3x Grail Devotee on 1 model must fail"
    );

    // G) Koraktor: Sorcerer gets 4/4 Goetic slots + cross-Sin spell eligibility
    const sorcId = store.spawnUnit({
      side: "south",
      code: "SR",
      name: "Sloth Sorcerer",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.2,
      move: 6,
      fly: true,
      x: 15,
      y: 5,
      keywords: ["THE COURT", "DEMONIC", "ELITE", "FLYING"],
      loadout: {
        equipment: [
          { id: "eq_koraktorthegreattomeofhell", name: "Koraktor, the Great Tome of Hell" },
        ],
        abilities: [],
        upgrades: [
          { id: "up_goetic_burninginferno", name: "Burning Inferno" },
          { id: "up_goetic_sloth_charmofacedia", name: "Charm of Acedia" },
          { id: "up_goetic_sloth_entropysarrow", name: "Entropy's Arrow" },
          { id: "up_goetic_rainingblood", name: "Raining Blood" },
          // 4th purchasable slot: cross-Sin Wrath power!
          { id: "up_goetic_wrath_blindrage", name: "Blind Rage" },
        ],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_elite", name: "ELITE" }],
      },
    });
    const koraktorGoetic = resolveUnitGoeticSlotsAndChoices({
      state: store.getState(),
      catalog: cat,
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      profile: store.findUnitProfile(sorcId)!,
    });
    assert.equal(koraktorGoetic.maxPurchasableSlots, 4, "Koraktor must expand Sorcerer Goetic slots from 3 to 4");
    assert.equal(koraktorGoetic.usedPurchasableSlots, 4, "Sorcerer should have 4/4 purchasable Goetic powers equipped");
    const blindRageOpt = koraktorGoetic.options.find((o) => o.id === "up_goetic_wrath_blindrage");
    assert.ok(blindRageOpt && blindRageOpt.canEquipNow, "Cross-Sin Wrath Blind Rage must be legal via Koraktor");

    // Also verify canonical profile hit via resolveEffectiveEquipmentProfile on aliased IDs
    const canonHit = resolveEffectiveEquipmentProfile(
      cat,
      "fc_hereticlegion",
      store.findUnitProfile(nrId)!,
      "eq_antimaterialrifle"
    );
    assert.equal(canonHit?.eq.id, "eq_antimaterielrifle");
  });

  it("5. enforces 3-Set Allowlist invariants (zero silent drops for unknown/unscripted IDs, zero false alarms for scripted & pure-baked IDs, clear bookkeeping label)", () => {
    // Verify exported sets contain required members & exclude required non-members
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("sk_nimble"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("sk_athletic"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_greed_blackheart"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_wrath_blindrage"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_catherinewheel"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_alchemicalformulae_regenerativetissue"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_sloth_entropysarrow"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_ducalwingedarmour"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_heavyballisticshield"), true);

    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_vengefulscripture"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_vivisector"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_plagueblade"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_visceracannon"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_blackspotrifle"), false);
    // eq_bestialskincloak promoted in M8B.3a (all 3 Spirit of the Beast modes + Oracle Beast Cloak block)
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_bestialskincloak"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_ruinouspernach"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("in_handwound"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("sk_standfirm"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("sk_hardasnails"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("sk_sixthsense"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_slavemaster"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_wrath_chargeofhatred"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_sniperscope"), true);

    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("in_severenervedamage"), false);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("in_chestwound"), false);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("in_handwound"), false);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("in_legwound"), false);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("sk_sprinter"), false);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("sk_strengthofsamson"), false);
    assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has("sk_scavenger"), true);
    assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has("eq_hallowedanchorite"), true);

    // A) Fully scripted + Pure stat/keyword-baked loadout -> 0 notices
    const cleanNotices = classifyUnitUnscriptedNotices({
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt-Action Rifle" },
          { id: "eq_ducalwingedarmour", name: "Ducal Winged Armour" },
          { id: "eq_heavyballisticshield", name: "Heavy Ballistic Shield" },
          { id: "eq_catherinewheel", name: "Catherine Wheel" },
        ],
        abilities: [{ id: "ab_lopingdash", name: "Loping Dash" }],
        upgrades: [
          { id: "up_goetic_greed_blackheart", name: "Black Heart" },
          { id: "up_goetic_wrath_blindrage", name: "Blind Rage" },
          { id: "up_goetic_sloth_entropysarrow", name: "Entropy's Arrow" },
          { id: "up_alchemicalformulae_regenerativetissue", name: "Regenerative Tissue" },
          { id: "up_alchemicalformulae_hawkeyes", name: "Hawk Eyes" },
          { id: "up_alchemicalformulae_humanhands", name: "Human Hands" },
          { id: "up_swissguard", name: "Swiss Guard" },
        ],
        advancements: [
          { id: "sk_nimble", name: "Nimble" },
          { id: "sk_athletic", name: "Athletic" },
          { id: "sk_meleeproficiency", name: "Melee Proficiency" },
          { id: "sk_rangedproficiency", name: "Ranged Proficiency" },
        ],
        injuries: [
          { id: "in_lostaneye", name: "Lost an Eye" },
          { id: "in_muscledamage", name: "Muscle Damage" },
          { id: "in_lostarm", name: "Lost Arm" },
          { id: "in_headwound", name: "Head Wound" },
          { id: "in_hardened", name: "Hardened" },
        ],
        keywords: [],
      },
    });
    assert.deepEqual(
      cleanNotices,
      [],
      `Fully scripted + pure-baked rules must emit 0 notices, got: ${cleanNotices.map((n) => n.id).join(", ")}`
    );

    // B) Unscripted / unknown / partial IDs MUST ALL receive ⚠ v0.1 (isBookkeepingOnly falsy)
    const unscriptedNotices = classifyUnitUnscriptedNotices({
      factionId: "fc_cultoftheblackgrail",
      loadout: {
        equipment: [
          { id: "eq_bestialskincloak", name: "Bestial Skin Cloak" },
          { id: "eq_ruinouspernach", name: "Ruinous Pernach" },
          { id: "eq_visceracannon", name: "Viscera Cannon" },
          { id: "eq_blackspotrifle", name: "Black Spot Rifle" },
          { id: "eq_vivisector", name: "Vivisector" },
          { id: "eq_brandnewcustomitem", name: "Brand New Custom Item" },
        ],
        abilities: [
          { id: "ab_brandnewunknownability", name: "Brand New Unknown Ability" },
        ],
        upgrades: [
          { id: "up_goetic_slavemaster", name: "Slavemaster" },
          { id: "up_goetic_wrath_chargeofhatred", name: "Charge of Hatred" },
          { id: "up_brandnewunknownupgrade", name: "Brand New Unknown Upgrade" },
        ],
        advancements: [
          { id: "sk_standfirm", name: "Stand Firm" },
          { id: "sk_hardasnails", name: "Hard as Nails" },
          { id: "sk_sixthsense", name: "Sixth Sense" },
          { id: "sk_brandnewskill", name: "Brand New Skill" },
        ],
        injuries: [
          { id: "in_handwound", name: "Hand Wound" },
          { id: "in_brandnewinjury", name: "Brand New Injury" },
        ],
        keywords: [],
      },
    });
    const flaggedIds = new Set(unscriptedNotices.filter((n) => !n.isBookkeepingOnly).map((n) => n.id));
    assert.equal(flaggedIds.has("eq_bestialskincloak"), false, "eq_bestialskincloak promoted in M8B.3a");
    for (const mustFlag of [
      "eq_visceracannon",
      "eq_blackspotrifle",
      "eq_vivisector",
      "eq_brandnewcustomitem",
      "ab_brandnewunknownability",
      "up_goetic_wrath_chargeofhatred",
      "up_brandnewunknownupgrade",
      "sk_standfirm",
      "sk_hardasnails",
      "sk_sixthsense",
      "sk_brandnewskill",
      "in_handwound",
      "in_brandnewinjury",
    ]) {
      assert.equal(flaggedIds.has(mustFlag), true, `Expected ${mustFlag} to be flagged ⚠ v0.1`);
    }

    // C) Bookkeeping-only traits are labeled as campaign bookkeeping & do NOT count as broken in-match automation
    const bkJson = JSON.stringify({
      "warband-id": "bk-test",
      "warband-name": "Bookkeeping Only",
      models: [
        {
          "model-id": "md_yeoman",
          "model-name": "Yeoman",
          name: "Quartermaster Joe",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          equipment: [{ "equipment-id": "eq_hallowedanchorite", "equipment-name": "Hallowed Anchorite" }],
          upgrades: [{ "upgrade-id": "up_plagueknightrankbutcherking", "upgrade-name": "Butcher King" }],
          advancements: [
            { "advancement-id": "sk_scavenger", "advancement-name": "Scavenger" },
            { "advancement-id": "sk_champion", "advancement-name": "Champion" },
          ],
          injuries: [{ "injury-id": "in_captured", "injury-name": "Captured" }],
        },
      ],
    });
    const parsedBk = parseTrenchCompanionWarband(bkJson, v1_0Ruleset);
    assert.equal(parsedBk.ok, true);
    if (!parsedBk.ok) return;
    assert.equal(
      parsedBk.warband.unscriptedNoticeCount,
      0,
      "Campaign bookkeeping-only items must not count as broken in-match unscripted rules"
    );
    assert.equal(parsedBk.warband.models[0].unscriptedNotices.length, 5);
    for (const n of parsedBk.warband.models[0].unscriptedNotices) {
      assert.equal(n.isBookkeepingOnly, true, `${n.id} must be marked isBookkeepingOnly`);
      assert.equal(n.descriptor, UNSCRIPTED_DESCRIPTOR_BOOKKEEPING);
    }
  });
});

describe("Milestone 4G-2: Datasheet Summary Hygiene, TC Ability Aliases & Quip Separation", () => {
  it("1. resolves canonical summaries for TC aliases, Takwin/Grail upgrades, equipment, skills & injuries with zero PDF artifacts", () => {
    const cat = v1_0Ruleset.catalog;

    // Action-stripped & sub-faction ability aliases
    const puppet = resolveRuleEntryDetails(cat, "abilities", {
      id: "ab_puppetmaster",
      name: "Puppet Master",
    });
    assert.equal(puppet.id, "ab_puppetmasteraction");
    assert.ok(puppet.rulesText.length > 25 && puppet.rulesText.includes("forced move"));

    const laying = resolveCatalogAbility(cat, "ab_layingonhands");
    assert.equal(laying?.id, "ab_layingonofhandsaction");
    assert.ok((laying?.rulesText ?? "").includes("BLOOD MARKER"));

    // Takwin Homunculus Alchemical Formula
    const addArm = resolveRuleEntryDetails(cat, "upgrades", {
      id: "up_alchemicalformulae_additionalarm",
      name: "Additional Arm",
    });
    assert.ok(addArm.rulesText.includes("CLEAVE 2"), "Additional Arm must return concise v1.1 summary");

    // Equipment special rules & artifact cleanup
    const music = resolveEquipmentDetails(cat, {
      id: "eq_musicalinstrument",
      name: "Musical Instrument",
    });
    assert.ok(music.rulesText.includes("Dash") && music.rulesText.includes('4"'));

    const blackSpot = resolveEquipmentDetails(cat, {
      id: "eq_blackspotrifle",
      name: "Black Spot Rifle",
    });
    assert.ok(
      blackSpot.rulesText.includes("INFECTION MARKERS") &&
        blackSpot.rulesText.includes("Fresh Meat")
    );

    const warcross = resolveCatalogEquipment(cat, "eq_warcross");
    assert.ok(warcross && !warcross.rulesText.includes("MM MM"), "Warcross must not contain MM MM artifact");

    const crucifix = resolveCatalogEquipment(cat, "eq_supremepontiffcrucifix");
    assert.ok(
      crucifix &&
        crucifix.rulesText.length > 20 &&
        !/\bVP\s*$/.test(crucifix.rulesText),
      "Supreme Pontiff's Crucifix must strip trailing VP artifact"
    );

    // Repaired truncated skills & skill aliases
    const dragon = resolveRuleEntryDetails(cat, "advancements", {
      id: "sk_dragonslayer",
      name: "Dragonslayer",
    });
    assert.ok(
      dragon.rulesText.includes("6") && /[.!?]$/.test(dragon.rulesText),
      `sk_dragonslayer must be a complete sentence, got: ${dragon.rulesText}`
    );
    assert.equal(
      resolveCatalogAdvancement(cat, "sk_closequartercombat")?.id,
      "sk_closequarterscombat"
    );
    assert.equal(
      resolveCatalogAdvancement(cat, "sk_shadowwalker")?.id,
      "sk_shadowstalker"
    );

    // Repaired in_robbed (no 41-63 / Full Recovery table bleed)
    const robbed = resolveRuleEntryDetails(cat, "injuries", {
      id: "in_robbed",
      name: "Robbed",
    });
    assert.ok(robbed.rulesText.length > 20);
    assert.equal(robbed.rulesText.includes("41-63"), false, "in_robbed must not contain 41-63 table bleed");
    assert.equal(
      robbed.rulesText.includes("Full Recovery"),
      false,
      "in_robbed must not contain Full Recovery bleed"
    );

    // Repaired Mercenary & Black Grail two-column splices
    for (const abId of [
      "ab_slow",
      "ab_martialprowess",
      "ab_automatondestrier",
      "ab_parasitehost",
      "ab_frighteningspeed",
      "ab_prizespecimens",
      "ab_faithfulfollowers",
      "ab_dignifiedconduct",
      "ab_elitist",
      "ab_foundguilty",
    ]) {
      const det = resolveRuleEntryDetails(cat, "abilities", { id: abId, name: abId });
      assert.ok(
        det.rulesText.length >= 25 && /[.!?]$/.test(det.rulesText),
        `${abId} must have clean complete summary, got: ${det.rulesText}`
      );
    }
  });

  it("2. normalizes TC's 'Martydom Dog' label on ab_rapidredeployment to 'Rapid Redeployment' and separates training vs trauma quips", () => {
    const rawJson = JSON.stringify({
      "warband-id": "m4g2-dogfix",
      "warband-name": "Iron Wall Test",
      models: [
        {
          "model-id": "md_yuzbasicaptain_mv_silahdar",
          "model-name": "Silahdar",
          name: "Captain Hasan",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          "stat-ranged": "+2",
          "stat-armour": "-2",
          abilities: [
            { "ability-id": "ab_rapidredeployment", "ability-name": "Martydom Dog" },
          ],
          upgrades: [
            {
              "upgrade-id": "up_alchemicalformulae_hypnoticeyes",
              "upgrade-name": "Hypnotic Eyes",
            },
          ],
          advancements: [
            { "advancement-id": "sk_dragonslayer", "advancement-name": "Dragonslayer" },
          ],
          injuries: [
            { "injury-id": "in_chestwound", "injury-name": "Chest Wound" },
          ],
        },
      ],
    });

    const parsed = parseTrenchCompanionWarband(rawJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const model = parsed.warband.models[0];
    assert.equal(model.loadout.abilities[0].id, "ab_rapidredeployment");
    assert.equal(
      model.loadout.abilities[0].name,
      "Rapid Redeployment",
      "Importer must normalize Martydom Dog -> Rapid Redeployment"
    );

    // Render-time fallback also protects pre-existing MatchState payloads carrying raw Martydom Dog
    const directDet = resolveRuleEntryDetails(v1_0Ruleset.catalog, "abilities", {
      id: "ab_rapidredeployment",
      name: "Martydom Dog",
    });
    assert.equal(directDet.name, "Rapid Redeployment");
    assert.ok(directDet.rulesText.includes("redeploy"));

    // Positive skills/upgrades use non-trauma quip; injuries retain trauma quip
    // (Note: up_alchemicalformulae_secretsoftakwin is scripted in M8B.1, so use an unscripted formula ID here)
    const notices = classifyUnitUnscriptedNotices({
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [
          { id: "up_alchemicalformulae_unscripted_test", name: "Unscripted Formula" },
          { id: "up_custom_positive_upgrade", name: "Custom Positive Upgrade" },
        ],
        advancements: [
          { id: "sk_dragonslayer", name: "Dragonslayer" },
        ],
        injuries: [
          { id: "in_handwound", name: "Hand Wound" },
        ],
        keywords: [],
      },
      factionId: undefined,
    });

    const skillNotice = notices.find((n) => n.id === "sk_dragonslayer");
    const formulaNotice = notices.find((n) => n.id === "up_alchemicalformulae_unscripted_test");
    const upgradeNotice = notices.find((n) => n.id === "up_custom_positive_upgrade");
    const injuryNotice = notices.find((n) => n.id === "in_handwound");

    assert.ok(skillNotice && formulaNotice && upgradeNotice && injuryNotice);
    assert.equal(skillNotice.quip, UNSCRIPTED_LORE_QUIPS.campaign_training);
    assert.equal(formulaNotice.quip, UNSCRIPTED_LORE_QUIPS.campaign_training);
    assert.equal(upgradeNotice.quip, UNSCRIPTED_LORE_QUIPS.campaign_training);
    assert.equal(injuryNotice.quip, UNSCRIPTED_LORE_QUIPS.campaign_catchall);
    assert.notEqual(
      UNSCRIPTED_LORE_QUIPS.campaign_training,
      UNSCRIPTED_LORE_QUIPS.campaign_catchall
    );
    assert.equal(
      skillNotice.quip.toLowerCase().includes("trauma"),
      false,
      "Positive campaign skill quip must not mention trauma"
    );
    assert.equal(
      injuryNotice.quip.toLowerCase().includes("trauma"),
      true,
      "Battle scar injury quip must retain trauma phrasing"
    );
  });

  it("3. conditional local 12-warband sweep: 0 expanded datasheet rows across all 150 models fall back to generic placeholders or 'Martydom Dog'", () => {
    const campaignDir = path.resolve("tests/fixtures/campaign");
    if (!fs.existsSync(campaignDir)) return;

    const files = fs
      .readdirSync(campaignDir)
      .filter((f) => /^warband_\d+\.json$/i.test(f))
      .sort();
    if (files.length === 0) return;

    const cat = v1_0Ruleset.catalog;
    const fallbacks: string[] = [];
    let totalModels = 0;

    for (const file of files) {
      const raw = fs
        .readFileSync(path.join(campaignDir, file), "utf8")
        .replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, v1_0Ruleset);
      assert.equal(parsed.ok, true, `${file} failed to parse`);
      if (!parsed.ok) continue;

      for (const m of parsed.warband.models) {
        totalModels += 1;
        for (const ab of m.loadout.abilities) {
          assert.equal(
            /martyr?dom\s+dog/i.test(ab.name),
            false,
            `${file} ${m.customName} must not carry Martydom Dog label`
          );
          const det = resolveRuleEntryDetails(cat, "abilities", ab);
          const summary = det.rulesText.trim() || "Special unit ability.";
          if (summary === "Special unit ability.") {
            fallbacks.push(`${file}:${m.customName}:ability:${ab.id}`);
          }
        }
        for (const up of m.loadout.upgrades) {
          const det = resolveRuleEntryDetails(cat, "upgrades", up);
          const summary = det.rulesText.trim() || "Unit upgrade.";
          if (summary === "Unit upgrade.") {
            fallbacks.push(`${file}:${m.customName}:upgrade:${up.id}`);
          }
        }
        for (const adv of m.loadout.advancements) {
          const det = resolveRuleEntryDetails(cat, "advancements", adv);
          const summary = det.rulesText.trim() || "Campaign advancement skill.";
          if (summary === "Campaign advancement skill.") {
            fallbacks.push(`${file}:${m.customName}:advancement:${adv.id}`);
          }
        }
        for (const inj of m.loadout.injuries) {
          const det = resolveRuleEntryDetails(cat, "injuries", inj);
          assert.ok(det.rulesText.trim().length > 0, `${file}:${inj.id} must have injury summary`);
          assert.equal(
            det.rulesText.includes("41-63"),
            false,
            `${file}:${inj.id} must not have 41-63 table bleed`
          );
        }
      }
    }

    assert.equal(totalModels, 150, "Expected 150 models across 12 local campaign warbands");
    assert.deepEqual(
      fallbacks,
      [],
      `Expected 0 generic datasheet fallbacks across all 150 models, found: ${fallbacks.join(", ")}`
    );
  });
});
