import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  doesImpassableOrBarrierBlockAtZ,
  getEffectiveSilhouetteHeight,
  isNonStandableBarrierPiece,
} from "../src/engine/geometry";
import {
  getAwaitingSide,
  isFootprintCleanAgainstSunkenTrenches,
  validateDeploymentPlacement,
} from "../src/engine/matchLoop";
import {
  createBlankMatchState,
  validateAndNormalizeMatchState,
} from "../src/engine/state";
import type { MatchState, Side, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeDashMoveAllowance,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeUnitWeregildAndStats,
  CORE_GEAR_SCRIPTED_IDS,
  evaluateChargeTargetCandidates,
  evaluateHereticAttackActionModifiers,
  evaluateMovePreviewTerrainParity,
  evaluateSideMoraleStatus,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  findBlockingEnemyBinocularsForInfiltrator,
  findOpposingDreadHarmonyBearer,
  findOpposingUnholyHymnsBearer,
  getProvingGroundBench,
  HERETIC_BAKED_IDS,
  HERETIC_CAMPAIGN_IDS,
  HERETIC_FACTION_IDS,
  HERETIC_SCRIPTED_IDS,
  HIDDEN_STEALTH_FLAG,
  resolveCatalogModel,
  resolveDefenderArmourSplit,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveMergedFactionArmouryEntries,
  resolveUnitChargeBonusSpec,
  v1_0Ruleset,
  validateUnitLoadout,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";

const ruleset = v1_0Ruleset;
const cat = ruleset.catalog;

function makeUnit(opts: {
  id: string;
  code: string;
  name?: string;
  side: Side;
  modelId: string;
  factionId?: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  keywords?: string[];
  statsOverride?: { rangedDice?: number | null; meleeDice?: number | null; armour?: number };
  baseMm?: number;
  fly?: boolean;
}): UnitProfile {
  const model = resolveCatalogModel(cat, opts.modelId);
  assert.ok(model, `Missing catalog model ${opts.modelId}`);
  const loadout = buildStarterCatalogUnitLoadout(cat, model, opts.factionId ?? null);
  for (const eqId of opts.equipmentIds ?? []) {
    const eq = cat.equipment[eqId];
    assert.ok(eq, `Missing equipment ${eqId}`);
    if (!loadout.equipment.some((e) => e.id.toLowerCase() === eq.id.toLowerCase())) {
      loadout.equipment.push({ id: eq.id, name: eq.name, count: 1 });
    }
  }
  const purchasedUpgrades: string[] = [];
  for (const upId of opts.upgradeIds ?? []) {
    const up = cat.upgrades[upId] ?? cat.abilities[upId] ?? { id: upId, name: upId };
    if (!loadout.upgrades.some((u) => u.id.toLowerCase() === up.id.toLowerCase())) {
      loadout.upgrades.push({ id: up.id, name: up.name });
    }
    purchasedUpgrades.push(upId);
  }
  const base = opts.baseMm
    ? ({ kind: "round", mm: opts.baseMm } as const)
    : loadout.equipment.some((e) => e.id === "eq_tankpalanquin")
    ? ({ kind: "round", mm: 50 } as const)
    : purchasedUpgrades.includes("ab_leviathalchorus")
    ? ({ kind: "round", mm: 40 } as const)
    : structuredClone(model.base);

  const profile: UnitProfile = {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? model.name,
    unitType: model.name,
    unitTypeLabel: model.name,
    modelId: model.id,
    factionId: opts.factionId,
    side: opts.side,
    base,
    silhouetteHeight: model.silhouetteHeight ?? 1.55,
    move: model.defaultMove ?? model.movement ?? 6,
    fly: Boolean(opts.fly ?? model.fly),
    keywords: [...(model.keywords ?? []), ...(opts.keywords ?? [])],
    auras: [],
    loadout,
    ...(purchasedUpgrades.length > 0 ? { purchasedUpgrades } : {}),
  };
  const metrics = computeUnitWeregildAndStats({
    state: null,
    ruleset,
    factionId: opts.factionId ?? null,
    profile,
  });
  profile.keywords = [...new Set([...metrics.keywords, ...(opts.keywords ?? [])])];
  profile.fly = Boolean(opts.fly ?? metrics.fly);
  profile.rangedDice = opts.statsOverride?.rangedDice !== undefined ? opts.statsOverride.rangedDice : metrics.rangedDice;
  profile.meleeDice = opts.statsOverride?.meleeDice !== undefined ? opts.statsOverride.meleeDice : metrics.meleeDice;
  profile.armour = opts.statsOverride?.armour !== undefined ? opts.statsOverride.armour : metrics.armour;
  profile.stats = {
    rangedDice: profile.rangedDice,
    meleeDice: profile.meleeDice,
    armour: profile.armour,
    costDucats: metrics.costDucats,
    costGlory: metrics.costGlory,
  };
  return profile;
}

function makeSandboxState(
  southFaction: string,
  northFaction: string,
  southUnits: Array<{ prof: UnitProfile; x: number; y: number; z?: number; rot?: number; markers?: Record<string, number>; flags?: string[] }>,
  northUnits: Array<{ prof: UnitProfile; x: number; y: number; z?: number; rot?: number; markers?: Record<string, number>; flags?: string[] }>,
  terrain: TerrainPiece[] = []
): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.activeSide = "south";
  st.rosters.south = { name: "South", faction: southFaction, profiles: southUnits.map((u) => u.prof) };
  st.rosters.north = { name: "North", faction: northFaction, profiles: northUnits.map((u) => u.prof) };
  st.terrain = terrain;
  st.deploymentZones = [
    { id: "dz_s", side: "south", label: "S", points: [{ x: 0, y: 0 }, { x: 36, y: 0 }, { x: 36, y: 6 }, { x: 0, y: 6 }] },
    { id: "dz_n", side: "north", label: "N", points: [{ x: 0, y: 30 }, { x: 36, y: 30 }, { x: 36, y: 36 }, { x: 0, y: 36 }] },
  ];
  for (const u of [...southUnits, ...northUnits]) {
    st.units[u.prof.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: u.rot ?? (u.prof.side === "south" ? 0 : 180),
      markers: { ...(u.markers ?? {}) },
      flags: [...(u.flags ?? [])],
    };
  }
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: { south: southUnits.length, north: northUnits.length },
    sideFirstActivationTaken: { south: false, north: false },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  return st;
}

describe("Milestone 5H — Heretic Legions, Trench Ghosts, Knights of Avarice, Naval Raiders, Drowned Choir & Leviathan Shoal", () => {
  it("1. Deliverable 1: Naval Raiders catalog hygiene, OCR Armoury split + importer aliases, TC non-double-dip & variant loadout rules", () => {
    // 1A. Restored Naval Raiders model keywords & profiles
    assert.deepEqual(cat.models.md_hereticcaptain.keywords, ["HERETIC", "ELITE", "LEADER", "TOUGH"]);
    assert.deepEqual(cat.models.md_abyssalcommando.keywords, ["HERETIC", "ELITE", "INFILTRATOR"]);
    assert.deepEqual(cat.models.md_drownedchorister.keywords, ["HERETIC", "ELITE", "FEAR"]);
    assert.deepEqual(cat.models.md_hereticraiders.keywords, ["HERETIC"]);
    assert.deepEqual(cat.models.md_wretchedheretic_hereticnavalraiders.keywords, ["HERETIC"]);
    assert.deepEqual(cat.models.md_seahag.keywords, ["HERETIC", "ARTIFICIAL", "NEGATE FEAR", "NEGATE GAS"]);
    assert.deepEqual(cat.models.md_seahag.innateEquipment, ["eq_infernalbomb"]);
    assert.deepEqual(cat.models.md_anointedhereticraiders.innateEquipment, ["eq_reinforcedarmour", "eq_infernalbrand"]);

    // Anointed Heretic Raider shares innate -2 Reinforced Armour non-double-dip guard
    const anRaider = makeUnit({ id: "anr", code: "ANR", side: "south", modelId: "md_anointedhereticraiders", factionId: HERETIC_FACTION_IDS.navalRaiders });
    const stAn = makeSandboxState(HERETIC_FACTION_IDS.navalRaiders, "fc_newantioch", [{ prof: anRaider, x: 10, y: 10 }], []);
    assert.equal(resolveDefenderArmourSplit(stAn, ruleset, anRaider).totalArmourBeforeIgnore, -2, "Anointed Heretic Raider innate Reinforced Armour must stay -2 (no double-dip)");

    // 1B. Repaired OCR Armoury rows + backward-compatible TC aliases
    const hlArmIds = new Set(resolveMergedFactionArmouryEntries(cat, HERETIC_FACTION_IDS.base).map((a) => a.itemId));
    assert.ok(hlArmIds.has("eq_semiautomaticrifle") && !hlArmIds.has("eq_semiautomaticriflebayonetlug"));
    const hnrArmIds = new Set(resolveMergedFactionArmouryEntries(cat, HERETIC_FACTION_IDS.navalRaiders).map((a) => a.itemId));
    assert.ok(hnrArmIds.has("eq_gasmask") && hnrArmIds.has("eq_hellboundsoulcontract") && hnrArmIds.has("eq_incendiaryammunition"));
    assert.ok(!hnrArmIds.has("eq_gasmaskhellboundsoul") && !hnrArmIds.has("eq_contractincendiaryammunition"));

    const aliasImport = parseTrenchCompanionWarband(
      JSON.stringify({
        "warband-name": "Alias Test",
        models: [
          {
            "model-id": "md_hereticraiders",
            "model-name": "Heretic Raiders",
            name: "Raider 1",
            "stat-move": "6",
            "stat-ranged": "0",
            "stat-melee": "0",
            "stat-armour": "0",
            equipment: [
              { "equipment-id": "eq_semiautomaticriflebayonetlug", "equipment-name": "Semi-Automatic Rifle" },
              { "equipment-id": "eq_gasmaskhellboundsoul", "equipment-name": "Gas Mask" },
              { "equipment-id": "eq_gasmaskhellboundsoul", "equipment-name": "Hellbound Soul Contract" },
              { "equipment-id": "eq_contractincendiaryammunition", "equipment-name": "Incendiary Ammunition" },
            ],
          },
        ],
      }),
      ruleset
    );
    assert.equal(aliasImport.ok, true);
    const importedEqIds = aliasImport.warband!.models[0].loadout.equipment.map((e) => e.id);
    assert.ok(importedEqIds.includes("eq_semiautomaticrifle"));
    assert.ok(importedEqIds.includes("eq_gasmask"));
    assert.ok(importedEqIds.includes("eq_hellboundsoulcontract"));
    assert.ok(importedEqIds.includes("eq_incendiaryammunition"));

    // 1C. TC baked-stat non-double-dip on Legionnaire (+1D) & Drowned Choir Wretched (30D / +0D Melee)
    const legBaked = makeUnit({
      id: "leg1", code: "LG1", side: "south", modelId: "md_heretictrooper",
      factionId: HERETIC_FACTION_IDS.base, upgradeIds: ["up_heretictrooper_hereticlegionnaire"],
      statsOverride: { rangedDice: 1, meleeDice: 0, armour: 0 },
    });
    const legMetrics = computeUnitWeregildAndStats({ state: null, ruleset, factionId: HERETIC_FACTION_IDS.base, profile: legBaked, preserveExportedStats: true });
    assert.equal(legMetrics.rangedDice, 1, "TC baked +1D Legionnaire must NOT double-dip to +2D");
    assert.equal(legMetrics.costDucats, 40, "Heretic Trooper (30D) + Legionnaire (+10D) = 40D");

    const choirWr = makeUnit({
      id: "cwr", code: "CWR", side: "south", modelId: "md_wretchedheretic_hereticnavalraiders",
      factionId: HERETIC_FACTION_IDS.drownedChoir, equipmentIds: ["eq_trenchclub"],
      statsOverride: { rangedDice: -1, meleeDice: 0, armour: 0 },
    });
    const choirWrMetrics = computeUnitWeregildAndStats({ state: null, ruleset, factionId: HERETIC_FACTION_IDS.drownedChoir, profile: choirWr, preserveExportedStats: true });
    assert.equal(choirWrMetrics.meleeDice, 0, "Drowned Choir Wretched baked +0D Melee must NOT double-dip");
    assert.equal(choirWrMetrics.costDucats, 33, "Drowned Choir Wretched (30D) + Trench Club (3D) = 33D");

    // 1D. Variant loadout & roster rules (negative & positive guards)
    // Trench Ghosts: Lost Souls forbids Hellbound Soul Contract, Infernal Brand, ARTIFICIAL; Enemies of All forbids Mercenaries; Walking Bomb forbids extra gear
    const tgAn = makeUnit({ id: "tga", code: "TGA", side: "south", modelId: "md_anointedheavyinfantry", factionId: HERETIC_FACTION_IDS.trenchGhosts, equipmentIds: ["eq_greatsword"] });
    assert.equal(resolveEffectiveUnitKeywords(null, cat, HERETIC_FACTION_IDS.trenchGhosts, tgAn).has("NEGATE FIRE"), false, "Trench Ghosts Anointed loses Infernal Brand / NEGATE FIRE");
    const tgBadSarc = makeUnit({ id: "tgs", code: "TGS", side: "south", modelId: "md_heretictrooper", factionId: HERETIC_FACTION_IDS.trenchGhosts, equipmentIds: ["eq_sarcophagusmine", "eq_trenchknife"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.trenchGhosts, profile: tgBadSarc }).violations.some((v) => /Walking Bomb/i.test(v)));
    const tgBadPal = makeUnit({ id: "tgp", code: "TGP", side: "south", modelId: "md_hereticpriest", factionId: HERETIC_FACTION_IDS.trenchGhosts, equipmentIds: ["eq_tankpalanquin", "eq_trenchshield"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.trenchGhosts, profile: tgBadPal }).violations.some((v) => /Tank Palanquin.*Shield/i.test(v)));
    const tgMerc = makeUnit({ id: "tgm", code: "TGM", side: "south", modelId: "md_observer", factionId: HERETIC_FACTION_IDS.trenchGhosts });
    const tgRosterRep = validateWarbandRoster({ ruleset, factionId: HERETIC_FACTION_IDS.trenchGhosts, profiles: [tgAn, tgMerc] });
    assert.ok(tgRosterRep.unitReports.some((r) => r.violations.some((v) => /Enemies of All/i.test(v))));

    // Knights of Avarice: Preserve the Loot (forbids Flamethrower, allows GAS Grenade Launcher), Mammon's Chosen (>=80D), Infernal Rivalry (no Death Commando)
    const avPriestBadFlame = makeUnit({ id: "avb", code: "AVB", side: "south", modelId: "md_hereticpriest_avarice", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, equipmentIds: ["eq_flamethrower"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.knightsOfAvarice, profile: avPriestBadFlame }).violations.some((v) => /Preserve the Loot/i.test(v)));
    const avGl = resolveEffectiveEquipmentProfile(cat, HERETIC_FACTION_IDS.knightsOfAvarice, avPriestBadFlame, "eq_grenadelauncher")!;
    assert.ok(avGl.keywords.includes("GAS") && avGl.keywords.includes("IGNORE ARMOUR") && avGl.keywords.includes("-1 INJURY DICE") && !avGl.keywords.includes("SHRAPNEL"));
    const avCheap = makeUnit({ id: "avc", code: "AVC", side: "south", modelId: "md_heretictrooper", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, equipmentIds: ["eq_boltactionrifle"] });
    const avDc = makeUnit({ id: "avd", code: "AVD", side: "south", modelId: "md_hereticdeathcommando", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, equipmentIds: ["eq_sword"] });
    const avRosterRep = validateWarbandRoster({ ruleset, factionId: HERETIC_FACTION_IDS.knightsOfAvarice, profiles: [avCheap, avDc] });
    assert.ok(avRosterRep.unitReports.some((r) => r.violations.some((v) => /Mammon's Chosen/i.test(v))));
    assert.ok(avRosterRep.unitReports.some((r) => r.violations.some((v) => /Infernal Rivalry/i.test(v))));

    // Leviathan Shoal: Charge and Rend (no HEAVY Ranged, Ranged <= Melee, Sacrificial Blade legal on Anointed) & Only the Strong Survive (STRONG Captain, bans Sea Hag)
    const lsCap = makeUnit({ id: "lsc", code: "LSC", side: "south", modelId: "md_hereticcaptain", factionId: HERETIC_FACTION_IDS.leviathanShoal, equipmentIds: ["eq_sword"] });
    assert.ok(resolveEffectiveUnitKeywords(null, cat, HERETIC_FACTION_IDS.leviathanShoal, lsCap).has("STRONG"));
    const lsAnHeavyBad = makeUnit({ id: "lsah", code: "LSH", side: "south", modelId: "md_anointedhereticraiders", factionId: HERETIC_FACTION_IDS.leviathanShoal, equipmentIds: ["eq_machinegun"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.leviathanShoal, profile: lsAnHeavyBad }).violations.some((v) => /Charge and Rend/i.test(v)));
    const lsAnBladeOk = makeUnit({ id: "lsab", code: "LSB", side: "south", modelId: "md_anointedhereticraiders", factionId: HERETIC_FACTION_IDS.leviathanShoal, equipmentIds: ["eq_sacrificialblade"] });
    assert.equal(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.leviathanShoal, profile: lsAnBladeOk }).violations.length, 0);

    // Abyssal Armour requires Reinforced Armour; Armour of Cobar forbids Shield
    const abyNoReinf = makeUnit({ id: "aby0", code: "AB0", side: "south", modelId: "md_abyssalcommando", factionId: HERETIC_FACTION_IDS.navalRaiders, upgradeIds: ["ab_abyssalarmour"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.navalRaiders, profile: abyNoReinf }).violations.some((v) => /Abyssal Armour.*Reinforced/i.test(v)));
    const cobarShield = makeUnit({ id: "cob0", code: "CB0", side: "south", modelId: "md_hereticpriest", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_armourofcobar", "eq_trenchshield"] });
    assert.ok(validateUnitLoadout({ state: null, catalog: cat, factionId: HERETIC_FACTION_IDS.base, profile: cobarShield }).violations.some((v) => /Armour of Cobar.*Shield/i.test(v)));
  });

  it("2. Deliverable 2A: Core Binoculars/Mountaineer Kit, Base Heretic & Naval Raiders passives, Hide/Fade, Infernal Bomb & Glory Items", () => {
    // 2A. Binoculars 16" anti-Infiltrator (outside own DZ) + Mountaineer Kit +1D Climb
    const binoPri = makeUnit({ id: "bp", code: "BP", side: "south", modelId: "md_hereticpriest", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_binoculars", "eq_mountaineerkit", "eq_blasphemousstaff", "eq_armourofcobar"] });
    const infil = makeUnit({ id: "inf", code: "INF", side: "north", modelId: "md_hereticdeathcommando", factionId: HERETIC_FACTION_IDS.base });
    const stBino = makeSandboxState(HERETIC_FACTION_IDS.base, HERETIC_FACTION_IDS.base, [{ prof: binoPri, x: 18, y: 12 }], [{ prof: infil, x: 18, y: 32 }]);
    assert.ok(findBlockingEnemyBinocularsForInfiltrator(stBino, ruleset, infil, { x: 18, y: 24, z: 0, rot: 180 })?.unitId === binoPri.id);
    assert.equal(findBlockingEnemyBinocularsForInfiltrator(stBino, ruleset, infil, { x: 18, y: 30, z: 0, rot: 180 }), null);

    // Mountaineer Kit +1D Climb + Blasphemous Staff +1D Climb (NOT Dash, NOT Ranged/Melee) + Armour of Cobar -1D Dash
    const climbMod = evaluateUnitStuntModifiers(stBino, ruleset, binoPri.id, "sheer_climb");
    assert.equal(climbMod.diceMod, 2, "Mountaineer Kit (+1D) + Blasphemous Staff (+1D) = +2D on Climb");
    const dashMod = computeDashRollModifiers(stBino, ruleset, binoPri.id);
    assert.equal(dashMod.diceMod, -1, "Armour of Cobar (-1D Dash); Blasphemous Staff must NOT apply to Dash");

    // 2B. Wretched Dark Blessing (+1 Blessing to nearest ELITE HERETIC) & Law of Hell (freed on ELITE OoA) & Fiery Exodus & Armour of Cobar Lead to Death & Mark of Cain Retribution
    const wr = makeUnit({ id: "wr", code: "WR", side: "south", modelId: "md_wretchedheretic", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_trenchknife"] });
    const htSoul = makeUnit({ id: "hts", code: "HTS", side: "south", modelId: "md_heretictrooper", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_hellboundsoulcontract", "eq_themarkofcain", "eq_trenchclub"] });
    const enemyElite = makeUnit({ id: "nlt", code: "NLT", side: "north", modelId: "md_lieutenant", factionId: "fc_newantioch", equipmentIds: ["eq_sword"] });
    const enemyFireImmune = makeUnit({ id: "ndem", code: "NDM", side: "north", modelId: "md_hellknight", factionId: "fc_courtofthesevenheadedserpent" });
    let stCombat = makeSandboxState(
      HERETIC_FACTION_IDS.base,
      "fc_newantioch",
      [
        { prof: binoPri, x: 10, y: 8, markers: { blessing: 0 } },
        { prof: wr, x: 10, y: 12 },
        { prof: htSoul, x: 14, y: 12 },
      ],
      [
        { prof: enemyElite, x: 11.2, y: 12 },
        { prof: enemyFireImmune, x: 15.3, y: 12 },
      ]
    );
    // Kill wr -> Dark Blessing (+1 on nearest ELITE HERETIC binoPri) + Armour of Cobar Lead to Death (+1 on binoPri -> 2 total!)
    const ltFight = extractUnitCombatActions(stCombat, ruleset, enemyElite.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "fight")!;
    const killWrPlan = executeCombatSubAttack({
      state: stCombat, ruleset, attackerId: enemyElite.id, action: ltFight, targetUnitId: wr.id,
      manualActionDice: [6, 6], perTargetDecisions: { [wr.id]: { manualInjuryDice: [6, 6, 6] } },
    });
    assert.equal(killWrPlan.unitDeltas.find((d) => d.unitId === binoPri.id)?.markerDeltas.blessing, 2, "Wretched OoA triggers Dark Blessing (+1) + Armour of Cobar Lead to Death (+1)");

    // Mark of Cain Retribution + Hellbound Soul Contract Fiery Exodus (hits non-NEGATE FIRE enemyElite, skips DEMONIC enemyFireImmune)
    stCombat.units[enemyElite.id] = { x: 14, y: 13.3, z: 0, rot: 180, markers: {}, flags: [] };
    const hitSoulPlan = executeCombatSubAttack({
      state: stCombat, ruleset, attackerId: enemyElite.id, action: ltFight, targetUnitId: htSoul.id,
      manualActionDice: [5, 5], perTargetDecisions: { [htSoul.id]: { manualInjuryDice: [6, 6] } },
    });
    assert.ok((hitSoulPlan.unitDeltas.find((d) => d.unitId === enemyElite.id)?.markerDeltas.blood ?? 0) >= 1, "Fiery Exodus +1 Blood on adjacent non-NEGATE FIRE enemy");
    assert.equal(hitSoulPlan.unitDeltas.find((d) => d.unitId === enemyFireImmune.id)?.markerDeltas.blood ?? 0, 0, "Fiery Exodus skips DEMONIC (NEGATE FIRE) enemy");

    // Non-OoA Minor Hit on Mark of Cain bearer mirrors 1 Blood Marker back to attacker
    const minorCainPlan = executeCombatSubAttack({
      state: stCombat, ruleset, attackerId: enemyElite.id, action: ltFight, targetUnitId: htSoul.id,
      manualActionDice: [5, 5], perTargetDecisions: { [htSoul.id]: { manualInjuryDice: [2, 3] } },
    });
    assert.equal(minorCainPlan.unitDeltas.find((d) => d.unitId === enemyElite.id)?.markerDeltas.blood, 1, "The Mark of Cain Retribution mirrors 1 Blood back onto attacker");

    // Law of Hell: Wretched kills enemy ELITE -> Wretched removed as freed & decrements startingMoraleCount
    let stLaw = makeSandboxState(
      HERETIC_FACTION_IDS.base, "fc_newantioch",
      [{ prof: wr, x: 10, y: 10, markers: { blessing: 5 } }, { prof: binoPri, x: 18, y: 10 }],
      [{ prof: enemyElite, x: 11.2, y: 10, markers: { blood: 6 }, flags: ["down", "tough_spent"] }]
    );
    stLaw = applyMatchAction(stLaw, { type: "start_activation", side: "south", unitId: wr.id }, ruleset).state;
    const wrKnife = extractUnitCombatActions(stLaw, ruleset, wr.id).find((a) => a.actionMode === "fight")!;
    const lawRes = applyMatchAction(
      stLaw,
      {
        type: "declare_attack",
        side: "south",
        unitId: wr.id,
        actionKey: wrKnife.actionKey,
        targetUnitId: enemyElite.id,
        toggles: { attackerBlessingSpent: 5, useBloodbath: true, extraBloodDiceSpent: 3 },
      },
      ruleset
    );
    assert.equal(lawRes.ok, true);
    assert.equal(lawRes.state.units[wr.id], undefined, "Law of Hell immediately removes freed Wretched from board");
    assert.equal(lawRes.state.scenarioState?.startingMoraleCount.south, 1, "Law of Hell excludes freed Wretched from Morale denominator");
    assert.equal(evaluateSideMoraleStatus(lawRes.state, ruleset, "south").ooaCount, 0, "Freed Wretched is NOT an OoA casualty");

    // 2C. Levitate / Leviathan Bell + Sea Hag Abiotic Life + Boarding Axe + Infernal Bomb (Infernal Strike DEADLY + Duck -1 InjD)
    const seaHag = makeUnit({ id: "sh", code: "SH", side: "south", modelId: "md_seahag", factionId: HERETIC_FACTION_IDS.navalRaiders });
    const bellCh = makeUnit({ id: "bch", code: "BCH", side: "south", modelId: "md_drownedchorister", factionId: HERETIC_FACTION_IDS.navalRaiders, upgradeIds: ["ab_leviathanbell"] });
    const axeRaider = makeUnit({ id: "axr", code: "AXR", side: "south", modelId: "md_hereticraiders", factionId: HERETIC_FACTION_IDS.navalRaiders, equipmentIds: ["eq_boardingaxe", "eq_sharktoothtalisman"] });
    const duckWall: TerrainPiece = {
      id: "duck_wall", label: "Low Cover Wall", presetId: "cover_wall", floorZ: 0, blockingZ: 0.6, tags: ["cover"], locked: true,
      points: [{ x: 10, y: 19.6 }, { x: 14, y: 19.6 }, { x: 14, y: 20.0 }, { x: 10, y: 20.0 }],
    };
    const duckVictim = makeUnit({ id: "dv", code: "DV", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
    const stLev = makeSandboxState(
      HERETIC_FACTION_IDS.navalRaiders, "fc_newantioch",
      [{ prof: seaHag, x: 12, y: 10 }, { prof: bellCh, x: 16, y: 10 }, { prof: axeRaider, x: 20, y: 10 }],
      [{ prof: duckVictim, x: 12, y: 20.6, markers: { blood: 1 } }],
      [duckWall]
    );
    assert.equal(evaluateUnitStuntModifiers(stLev, ruleset, seaHag.id, "sheer_climb").autoPassClimbAndJump, true);
    assert.equal(evaluateUnitStuntModifiers(stLev, ruleset, seaHag.id, "falling_injury").immuneToFallInjury, true);
    assert.equal(evaluateUnitStuntModifiers(stLev, ruleset, bellCh.id, "sheer_climb").autoPassClimbAndJump, true);
    assert.equal(evaluateUnitStuntModifiers(stLev, ruleset, bellCh.id, "falling_injury").immuneToFallInjury, true);
    assert.equal(evaluateUnitStuntModifiers(stLev, ruleset, axeRaider.id, "sheer_climb").diceMod, 1, "Boarding Axe grants +1D Climb");

    // Infernal Bomb: direct hit = DEADLY (3D6) vs ground splash behind >=0.5" wall = Duck (-1 InjD, non-DEADLY)
    const bombAct = extractUnitCombatActions(stLev, ruleset, seaHag.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_infernalbomb")!;
    const directPrev = buildCombatPreviewContext({ state: stLev, ruleset, attackerId: seaHag.id, action: bombAct, targetUnitId: duckVictim.id })!;
    assert.equal(directPrev.targetDefense!.infernalStrikeDeadly, true, "Infernal Bomb direct target gets Infernal Strike DEADLY");
    const splashPrev = buildCombatPreviewContext({ state: stLev, ruleset, attackerId: seaHag.id, action: bombAct, targetPoint: { x: 12, y: 18.8, z: 0 } })!;
    const duckEntry = (splashPrev.affectedTargets ?? []).find((t) => t.unitId === duckVictim.id);
    assert.ok(duckEntry, "Victim within 3\" of ground impact point is caught in BLAST");
    assert.equal(duckEntry!.defense.infernalStrikeDeadly, false, "Splash target does NOT get Infernal Strike DEADLY");
    assert.equal(duckEntry!.defense.infernalBombDuckApplied, true, "Victim touching >=0.5\" wall between it and impact point gets Duck (-1 InjD)");

    // Sea Hag Abiotic Life (-1 INJURY DICE vs GAS)
    const gasAttacker = makeUnit({ id: "ga", code: "GA", side: "north", modelId: "md_heretictrooper", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_gasgrenades"] });
    const stGas = makeSandboxState(HERETIC_FACTION_IDS.navalRaiders, HERETIC_FACTION_IDS.base, [{ prof: seaHag, x: 12, y: 10 }], [{ prof: gasAttacker, x: 12, y: 15 }]);
    const gasAct = extractUnitCombatActions(stGas, ruleset, gasAttacker.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_gasgrenades")!;
    const gasPrev = buildCombatPreviewContext({ state: stGas, ruleset, attackerId: gasAttacker.id, action: gasAct, targetUnitId: seaHag.id })!;
    assert.ok(gasPrev.targetDefense!.injuryModifiers.some((m) => /Abiotic Life/i.test(m.label) && m.value === -1), "Sea Hag triggers Abiotic Life (-1 INJURY DICE vs GAS)");

    // Death Commando Hide ACTION (touching >=0.5" wall; failure ends activation; success hides; Ranged Attack breaks stealth)
    const dcUnit = makeUnit({ id: "dc1", code: "DC1", side: "south", modelId: "md_hereticdeathcommando", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_silencedpistol", "eq_sword"] });
    let stHide = makeSandboxState(HERETIC_FACTION_IDS.base, "fc_newantioch", [{ prof: dcUnit, x: 12, y: 18.9 }], [{ prof: duckVictim, x: 12, y: 24 }], [duckWall]);
    stHide = applyMatchAction(stHide, { type: "start_activation", side: "south", unitId: dcUnit.id }, ruleset).state;
    const hideFail = applyMatchAction(stHide, { type: "unit_special_action", side: "south", unitId: dcUnit.id, actionId: "hide", manualActionDice: [1, 1, 1] }, ruleset);
    assert.equal(hideFail.ok, true);
    assert.equal(hideFail.state.activeActivation, null, "Failed Risky Hide ACTION ends Activation");
    const hideOk = applyMatchAction(stHide, { type: "unit_special_action", side: "south", unitId: dcUnit.id, actionId: "hide", manualActionDice: [5, 5, 4] }, ruleset);
    assert.equal(hideOk.ok, true);
    assert.ok(hideOk.state.units[dcUnit.id]!.flags.includes(HIDDEN_STEALTH_FLAG), "Successful Hide ACTION applies hidden_stealth");
    // Firing Ranged Attack breaks Hide stealth
    const dcPistol = extractUnitCombatActions(hideOk.state, ruleset, dcUnit.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_silencedpistol")!;
    const breakPlan = executeCombatSubAttack({ state: hideOk.state, ruleset, attackerId: dcUnit.id, action: dcPistol, targetUnitId: duckVictim.id, manualActionDice: [5, 5] });
    assert.ok(breakPlan.unitDeltas.find((d) => d.unitId === dcUnit.id)?.removeFlags.includes(HIDDEN_STEALTH_FLAG), "Making a Ranged Attack breaks Hide stealth");

    // 2D. Abyssal Commando Mist-Shrouded + Abyssal Armour water Cover/Open + Fade + stealth targeting & break
    const waterMarsh: TerrainPiece = {
      id: "marsh", label: "Tide Marsh", presetId: "water_marsh", floorZ: 0, blockingZ: 0, tags: ["difficult", "water"], locked: true,
      points: [{ x: 10, y: 10 }, { x: 14, y: 10 }, { x: 14, y: 14 }, { x: 10, y: 14 }],
    };
    const aby = makeUnit({ id: "aby", code: "ABY", side: "south", modelId: "md_abyssalcommando", factionId: HERETIC_FACTION_IDS.navalRaiders, equipmentIds: ["eq_reinforcedarmour", "eq_silencedpistol", "eq_hulldrill"], upgradeIds: ["ab_abyssalarmour"] });
    const shooter = makeUnit({ id: "sht", code: "SHT", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
    let stStealth = makeSandboxState(
      HERETIC_FACTION_IDS.navalRaiders, "fc_newantioch",
      [{ prof: aby, x: 12, y: 12 }],
      [{ prof: shooter, x: 12, y: 20 }],
      [waterMarsh]
    );
    const shtRifle = extractUnitCombatActions(stStealth, ruleset, shooter.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const preFadePrev = buildCombatPreviewContext({ state: stStealth, ruleset, attackerId: shooter.id, action: shtRifle, targetUnitId: aby.id })!;
    assert.ok(preFadePrev.actionModifiers.some((m) => /Mist-Shrouded/i.test(m.label) && m.value === -1), "Mist-Shrouded gives -1D Ranged");
    assert.equal(preFadePrev.cover.hasCover, true, "Abyssal Armour grants Cover when touching water > 32mm base");

    // Take Fade ACTION in water -> hidden_stealth blocks direct Ranged & Charge targeting, breaks when enemy moves within 1.5"
    stStealth = applyMatchAction(stStealth, { type: "start_activation", side: "south", unitId: aby.id }, ruleset).state;
    const fadeRes = applyMatchAction(stStealth, { type: "unit_special_action", side: "south", unitId: aby.id, actionId: "fade", manualActionDice: [5, 5, 4] }, ruleset);
    assert.equal(fadeRes.ok, true);
    assert.ok(fadeRes.state.units[aby.id]!.flags.includes(HIDDEN_STEALTH_FLAG));
    const postFadePrev = buildCombatPreviewContext({ state: fadeRes.state, ruleset, attackerId: shooter.id, action: shtRifle, targetUnitId: aby.id })!;
    assert.equal(postFadePrev.legality.legal, false, "Faded Abyssal Commando cannot be directly targeted by Ranged Attack");
    assert.equal(evaluateChargeTargetCandidates(fadeRes.state, ruleset, shooter.id).some((c) => c.targetId === aby.id), false, "Faded Abyssal Commando cannot be chosen as Charge target");
    // Move shooter within 1.5" base-edge (>1.0" unengaged, <=1.5" stealth break!) -> stealth breaks!
    fadeRes.state.units[shooter.id] = { x: 12, y: 14.4, z: 0, rot: 180, markers: {}, flags: [] };
    const closePrev = buildCombatPreviewContext({ state: fadeRes.state, ruleset, attackerId: shooter.id, action: shtRifle, targetUnitId: aby.id })!;
    assert.equal(closePrev.legality.legal, true, "Stealth breaks once enemy is within 1.5\"");

    // 2E. Shark Tooth Talisman Blood Frenzy (+1D Melee for rest of Activation, once per game)
    let stFrenzy = makeSandboxState(
      HERETIC_FACTION_IDS.navalRaiders, "fc_newantioch",
      [{ prof: axeRaider, x: 10, y: 10 }],
      [{ prof: duckVictim, x: 10, y: 11.4, markers: { blood: 1 } }]
    );
    stFrenzy = applyMatchAction(stFrenzy, { type: "start_activation", side: "south", unitId: axeRaider.id }, ruleset).state;
    const bfRes = applyMatchAction(stFrenzy, { type: "unit_special_action", side: "south", unitId: axeRaider.id, actionId: "blood_frenzy" }, ruleset);
    assert.equal(bfRes.ok, true);
    const bfMod = evaluateHereticAttackActionModifiers({
      state: bfRes.state, ruleset, attackerProfile: axeRaider, attackerState: bfRes.state.units[axeRaider.id]!,
      targetProfile: duckVictim, targetState: bfRes.state.units[duckVictim.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false,
    });
    assert.ok(bfMod.terms.some((t) => /Blood Frenzy/i.test(t.label) && t.value === 1));

    // 2F. Demonic Aura Grenade: ignores LoS in 3" BLAST & doubles Blood Markers
    const dagCarrier = makeUnit({ id: "dag", code: "DAG", side: "south", modelId: "md_hereticpriest", factionId: HERETIC_FACTION_IDS.base, equipmentIds: ["eq_demonicauragrenade"] });
    const tallWall: TerrainPiece = {
      id: "tall_w", label: "Solid Wall", presetId: "blocker", floorZ: 4, blockingZ: 4, tags: ["blocking", "impassable", "wall"], locked: true,
      points: [{ x: 10, y: 15.2 }, { x: 16, y: 15.2 }, { x: 16, y: 15.7 }, { x: 10, y: 15.7 }],
    };
    const behindWallTarget = makeUnit({ id: "bwt", code: "BWT", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
    const frontTarget = makeUnit({ id: "frt", code: "FRT", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
    const stDag = makeSandboxState(
      HERETIC_FACTION_IDS.base, "fc_newantioch",
      [{ prof: dagCarrier, x: 13, y: 10 }],
      [{ prof: frontTarget, x: 13, y: 14.2 }, { prof: behindWallTarget, x: 13, y: 16.5 }],
      [tallWall]
    );
    const dagAct = extractUnitCombatActions(stDag, ruleset, dagCarrier.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_demonicauragrenade")!;
    const dagPlan = executeCombatSubAttack({
      state: stDag, ruleset, attackerId: dagCarrier.id, action: dagAct, targetUnitId: frontTarget.id,
      manualActionDice: [5, 5],
      perTargetDecisions: {
        [frontTarget.id]: { manualInjuryDice: [3, 2] }, // Minor Hit -> 1 Blood x2 = 2 Blood!
        [behindWallTarget.id]: { manualInjuryDice: [3, 2] },
      },
    });
    assert.equal(dagPlan.unitDeltas.find((d) => d.unitId === behindWallTarget.id)?.markerDeltas.blood, 2, "Demonic Aura Grenade hits through LoS-blocking wall within 3\" & doubles Blood Markers");
  });

  it("3. Deliverable 2B: Trench Ghosts, Knights of Avarice, Naval Raiders, Drowned Choir & Leviathan Shoal + MERCENARY exclusion + moveLosRules parity", () => {
    // 3A. Trench Ghosts: Undead Horror, Semi-corporeal, Slow and Creeping (3" Dash + -1D Free Strike), Barbed Wire Banshee, Tank Palanquin (+3" elevation in combat & moveLos, D3" Charge, Standfast) + MERCENARY exclusion
    const pal = makeUnit({ id: "pal", code: "PAL", side: "south", modelId: "md_hereticpriest", factionId: HERETIC_FACTION_IDS.trenchGhosts, equipmentIds: ["eq_tankpalanquin", "eq_semiautomaticrifle", "eq_greatsword"] });
    const bwb = makeUnit({ id: "bwb", code: "BWB", side: "south", modelId: "md_barbedwirebanshee", factionId: HERETIC_FACTION_IDS.trenchGhosts, equipmentIds: ["eq_sword"] });
    const mercInGhosts = makeUnit({ id: "mg", code: "MG", side: "south", modelId: "md_observer", factionId: HERETIC_FACTION_IDS.trenchGhosts });
    const foe = makeUnit({ id: "foe", code: "FOE", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle", "eq_sword"] });
    const stTg = makeSandboxState(
      HERETIC_FACTION_IDS.trenchGhosts, "fc_newantioch",
      [{ prof: pal, x: 10, y: 10 }, { prof: bwb, x: 16, y: 14 }, { prof: mercInGhosts, x: 10, y: 6 }],
      [{ prof: foe, x: 16, y: 18 }]
    );
    const palKws = resolveEffectiveUnitKeywords(stTg, cat, HERETIC_FACTION_IDS.trenchGhosts, pal);
    assert.ok(palKws.has("FEAR") && palKws.has("NEGATE DIFFICULT TERRAIN") && palKws.has("NEGATE GAS"), "Trench Ghosts Undead Horror grants FEAR, NEGATE DIFFICULT TERRAIN, NEGATE GAS");
    const mercTgKws = resolveEffectiveUnitKeywords(stTg, cat, HERETIC_FACTION_IDS.trenchGhosts, mercInGhosts);
    assert.equal(mercTgKws.has("FEAR"), false, "MERCENARY excluded from Trench Ghosts Undead Horror (FEAR)");
    assert.equal(mercTgKws.has("NEGATE DIFFICULT TERRAIN"), false, "MERCENARY excluded from Trench Ghosts Undead Horror (NEGATE DIFFICULT TERRAIN)");
    assert.equal(mercTgKws.has("NEGATE GAS"), true, "Observer retains its own innate Gas Mask (NEGATE GAS)");
    assert.equal(computeDashMoveAllowance(pal, ruleset, false, HERETIC_FACTION_IDS.trenchGhosts, false, stTg), 3.0, "Trench Ghosts Slow and Creeping Dash = 3.0\"");
    assert.equal(computeDashMoveAllowance(mercInGhosts, ruleset, false, HERETIC_FACTION_IDS.trenchGhosts, false, stTg), mercInGhosts.move, "MERCENARY excluded from Slow and Creeping 3\" Dash");
    assert.equal(resolveUnitChargeBonusSpec(pal, cat, ruleset, stTg).dieSides, 3, "Tank Palanquin rolls D3\" Charge Bonus");

    // Tank Palanquin +3" virtual elevation parity across combatRules & moveLosRules (even when both at z=0!)
    const palRifle = extractUnitCombatActions(stTg, ruleset, pal.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const palPrev = buildCombatPreviewContext({ state: stTg, ruleset, attackerId: pal.id, action: palRifle, targetUnitId: foe.id })!;
    assert.equal(palPrev.legality.isElevatedPosition, true, "Tank Palanquin Death From On High grants Elevated Position at z=0 vs z=0");
    const palMoveLos = computeMoveLoSSightlines({ state: stTg, ruleset, unitId: pal.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move" })!;
    assert.equal(palMoveLos.targets.find((t) => t.targetUnitId === foe.id)?.hasElevatedBonus, true, "moveLosRules mirrors Tank Palanquin +3\" Elevated Position");

    // Barbed Wire Banshee: +1 INJURY DICE on foe within 8", and does NOT project Unholy Hymns -1D
    assert.equal(findOpposingUnholyHymnsBearer(stTg, ruleset, foe.id), null, "Barbed Wire Banshee replaces Unholy Hymns (no -1D aura)");
    assert.ok(palPrev.targetDefense!.injuryModifiers.some((m) => /Barbed Wire Banshee/i.test(m.label) && m.value === 1), "Barbed Wire Banshee grants +1 INJURY DICE vs enemy within 8\"");

    // Semi-corporeal (-1 InjD vs Ranged on Trench Ghost, NOT on Mercenary) + Standfast (Down -> Minor Hit)
    const foeRifle = extractUnitCombatActions(stTg, ruleset, foe.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const vsPalPrev = buildCombatPreviewContext({ state: stTg, ruleset, attackerId: foe.id, action: foeRifle, targetUnitId: pal.id })!;
    assert.ok(vsPalPrev.targetDefense!.injuryModifiers.some((m) => /Semi-corporeal/i.test(m.label) && m.value === -1));
    assert.equal(vsPalPrev.targetDefense!.hasStandfast, true, "Tank Palanquin grants Standfast");
    const vsMercPrev = buildCombatPreviewContext({ state: stTg, ruleset, attackerId: foe.id, action: foeRifle, targetUnitId: mercInGhosts.id })!;
    assert.equal(vsMercPrev.targetDefense!.injuryModifiers.some((m) => /Semi-corporeal/i.test(m.label)), false, "MERCENARY excluded from Semi-corporeal");

    // Slow and Creeping Free Strike -1D
    const tgFsMod = evaluateHereticAttackActionModifiers({
      state: stTg, ruleset, attackerProfile: pal, attackerState: stTg.units[pal.id]!, targetProfile: foe, targetState: stTg.units[foe.id]!,
      actionMode: "free_strike", isRangedAttack: false, isMeleeAttack: true, isTorture: false,
    });
    assert.ok(tgFsMod.terms.some((t) => /Slow and Creeping/i.test(t.label) && t.value === -1));

    // 3B. Knights of Avarice: Price of Greed, Coin Hammer, Standard of Mammon (pin Down + Charge roll), Carried Golden Calf Altar (3" Difficult even for FLYING)
    const avPri = makeUnit({ id: "avp", code: "AVP", side: "south", modelId: "md_hereticpriest_avarice", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, equipmentIds: ["eq_standardofmammon", "eq_pistol", "eq_sword"] });
    const avAn = makeUnit({ id: "ava", code: "AVA", side: "south", modelId: "md_anointedheavyinfantry", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, equipmentIds: ["eq_coinhammer", "eq_goldencalfaltar"] });
    const armEnemy = makeUnit({ id: "arme", code: "ARM", side: "north", modelId: "md_mechanisedheavyinfantry", factionId: "fc_newantioch", equipmentIds: ["eq_machinearmour", "eq_greatsword"] });
    const flyerEnemy = makeUnit({ id: "flye", code: "FLY", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_sword"], fly: true });
    let stAv = makeSandboxState(
      HERETIC_FACTION_IDS.knightsOfAvarice, "fc_newantioch",
      [{ prof: avPri, x: 10, y: 10 }, { prof: avAn, x: 16, y: 10 }],
      [{ prof: armEnemy, x: 10, y: 11.6, flags: ["down"] }, { prof: flyerEnemy, x: 16, y: 13.0 }]
    );
    // Standard of Mammon blocks enemy Down model within 1" from standing up AND tests enemy finishing Charge <=1"
    let stStand = applyMatchAction(stAv, { type: "start_activation", side: "north", unitId: armEnemy.id }, ruleset).state;
    const standRes = applyMatchAction(stStand, { type: "stand_up_decision", side: "north", unitId: armEnemy.id, decision: "stood_half" }, ruleset);
    assert.equal(standRes.ok, false, "Standard of Mammon Kneel Before Me blocks Down enemy within 1\" from standing up");
    // Enemy finishing Charge <=1" of Standard of Mammon: failed roll marks charger Down
    let stChg = makeSandboxState(
      HERETIC_FACTION_IDS.knightsOfAvarice, "fc_newantioch",
      [{ prof: avPri, x: 10, y: 10 }],
      [{ prof: flyerEnemy, x: 10, y: 14.5 }]
    );
    stChg.activeSide = "north";
    stChg = applyMatchAction(stChg, { type: "start_activation", side: "north", unitId: flyerEnemy.id }, ruleset).state;
    stChg = applyMatchAction(stChg, { type: "declare_charge", side: "north", unitId: flyerEnemy.id, targetUnitIds: [avPri.id] }, ruleset).state;
    const chgFail = applyMatchAction(
      stChg,
      { type: "move_unit", side: "north", unitId: flyerEnemy.id, mode: "charge", x: 10, y: 11.4, manualMammonChargeDice: [1, 1] },
      ruleset
    );
    assert.equal(chgFail.ok, true);
    assert.ok(chgFail.state.units[flyerEnemy.id]!.flags.includes("down"), "Failed Standard of Mammon Charge roll marks enemy Down");

    // Carried Golden Calf Altar forces 3" Difficult Terrain even on FLYING enemy (moveLosRules parity)
    const flyParity = evaluateMovePreviewTerrainParity(stAv, ruleset, flyerEnemy.id, { x: 16, y: 13.0, z: 0, rot: 180 }, { x: 16, y: 11.8, z: 0, rot: 180 })!;
    assert.equal(flyParity.goldenCalfDifficultApplied, true, "Golden Calf Altar forces Difficult Terrain within 3\"");
    assert.equal(flyParity.ignoresDifficultTerrain, false, "FLYING does NOT ignore carried Golden Calf Altar 3\" Difficult Terrain");

    // Price of Greed ACTION vs -3 Machine Armour MHI (+3 InjD on normal hit, +4 InjD on Crit, while -3 Armour still applies!)
    stAv = applyMatchAction(stAv, { type: "start_activation", side: "south", unitId: avPri.id }, ruleset).state;
    const pogRes = applyMatchAction(
      stAv,
      { type: "unit_special_action", side: "south", unitId: avPri.id, actionId: "price_of_greed", targetUnitId: armEnemy.id, manualActionDice: [5, 4], manualInjuryDice: [5, 5, 1, 1, 1] },
      ruleset
    );
    assert.equal(pogRes.ok, true);
    assert.equal(pogRes.state.rollLog[0]?.diceMod, 3, "Price of Greed adds +3 INJURY DICE vs -3 Machine Armour target");
    assert.equal(pogRes.state.rollLog[0]?.armourMod, -3, "Price of Greed still applies target's -3 Armour modifier");
    // Also verify Critical Success adds +1 extra INJURY DICE (+4 total vs -3 Armour)
    const pogCrit = applyMatchAction(
      stAv,
      { type: "unit_special_action", side: "south", unitId: avPri.id, actionId: "price_of_greed", targetUnitId: armEnemy.id, manualActionDice: [6, 6], manualInjuryDice: [5, 5, 1, 1, 1, 1] },
      ruleset
    );
    assert.equal(pogCrit.ok, true);
    assert.equal(pogCrit.state.rollLog[0]?.diceMod, 4, "Price of Greed Critical Success adds +1 extra INJURY DICE (+4 total vs -3 Armour)");

    // Coin Hammer Rune of Mammon (+1 Blessing on attacker when Injury places 1+ Blood)
    const coinAct = extractUnitCombatActions(stAv, ruleset, avAn.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_coinhammer")!;
    stAv.units[flyerEnemy.id] = { x: 16, y: 11.4, z: 0, rot: 180, markers: {}, flags: [] };
    const coinPlan = executeCombatSubAttack({
      state: stAv, ruleset, attackerId: avAn.id, action: coinAct, targetUnitId: flyerEnemy.id,
      manualActionDice: [5, 5], perTargetDecisions: { [flyerEnemy.id]: { manualInjuryDice: [4, 3, 1] } },
    });
    assert.equal(coinPlan.unitDeltas.find((d) => d.unitId === avAn.id)?.markerDeltas.blessing, 1, "Coin Hammer places +1 BLESSING MARKER on attacker when placing Blood");

    // 3C. Naval Raiders (Fast as Lightning + Mercenary exclusion), Drowned Choir (Dread Harmony, 12" Mounting Madness, A Wretched Chorus) & Leviathan Shoal (Feeding Frenzy + Mercenary exclusion, Chosen Sons)
    const lch = makeUnit({ id: "lch", code: "LCH", side: "south", modelId: "md_drownedchorister", factionId: HERETIC_FACTION_IDS.drownedChoir, upgradeIds: ["ab_leviathalchorus"] });
    const dch = makeUnit({ id: "dch", code: "DCH", side: "south", modelId: "md_drownedchorister", factionId: HERETIC_FACTION_IDS.drownedChoir });
    const dwr = makeUnit({ id: "dwr", code: "DWR", side: "south", modelId: "md_wretchedheretic_hereticnavalraiders", factionId: HERETIC_FACTION_IDS.drownedChoir, equipmentIds: ["eq_trenchclub"] });
    const mercInNaval = makeUnit({ id: "mnr", code: "MNR", side: "south", modelId: "md_observer", factionId: HERETIC_FACTION_IDS.navalRaiders });
    const dcFoe = makeUnit({ id: "dcf", code: "DCF", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
    const stDc = makeSandboxState(
      HERETIC_FACTION_IDS.drownedChoir, "fc_newantioch",
      [{ prof: lch, x: 10, y: 10 }, { prof: dch, x: 14, y: 10 }, { prof: dwr, x: 14, y: 14 }, { prof: mercInNaval, x: 6, y: 10 }],
      [{ prof: dcFoe, x: 14, y: 21.5 }] // 11.5" from dch (>8" but <=12" Mounting Madness!), >8" from lch
    );
    assert.equal(computeDashRollModifiers(stDc, ruleset, dch.id).diceMod, 1, "Drowned Choir inherits Fast as Lightning (+1D Dash)");
    assert.equal(computeDashRollModifiers(stDc, ruleset, mercInNaval.id).diceMod, 0, "MERCENARY excluded from Fast as Lightning");
    const mmMatch = findOpposingUnholyHymnsBearer(stDc, ruleset, dcFoe.id);
    assert.ok(mmMatch && mmMatch.unitId === dch.id && mmMatch.radiusInches === 12.0, "Mounting Madness extends Drowned Chorister Unholy Hymns from 8\" to 12\"");
    // Move dcFoe within 8" of Leviathal Chorus -> Dread Harmony makes rolls Risky (and LCH itself does NOT project Unholy Hymns)
    stDc.units[dcFoe.id] = { x: 10, y: 16, z: 0, rot: 180, markers: {}, flags: [] };
    assert.ok(findOpposingDreadHarmonyBearer(stDc, ruleset, dcFoe.id)?.unitId === lch.id, "Leviathal Chorus projects 8\" Dread Harmony Risky aura");
    const wrChorusMod = evaluateHereticAttackActionModifiers({
      state: stDc, ruleset, attackerProfile: dwr, attackerState: stDc.units[dwr.id]!, targetProfile: dcFoe, targetState: stDc.units[dcFoe.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false,
    });
    assert.ok(wrChorusMod.terms.some((t) => /Wretched Chorus/i.test(t.label) && t.value === 1), "A Wretched Chorus grants +1D Melee within 8\" of friendly Chorister");

    // Leviathan Shoal: Feeding Frenzy (capped at +3D even with 4 bloodied models <=1", excludes Mercenary) & Chosen Sons (TOUGH on first Melee OoA)
    const lsAn = makeUnit({ id: "lsa", code: "LSA", side: "south", modelId: "md_anointedhereticraiders", factionId: HERETIC_FACTION_IDS.leviathanShoal, equipmentIds: ["eq_sacrificialblade"] });
    const lsMerc = makeUnit({ id: "lsm", code: "LSM", side: "south", modelId: "md_observer", factionId: HERETIC_FACTION_IDS.leviathanShoal });
    const b1 = makeUnit({ id: "b1", code: "B1", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_trenchknife"] });
    const b2 = makeUnit({ id: "b2", code: "B2", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_trenchknife"] });
    const b3 = makeUnit({ id: "b3", code: "B3", side: "north", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_trenchknife"] });
    const b4 = makeUnit({ id: "b4", code: "B4", side: "south", modelId: "md_hereticraiders", factionId: HERETIC_FACTION_IDS.leviathanShoal, equipmentIds: ["eq_trenchknife"] });
    const stLs = makeSandboxState(
      HERETIC_FACTION_IDS.leviathanShoal, "fc_newantioch",
      [{ prof: lsAn, x: 10, y: 10, markers: { blood: 2 } }, { prof: b4, x: 10, y: 8.5, markers: { blood: 1 } }, { prof: lsMerc, x: 20, y: 10 }],
      [
        { prof: b1, x: 10, y: 11.5, markers: { blood: 1 } },
        { prof: b2, x: 11.5, y: 10, markers: { blood: 1 } },
        { prof: b3, x: 8.5, y: 10, markers: { blood: 1 } },
      ]
    );
    const ffMod = evaluateHereticAttackActionModifiers({
      state: stLs, ruleset, attackerProfile: lsAn, attackerState: stLs.units[lsAn.id]!, targetProfile: b1, targetState: stLs.units[b1.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false,
    });
    assert.equal(ffMod.terms.find((t) => /Feeding Frenzy/i.test(t.label))?.value, 3, "Feeding Frenzy caps at +3D even with 4 other bloodied models <=1\"");
    stLs.units[lsMerc.id] = { x: 10, y: 12.8, z: 0, rot: 0, markers: {}, flags: [] };
    const ffMerc = evaluateHereticAttackActionModifiers({
      state: stLs, ruleset, attackerProfile: lsMerc, attackerState: stLs.units[lsMerc.id]!, targetProfile: b1, targetState: stLs.units[b1.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false,
    });
    assert.equal(ffMerc.terms.some((t) => /Feeding Frenzy/i.test(t.label)), false, "MERCENARY excluded from Feeding Frenzy");

    // Chosen Sons: first Melee OoA by Leviathan Shoal Anointed adds chosen_sons_tough -> TOUGH keyword
    const lsBlade = extractUnitCombatActions(stLs, ruleset, lsAn.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_sacrificialblade")!;
    const csPlan = executeCombatSubAttack({
      state: stLs, ruleset, attackerId: lsAn.id, action: lsBlade, targetUnitId: b1.id,
      manualActionDice: [6, 6, 6], perTargetDecisions: { [b1.id]: { manualInjuryDice: [6, 6, 6] } },
    });
    assert.ok(csPlan.unitDeltas.find((d) => d.unitId === lsAn.id)?.addFlags.includes("chosen_sons_tough"), "Chosen Sons grants chosen_sons_tough flag on Melee OoA");
    stLs.units[lsAn.id]!.flags.push("chosen_sons_tough");
    assert.ok(resolveEffectiveUnitKeywords(stLs, cat, HERETIC_FACTION_IDS.leviathanShoal, lsAn).has("TOUGH"), "chosen_sons_tough confers TOUGH keyword");
  });

  it("4. Co-located 3-Set Allowlists, Strict v0.1 Exclusions, One-Way Import Invariant, Frozen src/engine/ & 12-Warband Notice Drop", () => {
    for (const id of [...CORE_GEAR_SCRIPTED_IDS, ...HERETIC_SCRIPTED_IDS]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} must be in FULLY_SCRIPTED_IN_MATCH_IDS`);
    }
    for (const id of HERETIC_BAKED_IDS) {
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `${id} must be in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
    }
    for (const id of HERETIC_CAMPAIGN_IDS) {
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `${id} must be in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    // eq_unholytrinket promoted in M8B.1; Puppet Master, Tartarus Claws, Tarnished Armour promoted in M8B.2
    for (const promoted of [
      "eq_unholytrinket",
      "ab_puppetmasteraction",
      "ab_puppetmaster",
      "eq_tartarusclaws",
      "eq_tarnishedarmour",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(promoted), true, `${promoted} promoted by M8B.2`);
    }
    const mustStayUnscripted = [
      "eq_infernalbomb", "eq_gasbombs",
      "ab_infernalmine", "up_infernalmine",
      "eq_tormentorchain",
      "eq_sarcophagusmine", "eq_goldencalfaltar",
    ];
    for (const id of mustStayUnscripted) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), false, `${id} must NOT be in FULLY_SCRIPTED_IN_MATCH_IDS`);
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), false, `${id} must NOT be in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), false, `${id} must NOT be in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    // Strict one-way import audit on hereticLegionPassives.ts
    const leafSrc = fs.readFileSync(
      path.join(process.cwd(), "src", "rulesets", "v1_0", "factions", "hereticLegionPassives.ts"),
      "utf8"
    );
    const imports = [...leafSrc.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(imports.length > 0);
    for (const imp of imports) {
      assert.equal(
        /combatRules|activationRules|moveLosRules|stuntRules|matchActions|blackGrail|courtPassives|ironSultanate|newAntioch/.test(imp),
        false,
        `hereticLegionPassives.ts has forbidden circular/sibling import: ${imp}`
      );
    }

    // Zero edits in frozen dice/combat/LoS src/engine/ modules;
    // rules-agnostic canvas/*, M7B.1 2.5D verticality/contour & scenario-hook seams must carry 0 faction/item/scenario IDs
    const ALLOWED_AGNOSTIC_ENGINE_SEAMS = new Set([
      "src/engine/types.ts",
      "src/engine/state.ts",
      "src/engine/matchLoop.ts",
      "src/engine/interruptStack.ts",
      "src/engine/dice.ts",
      "src/engine/combat.ts",
      "src/engine/stunts.ts",
      "src/engine/canvas.ts",
      "src/engine/losSlice.ts",
      "src/engine/movementContour.ts",
      "src/engine/stagedMove.ts",
      "src/engine/geometry.ts",
      "src/engine/geometry/primitives.ts",
      "src/engine/geometry/movePath3d.ts",
      "src/engine/geometry/pathfinding.ts",
    ]);
    const engineDiffFiles = execSync("git diff --name-only src/engine", { encoding: "utf8" })
      .trim()
      .split(/\r?\n/)
      .filter((f) => Boolean(f) && !f.startsWith("src/engine/canvas/"));
    const forbiddenEngineDiff = engineDiffFiles
      .filter((f) => !ALLOWED_AGNOSTIC_ENGINE_SEAMS.has(f))
      .join("\n");
    assert.equal(forbiddenEngineDiff, "", `core physics/geometry src/engine/ is frozen and must have 0 edits (got: ${forbiddenEngineDiff})`);
    for (const f of engineDiffFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), f), "utf8");
      assert.equal(
        /claim_no_mans_land|hunt_for_heroes|fields_of_glory|the_high_ground|great_war|fc_heretic|fc_newantioch|fc_court|eq_binoculars/.test(content),
        false,
        `${f} must remain 100% rules-agnostic (0 faction/item/scenario IDs)`
      );
    }

    // Conditional skip-safe 12-warband campaign sweep (212 -> lower)
    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (fs.existsSync(campDir)) {
      const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/.test(f)).sort();
      let totalNotices = 0;
      let hl01 = -1;
      let hnr06 = -1;
      for (const f of files) {
        const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
        const parsed = parseTrenchCompanionWarband(raw, ruleset);
        assert.equal(parsed.ok, true);
        totalNotices += parsed.warband!.unscriptedNoticeCount;
        if (f === "warband_01.json") hl01 = parsed.warband!.unscriptedNoticeCount;
        if (f === "warband_06.json") hnr06 = parsed.warband!.unscriptedNoticeCount;
      }
      console.log(`[M5H Campaign Sweep] Total ⚠ v0.1 notices: 212 -> ${totalNotices} | Heretic Legions (01): 13 -> ${hl01} | Naval Raiders (06): 37 -> ${hnr06}`);
      assert.ok(totalNotices < 212, `Expected 12-warband notices < 212, got ${totalNotices}`);
      assert.ok(hl01 < 13, `Expected warband_01 notices < 13, got ${hl01}`);
      assert.ok(hnr06 < 37, `Expected warband_06 notices < 37, got ${hnr06}`);
    }
  });

  it("5. Deliverable 3: ?bench=heretic_5h Proving Ground validation, station geometry & deterministic fuzzer completion", () => {
    const bench = getProvingGroundBench("heretic_5h");
    assert.ok(bench, "Expected heretic_5h in PROVING_GROUND_BENCHES");
    const state = bench.buildState();
    assert.equal(validateAndNormalizeMatchState(state).ok, true, "heretic_5h must pass schema validation");
    assert.equal(state.matchConfig?.provingGround, true);

    const allProfiles = [...state.rosters.south.profiles, ...state.rosters.north.profiles];
    assert.equal(allProfiles.length, 24, "Expected 16 South + 8 North units on heretic_5h");

    for (const p of allProfiles) {
      assert.ok(state.units[p.id], `Unit [${p.code}] must be deployed`);
      const fac = p.factionId ?? state.rosters[p.side].faction ?? null;
      const report = validateUnitLoadout({ state, catalog: cat, factionId: fac, profile: p, sandboxOverride: false });
      assert.equal(report.violations.length, 0, `[${p.code}] loadout violations: ${report.violations.join("; ")}`);
      if (fac) {
        const arm = new Set(resolveMergedFactionArmouryEntries(cat, fac).map((a) => a.itemId.toLowerCase()));
        const innate = new Set((cat.models[p.modelId ?? ""]?.innateEquipment ?? []).map((id) => id.toLowerCase()));
        for (const eqRef of p.loadout?.equipment ?? []) {
          const low = eqRef.id.toLowerCase();
          if (!innate.has(low)) assert.ok(arm.has(low), `[${p.code}] ${low} must be in ${fac} Armoury`);
        }
      }
    }

    // 0 unit overlaps, 0 trench rim straddles, 0 impassable wall overlaps
    const impassableTag = ruleset.movement.impassableTag || "impassable";
    for (let i = 0; i < allProfiles.length; i++) {
      const pA = allProfiles[i];
      const uA = state.units[pA.id]!;
      const hA = getEffectiveSilhouetteHeight(pA, uA, ruleset.statusFlags);
      const fpA = { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base };
      assert.equal(
        isFootprintCleanAgainstSunkenTrenches(fpA, uA.z, state.terrain, ruleset.movement.trenchTag),
        true,
        `[${pA.code}] must not straddle a sunken trench rim`
      );
      for (const piece of state.terrain) {
        if ((piece.tags.includes(impassableTag) || isNonStandableBarrierPiece(piece)) && doesImpassableOrBarrierBlockAtZ(piece, uA.z, hA, impassableTag)) {
          assert.equal(areBaseAndPolygonOverlapping2D(fpA, piece.points), false, `[${pA.code}] overlaps ${piece.label}`);
        }
      }
      for (let j = i + 1; j < allProfiles.length; j++) {
        const pB = allProfiles[j];
        const uB = state.units[pB.id]!;
        const hB = getEffectiveSilhouetteHeight(pB, uB, ruleset.statusFlags);
        if (uA.z < uB.z + hB - 1e-4 && uB.z < uA.z + hA - 1e-4) {
          assert.equal(
            areBasesOverlapping2D(fpA, { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }),
            false,
            `[${pA.code}] and [${pB.code}] must not overlap`
          );
        }
      }
    }

    // Station geometry & base-size checks
    const byCode = (side: Side, code: string) => state.rosters[side].profiles.find((p) => p.code === code)!;
    assert.equal(state.units[byCode("south", "WR").id]!.z, -2.0, "Wretched perched inside -2.0\" trench");
    assert.equal(state.units[byCode("south", "AW").id]!.z, 3.0, "Artillery Witch perched on +3.0\" roof");
    assert.deepEqual(byCode("south", "PAL").base, { kind: "round", mm: 50 }, "Tank Palanquin mounted on 50mm base");
    assert.deepEqual(byCode("south", "LCH").base, { kind: "round", mm: 40 }, "Leviathal Chorus mounted on 40mm base");

    // Binoculars 16" Infiltrator deployment check in special & normal mode
    const depSt = createBlankMatchState(ruleset, { width: 36, height: 36 });
    depSt.deploymentZones = [
      { id: "dz_s", side: "south", label: "S", points: [{ x: 0, y: 0 }, { x: 36, y: 0 }, { x: 36, y: 6 }, { x: 0, y: 6 }] },
      { id: "dz_n", side: "north", label: "N", points: [{ x: 0, y: 30 }, { x: 36, y: 30 }, { x: 36, y: 36 }, { x: 0, y: 36 }] },
    ];
    const priBino = byCode("south", "PRI");
    const nInfil = makeUnit({ id: "ninf", code: "NIN", side: "north", modelId: "md_hereticdeathcommando", factionId: HERETIC_FACTION_IDS.base });
    depSt.rosters.south = { name: "HL", faction: HERETIC_FACTION_IDS.base, profiles: [priBino] };
    depSt.rosters.north = { name: "HLN", faction: HERETIC_FACTION_IDS.base, profiles: [nInfil] };
    depSt.units[priBino.id] = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    depSt.scenarioState = {
      phase: "deployment",
      deployment: { wave: "infiltrator", nextSide: "north", firstStandardSide: "south", lastStandardPlacerSide: "north", infiltratorMode: "special", infiltratorBandInches: 8, placedOrderUnitIds: [priBino.id] },
      startingMoraleCount: { south: 1, north: 1 },
      sideFirstActivationTaken: { south: false, north: false },
      claimedDeeds: {}, turnMeleeKillsByUnit: {}, turnHistory: [], winner: null,
    };
    assert.equal(validateDeploymentPlacement(depSt, ruleset, CLAIM_NO_MANS_LAND_SCENARIO, { unitId: nInfil.id, x: 18, y: 18, rot: 180, useNormalFallback: false }).ok, false, "Binoculars blocks special-mode INFILTRATOR within 16\"");
    depSt.scenarioState.deployment!.infiltratorMode = "normal";
    assert.equal(applyMatchAction(depSt, { type: "deploy_unit", side: "north", unitId: nInfil.id, x: 18, y: 25, useNormalFallback: true }, ruleset).ok, false, "Binoculars blocks normal-mode INFILTRATOR within 16\" outside own DZ");
    assert.equal(applyMatchAction(depSt, { type: "deploy_unit", side: "north", unitId: nInfil.id, x: 18, y: 32, useNormalFallback: true }, ruleset).ok, true, "Binoculars allows deployment inside own DZ");

    // Deterministic Sparring Bot / matchFuzzer smoke pass within Math.max(600, totalUnits * 45)
    const fuzzState = structuredClone(state);
    fuzzState.matchConfig!.provingGround = false;
    fuzzState.matchConfig!.controllers = { south: "ai", north: "ai" };
    const packetCap = Math.max(600, allProfiles.length * 45);
    let cur = fuzzState;
    let packets = 0;
    while (cur.scenarioState?.phase !== "game_over" && packets < packetCap) {
      const side: Side = getAwaitingSide(cur, ruleset, CLAIM_NO_MANS_LAND_SCENARIO) ?? cur.activeSide;
      const dec = chooseNextMatchAction(cur, side, { ruleset });
      assert.ok(dec.packet, `Fuzzer stalled at packet ${packets} (phase=${cur.scenarioState?.phase}, turn=${cur.turn})`);
      const res = applyMatchAction(cur, dec.packet, ruleset);
      assert.equal(res.ok, true, `Fuzzer packet ${packets} (${dec.packet.type}) failed: ${res.ok ? "" : res.reason}`);
      cur = res.state;
      packets += 1;
    }
    assert.equal(cur.scenarioState?.phase, "game_over", `Expected heretic_5h fuzzer to reach game_over within ${packetCap} packets (ran ${packets})`);
    console.log(`[M5H Proving Ground Fuzzer] heretic_5h completed cleanly in ${packets}/${packetCap} packets (winner=${cur.scenarioState?.winner?.side ?? "draw"})`);
  });
});
