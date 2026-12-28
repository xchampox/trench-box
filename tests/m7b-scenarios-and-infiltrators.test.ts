import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginMoralePhase,
  buildScenarioCanvasOverlaySpec,
  commitScenarioPostDeployChoice,
  deployUnitFromBench,
  getAwaitingSide,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
  resolveSideMoraleCheck,
  scoreTurnObjectivesAndAdvance,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  CombatLogEntry,
  DeploymentZone,
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  checkHuntForHeroesEliteRosterWarning,
  chooseBotHighGroundSecret,
  chooseBotHuntForHeroesSecret,
  chooseNextMatchAction,
  computeGreatWarUnitBounty,
  createRegistryScenarioLifecycleHooks,
  evaluateInfiltratorDeployment,
  generateMap,
  getScenarioById,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  isSecretKeyRevealed,
  listRegisteredScenarios,
  listTrenchRaiderEligibleSections,
  SELECT_SCENARIO_POST_DEPLOY,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";

/* ============================================================================
 * Test Builders
 * ========================================================================== */

function makeStdDzs(w = 36, h = 36, depth = 6): DeploymentZone[] {
  return [
    {
      id: "dz_south",
      side: "south",
      label: "South DZ",
      points: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: depth },
        { x: 0, y: depth },
      ],
    },
    {
      id: "dz_north",
      side: "north",
      label: "North DZ",
      points: [
        { x: 0, y: h - depth },
        { x: w, y: h - depth },
        { x: w, y: h },
        { x: 0, y: h },
      ],
    },
  ];
}

function makeRectTerrain(
  id: string,
  cx: number,
  cy: number,
  w: number,
  h: number,
  opts?: Partial<TerrainPiece>
): TerrainPiece {
  const hw = w / 2;
  const hh = h / 2;
  return {
    id,
    label: opts?.label ?? id,
    presetId: opts?.presetId ?? "ruin",
    floorZ: opts?.floorZ ?? 0,
    blockingZ: opts?.blockingZ ?? 0,
    tags: opts?.tags ?? ["cover"],
    locked: opts?.locked ?? true,
    points: [
      { x: cx - hw, y: cy - hh },
      { x: cx + hw, y: cy - hh },
      { x: cx + hw, y: cy + hh },
      { x: cx - hw, y: cy + hh },
    ],
    ...(opts?.compoundId ? { compoundId: opts.compoundId } : {}),
    ...(opts?.objectiveId ? { objectiveId: opts.objectiveId } : {}),
    ...(opts?.partRole ? { partRole: opts.partRole } : {}),
  };
}

function makeUnit(
  id: string,
  code: string,
  side: Side,
  opts?: Partial<UnitProfile>
): UnitProfile {
  return {
    id,
    code,
    name: opts?.name ?? `Unit ${code}`,
    unitType: opts?.unitType ?? "Trooper",
    side,
    base: opts?.base ?? { kind: "round", mm: 32 },
    silhouetteHeight: opts?.silhouetteHeight ?? 1.5,
    move: opts?.move ?? 6,
    fly: opts?.fly ?? false,
    keywords: opts?.keywords ?? [],
    auras: opts?.auras ?? [],
    rangedDice: opts?.rangedDice ?? 1,
    meleeDice: opts?.meleeDice ?? 1,
    armour: opts?.armour ?? 0,
    ...(opts?.modelId ? { modelId: opts.modelId } : {}),
    ...(opts?.factionId ? { factionId: opts.factionId } : {}),
    ...(opts?.ducats !== undefined ? { ducats: opts.ducats } : {}),
    ...(opts?.glory !== undefined ? { glory: opts.glory } : {}),
    ...(opts?.stats ? { stats: opts.stats } : {}),
    ...(opts?.loadout ? { loadout: opts.loadout } : {}),
  };
}

function makeMatchForScenario(
  scenarioId: string,
  opts: {
    southProfiles: UnitProfile[];
    northProfiles: UnitProfile[];
    southFaction?: string;
    northFaction?: string;
    terrain?: TerrainPiece[];
    scenarioMarkers?: MatchState["scenarioMarkers"];
    controllers?: { south: "human" | "ai"; north: "human" | "ai" };
    archetype?: BattlefieldArchetypeId;
    seed?: number;
  }
): MatchState {
  const desc = getScenarioDescriptor(scenarioId);
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  initializeScenarioMatch(state, v1_0Ruleset, desc, {
    board: { width: 36, height: 36 },
    matchConfig: {
      scenarioId: desc.id,
      scenarioName: desc.name,
      seed: opts.seed ?? 701,
      archetype: opts.archetype ?? desc.defaultArchetype,
      symmetry: "rotational_180",
      controllers: opts.controllers ?? { south: "human", north: "human" },
    },
    terrain: opts.terrain ?? [],
    deploymentZones: makeStdDzs(36, 36, 6),
    scenarioMarkers: opts.scenarioMarkers ?? [],
    southRoster: {
      name: "South Force",
      faction: opts.southFaction,
      profiles: opts.southProfiles,
    },
    northRoster: {
      name: "North Force",
      faction: opts.northFaction,
      profiles: opts.northProfiles,
    },
    startInTerrainReview: false,
  });
  return state;
}

/* ============================================================================
 * 1. Modular Scenario Registry & Scenario II Roster Notice
 * ========================================================================== */

describe("M7B Deliverable 1 — Modular Scenario Registry (I, II, IX, XI, XII)", () => {
  it("registers all 8 live scenarios with exact v1.1 metadata & archetype locks", () => {
    const all = listRegisteredScenarios();
    assert.equal(all.length, 8);
    assert.deepEqual(
      all.map((s) => s.id),
      [
        "claim_no_mans_land",
        "hunt_for_heroes",
        "relic_hunt",
        "supply_raid",
        "from_below",
        "fields_of_glory",
        "the_high_ground",
        "great_war",
      ]
    );

    const s1 = getScenarioById("claim_no_mans_land")!;
    assert.equal(s1.maxTurns, 4);
    assert.deepEqual(s1.allowedArchetypes, ["no_mans_land"]);
    assert.equal(s1.infiltratorMode, "normal");
    assert.equal(s1.moraleEnabled, true);
    assert.equal(s1.requiresPostDeploySecret, false);

    const s2 = getScenarioById("hunt_for_heroes")!;
    assert.equal(s2.maxTurns, 5);
    assert.deepEqual(s2.allowedArchetypes, ["no_mans_land"]);
    assert.equal(s2.infiltratorMode, "special");
    assert.equal(s2.specialObjectiveBufferInches, 8);
    assert.equal(s2.requiresPostDeploySecret, true);
    assert.equal(s2.moraleEnabled, true);

    const s9 = getScenarioById("fields_of_glory")!;
    assert.equal(s9.maxTurns, 4);
    assert.deepEqual(s9.allowedArchetypes, ["trench_lines"]);
    assert.equal(s9.infiltratorMode, "special");
    assert.equal(s9.anchorObjectives, false);
    assert.equal(s9.moraleEnabled, true);

    const s11 = getScenarioById("the_high_ground")!;
    assert.equal(s11.maxTurns, 5);
    assert.deepEqual(s11.allowedArchetypes, [
      "no_mans_land",
      "decimated_ruins",
    ]);
    assert.equal(s11.infiltratorMode, "special");
    assert.equal(s11.specialObjectiveBufferInches, 3);
    assert.equal(s11.requiresPostDeploySecret, true);
    assert.equal(s11.moraleEnabled, true);

    const s12 = getScenarioById("great_war")!;
    assert.equal(s12.maxTurns, 5);
    assert.deepEqual(s12.allowedArchetypes, [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ]);
    assert.equal(s12.infiltratorMode, "special");
    assert.equal(s12.moraleEnabled, false);
    assert.equal(s12.anchorObjectives, false);
    assert.equal(s12.requiresPostDeploySecret, false);

    // Unknown ID returns undefined from getScenarioById, defaults to Claim NML from getScenarioDescriptor
    assert.equal(getScenarioById("unknown_id"), undefined);
    assert.equal(getScenarioDescriptor("unknown_id").id, "claim_no_mans_land");
  });

  it("flags Scenario II benched ELITE warning when an ELITE is benched alongside non-ELITE or under cap", () => {
    const elite1 = makeUnit("e1", "LT", "south", { keywords: ["ELITE", "LEADER"] });
    const troop1 = makeUnit("t1", "Y1", "south", { keywords: [] });

    const warned = checkHuntForHeroesEliteRosterWarning({
      models: [
        { profile: elite1, benched: true },
        { profile: troop1, benched: false },
      ],
      ruleset: v1_0Ruleset,
    });
    assert.equal(warned.warn, true);
    assert.deepEqual(warned.benchedEliteCodes, ["LT"]);
    assert.match(warned.message ?? "", /ELITE/i);

    const clear = checkHuntForHeroesEliteRosterWarning({
      models: [
        { profile: elite1, benched: false },
        { profile: troop1, benched: true },
      ],
      ruleset: v1_0Ruleset,
    });
    assert.equal(clear.warn, false);
    assert.equal(clear.message, null);
  });
});

/* ============================================================================
 * 2. Stage-2 Board-Wide 2.5D LoS INFILTRATOR Deployment & Turn Handoff
 * ========================================================================== */

describe("M7B Deliverable 2 — Stage-2 evaluateInfiltratorDeployment & Turn Handoff", () => {
  it("enforces Gary (9 models, 1 infil) vs Christina (7 models, 3 infils) Stage-2 turn handoff + 0-Stage-1 fallback", () => {
    // Gary (south): 8 standard + 1 infiltrator = 9 total
    const garyUnits = [
      ...Array.from({ length: 8 }, (_, i) => makeUnit(`g_s${i}`, `GS${i}`, "south")),
      makeUnit("g_inf", "GI1", "south", { keywords: ["INFILTRATOR"] }),
    ];
    // Christina (north): 4 standard + 3 infiltrators = 7 total
    const christinaUnits = [
      ...Array.from({ length: 4 }, (_, i) => makeUnit(`c_s${i}`, `CS${i}`, "north")),
      ...Array.from({ length: 3 }, (_, i) =>
        makeUnit(`c_inf${i}`, `CI${i}`, "north", { keywords: ["INFILTRATOR"] })
      ),
    ];

    const desc = getScenarioDescriptor("fields_of_glory");
    const st = makeMatchForScenario("fields_of_glory", {
      southProfiles: garyUnits,
      northProfiles: christinaUnits,
    });
    resolveDzChoiceAndStartDeployment(st, v1_0Ruleset, desc);
    assert.equal(st.scenarioState?.deployment?.wave, "standard");
    assert.equal(st.scenarioState?.deployment?.nextSide, "south"); // Gary has 9 > 7

    let sIdx = 0;
    let nIdx = 0;
    while (st.scenarioState?.deployment?.wave === "standard") {
      const side = st.scenarioState.deployment.nextSide;
      if (side === "south") {
        const u = garyUnits[sIdx++];
        const r = deployUnitFromBench(st, v1_0Ruleset, desc, {
          unitId: u.id,
          x: 3 + sIdx * 3.2,
          y: 3,
        });
        assert.equal(r.ok, true);
      } else {
        const u = christinaUnits[nIdx++];
        const r = deployUnitFromBench(st, v1_0Ruleset, desc, {
          unitId: u.id,
          x: 3 + nIdx * 4.0,
          y: 33,
        });
        assert.equal(r.ok, true);
      }
    }
    assert.equal(sIdx, 8, "Gary deployed all 8 standard models");
    assert.equal(nIdx, 4, "Christina deployed all 4 standard models");
    assert.equal(st.scenarioState?.deployment?.wave, "infiltrator");
    assert.equal(st.scenarioState?.deployment?.lastStandardPlacerSide, "south");
    assert.equal(
      st.scenarioState?.deployment?.nextSide,
      "north",
      "Christina starts Stage 2 because Gary placed the final Stage-1 model"
    );

    // 0-Stage-1 fallback: all-Infiltrator forces start directly in Stage 2 with firstStandardSide
    const allInfilState = makeMatchForScenario("fields_of_glory", {
      southProfiles: [
        makeUnit("si1", "SI1", "south", { keywords: ["INFILTRATOR"] }),
        makeUnit("si2", "SI2", "south", { keywords: ["INFILTRATOR"] }),
      ],
      northProfiles: [
        makeUnit("ni1", "NI1", "north", { keywords: ["INFILTRATOR"] }),
      ],
    });
    resolveDzChoiceAndStartDeployment(allInfilState, v1_0Ruleset, desc);
    assert.equal(allInfilState.scenarioState?.deployment?.wave, "infiltrator");
    assert.equal(allInfilState.scenarioState?.deployment?.nextSide, "south");
  });

  it("classifies own_dz safe harbor, normal_dz_plus_6 vs 16\" Binoculars/Guard Dog & 12\" Guardian, and special_board_wide LoS/8\"/Objective buffers", () => {
    const infil = makeUnit("s_inf", "INF", "south", { keywords: ["INFILTRATOR"] });
    const enemySpotter = makeUnit("n_spot", "SPT", "north");
    const enemyBino = makeUnit("n_bino", "BIN", "north", {
      loadout: {
        equipment: [{ id: "eq_binoculars", name: "Binoculars" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const enemyGuardDog = makeUnit("n_dog", "GDG", "north", {
      modelId: "md_trenchdogsoftheredbrigade",
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_guarddog", name: "Special Training: Guard Dog" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const enemyGuardian = makeUnit("n_grd", "GRD", "north", {
      modelId: "md_trenchcompanion",
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_guardian", name: "Guardian" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // Tall LoS-blocking wall at (18, 21) (4" tall, 8" wide) to hide behind from North at (18, 30)
    const wall = makeRectTerrain("wall_los", 18, 21, 8, 1.5, {
      floorZ: 4.0,
      blockingZ: 4.0,
      tags: ["impassable", "blocking", "cover"],
    });
    // Objective ruin at (28, 18) for 8" / 3" Objective buffer checks
    const objRuin = makeRectTerrain("obj_1_base", 28, 18, 4, 4, {
      floorZ: 0,
      blockingZ: 0,
      objectiveId: "obj_1",
      tags: ["cover"],
    });

    const st = makeMatchForScenario("hunt_for_heroes", {
      southProfiles: [infil],
      northProfiles: [enemySpotter, enemyBino, enemyGuardDog, enemyGuardian],
      terrain: [wall, objRuin],
      scenarioMarkers: [
        { id: "obj_1", label: "Obj 1", kind: "objective", x: 28, y: 18, z: 0, controlledBy: "neutral" },
      ],
    });
    // Place enemy spotter at (18, 30) with clear sightline everywhere except behind wall_los at y<20, x~18
    st.units[enemySpotter.id] = { x: 18, y: 30, z: 0, rot: 180, markers: {}, flags: [] };
    // Place Binoculars enemy at (6, 22) -> 16" exclusion reaches down to y ~ 6..7 on West flank
    st.units[enemyBino.id] = { x: 6, y: 22, z: 0, rot: 180, markers: {}, flags: [] };
    // Keep Guard Dog & Guardian out of action initially until their specific sub-checks
    st.units[enemyGuardDog.id] = { x: 30, y: 34, z: 0, rot: 180, markers: {}, flags: ["ooa"] };
    st.units[enemyGuardian.id] = { x: 30, y: 34, z: 0, rot: 180, markers: {}, flags: ["ooa"] };

    // A. `own_dz` Safe Harbor: legal even within 16" of enemy Binoculars & in enemy LoS!
    st.units[enemyBino.id] = { x: 6, y: 16, z: 0, rot: 180, markers: {}, flags: [] }; // 12" from (6, 4)
    const ownDzEval = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 6,
      y: 4,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(ownDzEval.ok, true);
    assert.equal(ownDzEval.tier, "own_dz");
    assert.equal(ownDzEval.deployedViaSpecialInfiltrator, false);
    assert.equal(ownDzEval.statusPillText, "✓ Own DZ");

    // B. `normal_dz_plus_6`: blocked by 16" Binoculars at (6, 16) when candidate is at (6, 9) (~5.7" gap)
    const binoBlocked = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 6,
      y: 9,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(binoBlocked.ok, false);
    assert.equal(binoBlocked.statusPillText, "✗ Anti-Infiltrator");

    // Move Binoculars far away; now `normal_dz_plus_6` at (18, 10) is LEGAL even in clear LoS of enemySpotter!
    st.units[enemyBino.id] = { x: 34, y: 34, z: 0, rot: 180, markers: {}, flags: ["ooa"] };
    const normBandEval = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 10,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(normBandEval.ok, true);
    assert.equal(normBandEval.tier, "normal_dz_plus_6");
    assert.equal(normBandEval.deployedViaSpecialInfiltrator, false);

    // Test Red Brigade Guard Dog (16") and Trench Companion: Guardian (12")
    st.units[enemyGuardDog.id] = { x: 18, y: 24, z: 0, rot: 180, markers: {}, flags: [] }; // ~12.7" from (18, 10)
    const dogBlocked = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 10,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(dogBlocked.ok, false);
    assert.equal(dogBlocked.statusPillText, "✗ Anti-Infiltrator");
    st.units[enemyGuardDog.id].flags = ["ooa"];

    st.units[enemyGuardian.id] = { x: 18, y: 20, z: 0, rot: 180, markers: {}, flags: [] }; // ~8.7" from (18, 10)
    const guardianBlocked = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 10,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(guardianBlocked.ok, false);
    assert.equal(guardianBlocked.statusPillText, "✗ Anti-Infiltrator");
    st.units[enemyGuardian.id].flags = ["ooa"];

    // C. `special_board_wide`: Visible at (8, 18) -> rejected with `✗ Visible to [SPT]`
    const visibleEval = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 8,
      y: 18,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(visibleEval.ok, false);
    assert.equal(visibleEval.statusPillText, "✗ Visible to [SPT]");

    // D. `special_board_wide`: Hidden behind wall_los at (18, 18) (>8" from enemySpotter at (18,30), >8" from obj_1 at x=[26..30]) -> LEGAL!
    // Wait: distance from (18, 18) rim (x=18.63) to obj_1 left edge (x=26) is 7.37" (< 8" Hunt for Heroes buffer!) -> rejected by 8" buffer, ACCEPTED by 3" High Ground buffer!
    const obj8Blocked = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 18,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(obj8Blocked.ok, false);
    assert.equal(obj8Blocked.statusPillText, '✗ <8" from Objective');

    const obj3Allowed = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 18,
      y: 18,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 3,
    });
    assert.equal(obj3Allowed.ok, true);
    assert.equal(obj3Allowed.tier, "special_board_wide");
    assert.equal(obj3Allowed.deployedViaSpecialInfiltrator, true);
    assert.equal(obj3Allowed.statusPillText, '✓ Infiltrate (Hidden, ≥8")');

    // Shift left behind wall to (16, 18): rim x=16.63 -> 9.37" from obj_1 left edge (26) -> LEGAL in Scenario II too!
    const hiddenLegal = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 16,
      y: 18,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(hiddenLegal.ok, true);
    assert.equal(hiddenLegal.tier, "special_board_wide");
    assert.equal(hiddenLegal.deployedViaSpecialInfiltrator, true);

    // E. <8" from enemy behind wall: move enemySpotter to (16, 25) (~5.7" gap across wall) -> rejected `<8" from [SPT]`
    st.units[enemySpotter.id] = { x: 16, y: 25, z: 0, rot: 180, markers: {}, flags: [] };
    const tooClose = evaluateInfiltratorDeployment({
      state: st,
      ruleset: v1_0Ruleset,
      profile: infil,
      x: 16,
      y: 18,
      infiltratorMode: "special",
      specialObjectiveBufferInches: 8,
    });
    assert.equal(tooClose.ok, false);
    assert.equal(tooClose.statusPillText, '✗ <8" from [SPT]');
  });
});

/* ============================================================================
 * 3. Post-Deploy Secret Intel (SELECT_SCENARIO_POST_DEPLOY), Undo & Bot Picker
 * ========================================================================== */

describe("M7B Deliverable 3 — Post-Deploy Secret Intel (II & XI), Ctrl+Z & Bot Auto-Pick", () => {
  it("transitions cleanly to post_deploy_secret, validates Marks & Assets, supports Ctrl+Z, and runs Sparring Bot auto-pick", () => {
    const desc = getScenarioDescriptor("hunt_for_heroes");
    const sElite = makeUnit("s_e1", "SE1", "south", { keywords: ["ELITE", "LEADER"], ducats: 90 });
    const sTroop = makeUnit("s_t1", "ST1", "south", { ducats: 40 });
    const nElite1 = makeUnit("n_e1", "NE1", "north", { keywords: ["ELITE", "LEADER"], ducats: 110 });
    const nElite2 = makeUnit("n_e2", "NE2", "north", { keywords: ["ELITE"], ducats: 80 });

    const st = makeMatchForScenario("hunt_for_heroes", {
      southProfiles: [sElite, sTroop],
      northProfiles: [nElite1, nElite2],
      controllers: { south: "human", north: "ai" },
    });
    resolveDzChoiceAndStartDeployment(st, v1_0Ruleset, desc);

    // Deploy all 4 units
    let cur = st;
    for (const [uid, x, y] of [
      ["s_e1", 10, 3],
      ["n_e1", 10, 33],
      ["s_t1", 18, 3],
      ["n_e2", 18, 33],
    ] as const) {
      const side = cur.scenarioState!.deployment!.nextSide;
      const targetId = side === "south" ? (cur.units.s_e1 ? "s_t1" : "s_e1") : cur.units.n_e1 ? "n_e2" : "n_e1";
      const pos = targetId === "s_e1" ? [10, 3] : targetId === "s_t1" ? [18, 3] : targetId === "n_e1" ? [10, 33] : [18, 33];
      const res = applyMatchAction(
        cur,
        { type: "deploy_unit", side, unitId: targetId, x: pos[0], y: pos[1] },
        v1_0Ruleset,
        desc
      );
      assert.equal(res.ok, true, `${uid}: ${res.ok ? "" : res.reason}`);
      cur = res.state;
    }

    assert.equal(cur.scenarioState?.phase, "post_deploy_secret");
    assert.equal(getAwaitingSide(cur, v1_0Ruleset), "south");

    // Validation rejects non-ELITE Asset or empty Marks when enemy ELITEs exist
    const badAsset = applyMatchAction(
      cur,
      { type: SELECT_SCENARIO_POST_DEPLOY, side: "south", assetUnitId: "s_t1", markUnitIds: ["n_e1"] },
      v1_0Ruleset,
      desc
    );
    assert.equal(badAsset.ok, false);

    const badMarks = applyMatchAction(
      cur,
      { type: SELECT_SCENARIO_POST_DEPLOY, side: "south", assetUnitId: "s_e1", markUnitIds: [] },
      v1_0Ruleset,
      desc
    );
    assert.equal(badMarks.ok, false);

    // EngineStore Ctrl+Z round-trip on South secret intel lock
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
    store.replaceMatchState(cur);
    store.setHighlightedObjectiveId("obj_3");
    assert.equal(store.getHighlightedObjectiveId(), "obj_3");

    const southLock = applyMatchAction(
      store.getState(),
      {
        type: SELECT_SCENARIO_POST_DEPLOY,
        side: "south",
        assetUnitId: "s_e1",
        markUnitIds: ["n_e1", "n_e2"],
      },
      v1_0Ruleset,
      desc
    );
    assert.equal(southLock.ok, true);
    store.replaceMatchState(southLock.state);
    assert.equal(store.getState().scenarioState?.postDeploySecret?.completedSides.south, true);
    assert.equal(getAwaitingSide(store.getState(), v1_0Ruleset), "north");

    // Undo reverts South's secret intel lock cleanly!
    store.undo();
    assert.equal(store.getState().scenarioState?.postDeploySecret?.completedSides.south, false);
    store.redo();
    assert.equal(store.getState().scenarioState?.postDeploySecret?.completedSides.south, true);

    // Sparring Bot (North) deterministically picks Secret Intel and advances to Turn 1 Initiative
    const botDecision = chooseNextMatchAction(store.getState(), "north", {
      ruleset: v1_0Ruleset,
      descriptor: desc,
    });
    assert.equal(botDecision.packet.type, SELECT_SCENARIO_POST_DEPLOY);
    const northLock = applyMatchAction(
      store.getState(),
      botDecision.packet,
      v1_0Ruleset,
      desc
    );
    assert.equal(northLock.ok, true);
    store.replaceMatchState(northLock.state);
    assert.equal(store.getState().scenarioState?.phase, "initiative");
    // Guard #2: exiting post_deploy_secret automatically clears transient highlightedObjectiveId!
    assert.equal(store.getHighlightedObjectiveId(), null);

    // Verify Bot secret remains unrevealed until Deed or Game Over
    assert.equal(isSecretKeyRevealed(store.getState(), "north:asset"), false);
    assert.equal(isSecretKeyRevealed(store.getState(), "north:marks"), false);

    // Deterministic check on chooseBotHuntForHeroesSecret & chooseBotHighGroundSecret
    const botPickA = chooseBotHuntForHeroesSecret(cur, v1_0Ruleset, "north");
    const botPickB = chooseBotHuntForHeroesSecret(cur, v1_0Ruleset, "north");
    assert.deepEqual(botPickA, botPickB);
    assert.equal(botPickA.assetUnitId, "n_e1");
    assert.deepEqual(botPickA.markUnitIds, ["s_e1"]);
  });

  it("highlights Scenario XI Top Priority Objective on canvas overlay and clears on phase exit", () => {
    const hgGen = generateMap({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      scenarioLayout: "the_high_ground",
      seed: 8301,
      ruleset: v1_0Ruleset,
    });
    const desc = getScenarioDescriptor("the_high_ground");
    const st = makeMatchForScenario("the_high_ground", {
      southProfiles: [makeUnit("s1", "S1", "south")],
      northProfiles: [makeUnit("n1", "N1", "north")],
      terrain: hgGen.terrain,
      scenarioMarkers: hgGen.scenarioMarkers,
    });
    st.scenarioState!.phase = "post_deploy_secret";
    st.scenarioState!.postDeploySecret = {
      completedSides: { south: false, north: false },
      selections: { south: null, north: null },
      revealedKeys: [],
    };
    st.units.s1 = { x: 18, y: 3, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 18, y: 33, z: 0, rot: 180, markers: {}, flags: [] };

    const overlay = buildScenarioCanvasOverlaySpec(st, v1_0Ruleset, desc, null, null, {
      highlightedObjectiveId: "obj_3",
    });
    assert.ok(overlay);
    const obj3 = overlay.objectives.find((o) => o.objectiveId === "obj_3");
    assert.equal(obj3?.highlighted, true);
    assert.equal(obj3?.badgeNote, "★ PRIORITY");

    const botObjPick = chooseBotHighGroundSecret(st, v1_0Ruleset, "north");
    assert.ok(
      overlay.objectives.some((o) => o.objectiveId === botObjPick.priorityObjectiveId)
    );
  });
});

/* ============================================================================
 * 4. Full RAW v1.1 Scoring & Deeds Tests (Scenarios II, IX, XI, XII)
 * ========================================================================== */

describe("M7B Deliverable 4 — RAW v1.1 Scoring, Elevation Control & Deeds", () => {
  it("Scenario II (Hunt for Heroes): 1\" proximity + control VPs, Marks & Assets EOG, Sharpshooter (Cover+LR+Shotgun vs Ignore LR/Fall), Linebreaker (Normal vs Special Infil)", () => {
    const desc = getScenarioDescriptor("hunt_for_heroes");
    const hooks = desc.buildLifecycleHooks();

    const sAsset = makeUnit("s_asset", "SA", "south", { keywords: ["ELITE", "LEADER"] });
    const sSniper = makeUnit("s_snp", "SN", "south", { keywords: [] });
    const nMark1 = makeUnit("n_m1", "NM1", "north", { keywords: ["ELITE", "LEADER"] });
    const nMark2 = makeUnit("n_m2", "NM2", "north", { keywords: ["ELITE"] });

    const obj1 = makeRectTerrain("o1_t", 18, 18, 4, 4, { objectiveId: "obj_1", tags: ["cover"] });
    const coverWall = makeRectTerrain("cw", 18, 8.6, 4, 0.8, {
      floorZ: 0,
      blockingZ: 1.0,
      tags: ["cover", "blocking", "non_standable"],
    });

    const st = makeMatchForScenario("hunt_for_heroes", {
      southProfiles: [sAsset, sSniper],
      northProfiles: [nMark1, nMark2],
      terrain: [obj1, coverWall],
      scenarioMarkers: [
        { id: "obj_1", label: "Obj 1", kind: "objective", x: 18, y: 18, z: 0, controlledBy: "neutral" },
      ],
    });
    st.units.s_asset = { x: 18, y: 18, z: 0, rot: 0, markers: {}, flags: [] }; // On Obj 1 (controls + within 1")
    st.units.s_snp = { x: 18, y: 7.4, z: 0, rot: 0, markers: {}, flags: [] }; // Behind coverWall (in directional cover from North!)
    st.units.n_m1 = { x: 18, y: 20.9, z: 0, rot: 180, markers: {}, flags: [] }; // Within 1" of Obj 1 edge (y=20 -> rim 20.9-0.63=20.27 <= 1.0"), NOT on Obj 1
    st.units.n_m2 = { x: 26, y: 30, z: 0, rot: 180, markers: {}, flags: [] };
    st.scenarioState!.phase = "post_deploy_secret";
    st.scenarioState!.postDeploySecret = {
      completedSides: { south: false, north: false },
      selections: { south: null, north: null },
      revealedKeys: [],
    };
    assert.equal(
      commitScenarioPostDeployChoice(st, v1_0Ruleset, desc, "south", {
        assetUnitId: "s_asset",
        markUnitIds: ["n_m1", "n_m2"],
      }).ok,
      true
    );
    assert.equal(
      commitScenarioPostDeployChoice(st, v1_0Ruleset, desc, "north", {
        assetUnitId: "n_m1",
        markUnitIds: ["s_asset"],
      }).ok,
      true
    );
    st.scenarioState!.phase = "activation";

    // Turn-end scoring check: South gets +1 (within 1") + +1 (control) = 2 VP; North gets +1 (within 1") + 0 (control) = 1 VP!
    const turnScore = desc.evaluateTurnEndScoring!(st, v1_0Ruleset);
    assert.equal(turnScore.southVp, 2);
    assert.equal(turnScore.northVp, 1);

    // Negative Sharpshooter #1: IGNORE LONG RANGE (`usedLongRangeModifier: false`) does NOT trigger Sharpshooter
    const before1 = structuredClone(st);
    st.units.n_m2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: before1,
      ruleset: v1_0Ruleset,
      attackerId: "s_snp",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n_m2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "c1",
        timestamp: 1,
        turn: 1,
        kind: "shoot",
        attackerId: "s_snp",
        attackerLabel: "[SN]",
        weaponOrSpellLabel: "Sniper Rifle",
        targetLabel: "[NM2]",
        isRangedAttack: true,
        usedLongRangeModifier: false, // IGNORE LONG RANGE!
        targets: [
          {
            unitId: "n_m2",
            code: "NM2",
            name: "NM2",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
            notes: [],
          },
        ],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_sharpshooter, undefined);

    // Negative Sharpshooter #2: Ledge-Fall OoA (`directAttackOoA: false`) does NOT trigger Sharpshooter
    st.units.n_m2.flags = [];
    const before2 = structuredClone(st);
    st.units.n_m2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: before2,
      ruleset: v1_0Ruleset,
      attackerId: "s_snp",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n_m2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "c2",
        timestamp: 2,
        turn: 1,
        kind: "shoot",
        attackerId: "s_snp",
        attackerLabel: "[SN]",
        weaponOrSpellLabel: "Shotgun",
        targetLabel: "[NM2]",
        isRangedAttack: true,
        usedLongRangeModifier: true,
        targets: [
          {
            unitId: "n_m2",
            code: "NM2",
            name: "NM2",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: false,
            fallCausedOoA: true,
            notes: [],
          },
        ],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_sharpshooter, undefined);

    // Negative Sharpshooter #3: Attacker NOT in Cover (moved to open ground x=5, y=7.4) -> fails even if target is near cover!
    st.units.n_m2.flags = [];
    st.units.s_snp.x = 5;
    const before3 = structuredClone(st);
    st.units.n_m2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: before3,
      ruleset: v1_0Ruleset,
      attackerId: "s_snp",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n_m2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "c3",
        timestamp: 3,
        turn: 1,
        kind: "shoot",
        attackerId: "s_snp",
        attackerLabel: "[SN]",
        weaponOrSpellLabel: "Shotgun",
        targetLabel: "[NM2]",
        isRangedAttack: true,
        usedLongRangeModifier: true,
        targets: [
          {
            unitId: "n_m2",
            code: "NM2",
            name: "NM2",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
            notes: [],
          },
        ],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_sharpshooter, undefined);

    // Positive Sharpshooter: Attacker behind coverWall (x=18, y=7.4) with Long-Range SHOTGUN direct OoA vs ELITE!
    st.units.n_m2.flags = [];
    st.units.s_snp.x = 18;
    const before4 = structuredClone(st);
    st.units.n_m2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: before4,
      ruleset: v1_0Ruleset,
      attackerId: "s_snp",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n_m2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "c4",
        timestamp: 4,
        turn: 1,
        kind: "shoot",
        attackerId: "s_snp",
        attackerLabel: "[SN]",
        weaponOrSpellLabel: "Shotgun",
        targetLabel: "[NM2]",
        isRangedAttack: true,
        usedLongRangeModifier: true,
        targets: [
          {
            unitId: "n_m2",
            code: "NM2",
            name: "NM2",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
            notes: [],
          },
        ],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_sharpshooter?.side, "south");

    // Linebreaker: Special Infiltrator Asset disqualified; Normal-deployed Asset succeeds and auto-reveals Asset!
    st.units.s_asset = { x: 18, y: 33, z: 0, rot: 0, markers: {}, flags: [] }; // In North DZ
    hooks.onUnitDeployed!({ draft: st, ruleset: v1_0Ruleset, unitId: "s_asset", deployedViaSpecialInfiltrator: true });
    hooks.onActivationEnded!({ draft: st, ruleset: v1_0Ruleset, unitId: "s_asset" });
    assert.equal(st.scenarioState!.claimedDeeds.gd_linebreaker, undefined);

    hooks.onUnitDeployed!({ draft: st, ruleset: v1_0Ruleset, unitId: "s_asset", deployedViaSpecialInfiltrator: false });
    hooks.onActivationEnded!({ draft: st, ruleset: v1_0Ruleset, unitId: "s_asset" });
    assert.equal(st.scenarioState!.claimedDeeds.gd_linebreaker?.side, "south");
    assert.equal(isSecretKeyRevealed(st, "south:asset"), true);

    // High Risk, High Reward + Kill their Leaders when s_asset kills final mark n_m1
    const before5 = structuredClone(st);
    st.units.n_m1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: before5,
      ruleset: v1_0Ruleset,
      attackerId: "s_asset",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n_m1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "c5",
        timestamp: 5,
        turn: 1,
        kind: "fight",
        attackerId: "s_asset",
        attackerLabel: "[SA]",
        weaponOrSpellLabel: "Sword",
        targetLabel: "[NM1]",
        isMeleeAttack: true,
        targets: [
          {
            unitId: "n_m1",
            code: "NM1",
            name: "NM1",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
            notes: [],
          },
        ],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_highriskhighreward?.side, "south");
    assert.equal(st.scenarioState!.claimedDeeds.gd_killtheirleaders?.side, "south");
    assert.equal(isSecretKeyRevealed(st, "south:marks"), true);

    // End of Game Bonus VP: South killed 2 enemy Marks (+4 VP) & friendly Asset survived (+3 VP) = +7 VP! North gets 0 (Asset dead, Mark alive).
    const eog = desc.evaluateEndOfGameBonusVp!(st, v1_0Ruleset);
    assert.equal(eog.southBonus, 7);
    assert.equal(eog.northBonus, 0);
  });

  it("Scenario IX (Fields of Glory): No Escape, Personal Revenge, Risk It All, Elite Hunter (+2 VP), Trench Raider (+3 VP)", () => {
    const fogMap = generateMap({
      board: { width: 36, height: 36 },
      archetype: "trench_lines",
      symmetry: "rotational_180",
      scenarioLayout: "fields_of_glory",
      seed: 8501,
      ruleset: v1_0Ruleset,
    });
    const desc = getScenarioDescriptor("fields_of_glory");
    const hooks = desc.buildLifecycleHooks();

    const s1 = makeUnit("s1", "S1", "south", { keywords: ["ELITE"] });
    const s2 = makeUnit("s2", "S2", "south");
    const n1 = makeUnit("n1", "N1", "north", { keywords: ["ELITE"] });
    const n2 = makeUnit("n2", "N2", "north", { keywords: ["ELITE"] });

    // Place a solid LoS-blocking wall for No Escape test alongside the generated trench_lines terrain
    const losWall = makeRectTerrain("fog_wall", 18, 18, 8, 1.5, {
      floorZ: 4.5,
      blockingZ: 4.5,
      tags: ["impassable", "blocking", "cover"],
    });
    const st = makeMatchForScenario("fields_of_glory", {
      southProfiles: [s1, s2],
      northProfiles: [n1, n2],
      terrain: [...fogMap.terrain, losWall],
      archetype: "trench_lines",
    });
    st.scenarioState!.phase = "activation";
    st.units.s1 = { x: 18, y: 15, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.s2 = { x: 8, y: 8, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 18, y: 21, z: 0, rot: 180, markers: {}, flags: [] }; // Blocked from s1 by fog_wall!
    st.units.n2 = { x: 28, y: 32, z: 0, rot: 180, markers: {}, flags: [] };

    // 1. No Escape: Activation starts with n1 out of LoS -> s1 charges around wall into 1" of n1
    hooks.onActivationStarted!({ draft: st, ruleset: v1_0Ruleset, unitId: "s1" });
    const beforeCharge = structuredClone(st);
    st.units.s1 = { x: 18, y: 19.6, z: 0, rot: 0, markers: {}, flags: [] };
    hooks.onUnitMoveCommitted!({
      draft: st,
      before: beforeCharge,
      ruleset: v1_0Ruleset,
      unitId: "s1",
      mode: "charge",
      spentInches: 6,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_noescape?.side, "south");

    // 2. Risk It All: 1 pass is not enough; 2 passes in same Activation claims +2 VP!
    hooks.onRiskyRollPassed!({ draft: st, ruleset: v1_0Ruleset, unitId: "s1", sourceLabel: "Dash" });
    assert.equal(st.scenarioState!.claimedDeeds.gd_riskitall, undefined);
    hooks.onRiskyRollPassed!({ draft: st, ruleset: v1_0Ruleset, unitId: "s1", sourceLabel: "Climb" });
    assert.equal(st.scenarioState!.claimedDeeds.gd_riskitall?.side, "south");
    assert.equal(st.scenarioState!.claimedDeeds.gd_riskitall?.vp, 2);

    // 3. Personal Revenge: n1 first kills s2; then s1 kills n1 WITHOUT Bloodbath (no claim); then WITH Bloodbath (claims +2 VP!)
    const beforeN1Kill = structuredClone(st);
    st.units.s2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeN1Kill,
      ruleset: v1_0Ruleset,
      attackerId: "n1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "s2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "r0",
        timestamp: 1,
        turn: 1,
        kind: "fight",
        attackerId: "n1",
        attackerLabel: "[N1]",
        weaponOrSpellLabel: "Axe",
        targetLabel: "[S2]",
        isMeleeAttack: true,
        targets: [{ unitId: "s2", code: "S2", name: "S2", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });

    const beforeNonBb = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeNonBb,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "r1",
        timestamp: 2,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Sword",
        targetLabel: "[N1]",
        isMeleeAttack: true,
        targets: [{ unitId: "n1", code: "N1", name: "N1", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, usedBloodbath: false, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_personalrevenge, undefined);

    st.units.n1.flags = [];
    const beforeBb = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeBb,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "r2",
        timestamp: 3,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Sword",
        targetLabel: "[N1]",
        isMeleeAttack: true,
        targets: [{ unitId: "n1", code: "N1", name: "N1", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, usedBloodbath: true, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_personalrevenge?.side, "south");
    assert.equal(st.scenarioState!.claimedDeeds.gd_personalrevenge?.vp, 2);

    // 4. Trench Raider (+3 VP): place s1 inside an eligible north_band trench section with n2 within 1" (blocked), then move n2 away (claimed!)
    const eligible = listTrenchRaiderEligibleSections(fogMap.terrain, 6, 36);
    const northSec = eligible.find((sec) => sec.band === "north_band" && sec.lengthInches >= 6);
    assert.ok(northSec, "Expected >=1 north_band Trench Raider section");
    const firstPiece = fogMap.terrain.find((t) => t.id === northSec.pieceIds[0])!;
    const cx = firstPiece.points.reduce((a, b) => a + b.x, 0) / firstPiece.points.length;
    const cy = firstPiece.points.reduce((a, b) => a + b.y, 0) / firstPiece.points.length;

    st.units.s1 = { x: cx, y: cy, z: firstPiece.floorZ, rot: 0, markers: {}, flags: [] };
    st.units.n2 = { x: cx + 0.5, y: cy, z: firstPiece.floorZ, rot: 180, markers: {}, flags: [] };
    hooks.onUnitMarkersOrFlagsChanged!({ draft: st, before: st, ruleset: v1_0Ruleset });
    assert.equal(st.scenarioState!.claimedDeeds.gd_trenchraider, undefined, "Enemy within 1\" blocks Trench Raider");

    st.units.n2 = { x: 2, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    hooks.onUnitMarkersOrFlagsChanged!({ draft: st, before: st, ruleset: v1_0Ruleset });
    assert.equal(st.scenarioState!.claimedDeeds.gd_trenchraider?.side, "south");
    assert.equal(st.scenarioState!.claimedDeeds.gd_trenchraider?.vp, 3);

    // Total South Deeds VP = No Escape (1) + Risk It All (2) + Personal Revenge (2) + Trench Raider (3) = 8 VP!
    assert.equal(st.deedsVp.south, 8);
  });

  it("Scenario XI (The High Ground): Highest-Z control override, same-Spire +6 VP, repeatable Diving Charge +1 VP, Down with You, Back to the Mud, Castle Raider, King of the Hill", () => {
    const hgGen = generateMap({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      scenarioLayout: "the_high_ground",
      seed: 8301,
      ruleset: v1_0Ruleset,
    });
    const desc = getScenarioDescriptor("the_high_ground");
    const hooks = desc.buildLifecycleHooks();

    const s1 = makeUnit("s1", "S1", "south");
    const n1 = makeUnit("n1", "N1", "north");
    const n2 = makeUnit("n2", "N2", "north");

    const st = makeMatchForScenario("the_high_ground", {
      southProfiles: [s1],
      northProfiles: [n1, n2],
      terrain: hgGen.terrain,
      scenarioMarkers: hgGen.scenarioMarkers,
    });
    st.scenarioState!.phase = "post_deploy_secret";
    st.scenarioState!.postDeploySecret = {
      completedSides: { south: false, north: false },
      selections: { south: null, north: null },
      revealedKeys: [],
    };
    // Both sides secretly pick Central Spire `obj_3`!
    assert.equal(
      commitScenarioPostDeployChoice(st, v1_0Ruleset, desc, "south", {
        priorityObjectiveId: "obj_3",
      }).ok,
      true
    );
    assert.equal(
      commitScenarioPostDeployChoice(st, v1_0Ruleset, desc, "north", {
        priorityObjectiveId: "obj_3",
      }).ok,
      true
    );
    st.scenarioState!.phase = "activation";

    // 1. Highest-Z control override: 1 South model on Citadel Crown (z=7.5") beats 2 North models on Tier-1 Terrace (z=2.5")!
    st.units.s1 = { x: 18, y: 18, z: 7.5, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 15.2, y: 18, z: 2.5, rot: 180, markers: {}, flags: [] };
    st.units.n2 = { x: 20.8, y: 18, z: 2.5, rot: 180, markers: {}, flags: [] };
    const objs1 = desc.evaluateObjectives(st, v1_0Ruleset);
    const spire1 = objs1.find((o) => o.objectiveId === "obj_3")!;
    assert.equal(spire1.controlledBy, "south", "Highest-Z model must beat outnumbered lower-terrace models");

    // Equal-Z fallback to model count: drop s1 to z=2.5" -> North (2 vs 1) takes control!
    st.units.s1.z = 2.5;
    const spire2 = desc.evaluateObjectives(st, v1_0Ruleset).find((o) => o.objectiveId === "obj_3")!;
    assert.equal(spire2.controlledBy, "north", "Equal-Z tie must fall back to model count");
    st.units.s1.z = 7.5; // Restore South control of obj_3

    // 2. Same-Spire Top Priority End-of-Game Bonus: South controls obj_3 -> +3 (own) + +3 (enemy) = +6 VP!
    const eogPreview = desc.evaluateEndOfGameBonusVp!(structuredClone(st), v1_0Ruleset);
    assert.equal(eogPreview.southBonus, 6);
    assert.equal(eogPreview.northBonus, 0);

    // 3. Down with You: South on 5.0" Butte (obj_1 at 8,14) shoots North on taller 7.5" Citadel Spire (obj_3 at 18,18) -> claims!
    // First test negative: shooting from taller 7.5" Spire DOWN to shorter 5.0" Butte -> does NOT claim!
    st.units.s1 = { x: 18, y: 18, z: 7.5, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 8, y: 14, z: 5.0, rot: 180, markers: {}, flags: [] };
    const beforeDownNeg = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeDownNeg,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "hg_dwn_neg",
        timestamp: 1,
        turn: 1,
        kind: "shoot",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Rifle",
        targetLabel: "[N1]",
        isRangedAttack: true,
        targets: [{ unitId: "n1", code: "N1", name: "N1", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_downwithyou, undefined);

    // Positive Down with You: s1 on obj_1 (8,14, 5.0") shoots n1 on taller obj_3 (18,18, 7.5")
    st.units.n1 = { x: 18, y: 18, z: 7.5, rot: 180, markers: {}, flags: [] };
    st.units.s1 = { x: 8, y: 14, z: 5.0, rot: 0, markers: {}, flags: [] };
    const beforeDownPos = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeDownPos,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "shoot",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "hg_dwn_pos",
        timestamp: 2,
        turn: 1,
        kind: "shoot",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Rifle",
        targetLabel: "[N1]",
        isRangedAttack: true,
        targets: [{ unitId: "n1", code: "N1", name: "N1", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_downwithyou?.side, "south");

    // 4. Repeatable +1 VP Diving Charge kills + Death From Above + Castle Raider + Back to the Mud
    st.units.n1 = { x: 18, y: 18, z: 7.5, rot: 180, markers: {}, flags: [] };
    st.units.n2 = { x: 18, y: 18, z: 7.5, rot: 180, markers: {}, flags: [] };
    const beforeDive1 = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeDive1,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "hg_dive1",
        timestamp: 3,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Sword",
        targetLabel: "[N1]",
        isMeleeAttack: true,
        usedDivingCharge: true,
        usedDefendedObstacle: true,
        targets: [{ unitId: "n1", code: "N1", name: "N1", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.vp.south, 1, "1st Diving Charge kill awards +1 VP");
    assert.equal(st.scenarioState!.claimedDeeds.gd_deathfromabove?.side, "south");
    assert.equal(st.scenarioState!.claimedDeeds.gd_castleraider?.side, "south");

    // 2nd Diving Charge kill repeats +1 VP (vp.south = 2) and Back to the Mud triggers on Fall OoA from Objective!
    const beforeDive2 = structuredClone(st);
    st.units.n2.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeDive2,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: {
        id: "hg_dive2",
        timestamp: 4,
        turn: 1,
        kind: "fight",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Sword",
        targetLabel: "[N2]",
        isMeleeAttack: true,
        usedDivingCharge: true,
        targets: [{ unitId: "n2", code: "N2", name: "N2", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, fallCausedOoA: true, notes: [] }],
      } as CombatLogEntry,
    });
    assert.equal(st.vp.south, 2, "2nd Diving Charge kill repeats +1 VP");
    assert.equal(st.scenarioState!.claimedDeeds.gd_backtothemud?.side, "south");

    // 5. King of the Hill (Guard #4: registers all 5 Objectives via traversed move path waypoints!)
    // Revive n2 so game doesn't end on wipe while testing path traversal
    st.units.n2.flags = [];
    st.scenarioState!.phase = "activation";
    const beforeTraverse = structuredClone(st);
    st.units.s1 = { x: 28, y: 22, z: 5.0, rot: 0, markers: {}, flags: [] };
    hooks.onUnitMoveCommitted!({
      draft: st,
      before: beforeTraverse,
      ruleset: v1_0Ruleset,
      unitId: "s1",
      mode: "move",
      spentInches: 10,
      pathPoints: [
        { x: 8, y: 14 },
        { x: 28, y: 14 },
        { x: 18, y: 18 },
        { x: 8, y: 22 },
        { x: 28, y: 22 },
      ],
    });
    assert.equal(st.scenarioState!.claimedDeeds.gd_kingofthehill?.side, "south");
  });

  it("Scenario XII (Great War): To the Death! (0 Morale, no Flee), 0 Deeds even for Envy, mixed Ducat+Glory bounty math", () => {
    const desc = getScenarioDescriptor("great_war");
    const hooks = desc.buildLifecycleHooks();

    // Mixed Ducat+Glory bounty formula checks (Rulebook p. 98)
    assert.equal(
      computeGreatWarUnitBounty(null, v1_0Ruleset, makeUnit("b1", "B1", "north", { ducats: 100, glory: 6 })).vp,
      28 // 100/10 = 10 + 6*3 = 18 -> 28
    );
    assert.equal(
      computeGreatWarUnitBounty(null, v1_0Ruleset, makeUnit("b2", "B2", "north", { ducats: 35, glory: 0 })).vp,
      4 // ceil(35/10) = 4
    );
    assert.equal(
      computeGreatWarUnitBounty(null, v1_0Ruleset, makeUnit("b3", "B3", "north", { ducats: 75, glory: 2 })).vp,
      14 // ceil(75/10) = 8 + 2*3 = 6 -> 14
    );

    // Guard #4: Black Klismos of Envy with 2 Hell Knights STILL gets 0 Glorious Deeds in Great War!
    const hk1 = makeUnit("hk1", "HK1", "south", { modelId: "md_hellknight", ducats: 110 });
    const hk2 = makeUnit("hk2", "HK2", "south", { modelId: "md_hellknight", ducats: 110 });
    const n1 = makeUnit("n1", "N1", "north", { ducats: 100, glory: 6 }); // 28 VP
    const n2 = makeUnit("n2", "N2", "north", { ducats: 35, glory: 0 }); // 4 VP

    const st = makeMatchForScenario("great_war", {
      southProfiles: [hk1, hk2],
      northProfiles: [n1, n2],
      southFaction: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      archetype: "decimated_ruins",
    });
    assert.deepEqual(desc.resolveActiveGloriousDeeds(st, v1_0Ruleset), []);

    st.scenarioState!.phase = "activation";
    st.units.hk1 = { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.hk2 = { x: 14, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 10, y: 20, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n2 = { x: 14, y: 20, z: 0, rot: 180, markers: {}, flags: [] };

    // Take n1 OoA -> South immediately scores +28 VP (idempotent, never double-counted)
    const beforeKill = structuredClone(st);
    st.units.n1.flags.push("ooa");
    hooks.onCombatSubAttackCommitted!({
      draft: st,
      before: beforeKill,
      ruleset: v1_0Ruleset,
      attackerId: "hk1",
      actionMode: "fight",
      unitDeltas: [{ unitId: "n1", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
    });
    assert.equal(st.vp.south, 28);
    hooks.onUnitMarkersOrFlagsChanged!({ draft: st, before: st, ruleset: v1_0Ruleset });
    assert.equal(st.vp.south, 28, "Kill-cost VP must never double-count");

    // To the Death!: Morale Phase skips Morale Checks & blocks Flee/Retreat
    beginMoralePhase(st, v1_0Ruleset, desc);
    assert.equal(st.scenarioState!.phase, "morale");
    assert.equal(st.scenarioState!.moralePhase?.checkedSides.south, true);
    assert.equal(st.scenarioState!.moralePhase?.checkedSides.north, true);

    const fleeAttempt = resolveSideMoraleCheck(st, v1_0Ruleset, desc, {
      side: "north",
      mode: "sound_retreat",
    });
    assert.equal(fleeAttempt.ok, false);

    // Turn advances cleanly without Morale rolls
    const adv = scoreTurnObjectivesAndAdvance(st, v1_0Ruleset, desc);
    assert.equal(adv.ok, true);
    assert.equal(st.turn, 2);
    assert.equal(st.vp.south, 28);
  });
});

/* ============================================================================
 * 5. Multi-Scenario Headless MatchFuzzer Smoke Run (All 5 Registered Scenarios)
 * ========================================================================== */

describe("M7B Deliverable 5 — Multi-Scenario Headless Fuzzer Smoke Run (5/5 Scenarios)", () => {
  it("runs deterministic headless matches across all 5 registered Bucket A scenarios with 0 hangs, 0 errors & replay parity", () => {
    const scenarios = listRegisteredScenarios();
    for (let i = 0; i < scenarios.length; i++) {
      const desc = scenarios[i];
      const res = runHeadlessFuzzMatch({
        seed: 9101 + i * 19,
        scenarioId: desc.id,
        archetype: desc.defaultArchetype,
        symmetry: "rotational_180",
        boardSize: 36,
        southPresetId: "new_antioch_800",
        northPresetId: "court_pride_800",
        verifyReplayParity: true,
        ruleset: v1_0Ruleset,
      });
      assert.equal(
        res.ok,
        true,
        `Scenario ${desc.id} fuzzer failed: ${res.failureReason ?? "unknown"}`
      );
      assert.equal(res.finalPhase, "game_over");
      assert.equal(res.replayParityVerified, true);
      assert.ok(res.winnerSide !== null);
    }
  });
});
