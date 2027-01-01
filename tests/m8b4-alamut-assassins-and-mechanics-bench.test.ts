import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeReinforcementRailAnalysis,
  convertStowedUnitsToOoAOnMatchEnd,
  hasUnactivatedUnitsForSide,
  checkImmediateTableWipe,
} from "../src/engine/matchLoop";
import {
  createBlankMatchState,
  validateAndNormalizeMatchState,
} from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  canUnitUseConcentratedAttack,
  chooseNextMatchAction,
  clampInfiltratorDeploymentCursor,
  collectEligibleRetreatFreeStrikes,
  collectInfiltratorExclusionDiscs,
  computeSideFireteamSlotBudget,
  evaluateChargeTargetCandidates,
  evaluateInfiltratorDeployment,
  evaluateMove,
  evaluatePairEligibility,
  evaluateSideMoraleStatus,
  extractUnitCombatActions,
  getProvingGroundBench,
  IRON_SULTANATE_FACTION_IDS,
  IRON_SULTANATE_SCRIPTED_IDS,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  PROVING_GROUND_BENCHES,
  resolveEffectiveUnitKeywords,
  resolveUnitToughStatus,
  startMultiStepCombatSubAttack,
  unitHasAssassinsDagger,
  unitHasBowOfAlamut,
  unitHasTemporalAssassin,
  unitHasTimeSlip,
  v1_0Ruleset,
  validateBenchRosterLoadouts,
  validateSideFireteamPairings,
  validateTimeSlipDestination,
  validateUnitLoadout,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";
import { buildCustomBenchUnitProfile } from "../src/rulesets/v1_0/provingGrounds/shared";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "../src/rulesets/v1_0/scenarios/claimNoMansLand";
import { countStandingForInitiative } from "../src/rulesets/v1_0/scenarios/deeds";
import { buildProgressFingerprint } from "../src/rulesets/v1_0/matchFuzzer";
import {
  parseTrenchCompanionWarband,
  FULLY_SCRIPTED_IN_MATCH_IDS,
} from "../src/importers/trenchCompanion";
import { shallowCloneReplayState } from "../src/ui/activationReplay";
import {
  countProvingGroundSubfactionGroups,
  formatProvingGroundBenchSummary,
} from "../src/ui/welcomeOverlay";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";

const ruleset = v1_0Ruleset;
const catalog = ruleset.catalog;

function makeActivationState(opts: {
  southFaction?: string;
  northFaction?: string;
  southUnits: Array<{
    code: string;
    name: string;
    modelId: string;
    equipmentIds?: string[];
    upgradeIds?: string[];
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
    fireteamId?: string;
    fireteamKind?: string;
  }>;
  northUnits: Array<{
    code: string;
    name: string;
    modelId: string;
    equipmentIds?: string[];
    upgradeIds?: string[];
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
  }>;
  turn?: number;
  provingGround?: boolean;
}): MatchState {
  const sf = opts.southFaction ?? IRON_SULTANATE_FACTION_IDS.alamut;
  const nf = opts.northFaction ?? "fc_hereticlegion";
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = opts.turn ?? 1;
  st.maxTurns = 4;
  st.activeSide = "south";
  st.deploymentZones = [
    {
      id: "dz_s",
      side: "south",
      label: "South DZ",
      points: makeProvingGroundRectPoints(0, 0, 36, 6),
    },
    {
      id: "dz_n",
      side: "north",
      label: "North DZ",
      points: makeProvingGroundRectPoints(0, 30, 36, 36),
    },
  ];
  st.rosters.south = {
    name: "South Force",
    faction: sf,
    profiles: opts.southUnits.map((u, i) =>
      buildCustomBenchUnitProfile(ruleset, "m8b4_test", "south", i, {
        code: u.code,
        name: u.name,
        modelId: u.modelId,
        factionId: sf,
        equipmentIds: u.equipmentIds ?? [],
        upgradeIds: u.upgradeIds ?? [],
        x: u.x,
        y: u.y,
        z: u.z ?? 0,
        fireteamId: u.fireteamId,
        fireteamKind: u.fireteamKind,
      })
    ),
  };
  st.rosters.north = {
    name: "North Force",
    faction: nf,
    profiles: opts.northUnits.map((u, i) =>
      buildCustomBenchUnitProfile(ruleset, "m8b4_test", "north", i, {
        code: u.code,
        name: u.name,
        modelId: u.modelId,
        factionId: nf,
        equipmentIds: u.equipmentIds ?? [],
        upgradeIds: u.upgradeIds ?? [],
        x: u.x,
        y: u.y,
        z: u.z ?? 0,
      })
    ),
  };
  opts.southUnits.forEach((u, i) => {
    const p = st.rosters.south.profiles[i];
    st.units[p.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: 0,
      markers: { ...(u.markers ?? {}) },
      flags: [...(u.flags ?? [])],
    };
  });
  opts.northUnits.forEach((u, i) => {
    const p = st.rosters.north.profiles[i];
    st.units[p.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: 180,
      markers: { ...(u.markers ?? {}) },
      flags: [...(u.flags ?? [])],
    };
  });
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 8840,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    provingGround: opts.provingGround ?? false,
  };
  st.scenarioState = {
    phase: "activation",
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      placedOrderUnitIds: Object.keys(st.units),
    },
    startingMoraleCount: {
      south: st.rosters.south.profiles.length,
      north: st.rosters.north.profiles.length,
    },
    initiative: {
      turn: st.turn,
      standingCounts: {
        south: st.rosters.south.profiles.length,
        north: st.rosters.north.profiles.length,
      },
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

describe("Milestone M8B.4 — Assassins of Alamut, Sultanate FIRETEAM/Passives & 10th Bench (?bench=mechanics_v0_2)", () => {
  it("1. Enforces Engine Purity (0 ruleset IDs in src/engine/**), Blank Sandbox Boot & 0 Circular Imports", () => {
    const blank = createBlankMatchState(ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal(blank.offBoardReserves, undefined);

    const engineDir = path.join(process.cwd(), "src", "engine");
    const walkTs = (dir: string, out: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkTs(full, out);
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };
    const forbiddenRx =
      /\b(fc_ironsultanate|md_masterassassin|md_sultanateassassin|eq_bowofalamut|eq_assassinsdagger|eq_windamulet|up_secretpaths|up_hallucinogendisguise|ab_temporalassassin|ab_timeslip|claim_no_mans_land)\b/;
    for (const file of walkTs(engineDir)) {
      const src = fs.readFileSync(file, "utf8");
      assert.equal(
        forbiddenRx.test(src),
        false,
        `${path.relative(process.cwd(), file)} must have 0 catalog/faction/scenario IDs`
      );
    }

    // Zero circular imports across src/rulesets/v1_0/**
    const rulesetDir = path.join(process.cwd(), "src", "rulesets", "v1_0");
    const tsFiles = walkTs(rulesetDir);
    const adj = new Map<string, string[]>();
    for (const f of tsFiles) {
      const txt = fs.readFileSync(f, "utf8");
      const deps: string[] = [];
      for (const m of txt.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?from\s+["'](\.[^"']+)["']/gm)) {
        const rawRel = m[1];
        const base = path.resolve(path.dirname(f), rawRel);
        const target = fs.existsSync(`${base}.ts`)
          ? `${base}.ts`
          : fs.existsSync(path.join(base, "index.ts"))
          ? path.join(base, "index.ts")
          : null;
        if (target && target.startsWith(rulesetDir)) deps.push(target);
      }
      adj.set(f, deps);
    }
    const color = new Map<string, number>();
    const dfs = (u: string, stack: string[]): void => {
      color.set(u, 1);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          assert.fail(`Circular import detected: ${[...stack, v].map((p) => path.relative(rulesetDir, p)).join(" -> ")}`);
        }
        if (c === 0) dfs(v, [...stack, v]);
      }
      color.set(u, 2);
    };
    for (const f of tsFiles) {
      if ((color.get(f) ?? 0) === 0) dfs(f, [f]);
    }
  });

  it("2. Master Assassin Inheritance & Temporal Assassin Dual-Target Charge, Non-Interposing Exception, CLEAVE 2 Lock, Blink FX & Failed-Charge Abort", () => {
    const st = makeActivationState({
      southUnits: [
        {
          code: "MA1",
          name: "Master Assassin",
          modelId: "md_masterassassin",
          equipmentIds: ["eq_goldenkhanjar", "eq_assassinsdagger"],
          x: 18.0,
          y: 10.0,
        },
      ],
      northUnits: [
        // T2 stands right along the route to T1, testing mutual Non-Interposing Exception!
        { code: "T1", name: "Target 1", modelId: "md_heretictrooper", equipmentIds: ["eq_boltactionrifle"], x: 18.0, y: 17.5 },
        { code: "T2", name: "Target 2", modelId: "md_heretictrooper", equipmentIds: ["eq_boltactionrifle"], x: 18.2, y: 14.5 },
      ],
    });
    const maProf = st.rosters.south.profiles[0];
    const t1 = st.rosters.north.profiles[0];
    const t2 = st.rosters.north.profiles[1];

    // Master Assassin inherits every Sultanate Assassin ability + LEADER + TOUGH
    assert.equal(unitHasTemporalAssassin(maProf, catalog), true);
    assert.equal(unitHasTimeSlip(maProf, catalog), true);
    assert.equal(unitHasAssassinsDagger(maProf, catalog), true);
    const maKws = resolveEffectiveUnitKeywords(st, catalog, IRON_SULTANATE_FACTION_IDS.alamut, maProf);
    assert.equal(maKws.has("LEADER"), true);
    assert.equal(maKws.has("TOUGH"), true);
    const loadoutVal = validateUnitLoadout({
      state: st,
      catalog,
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      profile: maProf,
    });
    assert.equal(loadoutVal.valid, true, `Master Assassin loadout should be valid: ${loadoutVal.violations.join("; ")}`);

    // Non-Interposing Exception check: without exemption T2 interposes T1; with exemption T1 is eligible!
    const rawCands = evaluateChargeTargetCandidates(st, ruleset, maProf.id);
    assert.equal(
      rawCands.find((c) => c.targetId === t1.id)?.interposingScreens.some((s) => s.unitId === t2.id),
      true
    );
    const exemptCands = evaluateChargeTargetCandidates(st, ruleset, maProf.id, {
      nonInterposingTargetIds: [t2.id],
    });
    assert.equal(exemptCands.find((c) => c.targetId === t1.id)?.eligible, true);

    // Start activation and declare Charge on T2 first -> prompts Temporal Assassin split with T1
    let res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: maProf.id }, ruleset);
    assert.equal(res.ok, true);
    res = applyMatchAction(
      res.state,
      { type: "declare_charge", side: "south", unitId: maProf.id, targetUnitId: t2.id, manualBonusRoll: 6 },
      ruleset
    );
    assert.equal(res.ok, true);
    const splitFrame = res.state.interruptStack?.[0];
    assert.ok(splitFrame && splitFrame.payload?.rule === "temporal_assassin_split");

    // Accept split onto T1 as 2nd target
    res = applyMatchAction(
      res.state,
      { type: "resolve_interrupt", side: "south", frameId: splitFrame.frameId, optionId: `split:${t1.id}` },
      ruleset
    );
    assert.equal(res.ok, true);

    // Move into contact with T2 (Target 1 of the split)
    res = applyMatchAction(
      res.state,
      { type: "move_unit", side: "south", unitId: maProf.id, mode: "charge", x: 18.2, y: 13.3 },
      ruleset
    );
    assert.equal(res.ok, true);
    assert.equal(res.state.activeActivation?.chargeSucceeded, true);

    // Fight 1 with Golden Khanjar (CLEAVE 2: 2 swings against T2, single Melee Weapon locked)
    const khanjarAction = extractUnitCombatActions(res.state, ruleset, maProf.id, { mode: "melee" }).find(
      (a) => a.sourceId === "eq_goldenkhanjar"
    )!;
    assert.equal(khanjarAction.subAttackCount, 2, "Golden Khanjar must retain CLEAVE 2");

    // Swing 1/2
    const sw1 = startMultiStepCombatSubAttack({
      state: res.state,
      ruleset,
      attackerId: maProf.id,
      action: khanjarAction,
      targetUnitId: t2.id,
      subAttackIndex: 1,
      subAttackTotal: 2,
      manualActionDice: [6, 5],
      manualInjuryDice: [2, 2],
      autoDrainSteps: true,
    });
    assert.equal(sw1.ok, true);
    assert.equal(sw1.nextSubAttackRecommended, true);
    assert.equal(sw1.state.interruptStack?.length ?? 0, 0, "Redeploy waits until final CLEAVE swing finishes");

    // Swing 2/2 completes Fight 1 -> pushes temporal_assassin_redeploy frame!
    const sw2 = startMultiStepCombatSubAttack({
      state: sw1.state,
      ruleset,
      attackerId: maProf.id,
      action: khanjarAction,
      targetUnitId: t2.id,
      subAttackIndex: 2,
      subAttackTotal: 2,
      manualActionDice: [6, 5],
      manualInjuryDice: [2, 2],
      autoDrainSteps: true,
    });
    assert.equal(sw2.ok, true);
    const redepFrame = sw2.state.interruptStack?.[sw2.state.interruptStack.length - 1];
    assert.ok(redepFrame && redepFrame.payload?.rule === "temporal_assassin_redeploy");

    // Confirm redeploy within 1.0" of T1 -> emits void_blink_swap FX & locks Fight 2 strictly to Golden Khanjar vs T1
    const beforeBlink = sw2.state;
    const redepRes = applyMatchAction(
      beforeBlink,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: redepFrame.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 18.0, y: 16.2, z: 0, rot: 0 },
      },
      ruleset
    );
    assert.equal(redepRes.ok, true);
    const fxSpecs = translateMatchStateTransitionToFx({
      prev: beforeBlink,
      next: redepRes.state,
      ruleset,
    });
    assert.ok(
      fxSpecs.some((s) => s.kind === "void_blink_swap"),
      "Temporal Assassin Target-2 redeploy must emit void_blink_swap FX"
    );

    // Fight 2 weapon lock: Golden Khanjar enabled, Assassin's Dagger disabled!
    const f2Actions = extractUnitCombatActions(redepRes.state, ruleset, maProf.id, { mode: "melee" });
    assert.equal(f2Actions.find((a) => a.sourceId === "eq_goldenkhanjar")?.enabled, true);
    assert.equal(f2Actions.find((a) => a.sourceId === "eq_assassinsdagger")?.enabled, false);

    // Complete Fight 2 (2 CLEAVE swings vs T1) -> Fight permanently locked afterward!
    const f2s1 = startMultiStepCombatSubAttack({
      state: redepRes.state,
      ruleset,
      attackerId: maProf.id,
      action: f2Actions.find((a) => a.sourceId === "eq_goldenkhanjar")!,
      targetUnitId: t1.id,
      subAttackIndex: 1,
      subAttackTotal: 2,
      manualActionDice: [5, 5],
      manualInjuryDice: [2, 2],
      autoDrainSteps: true,
    });
    const f2s2 = startMultiStepCombatSubAttack({
      state: f2s1.state,
      ruleset,
      attackerId: maProf.id,
      action: f2Actions.find((a) => a.sourceId === "eq_goldenkhanjar")!,
      targetUnitId: t1.id,
      subAttackIndex: 2,
      subAttackTotal: 2,
      manualActionDice: [5, 5],
      manualInjuryDice: [2, 2],
      autoDrainSteps: true,
    });
    assert.equal(f2s2.state.activeActivation?.fightUsed, true);
    assert.equal(
      f2s2.state.activeActivation?.appliedTriggers.includes("temporal_assassin_completed"),
      true
    );

    // Failed Charge abort test
    const stFail = makeActivationState({
      southUnits: [{ code: "SA1", name: "Assassin", modelId: "md_sultanateassassin", equipmentIds: ["eq_goldenkhanjar"], x: 18.0, y: 10.0 }],
      northUnits: [
        { code: "E1", name: "Far 1", modelId: "md_heretictrooper", x: 18.0, y: 20.5 },
        { code: "E2", name: "Far 2", modelId: "md_heretictrooper", x: 22.0, y: 19.0 },
      ],
    });
    const saId = stFail.rosters.south.profiles[0].id;
    const e1Id = stFail.rosters.north.profiles[0].id;
    const e2Id = stFail.rosters.north.profiles[1].id;
    let rf = applyMatchAction(stFail, { type: "start_activation", side: "south", unitId: saId }, ruleset);
    rf = applyMatchAction(
      rf.state,
      { type: "declare_charge", side: "south", unitId: saId, targetUnitId: e1Id, temporalSecondTargetId: e2Id, manualBonusRoll: 1 },
      ruleset
    );
    assert.equal(rf.ok, true);
    rf = applyMatchAction(
      rf.state,
      { type: "move_unit", side: "south", unitId: saId, mode: "charge", x: 18.0, y: 19.0 },
      ruleset
    );
    assert.equal(rf.ok, true);
    assert.equal(rf.state.activeActivation?.chargeSucceeded, false);
    assert.equal(rf.state.activeActivation?.fightUsed, true);
    assert.equal(
      rf.state.activeActivation?.appliedTriggers.some((t) => t.startsWith("temporal_assassin_target2:")),
      false,
      "Failed Charge must cancel Temporal Assassin split"
    );
  });

  it("3. Time Slip (<=6\" Center-to-Center >1\" Enemy-Clear, Post-SCATTER / Pre-BLAST Dodge & Retreat Free Strike Immediate Halt)", () => {
    // 3A. Standard failed shot -> Time Slip validation (<=6" center-to-center, >1" from enemies)
    const st = makeActivationState({
      southFaction: "fc_hereticlegion",
      northFaction: IRON_SULTANATE_FACTION_IDS.alamut,
      southUnits: [
        { code: "HT1", name: "Heretic", modelId: "md_heretictrooper", equipmentIds: ["eq_boltactionrifle", "eq_grenades"], x: 18.0, y: 12.0 },
        { code: "HT2", name: "Screen", modelId: "md_heretictrooper", equipmentIds: ["eq_sword"], x: 15.0, y: 19.0 },
      ],
      northUnits: [
        { code: "SA1", name: "Assassin", modelId: "md_sultanateassassin", equipmentIds: ["eq_assassinsdagger"], x: 18.0, y: 19.0 },
      ],
    });
    const ht1 = st.rosters.south.profiles[0];
    const sa1 = st.rosters.north.profiles[0];
    const rifle = extractUnitCombatActions(st, ruleset, ht1.id, { mode: "shoot" }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const missRes = startMultiStepCombatSubAttack({
      state: st,
      ruleset,
      attackerId: ht1.id,
      action: rifle,
      targetUnitId: sa1.id,
      manualActionDice: [2, 2],
    });
    assert.equal(missRes.ok, true);
    const tsFrame = missRes.state.interruptStack?.[0];
    assert.ok(tsFrame && tsFrame.payload?.rule === "time_slip");

    // Reject spot > 6.0" center-to-center or <= 1.0" from enemy HT2
    assert.equal(
      validateTimeSlipDestination(missRes.state, ruleset, sa1.id, { x: 25.0, y: 19.0 }).ok,
      false,
      "Must reject >6.0\" center-to-center"
    );
    assert.equal(
      validateTimeSlipDestination(missRes.state, ruleset, sa1.id, { x: 16.2, y: 19.0 }).ok,
      false,
      "Must reject <=1.0\" from enemy HT2"
    );
    const okSlip = applyMatchAction(
      missRes.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: tsFrame.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 23.0, y: 19.0, z: 0, rot: 180 },
      },
      ruleset
    );
    assert.equal(okSlip.ok, true);
    assert.equal(okSlip.state.units[sa1.id].x, 23.0);

    // 3B. Post-SCATTER / Pre-BLAST Time Slip ordering (Sultanate p. 13)
    const stScat = makeActivationState({
      southFaction: "fc_hereticlegion",
      northFaction: IRON_SULTANATE_FACTION_IDS.alamut,
      southUnits: [
        { code: "AW1", name: "Artillery Witch", modelId: "md_artillerywitch", equipmentIds: [], x: 18.0, y: 10.0 },
      ],
      northUnits: [
        { code: "SA1", name: "Assassin", modelId: "md_sultanateassassin", equipmentIds: ["eq_assassinsdagger"], x: 18.0, y: 20.0 },
      ],
    });
    const aw1 = stScat.rosters.south.profiles[0];
    const saScat = stScat.rosters.north.profiles[0];
    const bomb = extractUnitCombatActions(stScat, ruleset, aw1.id, { mode: "shoot" })[0]!;
    // Roll 6 -> 1" scatter (fails 7+, scatters 1" so blast 3" would normally STILL hit SA1!)
    const s1 = startMultiStepCombatSubAttack({
      state: stScat,
      ruleset,
      attackerId: aw1.id,
      action: bomb,
      targetUnitId: saScat.id,
      manualActionDice: [3, 3],
    });
    assert.equal(s1.stage, "combat_scatter");
    // Resolve scatter landing 1" north of SA1 -> pauses on combat_post_scatter_time_slip BEFORE BLAST hits!
    const s2 = applyMatchAction(
      s1.state,
      { type: "resolve_combat_scatter", side: "north", angleDeg: 90 },
      ruleset
    );
    assert.equal(s2.ok, true);
    const tsScat = s2.state.interruptStack?.[0];
    assert.ok(tsScat && tsScat.payload?.contextKind === "combat_post_scatter_time_slip");
    // Assassin blinks 5.5" east out of the 3" blast radius -> 0 models hit!
    const s3 = applyMatchAction(
      s2.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: tsScat.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 23.5, y: 20.0, z: 0, rot: 180 },
      },
      ruleset
    );
    assert.equal(s3.ok, true);
    assert.equal(s3.state.units[saScat.id].x, 23.5);
    assert.equal(s3.state.combatLog?.[0]?.targets.length ?? 0, 0, "Time Slipping out of P_s blast avoids the hit!");

    // 3C. Retreat Free Strike miss -> Time Slip immediately ends Retreat & cancels remaining Free Strikes!
    const stRet = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.alamut,
      northFaction: "fc_hereticlegion",
      southUnits: [
        { code: "SA1", name: "Assassin", modelId: "md_sultanateassassin", equipmentIds: ["eq_sword"], x: 18.0, y: 18.0 },
      ],
      northUnits: [
        { code: "E1", name: "Enemy 1", modelId: "md_heretictrooper", equipmentIds: ["eq_sword"], x: 18.0, y: 19.3 },
        { code: "E2", name: "Enemy 2", modelId: "md_heretictrooper", equipmentIds: ["eq_sword"], x: 19.3, y: 18.0 },
      ],
    });
    const saR = stRet.rosters.south.profiles[0];
    let rr = applyMatchAction(stRet, { type: "start_activation", side: "south", unitId: saR.id }, ruleset);
    rr = applyMatchAction(
      rr.state,
      { type: "move_unit", side: "south", unitId: saR.id, mode: "retreat", x: 18.0, y: 13.0, awaitFreeStrikes: true },
      ruleset
    );
    assert.equal(rr.state.pendingReaction?.kind, "retreat_free_strike");
    // First striker misses -> Time Slip interrupt fires
    rr = applyMatchAction(
      rr.state,
      { type: "resolve_retreat_free_strike", side: "north", manualActionDice: [1, 2] },
      ruleset
    );
    assert.equal(rr.ok, true);
    const tsFs = rr.state.interruptStack?.[0];
    assert.ok(tsFs && tsFs.payload?.isRetreatFreeStrike === true);
    // Accept Time Slip to (13.0, 18.0) -> cancels 2nd striker, suppresses (18, 13), ends Retreat immediately!
    rr = applyMatchAction(
      rr.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: tsFs.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 13.0, y: 18.0, z: 0, rot: 0 },
      },
      ruleset
    );
    assert.equal(rr.ok, true);
    assert.equal(rr.state.pendingReaction ?? null, null, "Remaining Free Strikes canceled");
    assert.equal(rr.state.units[saR.id].x, 13.0);
    assert.equal(rr.state.units[saR.id].y, 18.0);
    assert.equal(rr.state.activeActivation?.moveActionClosed, true);
  });

  it("4. Bow of Alamut Temporal Slipstream (Blood-Placed & TOUGH Conversion vs OoA / Sacrificial Lamb Block) & Assassin's Dagger Slashing Attack", () => {
    // 4A. Bow of Alamut triggers on surviving Blood (including TOUGH OoA -> Down +1 Blood)
    const stBow = makeActivationState({
      southUnits: [
        { code: "MA1", name: "Master Assassin", modelId: "md_masterassassin", equipmentIds: ["eq_bowofalamut"], x: 10.0, y: 10.0 },
      ],
      northUnits: [
        { code: "HP1", name: "Tough Priest", modelId: "md_hereticpriest", equipmentIds: ["eq_sword"], x: 10.0, y: 28.0 },
        { code: "HT1", name: "Frail Trooper", modelId: "md_heretictrooper", equipmentIds: ["eq_sword"], x: 16.0, y: 28.0 },
      ],
    });
    const ma = stBow.rosters.south.profiles[0];
    const hp = stBow.rosters.north.profiles[0]; // TOUGH
    const ht = stBow.rosters.north.profiles[1]; // non-TOUGH
    assert.equal(unitHasBowOfAlamut(ma, catalog), true);
    const bowAct = extractUnitCombatActions(stBow, ruleset, ma.id, { mode: "shoot" }).find((a) => a.sourceId === "eq_bowofalamut")!;

    // TOUGH target takes 9+ Injury -> converted to Down + 1 Blood -> triggers Temporal Slipstream!
    const toughHit = startMultiStepCombatSubAttack({
      state: stBow,
      ruleset,
      attackerId: ma.id,
      action: bowAct,
      targetUnitId: hp.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [5, 5],
    });
    assert.equal(toughHit.ok, true);
    const slipFrame = toughHit.state.interruptStack?.[0];
    assert.ok(slipFrame && slipFrame.payload?.rule === "temporal_slipstream", "TOUGH OoA->Down +1 Blood must trigger Temporal Slipstream");

    // Non-TOUGH target dies Out of Action -> 0 Blood placed / OoA -> must NOT trigger Temporal Slipstream!
    const ooaHit = startMultiStepCombatSubAttack({
      state: stBow,
      ruleset,
      attackerId: ma.id,
      action: bowAct,
      targetUnitId: ht.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [6, 6],
    });
    assert.equal(ooaHit.ok, true);
    assert.equal(ooaHit.state.interruptStack?.length ?? 0, 0, "OoA kill must NOT trigger Temporal Slipstream");

    // Sacrificial Lamb absorbs sole Blood -> 0 net Blood placed -> must NOT trigger Temporal Slipstream!
    const stLamb = makeActivationState({
      southUnits: [
        { code: "MA1", name: "Master Assassin", modelId: "md_masterassassin", equipmentIds: ["eq_bowofalamut"], x: 10.0, y: 10.0 },
      ],
      northFaction: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      northUnits: [
        { code: "WP1", name: "War Prophet", modelId: "md_warprophet", equipmentIds: ["eq_sacrificiallamb"], x: 10.0, y: 24.0 },
      ],
    });
    const maL = stLamb.rosters.south.profiles[0];
    const wpL = stLamb.rosters.north.profiles[0];
    const bowL = extractUnitCombatActions(stLamb, ruleset, maL.id, { mode: "shoot" }).find((a) => a.sourceId === "eq_bowofalamut")!;
    const lambHit = startMultiStepCombatSubAttack({
      state: stLamb,
      ruleset,
      attackerId: maL.id,
      action: bowL,
      targetUnitId: wpL.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 2], // Minor Hit (+1 Blood) -> absorbed by Sacrificial Lamb (0 net Blood)!
    });
    assert.equal(lambHit.ok, true);
    assert.equal(lambHit.state.interruptStack?.length ?? 0, 0, "Sacrificial Lamb absorbing sole Blood must NOT trigger Temporal Slipstream");

    // 4B. Assassin's Dagger Slashing Attack -> unlocks Dash-retreat & suppresses ALL Free Strikes!
    const stDag = makeActivationState({
      southUnits: [
        { code: "SA1", name: "Assassin", modelId: "md_sultanateassassin", equipmentIds: ["eq_assassinsdagger"], x: 18.0, y: 18.0 },
      ],
      northUnits: [
        { code: "E1", name: "Enemy", modelId: "md_heretictrooper", equipmentIds: ["eq_sword"], x: 18.0, y: 19.3 },
      ],
    });
    const saD = stDag.rosters.south.profiles[0];
    const e1D = stDag.rosters.north.profiles[0];
    let rd = applyMatchAction(stDag, { type: "start_activation", side: "south", unitId: saD.id }, ruleset);
    const dagAct = extractUnitCombatActions(rd.state, ruleset, saD.id, { mode: "melee" }).find((a) => a.sourceId === "eq_assassinsdagger")!;
    const dagHit = startMultiStepCombatSubAttack({
      state: rd.state,
      ruleset,
      attackerId: saD.id,
      action: dagAct,
      targetUnitId: e1D.id,
      manualActionDice: [5, 4],
      manualInjuryDice: [2, 2], // Minor Hit +1 Blood
      autoDrainSteps: true,
    });
    assert.equal(dagHit.state.activeActivation?.appliedTriggers.includes("slashing_attack_active"), true);
    // Retreat Free Strikes completely suppressed!
    const fsCheck = collectEligibleRetreatFreeStrikes({
      state: dagHit.state,
      ruleset,
      retreatingUnitId: saD.id,
    });
    assert.equal(fsCheck.strikesQueue.length, 0);
    assert.match(fsCheck.exemptReason ?? "", /Slashing Attack/i);
    // Dash-retreat unlocked out of <=1.0" engagement!
    const dashEv = evaluateMove(dagHit.state, saD.id, {
      ruleset,
      intent: "dash",
      toPoseOverride: { x: 18.0, y: 14.0, z: 0 },
    });
    assert.equal(dashEv.dashEligible, true, "Slashing Attack must allow Dash-retreat");
    rd = applyMatchAction(dagHit.state, { type: "attempt_dash", side: "south", unitId: saD.id, manualActionDice: [4, 4] }, ruleset);
    assert.equal(rd.ok, true);
    rd = applyMatchAction(rd.state, { type: "move_unit", side: "south", unitId: saD.id, mode: "dash", x: 18.0, y: 14.0 }, ruleset);
    assert.equal(rd.ok, true, "Assassin's Dagger Dash-retreat must execute cleanly");
  });

  it("5. Hallucinogen Disguise, Secret Paths (Turn 1 Lock, Turn 2+ 4-Edge Arrival, All-Edges-Blocked Guard, Initiative/Morale/Replay/EoG) & Art of Assassination Uniqueness", () => {
    // 5A. Hallucinogen Disguise ignores LoS, Guard Dogs (16"), and Objective buffers at >= 8.0"
    const stHd = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.alamut,
      northFaction: "fc_newantioch_fv_theredbrigade",
      southUnits: [
        {
          code: "SA1",
          name: "Disguised Assassin",
          modelId: "md_sultanateassassin",
          upgradeIds: ["up_hallucinogendisguise"],
          x: 2.0,
          y: 2.0,
        },
      ],
      northUnits: [
        {
          code: "GD1",
          name: "Guard Dog",
          modelId: "md_trenchdogsoftheredbrigade",
          upgradeIds: ["ab_guarddog"],
          x: 18.0,
          y: 24.0,
        },
      ],
    });
    const saHd = stHd.rosters.south.profiles[0];
    delete stHd.units[saHd.id];
    // At (18, 14) -> 10.0" center-to-center (~8.7" rim-to-rim), in clear LoS and inside Guard Dog's 16" bubble!
    const hdEval = evaluateInfiltratorDeployment({
      state: stHd,
      ruleset,
      profile: saHd,
      x: 18.0,
      y: 14.0,
      infiltratorMode: "normal",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(hdEval.ok, true, `Hallucinogen Disguise must ignore LoS, Guard Dog & normal mode: ${hdEval.reason}`);
    const hdDiscs = collectInfiltratorExclusionDiscs(stHd, ruleset, saHd, { infiltratorMode: "special" });
    assert.equal(hdDiscs.every((d) => d.tone === "enemy_proximity" && d.auraInches === 8), true);
    const clamped = clampInfiltratorDeploymentCursor({
      state: stHd,
      ruleset,
      profile: saHd,
      cursorWorld: { x: 18.0, y: 18.0 },
      infiltratorMode: "normal",
    });
    assert.equal(clamped.clamped, true);

    // 5B. Art of Assassination uniqueness (max 1 per Assassin, no duplicates across warband)
    const dup1 = buildCustomBenchUnitProfile(ruleset, "art_t", "south", 0, {
      code: "MA1",
      name: "Master",
      modelId: "md_masterassassin",
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      equipmentIds: [],
      upgradeIds: ["up_secretpaths"],
      x: 2,
      y: 2,
    });
    const dup2 = buildCustomBenchUnitProfile(ruleset, "art_t", "south", 1, {
      code: "SA1",
      name: "Assassin",
      modelId: "md_sultanateassassin",
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      equipmentIds: [],
      upgradeIds: ["up_secretpaths"],
      x: 4,
      y: 2,
    });
    const rosterCheck = validateWarbandRoster({
      ruleset,
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      profiles: [dup1, dup2],
    });
    assert.equal(rosterCheck.valid, false, "Duplicate Art of Assassination across warband must fail validation");

    // 5C. Secret Paths lifecycle: Deployment Reserve -> Turn 1 Lock -> Initiative/Morale/Table-Wipe Parity -> Turn 2 4-Edge Arrival -> Replay/Clone -> EoG OoA
    const stSp = makeActivationState({
      southUnits: [
        { code: "SA1", name: "Secret Assassin", modelId: "md_sultanateassassin", upgradeIds: ["up_secretpaths"], x: 2, y: 2 },
        { code: "AZ1", name: "Azeb", modelId: "md_azeb", x: 6, y: 2 },
      ],
      northUnits: [
        { code: "HT1", name: "Heretic", modelId: "md_heretictrooper", x: 18, y: 18 },
      ],
      turn: 1,
    });
    const saSp = stSp.rosters.south.profiles[0];
    const azSp = stSp.rosters.south.profiles[1];
    delete stSp.units[saSp.id];
    stSp.scenarioState!.phase = "deployment";
    stSp.scenarioState!.deployment!.wave = "infiltrator";
    let rsp = applyMatchAction(
      stSp,
      { type: "toggle_secret_paths_reserve", side: "south", unitId: saSp.id, inReserve: true },
      ruleset
    );
    assert.equal(rsp.ok, true);
    assert.equal(rsp.state.offBoardReserves?.[saSp.id]?.minTurn, 2);

    // State normalize + replay clone + fuzzer fingerprint preserve offBoardReserves
    const normSp = validateAndNormalizeMatchState(rsp.state);
    assert.equal(normSp.ok, true);
    assert.equal(normSp.state?.offBoardReserves?.[saSp.id]?.minTurn, 2);
    const replayClone = shallowCloneReplayState(rsp.state);
    assert.equal(replayClone.offBoardReserves?.[saSp.id]?.minTurn, 2);
    assert.ok(buildProgressFingerprint(rsp.state).includes(`${saSp.id}:south:2`));

    // Initiative excludes off-board reserve; Morale counts it in Force denominator with 0 in Down+OoA!
    rsp.state.scenarioState!.phase = "activation";
    assert.equal(countStandingForInitiative(rsp.state, ruleset, "south").count, 1, "Off-board reserve excluded from Initiative");
    const mor = evaluateSideMoraleStatus(rsp.state, ruleset, "south");
    assert.equal(mor.effectiveTotal, 2, "Off-board reserve included in Morale total Force denominator");
    assert.equal(mor.downCount + mor.ooaCount, 0, "Off-board reserve adds 0 to Down+OoA numerator");

    // Premature table-wipe shielded while Secret Paths Assassin is in reserve!
    const wipeTest = structuredClone(rsp.state);
    wipeTest.units[azSp.id].flags.push("ooa");
    assert.equal(checkImmediateTableWipe(wipeTest, ruleset, CLAIM_NO_MANS_LAND_SCENARIO), false, "Secret Paths reserve shields side from false table-wipe");

    // Turn 1: cannot Activate!
    const t1Try = applyMatchAction(
      rsp.state,
      { type: "start_activation", side: "south", unitId: saSp.id },
      ruleset
    );
    assert.equal(t1Try.ok, false, "Secret Paths Assassin cannot Activate on Turn 1");

    // Turn 2: eligible to Activate -> 4-edge >8" rail arrival -> immediately starts Activation!
    const t2State = structuredClone(rsp.state);
    t2State.turn = 2;
    assert.equal(hasUnactivatedUnitsForSide(t2State, ruleset, "south"), true);
    let r2 = applyMatchAction(t2State, { type: "start_activation", side: "south", unitId: saSp.id }, ruleset);
    assert.equal(r2.ok, true);
    const arrFrame = r2.state.interruptStack?.[0];
    assert.ok(arrFrame && arrFrame.payload?.rule === "secret_paths_arrival");
    r2 = applyMatchAction(
      r2.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: arrFrame.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 0.7, y: 18.0, z: 0, rot: 0 }, // West edge >8" from enemy at (18,18)
      },
      ruleset
    );
    assert.equal(r2.ok, true);
    assert.equal(r2.state.offBoardReserves, undefined);
    assert.ok(r2.state.units[saSp.id], "Secret Paths Assassin spawned on West edge");
    assert.equal(r2.state.activeActivation?.unitId, saSp.id, "Activation immediately active after Secret Paths arrival");

    // Guard #1: All-edges-blocked Turn 2 -> offers "cannot_arrive_pass" without deadlocking Bot/Fuzzer!
    const blockedState = createBlankMatchState(ruleset, { width: 14, height: 14 });
    blockedState.turn = 2;
    blockedState.maxTurns = 4;
    blockedState.activeSide = "south";
    blockedState.rosters.south = {
      name: "South",
      faction: IRON_SULTANATE_FACTION_IDS.alamut,
      profiles: [saSp],
    };
    const blocker = buildCustomBenchUnitProfile(ruleset, "blk", "north", 0, {
      code: "BLK",
      name: "Blocker",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: [],
      x: 7,
      y: 7,
    });
    blockedState.rosters.north = { name: "North", faction: "fc_hereticlegion", profiles: [blocker] };
    blockedState.units[blocker.id] = { x: 7, y: 7, z: 0, rot: 180, markers: {}, flags: [] };
    blockedState.offBoardReserves = { [saSp.id]: { side: "south", minTurn: 2, label: "Secret Paths" } };
    blockedState.scenarioState = { ...t2State.scenarioState!, phase: "activation" };
    const railBlocked = computeReinforcementRailAnalysis(blockedState, ruleset, CLAIM_NO_MANS_LAND_SCENARIO, saSp, undefined, { allFourEdges: true });
    assert.equal(railBlocked.hasAnyLegalSpot, false, "All 4 edges within 8\" of center enemy on 14x14 board");
    let rb = applyMatchAction(blockedState, { type: "start_activation", side: "south", unitId: saSp.id }, ruleset);
    assert.equal(rb.ok, true);
    const botPass = chooseNextMatchAction(rb.state, "south", { ruleset });
    assert.equal(botPass.packet.type, "resolve_interrupt");
    rb = applyMatchAction(rb.state, botPass.packet, ruleset);
    assert.equal(rb.ok, true);
    assert.equal(rb.state.offBoardReserves?.[saSp.id]?.blockedTurn, 2);
    assert.equal(hasUnactivatedUnitsForSide(rb.state, ruleset, "south"), false, "Blocked reserve does not deadlock Turn 2");

    // End-of-Game conversion to OoA if still in reserve
    const eogConv = convertStowedUnitsToOoAOnMatchEnd(rb.state);
    assert.ok(eogConv.includes(saSp.id));
    assert.equal(rb.state.units[saSp.id]?.flags.includes("ooa"), true);
  });

  it("6. Sultanate FIRETEAM Grants (Killing Squad & Enslaved Mind), Wind Amulet, Elixir of Al-Khidr (ARTIFICIAL guard), Hashashin Leaf & Sapper Forward Positions", () => {
    // 6A. Killing Squad (Assassins of Alamut: 1 pair of any 2 non-Mercenary models at 0D, NO Concentrated Attack)
    const stKs = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.alamut,
      southUnits: [
        { code: "MA1", name: "Master", modelId: "md_masterassassin", x: 10, y: 10, fireteamId: "ft_1", fireteamKind: "killing_squad" },
        { code: "DV1", name: "Dervish", modelId: "md_dervish", x: 12, y: 10, fireteamId: "ft_1", fireteamKind: "killing_squad" },
      ],
      northUnits: [{ code: "HT1", name: "Heretic", modelId: "md_heretictrooper", x: 10, y: 18, markers: { blood: 3 } }],
    });
    const ksBudget = computeSideFireteamSlotBudget(stKs.rosters.south.profiles, catalog, IRON_SULTANATE_FACTION_IDS.alamut, stKs);
    assert.equal(ksBudget.killingSquadCap, 1);
    const ksVal = validateSideFireteamPairings(stKs.rosters.south.profiles, catalog, IRON_SULTANATE_FACTION_IDS.alamut, stKs);
    assert.equal(ksVal.valid, true);
    assert.equal(ksVal.pairs[0]?.kind, "killing_squad");
    assert.equal(ksVal.extraDucats, 0);
    // Concentrated Attack must stay FALSE for Iron Sultanate Killing Squad!
    const maId = stKs.rosters.south.profiles[0].id;
    const dvId = stKs.rosters.south.profiles[1].id;
    const htId = stKs.rosters.north.profiles[0].id;
    const jaStart = applyMatchAction(
      stKs,
      { type: "start_activation", side: "south", unitId: maId, jointPartnerUnitId: dvId },
      ruleset
    );
    assert.equal(jaStart.ok, true);
    jaStart.state.jointActivation!.hitsInflictedByUnitId[dvId] = [htId];
    assert.equal(
      canUnitUseConcentratedAttack({
        state: jaStart.state,
        catalog,
        attackerProfile: jaStart.state.rosters.south.profiles[0],
        targetId: htId,
        targetIsDown: false,
      }),
      false,
      "Killing Squad must NOT grant New Antioch Concentrated Attack"
    );

    // 6B. Enslaved Mind (House of Wisdom: Homunculus-locked pair)
    const stEm = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      southUnits: [
        { code: "HM1", name: "Homunculus", modelId: "md_homunculus", upgradeIds: ["up_alchemicalformulae_enslavedmind"], x: 10, y: 10 },
        { code: "AL1", name: "Alchemist", modelId: "md_jabireanalchemist", x: 12, y: 10 },
        { code: "AZ1", name: "Azeb", modelId: "md_azeb", x: 14, y: 10 },
      ],
      northUnits: [{ code: "HT1", name: "Heretic", modelId: "md_heretictrooper", x: 10, y: 20 }],
    });
    const [hm, al, az] = stEm.rosters.south.profiles;
    assert.equal(evaluatePairEligibility(hm, al, catalog, IRON_SULTANATE_FACTION_IDS.houseOfWisdom, stEm).kind, "enslaved_mind");
    assert.equal(evaluatePairEligibility(al, az, catalog, IRON_SULTANATE_FACTION_IDS.houseOfWisdom, stEm).eligible, false, "Partner can only pair with the Enslaved Mind Homunculus");

    // 6C. Wind Amulet (+3" M before first action, blocked after first action)
    const stWa = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.base,
      southUnits: [{ code: "AZ1", name: "Azeb", modelId: "md_azeb", equipmentIds: ["eq_windamulet"], x: 10, y: 10 }],
      northUnits: [{ code: "HT1", name: "Heretic", modelId: "md_heretictrooper", x: 10, y: 25 }],
    });
    const waId = stWa.rosters.south.profiles[0].id;
    let rwa = applyMatchAction(stWa, { type: "start_activation", side: "south", unitId: waId }, ruleset);
    assert.equal(evaluateMove(rwa.state, waId, { ruleset }).standardAllowanceInches, 6);
    rwa = applyMatchAction(rwa.state, { type: "use_wind_amulet", side: "south", unitId: waId }, ruleset);
    assert.equal(rwa.ok, true);
    assert.equal(evaluateMove(rwa.state, waId, { ruleset }).standardAllowanceInches, 9, "Wind Amulet adds +3\" Move immediately");

    // 6D. Elixir of Al-Khidr rejects ARTIFICIAL models & grants TOUGH to non-ARTIFICIAL; Hashashin Leaf grants STRONG
    const lionWithElixir = buildCustomBenchUnitProfile(ruleset, "elix", "south", 0, {
      code: "LJ1",
      name: "Lion",
      modelId: "md_lionsofjabir",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      equipmentIds: ["eq_elixirofalkhidr"],
      x: 5,
      y: 5,
    });
    const lionElixirStatus = resolveUnitToughStatus(null, catalog, IRON_SULTANATE_FACTION_IDS.houseOfWisdom, lionWithElixir);
    assert.equal(lionElixirStatus.status, "blocked", "ARTIFICIAL Lion cannot gain TOUGH from Elixir of Al-Khidr");
    assert.match(lionElixirStatus.blockerReason ?? "", /ARTIFICIAL/i);
    const alchWithElixir = buildCustomBenchUnitProfile(ruleset, "elix", "south", 1, {
      code: "AL1",
      name: "Alchemist",
      modelId: "md_jabireanalchemist",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      equipmentIds: ["eq_elixirofalkhidr"],
      x: 7,
      y: 5,
    });
    assert.equal(resolveUnitToughStatus(null, catalog, IRON_SULTANATE_FACTION_IDS.houseOfWisdom, alchWithElixir).status, "ready");
    const leafUnit = buildCustomBenchUnitProfile(ruleset, "leaf", "south", 2, {
      code: "AZ2",
      name: "Leaf Azeb",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      equipmentIds: ["eq_hashashinleaf"],
      x: 9,
      y: 5,
    });
    assert.equal(resolveEffectiveUnitKeywords(null, catalog, IRON_SULTANATE_FACTION_IDS.alamut, leafUnit).has("STRONG"), true);

    // 6E. Sultanate Sapper Forward Positions: requires touching >=0.5" terrain above ground (excludes sunken -2.0" trenches!)
    const stSap = makeActivationState({
      southFaction: IRON_SULTANATE_FACTION_IDS.base,
      southUnits: [{ code: "SP1", name: "Sapper", modelId: "md_sultanatesapper", x: 10, y: 3 }],
      northUnits: [{ code: "HT1", name: "Heretic", modelId: "md_heretictrooper", x: 18, y: 32 }],
    });
    const sap = stSap.rosters.south.profiles[0];
    delete stSap.units[sap.id];
    stSap.terrain = [
      makeProvingGroundCustomPiece({
        id: "trench_sunken",
        label: "Sunken Trench",
        presetId: "trench",
        floorZ: -2.0,
        blockingZ: 0,
        tags: ["trench"],
        points: makeProvingGroundRectPoints(6, 7, 12, 10),
      }),
      makeProvingGroundCustomPiece({
        id: "wall_tall",
        label: "Sandbag Wall",
        presetId: "low_wall",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "impassable"],
        points: makeProvingGroundRectPoints(20, 9.0, 24, 10.0),
      }),
    ];
    // Touching sunken trench floor must NOT satisfy >=0.5" physical terrain above ground!
    const badTrench = evaluateInfiltratorDeployment({
      state: stSap,
      ruleset,
      profile: sap,
      x: 9.0,
      y: 8.5,
      infiltratorMode: "special",
    });
    assert.equal(badTrench.ok, false, "Sunken -2.0\" trench must NOT count as >=0.5\" Forward Positions terrain");
    // Touching 1.0" Sandbag Wall within +6" of South DZ (y <= 12) IS legal!
    const goodWall = evaluateInfiltratorDeployment({
      state: stSap,
      ruleset,
      profile: sap,
      x: 22.0,
      y: 8.48,
      infiltratorMode: "special",
    });
    assert.equal(goodWall.ok, true, `Sapper touching >=0.5" wall within +6" of DZ must be legal: ${goodWall.reason}`);
  });

  it("7. 10th Proving Ground Bench (?bench=mechanics_v0_2: 14 Per-Step Dioramas / 5 Groups, 149 Total Steps, 7 Isolated Faction Benches) & 12-Warband Honesty Delta", () => {
    const allBenches = listProvingGroundBenches();
    const factionBenches = listFactionProvingGroundBenches();
    assert.equal(allBenches.length, 10);
    assert.equal(PROVING_GROUND_BENCHES.length, 10);
    assert.equal(factionBenches.length, 7);

    const totalSteps = allBenches.reduce((sum, b) => sum + b.tourSteps.length, 0);
    assert.equal(totalSteps, 149, "Total CI-validated tourSteps must be 113 + 14 + 8 + 14 = 149");

    const summary = formatProvingGroundBenchSummary(allBenches);
    assert.equal(summary.benchCount, 7);
    assert.equal(summary.groupCount, 38);
    assert.equal(summary.stepCount, 113);
    assert.equal(summary.mechanicsBenchCount, 1);
    assert.equal(summary.mechanicsStepCount, 14);

    const mechBench = getProvingGroundBench("mechanics_v0_2");
    assert.ok(mechBench, "mechanics_v0_2 must be registered");
    assert.equal(mechBench.benchCategory, "mechanics");
    assert.equal(mechBench.tourSteps.length, 14);
    assert.equal(countProvingGroundSubfactionGroups(mechBench.tourSteps), 5);

    // Build and validate EVERY ONE of the 14 per-step micro-dioramas
    for (const step of mechBench.tourSteps) {
      assert.equal(typeof step.buildStepState, "function", `${step.id} must provide buildStepState`);
      const snap = step.buildStepState!();
      validateBenchRosterLoadouts(snap, ruleset, step.id);
      assert.equal(snap.matchConfig?.provingGround, true);
      assert.equal(snap.matchConfig?.controllers?.south, "human");
      assert.equal(snap.matchConfig?.controllers?.north, "human");
      assert.ok(snap.units[step.actorId], `${step.id} actorId "${step.actorId}" must be deployed`);
      if (step.focusTargetId) {
        assert.ok(snap.units[step.focusTargetId], `${step.id} focusTargetId "${step.focusTargetId}" must be deployed`);
      }
    }

    // Honesty allowlist check + 12-warband campaign delta report
    for (const id of IRON_SULTANATE_SCRIPTED_IDS) {
      assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has(id), true);
    }
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_sultanategrandcannon"), false, "Stationary Grand Cannon stays parked for M8C.1");

    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (fs.existsSync(campDir)) {
      const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/.test(f)).sort();
      let totalNotices = 0;
      const perWarband: string[] = [];
      for (const f of files) {
        const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
        const parsed = parseTrenchCompanionWarband(raw, ruleset);
        assert.equal(parsed.ok, true);
        totalNotices += parsed.warband!.unscriptedNoticeCount;
        perWarband.push(`${f}:${parsed.warband!.unscriptedNoticeCount}`);
      }
      console.log(`[M8B.4 12-Warband Honesty Sweep] Total ⚠ v0.1 notices: ${totalNotices} (${perWarband.join(", ")})`);
      assert.ok(totalNotices >= 0);
    }
  });
});
