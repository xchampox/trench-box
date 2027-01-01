import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBlankMatchState } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
} from "../src/importers/trenchCompanion";
import {
  applyCourtStartOfTurnTicksToDraft,
  applyMatchAction,
  buildCombatPreviewContext,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeUnitDucatValuation,
  COURT_OTHER_SINS_CAMPAIGN_IDS,
  COURT_OTHER_SINS_SCRIPTED_IDS,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  evaluateStartOfActivationHooks,
  evaluateTargetWeregildStatus,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getBaseWeregildThreshold,
  getEligibleSinDonors,
  resolveCatalogEquipment,
  resolveEffectiveUnitKeywords,
  resolveUnitChargeBonusSpec,
  validateSinDeductions,
  validateUnitLoadout,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { renderSinDonorChipsHtml } from "../src/ui/sinDonorChips";

const ruleset = v1_0Ruleset;
const cat = ruleset.catalog;

function makeUnit(opts: {
  id: string;
  code: string;
  name?: string;
  side: Side;
  modelId?: string;
  factionId?: string;
  baseMm?: number;
  move?: number;
  fly?: boolean;
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  ducats?: number;
  glory?: number;
  keywords?: string[];
  equipmentIds?: string[];
  abilityIds?: string[];
  upgradeIds?: string[];
}): UnitProfile {
  const eqRefs = (opts.equipmentIds ?? []).map((id) => ({
    id,
    name: cat.equipment[id]?.name ?? id,
  }));
  const abRefs = (opts.abilityIds ?? []).map((id) => ({
    id,
    name: cat.abilities[id]?.name ?? id,
  }));
  const upRefs = (opts.upgradeIds ?? []).map((id) => ({
    id,
    name: cat.upgrades[id]?.name ?? id,
  }));
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? opts.code,
    unitType: opts.modelId ?? "custom",
    modelId: opts.modelId,
    factionId: opts.factionId,
    side: opts.side,
    base: { kind: "round", mm: opts.baseMm ?? 32 },
    silhouetteHeight: 1.5,
    move: opts.move ?? 6,
    fly: opts.fly ?? false,
    keywords: opts.keywords ?? [],
    auras: [],
    stats: {
      rangedDice: opts.rangedDice !== undefined ? opts.rangedDice : 0,
      meleeDice: opts.meleeDice !== undefined ? opts.meleeDice : 0,
      armour: opts.armour ?? 0,
      ...(opts.ducats !== undefined ? { costDucats: opts.ducats } : {}),
      ...(opts.glory !== undefined ? { costGlory: opts.glory } : {}),
    },
    ...(opts.ducats !== undefined ? { ducats: opts.ducats } : {}),
    ...(opts.glory !== undefined ? { glory: opts.glory } : {}),
    loadout: {
      equipment: eqRefs,
      abilities: abRefs,
      upgrades: upRefs,
      advancements: [],
      injuries: [],
      keywords: (opts.keywords ?? []).map((k) => ({ id: k, name: k })),
    },
  };
}

function makeBoard(opts: {
  turn?: number;
  southFaction?: string;
  northFaction?: string;
  provingGround?: boolean;
  phase?: "initiative" | "activation";
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>;
}): MatchState {
  const s = createBlankMatchState(ruleset);
  s.turn = opts.turn ?? 1;
  s.activeSide = "south";
  s.rosters.south.faction = opts.southFaction;
  s.rosters.north.faction = opts.northFaction;
  s.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 551,
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    provingGround: opts.provingGround ?? true,
  };
  s.scenarioState = {
    phase: opts.phase ?? "activation",
    startingMoraleCount: { south: 0, north: 0 },
    initiative: {
      turn: s.turn,
      standingCounts: { south: 0, north: 0 },
      rawWinnerSide: "south",
      winnerSide: "south",
      pendingStartOfTurnTasks: [],
      decisionMade: (opts.phase ?? "activation") === "activation",
      firstActivationSide: (opts.phase ?? "activation") === "activation" ? "south" : null,
    },
    sideFirstActivationTaken: { south: false, north: false },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  for (const entry of opts.units) {
    s.rosters[entry.profile.side].profiles.push(entry.profile);
    s.units[entry.profile.id] = {
      x: entry.x,
      y: entry.y,
      z: entry.z ?? 0,
      rot: 0,
      markers: { ...(entry.markers ?? {}) },
      flags: [...(entry.flags ?? [])],
    };
  }
  s.scenarioState.startingMoraleCount = {
    south: s.rosters.south.profiles.length,
    north: s.rosters.north.profiles.length,
  };
  return s;
}

describe("Milestone 5C: Court Other Sins (Greed, Lust, Envy, Gluttony)", () => {
  it("1. Golden Seat of Greed: Weregild Turn scaling, Amass Wealth 8\" halving & pre-Totemic Blessing, pure-Glory exclusion, Avaritian Audit, Greedy & Queen's Bones + MoveLoS parity", () => {
    // Base Weregild Threshold by Turn: 100 / 80 / 60 / 40
    assert.equal(getBaseWeregildThreshold(1), 100);
    assert.equal(getBaseWeregildThreshold(2), 80);
    assert.equal(getBaseWeregildThreshold(3), 60);
    assert.equal(getBaseWeregildThreshold(4), 40);
    assert.equal(getBaseWeregildThreshold(6), 40);

    const saint = makeUnit({
      id: "s_saint",
      code: "DS",
      side: "south",
      modelId: "md_desecratedsaint_greed",
      factionId: COURT_SIN_FACTION_IDS.greed,
      baseMm: 60,
      armour: -3,
      keywords: ["THE COURT", "DEMONIC", "TOUGH"],
    });
    const demon2 = makeUnit({
      id: "s_demon2",
      code: "HK2",
      side: "south",
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.greed,
      baseMm: 40,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_sword"],
    });
    const demon3 = makeUnit({
      id: "s_demon3",
      code: "HK3",
      side: "south",
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.greed,
      baseMm: 40,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_sword"],
    });
    const greedyYoke = makeUnit({
      id: "s_yoke",
      code: "YF",
      side: "south",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.greed,
      baseMm: 32,
      keywords: ["THE COURT", "DEMONIC"],
      equipmentIds: ["eq_arquebus", "eq_sword"],
    });
    const qbWretched = makeUnit({
      id: "s_qb",
      code: "WR",
      side: "south",
      modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.greed,
      baseMm: 25,
      keywords: ["THE COURT"],
      equipmentIds: ["eq_queensbones"],
    });
    // Enemy 55D (below T1 100D, above T1 halved 50D!)
    const enemy55 = makeUnit({
      id: "n_55",
      code: "HT55",
      side: "north",
      modelId: "md_heretictrooper", // 30D
      baseMm: 32,
      armour: -1,
      equipmentIds: ["eq_standardarmour", "eq_shotgun"], // +15D +10D = 55D
    });
    // Pure Glory-only model (0D base + 0D kit, 3 Glory) -> neither above nor below Weregild!
    const gloryMerc = makeUnit({
      id: "n_glory",
      code: "OBS",
      side: "north",
      modelId: "md_observer",
      baseMm: 32,
      armour: -1,
      ducats: 0,
      glory: 3,
      keywords: ["MERCENARY"],
    });

    const state = makeBoard({
      turn: 1,
      southFaction: COURT_SIN_FACTION_IDS.greed,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: saint, x: 10, y: 10 },
        // Within 1.0" base-edge of 60mm Saint (r=1.181") + 40mm HK (r=0.787") => center dist 2.4" -> gap ~0.43"
        { profile: demon2, x: 12.4, y: 10, markers: { blood: 1, sin: 1 } }, // 2 combined markers!
        { profile: demon3, x: 10, y: 12.4, markers: { blood: 1, infection: 1, sin: 1 } }, // 3 combined markers!
        { profile: greedyYoke, x: 18, y: 10 },
        // Queen's Bones Wretched within 1.0" base-edge of Yoke Fiend (r=0.63 + 0.49 = 1.12 => dist 1.8 -> gap ~0.68")
        { profile: qbWretched, x: 18, y: 8.2 },
        // Enemy 55D within 8" of Saint (x=16, y=10 -> center dist 6", gap ~4.2" <= 8") AND within 1" melee of Yoke (dist 2" -> gap 0.74")
        { profile: enemy55, x: 16, y: 10 },
        // Pure Glory model right next to Saint & Yoke
        { profile: gloryMerc, x: 18, y: 11.9 },
      ],
    });

    // A) Pure-Glory 0D valuation & exclusion
    const gloryVal = computeUnitDucatValuation(state, ruleset, gloryMerc);
    assert.equal(gloryVal.totalDucats, 0);
    assert.equal(gloryVal.hasDucatCost, false);
    const gloryWeregild = evaluateTargetWeregildStatus(state, ruleset, gloryMerc, state.units[gloryMerc.id]);
    assert.equal(gloryWeregild.atOrAboveThreshold, false, "Pure-Glory 0D model must NEVER qualify for Weregild");

    // B) Enemy 55D halved from 100D -> 50D by Greed Saint within 8"
    const w55Near = evaluateTargetWeregildStatus(state, ruleset, enemy55, state.units[enemy55.id]);
    assert.equal(w55Near.totalDucats, 55);
    assert.equal(w55Near.baseThreshold, 100);
    assert.equal(w55Near.effectiveThreshold, 50);
    assert.equal(w55Near.atOrAboveThreshold, true);

    // Move Saint > 8" away -> 55D fails Turn 1 100D threshold, passes Turn 4 40D threshold
    state.units[saint.id].x = 2;
    const w55FarT1 = evaluateTargetWeregildStatus(state, ruleset, enemy55, state.units[enemy55.id]);
    assert.equal(w55FarT1.effectiveThreshold, 100);
    assert.equal(w55FarT1.atOrAboveThreshold, false);
    state.turn = 4;
    const w55FarT4 = evaluateTargetWeregildStatus(state, ruleset, enemy55, state.units[enemy55.id]);
    assert.equal(w55FarT4.effectiveThreshold, 40);
    assert.equal(w55FarT4.atOrAboveThreshold, true);
    state.turn = 1;
    state.units[saint.id].x = 10;

    // C) Amass Wealth resolves BEFORE Totemic when activating within 1" of Greed Saint!
    const hooks2 = evaluateStartOfActivationHooks(state, ruleset, demon2.id);
    assert.equal(
      hooks2.some((h) => h.key === "amass_wealth_blessing"),
      false,
      "2-marker demon within 1\" of Saint must NOT receive Amass Wealth Blessing before Totemic +1 Sin"
    );
    assert.equal(hooks2.some((h) => h.key === "totemic_sin"), true);
    const act2Res = applyMatchAction(state, { type: "start_activation", side: "south", unitId: demon2.id }, ruleset);
    assert.equal(act2Res.ok, true);
    assert.equal(act2Res.state.units[demon2.id].markers.blessing ?? 0, 0);
    assert.equal(act2Res.state.units[demon2.id].markers.sin, 2);

    const hooks3 = evaluateStartOfActivationHooks(state, ruleset, demon3.id);
    const awIdx = hooks3.findIndex((h) => h.key === "amass_wealth_blessing");
    const totIdx = hooks3.findIndex((h) => h.key === "totemic_sin");
    assert.ok(awIdx >= 0 && totIdx >= 0 && awIdx < totIdx, "Amass Wealth must appear BEFORE Totemic");
    const act3Res = applyMatchAction(state, { type: "start_activation", side: "south", unitId: demon3.id }, ruleset);
    assert.equal(act3Res.ok, true);
    assert.equal(act3Res.state.units[demon3.id].markers.blessing, 1);
    assert.equal(act3Res.state.units[demon3.id].markers.sin, 2);

    // D) Greedy (-1D within 3" of friendly + AP vs Weregild) & Queen's Bones (+1D vs Weregild within 1" of bearer) + MoveLoS parity
    const yokeActions = extractUnitCombatActions(state, ruleset, greedyYoke.id, { ignoreActivationLocks: true });
    const yokeSword = yokeActions.find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    const yokeArq = yokeActions.find((a) => a.actionMode === "shoot" && a.sourceId === "eq_arquebus")!;
    assert.ok(yokeSword && yokeArq);

    const meleeVs55 = buildCombatPreviewContext({
      state, ruleset, attackerId: greedyYoke.id, action: yokeSword, targetUnitId: enemy55.id,
    });
    assert.ok(meleeVs55.actionModifiers.some((m) => m.label.includes("Greedy") && m.value === -1));
    assert.ok(meleeVs55.actionModifiers.some((m) => m.label.includes("Queen's Bones") && m.value === 1));
    assert.equal(meleeVs55.targetDefense?.netInjuryOnNormal.netFlatMod, 0, "Greedy AP reduces -1 armour to 0 vs Weregild target");
    assert.equal(meleeVs55.mortalSufferingAvailable, true, "Avaritian Audit available on Weregild target during DEMONIC activation");
    assert.deepEqual(meleeVs55.mortalSufferingRecipients.map((r) => r.unitId), [greedyYoke.id]);

    // Against pure-Glory 0D target: NO Greedy AP, NO Queen's Bones +1D, NO Avaritian Audit!
    const meleeVsGlory = buildCombatPreviewContext({
      state, ruleset, attackerId: greedyYoke.id, action: yokeSword, targetUnitId: gloryMerc.id,
    });
    assert.equal(meleeVsGlory.actionModifiers.some((m) => m.label.includes("Queen's Bones")), false);
    assert.equal(meleeVsGlory.targetDefense?.netInjuryOnNormal.netFlatMod, -1, "No Greedy AP vs pure-Glory 0D model");
    assert.equal(meleeVsGlory.mortalSufferingAvailable, false, "Avaritian Audit disabled vs pure-Glory 0D model");

    // Execute Avaritian Audit Blood -> +1 Sin replacement on enemy55
    const auditPlan = executeCombatSubAttack({
      state, ruleset, attackerId: greedyYoke.id, action: yokeSword, targetUnitId: enemy55.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [enemy55.id]: { manualInjuryDice: [3, 4], mortalSufferingSinConverted: 1 } }, // total 7 = Minor Hit (1 Blood -> 0 Blood + 1 Sin on Yoke)
    });
    assert.equal(auditPlan.legal, true);
    const yokeDelta = auditPlan.unitDeltas.find((d) => d.unitId === greedyYoke.id);
    const e55Delta = auditPlan.unitDeltas.find((d) => d.unitId === enemy55.id);
    assert.equal(yokeDelta?.markerDeltas.sin, 1, "Avaritian Audit converts 1 Blood into +1 Sin on friendly DEMONIC attacker");
    assert.equal(e55Delta?.markerDeltas.blood ?? 0, 0);

    // MoveLoS Ranged preview parity (Greedy -1D + Queen's Bones +1D = net 0 vs enemy55; Greedy -1D + Observer Temporal Fugue -1D = net -2 vs gloryMerc)
    const sightlines = computeMoveLoSSightlines({
      state, ruleset, unitId: greedyYoke.id,
      originPos: { x: 18, y: 10, z: 0, rot: 0 }, originStage: "move",
    });
    assert.ok(sightlines);
    const sl55 = sightlines.targets.find((t) => t.targetUnitId === enemy55.id);
    const slGlory = sightlines.targets.find((t) => t.targetUnitId === gloryMerc.id);
    assert.equal(sl55?.courtRangedDiceMod, 0);
    assert.equal(slGlory?.courtRangedDiceMod, -2);
  });

  it("2. Flesh Divan of Lust: Vetiti Voluptas non-DEMONIC Sin donors, Lustful loadout ban + 1\" outnumbering -1D, Penetrating Gaze vs IMPERVIOUS + Lust Saint TC import, & Spoils of Lust", () => {
    const sorcerer = makeUnit({
      id: "s_sorc", code: "SR", side: "south", modelId: "md_sorcerer",
      factionId: COURT_SIN_FACTION_IDS.lust, baseMm: 32,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      upgradeIds: ["up_goetic_burninginferno"],
    });
    const wretchedDonor = makeUnit({
      id: "s_wr", code: "WR", side: "south", modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.lust, baseMm: 25,
      keywords: ["THE COURT"],
      equipmentIds: ["eq_spoilsoflust"],
    });
    const lustYoke1 = makeUnit({
      id: "s_yf1", code: "YF1", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust, baseMm: 32,
      keywords: ["THE COURT", "DEMONIC"],
    });
    const lustYoke2 = makeUnit({
      id: "s_yf2", code: "YF2", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust, baseMm: 32,
      keywords: ["THE COURT", "DEMONIC"],
    });
    const lustSaint = makeUnit({
      id: "s_lsaint", code: "LS", side: "south", modelId: "md_desecratedsaint_lust",
      factionId: COURT_SIN_FACTION_IDS.lust, baseMm: 60, move: 8, fly: true, armour: -2,
      keywords: ["THE COURT", "DEMONIC", "FLYING"],
    });
    const enemyNonImp = makeUnit({
      id: "n_norm", code: "EN1", side: "north", modelId: "md_heretictrooper",
      baseMm: 32, armour: -2,
      equipmentIds: ["eq_reinforcedarmour", "eq_boltactionrifle", "eq_sword"],
    });
    const enemyImp = makeUnit({
      id: "n_imp", code: "EN2", side: "north", modelId: "md_heretictrooper",
      baseMm: 32, armour: -2,
      equipmentIds: ["eq_damascusarmour", "eq_sword"], // Damascus Armour is -2 IMPERVIOUS!
    });
    const enemyAlly = makeUnit({
      id: "n_ally", code: "EA", side: "north", modelId: "md_heretictrooper", baseMm: 32,
    });

    const state = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.lust,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: sorcerer, x: 5, y: 5 },
        { profile: wretchedDonor, x: 10, y: 10, markers: { sin: 2 } },
        { profile: lustYoke1, x: 12, y: 10 },
        { profile: lustYoke2, x: 10.6, y: 11.7 },
        { profile: lustSaint, x: 20, y: 10 },
        // enemyNonImp at (11, 10.6): <=1" of wretchedDonor (Spoils of Lust) and BOTH lustYoke1 & lustYoke2
        { profile: enemyNonImp, x: 11, y: 10.6 },
        // enemyAlly at (11, 9.2): <=1" of enemyNonImp (so 2 Yokes > 1 other ally => Lustful triggers!)
        { profile: enemyAlly, x: 11, y: 9.2 },
        // enemyImp within 4" of lustSaint
        { profile: enemyImp, x: 23, y: 10 },
      ],
    });

    // A) Vetiti Voluptas: non-DEMONIC Wretched is an eligible Sin donor + renders in sinDonorChips + passes validation
    const donors = getEligibleSinDonors(state, ruleset, "south", sorcerer.id);
    assert.ok(donors.some((d) => d.unitId === wretchedDonor.id && d.sinCount === 2));
    assert.equal(
      validateSinDeductions(state, ruleset, "south", sorcerer.id, 2, [{ unitId: wretchedDonor.id, amount: 2 }]).ok,
      true
    );
    const chipsHtml = renderSinDonorChipsHtml({
      groupKey: "lust_test", donors, cost: 2, allocation: { [wretchedDonor.id]: 2 },
    });
    assert.ok(chipsHtml.includes("WR"));

    // B) Lustful: validateUnitLoadout blocks Armour & Shields on unmuzzled Lust Yoke Fiend, allows when muzzled
    const illegalYoke = makeUnit({
      id: "s_yfb", code: "YFB", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust, equipmentIds: ["eq_standardarmour", "eq_trenchshield"],
    });
    const repIllegal = validateUnitLoadout({
      state, catalog: cat, factionId: COURT_SIN_FACTION_IDS.lust, profile: illegalYoke,
    });
    assert.equal(repIllegal.valid, false);
    assert.ok(repIllegal.violations.some((v) => /Lustful/i.test(v)));

    const legalMuzzled = makeUnit({
      id: "s_yfm", code: "YFM", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust, equipmentIds: ["eq_restrainingmuzzle", "eq_standardarmour"],
    });
    const repLegal = validateUnitLoadout({
      state, catalog: cat, factionId: COURT_SIN_FACTION_IDS.lust, profile: legalMuzzled,
    });
    assert.equal(repLegal.violations.some((v) => /Lustful/i.test(v)), false);

    // C) Lustful 1" outnumbering -1D across Attacks, MoveLoS preview, Dash, and Stunts (2 Yokes > 1 other ally -> -1D; 1 Yoke vs 1 other ally -> 0)
    const enActions = extractUnitCombatActions(state, ruleset, enemyNonImp.id, { ignoreActivationLocks: true });
    const enRifle = enActions.find((a) => a.actionMode === "shoot" && a.sourceId === "eq_boltactionrifle")!;
    const atkPrev = buildCombatPreviewContext({
      state, ruleset, attackerId: enemyNonImp.id, action: enRifle, targetUnitId: lustSaint.id,
    });
    assert.ok(atkPrev.actionModifiers.some((m) => m.label.includes("Lustful") && m.value === -1));
    assert.equal(computeDashRollModifiers(state, ruleset, enemyNonImp.id).diceMod, -1);
    assert.equal(evaluateUnitStuntModifiers(state, ruleset, enemyNonImp.id, "sheer_climb").diceMod, -1);

    const sl = computeMoveLoSSightlines({
      state, ruleset, unitId: enemyNonImp.id,
      originPos: { x: 11, y: 10.6, z: 0, rot: 0 }, originStage: "move",
    });
    assert.equal(sl?.targets.find((t) => t.targetUnitId === lustSaint.id)?.courtRangedDiceMod, -1);

    // Move lustYoke2 away -> 1 Yoke vs 1 other ally (tie is NOT strictly more!) -> 0 penalty
    state.units[lustYoke2.id].y = 25;
    assert.equal(computeDashRollModifiers(state, ruleset, enemyNonImp.id).diceMod, 0);

    // D) Penetrating Gaze (4"): strips non-IMPERVIOUS armour (-2 -> 0) while preserving IMPERVIOUS (-2 -> -2)
    state.units[enemyNonImp.id].x = 22.8;
    state.units[enemyNonImp.id].y = 10;
    const saintActions = extractUnitCombatActions(state, ruleset, lustSaint.id, { ignoreActivationLocks: true });
    const saintAtk = saintActions[0];
    const prevNonImp = buildCombatPreviewContext({
      state, ruleset, attackerId: lustSaint.id, action: saintAtk, targetUnitId: enemyNonImp.id,
    });
    assert.equal(prevNonImp.targetDefense?.netInjuryOnNormal.netFlatMod, 0, "Penetrating Gaze strips non-IMPERVIOUS -2 armour to 0");
    assert.equal(prevNonImp.mortalSufferingAvailable, false, "Vetiti Voluptas disables Mortal Suffering");

    const prevImp = buildCombatPreviewContext({
      state, ruleset, attackerId: lustSaint.id, action: saintAtk, targetUnitId: enemyImp.id,
    });
    assert.equal(prevImp.targetDefense?.netInjuryOnNormal.netFlatMod, -2, "Penetrating Gaze preserves IMPERVIOUS -2 Damascus Armour");

    // E) Lust Desecrated Saint Trench Companion import does NOT double-dip 8"/Flying or -2 Armour
    const tcJson = JSON.stringify({
      "warband-name": "Lust Test",
      "faction-id": COURT_SIN_FACTION_IDS.lust,
      models: [{
        "model-id": "md_desecratedsaint_lust",
        "model-name": "Desecrated Saint",
        name: "Gilded Ecstasy",
        "stat-move": '8"/Flying',
        "stat-melee": "+2",
        "stat-ranged": "0",
        "stat-armour": "-2",
        cost: { ducats: 140, glory: 0 },
        equipment: [],
        abilities: [{ "ability-id": "ab_demonicaura_lust", "ability-name": "Penetrating Gaze" }],
        upgrades: [],
        keywords: [{ "keyword-id": "kw_flying", "keyword-name": "FLYING" }],
      }],
    });
    const parsed = parseTrenchCompanionWarband(tcJson, ruleset);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.warband.models[0].move, 8);
      assert.equal(parsed.warband.models[0].fly, true);
      assert.equal(parsed.warband.models[0].stats.armour, -2);
    }

    // F) Spoils of Lust activation-start +1 Blood (boolean even with 2 bearers <= 1")
    state.units[enemyNonImp.id].x = 11;
    state.units[enemyNonImp.id].y = 10;
    const spoilHooks = evaluateStartOfActivationHooks(state, ruleset, enemyNonImp.id);
    assert.equal(spoilHooks.filter((h) => h.key === "spoils_of_lust_blood").length, 1);
    const enActRes = applyMatchAction(state, { type: "start_activation", side: "north", unitId: enemyNonImp.id }, ruleset);
    assert.equal(enActRes.ok, true);
    assert.equal(enActRes.state.units[enemyNonImp.id].markers.blood, 1);
  });

  it("3. Black Klismos of Envy: Turn-start fewest-Sin Hell Knight +1 Sin, 3+ Sin +1D Attacks (+ MoveLoS), & Potestas Negata 6\" other DEMONIC +1 Sin", () => {
    const hk1 = makeUnit({
      id: "s_hk1", code: "HK1", side: "south", modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.envy, baseMm: 40,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_ophidianrifle", "eq_sword"],
    });
    const hk2 = makeUnit({
      id: "s_hk2", code: "HK2", side: "south", modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.envy, baseMm: 40,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_sword"],
    });
    const farDemon = makeUnit({
      id: "s_far", code: "YF", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.envy, baseMm: 32,
      keywords: ["THE COURT", "DEMONIC"],
    });
    const wretched = makeUnit({
      id: "s_wr", code: "WR", side: "south", modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.envy, baseMm: 25,
      keywords: ["THE COURT"],
    });
    const enemy = makeUnit({
      id: "n_en", code: "HT", side: "north", modelId: "md_heretictrooper", baseMm: 32,
    });

    const state = makeBoard({
      turn: 1,
      phase: "initiative",
      southFaction: COURT_SIN_FACTION_IDS.envy,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: hk1, x: 10, y: 10, markers: { sin: 2 } },
        { profile: hk2, x: 14, y: 10, markers: { sin: 0 } }, // fewest Sin (0) + within 6" of hk1!
        { profile: farDemon, x: 25, y: 10, markers: { sin: 0 } }, // >6" from hk1
        { profile: wretched, x: 11.5, y: 10, markers: { sin: 0 } }, // non-DEMONIC within 6"
        { profile: enemy, x: 10, y: 11.8 },
      ],
    });

    // A) Turn 1 Start -> fewest-Sin Envy Hell Knight (hk2: 0 Sin) gains +1 Sin (idempotent!)
    assert.equal(applyCourtStartOfTurnTicksToDraft(state, ruleset), 1);
    assert.equal(state.units[hk2.id].markers.sin, 1);
    assert.equal(state.units[hk1.id].markers.sin, 2);
    assert.equal(applyCourtStartOfTurnTicksToDraft(state, ruleset), 0, "Idempotent within same Turn");

    // B) Envy Hell Knight with >=3 Sin gets +1D to Attacks (Ranged & Melee) + MoveLoS parity
    state.units[hk1.id].markers.sin = 3;
    const hkActions = extractUnitCombatActions(state, ruleset, hk1.id, { ignoreActivationLocks: true });
    const hkRifle = hkActions.find((a) => a.actionMode === "shoot" && a.sourceId === "eq_ophidianrifle")!;
    const hkSword = hkActions.find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    const prevRanged = buildCombatPreviewContext({ state, ruleset, attackerId: hk1.id, action: hkRifle, targetUnitId: enemy.id });
    const prevMelee = buildCombatPreviewContext({ state, ruleset, attackerId: hk1.id, action: hkSword, targetUnitId: enemy.id });
    assert.ok(prevRanged.actionModifiers.some((m) => m.label.includes("Envious Fury") && m.value === 1));
    assert.ok(prevMelee.actionModifiers.some((m) => m.label.includes("Envious Fury") && m.value === 1));
    assert.equal(prevMelee.mortalSufferingAvailable, false, "Potestas Negata disables Mortal Suffering");

    const sl = computeMoveLoSSightlines({
      state, ruleset, unitId: hk1.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move",
    });
    assert.equal(sl?.targets.find((t) => t.targetUnitId === enemy.id)?.courtRangedDiceMod, 1);

    // C) Potestas Negata: hk1 takes enemy Down (roll 8) -> hk2 (other DEMONIC <=6") gets +1 Sin; hk1 (self), wretched (non-DEMONIC), farDemon (>6") do NOT!
    const downPlan = executeCombatSubAttack({
      state, ruleset, attackerId: hk1.id, action: hkSword, targetUnitId: enemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [enemy.id]: { manualInjuryDice: [4, 4] } }, // 8 = Down
    });
    assert.equal(downPlan.unitDeltas.find((d) => d.unitId === hk2.id)?.markerDeltas.sin, 1);
    assert.equal(downPlan.unitDeltas.find((d) => d.unitId === hk1.id)?.markerDeltas.sin ?? 0, 0);
    assert.equal(downPlan.unitDeltas.find((d) => d.unitId === wretched.id)?.markerDeltas.sin ?? 0, 0);
    assert.equal(downPlan.unitDeltas.find((d) => d.unitId === farDemon.id)?.markerDeltas.sin ?? 0, 0);
  });

  it("4. Hungering Throne of Gluttony: Conspicuous Consumption + Tawdry Finery (-1D Ranged + MoveLoS), Omnia Devoranda, Starving/Indolent Elites, Gluttonous, Belly/Eater, Jawed Bascinet & Meaty Cleaver", () => {
    const praetor = makeUnit({
      id: "s_pr", code: "PR", side: "south", modelId: "md_praetor",
      factionId: COURT_SIN_FACTION_IDS.gluttony, baseMm: 50,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_meatycleaver", "eq_jawedbascinet"],
      upgradeIds: ["up_bellyofthebeast", "up_eateroftheflesh"],
    });
    const hkTawdry = makeUnit({
      id: "s_hk", code: "HK", side: "south", modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.gluttony, baseMm: 40,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipmentIds: ["eq_tawdryfinery", "eq_sword"],
    });
    const glutYoke = makeUnit({
      id: "s_yf", code: "YF", side: "south", modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.gluttony, baseMm: 32,
      keywords: ["THE COURT", "DEMONIC"],
      equipmentIds: ["eq_sword", "eq_tortureinstrument"],
    });
    const wretched = makeUnit({
      id: "s_wr", code: "WR", side: "south", modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.gluttony, baseMm: 25,
      keywords: ["THE COURT"],
    });
    const smallEnemy = makeUnit({
      id: "n_small", code: "EN25", side: "north", modelId: "md_wretchedheretic",
      baseMm: 25, keywords: ["HERETIC"],
      equipmentIds: ["eq_boltactionrifle", "eq_sword"],
    });
    const demonicEnemy = makeUnit({
      id: "n_dem", code: "DEM", side: "north", modelId: "md_yokefiend",
      baseMm: 32, keywords: ["THE COURT", "DEMONIC"],
      equipmentIds: ["eq_sword"],
    });

    const state = makeBoard({
      turn: 1,
      phase: "activation",
      southFaction: COURT_SIN_FACTION_IDS.gluttony,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: praetor, x: 10, y: 10, markers: { blood: 4 } },
        { profile: hkTawdry, x: 13, y: 10 },
        { profile: glutYoke, x: 16, y: 10 },
        { profile: wretched, x: 16, y: 11.4 }, // <=1" of glutYoke for Torture
        // smallEnemy <=1" of praetor (r=0.984 + 0.492 = 1.476; dist 1.8 -> gap ~0.32") AND <=1" of glutYoke? Put near praetor first
        { profile: smallEnemy, x: 11.8, y: 10 },
        { profile: demonicEnemy, x: 10, y: 12.1 }, // <=1" of praetor (r=0.984 + 0.63 = 1.614; dist 2.1 -> gap ~0.49")
      ],
    });

    // A) Turn 1 Conspicuous Consumption -> Tawdry Finery bearer (hkTawdry) gets +2 Sin even if praetor costs more Ducats!
    assert.equal(applyCourtStartOfTurnTicksToDraft(state, ruleset), 1);
    assert.equal(state.units[hkTawdry.id].markers.sin, 2);
    assert.equal(state.units[praetor.id].markers.sin ?? 0, 0);

    // Without Tawdry Finery, Turn 1 picks highest Ducat cost model (Praetor), and Turn 2 does NOT fire again!
    const noTawdryBoard = makeBoard({
      turn: 1, phase: "initiative", southFaction: COURT_SIN_FACTION_IDS.gluttony, northFaction: "fc_hereticlegion",
      units: [{ profile: praetor, x: 10, y: 10 }, { profile: glutYoke, x: 14, y: 10 }],
    });
    assert.equal(applyCourtStartOfTurnTicksToDraft(noTawdryBoard, ruleset), 1);
    assert.equal(noTawdryBoard.units[praetor.id].markers.sin, 2);
    noTawdryBoard.turn = 2;
    assert.equal(applyCourtStartOfTurnTicksToDraft(noTawdryBoard, ruleset), 0);

    // Jawed Bascinet does NOT regenerate when >1" from all enemies!
    const farJawedBoard = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.gluttony, northFaction: "fc_hereticlegion",
      units: [{ profile: praetor, x: 5, y: 5, markers: { blood: 4 } }, { profile: smallEnemy, x: 20, y: 20 }],
    });
    assert.equal(evaluateStartOfActivationHooks(farJawedBoard, ruleset, praetor.id).some((h) => h.key === "regenerate_blood"), false);

    // B) Tawdry Finery: -1D to Ranged Attacks targeting friendly within 3" (self-inclusive & praetor within 3") + MoveLoS parity
    const enActions = extractUnitCombatActions(state, ruleset, smallEnemy.id, { ignoreActivationLocks: true });
    const enRifle = enActions.find((a) => a.actionMode === "shoot" && a.sourceId === "eq_boltactionrifle")!;
    const rangedAtHk = buildCombatPreviewContext({ state, ruleset, attackerId: smallEnemy.id, action: enRifle, targetUnitId: hkTawdry.id });
    assert.ok(rangedAtHk.actionModifiers.some((m) => m.label.includes("Tawdry Finery") && m.value === -1));
    const slEn = computeMoveLoSSightlines({
      state, ruleset, unitId: smallEnemy.id, originPos: { x: 11.8, y: 10, z: 0, rot: 0 }, originStage: "move",
    });
    assert.equal(slEn?.targets.find((t) => t.targetUnitId === hkTawdry.id)?.courtRangedDiceMod, -1);

    // C) Starving Masses, Indolent Elites: non-ELITE +1D Dash; ELITE gains BLOCK + D3" Charge Bonus
    assert.equal(computeDashRollModifiers(state, ruleset, glutYoke.id).diceMod, 1);
    assert.equal(computeDashRollModifiers(state, ruleset, praetor.id).diceMod, 0);
    const prKws = resolveEffectiveUnitKeywords(state, cat, COURT_SIN_FACTION_IDS.gluttony, praetor);
    assert.equal(prKws.has("BLOCK"), true);
    assert.equal(prKws.has("NEGATE SHRAPNEL"), true, "Jawed Bascinet grants NEGATE SHRAPNEL");
    const prChargeSpec = resolveUnitChargeBonusSpec(praetor, cat, ruleset, state);
    assert.equal(prChargeSpec.kind, "d3");
    assert.equal(prChargeSpec.dieSides, 3);

    // D) Meaty Cleaver keywords & Jawed Bascinet REGENERATE 3 at activation start while <=1" of enemy
    const mc = resolveCatalogEquipment(cat, "eq_meatycleaver")!;
    for (const kw of ["+1 INJURY DICE", "CLEAVE 2", "CRITICAL", "CUMBERSOME", "HEAVY"]) {
      assert.ok((mc.keywords ?? []).includes(kw), `Meaty Cleaver must carry ${kw}`);
    }
    const prStart = applyMatchAction(state, { type: "start_activation", side: "south", unitId: praetor.id }, ruleset);
    assert.equal(prStart.ok, true);
    assert.equal(prStart.state.units[praetor.id].markers.blood, 1, "Jawed Bascinet REGENERATE 3 removes 3 of 4 Blood while <=1\" of enemy");

    // E) Omnia Devoranda (Down + once-per-activation Melee vs Down) & Eater of the Flesh (remove N Blood or up to 3 on OoA; blocked vs DEMONIC)
    const prState = prStart.state;
    prState.units[praetor.id].markers.blood = 4;
    const prActions = extractUnitCombatActions(prState, ruleset, praetor.id);
    const prCleaver = prActions.find((a) => a.actionMode === "fight" && a.sourceId === "eq_meatycleaver")!;
    assert.ok(prCleaver);
    // Attack #1 via applyMatchAction: CLEAVE 2 Meaty Cleaver against Down target -> Omnia Devoranda triggers ONCE across both sub-attacks
    const atk1 = applyMatchAction(prState, {
      type: "declare_attack", side: "south", unitId: praetor.id,
      actionKey: prCleaver.actionKey, targetUnitId: smallEnemy.id,
      toggles: {},
    }, ruleset);
    // Also verify deterministic executeCombatSubAttack directly for exact Sin & Blood math
    const downSub = executeCombatSubAttack({
      state: prState, ruleset, attackerId: praetor.id, action: prCleaver, targetUnitId: smallEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [smallEnemy.id]: { manualInjuryDice: [4, 4, 1] } }, // 2 highest = 8 (Down -> 1 Blood placed)
    });
    assert.equal(downSub.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.sin, 1, "Omnia Devoranda: +1 Sin on taking enemy Down");
    assert.equal(downSub.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.blood, -1, "Eater of the Flesh: heals 1 Blood for 1 Blood placed");

    // Attack #2 vs now-Down smallEnemy: Omnia Devoranda Melee vs Down grants +1 Sin ONCE per Activation; OoA triggers Eater -3 Blood!
    prState.units[smallEnemy.id].flags.push("down");
    const meleeDown1 = executeCombatSubAttack({
      state: prState, ruleset, attackerId: praetor.id, action: prCleaver, targetUnitId: smallEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [smallEnemy.id]: { manualInjuryDice: [6, 6, 1, 1] } }, // 12 = OoA!
    });
    assert.equal(meleeDown1.marksOmniaDevorandaMeleeDown, true);
    assert.equal(meleeDown1.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.sin, 1);
    assert.equal(meleeDown1.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.blood, -3, "Eater of the Flesh: heals up to 3 Blood on OoA");

    // Second Melee vs Down in SAME activation (after appliedTriggers records it) -> 0 Sin!
    prState.activeActivation!.appliedTriggers.push("omnia_devoranda_melee_down");
    const meleeDown2 = executeCombatSubAttack({
      state: prState, ruleset, attackerId: praetor.id, action: prCleaver, targetUnitId: smallEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [smallEnemy.id]: { manualInjuryDice: [3, 4, 1, 1] } },
    });
    assert.equal(meleeDown2.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.sin ?? 0, 0);

    // Eater of the Flesh does NOT heal against DEMONIC target!
    const vsDemonic = executeCombatSubAttack({
      state: prState, ruleset, attackerId: praetor.id, action: prCleaver, targetUnitId: demonicEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [demonicEnemy.id]: { manualInjuryDice: [3, 4, 1] } }, // Minor Hit (1 Blood placed)
    });
    assert.equal(vsDemonic.unitDeltas.find((d) => d.unitId === praetor.id)?.markerDeltas.blood ?? 0, 0, "Eater blocked vs DEMONIC");

    // F) Belly of the Beast: enemy Melee attack placing >=1 Blood on praetor places +1 Blood on attacker!
    const demActions = extractUnitCombatActions(prState, ruleset, demonicEnemy.id, { ignoreActivationLocks: true });
    const demSword = demActions.find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    const bellyPlan = executeCombatSubAttack({
      state: prState, ruleset, attackerId: demonicEnemy.id, action: demSword, targetUnitId: praetor.id,
      manualActionDice: [6, 6, 6],
      perTargetDecisions: { [praetor.id]: { manualInjuryDice: [5, 5] } }, // 10 -> Down (Blood placed on praetor)
    });
    assert.equal(bellyPlan.unitDeltas.find((d) => d.unitId === demonicEnemy.id)?.markerDeltas.blood, 1, "Belly of the Beast retaliates +1 Blood onto Melee attacker");

    // G) Gluttonous: +1 INJURY DICE vs smaller base (25mm < 32mm) AND blocks Retreat when engaged enemy has >=1 Blood!
    const yokeState = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.gluttony,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: glutYoke, x: 10, y: 10 },
        { profile: wretched, x: 10, y: 11.4 },
        { profile: smallEnemy, x: 11.6, y: 10, markers: { blood: 1 } },
      ],
    });
    const yStart = applyMatchAction(yokeState, { type: "start_activation", side: "south", unitId: glutYoke.id }, ruleset);
    assert.equal(yStart.ok, true);
    const econBlocked = evaluateActivationEconomy(yStart.state, ruleset, glutYoke.id)!;
    assert.equal(econBlocked.retreatStatus.enabled, false, "Gluttonous blocks Retreat while enemy <=1\" has >=1 Blood");
    assert.match(econBlocked.retreatStatus.reason ?? "", /Gluttonous/i);

    // Clear enemy Blood -> Retreat is allowed!
    delete yStart.state.units[smallEnemy.id].markers.blood;
    const econFree = evaluateActivationEconomy(yStart.state, ruleset, glutYoke.id)!;
    assert.equal(econFree.retreatStatus.enabled, true);

    // Smaller-base +1 INJURY DICE + Omnia Devoranda Torture Down -> +2 Sin total (+1 Torture + +1 Omnia Devoranda Down)
    const yActions = extractUnitCombatActions(yStart.state, ruleset, glutYoke.id);
    const ySword = yActions.find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    const yPrev = buildCombatPreviewContext({
      state: yStart.state, ruleset, attackerId: glutYoke.id, action: ySword, targetUnitId: smallEnemy.id,
    });
    assert.ok(yPrev.targetDefense?.injuryModifiers.some((m) => m.label.includes("Gluttonous") && m.value === 1));

    // Also verify Gluttonous +1 INJURY DICE vs Down target on equal/larger base (32mm Down enemy)
    const downSameBase = makeUnit({ id: "n_down32", code: "D32", side: "north", modelId: "md_heretictrooper", baseMm: 32 });
    const downBoard = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.gluttony, northFaction: "fc_hereticlegion",
      units: [{ profile: glutYoke, x: 10, y: 10 }, { profile: downSameBase, x: 11.6, y: 10, flags: ["down"] }],
    });
    const yDownPrev = buildCombatPreviewContext({
      state: downBoard, ruleset, attackerId: glutYoke.id,
      action: extractUnitCombatActions(downBoard, ruleset, glutYoke.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_sword")!,
      targetUnitId: downSameBase.id,
    });
    assert.ok(yDownPrev.targetDefense?.injuryModifiers.some((m) => m.label.includes("Gluttonous") && m.value === 1));

    const yTorture = yActions.find((a) => a.actionMode === "torture")!;
    const tortPlan = executeCombatSubAttack({
      state: yStart.state, ruleset, attackerId: glutYoke.id, action: yTorture, targetUnitId: wretched.id,
      manualActionDice: [4, 4],
    });
    assert.equal(tortPlan.unitDeltas.find((d) => d.unitId === glutYoke.id)?.markerDeltas.sin, 2, "Torture taking standing Wretched Down gives +1 Torture Sin + +1 Omnia Devoranda Sin");
    assert.ok(atk1.ok);
  });

  it("5. Co-located Allowlist & Campaign Bookkeeping Sets preserve All-or-Nothing exclusions", () => {
    for (const id of COURT_OTHER_SINS_SCRIPTED_IDS) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} must be spread into FULLY_SCRIPTED_IN_MATCH_IDS`);
    }
    for (const id of COURT_OTHER_SINS_CAMPAIGN_IDS) {
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `${id} must be spread into CAMPAIGN_BOOKKEEPING_ONLY_IDS`);
    }
    // M8B.3a + M8B.3b promotions: eq_hornofluxuria, up_covetedposition, up_calloftheflesh, eq_herodichammer, eq_lanxciborumexquisitorum are now fully scripted
    for (const promoted of [
      "eq_hornofluxuria",
      "up_covetedposition",
      "up_calloftheflesh",
      "eq_herodichammer",
      "eq_lanxciborumexquisitorum",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(promoted), true, `${promoted} promoted`);
    }
    for (const excluded of [
      "ab_envious",
      "eq_stolensentimentality",
      "eq_lanceofasmoday",
      "rl_vetitivoluptas",
    ]) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(excluded),
        false,
        `${excluded} must stay badged v0.1 (excluded from FULLY_SCRIPTED_IN_MATCH_IDS)`
      );
    }
  });
});
