import {
  clampInt,
  describeDicePool,
  formatSignedInt,
  MAX_DICE_MOD,
  MIN_DICE_MOD,
  rollDicePool,
} from "../engine/dice";
import { computeActionOdds, formatOddsPercent } from "../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
} from "../engine/geometry";
import {
  hasPendingInterrupt,
  pushInterruptFrame,
} from "../engine/interruptStack";
import { getAwaitingSide, isUnitLockedByMorpheanMind } from "../engine/matchLoop";
import { evaluateStagedMoveGhost } from "../engine/stagedMove";
import type { EngineStore } from "../engine/state";
import type {
  ActiveActivationState,
  CombatActionMode,
  CombatLogEntry,
  ForcedMoveKind,
  MatchPhase,
  MatchState,
  Point2D,
  RedeployOverlaySpec,
  RollLogEntry,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../engine/types";
import {
  applyMatchAction,
  autoDeployRemainingMatchUnits,
  buildCombatPreviewContext,
  buildCovetedPositionOverlaySpec,
  buildGoeticPortalOverlaySpec,
  buildLeftHandPathOverlaySpec,
  buildSkirmisherDecideFrame,
  canAutoStageRetreatForEngagedUnit,
  canCastDistinctSpell,
  canCastGoeticSpell,
  canUnitSkirmisherEvade,
  checkDivingChargeEligibility,
  classifyEngagedMoveDestination,
  collectGreedyHeartsEligibleDonors,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeDashRollModifiers,
  computeStandardMoveAllowance,
  computeUnitWeregildAndStats,
  consumeSilverDieForSide,
  COURT_SIN_FACTION_IDS,
  describeReactionChoices,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  evaluateEndOfActivationCourtTicks,
  evaluateEndOfActivationSearingFlames,
  evaluateLeftHandPathAvailability,
  evaluateMove,
  evaluateStartOfActivationHooks,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  findLiveFriendlyHornOfLuxuriaBearer,
  resolveValidForcedNextActivation,
  formatDiceRollBreakdown,
  formatFireteamShortTag,
  findOpposingBannerOfDesertWindBearer,
  findOpposingStandardOfMammonBearer,
  findOpposingWrathfulCherubFaceBearer,
  getEligibleSinDonors,
  getEngagedOpposingUnits,
  getOpponentSpendableSuccessRollPools,
  getPendingRetreatFreeStrike,
  getPendingSpecialChoice,
  getSilverDiceRemaining,
  getUnitTaediumSinGain,
  GOETIC_PORTAL_RANGE_INCHES,
  hasBrandOfMolochFreeSpell,
  isBestialSkinCloakAvailableThisTurn,
  isEnemyBlockedFromFreeStrikeByUnstoppable,
  isHumanGameplayDispatchLocked,
  isSideAiControlled,
  isUnitEquipmentDisabled,
  isUnitInBlessedFlockWarband,
  listCovetedPositionTargets,
  listEligibleJointActivationPartners,
  listGoeticPortalAbductableEnemies,
  listUncaringGluttonyTargets,
  listWhatIsYoursIsMineTargets,
  LEFT_HAND_PATH_RANGE_INCHES,
  LEFT_HAND_PATH_SIN_COST,
  LEFT_HAND_PATH_SPELL_ID,
  markBestialSkinCloakUsedThisTurn,
  reconcileSinDonorAllocation,
  resolveBaseArchetypeModelId,
  resolveCanonicalSpellId,
  resolveEffectiveGoeticSpellCost,
  resolveSideController,
  resolveUnitEffectiveFactionId,
  sinAllocationMapToDeductions,
  snapLeftHandPathCursor,
  spendGoeticSpellCost,
  spellUsesCastSpellAction,
  unitHasActiveSacrificialLamb,
  unitHasWindAmulet,
  unitHasGures,
  unitHasHolyDieselEngine,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasShadowWalker,
  unitHasShockCharge,
  unitHasShroudOfBalak,
  unitIsLazaristCommunicant,
  unitIsUnguidedBlessedFlockCommunicantAtPosition,
  unitStandsUpWithoutPenalty,
  validateGoeticPortalAbducteeDestination,
  validateGoeticPortalWarlockDestination,
  validateLeftHandPathDestination,
  warbandHasCharmOfAcedia,
  type CachedAiPreview,
  type EvaluatedActivationEconomy,
  type MatchActionPacket,
  type MemoizedAiPreviewCache,
  type PendingReactionPromptSpec,
  type UnitSpecialActionOption,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";
import {
  createDraggablePersistedState,
  makeDraggable,
  type DraggableController,
} from "./draggable";
import {
  bindSinDonorChipEvents,
  clampManualSinAllocation,
  isSinAllocationComplete,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinAllocation,
  seedFrontlineSinQueue,
  topUpDeltaSinQueue,
  type SinDonorQueueState,
} from "./sinDonorChips";

export interface DashPromptOddsSummary {
  diceMod: number;
  poolSize: number;
  passProb: number;
  critProb: number;
  failProb: number;
  passPct: string;
  critPct: string;
  badges: string[];
}

/**
 * Pure closed-form `Dash (Risky)` live odds helper (`diceOdds.ts`) reflecting
 * `PILGRIM` Zealous `+1D`, `Agile`, `Sprinter`, `Fast as Lightning`, `Rapid Assault`,
 * `Holy Diesel Engine`, `Unholy Hymns` `-1D`, `Down`, `Shell-Shocked`, and Blessing/Blood spend.
 */
export function computeDashPromptOdds(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    manualDiceModOverride?: number;
    blessingSpent?: number;
    bloodSpentByOpponent?: number;
    infectionSpentByOpponent?: number;
  }
): DashPromptOddsSummary {
  const mods = computeDashRollModifiers(state, ruleset, unitId);
  const u = state.units[unitId];
  const prof =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const bless = Math.max(
    0,
    Math.min(u?.markers.blessing ?? 0, Math.round(opts?.blessingSpent ?? 0))
  );
  const pools =
    prof && u
      ? getOpponentSpendableSuccessRollPools({
          state,
          profile: prof,
          uState: u,
          catalog: ruleset.catalog,
          isMeleeAttack: false,
        })
      : { bloodMax: u?.markers.blood ?? 0, infectionMax: u?.markers.infection ?? 0 };
  const oppBlood = Math.max(
    0,
    Math.min(pools.bloodMax, Math.round(opts?.bloodSpentByOpponent ?? 0))
  );
  const oppInf = Math.max(
    0,
    Math.min(pools.infectionMax, Math.round(opts?.infectionSpentByOpponent ?? 0))
  );
  const baseMod =
    typeof opts?.manualDiceModOverride === "number"
      ? opts.manualDiceModOverride
      : mods.diceMod;
  const diceMod = clampInt(
    baseMod + bless - oppBlood - oppInf,
    MIN_DICE_MOD,
    MAX_DICE_MOD
  );
  const odds = computeActionOdds({
    rulesetDice: ruleset.dice,
    diceMod,
    isRisky: true,
  });
  return {
    diceMod,
    poolSize: odds.poolSize,
    passProb: odds.hitProb,
    critProb: odds.critProb,
    failProb: odds.riskyEndActivationProb,
    passPct: formatOddsPercent(odds.hitProb),
    critPct: formatOddsPercent(odds.critProb),
    badges: mods.badges,
  };
}

export function resolveSpellSinCostBounds(
  spellId: string,
  knownSpells: ReadonlyArray<{
    id: string;
    costHint: number;
    maxCostHint?: number;
    costStep?: number;
  }>,
  currentCost: number
): { maxSinCost: number; sinCostStep: number } {
  const cur = Math.max(0, Math.round(currentCost));
  if (spellId === "__custom__") {
    return { maxSinCost: Math.max(6, cur), sinCostStep: 1 };
  }
  const matched = knownSpells.find((s) => s.id === spellId);
  if (matched) {
    const maxHint = Math.max(
      matched.costHint,
      matched.maxCostHint ?? matched.costHint
    );
    return {
      maxSinCost: Math.max(cur, maxHint),
      sinCostStep: Math.max(1, matched.costStep ?? 1),
    };
  }
  if (
    spellId === "up_goetic_burninginferno" ||
    spellId === "up_rainingblood"
  ) {
    return { maxSinCost: Math.max(cur, 3), sinCostStep: 1 };
  }
  if (spellId === "up_blessingoftheserpentmoon") {
    return { maxSinCost: Math.max(cur, 6), sinCostStep: 2 };
  }
  return { maxSinCost: cur, sinCostStep: 1 };
}

export interface ActivationBarActionGuard {
  suppressCombatAndActivation: boolean;
  statusHint: string | null;
}

/**
 * Pure guard suppressing `⚔ Attack` and `▶ Start Activation` on the bottom `ActivationBar`
 * during the scenario `deployment` phase unless `refereeOverride` is explicitly enabled.
 */
export function computeActivationBarActionGuard(input: {
  hasMatchConfig: boolean;
  phase: MatchPhase | null;
  refereeOverride: boolean;
}): ActivationBarActionGuard {
  if (input.hasMatchConfig && !input.refereeOverride) {
    if (input.phase === "pre_deploy_markers") {
      return {
        suppressCombatAndActivation: true,
        statusHint:
          "Pre-Deploy Markers — click the board or Auto-Place Caches in the Top HUD",
      };
    }
    if (input.phase === "deployment") {
      return {
        suppressCombatAndActivation: true,
        statusHint:
          "Deployment Phase — pick a unit chip in the Left HUD to deploy",
      };
    }
    if (input.phase === "turn_start_reinforcements") {
      return {
        suppressCombatAndActivation: true,
        statusHint:
          "Turn-Start Reinforcements — deploy queued reinforcements on highlighted DZ edges",
      };
    }
  }
  return {
    suppressCombatAndActivation: false,
    statusHint: null,
  };
}

/**
 * Pure guard deciding whether `Start Activation` on a unit is allowed from the bottom
 * `ActivationBar`. Proving Ground benches (`provingGround === true`) allow free-order
 * activations on either side whenever no unit is mid-activation and no reaction is pending.
 */
export function canStartActivationForSide(input: {
  hasMatchConfig: boolean;
  provingGround?: boolean;
  phase: MatchPhase | null;
  activeSide: Side | null;
  unitSide: Side;
  activeUnitId?: string | null;
  hasPendingReaction?: boolean;
}): { allowed: boolean; reason: string | null } {
  if (input.hasPendingReaction) {
    return { allowed: false, reason: "Resolve the pending reaction first." };
  }
  if (input.activeUnitId) {
    return {
      allowed: false,
      reason: "Finish the current unit activation first.",
    };
  }
  if (
    input.hasMatchConfig &&
    !input.provingGround &&
    input.phase === "activation" &&
    input.activeSide &&
    input.unitSide !== input.activeSide
  ) {
    return {
      allowed: false,
      reason: `Wrong side: awaiting ${input.activeSide}.`,
    };
  }
  return { allowed: true, reason: null };
}

export function shouldSuppressDuplicateActivationBarTaedium(input: {
  unitId: string;
  combatTargetingAttackerId: string | null;
  combatPanelShowingTaedium: boolean;
}): boolean {
  return Boolean(
    input.combatPanelShowingTaedium &&
      input.combatTargetingAttackerId === input.unitId
  );
}

/**
 * Conditional `✦ Spell` visibility: render `✦ Spell` ONLY when the acting unit actually
 * possesses `>= 1` Goetic Power / spell ability (`0` disabled `✦ Spell` clutter on non-casters).
 */
export function resolveStagedMoveActionWord(
  stagedMove: Pick<
    NonNullable<ReturnType<EngineStore["getStagedMove"]>>,
    "dragMode" | "modeLabel" | "startedEngaged"
  >
): "Dash" | "Charge" | "Retreat" | "Move" {
  if (stagedMove.dragMode === "dash") return "Dash";
  if (stagedMove.dragMode === "charge") return "Charge";
  if (
    stagedMove.dragMode === "retreat" ||
    (stagedMove.startedEngaged &&
      stagedMove.dragMode === "idle" &&
      stagedMove.modeLabel === "Retreat")
  ) {
    return "Retreat";
  }
  return "Move";
}

/**
 * `Custom Spell...` and ad-hoc 0-spell unit spellcasting are ONLY offered in Blank Sandbox
 * (`matchConfig == null`) or when `⚖ Referee` (`refereeOverride === true`) is enabled.
 */
export function canUseCustomSpellOption(input: {
  hasMatchConfig: boolean;
  refereeOverride: boolean;
}): boolean {
  return !input.hasMatchConfig || input.refereeOverride;
}

export function shouldShowActivationSpellButton(
  econ: Pick<EvaluatedActivationEconomy, "knownSpells"> | null | undefined,
  opts?: { allowCustomSpell?: boolean }
): boolean {
  if (!econ) return false;
  if (econ.knownSpells.length > 0) return true;
  return Boolean(opts?.allowCustomSpell);
}

export interface SpecialActionsButtonState {
  visible: boolean;
  enabled: boolean;
  availableCount: number;
  totalCount: number;
  usedCount: number;
  tooltip: string;
  actions: UnitSpecialActionOption[];
}

/**
 * Evaluates sibling `★ Actions` button visibility, enabled status, and tooltip for `unitId`.
 */
export function evaluateSpecialActionsButtonState(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): SpecialActionsButtonState {
  const actions = extractUnitSpecialActions(state, ruleset, unitId);
  const totalCount = actions.length;
  const availableCount = actions.filter((a) => a.enabled).length;
  const usedCount = actions.filter((a) => a.usedThisActivation).length;
  if (totalCount === 0) {
    return {
      visible: false,
      enabled: false,
      availableCount: 0,
      totalCount: 0,
      usedCount: 0,
      tooltip: "",
      actions,
    };
  }
  const enabled = availableCount > 0;
  const tooltip = enabled
    ? `Special ACTIONs (${availableCount}/${totalCount} ready): ${actions
        .filter((a) => a.enabled)
        .map((a) => a.shortLabel)
        .join(", ")}`
    : actions
        .map((a) => `${a.shortLabel}: ${a.lockReason ?? "Unavailable"}`)
        .join(" • ");
  return {
    visible: true,
    enabled,
    availableCount,
    totalCount,
    usedCount,
    tooltip,
    actions,
  };
}

export interface StartingDownStandUpBlockInfo {
  blocked: boolean;
  bearerCode: string | null;
  badgeText: string | null;
  reason: string | null;
}

/**
 * Evaluates whether a `Down` unit beginning its Activation is pinned from standing up
 * (e.g. opposing `Standard of Mammon` `Kneel Before Me` within `≤1"`).
 */
export function evaluateStartingDownStandUpBlock(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): StartingDownStandUpBlockInfo {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = state.units[unitId];
  if (!profile || !uState) {
    return {
      blocked: false,
      bearerCode: null,
      badgeText: null,
      reason: null,
    };
  }
  const mammonBearer = findOpposingStandardOfMammonBearer(
    state,
    ruleset,
    profile,
    uState
  );
  if (mammonBearer) {
    return {
      blocked: true,
      bearerCode: mammonBearer.code,
      badgeText: '⛔ Pinned Down — Kneel Before Me (Standard of Mammon ≤1")',
      reason: `Cannot stand up while within 1" of [${mammonBearer.code}] carrying the Standard of Mammon (Kneel Before Me).`,
    };
  }
  return {
    blocked: false,
    bearerCode: null,
    badgeText: null,
    reason: null,
  };
}

export const CHARGE_AFTER_MOVE_UNDO_HINT =
  "Move slot used — press Ctrl+Z to undo Move, then roll Dash / Charge";

export const REFEREE_OVERRIDE_TOOLTIP =
  "Tabletop hand-of-God (Ctrl+Z safe): Unlock action lockouts, unactivated drags, and movement caps";

export interface ActivationBarCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onPanToUnit: (unitId: string) => void;
  isClimbPromptOpen: () => boolean;
  isCombatPanelShowingTaedium?: (unitId: string) => boolean;
  isSpecialActionsOpen?: (unitId: string) => boolean;
  mountEl?: HTMLElement;
  aiPreviewCache?: MemoizedAiPreviewCache;
  onConfirmBotAction?: () => void;
  onAutoDeployBot?: () => void;
  onAutoDeployRemaining?: () => void;
  onConfirmStagedMove?: () => boolean;
  onCancelStagedMove?: () => boolean;
  onApplyReactionPacket?: (packet: MatchActionPacket) => void;
  onOpenCombatPanel?: (
    unitId: string,
    opts?: {
      preferredMode?: CombatActionMode;
      actionKey?: string;
      freeStrikeOnly?: boolean;
      ignoreActivationLocks?: boolean;
      sinDeductions?: { unitId: string; amount: number }[];
    }
  ) => void;
  onOpenSpecialActions?: (unitId: string) => void;
  onOpenDangerousTerrainPrompt?: (
    unitId: string,
    hazard: {
      terrainId: string;
      terrainLabel: string;
      hasFire: boolean;
      hasGas: boolean;
      hasShrapnel: boolean;
    }
  ) => void;
  onLeftHandPathResolved?: () => void;
  /** Optional gameplay dispatch lock check (returns locked while Sparring Bot owns the turn or a Bot beat timer is in flight and Referee Override is OFF). */
  isHumanDispatchLocked?: () => { locked: boolean; reason?: string | null };
  /** Called immediately before an unlocked human action dispatches so in-flight canvas unit motions snap cleanly. */
  onBeforeHumanAction?: () => void;
  canReplayLastBot?: () => boolean;
  isReplayActive?: () => boolean;
  onReplayLastBot?: () => void;
  onStopReplay?: () => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
}

type OpenSubPopover =
  | null
  | "charge"
  | "dash"
  | "shoot"
  | "spell"
  | "defer"
  | "end_searing";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatStatDice(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return val > 0 ? `+${val}D` : `${val}D`;
}

export class ActivationBar {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: ActivationBarCallbacks;
  private rootEl: HTMLDivElement;

  private lastSelectedUnitId: string | null = null;
  private stagedFireteamPartnerId = "";
  private partnerHighlightActive = false;
  private openPopover: OpenSubPopover = null;
  private subPopoverDragState = createDraggablePersistedState();
  private subPopoverDragCtrl: DraggableController | null = null;

  // Charge popover transient state
  private selectedChargeTargetIds = new Set<string>();
  private chargeShowManualDice = false;
  private chargeManualDieText = "";
  private chargeUseSilver = false;

  // Dash popover transient state
  private dashDiceMod = 0;
  private dashUseHolyDiesel = false;
  private dashUseBlackHeart = false;
  private dashUseBlackSerenade = false;
  private dashUseBestialCloak = false;
  private dashBlessSpent = 0;
  private dashBloodSpent = 0;
  private dashInfectionSpent = 0;
  private dashLastRoll: RollLogEntry | null = null;
  private dashAcediaSinAlloc: Record<string, number> = {};

  // Cast Spell popover transient state
  private selectedSpellId = "up_goetic_burninginferno";
  private customSpellName = "";
  private spellSinCost = 1;
  private spellSinAlloc: Record<string, number> = {};
  private spellSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  // Wired Goetic Spell drawer state (M8B.5)
  private spellTargetUnitId = "";
  private spellSlavemasterCommand: "move" | "shoot" | "fight" | "sacrifice" = "shoot";
  private spellSlavemasterTargetId = "";
  private spellSlavemasterMoveTo: { x: number; y: number; z: number } | null = null;
  private spellExquisiteUseVetiti = true;
  private spellTransferCounts: Record<
    string,
    Record<"blood" | "blessing" | "sin" | "infection", number>
  > = {};
  private spellTransferSeedKey = "";
  private spellGluttonyEquipmentId = "";
  private spellPortalStage: "warlock" | "abduct" = "warlock";
  private spellPortalDestPos: { x: number; y: number; z: number } | null = null;
  private spellPortalAbductUnitId = "";
  private spellPortalAbductDestPos: { x: number; y: number; z: number } | null = null;
  private spellPortalAbductDropInches = 0;

  // Defer popover transient state
  private deferSpendSin = false;
  private deferSinAlloc: Record<string, number> = {};

  // Shadow-Walker Retreat transient state
  private shadowWalkerSinAlloc: Record<string, number> = {};

  // Left-Hand Path (Hunter 24" teleport) transient state
  private lhpActionKind: "move" | "dash" = "move";
  private lhpSinAlloc: Record<string, number> = {};
  private lhpSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  private lhpTourPreviewPoint: Point2D | null = null;

  // Pending reaction Sin donor chip state
  private lastReactionIdForSin: string | null = null;
  private reactionSinAlloc: Record<string, number> = {};
  private reactionSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  private reactionSerpentTier: 2 | 4 | 6 = 2;

  // End Activation Searing Flames transient state
  private searingCheckedEnemyIds = new Set<string>();

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: ActivationBarCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "activation-bar";
    this.rootEl.className = "activation-bar-wrap hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Unit Activation Action Bar");
    (callbacks.mountEl ?? this.container).appendChild(this.rootEl);

    this.rootEl.addEventListener(
      "click",
      (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const btn = target.closest<HTMLButtonElement>("button");
        if (!btn) return;
        if (
          btn.id === "bot-confirm-action" ||
          btn.id === "bot-autodeploy-btn" ||
          btn.id === "bot-focus-unit" ||
          btn.id === "bot-take-control" ||
          btn.id === "bot-last-action-dismiss" ||
          btn.id === "bot-last-action-replay" ||
          btn.id === "act-btn-override" ||
          btn.id === "act-idle-override" ||
          btn.id === "act-btn-referee-reset" ||
          btn.hasAttribute("data-bot-last-unit") ||
          btn.hasAttribute("data-rx-choice-idx")
        ) {
          return;
        }
        const lock = this.checkHumanDispatchLock();
        if (lock.locked) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          return;
        }
        this.callbacks.onBeforeHumanAction?.();
      },
      true
    );

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    this.render();
    this.store.subscribe(() => this.render());
  }

  isVisible(): boolean {
    return !this.rootEl.classList.contains("hidden");
  }

  refresh(): void {
    this.render();
  }

  hasOpenPopover(): boolean {
    return this.openPopover !== null;
  }

  /**
   * Triggers the open `Roll Charge` primary CTA when the Charge popover is active
   * and a legal Charge target is selected.
   */
  triggerOpenChargeRoll(): boolean {
    if (this.openPopover !== "charge") return false;
    const btn = this.rootEl.querySelector<HTMLButtonElement>("#act-charge-roll");
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  }

  closeSubPopover(): boolean {
    if (!this.openPopover) return false;
    this.openPopover = null;
    this.subPopoverDragState = createDraggablePersistedState();
    this.store.clearCanvasPickMode();
    this.render();
    this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();
    return true;
  }

  /**
   * Invoked when the user clicks an opposing unit on the canvas during `charge_target` pick mode.
   */
  handleBoardPickedChargeTarget(chargerId: string, targetId: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    if (!act || act.unitId !== chargerId) return;
    const cands = evaluateChargeTargetCandidates(state, ruleset, chargerId);
    const picked = cands.find((c) => c.targetId === targetId);
    if (!act.refereeOverride && picked && !picked.eligible) {
      this.callbacks.onToast(
        picked.ineligibleReason ?? `[${picked.code}] is not a legal Charge target.`,
        "error"
      );
      return;
    }
    this.selectedChargeTargetIds.clear();
    this.selectedChargeTargetIds.add(targetId);
    this.openPopover = "charge";
    this.render();
  }

  private clearPartnerHighlightIfOwned(): void {
    if (!this.partnerHighlightActive) return;
    this.partnerHighlightActive = false;
    this.callbacks.onHoverPartnerUnit?.(null);
  }

  private bindPartnerHoverElements(): void {
    if (typeof this.rootEl.querySelectorAll !== "function") return;
    this.rootEl
      .querySelectorAll<HTMLElement>("[data-ft-partner-id]")
      .forEach((el) => {
        const partnerId = el.dataset.ftPartnerId ?? null;
        const anchorId = el.dataset.ftAnchorId ?? null;
        if (!partnerId) return;
        const enter = (): void => {
          this.partnerHighlightActive = true;
          this.callbacks.onHoverPartnerUnit?.(partnerId, anchorId);
        };
        const leave = (): void => {
          this.clearPartnerHighlightIfOwned();
        };
        el.addEventListener("pointerenter", enter);
        el.addEventListener("pointerleave", leave);
        el.addEventListener("focus", enter);
        el.addEventListener("blur", leave);
      });
  }

  private resetSpellSpecificState(): void {
    this.spellTargetUnitId = "";
    this.spellSlavemasterCommand = "shoot";
    this.spellSlavemasterTargetId = "";
    this.spellSlavemasterMoveTo = null;
    this.spellExquisiteUseVetiti = true;
    this.spellTransferCounts = {};
    this.spellTransferSeedKey = "";
    this.spellGluttonyEquipmentId = "";
    this.spellPortalStage = "warlock";
    this.spellPortalDestPos = null;
    this.spellPortalAbductUnitId = "";
    this.spellPortalAbductDestPos = null;
    this.spellPortalAbductDropInches = 0;
  }

  private resetTransientForUnit(unitId: string | null): void {
    this.lastSelectedUnitId = unitId;
    this.stagedFireteamPartnerId = "";
    if (unitId) {
      const st = this.store.getState();
      const rs = this.store.getRuleset();
      const u = st.units[unitId];
      const prof = this.store.findUnitProfile(unitId);
      if (u && prof && !u.flags.includes("activated") && !st.activeActivation) {
        const linkedPartnerId = u.fireteamPartnerId ?? prof.fireteamPartnerId ?? null;
        if (linkedPartnerId) {
          const elig = listEligibleJointActivationPartners(st, rs, unitId);
          if (elig.some((c) => c.partnerId === linkedPartnerId)) {
            this.stagedFireteamPartnerId = linkedPartnerId;
          }
        }
      }
    }
    this.openPopover = null;
    this.subPopoverDragState = createDraggablePersistedState();
    this.selectedChargeTargetIds.clear();
    this.chargeShowManualDice = false;
    this.chargeManualDieText = "";
    this.dashLastRoll = null;
    this.dashBlessSpent = 0;
    this.dashBloodSpent = 0;
    this.dashAcediaSinAlloc = {};
    this.spellSinAlloc = {};
    this.spellSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.resetSpellSpecificState();
    this.deferSinAlloc = {};
    this.shadowWalkerSinAlloc = {};
    this.lhpSinAlloc = {};
    this.lhpSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.lhpActionKind = "move";
    this.customSpellName = "";
  }

  /**
   * Programmatically opens the Charge popover with `targetId` pre-selected (used by
   * `BenchTourController` for `declare_charge` tour steps).
   */
  armChargeForTourStep(
    unitId: string,
    targetId: string,
    manualBonusDice?: number[]
  ): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    if (state.activeActivation?.unitId !== unitId) return false;
    const cands = evaluateChargeTargetCandidates(state, ruleset, unitId);
    const matched = cands.find((c) => c.targetId === targetId && c.eligible);
    if (!matched) return false;
    this.selectedChargeTargetIds = new Set([targetId]);
    if (manualBonusDice && manualBonusDice.length > 0) {
      this.chargeShowManualDice = true;
      this.chargeManualDieText = manualBonusDice.join(",");
    } else {
      this.chargeShowManualDice = false;
      this.chargeManualDieText = "";
    }
    this.openPopover = "charge";
    this.render();
    return true;
  }

  /**
   * Programmatically opens the `✦ Spell` drawer pre-selected to `spellId`.
   */
  openSpellPopoverForSpell(unitId: string, spellId?: string): boolean {
    const state = this.store.getState();
    if (state.activeActivation?.unitId !== unitId) return false;
    this.openSpellPopover(unitId, spellId);
    return this.openPopover === "spell";
  }

  /**
   * Programmatically arms `Left-Hand Path` canvas pick mode with an optional preview destination
   * (used by the Proving Ground guided tour so the landing circle is immediately visible).
   */
  armLeftHandPathForUnit(unitId: string, previewPoint?: Point2D | null): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);
    if (!profile) return false;
    const avail = evaluateLeftHandPathAvailability(state, ruleset, unitId);
    if (!avail.canCastNow) return false;
    this.openPopover = null;
    this.lhpActionKind = avail.defaultActionKind ?? "move";
    const donors = getEligibleSinDonors(state, ruleset, profile.side, unitId);
    const lhpSeed = seedFrontlineSinQueue(donors, LEFT_HAND_PATH_SIN_COST);
    this.lhpSinAlloc = lhpSeed.allocation;
    this.lhpSinQueue = {
      donorOrder: lhpSeed.donorOrder,
      autoFilledCount: lhpSeed.autoFilledCount,
    };
    this.lhpTourPreviewPoint = previewPoint
      ? { x: previewPoint.x, y: previewPoint.y }
      : null;
    this.store.dismissUnpinnedLoS();
    this.store.setCanvasPickMode({
      kind: "redeploy_point",
      unitId,
      maxRangeInches: LEFT_HAND_PATH_RANGE_INCHES,
      label: "Left-Hand Path",
    });
    return true;
  }

  private listSlavemasterYokeFiends(
    state: MatchState,
    ruleset: RulesetConstants,
    casterId: string
  ): Array<{ unitId: string; code: string; name: string; gap3D: number; move: number }> {
    const caster = this.store.findUnitProfile(casterId);
    const cu = state.units[casterId];
    if (!caster || !cu || isUnitNonBlocking(cu, ruleset.statusFlags)) return [];
    const out: Array<{ unitId: string; code: string; name: string; gap3D: number; move: number }> = [];
    for (const p of state.rosters[caster.side].profiles) {
      if (p.id === casterId) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const baseArch = resolveBaseArchetypeModelId(ruleset.catalog, p);
      if (baseArch !== "md_yokefiend" && !/yokefiend/i.test(p.modelId ?? "")) continue;
      const g2 = measureBaseEdgeGap2D(
        { center: { x: cu.x, y: cu.y }, rot: cu.rot, base: caster.base },
        { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }
      ).gap2D;
      const gap3D = roundCoord(measureBaseEdgeGap3D(g2, cu.z, u.z));
      if (gap3D <= 18.0 + 1e-4) {
        out.push({ unitId: p.id, code: p.code, name: p.name, gap3D, move: p.move });
      }
    }
    return out.sort((a, b) => a.gap3D - b.gap3D || a.unitId.localeCompare(b.unitId));
  }

  private listSlavemasterCombatTargets(
    state: MatchState,
    ruleset: RulesetConstants,
    yokeFiendId: string,
    mode: "shoot" | "fight"
  ): Array<{ unitId: string; code: string; name: string; weaponLabel: string }> {
    const yf = this.store.findUnitProfile(yokeFiendId);
    const yfU = state.units[yokeFiendId];
    if (!yf || !yfU || isUnitNonBlocking(yfU, ruleset.statusFlags)) return [];
    const opt = extractUnitCombatActions(state, ruleset, yokeFiendId, {
      ignoreActivationLocks: true,
    }).find((a) => a.actionMode === mode && a.enabled);
    if (!opt) return [];
    const oppSide: Side = yf.side === "south" ? "north" : "south";
    const out: Array<{ unitId: string; code: string; name: string; weaponLabel: string }> = [];
    for (const ep of state.rosters[oppSide].profiles) {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const prev = buildCombatPreviewContext({
        state,
        ruleset,
        attackerId: yokeFiendId,
        action: opt,
        targetUnitId: ep.id,
        toggles: { isOutOfActivationCommand: true },
      });
      if (prev?.legality.legal) {
        out.push({
          unitId: ep.id,
          code: ep.code,
          name: ep.name,
          weaponLabel: opt.shortLabel,
        });
      }
    }
    return out;
  }

  private listExquisitePainTargets(
    state: MatchState,
    ruleset: RulesetConstants,
    casterId: string
  ): Array<{ unitId: string; code: string; name: string; side: Side; isSelf: boolean; isFriendly: boolean }> {
    const caster = this.store.findUnitProfile(casterId);
    const cu = state.units[casterId];
    if (!caster || !cu || isUnitNonBlocking(cu, ruleset.statusFlags)) return [];
    const occluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
    const out: Array<{ unitId: string; code: string; name: string; side: Side; isSelf: boolean; isFriendly: boolean }> = [];
    for (const s of ["south", "north"] as const) {
      for (const p of state.rosters[s].profiles) {
        const u = state.units[p.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        if (p.id !== casterId) {
          const los = computeLoS25D({
            observerProfile: caster,
            observerState: cu,
            targetProfile: p,
            targetState: u,
            terrain: state.terrain,
            statusFlags: ruleset.statusFlags,
            infiniteHeightTags: ruleset.los?.infiniteHeightTags,
            unitOccluders: occluders,
          });
          if (los.status === "BLOCKED") continue;
        }
        out.push({
          unitId: p.id,
          code: p.code,
          name: p.name,
          side: p.side,
          isSelf: p.id === casterId,
          isFriendly: p.side === caster.side,
        });
      }
    }
    return out.sort((a, b) => {
      const rank = (x: typeof a) => (x.isFriendly ? (x.isSelf ? 2 : 1) : 0);
      return rank(a) - rank(b) || a.code.localeCompare(b.code);
    });
  }

  private findHitUnitNearPoint(
    state: MatchState,
    worldPoint: Point2D,
    allowedIds: readonly string[]
  ): string | null {
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const uid of allowedIds) {
      const u = state.units[uid];
      const p = this.store.findUnitProfile(uid);
      if (!u || !p) continue;
      const rad = Math.max(
        getBaseRadiiInches(p.base).rx,
        getBaseRadiiInches(p.base).ry
      );
      const d = Math.hypot(worldPoint.x - u.x, worldPoint.y - u.y);
      if (d <= rad + 0.55 && d < bestDist) {
        bestDist = d;
        bestId = uid;
      }
    }
    return bestId;
  }

  private syncSpellCanvasPickMode(unitId: string, rawSpellId: string): void {
    const ruleset = this.store.getRuleset();
    const canon =
      rawSpellId === "__custom__"
        ? "__custom__"
        : resolveCanonicalSpellId(rawSpellId, ruleset.catalog) ?? rawSpellId;
    const curPick = this.store.getCanvasPickMode();
    const isSpellPick =
      curPick?.kind === "redeploy_point" &&
      curPick.label !== "Left-Hand Path";

    if (canon === "up_goeticportal") {
      this.store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId,
        maxRangeInches: GOETIC_PORTAL_RANGE_INCHES,
        label: "Goetic Portal",
      });
      return;
    }
    if (canon === "up_covetedposition") {
      this.store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId,
        maxRangeInches: 12,
        label: "Coveted Position",
      });
      return;
    }
    if (canon === "up_exquisitepain") {
      this.store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId,
        maxRangeInches: 99,
        label: "Exquisite Pain",
      });
      return;
    }
    if (canon === "up_whatisyoursismine") {
      this.store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId,
        maxRangeInches: 99,
        label: "What is Yours is Mine",
      });
      return;
    }
    if (canon === "up_slavemaster") {
      this.store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId,
        maxRangeInches: 18,
        label:
          this.spellSlavemasterCommand === "move"
            ? "Slavemaster Move"
            : "Slavemaster",
      });
      return;
    }
    if (isSpellPick) {
      this.store.clearCanvasPickMode();
    }
  }

  /**
   * Builds the generic `RedeployOverlaySpec` when `Left-Hand Path` or a board-staged
   * Goetic Spell (`Goetic Portal`, `Coveted Position`, `Exquisite Pain`, `What is Yours is Mine`,
   * `Slavemaster`) placement mode is armed.
   */
  buildLeftHandPathOverlay(cursorWorld: Point2D | null): RedeployOverlaySpec | null {
    const pick = this.store.getCanvasPickMode();
    if (!pick || pick.kind !== "redeploy_point") {
      this.lhpTourPreviewPoint = null;
      return null;
    }
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    if (!act || act.unitId !== pick.unitId) return null;

    const u = state.units[pick.unitId];
    if (!u) return null;

    if (pick.label === "Goetic Portal") {
      return buildGoeticPortalOverlaySpec({
        state,
        ruleset,
        warlockId: pick.unitId,
        stage:
          this.spellPortalStage === "abduct" &&
          this.spellPortalDestPos &&
          this.spellPortalAbductUnitId
            ? "abduct"
            : "warlock",
        warlockNewPos: this.spellPortalDestPos,
        abductUnitId: this.spellPortalAbductUnitId || null,
        cursorWorld:
          this.spellPortalStage === "abduct"
            ? cursorWorld ?? this.spellPortalAbductDestPos
            : cursorWorld ?? this.spellPortalDestPos ?? this.lhpTourPreviewPoint,
      });
    }
    if (pick.label === "Coveted Position") {
      return buildCovetedPositionOverlaySpec({
        state,
        ruleset,
        casterId: pick.unitId,
      });
    }
    if (pick.label === "Exquisite Pain") {
      const targets = this.listExquisitePainTargets(state, ruleset, pick.unitId);
      return {
        unitId: pick.unitId,
        originCenter: { x: u.x, y: u.y },
        originZ: u.z,
        rangeRadiusFromOriginCenterInches: 0,
        rangeLabel: "✦ Click any model in LoS (Exquisite Pain)",
        highlightTerrainIds: [],
        highlightUnitIds: targets.map((t) => t.unitId),
        ghost: null,
      };
    }
    if (pick.label === "What is Yours is Mine") {
      const targets = listWhatIsYoursIsMineTargets(state, ruleset, pick.unitId);
      return {
        unitId: pick.unitId,
        originCenter: { x: u.x, y: u.y },
        originZ: u.z,
        rangeRadiusFromOriginCenterInches: 0,
        rangeLabel: "✦ Click model in LoS (What is Yours is Mine)",
        highlightTerrainIds: [],
        highlightUnitIds: targets.map((t) => t.unitId),
        ghost: null,
      };
    }
    if (pick.label === "Slavemaster" || pick.label === "Slavemaster Move") {
      const yfs = this.listSlavemasterYokeFiends(state, ruleset, pick.unitId);
      const selectedYf =
        yfs.find((y) => y.unitId === this.spellTargetUnitId) ?? yfs[0] ?? null;
      if (pick.label === "Slavemaster Move" && selectedYf) {
        const yfU = state.units[selectedYf.unitId];
        const yfProf = this.store.findUnitProfile(selectedYf.unitId);
        if (yfU && yfProf) {
          const probe = cursorWorld ?? this.spellSlavemasterMoveTo;
          const dist = probe ? Math.hypot(probe.x - yfU.x, probe.y - yfU.y) : 0;
          const inMove = dist <= selectedYf.move + 1e-4;
          return {
            unitId: selectedYf.unitId,
            originCenter: { x: yfU.x, y: yfU.y },
            originZ: yfU.z,
            rangeRadiusFromOriginCenterInches: selectedYf.move,
            rangeLabel: `⛓ [${selectedYf.code}] Move ≤${selectedYf.move}"`,
            highlightTerrainIds: [],
            highlightUnitIds: [selectedYf.unitId],
            ghost: probe
              ? {
                  center: { x: roundCoord(probe.x), y: roundCoord(probe.y) },
                  z: yfU.z,
                  rot: yfU.rot,
                  base: yfProf.base,
                  side: yfProf.side,
                  code: yfProf.code,
                  valid: inMove,
                  badgeText: inMove
                    ? `✓ [${yfProf.code}] Move ${dist.toFixed(1)}"`
                    : `⛔ Exceeds ${selectedYf.move}" Move`,
                }
              : null,
          };
        }
      }
      const casterProf = this.store.findUnitProfile(pick.unitId);
      const cRad = casterProf
        ? Math.max(
            getBaseRadiiInches(casterProf.base).rx,
            getBaseRadiiInches(casterProf.base).ry
          )
        : 0.6;
      return {
        unitId: pick.unitId,
        originCenter: { x: u.x, y: u.y },
        originZ: u.z,
        rangeRadiusFromOriginCenterInches: roundCoord(18.0 + cRad),
        rangeLabel: '⛓ Slavemaster ≤18" Yoke Fiend',
        highlightTerrainIds: [],
        highlightUnitIds: yfs.map((y) => y.unitId),
        ghost: null,
      };
    }

    const staged = this.store.getStagedMove();
    const stagedEval =
      staged && staged.unitId === pick.unitId
        ? evaluateStagedMoveGhost({
            store: this.store,
            staged,
            shiftBypass: false,
          })
        : null;
    const avail = evaluateLeftHandPathAvailability(state, ruleset, pick.unitId, {
      stagedMove: staged,
      stagedEval,
    });
    const useKind: "move" | "dash" =
      this.lhpActionKind === "dash" && avail.canUseDash
        ? "dash"
        : avail.canUseMove
        ? "move"
        : "dash";
    const originPos =
      (useKind === "dash" ? avail.dashOriginPos : avail.moveOriginPos) ?? {
        x: u.x,
        y: u.y,
        z: u.z,
      };

    return buildLeftHandPathOverlaySpec({
      state,
      ruleset,
      unitId: pick.unitId,
      originPos,
      cursorWorld: cursorWorld ?? this.lhpTourPreviewPoint,
    });
  }

  /**
   * Handles left-clicking a battlefield point while `Left-Hand Path` or a board-staged
   * Goetic Spell targeting mode is armed.
   */
  handleCanvasRedeployPick(unitId: string, worldPoint: Point2D): boolean {
    const pick = this.store.getCanvasPickMode();
    if (!pick || pick.kind !== "redeploy_point" || pick.unitId !== unitId) {
      return false;
    }
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);
    const u = state.units[unitId];
    const act = state.activeActivation;
    if (!profile || !u || !act || act.unitId !== unitId) {
      this.store.clearCanvasPickMode();
      return false;
    }

    // M8B.5: Wired Goetic Spell `<canvas>` picks
    if (pick.label === "Goetic Portal") {
      if (this.spellPortalStage === "warlock" || !this.spellPortalDestPos) {
        const check = validateGoeticPortalWarlockDestination({
          state,
          ruleset,
          warlockId: unitId,
          candidatePos: worldPoint,
        });
        if (!check.valid) {
          this.callbacks.onToast(
            `⛔ ${check.reason ?? "Illegal Goetic Portal destination."}`,
            "error"
          );
          return true;
        }
        this.spellPortalDestPos = { ...check.destPos };
        this.spellPortalAbductDestPos = null;
        this.spellPortalAbductDropInches = 0;
        const abductables = listGoeticPortalAbductableEnemies(
          state,
          ruleset,
          unitId
        );
        if (abductables.length > 0) {
          this.spellPortalStage = "abduct";
          if (
            !this.spellPortalAbductUnitId ||
            !abductables.some((a) => a.unitId === this.spellPortalAbductUnitId)
          ) {
            this.spellPortalAbductUnitId = abductables[0].unitId;
          }
        } else {
          this.spellPortalStage = "warlock";
          this.spellPortalAbductUnitId = "";
        }
        this.render();
        return true;
      }

      // Stage 2: abduct placement within 1.0" of Warlock's staged destination
      if (this.spellPortalAbductUnitId) {
        const check = validateGoeticPortalAbducteeDestination({
          state,
          ruleset,
          warlockId: unitId,
          warlockNewPos: this.spellPortalDestPos,
          abductUnitId: this.spellPortalAbductUnitId,
          candidatePos: worldPoint,
        });
        if (!check.valid) {
          this.callbacks.onToast(
            `⛔ ${check.reason ?? 'Illegal ≤1.0" abduction drop spot.'}`,
            "error"
          );
          return true;
        }
        this.spellPortalAbductDestPos = { ...check.placementPos };
        this.spellPortalAbductDropInches = check.dropInches;
        this.render();
        return true;
      }
      return true;
    }

    if (pick.label === "Coveted Position") {
      const targets = listCovetedPositionTargets(state, ruleset, unitId);
      const hitId = this.findHitUnitNearPoint(
        state,
        worldPoint,
        targets.map((t) => t.unitId)
      );
      if (!hitId) {
        this.callbacks.onToast(
          'Click a highlighted model (≤12" in LoS & >1" from other models) to swap.',
          "info"
        );
        return true;
      }
      this.spellTargetUnitId = hitId;
      this.render();
      return true;
    }

    if (pick.label === "Exquisite Pain") {
      const targets = this.listExquisitePainTargets(state, ruleset, unitId);
      const hitId = this.findHitUnitNearPoint(
        state,
        worldPoint,
        targets.map((t) => t.unitId)
      );
      if (!hitId) {
        this.callbacks.onToast(
          "Click any highlighted model in Line of Sight for Exquisite Pain.",
          "info"
        );
        return true;
      }
      this.spellTargetUnitId = hitId;
      this.render();
      return true;
    }

    if (pick.label === "What is Yours is Mine") {
      const targets = listWhatIsYoursIsMineTargets(state, ruleset, unitId);
      const hitId = this.findHitUnitNearPoint(
        state,
        worldPoint,
        targets.map((t) => t.unitId)
      );
      if (!hitId) {
        this.callbacks.onToast(
          "Click a highlighted model in LoS carrying Blood, Blessing, or Sin.",
          "info"
        );
        return true;
      }
      this.spellTargetUnitId = hitId;
      this.spellTransferSeedKey = "";
      this.render();
      return true;
    }

    if (pick.label === "Slavemaster" || pick.label === "Slavemaster Move") {
      const yfs = this.listSlavemasterYokeFiends(state, ruleset, unitId);
      const hitYf = this.findHitUnitNearPoint(
        state,
        worldPoint,
        yfs.map((y) => y.unitId)
      );
      if (pick.label === "Slavemaster Move" && this.spellTargetUnitId) {
        const yfU = state.units[this.spellTargetUnitId];
        if (yfU) {
          this.spellSlavemasterMoveTo = {
            x: roundCoord(worldPoint.x),
            y: roundCoord(worldPoint.y),
            z: yfU.z,
          };
          this.render();
          return true;
        }
      }
      if (hitYf) {
        this.spellTargetUnitId = hitYf;
        this.spellSlavemasterTargetId = "";
        this.spellSlavemasterMoveTo = null;
        this.render();
        return true;
      }
      return true;
    }

    const staged = this.store.getStagedMove();
    const stagedEval =
      staged && staged.unitId === unitId
        ? evaluateStagedMoveGhost({
            store: this.store,
            staged,
            shiftBypass: false,
          })
        : null;
    const avail = evaluateLeftHandPathAvailability(state, ruleset, unitId, {
      stagedMove: staged,
      stagedEval,
    });
    const actionKind: "move" | "dash" =
      this.lhpActionKind === "dash" && avail.canUseDash
        ? "dash"
        : avail.canUseMove
        ? "move"
        : "dash";
    if (
      (actionKind === "move" && !avail.canUseMove) ||
      (actionKind === "dash" && !avail.canUseDash)
    ) {
      this.callbacks.onToast(
        avail.blockedReason ?? "Left-Hand Path requires an active Move or Dash ACTION.",
        "error"
      );
      this.store.clearCanvasPickMode();
      this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();
    return true;
    }

    const donors = getEligibleSinDonors(state, ruleset, profile.side, unitId);
    const reconciled = reconcileSinDonorAllocation(
      donors,
      LEFT_HAND_PATH_SIN_COST,
      this.lhpSinAlloc
    );
    const deds = sinAllocationMapToDeductions(donors, reconciled);
    if (deds.reduce((s, d) => s + d.amount, 0) < LEFT_HAND_PATH_SIN_COST) {
      this.callbacks.onToast(
        `Requires ${LEFT_HAND_PATH_SIN_COST} Sin to cast Left-Hand Path.`,
        "error"
      );
      this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();
    return true;
    }

    const originPos =
      (actionKind === "dash" ? avail.dashOriginPos : avail.moveOriginPos) ?? {
        x: u.x,
        y: u.y,
        z: u.z,
      };
    const preSpent =
      actionKind === "dash"
        ? avail.preTeleportDashSpent
        : avail.preTeleportMoveSpent;

    const snapped = snapLeftHandPathCursor({
      state,
      ruleset,
      unitId,
      cursorWorld: worldPoint,
    });
    const check = validateLeftHandPathDestination({
      state,
      ruleset,
      unitId,
      candidatePos: snapped,
      originPos,
    });
    if (!check.valid) {
      this.callbacks.onToast(
        `⛔ ${check.reason ?? "Illegal Left-Hand Path destination."}`,
        "error"
      );
      this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();
    return true;
    }

    this.store.redeployActivatedUnit({
      unitId,
      x: check.destPos.x,
      y: check.destPos.y,
      z: check.destPos.z,
      rot: u.rot,
      spellId: LEFT_HAND_PATH_SPELL_ID,
      actionKind,
      preRedeploySpentInches: preSpent,
      deductions: deds.map((d) => ({
        unitId: d.unitId,
        markerId: "sin",
        amount: d.amount,
      })),
    });

    const actAfter = this.store.getState().activeActivation;
    const remAfter = actAfter
      ? actionKind === "dash"
        ? Math.max(0, actAfter.dashAllowanceInches - actAfter.dashUsedInches)
        : Math.max(0, actAfter.moveAllowanceInches - actAfter.moveUsedInches)
      : 0;
    this.callbacks.onToast(
      `🌀 [${profile.code}] Left-Hand Path (−${LEFT_HAND_PATH_SIN_COST} Sin, ${check.gap3DFromOrigin.toFixed(
        1
      )}" onto ${check.contactTerrainLabel ?? "terrain"}) — ${remAfter.toFixed(
        1
      )}" ${actionKind === "dash" ? "Dash" : "Move"} remaining (Ctrl+Z to undo).`,
      "success"
    );
    this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();
    return true;
  }

  private handleStartActivation(profile: UnitProfile): void {
    this.store.dismissUnpinnedLoS();
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const u = state.units[profile.id];
    if (!u) return;

    if (state.scenarioState && state.scenarioState.phase !== "activation") {
      this.callbacks.onToast(
        `Cannot start unit activations during the ${state.scenarioState.phase.replace("_", " ")} phase.`,
        "error"
      );
      return;
    }

    const startGuard = canStartActivationForSide({
      hasMatchConfig: Boolean(state.matchConfig),
      provingGround: Boolean(state.matchConfig?.provingGround),
      phase: state.scenarioState?.phase ?? null,
      activeSide: state.activeSide ?? null,
      unitSide: profile.side,
      activeUnitId: state.activeActivation?.unitId ?? null,
      hasPendingReaction: Boolean(state.pendingReaction || hasPendingInterrupt(state)),
    });
    if (!startGuard.allowed) {
      const msg =
        state.activeSide &&
        !state.matchConfig?.provingGround &&
        profile.side !== state.activeSide &&
        !state.activeActivation &&
        !state.pendingReaction
          ? `It is ${state.rosters[state.activeSide].name}'s turn to activate.`
          : startGuard.reason ?? "Cannot start activation right now.";
      this.callbacks.onToast(msg, "error");
      return;
    }

    const forcedLock = resolveValidForcedNextActivation(state, ruleset);
    if (
      forcedLock &&
      !this.store.getRefereeOverride() &&
      (forcedLock.unitId !== profile.id || forcedLock.side !== profile.side)
    ) {
      const lp = this.store.findUnitProfile(forcedLock.unitId);
      this.callbacks.onToast(
        `Turn order locked (${forcedLock.reason ?? "Forced Activation"}): must Activate [${lp?.code ?? forcedLock.unitId}] next.`,
        "error"
      );
      return;
    }

    const morpheanCheck = isUnitLockedByMorpheanMind(
      state,
      ruleset,
      profile.id
    );
    if (morpheanCheck.locked && !forcedLock) {
      this.callbacks.onToast(
        morpheanCheck.reason ?? "Locked by Morphean Mind.",
        "error"
      );
      return;
    }

    const partnerId = this.stagedFireteamPartnerId || null;
    if (partnerId) {
      const partnerLock = isUnitLockedByMorpheanMind(state, ruleset, partnerId);
      if (partnerLock.locked) {
        this.callbacks.onToast(
          partnerLock.reason ?? "Fireteam partner is locked by Morphean Mind.",
          "error"
        );
        return;
      }
    }

    const isStartingDown = u.flags.includes("down");
    const rosterFaction = state.rosters[profile.side].faction;
    const moveAllowance = computeStandardMoveAllowance(
      profile,
      false,
      isStartingDown,
      ruleset.catalog,
      state,
      ruleset
    );
    const dashAllowance = computeDashMoveAllowance(
      profile,
      ruleset,
      false,
      rosterFaction,
      isStartingDown,
      state
    );

    let partnerMoveAllowanceInches: number | undefined;
    let partnerDashAllowanceInches: number | undefined;
    let partnerIsStartingDown: boolean | undefined;
    if (partnerId) {
      const partnerProf = this.store.findUnitProfile(partnerId);
      const partnerUnit = state.units[partnerId];
      if (partnerProf && partnerUnit) {
        partnerIsStartingDown = partnerUnit.flags.includes("down");
        partnerMoveAllowanceInches = computeStandardMoveAllowance(
          partnerProf,
          false,
          partnerIsStartingDown,
          ruleset.catalog,
          state,
          ruleset
        );
        partnerDashAllowanceInches = computeDashMoveAllowance(
          partnerProf,
          ruleset,
          false,
          rosterFaction,
          partnerIsStartingDown,
          state
        );
      }
    }

    this.openPopover = null;
    this.selectedChargeTargetIds.clear();
    this.dashLastRoll = null;

    if (state.matchConfig && state.scenarioState?.phase === "activation") {
      const beforeSin = u.markers.sin ?? 0;
      const res = applyMatchAction(
        state,
        {
          type: "start_activation",
          side: profile.side,
          unitId: profile.id,
          ...(partnerId ? { fireteamPartnerId: partnerId } : {}),
        },
        ruleset
      );
      if (res.ok) {
        this.store.replaceMatchState(res.state);
        this.store.selectUnit(profile.id);
        const afterSin = res.state.units[profile.id]?.markers.sin ?? beforeSin;
        const sinDelta = afterSin - beforeSin;
        if (sinDelta > 0) {
          this.callbacks.onToast(
            `Activated [${profile.code}]: +${sinDelta} Sin auto-applied (Ctrl+Z to undo).`,
            "success"
          );
        }
        return;
      }
    }

    const sandboxStartHooks = evaluateStartOfActivationHooks(
      state,
      ruleset,
      profile.id
    ).filter((h) => !h.applied && h.kind === "apply_marker" && h.markerDelta);

    const matchedJointSpec = partnerId
      ? listEligibleJointActivationPartners(state, ruleset, profile.id).find(
          (e) => e.partnerId === partnerId
        ) ?? null
      : null;

    this.store.startUnitActivation({
      unitId: profile.id,
      fireteamPartnerId: partnerId,
      jointEndPolicy: matchedJointSpec?.endPolicy ?? "shared",
      jointNonRiskyRolls: Boolean(matchedJointSpec?.nonRiskyJointRolls),
      jointRuleLabel: matchedJointSpec?.ruleLabel,
      moveAllowanceInches: moveAllowance,
      dashAllowanceInches: dashAllowance,
      isStartingDown,
      partnerMoveAllowanceInches,
      partnerDashAllowanceInches,
      partnerIsStartingDown,
    });

    const mainSandstormKey = findOpposingBannerOfDesertWindBearer(
      state,
      ruleset,
      profile.id
    )
      ? "banner_desert_wind_sandstorm"
      : "banner_desert_wind_clear";
    const mainCherubLatch = Boolean(
      findOpposingWrathfulCherubFaceBearer(state, ruleset, profile.id)
    );
    const mainGuidanceLatch =
      isUnitInBlessedFlockWarband(state, ruleset.catalog, profile) &&
      unitIsLazaristCommunicant(profile, ruleset.catalog)
        ? unitIsUnguidedBlessedFlockCommunicantAtPosition(
            state,
            ruleset,
            profile.id
          )
          ? "guidance_risky"
          : "guidance_guided"
        : null;
    this.store.applyMatchStateMutation(
      (draft) => {
        const act = draft.activeActivation;
        if (act && act.unitId === profile.id && !act.appliedTriggers.includes(mainSandstormKey)) {
          act.appliedTriggers.push(mainSandstormKey);
        }
        if (act && act.unitId === profile.id && mainCherubLatch && !act.appliedTriggers.includes("cherub_must_retreat")) {
          act.appliedTriggers.push("cherub_must_retreat");
        }
        if (act && act.unitId === profile.id && mainGuidanceLatch && !act.appliedTriggers.includes(mainGuidanceLatch)) {
          act.appliedTriggers.push(mainGuidanceLatch);
        }
        for (const h of sandboxStartHooks) {
          if (!h.markerDelta) continue;
          const tu = draft.units[h.markerDelta.unitId];
          if (!tu) continue;
          const mDef = ruleset.markerTypes.find(
            (m) => m.id === h.markerDelta!.markerId
          );
          const maxVal = mDef?.max ?? 6;
          const cur = tu.markers[h.markerDelta.markerId] ?? 0;
          const nextVal = Math.max(
            0,
            Math.min(maxVal, cur + h.markerDelta.delta)
          );
          tu.markers[h.markerDelta.markerId] = nextVal;
          if (h.markerDelta.alsoBlessing) {
            const bDef = ruleset.markerTypes.find((m) => m.id === "blessing");
            const bMax = bDef?.max ?? 6;
            tu.markers.blessing = Math.max(
              0,
              Math.min(bMax, (tu.markers.blessing ?? 0) + h.markerDelta.alsoBlessing)
            );
          }
          if (act && act.unitId === profile.id) {
            if (!act.appliedTriggers.includes(h.key)) {
              act.appliedTriggers.push(h.key);
            }
            if (
              h.key === "infection_tick" &&
              !act.appliedTriggers.some((t) =>
                t.startsWith("infection_tick_transition:")
              )
            ) {
              act.appliedTriggers.push(
                `infection_tick_transition:${cur}->${nextVal}`
              );
            }
          }
        }
      },
      { commit: false }
    );
  }

  private openDashPopover(unitId: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);
    const act = state.activeActivation;
    const mods = computeDashRollModifiers(state, ruleset, unitId);
    const dieselAlreadyArmed = Boolean(
      profile &&
        unitHasHolyDieselEngine(profile, ruleset.catalog) &&
        act?.unitId === unitId &&
        act.appliedTriggers.includes("holy_diesel_dash_armed")
    );
    this.dashUseHolyDiesel = dieselAlreadyArmed;
    // Store base Dash modifier WITHOUT Holy Diesel (+2D) so toggling inline never double-dips
    this.dashDiceMod = clampInt(
      mods.diceMod - (dieselAlreadyArmed ? 2 : 0),
      MIN_DICE_MOD,
      MAX_DICE_MOD
    );
    this.dashBlessSpent = 0;
    this.dashBloodSpent = 0;
    this.dashInfectionSpent = 0;
    this.dashLastRoll = null;
    if (profile) {
      const donors = getEligibleSinDonors(state, ruleset, profile.side, unitId);
      this.dashAcediaSinAlloc = reconcileSinDonorAllocation(donors, 1);
    }
    this.openPopover = "dash";
    this.render();
  }

  private openChargePopover(unitId: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    this.chargeShowManualDice = false;
    this.chargeManualDieText = "";
    const candidates = evaluateChargeTargetCandidates(state, ruleset, unitId);
    const existingDeclared =
      act?.declaredChargeTargetId ?? act?.chargeTargetIds?.[0] ?? null;
    const validExisting =
      existingDeclared &&
      candidates.some(
        (c) =>
          c.targetId === existingDeclared && (c.eligible || act?.refereeOverride)
      )
        ? existingDeclared
        : null;
    const firstLegal =
      candidates.find((c) => c.eligible) ??
      (act?.refereeOverride ? candidates[0] : undefined);
    this.selectedChargeTargetIds = new Set(
      validExisting ? [validExisting] : firstLegal ? [firstLegal.targetId] : []
    );
    this.openPopover = "charge";
    this.render();
  }

  private openSpellPopover(unitId: string, preferredSpellId?: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);
    const econ = evaluateActivationEconomy(state, ruleset, unitId);
    const allowCustomSpell = canUseCustomSpellOption({
      hasMatchConfig: Boolean(state.matchConfig),
      refereeOverride: Boolean(
        this.store.getRefereeOverride() || state.activeActivation?.refereeOverride
      ),
    });
    this.resetSpellSpecificState();
    if (econ && econ.knownSpells.length > 0) {
      const prefCanon = preferredSpellId
        ? resolveCanonicalSpellId(preferredSpellId, ruleset.catalog) ??
          preferredSpellId
        : null;
      const prefMatch = prefCanon
        ? econ.knownSpells.find(
            (s) =>
              s.id === prefCanon ||
              resolveCanonicalSpellId(s.id, ruleset.catalog) === prefCanon
          )
        : undefined;
      const firstUnlocked =
        prefMatch ??
        econ.knownSpells.find((s) => !s.locked) ??
        econ.knownSpells[0];
      this.selectedSpellId = firstUnlocked.id;
      this.spellSinCost = firstUnlocked.costHint;
    } else if (allowCustomSpell) {
      this.selectedSpellId = "__custom__";
      this.spellSinCost = 1;
    } else {
      this.callbacks.onToast("This unit has no equipped spells.", "error");
      return;
    }
    if (profile) {
      const donors = getEligibleSinDonors(state, ruleset, profile.side, unitId);
      const effCost =
        this.selectedSpellId === "__custom__"
          ? this.spellSinCost
          : resolveEffectiveGoeticSpellCost({
              state,
              casterId: unitId,
              spellId: this.selectedSpellId,
              requestedTier: this.spellSinCost,
              catalog: ruleset.catalog,
            }).effectiveCost;
      const seeded = seedFrontlineSinQueue(donors, effCost);
      this.spellSinAlloc = seeded.allocation;
      this.spellSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
    }
    this.openPopover = "spell";
    this.syncSpellCanvasPickMode(unitId, this.selectedSpellId);
    this.render();
  }

  private openDeferPopover(unitId: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);
    if (profile) {
      const donors = getEligibleSinDonors(state, ruleset, profile.side, unitId);
      const totalSin = donors.reduce((s, d) => s + d.sinCount, 0);
      this.deferSinAlloc = reconcileSinDonorAllocation(donors, 2);
      this.deferSpendSin = totalSin >= 2;
    }
    this.openPopover = "defer";
    this.render();
  }

  private handleRequestEndActivation(unitId: string): void {
    this.store.dismissUnpinnedLoS();
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);

    if (profile && state.matchConfig && state.scenarioState?.phase === "activation") {
      const res = applyMatchAction(
        state,
        { type: "end_activation", side: profile.side, unitId },
        ruleset
      );
      if (res.ok) {
        this.openPopover = null;
        this.store.replaceMatchState(res.state);
        const groups = evaluateEndOfActivationCourtTicks(state, ruleset, unitId);
        const bloodHits = groups.reduce(
          (sum, g) => sum + g.targets.filter((t) => !t.negatesFire).length,
          0
        );
        const prevTopCombatId = state.combatLog?.[0]?.id ?? null;
        const newTopCombat = res.state.combatLog?.[0] ?? null;
        const volatileLog =
          newTopCombat &&
          newTopCombat.id !== prevTopCombatId &&
          newTopCombat.id.startsWith("cbt_volatile_")
            ? newTopCombat
            : null;
        if (volatileLog) {
          const tgt = volatileLog.targets[0];
          const diceFace =
            tgt?.injuryDice && tgt.injuryDice.length > 0
              ? ` (${formatDiceRollBreakdown({
                  allDice: tgt.injuryDice,
                  poolDesc: tgt.injuryPoolDesc,
                  total: tgt.injuryTotal,
                  mode: "injury",
                })})`
              : "";
          this.callbacks.onToast(
            `🧪 Volatile Reaction on [${profile.code}] → ${
              tgt?.outcomeLabel ?? "No Effect"
            }${diceFace} (Ctrl+Z to undo).`,
            tgt?.outcome === "OUT_OF_ACTION" || tgt?.outcome === "DOWN"
              ? "error"
              : "info"
          );
          return;
        }
        this.callbacks.onToast(
          bloodHits > 0
            ? `Ended [${profile.code}] activation & auto-applied ${bloodHits} Blood Marker(s) (Ctrl+Z to undo).`
            : `Ended activation for [${profile.code}] (Ctrl+Z to undo).`,
          bloodHits > 0 ? "success" : "info"
        );
        return;
      }
    }

    const groups = evaluateEndOfActivationCourtTicks(state, ruleset, unitId);
    const enemyBloodUnitIds: string[] = [];
    for (const g of groups) {
      for (const t of g.targets) {
        if (!t.negatesFire) enemyBloodUnitIds.push(t.unitId);
      }
    }

    this.openPopover = null;
    this.store.endUnitActivation({
      unitId,
      ...(enemyBloodUnitIds.length > 0 ? { enemyBloodUnitIds } : {}),
    });
    this.callbacks.onToast(
      enemyBloodUnitIds.length > 0
        ? `Ended [${profile?.code ?? unitId}] activation & auto-applied ${enemyBloodUnitIds.length} Blood Marker(s) (Ctrl+Z to undo).`
        : `Ended activation for [${profile?.code ?? unitId}] (Ctrl+Z to undo).`,
      enemyBloodUnitIds.length > 0 ? "success" : "info"
    );
  }

  private triggerAutoDeployRemaining(): void {
    if (this.callbacks.onAutoDeployRemaining) {
      this.callbacks.onAutoDeployRemaining();
      return;
    }
    const res = autoDeployRemainingMatchUnits(this.store);
    if (!res.ok) {
      this.callbacks.onToast(
        res.reason ?? "Auto-Deploy Remaining could not place all models.",
        "error"
      );
      return;
    }
    const tail =
      res.finalPhase === "activation"
        ? " — Turn 1 Activation 1!"
        : " — Turn 1 Initiative Phase!";
    this.callbacks.onToast(
      `Auto-deployed ${res.deployedCount} remaining model${
        res.deployedCount === 1 ? "" : "s"
      }${tail} (Ctrl+Z to undo)`,
      "success"
    );
  }

  private checkHumanDispatchLock(): { locked: boolean; reason: string | null } {
    if (this.callbacks.isHumanDispatchLocked) {
      const res = this.callbacks.isHumanDispatchLocked();
      return { locked: Boolean(res.locked), reason: res.reason ?? null };
    }
    return isHumanGameplayDispatchLocked({
      state: this.store.getState(),
      ruleset: this.store.getRuleset(),
      refereeOverride: this.store.getRefereeOverride(),
    });
  }

  private renderLastBotActionPillHtml(): string {
    const rec = this.callbacks.aiPreviewCache?.getLastBotAction(this.store) ?? null;
    if (!rec) return "";
    const detailText =
      rec.unitCode && rec.summaryText.startsWith(`[${rec.unitCode}]`)
        ? rec.summaryText.slice(`[${rec.unitCode}]`.length).trim()
        : rec.summaryText;
    const codeChipHtml =
      rec.unitId && rec.unitCode
        ? `<button type="button" class="bot-last-action-code" data-bot-last-unit="${escapeHtml(
            rec.unitId
          )}" title="Inspect &amp; center camera on [${escapeHtml(
            rec.unitCode
          )}] ${escapeHtml(rec.unitName ?? "")}">[${escapeHtml(
            rec.unitCode
          )}]</button>`
        : "";
    const canReplayBot = Boolean(this.callbacks.canReplayLastBot?.());
    const isReplaying = Boolean(this.callbacks.isReplayActive?.());
    const replayBtnHtml = this.callbacks.onReplayLastBot
      ? `<button type="button" id="bot-last-action-replay" class="mini-btn bot-last-action-replay${
          isReplaying ? " is-replaying" : ""
        }" ${!canReplayBot && !isReplaying ? "disabled" : ""} title="${
          isReplaying
            ? "Stop active activation replay (Esc)"
            : "Replay Sparring Bot's last activation at 1× speed (0 undo changes)"
        }">${isReplaying ? "⏹ Stop" : "↺ Replay"}</button>`
      : "";
    return `
      <div id="bot-last-action-pill" class="bot-last-action-pill side-${rec.side}" role="status" aria-live="polite">
        <div class="bot-last-action-main">
          <span class="bot-last-action-tag">🤖 Bot:</span>
          ${codeChipHtml}
          <span class="bot-last-action-text">${escapeHtml(detailText)}</span>
        </div>
        <div class="bot-last-action-actions">
          ${replayBtnHtml}
          <button type="button" id="bot-last-action-dismiss" class="mini-btn bot-last-action-dismiss" title="Dismiss last Bot action summary">✕</button>
        </div>
      </div>
    `;
  }

  private bindLastBotActionEvents(): void {
    this.rootEl
      .querySelector<HTMLButtonElement>("[data-bot-last-unit]")
      ?.addEventListener("click", (e) => {
        const uid = (e.currentTarget as HTMLButtonElement).dataset.botLastUnit;
        if (!uid) return;
        this.store.clearCombatTargeting();
        this.store.dismissUnpinnedLoS();
        this.store.selectUnit(uid, { forceFocus: true });
        this.callbacks.onPanToUnit(uid);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-last-action-replay")
      ?.addEventListener("click", () => {
        if (this.callbacks.isReplayActive?.()) {
          this.callbacks.onStopReplay?.();
        } else {
          this.callbacks.onReplayLastBot?.();
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-last-action-dismiss")
      ?.addEventListener("click", () => {
        this.callbacks.aiPreviewCache?.dismissLastBotAction();
        this.render();
      });
  }

  private listReadyUnitsForSide(side: Side): UnitProfile[] {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const ready: UnitProfile[] = [];
    const deferred: UnitProfile[] = [];
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      if (u.flags.includes("activated")) continue;
      if (u.flags.includes("deferred")) deferred.push(p);
      else ready.push(p);
    }
    return [...ready, ...deferred];
  }

  private renderHumanTurnPromptBar(awaitingSide: Side): void {
    const state = this.store.getState();
    const sideLabel = awaitingSide === "south" ? "South" : "North";
    const rosterName = state.rosters[awaitingSide].name;
    const candidates = this.listReadyUnitsForSide(awaitingSide);
    const lastBotHtml = this.renderLastBotActionPillHtml();

    this.rootEl.innerHTML = `
      ${lastBotHtml}
      <div id="act-human-turn-prompt" class="activation-bar human-turn-prompt-bar side-${awaitingSide}">
        <div class="human-turn-prompt-copy">
          <span class="human-turn-prompt-badge">⚔ YOUR ACTIVATION (${escapeHtml(
            sideLabel
          )} • ${escapeHtml(rosterName)})</span>
          <span>— Select a ready unit on the board or ribbon</span>
        </div>
        <div class="human-turn-prompt-actions">
          <button
            type="button"
            id="act-human-next-ready"
            class="action-btn primary-btn compact-btn"
            ${candidates.length === 0 ? "disabled" : ""}
            title="Select &amp; center camera on your next ready model"
          >
            Next Ready ⏭
          </button>
        </div>
      </div>
    `;

    this.bindLastBotActionEvents();

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-human-next-ready")
      ?.addEventListener("click", () => {
        const next = this.listReadyUnitsForSide(awaitingSide)[0];
        if (!next) return;
        this.store.clearCombatTargeting();
        this.store.dismissUnpinnedLoS();
        this.store.selectUnit(next.id, { forceFocus: true });
        this.callbacks.onPanToUnit(next.id);
      });
  }

  private renderHumanDeploymentPromptBar(awaitingSide: Side): void {
    const state = this.store.getState();
    const overrideOn = this.store.getRefereeOverride();
    const rosterName = state.rosters[awaitingSide].name;
    const wave = state.scenarioState?.deployment?.wave ?? "standard";
    const waveHint =
      wave === "infiltrator"
        ? "Stage 2 (INFILTRATORS) — pick a chip in the Left HUD or click Auto-Deploy"
        : "Deployment Phase — pick a unit chip in the Left HUD or click Auto-Deploy";

    this.rootEl.innerHTML = `
      <div id="act-human-deploy-prompt" class="activation-bar idle-bar side-${awaitingSide}">
        <div class="act-unit-summary">
          <strong class="act-unit-name">${escapeHtml(rosterName)}</strong>
          <span class="act-deploy-guard-hint">${escapeHtml(waveHint)}</span>
        </div>
        <div class="act-idle-controls">
          <button
            type="button"
            id="act-deploy-autodeploy-all"
            class="action-btn brass-btn compact-btn"
            title="Legally auto-deploy all remaining Stage 1 &amp; Stage 2 models (Ctrl+Z undoable)"
          >
            ⚡ Auto-Deploy Remaining
          </button>
          <button
            type="button"
            id="act-idle-override"
            class="act-btn act-override-btn ${overrideOn ? "active" : ""}"
            title="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
            data-hud-tip="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
          >
            ${overrideOn ? "🔓 Override: ON" : "🔒 Override"}
          </button>
        </div>
      </div>
    `;

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-deploy-autodeploy-all")
      ?.addEventListener("click", () => this.triggerAutoDeployRemaining());

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-idle-override")
      ?.addEventListener("click", () => {
        this.store.toggleRefereeOverride();
      });
  }

  private renderIdleSelectedBar(profile: UnitProfile): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const u = state.units[profile.id];
    if (!u) return;

    const forced = this.store.getForcedMoveConfig();
    const overrideOn = this.store.getRefereeOverride();
    const actionGuard = computeActivationBarActionGuard({
      hasMatchConfig: Boolean(state.matchConfig),
      phase: state.scenarioState?.phase ?? null,
      refereeOverride: overrideOn,
    });
    const isActivated = u.flags.includes("activated");
    const isDeferred = u.flags.includes("deferred");
    const isDown = u.flags.includes("down");
    const isEngaged =
      getEngagedOpposingUnits(state, ruleset, profile.id).length > 0;

    const eligibleJointPartners = listEligibleJointActivationPartners(
      state,
      ruleset,
      profile.id
    );
    this.lhpTourPreviewPoint = null;
    this.callbacks.onLeftHandPathResolved?.();

    if (
      this.stagedFireteamPartnerId &&
      !eligibleJointPartners.some(
        (c) => c.partnerId === this.stagedFireteamPartnerId
      )
    ) {
      this.stagedFireteamPartnerId = "";
    }
    if (!this.stagedFireteamPartnerId && !isActivated && eligibleJointPartners.length > 0) {
      const linkedPid = u.fireteamPartnerId ?? profile.fireteamPartnerId ?? null;
      if (linkedPid && eligibleJointPartners.some((c) => c.partnerId === linkedPid)) {
        this.stagedFireteamPartnerId = linkedPid;
      }
    }

    const hasEligibleJointPartner =
      !isActivated && eligibleJointPartners.length > 0;
    const jointQuickButtonsHtml = hasEligibleJointPartner
      ? eligibleJointPartners
          .map((cand, idx) => {
            const isMonk =
              cand.kind === "faithful_followers" ||
              /faithful|monk/i.test(cand.ruleLabel);
            const btnLabel =
              eligibleJointPartners.length >= 2 && isMonk
                ? `⚡ Monk (+[${escapeHtml(cand.code)}])`
                : `⚡ Joint (+[${escapeHtml(cand.code)}])`;
            return `
              <button
                type="button"
                ${idx === 0 ? 'id="act-joint-quick-btn"' : ""}
                class="act-btn act-primary-cta act-joint-partner-btn"
                data-joint-partner-id="${escapeHtml(cand.partnerId)}"
                data-ft-partner-id="${escapeHtml(cand.partnerId)}"
                data-ft-anchor-id="${escapeHtml(profile.id)}"
                title="Start simultaneous ${escapeHtml(
                  cand.ruleLabel
                )} with [${escapeHtml(cand.code)}] ${escapeHtml(cand.name)}"
              >
                ${btnLabel}
              </button>
            `;
          })
          .join("")
      : "";
    const unitFtBadge = formatFireteamShortTag(
      u.fireteamId ?? profile.fireteamId,
      u.fireteamKind ?? profile.fireteamKind
    );
    const unitFtPartnerId =
      u.fireteamPartnerId ?? profile.fireteamPartnerId ?? null;

    const otherActive = state.activeActivation
      ? this.store.findUnitProfile(state.activeActivation.unitId)
      : undefined;
    const jumpActiveHtml =
      otherActive && otherActive.id !== profile.id
        ? `
          <button
            type="button"
            id="act-jump-active"
            class="act-btn act-amber-btn"
            title="Another unit is currently mid-activation — click to jump back to it"
          >
            ↩ Active: [${escapeHtml(otherActive.code)}]
          </button>
        `
        : "";

    const effectiveFid = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      profile
    );
    const computedMetrics = profile.modelId
      ? computeUnitWeregildAndStats({
          state,
          ruleset,
          factionId: effectiveFid,
          profile,
        })
      : null;
    const isSlothHellKnight =
      resolveBaseArchetypeModelId(ruleset.catalog, profile) ===
        "md_hellknight" && effectiveFid === COURT_SIN_FACTION_IDS.sloth;
    const rawRangedStat =
      profile.stats?.rangedDice ??
      profile.rangedDice ??
      computedMetrics?.rangedDice;
    const rangedStat =
      isSlothHellKnight && (rawRangedStat ?? 0) < 1 ? 1 : rawRangedStat;
    const meleeStat =
      profile.stats?.meleeDice ??
      profile.meleeDice ??
      computedMetrics?.meleeDice;
    const armStat =
      profile.stats?.armour ??
      profile.armour ??
      computedMetrics?.armour ??
      0;

    const statusChips: string[] = [];
    if (isActivated) {
      statusChips.push(`<span class="act-status-pill spent">✓ ACTIVATED</span>`);
    } else if (isDeferred) {
      statusChips.push(`<span class="act-status-pill deferred">⏳ DEFERRED</span>`);
    }
    if (isDown) {
      statusChips.push(`<span class="act-status-pill down">⬇ DOWN</span>`);
    }
    if (unitFtBadge) {
      const partnerProf = unitFtPartnerId
        ? this.store.findUnitProfile(unitFtPartnerId)
        : undefined;
      statusChips.push(
        `<span class="act-status-pill fireteam"${
          unitFtPartnerId
            ? ` data-ft-partner-id="${escapeHtml(
                unitFtPartnerId
              )}" data-ft-anchor-id="${escapeHtml(profile.id)}" tabindex="0"`
            : ""
        } title="Paired Fireteam${
          partnerProf
            ? ` with [${escapeHtml(partnerProf.code)}] ${escapeHtml(partnerProf.name)}`
            : ""
        }">🔗 ${escapeHtml(unitFtBadge)}</span>`
      );
    }
    if (this.stagedFireteamPartnerId) {
      const stagedSpec = eligibleJointPartners.find(
        (e) => e.partnerId === this.stagedFireteamPartnerId
      );
      statusChips.push(
        `<span class="act-status-pill fireteam" title="Simultaneous dual-unit activation (${escapeHtml(
          stagedSpec?.ruleLabel ?? "Fireteam"
        )})">⚡ ${escapeHtml(stagedSpec?.ruleLabel ?? "JOINT ACTIVATION")}</span>`
      );
    }

    const forcedModeGroup = forced.active
      ? `
        <div class="segmented-group act-forced-modes">
          <button type="button" class="seg-btn ${
            forced.mode === "push_pull" ? "active" : ""
          }" data-forced-kind="push_pull" title="Push / Pull (Suppresses Free Strikes &amp; Move cost)">Push/Pull</button>
          <button type="button" class="seg-btn ${
            forced.mode === "teleport" ? "active" : ""
          }" data-forced-kind="teleport" title="Teleport (Ignores Climb, Fall, Difficult Terrain &amp; Free Strikes)">Teleport</button>
        </div>
      `
      : "";

    const lastBotHtml = this.renderLastBotActionPillHtml();

    this.rootEl.innerHTML = `
      ${lastBotHtml}
      <div class="activation-bar idle-bar side-${profile.side}">
        <div class="act-unit-summary">
          <button
            type="button"
            id="act-focus-idle-btn"
            class="act-code-badge clickable-unit-badge side-${profile.side} is-inspected"
            title="Click to focus [${escapeHtml(profile.code)}] ${escapeHtml(
      profile.name
    )} in Right Sidebar"
          >${escapeHtml(profile.code)}</button>
          <div class="act-name-stack">
            <strong class="act-unit-name" title="${escapeHtml(profile.name)}">${escapeHtml(
      profile.name
    )}</strong>
            <span class="act-unit-stats">
              Mv <strong>${profile.move}"${profile.fly ? " FLY" : ""}</strong>
              • Rng <strong>${formatStatDice(rangedStat)}</strong>
              • Mel <strong>${formatStatDice(meleeStat)}</strong>
              • Arm <strong>${armStat}</strong>
            </span>
          </div>
          ${statusChips.join("")}
        </div>

        <div class="act-idle-controls">
          ${
            actionGuard.suppressCombatAndActivation
              ? `
                <span class="act-deploy-guard-hint">${escapeHtml(
                  actionGuard.statusHint ??
                    "Deployment Phase — pick a unit chip in the Left HUD to deploy"
                )}</span>
                <button
                  type="button"
                  id="act-deploy-autodeploy-all"
                  class="action-btn brass-btn compact-btn"
                  title="Legally auto-deploy all remaining Stage 1 &amp; Stage 2 models (Ctrl+Z undoable)"
                >
                  ⚡ Auto-Deploy Remaining
                </button>
                <button
                  type="button"
                  id="act-idle-override"
                  class="act-btn act-override-btn ${overrideOn ? "active" : ""}"
                  title="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
                  data-hud-tip="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
                >
                  ${
                    overrideOn
                      ? `🔓<span class="act-opt-txt"> Override: ON</span>`
                      : `🔒<span class="act-opt-txt"> Override</span>`
                  }
                </button>
                ${
                  overrideOn && !u.flags.includes("ooa")
                    ? `
                      <button
                        type="button"
                        id="act-btn-referee-reset"
                        class="act-btn act-referee-reset-btn"
                        title="Referee: reset [${escapeHtml(
                          profile.code
                        )}]'s activation status so it can activate again (Ctrl+Z undoable)"
                      >
                        ↺ Reset Activation
                      </button>
                    `
                    : ""
                }
              `
              : `
                ${jumpActiveHtml}

                <button
                  type="button"
                  id="act-forced-toggle"
                  class="act-btn ${forced.active ? "act-forced-active" : ""}"
                  title="Forced Move (Left-Hand Path, Tormentor Chain, Puppet Master): Drag without spending Move/Retreat and suppress Free-Strike skulls"
                >
                  ⇄ Forced Move${forced.active ? ": ON" : ""}
                </button>
                ${forcedModeGroup}

                ${
                  isEngaged
                    ? `
                      <button
                        type="button"
                        id="act-idle-free-strike"
                        class="act-btn act-amber-btn"
                        title="Resolve out-of-activation Free Strike (1 Melee Weapon or PISTOL; Taedium disabled)"
                      >
                        💀 Free Strike
                      </button>
                    `
                    : ""
                }

                <button
                  type="button"
                  id="act-idle-override"
                  class="act-btn act-override-btn ${overrideOn ? "active" : ""}"
                  title="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
                  data-hud-tip="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
                >
                  ${
                    overrideOn
                      ? `🔓<span class="act-opt-txt"> Override: ON</span>`
                      : `🔒<span class="act-opt-txt"> Override</span>`
                  }
                </button>
                ${
                  overrideOn && !u.flags.includes("ooa")
                    ? `
                      <button
                        type="button"
                        id="act-btn-referee-reset"
                        class="act-btn act-referee-reset-btn"
                        title="Referee: reset [${escapeHtml(
                          profile.code
                        )}]'s activation status so it can activate again (Ctrl+Z undoable)"
                      >
                        ↺ Reset Activation
                      </button>
                    `
                    : ""
                }

                <button
                  type="button"
                  id="act-idle-attack"
                  class="act-btn"
                  title="Open XCOM Combat Targeting &amp; Attack Resolution for this unit"
                >
                  ⚔ Attack
                </button>

                ${jointQuickButtonsHtml}

                <button
                  type="button"
                  id="act-start-btn"
                  class="act-btn ${
                    isActivated || hasEligibleJointPartner
                      ? "act-secondary-cta"
                      : "act-primary-cta"
                  }"
                  title="${
                    isActivated
                      ? "Unit already marked Activated this Turn — click to re-open activation"
                      : hasEligibleJointPartner
                      ? "Start Solo activation (without joint partner)"
                      : "Begin this unit's Activation (Ctrl+Z undoable)"
                  }"
                >
                  ${
                    isActivated
                      ? "↺ Re-Activate"
                      : hasEligibleJointPartner
                      ? "▶ Solo"
                      : "▶ Start Activation"
                  }
                </button>
              `
          }
        </div>
      </div>
    `;

    this.bindLastBotActionEvents();
    this.bindPartnerHoverElements();

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-deploy-autodeploy-all")
      ?.addEventListener("click", () => this.triggerAutoDeployRemaining());

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-joint-partner-id]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.clearPartnerHighlightIfOwned();
          const pid = btn.dataset.jointPartnerId;
          if (!pid) return;
          this.stagedFireteamPartnerId = pid;
          this.handleStartActivation(profile);
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-forced-toggle")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.store.setForcedMoveConfig({ active: !forced.active });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-idle-override")
      ?.addEventListener("click", () => {
        this.store.toggleRefereeOverride();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-referee-reset")
      ?.addEventListener("click", () => {
        this.handleRefereeResetActivation(profile);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-forced-kind]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.forcedKind as ForcedMoveKind;
          if (mode === "push_pull" || mode === "teleport") {
            this.store.setForcedMoveConfig({ active: true, mode });
          }
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-focus-idle-btn")
      ?.addEventListener("click", () => {
        this.store.selectEntity(
          { kind: "unit", id: profile.id },
          { forceFocus: true }
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-jump-active")
      ?.addEventListener("click", () => {
        const actId = this.store.getState().activeActivation?.unitId;
        if (actId) {
          this.store.selectEntity(
            { kind: "unit", id: actId },
            { forceFocus: true }
          );
          this.callbacks.onPanToUnit(actId);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-idle-free-strike")
      ?.addEventListener("click", () => {
        this.callbacks.onOpenCombatPanel?.(profile.id, {
          preferredMode: "free_strike",
          freeStrikeOnly: true,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-idle-attack")
      ?.addEventListener("click", () => {
        this.callbacks.onOpenCombatPanel?.(profile.id, {
          ignoreActivationLocks: true,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-start-btn")
      ?.addEventListener("click", () => {
        this.clearPartnerHighlightIfOwned();
        this.stagedFireteamPartnerId = "";
        this.handleStartActivation(profile);
      });
  }

  private renderSubPopoverHtml(profile: UnitProfile): string {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    if (!act || act.unitId !== profile.id || !this.openPopover) return "";

    const econ = evaluateActivationEconomy(state, ruleset, profile.id, {
      isClimbPromptOpen: this.callbacks.isClimbPromptOpen(),
    });
    if (!econ) return "";

    // 1. CHARGE POPOVER
    if (this.openPopover === "charge") {
      const candidates = evaluateChargeTargetCandidates(
        state,
        ruleset,
        profile.id
      );
      const spec = econ.chargeSpec;
      const pickActive =
        this.store.getCanvasPickMode()?.kind === "charge_target";

      const selectedPrimaryId = [...this.selectedChargeTargetIds][0] ?? null;
      const selectedPrimaryCand = selectedPrimaryId
        ? candidates.find((c) => c.targetId === selectedPrimaryId) ?? null
        : null;

      const rowsHtml =
        candidates.length === 0
          ? `<div class="rs-micro-hint">No active enemy models on the board.</div>`
          : candidates
              .map((c) => {
                const disabled = !c.eligible && !act.refereeOverride;
                const checked = selectedPrimaryId === c.targetId;
                const screenWarn =
                  c.interposingScreens.length > 0
                    ? `<div class="act-screen-warn">⛔ ${escapeHtml(
                        c.ineligibleReason ??
                          `Blocked by interposing [${c.interposingScreens[0].code}]`
                      )}</div>`
                    : c.legalViaInterposingRedirect
                    ? `<div class="act-screen-warn" style="color:#6ee7b7">↳ Interposing Target (legal without initial LoS • p. 18)</div>`
                    : !c.eligible && c.ineligibleReason
                    ? `<div class="act-screen-warn">⛔ ${escapeHtml(
                        c.ineligibleReason
                      )}</div>`
                    : "";
                return `
                  <label class="act-target-row ${disabled ? "disabled" : ""} ${
                  checked ? "checked" : ""
                }">
                    <input
                      type="radio"
                      name="act-charge-target-radio"
                      data-charge-tgt="${escapeHtml(c.targetId)}"
                      ${checked ? "checked" : ""}
                      ${disabled ? "disabled" : ""}
                    />
                    <span class="act-tgt-main">
                      <strong>[${escapeHtml(c.code)}] ${escapeHtml(c.name)}</strong>
                      <span class="act-tgt-meta">${c.gap3D.toFixed(2)}" • ${
                  c.legalViaInterposingRedirect ? "INTERPOSING" : c.losStatus
                }${!c.within12Inches ? ' (>12")' : ""}</span>
                    </span>
                    ${screenWarn}
                  </label>
                `;
              })
              .join("");

      const previewFlatAllowance = computeChargeMoveAllowance(
        profile,
        ruleset,
        act.stoodUpFromDown,
        null,
        false,
        state
      );
      const tgtArrowSuffix = selectedPrimaryCand
        ? ` → [${escapeHtml(selectedPrimaryCand.code)}]`
        : "";
      const hasValidSelection = Boolean(
        (selectedPrimaryCand && (selectedPrimaryCand.eligible || act.refereeOverride)) ||
          (this.selectedChargeTargetIds.size > 0 && act.refereeOverride)
      );

      const actionBtnHtml =
        spec.dieSides === 0
          ? `
            <button type="button" id="act-charge-commit-flat" class="action-btn primary-btn compact-btn" ${
              !hasValidSelection && !act.refereeOverride ? "disabled" : ""
            }>
              ⚔ Lock Charge (${previewFlatAllowance.toFixed(1)}")${tgtArrowSuffix}
            </button>
          `
          : `
            <button type="button" id="act-charge-roll" class="action-btn dice-roll-btn compact-btn" ${
              !hasValidSelection && !act.refereeOverride ? "disabled" : ""
            }>
              🎲 Roll Charge (+D${spec.dieSides})${tgtArrowSuffix}
            </button>
          `;

      const silverChargeRem =
        spec.dieSides === 6
          ? getSilverDiceRemaining(state, profile.side, ruleset)
          : 0;
      if (silverChargeRem <= 0 && this.chargeUseSilver) {
        this.chargeUseSilver = false;
      }
      const manualDiceHtml =
        spec.dieSides > 0
          ? `
            <div class="act-charge-manual-row" style="display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap;">
              ${
                silverChargeRem > 0
                  ? `<button type="button" id="act-charge-toggle-silver" class="mini-btn cbt-silver-chip ${
                      this.chargeUseSilver ? "primary-mini is-active" : ""
                    }" title="Piece of Silver: substitute 1 Charge Bonus D6 with a fixed 6 (${silverChargeRem}/3 remaining)">🪙 Silver 6 (${silverChargeRem}/3)</button>`
                  : ""
              }
              <button type="button" id="act-charge-toggle-manual" class="mini-btn ${
                this.chargeShowManualDice ? "primary-mini" : ""
              }" title="Enter physical Charge Bonus die roll (1–${spec.dieSides})">🎲 Physical Dice</button>
              ${
                this.chargeShowManualDice
                  ? `<input type="number" id="act-charge-manual-die" class="field-input compact-input" min="1" max="${spec.dieSides}" step="1" placeholder="1–${spec.dieSides}" value="${escapeHtml(
                      this.chargeManualDieText
                    )}" style="width:68px;" />`
                  : ""
              }
            </div>
          `
          : "";

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>⚔ Declare Charge Target (≤12" • p. 18)</strong>
            </div>
            <div class="btn-row">
              <button type="button" id="act-charge-pick-board" class="mini-btn ${
                pickActive ? "primary-mini" : ""
              }">
                ${pickActive ? "🎯 Click Enemy on Board..." : "🎯 Pick on Board"}
              </button>
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>
          <div class="act-targets-list">${rowsHtml}</div>
          ${manualDiceHtml}
          <div class="act-pop-foot">
            <span class="rs-micro-hint">${
              act.stoodUpFromDown
                ? "½ Stand-Up active: total (Move + Charge Bonus) is halved."
                : "Shortest-route base-contact lock toward declared target."
            }</span>
            ${actionBtnHtml}
          </div>
        </div>
      `;
    }

    // 2. RISKY DASH POPOVER
    if (this.openPopover === "dash") {
      const mods = computeDashRollModifiers(state, ruleset, profile.id);
      const uDash = state.units[profile.id];
      const hasHolyDiesel = unitHasHolyDieselEngine(profile, ruleset.catalog);
      const oppDashSide: Side = profile.side === "south" ? "north" : "south";
      const dashOpponentIsHuman =
        resolveSideController(state, oppDashSide) === "human";
      const maxDashBless = uDash?.markers.blessing ?? 0;
      const dashPools = uDash
        ? getOpponentSpendableSuccessRollPools({
            state,
            profile,
            uState: uDash,
            catalog: ruleset.catalog,
            isMeleeAttack: false,
          })
        : { bloodMax: 0, infectionMax: 0, rawBlood: 0, rawInfection: 0, bloodBlockedReason: null, infectionBlockedReason: null };
      const maxDashBlood = dashOpponentIsHuman ? dashPools.bloodMax : 0;
      const maxDashInfect = dashOpponentIsHuman ? dashPools.infectionMax : 0;
      if (this.dashBlessSpent > maxDashBless) this.dashBlessSpent = maxDashBless;
      if (this.dashBloodSpent > maxDashBlood) this.dashBloodSpent = maxDashBlood;
      if (this.dashInfectionSpent > maxDashInfect) this.dashInfectionSpent = maxDashInfect;
      const dashBhCheck = canCastGoeticSpell(
        state,
        ruleset,
        profile.id,
        "up_goetic_greed_blackheart"
      );
      if (!dashBhCheck.canCast && this.dashUseBlackHeart) {
        this.dashUseBlackHeart = false;
      }
      const dashHornBearer = findLiveFriendlyHornOfLuxuriaBearer(
        state,
        ruleset,
        profile.side
      );
      const dashSinPool = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      ).reduce((s, d) => s + d.sinCount, 0);
      const canDashBlackSerenade = Boolean(dashHornBearer && dashSinPool >= 1);
      if (!canDashBlackSerenade && this.dashUseBlackSerenade) {
        this.dashUseBlackSerenade = false;
      }
      const canDashBestial = Boolean(
        uDash &&
          isBestialSkinCloakAvailableThisTurn(
            state,
            profile,
            uDash,
            ruleset.catalog
          )
      );
      if (!canDashBestial && this.dashUseBestialCloak) {
        this.dashUseBestialCloak = false;
      }
      const dashMolochFree = hasBrandOfMolochFreeSpell(state, profile.id);
      const effectiveDashBaseMod = clampInt(
        this.dashDiceMod +
          (hasHolyDiesel && this.dashUseHolyDiesel ? 2 : 0) +
          (this.dashUseBlackHeart ? 1 : 0) +
          (this.dashUseBlackSerenade ? 1 : 0) +
          (this.dashUseBestialCloak ? 1 : 0),
        MIN_DICE_MOD,
        MAX_DICE_MOD
      );
      const dashOdds = computeDashPromptOdds(state, ruleset, profile.id, {
        manualDiceModOverride: effectiveDashBaseMod,
        blessingSpent: this.dashBlessSpent,
        bloodSpentByOpponent: this.dashBloodSpent,
        infectionSpentByOpponent: this.dashInfectionSpent,
      });
      const pool = describeDicePool("action", dashOdds.diceMod);
      const rosterFaction = state.rosters[profile.side].faction;
      const dashDist = computeDashMoveAllowance(
        profile,
        ruleset,
        act.stoodUpFromDown,
        rosterFaction,
        false,
        state
      );

      const hasAcedia = warbandHasCharmOfAcedia(state, ruleset, profile.side);
      const sinDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      this.dashAcediaSinAlloc = clampManualSinAllocation(
        sinDonors,
        1,
        this.dashAcediaSinAlloc
      );
      const dashAcediaReady = isSinAllocationComplete(
        sinDonors,
        1,
        this.dashAcediaSinAlloc
      );

      const acediaAlreadyCast = !canCastDistinctSpell(
        act.spellsCastIds,
        "up_goetic_sloth_charmofacedia",
        unitHasShroudOfBalak(profile, ruleset.catalog),
        act.refereeOverride
      ).allowed;

      const acediaHtml =
        hasAcedia && sinDonors.length > 0 && !acediaAlreadyCast
          ? `
            <div class="act-acedia-col">
              ${renderSinDonorChipsHtml({
                groupKey: "act-dash-acedia",
                donors: sinDonors,
                cost: 1,
                allocation: this.dashAcediaSinAlloc,
                label: "Charm of Acedia",
                compact: true,
              })}
              <button type="button" id="act-dash-acedia" class="action-btn brass-btn compact-btn" ${
                !dashAcediaReady ? "disabled" : ""
              }>
                ✦ Charm of Acedia (1 Sin → Auto-Pass)
              </button>
            </div>
          `
          : "";

      const badgesHtml =
        mods.badges.length > 0
          ? `<div class="chip-wrap">${mods.badges
              .map(
                (b) => `<span class="assist-hint-badge">${escapeHtml(b)}</span>`
              )
              .join("")}</div>`
          : "";

      const lastRollHtml = this.dashLastRoll
        ? `
          <div class="assist-roll-box">
            <div class="assist-roll-top">
              <div class="dice-tiles-row">
                ${this.dashLastRoll.allDice
                  .map((d) =>
                    d.kept
                      ? `<div class="die-tile assist-die kept${
                          d.value === 6 ? " die-six" : ""
                        }"><span>${d.value}</span></div>`
                      : `<div class="die-tile assist-die dropped"><span>${d.value}</span></div>`
                  )
                  .join("")}
              </div>
              <span class="outcome-badge ${
                this.dashLastRoll.outcome === "FAIL"
                  ? "outcome-fail"
                  : "outcome-success"
              }">${escapeHtml(this.dashLastRoll.outcomeLabel)} (${
            this.dashLastRoll.total
          })</span>
            </div>
          </div>
        `
        : "";

      const dashExtraToggleChips: string[] = [];
      if (hasHolyDiesel) {
        dashExtraToggleChips.push(
          `<button type="button" id="act-dash-holy-diesel" class="mini-chip ${
            this.dashUseHolyDiesel ? "active" : ""
          }" title="Advanced Design (Holy Diesel Engine): add +2 DICE to this Dash roll and place 1 BLOOD MARKER on this Anchorite Shrine">🔥 Holy Diesel (+2D / +1 🩸)${
            this.dashUseHolyDiesel ? " ✓" : ""
          }</button>`
        );
      }
      if (dashBhCheck.canCast) {
        dashExtraToggleChips.push(
          `<button type="button" id="act-dash-blackheart" class="mini-chip ${
            this.dashUseBlackHeart ? "active" : ""
          }" title="Black Heart (${
            dashMolochFree
              ? "FREE via Brand of Moloch"
              : dashBhCheck.fuelKind === "blood"
              ? "1 Blood"
              : "1 Sin"
          } → +1 DICE)">🖤 Black Heart (+1D${
            dashMolochFree
              ? " • FREE"
              : dashBhCheck.fuelKind === "blood"
              ? " • 1 🩸"
              : " • 1 Sin"
          })${this.dashUseBlackHeart ? " ✓" : ""}</button>`
        );
      }
      if (canDashBlackSerenade) {
        dashExtraToggleChips.push(
          `<button type="button" id="act-dash-blackserenade" class="mini-chip ${
            this.dashUseBlackSerenade ? "active" : ""
          }" title="Horn of Luxuria (Black Serenade): spend 1 Sin Marker for +1 DICE on this Dash roll">🎺 Black Serenade (+1D • 1 Sin)${
            this.dashUseBlackSerenade ? " ✓" : ""
          }</button>`
        );
      }
      if (canDashBestial) {
        dashExtraToggleChips.push(
          `<button type="button" id="act-dash-bestialcloak" class="mini-chip ${
            this.dashUseBestialCloak ? "active" : ""
          }" title="Bestial Skin Cloak (Spirit of the Beast, 1/Turn): +1 DICE on this Dash roll">🐺 Bestial Cloak (+1D)${
            this.dashUseBestialCloak ? " ✓" : ""
          }</button>`
        );
      }
      const holyDieselToggleHtml =
        dashExtraToggleChips.length > 0
          ? `<div class="assist-mod-row">${dashExtraToggleChips.join(" ")}</div>`
          : "";

      const dashBlessStepperHtml =
        maxDashBless > 0
          ? `
              <div class="stepper-inline assist-marker-stepper" title="Spend a friendly Blessing Marker for +1D on this Risky Dash roll (max ${maxDashBless})">
                <span class="marker-step-lbl">✦ Blessing (+1D)</span>
                <button type="button" id="act-dash-bless-dec" class="step-btn" aria-label="Decrease Blessing markers spent" ${
                  this.dashBlessSpent <= 0 ? "disabled" : ""
                }>−</button>
                <strong>${this.dashBlessSpent}/${maxDashBless}</strong>
                <button type="button" id="act-dash-bless-inc" class="step-btn" aria-label="Increase Blessing markers spent" ${
                  this.dashBlessSpent >= maxDashBless ? "disabled" : ""
                }>+</button>
              </div>
            `
          : "";

      const dashOpponentSteppersHtml =
        dashOpponentIsHuman && (maxDashBlood > 0 || maxDashInfect > 0)
          ? `
              <div class="opp-spend-group" data-opp-spend-group="dash" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                <span class="opp-spend-tag">Opponent:</span>
                ${
                  maxDashBlood > 0
                    ? `
                      <div class="stepper-inline assist-marker-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${maxDashBlood})">
                        <span class="marker-step-lbl">🩸 Blood (-1D)</span>
                        <button type="button" id="act-dash-blood-dec" class="step-btn" aria-label="Decrease Blood markers spent by opponent" ${
                          this.dashBloodSpent <= 0 ? "disabled" : ""
                        }>−</button>
                        <strong>${this.dashBloodSpent}/${maxDashBlood}</strong>
                        <button type="button" id="act-dash-blood-inc" class="step-btn" aria-label="Increase Blood markers spent by opponent" ${
                          this.dashBloodSpent >= maxDashBlood ? "disabled" : ""
                        }>+</button>
                      </div>
                    `
                    : ""
                }
                ${
                  maxDashInfect > 0
                    ? `
                      <div class="stepper-inline assist-marker-stepper is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${maxDashInfect})">
                        <span class="marker-step-lbl">☣ Infect (-1D)</span>
                        <button type="button" id="act-dash-infect-dec" class="step-btn" aria-label="Decrease Infection markers spent by opponent" ${
                          this.dashInfectionSpent <= 0 ? "disabled" : ""
                        }>−</button>
                        <strong>${this.dashInfectionSpent}/${maxDashInfect}</strong>
                        <button type="button" id="act-dash-infect-inc" class="step-btn" aria-label="Increase Infection markers spent by opponent" ${
                          this.dashInfectionSpent >= maxDashInfect ? "disabled" : ""
                        }>+</button>
                      </div>
                    `
                    : ""
                }
              </div>
            `
          : "";

      const dashMarkerRowHtml =
        dashBlessStepperHtml || dashOpponentSteppersHtml
          ? `
            <div class="assist-mod-row assist-marker-row">
              <span class="assist-mod-lbl">Markers</span>
              <div class="assist-marker-steppers">
                ${dashBlessStepperHtml}
                ${dashOpponentSteppersHtml}
              </div>
            </div>
          `
          : "";

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>💨 Risky Dash (${dashDist.toFixed(1)}" Allowance${
        econ.hasSlow ? " • SLOW 3\" Base" : ""
      })</strong>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>
          ${badgesHtml}
          ${holyDieselToggleHtml}
          <div class="assist-odds-row">
            <span class="assist-odds-pill is-action" data-dash-odds>🎲 ${
              dashOdds.diceMod > 0 ? `+${dashOdds.diceMod}D` : `${dashOdds.diceMod}D`
            } • Pass ${dashOdds.passPct} • Crit ${dashOdds.critPct}</span>
          </div>
          <div class="assist-mod-row">
            <span class="assist-mod-lbl">Risky 2D6 (${
              ruleset.dice.successTarget
            }+)</span>
            <div class="stepper-inline">
              <button type="button" id="act-dash-mod-dec" class="step-btn" ${
                this.dashDiceMod <= MIN_DICE_MOD ? "disabled" : ""
              }>−</button>
              <strong class="dice-mod-readout ${
                dashOdds.diceMod > 0
                  ? "mod-pos"
                  : dashOdds.diceMod < 0
                  ? "mod-neg"
                  : ""
              }">${formatSignedInt(dashOdds.diceMod)} DICE</strong>
              <button type="button" id="act-dash-mod-inc" class="step-btn" ${
                this.dashDiceMod >= MAX_DICE_MOD ? "disabled" : ""
              }>+</button>
            </div>
            <button type="button" id="act-dash-roll" class="action-btn dice-roll-btn compact-btn">
              🎲 Roll Risky Dash (${pool.poolSize}D6 • ${dashOdds.passPct})
            </button>
          </div>
          ${dashMarkerRowHtml}
          ${acediaHtml}
          ${lastRollHtml}
        </div>
      `;
    }

    // 3. SHOOT POPOVER
    if (this.openPopover === "shoot") {
      const weaponsHtml = econ.rangedWeapons
        .map((w, idx) => {
          const tags: string[] = [w.rangeLabel];
          if (w.isAssault) tags.push("ASSAULT");
          if (w.isHeavy) tags.push("HEAVY");
          return `
            <button
              type="button"
              class="act-weapon-row ${w.locked ? "locked" : ""}"
              data-shoot-idx="${idx}"
              ${w.locked ? "disabled" : ""}
              title="${escapeHtml(
                w.lockReason ??
                  (w.isAssault
                    ? "ASSAULT: Keeps Charge unlocked!"
                    : "Non-ASSAULT: Locks out Charge/Fight this activation.")
              )}"
            >
              <div class="act-wpn-main">
                <strong>${escapeHtml(w.name)}</strong>
                <span class="act-wpn-tags">${escapeHtml(tags.join(" • "))}</span>
              </div>
              ${
                w.lockReason
                  ? `<span class="act-wpn-lock">${escapeHtml(w.lockReason)}</span>`
                  : `<span class="act-wpn-cta">Log Shoot →</span>`
              }
            </button>
          `;
        })
        .join("");

      const riskyCheckHtml = econ.isRollForcedRisky
        ? `
          <div class="act-risky-strip">
            <span>⚠ <strong>${escapeHtml(
              econ.riskyReason ?? "RISKY"
            )}:</strong> Failed Shoot roll ends Activation!</span>
            <button type="button" id="act-flag-risky-fail" class="mini-btn danger-mini">
              Mark Roll Failed
            </button>
          </div>
        `
        : "";

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>🎯 Shoot Action — Pick Weapon Profile</strong>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>
          <div class="act-weapons-list">${weaponsHtml}</div>
          ${riskyCheckHtml}
        </div>
      `;
    }

    // 4. CAST SPELL POPOVER (M8B.5 — Complete Browser Wiring, 0 Stub Fallthroughs)
    if (this.openPopover === "spell") {
      const allowCustomSpell = canUseCustomSpellOption({
        hasMatchConfig: Boolean(state.matchConfig),
        refereeOverride: Boolean(
          this.store.getRefereeOverride() || act.refereeOverride
        ),
      });
      const presetSpells = econ.knownSpells;

      if (presetSpells.length === 0 && !allowCustomSpell) {
        this.openPopover = null;
        return "";
      }

      if (
        (this.selectedSpellId === "__custom__" && !allowCustomSpell) ||
        (this.selectedSpellId !== "__custom__" &&
          !presetSpells.some((sp) => sp.id === this.selectedSpellId))
      ) {
        const fallbackSpell =
          presetSpells.find((sp) => !sp.locked) ?? presetSpells[0];
        if (fallbackSpell) {
          this.selectedSpellId = fallbackSpell.id;
          this.spellSinCost = fallbackSpell.costHint;
        } else {
          this.selectedSpellId = "__custom__";
          this.spellSinCost = 1;
        }
      }

      const selectedSpellMeta = presetSpells.find(
        (sp) => sp.id === this.selectedSpellId
      );
      const canonSpellId =
        this.selectedSpellId === "__custom__"
          ? "__custom__"
          : resolveCanonicalSpellId(this.selectedSpellId, ruleset.catalog) ??
            this.selectedSpellId;

      const isLeftHandPathSpell = canonSpellId === LEFT_HAND_PATH_SPELL_ID;
      const isCombatPanelSpell =
        Boolean(this.callbacks.onOpenCombatPanel) &&
        [
          "up_goetic_burninginferno",
          "up_rainingblood",
          "up_dispassionategaze",
          "up_goetic_sloth_charmofacedia",
          "up_goetic_pride_lightofsamael",
          "up_foolsreward",
          "up_necroticgaze",
        ].includes(canonSpellId);

      const WIRED_DIRECT_SPELLS = new Set([
        "up_slavemaster",
        "up_entropysarrow",
        "up_exquisitepain",
        "up_covetedposition",
        "up_whatisyoursismine",
        "up_greedyhearts",
        "up_calloftheflesh",
        "up_uncaringgluttony",
        "up_goeticportal",
      ]);
      const isWiredDirectSpell = WIRED_DIRECT_SPELLS.has(canonSpellId);
      const isVariableTierSpell =
        canonSpellId === "up_exquisitepain" ||
        canonSpellId === "up_whatisyoursismine";
      const isParkedSpell = canonSpellId === "up_undocreation";
      const isNonActionSpell =
        canonSpellId !== "__custom__" &&
        !isLeftHandPathSpell &&
        !isCombatPanelSpell &&
        !isWiredDirectSpell &&
        !isParkedSpell &&
        !spellUsesCastSpellAction(canonSpellId, ruleset.catalog);

      const costEval =
        canonSpellId !== "__custom__"
          ? resolveEffectiveGoeticSpellCost({
              state,
              casterId: profile.id,
              spellId: canonSpellId,
              requestedTier: this.spellSinCost,
              catalog: ruleset.catalog,
            })
          : {
              effectiveCost: this.spellSinCost,
              resolvedTier: this.spellSinCost,
              freeByBrandOfMoloch: false,
            };

      const isFreeByBrandOfMoloch = costEval.freeByBrandOfMoloch;
      const effectiveFuelCost =
        canonSpellId === "__custom__"
          ? this.spellSinCost
          : costEval.effectiveCost;
      const resolvedTier =
        canonSpellId === "__custom__"
          ? this.spellSinCost
          : costEval.resolvedTier;

      const sinDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      const totalSinPool = sinDonors.reduce((s, d) => s + d.sinCount, 0);
      const fuelWord = sinDonors.some((d) => d.markerId === "blood")
        ? "Blood"
        : "Sin";

      if (!isFreeByBrandOfMoloch && effectiveFuelCost > 0) {
        const spellRec = reconcileSinDonorQueue(
          sinDonors,
          effectiveFuelCost,
          this.spellSinAlloc,
          this.spellSinQueue.donorOrder,
          this.spellSinQueue.autoFilledCount
        );
        this.spellSinAlloc = spellRec.allocation;
        this.spellSinQueue = {
          donorOrder: spellRec.donorOrder,
          autoFilledCount: spellRec.autoFilledCount,
        };
      }
      const spellSinReady =
        isFreeByBrandOfMoloch ||
        effectiveFuelCost <= 0 ||
        isSinAllocationComplete(sinDonors, effectiveFuelCost, this.spellSinAlloc);

      const activeSpellKey =
        this.selectedSpellId === "__custom__"
          ? this.customSpellName.trim() || "custom_spell"
          : canonSpellId;
      const castCheck = canCastDistinctSpell(
        act.spellsCastIds,
        activeSpellKey,
        econ.hasShroudOfBalak,
        act.refereeOverride
      );
      const goeticCastCheck =
        isWiredDirectSpell && canonSpellId !== "up_entropysarrow"
          ? canCastGoeticSpell(state, ruleset, profile.id, canonSpellId, {
              requestedTier: resolvedTier,
            })
          : { canCast: true, reason: null };

      const insufficientSin =
        !isFreeByBrandOfMoloch &&
        effectiveFuelCost > 0 &&
        (totalSinPool < effectiveFuelCost || !spellSinReady);

      const spellSinBounds = resolveSpellSinCostBounds(
        this.selectedSpellId,
        presetSpells,
        effectiveFuelCost
      );

      const donorChipsHtml =
        isFreeByBrandOfMoloch || effectiveFuelCost > 0
          ? renderSinDonorChipsHtml({
              groupKey: "act-spell-sin",
              donors: sinDonors,
              cost: effectiveFuelCost,
              maxSinCost: isFreeByBrandOfMoloch
                ? 0
                : isWiredDirectSpell && !isVariableTierSpell
                ? effectiveFuelCost
                : spellSinBounds.maxSinCost,
              sinCostStep: spellSinBounds.sinCostStep,
              allocation: this.spellSinAlloc,
              donorOrder: this.spellSinQueue.donorOrder,
              autoFilledCount: this.spellSinQueue.autoFilledCount,
              freeByBrandOfMoloch: isFreeByBrandOfMoloch,
            })
          : "";

      // Build spell-specific interactive controls & readiness checks for all 9 direct spells
      let spellDetailHtml = "";
      let directCommitReady = true;
      let directCommitLabel = `✦ Cast ${selectedSpellMeta?.name ?? "Spell"}`;
      let directBlockReason: string | null = null;

      if (canonSpellId === "up_slavemaster") {
        const yfs = this.listSlavemasterYokeFiends(state, ruleset, profile.id);
        if (
          yfs.length > 0 &&
          !yfs.some((y) => y.unitId === this.spellTargetUnitId)
        ) {
          this.spellTargetUnitId = yfs[0].unitId;
          this.spellSlavemasterTargetId = "";
          this.spellSlavemasterMoveTo = null;
        }
        const activeYf = yfs.find((y) => y.unitId === this.spellTargetUnitId) ?? null;
        const cmd = this.spellSlavemasterCommand;
        const combatTargets =
          activeYf && (cmd === "shoot" || cmd === "fight")
            ? this.listSlavemasterCombatTargets(state, ruleset, activeYf.unitId, cmd)
            : [];
        if (
          combatTargets.length > 0 &&
          !combatTargets.some((t) => t.unitId === this.spellSlavemasterTargetId)
        ) {
          this.spellSlavemasterTargetId = combatTargets[0].unitId;
        }
        if (!activeYf) {
          directCommitReady = false;
          directBlockReason = 'No friendly Yoke Fiend within 18.0".';
        } else if ((cmd === "shoot" || cmd === "fight") && combatTargets.length === 0) {
          directCommitReady = false;
          directBlockReason = `[${activeYf.code}] has no legal ${cmd === "shoot" ? "Shoot" : "Fight"} targets right now.`;
        } else if (cmd === "move" && !this.spellSlavemasterMoveTo) {
          directCommitReady = false;
        }
        directCommitLabel = activeYf
          ? cmd === "sacrifice"
            ? `⛓ Sacrifice [${activeYf.code}]`
            : `⛓ Command [${activeYf.code}] (${cmd[0].toUpperCase()}${cmd.slice(1)})`
          : "⛓ Cast Slavemaster";

        const yfChipsHtml =
          yfs.length > 0
            ? yfs
                .map(
                  (y) => `
                <button type="button" class="mini-btn${
                  y.unitId === this.spellTargetUnitId ? " primary-mini" : ""
                }" data-spell-tgt-chip="${escapeHtml(y.unitId)}" data-ft-partner-id="${escapeHtml(
                    y.unitId
                  )}" data-ft-anchor-id="${escapeHtml(profile.id)}">
                  [${escapeHtml(y.code)}] ${escapeHtml(y.name)} (${y.gap3D.toFixed(1)}")
                </button>`
                )
                .join("")
            : `<span class="rs-micro-hint">No live friendly Yoke Fiends within 18.0".</span>`;

        const cmdBtnsHtml = (["move", "shoot", "fight", "sacrifice"] as const)
          .map((c) => {
            const labels = {
              move: "🏃 Move",
              shoot: "🎯 Shoot",
              fight: "🗡 Fight",
              sacrifice: "☠ Sacrifice",
            };
            return `<button type="button" class="mini-btn${
              cmd === c ? " primary-mini" : ""
            }" data-slavemaster-cmd="${c}">${labels[c]}</button>`;
          })
          .join("");

        let cmdTargetHtml = "";
        if (activeYf && (cmd === "shoot" || cmd === "fight")) {
          cmdTargetHtml =
            combatTargets.length > 0
              ? `<div>
                  <label class="field-label" for="act-spell-sm-target">${
                    cmd === "shoot" ? "Ranged Target" : "Melee Target"
                  }</label>
                  <select id="act-spell-sm-target" class="field-input compact-select">
                    ${combatTargets
                      .map(
                        (t) =>
                          `<option value="${escapeHtml(t.unitId)}" ${
                            t.unitId === this.spellSlavemasterTargetId ? "selected" : ""
                          }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)} (${escapeHtml(
                            t.weaponLabel
                          )})</option>`
                      )
                      .join("")}
                  </select>
                </div>`
              : `<div class="act-screen-warn">[${escapeHtml(
                  activeYf.code
                )}] has no legal ${cmd === "shoot" ? "Shoot" : "Fight"} targets.</div>`;
        } else if (activeYf && cmd === "move") {
          cmdTargetHtml = this.spellSlavemasterMoveTo
            ? `<div class="rs-micro-hint">✓ Move destination staged: (${this.spellSlavemasterMoveTo.x.toFixed(
                1
              )}", ${this.spellSlavemasterMoveTo.y.toFixed(1)}") — click board to adjust.</div>`
            : `<div class="rs-micro-hint">📍 Click a spot on the board within ${activeYf.move}" of [${escapeHtml(
                activeYf.code
              )}] to stage its Move.</div>`;
        }

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_slavemaster">
            <div class="field-label">1. Select Friendly Yoke Fiend (≤18.0")</div>
            <div class="act-spell-chip-row">${yfChipsHtml}</div>
            <div class="field-label">2. Command</div>
            <div class="act-spell-chip-row">${cmdBtnsHtml}</div>
            ${cmdTargetHtml}
          </div>
        `;
      } else if (canonSpellId === "up_entropysarrow") {
        const deferOk = econ.deferStatus.enabled || act.refereeOverride;
        directCommitReady = deferOk;
        directBlockReason = !deferOk
          ? econ.deferStatus.reason ?? "Entropy's Arrow must be your first ACTION."
          : null;
        directCommitLabel = "⏳ Cast Entropy's Arrow (Defer)";
        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_entropysarrow">
            <div class="rs-micro-hint">
              ${
                isFreeByBrandOfMoloch
                  ? "🔥 FREE via Brand of Moloch"
                  : `Cost 2 ${fuelWord}`
              } • Must be first ACTION: immediately ends [${escapeHtml(
                profile.code
              )}]'s Activation and moves it to ⏳ Deferred (activates at end of Turn).
            </div>
          </div>
        `;
      } else if (canonSpellId === "up_exquisitepain") {
        const targets = this.listExquisitePainTargets(state, ruleset, profile.id);
        if (
          targets.length > 0 &&
          !targets.some((t) => t.unitId === this.spellTargetUnitId)
        ) {
          this.spellTargetUnitId = targets[0].unitId;
        }
        const activeTgt =
          targets.find((t) => t.unitId === this.spellTargetUnitId) ?? null;
        if (!activeTgt) {
          directCommitReady = false;
          directBlockReason = "No live target in 2.5D Line of Sight.";
        }
        const effFid =
          resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ?? "";
        const isLustCaster =
          /lust/i.test(effFid) ||
          /lust/i.test(state.rosters[profile.side].faction ?? "");
        const showVetiti = Boolean(
          activeTgt &&
            activeTgt.isFriendly &&
            !activeTgt.isSelf &&
            isLustCaster &&
            resolvedTier >= 2
        );
        const tierPillsHtml = isFreeByBrandOfMoloch
          ? `<span class="cbt-joint-rule-pill is-concentrated">🔥 FREE [Tier 3 — +3 Blood]</span>`
          : ([1, 2, 3] as const)
              .map(
                (t) =>
                  `<button type="button" class="mini-btn${
                    resolvedTier === t ? " primary-mini" : ""
                  }" data-spell-tier="${t}">Tier ${t} (+${t} 🩸)</button>`
              )
              .join("");

        directCommitLabel = activeTgt
          ? showVetiti && this.spellExquisiteUseVetiti
            ? `✦ Cast on [${activeTgt.code}] (+1 🩸 / +1 Sin)`
            : `✦ Cast on [${activeTgt.code}] (+${resolvedTier} 🩸)`
          : "✦ Cast Exquisite Pain";

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_exquisitepain">
            <div class="act-spell-chip-row">${tierPillsHtml}</div>
            <label class="field-label" for="act-spell-target-select">Target in 2.5D LoS (or click on board)</label>
            <select id="act-spell-target-select" class="field-input compact-select">
              ${
                targets.length > 0
                  ? targets
                      .map(
                        (t) =>
                          `<option value="${escapeHtml(t.unitId)}" ${
                            t.unitId === this.spellTargetUnitId ? "selected" : ""
                          }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)}${
                            t.isSelf ? " (Self)" : t.isFriendly ? " (Ally)" : " (Enemy)"
                          }</option>`
                      )
                      .join("")
                  : `<option value="">No targets in LoS</option>`
              }
            </select>
            ${
              showVetiti
                ? `<label class="checkbox-row">
                    <input type="checkbox" id="act-spell-vetiti-toggle" ${
                      this.spellExquisiteUseVetiti ? "checked" : ""
                    } />
                    <span>Vetiti Voluptas (Lust): place 1 Blood on [${escapeHtml(
                      activeTgt!.code
                    )}] &amp; gain +1 Sin on [${escapeHtml(profile.code)}]</span>
                  </label>`
                : ""
            }
          </div>
        `;
      } else if (canonSpellId === "up_covetedposition") {
        const targets = listCovetedPositionTargets(state, ruleset, profile.id);
        if (
          targets.length > 0 &&
          !targets.some((t) => t.unitId === this.spellTargetUnitId)
        ) {
          this.spellTargetUnitId = targets[0].unitId;
        }
        const activeTgt =
          targets.find((t) => t.unitId === this.spellTargetUnitId) ?? null;
        if (!activeTgt) {
          directCommitReady = false;
          directBlockReason =
            'No eligible model (≤12.0", 2.5D LoS, >1.0" from all other models).';
        }
        directCommitLabel = activeTgt
          ? `🌀 Swap Places with [${activeTgt.code}]`
          : "🌀 Cast Coveted Position";
        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_covetedposition">
            <div class="field-label">Target ≤12.0" in LoS &amp; Isolated &gt;1.0" (click chip or board)</div>
            <div class="act-spell-chip-row">
              ${
                targets.length > 0
                  ? targets
                      .map(
                        (t) => `
                      <button type="button" class="mini-btn${
                        t.unitId === this.spellTargetUnitId ? " primary-mini" : ""
                      }" data-spell-tgt-chip="${escapeHtml(t.unitId)}" data-ft-partner-id="${escapeHtml(
                          t.unitId
                        )}" data-ft-anchor-id="${escapeHtml(profile.id)}">
                        [${escapeHtml(t.code)}] ${escapeHtml(t.name)} (${t.gapInches.toFixed(1)}")
                      </button>`
                      )
                      .join("")
                  : `<span class="rs-micro-hint">No isolated targets within 12.0" in LoS.</span>`
              }
            </div>
          </div>
        `;
      } else if (canonSpellId === "up_whatisyoursismine") {
        const targets = listWhatIsYoursIsMineTargets(state, ruleset, profile.id);
        if (
          targets.length > 0 &&
          !targets.some((t) => t.unitId === this.spellTargetUnitId)
        ) {
          this.spellTargetUnitId = targets[0].unitId;
          this.spellTransferSeedKey = "";
        }
        const activeTgt =
          targets.find((t) => t.unitId === this.spellTargetUnitId) ?? null;
        const seedKey = activeTgt
          ? `wyim:${activeTgt.unitId}:${resolvedTier}:${activeTgt.available.blood}:${activeTgt.available.blessing}:${activeTgt.available.sin}`
          : "";
        if (activeTgt && this.spellTransferSeedKey !== seedKey) {
          this.spellTransferSeedKey = seedKey;
          const counts: Record<"blood" | "blessing" | "sin" | "infection", number> = {
            blood: 0,
            blessing: 0,
            sin: 0,
            infection: 0,
          };
          let rem = resolvedTier;
          const prio: Array<"blessing" | "sin" | "blood"> =
            activeTgt.side === profile.side
              ? ["blood", "sin", "blessing"]
              : ["blessing", "sin", "blood"];
          for (const mk of prio) {
            if (rem <= 0) break;
            const take = Math.min(rem, activeTgt.available[mk]);
            counts[mk] = take;
            rem -= take;
          }
          this.spellTransferCounts = { [activeTgt.unitId]: counts };
        }
        const curCounts = activeTgt
          ? this.spellTransferCounts[activeTgt.unitId] ?? {
              blood: 0,
              blessing: 0,
              sin: 0,
              infection: 0,
            }
          : { blood: 0, blessing: 0, sin: 0, infection: 0 };
        const totalSelected =
          curCounts.blood + curCounts.blessing + curCounts.sin;
        if (!activeTgt) {
          directCommitReady = false;
          directBlockReason =
            "No model in 2.5D LoS carrying transferable Blood, Blessing, or Sin.";
        } else if (totalSelected <= 0) {
          directCommitReady = false;
        }
        const tierPillsHtml = isFreeByBrandOfMoloch
          ? `<span class="cbt-joint-rule-pill is-concentrated">🔥 FREE [Tier 3 — up to 3 markers]</span>`
          : ([1, 2, 3] as const)
              .map(
                (t) =>
                  `<button type="button" class="mini-btn${
                    resolvedTier === t ? " primary-mini" : ""
                  }" data-spell-tier="${t}">Tier ${t} (≤${t})</button>`
              )
              .join("");
        const steppersHtml = activeTgt
          ? (
              [
                { k: "blood" as const, lbl: "🩸 Blood" },
                { k: "blessing" as const, lbl: "✨ Blessing" },
                { k: "sin" as const, lbl: "😈 Sin" },
              ] as const
            )
              .map(({ k, lbl }) => {
                const avail = activeTgt.available[k];
                const val = curCounts[k];
                const canInc = val < avail && totalSelected < resolvedTier;
                return `
                  <span class="act-spell-stepper-chip" title="${escapeHtml(
                    k === "blood" && activeTgt.bloodBlockedReason
                      ? activeTgt.bloodBlockedReason
                      : `Available: ${avail}`
                  )}">
                    <span>${lbl}</span>
                    <button type="button" class="step-btn" data-transfer-unit="${escapeHtml(
                      activeTgt.unitId
                    )}" data-transfer-mk="${k}" data-transfer-delta="-1" ${
                  val <= 0 ? "disabled" : ""
                }>−</button>
                    <strong>${val}/${avail}</strong>
                    <button type="button" class="step-btn" data-transfer-unit="${escapeHtml(
                      activeTgt.unitId
                    )}" data-transfer-mk="${k}" data-transfer-delta="1" ${
                  !canInc ? "disabled" : ""
                }>+</button>
                  </span>
                `;
              })
              .join("")
          : "";
        directCommitLabel = activeTgt
          ? `✦ Transfer ${totalSelected} Marker${totalSelected === 1 ? "" : "s"} from [${activeTgt.code}]`
          : "✦ Cast What is Yours is Mine";

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_whatisyoursismine">
            <div class="act-spell-chip-row">${tierPillsHtml}</div>
            <label class="field-label" for="act-spell-target-select">Target in 2.5D LoS (never Infection)</label>
            <select id="act-spell-target-select" class="field-input compact-select">
              ${
                targets.length > 0
                  ? targets
                      .map(
                        (t) =>
                          `<option value="${escapeHtml(t.unitId)}" ${
                            t.unitId === this.spellTargetUnitId ? "selected" : ""
                          }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)} (🩸${t.available.blood} ✨${t.available.blessing} 😈${t.available.sin})</option>`
                      )
                      .join("")
                  : `<option value="">No eligible targets in LoS</option>`
              }
            </select>
            ${
              activeTgt
                ? `<div class="act-spell-chip-row">${steppersHtml}</div>`
                : ""
            }
            ${
              activeTgt?.bloodBlockedReason
                ? `<div class="rs-micro-hint">⚠ ${escapeHtml(
                    activeTgt.bloodBlockedReason
                  )}</div>`
                : ""
            }
          </div>
        `;
      } else if (canonSpellId === "up_greedyhearts") {
        const donors = collectGreedyHeartsEligibleDonors(
          state,
          ruleset,
          profile.id
        );
        const seedKey = `gh:${donors
          .map(
            (d) =>
              `${d.unitId}:${d.available.blood},${d.available.blessing},${d.available.infection},${d.available.sin}`
          )
          .join("|")}`;
        if (this.spellTransferSeedKey !== seedKey) {
          this.spellTransferSeedKey = seedKey;
          const nextMap: Record<
            string,
            Record<"blood" | "blessing" | "sin" | "infection", number>
          > = {};
          for (const d of donors) {
            nextMap[d.unitId] = { blood: 0, blessing: 0, sin: 0, infection: 0 };
          }
          let rem = 6;
          for (const mk of ["blessing", "sin", "infection", "blood"] as const) {
            for (const d of donors) {
              if (rem <= 0) break;
              const take = Math.min(rem, d.available[mk]);
              nextMap[d.unitId][mk] = take;
              rem -= take;
            }
          }
          this.spellTransferCounts = nextMap;
        }
        let totalSelected = 0;
        for (const d of donors) {
          const c = this.spellTransferCounts[d.unitId];
          if (c) totalSelected += c.blood + c.blessing + c.sin + c.infection;
        }
        if (donors.length === 0) {
          directCommitReady = false;
          directBlockReason =
            'No model within 3.0" meets the Weregild Threshold with transferable markers.';
        } else if (totalSelected <= 0) {
          directCommitReady = false;
        }
        directCommitLabel = `✦ Seize ${totalSelected}/6 Markers`;
        const rowsHtml =
          donors.length > 0
            ? donors
                .map((d) => {
                  const c = this.spellTransferCounts[d.unitId] ?? {
                    blood: 0,
                    blessing: 0,
                    sin: 0,
                    infection: 0,
                  };
                  const mkBtns = (
                    [
                      { k: "blessing" as const, lbl: "✨" },
                      { k: "sin" as const, lbl: "😈" },
                      { k: "infection" as const, lbl: "☣" },
                      { k: "blood" as const, lbl: "🩸" },
                    ] as const
                  )
                    .filter(({ k }) => d.available[k] > 0)
                    .map(({ k, lbl }) => {
                      const val = c[k];
                      const canInc = val < d.available[k] && totalSelected < 6;
                      return `
                        <span class="act-spell-stepper-chip">
                          <span>${lbl}</span>
                          <button type="button" class="step-btn" data-transfer-unit="${escapeHtml(
                            d.unitId
                          )}" data-transfer-mk="${k}" data-transfer-delta="-1" ${
                        val <= 0 ? "disabled" : ""
                      }>−</button>
                          <strong>${val}/${d.available[k]}</strong>
                          <button type="button" class="step-btn" data-transfer-unit="${escapeHtml(
                            d.unitId
                          )}" data-transfer-mk="${k}" data-transfer-delta="1" ${
                        !canInc ? "disabled" : ""
                      }>+</button>
                        </span>
                      `;
                    })
                    .join("");
                  return `
                    <div class="act-spell-gh-row">
                      <strong>[${escapeHtml(d.code)}] ${escapeHtml(d.name)}</strong>
                      <div class="act-spell-chip-row">${mkBtns}</div>
                    </div>
                  `;
                })
                .join("")
            : `<span class="rs-micro-hint">No Weregild-qualifying models within 3.0" with markers.</span>`;

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_greedyhearts">
            <div class="field-label">Weregild-Qualifying Models ≤3.0" (Selected ${totalSelected}/6)</div>
            ${rowsHtml}
          </div>
        `;
      } else if (canonSpellId === "up_calloftheflesh") {
        directCommitLabel = "✦ Cast Call of the Flesh (Ends Activation)";
        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_calloftheflesh">
            <div class="rs-micro-hint">
              ${
                isFreeByBrandOfMoloch
                  ? "🔥 FREE via Brand of Moloch"
                  : `Cost 2 ${fuelWord}`
              } • Immediately ends [${escapeHtml(
                profile.code
              )}]'s Activation &amp; compels opponent's next Activation to Move/Charge/Retreat toward [${escapeHtml(
                profile.code
              )}] (cannot attack [${escapeHtml(profile.code)}] this Turn).
            </div>
          </div>
        `;
      } else if (canonSpellId === "up_uncaringgluttony") {
        const targets = listUncaringGluttonyTargets(state, ruleset, profile.id);
        if (
          targets.length > 0 &&
          !targets.some((t) => t.unitId === this.spellTargetUnitId)
        ) {
          this.spellTargetUnitId = targets[0].unitId;
          this.spellGluttonyEquipmentId =
            targets[0].eligibleEquipment[0]?.id ?? "";
        }
        const activeTgt =
          targets.find((t) => t.unitId === this.spellTargetUnitId) ?? null;
        if (
          activeTgt &&
          !activeTgt.eligibleEquipment.some(
            (e) => e.id === this.spellGluttonyEquipmentId
          )
        ) {
          this.spellGluttonyEquipmentId =
            activeTgt.eligibleEquipment[0]?.id ?? "";
        }
        const activeEq = activeTgt?.eligibleEquipment.find(
          (e) => e.id === this.spellGluttonyEquipmentId
        );
        if (!activeTgt || !activeEq) {
          directCommitReady = false;
          directBlockReason =
            "No unactivated enemy model carries an eligible Equipment item.";
        }
        directCommitLabel =
          activeTgt && activeEq
            ? `✦ Chew ${activeEq.name} on [${activeTgt.code}]`
            : "✦ Cast Uncaring Gluttony";

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_uncaringgluttony">
            <label class="field-label" for="act-spell-target-select">Unactivated Enemy Model</label>
            <select id="act-spell-target-select" class="field-input compact-select">
              ${
                targets.length > 0
                  ? targets
                      .map(
                        (t) =>
                          `<option value="${escapeHtml(t.unitId)}" ${
                            t.unitId === this.spellTargetUnitId ? "selected" : ""
                          }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)} (${
                            t.eligibleEquipment.length
                          } Equipment)</option>`
                      )
                      .join("")
                  : `<option value="">No eligible unactivated enemies</option>`
              }
            </select>
            ${
              activeTgt
                ? `
                  <label class="field-label" for="act-spell-gluttony-eq">Strict Equipment Item to Disable</label>
                  <select id="act-spell-gluttony-eq" class="field-input compact-select">
                    ${activeTgt.eligibleEquipment
                      .map(
                        (eq) =>
                          `<option value="${escapeHtml(eq.id)}" ${
                            eq.id === this.spellGluttonyEquipmentId ? "selected" : ""
                          }>${escapeHtml(eq.name)}</option>`
                      )
                      .join("")}
                  </select>
                `
                : ""
            }
          </div>
        `;
      } else if (canonSpellId === "up_goeticportal") {
        const abductables = listGoeticPortalAbductableEnemies(
          state,
          ruleset,
          profile.id
        );
        const hasAbductables = abductables.length > 0;
        const needsAbductSpot =
          Boolean(this.spellPortalDestPos) &&
          hasAbductables &&
          Boolean(this.spellPortalAbductUnitId);
        if (!this.spellPortalDestPos) {
          directCommitReady = false;
        } else if (needsAbductSpot && !this.spellPortalAbductDestPos) {
          directCommitReady = false;
        }
        const fallMin = ruleset.movement.fallMinDropInches ?? 3.0;
        const fallCueHtml =
          this.spellPortalAbductDestPos &&
          this.spellPortalAbductDropInches >= fallMin - 1e-4
            ? `<span class="act-risky-pill">⚠ Fall ${this.spellPortalAbductDropInches.toFixed(
                1
              )}"!</span>`
            : this.spellPortalAbductDestPos &&
              this.spellPortalAbductDropInches > 0.05
            ? `<span class="rs-micro-hint">↓ Drop ${this.spellPortalAbductDropInches.toFixed(
                1
              )}"</span>`
            : "";
        directCommitLabel = "✦ Commit Goetic Portal";

        const stage1Summary = this.spellPortalDestPos
          ? `<div class="rs-micro-hint">✓ Stage 1 Warlock Spot: (${this.spellPortalDestPos.x.toFixed(
              1
            )}", ${this.spellPortalDestPos.y.toFixed(1)}", Z ${this.spellPortalDestPos.z.toFixed(
              1
            )}") <button type="button" id="act-portal-repick-warlock" class="mini-btn">↺ Re-pick</button></div>`
          : `<div class="rs-micro-hint">📍 Stage 1: Click a standable spot inside the 6.0" ring on the board.</div>`;

        const stage2Html =
          this.spellPortalDestPos && hasAbductables
            ? `
              <label class="field-label" for="act-portal-abduct-select">Stage 2: Optional ≤32mm Enemy Abduction (started ≤1.0")</label>
              <select id="act-portal-abduct-select" class="field-input compact-select">
                ${abductables
                  .map(
                    (a) =>
                      `<option value="${escapeHtml(a.unitId)}" ${
                        a.unitId === this.spellPortalAbductUnitId ? "selected" : ""
                      }>Abduct [${escapeHtml(a.code)}] ${escapeHtml(a.name)} (${
                        a.baseMm
                      }mm)</option>`
                  )
                  .join("")}
                <option value="" ${
                  this.spellPortalAbductUnitId === "" ? "selected" : ""
                }>None — Teleport Solo</option>
              </select>
              ${
                this.spellPortalAbductUnitId
                  ? this.spellPortalAbductDestPos
                    ? `<div class="rs-micro-hint">✓ Drop spot staged (${this.spellPortalAbductDestPos.x.toFixed(
                        1
                      )}", ${this.spellPortalAbductDestPos.y.toFixed(1)}") ${fallCueHtml}</div>`
                    : `<div class="rs-micro-hint">📍 Click within 1.0" of Warlock's staged spot (over a ledge triggers ⚠ Fall!).</div>`
                  : `<div class="rs-micro-hint">Teleporting solo — ready to commit.</div>`
              }
            `
            : this.spellPortalDestPos
            ? `<div class="rs-micro-hint">No ≤32mm enemy within 1.0" — ready to teleport solo.</div>`
            : "";

        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_goeticportal">
            ${stage1Summary}
            ${stage2Html}
          </div>
        `;
      } else if (isParkedSpell) {
        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="up_undocreation">
            <div class="act-screen-warn">⚠ v0.1 — Undo Creation mutates battlefield terrain (queued for M8C.1).</div>
          </div>
        `;
      } else if (isNonActionSpell) {
        spellDetailHtml = `
          <div class="act-spell-detail-box" data-spell-ui="non_action">
            <div class="rs-micro-hint">${escapeHtml(
              selectedSpellMeta?.usageHint ??
                "Triggered inline inside Combat, Dash, Retreat, or as a Reaction."
            )}</div>
          </div>
        `;
      }

      const customOptionHtml = allowCustomSpell
        ? `<option value="__custom__" ${
            this.selectedSpellId === "__custom__" ? "selected" : ""
          }>Custom Spell...</option>`
        : "";

      const showGenericCostStepper =
        canonSpellId === "__custom__" ||
        isCombatPanelSpell ||
        (!isWiredDirectSpell &&
          !isLeftHandPathSpell &&
          !isParkedSpell &&
          !isNonActionSpell);

      const finalActionBtnHtml = isLeftHandPathSpell
        ? `<button type="button" id="act-spell-arm-lhp" class="action-btn primary-btn compact-btn" ${
            insufficientSin ? "disabled" : ""
          }>🌀 Arm 24" Teleport Ring →</button>`
        : isCombatPanelSpell
        ? `<button type="button" id="act-spell-open-combat" class="action-btn primary-btn compact-btn" ${
            !castCheck.allowed || insufficientSin ? "disabled" : ""
          } title="Arms targeting in Tactical Combat with selected Sin donors">🎯 Aim &amp; Cast in Combat →</button>`
        : isWiredDirectSpell
        ? `<button
            type="button"
            id="act-spell-direct-commit"
            class="action-btn primary-btn compact-btn"
            ${
              !castCheck.allowed ||
              !goeticCastCheck.canCast ||
              insufficientSin ||
              !directCommitReady
                ? "disabled"
                : ""
            }
          >${escapeHtml(directCommitLabel)}</button>`
        : canonSpellId === "__custom__"
        ? `<button
            type="button"
            id="act-spell-commit"
            class="action-btn primary-btn compact-btn"
            ${!castCheck.allowed || insufficientSin ? "disabled" : ""}
          >
            ✦ Cast (${castCheck.currentCount}/${
            castCheck.maxAllowed >= 99 ? "∞" : castCheck.maxAllowed
          })
          </button>`
        : "";

      const warnText = !castCheck.allowed
        ? castCheck.lockReason ??
          `Already cast ${castCheck.currentCount}/${castCheck.maxAllowed} times this activation.`
        : !goeticCastCheck.canCast
        ? goeticCastCheck.reason
        : directBlockReason;

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>✦ Cast Spell (${
        econ.hasShroudOfBalak
          ? "Shroud of Balak • 2× Action Spell"
          : `Max ${econ.maxCastsPerSpell}/spell`
      })</strong>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>

          <div>
            <label class="field-label" for="act-spell-select">Spell</label>
            <select id="act-spell-select" class="field-input compact-select">
              ${presetSpells
                .map((sp) => {
                  const costLabel =
                    sp.maxCostHint && sp.maxCostHint > sp.costHint
                      ? `${sp.costHint}-${sp.maxCostHint} ${fuelWord}`
                      : `${sp.costHint} ${fuelWord}`;
                  const hintSuffix = sp.usageHint
                    ? ` • ${sp.usageHint}`
                    : "";
                  return `<option value="${escapeHtml(sp.id)}" ${
                    sp.id === this.selectedSpellId ? "selected" : ""
                  }>${escapeHtml(sp.name)} (${escapeHtml(costLabel)}${escapeHtml(
                    hintSuffix
                  )}) [${sp.castsThisActivation}/${
                    sp.maxCastsPerActivation >= 99
                      ? "∞"
                      : sp.maxCastsPerActivation
                  }]</option>`;
                })
                .join("")}
              ${customOptionHtml}
            </select>
            ${
              selectedSpellMeta?.usageHint
                ? `<div class="rs-micro-hint">${escapeHtml(
                    selectedSpellMeta.usageHint
                  )}</div>`
                : ""
            }
          </div>

          ${
            allowCustomSpell && this.selectedSpellId === "__custom__"
              ? `<input type="text" id="act-spell-custom" class="field-input compact-input" placeholder="Spell name..." value="${escapeHtml(
                  this.customSpellName
                )}" />`
              : ""
          }

          ${spellDetailHtml}

          ${donorChipsHtml}

          <div class="assist-mod-row">
            ${
              showGenericCostStepper
                ? `
                  <span class="assist-mod-lbl">${escapeHtml(fuelWord)} Cost</span>
                  <div class="stepper-inline">
                    <button type="button" id="act-spell-cost-dec" class="step-btn" ${
                      this.spellSinCost <= 0 ? "disabled" : ""
                    }>−</button>
                    <strong>${this.spellSinCost} ${escapeHtml(fuelWord)}</strong>
                    <button type="button" id="act-spell-cost-inc" class="step-btn" ${
                      this.spellSinCost >= 6 ? "disabled" : ""
                    }>+</button>
                  </div>
                `
                : `<span class="assist-mod-lbl">${
                    isFreeByBrandOfMoloch
                      ? "🔥 FREE [MAX]"
                      : `${effectiveFuelCost} ${escapeHtml(fuelWord)}`
                  }</span>`
            }
            ${finalActionBtnHtml}
          </div>
          ${
            warnText
              ? `<div class="act-screen-warn">${escapeHtml(warnText)}</div>`
              : ""
          }
        </div>
      `;
    }

    // 5. DEFER (ENTROPY'S ARROW) POPOVER
    if (this.openPopover === "defer") {
      const sinDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      const totalDeferSin = sinDonors.reduce((s, d) => s + d.sinCount, 0);
      this.deferSinAlloc = clampManualSinAllocation(
        sinDonors,
        2,
        this.deferSinAlloc
      );
      const deferSinReady =
        !this.deferSpendSin ||
        (totalDeferSin >= 2 &&
          isSinAllocationComplete(sinDonors, 2, this.deferSinAlloc));

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>⏳ Defer Activation (Entropy's Arrow)</strong>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="act-defer-spend" ${
              this.deferSpendSin && totalDeferSin >= 2 ? "checked" : ""
            } ${totalDeferSin < 2 ? "disabled" : ""} />
            <span>Spend 2 Sin Markers (Entropy's Arrow)</span>
          </label>
          ${
            this.deferSpendSin && totalDeferSin >= 2
              ? renderSinDonorChipsHtml({
                  groupKey: "act-defer-sin",
                  donors: sinDonors,
                  cost: 2,
                  allocation: this.deferSinAlloc,
                  compact: true,
                })
              : ""
          }
          <div class="act-pop-foot">
            <span class="rs-micro-hint">Slides [${escapeHtml(
              profile.code
            )}] to ⏳ Deferred slot without marking Activated.</span>
            <button type="button" id="act-defer-commit" class="action-btn brass-btn compact-btn" ${
              !deferSinReady ? "disabled" : ""
            }>
              ⏳ Confirm Defer
            </button>
          </div>
        </div>
      `;
    }

    // 6. END ACTIVATION — CROWN OF HELLFIRE / SEARING FLAMES PROMPT
    if (this.openPopover === "end_searing") {
      const targets = evaluateEndOfActivationSearingFlames(
        state,
        ruleset,
        profile.id
      );
      const rows = targets
        .map((t) => {
          const checked = this.searingCheckedEnemyIds.has(t.unitId);
          return `
            <label class="act-target-row ${checked ? "checked" : ""}">
              <input type="checkbox" data-searing-tgt="${escapeHtml(
                t.unitId
              )}" ${checked ? "checked" : ""} />
              <span class="act-tgt-main">
                <strong>[${escapeHtml(t.code)}] ${escapeHtml(t.name)}</strong>
                <span class="act-tgt-meta">${t.gap3D.toFixed(2)}"${
            t.negatesFire
              ? ` • 🛡 ${escapeHtml(t.negateReason ?? "NEGATE FIRE")}`
              : " • +1 Blood"
          }</span>
              </span>
            </label>
          `;
        })
        .join("");

      return `
        <div class="act-sub-popover">
          <div class="act-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <strong>🔥 Searing Flames (Crown of Hellfire): Enemies ≤1"</strong>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" data-close-pop class="mini-btn">✕</button>
            </div>
          </div>
          <div class="act-targets-list">${rows}</div>
          <div class="act-pop-foot">
            <button type="button" id="act-searing-skip" class="action-btn ghost-btn compact-btn">
              Skip &amp; End Activation
            </button>
            <button type="button" id="act-searing-apply" class="action-btn danger-btn compact-btn">
              🔥 Apply +1 Blood &amp; End Activation
            </button>
          </div>
        </div>
      `;
    }

    return "";
  }

  private renderActiveUnitBar(profile: UnitProfile): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    const u = state.units[profile.id];
    if (!act || !u) return;

    const econ = evaluateActivationEconomy(state, ruleset, profile.id, {
      isClimbPromptOpen: this.callbacks.isClimbPromptOpen(),
    });
    if (!econ) return;

    const hooks = evaluateStartOfActivationHooks(state, ruleset, profile.id);
    const forced = this.store.getForcedMoveConfig();

    // 1. Start-of-Activation & Down Decision Strip
    const stripParts: string[] = [];

    if (act.downDecision === "pending") {
      const rosterFaction = state.rosters[profile.side].faction;
      const freeStandInnate = unitStandsUpWithoutPenalty(
        profile,
        ruleset.catalog
      );
      const pinBlock = evaluateStartingDownStandUpBlock(
        state,
        ruleset,
        profile.id
      );
      const overrideOn = this.store.getRefereeOverride();
      const fullMove = computeStandardMoveAllowance(
        profile,
        false,
        false,
        ruleset.catalog,
        state,
        ruleset
      );
      const halfMove = computeStandardMoveAllowance(
        profile,
        true,
        false,
        ruleset.catalog,
        state,
        ruleset
      );
      const halfDash = computeDashMoveAllowance(
        profile,
        ruleset,
        true,
        rosterFaction,
        false,
        state
      );
      const standHalfDisabled = pinBlock.blocked;
      const standFreeDisabled = pinBlock.blocked && !overrideOn;
      const standFreeLabel =
        pinBlock.blocked && overrideOn
          ? "🔓 Override Stand Up"
          : freeStandInnate
          ? `Free Stand Up (${fullMove}")`
          : "Free Stand Up";
      stripParts.push(`
        <div class="act-down-prompt ${pinBlock.blocked ? "is-pinned-down" : ""}">
          <span>⬇ <strong>STARTING DOWN:</strong></span>
          ${
            pinBlock.blocked && pinBlock.badgeText
              ? `<span class="act-risky-pill act-down-pin-pill" title="${escapeHtml(
                  pinBlock.reason ?? pinBlock.badgeText
                )}">${escapeHtml(pinBlock.badgeText)}</span>`
              : ""
          }
          ${
            freeStandInnate
              ? ""
              : `<button type="button" id="act-stand-half" class="mini-btn ${
                  pinBlock.blocked ? "" : "primary-mini"
                }" ${standHalfDisabled ? "disabled" : ""} title="${escapeHtml(
                  pinBlock.blocked
                    ? pinBlock.reason ?? "Standing up is blocked."
                    : `Clears Down and halves Move (${halfMove}"), Retreat, Dash (${halfDash}"), and Charge total for this Activation`
                )}">
                  Stand Up (½ Move: ${halfMove}")
                </button>`
          }
          <button type="button" id="act-stand-free" class="mini-btn ${
            !pinBlock.blocked && freeStandInnate ? "primary-mini" : ""
          }" ${standFreeDisabled ? "disabled" : ""} title="${escapeHtml(
        pinBlock.blocked
          ? overrideOn
            ? `Referee Override: Stand Up despite ${pinBlock.badgeText ?? "Pin"}`
            : pinBlock.reason ?? "Standing up is blocked."
          : `Clears Down without halving Move (${
              freeStandInnate
                ? "Relentless / Nimble innate 100% Stand-Up"
                : "Skill / Castigator / Effect"
            })`
      )}">
            ${standFreeLabel}
          </button>
          <button type="button" id="act-stay-down" class="mini-btn ${
            pinBlock.blocked ? "primary-mini" : ""
          }" title="Remain Down (0&quot; Move allowance, −1 DICE on Action rolls)">
            Stay Down (0")
          </button>
        </div>
      `);
    }

    if (act.dashFailedEndPending || act.reloadEndPending) {
      stripParts.push(`
        <div class="act-failed-risky-banner">
          <strong>🛑 ACTIVATION ENDED — ${
            act.reloadEndPending ? "RELOAD COMPLETED" : "FAILED RISKY ROLL"
          }</strong>
          <button type="button" id="act-commit-failed-end" class="mini-btn danger-mini">
            ⏹ End Activation Now
          </button>
        </div>
      `);
    }

    if (act.divingChargeBonusPending) {
      stripParts.push(
        `<span class="act-hook-done" title="Diving Charge Passed — +1 DICE armed for next Melee Attack this Activation">🦅 Diving Charge (+1D Next Melee)</span>`
      );
    }

    const stagedMove = this.store.getStagedMove();
    const stagedEval =
      stagedMove &&
      (stagedMove.unitId === profile.id ||
        stagedMove.unitId === act.fireteamPartnerId)
        ? evaluateStagedMoveGhost({
            store: this.store,
            staged: stagedMove,
            shiftBypass: false,
          })
        : null;

    if (
      stagedMove &&
      (stagedMove.unitId === profile.id ||
        stagedMove.unitId === act.fireteamPartnerId)
    ) {
      if (stagedMove.awaitingDashUnlock) {
        const tailDist = stagedEval
          ? stagedEval.effectiveMoveDist.toFixed(1)
          : "—";
        const stagedDashOdds = computeDashPromptOdds(state, ruleset, profile.id);
        stripParts.push(`
          <div class="act-staged-move-bar awaiting-dash">
            <span>📍 <strong>Dash Tail (${tailDist}")</strong> — Roll Dash to unlock 1-click confirm</span>
            <button type="button" id="act-staged-roll-dash" class="mini-btn primary-mini" title="Open Risky Dash roll (${formatSignedInt(
              stagedDashOdds.diceMod
            )}D • Pass ${stagedDashOdds.passPct}) at current safe position">💨 Roll Dash (Risky ${
              stagedDashOdds.passPct
            })</button>
            <button type="button" id="act-staged-cancel" class="mini-btn" title="Clear parked Dash tail (Esc)">✕ Cancel Move</button>
          </div>
        `);
      } else {
        const actionWord = resolveStagedMoveActionWord(stagedMove);
        const stopDist = stagedEval
          ? stagedEval.clampedEffectiveDist.toFixed(1)
          : stagedMove.maxMoveInches.toFixed(1);
        const scoutSuffix =
          stagedEval && stagedEval.isClamped
            ? ` • Scout ${stagedEval.effectiveMoveDist.toFixed(1)}"`
            : "";

        // Deliverable 4: Detect >= 3.0" Diving Charge eligibility on staged Charge move
        let divingChargeToggleHtml = "";
        if (
          stagedEval &&
          (stagedMove.dragMode === "charge" || act.movementSlot === "charge")
        ) {
          const minDiveDrop =
            ruleset.movement.divingChargeMinDropInches ??
            ruleset.movement.fallMinDropInches ??
            3.0;
          const fe = stagedEval.fallEvents[0] ?? null;
          const dropInches = fe
            ? fe.dropInches
            : stagedMove.startZ - stagedEval.landingZ;
          if (dropInches >= minDiveDrop - 1e-4) {
            const diveElig = checkDivingChargeEligibility(
              state,
              ruleset,
              stagedMove.unitId,
              {
                dropInches,
                fallLandingPos: fe?.fallLandingPos ?? stagedEval.landingPos,
                fallLandingZ: fe?.fallLandingZ ?? stagedEval.landingZ,
                chargerRot: stagedMove.desiredRot,
                forceChargeContext: true,
              }
            );
            if (diveElig.eligible) {
              const diveOn = stagedMove.preferDivingCharge !== false;
              const failDesc = diveElig.isPerchedFlyer
                ? "Taken Down (FLYING skips Fall Injury) on Fail. Turn OFF for Normal Fly (No Roll)."
                : "Taken Down + Fall Injury on Fail. Turn OFF for normal non-Risky Jump-Down Charge.";
              divingChargeToggleHtml = `
                <button
                  type="button"
                  id="act-staged-diving-toggle"
                  class="mini-chip act-diving-toggle ${diveOn ? "active" : ""}"
                  title="Toggle Diving Charge (v1.1 Rulebook p. 22): Risky Roll → +1D Next Melee &amp; Skip Fall Injury on Pass; ${failDesc}"
                >
                  🦅 Diving Charge (${dropInches.toFixed(1)}" Drop • ${
                diveOn
                  ? "ON: Risky → +1D Melee"
                  : diveElig.isPerchedFlyer
                  ? "OFF: Normal Fly (No Roll)"
                  : "OFF: Standard Jump-Down"
              })
                </button>
              `;
            }
          }
        }

        let stagedRetreatFreeStrikeHtml = "";
        if (
          actionWord === "Retreat" &&
          econ.engagedEnemies.length > 0 &&
          !act.spellsCastIds.includes("up_shadowwalker")
        ) {
          const stagedFreeStrikers = econ.engagedEnemies.filter((e) => {
            const ep = this.store.findUnitProfile(e.unitId);
            return (
              !ep ||
              !isEnemyBlockedFromFreeStrikeByUnstoppable(
                ep,
                profile,
                ruleset.catalog
              )
            );
          });
          if (stagedFreeStrikers.length > 0) {
            const labels = stagedFreeStrikers.map((e) => {
              const ep = this.store.findUnitProfile(e.unitId);
              const eu = state.units[e.unitId];
              const isDownPen = Boolean(
                eu?.flags.includes("down") &&
                  (!ep || !unitHasGures(ep, ruleset.catalog))
              );
              return isDownPen
                ? `[${escapeHtml(e.code)} ↓ (-1D)]`
                : `[${escapeHtml(e.code)}]`;
            });
            stagedRetreatFreeStrikeHtml = `<span class="act-hook-warn" data-staged-retreat-fs>⚔ Free Strike: ${labels.join(
              ", "
            )}</span>`;
          }
        }

        stripParts.push(`
          <div class="act-staged-move-bar">
            <span>📍 <strong>Staged ${actionWord} (${stopDist}"${scoutSuffix})</strong></span>
            ${stagedRetreatFreeStrikeHtml}
            ${divingChargeToggleHtml}
            <button type="button" id="act-staged-confirm" class="mini-btn primary-mini" title="Commit ${actionWord} to ${stopDist}&quot; stop (Space • Ctrl+Z undoable)">✓ Confirm ${actionWord}</button>
            <button type="button" id="act-staged-cancel" class="mini-btn" title="Clear parked ghost cleanly with zero state mutation (Esc)">✕ Cancel Move</button>
          </div>
        `);
      }
    }

    // Deliverable 3: Hunter Left-Hand Path (2 Sin • 24" Ring) Armed Strip
    const lhpAvail = evaluateLeftHandPathAvailability(state, ruleset, profile.id, {
      stagedMove,
      stagedEval,
    });
    const pickModeNow = this.store.getCanvasPickMode();
    const lhpArmed =
      pickModeNow?.kind === "redeploy_point" &&
      pickModeNow.unitId === profile.id;
    const lhpSinDonors =
      lhpAvail.hasSpell && lhpArmed
        ? getEligibleSinDonors(state, ruleset, profile.side, profile.id)
        : [];
    if (lhpArmed && lhpAvail.hasSpell) {
      if (this.lhpActionKind === "dash" && !lhpAvail.canUseDash && lhpAvail.canUseMove) {
        this.lhpActionKind = "move";
      } else if (
        this.lhpActionKind === "move" &&
        !lhpAvail.canUseMove &&
        lhpAvail.canUseDash
      ) {
        this.lhpActionKind = "dash";
      }
      const lhpRec = reconcileSinDonorQueue(
        lhpSinDonors,
        LEFT_HAND_PATH_SIN_COST,
        this.lhpSinAlloc,
        this.lhpSinQueue.donorOrder,
        this.lhpSinQueue.autoFilledCount
      );
      this.lhpSinAlloc = lhpRec.allocation;
      this.lhpSinQueue = {
        donorOrder: lhpRec.donorOrder,
        autoFilledCount: lhpRec.autoFilledCount,
      };
      const useDash = this.lhpActionKind === "dash";
      const preSpent = useDash
        ? lhpAvail.preTeleportDashSpent
        : lhpAvail.preTeleportMoveSpent;
      const curRem = useDash
        ? lhpAvail.remainingDashInches
        : lhpAvail.remainingMoveInches;
      const postRem = Math.max(0, Number((curRem - preSpent).toFixed(1)));

      const modeToggleHtml = `
        <div class="segmented-group act-lhp-mode-seg">
          <button
            type="button"
            class="seg-btn ${!useDash ? "active" : ""}"
            data-lhp-kind="move"
            ${!lhpAvail.canUseMove ? "disabled" : ""}
            title="Cast Left-Hand Path during Move ACTION (${lhpAvail.remainingMoveInches.toFixed(
              1
            )}&quot; remaining)"
          >Using: Move (${lhpAvail.remainingMoveInches.toFixed(1)}")</button>
          <button
            type="button"
            class="seg-btn ${useDash ? "active" : ""}"
            data-lhp-kind="dash"
            ${!lhpAvail.canUseDash ? "disabled" : ""}
            title="${
              lhpAvail.canUseDash
                ? `Cast Left-Hand Path during Dash ACTION (${lhpAvail.remainingDashInches.toFixed(
                    1
                  )}" remaining)`
                : "Roll & pass Dash (Risky) first to unlock Dash teleporting"
            }"
          >Using: Dash${
            lhpAvail.canUseDash
              ? ` (${lhpAvail.remainingDashInches.toFixed(1)}")`
              : " (Locked)"
          }</button>
        </div>
      `;

      const preSpentHint =
        preSpent > 0.01
          ? `<span class="rs-micro-hint">Mid-${useDash ? "Dash" : "Move"} (${preSpent.toFixed(
              1
            )}" spent → ${postRem.toFixed(1)}" left after teleport)</span>`
          : `<span class="rs-micro-hint">Click terrain within 24" (&gt;1" from enemies) • ${postRem.toFixed(
              1
            )}" ${useDash ? "Dash" : "Move"} left after teleport</span>`;

      stripParts.push(`
        <div class="act-lhp-strip">
          <div class="act-lhp-top">
            <span>🌀 <strong>Left-Hand Path (2 Sin • 24")</strong></span>
            ${modeToggleHtml}
            ${preSpentHint}
            <button type="button" id="act-lhp-cancel" class="mini-btn" title="Cancel Left-Hand Path targeting without spending Sin (Esc)">✕ Cancel (Esc)</button>
          </div>
          ${renderSinDonorChipsHtml({
            groupKey: "act-lhp-sin",
            donors: lhpSinDonors,
            cost: LEFT_HAND_PATH_SIN_COST,
            allocation: this.lhpSinAlloc,
            donorOrder: this.lhpSinQueue.donorOrder,
            autoFilledCount: this.lhpSinQueue.autoFilledCount,
            label: "Pay 2 Sin",
            compact: true,
          })}
        </div>
      `);
    } else if (lhpAvail.hasSpell && lhpAvail.needsDashRollHint && lhpAvail.canAffordSin) {
      const lhpDashOdds = computeDashPromptOdds(state, ruleset, profile.id);
      stripParts.push(`
        <div class="act-lhp-hint-row">
          <span>🌀 Left-Hand Path: Move spent — roll <strong>Dash (Risky)</strong> to unlock Dash teleporting</span>
          <button type="button" id="act-lhp-roll-dash" class="mini-btn primary-mini" title="Open Risky Dash roll (${formatSignedInt(
            lhpDashOdds.diceMod
          )}D • Pass ${lhpDashOdds.passPct})">💨 Roll Dash (Risky ${
            lhpDashOdds.passPct
          })</button>
        </div>
      `);
    }

    for (const hook of hooks) {
      if (hook.dangerousTerrain) {
        stripParts.push(
          `<button type="button" class="act-hook-chip" data-roll-start-danger="${escapeHtml(
            hook.key
          )}" title="${escapeHtml(hook.detail)}">🎲 ${escapeHtml(
            hook.label
          )}</button>`
        );
      } else if (hook.kind === "warning") {
        stripParts.push(
          `<span class="act-hook-warn" title="${escapeHtml(
            hook.detail
          )}">${escapeHtml(hook.label)}: ${escapeHtml(hook.detail)}</span>`
        );
      } else if (hook.applied) {
        stripParts.push(
          `<span class="act-hook-done" title="${escapeHtml(
            hook.detail
          )}">✓ ${escapeHtml(hook.label)}</span>`
        );
      } else {
        stripParts.push(
          `<button type="button" class="act-hook-chip" data-apply-hook="${escapeHtml(
            hook.key
          )}" title="${escapeHtml(hook.detail)}">✦ ${escapeHtml(
            hook.label
          )}</button>`
        );
      }
    }

    if (econ.isRollForcedRisky) {
      stripParts.push(
        `<span class="act-risky-pill" title="All normal Success Rolls for this unit are RISKY (${escapeHtml(
          econ.riskyReason ?? ""
        )})">⚠ RISKY ROLLS (${escapeHtml(econ.riskyReason ?? "")})</span>`
      );
    }
    if (econ.cherubMustRetreatPending) {
      stripParts.push(
        `<span class="act-risky-pill" title="${escapeHtml(
          econ.cherubMustRetreatReason ??
            "Cower Before The Lord: must take a Retreat ACTION this Activation."
        )}">⚠ COWER BEFORE THE LORD (Must Retreat)</span>`
      );
    }

    const hasInterruptPending = hasPendingInterrupt(state);
    if (act.fireteamPartnerId) {
      const partner = this.store.findUnitProfile(act.fireteamPartnerId);
      const jointRuleTag = state.jointActivation?.nonRiskyJointRolls
        ? "🪙 Non-Risky"
        : state.jointActivation?.endPolicy === "independent_carry_on"
        ? "🙏 Faithful"
        : state.jointActivation?.ruleLabel ?? "Fireteam";
      if (partner) {
        stripParts.push(
          `<button type="button" class="act-hook-chip fireteam-chip" id="act-switch-partner" data-ft-partner-id="${escapeHtml(
            partner.id
          )}" data-ft-anchor-id="${escapeHtml(profile.id)}" ${
            state.pendingReaction || hasInterruptPending ? "disabled" : ""
          } title="Switch active joint control to [${escapeHtml(
            partner.code
          )}] ${escapeHtml(
            partner.name
          )} (Hotkey: B)">⇄ Switch → [${escapeHtml(
            partner.code
          )}] (${escapeHtml(jointRuleTag)})</button>`
        );
        stripParts.push(
          `<button type="button" class="act-hook-chip" id="act-select-partner" data-ft-partner-id="${escapeHtml(
            partner.id
          )}" data-ft-anchor-id="${escapeHtml(
            profile.id
          )}" title="Inspect partner [${escapeHtml(
            partner.code
          )}] in Right Sidebar">👁 [${escapeHtml(partner.code)}]</button>`
        );
      }
    } else if (
      !state.jointActivation &&
      !state.pendingReaction &&
      !hasInterruptPending &&
      act.movementSlot === null &&
      act.moveUsedInches < 1e-4 &&
      !act.dashAttempted &&
      !act.shootUsed &&
      !act.fightUsed &&
      act.spellsCastIds.length === 0
    ) {
      const joinables = listEligibleJointActivationPartners(
        state,
        ruleset,
        profile.id
      );
      if (joinables.length > 0) {
        const j0 = joinables[0];
        stripParts.push(
          `<button type="button" class="act-hook-chip fireteam-chip" id="act-join-partner" data-join-partner-id="${escapeHtml(
            j0.partnerId
          )}" data-ft-partner-id="${escapeHtml(
            j0.partnerId
          )}" data-ft-anchor-id="${escapeHtml(
            profile.id
          )}" title="Attach [${escapeHtml(j0.code)}] ${escapeHtml(
            j0.name
          )} (${escapeHtml(
            j0.ruleLabel
          )}) into this fresh activation">+ Join [${escapeHtml(
            j0.code
          )}]</button>`
        );
      }
    }

    const hasShadowWalker = unitHasShadowWalker(profile, ruleset.catalog);
    const shadowWalkerCast = act.spellsCastIds.includes("up_shadowwalker");
    const shadowWalkerDonors =
      act.movementSlot === "retreat" &&
      econ.engagedEnemies.length > 0 &&
      hasShadowWalker &&
      !shadowWalkerCast
        ? getEligibleSinDonors(state, ruleset, profile.side, profile.id)
        : [];
    if (
      act.movementSlot === "retreat" &&
      econ.engagedEnemies.length > 0
    ) {
      if (shadowWalkerCast) {
        stripParts.push(
          `<span class="act-hook-done">🌑 Shadow-Walker Active — Free Strikes Negated! End &gt;1.0" away.</span>`
        );
      } else {
        const eligibleFreeStrikers = econ.engagedEnemies.filter((e) => {
          const ep = this.store.findUnitProfile(e.unitId);
          return !ep || !isEnemyBlockedFromFreeStrikeByUnstoppable(ep, profile, ruleset.catalog);
        });
        if (eligibleFreeStrikers.length === 0) {
          stripParts.push(
            `<span class="act-hook-done">🛡 Unstoppable — ≤32mm Enemies Cannot Free Strike! End &gt;1.0" away.</span>`
          );
        } else {
          stripParts.push(
            `<span class="act-hook-warn" data-retreat-fs-warn>⚔ Free Strike (1 Melee Weapon each from ${eligibleFreeStrikers
              .map((e) => {
                const ep = this.store.findUnitProfile(e.unitId);
                const eu = state.units[e.unitId];
                const isDownPen = Boolean(
                  eu?.flags.includes("down") &&
                    (!ep || !unitHasGures(ep, ruleset.catalog))
                );
                return isDownPen
                  ? `[${escapeHtml(e.code)} ↓ (-1D)]`
                  : `[${escapeHtml(e.code)}]`;
              })
              .join(", ")}) before moving — end &gt;1.0"!</span>`
          );
        }
        const swCostEval = resolveEffectiveGoeticSpellCost({
          state,
          casterId: profile.id,
          spellId: "up_shadowwalker",
          catalog: ruleset.catalog,
        });
        const swNeeded = swCostEval.effectiveCost;
        const swFree = swCostEval.freeByBrandOfMoloch;
        const swTotalPool = shadowWalkerDonors.reduce((s, d) => s + d.sinCount, 0);
        if (hasShadowWalker && (swFree || swTotalPool >= swNeeded)) {
          if (!swFree) {
            if (Object.keys(this.shadowWalkerSinAlloc).length === 0) {
              this.shadowWalkerSinAlloc = seedFrontlineSinAllocation(
                shadowWalkerDonors,
                swNeeded
              );
            } else {
              this.shadowWalkerSinAlloc = clampManualSinAllocation(
                shadowWalkerDonors,
                swNeeded,
                this.shadowWalkerSinAlloc
              );
            }
          }
          const swReady =
            swFree ||
            isSinAllocationComplete(
              shadowWalkerDonors,
              swNeeded,
              this.shadowWalkerSinAlloc
            );
          const swUnitWord = shadowWalkerDonors.some((d) => d.markerId === "blood")
            ? "Blood"
            : "Sin";
          stripParts.push(`
            <div class="act-shadow-walker-row">
              ${renderSinDonorChipsHtml({
                groupKey: "act-sw-sin",
                donors: shadowWalkerDonors,
                cost: swNeeded,
                allocation: this.shadowWalkerSinAlloc,
                label: "Shadow-Walker",
                compact: true,
                freeByBrandOfMoloch: swFree,
              })}
              <button type="button" id="act-cast-shadow-walker" class="mini-btn primary-mini" ${
                !swReady ? "disabled" : ""
              } title="Cast Shadow-Walker (${
            swFree ? "FREE via Brand of Moloch" : `${swNeeded} ${swUnitWord}`
          }) to retreat without Free Strikes">🌑 Cast Shadow-Walker (${
            swFree ? "FREE" : `${swNeeded} ${swUnitWord}`
          })</button>
            </div>
          `);
        }
      }
    }

    const sel = this.store.getSelection();
    const isActorInspected = sel?.kind === "unit" && sel.id === profile.id;
    if (sel?.kind === "unit" && sel.id !== profile.id) {
      const inspectedProfile = this.store.findUnitProfile(sel.id);
      const inspectedUnit = state.units[sel.id];
      if (
        inspectedProfile &&
        inspectedUnit &&
        !isUnitNonBlocking(inspectedUnit, ruleset.statusFlags)
      ) {
        const inspectedEngaged =
          getEngagedOpposingUnits(state, ruleset, inspectedProfile.id).length >
          0;
        stripParts.push(
          `<span class="act-inspecting-tag" title="Right Sidebar is inspecting [${escapeHtml(
            inspectedProfile.code
          )}] — Activation stays locked to [${escapeHtml(
            profile.code
          )}]">👁 Inspecting [${escapeHtml(inspectedProfile.code)}]</span>`
        );
        if (inspectedEngaged) {
          stripParts.push(
            `<button type="button" class="act-hook-chip" id="act-inspected-free-strike" title="Resolve out-of-activation Free Strike from inspected unit [${escapeHtml(
              inspectedProfile.code
            )}]">💀 [${escapeHtml(inspectedProfile.code)}] Free Strike</button>`
          );
        }
        stripParts.push(
          `<button type="button" class="act-hook-chip" id="act-inspected-attack" title="Open out-of-activation Combat Panel for inspected unit [${escapeHtml(
            inspectedProfile.code
          )}]">⚔ [${escapeHtml(inspectedProfile.code)}] Attack</button>`
        );
      }
    }

    const liveMoveEvalForBar = evaluateMove(state, profile.id, {
      ruleset,
      intent: "move",
    });
    const effMoveAllowForBar =
      act.movementSlot === "charge"
        ? act.moveAllowanceInches
        : liveMoveEvalForBar.standardAllowanceInches;
    const effDashAllowForBar = liveMoveEvalForBar.dashAllowanceInches;
    const moveClosed = !act.refereeOverride && Boolean(act.moveActionClosed);
    const dashClosed = !act.refereeOverride && Boolean(act.dashActionClosed);
    const remMove = moveClosed
      ? 0
      : Math.max(0, Number((effMoveAllowForBar - act.moveUsedInches).toFixed(1)));
    const remDash = dashClosed
      ? 0
      : Math.max(0, Number((effDashAllowForBar - act.dashUsedInches).toFixed(1)));

    const subPopoverHtml = this.renderSubPopoverHtml(profile);
    const pendingSpecial = getPendingSpecialChoice(state);
    const pendingRetreatFs = getPendingRetreatFreeStrike(state);
    const pendingSpecialGateReason = hasInterruptPending
      ? "Resolve the pending reaction first."
      : pendingSpecial
      ? "Resolve post-roll ★ Actions choice first."
      : pendingRetreatFs
      ? "Resolve or cancel pending Retreat Free Strikes first."
      : state.pendingReaction
      ? "Resolve the pending combat reaction first."
      : null;

    const chargeDisabledAfterMove = Boolean(
      !econ.chargeStatus.enabled &&
        !pendingSpecialGateReason &&
        act.movementSlot === "move"
    );
    if (chargeDisabledAfterMove) {
      stripParts.push(
        `<span class="act-charge-undo-hint" id="act-charge-undo-hint" title="${escapeHtml(
          CHARGE_AFTER_MOVE_UNDO_HINT
        )}">↶ Move slot used — press <kbd>Ctrl+Z</kbd> to undo Move, then roll Dash / Charge</span>`
      );
    }

    const lhpBtnHtml = lhpAvail.hasSpell
      ? `
        <button
          type="button"
          id="act-btn-lhp"
          class="act-btn act-lhp-btn ${lhpArmed ? "active" : ""}"
          ${(!lhpAvail.canCastNow && !lhpArmed) || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
          title="${escapeHtml(
            pendingSpecialGateReason ??
              (lhpAvail.canCastNow
                ? `Left-Hand Path (2 Sin • 24" Ring): Teleport to terrain >1" from enemies during Move or Dash (repeatable)`
                : lhpAvail.blockedReason ??
                    "Left-Hand Path unavailable right now.")
          )}"
        >
          🌀 Left-Hand Path<span class="act-opt-txt"> (2 Sin • 24")</span>${
            lhpAvail.castsSoFarThisActivation > 0
              ? ` ×${lhpAvail.castsSoFarThisActivation}`
              : ""
          }
        </button>
      `
      : "";

    const activeCombatTargeting = this.store.getCombatTargeting();
    const suppressDuplicateTaedium = shouldSuppressDuplicateActivationBarTaedium({
      unitId: profile.id,
      combatTargetingAttackerId: activeCombatTargeting?.attackerId ?? null,
      combatPanelShowingTaedium: Boolean(
        this.callbacks.isCombatPanelShowingTaedium?.(profile.id)
      ),
    });

    const dashBtnOdds = computeDashPromptOdds(state, ruleset, profile.id);
    const dashBtnTooltip = act.dashPassed
      ? `Dash Passed! Drag up to ${remDash}" remaining`
      : `Risky 7+ Action Roll (${formatSignedInt(dashBtnOdds.diceMod)}D • Pass ${dashBtnOdds.passPct}${
          dashBtnOdds.badges.length > 0 ? ` • ${dashBtnOdds.badges.join(", ")}` : ""
        }) — Failure ends Activation immediately!`;

    const allowCustomSpell = canUseCustomSpellOption({
      hasMatchConfig: Boolean(state.matchConfig),
      refereeOverride: Boolean(
        this.store.getRefereeOverride() || act.refereeOverride
      ),
    });
    const formatOverrideTip = (
      status: { bypassedByOverride?: boolean; rawLockReason?: string | null; reason: string | null },
      fallbackTip: string
    ): string => {
      if (pendingSpecialGateReason) return pendingSpecialGateReason;
      if (status.bypassedByOverride && status.rawLockReason) {
        return `⚖ Referee Override — bypasses RAW lock: ${status.rawLockReason}`;
      }
      return status.reason ?? fallbackTip;
    };
    const overrideClass = (status: { bypassedByOverride?: boolean }): string =>
      status.bypassedByOverride ? " is-override-bypass" : "";
    const overrideBadge = (status: { bypassedByOverride?: boolean }): string =>
      status.bypassedByOverride ? "⚖ " : "";

    const showSpellBtn = shouldShowActivationSpellButton(econ, {
      allowCustomSpell,
    });
    const spellBtnHtml = showSpellBtn
      ? `
          <button
            type="button"
            id="act-btn-spell"
            class="act-btn ${
              this.openPopover === "spell"
                ? "active"
                : act.spellsCastIds.length > 0
                ? "passed"
                : ""
            }${overrideClass(econ.castSpellStatus)}"
            ${!econ.castSpellStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
            title="${escapeHtml(
              formatOverrideTip(
                econ.castSpellStatus,
                "Cast Goetic Spell & spend Sin markers"
              )
            )}"
          >
            ${overrideBadge(econ.castSpellStatus)}✦ Spell${
              act.spellsCastIds.length > 0
                ? ` (${act.spellsCastIds.length})`
                : ""
            }
          </button>
        `
      : "";

    const specialBtnState = evaluateSpecialActionsButtonState(
      state,
      ruleset,
      profile.id
    );
    const specialOpenNow = Boolean(
      this.callbacks.isSpecialActionsOpen?.(profile.id)
    );
    const specialBtnDisabled =
      !specialBtnState.enabled || Boolean(pendingSpecialGateReason);
    const specialActionsBtnHtml = specialBtnState.visible
      ? `
          <button
            type="button"
            id="act-btn-special-actions"
            class="act-btn act-special-btn ${
              specialOpenNow || Boolean(pendingSpecial)
                ? "active"
                : specialBtnState.usedCount > 0 && !specialBtnState.enabled
                ? "passed"
                : ""
            }"
            ${specialBtnDisabled ? "disabled" : ""}
            title="${escapeHtml(
              pendingSpecialGateReason ?? specialBtnState.tooltip
            )}"
          >
            ★<span class="act-opt-txt"> Actions</span>${
              specialBtnState.availableCount > 0
                ? ` (${specialBtnState.availableCount})`
                : specialBtnState.usedCount > 0
                ? " ✓"
                : ""
            }
          </button>
        `
      : "";

    const activeUnitStateForWind = state.units[profile.id];
    const canUseWindAmuletNow =
      Boolean(activeUnitStateForWind) &&
      unitHasWindAmulet(profile, ruleset.catalog) &&
      !isUnitEquipmentDisabled(activeUnitStateForWind, "eq_windamulet") &&
      !activeUnitStateForWind.flags.includes("wind_amulet_spent") &&
      act.movementSlot === null &&
      act.moveUsedInches < 1e-4 &&
      !act.dashAttempted &&
      !act.shootUsed &&
      !act.fightUsed &&
      act.spellsCastIds.length === 0 &&
      !act.appliedTriggers.some(
        (t) =>
          t.startsWith("special_action:") ||
          t === "first_action_charge" ||
          t === "first_action_non_charge"
      );

    const windAmuletBtnHtml = canUseWindAmuletNow
      ? `
        <button
          type="button"
          id="act-btn-wind-amulet"
          class="act-btn act-sloth-btn"
          ${Boolean(pendingSpecialGateReason) ? "disabled" : ""}
          title="${escapeHtml(
            pendingSpecialGateReason ??
              'Wind Amulet (Gusts of Wind, 1/game before first ACTION): +3" Movement Characteristic for the rest of this Activation'
          )}"
        >
          🌪<span class="act-opt-txt"> Wind Amulet</span> (+3" M)
        </button>
      `
      : "";

    const taediumBtnHtml =
      econ.taediumStatus.visible && !suppressDuplicateTaedium
        ? `
        <button
          type="button"
          id="act-btn-taedium"
          class="act-btn act-sloth-btn ${
            act.taediumRiskyPending ? "active" : ""
          }"
          ${!econ.taediumStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
          title="${escapeHtml(
            pendingSpecialGateReason ??
              econ.taediumStatus.reason ??
              `Taedium Operandi (Silk Bed of Sloth): +0 DICE, gain +${econ.taediumSinGain} Sin and convert next normal Success Roll into a RISKY Roll (cannot be used on Dash/Climb)`
          )}"
        >
          ⚡ Taedium<span class="act-opt-txt"> (+${econ.taediumSinGain} Sin, RISKY)</span>
        </button>
      `
        : "";

    const lastBotHtml = this.renderLastBotActionPillHtml();

    this.rootEl.innerHTML = `
      ${lastBotHtml}
      ${subPopoverHtml}
      <div class="activation-bar active-bar side-${profile.side}">
        ${
          stripParts.length > 0
            ? `<div class="act-hooks-strip">${stripParts.join("")}</div>`
            : ""
        }

        <div class="act-main-row">
          <div class="act-row-group act-row-move">
            <div class="act-actor-tag">
              <button
                type="button"
                id="act-focus-actor-btn"
                class="act-code-badge clickable-unit-badge side-${profile.side} ${
      isActorInspected ? "is-inspected" : ""
    }"
                title="Click to inspect acting unit [${escapeHtml(
                  profile.code
                )}] ${escapeHtml(profile.name)} in Right Sidebar"
              >▶ ${escapeHtml(profile.code)}</button>
              ${
                act.stoodUpFromDown
                  ? `<span class="act-half-tag" title="Stood up from Down — Movement halved for entire Activation">½ MV</span>`
                  : ""
              }
            </div>

            <div class="act-slot-group" role="group" aria-label="Movement Slot (Move, Charge, or Retreat)">
              <button
                type="button"
                id="act-btn-move"
                class="act-btn ${
                  act.activeDragMode === "move" ||
                  (act.movementSlot === "move" && act.activeDragMode !== "dash")
                    ? "active"
                    : ""
                }${overrideClass(econ.moveStatus)}"
                ${!econ.moveStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
                title="${escapeHtml(
                  formatOverrideTip(
                    econ.moveStatus,
                    `Standard Move (${remMove}" remaining; cannot enter ≤1" of enemies)`
                  )
                )}"
              >
                ${overrideBadge(econ.moveStatus)}Move ${remMove}"
              </button>

              <button
                type="button"
                id="act-btn-charge"
                class="act-btn ${
                  act.activeDragMode === "charge" ||
                  this.openPopover === "charge" ||
                  (act.movementSlot === "charge" && act.activeDragMode !== "dash")
                    ? "active"
                    : ""
                }${overrideClass(econ.chargeStatus)}"
                ${!econ.chargeStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
                title="${escapeHtml(
                  pendingSpecialGateReason ??
                    (chargeDisabledAfterMove
                      ? CHARGE_AFTER_MOVE_UNDO_HINT
                      : formatOverrideTip(
                          econ.chargeStatus,
                          `Declare Charge (${econ.chargeSpec.label})`
                        ))
                )}"
                ${
                  chargeDisabledAfterMove
                    ? `data-hud-tip="${escapeHtml(CHARGE_AFTER_MOVE_UNDO_HINT)}"`
                    : ""
                }
              >
                ${overrideBadge(econ.chargeStatus)}⚔ Charge${
                  act.movementSlot === "charge" ? ` ${remMove}"` : ""
                }
              </button>

              <button
                type="button"
                id="act-btn-retreat"
                class="act-btn ${
                  act.activeDragMode === "retreat" ||
                  (act.movementSlot === "retreat" &&
                    act.activeDragMode !== "dash")
                    ? "active"
                    : ""
                }${overrideClass(econ.retreatStatus)}"
                ${!econ.retreatStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
                title="${escapeHtml(
                  formatOverrideTip(
                    econ.retreatStatus,
                    'Retreat from ≤1" engagement (enemies get 1 Free Strike each; must end >1" away)'
                  )
                )}"
              >
                ${overrideBadge(econ.retreatStatus)}↩ Retreat
              </button>
            </div>

            <button
              type="button"
              id="act-btn-dash"
              class="act-btn ${
                act.activeDragMode === "dash" || this.openPopover === "dash"
                  ? "active"
                  : act.dashPassed
                  ? "passed"
                  : ""
              }${overrideClass(econ.dashStatus)}"
              ${!econ.dashStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
              title="${escapeHtml(
                formatOverrideTip(econ.dashStatus, dashBtnTooltip)
              )}"
            >
              ${overrideBadge(econ.dashStatus)}💨 Dash ${
                act.dashPassed
                  ? `${remDash}"`
                  : `<span class="act-opt-txt">(Risky </span>${dashBtnOdds.passPct}<span class="act-opt-txt">)</span>`
              }
            </button>
          </div>

          <div class="act-sep act-sep-primary"></div>

          <div class="act-row-group act-row-combat">
            <button
              type="button"
              id="act-btn-shoot"
              class="act-btn ${
                this.openPopover === "shoot"
                  ? "active"
                  : act.shootUsed
                  ? "passed"
                  : ""
              }${overrideClass(econ.shootStatus)}"
              ${!econ.shootStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
              title="${escapeHtml(
                formatOverrideTip(
                  econ.shootStatus,
                  "Log Ranged Attack (ASSAULT / HEAVY checks)"
                )
              )}"
            >
              ${overrideBadge(econ.shootStatus)}🎯 Shoot${act.shootUsed ? " ✓" : ""}
            </button>

            <button
              type="button"
              id="act-btn-fight"
              class="act-btn ${act.fightUsed ? "passed" : ""}${overrideClass(econ.fightStatus)}"
              ${!econ.fightStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
              title="${escapeHtml(
                formatOverrideTip(
                  econ.fightStatus,
                  'Log Melee Fight Action (≤1" enemy)'
                )
              )}"
            >
              ${overrideBadge(econ.fightStatus)}🗡 Fight${act.fightUsed ? " ✓" : ""}
            </button>

            ${spellBtnHtml}
            ${specialActionsBtnHtml}

            ${lhpBtnHtml}
            ${windAmuletBtnHtml}
            ${taediumBtnHtml}

            <button
              type="button"
              id="act-btn-defer"
              class="act-btn${overrideClass(econ.deferStatus)}"
              ${!econ.deferStatus.enabled || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
              title="${escapeHtml(
                formatOverrideTip(
                  econ.deferStatus,
                  "Defer Activation (Entropy's Arrow) — moves unit to ⏳ Deferred slot"
                )
              )}"
            >
              ${overrideBadge(econ.deferStatus)}⏳ Defer
            </button>

            <div class="act-sep act-sep-pinned"></div>

            <div class="act-row-pinned">
              <button
                type="button"
                id="act-forced-active-btn"
                class="act-btn ${forced.active ? "act-forced-active" : ""}"
                title="Forced Move (Push/Pull/Teleport without spending Move allowance)"
              >
                ⇄${forced.active ? ` ${forced.mode === "teleport" ? "TP" : "Push"}` : ""}
              </button>

              <button
                type="button"
                id="act-btn-override"
                class="act-btn act-override-btn ${
                  this.store.getRefereeOverride() ? "active" : ""
                }"
                title="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
                data-hud-tip="${escapeHtml(REFEREE_OVERRIDE_TOOLTIP)}"
              >
                ${
                  this.store.getRefereeOverride()
                    ? `🔓<span class="act-opt-txt"> Override: ON</span>`
                    : `🔒<span class="act-opt-txt"> Override</span>`
                }
              </button>

              ${
                this.store.getRefereeOverride()
                  ? `
                    <button
                      type="button"
                      id="act-btn-referee-reset"
                      class="act-btn act-referee-reset-btn"
                      title="Referee: clear per-activation Move, Dash, Charge, Shoot, Fight &amp; Spell locks for [${escapeHtml(
                        profile.code
                      )}] without altering markers or Down/OoA (Ctrl+Z undoable)"
                    >
                      ↺<span class="act-opt-txt"> Reset Activation</span>
                    </button>
                  `
                  : ""
              }

              <button
                type="button"
                id="act-btn-end"
                class="act-btn act-end-cta"
                ${econ.cherubMustRetreatPending || Boolean(pendingSpecialGateReason) ? "disabled" : ""}
                title="${escapeHtml(
                  pendingSpecialGateReason ??
                    (econ.cherubMustRetreatPending
                      ? econ.cherubMustRetreatReason ??
                        "Cower Before The Lord: must take a Retreat ACTION before ending Activation"
                      : "Complete Activation, mark Activated, and pass initiative")
                )}"
              >
                ⏹ End<span class="act-opt-txt"> Activation</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.subPopoverDragCtrl?.destroy();
    this.subPopoverDragCtrl = null;
    const subPopEl =
      this.rootEl.querySelector<HTMLElement>(".act-sub-popover");
    if (subPopEl) {
      this.subPopoverDragCtrl = makeDraggable(subPopEl, ".act-pop-head", {
        persistedState: this.subPopoverDragState,
        paddingPx: 10,
      });
    }

    this.bindLastBotActionEvents();
    this.bindPartnerHoverElements();
    this.bindActiveEvents(profile);
  }

  private bindActiveEvents(profile: UnitProfile): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    if (!act) return;

    const rosterFaction = state.rosters[profile.side].faction;

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-close-pop]")
      .forEach((btn) =>
        btn.addEventListener("click", () => {
          this.openPopover = null;
          this.subPopoverDragState = createDraggablePersistedState();
          this.store.clearCanvasPickMode();
          this.render();
        })
      );

    // Down Stand-Up decisions
    this.rootEl
      .querySelector<HTMLButtonElement>("#act-stand-half")
      ?.addEventListener("click", () => {
        const pinBlock = evaluateStartingDownStandUpBlock(
          state,
          ruleset,
          profile.id
        );
        if (pinBlock.blocked) {
          this.callbacks.onToast(
            pinBlock.reason ?? "Standing up is blocked.",
            "error"
          );
          return;
        }
        this.store.dismissUnpinnedLoS();
        this.store.resolveActivationDownStand("stood_half", {
          moveAllowanceInches: computeStandardMoveAllowance(
            profile,
            true,
            false,
            ruleset.catalog,
            state,
            ruleset
          ),
          dashAllowanceInches: computeDashMoveAllowance(
            profile,
            ruleset,
            true,
            rosterFaction,
            false,
            state
          ),
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-stand-free")
      ?.addEventListener("click", () => {
        const pinBlock = evaluateStartingDownStandUpBlock(
          state,
          ruleset,
          profile.id
        );
        if (pinBlock.blocked && !this.store.getRefereeOverride()) {
          this.callbacks.onToast(
            pinBlock.reason ?? "Standing up is blocked.",
            "error"
          );
          return;
        }
        this.store.dismissUnpinnedLoS();
        this.store.resolveActivationDownStand("stood_free", {
          moveAllowanceInches: computeStandardMoveAllowance(
            profile,
            false,
            false,
            ruleset.catalog,
            state,
            ruleset
          ),
          dashAllowanceInches: computeDashMoveAllowance(
            profile,
            ruleset,
            false,
            rosterFaction,
            false,
            state
          ),
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-stay-down")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.store.resolveActivationDownStand("stay_down", {
          moveAllowanceInches: 0,
          dashAllowanceInches: 0,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-commit-failed-end")
      ?.addEventListener("click", () =>
        this.handleRequestEndActivation(profile.id)
      );

    // Start-of-activation 1-click hook chips
    const hooks = evaluateStartOfActivationHooks(state, ruleset, profile.id);
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-roll-start-danger]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const key = btn.dataset.rollStartDanger;
          const hook = hooks.find((h) => h.key === key);
          if (hook?.dangerousTerrain) {
            this.callbacks.onOpenDangerousTerrainPrompt?.(
              profile.id,
              hook.dangerousTerrain
            );
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-apply-hook]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.store.dismissUnpinnedLoS();
          const key = btn.dataset.applyHook;
          const hook = hooks.find((h) => h.key === key);
          if (!hook?.markerDelta) return;
          const deltas: Record<string, number> = {
            [hook.markerDelta.markerId]: hook.markerDelta.delta,
          };
          if (hook.markerDelta.alsoBlessing) {
            deltas.blessing = hook.markerDelta.alsoBlessing;
          }
          this.store.applyActivationTrigger({
            triggerKey: hook.key,
            unitPatches: [
              {
                unitId: hook.markerDelta.unitId,
                markerDeltas: deltas,
              },
            ],
          });
          this.callbacks.onToast(`Applied ${hook.label}.`, "info");
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-focus-actor-btn")
      ?.addEventListener("click", () => {
        this.store.selectEntity(
          { kind: "unit", id: profile.id },
          { forceFocus: true }
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-inspected-free-strike")
      ?.addEventListener("click", () => {
        const curSel = this.store.getSelection();
        if (curSel?.kind === "unit") {
          this.callbacks.onOpenCombatPanel?.(curSel.id, {
            preferredMode: "free_strike",
            freeStrikeOnly: true,
          });
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-inspected-attack")
      ?.addEventListener("click", () => {
        const curSel = this.store.getSelection();
        if (curSel?.kind === "unit") {
          this.callbacks.onOpenCombatPanel?.(curSel.id, {
            ignoreActivationLocks: true,
          });
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-join-partner")
      ?.addEventListener("click", (e) => {
        this.clearPartnerHighlightIfOwned();
        const partnerId = (e.currentTarget as HTMLButtonElement).dataset
          .joinPartnerId;
        if (!partnerId) return;
        const stNow = this.store.getState();
        if (stNow.pendingReaction || hasPendingInterrupt(stNow)) return;
        const rNow = this.store.getRuleset();
        if (stNow.matchConfig && stNow.scenarioState) {
          const res = applyMatchAction(
            stNow,
            {
              type: "join_partner_activation",
              side: profile.side,
              unitId: act.unitId,
              partnerUnitId: partnerId,
            },
            rNow
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(res.summary, "success");
        } else if (this.store.joinPartnerActivation({ partnerUnitId: partnerId })) {
          this.callbacks.onToast("Joined partner into simultaneous activation.", "success");
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-switch-partner")
      ?.addEventListener("click", () => {
        this.clearPartnerHighlightIfOwned();
        const nextPartnerId = act.fireteamPartnerId;
        const stNow = this.store.getState();
        if (!nextPartnerId || stNow.pendingReaction || hasPendingInterrupt(stNow)) return;
        if (stNow.matchConfig && stNow.scenarioState) {
          const res = applyMatchAction(
            stNow,
            {
              type: "switch_joint_active_unit",
              side: profile.side,
              unitId: nextPartnerId,
            },
            this.store.getRuleset()
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          this.openPopover = null;
          this.store.replaceMatchState(res.state);
          this.store.selectEntity(
            { kind: "unit", id: nextPartnerId },
            { forceFocus: true }
          );
          this.callbacks.onPanToUnit(nextPartnerId);
          return;
        }
        if (this.store.switchJointActiveUnit(nextPartnerId)) {
          this.openPopover = null;
          this.store.selectEntity(
            { kind: "unit", id: nextPartnerId },
            { forceFocus: true }
          );
          this.callbacks.onPanToUnit(nextPartnerId);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-select-partner")
      ?.addEventListener("click", () => {
        if (act.fireteamPartnerId) {
          this.store.selectEntity(
            { kind: "unit", id: act.fireteamPartnerId },
            { forceFocus: true }
          );
          this.callbacks.onPanToUnit(act.fireteamPartnerId);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-staged-confirm")
      ?.addEventListener("click", () => {
        const stagedNow = this.store.getStagedMove();
        const stateNow = this.store.getState();
        const actNow = stateNow.activeActivation;
        if (
          stagedNow &&
          actNow &&
          actNow.unitId === stagedNow.unitId &&
          actNow.movementSlot === null &&
          actNow.activeDragMode !== "retreat" &&
          canAutoStageRetreatForEngagedUnit(
            stateNow,
            this.store.getRuleset(),
            stagedNow.unitId
          )
        ) {
          const evalNow = evaluateStagedMoveGhost({
            store: this.store,
            staged: stagedNow,
            shiftBypass: false,
          });
          const destKind = evalNow
            ? classifyEngagedMoveDestination(
                stateNow,
                this.store.getRuleset(),
                stagedNow.unitId,
                evalNow.landingPos,
                evalNow.landingZ,
                stagedNow.desiredRot,
                stagedNow.initialEngagedEnemyIds
              )
            : "invalid";
          if (destKind === "retreat") {
            this.store.updateActiveActivation(
              { activeDragMode: "retreat" },
              { commit: false }
            );
          }
        }
        this.callbacks.onConfirmStagedMove?.();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-staged-cancel")
      ?.addEventListener("click", () => {
        this.callbacks.onCancelStagedMove?.();
        const actAfter = this.store.getState().activeActivation;
        if (
          actAfter &&
          actAfter.movementSlot === null &&
          actAfter.activeDragMode === "retreat"
        ) {
          this.store.updateActiveActivation(
            { activeDragMode: "idle" },
            { commit: false }
          );
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-staged-roll-dash")
      ?.addEventListener("click", () => {
        this.openDashPopover(profile.id);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-staged-diving-toggle")
      ?.addEventListener("click", () => {
        const curStaged = this.store.getStagedMove();
        if (!curStaged) return;
        const nextVal = curStaged.preferDivingCharge === false;
        this.store.setStagedMovePreferDivingCharge(nextVal);
      });

    // Left-Hand Path button, mode toggle, cancel, and 2-Sin donor chips
    const stagedNow = this.store.getStagedMove();
    const stagedEvalNow =
      stagedNow && stagedNow.unitId === profile.id
        ? evaluateStagedMoveGhost({
            store: this.store,
            staged: stagedNow,
            shiftBypass: false,
          })
        : null;
    const lhpAvailBind = evaluateLeftHandPathAvailability(
      state,
      ruleset,
      profile.id,
      { stagedMove: stagedNow, stagedEval: stagedEvalNow }
    );
    const pickNow = this.store.getCanvasPickMode();
    const lhpPickActive =
      pickNow?.kind === "redeploy_point" && pickNow.unitId === profile.id;

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-lhp")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.openPopover = null;
        if (lhpPickActive) {
          this.store.clearCanvasPickMode();
          return;
        }
        if (!lhpAvailBind.canCastNow) return;
        this.lhpActionKind = lhpAvailBind.defaultActionKind ?? "move";
        const donors = getEligibleSinDonors(
          state,
          ruleset,
          profile.side,
          profile.id
        );
        this.lhpSinAlloc = reconcileSinDonorAllocation(
          donors,
          LEFT_HAND_PATH_SIN_COST,
          this.lhpSinAlloc
        );
        this.store.setCanvasPickMode({
          kind: "redeploy_point",
          unitId: profile.id,
          maxRangeInches: LEFT_HAND_PATH_RANGE_INCHES,
          label: "Left-Hand Path",
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-lhp-cancel")
      ?.addEventListener("click", () => {
        this.store.clearCanvasPickMode();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-lhp-roll-dash")
      ?.addEventListener("click", () => {
        this.openDashPopover(profile.id);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-lhp-kind]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const kind = btn.dataset.lhpKind;
          if (kind === "move" || kind === "dash") {
            this.lhpActionKind = kind;
            this.render();
          }
        });
      });

    if (lhpPickActive) {
      const lhpDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "act-lhp-sin",
        donors: lhpDonors,
        cost: LEFT_HAND_PATH_SIN_COST,
        currentAllocation: this.lhpSinAlloc,
        donorOrder: this.lhpSinQueue.donorOrder,
        autoFilledCount: this.lhpSinQueue.autoFilledCount,
        onChange: (next, _newCost, nextQueue) => {
          this.lhpSinAlloc = next;
          if (nextQueue) this.lhpSinQueue = nextQueue;
          this.render();
        },
      });
    }

    // Shadow-Walker Retreat (Cost 2 Sin/Blood, or FREE via Brand of Moloch)
    const swDonorsBind = getEligibleSinDonors(
      state,
      ruleset,
      profile.side,
      profile.id
    );
    const swCostBind = resolveEffectiveGoeticSpellCost({
      state,
      casterId: profile.id,
      spellId: "up_shadowwalker",
      catalog: ruleset.catalog,
    });
    if (!swCostBind.freeByBrandOfMoloch && swDonorsBind.length > 0) {
      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "act-sw-sin",
        donors: swDonorsBind,
        cost: swCostBind.effectiveCost,
        currentAllocation: this.shadowWalkerSinAlloc,
        onChange: (next) => {
          this.shadowWalkerSinAlloc = next;
          this.render();
        },
      });
    }
    this.rootEl
      .querySelector<HTMLButtonElement>("#act-cast-shadow-walker")
      ?.addEventListener("click", () => {
        const needed = swCostBind.effectiveCost;
        const deds = swCostBind.freeByBrandOfMoloch
          ? []
          : sinAllocationMapToDeductions(
              swDonorsBind,
              reconcileSinDonorAllocation(
                swDonorsBind,
                needed,
                this.shadowWalkerSinAlloc
              )
            );
        if (!swCostBind.freeByBrandOfMoloch && deds.reduce((s, d) => s + d.amount, 0) < needed) {
          return;
        }
        const donorMarkerById = new Map(swDonorsBind.map((d) => [d.unitId, d.markerId]));
        const nextTriggers =
          swCostBind.freeByBrandOfMoloch && act
            ? act.appliedTriggers.filter((t) => t !== "brand_of_moloch_free_spell")
            : undefined;
        this.store.castActivationSpell({
          spellId: "up_shadowwalker",
          deductions: deds.map((d) => ({
            unitId: d.unitId,
            markerId: donorMarkerById.get(d.unitId) ?? "sin",
            amount: d.amount,
          })),
          ...(nextTriggers ? { activationPatch: { appliedTriggers: nextTriggers } } : {}),
        });
        const swWord = swDonorsBind.some((d) => d.markerId === "blood") ? "Blood" : "Sin";
        this.callbacks.onToast(
          `🌑 [${profile.code}] cast Shadow-Walker (${
            swCostBind.freeByBrandOfMoloch ? "FREE via Brand of Moloch" : `−${needed} ${swWord}`
          }) — Retreat without Free Strikes!`,
          "success"
        );
      });

    // Main Action Buttons
    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-move")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.openPopover = null;
        this.store.setForcedMoveConfig({ active: false });
        const moveAllow = computeStandardMoveAllowance(
          profile,
          act.stoodUpFromDown,
          false,
          ruleset.catalog,
          state,
          ruleset
        );
        this.store.updateActiveActivation({
          movementSlot: "move",
          activeDragMode: "move",
          moveAllowanceInches: moveAllow,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-charge")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.store.setForcedMoveConfig({ active: false });
        if (
          act.movementSlot === "charge" &&
          act.activeDragMode !== "charge"
        ) {
          this.openPopover = null;
          this.store.updateActiveActivation({ activeDragMode: "charge" });
          return;
        }
        if (this.openPopover === "charge") {
          this.closeSubPopover();
        } else {
          this.openChargePopover(profile.id);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-retreat")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.openPopover = null;
        this.store.setForcedMoveConfig({ active: false });
        const retreatAllow = computeStandardMoveAllowance(
          profile,
          act.stoodUpFromDown,
          false,
          ruleset.catalog,
          state,
          ruleset
        );
        this.store.updateActiveActivation({
          movementSlot: "retreat",
          activeDragMode: "retreat",
          moveAllowanceInches: retreatAllow,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-dash")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.store.setForcedMoveConfig({ active: false });
        if (act.dashPassed) {
          this.openPopover = null;
          this.store.updateActiveActivation({
            activeDragMode:
              act.activeDragMode === "dash"
                ? !act.moveActionClosed && act.movementSlot
                  ? act.movementSlot
                  : "idle"
                : "dash",
          });
          return;
        }
        if (this.openPopover === "dash") {
          this.closeSubPopover();
        } else {
          this.openDashPopover(profile.id);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-shoot")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        if (this.callbacks.onOpenCombatPanel) {
          this.openPopover = null;
          this.callbacks.onOpenCombatPanel(profile.id, {
            preferredMode: "shoot",
          });
          return;
        }
        this.openPopover = this.openPopover === "shoot" ? null : "shoot";
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-fight")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.openPopover = null;
        if (this.callbacks.onOpenCombatPanel) {
          this.callbacks.onOpenCombatPanel(profile.id, {
            preferredMode: "fight",
          });
          return;
        }
        this.store.updateActiveActivation({
          fightUsed: true,
          taediumRiskyPending: false,
          ...(act.moveUsedInches > 1e-4 ? { moveActionClosed: true } : {}),
          ...(act.dashAttempted && act.dashPassed
            ? { dashActionClosed: true }
            : {}),
          ...((act.activeDragMode === "move" && act.moveUsedInches > 1e-4) ||
          (act.activeDragMode === "dash" &&
            act.dashAttempted &&
            act.dashPassed)
            ? { activeDragMode: "idle" as const }
            : {}),
        });
        this.callbacks.onToast(
          `Logged Fight Action for [${profile.code}].`,
          "info"
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-spell")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        if (this.openPopover === "spell") {
          this.closeSubPopover();
        } else {
          this.openSpellPopover(profile.id);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-special-actions")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        this.openPopover = null;
        this.callbacks.onOpenSpecialActions?.(profile.id);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-wind-amulet")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        const stNow = this.store.getState();
        const res = applyMatchAction(
          stNow,
          { type: "use_wind_amulet", side: profile.side, unitId: profile.id },
          this.store.getRuleset()
        );
        if (!res.ok) {
          this.callbacks.onToast(res.reason, "error");
          return;
        }
        this.store.replaceMatchState(res.state);
        this.callbacks.onToast(res.summary, "success");
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-taedium")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        const sinGain = getUnitTaediumSinGain(profile, ruleset.catalog);
        this.store.applyActivationTrigger({
          triggerKey: "taedium_operandi",
          unitPatches: [{ unitId: profile.id, markerDeltas: { sin: sinGain } }],
          activationPatch: { taediumRiskyPending: true },
        });
        this.callbacks.onToast(
          `Taedium Operandi: +${sinGain} Sin on [${profile.code}] — next normal Success Roll is RISKY!`,
          "info"
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-defer")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        if (this.openPopover === "defer") {
          this.closeSubPopover();
        } else {
          this.openDeferPopover(profile.id);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-forced-active-btn")
      ?.addEventListener("click", () => {
        this.store.dismissUnpinnedLoS();
        const cur = this.store.getForcedMoveConfig();
        if (!cur.active) {
          this.store.setForcedMoveConfig({ active: true, mode: "push_pull" });
        } else if (cur.mode === "push_pull") {
          this.store.setForcedMoveConfig({ active: true, mode: "teleport" });
        } else {
          this.store.setForcedMoveConfig({ active: false });
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-override")
      ?.addEventListener("click", () => {
        this.store.toggleRefereeOverride();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-referee-reset")
      ?.addEventListener("click", () => {
        this.handleRefereeResetActivation(profile);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#act-btn-end")
      ?.addEventListener("click", () =>
        this.handleRequestEndActivation(profile.id)
      );

    // Sub-Popover Controls
    this.bindPopoverEvents(profile);
  }

  private handleRefereeResetActivation(profile: UnitProfile): void {
    if (!this.store.getRefereeOverride()) return;
    const curState = this.store.getState();
    const ruleset = this.store.getRuleset();
    const res = applyMatchAction(
      curState,
      {
        type: "referee_reset_activation",
        side: profile.side,
        unitId: profile.id,
      },
      ruleset
    );
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason}`, "error");
      return;
    }
    this.openPopover = null;
    this.store.clearStagedMove();
    this.store.clearCanvasPickMode();
    this.store.replaceMatchState(res.state);
    this.callbacks.onToast(`${res.summary} (Ctrl+Z to undo).`, "info");
  }

  private bindPopoverEvents(profile: UnitProfile): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const act = state.activeActivation;
    if (!act || !this.openPopover) return;

    const econ = evaluateActivationEconomy(state, ruleset, profile.id, {
      isClimbPromptOpen: this.callbacks.isClimbPromptOpen(),
    });
    if (!econ) return;

    // CHARGE POPOVER EVENTS
    if (this.openPopover === "charge") {
      this.rootEl
        .querySelectorAll<HTMLInputElement>("[data-charge-tgt]")
        .forEach((radio) => {
          radio.addEventListener("change", () => {
            const tid = radio.dataset.chargeTgt;
            if (!tid || !radio.checked) return;
            this.selectedChargeTargetIds.clear();
            this.selectedChargeTargetIds.add(tid);
            this.render();
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-charge-toggle-manual")
        ?.addEventListener("click", () => {
          this.chargeShowManualDice = !this.chargeShowManualDice;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLInputElement>("#act-charge-manual-die")
        ?.addEventListener("input", (e) => {
          this.chargeManualDieText = (e.target as HTMLInputElement).value;
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-charge-pick-board")
        ?.addEventListener("click", () => {
          const cur = this.store.getCanvasPickMode();
          if (cur?.kind === "charge_target") {
            this.store.clearCanvasPickMode();
          } else {
            this.store.setCanvasPickMode({
              kind: "charge_target",
              chargerId: profile.id,
            });
          }
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-charge-commit-flat")
        ?.addEventListener("click", () => {
          const primaryId = [...this.selectedChargeTargetIds][0] ?? null;
          const allowance = computeChargeMoveAllowance(
            profile,
            ruleset,
            act.stoodUpFromDown,
            null,
            false,
            state
          );
          const tgtProf = primaryId
            ? this.store.findUnitProfile(primaryId)
            : null;
          const dashClosedOnCharge = Boolean(act.dashAttempted && act.dashPassed);
          this.openPopover = null;
          this.store.clearCanvasPickMode();
          this.store.updateActiveActivation({
            movementSlot: "charge",
            activeDragMode: "charge",
            declaredChargeTargetId: primaryId,
            chargeSucceeded: null,
            chargeTargetIds: primaryId ? [primaryId] : [],
            chargeBonusRoll:
              econ.chargeSpec.kind === "flat_max"
                ? econ.chargeSpec.maxBonusInches
                : 0,
            moveAllowanceInches: allowance,
            ...(dashClosedOnCharge ? { dashActionClosed: true } : {}),
          });
          this.callbacks.onToast(
            `Charge locked at ${allowance.toFixed(1)}"${
              tgtProf ? ` → [${tgtProf.code}]` : ""
            } (${econ.chargeSpec.label}) — drag [${profile.code}] to resolve Charge!`,
            "success"
          );
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-charge-toggle-silver")
        ?.addEventListener("click", () => {
          this.chargeUseSilver = !this.chargeUseSilver;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-charge-roll")
        ?.addEventListener("click", () => {
          const primaryId = [...this.selectedChargeTargetIds][0] ?? null;
          let bonus: number;
          let usedSilver = false;
          if (this.chargeShowManualDice && this.chargeManualDieText.trim()) {
            const parsed = Number.parseInt(this.chargeManualDieText.trim(), 10);
            if (
              !Number.isFinite(parsed) ||
              parsed < 1 ||
              parsed > econ.chargeSpec.dieSides
            ) {
              this.callbacks.onToast(
                `Enter a valid die value between 1 and ${econ.chargeSpec.dieSides}.`,
                "error"
              );
              return;
            }
            bonus = parsed;
          } else if (
            this.chargeUseSilver &&
            econ.chargeSpec.dieSides === 6 &&
            getSilverDiceRemaining(state, profile.side, ruleset) > 0
          ) {
            usedSilver = true;
            bonus = 6;
          } else if (econ.chargeSpec.dieSides === 3) {
            bonus = Math.ceil((Math.floor(Math.random() * 6) + 1) / 2);
          } else {
            const d1 = Math.floor(Math.random() * 6) + 1;
            bonus = unitHasShockCharge(profile, ruleset.catalog)
              ? Math.max(d1, Math.floor(Math.random() * 6) + 1)
              : d1;
          }
          const allowance = computeChargeMoveAllowance(
            profile,
            ruleset,
            act.stoodUpFromDown,
            bonus,
            false,
            state
          );
          const tgtProf = primaryId
            ? this.store.findUnitProfile(primaryId)
            : null;
          const dashClosedOnCharge = Boolean(act.dashAttempted && act.dashPassed);
          this.openPopover = null;
          this.chargeUseSilver = false;
          this.store.clearCanvasPickMode();
          let skirmisherTriggered = false;
          this.store.applyMatchStateMutation((draft) => {
            if (usedSilver) {
              consumeSilverDieForSide(draft, ruleset, profile.side);
            }
            if (draft.activeActivation) {
              draft.activeActivation.movementSlot = "charge";
              draft.activeActivation.activeDragMode = "charge";
              draft.activeActivation.declaredChargeTargetId = primaryId;
              draft.activeActivation.chargeSucceeded = null;
              draft.activeActivation.chargeTargetIds = primaryId ? [primaryId] : [];
              draft.activeActivation.chargeBonusRoll = bonus;
              draft.activeActivation.moveAllowanceInches = allowance;
              if (dashClosedOnCharge) {
                draft.activeActivation.dashActionClosed = true;
              }
            }
            if (primaryId && tgtProf && canUnitSkirmisherEvade(draft, ruleset, primaryId)) {
              const skFrame = buildSkirmisherDecideFrame({
                frameId: `int_skirm_${draft.turn}_${Date.now().toString(36)}`,
                dedupKey: `skirmisher_evade:${draft.turn}:${profile.id}:${primaryId}:${draft.rngCursor ?? 0}`,
                chargerProfile: profile,
                targetProfile: tgtProf,
                chargeAllowanceInches: allowance,
              });
              skirmisherTriggered = pushInterruptFrame(draft, skFrame);
            }
          });
          this.callbacks.onToast(
            `Rolled +${bonus}" Charge Bonus${usedSilver ? " [🪙 Silver 6]" : ""}${
              tgtProf ? ` → [${tgtProf.code}]` : ""
            } (${allowance.toFixed(1)}" total Charge allowance)${
              skirmisherTriggered ? ` — [${tgtProf?.code}] SKIRMISHER Evade!` : "!"
            }`,
            skirmisherTriggered ? "info" : "success"
          );
        });
    }

    // DASH POPOVER EVENTS
    if (this.openPopover === "dash") {
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-mod-dec")
        ?.addEventListener("click", () => {
          this.dashDiceMod = clampInt(
            this.dashDiceMod - 1,
            MIN_DICE_MOD,
            MAX_DICE_MOD
          );
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-mod-inc")
        ?.addEventListener("click", () => {
          this.dashDiceMod = clampInt(
            this.dashDiceMod + 1,
            MIN_DICE_MOD,
            MAX_DICE_MOD
          );
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-bless-dec")
        ?.addEventListener("click", () => {
          this.dashBlessSpent = Math.max(0, this.dashBlessSpent - 1);
          this.render();
        });
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-bless-inc")
        ?.addEventListener("click", () => {
          const maxB = state.units[profile.id]?.markers.blessing ?? 0;
          this.dashBlessSpent = Math.min(maxB, this.dashBlessSpent + 1);
          this.render();
        });
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-blood-dec")
        ?.addEventListener("click", () => {
          this.dashBloodSpent = Math.max(0, this.dashBloodSpent - 1);
          this.render();
        });
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-blood-inc")
        ?.addEventListener("click", () => {
          const maxBl = state.units[profile.id]?.markers.blood ?? 0;
          this.dashBloodSpent = Math.min(maxBl, this.dashBloodSpent + 1);
          this.render();
        });
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-infect-dec")
        ?.addEventListener("click", () => {
          this.dashInfectionSpent = Math.max(0, this.dashInfectionSpent - 1);
          this.render();
        });
      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-infect-inc")
        ?.addEventListener("click", () => {
          const uCur = state.units[profile.id];
          const maxInf = uCur
            ? getOpponentSpendableSuccessRollPools({
                state,
                profile,
                uState: uCur,
                catalog: ruleset.catalog,
                isMeleeAttack: false,
              }).infectionMax
            : 0;
          this.dashInfectionSpent = Math.min(maxInf, this.dashInfectionSpent + 1);
          this.render();
        });

      const dashSinDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "act-dash-acedia",
        donors: dashSinDonors,
        cost: 1,
        currentAllocation: this.dashAcediaSinAlloc,
        onChange: (next) => {
          this.dashAcediaSinAlloc = next;
          this.render();
        },
      });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-acedia")
        ?.addEventListener("click", () => {
          const deds = sinAllocationMapToDeductions(
            dashSinDonors,
            reconcileSinDonorAllocation(
              dashSinDonors,
              1,
              this.dashAcediaSinAlloc
            )
          );
          if (deds.length === 0) return;
          const rosterFaction = state.rosters[profile.side].faction;
          const dashAllow = computeDashMoveAllowance(
            profile,
            ruleset,
            act.stoodUpFromDown,
            rosterFaction,
            false,
            state
          );
          this.openPopover = null;
          this.store.castActivationSpell({
            spellId: "up_goetic_sloth_charmofacedia",
            deductions: deds.map((d) => ({
              unitId: d.unitId,
              markerId: "sin",
              amount: d.amount,
            })),
            activationPatch: {
              dashAttempted: true,
              dashPassed: true,
              dashFailedEndPending: false,
              dashAllowanceInches: dashAllow,
              activeDragMode: "dash",
              ...(act.moveUsedInches > 1e-4 ? { moveActionClosed: true } : {}),
            },
          });
          this.callbacks.onToast(
            `Charm of Acedia (1 Sin): [${profile.code}] auto-passed Dash (${dashAllow.toFixed(
              1
            )}")!`,
            "success"
          );
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-holy-diesel")
        ?.addEventListener("click", () => {
          this.dashUseHolyDiesel = !this.dashUseHolyDiesel;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-blackheart")
        ?.addEventListener("click", () => {
          this.dashUseBlackHeart = !this.dashUseBlackHeart;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-blackserenade")
        ?.addEventListener("click", () => {
          this.dashUseBlackSerenade = !this.dashUseBlackSerenade;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-bestialcloak")
        ?.addEventListener("click", () => {
          this.dashUseBestialCloak = !this.dashUseBestialCloak;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-dash-roll")
        ?.addEventListener("click", () => {
          const curStateDash = this.store.getState();
          const uNowDash = curStateDash.units[profile.id];
          const oppDashSideNow: Side =
            profile.side === "south" ? "north" : "south";
          const dashOppIsHumanNow =
            resolveSideController(curStateDash, oppDashSideNow) === "human";
          const dashPoolsNow = uNowDash
            ? getOpponentSpendableSuccessRollPools({
                state: curStateDash,
                profile,
                uState: uNowDash,
                catalog: ruleset.catalog,
                isMeleeAttack: false,
              })
            : { bloodMax: 0, infectionMax: 0 };
          const usesHolyDiesel = Boolean(
            unitHasHolyDieselEngine(profile, ruleset.catalog) &&
              this.dashUseHolyDiesel
          );
          const spendBless = Math.max(
            0,
            Math.min(uNowDash?.markers.blessing ?? 0, this.dashBlessSpent)
          );
          const spendBlood = dashOppIsHumanNow
            ? Math.max(
                0,
                Math.min(dashPoolsNow.bloodMax, this.dashBloodSpent)
              )
            : 0;
          const spendInfect = dashOppIsHumanNow
            ? Math.max(
                0,
                Math.min(dashPoolsNow.infectionMax, this.dashInfectionSpent)
              )
            : 0;
          const useDashBh = Boolean(
            this.dashUseBlackHeart &&
              canCastGoeticSpell(
                curStateDash,
                ruleset,
                profile.id,
                "up_goetic_greed_blackheart"
              ).canCast
          );
          const useDashSerenade = Boolean(
            this.dashUseBlackSerenade &&
              findLiveFriendlyHornOfLuxuriaBearer(
                curStateDash,
                ruleset,
                profile.side
              )
          );
          const useDashBestial = Boolean(
            this.dashUseBestialCloak &&
              uNowDash &&
              isBestialSkinCloakAvailableThisTurn(
                curStateDash,
                profile,
                uNowDash,
                ruleset.catalog
              )
          );
          const effectiveDashMod = clampInt(
            this.dashDiceMod +
              (usesHolyDiesel ? 2 : 0) +
              (useDashBh ? 1 : 0) +
              (useDashSerenade ? 1 : 0) +
              (useDashBestial ? 1 : 0) +
              spendBless -
              spendBlood -
              spendInfect,
            MIN_DICE_MOD,
            MAX_DICE_MOD
          );
          if (useDashBh || useDashSerenade || useDashBestial) {
            const dashMutDraft = structuredClone(this.store.getState());
            if (useDashBh) {
              spendGoeticSpellCost({
                draft: dashMutDraft,
                ruleset,
                casterId: profile.id,
                spellId: "up_goetic_greed_blackheart",
              });
            }
            if (useDashSerenade) {
              spendGoeticSpellCost({
                draft: dashMutDraft,
                ruleset,
                casterId: profile.id,
                spellId: "eq_hornofluxuria",
                customCostOverride: 1,
                skipRecordSpellCast: true,
              });
            }
            if (useDashBestial) {
              markBestialSkinCloakUsedThisTurn(dashMutDraft, profile.id);
            }
            this.store.replaceMatchState(dashMutDraft);
          }
          let holyDieselBloodNote = "";
          if (usesHolyDiesel) {
            if (!unitHasPilgrimBloodMarkerImmunity(profile, ruleset.catalog)) {
              if (
                unitHasActiveSacrificialLamb(profile, uNowDash, ruleset.catalog)
              ) {
                this.store.toggleUnitFlag(profile.id, "sacrificial_lamb_spent");
                holyDieselBloodNote = " (Holy Diesel: Sacrificial Lamb absorbed +1 🩸)";
              } else {
                this.store.adjustUnitMarker(profile.id, "blood", 1);
                holyDieselBloodNote = " (+1 🩸 Holy Diesel)";
              }
            }
          }
          if (
            curStateDash.activeActivation?.unitId === profile.id &&
            curStateDash.activeActivation.appliedTriggers.includes(
              "holy_diesel_dash_armed"
            )
          ) {
            this.store.updateActiveActivation({
              appliedTriggers:
                curStateDash.activeActivation.appliedTriggers.filter(
                  (k) => k !== "holy_diesel_dash_armed"
                ),
            });
          }
          if (spendBless > 0) {
            this.store.adjustUnitMarker(profile.id, "blessing", -spendBless);
          }
          if (spendBlood > 0) {
            this.store.adjustUnitMarker(profile.id, "blood", -spendBlood);
          }
          if (spendInfect > 0) {
            this.store.adjustUnitMarker(profile.id, "infection", -spendInfect);
          }
          this.dashUseHolyDiesel = false;
          this.dashUseBlackHeart = false;
          this.dashUseBlackSerenade = false;
          this.dashUseBestialCloak = false;
          this.dashBlessSpent = 0;
          this.dashBloodSpent = 0;
          this.dashInfectionSpent = 0;

          const entry = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod: effectiveDashMod,
            turn: state.turn,
            actorLabel: `[${profile.code}] ${profile.name} (Risky Dash)`,
          });
          this.dashLastRoll = entry;
          this.store.recordRoll(entry);

          const dashCbtEntry: CombatLogEntry = {
            id: `dash_${state.turn}_${(this.store.getState().combatLog?.length ?? 0) + 1}`,
            timestamp: Date.now(),
            turn: state.turn,
            kind: "spell",
            attackerId: profile.id,
            attackerLabel: `[${profile.code}] ${profile.name}`,
            weaponOrSpellLabel: "💨 Risky Dash",
            targetLabel: `[${profile.code}] ${profile.name}`,
            actionPoolDesc: `${formatSignedInt(entry.diceMod)}D`,
            actionDice: entry.allDice,
            actionTotal: entry.total,
            actionOutcome:
              entry.outcome === "CRITICAL"
                ? "CRITICAL"
                : entry.outcome === "SUCCESS"
                ? "SUCCESS"
                : "FAIL",
            targets: [],
            activationEndedReason: entry.outcome === "FAIL" ? "Failed Risky Dash" : null,
          };
          this.store.applyMatchStateMutation(
            (draft) => {
              draft.combatLog = [dashCbtEntry, ...(draft.combatLog ?? [])].slice(0, 40);
            },
            { commit: false }
          );

          const rosterFaction = state.rosters[profile.side].faction;
          const dashAllow = computeDashMoveAllowance(
            profile,
            ruleset,
            act.stoodUpFromDown,
            rosterFaction,
            false,
            state
          );

          const dashBreakdown = formatDiceRollBreakdown({
            allDice: entry.allDice,
            netDiceDiff: entry.diceMod,
            total: entry.total,
            mode: "action",
          });
          const closeMoveOnDash = act.moveUsedInches > 1e-4;
          if (entry.outcome === "FAIL") {
            this.openPopover = null;
            this.store.updateActiveActivation({
              dashAttempted: true,
              dashPassed: false,
              dashFailedEndPending: true,
              activeDragMode: "idle",
              ...(closeMoveOnDash ? { moveActionClosed: true } : {}),
            });
            this.callbacks.onToast(
              `⚠ [${profile.code}] failed Risky Dash (${dashBreakdown}${holyDieselBloodNote} — Activation ends)`,
              "error"
            );
          } else {
            this.openPopover = null;
            this.store.updateActiveActivation({
              dashAttempted: true,
              dashPassed: true,
              dashFailedEndPending: false,
              dashAllowanceInches: dashAllow,
              activeDragMode: "dash",
              ...(closeMoveOnDash ? { moveActionClosed: true } : {}),
            });
            this.callbacks.onToast(
              `[${profile.code}] PASSED Dash (${dashBreakdown}${holyDieselBloodNote}) — drag up to ${dashAllow.toFixed(
                1
              )}"!`,
              "success"
            );
          }
        });
    }

    // SHOOT POPOVER EVENTS
    if (this.openPopover === "shoot") {
      this.rootEl
        .querySelectorAll<HTMLButtonElement>("[data-shoot-idx]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const idx = Number(btn.dataset.shootIdx ?? "-1");
            const wpn = econ.rangedWeapons[idx];
            if (!wpn || wpn.locked) return;
            this.openPopover = null;
            this.store.updateActiveActivation({
              shootUsed: true,
              shootWasAssault: wpn.isAssault,
              shootWasHeavy: wpn.isHeavy,
              taediumRiskyPending: false,
              ...(act.moveUsedInches > 1e-4 ? { moveActionClosed: true } : {}),
              ...(act.dashAttempted && act.dashPassed
                ? { dashActionClosed: true }
                : {}),
              ...(act.activeDragMode === "move" && act.moveUsedInches > 1e-4
                ? { activeDragMode: "idle" }
                : act.activeDragMode === "dash" && act.dashAttempted && act.dashPassed
                ? { activeDragMode: "idle" }
                : {}),
            });
            this.callbacks.onToast(
              `Logged Shoot (${wpn.name}) for [${profile.code}].`,
              "info"
            );
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-flag-risky-fail")
        ?.addEventListener("click", () => {
          this.openPopover = null;
          this.store.updateActiveActivation({
            shootUsed: true,
            taediumRiskyPending: false,
            dashFailedEndPending: true,
            ...(act.moveUsedInches > 1e-4 ? { moveActionClosed: true } : {}),
            ...(act.dashAttempted && act.dashPassed
              ? { dashActionClosed: true }
              : {}),
            activeDragMode: "idle",
          });
        });
    }

    // CAST SPELL POPOVER EVENTS
    if (this.openPopover === "spell") {
      const canonSpellId =
        this.selectedSpellId === "__custom__"
          ? "__custom__"
          : resolveCanonicalSpellId(this.selectedSpellId, ruleset.catalog) ??
            this.selectedSpellId;
      const spellSinDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );
      const costEval =
        canonSpellId !== "__custom__"
          ? resolveEffectiveGoeticSpellCost({
              state,
              casterId: profile.id,
              spellId: canonSpellId,
              requestedTier: this.spellSinCost,
              catalog: ruleset.catalog,
            })
          : {
              effectiveCost: this.spellSinCost,
              resolvedTier: this.spellSinCost,
              freeByBrandOfMoloch: false,
            };

      const spellSinBounds = resolveSpellSinCostBounds(
        this.selectedSpellId,
        econ.knownSpells,
        costEval.effectiveCost
      );

      if (!costEval.freeByBrandOfMoloch && costEval.effectiveCost > 0) {
        bindSinDonorChipEvents(this.rootEl, {
          groupKey: "act-spell-sin",
          donors: spellSinDonors,
          cost: costEval.effectiveCost,
          maxSinCost: spellSinBounds.maxSinCost,
          sinCostStep: spellSinBounds.sinCostStep,
          currentAllocation: this.spellSinAlloc,
          donorOrder: this.spellSinQueue.donorOrder,
          autoFilledCount: this.spellSinQueue.autoFilledCount,
          onAutoBumpRequiredCost: (newCost, _alloc, nextQueue) => {
            this.spellSinCost = Math.min(6, Math.max(0, newCost));
            if (nextQueue) this.spellSinQueue = nextQueue;
          },
          onChange: (next, _newCost, nextQueue) => {
            this.spellSinAlloc = next;
            if (nextQueue) this.spellSinQueue = nextQueue;
            this.render();
          },
        });
      }

      this.rootEl
        .querySelector<HTMLSelectElement>("#act-spell-select")
        ?.addEventListener("change", (e) => {
          this.selectedSpellId = (e.target as HTMLSelectElement).value;
          this.resetSpellSpecificState();
          const match = econ.knownSpells.find(
            (s) => s.id === this.selectedSpellId
          );
          if (match) {
            this.spellSinCost = match.costHint;
          } else if (
            this.selectedSpellId === "up_entropysarrow" ||
            this.selectedSpellId === "entropys_arrow"
          ) {
            this.spellSinCost = 2;
          } else if (
            this.selectedSpellId === "up_goetic_burninginferno" ||
            this.selectedSpellId === "up_goetic_sloth_charmofacedia"
          ) {
            this.spellSinCost = 1;
          }
          const nextEffCost =
            this.selectedSpellId === "__custom__"
              ? this.spellSinCost
              : resolveEffectiveGoeticSpellCost({
                  state,
                  casterId: profile.id,
                  spellId: this.selectedSpellId,
                  requestedTier: this.spellSinCost,
                  catalog: ruleset.catalog,
                }).effectiveCost;
          const seeded = seedFrontlineSinQueue(spellSinDonors, nextEffCost);
          this.spellSinAlloc = seeded.allocation;
          this.spellSinQueue = {
            donorOrder: seeded.donorOrder,
            autoFilledCount: seeded.autoFilledCount,
          };
          this.syncSpellCanvasPickMode(profile.id, this.selectedSpellId);
          this.render();
        });

      this.rootEl
        .querySelectorAll<HTMLButtonElement>("[data-spell-tier]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const tier = Number.parseInt(btn.dataset.spellTier ?? "1", 10);
            if (!Number.isFinite(tier)) return;
            this.spellSinCost = Math.max(1, Math.min(3, tier));
            this.spellTransferSeedKey = "";
            const seeded = seedFrontlineSinQueue(
              spellSinDonors,
              this.spellSinCost
            );
            this.spellSinAlloc = seeded.allocation;
            this.spellSinQueue = {
              donorOrder: seeded.donorOrder,
              autoFilledCount: seeded.autoFilledCount,
            };
            this.render();
          });
        });

      this.rootEl
        .querySelectorAll<HTMLButtonElement>("[data-spell-tgt-chip]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const tid = btn.dataset.spellTgtChip ?? "";
            if (!tid) return;
            this.spellTargetUnitId = tid;
            this.spellSlavemasterTargetId = "";
            this.spellSlavemasterMoveTo = null;
            this.spellTransferSeedKey = "";
            this.render();
          });
        });

      this.rootEl
        .querySelector<HTMLSelectElement>("#act-spell-target-select")
        ?.addEventListener("change", (e) => {
          this.spellTargetUnitId = (e.target as HTMLSelectElement).value;
          this.spellTransferSeedKey = "";
          this.spellGluttonyEquipmentId = "";
          this.render();
        });

      this.rootEl
        .querySelector<HTMLInputElement>("#act-spell-vetiti-toggle")
        ?.addEventListener("change", (e) => {
          this.spellExquisiteUseVetiti = (e.target as HTMLInputElement).checked;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLSelectElement>("#act-spell-gluttony-eq")
        ?.addEventListener("change", (e) => {
          this.spellGluttonyEquipmentId = (e.target as HTMLSelectElement).value;
          this.render();
        });

      this.rootEl
        .querySelectorAll<HTMLButtonElement>("[data-slavemaster-cmd]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const c = btn.dataset.slavemasterCmd as
              | "move"
              | "shoot"
              | "fight"
              | "sacrifice";
            if (!c) return;
            this.spellSlavemasterCommand = c;
            this.spellSlavemasterTargetId = "";
            this.spellSlavemasterMoveTo = null;
            this.syncSpellCanvasPickMode(profile.id, "up_slavemaster");
            this.render();
          });
        });

      this.rootEl
        .querySelector<HTMLSelectElement>("#act-spell-sm-target")
        ?.addEventListener("change", (e) => {
          this.spellSlavemasterTargetId = (e.target as HTMLSelectElement).value;
          this.render();
        });

      this.rootEl
        .querySelectorAll<HTMLButtonElement>("[data-transfer-unit]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const uid = btn.dataset.transferUnit ?? "";
            const mk = btn.dataset.transferMk as
              | "blood"
              | "blessing"
              | "sin"
              | "infection";
            const delta = Number.parseInt(btn.dataset.transferDelta ?? "0", 10);
            if (!uid || !mk || !delta) return;
            const cur = this.spellTransferCounts[uid] ?? {
              blood: 0,
              blessing: 0,
              sin: 0,
              infection: 0,
            };
            cur[mk] = Math.max(0, (cur[mk] ?? 0) + delta);
            this.spellTransferCounts[uid] = cur;
            this.render();
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-portal-repick-warlock")
        ?.addEventListener("click", () => {
          this.spellPortalStage = "warlock";
          this.spellPortalDestPos = null;
          this.spellPortalAbductDestPos = null;
          this.spellPortalAbductDropInches = 0;
          this.syncSpellCanvasPickMode(profile.id, "up_goeticportal");
          this.render();
        });

      this.rootEl
        .querySelector<HTMLSelectElement>("#act-portal-abduct-select")
        ?.addEventListener("change", (e) => {
          this.spellPortalAbductUnitId = (e.target as HTMLSelectElement).value;
          this.spellPortalAbductDestPos = null;
          this.spellPortalAbductDropInches = 0;
          this.spellPortalStage = this.spellPortalAbductUnitId
            ? "abduct"
            : "warlock";
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-direct-commit")
        ?.addEventListener("click", () => {
          const stNow = this.store.getState();
          const rsNow = this.store.getRuleset();
          const deds =
            !costEval.freeByBrandOfMoloch && costEval.effectiveCost > 0
              ? sinAllocationMapToDeductions(
                  spellSinDonors,
                  reconcileSinDonorAllocation(
                    spellSinDonors,
                    costEval.effectiveCost,
                    this.spellSinAlloc
                  )
                )
              : undefined;

          let packet: MatchActionPacket | null = null;
          if (canonSpellId === "up_slavemaster") {
            packet = {
              type: "cast_slavemaster",
              side: profile.side,
              unitId: profile.id,
              yokeFiendId: this.spellTargetUnitId,
              command: this.spellSlavemasterCommand,
              ...(this.spellSlavemasterCommand === "shoot" ||
              this.spellSlavemasterCommand === "fight"
                ? { targetUnitId: this.spellSlavemasterTargetId }
                : {}),
              ...(this.spellSlavemasterCommand === "move" &&
              this.spellSlavemasterMoveTo
                ? { moveTo: { ...this.spellSlavemasterMoveTo } }
                : {}),
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_entropysarrow") {
            packet = {
              type: "defer_activation",
              side: profile.side,
              unitId: profile.id,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_exquisitepain") {
            const tier = Math.max(1, Math.min(3, costEval.resolvedTier || 1)) as
              | 1
              | 2
              | 3;
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_exquisitepain",
              tier,
              targetUnitId: this.spellTargetUnitId,
              useVetitiVoluptas: this.spellExquisiteUseVetiti,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_covetedposition") {
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_covetedposition",
              targetUnitId: this.spellTargetUnitId,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_whatisyoursismine") {
            const tier = Math.max(1, Math.min(3, costEval.resolvedTier || 1)) as
              | 1
              | 2
              | 3;
            const cur = this.spellTransferCounts[this.spellTargetUnitId];
            const removals: Array<{
              unitId: string;
              markerId: "blood" | "blessing" | "sin" | "infection";
              amount: number;
            }> = [];
            if (cur) {
              for (const mk of ["blessing", "sin", "blood"] as const) {
                if (cur[mk] > 0) {
                  removals.push({
                    unitId: this.spellTargetUnitId,
                    markerId: mk,
                    amount: cur[mk],
                  });
                }
              }
            }
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_whatisyoursismine",
              tier,
              targetUnitId: this.spellTargetUnitId,
              markerRemovals: removals,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_greedyhearts") {
            const removals: Array<{
              unitId: string;
              markerId: "blood" | "blessing" | "sin" | "infection";
              amount: number;
            }> = [];
            for (const [uid, cur] of Object.entries(this.spellTransferCounts)) {
              for (const mk of [
                "blessing",
                "sin",
                "infection",
                "blood",
              ] as const) {
                if (cur[mk] > 0) {
                  removals.push({ unitId: uid, markerId: mk, amount: cur[mk] });
                }
              }
            }
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_greedyhearts",
              markerRemovals: removals,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_calloftheflesh") {
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_calloftheflesh",
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_uncaringgluttony") {
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_uncaringgluttony",
              targetUnitId: this.spellTargetUnitId,
              targetEquipmentId: this.spellGluttonyEquipmentId,
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          } else if (canonSpellId === "up_goeticportal") {
            if (!this.spellPortalDestPos) return;
            packet = {
              type: "cast_goetic_spell",
              side: profile.side,
              unitId: profile.id,
              spellId: "up_goeticportal",
              destPos: { ...this.spellPortalDestPos },
              ...(this.spellPortalAbductUnitId
                ? {
                    abductUnitId: this.spellPortalAbductUnitId,
                    ...(this.spellPortalAbductDestPos
                      ? { abductDestPos: { ...this.spellPortalAbductDestPos } }
                      : {}),
                  }
                : {}),
              ...(deds && deds.length > 0 ? { sinDeductions: deds } : {}),
            };
          }

          if (!packet) return;
          const res = applyMatchAction(stNow, packet, rsNow);
          if (!res.ok) {
            this.callbacks.onToast(`⛔ ${res.reason}`, "error");
            return;
          }
          this.openPopover = null;
          this.resetSpellSpecificState();
          this.store.clearCanvasPickMode();
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(res.summary, "success");
          this.callbacks.onLeftHandPathResolved?.();
        });

      this.rootEl
        .querySelector<HTMLInputElement>("#act-spell-custom")
        ?.addEventListener("input", (e) => {
          this.customSpellName = (e.target as HTMLInputElement).value;
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-cost-dec")
        ?.addEventListener("click", () => {
          this.spellSinCost = Math.max(0, this.spellSinCost - 1);
          const rec = reconcileSinDonorQueue(
            spellSinDonors,
            this.spellSinCost,
            this.spellSinAlloc,
            this.spellSinQueue.donorOrder,
            this.spellSinQueue.autoFilledCount
          );
          this.spellSinAlloc = rec.allocation;
          this.spellSinQueue = {
            donorOrder: rec.donorOrder,
            autoFilledCount: rec.autoFilledCount,
          };
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-cost-inc")
        ?.addEventListener("click", () => {
          const prev = this.spellSinCost;
          this.spellSinCost = Math.min(6, this.spellSinCost + 1);
          const delta = Math.max(0, this.spellSinCost - prev);
          const topped = topUpDeltaSinQueue(
            spellSinDonors,
            this.spellSinAlloc,
            delta,
            this.spellSinCost,
            this.spellSinQueue.donorOrder,
            this.spellSinQueue.autoFilledCount
          );
          this.spellSinAlloc = topped.allocation;
          this.spellSinQueue = {
            donorOrder: topped.donorOrder,
            autoFilledCount: topped.autoFilledCount,
          };
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-arm-lhp")
        ?.addEventListener("click", () => {
          const avail = evaluateLeftHandPathAvailability(
            state,
            ruleset,
            profile.id
          );
          if (!avail.canCastNow) {
            this.callbacks.onToast(
              avail.blockedReason ?? "Left-Hand Path unavailable right now.",
              "error"
            );
            return;
          }
          this.lhpActionKind = avail.defaultActionKind ?? "move";
          this.lhpSinAlloc = reconcileSinDonorAllocation(
            spellSinDonors,
            LEFT_HAND_PATH_SIN_COST,
            this.spellSinAlloc
          );
          this.openPopover = null;
          this.store.setCanvasPickMode({
            kind: "redeploy_point",
            unitId: profile.id,
            maxRangeInches: LEFT_HAND_PATH_RANGE_INCHES,
            label: "Left-Hand Path",
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-open-combat")
        ?.addEventListener("click", () => {
          const tier = Math.max(1, Math.min(3, this.spellSinCost || 1));
          const key =
            this.selectedSpellId === "up_necroticgaze"
              ? "spell:up_necroticgaze:0"
              : this.selectedSpellId === "up_dispassionategaze" ||
                this.selectedSpellId === "up_goetic_sloth_charmofacedia"
              ? `spell:${this.selectedSpellId}:1`
              : this.selectedSpellId === "up_goetic_pride_lightofsamael"
              ? `spell:${this.selectedSpellId}:2`
              : `spell:${this.selectedSpellId}:${tier}`;
          const chosenCost =
            this.selectedSpellId === "up_necroticgaze"
              ? 0
              : this.selectedSpellId === "up_dispassionategaze" ||
                this.selectedSpellId === "up_goetic_sloth_charmofacedia"
              ? 1
              : this.selectedSpellId === "up_goetic_pride_lightofsamael"
              ? 2
              : tier;
          const sinDeductions =
            chosenCost > 0
              ? sinAllocationMapToDeductions(
                  spellSinDonors,
                  reconcileSinDonorAllocation(
                    spellSinDonors,
                    chosenCost,
                    this.spellSinAlloc
                  )
                )
              : [];
          this.openPopover = null;
          this.callbacks.onOpenCombatPanel?.(profile.id, {
            preferredMode: "spell",
            actionKey: key,
            sinDeductions,
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-spell-commit")
        ?.addEventListener("click", () => {
          const spellId =
            this.selectedSpellId === "__custom__"
              ? this.customSpellName.trim() || "custom_spell"
              : this.selectedSpellId;
          const deductions =
            this.spellSinCost > 0
              ? sinAllocationMapToDeductions(
                  spellSinDonors,
                  reconcileSinDonorAllocation(
                    spellSinDonors,
                    this.spellSinCost,
                    this.spellSinAlloc
                  )
                ).map((d) => ({
                  unitId: d.unitId,
                  markerId: "sin",
                  amount: d.amount,
                }))
              : [];
          const closesMoveDash = spellUsesCastSpellAction(
            spellId,
            ruleset.catalog
          );
          const spellClosePatch: Partial<ActiveActivationState> = closesMoveDash
            ? {
                ...(act.moveUsedInches > 1e-4 ? { moveActionClosed: true } : {}),
                ...(act.dashAttempted && act.dashPassed
                  ? { dashActionClosed: true }
                  : {}),
                ...((act.activeDragMode === "move" && act.moveUsedInches > 1e-4) ||
                (act.activeDragMode === "dash" &&
                  act.dashAttempted &&
                  act.dashPassed)
                  ? { activeDragMode: "idle" as const }
                  : {}),
              }
            : {};
          this.openPopover = null;
          this.store.castActivationSpell({
            spellId,
            deductions,
            ...(Object.keys(spellClosePatch).length > 0
              ? { activationPatch: spellClosePatch }
              : {}),
          });
          this.callbacks.onToast(
            `Cast spell "${spellId}"${
              deductions.length > 0 ? ` (−${this.spellSinCost} Sin)` : ""
            }.`,
            "success"
          );
        });
    }

    // DEFER POPOVER EVENTS
    if (this.openPopover === "defer") {
      const deferDonors = getEligibleSinDonors(
        state,
        ruleset,
        profile.side,
        profile.id
      );

      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "act-defer-sin",
        donors: deferDonors,
        cost: 2,
        currentAllocation: this.deferSinAlloc,
        onChange: (next) => {
          this.deferSinAlloc = next;
          this.render();
        },
      });

      this.rootEl
        .querySelector<HTMLInputElement>("#act-defer-spend")
        ?.addEventListener("change", (e) => {
          this.deferSpendSin = (e.target as HTMLInputElement).checked;
          this.render();
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-defer-commit")
        ?.addEventListener("click", () => {
          this.openPopover = null;
          const deds = this.deferSpendSin
            ? sinAllocationMapToDeductions(
                deferDonors,
                reconcileSinDonorAllocation(deferDonors, 2, this.deferSinAlloc)
              )
            : [];
          // Deduct any secondary donor chips first so multi-donor 2-Sin splits work without mutating engine/state.ts
          for (let i = 1; i < deds.length; i++) {
            this.store.adjustUnitMarker(deds[i].unitId, "sin", -deds[i].amount);
          }
          const deduction =
            deds.length > 0
              ? {
                  unitId: deds[0].unitId,
                  markerId: "sin",
                  amount: deds[0].amount,
                }
              : undefined;
          this.store.deferActiveUnit({ deduction });
          this.callbacks.onToast(
            `Deferred [${profile.code}] to ⏳ Deferred slot (Ctrl+Z to undo).`,
            "info"
          );
        });
    }

    // END SEARING FLAMES POPOVER EVENTS
    if (this.openPopover === "end_searing") {
      this.rootEl
        .querySelectorAll<HTMLInputElement>("[data-searing-tgt]")
        .forEach((chk) => {
          chk.addEventListener("change", () => {
            const tid = chk.dataset.searingTgt;
            if (!tid) return;
            if (chk.checked) this.searingCheckedEnemyIds.add(tid);
            else this.searingCheckedEnemyIds.delete(tid);
          });
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-searing-skip")
        ?.addEventListener("click", () => {
          this.openPopover = null;
          this.store.endUnitActivation({ unitId: profile.id });
          this.callbacks.onToast(
            `Ended activation for [${profile.code}].`,
            "info"
          );
        });

      this.rootEl
        .querySelector<HTMLButtonElement>("#act-searing-apply")
        ?.addEventListener("click", () => {
          const ids = [...this.searingCheckedEnemyIds];
          this.openPopover = null;
          this.store.endUnitActivation({
            unitId: profile.id,
            enemyBloodUnitIds: ids,
          });
          this.callbacks.onToast(
            `Searing Flames: applied +1 Blood to ${ids.length} enemy unit(s) & ended [${profile.code}] activation.`,
            "success"
          );
        });
    }
  }

  private renderPendingReactionBanner(
    prompt: PendingReactionPromptSpec,
    aiPreview: CachedAiPreview | null
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sideName = state.rosters[prompt.awaitingSide].name;
    const isAi = isSideAiControlled(state, prompt.awaitingSide) && Boolean(aiPreview);

    // Deliverable 2: Sin Donor Chip row for Sin-cost reaction prompts
    const sinReactionCost =
      prompt.kind === "too_proud_to_fall"
        ? 2
        : prompt.kind === "oracle_beast_cloak"
        ? 3
        : prompt.kind === "serpent_moon_defense"
        ? this.reactionSerpentTier
        : 0;
    const rxCasterId = prompt.targetUnitId ?? prompt.actorUnitId;
    const rxDonors =
      sinReactionCost > 0
        ? getEligibleSinDonors(state, ruleset, prompt.awaitingSide, rxCasterId)
        : [];
    if (this.lastReactionIdForSin !== prompt.reactionId) {
      this.lastReactionIdForSin = prompt.reactionId;
      this.reactionSerpentTier = 2;
      const rxSeed = seedFrontlineSinQueue(
        rxDonors,
        prompt.kind === "too_proud_to_fall"
          ? 2
          : prompt.kind === "oracle_beast_cloak"
          ? 3
          : 2
      );
      this.reactionSinAlloc = rxSeed.allocation;
      this.reactionSinQueue = {
        donorOrder: rxSeed.donorOrder,
        autoFilledCount: rxSeed.autoFilledCount,
      };
    }
    const effectiveRxSinCost =
      prompt.kind === "serpent_moon_defense"
        ? Math.min(
            this.reactionSerpentTier,
            rxDonors.reduce((s, d) => s + d.sinCount, 0)
          )
        : sinReactionCost;
    if (effectiveRxSinCost > 0) {
      const rxRec = reconcileSinDonorQueue(
        rxDonors,
        effectiveRxSinCost,
        this.reactionSinAlloc,
        this.reactionSinQueue.donorOrder,
        this.reactionSinQueue.autoFilledCount
      );
      this.reactionSinAlloc = rxRec.allocation;
      this.reactionSinQueue = {
        donorOrder: rxRec.donorOrder,
        autoFilledCount: rxRec.autoFilledCount,
      };
    }
    const rxSinChipsHtml =
      effectiveRxSinCost > 0 && rxDonors.length > 0
        ? renderSinDonorChipsHtml({
            groupKey: "act-rx-sin",
            donors: rxDonors,
            cost: effectiveRxSinCost,
            allocation: this.reactionSinAlloc,
            donorOrder: this.reactionSinQueue.donorOrder,
            autoFilledCount: this.reactionSinQueue.autoFilledCount,
            label: "Sin Donors",
            compact: true,
          })
        : "";

    const choiceBtnsHtml = prompt.choices
      .map(
        (c, idx) => `
          <button
            type="button"
            class="action-btn ${
              isAi
                ? "secondary-btn"
                : c.tone === "primary"
                ? "primary-btn"
                : c.tone === "danger"
                ? "danger-btn"
                : "secondary-btn"
            } compact-btn"
            data-rx-choice-idx="${idx}"
          >${escapeHtml(c.label)}</button>
        `
      )
      .join("");

    if (isAi && aiPreview) {
      this.rootEl.innerHTML = `
        <div class="activation-bar bot-preview-banner reaction-banner side-${prompt.awaitingSide}">
          <div class="bot-preview-top">
            <div class="bot-preview-meta">
              <span class="bot-side-pill side-${prompt.awaitingSide}">🤖 ${escapeHtml(
        sideName
      )} Bot Reaction</span>
              <strong class="bot-preview-headline">${escapeHtml(
                prompt.title
              )}</strong>
              <span class="bot-preview-reason">${escapeHtml(
                aiPreview.decision.reason
              )}</span>
            </div>
            <div class="bot-preview-actions">
              <button type="button" id="bot-confirm-action" class="action-btn primary-btn compact-btn">
                ✓ Confirm Bot Action (Space)
              </button>
              <button type="button" id="bot-take-control" class="action-btn ghost-btn compact-btn" title="Switch ${escapeHtml(
                sideName
              )} to manual Human control">
                👤 Take Control
              </button>
            </div>
          </div>
          ${rxSinChipsHtml}
          <div class="reaction-override-row">
            <span class="rs-micro-hint">Manual Override:</span>
            <div class="reaction-choices-inline">${choiceBtnsHtml}</div>
          </div>
        </div>
      `;
    } else {
      this.rootEl.innerHTML = `
        <div class="activation-bar bot-preview-banner reaction-banner human-reaction side-${prompt.awaitingSide}">
          <div class="bot-preview-top">
            <div class="bot-preview-meta">
              <span class="bot-side-pill side-${prompt.awaitingSide}">⚡ ${escapeHtml(
        sideName
      )} Reaction</span>
              <strong class="bot-preview-headline">${escapeHtml(
                prompt.title
              )}</strong>
              <span class="bot-preview-reason">${escapeHtml(
                prompt.detail
              )}</span>
            </div>
          </div>
          ${rxSinChipsHtml}
          <div class="reaction-override-row">
            <div class="reaction-choices-inline">${choiceBtnsHtml}</div>
          </div>
        </div>
      `;
    }

    if (effectiveRxSinCost > 0 && rxDonors.length > 0) {
      bindSinDonorChipEvents(this.rootEl, {
        groupKey: "act-rx-sin",
        donors: rxDonors,
        cost: effectiveRxSinCost,
        currentAllocation: this.reactionSinAlloc,
        donorOrder: this.reactionSinQueue.donorOrder,
        autoFilledCount: this.reactionSinQueue.autoFilledCount,
        onChange: (next, _newCost, nextQueue) => {
          this.reactionSinAlloc = next;
          if (nextQueue) this.reactionSinQueue = nextQueue;
          this.render();
        },
      });
    }

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-confirm-action")
      ?.addEventListener("click", () => {
        this.callbacks.onConfirmBotAction?.();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-take-control")
      ?.addEventListener("click", () => {
        this.store.setSideController(prompt.awaitingSide, "human");
        this.callbacks.onToast(
          `${sideName} switched to Human control.`,
          "info"
        );
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-rx-choice-idx]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number.parseInt(btn.dataset.rxChoiceIdx ?? "-1", 10);
          const opt = prompt.choices[idx];
          if (!opt) return;
          let pkt = opt.packet;
          if (pkt.type === "resolve_reaction") {
            const neededSin =
              pkt.kind === "too_proud_to_fall" && pkt.useTooProudToFall
                ? 2
                : pkt.kind === "oracle_beast_cloak" && pkt.useOracleBeastCloak
                ? 3
                : pkt.kind === "serpent_moon_defense" &&
                  (pkt.serpentMoonSinSpent ?? 0) > 0
                ? pkt.serpentMoonSinSpent ?? 0
                : 0;
            if (neededSin > 0 && rxDonors.length > 0) {
              const deds = sinAllocationMapToDeductions(
                rxDonors,
                reconcileSinDonorAllocation(
                  rxDonors,
                  neededSin,
                  this.reactionSinAlloc
                )
              );
              pkt = { ...pkt, sinDeductions: deds };
            }
          }
          this.callbacks.onApplyReactionPacket?.(pkt);
        });
      });
  }

  private renderBotPreviewBanner(preview: CachedAiPreview): void {
    const state = this.store.getState();
    const sideName = state.rosters[preview.awaitingSide].name;
    const phase = state.scenarioState?.phase ?? "sandbox";
    const isDeployPhase =
      phase === "deployment" || phase === "deployment_rolloff";

    this.rootEl.innerHTML = `
      <div class="activation-bar bot-preview-banner side-${preview.awaitingSide}">
        <div class="bot-preview-top">
          <div class="bot-preview-meta">
            <span class="bot-side-pill side-${preview.awaitingSide}">🤖 ${escapeHtml(
      sideName
    )} Bot</span>
            <strong class="bot-preview-headline">${escapeHtml(
              preview.headline
            )}</strong>
            <span class="bot-preview-reason" title="${escapeHtml(
              preview.decision.reason
            )}">${escapeHtml(preview.decision.reason)}</span>
          </div>
          <div class="bot-preview-actions">
            <button type="button" id="bot-confirm-action" class="action-btn primary-btn compact-btn" title="Commit this previewed Bot action (Shortcut: Space, Undoable with Ctrl+Z)">
              ✓ Confirm Bot Action (Space)
            </button>
            ${
              isDeployPhase
                ? `
                  <button type="button" id="bot-autodeploy-btn" class="action-btn brass-btn compact-btn" title="Auto-step remaining Bot deployment placements into Turn 1">
                    ⚡ Auto-Deploy Bot
                  </button>
                `
                : ""
            }
            ${
              preview.overlay.actorUnitId
                ? `
                  <button type="button" id="bot-focus-unit" class="action-btn secondary-btn compact-btn" title="Center camera on acting Bot model">
                    🎯 Focus
                  </button>
                `
                : ""
            }
            <button type="button" id="bot-take-control" class="action-btn ghost-btn compact-btn" title="Switch ${escapeHtml(
              sideName
            )} to manual Human control">
              👤 Take Control
            </button>
          </div>
        </div>
      </div>
    `;

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-confirm-action")
      ?.addEventListener("click", () => {
        this.callbacks.onConfirmBotAction?.();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-autodeploy-btn")
      ?.addEventListener("click", () => {
        this.callbacks.onAutoDeployBot?.();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-focus-unit")
      ?.addEventListener("click", () => {
        if (preview.overlay.actorUnitId) {
          this.callbacks.onPanToUnit(preview.overlay.actorUnitId);
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#bot-take-control")
      ?.addEventListener("click", () => {
        this.store.setSideController(preview.awaitingSide, "human");
        this.callbacks.onToast(
          `${sideName} switched to Human control.`,
          "info"
        );
      });
  }

  private render(): void {
    this.clearPartnerHighlightIfOwned();
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const aiPreview = this.callbacks.aiPreviewCache?.getPreview(this.store) ?? null;

    // Priority 1: Pending reaction prompt (Human explicit choice OR Bot preview + manual override)
    // Post-roll `special_action_choice` and interactive `retreat_free_strike` render inline inside `CombatPanel`
    // while `renderActiveUnitBar` below stays visible with all other actions & End Activation gated.
    if (
      state.pendingReaction &&
      state.pendingReaction.kind !== "special_action_choice" &&
      state.pendingReaction.kind !== "retreat_free_strike" &&
      state.pendingReaction.kind !== "combat_scatter" &&
      state.pendingReaction.kind !== "combat_pre_injury" &&
      state.pendingReaction.kind !== "combat_ledge_fall" &&
      state.pendingReaction.kind !== "combat_post_damage"
    ) {
      const rxPrompt = describeReactionChoices(state, ruleset);
      if (rxPrompt) {
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderPendingReactionBanner(rxPrompt, aiPreview);
        return;
      }
    }

    // Priority 2: Active match waiting on a Bot-controlled side (preview-first with Confirm (Space))
    if (aiPreview) {
      this.rootEl.classList.remove("hidden");
      this.container.classList.add("has-activation-bar");
      this.renderBotPreviewBanner(aiPreview);
      return;
    }

    const act = state.activeActivation;

    // When an Activation is active, lock the Activation Bar strictly to the acting unit
    // so inspecting any other unit, terrain piece, or empty ground never hides or hijacks it.
    if (act) {
      const actingProfile = this.store.findUnitProfile(act.unitId);
      const actingUnit = state.units[act.unitId];
      if (
        actingProfile &&
        actingUnit &&
        !isUnitNonBlocking(actingUnit, ruleset.statusFlags)
      ) {
        if (this.lastSelectedUnitId !== actingProfile.id) {
          this.resetTransientForUnit(actingProfile.id);
        }
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderActiveUnitBar(actingProfile);
        return;
      }
    }

    const sel = this.store.getSelection();
    const awaitingSide = state.matchConfig
      ? getAwaitingSide(state, ruleset)
      : null;
    const isHumanAwaiting = Boolean(
      awaitingSide && !isSideAiControlled(state, awaitingSide)
    );

    if (!sel || sel.kind !== "unit") {
      this.resetTransientForUnit(null);
      if (
        state.matchConfig &&
        state.scenarioState?.phase === "activation" &&
        awaitingSide &&
        isHumanAwaiting
      ) {
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderHumanTurnPromptBar(awaitingSide);
        return;
      }
      if (
        state.matchConfig &&
        state.scenarioState?.phase === "deployment" &&
        awaitingSide &&
        isHumanAwaiting
      ) {
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderHumanDeploymentPromptBar(awaitingSide);
        return;
      }
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      this.container.classList.remove("has-activation-bar");
      return;
    }

    const profile = this.store.findUnitProfile(sel.id);
    const u = state.units[sel.id];
    if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
      this.resetTransientForUnit(null);
      if (
        state.matchConfig &&
        state.scenarioState?.phase === "activation" &&
        awaitingSide &&
        isHumanAwaiting
      ) {
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderHumanTurnPromptBar(awaitingSide);
        return;
      }
      if (
        state.matchConfig &&
        state.scenarioState?.phase === "deployment" &&
        awaitingSide &&
        isHumanAwaiting
      ) {
        this.rootEl.classList.remove("hidden");
        this.container.classList.add("has-activation-bar");
        this.renderHumanDeploymentPromptBar(awaitingSide);
        return;
      }
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      this.container.classList.remove("has-activation-bar");
      return;
    }

    if (this.lastSelectedUnitId !== profile.id) {
      this.resetTransientForUnit(profile.id);
    }

    this.rootEl.classList.remove("hidden");
    this.container.classList.add("has-activation-bar");
    this.renderIdleSelectedBar(profile);
  }
}
