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
  applyMatchAction,
  buildAffectedTargetInjuryPreviews,
  buildCombatPreviewContext,
  computeUnitThreatProfileSpec,
  evaluateUnitStuntModifiers,
  executeV1DivingCharge,
  extractUnitCombatActions,
  getProvingGroundBench,
  replayMatchActionLog,
  v1_0Ruleset,
  type MatchActionPacket,
  type SinDonorCandidate,
} from "../src/rulesets/v1_0";
import { shouldSuppressDuplicateActivationBarTaedium } from "../src/ui/activationBar";
import { buildDivingChargePromptViewModel } from "../src/ui/assistToast";
import {
  adjustManualSinDonorAllocation,
  adjustSinDonorWithAutoBump,
  canAutoBumpSinCost,
  clampManualSinAllocation,
  getTotalSinAllocated,
  isSinAllocationComplete,
  renderSinDonorChipsHtml,
  seedFrontlineSinAllocation,
  topUpDeltaSinAllocation,
} from "../src/ui/sinDonorChips";
import {
  rectIntersectsCircle,
  rectsOverlap,
  solveXcomHoverCardPosition,
  type ScreenAvoidCircle,
  type ScreenRect,
} from "../src/ui/xcomHoverCard";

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

  it("5. XcomHoverCard non-occlusion solver avoids target disc (including BLAST radius), attacker disc, and HUD rects across tight board layouts", () => {
    const stageBounds: ScreenRect = { left: 0, top: 0, right: 1440, bottom: 900 };
    const topBar: ScreenRect = { left: 0, top: 0, right: 1440, bottom: 44 };
    const leftDock: ScreenRect = { left: 0, top: 44, right: 290, bottom: 900 };
    const rightSidebar: ScreenRect = { left: 1140, top: 44, right: 1440, bottom: 900 };
    const bottomHud: ScreenRect = { left: 310, top: 760, right: 1120, bottom: 892 };
    const hudObstacles = [topBar, leftDock, rightSidebar, bottomHud];

    // Case A: Standard target with attacker directly to its right -> must not overlap target, attacker, or any HUD rect
    const targetA: ScreenAvoidCircle = { x: 640, y: 420, radius: 16 + 24 };
    const attackerA: ScreenAvoidCircle = { x: 760, y: 420, radius: 18 + 24 };
    const resA = solveXcomHoverCardPosition({
      cardWidth: 296,
      cardHeight: 196,
      stageBounds,
      target: targetA,
      attacker: attackerA,
      hudObstacles,
    });
    assert.equal(resA.overlapsTarget, false);
    assert.equal(resA.overlapsAttacker, false);
    assert.equal(resA.overlapsHud, false);
    assert.equal(rectIntersectsCircle(resA.rect, targetA), false);
    assert.equal(rectIntersectsCircle(resA.rect, attackerA), false);
    for (const obs of hudObstacles) {
      assert.equal(rectsOverlap(resA.rect, obs), false);
    }
    assert.ok(resA.rect.left >= leftDock.right);
    assert.ok(resA.rect.right <= rightSidebar.left);
    assert.ok(resA.rect.top >= topBar.bottom);

    // Case B: Large 3" BLAST disc (radius = 54 + 16 = 70px) near #bottom-center-hud with attacker to the left
    const targetB: ScreenAvoidCircle = { x: 700, y: 690, radius: 70 };
    const attackerB: ScreenAvoidCircle = { x: 520, y: 640, radius: 42 };
    const resB = solveXcomHoverCardPosition({
      cardWidth: 296,
      cardHeight: 196,
      stageBounds,
      target: targetB,
      attacker: attackerB,
      hudObstacles,
    });
    assert.equal(resB.overlapsTarget, false);
    assert.equal(resB.overlapsAttacker, false);
    assert.equal(resB.overlapsHud, false);
    assert.equal(rectIntersectsCircle(resB.rect, targetB), false);
    assert.equal(rectIntersectsCircle(resB.rect, attackerB), false);
    assert.equal(rectsOverlap(resB.rect, bottomHud), false);

    // Case C: Corner target near right sidebar & bottom HUD -> still avoids target, attacker, rightSidebar, bottomHud
    const targetC: ScreenAvoidCircle = { x: 1050, y: 710, radius: 40 };
    const attackerC: ScreenAvoidCircle = { x: 960, y: 660, radius: 40 };
    const resC = solveXcomHoverCardPosition({
      cardWidth: 296,
      cardHeight: 196,
      stageBounds,
      target: targetC,
      attacker: attackerC,
      hudObstacles,
    });
    assert.equal(resC.overlapsTarget, false);
    assert.equal(resC.overlapsAttacker, false);
    assert.equal(resC.overlapsHud, false);
    assert.equal(rectIntersectsCircle(resC.rect, targetC), false);
    assert.equal(rectIntersectsCircle(resC.rect, attackerC), false);
    assert.equal(rectsOverlap(resC.rect, bottomHud), false);
    assert.equal(rectsOverlap(resC.rect, rightSidebar), false);
  });

  it("6. sinDonorChips renders positive spent/available (1/3), strips duplicate cost labels, and unspends manually with ZERO auto-reassignment", () => {
    const donors: SinDonorCandidate[] = [
      {
        unitId: "u_pr",
        code: "PR",
        name: "Praetor",
        sinCount: 3,
        isSelf: false,
        nearestEnemyDist: 4.0,
      },
      {
        unitId: "u_sr",
        code: "SR",
        name: "Sorcerer",
        sinCount: 4,
        isSelf: true,
        nearestEnemyDist: 8.5,
      },
      {
        unitId: "u_yf2",
        code: "YF2",
        name: "Yoke Fiend",
        sinCount: 2,
        isSelf: false,
        nearestEnemyDist: 12.0,
      },
    ];

    // 1. Seed frontline-first for 2 Sin (PR takes 2/3)
    let alloc = seedFrontlineSinAllocation(donors, 2);
    assert.deepEqual(alloc, { u_pr: 2, u_sr: 0, u_yf2: 0 });
    assert.equal(isSinAllocationComplete(donors, 2, alloc), true);

    // 2. Render HTML: positive "2/3", "0/4", "0/2" (NEVER "-2/3" or "−2/3") and clean non-duplicate header
    const htmlFull = renderSinDonorChipsHtml({
      groupKey: "test-sin",
      donors,
      cost: 2,
      allocation: alloc,
      label: "Burning Inferno (2 Sin)",
    });
    assert.ok(htmlFull.includes("2/3"));
    assert.ok(htmlFull.includes("0/4"));
    assert.ok(htmlFull.includes("0/2"));
    assert.equal(htmlFull.includes("−2/3"), false);
    assert.equal(htmlFull.includes("-2/3"), false);
    assert.ok(
      htmlFull.includes("Burning Inferno • Allocated: 2 / 2 Sin • Pool: 9 Sin"),
      `Unexpected header HTML: ${htmlFull}`
    );
    assert.equal(htmlFull.includes("(2 Sin) (2 Sin)"), false);

    // 3. Manual unspend on PR (1-Sin cost): 1/3 -> 0/3 leaves 0/1 with ZERO auto-reassignment to SR or YF2!
    let singleAlloc = seedFrontlineSinAllocation(donors, 1);
    assert.deepEqual(singleAlloc, { u_pr: 1, u_sr: 0, u_yf2: 0 });
    singleAlloc = adjustManualSinDonorAllocation(donors, 1, singleAlloc, "u_pr");
    assert.deepEqual(singleAlloc, { u_pr: 0, u_sr: 0, u_yf2: 0 });
    assert.equal(getTotalSinAllocated(donors, singleAlloc), 0);
    assert.equal(isSinAllocationComplete(donors, 1, singleAlloc), false);

    const htmlShort = renderSinDonorChipsHtml({
      groupKey: "test-sin",
      donors,
      cost: 1,
      allocation: singleAlloc,
      label: "Black Heart",
      shortfallPrompt: "Select 1 Sin donor or turn off Black Heart",
    });
    assert.ok(htmlShort.includes("is-short"));
    assert.ok(htmlShort.includes("Allocated: 0 / 1 Sin • Pool: 9 Sin"));
    assert.ok(htmlShort.includes("Select 1 Sin donor or turn off Black Heart"));

    // 4. Click unallocated SR -> increments ONLY SR to 1/4, PR remains 0/3; further click on YF2 is capped at 0
    singleAlloc = adjustManualSinDonorAllocation(donors, 1, singleAlloc, "u_sr");
    assert.deepEqual(singleAlloc, { u_pr: 0, u_sr: 1, u_yf2: 0 });
    assert.equal(isSinAllocationComplete(donors, 1, singleAlloc), true);
    singleAlloc = adjustManualSinDonorAllocation(donors, 1, singleAlloc, "u_yf2", 1);
    assert.deepEqual(singleAlloc, { u_pr: 0, u_sr: 1, u_yf2: 0 });

    // 5. Tier raise (1 -> 3) tops up ONLY the +2 delta from frontline donor PR while preserving SR=1;
    //    tier lower (3 -> 1) trims excess cleanly backline-first (retaining frontline PR=1)
    const raised = topUpDeltaSinAllocation(donors, singleAlloc, 2, 3);
    assert.deepEqual(raised, { u_pr: 2, u_sr: 1, u_yf2: 0 });
    assert.equal(getTotalSinAllocated(donors, raised), 3);
    const lowered = clampManualSinAllocation(donors, 1, raised);
    assert.deepEqual(lowered, { u_pr: 1, u_sr: 0, u_yf2: 0 });
  });

  it("7. threatLoS pose-keyed cache has 0 misses across stagedMove ghost updates and non-pose stateRevision bumps while generating non-empty vector contours", () => {
    const store = new EngineStore(v1_0Ruleset);
    const bench = getProvingGroundBench("sloth_6c");
    assert.ok(bench);
    store.replaceMatchState(bench.buildState());

    const getProfile = (uid: string) =>
      computeUnitThreatProfileSpec(store.getState(), v1_0Ruleset, uid);

    const cache = new ThreatLoSCache();

    // 1. Initial All-Enemy vector contour build produces non-empty closed loops & perimeter label anchors
    const firstAll = cache.getAllEnemyThreatContours({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      viewerSide: "south",
      getThreatProfile: getProfile,
    });
    assert.equal(firstAll.fromCache, false);
    assert.ok(firstAll.contours.length > 0, "Expected at least one enemy threat contour");
    for (const c of firstAll.contours) {
      assert.ok(
        c.loops.length > 0 && c.loops[0].length >= 3,
        `Expected non-empty closed vector contour loop for [${c.unitCode}]`
      );
      assert.ok(c.labelAnchor, `Expected perimeter labelAnchor for [${c.unitCode}]`);
    }

    const southUnit = store.getState().rosters.south.profiles[0]!;
    const southSpec = getProfile(southUnit.id);
    assert.ok(southSpec);
    const firstSel = cache.getUnitThreatContour({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: southUnit.id,
      threatProfile: southSpec,
    });
    assert.equal(firstSel.fromCache, false);
    assert.ok(firstSel.contour && firstSel.contour.loops.length > 0);

    const buildsBefore = cache.unitContourBuilds;
    const revBefore = store.getStateRevision();

    // 2. Mutate store state heavily without moving any enemy poses or terrain:
    //    start activation, stage & move stagedMove ghosts, adjust markers, open/close combat targeting
    store.startUnitActivation({
      unitId: southUnit.id,
      moveAllowanceInches: southUnit.move,
      dashAllowanceInches: southUnit.move,
    });
    const suPos = store.getState().units[southUnit.id]!;
    const ghost1 = createStagedMoveGhost({
      store,
      unitId: southUnit.id,
      desiredPos: { x: suPos.x + 1.5, y: suPos.y + 1.0 },
    });
    assert.ok(ghost1);
    store.setStagedMove(ghost1);
    const ghost2 = createStagedMoveGhost({
      store,
      unitId: southUnit.id,
      desiredPos: { x: suPos.x + 2.5, y: suPos.y + 2.0 },
    });
    assert.ok(ghost2);
    store.setStagedMove(ghost2);
    store.adjustUnitMarker(southUnit.id, "sin", 1);
    store.setCombatTargeting({
      attackerId: southUnit.id,
      actionMode: "shoot",
      actionKey: "primary",
      menuGroup: "shoot",
      isOffHand: false,
      groundTargetMode: false,
      lockedTargetUnitId: null,
      lockedTargetPoint: null,
    });
    store.clearCombatTargeting();
    store.clearStagedMove();

    assert.ok(
      store.getStateRevision() > revBefore,
      "Expected non-pose store mutations to bump stateRevision"
    );

    // 3. Re-querying Threat contours & grids after stateRevision bumps must incur ZERO cache misses!
    const secondAll = cache.getAllEnemyThreatContours({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      viewerSide: "south",
      getThreatProfile: getProfile,
    });
    assert.equal(secondAll.fromCache, true);
    assert.equal(secondAll.builds, 0);
    assert.equal(secondAll.cacheHits, firstAll.contours.length);
    assert.equal(cache.unitContourBuilds, buildsBefore);

    const secondSel = cache.getUnitThreatContour({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      unitId: southUnit.id,
      threatProfile: southSpec,
    });
    assert.equal(secondSel.fromCache, true);
    assert.equal(cache.unitContourBuilds, buildsBefore);

    // 4. Moving ONE enemy's pose invalidates ONLY that single enemy's cached contour!
    const movedEnemyId = firstAll.contours[0].unitId;
    const movedEnemyState = store.getState().units[movedEnemyId]!;
    store.moveUnit(movedEnemyId, movedEnemyState.x + 1.0, movedEnemyState.y);

    const thirdAll = cache.getAllEnemyThreatContours({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      viewerSide: "south",
      getThreatProfile: getProfile,
    });
    assert.equal(thirdAll.fromCache, false);
    assert.equal(thirdAll.builds, 1);
    assert.equal(thirdAll.cacheHits, firstAll.contours.length - 1);
  });

  it("8. Pass C-3: donor '+' auto-bumps variable Sin Cost (1 -> 2 -> 3) while fixed costs stay capped, and perTargetModifiers resolves independent multi-target BLAST marker deductions + deterministic replay", () => {
    const donors: SinDonorCandidate[] = [
      { unitId: "u_pr", code: "PR", name: "Praetor", sinCount: 3, isSelf: false, nearestEnemyDist: 4.0 },
      { unitId: "u_sr", code: "SR", name: "Sorcerer", sinCount: 4, isSelf: true, nearestEnemyDist: 8.5 },
      { unitId: "u_yf2", code: "YF2", name: "Yoke Fiend", sinCount: 2, isSelf: false, nearestEnemyDist: 12.0 },
    ];

    // A. Variable-cost Burning Inferno (1..3 Sin): '+' enabled at 1/1 and auto-bumps 1 -> 2 -> 3 allocating directly from clicked donor
    let alloc = seedFrontlineSinAllocation(donors, 1);
    assert.deepEqual(alloc, { u_pr: 1, u_sr: 0, u_yf2: 0 });
    assert.equal(canAutoBumpSinCost(donors, 1, alloc, { maxSinCost: 3, sinCostStep: 1 }), true);

    const varHtml1 = renderSinDonorChipsHtml({
      groupKey: "bi-var",
      donors,
      cost: 1,
      maxSinCost: 3,
      sinCostStep: 1,
      allocation: alloc,
      label: "Burning Inferno (1 Sin)",
    });
    assert.ok(varHtml1.includes('data-sin-nudge-uid="u_sr" data-sin-nudge-dir="1"  title='), "SR '+' must be enabled for variable cost auto-bump");

    // Click '+' on SR when 1/1 is already allocated -> bumps 1 -> 2 and allocates new Sin from SR
    const step1 = adjustSinDonorWithAutoBump(donors, 1, alloc, "u_sr", 1, {
      maxSinCost: 3,
      sinCostStep: 1,
    });
    assert.equal(step1.bumped, true);
    assert.equal(step1.requiredCost, 2);
    assert.deepEqual(step1.allocation, { u_pr: 1, u_sr: 1, u_yf2: 0 });

    // Click '+' on YF2 when 2/2 is allocated -> bumps 2 -> 3 and allocates new Sin from YF2
    const step2 = adjustSinDonorWithAutoBump(donors, step1.requiredCost, step1.allocation, "u_yf2", 1, {
      maxSinCost: 3,
      sinCostStep: 1,
    });
    assert.equal(step2.bumped, true);
    assert.equal(step2.requiredCost, 3);
    assert.deepEqual(step2.allocation, { u_pr: 1, u_sr: 1, u_yf2: 1 });

    // At maxSinCost (3/3), further '+' is a no-op
    assert.equal(canAutoBumpSinCost(donors, 3, step2.allocation, { maxSinCost: 3, sinCostStep: 1 }), false);
    const stepAtMax = adjustSinDonorWithAutoBump(donors, 3, step2.allocation, "u_pr", 1, {
      maxSinCost: 3,
      sinCostStep: 1,
    });
    assert.equal(stepAtMax.bumped, false);
    assert.equal(stepAtMax.requiredCost, 3);
    assert.deepEqual(stepAtMax.allocation, { u_pr: 1, u_sr: 1, u_yf2: 1 });

    // Manual '-' at 3/3 decrements ONLY clicked donor without lowering requiredCost or auto-reassigning
    const unspent = adjustSinDonorWithAutoBump(donors, 3, step2.allocation, "u_sr", -1, {
      maxSinCost: 3,
      sinCostStep: 1,
    });
    assert.equal(unspent.bumped, false);
    assert.equal(unspent.requiredCost, 3);
    assert.deepEqual(unspent.allocation, { u_pr: 1, u_sr: 0, u_yf2: 1 });

    // Fixed 1-Sin Black Heart stays strictly capped at 1 (no auto-bump)
    const fixedRes = adjustSinDonorWithAutoBump(donors, 1, alloc, "u_sr", 1);
    assert.equal(fixedRes.bumped, false);
    assert.equal(fixedRes.requiredCost, 1);
    assert.deepEqual(fixedRes.allocation, { u_pr: 1, u_sr: 0, u_yf2: 0 });
    const fixedHtml = renderSinDonorChipsHtml({
      groupKey: "bh-fixed",
      donors,
      cost: 1,
      allocation: alloc,
      label: "Black Heart",
    });
    assert.ok(fixedHtml.includes('data-sin-nudge-uid="u_sr" data-sin-nudge-dir="1" disabled'), "Fixed 1-Sin Black Heart '+' must be disabled at 1/1");

    // Pool ceiling guard: 2 total Sin in pool cannot auto-bump from 2 -> 3
    const smallPool: SinDonorCandidate[] = [
      { unitId: "u_pr", code: "PR", name: "Praetor", sinCount: 2, isSelf: false, nearestEnemyDist: 4.0 },
    ];
    assert.equal(canAutoBumpSinCost(smallPool, 1, { u_pr: 1 }, { maxSinCost: 3, sinCostStep: 1 }), true);
    assert.equal(canAutoBumpSinCost(smallPool, 2, { u_pr: 2 }, { maxSinCost: 3, sinCostStep: 1 }), false);

    // B. Multi-target BLAST 3" (`Burning Inferno`) per-victim preview ordering + independent `applyMatchAction` deductions + deterministic replay
    const bench = getProvingGroundBench("sloth_6c");
    assert.ok(bench);
    const baseState = bench.buildState();
    // Clear terrain so line-of-sight and blast footprint are unobstructed
    baseState.terrain = [];
    const sr = baseState.rosters.south.profiles.find((p) => p.code === "SR")!;
    const friendly = baseState.rosters.south.profiles.find((p) => p.code === "YF2") ??
      baseState.rosters.south.profiles.find((p) => p.id !== sr.id)!;
    const victimA = baseState.rosters.north.profiles.find((p) => p.code === "HT4")!;
    const victimB = baseState.rosters.north.profiles.find((p) => p.code === "DC")!;
    assert.ok(sr && friendly && victimA && victimB, "Expected SR, YF2, HT4, and DC in sloth_6c");

    // Park SR with plenty of Sin, place victimA (primary), victimB (1.8" away), and friendly (2.2" away) inside BLAST 3"
    baseState.units[sr.id] = { x: 18, y: 10, z: 0, rot: 0, markers: { sin: 6 }, flags: [] };
    baseState.units[victimA.id] = { x: 18, y: 20, z: 0, rot: 180, markers: { blood: 3, blessing: 1 }, flags: [] };
    baseState.units[victimB.id] = { x: 19.8, y: 20, z: 0, rot: 180, markers: { blood: 2, blessing: 1 }, flags: [] };
    baseState.units[friendly.id] = { x: 15.8, y: 20, z: 0, rot: 0, markers: { blood: 1 }, flags: [] };
    // Move all other units far away so only victimA, victimB, and friendly are inside BLAST 3"
    for (const side of ["south", "north"] as const) {
      for (const p of baseState.rosters[side].profiles) {
        if ([sr.id, victimA.id, victimB.id, friendly.id].includes(p.id)) continue;
        if (baseState.units[p.id]) {
          baseState.units[p.id].x = side === "south" ? 2 : 34;
          baseState.units[p.id].y = side === "south" ? 2 : 34;
        }
      }
    }
    // Give SR high ranged skill via manualActionDiceMod in test so Burning Inferno hits cleanly (no scatter)
    const actions = extractUnitCombatActions(baseState, v1_0Ruleset, sr.id, { ignoreActivationLocks: true });
    const bi3 = actions.find((a) => a.actionKey === "spell:up_goetic_burninginferno:3");
    assert.ok(bi3, "Expected Burning Inferno 3-Sin action on Sorcerer [SR]");

    const preview = buildCombatPreviewContext({
      state: baseState,
      ruleset: v1_0Ruleset,
      attackerId: sr.id,
      action: bi3,
      targetUnitId: victimA.id,
    });
    assert.ok(preview && preview.legality.legal);

    const rowsBase = buildAffectedTargetInjuryPreviews({
      state: baseState,
      ruleset: v1_0Ruleset,
      preview,
    });
    assert.equal(rowsBase.length, 3, "Expected 2 enemies + 1 friendly inside BLAST 3\"");
    assert.equal(rowsBase[0].unitId, victimA.id, "Primary enemy must be ordered first");
    assert.equal(rowsBase[1].unitId, victimB.id, "Secondary enemy must be ordered second");
    assert.equal(rowsBase[2].unitId, friendly.id, "Caught friendly must be ordered last");
    assert.equal(rowsBase[2].isFriendlyToAttacker, true);

    // Spending 2 Blood on Victim A raises Victim A's kill/down odds while leaving Victim B's odds unchanged
    const rowsBoostedA = buildAffectedTargetInjuryPreviews({
      state: baseState,
      ruleset: v1_0Ruleset,
      preview,
      perTargetModifiers: {
        [victimA.id]: { spendTargetBlood: 2 },
        [victimB.id]: { spendTargetBlood: 0, spendTargetBlessings: 1 },
      },
    });
    assert.ok(
      rowsBoostedA[0].conditionalInjuryOdds.outOfActionProb >
        rowsBase[0].conditionalInjuryOdds.outOfActionProb,
      "Spending 2 Blood on Victim A must increase Victim A conditional Kill %"
    );
    assert.ok(
      rowsBoostedA[1].conditionalInjuryOdds.outOfActionProb <
        rowsBase[1].conditionalInjuryOdds.outOfActionProb,
      "Spending 1 Blessing on Victim B must decrease Victim B conditional Kill %"
    );

    // Now resolve via applyMatchAction with JSON-serializable perTargetModifiers (2 Blood on A, 1 Blood + 1 Bless on B, 0 on friendly)
    const startPkt: MatchActionPacket = { type: "start_activation", side: "south", unitId: sr.id };
    const started = applyMatchAction(baseState, startPkt, v1_0Ruleset);
    assert.equal(started.ok, true);

    const atkPkt: MatchActionPacket = {
      type: "declare_attack",
      side: "south",
      unitId: sr.id,
      actionKey: "spell:up_goetic_burninginferno:3",
      targetUnitId: victimA.id,
      toggles: {
        manualActionDiceMod: 6, // ensures direct hit so both A and B are inside BLAST 3"
      },
      perTargetModifiers: {
        [victimA.id]: { spendTargetBlood: 2, manualFlatInjuryMod: 1 },
        [victimB.id]: { spendTargetBlood: 1, spendTargetBlessings: 1, manualInjuryDiceMod: -1 },
      },
    };
    const resolved = applyMatchAction(started.state, atkPkt, v1_0Ruleset);
    assert.equal(resolved.ok, true, resolved.ok ? "" : resolved.reason);

    const log = resolved.state.combatLog?.[0];
    assert.ok(log, "Expected combatLog entry");
    const logA = log.targets.find((t) => t.unitId === victimA.id);
    const logB = log.targets.find((t) => t.unitId === victimB.id);
    const logF = log.targets.find((t) => t.unitId === friendly.id);
    assert.ok(logA && logB && logF, "Expected all 3 blast targets in combat log");
    assert.equal(logA.bloodSpent, 2, "Victim A must spend exactly 2 Blood");
    assert.equal(logA.blessingSpent ?? 0, 0, "Victim A must spend 0 Blessing");
    assert.equal(logB.bloodSpent, 1, "Victim B must spend exactly 1 Blood");
    assert.equal(logB.blessingSpent, 1, "Victim B must spend exactly 1 Blessing");
    assert.equal(logF.bloodSpent ?? 0, 0, "Friendly splash target without perTargetModifiers must spend 0 Blood");
    assert.equal(
      resolved.state.units[victimA.id]!.markers.blessing ?? 0,
      1,
      "Victim A blessing untouched"
    );
    assert.equal(
      resolved.state.units[victimB.id]!.markers.blessing ?? 0,
      0,
      "Victim B blessing deducted (1 -> 0)"
    );

    // Deterministic replay via replayMatchActionLog produces identical post-combat unit markers/flags
    const replayed = replayMatchActionLog(
      baseState,
      resolved.state.actionLog as MatchActionPacket[],
      v1_0Ruleset
    );
    assert.deepEqual(replayed.units, resolved.state.units, "replayMatchActionLog must reproduce exact per-target marker deductions");
    assert.equal(replayed.rngCursor, resolved.state.rngCursor);

    // C. Legacy single-target packet WITHOUT perTargetModifiers still resolves identically!
    const legacyStarted = applyMatchAction(baseState, startPkt, v1_0Ruleset);
    assert.equal(legacyStarted.ok, true);
    const legacyPkt: MatchActionPacket = {
      type: "declare_attack",
      side: "south",
      unitId: sr.id,
      actionKey: "spell:up_goetic_burninginferno:1",
      targetUnitId: victimA.id,
      toggles: {
        manualActionDiceMod: 6,
        extraBloodDiceSpent: 2,
        targetBlessingSpent: 1,
      },
    };
    const legacyRes = applyMatchAction(legacyStarted.state, legacyPkt, v1_0Ruleset);
    assert.equal(legacyRes.ok, true, legacyRes.ok ? "" : legacyRes.reason);
    const legacyLogA = legacyRes.state.combatLog?.[0]?.targets.find((t) => t.unitId === victimA.id);
    assert.ok(legacyLogA);
    assert.equal(legacyLogA.bloodSpent, 2, "Legacy single-target extraBloodDiceSpent must still spend 2 Blood");
    assert.equal(legacyLogA.blessingSpent, 1, "Legacy single-target targetBlessingSpent must still spend 1 Blessing");
    assert.equal(legacyRes.state.units[victimA.id]!.markers.blessing ?? 0, 0);
  });
});
