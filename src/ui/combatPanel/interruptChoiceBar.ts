import { computeActionOdds, formatOddsPercent } from "../../engine/diceOdds";
import { getBaseRadiiInches } from "../../engine/geometry";
import {
  clampPointToDeploymentBounds,
  clampReinforcementCursorToLegalRail,
  validateDeploymentPlacement,
} from "../../engine/matchLoop";
import type { EngineStore } from "../../engine/state";
import type {
  DiceRulesConfig,
  EngineInterruptFrame,
  MatchState,
  Point2D,
  RollLogEntry,
  RulesetConstants,
  Side,
} from "../../engine/types";
import {
  applyMatchAction,
  evaluateDirectionalForcedMovePath,
  evaluatePetalsBlastShiftPoint,
  formatDiceRollBreakdown,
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
  type DirectionalForcedMoveEvaluation,
} from "../../rulesets/v1_0";
import { getEffectiveFxSpeedMode, type FxSpeedMode } from "../fxSpeed";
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
 * Priority-0 Controller-Scoped Interrupt Bar (`M8B.1` + `M8B.6`)
 * ----------------------------------------------------------------------------
 * Acyclic leaf under `src/ui/combatPanel/` (`0` upward imports to `../combatPanel`).
 * Renders whenever `state.interruptStack` has a top frame owned by a `"human"`
 * controller, with 3-zone header/controls/actions grammar, live 2D6 odds chips,
 * labeled `🎲 Physical D6s`, ray-clamped canvas movement helpers, and an
 * `AssistToast`-style post-roll dice outcome banner with pointer-safe timer.
 * ========================================================================== */

export const INTERRUPT_ROLL_BANNER_BASE_MS = 1400;

/**
 * Pure post-roll banner auto-advance delay scaled by `fxSpeed.ts`:
 * - `"1x"` -> `1400ms`
 * - `"2x"` -> `700ms`
 * - `"instant"` (default in headless Node tests) -> `0ms`
 */
export function computeInterruptRollAutoCloseDelayMs(
  mode?: FxSpeedMode
): number {
  const eff = mode ?? getEffectiveFxSpeedMode();
  switch (eff) {
    case "1x":
      return INTERRUPT_ROLL_BANNER_BASE_MS;
    case "2x":
      return Math.round(INTERRUPT_ROLL_BANNER_BASE_MS * 0.5);
    case "instant":
      return 0;
  }
}

export interface InterruptResolvedDiceBanner {
  title: string;
  side: Side;
  diceText: string;
  outcomeText: string;
  isPass: boolean;
  breakdownText: string;
}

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
  resolvedBanner: InterruptResolvedDiceBanner | null;
  bannerTimer: unknown;
  bannerRemainingMs: number;
  bannerStartedAtMs: number;
  bannerPointerLeftSinceResolved: boolean;
  bannerPausedByHover: boolean;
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
    resolvedBanner: null,
    bannerTimer: null,
    bannerRemainingMs: 0,
    bannerStartedAtMs: 0,
    bannerPointerLeftSinceResolved: false,
    bannerPausedByHover: false,
  };
}

export function clearInterruptBannerTimer(st: InterruptChoiceBarState): void {
  if (st.bannerTimer !== null && st.bannerTimer !== undefined) {
    if (
      typeof window !== "undefined" &&
      typeof window.clearTimeout === "function"
    ) {
      window.clearTimeout(st.bannerTimer as number);
    } else {
      clearTimeout(st.bannerTimer as ReturnType<typeof setTimeout>);
    }
    st.bannerTimer = null;
  }
}

export function dismissInterruptResolvedBanner(
  st: InterruptChoiceBarState,
  rerender?: () => void
): boolean {
  clearInterruptBannerTimer(st);
  const had = st.resolvedBanner !== null;
  st.resolvedBanner = null;
  st.bannerRemainingMs = 0;
  st.bannerStartedAtMs = 0;
  st.bannerPointerLeftSinceResolved = false;
  st.bannerPausedByHover = false;
  if (had) rerender?.();
  return had;
}

function scheduleInterruptBannerAutoClose(
  st: InterruptChoiceBarState,
  delayMs: number,
  onExpire: () => void
): void {
  clearInterruptBannerTimer(st);
  st.bannerRemainingMs = Math.max(0, Math.round(delayMs));
  if (st.bannerRemainingMs <= 0) return;
  st.bannerStartedAtMs = Date.now();
  const handle =
    typeof window !== "undefined" && typeof window.setTimeout === "function"
      ? window.setTimeout(() => {
          st.bannerTimer = null;
          onExpire();
        }, st.bannerRemainingMs)
      : setTimeout(() => {
          st.bannerTimer = null;
          onExpire();
        }, st.bannerRemainingMs);
  if (
    handle &&
    typeof handle === "object" &&
    "unref" in handle &&
    typeof (handle as { unref?: () => void }).unref === "function"
  ) {
    (handle as { unref: () => void }).unref();
  }
  st.bannerTimer = handle;
}

export function resetInterruptChoiceBarState(
  st: InterruptChoiceBarState,
  callbacks?: CombatPanelCallbacks,
  opts?: { preserveResolvedBanner?: boolean }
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
  if (!opts?.preserveResolvedBanner) {
    dismissInterruptResolvedBanner(st);
  }
}

export interface Interrupt2D6OddsSummary {
  poolLabel: string;
  badgesText: string;
  passProb: number;
  critProb: number;
  normalSuccessProb: number;
}

/**
 * Exact closed-form `2D6` interrupt odds summary (supporting +/-D modifiers and
 * optional `Piece of Silver` fixed `6` substitution) for pre-roll Zone 2 chips.
 */
export function computeInterrupt2D6OddsSummary(input: {
  rulesetDice: DiceRulesConfig;
  diceMod: number;
  usePieceOfSilver?: boolean;
  ruleTag?: string;
}): Interrupt2D6OddsSummary {
  const mod = Math.round(input.diceMod);
  const silver = Boolean(input.usePieceOfSilver);
  const totalDice = 2 + Math.abs(mod);
  const modSuffix =
    mod > 0 ? ` (+${mod}D)` : mod < 0 ? ` (${mod}D)` : "";
  const poolLabel = `🎲 ${totalDice}D6${modSuffix}${silver ? " + 🪙6" : ""}`;

  let passProb = 0;
  let critProb = 0;
  if (!silver) {
    const res = computeActionOdds({
      rulesetDice: input.rulesetDice,
      diceMod: mod,
      canCrit: true,
    });
    passProb = res.hitProb;
    critProb = res.critProb;
  } else {
    // Substitute 1 die with a fixed 6; exact distribution over remaining (totalDice - 1) dice
    const remDice = Math.max(1, totalDice - 1);
    const keepLowest = mod < 0;
    const successTarget = input.rulesetDice.successTarget;
    const critTarget = input.rulesetDice.critTarget;
    const totalOutcomes = Math.pow(6, remDice);
    let passCount = 0;
    let critCount = 0;
    const cur: number[] = new Array(remDice).fill(1);
    const recurse = (idx: number): void => {
      if (idx === remDice) {
        const all = [6, ...cur];
        all.sort((a, b) => (keepLowest ? a - b : b - a));
        const keptSum = all[0] + all[1];
        if (keptSum >= successTarget) passCount += 1;
        if (keptSum >= critTarget) critCount += 1;
        return;
      }
      for (let f = 1; f <= 6; f += 1) {
        cur[idx] = f;
        recurse(idx + 1);
      }
    };
    recurse(0);
    passProb = passCount / totalOutcomes;
    critProb = critCount / totalOutcomes;
  }

  const normalSuccessProb = Math.max(0, passProb - critProb);
  const isBgs = input.ruleTag === "black_grail_shield";
  const badgesText = isBgs
    ? `7–11 (-2D) ${formatOddsPercent(normalSuccessProb)} • 12+ (Auto-Miss) ${formatOddsPercent(critProb)}`
    : `7+ (Pass) ${formatOddsPercent(passProb)} • 12+ (Crit) ${formatOddsPercent(critProb)}`;

  return {
    poolLabel,
    badgesText,
    passProb,
    critProb,
    normalSuccessProb,
  };
}

export function buildInterruptResolvedDiceBanner(input: {
  frame: EngineInterruptFrame;
  roll: RollLogEntry;
}): InterruptResolvedDiceBanner {
  const { frame, roll } = input;
  const facesStr = roll.allDice
    .map((d) => `${d.value}${d.kept ? "*" : ""}`)
    .join(", ");
  const diceText = `🎲 [${facesStr}] = ${roll.total}`;
  const breakdownText = formatDiceRollBreakdown({
    allDice: roll.allDice,
    fixedDieValues: roll.fixedDieValues,
    netDiceDiff: roll.diceMod,
    total: roll.total,
    mode: "action",
  });
  const ruleTag = String(
    (frame.payload as Record<string, unknown> | undefined)?.rule ??
      (frame.payload as Record<string, unknown> | undefined)?.contextKind ??
      ""
  );
  const isPass = roll.outcome === "SUCCESS" || roll.outcome === "CRITICAL";
  let outcomeText: string;
  if (ruleTag === "black_grail_shield") {
    outcomeText =
      roll.outcome === "CRITICAL"
        ? "→ Auto-Miss!"
        : roll.outcome === "SUCCESS"
        ? "→ -2 DICE"
        : "→ Failed";
  } else {
    outcomeText =
      roll.outcome === "CRITICAL"
        ? "→ Critical!"
        : roll.outcome === "SUCCESS"
        ? "→ Passed!"
        : "→ Failed";
  }
  return {
    title: frame.title,
    side: frame.controllerSide,
    diceText,
    outcomeText,
    isPass,
    breakdownText,
  };
}

export function renderInterruptResolvedBannerHtml(
  banner: InterruptResolvedDiceBanner
): string {
  const sideLabel = banner.side === "south" ? "SOUTH" : "NORTH";
  const sideClass = banner.side === "south" ? "is-south" : "is-north";
  const toneClass = banner.isPass ? "is-pass" : "is-fail";
  return `
    <div
      id="cbt-int-result-banner"
      class="cbt-int-result-banner ${toneClass}"
      data-interrupt-result-tone="${banner.isPass ? "pass" : "fail"}"
      role="status"
      title="Click or press Space to dismiss"
    >
      <span class="cbt-interrupt-side-badge ${sideClass}">🛡 ${sideLabel}</span>
      <strong class="cbt-int-result-title">${escapeHtml(banner.title)}</strong>
      <span class="cbt-int-result-dice">${escapeHtml(banner.diceText)}</span>
      <span class="cbt-int-result-outcome ${toneClass}">${escapeHtml(
    banner.outcomeText
  )}</span>
      <button type="button" id="cbt-int-result-dismiss" class="mini-btn cbt-int-result-dismiss" title="Dismiss banner">✕</button>
    </div>
  `;
}

export function bindInterruptResolvedBannerEvents(
  panelEl: HTMLElement,
  intState: InterruptChoiceBarState,
  rerender: () => void
): void {
  const bannerEl = panelEl.querySelector<HTMLElement>("#cbt-int-result-banner");
  if (!bannerEl) return;
  bannerEl.addEventListener("click", () => {
    dismissInterruptResolvedBanner(intState, rerender);
  });
  bannerEl.addEventListener("pointerleave", () => {
    if (!intState.resolvedBanner) return;
    intState.bannerPointerLeftSinceResolved = true;
    if (intState.bannerPausedByHover) {
      intState.bannerPausedByHover = false;
      if (intState.bannerRemainingMs > 0) {
        scheduleInterruptBannerAutoClose(
          intState,
          Math.max(250, intState.bannerRemainingMs),
          () => dismissInterruptResolvedBanner(intState, rerender)
        );
      }
    }
  });
  bannerEl.addEventListener("pointerenter", () => {
    if (!intState.resolvedBanner || !intState.bannerPointerLeftSinceResolved) {
      return;
    }
    if (intState.bannerTimer) {
      const elapsed = Math.max(0, Date.now() - intState.bannerStartedAtMs);
      intState.bannerRemainingMs = Math.max(
        250,
        intState.bannerRemainingMs - elapsed
      );
      clearInterruptBannerTimer(intState);
      intState.bannerPausedByHover = true;
    }
  });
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

export interface InterruptEvadePickValidationResult {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches?: number;
  reason: string | null;
  badgeText: string;
  clamped?: boolean;
}

export function validateInterruptEvadePickForUI(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frame: EngineInterruptFrame;
  worldPoint: Point2D;
}): InterruptEvadePickValidationResult {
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
      spentInches: check.spentInches,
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
      spentInches: check.spentInches,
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
      spentInches: check.gapInches,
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
      spentInches: check.centerDistInches,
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
      clamped: Boolean(clamped && clamped.valid),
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
    spentInches: check.spentInches,
    reason: check.reason,
    badgeText: check.ok
      ? `✓ Evade ${check.spentInches.toFixed(1)}"`
      : `⛔ ${check.reason ?? "Illegal evade destination"}`,
  };
}

/**
 * Smoothly clamps an out-of-range cursor drag/click along the cursor ray to the
 * maximum legal straight-line distance (`<= maxInches`) for directional forced moves
 * (`Puppet Master`, `Parasite Grenades`, `Atonement Bell`), returning the farthest
 * legal landing pose with zero error-toast spam (`M8B.6`).
 */
export function clampAndEvaluateDirectionalForcedMoveForUI(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  movedUnitId: string;
  maxInches: number;
  worldPoint: Point2D;
}): DirectionalForcedMoveEvaluation & { clamped: boolean } {
  const { state, ruleset, movedUnitId, maxInches, worldPoint } = input;
  const movedU = state.units[movedUnitId];
  if (!movedU) {
    const direct = evaluateDirectionalForcedMovePath(
      state,
      ruleset,
      movedUnitId,
      maxInches,
      worldPoint
    );
    return { ...direct, clamped: false };
  }

  const dx = worldPoint.x - movedU.x;
  const dy = worldPoint.y - movedU.y;
  const rawDist = Math.hypot(dx, dy);
  const clampedDist = Math.min(rawDist, Math.max(0, maxInches));
  const wasClamped = rawDist > maxInches + 1e-4;
  const ux = rawDist > 1e-5 ? dx / rawDist : 1;
  const uy = rawDist > 1e-5 ? dy / rawDist : 0;

  const firstCandidate = wasClamped
    ? {
        x: Math.round((movedU.x + ux * clampedDist) * 100) / 100,
        y: Math.round((movedU.y + uy * clampedDist) * 100) / 100,
      }
    : worldPoint;

  const direct = evaluateDirectionalForcedMovePath(
    state,
    ruleset,
    movedUnitId,
    maxInches,
    firstCandidate
  );
  if (direct.ok) {
    return { ...direct, clamped: wasClamped };
  }

  // Smoothly walk back along the cursor ray if the exact tip overlapped a blocker or board edge
  if (clampedDist > 0.08) {
    const steps = 12;
    for (let i = steps - 1; i >= 1; i -= 1) {
      const d = (clampedDist * i) / steps;
      const cand = {
        x: Math.round((movedU.x + ux * d) * 100) / 100,
        y: Math.round((movedU.y + uy * d) * 100) / 100,
      };
      const ev = evaluateDirectionalForcedMovePath(
        state,
        ruleset,
        movedUnitId,
        maxInches,
        cand
      );
      if (ev.ok) {
        return { ...ev, clamped: true };
      }
    }
  }

  return { ...direct, clamped: wasClamped };
}

/**
 * Smoothly clamps an out-of-range or exclusion-blocked cursor drag/click along the
 * cursor ray (and gentle angular nudges when brushing an enemy 1" exclusion ring)
 * to the nearest legal destination for `SKIRMISHER` evade, `Time Slip`, `Harrowing Assault`,
 * `Loudspeakers`, `Temporal Assassin`/`Slipstream`, `Rapid Redeployment`, and `Secret Paths`
 * (`M8B.6`, zero red error-toast spam).
 */
export function clampAndValidateInterruptEvadePickForUI(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frame: EngineInterruptFrame;
  worldPoint: Point2D;
}): InterruptEvadePickValidationResult {
  const { state, frame, worldPoint } = input;
  const spec = frame.evadeSpec;
  if (!spec || spec.rolledAllowanceInches == null) {
    return validateInterruptEvadePickForUI(input);
  }
  const mode = spec.mode ?? "skirmisher_evade";
  const payload = (frame.payload ?? {}) as Record<string, unknown>;
  const evadeUnitId = spec.evadeUnitId;
  const evadeU = state.units[evadeUnitId];
  const evadeProf =
    state.rosters.south.profiles.find((p) => p.id === evadeUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === evadeUnitId) ??
    null;

  if (mode === "secret_paths_arrival") {
    return validateInterruptEvadePickForUI(input);
  }

  if (mode === "rapid_redeploy") {
    const direct = validateInterruptEvadePickForUI(input);
    if (direct.ok || !evadeProf) return direct;
    const clampedPt = clampPointToDeploymentBounds(
      state,
      evadeProf,
      worldPoint
    );
    const retry = validateInterruptEvadePickForUI({
      ...input,
      worldPoint: clampedPt,
    });
    return retry.ok ? { ...retry, clamped: true } : direct;
  }

  if (
    mode === "temporal_assassin_redeploy" ||
    mode === "temporal_slipstream"
  ) {
    const direct = validateInterruptEvadePickForUI(input);
    if (direct.ok) return direct;
    const anchorId = String(
      spec.anchorUnitId ?? payload.target2Id ?? payload.targetId ?? ""
    );
    const anchorU = state.units[anchorId];
    const anchorProf =
      state.rosters.south.profiles.find((p) => p.id === anchorId) ??
      state.rosters.north.profiles.find((p) => p.id === anchorId) ??
      null;
    if (!anchorU || !anchorProf || !evadeProf) return direct;
    const aRad = Math.max(
      getBaseRadiiInches(anchorProf.base).rx,
      getBaseRadiiInches(anchorProf.base).ry
    );
    const eRad = Math.max(
      getBaseRadiiInches(evadeProf.base).rx,
      getBaseRadiiInches(evadeProf.base).ry
    );
    const baseAngle = Math.atan2(
      worldPoint.y - anchorU.y,
      worldPoint.x - anchorU.x
    );
    const radialTargets = [aRad + eRad + 0.5, aRad + eRad + 0.15, aRad + eRad + 0.85];
    const angleOffsetsDeg = [0, 15, -15, 30, -30, 45, -45, 75, -75, 110, -110, 150, -150, 180];
    for (const deg of angleOffsetsDeg) {
      const ang = baseAngle + (deg * Math.PI) / 180;
      for (const r of radialTargets) {
        const cand = {
          x: Math.round((anchorU.x + Math.cos(ang) * r) * 100) / 100,
          y: Math.round((anchorU.y + Math.sin(ang) * r) * 100) / 100,
        };
        const res = validateInterruptEvadePickForUI({
          ...input,
          worldPoint: cand,
        });
        if (res.ok) return { ...res, clamped: true };
      }
    }
    return direct;
  }

  // Ray-clamped movement modes (`skirmisher_evade`, `time_slip`, `harrowing_assault`, `loudspeakers`)
  if (!evadeU) return validateInterruptEvadePickForUI(input);
  const maxAllowance = Math.max(0, spec.rolledAllowanceInches);
  const dx = worldPoint.x - evadeU.x;
  const dy = worldPoint.y - evadeU.y;
  const rawDist = Math.hypot(dx, dy);
  const clampedDist = Math.min(rawDist, maxAllowance);
  const wasClamped = rawDist > maxAllowance + 1e-4;
  const baseAngle = rawDist > 1e-5 ? Math.atan2(dy, dx) : 0;

  const firstPt = wasClamped
    ? {
        x: Math.round((evadeU.x + Math.cos(baseAngle) * clampedDist) * 100) / 100,
        y: Math.round((evadeU.y + Math.sin(baseAngle) * clampedDist) * 100) / 100,
      }
    : worldPoint;

  const direct = validateInterruptEvadePickForUI({
    ...input,
    worldPoint: firstPt,
  });
  if (direct.ok) {
    return { ...direct, clamped: wasClamped };
  }

  // Walk inward along the ray, then gently fan around the cursor angle to clear enemy 1" bubbles or walls
  const angleOffsetsDeg = [0, 12, -12, 24, -24, 40, -40];
  const distFractions = [1.0, 0.88, 0.75, 0.62, 0.48, 0.34, 0.2];
  for (const deg of angleOffsetsDeg) {
    const ang = baseAngle + (deg * Math.PI) / 180;
    for (const frac of distFractions) {
      if (deg === 0 && frac === 1.0) continue;
      const d = Math.max(0.15, clampedDist * frac);
      const cand = {
        x: Math.round((evadeU.x + Math.cos(ang) * d) * 100) / 100,
        y: Math.round((evadeU.y + Math.sin(ang) * d) * 100) / 100,
      };
      const res = validateInterruptEvadePickForUI({
        ...input,
        worldPoint: cand,
      });
      if (res.ok) {
        return { ...res, clamped: true };
      }
    }
  }

  return { ...direct, clamped: wasClamped };
}

/**
 * Picks a deterministic legal default destination for any interactive board-placement
 * interrupt (`SKIRMISHER` evade, `Puppet Master` ray, `Time Slip`, `Temporal Slipstream`,
 * `Secret Paths`, `Rapid Redeployment`, `Petals of Blood Roses`) when `Space` advances
 * a tour beat before the user has manually clicked a board coordinate (`M8B.6`).
 */
export function pickDefaultLegalInterruptDestinationForUI(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frame: EngineInterruptFrame;
}): { x: number; y: number; z: number; rot: number } | null {
  const { state, ruleset, frame } = input;
  const payload = (frame.payload ?? {}) as Record<string, unknown>;

  if (payload.rule === "petals_of_blood_roses" && payload.phase === "place") {
    const curCenter = payload.currentBlastCenter as
      | { x: number; y: number; z: number }
      | undefined;
    const shiftDist = Math.max(
      1,
      Math.min(6, Number(payload.rolledShiftInches ?? 1))
    );
    const origTgtId = (payload.originalTargetUnitId as string | null) ?? null;
    const origTgtPt =
      (payload.originalTargetPoint as
        | { x: number; y: number; z: number }
        | null) ?? null;
    if (!curCenter) return null;
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const ev = evaluatePetalsBlastShiftPoint({
        state,
        ruleset,
        currentBlastCenter: curCenter,
        shiftDistInches: shiftDist,
        candidate: {
          x: curCenter.x + Math.cos(rad) * shiftDist,
          y: curCenter.y + Math.sin(rad) * shiftDist,
        },
        originalTargetUnitId: origTgtId,
        originalTargetPoint: origTgtPt,
      });
      if (ev.ok) {
        return { x: ev.point.x, y: ev.point.y, z: ev.point.z, rot: 0 };
      }
    }
    return null;
  }

  if (frame.kind === "directional_forced_move" && frame.forcedMoveSpec) {
    const movedU = state.units[frame.forcedMoveSpec.movedUnitId];
    if (!movedU) return null;
    const maxD = Math.max(0.5, frame.forcedMoveSpec.maxInches);
    // Prefer moving toward the caster / board center (or any legal cardinal/diagonal ray)
    const casterU = state.units[frame.sourceUnitId];
    const baseAngle = casterU
      ? Math.atan2(casterU.y - movedU.y, casterU.x - movedU.x)
      : Math.PI * 0.5;
    for (const degOffset of [0, 45, -45, 90, -90, 135, -135, 180]) {
      const ang = baseAngle + (degOffset * Math.PI) / 180;
      const ev = clampAndEvaluateDirectionalForcedMoveForUI({
        state,
        ruleset,
        movedUnitId: frame.forcedMoveSpec.movedUnitId,
        maxInches: maxD,
        worldPoint: {
          x: movedU.x + Math.cos(ang) * maxD,
          y: movedU.y + Math.sin(ang) * maxD,
        },
      });
      if (ev.ok && ev.spentInches >= 0.25) {
        return { x: ev.x, y: ev.y, z: ev.z, rot: ev.rot };
      }
    }
    return null;
  }

  if (
    frame.kind === "evade_reposition" &&
    frame.evadeSpec &&
    frame.evadeSpec.rolledAllowanceInches != null
  ) {
    const mode = frame.evadeSpec.mode ?? "skirmisher_evade";
    const evadeUnitId = frame.evadeSpec.evadeUnitId;
    const evadeU = state.units[evadeUnitId];
    const allowance = Math.max(0.5, frame.evadeSpec.rolledAllowanceInches);

    if (mode === "secret_paths_arrival") {
      const probeEdges: Point2D[] = [
        { x: 0.5, y: state.board.height * 0.5 },
        { x: state.board.width - 0.5, y: state.board.height * 0.5 },
        { x: state.board.width * 0.5, y: 0.5 },
        { x: state.board.width * 0.5, y: state.board.height - 0.5 },
      ];
      for (const pt of probeEdges) {
        const res = clampAndValidateInterruptEvadePickForUI({
          state,
          ruleset,
          frame,
          worldPoint: pt,
        });
        if (res.ok) return { x: res.x, y: res.y, z: res.z, rot: res.rot };
      }
      return null;
    }

    if (mode === "rapid_redeploy" && evadeU) {
      const dz = state.deploymentZones.find((z) => z.side === frame.controllerSide);
      const center = dz && dz.points.length > 0
        ? {
            x: dz.points.reduce((s, p) => s + p.x, 0) / dz.points.length,
            y: dz.points.reduce((s, p) => s + p.y, 0) / dz.points.length,
          }
        : { x: evadeU.x, y: evadeU.y };
      const res = clampAndValidateInterruptEvadePickForUI({
        state,
        ruleset,
        frame,
        worldPoint: center,
      });
      return res.ok ? { x: res.x, y: res.y, z: res.z, rot: res.rot } : null;
    }

    if (
      mode === "temporal_assassin_redeploy" ||
      mode === "temporal_slipstream"
    ) {
      const anchorId = String(
        frame.evadeSpec.anchorUnitId ?? payload.target2Id ?? payload.targetId ?? ""
      );
      const anchorU = state.units[anchorId];
      if (!anchorU) return null;
      const res = clampAndValidateInterruptEvadePickForUI({
        state,
        ruleset,
        frame,
        worldPoint: { x: anchorU.x + 1.4, y: anchorU.y },
      });
      return res.ok ? { x: res.x, y: res.y, z: res.z, rot: res.rot } : null;
    }

    if (!evadeU) return null;
    // For SKIRMISHER evade, try retreating away from the charger (and behind any friendly screen if present)
    const chargerId = String(payload.chargerId ?? frame.actorUnitId ?? "");
    const chargerU = chargerId ? state.units[chargerId] : undefined;
    const awayAngle = chargerU
      ? Math.atan2(evadeU.y - chargerU.y, evadeU.x - chargerU.x)
      : Math.PI * 0.5;
    // Prefer slightly toward a friendly screen unit if one exists near the evade unit (e.g. Station 5 [JN1])
    const friendlyScreen = state.rosters[frame.controllerSide].profiles
      .filter((p) => p.id !== evadeUnitId && Boolean(state.units[p.id]))
      .map((p) => ({ p, u: state.units[p.id]! }))
      .find(({ u }) => Math.hypot(u.x - evadeU.x, u.y - evadeU.y) <= 5.0);
    const candidateAngles: number[] = [];
    if (friendlyScreen && chargerU) {
      const behindX =
        friendlyScreen.u.x +
        Math.cos(awayAngle) * 1.4;
      const behindY =
        friendlyScreen.u.y +
        Math.sin(awayAngle) * 1.4;
      candidateAngles.push(Math.atan2(behindY - evadeU.y, behindX - evadeU.x));
    }
    for (const deg of [0, 30, -30, 60, -60, 90, -90, 135, -135, 180]) {
      candidateAngles.push(awayAngle + (deg * Math.PI) / 180);
    }
    for (const ang of candidateAngles) {
      const res = clampAndValidateInterruptEvadePickForUI({
        state,
        ruleset,
        frame,
        worldPoint: {
          x: evadeU.x + Math.cos(ang) * allowance,
          y: evadeU.y + Math.sin(ang) * allowance,
        },
      });
      if (res.ok) return { x: res.x, y: res.y, z: res.z, rot: res.rot };
    }
  }

  return null;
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
    resetInterruptChoiceBarState(intState, callbacks, {
      preserveResolvedBanner: true,
    });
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
  const ruleTag = String(payload.rule ?? payload.contextKind ?? "");
  const isPetalsPlaceStage =
    payload.rule === "petals_of_blood_roses" && payload.phase === "place";

  // Pre-rolled die chip for Zone 1 header (e.g. `🎲 D3 → [3] = 3"` on SKIRMISHER, `🎲 D6 → [5] = 5"` on Puppet Master)
  let preRolledDieChipHtml = "";
  if (isRepositionStage && evadeMode === "skirmisher_evade") {
    preRolledDieChipHtml = `<span class="cbt-int-die-chip" data-preroll-die="D3">🎲 D3 → [${rolledEvadeInches}] = ${rolledEvadeInches}"</span>`;
  } else if (isDirectionalForcedMove && frame.forcedMoveSpec) {
    const maxD = frame.forcedMoveSpec.maxInches;
    const lblLow = frame.forcedMoveSpec.label.toLowerCase();
    if (lblLow.includes("puppet")) {
      preRolledDieChipHtml = `<span class="cbt-int-die-chip" data-preroll-die="D6">🎲 D6 → [${maxD}] = ${maxD}"</span>`;
    } else if (lblLow.includes("atonement")) {
      preRolledDieChipHtml = `<span class="cbt-int-die-chip" data-preroll-die="D3">🎲 D3 → [${maxD}] = ${maxD}"</span>`;
    } else {
      preRolledDieChipHtml = `<span class="cbt-int-die-chip" data-preroll-die="fixed">📏 Max ${maxD}"</span>`;
    }
  } else if (isPetalsPlaceStage) {
    const shiftDist = Math.max(1, Math.min(6, Number(payload.rolledShiftInches ?? 1)));
    preRolledDieChipHtml = `<span class="cbt-int-die-chip" data-preroll-die="D6">🎲 D6 → [${shiftDist}] = ${shiftDist}"</span>`;
  }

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
      evadeStatusHtml = `<span class="cbt-int-evade-pill">🌹 Drag or click a point on the ${shiftDist}" ring (LoS to original target)</span>`;
    }
  } else if (isDirectionalForcedMove && frame.forcedMoveSpec) {
    const maxDist = frame.forcedMoveSpec.maxInches;
    const movedProf =
      state.rosters.south.profiles.find(
        (p) => p.id === frame.forcedMoveSpec!.movedUnitId
      ) ??
      state.rosters.north.profiles.find(
        (p) => p.id === frame.forcedMoveSpec!.movedUnitId
      );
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
      evadeStatusHtml = `<span class="cbt-int-evade-pill">➡ Drag [${escapeHtml(
        movedProf?.code ?? frame.forcedMoveSpec.movedUnitId
      )}] or click on the board (≤${maxDist}" straight line)</span>`;
    }
  } else if (isRepositionStage && intState.stagedEvadeDest) {
    const evCheck = validateInterruptEvadePickForUI({
      state,
      ruleset,
      frame,
      worldPoint: intState.stagedEvadeDest,
    });
    evadeDestValid = evCheck.ok;
    evadeStatusHtml = evCheck.ok
      ? `<span class="cbt-int-evade-pill is-valid">${escapeHtml(
          evCheck.badgeText
        )} → (${evCheck.x.toFixed(1)}", ${evCheck.y.toFixed(1)}")</span>`
      : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
          evCheck.reason ?? "Illegal reposition destination"
        )}</span>`;
  } else if (isRepositionStage) {
    const movedProf =
      state.rosters.south.profiles.find(
        (p) => p.id === frame.evadeSpec!.evadeUnitId
      ) ??
      state.rosters.north.profiles.find(
        (p) => p.id === frame.evadeSpec!.evadeUnitId
      );
    const code = movedProf?.code ?? sourceProf?.code ?? frame.sourceUnitId;
    evadeStatusHtml =
      evadeMode === "harrowing_assault"
        ? `<span class="cbt-int-evade-pill">⚔ Drag [${escapeHtml(
            code
          )}] or click on the board (≤3", 0 Free Strikes)</span>`
        : evadeMode === "loudspeakers"
        ? `<span class="cbt-int-evade-pill">📢 Click Auto-Advance or drag [${escapeHtml(
            code
          )}] up to 3"</span>`
        : evadeMode === "time_slip"
        ? `<span class="cbt-int-evade-pill">⏳ Drag [${escapeHtml(
            code
          )}] or click ≤6.0" (>1" from enemies)</span>`
        : evadeMode === "temporal_assassin_redeploy" ||
          evadeMode === "temporal_slipstream"
        ? `<span class="cbt-int-evade-pill">⏳ Drag [${escapeHtml(
            code
          )}] or click ≤1.0" of highlighted target</span>`
        : evadeMode === "secret_paths_arrival"
        ? `<span class="cbt-int-evade-pill">🌑 Click any green battlefield edge (>8" from enemies) for [${escapeHtml(
            code
          )}]</span>`
        : evadeMode === "rapid_redeploy"
        ? `<span class="cbt-int-evade-pill">🔁 Drag or click a legal Deployment Zone spot for [${escapeHtml(
            code
          )}]</span>`
        : `<span class="cbt-int-evade-pill">💨 Drag [${escapeHtml(
            code
          )}] or click on the board (≤${rolledEvadeInches}", >1" from enemies)</span>`;
  }

  // Zone 2: Inline modifiers + live 2D6 odds chips (matching AssistToast / CombatPanel)
  let contestControlsHtml = "";
  const isRollable2D6Interrupt =
    frame.kind === "pre_roll_contest" ||
    frame.kind === "post_roll_reroll" ||
    Boolean(frame.supportsMarkerSpend);

  let oddsChipHtml = "";
  if (isRollable2D6Interrupt && sourceProf && sourceUnit) {
    const maxBless = Math.max(0, Math.round(sourceUnit.markers.blessing ?? 0));
    const oppSide = frame.controllerSide === "south" ? "north" : "south";
    const oppIsHuman = resolveSideController(state, oppSide) === "human";
    const oppPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: sourceProf,
      uState: sourceUnit,
      catalog: ruleset.catalog,
    });
    intState.blessingSpent = frame.supportsMarkerSpend
      ? Math.min(maxBless, Math.max(0, intState.blessingSpent))
      : 0;
    intState.bloodSpent =
      frame.supportsMarkerSpend && oppIsHuman
        ? Math.min(oppPools.bloodMax, Math.max(0, intState.bloodSpent))
        : 0;
    intState.infectionSpent =
      frame.supportsMarkerSpend && oppIsHuman
        ? Math.min(oppPools.infectionMax, Math.max(0, intState.infectionSpent))
        : 0;

    const silverRem = frame.supportsMarkerSpend
      ? getSilverDiceRemaining(state, frame.controllerSide, ruleset)
      : 0;
    if (silverRem <= 0 && intState.usePieceOfSilver) {
      intState.usePieceOfSilver = false;
    }

    // Compute live 2D6 dice modifier for odds display
    let baseDiceMod = 0;
    if (ruleTag === "black_grail_shield") {
      if (sourceUnit.flags.includes("down")) baseDiceMod -= 1;
      if (sourceUnit.flags.includes("shell_shocked")) baseDiceMod -= 1;
    } else if (frame.kind === "post_roll_reroll") {
      baseDiceMod = Number(payload.diceMod ?? 0);
    }
    const netDiceMod =
      baseDiceMod +
      intState.blessingSpent -
      intState.bloodSpent -
      intState.infectionSpent;

    const odds = computeInterrupt2D6OddsSummary({
      rulesetDice: ruleset.dice,
      diceMod: netDiceMod,
      usePieceOfSilver: intState.usePieceOfSilver,
      ruleTag,
    });
    oddsChipHtml = `
      <span class="cbt-int-odds-strip" data-int-odds-pool="${escapeHtml(
        odds.poolLabel
      )}">
        <span class="cbt-int-odds-pool">${escapeHtml(odds.poolLabel)}</span>
        <span class="cbt-int-odds-probs">${escapeHtml(odds.badgesText)}</span>
      </span>
    `;

    const parts: string[] = [];
    if (frame.supportsMarkerSpend) {
      if (maxBless > 0) {
        parts.push(`
          <label class="cbt-inline-ctl" title="Spend Blessing Markers (+1D each)">
            <span>✨ Bless <em>/${maxBless}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-int-bless",
              min: 0,
              max: maxBless,
              value: intState.blessingSpent,
            })}
          </label>
        `);
      }
      if (oppIsHuman) {
        if (oppPools.bloodMax > 0) {
          parts.push(`
            <label class="cbt-inline-ctl" title="Opponent Blood spend (-1D each)">
              <span>🩸 Opp Blood <em>/${oppPools.bloodMax}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-int-blood",
                min: 0,
                max: oppPools.bloodMax,
                value: intState.bloodSpent,
              })}
            </label>
          `);
        } else {
          parts.push(
            `<span class="cbt-int-muted-chip" data-muted-opp-blood="0" title="0 spendable Blood Markers on [${escapeHtml(
              sourceProf.code
            )}]">0 🩸</span>`
          );
        }
        if (oppPools.infectionMax > 0) {
          parts.push(`
            <label class="cbt-inline-ctl" title="Opponent Infection spend (-1D each)">
              <span>☣ Opp Infect <em>/${oppPools.infectionMax}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-int-infect",
                min: 0,
                max: oppPools.infectionMax,
                value: intState.infectionSpent,
              })}
            </label>
          `);
        }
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
    }
    if (parts.length > 0 || oddsChipHtml) {
      contestControlsHtml = `<div class="cbt-int-contest-controls">${oddsChipHtml}${parts.join("")}</div>`;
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

  const prevBannerHtml = intState.resolvedBanner
    ? renderInterruptResolvedBannerHtml(intState.resolvedBanner)
    : "";

  panelEl.classList.remove("hidden");
  panelEl.innerHTML = `
    ${prevBannerHtml}
    <div class="cbt-head cbt-interrupt-head">
      <div class="cbt-interrupt-title-row">
        <span class="cbt-interrupt-side-badge ${sideClass}" data-interrupt-side="${frame.controllerSide}">
          🛡 ${sideLabel} REACTION
        </span>
        ${commandBadgeHtml}
        <strong class="cbt-interrupt-title">${escapeHtml(frame.title)}</strong>
        ${preRolledDieChipHtml}
      </div>
      <div class="cbt-interrupt-meta">
        <button type="button" id="cbt-int-manual-toggle" class="mini-btn cbt-manual-dice-btn${
          intState.showManualDice ? " primary-mini" : ""
        }" title="Enter physical tabletop D6 results instead of digital roll">🎲 Physical D6s</button>
      </div>
    </div>
    <div class="cbt-interrupt-body">
      <div class="cbt-interrupt-zone-2">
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
      </div>
      <div class="cbt-interrupt-actions">${optionsHtml}</div>
    </div>
  `;

  if (intState.resolvedBanner) {
    bindInterruptResolvedBannerEvents(panelEl, intState, rerender);
  }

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
        const beforeState = store.getState();
        const prevRollTopId = beforeState.rollLog[0]?.id ?? null;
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
          beforeState,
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

        // Capture any newly rolled 2D6 interrupt die entry for the AssistToast-style post-roll banner
        // (Note: resolving Black Grail Shield may immediately resume the attacker's shot and push a
        // subsequent roll entry on top of rollLog[0], so scan all newly added rollLog entries!)
        const prevIdx = prevRollTopId
          ? res.state.rollLog.findIndex((r) => r.id === prevRollTopId)
          : -1;
        const addedRolls =
          prevIdx >= 0
            ? res.state.rollLog.slice(0, prevIdx)
            : res.state.rollLog.slice(0, 4);
        const actionRolls = addedRolls.filter(
          (r) => r.mode === "action" && r.allDice.length >= 2
        );
        const newRoll =
          actionRolls.find(
            (r) => r.id.startsWith("roll_bgs") || r.id.startsWith("roll_eog")
          ) ??
          actionRolls.find((r) =>
            sourceProf ? r.actorLabel.includes(`[${sourceProf.code}]`) : false
          ) ??
          actionRolls[actionRolls.length - 1];
        const isInBar2D6Roll = Boolean(
          newRoll &&
            (frame.kind === "pre_roll_contest" ||
              frame.kind === "post_roll_reroll" ||
              frame.supportsMarkerSpend)
        );
        let nextBanner: InterruptResolvedDiceBanner | null = null;
        if (isInBar2D6Roll && newRoll) {
          nextBanner = buildInterruptResolvedDiceBanner({
            frame,
            roll: newRoll,
          });
        }

        resetInterruptChoiceBarState(intState, callbacks, {
          preserveResolvedBanner: false,
        });
        if (nextBanner) {
          intState.resolvedBanner = nextBanner;
          intState.bannerPointerLeftSinceResolved = false;
          intState.bannerPausedByHover = false;
          const delayMs = computeInterruptRollAutoCloseDelayMs();
          if (delayMs > 0) {
            scheduleInterruptBannerAutoClose(intState, delayMs, () => {
              dismissInterruptResolvedBanner(intState, rerender);
            });
          }
        }

        store.replaceMatchState(res.state);
        const toastMsg =
          nextBanner &&
          nextBanner.breakdownText &&
          !res.summary.includes("[")
            ? `${res.summary} (${nextBanner.breakdownText})`
            : res.summary;
        callbacks.onToast(toastMsg, "info");
        callbacks.onActionResolved?.();
      });
    });
}
