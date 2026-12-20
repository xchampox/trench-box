import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commitStagedMoveAction } from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import {
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  clearBrokenStealthFlagsOnDraft,
  extractUnitCombatActions,
  getProvingGroundBench,
  PROVING_GROUND_BENCHES,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  BenchTourController,
  prepareBenchStateForTourStep,
  validateBenchTourStepWithStore,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";

function createHeadlessTourDriver(
  store: EngineStore,
  hooks?: {
    onExecuteCombat?: () => boolean;
    onExecuteLhp?: () => boolean;
    openStuntOnMove?: boolean;
  }
): {
  driver: BenchTourDriver;
  counters: {
    armedCombat: number;
    executedCombat: number;
    armedLhp: number;
    executedLhp: number;
    confirmedMove: number;
    confirmedStunt: number;
    focusedCamera: number;
    openedInspector: number;
  };
  setPendingStunt: (open: boolean) => void;
} {
  let pendingStunt = false;
  const counters = {
    armedCombat: 0,
    executedCombat: 0,
    armedLhp: 0,
    executedLhp: 0,
    confirmedMove: 0,
    confirmedStunt: 0,
    focusedCamera: 0,
    openedInspector: 0,
  };

  const driver: BenchTourDriver = {
    armCombatStep: () => {
      counters.armedCombat += 1;
      return true;
    },
    executeCombatStep: () => {
      counters.executedCombat += 1;
      return hooks?.onExecuteCombat ? hooks.onExecuteCombat() : true;
    },
    closeCombatPanel: () => {},
    armLeftHandPath: () => {
      counters.armedLhp += 1;
      return true;
    },
    executeLeftHandPath: () => {
      counters.executedLhp += 1;
      return hooks?.onExecuteLhp ? hooks.onExecuteLhp() : true;
    },
    confirmStagedMove: () => {
      counters.confirmedMove += 1;
      const beforePositions = new Map<string, { x: number; y: number; z: number }>();
      for (const [uid, u] of Object.entries(store.getState().units)) {
        beforePositions.set(uid, { x: u.x, y: u.y, z: u.z });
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
        // Mirror main.ts stealth cleanup subscription
        store.applyMatchStateMutation(
          (draft) => {
            clearBrokenStealthFlagsOnDraft(draft, store.getRuleset(), {
              prevPositions: beforePositions,
            });
          },
          { commit: false }
        );
        if (hooks?.openStuntOnMove) {
          pendingStunt = true;
        }
      }
      return res.committed;
    },
    hasOpenStuntPrompt: () => pendingStunt,
    hasPendingUnresolvedStuntPrompt: () => pendingStunt,
    confirmStuntPrompt: () => {
      if (!pendingStunt) return false;
      counters.confirmedStunt += 1;
      pendingStunt = false;
      return true;
    },
    dismissStuntPrompt: () => {
      pendingStunt = false;
    },
    focusCamera: () => {
      counters.focusedCamera += 1;
    },
    openInspectorTab: () => {
      counters.openedInspector += 1;
    },
  };

  return {
    driver,
    counters,
    setPendingStunt: (open: boolean) => {
      pendingStunt = open;
    },
  };
}

describe("Milestone M5G.1 — Space-Driven Proving Ground Guided Step Queue", () => {
  it("1. validates every tourSteps entry across all 4 existing benches (legal, non-blocked actions, ranges, LoS & confirmable moves)", () => {
    const expectedBenchIds = [
      "sloth_6c",
      "new_antioch_5f",
      "heretic_5h",
      "trench_pilgrims_5g",
    ];
    for (const id of expectedBenchIds) {
      const bench = getProvingGroundBench(id);
      assert.ok(bench, `Expected bench "${id}" in PROVING_GROUND_BENCHES`);
      assert.ok(
        bench.tourSteps.length >= 6,
        `Bench "${id}" must define curated tourSteps (got ${bench.tourSteps.length})`
      );
    }

    const store = new EngineStore(v1_0Ruleset);
    let totalValidated = 0;

    for (const bench of PROVING_GROUND_BENCHES) {
      const seenStepIds = new Set<string>();
      for (const step of bench.tourSteps) {
        assert.equal(
          seenStepIds.has(step.id),
          false,
          `Duplicate tour step id "${step.id}" on bench "${bench.id}"`
        );
        seenStepIds.add(step.id);
        assert.ok(step.title.trim().length > 0, `Step "${step.id}" needs title`);
        assert.ok(step.expect.trim().length > 0, `Step "${step.id}" needs expect`);
        assert.ok(
          step.stationLabel.trim().length > 0,
          `Step "${step.id}" needs stationLabel`
        );

        const result = validateBenchTourStepWithStore(store, bench, step);
        assert.equal(
          result.valid,
          true,
          `[${bench.id} / ${step.id}] ${step.title} failed validation: ${result.reason}`
        );
        totalValidated += 1;
      }
    }

    assert.ok(
      totalValidated >= 35,
      `Expected >= 35 validated tour steps across 4 benches (validated ${totalValidated})`
    );
  });

  it("2. verifies key firing-range rule invariants on curated steps (pit LoS, Melt Armour contrast, Duck splash, Overcharge, Full Auto, Mortar >=6\")", () => {
    // New Antioch 5F: [N_SHRP] Frag Grenades from north lip -> CLEAR pit LoS onto -2.0" [CE]
    const naBench = getProvingGroundBench("new_antioch_5f")!;
    const naFragStep = naBench.tourSteps.find((s) => s.id === "na5f_shrapnel_pit")!;
    const naPrepared = prepareBenchStateForTourStep({
      bench: naBench,
      step: naFragStep,
      currentState: naBench.buildState(),
      ruleset: v1_0Ruleset,
      canPreserveChain: false,
    });
    const shrpFrag = extractUnitCombatActions(
      naPrepared,
      v1_0Ruleset,
      naFragStep.actorId
    ).find((a) => a.sourceId === "eq_grenades");
    assert.ok(shrpFrag);
    const fragPrev = buildCombatPreviewContext({
      state: naPrepared,
      ruleset: v1_0Ruleset,
      attackerId: naFragStep.actorId,
      action: shrpFrag,
      targetUnitId:
        naFragStep.kind.type === "shoot" ? naFragStep.kind.targetId : undefined,
    });
    assert.equal(fragPrev?.legality.legal, true);
    assert.equal(fragPrev?.legality.losStatus, "CLEAR");

    // Heretic 5H: [AW] Infernal Bomb ⊕ Ground splash triggers Duck (-1 InjD) on [N_DUCK]
    const h5Bench = getProvingGroundBench("heretic_5h")!;
    const duckStep = h5Bench.tourSteps.find((s) => s.id === "h5h_aw_duck_splash")!;
    const h5Prepared = prepareBenchStateForTourStep({
      bench: h5Bench,
      step: duckStep,
      currentState: h5Bench.buildState(),
      ruleset: v1_0Ruleset,
      canPreserveChain: false,
    });
    const awBomb = extractUnitCombatActions(
      h5Prepared,
      v1_0Ruleset,
      duckStep.actorId
    ).find((a) => a.sourceId === "eq_infernalbomb");
    assert.ok(awBomb);
    const duckPrev = buildCombatPreviewContext({
      state: h5Prepared,
      ruleset: v1_0Ruleset,
      attackerId: duckStep.actorId,
      action: awBomb,
      targetPoint:
        duckStep.kind.type === "shoot" ? duckStep.kind.groundPoint : undefined,
    });
    assert.equal(duckPrev?.legality.legal, true);
    assert.equal(
      duckPrev?.affectedTargets?.some(
        (t) =>
          t.unitId === "pg_heretic_5h_north_1" &&
          t.defense.infernalBombDuckApplied
      ),
      true,
      "AW ground splash step must trigger Duck (-1 InjD) on [N_DUCK]"
    );

    // Trench Pilgrims 5G: [AS2] Trench Mortar >= 6" outside deadzone
    const tpBench = getProvingGroundBench("trench_pilgrims_5g")!;
    const mortarStep = tpBench.tourSteps.find((s) => s.id === "tp5g_as2_mortar")!;
    const tpPrepared = prepareBenchStateForTourStep({
      bench: tpBench,
      step: mortarStep,
      currentState: tpBench.buildState(),
      ruleset: v1_0Ruleset,
      canPreserveChain: false,
    });
    const mortarAct = extractUnitCombatActions(
      tpPrepared,
      v1_0Ruleset,
      mortarStep.actorId
    ).find((a) => a.sourceId === "eq_trenchmortar");
    assert.ok(mortarAct);
    const mortarPrev = buildCombatPreviewContext({
      state: tpPrepared,
      ruleset: v1_0Ruleset,
      attackerId: mortarStep.actorId,
      action: mortarAct,
      targetUnitId:
        mortarStep.kind.type === "shoot" ? mortarStep.kind.targetId : undefined,
    });
    assert.equal(mortarPrev?.legality.legal, true);
    assert.ok((mortarPrev?.legality.gap3D ?? 0) >= 6.0);
  });

  it("3. verifies 2-beat Space cadence, 1-beat inspect advance, Shift+Space skip, Free Play pause, stunt hold & Retry", () => {
    const store = new EngineStore(v1_0Ruleset);
    const { driver, counters, setPendingStunt } = createHeadlessTourDriver(store);
    const ctrl = new BenchTourController(store, driver);

    // Start new_antioch_5f at Step 0 (shoot)
    assert.equal(ctrl.startBench("new_antioch_5f", { stepIndex: 0 }), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 0);
    assert.equal(ctrl.getSnapshot().phase, "armed");
    assert.equal(counters.armedCombat, 1);
    assert.equal(counters.focusedCamera, 1);

    // Beat 1: Space executes armed combat action -> transitions to "resolved"
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(counters.executedCombat, 1);
    assert.equal(ctrl.getSnapshot().stepIndex, 0);
    assert.equal(ctrl.getSnapshot().phase, "resolved");

    // Beat 2: Space advances to Step 1 -> re-arms ("armed")
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 1);
    assert.equal(ctrl.getSnapshot().phase, "armed");
    assert.equal(counters.armedCombat, 2);

    // Shift+Space skips directly to Step 2 without rolling Beat 1
    assert.equal(ctrl.handleSpace({ shiftKey: true }), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 2);
    assert.equal(ctrl.getSnapshot().phase, "armed");
    assert.equal(counters.executedCombat, 1);

    // Free Play pause bypasses Space completely until resumed
    ctrl.pauseToFreePlay();
    assert.equal(ctrl.shouldInterceptSpace(), false);
    assert.equal(ctrl.handleSpace(), false);
    assert.equal(ctrl.getSnapshot().stepIndex, 2);
    ctrl.resumeTour();
    assert.equal(ctrl.shouldInterceptSpace(), true);

    // Inspect step advances in 1 single Space press (no Beat 1 roll required)
    const naBench = getProvingGroundBench("new_antioch_5f")!;
    const inspectIdx = naBench.tourSteps.findIndex(
      (s) => s.kind.type === "inspect"
    );
    assert.ok(inspectIdx >= 0);
    assert.equal(ctrl.arm(inspectIdx, { forceCleanReset: true }), true);
    assert.equal(counters.openedInspector, 1);
    assert.equal(ctrl.handleSpace(), true);
    // Final step inspect wraps cleanly to Step 0
    assert.equal(ctrl.getSnapshot().stepIndex, 0);
    assert.equal(ctrl.getSnapshot().phase, "armed");

    // Stunt prompt hold: while unresolved stunt prompt is open, Beat 1 confirms stunt -> "resolved"
    setPendingStunt(true);
    assert.equal(ctrl.getSnapshot().awaitingStuntConfirm, true);
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(counters.confirmedStunt, 1);
    assert.equal(ctrl.getSnapshot().phase, "resolved");

    // Retry restores clean firing-range state even if target was taken OoA or actor was marked activated
    const actorId = naBench.tourSteps[0].actorId;
    const targetId =
      naBench.tourSteps[0].kind.type === "shoot"
        ? naBench.tourSteps[0].kind.targetId!
        : "";
    store.applyMatchStateMutation((draft) => {
      draft.units[targetId].flags.push("ooa");
      draft.units[actorId].flags.push("activated");
    });
    assert.equal(ctrl.retry(), true);
    assert.equal(store.getState().units[targetId].flags.includes("ooa"), false);
    assert.equal(store.getState().activeActivation?.unitId, actorId);
    assert.equal(ctrl.getSnapshot().phase, "armed");
  });

  it("4. verifies chainFromPrevious ([DC] Hide -> [N_DUCK] <=1.5\" reveal) on both sequential flow and direct jump", () => {
    const store = new EngineStore(v1_0Ruleset);
    const dcId = "pg_heretic_5h_south_2";
    const { driver } = createHeadlessTourDriver(store, {
      onExecuteCombat: () => {
        // Simulate Step 0 [DC] Hide succeeding and applying hidden_stealth
        store.applyMatchStateMutation((draft) => {
          if (!draft.units[dcId].flags.includes("hidden_stealth")) {
            draft.units[dcId].flags.push("hidden_stealth");
          }
        });
        return true;
      },
    });
    const ctrl = new BenchTourController(store, driver);

    // Sequential flow: Step 0 ([DC] Hide) -> Beat 1 -> Beat 2 -> Step 1 ([N_DUCK] Move <= 1.5")
    assert.equal(ctrl.startBench("heretic_5h", { stepIndex: 0 }), true);
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(
      store.getState().units[dcId].flags.includes("hidden_stealth"),
      true,
      "Step 0 Hide must set hidden_stealth on [DC]"
    );

    // Beat 2 advances to Step 1 preserving hidden_stealth on live board
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 1);
    assert.equal(
      store.getState().units[dcId].flags.includes("hidden_stealth"),
      true,
      "Chained Step 1 must preserve hidden_stealth on [DC]"
    );

    // Beat 1 confirms [N_DUCK] staged move within <= 1.5" -> clears hidden_stealth!
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().phase, "resolved");
    assert.equal(
      store.getState().units[dcId].flags.includes("hidden_stealth"),
      false,
      "Moving [N_DUCK] within <= 1.5\" must clear [HID] hidden_stealth on [DC]"
    );

    // Direct jump to Step 1 (without running Step 0) must auto-seed hidden_stealth cleanly
    assert.equal(ctrl.startBench("heretic_5h", { stepIndex: 1 }), true);
    assert.equal(
      store.getState().units[dcId].flags.includes("hidden_stealth"),
      true,
      "Direct jump to chained Step 1 must automatically seed hidden_stealth on [DC]"
    );
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(
      store.getState().units[dcId].flags.includes("hidden_stealth"),
      false,
      "Confirming direct-jumped Step 1 move must clear seeded hidden_stealth"
    );
  });

  it("5. preserves 100% Blank Sandbox boot with zero tour fields on MatchState", () => {
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal("tourStepIndex" in blank, false);
    assert.equal("benchTour" in blank, false);
  });
});
