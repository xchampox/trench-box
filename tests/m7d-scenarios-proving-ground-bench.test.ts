import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  areBasesOverlapping2D,
  getEffectiveSilhouetteHeight,
} from "../src/engine/geometry";
import { isFootprintCleanAgainstSunkenTrenches } from "../src/engine/matchLoop";
import { commitStagedMoveAction } from "../src/engine/stagedMove";
import {
  createBlankMatchState,
  EngineStore,
  validateAndNormalizeMatchState,
} from "../src/engine/state";
import {
  applyMatchAction,
  buildUnitSpatialOverlaySpec,
  checkDivingChargeEligibility,
  CLAIM_NO_MANS_LAND_SCENARIO,
  clearBrokenStealthFlagsOnDraft,
  computeGreatWarUnitBounty,
  createRegistryScenarioLifecycleHooks,
  evaluateFromBelowDragContactCue,
  evaluateInfiltratorDeployment,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  FROM_BELOW_SCENARIO,
  getProvingGroundBench,
  getScenarioDescriptor,
  GREAT_WAR_SCENARIO,
  HUNT_FOR_HEROES_SCENARIO,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  PROVING_GROUND_BENCHES,
  readFromBelowData,
  readRelicHuntData,
  readSupplyRaidData,
  RELIC_HUNT_SCENARIO,
  resolveUnitEffectiveFactionId,
  SELECT_SCENARIO_POST_DEPLOY,
  SUPPLY_RAID_SCENARIO,
  THE_HIGH_GROUND_SCENARIO,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";
import {
  BenchTourController,
  prepareBenchStateForTourStep,
  renderBenchPopoverStepListHtml,
  validateBenchTourStepWithStore,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";
import {
  countProvingGroundSubfactionGroups,
  formatProvingGroundBenchSummary,
} from "../src/ui/welcomeOverlay";

const ruleset = v1_0Ruleset;

function getContiguousGroups(
  steps: ReadonlyArray<{ subfactionGroup: string }>
): string[] {
  const groups: string[] = [];
  for (const s of steps) {
    const g = s.subfactionGroup.trim();
    if (groups.length === 0 || groups[groups.length - 1] !== g) {
      groups.push(g);
    }
  }
  return groups;
}

function createHeadlessDriver(store: EngineStore): {
  driver: BenchTourDriver;
  focusedPoints: Array<{ x: number; y: number }>;
  armedCombatCalls: number;
} {
  let pendingStunt = false;
  const focusedPoints: Array<{ x: number; y: number }> = [];
  const rec = { armedCombatCalls: 0 };

  const driver: BenchTourDriver = {
    armCombatStep: () => {
      rec.armedCombatCalls += 1;
      return true;
    },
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
    focusCamera: (pt) => {
      focusedPoints.push({ x: pt.x, y: pt.y });
    },
    openInspectorTab: () => {},
  };

  return {
    driver,
    focusedPoints,
    get armedCombatCalls() {
      return rec.armedCombatCalls;
    },
  };
}

describe("Milestone M7D — Core Scenarios (8/12) Guided Proving Ground Bench (?bench=scenarios_v1_1)", () => {
  it("1. registers scenarios_v1_1 (14 steps across 8 contiguous scenario groups) while isolating all 7 faction benches (33/33 factions, 38 groups, 113 steps)", () => {
    const allBenches = listProvingGroundBenches();
    const factionBenches = listFactionProvingGroundBenches();
    assert.equal(allBenches.length, 10);
    assert.equal(PROVING_GROUND_BENCHES.length, 10);
    assert.equal(factionBenches.length, 7);

    const scBench = getProvingGroundBench("scenarios_v1_1");
    assert.ok(scBench, "scenarios_v1_1 must be registered");
    assert.equal(scBench.benchCategory, "scenarios");
    assert.equal(scBench.title, "⚔ Core Scenarios (8/12)");
    assert.equal(scBench.tourSteps.length, 14);

    const expectedGroups = [
      "I. Claim No Man's Land",
      "II. Hunt for Heroes",
      "III. Relic Hunt",
      "VII. Supply Raid",
      "VIII. From Below",
      "IX. Fields of Glory",
      "XI. The High Ground",
      "XII. Great War",
    ];
    assert.deepEqual(getContiguousGroups(scBench.tourSteps), expectedGroups);
    assert.equal(countProvingGroundSubfactionGroups(scBench.tourSteps), 8);

    // Popover renders all 8 scenario group headers and 14 clickable step buttons
    const popHtml = renderBenchPopoverStepListHtml(scBench);
    const renderedHeaders = [
      ...popHtml.matchAll(
        /<li class="tb-bench-popover-group" role="presentation">([\s\S]*?)<\/li>/g
      ),
    ].map((m) => m[1].replaceAll("&#39;", "'").replaceAll("&apos;", "'").replaceAll("&amp;", "&"));
    assert.deepEqual(renderedHeaders, expectedGroups);

    // Faction summary stays strictly scoped to the 7 faction benches (38 groups, 113 steps)
    const summary = formatProvingGroundBenchSummary(allBenches);
    assert.equal(summary.benchCount, 7);
    assert.equal(summary.stepCount, 113);
    assert.equal(summary.groupCount, 38);
    assert.equal(summary.badge, "7 Benches • 113 Steps");
    assert.equal(summary.scenarioBenchCount, 1);
    assert.equal(summary.scenarioStepCount, 14);

    // All 33 catalog factions still covered strictly by the 7 faction benches
    const normGroup = (raw: string): string =>
      raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/^the\s+/, "")
        .trim();
    const factionGroups = new Set(
      factionBenches.flatMap((b) =>
        b.tourSteps.map((s) => normGroup(s.subfactionGroup))
      )
    );
    for (const fac of Object.values(ruleset.catalog.factions)) {
      assert.equal(
        factionGroups.has(normGroup(fac.name)),
        true,
        `Catalog faction "${fac.name}" (${fac.id}) must remain covered by the 7 faction benches`
      );
    }

    // Blank sandbox boot remains 100% empty
    const blank = createBlankMatchState(ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
  });

  it("2. validates all 14 buildStepState(42) snapshots: MatchState schema, validateUnitLoadout, trench blockingZ: -2.0, cover >=0.6\", zero overlaps & exact scenario/phase", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;

    const expectedMeta: Array<{
      id: string;
      scenarioId: string;
      phase: string;
      turn?: number;
      minDeployedUnits: number;
      maxDeployedUnits?: number;
    }> = [
      { id: "sc7d_01_cnml_infiltrator_binocs", scenarioId: "claim_no_mans_land", phase: "deployment", minDeployedUnits: 3 },
      { id: "sc7d_02_cnml_ruin_control", scenarioId: "claim_no_mans_land", phase: "activation", turn: 4, minDeployedUnits: 4 },
      { id: "sc7d_03_hfh_secret_intel", scenarioId: "hunt_for_heroes", phase: "post_deploy_secret", minDeployedUnits: 6 },
      { id: "sc7d_04_hfh_mark_sharpshooter", scenarioId: "hunt_for_heroes", phase: "activation", minDeployedUnits: 4 },
      { id: "sc7d_05_rh_reinforcements_screen", scenarioId: "relic_hunt", phase: "turn_start_reinforcements", turn: 2, minDeployedUnits: 6 },
      { id: "sc7d_06_rh_claim_and_ledge_protect", scenarioId: "relic_hunt", phase: "activation", minDeployedUnits: 4 },
      { id: "sc7d_07_sr_pre_deploy_caches", scenarioId: "supply_raid", phase: "pre_deploy_markers", minDeployedUnits: 0, maxDeployedUnits: 0 },
      { id: "sc7d_08_sr_destroy_caches", scenarioId: "supply_raid", phase: "activation", minDeployedUnits: 10 },
      { id: "sc7d_09_fb_pit_contact_volatile", scenarioId: "from_below", phase: "activation", minDeployedUnits: 3 },
      { id: "sc7d_10_fb_steal_and_rear_secure", scenarioId: "from_below", phase: "activation", minDeployedUnits: 5 },
      { id: "sc7d_11_fog_trench_raider", scenarioId: "fields_of_glory", phase: "activation", minDeployedUnits: 4 },
      { id: "sc7d_12_hg_top_priority_secret", scenarioId: "the_high_ground", phase: "post_deploy_secret", minDeployedUnits: 4 },
      { id: "sc7d_13_hg_highest_z_diving_charge", scenarioId: "the_high_ground", phase: "activation", minDeployedUnits: 4 },
      { id: "sc7d_14_gw_bounty_kill_no_deeds", scenarioId: "great_war", phase: "activation", minDeployedUnits: 3 },
    ];

    assert.equal(bench.tourSteps.length, expectedMeta.length);

    for (let i = 0; i < bench.tourSteps.length; i += 1) {
      const step = bench.tourSteps[i];
      const exp = expectedMeta[i];
      assert.equal(step.id, exp.id);
      assert.equal(typeof step.buildStepState, "function", `[${step.id}] must provide buildStepState`);

      const state = step.buildStepState!(42);
      const schema = validateAndNormalizeMatchState(state);
      assert.equal(schema.ok, true, `[${step.id}] MatchState schema invalid`);

      assert.equal(state.matchConfig?.provingGround, true);
      assert.deepEqual(state.matchConfig?.controllers, {
        south: "human",
        north: "human",
      });
      assert.equal(state.matchConfig?.scenarioId, exp.scenarioId);
      assert.equal(state.scenarioState?.phase, exp.phase);
      if (exp.turn !== undefined) {
        assert.equal(state.turn, exp.turn);
      }

      const deployedCount = Object.keys(state.units).length;
      assert.ok(
        deployedCount >= exp.minDeployedUnits,
        `[${step.id}] expected >=${exp.minDeployedUnits} deployed units (got ${deployedCount})`
      );
      if (exp.maxDeployedUnits !== undefined) {
        assert.equal(deployedCount, exp.maxDeployedUnits);
      }

      // Terrain invariants: sunken trenches blockingZ === -2.0, low cover walls >= 0.6"
      for (const piece of state.terrain) {
        if (piece.floorZ < 0 && piece.tags.includes("trench")) {
          assert.equal(
            piece.blockingZ,
            -2.0,
            `[${step.id}] sunken trench "${piece.id}" must set blockingZ: -2.0`
          );
        }
        if (piece.partRole === "cover" && piece.floorZ === 0 && piece.blockingZ > 0) {
          assert.ok(
            piece.blockingZ >= 0.6,
            `[${step.id}] low cover wall "${piece.id}" must have blockingZ >= 0.6"`
          );
        }
      }

      // Loadout validation across every roster model (deployed or queued/undeployed)
      const allProfiles = [
        ...state.rosters.south.profiles,
        ...state.rosters.north.profiles,
      ];
      for (const profile of allProfiles) {
        assert.notEqual(profile.sandboxLoadoutOverride, true);
        const effFid =
          resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ??
          state.rosters[profile.side].faction ??
          null;
        const rep = validateUnitLoadout({
          state,
          catalog: ruleset.catalog,
          factionId: effFid,
          profile,
          sandboxOverride: false,
        });
        assert.equal(
          rep.violations.length,
          0,
          `[${step.id}] [${profile.code}] ${profile.name} (${effFid}) loadout violations: ${rep.violations.join("; ")}`
        );

        const u = state.units[profile.id];
        if (!u) continue;
        assert.equal(
          isFootprintCleanAgainstSunkenTrenches(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
            u.z,
            state.terrain,
            ruleset.movement.trenchTag
          ),
          true,
          `[${step.id}] [${profile.code}] straddles a sunken trench rim`
        );
      }

      // Zero overlapping deployed bases on the same vertical span
      const deployedProfiles = allProfiles.filter((p) => Boolean(state.units[p.id]));
      for (let a = 0; a < deployedProfiles.length; a += 1) {
        const pA = deployedProfiles[a];
        const uA = state.units[pA.id]!;
        const hA = getEffectiveSilhouetteHeight(pA, uA, ruleset.statusFlags);
        for (let b = a + 1; b < deployedProfiles.length; b += 1) {
          const pB = deployedProfiles[b];
          const uB = state.units[pB.id]!;
          const hB = getEffectiveSilhouetteHeight(pB, uB, ruleset.statusFlags);
          const zOverlap = uA.z < uB.z + hB - 1e-4 && uB.z < uA.z + hA - 1e-4;
          if (!zOverlap) continue;
          assert.equal(
            areBasesOverlapping2D(
              { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
              { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
            ),
            false,
            `[${step.id}] overlapping bases: [${pA.code}] and [${pB.code}]`
          );
        }
      }
    }
  });

  it("3. steps cleanly 0 -> 13 via BenchTourController, supports deep-linking into 0-unit pre_deploy_markers (step 6), auto-arms phase pick modes & resets on Retry", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const store = new EngineStore(ruleset);
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
    const { driver, focusedPoints } = createHeadlessDriver(store);
    const ctrl = new BenchTourController(store, driver, {
      useBrowserEntropy: false,
      explicitSeed: 42,
    });

    // Validate all 14 steps through store-backed validator
    for (let k = 0; k < bench.tourSteps.length; k += 1) {
      const step = bench.tourSteps[k];
      const val = validateBenchTourStepWithStore(store, bench, step);
      assert.equal(
        val.valid,
        true,
        `[scenarios_v1_1 #${k + 1} ${step.id}] validation failed: ${val.reason}`
      );
    }

    // Direct deep-link into Step 7 (0-based index 6): Supply Raid pre_deploy_markers with 0 units deployed
    assert.equal(ctrl.startBench("scenarios_v1_1", { stepIndex: 6 }), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 6);
    assert.equal(store.getState().scenarioState?.phase, "pre_deploy_markers");
    assert.equal(Object.keys(store.getState().units).length, 0);
    assert.equal(store.getSelection(), null);
    assert.equal(store.getCanvasPickMode()?.kind, "place_scenario_marker");
    assert.ok(focusedPoints.length >= 1, "0-unit step must focus camera on focusPoint");

    // Direct deep-link into Step 1 (index 0): Stage-2 Infiltrator auto-arms deploy_unit pick mode
    assert.equal(ctrl.startBench("scenarios_v1_1", { stepIndex: 0 }), true);
    assert.equal(store.getState().scenarioState?.phase, "deployment");
    assert.equal(store.getCanvasPickMode()?.kind, "deploy_unit");

    // Direct deep-link into Step 5 (index 4): Turn-start Reinforcements auto-arms deploy_reinforcement pick mode
    assert.equal(ctrl.startBench("scenarios_v1_1", { stepIndex: 4 }), true);
    assert.equal(store.getState().scenarioState?.phase, "turn_start_reinforcements");
    assert.equal(store.getCanvasPickMode()?.kind, "deploy_reinforcement");

    // Full sequential 0 -> 13 execution wrapping back cleanly to 0
    assert.equal(ctrl.startBench("scenarios_v1_1", { stepIndex: 0 }), true);
    for (let k = 0; k < bench.tourSteps.length; k += 1) {
      const step = bench.tourSteps[k];
      assert.equal(ctrl.getSnapshot().stepIndex, k);
      assert.equal(ctrl.getSnapshot().step?.id, step.id);
      assert.equal(ctrl.getSnapshot().phase, "armed");

      if (step.kind.type === "inspect") {
        assert.equal(ctrl.handleSpace(), true);
      } else {
        const expectedBeats = step.followUp ? 2 : 1;
        for (let b = 0; b < expectedBeats; b += 1) {
          assert.equal(
            ctrl.handleSpace(),
            true,
            `[Sequential scenarios_v1_1 #${k + 1} ${step.id}] Sub-beat ${b + 1}/${expectedBeats} failed`
          );
          if (b < expectedBeats - 1) {
            assert.equal(
              ctrl.getSnapshot().phase,
              "armed",
              `[Sequential scenarios_v1_1 #${k + 1} ${step.id}] Combo step must stay armed for Part 2/2`
            );
          }
        }
        assert.equal(ctrl.getSnapshot().phase, "resolved");
        assert.equal(
          ctrl.handleSpace(),
          true,
          `[Sequential scenarios_v1_1 #${k + 1} ${step.id}] Advance beat failed`
        );
      }
    }
    assert.equal(ctrl.getSnapshot().stepIndex, 0);
    assert.equal(ctrl.getSnapshot().phase, "armed");

    // Retry cleanly restores mutated snapshot state (e.g. Step 14 target killed -> restored alive)
    assert.equal(ctrl.startBench("scenarios_v1_1", { stepIndex: 13 }), true);
    const hpId = bench.tourSteps[13].focusTargetId!;
    store.applyMatchStateMutation((draft) => {
      draft.units[hpId].flags.push("ooa");
    });
    assert.equal(store.getState().units[hpId].flags.includes("ooa"), true);
    assert.equal(ctrl.retry(), true);
    assert.equal(store.getState().units[hpId].flags.includes("ooa"), false);
    assert.equal(ctrl.getSnapshot().phase, "armed");
  });

  it("4. executes live scenario actions across all 8 scenarios on their step snapshots with Ctrl+Z Undo safety", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const stepState = (idx: number) => bench.tourSteps[idx].buildStepState!(42);

    // Step 1 (I. Claim No Man's Land): Normal +6" band, Tier-3 blocked, 16" Binoculars blocks +6" center but NOT own_dz Safe Harbor
    {
      const st = stepState(0);
      const dc = st.rosters.south.profiles.find((p) => p.code === "DC")!;
      // Inside South own_dz within 16" of [LT] at (18, 19.5) -> own_dz Safe Harbor LEGAL
      const safeHarbor = evaluateInfiltratorDeployment({
        state: st,
        ruleset,
        profile: dc,
        x: 18.0,
        y: 4.5,
        z: 0,
        rot: 0,
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
      });
      assert.equal(safeHarbor.ok, true, `own_dz Safe Harbor must be legal: ${safeHarbor.reason ?? ""}`);
      assert.equal(safeHarbor.tier, "own_dz");

      // Inside +6" band at (18, 9.0), within 16" of [LT] Binoculars -> BLOCKED
      const blockedBinoc = evaluateInfiltratorDeployment({
        state: st,
        ruleset,
        profile: dc,
        x: 18.0,
        y: 9.0,
        z: 0,
        rot: 0,
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
      });
      assert.equal(blockedBinoc.ok, false);

      // Far West +6" band at (3.0, 9.5), >16" from [LT] -> LEGAL normal_dz_plus_6
      const legalBand = evaluateInfiltratorDeployment({
        state: st,
        ruleset,
        profile: dc,
        x: 3.0,
        y: 9.5,
        z: 0,
        rot: 0,
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
      });
      assert.equal(legalBand.ok, true, `Far-flank +6" band must be legal: ${legalBand.reason ?? ""}`);
      assert.equal(legalBand.tier, "normal_dz_plus_6");

      // Beyond +6" at (3.0, 15.0) -> BLOCKED (Scenario I disables Tier-3)
      const blockedTier3 = evaluateInfiltratorDeployment({
        state: st,
        ruleset,
        profile: dc,
        x: 3.0,
        y: 15.0,
        z: 0,
        rot: 0,
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
      });
      assert.equal(blockedTier3.ok, false);
    }

    // Step 2 (I. Claim No Man's Land): Outside 1" enemy gets 0 control; moving [YM1] inside OBJ 1 takes control (2 VP)
    {
      const st = stepState(1);
      const beforeObjs = CLAIM_NO_MANS_LAND_SCENARIO.evaluateObjectives(st, ruleset);
      assert.equal(beforeObjs[0]?.controlledBy, "neutral", 'Enemy 1" outside OBJ 1 must not control it');

      const ym1Id = bench.tourSteps[1].actorId;
      const started = applyMatchAction(
        st,
        { type: "start_activation", side: "south", unitId: ym1Id },
        ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
      assert.equal(started.ok, true);
      const moved = applyMatchAction(
        started.state,
        { type: "move_unit", side: "south", unitId: ym1Id, mode: "move", x: 19.5, y: 19.5, z: 0 },
        ruleset,
        CLAIM_NO_MANS_LAND_SCENARIO
      );
      assert.equal(moved.ok, true);
      const afterObjs = CLAIM_NO_MANS_LAND_SCENARIO.evaluateObjectives(moved.state, ruleset);
      assert.equal(afterObjs[0]?.controlledBy, "south");
    }

    // Step 3 (II. Hunt for Heroes): SELECT_SCENARIO_POST_DEPLOY + Ctrl+Z Undo
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      store.replaceMatchState(stepState(2));
      const lt = store.getState().rosters.south.profiles.find((p) => p.code === "LT")!;
      const hp = store.getState().rosters.north.profiles.find((p) => p.code === "HP")!;
      const dc = store.getState().rosters.north.profiles.find((p) => p.code === "DC")!;

      const res = applyMatchAction(
        store.getState(),
        {
          type: SELECT_SCENARIO_POST_DEPLOY,
          side: "south",
          assetUnitId: lt.id,
          markUnitIds: [hp.id, dc.id],
        },
        ruleset,
        HUNT_FOR_HEROES_SCENARIO
      );
      assert.equal(res.ok, true, res.ok ? "" : res.reason);
      store.replaceMatchState(res.state);
      assert.equal(store.getState().scenarioState?.postDeploySecret?.completedSides.south, true);
      store.undo();
      assert.equal(store.getState().scenarioState?.postDeploySecret?.completedSides.south, false);
    }

    // Step 4 (II. Hunt for Heroes): Sniper Priest in +0.75" Cover kills TOUGH-spent Mark at Long Range -> Sharpshooter + Kill their Leaders
    {
      const st = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[3],
        currentState: stepState(3),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      const spId = bench.tourSteps[3].actorId;
      const hpId = bench.tourSteps[3].focusTargetId!;
      const sniperAct = extractUnitCombatActions(st, ruleset, spId).find(
        (a) => a.sourceId === "eq_sniperrifle"
      )!;
      assert.ok(sniperAct && sniperAct.enabled);

      let atk = applyMatchAction(
        st,
        {
          type: "declare_attack",
          side: "south",
          unitId: spId,
          actionKey: sniperAct.actionKey,
          targetUnitId: hpId,
          multiStep: true,
          manualActionDice: [6, 5, 4, 3],
          manualInjuryDice: [6, 6, 5],
        },
        ruleset,
        HUNT_FOR_HEROES_SCENARIO
      );
      assert.equal(atk.ok, true, atk.ok ? "" : atk.reason);
      if (atk.state.pendingReaction?.kind === "combat_pre_injury") {
        atk = applyMatchAction(
          atk.state,
          {
            type: "resolve_combat_pre_injury",
            side: "south",
            reactionId: atk.state.pendingReaction.id,
            manualInjuryDice: [6, 6, 5],
          },
          ruleset,
          HUNT_FOR_HEROES_SCENARIO
        );
        assert.equal(atk.ok, true, atk.ok ? "" : atk.reason);
      }
      assert.equal(
        atk.state.units[hpId]?.flags.includes("ooa"),
        true,
        "TOUGH-spent Enemy Mark [HP] must be taken Out of Action on first kill roll"
      );
      assert.equal(
        atk.state.scenarioState?.claimedDeeds.gd_sharpshooter?.side,
        "south",
        "Attacker in +0.75\" Cover at Long Range (>24\") must claim Sharpshooter"
      );
      assert.equal(
        atk.state.scenarioState?.claimedDeeds.gd_killtheirleaders?.side,
        "south"
      );
    }

    // Step 5 (III. Relic Hunt): deploy_reinforcement_unit rejects <8" West flank & succeeds on East DZ edge + Undo
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      store.replaceMatchState(stepState(4));
      const mhiId = bench.tourSteps[4].actorId;

      const blockedWest = applyMatchAction(
        store.getState(),
        { type: "deploy_reinforcement_unit", side: "south", unitId: mhiId, x: 6.0, y: 0.85 },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(blockedWest.ok, false, '<8" West flank must reject reinforcement');

      const okEast = applyMatchAction(
        store.getState(),
        { type: "deploy_reinforcement_unit", side: "south", unitId: mhiId, x: 26.0, y: 0.85 },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(okEast.ok, true, okEast.ok ? "" : okEast.reason);
      store.replaceMatchState(okEast.state);
      assert.ok(store.getState().units[mhiId]);
      store.undo();
      assert.equal(store.getState().units[mhiId], undefined);
    }

    // Step 6 (III. Relic Hunt): scenario_claim_reliquary claims REL 1 (+1 VP) + Undo,
    // AND standing TOUGH-Ready [HT1] on +3.5" ledge near REL 5 triggers interactive combat_ledge_fall -> Protect the Relic
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      const prepped = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[5],
        currentState: stepState(5),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      store.replaceMatchState(prepped);
      const ym1Id = bench.tourSteps[5].actorId;
      const claimRes = applyMatchAction(
        store.getState(),
        {
          type: "unit_special_action",
          side: "south",
          unitId: ym1Id,
          actionId: "scenario_claim_reliquary",
          manualDice: [5, 4],
        },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(claimRes.ok, true, claimRes.ok ? "" : claimRes.reason);
      store.replaceMatchState(claimRes.state);
      assert.equal(store.getState().vp.south, 1);
      assert.equal(readRelicHuntData(store.getState())?.reliquaries[0].claimedBySide, "south");
      store.undo();
      assert.equal(store.getState().vp.south, 0);

      // Verify [HT1] spawns standing (down: false) on +3.5" dais near REL 5 & triggers interactive combat_ledge_fall -> Protect the Relic
      const base6 = stepState(5);
      const st1 = base6.rosters.south.profiles.find((p) => p.code === "ST1")!;
      const ht1 = base6.rosters.north.profiles.find((p) => p.code === "HT1")!;
      assert.equal(base6.units[ht1.id]?.flags.includes("down"), false, "[HT1] must spawn standing on Step 6 ledge");
      assert.equal(base6.units[ht1.id]?.z, 3.5);

      const actSt1 = applyMatchAction(
        base6,
        { type: "start_activation", side: "south", unitId: st1.id },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(actSt1.ok, true);
      const sword = extractUnitCombatActions(actSt1.state, ruleset, st1.id).find(
        (a) => a.actionMode === "fight" && a.enabled
      )!;
      assert.ok(sword);
      let atk6 = applyMatchAction(
        actSt1.state,
        {
          type: "declare_attack",
          side: "south",
          unitId: st1.id,
          actionKey: sword.actionKey,
          targetUnitId: ht1.id,
          multiStep: true,
          manualActionDice: [6, 5],
        },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(atk6.ok, true, atk6.ok ? "" : atk6.reason);
      if (atk6.state.pendingReaction?.kind === "combat_pre_injury") {
        // 9+ converted to Down by TOUGH Ready -> pauses on interactive combat_ledge_fall
        atk6 = applyMatchAction(
          atk6.state,
          {
            type: "resolve_combat_pre_injury",
            side: "south",
            reactionId: atk6.state.pendingReaction.id,
            manualInjuryDice: [6, 5],
          },
          ruleset,
          RELIC_HUNT_SCENARIO
        );
        assert.equal(atk6.ok, true, atk6.ok ? "" : atk6.reason);
      }
      assert.equal(
        atk6.state.pendingReaction?.kind,
        "combat_ledge_fall",
        "Knocking standing [HT1] Down on +3.5\" dais must pause on interactive combat_ledge_fall"
      );
      assert.equal(
        atk6.state.units[ht1.id]?.flags.includes("down"),
        false,
        "Victim must remain standing prior to Ledge Check roll (0 -1D Down penalty)"
      );
      const lfRes = applyMatchAction(
        atk6.state,
        {
          type: "resolve_ledge_fall",
          side: "north",
          reactionId: atk6.state.pendingReaction!.id,
          manualActionDice: [2, 2],
          manualFallInjuryDice: [6, 5, 2],
        },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
      assert.equal(lfRes.ok, true, lfRes.ok ? "" : lfRes.reason);
      assert.equal(lfRes.state.units[ht1.id]?.flags.includes("ooa"), true);
      assert.equal(
        lfRes.state.scenarioState?.claimedDeeds.gd_protecttherelic?.side,
        "south",
        "+3.5\" Ledge Fall OoA near REL 5 must claim Protect the Relic"
      );
    }

    // Step 7 (VII. Supply Raid): place_scenario_marker places 6th Cache -> enters "deployment" + Undo
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      store.replaceMatchState(stepState(6));
      assert.equal(store.getState().scenarioState?.phase, "pre_deploy_markers");

      // Placing a 2nd Cache inside Defender DZ (y=39) must be rejected
      const badDefDz = applyMatchAction(
        store.getState(),
        { type: "place_scenario_marker", side: "south", x: 30.0, y: 39.0 },
        ruleset,
        SUPPLY_RAID_SCENARIO
      );
      assert.equal(badDefDz.ok, false);

      // Legal 6th Cache transitions pre_deploy_markers -> deployment
      const okCache6 = applyMatchAction(
        store.getState(),
        { type: "place_scenario_marker", side: "south", x: 24.0, y: 26.0 },
        ruleset,
        SUPPLY_RAID_SCENARIO
      );
      assert.equal(okCache6.ok, true, okCache6.ok ? "" : okCache6.reason);
      store.replaceMatchState(okCache6.state);
      assert.equal(store.getState().scenarioState?.phase, "deployment");
      assert.equal(readSupplyRaidData(store.getState())?.caches.length, 6);
      store.undo();
      assert.equal(store.getState().scenarioState?.phase, "pre_deploy_markers");
      assert.equal(readSupplyRaidData(store.getState())?.caches.length, 5);
    }

    // Step 8 (VII. Supply Raid): HEAVY Flamer destroys cache_1, non-HEAVY Rifle rejected, unengaged Fight destroys cache_2 + Undo
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      const prepped = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[7],
        currentState: stepState(7),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      store.replaceMatchState(prepped);
      assert.equal(store.getState().vp.south, 0);
      assert.equal(store.getState().vp.north, 12);

      const mhiId = bench.tourSteps[7].actorId;
      const flamer = extractUnitCombatActions(store.getState(), ruleset, mhiId).find(
        (a) => a.sourceId === "eq_heavyflamethrower"
      )!;
      const okFlamer = applyMatchAction(
        store.getState(),
        {
          type: "declare_attack",
          side: "south",
          unitId: mhiId,
          actionKey: flamer.actionKey,
          targetScenarioMarkerId: "cache_1",
        },
        ruleset,
        SUPPLY_RAID_SCENARIO
      );
      assert.equal(okFlamer.ok, true, okFlamer.ok ? "" : okFlamer.reason);
      store.replaceMatchState(okFlamer.state);
      assert.equal(readSupplyRaidData(store.getState())?.caches[0].intact, false);
      assert.equal(store.getState().vp.south, 1);
      assert.equal(store.getState().vp.north, 10);

      // Undo restores Cache 1 & VP 0/12
      store.undo();
      assert.equal(readSupplyRaidData(store.getState())?.caches[0].intact, true);
      assert.equal(store.getState().vp.south, 0);
      assert.equal(store.getState().vp.north, 12);

      // Non-HEAVY Rifleman [YM1] cannot target cache_1
      const base8 = stepState(7);
      const ym1 = base8.rosters.south.profiles.find((p) => p.code === "YM1")!;
      const stYm = applyMatchAction(
        base8,
        { type: "start_activation", side: "south", unitId: ym1.id },
        ruleset,
        SUPPLY_RAID_SCENARIO
      ).state;
      const rifle = extractUnitCombatActions(stYm, ruleset, ym1.id).find(
        (a) => a.sourceId === "eq_boltactionrifle"
      )!;
      const badRifle = applyMatchAction(
        stYm,
        {
          type: "declare_attack",
          side: "south",
          unitId: ym1.id,
          actionKey: rifle.actionKey,
          targetScenarioMarkerId: "cache_1",
        },
        ruleset,
        SUPPLY_RAID_SCENARIO
      );
      assert.equal(badRifle.ok, false);

      // Unengaged Melee Raider [ST1] unlocks Fight vs cache_2
      const st1 = base8.rosters.south.profiles.find((p) => p.code === "ST1")!;
      const stMelee = applyMatchAction(
        base8,
        { type: "start_activation", side: "south", unitId: st1.id },
        ruleset,
        SUPPLY_RAID_SCENARIO
      ).state;
      const sword = extractUnitCombatActions(stMelee, ruleset, st1.id).find(
        (a) => a.actionMode === "fight" && a.sourceId === "eq_sword"
      )!;
      assert.equal(sword.enabled, true, "Unengaged raider <=1\" of intact Cache must unlock Fight");
      const okMelee = applyMatchAction(
        stMelee,
        {
          type: "declare_attack",
          side: "south",
          unitId: st1.id,
          actionKey: sword.actionKey,
          targetScenarioMarkerId: "cache_2",
          manualActionDice: [6, 5],
        },
        ruleset,
        SUPPLY_RAID_SCENARIO
      );
      assert.equal(okMelee.ok, true, okMelee.ok ? "" : okMelee.reason);
      assert.equal(readSupplyRaidData(okMelee.state)?.caches[1].intact, false);
    }

    // Step 9 (VIII. From Below): 0.20" Take Sample + Volatile Reaction + Drag Contact Cue + Undo
    {
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      const prepped = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[8],
        currentState: stepState(8),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      store.replaceMatchState(prepped);
      const ym1Id = bench.tourSteps[8].actorId;

      const specials = extractUnitSpecialActions(store.getState(), ruleset, ym1Id);
      const takeOpt = specials.find((s) => s.actionId === "scenario_take_sample");
      const secureOpt = specials.find((s) => s.actionId === "scenario_secure_samples");
      assert.equal(takeOpt?.enabled, true, "Take Sample must be enabled at 0.20\" pit contact");
      assert.equal(secureOpt?.enabled, false, "Secure Samples must be disabled away from DZ edge");
      assert.ok(secureOpt?.lockReason);

      // Drag contact cue appears at 0.20" and clears past 0.25"
      const cueNear = evaluateFromBelowDragContactCue(store.getState(), ym1Id, {
        x: 18.0,
        y: 15.05,
        z: 0,
        rot: 0,
      });
      assert.equal(cueNear?.ghostBadge.text, "🧪 Pit Contact (Volatile)");
      const cueFar = evaluateFromBelowDragContactCue(store.getState(), ym1Id, {
        x: 18.0,
        y: 14.5,
        z: 0,
        rot: 0,
      });
      assert.equal(cueFar, null);

      const takeRes = applyMatchAction(
        store.getState(),
        { type: "unit_special_action", side: "south", unitId: ym1Id, actionId: "scenario_take_sample" },
        ruleset,
        FROM_BELOW_SCENARIO
      );
      assert.equal(takeRes.ok, true, takeRes.ok ? "" : takeRes.reason);
      store.replaceMatchState(takeRes.state);
      assert.equal(readFromBelowData(store.getState())?.carriedSamplesByUnitId[ym1Id], 1);
      assert.equal(store.getState().units[ym1Id]?.markers.blood, 1, "Volatile Reaction must place +1 Blood");
      store.undo();
      assert.equal(readFromBelowData(store.getState())?.carriedSamplesByUnitId[ym1Id] ?? 0, 0);
    }

    // Step 10 (VIII. From Below): Steal Samples from Down enemy + Rear-Edge Secure (Ichor Frenzy & Vial Thief) vs Short-Edge Rejection
    {
      const base10 = stepState(9);
      const st1Id = bench.tourSteps[9].actorId;
      const ht1Id = bench.tourSteps[9].focusTargetId!;
      const ym1 = base10.rosters.south.profiles.find((p) => p.code === "YM1")!;
      const ym2 = base10.rosters.south.profiles.find((p) => p.code === "YM2")!;

      const stSteal = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[9],
        currentState: base10,
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      const stealRes = applyMatchAction(
        stSteal,
        {
          type: "unit_special_action",
          side: "south",
          unitId: st1Id,
          actionId: "scenario_steal_samples",
          targetUnitId: ht1Id,
        },
        ruleset,
        FROM_BELOW_SCENARIO
      );
      assert.equal(stealRes.ok, true, stealRes.ok ? "" : stealRes.reason);
      assert.equal(readFromBelowData(stealRes.state)?.carriedSamplesByUnitId[st1Id], 2);
      assert.equal(readFromBelowData(stealRes.state)?.stolenCarriedByUnitId[st1Id], 2);

      // Runner [YM1] on North rear long edge scores Secure Samples + Ichor Frenzy + Vial Thief
      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      const stRunner = applyMatchAction(
        base10,
        { type: "start_activation", side: "south", unitId: ym1.id },
        ruleset,
        FROM_BELOW_SCENARIO
      ).state;
      store.replaceMatchState(stRunner);
      const secRes = applyMatchAction(
        store.getState(),
        { type: "unit_special_action", side: "south", unitId: ym1.id, actionId: "scenario_secure_samples" },
        ruleset,
        FROM_BELOW_SCENARIO
      );
      assert.equal(secRes.ok, true, secRes.ok ? "" : secRes.reason);
      store.replaceMatchState(secRes.state);
      assert.equal(store.getState().vp.south, 2);
      assert.equal(store.getState().scenarioState?.claimedDeeds.gd_ichorfrenzy?.side, "south");
      assert.equal(store.getState().scenarioState?.claimedDeeds.gd_vialthief?.side, "south");
      store.undo();
      assert.equal(store.getState().vp.south, 0);

      // Short West side edge [YM2] must be rejected for Secure Samples
      const stSide = applyMatchAction(
        base10,
        { type: "start_activation", side: "south", unitId: ym2.id },
        ruleset,
        FROM_BELOW_SCENARIO
      ).state;
      const badSec = applyMatchAction(
        stSide,
        { type: "unit_special_action", side: "south", unitId: ym2.id, actionId: "scenario_secure_samples" },
        ruleset,
        FROM_BELOW_SCENARIO
      );
      assert.equal(badSec.ok, false, "Short side edge must reject Secure Samples");
    }

    // Step 11 (IX. Fields of Glory): Moving into -2.0" north_band trench claims +3 VP Trench Raider
    {
      const st = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[10],
        currentState: stepState(10),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      const st1Id = bench.tourSteps[10].actorId;
      const moved = applyMatchAction(
        st,
        { type: "move_unit", side: "south", unitId: st1Id, mode: "move", x: 18.0, y: 25.0, z: -2.0 },
        ruleset,
        getScenarioDescriptor("fields_of_glory")
      );
      assert.equal(moved.ok, true, moved.ok ? "" : moved.reason);
      assert.equal(moved.state.scenarioState?.claimedDeeds.gd_trenchraider?.side, "south");
      assert.equal(moved.state.scenarioState?.claimedDeeds.gd_trenchraider?.vp, 3);
    }

    // Step 12 (XI. The High Ground): SELECT_SCENARIO_POST_DEPLOY locks Top Priority Objective
    {
      const st = stepState(11);
      const res = applyMatchAction(
        st,
        { type: SELECT_SCENARIO_POST_DEPLOY, side: "south", priorityObjectiveId: "obj_3" },
        ruleset,
        THE_HIGH_GROUND_SCENARIO
      );
      assert.equal(res.ok, true, res.ok ? "" : res.reason);
      assert.equal(res.state.scenarioState?.postDeploySecret?.completedSides.south, true);
    }

    // Step 13 (XI. The High Ground): Highest-Z control favors +7.5" South over +2.5" North, Diving Charge eligible
    {
      const st = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[12],
        currentState: stepState(12),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      const objs = THE_HIGH_GROUND_SCENARIO.evaluateObjectives(st, ruleset);
      const obj3 = objs.find((o) => o.objectiveId === "obj_3")!;
      assert.equal(obj3.controlledBy, "south", '+7.5" Belfry Crown must override +2.5" Nave control');

      const st1Id = bench.tourSteps[12].actorId;
      const ht1Id = bench.tourSteps[12].focusTargetId!;
      const dive = checkDivingChargeEligibility(st, ruleset, st1Id, {
        dropInches: 5.0,
        fallLandingPos: { x: 16.8, y: 20.65 },
        fallLandingZ: 2.5,
        chargerRot: 0,
        forceChargeContext: true,
      });
      assert.equal(dive.eligible, true);
      assert.ok(dive.targetIdsWithinMelee.includes(ht1Id));
    }

    // Step 14 (XII. Great War): To the Death! (0 Morale), 0 Deeds (Envy suppressed) & exact Ducat/Glory bounty kill
    {
      const st = prepareBenchStateForTourStep({
        bench,
        step: bench.tourSteps[13],
        currentState: stepState(13),
        ruleset,
        canPreserveChain: false,
        seed: 42,
      });
      assert.equal(GREAT_WAR_SCENARIO.moraleEnabled, false);
      assert.deepEqual(st.scenarioState?.activeDeedIds, []);
      const ehkId = bench.tourSteps[13].actorId;
      const hpId = bench.tourSteps[13].focusTargetId!;
      const hpProf = st.rosters.north.profiles.find((p) => p.id === hpId)!;
      const expectedBounty = computeGreatWarUnitBounty(st, ruleset, hpProf);
      assert.ok(expectedBounty.glory >= 2, "High-Glory target should include >= 2 Glory");
      assert.equal(
        expectedBounty.vp,
        Math.ceil(expectedBounty.ducats / 10) + expectedBounty.glory * 3
      );

      const hellblade = extractUnitCombatActions(st, ruleset, ehkId).find(
        (a) => a.actionMode === "fight" && a.sourceId === "eq_hellblade"
      )!;
      let kill = applyMatchAction(
        st,
        {
          type: "declare_attack",
          side: "south",
          unitId: ehkId,
          actionKey: hellblade.actionKey,
          targetUnitId: hpId,
          multiStep: true,
          manualActionDice: [6, 5, 4],
          manualInjuryDice: [6, 6, 5],
        },
        ruleset,
        GREAT_WAR_SCENARIO
      );
      assert.equal(kill.ok, true, kill.ok ? "" : kill.reason);
      if (kill.state.pendingReaction?.kind === "combat_pre_injury") {
        kill = applyMatchAction(
          kill.state,
          {
            type: "resolve_combat_pre_injury",
            side: "south",
            reactionId: kill.state.pendingReaction.id,
            manualInjuryDice: [6, 6, 5],
          },
          ruleset,
          GREAT_WAR_SCENARIO
        );
        assert.equal(kill.ok, true, kill.ok ? "" : kill.reason);
      }
      assert.equal(kill.state.units[hpId]?.flags.includes("ooa"), true);
      assert.equal(kill.state.vp.south, expectedBounty.vp);
      assert.equal(kill.state.deedsVp.south, 0);
    }
  });

  it("5. preserves 0 circular imports across src/rulesets/v1_0/** and src/importers/** and zero user-facing 'AI' branding in scenarios7d.ts", () => {
    const sc7dSrc = fs
      .readFileSync(
        path.resolve("src/rulesets/v1_0/provingGrounds/scenarios7d.ts"),
        "utf8"
      )
      .replace(/^\uFEFF/, "");
    assert.equal(
      /\bAI\b/.test(sc7dSrc),
      false,
      'scenarios7d.ts must not contain user-facing "AI" branding'
    );

    const roots = [
      path.resolve("src/rulesets/v1_0"),
      path.resolve("src/importers"),
    ];
    const barrelExclusions = new Set([path.resolve("src/rulesets/v1_0/index.ts")]);
    const allFiles: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (
          ent.isFile() &&
          ent.name.endsWith(".ts") &&
          !barrelExclusions.has(path.resolve(full))
        ) {
          allFiles.push(full);
        }
      }
    };
    roots.forEach(walk);
    const fileSet = new Set(allFiles.map((f) => path.resolve(f)));
    const adj = new Map<string, string[]>();
    const importRe =
      /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+["'](\.[^"']+)["']/g;
    for (const file of allFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(src)) !== null) {
        const base = path.resolve(path.dirname(file), m[1]);
        const candidates = [base, `${base}.ts`, path.join(base, "index.ts")];
        const hit = candidates.find((c) => fileSet.has(c));
        if (hit) deps.push(hit);
      }
      adj.set(path.resolve(file), deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string, stack: string[]) => {
      visiting.add(node);
      for (const nxt of adj.get(node) ?? []) {
        if (visiting.has(nxt)) {
          assert.fail(
            `Circular import detected: ${[...stack, nxt]
              .map((p) => path.relative(process.cwd(), p))
              .join(" -> ")}`
          );
        }
        if (!visited.has(nxt)) dfs(nxt, [...stack, nxt]);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const f of allFiles) {
      if (!visited.has(f)) dfs(f, [f]);
    }
  });
});
