import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { EngineStore, createBlankMatchState } from "../src/engine/state";
import { measureBaseEdgeGap2D } from "../src/engine/geometry";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  canElitistUnitIgnoreEngagement,
  canUnitBeForcedMoved,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeMoveLoSSightlines,
  computeStandardMoveAllowance,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateSideMoraleStatus,
  evaluateStartOfActivationHooks,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  findBlockingEnemyGuardianForInfiltrator,
  findOpposingDisturbingPresenceWarlock,
  getAwaitingSide,
  getPendingSpecialChoice,
  getProvingGroundBench,
  isEnemyBlockedFromFreeStrikeByElitist,
  getVoluntaryRetreatBlockReason,
  HERETIC_FACTION_IDS,
  findOpposingBarbedEmbraceWarlock,
  isWitchburnerDashBlocked,
  MERCENARIES_BAKED_IDS,
  MERCENARIES_CAMPAIGN_IDS,
  MERCENARIES_SCRIPTED_IDS,
  NEW_ANTIOCH_FACTION_IDS,
  resolveCatalogEquipmentByIdOrName,
  resolveCatalogModel,
  resolveDefenderArmourSplit,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveKeywordRefFromLabel,
  unitCanUseTaediumOperandi,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import { validateBenchTourStepWithStore } from "../src/ui/benchTourBar";

const ruleset = v1_0Ruleset;
const cat = ruleset.catalog;

function makeUnit(opts: {
  id: string;
  code: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  fireteamId?: string;
}): UnitProfile {
  const model = resolveCatalogModel(cat, opts.modelId);
  assert.ok(model, `Missing catalog model ${opts.modelId}`);
  const loadout = buildStarterCatalogUnitLoadout(cat, model!, opts.factionId);
  for (const eqId of opts.equipmentIds ?? []) {
    const eq = resolveCatalogEquipmentByIdOrName(cat, eqId);
    assert.ok(eq, `Missing catalog equipment ${eqId}`);
    if (!loadout.equipment.some((e) => e.id.toLowerCase() === eq!.id.toLowerCase())) {
      loadout.equipment.push({
        id: eq!.id,
        name: eq!.name,
        count: 1,
        ...(eq!.abilityIds ? { abilityIds: [...eq!.abilityIds] } : {}),
      });
    }
  }
  const purchasedUpgrades: string[] = [];
  for (const upId of opts.upgradeIds ?? []) {
    const up = cat.upgrades[upId] ?? cat.abilities[upId];
    const name = up?.name ?? upId;
    if (!loadout.upgrades.some((u) => u.id.toLowerCase() === upId.toLowerCase())) {
      loadout.upgrades.push({ id: upId, name });
    }
    purchasedUpgrades.push(upId);
  }

  const profile: UnitProfile = {
    id: opts.id,
    code: opts.code,
    name: model!.name,
    unitType: model!.name,
    unitTypeLabel: model!.name,
    modelId: model!.id,
    factionId: opts.factionId,
    side: opts.side,
    base: structuredClone(model!.base),
    silhouetteHeight: model!.silhouetteHeight ?? 1.5,
    move: model!.defaultMove ?? model!.movement ?? 6,
    fly: Boolean(model!.fly),
    keywords: [...(model!.keywords ?? [])],
    auras: [],
    loadout,
    ...(purchasedUpgrades.length > 0 ? { purchasedUpgrades } : {}),
    ...(opts.fireteamId ? { fireteamId: opts.fireteamId } : {}),
  };

  const metrics = computeUnitWeregildAndStats({
    state: null,
    ruleset,
    factionId: opts.factionId,
    profile,
  });
  profile.keywords = [...metrics.keywords];
  profile.loadout!.keywords = metrics.keywords
    .map((kw) => resolveKeywordRefFromLabel(cat, kw))
    .filter((k) => Boolean(k.name));
  profile.fly = metrics.fly;
  profile.auras = metrics.auras;
  profile.stats = {
    meleeDice: metrics.meleeDice,
    rangedDice: metrics.rangedDice,
    armour: metrics.armour,
    costDucats: metrics.costDucats,
    costGlory: metrics.costGlory,
  };
  profile.rangedDice = metrics.rangedDice;
  profile.meleeDice = metrics.meleeDice;
  profile.armour = metrics.armour;
  profile.ducats = metrics.costDucats;
  profile.glory = metrics.costGlory;
  return profile;
}

function makeBoard(opts: {
  southFaction: string;
  northFaction: string;
  south: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>;
  north: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>;
  terrain?: MatchState["terrain"];
}): MatchState {
  const st = createBlankMatchState(ruleset);
  st.board = { width: 48, height: 48 };
  st.turn = 1;
  st.activeSide = "south";
  st.rosters = {
    south: {
      name: "South",
      faction: opts.southFaction,
      profiles: opts.south.map((u) => u.profile),
    },
    north: {
      name: "North",
      faction: opts.northFaction,
      profiles: opts.north.map((u) => u.profile),
    },
  };
  st.terrain = opts.terrain ?? [];
  for (const item of [...opts.south, ...opts.north]) {
    st.units[item.profile.id] = {
      x: item.x,
      y: item.y,
      z: item.z ?? 0,
      rot: item.profile.side === "south" ? 0 : 180,
      markers: { ...(item.markers ?? {}) },
      flags: [...(item.flags ?? [])],
    };
  }
  st.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5900,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: false,
  };
  st.scenarioState = {
    phase: "activation",
    dzRollOff: {
      southRoll: 6,
      northRoll: 2,
      chooserSide: "south",
      reason: "rolloff",
      resolved: true,
    },
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 8,
      placedOrderUnitIds: [...opts.south, ...opts.north].map((u) => u.profile.id),
    },
    startingMoraleCount: {
      south: opts.south.filter((u) => u.profile.modelId !== "md_trenchcompanion").length,
      north: opts.north.filter((u) => u.profile.modelId !== "md_trenchcompanion").length,
    },
    initiative: {
      turn: 1,
      standingCounts: { south: opts.south.length, north: opts.north.length },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: true,
      morpheanMindDecided: true,
      morpheanMindGivenBySide: null,
      morpheanMindLockedUnitId: null,
      pendingStartOfTurnTasks: [],
      decisionMade: true,
      firstActivationSide: "south",
    },
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: [],
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  return st;
}

describe("Milestone 5I — Mercenaries Compendium & 1G Trench Companion", () => {
  it("1. Deliverable 1A: catalog.json hygiene across all 11 entries + pre-baked profile armour non-double-dip + TC import parity", () => {
    const expectedEntries: Array<{
      id: string;
      glory: number;
      move: number;
      ranged: number | null;
      melee: number | null;
      armour: number;
      baseMm: number;
      keywords: string[];
    }> = [
      {
        id: "md_sisterofsaintcosmas",
        glory: 2,
        move: 6,
        ranged: 0,
        melee: 0,
        armour: -1,
        baseMm: 25,
        keywords: ["MERCENARY", "NEGATE FEAR"],
      },
      {
        id: "md_witchburner",
        glory: 6,
        move: 6,
        ranged: 0,
        melee: 2,
        armour: -2,
        baseMm: 32,
        keywords: [
          "MERCENARY",
          "ELITE",
          "FEAR",
          "NEGATE DIFFICULT TERRAIN",
          "NEGATE FIRE",
          "TOUGH",
        ],
      },
      {
        id: "md_mendelistammomonk",
        glory: 2,
        move: 6,
        ranged: -1,
        melee: -1,
        armour: 0,
        baseMm: 25,
        keywords: ["MERCENARY"],
      },
      {
        id: "md_communicantantitankhunter",
        glory: 5,
        move: 6,
        ranged: 1,
        melee: 1,
        armour: -1,
        baseMm: 40,
        keywords: ["MERCENARY", "REGENERATE 1", "STRONG", "TOUGH"],
      },
      {
        id: "md_combatbiologist",
        glory: 3,
        move: 6,
        ranged: 0,
        melee: 1,
        armour: -1,
        baseMm: 32,
        keywords: ["MERCENARY", "NEGATE FEAR"],
      },
      {
        id: "md_observer",
        glory: 5,
        move: 8,
        ranged: 1,
        melee: 2,
        armour: -1,
        baseMm: 32,
        keywords: ["MERCENARY"],
      },
      {
        id: "md_scriptureguardian",
        glory: 7,
        move: 6,
        ranged: 2,
        melee: 1,
        armour: -2,
        baseMm: 40,
        keywords: ["MERCENARY", "GOLEM"],
      },
      {
        id: "md_mamlukfaris",
        glory: 4,
        move: 6,
        ranged: 1,
        melee: 1,
        armour: -2,
        baseMm: 32,
        keywords: ["MERCENARY", "IGNORE OFF-HAND WEAPON"],
      },
      {
        id: "md_goeticwarlock",
        glory: 4,
        move: 6,
        ranged: 1,
        melee: 1,
        armour: -2,
        baseMm: 40,
        keywords: ["MERCENARY", "ARTIFICIAL", "DEMONIC", "FEAR"],
      },
      {
        id: "md_sineater",
        glory: 6,
        move: 6,
        ranged: null,
        melee: 2,
        armour: -2,
        baseMm: 50,
        keywords: ["MERCENARY", "DEMONIC", "FEAR", "STRONG", "TOUGH"],
      },
      {
        id: "md_trenchcompanion",
        glory: 1,
        move: 8,
        ranged: null,
        melee: 0,
        armour: 0,
        baseMm: 25,
        keywords: ["DEPLOYABLE", "UNPROMOTABLE"],
      },
    ];

    for (const exp of expectedEntries) {
      const m = cat.models[exp.id];
      assert.ok(m, `Expected catalog model ${exp.id}`);
      assert.equal(m.cost, exp.glory, `${exp.id} Glory cost`);
      assert.equal(m.currency, "glory", `${exp.id} currency`);
      assert.equal(m.movement, exp.move, `${exp.id} movement`);
      assert.equal(m.rangedDice, exp.ranged, `${exp.id} rangedDice`);
      assert.equal(m.meleeDice, exp.melee, `${exp.id} meleeDice`);
      assert.equal(m.armour, exp.armour, `${exp.id} armour`);
      assert.equal(m.base.kind === "round" ? m.base.mm : -1, exp.baseMm, `${exp.id} base mm`);
      assert.deepEqual(m.keywords, exp.keywords, `${exp.id} clean keywords (0 OCR prose)`);
      for (const kw of m.keywords) {
        assert.ok(kw.length <= 28, `Unexpected prose-length keyword on ${exp.id}: "${kw}"`);
      }
    }

    // Cleaned innate Mercenary weapons & Goetic Warlock spells
    assert.equal(cat.equipment.eq_spearofthesynod.category, "melee");
    assert.equal(cat.equipment.eq_spearofthesynod.rangeInches, "melee");
    assert.deepEqual(cat.equipment.eq_spearofthesynod.keywords, ["BLOCK", "CLEAVE 2", "CUMBERSOME", "INNATE"]);
    assert.equal(cat.equipment.eq_tenderisermaul.category, "melee");
    assert.equal(cat.equipment.eq_tenderisermaul.hands, 2);
    assert.equal(cat.equipment.eq_tenderisermaul.rangeInches, "melee");
    assert.deepEqual(cat.equipment.eq_tenderisermaul.keywords, ["+1 INJURY MODIFIER", "HEAVY", "INNATE"]);
    assert.ok(cat.equipment.eq_flayingironclaws, "eq_flayingironclaws present");
    assert.deepEqual(cat.equipment.eq_flayingironclaws.keywords, ["CLEAVE 2", "CRITICAL", "INNATE"]);
    assert.ok(cat.upgrades.up_necroticgaze, "up_necroticgaze present");
    assert.equal(cat.upgrades.up_necroticgaze.sinCost, "0");
    assert.equal(cat.upgrades.up_goeticportal.sinCost, "2");

    // Pre-baked profile armour non-double-dip across all armoured Mercenaries
    const sc = makeUnit({ id: "sc", code: "SC", side: "south", modelId: "md_sisterofsaintcosmas", factionId: "fc_trenchpilgrim" });
    const wb = makeUnit({ id: "wb", code: "WB", side: "south", modelId: "md_witchburner", factionId: "fc_principalityofnewantioch" });
    const ath = makeUnit({ id: "ath", code: "ATH", side: "south", modelId: "md_communicantantitankhunter", factionId: "fc_principalityofnewantioch" });
    const sg = makeUnit({ id: "sg", code: "SG", side: "south", modelId: "md_scriptureguardian", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_greatsword"] });
    const mfNoShield = makeUnit({ id: "mf1", code: "MF1", side: "south", modelId: "md_mamlukfaris", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_mamlukgreatsword"] });
    const mfShield = makeUnit({ id: "mf2", code: "MF2", side: "south", modelId: "md_mamlukfaris", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_polearm", "eq_trenchshield"] });
    const gw = makeUnit({ id: "gw", code: "GW", side: "north", modelId: "md_goeticwarlock", factionId: "fc_hereticlegion" });
    const se = makeUnit({ id: "se", code: "SE", side: "north", modelId: "md_sineater", factionId: "fc_hereticlegion" });
    const rifleman = makeUnit({ id: "rf", code: "RF", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_antimaterielrifle"] });

    assert.equal(sc.armour, -1, "Sister of Saint Cosmas = -1 (no double-dip)");
    assert.equal(wb.armour, -2, "Witchburner = -2 (no double-dip)");
    assert.equal(ath.armour, -1, "Communicant AT Hunter = -1 profile armour");
    assert.equal(sg.armour, -2, "Scripture Guardian = -2 (no double-dip)");
    assert.equal(mfNoShield.armour, -2, "Mamluk Faris without Trench Shield = -2");
    assert.equal(mfShield.armour, -3, "Mamluk Faris with Trench Shield = -3");
    assert.equal(gw.armour, -2, "Goetic Warlock = -2 (no double-dip)");
    assert.equal(se.armour, -2, "Sin Eater = -2 (no double-dip; +1 INJURY MODIFIER maul never corrupts armour)");

    const st = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: sc, x: 4, y: 10 },
        { profile: wb, x: 8, y: 10 },
        { profile: ath, x: 12, y: 10 },
        { profile: sg, x: 16, y: 10 },
        { profile: mfNoShield, x: 20, y: 10 },
        { profile: mfShield, x: 24, y: 10 },
      ],
      north: [
        { profile: gw, x: 8, y: 20 },
        { profile: se, x: 12, y: 20 },
        { profile: rifleman, x: 12, y: 18 },
      ],
    });
    assert.equal(resolveDefenderArmourSplit(st, ruleset, wb).totalArmourBeforeIgnore, -2);
    assert.equal(resolveDefenderArmourSplit(st, ruleset, mfNoShield).totalArmourBeforeIgnore, -2);
    assert.equal(resolveDefenderArmourSplit(st, ruleset, mfShield).totalArmourBeforeIgnore, -3);
    assert.equal(resolveDefenderArmourSplit(st, ruleset, se).totalArmourBeforeIgnore, -2);
    const athSplit = resolveDefenderArmourSplit(st, ruleset, ath);
    assert.equal(athSplit.totalArmourBeforeIgnore, -1);
    assert.equal(athSplit.nonImperviousArmourMod, -1, "AT Hunter -1 profile armour is non-IMPERVIOUS (ignored by IGNORE ARMOUR / AMR)");

    // AMR (IGNORE ARMOUR) ignores AT Hunter's -1 profile armour
    const amrAction = extractUnitCombatActions(st, ruleset, rifleman.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_antimaterielrifle")!;
    const amrPrev = buildCombatPreviewContext({ state: st, ruleset, attackerId: rifleman.id, action: amrAction, targetUnitId: ath.id })!;
    assert.equal(amrPrev.targetDefense?.netInjuryOnNormal.survivingArmourMod, 0, "IGNORE ARMOUR zeroes AT Hunter -1 profile armour");

    // Trench Companion import parity: pre-baked -2 AND omitted stat-armour never double-dip or zero out
    const tcPayload = JSON.stringify({
      name: "Merc Armour Parity",
      "faction-id": "fc_principalityofnewantioch",
      models: [
        {
          id: "m1",
          name: "Witchburner",
          "model-id": "md_witchburner",
          "stat-move": '6"/Infantry',
          "stat-ranged": "0",
          "stat-melee": "+2",
          "stat-armour": "-2",
          equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }],
          cost: { ducats: 0, glory: 6 },
        },
        {
          id: "m2",
          name: "Sin Eater",
          "model-id": "md_sineater",
          "stat-move": '6"/Infantry',
          "stat-melee": "+2",
          equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }, { id: "eq_tenderisermaul", name: "Tenderiser Maul" }],
          cost: { ducats: 0, glory: 6 },
        },
      ],
    });
    const parsedTc = parseTrenchCompanionWarband(tcPayload, ruleset);
    assert.equal(parsedTc.ok, true);
    if (parsedTc.ok) {
      assert.equal(parsedTc.warband.models[0].stats.armour, -2);
      assert.equal(parsedTc.warband.models[1].stats.armour, -2, "Omitted stat-armour falls back to catalog -2");
    }
  });

  it("2. Deliverable 1B: Page 5 MERCENARY warband-wide exclusion vs friendly-model eligibility & Goetic Warlock p. 13 Court exception", () => {
    // 2A. Sworn Brethren Fireteam (Mamluk Faris + NA Lieutenant): NA ELITE gets Concentrated Attack, MERCENARY Mamluk does NOT!
    const mf = makeUnit({ id: "mf", code: "MF", side: "south", modelId: "md_mamlukfaris", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_polearm", "eq_trenchshield"], fireteamId: "ft_sworn" });
    const lt = makeUnit({ id: "lt", code: "LT", side: "south", modelId: "md_lieutenant", factionId: NEW_ANTIOCH_FACTION_IDS.base, equipmentIds: ["eq_boltactionrifle", "eq_sword"], fireteamId: "ft_sworn" });
    mf.keywords.push("FIRETEAM");
    lt.keywords.push("FIRETEAM");
    const foe = makeUnit({ id: "foe", code: "FOE", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"] });
    const stNa = makeBoard({
      southFaction: NEW_ANTIOCH_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [{ profile: mf, x: 10, y: 10 }, { profile: lt, x: 12, y: 10 }],
      north: [{ profile: foe, x: 10, y: 17, markers: { blood: 3 } }],
    });
    // Start a Sworn Brethren Fireteam activation where both members have hit foe so Concentrated Attack is live!
    const startFt = applyMatchAction(
      stNa,
      { type: "start_activation", side: "south", unitId: lt.id, fireteamPartnerId: mf.id },
      ruleset
    );
    assert.equal(startFt.ok, true);
    startFt.state.activeActivation!.jointHitTargetIds = [
      `${mf.id}:${foe.id}`,
      `${lt.id}:${foe.id}`,
    ];
    const ltRifle = extractUnitCombatActions(startFt.state, ruleset, lt.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const ltPrev = buildCombatPreviewContext({ state: startFt.state, ruleset, attackerId: lt.id, action: ltRifle, targetUnitId: foe.id })!;
    assert.equal(ltPrev.targetDefense?.bloodbathCost, 3, "NA ELITE partner gets Concentrated Attack (3 Blood Bloodbath cost)");
    assert.equal(ltPrev.targetDefense?.bloodbathAvailable, true, "NA ELITE partner gets Concentrated Attack (3 Blood Bloodbath)");

    const swFt = applyMatchAction(
      startFt.state,
      { type: "switch_fireteam_member", side: "south", fromUnitId: lt.id, toUnitId: mf.id },
      ruleset
    );
    assert.equal(swFt.ok, true);
    const mfJezz = extractUnitCombatActions(swFt.state, ruleset, mf.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_jezzail")!;
    const mfPrev = buildCombatPreviewContext({ state: swFt.state, ruleset, attackerId: mf.id, action: mfJezz, targetUnitId: foe.id })!;
    assert.equal(mfPrev.targetDefense?.bloodbathCost, 6, "Page 5: MERCENARY Mamluk Faris stays at 6 Blood Bloodbath cost");
    assert.equal(mfPrev.targetDefense?.bloodbathAvailable, false, "Page 5: MERCENARY Mamluk Faris CANNOT use NA Concentrated Attack");

    // 2B. Prussia +4" Grenade Range excluded on MERCENARY Combat Biologist (stays 8", not 12")
    const cbPrussia = makeUnit({ id: "cb_pr", code: "CB", side: "south", modelId: "md_combatbiologist", factionId: NEW_ANTIOCH_FACTION_IDS.prussia });
    const ymPrussia = makeUnit({ id: "ym_pr", code: "YM", side: "south", modelId: "md_yeoman", factionId: NEW_ANTIOCH_FACTION_IDS.prussia, equipmentIds: ["eq_grenades"] });
    const stPrussia = makeBoard({
      southFaction: NEW_ANTIOCH_FACTION_IDS.prussia,
      northFaction: "fc_hereticlegion",
      south: [{ profile: cbPrussia, x: 10, y: 10 }, { profile: ymPrussia, x: 14, y: 10 }],
      north: [{ profile: foe, x: 10, y: 20 }],
    });
    const cbGren = extractUnitCombatActions(stPrussia, ruleset, cbPrussia.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_gasgrenades")!;
    const ymGren = extractUnitCombatActions(stPrussia, ruleset, ymPrussia.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_grenades")!;
    assert.equal(cbGren.rangeInches, 8, "MERCENARY Combat Biologist does NOT get Prussia +4\" grenade range");
    assert.equal(ymGren.rangeInches, 12, "Prussia Yeoman DOES get +4\" grenade range (8\" -> 12\")");

    // 2C. Court Variant rules: excluded on Sin Eater & Scripture Guardian, INCLUDED on Goetic Warlock (p. 13 Goetic Magick)!
    const gwSloth = makeUnit({ id: "gw_sl", code: "GW", side: "south", modelId: "md_goeticwarlock", factionId: COURT_SIN_FACTION_IDS.sloth });
    const seSloth = makeUnit({ id: "se_sl", code: "SE", side: "south", modelId: "md_sineater", factionId: COURT_SIN_FACTION_IDS.sloth });
    const sgSloth = makeUnit({ id: "sg_sl", code: "SG", side: "south", modelId: "md_scriptureguardian", factionId: COURT_SIN_FACTION_IDS.sloth, equipmentIds: ["eq_sword"] });
    const stSloth = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.sloth,
      northFaction: "fc_principalityofnewantioch",
      south: [
        { profile: gwSloth, x: 10, y: 10 },
        { profile: seSloth, x: 14, y: 10 },
        { profile: sgSloth, x: 18, y: 10 },
      ],
      north: [{ profile: foe, x: 10, y: 20 }],
    });
    assert.equal(unitCanUseTaediumOperandi(stSloth, ruleset, gwSloth.id), true, "p.13 Goetic Warlock gains Court Sloth Taedium Operandi (+1 Sin)");
    assert.equal(unitCanUseTaediumOperandi(stSloth, ruleset, seSloth.id), false, "Page 5: Sin Eater excluded from Sloth Taedium Operandi");
    assert.equal(unitCanUseTaediumOperandi(stSloth, ruleset, sgSloth.id), false, "Page 5: Scripture Guardian excluded from Sloth Taedium Operandi");

    // 2D. "friendly model" targeted actions (Treat) STILL work on MERCENARY models
    const medic = makeUnit({ id: "med", code: "MED", side: "south", modelId: "md_sisterofsaintcosmas", factionId: "fc_trenchpilgrim" });
    const woundedWb = makeUnit({ id: "wb_w", code: "WB", side: "south", modelId: "md_witchburner", factionId: "fc_trenchpilgrim" });
    const stHeal = makeBoard({
      southFaction: "fc_trenchpilgrim",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: medic, x: 10, y: 10 },
        { profile: woundedWb, x: 10, y: 11.7, markers: { blood: 2 } },
      ],
      north: [{ profile: foe, x: 10, y: 25 }],
    });
    const treatOpt = extractUnitSpecialActions(stHeal, ruleset, medic.id).find((a) => a.actionId === "treat")!;
    assert.ok(treatOpt.legalTargets.some((t) => t.unitId === woundedWb.id), "Friendly-model Treat still targets MERCENARY Witchburner");
  });

  it("3. Deliverable 2A: Sister of Saint Cosmas, Witchburner, Mendelist Ammo Monk & Communicant Anti-Tank Hunter", () => {
    // 3A. Sister of Saint Cosmas: Expert Medic (+2D Treat) + Finish the Fallen (+1 InjD vs Down mortal, NOT Down DEMONIC / BLACK GRAIL)
    const sc = makeUnit({ id: "sc", code: "SC", side: "south", modelId: "md_sisterofsaintcosmas", factionId: "fc_trenchpilgrim" });
    const ally = makeUnit({ id: "al", code: "AL", side: "south", modelId: "md_trenchpilgrim", factionId: "fc_trenchpilgrim", equipmentIds: ["eq_boltactionrifle"] });
    const downMortal = makeUnit({ id: "dm", code: "DM", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
    const downDemon = makeUnit({ id: "dd", code: "DD", side: "north", modelId: "md_hellknight", factionId: "fc_courtofthesevenheadedserpent", equipmentIds: ["eq_sword"] });
    const downGrail = makeUnit({ id: "dg", code: "DG", side: "north", modelId: "md_plagueknight", factionId: "fc_cultoftheblackgrail", equipmentIds: ["eq_sword"] });
    const stSc = makeBoard({
      southFaction: "fc_trenchpilgrim",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: sc, x: 10, y: 10 },
        { profile: ally, x: 10, y: 8.3, markers: { blood: 2 } },
      ],
      north: [
        { profile: downMortal, x: 10, y: 11.6, flags: ["down"] },
        { profile: downDemon, x: 11.7, y: 10, flags: ["down"] },
        { profile: downGrail, x: 8.3, y: 10, flags: ["down"] },
      ],
    });
    const scTreat = extractUnitSpecialActions(stSc, ruleset, sc.id).find((a) => a.actionId === "treat")!;
    assert.equal(scTreat.baseDiceMod, 2, "Sister Expert Medic grants +2D on Treat ACTION");
    const scKnife = extractUnitCombatActions(stSc, ruleset, sc.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_misericordia")!;
    const prevMortal = buildCombatPreviewContext({ state: stSc, ruleset, attackerId: sc.id, action: scKnife, targetUnitId: downMortal.id })!;
    const prevDemon = buildCombatPreviewContext({ state: stSc, ruleset, attackerId: sc.id, action: scKnife, targetUnitId: downDemon.id })!;
    const prevGrail = buildCombatPreviewContext({ state: stSc, ruleset, attackerId: sc.id, action: scKnife, targetUnitId: downGrail.id })!;
    assert.ok(prevMortal.targetDefense!.injuryModifiers.some((m) => /Finish the Fallen/i.test(m.label) && m.value === 1));
    assert.equal(prevDemon.targetDefense!.injuryModifiers.some((m) => /Finish the Fallen/i.test(m.label)), false, "Finish the Fallen excludes DEMONIC");
    assert.equal(prevGrail.targetDefense!.injuryModifiers.some((m) => /Finish the Fallen/i.test(m.label)), false, "Finish the Fallen excludes BLACK GRAIL");

    // 3B. Witchburner: Dignified Conduct (no Dash, full 6" stand-up, forced-move immune), Elitist (no Free Strike & ignore non-ELITE engagement vs locked by ELITE), Divine Judgement (no-LoS 18", OoA->Down without TOUGH) & Found Guilty (+1 Blood vs Fallen even on No Effect & NEGATE FIRE)
    const wb = makeUnit({ id: "wb", code: "WB", side: "south", modelId: "md_witchburner", factionId: "fc_principalityofnewantioch" });
    const nonElite = makeUnit({ id: "ne", code: "NE", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
    const eliteFoe = makeUnit({ id: "el", code: "EL", side: "north", modelId: "md_hereticpriest", factionId: "fc_hereticlegion", equipmentIds: ["eq_sword"] });
    const demonTough = makeUnit({ id: "dt", code: "DT", side: "north", modelId: "md_hellknight", factionId: "fc_courtofthesevenheadedserpent", equipmentIds: ["eq_sword"] });
    const wall = [
      {
        id: "solid_wall",
        label: "3\" Solid Wall",
        presetId: "cover_wall",
        floorZ: 0,
        blockingZ: 3.0,
        tags: ["blocking", "solid", "cover"],
        points: [
          { x: 8, y: 15 },
          { x: 14, y: 15 },
          { x: 14, y: 16 },
          { x: 8, y: 16 },
        ],
      },
    ];
    const stWb = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: wb, x: 10, y: 10, flags: ["down"] }],
      north: [
        { profile: nonElite, x: 11.6, y: 10 },
        { profile: eliteFoe, x: 10, y: 21 }, // behind 3" solid wall, TOUGH, Fallen
        { profile: demonTough, x: 12, y: 21 }, // behind 3" solid wall, DEMONIC (NEGATE FIRE), Fallen
      ],
      terrain: wall,
    });
    assert.equal(isWitchburnerDashBlocked(wb, stWb.units[wb.id], cat), true, "Dignified Conduct blocks Dash");
    assert.equal(canUnitBeForcedMoved(wb, cat), false, "Dignified Conduct grants forced-move immunity");
    assert.equal(computeStandardMoveAllowance(wb, true, false, cat, stWb, ruleset), 6, "Dignified Conduct preserves full 6\" Move on stand-up");
    assert.equal(computeChargeMoveAllowance(wb, ruleset, true, 4, false, stWb), 10, "Dignified Conduct preserves full 6\"+4\"=10\" Charge on stand-up");
    assert.equal(canElitistUnitIgnoreEngagement(stWb, ruleset, wb, stWb.units[wb.id]), true, "Elitist ignores non-ELITE engagement");
    assert.equal(isEnemyBlockedFromFreeStrikeByElitist(wb, nonElite, stWb, cat), true, "Elitist blocks non-ELITE Free Strikes");
    assert.equal(isEnemyBlockedFromFreeStrikeByElitist(wb, eliteFoe, stWb, cat), false, "Elitist does NOT block ELITE Free Strikes");

    // Engaged Witchburner cannot use Divine Judgement
    const djBlocked = extractUnitSpecialActions(stWb, ruleset, wb.id).find((a) => a.actionId === "divine_judgement")!;
    assert.equal(djBlocked.enabled, false, "Divine Judgement requires >1\" from enemies");

    // Move nonElite away -> Divine Judgement fires through 3" solid wall without LoS, does NOT spend Shoot, converts OoA->Down without spending TOUGH, and Found Guilty adds +1 Blood even on No Effect vs NEGATE FIRE DEMONIC!
    stWb.units[nonElite.id].x = 25;
    stWb.units[wb.id].flags = [];
    const startWb = applyMatchAction(stWb, { type: "start_activation", side: "south", unitId: wb.id }, ruleset);
    assert.equal(startWb.ok, true);
    const djRes = applyMatchAction(
      startWb.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: wb.id,
        actionId: "divine_judgement",
        targetUnitId: eliteFoe.id,
        manualActionDice: [5, 4], // 9 = Hit
        manualInjuryDice: [6, 6], // 12 = OoA -> MUST become Down without burning TOUGH!
      },
      ruleset
    );
    assert.equal(djRes.ok, true, `Divine Judgement failed: ${djRes.ok ? "" : djRes.reason}`);
    assert.equal(djRes.state.activeActivation?.shootUsed, false, "Divine Judgement is a separate ACTION (does NOT spend Shoot)");
    assert.equal(djRes.state.units[eliteFoe.id].flags.includes("ooa"), false, "Divine Judgement converts OoA -> Down");
    assert.equal(djRes.state.units[eliteFoe.id].flags.includes("down"), true, "Divine Judgement knocks target Down");
    assert.equal(djRes.state.units[eliteFoe.id].flags.includes("tough_spent"), false, "Divine Judgement OoA->Down does NOT consume TOUGH");
    assert.ok((djRes.state.units[eliteFoe.id].markers.blood ?? 0) >= 3, "Divine Judgement Down (2 Blood) + Found Guilty (+1) + FIRE (+1)");

    // Found Guilty on No Effect vs NEGATE FIRE DEMONIC target still places +1 Blood!
    const djResNoEff = applyMatchAction(
      startWb.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: wb.id,
        actionId: "divine_judgement",
        targetUnitId: demonTough.id,
        manualActionDice: [5, 4], // Hit
        manualInjuryDice: [1, 1], // 2 - 2 armour = 0 (No Effect)
      },
      ruleset
    );
    assert.equal(djResNoEff.ok, true);
    assert.equal(djResNoEff.state.units[demonTough.id].markers.blood ?? 0, 1, "Found Guilty places +1 Blood on Fallen DEMONIC even on No Effect & NEGATE FIRE");

    // Negative Elitist check: if ELITE enemy is within 1", Elitist does NOT ignore engagement
    stWb.units[eliteFoe.id].x = 11.7;
    stWb.units[eliteFoe.id].y = 10;
    assert.equal(canElitistUnitIgnoreEngagement(stWb, ruleset, wb, stWb.units[wb.id]), false, "Elitist cannot ignore ELITE engagement");

    // 3C. Mendelist Ammo Monk: Unarmed lock + Ammunition Sacrament (0D Risky, post-roll choice, cross-Turn persistence, BLAST 2"+SHRAPNEL+Ground, exclusion of HEAVY/AUTOMATIC)
    const am = makeUnit({ id: "am", code: "AM", side: "south", modelId: "md_mendelistammomonk", factionId: "fc_principalityofnewantioch" });
    const ym = makeUnit({ id: "ym", code: "YM", side: "south", modelId: "md_yeoman", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_boltactionrifle"] });
    const mhi = makeUnit({ id: "mhi", code: "MHI", side: "south", modelId: "md_mechanisedheavyinfantry", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_machinegun"] });
    const tgt1 = makeUnit({ id: "t1", code: "T1", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"] });
    const stAm = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: am, x: 10, y: 10 },
        { profile: ym, x: 11.6, y: 10, flags: ["activated"] }, // already activated this Turn -> must survive into next Turn!
        { profile: mhi, x: 8.2, y: 10 },
      ],
      north: [{ profile: tgt1, x: 11.6, y: 19 }],
    });
    assert.deepEqual(extractUnitCombatActions(stAm, ruleset, am.id, { ignoreActivationLocks: true }), [], "Ammo Monk cannot Shoot, Fight, or Free Strike");
    const amSacOpt = extractUnitSpecialActions(stAm, ruleset, am.id).find((a) => a.actionId === "ammunition_sacrament")!;
    assert.equal(amSacOpt.baseDiceMod, 0, "Ammunition Sacrament uses 0D base (NOT -1D Ranged/Melee attack stat)");
    const startAm = applyMatchAction(stAm, { type: "start_activation", side: "south", unitId: am.id }, ruleset);
    assert.equal(startAm.ok, true);
    const castSac = applyMatchAction(
      startAm.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: am.id,
        actionId: "ammunition_sacrament",
        targetUnitId: ym.id,
        manualActionDice: [4, 4], // 8 = Success -> opens post-roll pendingReaction choice!
      },
      ruleset
    );
    assert.equal(castSac.ok, true);
    const pendingSac = getPendingSpecialChoice(castSac.state);
    assert.ok(pendingSac && pendingSac.actionId === "ammunition_sacrament" && pendingSac.options.length === 3, "Ammunition Sacrament prompts post-roll 3-choice modal");
    const chooseWrath = applyMatchAction(
      castSac.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingSac!.reactionId,
        choice: "sacrament_wrath",
      },
      ruleset
    );
    assert.equal(chooseWrath.ok, true);
    assert.ok(chooseWrath.state.units[ym.id].flags.includes("ammo_sacrament_wrath"));

    // Verify Cartridge of His Wrath grants BLAST 2" + SHRAPNEL + Ground targeting on Bolt Action Rifle,
    // and survives Turn advance until end of YM's next Activation!
    const ymRifle = extractUnitCombatActions(chooseWrath.state, ruleset, ym.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    assert.equal(ymRifle.parsed.blastRadiusInches, 2, "Cartridge of His Wrath grants BLAST 2\"");
    assert.equal(ymRifle.parsed.hasShrapnel, true, "Cartridge of His Wrath grants SHRAPNEL");
    assert.equal(ymRifle.allowGroundPointTarget, true, "Cartridge of His Wrath unlocks non-Grenade Ground targeting");
    // Negative check: HEAVY / AUTOMATIC Machine Gun does NOT get Cartridge of His Wrath
    chooseWrath.state.units[mhi.id].flags.push("ammo_sacrament_wrath");
    const mhiMg = extractUnitCombatActions(chooseWrath.state, ruleset, mhi.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_machinegun")!;
    assert.equal(mhiMg.parsed.blastRadiusInches, 0, "AUTOMATIC/HEAVY Machine Gun is excluded from Cartridge of His Wrath");

    // End AM activation, advance Turn (YM flag persists!), then start & end YM activation -> flag clears!
    const endAm = applyMatchAction(chooseWrath.state, { type: "end_activation", side: "south", unitId: am.id }, ruleset);
    assert.equal(endAm.ok, true);
    endAm.state.activeSide = "south";
    endAm.state.units[ym.id].flags = endAm.state.units[ym.id].flags.filter((f) => f !== "activated");
    const startYm = applyMatchAction(endAm.state, { type: "start_activation", side: "south", unitId: ym.id }, ruleset);
    assert.equal(startYm.ok, true);
    assert.ok(startYm.state.units[ym.id].flags.includes("ammo_sacrament_wrath"), "Sacrament active during YM's next activation");
    const endYm = applyMatchAction(startYm.state, { type: "end_activation", side: "south", unitId: ym.id }, ruleset);
    assert.equal(endYm.ok, true);
    assert.equal(endYm.state.units[ym.id].flags.includes("ammo_sacrament_wrath"), false, "Sacrament expires at end of target's next activation");

    // 3D. Communicant Anti-Tank Hunter: Iron Fists (CLEAVE 2, -1D Off-Hand on 2nd swing only, Free Strike usable)
    const ath = makeUnit({ id: "ath", code: "ATH", side: "south", modelId: "md_communicantantitankhunter", factionId: "fc_principalityofnewantioch" });
    const stAth = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: ath, x: 10, y: 10 }],
      north: [{ profile: tgt1, x: 10, y: 11.8 }],
    });
    const ironFists = extractUnitCombatActions(stAth, ruleset, ath.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_ironfists")!;
    assert.ok(ironFists, "AT Hunter has unarmed Iron Fists action");
    assert.equal(ironFists.subAttackCount, 2, "Iron Fists has CLEAVE 2");
    const swing1 = buildCombatPreviewContext({ state: stAth, ruleset, attackerId: ath.id, action: ironFists, targetUnitId: tgt1.id, subAttackIndex: 1 })!;
    const swing2 = buildCombatPreviewContext({ state: stAth, ruleset, attackerId: ath.id, action: ironFists, targetUnitId: tgt1.id, subAttackIndex: 2 })!;
    assert.equal(swing1.totalActionDiceMod, 1, "Iron Fists 1st swing uses +1D Melee with no Off-Hand penalty");
    assert.equal(swing2.totalActionDiceMod, 0, "Iron Fists 2nd swing applies -1D Off-Hand penalty (+1D - 1D = 0D)");
    const fsActions = extractUnitCombatActions(stAth, ruleset, ath.id, { freeStrikeOnly: true });
    assert.ok(fsActions.some((a) => a.sourceId === "ab_ironfists"), "Iron Fists usable for Retreat Free Strikes");
  });

  it("4. Deliverable 2B: Combat Biologist, Observer, Scripture Guardian, Mamluk Faris, Goetic Warlock & Sin Eater", () => {
    // 4A. Combat Biologist (Vivisector Pain Amplifier Crit floor 7+ & Prize Specimens +1 Blessing vs DEMONIC/BLACK GRAIL)
    const cb = makeUnit({ id: "cb", code: "CB", side: "south", modelId: "md_combatbiologist", factionId: "fc_principalityofnewantioch" });
    const hk = makeUnit({ id: "hk", code: "HK", side: "north", modelId: "md_hellknight", factionId: "fc_courtofthesevenheadedserpent", equipmentIds: ["eq_sword"] });
    const stCb = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_courtofthesevenheadedserpent",
      south: [{ profile: cb, x: 10, y: 10 }],
      north: [{ profile: hk, x: 10, y: 12.0, markers: { blood: 6 } }],
    });
    const viv = extractUnitCombatActions(stCb, ruleset, cb.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_vivisector")!;
    const prev6 = buildCombatPreviewContext({ state: stCb, ruleset, attackerId: cb.id, action: viv, targetUnitId: hk.id })!;
    assert.equal(prev6.critThreshold, 7, "6 Blood on target floors Vivisector Pain Amplifier Crit threshold at 7+ (12-6 -> 7)");
    assert.ok((prev6.odds?.action.rawCritProb ?? 0) > 0.5, "Live Crit % reflects lowered 7+ threshold");
    stCb.units[hk.id].markers.blood = 3;
    const prev3 = buildCombatPreviewContext({ state: stCb, ruleset, attackerId: cb.id, action: viv, targetUnitId: hk.id })!;
    assert.equal(prev3.critThreshold, 9, "3 Blood lowers Vivisector Crit threshold from 12+ to 9+");
    // Prize Specimens: Melee OoA vs DEMONIC grants +1 Blessing
    const execCb = executeCombatSubAttack({
      state: stCb,
      ruleset,
      attackerId: cb.id,
      action: viv,
      targetUnitId: hk.id,
      manualActionDice: [5, 4, 2], // 9 = Crit!
      perTargetDecisions: { [hk.id]: { manualInjuryDice: [6, 6, 5] } }, // OoA!
    });
    const cbDelta = execCb.unitDeltas.find((d) => d.unitId === cb.id);
    assert.equal(cbDelta?.markerDeltas.blessing, 1, "Prize Specimens grants +1 BLESSING MARKER on Melee OoA vs DEMONIC");

    // 4B. Observer: Temporal Fugue (-1D Ranged & Melee + MoveLoS parity) + Spear of the Synod (1H Melee CLEAVE 2)
    const ob = makeUnit({ id: "ob", code: "OB", side: "south", modelId: "md_observer", factionId: "fc_principalityofnewantioch" });
    const shooter = makeUnit({ id: "sh", code: "SH", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"] });
    const stOb = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: ob, x: 10, y: 10 }],
      north: [{ profile: shooter, x: 10, y: 18 }],
    });
    const shRifle = extractUnitCombatActions(stOb, ruleset, shooter.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const vsObPrev = buildCombatPreviewContext({ state: stOb, ruleset, attackerId: shooter.id, action: shRifle, targetUnitId: ob.id })!;
    assert.ok(vsObPrev.actionModifiers.some((m) => /Temporal Fugue/i.test(m.label) && m.value === -1));
    const moveLosOb = computeMoveLoSSightlines({ state: stOb, ruleset, unitId: shooter.id, originPos: { x: 10, y: 18, z: 0, rot: 180 }, originStage: "move" })!;
    assert.equal(moveLosOb.targets.find((t) => t.targetUnitId === ob.id)?.courtRangedDiceMod, -1, "MoveLoS mirrors Observer Temporal Fugue -1D");
    const spear = extractUnitCombatActions(stOb, ruleset, ob.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_spearofthesynod")!;
    assert.equal(spear.actionMode, "fight");
    assert.equal(spear.subAttackCount, 2, "Spear of the Synod has CLEAVE 2");

    // 4C. Scripture Guardian: Slow (3" Dash, 6" Move), GOLEM (blocks Blood heal & non-Bloodbath OoA->Down), Vengeful Scripture (Spoken engaged <=1" only, Unmaking normal +B / Crit IGNORE ARMOUR +B InjD +2B flatMod)
    const sg = makeUnit({ id: "sg", code: "SG", side: "south", modelId: "md_scriptureguardian", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_greatsword"] });
    const med = makeUnit({ id: "med", code: "MED", side: "south", modelId: "md_sisterofsaintcosmas", factionId: "fc_trenchpilgrim" });
    const engFoe = makeUnit({ id: "ef", code: "EF", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_standardarmour"] });
    const farFoe = makeUnit({ id: "ff", code: "FF", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"] });
    const stSg = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: sg, x: 10, y: 10, markers: { blood: 2 } },
        { profile: med, x: 10, y: 8.2 },
      ],
      north: [
        { profile: engFoe, x: 10, y: 11.9, markers: { blood: 3 } }, // <=1" engaged
        { profile: farFoe, x: 16, y: 10 }, // >1"
      ],
    });
    assert.equal(computeDashMoveAllowance(sg, ruleset, false, "fc_principalityofnewantioch", false, stSg), 3, "Slow caps Dash at 3\"");
    assert.equal(computeStandardMoveAllowance(sg, false, false, cat, stSg, ruleset), 6, "Slow keeps normal Move at 6\"");
    const medTreatOnSg = extractUnitSpecialActions(stSg, ruleset, med.id).find((a) => a.actionId === "treat")!;
    assert.equal(medTreatOnSg.legalTargets.some((t) => t.unitId === sg.id), false, "GOLEM blocks Blood removal via Treat on standing Scripture Guardian");

    const vsAction = extractUnitCombatActions(stSg, ruleset, sg.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_vengefulscripture")!;
    assert.equal(vsAction.enabled, true, "Spoken allows Vengeful Scripture while engaged");
    const vsEngPrev = buildCombatPreviewContext({ state: stSg, ruleset, attackerId: sg.id, action: vsAction, targetUnitId: engFoe.id })!;
    assert.equal(vsEngPrev.legality.legal, true);
    assert.equal(vsEngPrev.legality.shootingIntoMelee.applies, false, "Spoken avoids Shooting-into-Melee randomization");
    assert.equal(vsEngPrev.targetDefense!.netInjuryOnNormal.netFlatMod, 2, "Unmaking normal Hit: +3 (3 Blood) - 1 (Standard Armour) = +2");
    assert.equal(vsEngPrev.targetDefense!.netInjuryOnCrit.survivingArmourMod, 0, "Unmaking Crit grants IGNORE ARMOUR");
    assert.equal(vsEngPrev.targetDefense!.netInjuryOnCrit.netFlatMod, 6, "Unmaking Crit grants +(2 * 3) = +6 Injury Mod");
    assert.equal(vsEngPrev.targetDefense!.critBonusInjuryDice, 4, "Unmaking Crit grants +1 base Crit + +3 Blood = +4 InjD");
    const vsFarPrev = buildCombatPreviewContext({ state: stSg, ruleset, attackerId: sg.id, action: vsAction, targetUnitId: farFoe.id })!;
    assert.equal(vsFarPrev.legality.legal, false, "Spoken while engaged MUST target an enemy within 1\"");

    // 4D. Mamluk Faris: all 3 kits pass validateUnitLoadout + Martial Prowess (Great Sword loses HEAVY, Jezzail gains ASSAULT + Shield Combo)
    const mfKit1 = makeUnit({ id: "mf1", code: "MF1", side: "south", modelId: "md_mamlukfaris", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_mamlukgreatsword"] });
    const mfKit2 = makeUnit({ id: "mf2", code: "MF2", side: "south", modelId: "md_mamlukfaris", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_polearm", "eq_trenchshield"] });
    const mfKit3 = makeUnit({ id: "mf3", code: "MF3", side: "south", modelId: "md_mamlukfaris", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_pistol", "eq_sword"] });
    assert.deepEqual(validateUnitLoadout({ catalog: cat, factionId: "fc_principalityofnewantioch", profile: mfKit1 }).violations, []);
    assert.deepEqual(validateUnitLoadout({ catalog: cat, factionId: "fc_principalityofnewantioch", profile: mfKit2 }).violations, []);
    assert.deepEqual(validateUnitLoadout({ catalog: cat, factionId: "fc_principalityofnewantioch", profile: mfKit3 }).violations, []);
    const effGs = resolveEffectiveEquipmentProfile(cat, "fc_principalityofnewantioch", mfKit1, "eq_mamlukgreatsword")!;
    assert.equal(effGs.keywords.includes("HEAVY"), false, "Mamluk Great Sword loses HEAVY");
    const effJz = resolveEffectiveEquipmentProfile(cat, "fc_principalityofnewantioch", mfKit2, "eq_jezzail")!;
    assert.ok(effJz.keywords.includes("ASSAULT") && effJz.stipulations.some((s) => /shield\s*combo/i.test(s)), "Mamluk Jezzail gains ASSAULT & Shield Combo");

    // 4E. Goetic Warlock: Barbed Embrace (no Retreat + activation +1 Blood), Disturbing Presence (blocks enemy Blood heal), Heretic Blood donors (enemy/Wretched), Necrotic Gaze (0 Cost, engaged, doubles Blood 0->1, 2->4, 4->6)
    const gw = makeUnit({ id: "gw", code: "GW", side: "north", modelId: "md_goeticwarlock", factionId: "fc_hereticlegion" });
    const victim = makeUnit({ id: "vic", code: "VIC", side: "south", modelId: "md_yeoman", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_boltactionrifle"] });
    const healer = makeUnit({ id: "hl", code: "HL", side: "south", modelId: "md_sisterofsaintcosmas", factionId: "fc_trenchpilgrim" });
    const stGw = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: victim, x: 10, y: 10, markers: { blood: 2 } },
        { profile: healer, x: 10, y: 8.3 },
      ],
      north: [{ profile: gw, x: 10, y: 11.9 }],
    });
    assert.ok(findOpposingBarbedEmbraceWarlock(stGw, ruleset, victim, stGw.units[victim.id]) !== null, "Barbed Embrace detects opposing Goetic Warlock within 1\"");
    const startVic = applyMatchAction(stGw, { type: "start_activation", side: "south", unitId: victim.id }, ruleset);
    assert.equal(startVic.ok, true);
    assert.ok(getVoluntaryRetreatBlockReason(startVic.state, ruleset, victim, startVic.state.activeActivation!, [{ unitId: gw.id, gapInches: 0.6 }]) !== null, "Barbed Embrace blocks Retreat");
    assert.ok(findOpposingDisturbingPresenceWarlock(stGw, ruleset, victim.id) !== null, "Disturbing Presence detected within 1\"");
    const healBlocked = extractUnitSpecialActions(stGw, ruleset, healer.id).find((a) => a.actionId === "treat")!;
    assert.equal(healBlocked.legalTargets.some((t) => t.unitId === victim.id), false, "Disturbing Presence blocks enemy Blood removal via Treat");
    const hookRes = evaluateStartOfActivationHooks(stGw, ruleset, victim.id);
    assert.ok(
      hookRes.some((h) => h.key === "barbed_embrace_tick" && h.markerDelta?.delta === 1),
      "Barbed Embrace hook emits +1 Blood when enemy activates within 1\""
    );
    assert.equal(
      startVic.state.units[victim.id].markers.blood,
      3,
      "Live start_activation applies Barbed Embrace +1 Blood (2 -> 3)"
    );

    // Necrotic Gaze: 0 Cost, engaged without randomization, doubles 2->4, 4->6, 0->1
    const gaze = extractUnitCombatActions(stGw, ruleset, gw.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "up_necroticgaze")!;
    assert.equal(gaze.sinCostFixed, 0);
    const gazePrev = buildCombatPreviewContext({ state: stGw, ruleset, attackerId: gw.id, action: gaze, targetUnitId: victim.id })!;
    assert.equal(gazePrev.legality.legal, true);
    assert.equal(gazePrev.legality.shootingIntoMelee.applies, false);
    const execGaze2 = executeCombatSubAttack({ state: stGw, ruleset, attackerId: gw.id, action: gaze, targetUnitId: victim.id, manualActionDice: [4, 4, 2] });
    assert.equal(execGaze2.unitDeltas.find((d) => d.unitId === victim.id)?.markerDeltas.blood, 2, "Necrotic Gaze doubles 2 Blood -> +2 (total 4)");
    stGw.units[victim.id].markers.blood = 4;
    const execGaze4 = executeCombatSubAttack({ state: stGw, ruleset, attackerId: gw.id, action: gaze, targetUnitId: victim.id, manualActionDice: [4, 4, 2] });
    assert.equal(execGaze4.unitDeltas.find((d) => d.unitId === victim.id)?.markerDeltas.blood, 2, "Necrotic Gaze caps doubled Blood at 6 (4 -> +2)");
    stGw.units[victim.id].markers.blood = 0;
    const execGaze0 = executeCombatSubAttack({ state: stGw, ruleset, attackerId: gw.id, action: gaze, targetUnitId: victim.id, manualActionDice: [4, 4, 2] });
    assert.equal(execGaze0.unitDeltas.find((d) => d.unitId === victim.id)?.markerDeltas.blood, 1, "Necrotic Gaze places +1 Blood when target had 0");

    // 4F. Sin Eater: Tenderiser Maul Mulch (Crushing Blow +2 InjMod vs Swinging Blow sequential multi-target +1 InjMod)
    const se = makeUnit({ id: "se", code: "SE", side: "north", modelId: "md_sineater", factionId: "fc_hereticlegion" });
    const y1 = makeUnit({ id: "y1", code: "Y1", side: "south", modelId: "md_yeoman", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_boltactionrifle"] });
    const y2 = makeUnit({ id: "y2", code: "Y2", side: "south", modelId: "md_yeoman", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_boltactionrifle"] });
    const stSe = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: y1, x: 8.8, y: 10 },
        { profile: y2, x: 11.2, y: 10 },
      ],
      north: [{ profile: se, x: 10, y: 11.5 }],
    });
    const maul = extractUnitCombatActions(stSe, ruleset, se.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_tenderisermaul")!;
    const crushPrev = buildCombatPreviewContext({ state: stSe, ruleset, attackerId: se.id, action: maul, targetUnitId: y1.id, toggles: { tenderiserMaulMode: "crushing" } })!;
    const swingPrev = buildCombatPreviewContext({ state: stSe, ruleset, attackerId: se.id, action: maul, targetUnitId: y1.id, toggles: { tenderiserMaulMode: "swinging" } })!;
    assert.equal(crushPrev.targetDefense!.netInjuryOnNormal.netFlatMod, 2, "Crushing Blow upgrades Tenderiser Maul to +2 INJURY MODIFIER");
    assert.equal(swingPrev.targetDefense!.netInjuryOnNormal.netFlatMod, 1, "Swinging Blow uses base +1 INJURY MODIFIER");

    // Execute Swinging Blow via declare_attack -> hits BOTH engaged Yeomen sequentially!
    stSe.activeSide = "north";
    const startSe = applyMatchAction(stSe, { type: "start_activation", side: "north", unitId: se.id }, ruleset);
    assert.equal(startSe.ok, true);
    const swingExec = applyMatchAction(
      startSe.state,
      {
        type: "declare_attack",
        side: "north",
        unitId: se.id,
        actionKey: maul.actionKey,
        targetUnitId: y1.id,
        toggles: { tenderiserMaulMode: "swinging" },
        manualActionDice: [6, 5, 4, 3],
      },
      ruleset
    );
    assert.equal(swingExec.ok, true, `Swinging Blow failed: ${swingExec.ok ? "" : swingExec.reason}`);
    const touchedIds = new Set(
      (swingExec.state.combatLog ?? [])
        .filter((e) => e.attackerId === se.id)
        .flatMap((e) => e.targets.map((t) => t.unitId))
    );
    assert.ok(touchedIds.has(y1.id) && touchedIds.has(y2.id), "Swinging Blow resolves melee attacks against BOTH engaged enemies");
  });

  it("5. Deliverable 2C: Core Rulebook 1G Trench Companion (Fierce Loyalty, Pack Mentality, Agile, Teeth & Claws, Loyal Beast, Guardian 12\", Hellbeast FIRE/GAS, Mercy Companion & TC importer)", () => {
    // 5A. Fierce Loyalty (inherits Faction Keyword, NEVER MERCENARY), Loyal Beast (FIRETEAM), Hellbeast (NEGATE FIRE + GAS in Black Grail/KoA vs FIRE in base Heretic)
    const tcGrail = makeUnit({ id: "tc_g", code: "TCG", side: "south", modelId: "md_trenchcompanion", factionId: "fc_cultoftheblackgrail", upgradeIds: ["ab_hellbeast", "ab_loyalbeast"] });
    const tcKoa = makeUnit({ id: "tc_k", code: "TCK", side: "south", modelId: "md_trenchcompanion", factionId: HERETIC_FACTION_IDS.knightsOfAvarice, upgradeIds: ["ab_hellbeast"] });
    const tcHer = makeUnit({ id: "tc_h", code: "TCH", side: "south", modelId: "md_trenchcompanion", factionId: "fc_hereticlegion", upgradeIds: ["ab_hellbeast"] });
    const tcGuard = makeUnit({ id: "tc_gd", code: "TCGD", side: "south", modelId: "md_trenchcompanion", factionId: "fc_principalityofnewantioch", upgradeIds: ["ab_guardian"] });
    const tcMercy = makeUnit({ id: "tc_m", code: "TCM", side: "south", modelId: "md_trenchcompanion", factionId: "fc_principalityofnewantioch", upgradeIds: ["ab_mercycompanion"] });
    const ymAlly = makeUnit({ id: "ym_a", code: "YMA", side: "south", modelId: "md_yeoman", factionId: "fc_principalityofnewantioch", equipmentIds: ["eq_boltactionrifle"] });
    const foe = makeUnit({ id: "foe", code: "FOE", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });

    const stGrail = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      northFaction: "fc_hereticlegion",
      south: [{ profile: tcGrail, x: 10, y: 10 }],
      north: [{ profile: foe, x: 10, y: 11.6 }],
    });
    const kwsGrail = resolveEffectiveUnitKeywords(stGrail, cat, "fc_cultoftheblackgrail", tcGrail);
    assert.equal(kwsGrail.has("MERCENARY"), false, "Trench Companion is NEVER a MERCENARY");
    assert.equal(kwsGrail.has("BLACK GRAIL"), true, "Fierce Loyalty inherits BLACK GRAIL");
    assert.equal(kwsGrail.has("FIRETEAM"), true, "Loyal Beast grants FIRETEAM");
    assert.equal(kwsGrail.has("NEGATE FIRE"), true, "Hellbeast grants NEGATE FIRE");
    const biteGrail = extractUnitCombatActions(stGrail, ruleset, tcGrail.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_teethandclaws")!;
    assert.equal(biteGrail.parsed.hasGas, true, "Black Grail Hellbeast bite has GAS");
    assert.equal(biteGrail.parsed.actionDiceMod, 1, "Black Grail Hellbeast bite has +1 DICE");

    const stKoa = makeBoard({
      southFaction: HERETIC_FACTION_IDS.knightsOfAvarice,
      northFaction: "fc_principalityofnewantioch",
      south: [{ profile: tcKoa, x: 10, y: 10 }],
      north: [{ profile: foe, x: 10, y: 11.6 }],
    });
    const biteKoa = extractUnitCombatActions(stKoa, ruleset, tcKoa.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_teethandclaws")!;
    assert.equal(biteKoa.parsed.hasGas, true, "Knights of Avarice Hellbeast bite has GAS");

    const stHer = makeBoard({
      southFaction: "fc_hereticlegion",
      northFaction: "fc_principalityofnewantioch",
      south: [{ profile: tcHer, x: 10, y: 10 }],
      north: [{ profile: foe, x: 10, y: 11.6 }],
    });
    const biteHer = extractUnitCombatActions(stHer, ruleset, tcHer.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_teethandclaws")!;
    assert.equal(biteHer.parsed.hasFire, true, "Base Heretic Hellbeast bite has FIRE (not GAS)");
    assert.equal(biteHer.parsed.actionDiceMod, 1);

    // 5B. Agile (+1D Climb/Jump/Diving Charge/Dash) + Pack Mentality (excluded from Morale Check) + Mercy Companion (Medi-kit Treat)
    const stNa = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: tcGuard, x: 10, y: 10, flags: ["ooa"] }, // OoA Trench Companion MUST NOT count toward Morale!
        { profile: tcMercy, x: 14, y: 10 },
        { profile: ymAlly, x: 14, y: 11.6, markers: { blood: 1 } },
      ],
      north: [{ profile: foe, x: 14, y: 20 }],
    });
    assert.equal(evaluateUnitStuntModifiers(stNa, ruleset, tcMercy.id, "sheer_climb").diceMod, 1, "Agile +1D Climb");
    assert.equal(evaluateUnitStuntModifiers(stNa, ruleset, tcMercy.id, "gap_jump").diceMod, 1, "Agile +1D Jump");
    assert.equal(evaluateUnitStuntModifiers(stNa, ruleset, tcMercy.id, "diving_charge").diceMod, 1, "Agile +1D Diving Charge");
    const morale = evaluateSideMoraleStatus(stNa, ruleset, "south");
    assert.equal(morale.startingMoraleCount, 1, "Pack Mentality excludes both Trench Companions from Morale total (only YM counts)");
    assert.equal(morale.casualties, 0, "OoA Trench Companion excluded from Morale Down/OoA numerator");

    const mercyTreat = extractUnitSpecialActions(stNa, ruleset, tcMercy.id).find((a) => a.actionId === "treat")!;
    assert.equal(mercyTreat.enabled, true, "Mercy Companion enables Medi-kit Treat ACTION");
    assert.ok(mercyTreat.legalTargets.some((t) => t.unitId === ymAlly.id));

    // 5C. Guardian 12" anti-Infiltrator exclusion (and 12.5" allowed!)
    stNa.units[tcGuard.id].flags = [];
    const infil = makeUnit({ id: "inf", code: "INF", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", upgradeIds: ["up_infiltrator"] });
    assert.ok(
      findBlockingEnemyGuardianForInfiltrator(stNa, ruleset, "north", 10, 21.5, 0, infil.base) !== null,
      "Guardian blocks enemy INFILTRATOR within 12\""
    );
    assert.equal(
      findBlockingEnemyGuardianForInfiltrator(stNa, ruleset, "north", 10, 24.5, 0, infil.base),
      null,
      "Guardian allows enemy INFILTRATOR beyond 12\""
    );

    // 5D. Importer parity for both unit (md_trenchcompanion) and equipment (eq_trenchcompanion) representations
    const tcImportJson = JSON.stringify({
      name: "Companion Import Test",
      "faction-id": "fc_principalityofnewantioch",
      models: [
        {
          id: "u1",
          name: "Lieutenant",
          "model-id": "md_lieutenant",
          "stat-move": '6"/Infantry',
          equipment: [{ "equipment-id": "eq_trenchcompanion", "equipment-name": "Trench Companion" }],
          cost: { ducats: 70, glory: 1 },
        },
        {
          id: "u2",
          name: "Good Boy",
          "model-id": "md_trenchdog",
          "stat-move": '8"/Infantry',
          abilities: [{ id: "ab_guardian", name: "Guardian" }],
          cost: { ducats: 0, glory: 2 },
        },
      ],
    });
    const imported = parseTrenchCompanionWarband(tcImportJson, ruleset);
    assert.equal(imported.ok, true);
    if (imported.ok) {
      const carrierNotices = imported.warband.models[0].unscriptedNotices.filter((n) => !n.isBookkeepingOnly);
      assert.ok(
        carrierNotices.some((n) => n.id.toLowerCase() === "eq_trenchcompanion"),
        "eq_trenchcompanion carrier must honestly emit ⚠ v0.1 (bundles Loyal Beast / Mercy / Martyrdom)"
      );
      assert.equal(imported.warband.models[1].unscriptedNotices.filter((n) => !n.isBookkeepingOnly).length, 0, "md_trenchdog / Guardian unit emits 0 unscripted notices");
    }
  });

  it("6. Deliverable 3 & Architecture Guardrails: 3-Set Allowlists, Mercenaries Quip, One-Way Leaf Imports, ?bench=mercenaries_5i (14 tourSteps) & Fuzzer", () => {
    // 6A. Co-located 3-set allowlist honesty + exact Mercenaries v0.1 quip
    for (const id of MERCENARIES_SCRIPTED_IDS) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `Expected ${id} in FULLY_SCRIPTED_IN_MATCH_IDS`);
    }
    for (const id of MERCENARIES_BAKED_IDS) {
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `Expected ${id} in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
    }
    for (const id of MERCENARIES_CAMPAIGN_IDS) {
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `Expected ${id} in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    const EXPECTED_QUIP =
      "Glory cheque cleared — extra-dimensional stomach and turn-hijack paperwork pending in v0.2.";
    const unscriptedMercCheck = classifyUnitUnscriptedNotices({
      factionId: "fc_hereticlegion",
      loadout: {
        equipment: [{ id: "eq_vivisector", name: "Vivisector" }],
        abilities: [
          { id: "ab_eyeofgod", name: "Eye of God" },
          { id: "ab_voiceofgodaction", name: "Voice of God ACTION" },
          { id: "ab_automatondestrier", name: "Automaton Destrier" },
          { id: "ab_devourtheguiltyaction", name: "Devour the Guilty ACTION" },
          { id: "ab_purgeaction", name: "Purge ACTION" },
          { id: "ab_hungerforsin", name: "Hunger for Sin" },
          { id: "ab_martyrdomcompanion", name: "Martyrdom Companion" },
          { id: "ab_mercycompanion", name: "Mercy Companion" },
        ],
        upgrades: [{ id: "up_goeticportal", name: "Goetic Portal" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    // ab_eyeofgod promoted in M8B.1; ab_voiceofgodaction & ab_martyrdomcompanion in M8B.2; up_goeticportal in M8B.3a; Sin Eater (Devour/Purge/Hunger) in M8B.3b
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_eyeofgod"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_voiceofgodaction"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_martyrdomcompanion"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goeticportal"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_devourtheguiltyaction"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_purgeaction"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_hungerforsin"), true);
    const flagged = unscriptedMercCheck.filter((n) => !n.isBookkeepingOnly);
    assert.equal(flagged.length, 3, "All 3 remaining intentionally unscripted Mercenary/Companion rules MUST remain flagged ⚠ v0.1 (Sin Eater Devour/Purge/Hunger now scripted in M8B.3b)");
    for (const notice of flagged) {
      assert.equal(notice.quip, EXPECTED_QUIP, `Notice ${notice.id} must use Mercenaries lore quip`);
    }

    // 6B. Strict one-way leaf import invariant on mercenariesPassives.ts
    const leafSrc = fs.readFileSync(
      path.resolve("src/rulesets/v1_0/factions/mercenariesPassives.ts"),
      "utf8"
    );
    const importSpecs = [...leafSrc.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    const allowedImports = new Set([
      "../../../engine/types",
      "../index",
      "../loadoutRules",
      "../passiveModifiers",
    ]);
    for (const spec of importSpecs) {
      assert.ok(allowedImports.has(spec), `Forbidden circular/sibling import in mercenariesPassives.ts: "${spec}"`);
    }

    // 6C. ?bench=mercenaries_5i Proving Ground geometry, blockingZ: -2.0 & all 14 CI-validated tourSteps
    const bench = getProvingGroundBench("mercenaries_5i");
    assert.ok(bench, "mercenaries_5i must be registered in PROVING_GROUND_BENCHES");
    assert.ok(bench!.tourSteps.length >= 12 && bench!.tourSteps.length <= 14, `Expected 12-14 tourSteps, got ${bench!.tourSteps.length}`);
    const benchState = bench!.buildState();
    assert.equal(benchState.matchConfig?.provingGround, true);
    const sunkenTrench = benchState.terrain.find((t) => t.tags.includes("trench"));
    assert.ok(sunkenTrench && sunkenTrench.blockingZ === -2.0, "Sunken trench MUST use blockingZ: -2.0");

    // Zero base overlaps across all placed units
    const allProfs = [...benchState.rosters.south.profiles, ...benchState.rosters.north.profiles];
    for (let i = 0; i < allProfs.length; i++) {
      for (let j = i + 1; j < allProfs.length; j++) {
        const a = allProfs[i];
        const b = allProfs[j];
        const ua = benchState.units[a.id];
        const ub = benchState.units[b.id];
        const gap = measureBaseEdgeGap2D(
          { center: { x: ua.x, y: ua.y }, rot: ua.rot, base: a.base },
          { center: { x: ub.x, y: ub.y }, rot: ub.rot, base: b.base }
        ).gap2D;
        assert.ok(gap >= -1e-3, `Base overlap on mercenaries_5i between [${a.code}] and [${b.code}]: gap=${gap.toFixed(3)}"`);
      }
    }

    // Validate all 14 tourSteps via validateBenchTourStepWithStore
    const store = new EngineStore(ruleset);
    for (const step of bench!.tourSteps) {
      const res = validateBenchTourStepWithStore(store, bench!, step);
      assert.equal(res.valid, true, `[mercenaries_5i / ${step.id}] failed validation: ${res.reason}`);
    }

    // Deterministic matchFuzzer smoke pass on mercenaries_5i
    const fuzzState = structuredClone(benchState);
    fuzzState.matchConfig!.provingGround = false;
    fuzzState.matchConfig!.controllers = { south: "ai", north: "ai" };
    const packetCap = Math.max(600, allProfs.length * 45);
    let cur = fuzzState;
    let packets = 0;
    while (cur.scenarioState?.phase !== "game_over" && packets < packetCap) {
      const side: Side = getAwaitingSide(cur, ruleset, CLAIM_NO_MANS_LAND_SCENARIO) ?? cur.activeSide;
      const dec = chooseNextMatchAction(cur, side, { ruleset });
      assert.ok(dec.packet, `mercenaries_5i Fuzzer stalled at packet ${packets} (phase=${cur.scenarioState?.phase}, turn=${cur.turn})`);
      const res = applyMatchAction(cur, dec.packet, ruleset);
      assert.equal(res.ok, true, `mercenaries_5i Fuzzer packet ${packets} (${dec.packet.type}) failed: ${res.ok ? "" : res.reason}`);
      cur = res.state;
      packets += 1;
    }
    assert.equal(cur.scenarioState?.phase, "game_over", `Expected mercenaries_5i fuzzer to complete within ${packetCap} packets`);
    console.log(`[M5I Proving Ground Fuzzer] mercenaries_5i completed cleanly in ${packets}/${packetCap} packets (winner=${cur.scenarioState?.winner?.winner ?? "draw"})`);

    // Conditional local 12-warband campaign sweep summary (never fails if fixtures absent)
    const campDir = path.resolve("tests/fixtures/campaign");
    if (fs.existsSync(campDir)) {
      const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/i.test(f)).sort();
      let totalNotices = 0;
      for (const f of files) {
        const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
        const parsed = parseTrenchCompanionWarband(raw, ruleset);
        if (parsed.ok) {
          for (const m of parsed.warband.models) {
            totalNotices += m.unscriptedNotices.filter((n) => !n.isBookkeepingOnly).length;
          }
        }
      }
      console.log(`[M5I Campaign Sweep] ${files.length} warbands | Post-M5I Total ⚠ v0.1 notices: ${totalNotices}`);
    }
  });
});
