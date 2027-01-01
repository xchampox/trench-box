import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  autoDeployRemainingUnits,
  getAwaitingSide,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
} from "../src/engine/matchLoop";
import { createBlankMatchState } from "../src/engine/state";
import type {
  MatchState,
  Point2D,
  Side,
  TerrainPiece,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
  UnitProfile,
} from "../src/engine/types";
import {
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  stagedModelToDeployUnit,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  evaluateActivationEconomy,
  evaluateUnitStuntModifiers,
  executeCombatSubAttack,
  executeV1DangerousTerrain,
  executeV1FallingInjury,
  extractUnitCombatActions,
  getScenarioDescriptor,
  resolveEffectiveUnitKeywords,
  unitHasStrong,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

function makeRectPoly(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  x: number;
  y: number;
  z?: number;
  baseMm?: number;
  ovalBase?: { widthMm: number; lengthMm: number };
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  move?: number;
  factionId?: string;
  modelId?: string;
  keywords?: string[];
  equipment?: UnitLoadoutEquipmentRef[];
  abilities?: UnitLoadoutEntryRef[];
  upgrades?: UnitLoadoutEntryRef[];
  advancements?: UnitLoadoutEntryRef[];
  injuries?: UnitLoadoutEntryRef[];
  flags?: string[];
  markers?: Record<string, number>;
}): { profile: UnitProfile; state: MatchState["units"][string] } {
  const kws = opts.keywords ?? [];
  const base = opts.ovalBase
    ? { kind: "oval" as const, ...opts.ovalBase }
    : { kind: "round" as const, mm: opts.baseMm ?? 32 };
  const profile: UnitProfile = {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: opts.name,
    side: opts.side,
    ...(opts.modelId ? { modelId: opts.modelId } : {}),
    ...(opts.factionId ? { factionId: opts.factionId } : {}),
    base,
    silhouetteHeight: 1.5,
    move: opts.move ?? 6,
    fly: false,
    keywords: kws,
    auras: [],
    stats: {
      rangedDice: opts.rangedDice === undefined ? 0 : opts.rangedDice,
      meleeDice: opts.meleeDice === undefined ? 0 : opts.meleeDice,
      armour: opts.armour ?? 0,
    },
    loadout: {
      equipment: opts.equipment ?? [],
      abilities: opts.abilities ?? [],
      upgrades: opts.upgrades ?? [],
      advancements: opts.advancements ?? [],
      injuries: opts.injuries ?? [],
      keywords: kws.map((k) => ({ id: `kw_${k.toLowerCase()}`, name: k })),
    },
  };
  const state: MatchState["units"][string] = {
    x: opts.x,
    y: opts.y,
    z: opts.z ?? 0,
    rot: 0,
    flags: [...(opts.flags ?? [])],
    markers: { ...(opts.markers ?? {}) },
  };
  return { profile, state };
}

function makeSandboxState(
  units: Array<{ profile: UnitProfile; state: MatchState["units"][string] }>,
  opts?: {
    southFaction?: string;
    northFaction?: string;
    terrain?: TerrainPiece[];
  }
): MatchState {
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  if (opts?.southFaction) state.rosters.south.faction = opts.southFaction;
  if (opts?.northFaction) state.rosters.north.faction = opts.northFaction;
  if (opts?.terrain) state.terrain = opts.terrain;
  for (const u of units) {
    state.rosters[u.profile.side].profiles.push(u.profile);
    state.units[u.profile.id] = u.state;
  }
  return state;
}

function setActiveActivation(
  state: MatchState,
  unitId: string,
  patch?: Partial<NonNullable<MatchState["activeActivation"]>>
): void {
  state.activeActivation = {
    unitId,
    refereeOverride: false,
    downDecision: "stood_free",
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
    fightUsed: false,
    fightWeaponsUsed: [],
    spellsCastIds: [],
    taediumRiskyPending: false,
    appliedTriggers: [],
    ...patch,
  };
}

describe("Milestone 5A: Stateless Cross-League v1.1 Passive Modifiers & Allowlist", () => {
  it("1. Severe Nerve Damage converts normal Shoot/Fight rolls to Risky (ending Activation on fail & blocking Taedium Operandi)", () => {
    const slothAttacker = makeUnit({
      id: "s_sloth",
      code: "SL",
      name: "Sloth Hell Knight",
      side: "south",
      x: 10,
      y: 10,
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipment: [
        { id: "eq_boltactionrifle", name: "Bolt-Action Rifle" },
        { id: "eq_swordaxe", name: "Sword/Axe" },
      ],
      injuries: [{ id: "in_severenervedamage", name: "Severe Nerve Damage" }],
    });
    const enemyRanged = makeUnit({
      id: "n_rng",
      code: "NR",
      name: "Target Ranged",
      side: "north",
      x: 18,
      y: 10,
    });
    const enemyMelee = makeUnit({
      id: "n_mel",
      code: "NM",
      name: "Target Melee",
      side: "north",
      x: 11.4,
      y: 10,
    });

    // Ranged preview & activation economy check (disengaged)
    const stateRanged = makeSandboxState([slothAttacker, enemyRanged], {
      southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    });
    setActiveActivation(stateRanged, slothAttacker.profile.id);

    const econ = evaluateActivationEconomy(
      stateRanged,
      v1_0Ruleset,
      slothAttacker.profile.id
    )!;
    assert.equal(econ.isRollForcedRisky, true);
    assert.equal(econ.riskyReason, "Severe Nerve Damage");
    assert.equal(econ.taediumStatus.enabled, false);
    assert.ok(
      econ.taediumStatus.reason?.includes("Severe Nerve Damage"),
      `Expected Severe Nerve Damage reason, got ${econ.taediumStatus.reason}`
    );

    const shootAction = extractUnitCombatActions(
      stateRanged,
      v1_0Ruleset,
      slothAttacker.profile.id
    ).find((a) => a.actionMode === "shoot")!;
    const shootPreview = buildCombatPreviewContext({
      state: stateRanged,
      ruleset: v1_0Ruleset,
      attackerId: slothAttacker.profile.id,
      action: shootAction,
      targetUnitId: enemyRanged.profile.id,
      toggles: { useTaediumRisky: true },
    })!;
    assert.equal(shootPreview.isRisky, true);
    assert.equal(
      shootPreview.taediumEligible,
      false,
      "Taedium Operandi must be blocked when Severe Nerve Damage already makes rolls Risky"
    );
    assert.equal(shootPreview.taediumIsOn, false);

    // Failing the normal Bolt-Action Rifle shot (2 + 2 = 4 < 7) ends Activation due to Risky fail!
    const failRes = executeCombatSubAttack({
      state: stateRanged,
      ruleset: v1_0Ruleset,
      attackerId: slothAttacker.profile.id,
      action: shootAction,
      targetUnitId: enemyRanged.profile.id,
      manualActionDice: [2, 2],
    });
    assert.equal(failRes.actionRoll?.endsActivationOnRiskyFail, true);
    assert.equal(
      failRes.endsAttackerActivationReason,
      "RISKY Success Roll failed"
    );

    // Also verify Melee Fight roll becomes Risky and ends activation on fail
    const stateMelee = makeSandboxState([slothAttacker, enemyMelee], {
      southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    });
    setActiveActivation(stateMelee, slothAttacker.profile.id);
    const fightAction = extractUnitCombatActions(
      stateMelee,
      v1_0Ruleset,
      slothAttacker.profile.id
    ).find((a) => a.actionMode === "fight" && a.isMeleeAttack)!;
    const fightPreview = buildCombatPreviewContext({
      state: stateMelee,
      ruleset: v1_0Ruleset,
      attackerId: slothAttacker.profile.id,
      action: fightAction,
      targetUnitId: enemyMelee.profile.id,
    })!;
    assert.equal(fightPreview.isRisky, true);
    assert.equal(fightPreview.taediumEligible, false);

    const fightFail = executeCombatSubAttack({
      state: stateMelee,
      ruleset: v1_0Ruleset,
      attackerId: slothAttacker.profile.id,
      action: fightAction,
      targetUnitId: enemyMelee.profile.id,
      manualActionDice: [1, 3],
    });
    assert.equal(
      fightFail.endsAttackerActivationReason,
      "RISKY Success Roll failed"
    );
  });

  it("2. Chest Wound (+1 Injury Dice on combat, Fall & Dangerous Terrain), Athletic (-1 Injury Dice on Fall), and Leg Wound vs Sprinter Dash cancellation", () => {
    const shooter = makeUnit({
      id: "s_sh",
      code: "SH",
      name: "Shooter",
      side: "south",
      x: 10,
      y: 10,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
    });
    const woundedTarget = makeUnit({
      id: "n_cw",
      code: "CW",
      name: "Wounded Runner",
      side: "north",
      x: 18,
      y: 10,
      injuries: [
        { id: "in_chestwound", name: "Chest Wound" },
        { id: "in_legwound", name: "Leg Wound" },
      ],
    });
    const woundedAthletic = makeUnit({
      id: "n_cwa",
      code: "CA",
      name: "Wounded Athlete",
      side: "north",
      x: 20,
      y: 10,
      injuries: [
        { id: "in_chestwound", name: "Chest Wound" },
        { id: "in_legwound", name: "Leg Wound" },
      ],
      advancements: [
        { id: "sk_athletic", name: "Athletic" },
        { id: "sk_sprinter", name: "Sprinter" },
      ],
    });
    const pureSprinter = makeUnit({
      id: "n_sp",
      code: "SP",
      name: "Pure Sprinter",
      side: "north",
      x: 22,
      y: 10,
      advancements: [{ id: "sk_sprinter", name: "Sprinter" }],
    });
    const pureAthletic = makeUnit({
      id: "n_at",
      code: "AT",
      name: "Pure Athlete",
      side: "north",
      x: 24,
      y: 10,
      advancements: [{ id: "sk_athletic", name: "Athletic" }],
    });

    const state = makeSandboxState([
      shooter,
      woundedTarget,
      woundedAthletic,
      pureSprinter,
      pureAthletic,
    ]);

    // Combat: Chest Wound adds +1 INJURY DICE
    const shootAction = extractUnitCombatActions(
      state,
      v1_0Ruleset,
      shooter.profile.id
    ).find((a) => a.actionMode === "shoot")!;
    const preview = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: shooter.profile.id,
      action: shootAction,
      targetUnitId: woundedTarget.profile.id,
    })!;
    assert.equal(preview.targetDefense?.baseInjuryDiceMod, 1);

    // Falling Injury: Chest Wound = +1, Athletic = -1, Chest Wound + Athletic = 0
    const fallCw = executeV1FallingInjury(
      state,
      v1_0Ruleset,
      woundedTarget.profile.id,
      { dropInches: 3.0 },
      { manualInjuryDice: [5, 5, 1, 1] }
    )!;
    // 3" fall (+1D) + Chest Wound (+1D) = +2D total
    assert.equal(fallCw.injuryResult?.totalInjuryDiceMod, 2);

    const fallAt = evaluateUnitStuntModifiers(
      state,
      v1_0Ruleset,
      pureAthletic.profile.id,
      "falling_injury"
    );
    assert.equal(fallAt.fallInjuryDiceMod, -1);
    const climbAt = evaluateUnitStuntModifiers(
      state,
      v1_0Ruleset,
      pureAthletic.profile.id,
      "sheer_climb"
    );
    assert.equal(climbAt.diceMod, 1);

    const fallCancel = evaluateUnitStuntModifiers(
      state,
      v1_0Ruleset,
      woundedAthletic.profile.id,
      "falling_injury"
    );
    assert.equal(fallCancel.fallInjuryDiceMod, 0);

    // Dangerous Terrain: Chest Wound adds +1 INJURY DICE on failed check
    const dtRes = executeV1DangerousTerrain(
      state,
      v1_0Ruleset,
      woundedTarget.profile.id,
      {
        terrainId: "dt1",
        terrainLabel: "Barbed Wire",
        entryPos: { x: 18, y: 10 },
        entryZ: 0,
        spentInchesAtEntry: 2,
        hasFire: false,
        hasGas: false,
        hasShrapnel: true,
      },
      "move_entry",
      { manualActionDice: [1, 2], manualInjuryDice: [6, 5, 1] }
    )!;
    assert.equal(dtRes.injuryResult?.totalInjuryDiceMod, 1);

    // Dash: Leg Wound = -1D, Sprinter = +1D, Leg Wound + Sprinter = 0D
    assert.equal(
      computeDashRollModifiers(state, v1_0Ruleset, woundedTarget.profile.id).diceMod,
      -1
    );
    assert.equal(
      computeDashRollModifiers(state, v1_0Ruleset, pureSprinter.profile.id).diceMod,
      1
    );
    assert.equal(
      computeDashRollModifiers(state, v1_0Ruleset, woundedAthletic.profile.id).diceMod,
      0
    );

    // Leg Wound import MUST NOT double-subtract 2" from TC's already-baked stat-move ("4\"/Infantry")
    const legImport = parseTrenchCompanionWarband(
      JSON.stringify({
        "warband-id": "leg-check",
        "warband-name": "Leg Wound Move Check",
        models: [
          {
            "model-id": "md_yeoman",
            "model-name": "Yeoman",
            name: "Limping Yeoman",
            "stat-move": '4"/Infantry',
            "stat-melee": "0",
            "stat-ranged": "0",
            "stat-armour": "0",
            injuries: [{ "injury-id": "in_legwound", "injury-name": "Leg Wound" }],
          },
        ],
      }),
      v1_0Ruleset
    );
    assert.equal(legImport.ok, true);
    if (legImport.ok) {
      assert.equal(
        legImport.warband.models[0].move,
        4,
        "Leg Wound must NOT double-subtract 2\" from imported stat-move"
      );
      assert.equal(legImport.warband.models[0].unscriptedNotices.length, 0);
    }
  });

  it("3. Strength of Samson & Lock of Samson's Hair (STRONG + Melee Injury Dice, NEVER Pistol in Fight), Sniper Scope (Rifles only in Combat & MoveLoS), and Headshot Crit IGNORE ARMOUR odds", () => {
    const samsonSkill = makeUnit({
      id: "s_sam",
      code: "SM",
      name: "Samson Bruiser",
      side: "south",
      x: 10,
      y: 10,
      equipment: [
        { id: "eq_swordaxe", name: "Sword/Axe" },
        { id: "eq_pistol", name: "Pistol" },
      ],
      advancements: [{ id: "sk_strengthofsamson", name: "Strength of Samson" }],
    });
    const samsonHair = makeUnit({
      id: "s_hair",
      code: "SH",
      name: "Hair Reliquary",
      side: "south",
      x: 10,
      y: 14,
      equipment: [{ id: "eq_lockofsamsonshair", name: "Lock of Samson's Hair" }],
    });
    const enemyAdjacent = makeUnit({
      id: "n_adj",
      code: "NA",
      name: "Engaged Foe",
      side: "north",
      x: 11.4,
      y: 10,
    });
    const enemyHairAdj = makeUnit({
      id: "n_hadj",
      code: "NH",
      name: "Engaged Foe 2",
      side: "north",
      x: 11.4,
      y: 14,
    });

    const stateMelee = makeSandboxState([
      samsonSkill,
      samsonHair,
      enemyAdjacent,
      enemyHairAdj,
    ]);

    // Both grant STRONG in resolveEffectiveUnitKeywords & unitHasStrong
    assert.equal(
      resolveEffectiveUnitKeywords(
        stateMelee,
        v1_0Ruleset.catalog,
        null,
        samsonSkill.profile
      ).has("STRONG"),
      true
    );
    assert.equal(unitHasStrong(samsonSkill.profile, v1_0Ruleset.catalog), true);
    assert.equal(
      resolveEffectiveUnitKeywords(
        stateMelee,
        v1_0Ruleset.catalog,
        null,
        samsonHair.profile
      ).has("STRONG"),
      true
    );
    assert.equal(unitHasStrong(samsonHair.profile, v1_0Ruleset.catalog), true);

    const samsonActions = extractUnitCombatActions(
      stateMelee,
      v1_0Ruleset,
      samsonSkill.profile.id
    );
    const swordAct = samsonActions.find(
      (a) => a.actionMode === "fight" && a.isMeleeAttack
    )!;
    const pistolInFightAct = samsonActions.find(
      (a) => a.actionMode === "fight" && a.isPistolInMelee
    )!;
    assert.ok(swordAct && pistolInFightAct);

    const swordPrev = buildCombatPreviewContext({
      state: stateMelee,
      ruleset: v1_0Ruleset,
      attackerId: samsonSkill.profile.id,
      action: swordAct,
      targetUnitId: enemyAdjacent.profile.id,
    })!;
    assert.equal(swordPrev.targetDefense?.baseInjuryDiceMod, 1);

    const pistolPrev = buildCombatPreviewContext({
      state: stateMelee,
      ruleset: v1_0Ruleset,
      attackerId: samsonSkill.profile.id,
      action: pistolInFightAct,
      targetUnitId: enemyAdjacent.profile.id,
    })!;
    assert.equal(
      pistolPrev.targetDefense?.baseInjuryDiceMod,
      0,
      "PISTOL shot in Fight is a Ranged Attack and must NOT receive Strength of Samson"
    );

    // Lock of Samson's Hair applies even to Unarmed Melee Attacks (-1 unarmed + 1 hair = 0)
    const unarmedAct = extractUnitCombatActions(
      stateMelee,
      v1_0Ruleset,
      samsonHair.profile.id
    ).find((a) => a.category === "unarmed")!;
    const hairUnarmedPrev = buildCombatPreviewContext({
      state: stateMelee,
      ruleset: v1_0Ruleset,
      attackerId: samsonHair.profile.id,
      action: unarmedAct,
      targetUnitId: enemyHairAdj.profile.id,
    })!;
    assert.equal(hairUnarmedPrev.targetDefense?.baseInjuryDiceMod, 0);

    // Sniper Scope: IGNORE LONG RANGE on Rifles ONLY, never Pistols/Shotguns/Grenades (combat + moveLos)
    const scopedRifleman = makeUnit({
      id: "s_sc",
      code: "SC",
      name: "Scoped Marksman",
      side: "south",
      x: 4,
      y: 10,
      equipment: [
        { id: "eq_boltactionrifle", name: "Bolt-Action Rifle" },
        { id: "eq_shotgun", name: "Shotgun" },
        { id: "eq_pistol", name: "Pistol" },
        { id: "eq_sniperscope", name: "Sniper Scope" },
      ],
    });
    const farTarget = makeUnit({
      id: "n_far",
      code: "NF",
      name: "Far Target",
      side: "north",
      x: 20, // ~14.7" gap -> Long Range for 24" Bolt-Action Rifle (>12")
      y: 10,
    });
    const midTarget = makeUnit({
      id: "n_mid",
      code: "NM",
      name: "Mid Target",
      side: "north",
      x: 13.5, // ~8.2" gap -> Long Range for 12" Shotgun (>6") & 12" Pistol (>6")
      y: 10,
    });
    const scopeState = makeSandboxState([scopedRifleman, farTarget, midTarget]);
    const scopedActs = extractUnitCombatActions(
      scopeState,
      v1_0Ruleset,
      scopedRifleman.profile.id
    );
    const rifleAct = scopedActs.find((a) => a.sourceId === "eq_boltactionrifle")!;
    const shotgunAct = scopedActs.find((a) => a.sourceId === "eq_shotgun")!;
    const pistolAct = scopedActs.find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_pistol"
    )!;

    const riflePrev = buildCombatPreviewContext({
      state: scopeState,
      ruleset: v1_0Ruleset,
      attackerId: scopedRifleman.profile.id,
      action: rifleAct,
      targetUnitId: farTarget.profile.id,
    })!;
    assert.equal(riflePrev.legality.isLongRange, true);
    assert.equal(
      riflePrev.totalActionDiceMod,
      0,
      "Sniper Scope must ignore Long Range -1D on Bolt-Action Rifle"
    );

    const shotgunPrev = buildCombatPreviewContext({
      state: scopeState,
      ruleset: v1_0Ruleset,
      attackerId: scopedRifleman.profile.id,
      action: shotgunAct,
      targetUnitId: midTarget.profile.id,
    })!;
    assert.equal(shotgunPrev.legality.isLongRange, true);
    assert.equal(
      shotgunPrev.targetDefense?.baseInjuryDiceMod,
      -1,
      "Sniper Scope must NOT remove Long Range penalty on Shotgun"
    );

    const pistolFarPrev = buildCombatPreviewContext({
      state: scopeState,
      ruleset: v1_0Ruleset,
      attackerId: scopedRifleman.profile.id,
      action: pistolAct,
      targetUnitId: midTarget.profile.id,
    })!;
    assert.equal(pistolFarPrev.legality.isLongRange, true);
    assert.equal(
      pistolFarPrev.totalActionDiceMod,
      -1,
      "Sniper Scope must NOT remove Long Range penalty on Pistol"
    );

    const losRes = computeMoveLoSSightlines({
      state: scopeState,
      ruleset: v1_0Ruleset,
      unitId: scopedRifleman.profile.id,
      originPos: { x: 4, y: 10, z: 0, rot: 0 },
      originStage: "move",
    })!;
    const farSight = losRes.targets.find((t) => t.targetUnitId === farTarget.profile.id)!;
    assert.equal(farSight.isLongRange, true);
    assert.equal(farSight.ignoresLongRange, true);
    assert.equal(farSight.isSolidLine, true);

    // Headshot: Critical Success gains IGNORE ARMOUR (exact combinatorics)
    const baseShooter = makeUnit({
      id: "s_base",
      code: "BS",
      name: "Base Shooter",
      side: "south",
      x: 4,
      y: 20,
      rangedDice: 2,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
    });
    const headshotShooter = makeUnit({
      id: "s_hs",
      code: "HS",
      name: "Headshot Shooter",
      side: "south",
      x: 4,
      y: 22,
      rangedDice: 2,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      advancements: [{ id: "sk_headshot", name: "Head Shot" }],
    });
    const armouredTarget = makeUnit({
      id: "n_arm",
      code: "AR",
      name: "Armoured Target",
      side: "north",
      x: 12,
      y: 21,
      armour: -2,
      equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }],
    });
    const hsState = makeSandboxState([baseShooter, headshotShooter, armouredTarget]);
    const baseShot = extractUnitCombatActions(hsState, v1_0Ruleset, baseShooter.profile.id)[0];
    const hsShot = extractUnitCombatActions(hsState, v1_0Ruleset, headshotShooter.profile.id)[0];

    const basePrev = buildCombatPreviewContext({
      state: hsState,
      ruleset: v1_0Ruleset,
      attackerId: baseShooter.profile.id,
      action: baseShot,
      targetUnitId: armouredTarget.profile.id,
    })!;
    const hsPrev = buildCombatPreviewContext({
      state: hsState,
      ruleset: v1_0Ruleset,
      attackerId: headshotShooter.profile.id,
      action: hsShot,
      targetUnitId: armouredTarget.profile.id,
    })!;
    assert.equal(hsPrev.targetDefense?.netInjuryOnNormal.netFlatMod, -2);
    assert.equal(hsPrev.targetDefense?.netInjuryOnCrit.netFlatMod, 0);
    assert.ok(
      (hsPrev.odds?.outOfActionProb ?? 0) > (basePrev.odds?.outOfActionProb ?? 0),
      "Headshot Crit IGNORE ARMOUR must strictly increase combined OOA odds vs armoured target"
    );
  });

  it("4. Assassinate, Relentless Charge, David & Goliath, Sadistic, Regicidal, Parry, Dodge, Knight of the Flies, Shadow Stalker, Hunter, Sharp Eyes, Eyes of the Fly & Sniper's Nest", () => {
    const coverWall: TerrainPiece = {
      id: "wall_1",
      label: "Low Wall",
      kind: "obstacle",
      points: makeRectPoly(15.2, 8, 0.5, 4),
      floorZ: 0,
      blockingZ: 0.8,
      tags: ["cover"],
    };

    const meleeVet = makeUnit({
      id: "s_mv",
      code: "MV",
      name: "Melee Veteran",
      side: "south",
      x: 10,
      y: 10,
      equipment: [{ id: "eq_swordaxe", name: "Sword/Axe" }],
      advancements: [
        { id: "sk_assassinate", name: "Assassinate" },
        { id: "sk_relentlesscharge", name: "Relentless Charge" },
        { id: "sk_davidandgoliath", name: "David and Goliath" },
        { id: "sk_sadistic", name: "Sadistic" },
        { id: "sk_regicidal", name: "Regicidal" },
      ],
    });
    const bigBoss = makeUnit({
      id: "n_boss",
      code: "BB",
      name: "Big Boss",
      side: "north",
      x: 11.7,
      y: 10,
      baseMm: 50,
      keywords: ["ELITE", "LEADER"],
      flags: ["down"],
      advancements: [{ id: "sk_parry", name: "Parry" }],
    });
    const smallActivated = makeUnit({
      id: "n_sm",
      code: "SM",
      name: "Small Activated",
      side: "north",
      x: 8.6,
      y: 10,
      baseMm: 32,
      flags: ["activated"],
    });

    const meleeState = makeSandboxState([meleeVet, bigBoss, smallActivated]);
    setActiveActivation(meleeState, meleeVet.profile.id, { movementSlot: "charge" });
    const swing = extractUnitCombatActions(
      meleeState,
      v1_0Ruleset,
      meleeVet.profile.id
    ).find((a) => a.actionMode === "fight" && a.isMeleeAttack)!;

    // Vs unactivated Down 50mm ELITE+LEADER with Parry after Charge:
    // Action: Assassinate (+1) + Relentless Charge (+1) + David & Goliath (+1) + Sadistic (+1) + Parry (-1) = +3D
    // Injury Dice: Melee vs Down (+1) + Sadistic (+1) + Regicidal ELITE (+1) = +3D
    // Flat Injury Mod: Regicidal LEADER (+1) = +1
    const bossPrev = buildCombatPreviewContext({
      state: meleeState,
      ruleset: v1_0Ruleset,
      attackerId: meleeVet.profile.id,
      action: swing,
      targetUnitId: bigBoss.profile.id,
    })!;
    assert.equal(bossPrev.totalActionDiceMod, 3);
    assert.equal(bossPrev.targetDefense?.baseInjuryDiceMod, 3);
    assert.equal(bossPrev.targetDefense?.netInjuryOnNormal.netFlatMod, 1);

    // Vs activated standing 32mm without Parry (only Relentless Charge +1D applies)
    const smPrev = buildCombatPreviewContext({
      state: meleeState,
      ruleset: v1_0Ruleset,
      attackerId: meleeVet.profile.id,
      action: swing,
      targetUnitId: smallActivated.profile.id,
    })!;
    assert.equal(smPrev.totalActionDiceMod, 1);
    assert.equal(smPrev.targetDefense?.baseInjuryDiceMod, 0);
    assert.equal(smPrev.targetDefense?.netInjuryOnNormal.netFlatMod, 0);

    // Ranged skills: Sniper's Nest (+2D elevated), Hunter, Sharp Eyes, Eyes of the Fly, Dodge, Knight of the Flies, Shadow Stalker
    const elevatedSniper = makeUnit({
      id: "s_sn",
      code: "SN",
      name: "Nest Sniper",
      side: "south",
      x: 2,
      y: 10,
      z: 3.5,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      advancements: [{ id: "sk_snipersnest", name: "Sniper's Nest" }],
    });
    const hunterSharp = makeUnit({
      id: "s_hs",
      code: "HS",
      name: "Hunter Sharp",
      side: "south",
      x: 2,
      y: 12,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      advancements: [
        { id: "sk_hunter", name: "Hunter" },
        { id: "sk_sharpeyes", name: "Sharp Eyes" },
      ],
    });
    const eyesFly = makeUnit({
      id: "s_ef",
      code: "EF",
      name: "Eyes of Fly",
      side: "south",
      x: 2,
      y: 14,
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      advancements: [{ id: "sk_eyesofthefly", name: "Eyes of the Fly" }],
    });
    const evasiveTarget = makeUnit({
      id: "n_ev",
      code: "EV",
      name: "Evasive Target",
      side: "north",
      x: 16.5, // Long Range from x=2 (~13.2"), behind wall_1 at x=15.2..15.7
      y: 10,
      advancements: [
        { id: "sk_dodge", name: "Dodge" },
        { id: "sk_knightoftheflies", name: "Knight of the Flies" },
        { id: "sk_shadowwalker", name: "Shadow Walker" }, // TC alias for Shadow Stalker!
      ],
    });

    const rangedState = makeSandboxState(
      [elevatedSniper, hunterSharp, eyesFly, evasiveTarget],
      { terrain: [coverWall] }
    );

    const nestShot = extractUnitCombatActions(
      rangedState,
      v1_0Ruleset,
      elevatedSniper.profile.id
    )[0];
    const nestPrev = buildCombatPreviewContext({
      state: rangedState,
      ruleset: v1_0Ruleset,
      attackerId: elevatedSniper.profile.id,
      action: nestShot,
      targetUnitId: evasiveTarget.profile.id,
    })!;
    // Elevated Sniper's Nest (+2) + Cover (-1) + Long Range (-1) + Dodge (-1) + Knight of the Flies (-1) + Shadow Stalker (-1) = -3D
    assert.equal(nestPrev.totalActionDiceMod, -3);

    // Hunter + Sharp Eyes ignores Cover AND Long Range (so Shadow Stalker also does NOT apply!)
    // Remaining: Dodge (-1) + Knight of the Flies (-1) = -2D
    const hsRifle = extractUnitCombatActions(
      rangedState,
      v1_0Ruleset,
      hunterSharp.profile.id
    )[0];
    const hsRangedPrev = buildCombatPreviewContext({
      state: rangedState,
      ruleset: v1_0Ruleset,
      attackerId: hunterSharp.profile.id,
      action: hsRifle,
      targetUnitId: evasiveTarget.profile.id,
    })!;
    assert.equal(hsRangedPrev.totalActionDiceMod, -2);

    // Eyes of the Fly ignores Cover & Long Range in BOTH combat and MoveLoS
    const efRifle = extractUnitCombatActions(
      rangedState,
      v1_0Ruleset,
      eyesFly.profile.id
    )[0];
    const efPrev = buildCombatPreviewContext({
      state: rangedState,
      ruleset: v1_0Ruleset,
      attackerId: eyesFly.profile.id,
      action: efRifle,
      targetUnitId: evasiveTarget.profile.id,
    })!;
    assert.equal(efPrev.totalActionDiceMod, -2);

    const efSight = computeMoveLoSSightlines({
      state: rangedState,
      ruleset: v1_0Ruleset,
      unitId: eyesFly.profile.id,
      originPos: { x: 2, y: 14, z: 0, rot: 0 },
      originStage: "move",
    })!.targets[0];
    assert.equal(efSight.ignoresLongRange, true);
    assert.equal(efSight.isSolidLine, true);
    assert.equal(efSight.coverEffect, "ignored");
  });

  it("5. Cross-League Compendium Passives: Artificial Life, Abiotic Life, Undead Fortitude / Plague-Ridden Flesh vs Apollyon's Ember FIRE, Alchemist Armour, Lesser Mark of Cain & 2x Grail Devotee", () => {
    const plainMelee = makeUnit({
      id: "s_pl",
      code: "PL",
      name: "Plain Fighter",
      side: "south",
      x: 10,
      y: 10,
      equipment: [
        { id: "eq_swordaxe", name: "Sword/Axe" },
        { id: "eq_flamethrower", name: "Flamethrower" },
        { id: "eq_gasgrenades", name: "Gas Grenades" },
      ],
    });
    const emberDevotee = makeUnit({
      id: "s_ed",
      code: "ED",
      name: "Ember & Devotees",
      side: "south",
      x: 10,
      y: 14,
      equipment: [
        { id: "eq_swordaxe", name: "Sword/Axe" },
        { id: "eq_apollyonsember", name: "Apollyon's Ember" },
        { id: "eq_graildevotee", name: "Grail Devotee", count: 2 },
      ],
    });
    const homunculus = makeUnit({
      id: "n_hom",
      code: "HM",
      name: "Takwin Homunculus",
      side: "north",
      x: 11.4,
      y: 10,
      abilities: [{ id: "ab_artificialbody", name: "Artificial Life" }],
    });
    const undead = makeUnit({
      id: "n_ud",
      code: "UD",
      name: "Plague Knight",
      side: "north",
      x: 11.4,
      y: 12,
      abilities: [{ id: "ab_undeadfortitude", name: "Undead Fortitude" }],
    });
    const gregori = makeUnit({
      id: "n_gg",
      code: "GG",
      name: "Gregori Gula",
      side: "north",
      x: 11.4,
      y: 14,
      abilities: [{ id: "ab_plagueriddenflesh", name: "Plague-Ridden Flesh" }],
    });
    const witch = makeUnit({
      id: "n_aw",
      code: "AW",
      name: "Artillery Witch",
      side: "north",
      x: 15,
      y: 10,
      abilities: [{ id: "ab_abioticlife", name: "Abiotic Life" }],
    });
    const alchemist = makeUnit({
      id: "n_al",
      code: "AL",
      name: "Alchemist",
      side: "north",
      x: 15,
      y: 12,
      armour: -2,
      equipment: [{ id: "eq_alchemistarmour", name: "Alchemist Armour" }],
    });
    const cainBearer = makeUnit({
      id: "n_cn",
      code: "CN",
      name: "Marked Noble",
      side: "north",
      x: 11.4,
      y: 16,
      equipment: [{ id: "eq_lessermarkofcain", name: "Lesser Mark of Cain" }],
    });

    const state = makeSandboxState([
      plainMelee,
      emberDevotee,
      homunculus,
      undead,
      gregori,
      witch,
      alchemist,
      cainBearer,
    ]);

    const plainActs = extractUnitCombatActions(state, v1_0Ruleset, plainMelee.profile.id, {
      ignoreActivationLocks: true,
    });
    const plainSword = plainActs.find((a) => a.actionMode === "fight" && a.isMeleeAttack)!;
    const flamethrower = plainActs.find((a) => a.sourceId === "eq_flamethrower")!;
    const gasGrenade = plainActs.find((a) => a.sourceId === "eq_gasgrenades")!;

    const emberSword = extractUnitCombatActions(
      state,
      v1_0Ruleset,
      emberDevotee.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "fight" && a.isMeleeAttack)!;

    // Apollyon's Ember injects FIRE on melee attacks
    assert.equal(emberSword.parsed.hasFire, true);

    // Artificial Life: -1 Injury Dice
    assert.equal(
      buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: plainMelee.profile.id,
        action: plainSword,
        targetUnitId: homunculus.profile.id,
      })!.targetDefense?.baseInjuryDiceMod,
      -1
    );

    // Undead Fortitude (-1) & Plague-Ridden Flesh (-2) vs non-FIRE sword
    assert.equal(
      buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: plainMelee.profile.id,
        action: plainSword,
        targetUnitId: undead.profile.id,
      })!.targetDefense?.baseInjuryDiceMod,
      -1
    );
    assert.equal(
      buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: plainMelee.profile.id,
        action: plainSword,
        targetUnitId: gregori.profile.id,
      })!.targetDefense?.baseInjuryDiceMod,
      -2
    );

    // Apollyon's Ember melee FIRE bypasses Plague-Ridden Flesh (-2 -> 0) AND 2x Grail Devotee adds +2 Flat Injury Modifier!
    const emberVsGregori = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: emberDevotee.profile.id,
      action: emberSword,
      targetUnitId: gregori.profile.id,
    })!;
    assert.equal(emberVsGregori.targetDefense?.baseInjuryDiceMod, 0);
    assert.equal(emberVsGregori.targetDefense?.netInjuryOnNormal.netFlatMod, 2);

    // Abiotic Life: -1 Injury Dice vs Gas Grenades, 0 vs non-GAS sword
    const gasVsWitch = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: plainMelee.profile.id,
      action: gasGrenade,
      targetUnitId: witch.profile.id,
    })!;
    // Gas Grenade itself has -1 INJURY DICE + Abiotic Life (-1) = -2 INJURY DICE
    assert.equal(
      gasVsWitch.targetDefense?.injuryModifiers.some((m) =>
        m.label.includes("Abiotic Life")
      ),
      true
    );
    assert.equal(
      buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: plainMelee.profile.id,
        action: plainSword,
        targetUnitId: witch.profile.id,
      })!.targetDefense?.baseInjuryDiceMod,
      0
    );

    // Alchemist Armour: -2 Armour, NEGATE FIRE & NEGATE GAS, and -1 INJURY DICE vs Flamethrower (even with IGNORE ARMOUR!)
    const alchKws = resolveEffectiveUnitKeywords(
      state,
      v1_0Ruleset.catalog,
      null,
      alchemist.profile
    );
    assert.equal(alchKws.has("NEGATE FIRE"), true);
    assert.equal(alchKws.has("NEGATE GAS"), true);

    const flameVsAlch = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: plainMelee.profile.id,
      action: flamethrower,
      targetUnitId: alchemist.profile.id,
    })!;
    assert.equal(flameVsAlch.targetDefense?.negatesFire, true);
    assert.equal(flameVsAlch.targetDefense?.negatesGas, true);
    assert.equal(flameVsAlch.targetDefense?.armourSplit.nonImperviousArmourMod, -2);
    // Flamethrower has IGNORE ARMOUR (so armour is ignored -> netFlatMod = 0),
    // yet Protection From Harm STILL applies -1 INJURY DICE!
    assert.equal(flameVsAlch.targetDefense?.netInjuryOnNormal.netFlatMod, 0);
    assert.equal(
      flameVsAlch.targetDefense?.injuryModifiers.some(
        (m) => m.label.includes("Alchemist Armour") && m.value === -1
      ),
      true
    );

    // Lesser Mark of Cain: -1 Injury Dice
    assert.equal(
      buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: plainMelee.profile.id,
        action: plainSword,
        targetUnitId: cainBearer.profile.id,
      })!.targetDefense?.baseInjuryDiceMod,
      -1
    );
  });

  it("6. Allowlist exclusions stay badged ⚠ v0.1, logs 12-warband unscripted reduction, and runs 1-turn bot smoke checks on wb07 vs wb08 & wb09 vs wb11", () => {
    // Explicit exclusions MUST remain unscripted (eq_ironwallkalkan promoted in M8B.1; eq_bestialskincloak promoted in M8B.3a)
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_ironwallkalkan"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_bestialskincloak"), true);
    const excludedIds = [
      "in_handwound",
      "sk_standfirm",
      "sk_hardasnails",
      "sk_sixthsense",
    ];
    for (const id of excludedIds) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(id),
        false,
        `Excluded ID ${id} must NOT be promoted to FULLY_SCRIPTED_IN_MATCH_IDS`
      );
    }
    const excludedNotices = classifyUnitUnscriptedNotices({
      loadout: {
        equipment: [
          { id: "eq_bestialskincloak", name: "Bestial Skin Cloak" },
          { id: "eq_ironwallkalkan", name: "Iron Wall Kalkan" },
        ],
        abilities: [],
        upgrades: [],
        advancements: [
          { id: "sk_standfirm", name: "Stand Firm" },
          { id: "sk_hardasnails", name: "Hard as Nails" },
          { id: "sk_sixthsense", name: "Sixth Sense" },
        ],
        injuries: [{ id: "in_handwound", name: "Hand Wound" }],
        keywords: [],
      },
    });
    assert.equal(excludedNotices.length, excludedIds.length);

    // Optional local campaign fixtures check
    const campDir = path.resolve(process.cwd(), "tests/fixtures/campaign");
    if (!fs.existsSync(campDir)) return;

    const files = fs
      .readdirSync(campDir)
      .filter((f) => /^warband_\d+\.json$/i.test(f))
      .sort();
    if (files.length === 0) return;

    let totalNonBookkeeping = 0;
    const parsedByFile = new Map<
      string,
      Extract<ReturnType<typeof parseTrenchCompanionWarband>, { ok: true }>["warband"]
    >();

    for (const f of files) {
      const raw = fs
        .readFileSync(path.join(campDir, f), "utf8")
        .replace(/^\uFEFF/, "");
      const res = parseTrenchCompanionWarband(raw, v1_0Ruleset);
      assert.equal(res.ok, true, `Failed to parse ${f}`);
      if (!res.ok) continue;
      parsedByFile.set(f, res.warband);
      for (const m of res.warband.models) {
        for (const n of m.unscriptedNotices) {
          if (!n.isBookkeepingOnly) totalNonBookkeeping += 1;
        }
      }
    }

    // Baseline before M5A was 495 non-bookkeeping notices across warband_01..12.json
    console.log(
      `[M5A Campaign Audit] 12-warband non-bookkeeping ⚠ v0.1 notices: ${totalNonBookkeeping} (down from 495 pre-M5A, −${495 - totalNonBookkeeping} cleared)`
    );
    assert.ok(
      totalNonBookkeeping < 420,
      `Expected significant reduction from 495 baseline, got ${totalNonBookkeeping}`
    );

    // 1-turn headless bot smoke check on wb07 vs wb08 and wb09 vs wb11
    const runOneTurnSmoke = (southFile: string, northFile: string, seed: number) => {
      const sWb = parsedByFile.get(southFile);
      const nWb = parsedByFile.get(northFile);
      if (!sWb || !nWb) return;

      const descriptor = getScenarioDescriptor("claim_no_mans_land");
      const toProfiles = (
        wb: NonNullable<typeof sWb>,
        side: Side
      ): UnitProfile[] =>
        wb.models
          .filter((m) => m.checked)
          .map((m, idx) => {
            const dep = stagedModelToDeployUnit(m);
            return {
              id: `${side}_${idx}_${dep.code}`,
              code: dep.code,
              name: dep.name,
              unitType: dep.unitType,
              unitTypeLabel: dep.unitTypeLabel,
              modelId: dep.modelId,
              factionId: wb.inferredFactionId,
              side,
              base: dep.base,
              silhouetteHeight: dep.silhouetteHeight,
              explicitSilhouetteHeight: dep.explicitSilhouetteHeight,
              move: dep.move,
              fly: dep.fly,
              keywords: dep.keywords,
              auras: dep.auras,
              stats: dep.stats,
              loadout: dep.loadout,
            };
          });

      const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
      initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: "claim_no_mans_land",
          scenarioName: descriptor.name,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
          seed,
          controllers: { south: "ai", north: "ai" },
        },
        terrain: [],
        deploymentZones: [
          { id: "dz_s", side: "south", label: "South DZ", points: makeRectPoly(0, 0, 36, 6) },
          { id: "dz_n", side: "north", label: "North DZ", points: makeRectPoly(0, 30, 36, 6) },
        ],
        scenarioMarkers: [],
        southRoster: {
          name: sWb.warbandName,
          faction: sWb.inferredFactionId,
          profiles: toProfiles(sWb, "south"),
        },
        northRoster: {
          name: nWb.warbandName,
          faction: nWb.inferredFactionId,
          profiles: toProfiles(nWb, "north"),
        },
      });
      resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, descriptor);
      autoDeployRemainingUnits(state, v1_0Ruleset, descriptor);

      let cur = state;
      let steps = 0;
      while (
        cur.turn === 1 &&
        cur.scenarioState?.phase !== "game_over" &&
        steps < 260
      ) {
        const actorSide = getAwaitingSide(cur, v1_0Ruleset) ?? "south";
        const decision = chooseNextMatchAction(cur, actorSide, {
          ruleset: v1_0Ruleset,
          descriptor,
        });
        const applied = applyMatchAction(
          cur,
          decision.packet,
          v1_0Ruleset,
          descriptor
        );
        assert.equal(
          applied.ok,
          true,
          `Smoke ${southFile} vs ${northFile} step ${steps} (${decision.packet.type}) failed: ${applied.reason ?? ""}`
        );
        cur = applied.state;
        steps += 1;
      }
      assert.ok(
        steps > 0,
        `Smoke ${southFile} vs ${northFile} must execute at least 1 bot step`
      );
      assert.ok(
        cur.turn >= 2 || cur.scenarioState?.phase === "game_over",
        `Smoke ${southFile} vs ${northFile} did not finish Turn 1 within ${steps} steps (turn=${cur.turn}, phase=${cur.scenarioState?.phase})`
      );
      console.log(
        `[M5A Bot Smoke] ${southFile} (${sWb.warbandName}) vs ${northFile} (${nWb.warbandName}): Turn 1 completed cleanly in ${steps} packets (turn=${cur.turn}, phase=${cur.scenarioState?.phase})`
      );
    };

    runOneTurnSmoke("warband_07.json", "warband_08.json", 5107);
    runOneTurnSmoke("warband_09.json", "warband_11.json", 5109);
  });
});
