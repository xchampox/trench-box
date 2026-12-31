import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getAwaitingSide,
  initializeScenarioMatch,
} from "../src/engine/matchLoop";
import { createBlankMatchState } from "../src/engine/state";
import type { MatchState } from "../src/engine/types";
import {
  applyMatchAction,
  chooseNextMatchAction,
  chooseOptimalBloodSpend,
  COURT_SIN_FACTION_IDS,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  planFrontlineFirstSinDeductions,
  replayMatchActionLog,
  STARTER_WARBAND_PRESETS_V1_1,
  v1_0Ruleset,
  validateMatchActionPacketJson,
  validateUnitLoadout,
  validateWarbandRoster,
  type MatchActionPacket,
} from "../src/rulesets/v1_0";
import {
  computeDefaultMaxMatchPackets,
  extractReplayParitySnapshot,
  runHeadlessFuzzSuite,
} from "../src/rulesets/v1_0/matchFuzzer";

function makeActivationTestMatch(
  southPresetId: string,
  northPresetId: string,
  seed = 4242
): MatchState {
  const descriptor = getScenarioDescriptor("claim_no_mans_land");
  const south = instantiateStarterWarbandPreset(v1_0Ruleset, southPresetId, "south", { deterministicIds: true });
  const north = instantiateStarterWarbandPreset(v1_0Ruleset, northPresetId, "north", { deterministicIds: true });
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
    board: { width: 36, height: 36 },
    matchConfig: {
      scenarioId: descriptor.id,
      scenarioName: descriptor.name,
      seed,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
    },
    terrain: [
      {
        id: "obj_center_floor",
        label: "Objective Center Floor",
        presetId: "ruin",
        floorZ: 0,
        blockingZ: 0,
        tags: ["objective"],
        locked: true,
        points: [
          { x: 15, y: 15 },
          { x: 21, y: 15 },
          { x: 21, y: 21 },
          { x: 15, y: 21 },
        ],
        objectiveId: "obj_center",
        partRole: "floor",
      },
    ],
    deploymentZones: [
      {
        id: "dz_south",
        side: "south",
        label: "South DZ",
        points: [
          { x: 0, y: 0 },
          { x: 36, y: 0 },
          { x: 36, y: 6 },
          { x: 0, y: 6 },
        ],
      },
      {
        id: "dz_north",
        side: "north",
        label: "North DZ",
        points: [
          { x: 0, y: 30 },
          { x: 36, y: 30 },
          { x: 36, y: 36 },
          { x: 0, y: 36 },
        ],
      },
    ],
    scenarioMarkers: [
      {
        id: "obj_center",
        label: "Obj #1",
        kind: "objective",
        x: 18,
        y: 18,
        z: 0,
        controlledBy: "neutral",
      },
    ],
    southRoster: { name: south.name, faction: south.faction, profiles: south.profiles },
    northRoster: { name: north.name, faction: north.faction, profiles: north.profiles },
    startInTerrainReview: false,
  });

  state.scenarioState!.phase = "activation";
  state.activeSide = "south";
  return state;
}

describe("M3 Pass 6B-1 — Action Seam, Deterministic Tactical AI & 20-Match Headless Fuzzer", () => {
  it("1. preserves 100% Blank Boot invariant, validates all 4 starter presets, and enforces JSON-serializable action packets", () => {
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal(getAwaitingSide(blank, v1_0Ruleset), null);

    // All 4 starter presets remain 100% v1.1 legal at <= 800D / 6G
    assert.equal(STARTER_WARBAND_PRESETS_V1_1.length, 4);
    for (const preset of STARTER_WARBAND_PRESETS_V1_1) {
      const built = instantiateStarterWarbandPreset(v1_0Ruleset, preset.id, "south");
      const rep = validateWarbandRoster({
        ruleset: v1_0Ruleset,
        factionId: built.faction,
        profiles: built.profiles,
      });
      assert.equal(rep.valid, true, `${preset.id} violations: ${rep.rosterViolations.join(", ")}`);
      assert.ok(built.totalDucats <= 800, `${preset.id} ducats=${built.totalDucats}`);
      assert.ok(built.totalGlory <= 6, `${preset.id} glory=${built.totalGlory}`);
    }

    // Packet JSON validation accepts plain packets and rejects NaN / Map
    const validPkt: MatchActionPacket = { type: "lock_terrain", side: "south" };
    assert.equal(validateMatchActionPacketJson(validPkt).ok, true);
    const badNan = { type: "deploy_unit", side: "south", unitId: "u1", x: Number.NaN, y: 4 } as unknown as MatchActionPacket;
    assert.equal(validateMatchActionPacketJson(badNan).ok, false);
    const badMap = { type: "lock_terrain", side: "south", extra: new Map() } as unknown as MatchActionPacket;
    assert.equal(validateMatchActionPacketJson(badMap).ok, false);
  });

  it("2. chooses safe actions (Break Vessel / Shoot / Spell) BEFORE activation-ending Risky Dash", () => {
    const state = makeActivationTestMatch("court_sloth_800", "new_antioch_800", 1001);
    const sorcerer = state.rosters.south.profiles.find((p) => p.code === "SR")!;
    const yeoman = state.rosters.north.profiles.find((p) => p.code === "YM1")!;

    // Place Sorcerer with Chthonic Vessel (0 Sin) in LoS of enemy Yeoman, near Objective
    state.units[sorcerer.id] = { x: 18, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[yeoman.id] = { x: 18, y: 20, z: 0, rot: 180, markers: {}, flags: [] };

    const startRes = applyMatchAction(state, {
      type: "start_activation",
      side: "south",
      unitId: sorcerer.id,
    });
    assert.equal(startRes.ok, true);

    // First decision MUST be safe `break_vessel` (+2 Sin), never Risky Dash!
    const d1 = chooseNextMatchAction(startRes.state, "south");
    assert.equal(d1.packet.type, "break_vessel");
    assert.ok(d1.reason.length > 0);
    const r1 = applyMatchAction(startRes.state, d1.packet);
    assert.equal(r1.ok, true);
    assert.equal(r1.state.units[sorcerer.id].markers.sin, 2);

    // Next decision with 2 Sin & enemy in range: Cast Burning Inferno (or Move) — NOT Risky Dash!
    const d2 = chooseNextMatchAction(r1.state, "south");
    assert.notEqual(d2.packet.type, "attempt_dash");
    assert.ok(
      d2.packet.type === "declare_attack" || d2.packet.type === "move_unit",
      `Expected safe spell/attack or move before Dash, got ${d2.packet.type}`
    );

    // Now test a ranged Yeoman with enemy in clean LoS and near an Objective: Shoot BEFORE Dash!
    const state2 = makeActivationTestMatch("new_antioch_800", "heretic_legion_800", 1002);
    const sniper = state2.rosters.south.profiles.find((p) => p.code === "SP")!;
    const trooper = state2.rosters.north.profiles.find((p) => p.code === "HT1")!;
    state2.units[sniper.id] = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    state2.units[trooper.id] = { x: 18, y: 22, z: 0, rot: 180, markers: { blood: 2 }, flags: [] };
    const sr2 = applyMatchAction(state2, { type: "start_activation", side: "south", unitId: sniper.id });
    assert.equal(sr2.ok, true);
    const decShoot = chooseNextMatchAction(sr2.state, "south");
    assert.equal(decShoot.packet.type, "declare_attack", `Expected Sniper to Shoot before Dash, got ${decShoot.packet.type}`);
  });

  it("3. enforces exact 2D6 Blood Marker vs. Bloodbath breakpoint (3 Blood -> +3 INJURY DICE 80.6% vs Bloodbath 74.1%; 4+ Blood -> Bloodbath)", () => {
    // 0 effective Armour, non-TOUGH, target Down (Bloodbath cost = 3):
    // Exact 3 Blood -> +3 INJURY DICE (80.6% OoA) beats 3-Blood Bloodbath (74.1% OoA)!
    const at3 = chooseOptimalBloodSpend({
      ruleset: v1_0Ruleset,
      targetCurrentBlood: 3,
      baseInjuryDiceMod: 0,
      netFlatMod: 0,
      bloodbathAvailable: true,
      bloodbathCost: 3,
      isDeadly: false,
      targetIsGolem: false,
      targetHasUnspentTough: false,
    });
    assert.equal(at3.useBloodbath, false, "Exact 3 Blood vs 0 Armour should spend +3 INJURY DICE, not Bloodbath");
    assert.equal(at3.extraBloodDiceSpent, 3);
    assert.ok(at3.outOfActionProb > 0.80 && at3.outOfActionProb < 0.81);

    // 4 Blood -> Bloodbath (3) + +1D (1) = 89.4% OoA beats +4 INJURY DICE (86.4%)!
    const at4 = chooseOptimalBloodSpend({
      ruleset: v1_0Ruleset,
      targetCurrentBlood: 4,
      baseInjuryDiceMod: 0,
      netFlatMod: 0,
      bloodbathAvailable: true,
      bloodbathCost: 3,
      isDeadly: false,
      targetIsGolem: false,
      targetHasUnspentTough: false,
    });
    assert.equal(at4.useBloodbath, true, "4 Blood vs 0 Armour Down should trigger Bloodbath + 1D");
    assert.equal(at4.extraBloodDiceSpent, 1);
    assert.ok(at4.outOfActionProb > 0.89);

    // Heavy Armour (-2) with 3 Blood on Down target -> Bloodbath (3D6 - 2) beats +3 INJURY DICE (2D6kh2 - 2)!
    const vsHeavyArmour = chooseOptimalBloodSpend({
      ruleset: v1_0Ruleset,
      targetCurrentBlood: 3,
      baseInjuryDiceMod: 0,
      netFlatMod: -2,
      bloodbathAvailable: true,
      bloodbathCost: 3,
      isDeadly: false,
      targetIsGolem: false,
      targetHasUnspentTough: false,
    });
    assert.equal(vsHeavyArmour.useBloodbath, true, "Against -2 Armour, 3-Blood Bloodbath beats +3D");

    // End-to-end check through chooseNextMatchAction: attacker vs Down 0-Armour Yeoman w/ 3 Blood picks +3D, w/ 4 Blood picks Bloodbath
    const s3 = makeActivationTestMatch("new_antioch_800", "new_antioch_800", 2026);
    const shooter = s3.rosters.south.profiles.find((p) => p.code === "YM1")!;
    const victim = s3.rosters.north.profiles.find((p) => p.code === "YM1")!;
    s3.units[shooter.id] = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    s3.units[victim.id] = { x: 18, y: 18, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down"] };
    const started3 = applyMatchAction(s3, { type: "start_activation", side: "south", unitId: shooter.id });
    assert.equal(started3.ok, true);
    const pick3 = chooseNextMatchAction(started3.state, "south");
    assert.equal(pick3.packet.type, "declare_attack");
    assert.equal(Boolean(pick3.packet.toggles?.useBloodbath), false);
    assert.equal(pick3.packet.toggles?.extraBloodDiceSpent, 3);

    started3.state.units[victim.id].markers.blood = 4;
    const pick4 = chooseNextMatchAction(started3.state, "south");
    assert.equal(pick4.packet.type, "declare_attack");
    assert.equal(pick4.packet.toggles?.useBloodbath, true);
    assert.equal(pick4.packet.toggles?.extraBloodDiceSpent, 1);
  });

  it("4. prioritizes Objective capture over wandering and routes Perversion of God's Laws to the OPPONENT awaitingSide", () => {
    // 4a. Objective capture move
    const state = makeActivationTestMatch("new_antioch_800", "heretic_legion_800", 3001);
    const yeoman = state.rosters.south.profiles.find((p) => p.code === "YM1")!;
    const farEnemy = state.rosters.north.profiles.find((p) => p.code === "HT1")!;
    state.units[yeoman.id] = { x: 18, y: 13.5, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[farEnemy.id] = { x: 34, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    const started = applyMatchAction(state, { type: "start_activation", side: "south", unitId: yeoman.id });
    assert.equal(started.ok, true);

    const dec = chooseNextMatchAction(started.state, "south");
    assert.equal(dec.packet.type, "move_unit");
    const moved = applyMatchAction(started.state, dec.packet);
    assert.equal(moved.ok, true);
    const uAfter = moved.state.units[yeoman.id];
    assert.ok(
      uAfter.x >= 15 && uAfter.x <= 21 && uAfter.y >= 15 && uAfter.y <= 21,
      `Expected Yeoman to capture central Objective (15..21, 15..21), landed at (${uAfter.x}, ${uAfter.y})`
    );

    // 4b. Perversion of God's Laws routes awaitingSide to OPPONENT (attacker), NEVER the defending Court player!
    const pState = makeActivationTestMatch("new_antioch_800", "court_sloth_800", 3002);
    const shooter = pState.rosters.south.profiles.find((p) => p.code === "SP")!;
    const demonicTarget = pState.rosters.north.profiles.find((p) => p.code === "YF")!;
    pState.units[shooter.id] = { x: 18, y: 12, z: 0, rot: 0, markers: { blessing: 3 }, flags: [] };
    pState.units[demonicTarget.id] = { x: 18, y: 20, z: 0, rot: 180, markers: { sin: 3 }, flags: [] };

    // Find a deterministic seed where the Sniper hits and places >=1 Blood without instant OoA so Perversion pauses
    let sawPerversion = false;
    for (let seedOffset = 0; seedOffset < 25; seedOffset++) {
      const trial = structuredClone(pState);
      trial.matchConfig!.seed = 9000 + seedOffset;
      const st = applyMatchAction(trial, { type: "start_activation", side: "south", unitId: shooter.id });
      assert.equal(st.ok, true);
      const atk = applyMatchAction(st.state, {
        type: "declare_attack",
        side: "south",
        unitId: shooter.id,
        actionKey: "shoot:eq_sniperrifle#0_0",
        targetUnitId: demonicTarget.id,
        toggles: { attackerBlessingSpent: 2 },
      });
      assert.equal(atk.ok, true);
      if (atk.state.pendingReaction?.kind === "perversion_sin_strip") {
        sawPerversion = true;
        // CRITICAL RAW CHECK: awaitingSide MUST be "south" (the OPPONENT of north's DEMONIC unit)!
        assert.equal(atk.awaitingSide, "south");
        assert.equal(getAwaitingSide(atk.state, v1_0Ruleset), "south");

        // Reject if defending Court ("north") attempts to answer Perversion!
        const illegalDef = applyMatchAction(atk.state, {
          type: "resolve_reaction",
          side: "north",
          reactionId: atk.state.pendingReaction.id,
          kind: "perversion_sin_strip",
          sinToStrip: 1,
        });
        assert.equal(illegalDef.ok, false);

        // AI acting for OPPONENT ("south") strips Sin from the Court unit!
        const aiResp = chooseNextMatchAction(atk.state, "south");
        assert.equal(aiResp.packet.type, "resolve_reaction");
        assert.equal(aiResp.packet.side, "south");
        assert.ok((aiResp.packet.sinToStrip ?? 0) >= 1);
        const done = applyMatchAction(atk.state, aiResp.packet);
        assert.equal(done.ok, true);
        assert.equal(done.state.pendingReaction, null);
        assert.ok((done.state.units[demonicTarget.id].markers.sin ?? 0) < 3);
        break;
      }
    }
    assert.equal(sawPerversion, true, "Expected Perversion of God's Laws interrupt to trigger on DEMONIC unit with Sin");
  });

  it("5. enforces Sloth Taedium Operandi ban on Dash, Pride Goetic-holder Sin ban, and Field Shrine target sanity", () => {
    // 5a. Sloth Taedium Operandi: never used on Dash; allowed on normal Shoot
    const sSloth = makeActivationTestMatch("court_sloth_800", "new_antioch_800", 5001);
    const hk = sSloth.rosters.south.profiles.find((p) => p.code === "HK")!;
    const farEnemy = sSloth.rosters.north.profiles.find((p) => p.code === "YM1")!;
    sSloth.units[hk.id] = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    sSloth.units[farEnemy.id] = { x: 35, y: 35, z: 0, rot: 180, markers: {}, flags: [] };
    const stSloth = applyMatchAction(sSloth, { type: "start_activation", side: "south", unitId: hk.id });
    assert.equal(stSloth.ok, true);
    // Walk through activation and assert Taedium is NEVER armed right before Dash
    let cur = stSloth.state;
    for (let i = 0; i < 6 && cur.activeActivation && cur.scenarioState?.phase !== "game_over"; i++) {
      const dec = chooseNextMatchAction(cur, "south");
      if (dec.packet.type === "attempt_dash") {
        assert.equal(cur.activeActivation.taediumRiskyPending, false, "Taedium Operandi must NEVER be active on Dash!");
      }
      const res = applyMatchAction(cur, dec.packet);
      assert.equal(res.ok, true);
      cur = res.state;
    }

    // 5b. Pride Goetic spellcasting: NEVER spends Sin from other friendly Goetic-Power holders
    const sPride = makeActivationTestMatch("court_pride_800", "new_antioch_800", 5002);
    const sorcerer = sPride.rosters.south.profiles.find((p) => p.code === "SR")!;
    const praetor = sPride.rosters.south.profiles.find((p) => p.code === "PR")!; // Has Goetic Powers!
    const enemy = sPride.rosters.north.profiles.find((p) => p.code === "YM1")!;
    sPride.units[sorcerer.id] = { x: 14, y: 10, z: 0, rot: 0, markers: { sin: 1 }, flags: [] };
    // Praetor is closer to enemy (frontline!) with 6 Sin, but has Goetic Powers so Pride Sorcerer MUST NOT touch Praetor's Sin!
    sPride.units[praetor.id] = { x: 18, y: 18, z: 0, rot: 0, markers: { sin: 6 }, flags: [] };
    sPride.units[enemy.id] = { x: 18, y: 24, z: 0, rot: 180, markers: {}, flags: [] };

    const pridePlan2 = planFrontlineFirstSinDeductions(sPride, v1_0Ruleset, "south", sorcerer.id, 2);
    assert.equal(pridePlan2.canAfford, false, "Pride caster cannot spend Sin from another Goetic-Power holder");
    const pridePlan1 = planFrontlineFirstSinDeductions(sPride, v1_0Ruleset, "south", sorcerer.id, 1);
    assert.equal(pridePlan1.canAfford, true);
    assert.deepEqual(pridePlan1.deductions, [{ unitId: sorcerer.id, amount: 1 }]);

    // 5c. Field Shrine sanity: prioritize live enemy unit over enemy Field Shrine
    const sShrine = makeActivationTestMatch("heretic_legion_800", "new_antioch_800", 5003);
    const ahi = sShrine.rosters.south.profiles.find((p) => p.code === "AHI")!;
    const enemyLt = sShrine.rosters.north.profiles.find((p) => p.code === "LT")!;
    sShrine.units[ahi.id] = { x: 18, y: 8, z: 0, rot: 0, markers: {}, flags: [] };
    sShrine.units[enemyLt.id] = { x: 18, y: 18, z: 0, rot: 180, markers: {}, flags: [] };
    sShrine.terrain.push({
      id: "enemy_shrine_1",
      label: "North Field Shrine",
      presetId: "landmark",
      floorZ: 1,
      blockingZ: 1,
      tags: ["impassable", "blocking", "cover", "field_shrine", "owner_north", "targetable_terrain"],
      locked: true,
      points: [
        { x: 12, y: 15 },
        { x: 13.5, y: 15 },
        { x: 13.5, y: 16.5 },
        { x: 12, y: 16.5 },
      ],
      partRole: "landmark",
    });
    const stSh = applyMatchAction(sShrine, { type: "start_activation", side: "south", unitId: ahi.id });
    assert.equal(stSh.ok, true);
    const shDec = chooseNextMatchAction(stSh.state, "south");
    assert.equal(shDec.packet.type, "declare_attack");
    assert.equal(shDec.packet.targetUnitId, enemyLt.id, "Bot should shoot live Lieutenant instead of enemy Field Shrine");
    assert.equal(shDec.packet.shrineTerrainId ?? null, null);
  });

  it("6. enforces Morphean Mind awaitingSide handoff & enemy lock, plus <=250ms single AI decision latency", () => {
    const state = makeActivationTestMatch("court_sloth_800", "new_antioch_800", 6001);
    const sUnits = state.rosters.south.profiles;
    const nUnits = state.rosters.north.profiles;
    state.units[sUnits[0].id] = { x: 10, y: 4, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[sUnits[1].id] = { x: 14, y: 4, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[nUnits[0].id] = { x: 10, y: 32, z: 0, rot: 180, markers: {}, flags: [] };
    state.units[nUnits[1].id] = { x: 14, y: 32, z: 0, rot: 180, markers: {}, flags: [] };
    state.units[nUnits[2].id] = { x: 18, y: 32, z: 0, rot: 180, markers: {}, flags: [] };

    state.scenarioState!.phase = "initiative";
    state.scenarioState!.initiative = {
      turn: 1,
      standingCounts: { south: 2, north: 3 },
      tieBreakRoll: null,
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: true,
      morpheanMindDecided: false,
      morpheanMindGivenBySide: null,
      morpheanMindLockedUnitId: null,
      pendingStartOfTurnTasks: [],
      decisionMade: false,
      firstActivationSide: null,
    };

    assert.equal(getAwaitingSide(state, v1_0Ruleset), "south");
    const t0 = performance.now();
    const d1 = chooseNextMatchAction(state, "south");
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs <= 250, `Single AI decision exceeded 250ms ceiling (${elapsedMs.toFixed(1)}ms)`);
    assert.equal(d1.packet.type, "morphean_mind_decision");
    assert.equal(d1.packet.giveInitiative, true);
    const lockedId = d1.packet.lockedEnemyUnitId!;
    assert.ok(lockedId);

    const r1 = applyMatchAction(state, d1.packet);
    assert.equal(r1.ok, true);
    // awaitingSide MUST flip to opponent ("north") now that Sloth handed Initiative over!
    assert.equal(r1.awaitingSide, "north");
    assert.equal(getAwaitingSide(r1.state, v1_0Ruleset), "north");

    // North chooses to go first
    const r2 = applyMatchAction(r1.state, { type: "choose_first_activation", side: "north", firstSide: "north" });
    assert.equal(r2.ok, true);
    assert.equal(r2.awaitingSide, "north");

    // Attempting to activate the Morphean-Mind-locked enemy model first MUST be rejected!
    const badStart = applyMatchAction(r2.state, { type: "start_activation", side: "north", unitId: lockedId });
    assert.equal(badStart.ok, false);
  });

  it("7. passes the 20-match headless referee fuzzer across all 4 presets & 3 archetypes with byte-identical JSON replay parity on 4+ distinct matchups", () => {
    const report = runHeadlessFuzzSuite(20, {
      verifyReplayIndices: [0, 1, 2, 3, 5, 10],
      baseSeed: 701,
    });

    const failures = report.results.filter((r) => !r.ok);
    assert.equal(
      report.failedMatches,
      0,
      `Fuzzer failures:\n${failures.map((f) => f.failureReason).join("\n---\n")}`
    );
    assert.equal(report.passedMatches, 20);
    assert.ok(report.replayVerifiedCount >= 6, `Expected >=6 verified replays, got ${report.replayVerifiedCount}`);

    // Verify all 4 starter presets and all 3 map archetypes were covered
    const seenPresets = new Set<string>();
    const seenArchetypes = new Set<string>();
    const replayMatchups = new Set<string>();
    for (const r of report.results) {
      seenPresets.add(r.config.southPresetId);
      seenPresets.add(r.config.northPresetId);
      seenArchetypes.add(r.config.archetype);
      assert.ok(r.maxPacketsInSingleActivation <= 16);
      const matchTotalUnits =
        r.initialBundle.southRoster.profiles.length +
        r.initialBundle.northRoster.profiles.length;
      const matchPacketCap = computeDefaultMaxMatchPackets(matchTotalUnits);
      assert.ok(
        r.totalPackets <= matchPacketCap,
        `Match exceeded dynamic packet cap ${matchPacketCap} for ${matchTotalUnits} units (took ${r.totalPackets})`
      );
      assert.equal(r.finalPhase, "game_over");
      assert.ok(r.winnerSide === "south" || r.winnerSide === "north" || r.winnerSide === "draw");
      if (r.replayParityVerified) {
        replayMatchups.add(`${r.config.southPresetId}_vs_${r.config.northPresetId}`);
      }
    }
    assert.equal(seenPresets.size, 4, "All 4 starter presets must be covered");
    assert.equal(seenArchetypes.size, 3, "All 3 map archetypes must be covered");
    assert.ok(replayMatchups.size >= 4, `Expected >=4 distinct faction matchups replay-verified, got ${replayMatchups.size}`);

    // Explicit manual JSON round-trip replay check on match 0
    const m0 = report.results[0];
    const parsedLog = JSON.parse(JSON.stringify(m0.actionLog)) as MatchActionPacket[];
    const replayed = replayMatchActionLog(m0.initialBundle.initialState, parsedLog);
    assert.equal(
      JSON.stringify(extractReplayParitySnapshot(replayed)),
      JSON.stringify(extractReplayParitySnapshot(m0.finalState))
    );

    // Concurrency-safe headless ceiling (tolerates --test-concurrency=4 & 2-vCPU CI load)
    assert.ok(
      report.totalDurationMs <= 240000,
      `20-match headless fuzzer exceeded 240000ms ceiling (took ${report.totalDurationMs.toFixed(1)}ms)`
    );
  });

  it("8. enforces exact 800D / 6G authentic v1.1 Starter Warbands and Sloth/Pride loadout stipulations", () => {
    for (const preset of STARTER_WARBAND_PRESETS_V1_1) {
      const built = instantiateStarterWarbandPreset(v1_0Ruleset, preset.id, "south", { deterministicIds: true });
      const rep = validateWarbandRoster({
        ruleset: v1_0Ruleset,
        factionId: built.faction,
        profiles: built.profiles,
      });
      assert.equal(rep.valid, true, `${preset.id} violations: ${rep.rosterViolations.join("; ")}`);
      assert.equal(built.totalDucats, 800, `${preset.id} must spend exact 800D (got ${built.totalDucats}D)`);
      assert.equal(built.totalGlory, 6, `${preset.id} must spend exact 6G (got ${built.totalGlory}G)`);

      // Zero Wretched carrying Shovels across all presets
      for (const p of built.profiles) {
        if (p.modelId === "md_wretched" || p.modelId === "md_wretchedheretic") {
          assert.equal(
            (p.loadout?.equipment ?? []).some((e) => e.id === "eq_shovel"),
            false,
            `${preset.id} Wretched [${p.code}] must not carry a Shovel`
          );
        }
      }
    }

    // Sloth specifics: 8 models (6 DEMONIC + 2 Wretched), Reinforced Armour Hunter (5G / 60D), unarmoured Ophidian + Muzzle Sniper Yoke Fiend
    const sloth = instantiateStarterWarbandPreset(v1_0Ruleset, "court_sloth_800", "south", { deterministicIds: true });
    assert.equal(sloth.profiles.length, 8);
    const slothDemonic = sloth.profiles.filter((p) => p.keywords.includes("DEMONIC"));
    const slothWretched = sloth.profiles.filter((p) => p.modelId === "md_wretched");
    assert.equal(slothDemonic.length, 6);
    assert.equal(slothWretched.length, 2);

    const hunter = sloth.profiles.find((p) => p.modelId === "md_hunterofthelefthandpath")!;
    assert.equal(hunter.glory, 5);
    assert.equal(hunter.ducats, 60);
    assert.ok(hunter.loadout?.equipment.some((e) => e.id === "eq_reinforcedarmour"));

    const sniperFiend = sloth.profiles.find(
      (p) =>
        p.modelId === "md_yokefiend" &&
        p.loadout?.equipment.some((e) => e.id === "eq_ophidianrifle")
    )!;
    assert.ok(sniperFiend, "Sloth must field an Ophidian Rifle Yoke Fiend");
    assert.ok(sniperFiend.loadout?.equipment.some((e) => e.id === "eq_restrainingmuzzle"));
    assert.equal(sniperFiend.armour, 0, "Sloth Sniper Yoke Fiend must be unarmoured");

    // Validator stipulations: Sloth permits Ophidian on Yoke Fiend (<=30D), rejects >30D & >1 ranged; Pride rejects Ophidian on Yoke Fiend (ELITE only)
    const slothYokeHighCost = validateUnitLoadout({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: COURT_SIN_FACTION_IDS.sloth,
      profile: sniperFiend,
      equipmentList: [{ id: "eq_serpentassaultgun", name: "Serpent Assault Gun", count: 1 }],
    });
    assert.equal(slothYokeHighCost.valid, false, "Yoke Fiend cannot equip >30D Ranged Weapon");

    const slothYokeTwoRanged = validateUnitLoadout({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: COURT_SIN_FACTION_IDS.sloth,
      profile: sniperFiend,
      equipmentList: [{ id: "eq_pistol", name: "Pistol", count: 2 }],
    });
    assert.equal(slothYokeTwoRanged.valid, false, "Yoke Fiend cannot equip >1 Ranged Weapon");

    const prideYokeOphidian = validateUnitLoadout({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: COURT_SIN_FACTION_IDS.pride,
      profile: { ...sniperFiend, factionId: COURT_SIN_FACTION_IDS.pride },
      equipmentList: [{ id: "eq_ophidianrifle", name: "Ophidian Rifle", count: 1 }],
    });
    assert.equal(prideYokeOphidian.valid, false, "Non-Sloth Yoke Fiend cannot equip ELITE-only Ophidian Rifle");

    // Sloth HEAVY -> CUMBERSOME blocks Malebranche + Knife on STRONG Praetor, while non-HEAVY Hellblade + Knife is legal on STRONG Hell Knight
    const slothPraetor = sloth.profiles.find((p) => p.modelId === "md_praetor")!;
    const slothMalebrancheOffhand = validateUnitLoadout({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: COURT_SIN_FACTION_IDS.sloth,
      profile: slothPraetor,
      equipmentList: [
        { id: "eq_malebranchesword", name: "Malebranche Sword", count: 1 },
        { id: "eq_trenchknife", name: "Trench Knife", count: 1 },
      ],
    });
    assert.equal(slothMalebrancheOffhand.valid, false, "Sloth Malebranche Sword gains CUMBERSOME (2H even with STRONG)");

    // Pride specifics: mandatory 10D HELD Troop Flag + non-Goetic DEMONIC Sin batteries + DEMONIC > Wretched
    const pride = instantiateStarterWarbandPreset(v1_0Ruleset, "court_pride_800", "south", { deterministicIds: true });
    const prideDemonic = pride.profiles.filter((p) => p.keywords.includes("DEMONIC"));
    const prideWretched = pride.profiles.filter((p) => p.modelId === "md_wretched");
    assert.ok(prideDemonic.length > prideWretched.length, "Pride must have DEMONIC > Wretched");
    const prideNonGoeticDemonic = prideDemonic.filter((p) => (p.loadout?.upgrades ?? []).length === 0);
    assert.ok(prideNonGoeticDemonic.length >= 2, "Pride must field non-Goetic DEMONIC Sin batteries for Non Pavebo");

    // New Antioch specifics: explicit FIRETEAM pairs (FT1 + FT2) & zero unscripted Binoculars
    const na = instantiateStarterWarbandPreset(v1_0Ruleset, "new_antioch_800", "south", { deterministicIds: true });
    const fireteamMembers = na.profiles.filter((p) => p.keywords.includes("FIRETEAM"));
    assert.equal(fireteamMembers.length, 4, "New Antioch starter preset must field 2 explicit FIRETEAM pairs (FT1 & FT2)");
    assert.equal(
      na.profiles.some((p) => (p.loadout?.equipment ?? []).some((e) => e.id === "eq_binoculars")),
      false,
      "New Antioch must not equip unscripted Binoculars"
    );
  });
});
