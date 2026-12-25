import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  canAutoStageRetreatForEngagedUnit,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  countActivationActionsTaken,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  evaluatePilgrimZealousDashConstraint,
  evaluateStartOfActivationHooks,
  executeCombatSubAttack,
  executeRetreatFreeStrikes,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getPendingSpecialChoice,
  getProvingGroundBench,
  PILGRIM_FACTION_IDS,
  resolveCanonicalEquipmentId,
  selectBestFreeStrikeAction,
  unitHasTough,
  v1_0Catalog,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { BenchTourController } from "../src/ui/benchTourBar";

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
  advancementIds?: string[];
  extraKeywords?: string[];
}): UnitProfile {
  const model = cat.models[input.modelId];
  assert.ok(model, `Missing catalog model ${input.modelId}`);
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
  const advancements = (input.advancementIds ?? []).map((aid) => ({
    id: aid,
    name: cat.advancements[aid]?.name ?? aid,
  }));
  return {
    id: input.id,
    code: input.code,
    name: input.name ?? model.name,
    unitType: model.name,
    modelId: model.id,
    factionId: input.factionId,
    side: input.side,
    base: structuredClone(model.base),
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.movement ?? model.defaultMove ?? 6,
    fly: model.movementType === "flying" || Boolean(model.fly),
    keywords: [...(model.keywords ?? []), ...(input.extraKeywords ?? [])],
    auras: [],
    stats: {
      meleeDice: model.meleeDice ?? 0,
      rangedDice: model.rangedDice ?? 0,
      armour: model.armour ?? 0,
    },
    loadout: {
      equipment,
      abilities,
      upgrades,
      advancements,
      injuries: [],
      keywords: [...(model.keywords ?? []), ...(input.extraKeywords ?? [])].map(
        (k) => ({ id: k, name: k })
      ),
    },
    purchasedUpgrades: [...(input.upgradeIds ?? [])],
  };
}

function makeMatch(input: {
  southFaction: string;
  northFaction: string;
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>;
}): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.activeSide = "south";
  st.rosters.south = {
    name: "South",
    faction: input.southFaction,
    profiles: input.units
      .filter((u) => u.profile.side === "south")
      .map((u) => u.profile),
  };
  st.rosters.north = {
    name: "North",
    faction: input.northFaction,
    profiles: input.units
      .filter((u) => u.profile.side === "north")
      .map((u) => u.profile),
  };
  for (const u of input.units) {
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
    seed: 5201,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    provingGround: true,
  };
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: st.rosters.south.profiles.length,
      north: st.rosters.north.profiles.length,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: st.rosters.south.profiles.length,
        north: st.rosters.north.profiles.length,
      },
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
  return st;
}

describe("Milestone M5G.2a — Combat & Special Action Rules Fixes", () => {
  it("1. Deliverable 1: Torture ACTION stays in ★ Actions, is blocked after Fight or non-ASSAULT Shoot, sets fightUsed = true, counts as 1 action for Slothful, and updates sloth_6c Step 1", () => {
    const yf = makeUnit({
      id: "yf1",
      code: "YF1",
      side: "south",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.sloth,
      equipmentIds: ["eq_tortureinstrument", "eq_boltactionrifle", "eq_sword"],
    });
    const wr = makeUnit({
      id: "wr1",
      code: "WR1",
      side: "south",
      modelId: "md_wretched",
      factionId: COURT_SIN_FACTION_IDS.sloth,
      equipmentIds: ["eq_trenchknife"],
    });
    const foe = makeUnit({
      id: "ht1",
      code: "HT1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    // A) Execute Torture -> sets fightUsed = true, locks subsequent Fight & Torture, counts as 1 action (not 2!) for Slothful
    const baseSt = makeMatch({
      southFaction: COURT_SIN_FACTION_IDS.sloth,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: yf, x: 10, y: 10 },
        { profile: wr, x: 10, y: 11.4 }, // <=1" friendly Wretched
        { profile: foe, x: 11.5, y: 10 }, // <=1" enemy for Fight check
      ],
    });
    let st = applyMatchAction(
      baseSt,
      { type: "start_activation", side: "south", unitId: yf.id },
      ruleset
    ).state;

    // Routed via ★ Actions, NOT Fight menu group
    const fightMenu = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(st, ruleset, yf.id),
      "fight"
    );
    assert.equal(
      fightMenu.some((a) => a.actionMode === "torture"),
      false,
      "Torture must remain excluded from Fight menu group"
    );
    const spBefore = extractUnitSpecialActions(st, ruleset, yf.id);
    assert.ok(
      spBefore.some((a) => a.actionId === "torture" && a.enabled),
      "Torture must be enabled under ★ Actions"
    );

    const tortRes = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: yf.id,
        actionKey: "torture:eq_tortureinstrument",
        targetUnitId: wr.id,
      },
      ruleset
    );
    assert.equal(tortRes.ok, true, tortRes.reason);
    st = tortRes.state;
    assert.equal(
      st.activeActivation?.fightUsed,
      true,
      "Torture ACTION must set activeActivation.fightUsed = true"
    );
    assert.equal(
      countActivationActionsTaken(st.activeActivation!),
      1,
      "Torture ACTION must count as exactly 1 action (not double-counted) toward Slothful 2-action cap"
    );

    const econAfterTorture = evaluateActivationEconomy(st, ruleset, yf.id)!;
    assert.equal(
      econAfterTorture.fightStatus.enabled,
      false,
      "Fight button must be locked after Torture consumes Fight slot"
    );
    const fightAfterTorture = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(st, ruleset, yf.id),
      "fight"
    );
    assert.ok(
      fightAfterTorture.every((a) => !a.enabled),
      "All Fight weapons must be locked after Torture consumes Fight slot"
    );
    const spAfterTorture = extractUnitSpecialActions(st, ruleset, yf.id);
    assert.equal(
      spAfterTorture.find((a) => a.actionId === "torture")?.enabled,
      false,
      "Torture cannot be taken a second time in the same Activation"
    );

    // B) Taking Fight first locks Torture ACTION
    let stFightFirst = applyMatchAction(
      baseSt,
      { type: "start_activation", side: "south", unitId: yf.id },
      ruleset
    ).state;
    const swordAct = extractUnitCombatActions(stFightFirst, ruleset, yf.id).find(
      (a) => a.actionMode === "fight" && a.sourceId === "eq_sword"
    )!;
    const fightRes = applyMatchAction(
      stFightFirst,
      {
        type: "declare_attack",
        side: "south",
        unitId: yf.id,
        actionKey: swordAct.actionKey,
        targetUnitId: foe.id,
      },
      ruleset
    );
    assert.equal(fightRes.ok, true, fightRes.reason);
    const spAfterFight = extractUnitSpecialActions(
      fightRes.state,
      ruleset,
      yf.id
    );
    const tortAfterFight = spAfterFight.find((a) => a.actionId === "torture")!;
    assert.equal(
      tortAfterFight.enabled,
      false,
      "Torture must be locked if Fight was already taken"
    );
    assert.match(tortAfterFight.lockReason ?? "", /Fight/i);

    // C) Taking non-ASSAULT Shoot first locks Torture ACTION
    const stShootFirst = makeMatch({
      southFaction: COURT_SIN_FACTION_IDS.sloth,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: yf, x: 10, y: 10 },
        { profile: wr, x: 10, y: 11.4 },
        { profile: foe, x: 18, y: 10 },
      ],
    });
    let stS = applyMatchAction(
      stShootFirst,
      { type: "start_activation", side: "south", unitId: yf.id },
      ruleset
    ).state;
    const rifleAct = extractUnitCombatActions(stS, ruleset, yf.id).find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_boltactionrifle"
    )!;
    const shootRes = applyMatchAction(
      stS,
      {
        type: "declare_attack",
        side: "south",
        unitId: yf.id,
        actionKey: rifleAct.actionKey,
        targetUnitId: foe.id,
      },
      ruleset
    );
    assert.equal(shootRes.ok, true, shootRes.reason);
    const tortAfterNonAssaultShoot = extractUnitSpecialActions(
      shootRes.state,
      ruleset,
      yf.id
    ).find((a) => a.actionId === "torture")!;
    assert.equal(
      tortAfterNonAssaultShoot.enabled,
      false,
      "Torture must be locked after non-ASSAULT Shoot"
    );
    assert.match(tortAfterNonAssaultShoot.lockReason ?? "", /non-ASSAULT/i);

    // D) sloth_6c Torture step expect copy updated
    const slothBench = getProvingGroundBench("sloth_6c")!;
    const step1 = slothBench.tourSteps.find((s) => s.id === "sloth_torture")!;
    assert.ok(step1, "Expected sloth_torture step on sloth_6c");
    assert.equal(step1.id, "sloth_torture");
    assert.equal(
      /Fight remains unspent/i.test(step1.expect),
      false,
      "sloth_6c Step 1 expect must no longer say Fight remains unspent"
    );
    assert.match(step1.expect, /Fight slot/i);
  });

  it("2. Deliverable 2: Retreat Free Strikes resolve sequentially, halt Retreat & end Activation on Down/OoA, apply CLEAVE 2 (no Off-Hand), PISTOL single shot, Down/Slow-and-Creeping -1D, and honor Disengage / Shadow-Walker / Grand Anchorite exemptions + Pride Burning Shame", () => {
    // A) Normal miss/hit surviving Free Strike allows Retreat to complete
    const mover = makeUnit({
      id: "mv1",
      code: "MV1",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const dualEnemy = makeUnit({
      id: "en1",
      code: "EN1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_sword", "eq_trenchclub"],
    });

    const surviveSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: mover, x: 10, y: 10 },
        { profile: dualEnemy, x: 10, y: 11.4 },
      ],
    });
    const actSurvive = applyMatchAction(
      surviveSt,
      { type: "start_activation", side: "south", unitId: mover.id },
      ruleset
    ).state;

    // Force low rolls so striker misses -> only 1 swing (no Off-Hand!), mover completes retreat to (10, 6)
    const draftSurvive = structuredClone(actSurvive);
    const fsSurvive = executeRetreatFreeStrikes({
      draft: draftSurvive,
      ruleset,
      retreatingUnitId: mover.id,
      rngFactory: () => () => 0.05, // rolls 1s -> misses
    });
    assert.equal(fsSurvive.haltedByDownOrOoa, false);
    assert.equal(fsSurvive.strikes.length, 1);
    assert.equal(
      fsSurvive.strikes[0]!.swingsResolved,
      1,
      "Dual-wielding striker makes only 1 Free Strike weapon attack (no Off-Hand)"
    );
    assert.equal(fsSurvive.combatLogEntries[0]?.kind, "free_strike");

    // B) Free Strike taking retreating model Down/OoA halts Retreat at starting coordinates & ends Activation
    const killerFoe = makeUnit({
      id: "kill1",
      code: "K1",
      side: "north",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword"],
    });
    const secondFoe = makeUnit({
      id: "kill2",
      code: "K2",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_sword"],
    });
    const haltSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: mover, x: 10, y: 10 },
        { profile: killerFoe, x: 10, y: 11.5 },
        { profile: secondFoe, x: 11.4, y: 10 },
      ],
    });
    const actHalt = applyMatchAction(
      haltSt,
      { type: "start_activation", side: "south", unitId: mover.id },
      ruleset
    ).state;
    const draftHalt = structuredClone(actHalt);
    const fsHalt = executeRetreatFreeStrikes({
      draft: draftHalt,
      ruleset,
      retreatingUnitId: mover.id,
      rngFactory: () => () => 0.99, // rolls 6s -> Crit & OoA!
    });
    assert.equal(fsHalt.haltedByDownOrOoa, true, "OoA/Down Free Strike must halt Retreat");
    assert.equal(
      fsHalt.strikes.length,
      1,
      "Second striker must NOT swing once retreating model is already Down/OoA"
    );
    assert.equal(draftHalt.units[mover.id]!.x, 10, "Halted model must remain at starting x");
    assert.equal(draftHalt.units[mover.id]!.y, 10, "Halted model must remain at starting y");

    // Also verify headless move_unit Retreat halts & ends Activation cleanly when RNG kills mover
    // Give mover 5 Blood + killer with Greatsword to make Down/OoA certain on hit
    const lethalSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: mover, x: 10, y: 10, markers: { blood: 5 } },
        { profile: killerFoe, x: 10, y: 11.5 },
      ],
    });
    let stMoveHalt = applyMatchAction(
      lethalSt,
      { type: "start_activation", side: "south", unitId: mover.id },
      ruleset
    ).state;
    // Search deterministic rngCursor that lands a lethal Free Strike
    let observedHalt = false;
    for (let cursor = 0; cursor < 30; cursor++) {
      const probe = structuredClone(stMoveHalt);
      probe.rngCursor = cursor;
      const res = applyMatchAction(
        probe,
        { type: "move_unit", side: "south", unitId: mover.id, mode: "retreat", x: 10, y: 6 },
        ruleset
      );
      assert.equal(res.ok, true);
      if (
        res.state.units[mover.id]!.flags.includes("down") ||
        res.state.units[mover.id]!.flags.includes("ooa")
      ) {
        assert.equal(res.state.units[mover.id]!.x, 10, "move_unit halt preserves x");
        assert.equal(res.state.units[mover.id]!.y, 10, "move_unit halt preserves y");
        assert.equal(
          res.state.activeActivation,
          null,
          "Halted Retreat must immediately end Activation"
        );
        observedHalt = true;
        break;
      }
    }
    assert.equal(observedHalt, true, "Expected lethal Free Strike to halt move_unit Retreat");

    // C) CLEAVE 2 striker swings twice on Free Strike (if target survives swing 1)
    const pitLocust = makeUnit({
      id: "pl1",
      code: "PL1",
      side: "north",
      modelId: "md_pitlocust",
      factionId: COURT_SIN_FACTION_IDS.sloth,
    });
    const cleaveSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: COURT_SIN_FACTION_IDS.sloth,
      units: [
        { profile: mover, x: 10, y: 10 },
        { profile: pitLocust, x: 10, y: 11.7 },
      ],
    });
    const draftCleave = structuredClone(cleaveSt);
    const fsCleave = executeRetreatFreeStrikes({
      draft: draftCleave,
      ruleset,
      retreatingUnitId: mover.id,
      rngFactory: () => () => 0.05, // both CLEAVE 2 swings miss so neither halts
    });
    assert.equal(
      fsCleave.strikes[0]?.swingsResolved,
      2,
      "CLEAVE 2 weapon must resolve both swings on Free Strike"
    );

    // D) PISTOL-only striker with AUTOMATIC 2 makes strictly 1 Ranged Attack <=1" (ignoring AUTOMATIC 2)
    const pistolStriker = makeUnit({
      id: "ps1",
      code: "PS1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_automaticpistol"],
    });
    const pistolSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: mover, x: 10, y: 10 },
        { profile: pistolStriker, x: 10, y: 11.4 },
      ],
    });
    const bestPistol = selectBestFreeStrikeAction(
      pistolSt,
      ruleset,
      pistolStriker.id,
      mover.id
    );
    assert.ok(bestPistol && bestPistol.isPistolInMelee, "PISTOL-only striker picks PISTOL free strike");
    assert.equal(bestPistol!.subAttackCount, 1, "PISTOL free strike ignores AUTOMATIC 2");
    const draftPistol = structuredClone(pistolSt);
    const fsPistol = executeRetreatFreeStrikes({
      draft: draftPistol,
      ruleset,
      retreatingUnitId: mover.id,
      rngFactory: () => () => 0.05,
    });
    assert.equal(fsPistol.strikes[0]?.swingsResolved, 1);

    // E) Down striker CAN make Free Strike with -1D; Trench Ghosts striker applies Slow and Creeping -1D
    const ghostStriker = makeUnit({
      id: "tg1",
      code: "TG1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion_fv_trenchghosts",
      equipmentIds: ["eq_sword"],
    });
    const ghostDownSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion_fv_trenchghosts",
      units: [
        { profile: mover, x: 10, y: 10 },
        { profile: ghostStriker, x: 10, y: 11.4, flags: ["down"] },
      ],
    });
    const ghostAction = selectBestFreeStrikeAction(
      ghostDownSt,
      ruleset,
      ghostStriker.id,
      mover.id
    )!;
    const ghostPrev = buildCombatPreviewContext({
      state: ghostDownSt,
      ruleset,
      attackerId: ghostStriker.id,
      action: ghostAction,
      targetUnitId: mover.id,
    })!;
    assert.ok(
      ghostPrev.actionModifiers.some((m) => /Attacker Down/i.test(m.label) && m.value === -1),
      "Down Free Striker suffers -1D"
    );
    assert.ok(
      ghostPrev.actionModifiers.some((m) => /Slow and Creeping/i.test(m.label) && m.value === -1),
      "Trench Ghosts Free Striker suffers Slow and Creeping -1D"
    );
    const draftGhostDown = structuredClone(ghostDownSt);
    const fsGhostDown = executeRetreatFreeStrikes({
      draft: draftGhostDown,
      ruleset,
      retreatingUnitId: mover.id,
      rngFactory: () => () => 0.05,
    });
    assert.equal(fsGhostDown.strikes.length, 1, "Down enemy still executes Free Strike");

    // F) Exemptions: Disengage, Shadow-Walker, Grand Anchorite -> 0 Free Strikes; Pride Burning Shame -> +1 Blessing to opponent
    const disengageUnit = makeUnit({
      id: "dis1",
      code: "DIS1",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      advancementIds: ["sk_disengage"],
    });
    const disSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: disengageUnit, x: 10, y: 10 },
        { profile: dualEnemy, x: 10, y: 11.4 },
      ],
    });
    const fsDis = executeRetreatFreeStrikes({
      draft: structuredClone(disSt),
      ruleset,
      retreatingUnitId: disengageUnit.id,
    });
    assert.equal(fsDis.strikes.length, 0);
    assert.match(fsDis.exemptReason ?? "", /Disengage/i);

    const prideHunter = makeUnit({
      id: "ph1",
      code: "PH1",
      side: "south",
      modelId: "md_hunterofthelefthandpath",
      factionId: COURT_SIN_FACTION_IDS.pride,
      upgradeIds: ["up_shadowwalker"],
    });
    const prideSt = makeMatch({
      southFaction: COURT_SIN_FACTION_IDS.pride,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: prideHunter, x: 10, y: 10, markers: { sin: 2 } },
        { profile: dualEnemy, x: 10, y: 11.5 },
      ],
    });
    const draftPride = structuredClone(prideSt);
    const fsPride = executeRetreatFreeStrikes({
      draft: draftPride,
      ruleset,
      retreatingUnitId: prideHunter.id,
      shadowWalkerActive: true,
    });
    assert.equal(fsPride.strikes.length, 0, "Shadow-Walker exempts Free Strikes");
    assert.match(fsPride.exemptReason ?? "", /Shadow-Walker/i);
    assert.equal(
      draftPride.units[dualEnemy.id]!.markers.blessing ?? 0,
      1,
      "Pride Burning Shame still grants +1 Blessing to opposing warband on Retreat"
    );

    const grandAnchorite = makeUnit({
      id: "ga1",
      code: "GA1",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_grandanchorite"],
    });
    const gaSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.saintMethodius,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: grandAnchorite, x: 10, y: 10 },
        { profile: dualEnemy, x: 10, y: 12.1 },
      ],
    });
    const fsGa = executeRetreatFreeStrikes({
      draft: structuredClone(gaSt),
      ruleset,
      retreatingUnitId: grandAnchorite.id,
    });
    assert.equal(fsGa.strikes.length, 0, "Grand Anchorite suffers 0 Free Strikes");
    assert.match(fsGa.exemptReason ?? "", /Grand Anchorite/i);
  });

  it("3. Deliverable 3: Post-roll choice for Gift of the Sacrament (1 vs 3 single-type, auto-apply on single-marker, no prompt on miss) & Treat ACTION + AI & BenchTour resolution", () => {
    const lp = makeUnit({
      id: "lp1",
      code: "LP1",
      side: "south",
      modelId: "md_lazaristprophet",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
    });
    const medic = makeUnit({
      id: "med1",
      code: "MED1",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_medikit"],
    });
    const ally = makeUnit({
      id: "al1",
      code: "AL1",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const foe = makeUnit({
      id: "foe1",
      code: "FOE1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    // A) Gift of the Sacrament on miss -> no prompt, Activation continues
    const dualSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.sacredAffliction,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: lp, x: 10, y: 10, markers: { blood: 4, infection: 3 } },
        { profile: foe, x: 30, y: 30 },
      ],
    });
    let stMiss = applyMatchAction(
      dualSt,
      { type: "start_activation", side: "south", unitId: lp.id },
      ruleset
    ).state;
    // Infection ticked 3 -> 4 at activation start
    assert.equal(stMiss.units[lp.id]!.markers.infection, 4);
    const missRes = applyMatchAction(
      stMiss,
      {
        type: "unit_special_action",
        side: "south",
        unitId: lp.id,
        actionId: "gift_of_the_sacrament",
        targetUnitId: lp.id,
        manualActionDice: [1, 2],
      },
      ruleset
    );
    assert.equal(missRes.ok, true);
    assert.equal(getPendingSpecialChoice(missRes.state), null, "Miss must not create post-roll prompt");
    assert.equal(
      missRes.state.activeActivation?.unitId,
      lp.id,
      "Gift of the Sacrament is not Risky so Activation continues on fail"
    );

    // B) Gift of the Sacrament on Critical Success with BOTH Blood & Infection -> pending choice (3 Blood vs 3 Infection), gates other actions
    const critRes = applyMatchAction(
      stMiss,
      {
        type: "unit_special_action",
        side: "south",
        unitId: lp.id,
        actionId: "gift_of_the_sacrament",
        targetUnitId: lp.id,
        manualActionDice: [6, 6],
      },
      ruleset
    );
    assert.equal(critRes.ok, true);
    const pendingCrit = getPendingSpecialChoice(critRes.state);
    assert.ok(pendingCrit, "Dual-marker Crit must open post-roll pendingSpecialChoice");
    assert.equal(pendingCrit!.outcome, "CRITICAL");
    assert.equal(pendingCrit!.removeAmount, 3);
    assert.deepEqual(
      pendingCrit!.options.map((o) => o.choiceId),
      ["blood", "infection", "keep"]
    );

    // Other packets (e.g. end_activation) are gated while pending
    const gatedEnd = applyMatchAction(
      critRes.state,
      { type: "end_activation", side: "south", unitId: lp.id },
      ruleset
    );
    assert.equal(gatedEnd.ok, false, "end_activation must be blocked while post-roll choice is pending");

    // Tactical AI immediately emits resolve_special_choice
    const aiPick = chooseNextMatchAction(critRes.state, "south", ruleset);
    assert.equal(
      aiPick.packet.type,
      "resolve_special_choice",
      "Tactical AI must immediately emit resolve_special_choice when pending"
    );

    // Resolve choosing "infection" -> removes 3 Infection (4 -> 1), leaves Blood untouched (4)!
    const resolvedCrit = applyMatchAction(
      critRes.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingCrit!.reactionId,
        choice: "infection",
      },
      ruleset
    );
    assert.equal(resolvedCrit.ok, true, resolvedCrit.reason);
    assert.equal(getPendingSpecialChoice(resolvedCrit.state), null);
    assert.equal(resolvedCrit.state.units[lp.id]!.markers.infection, 1);
    assert.equal(resolvedCrit.state.units[lp.id]!.markers.blood, 4);

    // C) Gift of the Sacrament on Single-marker target (Blood only) -> auto-applies with zero extra click
    const singleSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.sacredAffliction,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: lp, x: 10, y: 10, markers: { blood: 2 } },
        { profile: foe, x: 30, y: 30 },
      ],
    });
    const stSingle = applyMatchAction(
      singleSt,
      { type: "start_activation", side: "south", unitId: lp.id },
      ruleset
    ).state;
    const autoBloodRes = applyMatchAction(
      stSingle,
      {
        type: "unit_special_action",
        side: "south",
        unitId: lp.id,
        actionId: "gift_of_the_sacrament",
        targetUnitId: lp.id,
        manualActionDice: [4, 4],
      },
      ruleset
    );
    assert.equal(autoBloodRes.ok, true);
    assert.equal(
      getPendingSpecialChoice(autoBloodRes.state),
      null,
      "Single-marker target must auto-apply without extra click"
    );
    assert.equal(autoBloodRes.state.units[lp.id]!.markers.blood, 1);

    // D) Treat ACTION (Medi-kit): Down + Blood ally -> post-roll choice [Remove 1 Blood] / [Stand Up]; fail ends Activation
    const treatSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: medic, x: 10, y: 10 },
        { profile: ally, x: 10, y: 11.3, markers: { blood: 2 }, flags: ["down"] },
        { profile: foe, x: 30, y: 30 },
      ],
    });
    const stTreat = applyMatchAction(
      treatSt,
      { type: "start_activation", side: "south", unitId: medic.id },
      ruleset
    ).state;
    const treatFail = applyMatchAction(
      stTreat,
      {
        type: "unit_special_action",
        side: "south",
        unitId: medic.id,
        actionId: "treat",
        targetUnitId: ally.id,
        manualActionDice: [1, 2],
      },
      ruleset
    );
    assert.equal(treatFail.ok, true);
    assert.equal(getPendingSpecialChoice(treatFail.state), null);
    assert.equal(
      treatFail.state.activeActivation,
      null,
      "Failed Risky Treat ACTION ends Activation immediately"
    );

    const treatHit = applyMatchAction(
      stTreat,
      {
        type: "unit_special_action",
        side: "south",
        unitId: medic.id,
        actionId: "treat",
        targetUnitId: ally.id,
        manualActionDice: [4, 4],
      },
      ruleset
    );
    assert.equal(treatHit.ok, true);
    const pendingTreat = getPendingSpecialChoice(treatHit.state);
    assert.ok(pendingTreat, "Down+Blood ally must open post-roll Treat choice");
    assert.deepEqual(
      pendingTreat!.options.map((o) => o.choiceId),
      ["remove_blood", "stand_up"]
    );
    const resolvedTreat = applyMatchAction(
      treatHit.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingTreat!.reactionId,
        choice: "stand_up",
      },
      ruleset
    );
    assert.equal(resolvedTreat.ok, true);
    assert.equal(resolvedTreat.state.units[ally.id]!.flags.includes("down"), false);
    assert.equal(resolvedTreat.state.units[ally.id]!.markers.blood, 2);

    // E) BenchTourController holds Beat 1 while pendingSpecialChoice != null and resolves cleanly on Space
    const tpBench = getProvingGroundBench("trench_pilgrims_5g")!;
    const sacIdx = tpBench.tourSteps.findIndex((s) => s.id === "tp5g_lp_sacrament");
    assert.ok(sacIdx >= 0);
    const store = new EngineStore(ruleset);
    let armedExecCount = 0;
    const tour = new BenchTourController(store, {
      armCombatStep: () => true,
      executeCombatStep: () => {
        armedExecCount += 1;
        const cur = store.getState();
        const step = tpBench.tourSteps[sacIdx]!;
        const r = applyMatchAction(
          cur,
          {
            type: "unit_special_action",
            side: "south",
            unitId: step.actorId,
            actionId: "gift_of_the_sacrament",
            targetUnitId: step.actorId,
            manualActionDice: [5, 5],
          },
          ruleset
        );
        if (r.ok) store.replaceMatchState(r.state);
        return r.ok;
      },
      executeLeftHandPath: () => false,
      confirmStagedMove: () => false,
      hasPendingUnresolvedStuntPrompt: () => false,
      confirmStuntPrompt: () => false,
      dismissStuntPrompt: () => {},
      closeCombatPanel: () => {},
      focusCamera: () => {},
      openInspectorTab: () => {},
    });
    tour.startBench("trench_pilgrims_5g", { stepIndex: sacIdx });
    // Space #1 executes Gift of the Sacrament -> opens post-roll choice -> tour MUST stay "armed"
    assert.equal(tour.handleSpace(), true);
    assert.equal(armedExecCount, 1);
    assert.ok(
      getPendingSpecialChoice(store.getState()) !== null,
      "LP has both Infection (ticked 2->3) and Blood (1) so post-roll choice opens"
    );
    assert.equal(
      tour.getSnapshot().phase,
      "armed",
      "BenchTour must NOT mark step resolved until pendingSpecialChoice is resolved"
    );
    // Space #2 resolves the pending special choice -> now transitions to "resolved"!
    assert.equal(tour.handleSpace(), true);
    assert.equal(getPendingSpecialChoice(store.getState()), null);
    assert.equal(tour.getSnapshot().phase, "resolved");
  });

  it("4. Deliverable 4: Infection tick displays prev→next (2→3 not 3→4), hidden DC is hit by Infernal Bomb BLAST with Duck, and trench_pilgrims_5g 17-step audit catches hold", () => {
    // 4.1 Infection tick display (2 -> 3, NOT 3 -> 4 after tick applies!)
    const tpState = getProvingGroundBench("trench_pilgrims_5g")!.buildState();
    const lpProf = tpState.rosters.south.profiles.find((p) => p.code === "LP")!;
    assert.equal(tpState.units[lpProf.id]!.markers.infection, 2);
    const lpAct = applyMatchAction(
      tpState,
      { type: "start_activation", side: "south", unitId: lpProf.id },
      ruleset
    ).state;
    assert.equal(lpAct.units[lpProf.id]!.markers.infection, 3);
    const hooksAfter = evaluateStartOfActivationHooks(lpAct, ruleset, lpProf.id);
    const infHook = hooksAfter.find((h) => h.key === "infection_tick");
    assert.ok(infHook, "Expected infection_tick hook");
    assert.equal(
      infHook!.label,
      "+1 Infection (Tick 2→3)",
      "Infection tick label after increment must display 2→3, NOT 3→4"
    );

    // 4.2 Hidden DC hit by Infernal Bomb BLAST on ?bench=heretic_5h Station 1 with Duck (-1 InjD)
    const h5State = getProvingGroundBench("heretic_5h")!.buildState();
    const aw = h5State.rosters.south.profiles.find((p) => p.code === "AW")!;
    const dc = h5State.rosters.south.profiles.find((p) => p.code === "DC")!;
    const nDuck = h5State.rosters.north.profiles.find((p) => p.code === "N_DUCK")!;
    // Move AW to Station 2 step position and mark DC hidden_stealth
    h5State.units[aw.id] = { ...h5State.units[aw.id]!, x: 14.2, y: 17.8, z: 0 };
    h5State.units[dc.id]!.flags.push("hidden_stealth");

    // Direct Ranged attack from North N_DUCK targeting hidden DC is blocked
    const nDuckRifle = extractUnitCombatActions(h5State, ruleset, nDuck.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.actionMode === "shoot")!;
    const directHiddenPrev = buildCombatPreviewContext({
      state: h5State,
      ruleset,
      attackerId: nDuck.id,
      action: nDuckRifle,
      targetUnitId: dc.id,
    })!;
    assert.equal(
      directHiddenPrev.legality.legal,
      false,
      "Direct Ranged targeting of hidden DC must remain blocked"
    );

    // AW Infernal Bomb targeting ground point (5.0, 17.6, 0) between the two walls hits BOTH N_DUCK and hidden DC with Duck (-1 InjD)!
    const bombAct = extractUnitCombatActions(h5State, ruleset, aw.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_infernalbomb")!;
    const bombPrev = buildCombatPreviewContext({
      state: h5State,
      ruleset,
      attackerId: aw.id,
      action: bombAct,
      targetPoint: { x: 5.0, y: 17.6, z: 0 },
    })!;
    assert.equal(bombPrev.legality.legal, true, bombPrev.legality.reason ?? "");
    const hitIds = (bombPrev.blastPreview?.hits ?? []).map((h) => h.unitId);
    assert.ok(hitIds.includes(nDuck.id), "Infernal Bomb ground blast must hit N_DUCK");
    assert.ok(
      hitIds.includes(dc.id),
      "Infernal Bomb ground blast must hit hidden Death Commando [DC] behind +0.6\" cover wall"
    );
    const dcAffected = (bombPrev.affectedTargets ?? []).find(
      (t) => t.unitId === dc.id
    );
    assert.ok(
      dcAffected?.defense.infernalBombDuckApplied,
      "Hidden [DC] behind low cover wall receives Duck (-1 INJURY DICE) from Infernal Bomb blast"
    );

    // 4.3 Trench Pilgrims 5G Audit Fixes:
    // A) Grand Anchorite [AS2] engaged with [HT5]: NOT forced into auto-Retreat, Move & Charge enabled, Move succeeds cleanly
    const as2 = tpState.rosters.south.profiles.find((p) => p.code === "AS2")!;
    const ht5 = tpState.rosters.north.profiles.find((p) => p.code === "HT5")!;
    const as2Act = applyMatchAction(
      tpState,
      { type: "start_activation", side: "south", unitId: as2.id },
      ruleset
    ).state;
    assert.equal(
      canAutoStageRetreatForEngagedUnit(as2Act, ruleset, as2.id),
      false,
      "Grand Anchorite Impossible to Stop must NOT auto-stage Retreat when engaged"
    );
    const as2Econ = evaluateActivationEconomy(as2Act, ruleset, as2.id)!;
    assert.equal(as2Econ.moveStatus.enabled, true, "Grand Anchorite can Move while engaged");
    assert.equal(as2Econ.chargeStatus.enabled, true, "Grand Anchorite can Charge while engaged");
    const as2Overlay = buildUnitSpatialOverlaySpec(as2Act, ruleset, as2.id, {
      active: false,
      mode: "push",
    })!;
    assert.equal(as2Overlay.activeDragAllowance?.modeLabel, "Move");
    assert.ok(
      as2Overlay.activeDragAllowance?.exemptEnemyTargetIds?.includes(ht5.id),
      "Grand Anchorite Move overlay exempts starting-engaged [HT5]"
    );
    const as2Move = applyMatchAction(
      as2Act,
      { type: "move_unit", side: "south", unitId: as2.id, mode: "move", x: 22.0, y: 8.5 },
      ruleset
    );
    assert.equal(as2Move.ok, true, as2Move.reason);
    assert.ok(as2Move.state.units[as2.id]!.y < 9.0, "Grand Anchorite moved away via Move ACTION");

    // B) Retreat blockers: Sacred Code [LK] AND Goetic Warlock Barbed Embrace block Retreat in both button and auto-stage
    const lk = tpState.rosters.south.profiles.find((p) => p.code === "LK")!;
    const lkAct = applyMatchAction(
      tpState,
      { type: "start_activation", side: "south", unitId: lk.id },
      ruleset
    ).state;
    assert.equal(evaluateActivationEconomy(lkAct, ruleset, lk.id)!.retreatStatus.enabled, false);
    assert.equal(canAutoStageRetreatForEngagedUnit(lkAct, ruleset, lk.id), false);

    const warlock = makeUnit({
      id: "gw1",
      code: "GW1",
      side: "north",
      modelId: "md_goeticwarlock",
      factionId: "fc_hereticlegion",
    });
    const victim = makeUnit({
      id: "vic1",
      code: "V1",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const barbSt = makeMatch({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: victim, x: 10, y: 10 },
        { profile: warlock, x: 10, y: 11.7 }, // 25mm + 40mm -> gap ~0.42" <= 1"
      ],
    });
    const barbAct = applyMatchAction(
      barbSt,
      { type: "start_activation", side: "south", unitId: victim.id },
      ruleset
    ).state;
    const barbEcon = evaluateActivationEconomy(barbAct, ruleset, victim.id)!;
    assert.equal(barbEcon.retreatStatus.enabled, false, "Goetic Warlock Barbed Embrace must block Retreat");
    assert.match(barbEcon.retreatStatus.reason ?? "", /Barbed Embrace/i);
    assert.equal(canAutoStageRetreatForEngagedUnit(barbAct, ruleset, victim.id), false);

    // C) Wrathful Cherub Face: checks FEAR specifically (NEGATE FEAR alone is still affected!)
    const capiroteEnemy = makeUnit({
      id: "cap1",
      code: "CAP1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_ironcapirote"], // grants NEGATE FEAR, NOT FEAR!
    });
    const fearEnemy = makeUnit({
      id: "fear1",
      code: "FEAR1",
      side: "north",
      modelId: "md_warwolfassaultbeast",
      factionId: "fc_hereticlegion",
    });
    const cherubAnchorite = makeUnit({
      id: "ch_as",
      code: "AS_CH",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_wrathfulcherubface"],
    });
    const cherubSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.saintMethodius,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: cherubAnchorite, x: 15, y: 15 },
        { profile: capiroteEnemy, x: 15, y: 17.1 },
        { profile: fearEnemy, x: 17.4, y: 15 },
      ],
    });
    const capAct = applyMatchAction(
      cherubSt,
      { type: "start_activation", side: "north", unitId: capiroteEnemy.id },
      ruleset
    ).state;
    assert.equal(
      evaluateActivationEconomy(capAct, ruleset, capiroteEnemy.id)!.cherubMustRetreatPending,
      true,
      "NEGATE FEAR (non-FEAR) enemy IS affected by Wrathful Cherub Face"
    );
    const fearAct = applyMatchAction(
      cherubSt,
      { type: "start_activation", side: "north", unitId: fearEnemy.id },
      ruleset
    ).state;
    assert.equal(
      evaluateActivationEconomy(fearAct, ruleset, fearEnemy.id)!.cherubMustRetreatPending,
      false,
      "FEAR enemy is exempt from Wrathful Cherub Face"
    );

    // D) Memento Mori blocks TOUGH even if TOUGH is injected via keyword/item, and converts first OoA to No Effect
    const toughProphet = makeUnit({
      id: "wp_tough",
      code: "WPT",
      side: "south",
      modelId: "md_warprophet",
      factionId: PILGRIM_FACTION_IDS.base,
      extraKeywords: ["TOUGH"],
    });
    assert.equal(
      unitHasTough(toughProphet, cat),
      false,
      "Memento Mori blocks TOUGH keyword on War Prophet"
    );
    const mmSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: toughProphet, x: 10, y: 10 },
        { profile: fearEnemy, x: 10, y: 11.7 },
      ],
    });
    const wwAction = extractUnitCombatActions(mmSt, ruleset, fearEnemy.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.actionMode === "fight")!;
    const mmPlan = executeCombatSubAttack({
      state: mmSt,
      ruleset,
      attackerId: fearEnemy.id,
      action: wwAction,
      targetUnitId: toughProphet.id,
      rng: () => 0.99, // rolls all 6s -> guaranteed Crit + OoA!
    });
    assert.equal(mmPlan.legal, true);
    assert.equal(
      mmPlan.targetInjuries[0]?.injury.finalOutcome,
      "NO_EFFECT",
      "Memento Mori must intercept first OoA into No Effect (not TOUGH Down)"
    );
    const wpDelta = mmPlan.unitDeltas.find((d) => d.unitId === toughProphet.id);
    assert.ok(wpDelta?.addFlags.includes("memento_mori_spent"));
    assert.equal(wpDelta?.addFlags.includes("tough_spent"), false);
    assert.equal(wpDelta?.addFlags.includes("down"), false);

    // E) Autocannon Full Auto mid-burst Risky fail aborts remaining shots & ends Activation; Punt Gun Overcharge ends Activation even on miss
    const as1 = tpState.rosters.south.profiles.find((p) => p.code === "AS1")!;
    const ht2 = tpState.rosters.north.profiles.find((p) => p.code === "HT2")!;
    const acSt = structuredClone(tpState);
    acSt.units[as1.id]!.y = 19.3; // disengage from HT3
    const as1Act = applyMatchAction(
      acSt,
      { type: "start_activation", side: "south", unitId: as1.id },
      ruleset
    ).state;
    const acOpt = extractUnitCombatActions(as1Act, ruleset, as1.id).find(
      (a) => a.sourceId === "eq_autocannon"
    )!;
    const acFailPlan = executeCombatSubAttack({
      state: as1Act,
      ruleset,
      attackerId: as1.id,
      action: acOpt,
      targetUnitId: ht2.id,
      toggles: { useAutocannonFullAuto: true },
      subAttackIndex: 2,
      subAttackTotal: 5,
      manualActionDice: [1, 1, 1],
    });
    assert.equal(acFailPlan.nextSubAttackRecommended, false, "Mid-burst Risky fail aborts remaining Full Auto shots");
    assert.match(acFailPlan.endsAttackerActivationReason ?? "", /RISKY/i);

    const pg = tpState.rosters.south.profiles.find((p) => p.code === "PG")!;
    const dl1 = tpState.rosters.north.profiles.find((p) => p.code === "DL1")!;
    const pgAct = applyMatchAction(
      tpState,
      { type: "start_activation", side: "south", unitId: pg.id },
      ruleset
    ).state;
    const pgOpt = extractUnitCombatActions(pgAct, ruleset, pg.id).find(
      (a) => a.sourceId === "eq_puntgun"
    )!;
    const pgMiss = executeCombatSubAttack({
      state: pgAct,
      ruleset,
      attackerId: pg.id,
      action: pgOpt,
      targetUnitId: dl1.id,
      toggles: { usePuntGunOvercharge: true },
      manualActionDice: [1, 1],
    });
    assert.equal(pgMiss.unitDeltas.find((d) => d.unitId === pg.id)?.markerDeltas.blood, 1);
    assert.match(pgMiss.endsAttackerActivationReason ?? "", /Overcharge/i);

    // F) Blessed Stigmata places 0 Blessing when Nun has 0 Blood
    const nun = tpState.rosters.south.profiles.find((p) => p.code === "SN")!;
    const zeroBloodTp = structuredClone(tpState);
    delete zeroBloodTp.units[nun.id]!.markers.blood;
    const nunZeroAct = applyMatchAction(
      zeroBloodTp,
      { type: "start_activation", side: "south", unitId: nun.id },
      ruleset
    ).state;
    assert.equal(
      nunZeroAct.units[nun.id]!.markers.blessing ?? 0,
      0,
      "Blessed Stigmata must NOT place Blessing when 0 Blood was removed"
    );

    // G) PILGRIM Zealous Dash: Base Castigator 6" exempts, Lazarist Castigator does NOT, Listen Here Children 3" exempts
    const pilgrim = makeUnit({
      id: "pilg_z",
      code: "PZ",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
    });
    const lazCast = makeUnit({
      id: "lc1",
      code: "LC1",
      side: "south",
      modelId: "md_lazaristcastigator",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
    });
    const listenLeader = makeUnit({
      id: "ll1",
      code: "LL1",
      side: "south",
      modelId: "md_lazaristprophet",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      abilityIds: ["sk_listenherechildren"],
    });
    const zdLazSt = makeMatch({
      southFaction: PILGRIM_FACTION_IDS.sacredAffliction,
      northFaction: "fc_hereticlegion",
      units: [
        { profile: pilgrim, x: 10, y: 10 },
        { profile: lazCast, x: 13, y: 10 }, // <=6", but Lazarist Castigator lacks Path of Righteousness!
        { profile: listenLeader, x: 18, y: 10 }, // >3"
      ],
    });
    assert.equal(
      evaluatePilgrimZealousDashConstraint(zdLazSt, ruleset, pilgrim.id).applies,
      true,
      "Lazarist Castigator must NOT exempt PILGRIM from Zealous Dash"
    );
    zdLazSt.units[listenLeader.id]!.x = 12.5; // within 3"
    assert.equal(
      evaluatePilgrimZealousDashConstraint(zdLazSt, ruleset, pilgrim.id).applies,
      false,
      "Listen Here, Children within 3\" exempts PILGRIM from Zealous Dash"
    );
  });
});
