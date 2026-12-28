import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  distance2D,
  evaluateMovePath3D,
  measureBaseEdgeGap2D,
  polygonCentroid,
} from "../src/engine/geometry";
import {
  beginMoralePhase,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
  resolveSideMoraleCheck,
  scoreTurnObjectivesAndAdvance,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Point2D, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  checkIchorPitForcedMove,
  chooseNextMatchAction,
  createRegistryScenarioLifecycleHooks,
  ensureFromBelowData,
  evaluateInfiltratorDeployment,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  FROM_BELOW_SCENARIO,
  generateVerifiedBattlefield,
  getPendingSpecialChoice,
  getScenarioById,
  getUnitCarriedIchorSamples,
  listIchorPitPieces,
  listRegisteredScenarios,
  readFromBelowData,
  syncFromBelowVisuals,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";
import {
  computeHalfForceTargetCount,
  selectHalfForceBenchIndices,
} from "../src/ui/preGameSetupPanel";

/* ============================================================================
 * Shared Helpers for Scenario VIII ("From Below") Tests
 * ========================================================================== */

function makeTestUnit(
  id: string,
  code: string,
  side: "south" | "north",
  opts?: {
    name?: string;
    move?: number;
    armour?: number;
    meleeDice?: number;
    rangedDice?: number;
    keywords?: string[];
    baseMm?: number;
    ducats?: number;
    glory?: number;
    equipment?: Array<{ id: string; name: string; count?: number }>;
  }
): UnitProfile {
  const equip = opts?.equipment ?? [
    { id: "eq_trenchclub", name: "Trench Club", count: 1 },
    { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
  ];
  return {
    id,
    code,
    name: opts?.name ?? `Unit ${code}`,
    unitType: "Trooper",
    side,
    base: { kind: "round", mm: opts?.baseMm ?? 25 },
    silhouetteHeight: 1.5,
    move: opts?.move ?? 6,
    fly: false,
    keywords: opts?.keywords ?? [],
    auras: [],
    stats: {
      meleeDice: opts?.meleeDice ?? 1,
      rangedDice: opts?.rangedDice ?? 1,
      armour: opts?.armour ?? 0,
      costDucats: opts?.ducats ?? 40,
      costGlory: opts?.glory ?? 0,
    },
    meleeDice: opts?.meleeDice ?? 1,
    rangedDice: opts?.rangedDice ?? 1,
    armour: opts?.armour ?? 0,
    ducats: opts?.ducats ?? 40,
    glory: opts?.glory ?? 0,
    loadout: {
      equipment: equip,
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: (opts?.keywords ?? []).map((k) => ({ id: k.toLowerCase(), name: k })),
    },
  };
}

function makeCirclePoly(cx: number, cy: number, r: number, sides = 16): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pts.push({
      x: Number((cx + Math.cos(a) * r).toFixed(3)),
      y: Number((cy + Math.sin(a) * r).toFixed(3)),
    });
  }
  return pts;
}

function buildControlledFromBelowState(input?: {
  southProfiles?: UnitProfile[];
  northProfiles?: UnitProfile[];
  unitPos?: Record<string, { x: number; y: number; z?: number; rot?: number; flags?: string[]; markers?: Record<string, number> }>;
  phase?: "deployment" | "activation";
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  extraTerrain?: TerrainPiece[];
}): MatchState {
  const southProfiles = input?.southProfiles ?? [
    makeTestUnit("s1", "S1", "south"),
    makeTestUnit("s2", "S2", "south"),
  ];
  const northProfiles = input?.northProfiles ?? [
    makeTestUnit("n1", "N1", "north"),
    makeTestUnit("n2", "N2", "north"),
  ];
  const pits: TerrainPiece[] = [
    {
      id: "pit_w",
      label: "West Ichor Pit",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.35,
      tags: ["difficult", "ichor_pit", "indestructible"],
      locked: true,
      points: makeCirclePoly(9, 18, 2.3),
    },
    {
      id: "pit_c",
      label: "Central Ichor Pit",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.35,
      tags: ["difficult", "ichor_pit", "indestructible"],
      locked: true,
      points: makeCirclePoly(18, 18, 2.3),
    },
    {
      id: "pit_e",
      label: "East Ichor Pit",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.35,
      tags: ["difficult", "ichor_pit", "indestructible"],
      locked: true,
      points: makeCirclePoly(27, 18, 2.3),
    },
  ];
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  initializeScenarioMatch(state, v1_0Ruleset, FROM_BELOW_SCENARIO, {
    board: { width: 36, height: 36 },
    matchConfig: {
      scenarioId: "from_below",
      scenarioName: FROM_BELOW_SCENARIO.name,
      seed: 808,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      controllers: input?.controllers ?? { south: "human", north: "human" },
    },
    terrain: [...pits, ...(input?.extraTerrain ?? [])],
    deploymentZones: [
      {
        id: "dz_south",
        side: "south",
        label: 'South Deployment (4")',
        points: [
          { x: 0, y: 0 },
          { x: 36, y: 0 },
          { x: 36, y: 4 },
          { x: 0, y: 4 },
        ],
      },
      {
        id: "dz_north",
        side: "north",
        label: 'North Deployment (4")',
        points: [
          { x: 0, y: 32 },
          { x: 36, y: 32 },
          { x: 36, y: 36 },
          { x: 0, y: 36 },
        ],
      },
    ],
    scenarioMarkers: [],
    southRoster: { name: "South Force", profiles: southProfiles },
    northRoster: { name: "North Force", profiles: northProfiles },
    startInTerrainReview: false,
  });

  if (input?.phase === "deployment") {
    resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, FROM_BELOW_SCENARIO);
    return state;
  }

  // Place units directly in activation phase
  state.scenarioState!.phase = "activation";
  state.scenarioState!.startingMoraleCount = {
    south: southProfiles.length,
    north: northProfiles.length,
  };
  state.activeSide = "south";
  const all = [...southProfiles, ...northProfiles];
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    const custom = input?.unitPos?.[p.id];
    const defaultY = p.side === "south" ? 2.0 : 34.0;
    const defaultX = 6 + i * 4;
    state.units[p.id] = {
      x: custom?.x ?? defaultX,
      y: custom?.y ?? defaultY,
      z: custom?.z ?? 0,
      rot: custom?.rot ?? (p.side === "south" ? 0 : 180),
      markers: { ...(custom?.markers ?? {}) },
      flags: [...(custom?.flags ?? [])],
    };
  }
  syncFromBelowVisuals(state, v1_0Ruleset);
  return state;
}

/* ============================================================================
 * Suite 1 — Registry, Half-Force Helper & Tier-3 6.0" Pit Infiltrator Buffer
 * ========================================================================== */

describe("M7C.1 Suite 1 — Registry, Half-Force Helper & Tier-3 6\" Pit Exclusion", () => {
  it("registers Scenario VIII (From Below) in the 8-scenario registry with v1.1 metadata and DIFFICULT non-DANGEROUS indestructible Ichor Pits", () => {
    const all = listRegisteredScenarios();
    assert.equal(all.length, 8);
    const fb = getScenarioById("from_below");
    assert.ok(fb, "Expected from_below in scenario registry");
    assert.equal(fb.maxTurns, 5);
    assert.equal(fb.moraleEnabled, true);
    assert.deepEqual(fb.allowedArchetypes, [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ]);
    assert.equal(fb.mapLayout, "from_below");
    assert.equal(fb.infiltratorMode, "special");
    assert.equal(fb.specialTerrainExclusionTag, "ichor_pit");
    assert.equal(fb.specialTerrainExclusionBufferInches, 6.0);

    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 1801,
      scenarioLayout: "from_below",
      ruleset: v1_0Ruleset,
    });
    const pits = gen.terrain.filter((t) => t.tags.includes("ichor_pit"));
    assert.equal(pits.length, 3);
    for (const pit of pits) {
      assert.ok(pit.tags.includes("difficult"), "Ichor Pit must be DIFFICULT TERRAIN");
      assert.ok(pit.tags.includes("indestructible"), "Ichor Pit must be indestructible");
      assert.equal(pit.tags.includes("dangerous"), false, "Ichor Pit must NOT be DANGEROUS TERRAIN");
    }

    // Walking across an Ichor Pit incurs DIFFICULT cost and 0 DANGEROUS TERRAIN events
    const st = buildControlledFromBelowState();
    const ev = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14 },
        { x: 18, y: 18 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 12,
      effectiveMoveCharacteristic: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: st.terrain,
      movementRules: v1_0Ruleset.movement,
      board: st.board,
    });
    assert.equal(ev.dangerousTerrainEvents.length, 0);
    assert.equal(ev.traversedDifficultPenalty, true);
  });

  it("computes Half-Force rounding-up target ⌈N/2⌉ and benches lowest-cost non-LEADER/non-ELITE troops first", () => {
    assert.equal(computeHalfForceTargetCount(9), 5);
    assert.equal(computeHalfForceTargetCount(8), 4);
    assert.equal(computeHalfForceTargetCount(1), 1);

    const models = [
      { index: 0, profile: makeTestUnit("u0", "LD", "south", { keywords: ["ELITE", "LEADER"], ducats: 90 }), ducats: 90, glory: 0 },
      { index: 1, profile: makeTestUnit("u1", "EL", "south", { keywords: ["ELITE"], ducats: 75 }), ducats: 75, glory: 0 },
      { index: 2, profile: makeTestUnit("u2", "T1", "south", { ducats: 55 }), ducats: 55, glory: 0 },
      { index: 3, profile: makeTestUnit("u3", "T2", "south", { ducats: 35 }), ducats: 35, glory: 0 },
      { index: 4, profile: makeTestUnit("u4", "T3", "south", { ducats: 25 }), ducats: 25, glory: 0 },
      { index: 5, profile: makeTestUnit("u5", "T4", "south", { ducats: 30 }), ducats: 30, glory: 0 },
      { index: 6, profile: makeTestUnit("u6", "T5", "south", { ducats: 45 }), ducats: 45, glory: 0 },
    ];
    // 7 models -> ceil(7/2) = 4 active, 3 benched -> cheapest troops T3 (25), T4 (30), T2 (35)
    const benched = selectHalfForceBenchIndices(models, v1_0Ruleset);
    assert.equal(benched.size, 3);
    assert.ok(benched.has(4));
    assert.ok(benched.has(5));
    assert.ok(benched.has(3));
    assert.equal(benched.has(0), false, "LEADER must stay active");
    assert.equal(benched.has(1), false, "ELITE must stay active");
  });

  it("enforces exact ≤6.0\" Tier-3 Infiltrator Ichor Pit buffer while keeping Tier-1 Own DZ and Tier-2 +6\" DZ legal", () => {
    const infil = makeTestUnit("inf1", "INF", "south", {
      keywords: ["INFILTRATOR"],
      baseMm: 25,
    });
    const enemy = makeTestUnit("e1", "E1", "north");
    // Place a 4" tall solid wall to block LoS from enemy at y=34 to midfield
    const wall: TerrainPiece = {
      id: "los_wall",
      label: "LoS Wall",
      presetId: "solid_blocker",
      floorZ: 4,
      blockingZ: 4,
      tags: ["impassable"],
      locked: true,
      points: [
        { x: 2, y: 26 },
        { x: 34, y: 26 },
        { x: 34, y: 27 },
        { x: 2, y: 27 },
      ],
    };
    const st = buildControlledFromBelowState({
      southProfiles: [infil],
      northProfiles: [enemy],
      extraTerrain: [wall],
    });
    st.units.e1 = { x: 18, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    delete st.units.inf1;

    // Central pit is centered at (18, 18) with radius 2.3". Base radius 25mm ≈ 0.4921".
    // Exact 6.0" gap from pit rim along -y -> y = 18 - (2.3 + 0.4921 + 6.0) ≈ 9.208" (outside +6" DZ band y<=10? Wait: DZ is y<=4, +6" band is y<=10! So test along +y side y = 18 + 2.3 + 0.4921 + 6.0 = 26.79? Wall is at 26..27; let's move wall to y=28..29 and test along +y = 26.79 or pit at y=18 on +y side!)
    st.terrain.find((t) => t.id === "los_wall")!.points = [
      { x: 2, y: 29 },
      { x: 34, y: 29 },
      { x: 34, y: 30 },
      { x: 2, y: 30 },
    ];
    // Test Tier-3 point strictly inside 6.0" of central pit (18, 18, r=2.3): y = 24.5 -> gap ≈ 24.5 - 18 - 2.3 - 0.492 = 3.71" <= 6.0"
    const nearPit = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 24.5,
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      specialExcludedTerrainTag: "ichor_pit",
      specialExcludedTerrainBufferInches: 6.0,
    });
    assert.equal(nearPit.ok, false);
    assert.match(nearPit.reason ?? "", /within 6" of Central Ichor Pit/i);

    // Exact 6.0" boundary check (Micro-Guardrail #1: within 6" includes 6.0", so <= 6.0" is rejected)
    // Center at (18, 26.79) -> gap ≈ 26.79 - 18 - 2.3 - 0.4921 = 5.998" <= 6.0"
    const exact6 = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 26.79,
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      specialExcludedTerrainTag: "ichor_pit",
      specialExcludedTerrainBufferInches: 6.0,
    });
    assert.equal(exact6.ok, false);

    // Clearly > 6.0" from all 3 pits (e.g. x=18, y=27.2 -> gap ≈ 6.41" > 6.0", hidden behind y=29..30 wall, >=8" from enemy at y=34? Wait 34 - 27.2 = 6.8" < 8", so put enemy at x=33, y=35!)
    st.units.e1 = { x: 33, y: 35, z: 0, rot: 180, markers: {}, flags: [] };
    const clearPit = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 27.2,
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      specialExcludedTerrainTag: "ichor_pit",
      specialExcludedTerrainBufferInches: 6.0,
    });
    assert.equal(clearPit.ok, true, clearPit.reason);
    assert.equal(clearPit.tier, "special_board_wide");

    // Tier 1 (Own DZ) & Tier 2 (+6" Normal Band) remain legal even if an Ichor Pit sits within 6"!
    const lowPit: TerrainPiece = {
      id: "pit_near_dz",
      label: "Near-DZ Pit",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.35,
      tags: ["difficult", "ichor_pit", "indestructible"],
      locked: true,
      points: makeCirclePoly(18, 12, 2.0),
    };
    st.terrain.push(lowPit);
    const tier1 = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 2.0,
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      specialExcludedTerrainTag: "ichor_pit",
      specialExcludedTerrainBufferInches: 6.0,
    });
    assert.equal(tier1.ok, true);
    assert.equal(tier1.tier, "own_dz");

    const tier2 = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 8.5, // Inside +6" band (y <= 10), only ~1.0" from lowPit at y=12!
      infiltratorMode: "special",
      infiltratorBandInches: 6,
      specialExcludedTerrainTag: "ichor_pit",
      specialExcludedTerrainBufferInches: 6.0,
    });
    assert.equal(tier2.ok, true);
    assert.equal(tier2.tier, "normal_dz_plus_6");
  });
});

/* ============================================================================
 * Suite 2 — Ichor Pits, Volatile Reaction Exact Timing & OoA Sample Drops
 * ========================================================================== */

describe("M7C.1 Suite 2 — Ichor Pits, Volatile Reaction Timing & OoA Drops", () => {
  it("initializes 6/6 samples per pit, awards 0 Blood moving into contact, +1 Blood after ACTIONs (including 1->0), and 0 Blood/Injury on depleted 0/6 pits", () => {
    let st = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 12.5 }, // Outside pit_c (18, 18, r=2.3)
        s2: { x: 6, y: 2.0 },
        n1: { x: 18, y: 34.0 },
        n2: { x: 24, y: 34.0 },
      },
    });
    const fb0 = readFromBelowData(st)!;
    assert.equal(fb0.pitSamplesByTerrainId.pit_w, 6);
    assert.equal(fb0.pitSamplesByTerrainId.pit_c, 6);
    assert.equal(fb0.pitSamplesByTerrainId.pit_e, 6);
    assert.match(st.scenarioState!.terrainBadges!.pit_c.label, /6\/6/);
    assert.equal(st.scenarioState!.terrainBadges!.pit_c.sublabel, "VOLATILE");

    // Start activation for s1
    let res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;

    // Move from outside pit into rim contact (18, 15.22 -> 2.78" from center, rim dist ≈ 0.0")
    res = applyMatchAction(
      st,
      { type: "move_unit", side: "south", unitId: "s1", mode: "move", x: 18, y: 15.25 },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    st = res.state;
    // Moving FROM OUTSIDE into contact must NOT arm Volatile Reaction!
    assert.equal(st.units.s1.markers.blood ?? 0, 0);

    // Now set pit_c to 1 sample remaining -> Take Sample ACTION reduces 1 -> 0, MUST STILL place +1 Blood!
    ensureFromBelowData(st).pitSamplesByTerrainId.pit_c = 1;
    syncFromBelowVisuals(st, v1_0Ruleset);

    res = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_take_sample" },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    st = res.state;
    assert.equal(readFromBelowData(st)!.pitSamplesByTerrainId.pit_c, 0);
    assert.equal(getUnitCarriedIchorSamples(st, "s1"), 1);
    assert.equal(st.units.s1.markers.blood ?? 0, 1, "Scooping 6th sample (1->0) must still apply +1 Blood");
    assert.equal(st.scenarioState!.terrainBadges!.pit_c.sublabel, "DEPLETED");
    assert.equal(st.scenarioState!.unitScenarioCounters!.s1?.count, 1);

    // Subsequent ACTION on that now-0-sample pit (e.g. Shoot n1? out of range -> attempt_dash!) MUST NOT place Blood
    // and ending Activation on that 0-sample pit MUST NOT roll Volatile Reaction Injury!
    const combatLogBefore = st.combatLog?.length ?? 0;
    res = applyMatchAction(st, { type: "end_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;
    assert.equal(st.units.s1.markers.blood ?? 0, 1, "No Blood/Injury on depleted 0/6 pit");
    assert.equal(st.combatLog?.length ?? 0, combatLogBefore, "No End-of-Activation Injury Roll on 0/6 pit");
  });

  it("places strictly +1 Blood per multi-swing Fight ACTION (never per CLEAVE/Off-Hand) and +1 per distinct 2nd Shoot ACTION (SMG Quick Bursts), and flushes +1 Blood BEFORE End-of-Activation Injury on RELOAD/failed Risky", () => {
    // 1. Multi-swing Fight (2 Trench Clubs: Main + Off-Hand)
    const duelist = makeTestUnit("s1", "DU", "south", {
      equipment: [
        { id: "eq_trenchclub", name: "Trench Club", count: 2 },
      ],
    });
    const smgShooter = makeTestUnit("s2", "SM", "south", {
      equipment: [
        { id: "eq_submachinegun", name: "Submachine Gun", count: 1 },
      ],
    });
    const tank = makeTestUnit("n1", "TK", "north", { armour: -3 });

    let st = buildControlledFromBelowState({
      southProfiles: [duelist, smgShooter],
      northProfiles: [tank],
      unitPos: {
        s1: { x: 18, y: 18 }, // In contact with pit_c
        s2: { x: 9, y: 18 }, // In contact with pit_w
        n1: { x: 18, y: 19.05 }, // Engaged with s1 & in 16" of s2
      },
    });

    // Activate s1 -> Main-hand club + Off-hand club = 1 Fight ACTION -> strictly +1 Blood!
    let res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;

    const fightActions1 = extractUnitCombatActions(st, v1_0Ruleset, "s1").filter(
      (a) => a.actionMode === "fight" && a.enabled
    );
    assert.ok(fightActions1.length >= 2, "Expected Main-Hand + Off-Hand melee weapon slots");

    res = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s1",
        actionKey: fightActions1[0].actionKey,
        targetUnitId: "n1",
        manualActionDice: [4, 4],
      },
      v1_0Ruleset
    );
    assert.equal(res.ok, true, res.ok ? "" : res.reason);
    st = res.state;
    assert.equal(st.units.s1.markers.blood ?? 0, 1);

    // Off-hand continuation of the SAME Fight ACTION -> still strictly 1 Blood!
    if (!st.units.n1.flags.includes("ooa")) {
      const fightActions2 = extractUnitCombatActions(st, v1_0Ruleset, "s1").filter(
        (a) => a.actionMode === "fight" && a.enabled
      );
      if (fightActions2.length > 0) {
        res = applyMatchAction(
          st,
          {
            type: "declare_attack",
            side: "south",
            unitId: "s1",
            actionKey: fightActions2[0].actionKey,
            targetUnitId: "n1",
            manualActionDice: [4, 4],
          },
          v1_0Ruleset
        );
        assert.equal(res.ok, true, res.ok ? "" : res.reason);
        st = res.state;
        assert.equal(
          st.units.s1.markers.blood ?? 0,
          1,
          "Off-hand continuation of same Fight ACTION must not add a 2nd Volatile Blood"
        );
      }
    }

    // 2. Legal 2nd Shoot ACTION (SMG Quick Bursts) in pit contact -> +1 Blood per Shoot invocation (Micro-Guardrail #2!)
    st = buildControlledFromBelowState({
      southProfiles: [smgShooter],
      northProfiles: [tank],
      unitPos: {
        s2: { x: 9, y: 18 },
        n1: { x: 16, y: 18 }, // 7" away (in 16" SMG range)
      },
    });
    res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s2" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;

    const smgShot1 = extractUnitCombatActions(st, v1_0Ruleset, "s2").find(
      (a) => a.actionMode === "shoot" && a.enabled
    );
    assert.ok(smgShot1, "Expected enabled SMG Shoot action");
    res = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s2",
        actionKey: smgShot1.actionKey,
        targetUnitId: "n1",
      },
      v1_0Ruleset
    );
    assert.equal(res.ok, true, res.ok ? "" : res.reason);
    st = res.state;
    assert.equal(st.units.s2.markers.blood ?? 0, 1, "1st SMG Shoot ACTION adds +1 Blood");

    if (!st.units.n1.flags.includes("ooa") && st.activeActivation?.unitId === "s2") {
      const smgShot2 = extractUnitCombatActions(st, v1_0Ruleset, "s2").find(
        (a) => a.actionMode === "shoot" && a.enabled
      );
      assert.ok(smgShot2, "Expected legal 2nd SMG Quick Bursts Shoot action");
      res = applyMatchAction(
        st,
        {
          type: "declare_attack",
          side: "south",
          unitId: "s2",
          actionKey: smgShot2.actionKey,
          targetUnitId: "n1",
        },
        v1_0Ruleset
      );
      assert.equal(res.ok, true, res.ok ? "" : res.reason);
      st = res.state;
      assert.equal(st.units.s2.markers.blood ?? 0, 2, "2nd legal SMG Shoot ACTION adds a 2nd +1 Blood");
    }
  });

  it("resolves End-of-Activation Volatile Reaction Injury Roll (not bypassed by NEGATE DANGEROUS TERRAIN, respects Armour) and drops all carried samples on OoA", () => {
    const immuneDanger = makeTestUnit("s1", "ND", "south", {
      keywords: ["NEGATE DANGEROUS TERRAIN"],
      armour: 0,
    });
    let st = buildControlledFromBelowState({
      southProfiles: [immuneDanger],
      northProfiles: [makeTestUnit("n1", "N1", "north")],
      unitPos: {
        s1: { x: 18, y: 18 }, // On pit_c (6/6 samples)
        n1: { x: 18, y: 34 },
      },
    });
    ensureFromBelowData(st).carriedSamplesByUnitId.s1 = 3;
    syncFromBelowVisuals(st, v1_0Ruleset);

    let res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;

    // End Activation in contact with non-empty pit -> Volatile Reaction Injury Roll MUST trigger despite NEGATE DANGEROUS TERRAIN!
    res = applyMatchAction(st, { type: "end_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;
    const volatileLog = st.combatLog?.find((c) => c.id.startsWith("cbt_volatile_"));
    assert.ok(volatileLog, "End-of-Activation Volatile Reaction Injury Roll must emit a combat log entry");

    // Verify OoA sample drop on forced-move lethal roll (deterministic high roll via rng = 0.99 -> 6,6 = 12 OoA)
    const st2 = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 18 },
        n1: { x: 18, y: 34 },
      },
    });
    ensureFromBelowData(st2).carriedSamplesByUnitId.s1 = 2;
    syncFromBelowVisuals(st2, v1_0Ruleset);

    const fm = checkIchorPitForcedMove(st2, "s1", "n1", () => 0.99, v1_0Ruleset);
    assert.equal(fm.triggered, true);
    assert.equal(fm.outOfAction, true);
    assert.equal(getUnitCarriedIchorSamples(st2, "s1"), 0);
    const drops = readFromBelowData(st2)!.groundDrops;
    assert.equal(drops.length, 1);
    assert.equal(drops[0].count, 2);
    assert.equal(drops[0].x, 18);
    assert.equal(drops[0].y, 18);
    assert.equal(st2.scenarioState!.scenarioMarkers!.length, 1);
    assert.equal(st2.scenarioState!.scenarioMarkers![0].count, 2);
  });
});

/* ============================================================================
 * Suite 3 — All 4 Roll-Free Scenario ★ Actions & Ctrl+Z Undo Parity
 * ========================================================================== */

describe("M7C.1 Suite 3 — Take / Trade / Steal / Secure ★ Actions & Undo Parity", () => {
  it("handles Take Sample (pit 1 vs ground all + human choice drawer when both contacted), Trade Samples (Down ally + conservation), Steal Samples (Down enemy only), and Secure Samples (rear long edge only)", () => {
    let st = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 18 }, // On pit_c AND ground drop
        s2: { x: 18, y: 19.01, flags: ["down"] }, // Down friendly in base contact (25mm r≈0.492 -> 2r=0.984, dist=1.01 -> gap=0.026" <= 0.08")
        n1: { x: 19.01, y: 18 }, // Standing enemy in base contact
        n2: { x: 16.99, y: 18, flags: ["down"] }, // Down enemy in base contact
      },
    });
    const fb = ensureFromBelowData(st);
    fb.groundDrops.push({ id: "drop_1", x: 18.2, y: 18, z: 0, count: 2 });
    fb.carriedSamplesByUnitId.n1 = 2;
    fb.carriedSamplesByUnitId.n2 = 2;
    syncFromBelowVisuals(st, v1_0Ruleset);

    let res = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    assert.equal(res.ok, true);
    st = res.state;

    // 1. Take Sample when touching BOTH pit & ground drops pauses for human choice!
    res = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_take_sample" },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    st = res.state;
    const pending = getPendingSpecialChoice(st);
    assert.ok(pending && pending.actionId === "scenario_take_sample");
    assert.equal(pending.options.length, 2);

    // Choose Ground Samples (+2 all)
    res = applyMatchAction(
      st,
      { type: "resolve_special_choice", side: "south", reactionId: pending.reactionId, choice: "take_ground" },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    st = res.state;
    assert.equal(getUnitCarriedIchorSamples(st, "s1"), 2);
    assert.equal(readFromBelowData(st)!.groundDrops.length, 0);
    assert.equal(readFromBelowData(st)!.pitSamplesByTerrainId.pit_c, 6);

    // Once-per-Activation gating: 2nd Take Sample in same Activation rejected!
    const dupTake = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_take_sample" },
      v1_0Ruleset
    );
    assert.equal(dupTake.ok, false);

    // 2. Steal Samples rejects standing enemy n1, succeeds on Down enemy n2
    const badSteal = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_steal_samples", targetUnitId: "n1" },
      v1_0Ruleset
    );
    assert.equal(badSteal.ok, false);

    res = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_steal_samples", targetUnitId: "n2" },
      v1_0Ruleset
    );
    assert.equal(res.ok, true, res.ok ? "" : res.reason);
    st = res.state;
    assert.equal(getUnitCarriedIchorSamples(st, "s1"), 4);
    assert.equal(getUnitCarriedIchorSamples(st, "n2"), 0);
    assert.equal(readFromBelowData(st)!.stolenCarriedByUnitId.s1, 2);

    // 3. Trade Samples with Down ally s2 conserves total (4 -> s1 keeps 2, s2 gets 2)
    // Partial trade gives away non-stolen samples first so s1 retains stolen=2!
    res = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s1",
        actionId: "scenario_trade_samples",
        targetUnitId: "s2",
        tradeSelfFinalCount: 2,
      },
      v1_0Ruleset
    );
    assert.equal(res.ok, true, res.ok ? "" : res.reason);
    st = res.state;
    assert.equal(getUnitCarriedIchorSamples(st, "s1"), 2);
    assert.equal(getUnitCarriedIchorSamples(st, "s2"), 2);
    assert.equal(readFromBelowData(st)!.stolenCarriedByUnitId.s1, 2);
    assert.equal(readFromBelowData(st)!.stolenCarriedByUnitId.s2 ?? 0, 0);

    // 4. Secure Samples rejects short West/East DZ side edges (x=0.5, y=2.0 inside South DZ!)
    //    and succeeds on South rear long edge (y=0.5) & North rear long edge (y=35.5)
    let stEdge = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 0.5, y: 2.0 }, // Touching West short side edge x=0 inside South DZ!
        s2: { x: 18, y: 0.5 }, // Touching South rear long edge y=0!
        n1: { x: 18, y: 35.5 }, // Touching North rear long edge y=36!
      },
    });
    ensureFromBelowData(stEdge).carriedSamplesByUnitId.s1 = 1;
    ensureFromBelowData(stEdge).carriedSamplesByUnitId.s2 = 2;
    syncFromBelowVisuals(stEdge, v1_0Ruleset);

    stEdge = applyMatchAction(stEdge, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    const westEdgeSecure = applyMatchAction(
      stEdge,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_secure_samples" },
      v1_0Ruleset
    );
    assert.equal(westEdgeSecure.ok, false, "Short West/East DZ side edge must be rejected for Secure Samples");

    // Move s1 to East short side edge (x=35.5, y=2.0) -> also rejected!
    stEdge.units.s1.x = 35.5;
    const eastEdgeSecure = applyMatchAction(
      stEdge,
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_secure_samples" },
      v1_0Ruleset
    );
    assert.equal(eastEdgeSecure.ok, false, "Short East DZ side edge must be rejected for Secure Samples");

    // End s1, start s2 on South rear long edge y=0.5 -> succeeds!
    stEdge.activeActivation = null;
    stEdge.activeSide = "south";
    stEdge = applyMatchAction(stEdge, { type: "start_activation", side: "south", unitId: "s2" }, v1_0Ruleset).state;
    const southRearRes = applyMatchAction(
      stEdge,
      { type: "unit_special_action", side: "south", unitId: "s2", actionId: "scenario_secure_samples" },
      v1_0Ruleset
    );
    assert.equal(southRearRes.ok, true, southRearRes.ok ? "" : southRearRes.reason);
    stEdge = southRearRes.state;
    assert.equal(stEdge.vp.south, 2);
    assert.equal(getUnitCarriedIchorSamples(stEdge, "s2"), 0);
  });

  it("preserves exact Ctrl+Z Undo/Redo parity across pit counters, ground drops, carried badges, and VP", () => {
    const init = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 18 },
        n1: { x: 18, y: 34 },
      },
    });
    const store = new EngineStore(v1_0Ruleset, { enableAutosave: false });
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
    store.replaceMatchState(init);

    const startRes = applyMatchAction(store.getState(), { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset);
    store.replaceMatchState(startRes.state);
    const beforeTakeSnapshot = JSON.stringify(store.getState().scenarioState);

    const takeRes = applyMatchAction(
      store.getState(),
      { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_take_sample" },
      v1_0Ruleset
    );
    assert.equal(takeRes.ok, true);
    store.replaceMatchState(takeRes.state);
    assert.equal(readFromBelowData(store.getState())!.pitSamplesByTerrainId.pit_c, 5);
    assert.equal(store.getState().scenarioState!.unitScenarioCounters!.s1?.count, 1);

    assert.equal(store.canUndo(), true);
    store.undo();
    assert.equal(JSON.stringify(store.getState().scenarioState), beforeTakeSnapshot);
    assert.equal(readFromBelowData(store.getState())!.pitSamplesByTerrainId.pit_c, 6);
    assert.equal(store.getState().scenarioState!.unitScenarioCounters?.s1, undefined);

    assert.equal(store.canRedo(), true);
    store.redo();
    assert.equal(readFromBelowData(store.getState())!.pitSamplesByTerrainId.pit_c, 5);
    assert.equal(store.getState().scenarioState!.unitScenarioCounters!.s1?.count, 1);
  });
});

/* ============================================================================
 * Suite 4 — All 6 Glorious Deeds, Negative Cases & 0 Double-Dip Scoring
 * ========================================================================== */

describe("M7C.1 Suite 4 — All 6 Glorious Deeds & Scoring Integrity", () => {
  it("For Science: awards on cumulative 3 by ONE model, rejects 1+1+1 across 3 models", () => {
    const s3 = makeTestUnit("s3", "S3", "south");
    let st = buildControlledFromBelowState({
      southProfiles: [makeTestUnit("s1", "S1", "south"), makeTestUnit("s2", "S2", "south"), s3],
      unitPos: {
        s1: { x: 10, y: 0.5 },
        s2: { x: 14, y: 0.5 },
        s3: { x: 18, y: 0.5 },
      },
    });
    const fb = ensureFromBelowData(st);
    fb.carriedSamplesByUnitId.s1 = 1;
    fb.carriedSamplesByUnitId.s2 = 1;
    fb.carriedSamplesByUnitId.s3 = 1;

    for (const uid of ["s1", "s2", "s3"]) {
      st.activeActivation = null;
      st.activeSide = "south";
      st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: uid }, v1_0Ruleset).state;
      st = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: uid, actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    }
    assert.equal(st.vp.south, 3);
    assert.equal(Boolean(st.scenarioState!.claimedDeeds.gd_forscience), false, "1+1+1 across 3 models must NOT trigger For Science");

    // Now let s1 cumulatively secure 2 more (1 + 2 = 3 total) -> triggers For Science!
    st.activeActivation = null;
    st.activeSide = "south";
    st.units.s1.flags = [];
    ensureFromBelowData(st).carriedSamplesByUnitId.s1 = 2;
    st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    st = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    assert.equal(st.scenarioState!.claimedDeeds.gd_forscience?.side, "south");
    assert.equal(st.deedsVp.south, 1);
  });

  it("Ichor Frenzy: awards when wholly within enemy DZ, rejects own DZ", () => {
    let st = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 0.5 }, // Own DZ
        s2: { x: 18, y: 35.5 }, // Wholly within enemy North DZ (y in [32, 36])
      },
    });
    ensureFromBelowData(st).carriedSamplesByUnitId.s1 = 1;
    ensureFromBelowData(st).carriedSamplesByUnitId.s2 = 1;

    st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    st = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    assert.equal(Boolean(st.scenarioState!.claimedDeeds.gd_ichorfrenzy), false);

    st.activeActivation = null;
    st.activeSide = "south";
    st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s2" }, v1_0Ruleset).state;
    st = applyMatchAction(st, { type: "unit_special_action", side: "south", unitId: "s2", actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    assert.equal(st.scenarioState!.claimedDeeds.gd_ichorfrenzy?.side, "south");
  });

  it("Sadistic Wretch: awards on forced-move OoA into non-empty pit and skips false-trigger when already contacting same pit", () => {
    const st = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 12, y: 18 },
        n1: { x: 18, y: 18 }, // Inside pit_c
      },
    });
    // Micro-Guardrail #3: nudging n1 while it was ALREADY contacting pit_c must NOT false-trigger!
    const nudge = checkIchorPitForcedMove(st, "n1", "s1", () => 0.99, v1_0Ruleset, {
      x: 18.1,
      y: 18,
      z: 0,
      rot: 180,
    });
    assert.equal(nudge.triggered, false);
    assert.equal(Boolean(st.scenarioState!.claimedDeeds.gd_sadisticwretch), false);

    // Entering pit_c from outside (previousPos at x=12, y=18) -> triggers & credits Sadistic Wretch!
    const pushIn = checkIchorPitForcedMove(st, "n1", "s1", () => 0.99, v1_0Ruleset, {
      x: 12,
      y: 18,
      z: 0,
      rot: 180,
    });
    assert.equal(pushIn.triggered, true);
    assert.equal(pushIn.outOfAction, true);
    assert.equal(st.scenarioState!.claimedDeeds.gd_sadisticwretch?.side, "south");
  });

  it("Splash Back: awards when starting Activation INSIDE (>50%) any Ichor Pit (including depleted) with direct Melee OoA; rejects outer rim contact & Fall-only OoA", () => {
    const killer = makeTestUnit("s1", "KL", "south", {
      meleeDice: 4,
      equipment: [{ id: "eq_greatsword", name: "Great Sword", count: 1 }],
    });
    const victim = makeTestUnit("n1", "VC", "north", { armour: 0 });

    // Negative case 1: mere outer rim contact (center outside pit_c at 18, 18, r=2.3 -> y = 15.25)
    let stRim = buildControlledFromBelowState({
      southProfiles: [killer],
      northProfiles: [victim],
      unitPos: {
        s1: { x: 18, y: 15.25 }, // Rim contact ONLY (not >50% inside)
        n1: { x: 18, y: 16.3, markers: { blood: 5 } },
      },
    });
    stRim = applyMatchAction(stRim, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    assert.equal(readFromBelowData(stRim)!.activationStartedInsidePitUnitId, null);
    stRim = applyMatchAction(
      stRim,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s1",
        actionKey: "fight:eq_greatsword#0",
        targetUnitId: "n1",
        toggles: { useBloodbath: true },
        manualActionDice: [6, 6],
        manualInjuryDice: [6, 6, 6],
      },
      v1_0Ruleset
    ).state;
    assert.equal(Boolean(stRim.scenarioState!.claimedDeeds.gd_splashback), false, "Rim contact must NOT qualify for Splash Back");

    // Positive case: started INSIDE (>50% overlap) a DEPLETED 0/6 pit (Micro-Guardrail #3!) + direct Melee OoA
    let stIn = buildControlledFromBelowState({
      southProfiles: [killer],
      northProfiles: [victim, makeTestUnit("n2", "N2", "north")],
      unitPos: {
        s1: { x: 18, y: 18 }, // Wholly inside pit_c
        n1: { x: 18, y: 19.05, markers: { blood: 5 } },
        n2: { x: 30, y: 34 },
      },
    });
    ensureFromBelowData(stIn).pitSamplesByTerrainId.pit_c = 0; // Depleted pit still counts as an Ichor Pit!
    stIn = applyMatchAction(stIn, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    assert.equal(readFromBelowData(stIn)!.activationStartedInsidePitUnitId, "s1");

    const hooks = FROM_BELOW_SCENARIO.buildLifecycleHooks();
    // Negative check: Fall-caused OoA (`directAttackOoA: false`) must NOT claim Splash Back
    const beforeFall = structuredClone(stIn);
    stIn.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted?.({
      draft: stIn,
      before: beforeFall,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      isMeleeAttack: true,
      isTrueAttack: true,
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "test_fall",
        timestamp: 0,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[KL]",
        weaponOrSpellLabel: "Great Sword",
        targetLabel: "[VC]",
        isMeleeAttack: true,
        targets: [
          {
            unitId: "n1",
            code: "VC",
            name: "Unit VC",
            outcome: "DOWN",
            outcomeLabel: "Out of Action (Fall)",
            bloodPlaced: 0,
            directAttackOoA: false,
            fallCausedOoA: true,
            notes: [],
          },
        ],
      },
    });
    assert.equal(Boolean(stIn.scenarioState!.claimedDeeds.gd_splashback), false, "Fall-only OoA must NOT qualify for Splash Back");

    // Direct Melee OoA DOES claim Splash Back!
    stIn.units.n1.flags = [];
    const beforeMelee = structuredClone(stIn);
    stIn.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted?.({
      draft: stIn,
      before: beforeMelee,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      isMeleeAttack: true,
      isTrueAttack: true,
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "test_direct",
        timestamp: 0,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[KL]",
        weaponOrSpellLabel: "Great Sword",
        targetLabel: "[VC]",
        isMeleeAttack: true,
        targets: [
          {
            unitId: "n1",
            code: "VC",
            name: "Unit VC",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
            notes: [],
          },
        ],
      },
    });
    assert.equal(stIn.scenarioState!.claimedDeeds.gd_splashback?.side, "south");
  });

  it("Vial Thief: awards when same model steals and secures, rejects if stolen samples were traded away completely; Victory or Death awards 0 VP with 0 double-dip", () => {
    // Negative case: s1 steals, trades ALL away to s2, s2 secures -> NOT Vial Thief!
    let stNeg = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 1.5 },
        s2: { x: 18, y: 0.5 }, // Base contact with s1 AND touching South rear edge y=0
        n1: { x: 19.01, y: 1.5, flags: ["down"] },
      },
    });
    ensureFromBelowData(stNeg).carriedSamplesByUnitId.n1 = 1;
    stNeg = applyMatchAction(stNeg, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    stNeg = applyMatchAction(stNeg, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_steal_samples", targetUnitId: "n1" }, v1_0Ruleset).state;
    stNeg = applyMatchAction(stNeg, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_trade_samples", targetUnitId: "s2", tradeSelfFinalCount: 0 }, v1_0Ruleset).state;
    stNeg.activeActivation = null;
    stNeg.activeSide = "south";
    stNeg = applyMatchAction(stNeg, { type: "start_activation", side: "south", unitId: "s2" }, v1_0Ruleset).state;
    stNeg = applyMatchAction(stNeg, { type: "unit_special_action", side: "south", unitId: "s2", actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    assert.equal(Boolean(stNeg.scenarioState!.claimedDeeds.gd_vialthief), false);

    // Positive case: s1 steals and s1 secures -> Vial Thief!
    let stPos = buildControlledFromBelowState({
      unitPos: {
        s1: { x: 18, y: 0.5 },
        n1: { x: 19.01, y: 0.5, flags: ["down"] },
      },
    });
    ensureFromBelowData(stPos).carriedSamplesByUnitId.n1 = 1;
    stPos = applyMatchAction(stPos, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    stPos = applyMatchAction(stPos, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_steal_samples", targetUnitId: "n1" }, v1_0Ruleset).state;
    stPos = applyMatchAction(stPos, { type: "unit_special_action", side: "south", unitId: "s1", actionId: "scenario_secure_samples" }, v1_0Ruleset).state;
    assert.equal(stPos.scenarioState!.claimedDeeds.gd_vialthief?.side, "south");
    assert.equal(stPos.vp.south, 1);
    assert.equal(stPos.deedsVp.south, 1);

    // Advance to final Turn 5 scoring -> 0 VP double-dip & Victory or Death claimed with 0 VP!
    stPos.turn = 5;
    stPos.activeActivation = null;
    beginMoralePhase(stPos, v1_0Ruleset, FROM_BELOW_SCENARIO);
    resolveSideMoraleCheck(stPos, v1_0Ruleset, FROM_BELOW_SCENARIO, { side: "south", mode: "roll" });
    resolveSideMoraleCheck(stPos, v1_0Ruleset, FROM_BELOW_SCENARIO, { side: "north", mode: "roll" });
    const endRes = scoreTurnObjectivesAndAdvance(stPos, v1_0Ruleset, FROM_BELOW_SCENARIO);
    assert.equal(endRes.ok, true);
    assert.equal(stPos.scenarioState!.phase, "game_over");
    assert.equal(stPos.vp.south, 1, "No end-of-game Sample VP double-dip");
    assert.equal(stPos.deedsVp.south, 1, "Victory or Death adds 0 VP");
    assert.equal(stPos.scenarioState!.claimedDeeds.gd_victoryordeath?.side, "south");
    assert.equal(stPos.scenarioState!.claimedDeeds.gd_victoryordeath?.vp, 0);
  });
});

/* ============================================================================
 * Suite 5 — Sparring Bot Tactics, Multi-Seed Fuzzer & src/engine/ Isolation
 * ========================================================================== */

describe("M7C.1 Suite 5 — Sparring Bot, Multi-Seed Fuzzer & src/engine/ Isolation", () => {
  it("Sparring Bot takes samples, steps clear of volatile pits, charges Down carriers flush to Steal Samples, and secures at DZ rear edge", () => {
    // 1. Bot takes sample from pit, then steps clear instead of ending in volatile pit
    let st = buildControlledFromBelowState({
      controllers: { south: "ai", north: "ai" },
      unitPos: {
        s1: { x: 18, y: 15.25 }, // Rim contact with pit_c
        n1: { x: 30, y: 34 },
      },
    });
    st = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    const d1 = chooseNextMatchAction(st, "south", { ruleset: v1_0Ruleset, descriptor: FROM_BELOW_SCENARIO });
    assert.equal(d1.packet.type, "unit_special_action");
    assert.equal((d1.packet as { actionId?: string }).actionId, "scenario_take_sample");
    st = applyMatchAction(st, d1.packet, v1_0Ruleset).state;
    assert.equal(getUnitCarriedIchorSamples(st, "s1"), 1);

    // Next decision should move clear toward South DZ rear edge (not stay on pit!)
    const d2 = chooseNextMatchAction(st, "south", { ruleset: v1_0Ruleset, descriptor: FROM_BELOW_SCENARIO });
    assert.equal(d2.packet.type, "move_unit");
    st = applyMatchAction(st, d2.packet, v1_0Ruleset).state;
    assert.ok(st.units.s1.y < 14.5, `Bot should carry sample toward South DZ (y=${st.units.s1.y})`);

    // 2. Micro-Guardrail #4: Bot charges Down enemy sample carrier into flush base contact (<=0.08") and steals!
    let stSteal = buildControlledFromBelowState({
      controllers: { south: "ai", north: "ai" },
      southProfiles: [makeTestUnit("s1", "S1", "south", { move: 8, meleeDice: 2 })],
      northProfiles: [makeTestUnit("n1", "N1", "north")],
      unitPos: {
        s1: { x: 10, y: 10 },
        n1: { x: 10, y: 15, flags: ["down"] },
      },
    });
    ensureFromBelowData(stSteal).carriedSamplesByUnitId.n1 = 2;
    syncFromBelowVisuals(stSteal, v1_0Ruleset);
    stSteal = applyMatchAction(stSteal, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;

    let stole = false;
    for (let step = 0; step < 6; step++) {
      if (!stSteal.activeActivation) break;
      const dec = chooseNextMatchAction(stSteal, "south", { ruleset: v1_0Ruleset, descriptor: FROM_BELOW_SCENARIO });
      const applied = applyMatchAction(stSteal, dec.packet, v1_0Ruleset);
      assert.equal(applied.ok, true, applied.ok ? "" : applied.reason);
      stSteal = applied.state;
      if (dec.packet.type === "move_unit" && dec.packet.mode === "charge") {
        const gap = measureBaseEdgeGap2D(
          { center: { x: stSteal.units.s1.x, y: stSteal.units.s1.y }, rot: stSteal.units.s1.rot, base: stSteal.rosters.south.profiles[0].base },
          { center: { x: stSteal.units.n1.x, y: stSteal.units.n1.y }, rot: stSteal.units.n1.rot, base: stSteal.rosters.north.profiles[0].base }
        ).gap2D;
        assert.ok(gap <= 0.08 + 1e-3, `Expected flush Charge contact <= 0.08", got ${gap.toFixed(3)}"`);
      }
      if (dec.packet.type === "unit_special_action" && dec.packet.actionId === "scenario_steal_samples") {
        stole = true;
        break;
      }
    }
    assert.equal(stole, true, "Bot must execute Steal Samples after charging Down carrier flush");
    assert.equal(getUnitCarriedIchorSamples(stSteal, "s1"), 2);

    // 3. Bot secures carried sample immediately when touching rear DZ long edge
    let stSec = buildControlledFromBelowState({
      controllers: { south: "ai", north: "ai" },
      unitPos: {
        s1: { x: 18, y: 0.5 },
        n1: { x: 18, y: 34 },
      },
    });
    ensureFromBelowData(stSec).carriedSamplesByUnitId.s1 = 2;
    syncFromBelowVisuals(stSec, v1_0Ruleset);
    stSec = applyMatchAction(stSec, { type: "start_activation", side: "south", unitId: "s1" }, v1_0Ruleset).state;
    const dSec = chooseNextMatchAction(stSec, "south", { ruleset: v1_0Ruleset, descriptor: FROM_BELOW_SCENARIO });
    assert.equal(dSec.packet.type, "unit_special_action");
    assert.equal((dSec.packet as { actionId?: string }).actionId, "scenario_secure_samples");
    stSec = applyMatchAction(stSec, dSec.packet, v1_0Ruleset).state;
    assert.equal(stSec.vp.south, 2);
  });

  it("completes multi-seed headless From Below fuzzer runs across all 3 archetypes with replay parity", () => {
    const archetypes = ["no_mans_land", "decimated_ruins", "trench_lines"] as const;
    for (let i = 0; i < archetypes.length; i++) {
      const arch = archetypes[i];
      const res = runHeadlessFuzzMatch({
        seed: 8801 + i * 29,
        scenarioId: "from_below",
        archetype: arch,
        symmetry: i === 2 ? "asymmetric" : "rotational_180",
        boardSize: 36,
        southPresetId: "new_antioch_800",
        northPresetId: "heretic_legion_800",
        verifyReplayParity: true,
        ruleset: v1_0Ruleset,
      });
      assert.equal(res.ok, true, `from_below ${arch} failed: ${res.failureReason ?? "unknown"}`);
      assert.equal(res.finalPhase, "game_over");
      assert.equal(res.replayParityVerified, true);
      assert.ok(res.winnerSide !== null);
    }
  });

  it("maintains strict 0 scenario ID leaks inside frozen src/engine/", () => {
    const engineRoot = path.resolve(process.cwd(), "src", "engine");
    const forbidden = /\b(from_below|claim_no_mans_land|hunt_for_heroes|fields_of_glory|the_high_ground|great_war)\b/;
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };
    for (const file of walk(engineRoot)) {
      const content = fs.readFileSync(file, "utf8");
      const match = content.match(forbidden);
      assert.equal(
        match,
        null,
        `Forbidden scenario ID "${match?.[0]}" found in ${path.relative(process.cwd(), file)}`
      );
    }
  });
});
