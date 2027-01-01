import {
  clampReinforcementCursorToLegalRail,
  validateDeploymentPlacement,
} from "../../engine/matchLoop";
import type { EngineStore } from "../../engine/state";
import type {
  EngineInterruptFrame,
  MatchState,
  Point2D,
  RulesetConstants,
} from "../../engine/types";
import {
  applyMatchAction,
  evaluateDirectionalForcedMovePath,
  evaluatePetalsBlastShiftPoint,
  getEligibleSinDonors,
  getOpponentSpendableSuccessRollPools,
  getScenarioDescriptor,
  getSilverDiceRemaining,
  resolveSideController,
  sinAllocationMapToDeductions,
  validateHarrowingAssaultDestination,
  validateLoudspeakersMoveDestination,
  validateSecretPathsArrivalDestination,
  validateSkirmisherEvadeDestination,
  validateTargetRingRedeployDestination,
  validateTimeSlipDestination,
} from "../../rulesets/v1_0";
import {
  bindSinDonorChipEvents,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinQueue,
} from "../sinDonorChips";
import {
  escapeHtml,
  parseManualDiceCsv,
  renderDarkStepperHtml,
  type CombatPanelCallbacks,
} from "./types";

/* ============================================================================
 * Priority-0 Controller-Scoped Interrupt Bar (`M8B.1`)
 * ----------------------------------------------------------------------------
 * Acyclic leaf under `src/ui/combatPanel/` (`0` upward imports to `../combatPanel`).
 * Renders whenever `state.interruptStack` has a top frame owned by a `"human"`
 * controller (including Hotseat, Proving Grounds, and solo human defense).
 * ========================================================================== */

export interface InterruptChoiceBarState {
  frameId: string;
  blessingSpent: number;
  bloodSpent: number;
  infectionSpent: number;
  usePieceOfSilver: boolean;
  showManualDice: boolean;
  manualDiceText: string;
  stagedEvadeDest: { x: number; y: number; z: number; rot: number } | null;
  sinAlloc: Record<string, number>;
  sinOrder: string[];
  sinAutoFilledCount: number;
}

export function createInterruptChoiceBarState(): InterruptChoiceBarState {
  return {
    frameId: "",
    blessingSpent: 0,
    bloodSpent: 0,
    infectionSpent: 0,
    usePieceOfSilver: false,
    showManualDice: false,
    manualDiceText: "",
    stagedEvadeDest: null,
    sinAlloc: {},
    sinOrder: [],
    sinAutoFilledCount: 0,
  };
}

export function resetInterruptChoiceBarState(
  st: InterruptChoiceBarState,
  callbacks?: CombatPanelCallbacks
): void {
  if (st.frameId) {
    callbacks?.onHoverPartnerUnit?.(null);
  }
  st.frameId = "";
  st.blessingSpent = 0;
  st.bloodSpent = 0;
  st.infectionSpent = 0;
  st.usePieceOfSilver = false;
  st.showManualDice = false;
  st.manualDiceText = "";
  st.stagedEvadeDest = null;
  st.sinAlloc = {};
  st.sinOrder = [];
  st.sinAutoFilledCount = 0;
}

export function validateRapidRedeployDestinationForUI(
  state: MatchState,
  ruleset: RulesetConstants,
  targetUnitId: string,
  dest: Point2D
): { ok: boolean; x: number; y: number; z: number; rot: number; reason: string | null } {
  const targetU = state.units[targetUnitId];
  const targetProf =
    state.rosters.south.profiles.find((p) => p.id === targetUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === targetUnitId);
  if (!targetProf || !targetU) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: 0,
      rot: 0,
      reason: "Rapid Redeployment target unit missing.",
    };
  }
  const unitsWithoutTarget = { ...state.units };
  delete unitsWithoutTarget[targetUnitId];
  const trialState: MatchState = {
    ...state,
    units: unitsWithoutTarget,
    scenarioState: state.scenarioState
      ? {
          ...state.scenarioState,
          phase: "deployment",
          deployment: state.scenarioState.deployment
            ? {
                ...state.scenarioState.deployment,
                wave: "standard",
              }
            : undefined,
        }
      : state.scenarioState,
  };
  const desc = getScenarioDescriptor(
    state.matchConfig?.scenarioId ?? "claim_no_mans_land"
  );
  const check = validateDeploymentPlacement(trialState, ruleset, desc, {
    unitId: targetUnitId,
    x: dest.x,
    y: dest.y,
    rot: targetU.rot,
    ignoreTurnOrder: true,
    useNormalFallback: true,
  });
  if (!check.ok) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: targetU.z,
      rot: targetU.rot,
      reason: check.reason,
    };
  }
  return {
    ok: true,
    x: Math.round(dest.x * 100) / 100,
    y: Math.round(dest.y * 100) / 100,
    z: check.z,
    rot: check.rot,
    reason: null,
  };
}

export function validateInterruptEvadePickForUI(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frame: EngineInterruptFrame;
  worldPoint: Point2D;
}): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  reason: string | null;
  badgeText: string;
} {
  const { state, ruleset, frame, worldPoint } = input;
  const spec = frame.evadeSpec;
  if (!spec || spec.rolledAllowanceInches == null) {
    return {
      ok: false,
      x: worldPoint.x,
      y: worldPoint.y,
      z: 0,
      rot: 0,
      reason: "Interrupt reposition spec missing.",
      badgeText: "⛔ Invalid reposition",
    };
  }
  const mode = spec.mode ?? "skirmisher_evade";
  const payload = (frame.payload ?? {}) as Record<string, unknown>;
  const evadeUnitId = spec.evadeUnitId;

  if (mode === "harrowing_assault") {
    const check = validateHarrowingAssaultDestination(
      state,
      ruleset,
      evadeUnitId,
      String(payload.victimId ?? ""),
      worldPoint
    );
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `✓ Assault ${check.spentInches.toFixed(1)}"`
        : `⛔ ${check.reason ?? "Illegal Harrowing Assault spot"}`,
    };
  }

  if (mode === "loudspeakers") {
    const check = validateLoudspeakersMoveDestination(
      state,
      ruleset,
      evadeUnitId,
      (payload.nearestVisibleEnemyId as string | null) ?? null,
      worldPoint
    );
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `✓ Advance ${check.spentInches.toFixed(1)}"`
        : `⛔ ${check.reason ?? "Illegal Loudspeakers spot"}`,
    };
  }

  if (
    mode === "temporal_assassin_redeploy" ||
    mode === "temporal_slipstream"
  ) {
    const anchorId = String(
      spec.anchorUnitId ?? payload.target2Id ?? payload.targetId ?? ""
    );
    const check = validateTargetRingRedeployDestination(
      state,
      ruleset,
      evadeUnitId,
      anchorId,
      worldPoint,
      1.0
    );
    const icon = mode === "temporal_slipstream" ? "🏹" : "⏳";
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `${icon} Blink (${check.gapInches.toFixed(2)}")`
        : `⛔ ${check.reason ?? 'Must blink within 1.0" of target'}`,
    };
  }

  if (mode === "time_slip") {
    const check = validateTimeSlipDestination(
      state,
      ruleset,
      evadeUnitId,
      worldPoint
    );
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `⏳ Time Slip ${check.centerDistInches.toFixed(1)}"`
        : `⛔ ${check.reason ?? 'Must blink ≤6.0" & >1.0" from enemies'}`,
    };
  }

  if (mode === "secret_paths_arrival") {
    const desc = getScenarioDescriptor(
      state.matchConfig?.scenarioId ?? "claim_no_mans_land"
    );
    const assassinProf =
      state.rosters.south.profiles.find((p) => p.id === evadeUnitId) ??
      state.rosters.north.profiles.find((p) => p.id === evadeUnitId) ??
      null;
    const clamped = assassinProf
      ? clampReinforcementCursorToLegalRail(
          state,
          ruleset,
          desc,
          assassinProf,
          worldPoint,
          { allFourEdges: true }
        )
      : null;
    const candPt =
      clamped && clamped.valid
        ? { x: clamped.x, y: clamped.y, z: clamped.z }
        : worldPoint;
    const check = validateSecretPathsArrivalDestination(
      state,
      ruleset,
      desc,
      evadeUnitId,
      candPt
    );
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `🌑 Edge Arrival (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")`
        : `⛔ ${check.reason ?? 'Must arrive on edge >8" from enemies'}`,
    };
  }

  if (mode === "rapid_redeploy") {
    const check = validateRapidRedeployDestinationForUI(
      state,
      ruleset,
      evadeUnitId,
      worldPoint
    );
    return {
      ok: check.ok,
      x: check.x,
      y: check.y,
      z: check.z,
      rot: check.rot,
      reason: check.reason,
      badgeText: check.ok
        ? `🔁 DZ Redeploy (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")`
        : `⛔ ${check.reason ?? "Must deploy inside your Deployment Zone"}`,
    };
  }

  const check = validateSkirmisherEvadeDestination(
    state,
    ruleset,
    evadeUnitId,
    spec.rolledAllowanceInches,
    worldPoint
  );
  return {
    ok: check.ok,
    x: check.x,
    y: check.y,
    z: check.z,
    rot: check.rot,
    reason: check.reason,
    badgeText: check.ok
      ? `✓ Evade ${check.spentInches.toFixed(1)}"`
      : `⛔ ${check.reason ?? "Illegal evade destination"}`,
  };
}

export interface RenderPendingInterruptBarContext {
  panelEl: HTMLElement;
  store: EngineStore;
  callbacks: CombatPanelCallbacks;
  intState: InterruptChoiceBarState;
  rerender: () => void;
}

export function renderPendingInterruptBar(
  ctx: RenderPendingInterruptBarContext,
  state: MatchState,
  frame: EngineInterruptFrame
): void {
  const { panelEl, store, callbacks, intState, rerender } = ctx;
  const ruleset = store.getRuleset();

  if (intState.frameId !== frame.frameId) {
    resetInterruptChoiceBarState(intState, callbacks);
    intState.frameId = frame.frameId;
  }

  const sideLabel = frame.controllerSide === "south" ? "SOUTH" : "NORTH";
  const sideClass =
    frame.controllerSide === "south" ? "is-south" : "is-north";

  const sourceUnit = state.units[frame.sourceUnitId];
  const sourceProf =
    state.rosters.south.profiles.find((p) => p.id === frame.sourceUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === frame.sourceUnitId);

  const isRepositionStage =
    frame.kind === "evade_reposition" &&
    frame.evadeSpec != null &&
    frame.evadeSpec.rolledAllowanceInches != null;
  const isDirectionalForcedMove =
    frame.kind === "directional_forced_move" && frame.forcedMoveSpec != null;
  const rolledEvadeInches = frame.evadeSpec?.rolledAllowanceInches ?? 0;
  const evadeMode = frame.evadeSpec?.mode ?? "skirmisher_evade";
  const payload = (frame.payload ?? {}) as Record<string, unknown>;
  const isPetalsPlaceStage =
    payload.rule === "petals_of_blood_roses" && payload.phase === "place";

  let evadeStatusHtml = "";
  let evadeDestValid = false;
  if (isPetalsPlaceStage) {
    const shiftDist = Number(payload.rolledShiftInches ?? 1);
    const curCenter = payload.currentBlastCenter as
      | { x: number; y: number; z: number }
      | undefined;
    const origTgtId = (payload.originalTargetUnitId as string | null) ?? null;
    const origTgtPt =
      (payload.originalTargetPoint as { x: number; y: number; z: number } | null) ??
      null;
    if (intState.stagedEvadeDest && curCenter) {
      const ev = evaluatePetalsBlastShiftPoint({
        state,
        ruleset,
        currentBlastCenter: curCenter,
        shiftDistInches: shiftDist,
        candidate: intState.stagedEvadeDest,
        originalTargetUnitId: origTgtId,
        originalTargetPoint: origTgtPt,
      });
      evadeDestValid = ev.ok;
      evadeStatusHtml = ev.ok
        ? `<span class="cbt-int-evade-pill is-valid">🌹 Shift ${shiftDist}" → (${ev.point.x.toFixed(
            1
          )}", ${ev.point.y.toFixed(1)}") ✓ LoS</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            ev.reason ?? "Invalid BLAST shift point"
          )}</span>`;
    } else {
      evadeStatusHtml = `<span class="cbt-int-evade-pill">🌹 Click a point on the ${shiftDist}" ring (LoS to original target) or Confirm Optimal Shift</span>`;
    }
  } else if (isDirectionalForcedMove && frame.forcedMoveSpec) {
    const maxDist = frame.forcedMoveSpec.maxInches;
    if (intState.stagedEvadeDest) {
      const ev = evaluateDirectionalForcedMovePath(
        state,
        ruleset,
        frame.forcedMoveSpec.movedUnitId,
        maxDist,
        intState.stagedEvadeDest
      );
      evadeDestValid = ev.ok;
      const warnParts: string[] = [];
      if (ev.freeStrikeEnemyIds.length > 0) {
        warnParts.push(`⚠ ${ev.freeStrikeEnemyIds.length} Free Strike(s)`);
      }
      if (ev.sheerClimbEvent) warnParts.push("⚠ Climb Roll");
      if (ev.gapJumpEvent) warnParts.push("⚠ Gap Jump");
      if (ev.fallEvent) warnParts.push(`⚠ Fall ${ev.fallEvent.dropInches.toFixed(1)}"`);
      const warnSuffix = warnParts.length > 0 ? ` • ${warnParts.join(" · ")}` : "";
      evadeStatusHtml = ev.ok
        ? `<span class="cbt-int-evade-pill is-valid">✓ Straight-Line ${ev.spentInches.toFixed(
            1
          )}" → (${ev.x.toFixed(1)}", ${ev.y.toFixed(1)}")${escapeHtml(warnSuffix)}</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            ev.reason ?? "Illegal forced move destination"
          )}</span>`;
    } else {
      evadeStatusHtml = `<span class="cbt-int-evade-pill">➡ Click on the board to stage straight-line move for [${escapeHtml(
        sourceProf?.code ?? frame.sourceUnitId
      )}] (≤${maxDist}")</span>`;
    }
  } else if (isRepositionStage && intState.stagedEvadeDest) {
    if (evadeMode === "harrowing_assault") {
      const victimId = String(payload.victimId ?? "");
      const check = validateHarrowingAssaultDestination(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        victimId,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      const bonusNote =
        check.ok && check.adjacentOtherEnemyIds.length > 0
          ? " • ⚔ Bonus Fight Unlocked!"
          : "";
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">✓ Assault ${check.spentInches.toFixed(
            1
          )}" → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")${bonusNote}</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? "Illegal Harrowing Assault spot"
          )}</span>`;
    } else if (evadeMode === "loudspeakers") {
      const nearestId = (payload.nearestVisibleEnemyId as string | null) ?? null;
      const check = validateLoudspeakersMoveDestination(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        nearestId,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">✓ Advance ${check.spentInches.toFixed(
            1
          )}" → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")${
            check.enteredEnemyMelee ? " • ⚔ Counts as Charging" : ""
          }</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? "Illegal Loudspeakers spot"
          )}</span>`;
    } else if (evadeMode === "time_slip") {
      const check = validateTimeSlipDestination(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">⏳ Time Slip ${check.centerDistInches.toFixed(
            1
          )}" → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? "Illegal Time Slip spot"
          )}</span>`;
    } else if (
      evadeMode === "temporal_assassin_redeploy" ||
      evadeMode === "temporal_slipstream"
    ) {
      const anchorId = String(
        frame.evadeSpec!.anchorUnitId ??
          payload.target2Id ??
          payload.targetId ??
          ""
      );
      const check = validateTargetRingRedeployDestination(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        anchorId,
        intState.stagedEvadeDest,
        1.0
      );
      evadeDestValid = check.ok;
      const icon = evadeMode === "temporal_slipstream" ? "🏹" : "⏳";
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">${icon} Blink (${check.gapInches.toFixed(
            2
          )}" from target) → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? 'Must redeploy within 1.0" of target'
          )}</span>`;
    } else if (evadeMode === "secret_paths_arrival") {
      const desc = getScenarioDescriptor(
        state.matchConfig?.scenarioId ?? "claim_no_mans_land"
      );
      const check = validateSecretPathsArrivalDestination(
        state,
        ruleset,
        desc,
        frame.evadeSpec!.evadeUnitId,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">🌑 Edge Arrival → (${check.x.toFixed(
            1
          )}", ${check.y.toFixed(1)}")</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? 'Must arrive on a battlefield edge >8" from enemies'
          )}</span>`;
    } else if (evadeMode === "rapid_redeploy") {
      const check = validateRapidRedeployDestinationForUI(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">🔁 Staged Redeploy → (${check.x.toFixed(
            1
          )}", ${check.y.toFixed(1)}")</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? "Must deploy inside your Deployment Zone"
          )}</span>`;
    } else {
      const check = validateSkirmisherEvadeDestination(
        state,
        ruleset,
        frame.evadeSpec!.evadeUnitId,
        rolledEvadeInches,
        intState.stagedEvadeDest
      );
      evadeDestValid = check.ok;
      evadeStatusHtml = check.ok
        ? `<span class="cbt-int-evade-pill is-valid">✓ Evade ${check.spentInches.toFixed(
            1
          )}" → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")</span>`
        : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
            check.reason ?? "Illegal evade spot"
          )}</span>`;
    }
  } else if (isRepositionStage) {
    evadeStatusHtml =
      evadeMode === "harrowing_assault"
        ? `<span class="cbt-int-evade-pill">⚔ Click on the board to move [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}] up to 3" (0 Free Strikes, may enter ≤1" of enemies)</span>`
        : evadeMode === "loudspeakers"
        ? `<span class="cbt-int-evade-pill">📢 Click Auto-Advance or pick a 3" destination for [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}]</span>`
        : evadeMode === "time_slip"
        ? `<span class="cbt-int-evade-pill">⏳ Click ≤6.0" center-to-center (>1" from all enemies) to Time Slip [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}]</span>`
        : evadeMode === "temporal_assassin_redeploy" ||
          evadeMode === "temporal_slipstream"
        ? `<span class="cbt-int-evade-pill">⏳ Click within 1.0" of the highlighted target to blink [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}]</span>`
        : evadeMode === "secret_paths_arrival"
        ? `<span class="cbt-int-evade-pill">🌑 Click any green battlefield edge (>8" from enemies) to deploy [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}]</span>`
        : evadeMode === "rapid_redeploy"
        ? `<span class="cbt-int-evade-pill">🔁 Click a legal Deployment Zone spot to redeploy [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}]</span>`
        : `<span class="cbt-int-evade-pill">💨 Click or drag [${escapeHtml(
            sourceProf?.code ?? frame.sourceUnitId
          )}] on the board (≤${rolledEvadeInches}", >1" from enemies)</span>`;
  }

  // Optional marker / Silver 6 controls for `pre_roll_contest` (e.g. Black Grail Shield)
  let contestControlsHtml = "";
  if (frame.supportsMarkerSpend && sourceProf && sourceUnit) {
    const maxBless = Math.max(0, Math.round(sourceUnit.markers.blessing ?? 0));
    const oppSide = frame.controllerSide === "south" ? "north" : "south";
    const oppIsHuman = resolveSideController(state, oppSide) === "human";
    const oppPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: sourceProf,
      uState: sourceUnit,
      catalog: ruleset.catalog,
    });
    intState.blessingSpent = Math.min(maxBless, Math.max(0, intState.blessingSpent));
    intState.bloodSpent = oppIsHuman
      ? Math.min(oppPools.bloodMax, Math.max(0, intState.bloodSpent))
      : 0;
    intState.infectionSpent = oppIsHuman
      ? Math.min(oppPools.infectionMax, Math.max(0, intState.infectionSpent))
      : 0;

    const silverRem = getSilverDiceRemaining(state, frame.controllerSide, ruleset);
    if (silverRem <= 0 && intState.usePieceOfSilver) {
      intState.usePieceOfSilver = false;
    }

    const parts: string[] = [];
    if (maxBless > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Spend Blessing Markers (+1D each)">
          <span>✨ Bless</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-bless",
            min: 0,
            max: maxBless,
            value: intState.blessingSpent,
          })}
        </label>
      `);
    }
    if (oppIsHuman && oppPools.bloodMax > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Opponent Blood spend (-1D each)">
          <span>🩸 Opp Blood</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-blood",
            min: 0,
            max: oppPools.bloodMax,
            value: intState.bloodSpent,
          })}
        </label>
      `);
    }
    if (oppIsHuman && oppPools.infectionMax > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Opponent Infection spend (-1D each)">
          <span>☣ Opp Infect</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-infect",
            min: 0,
            max: oppPools.infectionMax,
            value: intState.infectionSpent,
          })}
        </label>
      `);
    }
    if (silverRem > 0) {
      parts.push(`
        <button type="button" id="cbt-int-silver-toggle" class="mini-btn cbt-silver-chip${
          intState.usePieceOfSilver ? " is-active" : ""
        }" title="Piece of Silver: substitute 1 rolled D6 with a fixed 6 (${silverRem}/3 remaining)">
          🪙 Silver 6 (${silverRem}/3)
        </button>
      `);
    }
    if (parts.length > 0) {
      contestControlsHtml = `<div class="cbt-int-contest-controls">${parts.join("")}</div>`;
    }
  }

  const optionsHtml = frame.options
    .map((opt, idx) => {
      const requiresStagedDest =
        (isRepositionStage &&
          (opt.id === "confirm_evade" ||
            opt.id === "confirm_harrowing" ||
            opt.id === "confirm_loudspeakers")) ||
        (isDirectionalForcedMove && opt.id === "confirm_forced_move");
      const disabled = Boolean(opt.disabled || (requiresStagedDest && !evadeDestValid));
      const toneCls =
        opt.tone === "primary"
          ? "primary-btn"
          : opt.tone === "danger"
          ? "danger-btn"
          : "secondary-btn";
      const primaryId =
        idx === 0 && !disabled ? ' id="cbt-interrupt-primary-btn"' : "";
      const hlAttr = opt.highlightUnitId
        ? ` data-int-hl="${escapeHtml(opt.highlightUnitId)}"`
        : "";
      const titleAttr = opt.detail
        ? ` title="${escapeHtml(opt.detail)}"`
        : "";
      return `
        <button
          type="button"${primaryId}
          class="action-btn ${toneCls} compact-btn cbt-int-opt-btn"
          data-int-option="${escapeHtml(opt.id)}"${hlAttr}${titleAttr}${
            disabled ? " disabled" : ""
          }
        >${escapeHtml(opt.label)}</button>
      `;
    })
    .join("");

  const commandedProf = frame.commandedUnitId
    ? state.rosters.south.profiles.find((p) => p.id === frame.commandedUnitId) ??
      state.rosters.north.profiles.find((p) => p.id === frame.commandedUnitId)
    : null;
  const commandBadgeHtml = commandedProf
    ? `<span class="cbt-interrupt-side-badge is-command">⚡ COMMAND: [${escapeHtml(
        commandedProf.code
      )}]</span>`
    : "";

  const donorSpec = frame.donorSpec ?? null;
  const intDonors = donorSpec
    ? getEligibleSinDonors(
        state,
        ruleset,
        donorSpec.side,
        donorSpec.casterId
      )
    : [];
  const defaultDonorCost = donorSpec
    ? Math.max(0, ...Object.values(donorSpec.costByOptionId ?? {}))
    : 0;
  let donorChipsHtml = "";
  if (donorSpec) {
    const reqCost = Math.max(0, Math.round(defaultDonorCost));
    if (donorSpec.freeByOverride) {
      donorChipsHtml = renderSinDonorChipsHtml({
        groupKey: "int-goetic",
        donors: intDonors,
        cost: reqCost,
        allocation: {},
        label: donorSpec.overrideLabel ?? frame.title,
        compact: true,
        freeByBrandOfMoloch: true,
      });
    } else if (reqCost > 0) {
      if (intState.sinOrder.length === 0 && Object.keys(intState.sinAlloc).length === 0) {
        const seeded = seedFrontlineSinQueue(intDonors, reqCost);
        intState.sinAlloc = seeded.allocation;
        intState.sinOrder = seeded.donorOrder;
        intState.sinAutoFilledCount = seeded.autoFilledCount;
      } else {
        const rec = reconcileSinDonorQueue(
          intDonors,
          reqCost,
          intState.sinAlloc,
          intState.sinOrder,
          intState.sinAutoFilledCount
        );
        intState.sinAlloc = rec.allocation;
        intState.sinOrder = rec.donorOrder;
        intState.sinAutoFilledCount = rec.autoFilledCount;
      }
      donorChipsHtml = renderSinDonorChipsHtml({
        groupKey: "int-goetic",
        donors: intDonors,
        cost: reqCost,
        allocation: intState.sinAlloc,
        donorOrder: intState.sinOrder,
        autoFilledCount: intState.sinAutoFilledCount,
        label: frame.title,
        compact: true,
      });
    }
  }

  panelEl.classList.remove("hidden");
  panelEl.innerHTML = `
    <div class="cbt-head cbt-interrupt-head">
      <div class="cbt-interrupt-title-row">
        <span class="cbt-interrupt-side-badge ${sideClass}" data-interrupt-side="${frame.controllerSide}">
          🛡 ${sideLabel} REACTION
        </span>
        ${commandBadgeHtml}
        <strong class="cbt-interrupt-title">${escapeHtml(frame.title)}</strong>
      </div>
      <div class="cbt-interrupt-meta">
        <button type="button" id="cbt-int-manual-toggle" class="mini-btn${
          intState.showManualDice ? " primary-mini" : ""
        }" title="Optional physical dice override">🎲</button>
      </div>
    </div>
    <div class="cbt-interrupt-body">
      <div class="cbt-interrupt-summary">${escapeHtml(frame.summary)}</div>
      ${evadeStatusHtml}
      ${donorChipsHtml}
      ${contestControlsHtml}
      ${
        intState.showManualDice
          ? `<div class="cbt-int-manual-row">
               <input type="text" id="cbt-int-manual-input" class="field-input compact-input" placeholder="Physical dice e.g. 5,6" value="${escapeHtml(
                 intState.manualDiceText
               )}" />
             </div>`
          : ""
      }
      <div class="cbt-interrupt-actions">${optionsHtml}</div>
    </div>
  `;

  // Bind optional contest controls
  const bindStepper = (
    id: string,
    onChange: (val: number) => void
  ): void => {
    const el = panelEl.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) return;
    el.addEventListener("change", () => {
      onChange(Math.max(0, Number.parseInt(el.value, 10) || 0));
      rerender();
    });
    const wrap = el.closest("[data-stepper-wrap]");
    wrap?.querySelectorAll<HTMLButtonElement>("[data-stepper-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dir = Number.parseInt(btn.dataset.stepperDir ?? "0", 10);
        const min = Number.parseInt(el.min || "0", 10);
        const max = Number.parseInt(el.max || "0", 10);
        const cur = Number.parseInt(el.value || "0", 10) || 0;
        const next = Math.max(min, Math.min(max, cur + dir));
        onChange(next);
        rerender();
      });
    });
  };
  bindStepper("cbt-int-bless", (v) => {
    intState.blessingSpent = v;
  });
  bindStepper("cbt-int-blood", (v) => {
    intState.bloodSpent = v;
  });
  bindStepper("cbt-int-infect", (v) => {
    intState.infectionSpent = v;
  });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-int-silver-toggle")
    ?.addEventListener("click", () => {
      intState.usePieceOfSilver = !intState.usePieceOfSilver;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-int-manual-toggle")
    ?.addEventListener("click", () => {
      intState.showManualDice = !intState.showManualDice;
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-int-manual-input")
    ?.addEventListener("input", (e) => {
      intState.manualDiceText = (e.target as HTMLInputElement).value;
    });

  if (donorSpec && !donorSpec.freeByOverride && defaultDonorCost > 0) {
    bindSinDonorChipEvents(panelEl, {
      groupKey: "int-goetic",
      donors: intDonors,
      cost: defaultDonorCost,
      currentAllocation: intState.sinAlloc,
      donorOrder: intState.sinOrder,
      autoFilledCount: intState.sinAutoFilledCount,
      onChange: (nextAlloc, _nextCost, nextQueue) => {
        intState.sinAlloc = nextAlloc;
        if (nextQueue?.donorOrder) intState.sinOrder = nextQueue.donorOrder;
        if (nextQueue?.autoFilledCount !== undefined) {
          intState.sinAutoFilledCount = nextQueue.autoFilledCount;
        }
        rerender();
      },
    });
  }

  // Bind hover partner locator & click dispatch on option buttons
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-int-option]")
    .forEach((btn) => {
      const hlUnitId = btn.dataset.intHl || frame.sourceUnitId;
      btn.addEventListener("pointerenter", () => {
        callbacks.onHoverPartnerUnit?.(hlUnitId, frame.sourceUnitId);
      });
      btn.addEventListener("pointerleave", () => {
        callbacks.onHoverPartnerUnit?.(null);
      });
      btn.addEventListener("focus", () => {
        callbacks.onHoverPartnerUnit?.(hlUnitId, frame.sourceUnitId);
      });
      btn.addEventListener("blur", () => {
        callbacks.onHoverPartnerUnit?.(null);
      });
      btn.addEventListener("click", () => {
        const optId = btn.dataset.intOption ?? "";
        if (!optId) return;
        callbacks.onBeforeHumanAction?.();
        callbacks.onHoverPartnerUnit?.(null);
        const manualDice = intState.showManualDice
          ? parseManualDiceCsv(intState.manualDiceText)
          : null;
        let sinDeductionsPayload: { unitId: string; amount: number }[] | undefined;
        if (donorSpec && !donorSpec.freeByOverride) {
          const desiredCost = donorSpec.costByOptionId?.[optId] ?? 0;
          if (desiredCost > 0) {
            const deds = sinAllocationMapToDeductions(intDonors, intState.sinAlloc);
            const sum = deds.reduce((s, d) => s + d.amount, 0);
            if (sum === desiredCost) {
              sinDeductionsPayload = deds;
            }
          }
        }
        const res = applyMatchAction(
          store.getState(),
          {
            type: "resolve_interrupt",
            side: frame.controllerSide,
            frameId: frame.frameId,
            optionId: optId,
            ...(sinDeductionsPayload ? { sinDeductions: sinDeductionsPayload } : {}),
            ...(isRepositionStage &&
            (optId === "confirm_evade" ||
              optId === "confirm_harrowing" ||
              optId === "confirm_loudspeakers") &&
            intState.stagedEvadeDest
              ? { evadeDestination: { ...intState.stagedEvadeDest } }
              : {}),
            ...(isDirectionalForcedMove &&
            optId === "confirm_forced_move" &&
            intState.stagedEvadeDest
              ? { forcedMoveDestination: { ...intState.stagedEvadeDest } }
              : {}),
            ...(isPetalsPlaceStage &&
            optId === "confirm_shift" &&
            intState.stagedEvadeDest
              ? { shiftPoint: { ...intState.stagedEvadeDest } }
              : {}),
            ...(frame.supportsMarkerSpend
              ? {
                  blessingSpent: intState.blessingSpent,
                  bloodSpent: intState.bloodSpent,
                  infectionSpent: intState.infectionSpent,
                  usePieceOfSilver: intState.usePieceOfSilver,
                }
              : {}),
            ...(manualDice ? { manualDice } : {}),
          },
          store.getRuleset()
        );
        if (!res.ok) {
          callbacks.onToast(res.reason, "error");
          return;
        }
        resetInterruptChoiceBarState(intState, callbacks);
        store.replaceMatchState(res.state);
        callbacks.onToast(res.summary, "info");
        callbacks.onActionResolved?.();
      });
    });
}
