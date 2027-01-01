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
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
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
  computeDashRollModifiers,
  computeMeltArmourInjuryOddsExact,
  computeMoveLoSSightlines,
  computeUnitThreatProfileSpec,
  computeUnitWeregildAndStats,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  evaluateNewAntiochAttackActionModifiers,
  evaluateNewAntiochInjuryModifiers,
  evaluateNewAntiochSideMoraleModifiers,
  evaluateNewAntiochSpecialActionRollBonus,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  findBlockingEnemyGuardDogForInfiltrator,
  findFriendlyNewAntiochNegateFearAura,
  getProvingGroundBench,
  isExemptFromDragonslayer,
  NEW_ANTIOCH_BAKED_IDS,
  NEW_ANTIOCH_CAMPAIGN_IDS,
  NEW_ANTIOCH_FACTION_IDS,
  NEW_ANTIOCH_SCRIPTED_IDS,
  PAID_UNIT_ENTRY_UPGRADES,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveMergedFactionArmouryEntries,
  resolveUnitChargeBonusSpec,
  rollMeltArmourInjuryDice,
  targetTriggersTankSplitterMeltArmour,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasShockCharge,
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
  abilityIds?: string[];
  keywords?: string[];
  preserveExportedStats?: boolean;
  statsOverride?: { meleeDice?: number | null; rangedDice?: number | null; armour?: number };
}): UnitProfile {
  const model = cat.models[opts.modelId];
  assert.ok(model, `Missing catalog model ${opts.modelId}`);
  const loadout = buildStarterCatalogUnitLoadout(cat, model, opts.factionId ?? null);
  for (const eqId of opts.equipmentIds ?? []) {
    const eq = cat.equipment[eqId];
    assert.ok(eq, `Missing catalog equipment ${eqId}`);
    const existing = loadout.equipment.find((e) => e.id === eq.id);
    if (existing) existing.count = (existing.count ?? 1) + 1;
    else loadout.equipment.push({ id: eq.id, name: eq.name, count: 1 });
  }
  const purchasedUpgrades: string[] = [];
  for (const upId of opts.upgradeIds ?? []) {
    const paid = PAID_UNIT_ENTRY_UPGRADES.find((u) => u.id === upId);
    const up = cat.upgrades[upId] ?? cat.abilities[upId] ?? (paid ? { id: paid.id, name: paid.name } : { id: upId, name: upId });
    if (!loadout.upgrades.some((u) => u.id === up.id)) {
      loadout.upgrades.push({ id: up.id, name: up.name });
    }
    if (paid) purchasedUpgrades.push(paid.id);
  }
  for (const abId of opts.abilityIds ?? []) {
    const ab = cat.abilities[abId] ?? { id: abId, name: abId };
    if (!loadout.abilities.some((a) => a.id === ab.id)) {
      loadout.abilities.push({ id: ab.id, name: ab.name });
    }
  }
  const prof: UnitProfile = {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? model.name,
    unitType: model.name,
    unitTypeLabel: model.name,
    modelId: model.id,
    factionId: opts.factionId,
    side: opts.side,
    base: structuredClone(model.base),
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.defaultMove ?? model.movement ?? 6,
    fly: Boolean(model.fly),
    keywords: Array.from(new Set([...(model.keywords ?? []), ...(opts.keywords ?? [])])),
    auras: [],
    loadout,
    ...(purchasedUpgrades.length > 0 ? { purchasedUpgrades } : {}),
  };
  if (opts.statsOverride) {
    prof.stats = {
      meleeDice: opts.statsOverride.meleeDice ?? model.meleeDice ?? 0,
      rangedDice: opts.statsOverride.rangedDice ?? model.rangedDice ?? 0,
      armour: opts.statsOverride.armour ?? model.armour ?? 0,
    };
  }
  const metrics = computeUnitWeregildAndStats({
    state: null,
    ruleset,
    factionId: opts.factionId ?? null,
    profile: prof,
    preserveExportedStats: opts.preserveExportedStats,
  });
  prof.keywords = Array.from(new Set([...metrics.keywords, ...(opts.keywords ?? [])]));
  prof.fly = metrics.fly;
  prof.auras = metrics.auras;
  prof.stats = {
    meleeDice: metrics.meleeDice,
    rangedDice: metrics.rangedDice,
    armour: metrics.armour,
    costDucats: metrics.costDucats,
    costGlory: metrics.costGlory,
  };
  prof.meleeDice = metrics.meleeDice;
  prof.rangedDice = metrics.rangedDice;
  prof.armour = metrics.armour;
  prof.ducats = metrics.costDucats;
  prof.glory = metrics.costGlory;
  return prof;
}

function makeSandboxState(
  southFaction: string,
  northFaction: string,
  southUnits: Array<{ prof: UnitProfile; x: number; y: number; z?: number; rot?: number; markers?: Record<string, number>; flags?: string[] }>,
  northUnits: Array<{ prof: UnitProfile; x: number; y: number; z?: number; rot?: number; markers?: Record<string, number>; flags?: string[] }>
): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.activeSide = "south";
  st.rosters.south = { name: "South", faction: southFaction, profiles: southUnits.map((u) => u.prof) };
  st.rosters.north = { name: "North", faction: northFaction, profiles: northUnits.map((u) => u.prof) };
  st.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5501,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    provingGround: false,
  };
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: { south: southUnits.length, north: northUnits.length },
    initiative: {
      turn: 1,
      standingCounts: { south: southUnits.length, north: northUnits.length },
      rawWinnerSide: "south",
      winnerSide: "south",
      pendingStartOfTurnTasks: [],
      decisionMade: true,
      firstActivationSide: "south",
    },
    sideFirstActivationTaken: { south: false, north: false },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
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
  return st;
}

function bruteForceMeltArmour(
  keepCount: 2 | 3,
  injuryDiceMod: number,
  netFlatMod: number
): { noEffect: number; minor: number; down: number; ooa: number } {
  const poolSize = keepCount + Math.abs(injuryDiceMod);
  const rem = poolSize - 1;
  const total = Math.pow(6, rem);
  let noEffect = 0;
  let minor = 0;
  let down = 0;
  let ooa = 0;

  const recurse = (idx: number, acc: number[]) => {
    if (idx === rem) {
      const dice = [6, ...acc].sort((a, b) => (injuryDiceMod < 0 ? a - b : b - a));
      const kept = dice.slice(0, keepCount);
      const sum = kept.reduce((s, d) => s + d, 0) + netFlatMod;
      if (sum >= 9) ooa += 1;
      else if (sum >= 7) down += 1;
      else if (sum >= 2) minor += 1;
      else noEffect += 1;
      return;
    }
    for (let f = 1; f <= 6; f++) {
      acc.push(f);
      recurse(idx + 1, acc);
      acc.pop();
    }
  };
  recurse(0, []);
  return {
    noEffect: noEffect / total,
    minor: minor / total,
    down: down / total,
    ooa: ooa / total,
  };
}

describe("Milestone 5F — Principality of New Antioch, Free State of Prussia & The Red Brigade", () => {
  it("1. Deliverable 1: Engineer Body Armour misprint fix, Ballistic Box Armour vs SHRAPNEL+IGNORE ARMOUR, zero armour/TC double-dips, PAID_UNIT_ENTRY_UPGRADES & Fireteam caps", () => {
    // 1A. Engineer Body Armour keywords fixed to NA p. 12 (no Prussia p. 30 +1 INJURY DICE / RISKY misprint)
    const engArmour = cat.equipment["eq_engineerbodyarmour"];
    assert.ok(engArmour, "eq_engineerbodyarmour must exist");
    const kws = (engArmour.keywords ?? []).map((k) => k.toUpperCase());
    assert.ok(kws.includes("-2 INJURY MODIFIER"));
    assert.ok(kws.includes("INNATE"));
    assert.ok(kws.includes("NEGATE SHRAPNEL"));
    assert.equal(kws.includes("+1 INJURY DICE"), false, "Misprinted +1 INJURY DICE must be gone");
    assert.equal(kws.includes("RISKY"), false, "Misprinted RISKY must be gone");

    // 1B. Zero armour double-dip on Combat Engineer (-2), MHI (-2 Reinforced / -3 Machine), Combat Medic (-1)
    const eng = makeUnit({ id: "eng", code: "CE", side: "south", modelId: "md_combatengineer", factionId: NEW_ANTIOCH_FACTION_IDS.base });
    const engPru = makeUnit({ id: "engP", code: "CEP", side: "south", modelId: "md_combatengineer_freestateofprussia", factionId: NEW_ANTIOCH_FACTION_IDS.prussia });
    const mhiReinf = makeUnit({ id: "mhi1", code: "M1", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_reinforcedarmour"] });
    const mhiMach = makeUnit({ id: "mhi2", code: "M2", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_machinearmour"] });
    const mhiPruMach = makeUnit({ id: "mhi3", code: "M3", side: "south", modelId: "md_mechanisedheavyinfantry_freestateofprussia", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_machinearmour"] });
    const medic = makeUnit({ id: "med", code: "CM", side: "south", modelId: "md_combatmedic", factionId: NEW_ANTIOCH_FACTION_IDS.base });

    assert.equal(eng.armour, -2, "Combat Engineer armour must be -2 (never -4)");
    assert.equal(engPru.armour, -2, "Prussia Combat Engineer armour must be -2");
    assert.equal(mhiReinf.armour, -2, "MHI w/ Reinforced Armour must be -2 (never -4)");
    assert.equal(mhiMach.armour, -3, "MHI w/ Machine Armour must be -3 (never -5)");
    assert.equal(mhiPruMach.armour, -3, "Prussia MHI w/ Machine Armour must be -3");
    assert.equal(medic.armour, -1, "Combat Medic armour must be -1 (never -2)");

    // 1C. Ballistic Box Armour: -1 INJURY DICE vs SHRAPNEL even with IGNORE ARMOUR; 0 vs non-SHRAPNEL
    const attacker = makeUnit({ id: "att", code: "AT", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_grenades", "eq_boltactionrifle"] });
    const stBox = makeSandboxState(NEW_ANTIOCH_FACTION_IDS.base, "fc_hereticlegion", [{ prof: eng, x: 10, y: 10 }], [{ prof: attacker, x: 10, y: 15 }]);
    const vsShrapnelIgnoreArmour = evaluateNewAntiochInjuryModifiers({
      state: stBox,
      catalog: cat,
      attackerProfile: attacker,
      targetProfile: eng,
      targetState: stBox.units[eng.id]!,
      targetKws: resolveEffectiveUnitKeywords(stBox, cat, eng.factionId ?? null, eng),
      targetTotalArmourBeforeIgnore: -2,
      weaponId: "eq_grenades",
      weaponName: "Frag Grenades",
      isMeleeAttack: false,
      isTorture: false,
      hasShrapnel: true,
    });
    assert.equal(vsShrapnelIgnoreArmour.negatesShrapnel, true);
    assert.equal(vsShrapnelIgnoreArmour.injuryTerms.reduce((s, t) => s + t.value, 0), -1, "Ballistic Box Armour must apply -1 INJURY DICE vs SHRAPNEL");

    const vsNonShrapnel = evaluateNewAntiochInjuryModifiers({
      state: stBox,
      catalog: cat,
      attackerProfile: attacker,
      targetProfile: eng,
      targetState: stBox.units[eng.id]!,
      targetKws: resolveEffectiveUnitKeywords(stBox, cat, eng.factionId ?? null, eng),
      targetTotalArmourBeforeIgnore: -2,
      weaponId: "eq_boltactionrifle",
      weaponName: "Bolt-Action Rifle",
      isMeleeAttack: false,
      isTorture: false,
      hasShrapnel: false,
    });
    assert.equal(vsNonShrapnel.injuryTerms.reduce((s, t) => s + t.value, 0), 0, "Ballistic Box Armour must NOT apply vs non-SHRAPNEL");

    // Verify full combatRules preview keeps Ballistic Box Armour -1 InjD even when attack has SHRAPNEL + IGNORE ARMOUR
    const grenAction = extractUnitCombatActions(stBox, ruleset, attacker.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_grenades")!;
    assert.ok(grenAction, "Frag Grenades action expected");
    const shrapIgnoreAction = {
      ...grenAction,
      parsed: { ...grenAction.parsed, hasIgnoreArmour: true, hasShrapnel: true },
    };
    const prev = buildCombatPreviewContext({ state: stBox, ruleset, attackerId: attacker.id, action: shrapIgnoreAction, targetUnitId: eng.id })!;
    assert.equal(prev.targetDefense!.netInjuryOnNormal.netFlatMod, 0, "IGNORE ARMOUR strips -2 armour");
    assert.equal(prev.targetDefense!.negatesShrapnel, true, "Engineer Body Armour negates SHRAPNEL Blood Marker");
    assert.ok(
      prev.targetDefense!.injuryModifiers.some((t) => /Ballistic Box Armour/i.test(t.label) && t.value === -1),
      "Ballistic Box Armour -1 InjD must persist even when IGNORE ARMOUR is present"
    );

    // 1D. TC pre-baked stat delta non-double-dip guards (Anfarro, Attack Dog, Alba Melee-focused MHI)
    const hwFresh = makeUnit({ id: "hw1", code: "HW1", side: "south", modelId: "md_holywarrior", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia, equipmentIds: ["eq_anfarrowarriorscrown"] });
    assert.equal(hwFresh.meleeDice, 2, "Fresh Holy Warrior (base +1) + Anfarro (+1) = +2D Melee");
    const hwBaked = makeUnit({
      id: "hw2", code: "HW2", side: "south", modelId: "md_holywarrior", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia,
      equipmentIds: ["eq_anfarrowarriorscrown", "eq_sword"], preserveExportedStats: true, statsOverride: { meleeDice: 2, rangedDice: 1, armour: 0 },
    });
    assert.equal(hwBaked.meleeDice, 2, "TC-baked Anfarro must stay +2D (no double-dip)");
    const stBake = makeSandboxState(NEW_ANTIOCH_FACTION_IDS.abyssinia, "fc_hereticlegion", [{ prof: hwBaked, x: 10, y: 10 }], [{ prof: attacker, x: 10, y: 11.4 }]);
    const bakedMod = evaluateNewAntiochAttackActionModifiers({
      state: stBake, ruleset, attackerProfile: hwBaked, attackerState: stBake.units[hwBaked.id]!, targetProfile: attacker, targetState: stBake.units[attacker.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false, isLongRange: false, isGrenade: false, isHeavy: false, attackerBaseMeleeStat: hwBaked.meleeDice ?? 0,
    });
    assert.equal(bakedMod.stripBakedMeleeCount, 1, "TC-baked Anfarro strips 1 baked melee die so total stays +2D (no double-dip)");
    const hwFight = extractUnitCombatActions(stBake, ruleset, hwBaked.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "fight")!;
    const hwPrev = buildCombatPreviewContext({ state: stBake, ruleset, attackerId: hwBaked.id, action: hwFight, targetUnitId: attacker.id })!;
    assert.equal(hwPrev.totalActionDiceMod, 2, "TC-baked Holy Warrior (+1 base) + Anfarro (+1) totals +2D (never +3D double-dip)");

    const dogFresh = makeUnit({ id: "d1", code: "D1", side: "south", modelId: "md_trenchdogsoftheredbrigade", factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade, upgradeIds: ["ab_attackdog"] });
    assert.equal(dogFresh.meleeDice, 1, "Fresh Trench Dog (base 0) + Attack Dog (+1) = +1D Melee");
    const dogBaked = makeUnit({
      id: "d2", code: "D2", side: "south", modelId: "md_trenchdogsoftheredbrigade", factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade,
      upgradeIds: ["ab_attackdog"], preserveExportedStats: true, statsOverride: { meleeDice: 1, rangedDice: null, armour: 0 },
    });
    assert.equal(dogBaked.meleeDice, 1, "TC-baked Attack Dog must stay +1D (no double-dip)");

    const albaMhiFresh = makeUnit({ id: "am1", code: "AM1", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.alba });
    assert.equal(albaMhiFresh.meleeDice, 1, "Alba Melee-focused MHI fresh melee = +1D");
    assert.equal(albaMhiFresh.rangedDice, 0, "Alba Melee-focused MHI fresh ranged = +0D");
    const albaMhiBaked = makeUnit({
      id: "am2", code: "AM2", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.alba,
      preserveExportedStats: true, statsOverride: { meleeDice: 1, rangedDice: 0, armour: -2 },
    });
    assert.equal(albaMhiBaked.meleeDice, 1, "TC-baked Alba MHI melee must stay +1D");
    assert.equal(albaMhiBaked.rangedDice, 0, "TC-baked Alba MHI ranged must stay +0D");

    // 1E. PAID_UNIT_ENTRY_UPGRADES costs, Yeoman 5D Bolt-Action Rifle, Red Brigade Dog 5D Frag/Molotov
    const expectedPaidCosts: Record<string, number> = {
      ab_trenchmoles: 10,
      ab_forwardpositions: 10,
      ab_rapidassault: 5,
      ab_chewa: 5,
      ab_flanking: 5,
      ab_berserker: 15,
      ab_fianna: 10,
      ab_gunslinger: 5,
      ab_loyalhound: 5,
      ab_attackdog: 5,
      ab_guarddog: 5,
      ab_mercydog: 5,
    };
    for (const [id, cost] of Object.entries(expectedPaidCosts)) {
      const def = PAID_UNIT_ENTRY_UPGRADES.find((u) => u.id === id);
      assert.ok(def, `PAID_UNIT_ENTRY_UPGRADES missing ${id}`);
      assert.equal(def.cost, cost, `${id} must cost ${cost}D`);
    }

    const yeoman = makeUnit({ id: "ym", code: "YM", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.base });
    const pruYeoman = makeUnit({ id: "pym", code: "PYM", side: "south", modelId: "md_prussianyeomen", factionId: NEW_ANTIOCH_FACTION_IDS.prussia });
    const lt = makeUnit({ id: "lt", code: "LT", side: "south", modelId: "md_lieutenant", factionId: NEW_ANTIOCH_FACTION_IDS.base });
    assert.equal(resolveEffectiveEquipmentProfile(cat, NEW_ANTIOCH_FACTION_IDS.base, yeoman, "eq_boltactionrifle")?.cost, 5, "Yeoman Bolt-Action Rifle = 5D");
    assert.equal(resolveEffectiveEquipmentProfile(cat, NEW_ANTIOCH_FACTION_IDS.prussia, pruYeoman, "eq_boltactionrifle")?.cost, 5, "Prussian Yeoman Bolt-Action Rifle = 5D");
    assert.equal(resolveEffectiveEquipmentProfile(cat, NEW_ANTIOCH_FACTION_IDS.base, lt, "eq_boltactionrifle")?.cost, 10, "Non-Yeoman Bolt-Action Rifle = 10D");
    assert.equal(resolveEffectiveEquipmentProfile(cat, NEW_ANTIOCH_FACTION_IDS.redBrigade, dogFresh, "eq_grenades")?.cost, 5, "Red Brigade Trench Dog Frag Grenades = 5D");
    assert.equal(resolveEffectiveEquipmentProfile(cat, NEW_ANTIOCH_FACTION_IDS.redBrigade, dogFresh, "eq_molotovcocktail")?.cost, 5, "Red Brigade Trench Dog Molotov = 5D");

    // 1F. Fireteam count caps (Base NA = 2, Prussia = 3, Red Brigade = 2 + up to 2 Loyal Hound dog-handler teams)
    const mkFt = (i: number, fac: string, modelId = "md_yeoman", up?: string[]) =>
      makeUnit({ id: `ft_${fac}_${i}`, code: `F${i}`, side: "south", modelId, factionId: fac, keywords: ["FIRETEAM"], upgradeIds: up });
    const na6Ft = validateWarbandRoster({
      ruleset, factionId: NEW_ANTIOCH_FACTION_IDS.base,
      profiles: [1, 2, 3, 4, 5, 6].map((i) => mkFt(i, NEW_ANTIOCH_FACTION_IDS.base)),
    });
    assert.ok(na6Ft.rosterViolations.some((v) => /max 2 Fireteams/i.test(v)), "Base NA must reject 3 Fireteams (6 models)");

    const pru6Ft = validateWarbandRoster({
      ruleset, factionId: NEW_ANTIOCH_FACTION_IDS.prussia,
      profiles: [1, 2, 3, 4, 5, 6].map((i) => mkFt(i, NEW_ANTIOCH_FACTION_IDS.prussia, "md_prussianyeomen")),
    });
    assert.equal(pru6Ft.rosterViolations.some((v) => /Fireteams/i.test(v)), false, "Prussia Expert Fireteams allows 3 Fireteams (6 models)");
    const pru8Ft = validateWarbandRoster({
      ruleset, factionId: NEW_ANTIOCH_FACTION_IDS.prussia,
      profiles: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => mkFt(i, NEW_ANTIOCH_FACTION_IDS.prussia, "md_prussianyeomen")),
    });
    assert.ok(pru8Ft.rosterViolations.some((v) => /max 3 Fireteams/i.test(v)), "Prussia must reject 4 Fireteams (8 models)");

    const rb8Ft = validateWarbandRoster({
      ruleset, factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade,
      profiles: [
        mkFt(1, NEW_ANTIOCH_FACTION_IDS.redBrigade),
        mkFt(2, NEW_ANTIOCH_FACTION_IDS.redBrigade),
        mkFt(3, NEW_ANTIOCH_FACTION_IDS.redBrigade),
        mkFt(4, NEW_ANTIOCH_FACTION_IDS.redBrigade),
        mkFt(5, NEW_ANTIOCH_FACTION_IDS.redBrigade, "md_yeoman", ["ab_loyalhound"]),
        mkFt(6, NEW_ANTIOCH_FACTION_IDS.redBrigade, "md_trenchdogsoftheredbrigade", ["ab_loyalhound"]),
        mkFt(7, NEW_ANTIOCH_FACTION_IDS.redBrigade, "md_yeoman", ["ab_loyalhound"]),
        mkFt(8, NEW_ANTIOCH_FACTION_IDS.redBrigade, "md_trenchdogsoftheredbrigade", ["ab_loyalhound"]),
      ],
    });
    assert.equal(rb8Ft.rosterViolations.some((v) => /Fireteams/i.test(v)), false, "Red Brigade allows 2 base + 2 Loyal Hound dog-handler Fireteams (8 models)");
  });

  it("2. Deliverable 2A: Base New Antioch & Shared Prussia (Sniper Priest, Cleric/Feldkaplan, Shock Trooper/Alba Reiver, Combat Engineer Fortify+MoveLoS, Combat Medic, Mercenary exclusion)", () => {
    const sp = makeUnit({ id: "sp", code: "SP", side: "south", modelId: "md_sniperpriest", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_sniperrifle", "eq_trenchknife"] });
    const cleric = makeUnit({ id: "tc", code: "TC", side: "south", modelId: "md_trenchcleric", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_semiautomaticrifle"] });
    const eireCleric = makeUnit({ id: "ec", code: "EC", side: "south", modelId: "md_trenchcleric_eire", factionId: NEW_ANTIOCH_FACTION_IDS.eire, equipmentIds: ["eq_semiautomaticrifle"] });
    const ally = makeUnit({ id: "ym", code: "YM", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.base });
    const naEng = makeUnit({ id: "ce", code: "CE", side: "south", modelId: "md_combatengineer", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_satchelcharge", "eq_submachinegun"] });
    const pruEng = makeUnit({ id: "cep", code: "CEP", side: "south", modelId: "md_combatengineer_freestateofprussia", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_satchelcharge", "eq_submachinegun"] });
    const medic = makeUnit({ id: "med", code: "CM", side: "south", modelId: "md_combatmedic", factionId: NEW_ANTIOCH_FACTION_IDS.base });
    const foeHuman = makeUnit({ id: "foe1", code: "HT", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"] });
    const foeDemon = makeUnit({ id: "foe2", code: "HK", side: "north", modelId: "md_hellknight", factionId: "fc_courtofthesevenheadedserpent" });

    // 2A. Sniper Priest: Absolute Faith blocks opponent Blood spend on Ranged, NOT Melee
    assert.equal(unitBlocksOpponentBloodSpendOnAttack(sp, cat, { isRangedAttack: true, isMeleeAttack: false, actionMode: "shoot" }), true);
    assert.equal(unitBlocksOpponentBloodSpendOnAttack(sp, cat, { isRangedAttack: false, isMeleeAttack: true, actionMode: "fight" }), false);

    // 2B. Sniper Priest Aim ACTION (+2D Risky roll -> +2D Ranged for rest of Activation, MoveLoS parity)
    let st = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.base,
      "fc_hereticlegion",
      [
        { prof: sp, x: 10, y: 10, markers: { blood: 2 } },
        { prof: cleric, x: 14, y: 10 },
        { prof: ally, x: 17, y: 10, markers: { blood: 2 } },
        { prof: naEng, x: 20, y: 10 },
        { prof: medic, x: 17, y: 11.2 },
      ],
      [
        { prof: foeHuman, x: 10, y: 20, flags: ["down"] },
        { prof: foeDemon, x: 18, y: 20, flags: ["down"] },
      ]
    );
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: sp.id }, ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    const aimBonus = evaluateNewAntiochSpecialActionRollBonus({
      state: st, ruleset, actorProfile: sp, actorState: st.units[sp.id]!, actionId: "aim",
    });
    assert.equal(aimBonus.diceMod, 2, "Sniper Priest Aim ACTION gets +2D on its Risky roll");
    r = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: sp.id, actionId: "aim", manualActionDice: [6, 5, 4, 3] }, ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    assert.ok(st.activeActivation?.appliedTriggers.includes("sniper_aim_active"));

    const spShoot = extractUnitCombatActions(st, ruleset, sp.id).find((a) => a.sourceId === "eq_sniperrifle")!;
    const spPrev = buildCombatPreviewContext({
      state: st, ruleset, attackerId: sp.id, action: spShoot, targetUnitId: foeHuman.id,
      toggles: { attackerBloodSpentByOpponent: 2 },
    })!;
    assert.ok(spPrev.actionModifiers.some((t) => /Aim/i.test(t.label) && t.value === 2), "Aim grants +2D to Ranged Success Roll");
    assert.equal(
      spPrev.actionModifiers.some((t) => /Blood/i.test(t.label) && t.value < 0),
      false,
      "Absolute Faith blocks opponent Blood spend in Ranged preview"
    );
    const losAim = computeMoveLoSSightlines({ state: st, ruleset, unitId: sp.id, originPos: { x: 10, y: 10, z: 0 } })!;
    const foeLine = losAim.targets.find((l) => l.targetUnitId === foeHuman.id);
    assert.ok(foeLine && (foeLine.courtRangedModifiers ?? []).some((m) => /Aim/i.test(m.label) && m.value === 2), "MoveLoS preview reflects Sniper Aim +2D");

    // 2C. Onward Christian Soldiers! (8" NEGATE FEAR aura on Base Cleric, NOT on Éire Cleric!) + God is With Us!
    const auraFromBase = findFriendlyNewAntiochNegateFearAura(st, ruleset, ally.id);
    assert.ok(auraFromBase && auraFromBase.unitId === cleric.id, "Base Trench Cleric projects 8\" Onward Christian Soldiers! aura");
    const stEireCleric = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.eire, "fc_hereticlegion",
      [{ prof: eireCleric, x: 10, y: 10 }, { prof: ally, x: 13, y: 10 }],
      [{ prof: foeHuman, x: 10, y: 20 }]
    );
    assert.equal(findFriendlyNewAntiochNegateFearAura(stEireCleric, ruleset, ally.id), null, "Éire Trench Cleric must NOT project Onward Christian Soldiers!");

    // God is With Us! places 1 BLESSING MARKER within 6"
    st.activeActivation = null;
    st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: cleric.id }, ruleset).state;
    r = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: cleric.id, actionId: "god_is_with_us", targetUnitId: ally.id, manualActionDice: [5, 4] }, ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.units[ally.id]!.markers.blessing, 1, "God is With Us! must grant +1 BLESSING MARKER");

    // 2D. Shock Charge, Assault Drill (Base NA yes, Prussia Stosstruppen NO), Alba Reiver Legacy (2H-as-1H + NEGATE HEAVY)
    const naShock = makeUnit({ id: "st1", code: "ST1", side: "south", modelId: "md_shocktrooper", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_greathammer"] });
    const pruStoss = makeUnit({ id: "st2", code: "ST2", side: "south", modelId: "md_stosstruppen", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_greathammer"] });
    const albaShock = makeUnit({ id: "st3", code: "ST3", side: "south", modelId: "md_shocktrooper_alba", factionId: NEW_ANTIOCH_FACTION_IDS.alba, equipmentIds: ["eq_greatsword", "eq_trenchshield"] });
    assert.equal(unitHasShockCharge(naShock, cat), true, "Base NA Shock Trooper has Shock Charge (2D6 keep highest)");
    assert.equal(unitHasShockCharge(pruStoss, cat), true, "Prussian Stosstruppen has Shock Charge (2D6 keep highest)");
    assert.equal(resolveUnitChargeBonusSpec(naShock, cat, ruleset).kind, "d6", "Base NA Shock Trooper uses D6 charge bonus pool (with Shock Charge 2D6 keep highest)");
    assert.equal(resolveUnitChargeBonusSpec(pruStoss, cat, ruleset).kind, "heavy_zero", "Prussian Stosstruppen carrying HEAVY Great Hammer (no Assault Drill) gets 0\" Charge Bonus");

    const stShock = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.base, "fc_hereticlegion",
      [{ prof: naShock, x: 10, y: 10 }, { prof: pruStoss, x: 14, y: 10 }, { prof: albaShock, x: 18, y: 10 }],
      [{ prof: foeHuman, x: 10, y: 18 }]
    );
    const naHammer = extractUnitCombatActions(stShock, ruleset, naShock.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_greathammer")!;
    const pruHammer = extractUnitCombatActions(stShock, ruleset, pruStoss.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_greathammer")!;
    assert.equal(naHammer.parsed.hasHeavy, false, "Base NA Assault Drill strips HEAVY on 1 Melee Weapon");
    assert.equal(pruHammer.parsed.hasHeavy, true, "Prussian Stosstruppen lacks Assault Drill so Great Hammer stays HEAVY");
    const albaVal = validateUnitLoadout({ catalog: cat, factionId: NEW_ANTIOCH_FACTION_IDS.alba, profile: albaShock });
    assert.equal(albaVal.violations.length, 0, `Alba Reiver Legacy must allow Great Sword (2H as 1H) + Trench Shield (got: ${albaVal.violations.join("; ")})`);

    // 2E. Combat Engineer: Battlefield Demolition (Base NA yes, Prussia NO) & Fortify ACTION (+MoveLoS parity, clears on move)
    const stEng = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.base, "fc_hereticlegion",
      [{ prof: naEng, x: 10, y: 10 }, { prof: pruEng, x: 14, y: 10 }],
      [{ prof: foeHuman, x: 10, y: 20 }]
    );
    const naSatchel = extractUnitCombatActions(stEng, ruleset, naEng.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_satchelcharge")!;
    const pruSatchel = extractUnitCombatActions(stEng, ruleset, pruEng.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_satchelcharge")!;
    assert.equal(naSatchel.parsed.hasHeavy, false, "Base NA Combat Engineer Battlefield Demolition strips HEAVY on Satchel Charge");
    assert.equal(pruSatchel.parsed.hasHeavy, true, "Prussia Combat Engineer lacks Battlefield Demolition so Satchel Charge stays HEAVY");

    let stFort = applyMatchAction(stEng, { type: "start_activation", side: "south", unitId: naEng.id }, ruleset).state;
    stFort = applyMatchAction(stFort, { type: "unit_special_action", side: "south", unitId: naEng.id, actionId: "fortify", manualActionDice: [5, 4] }, ruleset).state;
    assert.ok(stFort.units[naEng.id]!.flags.includes("fortified"), "Fortify ACTION sets fortified flag");
    const foeShot = extractUnitCombatActions(stFort, ruleset, foeHuman.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const fortPrev = buildCombatPreviewContext({ state: stFort, ruleset, attackerId: foeHuman.id, action: foeShot, targetUnitId: naEng.id })!;
    assert.equal(fortPrev.cover.hasCover, true, "Fortified Combat Engineer gains COVER in combat preview");
    const fortMoveLos = computeMoveLoSSightlines({ state: stFort, ruleset, unitId: foeHuman.id, originPos: { x: 10, y: 20, z: 0 } })!;
    assert.equal(fortMoveLos.targets.find((l) => l.targetUnitId === naEng.id)?.hasCover, true, "Fortified Combat Engineer gains COVER in moveLosRules preview");
    stFort = applyMatchAction(stFort, { type: "move_unit", side: "south", unitId: naEng.id, mode: "move", to: { x: 10, y: 12, z: 0 } }, ruleset).state;
    assert.equal(stFort.units[naEng.id]!.flags.includes("fortified"), false, "Moving clears fortified flag");

    // 2F. Combat Medic: Expert Medic (+2D Treat) + Finish the Fallen (+1 InjD vs Down non-Grail/non-Demonic)
    const stMed = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.base, "fc_hereticlegion",
      [{ prof: medic, x: 10, y: 10 }, { prof: ally, x: 11.4, y: 10, markers: { blood: 2 } }],
      [{ prof: foeHuman, x: 10, y: 11.4, flags: ["down"] }, { prof: foeDemon, x: 10, y: 8.4, flags: ["down"] }]
    );
    assert.equal(evaluateNewAntiochSpecialActionRollBonus({
      state: stMed, ruleset, actorProfile: medic, actorState: stMed.units[medic.id]!, actionId: "treat",
    }).diceMod, 2, "Expert Medic grants +2D to Treat ACTION");
    const finHuman = evaluateNewAntiochInjuryModifiers({
      state: stMed, catalog: cat, attackerProfile: medic, targetProfile: foeHuman, targetState: stMed.units[foeHuman.id]!,
      targetKws: resolveEffectiveUnitKeywords(stMed, cat, foeHuman.factionId ?? null, foeHuman),
      targetTotalArmourBeforeIgnore: 0, weaponId: "eq_misericordia", weaponName: "Misericordia", isMeleeAttack: true, isTorture: false, hasShrapnel: false,
    });
    assert.equal(finHuman.injuryTerms.reduce((s, t) => s + t.value, 0), 1, "Finish the Fallen grants +1 InjD vs Down human");
    const finDemon = evaluateNewAntiochInjuryModifiers({
      state: stMed, catalog: cat, attackerProfile: medic, targetProfile: foeDemon, targetState: stMed.units[foeDemon.id]!,
      targetKws: resolveEffectiveUnitKeywords(stMed, cat, foeDemon.factionId ?? null, foeDemon),
      targetTotalArmourBeforeIgnore: 0, weaponId: "eq_misericordia", weaponName: "Misericordia", isMeleeAttack: true, isTorture: false, hasShrapnel: false,
    });
    assert.equal(finDemon.injuryTerms.reduce((s, t) => s + t.value, 0), 0, "Finish the Fallen must NOT apply vs DEMONIC target");

    // 2G. MERCENARY without NEW ANTIOCH excluded from warband-wide Prussia +4" Grenades
    const merc = makeUnit({ id: "merc", code: "MC", side: "south", modelId: "md_witchburner", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_grenades"], keywords: ["MERCENARY"] });
    const stMerc = makeSandboxState(NEW_ANTIOCH_FACTION_IDS.prussia, "fc_hereticlegion", [{ prof: merc, x: 10, y: 10 }], [{ prof: foeHuman, x: 10, y: 20 }]);
    const mercGren = extractUnitCombatActions(stMerc, ruleset, merc.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_grenades")!;
    assert.equal(mercGren.rangeInches, 8, "MERCENARY without NEW ANTIOCH must NOT get Prussia +4\" Masters of the Grenade");
  });

  it("3. Deliverable 2B: Free State of Prussia (Masters of the Grenade +4\" parity, Rapid Assault +1D Dash, Holy Smoke, Tank-Splitter Sword Melt Armour exact combinatorics & live roll)", () => {
    const stoss = makeUnit({ id: "sts", code: "STS", side: "south", modelId: "md_stosstruppen", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_grenades"], upgradeIds: ["ab_rapidassault"] });
    const hpt = makeUnit({ id: "hpt", code: "HPT", side: "south", modelId: "md_hauptmann", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_tanksplittersword"] });
    const kaplan = makeUnit({ id: "fk", code: "FK", side: "south", modelId: "md_feldkaplan", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_holysmoke"] });
    const armTarget = makeUnit({ id: "arm", code: "ARM", side: "north", modelId: "md_anointedheavyinfantry", factionId: "fc_hereticlegion" });
    const unarmTarget = makeUnit({ id: "unarm", code: "UN", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" });
    const shieldOnlyTarget = makeUnit({ id: "shd", code: "SH", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchshield"] });

    const st = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.prussia,
      "fc_hereticlegion",
      [
        { prof: stoss, x: 10, y: 10 },
        { prof: hpt, x: 16, y: 16 },
        { prof: kaplan, x: 22, y: 10, flags: ["holy_smoke"] },
      ],
      [
        { prof: armTarget, x: 16, y: 17.6 },
        { prof: unarmTarget, x: 17.5, y: 16 },
        { prof: shieldOnlyTarget, x: 14.5, y: 16 },
      ]
    );

    // 3A. Masters of the Grenade +4" across combatRules, moveLosRules & Threat (T)
    const pruGren = extractUnitCombatActions(st, ruleset, stoss.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_grenades")!;
    assert.equal(pruGren.rangeInches, 12, "Prussia Frag Grenades range = 8\" + 4\" = 12\"");
    const threatSpec = computeUnitThreatProfileSpec(st, ruleset, stoss.id);
    assert.equal(threatSpec?.maxThreatRangeInches, 12, "Threat (T) range parity = 12\"");

    // 3B. Rapid Assault +1D Dash
    assert.equal(computeDashRollModifiers(st, ruleset, stoss.id).diceMod, 1, "Rapid Assault grants +1D Dash");

    // 3C. Holy Smoke: NEGATE FEAR + -1 INJURY DICE when active; opt-out disables both
    assert.ok(resolveEffectiveUnitKeywords(st, cat, kaplan.factionId ?? null, kaplan).has("NEGATE FEAR"), "Active Holy Smoke grants NEGATE FEAR");
    const smokeInj = evaluateNewAntiochInjuryModifiers({
      state: st, catalog: cat, attackerProfile: unarmTarget, targetProfile: kaplan, targetState: st.units[kaplan.id]!,
      targetKws: resolveEffectiveUnitKeywords(st, cat, kaplan.factionId ?? null, kaplan),
      targetTotalArmourBeforeIgnore: 0, weaponId: "eq_boltactionrifle", weaponName: "Bolt-Action Rifle", isMeleeAttack: false, isTorture: false, hasShrapnel: false,
    });
    assert.equal(smokeInj.injuryTerms.reduce((s, t) => s + t.value, 0), -1, "Active Holy Smoke grants -1 INJURY DICE");
    st.units[kaplan.id]!.flags = ["holy_smoke_declined"];
    const smokeOff = evaluateNewAntiochInjuryModifiers({
      state: st, catalog: cat, attackerProfile: unarmTarget, targetProfile: kaplan, targetState: st.units[kaplan.id]!,
      targetKws: resolveEffectiveUnitKeywords(st, cat, kaplan.factionId ?? null, kaplan),
      targetTotalArmourBeforeIgnore: 0, weaponId: "eq_boltactionrifle", weaponName: "Bolt-Action Rifle", isMeleeAttack: false, isTorture: false, hasShrapnel: false,
    });
    assert.equal(smokeOff.injuryTerms.reduce((s, t) => s + t.value, 0), 0, "Declined Holy Smoke gives 0 Injury Dice");

    // 3D. Tank-Splitter Sword Melt Armour eligibility + Dragonslayer exemption
    assert.equal(targetTriggersTankSplitterMeltArmour(st, cat, armTarget, -2), true, "Armoured target triggers Melt Armour");
    assert.equal(targetTriggersTankSplitterMeltArmour(st, cat, shieldOnlyTarget, -1), true, "Shielded target triggers Melt Armour");
    assert.equal(targetTriggersTankSplitterMeltArmour(st, cat, unarmTarget, 0), false, "0-Armour unshielded target must NOT trigger Melt Armour");
    assert.equal(isExemptFromDragonslayer("eq_tanksplittersword"), true, "Tank-Splitter Sword ignores Dragonslayer");
    assert.equal(isExemptFromDragonslayer("eq_sword"), false);

    // 3E. Exact closed-form Melt Armour combinatorics verified against brute-force enumeration
    for (const [keep, mod, flat] of [
      [2, 0, -2],
      [2, 1, -2],
      [2, -1, -2],
      [2, -2, -1],
      [3, 0, -2],
      [3, 1, -2],
    ] as Array<[2 | 3, number, number]>) {
      const exact = computeMeltArmourInjuryOddsExact({
        rulesetDice: ruleset.dice,
        keepCount: keep,
        injuryDiceMod: mod,
        netFlatMod: flat,
      });
      const bf = bruteForceMeltArmour(keep, mod, flat);
      assert.ok(Math.abs(exact.noEffectProb - bf.noEffect) < 1e-9, `Melt Armour (${keep},${mod},${flat}) noEffect mismatch`);
      assert.ok(Math.abs(exact.minorHitProb - bf.minor) < 1e-9, `Melt Armour (${keep},${mod},${flat}) minor mismatch`);
      assert.ok(Math.abs(exact.downProb - bf.down) < 1e-9, `Melt Armour (${keep},${mod},${flat}) down mismatch`);
      assert.ok(Math.abs(exact.outOfActionProb - bf.ooa) < 1e-9, `Melt Armour (${keep},${mod},${flat}) ooa mismatch`);
    }

    // Live rollMeltArmourInjuryDice always pre-sets 1 die to 6
    const liveDice = rollMeltArmourInjuryDice(2, 1, () => 0.0);
    assert.deepEqual(liveDice, [6, 1, 1], "Live Melt Armour roll pre-sets 1 die to 6 before rolling remaining dice");

    // Verify combatRules preview applies Melt Armour on armoured target and NOT on 0-armour target
    const tsAct = extractUnitCombatActions(st, ruleset, hpt.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_tanksplittersword")!;
    const prevArm = buildCombatPreviewContext({ state: st, ruleset, attackerId: hpt.id, action: tsAct, targetUnitId: armTarget.id })!;
    const prevUnarm = buildCombatPreviewContext({ state: st, ruleset, attackerId: hpt.id, action: tsAct, targetUnitId: unarmTarget.id })!;
    assert.equal(prevArm.targetDefense!.meltArmourActive, true);
    assert.equal(prevUnarm.targetDefense!.meltArmourActive, false);
    assert.ok(prevArm.odds!.outOfActionProb > 0.2, "Melt Armour pre-set 6 dramatically raises OoA odds against -2 target");
  });

  it("4. Deliverable 2C: Abyssinia, Papal States, Éire Rangers & Kingdom of Alba", () => {
    // 4A. Abyssinia: Chewa (+1D/+2D cap), Short-Range Marksmanship (MoveLoS parity), Shotel (ignores Shield, keeps Cover), Holy Water + Tabot + Blessed Psalm + Arise and be Healed!
    const chewa = makeUnit({ id: "chw", code: "CHW", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia, upgradeIds: ["ab_chewa"], equipmentIds: ["eq_shotel", "eq_boltactionrifle"] });
    const ally1 = makeUnit({ id: "a1", code: "A1", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia });
    const ally2 = makeUnit({ id: "a2", code: "A2", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia });
    const ally3 = makeUnit({ id: "a3", code: "A3", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia });
    const hw = makeUnit({ id: "hw", code: "HW", side: "south", modelId: "md_holywarrior", factionId: NEW_ANTIOCH_FACTION_IDS.abyssinia, equipmentIds: ["eq_holywateroflalibela", "eq_tabot", "eq_shotel"] });
    const shieldEnemy = makeUnit({ id: "se", code: "SE", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_standardarmour", "eq_trenchshield"] });

    let stAby = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.abyssinia, "fc_hereticlegion",
      [
        { prof: chewa, x: 10, y: 10 },
        { prof: ally1, x: 11.4, y: 11.4 },
        { prof: ally2, x: 8.6, y: 11.4 },
        { prof: ally3, x: 10, y: 12.8 },
        { prof: hw, x: 20, y: 10, markers: { blessing: 2, blood: 2 }, flags: ["down", "holy_water_lalibela"] },
      ],
      [{ prof: shieldEnemy, x: 10, y: 11.4 }]
    );

    // Chewa caps at +2D even with 3 other friendlies within 1"
    const chwMod = evaluateNewAntiochAttackActionModifiers({
      state: stAby, ruleset, attackerProfile: chewa, attackerState: stAby.units[chewa.id]!, targetProfile: shieldEnemy, targetState: stAby.units[shieldEnemy.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false, isLongRange: false, isGrenade: false, isHeavy: false, attackerBaseMeleeStat: 0,
    });
    assert.equal(chwMod.terms.find((t) => /Chewa/i.test(t.label))?.value, 2, "Chewa caps at +2D");

    // Short-Range Marksmanship (+1D at Short Range on Abyssinia Yeoman Rifle, NOT Long Range, NOT Grenade/HEAVY)
    const srmShort = evaluateNewAntiochAttackActionModifiers({
      state: stAby, ruleset, attackerProfile: chewa, attackerState: stAby.units[chewa.id]!, targetProfile: shieldEnemy, targetState: stAby.units[shieldEnemy.id]!,
      actionMode: "shoot", isRangedAttack: true, isMeleeAttack: false, isTorture: false, isLongRange: false, isGrenade: false, isHeavy: false, attackerBaseMeleeStat: 0,
    });
    assert.equal(srmShort.terms.find((t) => /Short-Range/i.test(t.label))?.value, 1);
    const srmGren = evaluateNewAntiochAttackActionModifiers({
      state: stAby, ruleset, attackerProfile: chewa, attackerState: stAby.units[chewa.id]!, targetProfile: shieldEnemy, targetState: stAby.units[shieldEnemy.id]!,
      actionMode: "shoot", isRangedAttack: true, isMeleeAttack: false, isTorture: false, isLongRange: false, isGrenade: true, isHeavy: false, attackerBaseMeleeStat: 0,
    });
    assert.equal(srmGren.terms.some((t) => /Short-Range/i.test(t.label)), false, "Short-Range Marksmanship excludes Grenades");

    // Shotel bypasses Shield (-1) while keeping Standard Armour (-1)
    const shotelAct = extractUnitCombatActions(stAby, ruleset, chewa.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_shotel")!;
    const shotelPrev = buildCombatPreviewContext({ state: stAby, ruleset, attackerId: chewa.id, action: shotelAct, targetUnitId: shieldEnemy.id })!;
    assert.equal(shotelPrev.targetDefense!.netInjuryOnNormal.netFlatMod, -1, "Shotel ignores Trench Shield (-1) while preserving Standard Armour (-1)");

    // Holy Water (+1D on Arise and be Healed!), Arise stands up free + removes D3 Blood, Tabot awards +1 Blessing, Blessed Psalm transfers 1 Blessing (no roll)
    assert.equal(evaluateNewAntiochSpecialActionRollBonus({
      state: stAby, ruleset, actorProfile: hw, actorState: stAby.units[hw.id]!, actionId: "arise_and_be_healed",
    }).diceMod, 1, "Holy Water gives +1D to Arise and be Healed!");
    stAby = applyMatchAction(stAby, { type: "start_activation", side: "south", unitId: hw.id }, ruleset).state;
    stAby = applyMatchAction(stAby, { type: "unit_special_action", side: "south", unitId: hw.id, actionId: "arise_and_be_healed", targetUnitId: hw.id, manualActionDice: [6, 5, 4] }, ruleset).state;
    assert.equal(stAby.pendingReaction?.kind, "special_action_choice", "Human Arise and be Healed! pauses in post-roll D3 heal allocator");
    const ariseAlloc = (stAby.pendingReaction?.payload as { d3Allocator?: { defaultStandUp: boolean; defaultRemoveBlood: number; defaultRemoveInfection: number } })?.d3Allocator;
    assert.ok(ariseAlloc, "Expected d3Allocator payload on Arise and be Healed!");
    stAby = applyMatchAction(stAby, { type: "resolve_special_choice", side: "south", reactionId: stAby.pendingReaction!.id, choice: "d3_allocate", standUp: ariseAlloc.defaultStandUp, removeBlood: ariseAlloc.defaultRemoveBlood, removeInfection: ariseAlloc.defaultRemoveInfection }, ruleset).state;
    assert.equal(stAby.units[hw.id]!.flags.includes("down"), false, "Arise and be Healed! stands target up for free");
    assert.ok((stAby.units[hw.id]!.markers.blood ?? 0) < 2, "Arise and be Healed! removes D3 Blood");
    assert.equal(stAby.units[hw.id]!.markers.blessing, 3, "Tabot awards +1 BLESSING MARKER when friendly ACTION removes Blood");
    stAby = applyMatchAction(stAby, { type: "unit_special_action", side: "south", unitId: hw.id, actionId: "blessed_psalm", targetUnitId: chewa.id }, ruleset).state;
    assert.equal(stAby.units[hw.id]!.markers.blessing, 2, "Blessed Psalm spends 1 Blessing from Holy Warrior");
    assert.equal(stAby.units[chewa.id]!.markers.blessing, 1, "Blessed Psalm transfers 1 Blessing to ally");

    // 4B. Papal States: Swiss Guard NEGATE FEAR & Supreme Pontiff's Crucifix (failed Risky does NOT end Activation)
    const lector = makeUnit({ id: "lec", code: "LEC", side: "south", modelId: "md_trenchcleric_lector", factionId: NEW_ANTIOCH_FACTION_IDS.papal, equipmentIds: ["eq_supremepontiffscrucifix"], upgradeIds: ["up_swissguard"] });
    assert.ok(resolveEffectiveUnitKeywords(null, cat, lector.factionId ?? null, lector).has("NEGATE FEAR"), "Swiss Guard grants NEGATE FEAR");
    let stPap = makeSandboxState(NEW_ANTIOCH_FACTION_IDS.papal, "fc_hereticlegion", [{ prof: lector, x: 10, y: 10 }], [{ prof: shieldEnemy, x: 10, y: 20 }]);
    stPap = applyMatchAction(stPap, { type: "start_activation", side: "south", unitId: lector.id }, ruleset).state;
    stPap = applyMatchAction(stPap, { type: "unit_special_action", side: "south", unitId: lector.id, actionId: "arise_and_be_healed", targetUnitId: lector.id, manualActionDice: [1, 1] }, ruleset).state;
    assert.ok(stPap.activeActivation !== null && stPap.activeActivation.unitId === lector.id, "Supreme Pontiff's Crucifix prevents failed Risky Action from ending Activation");

    // 4C. Éire Rangers: Berserker (NEGATE FEAR, 0 Blood ever, no Armour / Shields legal), Carnyx, Hit & Run (-1D vs retreating), Away Serpents! (-1D vs >=40mm, knocks Down)
    const brsIllegal = makeUnit({ id: "b1", code: "B1", side: "south", modelId: "md_shocktrooper", factionId: NEW_ANTIOCH_FACTION_IDS.eire, upgradeIds: ["ab_berserker"], equipmentIds: ["eq_standardarmour"] });
    const brsLegal = makeUnit({ id: "b2", code: "B2", side: "south", modelId: "md_shocktrooper", factionId: NEW_ANTIOCH_FACTION_IDS.eire, upgradeIds: ["ab_berserker"], equipmentIds: ["eq_trenchshield", "eq_sword"] });
    assert.ok(validateUnitLoadout({ catalog: cat, factionId: NEW_ANTIOCH_FACTION_IDS.eire, profile: brsIllegal }).violations.some((v) => /Berserker.*Armour/i.test(v)), "Berserker forbids Armour");
    assert.equal(validateUnitLoadout({ catalog: cat, factionId: NEW_ANTIOCH_FACTION_IDS.eire, profile: brsLegal }).violations.length, 0, "Berserker allows Shields");
    assert.ok(resolveEffectiveUnitKeywords(null, cat, brsLegal.factionId ?? null, brsLegal).has("NEGATE FEAR"));

    const carnyxYm = makeUnit({ id: "cym", code: "CYM", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.eire, equipmentIds: ["eq_musicalinstrument"], upgradeIds: ["ab_carnyx"] });
    assert.ok(resolveEffectiveUnitKeywords(null, cat, carnyxYm.factionId ?? null, carnyxYm).has("FEAR"), "Carnyx grants FEAR");

    const eireCleric = makeUnit({ id: "ec2", code: "EC2", side: "south", modelId: "md_trenchcleric_eire", factionId: NEW_ANTIOCH_FACTION_IDS.eire });
    const wolf50 = makeUnit({ id: "w50", code: "W50", side: "north", modelId: "md_warwolfassaultbeast", factionId: "fc_hereticlegion" });
    let stEire = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.eire, "fc_hereticlegion",
      [{ prof: brsLegal, x: 10, y: 10 }, { prof: eireCleric, x: 16, y: 10 }],
      [{ prof: wolf50, x: 16, y: 18 }, { prof: shieldEnemy, x: 10, y: 11.4 }]
    );
    // Hit & Run Tactics (-1D on enemy Melee Attacks targeting retreating Éire model)
    const hrMod = evaluateNewAntiochAttackActionModifiers({
      state: stEire, ruleset, attackerProfile: shieldEnemy, attackerState: stEire.units[shieldEnemy.id]!, targetProfile: brsLegal, targetState: stEire.units[brsLegal.id]!,
      actionMode: "free_strike", isRangedAttack: false, isMeleeAttack: true, isTorture: false, isLongRange: false, isGrenade: false, isHeavy: false, attackerBaseMeleeStat: 0,
    });
    assert.equal(hrMod.terms.find((t) => /Hit & Run/i.test(t.label))?.value, -1, "Hit & Run applies -1D vs retreating Éire model");

    // Berserker takes 0 Blood Markers even on a Minor Hit injury roll
    const foeMelee = extractUnitCombatActions(stEire, ruleset, shieldEnemy.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "fight")!;
    const subRes = executeCombatSubAttack({
      state: stEire, ruleset, attackerId: shieldEnemy.id, action: foeMelee, targetUnitId: brsLegal.id,
      rng: () => 0.4,
    });
    const brsDelta = subRes.unitDeltas.find((d) => d.unitId === brsLegal.id);
    assert.equal(brsDelta?.markersDelta.blood ?? 0, 0, "Berserker NEVER gains Blood Markers from hits");

    // Away Serpents! (-1D vs >=40mm War Wolf, knocks target Down on success)
    assert.equal(evaluateNewAntiochSpecialActionRollBonus({
      state: stEire, ruleset, actorProfile: eireCleric, actorState: stEire.units[eireCleric.id]!, actionId: "away_serpents", targetProfile: wolf50,
    }).diceMod, -1, "Away Serpents! suffers -1D vs >=40mm target");
    stEire = applyMatchAction(stEire, { type: "start_activation", side: "south", unitId: eireCleric.id }, ruleset).state;
    stEire = applyMatchAction(stEire, { type: "unit_special_action", side: "south", unitId: eireCleric.id, actionId: "away_serpents", targetUnitId: wolf50.id, manualActionDice: [6, 6, 6] }, ruleset).state;
    assert.ok(stEire.units[wolf50.id]!.flags.includes("down"), "Away Serpents! knocks target Down on success");

    // 4D. Kingdom of Alba: Bagpipes (8" NEGATE FEAR), Brave (+1D Morale), Celtic Machine Armour (D6" Charge), Rampant Charge (IGNORE DEFENDED OBSTACLE)
    const albaMhi = makeUnit({ id: "am", code: "AM", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.alba, equipmentIds: ["eq_machinearmour"] });
    const piper = makeUnit({ id: "pip", code: "PIP", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.alba, equipmentIds: ["eq_musicalinstrument"], upgradeIds: ["ab_bagpipes"] });
    const baseMhi = makeUnit({ id: "bm", code: "BM", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_machinearmour"] });
    assert.equal(resolveUnitChargeBonusSpec(albaMhi, cat, ruleset).dieSides, 6, "Alba Celtic Machine Armour rolls D6\" Charge Bonus");
    assert.equal(resolveUnitChargeBonusSpec(baseMhi, cat, ruleset).dieSides, 3, "Base NA Machine Armour rolls D3\" Charge Bonus");
    assert.ok(resolveEffectiveUnitKeywords(null, cat, albaMhi.factionId ?? null, albaMhi).has("IGNORE DEFENDED OBSTACLE"), "Alba Rampant Charge grants IGNORE DEFENDED OBSTACLE");
    const stAlba = makeSandboxState(NEW_ANTIOCH_FACTION_IDS.alba, "fc_hereticlegion", [{ prof: albaMhi, x: 10, y: 10 }, { prof: piper, x: 15, y: 10 }], [{ prof: shieldEnemy, x: 10, y: 20 }]);
    assert.ok(findFriendlyNewAntiochNegateFearAura(stAlba, ruleset, albaMhi.id)?.unitId === piper.id, "Bagpipes projects 8\" friendly NEGATE FEAR aura");
    assert.equal(evaluateNewAntiochSideMoraleModifiers(stAlba, ruleset, "south").moraleDiceMod, 1, "Alba Brave grants +1D Morale");
  });

  it("5. Deliverable 2D: The Red Brigade (No Retreat, Red Banner, p.8 Trench Dog Four Paws / Teeth & Claws / Blocked Grenades / Guard Dog blind Charge & 16\" Infiltrator exclusion, Gunslinger, Crimson Communicant)", () => {
    const rbLt = makeUnit({ id: "rblt", code: "RBL", side: "south", modelId: "md_lieutenant", factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade, upgradeIds: ["ab_gunslinger"], equipmentIds: ["eq_pistol", "eq_pistol", "eq_redbanner"] });
    const dog = makeUnit({ id: "dog", code: "DOG", side: "south", modelId: "md_trenchdogsoftheredbrigade", factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade, upgradeIds: ["ab_guarddog"], equipmentIds: ["eq_grenades"] });
    const cc = makeUnit({ id: "cc", code: "CC", side: "south", modelId: "md_crimsoncommunicant", factionId: NEW_ANTIOCH_FACTION_IDS.redBrigade, equipmentIds: ["eq_greatsword"] });
    const foe = makeUnit({ id: "foe", code: "FOE", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"] });
    const infil = makeUnit({ id: "inf", code: "INF", side: "north", modelId: "md_hereticdeathcommando", factionId: "fc_hereticlegion", keywords: ["INFILTRATOR"] });

    const stRb = makeSandboxState(
      NEW_ANTIOCH_FACTION_IDS.redBrigade, "fc_hereticlegion",
      [
        { prof: rbLt, x: 10, y: 10 },
        { prof: dog, x: 16, y: 10 },
        { prof: cc, x: 22, y: 10, markers: { blood: 3 } },
      ],
      [
        { prof: foe, x: 10, y: 11.4 },
        { prof: infil, x: 22, y: 11.6 },
      ]
    );

    // 5A. No Retreat disables Retreat ACTION on Red Brigade models
    const stAct = applyMatchAction(stRb, { type: "start_activation", side: "south", unitId: rbLt.id }, ruleset).state;
    const econ = evaluateActivationEconomy(stAct, ruleset, rbLt.id);
    assert.equal(econ.retreatStatus.enabled, false, "Red Brigade No Retreat disables Retreat ACTION");
    assert.match(econ.retreatStatus.reason ?? "", /No Retreat/i);

    // 5B. Red Banner (+2D Morale standing; 0 when Down)
    assert.equal(evaluateNewAntiochSideMoraleModifiers(stRb, ruleset, "south").moraleDiceMod, 2, "Red Banner grants +2D Morale standing");
    stRb.units[rbLt.id]!.flags.push("down");
    assert.equal(evaluateNewAntiochSideMoraleModifiers(stRb, ruleset, "south").moraleDiceMod, 0, "Down Red Banner grants 0 Morale");
    stRb.units[rbLt.id]!.flags = [];

    // 5C. Gunslinger (ASSAULT + IGNORE OFF-HAND WEAPON + 2-Pistol Shoot)
    const ltActions = extractUnitCombatActions(stRb, ruleset, rbLt.id, { ignoreActivationLocks: true });
    const pistolShots = ltActions.filter((a) => a.sourceId === "eq_pistol" && a.actionMode === "shoot");
    assert.equal(pistolShots.length, 2, "Gunslinger with 2 Pistols gets 2 separate Pistol Shoot actions");
    assert.equal(pistolShots.every((a) => a.parsed.hasAssault), true, "Gunslinger grants ASSAULT to Pistols");

    // 5D. Trench Dog (p. 8 authoritative): Four Paws (+1D Climb/Jump/Dash, -1 Fall InjD, climbing allowed), Teeth and Claws (0-penalty unarmed), cannot fire equipped Frag Grenades
    assert.equal(computeDashRollModifiers(stRb, ruleset, dog.id).diceMod, 1, "Four Paws grants +1D Dash");
    const climbStunt = evaluateUnitStuntModifiers(stRb, ruleset, dog.id, "sheer_climb");
    assert.equal(climbStunt.diceMod, 1, "p.8 Trench Dog Four Paws grants +1D Climb (climbing allowed)");
    assert.equal(evaluateUnitStuntModifiers(stRb, ruleset, dog.id, "gap_jump").diceMod, 1, "p.8 Trench Dog Four Paws grants +1D Jump");
    assert.equal(evaluateUnitStuntModifiers(stRb, ruleset, dog.id, "falling_injury").fallInjuryDiceMod, -1, "p.8 Trench Dog Four Paws grants -1 Fall Injury Dice");
    const dogActions = extractUnitCombatActions(stRb, ruleset, dog.id, { ignoreActivationLocks: true });
    assert.equal(dogActions.some((a) => a.sourceId === "eq_grenades"), false, "Trench Dog cannot fire its own equipped Frag Grenades");
    const teeth = dogActions.find((a) => a.actionMode === "fight");
    assert.ok(teeth && teeth.sourceId === "ab_teethandclaws" && teeth.category === "melee" && teeth.parsed.actionDiceMod === 0 && teeth.parsed.injuryDiceMod === 0, "Teeth & Claws provides penalty-free unarmed Melee");

    // 5E. Guard Dog: blind Charge >4" without LoS + 16" enemy INFILTRATOR exclusion in BOTH special & normal modes
    stRb.terrain.push({
      id: "los_wall", label: "Tall Wall", presetId: "blocker", floorZ: 5, blockingZ: 5,
      tags: ["blocking", "impassable", "wall"],
      points: [{ x: 14, y: 12.5 }, { x: 18, y: 12.5 }, { x: 18, y: 13.5 }, { x: 14, y: 13.5 }],
    });
    stRb.units[foe.id] = { x: 16, y: 16.5, z: 0, rot: 180, markers: {}, flags: [] }; // 6.5" behind solid wall (>4", no LoS)
    const blindCharge = evaluateChargeTargetCandidates(stRb, ruleset, dog.id).find((c) => c.targetId === foe.id);
    assert.ok(blindCharge && blindCharge.losStatus === "BLOCKED" && blindCharge.within12Inches && blindCharge.gap3D > 4.0, "Guard Dog may declare blind Charge >4\" without LoS");

    // Guard Dog 16" Infiltrator exclusion (both direct helper + Scenario special mode + matchActions deploy_unit normal mode)
    const gdBlock = findBlockingEnemyGuardDogForInfiltrator(stRb, ruleset, infil, { x: 16, y: 20, z: 0, rot: 180 });
    assert.ok(gdBlock && gdBlock.unitId === dog.id, "Guard Dog blocks enemy INFILTRATOR within 16\" regardless of LoS");
    const gdClear = findBlockingEnemyGuardDogForInfiltrator(stRb, ruleset, infil, { x: 16, y: 28, z: 0, rot: 180 });
    assert.equal(gdClear, null, "Enemy INFILTRATOR >16\" away from Guard Dog is allowed");

    // Verify Scenario special-mode deployment rejects <16" from Guard Dog
    const depState = createBlankMatchState(ruleset, { width: 36, height: 36 });
    depState.deploymentZones = [
      { id: "dz_s", side: "south", label: "S", points: [{ x: 0, y: 0 }, { x: 36, y: 0 }, { x: 36, y: 6 }, { x: 0, y: 6 }] },
      { id: "dz_n", side: "north", label: "N", points: [{ x: 0, y: 30 }, { x: 36, y: 30 }, { x: 36, y: 36 }, { x: 0, y: 36 }] },
    ];
    depState.rosters.south = { name: "RB", faction: NEW_ANTIOCH_FACTION_IDS.redBrigade, profiles: [dog] };
    depState.rosters.north = { name: "HL", faction: "fc_hereticlegion", profiles: [infil] };
    depState.units[dog.id] = { x: 18, y: 5, z: 0, rot: 0, markers: {}, flags: [] };
    depState.scenarioState = {
      phase: "deployment",
      deployment: { wave: "infiltrator", nextSide: "north", firstStandardSide: "south", lastStandardPlacerSide: "north", infiltratorMode: "special", infiltratorBandInches: 8, placedOrderUnitIds: [dog.id] },
      startingMoraleCount: { south: 1, north: 1 },
      sideFirstActivationTaken: { south: false, north: false },
      claimedDeeds: {}, turnMeleeKillsByUnit: {}, turnHistory: [], winner: null,
    };
    const specCheck = validateDeploymentPlacement(depState, ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
      unitId: infil.id, x: 18, y: 15, rot: 180, useNormalFallback: false,
    });
    assert.equal(specCheck.ok, false, "Special-mode INFILTRATOR deployment within 16\" of Guard Dog must be blocked");

    // Verify normal-mode deploy_unit packet also blocks <16" outside own DZ
    depState.scenarioState.deployment!.infiltratorMode = "normal";
    depState.units[dog.id] = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    const normRes = applyMatchAction(depState, { type: "deploy_unit", side: "north", unitId: infil.id, x: 18, y: 25, useNormalFallback: true }, ruleset);
    assert.equal(normRes.ok, false, "Normal-mode INFILTRATOR deployment within 16\" of Guard Dog must be blocked");

    // 5F. Crimson Communicant: Strength through Pain (+1D Melee per own Blood + blocks opponent Blood spend on Fight, NOT Ranged)
    const ccMod = evaluateNewAntiochAttackActionModifiers({
      state: stRb, ruleset, attackerProfile: cc, attackerState: stRb.units[cc.id]!, targetProfile: infil, targetState: stRb.units[infil.id]!,
      actionMode: "fight", isRangedAttack: false, isMeleeAttack: true, isTorture: false, isLongRange: false, isGrenade: false, isHeavy: false, attackerBaseMeleeStat: 2,
    });
    assert.equal(ccMod.terms.find((t) => /Strength through Pain/i.test(t.label))?.value, 3, "Crimson Communicant gets +3D Melee from 3 own Blood Markers");
    assert.equal(unitBlocksOpponentBloodSpendOnAttack(cc, cat, { isRangedAttack: false, isMeleeAttack: true, actionMode: "fight" }), true);
    assert.equal(unitBlocksOpponentBloodSpendOnAttack(cc, cat, { isRangedAttack: true, isMeleeAttack: false, actionMode: "shoot" }), false);
  });

  it("6. Co-located 3-Set Allowlists, Strict v0.1 Exclusions, One-Way Import Invariant, Frozen src/engine/ & 12-Warband Notice Drop (<235)", () => {
    for (const id of NEW_ANTIOCH_SCRIPTED_IDS) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} must be in FULLY_SCRIPTED_IN_MATCH_IDS`);
    }
    for (const id of NEW_ANTIOCH_BAKED_IDS) {
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `${id} must be in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
    }
    for (const id of NEW_ANTIOCH_CAMPAIGN_IDS) {
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `${id} must be in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    // eq_bloodcloak, ab_fianna, up_fianna, rl_fianna, rl_looseformation promoted in M8B.1 (SKIRMISHER scripted);
    // ab_holdyourfireaction, ab_holdyourfire, eq_atonementbell, ab_channelledsorrow promoted in M8B.2
    for (const id of [
      "eq_bloodcloak",
      "ab_fianna",
      "up_fianna",
      "rl_fianna",
      "rl_looseformation",
      "ab_holdyourfireaction",
      "ab_holdyourfire",
      "eq_atonementbell",
      "ab_channelledsorrow",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} promoted by M8B.2`);
    }
    const mustStayUnscripted = [
      "ab_setmineaction", "ab_setmine", "ab_minesetting", "ab_defusemine",
      "ab_flanking", "up_flanking", "rl_flankingability",
      "rl_wearandtear", "ab_wearandtear",
      "ab_grenadeharness", "ab_mercydog", "up_mercydog",
    ];
    for (const id of mustStayUnscripted) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), false, `${id} must NOT be in FULLY_SCRIPTED_IN_MATCH_IDS`);
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), false, `${id} must NOT be in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), false, `${id} must NOT be in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    // Strict one-way import audit on src/rulesets/v1_0/factions/newAntiochPassives.ts
    const leafSrc = fs.readFileSync(path.join(process.cwd(), "src", "rulesets", "v1_0", "factions", "newAntiochPassives.ts"), "utf8");
    const imports = [...leafSrc.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(imports.length > 0);
    for (const imp of imports) {
      assert.equal(
        /combatRules|activationRules|moveLosRules|stuntRules|matchActions|blackGrail|courtPassives|ironSultanate/.test(imp),
        false,
        `newAntiochPassives.ts has forbidden circular/sibling import: ${imp}`
      );
    }

    // Zero modifications to frozen dice/combat/LoS src/engine/ modules;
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

    // 12-warband campaign sweep (< 235 baseline)
    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (fs.existsSync(campDir)) {
      const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/.test(f)).sort();
      let totalNotices = 0;
      let naNotices = -1;
      let papalNotices = -1;
      for (const f of files) {
        const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
        const parsed = parseTrenchCompanionWarband(raw, ruleset);
        assert.equal(parsed.ok, true);
        totalNotices += parsed.warband!.unscriptedNoticeCount;
        if (f === "warband_04.json") naNotices = parsed.warband!.unscriptedNoticeCount;
        if (f === "warband_09.json") papalNotices = parsed.warband!.unscriptedNoticeCount;
      }
      console.log(`[M5F Campaign Sweep] Total ⚠ v0.1 notices: 235 -> ${totalNotices} | New Antioch (04): 11 -> ${naNotices} | Papal States (09): 26 -> ${papalNotices}`);
      assert.ok(totalNotices < 235, `Expected 12-warband notices < 235, got ${totalNotices}`);
      assert.ok(naNotices < 11, `Expected warband_04 notices < 11, got ${naNotices}`);
      assert.ok(papalNotices < 26, `Expected warband_09 notices < 26, got ${papalNotices}`);
    }
  });

  it("7. Deliverable 3: ?bench=new_antioch_5f Proving Ground validation, station geometry & headless fuzzer completion", () => {
    const bench = getProvingGroundBench("new_antioch_5f");
    assert.ok(bench, "Expected new_antioch_5f in PROVING_GROUND_BENCHES");
    const state = bench.buildState();
    assert.equal(validateAndNormalizeMatchState(state).ok, true, "new_antioch_5f must pass schema validation");
    assert.equal(state.matchConfig?.provingGround, true);

    const allProfiles = [...state.rosters.south.profiles, ...state.rosters.north.profiles];
    assert.equal(allProfiles.length, 22, "Expected 12 South + 10 North units on new_antioch_5f");

    // Every unit passes strict validateUnitLoadout + merged faction Armoury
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

    // 0 unit overlaps, 0 sunken trench rim straddles, 0 impassable wall overlaps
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

    // Key station elevations & mechanics check
    const byCode = (side: Side, code: string) => state.rosters[side].profiles.find((p) => p.code === code)!;
    assert.equal(state.units[byCode("south", "CE").id]!.z, -2.0, "Combat Engineer perched inside -2.0\" trench");
    assert.equal(state.units[byCode("south", "SP").id]!.z, 3.0, "Sniper Priest perched on +3.0\" roof");

    // Headless fuzzer completion within roster-scaled packet cap Math.max(600, totalUnits * 45)
    const fuzzState = structuredClone(state);
    fuzzState.matchConfig!.provingGround = false;
    fuzzState.matchConfig!.controllers = { south: "bot", north: "bot" };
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
    assert.equal(cur.scenarioState?.phase, "game_over", `Expected new_antioch_5f fuzzer to reach game_over within ${packetCap} packets (ran ${packets})`);
    console.log(`[M5F Proving Ground Fuzzer] new_antioch_5f completed cleanly in ${packets}/${packetCap} packets (winner=${cur.scenarioState?.winner?.side ?? "draw"})`);
  });
});
