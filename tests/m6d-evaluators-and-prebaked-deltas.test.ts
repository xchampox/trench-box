import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { commitStagedMoveAction } from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  parseTrenchCompanionWarband,
  stagedModelToDeployUnit,
  TC_PREBAKED_DELTAS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  clearBrokenStealthFlagsOnDraft,
  computeDashRollModifiers,
  computeMoveLoSSightlines,
  computeStandardMoveAllowance,
  evaluateActivationEconomy,
  evaluateAttack,
  evaluateMove,
  executeCombatSubAttack,
  extractUnitCombatActions,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  resolveDefenderArmourSplit,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  BenchTourController,
  validateBenchTourStepWithStore,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";

const ruleset = v1_0Ruleset;

interface UnitSeed {
  id: string;
  code: string;
  name?: string;
  side: Side;
  modelId: string;
  factionId?: string;
  move?: number;
  fly?: boolean;
  baseMm?: number;
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  keywords?: string[];
  equipmentIds?: string[];
  abilityIds?: string[];
  upgradeIds?: string[];
  advancementIds?: string[];
  injuryIds?: string[];
  x?: number;
  y?: number;
  z?: number;
  rot?: number;
  flags?: string[];
  markers?: Record<string, number>;
}

function makeUnit(seed: UnitSeed): { profile: UnitProfile; state: UnitState } {
  const catModel = ruleset.catalog.models[seed.modelId];
  const baseMm = seed.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 32);
  const equipment = (seed.equipmentIds ?? []).map((id) => ({
    id,
    name: ruleset.catalog.equipment[id]?.name ?? id,
  }));
  const abilities = (seed.abilityIds ?? []).map((id) => ({
    id,
    name: ruleset.catalog.abilities[id]?.name ?? id,
  }));
  const upgrades = (seed.upgradeIds ?? []).map((id) => ({
    id,
    name: ruleset.catalog.upgrades[id]?.name ?? id,
  }));
  const advancements = (seed.advancementIds ?? []).map((id) => ({
    id,
    name: ruleset.catalog.advancements[id]?.name ?? id,
  }));
  const injuries = (seed.injuryIds ?? []).map((id) => ({
    id,
    name: ruleset.catalog.injuries[id]?.name ?? id,
  }));

  const move = seed.move ?? catModel?.movement ?? catModel?.defaultMove ?? 6;
  const fly = seed.fly ?? Boolean(catModel?.fly);
  const rangedDice =
    seed.rangedDice !== undefined ? seed.rangedDice : catModel?.rangedDice ?? 0;
  const meleeDice =
    seed.meleeDice !== undefined ? seed.meleeDice : catModel?.meleeDice ?? 0;
  const armour = seed.armour !== undefined ? seed.armour : catModel?.armour ?? 0;

  const profile: UnitProfile = {
    id: seed.id,
    side: seed.side,
    code: seed.code,
    name: seed.name ?? catModel?.name ?? seed.code,
    unitType: catModel?.name ?? seed.modelId,
    modelId: seed.modelId,
    ...(seed.factionId ? { factionId: seed.factionId } : {}),
    base: { kind: "round", mm: baseMm },
    silhouetteHeight: 1.5,
    move,
    fly,
    rangedDice,
    meleeDice,
    armour,
    keywords: [...(catModel?.keywords ?? []), ...(seed.keywords ?? [])],
    auras: [],
    stats: {
      rangedDice,
      meleeDice,
      ...(seed.armour !== undefined ? { armour: seed.armour } : {}),
      costDucats: catModel?.cost ?? 0,
      costGlory: 0,
    },
    loadout: {
      equipment,
      abilities,
      upgrades,
      advancements,
      injuries,
      keywords: (seed.keywords ?? []).map((k) => ({
        id: `kw_${k.toLowerCase().replace(/\s+/g, "_")}`,
        name: k,
      })),
    },
  };

  const state: UnitState = {
    x: seed.x ?? 12,
    y: seed.y ?? 12,
    z: seed.z ?? 0,
    rot: seed.rot ?? 0,
    markers: { ...(seed.markers ?? {}) },
    flags: [...(seed.flags ?? [])],
  };

  return { profile, state };
}

function makeBoardState(input: {
  southFaction?: string;
  northFaction?: string;
  units: Array<{ profile: UnitProfile; state: UnitState }>;
  terrain?: TerrainPiece[];
}): MatchState {
  const st = createBlankMatchState(ruleset);
  st.board = { width: 48, height: 48 };
  st.turn = 1;
  st.activeSide = "south";
  st.rosters.south.faction = input.southFaction ?? "fc_principalityofnewantioch";
  st.rosters.north.faction = input.northFaction ?? "fc_hereticlegion";
  for (const item of input.units) {
    st.rosters[item.profile.side].profiles.push(item.profile);
    st.units[item.profile.id] = item.state;
  }
  st.terrain = input.terrain ?? [];
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 6400,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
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
      placedOrderUnitIds: input.units.map((u) => u.profile.id),
    },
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
    awaitingSide: "south",
    victoryPoints: { south: 0, north: 0 },
    turnLimit: 4,
    winner: null,
    endReason: null,
  };
  return st;
}

function createHeadlessSequentialDriver(store: EngineStore): BenchTourDriver {
  let pendingStunt = false;
  return {
    armCombatStep: () => true,
    executeCombatStep: () => true,
    closeCombatPanel: () => {},
    armLeftHandPath: () => true,
    executeLeftHandPath: () => true,
    confirmStagedMove: () => {
      const prevPositions = new Map<string, { x: number; y: number; z: number }>();
      for (const [uid, u] of Object.entries(store.getState().units)) {
        prevPositions.set(uid, { x: u.x, y: u.y, z: u.z });
      }
      const res = commitStagedMoveAction({
        store,
        getOverlaySpec: (uid) =>
          buildUnitSpatialOverlaySpec(
            store.getState(),
            store.getRuleset(),
            uid,
            store.getForcedMoveConfig()
          ),
      });
      if (res.committed) {
        store.applyMatchStateMutation(
          (draft) => {
            clearBrokenStealthFlagsOnDraft(draft, store.getRuleset(), {
              prevPositions,
            });
          },
          { commit: false }
        );
      }
      return res.committed;
    },
    hasOpenStuntPrompt: () => pendingStunt,
    hasPendingUnresolvedStuntPrompt: () => pendingStunt,
    confirmStuntPrompt: () => {
      pendingStunt = false;
      return true;
    },
    dismissStuntPrompt: () => {
      pendingStunt = false;
    },
    focusCamera: () => {},
    openInspectorTab: () => {},
  };
}

describe("Pass M6D: Shared evaluateMove / evaluateAttack Parity & Declarative TC_PREBAKED_DELTAS", () => {
  it("1. evaluateMove ghost (fromPoseOverride) & execution parity across auras, Move/Dash passives, and engagement/Retreat locks", () => {
    const runner = makeUnit({
      id: "s_run",
      code: "RUN",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_mountaineerkit"],
      x: 10,
      y: 6,
      z: 0,
    });
    const musician = makeUnit({
      id: "s_mus",
      code: "MUS",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_musicalinstrument"],
      x: 24,
      y: 6,
      z: 0,
    });
    const bannerBearer = makeUnit({
      id: "n_ban",
      code: "BAN",
      side: "north",
      modelId: "md_janissaries",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      equipmentIds: ["eq_bannerofdesertwind"],
      x: 10,
      y: 16,
      z: 0,
    });

    const st = makeBoardState({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_ironsultanate_fv_defendersoftheironwall",
      units: [runner, musician, bannerBearer],
    });

    // At (10, 6): inside 12" Banner of Desert Wind (~9" gap -> -1" Move = 5") and outside 4" Musician (0D Dash)
    const evalInsideBanner = evaluateMove(st, runner.profile.id);
    assert.equal(evalInsideBanner.bannerOfDesertWindPenaltyInches, 1);
    assert.equal(evalInsideBanner.standardAllowanceInches, 5);
    assert.equal(evalInsideBanner.dashAllowanceInches, 5);
    assert.equal(evalInsideBanner.dashDiceMod, 0);
    assert.equal(evalInsideBanner.hasMountaineerKit, true);

    // Ghost pose at (22, 6): outside 12" Banner (>15" gap -> 6" Move) and inside 4" Musician (<=2" gap -> +1D Dash)
    const ghostPoseNearMusician = { x: 22, y: 6, z: 0 };
    const ghostEval = evaluateMove(st, runner.profile.id, {
      fromPoseOverride: ghostPoseNearMusician,
      intent: "dash",
    });
    assert.equal(
      st.units[runner.profile.id].x,
      10,
      "fromPoseOverride must never mutate live MatchState"
    );
    assert.equal(ghostEval.bannerOfDesertWindPenaltyInches, 0);
    assert.equal(ghostEval.standardAllowanceInches, 6);
    assert.equal(ghostEval.dashAllowanceInches, 6);
    assert.equal(ghostEval.dashDiceMod, 1);
    assert.ok(
      ghostEval.dashBadges.some((b) => /Musical Instrument/i.test(b)),
      "Ghost pose inside 4\" Musical Instrument aura grants +1D Dash"
    );

    // Move unit to that exact pose & execute start_activation: allowance & Dash dice match ghost evaluation 1:1
    const movedState: MatchState = {
      ...st,
      units: {
        ...st.units,
        [runner.profile.id]: {
          ...st.units[runner.profile.id],
          ...ghostPoseNearMusician,
        },
      },
    };
    const startedOutside = applyMatchAction(
      movedState,
      { type: "start_activation", side: "south", unitId: runner.profile.id },
      ruleset
    );
    assert.equal(startedOutside.ok, true);
    assert.equal(
      startedOutside.state.activeActivation!.moveAllowanceInches,
      ghostEval.standardAllowanceInches
    );
    assert.equal(
      startedOutside.state.activeActivation!.dashAllowanceInches,
      ghostEval.dashAllowanceInches
    );
    assert.equal(
      computeDashRollModifiers(
        startedOutside.state,
        ruleset,
        runner.profile.id
      ).diceMod,
      ghostEval.dashDiceMod
    );

    // Start activation at original pose inside 12" Banner: matches evalInsideBanner (5" Move / 5" Dash)
    const startedInside = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: runner.profile.id },
      ruleset
    );
    assert.equal(startedInside.ok, true);
    assert.equal(
      startedInside.state.activeActivation!.moveAllowanceInches,
      evalInsideBanner.standardAllowanceInches
    );
    assert.equal(
      startedInside.state.activeActivation!.dashAllowanceInches,
      evalInsideBanner.dashAllowanceInches
    );

    // Passive Move deltas + Guard 1 (unbaked baseline vs campaign advancement + Leg Wound = 5")
    const thunderboltUnbaked = makeUnit({
      id: "s_tb",
      code: "TB",
      side: "south",
      modelId: "md_sultanateassassin",
      factionId: "fc_ironsultanate_fv_cabalofassassins",
      move: 6,
      upgradeIds: ["up_thunderboltofalamut"],
      x: 30,
      y: 6,
    });
    const slowHomunculus = makeUnit({
      id: "s_slow",
      code: "SLW",
      side: "south",
      modelId: "md_homunculus",
      factionId: "fc_ironsultanate_fv_houseofwisdom",
      abilityIds: ["ab_slow"],
      x: 34,
      y: 6,
    });
    const starvationUnbaked = makeUnit({
      id: "n_rav",
      code: "RAV",
      side: "north",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      upgradeIds: ["up_unendingstarvation", "up_strain_papillalhide"],
      x: 30,
      y: 30,
    });
    const starvationPrebaked = makeUnit({
      id: "n_rav_b",
      code: "RVB",
      side: "north",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      move: 7,
      upgradeIds: ["up_unendingstarvation"],
      x: 33,
      y: 30,
    });
    const legWoundUnbaked = makeUnit({
      id: "s_leg6",
      code: "LG6",
      side: "south",
      modelId: "md_yeoman",
      move: 6,
      injuryIds: ["in_leg"],
      x: 38,
      y: 6,
    });
    const legWoundPlusAdv5 = makeUnit({
      id: "s_leg5",
      code: "LG5",
      side: "south",
      modelId: "md_yeoman",
      move: 5, // 6" base + 1" Move advancement - 2" Leg Wound already pre-baked to 5"
      injuryIds: ["in_leg"],
      x: 40,
      y: 6,
    });

    const stPassives = makeBoardState({
      units: [
        thunderboltUnbaked,
        slowHomunculus,
        starvationUnbaked,
        starvationPrebaked,
        legWoundUnbaked,
        legWoundPlusAdv5,
      ],
    });
    const tbEval = evaluateMove(stPassives, thunderboltUnbaked.profile.id);
    assert.equal(tbEval.standardAllowanceInches, 8);
    assert.equal(tbEval.dashDiceMod, 1);

    const slowEval = evaluateMove(stPassives, slowHomunculus.profile.id, {
      intent: "dash",
    });
    assert.equal(slowEval.dashFixedOverride, "slow_3in");
    assert.equal(slowEval.dashAllowanceInches, 3);

    const ravEval = evaluateMove(stPassives, starvationUnbaked.profile.id);
    assert.equal(ravEval.standardAllowanceInches, 7, "Unending Starvation lifts unbaked 6\" Ravenous to 7\"");
    assert.equal(ravEval.canBlindChargeWithoutLoS, true, "Papillal Hide enables blind Charge");
    assert.equal(
      evaluateMove(stPassives, starvationPrebaked.profile.id).standardAllowanceInches,
      7,
      "Pre-baked 7\" Unending Starvation must NOT double-dip to 8\""
    );

    const leg6Eval = evaluateMove(stPassives, legWoundUnbaked.profile.id);
    assert.equal(leg6Eval.standardAllowanceInches, 4, "Unbaked 6\" Yeoman with Leg Wound -> 4\"");
    assert.equal(leg6Eval.dashDiceMod, -1);

    const leg5Eval = evaluateMove(stPassives, legWoundPlusAdv5.profile.id);
    assert.equal(
      leg5Eval.standardAllowanceInches,
      5,
      "Guard 1: campaign 5\" model (6\" + 1\" advancement - 2\" Leg Wound) must NOT double-dip to 3\""
    );
    assert.equal(
      computeStandardMoveAllowance(
        legWoundPlusAdv5.profile,
        false,
        false,
        ruleset.catalog,
        stPassives,
        ruleset
      ),
      5
    );

    // Engagement <= 1", auto-Retreat routing, Dash blocked from leaving engagement, Grand Anchorite exemption & Barbed Embrace lock
    const engagedYeoman = makeUnit({
      id: "s_eng",
      code: "ENG",
      side: "south",
      modelId: "md_yeoman",
      x: 12,
      y: 12,
    });
    const enemyTrooper = makeUnit({
      id: "n_foe",
      code: "FOE",
      side: "north",
      modelId: "md_heretictrooper",
      x: 12,
      y: 13.5, // ~0.5" base-edge gap (<= 1" engaged)
    });
    const grandAnchorite = makeUnit({
      id: "s_ga",
      code: "GA",
      side: "south",
      modelId: "md_anchoriteshrine",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_grandanchorite"],
      baseMm: 60,
      x: 24,
      y: 12,
    });
    const foeOnAnchorite = makeUnit({
      id: "n_foe2",
      code: "FOE2",
      side: "north",
      modelId: "md_heretictrooper",
      x: 24,
      y: 14.3, // <= 1" of 60mm Grand Anchorite
    });
    const trappedYeoman = makeUnit({
      id: "s_trap",
      code: "TRP",
      side: "south",
      modelId: "md_yeoman",
      x: 36,
      y: 12,
    });
    const barbedWarlock = makeUnit({
      id: "n_gw",
      code: "GW",
      side: "north",
      modelId: "md_goeticwarlock",
      factionId: "fc_hereticlegion",
      x: 36,
      y: 13.6, // <= 1" engaged with Goetic Warlock (Barbed Embrace)
    });

    const stEngage = makeBoardState({
      units: [
        engagedYeoman,
        enemyTrooper,
        grandAnchorite,
        foeOnAnchorite,
        trappedYeoman,
        barbedWarlock,
      ],
    });

    const engMoveEval = evaluateMove(stEngage, engagedYeoman.profile.id, {
      intent: "move",
    });
    assert.equal(engMoveEval.isEngagedAtStart, true);
    assert.equal(engMoveEval.resolvedIntent, "retreat");
    assert.equal(engMoveEval.autoRoutedToRetreat, true);
    assert.equal(engMoveEval.intentAllowed, true);

    const engDashLeaveEval = evaluateMove(stEngage, engagedYeoman.profile.id, {
      intent: "dash",
      toPoseOverride: { x: 12, y: 8, z: 0 },
    });
    assert.equal(engDashLeaveEval.dashLeavesEngagementBlocked, true);
    assert.equal(engDashLeaveEval.intentAllowed, false);

    // Confirm execution parity: attempting to Dash out of <= 1" engagement fails with the exact rule
    const actEng = applyMatchAction(
      stEngage,
      { type: "start_activation", side: "south", unitId: engagedYeoman.profile.id },
      ruleset
    );
    assert.equal(actEng.ok, true);
    actEng.state.activeActivation!.dashAttempted = true;
    actEng.state.activeActivation!.dashPassed = true;
    actEng.state.activeActivation!.activeDragMode = "dash";
    const execIllegalDash = applyMatchAction(
      actEng.state,
      {
        type: "move_unit",
        side: "south",
        unitId: engagedYeoman.profile.id,
        mode: "dash",
        x: 12,
        y: 8,
      },
      ruleset
    );
    assert.equal(execIllegalDash.ok, false);
    assert.match(execIllegalDash.reason ?? "", /Dash cannot be used to leave/i);

    // Grand Anchorite ignores engagement without auto-routing to Retreat
    const gaEval = evaluateMove(stEngage, grandAnchorite.profile.id, {
      intent: "move",
      toPoseOverride: { x: 24, y: 7, z: 0 },
    });
    assert.equal(gaEval.isEngagedAtStart, true);
    assert.equal(gaEval.ignoresEngagement, true);
    assert.equal(gaEval.resolvedIntent, "move");
    assert.equal(gaEval.autoRoutedToRetreat, false);
    assert.equal(gaEval.intentAllowed, true);

    // Barbed Embrace blocks Retreat in both evaluateMove and evaluateActivationEconomy
    const trapEval = evaluateMove(stEngage, trappedYeoman.profile.id, {
      intent: "move",
    });
    assert.equal(trapEval.isEngagedAtStart, true);
    assert.equal(trapEval.retreatLocked, true);
    assert.equal(trapEval.intentAllowed, false);
    assert.match(trapEval.retreatLockReason ?? "", /Barbed Embrace/i);

    const actTrap = applyMatchAction(
      stEngage,
      { type: "start_activation", side: "south", unitId: trappedYeoman.profile.id },
      ruleset
    );
    assert.equal(actTrap.ok, true);
    const econTrap = evaluateActivationEconomy(
      actTrap.state,
      ruleset,
      trappedYeoman.profile.id
    )!;
    assert.equal(econTrap.retreatStatus.enabled, false);
    assert.equal(econTrap.retreatStatus.reason, trapEval.retreatLockReason);
  });

  it("2. evaluateAttack ghost (attackerPoseOverride) & execution parity across Elevation, Short Range, Cover, Armour/Injury, and 0-based subAttackIndex (0 vs 1)", () => {
    const janissary = makeUnit({
      id: "s_jan",
      code: "JAN",
      side: "south",
      modelId: "md_janissaries",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      rangedDice: 1,
      equipmentIds: ["eq_boltactionrifle"],
      abilityIds: ["rl_marksmanshipoftheironwall"],
      x: 10,
      y: 6,
      z: 0,
    });
    const armouredTarget = makeUnit({
      id: "n_tgt",
      code: "TGT",
      side: "north",
      modelId: "md_combatengineer",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_engineerbodyarmour", "eq_trenchshield"],
      x: 10,
      y: 22, // ~15" gap (> 12" half-range of 24" Bolt-Action Rifle -> Long Range)
      z: 0,
    });

    const coverWall: TerrainPiece = {
      id: "wall_cover",
      label: "Stone Parapet",
      shape: "polygon",
      floorZ: 0,
      blockingZ: 1.0,
      partRole: "cover",
      tags: ["cover", "obstacle"],
      points: [
        { x: 8, y: 21.0 },
        { x: 12, y: 21.0 },
        { x: 12, y: 21.3 },
        { x: 8, y: 21.3 },
      ],
    };
    const sniperRoof: TerrainPiece = {
      id: "roof_elev",
      label: "Bunker Roof",
      shape: "polygon",
      floorZ: 3.0,
      blockingZ: 3.0,
      partRole: "platform",
      tags: ["elevated"],
      points: [
        { x: 16, y: 18 },
        { x: 22, y: 18 },
        { x: 22, y: 25 },
        { x: 16, y: 25 },
      ],
    };

    const st = makeBoardState({
      southFaction: "fc_ironsultanate_fv_defendersoftheironwall",
      northFaction: "fc_principalityofnewantioch",
      units: [janissary, armouredTarget],
      terrain: [coverWall, sniperRoof],
    });

    const shootAction = extractUnitCombatActions(
      st,
      ruleset,
      janissary.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "shoot")!;

    // Baseline at (10, 6, z=0): Long Range (-1D) + Cover (-1D) + Ranged (+1D) = -1D
    const baseEval = evaluateAttack({
      state: st,
      ruleset,
      attackerId: janissary.profile.id,
      action: shootAction,
      targetUnitId: armouredTarget.profile.id,
    })!;
    assert.equal(baseEval.legality.isLongRange, true);
    assert.equal(baseEval.cover.hasCover, true);
    assert.equal(baseEval.hasElevatedBonus, false);
    assert.equal(baseEval.totalActionDiceMod, -1);
    assert.equal(baseEval.targetDefense?.netInjuryOnNormal.survivingArmourMod, -3);

    // Ghost pose at (18, 22, z=3.0): +3.0" Elevation (+2D Marksmanship of the Iron Wall), Short Range (<12"), and flanks Cover!
    const ghostPose = { x: 18, y: 22, z: 3.0, rot: 0 };
    const ghostEval = evaluateAttack({
      state: st,
      ruleset,
      attackerId: janissary.profile.id,
      action: shootAction,
      targetUnitId: armouredTarget.profile.id,
      attackerPoseOverride: ghostPose,
    })!;
    assert.equal(
      st.units[janissary.profile.id].x,
      10,
      "attackerPoseOverride must not mutate live MatchState"
    );
    assert.equal(ghostEval.legality.isLongRange, false);
    assert.equal(ghostEval.cover.hasCover, false);
    assert.equal(ghostEval.hasElevatedBonus, true);
    // +1D Ranged Stat + +2D Marksmanship of the Iron Wall = +3D!
    assert.equal(ghostEval.totalActionDiceMod, 3);

    // Move LoS sightline at the exact same ghost pose matches evaluateAttack 1:1
    const moveLoS = computeMoveLoSSightlines({
      state: st,
      ruleset,
      unitId: janissary.profile.id,
      originPos: ghostPose,
      originStage: "move",
    })!;
    const tgtLine = moveLoS.targets.find(
      (t) => t.targetUnitId === armouredTarget.profile.id
    )!;
    assert.equal(tgtLine.isLongRange, ghostEval.legality.isLongRange);
    assert.equal(tgtLine.hasCover, ghostEval.cover.hasCover);
    assert.equal(tgtLine.hasElevatedBonus, ghostEval.hasElevatedBonus);

    // Execute attack from that committed pose: Success-Roll diceMod, effective Armour, and Injury diceMod match ghostEval 1:1
    const committedPoseState: MatchState = {
      ...st,
      units: {
        ...st.units,
        [janissary.profile.id]: {
          ...st.units[janissary.profile.id],
          ...ghostPose,
        },
      },
    };
    const execPlan = executeCombatSubAttack({
      state: committedPoseState,
      ruleset,
      attackerId: janissary.profile.id,
      action: shootAction,
      targetUnitId: armouredTarget.profile.id,
      manualActionDice: [5, 4, 3, 2, 1],
      perTargetDecisions: {
        [armouredTarget.profile.id]: {
          manualInjuryDice: [5, 4],
        },
      },
    });
    assert.equal(execPlan.legal, true);
    assert.equal(
      execPlan.rollLogEntries[0]?.diceMod,
      ghostEval.totalActionDiceMod,
      "Executed Success-Roll diceMod matches ghost evaluateAttack"
    );
    assert.equal(
      execPlan.rollLogEntries[1]?.armourMod,
      ghostEval.targetDefense!.netInjuryOnNormal.survivingArmourMod,
      "Executed effective Armour matches ghost evaluateAttack"
    );
    assert.equal(
      execPlan.targetInjuries[0].injury.totalInjuryDiceMod,
      ghostEval.targetDefense!.baseInjuryDiceMod,
      "Executed Injury dice delta matches ghost evaluateAttack"
    );

    // Shotel shield bypass + Undead Fortitude (-1 InjD) verification
    const shotelFighter = makeUnit({
      id: "s_sho",
      code: "SHO",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch_fv_ethiopia",
      meleeDice: 1,
      equipmentIds: ["eq_shotel"],
      x: 30,
      y: 12,
    });
    const shieldedHound = makeUnit({
      id: "n_und",
      code: "UND",
      side: "north",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_standardarmour", "eq_trenchshield"],
      abilityIds: ["ab_undeadfortitude"],
      x: 30,
      y: 13.4,
    });
    const stMelee = makeBoardState({
      units: [shotelFighter, shieldedHound],
    });
    const shotelAction = extractUnitCombatActions(
      stMelee,
      ruleset,
      shotelFighter.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_shotel")!;
    const shotelEval = evaluateAttack({
      state: stMelee,
      ruleset,
      attackerId: shotelFighter.profile.id,
      action: shotelAction,
      targetUnitId: shieldedHound.profile.id,
    })!;
    assert.equal(
      shotelEval.targetDefense?.netInjuryOnNormal.survivingArmourMod,
      -1,
      "Shotel bypasses Trench Shield (-1), leaving only Standard Armour (-1)"
    );
    assert.equal(
      shotelEval.targetDefense?.baseInjuryDiceMod,
      -1,
      "Undead Fortitude applies -1 Injury Dice"
    );

    // Guard 2: 0-based subAttackIndex (0 vs 1) for Iron Fists, sk_champion, and Ruinous Pernach vs 1-based execution
    const atHunter = makeUnit({
      id: "s_ath",
      code: "ATH",
      side: "south",
      modelId: "md_communicantantitankhunter",
      factionId: "fc_principalityofnewantioch",
      x: 12,
      y: 12,
    });
    const championPernach = makeUnit({
      id: "s_chp",
      code: "CHP",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_thebloodsoakedaltarofwrath",
      meleeDice: 2,
      equipmentIds: ["eq_ruinouspernach"],
      advancementIds: ["sk_champion"],
      x: 20,
      y: 12,
    });
    const dummy1 = makeUnit({
      id: "n_d1",
      code: "D1",
      side: "north",
      modelId: "md_combatmedic",
      equipmentIds: ["eq_standardarmour"],
      x: 12,
      y: 13.5,
    });
    const dummy2 = makeUnit({
      id: "n_d2",
      code: "D2",
      side: "north",
      modelId: "md_combatmedic",
      equipmentIds: ["eq_standardarmour"],
      x: 20,
      y: 13.6,
    });
    const stSwings = makeBoardState({
      units: [atHunter, championPernach, dummy1, dummy2],
    });

    const ironFists = extractUnitCombatActions(
      stSwings,
      ruleset,
      atHunter.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "ab_ironfists")!;
    const ifSwing0 = evaluateAttack({
      state: stSwings,
      ruleset,
      attackerId: atHunter.profile.id,
      action: ironFists,
      targetUnitId: dummy1.profile.id,
      subAttackIndex: 0,
    })!;
    const ifSwing1 = evaluateAttack({
      state: stSwings,
      ruleset,
      attackerId: atHunter.profile.id,
      action: ironFists,
      targetUnitId: dummy1.profile.id,
      subAttackIndex: 1,
    })!;
    assert.equal(ifSwing0.subAttackIndex, 0);
    assert.equal(ifSwing1.subAttackIndex, 1);
    assert.equal(
      ifSwing0.totalActionDiceMod - ifSwing1.totalActionDiceMod,
      1,
      "Iron Fists subAttackIndex: 1 applies -1D Off-Hand relative to subAttackIndex: 0"
    );

    // Verify wrapper boundary parity with 1-based buildCombatPreviewContext & executeCombatSubAttack
    const ifExec1 = executeCombatSubAttack({
      state: stSwings,
      ruleset,
      attackerId: atHunter.profile.id,
      action: ironFists,
      targetUnitId: dummy1.profile.id,
      subAttackIndex: 1,
      manualActionDice: [4, 3, 2],
    });
    const ifExec2 = executeCombatSubAttack({
      state: stSwings,
      ruleset,
      attackerId: atHunter.profile.id,
      action: ironFists,
      targetUnitId: dummy1.profile.id,
      subAttackIndex: 2,
      manualActionDice: [4, 3],
    });
    assert.equal(ifExec1.rollLogEntries[0]?.diceMod, ifSwing0.totalActionDiceMod);
    assert.equal(ifExec2.rollLogEntries[0]?.diceMod, ifSwing1.totalActionDiceMod);
    assert.equal(
      buildCombatPreviewContext({
        state: stSwings,
        ruleset,
        attackerId: atHunter.profile.id,
        action: ironFists,
        targetUnitId: dummy1.profile.id,
        subAttackIndex: 2,
      })!.totalActionDiceMod,
      ifSwing1.totalActionDiceMod
    );

    // sk_champion + Ruinous Pernach: subAttackIndex: 0 vs subAttackIndex: 1
    const pernachAction = extractUnitCombatActions(
      stSwings,
      ruleset,
      championPernach.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_ruinouspernach")!;
    assert.equal(pernachAction.championGrantedCleave, true);
    const chSwing0 = evaluateAttack({
      state: stSwings,
      ruleset,
      attackerId: championPernach.profile.id,
      action: pernachAction,
      targetUnitId: dummy2.profile.id,
      subAttackIndex: 0,
    })!;
    const chSwing1 = evaluateAttack({
      state: stSwings,
      ruleset,
      attackerId: championPernach.profile.id,
      action: pernachAction,
      targetUnitId: dummy2.profile.id,
      subAttackIndex: 1,
    })!;
    assert.equal(
      chSwing0.totalActionDiceMod - chSwing1.totalActionDiceMod,
      1,
      "sk_champion subAttackIndex: 1 applies -1D Champion (2nd CLEAVE) relative to subAttackIndex: 0"
    );
    assert.equal(
      chSwing0.targetDefense?.netInjuryOnNormal.survivingArmourMod,
      -1,
      "Ruinous Pernach swing 0 has 0 AP vs -1 Standard Armour"
    );
    assert.equal(
      chSwing1.targetDefense?.netInjuryOnNormal.survivingArmourMod,
      0,
      "Ruinous Pernach swing 1 (0-based subAttackIndex: 1) activates Crushed Plate ARMOUR PIERCING vs -1 Standard Armour"
    );

    // 40-Bore Ring Gun Coin Song 0-based subAttackIndex (0 vs 1)
    const ringGunShooter = makeUnit({
      id: "s_rg",
      code: "RG",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegildedvaultofgreed",
      rangedDice: 1,
      equipmentIds: ["eq_40boreringgun"],
      x: 34,
      y: 12,
    });
    const stRing = makeBoardState({
      units: [ringGunShooter, dummy2],
    });
    const ringGunAction = extractUnitCombatActions(
      stRing,
      ruleset,
      ringGunShooter.profile.id,
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_40boreringgun")!;
    const rgShot0 = evaluateAttack({
      state: stRing,
      ruleset,
      attackerId: ringGunShooter.profile.id,
      action: ringGunAction,
      targetUnitId: dummy2.profile.id,
      subAttackIndex: 0,
    })!;
    const rgShot1 = evaluateAttack({
      state: stRing,
      ruleset,
      attackerId: ringGunShooter.profile.id,
      action: ringGunAction,
      targetUnitId: dummy2.profile.id,
      subAttackIndex: 1,
    })!;
    assert.equal(rgShot0.coinSongSecondShot, false);
    assert.equal(rgShot1.coinSongSecondShot, true);

    // Shooting-into-Melee friendly redirect parity via shared evaluateAttack (Marksmanship of the Iron Wall +2D)
    const engagedAlly = makeUnit({
      id: "s_ally",
      code: "ALY",
      side: "south",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      x: 10,
      y: 23.4, // <= 1" engaged with armouredTarget at (10, 22), z=0
      z: 0,
    });
    const stRedirect = makeBoardState({
      southFaction: "fc_ironsultanate_fv_defendersoftheironwall",
      northFaction: "fc_principalityofnewantioch",
      units: [
        {
          profile: janissary.profile,
          state: { ...janissary.state, x: 10, y: 14, z: 0 }, // z=0 vs target z=0, while ally is in z=-2 trench or shooter at z=3
        },
        armouredTarget,
        engagedAlly,
      ],
    });
    // Put Janissary at z=3.0, armouredTarget on z=3.0 platform (no elevation bonus vs target), engagedAlly at z=0.0 (+3" below shooter -> +2D Marksmanship on redirect!)
    stRedirect.units[janissary.profile.id] = {
      ...stRedirect.units[janissary.profile.id],
      x: 10,
      y: 14,
      z: 3.0,
    };
    stRedirect.units[armouredTarget.profile.id] = {
      ...stRedirect.units[armouredTarget.profile.id],
      x: 10,
      y: 22,
      z: 3.0,
    };
    stRedirect.units[engagedAlly.profile.id] = {
      ...stRedirect.units[engagedAlly.profile.id],
      x: 10,
      y: 22.8,
      z: 2.3, // <= 1" 3D gap to target so engaged, wait: keep z=0.0 for shooter=3.0 -> +3" diff!
    };
    // Keep target at z=1.5 (+1.5" diff -> NOT elevated) and engagedAlly at z=0.8 (3D gap <= 1.0" to target AND +2.2" diff, wait: elevated threshold is 3.0", so target at z=0.5 (+2.5" diff -> NOT elevated) and ally at z=0.0 (+3.0" diff -> ELEVATED +2D!))
    stRedirect.units[armouredTarget.profile.id].z = 0.5;
    stRedirect.units[engagedAlly.profile.id] = {
      ...stRedirect.units[engagedAlly.profile.id],
      x: 10,
      y: 23.1,
      z: 0.0,
    };
    const expectedRedirectEval = evaluateAttack({
      state: stRedirect,
      ruleset,
      attackerId: janissary.profile.id,
      action: shootAction,
      targetUnitId: engagedAlly.profile.id,
      allowFriendlyRedirectTarget: true,
    })!;
    assert.equal(
      expectedRedirectEval.totalActionDiceMod,
      3,
      "Redirected friendly at z=0 vs z=3.0 Marksmanship shooter gets +1D Ranged + +2D Marksmanship = +3D"
    );
    const redirectExec = executeCombatSubAttack({
      state: stRedirect,
      ruleset,
      attackerId: janissary.profile.id,
      action: shootAction,
      targetUnitId: armouredTarget.profile.id,
      // rng < 0.5 rolls pre-roll die <= 3 -> redirects onto engagedAlly!
      rng: () => 0.1,
      manualActionDice: [5, 4, 3, 2, 1],
      perTargetDecisions: {
        [engagedAlly.profile.id]: { manualInjuryDice: [2, 2] },
      },
    });
    assert.equal(redirectExec.meleeRedirect?.redirectedToUnitId, engagedAlly.profile.id);
    assert.equal(
      redirectExec.rollLogEntries[0]?.diceMod,
      expectedRedirectEval.totalActionDiceMod,
      "Shooting-into-Melee friendly redirect uses exact evaluateAttack (+3D Marksmanship, not old +2D approximation)"
    );
  });

  it("3. TC_PREBAKED_DELTAS zero double-dip contract across Restraining Muzzle, Mercenary/Reinforced/Engineer/Alchemist Armour, Leg Wound, and conditional campaign fixtures", () => {
    assert.ok(TC_PREBAKED_DELTAS.length >= 12);
    const uniqueRuleIds = new Set(TC_PREBAKED_DELTAS.map((r) => r.id));
    assert.equal(
      uniqueRuleIds.size,
      TC_PREBAKED_DELTAS.length,
      "All TC_PREBAKED_DELTAS rule IDs must be unique"
    );
    for (const rule of TC_PREBAKED_DELTAS) {
      assert.ok(rule.triggerTokenIds.length > 0, `${rule.id} must declare triggerTokenIds`);
      assert.ok(rule.description.length > 10, `${rule.id} must include self-documenting description`);
    }

    const representativeTcPayload = JSON.stringify({
      "warband-id": "m6d_prebaked_contract",
      "warband-name": "M6D Pre-Baked Zero Double-Dip Roster",
      "faction-id": "fc_courtofthesevenheadedserpent_fv_thebloodsoakedaltarofwrath",
      models: [
        {
          id: "u_muzzle",
          name: "Muzzled Yoke Fiend",
          "model-id": "md_yokefiend",
          "stat-move": '6"/Infantry',
          "stat-ranged": "+1", // Pre-baked +1D from Restraining Muzzle
          "stat-melee": "+1",
          "stat-armour": "0",
          equipment: [
            { "equipment-id": "eq_restrainingmuzzle", "equipment-name": "Restraining Muzzle" },
            { "equipment-id": "eq_blunderbuss", "equipment-name": "Blunderbuss" },
          ],
          cost: { ducats: 45, glory: 0 },
        },
        {
          id: "u_merc_wb_double",
          name: "Double-Baked Witchburner",
          "model-id": "md_witchburner",
          "stat-move": '6"/Infantry',
          "stat-ranged": "0",
          "stat-melee": "+2",
          "stat-armour": "-4", // Accidental double-baked -2 innate + -2 Reinforced Armour
          equipment: [
            { "equipment-id": "eq_reinforcedarmour", "equipment-name": "Reinforced Armour" },
          ],
          cost: { ducats: 0, glory: 5 },
        },
        {
          id: "u_eng_double",
          name: "Combat Engineer (Double-Baked)",
          "model-id": "md_combatengineer",
          "stat-move": '6"/Infantry',
          "stat-ranged": "+1",
          "stat-melee": "0",
          "stat-armour": "-4", // Accidental double-baked -2 innate + -2 Engineer Body Armour
          equipment: [
            { "equipment-id": "eq_engineerbodyarmour", "equipment-name": "Engineer Body Armour" },
          ],
          cost: { ducats: 80, glory: 0 },
        },
        {
          id: "u_alch_omitted",
          name: "Alchemist (Omitted stat-armour)",
          "model-id": "md_jabireanalchemist",
          "stat-move": '6"/Infantry',
          "stat-ranged": "+2",
          "stat-melee": "+1",
          equipment: [
            { "equipment-id": "eq_alchemistarmour", "equipment-name": "Alchemist Armour" },
          ],
          cost: { ducats: 105, glory: 0 },
        },
        {
          id: "u_leg_baked4",
          name: "Limping Yeoman (Pre-Baked 4\")",
          "model-id": "md_yeoman",
          "stat-move": '4"/Infantry',
          "stat-ranged": "0",
          "stat-melee": "0",
          "stat-armour": "0",
          injuries: [{ "injury-id": "in_legwound", "injury-name": "Leg Wound" }],
          cost: { ducats: 35, glory: 0 },
        },
        {
          id: "u_leg_unbaked6",
          name: "Limping Yeoman (Unbaked 6\")",
          "model-id": "md_yeoman",
          "stat-move": '6"/Infantry',
          "stat-ranged": "0",
          "stat-melee": "0",
          "stat-armour": "0",
          injuries: [{ "injury-id": "in_legwound", "injury-name": "Leg Wound" }],
          cost: { ducats: 35, glory: 0 },
        },
        {
          id: "u_leg_adv5",
          name: "Campaign Runner (+1\" Move Adv - 2\" Leg Wound = 5\")",
          "model-id": "md_yeoman",
          "stat-move": '5"/Infantry',
          "stat-ranged": "0",
          "stat-melee": "0",
          "stat-armour": "0",
          injuries: [{ "injury-id": "in_legwound", "injury-name": "Leg Wound" }],
          cost: { ducats: 35, glory: 0 },
        },
      ],
    });

    const parsed = parseTrenchCompanionWarband(representativeTcPayload, ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const [
      mMuzzle,
      mWitchburner,
      mEngineer,
      mAlchemist,
      mLeg4,
      mLeg6,
      mLeg5,
    ] = parsed.warband.models;

    assert.equal(mMuzzle.stats.rangedDice, 0, "Restraining Muzzle strips pre-baked +1D at import");
    assert.equal(mWitchburner.stats.armour, -2, "Mercenary Witchburner double-baked -4 reconciles to -2");
    assert.equal(mEngineer.stats.armour, -2, "Combat Engineer double-baked -4 reconciles to -2");
    assert.equal(mAlchemist.stats.armour, -2, "Omitted stat-armour with Alchemist Armour populates -2");
    assert.equal(mLeg4.move, 4, "Pre-baked 4\" Leg Wound stays 4\"");
    assert.equal(mLeg6.move, 4, "Unbaked 6\" Leg Wound normalizes once to 4\"");
    assert.equal(mLeg5.move, 5, "Campaign 6\"+1\"-2\"=5\" Leg Wound stays 5\"");

    // Deploy all 7 models into EngineStore and verify runtime evaluateMove / evaluateAttack / resolveDefenderArmourSplit never double-dip
    const store = new EngineStore(ruleset);
    const deployedIds = store.deployImportedWarband({
      side: "south",
      warbandName: parsed.warband.warbandName,
      faction: parsed.warband.inferredFactionId,
      mode: "replace_side",
      units: parsed.warband.models.map((m) => ({
        ...stagedModelToDeployUnit(m),
        factionId: parsed.warband.inferredFactionId,
      })),
    });
    // Add an opposing dummy target in range of Muzzled Yoke Fiend
    const stBeforeFoe = store.getState();
    const muzzleUnitState = stBeforeFoe.units[deployedIds[0]];
    const foe = makeUnit({
      id: "n_dummy",
      code: "DMY",
      side: "north",
      modelId: "md_heretictrooper",
      x: muzzleUnitState.x,
      y: muzzleUnitState.y + 6,
      z: muzzleUnitState.z,
    });
    store.applyMatchStateMutation((draft) => {
      draft.rosters.north.profiles.push(foe.profile);
      draft.units[foe.profile.id] = foe.state;
    });

    const liveState = store.getState();
    const muzzleShoot = extractUnitCombatActions(
      liveState,
      ruleset,
      deployedIds[0],
      { ignoreActivationLocks: true }
    ).find((a) => a.actionMode === "shoot")!;
    const muzzleEval = evaluateAttack({
      state: liveState,
      ruleset,
      attackerId: deployedIds[0],
      action: muzzleShoot,
      targetUnitId: foe.profile.id,
    })!;
    assert.equal(
      muzzleEval.totalActionDiceMod,
      1,
      "Muzzled Yoke Fiend totals +1D Ranged (Brought to Heel once, zero double-dip)"
    );

    assert.equal(
      resolveDefenderArmourSplit(
        liveState,
        ruleset,
        store.findUnitProfile(deployedIds[1])!
      ).totalArmourBeforeIgnore,
      -2
    );
    assert.equal(
      resolveDefenderArmourSplit(
        liveState,
        ruleset,
        store.findUnitProfile(deployedIds[2])!
      ).totalArmourBeforeIgnore,
      -2
    );
    assert.equal(
      resolveDefenderArmourSplit(
        liveState,
        ruleset,
        store.findUnitProfile(deployedIds[3])!
      ).totalArmourBeforeIgnore,
      -2
    );
    assert.equal(evaluateMove(liveState, deployedIds[4]).standardAllowanceInches, 4);
    assert.equal(evaluateMove(liveState, deployedIds[5]).standardAllowanceInches, 4);
    assert.equal(evaluateMove(liveState, deployedIds[6]).standardAllowanceInches, 5);

    // Conditional local tests/fixtures/campaign/ regression check (skipped cleanly when .gitignored folder is absent)
    const campaignDir = path.resolve(process.cwd(), "tests/fixtures/campaign");
    if (fs.existsSync(campaignDir)) {
      const jsonFiles = fs
        .readdirSync(campaignDir)
        .filter((f) => f.toLowerCase().endsWith(".json"))
        .sort();
      if (jsonFiles.length > 0) {
        let totalNonBookkeepingNotices = 0;
        for (const file of jsonFiles) {
          const raw = fs
            .readFileSync(path.join(campaignDir, file), "utf8")
            .replace(/^\uFEFF/, "");
          const res = parseTrenchCompanionWarband(raw, ruleset);
          assert.equal(res.ok, true, `Campaign fixture ${file} must parse cleanly`);
          if (!res.ok) continue;
          totalNonBookkeepingNotices += res.warband.unscriptedNoticeCount;
          for (const m of res.warband.models) {
            assert.ok(
              m.stats.armour >= ruleset.dice.armourCap,
              `${file} [${m.customName}] armour (${m.stats.armour}) must respect -3 armourCap`
            );
          }
        }
        assert.equal(
          totalNonBookkeepingNotices,
          133,
          "3-set Allowlist campaign notice count must remain 133 post-M8B.3a Unified Goetic Grimoire & Goetic Warlock promotion"
        );
      }
    }
  });

  it("4. Acyclic module graph across src/rulesets/v1_0/** and src/importers/** (0 circular imports, strict 1-way faction leaves & combat/* DAG) + all 7 Proving Ground benches (113 steps)", () => {
    const repoRoot = process.cwd();
    const quarantinedNames = new Set(["mapgen.ts", "trenchnetwork.ts"]);

    const walkTsFiles = (relDir: string): string[] => {
      const absDir = path.resolve(repoRoot, relDir);
      const out: string[] = [];
      for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
        const full = path.join(absDir, ent.name);
        if (ent.isDirectory()) {
          out.push(...walkTsFiles(path.relative(repoRoot, full)));
        } else if (
          ent.name.endsWith(".ts") &&
          !quarantinedNames.has(ent.name.toLowerCase())
        ) {
          out.push(path.resolve(full));
        }
      }
      return out;
    };

    const allFiles = [
      ...walkTsFiles("src/rulesets/v1_0"),
      ...walkTsFiles("src/importers"),
    ];
    const fileSet = new Set(allFiles);
    const barrelIndexPath = path.resolve(repoRoot, "src/rulesets/v1_0/index.ts");

    const resolveRelativeTsImport = (fromFile: string, spec: string): string | null => {
      const candidateBase = path.resolve(path.dirname(fromFile), spec);
      if (fs.existsSync(`${candidateBase}.ts`)) {
        return path.resolve(`${candidateBase}.ts`);
      }
      const asIndex = path.join(candidateBase, "index.ts");
      if (fs.existsSync(asIndex)) {
        return path.resolve(asIndex);
      }
      return null;
    };

    const runtimeEdges = new Map<string, string[]>();
    const stmtRegex =
      /(?:^|\n)\s*(import|export)\s+(type\s+)?(\*|\{[^}]*\}|[A-Za-z0-9_$*,\s]+)\s+from\s+["'](\.[^"']+)["']/g;

    for (const file of allFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let match: RegExpExecArray | null;
      stmtRegex.lastIndex = 0;
      while ((match = stmtRegex.exec(src)) !== null) {
        const kw = match[1];
        const isTypeOnly = Boolean(match[2]);
        const clause = match[3].trim();
        const spec = match[4];
        if (isTypeOnly) continue;
        // Exclude top-level barrel `export * from "./..."` re-exports in `v1_0/index.ts`
        if (file === barrelIndexPath && kw === "export" && clause === "*") {
          continue;
        }
        const resolved = resolveRelativeTsImport(file, spec);
        if (resolved && fileSet.has(resolved)) {
          deps.push(resolved);
        }
      }
      runtimeEdges.set(file, deps);
    }

    // 4A. DFS cycle detection across all runtime import edges
    const visitState = new Map<string, 0 | 1 | 2>();
    const cycles: string[] = [];
    const dfs = (node: string, stack: string[]) => {
      visitState.set(node, 1);
      for (const next of runtimeEdges.get(node) ?? []) {
        const st = visitState.get(next) ?? 0;
        if (st === 1) {
          const cycleStart = stack.indexOf(next);
          const chain = [...stack.slice(cycleStart), next].map((p) =>
            path.relative(repoRoot, p).replace(/\\/g, "/")
          );
          cycles.push(chain.join(" -> "));
        } else if (st === 0) {
          dfs(next, [...stack, next]);
        }
      }
      visitState.set(node, 2);
    };
    for (const file of allFiles) {
      if ((visitState.get(file) ?? 0) === 0) {
        dfs(file, [file]);
      }
    }
    assert.deepEqual(
      cycles,
      [],
      `Expected 0 circular imports across src/rulesets/v1_0/** and src/importers/**, found: ${cycles.join("; ")}`
    );

    // 4B. Verify all 7 faction leaves import ONLY engine/types, ../index, ../loadoutRules, and ../passiveModifiers
    const factionLeafFiles = walkTsFiles("src/rulesets/v1_0/factions");
    assert.equal(factionLeafFiles.length, 7);
    const allowedLeafTargets = new Set([
      path.resolve(repoRoot, "src/engine/types.ts"),
      path.resolve(repoRoot, "src/rulesets/v1_0/index.ts"),
      path.resolve(repoRoot, "src/rulesets/v1_0/loadoutRules.ts"),
      path.resolve(repoRoot, "src/rulesets/v1_0/passiveModifiers.ts"),
    ]);
    for (const leaf of factionLeafFiles) {
      const src = fs.readFileSync(leaf, "utf8");
      stmtRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = stmtRegex.exec(src)) !== null) {
        const resolved = resolveRelativeTsImport(leaf, match[4]);
        assert.ok(
          resolved && allowedLeafTargets.has(resolved),
          `Faction leaf ${path.basename(leaf)} imported disallowed module ${match[4]}`
        );
      }
    }

    // 4C. Verify acyclic combat/* DAG order: keywordsAndArmour -> forcedDisplacement -> actionExtractor -> previewAndOdds -> subAttackExecutor -> retreatFreeStrikes -> multiStepCombat
    const combatOrder = [
      "keywordsAndArmour.ts",
      "forcedDisplacement.ts",
      "actionExtractor.ts",
      "previewAndOdds.ts",
      "subAttackExecutor.ts",
      "retreatFreeStrikes.ts",
      "multiStepCombat.ts",
    ];
    for (let i = 0; i < combatOrder.length; i++) {
      const file = path.resolve(
        repoRoot,
        "src/rulesets/v1_0/combat",
        combatOrder[i]
      );
      for (const dep of runtimeEdges.get(file) ?? []) {
        if (path.dirname(dep) === path.dirname(file)) {
          const depIdx = combatOrder.indexOf(path.basename(dep));
          assert.ok(
            depIdx >= 0 && depIdx < i,
            `combat/${combatOrder[i]} must only import earlier combat/* modules, found ${path.basename(dep)}`
          );
        }
      }
    }

    // 4D. Execute all 7 Proving Ground faction benches (113 steps) end-to-end
    const benches = listFactionProvingGroundBenches();
    assert.ok(listProvingGroundBenches().length >= benches.length);
    assert.equal(benches.length, 7);
    let totalStepsExecuted = 0;
    for (const bench of benches) {
      const store = new EngineStore(ruleset);
      const driver = createHeadlessSequentialDriver(store);
      const tour = new BenchTourController(store, driver, {
        useBrowserEntropy: false,
      });
      assert.equal(
        tour.startBench(bench.id, { stepIndex: 0 }),
        true,
        `Bench ${bench.id} must start cleanly`
      );

      for (let k = 0; k < bench.tourSteps.length; k += 1) {
        const step = bench.tourSteps[k];
        const val = validateBenchTourStepWithStore(store, bench, step);
        assert.equal(
          val.valid,
          true,
          `[${bench.id}] step ${k + 1} (${step.id}) failed validation: ${val.reason}`
        );

        const snap = tour.getSnapshot();
        assert.equal(snap.stepIndex, k);
        assert.equal(snap.step?.id, step.id);
        assert.equal(snap.phase, "armed");

        if (step.kind.type === "inspect") {
          assert.equal(tour.handleSpace(), true);
        } else {
          assert.equal(
            tour.handleSpace(),
            true,
            `[${bench.id}] step ${k + 1} (${step.id}) Beat 1 failed`
          );
          assert.equal(tour.getSnapshot().phase, "resolved");
          assert.equal(
            tour.handleSpace(),
            true,
            `[${bench.id}] step ${k + 1} (${step.id}) Beat 2 failed`
          );
        }
        totalStepsExecuted += 1;
      }
    }
    assert.equal(totalStepsExecuted, 113);
  });
});
