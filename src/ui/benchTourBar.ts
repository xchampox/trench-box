import {
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../engine/geometry";
import { hasPendingInterrupt } from "../engine/interruptStack";
import {
  canConfirmStagedMove,
  createStagedMoveGhost,
  evaluateStagedMoveGhost,
} from "../engine/stagedMove";
import type { EngineStore } from "../engine/state";
import type { MatchState, Point2D, RulesetConstants } from "../engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  getActiveInterruptFrame,
  getPendingCombatPreInjury,
  getPendingRetreatFreeStrike,
  getPendingSpecialChoice,
  getProvingGroundBench,
  getTourStepFollowUps,
  isPendingMultiStepCombatReaction,
  LEFT_HAND_PATH_SPELL_ID,
  resolveMultiStepCombatLedgeFall,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  SUPPLY_RAID_CACHE_RADIUS_INCHES,
  validateLeftHandPathDestination,
  validateSupplyCacheAttackTarget,
  type ProvingGroundBenchSpec,
  type ProvingGroundTourStep,
  type ProvingGroundTourStepFollowUp,
  type ProvingGroundTourStepSetup,
  type UnitCombatActionOption,
} from "../rulesets/v1_0";
import { pickDefaultLegalInterruptDestinationForUI } from "./combatPanel/interruptChoiceBar";

export type BenchTourPhase = "armed" | "resolved";
export type BenchTourResolvedOutcome = "success" | "fail" | "risky_fail";

export interface BenchTourSnapshot {
  benchId: string | null;
  benchTitle: string;
  stepIndex: number;
  totalSteps: number;
  step: ProvingGroundTourStep | null;
  phase: BenchTourPhase;
  isStepResolved: boolean;
  subStepIndex: number;
  subStepTotal: number;
  resolvedOutcome: BenchTourResolvedOutcome | null;
  paused: boolean;
  awaitingStuntConfirm: boolean;
  awaitingRetreatFreeStrike?: boolean;
  awaitingPendingReactionKind?: string | null;
  awaitingInterruptTitle?: string | null;
  awaitingInterruptKind?: string | null;
  awaitingInterruptEvadeNeedsRoll?: boolean;
  awaitingInterruptEvadeMode?: string | null;
  awaitingInterruptBannerDismiss?: boolean;
  awaitingStagedReinforcement?: boolean;
  awaitingFollowUpTransition?: boolean;
  activeFollowUpLabel?: string | null;
}

/**
 * Pure outcome classifier for Beat 2 of `BenchTourBar`:
 * inspects combat/roll logs pushed since the step was armed so failed normal
 * Success Rolls render amber (`"fail"`) and failed Risky Rolls render crimson
 * (`"risky_fail"`) instead of green `✓ Resolved`.
 */
export function classifyBenchTourResolvedOutcome(input: {
  step: ProvingGroundTourStep;
  state: MatchState;
  prevRollTopId: string | null;
  prevCombatTopId: string | null;
}): BenchTourResolvedOutcome {
  const { step, state, prevRollTopId, prevCombatTopId } = input;
  if (step.kind.type === "inspect") return "success";

  const sliceNew = <T extends { id: string }>(
    list: readonly T[],
    prevTopId: string | null
  ): T[] => {
    if (list.length === 0) return [];
    if (!prevTopId) return [...list];
    const idx = list.findIndex((item) => item.id === prevTopId);
    return idx >= 0 ? list.slice(0, idx) : list.slice(0, 1);
  };

  const newCombat = sliceNew(state.combatLog ?? [], prevCombatTopId);
  const actorCombat = newCombat.find((c) => c.attackerId === step.actorId);
  if (actorCombat) {
    if (
      actorCombat.actionOutcome === "FAIL" ||
      actorCombat.actionOutcome === "FUMBLE"
    ) {
      const ended =
        Boolean(actorCombat.activationEndedReason) ||
        state.activeActivation?.unitId !== step.actorId;
      return ended ? "risky_fail" : "fail";
    }
    if (
      actorCombat.actionOutcome === "SUCCESS" ||
      actorCombat.actionOutcome === "CRITICAL" ||
      actorCombat.actionOutcome === "AUTO_SUCCESS" ||
      actorCombat.actionOutcome === "NO_ROLL"
    ) {
      return "success";
    }
  }

  const newRolls = sliceNew(state.rollLog ?? [], prevRollTopId);
  const primaryActionRoll = newRolls.find((r) => r.mode === "action");
  if (primaryActionRoll) {
    if (primaryActionRoll.outcome === "FAIL") {
      const actorU = state.units[step.actorId];
      const endedActivation =
        state.activeActivation?.unitId !== step.actorId ||
        Boolean(actorU?.flags.includes("activated")) ||
        Boolean(state.activeActivation?.dashFailedEndPending);
      const riskyByLabel =
        /risky|diving charge|climb|gap jump|dangerous|dash/i.test(
          primaryActionRoll.actorLabel
        );
      return endedActivation || riskyByLabel ? "risky_fail" : "fail";
    }
    return "success";
  }

  return "success";
}

export interface BenchTourDriver {
  armCombatStep: (step: ProvingGroundTourStep) => boolean;
  executeCombatStep: (opts?: { autoDrainSteps?: boolean }) => boolean;
  armChargeStep?: (step: ProvingGroundTourStep) => boolean;
  executeChargeStep?: (step: ProvingGroundTourStep) => boolean;
  closeCombatPanel: () => void;
  armLeftHandPath: (unitId: string, destination: Point2D) => boolean;
  executeLeftHandPath: (unitId: string, destination: Point2D) => boolean;
  confirmStagedMove: () => boolean;
  hasOpenStuntPrompt: () => boolean;
  hasPendingUnresolvedStuntPrompt: () => boolean;
  confirmStuntPrompt: () => boolean;
  dismissStuntPrompt: () => void;
  /** Advances 1 active pending reaction sub-step in CombatPanel (Step 2 Roll Injury / Ledge Check / Post-Damage Apply / Free Strike / Special Choice). */
  triggerActivePendingReaction?: () => boolean;
  /** True when a post-roll interrupt dice banner is currently shown and dismissible via Space. */
  hasResolvedInterruptBanner?: () => boolean;
  /** Dismisses the currently visible post-roll interrupt dice banner. */
  dismissResolvedInterruptBanner?: () => boolean;
  /** Toggles Step 2 Bloodbath ON when a tour beat explicitly showcases Bloodbath (e.g. Concentrated Attack). */
  enableStep2Bloodbath?: () => boolean;
  /** True when TurnHud has a staged reinforcement ghost awaiting confirmation. */
  hasStagedReinforcement?: () => boolean;
  /** Confirms the currently staged reinforcement ghost. */
  confirmStagedReinforcement?: () => boolean;
  focusCamera: (worldPoint: Point2D) => void;
  /** Optional full-board viewport fit invoked once when loading a `lockFullBoardCamera` bench (e.g. `fx_showcase`). */
  fitBoardToViewport?: () => void;
  /** Optional live check for active primary canvas animations (gates `followUp` Part 2 arming until Part 1 FX land). */
  hasActiveAnimations?: () => boolean;
  openInspectorTab: () => void;
  /** Called right before bench load, step jump, or Retry resets state so transient canvas FX, toasts & Bot timers flush atomically. */
  onBeforeStateReset?: () => void;
  /** Called right after arming a step whose `start_activation` pre-activated the unit with marker ticks, so step-entry FX can pulse. */
  onStepStartActivationFx?: (
    preActivationState: MatchState,
    postActivationState: MatchState
  ) => void;
  onSyncUrl?: (benchId: string, stepOneBased: number) => void;
  onStateChanged?: (snapshot: BenchTourSnapshot) => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function findProfileInState(state: MatchState, unitId: string) {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function applyStepSetupOverrides(
  state: MatchState,
  setup?: ProvingGroundTourStepSetup
): void {
  if (!setup) return;
  if (setup.unitPositions) {
    for (const [unitId, pos] of Object.entries(setup.unitPositions)) {
      const u = state.units[unitId];
      if (!u) continue;
      u.x = pos.x;
      u.y = pos.y;
      if (pos.z !== undefined) u.z = pos.z;
      if (pos.rot !== undefined) u.rot = pos.rot;
    }
  }
  if (setup.unitFlags) {
    for (const [unitId, delta] of Object.entries(setup.unitFlags)) {
      const u = state.units[unitId];
      if (!u) continue;
      if (delta.remove) {
        u.flags = u.flags.filter((f) => !delta.remove!.includes(f));
      }
      if (delta.add) {
        for (const f of delta.add) {
          if (!u.flags.includes(f)) {
            u.flags.push(f);
          }
        }
      }
    }
  }
  if (setup.unitMarkers) {
    for (const [unitId, deltas] of Object.entries(setup.unitMarkers)) {
      const u = state.units[unitId];
      if (!u) continue;
      for (const [markerId, rawVal] of Object.entries(deltas)) {
        const val = Math.round(rawVal);
        if (val > 0) {
          u.markers[markerId] = val;
        } else {
          delete u.markers[markerId];
        }
      }
    }
  }
}

function findMatchingCombatActionForStep(
  state: MatchState,
  ruleset: RulesetConstants,
  step: ProvingGroundTourStep
): {
  action: UnitCombatActionOption | null;
  toggles: {
    usePuntGunOvercharge?: boolean;
    useAutocannonFullAuto?: boolean;
    tenderiserMaulMode?: "crushing" | "swinging";
  };
} {
  const kind = step.kind;
  const ignoreLocks = state.activeActivation?.unitId !== step.actorId;
  const allActions = extractUnitCombatActions(state, ruleset, step.actorId, {
    ignoreActivationLocks: ignoreLocks,
  });

  if (kind.type === "shoot") {
    const lowWep = kind.weaponId.toLowerCase();
    const action =
      allActions.find(
        (a) =>
          a.actionMode === "shoot" &&
          a.sourceId.toLowerCase() === lowWep &&
          a.enabled
      ) ??
      allActions.find(
        (a) =>
          a.actionMode === "shoot" && a.sourceId.toLowerCase() === lowWep
      ) ??
      null;
    const lowMode = kind.firingMode?.toLowerCase() ?? "";
    return {
      action,
      toggles: {
        ...(lowMode === "overcharge" ? { usePuntGunOvercharge: true } : {}),
        ...(lowMode === "full_auto" ? { useAutocannonFullAuto: true } : {}),
      },
    };
  }

  if (kind.type === "melee") {
    const lowWep = kind.weaponId?.toLowerCase();
    const action = lowWep
      ? allActions.find(
          (a) =>
            a.actionMode === "fight" &&
            a.sourceId.toLowerCase() === lowWep &&
            a.enabled
        ) ??
        allActions.find(
          (a) =>
            a.actionMode === "fight" && a.sourceId.toLowerCase() === lowWep
        ) ??
        null
      : allActions.find((a) => a.actionMode === "fight" && a.enabled) ??
        allActions.find((a) => a.actionMode === "fight") ??
        null;
    const lowMode = kind.firingMode?.toLowerCase() ?? "";
    return {
      action,
      toggles: {
        ...(lowMode === "crushing" || lowMode === "swinging"
          ? { tenderiserMaulMode: lowMode }
          : {}),
      },
    };
  }

  if (kind.type === "spell" && kind.spellId !== LEFT_HAND_PATH_SPELL_ID) {
    const lowSpell = kind.spellId.toLowerCase();
    const action =
      allActions.find(
        (a) =>
          a.actionMode === "spell" &&
          a.sourceId.toLowerCase() === lowSpell &&
          (kind.sinTier === undefined || a.sinCostFixed === kind.sinTier)
      ) ??
      allActions.find(
        (a) =>
          a.actionMode === "spell" && a.sourceId.toLowerCase() === lowSpell
      ) ??
      null;
    return { action, toggles: {} };
  }

  return { action: null, toggles: {} };
}

function isChainedStepAlreadyReady(
  state: MatchState,
  ruleset: RulesetConstants,
  step: ProvingGroundTourStep
): boolean {
  const actorState = state.units[step.actorId];
  const actorProf = findProfileInState(state, step.actorId);
  if (!actorState || !actorProf || actorState.flags.includes("ooa")) {
    return false;
  }

  if (step.setup?.unitFlags) {
    for (const [uid, delta] of Object.entries(step.setup.unitFlags)) {
      const u = state.units[uid];
      if (!u || u.flags.includes("ooa")) return false;
      for (const req of delta.add ?? []) {
        if (!u.flags.includes(req)) return false;
      }
      for (const rem of delta.remove ?? []) {
        if (u.flags.includes(rem)) return false;
      }
    }
  }

  if (step.setup?.unitMarkers) {
    for (const [uid, deltas] of Object.entries(step.setup.unitMarkers)) {
      const u = state.units[uid];
      if (!u || u.flags.includes("ooa")) return false;
      for (const [markerId, reqVal] of Object.entries(deltas)) {
        if ((u.markers[markerId] ?? 0) < Math.round(reqVal)) return false;
      }
    }
  }

  if (step.kind.type === "melee") {
    if (step.kind.targetScenarioMarkerId) {
      const { action } = findMatchingCombatActionForStep(state, ruleset, step);
      if (!action || !action.enabled) return false;
      const cacheCheck = validateSupplyCacheAttackTarget({
        state,
        ruleset,
        attackerId: step.actorId,
        action,
        cacheId: step.kind.targetScenarioMarkerId,
      });
      if (!cacheCheck.ok) return false;
      return true;
    }
    const tgtId = step.kind.targetId;
    if (!tgtId) return false;
    const tgtProf = findProfileInState(state, tgtId);
    const tgtState = state.units[tgtId];
    if (!tgtProf || !tgtState || tgtState.flags.includes("ooa")) return false;
    const gap2D = measureBaseEdgeGap2D(
      { center: { x: actorState.x, y: actorState.y }, rot: actorState.rot, base: actorProf.base },
      { center: { x: tgtState.x, y: tgtState.y }, rot: tgtState.rot, base: tgtProf.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, actorState.z, tgtState.z);
    if (gap3D > ruleset.movement.meleeRangeInches + 1e-4) return false;
  }

  if (step.kind.type === "shoot") {
    const { action, toggles } = findMatchingCombatActionForStep(
      state,
      ruleset,
      step
    );
    if (!action || !action.enabled) return false;
    if (step.kind.targetScenarioMarkerId) {
      const cacheCheck = validateSupplyCacheAttackTarget({
        state,
        ruleset,
        attackerId: step.actorId,
        action,
        cacheId: step.kind.targetScenarioMarkerId,
      });
      if (!cacheCheck.ok) return false;
      return true;
    }
    const prev = buildCombatPreviewContext({
      state,
      ruleset,
      attackerId: step.actorId,
      action,
      targetUnitId: step.kind.groundPoint ? null : step.kind.targetId ?? null,
      targetPoint: step.kind.groundPoint ?? null,
      toggles,
    });
    if (!prev?.legality.legal) return false;
  }

  return true;
}

/**
 * Pure firing-range state preparer for arming `step` on `bench`.
 * - Preserves live board state when `step.chainFromPrevious === true` and `canPreserveChain` is true,
 *   automatically seeding prerequisite flags/positions only if missing (e.g. direct menu jump or failed RNG).
 * - Otherwise builds a clean fresh bench state (and applies `step.setup`) so no prior step's
 *   `RELOAD`, *Overcharge*, `OoA`, displacement, or `activated` lock can ever deadlock Step `k`.
 * - Starts `step.actorId`'s activation cleanly if not already actively activated.
 */
export function prepareBenchStateWithActivationDiff(input: {
  bench: ProvingGroundBenchSpec;
  step: ProvingGroundTourStep;
  currentState: MatchState;
  ruleset: RulesetConstants;
  canPreserveChain: boolean;
  seed?: number;
}): { state: MatchState; preActivationState: MatchState | null } {
  const { bench, step, currentState, ruleset, canPreserveChain, seed } = input;
  const hasActorId = Boolean(step.actorId && step.actorId.trim());
  const preserveLive = Boolean(
    !step.buildStepState && step.chainFromPrevious && canPreserveChain
  );

  let working: MatchState;
  if (step.buildStepState) {
    working = step.buildStepState(seed);
    applyStepSetupOverrides(working, step.setup);
  } else if (preserveLive && hasActorId && currentState.units[step.actorId]) {
    working = structuredClone(currentState);
    working.pendingReaction = null;

    // If a different unit is currently mid-activation, finish its activation cleanly
    if (
      working.activeActivation &&
      working.activeActivation.unitId !== step.actorId
    ) {
      const prevActId = working.activeActivation.unitId;
      const prevUnit = working.units[prevActId];
      if (prevUnit && !prevUnit.flags.includes("activated")) {
        prevUnit.flags.push("activated");
      }
      working.activeActivation = null;
    }

    // Re-ready actor if it was marked activated from a prior turn/step
    const liveActor = working.units[step.actorId];
    if (liveActor && !working.activeActivation) {
      liveActor.flags = liveActor.flags.filter((f) => f !== "activated");
    }

    if (!isChainedStepAlreadyReady(working, ruleset, step)) {
      applyStepSetupOverrides(working, step.setup);
    }
  } else {
    working = bench.buildState();
    applyStepSetupOverrides(working, step.setup);
  }

  // Only start an activation when the step state is in `"activation"` phase and `actorId` is deployed on the board
  const phase = working.scenarioState?.phase ?? "activation";
  const actorProf = hasActorId ? findProfileInState(working, step.actorId) : undefined;
  const actorOnBoard = Boolean(hasActorId && working.units[step.actorId]);
  let preActivationState: MatchState | null = null;

  if (
    phase === "activation" &&
    actorProf &&
    actorOnBoard &&
    working.activeActivation?.unitId !== step.actorId
  ) {
    const uActor = working.units[step.actorId];
    if (uActor) {
      uActor.flags = uActor.flags.filter((f) => f !== "activated");
    }
    // M8B.5: Auto-resolve joint activation partner unless `step.startSolo === true`
    let jointPartnerUnitId: string | undefined;
    if (!step.startSolo) {
      const candidatePartnerId =
        step.jointPartnerId ??
        uActor?.fireteamPartnerId ??
        actorProf.fireteamPartnerId ??
        null;
      if (candidatePartnerId && candidatePartnerId !== step.actorId) {
        const partnerU = working.units[candidatePartnerId];
        const partnerProf = findProfileInState(working, candidatePartnerId);
        if (
          partnerU &&
          partnerProf &&
          partnerProf.side === actorProf.side &&
          !partnerU.flags.includes("ooa") &&
          !partnerU.flags.includes("activated")
        ) {
          jointPartnerUnitId = candidatePartnerId;
        }
      }
    }
    preActivationState = structuredClone(working);
    let startRes = applyMatchAction(
      working,
      {
        type: "start_activation",
        side: actorProf.side,
        unitId: step.actorId,
        ...(jointPartnerUnitId ? { jointPartnerUnitId } : {}),
      },
      ruleset
    );
    if (!startRes.ok && jointPartnerUnitId) {
      startRes = applyMatchAction(
        working,
        {
          type: "start_activation",
          side: actorProf.side,
          unitId: step.actorId,
        },
        ruleset
      );
    }
    if (startRes.ok) {
      working = startRes.state;
    } else {
      preActivationState = null;
    }
  }

  // If a `stage_move` tour step's actor began Down (`downDecision === "pending"`),
  // automatically stand it up at the start of activation so Move/Charge preview is live
  // (e.g. Witchburner `Dignified Conduct` preserving full 6" Move after standing up).
  if (
    phase === "activation" &&
    actorProf &&
    actorOnBoard &&
    step.kind.type === "stage_move" &&
    working.activeActivation?.unitId === step.actorId &&
    working.activeActivation.downDecision === "pending"
  ) {
    const standRes = applyMatchAction(
      working,
      {
        type: "stand_up_decision",
        side: actorProf.side,
        unitId: step.actorId,
        decision: "stood_half",
      },
      ruleset
    );
    if (standRes.ok) {
      working = standRes.state;
    }
  }

  return { state: working, preActivationState };
}

export function prepareBenchStateForTourStep(input: {
  bench: ProvingGroundBenchSpec;
  step: ProvingGroundTourStep;
  currentState: MatchState;
  ruleset: RulesetConstants;
  canPreserveChain: boolean;
  seed?: number;
}): MatchState {
  return prepareBenchStateWithActivationDiff(input).state;
}

/**
 * Computes the world midpoint to center the camera on when arming a tour step.
 */
export function computeTourStepFocusPoint(
  state: MatchState,
  step: ProvingGroundTourStep
): Point2D | null {
  const actor = step.actorId ? state.units[step.actorId] : undefined;
  if (!actor) {
    if (step.focusPoint) {
      return { x: step.focusPoint.x, y: step.focusPoint.y };
    }
    if (step.focusTargetId && state.units[step.focusTargetId]) {
      const t = state.units[step.focusTargetId]!;
      return { x: t.x, y: t.y };
    }
    return null;
  }

  let secondary: Point2D | null = null;
  if (step.focusPoint) {
    secondary = step.focusPoint;
  } else if (step.focusTargetId && state.units[step.focusTargetId]) {
    const t = state.units[step.focusTargetId]!;
    secondary = { x: t.x, y: t.y };
  } else if (step.kind.type === "stage_move") {
    secondary = { x: step.kind.destination.x, y: step.kind.destination.y };
  } else if (step.kind.type === "declare_charge" && state.units[step.kind.targetId]) {
    const t = state.units[step.kind.targetId]!;
    secondary = { x: t.x, y: t.y };
  } else if (step.kind.type === "shoot" && step.kind.groundPoint) {
    secondary = { x: step.kind.groundPoint.x, y: step.kind.groundPoint.y };
  } else if (
    step.kind.type === "shoot" &&
    step.kind.targetScenarioMarkerId
  ) {
    const markerId = step.kind.targetScenarioMarkerId;
    const mk = state.scenarioState?.scenarioMarkers?.find(
      (m) => m.id === markerId
    );
    if (mk) secondary = { x: mk.x, y: mk.y };
  } else if (step.kind.type === "shoot" && step.kind.targetId && state.units[step.kind.targetId]) {
    const t = state.units[step.kind.targetId]!;
    secondary = { x: t.x, y: t.y };
  } else if (
    step.kind.type === "melee" &&
    step.kind.targetScenarioMarkerId
  ) {
    const markerId = step.kind.targetScenarioMarkerId;
    const mk = state.scenarioState?.scenarioMarkers?.find(
      (m) => m.id === markerId
    );
    if (mk) secondary = { x: mk.x, y: mk.y };
  } else if (step.kind.type === "melee" && step.kind.targetId && state.units[step.kind.targetId]) {
    const t = state.units[step.kind.targetId]!;
    secondary = { x: t.x, y: t.y };
  } else if (step.kind.type === "spell") {
    if (step.kind.destination) {
      secondary = { x: step.kind.destination.x, y: step.kind.destination.y };
    } else if (step.kind.groundPoint) {
      secondary = { x: step.kind.groundPoint.x, y: step.kind.groundPoint.y };
    } else if (step.kind.targetId && state.units[step.kind.targetId]) {
      const t = state.units[step.kind.targetId]!;
      secondary = { x: t.x, y: t.y };
    }
  } else if (
    step.kind.type === "special_action" &&
    step.kind.targetId &&
    state.units[step.kind.targetId]
  ) {
    const t = state.units[step.kind.targetId]!;
    secondary = { x: t.x, y: t.y };
  }

  if (!secondary) {
    return { x: actor.x, y: actor.y };
  }
  return {
    x: (actor.x + secondary.x) * 0.5,
    y: (actor.y + secondary.y) * 0.5,
  };
}

/**
 * Stages a `stage_move` tour step (`move` / `dash` / `charge` / `retreat`) on `store`
 * so the movement ghost and confirmation bar appear immediately.
 */
export function stageMoveForTourStep(
  store: EngineStore,
  step: ProvingGroundTourStep
): boolean {
  if (step.kind.type !== "stage_move") return false;
  const state = store.getState();
  const ruleset = store.getRuleset();
  const profile = store.findUnitProfile(step.actorId);
  const u = state.units[step.actorId];
  if (!profile || !u || state.activeActivation?.unitId !== step.actorId) {
    return false;
  }

  const { mode, destination, chargeTargetId, enableMoveLos } = step.kind;

  if (enableMoveLos !== undefined) {
    store.setShowMoveLoS(enableMoveLos);
  }

  if (mode === "move") {
    store.updateActiveActivation(
      { movementSlot: "move", activeDragMode: "move" },
      { commit: false }
    );
  } else if (mode === "dash") {
    const rosterFaction = state.rosters[profile.side].faction;
    const dashAllow = computeDashMoveAllowance(
      profile,
      ruleset,
      Boolean(state.activeActivation?.stoodUpFromDown),
      rosterFaction,
      false,
      state
    );
    store.updateActiveActivation(
      {
        dashAttempted: true,
        dashPassed: true,
        dashFailedEndPending: false,
        dashAllowanceInches: dashAllow,
        activeDragMode: "dash",
      },
      { commit: false }
    );
  } else if (mode === "charge") {
    const econ = evaluateActivationEconomy(state, ruleset, step.actorId);
    const maxBonus = econ?.chargeSpec.dieSides === 3 ? 3 : 6;
    const allowance = computeChargeMoveAllowance(
      profile,
      ruleset,
      Boolean(state.activeActivation?.stoodUpFromDown),
      maxBonus,
      false,
      state
    );
    store.updateActiveActivation(
      {
        movementSlot: "charge",
        activeDragMode: "charge",
        declaredChargeTargetId: chargeTargetId ?? null,
        chargeSucceeded: null,
        chargeTargetIds: chargeTargetId ? [chargeTargetId] : [],
        chargeBonusRoll: maxBonus,
        moveAllowanceInches: allowance,
      },
      { commit: false }
    );
  } else if (mode === "retreat") {
    store.updateActiveActivation(
      { activeDragMode: "retreat" },
      { commit: false }
    );
  }

  const overlaySpec = buildUnitSpatialOverlaySpec(
    store.getState(),
    ruleset,
    step.actorId,
    store.getForcedMoveConfig()
  );
  const ghost = createStagedMoveGhost({
    store,
    unitId: step.actorId,
    desiredPos: { x: destination.x, y: destination.y },
    preferredTargetZ: destination.z,
    overlaySpec,
  });
  if (!ghost) return false;
  store.setStagedMove(ghost);

  // If this Charge drops >= 3.0", arm Diving Charge mode so landing opens the Diving Charge prompt directly
  if (mode === "charge" && u.z - destination.z >= 3.0 - 1e-4) {
    store.setStagedMovePreferDivingCharge(true);
  }

  return canConfirmStagedMove(store);
}

/**
 * Pure 2-beat state controller for the Proving Ground guided step queue.
 * Keeps all tour cursor state strictly in `src/ui/` (`0` fields on `MatchState`).
 */
export interface BenchTourControllerOptions {
  /** Override auto-detection of interactive browser entropy (`typeof window !== "undefined"` and no `&seed=` URL param). */
  useBrowserEntropy?: boolean;
  /** Optional explicit numeric seed (e.g. parsed from `&seed=<number>`); keeps bench rolls deterministic. */
  explicitSeed?: number | null;
  /** Optional injectable 32-bit seed generator for deterministic unit testing of browser re-seeding. */
  seedGenerator?: () => number;
  /** Optional timer hooks for deterministic testing of animation-gated `followUp` Part 2 transitions. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const BENCH_TOUR_FOLLOWUP_BREATHE_MS = 350;
export const BENCH_TOUR_ANIM_POLL_MS = 100;
export const BENCH_TOUR_ANIM_WAIT_MAX_MS = 2400;

let browserSeedNonce = 0;

/**
 * Parses an explicit numeric `&seed=<number>` query parameter from a URL search string.
 * Returns `null` when absent or non-numeric so interactive browser sessions use fresh entropy.
 */
export function parseExplicitUrlSeedParam(search?: string): number | null {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== "undefined" && window.location
      ? window.location.search
      : "";
  if (!rawSearch) return null;
  const params = new URLSearchParams(rawSearch);
  const raw = params.get("seed");
  if (raw === null || raw.trim() === "") return null;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return null;
  return (Math.trunc(parsed) >>> 0) || 1;
}

/**
 * Generates a fresh non-zero 32-bit PRNG seed using `crypto.getRandomValues`
 * (falling back to `Date.now() ^ Math.random()`), guaranteed not to collide with `previousSeed`.
 */
export function generateFreshBrowserSeed(previousSeed?: number): number {
  browserSeedNonce = (browserSeedNonce + 1) >>> 0;
  let raw = 0;
  if (
    typeof globalThis !== "undefined" &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    raw = buf[0] >>> 0;
  } else {
    const timePart = (Date.now() >>> 0) ^ Math.imul(browserSeedNonce, 0x9e3779b1);
    const randPart = Math.floor(Math.random() * 0xffffffff) >>> 0;
    raw = (timePart ^ randPart) >>> 0;
  }
  let candidate = (raw ^ Math.imul(browserSeedNonce, 0x85ebca6b)) >>> 0;
  if (candidate === 0) candidate = 1;
  if (previousSeed !== undefined && candidate === (previousSeed >>> 0)) {
    candidate = ((candidate + 0x9e3779b1) >>> 0) || 1;
  }
  return candidate;
}

/**
 * Mixes a fresh browser seed (or applies an explicit `&seed=<number>`) into a Proving Ground
 * `MatchState` so interactive `?bench=` boots and `↺ Retry` clicks roll fresh `2D6` sequences
 * while headless `buildProvingGroundMatchState()` remains 100% deterministic.
 */
export function reseedBenchMatchStateForBrowser(
  state: MatchState,
  opts?: {
    explicitSeed?: number | null;
    previousSeed?: number;
    seedGenerator?: () => number;
  }
): MatchState {
  const prevSeed = opts?.previousSeed ?? state.matchConfig?.seed;
  let nextSeed: number;
  if (
    opts?.explicitSeed !== null &&
    opts?.explicitSeed !== undefined &&
    Number.isFinite(opts.explicitSeed)
  ) {
    nextSeed = (Math.trunc(opts.explicitSeed) >>> 0) || 1;
  } else if (opts?.seedGenerator) {
    const gen = (Math.trunc(opts.seedGenerator()) >>> 0) || 1;
    nextSeed =
      prevSeed !== undefined && gen === (prevSeed >>> 0)
        ? ((gen + 0x9e3779b1) >>> 0) || 1
        : gen;
  } else {
    nextSeed = generateFreshBrowserSeed(prevSeed);
  }

  if (state.matchConfig) {
    state.matchConfig = {
      ...state.matchConfig,
      seed: nextSeed,
    };
  }
  state.rngCursor = 0;
  return state;
}

export class BenchTourController {
  private store: EngineStore;
  private driver: BenchTourDriver;
  private useBrowserEntropyOverride?: boolean;
  private explicitSeed: number | null;
  private seedGenerator?: () => number;
  private lastBrowserSeed: number | undefined = undefined;

  private benchId: string | null = null;
  private stepIndex = 0;
  private subStepIndex = 0;
  private phase: BenchTourPhase = "armed";
  private resolvedOutcome: BenchTourResolvedOutcome | null = null;
  private armedRollTopId: string | null = null;
  private armedCombatTopId: string | null = null;
  private paused = false;
  private lastArmedStepIndex: number | null = null;
  private lastResolvedStepIndex: number | null = null;
  private isHandlingSpace = false;
  private followUpTimer: unknown = null;
  private followUpGenerationId = 0;
  private pendingFollowUpStep: ProvingGroundTourStep | null = null;
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (handle: unknown) => void;

  constructor(
    store: EngineStore,
    driver: BenchTourDriver,
    opts?: BenchTourControllerOptions
  ) {
    this.store = store;
    this.driver = driver;
    this.useBrowserEntropyOverride = opts?.useBrowserEntropy;
    this.explicitSeed =
      opts?.explicitSeed !== undefined
        ? opts.explicitSeed
        : parseExplicitUrlSeedParam();
    this.seedGenerator = opts?.seedGenerator;
    this.setTimerFn =
      opts?.setTimer ??
      ((fn, ms) =>
        typeof window !== "undefined" && typeof window.setTimeout === "function"
          ? window.setTimeout(fn, ms)
          : setTimeout(fn, ms));
    this.clearTimerFn =
      opts?.clearTimer ??
      ((handle) => {
        if (handle === null || handle === undefined) return;
        if (
          typeof window !== "undefined" &&
          typeof window.clearTimeout === "function"
        ) {
          window.clearTimeout(handle as number);
        } else {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
  }

  private cancelPendingFollowUpTransition(): void {
    this.followUpGenerationId += 1;
    if (this.followUpTimer !== null && this.followUpTimer !== undefined) {
      this.clearTimerFn(this.followUpTimer);
      this.followUpTimer = null;
    }
    this.pendingFollowUpStep = null;
  }

  isPendingFollowUpTransition(): boolean {
    return this.pendingFollowUpStep !== null;
  }

  private shouldUseFreshBrowserEntropy(): boolean {
    if (this.explicitSeed !== null) return false;
    if (this.useBrowserEntropyOverride !== undefined) {
      return this.useBrowserEntropyOverride;
    }
    return typeof window !== "undefined" && parseExplicitUrlSeedParam() === null;
  }

  getBench(): ProvingGroundBenchSpec | undefined {
    return this.benchId ? getProvingGroundBench(this.benchId) : undefined;
  }

  isActive(): boolean {
    const bench = this.getBench();
    return Boolean(
      bench &&
        bench.tourSteps.length > 0 &&
        this.store.getState().matchConfig?.provingGround === true
    );
  }

  isPaused(): boolean {
    return this.paused;
  }

  shouldInterceptSpace(): boolean {
    return this.isActive() && !this.paused;
  }

  getSnapshot(): BenchTourSnapshot {
    const bench = this.getBench();
    const total = bench?.tourSteps.length ?? 0;
    const step =
      bench && this.stepIndex >= 0 && this.stepIndex < total
        ? bench.tourSteps[this.stepIndex]
        : null;
    const followUps = step ? getTourStepFollowUps(step) : [];
    const subStepTotal = 1 + followUps.length;
    const clampedSub = Math.min(this.subStepIndex, subStepTotal - 1);
    const activeFollowUp =
      clampedSub >= 1 ? followUps[clampedSub - 1] ?? null : null;
    const st = this.store.getState();
    const topInt = getActiveInterruptFrame(st);
    return {
      benchId: this.benchId,
      benchTitle: bench?.title ?? "",
      stepIndex: this.stepIndex,
      totalSteps: total,
      step,
      phase: this.phase,
      isStepResolved: this.phase === "resolved",
      subStepIndex: clampedSub,
      subStepTotal,
      resolvedOutcome: this.phase === "resolved" ? this.resolvedOutcome : null,
      paused: this.paused,
      awaitingStuntConfirm:
        this.phase === "armed" && this.driver.hasPendingUnresolvedStuntPrompt(),
      awaitingRetreatFreeStrike:
        this.phase === "armed" && getPendingRetreatFreeStrike(st) !== null,
      awaitingPendingReactionKind: st.pendingReaction?.kind ?? null,
      awaitingInterruptTitle: topInt?.title ?? null,
      awaitingInterruptKind: topInt?.kind ?? null,
      awaitingInterruptEvadeNeedsRoll: Boolean(
        topInt &&
          topInt.kind === "evade_reposition" &&
          topInt.evadeSpec?.rolledAllowanceInches == null
      ),
      awaitingInterruptEvadeMode: topInt?.evadeSpec?.mode ?? null,
      awaitingInterruptBannerDismiss: Boolean(
        !topInt && this.driver.hasResolvedInterruptBanner?.()
      ),
      awaitingStagedReinforcement: Boolean(
        this.driver.hasStagedReinforcement?.()
      ),
      awaitingFollowUpTransition: this.pendingFollowUpStep !== null,
      activeFollowUpLabel: activeFollowUp?.label ?? null,
    };
  }

  clear(): void {
    this.cancelPendingFollowUpTransition();
    this.benchId = null;
    this.stepIndex = 0;
    this.subStepIndex = 0;
    this.phase = "armed";
    this.resolvedOutcome = null;
    this.armedRollTopId = null;
    this.armedCombatTopId = null;
    this.paused = false;
    this.lastArmedStepIndex = null;
    this.lastResolvedStepIndex = null;
    this.emit();
  }

  startBench(
    benchId: string,
    opts?: { stepIndex?: number; forceCleanReset?: boolean }
  ): boolean {
    const bench = getProvingGroundBench(benchId);
    if (!bench || bench.tourSteps.length === 0) return false;
    this.cancelPendingFollowUpTransition();
    this.benchId = bench.id;
    this.paused = false;
    this.lastArmedStepIndex = null;
    this.lastResolvedStepIndex = null;
    const targetIdx = Math.max(
      0,
      Math.min(bench.tourSteps.length - 1, opts?.stepIndex ?? 0)
    );
    const armed = this.arm(targetIdx, {
      forceCleanReset: opts?.forceCleanReset ?? true,
    });
    if (armed && bench.lockFullBoardCamera) {
      this.driver.fitBoardToViewport?.();
    }
    return armed;
  }

  arm(
    index: number,
    opts?: { forceCleanReset?: boolean; preserveChain?: boolean }
  ): boolean {
    const bench = this.getBench();
    if (!bench || bench.tourSteps.length === 0) return false;
    this.cancelPendingFollowUpTransition();
    const clamped = Math.max(0, Math.min(bench.tourSteps.length - 1, index));
    const step = bench.tourSteps[clamped];

    const canPreserveChain =
      !step.buildStepState &&
      !opts?.forceCleanReset &&
      Boolean(step.chainFromPrevious) &&
      (opts?.preserveChain === true ||
        this.lastResolvedStepIndex === clamped - 1 ||
        this.lastArmedStepIndex === clamped - 1);

    // Dismiss any lingering transient UI & flush FX/Bot timers before arming the new step
    this.driver.onBeforeStateReset?.();
    this.driver.dismissStuntPrompt();
    this.driver.closeCombatPanel();
    this.store.clearStagedMove();
    this.store.clearCanvasPickMode();

    const activeSeed =
      this.explicitSeed !== null ? this.explicitSeed : undefined;

    const { state: prepared, preActivationState } =
      prepareBenchStateWithActivationDiff({
        bench,
        step,
        currentState: this.store.getState(),
        ruleset: this.store.getRuleset(),
        canPreserveChain,
        seed: activeSeed,
      });

    if (!canPreserveChain) {
      if (this.explicitSeed !== null) {
        reseedBenchMatchStateForBrowser(prepared, {
          explicitSeed: this.explicitSeed,
        });
      } else if (
        !bench.preserveDeterministicSeeds &&
        this.shouldUseFreshBrowserEntropy()
      ) {
        reseedBenchMatchStateForBrowser(prepared, {
          previousSeed: this.lastBrowserSeed ?? prepared.matchConfig?.seed,
          seedGenerator: this.seedGenerator,
        });
        this.lastBrowserSeed = prepared.matchConfig?.seed;
      }
      if (preActivationState?.matchConfig && prepared.matchConfig) {
        preActivationState.matchConfig = {
          ...preActivationState.matchConfig,
          seed: prepared.matchConfig.seed,
        };
      }
    }

    this.store.replaceMatchState(prepared);
    this.store.setRefereeOverride(false);

    const hasDeployedActor = Boolean(
      step.actorId && step.actorId.trim() && prepared.units[step.actorId]
    );
    if (hasDeployedActor) {
      this.store.selectUnit(step.actorId, { forceFocus: true });
    } else {
      this.store.selectEntity(null);
    }

    const phase = prepared.scenarioState?.phase ?? "activation";
    const pickActorProf =
      step.actorId && step.actorId.trim()
        ? findProfileInState(prepared, step.actorId)
        : undefined;

    // Auto-arm interactive phase pick modes on non-activation scenario snapshot steps
    if (phase === "pre_deploy_markers" && prepared.scenarioState?.preDeployMarkers) {
      const pdm = prepared.scenarioState.preDeployMarkers;
      this.store.setCanvasPickMode({
        kind: "place_scenario_marker",
        side: pdm.nextSide,
        label: `${pdm.markerKindLabel} ${pdm.placedCount + 1}`,
        radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
      });
    } else if (
      phase === "deployment" &&
      !hasDeployedActor &&
      pickActorProf
    ) {
      this.store.setCanvasPickMode({
        kind: "deploy_unit",
        unitId: pickActorProf.id,
        side: pickActorProf.side,
        allowInfiltrateBand:
          prepared.scenarioState?.deployment?.wave === "infiltrator",
      });
    } else if (
      phase === "turn_start_reinforcements" &&
      !hasDeployedActor &&
      pickActorProf
    ) {
      this.store.setCanvasPickMode({
        kind: "deploy_reinforcement",
        unitId: pickActorProf.id,
        side: pickActorProf.side,
      });
    }

    // Arm exact UI mode for this step
    if (step.kind.type === "stage_move" && hasDeployedActor) {
      stageMoveForTourStep(this.store, step);
    } else if (step.kind.type === "declare_charge" && hasDeployedActor) {
      this.driver.armChargeStep?.(step);
    } else if (
      step.kind.type === "spell" &&
      step.kind.spellId === LEFT_HAND_PATH_SPELL_ID &&
      hasDeployedActor
    ) {
      if (step.kind.destination) {
        this.driver.armLeftHandPath(step.actorId, {
          x: step.kind.destination.x,
          y: step.kind.destination.y,
        });
      }
    } else if (
      hasDeployedActor &&
      (step.kind.type === "shoot" ||
        step.kind.type === "melee" ||
        step.kind.type === "spell" ||
        step.kind.type === "special_action")
    ) {
      this.driver.armCombatStep(step);
    } else if (step.kind.type === "inspect") {
      if (step.kind.openTab === "inspector") {
        this.driver.openInspectorTab();
      }
    }

    if (!bench.lockFullBoardCamera) {
      const focusPt = computeTourStepFocusPoint(this.store.getState(), step);
      if (focusPt) {
        this.driver.focusCamera(focusPt);
      }
    }

    if (preActivationState) {
      this.driver.onStepStartActivationFx?.(
        preActivationState,
        this.store.getState()
      );
    }

    this.stepIndex = clamped;
    this.subStepIndex = 0;
    this.phase = "armed";
    this.resolvedOutcome = null;
    const armedState = this.store.getState();
    this.armedRollTopId = armedState.rollLog[0]?.id ?? null;
    this.armedCombatTopId = armedState.combatLog?.[0]?.id ?? null;
    this.paused = false;
    this.lastArmedStepIndex = clamped;
    this.driver.onSyncUrl?.(bench.id, clamped + 1);
    this.emit();
    return true;
  }

  retry(): boolean {
    if (!this.isActive()) return false;
    return this.arm(this.stepIndex, { forceCleanReset: true });
  }

  prev(): boolean {
    const bench = this.getBench();
    if (!bench || !this.isActive() || bench.tourSteps.length === 0) return false;
    const total = bench.tourSteps.length;
    const prevIdx = (this.stepIndex - 1 + total) % total;
    return this.arm(prevIdx, { forceCleanReset: true });
  }

  skipNext(): boolean {
    const bench = this.getBench();
    if (!bench || !this.isActive()) return false;
    const nextIdx = this.stepIndex + 1;
    if (nextIdx >= bench.tourSteps.length) {
      return this.arm(0, { forceCleanReset: true });
    }
    return this.arm(nextIdx, { preserveChain: true });
  }

  pauseToFreePlay(): void {
    if (!this.isActive()) return;
    this.paused = true;
    this.emit();
  }

  resumeTour(): void {
    if (!this.isActive()) return;
    this.paused = false;
    this.emit();
  }

  private markResolved(step: ProvingGroundTourStep): void {
    this.phase = "resolved";
    this.lastResolvedStepIndex = this.stepIndex;
    const followUps = getTourStepFollowUps(step);
    const activeFu =
      this.subStepIndex >= 1 ? followUps[this.subStepIndex - 1] ?? null : null;
    const activeActorId = activeFu?.actorId ?? step.actorId;
    this.resolvedOutcome = classifyBenchTourResolvedOutcome({
      step:
        activeActorId === step.actorId
          ? step
          : { ...step, actorId: activeActorId },
      state: this.store.getState(),
      prevRollTopId: this.armedRollTopId,
      prevCombatTopId: this.armedCombatTopId,
    });
  }

  private getActiveBeatSpec(step: ProvingGroundTourStep): {
    stepSpec: ProvingGroundTourStep;
    preferBloodbath: boolean;
    followUp: ProvingGroundTourStepFollowUp | null;
  } {
    const followUps = getTourStepFollowUps(step);
    if (this.subStepIndex >= 1 && followUps[this.subStepIndex - 1]) {
      const fu = followUps[this.subStepIndex - 1]!;
      const kindPrefBb =
        (fu.kind.type === "shoot" || fu.kind.type === "melee") &&
        Boolean(fu.kind.preferBloodbath);
      return {
        stepSpec: {
          ...step,
          actorId: fu.actorId ?? step.actorId,
          interactiveMultiStep:
            fu.interactiveMultiStep ?? step.interactiveMultiStep,
          kind: fu.kind,
        },
        preferBloodbath: Boolean(fu.preferBloodbath || kindPrefBb),
        followUp: fu,
      };
    }
    const kindPrefBb =
      (step.kind.type === "shoot" || step.kind.type === "melee") &&
      Boolean(step.kind.preferBloodbath);
    return {
      stepSpec: step,
      preferBloodbath: kindPrefBb,
      followUp: null,
    };
  }

  private buildFollowUpSynthStep(
    step: ProvingGroundTourStep,
    followUpIdx = 0
  ): ProvingGroundTourStep | null {
    const followUps = getTourStepFollowUps(step);
    const fu = followUps[followUpIdx];
    if (!fu) return null;
    return {
      ...step,
      actorId: fu.actorId ?? step.actorId,
      interactiveMultiStep:
        fu.interactiveMultiStep ?? step.interactiveMultiStep,
      kind: fu.kind,
    };
  }

  private commitArmFollowUpPart2(step: ProvingGroundTourStep): void {
    const followUps = getTourStepFollowUps(step);
    const nextFollowUpIdx = this.subStepIndex;
    const fu = followUps[nextFollowUpIdx];
    if (!fu) return;
    const prevActorId =
      this.subStepIndex === 0
        ? step.actorId
        : followUps[this.subStepIndex - 1]?.actorId ?? step.actorId;
    const followActorId = fu.actorId ?? step.actorId;
    const curState = this.store.getState();
    const ruleset = this.store.getRuleset();
    const followProf = findProfileInState(curState, followActorId);
    const followU = curState.units[followActorId];
    const followAlive = Boolean(
      followProf && followU && !followU.flags.includes("ooa")
    );

    const sameActor = followActorId === prevActorId;
    if (!followAlive) {
      this.markResolved(step);
      return;
    }
    if (sameActor && curState.activeActivation?.unitId !== followActorId) {
      // Same-actor prior beat ended activation (e.g. failed Risky roll) -> resolve immediately with risky_fail!
      this.markResolved(step);
      return;
    }

    // If next beat uses a different actor (e.g. switching Fireteam partners or activating a hijacked unit),
    // switch seamlessly when already co-active in a joint activation, or end/start cleanly otherwise.
    if (!sameActor && followProf) {
      let nextState = curState;
      if (nextState.activeActivation?.fireteamPartnerId === followActorId) {
        const swRes = applyMatchAction(
          nextState,
          {
            type: "switch_joint_active_unit",
            side: followProf.side,
            unitId: followActorId,
          },
          ruleset
        );
        if (swRes.ok) {
          nextState = swRes.state;
          this.store.replaceMatchState(nextState);
        }
      } else {
        if (
          nextState.activeActivation &&
          nextState.activeActivation.unitId !== followActorId
        ) {
          const prevActProf = findProfileInState(
            nextState,
            nextState.activeActivation.unitId
          );
          if (prevActProf) {
            const endRes = applyMatchAction(
              nextState,
              {
                type: "end_activation",
                side: prevActProf.side,
                unitId: prevActProf.id,
              },
              ruleset
            );
            if (endRes.ok) nextState = endRes.state;
          }
        }
        if (nextState.activeActivation?.unitId !== followActorId) {
          // Allow follow-up demo actors to start cleanly even if activeSide differs (e.g. North -> South demo beat)
          if (nextState.activeSide !== followProf.side && !nextState.forcedNextActivation) {
            nextState = {
              ...nextState,
              activeSide: followProf.side,
            };
          }
          const fuUnit = nextState.units[followActorId];
          if (fuUnit && fuUnit.flags.includes("activated")) {
            nextState = {
              ...nextState,
              units: {
                ...nextState.units,
                [followActorId]: {
                  ...fuUnit,
                  flags: fuUnit.flags.filter((f) => f !== "activated"),
                },
              },
            };
          }
          const startRes = applyMatchAction(
            nextState,
            {
              type: "start_activation",
              side: followProf.side,
              unitId: followActorId,
            },
            ruleset
          );
          if (startRes.ok) {
            nextState = startRes.state;
            this.store.replaceMatchState(nextState);
          }
        }
      }
    }

    this.subStepIndex = nextFollowUpIdx + 1;
    const postState = this.store.getState();
    this.armedRollTopId = postState.rollLog[0]?.id ?? null;
    this.armedCombatTopId = postState.combatLog?.[0]?.id ?? null;
    this.store.selectUnit(followActorId, { forceFocus: true });

    const synth = this.buildFollowUpSynthStep(step, nextFollowUpIdx)!;
    if (synth.kind.type === "stage_move") {
      stageMoveForTourStep(this.store, synth);
    } else if (synth.kind.type === "declare_charge") {
      this.driver.armChargeStep?.(synth);
    } else if (
      synth.kind.type === "shoot" ||
      synth.kind.type === "melee" ||
      synth.kind.type === "spell" ||
      synth.kind.type === "special_action"
    ) {
      this.driver.armCombatStep(synth);
    }
    const bench = this.getBench();
    if (!bench?.lockFullBoardCamera) {
      const focusPt = computeTourStepFocusPoint(this.store.getState(), synth);
      if (focusPt) {
        this.driver.focusCamera(focusPt);
      }
    }
    this.phase = "armed";
  }

  /**
   * Transitions a multi-part combo tour step from Beat k into Beat k+1
   * (auto-arming the next `followUp` / `followUps` beat and keeping `phase === "armed"`),
   * waiting for active canvas animations + `~350ms` breathe beat when animations are in flight.
   */
  private advanceToFollowUpOrResolve(step: ProvingGroundTourStep): void {
    const followUps = getTourStepFollowUps(step);
    const nextFollowUp = followUps[this.subStepIndex];
    if (nextFollowUp) {
      const prevActorId =
        this.subStepIndex === 0
          ? step.actorId
          : followUps[this.subStepIndex - 1]?.actorId ?? step.actorId;
      const followActorId = nextFollowUp.actorId ?? step.actorId;
      const curState = this.store.getState();
      const followProf = findProfileInState(curState, followActorId);
      const followU = curState.units[followActorId];
      const followAlive = Boolean(
        followProf && followU && !followU.flags.includes("ooa")
      );
      const sameActor = followActorId === prevActorId;
      if (
        !followAlive ||
        (sameActor && curState.activeActivation?.unitId !== followActorId)
      ) {
        this.markResolved(step);
        return;
      }

      if (this.driver.hasActiveAnimations?.()) {
        this.cancelPendingFollowUpTransition();
        this.pendingFollowUpStep = step;
        const myGen = this.followUpGenerationId;
        let waitedMs = 0;

        const finishArm = (): void => {
          if (this.followUpGenerationId !== myGen) return;
          this.followUpTimer = null;
          this.pendingFollowUpStep = null;
          this.commitArmFollowUpPart2(step);
          this.emit();
        };

        const pollAnimations = (): void => {
          if (this.followUpGenerationId !== myGen) return;
          if (
            this.driver.hasActiveAnimations?.() &&
            waitedMs < BENCH_TOUR_ANIM_WAIT_MAX_MS
          ) {
            waitedMs += BENCH_TOUR_ANIM_POLL_MS;
            this.followUpTimer = this.setTimerFn(
              pollAnimations,
              BENCH_TOUR_ANIM_POLL_MS
            );
            return;
          }
          // Part 1 primary FX settled (or max safety guard reached) -> 350ms breathe beat before arming next beat
          this.followUpTimer = this.setTimerFn(
            finishArm,
            BENCH_TOUR_FOLLOWUP_BREATHE_MS
          );
        };

        this.followUpTimer = this.setTimerFn(
          pollAnimations,
          BENCH_TOUR_ANIM_POLL_MS
        );
        return;
      }

      this.commitArmFollowUpPart2(step);
      return;
    }

    this.markResolved(step);
  }

  private advanceSinglePendingInterruptHeadless(): boolean {
    const before = this.store.getState();
    const top = getActiveInterruptFrame(before);
    if (!top) return false;
    const ruleset = this.store.getRuleset();
    const isReposition =
      top.kind === "evade_reposition" &&
      top.evadeSpec?.rolledAllowanceInches != null;
    const isForced =
      top.kind === "directional_forced_move" && top.forcedMoveSpec != null;
    const isPetalsPlace =
      top.payload?.rule === "petals_of_blood_roses" &&
      top.payload?.phase === "place";

    let dest: { x: number; y: number; z: number; rot: number } | null = null;
    if (isReposition || isForced || isPetalsPlace) {
      dest = pickDefaultLegalInterruptDestinationForUI({
        state: before,
        ruleset,
        frame: top,
      });
    }

    const chosenOpt =
      top.options.find((o) => {
        if (o.disabled) return false;
        const needsDest =
          (isReposition &&
            (o.id === "confirm_evade" ||
              o.id === "confirm_harrowing" ||
              o.id === "confirm_loudspeakers")) ||
          (isForced && o.id === "confirm_forced_move") ||
          (isPetalsPlace && o.id === "confirm_shift");
        return !needsDest || dest !== null;
      }) ?? top.options.find((o) => !o.disabled);
    if (!chosenOpt) return false;

    const res = applyMatchAction(
      before,
      {
        type: "resolve_interrupt",
        side: top.controllerSide,
        frameId: top.frameId,
        optionId: chosenOpt.id,
        ...(isReposition && dest ? { evadeDestination: dest } : {}),
        ...(isForced && dest ? { forcedMoveDestination: dest } : {}),
        ...(isPetalsPlace && dest ? { shiftPoint: dest } : {}),
      },
      ruleset
    );
    if (!res.ok) return false;
    this.store.replaceMatchState(res.state);
    return true;
  }

  private advanceSinglePendingMultiStepCombatHeadless(
    preferBloodbath = false
  ): boolean {
    const before = this.store.getState();
    const rx = before.pendingReaction;
    if (!rx) return false;
    const ruleset = this.store.getRuleset();

    let res:
      | ReturnType<typeof resolveMultiStepCombatScatter>
      | ReturnType<typeof resolveMultiStepCombatPreInjury>
      | ReturnType<typeof resolveMultiStepCombatLedgeFall>
      | ReturnType<typeof resolveMultiStepCombatPostDamage>
      | null = null;

    if (rx.kind === "combat_scatter") {
      res = resolveMultiStepCombatScatter({
        state: before,
        ruleset,
        reactionId: rx.id,
        mode: "auto_pick",
      });
    } else if (rx.kind === "combat_pre_injury") {
      const pre = getPendingCombatPreInjury(before);
      const perTargetDecisions: Record<string, { useBloodbath?: boolean }> = {};
      if (preferBloodbath && pre) {
        for (const hs of pre.payload.hitSlots) {
          if (hs.unitId) {
            perTargetDecisions[hs.unitId] = { useBloodbath: true };
          }
        }
      }
      res = resolveMultiStepCombatPreInjury({
        state: before,
        ruleset,
        reactionId: rx.id,
        ...(Object.keys(perTargetDecisions).length > 0
          ? { perTargetDecisions }
          : {}),
      });
    } else if (rx.kind === "combat_ledge_fall") {
      res = resolveMultiStepCombatLedgeFall({
        state: before,
        ruleset,
        reactionId: rx.id,
      });
    } else if (rx.kind === "combat_post_damage") {
      res = resolveMultiStepCombatPostDamage({
        state: before,
        ruleset,
        reactionId: rx.id,
      });
    } else {
      return false;
    }

    if (!res || !res.ok) return false;
    const topLog = res.committedLogEntry ?? res.state.combatLog?.[0] ?? null;
    if (res.committedLogEntry) {
      this.store.commitExternalCombatResult(res.state, {
        attackerId: res.committedLogEntry.attackerId,
        actionMode: res.committedLogEntry.kind,
        isMeleeAttack: res.committedLogEntry.isMeleeAttack,
        isTrueAttack: true,
        unitDeltas: res.committedPlan?.unitDeltas ?? [],
        combatLogEntry: res.committedLogEntry,
        activationEndedUnitId: res.endedAttackerActivation
          ? res.committedLogEntry.attackerId
          : null,
      });
    } else if (topLog && res.stage === "done") {
      this.store.replaceMatchState(res.state);
    } else {
      this.store.replaceMatchState(res.state);
    }
    return true;
  }

  /**
   * Called by UI components when the user manually resolves an attack, special action,
   * Left-Hand Path teleport, staged move, or stunt prompt while the tour is armed.
   */
  notifyExternalResolution(): void {
    if (this.isHandlingSpace) return;
    if (!this.isActive() || this.paused) return;
    const snap = this.getSnapshot();
    if (!snap.step || snap.step.kind.type === "inspect") return;
    if (
      this.driver.hasPendingUnresolvedStuntPrompt() ||
      hasPendingInterrupt(this.store.getState()) ||
      Boolean(this.driver.hasResolvedInterruptBanner?.()) ||
      getPendingSpecialChoice(this.store.getState()) !== null ||
      getPendingRetreatFreeStrike(this.store.getState()) !== null ||
      isPendingMultiStepCombatReaction(this.store.getState())
    ) {
      // Stunt prompt, active interrupt frame, post-roll special choice, Retreat Free Strike queue, or interactive multi-step combat drawer is active — remain in Beat 1 until resolved
      this.emit();
      return;
    }
    if (this.phase === "armed") {
      this.advanceToFollowUpOrResolve(snap.step);
      this.emit();
    }
  }

  /**
   * Handles the smart multi-step Space cadence (or clicking the primary CTA pill):
   * - `Shift+Space`: skip directly to `k + 1` without rolling.
   * - Priority 1: Active staged reinforcement confirm, open AssistToast stunt prompt,
   *   or pending multi-step reaction (`combat_scatter`, `combat_pre_injury`, `combat_ledge_fall`,
   *   `combat_post_damage`, `retreat_free_strike`, `special_action_choice`) advances 1 sub-step!
   * - Priority 2: Execute active tour step Part 1/2 (arming Part 2/2 on combo steps) or Part 2/2.
   * - Priority 3: Advance to Tour Step `k + 1` once resolved (or on pure `inspect` steps with no pending action).
   */
  handleSpace(opts?: { shiftKey?: boolean }): boolean {
    if (!this.shouldInterceptSpace()) return false;
    const bench = this.getBench();
    if (!bench) return false;
    const step = bench.tourSteps[this.stepIndex];
    if (!step) return false;

    this.isHandlingSpace = true;
    try {
      return this.handleSpaceInner(step, opts);
    } finally {
      this.isHandlingSpace = false;
    }
  }

  private handleSpaceInner(
    step: ProvingGroundTourStep,
    opts?: { shiftKey?: boolean }
  ): boolean {

    if (opts?.shiftKey) {
      return this.skipNext();
    }

    // If a deferred animation-gated Part 2 arm is pending and user manually presses Space, arm Part 2 immediately!
    if (this.pendingFollowUpStep) {
      const pendingStep = this.pendingFollowUpStep;
      this.cancelPendingFollowUpTransition();
      this.commitArmFollowUpPart2(pendingStep);
      this.emit();
      return true;
    }

    // Priority 1A-0: Active Interrupt Stack frame advances 1 reaction at a time (NEVER skips to next tour step!)
    if (hasPendingInterrupt(this.store.getState())) {
      const stepped =
        this.driver.triggerActivePendingReaction?.() ||
        this.advanceSinglePendingInterruptHeadless();
      if (
        stepped &&
        step.kind.type !== "inspect" &&
        !hasPendingInterrupt(this.store.getState()) &&
        !this.driver.hasResolvedInterruptBanner?.() &&
        !isPendingMultiStepCombatReaction(this.store.getState()) &&
        !this.driver.hasPendingUnresolvedStuntPrompt()
      ) {
        this.advanceToFollowUpOrResolve(step);
      }
      this.emit();
      return stepped;
    }

    // Priority 1A-1: Dismiss visible post-roll interrupt dice banner before advancing
    if (this.driver.hasResolvedInterruptBanner?.()) {
      this.driver.dismissResolvedInterruptBanner?.();
      if (
        step.kind.type !== "inspect" &&
        !hasPendingInterrupt(this.store.getState()) &&
        !isPendingMultiStepCombatReaction(this.store.getState()) &&
        !getPendingSpecialChoice(this.store.getState()) &&
        !getPendingRetreatFreeStrike(this.store.getState()) &&
        !this.driver.hasPendingUnresolvedStuntPrompt() &&
        this.phase !== "resolved"
      ) {
        this.advanceToFollowUpOrResolve(step);
      }
      this.emit();
      return true;
    }

    // Priority 1A: Staged reinforcement confirmation takes precedence even on inspect-type phase steps (Step 5)
    if (this.driver.hasStagedReinforcement?.()) {
      const ok = this.driver.confirmStagedReinforcement?.() ?? false;
      this.emit();
      return ok;
    }

    const activeBeat = this.getActiveBeatSpec(step);

    // Priority 1B: Active multi-step combat reaction advances 1 sub-step at a time (NEVER jumps to next tour step!)
    if (isPendingMultiStepCombatReaction(this.store.getState())) {
      if (
        this.store.getState().pendingReaction?.kind === "combat_pre_injury" &&
        activeBeat.preferBloodbath
      ) {
        this.driver.enableStep2Bloodbath?.();
      }
      const stepped =
        this.driver.triggerActivePendingReaction?.() ||
        this.advanceSinglePendingMultiStepCombatHeadless(
          activeBeat.preferBloodbath
        );
      if (
        stepped &&
        step.kind.type !== "inspect" &&
        !hasPendingInterrupt(this.store.getState()) &&
        !isPendingMultiStepCombatReaction(this.store.getState()) &&
        !this.driver.hasPendingUnresolvedStuntPrompt()
      ) {
        this.advanceToFollowUpOrResolve(step);
      }
      this.emit();
      return stepped;
    }

    // Priority 1C: Interactive Retreat Free Strike queue
    const pendingRetreatFs = getPendingRetreatFreeStrike(this.store.getState());
    if (pendingRetreatFs) {
      if (this.driver.triggerActivePendingReaction?.()) {
        if (
          step.kind.type !== "inspect" &&
          getPendingRetreatFreeStrike(this.store.getState()) === null &&
          !isPendingMultiStepCombatReaction(this.store.getState())
        ) {
          this.advanceToFollowUpOrResolve(step);
        }
        this.emit();
        return true;
      }
      const curState = this.store.getState();
      const res = applyMatchAction(
        curState,
        {
          type: "resolve_retreat_free_strike",
          side: pendingRetreatFs.awaitingSide,
          reactionId: pendingRetreatFs.reactionId,
        },
        this.store.getRuleset()
      );
      if (res.ok) {
        this.store.replaceMatchState(res.state);
        if (
          step.kind.type !== "inspect" &&
          getPendingRetreatFreeStrike(this.store.getState()) === null
        ) {
          this.advanceToFollowUpOrResolve(step);
        }
        this.emit();
        return true;
      }
      return false;
    }

    // Priority 1D: Post-roll special action choice
    const pendingSpecial = getPendingSpecialChoice(this.store.getState());
    if (pendingSpecial) {
      if (this.driver.triggerActivePendingReaction?.()) {
        if (
          step.kind.type !== "inspect" &&
          getPendingSpecialChoice(this.store.getState()) === null
        ) {
          this.advanceToFollowUpOrResolve(step);
        }
        this.emit();
        return true;
      }
      const curState = this.store.getState();
      const actorProf = findProfileInState(curState, pendingSpecial.actorUnitId);
      const side = actorProf?.side ?? curState.activeSide ?? "south";
      const res = pendingSpecial.d3Allocator
        ? applyMatchAction(
            curState,
            {
              type: "resolve_special_choice",
              side,
              reactionId: pendingSpecial.reactionId,
              choice: "d3_allocate",
              standUp: pendingSpecial.d3Allocator.defaultStandUp,
              removeBlood: pendingSpecial.d3Allocator.defaultRemoveBlood,
              removeInfection: pendingSpecial.d3Allocator.defaultRemoveInfection,
            },
            this.store.getRuleset()
          )
        : applyMatchAction(
            curState,
            {
              type: "resolve_special_choice",
              side,
              reactionId: pendingSpecial.reactionId,
              choice:
                pendingSpecial.actionId === "gift_of_the_sacrament"
                  ? pendingSpecial.options.find((o) => o.choiceId === "infection")
                      ?.choiceId ?? pendingSpecial.options[0].choiceId
                  : pendingSpecial.actionId === "ammunition_sacrament"
                  ? pendingSpecial.options.find(
                      (o) => o.choiceId === "sacrament_wrath"
                    )?.choiceId ?? pendingSpecial.options[0].choiceId
                  : pendingSpecial.actionId === "school_of_medicine"
                  ? pendingSpecial.options.find((o) => o.choiceId === "stand_up")
                      ?.choiceId ??
                    pendingSpecial.options.find(
                      (o) => o.choiceId === "remove_infection"
                    )?.choiceId ??
                    pendingSpecial.options[0].choiceId
                  : pendingSpecial.options.find((o) => o.choiceId === "stand_up")
                      ?.choiceId ?? pendingSpecial.options[0].choiceId,
            },
            this.store.getRuleset()
          );
      if (res.ok) {
        this.store.replaceMatchState(res.state);
        if (
          step.kind.type !== "inspect" &&
          getPendingSpecialChoice(this.store.getState()) === null
        ) {
          this.advanceToFollowUpOrResolve(step);
        }
        this.emit();
        return true;
      }
      return false;
    }

    // Priority 1E: Open AssistToast stunt / Diving Charge prompt (or resolved stunt banner)
    if (this.driver.hasPendingUnresolvedStuntPrompt()) {
      const ok = this.driver.confirmStuntPrompt();
      if (ok && !this.driver.hasPendingUnresolvedStuntPrompt()) {
        if (step.kind.type !== "inspect") {
          this.advanceToFollowUpOrResolve(step);
        }
      }
      this.emit();
      return ok;
    }
    if (this.driver.hasOpenStuntPrompt?.()) {
      this.driver.dismissStuntPrompt?.();
      if (step.kind.type !== "inspect" && this.phase !== "resolved") {
        this.advanceToFollowUpOrResolve(step);
      }
      this.emit();
      return true;
    }

    // Pure inspect steps (no pending staged confirm or reaction) advance in 1 Space press
    if (step.kind.type === "inspect") {
      return this.advanceAfterResolved();
    }

    // Priority 3: Beat 2 — advance to next step once fully resolved
    if (this.phase === "resolved") {
      return this.advanceAfterResolved();
    }

    // Priority 2: Execute active sub-step (Part 1/N .. Part N/N)
    const activeStep = activeBeat.stepSpec;

    let executed = false;
    if (activeStep.kind.type === "stage_move") {
      executed = this.driver.confirmStagedMove();
    } else if (activeStep.kind.type === "declare_charge") {
      if (this.driver.executeChargeStep) {
        executed = this.driver.executeChargeStep(activeStep);
      } else {
        const curSt = this.store.getState();
        const actorProf = findProfileInState(curSt, activeStep.actorId);
        if (actorProf) {
          const res = applyMatchAction(
            curSt,
            {
              type: "declare_charge",
              side: actorProf.side,
              unitId: activeStep.actorId,
              targetUnitId: activeStep.kind.targetId,
              ...(activeStep.kind.manualBonusDice
                ? { manualBonusDice: activeStep.kind.manualBonusDice }
                : {}),
            },
            this.store.getRuleset()
          );
          if (res.ok) {
            this.store.replaceMatchState(res.state);
            executed = true;
          }
        }
      }
    } else if (
      activeStep.kind.type === "spell" &&
      activeStep.kind.spellId === LEFT_HAND_PATH_SPELL_ID
    ) {
      if (activeStep.kind.destination) {
        executed = this.driver.executeLeftHandPath(activeStep.actorId, {
          x: activeStep.kind.destination.x,
          y: activeStep.kind.destination.y,
        });
      }
    } else if (
      activeStep.kind.type === "spell" &&
      (activeStep.kind.spellId === "up_slavemaster" ||
        activeStep.kind.spellId === "up_goeticportal" ||
        activeStep.kind.spellId === "up_exquisitepain" ||
        activeStep.kind.spellId === "up_covetedposition")
    ) {
      const curSt = this.store.getState();
      const actorProf = findProfileInState(curSt, activeStep.actorId);
      if (actorProf) {
        if (activeStep.kind.spellId === "up_slavemaster" && activeStep.kind.targetId) {
          const res = applyMatchAction(
            curSt,
            {
              type: "cast_slavemaster",
              side: actorProf.side,
              unitId: actorProf.id,
              yokeFiendId: activeStep.kind.targetId,
              command: activeStep.kind.commandMode ?? "shoot",
              ...(activeStep.kind.commandTargetId
                ? { targetUnitId: activeStep.kind.commandTargetId }
                : {}),
            },
            this.store.getRuleset()
          );
          if (res.ok) {
            this.store.replaceMatchState(res.state);
            executed = true;
          }
        } else if (activeStep.kind.spellId !== "up_slavemaster") {
          const res = applyMatchAction(
            curSt,
            {
              type: "cast_goetic_spell",
              side: actorProf.side,
              unitId: actorProf.id,
              spellId: activeStep.kind.spellId,
              ...(activeStep.kind.targetId
                ? { targetUnitId: activeStep.kind.targetId }
                : {}),
              ...(activeStep.kind.sinTier
                ? { tier: activeStep.kind.sinTier }
                : {}),
              ...(activeStep.kind.destination
                ? { destPos: activeStep.kind.destination }
                : {}),
              ...(activeStep.kind.abductUnitId
                ? { abductUnitId: activeStep.kind.abductUnitId }
                : {}),
              ...(activeStep.kind.abductDestination
                ? {
                    abductDestPos: {
                      x: activeStep.kind.abductDestination.x,
                      y: activeStep.kind.abductDestination.y,
                    },
                  }
                : {}),
            },
            this.store.getRuleset()
          );
          if (res.ok) {
            this.store.replaceMatchState(res.state);
            executed = true;
          }
        }
      }
    } else if (
      activeStep.kind.type === "special_action" &&
      (activeStep.kind.actionId === "purge" ||
        activeStep.kind.actionId === "words_of_absolution")
    ) {
      const curSt = this.store.getState();
      const actorProf = findProfileInState(curSt, activeStep.actorId);
      if (actorProf) {
        let resolvedTargetId = activeStep.kind.targetId;
        if (activeStep.kind.actionId === "words_of_absolution") {
          const origU = resolvedTargetId ? curSt.units[resolvedTargetId] : undefined;
          if (!origU || origU.flags.includes("ooa")) {
            const fallenMarker = curSt.scenarioMarkers.find(
              (m) =>
                m.controlledBy === actorProf.side &&
                /martyrdom/i.test(m.label)
            );
            if (fallenMarker) {
              resolvedTargetId = `marker:${fallenMarker.id}`;
            }
          }
        }
        const res = applyMatchAction(
          curSt,
          {
            type: "unit_special_action",
            side: actorProf.side,
            unitId: actorProf.id,
            actionId: activeStep.kind.actionId,
            ...(resolvedTargetId ? { targetUnitId: resolvedTargetId } : {}),
            ...(activeStep.kind.destination
              ? {
                  targetPoint: {
                    x: activeStep.kind.destination.x,
                    y: activeStep.kind.destination.y,
                    z: activeStep.kind.destination.z ?? 0,
                  },
                }
              : {}),
            ...(activeStep.kind.preferLedgeDrop
              ? { preferLedgeDrop: true }
              : {}),
          },
          this.store.getRuleset()
        );
        if (res.ok) {
          this.store.replaceMatchState(res.state);
          executed = true;
        }
      }
    } else {
      executed = this.driver.executeCombatStep({
        autoDrainSteps: !activeStep.interactiveMultiStep,
      });
    }

    if (executed) {
      if (
        this.driver.hasPendingUnresolvedStuntPrompt() ||
        hasPendingInterrupt(this.store.getState()) ||
        getPendingSpecialChoice(this.store.getState()) !== null ||
        getPendingRetreatFreeStrike(this.store.getState()) !== null ||
        isPendingMultiStepCombatReaction(this.store.getState())
      ) {
        // Stay in Beat 1 until active interrupt / reaction / stunt prompt resolves
        this.emit();
      } else {
        this.advanceToFollowUpOrResolve(step);
        this.emit();
      }
    }
    return executed;
  }

  private advanceAfterResolved(): boolean {
    const bench = this.getBench();
    if (!bench) return false;
    this.driver.dismissStuntPrompt();
    const nextIdx = this.stepIndex + 1;
    if (nextIdx >= bench.tourSteps.length) {
      return this.arm(0, { forceCleanReset: true });
    }
    return this.arm(nextIdx, { preserveChain: true });
  }

  private emit(): void {
    this.driver.onStateChanged?.(this.getSnapshot());
  }
}

export interface BenchTourStepValidationResult {
  benchId: string;
  stepId: string;
  valid: boolean;
  reason: string | null;
}

/**
 * Headless CI validator verifying that a `ProvingGroundTourStep` references existing units/actions
 * and produces a legal, non-blocked pre-armed preview or confirmable staged move on its bench state.
 */
export function validateBenchTourStep(
  bench: ProvingGroundBenchSpec,
  step: ProvingGroundTourStep,
  ruleset: RulesetConstants
): BenchTourStepValidationResult {
  const baseState = step.buildStepState
    ? step.buildStepState(42)
    : bench.buildState();
  const phase = baseState.scenarioState?.phase ?? "activation";
  const hasActorId = Boolean(step.actorId && step.actorId.trim());
  const isPhaseLevelInspect =
    Boolean(step.buildStepState) &&
    step.kind.type === "inspect" &&
    (phase === "pre_deploy_markers" ||
      phase === "deployment" ||
      phase === "turn_start_reinforcements" ||
      phase === "post_deploy_secret");

  if (isPhaseLevelInspect) {
    if (hasActorId && !findProfileInState(baseState, step.actorId)) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Missing roster profile for actorId "${step.actorId}" on bench "${bench.id}".`,
      };
    }
    if (
      (!hasActorId || !baseState.units[step.actorId]) &&
      !step.focusPoint
    ) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Phase-level step "${step.id}" without a deployed actor must specify focusPoint.`,
      };
    }
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (
    !hasActorId ||
    !baseState.units[step.actorId] ||
    !findProfileInState(baseState, step.actorId)
  ) {
    return {
      benchId: bench.id,
      stepId: step.id,
      valid: false,
      reason: `Missing actorId "${step.actorId}" on bench "${bench.id}".`,
    };
  }

  if (step.focusTargetId && !baseState.units[step.focusTargetId]) {
    return {
      benchId: bench.id,
      stepId: step.id,
      valid: false,
      reason: `Missing focusTargetId "${step.focusTargetId}" on bench "${bench.id}".`,
    };
  }

  const prepared = prepareBenchStateForTourStep({
    bench,
    step,
    currentState: baseState,
    ruleset,
    canPreserveChain: false,
    seed: 42,
  });

  const kind = step.kind;

  if (kind.type === "inspect") {
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (kind.type === "special_action") {
    const opts = extractUnitSpecialActions(prepared, ruleset, step.actorId);
    const matched = opts.find((o) => o.actionId === kind.actionId);
    if (!matched) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Special action "${kind.actionId}" not found on actor "${step.actorId}".`,
      };
    }
    if (!matched.enabled) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Special action "${kind.actionId}" is disabled: ${matched.lockReason ?? "unknown"}.`,
      };
    }
    if (kind.targetId) {
      if (!prepared.units[kind.targetId]) {
        return {
          benchId: bench.id,
          stepId: step.id,
          valid: false,
          reason: `Special action targetId "${kind.targetId}" does not exist.`,
        };
      }
      if (!matched.legalTargets.some((t) => t.unitId === kind.targetId)) {
        return {
          benchId: bench.id,
          stepId: step.id,
          valid: false,
          reason: `Special action "${kind.actionId}" target "${kind.targetId}" is not in legalTargets.`,
        };
      }
    }
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (kind.type === "spell" && kind.spellId === LEFT_HAND_PATH_SPELL_ID) {
    if (!kind.destination) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Left-Hand Path step "${step.id}" is missing destination.`,
      };
    }
    const check = validateLeftHandPathDestination({
      state: prepared,
      ruleset,
      unitId: step.actorId,
      candidatePos: { x: kind.destination.x, y: kind.destination.y },
    });
    if (!check.valid) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Left-Hand Path destination invalid: ${check.reason ?? "unknown"}.`,
      };
    }
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (kind.type === "shoot" || kind.type === "melee" || kind.type === "spell") {
    const targetScenarioMarkerId =
      kind.type === "shoot" || kind.type === "melee"
        ? kind.targetScenarioMarkerId ?? null
        : null;
    const targetId = targetScenarioMarkerId
      ? null
      : kind.type === "melee"
      ? kind.targetId ?? null
      : kind.groundPoint
      ? null
      : kind.targetId ?? null;
    const targetPoint =
      kind.type === "melee" || targetScenarioMarkerId
        ? null
        : kind.groundPoint ?? null;

    if (targetId && !prepared.units[targetId]) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Combat targetId "${targetId}" does not exist on bench "${bench.id}".`,
      };
    }

    const { action, toggles } = findMatchingCombatActionForStep(
      prepared,
      ruleset,
      step
    );
    if (!action) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Combat action not found for step "${step.id}".`,
      };
    }
    if (!action.enabled) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Combat action "${action.shortLabel}" is disabled: ${action.disabledReason ?? "locked"}.`,
      };
    }

    if (targetScenarioMarkerId) {
      const cacheCheck = validateSupplyCacheAttackTarget({
        state: prepared,
        ruleset,
        attackerId: step.actorId,
        action,
        cacheId: targetScenarioMarkerId,
      });
      if (!cacheCheck.ok) {
        return {
          benchId: bench.id,
          stepId: step.id,
          valid: false,
          reason: `Supply Cache attack illegal: ${cacheCheck.reason}`,
        };
      }
      return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
    }

    const preview = buildCombatPreviewContext({
      state: prepared,
      ruleset,
      attackerId: step.actorId,
      action,
      targetUnitId: targetId,
      targetPoint,
      toggles,
    });
    if (!preview || !preview.legality.legal) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Combat preview illegal: ${preview?.legality.reason ?? "null preview"}.`,
      };
    }
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (kind.type === "stage_move") {
    // Full 3D path & canConfirmStagedMove check runs in validateBenchTourStepWithStore
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  if (kind.type === "declare_charge") {
    if (!prepared.units[kind.targetId]) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Charge targetId "${kind.targetId}" does not exist on bench "${bench.id}".`,
      };
    }
    const cands = evaluateChargeTargetCandidates(prepared, ruleset, step.actorId);
    const matched = cands.find((c) => c.targetId === kind.targetId);
    if (!matched || !matched.eligible) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Charge target "${kind.targetId}" is not eligible: ${matched?.ineligibleReason ?? "not found"}.`,
      };
    }
    return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
  }

  return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
}

/**
 * Full store-backed validator (including `stage_move` 3D path & `canConfirmStagedMove` check).
 */
export function validateBenchTourStepWithStore(
  store: EngineStore,
  bench: ProvingGroundBenchSpec,
  step: ProvingGroundTourStep
): BenchTourStepValidationResult {
  const ruleset = store.getRuleset();
  const baseCheck = validateBenchTourStep(bench, step, ruleset);
  if (!baseCheck.valid) return baseCheck;

  if (step.kind.type === "stage_move") {
    const prepared = prepareBenchStateForTourStep({
      bench,
      step,
      currentState: step.buildStepState
        ? step.buildStepState(42)
        : bench.buildState(),
      ruleset,
      canPreserveChain: false,
      seed: 42,
    });
    store.replaceMatchState(prepared);
    const stagedOk = stageMoveForTourStep(store, step);
    const staged = store.getStagedMove();
    const ev = staged
      ? evaluateStagedMoveGhost({ store, staged, shiftBypass: false })
      : null;
    if (!stagedOk || !ev) {
      return {
        benchId: bench.id,
        stepId: step.id,
        valid: false,
        reason: `Staged ${step.kind.mode} to (${step.kind.destination.x}, ${step.kind.destination.y}, z=${step.kind.destination.z}) is not confirmable.`,
      };
    }
  }

  return { benchId: bench.id, stepId: step.id, valid: true, reason: null };
}

function getBeat1CtaLabel(snap: BenchTourSnapshot): string {
  const step = snap.step;
  if (!step) return "Space";
  if (snap.awaitingInterruptTitle) {
    if (snap.awaitingInterruptKind === "evade_reposition") {
      if (snap.awaitingInterruptEvadeNeedsRoll) {
        return "Space: 🎲 Roll Evade";
      }
      const m = snap.awaitingInterruptEvadeMode;
      if (
        m === "time_slip" ||
        m === "temporal_assassin_redeploy" ||
        m === "temporal_slipstream"
      ) {
        return "Space: ✓ Confirm Blink";
      }
      if (m === "secret_paths_arrival" || m === "rapid_redeploy") {
        return "Space: ✓ Confirm Deploy";
      }
      return "Space: ✓ Confirm Evade";
    }
    if (snap.awaitingInterruptKind === "directional_forced_move") {
      return "Space: ✓ Confirm Forced Move";
    }
    if (
      snap.awaitingInterruptKind === "pre_roll_contest" ||
      snap.awaitingInterruptKind === "post_roll_reroll"
    ) {
      return "Space: 🎲 Roll Reaction";
    }
    if (snap.awaitingInterruptKind === "command_action") {
      return "Space: ⚡ Execute Command";
    }
    return "Space: 🛡 Resolve Reaction";
  }
  if (snap.awaitingInterruptBannerDismiss) {
    return "Space: ✓ Continue";
  }
  if (snap.awaitingStagedReinforcement) {
    return "Space: ✓ Confirm Deploy";
  }
  if (snap.awaitingPendingReactionKind === "combat_scatter") {
    return "Space: 💥 Resolve Scatter";
  }
  if (snap.awaitingPendingReactionKind === "combat_pre_injury") {
    return "Space: 🎲 Roll Injury";
  }
  if (snap.awaitingPendingReactionKind === "combat_ledge_fall") {
    return "Space: ⚠ Roll Ledge Check";
  }
  if (
    snap.awaitingPendingReactionKind === "combat_post_damage" ||
    snap.awaitingPendingReactionKind === "special_action_choice"
  ) {
    return "Space: ✓ Apply";
  }
  if (snap.awaitingRetreatFreeStrike) {
    return "Space: 🎲 Roll Free Strike";
  }
  if (snap.awaitingStuntConfirm) {
    return "Space: 🎲 Resolve Stunt";
  }
  if (step.kind.type === "inspect") {
    return "👁 Inspect · Space: Next Step →";
  }
  const partSuffix =
    snap.subStepTotal > 1 ? ` (${snap.subStepIndex + 1}/${snap.subStepTotal})` : "";
  if (snap.subStepIndex >= 1 && snap.activeFollowUpLabel) {
    return `Space: 🗡 ${snap.activeFollowUpLabel}${partSuffix}`;
  }
  if (step.kind.type === "declare_charge") {
    return `Space: ⚔ Declare Charge${partSuffix}`;
  }
  if (step.kind.type === "stage_move") {
    const word =
      step.kind.mode === "dash"
        ? "Dash"
        : step.kind.mode === "charge"
        ? "Charge"
        : step.kind.mode === "retreat"
        ? "Retreat"
        : "Move";
    return `Space: ✓ Confirm ${word}${partSuffix}`;
  }
  if (
    step.kind.type === "spell" &&
    step.kind.spellId === LEFT_HAND_PATH_SPELL_ID
  ) {
    return `Space: 🌀 Teleport${partSuffix}`;
  }
  return `Space: 🎲 Resolve${partSuffix}`;
}

/**
 * Renders the ordered `<ol class="tb-bench-step-list">` items for `.tb-bench-popover`,
 * inserting clean, non-clickable `.tb-bench-popover-group` section headers whenever
 * `step.subfactionGroup` transitions while preserving 1-based step numbering and
 * clickable step-jump buttons.
 */
export function renderBenchPopoverStepListHtml(
  bench: Pick<ProvingGroundBenchSpec, "id" | "tourSteps">
): string {
  let prevGroup: string | null = null;
  const rows: string[] = [];

  for (let idx = 0; idx < bench.tourSteps.length; idx += 1) {
    const step = bench.tourSteps[idx];
    const groupLabel = step.subfactionGroup.trim();
    if (groupLabel && groupLabel !== prevGroup) {
      rows.push(
        `<li class="tb-bench-popover-group" role="presentation">${escapeHtml(
          groupLabel
        )}</li>`
      );
      prevGroup = groupLabel;
    }
    rows.push(`
          <li>
            <button
              type="button"
              class="tb-bench-step-btn"
              data-bench-step-bench="${escapeHtml(bench.id)}"
              data-bench-step-idx="${idx}"
              title="${escapeHtml(
                `${groupLabel ? `${groupLabel} · ` : ""}${step.stationLabel}: ${step.title} — Expect: ${step.expect}`
              )}"
            >
              <span class="tb-bench-step-num">${idx + 1}.</span>
              <span class="tb-bench-step-text">
                <strong>${escapeHtml(step.title)}</strong>
                <span class="tb-bench-step-sep">—</span>
                <span class="tb-bench-step-exp">${escapeHtml(step.expect)}</span>
              </span>
            </button>
          </li>
        `);
  }

  return rows.join("");
}

export interface BenchTourBarCallbacks {
  isAutoPlayActive?: () => boolean;
  isCleanHudActive?: () => boolean;
  onToggleAutoPlay?: () => void;
  onToggleCleanHud?: () => void;
  onManualUserNav?: () => void;
}

/**
 * Compact dark tactical HUD widget anchored centered near the top of `#canvas-stage`
 * (visible strictly when `state.matchConfig?.provingGround === true`).
 */
export class BenchTourBar {
  private rootEl: HTMLDivElement;
  private controller: BenchTourController;
  private store: EngineStore;
  private callbacks: BenchTourBarCallbacks;

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    controller: BenchTourController,
    callbacks?: BenchTourBarCallbacks
  ) {
    this.store = store;
    this.controller = controller;
    this.callbacks = callbacks ?? {};

    this.rootEl = document.createElement("div");
    this.rootEl.id = "bench-tour-bar";
    this.rootEl.className = "bench-tour-bar hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Proving Ground Guided Step Queue");
    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("click", (e) => e.stopPropagation());
    canvasStageContainer.appendChild(this.rootEl);

    this.store.subscribe(() => {
      if (
        this.controller.getBench() &&
        this.store.getState().matchConfig?.provingGround !== true
      ) {
        this.controller.clear();
      } else {
        this.render(this.controller.getSnapshot());
      }
    });
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  render(snap: BenchTourSnapshot): void {
    if (!this.controller.isActive() || !snap.step) {
      this.rootEl.classList.add("hidden");
      this.rootEl.classList.remove(
        "is-paused",
        "is-resolved",
        "is-resolved-fail",
        "is-resolved-risky-fail"
      );
      this.rootEl.innerHTML = "";
      return;
    }

    this.rootEl.classList.remove("hidden");
    const stepNum = snap.stepIndex + 1;
    const isLast = stepNum >= snap.totalSteps;

    if (snap.paused) {
      this.rootEl.classList.add("is-paused");
      this.rootEl.classList.remove(
        "is-resolved",
        "is-resolved-fail",
        "is-resolved-risky-fail"
      );
      this.rootEl.innerHTML = `
        <button
          type="button"
          id="btour-resume"
          class="btour-resume-pill"
          title="Resume Space-driven Proving Ground guided tour"
        >
          🧪 Resume Tour (${stepNum}/${snap.totalSteps})
        </button>
      `;
      this.rootEl
        .querySelector<HTMLButtonElement>("#btour-resume")
        ?.addEventListener("click", () => this.controller.resumeTour());
      return;
    }

    const isFail =
      snap.phase === "resolved" && snap.resolvedOutcome === "fail";
    const isRiskyFail =
      snap.phase === "resolved" && snap.resolvedOutcome === "risky_fail";
    const isAnyFail = isFail || isRiskyFail;

    this.rootEl.classList.remove("is-paused");
    this.rootEl.classList.toggle(
      "is-resolved",
      snap.phase === "resolved" && !isAnyFail
    );
    this.rootEl.classList.toggle("is-resolved-fail", isFail);
    this.rootEl.classList.toggle("is-resolved-risky-fail", isRiskyFail);

    const ctaLabel =
      snap.phase === "resolved"
        ? isRiskyFail
          ? isLast
            ? "⚠ Risky Failed — ↺ Retry or Space: ↺ Restart"
            : "⚠ Risky Failed — ↺ Retry or Space: Next Step →"
          : isFail
          ? isLast
            ? "⚠ Roll Failed — ↺ Retry or Space: ↺ Restart"
            : "⚠ Roll Failed — ↺ Retry or Space: Next Step →"
          : isLast
          ? "✓ Bench Complete — Space: ↺ Restart"
          : "✓ Resolved — Space: Next Step →"
        : getBeat1CtaLabel(snap);

    const ctaClass =
      snap.phase === "resolved"
        ? isRiskyFail
          ? "btour-cta-btn is-risky-fail"
          : isFail
          ? "btour-cta-btn is-fail"
          : "btour-cta-btn is-resolved"
        : snap.step.kind.type === "inspect"
        ? "btour-cta-btn is-inspect"
        : "btour-cta-btn";

    const autoPlayOn = Boolean(this.callbacks.isAutoPlayActive?.());
    const cleanHudOn = Boolean(this.callbacks.isCleanHudActive?.());
    const showcaseBtnsHtml =
      this.callbacks.onToggleAutoPlay || this.callbacks.onToggleCleanHud
        ? `
          ${
            this.callbacks.onToggleAutoPlay
              ? `<button
                  type="button"
                  id="btour-autoplay"
                  class="btour-icon-btn btour-showcase-btn${
                    autoPlayOn ? " is-active" : ""
                  }"
                  title="${
                    autoPlayOn
                      ? "Pause hands-free Auto-Play loop"
                      : "Start hands-free Auto-Play loop across tour steps"
                  }"
                >${autoPlayOn ? "⏸ Pause" : "▶ Auto-Play"}</button>`
              : ""
          }
          ${
            this.callbacks.onToggleCleanHud
              ? `<button
                  type="button"
                  id="btour-clean-hud"
                  class="btour-icon-btn btour-showcase-btn${
                    cleanHudOn ? " is-active" : ""
                  }"
                  title="Toggle Clean HUD recording mode (hides sidebars & HUD chrome for full-stage capture)"
                >🎥 Clean HUD</button>`
              : ""
          }
        `
        : "";

    this.rootEl.innerHTML = `
      <div class="btour-row">
        <div class="btour-header-row">
          <div class="btour-left">
            <span class="btour-step-pill" title="${escapeHtml(
              `${snap.benchTitle} · ${snap.step.stationLabel}`
            )}">🧪 Step ${stepNum}/${snap.totalSteps}</span>
            <div class="btour-nav-group">
              <button
                type="button"
                id="btour-prev"
                class="btour-icon-btn"
                title="Previous Step (wraps 1 → ${snap.totalSteps})"
                ${snap.totalSteps <= 1 ? "disabled" : ""}
              >◀</button>
              <button
                type="button"
                id="btour-next"
                class="btour-icon-btn"
                title="Skip to Next Step (Shift+Space)"
              >▶</button>
              <button
                type="button"
                id="btour-retry"
                class="btour-icon-btn btour-retry-btn${
                  isAnyFail ? " is-highlighted" : ""
                }"
                title="Reset bench cleanly & re-arm Step ${stepNum}"
              >↺ Retry</button>
              ${showcaseBtnsHtml}
            </div>
          </div>
          <button
            type="button"
            id="btour-freeplay"
            class="btour-freeplay-btn"
            title="Pause tour so Space returns to normal free play"
          >✕ Free Play</button>
        </div>

        <div class="btour-copy" title="${escapeHtml(
          `${snap.step.subfactionGroup} · ${snap.step.stationLabel}: ${snap.step.title}\nExpect: ${snap.step.expect}`
        )}">
          ${
            snap.step.subfactionGroup.trim()
              ? `<div class="btour-group-line"><span class="btour-group-pill">${escapeHtml(
                  snap.step.subfactionGroup
                )}</span></div>`
              : ""
          }
          <div class="btour-title-line"><strong class="btour-title">${escapeHtml(
            snap.step.title
          )}</strong></div>
          <div class="btour-expect-line"><span class="btour-expect"><strong>Expect:</strong> ${escapeHtml(
            snap.step.expect
          )}</span></div>
        </div>

        <div class="btour-right">
          <button
            type="button"
            id="btour-cta"
            class="${ctaClass}"
            title="Press Space (or click) · Shift+Space skips"
          >${escapeHtml(ctaLabel)}</button>
        </div>
      </div>
    `;

    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-prev")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onManualUserNav?.();
        this.controller.prev();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-next")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onManualUserNav?.();
        this.controller.skipNext();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-retry")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onManualUserNav?.();
        this.controller.retry();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-autoplay")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onToggleAutoPlay?.();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-clean-hud")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onToggleCleanHud?.();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-cta")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onManualUserNav?.();
        this.controller.handleSpace();
      });
    this.rootEl
      .querySelector<HTMLButtonElement>("#btour-freeplay")
      ?.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.callbacks.onManualUserNav?.();
        this.controller.pauseToFreePlay();
      });
  }
}
