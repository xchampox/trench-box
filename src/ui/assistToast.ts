import {
  formatSignedInches,
  type CompletedUnitDragEvent,
} from "../engine/canvas";
import { computeNetInjuryModifier } from "../engine/combat";
import {
  clampInt,
  describeDicePool,
  formatSignedInt,
  MAX_DICE_MOD,
  MIN_DICE_MOD,
} from "../engine/dice";
import {
  computeActionOdds,
  computeInjuryOdds,
  formatOddsPercent,
} from "../engine/diceOdds";
import { nextDeterministicMatchRng } from "../engine/matchLoop";
import type { EngineStore } from "../engine/state";
import type { ResolvedStuntOutcome } from "../engine/stunts";
import type {
  ActiveDragAllowanceMode,
  ClimbEvent,
  CombatLogEntry,
  CombatLogTargetSummary,
  DangerousTerrainEvent,
  DiceRulesConfig,
  FallEvent,
  GapJumpEvent,
  MatchState,
  Point2D,
  RollLogEntry,
  RulesetConstants,
} from "../engine/types";
import {
  buildEnvironmentalTargetDefenseSpec,
  checkDivingChargeEligibility,
  consumeSilverDieForSide,
  evaluateUnitStuntModifiers,
  executeV1DangerousTerrain,
  executeV1DivingCharge,
  executeV1FallingInjury,
  executeV1GapJump,
  executeV1SheerClimb,
  getEligibleSinDonors,
  getOpponentSpendableSuccessRollPools,
  getSilverDiceRemaining,
  isSideAiControlled,
  resolveSideController,
  sinAllocationMapToDeductions,
  unitHasMountaineerKit,
  type EvaluatedUnitStuntModifiers,
} from "../rulesets/v1_0";
import { getAwaitingSide } from "../engine/matchLoop";
import {
  getEffectiveFxSpeedMode,
  type FxSpeedMode,
} from "./fxSpeed";
import {
  computeDarkStepperBoundsState,
  stepDarkStepperValue,
} from "./combatPanel";
import { makeDraggable, type DraggableController } from "./draggable";
import type { ToastTone } from "./rightSidebar";
import {
  bindSinDonorChipEvents,
  clampManualSinAllocation,
  isSinAllocationComplete,
  renderSinDonorChipsHtml,
  seedFrontlineSinAllocation,
} from "./sinDonorChips";

export { unitHasMountaineerKit };

export type CompletedUnitDragAssistInput = CompletedUnitDragEvent;

export type DescentSubMode = "jump_down" | "climb_down" | "diving_charge";

export interface StuntPromptOddsSummary {
  kind: "action" | "injury" | "auto";
  badgeText: string;
  passProb: number;
  critProb: number;
  downProb?: number;
  outOfActionProb?: number;
}

/**
 * Pure closed-form odds calculator (`diceOdds.ts`) for the Stunt Modal
 * (`Diving Charge`, `Jump Down`, `Jump Gap`, `Climb`, `Dangerous Terrain`).
 */
export function computeStuntPromptOdds(input: {
  rulesetDice: DiceRulesConfig;
  isInjuryOnly: boolean;
  isNormalFlyLand?: boolean;
  autoPassReason?: string | null;
  diceMod: number;
  injuryNetFlatMod?: number;
  isGolem?: boolean;
  hasUnspentTough?: boolean;
  standfastDownToMinor?: boolean;
  soporificSmogMinorToDown?: boolean;
  dropInches?: number;
}): StuntPromptOddsSummary {
  if (input.isNormalFlyLand) {
    return {
      kind: "auto",
      badgeText: "✓ Auto-Pass (FLYING)",
      passProb: 1,
      critProb: 0,
    };
  }
  if (input.autoPassReason) {
    return {
      kind: "auto",
      badgeText: "✦ Auto-Pass (No Roll)",
      passProb: 1,
      critProb: 0,
    };
  }
  if (input.isInjuryOnly) {
    if (typeof input.dropInches === "number" && input.dropInches < 3 - 1e-4) {
      return {
        kind: "auto",
        badgeText: "✓ Safe Drop (No Roll)",
        passProb: 1,
        critProb: 0,
      };
    }
    const inj = computeInjuryOdds({
      rulesetDice: input.rulesetDice,
      keepCount: 2,
      injuryDiceMod: input.diceMod,
      netFlatMod: input.injuryNetFlatMod ?? 0,
      isGolem: input.isGolem,
      hasUnspentTough: input.hasUnspentTough,
      standfastDownToMinor: input.standfastDownToMinor,
      soporificSmogMinorToDown: input.soporificSmogMinorToDown,
    });
    const modStr =
      input.diceMod > 0 ? `+${input.diceMod}D` : `${input.diceMod}D`;
    return {
      kind: "injury",
      badgeText: `🎲 ${modStr} • Down ${formatOddsPercent(
        inj.downProb
      )} • OoA ${formatOddsPercent(inj.outOfActionProb)}`,
      passProb: inj.noEffectProb,
      critProb: 0,
      downProb: inj.downProb,
      outOfActionProb: inj.outOfActionProb,
    };
  }

  const act = computeActionOdds({
    rulesetDice: input.rulesetDice,
    diceMod: input.diceMod,
    isRisky: true,
  });
  const modStr = input.diceMod > 0 ? `+${input.diceMod}D` : `${input.diceMod}D`;
  return {
    kind: "action",
    badgeText: `🎲 ${modStr} • Pass ${formatOddsPercent(
      act.hitProb
    )} • Crit ${formatOddsPercent(act.critProb)}`,
    passProb: act.hitProb,
    critProb: act.critProb,
  };
}

export interface DivingChargePromptViewModel {
  descentMode: DescentSubMode;
  isNormalFlyLand: boolean;
  baseRollLabel: string;
  subLine: string;
  failConsequenceText: string;
  charmIndicatorText: string | null;
  primaryCtaLabel: string;
  hideRiskyControlsAndSkip: boolean;
  mods: EvaluatedUnitStuntModifiers;
}

/**
 * Pure view-model builder for the `Diving Charge` / `Normal Fly` descent modal flow.
 * Ensures base `2D6 (7+)` excludes Melee stat, wires v1.1 modifiers (`Athletic`/`Agile`,
 * `Unholy Hymns`, `Charm of Acedia`, `Black Heart`, Blessing/Blood markers), updates
 * `FLYING` fail copy, and cleanly hides Risky controls + `Skip` on `🪽 Normal Fly`.
 */
export function buildDivingChargePromptViewModel(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  descentMode: DescentSubMode;
  dropInches: number;
  targetCode?: string | null;
  isPerchedFlyDrop?: boolean;
  blessingSpent?: number;
  bloodSpentByOpponent?: number;
  infectionSpentByOpponent?: number;
  manualActionDiceMod?: number;
  useBlackHeart?: boolean;
  sinDeductionsOverride?: ReadonlyArray<{ unitId: string; amount: number }>;
}): DivingChargePromptViewModel {
  const {
    state,
    ruleset,
    unitId,
    descentMode,
    targetCode,
    isPerchedFlyDrop,
  } = input;
  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    descentMode === "diving_charge" ? "diving_charge" : "falling_injury",
    {
      blessingSpent: input.blessingSpent,
      bloodSpentByOpponent: input.bloodSpentByOpponent,
      infectionSpentByOpponent: input.infectionSpentByOpponent,
      manualActionDiceMod: input.manualActionDiceMod,
      useBlackHeart: input.useBlackHeart,
      sinDeductionsOverride: input.sinDeductionsOverride,
    }
  );

  const isFlying = Boolean(mods.immuneToFallInjury || isPerchedFlyDrop);
  const isNormalFlyLand = descentMode === "jump_down" && isFlying;
  const failConsequenceText = isFlying
    ? "Fail: Taken Down (FLYING skips Fall Injury)"
    : "Fail: Down + Fall";
  const baseRollLabel = `Risky 2D6 (${ruleset.dice.successTarget}+) • Base 0D (Melee stat applies to next attack)`;
  const charmIndicatorText =
    descentMode === "diving_charge" && mods.charmOfAcediaActive
      ? "✦ Charm of Acedia: Auto-Success (No Roll)"
      : null;

  if (isNormalFlyLand) {
    return {
      descentMode,
      isNormalFlyLand: true,
      baseRollLabel,
      subLine: "Normal Fly landing — FLYING ignores Falling Injury (no Risky roll required)",
      failConsequenceText,
      charmIndicatorText: null,
      primaryCtaLabel: "✓ Land Normally (No Roll)",
      hideRiskyControlsAndSkip: true,
      mods,
    };
  }

  const poolDesc = describeDicePool("action", mods.diceMod);
  return {
    descentMode,
    isNormalFlyLand: false,
    baseRollLabel,
    subLine: `${
      targetCode ? `Onto [${targetCode}] • ` : ""
    }Pass: Skip Fall & +1D Next Melee • ${failConsequenceText}`,
    failConsequenceText,
    charmIndicatorText,
    primaryCtaLabel: charmIndicatorText
      ? "✦ Auto-Pass Diving Charge"
      : `🎲 Roll & Resolve (${poolDesc.poolSize}D6)`,
    hideRiskyControlsAndSkip: false,
    mods,
  };
}

type AssistPromptItem =
  | {
      kind: "dangerous";
      unitId: string;
      phase: "activation_start" | "move_entry";
      event: DangerousTerrainEvent;
      usedAtDragStart: number;
      dragMode: ActiveDragAllowanceMode;
    }
  | {
      kind: "climb";
      unitId: string;
      event: ClimbEvent;
      usedAtDragStart: number;
      dragMode: ActiveDragAllowanceMode;
    }
  | {
      kind: "gap_jump";
      unitId: string;
      event: GapJumpEvent;
      usedAtDragStart: number;
      dragMode: ActiveDragAllowanceMode;
    }
  | {
      kind: "descent";
      unitId: string;
      fallEvent: FallEvent | null;
      perchedFlyDrop: {
        dropInches: number;
        landingPos: Point2D;
        landingZ: number;
      } | null;
      canClimbDown: boolean;
      canDivingCharge: boolean;
      preferDivingCharge?: boolean;
      divingTargetId: string | null;
      usedAtDragStart: number;
      dragMode: ActiveDragAllowanceMode;
    };

export interface AssistToastCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onStuntResolved?: () => void;
  getAutoCloseDelayMs?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  nowMs?: () => number;
}

export const STUNT_AUTO_CLOSE_BASE_MS = 2200;

/**
 * Pure post-roll auto-close delay scaled by `fxSpeed.ts`:
 * - `"1x"` -> `2200ms`
 * - `"2x"` -> `1100ms`
 * - `"instant"` (including default headless Node tests) -> `0ms` (unscheduled; dismisses on next action)
 */
export function computeStuntAutoCloseDelayMs(mode?: FxSpeedMode): number {
  const effective = mode ?? getEffectiveFxSpeedMode();
  switch (effective) {
    case "1x":
      return STUNT_AUTO_CLOSE_BASE_MS;
    case "2x":
      return Math.round(STUNT_AUTO_CLOSE_BASE_MS * 0.5);
    case "instant":
      return 0;
  }
}

/**
 * Pure semantic classifier for resolved stunt result banners:
 * returns `true` for any failed Risky roll, fall/Down/OoA outcome, or early Activation end
 * so failed stunts always style with `--status-bad-*` and never green success styling.
 */
export function isStuntOutcomeFailure(
  outcome: ResolvedStuntOutcome
): boolean {
  if (!outcome.passed || outcome.endsActivation) return true;
  if (
    outcome.addFlags.includes("down") ||
    outcome.addFlags.includes("ooa")
  ) {
    return true;
  }
  if (
    outcome.rollLogEntries.some(
      (r) =>
        r.outcome === "FAIL" ||
        r.outcome === "DOWN" ||
        r.outcome === "OUT_OF_ACTION"
    )
  ) {
    return true;
  }
  if (
    outcome.injuryResult &&
    (outcome.injuryResult.finalOutcome === "DOWN" ||
      outcome.injuryResult.finalOutcome === "OUT_OF_ACTION")
  ) {
    return true;
  }
  return false;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function parseManualDiceCsv(raw: string): number[] | undefined {
  const cleaned = raw.trim();
  if (!cleaned) return undefined;
  const nums = cleaned
    .split(/[\s,;]+/)
    .map((tok) => Number.parseInt(tok, 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 6);
  return nums.length > 0 ? nums : undefined;
}

function getOutcomeBadgeClass(outcome: RollLogEntry["outcome"]): string {
  switch (outcome) {
    case "CRITICAL":
      return "outcome-critical";
    case "SUCCESS":
      return "outcome-success";
    case "FAIL":
      return "outcome-fail";
    case "NO_EFFECT":
      return "outcome-no-effect";
    case "MINOR_HIT":
      return "outcome-minor";
    case "DOWN":
      return "outcome-down";
    case "OUT_OF_ACTION":
      return "outcome-ooa";
  }
}

export class AssistToast {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: AssistToastCallbacks;
  private rootEl: HTMLDivElement;
  private dragCtrl: DraggableController;

  private queue: AssistPromptItem[] = [];
  private currentIdx = 0;

  // Per-prompt transient controls
  private descentMode: DescentSubMode = "jump_down";
  private opponentFallEdge: "takeoff" | "landing" = "takeoff";
  private manualActionModDelta = 0;
  private manualInjuryModDelta = 0;
  private blessingSpent = 0;
  private bloodSpentByOpponent = 0;
  private infectionSpentByOpponent = 0;
  private useBlackHeart = false;
  private usePieceOfSilver = false;
  private blackHeartSinAlloc: Record<string, number> = {};
  private blackHeartSinSeeded = false;
  private showPhysicalDice = false;
  private physicalActionCsv = "";
  private physicalInjuryCsv = "";
  private resolvedOutcome: ResolvedStuntOutcome | null = null;

  // Post-roll auto-close & context-transition guard state
  private autoCloseTimer: unknown = null;
  private autoCloseRemainingMs = 0;
  private autoCloseStartedAtMs = 0;
  private pointerLeftSinceResolved = false;
  private autoClosePausedByHover = false;
  private suppressStoreAutoDismiss = false;
  private resolvedBaseline: {
    selectionKey: string;
    activeUnitId: string | null;
    matchSeed: number | null;
  } | null = null;

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: AssistToastCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "smart-assist-toast";
    this.rootEl.className = "assist-toast-card hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Smart Verticality & Hazard Assist");
    this.container.appendChild(this.rootEl);

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());
    this.rootEl.addEventListener("pointerleave", () => {
      if (this.resolvedOutcome === null) return;
      this.pointerLeftSinceResolved = true;
      if (this.autoClosePausedByHover) {
        this.autoClosePausedByHover = false;
        if (this.autoCloseRemainingMs > 0) {
          this.scheduleAutoCloseTimer(Math.max(250, this.autoCloseRemainingMs));
        }
      }
    });
    this.rootEl.addEventListener("pointerenter", () => {
      // Only pause countdown if pointer previously left the card after resolution and re-entered to inspect
      if (
        this.resolvedOutcome === null ||
        !this.pointerLeftSinceResolved ||
        this.autoCloseTimer === null
      ) {
        return;
      }
      const elapsed = Math.max(0, this.nowMs() - this.autoCloseStartedAtMs);
      this.autoCloseRemainingMs = Math.max(
        250,
        this.autoCloseRemainingMs - elapsed
      );
      this.clearAutoCloseTimer();
      this.autoClosePausedByHover = true;
    });

    this.dragCtrl = makeDraggable(this.rootEl, ".assist-head", {
      boundsEl: this.container,
      paddingPx: 10,
    });

    this.store.subscribe(() => {
      if (!this.isOpen()) return;
      if (!this.store.getAssistEnabled()) {
        this.dismiss();
        return;
      }
      const active = this.queue[this.currentIdx];
      if (!active) {
        this.dismiss();
        return;
      }
      const state = this.store.getState();
      if (
        !state.units[active.unitId] ||
        !this.store.findUnitProfile(active.unitId)
      ) {
        this.dismiss();
        return;
      }

      // Context-transition auto-dismiss for RESOLVED stunt cards only
      if (
        this.resolvedOutcome !== null &&
        !this.suppressStoreAutoDismiss &&
        this.resolvedBaseline
      ) {
        const changeKind = this.store.getLastChangeKind();
        if (
          changeKind === "clear" ||
          changeKind === "undo" ||
          changeKind === "redo" ||
          changeKind === "import" ||
          changeKind === "init"
        ) {
          this.dismiss();
          return;
        }
        const curSeed = state.matchConfig?.seed ?? null;
        if (curSeed !== this.resolvedBaseline.matchSeed) {
          this.dismiss();
          return;
        }
        const sel = this.store.getSelection();
        const nextSelKey = sel ? `${sel.kind}:${sel.id}` : "none";
        if (nextSelKey !== this.resolvedBaseline.selectionKey) {
          const awaitingSide = getAwaitingSide(state, this.store.getRuleset());
          const botClearedSelection = Boolean(
            sel === null &&
              awaitingSide &&
              isSideAiControlled(state, awaitingSide)
          );
          if (!botClearedSelection) {
            this.dismiss();
            return;
          }
        }
        const nextActiveId = state.activeActivation?.unitId ?? null;
        if (
          nextActiveId &&
          nextActiveId !== this.resolvedBaseline.activeUnitId
        ) {
          const nextProf = this.store.findUnitProfile(nextActiveId);
          const nextIsBot = Boolean(
            nextProf && isSideAiControlled(state, nextProf.side)
          );
          if (!nextIsBot) {
            this.dismiss();
            return;
          }
        }
      }
    });
  }

  private nowMs(): number {
    return this.callbacks.nowMs ? this.callbacks.nowMs() : Date.now();
  }

  private clearAutoCloseTimer(): void {
    if (this.autoCloseTimer === null) return;
    const handle = this.autoCloseTimer;
    this.autoCloseTimer = null;
    if (this.callbacks.clearTimer) {
      this.callbacks.clearTimer(handle);
    } else if (
      typeof window !== "undefined" &&
      typeof window.clearTimeout === "function"
    ) {
      window.clearTimeout(handle as number);
    } else {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    }
  }

  private scheduleAutoCloseTimer(delayMs: number): void {
    this.clearAutoCloseTimer();
    const safeMs =
      Number.isFinite(delayMs) && delayMs > 0 ? Math.round(delayMs) : 0;
    this.autoCloseRemainingMs = safeMs;
    if (safeMs <= 0) return;

    this.autoCloseStartedAtMs = this.nowMs();
    const onExpire = (): void => {
      this.autoCloseTimer = null;
      this.autoCloseRemainingMs = 0;
      this.autoClosePausedByHover = false;
      if (!this.isOpen() || this.resolvedOutcome === null) return;
      const stopQueue = this.didOutcomeStopMovement(this.resolvedOutcome);
      this.advanceOrDismiss(stopQueue);
    };

    if (this.callbacks.setTimer) {
      this.autoCloseTimer = this.callbacks.setTimer(onExpire, safeMs);
    } else {
      const handle =
        typeof window !== "undefined" && typeof window.setTimeout === "function"
          ? window.setTimeout(onExpire, safeMs)
          : setTimeout(onExpire, safeMs);
      if (
        handle &&
        typeof handle === "object" &&
        typeof (handle as { unref?: () => void }).unref === "function"
      ) {
        (handle as { unref: () => void }).unref();
      }
      this.autoCloseTimer = handle;
    }
  }

  isOpen(): boolean {
    return !this.rootEl.classList.contains("hidden") && this.queue.length > 0;
  }

  hasPendingUnresolvedPrompt(): boolean {
    return this.isOpen() && this.resolvedOutcome === null;
  }

  isAutoCloseTimerActive(): boolean {
    return this.autoCloseTimer !== null;
  }

  isAutoClosePausedByHover(): boolean {
    return this.autoClosePausedByHover;
  }

  /**
   * Dismisses the card immediately ONLY if the stunt has already resolved (`Done` state);
   * never dismisses an unresolved pre-roll stunt prompt.
   */
  dismissIfResolved(): boolean {
    if (!this.isOpen() || this.resolvedOutcome === null) return false;
    this.dismiss();
    return true;
  }

  /**
   * Executes the primary button on the currently open AssistToast card
   * (`Roll & Resolve` / `Auto-Pass` or `Land Normally` / `No Fall Roll Needed` / `Done`).
   */
  triggerPrimaryAction(): boolean {
    if (!this.isOpen()) return false;
    const execBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#ast-execute-stunt");
    if (execBtn && !execBtn.disabled) {
      execBtn.click();
      return true;
    }
    const nextBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#ast-next-btn");
    if (nextBtn && !nextBtn.disabled) {
      nextBtn.click();
      return true;
    }
    return false;
  }

  dismiss(): void {
    this.clearAutoCloseTimer();
    this.queue = [];
    this.currentIdx = 0;
    this.resolvedOutcome = null;
    this.resolvedBaseline = null;
    this.pointerLeftSinceResolved = false;
    this.autoClosePausedByHover = false;
    this.autoCloseRemainingMs = 0;
    this.rootEl.classList.remove("is-resolved-fail", "is-resolved-pass");
    this.rootEl.classList.add("hidden");
    this.rootEl.innerHTML = "";
  }

  presentStartActivationDanger(
    unitId: string,
    hazard: {
      terrainId: string;
      terrainLabel: string;
      hasFire: boolean;
      hasGas: boolean;
      hasShrapnel: boolean;
    }
  ): void {
    const u = this.store.getState().units[unitId];
    if (!u) return;
    this.queue = [
      {
        kind: "dangerous",
        unitId,
        phase: "activation_start",
        event: {
          terrainId: hazard.terrainId,
          terrainLabel: hazard.terrainLabel,
          entryPos: { x: u.x, y: u.y },
          entryZ: u.z,
          spentInchesAtEntry: 0,
          hasFire: hazard.hasFire,
          hasGas: hazard.hasGas,
          hasShrapnel: hazard.hasShrapnel,
        },
        usedAtDragStart: 0,
        dragMode: "move",
      },
    ];
    this.currentIdx = 0;
    this.initPromptState();
    this.rootEl.classList.remove("hidden");
    this.render();
  }

  presentFromDrag(input: CompletedUnitDragAssistInput): void {
    if (
      !this.store.getAssistEnabled() ||
      !input.autoSnapZ ||
      input.shiftBypass
    ) {
      return;
    }

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const uNow = state.units[input.unitId];
    if (!uNow) return;

    const dragMode: ActiveDragAllowanceMode = input.dragModeAtStart ?? "move";
    const usedAtDragStart = input.usedAtDragStart ?? 0;
    const isChargeMove =
      dragMode === "charge" ||
      (state.activeActivation?.unitId === input.unitId &&
        state.activeActivation.movementSlot === "charge");

    const items: AssistPromptItem[] = [];

    for (const ev of input.dangerousTerrainEvents ?? []) {
      items.push({
        kind: "dangerous",
        unitId: input.unitId,
        phase: "move_entry",
        event: ev,
        usedAtDragStart,
        dragMode,
      });
    }

    for (const ev of input.climbEvents) {
      items.push({
        kind: "climb",
        unitId: input.unitId,
        event: ev,
        usedAtDragStart,
        dragMode,
      });
    }

    for (const ev of input.gapJumpEvents ?? []) {
      items.push({
        kind: "gap_jump",
        unitId: input.unitId,
        event: ev,
        usedAtDragStart,
        dragMode,
      });
    }

    for (const ev of input.fallEvents) {
      const fallLandingPos = ev.fallLandingPos ?? { x: uNow.x, y: uNow.y };
      const fallLandingZ = ev.fallLandingZ ?? ev.toZ;
      const diveCheck = checkDivingChargeEligibility(
        state,
        ruleset,
        input.unitId,
        {
          dropInches: ev.dropInches,
          fallLandingPos,
          fallLandingZ,
          forceChargeContext: isChargeMove,
        }
      );

      let maxAllowance = Number.POSITIVE_INFINITY;
      if (state.activeActivation?.unitId === input.unitId) {
        const act = state.activeActivation;
        maxAllowance =
          dragMode === "dash"
            ? act.dashAllowanceInches
            : act.moveAllowanceInches;
      }
      const remBeforeDrop =
        maxAllowance - (usedAtDragStart + (ev.spentInchesAtDrop ?? 0));
      const canClimbDown = Boolean(
        ev.canClimbDown && remBeforeDrop >= ev.dropInches - 1e-4
      );

      items.push({
        kind: "descent",
        unitId: input.unitId,
        fallEvent: ev,
        perchedFlyDrop: null,
        canClimbDown,
        canDivingCharge: diveCheck.eligible,
        preferDivingCharge: input.preferDivingCharge,
        divingTargetId: diveCheck.targetIdsWithinMelee[0] ?? null,
        usedAtDragStart,
        dragMode,
      });
    }

    if (input.perchedFlyDrop && input.fallEvents.length === 0) {
      const pDrop = input.perchedFlyDrop;
      const diveCheck = checkDivingChargeEligibility(
        state,
        ruleset,
        input.unitId,
        {
          dropInches: pDrop.dropInches,
          fallLandingPos: pDrop.landingPos,
          fallLandingZ: pDrop.landingZ,
          forceChargeContext: isChargeMove,
        }
      );
      if (diveCheck.eligible) {
        items.push({
          kind: "descent",
          unitId: input.unitId,
          fallEvent: null,
          perchedFlyDrop: pDrop,
          canClimbDown: false,
          canDivingCharge: true,
          preferDivingCharge: input.preferDivingCharge,
          divingTargetId: diveCheck.targetIdsWithinMelee[0] ?? null,
          usedAtDragStart,
          dragMode,
        });
      }
    }

    if (items.length === 0) {
      return;
    }

    this.queue = items;
    this.currentIdx = 0;
    this.initPromptState();
    this.rootEl.classList.remove("hidden");
    this.render();
  }

  private advanceOrDismiss(stopRemainingQueue = false): void {
    const wasNoRollConfirm = this.resolvedOutcome === null;
    if (!stopRemainingQueue && this.currentIdx + 1 < this.queue.length) {
      this.currentIdx += 1;
      this.initPromptState();
      this.render();
    } else {
      this.dismiss();
      if (wasNoRollConfirm) {
        this.callbacks.onStuntResolved?.();
      }
    }
  }

  private initPromptState(): void {
    this.clearAutoCloseTimer();
    this.resolvedOutcome = null;
    this.resolvedBaseline = null;
    this.pointerLeftSinceResolved = false;
    this.autoClosePausedByHover = false;
    this.autoCloseRemainingMs = 0;
    this.rootEl.classList.remove("is-resolved-fail", "is-resolved-pass");
    this.manualActionModDelta = 0;
    this.manualInjuryModDelta = 0;
    this.blessingSpent = 0;
    this.bloodSpentByOpponent = 0;
    this.infectionSpentByOpponent = 0;
    this.useBlackHeart = false;
    this.usePieceOfSilver = false;
    this.blackHeartSinAlloc = {};
    this.blackHeartSinSeeded = false;
    this.physicalActionCsv = "";
    this.physicalInjuryCsv = "";
    this.opponentFallEdge = "takeoff";

    const item = this.queue[this.currentIdx];
    if (!item) return;

    if (item.kind === "descent") {
      this.descentMode =
        item.canDivingCharge && item.preferDivingCharge !== false
          ? "diving_charge"
          : "jump_down";
    }
  }

  private renderRollEntryHtml(roll: RollLogEntry): string {
    const outcomeClass = getOutcomeBadgeClass(roll.outcome);
    const diceTiles = roll.allDice
      .map((d) => {
        if (d.kept) {
          const six = d.value === 6 ? " die-six" : "";
          return `<div class="die-tile assist-die kept${six}" title="Kept d6: ${d.value}"><span>${d.value}</span></div>`;
        }
        return `<div class="die-tile assist-die dropped" title="Dropped d6: ${d.value}"><span>${d.value}</span></div>`;
      })
      .join("");

    const keptFaces = roll.allDice.filter((d) => d.kept).map((d) => d.value);
    const mathParts = [`(${keptFaces.join(" + ")}) = ${roll.keptSum}`];
    if (roll.mode !== "action" && roll.armourMod !== 0) {
      mathParts.push(`Arm ${formatSignedInt(roll.armourMod)}`);
    }
    if (roll.flatMod !== 0) {
      mathParts.push(`Flat ${formatSignedInt(roll.flatMod)}`);
    }

    return `
      <div class="assist-roll-box">
        <div class="assist-roll-top">
          <div class="dice-tiles-row">${diceTiles}</div>
          <span class="outcome-badge ${outcomeClass}">${escapeHtml(
      roll.outcomeLabel
    )}</span>
        </div>
        <div class="assist-roll-math">
          <span>${escapeHtml(roll.actorLabel)} • ${escapeHtml(
      mathParts.join(" · ")
    )}</span>
          <span>Total <strong>${roll.total}</strong></span>
        </div>
      </div>
    `;
  }

  private didOutcomeStopMovement(outcome: ResolvedStuntOutcome): boolean {
    return (
      outcome.endsActivation ||
      Boolean(outcome.relocateTo) ||
      outcome.addFlags.includes("down") ||
      outcome.addFlags.includes("ooa")
    );
  }

  private commitStuntOutcome(
    outcome: ResolvedStuntOutcome,
    triggerKey?: string
  ): void {
    const item = this.queue[this.currentIdx];
    if (!item) return;

    this.suppressStoreAutoDismiss = true;
    try {
      this.store.commitStuntOutcome(item.unitId, outcome, {
        triggerKey,
        usedAtMoveStart: item.usedAtDragStart,
      });

      // Also record concise Stunt dice breakdown in combatLog (without creating an extra Undo step)
      const stNow = this.store.getState();
      const prof = this.store.findUnitProfile(item.unitId);
      if (prof && outcome.rollLogEntries.length > 0) {
        const actRoll = outcome.rollLogEntries.find((r) => r.mode === "action");
        const injRoll = outcome.rollLogEntries.find((r) => r.mode !== "action");
        const stuntLabel =
          item.kind === "dangerous"
            ? "Dangerous Terrain"
            : item.kind === "climb"
            ? "Climb"
            : item.kind === "gap_jump"
            ? "Jump Gap"
            : this.descentMode === "diving_charge"
            ? "Diving Charge"
            : this.descentMode === "climb_down"
            ? "Climb Down"
            : "Jump Down";
        const targets: CombatLogTargetSummary[] = injRoll
          ? [
              {
                unitId: prof.id,
                code: prof.code,
                name: prof.name,
                injuryPoolDesc: `${formatSignedInt(injRoll.diceMod)}D`,
                injuryDice: injRoll.allDice,
                injuryFlatMod: injRoll.armourMod + injRoll.flatMod,
                injuryTotal: injRoll.total,
                outcome:
                  injRoll.outcome === "DOWN"
                    ? "TAKEN_DOWN"
                    : injRoll.outcome === "OUT_OF_ACTION"
                    ? "OUT_OF_ACTION"
                    : injRoll.outcome === "MINOR_HIT"
                    ? "MINOR_HIT"
                    : "NO_EFFECT",
                outcomeLabel: injRoll.outcomeLabel,
                bloodPlaced:
                  outcome.injuryResult?.finalBloodPlacedOnTarget ??
                  Math.max(0, outcome.markerDeltas.blood ?? 0),
                notes: [],
              },
            ]
          : [];
        const cbtEntry: CombatLogEntry = {
          id: `stunt_${item.kind}_${stNow.turn}_${(stNow.combatLog?.length ?? 0) + 1}`,
          timestamp: Date.now(),
          turn: stNow.turn,
          kind: "spell",
          attackerId: prof.id,
          attackerLabel: `[${prof.code}] ${prof.name}`,
          weaponOrSpellLabel: `🧗 ${stuntLabel}`,
          targetLabel: `[${prof.code}] ${prof.name}`,
          actionPoolDesc: actRoll ? `${formatSignedInt(actRoll.diceMod)}D` : undefined,
          actionDice: actRoll?.allDice,
          actionTotal: actRoll?.total,
          actionOutcome: actRoll
            ? actRoll.outcome === "CRITICAL"
              ? "CRITICAL"
              : actRoll.outcome === "SUCCESS"
              ? "SUCCESS"
              : "FAIL"
            : "NO_ROLL",
          targets,
          activationEndedReason: outcome.endsActivation ? stuntLabel : null,
        };
        this.store.applyMatchStateMutation(
          (draft) => {
            draft.combatLog = [cbtEntry, ...(draft.combatLog ?? [])].slice(0, 40);
          },
          { commit: false }
        );
      }

      this.resolvedOutcome = outcome;
      const stopped = this.didOutcomeStopMovement(outcome);
      const toastTone: ToastTone = outcome.endsActivation
        ? "error"
        : !outcome.passed || stopped
        ? "warn"
        : "success";
      this.callbacks.onToast(outcome.summary, toastTone);

      if (stopped && this.currentIdx + 1 < this.queue.length) {
        this.queue = this.queue.slice(0, this.currentIdx + 1);
      }
      this.render();
      this.callbacks.onStuntResolved?.();
    } finally {
      const postState = this.store.getState();
      const postSel = this.store.getSelection();
      this.resolvedBaseline = {
        selectionKey: postSel ? `${postSel.kind}:${postSel.id}` : "none",
        activeUnitId: postState.activeActivation?.unitId ?? null,
        matchSeed: postState.matchConfig?.seed ?? null,
      };
      this.suppressStoreAutoDismiss = false;
    }

    // Start post-roll auto-close countdown (immune to initial pointer resting over the Roll button)
    this.pointerLeftSinceResolved = false;
    this.autoClosePausedByHover = false;
    const delayMs = this.callbacks.getAutoCloseDelayMs
      ? this.callbacks.getAutoCloseDelayMs()
      : computeStuntAutoCloseDelayMs();
    this.scheduleAutoCloseTimer(delayMs);
  }

  private render(): void {
    const item = this.queue[this.currentIdx];
    if (!item) {
      this.dismiss();
      return;
    }

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(item.unitId);
    const uState = state.units[item.unitId];
    if (!profile || !uState) {
      this.dismiss();
      return;
    }

    const stepBadge =
      this.queue.length > 1
        ? `<span class="assist-step-pill">${this.currentIdx + 1}/${
            this.queue.length
          }</span>`
        : "";
    const unitTitle = `[${profile.code}] ${profile.name}`;
    const maxBless = uState.markers.blessing ?? 0;
    const oppStuntSide = profile.side === "south" ? "north" : "south";
    const stuntOpponentIsHuman =
      resolveSideController(state, oppStuntSide) === "human";
    const stuntPools = getOpponentSpendableSuccessRollPools({
      state,
      profile,
      uState,
      catalog: ruleset.catalog,
      isMeleeAttack: false,
    });
    const maxBlood = stuntOpponentIsHuman ? stuntPools.bloodMax : 0;
    const maxInfect = stuntOpponentIsHuman ? stuntPools.infectionMax : 0;
    if (this.blessingSpent > maxBless) this.blessingSpent = maxBless;
    if (this.bloodSpentByOpponent > maxBlood) this.bloodSpentByOpponent = maxBlood;
    if (this.infectionSpentByOpponent > maxInfect) this.infectionSpentByOpponent = maxInfect;
    if (this.bloodSpentByOpponent > maxBlood)
      this.bloodSpentByOpponent = maxBlood;
    if (this.infectionSpentByOpponent > maxInfect)
      this.infectionSpentByOpponent = maxInfect;

    let kickerHtml = "";
    let subLine = "";
    let baseNoteHtml = "";
    let modeSwitcherHtml = "";
    let extraControlsHtml = "";
    let blackHeartHtml = "";
    let isInjuryOnly = false;
    let isNormalFlyLand = false;
    let baseDiceMod = 0;
    let traitBadges: string[] = [];
    let autoPassReason: string | null = null;
    let activeSinDonors: ReturnType<typeof getEligibleSinDonors> = [];
    let blackHeartSinChipsActive = false;
    let blackHeartSinReady = true;

    const renderAssistDarkStepper = (opts: {
      id: string;
      min: number;
      max: number;
      value: number;
      title?: string;
    }): string => {
      const bounds = computeDarkStepperBoundsState(
        opts.value,
        opts.min,
        opts.max
      );
      const locked = bounds.locked;
      const titleAttr = opts.title ? ` title="${escapeHtml(opts.title)}"` : "";
      return `
        <div class="cbt-stepper${locked ? " is-locked" : ""}" data-stepper-wrap="${escapeHtml(opts.id)}">
          <input
            type="number"
            id="${escapeHtml(opts.id)}"
            class="field-input compact-input cbt-num cbt-stepper-input"
            min="${bounds.min}"
            max="${bounds.max}"
            step="1"
            value="${bounds.clampedValue}"${titleAttr}${locked ? " disabled" : ""}
          />
          <div class="cbt-stepper-arrows">
            <button
              type="button"
              class="cbt-step-arrow cbt-step-up"
              data-stepper-target="${escapeHtml(opts.id)}"
              data-stepper-dir="1"
              aria-label="Increment"
              tabindex="-1"
              ${bounds.incDisabled || locked ? "disabled" : ""}
            >▲</button>
            <button
              type="button"
              class="cbt-step-arrow cbt-step-down"
              data-stepper-target="${escapeHtml(opts.id)}"
              data-stepper-dir="-1"
              aria-label="Decrement"
              tabindex="-1"
              ${bounds.decDisabled || locked ? "disabled" : ""}
            >▼</button>
          </div>
        </div>
      `;
    };

    if (item.kind === "dangerous") {
      const ev = item.event;
      const rider = ev.hasFire
        ? " (FIRE)"
        : ev.hasGas
        ? " (GAS)"
        : ev.hasShrapnel
        ? " (SHRAPNEL)"
        : "";
      kickerHtml = `<span class="assist-kicker fall-kicker">⚠ Dangerous Terrain${escapeHtml(
        rider
      )}</span>`;
      subLine = `${
        item.phase === "activation_start" ? "Activating in" : "Entered"
      } ${ev.terrainLabel} • Risky 2D6`;
      const mods = evaluateUnitStuntModifiers(
        state,
        ruleset,
        item.unitId,
        "dangerous_terrain",
        {
          blessingSpent: this.blessingSpent,
          bloodSpentByOpponent: this.bloodSpentByOpponent,
          infectionSpentByOpponent: this.infectionSpentByOpponent,
          manualActionDiceMod: this.manualActionModDelta,
        }
      );
      baseDiceMod = mods.diceMod;
      traitBadges = mods.badges;
      if (mods.negatesDangerousTerrain) {
        autoPassReason = "NEGATE DANGEROUS TERRAIN active — immune!";
      }
    } else if (item.kind === "climb") {
      const ev = item.event;
      const startZ =
        ev.startZ ?? (ev.direction === "down" ? ev.upperZ : ev.lowerZ);
      const endZ =
        ev.endZ ?? (ev.direction === "down" ? ev.lowerZ : ev.upperZ);
      const dirWord = ev.direction === "down" ? "Climb Down" : "Sheer Climb";
      kickerHtml = `<span class="assist-kicker">🧗 ${dirWord} (${
        ev.direction === "down" ? "−" : "+"
      }${ev.climbHeight.toFixed(1)}")</span>`;
      subLine = `${ev.terrainLabel} (${formatSignedInches(
        startZ
      )} → ${formatSignedInches(endZ)}) • Risky`;
      const mods = evaluateUnitStuntModifiers(
        state,
        ruleset,
        item.unitId,
        "sheer_climb",
        {
          blessingSpent: this.blessingSpent,
          bloodSpentByOpponent: this.bloodSpentByOpponent,
          infectionSpentByOpponent: this.infectionSpentByOpponent,
          manualActionDiceMod: this.manualActionModDelta,
        }
      );
      baseDiceMod = mods.diceMod;
      traitBadges = mods.badges;
      if (mods.autoPassClimbAndJump) {
        autoPassReason = "Levitate / Auto-Climb active — passes automatically!";
      }
    } else if (item.kind === "gap_jump") {
      const ev = item.event;
      kickerHtml = `<span class="assist-kicker">🏃 Gap Jump (${ev.gapWidthInches.toFixed(
        2
      )}")</span>`;
      subLine = `Takeoff ${formatSignedInches(
        ev.zTakeoff
      )} → Far Ledge ${formatSignedInches(ev.zLanding)} • Risky`;
      const mods = evaluateUnitStuntModifiers(
        state,
        ruleset,
        item.unitId,
        "gap_jump",
        {
          blessingSpent: this.blessingSpent,
          bloodSpentByOpponent: this.bloodSpentByOpponent,
          infectionSpentByOpponent: this.infectionSpentByOpponent,
          manualActionDiceMod: this.manualActionModDelta,
        }
      );
      baseDiceMod = mods.diceMod;
      traitBadges = mods.badges;
      const dTakeoff = ev.takeoffFallLanding.dropInches;
      const dLand = ev.landingFallLanding.dropInches;
      extraControlsHtml = `
        <div class="assist-mod-row">
          <span class="assist-mod-lbl" title="Rulebook p. 20: On a failed Gap Jump, opponent chooses which side of the gap the model Falls from">Fail Fall Side</span>
          <div class="segmented-group">
            <button type="button" class="seg-btn ${
              this.opponentFallEdge === "takeoff" ? "active" : ""
            }" data-ast-edge="takeoff">Takeoff (−${dTakeoff.toFixed(1)}")</button>
            <button type="button" class="seg-btn ${
              this.opponentFallEdge === "landing" ? "active" : ""
            }" data-ast-edge="landing">Far Edge (−${dLand.toFixed(1)}")</button>
          </div>
        </div>
      `;
    } else if (item.kind === "descent") {
      const dropInches =
        item.fallEvent?.dropInches ?? item.perchedFlyDrop?.dropInches ?? 3.0;
      const fromZ =
        item.fallEvent?.fromZ ??
        (item.perchedFlyDrop
          ? item.perchedFlyDrop.landingZ + item.perchedFlyDrop.dropInches
          : uState.z);
      const toZ =
        item.fallEvent?.toZ ?? item.perchedFlyDrop?.landingZ ?? uState.z;

      const modeButtons: string[] = [];
      if (item.canDivingCharge) {
        modeButtons.push(
          `<button type="button" class="seg-btn ${
            this.descentMode === "diving_charge" ? "active" : ""
          }" data-ast-descent="diving_charge">🦅 Diving Charge</button>`
        );
      }
      modeButtons.push(
        `<button type="button" class="seg-btn ${
          this.descentMode === "jump_down" ? "active" : ""
        }" data-ast-descent="jump_down">${
          item.perchedFlyDrop ? "🪽 Normal Fly" : "⬇ Jump Down"
        }</button>`
      );
      if (item.canClimbDown && item.fallEvent) {
        modeButtons.push(
          `<button type="button" class="seg-btn ${
            this.descentMode === "climb_down" ? "active" : ""
          }" data-ast-descent="climb_down">🧗 Climb Down (${dropInches.toFixed(
            1
          )}")</button>`
        );
      }
      if (modeButtons.length > 1) {
        modeSwitcherHtml = `
          <div class="segmented-group full-seg">${modeButtons.join("")}</div>
        `;
      }

      if (this.descentMode === "diving_charge") {
        const tgtProf = item.divingTargetId
          ? this.store.findUnitProfile(item.divingTargetId)
          : undefined;
        activeSinDonors = getEligibleSinDonors(
          state,
          ruleset,
          profile.side,
          item.unitId
        );
        if (this.useBlackHeart && activeSinDonors.length > 0) {
          if (!this.blackHeartSinSeeded) {
            this.blackHeartSinAlloc = seedFrontlineSinAllocation(
              activeSinDonors,
              1
            );
            this.blackHeartSinSeeded = true;
          } else {
            this.blackHeartSinAlloc = clampManualSinAllocation(
              activeSinDonors,
              1,
              this.blackHeartSinAlloc
            );
          }
        } else {
          this.blackHeartSinAlloc = {};
          this.blackHeartSinSeeded = false;
        }
        blackHeartSinReady =
          !this.useBlackHeart ||
          isSinAllocationComplete(activeSinDonors, 1, this.blackHeartSinAlloc);
        const sinDedsOverride =
          this.useBlackHeart && activeSinDonors.length > 0 && blackHeartSinReady
            ? sinAllocationMapToDeductions(
                activeSinDonors,
                this.blackHeartSinAlloc
              )
            : undefined;

        const vm = buildDivingChargePromptViewModel({
          state,
          ruleset,
          unitId: item.unitId,
          descentMode: "diving_charge",
          dropInches,
          targetCode: tgtProf?.code ?? null,
          isPerchedFlyDrop: Boolean(item.perchedFlyDrop),
          blessingSpent: this.blessingSpent,
          bloodSpentByOpponent: this.bloodSpentByOpponent,
          infectionSpentByOpponent: this.infectionSpentByOpponent,
          manualActionDiceMod: this.manualActionModDelta,
          useBlackHeart: this.useBlackHeart,
          sinDeductionsOverride: sinDedsOverride,
        });
        const mods = vm.mods;
        if (!mods.blackHeartAvailable && this.useBlackHeart) {
          this.useBlackHeart = false;
    this.usePieceOfSilver = false;
          this.blackHeartSinAlloc = {};
          this.blackHeartSinSeeded = false;
          blackHeartSinReady = true;
        }
        kickerHtml = `<span class="assist-kicker">🦅 Diving Charge (−${dropInches.toFixed(
          1
        )}")</span>`;
        subLine = vm.subLine;
        baseNoteHtml = `<div class="assist-base-note">${escapeHtml(
          vm.baseRollLabel
        )}</div>`;
        baseDiceMod = mods.diceMod;
        // Remove duplicate static Black Heart pill when interactive Black Heart toggle button is shown below
        traitBadges = mods.blackHeartAvailable
          ? mods.badges.filter((b) => !/black heart/i.test(b))
          : mods.badges;
        if (vm.charmIndicatorText) {
          autoPassReason = vm.charmIndicatorText;
        }
        if (mods.blackHeartAvailable && !this.resolvedOutcome) {
          const sinChipsRow =
            this.useBlackHeart && activeSinDonors.length > 0
              ? renderSinDonorChipsHtml({
                  groupKey: "ast-bh-sin",
                  donors: activeSinDonors,
                  cost: 1,
                  allocation: this.blackHeartSinAlloc,
                  label: "Black Heart",
                  shortfallPrompt: "Select 1 Sin donor or turn off Black Heart",
                  compact: true,
                })
              : "";
          blackHeartSinChipsActive = Boolean(sinChipsRow);
          blackHeartHtml = `
            <div class="assist-mod-row">
              <button type="button" id="ast-tog-blackheart" class="mini-chip ${
                this.useBlackHeart ? "active" : ""
              }" title="Court Compendium v1.1 p. 9: Cast before a Success Roll or Risky Success Roll (1 Sin → +1 DICE)">🖤 Black Heart (1 Sin → +1D)</button>
            </div>
            ${sinChipsRow}
          `;
        }
      } else if (this.descentMode === "climb_down") {
        kickerHtml = `<span class="assist-kicker">🧗 Climb Down (−${dropInches.toFixed(
          1
        )}")</span>`;
        subLine = `Costs ${dropInches.toFixed(
          1
        )}" Move • Pass: Safe 0-Fall • Fail: Stay on Top Ledge (${formatSignedInches(
          fromZ
        )})`;
        const mods = evaluateUnitStuntModifiers(
          state,
          ruleset,
          item.unitId,
          "sheer_climb",
          {
            blessingSpent: this.blessingSpent,
            bloodSpentByOpponent: this.bloodSpentByOpponent,
            manualActionDiceMod: this.manualActionModDelta,
          }
        );
        baseDiceMod = mods.diceMod;
        traitBadges = mods.badges;
        if (mods.autoPassClimbAndJump) {
          autoPassReason = "Levitate / Auto-Climb — descends safely!";
        }
      } else {
        isInjuryOnly = true;
        const vm = buildDivingChargePromptViewModel({
          state,
          ruleset,
          unitId: item.unitId,
          descentMode: "jump_down",
          dropInches,
          isPerchedFlyDrop: Boolean(item.perchedFlyDrop),
        });
        const mods = vm.mods;
        isNormalFlyLand = vm.isNormalFlyLand;
        if (isNormalFlyLand) {
          kickerHtml = `<span class="assist-kicker">🪽 Normal Fly (−${dropInches.toFixed(
            1
          )}")</span>`;
          subLine = vm.subLine;
          baseDiceMod = 0;
          traitBadges = mods.fallInjuryBadges;
          autoPassReason = "FLYING — immune to Falling Injury (Rulebook p. 25)!";
        } else {
          kickerHtml = `<span class="assist-kicker fall-kicker">⬇ Jump Down (−${dropInches.toFixed(
            1
          )}")</span>`;
          subLine = `${formatSignedInches(fromZ)} → ${formatSignedInches(
            toZ
          )} (0" Move Cost • +${Math.floor(dropInches / 3)}D Fall Injury)`;
          const dropBonus = Math.floor(dropInches / 3);
          baseDiceMod = clampInt(
            dropBonus + mods.fallInjuryDiceMod + this.manualInjuryModDelta,
            MIN_DICE_MOD,
            MAX_DICE_MOD
          );
          traitBadges = [`Fall +${dropBonus} InjD`, ...mods.fallInjuryBadges];
        }
      }
    }

    const poolDesc = describeDicePool(
      isInjuryOnly ? "injury" : "action",
      baseDiceMod
    );

    const stuntDef = isInjuryOnly
      ? buildEnvironmentalTargetDefenseSpec(state, ruleset, item.unitId, {})
      : null;
    const stuntFallNetFlat = stuntDef
      ? computeNetInjuryModifier({
          rulesetDice: ruleset.dice,
          nonImperviousArmourMod: stuntDef.nonImperviousArmourMod,
          imperviousArmourMod: stuntDef.imperviousArmourMod,
          ignoreArmour: false,
          armourPiercingCount: 0,
          weaponFlatMod: 0,
          defenderReactionFlatMod: stuntDef.defenderReactionFlatMod,
          manualFlatMod: stuntDef.manualFlatMod,
        }).netFlatMod
      : 0;
    const stuntDropInches =
      item.kind === "descent"
        ? item.fallEvent?.dropInches ?? item.perchedFlyDrop?.dropInches
        : undefined;
    const stuntOdds = computeStuntPromptOdds({
      rulesetDice: ruleset.dice,
      isInjuryOnly,
      isNormalFlyLand,
      autoPassReason,
      diceMod: baseDiceMod,
      injuryNetFlatMod: stuntFallNetFlat,
      isGolem: stuntDef?.targetIsGolem,
      hasUnspentTough: stuntDef?.targetHasUnspentTough,
      standfastDownToMinor: stuntDef?.targetHasStandfast,
      soporificSmogMinorToDown: stuntDef?.targetInSoporificSmog,
      dropInches: stuntDropInches,
    });
    const stuntOddsPillHtml = !this.resolvedOutcome
      ? `<div class="assist-odds-row"><span class="assist-odds-pill ${
          stuntOdds.kind === "auto"
            ? "is-auto"
            : stuntOdds.kind === "injury"
            ? "is-injury"
            : "is-action"
        }" data-stunt-odds>${escapeHtml(stuntOdds.badgeText)}</span></div>`
      : "";

    const badgesHtml =
      traitBadges.length > 0
        ? `<div class="chip-wrap">${traitBadges
            .map((b) => `<span class="assist-hint-badge">${escapeHtml(b)}</span>`)
            .join("")}</div>`
        : "";

    const isDivingChargeMode =
      item.kind === "descent" && this.descentMode === "diving_charge";
    const showMarkerSteppers =
      !isInjuryOnly &&
      !isNormalFlyLand &&
      !this.resolvedOutcome &&
      !autoPassReason &&
      (isDivingChargeMode || maxBless > 0 || maxBlood > 0 || maxInfect > 0);

    const stuntOpponentSteppersHtml =
      stuntOpponentIsHuman && (maxBlood > 0 || maxInfect > 0 || isDivingChargeMode)
        ? `
            <div class="opp-spend-group" data-opp-spend-group="stunt" title="Opposing player only: spend markers on the acting model for -1 DICE each">
              <span class="opp-spend-tag">Opponent:</span>
              <div class="assist-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${maxBlood})">
                <span class="marker-step-lbl">🩸 Blood (-1D) <em>/${maxBlood}</em></span>
                ${renderAssistDarkStepper({
                  id: "ast-step-blood",
                  min: 0,
                  max: maxBlood,
                  value: this.bloodSpentByOpponent,
                  title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                })}
              </div>
              ${
                maxInfect > 0
                  ? `
                    <div class="assist-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${maxInfect})">
                      <span class="marker-step-lbl">☣ Infect (-1D) <em>/${maxInfect}</em></span>
                      ${renderAssistDarkStepper({
                        id: "ast-step-infect",
                        min: 0,
                        max: maxInfect,
                        value: this.infectionSpentByOpponent,
                        title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                      })}
                    </div>
                  `
                  : ""
              }
            </div>
          `
        : "";

    const markerSpendHtml = showMarkerSteppers
      ? `
          <div class="assist-mod-row assist-marker-row">
            <div class="assist-marker-steppers">
              <div class="assist-stepper-cell" title="Spend a friendly Blessing Marker for +1D on this Stunt/Action roll (max ${maxBless})">
                <span class="marker-step-lbl">✦ Blessing (+1D) <em>/${maxBless}</em></span>
                ${renderAssistDarkStepper({
                  id: "ast-step-bless",
                  min: 0,
                  max: maxBless,
                  value: this.blessingSpent,
                  title: "Spend friendly Blessing Markers (+1D each)",
                })}
              </div>
              ${stuntOpponentSteppersHtml}
            </div>
          </div>
        `
      : "";

    const physicalDiceHtml =
      !this.resolvedOutcome && !isNormalFlyLand && !autoPassReason
        ? `
        <div class="assist-mod-row" style="flex-wrap:wrap">
          <button type="button" id="ast-tog-phys" class="mini-btn ${
            this.showPhysicalDice ? "primary-mini" : ""
          }">⌨ ${this.showPhysicalDice ? "Hide Physical Dice" : "Physical Dice"}</button>
          ${
            this.showPhysicalDice
              ? `
                ${
                  !isInjuryOnly
                    ? `<input type="text" id="ast-phys-act" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Action D6s (5,3)" value="${escapeHtml(
                        this.physicalActionCsv
                      )}" />`
                    : ""
                }
                <input type="text" id="ast-phys-inj" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Injury D6s (4,2)" value="${escapeHtml(
                  this.physicalInjuryCsv
                )}" />
              `
              : ""
          }
        </div>
      `
        : "";

    const resolvedIsFail = this.resolvedOutcome
      ? isStuntOutcomeFailure(this.resolvedOutcome)
      : false;
    this.rootEl.classList.toggle(
      "is-resolved-fail",
      Boolean(this.resolvedOutcome && resolvedIsFail)
    );
    this.rootEl.classList.toggle(
      "is-resolved-pass",
      Boolean(this.resolvedOutcome && !resolvedIsFail)
    );

    const resolvedHtml = this.resolvedOutcome
      ? `
        ${this.resolvedOutcome.rollLogEntries
          .map((r) => this.renderRollEntryHtml(r))
          .join("")}
        <div class="assist-result-banner ${
          resolvedIsFail ? "is-fail" : "is-pass"
        }" data-stunt-result-tone="${resolvedIsFail ? "fail" : "pass"}">${escapeHtml(
          this.resolvedOutcome.summary
        )}</div>
      `
      : autoPassReason
      ? `<div class="${
          autoPassReason.startsWith("✦ Charm")
            ? "assist-charm-banner"
            : "assist-hint-badge"
        }">${
          autoPassReason.startsWith("✦")
            ? escapeHtml(autoPassReason)
            : `✓ ${escapeHtml(autoPassReason)}`
        }</div>`
      : "";

    const nextLabel =
      this.currentIdx + 1 < this.queue.length ? "Next Stunt →" : "Done";

    const actionButtonsHtml = this.resolvedOutcome
      ? `
        <div class="assist-actions">
          <button type="button" id="ast-next-btn" class="action-btn primary-btn compact-btn">
            ${nextLabel}
          </button>
        </div>
      `
      : isNormalFlyLand
      ? `
        <div class="assist-actions">
          <button type="button" id="ast-next-btn" class="action-btn primary-btn compact-btn">
            ✓ Land Normally (No Roll)
          </button>
        </div>
      `
      : autoPassReason && isInjuryOnly
      ? `
        <div class="assist-actions">
          <button type="button" id="ast-next-btn" class="action-btn primary-btn compact-btn">
            ✓ No Fall Roll Needed (${nextLabel})
          </button>
        </div>
      `
      : `
        <div class="assist-actions">
          ${(() => {
            const p = this.store.findUnitProfile(item.unitId);
            const silverRem =
              !isInjuryOnly && p
                ? getSilverDiceRemaining(state, p.side, ruleset)
                : 0;
            if (silverRem <= 0) {
              this.usePieceOfSilver = false;
              return "";
            }
            return `<button type="button" id="ast-tog-silver" class="mini-btn cbt-silver-chip${
              this.usePieceOfSilver ? " primary-mini is-active" : ""
            }" title="Piece of Silver: substitute 1 rolled D6 with a fixed 6 (${silverRem}/3 remaining)">🪙 Silver 6 (${silverRem}/3)</button>`;
          })()}
          <button type="button" id="ast-execute-stunt" class="action-btn dice-roll-btn compact-btn" ${
            !blackHeartSinReady ? "disabled" : ""
          }>
            ${
              autoPassReason
                ? "✦ Auto-Pass & Apply"
                : isInjuryOnly
                ? `🎲 Roll Fall Injury (${poolDesc.poolSize}D6)`
                : `🎲 Roll & Resolve (${poolDesc.poolSize}D6)`
            }
          </button>
          <button type="button" id="ast-skip-btn" class="action-btn ghost-btn compact-btn" title="Keep current board state without rolling">
            Skip
          </button>
        </div>
      `;

    this.rootEl.innerHTML = `
      <div class="assist-head ${
        isInjuryOnly && !isNormalFlyLand ? "assist-head-fall" : ""
      } draggable-handle">
        <div class="assist-title-wrap">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          ${kickerHtml}
          ${stepBadge}
        </div>
        <div class="header-drag-actions">
          <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset position">↺</button>
          <button type="button" id="ast-close" class="mini-btn" title="Dismiss (Esc)">✕</button>
        </div>
      </div>

      <div class="assist-unit-line" title="${escapeHtml(unitTitle)}">
        <strong>${escapeHtml(unitTitle)}</strong>
        <span class="assist-sub">${escapeHtml(subLine)}</span>
      </div>

      ${modeSwitcherHtml}
      ${baseNoteHtml}
      ${badgesHtml}
      ${stuntOddsPillHtml}
      ${extraControlsHtml}

      ${
        !this.resolvedOutcome && !autoPassReason && !isNormalFlyLand
          ? `
            <div class="assist-mod-row">
              <span class="assist-mod-lbl" title="${escapeHtml(
                poolDesc.summaryText
              )}">${
              isInjuryOnly
                ? "Fall Injury Pool"
                : `Risky 2D6 (${ruleset.dice.successTarget}+)`
            }</span>
              <div class="stepper-inline">
                <button type="button" id="ast-dice-dec" class="step-btn" ${
                  baseDiceMod <= MIN_DICE_MOD ? "disabled" : ""
                }>−</button>
                <strong class="dice-mod-readout ${
                  baseDiceMod > 0
                    ? "mod-pos"
                    : baseDiceMod < 0
                    ? "mod-neg"
                    : ""
                }">${formatSignedInt(baseDiceMod)} DICE</strong>
                <button type="button" id="ast-dice-inc" class="step-btn" ${
                  baseDiceMod >= MAX_DICE_MOD ? "disabled" : ""
                }>+</button>
              </div>
            </div>
          `
          : ""
      }

      ${markerSpendHtml}
      ${blackHeartHtml}
      ${physicalDiceHtml}
      ${resolvedHtml}
      ${actionButtonsHtml}
    `;

    this.dragCtrl.clampIntoBounds();
    this.bindRenderedControls(item, isInjuryOnly, {
      sinDonors: activeSinDonors,
      blackHeartSinChipsActive,
    });
  }

  private bindRenderedControls(
    item: AssistPromptItem,
    isInjuryOnly: boolean,
    sinCtx?: {
      sinDonors: ReturnType<typeof getEligibleSinDonors>;
      blackHeartSinChipsActive: boolean;
    }
  ): void {
    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-close")
      ?.addEventListener("click", () => this.dismiss());

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-skip-btn")
      ?.addEventListener("click", () => this.advanceOrDismiss(false));

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-next-btn")
      ?.addEventListener("click", () => {
        const stopQueue = Boolean(
          this.resolvedOutcome && this.didOutcomeStopMovement(this.resolvedOutcome)
        );
        this.advanceOrDismiss(stopQueue);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-ast-descent]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.astDescent as DescentSubMode;
          if (mode) {
            this.descentMode = mode;
            this.manualActionModDelta = 0;
            this.manualInjuryModDelta = 0;
            this.useBlackHeart = false;
    this.usePieceOfSilver = false;
            this.blackHeartSinAlloc = {};
            this.blackHeartSinSeeded = false;
            this.render();
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-ast-edge]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const edge = btn.dataset.astEdge as "takeoff" | "landing";
          if (edge === "takeoff" || edge === "landing") {
            this.opponentFallEdge = edge;
            this.render();
          }
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-dice-dec")
      ?.addEventListener("click", () => {
        if (isInjuryOnly) this.manualInjuryModDelta -= 1;
        else this.manualActionModDelta -= 1;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-dice-inc")
      ?.addEventListener("click", () => {
        if (isInjuryOnly) this.manualInjuryModDelta += 1;
        else this.manualActionModDelta += 1;
        this.render();
      });

    const bindAssistStepper = (
      selector: string,
      apply: (val: number) => void
    ): void => {
      const inp = this.rootEl.querySelector<HTMLInputElement>(selector);
      if (!inp) return;
      inp.addEventListener("change", () => {
        const min = Number.parseFloat(inp.min);
        const max = Number.parseFloat(inp.max);
        const parsed = Number.parseInt(inp.value, 10);
        const clamped = computeDarkStepperBoundsState(
          Number.isFinite(parsed) ? parsed : 0,
          Number.isFinite(min) ? min : 0,
          Number.isFinite(max) ? max : 0
        ).clampedValue;
        apply(clamped);
        this.render();
      });
    };

    this.rootEl
      .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!targetId) return;
          const input = this.rootEl.querySelector<HTMLInputElement>(
            `#${targetId}`
          );
          if (!input || input.disabled) return;
          const min = Number.parseFloat(input.min);
          const max = Number.parseFloat(input.max);
          const cur = Number.parseFloat(input.value);
          const next = stepDarkStepperValue(
            Number.isFinite(cur) ? cur : 0,
            dir,
            Number.isFinite(min) ? min : 0,
            Number.isFinite(max) ? max : 0,
            1
          );
          input.value = String(next);
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      });

    bindAssistStepper("#ast-step-bless", (v) => {
      this.blessingSpent = Math.max(0, v);
    });
    bindAssistStepper("#ast-step-blood", (v) => {
      this.bloodSpentByOpponent = Math.max(0, v);
    });
    bindAssistStepper("#ast-step-infect", (v) => {
      this.infectionSpentByOpponent = Math.max(0, v);
    });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-tog-silver")
      ?.addEventListener("click", () => {
        this.usePieceOfSilver = !this.usePieceOfSilver;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-tog-blackheart")
      ?.addEventListener("click", () => {
        const nextOn = !this.useBlackHeart;
        this.useBlackHeart = nextOn;
        if (nextOn) {
          this.blackHeartSinAlloc = seedFrontlineSinAllocation(
            sinCtx?.sinDonors ?? [],
            1
          );
          this.blackHeartSinSeeded = true;
        } else {
          this.blackHeartSinAlloc = {};
          this.blackHeartSinSeeded = false;
        }
        this.render();
      });

    if (sinCtx?.blackHeartSinChipsActive && sinCtx.sinDonors.length > 0) {
      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "ast-bh-sin",
        donors: sinCtx.sinDonors,
        cost: 1,
        currentAllocation: this.blackHeartSinAlloc,
        onChange: (next) => {
          this.blackHeartSinAlloc = next;
          this.render();
        },
      });
    }

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-tog-phys")
      ?.addEventListener("click", () => {
        this.showPhysicalDice = !this.showPhysicalDice;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLInputElement>("#ast-phys-act")
      ?.addEventListener("input", (e) => {
        this.physicalActionCsv = (e.target as HTMLInputElement).value;
      });

    this.rootEl
      .querySelector<HTMLInputElement>("#ast-phys-inj")
      ?.addEventListener("input", (e) => {
        this.physicalInjuryCsv = (e.target as HTMLInputElement).value;
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#ast-execute-stunt")
      ?.addEventListener("click", () => this.handleExecuteStunt(item));
  }

  private handleExecuteStunt(item: AssistPromptItem): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const manualActionDice = this.showPhysicalDice
      ? parseManualDiceCsv(this.physicalActionCsv)
      : undefined;
    const manualInjuryDice = this.showPhysicalDice
      ? parseManualDiceCsv(this.physicalInjuryCsv)
      : undefined;

    const stuntRng =
      state.matchConfig?.seed !== undefined
        ? (() => {
            let nextCur = Math.max(0, Math.trunc(state.rngCursor ?? 0));
            const pseudoDraft = {
              ...state,
              rngCursor: nextCur,
            };
            const rng = nextDeterministicMatchRng(
              pseudoDraft,
              `stunt_${item.kind}_${item.unitId}`
            );
            nextCur = pseudoDraft.rngCursor ?? nextCur + 1;
            this.store.applyMatchStateMutation(
              (draft) => {
                draft.rngCursor = nextCur;
              },
              { commit: false }
            );
            return rng;
          })()
        : undefined;

    let fixedActionDieValues: readonly number[] | undefined;
    const stuntProfile = this.store.findUnitProfile(item.unitId);
    const isActionStunt =
      item.kind === "climb" ||
      item.kind === "gap_jump" ||
      item.kind === "dangerous" ||
      (item.kind === "descent" &&
        (this.descentMode === "diving_charge" || this.descentMode === "climb_down"));
    if (
      isActionStunt &&
      this.usePieceOfSilver &&
      stuntProfile &&
      getSilverDiceRemaining(state, stuntProfile.side, ruleset) > 0
    ) {
      this.store.applyMatchStateMutation(
        (draft) => {
          consumeSilverDieForSide(draft, ruleset, stuntProfile.side);
        },
        { commit: false }
      );
      fixedActionDieValues = [6];
      this.usePieceOfSilver = false;
    }

    const rollOpts = {
      blessingSpent: this.blessingSpent,
      bloodSpentByOpponent: this.bloodSpentByOpponent,
      infectionSpentByOpponent: this.infectionSpentByOpponent,
      manualActionDiceMod: this.manualActionModDelta,
      manualInjuryDiceMod: this.manualInjuryModDelta,
      manualActionDice,
      fixedActionDieValues,
      manualInjuryDice,
      rng: stuntRng,
    };

    if (item.kind === "dangerous") {
      const outcome = executeV1DangerousTerrain(
        state,
        ruleset,
        item.unitId,
        item.event,
        item.phase,
        rollOpts
      );
      if (outcome) {
        this.commitStuntOutcome(
          outcome,
          item.phase === "activation_start"
            ? "start_dangerous_terrain"
            : undefined
        );
      }
      return;
    }

    if (item.kind === "climb") {
      const outcome = executeV1SheerClimb(
        state,
        ruleset,
        item.unitId,
        item.event,
        rollOpts
      );
      if (outcome) {
        this.commitStuntOutcome(outcome);
      }
      return;
    }

    if (item.kind === "gap_jump") {
      const outcome = executeV1GapJump(
        state,
        ruleset,
        item.unitId,
        item.event,
        {
          ...rollOpts,
          failedFallSide: this.opponentFallEdge,
        }
      );
      if (outcome) {
        this.commitStuntOutcome(outcome);
      }
      return;
    }

    if (item.kind === "descent") {
      const uNow = state.units[item.unitId];
      if (!uNow) return;
      const dropInches =
        item.fallEvent?.dropInches ?? item.perchedFlyDrop?.dropInches ?? 3.0;
      const landingPos =
        item.fallEvent?.fallLandingPos ??
        item.perchedFlyDrop?.landingPos ?? {
          x: uNow.x,
          y: uNow.y,
        };
      const landingZ =
        item.fallEvent?.fallLandingZ ??
        item.perchedFlyDrop?.landingZ ??
        uNow.z;

      if (this.descentMode === "diving_charge") {
        const profile = this.store.findUnitProfile(item.unitId);
        let sinDeductionsOverride:
          | { unitId: string; amount: number }[]
          | undefined;
        if (this.useBlackHeart && profile) {
          const donors = getEligibleSinDonors(
            state,
            ruleset,
            profile.side,
            item.unitId
          );
          const clamped = clampManualSinAllocation(
            donors,
            1,
            this.blackHeartSinAlloc
          );
          if (!isSinAllocationComplete(donors, 1, clamped)) {
            this.callbacks.onToast(
              "Select 1 Sin donor or turn off Black Heart.",
              "error"
            );
            return;
          }
          const deds = sinAllocationMapToDeductions(donors, clamped);
          if (deds.length > 0) {
            sinDeductionsOverride = deds;
          }
        }
        const outcome = executeV1DivingCharge(
          state,
          ruleset,
          item.unitId,
          {
            dropInches,
            landingPos,
            landingZ,
            spentInchesAtLanding: item.fallEvent?.spentInchesAtDrop,
          },
          {
            ...rollOpts,
            useBlackHeart: this.useBlackHeart,
            sinDeductionsOverride,
          }
        );
        if (outcome) {
          this.commitStuntOutcome(outcome);
        }
        return;
      }

      if (this.descentMode === "climb_down" && item.fallEvent) {
        const fe = item.fallEvent;
        const synthClimbDown: ClimbEvent = {
          terrainId: null,
          terrainLabel: fe.fromTerrainLabel ?? "Sheer Ledge Descent",
          direction: "down",
          lowerZ: fe.toZ,
          upperZ: fe.fromZ,
          startZ: fe.fromZ,
          endZ: fe.toZ,
          climbHeight: fe.dropInches,
          wallBasePoint: landingPos,
          startSidePoint: fe.topLedgePos ?? landingPos,
          endSidePoint: landingPos,
          spentInchesBeforeClimb: fe.spentInchesAtDrop ?? 0,
          edgeKind: "sheer",
          requiresRiskyRoll: true,
        };
        const outcome = executeV1SheerClimb(
          state,
          ruleset,
          item.unitId,
          synthClimbDown,
          rollOpts
        );
        if (outcome) {
          // Charge +|deltaZ| climb-down movement cost if passed during an active activation!
          if (
            outcome.passed &&
            state.activeActivation?.unitId === item.unitId
          ) {
            const curUsed =
              item.dragMode === "dash"
                ? state.activeActivation.dashUsedInches
                : state.activeActivation.moveUsedInches;
            outcome.clampedMoveSpentInches = Number(
              (curUsed - item.usedAtDragStart + fe.dropInches).toFixed(2)
            );
          }
          this.commitStuntOutcome(outcome);
        }
        return;
      }

      // Standard Jump Down Falling Injury
      const outcome = executeV1FallingInjury(
        state,
        ruleset,
        item.unitId,
        {
          dropInches,
          fallLandingPos: landingPos,
          fallLandingZ: landingZ,
          spentInchesAtDrop: item.fallEvent?.spentInchesAtDrop,
        },
        rollOpts
      );
      if (outcome) {
        this.commitStuntOutcome(outcome);
      }
    }
  }
}
