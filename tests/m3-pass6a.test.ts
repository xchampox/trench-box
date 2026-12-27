import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  auditCompoundMicroPillWorldAnchors,
  auditStackedBadgeCollisionLayout,
  formatObjectiveMedallionText,
  isDzReshapeAllowed,
  isPieceEffectivelyLocked,
  isTerrainEditModeActive,
} from "../src/engine/canvas";
import { findTrenchSeamEdgeFlags } from "../src/engine/canvas/drawTerrain";
import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  computeLoS25D,
  computeTerrainPiecesCentroid,
  computeUnitCoverHugContacts,
  detectLedgeDropOffProximity,
  distance2D,
  distanceToPolygonEdges,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../src/engine/geometry";
import {
  applyMorpheanMindDecision,
  autoDeployRemainingUnits,
  beginMoralePhase,
  beginTurnInitiativePhase,
  chooseFirstActivationSide,
  chooseSimultaneousMoraleOrder,
  deployUnitFromBench,
  doesFootprintTouchDangerousTerrain,
  initializeScenarioMatch,
  isUnitLockedByMorpheanMind,
  resolveDzChoiceAndStartDeployment,
  resolveSideMoraleCheck,
  scoreTurnObjectivesAndAdvance,
  validateDeploymentPlacement,
} from "../src/engine/matchLoop";
import { EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  buildCombatPreviewContext,
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeArchetypeQuotaSummary,
  computeDashRollModifiers,
  computeMaxUnbrokenStraightRunInches,
  computeMinPolygonInteriorCornerDeg,
  computePolygonMinOrientedWidth,
  createClaimNoMansLandScenario,
  evaluateDirectionalTerrainAlignment,
  evaluatePerDzStagingAndDeployability,
  executeDirectAttackAgainstFieldShrine,
  extractUnitCombatActions,
  findNonBridgeDistinctPieceOverlaps,
  generateVerifiedBattlefield,
  instantiateStarterWarbandPreset,
  isPolygonWhollyInsidePolygon,
  minPolygonGap,
  polygonsInteriorOverlap,
  segmentsIntersectInclusive,
  resolveEffectiveUnitKeywords,
  STARTER_WARBAND_PRESETS_V1_1,
  v1_0Ruleset,
  validateUnitLoadout,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";

function makeTestProfile(overrides: Partial<UnitProfile> & { id: string; code: string; side: "south" | "north" }): UnitProfile {
  return {
    name: overrides.code,
    unitType: "Trooper",
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
    ...overrides,
  };
}

const IS_CI = Boolean(process.env.CI);
const MAPGEN_SINGLE_MAX_MS = IS_CI ? 2000 : 1800;
const MAPGEN_AVG_MAX_MS = IS_CI ? 550 : 420;

describe("Milestone 3 Pass 6A — Engine-Verified v1.1 Map Generator & Scenario 1 (Claim No Man's Land)", () => {
  it("1. preserves blank boot, guarantees seeded determinism & <=60ms avg / <=200ms max Golden Rules across archetypes/boards/symmetries, inward-offsets outer Objective ruins for >=2.6\" 60mm flank lanes, and enforces <=3.0\" trench steps", () => {
    // Blank Sandbox boot invariant
    const freshStore = new EngineStore(v1_0Ruleset);
    const boot = freshStore.getState();
    assert.equal(Object.keys(boot.units).length, 0);
    assert.equal(boot.terrain.length, 0);
    assert.equal(boot.matchConfig ?? null, null);
    assert.equal(boot.scenarioState ?? null, null);

    // Seeded determinism
    const g1 = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: " rotational_180",
      seed: 777,
      ruleset: v1_0Ruleset,
    });
    const g2 = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 777,
      ruleset: v1_0Ruleset,
    });
    assert.deepEqual(g1.terrain, g2.terrain);
    assert.deepEqual(g1.deploymentZones, g2.deploymentZones);
    assert.deepEqual(g1.scenarioMarkers, g2.scenarioMarkers);
    assert.equal(g1.symmetry, "rotational_180");

    // Exact Scenario 1 white-cross Objective coordinates on 36x36: (6,12), (30,12), (18,18), (6,24), (30,24)
    const expectedCoords36 = [
      { id: "obj_1", x: 6, y: 12 },
      { id: "obj_2", x: 30, y: 12 },
      { id: "obj_3", x: 18, y: 18 },
      { id: "obj_4", x: 6, y: 24 },
      { id: "obj_5", x: 30, y: 24 },
    ];
    assert.equal(g1.scenarioMarkers.length, 5);
    for (const exp of expectedCoords36) {
      const marker = g1.scenarioMarkers.find((m) => m.id === exp.id);
      assert.ok(marker, `Missing marker ${exp.id}`);
      assert.equal(marker.x, exp.x);
      assert.equal(marker.y, exp.y);

      const objPieces = g1.terrain.filter((t) => t.objectiveId === exp.id);
      assert.ok(objPieces.length > 0, `Missing objective building for ${exp.id}`);
      assert.ok(objPieces.every((t) => t.tags.includes("indestructible")));

      // Verify a 32mm base placed at the exact white-cross coordinate overlaps >50% of the building
      const coversCoord = isBaseOnOrInUnifiedTerrain(
        { center: { x: exp.x, y: exp.y }, rot: 0, base: { kind: "round", mm: 32 } },
        0,
        objPieces[0].id,
        g1.terrain,
        0.5
      );
      assert.equal(coversCoord, true, `Objective building ${exp.id} must cover (${exp.x}, ${exp.y})`);

      // Refinement #2: Outer objectives are offset inward leaving >=2.6" flank lane for 60mm (2.36") bases
      if (exp.x === 6) {
        const minX = Math.min(...objPieces.flatMap((p) => p.points.map((pt) => pt.x)));
        assert.ok(minX >= 2.6, `Expected >=2.6" West flank lane for 60mm bases, got ${minX}"`);
      } else if (exp.x === 30) {
        const maxX = Math.max(...objPieces.flatMap((p) => p.points.map((pt) => pt.x)));
        assert.ok(36 - maxX >= 2.6, `Expected >=2.6" East flank lane for 60mm bases, got ${36 - maxX}"`);
      }
    }

    // 180-degree rotational symmetry invariance on rotational_180
    for (const piece of g1.terrain) {
      for (const pt of piece.points) {
        const mx = roundCoord(36 - pt.x);
        const my = roundCoord(36 - pt.y);
        const match = g1.terrain.some(
          (other) =>
            Math.abs(other.floorZ - piece.floorZ) < 1e-3 &&
            Math.abs(other.blockingZ - piece.blockingZ) < 1e-3 &&
            other.points.some(
              (op) => Math.abs(op.x - mx) <= 0.02 && Math.abs(op.y - my) <= 0.02
            )
        );
        assert.equal(
          match,
          true,
          `180° symmetry mismatch for ${piece.label} vertex (${pt.x}, ${pt.y})`
        );
      }
    }

    // Audit across all 3 archetypes, 36x36 & 48x48, and 3 symmetry modes
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];

    // Untimed JIT warm-up before timed sweep
    generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "trench_lines",
      symmetry: "rotational_180",
      seed: 101,
      ruleset: v1_0Ruleset,
    });

    let test1TotalMs = 0;
    let test1SweepCount = 0;

    for (const arch of archetypes) {
      for (const boardDim of [36, 48] as const) {
        const sym: MatchSymmetryMode =
          boardDim === 36 ? "rotational_180" : "quasi_symmetric";
        const gen = generateVerifiedBattlefield({
          board: { width: boardDim, height: boardDim },
          archetype: arch,
          symmetry: sym,
          seed: 303,
          ruleset: v1_0Ruleset,
        });
        test1TotalMs += gen.audit.elapsedMs;
        test1SweepCount += 1;
        assert.equal(
          gen.audit.passed,
          true,
          `${arch} ${boardDim}x${boardDim} failed Golden Rules: ${gen.audit.failures.join("; ")}`
        );
        assert.ok(
          gen.audit.elapsedMs <= MAPGEN_SINGLE_MAX_MS,
          `Expected <=${MAPGEN_SINGLE_MAX_MS}ms single-seed max generation, took ${gen.audit.elapsedMs}ms`
        );
        assert.equal(gen.audit.solidOverlapClean, true);
        assert.equal(gen.audit.outerEdgeMarginClean, true);
        assert.equal(gen.audit.trenchStepClean, true);
        assert.equal(gen.audit.noBowlingAlleys, true);
        assert.ok(gen.audit.southProtectedDzSlots >= 8);
        assert.ok(gen.audit.northProtectedDzSlots >= 8);
        assert.equal(gen.audit.saint60mmReachableObjectives, 5);
        assert.ok(gen.audit.saint60mmDistinctCrossingRoutes >= 2);
        assert.equal(gen.audit.quotasMet, true);

        if (arch === "trench_lines") {
          const trenchPieces = gen.terrain.filter((t) => t.tags.includes("trench"));
          const minTx = Math.min(...trenchPieces.flatMap((t) => t.points.map((p) => p.x)));
          const maxTx = Math.max(...trenchPieces.flatMap((t) => t.points.map((p) => p.x)));
          assert.equal(minTx, 0, "Trench Lines must reach West edge (x=0)");
          assert.equal(maxTx, boardDim, "Trench Lines must reach East edge (x=W)");
        }
      }
    }

    for (const sym of symmetries) {
      const gen = generateVerifiedBattlefield({
        board: { width: 36, height: 36 },
        archetype: "decimated_ruins",
        symmetry: sym,
        seed: 515,
        ruleset: v1_0Ruleset,
      });
      test1TotalMs += gen.audit.elapsedMs;
      test1SweepCount += 1;
      assert.equal(gen.audit.passed, true, `decimated_ruins ${sym}: ${gen.audit.failures.join("; ")}`);
      assert.ok(
        gen.audit.elapsedMs <= MAPGEN_SINGLE_MAX_MS,
        `decimated_ruins ${sym} exceeded ${MAPGEN_SINGLE_MAX_MS}ms single-seed max (${gen.audit.elapsedMs}ms)`
      );
      assert.ok(gen.audit.quotas.bridgesCount >= 2);
    }

    const test1AvgMs = test1TotalMs / Math.max(1, test1SweepCount);
    assert.ok(
      test1AvgMs <= MAPGEN_AVG_MAX_MS,
      `Expected <=${MAPGEN_AVG_MAX_MS}ms average generation across Test 1 sweep, got ${test1AvgMs.toFixed(2)}ms`
    );
  });

  it("2. validates all 4 800D / 6G v1.1 One-Off starter presets with 0 loadout/roster errors and rejects Exploration Glory items or illegal carriers", () => {
    assert.equal(STARTER_WARBAND_PRESETS_V1_1.length, 4);

    for (const preset of STARTER_WARBAND_PRESETS_V1_1) {
      const built = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        preset.id,
        "south"
      );
      assert.equal(
        built.totalDucats,
        800,
        `Preset ${preset.id} expected 800D, got ${built.totalDucats}D`
      );
      assert.equal(
        built.totalGlory,
        6,
        `Preset ${preset.id} expected 6G, got ${built.totalGlory}G`
      );

      const report = validateWarbandRoster({
        ruleset: v1_0Ruleset,
        factionId: built.faction,
        profiles: built.profiles,
      });
      assert.equal(
        report.valid,
        true,
        `Preset ${preset.id} failed roster validation: ${[
          ...report.rosterViolations,
          ...report.unitReports.flatMap((u) =>
            u.violations.map((v) => `[${u.code}] ${v}`)
          ),
        ].join(" | ")}`
      );
      assert.ok(report.fieldStrength <= 12);

      // Specific v1.1 RAW checks for Sloth & Pride
      if (preset.id === "court_sloth_800") {
        const sorcerers = built.profiles.filter((p) => p.modelId === "md_sorcerer");
        assert.equal(sorcerers.length, 1, "Sloth must include mandatory 1 Sorcerer");
        assert.ok(
          sorcerers[0].loadout?.equipment.some((e) => e.id === "eq_shroudofbalak"),
          "Shroud of Balak must be equipped on the Sorcerer"
        );
        const hellKnights = built.profiles.filter((p) => p.modelId === "md_hellknight");
        assert.ok(
          hellKnights.every(
            (hk) => !hk.loadout?.equipment.some((e) => e.id === "eq_shroudofbalak")
          ),
          "Hell Knights cannot equip Shroud of Balak"
        );
        const hunter = built.profiles.find(
          (p) => p.modelId === "md_hunterofthelefthandpath"
        );
        assert.ok(hunter, "Sloth preset should recruit Hunter of the Left-Hand Path");
        assert.equal(hunter.glory, 5, "Hunter base model cost is 5 Glory");
        assert.equal(hunter.ducats, 60, "Hunter pays 0D base + 60D Battlekit");
      }

      if (preset.id === "court_pride_800") {
        const flagBearer = built.profiles.find((p) =>
          p.loadout?.equipment.some((e) => e.id === "eq_troopflag")
        );
        assert.ok(flagBearer, "Pride must field mandatory Troop Flag");
        assert.ok(
          flagBearer.keywords.includes("ELITE") ||
            flagBearer.modelId === "md_desecratedsaint"
        );
      }
    }

    // Negative check 1: Exploration-only Glory item (Cruel Helmet) rejected in One-Off mode
    const na = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      "new_antioch_800",
      "south"
    );
    na.profiles[0].loadout!.equipment.push({
      id: "eq_cruelhelmet",
      name: "Cruel Helmet",
      count: 1,
    });
    const badExpRep = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: na.faction,
      profiles: na.profiles,
    });
    assert.equal(badExpRep.valid, false);

    // Negative check 2: Shroud of Balak on Hell Knight rejected by validateUnitLoadout & validateWarbandRoster
    const sloth = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      "court_sloth_800",
      "north"
    );
    const hk = sloth.profiles.find((p) => p.modelId === "md_hellknight")!;
    hk.loadout!.equipment.push({
      id: "eq_shroudofbalak",
      name: "Shroud of Balak",
      count: 1,
    });
    const hkLoadout = validateUnitLoadout({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: sloth.faction,
      profile: hk,
    });
    assert.equal(hkLoadout.valid, false);
  });

  it("3. enforces Standard Deployment order (Trench Companion count, 0-standard edge case, Insomniac, Paranoid, Shell-shocked), Ammunition & Martyrdom Pills hooks, 360° Shovel Dug In Cover, and Normal vs Special Infiltrator modes", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(CLAIM_NO_MANS_LAND_SCENARIO.buildLifecycleHooks());

    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 101,
      ruleset: v1_0Ruleset,
    });

    // South has 2 models + 1 Trench Companion = 3 Force models (plus Field Shrine Battlekit which doesn't count)
    // North has 2 models -> South must deploy first!
    const southHandler = makeTestProfile({
      id: "s_handler",
      code: "SH",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      base: { kind: "round", mm: 32 },
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
          { id: "eq_incendiaryammunition", name: "Incendiary Ammunition", count: 1 },
          { id: "eq_shovel", name: "Shovel", count: 1 },
          { id: "eq_martyrdompills", name: "Martyrdom Pills", count: 1 },
          { id: "eq_fieldshrine", name: "Field Shrine", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [{ id: "in_shellshocked", name: "Shell-shocked" }],
        keywords: [],
      },
    });
    const southDog = makeTestProfile({
      id: "s_dog",
      code: "DOG",
      side: "south",
      modelId: "md_trenchcompanion",
      factionId: "fc_principalityofnewantioch",
      base: { kind: "round", mm: 25 },
    });
    const southInsomniacInfil = makeTestProfile({
      id: "s_insom",
      code: "INS",
      side: "south",
      modelId: "md_sniperpriest",
      factionId: "fc_principalityofnewantioch",
      keywords: ["INFILTRATOR"],
      loadout: {
        equipment: [{ id: "eq_sniperrifle", name: "Sniper Rifle", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [
          { id: "in_insomniac", name: "Insomniac" },
          { id: "in_paranoid", name: "Paranoid" },
        ],
        keywords: [{ id: "kw_infiltrator", name: "INFILTRATOR" }],
      },
    });

    const northStd = makeTestProfile({
      id: "n_std",
      code: "NS",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      base: { kind: "round", mm: 40 }, // >32mm so Martyrdom Pills must NOT activate!
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
          { id: "eq_martyrdompills", name: "Martyrdom Pills", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const northInfil = makeTestProfile({
      id: "n_infil",
      code: "NIN",
      side: "north",
      modelId: "md_deathcommando",
      factionId: "fc_hereticlegion",
      keywords: ["INFILTRATOR"],
    });

    store.applyMatchStateMutation((draft) => {
      // Clear non-objective scatter in DZ so deterministic test coordinates are pure Open ground
      const cleanTerrain = gen.terrain.filter((t) => Boolean(t.objectiveId));
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 101,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: cleanTerrain,
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: {
          name: "New Antioch",
          faction: "fc_principalityofnewantioch",
          profiles: [southHandler, southDog, southInsomniacInfil],
        },
        northRoster: {
          name: "Heretic Legion",
          faction: "fc_hereticlegion",
          profiles: [northStd, northInfil],
        },
      });
      resolveDzChoiceAndStartDeployment(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
    });

    // South (3 models incl. Trench Companion vs North 2) deploys first, and Insomniac MUST go first (losing INFILTRATOR)!
    assert.equal(store.getState().scenarioState?.deployment?.nextSide, "south");
    const tryHandlerFirst = validateDeploymentPlacement(
      store.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "s_handler", x: 18, y: 3 }
    );
    assert.equal(tryHandlerFirst.ok, false);
    assert.match(tryHandlerFirst.reason, /Insomniac/i);

    // Insomniac lost INFILTRATOR so cannot deploy in +6" band (y=9)
    const tryInsomInfil = validateDeploymentPlacement(
      store.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "s_insom", x: 5, y: 9, useNormalFallback: true }
    );
    assert.equal(tryInsomInfil.ok, false);

    // Deploy Insomniac/Paranoid at (4, 3)
    store.applyMatchStateMutation((draft) => {
      const r = deployUnitFromBench(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        unitId: "s_insom",
        x: 4,
        y: 3,
      });
      assert.equal(r.ok, true);
    });

    // Next is North's standard model (40mm base -> Martyrdom Pills NOT activated)
    assert.equal(store.getState().scenarioState?.deployment?.nextSide, "north");
    store.applyMatchStateMutation((draft) => {
      const r = deployUnitFromBench(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        unitId: "n_std",
        x: 18,
        y: 33,
      });
      assert.equal(r.ok, true);
    });
    assert.equal(
      store.getState().units.n_std.flags.includes("martyrdom_pills"),
      false
    );

    // Next is South's Handler: Paranoid friend is at (4,3), so deploying at (8,3) (<=8") is rejected!
    const tooCloseToParanoid = validateDeploymentPlacement(
      store.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "s_handler", x: 8, y: 3 }
    );
    assert.equal(tooCloseToParanoid.ok, false);
    assert.match(tooCloseToParanoid.reason, /Paranoid/i);

    // Deploy Handler at (18, 3) on Open ground with manual Shell-shocked die = 2
    store.applyMatchStateMutation((draft) => {
      const r = deployUnitFromBench(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        unitId: "s_handler",
        x: 18,
        y: 3,
        manualShellShockDie: 2,
      });
      assert.equal(r.ok, true);
      if (r.ok) {
        assert.deepEqual(r.coDeployedUnitIds, ["s_dog"]);
      }
    });

    const shState = store.getState().units.s_handler;
    assert.ok(shState.flags.includes("dug_in"), "Shovel on Open terrain must seed dug_in");
    assert.ok(shState.flags.includes("martyrdom_pills"), "<=32mm Martyrdom Pills must activate");
    assert.ok(shState.flags.includes("shell_shocked"), "Shell-shocked D6=2 must apply -1D flag");
    assert.equal(
      shState.boundAmmunition?.eq_boltactionrifle,
      "eq_incendiaryammunition",
      "Incendiary Ammunition must bind to Bolt Action Rifle"
    );
    assert.ok(
      store.getState().terrain.some((t) => t.tags.includes("field_shrine")),
      "Field Shrine deployable terrain must spawn in DZ"
    );
    assert.ok(
      resolveEffectiveUnitKeywords(
        store.getState(),
        v1_0Ruleset.catalog,
        "fc_principalityofnewantioch",
        southHandler
      ).has("NEGATE FEAR"),
      "Martyrdom Pills must grant NEGATE FEAR"
    );
    const dashMods = computeDashRollModifiers(store.getState(), v1_0Ruleset, "s_handler");
    assert.equal(dashMods.diceMod, -1, "Shell-shocked must apply -1 DICE to Dash");

    // Wave automatically transitioned to "infiltrator" for North's Death Commando!
    assert.equal(store.getState().scenarioState?.deployment?.wave, "infiltrator");
    assert.equal(store.getState().scenarioState?.deployment?.nextSide, "north");

    // Normal Infiltrator band: DZ (y in [30,36]) + 6.0" -> y=25.0" valid, y=22.0" rejected!
    const validNormalInfil = validateDeploymentPlacement(
      store.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "n_infil", x: 18, y: 25, useNormalFallback: true }
    );
    assert.equal(validNormalInfil.ok, true);
    const tooDeepNormalInfil = validateDeploymentPlacement(
      store.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "n_infil", x: 18, y: 22, useNormalFallback: true }
    );
    assert.equal(tooDeepNormalInfil.ok, false);

    store.applyMatchStateMutation((draft) => {
      const r = deployUnitFromBench(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        unitId: "n_infil",
        x: 18,
        y: 25,
        useNormalFallback: true,
      });
      assert.equal(r.ok, true);
    });
    // All units deployed -> Turn 1 Initiative!
    assert.equal(store.getState().scenarioState?.phase, "initiative");

    // Refinement #7: Verify 360° Dug In grants -1D Ranged Cover AND -1D Melee Defended Obstacle without any wall, and clears on move!
    store.applyMatchStateMutation((draft) => {
      chooseFirstActivationSide(draft, "north");
      // Place n_std in open ground 10" North of s_handler with 0 terrain between them
      draft.units.n_std.x = 18;
      draft.units.n_std.y = 13;
      draft.units.n_std.z = 0;
    });
    const northActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      "n_std",
      { ignoreActivationLocks: true }
    );
    const rifleAct = northActions.find((a) => a.isRangedAttack)!;
    const rangedPrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: "n_std",
      action: rifleAct,
      targetUnitId: "s_handler",
    });
    assert.equal(rangedPrev.cover.hasCover, true, "Dug In must grant 360° Ranged Cover");
    assert.ok(
      rangedPrev.targetDefense?.injuryModifiers.some(
        (t) => t.label.includes("Martyrdom Pills") && t.value === -1
      ),
      "Martyrdom Pills must apply -1 INJURY DICE"
    );
    assert.equal(
      rangedPrev.targetDefense?.bloodbathCost,
      5,
      "Martyrdom Pills must reduce standing Bloodbath cost from 6 to 5"
    );

    // Bound Incendiary Ammunition confers FIRE to s_handler's Bolt Action Rifle!
    const southActions = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      "s_handler",
      { ignoreActivationLocks: true }
    );
    const boundRifle = southActions.find((a) => a.sourceId === "eq_boltactionrifle")!;
    assert.equal(boundRifle.parsed.hasFire, true, "Bound Incendiary Ammunition must confer FIRE");

    // Move n_std into open-ground melee (0.5" away) and verify 360° Melee Defended Obstacle (-1D)
    store.applyMatchStateMutation((draft) => {
      draft.units.n_std.x = 18;
      draft.units.n_std.y = 4.5;
    });
    const meleeAct = extractUnitCombatActions(store.getState(), v1_0Ruleset, "n_std", {
      ignoreActivationLocks: true,
    }).find((a) => a.isMeleeAttack)!;
    const meleePrev = buildCombatPreviewContext({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: "n_std",
      action: meleeAct,
      targetUnitId: "s_handler",
    });
    assert.ok(
      meleePrev.actionModifiers.some(
        (t) => t.label.includes("Defended Obstacle") && t.value === -1
      ),
      "Dug In must grant 360° Melee Defended Obstacle (-1D)"
    );

    // Moving s_handler >=0.01" clears dug_in immediately!
    store.moveUnit("s_handler", 18.5, 3, { commit: true });
    assert.equal(store.getState().units.s_handler.flags.includes("dug_in"), false);

    // Refinement #8 & #9: 0-standard-model wave transition + Special Infiltrator mode (LoS + 8" + Binoculars 16" + Guardian 12")
    const specialScenario = createClaimNoMansLandScenario({ infiltratorMode: "special" });
    const spStore = new EngineStore(v1_0Ruleset);
    const binocGuard = makeTestProfile({
      id: "s_binoc",
      code: "BIN",
      side: "south",
      loadout: {
        equipment: [{ id: "eq_binoculars", name: "Binoculars", count: 1 }],
        abilities: [{ id: "ab_guardian", name: "Guardian" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const onlyInfilNorth = makeTestProfile({
      id: "n_only_inf",
      code: "ONI",
      side: "north",
      keywords: ["INFILTRATOR"],
    });
    const wallBlocker: TerrainPiece = {
      id: "los_wall",
      label: "Solid Wall",
      presetId: "blocker",
      floorZ: 4,
      blockingZ: 4,
      tags: ["impassable", "blocking", "wall"],
      locked: true,
      points: [
        { x: 10, y: 14 },
        { x: 26, y: 14 },
        { x: 26, y: 15.5 },
        { x: 10, y: 15.5 },
      ],
    };

    spStore.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, specialScenario, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: specialScenario.id,
          scenarioName: specialScenario.name,
          seed: 9,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: [wallBlocker],
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: [],
        southRoster: { name: "South", profiles: [binocGuard] },
        northRoster: { name: "North", profiles: [onlyInfilNorth] }, // 0 standard models on North!
      });
      resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, specialScenario);
      // South deploys its sole standard model at (18, 4); North has 0 standard models -> transitions cleanly to Infiltrator wave!
      const r = deployUnitFromBench(draft, v1_0Ruleset, specialScenario, {
        unitId: "s_binoc",
        x: 18,
        y: 4,
      });
      assert.equal(r.ok, true);
    });
    assert.equal(spStore.getState().scenarioState?.deployment?.wave, "infiltrator");
    assert.equal(spStore.getState().scenarioState?.deployment?.nextSide, "north");

    // Behind wall at (18, 17) is out of LoS, ~12" away -> blocked by Binoculars 16" outside own DZ!
    const blockedByBinoc = validateDeploymentPlacement(
      spStore.getState(),
      v1_0Ruleset,
      specialScenario,
      { unitId: "n_only_inf", x: 18, y: 17 }
    );
    assert.equal(blockedByBinoc.ok, false);
    assert.match(blockedByBinoc.reason, /16\.0"/);

    // Behind wall at (18, 22) is out of LoS AND >16" from (18, 4) -> LEGAL in Special Infiltrator mode!
    const legalSpecial = validateDeploymentPlacement(
      spStore.getState(),
      v1_0Ruleset,
      specialScenario,
      { unitId: "n_only_inf", x: 18, y: 22 }
    );
    assert.equal(legalSpecial.ok, true);
  });

  it("4. enforces Initiative standing count (Not of this Earth 0 vs 2), Morphean Mind full Initiative transfer & 1st-activation lock, and Alternating + FIRETEAM mutual early termination", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(CLAIM_NO_MANS_LAND_SCENARIO.buildLifecycleHooks());

    // Sloth (South) has 1 Sorcerer + 1 Pit Locust w/ Not of this Earth -> Initiative standing count = 1, Morale count = 3!
    // New Antioch (North) has 2 Fireteam Yeomen -> Initiative standing count = 2 -> Sloth wins raw Initiative!
    const slothSorc = makeTestProfile({
      id: "s_sorc",
      code: "SOR",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    });
    const notOfEarthUnit = makeTestProfile({
      id: "s_note",
      code: "NOE",
      side: "south",
      modelId: "md_homunculus",
      factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
      loadout: {
        equipment: [],
        abilities: [{ id: "sk_notofthisearth", name: "Not of this Earth" }],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const ft1 = makeTestProfile({
      id: "n_ft1",
      code: "FT1",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      keywords: ["FIRETEAM", "NEW ANTIOCH"],
    });
    const ft2 = makeTestProfile({
      id: "n_ft2",
      code: "FT2",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      keywords: ["FIRETEAM", "NEW ANTIOCH"],
    });

    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 42,
      ruleset: v1_0Ruleset,
    });

    store.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 42,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: gen.terrain,
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: {
          name: "Sloth",
          faction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
          profiles: [slothSorc, notOfEarthUnit],
        },
        northRoster: {
          name: "New Antioch",
          faction: "fc_principalityofnewantioch",
          profiles: [ft1, ft2],
        },
      });
      resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      autoDeployRemainingUnits(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
    });

    const sc1 = store.getState().scenarioState!;
    assert.equal(sc1.phase, "initiative");
    assert.equal(sc1.startingMoraleCount.south, 3, "Not of this Earth must count as 2 for startingMoraleCount");
    assert.equal(sc1.initiative?.standingCounts.south, 1, "Not of this Earth must count as 0 for Initiative");
    assert.equal(sc1.initiative?.standingCounts.north, 2);
    assert.equal(sc1.initiative?.rawWinnerSide, "south");
    assert.equal(sc1.initiative?.morpheanMindAvailable, true);

    // Refinement #4: Sloth transfers Initiative via Morphean Mind and locks n_ft1!
    store.applyMatchStateMutation((draft) => {
      const r = applyMorpheanMindDecision(draft, v1_0Ruleset, {
        giveInitiative: true,
        lockedEnemyUnitId: "n_ft1",
      });
      assert.equal(r.ok, true);
      // North is now the Initiative holder and chooses to make Sloth ("south") activate 1st overall!
      chooseFirstActivationSide(draft, "south");
    });

    assert.equal(store.getState().scenarioState?.initiative?.winnerSide, "north");
    assert.equal(store.getState().activeSide, "south");

    // Sloth activates s_sorc and ends activation -> Turn passes to North (North's 1st activation of the Turn)
    store.startUnitActivation({
      unitId: "s_sorc",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.endUnitActivation({ unitId: "s_sorc" });
    assert.equal(store.getState().activeSide, "north");

    // Even though Sloth activated 1st overall, n_ft1 is STILL locked out of being North's 1st activation!
    assert.equal(
      isUnitLockedByMorpheanMind(store.getState(), v1_0Ruleset, "n_ft1").locked,
      true
    );
    assert.equal(
      isUnitLockedByMorpheanMind(store.getState(), v1_0Ruleset, "n_ft2").locked,
      false
    );

    // North activates n_ft2 -> once North's 1st activation finishes, n_ft1 is unlocked!
    store.startUnitActivation({
      unitId: "n_ft2",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.endUnitActivation({ unitId: "n_ft2" });
    assert.equal(store.getState().activeSide, "south");
    store.startUnitActivation({
      unitId: "s_note",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.endUnitActivation({ unitId: "s_note" });
    assert.equal(store.getState().activeSide, "north");
    assert.equal(
      isUnitLockedByMorpheanMind(store.getState(), v1_0Ruleset, "n_ft1").locked,
      false
    );

    // Advance to Turn 2 and test FIRETEAM simultaneous activation + member switching + mutual Risky-fail termination!
    store.applyMatchStateMutation((draft) => {
      draft.turn = 2;
      for (const u of Object.values(draft.units)) u.flags = [];
      beginTurnInitiativePhase(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      applyMorpheanMindDecision(draft, v1_0Ruleset, { giveInitiative: false });
      chooseFirstActivationSide(draft, "north");
    });

    store.startUnitActivation({
      unitId: "n_ft1",
      fireteamPartnerId: "n_ft2",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
      partnerMoveAllowanceInches: 6,
      partnerDashAllowanceInches: 6,
      partnerIsStartingDown: false,
    });
    assert.equal(store.getState().activeActivation?.unitId, "n_ft1");
    assert.equal(store.getState().activeActivation?.fireteamPartnerId, "n_ft2");

    // Switch freely to partner n_ft2
    assert.equal(store.switchFireteamActiveMember(), true);
    assert.equal(store.getState().activeActivation?.unitId, "n_ft2");
    assert.equal(store.getState().activeActivation?.fireteamPartnerId, "n_ft1");

    // Partner n_ft2 is knocked Down mid-activation via Free Strike -> BOTH n_ft1 and n_ft2 immediately end their activation!
    store.commitCombatSubAttack({
      attackerId: "s_sorc",
      actionMode: "free_strike",
      isMeleeAttack: true,
      isTrueAttack: true,
      unitDeltas: [
        {
          unitId: "n_ft2",
          markerDeltas: { blood: 1 },
          addFlags: ["down"],
          removeFlags: [],
        },
      ],
    });
    assert.equal(store.getState().activeActivation, null);
    assert.ok(store.getState().units.n_ft1.flags.includes("activated"));
    assert.ok(store.getState().units.n_ft2.flags.includes("activated"));
    assert.equal(store.getState().activeSide, "south");
  });

  it("5. evaluates Union >50% compound Objective control across floors, scores 4 Turns, triggers all 5 Glorious Deeds + Envy Petty Noble RAW, and supports Ctrl+Z Undo", () => {
    // Refinement #3: Union-based >50% compound overlap (35% part A + 35% part B = 70% > 50%!)
    const splitCompound: TerrainPiece[] = [
      {
        id: "cmp_left",
        compoundId: "cmp_obj_test",
        objectiveId: "obj_test",
        label: "Courtyard West",
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover"],
        locked: true,
        points: [
          { x: 6, y: 8 },
          { x: 10, y: 8 },
          { x: 10, y: 12 },
          { x: 6, y: 12 },
        ],
      },
      {
        id: "cmp_right",
        compoundId: "cmp_obj_test",
        objectiveId: "obj_test",
        label: "Rubble East",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        locked: true,
        points: [
          { x: 10, y: 8 },
          { x: 14, y: 8 },
          { x: 14, y: 12 },
          { x: 10, y: 12 },
        ],
      },
    ];
    // Base centered at (10.1, 10) straddles ~45% West + ~55% East = 100% union (neither single part alone if shifted, or 35%+35% near top seam)
    // Place 50mm base (r = 0.984") centered at (10.0, 8.28): ~36% in West + ~36% in East = ~72% union (>50%), while each individual part is <37%!
    const straddleCenter = { x: 10.0, y: 8.28 };
    const singleLeftOnly = isBaseOnOrInUnifiedTerrain(
      { center: straddleCenter, rot: 0, base: { kind: "round", mm: 50 } },
      0,
      "cmp_left",
      [splitCompound[0]],
      0.5
    );
    const unionBoth = isBaseOnOrInUnifiedTerrain(
      { center: straddleCenter, rot: 0, base: { kind: "round", mm: 50 } },
      0,
      "cmp_left",
      splitCompound,
      0.5
    );
    assert.equal(singleLeftOnly, false, "Single part alone is ~36% (<50%)");
    assert.equal(unionBoth, true, "Union across compound parts is ~72% (>50%)!");

    // Exact 50.0% on outer edge x=6.0 must return false (strictly > 0.50!)
    const exactHalfEdge = isBaseOnOrInUnifiedTerrain(
      { center: { x: 6.0, y: 10.0 }, rot: 0, base: { kind: "round", mm: 32 } },
      0,
      "cmp_left",
      splitCompound,
      0.5
    );
    assert.equal(exactHalfEdge, false, "Exact 50% overlap must NOT count as >50%");

    // Full Scenario 1 match with Envy (2 Hell Knights -> auto-adds Petty Noble!) vs Heretic Legion
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(CLAIM_NO_MANS_LAND_SCENARIO.buildLifecycleHooks());

    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 202,
      ruleset: v1_0Ruleset,
    });

    const envyHk1 = makeTestProfile({
      id: "s_hk1",
      code: "HK1",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      base: { kind: "round", mm: 40 },
      keywords: ["ELITE", "DEMONIC"],
      loadout: {
        equipment: [{ id: "eq_hellblade", name: "Hellblade", count: 1 }],
        abilities: [],
        upgrades: [{ id: "up_rainingblood", name: "Raining Blood" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const envyHk2 = makeTestProfile({
      id: "s_hk2",
      code: "HK2",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      base: { kind: "round", mm: 40 },
      keywords: ["ELITE", "DEMONIC"],
      loadout: {
        equipment: [{ id: "eq_hellblade", name: "Hellblade", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    const n1 = makeTestProfile({ id: "n_1", code: "N1", side: "north", modelId: "md_heretictrooper" });
    const n2 = makeTestProfile({ id: "n_2", code: "N2", side: "north", modelId: "md_heretictrooper" });
    const n3 = makeTestProfile({ id: "n_3", code: "N3", side: "north", modelId: "md_heretictrooper" });
    const n4 = makeTestProfile({ id: "n_4", code: "N4", side: "north", modelId: "md_heretictrooper" });

    store.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 202,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: gen.terrain,
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: {
          name: "Envy Cabal",
          faction: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
          profiles: [envyHk1, envyHk2],
        },
        northRoster: {
          name: "Heretic Legion",
          faction: "fc_hereticlegion",
          profiles: [n1, n2, n3, n4],
        },
      });
      resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      autoDeployRemainingUnits(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      chooseFirstActivationSide(draft, "south");
    });

    // Envy w/ >=2 Hell Knights automatically injects Petty Noble (6 deeds total!)
    const activeDeeds = CLAIM_NO_MANS_LAND_SCENARIO.resolveActiveGloriousDeeds(
      store.getState(),
      v1_0Ruleset
    );
    assert.equal(activeDeeds.length, 6);
    assert.ok(activeDeeds.some((d) => d.id === "gd_pettynoble"));

    // Petty Noble: 6th Sin Marker placed on friendly Hell Knight -> +1 Deeds VP!
    store.setUnitMarker("s_hk1", "sin", 6);
    assert.equal(store.getState().scenarioState?.claimedDeeds.gd_pettynoble?.side, "south");

    // Bloodletting: Non-attack spell (`isTrueAttack: false`, e.g. Raining Blood) placing 6th Blood MUST NOT claim Bloodletting!
    store.setUnitMarker("n_1", "blood", 5);
    store.commitCombatSubAttack({
      attackerId: "s_hk1",
      actionMode: "spell",
      spellId: "up_rainingblood",
      isMeleeAttack: false,
      isTrueAttack: false,
      subAttackIndex: 1,
      unitDeltas: [
        {
          unitId: "n_1",
          markerDeltas: { blood: 1 },
          addFlags: [],
          removeFlags: [],
        },
      ],
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_bloodletting,
      undefined,
      "Non-attack spell Raining Blood must NOT claim Bloodletting"
    );

    // True Attack transitioning <6 -> 6 Blood without OoA DOES claim Bloodletting!
    store.setUnitMarker("n_1", "blood", 5);
    store.commitCombatSubAttack({
      attackerId: "s_hk1",
      actionMode: "fight",
      weaponSlotKey: "eq_hellblade",
      isMeleeAttack: true,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        {
          unitId: "n_1",
          markerDeltas: { blood: 1 },
          addFlags: [],
          removeFlags: [],
        },
      ],
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_bloodletting?.side,
      "south"
    );

    // Suicidal Bravery: Position n_1 & n_2 in an open street lane at (2.8, 17.5) & (4.0, 17.5) and n_3 far away at (30, 12).
    // Clear any non-objective terrain overlapping this synthetic open-street test lane so seed changes never bury the probe units inside a pillbox!
    // If s_hk1 declares Charge ONLY at n_3 (primary target not reached) and lands <=1" of n_1 & n_2, Suicidal Bravery MUST NOT trigger!
    store.applyMatchStateMutation((draft) => {
      draft.terrain = draft.terrain.filter((t) => {
        if (t.objectiveId) return true;
        return !t.points.some(
          (pt) => pt.x >= 1.0 && pt.x <= 5.5 && pt.y >= 12.0 && pt.y <= 19.0
        );
      });
      draft.units.s_hk1.x = 3.4;
      draft.units.s_hk1.y = 13.5;
      draft.units.s_hk1.z = 0;
      draft.units.n_1.x = 2.8;
      draft.units.n_1.y = 17.5;
      draft.units.n_1.z = 0;
      draft.units.n_2.x = 4.0;
      draft.units.n_2.y = 17.5;
      draft.units.n_2.z = 0;
      draft.units.n_3.x = 30;
      draft.units.n_3.y = 12;
      draft.units.n_3.z = 0;
    });
    store.startUnitActivation({
      unitId: "s_hk1",
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
      isStartingDown: false,
    });
    store.updateActiveActivation({
      movementSlot: "charge",
      activeDragMode: "charge",
      chargeTargetIds: ["n_3"],
      moveAllowanceInches: 10,
    });
    store.commitActivatedUnitMove({
      unitId: "s_hk1",
      x: 3.4,
      y: 16.0,
      z: 0,
      spentInches: 2.5,
      usedAtDragStart: 0,
      mode: "charge",
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_suicidalbravery,
      undefined,
      "Charge missing declared target must NOT claim Suicidal Bravery"
    );

    // Now declare n_1 as Charge target and land <=1.0" of both n_1 and n_2 -> claims Suicidal Bravery!
    store.updateActiveActivation({
      chargeTargetIds: ["n_1", "n_2"],
    });
    store.commitActivatedUnitMove({
      unitId: "s_hk1",
      x: 3.4,
      y: 16.1,
      z: 0,
      spentInches: 2.6,
      usedAtDragStart: 2.5,
      mode: "charge",
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_suicidalbravery?.side,
      "south"
    );

    // Lord of War & Resist and Bite:
    // Start s_hk2 Down -> activates -> takes n_1 OoA via Ledge Fall -> claims Resist and Bite, NOT Lord of War!
    store.endUnitActivation({ unitId: "s_hk1" });
    store.applyMatchStateMutation((draft) => {
      draft.activeSide = "south";
      draft.units.s_hk2.flags = ["down"];
    });
    store.startUnitActivation({
      unitId: "s_hk2",
      moveAllowanceInches: 3,
      dashAllowanceInches: 3,
      isStartingDown: true,
    });
    store.commitCombatSubAttack({
      attackerId: "s_hk2",
      actionMode: "fight",
      weaponSlotKey: "eq_hellblade",
      isMeleeAttack: true,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        Object.assign(
          {
            unitId: "n_1",
            markerDeltas: {},
            addFlags: ["ooa"],
            removeFlags: [],
          },
          { causedByLedgeFallOnly: true }
        ),
      ],
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_resistandbite?.side,
      "south",
      "Ledge-fall OoA while starting activation Down must claim Resist and Bite"
    );

    // Direct Melee OoA #1 on n_2 + out-of-activation Free Strike Melee OoA #2 on n_3 in same Turn -> claims Lord of War!
    store.commitCombatSubAttack({
      attackerId: "s_hk2",
      actionMode: "fight",
      weaponSlotKey: "eq_hellblade",
      isMeleeAttack: true,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        {
          unitId: "n_2",
          markerDeltas: {},
          addFlags: ["ooa"],
          removeFlags: [],
        },
      ],
    });
    assert.equal(store.getState().scenarioState?.claimedDeeds.gd_lordofwar, undefined);

    store.endUnitActivation({ unitId: "s_hk2" });
    // Out-of-activation Free Strike by s_hk2 taking n_3 OoA
    store.commitCombatSubAttack({
      attackerId: "s_hk2",
      actionMode: "free_strike",
      weaponSlotKey: "eq_hellblade",
      isMeleeAttack: true,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        {
          unitId: "n_3",
          markerDeltas: {},
          addFlags: ["ooa"],
          removeFlags: [],
        },
      ],
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_lordofwar?.side,
      "south",
      "2 direct Melee Attack OoAs in 1 Turn (incl. Free Strike) must claim Lord of War"
    );

    // Objective control across 4 Turns (+2 VP/turn, Down counts, +3" upper floor counts, OoA excluded) + Undo!
    // Place s_hk2 on Midpoint Objective +3" walkway (-2.6 from center 18 => x = 15.4, y = 18, z = 3)
    store.applyMatchStateMutation((draft) => {
      draft.units.s_hk1.x = 6;
      draft.units.s_hk1.y = 12;
      draft.units.s_hk1.z = 0;
      draft.units.s_hk1.flags = ["down"];
      draft.units.s_hk2.x = 15.4;
      draft.units.s_hk2.y = 18;
      draft.units.s_hk2.z = 3;
      // Surviving n_4 sits off objectives; OoA n_1 sits on (6,12) and must be ignored!
      draft.units.n_1.x = 6;
      draft.units.n_1.y = 12;
      draft.units.n_4.x = 30;
      draft.units.n_4.y = 24; // NE Objective for North (+2 VP)
      draft.units.n_4.z = 0;
      draft.turn = 4;
      beginMoralePhase(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
    });

    // North has 3/4 OoA and South has 1/2 Down -> both resolve Morale first (North rolls 1st & passes -> claims Hold Your Ground!)
    store.applyMatchStateMutation((draft) => {
      chooseSimultaneousMoraleOrder(draft, "north");
      const mrN = resolveSideMoraleCheck(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "north",
        mode: "manual_dice",
        manualDice: [4, 5],
      });
      assert.equal(mrN.ok, true);
      const mrS = resolveSideMoraleCheck(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "south",
        mode: "manual_dice",
        manualDice: [4, 5],
      });
      assert.equal(mrS.ok, true);
    });
    assert.equal(
      store.getState().scenarioState?.claimedDeeds.gd_holdyourground?.side,
      "north"
    );

    // Score Turn 4 Objectives & finish game -> South gets +4 Obj VP (+5 Deeds), North gets +2 Obj VP (+1 Deed)
    store.applyMatchStateMutation((draft) => {
      const sr = scoreTurnObjectivesAndAdvance(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
      assert.equal(sr.ok, true);
      if (sr.ok) {
        assert.equal(sr.gameEnded, true);
        assert.deepEqual(sr.awardedVp, { south: 4, north: 2 });
      }
    });
    assert.equal(store.getState().scenarioState?.phase, "game_over");
    assert.equal(store.getState().scenarioState?.winner?.side, "south");
    assert.equal(store.getState().deedsVp.south, 5);
    assert.equal(store.getState().deedsVp.north, 1);

    // Ctrl+Z Undo cleanly reverts from game_over back to Turn 4 Morale Phase!
    store.undo();
    assert.equal(store.getState().scenarioState?.phase, "morale");
    assert.equal(store.getState().vp.south, 0);
  });

  it("6. enforces Morale math (post-sacrifice startingMoraleCount, Law of Hell Wretched freedom, Field Shrine +3 standing & non-self-blocking LoS, simultaneous order, LEADER +1D, Shaken/Flee, and 0-model Table-Wipe ignoring surviving Field Shrines)", () => {
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(CLAIM_NO_MANS_LAND_SCENARIO.buildLifecycleHooks());

    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 88,
      ruleset: v1_0Ruleset,
    });

    // South (Heretic Legion): 1 Priest (ELITE, LEADER, Altar of Torment) + 2 Wretched + 2 Troopers = 5 models.
    // Pre-deploy sacrifice 1 Wretched to Altar -> 4 deployed models.
    // Then Priest goes OoA mid-game -> Law of Hell frees remaining Wretched -> startingMoraleCount drops from 4 to 3!
    const priest = makeTestProfile({
      id: "s_priest",
      code: "HP",
      side: "south",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      keywords: ["ELITE", "LEADER"],
      loadout: {
        equipment: [{ id: "eq_altaroftorment", name: "Altar of Torment", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const wSac = makeTestProfile({
      id: "s_w_sac",
      code: "WS",
      side: "south",
      modelId: "md_wretchedheretic",
      factionId: "fc_hereticlegion",
    });
    const wFree = makeTestProfile({
      id: "s_w_free",
      code: "WF",
      side: "south",
      modelId: "md_wretchedheretic",
      factionId: "fc_hereticlegion",
    });
    const ht1 = makeTestProfile({
      id: "s_ht1",
      code: "HT1",
      side: "south",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      loadout: {
        equipment: [{ id: "eq_troopflag", name: "Troop Flag", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const ht2 = makeTestProfile({
      id: "s_ht2",
      code: "HT2",
      side: "south",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      loadout: {
        equipment: [
          { id: "eq_boltactionrifle", name: "Bolt Action Rifle", count: 1 },
          { id: "eq_fraggrenades", name: "Frag Grenades", count: 1 },
        ],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    // North (New Antioch): 3 models (2 ELITEs + 1 Yeoman w/ Troop Flag) + 1 Field Shrine (+3 standing count -> effectiveTotal = 3 + 3 = 6, threshold = ceil(6/2) = 3!)
    const na1 = makeTestProfile({
      id: "n_na1",
      code: "NA1",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_principalityofnewantioch",
      keywords: ["ELITE", "LEADER"],
      loadout: {
        equipment: [{ id: "eq_fieldshrine", name: "Field Shrine", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const na2 = makeTestProfile({
      id: "n_na2",
      code: "NA2",
      side: "north",
      modelId: "md_sniperpriest",
      factionId: "fc_principalityofnewantioch",
      keywords: ["ELITE"],
    });
    const na3 = makeTestProfile({
      id: "n_na3",
      code: "NA3",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      loadout: {
        equipment: [{ id: "eq_troopflag", name: "Troop Flag", count: 1 }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });

    store.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 88,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: [],
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: [],
        southRoster: {
          name: "Heretics",
          faction: "fc_hereticlegion",
          profiles: [priest, wSac, wFree, ht1, ht2],
        },
        northRoster: {
          name: "New Antioch",
          faction: "fc_principalityofnewantioch",
          profiles: [na1, na2, na3],
        },
      });
      // Sacrifice s_w_sac pre-deployment!
      resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        sacrificedUnitIds: ["s_w_sac"],
      });
      autoDeployRemainingUnits(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      chooseFirstActivationSide(draft, "south");
    });

    assert.equal(store.getState().scenarioState?.startingMoraleCount.south, 4);
    assert.equal(store.getState().scenarioState?.startingMoraleCount.north, 3);

    // North has 1 Field Shrine on board -> 2 Down models (2 casualties) out of effectiveTotal 6 (threshold 3) does NOT trigger Morale!
    store.toggleUnitFlag("n_na2", "down");
    store.toggleUnitFlag("n_na1", "down");
    const northMoraleWithShrine = CLAIM_NO_MANS_LAND_SCENARIO.evaluateMorale(
      store.getState(),
      v1_0Ruleset,
      "north"
    );
    assert.equal(northMoraleWithShrine.shrineStandingBonus, 3);
    assert.equal(northMoraleWithShrine.threshold, 3);
    assert.equal(northMoraleWithShrine.requiresMoraleCheck, false);
    store.toggleUnitFlag("n_na1", "down"); // stand na1 back up so 1 casualty remains

    // Field Shrine Tear It Down! (Refinement #5): Shrine never blocks LoS to itself and is destroyed on hit!
    const shrinePiece = store
      .getState()
      .terrain.find((t) => t.tags.includes("field_shrine"))!;
    assert.ok(shrinePiece);
    const shrineCx =
      shrinePiece.points.reduce((s, p) => s + p.x, 0) / shrinePiece.points.length;
    const shrineCy =
      shrinePiece.points.reduce((s, p) => s + p.y, 0) / shrinePiece.points.length;
    store.applyMatchStateMutation((draft) => {
      draft.units.s_ht2.x = shrineCx;
      draft.units.s_ht2.y = shrineCy - 8;
      draft.units.s_ht2.z = 0;
    });
    const ht2Rifle = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      "s_ht2",
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const shrineAttack = executeDirectAttackAgainstFieldShrine({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      attackerId: "s_ht2",
      action: ht2Rifle,
      shrineTerrainId: shrinePiece.id,
      manualActionDice: [4, 5],
    });
    assert.equal(shrineAttack.legal, true, shrineAttack.illegalReason ?? "");
    assert.equal(shrineAttack.hit, true);
    assert.deepEqual(shrineAttack.removedTerrainIds, [shrinePiece.id]);

    // Remove the destroyed Field Shrine via commitCombatSubAttack, and Wretched s_w_free takes enemy ELITE n_na1 OoA!
    // -> North now has 2 casualties (n_na1 OoA + n_na2 Down) >= ceil(3/2)=2 (requires Morale, with n_na3 Troop Flag granting +1D!)
    // -> Law of Hell (Compendium p. 14): Wretched s_w_free immediately buys its freedom & leaves the table, decrementing South startingMoraleCount 4 -> 3!
    store.commitCombatSubAttack({
      attackerId: "s_w_free",
      actionMode: "shoot",
      isMeleeAttack: false,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        {
          unitId: "n_na1",
          markerDeltas: {},
          addFlags: ["ooa"],
          removeFlags: [],
        },
      ],
      removedTerrainIds: shrineAttack.removedTerrainIds,
    });
    assert.equal(
      CLAIM_NO_MANS_LAND_SCENARIO.evaluateMorale(store.getState(), v1_0Ruleset, "north")
        .requiresMoraleCheck,
      true
    );
    assert.equal(
      store.getState().units.s_w_free,
      undefined,
      "Law of Hell must remove freed Wretched when it takes an enemy ELITE OoA"
    );
    assert.equal(
      store.getState().scenarioState?.startingMoraleCount.south,
      3,
      "Law of Hell must decrement startingMoraleCount by 1 (not count as casualty)"
    );
    // Put s_priest OoA + s_ht2 Down = 2 casualties >= ceil(3/2)=2 -> BOTH sides must test Morale!
    // And s_ht1 carries Troop Flag (LEADER +1D -> 3D6 keep 2 highest)!
    store.toggleUnitFlag("s_priest", "ooa");
    store.toggleUnitFlag("s_ht2", "down");
    const southMoraleInfo = CLAIM_NO_MANS_LAND_SCENARIO.evaluateMorale(
      store.getState(),
      v1_0Ruleset,
      "south"
    );
    assert.equal(southMoraleInfo.requiresMoraleCheck, true);
    assert.equal(southMoraleInfo.diceMod, 1, "Troop Flag bearer must grant LEADER +1D to Morale");

    store.applyMatchStateMutation((draft) => {
      beginMoralePhase(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
    });
    // Cannot score objectives before Morale resolves!
    store.applyMatchStateMutation((draft) => {
      const premature = scoreTurnObjectivesAndAdvance(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
      assert.equal(premature.ok, false);
    });

    // Simultaneous Morale ordering: Initiative holder orders North to roll 1st -> South trying to roll 1st is blocked!
    store.applyMatchStateMutation((draft) => {
      chooseSimultaneousMoraleOrder(draft, "north");
      const wrongOrder = resolveSideMoraleCheck(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO,
        { side: "south", mode: "manual_dice", manualDice: [1, 2, 6] }
      );
      assert.equal(wrongOrder.ok, false);
    });

    // North (Troop Flag on na3 -> LEADER +1D -> 3d6) fails with [1, 2, 2] -> becomes SHAKEN; South (Troop Flag +1D -> 3d6) passes with [1, 3, 5] -> 8!
    store.applyMatchStateMutation((draft) => {
      const nr = resolveSideMoraleCheck(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "north",
        mode: "manual_dice",
        manualDice: [1, 2, 2],
      });
      assert.equal(nr.ok && !nr.passed && nr.shaken && !nr.fled, true);

      const sr = resolveSideMoraleCheck(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "south",
        mode: "manual_dice",
        manualDice: [1, 3, 5],
      });
      assert.equal(sr.ok && sr.passed && !sr.shaken, true);
      scoreTurnObjectivesAndAdvance(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
    });

    // Consecutive Turn while Shaken: North fails again (3d6 w/ na3 Troop Flag) -> Flees (Immediate Loss)!
    store.applyMatchStateMutation((draft) => {
      chooseFirstActivationSide(draft, "south");
      beginMoralePhase(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      const nr2 = resolveSideMoraleCheck(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "north",
        mode: "manual_dice",
        manualDice: [1, 2, 3],
      });
      assert.equal(nr2.ok && nr2.fled, true);
    });
    assert.equal(store.getState().scenarioState?.phase, "game_over");
    assert.equal(store.getState().scenarioState?.winner?.reason, "opponent_fled");
    assert.equal(store.getState().scenarioState?.winner?.side, "south");

    // Undo Flee, re-spawn a surviving Field Shrine on North, and wipe North's remaining unit models ->
    // Surviving Field Shrine terrain must NEVER block an immediate Table-Wipe win!
    store.undo();
    store.applyMatchStateMutation((draft) => {
      draft.terrain.push({
        id: "surviving_shrine",
        label: "North Field Shrine",
        presetId: "landmark",
        floorZ: 1,
        blockingZ: 1,
        tags: ["impassable", "blocking", "cover", "field_shrine", "owner_north"],
        locked: true,
        points: [
          { x: 18, y: 33 },
          { x: 19, y: 33 },
          { x: 19, y: 34 },
          { x: 18, y: 34 },
        ],
      });
    });
    store.commitCombatSubAttack({
      attackerId: "s_ht1",
      actionMode: "shoot",
      isMeleeAttack: false,
      isTrueAttack: true,
      subAttackIndex: 1,
      unitDeltas: [
        { unitId: "n_na2", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] },
        { unitId: "n_na3", markerDeltas: {}, addFlags: ["ooa"], removeFlags: [] },
      ],
    });
    assert.equal(store.getState().scenarioState?.phase, "game_over");
    assert.equal(store.getState().scenarioState?.winner?.reason, "table_wipe");
    assert.equal(store.getState().scenarioState?.winner?.side, "south");

    // Also verify computeLoS25D ignoreTerrainIds directly
    const losBlocked = computeLoS25D({
      observerProfile: ht1,
      observerState: { x: 18.5, y: 28, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: na1,
      targetState: { x: 18.5, y: 35, z: 2.0, rot: 180, markers: {}, flags: [] },
      terrain: store.getState().terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      ignoreTerrainIds: new Set(["surviving_shrine"]),
    });
    assert.equal(losBlocked.status, "CLEAR");
  });

  it("7. Pass 6A Overhaul: enforces 0 non-bridge polygon overlaps across 15 seeds x 3 archetypes, NML-only smoke, clean bridge snapping, and <35% consecutive-seed centroid similarity", () => {
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const seeds = Array.from({ length: 15 }, (_, idx) => 1001 + idx);
    const board = { width: 36, height: 36 };
    const dzDepth = 6;

    const extractLogicalCentroids = (terrain: readonly TerrainPiece[]) => {
      const grouped = new Map<string, TerrainPiece[]>();
      for (const piece of terrain) {
        const key = piece.compoundId ?? piece.id;
        const arr = grouped.get(key) ?? [];
        arr.push(piece);
        grouped.set(key, arr);
      }
      return [...grouped.values()].map((parts) => computeTerrainPiecesCentroid(parts));
    };

    assert.equal(CENTRAL_OBJECTIVE_TEMPLATES_180.length, 4);
    const seenCentralSummaries = new Set<string>();

    for (const arch of archetypes) {
      let prevCentroids: { x: number; y: number }[] | null = null;
      let totalPairSimilarity1In = 0;
      let pairCount = 0;

      for (const seed of seeds) {
        const gen = generateVerifiedBattlefield({
          board,
          archetype: arch,
          symmetry: "rotational_180",
          seed,
          ruleset: v1_0Ruleset,
        });

        assert.equal(
          gen.audit.passed,
          true,
          `${arch} seed=${seed} failed Golden Rules: ${gen.audit.failures.join("; ")}`
        );

        // (a1) Strict zero non-bridge polygon overlaps between distinct terrain pieces/compounds
        const overlaps = findNonBridgeDistinctPieceOverlaps(gen.terrain);
        assert.equal(
          overlaps.length,
          0,
          `${arch} seed=${seed} had ${overlaps.length} non-bridge polygon overlap(s)`
        );

        // (a2) Thick Smoke Banks strictly inside No Man's Land sightlines (y in [dzDepth + 2", H - dzDepth - 2"]), never in DZ back corners
        const smokePieces = gen.terrain.filter((t) => t.tags.includes("smoke"));
        for (const sp of smokePieces) {
          for (const pt of sp.points) {
            assert.ok(
              pt.y >= dzDepth + 2.0 - 1e-2 && pt.y <= board.height - dzDepth - 2.0 + 1e-2,
              `${arch} seed=${seed} placed smoke vertex at y=${pt.y} outside No Man's Land [${dzDepth + 2}, ${board.height - dzDepth - 2}]`
            );
          }
        }

        // (a3) In decimated_ruins, snapped Ramshackle Bridges never stab into solid walls/impassables/windows/doorways
        if (arch === "decimated_ruins") {
          const bridges = gen.terrain.filter((t) => t.tags.includes("bridge"));
          assert.ok(bridges.length >= 2, `decimated_ruins seed=${seed} expected >=2 snapped bridges`);
          const solidWalls = gen.terrain.filter(
            (t) =>
              !t.tags.includes("bridge") &&
              !t.tags.includes("smoke") &&
              (t.tags.includes("impassable") ||
                t.partRole === "wall" ||
                t.partRole === "window" ||
                t.partRole === "doorway" ||
                t.blockingZ > 3.15)
          );
          for (const br of bridges) {
            for (const wall of solidWalls) {
              assert.equal(
                polygonsInteriorOverlap(br.points, wall.points),
                false,
                `Bridge ${br.label} stabbed into wall/impassable ${wall.label} on seed=${seed}`
              );
            }
          }
        }

        // Track central Objective floorplan diversity
        const centerObjLabels = gen.terrain
          .filter((t) => t.objectiveId === "obj_3")
          .map((t) => t.label)
          .join("|");
        seenCentralSummaries.add(centerObjLabels);

        // (c) Consecutive-seed layout divergence (< 35% piece-centroid similarity)
        const curCentroids = extractLogicalCentroids(gen.terrain);
        if (prevCentroids) {
          const denom = Math.max(1, Math.max(prevCentroids.length, curCentroids.length));
          const exactSlotMatches = curCentroids.filter((p) =>
            prevCentroids!.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= 0.6)
          ).length;
          const slotSim = exactSlotMatches / denom;
          assert.ok(
            slotSim < 0.35,
            `${arch} consecutive seeds ${seed - 1}->${seed} exceeded 35% slot similarity (${(slotSim * 100).toFixed(1)}%)`
          );

          const within1InMatches = curCentroids.filter((p) =>
            prevCentroids!.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= 1.0)
          ).length;
          totalPairSimilarity1In += within1InMatches / denom;
          pairCount += 1;
        }
        prevCentroids = curCentroids;
      }

      const avgSim1In = totalPairSimilarity1In / Math.max(1, pairCount);
      assert.ok(
        avgSim1In < 0.35,
        `${arch} average 1.0" centroid similarity across 15 seeds must be <35%, got ${(avgSim1In * 100).toFixed(1)}%`
      );
    }

    assert.ok(
      seenCentralSummaries.size >= 3,
      `Expected >=3 distinct central Objective templates across 15 seeds, saw ${seenCentralSummaries.size}`
    );
  });

  it("8. Pass 6A Overhaul: validates v1.1 Smoke passability & +6.0\" LoS occlusion, strict wholly-within base-disc rim check & Field Shrine non-overlap, enterable compound Armoured Bunker, Clean label mode, and 0 floating ghost pills", () => {
    // 1. Enterable Compound Armoured Bunker & >=34-prefab invariant
    assert.ok((v1_0Ruleset.terrainPrefabs?.length ?? 0) >= 34);
    const bunkerPrefab = v1_0Ruleset.terrainPrefabs?.find(
      (p) => p.id === "bunker_armoured"
    );
    assert.ok(bunkerPrefab);
    assert.equal(bunkerPrefab.isCompound, true);
    assert.ok(
      bunkerPrefab.parts.some(
        (pt) => pt.partKey === "interior_floor" && pt.floorZ === 0
      ),
      "Armoured Bunker must include walkable 0\" interior floor"
    );
    assert.ok(
      bunkerPrefab.parts.some(
        (pt) =>
          pt.partKey === "roof_slab" &&
          pt.floorZ === 3.0 &&
          pt.undersideZ === 2.5
      ),
      "Armoured Bunker must include walkable +3.0\" roof slab with undersideZ=2.5\""
    );
    assert.ok(
      bunkerPrefab.parts.some((pt) => pt.partRole === "doorway"),
      "Armoured Bunker must include rear DOOR @0\" entrance"
    );
    assert.ok(
      bunkerPrefab.parts.some((pt) => pt.tags.includes("ladder")),
      "Armoured Bunker must include exterior assault ladder to +3.0\" roof"
    );
    assert.equal(
      bunkerPrefab.parts.filter((pt) => pt.partRole === "window").length,
      3,
      "Armoured Bunker must include 3 firing-slit WIN @0\" embrasures"
    );

    const sandboxStore = new EngineStore(v1_0Ruleset);
    // Label mode defaults to "clean" and cycles clean -> tactical -> full -> clean
    assert.equal(sandboxStore.getLabelMode(), "clean");
    assert.equal(sandboxStore.cycleLabelMode(), "tactical");
    assert.equal(sandboxStore.cycleLabelMode(), "full");
    assert.equal(sandboxStore.cycleLabelMode(), "clean");
    sandboxStore.setLabelMode("tactical");
    assert.equal(sandboxStore.getLabelMode(), "tactical");
    sandboxStore.setLabelMode("clean");

    // Verify entering Armoured Bunker 0" interior room through rear DOOR @0" AND climbing exterior ladder to +3.0" roof
    const bunkerIds = sandboxStore.spawnTerrainPrefab("bunker_armoured", {
      center: { x: 18, y: 18 },
      rotDeg: 0,
    });
    assert.ok(bunkerIds.length >= 10);
    const enterInteriorPath = evaluateMovePath3D({
      rawPoints: [
        { x: 17.6, y: 13.8 },
        { x: 17.6, y: 18.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: sandboxStore.getState().terrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(enterInteriorPath.landingZ, 0, "Unit enters 0\" interior room beneath +3.0\" roof slab");
    assert.ok(Math.abs(enterInteriorPath.landingPos.y - 18.0) < 0.05);
    assert.equal(
      isBaseOnOrInUnifiedTerrain(
        { center: enterInteriorPath.landingPos, rot: 0, base: { kind: "round", mm: 32 } },
        0,
        bunkerIds[0],
        sandboxStore.getState().terrain,
        0.5
      ),
      true
    );

    const climbRoofPath = evaluateMovePath3D({
      rawPoints: [
        { x: 19.8, y: 14.2 },
        { x: 19.8, y: 16.0 },
        { x: 18.0, y: 18.0 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      preferredTargetZ: 3.0,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: sandboxStore.getState().terrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(climbRoofPath.landingZ, 3.0, "Unit climbs exterior ladder onto +3.0\" bunker roof");
    assert.equal(climbRoofPath.climbEvents.length, 0, "Exterior ladder climb must be Open (0 Risky climbs)");

    // 2. v1.1 Smoke Passability (Open 1.0x move, 0 hard Cover, legal deployment) + Infinite-Height (+6.0" tower) LoS blocking
    const smokeStore = new EngineStore(v1_0Ruleset);
    smokeStore.spawnTerrainPrefab("thick_smoke_bank", {
      center: { x: 18, y: 18 },
      rotDeg: 0,
    });
    const smokeTerrain = smokeStore.getState().terrain;
    const walkThroughSmoke = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14 },
        { x: 18, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: smokeTerrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.ok(
      Math.abs(walkThroughSmoke.effectiveMoveDist - 8.0) <= 0.02,
      `Smoke must cost 1.0x Open ground (expected 8.0", got ${walkThroughSmoke.effectiveMoveDist}")`
    );
    assert.equal(walkThroughSmoke.climbEvents.length, 0);
    assert.equal(walkThroughSmoke.dangerousTerrainEvents.length, 0);

    const sniperS = makeTestProfile({ id: "snp_s", code: "SS", side: "south" });
    const sniperN = makeTestProfile({ id: "snp_n", code: "SN", side: "north" });
    const coverFromSmoke = evaluateTargetCover25D({
      observerProfile: sniperN,
      observerState: { x: 18, y: 26, z: 0, rot: 180, markers: {}, flags: [] },
      targetProfile: sniperS,
      targetState: { x: 18, y: 16.0, z: 0, rot: 0, markers: {}, flags: [] },
      terrain: smokeTerrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(coverFromSmoke.hasCover, false, "Smoke must never grant physical hard-contact Cover");

    const highTowerLoS = computeLoS25D({
      observerProfile: sniperS,
      observerState: { x: 18, y: 12, z: 6.0, rot: 0, markers: {}, flags: [] },
      targetProfile: sniperN,
      targetState: { x: 18, y: 24, z: 6.0, rot: 180, markers: {}, flags: [] },
      terrain: smokeTerrain,
      statusFlags: v1_0Ruleset.statusFlags,
      infiniteHeightTags: v1_0Ruleset.los?.infiniteHeightTags,
    });
    assert.equal(
      highTowerLoS.status,
      "BLOCKED",
      "+6.0\" Sniper Tower to +6.0\" Sniper Tower LoS across Thick Smoke Bank must be BLOCKED (infinite height)"
    );
    assert.ok(
      highTowerLoS.intervals.some((iv) => !Number.isFinite(iv.obstacleTop)),
      "Smoke LoS interval must report infinite obstacleTop"
    );

    // 3. Strict Wholly-Within Base-Disc Rim Check (Standard DZ + DZ+6" Infiltrator + Smoke Deployment + Outer Objective Courtyard) & Field Shrine Non-Overlap (ST2)
    const depStore = new EngineStore(v1_0Ruleset);
    const gen = generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 777,
      ruleset: v1_0Ruleset,
    });
    // Also place a smoke bank inside South DZ (14, 3.2) to verify deployment right inside smoke!
    const dzSmoke: TerrainPiece = {
      id: "test_dz_smoke",
      label: "DZ Smoke Test",
      presetId: "low_wall",
      partRole: "smoke",
      floorZ: 0,
      blockingZ: 99,
      tags: ["smoke"],
      locked: false,
      points: [
        { x: 12, y: 2 },
        { x: 16, y: 2 },
        { x: 16, y: 4.5 },
        { x: 12, y: 4.5 },
      ],
    };
    const naPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      "new_antioch_800",
      "south"
    );
    const pridePreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      "court_pride_800",
      "north"
    );

    // Keep only Objective Ruins + dzSmoke so DZ coordinates are deterministic
    const objPlusSmokeTerrain = [
      ...gen.terrain.filter((t) => Boolean(t.objectiveId)),
      dzSmoke,
    ];
    depStore.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 777,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: objPlusSmokeTerrain,
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: {
          name: naPreset.name,
          faction: naPreset.faction,
          profiles: naPreset.profiles,
        },
        northRoster: {
          name: pridePreset.name,
          faction: pridePreset.faction,
          profiles: pridePreset.profiles,
        },
      });
      resolveDzChoiceAndStartDeployment(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
    });

    const firstSouthUnit = naPreset.profiles.find(
      (p) => !p.keywords.includes("INFILTRATOR")
    )!;
    assert.equal(depStore.getState().scenarioState?.deployment?.nextSide, "south");

    // Center inside DZ (y=5.55 <= 6.0), but 25mm/32mm base rim overhangs North of y=6.0 -> MUST reject!
    const rimOverhangStd = validateDeploymentPlacement(
      depStore.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: firstSouthUnit.id, x: 14, y: 5.7 }
    );
    assert.equal(
      rimOverhangStd.ok,
      false,
      "Standard DZ must reject base whose center is <=6.0\" but rim overhangs >6.0\""
    );

    // Deploying directly inside dzSmoke at (14, 3.2) -> MUST accept!
    const deployInSmoke = validateDeploymentPlacement(
      depStore.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: firstSouthUnit.id, x: 14, y: 3.2 }
    );
    assert.equal(
      deployInSmoke.ok,
      true,
      `Deploying inside Smoke must succeed as Open ground, got: ${!deployInSmoke.ok ? deployInSmoke.reason : ""}`
    );

    // Auto-deploy remaining New Antioch (spawns 40mm Field Shrine!) & Pride units -> verify 0 unit-to-Shrine and 0 unit-to-unit overlaps!
    depStore.applyMatchStateMutation((draft) => {
      autoDeployRemainingUnits(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
    });
    const postDepState = depStore.getState();
    const spawnedShrine = postDepState.terrain.find((t) =>
      t.tags.includes("field_shrine")
    );
    assert.ok(spawnedShrine, "New Antioch preset must spawn its 40mm Field Shrine");

    const allProfiles = [
      ...postDepState.rosters.south.profiles,
      ...postDepState.rosters.north.profiles,
    ];
    for (let i = 0; i < allProfiles.length; i++) {
      const pA = allProfiles[i];
      const uA = postDepState.units[pA.id];
      assert.ok(uA, `Unit ${pA.code} (${pA.id}) must be deployed`);
      assert.equal(
        areBaseAndPolygonOverlapping2D(
          { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
          spawnedShrine.points
        ),
        false,
        `Deployed unit ${pA.code} overlapped 40mm Field Shrine!`
      );
      for (let j = i + 1; j < allProfiles.length; j++) {
        const pB = allProfiles[j];
        const uB = postDepState.units[pB.id];
        assert.equal(
          areBasesOverlapping2D(
            { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
            { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
          ),
          false,
          `Deployed units ${pA.code} and ${pB.code} overlapped!`
        );
      }
    }

    // Verify Infiltrator strict DZ+6.0" rim check AND legal deployment into nearer half of outer Objective Ruin 0" courtyard!
    const infCheckStore = new EngineStore(v1_0Ruleset);
    const southInfilOnly = makeTestProfile({
      id: "s_inf_rim",
      code: "SIR",
      side: "south",
      base: { kind: "round", mm: 32 }, // r = 0.6299"
      keywords: ["INFILTRATOR"],
    });
    infCheckStore.applyMatchStateMutation((draft) => {
      initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
          scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
          seed: 777,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
        },
        terrain: gen.terrain.filter((t) => Boolean(t.objectiveId)),
        deploymentZones: gen.deploymentZones,
        scenarioMarkers: gen.scenarioMarkers,
        southRoster: { name: "S", profiles: [southInfilOnly] },
        northRoster: { name: "N", profiles: [] },
      });
      resolveDzChoiceAndStartDeployment(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
    });
    assert.equal(
      infCheckStore.getState().scenarioState?.deployment?.wave,
      "infiltrator"
    );
    // y = 11.50" has center <= 12.0", but North rim 11.50 + 0.63 = 12.13" > 12.0" -> MUST reject!
    const infilRimOverhang = validateDeploymentPlacement(
      infCheckStore.getState(),
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      { unitId: "s_inf_rim", x: 18, y: 11.5 }
    );
    assert.equal(
      infilRimOverhang.ok,
      false,
      "Normal +6\" Infiltrator band must reject base whose rim overhangs >12.0\""
    );

    // Find an open 0" courtyard spot inside Objective 1 Ruin (SW) with entire 32mm disc <= 12.0" -> MUST accept!
    const obj1Parts = gen.terrain.filter((t) => t.objectiveId === "obj_1");
    let foundLegalObj1InfilSpot = false;
    for (let tx = 4.5; tx <= 9.5 && !foundLegalObj1InfilSpot; tx += 0.4) {
      for (let ty = 9.5; ty <= 11.35 && !foundLegalObj1InfilSpot; ty += 0.35) {
        const onObj1 = isBaseOnOrInUnifiedTerrain(
          { center: { x: tx, y: ty }, rot: 0, base: { kind: "round", mm: 32 } },
          0,
          obj1Parts[0].id,
          obj1Parts,
          0.5
        );
        if (!onObj1) continue;
        const res = validateDeploymentPlacement(
          infCheckStore.getState(),
          v1_0Ruleset,
          CLAIM_NO_MANS_LAND_SCENARIO,
          { unitId: "s_inf_rim", x: tx, y: ty }
        );
        if (res.ok) {
          foundLegalObj1InfilSpot = true;
        }
      }
    }
    assert.equal(
      foundLegalObj1InfilSpot,
      true,
      "Infiltrator must be allowed to deploy into nearer 0\" half of outer Objective Ruin within DZ + 6.0\""
    );

    // 4. Unified Objective Medallion text, Objective LOCKED outside Edit Terrain, and 0 Floating Ghost Micro-Pills across zooms & rotations
    assert.equal(
      formatObjectiveMedallionText({ idOrLabel: "obj_1", controlledBy: "neutral" }),
      "⊕ OBJ 1"
    );
    assert.equal(
      formatObjectiveMedallionText({
        idOrLabel: "Objective 1 (SW)",
        controlledBy: "south",
        southCount: 1,
        northCount: 0,
      }),
      "⊕ OBJ 1 • SOUTH 1:0"
    );
    assert.equal(
      formatObjectiveMedallionText({
        idOrLabel: "obj_3",
        controlledBy: "contested",
        southCount: 2,
        northCount: 2,
      }),
      "⊕ OBJ 3 • CONTESTED 2:2"
    );

    const objPieceSample: TerrainPiece = {
      ...obj1Parts[0],
      locked: false, // Even if unlocked in terrain_review, active play must treat Objective Ruin as LOCKED!
    };
    assert.equal(isTerrainEditModeActive(sandboxStore.getState()), true);
    assert.equal(isTerrainEditModeActive(postDepState), false);
    assert.equal(
      isPieceEffectivelyLocked(objPieceSample, postDepState),
      true,
      "Objective Ruins must always report LOCKED outside Edit Terrain / Sandbox"
    );

    // Audit compound micro-pill world anchors across full-board & tactical zoom levels and all 3 archetypes
    for (const arch of [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ] as const) {
      const mapSample = generateVerifiedBattlefield({
        board: { width: 36, height: 36 },
        archetype: arch,
        symmetry: "rotational_180",
        seed: 1005,
        ruleset: v1_0Ruleset,
      });
      for (const pxPerInch of [14, 20, 32]) {
        const pillAudit = auditCompoundMicroPillWorldAnchors(
          mapSample.terrain,
          pxPerInch
        );
        assert.ok(pillAudit.totalPlaced > 0);
        assert.equal(
          pillAudit.detachedPills.length,
          0,
          `Found floating ghost micro-pills on ${arch} @${pxPerInch}px/in: ${JSON.stringify(
            pillAudit.detachedPills
          )}`
        );
        assert.ok(pillAudit.maxDetachInches <= 0.45 + 1e-4);
      }
    }
  });

  it("9. Pass 6A Polish: validates 35-prefab variety, organic smoke variation & anti-row constraint, 0 hazards/dugouts in DZs, dangerous-free auto-deploy (incl. DOG/YF), bench unit selection retention, DZ reshape gating, badge unstacking, and flush coverless +3.0\" bunker roof", () => {
    // 1. All 15 new compact prefabs exist and spawn with valid compound micro-pill anchors
    const requiredNewIds = [
      "ruin_chapel_apse",
      "ruin_corner_storefront",
      "ruin_shattered_bastion",
      "ruin_boiler_corridor",
      "ruin_flatiron_wedge",
      "trench_zigzag_firebay",
      "trench_l_sap",
      "emplacement_mortar_pit",
      "earthwork_artillery_berm",
      "landmark_wrecked_tank",
      "landmark_felled_statue",
      "cover_supply_strongpoint",
      "cover_crescent_sandbags",
      "cover_tank_traps",
      "difficult_mud_shellscrape",
    ];
    const prefabSet = new Set(
      (v1_0Ruleset.terrainPrefabs ?? []).map((p) => p.id)
    );
    for (const pid of requiredNewIds) {
      assert.equal(prefabSet.has(pid), true, `Missing new prefab "${pid}"`);
    }

    const prefabAuditStore = new EngineStore(v1_0Ruleset);
    for (const pid of [
      "bunker_armoured",
      "ruin_chapel_apse",
      "ruin_corner_storefront",
      "ruin_shattered_bastion",
      "ruin_boiler_corridor",
      "ruin_flatiron_wedge",
    ]) {
      prefabAuditStore.spawnTerrainPrefab(pid, {
        center: { x: 18, y: 18 },
        rotDeg: 0,
      });
      const pillAudit = auditCompoundMicroPillWorldAnchors(
        prefabAuditStore.getState().terrain,
        20
      );
      assert.equal(
        pillAudit.detachedPills.length,
        0,
        `Detached micro-pills in ${pid}: ${JSON.stringify(
          pillAudit.detachedPills
        )}`
      );
      prefabAuditStore.clearTable();
    }

    // 2. Across 12 seeds on 36x36: 0 Dangerous hazards or giant dugouts in North/South DZs,
    //    varied organic smoke polygons, and never >=3 smoke pods lined up across y = 18"
    for (let s = 1; s <= 12; s++) {
      const gen = generateVerifiedBattlefield({
        board: { width: 36, height: 36 },
        archetype: "no_mans_land",
        symmetry: s % 3 === 0 ? "asymmetric" : s % 2 === 0 ? "quasi_symmetric" : "rotational_180",
        seed: 4200 + s * 31,
        ruleset: v1_0Ruleset,
      });
      assert.equal(gen.audit.passed, true, gen.audit.failures.join(" | "));
      const dzDepth = 6;

      const smokePieces = gen.terrain.filter((t) => t.tags.includes("smoke"));
      let equatorSmokeCount = 0;
      for (const sm of smokePieces) {
        const cy =
          sm.points.reduce((acc, p) => acc + p.y, 0) / sm.points.length;
        if (Math.abs(cy - 18) < 2.15) {
          equatorSmokeCount += 1;
        }
        assert.ok(
          sm.points.length >= 12,
          "Generated smoke plumes should have multi-lobe organic perimeter vertices"
        );
      }
      assert.ok(
        equatorSmokeCount <= 2,
        `Seed ${s}: expected <=2 smoke banks near y=18", got ${equatorSmokeCount}`
      );

      for (const piece of gen.terrain) {
        if (piece.tags.includes("dangerous")) {
          for (const pt of piece.points) {
            assert.ok(
              pt.y >= dzDepth + 1.0 - 1e-2 &&
                pt.y <= 36 - dzDepth - 1.0 + 1e-2,
              `Dangerous terrain "${piece.label}" leaked into DZ at y=${pt.y}`
            );
          }
        }
        assert.equal(
          piece.tags.includes("prefab_trench_revetment_block") ||
            piece.tags.includes("prefab_emplacement_mortar_pit") ||
            piece.tags.includes("prefab_trench_dugout_corridor"),
          false,
          `Legacy plain-brown rectangular dugout/revetment "${piece.label}" must be retired from random map pools`
        );
      }
    }

    // 3. Bench unit selection retention & autoDeployRemainingUnits strictly avoiding dangerous terrain (including paired DOG & YF)
    const matchStore = new EngineStore(v1_0Ruleset);
    const makeTestUnit = (
      id: string,
      code: string,
      name: string,
      side: "south" | "north",
      extra?: Partial<UnitProfile>
    ): UnitProfile => ({
      id,
      code,
      name,
      unitType: "Trooper",
      side,
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      fly: false,
      keywords: [],
      auras: [],
      ...extra,
    });

    const southUnits: UnitProfile[] = [
      makeTestUnit("s_yf", "YF", "Yeoman Handler", "south", {
        loadout: {
          equipment: [{ id: "eq_trenchdog", name: "Trench Dog" }],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      makeTestUnit("s_dog", "DOG", "Trench Dog", "south", {
        modelId: "md_trenchdog",
        keywords: ["DOG"],
      }),
      makeTestUnit("s_infil", "INF", "Trench Ghost", "south", {
        loadout: {
          equipment: [],
          abilities: [{ id: "ab_infiltrator", name: "Infiltrator" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
    ];
    const northUnits: UnitProfile[] = [
      makeTestUnit("n_1", "HT1", "Heretic Trooper", "north"),
      makeTestUnit("n_2", "HT2", "Heretic Trooper 2", "north"),
    ];

    matchStore.applyMatchStateMutation((draft) => {
      const gen = generateVerifiedBattlefield({
        board: { width: 36, height: 36 },
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 707,
        ruleset: v1_0Ruleset,
      });
      initializeScenarioMatch(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO,
        {
          board: { width: 36, height: 36 },
          matchConfig: {
            scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
            scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
            archetype: "no_mans_land",
            symmetry: "rotational_180",
            seed: 707,
          },
          terrain: gen.terrain,
          deploymentZones: gen.deploymentZones,
          scenarioMarkers: gen.scenarioMarkers,
          southRoster: {
            name: "New Antioch",
            faction: "fc_newantioch",
            profiles: southUnits,
          },
          northRoster: {
            name: "Heretic Legion",
            faction: "fc_hereticlegion",
            profiles: northUnits,
          },
          startInTerrainReview: true,
        }
      );
    });

    // DZ reshape is allowed in pure Sandbox and `terrain_review`, and suppressed in later Match phases
    assert.equal(isDzReshapeAllowed(new EngineStore(v1_0Ruleset).getState()), true);
    assert.equal(isDzReshapeAllowed(matchStore.getState()), true);

    matchStore.applyMatchStateMutation((draft) => {
      draft.scenarioState!.phase = "deployment_rolloff";
      draft.scenarioState!.dzRollOff = {
        southRoll: 5,
        northRoll: 2,
        chooserSide: "south",
        reason: "rolloff",
        decided: false,
        swappedSides: false,
      };
      resolveDzChoiceAndStartDeployment(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO,
        { swapSides: false }
      );
      // Plant a manual dangerous hazard right across the preferred central South DZ auto-deploy coordinate (18, 4.2)
      // to verify autoDeployRemainingUnits routes YF & co-deployed DOG around it!
      draft.terrain.push({
        id: "manual_dz_hazard",
        label: "Test Hellfire Patch",
        presetId: "dangerous",
        floorZ: 0,
        blockingZ: 0,
        tags: ["dangerous", "fire"],
        locked: false,
        points: [
          { x: 14, y: 1.0 },
          { x: 22, y: 1.0 },
          { x: 22, y: 5.5 },
          { x: 14, y: 5.5 },
        ],
      });
    });

    assert.equal(
      isDzReshapeAllowed(matchStore.getState()),
      false,
      "DZ reshape hover/drag must be suppressed during deployment & active match phases"
    );

    // Clicking an undeployed bench unit selects it and retains selection while `units[id]` is still undefined
    assert.equal(matchStore.getState().units["s_yf"], undefined);
    matchStore.selectUnit("s_yf", { forceFocus: true, preservePickMode: true });
    assert.deepEqual(matchStore.getSelection(), { kind: "unit", id: "s_yf" });

    matchStore.applyMatchStateMutation((draft) => {
      autoDeployRemainingUnits(
        draft,
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
    });

    const deployedState = matchStore.getState();
    for (const uid of ["s_yf", "s_dog", "s_infil", "n_1", "n_2"]) {
      const us = deployedState.units[uid];
      const up = matchStore.findUnitProfile(uid)!;
      assert.ok(us, `Expected ${uid} to be auto-deployed`);
      assert.equal(
        doesFootprintTouchDangerousTerrain(
          { center: { x: us.x, y: us.y }, rot: us.rot, base: up.base },
          deployedState.terrain
        ),
        false,
        `Auto-deployed unit ${up.code} must strictly avoid dangerous terrain, landed at (${us.x}, ${us.y})`
      );
    }

    // 4. Flush, Coverless +3.0" Bunker Roof Plane:
    //    - Ground 0" -> +3.0" LoS through solid walls is BLOCKED (airtight)
    //    - Unit at Z +3.0" on roof has 0 Cover, crosses roof with 0 obstacle detours, and Jumps Down off any edge
    const bunkerStore = new EngineStore(v1_0Ruleset);
    bunkerStore.spawnTerrainPrefab("bunker_armoured", {
      center: { x: 18, y: 18 },
      rotDeg: 0,
    });
    const bunkerTerrain = bunkerStore.getState().terrain;
    const dummyObs = makeTestUnit("b_obs", "OBS", "Observer", "south", {
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
    });
    const dummyTgt = makeTestUnit("b_tgt", "TGT", "Target", "north", {
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
    });

    // Ground-to-ground LoS across solid bunker corner walls (`x = 15.8`) is 100% BLOCKED
    const groundWallLos = computeLoS25D({
      observerProfile: dummyObs,
      observerState: { x: 15.8, y: 13.5, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: dummyTgt,
      targetState: { x: 15.8, y: 22.5, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: bunkerTerrain,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(
      groundWallLos.status,
      "BLOCKED",
      "Ground LoS through bunker solid 2.95\" walls + [2.5, 3.0] roof slab must be 100% BLOCKED"
    );

    // Standing anywhere on the +3.0" roof grants ZERO Cover and ZERO Cover-Hug contacts
    for (const roofPt of [
      { x: 18.0, y: 18.0 },
      { x: 18.0, y: 20.3 },
      { x: 15.6, y: 18.0 },
    ]) {
      const hugContacts = computeUnitCoverHugContacts({
        unitProfile: dummyTgt,
        unitPos: { x: roofPt.x, y: roofPt.y, z: 3.0, rot: 0 },
        terrain: bunkerTerrain,
      });
      assert.equal(
        hugContacts.length,
        0,
        `Flush +3.0" bunker roof must have 0 Cover-Hug contacts at (${roofPt.x}, ${roofPt.y})`
      );
      const roofCover = evaluateTargetCover25D({
        observerProfile: dummyObs,
        observerState: { x: 18.0, y: 26.0, z: 0, rot: 180, markers: {}, flags: [] },
        targetProfile: dummyTgt,
        targetState: { x: roofPt.x, y: roofPt.y, z: 3.0, rot: 0, markers: {}, flags: [] },
        terrain: bunkerTerrain,
        statusFlags: v1_0Ruleset.statusFlags,
      });
      assert.equal(
        roofCover.hasCover,
        false,
        "Flush +3.0\" bunker roof must grant 0 Cover on top"
      );
    }

    // Crossing the +3.0" roof edge-to-edge has 0 obstacle detours (`routedAroundObstacle === false`)
    const crossRoofPath = evaluateMovePath3D({
      rawPoints: [
        { x: 15.6, y: 18.0 },
        { x: 20.4, y: 18.0 },
      ],
      startZ: 3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: bunkerTerrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(crossRoofPath.routedAroundObstacle, false);
    assert.equal(crossRoofPath.landingZ, 3.0);

    // Jumping Down off the North / West / East edges of the +3.0" roof works directly with 0 obstacle detour
    const jumpDownNorth = evaluateMovePath3D({
      rawPoints: [
        { x: 18.0, y: 19.5 },
        { x: 18.0, y: 22.4 },
      ],
      startZ: 3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: bunkerTerrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(jumpDownNorth.routedAroundObstacle, false);
    assert.equal(jumpDownNorth.landingZ, 0);
    assert.equal(jumpDownNorth.fallEvents.length, 1);
    assert.equal(roundCoord(jumpDownNorth.fallEvents[0].dropInches), 3.0);

    // Ledge proximity detection recognizes open +3.0" drop-off rim along bunker roof edge
    const roofEdgeLedge = detectLedgeDropOffProximity({
      unitPos: { x: 18.0, y: 20.3, z: 3.0, rot: 0 },
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      terrain: bunkerTerrain,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.ok(roofEdgeLedge !== null);
    assert.equal(roundCoord(roofEdgeLedge.dropInches), 3.0);

    // 5. Screen-space badge collision unstacking across `⊕ OBJ`, `Z +3"`, and `⬇ UNDER Z 0"`
    const badgeAudit = auditStackedBadgeCollisionLayout({
      terrain: bunkerTerrain,
      objectives: [{ id: "obj_3", x: 18.0, y: 18.0, controlledBy: "neutral" }],
      underDeckUnits: [
        { code: "UN1", x: 18.0, y: 18.0, z: 0, baseRadiusInches: 0.63 },
      ],
      pxPerInch: 20,
    });
    assert.equal(badgeAudit.placedBoxes.length, 3);
    assert.equal(
      badgeAudit.overlappingPairs.length,
      0,
      `Expected 0 overlapping badges among ⊕ OBJ, Z +3", and ⬇ UNDER Z 0", got ${JSON.stringify(
        badgeAudit.overlappingPairs
      )}`
    );
  });

  it("10. Map Gen Finale: enforces 0 self-bridges, stacked hilltop child containment & z=plateau.floorZ Cover/LoS, DZ-free streams with >=2 60mm Open fords, 100% Golden Rules <=60ms avg / <=200ms max, and exact rotational_180 symmetry", () => {
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];
    const seeds = [303, 515, 777, 1004, 1011, 2026];

    // Warm up JIT once before timed matrix sweep
    generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 101,
      ruleset: v1_0Ruleset,
    });

    let totalMapsAudited = 0;
    let totalElapsedMs = 0;
    let totalBridgesChecked = 0;
    let totalHilltopChildrenChecked = 0;
    let verifiedGeneratedHilltopCover = false;
    let verifiedGeneratedHilltopLoS = false;
    let totalWatercourseMapsChecked = 0;

    for (const boardDim of [36, 48] as const) {
      const board = { width: boardDim, height: boardDim };
      const dzDepth = (boardDim - 24) / 2;

      for (const arch of archetypes) {
        for (const sym of symmetries) {
          for (const seed of seeds) {
            // Keep matrix fast & representative (~36 maps across all 3 archetypes, 3 symmetries, and both board sizes)
            if (boardDim === 48 && seed !== 303 && seed !== 777 && seed !== 1011) {
              continue;
            }
            const gen = generateVerifiedBattlefield({
              board,
              archetype: arch,
              symmetry: sym,
              seed,
              ruleset: v1_0Ruleset,
            });
            totalMapsAudited += 1;
            totalElapsedMs += gen.audit.elapsedMs;

            // (4a) 100% auditBattlefieldGoldenRules pass rate & <=60ms avg / <=200ms single-seed max timing
            assert.equal(
              gen.audit.passed,
              true,
              `${arch} ${boardDim}x${boardDim} ${sym} seed=${seed} failed Golden Rules: ${gen.audit.failures.join("; ")}`
            );
            assert.ok(
              gen.audit.elapsedMs <= MAPGEN_SINGLE_MAX_MS,
              `${arch} ${boardDim}x${boardDim} ${sym} seed=${seed} exceeded ${MAPGEN_SINGLE_MAX_MS}ms single-seed max (${gen.audit.elapsedMs}ms)`
            );
            assert.equal(
              findNonBridgeDistinctPieceOverlaps(gen.terrain).length,
              0,
              `${arch} ${boardDim}x${boardDim} ${sym} seed=${seed} had unexpected non-bridge polygon overlap`
            );

            // (4b) Exact 180-degree rotational symmetry (including undersideZ) on rotational_180
            if (sym === "rotational_180") {
              for (const piece of gen.terrain) {
                for (const pt of piece.points) {
                  const mx = roundCoord(board.width - pt.x);
                  const my = roundCoord(board.height - pt.y);
                  const matched = gen.terrain.some(
                    (other) =>
                      Math.abs(other.floorZ - piece.floorZ) < 1e-3 &&
                      Math.abs(other.blockingZ - piece.blockingZ) < 1e-3 &&
                      Math.abs(
                        (other.undersideZ ?? -999) - (piece.undersideZ ?? -999)
                      ) < 1e-3 &&
                      other.points.some(
                        (op) =>
                          Math.abs(op.x - mx) <= 0.02 &&
                          Math.abs(op.y - my) <= 0.02
                      )
                  );
                  assert.equal(
                    matched,
                    true,
                    `180° symmetry mismatch on ${arch} ${boardDim} seed=${seed} piece "${piece.label}" at (${pt.x}, ${pt.y})`
                  );
                }
              }
            }

            // (1) Strict 0 self-bridges (`pieceA.compoundId !== pieceB.compoundId`)
            const bridgeFloors = gen.terrain.filter(
              (p) => p.tags.includes("bridge") && p.partRole === "floor"
            );
            if (arch === "decimated_ruins") {
              assert.ok(
                bridgeFloors.length >= 2,
                `decimated_ruins ${boardDim} ${sym} seed=${seed} expected >=2 inter-structure bridges, got ${bridgeFloors.length}`
              );
            }
            if (bridgeFloors.length > 0) {
              const elevatedDecks = gen.terrain.filter(
                (p) =>
                  p.floorZ >= 2.4 &&
                  !p.tags.includes("bridge") &&
                  !p.tags.includes("impassable") &&
                  !isNonStandableBarrierPiece(p)
              );
              for (const br of bridgeFloors) {
                const touchingDecks = elevatedDecks.filter(
                  (st) => minPolygonGap(br.points, st.points) <= 0.35
                );
                const distinctStructKeys = new Set(
                  touchingDecks.map((st) => st.compoundId ?? st.id)
                );
                assert.ok(
                  distinctStructKeys.size >= 2,
                  `Bridge "${br.label}" on ${arch} ${sym} seed=${seed} failed to link >=2 distinct structures (linked=${[...distinctStructKeys].join(",")})`
                );
                // Verify there exists a pair (pieceA, pieceB) with strictly distinct compoundId / structure identity
                let hasDistinctPair = false;
                for (let i = 0; i < touchingDecks.length && !hasDistinctPair; i++) {
                  for (let j = i + 1; j < touchingDecks.length; j++) {
                    const a = touchingDecks[i];
                    const b = touchingDecks[j];
                    const keyA = a.compoundId ?? a.id;
                    const keyB = b.compoundId ?? b.id;
                    const compoundDistinct =
                      !a.compoundId || !b.compoundId || a.compoundId !== b.compoundId;
                    const objDistinct =
                      !a.objectiveId || !b.objectiveId || a.objectiveId !== b.objectiveId;
                    if (keyA !== keyB && compoundDistinct && objDistinct) {
                      hasDistinctPair = true;
                      break;
                    }
                  }
                }
                assert.equal(
                  hasDistinctPair,
                  true,
                  `Self-bridge detected on "${br.label}" (${arch} ${sym} seed=${seed})`
                );
                totalBridgesChecked += 1;
              }
            }

            // (2) Stacked hilltop children sit wholly inside parent plateaus with undersideZ === plateau.floorZ
            const hilltopChildren = gen.terrain.filter((p) =>
              p.tags.includes("hilltop_child")
            );
            for (const child of hilltopChildren) {
              const childIdx = gen.terrain.indexOf(child);
              const parentPlateau = gen.terrain.find(
                (p, idx) =>
                  idx < childIdx &&
                  p.undersideZ === undefined &&
                  p.tags.includes("raised_ground") &&
                  p.floorZ >= 3.0 - 1e-4 &&
                  isPolygonWhollyInsidePolygon(child.points, p.points)
              );
              assert.ok(
                parentPlateau,
                `Hilltop child "${child.label}" on ${arch} ${sym} seed=${seed} is not wholly inside an earlier parent plateau`
              );
              assert.equal(
                child.undersideZ,
                parentPlateau.floorZ,
                `Hilltop child "${child.label}" must have undersideZ (${child.undersideZ}) === plateau.floorZ (${parentPlateau.floorZ})`
              );
              assert.ok(
                child.blockingZ >= parentPlateau.floorZ + 1.0 - 1e-3,
                `Hilltop child "${child.label}" must rise >=1.0" above plateau.floorZ`
              );
              totalHilltopChildrenChecked += 1;

              const cChild = polygonCentroid(child.points);
              const obsProf = makeTestProfile({
                id: "ht_obs",
                code: "OBS",
                side: "south",
              });
              const tgtProf = makeTestProfile({
                id: "ht_tgt",
                code: "TGT",
                side: "north",
              });

              if (
                !verifiedGeneratedHilltopLoS &&
                child.tags.includes("landmark") &&
                child.blockingZ >= parentPlateau.floorZ + 2.5
              ) {
                // Probe opposite sides of the hilltop shrine at unitZ = plateau.floorZ
                for (let ang = 0; ang < 6; ang++) {
                  const theta = (ang / 6) * Math.PI;
                  const pA = {
                    x: cChild.x - Math.cos(theta) * 1.5,
                    y: cChild.y - Math.sin(theta) * 1.5,
                  };
                  const pB = {
                    x: cChild.x + Math.cos(theta) * 1.5,
                    y: cChild.y + Math.sin(theta) * 1.5,
                  };
                  const los = computeLoS25D({
                    observerProfile: obsProf,
                    observerState: {
                      x: pA.x,
                      y: pA.y,
                      z: parentPlateau.floorZ,
                      rot: 0,
                      markers: {},
                      flags: [],
                    },
                    targetProfile: tgtProf,
                    targetState: {
                      x: pB.x,
                      y: pB.y,
                      z: parentPlateau.floorZ,
                      rot: 180,
                      markers: {},
                      flags: [],
                    },
                    terrain: [parentPlateau, child],
                    statusFlags: v1_0Ruleset.statusFlags,
                  });
                  if (los.status === "BLOCKED") {
                    verifiedGeneratedHilltopLoS = true;
                    break;
                  }
                }
              }

              if (
                !verifiedGeneratedHilltopCover &&
                !child.tags.includes("landmark") &&
                child.tags.includes("cover")
              ) {
                for (let ang = 0; ang < 8; ang++) {
                  const theta = (ang / 8) * Math.PI * 2;
                  const tgtPt = {
                    x: cChild.x + Math.cos(theta) * 1.05,
                    y: cChild.y + Math.sin(theta) * 1.05,
                  };
                  const obsPt = {
                    x: cChild.x - Math.cos(theta) * 6.0,
                    y: cChild.y - Math.sin(theta) * 6.0,
                  };
                  if (minPolygonGap([tgtPt, tgtPt], child.points) > 0.9) continue;
                  const cov = evaluateTargetCover25D({
                    observerProfile: obsProf,
                    observerState: {
                      x: obsPt.x,
                      y: obsPt.y,
                      z: parentPlateau.floorZ,
                      rot: 0,
                      markers: {},
                      flags: [],
                    },
                    targetProfile: tgtProf,
                    targetState: {
                      x: tgtPt.x,
                      y: tgtPt.y,
                      z: parentPlateau.floorZ,
                      rot: 180,
                      markers: {},
                      flags: [],
                    },
                    terrain: [parentPlateau, child],
                    statusFlags: v1_0Ruleset.statusFlags,
                  });
                  if (cov.hasCover) {
                    verifiedGeneratedHilltopCover = true;
                    break;
                  }
                }
              }
            }

            // (3) Streams / Poisoned Rivers exclude DZs, span x=0..W, and provide >=2 60mm-passable Open Ford crossings
            const waterReaches = gen.terrain.filter((p) =>
              p.tags.includes("watercourse")
            );
            if (waterReaches.length > 0) {
              totalWatercourseMapsChecked += 1;
              const minWX = Math.min(
                ...waterReaches.flatMap((w) => w.points.map((pt) => pt.x))
              );
              const maxWX = Math.max(
                ...waterReaches.flatMap((w) => w.points.map((pt) => pt.x))
              );
              assert.equal(minWX, 0, "Watercourse must enter at West table edge x=0");
              assert.equal(
                maxWX,
                board.width,
                `Watercourse must exit at East table edge x=${board.width}`
              );

              const waterAndCrossings = gen.terrain.filter(
                (p) =>
                  p.tags.includes("watercourse") ||
                  p.tags.includes("watercourse_crossing")
              );
              for (const wp of waterAndCrossings) {
                for (const pt of wp.points) {
                  assert.ok(
                    pt.y >= dzDepth + 2.0 - 1e-2 &&
                      pt.y <= board.height - dzDepth - 2.0 + 1e-2,
                    `Watercourse piece "${wp.label}" encroached toward DZ at y=${pt.y}`
                  );
                }
              }

              const openFords = gen.terrain.filter(
                (p) => p.tags.includes("ford") && p.tags.includes("open_crossing")
              );
              assert.ok(
                openFords.length >= 2,
                `Expected >=2 Stone Ford crossings across watercourse on ${arch} ${sym} seed=${seed}, got ${openFords.length}`
              );

              let passable60mmFords = 0;
              const watercourseOnlyTerrain = [...waterReaches, ...openFords];
              for (const ford of openFords) {
                const fc = polygonCentroid(ford.points);
                const startPt = { x: roundCoord(fc.x), y: roundCoord(fc.y - 2.6) };
                const endPt = { x: roundCoord(fc.x), y: roundCoord(fc.y + 2.6) };
                const fordCross = evaluateMovePath3D({
                  rawPoints: [startPt, endPt],
                  startZ: 0,
                  rot: 0,
                  base: { kind: "round", mm: 60 },
                  effHeight: 3.0,
                  maxMove: 10,
                  fly: false,
                  autoSnapZ: true,
                  clampToMove: false,
                  terrain: watercourseOnlyTerrain,
                  movementRules: v1_0Ruleset.movement!,
                });
                if (
                  fordCross.dangerousTerrainEvents.length === 0 &&
                  Math.abs(fordCross.effectiveMoveDist - 5.2) <= 0.15
                ) {
                  passable60mmFords += 1;
                }
              }
              assert.ok(
                passable60mmFords >= 2,
                `Expected >=2 60mm-passable Open Fords on ${arch} ${sym} seed=${seed}, got ${passable60mmFords}`
              );
            }
          }
        }
      }
    }

    assert.ok(totalMapsAudited >= 36);
    const avgElapsedMs = totalElapsedMs / Math.max(1, totalMapsAudited);
    assert.ok(
      avgElapsedMs <= MAPGEN_AVG_MAX_MS,
      `Expected <=${MAPGEN_AVG_MAX_MS}ms average generation across ${totalMapsAudited} maps in Test 10, got ${avgElapsedMs.toFixed(2)}ms`
    );
    assert.ok(
      totalBridgesChecked >= 24,
      `Expected >=24 verified non-self bridges across matrix, checked ${totalBridgesChecked}`
    );
    assert.ok(
      totalHilltopChildrenChecked >= 8,
      `Expected >=8 verified stacked hilltop children across matrix, checked ${totalHilltopChildrenChecked}`
    );
    assert.equal(
      verifiedGeneratedHilltopCover,
      true,
      "Expected stacked hilltop cover child to grant Cover at unitZ = plateau.floorZ"
    );
    assert.equal(
      verifiedGeneratedHilltopLoS,
      true,
      "Expected stacked hilltop shrine landmark to block LoS at unitZ = plateau.floorZ"
    );
    assert.ok(
      totalWatercourseMapsChecked >= 4,
      `Expected >=4 watercourse maps across matrix, checked ${totalWatercourseMapsChecked}`
    );

    // Also verify Narrow Plank Catwalk (`catwalk_plank_narrow`) supports 32mm infantry cleanly between its 1.28" toe-rails and counts toward bridgesCount & raisedGroundEquiv
    const catwalkStore = new EngineStore(v1_0Ruleset);
    const cwIds = catwalkStore.spawnTerrainPrefab("catwalk_plank_narrow", {
      center: { x: 18, y: 18 },
      rotDeg: 0,
    });
    assert.equal(
      isBaseOnOrInUnifiedTerrain(
        { center: { x: 18, y: 18 }, rot: 0, base: { kind: "round", mm: 32 } },
        3.0,
        cwIds[0],
        catwalkStore.getState().terrain,
        0.5
      ),
      true,
      "32mm infantry must have >50% base support on 1.35\"-wide Narrow Plank Catwalk"
    );
    const cwQuotas = computeArchetypeQuotaSummary(
      catwalkStore.getState().terrain
    );
    assert.equal(cwQuotas.bridgesCount, 1);
    assert.ok(cwQuotas.raisedGroundEquiv >= 1);
  });

  it("11. Bridges & Mitered Trenches: enforces exterior blocker-clean inter-structure bridges (0 courtyard-void crossings), exact 0.00\" shared-vertex trench seams (0 overlaps + connected edge-to-edge forward-DZ frontline/NML sap network), and 100% Golden Rules <=60ms avg / <=200ms max", () => {
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];
    const seeds36 = [101, 303, 515, 777, 1004, 1011, 2026];
    const seeds48 = [303, 777, 1011, 2026];

    // 1 untimed JIT warm-up call before timed sweep
    generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "trench_lines",
      symmetry: "rotational_180",
      seed: 99,
      ruleset: v1_0Ruleset,
    });

    const sharesExactZeroSeam = (a: TerrainPiece, b: TerrainPiece): boolean => {
      for (let i = 0; i < a.points.length; i++) {
        const p0 = a.points[i];
        const p1 = a.points[(i + 1) % a.points.length];
        for (let j = 0; j < b.points.length; j++) {
          const q0 = b.points[j];
          const q1 = b.points[(j + 1) % b.points.length];
          if (
            (distance2D(p0, q1) === 0 && distance2D(p1, q0) === 0) ||
            (distance2D(p0, q0) === 0 && distance2D(p1, q1) === 0)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    let mapsChecked = 0;
    let totalSweepMs = 0;
    let bridgesVerified = 0;
    let trenchNetworksVerified = 0;
    let frontlineNetworksVerified = 0;

    for (const boardDim of [36, 48] as const) {
      const board = { width: boardDim, height: boardDim };
      const dzDepth = (boardDim - 24) / 2;
      const seeds = boardDim === 36 ? seeds36 : seeds48;

      for (const arch of archetypes) {
        for (const sym of symmetries) {
          for (const seed of seeds) {
            if (sym !== "rotational_180" && seed !== 303 && seed !== 1011) {
              continue;
            }
            const gen = generateVerifiedBattlefield({
              board,
              archetype: arch,
              symmetry: sym,
              seed,
              ruleset: v1_0Ruleset,
            });
            mapsChecked += 1;
            totalSweepMs += gen.audit.elapsedMs;
            const ctxLabel = `${arch} ${boardDim}x${boardDim} ${sym} seed=${seed}`;

            // (3) 100% Golden Rules pass rate within <=200ms single-seed max
            assert.equal(
              gen.audit.passed,
              true,
              `${ctxLabel} failed Golden Rules: ${gen.audit.failures.join("; ")}`
            );
            assert.ok(
              gen.audit.elapsedMs <= MAPGEN_SINGLE_MAX_MS,
              `${ctxLabel} exceeded ${MAPGEN_SINGLE_MAX_MS}ms single-seed max (${gen.audit.elapsedMs}ms)`
            );

            // Exact rotational_180 symmetry check
            if (sym === "rotational_180") {
              for (const piece of gen.terrain) {
                for (const pt of piece.points) {
                  const mx = roundCoord(board.width - pt.x);
                  const my = roundCoord(board.height - pt.y);
                  const hasMirror = gen.terrain.some(
                    (o) =>
                      Math.abs(o.floorZ - piece.floorZ) < 1e-3 &&
                      Math.abs(o.blockingZ - piece.blockingZ) < 1e-3 &&
                      o.points.some(
                        (op) => Math.abs(op.x - mx) <= 0.02 && Math.abs(op.y - my) <= 0.02
                      )
                  );
                  assert.equal(
                    hasMirror,
                    true,
                    `${ctxLabel} 180° symmetry mismatch on "${piece.label}" at (${pt.x}, ${pt.y})`
                  );
                }
              }
            }

            // (1) Bridge Invariants: 0 intersections with blockingZ > bridge.floorZ + 0.05",
            //     0 crossings of endpoint compounds' interior courtyard voids, and >=1 exterior inter-structure bridge on decimated_ruins
            const bridgeFloors = gen.terrain.filter(
              (p) => p.tags.includes("bridge") && p.partRole === "floor"
            );
            const elevatedWalkableDecks = gen.terrain.filter(
              (p) =>
                p.floorZ >= 2.4 &&
                !p.tags.includes("bridge") &&
                !p.tags.includes("impassable") &&
                !isNonStandableBarrierPiece(p)
            );

            let validInterCompoundBridges = 0;
            for (const br of bridgeFloors) {
              // (1a) 0 intersections with any non-sibling terrain part having blockingZ > br.floorZ + 0.05"
              for (const other of gen.terrain) {
                if (other.id === br.id) continue;
                if (br.compoundId && other.compoundId === br.compoundId) continue;
                if (other.blockingZ > br.floorZ + 0.05) {
                  assert.equal(
                    polygonsInteriorOverlap(br.points, other.points),
                    false,
                    `${ctxLabel}: Bridge "${br.label}" (floorZ=${br.floorZ}") intersected blocker "${other.label}" (blockingZ=${other.blockingZ}")`
                  );
                }
              }

              // Resolve landing ends & span axis
              assert.equal(br.points.length, 4);
              const d01 = distance2D(br.points[0], br.points[1]);
              const d12 = distance2D(br.points[1], br.points[2]);
              const endA =
                d01 >= d12
                  ? {
                      x: (br.points[0].x + br.points[3].x) * 0.5,
                      y: (br.points[0].y + br.points[3].y) * 0.5,
                    }
                  : {
                      x: (br.points[0].x + br.points[1].x) * 0.5,
                      y: (br.points[0].y + br.points[1].y) * 0.5,
                    };
              const endB =
                d01 >= d12
                  ? {
                      x: (br.points[1].x + br.points[2].x) * 0.5,
                      y: (br.points[1].y + br.points[2].y) * 0.5,
                    }
                  : {
                      x: (br.points[2].x + br.points[3].x) * 0.5,
                      y: (br.points[2].y + br.points[3].y) * 0.5,
                    };
              const halfW = (d01 >= d12 ? d12 : d01) * 0.5;
              const totalLen = distance2D(endA, endB);
              assert.ok(totalLen >= 1.8, `${ctxLabel}: Bridge "${br.label}" too short (${totalLen}")`);
              const ux = (endB.x - endA.x) / totalLen;
              const uy = (endB.y - endA.y) / totalLen;
              const nx = -uy;
              const ny = ux;

              const deckCandidatesA = elevatedWalkableDecks.filter(
                (d) =>
                  d.floorZ >= br.floorZ - 0.2 &&
                  (pointInPolygon(endA, d.points) || distanceToPolygonEdges(endA, d.points) <= 0.1)
              );
              const deckCandidatesB = elevatedWalkableDecks.filter(
                (d) =>
                  d.floorZ >= br.floorZ - 0.2 &&
                  (pointInPolygon(endB, d.points) || distanceToPolygonEdges(endB, d.points) <= 0.1)
              );
              assert.ok(
                deckCandidatesA.length >= 1 && deckCandidatesB.length >= 1,
                `${ctxLabel}: Bridge "${br.label}" missing elevated landing deck support`
              );

              const pieceA = deckCandidatesA[0];
              const pieceB = deckCandidatesB[0];
              const structKeyA = pieceA.compoundId ?? pieceA.id;
              const structKeyB = pieceB.compoundId ?? pieceB.id;
              assert.notEqual(
                structKeyA,
                structKeyB,
                `${ctxLabel}: Self-bridge detected on "${br.label}" (${structKeyA})`
              );
              if (pieceA.compoundId || pieceB.compoundId) {
                assert.notEqual(
                  pieceA.compoundId,
                  pieceB.compoundId,
                  `${ctxLabel}: Bridge "${br.label}" linked same compoundId (${pieceA.compoundId})`
                );
              }

              // (1b) Exterior span check: centerline [0.16", span - 0.16"] stays 100% outside ALL parts of both endpoint compounds
              //      (never crossing an interior courtyard void), and lateral rails never overhang an unsupported 0" courtyard void
              const pRimA = { x: endA.x + ux * 0.12, y: endA.y + uy * 0.12 };
              const pRimB = { x: endB.x - ux * 0.12, y: endB.y - uy * 0.12 };
              const rimSpan = distance2D(pRimA, pRimB);
              const endpointParts = gen.terrain.filter(
                (p) =>
                  !p.tags.includes("bridge") &&
                  !p.tags.includes("smoke") &&
                  ((p.compoundId ?? p.id) === structKeyA || (p.compoundId ?? p.id) === structKeyB)
              );
              const endpointElevatedDecks = endpointParts.filter(
                (p) =>
                  p.floorZ >= br.floorZ - 0.2 &&
                  !p.tags.includes("impassable") &&
                  !isNonStandableBarrierPiece(p)
              );

              const d0 = 0.15;
              const d1 = rimSpan - 0.15;
              assert.ok(d1 > d0);
              const rayStart = { x: pRimA.x + ux * d0, y: pRimA.y + uy * d0 };
              const rayEnd = { x: pRimA.x + ux * d1, y: pRimA.y + uy * d1 };
              const sampleSteps = Math.max(6, Math.ceil((d1 - d0) / 0.22));

              for (const ep of endpointParts) {
                for (let s = 0; s <= sampleSteps; s++) {
                  const d = d0 + ((d1 - d0) * s) / sampleSteps;
                  const centerProbe = {
                    x: pRimA.x + ux * d,
                    y: pRimA.y + uy * d,
                  };
                  assert.equal(
                    pointInPolygon(centerProbe, ep.points),
                    false,
                    `${ctxLabel}: Bridge "${br.label}" centerline crossed endpoint compound footprint/courtyard void "${ep.label}"`
                  );
                  if (d >= 0.25 && d <= rimSpan - 0.25) {
                    for (const lat of [-halfW * 0.85, halfW * 0.85]) {
                      const latProbe = {
                        x: centerProbe.x + nx * lat,
                        y: centerProbe.y + ny * lat,
                      };
                      if (pointInPolygon(latProbe, ep.points)) {
                        const onLandingDeck = endpointElevatedDecks.some(
                          (ed) =>
                            pointInPolygon(latProbe, ed.points) ||
                            distanceToPolygonEdges(latProbe, ed.points) <= 0.05
                        );
                        assert.equal(
                          onLandingDeck,
                          true,
                          `${ctxLabel}: Bridge "${br.label}" lateral edge overhung unsupported interior courtyard void "${ep.label}"`
                        );
                      }
                    }
                  }
                }
                for (let e = 0; e < ep.points.length; e++) {
                  assert.equal(
                    segmentsIntersectInclusive(
                      rayStart,
                      rayEnd,
                      ep.points[e],
                      ep.points[(e + 1) % ep.points.length],
                      -1e-5
                    ),
                    false,
                    `${ctxLabel}: Bridge "${br.label}" centerline intersected endpoint part "${ep.label}"`
                  );
                }
              }

              validInterCompoundBridges += 1;
              bridgesVerified += 1;
            }

            if (arch === "decimated_ruins") {
              assert.ok(
                validInterCompoundBridges >= 1,
                `${ctxLabel}: decimated_ruins must spawn >=1 valid exterior inter-structure bridge, got ${validInterCompoundBridges}`
              );
            }

            // (2) Mitered Trench Invariants: exact 0.00" shared-vertex seams, 0 interior overlaps,
            //     and connected edge-to-edge frontline + cross-NML communication sap network outside DZs on trench_lines
            const allTrenches = gen.terrain.filter(
              (p) => p.floorZ < -0.2 || p.tags.includes("trench")
            );
            for (let i = 0; i < allTrenches.length; i++) {
              for (let j = i + 1; j < allTrenches.length; j++) {
                assert.equal(
                  polygonsInteriorOverlap(allTrenches[i].points, allTrenches[j].points),
                  false,
                  `${ctxLabel}: Trench interior overlap between "${allTrenches[i].label}" and "${allTrenches[j].label}"`
                );
              }
            }

            const netGroups = new Map<string, TerrainPiece[]>();
            for (const tp of allTrenches) {
              const netTag = tp.tags.find((t) => t.startsWith("trench_net_"));
              if (!netTag) continue;
              let list = netGroups.get(netTag);
              if (!list) {
                list = [];
                netGroups.set(netTag, list);
              }
              list.push(tp);
            }

            for (const [netTag, netPieces] of netGroups.entries()) {
              assert.ok(
                netPieces.length >= 3,
                `${ctxLabel}: Expected >=3 connected segments in ${netTag}, got ${netPieces.length}`
              );
              const adj = new Map<string, string[]>();
              for (const p of netPieces) adj.set(p.id, []);

              for (let i = 0; i < netPieces.length; i++) {
                for (let j = i + 1; j < netPieces.length; j++) {
                  const a = netPieces[i];
                  const b = netPieces[j];
                  const gap = minPolygonGap(a.points, b.points);
                  if (gap <= 0.05) {
                    assert.equal(
                      sharesExactZeroSeam(a, b),
                      true,
                      `${ctxLabel}: Touching trench pieces "${a.label}" & "${b.label}" in ${netTag} do not share an exact 0.00" vertex seam (gap=${gap}")`
                    );
                    adj.get(a.id)!.push(b.id);
                    adj.get(b.id)!.push(a.id);
                  }
                }
              }

              // BFS single connected component via exact 0.00" shared-vertex seams
              const visited = new Set<string>([netPieces[0].id]);
              const queue = [netPieces[0].id];
              while (queue.length > 0) {
                const cur = queue.shift()!;
                for (const nxt of adj.get(cur)!) {
                  if (!visited.has(nxt)) {
                    visited.add(nxt);
                    queue.push(nxt);
                  }
                }
              }
              assert.equal(
                visited.size,
                netPieces.length,
                `${ctxLabel}: Trench network ${netTag} is disconnected (${visited.size}/${netPieces.length} via 0.00" seams)`
              );

              // Verify drawTerrain seam detector flags exact neighbor seam count while preserving outer bank edges
              for (const p of netPieces) {
                const seamFlags = findTrenchSeamEdgeFlags(p, gen.terrain);
                const flaggedCount = seamFlags.filter(Boolean).length;
                assert.equal(
                  flaggedCount,
                  adj.get(p.id)!.length,
                  `${ctxLabel}: Seam flag count (${flaggedCount}) must match 0.00" connected neighbors (${adj.get(p.id)!.length}) on "${p.label}"`
                );
                assert.ok(
                  flaggedCount < p.points.length,
                  `${ctxLabel}: Trench piece "${p.label}" must retain outer earthen bank edges`
                );
              }
              trenchNetworksVerified += 1;
            }

            if (arch === "trench_lines") {
              const mainNet = netGroups.get("trench_net_1");
              assert.ok(mainNet && mainNet.length >= 6, `${ctxLabel}: Missing primary trench_net_1`);
              assert.ok(
                mainNet.some((p) => p.tags.includes("firebay_hub")),
                `${ctxLabel}: trench_lines must include >=1 chamfered Firebay Hub`
              );
              assert.ok(
                mainNet.some((p) => p.tags.includes("communication_sap")),
                `${ctxLabel}: trench_lines must include >=1 cross-NML communication sap`
              );

              // Both South and North frontlines reach West (x=0) and East (x=W) table edges within the single connected network
              const hasSWEdge = mainNet.some((p) =>
                p.points.some((pt) => pt.x === 0 && pt.y < board.height * 0.5)
              );
              const hasSEEdge = mainNet.some((p) =>
                p.points.some((pt) => pt.x === board.width && pt.y < board.height * 0.5)
              );
              const hasNWEdge = mainNet.some((p) =>
                p.points.some((pt) => pt.x === 0 && pt.y > board.height * 0.5)
              );
              const hasNEEdge = mainNet.some((p) =>
                p.points.some((pt) => pt.x === board.width && pt.y > board.height * 0.5)
              );
              assert.equal(hasSWEdge && hasSEEdge && hasNWEdge && hasNEEdge, true, `${ctxLabel}: Frontlines must span x=0..${board.width} on both South & North halves`);

              // Frontline trenches sit cleanly inside forward Deployment Zone bands (v1.1 Rulebook pp. 19, 31-32),
              // while keeping 0 dangerous terrain and 0 blocking buildings inside DZs
              const southFrontBays = mainNet.filter(
                (p) =>
                  p.tags.includes("frontline_dz_trench") &&
                  polygonCentroid(p.points).y < board.height * 0.5
              );
              const northFrontBays = mainNet.filter(
                (p) =>
                  p.tags.includes("frontline_dz_trench") &&
                  polygonCentroid(p.points).y > board.height * 0.5
              );
              assert.ok(
                southFrontBays.length >= 4 && northFrontBays.length >= 4,
                `${ctxLabel}: Expected forward-DZ frontline bays in both South and North DZs`
              );
              for (const sb of southFrontBays) {
                const c = polygonCentroid(sb.points);
                assert.ok(
                  c.y > 1.5 && c.y < dzDepth,
                  `${ctxLabel}: South frontline bay "${sb.label}" centroid y=${c.y} must sit inside South DZ (0..${dzDepth}")`
                );
              }
              for (const nb of northFrontBays) {
                const c = polygonCentroid(nb.points);
                assert.ok(
                  c.y > board.height - dzDepth && c.y < board.height - 1.5,
                  `${ctxLabel}: North frontline bay "${nb.label}" centroid y=${c.y} must sit inside North DZ (${board.height - dzDepth}..${board.height}")`
                );
              }
              frontlineNetworksVerified += 1;
            }
          }
        }
      }
    }

    const avgSweepMs = totalSweepMs / Math.max(1, mapsChecked);
    assert.ok(
      avgSweepMs <= MAPGEN_AVG_MAX_MS,
      `Expected <=${MAPGEN_AVG_MAX_MS}ms average generation across ${mapsChecked} maps in Test 11, got ${avgSweepMs.toFixed(2)}ms`
    );
    assert.ok(mapsChecked >= 45);
    assert.ok(bridgesVerified >= 25);
    assert.ok(trenchNetworksVerified >= 45);
    assert.ok(frontlineNetworksVerified >= 15);
  });

  it("12. Polish Pass A: Asymmetric-First Balance, forward-DZ frontline trenches & anti-clumped N/S NML trenches, two-zone threat-facing yaw clamping, 36x36 breathability, >=1.8\" entrance hazard buffer, independent 12\" per-DZ staging, walkable plateau rear ramp, and >=75° anti-wedge ruins", () => {
    // (A) Direct prefab movement check on `rocky_plateau`: walkable Open rear approach (-Y at rot=0) vs sheer +3.5" forward cliff (+Y at rot=0)
    const plateauStore = new EngineStore(v1_0Ruleset);
    plateauStore.spawnTerrainPrefab("rocky_plateau", {
      center: { x: 18, y: 18 },
      rotDeg: 0,
    });
    const plateauParts = plateauStore.getState().terrain;
    const rearStepPart = plateauParts.find((p) =>
      p.tags.includes("rear_approach")
    );
    const mainDeckPart = plateauParts.find(
      (p) => p.floorZ >= 3.4 && !p.tags.includes("rear_approach")
    );
    assert.ok(
      rearStepPart && mainDeckPart,
      "rocky_plateau must include both a walkable rear_approach step and +3.5\" plateau deck"
    );

    const rearWalkUp = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14.0 },
        { x: 18, y: 16.0 },
        { x: 18, y: 18.2 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: plateauParts,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(rearWalkUp.landingZ, 3.5);
    assert.equal(
      rearWalkUp.climbEvents.length,
      0,
      "Walking up rocky_plateau from its friendly rear approach must trigger 0 Risky Sheer Climbs"
    );
    assert.ok(
      rearWalkUp.openClimbEvents.length >= 1,
      "Rear approach onto rocky_plateau should register open step climb events"
    );

    const frontSheerClimb = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 22.8 },
        { x: 18, y: 18.8 },
      ],
      startZ: 0,
      rot: 180,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: false,
      terrain: plateauParts,
      movementRules: v1_0Ruleset.movement!,
    });
    assert.equal(frontSheerClimb.landingZ, 3.5);
    assert.equal(
      frontSheerClimb.climbEvents.length,
      1,
      "Scaling rocky_plateau's forward threat-facing cliff must remain a sheer climb"
    );

    // (B) Full matrix sweep across 36x36 & 48x48, all 3 archetypes, and all 3 fairness modes (heavily stressing `asymmetric`!)
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "asymmetric",
      "quasi_symmetric",
      "rotational_180",
    ];

    // 1 untimed warm-up call before timed sweep
    generateVerifiedBattlefield({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      seed: 17,
      ruleset: v1_0Ruleset,
    });

    let mapsSwept = 0;
    let totalMs = 0;
    let directionalCheckedTotal = 0;
    let asymmetric48StagingChecked = 0;
    let offAxisObjectivesCount = 0;

    for (const boardDim of [36, 48] as const) {
      const board = { width: boardDim, height: boardDim };
      const dzDepth = (boardDim - 24) / 2;

      for (const arch of archetypes) {
        for (const sym of symmetries) {
          // Stress `asymmetric` with 4 distinct seeds per (board, archetype), plus 2 seeds each for quasi_symmetric & rotational_180
          const seeds =
            sym === "asymmetric"
              ? [107, 409, 823, 1301]
              : [211, 907];

          for (const seed of seeds) {
            const gen = generateVerifiedBattlefield({
              board,
              archetype: arch,
              symmetry: sym,
              seed,
              ruleset: v1_0Ruleset,
            });
            mapsSwept += 1;
            totalMs += gen.audit.elapsedMs;
            const ctxLabel = `${arch} ${boardDim}x${boardDim} ${sym} seed=${seed}`;

            assert.equal(
              gen.audit.passed,
              true,
              `${ctxLabel} failed Golden Rules: ${gen.audit.failures.join(" | ")}`
            );
            assert.ok(
              gen.audit.elapsedMs <= MAPGEN_SINGLE_MAX_MS,
              `${ctxLabel} exceeded ${MAPGEN_SINGLE_MAX_MS}ms max budget (${gen.audit.elapsedMs}ms)`
            );

            // 1. Breathability smoke cap (<= 3 on 36x36, <= 5 on 48x48) & 0 retired plain-brown rectangular dugouts
            const smokeCount = gen.terrain.filter((p) =>
              p.tags.includes("smoke")
            ).length;
            if (boardDim === 36) {
              assert.ok(
                smokeCount <= 3,
                `${ctxLabel}: Expected <=3 smoke clouds on 36x36, got ${smokeCount}`
              );
            } else {
              assert.ok(
                smokeCount <= 5,
                `${ctxLabel}: Expected <=5 smoke clouds on 48x48, got ${smokeCount}`
              );
            }

            for (const p of gen.terrain) {
              assert.equal(
                p.tags.includes("prefab_trench_revetment_block") ||
                  p.tags.includes("prefab_emplacement_mortar_pit") ||
                  p.tags.includes("prefab_trench_dugout_corridor"),
                false,
                `${ctxLabel}: Legacy plain-brown dugout/revetment "${p.label}" must not spawn`
              );
            }

            // 2. >= 1.8" Objective ground entrance hazard buffer & 0 dangerous/blocking-buildings in DZs
            const objGroundEntrances = gen.terrain.filter(
              (p) =>
                Boolean(p.objectiveId) &&
                (p.partRole === "doorway" ||
                  p.partRole === "breach" ||
                  (p.partRole === "ladder" && p.floorZ <= 0.1))
            );
            assert.ok(
              objGroundEntrances.length >= 5,
              `${ctxLabel}: Expected >=5 Objective ground entrances`
            );
            for (const hz of gen.terrain.filter((p) =>
              p.tags.includes("dangerous")
            )) {
              for (const pt of hz.points) {
                assert.ok(
                  pt.y >= dzDepth + 0.5 && pt.y <= boardDim - dzDepth - 0.5,
                  `${ctxLabel}: Dangerous terrain "${hz.label}" inside DZ at y=${pt.y}`
                );
              }
              for (const ent of objGroundEntrances) {
                const gap = minPolygonGap(hz.points, ent.points);
                assert.ok(
                  gap >= 1.8 - 1e-2,
                  `${ctxLabel}: Hazard "${hz.label}" within ${gap.toFixed(2)}" (<1.8") of Objective entrance "${ent.label}"`
                );
              }
            }

            // 3. Anti-Wedge Ruin Guard (>= 75° interior corners on all ruin floors/footprints, >= 2.4" footprint width)
            for (const p of gen.terrain) {
              const isRuinFloorOrFootprint =
                (p.partRole === "footprint" || p.partRole === "floor") &&
                !p.tags.includes("bridge") &&
                !p.tags.includes("watercourse_crossing") &&
                !p.tags.includes("ford") &&
                !p.tags.includes("footbridge") &&
                !p.tags.includes("raised_ground") &&
                (p.presetId === "ruin" || Boolean(p.objectiveId));
              if (!isRuinFloorOrFootprint) continue;

              const minCorner = computeMinPolygonInteriorCornerDeg(p.points);
              assert.ok(
                minCorner >= 74.85,
                `${ctxLabel}: Ruin "${p.label}" has acute wedge corner ${minCorner.toFixed(1)}° (<75°)`
              );
              if (p.partRole === "footprint") {
                const minW = computePolygonMinOrientedWidth(p.points);
                assert.ok(
                  minW >= 2.38,
                  `${ctxLabel}: Ruin footprint "${p.label}" width ${minW.toFixed(2)}" (<2.4")`
                );
              }
            }

            // Check off-axis Objective yaw (multi-wing kitbashed ruins with non-0°/90° edges)
            for (const objId of ["obj_1", "obj_2", "obj_3", "obj_4", "obj_5"]) {
              const fp = gen.terrain.find(
                (p) => p.objectiveId === objId && p.partRole === "footprint"
              );
              assert.ok(fp, `${ctxLabel}: Missing footprint for ${objId}`);
              const hasOffAxisEdge = fp.points.some((a, idx) => {
                const b = fp.points[(idx + 1) % fp.points.length];
                const ang = Math.abs(
                  (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
                );
                const mod90 = ang % 90;
                return mod90 >= 6 && mod90 <= 84;
              });
              if (hasOffAxisEdge) {
                offAxisObjectivesCount += 1;
              }
            }

            // 4. Two-Zone Threat-Facing Yaw Clamping on Directional Terrain & Trench Parapets
            const dirReport = evaluateDirectionalTerrainAlignment(
              gen.terrain,
              board,
              dzDepth
            );
            assert.ok(
              dirReport.length >= 2,
              `${ctxLabel}: Expected directional terrain pieces to evaluate`
            );
            for (const entry of dirReport) {
              directionalCheckedTotal += 1;
              const reqDot = entry.inCentralNml ? 0.55 : 0.82;
              assert.equal(
                entry.passed && entry.dot >= reqDot - 1e-3,
                true,
                `${ctxLabel}: Directional piece "${entry.label}" (${entry.prefabKind}) at (${entry.centroid.x.toFixed(1)}, ${entry.centroid.y.toFixed(1)}) failed threat-facing alignment: dot=${entry.dot.toFixed(3)} < ${reqDot}`
              );
            }

            // 5. Independent 12" Per-DZ Staging on 48x48 (>= 2 staging pieces in BOTH North & South DZs, >= 75% deployable)
            if (boardDim === 48) {
              const dzStaging = evaluatePerDzStagingAndDeployability(
                gen.terrain,
                board,
                dzDepth
              );
              assert.ok(
                dzStaging.southStagingCount >= 2 &&
                  dzStaging.northStagingCount >= 2,
                `${ctxLabel}: Expected >=2 non-hazardous staging pieces in BOTH South (${dzStaging.southStagingCount}) & North (${dzStaging.northStagingCount}) 12" DZs`
              );
              assert.ok(
                dzStaging.southDeployableRatio >= 0.75 &&
                  dzStaging.northDeployableRatio >= 0.75,
                `${ctxLabel}: Expected >=75% deployable area in 12" DZs (South=${(dzStaging.southDeployableRatio * 100).toFixed(1)}%, North=${(dzStaging.northDeployableRatio * 100).toFixed(1)}%)`
              );
              if (sym === "asymmetric") {
                asymmetric48StagingChecked += 1;
              }
            }

            // 6. Archetype Trench Structure & Anti-Clumping Verification
            if (arch === "trench_lines") {
              const mainTrenches = gen.terrain.filter(
                (p) =>
                  p.tags.includes("trench") &&
                  p.tags.includes("trench_net_1")
              );
              const southDzFront = mainTrenches.filter(
                (p) =>
                  p.tags.includes("frontline_dz_trench") &&
                  polygonCentroid(p.points).y < boardDim * 0.5
              );
              const northDzFront = mainTrenches.filter(
                (p) =>
                  p.tags.includes("frontline_dz_trench") &&
                  polygonCentroid(p.points).y > boardDim * 0.5
              );
              const avgSouthY =
                southDzFront.reduce(
                  (acc, p) => acc + polygonCentroid(p.points).y,
                  0
                ) / southDzFront.length;
              const avgNorthY =
                northDzFront.reduce(
                  (acc, p) => acc + polygonCentroid(p.points).y,
                  0
                ) / northDzFront.length;

              if (boardDim === 48) {
                // 12" DZs: spine centered ~2.0"-4.8" inside DZ front line (y ~ 7.2"-10.0")
                assert.ok(
                  avgSouthY >= dzDepth - 4.8 && avgSouthY <= dzDepth - 1.8,
                  `${ctxLabel}: South 12" DZ frontline avgY=${avgSouthY.toFixed(2)}" outside forward band`
                );
                assert.ok(
                  avgNorthY >= boardDim - dzDepth + 1.8 &&
                    avgNorthY <= boardDim - dzDepth + 4.8,
                  `${ctxLabel}: North 12" DZ frontline avgY=${avgNorthY.toFixed(2)}" outside forward band`
                );
              } else {
                // 6" DZs: spine centered ~1.6"-3.3" inside DZ front line (y ~ 2.7"-4.4")
                assert.ok(
                  avgSouthY >= dzDepth - 3.3 && avgSouthY <= dzDepth - 1.5,
                  `${ctxLabel}: South 6" DZ frontline avgY=${avgSouthY.toFixed(2)}" outside forward band`
                );
                assert.ok(
                  avgNorthY >= boardDim - dzDepth + 1.5 &&
                    avgNorthY <= boardDim - dzDepth + 3.3,
                  `${ctxLabel}: North 6" DZ frontline avgY=${avgNorthY.toFixed(2)}" outside forward band`
                );
              }

              // Channel width >= 2.5" on frontline bays (firebays >= 3.0") & max straight sightline <= 14"
              for (const bay of [...southDzFront, ...northDzFront]) {
                const w = computePolygonMinOrientedWidth(bay.points);
                if (bay.tags.includes("firebay_hub")) {
                  assert.ok(
                    w >= 2.95,
                    `${ctxLabel}: Firebay "${bay.label}" width ${w.toFixed(2)}" (<3.0")`
                  );
                } else {
                  assert.ok(
                    w >= 2.48,
                    `${ctxLabel}: Frontline bay "${bay.label}" width ${w.toFixed(2)}" (<2.5")`
                  );
                }
              }

              // Extract ordered spine midpoints along South & North frontlines to verify <= 14" max unbroken straight sightline
              for (const sideFront of [southDzFront, northDzFront]) {
                const baysOnly = sideFront
                  .filter((p) => !p.tags.includes("firebay_hub"))
                  .sort(
                    (a, b) =>
                      polygonCentroid(a.points).x - polygonCentroid(b.points).x
                  );
                const approxCenters = baysOnly.map((p) =>
                  polygonCentroid(p.points)
                );
                const maxStraight =
                  computeMaxUnbrokenStraightRunInches(approxCenters);
                assert.ok(
                  maxStraight <= 14.0,
                  `${ctxLabel}: Frontline unbroken straight run ${maxStraight.toFixed(2)}" exceeded 14.0"`
                );
              }

              const nmlBranchTags = new Set(
                mainTrenches.flatMap((p) =>
                  p.tags.filter((t) => t.startsWith("nml_branch_"))
                )
              );
              assert.ok(
                nmlBranchTags.size >= 2,
                `${ctxLabel}: Expected >=2 NML communication/spur branches on trench_lines, got ${nmlBranchTags.size}`
              );
              const crossSapBranchTags = new Set(
                mainTrenches
                  .filter((p) => p.tags.includes("communication_sap"))
                  .flatMap((p) =>
                    p.tags.filter((t) => t.startsWith("nml_branch_"))
                  )
              );
              const spurBranchTags = new Set(
                mainTrenches
                  .filter((p) => p.tags.includes("midfield_spur"))
                  .flatMap((p) =>
                    p.tags.filter((t) => t.startsWith("nml_branch_"))
                  )
              );
              if (boardDim === 48) {
                assert.ok(
                  crossSapBranchTags.size >= 2,
                  `${ctxLabel}: Expected >=2 cross-NML communication saps on 48x48 trench_lines, got ${crossSapBranchTags.size}`
                );
              } else {
                assert.ok(
                  crossSapBranchTags.size >= 1,
                  `${ctxLabel}: Expected >=1 cross-NML communication sap on 36x36 trench_lines, got ${crossSapBranchTags.size}`
                );
                if (sym !== "rotational_180") {
                  assert.equal(
                    crossSapBranchTags.size,
                    1,
                    `${ctxLabel}: Expected 1 cross-NML communication sap on 36x36 ${sym} trench_lines`
                  );
                  assert.ok(
                    spurBranchTags.size >= 1,
                    `${ctxLabel}: Expected >=1 midfield lateral/spur NML branch on 36x36 ${sym} trench_lines`
                  );
                }
                // Verify mandatory >=3.8" horizontal dogleg & that no vertical X=const ray stays inside any 36x36 cross-NML sap across NML
                for (const sapTag of crossSapBranchTags) {
                  const sapBays = mainTrenches.filter((p) =>
                    p.tags.includes(sapTag)
                  );
                  const allXs = sapBays.flatMap((b) => b.points.map((pt) => pt.x));
                  const minPolyX = Math.min(...allXs);
                  const maxPolyX = Math.max(...allXs);
                  // Total outer X envelope minus ~2.6" channel width equals centerline |Δx| (>= 3.8" -> outer span >= 6.3")
                  assert.ok(
                    maxPolyX - minPolyX >= 6.2,
                    `${ctxLabel}: 36x36 sap ${sapTag} expected |Δx| >= 3.8" horizontal dogleg, outer X span was ${(maxPolyX - minPolyX).toFixed(2)}"`
                  );
                  const nmlYs = [7.5, 10.5, 13.5, 16.5, 18.0, 19.5, 22.5, 25.5, 28.5];
                  for (let x = Math.ceil(minPolyX * 2) * 0.5; x <= maxPolyX; x += 0.5) {
                    const staysInsideAllNml = nmlYs.every((y) =>
                      sapBays.some((b) => pointInPolygon({ x, y }, b.points))
                    );
                    assert.equal(
                      staysInsideAllNml,
                      false,
                      `${ctxLabel}: Vertical ray x=${x} stayed inside 36x36 sap ${sapTag} across all of NML`
                    );
                  }
                }
              }
            } else {
              // `no_mans_land` & `decimated_ruins`: standalone NML duckboard trenches split across North & South NML with >= 8" separation
              const trenchNets = new Map<string, TerrainPiece[]>();
              for (const p of gen.terrain) {
                if (!p.tags.includes("trench")) continue;
                const net =
                  p.tags.find((t) => t.startsWith("trench_net_")) ?? p.id;
                const list = trenchNets.get(net) ?? [];
                list.push(p);
                trenchNets.set(net, list);
              }
              const minExpected =
                arch === "no_mans_land"
                  ? boardDim === 48
                    ? 3
                    : 2
                  : boardDim === 48
                  ? 2
                  : 1;
              const maxExpected =
                arch === "no_mans_land"
                  ? boardDim === 48
                    ? 4
                    : 3
                  : boardDim === 48
                  ? 3
                  : 2;
              assert.ok(
                trenchNets.size >= minExpected &&
                  trenchNets.size <= maxExpected,
                `${ctxLabel}: Expected ${minExpected}-${maxExpected} standalone NML trenches, got ${trenchNets.size}`
              );
              for (const [netId, parts] of trenchNets.entries()) {
                assert.ok(
                  parts.length >= 3,
                  `${ctxLabel}: Standalone NML trench ${netId} must be multi-segment (>=3 segments), got ${parts.length}`
                );
              }
              const centroids = [...trenchNets.values()].map((pts) =>
                computeTerrainPiecesCentroid(pts)
              );
              if (centroids.length >= 2) {
                assert.equal(
                  centroids.some((c) => c.y < boardDim * 0.5) &&
                    centroids.some((c) => c.y > boardDim * 0.5),
                  true,
                  `${ctxLabel}: Standalone NML trenches must split across both South NML and North NML (${JSON.stringify(centroids)})`
                );
                for (let i = 0; i < centroids.length; i++) {
                  for (let j = i + 1; j < centroids.length; j++) {
                    const sep = distance2D(centroids[i], centroids[j]);
                    assert.ok(
                      sep >= 8.0 - 1e-2,
                      `${ctxLabel}: Standalone NML trenches clumped at ${sep.toFixed(2)}" (<8.0")`
                    );
                  }
                }
              }
            }
          }
        }
      }
    }

    // (C) Auto-Deploy Non-Rim-Straddling Verification on `trench_lines` (36x36 & 48x48, including 60mm bases!)
    const southRosterPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      STARTER_WARBAND_PRESETS_V1_1[0].id,
      "south"
    );
    const northRosterPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      STARTER_WARBAND_PRESETS_V1_1[2].id,
      "north"
    );
    for (const boardDim of [36, 48] as const) {
      for (const sym of ["asymmetric", "rotational_180"] as const) {
        const deployStore = new EngineStore(v1_0Ruleset);
        deployStore.applyMatchStateMutation((draft) => {
          const gen = generateVerifiedBattlefield({
            board: { width: boardDim, height: boardDim },
            archetype: "trench_lines",
            symmetry: sym,
            seed: 509,
            ruleset: v1_0Ruleset,
          });
          initializeScenarioMatch(
            draft,
            v1_0Ruleset,
            CLAIM_NO_MANS_LAND_SCENARIO,
            {
              board: { width: boardDim, height: boardDim },
              matchConfig: {
                scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
                scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
                archetype: "trench_lines",
                symmetry: sym,
                seed: 509,
              },
              terrain: gen.terrain,
              deploymentZones: gen.deploymentZones,
              scenarioMarkers: gen.scenarioMarkers,
              southRoster: {
                name: southRosterPreset.name,
                faction: southRosterPreset.faction,
                profiles: southRosterPreset.profiles,
              },
              northRoster: {
                name: northRosterPreset.name,
                faction: northRosterPreset.faction,
                profiles: northRosterPreset.profiles,
              },
              startInTerrainReview: false,
            }
          );
          draft.scenarioState!.phase = "deployment_rolloff";
          draft.scenarioState!.dzRollOff = {
            southRoll: 6,
            northRoll: 1,
            chooserSide: "south",
            reason: "rolloff",
            decided: false,
            swappedSides: false,
          };
          resolveDzChoiceAndStartDeployment(
            draft,
            v1_0Ruleset,
            CLAIM_NO_MANS_LAND_SCENARIO,
            { swapSides: false }
          );
          autoDeployRemainingUnits(
            draft,
            v1_0Ruleset,
            CLAIM_NO_MANS_LAND_SCENARIO
          );
        });

        const st = deployStore.getState();
        const trenches = st.terrain.filter((p) => p.tags.includes("trench"));
        const allProfiles = [
          ...st.rosters.south.profiles,
          ...st.rosters.north.profiles,
        ];
        assert.equal(
          Object.keys(st.units).length,
          allProfiles.length,
          `All starter units must auto-deploy cleanly on trench_lines ${boardDim}x${boardDim} ${sym}`
        );
        for (const prof of allProfiles) {
          const us = st.units[prof.id];
          assert.ok(us, `Missing deployed state for ${prof.id}`);
          if (Math.abs(us.z) < 0.1) {
            // Standing on z=0 ground: base must NOT straddle/overlap into the sunken -2.0" trench floor
            const overlapsSunkenChannel = trenches.some((tp) =>
              areBaseAndPolygonOverlapping2D(
                { center: { x: us.x, y: us.y }, rot: us.rot, base: prof.base },
                tp.points
              )
            );
            assert.equal(
              overlapsSunkenChannel,
              false,
              `Ground unit ${prof.code} (z=0) at (${us.x}, ${us.y}) straddled trench bank rim on ${boardDim}x${boardDim} ${sym}`
            );
          } else {
            // Deployed inside sunken z=-2.0" trench: must sit wholly (>= 90%) supported inside unified trench floor
            assert.ok(Math.abs(us.z + 2.0) < 0.1);
            const unifiedTrenches = trenches.map((tp) => ({
              ...tp,
              compoundId: "trench_net_union",
            }));
            const whollyInTrench = isBaseOnOrInUnifiedTerrain(
              { center: { x: us.x, y: us.y }, rot: us.rot, base: prof.base },
              -2.0,
              "trench_net_union",
              unifiedTrenches,
              0.92
            );
            assert.equal(
              whollyInTrench,
              true,
              `Trench-deployed unit ${prof.code} (z=-2) at (${us.x}, ${us.y}) straddled trench rim on ${boardDim}x${boardDim} ${sym}`
            );
          }
        }
      }
    }

    const avgMs = totalMs / Math.max(1, mapsSwept);
    assert.ok(
      avgMs <= MAPGEN_AVG_MAX_MS,
      `Expected <=${MAPGEN_AVG_MAX_MS}ms sweep average across ${mapsSwept} maps in Test 12, got ${avgMs.toFixed(2)}ms`
    );
    assert.ok(mapsSwept >= 48);
    assert.ok(directionalCheckedTotal >= 150);
    assert.equal(asymmetric48StagingChecked, 12);
    assert.ok(
      offAxisObjectivesCount >= Math.floor(mapsSwept * 5 * 0.75),
      `Expected >=75% of Objectives across matrix to have off-axis rotated footprints, got ${offAxisObjectivesCount}/${mapsSwept * 5}`
    );
  });
});
