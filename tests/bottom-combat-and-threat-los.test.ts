import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStagedMoveGhost, evaluateStagedMoveGhost } from "../src/engine/stagedMove";
import { EngineStore } from "../src/engine/state";
import {
  computeIncomingOverwatchLines,
  resolveSelectedThreatSubjectId,
  sampleThreatGridAtWorld,
  ThreatLoSCache,
} from "../src/engine/threatLoS";
import type { TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  computeUnitThreatProfileSpec,
  evaluateUnitStuntModifiers,
  executeV1DivingCharge,
  getProvingGroundBench,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { shouldSuppressDuplicateActivationBarTaedium } from "../src/ui/activationBar";
import { buildDivingChargePromptViewModel } from "../src/ui/assistToast";

function makeBoxPolygon(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Array<{ x: number; y: number }> {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

function makeLoadout(partial?: {
  equipment?: Array<{ id: string; name: string }>;
  abilities?: Array<{ id: string; name: string }>;
  upgrades?: Array<{ id: string; name: string }>;
}) {
  return {
    equipment: partial?.equipment ?? [],
    abilities: partial?.abilities ?? [],
    upgrades: partial?.upgrades ?? [],
    advancements: [],
    injuries: [],
    keywords: [],
  };
}

function makeRifleUnit(id: string, side: "south" | "north", code: string): UnitProfile {
  return {
    id,
    side,
    code,
    name: `Rifleman ${code}`,
    unitType: "infantry",
    base: { kind: "round", mm: 25 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
    stats: {
      rangedDice: 0,
      meleeDice: 0,
      armour: 0,
    },
    loadout: makeLoadout({
      equipment: [
        {
          id: "eq_boltactionrifle",
          name: "Bolt-Action Rifle",
        },
      ],
    }),
  };
}

describe("Bottom Combat Strip, 2.5D LoS-True Threat (T) & Diving Charge v1.1 Modifiers", () => {
  it("1. preserves Blank Sandbox boot, cycles Threat mode Off -> Selected -> All -> Off, and suppresses duplicate ActivationBar Taedium when CombatPanel displays it", () => {
    const store = new EngineStore(v1_0Ruleset);
    const blank = store.getState();
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal(store.getThreatMode(), "off");
    assert.equal(store.getShowThreatRings(), false);

    assert.equal(store.cycleThreatMode(), "selected");
    assert.equal(store.getThreatMode(), "selected");
    assert.equal(store.getShowThreatRings(), true);

    assert.equal(store.cycleThreatMode(), "all");
    assert.equal(store.getThreatMode(), "all");
    assert.equal(store.getShowThreatRings(), true);

    assert.equal(store.cycleThreatMode(), "off");
    assert.equal(store.getThreatMode(), "off");
    assert.equal(store.getShowThreatRings(), false);

    assert.equal(
      shouldSuppressDuplicateActivationBarTaedium({
        unitId: "u_pr",
        combatTargetingAttackerId: "u_pr",
        combatPanelShowingTaedium: true,
      }),
      true
    );
    assert.equal(
      shouldSuppressDuplicateActivationBarTaedium({
        unitId: "u_pr",
        combatTargetingAttackerId: "u_other",
        combatPanelShowingTaedium: true,
      }),
      false
    );
    assert.equal(
      shouldSuppressDuplicateActivationBarTaedium({
        unitId: "u_pr",
        combatTargetingAttackerId: "u_pr",
        combatPanelShowingTaedium: false,
      }),
      false
    );
  });

  it("2. 2.5D Threat sampler blocks cells behind solid walls / infinite-height smoke & inside out-of-LoS -2.0\" trenches while lighting visible +3.0\" elevated floors, and hits memoized cache on unchanged stateRevision", () => {
    const store = new EngineStore(v1_0Ruleset);
    const shooter = makeRifleUnit("u_south_1", "south", "S1");
    const enemy = makeRifleUnit("u_north_1", "north", "N1");

    const terrain: TerrainPiece[] = [
      // Solid tall ruin wall directly East of shooter (x=12..13, y=14..22)
      {
        id: "t_wall",
        label: "Solid Ruin Wall",
        presetId: "ruin_wall",
        partRole: "wall",
        floorZ: 0,
        blockingZ: 3.5,
        tags: ["wall", "impassable"],
        points: makeBoxPolygon(12, 14, 13, 22),
      },
      // Infinite-height smoke volume North-East of shooter (x=10..13, y=24..28)
      {
        id: "t_smoke",
        label: "Smoke Cloud",
        presetId: "smoke_cloud",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["smoke"],
        points: makeBoxPolygon(10, 24, 13, 28),
      },
      // Sunken -2.0" trench South-East of shooter (x=15..21, y=5..11)
      {
        id: "t_trench",
        label: "Sunken Trench",
        presetId: "trench",
        floorZ: -2.0,
        blockingZ: -2.0,
        tags: ["trench"],
        points: makeBoxPolygon(15, 5, 21, 11),
      },
      // Elevated +3.0" walkable upper floor directly North of shooter (clear of smoke at x=10..13)
      {
        id: "t_elev_floor",
        label: "Elevated +3\" Deck",
        presetId: "ruin_floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        tags: ["elevated"],
        points: makeBoxPolygon(4, 28, 8, 32),
      },
    ];

    const state = store.getState();
    state.board = { width: 36, height: 36, gridInches: 1 };
    state.rosters.south.profiles = [shooter];
    state.rosters.north.profiles = [enemy];
    state.units[shooter.id] = { x: 6, y: 18, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[enemy.id] = { x: 30, y: 18, z: 0, rot: 180, markers: {}, flags: [] };
    state.terrain = terrain;

    const threatProf = computeUnitThreatProfileSpec(state, v1_0Ruleset, shooter.id);
    assert.ok(threatProf, "Expected Bolt-Action Rifle threat profile");
    assert.equal(threatProf.threatKind, "ranged");
    assert.equal(threatProf.maxThreatRangeInches, 24);

    // Clicking an enemy unit inspects that enemy in Selected mode
    assert.equal(
      resolveSelectedThreatSubjectId(state, { kind: "unit", id: enemy.id }),
      enemy.id
    );

    const cache = new ThreatLoSCache();
    const rev = store.getStateRevision();
    const first = cache.getSelectedGrid({
      stateRevision: rev,
      state,
      ruleset: v1_0Ruleset,
      unitId: shooter.id,
      threatProfile: threatProf,
      viewerSide: "south",
    });
    assert.equal(first.fromCache, false);
    assert.ok(first.grid);
    assert.equal(cache.selectedBuilds, 1);
    assert.equal(cache.selectedCacheHits, 0);

    // Open ground in front of wall is CLEAR (2)
    assert.equal(sampleThreatGridAtWorld(first.grid, 9.5, 18.5), 2);
    // Solid wall interior & shadow behind wall are BLOCKED (0)
    assert.equal(sampleThreatGridAtWorld(first.grid, 12.5, 18.5), 0);
    assert.equal(sampleThreatGridAtWorld(first.grid, 16.5, 18.5), 0);
    // Infinite-height smoke interior & shadow behind smoke are BLOCKED (0)
    assert.equal(sampleThreatGridAtWorld(first.grid, 11.5, 26.5), 0);
    assert.equal(sampleThreatGridAtWorld(first.grid, 15.5, 31.5), 0);
    // Out-of-LoS -2.0" sunken trench bottom is BLOCKED (0) from z=0 ground shooter
    assert.equal(sampleThreatGridAtWorld(first.grid, 18.5, 8.5), 0);
    // Visible +3.0" elevated floor directly North of shooter at (6.5, 29.5) is lit!
    assert.ok(
      sampleThreatGridAtWorld(first.grid, 6.5, 29.5) > 0,
      "Expected visible +3.0\" elevated floor cell to be lit"
    );

    // Repeated call with unchanged stateRevision + pose hits memoized cache
    const second = cache.getSelectedGrid({
      stateRevision: rev,
      state,
      ruleset: v1_0Ruleset,
      unitId: shooter.id,
      threatProfile: threatProf,
      viewerSide: "south",
    });
    assert.equal(second.fromCache, true);
    assert.equal(second.grid, first.grid);
    assert.equal(cache.selectedBuilds, 1);
    assert.equal(cache.selectedCacheHits, 1);

    // Full-board All-Enemy Killzone build on sloth_6c Proving Ground + memoized cache hit
    const benchStore = new EngineStore(v1_0Ruleset);
    const bench = getProvingGroundBench("sloth_6c");
    assert.ok(bench);
    benchStore.replaceMatchState(bench.buildState());
    const benchState = benchStore.getState();
    const benchRev = benchStore.getStateRevision();
    const getProfile = (uid: string) =>
      computeUnitThreatProfileSpec(benchState, v1_0Ruleset, uid);

    const allFirst = cache.getAllEnemyKillzoneGrid({
      stateRevision: benchRev,
      state: benchState,
      ruleset: v1_0Ruleset,
      viewerSide: "south",
      getThreatProfile: getProfile,
    });
    assert.equal(allFirst.fromCache, false);
    assert.equal(cache.allBuilds, 1);

    const allSecond = cache.getAllEnemyKillzoneGrid({
      stateRevision: benchRev,
      state: benchState,
      ruleset: v1_0Ruleset,
      viewerSide: "south",
      getThreatProfile: getProfile,
    });
    assert.equal(allSecond.fromCache, true);
    assert.equal(allSecond.grid, allFirst.grid);
    assert.equal(cache.allCacheHits, 1);
  });

  it("3. All-mode incoming overwatch sightlines update from exposed 0.0\" open ground to 0 incoming lines when a staged ghost moves behind a solid ruin wall", () => {
    const store = new EngineStore(v1_0Ruleset);
    const friendly = makeRifleUnit("u_south_scout", "south", "SC");
    const enemy = makeRifleUnit("u_north_sniper", "north", "SN");

    const state = store.getState();
    state.board = { width: 36, height: 36, gridInches: 1 };
    state.rosters.south.profiles = [friendly];
    state.rosters.north.profiles = [enemy];
    state.units[friendly.id] = { x: 10, y: 16, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[enemy.id] = { x: 24, y: 16, z: 0, rot: 180, markers: {}, flags: [] };
    // Solid ruin wall covering y = 19..25 at x = 16..17 (north of friendly's starting open lane)
    state.terrain = [
      {
        id: "t_cover_wall",
        label: "Solid Ruin Wall",
        presetId: "ruin_wall",
        partRole: "wall",
        floorZ: 0,
        blockingZ: 3.5,
        tags: ["wall", "impassable"],
        points: makeBoxPolygon(16, 19, 17, 25),
      },
    ];

    const getProfile = (uid: string) =>
      computeUnitThreatProfileSpec(store.getState(), v1_0Ruleset, uid);

    // 1. On open ground (10, 16, z=0), friendly is exposed to enemy overwatch
    const exposedLines = computeIncomingOverwatchLines({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      targetUnitId: friendly.id,
      getThreatProfile: getProfile,
    });
    assert.equal(exposedLines.length, 1);
    assert.equal(exposedLines[0].fromUnitId, enemy.id);
    assert.equal(exposedLines[0].losStatus, "CLEAR");

    // 2. Stage a move ghost behind the solid ruin wall at (10, 22, z=0) -> 0 incoming overwatch lines!
    store.startUnitActivation({
      unitId: friendly.id,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    const staged = createStagedMoveGhost({
      store,
      unitId: friendly.id,
      desiredPos: { x: 10, y: 22 },
    });
    assert.ok(staged);
    const eval3D = evaluateStagedMoveGhost({
      store,
      staged,
      shiftBypass: false,
    });
    assert.ok(eval3D);

    const hiddenLines = computeIncomingOverwatchLines({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      targetUnitId: friendly.id,
      targetPoseOverride: {
        x: eval3D.landingPos.x,
        y: eval3D.landingPos.y,
        z: eval3D.landingZ,
        rot: staged.desiredRot,
      },
      getThreatProfile: getProfile,
    });
    assert.equal(hiddenLines.length, 0);
  });

  it("4. Diving Charge modifier calculation excludes base Melee (+3D) from Risky landing roll while applying Black Heart (+1D, 1 Sin from chosen donor), Blessing/Blood markers, Unholy Hymns (-1D), Charm of Acedia auto-success, and FLYING / Normal Fly UX", () => {
    const store = new EngineStore(v1_0Ruleset);

    const praetor: UnitProfile = {
      id: "u_praetor",
      side: "south",
      code: "PR",
      name: "Praetor",
      modelId: "md_praetor",
      unitType: "elite",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.2,
      move: 8,
      fly: true,
      keywords: ["THE COURT", "DEMONIC", "ELITE", "FLYING", "LEADER", "STRONG", "TOUGH"],
      auras: [],
      stats: {
        rangedDice: 3,
        meleeDice: 3,
        armour: -2,
      },
      loadout: makeLoadout({
        equipment: [{ id: "eq_malebranche", name: "Malebranche Sword" }],
        upgrades: [
          {
            id: "up_goetic_greed_blackheart",
            name: "Black Heart",
          },
        ],
      }),
    };

    const yokeDonor: UnitProfile = {
      id: "u_yoke",
      side: "south",
      code: "YF",
      name: "Yoke Fiend",
      modelId: "md_yokefiend",
      unitType: "troop",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.6,
      move: 6,
      fly: false,
      keywords: ["THE COURT", "DEMONIC"],
      auras: [],
      stats: { rangedDice: 0, meleeDice: 1, armour: 0 },
    };

    const chorister: UnitProfile = {
      id: "u_chorister",
      side: "north",
      code: "CH",
      name: "Chorister",
      modelId: "md_hereticchorister",
      unitType: "elite",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.6,
      move: 6,
      fly: false,
      keywords: ["HERETIC", "ELITE", "FEAR"],
      auras: [{ radiusInches: 8, label: "Unholy Hymns (-1D)" }],
      stats: { rangedDice: -2, meleeDice: 2, armour: 0 },
      loadout: makeLoadout({
        abilities: [{ id: "ab_unholyhymns", name: "Unholy Hymns" }],
      }),
    };

    const state = store.getState();
    state.board = { width: 36, height: 36, gridInches: 1 };
    state.rosters.south.faction = "fc_court_sloth";
    state.rosters.south.profiles = [praetor, yokeDonor];
    state.rosters.north.faction = "fc_heretic_legion";
    state.rosters.north.profiles = [chorister];
    state.units[praetor.id] = {
      x: 18,
      y: 18,
      z: 0,
      rot: 0,
      markers: { blessing: 2, blood: 1 },
      flags: [],
    };
    state.units[yokeDonor.id] = {
      x: 10,
      y: 10,
      z: 0,
      rot: 0,
      markers: { sin: 3 },
      flags: [],
    };
    // Place Chorister far away (> 8") first to verify pure Base 0D (Melee +3D excluded!)
    state.units[chorister.id] = {
      x: 32,
      y: 32,
      z: 0,
      rot: 180,
      markers: {},
      flags: [],
    };

    // A. Base Diving Charge Risky Roll strictly excludes Praetor's +3D Melee stat!
    const baseMods = evaluateUnitStuntModifiers(
      store.getState(),
      v1_0Ruleset,
      praetor.id,
      "diving_charge"
    );
    assert.equal(baseMods.diceMod, 0, "Base Diving Charge roll must be 0D (Melee +3D excluded)");
    assert.equal(baseMods.blackHeartAvailable, true);
    assert.equal(baseMods.unholyHymnsApplied, false);
    assert.equal(baseMods.immuneToFallInjury, true);

    // B. Verify FLYING modal copy & Normal Fly CTA / hidden Risky controls
    const diveVm = buildDivingChargePromptViewModel({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: praetor.id,
      descentMode: "diving_charge",
      dropInches: 3.0,
      targetCode: "CH",
      isPerchedFlyDrop: true,
    });
    assert.equal(
      diveVm.baseRollLabel,
      "Risky 2D6 (7+) • Base 0D (Melee stat applies to next attack)"
    );
    assert.equal(
      diveVm.failConsequenceText,
      "Fail: Taken Down (FLYING skips Fall Injury)"
    );
    assert.ok(diveVm.subLine.includes("Fail: Taken Down (FLYING skips Fall Injury)"));
    assert.equal(diveVm.hideRiskyControlsAndSkip, false);

    const normalFlyVm = buildDivingChargePromptViewModel({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: praetor.id,
      descentMode: "jump_down",
      dropInches: 3.0,
      isPerchedFlyDrop: true,
    });
    assert.equal(normalFlyVm.isNormalFlyLand, true);
    assert.equal(normalFlyVm.primaryCtaLabel, "✓ Land Normally (No Roll)");
    assert.equal(normalFlyVm.hideRiskyControlsAndSkip, true);

    // C. Move Chorister within 8" -> Unholy Hymns (-1D), combined with Blessing (+2D), Blood (-1D), and Black Heart (+1D from Yoke donor) => net +1D!
    store.getState().units[chorister.id] = {
      x: 20.5,
      y: 18,
      z: 0,
      rot: 180,
      markers: {},
      flags: [],
    };
    const combinedMods = evaluateUnitStuntModifiers(
      store.getState(),
      v1_0Ruleset,
      praetor.id,
      "diving_charge",
      {
        blessingSpent: 2,
        bloodSpentByOpponent: 1,
        useBlackHeart: true,
        sinDeductionsOverride: [{ unitId: yokeDonor.id, amount: 1 }],
      }
    );
    assert.equal(combinedMods.unholyHymnsApplied, true);
    assert.equal(combinedMods.blackHeartApplied, true);
    assert.equal(
      combinedMods.diceMod,
      1,
      "Expected 0 (base) - 1 (Unholy Hymns) + 2 (Blessing) - 1 (Blood) + 1 (Black Heart) = +1D"
    );
    assert.deepEqual(combinedMods.sinDeductions, [
      { unitId: yokeDonor.id, amount: 1 },
    ]);

    // Execute Diving Charge with Black Heart + markers and commit atomically
    store.startUnitActivation({
      unitId: praetor.id,
      moveAllowanceInches: 8,
      dashAllowanceInches: 8,
    });
    const outcome = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      praetor.id,
      {
        dropInches: 3.0,
        landingPos: { x: 18, y: 18 },
        landingZ: 0,
      },
      {
        blessingSpent: 2,
        bloodSpentByOpponent: 1,
        useBlackHeart: true,
        sinDeductionsOverride: [{ unitId: yokeDonor.id, amount: 1 }],
        manualActionDice: [6, 5, 2], // +1D -> keeps 6+5=11 (PASS)
      }
    );
    assert.ok(outcome);
    assert.equal(outcome.passed, true);
    assert.equal(outcome.setsDivingChargeBonusPending, true);
    assert.deepEqual(outcome.extraMarkerDeductions, [
      { unitId: yokeDonor.id, markerId: "sin", amount: 1 },
    ]);

    store.commitStuntOutcome(praetor.id, outcome);
    assert.equal(
      store.getState().units[yokeDonor.id]!.markers.sin,
      2,
      "Black Heart must deduct 1 Sin from chosen Yoke Fiend donor (3 -> 2)"
    );
    assert.equal(
      store.getState().units[praetor.id]!.markers.blessing ?? 0,
      0,
      "2 Blessing markers spent"
    );
    assert.equal(
      store.getState().units[praetor.id]!.markers.blood ?? 0,
      0,
      "1 Blood marker spent"
    );
    assert.equal(
      store.getState().activeActivation?.divingChargeBonusPending,
      true
    );

    // Undo reverts donor Sin, markers, and Diving Charge bonus atomically
    store.undo();
    assert.equal(store.getState().units[yokeDonor.id]!.markers.sin, 3);
    assert.equal(store.getState().units[praetor.id]!.markers.blessing, 2);
    assert.equal(store.getState().units[praetor.id]!.markers.blood, 1);

    // D. Charm of Acedia active -> Auto-Success (No Roll) and never spends Black Heart Sin!
    store.getState().activeActivation!.charmOfAcediaPending = true;
    const charmVm = buildDivingChargePromptViewModel({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: praetor.id,
      descentMode: "diving_charge",
      dropInches: 3.0,
      targetCode: "CH",
      isPerchedFlyDrop: true,
    });
    assert.equal(
      charmVm.charmIndicatorText,
      "✦ Charm of Acedia: Auto-Success (No Roll)"
    );
    assert.equal(charmVm.mods.charmOfAcediaActive, true);
    assert.equal(charmVm.mods.blackHeartAvailable, false);

    const charmOutcome = executeV1DivingCharge(
      store.getState(),
      v1_0Ruleset,
      praetor.id,
      {
        dropInches: 3.0,
        landingPos: { x: 18, y: 18 },
        landingZ: 0,
      },
      {
        useBlackHeart: true, // Should be ignored when Charm auto-succeeds
      }
    );
    assert.ok(charmOutcome);
    assert.equal(charmOutcome.passed, true);
    assert.equal(charmOutcome.consumesCharmOfAcedia, true);
    assert.equal(charmOutcome.extraMarkerDeductions, undefined);

    store.commitStuntOutcome(praetor.id, charmOutcome);
    assert.equal(store.getState().units[yokeDonor.id]!.markers.sin, 3);
    assert.equal(store.getState().activeActivation?.charmOfAcediaPending, false);
    assert.equal(
      store.getState().activeActivation?.divingChargeBonusPending,
      true
    );
  });
});
