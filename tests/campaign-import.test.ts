import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { getAwaitingSide, initializeScenarioMatch } from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { UnitProfile } from "../src/engine/types";
import {
  classifyUnitUnscriptedNotices,
  computeReserveStatusSummary,
  parseTrenchCompanionWarband,
  stagedModelToDeployUnit,
  UNSCRIPTED_BASE_BANNER,
  UNSCRIPTED_LORE_QUIPS,
} from "../src/importers/trenchCompanion";
import { PreGameSetupPanel } from "../src/ui/preGameSetupPanel";
import { WarbandImportModal } from "../src/ui/warbandImportModal";
import {
  applyMatchAction,
  buildBugReportBundle,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  computeUnitWeregildAndStats,
  evaluateActivationEconomy,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  resolveCatalogEquipment,
  resolveCatalogInjury,
  resolveCatalogModel,
  resolveCatalogUpgrade,
  resolveDefenderArmourSplit,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveRuleEntryDetails,
  unitHasAnyGoeticPower,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { attemptClipboardWarbandImport } from "../src/ui/clipboardImport";

const EXPECTED_CAMPAIGN_SUBFACTIONS: Readonly<Record<string, string>> = {
  "warband_01.json": "fc_hereticlegion",
  "warband_02.json": "fc_ironsultanate_fv_assassinsofalamut",
  "warband_03.json": "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
  "warband_04.json": "fc_newantioch",
  "warband_05.json": "fc_ironsultanate_fv_defendersoftheironwall",
  "warband_06.json": "fc_hereticlegion_fv_hereticnavalraiders",
  "warband_07.json": "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
  "warband_08.json": "fc_cultoftheblackgrail_fv_thegreathunger",
  "warband_09.json": "fc_newantioch_fv_papalstatesinterventionforce",
  "warband_10.json": "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
  "warband_11.json": "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
  "warband_12.json": "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
};

describe("Milestone 4B: Campaign JSON Importer, Stat Preservation, Aliases & Unscripted v0.1", () => {
  it("1. parses numeric warband-id, preserves campaign stats/armour overrides, and infers Iron Wall vs Golem & Naval Raiders cleanly", () => {
    // A) Defenders of the Iron Wall with hired cross-faction Salvage Golem (`md_takwincreation_golem`)
    const ironWallJson = JSON.stringify({
      "warband-id": 201887,
      "warband-name": "Thunder Battery",
      "ducat-bank": 45,
      "glory-bank": 2,
      "ducat-rating": 1274,
      "glory-rating": 5,
      models: [
        {
          "model-id": "md_yuzbasicaptain_mv_silahdar",
          "model-name": "Silahdar",
          name: "Captain Tariq",
          "stat-move": '8"/Flying',
          "stat-melee": "+3",
          "stat-ranged": "+3",
          "stat-armour": "-3",
          cost: { ducats: 215, glory: 2 },
          equipment: [
            { "equipment-id": "eq_standardarmour", "equipment-name": "Standard Armour" },
            { "equipment-id": "eq_masterworksjezzail", "equipment-name": "Masterworks Jezzail" },
          ],
          abilities: [
            { "ability-id": "rl_marksmanshipoftheironwall", "ability-name": "Marksmanship of the Iron Wall" },
            { "ability-id": "rl_siegejezzailteams", "ability-name": "Siege Jezzail Teams" },
          ],
          advancements: [{ "advancement-id": "sk_rangedproficiency", "advancement-name": "Ranged Proficiency" }],
          injuries: [{ "injury-id": "in_chestwound", "injury-name": "Chest Wound" }],
          keywords: [{ "keyword-id": "kw_elite", "keyword-name": "ELITE" }],
        },
        {
          "model-id": "md_janissaries_mv_officer",
          "model-name": "Janissary Officer",
          name: "Aga Kemal",
          "stat-move": '6"/Infantry',
          "stat-melee": "+1",
          "stat-ranged": "+1",
          "stat-armour": "-1",
          cost: { ducats: 90, glory: 0 },
          equipment: [{ "equipment-id": "eq_reinforcedarmour", "equipment-name": "Reinforced Armour" }],
          injuries: [{ "injury-id": "in_muscledamage", "injury-name": "Muscle Damage" }],
          keywords: [{ "keyword-id": "kw_sultanate", "keyword-name": "SULTANATE" }],
        },
        {
          "model-id": "md_mamlukfaris_mv_sipahi",
          "model-name": "Sipahi Automaton Cavalry",
          name: "Iron Lancer",
          "stat-move": '6"/Infantry',
          "stat-melee": "+1",
          "stat-ranged": "+1",
          "stat-armour": "-2",
          cost: { ducats: 85, glory: 0 },
          equipment: [{ "equipment-id": "eq_mamlukgreatsword", "equipment-name": "Mamluk Greatsword" }],
          keywords: [
            { "keyword-id": "kw_ignoremodifieroff-hand_weapon", "keyword-name": "IGNORE OFF-HAND WEAPON" },
          ],
        },
        {
          "model-id": "md_takwincreation_golem",
          "model-name": "Takwin Homunculus",
          name: "Salvage Golem",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "-1",
          cost: { ducats: 0, glory: 4 },
          equipment: [{ "equipment-id": "eq_unarmed_nopenalty", "equipment-name": "Unarmed" }],
          upgrades: [{ "upgrade-id": "up_alchemicalformulae_humanhands", "upgrade-name": "Human Hands" }],
          keywords: [{ "keyword-id": "kw_artificial", "keyword-name": "ARTIFICIAL" }],
        },
      ],
    });

    const parsedIw = parseTrenchCompanionWarband(ironWallJson, v1_0Ruleset);
    assert.equal(parsedIw.ok, true, "Iron Wall campaign JSON must parse");
    if (!parsedIw.ok) return;

    assert.equal(parsedIw.warband.warbandId, "201887", "Numeric warband-id must be coerced to string");
    assert.equal(parsedIw.warband.ducatRating, 1274);
    assert.equal(parsedIw.warband.gloryRating, 5);
    assert.equal(parsedIw.warband.isCampaignRoster, true, "Campaign roster flag must be true");
    assert.equal(
      parsedIw.warband.inferredFactionId,
      "fc_ironsultanate_fv_defendersoftheironwall",
      "Cross-faction Salvage Golem must NOT override Defenders of the Iron Wall to House of Wisdom"
    );

    // Deploy and verify campaign stat overrides & armour split reconciliation
    const store = new EngineStore(v1_0Ruleset);
    const deployedIds = store.deployImportedWarband({
      side: "south",
      warbandName: parsedIw.warband.warbandName,
      faction: parsedIw.warband.inferredFactionId,
      mode: "replace_side",
      units: parsedIw.warband.models.map((m) => ({
        ...stagedModelToDeployUnit(m),
        factionId: parsedIw.warband.inferredFactionId,
      })),
    });
    assert.equal(deployedIds.length, 4);

    // Silahdar: 8"/Flying + campaign +3/+3 + campaign armour bonus (-3 over Standard Armour -1)
    const silahdar = store.findUnitProfile(deployedIds[0])!;
    assert.equal(silahdar.move, 8);
    assert.equal(silahdar.fly, true);
    assert.equal(silahdar.keywords.includes("FLYING"), true);
    assert.equal(silahdar.stats?.costDucats, 215);
    assert.equal(silahdar.stats?.costGlory, 2);

    const silahdarMetrics = computeUnitWeregildAndStats({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      factionId: parsedIw.warband.inferredFactionId!,
      profile: silahdar,
    });
    assert.equal(silahdarMetrics.rangedDice, 3, "Preserves campaign +3 Ranged stat");
    assert.equal(silahdarMetrics.meleeDice, 3, "Preserves campaign +3 Melee stat");
    assert.equal(silahdarMetrics.armour, -3, "Preserves campaign -3 Armour override");

    const silahdarSplit = resolveDefenderArmourSplit(store.getState(), v1_0Ruleset, silahdar);
    assert.equal(
      silahdarSplit.totalArmourBeforeIgnore,
      -3,
      "resolveDefenderArmourSplit reconciles campaign armour upgrade (-1 Standard -> -3 exported)"
    );

    // Janissary Officer: Reinforced Armour (-2) reduced to -1 by campaign injury override
    const officer = store.findUnitProfile(deployedIds[1])!;
    const officerSplit = resolveDefenderArmourSplit(store.getState(), v1_0Ruleset, officer);
    assert.equal(
      officerSplit.totalArmourBeforeIgnore,
      -1,
      "resolveDefenderArmourSplit reconciles campaign armour penalty (-2 Reinforced -> -1 exported)"
    );

    // B) Heretic Naval Raiders inferred via `rl_fastaslightning`
    const navalJson = JSON.stringify({
      "warband-id": 164767,
      "warband-name": "Heredicks",
      "ducat-rating": 1199,
      "glory-rating": 9,
      models: [
        {
          "model-id": "md_heretictrooper",
          "model-name": "Heretic Trooper",
          name: "Raider 1",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          abilities: [
            { "ability-id": "rl_fastaslightning", "ability-name": "Fast as Lightning" },
          ],
          equipment: [{ "equipment-id": "eq_boltrifle", "equipment-name": "Bolt-Action Rifle" }],
        },
      ],
    });
    const parsedNaval = parseTrenchCompanionWarband(navalJson, v1_0Ruleset);
    assert.equal(parsedNaval.ok, true);
    if (!parsedNaval.ok) return;
    assert.equal(
      parsedNaval.warband.inferredFactionId,
      "fc_hereticlegion_fv_hereticnavalraiders",
      "rl_fastaslightning must infer Heretic Naval Raiders"
    );
  });

  it("2. resolves all aliases, 6 repaired weapons, Methodius Shrine 0D Autocannon, Saint's Reliquary & 14 injuries", () => {
    const cat = v1_0Ruleset.catalog;

    // Model aliases
    assert.equal(resolveCatalogModel(cat, "md_yuzbasicaptain_mv_silahdar")?.id, "md_silahdar");
    assert.equal(resolveCatalogModel(cat, "md_mamlukfaris_mv_sipahi")?.id, "md_sipahi");
    assert.equal(resolveCatalogModel(cat, "md_wretched_court")?.id, "md_wretched");

    // Equipment aliases
    assert.equal(resolveCatalogEquipment(cat, "eq_warwolfchainmaw")?.id, "eq_chainsawmouth");
    assert.equal(resolveCatalogEquipment(cat, "eq_masterworksjezzail")?.id, "eq_masterworkjezzail");
    assert.equal(
      resolveCatalogEquipment(cat, "eq_supremepontiffcrucifix")?.id,
      "eq_supremepontiffscrucifix"
    );

    // Goetic upgrade prefix stripping
    assert.equal(resolveCatalogUpgrade(cat, "up_goetic_rainingblood")?.id, "up_rainingblood");
    assert.equal(
      resolveCatalogUpgrade(cat, "up_goetic_sloth_dispassionategaze")?.id,
      "up_dispassionategaze"
    );
    assert.equal(
      resolveCatalogUpgrade(cat, "up_goetic_wrath_undocreation")?.id,
      "up_undocreation"
    );

    // All 14 truncated injury mappings
    const expectedInjuries: Record<string, string> = {
      in_chestwound: "in_chest",
      in_muscledamage: "in_muscle",
      in_handwound: "in_hand",
      in_headwound: "in_head",
      in_legwound: "in_leg",
      in_minorwound: "in_minor",
      in_darkmemory: "in_dark",
      in_bitterlessons: "in_bitter",
      in_expensivetreatment: "in_expensive",
      in_severenervedamage: "in_severe",
      in_lostarm: "in_lost",
      in_lostaneye: "in_lostan",
      in_facialscar: "in_prominent",
      in_fullrecovery: "in_fullrecovery",
    };
    for (const [tcId, catId] of Object.entries(expectedInjuries)) {
      assert.equal(
        resolveCatalogInjury(cat, tcId)?.id,
        catId,
        `Injury alias ${tcId} -> ${catId} must resolve`
      );
      const det = resolveRuleEntryDetails(cat, "injuries", { id: tcId, name: tcId });
      assert.equal(det.id, catId);
    }

    // Build combat arena verifying all 6 repaired weapons + Unarmed No-Penalty + Methodius Shrine 0D Autocannon + Saint's Reliquary
    const store = new EngineStore(v1_0Ruleset);
    const spawnWithEq = (
      idLabel: string,
      modelId: string,
      eqIds: Array<{ id: string; name: string }>,
      stats = { meleeDice: 1, rangedDice: 1, armour: 0 },
      extraKeywords: string[] = []
    ) =>
      store.spawnUnit({
        side: "south",
        code: idLabel,
        name: idLabel,
        modelId,
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.5,
        move: 6,
        fly: false,
        x: 10,
        y: 10,
        keywords: extraKeywords,
        stats,
        loadout: {
          equipment: eqIds,
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: extraKeywords.map((k) => ({ id: k, name: k })),
        },
      });

    const wolfId = spawnWithEq("WW", "md_warwolfassaultbeast", [
      { id: "eq_warwolfchainmaw", name: "Chain Maw" },
    ]);
    const jezzailId = spawnWithEq("MJ", "md_silahdar", [
      { id: "eq_masterworksjezzail", name: "Masterworks Jezzail" },
    ]);
    const mamlukId = spawnWithEq("MG", "md_mamlukfaris", [
      { id: "eq_mamlukgreatsword", name: "Mamluk Greatsword" },
    ]);
    const guardianId = spawnWithEq("SG", "md_scriptureguardian", [
      { id: "eq_vengefulscripture", name: "Vengeful Scripture" },
    ]);
    const bioId = spawnWithEq("CB", "md_combatbiologist", [
      { id: "eq_vivisector", name: "Vivisector" },
    ]);
    const obsId = spawnWithEq("OB", "md_observer", [
      { id: "eq_spearofthesynod", name: "Spear of the Synod" },
    ]);
    const golemId = spawnWithEq("GL", "md_homunculus", [
      { id: "eq_unarmed_nopenalty", name: "Unarmed" },
    ]);
    const shrineId = spawnWithEq(
      "MS",
      "md_anchoriteshrine_saintmethodius",
      [{ id: "eq_autocannon", name: "Autocannon" }],
      { meleeDice: 2, rangedDice: 0, armour: -3 },
      ["CHANTS ECHOING ACROSS THE BATTLEFIELD. THIS TOUGH"]
    );

    const state = store.getState();

    // Verify all 6 weapons + penalty-free unarmed + Methodius Shrine Autocannon generate working combat actions
    const wolfActions = extractUnitCombatActions(state, v1_0Ruleset, wolfId, { ignoreActivationLocks: true });
    assert.ok(wolfActions.some((a) => a.isMeleeAttack && a.sourceId === "eq_chainsawmouth"), "Chain Maw must resolve to melee attack");

    const jezzailActions = extractUnitCombatActions(state, v1_0Ruleset, jezzailId, { ignoreActivationLocks: true });
    assert.ok(jezzailActions.some((a) => a.isRangedAttack && a.sourceId === "eq_masterworkjezzail" && a.rangeInches === 36), "Masterwork Jezzail must resolve to 36\" ranged attack");

    const mamlukActions = extractUnitCombatActions(state, v1_0Ruleset, mamlukId, { ignoreActivationLocks: true });
    const mgAct = mamlukActions.find((a) => a.isMeleeAttack && a.sourceId === "eq_mamlukgreatsword");
    assert.ok(mgAct, "Mamluk Greatsword must resolve to melee attack");
    assert.equal(mgAct!.parsed.hasHeavy, false, "Mamluk Greatsword must NOT have HEAVY");
    assert.equal(mgAct!.parsed.injuryDiceMod, 1, "Mamluk Greatsword must grant +1 INJURY DICE");

    const guardianActions = extractUnitCombatActions(state, v1_0Ruleset, guardianId, { ignoreActivationLocks: true });
    const vsAct = guardianActions.find((a) => a.isRangedAttack && a.sourceId === "eq_vengefulscripture");
    assert.ok(vsAct && vsAct.rangeInches === 18 && vsAct.parsed.hasAssault && vsAct.parsed.hasIgnoreCover, "Vengeful Scripture must resolve to 18\" ASSAULT + IGNORE COVER ranged attack");

    const bioActions = extractUnitCombatActions(state, v1_0Ruleset, bioId, { ignoreActivationLocks: true });
    const vivAct = bioActions.find((a) => a.isMeleeAttack && a.sourceId === "eq_vivisector");
    assert.ok(vivAct && vivAct.parsed.hasBlock && vivAct.parsed.hasCumbersome, "Vivisector must resolve to BLOCK + CUMBERSOME melee attack");

    const obsActions = extractUnitCombatActions(state, v1_0Ruleset, obsId, { ignoreActivationLocks: true });
    const sosAct = obsActions.find((a) => a.isMeleeAttack && a.sourceId === "eq_spearofthesynod");
    assert.ok(sosAct && sosAct.parsed.hasBlock && sosAct.parsed.cleaveCount === 2, "Spear of the Synod must resolve to BLOCK + CLEAVE 2 melee attack");

    const golemActions = extractUnitCombatActions(state, v1_0Ruleset, golemId, { ignoreActivationLocks: true });
    const unAct = golemActions.find((a) => a.isMeleeAttack && a.sourceId === "eq_unarmed_nopenalty");
    assert.ok(unAct && unAct.parsed.actionDiceMod === 0 && unAct.parsed.injuryDiceMod === 0, "eq_unarmed_nopenalty must produce 0D penalty-free unarmed melee");

    // Methodius Shrine: 0D ranged generates Autocannon Shoot action AND corrupted THIS TOUGH -> TOUGH
    const shrineProfile = store.findUnitProfile(shrineId)!;
    const shrineKws = resolveEffectiveUnitKeywords(state, v1_0Ruleset.catalog, "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius", shrineProfile);
    assert.equal(shrineKws.has("TOUGH"), true, "Corrupted THIS TOUGH must normalize to TOUGH");
    const shrineActions = extractUnitCombatActions(state, v1_0Ruleset, shrineId, { ignoreActivationLocks: true });
    assert.ok(shrineActions.some((a) => a.isRangedAttack && a.sourceId === "eq_autocannon"), "Saint Methodius Shrine with 0D ranged must generate Autocannon ranged attack");

    // Saint's Reliquary: grants TOUGH, removes INFILTRATOR, and enemy attacks targeting bearer ignore Cover
    const reliquaryStore = new EngineStore(v1_0Ruleset);
    reliquaryStore.spawnTerrain({
      presetId: "low_wall",
      points: [
        { x: 14, y: 12 },
        { x: 16, y: 12 },
        { x: 16, y: 12.6 },
        { x: 14, y: 12.6 },
      ],
    });
    const shooterId = reliquaryStore.spawnUnit({
      side: "south",
      code: "SH",
      name: "Shooter",
      modelId: "md_yeoman",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 15,
      y: 6,
      stats: { meleeDice: 0, rangedDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_boltrifle", name: "Bolt-Action Rifle" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const bearerId = reliquaryStore.spawnUnit({
      side: "north",
      code: "RB",
      name: "Relic Bearer",
      modelId: "md_lieutenant",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 15,
      y: 13.4,
      keywords: ["ELITE", "INFILTRATOR"],
      stats: { meleeDice: 2, rangedDice: 2, armour: -1 },
      loadout: {
        equipment: [{ id: "eq_saintsreliquary", name: "Saint's Reliquary" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [
          { id: "kw_elite", name: "ELITE" },
          { id: "kw_infiltrator", name: "INFILTRATOR" },
        ],
      },
    });
    const relState = reliquaryStore.getState();
    const bearerKws = resolveEffectiveUnitKeywords(relState, v1_0Ruleset.catalog, "fc_newantioch", reliquaryStore.findUnitProfile(bearerId)!);
    assert.equal(bearerKws.has("TOUGH"), true, "Saint's Reliquary must grant TOUGH");
    assert.equal(bearerKws.has("INFILTRATOR"), false, "Saint's Reliquary must remove INFILTRATOR");

    const shootAct = extractUnitCombatActions(relState, v1_0Ruleset, shooterId, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const prevVsBearer = buildCombatPreviewContext({
      state: relState,
      ruleset: v1_0Ruleset,
      attackerId: shooterId,
      action: shootAct,
      targetUnitId: bearerId,
    })!;
    assert.ok(prevVsBearer, "Combat preview vs reliquary bearer must resolve");
    assert.equal(
      prevVsBearer.actionModifiers.some((m) => m.label === "Cover"),
      false,
      "Enemy attack targeting Saint's Reliquary bearer must ignore Cover (-1D suppressed)"
    );
  });

  it("3. honors IGNORE OFF-HAND WEAPON (0D off-hand penalty on bearer vs -1D on standard model)", () => {
    const store = new EngineStore(v1_0Ruleset);

    const dualBearerId = store.spawnUnit({
      side: "south",
      code: "DV",
      name: "Dervish",
      modelId: "md_dervish",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 10,
      y: 10,
      stats: { meleeDice: 1, rangedDice: 1, armour: 0 },
      keywords: ["IGNORE OFF-HAND WEAPON"],
      loadout: {
        equipment: [
          { id: "eq_sword", name: "Sword", count: 2 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [
          { id: "kw_ignoremodifieroff-hand_weapon", name: "IGNORE OFF-HAND WEAPON" },
        ],
      },
    });

    const stdUnitId = store.spawnUnit({
      side: "south",
      code: "ST",
      name: "Standard Duelist",
      modelId: "md_yeoman",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 10,
      y: 12,
      stats: { meleeDice: 0, rangedDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_sword", name: "Sword", count: 2 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    const enemyId = store.spawnUnit({
      side: "north",
      code: "EN",
      name: "Target",
      modelId: "md_heretictrooper",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 11.4,
      y: 10.8,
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

    const baseState = store.getState();

    // Simulate active activation with 1 primary melee swing already taken so 2nd sword is Off-Hand
    const bearerActions = extractUnitCombatActions(
      {
        ...baseState,
        activeActivation: {
          unitId: dualBearerId,
          refereeOverride: false,
          downDecision: "stay_down",
          stoodUpFromDown: false,
          movementSlot: null,
          moveAllowanceInches: 6,
          moveUsedInches: 0,
          chargeTargetIds: [],
          chargeBonusRoll: null,
          dashAttempted: false,
          dashPassed: false,
          dashFailedEndPending: false,
          dashAllowanceInches: 6,
          dashUsedInches: 0,
          activeDragMode: "idle",
          shootUsed: false,
          shootWasAssault: false,
          shootWasHeavy: false,
          fightUsed: true,
          fightWeaponsUsed: ["eq_sword#0_0"],
          spellsCastIds: [],
          taediumRiskyPending: false,
          appliedTriggers: [],
        },
      },
      v1_0Ruleset,
      dualBearerId
    );
    const bearerOffHand = bearerActions.find((a) => a.isMeleeAttack && a.isOffHand);
    assert.ok(bearerOffHand, "Bearer must have an off-hand melee action");

    const bearerPreview = buildCombatPreviewContext({
      state: baseState,
      ruleset: v1_0Ruleset,
      attackerId: dualBearerId,
      action: bearerOffHand!,
      targetUnitId: enemyId,
    })!;
    assert.ok(bearerPreview);
    assert.equal(
      bearerPreview.actionModifiers.some((m) => m.label === "Off-Hand Weapon"),
      false,
      "IGNORE OFF-HAND WEAPON must suppress Off-Hand -1D penalty"
    );

    const stdActions = extractUnitCombatActions(
      {
        ...baseState,
        activeActivation: {
          unitId: stdUnitId,
          refereeOverride: false,
          downDecision: "stay_down",
          stoodUpFromDown: false,
          movementSlot: null,
          moveAllowanceInches: 6,
          moveUsedInches: 0,
          chargeTargetIds: [],
          chargeBonusRoll: null,
          dashAttempted: false,
          dashPassed: false,
          dashFailedEndPending: false,
          dashAllowanceInches: 6,
          dashUsedInches: 0,
          activeDragMode: "idle",
          shootUsed: false,
          shootWasAssault: false,
          shootWasHeavy: false,
          fightUsed: true,
          fightWeaponsUsed: ["eq_sword#0_0"],
          spellsCastIds: [],
          taediumRiskyPending: false,
          appliedTriggers: [],
        },
      },
      v1_0Ruleset,
      stdUnitId
    );
    const stdOffHand = stdActions.find((a) => a.isMeleeAttack && a.isOffHand);
    assert.ok(stdOffHand, "Standard dual-wielder must have an off-hand melee action");
    const stdPreview = buildCombatPreviewContext({
      state: baseState,
      ruleset: v1_0Ruleset,
      attackerId: stdUnitId,
      action: stdOffHand!,
      targetUnitId: enemyId,
    })!;
    assert.ok(stdPreview);
    assert.equal(
      stdPreview.actionModifiers.some((m) => m.label === "Off-Hand Weapon" && m.value === -1),
      true,
      "Standard model without IGNORE OFF-HAND WEAPON must still receive -1D Off-Hand penalty"
    );
  });

  it("4. generates amber Unscripted in v0.1 notices & exact approved faction lore quips across all 7 buckets", () => {
    const emptyLoadout = {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    };

    const cases: Array<{
      label: string;
      factionId: string;
      loadout: typeof emptyLoadout;
      expectedQuip: string;
    }> = [
      {
        label: "Sultanate Set Mine (M8C.1 dynamic-terrain parked)",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        loadout: {
          ...emptyLoadout,
          abilities: [{ id: "ab_setmine", name: "Set Mine" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.sultanate_assassins,
      },
      {
        label: "Court Undo Creation",
        factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
        loadout: {
          ...emptyLoadout,
          upgrades: [{ id: "up_goetic_wrath_undocreation", name: "Undo Creation" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.court,
      },
      {
        label: "Great Hunger Strain",
        factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
        loadout: {
          ...emptyLoadout,
          upgrades: [{ id: "up_strain_graspingmaw", name: "Grasping Maw" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.black_grail,
      },
      {
        label: "Trench Pilgrims Broken on the Wheel",
        factionId: "fc_trenchpilgrim",
        loadout: {
          ...emptyLoadout,
          abilities: [{ id: "ab_brokenonthewheel", name: "Broken on the Wheel" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.trench_pilgrims,
      },
      {
        label: "Heretic Tormentor Chain",
        factionId: "fc_hereticlegion",
        loadout: {
          ...emptyLoadout,
          equipment: [{ id: "eq_tormentorchain", name: "Tormentor Chain" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.heretic_legion,
      },
      {
        label: "Papal States Sacrament",
        factionId: "fc_newantioch_fv_papalstatesinterventionforce",
        loadout: {
          ...emptyLoadout,
          abilities: [{ id: "ab_theammunitionsacrement", name: "The Ammunition Sacrement" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.new_antioch,
      },
      {
        label: "Campaign Skills & Exploration (non-trauma training quip)",
        factionId: "fc_newantioch",
        loadout: {
          ...emptyLoadout,
          equipment: [{ id: "eq_knighthood", name: "Knighthood" }],
          advancements: [{ id: "sk_standfirm", name: "Stand Firm" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.campaign_training,
      },
      {
        label: "Campaign Battle Scars / Injuries (trauma quip)",
        factionId: "fc_newantioch",
        loadout: {
          ...emptyLoadout,
          injuries: [{ id: "in_handwound", name: "Hand Wound" }],
        },
        expectedQuip: UNSCRIPTED_LORE_QUIPS.campaign_catchall,
      },
    ];

    for (const c of cases) {
      const notices = classifyUnitUnscriptedNotices({
        loadout: c.loadout,
        factionId: c.factionId,
      });
      assert.ok(notices.length >= 1, `${c.label} must produce at least 1 unscripted notice`);
      assert.equal(notices[0].banner, UNSCRIPTED_BASE_BANNER);
      assert.equal(notices[0].quip, c.expectedQuip, `${c.label} must match exact approved quip`);
    }
  });

  it("5. supports 1-click Clipboard Paste import with graceful textarea fallback and stamps schemaVersion: 1 on bugReport JSON", async () => {
    const sampleWarbandJson = JSON.stringify({
      schemaVersion: 1,
      "warband-id": 229857,
      "warband-name": "Nedasemi",
      "ducat-rating": 1400,
      "glory-rating": 5,
      models: Array.from({ length: 13 }, (_, i) => ({
        "model-id": "md_wretched_court",
        "model-name": "Wretched",
        name: `Wretched ${i + 1}`,
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
      })),
    });

    // Happy path: clipboard readText succeeds with valid JSON
    const okRes = await attemptClipboardWarbandImport(v1_0Ruleset, {
      readClipboardText: async () => sampleWarbandJson,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.fallbackToTextarea, false);
    assert.equal(okRes.statusText, 'Loaded "Nedasemi" • 13 models');
    assert.equal(okRes.warband?.models.length, 13);

    // Permission blocked path -> triggers inline textarea fallback
    const blockedRes = await attemptClipboardWarbandImport(v1_0Ruleset, {
      readClipboardText: async () => {
        throw new Error("NotAllowedError");
      },
    });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.fallbackToTextarea, true);

    // Non-JSON clipboard path -> triggers inline textarea fallback
    const badTextRes = await attemptClipboardWarbandImport(v1_0Ruleset, {
      readClipboardText: async () => "not json at all",
    });
    assert.equal(badTextRes.ok, false);
    assert.equal(badTextRes.fallbackToTextarea, true);

    // BugReport JSON export stamps `"schemaVersion": 1`
    const blankState = createBlankMatchState(v1_0Ruleset);
    const bundle = buildBugReportBundle(blankState, "Campaign check", v1_0Ruleset);
    assert.equal(bundle.schemaVersion, 1, "BugReportBundle must stamp schemaVersion: 1");
    assert.equal(blankState.schemaVersion, 1, "MatchState export must stamp schemaVersion: 1");
  });

  it("6. conditional local 12-warband campaign sweep: parses, deploys all 150 models, verifies sub-factions & steps 1 deterministic activation per warband", () => {
    const campaignDir = path.resolve("tests/fixtures/campaign");
    if (!fs.existsSync(campaignDir)) {
      return;
    }

    const files = fs
      .readdirSync(campaignDir)
      .filter((f) => /^warband_\d+\.json$/i.test(f))
      .sort();

    assert.equal(files.length, 12, "Expected 12 local campaign warband_*.json fixtures");

    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const opponentPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      "new_antioch_800",
      "north"
    );

    let totalModels = 0;
    let totalActivationsStepped = 0;

    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      const raw = fs
        .readFileSync(path.join(campaignDir, file), "utf8")
        .replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, v1_0Ruleset, []);
      assert.equal(parsed.ok, true, `${file} failed to parse: ${parsed.ok ? "" : parsed.error}`);
      if (!parsed.ok) continue;

      const wb = parsed.warband;
      totalModels += wb.models.length;

      // Exact sub-faction assertion
      if (EXPECTED_CAMPAIGN_SUBFACTIONS[file]) {
        assert.equal(
          wb.inferredFactionId,
          EXPECTED_CAMPAIGN_SUBFACTIONS[file],
          `${file} ("${wb.warbandName}") expected sub-faction ${EXPECTED_CAMPAIGN_SUBFACTIONS[file]}, got ${wb.inferredFactionId}`
        );
      }

      // Deploy all models into a live EngineStore and check combat action extraction
      const store = new EngineStore(v1_0Ruleset);
      const deployedIds = store.deployImportedWarband({
        side: "south",
        warbandName: wb.warbandName,
        faction: wb.inferredFactionId,
        mode: "replace_side",
        units: wb.models.map((m) => ({
          ...stagedModelToDeployUnit(m),
          factionId: wb.inferredFactionId,
        })),
      });
      assert.equal(deployedIds.length, wb.models.length, `${file} must deploy all models`);

      const deployState = store.getState();
      for (const uid of deployedIds) {
        const actions = extractUnitCombatActions(deployState, v1_0Ruleset, uid, {
          ignoreActivationLocks: true,
        });
        assert.ok(Array.isArray(actions), `${file} unit ${uid} combat action extraction must succeed`);
      }

      // Build a deterministic match state and step through deployment + 1 full activation without throwing
      const southProfiles: UnitProfile[] = wb.models.map((m, mIdx) => ({
        id: `c_${idx}_${mIdx}`,
        code: m.code,
        name: m.customName,
        unitType: m.modelName,
        unitTypeLabel: m.modelName,
        ...(m.modelId ? { modelId: m.modelId } : {}),
        ...(wb.inferredFactionId ? { factionId: wb.inferredFactionId } : {}),
        side: "south",
        base: structuredClone(m.base),
        silhouetteHeight: m.silhouetteHeight,
        move: m.move,
        fly: m.fly,
        keywords: [...m.keywords],
        auras: m.auras.map((a) => ({ ...a })),
        stats: structuredClone(m.stats),
        rangedDice: m.stats.rangedDice,
        meleeDice: m.stats.meleeDice,
        armour: m.stats.armour,
        ducats: m.stats.costDucats,
        glory: m.stats.costGlory,
        loadout: structuredClone(m.loadout),
      }));

      let matchState = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
      initializeScenarioMatch(matchState, v1_0Ruleset, descriptor, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: descriptor.id,
          scenarioName: descriptor.name,
          seed: 4200 + idx,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
          controllers: { south: "ai", north: "ai" },
        },
        terrain: [],
        deploymentZones: [
          {
            id: "dz_south",
            side: "south",
            label: "South DZ",
            points: [
              { x: 0, y: 0 },
              { x: 36, y: 0 },
              { x: 36, y: 8 },
              { x: 0, y: 8 },
            ],
          },
          {
            id: "dz_north",
            side: "north",
            label: "North DZ",
            points: [
              { x: 0, y: 28 },
              { x: 36, y: 28 },
              { x: 36, y: 36 },
              { x: 0, y: 36 },
            ],
          },
        ],
        scenarioMarkers: [
          {
            id: "obj_center",
            label: "Center Objective",
            kind: "objective",
            x: 18,
            y: 18,
            z: 0,
            controlledBy: "neutral",
          },
        ],
        southRoster: {
          name: wb.warbandName,
          faction: wb.inferredFactionId,
          profiles: southProfiles,
        },
        northRoster: {
          name: opponentPreset.name,
          faction: opponentPreset.faction,
          profiles: structuredClone(opponentPreset.profiles),
        },
      });

      let completedActivation = false;
      let guard = 0;
      while (guard < 160 && !completedActivation) {
        guard += 1;
        const awaiting = getAwaitingSide(matchState, v1_0Ruleset);
        if (!awaiting) break;
        const decision = chooseNextMatchAction(matchState, awaiting, {
          ruleset: v1_0Ruleset,
        });
        assert.ok(decision?.packet, `${file}: AI must propose a valid next action in phase ${matchState.scenarioState?.phase}`);
        const prevPhase = matchState.scenarioState?.phase;
        const applied = applyMatchAction(matchState, decision.packet, v1_0Ruleset, descriptor);
        assert.equal(
          applied.ok,
          true,
          `${file}: action ${decision.packet.type} failed in phase ${prevPhase}: ${applied.reason ?? ""}`
        );
        matchState = applied.state;
        if (
          decision.packet.type === "end_activation" ||
          decision.packet.type === "pass_activation"
        ) {
          completedActivation = true;
          totalActivationsStepped += 1;
        }
      }
      assert.equal(
        completedActivation,
        true,
        `${file}: must complete at least 1 full activation within ${guard} steps (phase=${matchState.scenarioState?.phase})`
      );
    }

    assert.equal(totalModels, 150, "12 local campaign warbands should total 150 models");
    assert.equal(totalActivationsStepped, 12, "All 12 warbands must complete 1 deterministic activation");
  });

  it("7. Milestone 4D: Serpent Assault Gun GAS+HEAVY(+CUMBERSOME in Sloth), Restraining Muzzle zero double-dip, & Slothful 2-ACTION cap + +1D vs Activated", () => {
    const cat = v1_0Ruleset.catalog;

    // A) Serpent Assault Gun v1.1 profile + GAS extra Blood Marker + Sloth Acedian CUMBERSOME
    const sagDef = resolveCatalogEquipment(cat, "eq_serpentassaultgun");
    assert.ok(sagDef);
    assert.equal(sagDef.rangeInches, 36);
    assert.deepEqual(sagDef.keywords, ["ASSAULT", "AUTOMATIC 2", "GAS", "HEAVY"]);

    // All 7 Sin Yoke abilities have clean v1.1 rules text in catalog
    for (const abId of [
      "ab_slothful",
      "ab_prideful",
      "ab_greedy",
      "ab_lustful",
      "ab_envious",
      "ab_gluttonous",
      "ab_wrathful",
    ]) {
      const det = resolveRuleEntryDetails(cat, "abilities", { id: abId, name: abId });
      assert.ok(det.rulesText.length > 20, `${abId} must have concise v1.1 rulesText`);
    }

    // B) Trench Companion import of Sloth warband with:
    //    - Praetor carrying Serpent Assault Gun + dummy `ab_goeticpower` (Non Pavebo Goetic detection preserved)
    //    - Muzzled Yoke Fiend "Sniper" with TC-baked `"stat-ranged": 1` (MUST shoot at +1D total, NOT +2D!)
    //    - Unmuzzled Slothful Yoke Fiend with Torture Instrument + Arquebus
    //    - Wretched target
    const slothCampaignJson = JSON.stringify({
      "warband-id": 229857,
      "warband-name": "Nedasemi",
      "ducat-rating": 1400,
      "glory-rating": 5,
      models: [
        {
          "model-id": "md_praetor",
          "model-name": "Praetor",
          name: "Lord Belphagor",
          "stat-move": '8"/Flying',
          "stat-melee": "+3",
          "stat-ranged": "+3",
          "stat-armour": "-2",
          cost: { ducats: 220, glory: 0 },
          equipment: [
            { "equipment-id": "eq_serpentassaultgun", "equipment-name": "Serpent Assault Gun" },
            { "equipment-id": "eq_reinforcedarmour", "equipment-name": "Reinforced Armour" },
          ],
          abilities: [
            { "ability-id": "ab_beaconofcorruption", "ability-name": "Beacon of Corruption" },
            { "ability-id": "ab_goeticpower", "ability-name": "Goetic Power" },
          ],
          upgrades: [{ "upgrade-id": "up_goetic_sloth_entropysarrow", "upgrade-name": "Entropy's Arrow" }],
          keywords: [
            { "keyword-id": "kw_court", "keyword-name": "THE COURT" },
            { "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" },
            { "keyword-id": "kw_elite", "keyword-name": "ELITE" },
            { "keyword-id": "kw_strong", "keyword-name": "STRONG" },
          ],
        },
        {
          "model-id": "md_yokefiend",
          "model-name": "Yoke Fiend",
          name: "Sniper",
          "stat-move": '6"/Infantry',
          "stat-melee": "+1",
          "stat-ranged": "1", // Trench Companion bakes Brought to Heel (+1D) into stat-ranged!
          "stat-armour": "0",
          cost: { ducats: 70, glory: 0 },
          equipment: [
            { "equipment-id": "eq_ophidianrifle", "equipment-name": "Ophidian Rifle" },
            { "equipment-id": "eq_restrainingmuzzle", "equipment-name": "Restraining Muzzle" },
          ],
          keywords: [
            { "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" },
            { "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" },
          ],
        },
        {
          "model-id": "md_yokefiend",
          "model-name": "Yoke Fiend",
          name: "Languid Torturer",
          "stat-move": '6"/Infantry',
          "stat-melee": "+1",
          "stat-ranged": "0",
          "stat-armour": "0",
          cost: { ducats: 53, glory: 0 },
          equipment: [
            { "equipment-id": "eq_tortureinstrument", "equipment-name": "Torture Instrument" },
            { "equipment-id": "eq_arquebus", "equipment-name": "Arquebus" },
          ],
          abilities: [{ "ability-id": "ab_slothful", "ability-name": "Slothful" }],
          keywords: [
            { "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" },
            { "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" },
          ],
        },
        {
          "model-id": "md_wretched_court",
          "model-name": "Wretched",
          name: "Thrall",
          "stat-move": '6"/Infantry',
          "stat-melee": "-1",
          "stat-ranged": "-1",
          "stat-armour": "0",
          cost: { ducats: 21, glory: 0 },
          equipment: [{ "equipment-id": "eq_trenchknife", "equipment-name": "Trench Knife" }],
          keywords: [{ "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" }],
        },
      ],
    });

    const parsed = parseTrenchCompanionWarband(slothCampaignJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(
      parsed.warband.inferredFactionId,
      "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
    );

    // Imported Muzzled Yoke Fiend "Sniper" must normalize baked stat-ranged 1 -> 0 base
    const sniperStaged = parsed.warband.models.find((m) => m.customName === "Sniper")!;
    assert.equal(
      sniperStaged.stats.rangedDice,
      0,
      "Imported Muzzled Yoke Fiend must normalize TC-baked +1D back to base 0D"
    );

    const store = new EngineStore(v1_0Ruleset);
    const [praetorId, sniperId, torturerId, wretchedId] = store.deployImportedWarband({
      side: "south",
      warbandName: parsed.warband.warbandName,
      faction: parsed.warband.inferredFactionId,
      mode: "replace_side",
      units: parsed.warband.models.map((m) => ({
        ...stagedModelToDeployUnit(m),
        factionId: parsed.warband.inferredFactionId,
      })),
    });

    const enemyId = store.spawnUnit({
      side: "north",
      code: "EN",
      name: "Enemy Trooper",
      modelId: "md_yeoman",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      x: 10,
      y: 18,
      keywords: ["NEW ANTIOCH"],
      stats: { rangedDice: 0, meleeDice: 0, armour: 0 },
      loadout: {
        equipment: [{ id: "eq_boltrifle", name: "Bolt-Action Rifle" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [{ id: "kw_newantioch", name: "NEW ANTIOCH" }],
      },
    });

    // Position units cleanly: Praetor & Sniper at short range (10" away), Torturer within 1" of Wretched
    store.moveUnit(praetorId, 10, 8, { commit: true });
    store.moveUnit(sniperId, 14, 10, { commit: true });
    store.moveUnit(torturerId, 20, 8, { commit: true });
    store.moveUnit(wretchedId, 21.5, 8, { commit: true });

    const st = store.getState();

    // 1. Praetor Goetic detection (for Non Pavebo) stays true & Serpent Assault Gun carries GAS + HEAVY + Sloth CUMBERSOME
    const praetorProf = store.findUnitProfile(praetorId)!;
    assert.equal(unitHasAnyGoeticPower(praetorProf, cat), true);
    const effSag = resolveEffectiveEquipmentProfile(
      cat,
      "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      praetorProf,
      "eq_serpentassaultgun"
    )!;
    assert.ok(effSag.keywords.includes("GAS"));
    assert.ok(effSag.keywords.includes("HEAVY"));
    assert.ok(effSag.keywords.includes("CUMBERSOME"));

    const praetorActions = extractUnitCombatActions(st, v1_0Ruleset, praetorId, {
      ignoreActivationLocks: true,
    });
    const sagAction = praetorActions.find((a) => a.sourceId === "eq_serpentassaultgun")!;
    assert.ok(sagAction);
    assert.equal(sagAction.parsed.hasGas, true, "Serpent Assault Gun combat action must have GAS");
    assert.equal(sagAction.parsed.hasHeavy, true, "Serpent Assault Gun combat action must have HEAVY");
    assert.equal(sagAction.parsed.hasAssault, true);
    assert.equal(sagAction.parsed.automaticCount, 2);

    // Resolve a hit that rolls Minor Hit (1+1 = 2 on 0 Armour) -> 1 Minor Hit Blood + 1 GAS rider Blood = 2 total!
    const sagOutcome = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: praetorId,
      action: sagAction,
      targetUnitId: enemyId,
      manualActionDice: [5, 4, 3, 2, 1],
      perTargetDecisions: {
        [enemyId]: { manualInjuryDice: [1, 1] },
      },
    });
    assert.equal(sagOutcome.legal, true, sagOutcome.illegalReason ?? "");
    assert.equal(sagOutcome.targetInjuries.length, 1);
    assert.equal(sagOutcome.targetInjuries[0].injury.rollBloodGenerated, 1);
    assert.equal(
      sagOutcome.targetInjuries[0].injury.riderBloodGenerated,
      1,
      "GAS rider must generate +1 extra Blood Marker against non-NEGATE GAS target"
    );
    assert.equal(
      sagOutcome.targetInjuries[0].injury.finalBloodPlacedOnTarget,
      2,
      "Minor Hit (1 Blood) + GAS (+1 extra Blood) must place 2 Blood Markers total"
    );

    // 2. Imported Muzzled Yoke Fiend "Sniper" rolls +1D total (NOT +2D!)
    const sniperActions = extractUnitCombatActions(st, v1_0Ruleset, sniperId, {
      ignoreActivationLocks: true,
    });
    const ophidianAction = sniperActions.find((a) => a.sourceId === "eq_ophidianrifle")!;
    assert.ok(ophidianAction);
    const sniperPreview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: sniperId,
      action: ophidianAction,
      targetUnitId: enemyId,
    })!;
    assert.equal(
      sniperPreview.totalActionDiceMod,
      1,
      `Imported Muzzled Yoke Fiend "Sniper" must shoot at +1D total (zero +2D double-dip), got modifiers: ${JSON.stringify(
        sniperPreview.actionModifiers
      )}`
    );

    // Even if a legacy saved Muzzled Yoke Fiend still has stats.rangedDice = 1, combat math defends against +2D double-dip!
    const legacyState = structuredClone(st);
    const legacySniper = legacyState.rosters.south.profiles.find((p) => p.id === sniperId)!;
    legacySniper.stats!.rangedDice = 1;
    const legacyPreview = buildCombatPreviewContext({
      state: legacyState,
      ruleset: v1_0Ruleset,
      attackerId: sniperId,
      action: ophidianAction,
      targetUnitId: enemyId,
    })!;
    assert.equal(
      legacyPreview.totalActionDiceMod,
      1,
      "Legacy saved Muzzled Yoke Fiend with baked rangedDice=1 must STILL roll +1D total"
    );

    // 3. Unmuzzled Slothful Yoke Fiend: +1D vs Activated targets (Ranged AND Torture vs Activated Wretched) + max 2 ACTIONS cap
    store.toggleUnitFlag(enemyId, "activated");
    store.toggleUnitFlag(wretchedId, "activated");
    const stAct = store.getState();

    const tortActions = extractUnitCombatActions(stAct, v1_0Ruleset, torturerId, {
      ignoreActivationLocks: true,
    });
    const arqAction = tortActions.find((a) => a.sourceId === "eq_arquebus" && a.isRangedAttack)!;
    const tortureAction = tortActions.find((a) => a.actionMode === "torture")!;
    assert.ok(arqAction && tortureAction);

    const slothRangedPreview = buildCombatPreviewContext({
      state: stAct,
      ruleset: v1_0Ruleset,
      attackerId: torturerId,
      action: arqAction,
      targetUnitId: enemyId,
    })!;
    assert.equal(
      slothRangedPreview.actionModifiers.some((m) => m.label === "Slothful (Target Activated)" && m.value === 1),
      true,
      "Slothful Yoke Fiend must get +1D Ranged vs an Activated enemy"
    );

    const slothTorturePreview = buildCombatPreviewContext({
      state: stAct,
      ruleset: v1_0Ruleset,
      attackerId: torturerId,
      action: tortureAction,
      targetUnitId: wretchedId,
    })!;
    assert.equal(
      slothTorturePreview.actionModifiers.some((m) => m.label === "Slothful (Target Activated)" && m.value === 1),
      true,
      "Slothful Yoke Fiend must get +1D on Torture ACTION vs an Activated Wretched"
    );

    // Enforce Slothful max 2 ACTIONS per Activation: Move (1) + Dash (2) -> Shoot & Fight/Torture LOCKED!
    const twoActState = structuredClone(stAct);
    twoActState.activeActivation = {
      unitId: torturerId,
      side: "south",
      startedDown: false,
      downDecision: "none",
      movementSlot: "move",
      activeDragMode: "move",
      moveAllowanceInches: 6,
      moveUsedInches: 3,
      chargeBonusRolled: null,
      chargeTargetIds: [],
      dashAttempted: true,
      dashPassed: true,
      dashAllowanceInches: 6,
      dashUsedInches: 2,
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: false,
      fightWeaponsUsed: [],
      spellsCastIds: [],
      taediumRiskyPending: false,
      appliedTriggers: [],
      refereeOverride: false,
    };
    const econ = evaluateActivationEconomy(twoActState, v1_0Ruleset, torturerId)!;
    assert.equal(econ.isSlothful, true);
    assert.equal(econ.actionsTaken, 2);
    assert.equal(econ.shootStatus.enabled, false, "Slothful must lock 3rd ACTION (Shoot) after Move + Dash");
    assert.match(econ.shootStatus.reason ?? "", /Slothful.*2 ACTIONS/i);
    assert.equal(econ.fightStatus.enabled, false, "Slothful must lock 3rd ACTION (Fight/Torture) after Move + Dash");

    const lockedCombatActions = extractUnitCombatActions(twoActState, v1_0Ruleset, torturerId);
    const lockedTorture = lockedCombatActions.find((a) => a.actionMode === "torture")!;
    assert.equal(lockedTorture.enabled, false, "extractUnitCombatActions must also disable 3rd ACTION for Slothful Yoke Fiend");
  });
});

/* ============================================================================
 * Minimal DOM Harness for MatchSetupModal & WarbandImportModal Unit Tests
 * ========================================================================== */

class MiniClassList {
  private set = new Set<string>();
  private el: MiniElement;

  constructor(el: MiniElement) {
    this.el = el;
  }

  _sync(raw: string): void {
    this.set = new Set(raw.trim().split(/\s+/).filter(Boolean));
  }

  private _flush(): void {
    this.el._className = [...this.set].join(" ");
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this._flush();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this._flush();
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this._flush();
    return next;
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function toCamelCase(attr: string): string {
  return attr.replace(/-([a-z0-9])/gi, (_, ch: string) => ch.toUpperCase());
}

class MiniElement {
  tagName: string;
  id = "";
  _className = "";
  classList: MiniClassList;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  children: MiniElement[] = [];
  private childNodes: Array<string | MiniElement> = [];
  parentNode: MiniElement | null = null;
  style: Record<string, string> = {
    left: "",
    top: "",
    right: "",
    bottom: "",
    transform: "",
  };
  disabled = false;
  checked = false;
  value = "";
  title = "";
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MiniClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = String(val ?? "");
    this.classList._sync(this._className);
  }

  get textContent(): string {
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  set textContent(val: string) {
    this.children = [];
    this.childNodes = [String(val ?? "")];
  }

  setAttribute(name: string, val: string): void {
    const key = name.toLowerCase();
    this.attributes.set(key, val);
    if (key === "id") this.id = val;
    else if (key === "class") this.className = val;
    else if (key === "disabled") this.disabled = true;
    else if (key === "checked") this.checked = true;
    else if (key === "value") this.value = val;
    else if (key === "title") this.title = val;
    else if (key.startsWith("data-")) {
      this.dataset[toCamelCase(key.slice(5))] = val;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((f) => f !== fn)
    );
  }

  dispatchEvent(ev: { type: string; target?: unknown }): void {
    const list = this.listeners.get(ev.type) ?? [];
    for (const fn of list) {
      fn({ ...ev, target: ev.target ?? this, currentTarget: this });
    }
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", target: this });
  }

  focus(): void {}
  select(): void {}

  contains(other: MiniElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 640, height: 480 };
  }

  set innerHTML(html: string) {
    this.children = [];
    this.childNodes = [];
    const voidTags = new Set(["input", "br", "hr", "img", "meta", "link"]);
    const stack: MiniElement[] = [this];
    const tokenRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(html)) !== null) {
      const full = match[0];
      if (full.startsWith("<!--")) continue;
      if (match[3] !== undefined) {
        const txt = decodeHtmlEntities(match[3]).replace(/\s+/g, " ").trim();
        if (txt) {
          stack[stack.length - 1].childNodes.push(txt);
        }
        continue;
      }
      const tag = match[1].toLowerCase();
      const rawAttrs = match[2] ?? "";
      if (full.startsWith("</")) {
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].tagName.toLowerCase() === tag) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const selfClosing = rawAttrs.trim().endsWith("/") || voidTags.has(tag);
      const el = new MiniElement(tag);
      const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        const aName = am[1];
        if (!aName || aName === "/") continue;
        const aVal = decodeHtmlEntities(am[2] ?? am[3] ?? am[4] ?? "");
        el.setAttribute(aName, aVal);
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) {
        stack.push(el);
      }
    }
  }

  private matchesSimpleSelector(selector: string): boolean {
    const sel = selector.trim();
    if (!sel) return false;
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    const attrEq = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrHas = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (attrHas) return this.attributes.has(attrHas[1].toLowerCase());
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }

  querySelectorAll<T = MiniElement>(selector: string): T[] {
    const results: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const child of node.children) {
        if (child.matchesSimpleSelector(selector)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results as unknown as T[];
  }

  querySelector<T = MiniElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }
}

function withMiniDom<T>(fn: (mount: HTMLElement) => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevHTMLEl = (globalThis as Record<string, unknown>).HTMLElement;

  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ position: "static" }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
  const mockDoc = {
    createElement: (tag: string) => new MiniElement(tag),
  };

  (globalThis as Record<string, unknown>).document = mockDoc;
  (globalThis as Record<string, unknown>).window = mockWin;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;

  try {
    const mount = new MiniElement("div") as unknown as HTMLElement;
    return fn(mount);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLEl;
  }
}

function buildSyntheticNedasemiJson(): string {
  // Exact Nedasemi campaign structure:
  // Exported Rating: 1400D / 5G
  // Total across 13 models: 1481D / 5G (Spillover: +81D / 0G)
  // #0..#6 + #10..#11 = 9 Active models totaling 1379D / 5G
  // #7 "Batt" (Wretched, 21D, Trench Knife) — custom nickname, kept Active (1379 + 21 = 1400D)
  // #8 "Wretched" (Wretched, 21D, Trench Knife) — generic duplicate, auto-benched
  // #9 "Wretched" (Wretched, 21D, Trench Knife) — generic duplicate, auto-benched
  // #12 "''Sniper''" (Yoke Fiend, 39D, Bolt-Action Rifle) — auto-benched (21 + 21 + 39 = 81D)
  return JSON.stringify({
    "warband-id": 229857,
    "warband-name": "Nedasemi",
    "ducat-bank": 18,
    "glory-bank": 1,
    "ducat-rating": 1400,
    "glory-rating": 5,
    models: [
      {
        "model-id": "md_praetor",
        "model-name": "Praetor",
        name: "Lord Belphagor",
        "stat-move": '8"/Flying',
        "stat-melee": "+3",
        "stat-ranged": "+3",
        "stat-armour": "-2",
        cost: { ducats: 265, glory: 0 },
        equipment: [{ "equipment-id": "eq_serpentassaultgun", "equipment-name": "Serpent Assault Gun" }],
        upgrades: [{ "upgrade-id": "up_goetic_sloth_entropysarrow", "upgrade-name": "Entropy's Arrow" }],
        keywords: [
          { "keyword-id": "kw_leader", "keyword-name": "LEADER" },
          { "keyword-id": "kw_elite", "keyword-name": "ELITE" },
        ],
      },
      {
        "model-id": "md_sorcerer",
        "model-name": "Sorcerer",
        name: "Malphas",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "+1",
        "stat-armour": "-1",
        cost: { ducats: 155, glory: 0 },
        equipment: [{ "equipment-id": "eq_standardarmour", "equipment-name": "Standard Armour" }],
        keywords: [{ "keyword-id": "kw_elite", "keyword-name": "ELITE" }],
      },
      {
        "model-id": "md_hellknight",
        "model-name": "Hell Knight",
        name: "Buer",
        "stat-move": '6"/Infantry',
        "stat-melee": "+2",
        "stat-ranged": "+1",
        "stat-armour": "-2",
        cost: { ducats: 170, glory: 0 },
        equipment: [{ "equipment-id": "eq_ophidianrifle", "equipment-name": "Ophidian Rifle" }],
        keywords: [{ "keyword-id": "kw_elite", "keyword-name": "ELITE" }],
      },
      {
        "model-id": "md_hellknight",
        "model-name": "Hell Knight",
        name: "Gusion",
        "stat-move": '6"/Infantry',
        "stat-melee": "+2",
        "stat-ranged": "+1",
        "stat-armour": "-2",
        cost: { ducats: 165, glory: 0 },
        equipment: [{ "equipment-id": "eq_hellblade", "equipment-name": "Hellblade" }],
        keywords: [{ "keyword-id": "kw_elite", "keyword-name": "ELITE" }],
      },
      {
        "model-id": "md_desecratedsaint_sloth",
        "model-name": "Desecrated Saint",
        name: "Saint of Sloth",
        "stat-move": '6"/Infantry',
        "stat-melee": "+3",
        "stat-ranged": "-",
        "stat-armour": "-3",
        cost: { ducats: 230, glory: 0 },
        equipment: [{ "equipment-id": "eq_greatsword", "equipment-name": "Great Sword" }],
        keywords: [{ "keyword-id": "kw_tough", "keyword-name": "TOUGH" }],
      },
      {
        "model-id": "md_hunterofthelefthandpath",
        "model-name": "Hunter of the Left-Hand Path",
        name: "Stalker",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "+2",
        "stat-armour": "-1",
        cost: { ducats: 145, glory: 0 },
        equipment: [{ "equipment-id": "eq_bowoflethe", "equipment-name": "Bow of Lethe" }],
        keywords: [{ "keyword-id": "kw_infiltrator", "keyword-name": "INFILTRATOR" }],
      },
      {
        "model-id": "md_yokefiend",
        "model-name": "Yoke Fiend",
        name: "Languid Guard",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "0",
        "stat-armour": "0",
        cost: { ducats: 92, glory: 0 },
        equipment: [{ "equipment-id": "eq_tortureinstrument", "equipment-name": "Torture Instrument" }],
        keywords: [{ "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" }],
      },
      {
        // #7: Custom nickname "Batt" — identical datasheet to #8 and #9, MUST stay Active!
        "model-id": "md_wretched_court",
        "model-name": "Wretched",
        name: "Batt",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_trenchknife", "equipment-name": "Trench Knife" }],
        keywords: [{ "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" }],
      },
      {
        // #8: Generic "Wretched" — MUST be auto-benched
        "model-id": "md_wretched_court",
        "model-name": "Wretched",
        name: "Wretched",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_trenchknife", "equipment-name": "Trench Knife" }],
        keywords: [{ "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" }],
      },
      {
        // #9: Generic "Wretched" — MUST be auto-benched
        "model-id": "md_wretched_court",
        "model-name": "Wretched",
        name: "Wretched",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_trenchknife", "equipment-name": "Trench Knife" }],
        keywords: [{ "keyword-id": "kw_unpromotable", "keyword-name": "UNPROMOTABLE" }],
      },
      {
        "model-id": "md_yokefiend",
        "model-name": "Yoke Fiend",
        name: "Muzzled Marksman",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "1",
        "stat-armour": "0",
        cost: { ducats: 87, glory: 0 },
        equipment: [
          { "equipment-id": "eq_ophidianrifle", "equipment-name": "Ophidian Rifle" },
          { "equipment-id": "eq_restrainingmuzzle", "equipment-name": "Restraining Muzzle" },
        ],
        keywords: [{ "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" }],
      },
      {
        "model-id": "md_goeticwarlock",
        "model-name": "Goetic Warlock",
        name: "Warlock Ally",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "+1",
        "stat-armour": "-2",
        cost: { ducats: 70, glory: 5 },
        equipment: [{ "equipment-id": "eq_reapingscythe", "equipment-name": "Reaping Scythe" }],
        keywords: [{ "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" }],
      },
      {
        // #12: 39D "''Sniper''" — MUST be auto-benched (21 + 21 + 39 = 81D spillover)
        "model-id": "md_yokefiend",
        "model-name": "Yoke Fiend",
        name: "''Sniper''",
        "stat-move": '6"/Infantry',
        "stat-melee": "+1",
        "stat-ranged": "0",
        "stat-armour": "0",
        cost: { ducats: 39, glory: 0 },
        equipment: [{ "equipment-id": "eq_boltrifle", "equipment-name": "Bolt-Action Rifle" }],
        keywords: [{ "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" }],
      },
    ],
  });
}

describe("Milestone 4E: Campaign Reserve Spillover Reconciliation & Active ↔ Bench Roster Picker", () => {
  it("1. unambiguously auto-benches datasheet-grouped reserves matching Nedasemi structure (keeps #7 Batt Active, benches #8, #9, #12)", () => {
    const parsed = parseTrenchCompanionWarband(
      buildSyntheticNedasemiJson(),
      v1_0Ruleset
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const wb = parsed.warband;
    assert.equal(wb.ducatRating, 1400);
    assert.equal(wb.gloryRating, 5);
    assert.equal(wb.totalModelDucats, 1481);
    assert.equal(wb.totalModelGlory, 5);
    assert.equal(wb.spilloverDucats, 81);
    assert.equal(wb.spilloverGlory, 0);
    assert.equal(wb.reserveResolution, "auto_matched");
    assert.equal(wb.autoBenchedCount, 3);

    const benchedIndices = wb.models
      .filter((m) => m.autoBenched)
      .map((m) => m.stagingIndex);
    assert.deepEqual(
      benchedIndices,
      [8, 9, 12],
      'Must auto-bench generic #8, #9 Wretched and #12 Sniper while keeping #7 "Batt" Active'
    );
    assert.equal(wb.models[7].customName, "Batt");
    assert.equal(wb.models[7].autoBenched, false);
    assert.equal(wb.models[7].checked, true);
    assert.equal(wb.models[8].checked, false);
    assert.equal(wb.models[9].checked, false);
    assert.equal(wb.models[12].checked, false);

    const activeModels = wb.models.filter((m) => !m.autoBenched);
    const benchModels = wb.models.filter((m) => m.autoBenched);
    assert.equal(activeModels.length, 10);
    assert.equal(benchModels.length, 3);
    assert.equal(
      activeModels.reduce((s, m) => s + (m.stats.costDucats ?? 0), 0),
      1400
    );
    assert.equal(
      activeModels.reduce((s, m) => s + (m.stats.costGlory ?? 0), 0),
      5
    );
    assert.equal(
      benchModels.reduce((s, m) => s + (m.stats.costDucats ?? 0), 0),
      81
    );
    assert.equal(
      benchModels.reduce((s, m) => s + (m.stats.costGlory ?? 0), 0),
      0
    );
  });

  it("2. refuses to guess on ambiguous spillover (60D Elite vs 2x 30D distinct Troops -> 0 auto-benched)", () => {
    const ambiguousJson = JSON.stringify({
      "warband-id": 5001,
      "warband-name": "Ambiguous Reserve Test",
      "ducat-rating": 200,
      "glory-rating": 0,
      models: [
        {
          "model-id": "md_lieutenant",
          "model-name": "Lieutenant",
          name: "Commander",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          "stat-ranged": "+2",
          "stat-armour": "-1",
          cost: { ducats: 140, glory: 0 },
          keywords: [{ "keyword-id": "kw_leader", "keyword-name": "LEADER" }],
        },
        {
          "model-id": "md_shocktrooper",
          "model-name": "Shocktrooper",
          name: "Heavy Guard",
          "stat-move": '6"/Infantry',
          "stat-melee": "+1",
          "stat-ranged": "0",
          "stat-armour": "-1",
          cost: { ducats: 60, glory: 0 },
          equipment: [{ "equipment-id": "eq_greatsword", "equipment-name": "Great Sword" }],
        },
        {
          "model-id": "md_yeoman",
          "model-name": "Yeoman",
          name: "Rifleman A",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          cost: { ducats: 30, glory: 0 },
          equipment: [{ "equipment-id": "eq_boltrifle", "equipment-name": "Bolt-Action Rifle" }],
        },
        {
          "model-id": "md_combatengineer",
          "model-name": "Combat Engineer",
          name: "Sapper B",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "+1",
          "stat-armour": "0",
          cost: { ducats: 30, glory: 0 },
          equipment: [{ "equipment-id": "eq_shovel", "equipment-name": "Trench Shovel" }],
        },
      ],
    });

    const parsed = parseTrenchCompanionWarband(ambiguousJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    assert.equal(parsed.warband.spilloverDucats, 60);
    assert.equal(parsed.warband.reserveResolution, "ambiguous_spillover");
    assert.equal(parsed.warband.autoBenchedCount, 0);
    assert.equal(
      parsed.warband.models.every((m) => !m.autoBenched && m.checked),
      true,
      "Ambiguous spillover must leave all models Active without guessing"
    );

    const summary = computeReserveStatusSummary({
      models: parsed.warband.models.map((m) => ({
        ducats: m.stats.costDucats ?? 0,
        glory: m.stats.costGlory ?? 0,
        benched: !m.checked,
        autoBenched: m.autoBenched,
      })),
      exportedDucatRating: parsed.warband.ducatRating,
      exportedGloryRating: parsed.warband.gloryRating,
      reserveResolution: parsed.warband.reserveResolution,
    });
    assert.equal(summary.tone, "warn");
    assert.match(summary.statusText, /\+60D over exported rating/i);
  });

  it("3. never auto-benches LEADER models even when their cost matches spillover", () => {
    // Case A: Only the LEADER matches the +100D spillover -> unmatched, 0 auto-benched
    const leaderOnlyMatchJson = JSON.stringify({
      "warband-id": 5002,
      "warband-name": "Leader Shield Test",
      "ducat-rating": 80,
      "glory-rating": 0,
      models: [
        {
          "model-id": "md_lieutenant",
          "model-name": "Lieutenant",
          name: "Boss",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          "stat-ranged": "+2",
          "stat-armour": "-1",
          cost: { ducats: 100, glory: 0 },
          keywords: [{ "keyword-id": "kw_leader", "keyword-name": "LEADER" }],
        },
        {
          "model-id": "md_yeoman",
          "model-name": "Yeoman",
          name: "Trooper 1",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          cost: { ducats: 40, glory: 0 },
        },
        {
          "model-id": "md_yeoman",
          "model-name": "Yeoman",
          name: "Trooper 2",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          cost: { ducats: 40, glory: 0 },
        },
      ],
    });

    const resA = parseTrenchCompanionWarband(leaderOnlyMatchJson, v1_0Ruleset);
    assert.equal(resA.ok, true);
    if (!resA.ok) return;
    assert.equal(resA.warband.spilloverDucats, 100);
    assert.equal(resA.warband.reserveResolution, "unmatched_spillover");
    assert.equal(resA.warband.autoBenchedCount, 0);
    assert.equal(resA.warband.models[0].autoBenched, false);

    // Case B: Both LEADER (60D) and non-Leader Trooper (60D) match +60D spillover ->
    // LEADER is excluded, so non-Leader Trooper is unambiguously auto-benched!
    const leaderExcludedMakesUniqueJson = JSON.stringify({
      "warband-id": 5003,
      "warband-name": "Leader Exclusion Disambiguation",
      "ducat-rating": 60,
      "glory-rating": 0,
      models: [
        {
          "model-id": "md_lieutenant",
          "model-name": "Lieutenant",
          name: "Captain",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          "stat-ranged": "+2",
          "stat-armour": "0",
          cost: { ducats: 60, glory: 0 },
          keywords: [{ "keyword-id": "kw_leader", "keyword-name": "LEADER" }],
        },
        {
          "model-id": "md_yeoman",
          "model-name": "Yeoman",
          name: "Reserve Scout",
          "stat-move": '6"/Infantry',
          "stat-melee": "0",
          "stat-ranged": "0",
          "stat-armour": "0",
          cost: { ducats: 60, glory: 0 },
        },
      ],
    });

    const resB = parseTrenchCompanionWarband(
      leaderExcludedMakesUniqueJson,
      v1_0Ruleset
    );
    assert.equal(resB.ok, true);
    if (!resB.ok) return;
    assert.equal(resB.warband.reserveResolution, "auto_matched");
    assert.equal(resB.warband.autoBenchedCount, 1);
    assert.equal(resB.warband.models[0].autoBenched, false, "LEADER stays Active");
    assert.equal(resB.warband.models[1].autoBenched, true, "Non-Leader reserve auto-benched");
  });

  it("4. toggling Active ↔ Bench chips in PreGameSetupPanel & WarbandImportModal updates live Fielded totals and spawns strictly Active models into MatchState", () => {
    withMiniDom((mount) => {
      const store = new EngineStore(v1_0Ruleset);
      const toasts: string[] = [];
      const setupPanel = new PreGameSetupPanel(mount, store, {
        onToast: (msg) => toasts.push(msg),
        onFitBoard: () => {},
      });

      setupPanel.open("scenario_match");
      const loaded = setupPanel.loadCustomWarbandJson(
        "south",
        buildSyntheticNedasemiJson()
      );
      assert.equal(loaded, true);

      const root = mount as unknown as MiniElement;
      const summaryBefore = root.querySelector<MiniElement>(
        '[data-pgs-fielded-summary="south"]'
      )!;
      assert.ok(summaryBefore);
      assert.match(summaryBefore.textContent, /Fielded:\s*1400D \/ 5G \(10 Active • 3 Bench\)/);
      assert.match(summaryBefore.textContent, /Rating:\s*1400D \/ 5G/);

      const statusBefore = root.querySelector<MiniElement>(
        '[data-pgs-reserve-status="south"]'
      )!;
      assert.ok(statusBefore);
      assert.match(statusBefore.textContent, /Auto-benched 3 reserves \(\+81D\)/);

      // Click chip #8 (benched generic Wretched 21D) -> toggles to Active (1421D / 5G, 11 Active • 2 Bench)
      const chip8 = root.querySelector<MiniElement>(
        '[data-pgs-unit-chip="south:8"]'
      )!;
      assert.ok(chip8);
      assert.equal(chip8.classList.contains("is-bench"), true);
      chip8.click();

      const summaryAfterToggle = root.querySelector<MiniElement>(
        '[data-pgs-fielded-summary="south"]'
      )!;
      assert.match(
        summaryAfterToggle.textContent,
        /Fielded:\s*1421D \/ 5G \(11 Active • 2 Bench\)/
      );
      const statusOver = root.querySelector<MiniElement>(
        '[data-pgs-reserve-status="south"]'
      )!;
      assert.match(statusOver.textContent, /\+21D over exported rating/);

      // Click chip #7 ("Batt", 21D) -> benches Batt so #8 is Active instead (1400D / 5G, 10 Active • 3 Bench)
      const chip7 = root.querySelector<MiniElement>(
        '[data-pgs-unit-chip="south:7"]'
      )!;
      chip7.click();
      const summarySwapped = root.querySelector<MiniElement>(
        '[data-pgs-fielded-summary="south"]'
      )!;
      assert.match(
        summarySwapped.textContent,
        /Fielded:\s*1400D \/ 5G \(10 Active • 3 Bench\)/
      );

      // Click Reset Auto-Bench -> restores #7 "Batt" Active and #8/#9/#12 Benched
      const resetBtn = root.querySelector<MiniElement>(
        '[data-pgs-bench-action="south:reset_auto"]'
      )!;
      assert.ok(resetBtn);
      resetBtn.click();
      assert.equal(setupPanel.getForceReserveSummary("south")?.activeCount, 10);
      assert.equal(setupPanel.getForceReserveSummary("south")?.benchedCount, 3);

      // Click chip #12 ("''Sniper''", 39D) to test manual 11-model custom pick, then bench #7 ("Batt", 21D)
      // Final active set: 10 models (with #12 Sniper Active and #7 Batt, #8 Wretched, #9 Wretched Benched)
      root.querySelector<MiniElement>('[data-pgs-unit-chip="south:12"]')!.click();
      root.querySelector<MiniElement>('[data-pgs-unit-chip="south:7"]')!.click();
      const finalSummary = setupPanel.getForceReserveSummary("south")!;
      assert.equal(finalSummary.activeCount, 10);
      assert.equal(finalSummary.benchedCount, 3);
      assert.equal(finalSummary.fieldedDucats, 1418);

      // Lock Terrain & Roll Off DZs -> MatchState roster & deployed units must contain ONLY the 10 Active models!
      const lockBtn = root.querySelector<MiniElement>("#pgs-lock-terrain")!;
      assert.equal(lockBtn.disabled, false);
      lockBtn.click();

      const launchedState = store.getState();
      assert.equal(
        launchedState.rosters.south.profiles.length,
        10,
        "PreGameSetupPanel must only place Active (!benched) models into MatchState roster"
      );
      const southNames = launchedState.rosters.south.profiles.map((p) => p.name);
      assert.equal(southNames.includes("''Sniper''"), true, "Manually activated #12 Sniper must be spawned");
      assert.equal(southNames.includes("Batt"), false, "Manually benched #7 Batt must NOT enter MatchState");
      assert.equal(southNames.includes("Wretched"), false, "Auto-benched Wretched must NOT enter MatchState");

      // Step through deployment via AI packets to confirm store.getState().units spawns strictly those 10 South models
      const descriptor = getScenarioDescriptor(launchedState.matchConfig!.scenarioId);
      let simState = structuredClone(launchedState);
      let guard = 0;
      while (
        guard < 80 &&
        simState.scenarioState &&
        simState.scenarioState.phase !== "activation" &&
        simState.scenarioState.phase !== "game_over"
      ) {
        guard += 1;
        const awaiting = getAwaitingSide(simState, v1_0Ruleset);
        if (!awaiting) break;
        const decision = chooseNextMatchAction(simState, awaiting, {
          ruleset: v1_0Ruleset,
        });
        assert.ok(decision?.packet);
        const applied = applyMatchAction(simState, decision.packet, v1_0Ruleset, descriptor);
        assert.equal(applied.ok, true, applied.reason ?? "");
        simState = applied.state;
      }
      const southProfileIds = new Set(
        simState.rosters.south.profiles.map((p) => p.id)
      );
      const deployedSouthUnits = Object.keys(simState.units).filter((id) =>
        southProfileIds.has(id)
      );
      assert.equal(
        deployedSouthUnits.length,
        10,
        "Strictly the 10 Active South models must spawn into MatchState.units after deployment"
      );
      assert.equal(
        Object.keys(simState.units).length,
        simState.rosters.south.profiles.length +
          simState.rosters.north.profiles.length,
        "Total spawned units in MatchState.units must equal South Active + North Active"
      );

      // Also verify 0-Active guard disables Lock CTA in PreGameSetupPanel
      setupPanel.open("scenario_match");
      for (let i = 0; i < 13; i++) {
        const chip = root.querySelector<MiniElement>(
          `[data-pgs-unit-chip="south:${i}"]`
        );
        if (chip && chip.classList.contains("is-active")) {
          chip.click();
        }
      }
      assert.equal(setupPanel.getForceReserveSummary("south")?.activeCount, 0);
      assert.equal(
        root.querySelector<MiniElement>("#pgs-lock-terrain")!.disabled,
        true,
        "Lock Terrain button must be disabled when a force has 0 Active models"
      );

      // Also verify WarbandImportModal stages auto-benched reserves and deploys strictly Active models into store.getState().units
      const wbiStore = new EngineStore(v1_0Ruleset);
      const wbiMount = new MiniElement("div") as unknown as HTMLElement;
      const wbiModal = new WarbandImportModal(wbiMount, wbiStore, {
        onToast: () => {},
      });
      wbiModal.openWithJsonText(buildSyntheticNedasemiJson());
      const wbiRoot = wbiMount as unknown as MiniElement;
      assert.match(
        wbiRoot.querySelector<MiniElement>("#wbi-checked-summary")!.textContent,
        /Fielded:\s*1400D \/ 5G \(10 Active • 3 Bench\)/
      );
      // Deploy immediately -> strictly 10 Active models spawn into wbiStore.getState().units
      wbiRoot.querySelector<MiniElement>("#wbi-deploy-btn")!.click();
      assert.equal(
        Object.keys(wbiStore.getState().units).length,
        10,
        "WarbandImportModal must spawn strictly the 10 Active models into store.getState().units"
      );
      assert.equal(
        wbiStore.getState().rosters.south.profiles.some((p) => p.name === "Batt"),
        true,
        'WarbandImportModal must deploy #7 "Batt"'
      );
      assert.equal(
        wbiStore.getState().rosters.south.profiles.some((p) => p.name === "''Sniper''"),
        false,
        "WarbandImportModal must NOT deploy auto-benched #12 Sniper"
      );
      void toasts;
    });
  });

  it("5. conditional local 12-warband reserve resolution sweep: logs summary table and verifies warband_11.json (Nedasemi) auto-matches 10 Active (1400D / 5G) + 3 Bench", () => {
    const campaignDir = path.resolve("tests/fixtures/campaign");
    if (!fs.existsSync(campaignDir)) {
      return;
    }

    const files = fs
      .readdirSync(campaignDir)
      .filter((f) => /^warband_\d+\.json$/i.test(f))
      .sort();

    assert.equal(files.length, 12, "Expected 12 local campaign warband_*.json fixtures");

    const rows: string[] = [];
    for (const file of files) {
      const raw = fs
        .readFileSync(path.join(campaignDir, file), "utf8")
        .replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, v1_0Ruleset, []);
      assert.equal(parsed.ok, true, `${file} must parse`);
      if (!parsed.ok) continue;

      const wb = parsed.warband;
      const active = wb.models.filter((m) => !m.autoBenched);
      const bench = wb.models.filter((m) => m.autoBenched);
      const activeD = active.reduce((s, m) => s + (m.stats.costDucats ?? 0), 0);
      const activeG = active.reduce((s, m) => s + (m.stats.costGlory ?? 0), 0);
      const benchD = bench.reduce((s, m) => s + (m.stats.costDucats ?? 0), 0);
      const benchG = bench.reduce((s, m) => s + (m.stats.costGlory ?? 0), 0);

      rows.push(
        `${file} | ${wb.warbandName} | Rating ${wb.ducatRating}D/${wb.gloryRating}G | Total ${wb.totalModelDucats}D/${wb.totalModelGlory}G | Spill ${wb.spilloverDucats >= 0 ? "+" : ""}${wb.spilloverDucats}D/${wb.spilloverGlory >= 0 ? "+" : ""}${wb.spilloverGlory}G | ${wb.reserveResolution} | ${active.length} Active (${activeD}D/${activeG}G) • ${bench.length} Bench (${benchD}D/${benchG}G)`
      );

      if (file === "warband_11.json") {
        assert.equal(wb.warbandName, "Nedasemi");
        assert.equal(wb.reserveResolution, "auto_matched");
        assert.equal(active.length, 10, "Nedasemi must auto-match to 10 Active models");
        assert.equal(bench.length, 3, "Nedasemi must auto-bench 3 Reserve models");
        assert.equal(activeD, 1400, "Nedasemi Active ducats must equal 1400D");
        assert.equal(activeG, 5, "Nedasemi Active glory must equal 5G");
      }
    }

    console.log("\n=== 12-Warband Campaign Reserve Resolution Summary ===");
    for (const r of rows) {
      console.log(r);
    }
    console.log("======================================================\n");
  });
});
