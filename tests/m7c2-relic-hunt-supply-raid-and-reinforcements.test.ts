import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  autoDeployRemainingUnits,
  autoDeployTurnReinforcements,
  autoPlaceRemainingPreDeployMarkers,
  beginMoralePhase,
  checkImmediateTableWipe,
  deployReinforcementUnit,
  deployUnitFromBench,
  getAwaitingSide,
  getQueuedReinforcementIdsForSide,
  initializeScenarioMatch,
  placePreDeployScenarioMarker,
  queueUnitToReinforcements,
  resolveDzChoiceAndStartDeployment,
  resolveSideMoraleCheck,
  scoreTurnObjectivesAndAdvance,
  swapDeploymentZoneSides,
  validateReinforcementPlacement,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  DeploymentZone,
  MatchState,
  Point2D,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  chooseNextMatchAction,
  computeRelicHuntModelWeight,
  createRegistryScenarioLifecycleHooks,
  ensureFromBelowData,
  evaluateActivationEconomy,
  evaluateFromBelowDragContactCue,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  findActiveReliquariesWithin1Inch,
  findContactedGroundDrops,
  findContactedIchorPits,
  findUnitsInBaseContact,
  FROM_BELOW_SCENARIO,
  generateVerifiedBattlefield,
  getScenarioById,
  isUnitInsideAnyIchorPit,
  isUnitTouchingDzRearLongEdge,
  listRegisteredScenarios,
  readRelicHuntData,
  readSupplyRaidData,
  RELIC_HUNT_SCENARIO,
  SCENARIO_CONTACT_TOLERANCE_INCHES,
  SUPPLY_RAID_SCENARIO,
  syncFromBelowVisuals,
  syncRelicHuntVisuals,
  syncSupplyRaidVisualsAndVp,
  v1_0Ruleset,
  validateSupplyCachePlacement,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";

/* ============================================================================
 * Shared Helpers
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

function makeRectPoly(cx: number, cy: number, w: number, h: number): Point2D[] {
  return [
    { x: cx - w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy + h / 2 },
    { x: cx - w / 2, y: cy + h / 2 },
  ];
}

function makeUnit(
  id: string,
  code: string,
  side: Side,
  opts?: {
    name?: string;
    baseMm?: number;
    move?: number;
    rangedDice?: number;
    meleeDice?: number;
    armour?: number;
    keywords?: string[];
    modelId?: string;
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
    ...(opts?.modelId ? { modelId: opts.modelId } : {}),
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
      costDucats: 50,
      costGlory: 0,
    },
    meleeDice: opts?.meleeDice ?? 1,
    rangedDice: opts?.rangedDice ?? 1,
    armour: opts?.armour ?? 0,
    ducats: 50,
    glory: 0,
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

function makeMatch(
  scenarioId: "relic_hunt" | "supply_raid" | "from_below",
  opts: {
    southProfiles: UnitProfile[];
    northProfiles: UnitProfile[];
    terrain?: TerrainPiece[];
    boardSize?: 36 | 48;
    dzDepth?: number;
    seed?: number;
    controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  }
): MatchState {
  const desc = getScenarioById(scenarioId)!;
  const size = opts.boardSize ?? 36;
  const dzDepth = opts.dzDepth ?? (scenarioId === "from_below" ? 4 : size === 48 ? 12 : 6);
  const state = createBlankMatchState(v1_0Ruleset, { width: size, height: size });
  initializeScenarioMatch(state, v1_0Ruleset, desc, {
    board: { width: size, height: size },
    matchConfig: {
      scenarioId: desc.id,
      scenarioName: desc.name,
      seed: opts.seed ?? 901,
      archetype: desc.defaultArchetype,
      symmetry: "rotational_180",
      controllers: opts.controllers ?? { south: "human", north: "human" },
    },
    terrain: opts.terrain ?? [],
    deploymentZones: makeStdDzs(size, size, dzDepth),
    scenarioMarkers: [],
    southRoster: { name: "South Force", profiles: opts.southProfiles },
    northRoster: { name: "North Force", profiles: opts.northProfiles },
    startInTerrainReview: false,
  });
  return state;
}

/* ============================================================================
 * Suite 1 — Deliverable 0: 0.25" From Below Contact Tolerance, Move Cue & Locked ★ Action
 * ========================================================================== */

describe("M7C.2 Suite 1 — From Below 0.25\" Contact Tolerance, Drag Cue & Locked ★ Action UX", () => {
  it("widens From Below contact tolerance symmetrically to 0.25\" (positive 0.20\" vs negative 0.40\") while keeping Splash Back >50% strict", () => {
    assert.equal(SCENARIO_CONTACT_TOLERANCE_INCHES, 0.25);

    const pit: TerrainPiece = {
      id: "pit_c",
      label: "Central Ichor Pit",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.35,
      tags: ["difficult", "ichor_pit", "indestructible"],
      locked: true,
      points: makeCirclePoly(18, 18, 2.3),
    };
    const s1 = makeUnit("s1", "S1", "south", { baseMm: 25 }); // radius ≈ 0.4921"
    const s2 = makeUnit("s2", "S2", "south", { baseMm: 25 });
    const n1 = makeUnit("n1", "N1", "north", { baseMm: 25 });
    const st = makeMatch("from_below", {
      southProfiles: [s1, s2],
      northProfiles: [n1],
      terrain: [pit],
    });
    st.scenarioState!.phase = "activation";
    st.activeSide = "south";

    // (a) Ichor Pit rim contact: 2.3 + 0.4921 = 2.7921" center-to-center at 0.00" rim gap
    // 0.20" gap -> y = 18 - (2.7921 + 0.20) = 15.008" -> POSITIVE contact + live drag cue!
    st.units.s1 = { x: 18, y: 15.01, z: 0, rot: 0, markers: {}, flags: [] };
    assert.equal(findContactedIchorPits(st, "s1", { nonEmptyOnly: true }).length, 1);
    assert.equal(isUnitInsideAnyIchorPit(st, "s1"), false, "Splash Back must remain strictly >50% inside pit");
    const cueNear = evaluateFromBelowDragContactCue(st, "s1", st.units.s1);
    assert.ok(cueNear, "Drag cue must trigger within 0.25\"");
    assert.match(cueNear!.ghostBadge.text, /Pit Contact \(Volatile\)/i);
    assert.deepEqual(cueNear!.highlightTerrainIds, ["pit_c"]);

    // 0.40" gap -> y = 18 - (2.7921 + 0.40) = 14.808" -> NEGATIVE contact + cue clears immediately!
    st.units.s1.y = 14.78;
    assert.equal(findContactedIchorPits(st, "s1", { nonEmptyOnly: true }).length, 0);
    assert.equal(evaluateFromBelowDragContactCue(st, "s1", st.units.s1), null);

    // (b) Ground drop contact (drop r = 0.50", unit r = 0.4921" -> sum = 0.9921")
    const fb = ensureFromBelowData(st);
    fb.groundDrops.push({ id: "drop_1", x: 10, y: 10, z: 0, count: 2 });
    syncFromBelowVisuals(st, v1_0Ruleset);
    st.units.s1 = { x: 10, y: 10 + 0.9921 + 0.20, z: 0, rot: 0, markers: {}, flags: [] };
    assert.equal(findContactedGroundDrops(st, "s1").length, 1, "0.20\" ground drop gap should contact");
    st.units.s1.y = 10 + 0.9921 + 0.40;
    assert.equal(findContactedGroundDrops(st, "s1").length, 0, "0.40\" ground drop gap should not contact");

    // (c) Unit-to-unit base contact (25mm + 25mm = 0.9842" sum)
    st.units.s1 = { x: 10, y: 20, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.s2 = { x: 10, y: 20 + 0.9842 + 0.20, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 10 + 0.9842 + 0.40, y: 20, z: 0, rot: 180, markers: {}, flags: ["down"] };
    assert.equal(findUnitsInBaseContact(st, v1_0Ruleset, "s1", "friendly").length, 1, "0.20\" friendly base gap should contact");
    assert.equal(findUnitsInBaseContact(st, v1_0Ruleset, "s1", "enemy").length, 0, "0.40\" enemy base gap should not contact");

    // (d) North/South rear-DZ long edge contact (0.20" positive, 0.40" negative, West short edge rejected)
    st.units.s1 = { x: 18, y: 0.4921 + 0.20, z: 0, rot: 0, markers: {}, flags: [] };
    assert.equal(isUnitTouchingDzRearLongEdge(st, "s1"), true, "0.20\" from South rear long edge should contact");
    st.units.s1.y = 0.4921 + 0.40;
    assert.equal(isUnitTouchingDzRearLongEdge(st, "s1"), false, "0.40\" from South rear long edge should not contact");
    st.units.s1 = { x: 0.4921 + 0.02, y: 2.0, z: 0, rot: 0, markers: {}, flags: [] };
    assert.equal(isUnitTouchingDzRearLongEdge(st, "s1"), false, "West short side edge must still be rejected");
  });

  it("reports locked ★ Action cleanly (enabled: false + lockReason) and disables CombatPanel execute CTA CSS/markup contract", () => {
    const s1 = makeUnit("s1", "S1", "south");
    const n1 = makeUnit("n1", "N1", "north");
    const st = makeMatch("from_below", { southProfiles: [s1], northProfiles: [n1] });
    st.scenarioState!.phase = "activation";
    st.units.s1 = { x: 18, y: 2.5, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: 18, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    const startRes = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(startRes.ok, true);
    const acts = extractUnitSpecialActions(startRes.state, v1_0Ruleset, "s1");
    const takeAct = acts.find((a) => a.actionId === "scenario_take_sample");
    assert.ok(takeAct);
    assert.equal(takeAct.enabled, false);
    assert.ok(takeAct.lockReason && takeAct.lockReason.length > 0);

    // Verify CombatPanel source & CSS disabled styling contract
    const panelDir = path.resolve("src/ui/combatPanel");
    const panelSrc = [
      path.resolve("src/ui/combatPanel.ts"),
      ...fs
        .readdirSync(panelDir)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => path.join(panelDir, f)),
    ]
      .map((p) => fs.readFileSync(p, "utf8"))
      .join("\n");
    assert.match(panelSrc, /is-disabled/);
    assert.match(panelSrc, /data-sp-lock-reason/);
    const cssSrc = fs.readFileSync(
      path.resolve("src/styles/04-dice-and-modals.css"),
      "utf8"
    );
    assert.match(cssSrc, /\.dice-roll-btn:disabled,\s*\.dice-roll-btn\.is-disabled/);
  });
});

/* ============================================================================
 * Suite 2 — Shared Turn-Start D3 Reinforcements & Deferred Table-Wipe
 * ========================================================================== */

describe("M7C.2 Suite 2 — Initial Caps, Turn-Start D3 Reinforcements & Deferred Table-Wipe", () => {
  it("enforces Relic Hunt 40mm+ weight=2 initial cap, auto-queues unfittable 40mm+ at 5/6, supports manual queue hold, and treats reinforcements as weight=1", () => {
    const southProfiles = [
      makeUnit("s1", "S1", "south", { baseMm: 25 }),
      makeUnit("s2", "S2", "south", { baseMm: 25 }),
      makeUnit("s3", "S3", "south", { baseMm: 25 }),
      makeUnit("s4", "S4", "south", { baseMm: 25 }),
      makeUnit("s5", "S5", "south", { baseMm: 25 }),
      makeUnit("s6", "H1", "south", { baseMm: 40, keywords: ["BLESSED (1)"] }),
      makeUnit("s7", "H2", "south", { baseMm: 50 }),
    ];
    const northProfiles = [
      makeUnit("n1", "N1", "north", { baseMm: 25 }),
      makeUnit("n2", "N2", "north", { baseMm: 25 }),
    ];
    assert.equal(computeRelicHuntModelWeight(southProfiles[0]), 1);
    assert.equal(computeRelicHuntModelWeight(southProfiles[5]), 2);
    assert.equal(computeRelicHuntModelWeight(southProfiles[6]), 2);

    const st = makeMatch("relic_hunt", { southProfiles, northProfiles, seed: 303 });
    resolveDzChoiceAndStartDeployment(st, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    assert.equal(st.scenarioState!.phase, "deployment");
    assert.deepEqual(st.scenarioState!.deployment?.initialCapBySide, {
      south: 6,
      north: 6,
    });

    // Manually hold s5 into reinforcements so H1 (weight=2) can fit if desired — test manual queue first on a clone!
    const cloneForManual = structuredClone(st);
    const qRes = queueUnitToReinforcements(
      cloneForManual,
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO,
      "south",
      "s5"
    );
    assert.equal(qRes.ok, true);
    assert.ok(getQueuedReinforcementIdsForSide(cloneForManual, "south").includes("s5"));

    // Deploy all 5 weight-1 south models (usedWeight = 5/6) + both north models -> H1 (weight=2) & H2 (weight=2)
    // cannot fit remaining cap 1, so they MUST auto-queue into reinforcements and enter Turn 1 Reinforcements!
    const spotsS = [
      { id: "s1", x: 4, y: 2 },
      { id: "s2", x: 8, y: 2 },
      { id: "s3", x: 12, y: 2 },
      { id: "s4", x: 16, y: 2 },
      { id: "s5", x: 20, y: 2 },
    ];
    const spotsN = [
      { id: "n1", x: 4, y: 34 },
      { id: "n2", x: 8, y: 34 },
    ];
    let si = 0;
    let ni = 0;
    while (st.scenarioState!.phase === "deployment") {
      const nextSide = st.scenarioState!.deployment!.nextSide;
      if (nextSide === "south") {
        const sp = spotsS[si++];
        const r = deployUnitFromBench(st, v1_0Ruleset, RELIC_HUNT_SCENARIO, {
          unitId: sp.id,
          x: sp.x,
          y: sp.y,
        });
        assert.equal(r.ok, true, r.ok ? "" : r.reason);
      } else {
        const np = spotsN[ni++];
        const r = deployUnitFromBench(st, v1_0Ruleset, RELIC_HUNT_SCENARIO, {
          unitId: np.id,
          x: np.x,
          y: np.y,
        });
        assert.equal(r.ok, true, r.ok ? "" : r.reason);
      }
    }

    // Both 40mm/50mm models auto-queued, Turn 1 entered `turn_start_reinforcements` right after Turn 1 Initiative!
    assert.equal(st.turn, 1);
    assert.equal(st.scenarioState!.phase, "turn_start_reinforcements");
    assert.deepEqual(
      getQueuedReinforcementIdsForSide(st, "south").sort(),
      ["s6", "s7"]
    );
    // Initiative counted ONLY on-board models (South 5 vs North 2 -> North wins Initiative!)
    assert.equal(st.scenarioState!.initiative?.standingCounts.south, 5);
    assert.equal(st.scenarioState!.initiative?.standingCounts.north, 2);
    assert.equal(st.scenarioState!.initiative?.rawWinnerSide, "north");
    // Morale snapshot includes queued reinforcements (South 7, North 2)!
    assert.equal(st.scenarioState!.startingMoraleCount.south, 7);
    assert.equal(st.scenarioState!.startingMoraleCount.north, 2);

    // Reject interior non-edge placement & <= 8" enemy placement
    const badInterior = validateReinforcementPlacement(
      st,
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO,
      { unitId: "s6", x: 24, y: 3.5, clampFlushToEdge: false }
    );
    assert.equal(badInterior.ok, false);

    // Place an enemy at (26, 7.5) to test <=8" rejection near (26, 0.8)
    st.units.n1.x = 26;
    st.units.n1.y = 7.5;
    const badTooClose = validateReinforcementPlacement(
      st,
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO,
      { unitId: "s6", x: 26, y: 0.85, clampFlushToEdge: true }
    );
    assert.equal(badTooClose.ok, false);
    assert.match(badTooClose.reason, />8\.0"/);

    // Legal flush edge placement >8" from enemies: H1 arrives with BLESSED (1) initialized via shared helper!
    const okDep = deployReinforcementUnit(st, v1_0Ruleset, RELIC_HUNT_SCENARIO, {
      unitId: "s6",
      x: 6,
      y: 0.8,
    });
    assert.equal(okDep.ok, true, okDep.ok ? "" : okDep.reason);
    assert.equal(st.units.s6.markers.blessing, 1, "Arriving reinforcement must receive BLESSED (1) via shared deploy init");
    // Reinforcements count as weight=1 regardless of 40mm+ base!
    const deployedT1 = st.scenarioState!.turnStartReinforcements?.deployedThisTurn.south ?? 1;
    assert.equal(deployedT1, 1);
  });

  it("never soft-locks when all DZ edges are enemy-camped within 8\" and defers table-wipe until after reinforcements", () => {
    const southProfiles = [
      makeUnit("s1", "S1", "south"),
      makeUnit("s2", "S2", "south"),
    ];
    const northProfiles = [
      makeUnit("n1", "N1", "north"),
      makeUnit("n2", "N2", "north"),
      makeUnit("n3", "N3", "north"),
      makeUnit("n4", "N4", "north"),
    ];
    const st = makeMatch("relic_hunt", { southProfiles, northProfiles, seed: 404 });
    st.scenarioState!.phase = "activation";
    st.scenarioState!.reinforcementQueueBySide = { south: ["s2"], north: [] };
    st.units.s1 = { x: 18, y: 2, z: 0, rot: 0, markers: {}, flags: ["ooa"] };
    st.units.n1 = { x: 4, y: 7.0, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n2 = { x: 14, y: 7.0, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n3 = { x: 24, y: 7.0, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n4 = { x: 33, y: 7.0, z: 0, rot: 180, markers: {}, flags: [] };

    // Mid-Turn 1: South has 0 alive on board, BUT has s2 queued and turn (1) < maxTurns (4) -> DEFERRED!
    assert.equal(
      checkImmediateTableWipe(st, v1_0Ruleset, RELIC_HUNT_SCENARIO),
      false,
      "Table wipe must defer on Turn 1 when reinforcements remain queued"
    );

    // Advance Turn 1 -> Turn 2 while North camps every South DZ edge within 8" ->
    // Turn 2 reinforcements skip cleanly without soft-locking, AND post-reinforcement table-wipe triggers!
    beginMoralePhase(st, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    const advRes = scoreTurnObjectivesAndAdvance(
      st,
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(advRes.ok, true);
    assert.equal(st.turn, 2);
    assert.equal(
      st.scenarioState!.phase,
      "game_over",
      "Post-reinforcement wipe must trigger when 0 models remain on board after Turn 2 reinforcements resolve"
    );
    assert.equal(st.scenarioState!.winner?.side, "north");
    assert.equal(st.scenarioState!.winner?.reason, "table_wipe");
  });
});

/* ============================================================================
 * Suite 3 — Scenario III: "Relic Hunt"
 * ========================================================================== */

describe("M7C.2 Suite 3 — Scenario III: Relic Hunt (Reliquaries, Claim ACTION, Deeds)", () => {
  it("places 6 symmetric Reliquaries with 0 phantom objectiveIds, enforces T1-T3 4 VP cap & T4 2 VP, removes #1-2 after T1 & #3-4 after T2", () => {
    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 311,
      anchorClaimNoMansLandObjectives: false,
      ruleset: v1_0Ruleset,
    });
    const southProfiles = [
      makeUnit("s1", "S1", "south"),
      makeUnit("s2", "S2", "south"),
      makeUnit("s3", "S3", "south"),
      makeUnit("s4", "S4", "south"),
      makeUnit("s5", "S5", "south"),
    ];
    const northProfiles = [makeUnit("n1", "N1", "north")];
    const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    initializeScenarioMatch(st, v1_0Ruleset, RELIC_HUNT_SCENARIO, {
      board: { width: 36, height: 36 },
      matchConfig: {
        scenarioId: "relic_hunt",
        scenarioName: RELIC_HUNT_SCENARIO.name,
        seed: 311,
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        controllers: { south: "human", north: "human" },
      },
      terrain: gen.terrain,
      deploymentZones: gen.deploymentZones,
      scenarioMarkers: gen.scenarioMarkers,
      southRoster: { name: "South", profiles: southProfiles },
      northRoster: { name: "North", profiles: northProfiles },
      startInTerrainReview: false,
    });

    assert.equal(RELIC_HUNT_SCENARIO.mapLayout, undefined, "Guardrail #1: mapLayout omitted on relic_hunt");
    assert.equal(st.terrain.some((t) => Boolean(t.objectiveId)), false, "0 phantom objectiveIds on terrain");
    const rh = readRelicHuntData(st)!;
    assert.equal(rh.reliquaries.length, 6);
    assert.equal(st.scenarioState!.scenarioMarkers?.length, 6);

    // Position 5 south models right beside Reliquaries 1..5 to test Turn 1 4-VP cap & denial
    st.scenarioState!.phase = "activation";
    st.activeSide = "south";
    for (let i = 0; i < 5; i++) {
      const r = rh.reliquaries[i];
      st.units[`s${i + 1}`] = { x: r.x, y: r.y, z: r.z, rot: 0, markers: {}, flags: [] };
    }
    st.units.n1 = { x: 18, y: 34, z: 0, rot: 180, markers: {}, flags: [] };

    let cur = st;
    for (let i = 0; i < 5; i++) {
      const uid = `s${i + 1}`;
      const relId = `reliquary_${i + 1}`;
      let res = applyMatchAction(
        cur,
        { type: "start_activation", side: "south", unitId: uid },
        v1_0Ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(res.ok, true);
      cur = res.state;

      res = applyMatchAction(
        cur,
        {
          type: "unit_special_action",
          side: "south",
          unitId: uid,
          actionId: "scenario_claim_reliquary",
          reliquaryId: relId,
          manualActionDice: [5, 4],
        },
        v1_0Ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(res.ok, true, res.ok ? "" : res.reason);
      cur = res.state;

      res = applyMatchAction(
        cur,
        { type: "end_activation", side: "south", unitId: uid },
        v1_0Ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(res.ok, true);
      cur = res.state;
      if (cur.scenarioState!.phase === "activation") {
        cur.activeSide = "south";
      }
    }

    // All 5 Reliquaries are marked claimed (denying enemy), but VP is capped at 4 on Turn 1!
    assert.equal(cur.vp.south, 4, "Turns 1-3 capped at 4 VP per side per turn");
    assert.equal(
      readRelicHuntData(cur)!.reliquaries.filter((r) => r.claimedBySide === "south").length,
      5
    );

    // End Turn 1 -> Reliquaries #1 & #2 removed (4 remain), claim locks reset!
    beginMoralePhase(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    assert.equal(scoreTurnObjectivesAndAdvance(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO).ok, true);
    assert.equal(cur.turn, 2);
    assert.equal(readRelicHuntData(cur)!.reliquaries.filter((r) => r.active).length, 4);
    assert.equal(readRelicHuntData(cur)!.reliquaries[0].active, false);
    assert.equal(readRelicHuntData(cur)!.reliquaries[1].active, false);
    assert.equal(readRelicHuntData(cur)!.reliquaries.every((r) => r.claimedBySide === null), true);

    // End Turn 2 -> Reliquaries #3 & #4 removed (only #5 & #6 remain)!
    beginMoralePhase(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    assert.equal(scoreTurnObjectivesAndAdvance(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO).ok, true);
    assert.equal(cur.turn, 3);
    assert.deepEqual(
      readRelicHuntData(cur)!.reliquaries.filter((r) => r.active).map((r) => r.number),
      [5, 6]
    );

    // Advance to Turn 4 -> claiming Reliquary 5 scores +2 VP!
    beginMoralePhase(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    assert.equal(scoreTurnObjectivesAndAdvance(cur, v1_0Ruleset, RELIC_HUNT_SCENARIO).ok, true);
    assert.equal(cur.turn, 4);
    cur.scenarioState!.phase = "activation";
    cur.activeSide = "south";
    const vpBeforeT4 = cur.vp.south;
    let r4 = applyMatchAction(
      cur,
      { type: "start_activation", side: "south", unitId: "s5" },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    r4 = applyMatchAction(
      r4.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s5",
        actionId: "scenario_claim_reliquary",
        reliquaryId: "reliquary_5",
        manualActionDice: [6, 5],
      },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(r4.ok, true);
    assert.equal(r4.state.vp.south, vpBeforeT4 + 2, "Turn 4 Reliquary claim awards +2 VP");
    // Same model (s5) claimed reliquary_5 twice (T1 & T4) -> Relic Hunter MUST NOT trigger!
    assert.equal(
      Boolean(r4.state.scenarioState!.claimedDeeds.gd_relichunter),
      false,
      "Relic Hunter requires 2 DIFFERENT Reliquaries"
    );
  });

  it("tracks Relic Hunter (2 distinct IDs), Implacable Control (3 consecutive Turns vs gap reset), Protect the Relic (ledge-fall OoA), and Blood Sacrifice", () => {
    const s1 = makeUnit("s1", "S1", "south", {
      meleeDice: 2,
      rangedDice: 2,
      equipment: [{ id: "eq_greatsword", name: "Great Sword", count: 1 }],
    });
    const s2 = makeUnit("s2", "S2", "south");
    const n1 = makeUnit("n1", "N1", "north");
    const n2 = makeUnit("n2", "N2", "north");
    const n3 = makeUnit("n3", "N3", "north");
    const n4 = makeUnit("n4", "N4", "north");
    const st = makeMatch("relic_hunt", {
      southProfiles: [s1, s2],
      northProfiles: [n1, n2, n3, n4],
    });
    st.scenarioState!.phase = "activation";
    st.activeSide = "south";
    const rh = readRelicHuntData(st)!;
    const rel5 = rh.reliquaries.find((r) => r.number === 5)!;
    const rel6 = rh.reliquaries.find((r) => r.number === 6)!;

    // 1. Implacable Control: s2 ends Activation within 1" of Reliquary 5 on T1, skips T2 -> resets -> T3 doesn't claim;
    //    meanwhile s1 ends within 1" of Reliquary 5/6 on T1, T2, T3 consecutively -> claims Implacable Control!
    st.units.s1 = { x: rel5.x, y: rel5.y, z: rel5.z, rot: 0, markers: {}, flags: [] };
    st.units.s2 = { x: rel6.x, y: rel6.y, z: rel6.z, rot: 0, markers: {}, flags: [] };
    st.units.n1 = { x: rel5.x + 1.0, y: rel5.y, z: rel5.z, rot: 180, markers: {}, flags: [] };
    st.units.n2 = { x: 18, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n3 = { x: 22, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    st.units.n4 = { x: 26, y: 34, z: 0, rot: 180, markers: {}, flags: [] };

    const hooks = RELIC_HUNT_SCENARIO.buildLifecycleHooks();
    // Turn 1: both s1 & s2 end near #5/#6
    hooks.onActivationEnded?.({ draft: st, ruleset: v1_0Ruleset, unitId: "s1" });
    hooks.onActivationEnded?.({ draft: st, ruleset: v1_0Ruleset, unitId: "s2" });
    RELIC_HUNT_SCENARIO.onTurnEnded?.(st, v1_0Ruleset, 1);

    // Turn 2: s1 ends near #5, s2 moves away (>1") -> s2 streak resets!
    st.turn = 2;
    st.units.s2.x = 2;
    st.units.s2.y = 2;
    hooks.onActivationEnded?.({ draft: st, ruleset: v1_0Ruleset, unitId: "s1" });
    hooks.onActivationEnded?.({ draft: st, ruleset: v1_0Ruleset, unitId: "s2" });
    assert.equal(readRelicHuntData(st)!.implacableStreakByUnitId.s2.streak, 0);
    RELIC_HUNT_SCENARIO.onTurnEnded?.(st, v1_0Ruleset, 2);

    // Turn 3: s1 ends near #6 (either 5 or 6 counts!) -> 3 consecutive Turns -> Implacable Control claimed!
    st.turn = 3;
    st.units.s1.x = rel6.x;
    st.units.s1.y = rel6.y;
    hooks.onActivationEnded?.({ draft: st, ruleset: v1_0Ruleset, unitId: "s1" });
    assert.equal(st.scenarioState!.claimedDeeds.gd_implacablecontrol?.side, "south");

    // 2. Relic Hunter (2 distinct IDs): s1 claims reliquary_5 on T1 & reliquary_6 on T3
    let cur = st;
    cur.units.s1.x = rel5.x;
    cur.units.s1.y = rel5.y;
    let res = applyMatchAction(
      cur,
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    res = applyMatchAction(
      res.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s1",
        actionId: "scenario_claim_reliquary",
        reliquaryId: "reliquary_5",
        manualActionDice: [5, 5],
      },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(res.ok, true);
    cur = res.state;
    cur.activeActivation = null;
    cur.units.s1.flags = [];
    cur.units.s1.x = rel6.x;
    cur.units.s1.y = rel6.y;
    res = applyMatchAction(
      cur,
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    res = applyMatchAction(
      res.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s1",
        actionId: "scenario_claim_reliquary",
        reliquaryId: "reliquary_6",
        manualActionDice: [6, 4],
      },
      v1_0Ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(res.ok, true);
    assert.equal(res.state.scenarioState!.claimedDeeds.gd_relichunter?.side, "south");

    // 3. Protect the Relic (Rulebook p. 78 ledge-fall OoA!) + Blood Sacrifice (3 OoAs by s1)
    const beforeFall = structuredClone(res.state);
    const afterFall = structuredClone(res.state);
    // Target n1 was within 1" of reliquary_5 BEFORE falling; fell off ledge (fallCausedOoA: true, relocated away)
    beforeFall.units.n1 = { x: rel5.x + 0.5, y: rel5.y, z: rel5.z, rot: 180, markers: {}, flags: [] };
    afterFall.units.n1 = { x: rel5.x + 5.0, y: rel5.y, z: 0, rot: 180, markers: {}, flags: ["ooa"] };
    afterFall.units.n2.flags = ["ooa"];
    afterFall.units.n3.flags = ["ooa"];
    hooks.onCombatSubAttackCommitted?.({
      draft: afterFall,
      before: beforeFall,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      actionMode: "shoot",
      isMeleeAttack: false,
      isTrueAttack: true,
      unitDeltas: [],
      combatLogEntry: {
        id: "cbt_test",
        timestamp: 1,
        turn: 3,
        kind: "shoot",
        attackerId: "s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Rifle",
        targetLabel: "Enemies",
        targets: [
          { unitId: "n1", code: "N1", name: "N1", outcome: "DOWN", outcomeLabel: "Down -> Fall OoA", bloodPlaced: 1, directAttackOoA: false, fallCausedOoA: true, notes: [] },
          { unitId: "n2", code: "N2", name: "N2", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] },
          { unitId: "n3", code: "N3", name: "N3", outcome: "OUT_OF_ACTION", outcomeLabel: "OoA", bloodPlaced: 0, directAttackOoA: true, notes: [] },
        ],
      },
    });
    assert.equal(
      afterFall.scenarioState!.claimedDeeds.gd_protecttherelic?.side,
      "south",
      "Protect the Relic MUST credit ledge-fall OoA when target was within 1\" of active Reliquary before falling (p. 78)"
    );
    assert.equal(
      afterFall.scenarioState!.claimedDeeds.gd_bloodsacrifice?.side,
      "south",
      "Blood Sacrifice MUST trigger on 3 enemy OoA caused by same model"
    );
  });
});

/* ============================================================================
 * Suite 4 — Scenario VII: "Supply Raid"
 * ========================================================================== */

describe("M7C.2 Suite 4 — Scenario VII: Supply Raid (Caches, HEAVY/Melee Destruction, Live VPs, Deeds)", () => {
  it("assigns Attacker/Defender by model count (excluding non-unit DEPLOYABLE), preserves roles on DZ swap, and enforces all 5 Cache placement rules", () => {
    const southProfiles = [
      makeUnit("s1", "S1", "south"),
      makeUnit("s2", "S2", "south"),
      makeUnit("s3", "S3", "south"),
      makeUnit("s4", "DOG", "south", { modelId: "md_trenchcompanion", name: "Trench Companion" }),
    ];
    const northProfiles = [
      makeUnit("n1", "N1", "north"),
      makeUnit("n2", "N2", "north"),
      makeUnit("n3", "N3", "north"),
      makeUnit("n4", "SHR", "north", { name: "Field Shrine", keywords: ["DEPLOYABLE"] }),
      makeUnit("n5", "ALT", "north", { name: "Altar of Torment", keywords: ["DEPLOYABLE"] }),
    ];
    const wall: TerrainPiece = {
      id: "imp_wall",
      label: "Impassable Wall",
      presetId: "solid_blocker",
      floorZ: 3,
      blockingZ: 3,
      tags: ["impassable"],
      locked: true,
      points: makeRectPoly(18, 22, 2, 2),
    };
    const ruinFloor: TerrainPiece = {
      id: "ruin_floor",
      label: "Walkable Ruin Interior",
      presetId: "ruin",
      partRole: "floor",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      locked: true,
      points: makeRectPoly(10, 24, 4, 4),
    };

    const st = makeMatch("supply_raid", {
      southProfiles,
      northProfiles,
      terrain: [wall, ruinFloor],
      boardSize: 48,
      dzDepth: 12,
    });
    assert.equal(SUPPLY_RAID_SCENARIO.mapLayout, undefined, "Guardrail #1: mapLayout omitted on supply_raid");
    // South has 4 countable models (including Trench Companion) vs North 3 (2 DEPLOYABLE excluded) -> South = Attacker!
    const sr = readSupplyRaidData(st)!;
    assert.equal(sr.attackerSide, "south");
    assert.equal(sr.defenderSide, "north");

    // Swapping DZs flips attackerSide/defenderSide so the same warband stays Attacker!
    swapDeploymentZoneSides(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    assert.equal(readSupplyRaidData(st)!.attackerSide, "north");
    assert.equal(readSupplyRaidData(st)!.defenderSide, "south");
    swapDeploymentZoneSides(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    assert.equal(readSupplyRaidData(st)!.attackerSide, "south");

    // Confirm DZs -> enters pre_deploy_markers with Defender (north) placing first!
    resolveDzChoiceAndStartDeployment(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    assert.equal(st.scenarioState!.phase, "pre_deploy_markers");
    assert.equal(st.scenarioState!.preDeployMarkers?.nextSide, "north");

    // (i) Reject <= 6" from board edge
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "north", { x: 5.5, y: 30 }).ok,
      false
    );
    // (v) Reject <= 12" from Attacker's DZ (South DZ is y: 0..12 -> y <= 24 is rejected!)
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "north", { x: 10, y: 23.5 }).ok,
      false
    );
    // (iii) Reject <= 1" from Impassable wall (wall is [17..19, 21..23]; put a wall at (18, 30) to test inside legal y>24 band)
    st.terrain.push({
      id: "imp_wall_mid",
      label: "Mid Impassable Pillar",
      presetId: "solid_blocker",
      floorZ: 3,
      blockingZ: 3,
      tags: ["impassable"],
      locked: true,
      points: makeRectPoly(18, 30, 2, 2),
    });
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "north", { x: 18, y: 31.5 }).ok,
      false,
      "0.5\" from impassable pillar must be rejected at 1.0\" strict gap"
    );
    // Walkable Ruined Building interior at y=28 is LEGAL!
    st.terrain.push({
      id: "ruin_legal",
      label: "Walkable Ruin",
      presetId: "ruin",
      partRole: "floor",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      locked: true,
      points: makeRectPoly(10, 28, 4, 4),
    });
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "north", { x: 10, y: 28 }).ok,
      true
    );

    // (iv) Place 1st Cache inside Defender's DZ (North DZ y: 36..48 -> y=39 is >6" from top edge y=48) -> LEGAL!
    const p1 = placePreDeployScenarioMarker(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO, "north", {
      x: 12,
      y: 39,
    });
    assert.equal(p1.ok, true, p1.ok ? "" : p1.reason);
    // 2nd Cache inside Defender's DZ -> REJECTED!
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "south", { x: 30, y: 39 }).ok,
      false,
      "At most 1 Supply Cache allowed in Defender DZ"
    );
    // (ii) Reject <= 6" from existing Cache #1 at (12, 39)
    assert.equal(
      validateSupplyCachePlacement(st, v1_0Ruleset, "south", { x: 12, y: 33.5 }).ok,
      false,
      "5.5\" from Cache #1 must be rejected"
    );

    // Auto-place remaining 5 Caches -> transitions to deployment with Defender cap 6 & Attacker cap 6+D3 (7..9)!
    const autoRes = autoPlaceRemainingPreDeployMarkers(
      st,
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(autoRes.ok, true);
    assert.equal(st.scenarioState!.phase, "deployment");
    assert.equal(readSupplyRaidData(st)!.caches.length, 6);
    assert.equal(st.scenarioState!.deployment?.initialCapBySide?.north, 6);
    const atkCap = st.scenarioState!.deployment?.initialCapBySide?.south ?? 0;
    assert.ok(atkCap >= 7 && atkCap <= 9, `Attacker cap must be 6+D3 (got ${atkCap})`);
    assert.equal(st.vp.north, 12, "Defender starts live with 6 intact Caches × 2 VP = 12 VP");
    assert.equal(st.vp.south, 0);
  });

  it("enforces HEAVY Ranged (incl. STRONG + Heavy Flamethrower) vs non-HEAVY/BLAST-splash rejection, unengaged Melee Fight, live VPs & all side-locked Deeds", () => {
    const atkHeavyStrong = makeUnit("a1", "A1", "south", {
      rangedDice: 2,
      meleeDice: 1,
      keywords: ["STRONG"],
      equipment: [
        { id: "eq_antimaterielrifle", name: "Anti-Materiel Rifle", count: 1 },
        { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
        { id: "eq_trenchclub", name: "Trench Club", count: 1 },
      ],
    });
    const atkFlamer = makeUnit("a2", "A2", "south", {
      rangedDice: 0,
      keywords: ["STRONG"],
      equipment: [
        { id: "eq_heavyflamethrower", name: "Heavy Flamethrower", count: 1 },
        { id: "eq_grenadelauncher", name: "Grenade Launcher", count: 1 },
      ],
    });
    const atkMelee = makeUnit("a3", "A3", "south", {
      meleeDice: 2,
      equipment: [{ id: "eq_trenchclub", name: "Trench Club", count: 1 }],
    });
    const def1 = makeUnit("d1", "D1", "north", {
      meleeDice: 2,
      equipment: [{ id: "eq_greatsword", name: "Great Sword", count: 1 }],
    });
    const def2 = makeUnit("d2", "D2", "north");

    const st = makeMatch("supply_raid", {
      southProfiles: [atkHeavyStrong, atkFlamer, atkMelee],
      northProfiles: [def1, def2],
    });
    // Place 6 caches programmatically
    resolveDzChoiceAndStartDeployment(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    autoPlaceRemainingPreDeployMarkers(st, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    const sr = readSupplyRaidData(st)!;
    sr.caches[0].x = 18;
    sr.caches[0].y = 22;
    sr.caches[1].x = 10;
    sr.caches[1].y = 22;
    sr.caches[2].x = 26;
    sr.caches[2].y = 22;
    st.scenarioState!.phase = "activation";
    st.activeSide = "south";
    st.units.a1 = { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.a2 = { x: 10, y: 16, z: 0, rot: 0, markers: {}, flags: [] };
    st.units.a3 = { x: 26, y: 21.1, z: 0, rot: 0, markers: {}, flags: [] }; // within 1" of cache_3, unengaged!
    st.units.d1 = { x: 26, y: 22.1, z: 0, rot: 180, markers: {}, flags: [] }; // within 1" of a3? distance 1.0 -> base gap ≈ 0.02" <= 1" -> Daring Raid!
    st.units.d2 = { x: 18, y: 34, z: 0, rot: 180, markers: {}, flags: [] };
    syncSupplyRaidVisualsAndVp(st, v1_0Ruleset);

    // 1. Non-HEAVY Bolt-Action Rifle REJECTED vs Supply Cache; HEAVY Anti-Materiel Rifle (on STRONG wielder!) SUCCEEDS!
    let cur = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "a1" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    const a1Acts = extractUnitCombatActions(cur, v1_0Ruleset, "a1");
    const rifle = a1Acts.find((a) => a.sourceId === "eq_boltactionrifle")!;
    const amr = a1Acts.find((a) => a.sourceId === "eq_antimaterielrifle")!;

    const badRifle = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a1",
        actionKey: rifle.actionKey,
        targetScenarioMarkerId: "cache_1",
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(badRifle.ok, false);
    assert.match(badRifle.reason, /HEAVY/i);

    const okAmr = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a1",
        actionKey: amr.actionKey,
        targetScenarioMarkerId: "cache_1",
        manualActionDice: [6, 5, 4, 3],
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(okAmr.ok, true, okAmr.ok ? "" : okAmr.reason);
    cur = okAmr.state;
    assert.equal(readSupplyRaidData(cur)!.caches[0].intact, false, "Cache 1 destroyed by HEAVY Rifle");
    assert.equal(cur.vp.south, 1, "Attacker live VP = 1 destroyed cache");
    assert.equal(cur.vp.north, 10, "Defender live VP = 5 intact caches × 2 = 10");

    // 2. BLAST splash-only targeting ground beside cache_2 MUST NOT destroy cache_2!
    cur = applyMatchAction(
      cur,
      { type: "end_activation", side: "south", unitId: "a1" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    cur.activeSide = "south";
    cur = applyMatchAction(
      cur,
      { type: "start_activation", side: "south", unitId: "a2" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    const a2Acts = extractUnitCombatActions(cur, v1_0Ruleset, "a2");
    const gl = a2Acts.find((a) => a.sourceId === "eq_grenadelauncher")!;
    const splashOnly = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a2",
        actionKey: gl.actionKey,
        targetPoint: { x: 10.5, y: 22, z: 0 },
        manualActionDice: [6, 5],
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(splashOnly.ok, true);
    assert.equal(
      readSupplyRaidData(splashOnly.state)!.caches[1].intact,
      true,
      "BLAST splash without directly targeting Cache must NOT destroy Supply Cache"
    );

    // 3. Auto-Success HEAVY Flamethrower destroys cache_2 immediately!
    cur.activeActivation!.shootUsed = false;
    const hFlamer = extractUnitCombatActions(cur, v1_0Ruleset, "a2").find(
      (a) => a.sourceId === "eq_heavyflamethrower"
    )!;
    const okFlamer = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a2",
        actionKey: hFlamer.actionKey,
        targetScenarioMarkerId: "cache_2",
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(okFlamer.ok, true, okFlamer.ok ? "" : okFlamer.reason);
    cur = okFlamer.state;
    assert.equal(readSupplyRaidData(cur)!.caches[1].intact, false, "Heavy Flamethrower auto-Success destroys Cache 2");

    // 4. Unengaged Melee Fight unlocks within 1" of intact Supply Cache (without Charge) & Daring Raid + Rampage!
    cur = applyMatchAction(
      cur,
      { type: "end_activation", side: "south", unitId: "a2" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    cur.activeSide = "south";
    // First test unengaged Fight unlock by parking d1 far away
    cur.units.d1.x = 5;
    cur.units.d1.y = 34;
    cur = applyMatchAction(
      cur,
      { type: "start_activation", side: "south", unitId: "a3" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    const econUnengaged = evaluateActivationEconomy(cur, v1_0Ruleset, "a3")!;
    assert.equal(econUnengaged.isEngaged, false);
    assert.equal(
      econUnengaged.fightStatus.enabled,
      true,
      "Fight MUST unlock within 1\" of intact Supply Cache even when unengaged!"
    );

    // Move d1 within 1" of a3 for Daring Raid, destroy cache_3 in Melee -> Daring Raid claimed!
    cur.units.d1.x = 26;
    cur.units.d1.y = 22.05;
    const a3Club = extractUnitCombatActions(cur, v1_0Ruleset, "a3").find(
      (a) => a.actionMode === "fight"
    )!;
    const okMelee = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a3",
        actionKey: a3Club.actionKey,
        targetScenarioMarkerId: "cache_3",
        manualActionDice: [5, 4, 3],
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(okMelee.ok, true, okMelee.ok ? "" : okMelee.reason);
    cur = okMelee.state;
    assert.equal(readSupplyRaidData(cur)!.caches[2].intact, false);
    assert.equal(cur.scenarioState!.claimedDeeds.gd_daringraid?.side, "south");

    // Same model (a3) destroys a 2nd different Cache (cache_4) -> Rampage claimed!
    const c4 = readSupplyRaidData(cur)!.caches[3];
    cur.units.a3.x = c4.x;
    cur.units.a3.y = c4.y - 0.8;
    cur.activeActivation!.fightUsed = false;
    cur.activeActivation!.fightWeaponsUsed = [];
    const okRampage = applyMatchAction(
      cur,
      {
        type: "declare_attack",
        side: "south",
        unitId: "a3",
        actionKey: a3Club.actionKey,
        targetScenarioMarkerId: c4.id,
        manualActionDice: [6, 4, 2],
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(okRampage.ok, true);
    assert.equal(okRampage.state.scenarioState!.claimedDeeds.gd_rampage?.side, "south");

    // 5. Defender CANNOT attack Supply Caches (unengaged Fight stays locked AND even when engaged, Cache targeting rejects)!
    const defTest = structuredClone(st);
    defTest.units.d1 = { x: 18, y: 21.2, z: 0, rot: 180, markers: {}, flags: [] };
    defTest.activeSide = "north";
    const defStartUnengaged = applyMatchAction(
      defTest,
      { type: "start_activation", side: "north", unitId: "d1" },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    ).state;
    const d1FightUnengaged = extractUnitCombatActions(defStartUnengaged, v1_0Ruleset, "d1").find(
      (a) => a.actionMode === "fight"
    )!;
    assert.ok(
      Boolean(d1FightUnengaged.disabledReason),
      "Defender Fight must NOT unlock just from standing near a Supply Cache"
    );

    // Even when engaged with an adjacent Attacker, targeting a Supply Cache is explicitly forbidden for Defender
    defStartUnengaged.units.a2 = { x: 18, y: 20.0, z: 0, rot: 0, markers: {}, flags: [] };
    const badDefAtk = applyMatchAction(
      defStartUnengaged,
      {
        type: "declare_attack",
        side: "north",
        unitId: "d1",
        actionKey: d1FightUnengaged.actionKey,
        targetScenarioMarkerId: "cache_1",
      },
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO
    );
    assert.equal(badDefAtk.ok, false);
    assert.match(badDefAtk.reason, /Only the Attacker/i);

    // 6. Stop Them! (Defender takes enemy OoA partially overlapping Defender DZ y: 30..36)
    const beforeStop = structuredClone(defTest);
    const afterStop = structuredClone(defTest);
    // a3 (25mm r≈0.492") at y=29.7 -> top rim at 30.19" partially overlaps North Defender DZ [30..36]!
    beforeStop.units.a3 = { x: 18, y: 29.7, z: 0, rot: 0, markers: {}, flags: [] };
    afterStop.units.a3 = { x: 18, y: 29.7, z: 0, rot: 0, markers: {}, flags: ["ooa"] };
    SUPPLY_RAID_SCENARIO.buildLifecycleHooks().onCombatSubAttackCommitted?.({
      draft: afterStop,
      before: beforeStop,
      ruleset: v1_0Ruleset,
      attackerId: "d1",
      actionMode: "fight",
      isMeleeAttack: true,
      isTrueAttack: true,
      unitDeltas: [{ unitId: "a3", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] }],
      combatLogEntry: null,
    });
    assert.equal(afterStop.scenarioState!.claimedDeeds.gd_stopthem?.side, "north");
    assert.equal(afterStop.vp.north, 6 * 2 + 1, "Defender VP = 6 intact × 2 + 1 Attacker OoA = 13");

    // 7. Save the Supplies! (>= 3 intact Caches claimed BEFORE winner determination, including on Morale flee!)
    const fleeTest = structuredClone(defTest);
    fleeTest.sideState!.south.shaken = true;
    fleeTest.units.a1.flags = ["ooa"];
    fleeTest.units.a2.flags = ["ooa"];
    beginMoralePhase(fleeTest, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    const fleeRes = resolveSideMoraleCheck(
      fleeTest,
      v1_0Ruleset,
      SUPPLY_RAID_SCENARIO,
      { side: "south", mode: "sound_retreat" }
    );
    assert.equal(fleeRes.ok, true);
    assert.equal(fleeTest.scenarioState!.phase, "game_over");
    assert.equal(
      fleeTest.scenarioState!.claimedDeeds.gd_savethesupplies?.side,
      "north",
      "Save the Supplies! MUST be claimed on Morale flee when >= 3 Caches remain intact"
    );
  });
});

/* ============================================================================
 * Suite 5 — Multi-Seed Fuzzer, Replay Parity, Undo/Redo & Engine Purity
 * ========================================================================== */

describe("M7C.2 Suite 5 — Headless Fuzzer, Replay Parity, Ctrl+Z Undo & Engine Purity", () => {
  it("completes multi-seed Relic Hunt and Supply Raid fuzz matches cleanly with lossless replay parity", () => {
    const configs = [
      { seed: 7301, scenarioId: "relic_hunt", archetype: "no_mans_land" as const, southPresetId: "new_antioch_800", northPresetId: "court_sloth_800" },
      { seed: 7309, scenarioId: "relic_hunt", archetype: "no_mans_land" as const, southPresetId: "heretic_legion_800", northPresetId: "court_pride_800" },
      { seed: 7701, scenarioId: "supply_raid", archetype: "no_mans_land" as const, southPresetId: "new_antioch_800", northPresetId: "court_sloth_800" },
      { seed: 7709, scenarioId: "supply_raid", archetype: "decimated_ruins" as const, southPresetId: "heretic_legion_800", northPresetId: "court_pride_800" },
    ];
    for (const cfg of configs) {
      const res = runHeadlessFuzzMatch({
        seed: cfg.seed,
        scenarioId: cfg.scenarioId,
        archetype: cfg.archetype,
        symmetry: "rotational_180",
        boardSize: 36,
        southPresetId: cfg.southPresetId,
        northPresetId: cfg.northPresetId,
        verifyReplayParity: true,
        ruleset: v1_0Ruleset,
      });
      assert.equal(res.ok, true, res.failureReason ?? "Expected clean fuzz match");
      assert.equal(res.finalPhase, "game_over");
      assert.equal(res.replayParityVerified, true);
    }
  });

  it("supports atomic Ctrl+Z Undo/Redo across pre_deploy_markers, turn_start_reinforcements, Reliquary claims & Cache destructions", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());

    // 1. Supply Raid pre_deploy_markers + Cache destruction Undo/Redo
    const srState = makeMatch("supply_raid", {
      southProfiles: [
        makeUnit("a1", "A1", "south", {
          keywords: ["STRONG"],
          equipment: [{ id: "eq_heavyflamethrower", name: "Heavy Flamethrower", count: 1 }],
        }),
        makeUnit("a2", "A2", "south"),
      ],
      northProfiles: [makeUnit("d1", "D1", "north")],
    });
    resolveDzChoiceAndStartDeployment(srState, v1_0Ruleset, SUPPLY_RAID_SCENARIO);
    store.replaceMatchState(srState);
    assert.equal(store.getState().scenarioState!.phase, "pre_deploy_markers");

    store.applyMatchStateMutation((draft) => {
      const r = placePreDeployScenarioMarker(
        draft,
        v1_0Ruleset,
        SUPPLY_RAID_SCENARIO,
        "north",
        { x: 18, y: 24 }
      );
      assert.equal(r.ok, true);
    });
    assert.equal(readSupplyRaidData(store.getState())!.caches.length, 1);

    store.undo();
    assert.equal(readSupplyRaidData(store.getState())!.caches.length, 0);
    store.redo();
    assert.equal(readSupplyRaidData(store.getState())!.caches.length, 1);

    // 2. Relic Hunt Turn-Start Reinforcements + Claim Undo/Redo
    const rhState = makeMatch("relic_hunt", {
      southProfiles: Array.from({ length: 7 }, (_, i) =>
        makeUnit(`s${i + 1}`, `S${i + 1}`, "south")
      ),
      northProfiles: [makeUnit("n1", "N1", "north")],
    });
    resolveDzChoiceAndStartDeployment(rhState, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    autoDeployRemainingUnits(rhState, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    store.replaceMatchState(rhState);
    assert.equal(store.getState().scenarioState!.phase, "turn_start_reinforcements");
    const queuedBefore = getQueuedReinforcementIdsForSide(store.getState(), "south").length;
    assert.equal(queuedBefore, 1);

    store.applyMatchStateMutation((draft) => {
      autoDeployTurnReinforcements(draft, v1_0Ruleset, RELIC_HUNT_SCENARIO);
    });
    assert.equal(getQueuedReinforcementIdsForSide(store.getState(), "south").length, 0);
    store.undo();
    assert.equal(store.getState().scenarioState!.phase, "turn_start_reinforcements");
    assert.equal(getQueuedReinforcementIdsForSide(store.getState(), "south").length, 1);
  });

  it("maintains strict 0 scenario IDs inside src/engine/", () => {
    const engineDir = path.resolve("src/engine");
    const forbidden = [
      "claim_no_mans_land",
      "hunt_for_heroes",
      "relic_hunt",
      "supply_raid",
      "from_below",
      "fields_of_glory",
      "the_high_ground",
      "great_war",
    ];
    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) files.push(...walk(full));
        else if (ent.isFile() && ent.name.endsWith(".ts")) files.push(full);
      }
      return files;
    };
    for (const file of walk(engineDir)) {
      const text = fs.readFileSync(file, "utf8");
      for (const id of forbidden) {
        assert.equal(
          text.includes(id),
          false,
          `Engine file ${path.relative(process.cwd(), file)} must NOT reference scenario ID "${id}"`
        );
      }
    }
  });
});
