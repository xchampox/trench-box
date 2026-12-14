import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computePolygonUnionBoundaries,
  distance2D,
  extractUnifiedTerrainOutlinePolygons,
  isBaseOnOrInUnifiedTerrain,
  pointInPolygon,
} from "../src/engine/geometry";
import { buildScenarioCanvasOverlaySpec } from "../src/engine/matchLoop";
import {
  canConfirmStagedMove,
  commitStagedMoveAction,
  createStagedMoveGhost,
  evaluateStagedMoveGhost,
  shouldUseStagedGhostMovement,
  syncStagedMoveWithActivation,
} from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Point2D,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  buildUnitSpatialOverlaySpec,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeMoveLoSSightlines,
  computeTwoStageMoveLoSSightlines,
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

function makeProfile(
  overrides: Partial<UnitProfile> & {
    id: string;
    code: string;
    name: string;
    side: "south" | "north";
  }
): UnitProfile {
  return {
    unitType: overrides.name,
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
    ...overrides,
  };
}

function makeActiveMatchStore(opts?: {
  phase?: "deployment" | "activation";
  southController?: "human" | "ai";
  northController?: "human" | "ai";
  terrain?: TerrainPiece[];
  southProfiles?: UnitProfile[];
  northProfiles?: UnitProfile[];
  unitCoords?: Record<string, { x: number; y: number; z?: number; rot?: number; flags?: string[] }>;
}): EngineStore {
  const store = new EngineStore(v1_0Ruleset);
  const blank = createBlankMatchState(v1_0Ruleset, { width: 48, height: 48 });
  const southProfiles = opts?.southProfiles ?? [
    makeProfile({
      id: "u_south_1",
      code: "S1",
      name: "Trooper",
      side: "south",
      move: 6,
      loadout: {
        equipment: [{ id: "eq_boltactionrifle", name: "Bolt Action Rifle" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    }),
  ];
  const northProfiles = opts?.northProfiles ?? [
    makeProfile({
      id: "u_north_1",
      code: "N1",
      name: "Enemy Trooper",
      side: "north",
      move: 6,
    }),
  ];

  const units: MatchState["units"] = {};
  for (const p of [...southProfiles, ...northProfiles]) {
    const pos = opts?.unitCoords?.[p.id] ?? {
      x: p.side === "south" ? 10 : 30,
      y: 10,
      z: 0,
      rot: 0,
    };
    units[p.id] = {
      x: pos.x,
      y: pos.y,
      z: pos.z ?? 0,
      rot: pos.rot ?? 0,
      markers: {},
      flags: pos.flags ? [...pos.flags] : [],
    };
  }

  const nextState: MatchState = {
    ...blank,
    activeSide: "south",
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 101,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: {
        south: opts?.southController ?? "human",
        north: opts?.northController ?? "human",
      },
    },
    scenarioState: {
      phase: opts?.phase ?? "activation",
      startingMoraleCount: {
        south: southProfiles.length,
        north: northProfiles.length,
      },
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    },
    terrain: opts?.terrain ?? [],
    rosters: {
      south: { name: "South Force", profiles: southProfiles },
      north: { name: "North Force", profiles: northProfiles },
    },
    units,
  };

  store.applyMatchStateMutation((draft) => {
    Object.assign(draft, nextState);
  });
  return store;
}

describe("M3 Pass 6C-2 — Park-and-Confirm Staged Ghost Movement, Two-Stage Move LoS & Polygon-True Objective Outlines", () => {
  it("preserves Blank Sandbox boot (0 units, 0 terrain, matchConfig == null) and defaults Move LoS (L) to ON", () => {
    const store = new EngineStore(v1_0Ruleset);
    const st = store.getState();
    assert.equal(Object.keys(st.units).length, 0);
    assert.equal(st.terrain.length, 0);
    assert.equal(st.matchConfig ?? null, null);
    assert.equal(store.getShowMoveLoS(), true);
    assert.equal(store.toggleShowMoveLoS(), false);
    assert.equal(store.getShowMoveLoS(), false);
    store.setShowMoveLoS(true);
    assert.equal(store.getShowMoveLoS(), true);
  });

  describe("Deliverable 1: Park-and-Confirm Staged Ghost Movement", () => {
    it("enables staged ghost mode strictly during Human Match Activation (and Fireteam partner) while keeping Sandbox, Deployment, and Override on instant drop", () => {
      // 1. Blank Sandbox (matchConfig == null) -> instant drop
      const sandboxStore = new EngineStore(v1_0Ruleset);
      const sbId = sandboxStore.spawnUnit({
        side: "south",
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.5,
        x: 10,
        y: 10,
      });
      sandboxStore.startUnitActivation({
        unitId: sbId,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: sbId,
          state: sandboxStore.getState(),
          refereeOverride: false,
          forcedMoveActive: false,
        }),
        false
      );

      // 2. Match Deployment phase -> instant drop
      const deployStore = makeActiveMatchStore({ phase: "deployment" });
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: "u_south_1",
          state: deployStore.getState(),
          refereeOverride: false,
          forcedMoveActive: false,
        }),
        false
      );

      // 3. Human Match Activation (active unit + Fireteam partner) -> staged ghost ON
      const partner = makeProfile({
        id: "u_south_2",
        code: "S2",
        name: "Partner",
        side: "south",
        move: 6,
        keywords: ["FIRETEAM"],
      });
      const lead = makeProfile({
        id: "u_south_1",
        code: "S1",
        name: "Lead",
        side: "south",
        move: 6,
        keywords: ["FIRETEAM"],
      });
      const matchStore = makeActiveMatchStore({
        phase: "activation",
        southProfiles: [lead, partner],
        unitCoords: {
          u_south_1: { x: 10, y: 10 },
          u_south_2: { x: 14, y: 10 },
          u_north_1: { x: 38, y: 38 },
        },
      });
      matchStore.startUnitActivation({
        unitId: "u_south_1",
        fireteamPartnerId: "u_south_2",
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
        partnerMoveAllowanceInches: 6,
        partnerDashAllowanceInches: 6,
      });
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: "u_south_1",
          state: matchStore.getState(),
          refereeOverride: false,
          forcedMoveActive: false,
        }),
        true
      );
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: "u_south_2",
          state: matchStore.getState(),
          refereeOverride: false,
          forcedMoveActive: false,
        }),
        true
      );

      // 4. Referee Override ON or Forced Move ON -> instant drop
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: "u_south_1",
          state: matchStore.getState(),
          refereeOverride: true,
          forcedMoveActive: false,
        }),
        false
      );
      assert.equal(
        shouldUseStagedGhostMovement({
          unitId: "u_south_1",
          state: matchStore.getState(),
          refereeOverride: false,
          forcedMoveActive: true,
        }),
        false
      );
    });

    it("parks at 9.5\" with 6.0\" Move without mutating state or rolling Dash, cancels cleanly on Esc, commits strictly 6.0\" on confirm while retaining the 9.5\" tail for post-Dash 1-click confirm", () => {
      const store = makeActiveMatchStore({
        phase: "activation",
        unitCoords: {
          u_south_1: { x: 10, y: 10 },
          u_north_1: { x: 40, y: 40 },
        },
      });
      store.startUnitActivation({
        unitId: "u_south_1",
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });

      const getOverlay = (uid: string) =>
        buildUnitSpatialOverlaySpec(
          store.getState(),
          v1_0Ruleset,
          uid,
          store.getForcedMoveConfig()
        );

      const undoBeforePark = store.getUndoCount();

      // Park ghost at 9.5" (x = 19.5 from x = 10.0)
      const parked = createStagedMoveGhost({
        store,
        unitId: "u_south_1",
        desiredPos: { x: 19.5, y: 10 },
        overlaySpec: getOverlay("u_south_1"),
      });
      assert.ok(parked, "Should create staged ghost");
      store.setStagedMove(parked);

      // Zero state mutation & zero Dash roll while parked!
      assert.equal(store.getState().units.u_south_1.x, 10);
      assert.equal(store.getState().units.u_south_1.y, 10);
      assert.equal(store.getState().activeActivation?.moveUsedInches, 0);
      assert.equal(store.getState().activeActivation?.movementSlot, null);
      assert.equal(store.getState().activeActivation?.dashAttempted, false);
      assert.equal(store.getUndoCount(), undoBeforePark);

      // Evaluated Move Stop is strictly clamped to <= 6.0" while Scout Ghost sits at 9.5"
      const evalParked = evaluateStagedMoveGhost({ store, staged: parked });
      assert.ok(evalParked);
      assert.equal(evalParked.isClamped, true);
      assert.ok(
        evalParked.clampedEffectiveDist <= 6.0 + 1e-4,
        `Move Stop must be clamped <= 6.0", got ${evalParked.clampedEffectiveDist}`
      );
      assert.ok(
        Math.abs(evalParked.landingPos.x - 16.0) <= 0.05,
        `Move Stop X should be ~16.0, got ${evalParked.landingPos.x}`
      );
      assert.ok(
        Math.abs(evalParked.effectiveMoveDist - 9.5) <= 0.05,
        `Scout distance should be ~9.5", got ${evalParked.effectiveMoveDist}`
      );

      // Esc cancel clears parked ghost cleanly with ZERO state mutation
      assert.equal(store.clearStagedMove(), true);
      assert.equal(store.getStagedMove(), null);
      assert.equal(store.getState().units.u_south_1.x, 10);
      assert.equal(store.getState().activeActivation?.moveUsedInches, 0);
      assert.equal(store.getUndoCount(), undoBeforePark);

      // Re-park at 9.5" and Confirm Move (Space / Click / ActivationBar button)
      store.setStagedMove(parked);
      assert.equal(canConfirmStagedMove(store), true);
      const firstCommit = commitStagedMoveAction({
        store,
        getOverlaySpec: getOverlay,
      });

      assert.equal(firstCommit.ok, true);
      assert.equal(firstCommit.committed, true);
      assert.ok(
        Math.abs(store.getState().units.u_south_1.x - 16.0) <= 0.05,
        `Unit must stop at 6.0" Move Stop (x=16.0), got ${store.getState().units.u_south_1.x}`
      );
      assert.ok(
        Math.abs((store.getState().activeActivation?.moveUsedInches ?? 0) - 6.0) <= 0.05
      );
      // NEVER auto-rolls Dash (Risky)!
      assert.equal(store.getState().activeActivation?.dashAttempted, false);
      assert.equal(store.getState().activeActivation?.dashPassed, false);
      assert.equal(store.getUndoCount(), undoBeforePark + 1);

      // Remaining 3.5" tail to (19.5, 10) is retained awaiting Dash (Risky) unlock
      const tail = store.getStagedMove();
      assert.ok(tail, "Should retain remaining 9.5\" tail target after clamped Move confirm");
      assert.equal(tail.awaitingDashUnlock, true);
      assert.ok(Math.abs(tail.startPos.x - 16.0) <= 0.05);
      assert.ok(Math.abs(tail.desiredPos.x - 19.5) <= 0.05);
      assert.equal(canConfirmStagedMove(store), false);

      // Attempting to confirm again before rolling Dash refuses cleanly without auto-rolling Dash
      const blockedSecond = commitStagedMoveAction({
        store,
        getOverlaySpec: getOverlay,
      });
      assert.equal(blockedSecond.committed, false);
      assert.equal(store.getState().activeActivation?.dashAttempted, false);

      // Player rolls Dash (Risky) and PASSES -> tail immediately unlocks for 1-click confirm!
      store.updateActiveActivation({
        dashAttempted: true,
        dashPassed: true,
        dashFailedEndPending: false,
        dashAllowanceInches: 6.0,
        activeDragMode: "dash",
      });
      const unlocked = syncStagedMoveWithActivation({
        store,
        staged: store.getStagedMove()!,
        overlaySpec: getOverlay("u_south_1"),
      });
      assert.ok(unlocked);
      assert.equal(unlocked.awaitingDashUnlock, false);
      assert.equal(unlocked.dragMode, "dash");
      assert.equal(unlocked.maxMoveInches, 6.0);
      store.setStagedMove(unlocked);
      assert.equal(canConfirmStagedMove(store), true);

      // 1-click confirm completes the remaining 3.5" Dash straight to (19.5, 10)
      const secondCommit = commitStagedMoveAction({
        store,
        getOverlaySpec: getOverlay,
      });
      assert.equal(secondCommit.ok, true);
      assert.equal(secondCommit.committed, true);
      assert.ok(Math.abs(store.getState().units.u_south_1.x - 19.5) <= 0.05);
      assert.ok(
        Math.abs((store.getState().activeActivation?.dashUsedInches ?? 0) - 3.5) <= 0.05
      );
      assert.equal(store.getStagedMove(), null);
    });

    it("supports Dash-First while a ghost is parked: unlocks Dash budget on Pass and clears parked ghost safely on Fail", () => {
      const store = makeActiveMatchStore({
        phase: "activation",
        unitCoords: {
          u_south_1: { x: 10, y: 10 },
          u_north_1: { x: 40, y: 40 },
        },
      });
      store.startUnitActivation({
        unitId: "u_south_1",
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const getOverlay = (uid: string) =>
        buildUnitSpatialOverlaySpec(
          store.getState(),
          v1_0Ruleset,
          uid,
          store.getForcedMoveConfig()
        );

      const parked = createStagedMoveGhost({
        store,
        unitId: "u_south_1",
        desiredPos: { x: 15.0, y: 10 },
        overlaySpec: getOverlay("u_south_1"),
      })!;
      store.setStagedMove(parked);

      // Case A: Dash-First PASSES at unit's safe starting position (10, 10)
      store.updateActiveActivation({
        dashAttempted: true,
        dashPassed: true,
        dashFailedEndPending: false,
        dashAllowanceInches: 6.0,
        activeDragMode: "dash",
      });
      const syncedPass = syncStagedMoveWithActivation({
        store,
        staged: store.getStagedMove()!,
        overlaySpec: getOverlay("u_south_1"),
      });
      assert.ok(syncedPass);
      assert.equal(syncedPass.dragMode, "dash");
      assert.equal(syncedPass.maxMoveInches, 6.0);
      assert.equal(store.getState().units.u_south_1.x, 10);

      // Case B: Dash-First FAILS -> parked ghost clears automatically and unit never left safe position
      store.undo(); // revert Dash pass
      store.setStagedMove(parked);
      store.updateActiveActivation({
        dashAttempted: true,
        dashPassed: false,
        dashFailedEndPending: true,
        activeDragMode: "idle",
      });
      assert.equal(store.getStagedMove(), null);
      assert.equal(store.getState().units.u_south_1.x, 10);
    });
  });

  describe("Deliverable 2: Live Two-Stage Ranged Sightlines (Move LoS)", () => {
    it("casts Stage 1 from Move Stop (<= 6\") and hands Stage 2 off to Scout Ghost (> 6\"), filtering blocked/out-of-range enemies and distinguishing Short Range / Ignore Long Range / Long Range + Cover + Elevated", () => {
      // Sight-blocking wall at x in [12, 17], y in [13, 15], height 5"
      // Low Cover wall hugging enemy N_COVER at x=22, y=18.5..19.5 (blockingZ=1.0")
      // Elevated +3" roof platform at x in [17, 21], y in [8, 12]
      const terrain: TerrainPiece[] = [
        {
          id: "t_blocker",
          label: "Tall Blocker Wall",
          presetId: "blocker",
          floorZ: 5,
          blockingZ: 5,
          tags: ["blocking", "impassable", "wall"],
          locked: true,
          points: makeRectPoly(10, 13, 6.8, 2),
        },
        {
          id: "t_cover_wall",
          label: "Low Sandbag Wall",
          presetId: "low_wall",
          floorZ: 0,
          blockingZ: 1.0,
          tags: ["cover", "blocking"],
          locked: true,
          points: makeRectPoly(23.5, 23.6, 4.0, 0.5),
        },
        {
          id: "t_roof",
          label: "Elevated +3\" Deck",
          presetId: "ruin",
          floorZ: 3.0,
          blockingZ: 3.0,
          tags: ["elevated", "climbable", "cover"],
          locked: true,
          points: makeRectPoly(17.5, 8.5, 3.5, 3.5),
        },
      ];

      const rifleman = makeProfile({
        id: "u_rifle",
        code: "RF",
        name: "Rifleman",
        side: "south",
        move: 6,
        stats: { rangedDice: 0, meleeDice: 0, armour: 0 },
        loadout: {
          equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }], // 24" range (Short <=12", Long >12")
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const ophidian = makeProfile({
        id: "u_ophid",
        code: "OP",
        name: "Ophidian Sniper",
        side: "south",
        move: 6,
        stats: { rangedDice: 1, meleeDice: 0, armour: 0 },
        loadout: {
          equipment: [{ id: "eq_ophidianrifle", name: "Ophidian Rifle" }], // 30", ignores/inverts Long Range & Cover
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const meleeOnly = makeProfile({
        id: "u_melee",
        code: "ML",
        name: "Club Trooper",
        side: "south",
        move: 6,
        loadout: {
          equipment: [{ id: "eq_trenchclub", name: "Trench Club" }],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const caster = makeProfile({
        id: "u_caster",
        code: "CS",
        name: "Sorcerer",
        side: "south",
        move: 6,
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_goetic_pride_lightofsamael", name: "Light of Samael" }],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });

      const enemyShort = makeProfile({
        id: "e_short",
        code: "E1",
        name: "Short Open Enemy",
        side: "north",
      });
      const enemyCoverLong = makeProfile({
        id: "e_cover",
        code: "E2",
        name: "Cover Enemy",
        side: "north",
      });
      const enemyHiddenBehindWall = makeProfile({
        id: "e_hidden",
        code: "E3",
        name: "Behind Wall Enemy",
        side: "north",
      });
      const enemyOutOfRange = makeProfile({
        id: "e_far",
        code: "E4",
        name: "Out of Range Enemy",
        side: "north",
      });
      const enemyOoA = makeProfile({
        id: "e_ooa",
        code: "E5",
        name: "OoA Enemy",
        side: "north",
      });

      const store = makeActiveMatchStore({
        terrain,
        southProfiles: [rifleman, ophidian, meleeOnly, caster],
        northProfiles: [
          enemyShort,
          enemyCoverLong,
          enemyHiddenBehindWall,
          enemyOutOfRange,
          enemyOoA,
        ],
        unitCoords: {
          u_rifle: { x: 10, y: 10, z: 0 },
          u_ophid: { x: 10, y: 6, z: 0 },
          u_melee: { x: 8, y: 10, z: 0 },
          u_caster: { x: 8, y: 8, z: 0 },
          // Clear & Short Range from x=16,y=10 (open lane south of t_roof, dist ~6.5")
          e_short: { x: 19, y: 4, z: 0 },
          // Long Range (~16") & hugging north side of low cover wall (wall x=23.5..27.5, y=23.6..24.1)
          e_cover: { x: 25.5, y: 24.8, z: 0 },
          // Blocked by t_blocker from x=16,y=10 (wall spans x=10..16.8, y=13..15), visible around east corner from Scout Ghost at x=20,y=10,z=3!
          e_hidden: { x: 15.5, y: 22, z: 0 },
          // Out of 24" Bolt-Action Rifle range from x=16,y=10 (dist ~25.5") yet inside 30" Ophidian Rifle Long Range from x=16,y=6 (dist ~24.8")
          e_far: { x: 42, y: 4, z: 0 },
          // OoA model right next door -> must be excluded
          e_ooa: { x: 15, y: 4, z: 0, flags: ["ooa"] },
        },
      });
      const st = store.getState();

      // 1. Melee-only model returns null (zero clutter)
      assert.equal(
        computeMoveLoSSightlines({
          state: st,
          ruleset: v1_0Ruleset,
          unitId: "u_melee",
          originPos: { x: 14, y: 10, z: 0, rot: 0 },
          originStage: "move",
        }),
        null
      );

      // 2. Ranged Goetic Spell caster (Light of Samael 24") is eligible!
      const casterLoS = computeMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_caster",
        originPos: { x: 16, y: 10, z: 0, rot: 0 },
        originStage: "move",
      });
      assert.ok(casterLoS);
      assert.equal(casterLoS.maxWeaponRangeInches, 24);
      assert.ok(casterLoS.targets.some((t) => t.targetUnitId === "e_short"));

      // 3. Stage 1 (distance = 6.0" <= 6.0" Move budget): casts from legal Move Stop (16, 10, z=0)
      const stage1 = computeTwoStageMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_rifle",
        landingPos: { x: 16, y: 10 },
        landingZ: 0,
        scoutPos: { x: 16, y: 10 },
        scoutZ: 0,
        rot: 0,
        effectiveMoveDist: 6.0,
        currentLegalMoveBudget: 6.0,
        combinedMoveDashBudget: 12.0,
      });
      assert.ok(stage1);
      assert.equal(stage1.originStage, "move");
      assert.equal(stage1.originPos.x, 16);
      assert.equal(stage1.originPos.z, 0);

      // Short-range open enemy -> solid line, no cover, no elevated
      const tShort = stage1.targets.find((t) => t.targetUnitId === "e_short");
      assert.ok(tShort, "Should see Short Range open enemy");
      assert.equal(tShort.isSolidLine, true);
      assert.equal(tShort.isLongRange, false);
      assert.equal(tShort.hasCover, false);
      assert.equal(tShort.hasElevatedBonus, false);

      // Long-range enemy behind low wall -> dashed line + Cover (-1D penalty)
      const tCover = stage1.targets.find((t) => t.targetUnitId === "e_cover");
      assert.ok(tCover, "Should see Long Range enemy behind low cover wall");
      assert.equal(tCover.isLongRange, true);
      assert.equal(tCover.isSolidLine, false);
      assert.equal(tCover.hasCover, true);
      assert.equal(tCover.coverEffect, "penalty");

      // Blocked, Out-of-Range, and OoA enemies strictly filtered out!
      assert.equal(
        stage1.targets.some((t) => t.targetUnitId === "e_hidden"),
        false,
        "Blocked enemy behind tall wall must NOT have a sightline from Move Stop"
      );
      assert.equal(
        stage1.targets.some((t) => t.targetUnitId === "e_far"),
        false,
        "Out-of-range enemy must NOT have a sightline"
      );
      assert.equal(
        stage1.targets.some((t) => t.targetUnitId === "e_ooa"),
        false,
        "OoA enemy must NOT have a sightline"
      );

      // 4. Stage 2 (distance = 10.0" > 6.0", <= 12.0" Move+Dash): hands off to Scout Ghost on +3" roof (20, 10, z=3)!
      const stage2 = computeTwoStageMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_rifle",
        landingPos: { x: 16, y: 10 },
        landingZ: 0,
        scoutPos: { x: 20, y: 10 },
        scoutZ: 3.0,
        rot: 0,
        effectiveMoveDist: 10.0,
        currentLegalMoveBudget: 6.0,
        combinedMoveDashBudget: 12.0,
      });
      assert.ok(stage2);
      assert.equal(stage2.originStage, "dash");
      assert.equal(stage2.originPos.x, 20);
      assert.equal(stage2.originPos.z, 3);
      // Peeking past the wall from Scout Ghost reveals e_hidden AND grants +3" Elevated bonus!
      const tRevealed = stage2.targets.find((t) => t.targetUnitId === "e_hidden");
      assert.ok(
        tRevealed,
        "Stage 2 Scout Ghost at (20,10,z=3) must reveal enemy hidden from Move Stop"
      );
      assert.equal(tRevealed.hasElevatedBonus, true);

      // 5. Beyond Move+Dash (> 12") -> originStage === "beyond_dash"
      const stageBeyond = computeTwoStageMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_rifle",
        landingPos: { x: 16, y: 10 },
        landingZ: 0,
        scoutPos: { x: 23, y: 10 },
        scoutZ: 0,
        rot: 0,
        effectiveMoveDist: 13.0,
        currentLegalMoveBudget: 6.0,
        combinedMoveDashBudget: 12.0,
      });
      assert.ok(stageBeyond);
      assert.equal(stageBeyond.originStage, "beyond_dash");

      // 6. IGNORE LONG RANGE + Cover Inversion (Ophidian Rifle): solid line at Long Range & inverted Cover (+1D)
      const ophidLoS = computeMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_ophid",
        originPos: { x: 22, y: 6, z: 0, rot: 0 },
        originStage: "move",
      });
      assert.ok(ophidLoS);
      const tOphidFar = ophidLoS.targets.find((t) => t.targetUnitId === "e_far");
      assert.ok(tOphidFar, "30\" Ophidian Rifle reaches ~19\" Long Range target");
      assert.equal(tOphidFar.isLongRange, true);
      assert.equal(tOphidFar.ignoresLongRange, true);
      assert.equal(tOphidFar.isSolidLine, true);

      const tOphidCover = ophidLoS.targets.find((t) => t.targetUnitId === "e_cover");
      assert.ok(tOphidCover);
      assert.equal(tOphidCover.hasCover, true);
      assert.equal(tOphidCover.coverEffect, "inverted");
    });

    it("recognizes Burning Inferno (36\"), Dispassionate Gaze (12\"), Grenades, and Tormentor Chain (solid IGNORE LONG RANGE past half range)", () => {
      const infernoCaster = makeProfile({
        id: "u_inf",
        code: "IN",
        name: "Inferno Sorcerer",
        side: "south",
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_goetic_burninginferno", name: "Burning Inferno" }],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const gazeCaster = makeProfile({
        id: "u_gaze",
        code: "GZ",
        name: "Sloth Sorcerer",
        side: "south",
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_dispassionategaze", name: "Dispassionate Gaze" }],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const chainUnit = makeProfile({
        id: "u_chain",
        code: "CH",
        name: "Hunter",
        side: "south",
        stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
        loadout: {
          equipment: [{ id: "eq_tormentorchain", name: "Tormentor Chain" }], // 10" IGNORE LONG RANGE
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const enemy = makeProfile({
        id: "e_1",
        code: "E1",
        name: "Target",
        side: "north",
      });

      const store = makeActiveMatchStore({
        southProfiles: [infernoCaster, gazeCaster, chainUnit],
        northProfiles: [enemy],
        unitCoords: {
          u_inf: { x: 10, y: 10 },
          u_gaze: { x: 10, y: 12 },
          u_chain: { x: 10, y: 14 },
          e_1: { x: 19, y: 14 }, // ~7.7" base-edge gap (> 5" half range of 10" Tormentor Chain, <= 12" Gaze, <= 36" Inferno)
        },
      });
      const st = store.getState();

      const infRes = computeMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_inf",
        originPos: { x: 10, y: 10, z: 0, rot: 0 },
        originStage: "move",
      });
      assert.ok(infRes);
      assert.equal(infRes.maxWeaponRangeInches, 36);
      assert.equal(infRes.targets.length, 1);

      const gazeRes = computeMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_gaze",
        originPos: { x: 10, y: 12, z: 0, rot: 0 },
        originStage: "move",
      });
      assert.ok(gazeRes);
      assert.equal(gazeRes.maxWeaponRangeInches, 12);
      assert.equal(gazeRes.targets.length, 1);

      const chainRes = computeMoveLoSSightlines({
        state: st,
        ruleset: v1_0Ruleset,
        unitId: "u_chain",
        originPos: { x: 10, y: 14, z: 0, rot: 0 },
        originStage: "move",
      });
      assert.ok(chainRes);
      assert.equal(chainRes.maxWeaponRangeInches, 10);
      assert.equal(chainRes.targets.length, 1);
      assert.equal(chainRes.targets[0].isLongRange, true);
      assert.equal(chainRes.targets[0].ignoresLongRange, true);
      assert.equal(chainRes.targets[0].isSolidLine, true);
    });
  });

  describe("Deliverable 3: Polygon-True Objective Footprint Outlines", () => {
    it("extracts exact L-shaped polygon boundary contours excluding exterior L-notch dirt (unlike bounding circles) and populates Scenario 1 Objective overlays", () => {
      // L-shaped Objective built from TWO overlapping walkable rectangles + interior rubble + solid wall:
      // Horizontal wing: x in [20, 26], y in [20, 22]
      // Vertical wing:   x in [20, 22], y in [20, 26]
      // Exterior notch:  x in (22, 26], y in (22, 26] -> e.g. (24.5, 24.5) is OUTSIDE the building!
      const lTerrain: TerrainPiece[] = [
        {
          id: "obj1_wing_h",
          label: "Objective 1 South Wing",
          presetId: "ruin",
          floorZ: 0,
          blockingZ: 0,
          tags: ["cover"],
          locked: true,
          compoundId: "cmp_obj_1",
          partRole: "footprint",
          objectiveId: "obj_1",
          points: makeRectPoly(20, 20, 6, 2),
        },
        {
          id: "obj1_wing_v",
          label: "Objective 1 West Wing",
          presetId: "ruin",
          floorZ: 0,
          blockingZ: 0,
          tags: ["cover"],
          locked: true,
          compoundId: "cmp_obj_1",
          partRole: "footprint",
          objectiveId: "obj_1",
          points: makeRectPoly(20, 20, 2, 6),
        },
        {
          id: "obj1_rubble",
          label: "Interior Rubble",
          presetId: "difficult",
          floorZ: 0,
          blockingZ: 0.5,
          tags: ["difficult", "cover"],
          locked: true,
          compoundId: "cmp_obj_1",
          partRole: "difficult",
          objectiveId: "obj_1",
          points: makeRectPoly(20.4, 20.4, 1.2, 1.2),
        },
        {
          id: "obj1_wall",
          label: "Outer Wall",
          presetId: "landmark",
          floorZ: 5,
          blockingZ: 5,
          tags: ["impassable", "blocking", "wall"],
          locked: true,
          compoundId: "cmp_obj_1",
          partRole: "wall",
          objectiveId: "obj_1",
          points: makeRectPoly(20, 20, 0.45, 6),
        },
      ];

      // 1. Direct union helper produces a single clean 6-vertex L-polygon
      const unionPolys = computePolygonUnionBoundaries([
        lTerrain[0].points,
        lTerrain[1].points,
        lTerrain[2].points,
      ]);
      assert.equal(unionPolys.length, 1);
      assert.equal(unionPolys[0].length, 6);

      // 2. Unified terrain extractor matches exact walkable union
      const outlines = extractUnifiedTerrainOutlinePolygons("obj_1", lTerrain);
      assert.equal(outlines.length, 1);
      assert.equal(outlines[0].length, 6);

      const interiorPt: Point2D = { x: 24.0, y: 21.0 };
      const notchPt: Point2D = { x: 24.2, y: 24.2 };

      assert.equal(pointInPolygon(interiorPt, outlines[0]), true);
      assert.equal(pointInPolygon(notchPt, outlines[0]), false);

      // Matches isBaseOnOrInUnifiedTerrain 1:1
      assert.equal(
        isBaseOnOrInUnifiedTerrain(
          { center: interiorPt, rot: 0, base: { kind: "round", mm: 32 } },
          0,
          "obj_1",
          lTerrain
        ),
        true
      );
      assert.equal(
        isBaseOnOrInUnifiedTerrain(
          { center: notchPt, rot: 0, base: { kind: "round", mm: 32 } },
          0,
          "obj_1",
          lTerrain
        ),
        false
      );

      // 3. Scenario 1 Overlay populates `footprintPolygons` & control state while exterior L-notch
      // would have fallen inside the legacy circular bounding halo (`distance2D(center, notchPt) < radiusInches`)
      const store = makeActiveMatchStore({
        terrain: lTerrain,
        unitCoords: {
          u_south_1: { x: 24.0, y: 21.0 }, // inside South wing -> South controls!
          u_north_1: { x: 24.2, y: 24.2 }, // standing in exterior L-notch -> does NOT contest!
        },
      });
      const overlay = buildScenarioCanvasOverlaySpec(
        store.getState(),
        v1_0Ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO,
        null,
        null
      );
      assert.ok(overlay);
      assert.equal(overlay.objectives.length, 1);
      const obj = overlay.objectives[0];
      assert.equal(obj.controlledBy, "south");
      assert.equal(obj.southCount, 1);
      assert.equal(obj.northCount, 0);
      assert.ok(obj.footprintPolygons && obj.footprintPolygons.length === 1);
      assert.equal(pointInPolygon(notchPt, obj.footprintPolygons[0]), false);
      assert.ok(
        distance2D(obj.center, notchPt) < obj.radiusInches + 0.35,
        "Notch point demonstrates why bounding-circle halo over-enclosed exterior dirt while polygon outline excludes it"
      );
    });
  });
});
