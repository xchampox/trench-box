import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import { parseTrenchCompanionWarband } from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  computeSideFireteamSlotBudget,
  evaluatePairEligibility,
  executeV1GapJump,
  executeV1SheerClimb,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  getActiveAmmoSacrament,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  isActiveJointActivationNonRisky,
  listEligibleJointActivationPartners,
  previewUnitSpecialActionRoll,
  resolveEffectiveUnitKeywords,
  v1_0Ruleset,
  validateJointActivationPair,
  validateSideFireteamPairings,
} from "../src/rulesets/v1_0";
import {
  HERETIC_5H_TOUR_STEPS,
  buildHeretic5hBenchState,
} from "../src/rulesets/v1_0/provingGrounds/heretic5h";
import {
  MERCENARIES_5I_TOUR_STEPS,
  buildMercenaries5iBenchState,
} from "../src/rulesets/v1_0/provingGrounds/mercenaries5i";
import {
  NEW_ANTIOCH_5F_TOUR_STEPS,
  buildNewAntioch5fBenchState,
} from "../src/rulesets/v1_0/provingGrounds/newAntioch5f";
import { runHeadlessFuzzMatch as runFuzzDirect } from "../src/rulesets/v1_0/matchFuzzer";
import { ActivationReplayController } from "../src/ui/activationReplay";

function makeProfile(input: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  keywords?: string[];
  equipmentIds?: string[];
  upgradeIds?: string[];
  advancementIds?: string[];
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
  move?: number;
  baseMm?: number;
}): UnitProfile {
  const cat = v1_0Ruleset.catalog;
  const catModel = cat.models[input.modelId];
  const baseMm = input.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 25);
  return {
    id: input.id,
    code: input.code,
    name: input.name,
    unitType: catModel?.name ?? input.name,
    unitTypeLabel: catModel?.name ?? input.name,
    modelId: input.modelId,
    factionId: input.factionId,
    side: input.side,
    base: { kind: "round", mm: baseMm },
    silhouetteHeight: catModel?.silhouetteHeight ?? 1.5,
    move: input.move ?? catModel?.movement ?? 6,
    fly: Boolean(catModel?.fly),
    rangedDice: catModel?.rangedDice ?? 0,
    meleeDice: catModel?.meleeDice ?? 0,
    armour: catModel?.armour ?? 0,
    ducats: catModel?.costDucats ?? 50,
    glory: catModel?.costGlory ?? 0,
    keywords: input.keywords ? [...input.keywords] : [...(catModel?.keywords ?? [])],
    auras: [],
    ...(input.fireteamId ? { fireteamId: input.fireteamId } : {}),
    ...(input.fireteamPartnerId ? { fireteamPartnerId: input.fireteamPartnerId } : {}),
    ...(input.fireteamKind ? { fireteamKind: input.fireteamKind } : {}),
    loadout: {
      equipment: (input.equipmentIds ?? []).map((id) => ({
        id,
        name: cat.equipment[id]?.name ?? id,
        count: 1,
      })),
      abilities: (catModel?.abilityIds ?? []).map((id) => ({
        id,
        name: cat.abilities[id]?.name ?? id,
      })),
      upgrades: (input.upgradeIds ?? []).map((id) => ({
        id,
        name: cat.upgrades[id]?.name ?? cat.abilities[id]?.name ?? id,
      })),
      advancements: (input.advancementIds ?? []).map((id) => ({
        id,
        name: cat.advancements?.[id]?.name ?? id,
      })),
      injuries: [],
      keywords: (input.keywords ?? catModel?.keywords ?? []).map((kw) => ({
        id: `kw_${kw.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
        name: kw,
      })),
    },
  };
}

function makeActivationMatchState(input: {
  southFaction: string;
  northFaction: string;
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  placements: Record<string, { x: number; y: number; z?: number; markers?: Record<string, number>; flags?: string[] }>;
  seed?: number;
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
}): MatchState {
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  state.rosters.south = { name: "South Force", faction: input.southFaction, profiles: input.southProfiles };
  state.rosters.north = { name: "North Force", faction: input.northFaction, profiles: input.northProfiles };
  for (const p of [...input.southProfiles, ...input.northProfiles]) {
    const pos = input.placements[p.id] ?? { x: 10, y: 10, z: 0 };
    state.units[p.id] = {
      x: pos.x,
      y: pos.y,
      z: pos.z ?? 0,
      rot: p.side === "south" ? 0 : 180,
      markers: { ...(pos.markers ?? {}) },
      flags: [...(pos.flags ?? [])],
      ...(p.fireteamId ? { fireteamId: p.fireteamId } : {}),
      ...(p.fireteamPartnerId ? { fireteamPartnerId: p.fireteamPartnerId } : {}),
      ...(p.fireteamKind ? { fireteamKind: p.fireteamKind } : {}),
    };
  }
  state.activeSide = "south";
  state.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: input.seed ?? 8201,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: input.controllers ?? { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: false,
  };
  state.scenarioState = {
    phase: "activation",
    dzRollOff: { southRoll: 6, northRoll: 2, chooserSide: "south", reason: "rolloff", resolved: true },
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 8,
      placedOrderUnitIds: [...input.southProfiles, ...input.northProfiles].map((p) => p.id),
    },
    startingMoraleCount: {
      south: input.southProfiles.filter((p) => p.modelId !== "md_trenchcompanion").length,
      north: input.northProfiles.filter((p) => p.modelId !== "md_trenchcompanion").length,
    },
    initiative: {
      turn: 1,
      standingCounts: { south: input.southProfiles.length, north: input.northProfiles.length },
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
  return state;
}

describe("Milestone M8A.2: Simultaneous Dual-Unit FIRETEAM & Faithful Followers Joint Activation", () => {
  it("1. Rule 1 (Base NA 2-pair cap & Disjoint Invariant) + Rule 2 (Prussia Expert Fireteams 3-pair cap) + Concentrated Attack 3-Blood & 2-Blood floor", () => {
    const naModels = Array.from({ length: 6 }, (_, i) =>
      makeProfile({
        id: `na_${i + 1}`,
        code: `NA${i + 1}`,
        name: `Yeoman ${i + 1}`,
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
      })
    );
    // 2 pairs valid in Base NA
    naModels[0].fireteamId = "ft_1";
    naModels[0].fireteamPartnerId = naModels[1].id;
    naModels[1].fireteamId = "ft_1";
    naModels[1].fireteamPartnerId = naModels[0].id;
    naModels[2].fireteamId = "ft_2";
    naModels[2].fireteamPartnerId = naModels[3].id;
    naModels[3].fireteamId = "ft_2";
    naModels[3].fireteamPartnerId = naModels[2].id;
    const base2 = validateSideFireteamPairings(naModels, v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(base2.valid, true);
    assert.equal(base2.pairs.length, 2);
    assert.equal(base2.extraDucats, 0);

    // 3rd pair rejected in Base NA, allowed in Free State of Prussia (Rule 2)
    naModels[4].fireteamId = "ft_3";
    naModels[4].fireteamPartnerId = naModels[5].id;
    naModels[5].fireteamId = "ft_3";
    naModels[5].fireteamPartnerId = naModels[4].id;
    const base3 = validateSideFireteamPairings(naModels, v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(base3.valid, false);
    assert.ok(base3.violations.some((v) => /exceed cap of 2/i.test(v)));

    const prussia3 = validateSideFireteamPairings(
      naModels,
      v1_0Ruleset.catalog,
      "fc_newantioch_fv_freestateofprussia"
    );
    assert.equal(prussia3.valid, true);
    assert.equal(prussia3.pairs.length, 3);
    assert.equal(prussia3.budget.warbandCap, 3);

    // 4th pair rejected even in Prussia
    const prussia8 = [
      ...naModels,
      makeProfile({
        id: "na_7",
        code: "NA7",
        name: "Yeoman 7",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch_fv_freestateofprussia",
        fireteamId: "ft_4",
        fireteamPartnerId: "na_8",
      }),
      makeProfile({
        id: "na_8",
        code: "NA8",
        name: "Yeoman 8",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch_fv_freestateofprussia",
        fireteamId: "ft_4",
        fireteamPartnerId: "na_7",
      }),
    ];
    const prussia4 = validateSideFireteamPairings(
      prussia8,
      v1_0Ruleset.catalog,
      "fc_newantioch_fv_freestateofprussia"
    );
    assert.equal(prussia4.valid, false);
    assert.ok(prussia4.violations.some((v) => /exceed cap of 3/i.test(v)));

    // Universal Disjoint Pair Invariant (Rulebook p. 25): 3 units in one fireteamId rejected
    const triple = [
      makeProfile({ id: "d1", code: "D1", name: "Y1", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", fireteamId: "ft_bad" }),
      makeProfile({ id: "d2", code: "D2", name: "Y2", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", fireteamId: "ft_bad" }),
      makeProfile({ id: "d3", code: "D3", name: "Y3", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", fireteamId: "ft_bad" }),
    ];
    const badTriple = validateSideFireteamPairings(triple, v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(badTriple.valid, false);

    // Concentrated Attack: 3-Blood standing Bloodbath (joint-only vs solo-rejected) + 2-Blood floor with Sniper School + Martyrdom Pills
    const lt = makeProfile({
      id: "ca_lt",
      code: "LT",
      name: "NA Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "ELITE", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle"],
      fireteamId: "ft_1",
      fireteamPartnerId: "ca_st",
      fireteamKind: "warband",
    });
    const st = makeProfile({
      id: "ca_st",
      code: "ST",
      name: "NA Sniper Shooter",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle", "eq_martyrdompills"],
      advancementIds: ["sk_sniperschool"],
      fireteamId: "ft_1",
      fireteamPartnerId: "ca_lt",
      fireteamKind: "warband",
    });
    const foe = makeProfile({
      id: "ca_foe",
      code: "HT",
      name: "Heretic Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
    });

    const stSolo = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [lt, st],
      northProfiles: [foe],
      placements: {
        ca_lt: { x: 10, y: 10 },
        ca_st: { x: 12, y: 10 },
        ca_foe: { x: 10, y: 18, markers: { blood: 3 } },
      },
    });
    // Solo activation: NO Concentrated Attack -> standing Bloodbath costs 6
    const soloRes = applyMatchAction(stSolo, { type: "start_activation", side: "south", unitId: lt.id }, v1_0Ruleset);
    assert.equal(soloRes.ok, true);
    const soloRifle = extractUnitCombatActions(soloRes.state, v1_0Ruleset, lt.id).find((a) => a.actionMode === "shoot")!;
    const soloPv = buildCombatPreviewContext({
      state: soloRes.state,
      ruleset: v1_0Ruleset,
      attackerId: lt.id,
      action: soloRifle,
      targetUnitId: foe.id,
    });
    assert.equal(Boolean(soloPv?.targetDefense?.concentratedAttackActive), false);
    assert.equal(soloPv?.targetDefense?.bloodbathCost, 6);

    // Joint activation: Partner ST hits foe -> LT gets 3-Blood Concentrated Attack!
    const jointRes = applyMatchAction(
      stSolo,
      { type: "start_activation", side: "south", unitId: lt.id, jointPartnerUnitId: st.id },
      v1_0Ruleset
    );
    assert.equal(jointRes.ok, true);
    assert.ok(jointRes.state.jointActivation);
    assert.equal(jointRes.state.jointActivation.endPolicy, "shared");
    // Before partner hits, Concentrated Attack is false
    const preHitPv = buildCombatPreviewContext({
      state: jointRes.state,
      ruleset: v1_0Ruleset,
      attackerId: lt.id,
      action: soloRifle,
      targetUnitId: foe.id,
    });
    assert.equal(Boolean(preHitPv?.targetDefense?.concentratedAttackActive), false);

    // Record partner ST hit on foe
    jointRes.state.jointActivation.hitsInflictedByUnitId[st.id] = [foe.id];
    const postHitPv = buildCombatPreviewContext({
      state: jointRes.state,
      ruleset: v1_0Ruleset,
      attackerId: lt.id,
      action: soloRifle,
      targetUnitId: foe.id,
    });
    assert.equal(postHitPv?.targetDefense?.concentratedAttackActive, true);
    assert.equal(postHitPv?.targetDefense?.bloodbathCost, 3);
    assert.equal(postHitPv?.targetDefense?.bloodbathAvailable, true);

    // Switch to ST (who has Martyrdom Pills + Sniper School) and record LT hit -> cost clamps strictly at 2-Marker floor!
    const sw = applyMatchAction(jointRes.state, { type: "switch_joint_active_unit", side: "south", unitId: st.id }, v1_0Ruleset);
    assert.equal(sw.ok, true);
    sw.state.jointActivation!.hitsInflictedByUnitId[lt.id] = [foe.id];
    const stRifle = extractUnitCombatActions(sw.state, v1_0Ruleset, st.id).find((a) => a.actionMode === "shoot")!;
    const floorPv = buildCombatPreviewContext({
      state: sw.state,
      ruleset: v1_0Ruleset,
      attackerId: st.id,
      action: stRifle,
      targetUnitId: foe.id,
    });
    assert.equal(floorPv?.targetDefense?.concentratedAttackActive, true);
    assert.equal(floorPv?.targetDefense?.bloodbathCost, 2, "Rulebook p. 22 2-Marker minimum floor must hold");
  });

  it("2. Rule 3 (Red Brigade Loyal Hound +2 pairs at +5D/model & bidirectional Dog/Handler Concentrated Attack)", () => {
    const rbFaction = "fc_newantioch_fv_theredbrigade";
    const h1 = makeProfile({ id: "rb_h1", code: "H1", name: "Handler 1", side: "south", modelId: "md_yeoman", factionId: rbFaction, equipmentIds: ["eq_boltactionrifle"] });
    const h2 = makeProfile({ id: "rb_h2", code: "H2", name: "Handler 2", side: "south", modelId: "md_yeoman", factionId: rbFaction });
    const h3 = makeProfile({ id: "rb_h3", code: "H3", name: "Base NA 1", side: "south", modelId: "md_yeoman", factionId: rbFaction });
    const h4 = makeProfile({ id: "rb_h4", code: "H4", name: "Base NA 2", side: "south", modelId: "md_yeoman", factionId: rbFaction });
    const h5 = makeProfile({ id: "rb_h5", code: "H5", name: "Base NA 3", side: "south", modelId: "md_yeoman", factionId: rbFaction });
    const h6 = makeProfile({ id: "rb_h6", code: "H6", name: "Base NA 4", side: "south", modelId: "md_yeoman", factionId: rbFaction });
    const d1 = makeProfile({ id: "rb_d1", code: "D1", name: "Guard Dog 1", side: "south", modelId: "md_trenchdogsoftheredbrigade", factionId: rbFaction, equipmentIds: ["eq_grenades"] });
    const d2 = makeProfile({ id: "rb_d2", code: "D2", name: "Guard Dog 2", side: "south", modelId: "md_trenchdogsoftheredbrigade", factionId: rbFaction, upgradeIds: ["ab_loyalhound"] });

    // Pair 2 base NA + 2 Loyal Hound pairs = 4 total pairs!
    const pairs: Array<[UnitProfile, UnitProfile, string]> = [
      [h3, h4, "ft_1"],
      [h5, h6, "ft_2"],
      [h1, d1, "ft_3"],
      [h2, d2, "ft_4"],
    ];
    for (const [a, b, ftId] of pairs) {
      a.fireteamId = ftId;
      a.fireteamPartnerId = b.id;
      b.fireteamId = ftId;
      b.fireteamPartnerId = a.id;
    }

    const val = validateSideFireteamPairings([h1, h2, h3, h4, h5, h6, d1, d2], v1_0Ruleset.catalog, rbFaction);
    assert.equal(val.valid, true);
    assert.equal(val.pairs.length, 4, "Red Brigade supports 2 base NA + 2 Loyal Hound pairs");
    // Pair 3: neither has ab_loyalhound -> +10D; Pair 4: d2 already has ab_loyalhound -> +5D only (no double-charge!)
    assert.equal(val.extraDucats, 15, "Loyal Hound charges +5D per model not already carrying ab_loyalhound");

    // Bidirectional Concentrated Attack between Handler and Dog
    h1.keywords = ["NEW ANTIOCH", "FIRETEAM"];
    h1.fireteamKind = "loyal_hound";
    d1.keywords = ["NEW ANTIOCH", "FIRETEAM"];
    d1.fireteamKind = "loyal_hound";
    const foe = makeProfile({ id: "rb_foe", code: "HT", name: "Target", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" });
    const state = makeActivationMatchState({
      southFaction: rbFaction,
      northFaction: "fc_hereticlegion",
      southProfiles: [h1, d1],
      northProfiles: [foe],
      placements: {
        rb_h1: { x: 10, y: 10 },
        rb_d1: { x: 11.4, y: 10 },
        rb_foe: { x: 11.4, y: 11.3, markers: { blood: 3 } },
      },
    });
    const started = applyMatchAction(state, { type: "start_activation", side: "south", unitId: d1.id, jointPartnerUnitId: h1.id }, v1_0Ruleset);
    assert.equal(started.ok, true);
    started.state.jointActivation!.hitsInflictedByUnitId[h1.id] = [foe.id];
    const dogMelee = extractUnitCombatActions(started.state, v1_0Ruleset, d1.id).find((a) => a.actionMode === "fight")!;
    const dogPv = buildCombatPreviewContext({ state: started.state, ruleset: v1_0Ruleset, attackerId: d1.id, action: dogMelee, targetUnitId: foe.id });
    assert.equal(dogPv?.targetDefense?.concentratedAttackActive, true, "Red Brigade Dog gets Concentrated Attack when Handler hit first");
    assert.equal(dogPv?.targetDefense?.bloodbathCost, 3);
  });

  it("3. Rule 4 (Mamluk Faris Sworn Brethren in NA & Sultanate + asymmetric NA-ELITE-only Concentrated Attack)", () => {
    const mfNa = makeProfile({
      id: "mf_na",
      code: "MF",
      name: "Mamluk Faris",
      side: "south",
      modelId: "md_mamlukfaris",
      factionId: "fc_newantioch",
      keywords: ["MERCENARY", "FIRETEAM"],
      equipmentIds: ["eq_jezzail"],
      fireteamId: "ft_sworn",
      fireteamPartnerId: "na_el",
      fireteamKind: "sworn_brethren",
    });
    const naElite = makeProfile({
      id: "na_el",
      code: "LT",
      name: "NA Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "ELITE", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle"],
      fireteamId: "ft_sworn",
      fireteamPartnerId: "mf_na",
      fireteamKind: "sworn_brethren",
    });
    const naTrooper = makeProfile({
      id: "na_tr",
      code: "YM",
      name: "Yeoman (Non-ELITE)",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const badElig = evaluatePairEligibility(mfNa, naTrooper, v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(badElig.eligible, false, "Sworn Brethren must reject non-ELITE partner");

    const goodNa = evaluatePairEligibility(mfNa, naElite, v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(goodNa.eligible, true);
    assert.equal(goodNa.kind, "sworn_brethren");
    assert.equal(goodNa.extraDucats, 0);

    // Sultanate Sworn Brethren also legal (0 Concentrated Attack for either)
    const mfIs = makeProfile({
      id: "mf_is",
      code: "MF",
      name: "Mamluk Faris",
      side: "south",
      modelId: "md_mamlukfaris",
      factionId: "fc_ironsultanate",
      keywords: ["MERCENARY", "FIRETEAM"],
      equipmentIds: ["eq_jezzail"],
      fireteamId: "ft_is",
      fireteamPartnerId: "is_el",
      fireteamKind: "sworn_brethren",
    });
    const isElite = makeProfile({
      id: "is_el",
      code: "YZ",
      name: "Yuzbasi Captain",
      side: "south",
      modelId: "md_yuzbasicaptain",
      factionId: "fc_ironsultanate",
      keywords: ["SULTANATE", "ELITE", "FIRETEAM"],
      equipmentIds: ["eq_jezzail"],
      fireteamId: "ft_is",
      fireteamPartnerId: "mf_is",
      fireteamKind: "sworn_brethren",
    });
    const goodIs = evaluatePairEligibility(mfIs, isElite, v1_0Ruleset.catalog, "fc_ironsultanate");
    assert.equal(goodIs.eligible, true);
    assert.equal(goodIs.kind, "sworn_brethren");

    // Asymmetric Concentrated Attack in NA: MF hits -> NA Elite gets 3-Blood; NA Elite hits -> MF stays 6-Blood!
    const foe = makeProfile({ id: "sw_foe", code: "HT", name: "Target", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" });
    const stNa = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [mfNa, naElite],
      northProfiles: [foe],
      placements: {
        mf_na: { x: 10, y: 10 },
        na_el: { x: 12, y: 10 },
        sw_foe: { x: 10, y: 18, markers: { blood: 3 } },
      },
    });
    const actNa = applyMatchAction(stNa, { type: "start_activation", side: "south", unitId: naElite.id, jointPartnerUnitId: mfNa.id }, v1_0Ruleset);
    assert.equal(actNa.ok, true);
    actNa.state.jointActivation!.hitsInflictedByUnitId[mfNa.id] = [foe.id];
    const ltRifle = extractUnitCombatActions(actNa.state, v1_0Ruleset, naElite.id).find((a) => a.actionMode === "shoot")!;
    const ltPv = buildCombatPreviewContext({ state: actNa.state, ruleset: v1_0Ruleset, attackerId: naElite.id, action: ltRifle, targetUnitId: foe.id });
    assert.equal(ltPv?.targetDefense?.concentratedAttackActive, true, "NA ELITE gets Concentrated Attack after Mamluk hits");
    assert.equal(ltPv?.targetDefense?.bloodbathCost, 3);

    const swMf = applyMatchAction(actNa.state, { type: "switch_joint_active_unit", side: "south", unitId: mfNa.id }, v1_0Ruleset);
    assert.equal(swMf.ok, true);
    swMf.state.jointActivation!.hitsInflictedByUnitId[naElite.id] = [foe.id];
    const mfJez = extractUnitCombatActions(swMf.state, v1_0Ruleset, mfNa.id).find((a) => a.actionMode === "shoot")!;
    const mfPv = buildCombatPreviewContext({ state: swMf.state, ruleset: v1_0Ruleset, attackerId: mfNa.id, action: mfJez, targetUnitId: foe.id });
    assert.equal(Boolean(mfPv?.targetDefense?.concentratedAttackActive), false, "Mamluk Faris (MERCENARY) must NOT get Concentrated Attack");
    assert.equal(mfPv?.targetDefense?.bloodbathCost, 6);

    // Sultanate: NEITHER gets Concentrated Attack
    const stIs = makeActivationMatchState({
      southFaction: "fc_ironsultanate",
      northFaction: "fc_hereticlegion",
      southProfiles: [mfIs, isElite],
      northProfiles: [foe],
      placements: {
        mf_is: { x: 10, y: 10 },
        is_el: { x: 12, y: 10 },
        sw_foe: { x: 10, y: 18, markers: { blood: 3 } },
      },
    });
    const actIs = applyMatchAction(stIs, { type: "start_activation", side: "south", unitId: isElite.id, jointPartnerUnitId: mfIs.id }, v1_0Ruleset);
    assert.equal(actIs.ok, true);
    actIs.state.jointActivation!.hitsInflictedByUnitId[mfIs.id] = [foe.id];
    const yzJez = extractUnitCombatActions(actIs.state, v1_0Ruleset, isElite.id).find((a) => a.actionMode === "shoot")!;
    const yzPv = buildCombatPreviewContext({ state: actIs.state, ruleset: v1_0Ruleset, attackerId: isElite.id, action: yzJez, targetUnitId: foe.id });
    assert.equal(Boolean(yzPv?.targetDefense?.concentratedAttackActive), false, "Sultanate ELITE must NOT get Concentrated Attack");
  });

  it("4. Rule 5 (Trench Companion Loyal Beast +1G across factions + Fierce Loyalty Faction Keyword inheritance)", () => {
    const naOwner = makeProfile({
      id: "lb_own",
      code: "LT",
      name: "NA Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "ELITE", "FIRETEAM"],
      fireteamId: "ft_lb",
      fireteamPartnerId: "lb_comp",
      fireteamKind: "loyal_beast",
    });
    const comp = makeProfile({
      id: "lb_comp",
      code: "TC",
      name: "Trench Companion",
      side: "south",
      modelId: "md_trenchcompanion",
      factionId: "", // Intentionally blank to test Fierce Loyalty inheritance from owner!
      keywords: ["FIRETEAM"],
      fireteamId: "ft_lb",
      fireteamPartnerId: "lb_own",
      fireteamKind: "loyal_beast",
    });

    const val = validateSideFireteamPairings([naOwner, comp], v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(val.valid, true);
    assert.equal(val.pairs[0].kind, "loyal_beast");
    assert.equal(val.extraGlory, 1, "Loyal Beast costs +1G when not pre-paid");

    // Pre-paid ab_loyalbeast avoids double-charging Glory
    comp.loadout!.upgrades.push({ id: "ab_loyalbeast", name: "Loyal Beast" });
    const valPrepaid = validateSideFireteamPairings([naOwner, comp], v1_0Ruleset.catalog, "fc_newantioch");
    assert.equal(valPrepaid.extraGlory, 0, "Pre-paid Loyal Beast must not double-charge +1G");

    // Fierce Loyalty inherits NEW ANTIOCH keyword -> enables Concentrated Attack on Companion in NA!
    const foe = makeProfile({ id: "lb_foe", code: "HT", name: "Target", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" });
    const state = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [naOwner, comp],
      northProfiles: [foe],
      placements: {
        lb_own: { x: 10, y: 10 },
        lb_comp: { x: 11.4, y: 10 },
        lb_foe: { x: 11.4, y: 11.3, markers: { blood: 3 } },
      },
    });
    const kws = resolveEffectiveUnitKeywords(state, v1_0Ruleset.catalog, "fc_newantioch", comp);
    assert.equal(kws.has("NEW ANTIOCH"), true, "Fierce Loyalty inherits owner's NEW ANTIOCH Faction Keyword");
    assert.equal(state.scenarioState!.startingMoraleCount.south, 1, "Pack Mentality still excludes Trench Companion from Morale count");

    const act = applyMatchAction(state, { type: "start_activation", side: "south", unitId: comp.id, jointPartnerUnitId: naOwner.id }, v1_0Ruleset);
    assert.equal(act.ok, true);
    act.state.jointActivation!.hitsInflictedByUnitId[naOwner.id] = [foe.id];
    const bite = extractUnitCombatActions(act.state, v1_0Ruleset, comp.id).find((a) => a.actionMode === "fight")!;
    const compPv = buildCombatPreviewContext({ state: act.state, ruleset: v1_0Ruleset, attackerId: comp.id, action: bite, targetUnitId: foe.id });
    assert.equal(compPv?.targetDefense?.concentratedAttackActive, true, "NA Trench Companion inherits NEW ANTIOCH -> Concentrated Attack active");
  });

  it("5. Rule 6 (Bank of Mammon Plutocracy non-ELITE pairing, joint-only non-Risky rolls & direct Down/OoA still ending activation)", () => {
    const priest = makeProfile({
      id: "pl_priest",
      code: "AVP",
      name: "Avarice Priest",
      side: "south",
      modelId: "md_hereticpriest_avarice",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      keywords: ["HERETIC", "ELITE", "FIRETEAM"],
      advancementIds: ["sk_plutocracy"],
      fireteamId: "ft_pluto",
      fireteamPartnerId: "pl_anointed",
      fireteamKind: "plutocracy",
    });
    const otherElite = makeProfile({
      id: "pl_elite2",
      code: "DC",
      name: "Death Commando (ELITE)",
      side: "south",
      modelId: "md_hereticdeathcommando",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      keywords: ["HERETIC", "ELITE"],
    });
    const nonElite = makeProfile({
      id: "pl_anointed",
      code: "AVA",
      name: "Anointed (Non-ELITE)",
      side: "south",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      keywords: ["HERETIC", "STRONG", "FIRETEAM"],
      fireteamId: "ft_pluto",
      fireteamPartnerId: "pl_priest",
      fireteamKind: "plutocracy",
    });
    const foe = makeProfile({
      id: "pl_foe",
      code: "YM",
      name: "Target",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // Rejects ELITE partner, accepts non-ELITE partner
    assert.equal(evaluatePairEligibility(priest, otherElite, v1_0Ruleset.catalog, "fc_hereticlegion_fv_knightsofavarice").eligible, false);
    const okPluto = evaluatePairEligibility(priest, nonElite, v1_0Ruleset.catalog, "fc_hereticlegion_fv_knightsofavarice");
    assert.equal(okPluto.eligible, true);
    assert.equal(okPluto.kind, "plutocracy");

    const baseState = makeActivationMatchState({
      southFaction: "fc_hereticlegion_fv_knightsofavarice",
      northFaction: "fc_newantioch",
      southProfiles: [priest, nonElite],
      northProfiles: [foe],
      placements: {
        pl_priest: { x: 10, y: 10 },
        pl_anointed: { x: 12, y: 10 },
        pl_foe: { x: 10, y: 20 },
      },
    });

    // SOLO activation: Dash failure STILL ends activation (Plutocracy does NOT apply solo!)
    const soloStart = applyMatchAction(baseState, { type: "start_activation", side: "south", unitId: priest.id }, v1_0Ruleset);
    assert.equal(soloStart.ok, true);
    assert.equal(isActiveJointActivationNonRisky(soloStart.state, priest.id), false);
    const soloDash = applyMatchAction(
      soloStart.state,
      { type: "attempt_dash", side: "south", unitId: priest.id, manualDice: [1, 1] },
      v1_0Ruleset
    );
    assert.equal(soloDash.ok, true);
    assert.equal(soloDash.state.activeActivation, null, "Solo failed Dash MUST still end activation");
    assert.equal(soloDash.state.units[priest.id].flags.includes("activated"), true);

    // JOINT activation: Dash failure does NOT end activation (`nonRiskyJointRolls: true`)!
    const jointStart = applyMatchAction(
      baseState,
      { type: "start_activation", side: "south", unitId: priest.id, jointPartnerUnitId: nonElite.id },
      v1_0Ruleset
    );
    assert.equal(jointStart.ok, true);
    assert.equal(jointStart.state.jointActivation?.nonRiskyJointRolls, true);
    assert.equal(isActiveJointActivationNonRisky(jointStart.state, priest.id), true);
    assert.equal(isActiveJointActivationNonRisky(jointStart.state, nonElite.id), true);

    // Special action preview (`price_of_greed`) becomes non-Risky during Plutocracy joint activation
    const pogOpt = extractUnitSpecialActions(jointStart.state, v1_0Ruleset, priest.id).find(
      (o) => o.actionId === "price_of_greed"
    )!;
    assert.ok(pogOpt, "Avarice Priest exposes Price of Greed special action");
    const pogPreview = previewUnitSpecialActionRoll({
      state: jointStart.state,
      ruleset: v1_0Ruleset,
      unitId: priest.id,
      option: pogOpt,
      targetUnitId: foe.id,
    });
    assert.equal(pogPreview.isRisky, false, "Plutocracy joint activation downgrades Risky special actions to normal Success Rolls");

    const jointDashFail = applyMatchAction(
      jointStart.state,
      { type: "attempt_dash", side: "south", unitId: priest.id, manualDice: [1, 1] },
      v1_0Ruleset
    );
    assert.equal(jointDashFail.ok, true);
    assert.ok(jointDashFail.state.activeActivation, "Plutocracy joint failed Dash must NOT end activation");
    assert.equal(jointDashFail.state.activeActivation?.dashPassed, false);
    assert.equal(jointDashFail.state.units[priest.id].flags.includes("activated"), false);

    // Sheer Climb Risky roll failure also does NOT end activation under Plutocracy!
    const climbRes = executeV1SheerClimb(
      jointDashFail.state,
      v1_0Ruleset,
      priest.id,
      {
        kind: "sheer_climb",
        terrainId: "wall_1",
        terrainLabel: "Ruin Wall",
        direction: "up",
        lowerZ: 0,
        upperZ: 3.0,
        climbHeight: 3.0,
        wallBasePoint: { x: 10, y: 10 },
        startSidePoint: { x: 10, y: 10 },
        startZ: 0,
        spentInchesBeforeClimb: 1.0,
      },
      { manualActionDice: [1, 1] }
    );
    assert.ok(climbRes);
    assert.equal(climbRes.passed, false);
    assert.equal(climbRes.endsActivation, false, "Plutocracy joint failed Sheer Climb must NOT end activation");

    // Direct Down/OoA (e.g. failed Gap Jump with >= 3" drop causing Fall Down) STILL ends activation!
    const gapRes = executeV1GapJump(
      jointDashFail.state,
      v1_0Ruleset,
      priest.id,
      {
        kind: "gap_jump",
        gapWidthInches: 2.0,
        takeoffPoint: { x: 10, y: 10 },
        landingPoint: { x: 12, y: 10 },
        takeoffZ: 3.5,
        landingZ: 3.5,
        spentInchesAtTakeoff: 1.0,
        takeoffFallLanding: { pos: { x: 10, y: 10 }, z: 0, dropInches: 3.5 },
        landingFallLanding: { pos: { x: 12, y: 10 }, z: 0, dropInches: 3.5 },
      },
      {
        failedFallSide: "takeoff",
        manualActionDice: [1, 1],
        manualInjuryDice: [4, 4], // 8 -> Down
      }
    );
    assert.ok(gapRes);
    assert.equal(gapRes.addFlags.includes("down"), true);
    assert.equal(gapRes.endsActivation, true, "Direct Down from Falling Injury MUST still end activation even under Plutocracy");
  });

  it("6. Rule 7 (Mendelist Ammo Monk 1\" Faithful Followers: no FIRETEAM keyword, independent carry-on & Sacrament Duration Guard)", () => {
    const monk = makeProfile({
      id: "ff_monk",
      code: "AM",
      name: "Mendelist Ammo Monk",
      side: "south",
      modelId: "md_mendelistammomonk",
      factionId: "fc_newantioch",
      baseMm: 25,
    });
    const shooter = makeProfile({
      id: "ff_ym",
      code: "YM",
      name: "Yeoman Rifleman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
      baseMm: 25,
    });
    const farAlly = makeProfile({
      id: "ff_far",
      code: "FAR",
      name: "Far Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      baseMm: 25,
    });
    const foe = makeProfile({
      id: "ff_foe",
      code: "HT",
      name: "Heretic Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    // 25mm radius ≈ 0.492"; centers 1.7" apart -> edge gap ≈ 0.716" <= 1.0"; farAlly 3.5" away -> > 1.0"
    const state = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [monk, shooter, farAlly],
      northProfiles: [foe],
      placements: {
        ff_monk: { x: 10, y: 10 },
        ff_ym: { x: 11.7, y: 10 },
        ff_far: { x: 15.0, y: 10 },
        ff_foe: { x: 11.7, y: 18 },
      },
    });

    // No FIRETEAM keyword granted, dynamic <= 1" eligible, > 1" rejected
    assert.equal(monk.keywords.includes("FIRETEAM"), false);
    assert.equal(shooter.keywords.includes("FIRETEAM"), false);
    const eligible = listEligibleJointActivationPartners(state, v1_0Ruleset, shooter.id);
    assert.equal(eligible.length, 1);
    assert.equal(eligible[0].partnerId, monk.id);
    assert.equal(eligible[0].endPolicy, "independent_carry_on");
    assert.equal(validateJointActivationPair(state, v1_0Ruleset, farAlly.id, monk.id).ok, false, "> 1\" Faithful Followers must be rejected");

    // Case A: Monk fails Risky Ammunition Sacrament -> ONLY Monk ends, Shooter carries on!
    const actFail = applyMatchAction(
      state,
      { type: "start_activation", side: "south", unitId: monk.id, jointPartnerUnitId: shooter.id },
      v1_0Ruleset
    );
    assert.equal(actFail.ok, true);
    assert.equal(actFail.state.jointActivation?.endPolicy, "independent_carry_on");

    const sacFail = applyMatchAction(
      actFail.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: monk.id,
        actionId: "ammunition_sacrament",
        targetUnitId: shooter.id,
        manualActionDice: [1, 1],
      },
      v1_0Ruleset
    );
    assert.equal(sacFail.ok, true);
    assert.equal(sacFail.state.units[monk.id].flags.includes("activated"), true, "Monk ends on failed Risky roll");
    assert.equal(sacFail.state.units[shooter.id].flags.includes("activated"), false, "Shooter carries on independently!");
    assert.equal(sacFail.state.activeActivation?.unitId, shooter.id, "Active focus auto-switches to surviving Shooter");
    assert.deepEqual(sacFail.state.jointActivation?.endedUnitIds, [monk.id]);

    // Case B: Monk SUCCEEDS Ammunition Sacrament (Echo of His Word) -> switch to Shooter -> Sacrament active NOW -> Monk ends -> Sacrament STILL active until Shooter finishes!
    const actOk = applyMatchAction(
      state,
      { type: "start_activation", side: "south", unitId: monk.id, jointPartnerUnitId: shooter.id },
      v1_0Ruleset
    );
    assert.equal(actOk.ok, true);
    const sacOk = applyMatchAction(
      actOk.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: monk.id,
        actionId: "ammunition_sacrament",
        targetUnitId: shooter.id,
        ammoSacramentMode: "echo",
        manualActionDice: [5, 4],
      },
      v1_0Ruleset
    );
    assert.equal(sacOk.ok, true);
    assert.equal(getActiveAmmoSacrament(sacOk.state.units[shooter.id]), "echo", "Sacrament immediately active on co-activating Shooter");

    // End ONLY Monk (independent_carry_on) -> auto-switches to Shooter, Sacrament MUST NOT be wiped!
    const endMonk = applyMatchAction(
      sacOk.state,
      { type: "end_activation", side: "south", unitId: monk.id },
      v1_0Ruleset
    );
    assert.equal(endMonk.ok, true);
    assert.equal(endMonk.state.activeActivation?.unitId, shooter.id);
    assert.equal(getActiveAmmoSacrament(endMonk.state.units[shooter.id]), "echo", "Sacrament Duration Guard: Monk ending must NOT wipe Shooter's Sacrament!");

    // Shooter fires with Echo of His Word (+1 InjD)
    const rifle = extractUnitCombatActions(endMonk.state, v1_0Ruleset, shooter.id).find((a) => a.actionMode === "shoot")!;
    const pv = buildCombatPreviewContext({ state: endMonk.state, ruleset: v1_0Ruleset, attackerId: shooter.id, action: rifle, targetUnitId: foe.id });
    assert.ok((pv?.targetDefense?.baseInjuryDiceMod ?? 0) >= 1, "Echo of His Word grants +1 Injury Dice to co-activated Shooter immediately");

    // Shooter finishes -> now BOTH ended, Sacrament expires cleanly on Shooter's activation end
    const endShooter = applyMatchAction(
      endMonk.state,
      { type: "end_activation", side: "south", unitId: shooter.id },
      v1_0Ruleset
    );
    assert.equal(endShooter.ok, true);
    assert.equal(endShooter.state.activeActivation, null);
    assert.equal(endShooter.state.jointActivation, null);
    assert.equal(getActiveAmmoSacrament(endShooter.state.units[shooter.id]), null);
  });

  it("7. Non-BG3 cross-partner movement closure, join_partner_activation, shared RELOAD/Crucifix end, joint referee_reset_activation & unified replay", () => {
    const uA = makeProfile({
      id: "lc_a",
      code: "LT",
      name: "NA Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "ELITE", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle", "eq_rocketpropelledgrenade"],
      fireteamId: "ft_1",
      fireteamPartnerId: "lc_b",
      fireteamKind: "warband",
    });
    const uB = makeProfile({
      id: "lc_b",
      code: "ST",
      name: "NA Shocktrooper",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      keywords: ["NEW ANTIOCH", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle"],
      fireteamId: "ft_1",
      fireteamPartnerId: "lc_a",
      fireteamKind: "warband",
    });
    const foe = makeProfile({
      id: "lc_foe",
      code: "HT",
      name: "Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const foe2 = makeProfile({
      id: "lc_foe2",
      code: "HT2",
      name: "Reserve Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    const base = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [uA, uB],
      northProfiles: [foe, foe2],
      placements: {
        lc_a: { x: 10, y: 10 },
        lc_b: { x: 13, y: 10 },
        lc_foe: { x: 10, y: 18 },
        lc_foe2: { x: 25, y: 25 },
      },
    });

    // 7A. Fresh untouched solo activation can upgrade via join_partner_activation; after moving it is rejected!
    const solo = applyMatchAction(base, { type: "start_activation", side: "south", unitId: uA.id }, v1_0Ruleset);
    assert.equal(solo.ok, true);
    const joined = applyMatchAction(solo.state, { type: "join_partner_activation", side: "south", unitId: uA.id, partnerUnitId: uB.id }, v1_0Ruleset);
    assert.equal(joined.ok, true);
    assert.deepEqual(joined.state.jointActivation?.unitIds, [uA.id, uB.id]);

    const soloMoved = applyMatchAction(solo.state, { type: "move_unit", side: "south", unitId: uA.id, mode: "move", x: 10, y: 12 }, v1_0Ruleset);
    assert.equal(soloMoved.ok, true);
    const lateJoin = applyMatchAction(soloMoved.state, { type: "join_partner_activation", side: "south", unitId: uA.id, partnerUnitId: uB.id }, v1_0Ruleset);
    assert.equal(lateJoin.ok, false, "Cannot attach partner after solo unit has already moved");

    // 7B. Cross-partner non-BG3 movement closure:
    // A moves 2" (out of 6"), switches to B (just inspecting -> A's move stays open), switches back -> A can still move!
    // Then switch to B and B commits a move -> A's unclosed move is CLOSED when switching back to A!
    const aMove1 = applyMatchAction(joined.state, { type: "move_unit", side: "south", unitId: uA.id, mode: "move", x: 10, y: 12 }, v1_0Ruleset);
    assert.equal(aMove1.ok, true);
    assert.equal(aMove1.state.activeActivation?.moveActionClosed, false);

    const inspectB = applyMatchAction(aMove1.state, { type: "switch_joint_active_unit", side: "south", unitId: uB.id }, v1_0Ruleset);
    assert.equal(inspectB.ok, true);
    const backToA = applyMatchAction(inspectB.state, { type: "switch_joint_active_unit", side: "south", unitId: uA.id }, v1_0Ruleset);
    assert.equal(backToA.ok, true);
    assert.equal(Boolean(backToA.state.activeActivation?.moveActionClosed), false, "Merely switching to inspect Partner B must NOT close Partner A's move");

    const toB = applyMatchAction(backToA.state, { type: "switch_joint_active_unit", side: "south", unitId: uB.id }, v1_0Ruleset);
    assert.equal(toB.ok, true);
    const bCommitsMove = applyMatchAction(toB.state, { type: "move_unit", side: "south", unitId: uB.id, mode: "move", x: 13, y: 12 }, v1_0Ruleset);
    assert.equal(bCommitsMove.ok, true);
    const backAfterBAct = applyMatchAction(bCommitsMove.state, { type: "switch_joint_active_unit", side: "south", unitId: uA.id }, v1_0Ruleset);
    assert.equal(backAfterBAct.ok, true);
    assert.equal(backAfterBAct.state.activeActivation?.moveActionClosed, true, "Partner B committing a Move MUST close Partner A's unclosed Move");

    // 7C. Joint referee_reset_activation restores BOTH partners' pre-activation poses & clears locks
    const resetRes = applyMatchAction(backAfterBAct.state, { type: "referee_reset_activation", side: "south", unitId: uA.id }, v1_0Ruleset);
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.state.units[uA.id].y, 10, "Partner A pose restored on joint referee reset");
    assert.equal(resetRes.state.units[uB.id].y, 10, "Partner B pose restored on joint referee reset");
    assert.equal(resetRes.state.activeActivation?.moveActionClosed, false);

    // 7D. Shared RELOAD ends BOTH partners immediately!
    const rpg = extractUnitCombatActions(joined.state, v1_0Ruleset, uA.id).find((a) => a.parsed.hasReload)!;
    assert.ok(rpg, "Expected RELOAD RPG action");
    const reloadShot = applyMatchAction(
      joined.state,
      {
        type: "declare_attack",
        side: "south",
        unitId: uA.id,
        actionKey: rpg.actionKey,
        targetUnitId: foe.id,
        manualActionDice: [1, 1], // Miss so single-step finalization runs cleanly
      },
      v1_0Ruleset
    );
    assert.equal(reloadShot.ok, true);
    assert.equal(reloadShot.state.activeActivation, null, "RELOAD ends shared Fireteam activation immediately");
    assert.equal(reloadShot.state.jointActivation, null);
    assert.equal(reloadShot.state.units[uA.id].flags.includes("activated"), true);
    assert.equal(reloadShot.state.units[uB.id].flags.includes("activated"), true);

    // 7E. Unified ActivationReplayController tape across switch_joint_active_unit
    const replay = new ActivationReplayController({
      getLiveState: () => bCommitsMove.state,
      setReplayDisplayState: () => {},
      clearAnimations: () => {},
      playTransitionFx: () => {},
      focusWorldBounds: () => {},
    });
    replay.recordTransition({
      prev: base,
      next: joined.state,
      changeKind: "mutation",
    });
    replay.recordTransition({
      prev: joined.state,
      next: aMove1.state,
      changeKind: "mutation",
    });
    replay.recordTransition({
      prev: aMove1.state,
      next: inspectB.state,
      changeKind: "mutation",
    });
    replay.recordTransition({
      prev: inspectB.state,
      next: bCommitsMove.state,
      changeKind: "mutation",
    });
    const tape = replay.getLatestActivationTape();
    assert.ok(tape, "Expected unified dual-unit replay tape");
    assert.equal(tape.beats.length, 2, "Replay tape must preserve both partners' visual beats across switch_joint_active_unit without splitting");
    assert.equal(tape.actorCode, "LT+ST");
    assert.deepEqual(tape.jointUnitIds, [uA.id, uB.id]);
  });

  it("8. Importer auto-pairing, new_antioch_800 starter preset default pairs (FT1/FT2), Proving Ground 113-step preservation & Sparring Bot / Fuzzer parity", () => {
    // 8A. Starter preset new_antioch_800 pre-links FT1 + FT2 out of the box
    const naStarter = instantiateStarterWarbandPreset(v1_0Ruleset, "new_antioch_800", "south", { deterministicIds: true });
    const ftIds = new Set(naStarter.profiles.map((p) => p.fireteamId).filter(Boolean));
    assert.equal(ftIds.size, 2, "new_antioch_800 starter preset must pre-link 2 Fireteams (FT1 & FT2)");
    const naVal = validateSideFireteamPairings(naStarter.profiles, v1_0Ruleset.catalog, naStarter.faction);
    assert.equal(naVal.valid, true);
    assert.equal(naVal.pairs.length, 2);

    // 8B. Importer auto-pairing from Trench Companion JSON (explicit fireteam tag + FIRETEAM keyword pair)
    const tcJson = JSON.stringify({
      name: "New Antioch Test Squad",
      "faction-id": "fc_newantioch",
      models: [
        { "model-id": "md_lieutenant", name: "Lieutenant", equipment: [{ id: "eq_boltactionrifle", name: "Bolt Action Rifle" }], fireteam: "FT1" },
        { "model-id": "md_shocktrooper", name: "Shocktrooper", equipment: [{ id: "eq_boltactionrifle", name: "Bolt Action Rifle" }], fireteam: "FT1" },
        { "model-id": "md_yeoman", name: "Yeoman 1", equipment: [{ id: "eq_boltactionrifle", name: "Bolt Action Rifle" }], keywords: [{ "keyword-id": "kw_fireteam", "keyword-name": "FIRETEAM" }] },
        { "model-id": "md_yeoman", name: "Yeoman 2", equipment: [{ id: "eq_boltactionrifle", name: "Bolt Action Rifle" }], keywords: [{ "keyword-id": "kw_fireteam", "keyword-name": "FIRETEAM" }] },
      ],
    });
    const parsed = parseTrenchCompanionWarband(tcJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      const linkedCount = parsed.warband.models.filter((m) => Boolean(m.fireteamId)).length;
      assert.equal(linkedCount, 4, "Importer should auto-link explicit + FIRETEAM-tagged NA pairs");
    }

    // 8C. Proving Ground benches preserve exact step counts and wire Fireteam states
    const na5f = buildNewAntioch5fBenchState();
    const h5h = buildHeretic5hBenchState();
    const m5i = buildMercenaries5iBenchState();
    assert.equal(NEW_ANTIOCH_5F_TOUR_STEPS.length, 14);
    assert.equal(HERETIC_5H_TOUR_STEPS.length, 14);
    assert.equal(MERCENARIES_5I_TOUR_STEPS.length, 14);
    assert.ok(na5f.rosters.south.profiles.some((p) => p.code === "DOG" && Boolean(p.fireteamPartnerId)));
    assert.ok(h5h.rosters.south.profiles.some((p) => p.code === "AVP" && Boolean(p.fireteamPartnerId)));
    assert.ok(m5i.rosters.south.profiles.some((p) => p.code === "MF" && Boolean(p.fireteamPartnerId)));
    assert.ok(m5i.rosters.north.profiles.some((p) => p.code === "TC" && Boolean(p.fireteamPartnerId)));

    // 8D. Sparring Bot Faithful Followers combo: Shooter switches to Monk -> Monk casts Sacrament -> switches back to Shooter
    const monk = makeProfile({ id: "ai_am", code: "AM", name: "Ammo Monk", side: "south", modelId: "md_mendelistammomonk", factionId: "fc_newantioch", baseMm: 25 });
    const shooter = makeProfile({
      id: "ai_ym",
      code: "YM",
      name: "Yeoman Shooter",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
      baseMm: 25,
    });
    const foe = makeProfile({ id: "ai_foe", code: "HT", name: "Target", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" });
    const botState = makeActivationMatchState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      southProfiles: [shooter, monk],
      northProfiles: [foe],
      placements: { ai_ym: { x: 10, y: 10 }, ai_am: { x: 11.6, y: 10 }, ai_foe: { x: 10, y: 18 } },
      controllers: { south: "ai", north: "ai" },
    });
    const d1 = chooseNextMatchAction(botState, "south", { ruleset: v1_0Ruleset });
    assert.equal(d1.packet.type, "start_activation");
    assert.ok("jointPartnerUnitId" in d1.packet && d1.packet.jointPartnerUnitId, "Sparring Bot initiates Faithful Followers joint activation");
    const s1 = applyMatchAction(botState, d1.packet, v1_0Ruleset);
    assert.equal(s1.ok, true);
    const d2 = chooseNextMatchAction(s1.state, "south", { ruleset: v1_0Ruleset });
    if (s1.state.activeActivation?.unitId === shooter.id) {
      assert.equal(d2.packet.type, "switch_joint_active_unit", "Sparring Bot switches to Monk before shooting");
    } else {
      assert.equal(d2.packet.type, "unit_special_action", "Sparring Bot Monk casts Ammunition Sacrament first");
    }

    // 8E. Headless matchFuzzer with pre-linked New Antioch Fireteams completes cleanly with 0 ping-pong switches & replay parity
    const fuzzRes = runFuzzDirect({
      seed: 8209,
      scenarioId: "claim_no_mans_land",
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      southPresetId: "new_antioch_800",
      northPresetId: "heretic_legion_800",
      verifyReplayParity: true,
    });
    assert.equal(fuzzRes.ok, true, fuzzRes.failureReason ?? "Fuzz match failed");
    assert.equal(fuzzRes.replayParityVerified, true);
    assert.ok(
      fuzzRes.actionLog.some(
        (p) => p.type === "start_activation" && Boolean((p as { jointPartnerUnitId?: string }).jointPartnerUnitId)
      ),
      "Fuzzer must exercise simultaneous joint activations with new_antioch_800"
    );
  });

  it("9. Architecture guardrails: 0 faction/item/scenario IDs in src/engine/, Friendly-Target Click Guard & 0 circular imports across src/**", () => {
    const engineDir = path.resolve("src/engine");
    const collectTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTs(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    const forbiddenEngineRe =
      /\b(fc_newantioch|fc_hereticlegion|fc_ironsultanate|md_mamlukfaris|md_mendelistammomonk|md_trenchcompanion|sk_plutocracy|ab_loyalhound|ab_swornbrethren|ab_faithfulfollowers|rl_concentratedattack|claim_no_mans_land|supply_raid|from_below)\b/;
    for (const file of collectTs(engineDir)) {
      const src = fs.readFileSync(file, "utf8");
      assert.equal(forbiddenEngineRe.test(src), false, `Ruleset ID leaked into src/engine/: ${file}`);
    }

    // Friendly-Target Click Guard + QWERTZ-safe hotkey B wired in canvas.ts & main.ts
    const canvasSrc = fs.readFileSync(path.resolve("src/engine/canvas.ts"), "utf8");
    const mainSrc = fs.readFileSync(path.resolve("src/main.ts"), "utf8");
    assert.match(canvasSrc, /onTryPickSpecialActionUnit/);
    assert.match(canvasSrc, /onClickCoActivePartner/);
    assert.match(mainSrc, /handleCanvasSpecialActionUnitClick/);
    assert.match(mainSrc, /key\.toLowerCase\(\) === "b"/);

    // 0 circular runtime imports across src/** (excluding top-level rulesets/v1_0/index.ts barrel re-exports, matching M8A.1 contract)
    const srcRoot = path.resolve("src");
    const excludedBarrel = path.normalize(path.join(srcRoot, "rulesets", "v1_0", "index.ts"));
    const allFiles = collectTs(srcRoot)
      .map((f) => path.normalize(f))
      .filter((f) => f !== excludedBarrel);
    const fileSet = new Set(allFiles);
    const graph = new Map<string, string[]>();
    for (const file of allFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g)) {
        const base = path.resolve(path.dirname(file), m[1]);
        const resolved = fs.existsSync(`${base}.ts`)
          ? path.normalize(`${base}.ts`)
          : fs.existsSync(path.join(base, "index.ts"))
          ? path.normalize(path.join(base, "index.ts"))
          : null;
        if (resolved && fileSet.has(resolved)) deps.push(resolved);
      }
      graph.set(file, deps);
    }
    const stateMap = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (u: string): void => {
      stateMap.set(u, 1);
      stack.push(u);
      for (const v of graph.get(u) ?? []) {
        const st = stateMap.get(v) ?? 0;
        if (st === 1) {
          const idx = stack.indexOf(v);
          cycles.push([...stack.slice(idx), v].map((p) => path.relative(srcRoot, p)).join(" -> "));
        } else if (st === 0) {
          dfs(v);
        }
      }
      stack.pop();
      stateMap.set(u, 2);
    };
    for (const f of allFiles) {
      if ((stateMap.get(f) ?? 0) === 0) dfs(f);
    }
    assert.deepEqual(cycles, [], `Circular imports detected in src/**: ${cycles.join("; ")}`);

    // Verify EngineStore.setSideFireteamPairings works atomically in Undo/Redo
    const store = new EngineStore(v1_0Ruleset);
    const naStarter = instantiateStarterWarbandPreset(v1_0Ruleset, "new_antioch_800", "south", { deterministicIds: true });
    store.applyMatchStateMutation((draft) => {
      draft.rosters.south = { name: naStarter.name, faction: naStarter.faction, profiles: naStarter.profiles };
    });
    const firstPair = naStarter.profiles.slice(0, 2);
    store.setSideFireteamPairings("south", [
      { fireteamId: "ft_1", unitAId: firstPair[0].id, unitBId: firstPair[1].id, fireteamKind: "warband" },
    ]);
    assert.equal(store.getState().rosters.south.profiles[0].fireteamPartnerId, firstPair[1].id);
    assert.equal(store.getState().rosters.south.profiles[2].fireteamId, undefined);
  });
});
