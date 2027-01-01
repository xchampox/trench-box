import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState } from "../src/engine/state";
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
  chooseNextMatchAction,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeStandardMoveAllowance,
  evaluateSideMoraleStatus,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  extractUnitCombatActions,
  IRON_SULTANATE_BAKED_IDS,
  IRON_SULTANATE_CAMPAIGN_IDS,
  IRON_SULTANATE_SCRIPTED_IDS,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveEffectiveUnitKeywords,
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
  advancementIds?: string[];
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
      advancements: (opts.advancementIds ?? []).map((id) => ({ id, name: cat.advancements[id]?.name ?? id })),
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
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
    boundAmmunition?: Record<string, string>;
  }>;
}): MatchState {
  const s = createBlankMatchState(ruleset);
  s.turn = opts.turn ?? 1;
  s.activeSide = "south";
  s.rosters.south.faction = opts.southFaction ?? "fc_ironsultanate";
  s.rosters.north.faction = opts.northFaction ?? "fc_newantioch";
  s.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 555,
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
  for (const u of opts.units) {
    s.rosters[u.profile.side].profiles.push(u.profile);
    s.units[u.profile.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: u.profile.side === "south" ? 0 : 180,
      markers: { ...(u.markers ?? {}) },
      flags: [...(u.flags ?? [])],
      ...(u.boundAmmunition ? { boundAmmunition: { ...u.boundAmmunition } } : {}),
    };
  }
  s.scenarioState.startingMoraleCount.south = s.rosters.south.profiles.length;
  s.scenarioState.startingMoraleCount.north = s.rosters.north.profiles.length;
  return s;
}

describe("Milestone 5E: Iron Sultanate, Iron Wall, House of Wisdom & Alamut Passives", () => {
  it("1. Jezzail Ammunition (+1D Alchemical & AP Corrosive) eligibility + MoveLoS parity, Alchemical Fire vs NEGATE FIRE & Cloak of Alamut Cover", () => {
    const eligibleWeapons = ["eq_jezzail", "eq_siegejezzail", "eq_alaybozan", "eq_halberdgun"] as const;
    const ineligibleWeapons = ["eq_musket", "eq_pistol", "eq_grenades", "eq_masterworkjezzail"] as const;

    const target = makeUnit({
      id: "t1", code: "T1", side: "north", modelId: "md_yeoman", armour: -2,
      equipmentIds: ["eq_reinforcedarmour"], keywords: ["NEW ANTIOCH"],
    });

    for (const wId of eligibleWeapons) {
      const shooter = makeUnit({
        id: "s1", code: "S1", side: "south", modelId: "md_yuzbasicaptain", rangedDice: 0,
        equipmentIds: [wId, "eq_alchemicalammunition"], keywords: ["SULTANATE", "ELITE", "STRONG"],
      });
      const st = makeBoard({ units: [{ profile: shooter, x: 10, y: 10 }, { profile: target, x: 10, y: 16 }] });
      const act = extractUnitCombatActions(st, ruleset, shooter.id, { ignoreActivationLocks: true })
        .find((a) => a.isRangedAttack && a.sourceId === wId);
      assert.ok(act, `${wId} should produce a Ranged Shoot action`);
      assert.equal(act!.parsed.actionDiceMod, 1, `${wId} should receive +1D from Alchemical Ammunition`);

      // Explicit boundAmmunition must NOT double-dip to +2D
      st.units[shooter.id].boundAmmunition = { [wId]: "eq_alchemicalammunition" };
      const actBound = extractUnitCombatActions(st, ruleset, shooter.id, { ignoreActivationLocks: true })
        .find((a) => a.isRangedAttack && a.sourceId === wId)!;
      assert.equal(actBound.parsed.actionDiceMod, 1, `${wId} must not double-dip Alchemical Ammunition when bound`);

      // MoveLoS parity
      const los = computeMoveLoSSightlines({ state: st, ruleset, unitId: shooter.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move" });
      const tLine = los?.targets.find((t) => t.targetUnitId === target.id);
      assert.ok(tLine?.courtRangedModifiers?.some((m) => /Alchemical Ammunition/i.test(m.label) && m.value === 1), `MoveLoS must mirror Alchemical Ammunition on ${wId}`);

      // Corrosive Ammunition -> ARMOUR PIERCING
      const corrShooter = makeUnit({
        id: "s2", code: "S2", side: "south", modelId: "md_yuzbasicaptain", rangedDice: 0,
        equipmentIds: [wId, "eq_corrosiveammunition"], keywords: ["SULTANATE", "ELITE", "STRONG"],
      });
      const stCorr = makeBoard({ units: [{ profile: corrShooter, x: 10, y: 10 }, { profile: target, x: 10, y: 16 }] });
      const corrAct = extractUnitCombatActions(stCorr, ruleset, corrShooter.id, { ignoreActivationLocks: true })
        .find((a) => a.isRangedAttack && a.sourceId === wId)!;
      assert.equal(corrAct.parsed.armourPiercingCount, 1, `${wId} should receive ARMOUR PIERCING from Corrosive Ammunition`);
    }

    for (const wId of ineligibleWeapons) {
      const shooter = makeUnit({
        id: "s3", code: "S3", side: "south", modelId: "md_yuzbasicaptain", rangedDice: 0,
        equipmentIds: [wId, "eq_alchemicalammunition", "eq_corrosiveammunition"], keywords: ["SULTANATE", "ELITE"],
      });
      const st = makeBoard({ units: [{ profile: shooter, x: 10, y: 10 }, { profile: target, x: 10, y: 15 }] });
      const act = extractUnitCombatActions(st, ruleset, shooter.id, { ignoreActivationLocks: true })
        .find((a) => a.isRangedAttack && a.sourceId === wId)!;
      const expectedBaseDice = wId === "eq_masterworkjezzail" ? 1 : 0;
      assert.equal(act.parsed.actionDiceMod, expectedBaseDice, `${wId} must NOT gain Alchemical Ammunition`);
      assert.equal(act.parsed.armourPiercingCount, 0, `${wId} must NOT gain Corrosive Ammunition`);
      const los = computeMoveLoSSightlines({ state: st, ruleset, unitId: shooter.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move" });
      const tLine = los?.targets.find((t) => t.targetUnitId === target.id);
      assert.equal(tLine?.courtRangedModifiers?.some((m) => /Alchemical Ammunition/i.test(m.label)) ?? false, false, `MoveLoS must not apply Alchemical Ammunition to ${wId}`);
    }

    // Alchemical Fire (Unfettered Flame): Ranged FIRE attacks bypass target NEGATE FIRE (including DEMONIC)
    const pyro = makeUnit({
      id: "pyro", code: "PY", side: "south", modelId: "md_jabireanalchemist", rangedDice: 2, meleeDice: 1,
      equipmentIds: ["eq_flamethrower", "eq_alchemicalfire", "eq_apollyonsember", "eq_swordaxe"],
      keywords: ["SULTANATE", "ELITE"],
    });
    const demon = makeUnit({
      id: "dem", code: "DM", side: "north", modelId: "md_hellknight",
      keywords: ["THE COURT", "DEMONIC", "NEGATE FIRE"],
    });
    const stFire = makeBoard({ units: [{ profile: pyro, x: 10, y: 10 }, { profile: demon, x: 10, y: 14 }] });
    const flameAct = extractUnitCombatActions(stFire, ruleset, pyro.id, { ignoreActivationLocks: true })
      .find((a) => a.isRangedAttack && a.sourceId === "eq_flamethrower")!;
    const flamePrev = buildCombatPreviewContext({ state: stFire, ruleset, attackerId: pyro.id, action: flameAct, targetUnitId: demon.id });
    assert.equal(flamePrev.targetDefense!.negatesFire, false, "Alchemical Fire must bypass target NEGATE FIRE on Ranged Attacks");
    const flameExec = executeCombatSubAttack({
      state: stFire, ruleset, attackerId: pyro.id, action: flameAct, targetUnitId: demon.id,
      perTargetDecisions: { [demon.id]: { manualInjuryDice: [2, 2] } },
    });
    assert.equal(flameExec.legal, true);
    const demonDelta = flameExec.unitDeltas.find((d) => d.unitId === demon.id);
    assert.ok((demonDelta?.markerDeltas.blood ?? 0) >= 1, "Unfettered Flame Ranged FIRE attack must place FIRE Blood Marker on DEMONIC/NEGATE FIRE target");

    // Melee FIRE attack must NOT bypass NEGATE FIRE
    const stFireMelee = makeBoard({ units: [{ profile: pyro, x: 10, y: 10 }, { profile: demon, x: 10, y: 11.6 }] });
    const meleeAct = extractUnitCombatActions(stFireMelee, ruleset, pyro.id, { ignoreActivationLocks: true })
      .find((a) => a.isMeleeAttack && (a.sourceId === "eq_sword" || a.sourceId === "eq_swordaxe"))!;
    const meleePrev = buildCombatPreviewContext({ state: stFireMelee, ruleset, attackerId: pyro.id, action: meleeAct, targetUnitId: demon.id });
    assert.equal(meleePrev.targetDefense!.negatesFire, true, "Alchemical Fire must NOT bypass NEGATE FIRE on Melee Attacks");

    // Cloak of Alamut (Blend In): -2D total vs Ranged in Cover (and MoveLoS parity), 0 Cloak penalty without Cover or vs Hunter (IGNORE COVER)
    const rifleman = makeUnit({ id: "rf", code: "RF", side: "south", modelId: "md_yeoman", rangedDice: 0, equipmentIds: ["eq_boltactionrifle"], keywords: ["NEW ANTIOCH"] });
    const hunter = makeUnit({ id: "hu", code: "HU", side: "south", modelId: "md_yeoman", rangedDice: 0, equipmentIds: ["eq_boltactionrifle"], advancementIds: ["sk_hunter"], keywords: ["NEW ANTIOCH"] });
    const cloaked = makeUnit({ id: "cl", code: "CL", side: "north", modelId: "md_sultanateassassin", equipmentIds: ["eq_cloakofalamut"], keywords: ["SULTANATE", "ELITE"] });

    const stCover = makeBoard({
      units: [
        { profile: rifleman, x: 10, y: 10 },
        { profile: hunter, x: 12, y: 10 },
        { profile: cloaked, x: 10, y: 18, flags: ["dug_in"] },
      ],
    });
    const rfShot = extractUnitCombatActions(stCover, ruleset, rifleman.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const prevCover = buildCombatPreviewContext({ state: stCover, ruleset, attackerId: rifleman.id, action: rfShot, targetUnitId: cloaked.id });
    assert.equal(prevCover.totalActionDiceMod, -2, "Cloak of Alamut in Cover must yield -2D total (-1 Cover + -1 Cloak)");
    assert.ok(prevCover.actionModifiers.some((m) => /Cloak of Alamut/i.test(m.label) && m.value === -1));
    const losCover = computeMoveLoSSightlines({ state: stCover, ruleset, unitId: rifleman.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move" });
    const clLine = losCover?.targets.find((t) => t.targetUnitId === cloaked.id);
    assert.ok(clLine?.courtRangedModifiers?.some((m) => /Cloak of Alamut/i.test(m.label) && m.value === -1), "MoveLoS must mirror Cloak of Alamut Cover penalty");

    // Hunter ignores Cover -> Cloak of Alamut does NOT trigger
    const huShot = extractUnitCombatActions(stCover, ruleset, hunter.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const prevHunter = buildCombatPreviewContext({ state: stCover, ruleset, attackerId: hunter.id, action: huShot, targetUnitId: cloaked.id });
    assert.equal(prevHunter.totalActionDiceMod, 0, "Cloak of Alamut must not apply when attacker ignores Cover");

    // Open ground (no Cover) -> Cloak of Alamut does NOT trigger
    stCover.units[cloaked.id].flags = [];
    const prevOpen = buildCombatPreviewContext({ state: stCover, ruleset, attackerId: rifleman.id, action: rfShot, targetUnitId: cloaked.id });
    assert.equal(prevOpen.totalActionDiceMod, 0, "Cloak of Alamut must not apply without Cover");
  });

  it("2. Counter-Charge (First Action Charge only), Base Sultanate Gear (Marid Shovel, Fire Shield, Regimental Kaşık, Takwin Anqā Bird) & Unit Passives (Mubarizun, Mehterân, Lion Pin)", () => {
    const dervish = makeUnit({
      id: "dv", code: "DV", side: "south", modelId: "md_janissaries_mv_dervish", meleeDice: 1, rangedDice: 1,
      equipmentIds: ["eq_swordaxe", "eq_grenades"], abilityIds: ["ab_countercharge"], keywords: ["SULTANATE"],
    });
    const foe = makeUnit({ id: "foe", code: "F1", side: "north", modelId: "md_yeoman", keywords: ["NEW ANTIOCH"] });

    // A) Charge as VERY FIRST action -> Counter-Charge +1D Melee (even if ASSAULT grenade thrown AFTER Charge!)
    let st = makeBoard({ units: [{ profile: dervish, x: 10, y: 10 }, { profile: foe, x: 10, y: 14 }] });
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: dervish.id }, ruleset);
    assert.equal(r.ok, true); st = r.state;
    r = applyMatchAction(st, { type: "declare_charge", side: "south", unitId: dervish.id, targetUnitIds: [foe.id] }, ruleset);
    assert.equal(r.ok, true); st = r.state;
    // Place in melee reach
    st.units[dervish.id].y = 12.4;
    const swAct = extractUnitCombatActions(st, ruleset, dervish.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    const prevFirst = buildCombatPreviewContext({ state: st, ruleset, attackerId: dervish.id, action: swAct, targetUnitId: foe.id });
    assert.ok(prevFirst.actionModifiers.some((m) => /Counter-Charge/i.test(m.label) && m.value === 1), "Counter-Charge must grant +1D Melee when Charge is first Action");

    // B) Dash BEFORE Charge -> Counter-Charge FORFEITED (0D)
    let stDash = makeBoard({ units: [{ profile: dervish, x: 10, y: 10 }, { profile: foe, x: 10, y: 14 }] });
    stDash = applyMatchAction(stDash, { type: "start_activation", side: "south", unitId: dervish.id }, ruleset).state;
    stDash.activeActivation!.appliedTriggers.push("first_action_non_charge");
    stDash.activeActivation!.dashAttempted = true;
    stDash.activeActivation!.dashPassed = true;
    stDash = applyMatchAction(stDash, { type: "declare_charge", side: "south", unitId: dervish.id, targetUnitIds: [foe.id] }, ruleset).state;
    stDash.units[dervish.id].y = 12.4;
    const prevAfterDash = buildCombatPreviewContext({ state: stDash, ruleset, attackerId: dervish.id, action: swAct, targetUnitId: foe.id });
    assert.equal(prevAfterDash.actionModifiers.some((m) => /Counter-Charge/i.test(m.label)), false, "Counter-Charge must be forfeited if preceded by Dash");

    // C) ASSAULT Shoot BEFORE Charge -> Counter-Charge FORFEITED (0D)
    let stShoot = makeBoard({ units: [{ profile: dervish, x: 10, y: 10 }, { profile: foe, x: 10, y: 14 }] });
    stShoot = applyMatchAction(stShoot, { type: "start_activation", side: "south", unitId: dervish.id }, ruleset).state;
    const grAct = extractUnitCombatActions(stShoot, ruleset, dervish.id).find((a) => a.isRangedAttack && a.sourceId === "eq_grenades")!;
    const shootRes = applyMatchAction(stShoot, {
      type: "declare_attack", side: "south", unitId: dervish.id, actionKey: grAct.actionKey, targetUnitId: foe.id,
    }, ruleset);
    assert.equal(shootRes.ok, true); stShoot = shootRes.state;
    const chAfterShoot = applyMatchAction(stShoot, { type: "declare_charge", side: "south", unitId: dervish.id, targetUnitIds: [foe.id] }, ruleset);
    assert.equal(chAfterShoot.ok, true); stShoot = chAfterShoot.state;
    stShoot.units[dervish.id].y = 12.4;
    const prevAfterAssault = buildCombatPreviewContext({ state: stShoot, ruleset, attackerId: dervish.id, action: swAct, targetUnitId: foe.id });
    assert.equal(prevAfterAssault.actionModifiers.some((m) => /Counter-Charge/i.test(m.label)), false, "Counter-Charge must be forfeited if preceded by ASSAULT Shoot");

    // Mubarizun (+1 InjD vs TOUGH on Yüzbaşı, NOT on Silahdar) & Paid Janissary Veteran upgrade gate
    assert.equal(PAID_UNIT_UPGRADE_ID_SET.has("ab_janissaryveteran"), true, "ab_janissaryveteran must be registered in PAID_UNIT_UPGRADE_ID_SET");
    const yuzbasi = makeUnit({ id: "yz", code: "YZ", side: "south", modelId: "md_yuzbasicaptain", rangedDice: 2, equipmentIds: ["eq_jezzail"], keywords: ["SULTANATE", "ELITE"] });
    const silahdar = makeUnit({ id: "sl", code: "SL", side: "south", modelId: "md_yuzbasicaptain_mv_silahdar", rangedDice: 2, equipmentIds: ["eq_alaybozan"], keywords: ["SULTANATE", "ELITE"] });
    const toughFoe = makeUnit({ id: "tf", code: "TF", side: "north", modelId: "md_brazenbull", keywords: ["TOUGH"] });
    const stMub = makeBoard({ units: [{ profile: yuzbasi, x: 10, y: 10 }, { profile: silahdar, x: 12, y: 10 }, { profile: toughFoe, x: 10, y: 16 }] });
    const yzShot = extractUnitCombatActions(stMub, ruleset, yuzbasi.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const slShot = extractUnitCombatActions(stMub, ruleset, silahdar.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    assert.ok(buildCombatPreviewContext({ state: stMub, ruleset, attackerId: yuzbasi.id, action: yzShot, targetUnitId: toughFoe.id }).targetDefense!.injuryModifiers.some((m) => /Mubarizun/i.test(m.label) && m.value === 1));
    assert.equal(buildCombatPreviewContext({ state: stMub, ruleset, attackerId: silahdar.id, action: slShot, targetUnitId: toughFoe.id }).targetDefense!.injuryModifiers.some((m) => /Mubarizun/i.test(m.label)), false, "Silahdar replaces Mubarizun and must not gain it");
    assert.equal(validateUnitLoadout({ catalog: cat, factionId: "fc_ironsultanate_fv_defendersoftheironwall", profile: silahdar, sandboxOverride: false }).valid, true, "Silahdar may legally equip Alaybozan");

    // Mehterân + Regimental Kaşık (Dash +1D within 4" & Janissary Morale Exemption)
    const jan = makeUnit({ id: "jn", code: "JN", side: "south", modelId: "md_janissaries", abilityIds: ["ab_mehteran"], keywords: ["SULTANATE", "STRONG"] });
    const kasikBearer = makeUnit({ id: "kb", code: "KB", side: "south", modelId: "md_yuzbasicaptain", equipmentIds: ["eq_regimentalkasik"], keywords: ["SULTANATE", "ELITE", "LEADER"] });
    const yzUnpaid = makeUnit({ id: "yu", code: "YU", side: "south", modelId: "md_yuzbasicaptain", keywords: ["SULTANATE", "ELITE", "LEADER"] });
    const yzPaid = makeUnit({ id: "yp", code: "YP", side: "south", modelId: "md_yuzbasicaptain", purchasedUpgrades: ["ab_janissaryveteran"], keywords: ["SULTANATE", "ELITE", "LEADER"] });
    const stMeh = makeBoard({
      units: [
        { profile: jan, x: 10, y: 10, flags: ["down"] },
        { profile: kasikBearer, x: 12, y: 10 },
        { profile: yzUnpaid, x: 11, y: 10 },
        { profile: yzPaid, x: 11.5, y: 10 },
      ],
    });
    assert.equal(computeDashRollModifiers(stMeh, ruleset, yzUnpaid.id).diceMod, 0, "Unpurchased Janissary Veteran must not grant Mehterân");
    assert.equal(computeDashRollModifiers(stMeh, ruleset, yzPaid.id).diceMod, 1, "Purchased Janissary Veteran near Regimental Kaşık gains +1D Mehterân Dash");
    const morale = evaluateSideMoraleStatus(stMeh, ruleset, "south");
    assert.equal(morale.downCount, 0, "Regimental Kaşık must exempt Down Janissary from Morale casualties");

    // Marid Shovel as 1H Trench Club + Fire Shield (-1 InjD vs IGNORE ARMOUR FIRE) + Takwin Anqa Bird (Risky melee)
    const bull = makeUnit({ id: "bb", code: "BB", side: "south", modelId: "md_brazenbull", baseMm: 60, meleeDice: 2, equipmentIds: ["eq_maridshovel"], keywords: ["SULTANATE", "STRONG"] });
    const fireShooter = makeUnit({ id: "fs", code: "FS", side: "south", modelId: "md_jabireanalchemist", rangedDice: 2, equipmentIds: ["eq_flamethrower"], keywords: ["SULTANATE", "ELITE"] });
    const shieldedAnqa = makeUnit({ id: "sa", code: "SA", side: "north", modelId: "md_yuzbasicaptain", equipmentIds: ["eq_fireshield", "eq_takwinanqabird"], keywords: ["SULTANATE", "ELITE"] });
    const stGear = makeBoard({ units: [{ profile: bull, x: 10, y: 10 }, { profile: fireShooter, x: 10, y: 14 }, { profile: shieldedAnqa, x: 10, y: 11.9 }] });
    const maridClub = extractUnitCombatActions(stGear, ruleset, bull.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack && a.sourceId === "eq_maridshovel");
    assert.ok(maridClub, "Marid Shovel must expose a Trench Club Melee Attack");
    const bullVsAnqa = buildCombatPreviewContext({ state: stGear, ruleset, attackerId: bull.id, action: maridClub!, targetUnitId: shieldedAnqa.id });
    assert.equal(bullVsAnqa.isRisky, true, "Takwin Anqā Bird must make incoming Melee Attacks Risky");
    const flAct = extractUnitCombatActions(stGear, ruleset, fireShooter.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const flPrev = buildCombatPreviewContext({ state: stGear, ruleset, attackerId: fireShooter.id, action: flAct, targetUnitId: shieldedAnqa.id });
    assert.ok(flPrev.targetDefense!.injuryModifiers.some((m) => /Fire Shield/i.test(m.label) && m.value === -1), "Fire Shield must apply -1 INJURY DICE vs FIRE even with IGNORE ARMOUR");

    // Lion of Jabir Pin: blocks stand_up_decision for <=40mm Down enemy within 1" (even while Lion is Down), allows 50mm+
    const lion = makeUnit({ id: "ln", code: "LN", side: "north", modelId: "md_lionsofjabir", baseMm: 50, abilityIds: ["ab_pin"], keywords: ["SULTANATE"] });
    const smallDown = makeUnit({ id: "sm", code: "SM", side: "south", modelId: "md_yeoman", baseMm: 32, keywords: ["NEW ANTIOCH"] });
    const bigDown = makeUnit({ id: "bg", code: "BG", side: "south", modelId: "md_brazenbull", baseMm: 60, keywords: ["SULTANATE"] });
    let stPin = makeBoard({
      units: [
        { profile: smallDown, x: 10, y: 10, flags: ["down"] },
        { profile: bigDown, x: 13, y: 10, flags: ["down"] },
        { profile: lion, x: 11.5, y: 10, flags: ["down"] },
      ],
    });
    stPin = applyMatchAction(stPin, { type: "start_activation", side: "south", unitId: smallDown.id }, ruleset).state;
    const blockedStand = applyMatchAction(stPin, { type: "stand_up_decision", side: "south", unitId: smallDown.id, decision: "stood_half" }, ruleset);
    assert.equal(blockedStand.ok, false, "Lion of Jabir Pin must prevent <=40mm Down enemy within 1\" from standing up");
    const stayDownOk = applyMatchAction(stPin, { type: "stand_up_decision", side: "south", unitId: smallDown.id, decision: "stay_down" }, ruleset);
    assert.equal(stayDownOk.ok, true, "Pinned unit may legally choose stay_down");

    let stPinBig = makeBoard({ units: [{ profile: bigDown, x: 10, y: 10, flags: ["down"] }, { profile: lion, x: 12.2, y: 10 }] });
    stPinBig = applyMatchAction(stPinBig, { type: "start_activation", side: "south", unitId: bigDown.id }, ruleset).state;
    const bigStand = applyMatchAction(stPinBig, { type: "stand_up_decision", side: "south", unitId: bigDown.id, decision: "stood_half" }, ruleset);
    assert.equal(bigStand.ok, true, "Lion of Jabir Pin must NOT block 50mm/60mm base models from standing up");
  });

  it("3. Defenders of the Iron Wall: Marksmanship (+2D Elevated + MoveLoS), Siege Jezzail Teams (<=1\" ally + MoveLoS), Sapper Corps (+1D Climb & 0-4 Roster), Sipahi & Far from the Sublime Gate", () => {
    const iwFaction = "fc_ironsultanate_fv_defendersoftheironwall";
    const janOfficer = makeUnit({
      id: "jo", code: "JO", side: "south", modelId: "md_janissaries_mv_officer", factionId: iwFaction,
      rangedDice: 1, equipmentIds: ["eq_siegejezzail"], keywords: ["SULTANATE", "STRONG"],
    });
    const ally = makeUnit({ id: "al", code: "AL", side: "south", modelId: "md_azeb", factionId: iwFaction, keywords: ["SULTANATE"] });
    const sapper = makeUnit({ id: "sp", code: "SP", side: "south", modelId: "md_sultanatesapper", factionId: iwFaction, keywords: ["SULTANATE"] });
    const normalSapper = makeUnit({ id: "ns", code: "NS", side: "north", modelId: "md_sultanatesapper", factionId: "fc_ironsultanate", keywords: ["SULTANATE"] });
    const target = makeUnit({ id: "tg", code: "TG", side: "north", modelId: "md_yeoman", keywords: ["NEW ANTIOCH"] });

    // Elevated +3.0" & ally within 1.0" base-edge (32mm + 25mm radii ~1.12", center dist 2.0" -> gap ~0.88" <= 1.0")
    const stIw = makeBoard({
      southFaction: iwFaction,
      units: [
        { profile: janOfficer, x: 10, y: 10, z: 3.0 },
        { profile: ally, x: 12.0, y: 10, z: 3.0 },
        { profile: sapper, x: 15, y: 10, z: 0 },
        { profile: normalSapper, x: 20, y: 20, z: 0 },
        { profile: target, x: 10, y: 20, z: 0 },
      ],
    });

    const sjAct = extractUnitCombatActions(stIw, ruleset, janOfficer.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack && a.sourceId === "eq_siegejezzail")!;
    const prevElevTeam = buildCombatPreviewContext({ state: stIw, ruleset, attackerId: janOfficer.id, action: sjAct, targetUnitId: target.id });
    assert.ok(prevElevTeam.actionModifiers.some((m) => /Marksmanship of the Iron Wall/i.test(m.label) && m.value === 2), "Iron Wall Elevated Ranged must grant +2D");
    assert.ok(prevElevTeam.actionModifiers.some((m) => /Siege Jezzail Teams/i.test(m.label) && m.value === 1), "Siege Jezzail Teams must grant +1D with ally <=1\"");
    assert.equal(prevElevTeam.totalActionDiceMod, 1 + 2 + 1, "Ranged +1 + Elevated +2 + Siege Jezzail Teams +1 = +4D");

    // MoveLoS parity at elevated ghost pose with ally <= 1.0"
    const losIw = computeMoveLoSSightlines({ state: stIw, ruleset, unitId: janOfficer.id, originPos: { x: 10, y: 10, z: 3.0, rot: 0 }, originStage: "move" });
    const tgLine = losIw?.targets.find((t) => t.targetUnitId === target.id);
    assert.equal(tgLine?.courtRangedDiceMod, 2, "MoveLoS must mirror net +1D Marksmanship (above standard Elevated) + +1D Siege Jezzail Teams = +2D");

    // Move ally beyond 1.0" -> Siege Jezzail Teams drops to 0
    stIw.units[ally.id].x = 14.0;
    const prevFar = buildCombatPreviewContext({ state: stIw, ruleset, attackerId: janOfficer.id, action: sjAct, targetUnitId: target.id });
    assert.equal(prevFar.actionModifiers.some((m) => /Siege Jezzail Teams/i.test(m.label)), false, "Siege Jezzail Teams must be 0 when ally is >1.0\" away");

    // Sapper Corps: +1D on sheer_climb (NOT gap_jump, NOT non-Iron-Wall Sapper) + 0-4 Sapper roster parity
    const iwClimb = evaluateUnitStuntModifiers(stIw, ruleset, sapper.id, "sheer_climb");
    assert.equal(iwClimb.diceMod, 1, "Iron Wall Sultanate Sapper must gain +1D on sheer_climb");
    assert.equal(evaluateUnitStuntModifiers(stIw, ruleset, sapper.id, "gap_jump").diceMod, 0, "Sapper Corps must NOT apply to gap_jump");
    assert.equal(evaluateUnitStuntModifiers(stIw, ruleset, normalSapper.id, "sheer_climb").diceMod, 0, "Base Sultanate Sapper must NOT gain Sapper Corps climb bonus");

    // Roster 0-4 Sapper parity + Far from the Sublime Gate ban + Sipahi SULTANATE keyword
    const silahdar = makeUnit({ id: "r_sl", code: "SL", side: "south", modelId: "md_silahdar", factionId: iwFaction });
    const fourSappers = [1, 2, 3, 4].map((n) => makeUnit({ id: `r_sp${n}`, code: `SP${n}`, side: "south", modelId: "md_sultanatesapper", factionId: iwFaction }));
    const rosterRep = validateWarbandRoster({ ruleset, factionId: iwFaction, profiles: [silahdar, ...fourSappers], maxDucats: 1000 });
    assert.equal(rosterRep.rosterViolations.some((v) => /Sapper/i.test(v)), false, "Defenders of the Iron Wall must legally allow 4 Sultanate Sappers (0-4)");

    const illegalCloak = makeUnit({ id: "ic", code: "IC", side: "south", modelId: "md_silahdar", factionId: iwFaction, equipmentIds: ["eq_cloakofalamut"], keywords: ["SULTANATE", "ELITE"] });
    assert.equal(validateUnitLoadout({ catalog: cat, factionId: iwFaction, profile: illegalCloak, sandboxOverride: false }).valid, false, "Far from the Sublime Gate must reject Cloak of Alamut");

    const sipahi = makeUnit({ id: "sip", code: "SIP", side: "south", modelId: "md_mamlukfaris_mv_sipahi", factionId: iwFaction });
    const sipKws = resolveEffectiveUnitKeywords(stIw, cat, iwFaction, sipahi);
    assert.equal(sipKws.has("SULTANATE"), true, "Sipahi must have SULTANATE keyword");
    assert.equal(sipKws.has("MERCENARY"), false, "Sipahi must replace MERCENARY keyword");
  });

  it("4. House of Wisdom (Takwin Homunculus Formulae, Philosophy, Güreş) & Fida'i of Alamut (Whirling Dervishes, Mirage of Time, Thunderbolt baked-stat guard)", () => {
    const howFaction = "fc_ironsultanate_fv_houseofwisdom";
    const homunculus = makeUnit({
      id: "hm", code: "HM", side: "south", modelId: "md_homunculus", factionId: howFaction,
      meleeDice: 1, rangedDice: 1,
      abilityIds: ["ab_pummellingblows", "ab_artificiallife"],
      upgradeIds: [
        "up_alchemicalformulae_startlingspeed",
        "up_alchemicalformulae_hypnoticeyes",
        "up_alchemicalformulae_elementalresistance",
        "up_alchemicalformulae_additionalarm",
        "up_alchemicalformulae_regenerativetissue",
      ],
      keywords: ["SULTANATE", "ARTIFICIAL"],
    });
    const philosopher = makeUnit({
      id: "ph", code: "PH", side: "south", modelId: "md_jabireanalchemist", factionId: howFaction,
      upgradeIds: ["up_philosophypoetryandtheology"],
      advancementIds: ["sk_gures"],
      meleeDice: 1, equipmentIds: ["eq_swordaxe"],
      keywords: ["SULTANATE", "ELITE"],
    });
    const yeoman = makeUnit({ id: "ym", code: "YM", side: "north", modelId: "md_yeoman", meleeDice: 0, equipmentIds: ["eq_swordaxe", "eq_flamethrower"], keywords: ["NEW ANTIOCH"] });
    const sniper = makeUnit({ id: "sn", code: "SN", side: "north", modelId: "md_sniperpriest", meleeDice: 0, equipmentIds: ["eq_swordaxe"], keywords: ["TRENCH PILGRIMS"] });
    const grail = makeUnit({ id: "gr", code: "GR", side: "north", modelId: "md_grailthrall", meleeDice: 0, equipmentIds: ["eq_swordaxe"], keywords: ["BLACK GRAIL"] });

    const stHow = makeBoard({
      southFaction: howFaction,
      units: [
        { profile: homunculus, x: 10, y: 10 },
        { profile: philosopher, x: 14, y: 10, flags: ["down"] },
        { profile: yeoman, x: 10, y: 11.5 },
        { profile: sniper, x: 11.4, y: 10 },
        { profile: grail, x: 8.6, y: 10 },
      ],
    });
    stHow.sideState = { south: { shaken: true }, north: { shaken: false } };

    // Pummelling Blows + Additional Arm -> penalty-free CLEAVE 2 unarmed melee
    const pummel = extractUnitCombatActions(stHow, ruleset, homunculus.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack && a.sourceId === "ab_pummellingblows");
    assert.ok(pummel && pummel.parsed.actionDiceMod === 0 && pummel.parsed.cleaveCount === 2, "Pummelling Blows + Additional Arm must grant penalty-free CLEAVE 2 unarmed Melee");

    // Startling Speed -> +1D Dash
    assert.equal(computeDashRollModifiers(stHow, ruleset, homunculus.id).diceMod, 1, "Startling Speed must grant +1D Dash");

    // Hypnotic Eyes -> -1D Melee from Yeoman, bypassed by Sniper Priest & BLACK GRAIL
    const ymSw = extractUnitCombatActions(stHow, ruleset, yeoman.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    const snSw = extractUnitCombatActions(stHow, ruleset, sniper.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    const grSw = extractUnitCombatActions(stHow, ruleset, grail.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    assert.ok(buildCombatPreviewContext({ state: stHow, ruleset, attackerId: yeoman.id, action: ymSw, targetUnitId: homunculus.id }).actionModifiers.some((m) => /Hypnotic Eyes/i.test(m.label) && m.value === -1));
    assert.equal(buildCombatPreviewContext({ state: stHow, ruleset, attackerId: sniper.id, action: snSw, targetUnitId: homunculus.id }).actionModifiers.some((m) => /Hypnotic Eyes/i.test(m.label)), false, "Sniper Priest must ignore Hypnotic Eyes");
    assert.equal(buildCombatPreviewContext({ state: stHow, ruleset, attackerId: grail.id, action: grSw, targetUnitId: homunculus.id }).actionModifiers.some((m) => /Hypnotic Eyes/i.test(m.label)), false, "BLACK GRAIL must ignore Hypnotic Eyes");

    // Elemental Resistance -> NEGATE FIRE + NEGATE GAS + -1 InjD vs FIRE
    const hmKws = resolveEffectiveUnitKeywords(stHow, cat, howFaction, homunculus);
    assert.equal(hmKws.has("NEGATE FIRE") && hmKws.has("NEGATE GAS") && hmKws.has("REGENERATE 1"), true, "Elemental Resistance & Regenerative Tissue keywords must resolve");
    const ymFl = extractUnitCombatActions(stHow, ruleset, yeoman.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack && a.sourceId === "eq_flamethrower")!;
    const flVsHm = buildCombatPreviewContext({ state: stHow, ruleset, attackerId: yeoman.id, action: ymFl, targetUnitId: homunculus.id });
    assert.ok(flVsHm.targetDefense!.injuryModifiers.some((m) => /Elemental Resistance/i.test(m.label) && m.value === -1));

    // Philosophy, Poetry & Theology suppresses Shaken Risky + grants NEGATE FEAR + +1D Morale while standing; Güreş ignores Down -1D & grants +1D/+1 InjD vs Down
    const phKws = resolveEffectiveUnitKeywords(stHow, cat, howFaction, philosopher);
    assert.equal(phKws.has("NEGATE FEAR"), true, "Philosophy, Poetry & Theology must grant NEGATE FEAR");
    const hmAttackPrev = buildCombatPreviewContext({ state: stHow, ruleset, attackerId: homunculus.id, action: pummel!, targetUnitId: yeoman.id });
    assert.equal(hmAttackPrev.isRisky, false, "Philosophy, Poetry & Theology must suppress Shaken forced-Risky rolls");
    stHow.units[yeoman.id].x = 14; stHow.units[yeoman.id].y = 11.4; stHow.units[yeoman.id].flags = ["down"];
    const phSw = extractUnitCombatActions(stHow, ruleset, philosopher.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    const guresPrev = buildCombatPreviewContext({ state: stHow, ruleset, attackerId: philosopher.id, action: phSw, targetUnitId: yeoman.id });
    assert.equal(guresPrev.actionModifiers.some((m) => /Attacker Down/i.test(m.label)), false, "Güreş must ignore -1D Down penalty on attacker");
    assert.ok(guresPrev.actionModifiers.some((m) => /Güreş/i.test(m.label) && m.value === 1), "Güreş must grant +1D Melee vs Down");
    assert.ok(guresPrev.targetDefense!.injuryModifiers.some((m) => /Güreş/i.test(m.label) && m.value === 1), "Güreş must grant +1 INJURY DICE Melee vs Down");
    stHow.units[philosopher.id].flags = [];
    assert.ok(evaluateSideMoraleStatus(stHow, ruleset, "south").modifierBadges.some((b) => /Philosophy/i.test(b)), "Standing Philosophy Alchemist must grant +1D Morale");

    // Fida'i of Alamut: Whirling Dervishes (-1D Ranged + MoveLoS), Mirage of Time (-1D Ranged & Melee + MoveLoS), Thunderbolt of Alamut (+1D Dash & baked-Move non-double-dip)
    const dervish = makeUnit({ id: "dv2", code: "DV2", side: "north", modelId: "md_janissaries_mv_dervish", abilityIds: ["ab_whirlingdervishes"], keywords: ["SULTANATE"] });
    const mirageAssassin = makeUnit({ id: "ma", code: "MA", side: "north", modelId: "md_sultanateassassin", upgradeIds: ["up_mirageoftime"], keywords: ["SULTANATE", "ELITE"] });
    const tbUnbaked = makeUnit({ id: "tbu", code: "TBU", side: "south", modelId: "md_sultanateassassin", move: 6, upgradeIds: ["up_thunderboltofalamut"], keywords: ["SULTANATE", "ELITE"] });
    const tbBaked = makeUnit({ id: "tbb", code: "TBB", side: "south", modelId: "md_sultanateassassin", move: 8, upgradeIds: ["up_thunderboltofalamut"], keywords: ["SULTANATE", "ELITE"] });
    const shooter = makeUnit({ id: "sh", code: "SH", side: "south", modelId: "md_yeoman", rangedDice: 0, meleeDice: 0, equipmentIds: ["eq_boltactionrifle", "eq_swordaxe"], keywords: ["NEW ANTIOCH"] });

    const stAla = makeBoard({
      units: [
        { profile: shooter, x: 10, y: 10 },
        { profile: tbUnbaked, x: 6, y: 10 },
        { profile: tbBaked, x: 8, y: 10 },
        { profile: dervish, x: 10, y: 16 },
        { profile: mirageAssassin, x: 11.4, y: 10 },
      ],
    });
    const shRifle = extractUnitCombatActions(stAla, ruleset, shooter.id, { ignoreActivationLocks: true }).find((a) => a.isRangedAttack)!;
    const shSword = extractUnitCombatActions(stAla, ruleset, shooter.id, { ignoreActivationLocks: true }).find((a) => a.isMeleeAttack)!;
    assert.equal(buildCombatPreviewContext({ state: stAla, ruleset, attackerId: shooter.id, action: shRifle, targetUnitId: dervish.id }).totalActionDiceMod, -1, "Whirling Dervishes must impose -1D on incoming Ranged Attacks");
    assert.equal(buildCombatPreviewContext({ state: stAla, ruleset, attackerId: shooter.id, action: shSword, targetUnitId: mirageAssassin.id }).totalActionDiceMod, -1, "Mirage of Time must impose -1D on incoming Melee Attacks");
    const alaLos = computeMoveLoSSightlines({ state: stAla, ruleset, unitId: shooter.id, originPos: { x: 10, y: 10, z: 0, rot: 0 }, originStage: "move" });
    assert.equal(alaLos?.targets.find((t) => t.targetUnitId === dervish.id)?.courtRangedDiceMod, -1, "MoveLoS must mirror Whirling Dervishes -1D");
    assert.equal(alaLos?.targets.find((t) => t.targetUnitId === mirageAssassin.id)?.courtRangedDiceMod, -1, "MoveLoS must mirror Mirage of Time -1D");

    assert.equal(computeStandardMoveAllowance(tbUnbaked, false, false, cat), 8, "Unbaked Thunderbolt of Alamut must add +2\" Move (6 -> 8)");
    assert.equal(computeStandardMoveAllowance(tbBaked, false, false, cat), 8, "TC pre-baked 8\" Thunderbolt of Alamut must NOT double-dip to 10\"");
    assert.equal(computeDashRollModifiers(stAla, ruleset, tbBaked.id).diceMod, 1, "Thunderbolt of Alamut must grant +1D Dash");
  });

  it("5. Co-located Allowlists, Explicit v0.1 Exclusions, TC Baked-Stat Non-Double-Dip, Campaign Drop (<312) & Iron Sultanate 1-Turn Bot Smoke Test", () => {
    for (const id of IRON_SULTANATE_SCRIPTED_IDS) assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true, `${id} in FULLY_SCRIPTED`);
    for (const id of IRON_SULTANATE_BAKED_IDS) assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id), true, `${id} in BAKED`);
    for (const id of IRON_SULTANATE_CAMPAIGN_IDS) assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id), true, `${id} in CAMPAIGN`);

    // up_skirmisher & eq_ironwallkalkan promoted in M8B.1; Alamut/Sultanate non-terrain rules promoted in M8B.4
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_skirmisher"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_ironwallkalkan"), true);
    for (const promotedM8b4 of [
      "ab_temporalassassin", "ab_timeslip", "eq_assassinsdagger", "eq_bowofalamut",
      "ab_forwardpositions", "eq_windamulet", "eq_elixirofalkhidr", "eq_hashashinleaf",
      "ab_rapidredeployment", "up_hallucinogendisguise", "up_secretpaths",
      "rl_killingsquad", "up_alchemicalformulae_enslavedmind",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(promotedM8b4), true, `${promotedM8b4} promoted in M8B.4`);
    }
    for (const excluded of [
      "ab_skirmisher", "ab_minesetting", "ab_setmineaction",
      "ab_demine", "ab_defusemine",
      "eq_anqaguard", "eq_explosivecharges", "eq_sultanategrandcannon", "eq_mobilesultanategrandcannon",
      "eq_muradbombard", "eq_flamecannon", "ab_masteryoftheelements", "eq_masterworkjezzail",
    ]) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(excluded), false, `${excluded} must remain badged ⚠ v0.1`);
    }

    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (!fs.existsSync(campDir)) return;
    const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/.test(f)).sort();
    let totalNotices = 0;
    let alamutNotices = -1;
    let ironWallNotices = -1;
    let ironWallRaw = "";

    for (const f of files) {
      const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, ruleset);
      assert.equal(parsed.ok, true);
      const wb = parsed.warband!;
      totalNotices += wb.unscriptedNoticeCount;

      // Verify TC pre-baked Golem/Assassin stats never double-dip
      for (const m of wb.models) {
        if (m.modelId === "md_takwincreation_golem") {
          const hasInhuman = m.loadout.upgrades.some((u) => u.id === "up_alchemicalformulae_inhumanstrength");
          const hasHawk = m.loadout.upgrades.some((u) => u.id === "up_alchemicalformulae_hawkeyes");
          if (hasInhuman) assert.equal(m.stats.meleeDice, 1, `${f} Golem Inhuman Strength must stay +1D (no double-dip)`);
          if (hasHawk) assert.equal(m.stats.rangedDice, 1, `${f} Golem Hawk Eyes must stay +1D (no double-dip)`);
        }
        if (m.loadout.upgrades.some((u) => u.id === "up_thunderboltofalamut")) {
          const prof: UnitProfile = {
            id: "tb_check", code: "TB", name: m.name, unitType: m.modelTypeName, modelId: m.modelId,
            factionId: wb.inferredFactionId ?? undefined, side: "south", base: m.base, silhouetteHeight: m.silhouetteHeight,
            move: m.move, fly: m.fly, keywords: m.keywords, auras: m.auras, stats: m.stats, loadout: m.loadout,
          };
          assert.equal(computeStandardMoveAllowance(prof, false, false, cat), 8, `${f} Thunderbolt Assassin must stay 8" (no double-dip)`);
        }
      }

      if (f === "warband_02.json") alamutNotices = wb.unscriptedNoticeCount;
      if (f === "warband_05.json") {
        ironWallNotices = wb.unscriptedNoticeCount;
        ironWallRaw = raw;
      }
    }

    console.log(`[M5E Campaign Sweep] Total ⚠ v0.1 notices: 312 -> ${totalNotices} | Teeth of Alamut: 66 -> ${alamutNotices} | Bringers of thunder: 54 -> ${ironWallNotices}`);
    assert.ok(totalNotices < 312, `Expected total 12-warband ⚠ v0.1 notices < 312, got ${totalNotices}`);
    assert.ok(alamutNotices < 66, `Expected Teeth of Alamut notices < 66, got ${alamutNotices}`);
    assert.ok(ironWallNotices < 54, `Expected Bringers of thunder notices < 54, got ${ironWallNotices}`);

    // 1-Turn headless bot smoke test on Iron Sultanate league warband (warband_05.json Defenders of the Iron Wall)
    const iw = parseTrenchCompanionWarband(ironWallRaw, ruleset).warband!;
    const s = createBlankMatchState(ruleset);
    s.turn = 1;
    s.activeSide = "south";
    s.rosters.south.faction = iw.inferredFactionId ?? "fc_ironsultanate_fv_defendersoftheironwall";
    s.rosters.south.name = iw.warbandName;
    s.rosters.north.faction = "fc_newantioch";
    s.matchConfig = {
      scenarioId: "claim_no_mans_land", scenarioName: "Claim No Man's Land",
      seed: 905, archetype: "no_mans_land", symmetry: "rotational_180", provingGround: false,
    };
    const sampleModels = iw.models.slice(0, 6);
    s.scenarioState = {
      phase: "activation", startingMoraleCount: { south: sampleModels.length, north: 4 },
      initiative: {
        turn: 1, standingCounts: { south: sampleModels.length, north: 4 },
        rawWinnerSide: "south", winnerSide: "south", pendingStartOfTurnTasks: [],
        decisionMade: true, firstActivationSide: "south",
      },
      sideFirstActivationTaken: { south: false, north: false },
      claimedDeeds: {}, turnMeleeKillsByUnit: {}, turnHistory: [], winner: null,
    };
    sampleModels.forEach((m, i) => {
      const prof: UnitProfile = {
        id: `iw_${i}`, code: `IW${i + 1}`, name: m.name, unitType: m.modelTypeName, modelId: m.modelId,
        factionId: s.rosters.south.faction, side: "south", base: m.base, silhouetteHeight: m.silhouetteHeight,
        move: m.move, fly: m.fly, keywords: m.keywords, auras: m.auras, stats: m.stats, loadout: m.loadout,
      };
      s.rosters.south.profiles.push(prof);
      s.units[prof.id] = { x: 8 + i * 3, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    });
    for (let i = 0; i < 4; i++) {
      const opp = makeUnit({ id: `na_${i}`, code: `NA${i + 1}`, side: "north", modelId: "md_yeoman", equipmentIds: ["eq_boltactionrifle", "eq_swordaxe"], keywords: ["NEW ANTIOCH"] });
      s.rosters.north.profiles.push(opp);
      s.units[opp.id] = { x: 10 + i * 3, y: 16, z: 0, rot: 180, markers: {}, flags: [] };
    }

    let cur = s;
    let steps = 0;
    while (cur.turn === 1 && cur.scenarioState?.phase === "activation" && steps < 60) {
      const side = cur.pendingReaction?.awaitingSide ?? cur.activeSide;
      const dec = chooseNextMatchAction(cur, side, { ruleset });
      if (!dec.packet) break;
      const res = applyMatchAction(cur, dec.packet, ruleset);
      assert.equal(res.ok, true, `Iron Sultanate smoke step ${steps} (${dec.packet.type}) failed: ${res.ok ? "" : res.reason}`);
      cur = res.state;
      steps += 1;
    }
    assert.ok(steps >= 10, `Iron Sultanate 1-turn bot smoke test should advance >=10 packets (ran ${steps})`);
  });
});
