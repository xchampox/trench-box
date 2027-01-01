import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import type { CanvasAnimationSpec } from "../src/engine/canvas/canvasAnimations";
import { nextDeterministicMatchRng } from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState } from "../src/engine/types";
import {
  applyMatchAction,
  ensureSupplyRaidData,
  executeV1DivingCharge,
  extractUnitCombatActions,
  getProvingGroundBench,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  PROVING_GROUND_BENCHES,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
  type ProvingGroundTourStep,
} from "../src/rulesets/v1_0";
import {
  ActivationReplayController,
  computeTapeWorldBounds,
  shallowCloneReplayState,
  type ActivationReplayCanvasAdapter,
} from "../src/ui/activationReplay";
import {
  BenchTourController,
  prepareBenchStateForTourStep,
  prepareBenchStateWithActivationDiff,
  validateBenchTourStepWithStore,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";
import {
  getEffectiveFxSpeedMode,
  getFxDurationMultiplier,
  getFxSpeedMode,
  getTransientFxSpeedOverride,
  resetFxSpeedController,
  setFxSpeedMode,
} from "../src/ui/fxSpeed";
import {
  ShowcaseAutoPlayer,
  shouldAutoLaunchShowcaseFromUrl,
} from "../src/ui/showcaseAutoPlayer";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";
import { formatProvingGroundBenchSummary } from "../src/ui/welcomeOverlay";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function createFakeTimerHarness() {
  let nextId = 1;
  const tasks = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      tasks.set(id, { fn, ms });
      return id;
    },
    clearTimer: (handle: unknown) => {
      if (typeof handle === "number") {
        tasks.delete(handle);
      }
    },
    pendingCount: () => tasks.size,
    flushNext: () => {
      const first = tasks.entries().next();
      if (first.done) return false;
      const [id, entry] = first.value;
      tasks.delete(id);
      entry.fn();
      return true;
    },
    flushAll: (maxSteps = 40) => {
      let ran = 0;
      while (ran < maxSteps && tasks.size > 0) {
        const first = tasks.entries().next();
        if (first.done) break;
        const [id, entry] = first.value;
        tasks.delete(id);
        entry.fn();
        ran += 1;
      }
      return ran;
    },
  };
}

function createMockReplayCanvas(): ActivationReplayCanvasAdapter & {
  displayHistory: Array<MatchState | null>;
  enqueuedBatches: CanvasAnimationSpec[][];
  focusBoundsCalls: Array<{
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }>;
  clearCount: number;
  renderCount: number;
  currentDisplayState: MatchState | null;
} {
  let current: MatchState | null = null;
  const displayHistory: Array<MatchState | null> = [];
  const enqueuedBatches: CanvasAnimationSpec[][] = [];
  const focusBoundsCalls: Array<{
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }> = [];
  let clearCount = 0;
  let renderCount = 0;
  return {
    displayHistory,
    enqueuedBatches,
    focusBoundsCalls,
    get clearCount() {
      return clearCount;
    },
    get renderCount() {
      return renderCount;
    },
    get currentDisplayState() {
      return current;
    },
    setReplayDisplayState(state: MatchState | null) {
      current = state;
      displayHistory.push(state);
    },
    isReplayDisplayActive() {
      return current !== null;
    },
    clearAllAnimations() {
      clearCount += 1;
    },
    enqueueAnimations(specs: readonly CanvasAnimationSpec[]) {
      enqueuedBatches.push([...specs]);
      return specs.length;
    },
    requestRender() {
      renderCount += 1;
    },
    focusWorldBounds(bounds) {
      focusBoundsCalls.push(bounds);
    },
  };
}

function findActionForStep(
  state: MatchState,
  actorId: string,
  kind: ProvingGroundTourStep["kind"]
) {
  const acts = extractUnitCombatActions(state, v1_0Ruleset, actorId, {
    ignoreActivationLocks: state.activeActivation?.unitId !== actorId,
  });
  if (kind.type === "spell") {
    return (
      acts.find(
        (a) =>
          a.actionMode === "spell" &&
          a.sourceId.toLowerCase() === kind.spellId.toLowerCase() &&
          (kind.sinTier === undefined || a.sinCostFixed === kind.sinTier)
      ) ??
      acts.find(
        (a) => a.sourceId.toLowerCase() === kind.spellId.toLowerCase()
      ) ??
      null
    );
  }
  if (kind.type === "melee") {
    return (
      acts.find(
        (a) =>
          a.actionMode === "fight" &&
          a.sourceId.toLowerCase() === (kind.weaponId ?? "").toLowerCase()
      ) ?? null
    );
  }
  if (kind.type === "shoot") {
    return (
      acts.find(
        (a) =>
          a.actionMode === "shoot" &&
          a.sourceId.toLowerCase() === (kind.weaponId ?? "").toLowerCase()
      ) ?? null
    );
  }
  return null;
}

describe("Milestone M7F.5b — Zero-MatchState Activation Replay, Deterministic FX Showcase & Auto-Play Screensaver", () => {
  it("1. preserves bare `/` blank boot invariant and opt-in `?showcase=1` query detection", () => {
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);

    assert.equal(shouldAutoLaunchShowcaseFromUrl(""), false);
    assert.equal(shouldAutoLaunchShowcaseFromUrl("?demo=1"), false);
    assert.equal(shouldAutoLaunchShowcaseFromUrl("?bench=fx_showcase"), false);
    assert.equal(shouldAutoLaunchShowcaseFromUrl("?showcase=1"), true);
    assert.equal(shouldAutoLaunchShowcaseFromUrl("?showcase=true"), true);

    // Global bench count is 10 while Faction benches remain strictly 7 (38 groups, 113 steps)
    assert.equal(PROVING_GROUND_BENCHES.length, 10);
    assert.equal(listProvingGroundBenches().length, 10);
    const factionBenches = listFactionProvingGroundBenches();
    assert.equal(factionBenches.length, 7);
    const summary = formatProvingGroundBenchSummary(PROVING_GROUND_BENCHES);
    assert.equal(summary.benchCount, 7);
    assert.equal(summary.groupCount, 38);
    assert.equal(summary.stepCount, 113);

    const showcase = getProvingGroundBench("fx_showcase");
    assert.ok(showcase, "fx_showcase must be registered");
    assert.equal(showcase.benchCategory, "showcase");
    assert.equal(showcase.preserveDeterministicSeeds, true);
    assert.equal(showcase.tourSteps.length, 8);
  });

  it("2. ActivationReplayController records dual slots (preserving lastBotActivationTape across human start_activation), plays back at 1x over global instant mode without mutating store or Undo, and cancels immediately", () => {
    resetFxSpeedController({ hasWindow: false });
    assert.equal(getFxSpeedMode(), "instant");
    assert.equal(getFxDurationMultiplier(), 0);

    const store = new EngineStore(v1_0Ruleset);
    const showcase = getProvingGroundBench("fx_showcase")!;
    const baseState = showcase.tourSteps[2].buildStepState!();
    // Make North AI-controlled so North acts as Sparring Bot, South as Human
    baseState.matchConfig = {
      ...baseState.matchConfig!,
      controllers: { south: "human", north: "ai" },
    };
    store.replaceMatchState(baseState);
    const northUnitId = baseState.rosters.north.profiles[0].id;
    const southUnitId = baseState.rosters.south.profiles[0].id;

    const canvas = createMockReplayCanvas();
    const timers = createFakeTimerHarness();
    const replay = new ActivationReplayController({
      getRuleset: () => store.getRuleset(),
      getCanvas: () => canvas,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    // Beat 1 (Bot): start_activation
    const s0 = shallowCloneReplayState(store.getState());
    const rStartBot = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "north", unitId: northUnitId },
      v1_0Ruleset
    );
    assert.equal(rStartBot.ok, true);
    store.replaceMatchState(rStartBot.state);
    replay.recordTransition({ prev: s0, next: store.getState() });

    // Beat 2 (Bot): move_unit
    const s1 = shallowCloneReplayState(store.getState());
    const rMoveBot = applyMatchAction(
      store.getState(),
      {
        type: "move_unit",
        side: "north",
        unitId: northUnitId,
        mode: "move",
        x: 18.0,
        y: 13.8,
        z: 0,
      },
      v1_0Ruleset
    );
    assert.equal(rMoveBot.ok, true);
    store.replaceMatchState(rMoveBot.state);
    replay.recordTransition({ prev: s1, next: store.getState() });

    // Beat 3 (Bot): end_activation
    const s2 = shallowCloneReplayState(store.getState());
    const rEndBot = applyMatchAction(
      store.getState(),
      { type: "end_activation", side: "north", unitId: northUnitId },
      v1_0Ruleset
    );
    assert.equal(rEndBot.ok, true);
    store.replaceMatchState(rEndBot.state);
    replay.recordTransition({ prev: s2, next: store.getState() });

    const botTapeBeforeHuman = replay.getLastBotActivationTape();
    assert.ok(botTapeBeforeHuman, "Bot activation tape must be recorded");
    assert.equal(botTapeBeforeHuman.actorUnitId, northUnitId);
    assert.equal(botTapeBeforeHuman.controller, "bot");
    assert.equal(botTapeBeforeHuman.beats.length, 1);
    assert.strictEqual(
      botTapeBeforeHuman.initialState.terrain,
      s0.terrain,
      "Replay snapshots must shallow-share immutable terrain arrays"
    );

    // Human starts their own activation -> lastBotActivationTape MUST remain preserved!
    const s3 = shallowCloneReplayState(store.getState());
    const rStartHuman = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: southUnitId },
      v1_0Ruleset
    );
    assert.equal(rStartHuman.ok, true);
    store.replaceMatchState(rStartHuman.state);
    replay.recordTransition({ prev: s3, next: store.getState() });

    const botTapeAfterHuman = replay.getLastBotActivationTape();
    assert.ok(
      botTapeAfterHuman && botTapeAfterHuman.id === botTapeBeforeHuman.id,
      "lastBotActivationTape must survive human start_activation"
    );

    // Snapshot live store state & undo count before playback
    const undoBefore = store.getUndoCount();
    const liveRevBefore = store.getStateRevision();
    const liveJsonBefore = JSON.stringify(store.getState());

    const bounds = computeTapeWorldBounds(botTapeAfterHuman);
    assert.ok(bounds && bounds.maxY > bounds.minY);

    // Play Bot activation replay while global fxSpeed is "instant" -> transient 1x override active!
    const started = replay.playLastBotActivation();
    assert.equal(started, true);
    assert.equal(replay.isPlaying(), true);
    assert.equal(getFxSpeedMode(), "instant", "User persisted mode remains instant");
    assert.equal(getTransientFxSpeedOverride(), "1x");
    assert.equal(getEffectiveFxSpeedMode(), "1x");
    assert.equal(getFxDurationMultiplier(), 1);
    assert.equal(canvas.isReplayDisplayActive(), true);
    assert.equal(canvas.focusBoundsCalls.length, 1);

    // Step through intro hold + beat 0 + aftermath hold
    assert.equal(timers.flushNext(), true);
    assert.ok(
      canvas.enqueuedBatches.some((b) =>
        b.some((sp) => sp.kind === "ground_slide" && sp.unitId === northUnitId)
      ),
      "Replay beat must emit ground_slide FX for Bot move"
    );

    // Flush final aftermath hold -> replay finishes and restores instant mode + clears display state
    assert.equal(timers.flushNext(), true);
    assert.equal(replay.isPlaying(), false);
    assert.equal(canvas.isReplayDisplayActive(), false);
    assert.equal(getTransientFxSpeedOverride(), null);
    assert.equal(getFxSpeedMode(), "instant");
    assert.equal(getFxDurationMultiplier(), 0);

    // Verify zero mutations to live store or Ctrl+Z undo stack
    assert.equal(store.getUndoCount(), undoBefore);
    assert.equal(store.getStateRevision(), liveRevBefore);
    assert.equal(JSON.stringify(store.getState()), liveJsonBefore);

    // Verify immediate cancellation mid-playback restores live state & clears pending timers
    assert.equal(replay.playLastBotActivation(), true);
    assert.equal(timers.pendingCount() > 0, true);
    assert.equal(replay.stopReplay(), true);
    assert.equal(replay.isPlaying(), false);
    assert.equal(timers.pendingCount(), 0);
    assert.equal(canvas.isReplayDisplayActive(), false);
    assert.equal(getTransientFxSpeedOverride(), null);
  });

  it("3. validates all 8 fx_showcase stations (loadouts, tour steps, followUps) and deterministic v1.1 outcomes", () => {
    const bench = getProvingGroundBench("fx_showcase")!;
    const store = new EngineStore(v1_0Ruleset);

    for (const step of bench.tourSteps) {
      const check = validateBenchTourStepWithStore(store, bench, step);
      assert.equal(
        check.valid,
        true,
        `[${step.id}] failed validation: ${check.reason}`
      );
    }

    // Station 1: 3-Sin Burning Inferno -> remote DEMONIC donors -> Stage A combat_scatter -> Stage B auto_pick -> OoA/Down
    {
      const step = bench.tourSteps[0];
      assert.equal(step.interactiveMultiStep, true);
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const act = findActionForStep(st, step.actorId, step.kind)!;
      const r1 = startMultiStepCombatSubAttack({
        state: st,
        ruleset: v1_0Ruleset,
        attackerId: step.actorId,
        action: act,
        targetUnitId: (step.kind as { targetId?: string }).targetId ?? null,
        autoDrainSteps: false,
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.stage, "combat_scatter");
      let r2 = resolveMultiStepCombatScatter({
        state: r1.state,
        ruleset: v1_0Ruleset,
        mode: "auto_pick",
        autoDrainSteps: true,
      });
      if (r2.ok && r2.stage === "combat_pre_injury") {
        r2 = resolveMultiStepCombatPreInjury({
          state: r2.state,
          ruleset: v1_0Ruleset,
          autoDrainSteps: true,
        });
      }
      assert.equal(r2.ok, true);
      const log = r2.committedLogEntry ?? r2.state.combatLog?.[0];
      assert.ok(log && log.targets.length >= 2);
      assert.ok(
        log.targets.some((t) => /out of action/i.test(t.outcomeLabel)),
        "Station 1 Burning Inferno scatter must take at least 1 target Out of Action"
      );
    }

    // Station 2: Left-Hand Path void_blink_swap onto +3.0" deck
    {
      const step = bench.tourSteps[1];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const dest = (step.kind as { destination: { x: number; y: number; z: number } }).destination;
      const res = applyMatchAction(
        st,
        {
          type: "cast_left_hand_path",
          side: "south",
          unitId: step.actorId,
          actionKind: "move",
          x: dest.x,
          y: dest.y,
          z: dest.z,
        },
        v1_0Ruleset
      );
      assert.equal(res.ok, true);
      assert.equal(res.state.units[step.actorId].z, 3.0);
      const fx = translateMatchStateTransitionToFx({
        prev: st,
        next: res.state,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        fx.some((sp) => sp.kind === "void_blink_swap" && sp.unitId === step.actorId),
        "Station 2 must emit void_blink_swap FX"
      );
    }

    // Station 3: Light of Samael slams [YT1] flush into the +3.0" Ramped Earthwork Bastion South face (blocking ΔZ > +1.0" ladder/wall knockback)
    {
      const step = bench.tourSteps[2];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const tgtId = (step.kind as { targetId: string }).targetId;
      const act = findActionForStep(st, step.actorId, step.kind)!;
      const r1 = startMultiStepCombatSubAttack({
        state: st,
        ruleset: v1_0Ruleset,
        attackerId: step.actorId,
        action: act,
        targetUnitId: tgtId,
        autoDrainSteps: true,
      });
      assert.equal(r1.ok, true);
      const afterTgt = r1.state.units[tgtId];
      assert.ok(
        afterTgt &&
          !afterTgt.flags.includes("ooa") &&
          afterTgt.y > 15.5 &&
          afterTgt.y <= 16.35 &&
          afterTgt.z === 0,
        `Station 3 Light of Samael must slam [YT1] flush against the +3.0" bastion face (got y=${afterTgt?.y}, z=${afterTgt?.z})`
      );
      assert.equal(
        /NO_ROLL/.test(r1.toastMessage ?? ""),
        false,
        `Station 3 toast must not leak raw NO_ROLL enum (got "${r1.toastMessage}")`
      );
      assert.match(
        r1.toastMessage ?? "",
        /Pushed .*stopped by terrain/i,
        `Station 3 toast must include forced-move stop telemetry (got "${r1.toastMessage}")`
      );
    }

    // Station 4: Part 1 +5.0" Diving Charge FAIL -> OoA; Part 2 12+ CRITICAL Executioner's Axe CLEAVE -> OoA
    {
      const step = bench.tourSteps[3];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const pseudo = { ...st, rngCursor: Math.max(0, Math.trunc(st.rngCursor ?? 0)) };
      const rng = nextDeterministicMatchRng(pseudo, `stunt_descent_${step.actorId}`);
      const diveOut = executeV1DivingCharge(
        st,
        v1_0Ruleset,
        step.actorId,
        { dropInches: 5.0, landingPos: { x: 18.0, y: 20.1 }, landingZ: 0 },
        { rng }
      );
      assert.ok(diveOut && !diveOut.passed && diveOut.addFlags.includes("ooa"));

      let st2 = structuredClone(st);
      st2.rngCursor = pseudo.rngCursor;
      st2.units[step.actorId].flags.push("ooa");
      st2.activeActivation = null;
      const fActor = step.followUp!.actorId!;
      const start2 = applyMatchAction(
        st2,
        { type: "start_activation", side: "south", unitId: fActor },
        v1_0Ruleset
      );
      assert.equal(start2.ok, true);
      const act2 = findActionForStep(start2.state, fActor, step.followUp!.kind)!;
      const yt2Id = (step.followUp!.kind as { targetId: string }).targetId;
      const r2 = startMultiStepCombatSubAttack({
        state: start2.state,
        ruleset: v1_0Ruleset,
        attackerId: fActor,
        action: act2,
        targetUnitId: yt2Id,
        autoDrainSteps: true,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.committedLogEntry?.actionOutcome, "CRITICAL");
      assert.equal(r2.state.units[yt2Id].flags.includes("ooa"), true);
    }

    // Station 5: Heavy Flamethrower destroys Supply Cache 1
    {
      const step = bench.tourSteps[4];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const act = findActionForStep(st, step.actorId, step.kind)!;
      const r1 = applyMatchAction(
        st,
        {
          type: "declare_attack",
          side: "south",
          unitId: step.actorId,
          actionKey: act.actionKey,
          targetScenarioMarkerId: "sr_cache_1",
        },
        v1_0Ruleset
      );
      assert.equal(r1.ok, true);
      const srAfter = ensureSupplyRaidData(r1.state, v1_0Ruleset);
      const cache1 = srAfter.caches.find((c) => c.id === "sr_cache_1");
      assert.ok(
        cache1 && cache1.intact === false,
        "Station 5 must destroy sr_cache_1"
      );
    }

    // Station 6: Part 1 Broken Crown (+1 Infection) + Plague Blade OoA; Part 2 Bereaved Putrid Shotgun OoA
    {
      const step = bench.tourSteps[5];
      const prep = prepareBenchStateWithActivationDiff({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      assert.ok(prep.preActivationState);
      const yt1Id = (step.kind as { targetId: string }).targetId;
      assert.equal(
        (prep.state.units[yt1Id].markers.infection ?? 0) -
          (prep.preActivationState!.units[yt1Id].markers.infection ?? 0),
        1,
        "Station 6 Broken Crown must place +1 Infection on adjacent [YT1]"
      );
      const act1 = findActionForStep(prep.state, step.actorId, step.kind)!;
      const r1 = startMultiStepCombatSubAttack({
        state: prep.state,
        ruleset: v1_0Ruleset,
        attackerId: step.actorId,
        action: act1,
        targetUnitId: yt1Id,
        autoDrainSteps: true,
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.state.units[yt1Id].flags.includes("ooa"), true);

      let st2 = r1.state;
      const end1 = applyMatchAction(
        st2,
        { type: "end_activation", side: "south", unitId: step.actorId },
        v1_0Ruleset
      );
      if (end1.ok) st2 = end1.state;
      const fActor = step.followUp!.actorId!;
      const start2 = applyMatchAction(
        st2,
        { type: "start_activation", side: "south", unitId: fActor },
        v1_0Ruleset
      );
      assert.equal(start2.ok, true);
      const act2 = findActionForStep(start2.state, fActor, step.followUp!.kind)!;
      const yt2Id = (step.followUp!.kind as { targetId: string }).targetId;
      const r2 = startMultiStepCombatSubAttack({
        state: start2.state,
        ruleset: v1_0Ruleset,
        attackerId: fActor,
        action: act2,
        targetUnitId: yt2Id,
        autoDrainSteps: true,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.state.units[yt2Id].flags.includes("ooa"), true);
    }

    // Station 7: Part 1 Holy Grenade Hit; Part 2 Incendiary Grenades FUMBLE (2)
    {
      const step = bench.tourSteps[6];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const act1 = findActionForStep(st, step.actorId, step.kind)!;
      const r1 = startMultiStepCombatSubAttack({
        state: st,
        ruleset: v1_0Ruleset,
        attackerId: step.actorId,
        action: act1,
        targetUnitId: (step.kind as { targetId: string }).targetId,
        autoDrainSteps: true,
      });
      assert.equal(r1.ok, true);
      assert.ok(
        r1.committedLogEntry?.actionOutcome === "SUCCESS" ||
          r1.committedLogEntry?.actionOutcome === "CRITICAL"
      );

      let st2 = r1.state;
      const end1 = applyMatchAction(
        st2,
        { type: "end_activation", side: "south", unitId: step.actorId },
        v1_0Ruleset
      );
      if (end1.ok) st2 = end1.state;
      const fActor = step.followUp!.actorId!;
      const start2 = applyMatchAction(
        st2,
        { type: "start_activation", side: "south", unitId: fActor },
        v1_0Ruleset
      );
      assert.equal(start2.ok, true);
      const act2 = findActionForStep(start2.state, fActor, step.followUp!.kind)!;
      const r2 = startMultiStepCombatSubAttack({
        state: start2.state,
        ruleset: v1_0Ruleset,
        attackerId: fActor,
        action: act2,
        targetUnitId: (step.followUp!.kind as { targetId: string }).targetId,
        autoDrainSteps: true,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.committedLogEntry?.actionOutcome, "FUMBLE");
    }

    // Station 8: Part 1 M.U.R.A.D. Echoing Blast (YF1 OoA + YF2/YF3 Down); Part 2 Tormentor Chain pulls AZ1 onto +2.0" ledge
    {
      const step = bench.tourSteps[7];
      const st = prepareBenchStateForTourStep({
        bench,
        step,
        currentState: step.buildStepState!(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
      });
      const act1 = findActionForStep(st, step.actorId, step.kind)!;
      const r1 = startMultiStepCombatSubAttack({
        state: st,
        ruleset: v1_0Ruleset,
        attackerId: step.actorId,
        action: act1,
        targetUnitId: (step.kind as { targetId: string }).targetId,
        autoDrainSteps: true,
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.state.units["pg_fxs8_north_2"].flags.includes("down"), true);
      assert.equal(r1.state.units["pg_fxs8_north_3"].flags.includes("down"), true);

      let st2 = r1.state;
      const end1 = applyMatchAction(
        st2,
        { type: "end_activation", side: "south", unitId: step.actorId },
        v1_0Ruleset
      );
      if (end1.ok) st2 = end1.state;
      const fActor = step.followUp!.actorId!;
      const start2 = applyMatchAction(
        st2,
        { type: "start_activation", side: "north", unitId: fActor },
        v1_0Ruleset
      );
      assert.equal(start2.ok, true);
      const act2 = findActionForStep(start2.state, fActor, step.followUp!.kind)!;
      const azId = (step.followUp!.kind as { targetId: string }).targetId;
      const r2 = startMultiStepCombatSubAttack({
        state: start2.state,
        ruleset: v1_0Ruleset,
        attackerId: fActor,
        action: act2,
        targetUnitId: azId,
        perTargetDecisions: { [azId]: { tormentorPullInches: 12 } },
        autoDrainSteps: true,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.state.units[azId].z, 2.0);
    }
  });

  it("4. ShowcaseAutoPlayer advances multi-stage & followUp steps, wraps (last -> 0) seamlessly, pauses on user input, and toggles Clean HUD & minimized pill", () => {
    resetFxSpeedController({ hasWindow: false });
    const store = new EngineStore(v1_0Ruleset);
    let armedStep: ProvingGroundTourStep | null = null;
    let fakeStuntPending = false;

    const driver: BenchTourDriver = {
      armCombatStep: (s) => {
        armedStep = s;
        return true;
      },
      executeCombatStep: (opts) => {
        if (!armedStep) return false;
        const st = store.getState();
        const act = findActionForStep(st, armedStep.actorId, armedStep.kind);
        if (!act) return false;
        const targetUnitId =
          armedStep.kind.type === "shoot" ||
          armedStep.kind.type === "melee" ||
          armedStep.kind.type === "spell"
            ? armedStep.kind.targetId ?? null
            : null;
        const targetScenarioMarkerId =
          armedStep.kind.type === "shoot" || armedStep.kind.type === "melee"
            ? armedStep.kind.targetScenarioMarkerId ?? null
            : null;
        if (targetScenarioMarkerId) {
          const prof =
            st.rosters.south.profiles.find((p) => p.id === armedStep!.actorId) ??
            st.rosters.north.profiles.find((p) => p.id === armedStep!.actorId);
          const mRes = applyMatchAction(
            st,
            {
              type: "declare_attack",
              side: prof?.side ?? "south",
              unitId: armedStep.actorId,
              actionKey: act.actionKey,
              targetScenarioMarkerId,
            },
            v1_0Ruleset
          );
          if (!mRes.ok) return false;
          store.replaceMatchState(mRes.state);
          return true;
        }
        const perTargetDecisions =
          act.isTormentorChain && targetUnitId
            ? { [targetUnitId]: { tormentorPullInches: 12 } }
            : undefined;
        const res = startMultiStepCombatSubAttack({
          state: st,
          ruleset: v1_0Ruleset,
          attackerId: armedStep.actorId,
          action: act,
          targetUnitId,
          perTargetDecisions,
          autoDrainSteps: opts?.autoDrainSteps ?? true,
        });
        if (!res.ok) return false;
        store.replaceMatchState(res.state);
        return true;
      },
      closeCombatPanel: () => {
        armedStep = null;
      },
      armLeftHandPath: () => true,
      executeLeftHandPath: (unitId, destination) => {
        const res = applyMatchAction(
          store.getState(),
          {
            type: "cast_left_hand_path",
            side: "south",
            unitId,
            actionKind: "move",
            x: destination.x,
            y: destination.y,
            z: 3.0,
          },
          v1_0Ruleset
        );
        if (!res.ok) return false;
        store.replaceMatchState(res.state);
        return true;
      },
      confirmStagedMove: () => {
        fakeStuntPending = true;
        return true;
      },
      hasOpenStuntPrompt: () => fakeStuntPending,
      hasPendingUnresolvedStuntPrompt: () => fakeStuntPending,
      confirmStuntPrompt: () => {
        fakeStuntPending = false;
        return true;
      },
      dismissStuntPrompt: () => {
        fakeStuntPending = false;
      },
      focusCamera: () => {},
      openInspectorTab: () => {},
    };

    const tour = new BenchTourController(store, driver, {
      useBrowserEntropy: false,
    });
    assert.equal(tour.startBench("fx_showcase", { stepIndex: 0 }), true);

    const timers = createFakeTimerHarness();
    let resizeCount = 0;
    const autoPlayer = new ShowcaseAutoPlayer({
      benchTourController: tour,
      onLayoutResize: () => {
        resizeCount += 1;
      },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    assert.equal(autoPlayer.start({ cleanHud: true }), true);
    assert.equal(autoPlayer.isPlaying(), true);
    assert.equal(autoPlayer.isCleanHud(), true);
    assert.equal(resizeCount, 1);
    assert.equal(getTransientFxSpeedOverride(), "1x");

    // Verify minimize & restore pill state machine
    autoPlayer.setPillMinimized(true);
    assert.equal(autoPlayer.isPillMinimized(), true);
    assert.equal(autoPlayer.restoreMinimizedPill(), true);
    assert.equal(autoPlayer.isPillMinimized(), false);

    // Step through Station 1 (Stage A scatter -> Stage B auto_pick -> resolved -> advance to Station 2)
    assert.equal(timers.flushNext(), true); // Stage A -> combat_scatter
    assert.equal(tour.getSnapshot().awaitingPendingReactionKind, "combat_scatter");
    assert.equal(timers.flushNext(), true); // Stage B -> resolved
    assert.equal(tour.getSnapshot().phase, "resolved");
    assert.equal(timers.flushNext(), true); // Advance to Station 2 (index 1)
    assert.equal(tour.getSnapshot().stepIndex, 1);

    // Advance all the way through Stations 2..8 and verify wrap back to index 0!
    let wrappedToZero = false;
    let sawLastIndex = false;
    for (let i = 0; i < 40; i += 1) {
      if (!timers.flushNext()) break;
      const idx = tour.getSnapshot().stepIndex;
      if (idx === 7) sawLastIndex = true;
      if (sawLastIndex && idx === 0) {
        wrappedToZero = true;
        break;
      }
    }
    assert.equal(sawLastIndex, true, "Auto-Play must reach Station 8 (index 7)");
    assert.equal(wrappedToZero, true, "Auto-Play must wrap cleanly from index 7 back to 0");

    // Manual user interaction pauses Auto-Play and restores instant FX speed
    assert.equal(autoPlayer.notifyUserInteraction(), true);
    assert.equal(autoPlayer.isPlaying(), false);
    assert.equal(timers.pendingCount(), 0);
    assert.equal(getTransientFxSpeedOverride(), null);

    // Full stop exits Clean HUD
    autoPlayer.stop();
    assert.equal(autoPlayer.isCleanHud(), false);
  });

  it("5. enforces architecture guardrails: 0 ruleset/catalog IDs in src/engine/**, 0 user-facing 'AI' strings in M7F.5b UI, and 0 circular imports across src/**", () => {
    const collectTsFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectTsFiles(full));
        } else if (entry.isFile() && entry.name.endsWith(".ts")) {
          out.push(full);
        }
      }
      return out;
    };

    // 5A. Zero catalog/faction/item/scenario IDs in src/engine/**
    const engineFiles = collectTsFiles(path.join(REPO_ROOT, "src", "engine"));
    const forbiddenEngineRe =
      /\b(?:fc_[a-z0-9_]+|md_[a-z0-9_]+|eq_[a-z0-9_]+|up_[a-z0-9_]+|fx_showcase|claim_no_mans_land|supply_raid)\b/;
    for (const file of engineFiles) {
      const src = fs.readFileSync(file, "utf8");
      const match = src.match(forbiddenEngineRe);
      assert.equal(
        match,
        null,
        `Engine file ${path.relative(REPO_ROOT, file)} leaked ruleset ID "${match?.[0]}"`
      );
    }

    // 5B. Zero user-facing "AI" strings in new M7F.5b UI files
    const uiFilesToAudit = [
      path.join(REPO_ROOT, "src", "ui", "activationReplay.ts"),
      path.join(REPO_ROOT, "src", "ui", "showcaseAutoPlayer.ts"),
      path.join(
        REPO_ROOT,
        "src",
        "rulesets",
        "v1_0",
        "provingGrounds",
        "fxShowcase7f.ts"
      ),
    ];
    for (const file of uiFilesToAudit) {
      const src = fs.readFileSync(file, "utf8");
      // Check visible string literals for standalone "AI" labels (excluding code identifier `isSideAiControlled`)
      const badLabel = src.match(/["'`][^"'`]*\bAI\b[^"'`]*["'`]/);
      assert.equal(
        badLabel,
        null,
        `File ${path.relative(REPO_ROOT, file)} contains forbidden user-facing "AI" label: ${badLabel?.[0]}`
      );
    }

    // 5C. Zero circular value imports across src/** (excluding top-level rulesets/v1_0/index.ts barrel re-exports and type-only imports)
    const allSrcFiles = collectTsFiles(path.join(REPO_ROOT, "src"));
    const barrelIndexPath = path.normalize(
      path.join(REPO_ROOT, "src", "rulesets", "v1_0", "index.ts")
    );
    const srcSet = new Set(allSrcFiles.map((f) => path.normalize(f)));
    const graph = new Map<string, string[]>();
    const importRe =
      /(?:^|\n)\s*(import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["'](\.[^"']+)["']/g;

    for (const file of allSrcFiles) {
      const normFile = path.normalize(file);
      if (normFile === barrelIndexPath) {
        graph.set(normFile, []);
        continue;
      }
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(src)) !== null) {
        const rel = m[2];
        const base = path.resolve(path.dirname(file), rel);
        const candidates = [
          base,
          `${base}.ts`,
          path.join(base, "index.ts"),
        ];
        const resolved = candidates.find((c) => srcSet.has(path.normalize(c)));
        if (resolved) {
          const normResolved = path.normalize(resolved);
          if (normResolved !== barrelIndexPath) {
            deps.push(normResolved);
          }
        }
      }
      graph.set(normFile, deps);
    }

    const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (node: string): void => {
      color.set(node, 1);
      stack.push(node);
      for (const next of graph.get(node) ?? []) {
        const c = color.get(next) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(next);
          cycles.push(
            [...stack.slice(idx), next]
              .map((p) => path.relative(REPO_ROOT, p))
              .join(" -> ")
          );
        } else if (c === 0) {
          dfs(next);
        }
      }
      stack.pop();
      color.set(node, 2);
    };
    for (const node of graph.keys()) {
      if ((color.get(node) ?? 0) === 0) {
        dfs(node);
      }
    }
    assert.deepEqual(cycles, [], `Detected circular imports: ${cycles.join("; ")}`);
  });
});
