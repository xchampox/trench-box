import assert from "node:assert/strict";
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
} from "../src/engine/matchLoop";
import { createBlankMatchState } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import {
  applyCourtStartOfTurnTicksToDraft,
  applyMatchAction,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeDashMoveAllowance,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeStandardMoveAllowance,
  computeUnitMaxThreatReachInches,
  computeUnitWeregildAndStats,
  evaluateActivationEconomy,
  evaluatePilgrimZealousDashPreview,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  getProvingGroundBench,
  getVoluntaryRetreatBlockReason,
  PILGRIM_BAKED_IDS,
  PILGRIM_CAMPAIGN_IDS,
  PILGRIM_FACTION_IDS,
  PILGRIM_SCRIPTED_IDS,
  resolveCanonicalEquipmentId,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveFactionRosterModels,
  resolveMergedFactionArmouryEntries,
  unitHasActiveSacrificialLamb,
  v1_0Catalog,
  v1_0Ruleset,
  validateUnitLoadout,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";
import { resolveUnitInheritedWarbandRules } from "../src/ui/rightSidebar";

const ruleset = v1_0Ruleset;
const cat = v1_0Catalog;

function makeUnit(input: {
  id: string;
  code: string;
  name?: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  extraKeywords?: string[];
  statsOverride?: UnitProfile["stats"];
  baseMm?: number;
}): UnitProfile {
  const model = cat.models[input.modelId];
  assert.ok(model, `Missing catalog model ${input.modelId}`);
  const base = input.baseMm
    ? { kind: "round" as const, mm: input.baseMm }
    : structuredClone(model.base);
  const equipment = (input.equipmentIds ?? []).map((eid) => {
    const canon = resolveCanonicalEquipmentId(cat, eid) ?? eid;
    const eq = cat.equipment[canon];
    return {
      id: eq?.id ?? canon,
      name: eq?.name ?? canon,
      count: 1,
    };
  });
  const upgrades = (input.upgradeIds ?? []).map((uid) => ({
    id: uid,
    name: cat.upgrades[uid]?.name ?? cat.abilities[uid]?.name ?? uid,
  }));
  const abilities = (input.abilityIds ?? []).map((aid) => ({
    id: aid,
    name: cat.abilities[aid]?.name ?? aid,
  }));

  const profile: UnitProfile = {
    id: input.id,
    code: input.code,
    name: input.name ?? model.name,
    unitType: model.name,
    unitTypeLabel: model.name,
    modelId: model.id,
    factionId: input.factionId,
    side: input.side,
    base,
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.defaultMove ?? model.movement ?? 6,
    fly: Boolean(model.fly),
    keywords: [...(model.keywords ?? []), ...(input.extraKeywords ?? [])],
    auras: [],
    loadout: {
      equipment,
      upgrades,
      abilities,
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...(input.upgradeIds?.length ? { purchasedUpgrades: [...input.upgradeIds] } : {}),
    ...(input.statsOverride ? { stats: input.statsOverride } : {}),
  };

  if (
    !input.baseMm &&
    profile.base.kind === "round" &&
    profile.base.mm < 32 &&
    (((model.id === "md_trenchpilgrim" || model.id === "md_leperpilgrims") &&
      (input.upgradeIds ?? []).includes("ab_zealotstrength")) ||
      (input.upgradeIds ?? []).includes("ab_wrathofgod"))
  ) {
    profile.base = { kind: "round", mm: 32 };
  }

  const metrics = computeUnitWeregildAndStats({
    state: null,
    ruleset,
    factionId: input.factionId,
    profile,
    preserveExportedStats: Boolean(input.statsOverride),
  });
  profile.keywords = [...metrics.keywords];
  profile.rangedDice = metrics.rangedDice;
  profile.meleeDice = metrics.meleeDice;
  profile.armour = metrics.armour;
  profile.ducats = metrics.costDucats;
  profile.glory = metrics.costGlory;
  if (!input.statsOverride) {
    profile.stats = {
      rangedDice: metrics.rangedDice,
      meleeDice: metrics.meleeDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    };
  }
  return profile;
}

function makeMatch(
  southFaction: string,
  southUnits: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>,
  northFaction: string,
  northUnits: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>
): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.rosters.south = {
    side: "south",
    name: "South",
    faction: southFaction,
    profiles: southUnits.map((u) => u.profile),
  };
  st.rosters.north = {
    side: "north",
    name: "North",
    faction: northFaction,
    profiles: northUnits.map((u) => u.profile),
  };
  for (const u of [...southUnits, ...northUnits]) {
    st.units[u.profile.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: u.profile.side === "south" ? 0 : 180,
      markers: { ...(u.markers ?? {}) },
      flags: [...(u.flags ?? [])],
    };
  }
  st.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5757,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
  };
  st.scenarioState = {
    phase: "activation",
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 8,
      placedOrderUnitIds: [...southUnits, ...northUnits].map((u) => u.profile.id),
    },
    startingMoraleCount: { south: southUnits.length, north: northUnits.length },
    initiative: {
      turn: 1,
      standingCounts: { south: southUnits.length, north: northUnits.length },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: false,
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

describe("Milestone 5G — Trench Pilgrims & Procession of the Sacred Affliction", () => {
  it("1. Deliverable 1: catalog keyword/OCR hygiene, PAID_UNIT_ENTRY_UPGRADES, TC baked-stat guard & variant roster/loadout rules", () => {
    // 1A. Catalog fixes
    assert.deepEqual(cat.models.md_anchoriteshrine.keywords, [
      "PILGRIM",
      "FEAR",
      "NEGATE SHRAPNEL",
      "STRONG",
      "TOUGH",
      "UNPROMOTABLE",
    ]);
    assert.deepEqual(cat.models.md_anchoriteshrine.innateEquipment, [
      "eq_bonebreakermace",
      "eq_catherinewheel",
    ]);
    assert.equal(cat.models.md_anchoriteshrine_saintmethodius.limit, "0-2");
    assert.equal(cat.models.md_anchoriteshrine_saintmethodius.rangedDice, 0);
    assert.deepEqual(cat.models.md_lazaristprophet.keywords, [
      "PILGRIM",
      "ELITE",
      "LEADER",
    ]);
    assert.deepEqual(cat.models.md_lazaristcommunicant.keywords, [
      "PILGRIM",
      "ELITE",
      "REGENERATE 1",
      "STRONG",
      "TOUGH",
    ]);
    assert.deepEqual(cat.models.md_lazaristcommunicant.innateEquipment, [
      "eq_ironcapirote",
      "eq_gasmask",
    ]);
    assert.equal(cat.models.md_leperknight.meleeDice, 2);
    assert.equal(cat.models.md_leperknight.limit, "1-3");
    assert.equal(cat.equipment.eq_martyrdomdevice.cost, 25);
    assert.equal(cat.equipment.eq_minenhelm.cost, 10);
    assert.equal(
      resolveCanonicalEquipmentId(cat, "eq_trenchmortaranchoritebattlekit"),
      "eq_trenchmortar"
    );

    // Knights of Saint Lazarus roster resolves md_leperknight and excludes Lazarist Castigator / Communicant
    const lazRoster = resolveFactionRosterModels(cat, PILGRIM_FACTION_IDS.saintLazarus);
    assert.ok(
      lazRoster.inFactionModels.some((m) => m.id === "md_leperknight"),
      "Knights of Saint Lazarus must expose md_leperknight"
    );
    assert.equal(
      lazRoster.inFactionModels.some((m) => m.id === "md_lazaristcastigator"),
      false
    );
    assert.equal(
      lazRoster.inFactionModels.some((m) => m.id === "md_lazaristcommunicant"),
      false
    );

    // 1B. TC Baked-Stat Non-Double-Dip on Martyr Penitent (+1D Melee) & Sacred Geometry (+1D Ranged)
    const mpFresh = makeUnit({
      id: "mp_fresh",
      code: "MP1",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.base,
      upgradeIds: ["ab_martyrpenitent"],
    });
    assert.equal(mpFresh.meleeDice, 1);
    assert.equal(mpFresh.ducats, 45);

    const mpBaked = makeUnit({
      id: "mp_baked",
      code: "MP2",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.base,
      upgradeIds: ["ab_martyrpenitent"],
      statsOverride: { rangedDice: 0, meleeDice: 1, armour: 0 },
    });
    assert.equal(mpBaked.meleeDice, 1, "Martyr Penitent must NOT double-dip baked +1D Melee");

    const asGeoFresh = makeUnit({
      id: "as_geo1",
      code: "AS1",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_autocannon", "eq_sacredgeometry"],
    });
    assert.equal(asGeoFresh.rangedDice, 1);

    const asGeoBaked = makeUnit({
      id: "as_geo2",
      code: "AS2",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_autocannon", "eq_sacredgeometry"],
      statsOverride: { rangedDice: 1, meleeDice: 2, armour: -3 },
    });
    assert.equal(asGeoBaked.rangedDice, 1, "Sacred Geometry must NOT double-dip baked +1D Ranged");

    // 1C. Variant Loadout & Roster Checks
    // Methodius Anchorite 1H ranged swap + max 2 Battlekit + Chaste Order Standard Armour
    const asLegal = makeUnit({
      id: "as_leg",
      code: "ASL",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_autocannon", "eq_pistonlegs", "eq_sacredgeometry"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.saintMethodius,
        profile: asLegal,
      }).valid,
      true
    );
    const asTooManyKit = makeUnit({
      id: "as_bad",
      code: "ASB",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_autocannon", "eq_pistonlegs", "eq_sacredgeometry", "eq_gasfilters"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.saintMethodius,
        profile: asTooManyKit,
      }).valid,
      false,
      "Methodius Anchorite cannot carry >2 Anchorite Battlekit items"
    );

    const methNunNoArmour = makeUnit({
      id: "mn_bad",
      code: "MNB",
      side: "south",
      modelId: "md_stigmaticnun_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_pistol", "eq_sword"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.saintMethodius,
        profile: methNunNoArmour,
      }).valid,
      false,
      "Chaste Order requires Standard Armour on Methodius Stigmatic Nuns"
    );

    // Sacred Affliction Flamethrower Bayonet Lug* + Lazarist Communicant bans Martyrdom Pills
    const saFlamer = makeUnit({
      id: "sa_flm",
      code: "FLM",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_flamethrower", "eq_bayonet"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.sacredAffliction,
        profile: saFlamer,
      }).valid,
      true,
      "Sacred Affliction Flamethrower gains Bayonet Lug"
    );

    const lazCommPills = makeUnit({
      id: "lc_bad",
      code: "LCB",
      side: "south",
      modelId: "md_lazaristcommunicant",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_martyrdompills"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.sacredAffliction,
        profile: lazCommPills,
      }).valid,
      false,
      "Lazarist Communicant cannot equip Martyrdom Pills"
    );

    // Wrath of God bans Ranged & Armour, allows Shield & Grenade, sets 32mm base
    const wogGood = makeUnit({
      id: "wog_ok",
      code: "WOK",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      upgradeIds: ["ab_wrathofgod"],
      equipmentIds: ["eq_flail", "eq_holyiconshield", "eq_warcross"],
    });
    assert.equal(wogGood.base.kind === "round" ? wogGood.base.mm : 0, 32);
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.sacredAffliction,
        profile: wogGood,
      }).valid,
      true
    );
    const wogBadArmour = makeUnit({
      id: "wog_bad",
      code: "WBD",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      upgradeIds: ["ab_wrathofgod"],
      equipmentIds: ["eq_flail", "eq_standardarmour"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.sacredAffliction,
        profile: wogBadArmour,
      }).valid,
      false
    );

    // Tenth Plague: Stolen Communicants 5 Glory / 0D & Sacrificial Lamb on Anchorite vs Prisoner
    const tpComm = makeUnit({
      id: "tp_comm",
      code: "TPC",
      side: "south",
      modelId: "md_communicant",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
    });
    assert.equal(tpComm.ducats, 0);
    assert.equal(tpComm.glory, 5);

    const tpAnchoriteLamb = makeUnit({
      id: "tp_al",
      code: "TAL",
      side: "south",
      modelId: "md_anchoriteshrine",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
      equipmentIds: ["eq_sacrificiallamb"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.tenthPlague,
        profile: tpAnchoriteLamb,
      }).valid,
      true
    );

    // Knights of Saint Lazarus: Automatic Pistol 15D, Great Sword 7D, bans Ranged >15D / Glory, Leper-Knight mandatory Armour
    const lazKnight = makeUnit({
      id: "lk_ok",
      code: "LKO",
      side: "south",
      modelId: "md_leperknight",
      factionId: PILGRIM_FACTION_IDS.saintLazarus,
      equipmentIds: ["eq_automaticpistol", "eq_greatsword", "eq_raggedvestments"],
    });
    assert.equal(
      lazKnight.ducats,
      50 + 15 + 7 + 10,
      "Saint Lazarus Blessed Armoury: Auto Pistol 15D, Great Sword 7D, Ragged Vestments 10D"
    );
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.saintLazarus,
        profile: lazKnight,
      }).valid,
      true
    );
    const lazKnightNoArmour = makeUnit({
      id: "lk_bad",
      code: "LKB",
      side: "south",
      modelId: "md_leperknight",
      factionId: PILGRIM_FACTION_IDS.saintLazarus,
      equipmentIds: ["eq_greatsword"],
    });
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.saintLazarus,
        profile: lazKnightNoArmour,
      }).valid,
      false,
      "Leper-Knight must wear Armour"
    );

    // Blessed Flock: Prisoners -1D Ranged + Flagellant Flock kit + Communicants lose ELITE + Castigator ratio
    const bfPrisoner = makeUnit({
      id: "bf_pr",
      code: "BFP",
      side: "south",
      modelId: "md_ecclesiasticprisoner_processionofthesacredaffliction",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
      equipmentIds: ["eq_musket", "eq_flail", "eq_raggedvestments"],
    });
    assert.equal(bfPrisoner.rangedDice, -1);
    assert.equal(
      validateUnitLoadout({
        state: null,
        catalog: cat,
        factionId: PILGRIM_FACTION_IDS.blessedFlock,
        profile: bfPrisoner,
      }).valid,
      true
    );

    const bfComm1 = makeUnit({
      id: "bf_c1",
      code: "BC1",
      side: "south",
      modelId: "md_lazaristcommunicant",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
    });
    assert.equal(bfComm1.keywords.includes("ELITE"), false, "Blessed Flock Communicants lose ELITE");
    const bfProphet = makeUnit({
      id: "bf_lp",
      code: "BLP",
      side: "south",
      modelId: "md_lazaristprophet",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
    });
    const bfCast1 = makeUnit({
      id: "bf_ca1",
      code: "BCA",
      side: "south",
      modelId: "md_lazaristcastigator",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
    });
    const bfComm2 = makeUnit({ ...bfComm1, id: "bf_c2", code: "BC2" });
    const bfComm3 = makeUnit({ ...bfComm1, id: "bf_c3", code: "BC3" });
    const bfRatioBad = validateWarbandRoster({
      ruleset,
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
      profiles: [bfProphet, bfCast1, bfComm1, bfComm2, bfComm3],
      maxDucats: 900,
      maxGlory: 10,
      maxFieldStrength: 12,
    });
    assert.ok(
      bfRatioBad.rosterViolations.some((v) => /Shepherds and Lambs/i.test(v)),
      "3 Communicants with only 1 Castigator must fail Shepherds and Lambs"
    );
  });

  it("2. Core PILGRIM Zealous Dash, Shared Battlekit, Base Pilgrims & Campaign Glory items", () => {
    // 2A. PILGRIM Zealous Dash + Exemptions
    const tp = makeUnit({
      id: "tp1",
      code: "TP1",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.base,
      equipmentIds: ["eq_boltactionrifle"],
    });
    const castBase = makeUnit({
      id: "cb1",
      code: "CB1",
      side: "south",
      modelId: "md_castigator",
      factionId: PILGRIM_FACTION_IDS.base,
    });
    const castLazarist = makeUnit({
      id: "cl1",
      code: "CL1",
      side: "south",
      modelId: "md_lazaristcastigator",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
    });
    const methAnchor = makeUnit({
      id: "ma1",
      code: "MA1",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
    });
    const enemy = makeUnit({
      id: "e1",
      code: "E1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    const dashSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [
        { profile: tp, x: 10, y: 10 },
        { profile: castBase, x: 25, y: 10 }, // > 6" away initially
        { profile: castLazarist, x: 11.5, y: 10 }, // <= 6" away, does NOT exempt!
        { profile: methAnchor, x: 18, y: 10 },
      ],
      "fc_hereticlegion",
      [{ profile: enemy, x: 10, y: 20 }]
    );

    const zealousAway = evaluatePilgrimZealousDashPreview(dashSt, ruleset, tp.id, {
      x: 10,
      y: 5,
    });
    assert.equal(zealousAway.applies, true);
    assert.equal(
      zealousAway.candidateLegal,
      false,
      "Non-ELITE PILGRIM (even near Lazarist Castigator!) cannot Dash away from visible enemy"
    );
    const zealousToward = evaluatePilgrimZealousDashPreview(dashSt, ruleset, tp.id, {
      x: 10,
      y: 15,
    });
    assert.equal(zealousToward.candidateLegal, true);

    // Move Base Castigator within 6" -> Path of Righteousness exempts!
    dashSt.units[castBase.id]!.x = 13;
    const exemptByCastigator = evaluatePilgrimZealousDashPreview(dashSt, ruleset, tp.id, {
      x: 10,
      y: 5,
    });
    assert.equal(exemptByCastigator.applies, false);
    assert.match(exemptByCastigator.exemptReason ?? "", /Path of Righteousness/i);

    // Saint Methodius Anchorite Shrine exempt via Anchorite Cloister
    const exemptAnchorite = evaluatePilgrimZealousDashPreview(dashSt, ruleset, methAnchor.id, {
      x: 18,
      y: 5,
    });
    assert.equal(exemptAnchorite.applies, false);
    assert.match(exemptAnchorite.exemptReason ?? "", /Anchorite Cloister/i);

    // 2B. Memento Mori strips TOUGH (even with Saint's Reliquary) & turns first OoA into No Effect (0 Injury-table Blood, not Down)
    const wp = makeUnit({
      id: "wp_mm",
      code: "WP",
      side: "south",
      modelId: "md_warprophet",
      factionId: PILGRIM_FACTION_IDS.base,
      equipmentIds: ["eq_saintsreliquary", "eq_trenchantgalero", "eq_holygrenade"],
    });
    assert.equal(wp.keywords.includes("TOUGH"), false, "Memento Mori forbids TOUGH even with Saint's Reliquary");

    // BLESSED (1) on Trenchant Galero seeds exactly 1 Blessing without double-seeding
    const wpCls = CLAIM_NO_MANS_LAND_SCENARIO.classifyDeploymentUnit(
      dashSt,
      ruleset,
      wp
    );
    assert.equal(wpCls.initialMarkers.blessing, 1, "BLESSED (1) must seed exactly 1 Blessing (no double-seed)");

    const demon = makeUnit({
      id: "dem1",
      code: "DM1",
      side: "north",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_hellblade"],
    });
    const mmSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [{ profile: wp, x: 10, y: 10, markers: { blood: 2 } }],
      "fc_courtofthesevenheadedserpent",
      [{ profile: demon, x: 10, y: 11.4 }]
    );
    const hellbladeAct = extractUnitCombatActions(mmSt, ruleset, demon.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_hellblade")!;
    const hit1 = executeCombatSubAttack({
      state: mmSt,
      ruleset,
      attackerId: demon.id,
      action: hellbladeAct,
      targetUnitId: wp.id,
      manualActionDice: [4, 4],
      perTargetDecisions: {
        [wp.id]: { manualInjuryDice: [6, 6] }, // OoA!
      },
    });
    assert.equal(hit1.targetInjuries[0].injury.finalOutcome, "NO_EFFECT");
    assert.equal(hit1.targetInjuries[0].injury.appliesOoaFlag, false);
    assert.equal(hit1.targetInjuries[0].injury.appliesDownFlag, false);
    assert.equal(hit1.targetInjuries[0].injury.rollBloodGenerated, 0);
    const wpDelta = hit1.unitDeltas.find((d) => d.unitId === wp.id)!;
    assert.ok(wpDelta.addFlags.includes("memento_mori_spent"));

    // Second OoA after memento_mori_spent takes War Prophet Out of Action
    mmSt.units[wp.id]!.flags.push("memento_mori_spent");
    const hit2 = executeCombatSubAttack({
      state: mmSt,
      ruleset,
      attackerId: demon.id,
      action: hellbladeAct,
      targetUnitId: wp.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [wp.id]: { manualInjuryDice: [6, 6] } },
    });
    assert.equal(hit2.targetInjuries[0].injury.finalOutcome, "OUT_OF_ACTION");

    // 2C. Holy Grenade (+1 InjD vs DEMONIC) & Trenchant Galero (-1 InjD vs BLAST + pre-injury +1 Blessing vs SHRAPNEL)
    const hgAct = extractUnitCombatActions(mmSt, ruleset, wp.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_holygrenade")!;
    mmSt.units[demon.id]!.y = 15;
    const hgPrev = buildCombatPreviewContext({
      state: mmSt,
      ruleset,
      attackerId: wp.id,
      action: hgAct,
      targetUnitId: demon.id,
    })!;
    assert.ok(
      hgPrev.targetDefense!.injuryModifiers.some(
        (m) => /Spirit of Vengeance/i.test(m.label) && m.value === 1
      )
    );

    const fragEnemy = makeUnit({
      id: "fe1",
      code: "FE1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_grenades"],
    });
    const galeroSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [{ profile: wp, x: 10, y: 10, markers: { blessing: 0 } }],
      "fc_hereticlegion",
      [{ profile: fragEnemy, x: 10, y: 15 }]
    );
    const fragAct = extractUnitCombatActions(galeroSt, ruleset, fragEnemy.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_grenades")!;
    const fragPrev = buildCombatPreviewContext({
      state: galeroSt,
      ruleset,
      attackerId: fragEnemy.id,
      action: fragAct,
      targetUnitId: wp.id,
    })!;
    assert.ok(
      fragPrev.targetDefense!.injuryModifiers.some(
        (m) => /Trenchant Defense/i.test(m.label) && m.value === -1
      )
    );
    const fragExec = executeCombatSubAttack({
      state: galeroSt,
      ruleset,
      attackerId: fragEnemy.id,
      action: fragAct,
      targetUnitId: wp.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [wp.id]: { manualInjuryDice: [2, 2] } },
    });
    const galDelta = fragExec.unitDeltas.find((d) => d.unitId === wp.id)!;
    assert.equal(galDelta.markerDeltas.blessing, 1, "Trenchant Galero grants +1 Blessing before SHRAPNEL Injury Roll");

    // 2D. Laying on of Hands (Normal roll — Fail does NOT end Activation; Crit removes 3 Blood) & Enforced Orthodoxy
    let actSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [
        { profile: wp, x: 10, y: 10, markers: { blood: 3 } },
        { profile: castBase, x: 13, y: 10 },
        { profile: tp, x: 16, y: 10, flags: ["down"] },
      ],
      "fc_hereticlegion",
      [{ profile: enemy, x: 25, y: 25 }]
    );
    actSt = applyMatchAction(actSt, { type: "start_activation", side: "south", unitId: wp.id }, ruleset).state;
    const lohFail = applyMatchAction(
      actSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: wp.id,
        actionId: "laying_on_of_hands",
        targetUnitId: wp.id,
        manualActionDice: [1, 2],
      },
      ruleset
    );
    assert.equal(lohFail.ok, true);
    assert.ok(lohFail.state.activeActivation, "Normal Laying on of Hands Fail must NOT end Activation");

    // Re-test Critical Success removes 3 Blood
    const lohCrit = applyMatchAction(
      actSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: wp.id,
        actionId: "laying_on_of_hands",
        targetUnitId: wp.id,
        manualActionDice: [6, 6],
      },
      ruleset
    );
    assert.equal(lohCrit.ok, true);
    assert.equal(lohCrit.state.units[wp.id]!.markers.blood ?? 0, 0);

    // Enforced Orthodoxy stands up friendly Down within 8"
    actSt = applyMatchAction(actSt, { type: "end_activation", side: "south", unitId: wp.id }, ruleset).state;
    actSt = applyMatchAction(actSt, { type: "start_activation", side: "south", unitId: castBase.id }, ruleset).state;
    const ortho = applyMatchAction(
      actSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: castBase.id,
        actionId: "enforced_orthodoxy",
        manualActionDice: [4, 4, 4],
      },
      ruleset
    );
    assert.equal(ortho.ok, true);
    assert.equal(ortho.state.units[tp.id]!.flags.includes("down"), false, "Enforced Orthodoxy must stand up Down ally <=8\"");

    // 2E. Ecclesiastic Prisoner Feeble Flailing (-1D) vs Minenhelm Slam (0 extra) & Mad Dash + Writ of Absolution
    const prRaw = makeUnit({
      id: "pr_raw",
      code: "PR1",
      side: "south",
      modelId: "md_ecclesiasticprisoner",
      factionId: PILGRIM_FACTION_IDS.base,
    });
    const prMinen = makeUnit({
      id: "pr_min",
      code: "PR2",
      side: "south",
      modelId: "md_ecclesiasticprisoner",
      factionId: PILGRIM_FACTION_IDS.base,
      equipmentIds: ["eq_martyrdomdevice", "eq_minenhelm"],
    });
    const wpWrit = makeUnit({
      id: "wp_writ",
      code: "WPW",
      side: "south",
      modelId: "md_warprophet",
      factionId: PILGRIM_FACTION_IDS.base,
      equipmentIds: ["eq_writofabsolution"],
    });
    const prSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [
        { profile: prRaw, x: 10, y: 10 },
        { profile: prMinen, x: 12, y: 10 },
        { profile: wpWrit, x: 15, y: 10 },
      ],
      "fc_hereticlegion",
      [{ profile: enemy, x: 10, y: 11.4 }]
    );
    const rawUnarmed = extractUnitCombatActions(prSt, ruleset, prRaw.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.category === "unarmed")!;
    assert.equal(rawUnarmed.parsed.actionDiceMod, -1, "Feeble Flailing adds -1D on unarmed melee");
    const minenUnarmed = extractUnitCombatActions(prSt, ruleset, prMinen.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.category === "unarmed")!;
    assert.equal(minenUnarmed.parsed.actionDiceMod, 0, "Minenhelm Slam removes Feeble Flailing -1D penalty");
    const prMinenDash = computeDashRollModifiers(prSt, ruleset, prMinen.id);
    assert.equal(prMinenDash.diceMod, 2, "Mad Dash (+1D) + Writ of Absolution Rhadamanthine Presence (+1D) = +2D");

    // 2F. Punt Gun Overcharge (blocked alone -> unlocked touching ally -> BLAST 3", +1 Blood on attacker, ends Activation)
    const pgSolo = makeUnit({
      id: "pg1",
      code: "PG1",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.base,
      equipmentIds: ["eq_puntgun"],
    });
    const pgSt = makeMatch(
      PILGRIM_FACTION_IDS.base,
      [
        { profile: pgSolo, x: 10, y: 10 },
        { profile: tp, x: 16, y: 10 },
      ],
      "fc_hereticlegion",
      [{ profile: enemy, x: 10, y: 18 }]
    );
    const pgActSolo = extractUnitCombatActions(pgSt, ruleset, pgSolo.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_puntgun")!;
    assert.equal(pgActSolo.puntGunOverchargeEligible, false);
    const blockedOc = buildCombatPreviewContext({
      state: pgSt,
      ruleset,
      attackerId: pgSolo.id,
      action: pgActSolo,
      targetUnitId: enemy.id,
      toggles: { usePuntGunOvercharge: true },
    })!;
    assert.equal(blockedOc.legality.legal, false);

    // Move ally into base-to-base contact (gap ~0.016")
    pgSt.units[tp.id]!.x = 11.0;
    const pgActTouch = extractUnitCombatActions(pgSt, ruleset, pgSolo.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_puntgun")!;
    assert.equal(pgActTouch.puntGunOverchargeEligible, true);
    const execOc = executeCombatSubAttack({
      state: pgSt,
      ruleset,
      attackerId: pgSolo.id,
      action: pgActTouch,
      targetUnitId: enemy.id,
      toggles: { usePuntGunOvercharge: true },
      manualActionDice: [5, 5],
      perTargetDecisions: { [enemy.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(execOc.legal, true);
    assert.ok(execOc.blastOutcome, "Overcharged Punt Gun resolves as BLAST 3\"");
    assert.equal(execOc.unitDeltas.find((d) => d.unitId === pgSolo.id)?.markerDeltas.blood, 1);
    assert.match(execOc.endsAttackerActivationReason ?? "", /Overcharge/i);
  });

  it("3. Cavalcade of the Tenth Plague & War Pilgrimage of Saint Methodius", () => {
    // 3A. Cavalcade of the Tenth Plague: Favour of the Lord (excludes Mercenary!), Day of His Wrath, Hyssop Weave, Sacrificial Lamb
    const tpProphet = makeUnit({
      id: "tpw",
      code: "TPW",
      side: "south",
      modelId: "md_warprophet_tenthplague",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
    });
    const hyssopNun = makeUnit({
      id: "hyn",
      code: "HYN",
      side: "south",
      modelId: "md_stigmaticnun",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
      equipmentIds: ["eq_hyssopweave"],
    });
    const lambPilgrim = makeUnit({
      id: "slp",
      code: "SLP",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
      equipmentIds: ["eq_sacrificiallamb"],
    });
    const merc = makeUnit({
      id: "m_obs",
      code: "OBS",
      side: "south",
      modelId: "md_observer",
      factionId: PILGRIM_FACTION_IDS.tenthPlague,
    });
    const armouredFoe = makeUnit({
      id: "af1",
      code: "AF1",
      side: "north",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
    });

    let tpSt = makeMatch(
      PILGRIM_FACTION_IDS.tenthPlague,
      [
        { profile: tpProphet, x: 10, y: 10 },
        { profile: hyssopNun, x: 13, y: 10 },
        { profile: lambPilgrim, x: 16, y: 10 },
        { profile: merc, x: 19, y: 10 },
      ],
      "fc_hereticlegion",
      [{ profile: armouredFoe, x: 10, y: 12.2 }]
    );

    // Favour of the Lord prefers Hyssop Weave carrier and excludes Mercenary
    const appliedTicks = applyCourtStartOfTurnTicksToDraft(tpSt, ruleset);
    assert.equal(appliedTicks, 1);
    assert.equal(tpSt.units[hyssopNun.id]!.markers.blessing, 1, "Favour of the Lord prefers Hyssop Weave carrier");
    assert.equal(tpSt.units[merc.id]!.markers.blessing ?? 0, 0, "Favour of the Lord must exclude MERCENARY");

    // Mercenary-only Tenth Plague side gets 0 Favour of the Lord ticks
    const mercOnlySt = makeMatch(
      PILGRIM_FACTION_IDS.tenthPlague,
      [{ profile: merc, x: 10, y: 10 }],
      "fc_hereticlegion",
      [{ profile: armouredFoe, x: 25, y: 25 }]
    );
    assert.equal(applyCourtStartOfTurnTicksToDraft(mercOnlySt, ruleset), 0, "MERCENARY never receives Favour of the Lord");

    // Tenth Plague War Prophet has Day of His Wrath (NOT Laying on of Hands)
    const tpActions = extractUnitSpecialActions(tpSt, ruleset, tpProphet.id);
    assert.ok(tpActions.some((a) => a.actionId === "day_of_his_wrath"));
    assert.equal(tpActions.some((a) => a.actionId === "laying_on_of_hands"), false);

    // Hyssop Weave Purifying Rite transfers 1 Blessing (no roll)
    tpSt = applyMatchAction(tpSt, { type: "start_activation", side: "south", unitId: hyssopNun.id }, ruleset).state;
    const prRes = applyMatchAction(
      tpSt,
      { type: "unit_special_action", side: "south", unitId: hyssopNun.id, actionId: "purifying_rite", targetUnitId: lambPilgrim.id },
      ruleset
    );
    assert.equal(prRes.ok, true);
    assert.equal(prRes.state.units[hyssopNun.id]!.markers.blessing ?? 0, 0);
    assert.equal(prRes.state.units[lambPilgrim.id]!.markers.blessing, 1);

    // Day of His Wrath IGNORE ARMOUR hits Anointed (-2 non-IMPERVIOUS ignored -> 0 flat!)
    tpSt = applyMatchAction(prRes.state, { type: "end_activation", side: "south", unitId: hyssopNun.id }, ruleset).state;
    tpSt = applyMatchAction(tpSt, { type: "start_activation", side: "south", unitId: tpProphet.id }, ruleset).state;
    const dowRes = applyMatchAction(
      tpSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: tpProphet.id,
        actionId: "day_of_his_wrath",
        targetUnitId: armouredFoe.id,
        manualActionDice: [4, 4],
        manualInjuryDice: [5, 4], // 9 with IGNORE ARMOUR -> OoA (vs 7 Down if -2 armour applied!)
      },
      ruleset
    );
    assert.equal(dowRes.ok, true);
    assert.equal(dowRes.state.units[armouredFoe.id]!.flags.includes("ooa"), true, "Day of His Wrath IGNORE ARMOUR ignores -2 Reinforced Armour");

    // Sacrificial Lamb ignores first 1 Blood Marker & sets sacrificial_lamb_spent
    assert.equal(unitHasActiveSacrificialLamb(lambPilgrim, tpSt.units[lambPilgrim.id], cat), true);
    const enemyShooter = makeUnit({
      id: "es1",
      code: "ES1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const lambSt = makeMatch(
      PILGRIM_FACTION_IDS.tenthPlague,
      [{ profile: lambPilgrim, x: 10, y: 10 }],
      "fc_hereticlegion",
      [{ profile: enemyShooter, x: 10, y: 18 }]
    );
    const rifleAct = extractUnitCombatActions(lambSt, ruleset, enemyShooter.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const lambHit = executeCombatSubAttack({
      state: lambSt,
      ruleset,
      attackerId: enemyShooter.id,
      action: rifleAct,
      targetUnitId: lambPilgrim.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [lambPilgrim.id]: { manualInjuryDice: [3, 2] } }, // Minor Hit -> 1 Blood
    });
    const lambDelta = lambHit.unitDeltas.find((d) => d.unitId === lambPilgrim.id)!;
    assert.equal(lambDelta.markerDeltas.blood ?? 0, 0, "Sacrificial Lamb ignores first 1 Blood Marker");
    assert.ok(lambDelta.addFlags.includes("sacrificial_lamb_spent"));

    // 3B. War Pilgrimage of Saint Methodius
    const asAuto = makeUnit({
      id: "as_auto",
      code: "ASA",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_autocannon", "eq_pistonlegs", "eq_wrathfulcherubface"],
    });
    const asMortar = makeUnit({
      id: "as_mor",
      code: "ASM",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_trenchmortar", "eq_grandanchorite", "eq_holydieselengine"],
    });
    const asGas = makeUnit({
      id: "as_gas",
      code: "ASG",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_gascenser"],
    });
    const downSmall = makeUnit({
      id: "ds1",
      code: "DS1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const cherubVictim = makeUnit({
      id: "cv1",
      code: "CV1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const nearMortarEnemy = makeUnit({
      id: "nme",
      code: "NME",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const farMortarEnemy = makeUnit({
      id: "fme",
      code: "FME",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    let mSt = makeMatch(
      PILGRIM_FACTION_IDS.saintMethodius,
      [
        { profile: asAuto, x: 10, y: 10 },
        { profile: asMortar, x: 20, y: 10 },
        { profile: asGas, x: 28, y: 10 },
      ],
      "fc_hereticlegion",
      [
        { profile: downSmall, x: 10, y: 12.1, flags: ["down"] },
        { profile: cherubVictim, x: 12.1, y: 10 },
        { profile: nearMortarEnemy, x: 20, y: 14.5 }, // unengaged, < 6" from AS_MOR for High Trajectory!
        { profile: farMortarEnemy, x: 24, y: 24 }, // > 6" and not occluded behind nearMortarEnemy
      ]
    );

    // Autocannon Full Auto -> 5 shots, RISKY, RELOAD
    const autoAct = extractUnitCombatActions(mSt, ruleset, asAuto.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_autocannon")!;
    const fullAutoPrev = buildCombatPreviewContext({
      state: mSt,
      ruleset,
      attackerId: asAuto.id,
      action: autoAct,
      targetUnitId: farMortarEnemy.id,
      toggles: { useAutocannonFullAuto: true },
    })!;
    assert.equal(fullAutoPrev.isRisky, true);
    const fullAutoExec = executeCombatSubAttack({
      state: mSt,
      ruleset,
      attackerId: asAuto.id,
      action: autoAct,
      targetUnitId: farMortarEnemy.id,
      toggles: { useAutocannonFullAuto: true },
      manualActionDice: [4, 4],
      perTargetDecisions: { [farMortarEnemy.id]: { manualInjuryDice: [2, 2] } },
    });
    assert.equal(fullAutoExec.subAttackTotal, 5);

    // Trench Mortar High Trajectory blocks < 6" in BOTH combatPreview AND MoveLoS preview!
    const mortarAct = extractUnitCombatActions(mSt, ruleset, asMortar.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_trenchmortar")!;
    const mortarTooClose = buildCombatPreviewContext({
      state: mSt,
      ruleset,
      attackerId: asMortar.id,
      action: mortarAct,
      targetUnitId: nearMortarEnemy.id,
    })!;
    assert.equal(mortarTooClose.legality.legal, false);
    assert.match(mortarTooClose.legality.reason ?? "", /High Trajectory/i);

    const mortarMoveLos = computeMoveLoSSightlines({
      state: mSt,
      ruleset,
      unitId: asMortar.id,
      originPos: { x: 20, y: 10, z: 0, rot: 0 },
      originStage: "parked_ghost",
    })!;
    assert.equal(
      mortarMoveLos.targets.some((t) => t.targetUnitId === nearMortarEnemy.id),
      false,
      "MoveLoS must exclude <6\" Trench Mortar deadzone targets"
    );
    assert.equal(
      mortarMoveLos.targets.some((t) => t.targetUnitId === farMortarEnemy.id),
      true,
      "MoveLoS must include >=6\" Trench Mortar targets"
    );

    // Grand Anchorite allows Move/Charge while engaged & Holy Diesel Engine adds +2D Dash and +1 Blood
    mSt.units[nearMortarEnemy.id]!.y = 12.1; // now engaged within 1" of AS_MOR
    mSt = applyMatchAction(mSt, { type: "start_activation", side: "south", unitId: asMortar.id }, ruleset).state;
    const grandEcon = evaluateActivationEconomy(mSt, ruleset, asMortar.id)!;
    assert.equal(grandEcon.moveStatus.enabled, true, "Grand Anchorite may Move even when starting within 1\" of enemy");
    assert.equal(grandEcon.chargeStatus.enabled, true, "Grand Anchorite may Charge even when starting within 1\" of enemy");
    const dieselDash = applyMatchAction(
      mSt,
      { type: "attempt_dash", side: "south", unitId: asMortar.id, useHolyDieselBoost: true },
      ruleset
    );
    assert.equal(dieselDash.ok, true);
    assert.equal(dieselDash.state.units[asMortar.id]!.markers.blood, 1, "Holy Diesel Engine places 1 Blood on Dash");

    // Gas Censer Cloud of Gas hits all other models within 6" regardless of LoS, no Success Roll, RELOAD
    mSt.units[farMortarEnemy.id]!.x = 31;
    mSt.units[farMortarEnemy.id]!.y = 10; // within 6" of AS_GAS at (28, 10)
    const gasAct = extractUnitCombatActions(mSt, ruleset, asGas.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_gascenser")!;
    const gasExec = executeCombatSubAttack({
      state: mSt,
      ruleset,
      attackerId: asGas.id,
      action: gasAct,
      perTargetDecisions: { [farMortarEnemy.id]: { manualInjuryDice: [2, 2] } },
    });
    assert.equal(gasExec.legal, true);
    assert.equal(gasExec.actionRoll?.outcome, "NO_ROLL");
    assert.ok(gasExec.targetInjuries.some((ti) => ti.targetProfile.id === farMortarEnemy.id));
    assert.match(gasExec.endsAttackerActivationReason ?? "", /RELOAD/i);

    // Piston Legs Grind to Dust vs Down <= 32mm enemy within 1" (distinct from Fight)
    let gSt = applyMatchAction(mSt, { type: "end_activation", side: "south", unitId: asMortar.id }, ruleset).state;
    gSt = applyMatchAction(gSt, { type: "start_activation", side: "south", unitId: asAuto.id }, ruleset).state;
    const grindRes = applyMatchAction(
      gSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: asAuto.id,
        actionId: "grind_to_dust",
        targetUnitId: downSmall.id,
        manualActionDice: [4, 4, 4, 4],
        manualInjuryDice: [5, 5, 5],
      },
      ruleset
    );
    assert.equal(grindRes.ok, true);
    assert.equal(grindRes.state.activeActivation?.fightUsed, false, "Grind to Dust is distinct from Fight");
    assert.equal(grindRes.state.units[downSmall.id]!.flags.includes("ooa"), true);

    // Wrathful Cherub Face: non-FEAR enemy starting <=1" has Dash blocked & End Activation gated until Retreat
    let chSt = applyMatchAction(grindRes.state, { type: "end_activation", side: "south", unitId: asAuto.id }, ruleset).state;
    chSt = applyMatchAction(chSt, { type: "start_activation", side: "north", unitId: cherubVictim.id }, ruleset).state;
    const chEcon = evaluateActivationEconomy(chSt, ruleset, cherubVictim.id)!;
    assert.equal(chEcon.dashStatus.enabled, false, "Wrathful Cherub Face blocks Risky Dash while <=1\"");
    assert.equal(chEcon.cherubMustRetreatPending, true);
    const earlyEnd = applyMatchAction(chSt, { type: "end_activation", side: "north", unitId: cherubVictim.id }, ruleset);
    assert.equal(earlyEnd.ok, false, "Wrathful Cherub Face gates End Activation until Retreat is taken");
  });

  it("4. Sacred Affliction, Knights of Saint Lazarus & Blessed Flock (+ Mercenary Exclusions & MoveLoS Parity)", () => {
    const bm = makeUnit({
      id: "bm1",
      code: "BM1",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_flail", "eq_blessedmillstone"],
    });
    const wog = makeUnit({
      id: "wog1",
      code: "WOG",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      upgradeIds: ["ab_wrathofgod"],
      equipmentIds: ["eq_antitankhammer", "eq_flail", "eq_penitentsphylactery"],
    });
    const bellsProphet = makeUnit({
      id: "lp1",
      code: "LP1",
      side: "south",
      modelId: "md_lazaristprophet",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_bellsofwarding", "eq_holyiconarmour"],
    });
    const raggedNun = makeUnit({
      id: "rn1",
      code: "RN1",
      side: "south",
      modelId: "md_stigmaticnun_processionofthesacredaffliction",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_sword", "eq_raggedvestments"],
    });
    const saMerc = makeUnit({
      id: "sa_merc",
      code: "SM1",
      side: "south",
      modelId: "md_observer",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
    });
    const downHeretic = makeUnit({
      id: "dh1",
      code: "DH1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    const saSt = makeMatch(
      PILGRIM_FACTION_IDS.sacredAffliction,
      [
        { profile: bm, x: 10, y: 10 },
        { profile: wog, x: 13, y: 10 },
        { profile: bellsProphet, x: 16, y: 10, markers: { infection: 3 } },
        { profile: raggedNun, x: 18, y: 10 },
        { profile: saMerc, x: 10, y: 13 },
      ],
      "fc_hereticlegion",
      [{ profile: downHeretic, x: 10, y: 11.4, flags: ["down"] }]
    );

    // 4A. Blessed Millstone: 5" Move + +2 extra InjD vs Down -> Melee OoA kill -> 7" Move & normal +1 InjD
    assert.equal(computeStandardMoveAllowance(bm, false, false, cat, saSt, ruleset), 5);
    assert.equal(computeDashMoveAllowance(bm, ruleset, false, PILGRIM_FACTION_IDS.sacredAffliction, false, saSt), 5);
    const bmFlail = extractUnitCombatActions(saSt, ruleset, bm.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_flail"
    )!;
    const bmPrev = buildCombatPreviewContext({
      state: saSt,
      ruleset,
      attackerId: bm.id,
      action: bmFlail,
      targetUnitId: downHeretic.id,
    })!;
    assert.ok(
      bmPrev.targetDefense!.injuryModifiers.some(
        (m) => /Weighted with Sin/i.test(m.label) && m.value === 2
      ),
      "Weighted Blessed Millstone grants +2 extra InjD vs Down"
    );

    // Mercenary in Sacred Affliction does NOT get Punishing Millstones!
    const mercMelee = extractUnitCombatActions(saSt, ruleset, saMerc.id, { ignoreActivationLocks: true }).find(
      (a) => a.isMeleeAttack
    )!;
    const mercPrev = buildCombatPreviewContext({
      state: saSt,
      ruleset,
      attackerId: saMerc.id,
      action: mercMelee,
      targetUnitId: downHeretic.id,
    })!;
    assert.equal(
      mercPrev.targetDefense!.injuryModifiers.some((m) => /Millstones/i.test(m.label)),
      false,
      "MERCENARY must be excluded from Punishing Millstones"
    );

    // Millstone melee OoA kill sets millstone_freed -> Move jumps 5" -> 7" (including Threat reach parity!)
    const bmKill = executeCombatSubAttack({
      state: saSt,
      ruleset,
      attackerId: bm.id,
      action: bmFlail,
      targetUnitId: downHeretic.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [downHeretic.id]: { manualInjuryDice: [6, 6, 6, 6, 6] } },
    });
    assert.ok(bmKill.unitDeltas.find((d) => d.unitId === bm.id)?.addFlags.includes("millstone_freed"));
    const preReach = computeUnitMaxThreatReachInches(bm, saSt.units[bm.id]!, ruleset, saSt);
    assert.equal(preReach, 12, "Blessed Millstone pre-kill 5\" Move -> 5+6+1 = 12\" max threat reach");
    saSt.units[bm.id]!.flags.push("millstone_freed");
    assert.equal(computeStandardMoveAllowance(bm, false, false, cat, saSt, ruleset), 7);
    assert.equal(computeDashMoveAllowance(bm, ruleset, false, PILGRIM_FACTION_IDS.sacredAffliction, false, saSt), 7);
    const postReach = computeUnitMaxThreatReachInches(bm, saSt.units[bm.id]!, ruleset, saSt);
    assert.equal(postReach, 13, "Blessed Millstone unburdened 7\" Move -> min(12,7+6)+1 = 13\" max threat reach");

    // 4B. Wrath of God blocks Anti-Tank Hammer self-Blood + Penitent's Phylactery places +1 Blood even on No Effect vs HERETIC
    saSt.units[downHeretic.id]!.x = 13;
    saSt.units[downHeretic.id]!.y = 11.4;
    saSt.units[downHeretic.id]!.flags = [];
    const athAct = extractUnitCombatActions(saSt, ruleset, wog.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_antitankhammer"
    )!;
    const athExec = executeCombatSubAttack({
      state: saSt,
      ruleset,
      attackerId: wog.id,
      action: athAct,
      targetUnitId: downHeretic.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [downHeretic.id]: { manualInjuryDice: [1, 1, 1] } }, // No Effect
    });
    assert.equal(
      athExec.unitDeltas.find((d) => d.unitId === wog.id)?.markerDeltas.blood ?? 0,
      0,
      "Wrath of God prevents Anti-Tank Hammer Dangerous Blood Marker on attacker"
    );
    assert.equal(
      athExec.unitDeltas.find((d) => d.unitId === downHeretic.id)?.markerDeltas.blood,
      2,
      "Anti-Tank Hammer Minor Hit (1) + Penitent's Phylactery (+1 vs HERETIC) = 2 Blood"
    );
    // Test true NO_EFFECT (total <= 1 via Reinforced Armour -2) + Penitent's Phylactery -> still places +1 Blood!
    downHeretic.armour = -2;
    if (downHeretic.stats) downHeretic.stats.armour = -2;
    downHeretic.loadout!.equipment.push({
      id: "eq_reinforcedarmour",
      name: "Reinforced Armour",
      count: 1,
    });
    const flailAct = extractUnitCombatActions(saSt, ruleset, wog.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_flail"
    )!;
    const flailExec = executeCombatSubAttack({
      state: saSt,
      ruleset,
      attackerId: wog.id,
      action: flailAct,
      targetUnitId: downHeretic.id,
      manualActionDice: [4, 4, 1],
      perTargetDecisions: { [downHeretic.id]: { manualInjuryDice: [1, 1] } }, // 1+1-2 = 0 -> NO_EFFECT
    });
    assert.equal(flailExec.targetInjuries[0]?.injury.finalOutcome, "NO_EFFECT");
    assert.equal(
      flailExec.unitDeltas.find((d) => d.unitId === downHeretic.id)?.markerDeltas.blood,
      1,
      "Penitent's Phylactery places +1 extra Blood on HERETIC even on true NO_EFFECT"
    );
    downHeretic.loadout!.equipment.pop();
    downHeretic.armour = 0;
    if (downHeretic.stats) downHeretic.stats.armour = 0;

    // 4C. Bells of Warding (+1D Dash <=4", non-stacking with Musical Instrument) & Ragged Vestments (+1D Climb/Dash, disabled with Shield)
    const nunDash = computeDashRollModifiers(saSt, ruleset, raggedNun.id);
    assert.equal(nunDash.diceMod, 3, "Agile (+1D) + Bells of Warding (+1D) + Ragged Vestments (+1D) = +3D");
    const nunClimb = evaluateUnitStuntModifiers(saSt, ruleset, raggedNun.id, "sheer_climb");
    assert.equal(nunClimb.diceMod, 2, "Agile (+1D) + Ragged Vestments (+1D) = +2D Climb");

    // Adding Musical Instrument alongside Bells of Warding must NOT stack!
    bellsProphet.loadout!.equipment.push({ id: "eq_musicalinstrument", name: "Musical Instrument", count: 1 });
    const nunDashWithInst = computeDashRollModifiers(saSt, ruleset, raggedNun.id);
    assert.equal(nunDashWithInst.diceMod, 3, "Bells of Warding does NOT stack with Musical Instrument");
    bellsProphet.loadout!.equipment.pop();

    // Equipping a Shield disables Ragged Vestments (+1D Dash/Climb lost -> +2D Dash, +1D Climb)
    raggedNun.loadout!.equipment.push({ id: "eq_trenchshield", name: "Trench Shield", count: 1 });
    assert.equal(computeDashRollModifiers(saSt, ruleset, raggedNun.id).diceMod, 2, "Shield disables Ragged Vestments Dash bonus");
    assert.equal(evaluateUnitStuntModifiers(saSt, ruleset, raggedNun.id, "sheer_climb").diceMod, 1, "Shield disables Ragged Vestments Climb bonus");
    raggedNun.loadout!.equipment.pop();

    // IMPERVIOUS (Holy Icon Armour) preserves -1 Armour even against IGNORE ARMOUR
    const amrEnemy = makeUnit({
      id: "amr_e",
      code: "AMR",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_antimaterielrifle"],
    });
    const impSt = makeMatch(
      PILGRIM_FACTION_IDS.sacredAffliction,
      [{ profile: bellsProphet, x: 10, y: 10 }],
      "fc_hereticlegion",
      [{ profile: amrEnemy, x: 10, y: 20 }]
    );
    const amrAct = extractUnitCombatActions(impSt, ruleset, amrEnemy.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_antimaterielrifle"
    )!;
    const impPrev = buildCombatPreviewContext({
      state: impSt,
      ruleset,
      attackerId: amrEnemy.id,
      action: amrAct,
      targetUnitId: bellsProphet.id,
    })!;
    assert.equal(
      impPrev.targetDefense!.armourSplit.imperviousArmourMod,
      -1,
      "Holy Icon Armour contributes -1 IMPERVIOUS Armour"
    );
    assert.equal(
      impPrev.targetDefense!.netInjuryOnNormal.survivingArmourMod,
      -1,
      "IMPERVIOUS (Holy Icon Armour) preserves -1 Armour against IGNORE ARMOUR"
    );

    // RightSidebar inherited warband rules surface Pilgrim variant rules & exclude MERCENARY
    const saRules = resolveUnitInheritedWarbandRules(saSt, cat, bm);
    assert.ok(
      saRules.some((r) => /Punishing Millstones/i.test(r.name)),
      "RightSidebar surfaces Punishing Millstones on Sacred Affliction model"
    );
    const mercRules = resolveUnitInheritedWarbandRules(saSt, cat, saMerc);
    assert.equal(
      mercRules.some((r) => /Punishing Millstones/i.test(r.name)),
      false,
      "RightSidebar excludes MERCENARY from Punishing Millstones"
    );

    // 4D. Gift of the Sacrament removes 3 Infection on Crit (note: Activation start ticks Infection 3 -> 4, Crit removes 3 -> 1)
    let sacSt = applyMatchAction(saSt, { type: "start_activation", side: "south", unitId: bellsProphet.id }, ruleset).state;
    const infBefore = sacSt.units[bellsProphet.id]!.markers.infection ?? 0;
    const sacRes = applyMatchAction(
      sacSt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: bellsProphet.id,
        actionId: "gift_of_the_sacrament",
        targetUnitId: bellsProphet.id,
        sacramentMode: "infection",
        manualActionDice: [6, 6],
      },
      ruleset
    );
    assert.equal(sacRes.ok, true);
    assert.equal(
      sacRes.state.units[bellsProphet.id]!.markers.infection ?? 0,
      Math.max(0, infBefore - 3),
      "Gift of the Sacrament Crit removes 3 Infection Markers"
    );

    // 4E. Knights of Saint Lazarus: Sacred Code blocks Retreat (Mercenary exempt!) & Knightly Code ELITE kill -> +1 Blessing
    const lk = makeUnit({
      id: "lk1",
      code: "LK1",
      side: "south",
      modelId: "md_leperknight",
      factionId: PILGRIM_FACTION_IDS.saintLazarus,
      equipmentIds: ["eq_greatsword", "eq_raggedvestments"],
    });
    const lazMerc = makeUnit({
      id: "lm1",
      code: "LM1",
      side: "south",
      modelId: "md_observer",
      factionId: PILGRIM_FACTION_IDS.saintLazarus,
    });
    const eliteFoe = makeUnit({
      id: "ef1",
      code: "EF1",
      side: "north",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
    });
    let lazSt = makeMatch(
      PILGRIM_FACTION_IDS.saintLazarus,
      [
        { profile: lk, x: 10, y: 10 },
        { profile: lazMerc, x: 13, y: 10 },
      ],
      "fc_hereticlegion",
      [{ profile: eliteFoe, x: 10, y: 11.4, flags: ["tough_spent"] }]
    );
    lazSt = applyMatchAction(lazSt, { type: "start_activation", side: "south", unitId: lk.id }, ruleset).state;
    const lkRetreatBlock = getVoluntaryRetreatBlockReason(
      lazSt,
      ruleset,
      lk,
      lazSt.activeActivation!,
      [{ unitId: eliteFoe.id, code: eliteFoe.code, name: eliteFoe.name, gapInches: 0.2 }]
    );
    assert.match(lkRetreatBlock ?? "", /Sacred Code/i);

    const mercRetreatBlock = getVoluntaryRetreatBlockReason(
      lazSt,
      ruleset,
      lazMerc,
      lazSt.activeActivation!,
      [{ unitId: eliteFoe.id, code: eliteFoe.code, name: eliteFoe.name, gapInches: 0.2 }]
    );
    assert.equal(mercRetreatBlock, null, "MERCENARY in Saint Lazarus is NOT blocked from Retreat by Sacred Code");

    const gsAct = extractUnitCombatActions(lazSt, ruleset, lk.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_greatsword"
    )!;
    const lkKill = executeCombatSubAttack({
      state: lazSt,
      ruleset,
      attackerId: lk.id,
      action: gsAct,
      targetUnitId: eliteFoe.id,
      manualActionDice: [4, 4, 1, 1],
      perTargetDecisions: { [eliteFoe.id]: { manualInjuryDice: [6, 6, 6] } },
    });
    assert.equal(
      lkKill.unitDeltas.find((d) => d.unitId === lk.id)?.markerDeltas.blessing,
      1,
      "Knightly Code grants +1 Blessing when Leper-Knight slays an ELITE enemy"
    );

    // Non-ELITE kill removes 1 Blood Marker from self or ally within 3"
    const nonEliteFoe = makeUnit({
      id: "nef1",
      code: "NEF",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const lazSt2 = makeMatch(
      PILGRIM_FACTION_IDS.saintLazarus,
      [{ profile: lk, x: 10, y: 10, markers: { blood: 2 } }],
      "fc_hereticlegion",
      [{ profile: nonEliteFoe, x: 10, y: 11.4 }]
    );
    const gsAct2 = extractUnitCombatActions(lazSt2, ruleset, lk.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_greatsword"
    )!;
    const lkNonEliteKill = executeCombatSubAttack({
      state: lazSt2,
      ruleset,
      attackerId: lk.id,
      action: gsAct2,
      targetUnitId: nonEliteFoe.id,
      manualActionDice: [4, 4, 1, 1],
      perTargetDecisions: { [nonEliteFoe.id]: { manualInjuryDice: [6, 6, 6] } },
    });
    assert.equal(
      lkNonEliteKill.unitDeltas.find((d) => d.unitId === lk.id)?.markerDeltas.blood,
      -1,
      "Knightly Code removes 1 Blood Marker on non-ELITE melee kill"
    );

    // 4F. Procession of the Blessed Flock: Guidance >6" makes all Success Rolls Risky & latches for Activation
    const bfComm = makeUnit({
      id: "bfc",
      code: "BFC",
      side: "south",
      modelId: "md_lazaristcommunicant",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
      equipmentIds: ["eq_greatsword"],
    });
    const bfCast = makeUnit({
      id: "bfca",
      code: "BFCA",
      side: "south",
      modelId: "md_lazaristcastigator",
      factionId: PILGRIM_FACTION_IDS.blessedFlock,
    });
    let bfSt = makeMatch(
      PILGRIM_FACTION_IDS.blessedFlock,
      [
        { profile: bfComm, x: 10, y: 10 },
        { profile: bfCast, x: 25, y: 10 }, // > 6" away
      ],
      "fc_hereticlegion",
      [{ profile: eliteFoe, x: 10, y: 11.6 }]
    );
    bfSt = applyMatchAction(bfSt, { type: "start_activation", side: "south", unitId: bfComm.id }, ruleset).state;
    const bfEcon = evaluateActivationEconomy(bfSt, ruleset, bfComm.id)!;
    assert.equal(bfEcon.isRollForcedRisky, true);
    assert.equal(bfEcon.riskyReason, 'Guidance >6"');
  });

  it("5. Co-located 3-Set Allowlists, Strict v0.1 Honesty, One-Way Leaf Imports & Conditional 12-Warband Sweep", () => {
    // 5A. Verify all 3 allowlists are aggregated into trenchCompanion.ts
    for (const id of PILGRIM_SCRIPTED_IDS) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `Missing scripted ID ${id}`);
    }
    for (const id of PILGRIM_BAKED_IDS) {
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `Missing baked ID ${id}`);
    }
    for (const id of PILGRIM_CAMPAIGN_IDS) {
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `Missing campaign ID ${id}`);
    }

    // 5B. Strict All-or-Nothing Honesty: remaining deferred Pilgrim rules MUST stay honestly badged ⚠ v0.1!
    // (ab_bodyguard & eq_blessedicon promoted in M8B.1; ab_whipofgod, ab_loudspeakers, ab_awaited,
    // eq_martyrdomdevice, eq_minenhelm, eq_writofabsolution, eq_wrathfulcherubface promoted in M8B.2)
    for (const promoted of [
      "ab_bodyguard",
      "eq_blessedicon",
      "ab_whipofgod",
      "ab_loudspeakers",
      "ab_awaited",
      "eq_martyrdomdevice",
      "eq_minenhelm",
      "eq_writofabsolution",
      "eq_wrathfulcherubface",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(promoted), true, `${promoted} promoted by M8B.2`);
    }
    const honestV01 = [
      "ab_brokenonthewheel",
      "eq_fieldshrine",
      "eq_armouredsanctum",
      "eq_hornofjoshua",
    ];
    for (const id of honestV01) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), false, `${id} must NOT be in FULLY_SCRIPTED_IN_MATCH_IDS`);
      assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), false, `${id} must NOT be in PURE_STAT_OR_KEYWORD_BAKED_IDS`);
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), false, `${id} must NOT be in CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }

    const notices = classifyUnitUnscriptedNotices({
      factionId: PILGRIM_FACTION_IDS.base,
      loadout: {
        equipment: [
          { id: "eq_martyrdomdevice", name: "Martyrdom Device" },
          { id: "eq_blessedicon", name: "Blessed Icon" },
        ],
        abilities: [
          { id: "ab_brokenonthewheel", name: "Broken on the Wheel" },
          { id: "ab_whipofgod", name: "Whip of God" },
          { id: "ab_bodyguard", name: "Bodyguard" },
          { id: "ab_loudspeakers", name: "Loudspeakers" },
        ],
      },
    });
    assert.equal(notices.length, 1, "Only remaining deferred Pilgrim rule (Broken on the Wheel) must surface honest ⚠ v0.1 notice post-M8B.2");

    // 5C. One-way import invariant on trenchPilgrimsPassives.ts
    const leafSrc = fs.readFileSync(
      path.resolve("src/rulesets/v1_0/factions/trenchPilgrimsPassives.ts"),
      "utf8"
    );
    const forbiddenImports = [
      "combatRules",
      "activationRules",
      "specialActions",
      "moveLosRules",
      "stuntRules",
      "matchActions",
      "courtPassives",
      "blackGrailPassives",
      "ironSultanatePassives",
      "newAntiochPassives",
      "hereticLegionPassives",
    ];
    for (const forbidden of forbiddenImports) {
      assert.equal(
        new RegExp(`from\\s+["'][^"']*${forbidden}["']`).test(leafSrc),
        false,
        `trenchPilgrimsPassives.ts must never import ${forbidden}`
      );
    }

    // 5D. Skip-safe conditional 12-warband notice sweep when local campaign fixtures exist
    const campDir = path.resolve("tests/fixtures/campaign");
    if (fs.existsSync(campDir)) {
      const files = fs
        .readdirSync(campDir)
        .filter((f) => f.endsWith(".json"))
        .sort();
      let totalNotices = 0;
      let wb03Notices = -1;
      for (const f of files) {
        const raw = fs
          .readFileSync(path.join(campDir, f), "utf8")
          .replace(/^\uFEFF/, "");
        const parsed = parseTrenchCompanionWarband(raw, ruleset);
        const models = parsed.warband?.models ?? [];
        const cnt = models.reduce(
          (acc, m) =>
            acc +
            (m.unscriptedNotices ?? []).filter((n) => !n.isBookkeepingOnly)
              .length,
          0
        );
        totalNotices += cnt;
        if (f === "warband_03.json") wb03Notices = cnt;
      }
      assert.ok(
        totalNotices < 175,
        `Expected 12-warband notices to drop strictly below 175 (got ${totalNotices})`
      );
      if (wb03Notices >= 0) {
        assert.equal(
          wb03Notices,
          0,
          `warband_03.json (Pilgrims) should drop from 7 -> 0 (ab_loudspeakers now scripted in M8B.2), got ${wb03Notices}`
        );
      }
      console.log(
        `[M5G Campaign Sweep] Total ⚠ v0.1 notices: 175 -> ${totalNotices} | Saints sarvesa (03): 7 -> ${wb03Notices}`
      );
    }
  });

  it("6. Deliverable 3: ?bench=trench_pilgrims_5g Proving Ground validation, blockingZ: -2.0 geometry & matchFuzzer completion", () => {
    const bench = getProvingGroundBench("trench_pilgrims_5g");
    assert.ok(bench, "trench_pilgrims_5g must be registered in PROVING_GROUND_BENCHES");

    const state = bench!.buildState();
    assert.equal(state.matchConfig?.provingGround, true);

    // Sunken trench MUST use blockingZ: -2.0 (never 0)
    const sunkenTrench = state.terrain.find((t) => t.tags.includes("trench"));
    assert.ok(sunkenTrench, "Expected a sunken trench on trench_pilgrims_5g");
    assert.equal(sunkenTrench!.blockingZ, -2.0);

    const allProfiles = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];
    assert.equal(allProfiles.length, 25, "Expected 16 South + 9 North units on trench_pilgrims_5g");

    const CAMPAIGN_GLORY_ALLOWED = new Set(["eq_trenchantgalero", "eq_holygrenade"]);
    for (const p of allProfiles) {
      assert.ok(state.units[p.id], `Unit [${p.code}] must be deployed`);
      const fac = p.factionId ?? state.rosters[p.side].faction ?? null;
      const report = validateUnitLoadout({
        state,
        catalog: cat,
        factionId: fac,
        profile: p,
        sandboxOverride: false,
      });
      assert.equal(
        report.violations.length,
        0,
        `[${p.code}] loadout violations: ${report.violations.join("; ")}`
      );
      if (fac) {
        const arm = new Set(
          resolveMergedFactionArmouryEntries(cat, fac).map((a) =>
            a.itemId.toLowerCase()
          )
        );
        const innate = new Set(
          (cat.models[p.modelId ?? ""]?.innateEquipment ?? []).map((id) =>
            id.toLowerCase()
          )
        );
        for (const eqRef of p.loadout?.equipment ?? []) {
          const low = eqRef.id.toLowerCase();
          if (!innate.has(low) && !CAMPAIGN_GLORY_ALLOWED.has(low)) {
            assert.ok(arm.has(low), `[${p.code}] ${low} must be in ${fac} Armoury`);
          }
        }
      }
    }

    // 0 unit overlaps, 0 trench-rim straddles, 0 impassable wall overlaps
    const impassableTag = ruleset.movement.impassableTag || "impassable";
    for (let i = 0; i < allProfiles.length; i++) {
      const pA = allProfiles[i];
      const uA = state.units[pA.id]!;
      const hA = getEffectiveSilhouetteHeight(pA, uA, ruleset.statusFlags);
      const fpA = { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base };
      assert.equal(
        isFootprintCleanAgainstSunkenTrenches(
          fpA,
          uA.z,
          state.terrain,
          ruleset.movement.trenchTag
        ),
        true,
        `[${pA.code}] must not straddle a sunken trench rim`
      );
      for (const piece of state.terrain) {
        if (
          (piece.tags.includes(impassableTag) ||
            isNonStandableBarrierPiece(piece)) &&
          doesImpassableOrBarrierBlockAtZ(piece, uA.z, hA, impassableTag)
        ) {
          assert.equal(
            areBaseAndPolygonOverlapping2D(fpA, piece.points),
            false,
            `[${pA.code}] overlaps ${piece.label}`
          );
        }
      }
      for (let j = i + 1; j < allProfiles.length; j++) {
        const pB = allProfiles[j];
        const uB = state.units[pB.id]!;
        const hB = getEffectiveSilhouetteHeight(pB, uB, ruleset.statusFlags);
        if (uA.z < uB.z + hB - 1e-4 && uB.z < uA.z + hA - 1e-4) {
          assert.equal(
            areBasesOverlapping2D(fpA, {
              center: { x: uB.x, y: uB.y },
              rot: uB.rot,
              base: pB.base,
            }),
            false,
            `[${pA.code}] and [${pB.code}] must not overlap`
          );
        }
      }
    }

    // Station spot checks
    const byCode = (side: Side, code: string) =>
      state.rosters[side].profiles.find((p) => p.code === code)!;
    assert.equal(state.units[byCode("south", "WP").id]!.z, -2.0);
    assert.equal(state.units[byCode("south", "WP").id]!.markers.blessing, 1);
    assert.equal(state.units[byCode("south", "SN").id]!.z, 3.0);
    assert.deepEqual(byCode("south", "WOG").base, { kind: "round", mm: 32 });
    assert.equal(byCode("south", "BFC").keywords.includes("ELITE"), false);

    // Deterministic matchFuzzer smoke pass within Math.max(600, totalUnits * 45)
    const fuzzState = structuredClone(state);
    fuzzState.matchConfig!.provingGround = false;
    fuzzState.matchConfig!.controllers = { south: "ai", north: "ai" };
    const packetCap = Math.max(600, allProfiles.length * 45);
    let cur = fuzzState;
    let packets = 0;
    while (cur.scenarioState?.phase !== "game_over" && packets < packetCap) {
      const side: Side =
        getAwaitingSide(cur, ruleset, CLAIM_NO_MANS_LAND_SCENARIO) ??
        cur.activeSide;
      const dec = chooseNextMatchAction(cur, side, { ruleset });
      assert.ok(
        dec.packet,
        `Fuzzer stalled at packet ${packets} (phase=${cur.scenarioState?.phase}, turn=${cur.turn})`
      );
      const res = applyMatchAction(cur, dec.packet, ruleset);
      assert.equal(
        res.ok,
        true,
        `Fuzzer packet ${packets} (${dec.packet.type}) failed: ${
          res.ok ? "" : res.reason
        }`
      );
      cur = res.state;
      packets += 1;
    }
    assert.equal(
      cur.scenarioState?.phase,
      "game_over",
      `Expected trench_pilgrims_5g fuzzer to reach game_over within ${packetCap} packets (ran ${packets})`
    );
    console.log(
      `[M5G Proving Ground Fuzzer] trench_pilgrims_5g completed cleanly in ${packets}/${packetCap} packets (winner=${cur.scenarioState?.winner?.side ?? "draw"})`
    );
  });
});
