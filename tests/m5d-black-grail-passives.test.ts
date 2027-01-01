import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  BLACK_GRAIL_BAKED_IDS,
  BLACK_GRAIL_CAMPAIGN_IDS,
  BLACK_GRAIL_SCRIPTED_IDS,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeStandardMoveAllowance,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  evaluateStartOfActivationHooks,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getOpponentSpendableSuccessRollMax,
  getTargetInjuryMarkerPool,
  resolveEffectiveUnitKeywords,
  unitHasFreeStandUpFromDown,
  unitStandsUpWithoutPenalty,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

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
  keywords?: string[];
  equipmentIds?: string[];
  abilityIds?: string[];
  upgradeIds?: string[];
  purchasedUpgrades?: string[];
}): UnitProfile {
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
    purchasedUpgrades: opts.purchasedUpgrades,
    stats: {
      rangedDice: opts.rangedDice !== undefined ? opts.rangedDice : 0,
      meleeDice: opts.meleeDice !== undefined ? opts.meleeDice : 0,
      armour: opts.armour ?? 0,
    },
    loadout: {
      equipment: (opts.equipmentIds ?? []).map((id) => ({ id, name: cat.equipment[id]?.name ?? id })),
      abilities: (opts.abilityIds ?? []).map((id) => ({ id, name: cat.abilities[id]?.name ?? id })),
      upgrades: (opts.upgradeIds ?? []).map((id) => ({ id, name: cat.upgrades[id]?.name ?? id })),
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
  units: Array<{ profile: UnitProfile; x: number; y: number; z?: number; markers?: Record<string, number>; flags?: string[] }>;
}): MatchState {
  const s = createBlankMatchState(ruleset);
  s.turn = opts.turn ?? 1;
  s.activeSide = "south";
  s.rosters.south.faction = opts.southFaction ?? "fc_cultoftheblackgrail";
  s.rosters.north.faction = opts.northFaction ?? "fc_newantioch";
  s.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 554,
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    provingGround: opts.provingGround ?? true,
  };
  s.scenarioState = {
    phase: "activation",
    startingMoraleCount: { south: 0, north: 0 },
    initiative: {
      turn: s.turn,
      standingCounts: { south: 0, north: 0 },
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
  for (const entry of opts.units) {
    s.rosters[entry.profile.side].profiles.push(entry.profile);
    s.units[entry.profile.id] = {
      x: entry.x, y: entry.y, z: entry.z ?? 0, rot: 0,
      markers: { ...(entry.markers ?? {}) },
      flags: [...(entry.flags ?? [])],
    };
  }
  return s;
}

describe("Milestone 5D: Cult of the Black Grail, Dirge & Great Hunger Passives", () => {
  it("1. INFECTION MARKERS routing: Plague Blade, Beelzebub's Axe, Putrid Shotgun, Infested Rifle, Black Spot Rifle, Hound Infested Carcasses & Herald Infected Proboscis", () => {
    const knight = makeUnit({
      id: "s_pk", code: "PK", side: "south", modelId: "md_plagueknight",
      equipmentIds: ["eq_plagueblade", "eq_beelzebubsaxe", "eq_putridshotgun", "eq_infestedrifle", "eq_blackspotrifle"],
      keywords: ["BLACK GRAIL", "ELITE", "STRONG"],
    });
    const houndInfected = makeUnit({
      id: "s_hd1", code: "HD1", side: "south", modelId: "md_houndsoftheblackgrail",
      upgradeIds: ["up_infestedcarcasses"], keywords: ["BLACK GRAIL"],
    });
    const houndPlain = makeUnit({
      id: "s_hd2", code: "HD2", side: "south", modelId: "md_houndsoftheblackgrail",
      keywords: ["BLACK GRAIL"],
    });
    const herald = makeUnit({
      id: "s_hr", code: "HR", side: "south", modelId: "md_heraldofbeelzebub",
      keywords: ["BLACK GRAIL", "FLYING"],
    });
    const yeoman = makeUnit({
      id: "n_y", code: "YEO", side: "north", modelId: "md_yeoman",
      keywords: ["NEW ANTIOCH"],
    });

    const board = makeBoard({
      units: [
        { profile: knight, x: 10, y: 10 },
        { profile: houndInfected, x: 10, y: 12 },
        { profile: houndPlain, x: 10, y: 14 },
        { profile: herald, x: 12, y: 10, markers: { blood: 2 } },
        { profile: yeoman, x: 11.4, y: 10 },
      ],
    });

    const pkActions = extractUnitCombatActions(board, ruleset, knight.id, { ignoreActivationLocks: true });
    // Plague Blade -> INFECTION MARKERS (not Blood)
    const plagueBlade = pkActions.find((a) => a.sourceId === "eq_plagueblade")!;
    assert.equal(plagueBlade.parsed.hasInfectionMarkers, true);
    const pbRes = executeCombatSubAttack({
      state: board, ruleset, attackerId: knight.id, action: plagueBlade, targetUnitId: yeoman.id,
      manualActionDice: [4, 4], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [3, 3] } }, // Minor Hit -> 1 Infection
    });
    const pbDelta = pbRes.unitDeltas.find((d) => d.unitId === yeoman.id)!;
    assert.equal(pbDelta.markerDeltas.infection, 1, "Plague Blade places 1 Infection Marker");
    assert.equal(pbDelta.markerDeltas.blood ?? 0, 0, "Plague Blade does not place Blood");

    // Beelzebub's Axe -> +2 INJURY DICE + HEAVY + INFECTION MARKERS
    const bAxe = pkActions.find((a) => a.sourceId === "eq_beelzebubsaxe")!;
    assert.equal(bAxe.parsed.injuryDiceMod, 2);
    assert.equal(bAxe.parsed.hasHeavy, true);
    assert.equal(bAxe.parsed.hasInfectionMarkers, true);
    const baRes = executeCombatSubAttack({
      state: board, ruleset, attackerId: knight.id, action: bAxe, targetUnitId: yeoman.id,
      manualActionDice: [4, 4], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [1, 1, 3, 4] } }, // 7 -> Down (+1 Infection)
    });
    assert.equal(baRes.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.infection, 1);

    // Putrid Shotgun -> +1D Attack + ASSAULT + INFECTION MARKERS (needs unengaged board)
    const rangedBoard = makeBoard({
      units: [{ profile: knight, x: 10, y: 10 }, { profile: yeoman, x: 15, y: 10 }],
    });
    const rangedActions = extractUnitCombatActions(rangedBoard, ruleset, knight.id, { ignoreActivationLocks: true });
    const putrid = rangedActions.find((a) => a.sourceId === "eq_putridshotgun")!;
    assert.equal(putrid.parsed.actionDiceMod, 1);
    assert.equal(putrid.parsed.hasAssault, true);
    assert.equal(putrid.parsed.hasInfectionMarkers, true);
    const putridRes = executeCombatSubAttack({
      state: rangedBoard, ruleset, attackerId: knight.id, action: putrid, targetUnitId: yeoman.id,
      manualActionDice: [4, 4, 2], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(putridRes.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.infection, 1);

    // Black Spot Rifle -> base INFECTION MARKERS works while eq_blackspotrifle stays excluded from allowlist
    const blackSpot = rangedActions.find((a) => a.sourceId === "eq_blackspotrifle")!;
    assert.equal(blackSpot.parsed.hasInfectionMarkers, true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_blackspotrifle"), false);

    // Corruption Belcher -> FLAMETHROWER, GAS, IGNORE ARMOUR (v1.1 Compendium p. 8)
    const belcherKnight = makeUnit({ id: "s_cb", code: "CB", side: "south", modelId: "md_plagueknight", equipmentIds: ["eq_corruptionbelcher"], keywords: ["BLACK GRAIL", "ELITE"] });
    const belcherBoard = makeBoard({ units: [{ profile: belcherKnight, x: 10, y: 10 }, { profile: yeoman, x: 15, y: 10 }] });
    const belcher = extractUnitCombatActions(belcherBoard, ruleset, belcherKnight.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_corruptionbelcher")!;
    assert.equal(belcher.parsed.hasFlamethrower, true);
    assert.equal(belcher.parsed.hasGas, true);
    assert.equal(belcher.parsed.hasIgnoreArmour, true);

    // Infested Rifle -> Blood on normal hit, Infection on Critical Success (`Semi-Sentient Bullets`)
    const infestedRifle = rangedActions.find((a) => a.sourceId === "eq_infestedrifle")!;
    const irNormal = executeCombatSubAttack({
      state: rangedBoard, ruleset, attackerId: knight.id, action: infestedRifle, targetUnitId: yeoman.id,
      manualActionDice: [4, 4], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(irNormal.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.blood, 1);
    assert.equal(irNormal.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.infection ?? 0, 0);
    const irCrit = executeCombatSubAttack({
      state: rangedBoard, ruleset, attackerId: knight.id, action: infestedRifle, targetUnitId: yeoman.id,
      manualActionDice: [6, 6], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [2, 3, 3] } },
    });
    assert.equal(irCrit.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.infection, 1);
    assert.equal(irCrit.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.blood ?? 0, 0);

    // Grail Hound: Infested Carcasses adds INFECTION MARKERS ONLY when purchased!
    const hdBoard = makeBoard({
      units: [
        { profile: houndInfected, x: 10, y: 10 },
        { profile: houndPlain, x: 10, y: 12 },
        { profile: yeoman, x: 11.4, y: 10 },
      ],
    });
    const hdInfAct = extractUnitCombatActions(hdBoard, ruleset, houndInfected.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    assert.equal(hdInfAct.parsed.hasInfectionMarkers, true, "Purchased Infested Carcasses adds INFECTION MARKERS");
    const hdPlainAct = extractUnitCombatActions(hdBoard, ruleset, houndPlain.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    assert.equal(hdPlainAct.parsed.hasInfectionMarkers, false, "Unpurchased Hound must NOT get free Infested Carcasses");

    // Herald Infected Proboscis: penalty-free unarmed Infection + removes 1 Blood from Herald on inflicting Infection on non-BLACK GRAIL enemy
    const hrAct = extractUnitCombatActions(board, ruleset, herald.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_infectedproboscis")!;
    assert.equal(hrAct.parsed.actionDiceMod, 0, "No unarmed -1D penalty");
    assert.equal(hrAct.parsed.injuryDiceMod, 0, "No unarmed -1 InjD penalty");
    assert.equal(hrAct.parsed.hasInfectionMarkers, true);
    const hrRes = executeCombatSubAttack({
      state: board, ruleset, attackerId: herald.id, action: hrAct, targetUnitId: yeoman.id,
      manualActionDice: [4, 4], perTargetDecisions: { [yeoman.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(hrRes.unitDeltas.find((d) => d.unitId === yeoman.id)?.markerDeltas.infection, 1);
    assert.equal(hrRes.unitDeltas.find((d) => d.unitId === herald.id)?.markerDeltas.blood, -1, "Herald removes 1 Blood on placing Infection");
  });

  it("2. Activation Infection ticks, Disease Carrier, Broken Crown, Proving Ground guard & Ctrl+Z Undo rollback", () => {
    const hound = makeUnit({ id: "s_hd", code: "HD", side: "south", modelId: "md_houndsoftheblackgrail", keywords: ["BLACK GRAIL"] });
    const crownBearer = makeUnit({
      id: "s_ex", code: "EX", side: "south", modelId: "md_plagueknight_executor",
      equipmentIds: ["eq_brokencrown"], keywords: ["BLACK GRAIL", "ELITE"],
    });
    const enemyNear = makeUnit({ id: "n_e1", code: "E1", side: "north", modelId: "md_yeoman", keywords: ["NEW ANTIOCH"] });
    const enemyFar = makeUnit({ id: "n_e2", code: "E2", side: "north", modelId: "md_yeoman", keywords: ["NEW ANTIOCH"] });

    // Base radii: 32mm = 0.6299". Two 32mm bases at dx=2.0" => base-edge gap = 2.0 - 1.26 = 0.74" <= 1.0"!
    // At dx=3.0" => base-edge gap = 1.74" > 1.0"!
    const init = makeBoard({
      provingGround: true,
      units: [
        { profile: hound, x: 10, y: 10 },
        { profile: crownBearer, x: 18, y: 10 },
        { profile: enemyNear, x: 12, y: 10, markers: { infection: 1 } },
        { profile: enemyFar, x: 20, y: 10, markers: {} },
      ],
    });

    // Existing Infection > 0 ticks FIRST, then Disease Carrier <=1" adds +1 -> 1 + 1 + 1 = 3 Infection!
    const hooks = evaluateStartOfActivationHooks(init, ruleset, enemyNear.id);
    assert.equal(hooks[0].key, "infection_tick", "The Infection Spreads ticks FIRST before other abilities");
    assert.ok(hooks.some((h) => h.key === "disease_carrier"));

    // Verify Ctrl+Z rollback via EngineStore!
    const store = new EngineStore(ruleset);
    store.replaceMatchState(init);
    const startE1 = applyMatchAction(store.getState(), { type: "start_activation", side: "north", unitId: enemyNear.id }, ruleset);
    assert.equal(startE1.ok, true);
    assert.equal(store.replaceMatchState(startE1.state), true);
    assert.equal(store.getState().units[enemyNear.id].markers.infection, 3, "1 existing -> +1 tick +1 Disease Carrier = 3");

    // Re-activating / evaluating hooks after start_activation in same Turn must be guarded (no ?bench= farming!)
    const reHooks = evaluateStartOfActivationHooks(store.getState(), ruleset, enemyNear.id);
    assert.ok(reHooks.filter((h) => h.key === "infection_tick" || h.key === "disease_carrier").every((h) => h.applied));

    // Ctrl+Z rollback restores exact pre-activation marker count (1)
    assert.equal(store.canUndo(), true);
    store.undo();
    assert.equal(store.getState().units[enemyNear.id].markers.infection, 1, "Ctrl+Z rolls back Infection tick + Disease Carrier");

    // Broken Crown (Locus of Despair): bearer activating places +1 Infection on each live enemy within 1.0" base-edge
    const startCrown = applyMatchAction(store.getState(), { type: "start_activation", side: "south", unitId: crownBearer.id }, ruleset);
    assert.equal(startCrown.ok, true);
    assert.equal(store.replaceMatchState(startCrown.state), true);
    assert.equal(store.getState().units[enemyFar.id].markers.infection, 1, "Broken Crown places +1 Infection on enemy <=1\"");
    assert.equal(store.getState().units[enemyNear.id].markers.infection, 1, "Enemy >1\" from Broken Crown unaffected");

    // Ctrl+Z rolls back Broken Crown cleanly
    assert.equal(store.canUndo(), true);
    store.undo();
    assert.equal(store.getState().units[enemyFar.id].markers.infection ?? 0, 0);

    // Infection cap at 6
    const capped = makeBoard({ units: [{ profile: enemyNear, x: 10, y: 10, markers: { infection: 6 } }] });
    const capRes = applyMatchAction(capped, { type: "start_activation", side: "north", unitId: enemyNear.id }, ruleset);
    assert.equal(capRes.state.units[enemyNear.id].markers.infection, 6, "Infection capped at 6");
  });

  it("3. Radial Auras: Maddening Buzzing (8\" Risky), Overwhelming/Gluttonous Horde (3\" melee), Frenzied Followers (8\" Dash), Urn of Bitter Ashes (3\" -1D) & Butcher Bayonet (3\" 11+ Crit)", () => {
    const buzzHerald = makeUnit({
      id: "s_hb", code: "HB", side: "south", modelId: "md_heraldofbeelzebub",
      upgradeIds: ["up_maddeningbuzz"], keywords: ["BLACK GRAIL", "FLYING"],
    });
    const plainHerald = makeUnit({
      id: "s_hp", code: "HP", side: "south", modelId: "md_heraldofbeelzebub",
      keywords: ["BLACK GRAIL", "FLYING"],
    });
    const thrall = makeUnit({ id: "s_th", code: "TH", side: "south", modelId: "md_grailthrall", keywords: ["BLACK GRAIL"] });
    const hag = makeUnit({ id: "s_hag", code: "HAG", side: "south", modelId: "md_matagothag", keywords: ["BLACK GRAIL", "ELITE"] });
    const urnBearer = makeUnit({
      id: "s_urn", code: "URN", side: "south", modelId: "md_plagueknight",
      equipmentIds: ["eq_urnofthebitterashes", "eq_butcherbayonet", "eq_putridshotgun"], keywords: ["BLACK GRAIL", "ELITE"],
    });
    const allies = [1, 2, 3, 4].map((i) => makeUnit({ id: `s_a${i}`, code: `A${i}`, side: "south", modelId: "md_grailthrall", keywords: ["BLACK GRAIL"] }));
    const enemy = makeUnit({ id: "n_e", code: "EN", side: "north", modelId: "md_yeoman", equipmentIds: ["eq_boltactionrifle", "eq_sword"], keywords: ["NEW ANTIOCH"] });

    // A) Maddening Buzzing: enemy within 8" gets Risky on Attack/Economy, friendly BLACK GRAIL skipped, Charge bonus unaffected
    const buzzBoard = makeBoard({
      units: [
        { profile: buzzHerald, x: 10, y: 10 },
        { profile: thrall, x: 13, y: 10 },
        { profile: enemy, x: 16, y: 10 }, // base-edge gap ~4.7" <= 8.0"
      ],
    });
    const eStart = applyMatchAction(buzzBoard, { type: "start_activation", side: "north", unitId: enemy.id }, ruleset);
    assert.equal(eStart.ok, true);
    const eEcon = evaluateActivationEconomy(eStart.state, ruleset, enemy.id)!;
    assert.equal(eEcon.isRollForcedRisky, true, "Enemy within 8\" of Maddening Buzzing is forced Risky");
    const eRifle = extractUnitCombatActions(eStart.state, ruleset, enemy.id).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const ePrev = buildCombatPreviewContext({ state: eStart.state, ruleset, attackerId: enemy.id, action: eRifle, targetUnitId: thrall.id })!;
    assert.equal(ePrev.isRisky, true);
    // Failed Risky roll ends enemy activation!
    const failRoll = executeCombatSubAttack({ state: eStart.state, ruleset, attackerId: enemy.id, action: eRifle, targetUnitId: thrall.id, manualActionDice: [1, 2] });
    assert.ok(failRoll.endsAttackerActivationReason, "Failed Maddening Buzzing Risky roll ends activation");
    // Charge declaration (non-Success-Roll) works cleanly without triggering Risky failure!
    const chg = applyMatchAction(eStart.state, { type: "declare_charge", side: "north", unitId: enemy.id, targetUnitIds: [thrall.id] }, ruleset);
    assert.equal(chg.ok, true);
    assert.ok(chg.state.activeActivation, "Charge bonus roll is not a Risky Success Roll");

    // Friendly BLACK GRAIL model within 8" of own Maddening Buzzing Herald is NOT Risky
    const tStart = applyMatchAction(buzzBoard, { type: "start_activation", side: "south", unitId: thrall.id }, ruleset);
    assert.equal(evaluateActivationEconomy(tStart.state, ruleset, thrall.id)!.isRollForcedRisky, false);

    // Unpurchased Herald does NOT radiate Maddening Buzzing
    const noBuzzBoard = makeBoard({ units: [{ profile: plainHerald, x: 10, y: 10 }, { profile: enemy, x: 16, y: 10 }] });
    const nbStart = applyMatchAction(noBuzzBoard, { type: "start_activation", side: "north", unitId: enemy.id }, ruleset);
    assert.equal(evaluateActivationEconomy(nbStart.state, ruleset, enemy.id)!.isRollForcedRisky, false);

    // B) Overwhelming Horde (+1D per other friendly live model within 3" base-edge) + Butcher Bayonet (11+ Melee Crit <=3")
    const hordeBoard = makeBoard({
      units: [
        { profile: thrall, x: 10, y: 10 },
        { profile: allies[0], x: 11.5, y: 10 },
        { profile: allies[1], x: 10, y: 11.5 },
        { profile: allies[2], x: 8.5, y: 10 },
        { profile: allies[3], x: 10, y: 8.5 },
        { profile: urnBearer, x: 11.5, y: 11.5 }, // 5th live ally within 3" + carries Butcher Bayonet & Urn!
        { profile: enemy, x: 11.4, y: 10 },
      ],
    });
    const thMelee = extractUnitCombatActions(hordeBoard, ruleset, thrall.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    const thPrev = buildCombatPreviewContext({ state: hordeBoard, ruleset, attackerId: thrall.id, action: thMelee, targetUnitId: enemy.id })!;
    const hordeMod = thPrev.actionModifiers.find((m) => m.label.includes("Overwhelming Horde"));
    assert.equal(hordeMod?.value, 5, "v1.1 Overwhelming Horde grants +1D per other friendly live model within 3\"");
    assert.equal(thPrev.critThreshold, 11, "Butcher Bayonet Hack and Hew grants 11+ Melee Crit to allies <=3\"");

    // Gluttonous Horde (Ravenous): CRITICAL unarmed melee + +1D per other friendly live model within 3"
    const rav = makeUnit({ id: "s_rav", code: "RAV", side: "south", modelId: "md_ravenous", keywords: ["BLACK GRAIL"] });
    const ravBoard = makeBoard({
      units: [
        { profile: rav, x: 10, y: 10 },
        { profile: allies[0], x: 11.5, y: 10 },
        { profile: allies[1], x: 10, y: 11.5 },
        { profile: enemy, x: 11.4, y: 10 },
      ],
    });
    const ravAct = extractUnitCombatActions(ravBoard, ruleset, rav.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_gluttonoushorde")!;
    assert.equal(ravAct.parsed.hasCritical, true);
    const ravPrev = buildCombatPreviewContext({ state: ravBoard, ruleset, attackerId: rav.id, action: ravAct, targetUnitId: enemy.id })!;
    assert.equal(ravPrev.actionModifiers.find((m) => m.label.includes("Gluttonous Horde"))?.value, 2);

    // C) Frenzied Followers (+1D Dash <=8" of Matagot Hag) & Urn of Bitter Ashes (-1D Ranged <=3", mirrored in MoveLoS!)
    const auraBoard = makeBoard({
      units: [
        { profile: hag, x: 10, y: 10 },
        { profile: thrall, x: 15, y: 10 },
        { profile: urnBearer, x: 16, y: 10 },
        { profile: enemy, x: 25, y: 10 },
      ],
    });
    const dashMods = computeDashRollModifiers(auraBoard, ruleset, thrall.id);
    assert.equal(dashMods.diceMod, 1);
    assert.ok(dashMods.badges.some((b) => b.includes("Frenzied Followers")));

    const eShot = extractUnitCombatActions(auraBoard, ruleset, enemy.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const urnPrev = buildCombatPreviewContext({ state: auraBoard, ruleset, attackerId: enemy.id, action: eShot, targetUnitId: thrall.id })!;
    assert.ok(urnPrev.actionModifiers.some((m) => m.label.includes("Urn of Bitter Ashes") && m.value === -1));
    const moveLos = computeMoveLoSSightlines({ state: auraBoard, ruleset, unitId: enemy.id, originPos: { x: 25, y: 10, z: 0, rot: 0 } });
    const thrallLine = moveLos.targets.find((t) => t.targetUnitId === thrall.id)!;
    assert.equal(thrallLine.courtRangedDiceMod, -1, "MoveLoS mirrors Urn of Bitter Ashes -1D");
  });

  it("4. Unit Passives: Corpulent (-2 InjD even vs FIRE), Parasite Host, Frightening Speed, Compound Eyes Helmet (zero TC double-dip) & More Worm Than Man", () => {
    const amalgam = makeUnit({ id: "s_am", code: "AM", side: "south", modelId: "md_amalgam", baseMm: 60, keywords: ["BLACK GRAIL", "TOUGH"] });
    const corpseGuard = makeUnit({
      id: "s_cg", code: "CG", side: "south", modelId: "md_corpseguard",
      equipmentIds: ["eq_sword"], abilityIds: ["ab_parasitictick"], keywords: ["BLACK GRAIL", "ELITE"],
    });
    const hound = makeUnit({ id: "s_hd", code: "HD", side: "south", modelId: "md_houndsoftheblackgrail", move: 8, keywords: ["BLACK GRAIL"] });
    const husk = makeUnit({
      id: "s_hk", code: "HK", side: "south", modelId: "md_corpseguard_husk",
      equipmentIds: ["eq_sword"], abilityIds: ["ab_morewormthanman"], keywords: ["BLACK GRAIL", "ELITE"],
    });
    const pyroEnemy = makeUnit({
      id: "n_py", code: "PY", side: "north", modelId: "md_yeoman",
      equipmentIds: ["eq_flamethrower", "eq_sword"], keywords: ["NEW ANTIOCH"],
    });

    // A) Corpulent: -2 INJURY DICE even against FIRE (unlike Undead Fortitude / Plague-Ridden Flesh)
    const corpBoard = makeBoard({ units: [{ profile: amalgam, x: 10, y: 10 }, { profile: pyroEnemy, x: 14, y: 10 }] });
    const flamer = extractUnitCombatActions(corpBoard, ruleset, pyroEnemy.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_flamethrower")!;
    const corpPrev = buildCombatPreviewContext({ state: corpBoard, ruleset, attackerId: pyroEnemy.id, action: flamer, targetUnitId: amalgam.id })!;
    assert.ok(corpPrev.targetDefense!.injuryModifiers.some((m) => m.label === "Corpulent" && m.value === -2));

    // B) Parasite Host (including TC alias `ab_parasitictick`): post-melee removes 1 Infection (preferred) or 1 Blood
    const cgBoard = makeBoard({
      units: [
        { profile: corpseGuard, x: 10, y: 10, markers: { blood: 1, infection: 2 } },
        { profile: pyroEnemy, x: 11.4, y: 10 },
      ],
    });
    const cgSword = extractUnitCombatActions(cgBoard, ruleset, corpseGuard.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_sword")!;
    const ph1 = executeCombatSubAttack({
      state: cgBoard, ruleset, attackerId: corpseGuard.id, action: cgSword, targetUnitId: pyroEnemy.id,
      manualActionDice: [4, 4], perTargetDecisions: { [pyroEnemy.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(ph1.unitDeltas.find((d) => d.unitId === corpseGuard.id)?.markerDeltas.infection, -1, "Parasite Host prioritizes removing Infection");
    delete cgBoard.units[corpseGuard.id].markers.infection;
    const ph2 = executeCombatSubAttack({
      state: cgBoard, ruleset, attackerId: corpseGuard.id, action: cgSword, targetUnitId: pyroEnemy.id,
      manualActionDice: [4, 4], perTargetDecisions: { [pyroEnemy.id]: { manualInjuryDice: [3, 3] } },
    });
    assert.equal(ph2.unitDeltas.find((d) => d.unitId === corpseGuard.id)?.markerDeltas.blood, -1, "Parasite Host falls back to removing Blood");

    // C) Frightening Speed: +1D Dash & free Stand Up from Down (no Move halving)
    const hdBoard = makeBoard({ units: [{ profile: hound, x: 10, y: 10 }] });
    assert.equal(unitStandsUpWithoutPenalty(hound, cat), true);
    assert.equal(unitHasFreeStandUpFromDown(hound, cat), true);
    assert.equal(computeStandardMoveAllowance(hound, true, false, cat), 8, "Hound keeps full 8\" Move when standing from Down");
    const hdDash = computeDashRollModifiers(hdBoard, ruleset, hound.id);
    assert.equal(hdDash.diceMod, 1, "Frightening Speed grants +1D Dash");
    assert.ok(hdDash.badges.some((b) => b.includes("Frightening Speed")));

    // D) Compound Eyes Helmet: NEGATE SHRAPNEL + single +1D Ranged (zero TC import double-dip!)
    const tcBakedJson = JSON.stringify({
      "warband-name": "Grail Test",
      models: [{
        "model-id": "md_heraldofbeelzebub", "model-name": "Herald of Beelzebub", name: "Herald",
        "stat-move": '10"/Flying', "stat-ranged": "+1", "stat-melee": "0", "stat-armour": "0",
        equipment: [
          { "equipment-id": "eq_compoundeyeshelmet", "equipment-name": "Compound Eyes Helmet" },
          { "equipment-id": "eq_infestedrifle", "equipment-name": "Infested Rifle" },
        ],
        abilities: [{ "ability-id": "ab_infectedproboscis", "ability-name": "Infected Proboscis" }],
        upgrades: [], advancements: [], injuries: [], keywords: ["BLACK GRAIL", "FLYING"],
      }],
    });
    const parsedTc = parseTrenchCompanionWarband(tcBakedJson, ruleset);
    assert.equal(parsedTc.ok, true);
    const impHerald = parsedTc.warband!.models[0];
    assert.equal(impHerald.stats.rangedDice, 0, "TC importer un-bakes Compound Eyes Helmet +1D so base Ranged stays 0D");
    const cehProfile = makeUnit({
      id: "s_ceh", code: "CEH", side: "south", modelId: "md_heraldofbeelzebub",
      rangedDice: 1, // Even if a profile manually has baked +1, combatRules strips it so net is STILL +1D, never +2D!
      equipmentIds: ["eq_compoundeyeshelmet", "eq_infestedrifle"], keywords: ["BLACK GRAIL"],
    });
    assert.equal(resolveEffectiveUnitKeywords(null, cat, "fc_cultoftheblackgrail", cehProfile).has("NEGATE SHRAPNEL"), true);
    const cehBoard = makeBoard({ units: [{ profile: cehProfile, x: 10, y: 10 }, { profile: pyroEnemy, x: 18, y: 10 }] });
    const cehRifle = extractUnitCombatActions(cehBoard, ruleset, cehProfile.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_infestedrifle")!;
    const cehPrev = buildCombatPreviewContext({ state: cehBoard, ruleset, attackerId: cehProfile.id, action: cehRifle, targetUnitId: pyroEnemy.id })!;
    assert.equal(cehPrev.totalActionDiceMod, 1, "Compound Eyes Helmet grants strictly +1D Ranged total (zero double-dip)");
    const cehMoveLos = computeMoveLoSSightlines({ state: cehBoard, ruleset, unitId: cehProfile.id, originPos: { x: 10, y: 10, z: 0, rot: 0 } });
    assert.equal(cehMoveLos.targets.find((t) => t.targetUnitId === pyroEnemy.id)?.courtRangedDiceMod, 1, "MoveLoS mirrors Compound Eyes Helmet +1D");

    // E) Desiccated Husk `More Worm Than Man` + Melee CRITICAL
    const huskBoard = makeBoard({
      units: [
        { profile: husk, x: 10, y: 10, flags: ["down"], markers: { blood: 1, infection: 4 } },
        { profile: pyroEnemy, x: 11.4, y: 10 },
      ],
    });
    // Husk Melee gets CRITICAL
    const huskSword = extractUnitCombatActions(huskBoard, ruleset, husk.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_sword")!;
    assert.equal(huskSword.parsed.hasCritical, true, "Desiccated Husk Melee Attack gains CRITICAL");
    // Opponent cannot spend Husk's Infection as -DICE on Husk's Success Roll (only 1 Blood spendable, NOT 1+4=5!)
    assert.equal(getOpponentSpendableSuccessRollMax(husk, huskBoard.units[husk.id], cat), 1);
    const huskAtkPrev = buildCombatPreviewContext({
      state: huskBoard, ruleset, attackerId: husk.id, action: huskSword, targetUnitId: pyroEnemy.id,
      toggles: { attackerBloodSpentByOpponent: 5 },
    })!;
    assert.ok(huskAtkPrev.actionModifiers.some((m) => m.label.includes("Blood Spent on Attacker (1)") && m.value === -1));
    // Stunt check also clamps to Blood-only (1)
    assert.equal(evaluateUnitStuntModifiers(huskBoard, ruleset, husk.id, "sheer_climb", { bloodSpentByOpponent: 4 }).actualBloodSpent, 1);

    // Opponent attacking Down Husk (bbCost=3) with blood=1, infection=4:
    // - Without Bloodbath: maxExtraDice = 1 (Blood only; 4 Infection blocked!)
    const poolNoBb = getTargetInjuryMarkerPool(husk, huskBoard.units[husk.id], cat, 3, false);
    assert.equal(poolNoBb.bloodbathAvailable, true, "Infection counts toward Bloodbath availability (1+4 >= 3)");
    assert.equal(poolNoBb.maxExtraDice, 1, "Without Bloodbath, Infection cannot be spent for +InjD");
    // - With Bloodbath: spends 3 Infection for Bloodbath, leaving 1 Blood for +1 InjD (leftover 1 Infection STILL blocked!)
    const poolWithBb = getTargetInjuryMarkerPool(husk, huskBoard.units[husk.id], cat, 3, true);
    assert.equal(poolWithBb.maxExtraDice, 1);
    const pySword = extractUnitCombatActions(huskBoard, ruleset, pyroEnemy.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_sword")!;
    const bbExec = executeCombatSubAttack({
      state: huskBoard, ruleset, attackerId: pyroEnemy.id, action: pySword, targetUnitId: husk.id,
      manualActionDice: [5, 5, 5],
      perTargetDecisions: { [husk.id]: { useBloodbath: true, extraBloodDiceSpent: 2, manualInjuryDice: [2, 2, 2, 1] } },
    });
    const hkDelta = bbExec.unitDeltas.find((d) => d.unitId === husk.id)!;
    assert.equal(hkDelta.markerDeltas.infection, -3, "Bloodbath spends 3 Infection on Down Desiccated Husk");
    assert.equal(hkDelta.markerDeltas.blood, 0, "Spends only 1 Blood for +1 InjD (1 remaining Infection untouched) + 1 Blood from Minor Hit = net 0 Blood");
  });

  it("5. Great Hunger & Grail Strains, Plague Knight Ranks, Lord of Tumours, Matagot Hag, Gregori Gula & Pestilent Fang", () => {
    const lot = makeUnit({ id: "s_lot", code: "LOT", side: "south", modelId: "md_lordoftumors", equipmentIds: ["eq_greathammer"], keywords: ["BLACK GRAIL", "ELITE", "STRONG"] });
    const hag = makeUnit({ id: "s_hag", code: "HAG", side: "south", modelId: "md_matagothag", upgradeIds: ["up_strain_rottencutters"], keywords: ["BLACK GRAIL", "ELITE"] });
    const gula = makeUnit({ id: "s_gg", code: "GG", side: "south", modelId: "md_gregorigula", keywords: ["BLACK GRAIL", "FLYING"] });
    const almoner = makeUnit({
      id: "s_alm", code: "ALM", side: "south", modelId: "md_plagueknight",
      upgradeIds: ["up_plagueknightrankplaguealmoner"], equipmentIds: ["eq_pestilentfang"], keywords: ["BLACK GRAIL", "ELITE", "STRONG"],
    });
    const twinCleaver = makeUnit({
      id: "s_tc", code: "TC", side: "south", modelId: "md_plagueknight_butcherknight",
      upgradeIds: ["up_plagueknightrankofferocity"], equipmentIds: ["eq_sword"], keywords: ["BLACK GRAIL", "ELITE"],
    });
    const tapeworm = makeUnit({
      id: "s_tw", code: "TW", side: "south", modelId: "md_grailthrall",
      upgradeIds: ["up_strain_tapewormthrong", "up_strain_leechgrip", "up_strain_lockjawbite", "up_strain_papillalhide"],
      keywords: ["BLACK GRAIL"],
    });
    const enemy = makeUnit({ id: "n_en", code: "EN", side: "north", modelId: "md_yeoman", armour: -2, equipmentIds: ["eq_boltactionrifle", "eq_sword"], keywords: ["NEW ANTIOCH"] });

    // A) Lord of Tumours: Crushing Blows (CLEAVE 2 even with Great Hammer) + Beelzebub's Touch (+1 extra Infection on Blood or Infection hit)
    const board = makeBoard({
      units: [
        { profile: lot, x: 10, y: 10 },
        { profile: hag, x: 10, y: 12 },
        { profile: gula, x: 10, y: 14 },
        { profile: almoner, x: 12, y: 12 },
        { profile: twinCleaver, x: 12, y: 14 },
        { profile: tapeworm, x: 14, y: 10 },
        { profile: enemy, x: 11.4, y: 10, markers: { blood: 5 } },
      ],
    });
    const lotActs = extractUnitCombatActions(board, ruleset, lot.id, { ignoreActivationLocks: true });
    const crush = lotActs.find((a) => a.sourceId === "ab_crushingblows")!;
    assert.equal(crush.parsed.cleaveCount, 2, "Crushing Blows available with CLEAVE 2 alongside Melee Weapons");
    const lotHit = executeCombatSubAttack({
      state: board, ruleset, attackerId: lot.id, action: crush, targetUnitId: enemy.id,
      manualActionDice: [4, 4], perTargetDecisions: { [enemy.id]: { manualInjuryDice: [5, 3] } }, // 8-2=6 Minor Hit (+1 Blood +1 Beelzebub's Touch Infection)
    });
    assert.equal(lotHit.unitDeltas.find((d) => d.unitId === enemy.id)?.markerDeltas.blood, 1);
    assert.equal(lotHit.unitDeltas.find((d) => d.unitId === enemy.id)?.markerDeltas.infection, 1, "Beelzebub's Touch adds +1 extra Infection");

    // B) Matagot Hag: Pestilent (INFECTION MARKERS + CRITICAL + +1 extra Infection) + Rotten Cutters (CLEAVE 2)
    const hagBoard = makeBoard({ units: [{ profile: hag, x: 10, y: 10 }, { profile: enemy, x: 11.4, y: 10 }] });
    const hagAct = extractUnitCombatActions(hagBoard, ruleset, hag.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_pestilent")!;
    assert.equal(hagAct.parsed.hasInfectionMarkers, true);
    assert.equal(hagAct.parsed.hasCritical, true);
    assert.equal(hagAct.parsed.cleaveCount, 2, "Rotten Cutters adds CLEAVE 2");
    const hagHit = executeCombatSubAttack({
      state: hagBoard, ruleset, attackerId: hag.id, action: hagAct, targetUnitId: enemy.id,
      manualActionDice: [4, 4], perTargetDecisions: { [enemy.id]: { manualInjuryDice: [4, 4] } }, // 8-2=6 -> 1 Infection + 1 Pestilent = 2 Infection
    });
    assert.equal(hagHit.unitDeltas.find((d) => d.unitId === enemy.id)?.markerDeltas.infection, 2, "Pestilent places +1 extra Infection");

    // C) Gregori Gula: Gnashing and Tearing (+1 InjD, INFECTION MARKERS, CLEAVE 2 -> CLEAVE 3 on charge)
    const ggBoard = makeBoard({ units: [{ profile: gula, x: 10, y: 10 }, { profile: enemy, x: 11.4, y: 10 }] });
    const ggNoChg = extractUnitCombatActions(ggBoard, ruleset, gula.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_gnashingandtearing")!;
    assert.equal(ggNoChg.parsed.injuryDiceMod, 1);
    assert.equal(ggNoChg.parsed.hasInfectionMarkers, true);
    assert.equal(ggNoChg.parsed.cleaveCount, 2);
    const ggStart = applyMatchAction(ggBoard, { type: "start_activation", side: "south", unitId: gula.id }, ruleset).state;
    ggStart.activeActivation!.movementSlot = "charge";
    const ggChg = extractUnitCombatActions(ggStart, ruleset, gula.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "ab_gnashingandtearing")!;
    assert.equal(ggChg.parsed.cleaveCount, 3, "Gnashing and Tearing upgrades to CLEAVE 3 after charging");

    // D) Plague Almoner (Bloodbath cost -1: 6 -> 5 Standing!) + Pestilent Fang (Gnashing Blow +1 Infection & Rotten Splinters Crit IGNORE ARMOUR)
    const almBoard = makeBoard({ units: [{ profile: almoner, x: 10, y: 10 }, { profile: enemy, x: 11.4, y: 10, markers: { blood: 5 } }] });
    const fang = extractUnitCombatActions(almBoard, ruleset, almoner.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_pestilentfang")!;
    const almPrev = buildCombatPreviewContext({ state: almBoard, ruleset, attackerId: almoner.id, action: fang, targetUnitId: enemy.id })!;
    assert.equal(almPrev.targetDefense!.bloodbathCost, 5, "Plague Almoner reduces Standing Bloodbath cost from 6 to 5");
    assert.equal(almPrev.targetDefense!.bloodbathAvailable, true);
    assert.equal(almPrev.targetDefense!.netInjuryOnCrit.survivingArmourMod, 0, "Pestilent Fang Rotten Splinters ignores armour on Crit");
    const fangHit = executeCombatSubAttack({
      state: almBoard, ruleset, attackerId: almoner.id, action: fang, targetUnitId: enemy.id,
      manualActionDice: [4, 4], perTargetDecisions: { [enemy.id]: { manualInjuryDice: [3, 4] } }, // 7-2+1=6 Minor Hit (+1 Blood +1 Gnashing Blow Infection)
    });
    assert.equal(fangHit.unitDeltas.find((d) => d.unitId === enemy.id)?.markerDeltas.blood, 1);
    assert.equal(fangHit.unitDeltas.find((d) => d.unitId === enemy.id)?.markerDeltas.infection, 1, "Pestilent Fang Gnashing Blow adds +1 Infection");

    // E) Knight of Twin Cleavers: IGNORE OFF-HAND WEAPON + SHRAPNEL on Melee
    const tcActs = extractUnitCombatActions(board, ruleset, twinCleaver.id, { ignoreActivationLocks: true });
    assert.equal(tcActs.find((a) => a.sourceId === "eq_sword")!.parsed.hasShrapnel, true);
    assert.equal(resolveEffectiveUnitKeywords(board, cat, "fc_cultoftheblackgrail_fv_thegreathunger", twinCleaver).has("IGNORE OFF-HAND WEAPON"), true);

    // F) Tapeworm Throng (-1D Short Range Ranged unless NEGATE FEAR, mirrored in MoveLoS), Hellfly Host (FLYING, loses Undead Fortitude), Plague-Ridden Flesh (-2 InjD unless FIRE), Leech Grip, Lockjaw Bite & Papillal Hide
    const twRangedBoard = makeBoard({ units: [{ profile: tapeworm, x: 10, y: 10 }, { profile: enemy, x: 16, y: 10 }] });
    const eRifle = extractUnitCombatActions(twRangedBoard, ruleset, enemy.id, { ignoreActivationLocks: true }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const twPrev = buildCombatPreviewContext({ state: twRangedBoard, ruleset, attackerId: enemy.id, action: eRifle, targetUnitId: tapeworm.id })!;
    assert.ok(twPrev.actionModifiers.some((m) => m.label.includes("Tapeworm Throng") && m.value === -1));
    const twMoveLos = computeMoveLoSSightlines({ state: twRangedBoard, ruleset, unitId: enemy.id, originPos: { x: 16, y: 10, z: 0, rot: 0 } });
    assert.equal(twMoveLos.targets.find((t) => t.targetUnitId === tapeworm.id)?.courtRangedDiceMod, -1, "MoveLoS mirrors Tapeworm Throng -1D");

    const hellfly = makeUnit({ id: "s_hf", code: "HF", side: "south", modelId: "md_grailthrall", upgradeIds: ["up_strain_hellflyhost"], keywords: ["BLACK GRAIL"] });
    assert.equal(resolveEffectiveUnitKeywords(null, cat, "fc_cultoftheblackgrail", hellfly).has("FLYING"), true, "Hellfly Host grants FLYING");
    const hfBoard = makeBoard({ units: [{ profile: hellfly, x: 10, y: 10 }, { profile: enemy, x: 16, y: 10 }] });
    const hfPrev = buildCombatPreviewContext({ state: hfBoard, ruleset, attackerId: enemy.id, action: eRifle, targetUnitId: hellfly.id })!;
    assert.equal(hfPrev.targetDefense!.injuryModifiers.some((m) => m.label === "Undead Fortitude"), false, "Hellfly Host strips Undead Fortitude");

    // Plague-Ridden Flesh (Gregori Gula): -2 InjD vs non-FIRE, 0 vs FIRE
    const prfEnemy = makeUnit({ id: "n_flm", code: "FLM", side: "north", modelId: "md_yeoman", equipmentIds: ["eq_flamethrower", "eq_boltactionrifle"], keywords: ["NEW ANTIOCH"] });
    const prfBoard = makeBoard({ units: [{ profile: gula, x: 10, y: 10 }, { profile: prfEnemy, x: 15, y: 10 }] });
    const prfActs = extractUnitCombatActions(prfBoard, ruleset, prfEnemy.id, { ignoreActivationLocks: true });
    const prfRifle = buildCombatPreviewContext({ state: prfBoard, ruleset, attackerId: prfEnemy.id, action: prfActs.find((a) => a.sourceId === "eq_boltactionrifle")!, targetUnitId: gula.id })!;
    assert.ok(prfRifle.targetDefense!.injuryModifiers.some((m) => m.label === "Plague-Ridden Flesh" && m.value === -2));
    const prfFlame = buildCombatPreviewContext({ state: prfBoard, ruleset, attackerId: prfEnemy.id, action: prfActs.find((a) => a.sourceId === "eq_flamethrower")!, targetUnitId: gula.id })!;
    assert.equal(prfFlame.targetDefense!.injuryModifiers.some((m) => m.label === "Plague-Ridden Flesh"), false, "FIRE bypasses Plague-Ridden Flesh");

    // Papillal Hide: wall between tapeworm and enemy -> still visible for Charge!
    twRangedBoard.terrain.push({
      id: "wall1", label: "Tall Wall", presetId: "building_wall", floorZ: 0, blockingZ: 4,
      tags: ["impassable", "cover"], points: [{ x: 12.5, y: 6 }, { x: 13.5, y: 6 }, { x: 13.5, y: 14 }, { x: 12.5, y: 14 }],
    });
    const chargeCands = evaluateChargeTargetCandidates(twRangedBoard, ruleset, tapeworm.id);
    assert.equal(chargeCands.find((c) => c.targetId === enemy.id)?.isVisible, true, "Papillal Hide ignores LoS when charging");

    // Retreat past Leech Grip + Lockjaw Bite -> +1 Blood & +1 Infection placed before Free Strikes!
    const retBoard = makeBoard({ units: [{ profile: tapeworm, x: 10, y: 10 }, { profile: enemy, x: 11.4, y: 10 }] });
    const retStart = applyMatchAction(retBoard, { type: "start_activation", side: "north", unitId: enemy.id }, ruleset).state;
    const retRes = applyMatchAction(retStart, { type: "move_unit", side: "north", unitId: enemy.id, mode: "retreat", to: { x: 16, y: 10 } }, ruleset);
    assert.equal(retRes.ok, true);
    assert.ok((retRes.state.units[enemy.id].markers.blood ?? 0) >= 1, "Leech Grip places +1 Blood on Retreat");
    assert.equal(retRes.state.units[enemy.id].markers.infection, 1, "Lockjaw Bite places +1 Infection on Retreat");
  });

  it("6. Co-located Allowlists preserve All-or-Nothing exclusions, Campaign v0.1 drop (<352) & Devouring Abyss 1-turn bot smoke test", () => {
    for (const id of BLACK_GRAIL_SCRIPTED_IDS) assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} in FULLY_SCRIPTED`);
    for (const id of BLACK_GRAIL_BAKED_IDS) assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `${id} in BAKED`);
    for (const id of BLACK_GRAIL_CAMPAIGN_IDS) assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `${id} in CAMPAIGN`);
    // ab_bodyguard, ab_cadreofflesh, eq_blackgrailshield promoted in M8B.1;
    // eq_parasitegrenades, ab_commandbereavedaction, ab_commandbereaved, rl_hegemonswill promoted in M8B.2
    for (const promoted of [
      "ab_bodyguard",
      "ab_cadreofflesh",
      "eq_blackgrailshield",
      "eq_parasitegrenades",
      "ab_commandbereavedaction",
      "ab_commandbereaved",
      "rl_hegemonswill",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(promoted), true, `${promoted} promoted by M8B.2`);
    }
    for (const excluded of [
      "eq_foetidpalanquin",
      "eq_blackspotrifle", "eq_visceracannon", "ab_ravenousinfection",
      "ab_ravenousinfectionaction", "ab_motherscall", "ab_motherscallaction",
      "up_strain_bolgiasgut", "up_strain_devouringjaws", "up_strain_graspingmaw",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(excluded), false, `${excluded} must stay badged v0.1`);
    }

    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (!fs.existsSync(campDir)) return;
    const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/.test(f)).sort();
    let totalNotices = 0;
    let abyssNotices = -1;
    let abyssRaw = "";
    for (const f of files) {
      const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, ruleset);
      assert.equal(parsed.ok, true);
      totalNotices += parsed.warband!.unscriptedNoticeCount;
      if (f === "warband_08.json") {
        abyssNotices = parsed.warband!.unscriptedNoticeCount;
        abyssRaw = raw;
      }
    }
    console.log(`[M5D Campaign Sweep] Total ⚠ v0.1 notices: 352 -> ${totalNotices} | The Devouring Abyss: 66 -> ${abyssNotices}`);
    assert.ok(totalNotices < 352, `Expected total campaign v0.1 notices < 352, got ${totalNotices}`);
    assert.ok(abyssNotices < 66, `Expected Devouring Abyss notices < 66, got ${abyssNotices}`);

    // 1-Turn headless bot smoke test with The Devouring Abyss vs 4 New Antioch Yeomen
    const abyss = parseTrenchCompanionWarband(abyssRaw, ruleset).warband!;
    const s = createBlankMatchState(ruleset);
    s.turn = 1;
    s.activeSide = "south";
    s.rosters.south.faction = abyss.inferredFactionId ?? "fc_cultoftheblackgrail_fv_thegreathunger";
    s.rosters.south.name = abyss.warbandName;
    s.rosters.north.faction = "fc_newantioch";
    s.matchConfig = {
      scenarioId: "claim_no_mans_land", scenarioName: "Claim No Man's Land",
      seed: 808, archetype: "no_mans_land", symmetry: "rotational_180", provingGround: false,
    };
    s.scenarioState = {
      phase: "activation", startingMoraleCount: { south: 6, north: 4 },
      initiative: { turn: 1, standingCounts: { south: 6, north: 4 }, rawWinnerSide: "south", winnerSide: "south", pendingStartOfTurnTasks: [], decisionMade: true, firstActivationSide: "south" },
      sideFirstActivationTaken: { south: false, north: false }, claimedDeeds: {}, turnMeleeKillsByUnit: {}, turnHistory: [], winner: null,
    };
    const sampleModels = abyss.models.slice(0, 6);
    sampleModels.forEach((m, i) => {
      const prof: UnitProfile = {
        id: `ab_${i}`, code: `AB${i + 1}`, name: m.name, unitType: m.modelTypeName, modelId: m.modelId,
        factionId: s.rosters.south.faction, side: "south", base: m.base, silhouetteHeight: m.silhouetteHeight,
        move: m.move, fly: m.fly, keywords: m.keywords, auras: m.auras, stats: m.stats, loadout: m.loadout,
      };
      s.rosters.south.profiles.push(prof);
      s.units[prof.id] = { x: 8 + i * 3, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    });
    for (let i = 0; i < 4; i++) {
      const opp = makeUnit({ id: `na_${i}`, code: `NA${i + 1}`, side: "north", modelId: "md_yeoman", equipmentIds: ["eq_boltactionrifle", "eq_sword"], keywords: ["NEW ANTIOCH"] });
      s.rosters.north.profiles.push(opp);
      s.units[opp.id] = { x: 10 + i * 3, y: 16, z: 0, rot: 180, markers: {}, flags: [] };
    }

    let cur = s;
    let steps = 0;
    while (cur.turn === 1 && cur.scenarioState?.phase !== "game_over" && steps < 60) {
      const side = cur.pendingReaction?.awaitingSide ?? cur.activeSide;
      const dec = chooseNextMatchAction(cur, side, { ruleset });
      if (!dec.packet) break;
      const res = applyMatchAction(cur, dec.packet, ruleset);
      assert.equal(res.ok, true, `Smoke step ${steps} (${dec.packet.type}) failed: ${res.ok ? "" : res.reason}`);
      cur = res.state;
      steps += 1;
    }
    assert.ok(steps >= 10, `Devouring Abyss 1-turn bot smoke test should advance >=10 packets (ran ${steps})`);
  });
});
