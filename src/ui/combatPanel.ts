import type {
  CombatCanvasBadge,
  CombatCanvasOverlaySpec,
} from "../engine/canvas";
import {
  getBloodbathMarkerCost,
  getInjuryKeepCount,
  resolveGroundPointElevationZ,
} from "../engine/combat";
import { computeInjuryOdds, formatOddsPercent } from "../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitToPointLoS25D,
  distance2D,
  getBaseRadiiInches,
  isUnitNonBlocking,
} from "../engine/geometry";
import type { EngineStore } from "../engine/state";
import type {
  CombatActionMenuGroup,
  CombatActionMode,
  CombatTargetingState,
  MatchState,
  Point2D,
  RulesetConstants,
} from "../engine/types";
import {
  applyMatchAction,
  buildAffectedTargetInjuryPreviews,
  buildCombatPreviewContext,
  buildTargetDefenseProfile,
  clampOverindulgenceEnemyBloodSpend,
  collectGroundPointLoSOccluders,
  collectObjectiveGroups,
  collectUnitTraitTokens,
  computeUnitWeregildAndStats,
  evaluateScatterRing,
  evaluateUnitStuntModifiers,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  formatBloodbathMixLabel,
  formatToastActionOutcome,
  getBlackGrailBloodbathDiscount,
  getEligibleSinDonors,
  getEngagedOpposingUnits,
  getLockedTenderiserMaulState,
  getOpponentSpendableSuccessRollPools,
  getPendingCombatLedgeFall,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  getPendingRetreatFreeStrike,
  getPendingSpecialChoice,
  getScenarioDescriptor,
  getSpecialActionDisplayName,
  getTargetInjuryMarkerPool,
  isHumanGameplayDispatchLocked,
  isPendingMultiStepCombatReaction,
  isSideAiControlled,
  isSupplyRaidMatch,
  isUnitCurrentlyHiddenOrFaded,
  listAttackableSupplyCachesForUnit,
  listDeployedElitesForSide,
  previewUnitSpecialActionRoll,
  projectCursorToScatterAngle,
  resolveEffectiveTenderiserMaulMode,
  resolveEffectiveUnitMoveCharacteristic,
  resolveMultiStepCombatLedgeFall,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  resolveSideController,
  resolveUnitEffectiveFactionId,
  selectBestFreeStrikeAction,
  sideHasOverindulgence,
  sinAllocationMapToDeductions,
  startMultiStepCombatSubAttack,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasGures,
  unitHasUnholyTrinket,
  validateScatterCandidatePoint,
  validateSupplyCacheAttackTarget,
  type AffectedTargetInjuryPreview,
  type CombatAttackToggles,
  type CombatPreviewContext,
  type KnightlyCodePostDamageChoice,
  type MultiStepCombatResult,
  type PendingCombatLedgeFallPayload,
  type PendingCombatPostDamagePayload,
  type PendingCombatPreInjuryPayload,
  type PendingCombatScatterPayload,
  type PendingManualLedgeCheck,
  type PendingRetreatFreeStrikeInfo,
  type PendingSpecialActionChoice,
  type PerTargetInjuryDecision,
  type PerTargetInjuryModifiers,
  type SpecialChoiceOptionId,
  type TransientBotScatterVisual,
  type UnitCombatActionOption,
  type UnitSpecialActionKey,
  type UnitSpecialActionOption,
} from "../rulesets/v1_0";
import {
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  type ToastTone,
} from "./rightSidebar";
import { makeDraggable, type DraggableController } from "./draggable";
import {
  clampCombatHudLogDragPosition,
  measureVisibleBenchTourBarRect,
  measureVisibleGloriousDeedsOverlayRect,
  resolveCombatHudLogPlacement,
} from "./bottomHudClearance";
import {
  buildStep2InjuryModifierChips,
  formatFlatInjurySummary,
  partitionCombatModifiers,
  renderModifierChipsHtml,
  renderModifierRowsHtml,
  type ModifierChip,
} from "./combatModifierChips";
import type {
  XcomStep2HoverSnapshot,
  XcomStep2TargetCardEntry,
} from "./xcomHoverCard";
import {
  bindSinDonorChipEvents,
  clampManualSinAllocation,
  getTotalSinAllocated,
  isSinAllocationComplete,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinQueue,
  stripTrailingSinCostSuffix,
  topUpDeltaSinQueue,
  type SinDonorQueueState,
} from "./sinDonorChips";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface DarkStepperBoundsState {
  clampedValue: number;
  min: number;
  max: number;
  decDisabled: boolean;
  incDisabled: boolean;
  locked: boolean;
}

export function computeDarkStepperBoundsState(
  value: number,
  min: number,
  max: number
): DarkStepperBoundsState {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  const raw = Number.isFinite(value) ? value : safeMin;
  const clampedValue = Math.max(safeMin, Math.min(safeMax, raw));
  const locked = safeMin >= safeMax;
  return {
    clampedValue,
    min: safeMin,
    max: safeMax,
    decDisabled: locked || clampedValue <= safeMin,
    incDisabled: locked || clampedValue >= safeMax,
    locked,
  };
}

export function stepDarkStepperValue(
  currentValue: number,
  deltaDir: 1 | -1,
  min: number,
  max: number,
  step = 1
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const base = Number.isFinite(currentValue) ? currentValue : min;
  return computeDarkStepperBoundsState(base + deltaDir * safeStep, min, max)
    .clampedValue;
}

function renderDarkStepperHtml(opts: {
  id: string;
  min: number;
  max: number;
  value: number;
  step?: number;
  title?: string;
  disabled?: boolean;
  dataAttrs?: Record<string, string>;
}): string {
  const step = opts.step ?? 1;
  const bounds = computeDarkStepperBoundsState(opts.value, opts.min, opts.max);
  const inputDisabled = Boolean(opts.disabled || bounds.locked);
  const titleAttr = opts.title ? ` title="${escapeHtml(opts.title)}"` : "";
  const extraData = opts.dataAttrs
    ? Object.entries(opts.dataAttrs)
        .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`)
        .join("")
    : "";
  return `
    <div class="cbt-stepper${inputDisabled ? " is-locked" : ""}" data-stepper-wrap="${escapeHtml(opts.id)}">
      <input
        type="number"
        id="${escapeHtml(opts.id)}"
        class="field-input compact-input cbt-num cbt-stepper-input"
        min="${bounds.min}"
        max="${bounds.max}"
        step="${step}"
        value="${bounds.clampedValue}"${titleAttr}${extraData}${inputDisabled ? " disabled" : ""}
      />
      <div class="cbt-stepper-arrows">
        <button
          type="button"
          class="cbt-step-arrow cbt-step-up"
          data-stepper-target="${escapeHtml(opts.id)}"
          data-stepper-dir="1"
          aria-label="Increment"
          tabindex="-1"
          ${bounds.incDisabled || inputDisabled ? "disabled" : ""}
        >▲</button>
        <button
          type="button"
          class="cbt-step-arrow cbt-step-down"
          data-stepper-target="${escapeHtml(opts.id)}"
          data-stepper-dir="-1"
          aria-label="Decrement"
          tabindex="-1"
          ${bounds.decDisabled || inputDisabled ? "disabled" : ""}
        >▼</button>
      </div>
    </div>
  `;
}

function readInputBoundAttr(
  el: HTMLInputElement,
  attr: "min" | "max" | "step"
): number {
  const rawProp = el[attr];
  const raw =
    typeof rawProp === "string" && rawProp.length > 0
      ? rawProp
      : el.getAttribute(attr) ?? "";
  return Number.parseFloat(raw);
}

function parseManualDiceCsv(raw: string): number[] | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const nums = cleaned
    .split(/[\s,;]+/)
    .map((tok) => Number.parseInt(tok, 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 6);
  return nums.length > 0 ? nums : null;
}

export const BLAST_GROUND_INNER_CORE_SNAP_RATIO = 0.55;

export function shouldDefaultGroundTargetMode(
  action: Pick<
    UnitCombatActionOption,
    "allowGroundPointTarget" | "isGrenade" | "parsed"
  >
): boolean {
  return Boolean(
    action.allowGroundPointTarget &&
      !action.isGrenade &&
      action.parsed.blastRadiusInches > 0
  );
}

/**
 * Gentle inner-core snap for non-Grenade `BLAST` weapons/spells while `⊕ Ground` is active:
 * when the pointer lands within `<= 0.55 * baseRadius` of a legal targetable enemy unit's center
 * (torso core only — never outer rim `0.55..1.0 * baseRadius` or empty ground between bases),
 * snaps to direct unit targeting so direct-hit rules (`Infernal Strike` DEADLY, 3-Sin `Burning Inferno`
 * IGNORE ARMOUR) trigger naturally.
 */
export function findInnerCoreBlastSnapTargetUnitId(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  worldPoint: Point2D;
}): string | null {
  const { state, ruleset, attackerId, action, worldPoint } = input;
  if (!action.allowGroundPointTarget || action.isGrenade) return null;

  const attackerProfile =
    state.rosters.south.profiles.find((p) => p.id === attackerId) ??
    state.rosters.north.profiles.find((p) => p.id === attackerId);
  if (!attackerProfile) return null;

  const enemyProfiles =
    attackerProfile.side === "south"
      ? state.rosters.north.profiles
      : state.rosters.south.profiles;

  let bestUnitId: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const enemy of enemyProfiles) {
    const enemyState = state.units[enemy.id];
    if (!enemyState || isUnitNonBlocking(enemyState, ruleset.statusFlags)) {
      continue;
    }
    if (isUnitCurrentlyHiddenOrFaded(state, ruleset, enemy, enemyState)) {
      continue;
    }
    const { rx, ry } = getBaseRadiiInches(enemy.base);
    const baseRadius = Math.min(rx, ry);
    const snapRadius = baseRadius * BLAST_GROUND_INNER_CORE_SNAP_RATIO;
    const dist = distance2D(worldPoint, enemyState);
    if (dist > snapRadius + 1e-6 || dist >= bestDist) continue;

    const directPreview = buildCombatPreviewContext({
      state,
      ruleset,
      attackerId,
      action,
      targetUnitId: enemy.id,
    });
    if (directPreview?.legality.legal) {
      bestDist = dist;
      bestUnitId = enemy.id;
    }
  }

  return bestUnitId;
}

export interface CombatPanelCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onTogglesChanged?: () => void;
  onFocusRequested?: () => void;
  onActionResolved?: () => void;
  onTransientBotScatter?: (vis: TransientBotScatterVisual) => void;
  isHumanDispatchLocked?: () => { locked: boolean; reason?: string | null };
  onBeforeHumanAction?: () => void;
  onResetCombatFxNonces?: () => void;
  canReplayLatest?: () => boolean;
  isReplayActive?: () => boolean;
  onReplayLatest?: () => void;
  onStopReplay?: () => void;
}

export class CombatPanel {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: CombatPanelCallbacks;

  private panelEl: HTMLDivElement;
  private hudLogEl: HTMLDivElement;
  private hudLogExpanded = false;
  private docked = false;
  private bottomBarMounted = false;
  private dockMountEl: HTMLElement | null = null;
  private showingTaediumUnitId: string | null = null;
  private panelDrag: DraggableController;
  private hudLogDrag: DraggableController;

  // Transient UI state while targeting/resolving an attack
  private toggles: CombatAttackToggles = {};
  private perTargetModifiers: Record<string, PerTargetInjuryModifiers> = {};
  private attackerSinAlloc: Record<string, number> = {};
  private attackerSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  private attackerSinSeeded = false;
  private defenderSerpentSinAlloc: Record<string, number> = {};
  private defenderSerpentSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  private defenderSerpentSinSeeded = false;
  private defenderOracleSinAlloc: Record<string, number> = {};
  private defenderOracleSinQueue: SinDonorQueueState = { donorOrder: [], autoFilledCount: 0 };
  private defenderOracleSinSeeded = false;
  private scatterAngleDeg = 0;
  private mortalSufferingCount = 0;
  private mortalSufferingRecipientId = "";
  private perversionStripCount = 0;
  private oracleBeastCloakUsed = false;
  private tormentorPullInches = 12;

  private showManualDiceInputs = false;
  private manualRedirectDieText = "";
  private manualActionDiceText = "";
  private manualInjuryDiceText = "";
  private pendingManualLedgeChecks: PendingManualLedgeCheck[] = [];
  private manualLedgeSaveByUnit: Record<string, string> = {};
  private manualLedgeFallInjByUnit: Record<string, string> = {};

  private lastAttackSignature = "";
  private lastActionScopeKey = "";
  private swingingAttackedTargetIds: string[] = [];
  private activeDeckUnitId: string | null = null;
  private lastAffectedTargetIds: string[] = [];

  // Sibling `★ Actions` bottom resolver state
  private specialActionsAttackerId: string | null = null;
  private specialActionSelectedId: UnitSpecialActionKey | null = null;
  private specialActionTargetId: string | null = null;
  private specialActionBlessSpent = 0;
  private specialActionBloodSpent = 0;
  private specialActionInfectionSpent = 0;
  private specialActionManualMod = 0;
  private specialActionManualDiceText = "";
  private specialActionManualInjText = "";
  private specialActionManualD3Text = "";
  private specialActionShowManual = false;
  private specialActionUseUnholyTrinket = false;

  // Interactive Retreat Free Strike bar transient modifier state (resets per queued strike)
  private retreatFsKey = "";
  private retreatFsStrikerBless = 0;
  private retreatFsStrikerBlood = 0;
  private retreatFsStrikerInfect = 0;
  private retreatFsManualActD = 0;
  private retreatFsTargetBlood = 0;
  private retreatFsTargetInfect = 0;
  private retreatFsTargetBless = 0;
  private retreatFsUseBloodbath = false;
  private retreatFsManualInjD = 0;
  private retreatFsManualFlat = 0;
  private retreatFsShowManual = false;
  private retreatFsManualActCsv = "";
  private retreatFsManualInjCsv = "";

  // Multi-step Step 2 (`combat_pre_injury`) transient drawer state (resets per reactionId)
  private step2ReactionId = "";
  private step2UseBloodMagic = false;
  private step2BloodMagicSinAlloc: Record<string, number> = {};
  private step2BloodMagicSinQueue: SinDonorQueueState = {
    donorOrder: [],
    autoFilledCount: 0,
  };
  private step2BloodMagicSeeded = false;
  private step2BowOfLetheMode: "injury_dice" | "ignore_armour" = "injury_dice";
  private step2UseSurgicalStrike = false;
  private step2UseVileFerment = false;
  private step2PerTargetModifiers: Record<string, PerTargetInjuryModifiers> = {};
  private step2ShowManualInjury = false;
  private step2ManualInjuryCsv = "";

  // Interactive Ledge-Fall (`combat_ledge_fall`) transient drawer state (resets per reactionId+target)
  private ledgeReactionKey = "";
  private ledgeBlessSpent = 0;
  private ledgeBloodSpent = 0;
  private ledgeInfectSpent = 0;
  private ledgeShowManual = false;
  private ledgeManualActionCsv = "";
  private ledgeManualFallInjCsv = "";

  // Post-roll D3 Heal & Stand-Up allocator transient state (resets per reactionId)
  private d3AllocReactionId = "";
  private d3AllocStandUp = false;
  private d3AllocBlood = 0;
  private d3AllocInfect = 0;
  private tradeAllocReactionId = "";
  private tradeAllocSelfCount = 0;

  // Unified post-roll branch choice bar state (keyed on `${reactionId}:${activeHookKind}`)
  private postRollChoiceReactionKey = "";
  private postDeploySecretKey = "";
  private postDeploySecretSide: "south" | "north" | null = null;
  private postDeployAssetId: string | null = null;
  private postDeployMarkIds: string[] = [];
  private postDeployPriorityObjId: string | null = null;

  /**
   * Returns the live uncommitted Secret Intel picks while the active human player
   * is choosing during `"post_deploy_secret"` (cleared immediately upon lock).
   */
  public getStagedPostDeploySecretPreview(): {
    side: "south" | "north";
    assetUnitId: string | null;
    markUnitIds: string[];
    priorityObjectiveId: string | null;
  } | null {
    const state = this.store.getState();
    if (
      state.scenarioState?.phase !== "post_deploy_secret" ||
      !this.postDeploySecretSide ||
      !this.postDeploySecretKey
    ) {
      return null;
    }
    return {
      side: this.postDeploySecretSide,
      assetUnitId: this.postDeployAssetId,
      markUnitIds: [...this.postDeployMarkIds],
      priorityObjectiveId: this.postDeployPriorityObjId,
    };
  }

  /**
   * Triggers the primary enabled action button for an active pending reaction drawer
   * (`combat_pre_injury`, `combat_ledge_fall`, `combat_post_damage`, `retreat_free_strike`,
   * `special_action_choice`, or `post_deploy_secret`) so `Space` advances 1 sub-step at a time.
   */
  public triggerPrimaryPendingReactionAction(): boolean {
    if (this.panelEl.classList.contains("hidden")) return false;
    const selectors = [
      "#cbt-scatter-autopick-btn",
      "#cbt-step2-roll-btn",
      "#cbt-ledge-roll-btn",
      "#cbt-choice-apply-btn",
      "#cbt-rfs-roll-btn",
      "#pds-lock-btn",
    ];
    for (const sel of selectors) {
      const btn = this.panelEl.querySelector<HTMLButtonElement>(sel);
      if (btn && !btn.disabled) {
        btn.click();
        return true;
      }
    }
    return false;
  }
  private postRollSelectedChoiceId = "";

  private onDocumentKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (this.panelEl.classList.contains("hidden")) return;
    const active =
      typeof document !== "undefined" ? document.activeElement : null;
    if (
      active &&
      (active.tagName === "INPUT" ||
        active.tagName === "TEXTAREA" ||
        active.tagName === "SELECT" ||
        (active as HTMLElement).isContentEditable)
    ) {
      return;
    }
    const applyBtn = this.panelEl.querySelector<HTMLButtonElement>(
      "#cbt-choice-apply-btn"
    );
    if (!applyBtn || applyBtn.disabled) return;
    e.preventDefault();
    applyBtn.click();
  };

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: CombatPanelCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.panelEl = document.createElement("div");
    this.panelEl.id = "combat-resolution-panel";
    this.panelEl.className = "combat-panel hidden";
    this.panelEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.panelEl.addEventListener("wheel", (e) => e.stopPropagation());
    this.container.appendChild(this.panelEl);

    this.hudLogEl = document.createElement("div");
    this.hudLogEl.id = "combat-hud-log";
    this.hudLogEl.className = "combat-hud-log hidden";
    this.hudLogEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.hudLogEl.addEventListener("wheel", (e) => e.stopPropagation());
    this.container.appendChild(this.hudLogEl);

    this.panelDrag = makeDraggable(this.panelEl, ".cbt-head", {
      boundsEl: this.container,
      paddingPx: 10,
      onDragStart: () => {
        if (this.docked) {
          this.panelDrag.resetPosition();
        }
      },
    });
    this.hudLogDrag = makeDraggable(this.hudLogEl, ".cbt-hud-drag-bar", {
      boundsEl: this.container,
      paddingPx: 10,
      clampCoords: (coords, ctx) => {
        const stageRect =
          typeof this.container.getBoundingClientRect === "function"
            ? this.container.getBoundingClientRect()
            : { left: 0, top: 0, width: ctx.boundsW, height: ctx.boundsH };
        const benchBarRect = measureVisibleBenchTourBarRect(this.container);
        const deedsRect = measureVisibleGloriousDeedsOverlayRect(this.container);
        return clampCombatHudLogDragPosition(coords, {
          panelW: ctx.panelW,
          panelH: ctx.panelH,
          stageRect: {
            left: stageRect.left,
            top: stageRect.top,
            width: stageRect.width || ctx.boundsW || 1000,
            height: stageRect.height || ctx.boundsH || 700,
          },
          benchBarRect,
          extraObstacleRects: deedsRect ? [deedsRect] : undefined,
          edgePadPx: 10,
        });
      },
      onReset: () => this.syncHudLogClearance(),
    });

    if (typeof ResizeObserver !== "undefined") {
      try {
        const ro = new ResizeObserver(() => this.syncHudLogClearance());
        ro.observe(this.container);
        const existingTourBar =
          this.container.querySelector<HTMLElement>("#bench-tour-bar");
        if (existingTourBar) ro.observe(existingTourBar);
      } catch {
        // Ignore headless observer stubs
      }
    }
    if (typeof MutationObserver !== "undefined") {
      try {
        const mo = new MutationObserver((records) => {
          for (const rec of records) {
            const tgt = rec.target as HTMLElement | null;
            if (
              tgt === this.container ||
              tgt?.id === "bench-tour-bar" ||
              tgt?.classList?.contains("bench-tour-bar")
            ) {
              this.syncHudLogClearance();
              return;
            }
          }
        });
        mo.observe(this.container, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style"],
        });
      } catch {
        // Ignore headless observer stubs
      }
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => this.syncHudLogClearance());
    }

    this.render();
    this.store.subscribe(() => this.render());
    if (typeof document !== "undefined") {
      document.addEventListener("keydown", this.onDocumentKeyDown);
    }
  }

  private renderMultiTargetScrollSectionHtml(
    rowsHtml: string,
    rowCount: number
  ): string {
    if (rowCount <= 1) {
      return `<div class="cbt-targets-section is-single">${rowsHtml}</div>`;
    }
    const overflowCount = Math.max(0, rowCount - 3);
    const headerHtml =
      overflowCount > 0
        ? `<div class="cbt-targets-header"><span class="cbt-targets-count-badge" data-cbt-targets-count="${rowCount}">Targets Hit (${rowCount})</span></div>`
        : "";
    const cueHtml =
      overflowCount > 0
        ? `<div class="cbt-scroll-cue" data-cbt-scroll-cue>▾ +${overflowCount} more target${
            overflowCount === 1 ? "" : "s"
          } — scroll</div>`
        : "";
    return `<div class="cbt-targets-section is-multi">${headerHtml}<div class="cbt-targets-scroll">${rowsHtml}${cueHtml}</div></div>`;
  }

  private bindMultiTargetScrollCue(): void {
    const scrollEl = this.panelEl.querySelector<HTMLElement>(
      ".cbt-targets-scroll"
    );
    const cueEl = scrollEl?.querySelector<HTMLElement>("[data-cbt-scroll-cue]");
    if (!scrollEl || !cueEl) return;
    const syncCue = (): void => {
      const atBottom =
        scrollEl.scrollHeight > scrollEl.clientHeight &&
        scrollEl.scrollTop + scrollEl.clientHeight >=
          scrollEl.scrollHeight - 4;
      cueEl.classList.toggle("is-at-bottom", atBottom);
    };
    scrollEl.addEventListener("scroll", syncCue);
  }

  getRootEl(): HTMLDivElement {
    return this.panelEl;
  }

  getHudLogEl(): HTMLDivElement {
    return this.hudLogEl;
  }

  resetHudLogState(): void {
    this.hudLogExpanded = false;
    this.hudLogDrag.resetPosition();
    this.hudLogEl.classList.add("hidden");
    this.hudLogEl.innerHTML = "";
    this.callbacks.onResetCombatFxNonces?.();
  }

  syncHudLogClearance(): number {
    if (this.hudLogEl.classList.contains("hidden")) {
      return 72;
    }
    const rawStage =
      typeof this.container.getBoundingClientRect === "function"
        ? this.container.getBoundingClientRect()
        : null;
    const stageRect = {
      left: rawStage?.left ?? 0,
      top: rawStage?.top ?? 0,
      width:
        rawStage && Number.isFinite(rawStage.width) && rawStage.width > 10
          ? rawStage.width
          : 1000,
      height:
        rawStage && Number.isFinite(rawStage.height) && rawStage.height > 10
          ? rawStage.height
          : 700,
    };
    const rawLog =
      typeof this.hudLogEl.getBoundingClientRect === "function"
        ? this.hudLogEl.getBoundingClientRect()
        : null;
    const benchBarRect = measureVisibleBenchTourBarRect(this.container);
    const isCustom = this.hudLogDrag.isCustomPositioned();

    if (isCustom) {
      this.hudLogDrag.clampIntoBounds();
      const afterTop = Number.parseFloat(this.hudLogEl.style.top || "72");
      return Number.isFinite(afterTop) ? afterTop : 72;
    }

    const placement = resolveCombatHudLogPlacement({
      stageRect,
      hudLogRect: rawLog
        ? {
            left: rawLog.left,
            top: rawLog.top,
            right: rawLog.right,
            bottom: rawLog.bottom,
            width: rawLog.width,
            height: rawLog.height,
          }
        : null,
      benchBarRect,
      isCustomPositioned: false,
    });

    const topPx = `${placement.top}px`;
    if (typeof this.hudLogEl.style?.setProperty === "function") {
      this.hudLogEl.style.setProperty("--combat-hud-log-top", topPx);
    } else if (this.hudLogEl.style) {
      (this.hudLogEl.style as unknown as Record<string, string>)[
        "--combat-hud-log-top"
      ] = topPx;
    }
    this.hudLogEl.style.top = topPx;
    this.hudLogEl.setAttribute("data-hud-log-top-px", String(placement.top));
    return placement.top;
  }

  isDocked(): boolean {
    return this.docked;
  }

  isShowingTaediumForUnit(unitId: string): boolean {
    return this.isOpen() && this.showingTaediumUnitId === unitId;
  }

  /**
   * Re-parents the Tactical Combat panel inside an explicit dock container (`.is-docked`)
   * or restores it to the floating canvas stage container without duplicating listeners.
   */
  setDockMount(dockSlotEl: HTMLElement | null): void {
    if (this.dockMountEl === dockSlotEl && !this.bottomBarMounted) return;
    this.dockMountEl = dockSlotEl;
    this.bottomBarMounted = false;
    this.docked = Boolean(dockSlotEl);
    this.panelEl.classList.remove("is-bottom-bar");
    if (dockSlotEl) {
      this.panelDrag.resetPosition();
      this.panelEl.style.left = "";
      this.panelEl.style.top = "";
      this.panelEl.style.bottom = "";
      this.panelEl.classList.add("is-docked");
      dockSlotEl.appendChild(this.panelEl);
    } else {
      this.panelEl.classList.remove("is-docked");
      this.container.appendChild(this.panelEl);
    }
  }

  /**
   * Mounts the Tactical Combat panel as a slim 2-row horizontal strip (`.is-bottom-bar`)
   * directly above and spanning the bottom `ActivationBar` container.
   */
  setBottomBarMount(bottomSlotEl: HTMLElement | null): void {
    if (this.dockMountEl === bottomSlotEl && this.bottomBarMounted === Boolean(bottomSlotEl)) {
      return;
    }
    this.dockMountEl = bottomSlotEl;
    this.bottomBarMounted = Boolean(bottomSlotEl);
    this.docked = Boolean(bottomSlotEl);
    this.panelEl.classList.remove("is-docked");
    if (bottomSlotEl) {
      this.panelDrag.resetPosition();
      this.panelEl.style.left = "";
      this.panelEl.style.top = "";
      this.panelEl.style.bottom = "";
      this.panelEl.classList.add("is-bottom-bar");
      bottomSlotEl.appendChild(this.panelEl);
    } else {
      this.panelEl.classList.remove("is-bottom-bar");
      this.container.appendChild(this.panelEl);
    }
    this.render();
  }

  isOpen(): boolean {
    const st = this.store.getState();
    return Boolean(
      this.store.getCombatTargeting() ||
        this.specialActionsAttackerId ||
        getPendingRetreatFreeStrike(st) ||
        isPendingMultiStepCombatReaction(st)
    );
  }

  isSpecialActionsOpenForUnit(unitId: string): boolean {
    return this.specialActionsAttackerId === unitId;
  }

  private resetRetreatFsModifiers(): void {
    this.retreatFsStrikerBless = 0;
    this.retreatFsStrikerBlood = 0;
    this.retreatFsStrikerInfect = 0;
    this.retreatFsManualActD = 0;
    this.retreatFsTargetBlood = 0;
    this.retreatFsTargetInfect = 0;
    this.retreatFsTargetBless = 0;
    this.retreatFsUseBloodbath = false;
    this.retreatFsManualInjD = 0;
    this.retreatFsManualFlat = 0;
    this.retreatFsShowManual = false;
    this.retreatFsManualActCsv = "";
    this.retreatFsManualInjCsv = "";
  }

  /**
   * Resets all transient manual roll modifier steppers (`±ActD`, `±InjD`, `±Flat`,
   * manual marker spends, physical dice inputs) across both CombatPanel and `★ Actions`.
   */
  resetTransientRollModifiers(): void {
    this.resetTogglesForNewAction();
    this.showManualDiceInputs = false;
    this.specialActionBlessSpent = 0;
    this.specialActionBloodSpent = 0;
    this.specialActionInfectionSpent = 0;
    this.specialActionManualMod = 0;
    this.specialActionManualDiceText = "";
    this.specialActionManualInjText = "";
    this.specialActionManualD3Text = "";
    this.specialActionShowManual = false;
    this.specialActionUseUnholyTrinket = false;
    this.retreatFsKey = "";
    this.resetRetreatFsModifiers();
  }

  close(): boolean {
    const hadTargeting = Boolean(this.store.getCombatTargeting());
    const hadSpecial = Boolean(this.specialActionsAttackerId);
    this.resetTransientRollModifiers();
    this.lastActionScopeKey = "";
    if (!this.store.getState().pendingReaction) {
      this.callbacks.onResetCombatFxNonces?.();
    }
    if (!hadTargeting && !hadSpecial) return false;
    this.specialActionsAttackerId = null;
    this.specialActionSelectedId = null;
    this.specialActionTargetId = null;
    if (hadTargeting) {
      this.store.clearCombatTargeting();
    } else {
      this.render();
      this.callbacks.onTogglesChanged?.();
    }
    return true;
  }

  /**
   * Opens the horizontal bottom `★ Actions` resolver for `attackerId` (Torture ACTION +
   * all scripted M5D–M5H unit special ACTIONs).
   */
  openSpecialActionsForUnit(
    attackerId: string,
    preferredActionId?: UnitSpecialActionKey
  ): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const options = extractUnitSpecialActions(state, ruleset, attackerId);
    if (options.length === 0) {
      this.callbacks.onToast(
        "No special ACTIONs available on this unit.",
        "error"
      );
      return false;
    }

    const chosen =
      (preferredActionId
        ? options.find((o) => o.actionId === preferredActionId)
        : undefined) ??
      options.find((o) => o.enabled) ??
      options[0];

    this.specialActionsAttackerId = attackerId;
    this.specialActionSelectedId = chosen.actionId;
    this.specialActionTargetId = chosen.legalTargets[0]?.unitId ?? null;
    this.specialActionBlessSpent = 0;
    this.specialActionBloodSpent = 0;
    this.specialActionInfectionSpent = 0;
    this.specialActionManualMod = 0;
    this.specialActionManualDiceText = "";
    this.specialActionManualInjText = "";
    this.specialActionManualD3Text = "";
    this.specialActionShowManual = false;
    this.specialActionUseUnholyTrinket = false;

    if (chosen.dispatchKind === "combat_torture" || chosen.dispatchKind === "combat_trample") {
      const combatActs = extractUnitCombatActions(state, ruleset, attackerId, {
        ignoreActivationLocks: state.activeActivation?.unitId !== attackerId,
      });
      const combatSpecialAct =
        chosen.dispatchKind === "combat_torture"
          ? combatActs.find((a) => a.actionMode === "torture")
          : combatActs.find((a) => a.isTrampleAction);
      if (combatSpecialAct) {
        this.resetTogglesForNewAction();
        this.store.setCombatTargeting({
          attackerId,
          actionMode: combatSpecialAct.actionMode,
          actionKey: combatSpecialAct.actionKey,
          menuGroup: "all",
          isOffHand: false,
          groundTargetMode: false,
          lockedTargetUnitId: chosen.legalTargets[0]?.unitId ?? null,
          lockedTargetPoint: null,
          lockedExtraTargetIds: [],
          subAttackIndex: 1,
          subAttackTotal: 1,
        });
        this.callbacks.onTogglesChanged?.();
        return true;
      }
    }

    if (this.store.getCombatTargeting()) {
      this.store.clearCombatTargeting();
    }
    this.render();
    this.callbacks.onTogglesChanged?.();
    return true;
  }

  /**
   * Opens targeting & resolution for `attackerId` in a preferred `mode` (`shoot`, `fight`, `free_strike`, `torture`, `spell`)
   * or specific `actionKey`.
   */
  openForUnit(
    attackerId: string,
    opts?: {
      preferredMode?: CombatActionMode;
      actionKey?: string;
      freeStrikeOnly?: boolean;
      ignoreActivationLocks?: boolean;
      sinDeductions?: { unitId: string; amount: number }[];
    }
  ): boolean {
    if (opts?.preferredMode === "torture") {
      return this.openSpecialActionsForUnit(attackerId, "torture");
    }
    this.specialActionsAttackerId = null;
    this.specialActionSelectedId = null;
    this.specialActionTargetId = null;
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const allActions = extractUnitCombatActions(state, ruleset, attackerId, {
      freeStrikeOnly: opts?.freeStrikeOnly,
      ignoreActivationLocks: opts?.ignoreActivationLocks,
    });
    const menuGroup: CombatActionMenuGroup = opts?.freeStrikeOnly
      ? "free_strike"
      : opts?.preferredMode === "shoot"
      ? "shoot"
      : opts?.preferredMode === "fight"
      ? "fight"
      : opts?.preferredMode === "spell"
      ? "spell"
      : "all";
    const actions = filterCombatActionsForMenuGroup(allActions, menuGroup);
    if (actions.length === 0) {
      this.callbacks.onToast(
        menuGroup === "shoot"
          ? "No ranged Shoot weapons available on this unit."
          : menuGroup === "fight"
          ? "No Fight melee weapons available on this unit."
          : menuGroup === "spell"
          ? "No Cast Spell combat actions available on this unit."
          : "No combat actions available on this unit.",
        "error"
      );
      return false;
    }

    let chosen: UnitCombatActionOption | undefined;
    if (opts?.actionKey) {
      chosen = actions.find((a) => a.actionKey === opts.actionKey);
    }
    if (!chosen && opts?.preferredMode) {
      chosen =
        actions.find(
          (a) => a.actionMode === opts.preferredMode && a.enabled
        ) ?? actions.find((a) => a.actionMode === opts.preferredMode);
    }
    if (!chosen) {
      chosen = actions.find((a) => a.enabled) ?? actions[0];
    }

    this.resetTogglesForNewAction();
    if (opts?.sinDeductions && opts.sinDeductions.length > 0) {
      const order: string[] = [];
      for (const d of opts.sinDeductions) {
        const amt = Math.round(d.amount);
        if (amt > 0) {
          this.attackerSinAlloc[d.unitId] =
            (this.attackerSinAlloc[d.unitId] ?? 0) + amt;
          for (let i = 0; i < amt; i++) order.push(d.unitId);
        }
      }
      this.attackerSinQueue = { donorOrder: order, autoFilledCount: 0 };
      this.attackerSinSeeded = true;
    }
    // Deliverable 3: When opening in melee (`Fight`) mode, auto-select declared Charge target
    // (if legal) or closest legal melee enemy (`<= 1.0"` & 2.5D LoS), falling back to closest
    // attackable scenario marker (e.g. Supply Cache) when unengaged.
    let autoLockedTargetUnitId: string | null = null;
    let autoLockedTargetMarkerId: string | null = null;
    if (menuGroup === "fight" || chosen.actionMode === "fight") {
      const attackerProf = this.store.findUnitProfile(attackerId);
      const attackerState = state.units[attackerId];
      if (attackerProf && attackerState) {
        const engaged = getEngagedOpposingUnits(state, ruleset, attackerId);
        const unitOccluders = collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [attackerId]
        );
        const legalMeleeEnemies = engaged
          .filter((e) => {
            const ep = this.store.findUnitProfile(e.unitId);
            const eu = state.units[e.unitId];
            if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) {
              return false;
            }
            const los = computeLoS25D({
              observerProfile: attackerProf,
              observerState: attackerState,
              targetProfile: ep,
              targetState: eu,
              terrain: state.terrain,
              statusFlags: ruleset.statusFlags,
              infiniteHeightTags: ruleset.los?.infiniteHeightTags,
              unitOccluders,
            });
            return los.status !== "BLOCKED";
          })
          .sort(
            (a, b) => a.gap3D - b.gap3D || a.unitId.localeCompare(b.unitId)
          );

        const actNow = state.activeActivation;
        const declaredChargeId =
          actNow &&
          actNow.unitId === attackerId &&
          actNow.chargeSucceeded !== false
            ? actNow.declaredChargeTargetId ?? actNow.chargeTargetIds[0] ?? null
            : null;

        if (
          declaredChargeId &&
          legalMeleeEnemies.some((e) => e.unitId === declaredChargeId)
        ) {
          autoLockedTargetUnitId = declaredChargeId;
        } else if (legalMeleeEnemies.length > 0) {
          autoLockedTargetUnitId = legalMeleeEnemies[0].unitId;
        } else if (isSupplyRaidMatch(state)) {
          const caches = listAttackableSupplyCachesForUnit(
            state,
            ruleset,
            attackerId,
            chosen
          );
          if (caches.length > 0) {
            autoLockedTargetMarkerId = caches[0].cache.id;
          }
        }
      }
    }

    this.store.dismissUnpinnedLoS();
    this.store.setCombatTargeting({
      attackerId,
      actionMode: chosen.actionMode,
      actionKey: chosen.actionKey,
      menuGroup,
      isOffHand: chosen.isOffHand,
      sinCost: chosen.sinCostFixed,
      sinDeductions: opts?.sinDeductions,
      groundTargetMode: shouldDefaultGroundTargetMode(chosen),
      lockedTargetUnitId: autoLockedTargetUnitId,
      lockedTargetPoint: null,
      lockedTargetMarkerId: autoLockedTargetMarkerId,
      lockedExtraTargetIds: [],
      subAttackIndex: 1,
      subAttackTotal: chosen.subAttackCount,
    });
    if (autoLockedTargetUnitId) {
      this.activeDeckUnitId = autoLockedTargetUnitId;
    }
    this.callbacks.onFocusRequested?.();
    this.callbacks.onTogglesChanged?.();
    return true;
  }

  /**
   * Programmatically pre-arms a Proving Ground tour step (`shoot`, `melee`, combat `spell`,
   * or `special_action`) with exact weapon/spell/action, firing mode, Sin tier, and locked target.
   */
  armForTourStep(opts: {
    actorId: string;
    mode: "shoot" | "melee" | "spell" | "special_action";
    weaponId?: string;
    spellId?: string;
    actionId?: string;
    targetId?: string;
    targetScenarioMarkerId?: string;
    groundPoint?: { x: number; y: number; z: number };
    firingMode?: string;
    sinTier?: 1 | 2 | 3;
  }): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    if (opts.mode === "special_action") {
      const actionKey = opts.actionId as UnitSpecialActionKey | undefined;
      if (!actionKey) return false;
      const opened = this.openSpecialActionsForUnit(opts.actorId, actionKey);
      if (!opened) return false;
      if (actionKey === "torture" || actionKey === "trample") {
        const ct = this.store.getCombatTargeting();
        if (ct && opts.targetId) {
          this.store.setCombatTargeting({
            ...ct,
            lockedTargetUnitId: opts.targetId,
          });
        }
      } else if (opts.targetId) {
        const specialOpts = extractUnitSpecialActions(state, ruleset, opts.actorId);
        const matched = specialOpts.find((o) => o.actionId === actionKey);
        if (matched?.legalTargets.some((t) => t.unitId === opts.targetId)) {
          this.specialActionTargetId = opts.targetId;
          this.render();
        }
      }
      this.callbacks.onTogglesChanged?.();
      return true;
    }

    this.specialActionsAttackerId = null;
    this.specialActionSelectedId = null;
    this.specialActionTargetId = null;

    const preferredMode: CombatActionMode =
      opts.mode === "melee"
        ? "fight"
        : opts.mode === "spell"
        ? "spell"
        : "shoot";
    const menuGroup: CombatActionMenuGroup = preferredMode;
    const allActions = extractUnitCombatActions(state, ruleset, opts.actorId, {
      ignoreActivationLocks: state.activeActivation?.unitId !== opts.actorId,
    });
    const actions = filterCombatActionsForMenuGroup(allActions, menuGroup);
    if (actions.length === 0) return false;

    let chosen: UnitCombatActionOption | undefined;
    if (opts.mode === "spell" && opts.spellId) {
      const lowSpell = opts.spellId.toLowerCase();
      chosen =
        actions.find(
          (a) =>
            a.sourceId.toLowerCase() === lowSpell &&
            (opts.sinTier === undefined || a.sinCostFixed === opts.sinTier)
        ) ?? actions.find((a) => a.sourceId.toLowerCase() === lowSpell);
    } else if (opts.weaponId) {
      const lowWep = opts.weaponId.toLowerCase();
      chosen =
        actions.find((a) => a.sourceId.toLowerCase() === lowWep && a.enabled) ??
        actions.find((a) => a.sourceId.toLowerCase() === lowWep);
    } else {
      chosen = actions.find((a) => a.enabled) ?? actions[0];
    }
    if (!chosen) return false;

    this.resetTogglesForNewAction();
    const lowMode = opts.firingMode?.toLowerCase() ?? "";
    if (lowMode === "overcharge" && chosen.canPuntGunOvercharge) {
      this.toggles.usePuntGunOvercharge = true;
    }
    if (lowMode === "full_auto" && chosen.canAutocannonFullAuto) {
      this.toggles.useAutocannonFullAuto = true;
    }
    if ((lowMode === "crushing" || lowMode === "swinging") && chosen.isTenderiserMaul) {
      this.toggles.tenderiserMaulMode = lowMode;
    }

    const attackerProf = this.store.findUnitProfile(opts.actorId);
    const sinCost = chosen.sinCostFixed ?? 0;
    let sinDeductions: { unitId: string; amount: number }[] | undefined;
    if (sinCost > 0 && attackerProf) {
      const donors = getEligibleSinDonors(
        state,
        ruleset,
        attackerProf.side,
        opts.actorId
      );
      const seeded = seedFrontlineSinQueue(donors, sinCost);
      this.attackerSinAlloc = seeded.allocation;
      this.attackerSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      this.attackerSinSeeded = true;
      sinDeductions = sinAllocationMapToDeductions(donors, this.attackerSinAlloc);
    }

    const useGroundPoint = Boolean(opts.groundPoint && !opts.targetScenarioMarkerId);
    const lockedPoint = useGroundPoint && opts.groundPoint
      ? {
          x: opts.groundPoint.x,
          y: opts.groundPoint.y,
          z: opts.groundPoint.z,
        }
      : null;
    const lockedMarkerId = opts.targetScenarioMarkerId ?? null;
    const lockedUnitId =
      useGroundPoint || lockedMarkerId ? null : opts.targetId ?? null;
    const subTotal =
      chosen.canAutocannonFullAuto && this.toggles.useAutocannonFullAuto
        ? 5
        : chosen.isTenderiserMaul && this.toggles.tenderiserMaulMode === "swinging"
        ? Math.max(1, getEngagedOpposingUnits(state, ruleset, opts.actorId).length)
        : chosen.subAttackCount;

    this.store.dismissUnpinnedLoS();
    this.store.setCombatTargeting({
      attackerId: opts.actorId,
      actionMode: chosen.actionMode,
      actionKey: chosen.actionKey,
      menuGroup,
      isOffHand: chosen.isOffHand,
      sinCost: chosen.sinCostFixed,
      sinDeductions,
      groundTargetMode: useGroundPoint,
      lockedTargetUnitId: lockedUnitId,
      lockedTargetPoint: lockedPoint,
      lockedTargetMarkerId: lockedMarkerId,
      lockedExtraTargetIds: [],
      subAttackIndex: 1,
      subAttackTotal: subTotal,
    });
    if (lockedUnitId) {
      this.activeDeckUnitId = lockedUnitId;
    }
    this.render();
    this.callbacks.onFocusRequested?.();
    this.callbacks.onTogglesChanged?.();
    return true;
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

  /**
   * Executes the currently armed combat attack or `★ Actions` special action (used by Space-driven tour Beat 1).
   */
  executeArmedAction(opts?: { autoDrainSteps?: boolean }): boolean {
    if (this.checkHumanDispatchLock().locked) return false;
    this.callbacks.onBeforeHumanAction?.();
    if (this.store.getCombatTargeting()) {
      const revBefore = this.store.getStateRevision();
      this.handleResolveAttack({ autoDrainSteps: opts?.autoDrainSteps ?? true });
      return this.store.getStateRevision() !== revBefore;
    }
    if (this.specialActionsAttackerId && this.specialActionSelectedId) {
      const attackerId = this.specialActionsAttackerId;
      const attacker = this.store.findUnitProfile(attackerId);
      if (!attacker) return false;
      const opts = extractUnitSpecialActions(
        this.store.getState(),
        this.store.getRuleset(),
        attackerId
      );
      const chosen = opts.find(
        (o) => o.actionId === this.specialActionSelectedId && o.enabled
      );
      if (!chosen) return false;
      const revBefore = this.store.getStateRevision();
      this.executeSelectedSpecialAction(attacker.side, attackerId, chosen);
      return this.store.getStateRevision() !== revBefore;
    }
    return false;
  }

  getActiveDeckUnitId(): string | null {
    return this.activeDeckUnitId;
  }

  setActiveDeckUnitId(unitId: string | null): void {
    const next = unitId || null;
    if (this.activeDeckUnitId === next) return;
    this.activeDeckUnitId = next;
    this.panelEl
      .querySelectorAll<HTMLElement>("[data-cbt-target-row]")
      .forEach((row) => {
        row.classList.toggle(
          "is-deck-active",
          Boolean(next && row.dataset.cbtTargetRow === next)
        );
      });
    this.callbacks.onTogglesChanged?.();
  }

  cycleDeckCard(delta: -1 | 1): boolean {
    if (!this.isOpen() || this.lastAffectedTargetIds.length < 2) return false;
    const len = this.lastAffectedTargetIds.length;
    const curIdx = this.activeDeckUnitId
      ? this.lastAffectedTargetIds.indexOf(this.activeDeckUnitId)
      : 0;
    const baseIdx = curIdx >= 0 ? curIdx : 0;
    const nextIdx = (baseIdx + delta + len) % len;
    this.setActiveDeckUnitId(this.lastAffectedTargetIds[nextIdx]);
    return true;
  }

  private resetTogglesForNewAction(): void {
    this.toggles = {};
    this.perTargetModifiers = {};
    this.swingingAttackedTargetIds = [];
    this.activeDeckUnitId = null;
    this.lastAffectedTargetIds = [];
    this.attackerSinAlloc = {};
    this.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.attackerSinSeeded = false;
    this.defenderSerpentSinAlloc = {};
    this.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.defenderSerpentSinSeeded = false;
    this.defenderOracleSinAlloc = {};
    this.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.defenderOracleSinSeeded = false;
    this.scatterAngleDeg = 0;
    this.mortalSufferingCount = 0;
    this.mortalSufferingRecipientId = "";
    this.perversionStripCount = 0;
    this.oracleBeastCloakUsed = false;
    this.tormentorPullInches = 12;
    this.manualRedirectDieText = "";
    this.manualActionDiceText = "";
    this.manualInjuryDiceText = "";
    this.pendingManualLedgeChecks = [];
    this.manualLedgeSaveByUnit = {};
    this.manualLedgeFallInjByUnit = {};
  }

  getActiveActionOption(
    ct: CombatTargetingState
  ): UnitCombatActionOption | null {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const ignoreLocks = state.activeActivation?.unitId !== ct.attackerId;
    const activeSeqKey =
      (ct.subAttackIndex ?? 1) > 1 ? ct.actionKey : undefined;
    const allActions = extractUnitCombatActions(state, ruleset, ct.attackerId, {
      freeStrikeOnly: ct.actionMode === "free_strike",
      ignoreActivationLocks: ignoreLocks,
      activeSequenceActionKey: activeSeqKey,
    });
    const actions = filterCombatActionsForMenuGroup(
      allActions,
      ct.menuGroup ?? "all"
    );
    return (
      actions.find((a) => a.actionKey === ct.actionKey) ??
      actions.find((a) => a.actionMode === ct.actionMode && a.enabled) ??
      actions[0] ??
      null
    );
  }

  private sanitizeTogglesForLiveState(
    ct: CombatTargetingState,
    targetUnitId: string | null
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const findProf = (uid: string) =>
      state.rosters.south.profiles.find((p) => p.id === uid) ??
      state.rosters.north.profiles.find((p) => p.id === uid);
    const atkProf = findProf(ct.attackerId);
    const atkState = state.units[ct.attackerId];
    const activeAction = this.getActiveActionOption(ct);
    if (atkState) {
      const maxAtkBless = atkState.markers.blessing ?? 0;
      const isBloodBlocked =
        Boolean(atkProf && activeAction) &&
        unitBlocksOpponentBloodSpendOnAttack(atkProf!, ruleset.catalog, {
          isRangedAttack: activeAction!.isRangedAttack,
          isMeleeAttack: activeAction!.isMeleeAttack,
          actionMode: activeAction!.actionMode,
        });
      const atkPools = atkProf
        ? getOpponentSpendableSuccessRollPools({
            state,
            profile: atkProf,
            uState: atkState,
            catalog: ruleset.catalog,
            isMeleeAttack: Boolean(activeAction?.isMeleeAttack),
            isBloodBlocked,
          })
        : {
            rawBlood: atkState.markers.blood ?? 0,
            rawInfection: atkState.markers.infection ?? 0,
            bloodMax: atkState.markers.blood ?? 0,
            infectionMax: atkState.markers.infection ?? 0,
            bloodBlockedReason: null,
            infectionBlockedReason: null,
          };
      if ((this.toggles.attackerBlessingSpent ?? 0) > maxAtkBless) {
        this.toggles.attackerBlessingSpent = maxAtkBless;
      }
      const oppSide = atkProf && atkProf.side === "south" ? "north" : "south";
      const tgtProfForOpp = targetUnitId ? findProf(targetUnitId) : null;
      const oppOverindulgence =
        Boolean(atkProf) &&
        sideHasOverindulgence(state, ruleset.catalog, oppSide, tgtProfForOpp);
      this.toggles.attackerBloodSpentByOpponent =
        clampOverindulgenceEnemyBloodSpend(
          this.toggles.attackerBloodSpentByOpponent ?? 0,
          atkPools.bloodMax,
          oppOverindulgence
        );
      this.toggles.attackerInfectionSpentByOpponent = Math.max(
        0,
        Math.min(
          atkPools.infectionMax,
          Math.round(this.toggles.attackerInfectionSpentByOpponent ?? 0)
        )
      );
    }

    if (targetUnitId) {
      const tgtProf = findProf(targetUnitId);
      const tgtState = state.units[targetUnitId];
      if (tgtState) {
        const tgtBless = tgtState.markers.blessing ?? 0;
        const tgtDown = tgtState.flags.includes("down");
        const bgDiscount = atkProf
          ? getBlackGrailBloodbathDiscount(atkProf, ruleset.catalog)
          : 0;
        const bbCost = getBloodbathMarkerCost(tgtDown, bgDiscount);
        const pool = tgtProf
          ? getTargetInjuryMarkerPool(
              tgtProf,
              tgtState,
              ruleset.catalog,
              bbCost,
              Boolean(this.toggles.useBloodbath)
            )
          : {
              bloodbathAvailable: (tgtState.markers.blood ?? 0) >= bbCost,
              maxExtraBloodDice: Math.max(
                0,
                (tgtState.markers.blood ?? 0) -
                  (this.toggles.useBloodbath ? bbCost : 0)
              ),
              maxExtraInfectionDice: 0,
            };
        if (this.toggles.useBloodbath && !pool.bloodbathAvailable) {
          this.toggles.useBloodbath = false;
        }
        const maxExtraBlood = pool.maxExtraBloodDice;
        const maxExtraInfect = pool.maxExtraInfectionDice;
        const atkOverindulgence =
          Boolean(atkProf && tgtProf && tgtProf.side !== atkProf.side) &&
          sideHasOverindulgence(state, ruleset.catalog, atkProf!.side, atkProf);
        if (
          atkOverindulgence &&
          (this.toggles.useBloodbath ||
            (this.toggles.extraBloodDiceSpent ?? 0) >= 1)
        ) {
          this.toggles.extraBloodDiceSpent = maxExtraBlood;
        } else if ((this.toggles.extraBloodDiceSpent ?? 0) > maxExtraBlood) {
          this.toggles.extraBloodDiceSpent = maxExtraBlood;
        }
        this.toggles.extraInfectionDiceSpent = Math.max(
          0,
          Math.min(
            maxExtraInfect,
            Math.round(this.toggles.extraInfectionDiceSpent ?? 0)
          )
        );
        if ((this.toggles.targetBlessingSpent ?? 0) > tgtBless) {
          this.toggles.targetBlessingSpent = tgtBless;
        }
      }
    }
  }

  /**
   * Builds live `CombatPreviewContext` for an active pending Retreat Free Strike
   * (`state.pendingReaction.kind === "retreat_free_strike"`), syncing all current
   * Retreat Free Strike Bar marker spends and manual modifiers.
   */
  buildPendingRetreatFreeStrikePreview(): CombatPreviewContext | null {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingRetreatFreeStrike(state);
    const strike = pending?.currentStrike;
    if (!pending || !strike) return null;

    const fsKey = `${pending.reactionId}:${pending.currentIndex}`;
    if (fsKey !== this.retreatFsKey) {
      this.retreatFsKey = fsKey;
      this.resetRetreatFsModifiers();
    }

    const fsActions = extractUnitCombatActions(state, ruleset, strike.strikerId, {
      freeStrikeOnly: true,
    });
    const action =
      fsActions.find((a) => a.actionKey === strike.actionKey && a.enabled) ??
      selectBestFreeStrikeAction(
        state,
        ruleset,
        strike.strikerId,
        pending.retreatingUnitId
      );
    if (!action) return null;

    const toggles: CombatAttackToggles = {
      attackerBlessingSpent: this.retreatFsStrikerBless,
      attackerBloodSpentByOpponent: this.retreatFsStrikerBlood,
      attackerInfectionSpentByOpponent: this.retreatFsStrikerInfect,
      manualActionDiceMod: this.retreatFsManualActD,
      spendTargetBlood: this.retreatFsTargetBlood,
      extraBloodDiceSpent: this.retreatFsTargetBlood,
      spendTargetInfection: this.retreatFsTargetInfect,
      extraInfectionDiceSpent: this.retreatFsTargetInfect,
      spendTargetBlessings: this.retreatFsTargetBless,
      targetBlessingSpent: this.retreatFsTargetBless,
      useBloodbath: this.retreatFsUseBloodbath,
      manualInjuryDiceMod: this.retreatFsManualInjD,
      manualFlatInjuryMod: this.retreatFsManualFlat,
      manualInjuryFlatMod: this.retreatFsManualFlat,
    };

    return buildCombatPreviewContext({
      state,
      ruleset,
      attackerId: strike.strikerId,
      action,
      targetUnitId: pending.retreatingUnitId,
      toggles,
      subAttackIndex: strike.subAttackIndex,
    });
  }

  /**
   * Builds live `CombatPreviewContext` for either a hovered candidate or the locked target.
   */
  buildPreviewForCandidate(
    hoveredUnitId: string | null,
    cursorWorld: Point2D | null
  ): CombatPreviewContext | null {
    const retreatFsPreview = this.buildPendingRetreatFreeStrikePreview();
    if (retreatFsPreview) return retreatFsPreview;
    const ct = this.store.getCombatTargeting();
    if (!ct) return null;
    const action = this.getActiveActionOption(ct);
    if (!action || action.isCharmOfAcedia) return null;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    let targetUnitId: string | null = ct.lockedTargetUnitId ?? null;
    let targetPoint: { x: number; y: number; z: number } | null =
      ct.lockedTargetPoint ?? null;

    if (!targetUnitId && !targetPoint) {
      if (
        ct.groundTargetMode &&
        action.allowGroundPointTarget &&
        !action.isGrenade &&
        cursorWorld
      ) {
        const innerSnapUnitId = findInnerCoreBlastSnapTargetUnitId({
          state,
          ruleset,
          attackerId: ct.attackerId,
          action,
          worldPoint: cursorWorld,
        });
        if (innerSnapUnitId) {
          targetUnitId = innerSnapUnitId;
        } else {
          targetPoint = {
            x: cursorWorld.x,
            y: cursorWorld.y,
            z: resolveGroundPointElevationZ(
              cursorWorld,
              state.terrain,
              ruleset.los
            ),
          };
        }
      } else if (hoveredUnitId && hoveredUnitId !== ct.attackerId) {
        targetUnitId = hoveredUnitId;
      } else if (
        action.allowGroundPointTarget &&
        !action.isGrenade &&
        !hoveredUnitId &&
        cursorWorld
      ) {
        targetPoint = {
          x: cursorWorld.x,
          y: cursorWorld.y,
          z: resolveGroundPointElevationZ(
            cursorWorld,
            state.terrain,
            ruleset.los
          ),
        };
      }
    }

    if (!targetUnitId && !targetPoint) return null;

    this.sanitizeTogglesForLiveState(ct, targetUnitId);

    const subIdxForPreview = ct.subAttackIndex ?? 1;
    const maulStateForPreview = action.isTenderiserMaul
      ? resolveEffectiveTenderiserMaulMode({
          state,
          attackerId: ct.attackerId,
          requestedMode: this.toggles.tenderiserMaulMode,
          subAttackIndex: subIdxForPreview,
        })
      : null;
    const alreadyAttackedIds = maulStateForPreview
      ? Array.from(
          new Set([
            ...maulStateForPreview.attackedTargetIds,
            ...this.swingingAttackedTargetIds,
          ])
        )
      : undefined;

    return buildCombatPreviewContext({
      state,
      ruleset,
      attackerId: ct.attackerId,
      action,
      targetUnitId,
      targetPoint,
      toggles: {
        ...this.toggles,
        ...(maulStateForPreview
          ? {
              tenderiserMaulMode: maulStateForPreview.mode,
              alreadyAttackedTargetIds: alreadyAttackedIds,
            }
          : {}),
        perTargetModifiers: this.perTargetModifiers,
        oracleBeastCloakPreview: this.oracleBeastCloakUsed,
        previousTargetId: ct.previousTargetId ?? null,
        lockedSameTargetId: ct.lockedSameTargetId ?? null,
      },
      subAttackIndex: subIdxForPreview,
    });
  }

  /**
   * Rules-agnostic geometric spec consumed by `BattlefieldCanvas.drawCombatTargetingOverlay()`.
   */
  buildCanvasOverlaySpec(
    hoveredUnitId: string | null,
    cursorWorld: Point2D | null
  ): CombatCanvasOverlaySpec | null {
    const liveState = this.store.getState();
    const pendingScatter = getPendingCombatScatter(liveState);
    if (pendingScatter) {
      const ruleset = this.store.getRuleset();
      const p = pendingScatter.payload;
      const fin = p.finalization;
      const ring = evaluateScatterRing({
        state: liveState,
        ruleset,
        attackerSide: fin.attackerSide,
        originPoint: p.originPoint,
        originalTargetUnitId: p.originalTargetUnitId,
        distanceInches: p.scatterDistanceInches,
        blastRadiusInches: p.blastRadiusInches,
        blastIgnoresLoS: p.blastIgnoresLoS,
      });

      let previewAngleDeg: number | null = null;
      let previewPoint: Point2D | null = null;
      let previewLegal = false;
      let previewReason: string | null = null;
      let previewEnemyUnitIds: string[] = [];
      let previewFriendlyUnitIds: string[] = [];
      let previewMeleeChainUnitIds: string[] = [];

      if (cursorWorld) {
        const deg = projectCursorToScatterAngle(p.originPoint, cursorWorld);
        const cand = validateScatterCandidatePoint({
          state: liveState,
          ruleset,
          attackerSide: fin.attackerSide,
          originPoint: p.originPoint,
          originalTargetUnitId: p.originalTargetUnitId,
          distanceInches: p.scatterDistanceInches,
          angleDeg: deg,
          blastRadiusInches: p.blastRadiusInches,
          blastIgnoresLoS: p.blastIgnoresLoS,
        });
        previewAngleDeg = cand.angleDeg;
        previewPoint = { x: cand.point.x, y: cand.point.y };
        previewLegal = cand.legal;
        previewReason = cand.reason;
        if (cand.legal) {
          previewEnemyUnitIds = cand.hits
            .filter((h) => !h.isFriendlyToAttacker)
            .map((h) => h.unitId);
          previewFriendlyUnitIds = cand.hits
            .filter((h) => h.isFriendlyToAttacker && !h.isMeleeChainSplash)
            .map((h) => h.unitId);
          previewMeleeChainUnitIds = cand.hits
            .filter((h) => h.isMeleeChainSplash)
            .map((h) => h.unitId);
        }
      }

      return {
        attackerId: fin.attackerId,
        fromWorld: { x: p.originPoint.x, y: p.originPoint.y },
        toWorld: previewPoint ?? { x: p.originPoint.x, y: p.originPoint.y },
        legal: previewLegal,
        lineTone: previewLegal ? "clear" : "blocked",
        maxRangeInches: null,
        badges: [],
        blastCircle: null,
        scatterOverlay: {
          originWorld: { x: p.originPoint.x, y: p.originPoint.y },
          scatterDistanceInches: p.scatterDistanceInches,
          blastRadiusInches: p.blastRadiusInches,
          arcs: ring.arcs,
          hasAnyLegalAngle: ring.hasAnyLegalAngle,
          previewAngleDeg,
          previewPoint,
          previewLegal,
          previewReason,
          previewEnemyUnitIds,
          previewFriendlyUnitIds,
          previewMeleeChainUnitIds,
        },
      };
    }

    const pendingRetreatFs = getPendingRetreatFreeStrike(liveState);
    if (pendingRetreatFs?.currentStrike) {
      const state = this.store.getState();
      const ruleset = this.store.getRuleset();
      const strike = pendingRetreatFs.currentStrike;
      const atkProfile = this.store.findUnitProfile(strike.strikerId);
      const atkState = state.units[strike.strikerId];
      const retProfile = this.store.findUnitProfile(
        pendingRetreatFs.retreatingUnitId
      );
      const retState = state.units[pendingRetreatFs.retreatingUnitId];
      if (!atkProfile || !atkState || !retProfile || !retState) return null;
      const preview = this.buildPendingRetreatFreeStrikePreview();
      const los = computeLoS25D({
        observerProfile: atkProfile,
        observerState: atkState,
        targetProfile: retProfile,
        targetState: retState,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [atkProfile.id, retProfile.id]
        ),
      });
      const badges: CombatCanvasBadge[] = [];
      if (preview?.odds) {
        badges.push({
          text: `⚠ FS ${pendingRetreatFs.currentIndex + 1}/${
            pendingRetreatFs.totalStrikes
          } · HIT ${formatOddsPercent(preview.odds.action.hitProb)}`,
          tone: "warn",
        });
      }
      const offHandPenalty = preview?.actionModifiers.find(
        (m) => m.value < 0 && (/off-hand/i.test(m.label) || /champion/i.test(m.label))
      );
      if (offHandPenalty) {
        badges.push({
          text: `${offHandPenalty.label} ${offHandPenalty.value}D`,
          tone: "bad",
        });
      }
      return {
        attackerId: strike.strikerId,
        fromWorld: los.p1,
        toWorld: los.p2,
        legal: true,
        lineTone: "melee",
        maxRangeInches: ruleset.movement.meleeRangeInches,
        badges,
        blastCircle: null,
      };
    }

    const ct = this.store.getCombatTargeting();
    if (!ct) return null;
    const action = this.getActiveActionOption(ct);
    if (!action) return null;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const atkProfile = this.store.findUnitProfile(ct.attackerId);
    const atkState = state.units[ct.attackerId];
    if (!atkProfile || !atkState) return null;

    const maxRange =
      typeof action.rangeInches === "number"
        ? action.rangeInches
        : ruleset.movement.meleeRangeInches;

    if (ct.lockedTargetMarkerId && isSupplyRaidMatch(state)) {
      const mkCheck = validateSupplyCacheAttackTarget({
        state,
        ruleset,
        attackerId: ct.attackerId,
        action,
        cacheId: ct.lockedTargetMarkerId,
      });
      if (mkCheck.ok) {
        return {
          attackerId: ct.attackerId,
          fromWorld: { x: atkState.x, y: atkState.y },
          toWorld: { x: mkCheck.cache.x, y: mkCheck.cache.y },
          legal: true,
          lineTone: action.isMeleeAttack ? "melee" : "clear",
          maxRangeInches: maxRange,
          badges: [
            {
              text: `${mkCheck.distanceInches.toFixed(1)}"`,
              tone: mkCheck.isLongRange ? "warn" : "good",
            },
          ],
          blastCircle: null,
          affectedSpokes: null,
        };
      }
    }

    const preview = this.buildPreviewForCandidate(hoveredUnitId, cursorWorld);
    if (!preview || (!preview.targetUnit && !preview.targetPoint)) {
      return {
        attackerId: ct.attackerId,
        fromWorld: { x: atkState.x, y: atkState.y },
        toWorld: { x: atkState.x, y: atkState.y },
        legal: true,
        lineTone: "clear",
        maxRangeInches: maxRange,
        badges: [],
        blastCircle: null,
      };
    }

    let fromWorld: Point2D = { x: atkState.x, y: atkState.y };
    let toWorld: Point2D = preview.targetUnit
      ? { x: preview.targetUnit.state.x, y: preview.targetUnit.state.y }
      : { x: preview.targetPoint!.x, y: preview.targetPoint!.y };

    if (preview.targetUnit) {
      const los = computeLoS25D({
        observerProfile: atkProfile,
        observerState: atkState,
        targetProfile: preview.targetUnit.profile,
        targetState: preview.targetUnit.state,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [atkProfile.id, preview.targetUnit.profile.id]
        ),
      });
      fromWorld = los.p1;
      toWorld = los.p2;
    } else if (preview.targetPoint) {
      const ptLos = computeUnitToPointLoS25D({
        observerProfile: atkProfile,
        observerState: atkState,
        targetPoint: preview.targetPoint,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders: collectGroundPointLoSOccluders(
          state,
          ruleset.statusFlags,
          preview.targetPoint,
          [atkProfile.id]
        ),
      });
      fromWorld = ptLos.p1;
      toWorld = ptLos.p2;
    }

    const { legality, cover, blastPreview } = preview;
    const badges: CombatCanvasBadge[] = [];

    if (!legality.legal) {
      badges.push({
        text: legality.reason ?? "ILLEGAL TARGET",
        tone: "bad",
      });
    } else {
      // M7F.5c: minimal mid-sightline distance tick (full LoS/Cover/Range/Modifiers live in right-docked #xcom-hover-card)
      const distTick =
        action.isMeleeAttack || action.isPistolInMelee
          ? `${legality.gap3D.toFixed(2)}"`
          : `${legality.gap3D.toFixed(1)}"`;
      badges.push({
        text: distTick,
        tone: legality.isLongRange || cover.hasCover ? "warn" : "good",
      });
    }

    const lineTone: CombatCanvasOverlaySpec["lineTone"] = !legality.legal
      ? "blocked"
      : action.isMeleeAttack
      ? "melee"
      : cover.hasCover
      ? "cover"
      : "clear";

    const blastCircle =
      blastPreview && blastPreview.blastCenter
        ? {
            center: {
              x: blastPreview.blastCenter.x,
              y: blastPreview.blastCenter.y,
            },
            radiusInches: action.parsed.blastRadiusInches,
            enemyUnitIds: blastPreview.hits
              .filter((h) => !h.isFriendlyToAttacker)
              .map((h) => h.unitId),
            friendlySplashUnitIds: blastPreview.hits
              .filter((h) => h.isFriendlyToAttacker && !h.isMeleeChainSplash)
              .map((h) => h.unitId),
            meleeChainFriendlyUnitIds: blastPreview.hits
              .filter((h) => h.isMeleeChainSplash)
              .map((h) => h.unitId),
          }
        : null;

    const isAreaOrMultiTarget =
      Boolean(blastCircle) ||
      action.parsed.cleaveCount > 1 ||
      Boolean(action.isCrushingBlows) ||
      Boolean(action.parsed.hasFlamethrower) ||
      (preview.affectedTargets?.length ?? 0) >= 2;

    let affectedSpokes: CombatCanvasOverlaySpec["affectedSpokes"] = null;
    if (legality.legal && isAreaOrMultiTarget) {
      const originWorld: Point2D = blastCircle
        ? { x: blastCircle.center.x, y: blastCircle.center.y }
        : { x: atkState.x, y: atkState.y };
      const spokeMap = new Map<
        string,
        {
          unitId: string;
          centerWorld: Point2D;
          baseRadiusInches: number;
          tone: "enemy" | "friendly" | "melee_chain";
        }
      >();
      const pushSpokeUnit = (
        uid: string,
        tone: "enemy" | "friendly" | "melee_chain"
      ): void => {
        if (spokeMap.has(uid)) return;
        const up = this.store.findUnitProfile(uid);
        const us = state.units[uid];
        if (!up || !us) return;
        const radii = getBaseRadiiInches(up.base);
        spokeMap.set(uid, {
          unitId: uid,
          centerWorld: { x: us.x, y: us.y },
          baseRadiusInches: Math.max(0.4, (radii.rx + radii.ry) * 0.5),
          tone,
        });
      };

      if (blastCircle) {
        for (const eid of blastCircle.enemyUnitIds) {
          pushSpokeUnit(eid, "enemy");
        }
        for (const fid of blastCircle.friendlySplashUnitIds) {
          pushSpokeUnit(fid, "friendly");
        }
        for (const cid of blastCircle.meleeChainFriendlyUnitIds) {
          pushSpokeUnit(cid, "melee_chain");
        }
      }
      for (const at of preview.affectedTargets ?? []) {
        pushSpokeUnit(
          at.unitId,
          at.isFriendlyToAttacker ? "friendly" : "enemy"
        );
      }

      if (spokeMap.size > 0) {
        affectedSpokes = {
          originWorld,
          targets: Array.from(spokeMap.values()),
        };
      }
    }

    return {
      attackerId: ct.attackerId,
      fromWorld,
      toWorld,
      legal: legality.legal,
      lineTone,
      maxRangeInches: maxRange,
      badges,
      blastCircle,
      affectedSpokes,
    };
  }

  /**
   * Handles left-clicking a unit or ground point on the battlefield while targeting is active.
   */
  handleCanvasPick(picked: {
    unitId: string | null;
    markerId?: string | null;
    worldPoint: Point2D;
  }): boolean {
    if (this.checkHumanDispatchLock().locked) return false;
    this.callbacks.onBeforeHumanAction?.();
    const pendingScatter = getPendingCombatScatter(this.store.getState());
    if (pendingScatter) {
      const angleDeg = projectCursorToScatterAngle(
        pendingScatter.payload.originPoint,
        picked.worldPoint
      );
      this.handleResolveScatter("point", angleDeg);
      return true;
    }

    const ct = this.store.getCombatTargeting();
    if (!ct) return false;
    const action = this.getActiveActionOption(ct);
    if (!action) return false;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    if (picked.markerId && isSupplyRaidMatch(state)) {
      const mkCheck = validateSupplyCacheAttackTarget({
        state,
        ruleset,
        attackerId: ct.attackerId,
        action,
        cacheId: picked.markerId,
      });
      if (!mkCheck.ok) {
        this.callbacks.onToast(`⛔ ${mkCheck.reason}`, "error");
        return true;
      }
      this.activeDeckUnitId = null;
      this.store.patchCombatTargeting({
        groundTargetMode: false,
        lockedTargetUnitId: null,
        lockedTargetPoint: null,
        lockedTargetMarkerId: picked.markerId,
        lockedExtraTargetIds: [],
      });
      this.callbacks.onFocusRequested?.();
      return true;
    }
    const attackerProfile = this.store.findUnitProfile(ct.attackerId);
    const pickedProfile = picked.unitId
      ? this.store.findUnitProfile(picked.unitId)
      : undefined;

    // Ground-target mode (non-Grenade BLAST): inner torso core (`<= 0.55 * baseRadius`) of a legal
    // enemy unit gently snaps to direct unit targeting (toggling `⊕ Ground` off so direct-hit rules
    // like `Infernal Strike` DEADLY / 3-Sin `Burning Inferno` IGNORE ARMOUR trigger naturally);
    // outer base rim (`0.55..1.0 * baseRadius`) and open ground lock a 1mm ground point.
    if (
      action.allowGroundPointTarget &&
      !action.isGrenade &&
      ct.groundTargetMode
    ) {
      const innerSnapUnitId = findInnerCoreBlastSnapTargetUnitId({
        state,
        ruleset,
        attackerId: ct.attackerId,
        action,
        worldPoint: picked.worldPoint,
      });
      if (innerSnapUnitId) {
        this.activeDeckUnitId = innerSnapUnitId;
        this.store.patchCombatTargeting({
          groundTargetMode: false,
          lockedTargetUnitId: innerSnapUnitId,
          lockedTargetPoint: null,
          lockedExtraTargetIds: [],
        });
        this.callbacks.onFocusRequested?.();
        return true;
      }
      const z = resolveGroundPointElevationZ(
        picked.worldPoint,
        state.terrain,
        ruleset.los
      );
      this.activeDeckUnitId = null;
      this.store.patchCombatTargeting({
        lockedTargetUnitId: null,
        lockedTargetPoint: {
          x: Number(picked.worldPoint.x.toFixed(2)),
          y: Number(picked.worldPoint.y.toFixed(2)),
          z,
        },
        lockedExtraTargetIds: [],
      });
      this.callbacks.onFocusRequested?.();
      return true;
    }

    if (picked.unitId) {
      this.store.selectEntity(
        { kind: "unit", id: picked.unitId },
        { forceFocus: true }
      );
      if (picked.unitId === ct.attackerId) {
        return true;
      }
    }

    if (
      picked.unitId &&
      picked.unitId !== ct.attackerId
    ) {
      // Clicking a non-target-side unit exits Targeting Mode cleanly instead of locking selection
      if (attackerProfile && pickedProfile && !action.isNecroticGaze) {
        const isSameSide = pickedProfile.side === attackerProfile.side;
        const targetsFriendlyOnly = action.actionMode === "torture";
        const isWrongSideTarget = targetsFriendlyOnly ? !isSameSide : isSameSide;
        if (isWrongSideTarget) {
          this.store.clearCombatTargeting();
          return true;
        }
      }

      // Multi-target Raining Blood (2-3 Sin): clicking additional enemies adds/toggles them!
      if (
        action.isRainingBlood &&
        action.maxTargetsCount > 1 &&
        ct.lockedTargetUnitId &&
        ct.lockedTargetUnitId !== picked.unitId
      ) {
        const curExtras = new Set(ct.lockedExtraTargetIds ?? []);
        if (curExtras.has(picked.unitId)) {
          curExtras.delete(picked.unitId);
        } else if (1 + curExtras.size < action.maxTargetsCount) {
          curExtras.add(picked.unitId);
        }
        this.store.patchCombatTargeting({
          lockedExtraTargetIds: [...curExtras],
        });
        return true;
      }

      this.activeDeckUnitId = picked.unitId;
      this.store.patchCombatTargeting({
        lockedTargetUnitId: picked.unitId,
        lockedTargetPoint: null,
        lockedTargetMarkerId: null,
        lockedExtraTargetIds: [],
      });
      this.callbacks.onFocusRequested?.();
      return true;
    }

    // Clicking empty ground outside explicit ground-target mode cancels Targeting Mode immediately
    if (!picked.unitId) {
      this.store.clearCombatTargeting();
      return true;
    }

    return true;
  }

  private resetStep2Transient(): void {
    this.step2ReactionId = "";
    this.step2UseBloodMagic = false;
    this.step2BloodMagicSinAlloc = {};
    this.step2BloodMagicSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.step2BloodMagicSeeded = false;
    this.step2BowOfLetheMode = "injury_dice";
    this.step2UseSurgicalStrike = false;
    this.step2UseVileFerment = false;
    this.step2PerTargetModifiers = {};
    this.step2ShowManualInjury = false;
    this.step2ManualInjuryCsv = "";
  }

  private finishMultiStepCombatUi(
    res: MultiStepCombatResult,
    opts?: {
      ct?: CombatTargetingState | null;
      action?: UnitCombatActionOption | null;
    }
  ): void {
    if (res.botScatterVisual) {
      this.callbacks.onTransientBotScatter?.(res.botScatterVisual);
    }

    this.callbacks.onToast(res.toastMessage, res.toastTone);

    // If we paused in Step 1B, Step 2, or Step 3, keep panel/targeting live and re-render drawer
    if (res.stage !== "done") {
      this.render();
      this.callbacks.onTogglesChanged?.();
      return;
    }

    // Clear one-shot Hit-stage & Step 2 transient controls
    this.manualRedirectDieText = "";
    this.manualActionDiceText = "";
    this.manualInjuryDiceText = "";
    this.pendingManualLedgeChecks = [];
    this.manualLedgeSaveByUnit = {};
    this.manualLedgeFallInjByUnit = {};
    this.toggles.attackerBlessingSpent = 0;
    this.toggles.attackerBloodSpentByOpponent = 0;
    this.toggles.attackerInfectionSpentByOpponent = 0;
    this.toggles.manualActionDiceMod = 0;
    this.toggles.useBlackHeart = false;
    this.toggles.useTaediumRisky = false;
    this.toggles.useBloodMagic = false;
    this.toggles.useBloodbath = false;
    this.toggles.extraBloodDiceSpent = 0;
    this.toggles.extraInfectionDiceSpent = 0;
    this.toggles.targetBlessingSpent = 0;
    this.perTargetModifiers = {};
    this.oracleBeastCloakUsed = false;
    this.resetStep2Transient();
    if (!res.nextSubAttackRecommended) {
      this.attackerSinAlloc = {};
      this.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.attackerSinSeeded = false;
    }
    this.defenderSerpentSinAlloc = {};
    this.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.defenderSerpentSinSeeded = false;
    this.defenderOracleSinAlloc = {};
    this.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.defenderOracleSinSeeded = false;

    this.callbacks.onActionResolved?.();

    const liveState = this.store.getState();
    const ruleset = this.store.getRuleset();
    const ct = opts?.ct ?? this.store.getCombatTargeting();
    const action = opts?.action ?? (ct ? this.getActiveActionOption(ct) : null);

    if (!ct || !action) {
      this.store.clearCombatTargeting();
      this.render();
      this.callbacks.onTogglesChanged?.();
      return;
    }

    if (action.actionMode === "torture" || action.isTrampleAction) {
      this.specialActionsAttackerId = null;
      this.specialActionSelectedId = null;
    }

    const subIdx = res.subAttackIndex;
    const subTotal = res.subAttackTotal;

    // Sin Eater `Tenderiser Maul` `Mulch` Swinging Blow continuation
    if (action.isTenderiserMaul) {
      const postLocked = getLockedTenderiserMaulState(liveState, ct.attackerId);
      const effMode =
        postLocked.lockedMode ?? this.toggles.tenderiserMaulMode ?? "crushing";
      if (effMode === "swinging" && !res.endedAttackerActivation) {
        if (
          ct.lockedTargetUnitId &&
          !this.swingingAttackedTargetIds.includes(ct.lockedTargetUnitId)
        ) {
          this.swingingAttackedTargetIds.push(ct.lockedTargetUnitId);
        }
        const allHitIds = new Set<string>([
          ...postLocked.attackedTargetIds,
          ...this.swingingAttackedTargetIds,
        ]);
        const remainingEngaged = getEngagedOpposingUnits(
          liveState,
          ruleset,
          ct.attackerId
        ).filter((e) => !allHitIds.has(e.unitId));
        if (remainingEngaged.length > 0) {
          this.toggles.tenderiserMaulMode = "swinging";
          this.store.setCombatTargeting({
            ...ct,
            subAttackIndex: subIdx + 1,
            subAttackTotal: Math.max(subTotal, subIdx + remainingEngaged.length),
            previousTargetId: ct.lockedTargetUnitId,
            lockedSameTargetId: null,
            lockedTargetUnitId: remainingEngaged[0].unitId,
          });
          this.callbacks.onTogglesChanged?.();
          return;
        }
      }
      this.store.clearCombatTargeting();
      return;
    }

    // Multi-attack continuation (`AUTOMATIC X`, `CLEAVE X`, `Excruciate`, `Full Auto`, `.40-Bore Ring Gun`)
    if (res.nextSubAttackRecommended) {
      const nextSameTarget = action.focusedFireSameTargetOnly
        ? ct.lockedTargetUnitId
        : null;
      const keepPrev = ct.lockedTargetUnitId;
      const stillAlive = Boolean(
        keepPrev &&
          liveState.units[keepPrev] &&
          !isUnitNonBlocking(liveState.units[keepPrev]!, ruleset.statusFlags)
      );
      this.store.setCombatTargeting({
        ...ct,
        subAttackIndex: subIdx + 1,
        subAttackTotal: subTotal,
        previousTargetId: keepPrev,
        lockedSameTargetId: nextSameTarget,
        lockedTargetUnitId: stillAlive ? keepPrev : null,
      });
      this.callbacks.onTogglesChanged?.();
      return;
    }

    // Fight Action: auto-advance from Primary melee weapon to Off-Hand melee weapon when ready
    if (
      action.actionMode === "fight" &&
      !action.isTrampleAction &&
      !action.isCrushingBlows &&
      !res.endedAttackerActivation &&
      liveState.activeActivation?.unitId === ct.attackerId
    ) {
      const nextActions = extractUnitCombatActions(
        liveState,
        ruleset,
        ct.attackerId
      );
      const nextMelee = nextActions.find(
        (a) =>
          a.actionMode === "fight" &&
          !a.isTrampleAction &&
          !a.isCrushingBlows &&
          a.enabled
      );
      if (nextMelee) {
        const keepTgt =
          ct.lockedTargetUnitId &&
          liveState.units[ct.lockedTargetUnitId] &&
          !isUnitNonBlocking(
            liveState.units[ct.lockedTargetUnitId]!,
            ruleset.statusFlags
          )
            ? ct.lockedTargetUnitId
            : null;
        this.store.setCombatTargeting({
          attackerId: ct.attackerId,
          actionMode: "fight",
          actionKey: nextMelee.actionKey,
          menuGroup: ct.menuGroup ?? "fight",
          isOffHand: nextMelee.isOffHand,
          lockedTargetUnitId: keepTgt,
          subAttackIndex: 1,
          subAttackTotal: nextMelee.subAttackCount,
        });
        return;
      }
    }

    this.store.clearCombatTargeting();
  }

  private commitMultiStepCombatResult(
    res: MultiStepCombatResult,
    fin: {
      attackerId: string;
      actionMode: CombatActionMode;
      isMeleeAttack?: boolean;
      isTrueAttack?: boolean;
    }
  ): void {
    this.store.commitExternalCombatResult(res.state, {
      attackerId: fin.attackerId,
      actionMode: fin.actionMode,
      isMeleeAttack: fin.isMeleeAttack,
      isTrueAttack: fin.isTrueAttack ?? true,
      unitDeltas: res.committedPlan?.unitDeltas ?? [],
      combatLogEntry: res.committedLogEntry ?? null,
      activationEndedUnitId: res.endedAttackerActivation
        ? fin.attackerId
        : null,
    });
  }

  private handleResolveScatter(
    mode: "point" | "auto_pick" | "no_legal_miss",
    angleDeg?: number
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingCombatScatter(state);
    if (!pending) return;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatScatter({
      state,
      ruleset,
      reactionId: pending.reactionId,
      mode,
      angleDeg,
    });
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason ?? res.toastMessage}`, "error");
      return;
    }
    const fin = pending.payload.finalization;
    this.commitMultiStepCombatResult(res, {
      attackerId: fin.attackerId,
      actionMode: fin.actionMode,
      isMeleeAttack: fin.isMeleeAttack,
    });
    const actOpt = extractUnitCombatActions(res.state, ruleset, fin.attackerId, {
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);
    this.finishMultiStepCombatUi(res, { ct: ctBefore, action: actOpt ?? null });
  }

  private handleResolvePreInjury(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingCombatPreInjury(state);
    if (!pending) return;

    const p = pending.payload;
    const fin = p.finalization;
    let bmDeds: { unitId: string; amount: number }[] | undefined;

    if (p.attackerController === "human" && this.step2UseBloodMagic && p.bloodMagicAvailable) {
      const attackerProf = this.store.findUnitProfile(fin.attackerId);
      const donors = attackerProf
        ? getEligibleSinDonors(state, ruleset, attackerProf.side, fin.attackerId)
        : [];
      const clamped = clampManualSinAllocation(
        donors,
        1,
        this.step2BloodMagicSinAlloc
      );
      if (!isSinAllocationComplete(donors, 1, clamped)) {
        this.callbacks.onToast(
          "Select 1 Sin donor for Blood Magic or turn it off.",
          "error"
        );
        return;
      }
      bmDeds = sinAllocationMapToDeductions(donors, clamped);
    }

    const manualInjuryDice = this.step2ShowManualInjury
      ? parseManualDiceCsv(this.step2ManualInjuryCsv)
      : null;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatPreInjury({
      state,
      ruleset,
      reactionId: pending.reactionId,
      useBloodMagic:
        p.attackerController === "human" && this.step2UseBloodMagic,
      bloodMagicSinDeductions: bmDeds,
      bowOfLetheMode:
        p.attackerController === "human" && p.bowOfLetheAvailable
          ? this.step2BowOfLetheMode
          : undefined,
      useSurgicalStrike:
        p.attackerController === "human" && this.step2UseSurgicalStrike,
      useVileFerment:
        p.attackerController === "human" && this.step2UseVileFerment,
      perTargetModifiers: this.step2PerTargetModifiers,
      manualInjuryDice,
    });
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason ?? res.toastMessage}`, "error");
      return;
    }
    this.commitMultiStepCombatResult(res, {
      attackerId: fin.attackerId,
      actionMode: fin.actionMode,
      isMeleeAttack: fin.isMeleeAttack,
    });
    const actOpt = extractUnitCombatActions(res.state, ruleset, fin.attackerId, {
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);
    this.finishMultiStepCombatUi(res, { ct: ctBefore, action: actOpt ?? null });
  }

  private handleResolveLedgeFall(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingCombatLedgeFall(state);
    if (!pending) return;

    const manualActionDice = this.ledgeShowManual
      ? parseManualDiceCsv(this.ledgeManualActionCsv)
      : null;
    const manualFallInjuryDice = this.ledgeShowManual
      ? parseManualDiceCsv(this.ledgeManualFallInjCsv)
      : null;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatLedgeFall({
      state,
      ruleset,
      reactionId: pending.reactionId,
      blessingSpent: this.ledgeBlessSpent,
      bloodSpentByOpponent: this.ledgeBloodSpent,
      infectionSpentByOpponent: this.ledgeInfectSpent,
      manualActionDice,
      manualFallInjuryDice,
    });
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason ?? res.toastMessage}`, "error");
      return;
    }
    const fin = pending.payload.finalization;
    this.commitMultiStepCombatResult(res, {
      attackerId: fin.attackerId,
      actionMode: fin.actionMode,
      isMeleeAttack: fin.isMeleeAttack,
    });
    const actOpt = extractUnitCombatActions(res.state, ruleset, fin.attackerId, {
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);
    this.finishMultiStepCombatUi(res, { ct: ctBefore, action: actOpt ?? null });
  }

  private handleResolvePostDamage(opts: {
    parasiteHostChoice?: "remove_blood" | "remove_infection" | "keep";
    visceraSelfSacrificeCount?: number;
    knightlyCodeChoice?: KnightlyCodePostDamageChoice;
    blessedMillstoneChoice?: "drop" | "keep";
  }): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingCombatPostDamage(state);
    if (!pending) return;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatPostDamage({
      state,
      ruleset,
      reactionId: pending.reactionId,
      parasiteHostChoice: opts.parasiteHostChoice,
      visceraSelfSacrificeCount: opts.visceraSelfSacrificeCount,
      knightlyCodeChoice: opts.knightlyCodeChoice,
      blessedMillstoneChoice: opts.blessedMillstoneChoice,
    });
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason ?? res.toastMessage}`, "error");
      return;
    }
    const fin = pending.payload.finalization;
    this.commitMultiStepCombatResult(res, {
      attackerId: fin.attackerId,
      actionMode: fin.actionMode,
      isMeleeAttack: fin.isMeleeAttack,
    });
    const actOpt = extractUnitCombatActions(res.state, ruleset, fin.attackerId, {
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);
    this.finishMultiStepCombatUi(res, { ct: ctBefore, action: actOpt ?? null });
  }

  private handleResolveAttack(opts?: { autoDrainSteps?: boolean }): void {
    if (this.checkHumanDispatchLock().locked) return;
    this.callbacks.onBeforeHumanAction?.();
    const ct = this.store.getCombatTargeting();
    if (!ct) return;
    const action = this.getActiveActionOption(ct);
    if (!action) return;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    if (ct.lockedTargetMarkerId && isSupplyRaidMatch(state)) {
      const atkProf = this.store.findUnitProfile(ct.attackerId);
      if (!atkProf) return;
      const manualAct = this.showManualDiceInputs
        ? parseManualDiceCsv(this.manualActionDiceText)
        : null;
      const subIdx = ct.subAttackIndex ?? 1;
      const subTot = ct.subAttackTotal ?? action.subAttackCount;
      const res = applyMatchAction(
        state,
        {
          type: "declare_attack",
          side: atkProf.side,
          unitId: ct.attackerId,
          actionKey: action.actionKey,
          targetScenarioMarkerId: ct.lockedTargetMarkerId,
          toggles: {
            attackerBlessingSpent: this.toggles.attackerBlessingSpent,
            attackerBloodSpentByOpponent: this.toggles.attackerBloodSpentByOpponent,
            attackerInfectionSpentByOpponent:
              this.toggles.attackerInfectionSpentByOpponent,
            manualActionDiceMod: this.toggles.manualActionDiceMod,
            useTaediumRisky: this.toggles.useTaediumRisky,
          },
          ...(manualAct ? { manualActionDice: manualAct } : {}),
        },
        ruleset
      );
      if (!res.ok) {
        this.callbacks.onToast(`⛔ ${res.reason}`, "error");
        return;
      }
      this.store.replaceMatchState(res.state);
      this.callbacks.onToast(res.summary, "success");
      const markerStillExists = Boolean(
        res.state.scenarioState?.scenarioMarkers?.some(
          (m) => m.id === ct.lockedTargetMarkerId
        )
      );
      const canContinueBurst =
        markerStillExists &&
        subIdx < subTot &&
        res.state.activeActivation?.unitId === ct.attackerId &&
        !res.state.activeActivation.dashFailedEndPending &&
        !res.state.activeActivation.reloadEndPending;
      if (canContinueBurst) {
        this.store.patchCombatTargeting({
          subAttackIndex: subIdx + 1,
          subAttackTotal: subTot,
        });
      } else {
        // Guardrail #3: once destroyed or activation/burst ends, clear lockedTargetMarkerId cleanly!
        this.store.clearCombatTargeting();
      }
      this.callbacks.onActionResolved?.();
      this.callbacks.onTogglesChanged?.();
      return;
    }

    const subIdx = ct.subAttackIndex ?? 1;
    const maulState = action.isTenderiserMaul
      ? resolveEffectiveTenderiserMaulMode({
          state,
          attackerId: ct.attackerId,
          requestedMode: this.toggles.tenderiserMaulMode,
          subAttackIndex: subIdx,
        })
      : null;
    if (maulState) {
      this.toggles.tenderiserMaulMode = maulState.mode;
    }
    const alreadyAttackedIds = maulState
      ? Array.from(
          new Set([
            ...maulState.attackedTargetIds,
            ...this.swingingAttackedTargetIds,
          ])
        )
      : undefined;
    const subTotal =
      subIdx > 1
        ? ct.subAttackTotal ?? subIdx
        : maulState
        ? maulState.mode === "swinging"
          ? Math.max(1, getEngagedOpposingUnits(state, ruleset, ct.attackerId).length)
          : 1
        : action.canExcruciate && this.toggles.useExcruciate
        ? 2
        : action.canAutocannonFullAuto && this.toggles.useAutocannonFullAuto
        ? 5
        : ct.subAttackTotal ?? action.subAttackCount;

    const manualRedirectDie = this.showManualDiceInputs
      ? parseManualDiceCsv(this.manualRedirectDieText)?.[0] ?? null
      : null;
    const manualActionDice = this.showManualDiceInputs
      ? parseManualDiceCsv(this.manualActionDiceText)
      : null;
    const manualInjuryDice = this.showManualDiceInputs
      ? parseManualDiceCsv(this.manualInjuryDiceText)
      : null;

    const attackerProf = this.store.findUnitProfile(ct.attackerId);
    const attackerDonors = attackerProf
      ? getEligibleSinDonors(state, ruleset, attackerProf.side, ct.attackerId)
      : [];
    const baseSinCost = subIdx === 1 ? action.sinCostFixed ?? 0 : 0;
    const blackHeartCost = this.toggles.useBlackHeart ? 1 : 0;
    const totalAttackerSinCost = baseSinCost + blackHeartCost;
    let sinDeductionsOverride: { unitId: string; amount: number }[] | undefined;
    if (totalAttackerSinCost > 0) {
      const clampedAtk = clampManualSinAllocation(
        attackerDonors,
        totalAttackerSinCost,
        this.attackerSinAlloc
      );
      if (
        !isSinAllocationComplete(
          attackerDonors,
          totalAttackerSinCost,
          clampedAtk
        )
      ) {
        const allocated = getTotalSinAllocated(attackerDonors, clampedAtk);
        this.callbacks.onToast(
          baseSinCost === 0 && blackHeartCost === 1
            ? "Select 1 Sin donor or turn off Black Heart."
            : `Allocate ${allocated}/${totalAttackerSinCost} Sin or Cancel.`,
          "error"
        );
        return;
      }
      const deds = sinAllocationMapToDeductions(attackerDonors, clampedAtk);
      if (deds.length > 0) {
        sinDeductionsOverride = deds;
      }
    }

    const perTargetDecisions: Record<string, PerTargetInjuryDecision> = {};
    if (ct.lockedTargetUnitId) {
      perTargetDecisions[ct.lockedTargetUnitId] = {
        mortalSufferingSinConverted: this.mortalSufferingCount,
        mortalSufferingRecipientId:
          this.mortalSufferingRecipientId || undefined,
        perversionSinStripped: this.perversionStripCount,
        naamahriteOpponentIgnoreArmour:
          this.toggles.naamahriteOpponentIgnoreArmour,
        tormentorPullInches: action.isTormentorChain
          ? this.tormentorPullInches
          : 0,
        manualInjuryDice,
      };
    }

    const res = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: ct.attackerId,
      action,
      targetUnitId: ct.lockedTargetUnitId,
      extraTargetUnitIds: ct.lockedExtraTargetIds,
      targetPoint: ct.lockedTargetPoint,
      toggles: {
        ...this.toggles,
        useBloodMagic: false,
        ...(maulState
          ? {
              tenderiserMaulMode: maulState.mode,
              alreadyAttackedTargetIds: alreadyAttackedIds,
            }
          : {}),
        previousTargetId: ct.previousTargetId ?? null,
        lockedSameTargetId: ct.lockedSameTargetId ?? null,
      },
      perTargetDecisions,
      sinDeductionsOverride,
      manualRedirectDie,
      manualActionDice,
      manualInjuryDice,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      autoDrainSteps: Boolean(opts?.autoDrainSteps),
    });

    if (!res.ok) {
      this.callbacks.onToast(
        res.reason ?? res.toastMessage ?? "Illegal attack target.",
        "error"
      );
      return;
    }

    this.commitMultiStepCombatResult(res, {
      attackerId: ct.attackerId,
      actionMode: action.actionMode,
      isMeleeAttack: action.isMeleeAttack,
    });
    this.finishMultiStepCombatUi(res, { ct, action });
  }

  private renderHudCombatLog(): void {
    const state = this.store.getState();
    const entries = state.combatLog ?? [];
    if (
      entries.length === 0 ||
      state.scenarioState?.phase === "terrain_review"
    ) {
      this.hudLogExpanded = false;
      this.hudLogEl.classList.add("hidden");
      this.hudLogEl.innerHTML = "";
      return;
    }
    this.hudLogEl.classList.remove("hidden");
    const latest = entries[0];

    const latestBreakdown = formatCompactActionRollSummary({
      outcome: latest.actionOutcome,
      total: latest.actionTotal,
      allDice: latest.actionDice,
      poolDesc: latest.actionPoolDesc,
    });

    const listHtml = this.hudLogExpanded
      ? `
        <div class="cbt-hud-list">
          ${entries
            .slice(0, 12)
            .map((e) => {
              const sub =
                e.subAttackTotal && e.subAttackTotal > 1
                  ? ` [${e.subAttackIndex}/${e.subAttackTotal}]`
                  : "";
              const actBreakdown = formatCompactActionRollSummary({
                outcome: e.actionOutcome,
                total: e.actionTotal,
                allDice: e.actionDice,
                poolDesc: e.actionPoolDesc,
              });
              const tgts =
                e.targets.length === 0
                  ? `<span class="rs-micro-hint">${escapeHtml(
                      actBreakdown || formatToastActionOutcome(e.actionOutcome, "MISS")
                    )}</span>`
                  : e.targets
                      .map((t) => {
                        const injBreakdown = formatCompactInjuryRollSummary({
                          total: t.injuryTotal,
                          allDice: t.injuryDice,
                          poolDesc: t.injuryPoolDesc,
                          flatMod: t.injuryFlatMod,
                        });
                        const injTag = injBreakdown ? ` — ${injBreakdown}` : "";
                        const ledgeTag = t.ledgeCheck
                          ? t.ledgeCheck.passed
                            ? " [Ledge Held]"
                            : ` [Fell -${(t.ledgeCheck.dropInches ?? 3).toFixed(1)}"]`
                          : "";
                        const pullTag = t.forcedPullFall
                          ? ` [Pulled Off -${t.forcedPullFall.dropInches.toFixed(
                              1
                            )}"]`
                          : "";
                        return `<span>[${escapeHtml(t.code)}] <strong>${escapeHtml(
                          t.outcomeLabel
                        )}</strong>${
                          t.bloodPlaced > 0 ? ` +${t.bloodPlaced}🩸` : ""
                        }${escapeHtml(injTag)}${escapeHtml(ledgeTag)}${escapeHtml(
                          pullTag
                        )}</span>`;
                      })
                      .join(" • ");
              return `
                <div class="cbt-hud-item">
                  <div class="cbt-hud-item-top">
                    <span>T${e.turn} <strong>${escapeHtml(
                e.attackerLabel
              )}</strong> • ${escapeHtml(e.weaponOrSpellLabel)}${escapeHtml(
                sub
              )}</span>
                    <span class="cbt-hud-out">${escapeHtml(
                      actBreakdown || formatToastActionOutcome(e.actionOutcome, "")
                    )}</span>
                  </div>
                  <div class="cbt-hud-item-sub">→ ${escapeHtml(
                    e.targetLabel
                  )}: ${tgts}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      `
      : "";

    const canReplayLatest = Boolean(this.callbacks.canReplayLatest?.());
    const isReplaying = Boolean(this.callbacks.isReplayActive?.());
    const replayBtnHtml = this.callbacks.onReplayLatest
      ? `<button type="button" id="cbt-hud-replay" class="mini-btn cbt-hud-replay-btn${
          isReplaying ? " is-replaying" : ""
        }" ${!canReplayLatest && !isReplaying ? "disabled" : ""} title="${
          isReplaying
            ? "Stop active activation replay (Esc)"
            : "Replay latest activation at 1× speed (0 undo changes)"
        }">${isReplaying ? "⏹ Stop" : "↺ Replay"}</button>`
      : "";

    this.hudLogEl.innerHTML = `
      <div class="cbt-hud-pill-row">
        <span class="cbt-hud-drag-bar draggable-handle" title="Drag Combat Log (double-click to reset)">⠿</span>
        <button type="button" id="cbt-hud-toggle" class="cbt-hud-pill" title="Toggle Combat Log">
          <span>⚔ Combat Log (${entries.length}): <strong>${escapeHtml(
      latest.weaponOrSpellLabel
    )}</strong> → ${escapeHtml(
      latestBreakdown || formatToastActionOutcome(latest.actionOutcome, "OK")
    )}</span>
          <span>${this.hudLogExpanded ? "▴" : "▾"}</span>
        </button>
        ${replayBtnHtml}
        <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset Combat Log position">↺</button>
      </div>
      ${listHtml}
    `;
    this.syncHudLogClearance();

    this.hudLogEl
      .querySelector<HTMLButtonElement>("#cbt-hud-toggle")
      ?.addEventListener("click", () => {
        this.hudLogExpanded = !this.hudLogExpanded;
        this.renderHudCombatLog();
      });

    this.hudLogEl
      .querySelector<HTMLButtonElement>("#cbt-hud-replay")
      ?.addEventListener("click", () => {
        if (this.callbacks.isReplayActive?.()) {
          this.callbacks.onStopReplay?.();
        } else {
          this.callbacks.onReplayLatest?.();
        }
      });
  }

  public refreshHudLog(): void {
    this.renderHudCombatLog();
  }

  render(): void {
    this.renderHudCombatLog();

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    // Priority 0a (M7B): Post-Deploy Secret Intel choice bar for human sides (Scenario II Marks & Assets / Scenario XI Top Priority Objective)
    if (
      state.scenarioState?.phase === "post_deploy_secret" &&
      state.scenarioState.postDeploySecret &&
      state.matchConfig
    ) {
      const pds = state.scenarioState.postDeploySecret;
      const awaitingSide: "south" | "north" | null = !pds.completedSides.south
        ? "south"
        : !pds.completedSides.north
        ? "north"
        : null;
      if (awaitingSide && !isSideAiControlled(state, awaitingSide)) {
        this.showingTaediumUnitId = null;
        this.renderPendingPostDeploySecretBar(state, awaitingSide);
        return;
      }
    }
    if (this.postDeploySecretKey) {
      this.postDeploySecretKey = "";
      this.postDeploySecretSide = null;
      this.postDeployAssetId = null;
      this.postDeployMarkIds = [];
      this.postDeployPriorityObjId = null;
      this.store.setHighlightedObjectiveId(null);
    }

    // Priority 0 (M6H.2): Interactive multi-step combat drawers render even if the active unit is Bot-owned
    const pendingScatter = getPendingCombatScatter(state);
    if (pendingScatter) {
      this.showingTaediumUnitId = null;
      if (!this.store.getCombatTargeting()) {
        const fin = pendingScatter.payload.finalization;
        this.store.setCombatTargeting({
          attackerId: fin.attackerId,
          actionMode: fin.actionMode,
          actionKey: fin.actionKey,
          menuGroup: "all",
          isOffHand: false,
          groundTargetMode: false,
          lockedTargetUnitId: fin.targetUnitId,
          lockedTargetPoint: fin.targetPoint,
          lockedExtraTargetIds: fin.extraTargetUnitIds,
          subAttackIndex: fin.subAttackIndex,
          subAttackTotal: fin.subAttackTotal,
        });
      }
      this.renderPendingScatterBar(state, pendingScatter);
      return;
    }
    const pendingPreInj = getPendingCombatPreInjury(state);
    if (pendingPreInj) {
      this.showingTaediumUnitId = null;
      this.renderPendingPreInjuryDrawer(state, pendingPreInj);
      return;
    }
    if (this.step2ReactionId) {
      this.resetStep2Transient();
    }
    const pendingLedge = getPendingCombatLedgeFall(state);
    if (pendingLedge) {
      this.showingTaediumUnitId = null;
      this.renderPendingLedgeFallDrawer(state, pendingLedge);
      return;
    }
    this.ledgeReactionKey = "";
    const pendingPostDmg = getPendingCombatPostDamage(state);
    if (pendingPostDmg) {
      this.showingTaediumUnitId = null;
      this.renderPendingPostDamageBar(state, pendingPostDmg);
      return;
    }
    const pendingSpecialChoice = getPendingSpecialChoice(state);
    if (pendingSpecialChoice) {
      this.showingTaediumUnitId = null;
      this.renderPendingSpecialChoiceBar(state, pendingSpecialChoice);
      return;
    }
    const pendingRetreatFs = getPendingRetreatFreeStrike(state);
    if (pendingRetreatFs) {
      this.showingTaediumUnitId = null;
      this.renderPendingRetreatFreeStrikeBar(state, pendingRetreatFs);
      return;
    }
    if (this.retreatFsKey) {
      this.retreatFsKey = "";
      this.resetRetreatFsModifiers();
    }
    if (
      this.specialActionsAttackerId &&
      state.activeActivation?.unitId !== this.specialActionsAttackerId
    ) {
      this.specialActionsAttackerId = null;
      this.specialActionSelectedId = null;
      this.specialActionTargetId = null;
      this.specialActionBlessSpent = 0;
      this.specialActionBloodSpent = 0;
      this.specialActionManualMod = 0;
      this.specialActionManualDiceText = "";
      this.specialActionManualInjText = "";
      this.specialActionManualD3Text = "";
      this.specialActionShowManual = false;
      this.specialActionUseUnholyTrinket = false;
    }

    const ct = this.store.getCombatTargeting();
    if (!ct) {
      if (this.specialActionsAttackerId) {
        this.showingTaediumUnitId = null;
        this.renderSpecialActionsBar();
        return;
      }
      this.showingTaediumUnitId = null;
      this.panelEl.classList.add("hidden");
      this.lastAttackSignature = "";
      this.lastActionScopeKey = "";
      this.swingingAttackedTargetIds = [];
      this.activeDeckUnitId = null;
      this.lastAffectedTargetIds = [];
      this.attackerSinSeeded = false;
      this.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.defenderSerpentSinSeeded = false;
      this.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.defenderOracleSinSeeded = false;
      this.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
      return;
    }

    const attacker = this.store.findUnitProfile(ct.attackerId);
    const atkState = state.units[ct.attackerId];
    if (!attacker || !atkState) {
      this.showingTaediumUnitId = null;
      this.panelEl.classList.add("hidden");
      return;
    }

    const scopeKey = `${ct.attackerId}:${ct.actionKey}`;
    if (scopeKey !== this.lastActionScopeKey) {
      this.lastActionScopeKey = scopeKey;
      this.toggles.attackerBlessingSpent = 0;
      this.toggles.attackerBloodSpentByOpponent = 0;
      this.toggles.manualActionDiceMod = 0;
      this.toggles.extraBloodDiceSpent = 0;
      this.toggles.targetBlessingSpent = 0;
      this.toggles.useBloodbath = false;
      this.toggles.manualInjuryDiceMod = 0;
      this.toggles.manualFlatInjuryMod = 0;
      this.perTargetModifiers = {};
    }

    const sig = `${ct.attackerId}:${ct.actionKey}:${ct.subAttackIndex ?? 1}`;
    if (sig !== this.lastAttackSignature) {
      this.lastAttackSignature = sig;
    }

    const ignoreLocks = state.activeActivation?.unitId !== ct.attackerId;
    const activeSeqKey =
      (ct.subAttackIndex ?? 1) > 1 ? ct.actionKey : undefined;
    const rawActions = extractUnitCombatActions(state, ruleset, ct.attackerId, {
      freeStrikeOnly: ct.actionMode === "free_strike",
      ignoreActivationLocks: ignoreLocks,
      activeSequenceActionKey: activeSeqKey,
    });
    const allActions = filterCombatActionsForMenuGroup(
      rawActions,
      ct.menuGroup ?? "all"
    );
    const action = this.getActiveActionOption(ct);
    if (!action) {
      this.panelEl.classList.add("hidden");
      return;
    }

    // Build candidate target dropdown list
    const allBoardUnits = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ].filter(
      (p) =>
        p.id !== ct.attackerId &&
        state.units[p.id] &&
        !isUnitNonBlocking(state.units[p.id], ruleset.statusFlags) &&
        (action.isNecroticGaze
          ? true
          : action.actionMode === "torture"
          ? p.side === attacker.side
          : p.side !== attacker.side)
    );

    this.sanitizeTogglesForLiveState(ct, ct.lockedTargetUnitId ?? null);

    const subIdxForRender = ct.subAttackIndex ?? 1;
    const renderMaulState = action.isTenderiserMaul
      ? resolveEffectiveTenderiserMaulMode({
          state,
          attackerId: ct.attackerId,
          requestedMode: this.toggles.tenderiserMaulMode,
          subAttackIndex: subIdxForRender,
        })
      : null;
    if (renderMaulState?.locked) {
      this.toggles.tenderiserMaulMode = renderMaulState.mode;
    }
    const renderAlreadyHitSet = new Set<string>(
      renderMaulState
        ? [
            ...renderMaulState.attackedTargetIds,
            ...this.swingingAttackedTargetIds,
          ]
        : []
    );
    const maulModeLocked = Boolean(
      renderMaulState?.locked || subIdxForRender > 1
    );
    const multiShotModeLocked = subIdxForRender > 1;

    const preview = action.isCharmOfAcedia
      ? null
      : buildCombatPreviewContext({
          state,
          ruleset,
          attackerId: ct.attackerId,
          action,
          targetUnitId: ct.lockedTargetUnitId,
          targetPoint: ct.lockedTargetPoint,
          toggles: {
            ...this.toggles,
            ...(renderMaulState
              ? {
                  tenderiserMaulMode: renderMaulState.mode,
                  alreadyAttackedTargetIds: [...renderAlreadyHitSet],
                }
              : {}),
            perTargetModifiers: this.perTargetModifiers,
            oracleBeastCloakPreview: this.oracleBeastCloakUsed,
            previousTargetId: ct.previousTargetId ?? null,
            lockedSameTargetId: ct.lockedSameTargetId ?? null,
          },
          subAttackIndex: subIdxForRender,
        });

    const affectedTargetRows: AffectedTargetInjuryPreview[] = preview
      ? preview.affectedTargets ??
        buildAffectedTargetInjuryPreviews({
          state,
          ruleset,
          preview,
          perTargetModifiers: this.perTargetModifiers,
          toggles: this.toggles,
          oracleBeastCloakUsed: this.oracleBeastCloakUsed,
        })
      : [];

    this.lastAffectedTargetIds = affectedTargetRows.map((r) => r.unitId);
    if (this.lastAffectedTargetIds.length === 0) {
      this.activeDeckUnitId = null;
    } else if (
      !this.activeDeckUnitId ||
      !this.lastAffectedTargetIds.includes(this.activeDeckUnitId)
    ) {
      this.activeDeckUnitId = this.lastAffectedTargetIds[0];
    }

    // Keep stored per-target modifiers clamped to live capacities for currently affected targets
    for (const row of affectedTargetRows) {
      if (this.perTargetModifiers[row.unitId]) {
        this.perTargetModifiers[row.unitId] = { ...row.clampedModifiers };
      }
    }

    const renderPerTargetRowHtml = (
      row: AffectedTargetInjuryPreview,
      _idx: number
    ): string => {
      const uid = row.unitId;
      const statusSuffix = `${row.isDown ? " ↓" : ""}${
        row.hasUnspentTough ? " 🛡" : ""
      }`;
      const badgeHtml = row.isFriendlyToAttacker
        ? `<span class="cbt-target-badge is-friendly" data-cbt-target-badge="${escapeHtml(
            uid
          )}" title="Friendly unit caught in blast/splash: [${escapeHtml(
            row.profile.code
          )}] ${escapeHtml(row.profile.name)}">⚠ [${escapeHtml(
            row.profile.code
          )} • FRIENDLY${statusSuffix}]</span>`
        : `<span class="cbt-target-badge side-${
            row.profile.side
          }" data-cbt-target-badge="${escapeHtml(uid)}" title="[${escapeHtml(
            row.profile.code
          )}] ${escapeHtml(row.profile.name)}${
            row.isDown ? " (Down)" : ""
          }${row.hasUnspentTough ? " (TOUGH unspent)" : ""}">[🎯 ${escapeHtml(
            row.profile.code
          )}${statusSuffix}]</span>`;

      const isMuradSplashDown = Boolean(
        action.isMuradBombard && !row.getsDirectOrScatterBaseHitBonus
      );
      const odds = row.conditionalInjuryOdds;
      const downPct = formatOddsPercent(odds.downProb);
      const killPct = formatOddsPercent(odds.outOfActionProb);
      const minorPct = formatOddsPercent(odds.minorHitProb);
      const flatSummary = formatFlatInjurySummary(row.defense);
      const oddsTitle = isMuradSplashDown
        ? `Echoing Blast Splash on [${row.profile.code}]: Taken Down (No Injury Roll)`
        : `Conditional-on-Hit Injury Odds for [${
            row.profile.code
          }]: Minor ${minorPct} • Down ${downPct}${
            row.hasUnspentTough
              ? ` (incl. Strip Tough ${formatOddsPercent(odds.stripToughProb)})`
              : ""
          } • Kill ${killPct} (${odds.poolSize}D6 keep ${
            odds.keepCount
          }, ${flatSummary})`;
      const rowPassiveChips = isMuradSplashDown
        ? []
        : buildStep2InjuryModifierChips({
            action,
            defense: row.defense,
            isCrit: false,
            isDirectOrScatterBase: row.getsDirectOrScatterBaseHitBonus,
            isBurningInferno3Sin: Boolean(
              action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
            ),
          });
      const rowChipsHtml = isMuradSplashDown
        ? `<span class="cbt-bar-status-pill is-caution">⬇ Echoing Blast Splash — Taken Down (No Injury Roll)</span>`
        : rowPassiveChips.length > 0
        ? `<span class="cbt-pt-flat-chips" data-pt-flat-chips="${escapeHtml(
            uid
          )}">${renderModifierChipsHtml(rowPassiveChips)}</span>`
        : "";

      const isDeckActive = uid === this.activeDeckUnitId;
      return `
        <div class="cbt-target-row${
          row.isFriendlyToAttacker ? " is-friendly" : ""
        }${isDeckActive ? " is-deck-active" : ""}" data-cbt-target-row="${escapeHtml(
        uid
      )}" data-cbt-target-code="${escapeHtml(row.profile.code)}">
          ${badgeHtml}
          <div class="cbt-target-controls">
            ${rowChipsHtml}
          </div>
          <span class="cbt-target-odds-pill" data-pt-odds="${escapeHtml(
            uid
          )}" title="${escapeHtml(oddsTitle)}">${
            isMuradSplashDown
              ? "Down 100% (No Injury Roll)"
              : `Down ${downPct} • Kill ${killPct}`
          }</span>
        </div>
      `;
    };

    const actionHasInjuryRoll =
      !action.isCharmOfAcedia &&
      action.actionMode !== "torture" &&
      !action.isRainingBlood &&
      !action.isDispassionateGaze;

    const isAutoSuccessAttack = Boolean(
      action.rollKind === "auto_success" ||
        preview?.effectiveRollKind === "auto_success" ||
        action.isGasCenserCloud
    );
    const showStep1TargetSummaryStrip =
      actionHasInjuryRoll &&
      (affectedTargetRows.length > 1 ||
        isAutoSuccessAttack ||
        Boolean(ct.lockedTargetPoint) ||
        action.parsed.blastRadiusInches > 0);

    const perTargetSectionHtml = !showStep1TargetSummaryStrip
      ? ""
      : affectedTargetRows.length === 0
      ? ct.lockedTargetPoint ||
        (action.parsed.blastRadiusInches > 0 && Boolean(preview?.blastPreview))
        ? `<div class="cbt-targets-section is-empty"><span class="cbt-target-empty">No models inside blast radius</span></div>`
        : ""
      : this.renderMultiTargetScrollSectionHtml(
          affectedTargetRows.map((r, i) => renderPerTargetRowHtml(r, i)).join(""),
          affectedTargetRows.length
        );

    const subIdx = subIdxForRender;
    const subTotal =
      subIdx > 1
        ? ct.subAttackTotal ?? subIdx
        : renderMaulState
        ? renderMaulState.mode === "swinging"
          ? Math.max(1, getEngagedOpposingUnits(state, ruleset, ct.attackerId).length)
          : 1
        : action.canExcruciate && this.toggles.useExcruciate
        ? 2
        : action.canAutocannonFullAuto && this.toggles.useAutocannonFullAuto
        ? 5
        : ct.subAttackTotal ?? action.subAttackCount;

    // Collapse separate Burning Inferno (1/2/3 Sin) entries into one clean synced dropdown option
    const isSpecialCombatSession =
      this.specialActionsAttackerId === ct.attackerId &&
      (ct.actionMode === "torture" || Boolean(action.isTrampleAction));
    const activeSpecialSessionId =
      ct.actionMode === "torture" ? "torture" : "trample";
    const specialSessionOptions = isSpecialCombatSession
      ? extractUnitSpecialActions(state, ruleset, ct.attackerId)
      : [];
    const burningInfernoActions = allActions.filter((a) => a.isBurningInferno);
    let emittedBurningInfernoOption = false;
    const actionOptionsHtml = isSpecialCombatSession
      ? specialSessionOptions
          .map(
            (opt) =>
              `<option value="special:${escapeHtml(opt.actionId)}" ${
                opt.actionId === activeSpecialSessionId ? "selected" : ""
              }>${escapeHtml(opt.dropdownLabel)}${
                opt.usedThisActivation
                  ? " [Used]"
                  : !opt.enabled && opt.lockReason
                  ? ` [${escapeHtml(opt.lockReason)}]`
                  : ""
              }</option>`
          )
          .join("")
      : allActions
      .map((a) => {
        if (a.isBurningInferno) {
          if (emittedBurningInfernoOption) return "";
          emittedBurningInfernoOption = true;
          const selectedBi = action.isBurningInferno
            ? action
            : burningInfernoActions.find((b) => b.enabled) ??
              burningInfernoActions[0] ??
              a;
          const anyEnabled = burningInfernoActions.some((b) => b.enabled);
          const lockReason =
            !anyEnabled && selectedBi.disabledReason
              ? ` — ${escapeHtml(selectedBi.disabledReason)}`
              : "";
          return `<option value="${escapeHtml(selectedBi.actionKey)}" ${
            action.isBurningInferno ? "selected" : ""
          } ${!anyEnabled ? "disabled" : ""}>[SPELL] Burning Inferno (1–3 Sin — BLAST 1"–3")${lockReason}</option>`;
        }
        const sourceSuffix =
          a.sourceLabel && !a.label.toLowerCase().includes(a.sourceLabel.toLowerCase())
            ? ` • via ${a.sourceLabel}`
            : "";
        return `<option value="${escapeHtml(a.actionKey)}" ${
          a.actionKey === action.actionKey ? "selected" : ""
        } ${!a.enabled ? "disabled" : ""}>[${a.actionMode
          .toUpperCase()
          .replace("_", " ")}] ${escapeHtml(a.label)}${escapeHtml(sourceSuffix)}${
          !a.enabled && a.disabledReason
            ? ` — ${escapeHtml(a.disabledReason)}`
            : ""
        }</option>`;
      })
      .join("");

    const activeBiTier: 1 | 2 | 3 =
      action.sinCostFixed === 2 ? 2 : action.sinCostFixed === 3 ? 3 : 1;
    const biCastLocked =
      action.isBurningInferno &&
      burningInfernoActions.length > 0 &&
      burningInfernoActions.every(
        (b) => !b.enabled && Boolean(b.disabledReason) && !/Requires \d+ SIN/i.test(b.disabledReason!)
      );
    const burningInfernoTierHtml = action.isBurningInferno
      ? `
        <div class="segmented-group cbt-bi-tier-group" role="group" aria-label="Burning Inferno Sin Tier">
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 1 ? "active" : ""
          }" data-cbt-bi-tier="1" ${
            biCastLocked ? "disabled" : ""
          } title='1 Sin: BLAST 1", FIRE, SCATTER'>1 Sin (1")</button>
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 2 ? "active" : ""
          }" data-cbt-bi-tier="2" ${
            biCastLocked ? "disabled" : ""
          } title='2 Sin: ARMOUR PIERCING, BLAST 2", FIRE, SCATTER'>2 Sin (2" AP)</button>
          <button type="button" class="seg-btn cbt-bi-tier-btn ${
            activeBiTier === 3 ? "active" : ""
          }" data-cbt-bi-tier="3" ${
            biCastLocked ? "disabled" : ""
          } title='3 Sin: ARMOUR PIERCING, BLAST 3", FIRE, SCATTER + IGNORE ARMOUR on direct hit or scatter onto base'>3 Sin (3" AP+IgArm)</button>
        </div>
      `
      : "";

    const attackableCaches = isSupplyRaidMatch(state)
      ? listAttackableSupplyCachesForUnit(state, ruleset, ct.attackerId, action)
      : [];
    const lockedMarkerCheck =
      ct.lockedTargetMarkerId && isSupplyRaidMatch(state)
        ? validateSupplyCacheAttackTarget({
            state,
            ruleset,
            attackerId: ct.attackerId,
            action,
            cacheId: ct.lockedTargetMarkerId,
          })
        : null;

    const targetSelectHtml = action.isCharmOfAcedia
      ? `<div class="rs-micro-hint">Self-buff: makes next Success Roll this Activation an automatic Success.</div>`
      : `
        <div class="cbt-target-row">
          <select id="cbt-target-select" class="field-input compact-select">
            <option value="">🎯 Click Target on Board (or select here)...</option>
            ${allBoardUnits
              .map((u) => {
                const hitAlready =
                  renderMaulState?.mode === "swinging" &&
                  renderAlreadyHitSet.has(u.id);
                return `<option value="${escapeHtml(u.id)}" ${
                  u.id === ct.lockedTargetUnitId ? "selected" : ""
                } ${hitAlready ? "disabled" : ""}>[${escapeHtml(u.code)}] ${escapeHtml(
                  u.name
                )}${hitAlready ? " [Already Hit]" : ""}</option>`;
              })
              .join("")}
            ${attackableCaches
              .map(
                (entry) =>
                  `<option value="marker:${escapeHtml(entry.cache.id)}" ${
                    entry.cache.id === ct.lockedTargetMarkerId ? "selected" : ""
                  }>📦 ${escapeHtml(entry.cache.label)} (${entry.distanceInches.toFixed(
                    1
                  )}")</option>`
              )
              .join("")}
          </select>
          ${
            action.allowGroundPointTarget && !action.isGrenade
              ? `<button type="button" id="cbt-ground-mode-btn" class="mini-btn ${
                  ct.groundTargetMode ? "primary-mini" : ""
                }" title="Target a 1mm visible battlefield ground point">⊕ Ground Pt</button>`
              : ""
          }
        </div>
      `;

    const extraRainingTargetsHtml =
      action.isRainingBlood &&
      action.maxTargetsCount > 1 &&
      ct.lockedTargetUnitId
        ? `
          <div class="cbt-extra-targets">
            <span class="rs-micro-hint">Raining Blood (${action.maxTargetsCount} Targets — click additional enemies on board):</span>
            <div class="chip-wrap">
              ${allBoardUnits
                .filter((u) => u.id !== ct.lockedTargetUnitId)
                .map((u) => {
                  const sel = (ct.lockedExtraTargetIds ?? []).includes(u.id);
                  return `<button type="button" class="mini-chip ${
                    sel ? "active" : ""
                  }" data-cbt-extra-tgt="${escapeHtml(u.id)}">[${escapeHtml(
                    u.code
                  )}]</button>`;
                })
                .join("")}
            </div>
          </div>
        `
        : "";

    // Odds & Modifiers Summary Strip
    let oddsStripHtml = "";
    if (preview) {
      if (!preview.legality.legal) {
        oddsStripHtml = `<div class="cbt-illegal-box">⛔ ${escapeHtml(
          preview.legality.reason ?? "Select a legal target in range & LoS."
        )}</div>`;
      } else if (preview.odds) {
        const o = preview.odds;
        const hasUnspentTough = Boolean(preview.targetDefense?.hasUnspentTough);
        const downSubHtml = hasUnspentTough
          ? `<small>7–8: ${formatOddsPercent(o.regularDownProb)}</small>`
          : "";
        const killBlockHtml = hasUnspentTough
          ? `
              <div class="kill tough-strip-cell">
                <span>KILL (OoA)</span>
                <strong>${formatOddsPercent(o.outOfActionProb)}</strong>
                <small class="strip-tough-readout">🛡 STRIP TOUGH: ${formatOddsPercent(
                  o.stripToughProb
                )}</small>
              </div>
            `
          : `
              <div class="kill"><span>KILL (OoA)</span><strong>${formatOddsPercent(
                o.outOfActionProb
              )}</strong></div>
            `;
        oddsStripHtml = `
          <div class="cbt-odds-bar">
            <div><span>HIT</span><strong>${formatOddsPercent(
              o.action.hitProb
            )}</strong><small>Crit ${formatOddsPercent(
          o.action.critProb
        )}</small></div>
            <div><span>MINOR</span><strong>${formatOddsPercent(
              o.minorHitProb
            )}</strong></div>
            <div><span>DOWN</span><strong>${formatOddsPercent(
              o.downProb
            )}</strong>${downSubHtml}</div>
            ${killBlockHtml}
          </div>
        `;
      }
    }

    const def = preview?.targetDefense;
    const atkOppSide: "south" | "north" =
      attacker.side === "south" ? "north" : "south";
    const atkOpponentIsHuman =
      resolveSideController(state, atkOppSide) === "human";
    const atkBlessMax = atkState.markers.blessing ?? 0;
    const atkIsBloodBlocked = unitBlocksOpponentBloodSpendOnAttack(
      attacker,
      ruleset.catalog,
      {
        isRangedAttack: action.isRangedAttack,
        isMeleeAttack: action.isMeleeAttack,
        actionMode: action.actionMode,
      }
    );
    const atkPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: attacker,
      uState: atkState,
      catalog: ruleset.catalog,
      isMeleeAttack: action.isMeleeAttack,
      isBloodBlocked: atkIsBloodBlocked,
    });
    const atkBloodMax = atkOpponentIsHuman ? atkPools.bloodMax : 0;
    const atkInfectMax = atkOpponentIsHuman ? atkPools.infectionMax : 0;
    if (!atkOpponentIsHuman) {
      this.toggles.attackerBloodSpentByOpponent = 0;
      this.toggles.attackerInfectionSpentByOpponent = 0;
    }
    const tgtState = ct.lockedTargetUnitId
      ? state.units[ct.lockedTargetUnitId]
      : undefined;

    // Compute attacker & defender Sin Donor Chips (for Spells, Black Heart, Blood Magic, Serpent Moon, Oracle Cloak)
    const attackerSinDonors = getEligibleSinDonors(
      state,
      ruleset,
      attacker.side,
      attacker.id
    );
    const spellBaseSinCost = subIdx === 1 ? action.sinCostFixed ?? 0 : 0;
    const spellMaxSinCost =
      subIdx === 1 &&
      (action.isBurningInferno || action.isRainingBlood) &&
      !biCastLocked
        ? Math.max(spellBaseSinCost, action.sinCostMax ?? spellBaseSinCost)
        : spellBaseSinCost;
    const activeBlackHeartSin =
      this.toggles.useBlackHeart && preview?.blackHeartAvailable ? 1 : 0;
    const activeBloodMagicSin =
      subIdx === 1 && this.toggles.useBloodMagic && preview?.bloodMagicAvailable
        ? 1
        : 0;
    const totalAttackerSinCost =
      spellBaseSinCost + activeBlackHeartSin + activeBloodMagicSin;
    const maxAttackerSinCost =
      spellMaxSinCost + activeBlackHeartSin + activeBloodMagicSin;
    if (totalAttackerSinCost > 0) {
      if (!this.attackerSinSeeded) {
        const seeded = seedFrontlineSinQueue(
          attackerSinDonors,
          totalAttackerSinCost
        );
        this.attackerSinAlloc = seeded.allocation;
        this.attackerSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        this.attackerSinSeeded = true;
      } else {
        const rec = reconcileSinDonorQueue(
          attackerSinDonors,
          totalAttackerSinCost,
          this.attackerSinAlloc,
          this.attackerSinQueue.donorOrder,
          this.attackerSinQueue.autoFilledCount
        );
        this.attackerSinAlloc = rec.allocation;
        this.attackerSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
      }
    } else {
      this.attackerSinAlloc = {};
      this.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.attackerSinSeeded = false;
    }

    const attackerSinAllocated = getTotalSinAllocated(
      attackerSinDonors,
      this.attackerSinAlloc
    );
    const attackerSinPool = attackerSinDonors.reduce(
      (s, d) => s + Math.max(0, Math.round(d.sinCount)),
      0
    );
    const attackerSinReady =
      totalAttackerSinCost === 0 ||
      attackerSinAllocated === totalAttackerSinCost;
    const attackerSinShortfallPrompt = !attackerSinReady
      ? attackerSinPool < totalAttackerSinCost
        ? `Need ${totalAttackerSinCost} Sin (${attackerSinPool} in pool)`
        : spellBaseSinCost === 0 &&
          activeBlackHeartSin === 1 &&
          activeBloodMagicSin === 0
        ? "Select 1 Sin donor or turn off Black Heart"
        : spellBaseSinCost === 0 &&
          activeBloodMagicSin === 1 &&
          activeBlackHeartSin === 0
        ? "Select 1 Sin donor or turn off Blood Magic"
        : `Allocate ${attackerSinAllocated}/${totalAttackerSinCost} Sin or Cancel`
      : null;

    const attackerSinLabels: string[] = [];
    if (spellBaseSinCost > 0) {
      attackerSinLabels.push(stripTrailingSinCostSuffix(action.shortLabel));
    }
    if (activeBlackHeartSin > 0) attackerSinLabels.push("Black Heart");
    if (activeBloodMagicSin > 0) attackerSinLabels.push("Blood Magic");
    const attackerSinChipsHtml =
      totalAttackerSinCost > 0
        ? renderSinDonorChipsHtml({
            groupKey: "cbt-atk-sin",
            donors: attackerSinDonors,
            cost: totalAttackerSinCost,
            maxSinCost: maxAttackerSinCost,
            sinCostStep: 1,
            allocation: this.attackerSinAlloc,
            donorOrder: this.attackerSinQueue.donorOrder,
            autoFilledCount: this.attackerSinQueue.autoFilledCount,
            label: attackerSinLabels.join(" + "),
            shortfallPrompt: attackerSinShortfallPrompt,
            compact: true,
          })
        : "";

    const lockedTargetProf = ct.lockedTargetUnitId
      ? this.store.findUnitProfile(ct.lockedTargetUnitId)
      : undefined;
    const defenderSinDonors = lockedTargetProf
      ? getEligibleSinDonors(
          state,
          ruleset,
          lockedTargetProf.side,
          lockedTargetProf.id
        )
      : [];
    const activeSerpentSin = this.toggles.serpentMoonSinSpent ?? 0;
    if (activeSerpentSin > 0) {
      if (!this.defenderSerpentSinSeeded) {
        const seeded = seedFrontlineSinQueue(
          defenderSinDonors,
          activeSerpentSin
        );
        this.defenderSerpentSinAlloc = seeded.allocation;
        this.defenderSerpentSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        this.defenderSerpentSinSeeded = true;
      } else {
        const rec = reconcileSinDonorQueue(
          defenderSinDonors,
          activeSerpentSin,
          this.defenderSerpentSinAlloc,
          this.defenderSerpentSinQueue.donorOrder,
          this.defenderSerpentSinQueue.autoFilledCount
        );
        this.defenderSerpentSinAlloc = rec.allocation;
        this.defenderSerpentSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
      }
    } else {
      this.defenderSerpentSinAlloc = {};
      this.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.defenderSerpentSinSeeded = false;
    }
    const serpentSinReady =
      activeSerpentSin === 0 ||
      isSinAllocationComplete(
        defenderSinDonors,
        activeSerpentSin,
        this.defenderSerpentSinAlloc
      );
    const defenderSerpentChipsHtml =
      activeSerpentSin > 0
        ? renderSinDonorChipsHtml({
            groupKey: "cbt-def-serpent",
            donors: defenderSinDonors,
            cost: activeSerpentSin,
            allocation: this.defenderSerpentSinAlloc,
            donorOrder: this.defenderSerpentSinQueue.donorOrder,
            autoFilledCount: this.defenderSerpentSinQueue.autoFilledCount,
            label: "Serpent Moon",
            compact: true,
          })
        : "";

    const oracleCloakActiveNow = Boolean(
      this.oracleBeastCloakUsed && def?.oracleBeastCloakAvailable
    );
    if (oracleCloakActiveNow) {
      if (!this.defenderOracleSinSeeded) {
        const seeded = seedFrontlineSinQueue(defenderSinDonors, 3);
        this.defenderOracleSinAlloc = seeded.allocation;
        this.defenderOracleSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        this.defenderOracleSinSeeded = true;
      } else {
        const rec = reconcileSinDonorQueue(
          defenderSinDonors,
          3,
          this.defenderOracleSinAlloc,
          this.defenderOracleSinQueue.donorOrder,
          this.defenderOracleSinQueue.autoFilledCount
        );
        this.defenderOracleSinAlloc = rec.allocation;
        this.defenderOracleSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
      }
    } else {
      this.defenderOracleSinAlloc = {};
      this.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.defenderOracleSinSeeded = false;
    }
    const oracleSinReady =
      !oracleCloakActiveNow ||
      isSinAllocationComplete(
        defenderSinDonors,
        3,
        this.defenderOracleSinAlloc
      );
    const defenderOracleChipsHtml = oracleCloakActiveNow
      ? renderSinDonorChipsHtml({
          groupKey: "cbt-def-oracle",
          donors: defenderSinDonors,
          cost: 3,
          allocation: this.defenderOracleSinAlloc,
          donorOrder: this.defenderOracleSinQueue.donorOrder,
          autoFilledCount: this.defenderOracleSinQueue.autoFilledCount,
          label: "Oracle Cloak",
          compact: true,
        })
      : "";

    const divingBonusPillHtml = preview?.divingChargeBonusActive
      ? `<div class="cbt-diving-pill">🦅 +1D Diving Charge Armed (Next Melee Attack Only)</div>`
      : "";

    // Marker & Court Reaction Controls (Attacker / Success Roll modifiers separated from Per-Target Injury rows)
    const controlsHtml = action.isCharmOfAcedia
      ? attackerSinChipsHtml
      : `
        ${divingBonusPillHtml}
        <div class="cbt-controls-grid">
          ${
            action.rollKind === "2d6"
              ? `
                <div class="cbt-ctrl-item" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
                  <span>✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
                  ${renderDarkStepperHtml({
                    id: "cbt-atk-bless",
                    min: 0,
                    max: atkBlessMax,
                    value: this.toggles.attackerBlessingSpent ?? 0,
                    title: "Spend friendly Blessing Markers (+1D each)",
                  })}
                </div>
                ${
                  atkOpponentIsHuman
                    ? `
                      <div class="opp-spend-group" data-opp-spend-group="combat-float" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                        <span class="opp-spend-tag">Opponent:</span>
                        <div class="cbt-ctrl-item" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                          <span>🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                          ${renderDarkStepperHtml({
                            id: "cbt-atk-blood",
                            min: 0,
                            max: atkBloodMax,
                            value: this.toggles.attackerBloodSpentByOpponent ?? 0,
                            title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                          })}
                        </div>
                        ${
                          atkInfectMax > 0
                            ? `
                              <div class="cbt-ctrl-item is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                                <span>☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                                ${renderDarkStepperHtml({
                                  id: "cbt-atk-infect",
                                  min: 0,
                                  max: atkInfectMax,
                                  value: this.toggles.attackerInfectionSpentByOpponent ?? 0,
                                  title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                                })}
                              </div>
                            `
                            : ""
                        }
                      </div>
                    `
                    : ""
                }
                <div class="cbt-ctrl-item">
                  <span>Manual ±ActD</span>
                  ${renderDarkStepperHtml({
                    id: "cbt-man-actd",
                    min: -6,
                    max: 6,
                    value: this.toggles.manualActionDiceMod ?? 0,
                    title: "Manual Action ±DICE",
                  })}
                </div>
              `
              : ""
          }
        </div>
        ${perTargetSectionHtml}

        <div class="chip-wrap cbt-reaction-chips">
          ${
            action.isBowOfLethe
              ? `<button type="button" class="mini-chip active" id="cbt-tog-bow" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Bow of Lethe — Fell Arrows mode toggle"
                }">🏹 Bow of Lethe: ${
                  (this.toggles.bowOfLetheMode ?? "injury_dice") ===
                  "injury_dice"
                    ? "+2 INJURY DICE"
                    : "IGNORE ARMOUR"
                }</button>`
              : ""
          }
          ${
            action.isTenderiserMaul
              ? `<button type="button" class="mini-chip active" id="cbt-tog-maul" ${
                  maulModeLocked ? "disabled" : ""
                } title="${
                  maulModeLocked
                    ? "Mode locked for this Fight ACTION"
                    : 'Mulch: switch between Crushing Blow (+2 INJURY MODIFIER single target) and Swinging Blow (+1 INJURY MODIFIER vs every enemy within 1")'
                }">🔨 Mulch: ${
                  (renderMaulState?.mode ?? this.toggles.tenderiserMaulMode ?? "crushing") ===
                  "crushing"
                    ? "Crushing (+2 InjMod)"
                    : "Swinging (+1)"
                }${maulModeLocked ? " 🔒" : ""}</button>`
              : ""
          }
          ${
            action.canExcruciate
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useExcruciate ? "active" : ""
                }" id="cbt-tog-excruciate" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Excruciate (AUTOMATIC 2, RELOAD)"
                }">⚙ Excruciate (AUTOMATIC 2, RELOAD)${
                  multiShotModeLocked ? " 🔒" : ""
                }</button>`
              : ""
          }
          ${
            action.canPuntGunOvercharge
              ? `<button type="button" class="mini-chip ${
                  this.toggles.usePuntGunOvercharge ? "active" : ""
                }" id="cbt-tog-overcharge" ${
                  action.puntGunOverchargeEligible === false || multiShotModeLocked
                    ? "disabled"
                    : ""
                } title="${escapeHtml(
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : action.puntGunOverchargeEligible === false
                    ? action.puntGunOverchargeReason ??
                      "Overcharge requires STRONG or base-to-base contact with a friendly model."
                    : 'Overcharge: gains BLAST 3" and RELOAD, places +1 Blood on attacker and immediately ends Activation'
                )}">💥 Overcharge (BLAST 3", RELOAD)</button>`
              : ""
          }
          ${
            action.canAutocannonFullAuto
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useAutocannonFullAuto ? "active" : ""
                }" id="cbt-tog-fullauto" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Full Auto: replaces AUTOMATIC 3 with AUTOMATIC 5, adds RISKY and RELOAD"
                }">🔥 Full Auto (AUTO 5, RISKY, RELOAD)${
                  multiShotModeLocked ? " 🔒" : ""
                }</button>`
              : ""
          }
          ${
            preview?.blackHeartAvailable
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useBlackHeart ? "active" : ""
                }" id="cbt-tog-blackheart">🖤 Black Heart (1 Sin → +1D)</button>`
              : ""
          }
          ${
            preview?.bloodMagicAvailable
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useBloodMagic ? "active" : ""
                }" id="cbt-tog-bloodmagic">🩸 Blood Magic (1 Sin → +1 InjD All)</button>`
              : ""
          }
          ${
            preview?.taediumEligible
              ? `<button type="button" class="mini-chip ${
                  preview.taediumIsOn ? "active" : ""
                }" id="cbt-tog-taedium" ${
                  preview.taediumArmedFromBar ? "disabled" : ""
                } title="${
                  preview.taediumArmedFromBar
                    ? "Taedium Operandi already triggered via Activation Bar for this roll (+0 DICE, RISKY)"
                    : `Taedium Operandi (Silk Bed of Sloth): +0 DICE, places +${preview.taediumSinGain} Sin at Success Roll step and makes this roll RISKY`
                }">⚡ Taedium${
                  preview.taediumArmedFromBar ? " Armed" : ""
                } (+${preview.taediumSinGain} Sin, RISKY)</button>`
              : ""
          }
          ${
            def && def.serpentMoonMaxSin >= 2
              ? `<button type="button" class="mini-chip ${
                  (this.toggles.serpentMoonSinSpent ?? 0) > 0 ? "active" : ""
                }" id="cbt-tog-serpent">🌙 Serpent Moon (${
                  this.toggles.serpentMoonSinSpent ?? 0
                } Sin → -${Math.floor(
                  (this.toggles.serpentMoonSinSpent ?? 0) / 2
                )} Flat)</button>`
              : ""
          }
          ${
            def?.oracleBeastCloakAvailable
              ? `<button type="button" class="mini-chip ${
                  this.oracleBeastCloakUsed ? "active" : ""
                }" id="cbt-tog-oracle">🧥 Oracle Cloak (3 Sin → No Effect)</button>`
              : ""
          }
          ${
            action.isIronMaidenFlail
              ? `<button type="button" class="mini-chip ${
                  this.toggles.ironMaidenCrushedInside ? "active" : ""
                }" id="cbt-tog-ironmaiden">⛓ Crushed Inside (IGNORE ARMOUR, +1 Sin)</button>`
              : ""
          }
          ${
            action.isNaamahriteScourge
              ? `<button type="button" class="mini-chip ${
                  this.toggles.naamahriteOpponentIgnoreArmour ? "active" : ""
                }" id="cbt-tog-naamahrite">⚔ Opponent: ${
                  this.toggles.naamahriteOpponentIgnoreArmour
                    ? "IGNORE ARMOUR (Minor=NoEff)"
                    : "Grant +1 Sin"
                }</button>`
              : ""
          }
        </div>
        ${attackerSinChipsHtml}
        ${defenderSerpentChipsHtml}
        ${defenderOracleChipsHtml}

        ${
          preview?.mortalSufferingAvailable ||
          def?.perversionAvailable ||
          action.isTormentorChain ||
          action.parsed.hasScatter
            ? `
              <div class="cbt-special-row">
                ${
                  preview?.mortalSufferingAvailable
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Mortal Suffering (Blood→Sin)</span>
                        <div class="btn-row">
                          ${renderDarkStepperHtml({
                            id: "cbt-mortal-cnt",
                            min: 0,
                            max: 6,
                            value: this.mortalSufferingCount,
                          })}
                          <select id="cbt-mortal-rec" class="field-input compact-select">
                            ${preview.mortalSufferingRecipients
                              .map(
                                (r) =>
                                  `<option value="${escapeHtml(r.unitId)}" ${
                                    r.unitId === this.mortalSufferingRecipientId
                                      ? "selected"
                                      : ""
                                  }>[${escapeHtml(r.code)}]</option>`
                              )
                              .join("")}
                          </select>
                        </div>
                      </div>
                    `
                    : ""
                }
                ${
                  def?.perversionAvailable
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Opponent Perversion (Strip Sin)</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-perv-cnt",
                          min: 0,
                          max: tgtState?.markers.sin ?? 0,
                          value: this.perversionStripCount,
                        })}
                      </div>
                    `
                    : ""
                }
                ${
                  action.isTormentorChain
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Tormentor Pull (0–12")</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-pull-dist",
                          min: 0,
                          max: 12,
                          step: 1,
                          value: this.tormentorPullInches,
                        })}
                      </div>
                    `
                    : ""
                }
                ${
                  action.parsed.hasScatter
                    ? `
                      <div class="cbt-ctrl-item">
                        <span>Opponent Scatter Bearing (°)</span>
                        ${renderDarkStepperHtml({
                          id: "cbt-scatter-deg",
                          min: 0,
                          max: 359,
                          step: 45,
                          value: this.scatterAngleDeg,
                          title: "0°=N, 90°=E, 180°=S, 270°=W",
                        })}
                      </div>
                    `
                    : ""
                }
              </div>
            `
            : ""
        }
      `;

    const pendingLedgeHtml =
      this.showManualDiceInputs && this.pendingManualLedgeChecks.length > 0
        ? `
          <div class="cbt-illegal-box" style="border-color:#fbbf24;color:#fef3c7;display:flex;flex-direction:column;gap:6px">
            <strong>⚠ Ledge Knockdown Check (Rulebook p. 23 — No Down Penalty)</strong>
            ${this.pendingManualLedgeChecks
              .map(
                (p) => `
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span><strong>[${escapeHtml(p.code)}]</strong> (−${p.ledge.dropInches.toFixed(
                  1
                )}")</span>
                    <input type="text" data-cbt-ledge-save="${escapeHtml(
                      p.unitId
                    )}" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Ledge Save D6s (5,3)" value="${escapeHtml(
                  this.manualLedgeSaveByUnit[p.unitId] ?? ""
                )}" />
                    ${
                      !p.immuneToFallInjury && p.ledge.dropInches >= 3.0 - 1e-4
                        ? `<input type="text" data-cbt-ledge-inj="${escapeHtml(
                            p.unitId
                          )}" class="field-input compact-input" style="flex:1;min-width:96px" placeholder="Fall Inj D6s (4,2)" value="${escapeHtml(
                            this.manualLedgeFallInjByUnit[p.unitId] ?? ""
                          )}" />`
                        : ""
                    }
                  </div>
                `
              )
              .join("")}
          </div>
        `
        : "";

    const manualDiceBlockHtml = `
      <div class="cbt-manual-toggle-row">
        <button type="button" id="cbt-toggle-manual" class="mini-btn ${
          this.showManualDiceInputs ? "primary-mini" : ""
        }">
          ⌨ ${this.showManualDiceInputs ? "Hide Physical Dice" : "Physical Dice"}
        </button>
        ${
          this.showManualDiceInputs
            ? `
              <input type="text" id="cbt-man-act-csv" class="field-input compact-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
                this.manualActionDiceText
              )}" />
              <input type="text" id="cbt-man-inj-csv" class="field-input compact-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
                this.manualInjuryDiceText
              )}" />
              ${
                preview?.legality.shootingIntoMelee.applies
                  ? `<input type="text" id="cbt-man-red-csv" class="field-input compact-input cbt-num" placeholder="1D6" value="${escapeHtml(
                      this.manualRedirectDieText
                    )}" title="Shooting into Melee 1D6 (1-3 Friendly, 4-6 Target)" />`
                  : ""
              }
            `
            : ""
        }
      </div>
      ${pendingLedgeHtml}
    `;

    this.showingTaediumUnitId =
      !action.isCharmOfAcedia && preview?.taediumEligible ? attacker.id : null;

    const allSinReady =
      attackerSinReady && serpentSinReady && oracleSinReady;
    const canExecute =
      (action.isCharmOfAcedia ||
        Boolean(preview?.legality.legal) ||
        Boolean(lockedMarkerCheck?.ok)) &&
      allSinReady &&
      !biCastLocked;
    const sel = this.store.getSelection();
    const isAttackerInspected =
      sel?.kind === "unit" && sel.id === attacker.id;

    const executeCtaText =
      this.pendingManualLedgeChecks.length > 0
        ? `🎲 Commit + Ledge`
        : action.isCharmOfAcedia
        ? "✦ Cast Charm of Acedia"
        : isAutoSuccessAttack
        ? `✦ Unleash ${escapeHtml(action.shortLabel)}${
            affectedTargetRows.length > 0
              ? ` (${affectedTargetRows.length} Target${
                  affectedTargetRows.length === 1 ? "" : "s"
                })`
              : ""
          }`
        : action.rollKind === "no_roll"
        ? `✦ Apply ${escapeHtml(action.shortLabel)}`
        : `🎲 Resolve ${escapeHtml(action.shortLabel)}${
            subTotal > 1 ? ` (${subIdx}/${subTotal})` : ""
          }`;

    if (this.bottomBarMounted) {
      const targetBarHtml = action.isCharmOfAcedia
        ? `<span class="cbt-bar-status-pill is-info">✦ Next Success Roll Auto-Passes</span>`
        : `
          <select id="cbt-target-select" class="field-input compact-select cbt-bar-target-select" title="Select target (or click directly on the battlefield)">
            <option value="">Click Target on Board…</option>
            ${allBoardUnits
              .map((u) => {
                const hitAlready =
                  renderMaulState?.mode === "swinging" &&
                  renderAlreadyHitSet.has(u.id);
                return `<option value="${escapeHtml(u.id)}" ${
                  u.id === ct.lockedTargetUnitId ? "selected" : ""
                } ${hitAlready ? "disabled" : ""}>[${escapeHtml(u.code)}] ${escapeHtml(
                  u.name
                )}${hitAlready ? " [Already Hit]" : ""}</option>`;
              })
              .join("")}
            ${attackableCaches
              .map(
                (entry) =>
                  `<option value="marker:${escapeHtml(entry.cache.id)}" ${
                    entry.cache.id === ct.lockedTargetMarkerId ? "selected" : ""
                  }>📦 ${escapeHtml(entry.cache.label)} (${entry.distanceInches.toFixed(
                    1
                  )}")</option>`
              )
              .join("")}
          </select>
          ${
            action.allowGroundPointTarget && !action.isGrenade
              ? `<button type="button" id="cbt-ground-mode-btn" class="mini-btn ${
                  ct.groundTargetMode ? "primary-mini" : ""
                }" title="Target a 1mm visible battlefield ground point">⊕ Ground</button>`
              : ""
          }
        `;

      const inlineStatusPillHtml =
        lockedMarkerCheck
          ? lockedMarkerCheck.ok
            ? `<span class="cbt-bar-status-pill is-info" title="Destroy Supply Cache on Success (7+); no Injury Roll">📦 ${escapeHtml(
                lockedMarkerCheck.cache.label
              )} (${lockedMarkerCheck.distanceInches.toFixed(1)}")</span>`
            : `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
                lockedMarkerCheck.reason
              )}">⛔ ${escapeHtml(lockedMarkerCheck.reason)}</span>`
          : preview && !preview.legality.legal
          ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
              preview.legality.reason ?? "Select a legal target in range & LoS."
            )}">⛔ ${escapeHtml(
              preview.legality.reason ?? "Select legal target"
            )}</span>`
          : action.parsed.hasReload ||
            (action.canExcruciate && this.toggles.useExcruciate)
          ? `<span class="cbt-bar-status-pill is-caution" title="RELOAD: Ends Activation after attack completes">⚠ RELOAD</span>`
          : "";

      const divingChipHtml = preview?.divingChargeBonusActive
        ? `<span class="cbt-bar-status-pill is-good" title="Diving Charge Passed — +1 DICE armed for next Melee Attack">🦅 +1D</span>`
        : "";

      const secondSwingPenaltyTerm =
        subIdx >= 2
          ? preview?.actionModifiers.find(
              (m) =>
                m.value < 0 &&
                (/off-hand/i.test(m.label) || /champion/i.test(m.label))
            ) ?? null
          : null;
      const secondSwingPenaltyChipHtml = secondSwingPenaltyTerm
        ? `<span class="cbt-bar-status-pill is-warn" data-cbt-second-swing-mod title="${escapeHtml(
            `${secondSwingPenaltyTerm.label} (${secondSwingPenaltyTerm.value} DICE on swing ${subIdx}/${subTotal})`
          )}">${escapeHtml(secondSwingPenaltyTerm.label)} ${
            secondSwingPenaltyTerm.value
          }D</span>`
        : "";

      const inlineBoostChipsHtml = action.isCharmOfAcedia
        ? ""
        : [
            preview?.taediumEligible
              ? `<button type="button" class="mini-chip ${
                  preview.taediumIsOn ? "active" : ""
                }" id="cbt-tog-taedium" ${
                  preview.taediumArmedFromBar ? "disabled" : ""
                } title="${
                  preview.taediumArmedFromBar
                    ? "Taedium Operandi already triggered via Activation Bar for this roll (+0 DICE, RISKY)"
                    : `Taedium Operandi (Silk Bed of Sloth): +0 DICE, places +${preview.taediumSinGain} Sin at Success Roll step and makes this roll RISKY`
                }">⚡ Taedium${
                  preview.taediumArmedFromBar ? " Armed" : ""
                } (+${preview.taediumSinGain})</button>`
              : "",
            preview?.blackHeartAvailable
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useBlackHeart ? "active" : ""
                }" id="cbt-tog-blackheart" title="Black Heart (1 Sin → +1 DICE)">🖤 Black Heart</button>`
              : "",
            action.isTenderiserMaul
              ? `<button type="button" class="mini-chip active" id="cbt-tog-maul" ${
                  maulModeLocked ? "disabled" : ""
                } title="${
                  maulModeLocked
                    ? "Mode locked for this Fight ACTION"
                    : 'Mulch: Crushing Blow (+2 InjMod) vs Swinging Blow (+1 InjMod, All ≤1")'
                }">🔨 ${
                  (renderMaulState?.mode ?? this.toggles.tenderiserMaulMode ?? "crushing") ===
                  "crushing"
                    ? "Crushing (+2)"
                    : "Swinging (+1)"
                }${maulModeLocked ? " 🔒" : ""}</button>`
              : "",
            action.canExcruciate
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useExcruciate ? "active" : ""
                }" id="cbt-tog-excruciate" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Excruciate: AUTOMATIC 2, RELOAD"
                }">⚙ Excruciate${multiShotModeLocked ? " 🔒" : ""}</button>`
              : "",
            action.canPuntGunOvercharge
              ? `<button type="button" class="mini-chip ${
                  this.toggles.usePuntGunOvercharge ? "active" : ""
                }" id="cbt-tog-overcharge" ${
                  action.puntGunOverchargeEligible === false || multiShotModeLocked
                    ? "disabled"
                    : ""
                } title="${escapeHtml(
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : action.puntGunOverchargeEligible === false
                    ? action.puntGunOverchargeReason ??
                      "Overcharge requires STRONG or base-to-base contact with a friendly model."
                    : 'Overcharge: BLAST 3", RELOAD, +1 Blood & immediate end Activation'
                )}">💥 Overcharge</button>`
              : "",
            action.canAutocannonFullAuto
              ? `<button type="button" class="mini-chip ${
                  this.toggles.useAutocannonFullAuto ? "active" : ""
                }" id="cbt-tog-fullauto" ${
                  multiShotModeLocked ? "disabled" : ""
                } title="${
                  multiShotModeLocked
                    ? "Mode locked for this Shoot ACTION"
                    : "Full Auto: AUTOMATIC 5, RISKY, RELOAD"
                }">🔥 Full Auto (5)${multiShotModeLocked ? " 🔒" : ""}</button>`
              : "",
            def && def.serpentMoonMaxSin >= 2
              ? `<button type="button" class="mini-chip ${
                  (this.toggles.serpentMoonSinSpent ?? 0) > 0 ? "active" : ""
                }" id="cbt-tog-serpent" title="Blessing of the Serpent Moon">🌙 Serpent (${
                  this.toggles.serpentMoonSinSpent ?? 0
                }S→-${Math.floor(
                  (this.toggles.serpentMoonSinSpent ?? 0) / 2
                )})</button>`
              : "",
            def?.oracleBeastCloakAvailable
              ? `<button type="button" class="mini-chip ${
                  this.oracleBeastCloakUsed ? "active" : ""
                }" id="cbt-tog-oracle" title="Oracle Beast Cloak (3 Sin → No Effect)">🧥 Oracle (3S)</button>`
              : "",
            action.isIronMaidenFlail
              ? `<button type="button" class="mini-chip ${
                  this.toggles.ironMaidenCrushedInside ? "active" : ""
                }" id="cbt-tog-ironmaiden" title="Crushed Inside: IGNORE ARMOUR, +1 Sin">⛓ Crushed Inside</button>`
              : "",
            action.isNaamahriteScourge
              ? `<button type="button" class="mini-chip ${
                  this.toggles.naamahriteOpponentIgnoreArmour ? "active" : ""
                }" id="cbt-tog-naamahrite" title="Naamahrite Scourge opponent choice">⚔ Opp: ${
                  this.toggles.naamahriteOpponentIgnoreArmour
                    ? "Ign Arm"
                    : "+1 Sin"
                }</button>`
              : "",
          ]
            .filter(Boolean)
            .join("");

      const atkStepperGroupHtml =
        action.rollKind === "2d6"
          ? `
            <div class="cbt-bar-step-group">
              <div class="cbt-bar-stepper-cell" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
                <span class="cbt-bar-lbl">✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
                ${renderDarkStepperHtml({
                  id: "cbt-atk-bless",
                  min: 0,
                  max: atkBlessMax,
                  value: this.toggles.attackerBlessingSpent ?? 0,
                  title: "Spend friendly Blessing Markers (+1D each)",
                })}
              </div>
              ${
                atkOpponentIsHuman
                  ? `
                    <div class="opp-spend-group" data-opp-spend-group="combat" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                      <span class="opp-spend-tag">Opponent:</span>
                      <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                        <span class="cbt-bar-lbl">🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                        ${renderDarkStepperHtml({
                          id: "cbt-atk-blood",
                          min: 0,
                          max: atkBloodMax,
                          value: this.toggles.attackerBloodSpentByOpponent ?? 0,
                          title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                        })}
                      </div>
                      ${
                        atkInfectMax > 0
                          ? `
                            <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                              <span class="cbt-bar-lbl">☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                              ${renderDarkStepperHtml({
                                id: "cbt-atk-infect",
                                min: 0,
                                max: atkInfectMax,
                                value: this.toggles.attackerInfectionSpentByOpponent ?? 0,
                                title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                              })}
                            </div>
                          `
                          : ""
                      }
                    </div>
                  `
                  : ""
              }
              <div class="cbt-bar-stepper-cell" title="Manual Action ±DICE">
                <span class="cbt-bar-lbl">±ActD</span>
                ${renderDarkStepperHtml({
                  id: "cbt-man-actd",
                  min: -6,
                  max: 6,
                  value: this.toggles.manualActionDiceMod ?? 0,
                  title: "Manual Action ±DICE",
                })}
              </div>
            </div>
          `
          : "";

      const specialInlineSteppersHtml = [
        preview?.mortalSufferingAvailable
          ? `
            <div class="cbt-bar-stepper-cell" title="Mortal Suffering (Blood → Sin)">
              <span class="cbt-bar-lbl">Mortal Suf</span>
              ${renderDarkStepperHtml({
                id: "cbt-mortal-cnt",
                min: 0,
                max: 6,
                value: this.mortalSufferingCount,
              })}
              <select id="cbt-mortal-rec" class="field-input compact-select cbt-bar-mini-select">
                ${preview.mortalSufferingRecipients
                  .map(
                    (r) =>
                      `<option value="${escapeHtml(r.unitId)}" ${
                        r.unitId === this.mortalSufferingRecipientId
                          ? "selected"
                          : ""
                      }>[${escapeHtml(r.code)}]</option>`
                  )
                  .join("")}
              </select>
            </div>
          `
          : "",
        def?.perversionAvailable
          ? `
            <div class="cbt-bar-stepper-cell" title="Opponent Perversion (Strip Sin)">
              <span class="cbt-bar-lbl">Perv <em>/${tgtState?.markers.sin ?? 0}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-perv-cnt",
                min: 0,
                max: tgtState?.markers.sin ?? 0,
                value: this.perversionStripCount,
              })}
            </div>
          `
          : "",
        action.isTormentorChain
          ? `
            <div class="cbt-bar-stepper-cell" title="Tormentor Chain Pull (0–12&quot;)">
              <span class="cbt-bar-lbl">Pull"</span>
              ${renderDarkStepperHtml({
                id: "cbt-pull-dist",
                min: 0,
                max: 12,
                step: 1,
                value: this.tormentorPullInches,
              })}
            </div>
          `
          : "",
      ]
        .filter(Boolean)
        .join("");

      const row2HasAttackerCtrls = Boolean(
        atkStepperGroupHtml || specialInlineSteppersHtml
      );
      const row2Html =
        action.isCharmOfAcedia || !row2HasAttackerCtrls
          ? ""
          : `
            <div class="cbt-bar-row cbt-bar-row-2">
              ${atkStepperGroupHtml}
              ${
                atkStepperGroupHtml && specialInlineSteppersHtml
                  ? `<span class="cbt-bar-vsep" aria-hidden="true"></span>`
                  : ""
              }
              ${
                specialInlineSteppersHtml
                  ? `<div class="cbt-bar-step-group">${specialInlineSteppersHtml}</div>`
                  : ""
              }
            </div>
          `;

      const activeTargetForMods =
        affectedTargetRows.find((r) => r.unitId === this.activeDeckUnitId) ??
        affectedTargetRows[0] ??
        null;
      const barModRowsHtml =
        preview && preview.legality.legal
          ? renderModifierRowsHtml(
              partitionCombatModifiers(preview, {
                activeTarget: activeTargetForMods,
              }),
              { variant: "bar" }
            )
          : "";
      const modsSubStripHtml = barModRowsHtml
        ? `<div class="cbt-bar-substrip cbt-bar-mods-strip">${barModRowsHtml}</div>`
        : "";

      const perTargetSubStripHtml = perTargetSectionHtml
        ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">${perTargetSectionHtml}</div>`
        : "";

      const sinSubStripContent = [
        attackerSinChipsHtml,
        defenderSerpentChipsHtml,
        defenderOracleChipsHtml,
      ]
        .filter(Boolean)
        .join("");
      const sinSubStripHtml = sinSubStripContent
        ? `<div class="cbt-bar-substrip cbt-bar-sin-strip">${sinSubStripContent}</div>`
        : "";

      const physSubStripHtml = this.showManualDiceInputs
        ? `
          <div class="cbt-bar-substrip cbt-bar-phys-strip">
            <span class="cbt-bar-lbl">🎲 Physical D6s</span>
            <input type="text" id="cbt-man-act-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
              this.manualActionDiceText
            )}" />
            <input type="text" id="cbt-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
              this.manualInjuryDiceText
            )}" />
            ${
              preview?.legality.shootingIntoMelee.applies
                ? `<input type="text" id="cbt-man-red-csv" class="field-input compact-input cbt-num cbt-bar-red-input" placeholder="1D6" value="${escapeHtml(
                    this.manualRedirectDieText
                  )}" title="Shooting into Melee 1D6 (1-3 Friendly, 4-6 Target)" />`
                : ""
            }
          </div>
          ${pendingLedgeHtml}
        `
        : "";

      this.panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-row-1">
          <button
            type="button"
            id="cbt-focus-attacker-btn"
            class="act-code-badge clickable-unit-badge side-${attacker.side} ${
        isAttackerInspected ? "is-inspected" : ""
      }"
            data-no-drag
            title="Click to inspect attacker [${escapeHtml(
              attacker.code
            )}] ${escapeHtml(attacker.name)} in Right Sidebar"
          >⚔ ${escapeHtml(attacker.code)}${
        subTotal > 1 ? ` ${subIdx}/${subTotal}` : ""
      }</button>
          <select id="cbt-action-select" class="field-input compact-select cbt-bar-weapon-select" title="Choose Combat Action / Weapon">
            ${actionOptionsHtml}
          </select>
          ${
            action.sourceLabel
              ? `<span class="cbt-source-pill" data-cbt-action-source="${escapeHtml(
                  action.sourceLabel
                )}" title="Granted by ${escapeHtml(
                  action.sourceLabel
                )}">via ${escapeHtml(action.sourceLabel)}</span>`
              : ""
          }
          ${burningInfernoTierHtml}
          <span class="cbt-bar-arrow" aria-hidden="true">→</span>
          ${targetBarHtml}
          ${inlineStatusPillHtml}
          ${divingChipHtml}
          ${secondSwingPenaltyChipHtml}
          ${
            inlineBoostChipsHtml
              ? `<div class="cbt-inline-chips">${inlineBoostChipsHtml}</div>`
              : ""
          }
          <button type="button" id="cbt-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            this.showManualDiceInputs ? "primary-mini" : ""
          }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-execute-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" ${
              !canExecute ? "disabled" : ""
            }>${executeCtaText}</button>
            <button type="button" id="cbt-close-btn" class="mini-btn cbt-bar-close-btn" title="Close Combat Panel (Esc)">✕</button>
          </div>
        </div>
        ${extraRainingTargetsHtml}
        ${row2Html}
        ${modsSubStripHtml}
        ${perTargetSubStripHtml}
        ${sinSubStripHtml}
        ${physSubStripHtml}
      `;
    } else {
      this.panelEl.innerHTML = `
      <div class="cbt-head draggable-handle">
        <div class="cbt-head-title">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <button
            type="button"
            id="cbt-focus-attacker-btn"
            class="act-code-badge clickable-unit-badge side-${attacker.side} ${
      isAttackerInspected ? "is-inspected" : ""
    }"
            data-no-drag
            title="Click to inspect attacker [${escapeHtml(
              attacker.code
            )}] ${escapeHtml(attacker.name)} in Right Sidebar"
          >⚔ ${escapeHtml(attacker.code)}</button>
          <strong>Tactical Combat${
            subTotal > 1 ? ` — Attack ${subIdx}/${subTotal}` : ""
          }</strong>
        </div>
        <div class="header-drag-actions">
          <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset panel position (or double-click header)">↺</button>
          <button type="button" id="cbt-close-btn" class="mini-btn" title="Close Combat Panel (Esc)">✕</button>
        </div>
      </div>

      <select id="cbt-action-select" class="field-input compact-select">
        ${actionOptionsHtml}
      </select>
      ${burningInfernoTierHtml}

      ${targetSelectHtml}
      ${extraRainingTargetsHtml}
      ${oddsStripHtml}
      ${controlsHtml}
      ${manualDiceBlockHtml}

      <div class="cbt-footer">
        <span class="rs-micro-hint">${
          action.parsed.hasReload ||
          (action.canExcruciate && this.toggles.useExcruciate)
            ? "⚠ RELOAD: Ends Activation after attack completes"
            : "Ctrl+Z reverts any resolved sub-attack"
        }</span>
        <button type="button" id="cbt-execute-btn" class="action-btn dice-roll-btn compact-btn" ${
          !canExecute ? "disabled" : ""
        }>
          ${executeCtaText}
        </button>
      </div>
    `;
    }

    this.panelEl.classList.remove("hidden");
    if (!this.docked) {
      this.panelDrag.clampIntoBounds();
    }
    this.bindPanelEvents(ct, action, def?.serpentMoonMaxSin ?? 0, {
      attackerSinDonors,
      spellBaseSinCost,
      activeBlackHeartSin,
      activeBloodMagicSin,
      totalAttackerSinCost,
      maxAttackerSinCost,
      defenderSinDonors,
      activeSerpentSin,
      oracleCloakActive: oracleCloakActiveNow,
    });
    this.bindMultiTargetScrollCue();
    this.callbacks.onTogglesChanged?.();
  }

  private syncStepperArrowStates(input: HTMLInputElement): void {
    const wrap = input.closest<HTMLElement>("[data-stepper-wrap]");
    if (!wrap) return;
    const min = readInputBoundAttr(input, "min");
    const max = readInputBoundAttr(input, "max");
    const val = Number.parseFloat(input.value);
    const bounds = computeDarkStepperBoundsState(
      Number.isFinite(val) ? val : 0,
      Number.isFinite(min) ? min : -Infinity,
      Number.isFinite(max) ? max : Infinity
    );
    const upBtn = wrap.querySelector<HTMLButtonElement>('[data-stepper-dir="1"]');
    const downBtn = wrap.querySelector<HTMLButtonElement>(
      '[data-stepper-dir="-1"]'
    );
    const locked = input.disabled || bounds.locked;
    wrap.classList.toggle("is-locked", locked);
    if (upBtn) upBtn.disabled = locked || bounds.incDisabled;
    if (downBtn) downBtn.disabled = locked || bounds.decDisabled;
  }

  private bindPanelEvents(
    ct: CombatTargetingState,
    action: UnitCombatActionOption,
    serpentMoonMaxSin: 0 | 2 | 4 | 6,
    sinCtx: {
      attackerSinDonors: ReturnType<typeof getEligibleSinDonors>;
      spellBaseSinCost: number;
      activeBlackHeartSin: number;
      activeBloodMagicSin: number;
      totalAttackerSinCost: number;
      maxAttackerSinCost: number;
      defenderSinDonors: ReturnType<typeof getEligibleSinDonors>;
      activeSerpentSin: number;
      oracleCloakActive: boolean;
    }
  ): void {
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-cbt-bi-tier]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextTier = Number(btn.dataset.cbtBiTier);
          if (nextTier !== 1 && nextTier !== 2 && nextTier !== 3) return;
          const prevTier = (action.sinCostFixed ?? 1) as 1 | 2 | 3;
          if (nextTier === prevTier) return;
          const nextRequired =
            nextTier + sinCtx.activeBlackHeartSin + sinCtx.activeBloodMagicSin;
          if (nextTier < prevTier) {
            const rec = reconcileSinDonorQueue(
              sinCtx.attackerSinDonors,
              nextRequired,
              this.attackerSinAlloc,
              this.attackerSinQueue.donorOrder,
              this.attackerSinQueue.autoFilledCount
            );
            this.attackerSinAlloc = rec.allocation;
            this.attackerSinQueue = {
              donorOrder: rec.donorOrder,
              autoFilledCount: rec.autoFilledCount,
            };
          } else {
            const topped = topUpDeltaSinQueue(
              sinCtx.attackerSinDonors,
              this.attackerSinAlloc,
              nextTier - prevTier,
              nextRequired,
              this.attackerSinQueue.donorOrder,
              this.attackerSinQueue.autoFilledCount
            );
            this.attackerSinAlloc = topped.allocation;
            this.attackerSinQueue = {
              donorOrder: topped.donorOrder,
              autoFilledCount: topped.autoFilledCount,
            };
          }
          this.attackerSinSeeded = true;
          this.store.patchCombatTargeting({
            actionKey: `spell:up_goetic_burninginferno:${nextTier}`,
            sinCost: nextTier,
          });
        });
      });
    if (sinCtx.totalAttackerSinCost > 0) {
      bindSinDonorChipEvents(this.panelEl, {
        groupKey: "cbt-atk-sin",
        donors: sinCtx.attackerSinDonors,
        cost: sinCtx.totalAttackerSinCost,
        maxSinCost: sinCtx.maxAttackerSinCost,
        sinCostStep: 1,
        currentAllocation: this.attackerSinAlloc,
        donorOrder: this.attackerSinQueue.donorOrder,
        autoFilledCount: this.attackerSinQueue.autoFilledCount,
        onAutoBumpRequiredCost: (newTotalCost, nextAlloc, nextQueue) => {
          const nextSpellTier = Math.max(
            1,
            Math.min(
              action.sinCostMax ?? 3,
              newTotalCost - sinCtx.activeBlackHeartSin - sinCtx.activeBloodMagicSin
            )
          );
          this.attackerSinAlloc = nextAlloc;
          if (nextQueue) this.attackerSinQueue = nextQueue;
          this.attackerSinSeeded = true;
          if (action.isBurningInferno || action.isRainingBlood) {
            this.store.patchCombatTargeting({
              actionKey: `spell:${action.sourceId}:${nextSpellTier}`,
              sinCost: nextSpellTier,
            });
          } else {
            this.render();
          }
        },
        onChange: (next, newCost, nextQueue) => {
          this.attackerSinAlloc = next;
          if (nextQueue) this.attackerSinQueue = nextQueue;
          if (newCost === undefined || newCost === sinCtx.totalAttackerSinCost) {
            this.render();
          }
        },
      });
    }
    if (sinCtx.activeSerpentSin > 0) {
      bindSinDonorChipEvents(this.panelEl, {
        groupKey: "cbt-def-serpent",
        donors: sinCtx.defenderSinDonors,
        cost: sinCtx.activeSerpentSin,
        currentAllocation: this.defenderSerpentSinAlloc,
        donorOrder: this.defenderSerpentSinQueue.donorOrder,
        autoFilledCount: this.defenderSerpentSinQueue.autoFilledCount,
        onChange: (next, _newCost, nextQueue) => {
          this.defenderSerpentSinAlloc = next;
          if (nextQueue) this.defenderSerpentSinQueue = nextQueue;
          this.render();
        },
      });
    }
    if (sinCtx.oracleCloakActive) {
      bindSinDonorChipEvents(this.panelEl, {
        groupKey: "cbt-def-oracle",
        donors: sinCtx.defenderSinDonors,
        cost: 3,
        currentAllocation: this.defenderOracleSinAlloc,
        donorOrder: this.defenderOracleSinQueue.donorOrder,
        autoFilledCount: this.defenderOracleSinQueue.autoFilledCount,
        onChange: (next, _newCost, nextQueue) => {
          this.defenderOracleSinAlloc = next;
          if (nextQueue) this.defenderOracleSinQueue = nextQueue;
          this.render();
        },
      });
    }
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-close-btn")
      ?.addEventListener("click", () => this.close());

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-focus-attacker-btn")
      ?.addEventListener("click", () => {
        this.store.selectEntity(
          { kind: "unit", id: ct.attackerId },
          { forceFocus: true }
        );
      });

    this.panelEl
      .querySelector<HTMLSelectElement>("#cbt-action-select")
      ?.addEventListener("change", (e) => {
        const nextKey = (e.target as HTMLSelectElement).value;
        if (nextKey.startsWith("special:")) {
          const nextSpecialId = nextKey.slice(
            "special:".length
          ) as UnitSpecialActionKey;
          this.openSpecialActionsForUnit(ct.attackerId, nextSpecialId);
          return;
        }
        const state = this.store.getState();
        const ruleset = this.store.getRuleset();
        const ignoreLocks = state.activeActivation?.unitId !== ct.attackerId;
        const nextAct = filterCombatActionsForMenuGroup(
          extractUnitCombatActions(state, ruleset, ct.attackerId, {
            freeStrikeOnly: ct.actionMode === "free_strike",
            ignoreActivationLocks: ignoreLocks,
          }),
          ct.menuGroup ?? "all"
        ).find((a) => a.actionKey === nextKey);
        if (!nextAct) return;
        this.resetTogglesForNewAction();
        const defaultGround = shouldDefaultGroundTargetMode(nextAct);
        this.store.setCombatTargeting({
          attackerId: ct.attackerId,
          actionMode: nextAct.actionMode,
          actionKey: nextAct.actionKey,
          menuGroup: ct.menuGroup,
          isOffHand: nextAct.isOffHand,
          sinCost: nextAct.sinCostFixed,
          groundTargetMode: defaultGround,
          lockedTargetUnitId: defaultGround ? null : ct.lockedTargetUnitId,
          lockedTargetPoint: null,
          lockedExtraTargetIds: [],
          subAttackIndex: 1,
          subAttackTotal: nextAct.subAttackCount,
        });
      });

    this.panelEl
      .querySelector<HTMLSelectElement>("#cbt-target-select")
      ?.addEventListener("change", (e) => {
        this.pendingManualLedgeChecks = [];
        const raw = (e.target as HTMLSelectElement).value || null;
        if (raw && raw.startsWith("marker:")) {
          const markerId = raw.slice("marker:".length);
          this.activeDeckUnitId = null;
          this.store.patchCombatTargeting({
            lockedTargetUnitId: null,
            lockedTargetPoint: null,
            lockedTargetMarkerId: markerId,
            groundTargetMode: false,
            lockedExtraTargetIds: [],
          });
          this.callbacks.onFocusRequested?.();
          return;
        }
        const val = raw;
        this.activeDeckUnitId = val;
        if (val) {
          this.store.selectEntity(
            { kind: "unit", id: val },
            { forceFocus: true }
          );
        }
        this.store.patchCombatTargeting({
          lockedTargetUnitId: val,
          lockedTargetPoint: null,
          lockedTargetMarkerId: null,
          groundTargetMode: false,
          lockedExtraTargetIds: [],
        });
        if (val) {
          this.callbacks.onFocusRequested?.();
        }
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-ground-mode-btn")
      ?.addEventListener("click", () => {
        if (!action.allowGroundPointTarget || action.isGrenade) return;
        const nextGround = !ct.groundTargetMode;
        this.store.patchCombatTargeting({
          groundTargetMode: nextGround,
          lockedTargetUnitId: nextGround ? null : ct.lockedTargetUnitId,
          lockedTargetPoint: nextGround ? ct.lockedTargetPoint : null,
          lockedTargetMarkerId: nextGround ? null : ct.lockedTargetMarkerId,
        });
      });

    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-cbt-extra-tgt]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.cbtExtraTgt;
          if (!uid) return;
          this.store.selectEntity(
            { kind: "unit", id: uid },
            { forceFocus: true }
          );
          const set = new Set(ct.lockedExtraTargetIds ?? []);
          if (set.has(uid)) set.delete(uid);
          else if (1 + set.size < action.maxTargetsCount) set.add(uid);
          this.store.patchCombatTargeting({ lockedExtraTargetIds: [...set] });
        });
      });

    const bindNum = (
      sel: string,
      apply: (val: number) => void
    ): void => {
      const el = this.panelEl.querySelector<HTMLInputElement>(sel);
      if (!el) return;
      this.syncStepperArrowStates(el);
      el.addEventListener("input", () => {
        this.syncStepperArrowStates(el);
      });
      el.addEventListener("change", () => {
        const min = readInputBoundAttr(el, "min");
        const max = readInputBoundAttr(el, "max");
        const parsed = Number.parseInt(el.value, 10);
        const clamped = computeDarkStepperBoundsState(
          Number.isFinite(parsed) ? parsed : 0,
          Number.isFinite(min) ? min : -999,
          Number.isFinite(max) ? max : 999
        ).clampedValue;
        apply(clamped);
        this.render();
      });
    };

    this.panelEl
      .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!targetId) return;
          const input = this.panelEl.querySelector<HTMLInputElement>(
            `#${targetId}`
          );
          if (!input || input.disabled) return;
          if (input.dataset.ptUid) {
            this.activeDeckUnitId = input.dataset.ptUid;
          }
          const min = readInputBoundAttr(input, "min");
          const max = readInputBoundAttr(input, "max");
          const step = readInputBoundAttr(input, "step");
          const cur = Number.parseFloat(input.value);
          const next = stepDarkStepperValue(
            Number.isFinite(cur) ? cur : 0,
            dir,
            Number.isFinite(min) ? min : -999,
            Number.isFinite(max) ? max : 999,
            Number.isFinite(step) && step > 0 ? step : 1
          );
          input.value = String(next);
          this.syncStepperArrowStates(input);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      });

    bindNum("#cbt-atk-bless", (v) => {
      this.toggles.attackerBlessingSpent = Math.max(0, v);
    });
    bindNum("#cbt-atk-blood", (v) => {
      const curState = this.store.getState();
      const curRuleset = this.store.getRuleset();
      const ctCur = this.store.getCombatTargeting();
      const atkProf = ctCur ? this.store.findUnitProfile(ctCur.attackerId) : undefined;
      const atkState = ctCur ? curState.units[ctCur.attackerId] : undefined;
      const isBloodBlocked =
        Boolean(atkProf) &&
        unitBlocksOpponentBloodSpendOnAttack(atkProf!, curRuleset.catalog, {
          isRangedAttack: action.isRangedAttack,
          isMeleeAttack: action.isMeleeAttack,
          actionMode: action.actionMode,
        });
      const maxAtkBlood =
        atkProf && atkState
          ? getOpponentSpendableSuccessRollPools({
              state: curState,
              profile: atkProf,
              uState: atkState,
              catalog: curRuleset.catalog,
              isMeleeAttack: action.isMeleeAttack,
              isBloodBlocked,
            }).bloodMax
          : Math.max(0, v);
      const oppSide = atkProf?.side === "south" ? "north" : "south";
      const oppOver =
        Boolean(atkProf) && sideHasOverindulgence(curState, curRuleset.catalog, oppSide);
      const prevVal = this.toggles.attackerBloodSpentByOpponent ?? 0;
      if (oppOver && v < prevVal) {
        this.toggles.attackerBloodSpentByOpponent = 0;
      } else {
        this.toggles.attackerBloodSpentByOpponent = clampOverindulgenceEnemyBloodSpend(
          v,
          maxAtkBlood,
          oppOver
        );
      }
    });
    bindNum("#cbt-atk-infect", (v) => {
      const curState = this.store.getState();
      const curRuleset = this.store.getRuleset();
      const ctCur = this.store.getCombatTargeting();
      const atkProf = ctCur ? this.store.findUnitProfile(ctCur.attackerId) : undefined;
      const atkState = ctCur ? curState.units[ctCur.attackerId] : undefined;
      const maxAtkInfect =
        atkProf && atkState
          ? getOpponentSpendableSuccessRollPools({
              state: curState,
              profile: atkProf,
              uState: atkState,
              catalog: curRuleset.catalog,
              isMeleeAttack: action.isMeleeAttack,
            }).infectionMax
          : Math.max(0, v);
      this.toggles.attackerInfectionSpentByOpponent = Math.max(
        0,
        Math.min(maxAtkInfect, v)
      );
    });
    bindNum("#cbt-man-actd", (v) => {
      this.toggles.manualActionDiceMod = v;
    });
    bindNum("#cbt-mortal-cnt", (v) => {
      this.mortalSufferingCount = Math.max(0, v);
    });
    bindNum("#cbt-perv-cnt", (v) => {
      this.perversionStripCount = Math.max(0, v);
    });
    bindNum("#cbt-pull-dist", (v) => {
      this.tormentorPullInches = Math.max(0, Math.min(12, v));
    });
    bindNum("#cbt-scatter-deg", (v) => {
      this.scatterAngleDeg = ((v % 360) + 360) % 360;
    });

    // Bind per-target row hover/click so ANY interaction syncs the stacked XcomHoverCard front card live
    this.panelEl
      .querySelectorAll<HTMLElement>("[data-cbt-target-row]")
      .forEach((row) => {
        const uid = row.dataset.cbtTargetRow;
        if (!uid) return;
        row.addEventListener("pointerenter", () => {
          this.setActiveDeckUnitId(uid);
        });
        row.addEventListener("mouseenter", () => {
          this.setActiveDeckUnitId(uid);
        });
        row.addEventListener("click", () => {
          this.setActiveDeckUnitId(uid);
        });
      });

    // Bind per-target injury steppers (`Blood /N`, `Bless /N`, `±InjD`, `±Flat`)
    this.panelEl
      .querySelectorAll<HTMLInputElement>("input[data-pt-uid][data-pt-field]")
      .forEach((el) => {
        const uid = el.dataset.ptUid;
        const field = el.dataset.ptField as
          | "spendTargetBlood"
          | "spendTargetInfection"
          | "spendTargetBlessings"
          | "manualInjuryDiceMod"
          | "manualFlatInjuryMod"
          | undefined;
        if (!uid || !field) return;
        this.syncStepperArrowStates(el);
        el.addEventListener("focus", () => {
          this.setActiveDeckUnitId(uid);
        });
        el.addEventListener("input", () => {
          this.syncStepperArrowStates(el);
          this.setActiveDeckUnitId(uid);
        });
        el.addEventListener("change", () => {
          const min = readInputBoundAttr(el, "min");
          const max = readInputBoundAttr(el, "max");
          const parsed = Number.parseInt(el.value, 10);
          const clamped = computeDarkStepperBoundsState(
            Number.isFinite(parsed) ? parsed : 0,
            Number.isFinite(min) ? min : -999,
            Number.isFinite(max) ? max : 999
          ).clampedValue;
          const prev = this.perTargetModifiers[uid] ?? {};
          let nextVal = clamped;
          if (field === "spendTargetBlood") {
            const curState = this.store.getState();
            const curRuleset = this.store.getRuleset();
            const ctCur = this.store.getCombatTargeting();
            const atkProf = ctCur ? this.store.findUnitProfile(ctCur.attackerId) : undefined;
            const tgtProf = this.store.findUnitProfile(uid);
            const atkOver =
              Boolean(atkProf && tgtProf && tgtProf.side !== atkProf.side) &&
              sideHasOverindulgence(curState, curRuleset.catalog, atkProf!.side, atkProf);
            if (atkOver) {
              const prevBlood = prev.spendTargetBlood ?? 0;
              if (nextVal < prevBlood && !prev.useBloodbath) {
                nextVal = 0;
              } else if (nextVal >= 1 || prev.useBloodbath) {
                nextVal = Number.isFinite(max) ? max : nextVal;
              }
            }
          }
          this.perTargetModifiers[uid] = {
            ...prev,
            [field]: nextVal,
          };
          this.activeDeckUnitId = uid;
          this.render();
        });
      });

    // Bind per-target Bloodbath toggles
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-pt-bloodbath]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.ptBloodbath;
          if (!uid || btn.disabled) return;
          const prev = this.perTargetModifiers[uid] ?? {};
          const nextBb = !prev.useBloodbath;
          const nextMod: PerTargetInjuryModifiers = {
            ...prev,
            useBloodbath: nextBb,
          };
          if (nextBb) {
            const curState = this.store.getState();
            const curRuleset = this.store.getRuleset();
            const ctCur = this.store.getCombatTargeting();
            const atkProf = ctCur ? this.store.findUnitProfile(ctCur.attackerId) : undefined;
            const tgtProf = this.store.findUnitProfile(uid);
            const tgtState = curState.units[uid];
            if (
              atkProf &&
              tgtProf &&
              tgtState &&
              tgtProf.side !== atkProf.side &&
              sideHasOverindulgence(curState, curRuleset.catalog, atkProf.side, atkProf)
            ) {
              const bgDisc = getBlackGrailBloodbathDiscount(atkProf, curRuleset.catalog);
              const bbCost = getBloodbathMarkerCost(tgtState.flags.includes("down"), bgDisc);
              const pool = getTargetInjuryMarkerPool(
                tgtProf,
                tgtState,
                curRuleset.catalog,
                bbCost,
                true
              );
              nextMod.spendTargetBlood = pool.maxExtraBloodDice;
            }
          }
          this.perTargetModifiers[uid] = nextMod;
          this.activeDeckUnitId = uid;
          this.render();
        });
      });

    this.panelEl
      .querySelector<HTMLSelectElement>("#cbt-mortal-rec")
      ?.addEventListener("change", (e) => {
        this.mortalSufferingRecipientId = (e.target as HTMLSelectElement).value;
      });

    const bindSubIdx = ct.subAttackIndex ?? 1;
    const multiShotModeLocked = bindSubIdx > 1;
    const maulModeLocked =
      bindSubIdx > 1 ||
      (action.isTenderiserMaul &&
        getLockedTenderiserMaulState(this.store.getState(), ct.attackerId)
          .lockedMode !== null);

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-bow")
      ?.addEventListener("click", () => {
        if (multiShotModeLocked) return;
        this.toggles.bowOfLetheMode =
          (this.toggles.bowOfLetheMode ?? "injury_dice") === "injury_dice"
            ? "ignore_armour"
            : "injury_dice";
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-maul")
      ?.addEventListener("click", () => {
        if (maulModeLocked) return;
        this.toggles.tenderiserMaulMode =
          (this.toggles.tenderiserMaulMode ?? "crushing") === "crushing"
            ? "swinging"
            : "crushing";
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-excruciate")
      ?.addEventListener("click", () => {
        if (multiShotModeLocked) return;
        this.toggles.useExcruciate = !this.toggles.useExcruciate;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-overcharge")
      ?.addEventListener("click", () => {
        if (multiShotModeLocked) return;
        this.toggles.usePuntGunOvercharge = !this.toggles.usePuntGunOvercharge;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-fullauto")
      ?.addEventListener("click", () => {
        if (multiShotModeLocked) return;
        this.toggles.useAutocannonFullAuto = !this.toggles.useAutocannonFullAuto;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-blackheart")
      ?.addEventListener("click", () => {
        const nextOn = !this.toggles.useBlackHeart;
        this.toggles.useBlackHeart = nextOn;
        const nextTotal =
          sinCtx.spellBaseSinCost +
          (nextOn ? 1 : 0) +
          sinCtx.activeBloodMagicSin;
        if (nextOn) {
          if (!this.attackerSinSeeded) {
            const seeded = seedFrontlineSinQueue(
              sinCtx.attackerSinDonors,
              nextTotal
            );
            this.attackerSinAlloc = seeded.allocation;
            this.attackerSinQueue = {
              donorOrder: seeded.donorOrder,
              autoFilledCount: seeded.autoFilledCount,
            };
            this.attackerSinSeeded = true;
          } else {
            const topped = topUpDeltaSinQueue(
              sinCtx.attackerSinDonors,
              this.attackerSinAlloc,
              1,
              nextTotal,
              this.attackerSinQueue.donorOrder,
              this.attackerSinQueue.autoFilledCount
            );
            this.attackerSinAlloc = topped.allocation;
            this.attackerSinQueue = {
              donorOrder: topped.donorOrder,
              autoFilledCount: topped.autoFilledCount,
            };
          }
        } else {
          const rec = reconcileSinDonorQueue(
            sinCtx.attackerSinDonors,
            nextTotal,
            this.attackerSinAlloc,
            this.attackerSinQueue.donorOrder,
            this.attackerSinQueue.autoFilledCount
          );
          this.attackerSinAlloc = rec.allocation;
          this.attackerSinQueue = {
            donorOrder: rec.donorOrder,
            autoFilledCount: rec.autoFilledCount,
          };
          if (nextTotal === 0) this.attackerSinSeeded = false;
        }
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-bloodmagic")
      ?.addEventListener("click", () => {
        const nextOn = !this.toggles.useBloodMagic;
        this.toggles.useBloodMagic = nextOn;
        const nextTotal =
          sinCtx.spellBaseSinCost +
          sinCtx.activeBlackHeartSin +
          (nextOn ? 1 : 0);
        if (nextOn) {
          if (!this.attackerSinSeeded) {
            const seeded = seedFrontlineSinQueue(
              sinCtx.attackerSinDonors,
              nextTotal
            );
            this.attackerSinAlloc = seeded.allocation;
            this.attackerSinQueue = {
              donorOrder: seeded.donorOrder,
              autoFilledCount: seeded.autoFilledCount,
            };
            this.attackerSinSeeded = true;
          } else {
            const topped = topUpDeltaSinQueue(
              sinCtx.attackerSinDonors,
              this.attackerSinAlloc,
              1,
              nextTotal,
              this.attackerSinQueue.donorOrder,
              this.attackerSinQueue.autoFilledCount
            );
            this.attackerSinAlloc = topped.allocation;
            this.attackerSinQueue = {
              donorOrder: topped.donorOrder,
              autoFilledCount: topped.autoFilledCount,
            };
          }
        } else {
          const rec = reconcileSinDonorQueue(
            sinCtx.attackerSinDonors,
            nextTotal,
            this.attackerSinAlloc,
            this.attackerSinQueue.donorOrder,
            this.attackerSinQueue.autoFilledCount
          );
          this.attackerSinAlloc = rec.allocation;
          this.attackerSinQueue = {
            donorOrder: rec.donorOrder,
            autoFilledCount: rec.autoFilledCount,
          };
          if (nextTotal === 0) this.attackerSinSeeded = false;
        }
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-taedium")
      ?.addEventListener("click", () => {
        this.toggles.useTaediumRisky = !this.toggles.useTaediumRisky;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-serpent")
      ?.addEventListener("click", () => {
        const cur = this.toggles.serpentMoonSinSpent ?? 0;
        const next = (cur + 2 > serpentMoonMaxSin ? 0 : cur + 2) as
          | 0
          | 2
          | 4
          | 6;
        this.toggles.serpentMoonSinSpent = next;
        if (next === 0) {
          this.defenderSerpentSinAlloc = {};
          this.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
          this.defenderSerpentSinSeeded = false;
        } else if (!this.defenderSerpentSinSeeded) {
          const seeded = seedFrontlineSinQueue(sinCtx.defenderSinDonors, next);
          this.defenderSerpentSinAlloc = seeded.allocation;
          this.defenderSerpentSinQueue = {
            donorOrder: seeded.donorOrder,
            autoFilledCount: seeded.autoFilledCount,
          };
          this.defenderSerpentSinSeeded = true;
        } else {
          const topped = topUpDeltaSinQueue(
            sinCtx.defenderSinDonors,
            this.defenderSerpentSinAlloc,
            Math.max(0, next - cur),
            next,
            this.defenderSerpentSinQueue.donorOrder,
            this.defenderSerpentSinQueue.autoFilledCount
          );
          this.defenderSerpentSinAlloc = topped.allocation;
          this.defenderSerpentSinQueue = {
            donorOrder: topped.donorOrder,
            autoFilledCount: topped.autoFilledCount,
          };
        }
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-oracle")
      ?.addEventListener("click", () => {
        const nextOn = !this.oracleBeastCloakUsed;
        this.oracleBeastCloakUsed = nextOn;
        if (nextOn) {
          const seeded = seedFrontlineSinQueue(sinCtx.defenderSinDonors, 3);
          this.defenderOracleSinAlloc = seeded.allocation;
          this.defenderOracleSinQueue = {
            donorOrder: seeded.donorOrder,
            autoFilledCount: seeded.autoFilledCount,
          };
          this.defenderOracleSinSeeded = true;
        } else {
          this.defenderOracleSinAlloc = {};
          this.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
          this.defenderOracleSinSeeded = false;
        }
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-ironmaiden")
      ?.addEventListener("click", () => {
        this.toggles.ironMaidenCrushedInside =
          !this.toggles.ironMaidenCrushedInside;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-tog-naamahrite")
      ?.addEventListener("click", () => {
        this.toggles.naamahriteOpponentIgnoreArmour =
          !this.toggles.naamahriteOpponentIgnoreArmour;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-toggle-manual")
      ?.addEventListener("click", () => {
        this.showManualDiceInputs = !this.showManualDiceInputs;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-man-act-csv")
      ?.addEventListener("input", (e) => {
        this.manualActionDiceText = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-man-inj-csv")
      ?.addEventListener("input", (e) => {
        this.manualInjuryDiceText = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-man-red-csv")
      ?.addEventListener("input", (e) => {
        this.manualRedirectDieText = (e.target as HTMLInputElement).value;
      });

    this.panelEl
      .querySelectorAll<HTMLInputElement>("[data-cbt-ledge-save]")
      .forEach((inp) => {
        inp.addEventListener("input", () => {
          const uid = inp.dataset.cbtLedgeSave;
          if (uid) this.manualLedgeSaveByUnit[uid] = inp.value;
        });
      });

    this.panelEl
      .querySelectorAll<HTMLInputElement>("[data-cbt-ledge-inj]")
      .forEach((inp) => {
        inp.addEventListener("input", () => {
          const uid = inp.dataset.cbtLedgeInj;
          if (uid) this.manualLedgeFallInjByUnit[uid] = inp.value;
        });
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-execute-btn")
      ?.addEventListener("click", () => this.handleResolveAttack());
  }

  private renderSpecialActionsBar(): void {
    const attackerId = this.specialActionsAttackerId;
    if (!attackerId) {
      this.panelEl.classList.add("hidden");
      return;
    }
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const attacker = this.store.findUnitProfile(attackerId);
    const atkState = state.units[attackerId];
    if (!attacker || !atkState || isUnitNonBlocking(atkState, ruleset.statusFlags)) {
      this.specialActionsAttackerId = null;
      this.panelEl.classList.add("hidden");
      return;
    }

    const options = extractUnitSpecialActions(state, ruleset, attackerId);
    if (options.length === 0) {
      this.specialActionsAttackerId = null;
      this.panelEl.classList.add("hidden");
      return;
    }

    const chosen: UnitSpecialActionOption =
      options.find((o) => o.actionId === this.specialActionSelectedId) ??
      options.find((o) => o.enabled) ??
      options[0];
    this.specialActionSelectedId = chosen.actionId;

    if (chosen.dispatchKind === "combat_torture") {
      this.openSpecialActionsForUnit(attackerId, "torture");
      return;
    }
    if (chosen.dispatchKind === "combat_trample") {
      this.openSpecialActionsForUnit(attackerId, "trample");
      return;
    }

    if (
      chosen.targetKind !== "self" &&
      (!this.specialActionTargetId ||
        !chosen.legalTargets.some((t) => t.unitId === this.specialActionTargetId))
    ) {
      this.specialActionTargetId = chosen.legalTargets[0]?.unitId ?? null;
    }
    if (chosen.targetKind === "self") {
      this.specialActionTargetId = null;
    }

    const spOppSide: "south" | "north" =
      attacker.side === "south" ? "north" : "south";
    const spOpponentIsHuman =
      resolveSideController(state, spOppSide) === "human";
    const atkBlessMax = atkState.markers.blessing ?? 0;
    const spAtkPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: attacker,
      uState: atkState,
      catalog: ruleset.catalog,
      isMeleeAttack: chosen.actionId === "grind_to_dust",
    });
    const atkBloodMax = spOpponentIsHuman ? spAtkPools.bloodMax : 0;
    const atkInfectMax = spOpponentIsHuman ? spAtkPools.infectionMax : 0;
    this.specialActionBlessSpent = Math.max(
      0,
      Math.min(atkBlessMax, this.specialActionBlessSpent)
    );
    this.specialActionBloodSpent = Math.max(
      0,
      Math.min(atkBloodMax, this.specialActionBloodSpent)
    );
    this.specialActionInfectionSpent = Math.max(
      0,
      Math.min(atkInfectMax, this.specialActionInfectionSpent)
    );
    this.specialActionManualMod = Math.max(
      -6,
      Math.min(6, this.specialActionManualMod)
    );

    const preview = previewUnitSpecialActionRoll({
      state,
      ruleset,
      unitId: attackerId,
      option: chosen,
      targetUnitId: this.specialActionTargetId,
      attackerBlessingSpent: this.specialActionBlessSpent,
      attackerBloodSpentByOpponent: this.specialActionBloodSpent,
      attackerInfectionSpentByOpponent: this.specialActionInfectionSpent,
      manualActionDiceMod: this.specialActionManualMod,
    });

    const sel = this.store.getSelection();
    const isAttackerInspected =
      sel?.kind === "unit" && sel.id === attacker.id;
    const hasUnholyTrinket =
      chosen.requiresRoll &&
      chosen.isRisky &&
      unitHasUnholyTrinket(attacker, atkState, ruleset.catalog);

    const actionSelectOptionsHtml = options
      .map(
        (opt) =>
          `<option value="${escapeHtml(opt.actionId)}" ${
            opt.actionId === chosen.actionId ? "selected" : ""
          }>${escapeHtml(opt.dropdownLabel)}${
            opt.usedThisActivation
              ? " [Used]"
              : !opt.enabled && opt.lockReason
              ? ` [${escapeHtml(opt.lockReason)}]`
              : ""
          }</option>`
      )
      .join("");

    const targetControlHtml =
      chosen.targetKind === "self"
        ? `<span class="cbt-bar-status-pill is-info" title="${escapeHtml(
            chosen.summary
          )}">✦ Self / Aura</span>`
        : chosen.legalTargets.length === 0
        ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
            chosen.lockReason ?? "No legal targets in range"
          )}">⛔ No Legal Target</span>`
        : `
          <select id="cbt-sp-target-select" class="field-input compact-select cbt-bar-target-select" title="Select legal target for ${escapeHtml(
            chosen.name
          )}">
            ${chosen.legalTargets
              .map(
                (t) =>
                  `<option value="${escapeHtml(t.unitId)}" ${
                    t.unitId === this.specialActionTargetId ? "selected" : ""
                  }>[${escapeHtml(t.code)}] ${escapeHtml(t.name)}${
                    t.isSelf ? " (Self)" : ` (${t.gapInches.toFixed(1)}")`
                  }${t.isDown ? " ↓" : ""}${
                    t.blood > 0 ? ` 🩸${t.blood}` : ""
                  }${
                    chosen.actionId === "price_of_greed"
                      ? ` [Arm ${t.armourFlat}]`
                      : ""
                  }</option>`
              )
              .join("")}
          </select>
        `;

    const treatToggleHtml = "";

    const isLocked =
      !chosen.enabled ||
      Boolean(chosen.lockReason) ||
      (chosen.targetKind !== "self" && !this.specialActionTargetId);
    const canExecute = !isLocked;

    const oddsPills: string[] = [];
    if (!chosen.enabled || Boolean(chosen.lockReason)) {
      const lockText = chosen.lockReason ?? "Action currently unavailable";
      oddsPills.push(
        `<span class="cbt-bar-status-pill is-warn" data-sp-lock-reason title="${escapeHtml(
          lockText
        )}">⛔ ${escapeHtml(lockText)}</span>`
      );
    } else if (!preview.requiresRoll) {
      oddsPills.push(
        `<span class="cbt-bar-status-pill is-good">✦ Auto (No Roll)</span>`
      );
    } else {
      const modStr =
        preview.effectiveDiceMod > 0
          ? `+${preview.effectiveDiceMod}D`
          : `${preview.effectiveDiceMod}D`;
      oddsPills.push(
        `<span class="cbt-bar-status-pill is-good" title="${escapeHtml(
          preview.modifierBadges.join(" • ") || "Action Success Roll"
        )}">🎲 ${modStr} • Pass ${formatOddsPercent(preview.hitProb)}${
          preview.critProb > 0
            ? ` • Crit ${formatOddsPercent(preview.critProb)}`
            : ""
        }</span>`
      );
      if (preview.riskyEndProb > 0) {
        oddsPills.push(
          `<span class="cbt-bar-status-pill is-caution" title="RISKY Action: failure ends Activation immediately">⚡ Risky End ${formatOddsPercent(
            preview.riskyEndProb
          )}</span>`
        );
      }
      if (preview.priceOfGreedInjury) {
        const pog = preview.priceOfGreedInjury;
        oddsPills.push(
          `<span class="cbt-bar-status-pill is-info" title="Price of Greed vs [${escapeHtml(
            pog.targetCode
          )}]: +${pog.normalBonusDice} InjD (+${pog.critBonusDice} on Crit), Armour ${
            pog.armourFlat
          }">💰 Down ${formatOddsPercent(pog.downProb)} • OoA ${formatOddsPercent(
            pog.outOfActionProb
          )}</span>`
        );
      }
    }

    const executeCtaText = chosen.requiresRoll
      ? `🎲 Resolve ${escapeHtml(chosen.shortLabel)}`
      : `✦ Apply ${escapeHtml(chosen.shortLabel)}`;

    const row2Html = chosen.requiresRoll
      ? `
        <div class="cbt-bar-row cbt-bar-row-2">
          <div class="cbt-bar-step-group">
            <div class="cbt-bar-stepper-cell" title="Spend a friendly Blessing Marker for +1D on this Action roll (max ${atkBlessMax})">
              <span class="cbt-bar-lbl">✦ Blessing (+1D) <em>/${atkBlessMax}</em></span>
              ${renderDarkStepperHtml({
                id: "cbt-sp-bless",
                min: 0,
                max: atkBlessMax,
                value: this.specialActionBlessSpent,
                title: "Spend friendly Blessing Markers (+1D each)",
              })}
            </div>
            ${
              spOpponentIsHuman
                ? `
                  <div class="opp-spend-group" data-opp-spend-group="special" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                    <span class="opp-spend-tag">Opponent:</span>
                    <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkBloodMax})">
                      <span class="cbt-bar-lbl">🩸 Blood (-1D) <em>/${atkBloodMax}</em></span>
                      ${renderDarkStepperHtml({
                        id: "cbt-sp-blood",
                        min: 0,
                        max: atkBloodMax,
                        value: this.specialActionBloodSpent,
                        title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                      })}
                    </div>
                    ${
                      atkInfectMax > 0
                        ? `
                          <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${atkInfectMax})">
                            <span class="cbt-bar-lbl">☣ Infect (-1D) <em>/${atkInfectMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-sp-infect",
                              min: 0,
                              max: atkInfectMax,
                              value: this.specialActionInfectionSpent,
                              title: "Opposing player only: spend markers on the acting model for -1 DICE each",
                            })}
                          </div>
                        `
                        : ""
                    }
                  </div>
                `
                : ""
            }
            <div class="cbt-bar-stepper-cell" title="Manual Action ±DICE">
              <span class="cbt-bar-lbl">±ActD</span>
              ${renderDarkStepperHtml({
                id: "cbt-sp-mod",
                min: -6,
                max: 6,
                value: this.specialActionManualMod,
                title: "Manual Action ±DICE",
              })}
            </div>
          </div>
          ${
            hasUnholyTrinket
              ? `<button type="button" id="cbt-sp-trinket" class="mini-chip ${
                  this.specialActionUseUnholyTrinket ? "active" : ""
                }" title="Spend Unholy Trinket on Risky failure to keep Activation open">🧿 Unholy Trinket</button>`
              : ""
          }
          <span class="rs-micro-hint">${escapeHtml(chosen.summary)}</span>
        </div>
      `
      : `
        <div class="cbt-bar-row cbt-bar-row-2">
          <span class="rs-micro-hint">${escapeHtml(chosen.summary)}</span>
        </div>
      `;

    const physStripHtml =
      chosen.requiresRoll && this.specialActionShowManual
        ? `
          <div class="cbt-bar-substrip cbt-bar-phys-strip">
            <span class="cbt-bar-lbl">🎲 Physical D6s</span>
            <input type="text" id="cbt-sp-man-act" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
              this.specialActionManualDiceText
            )}" />
            ${
              chosen.supportsInjuryRoll
                ? `<input type="text" id="cbt-sp-man-inj" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,4)" value="${escapeHtml(
                    this.specialActionManualInjText
                  )}" />`
                : ""
            }
            ${
              chosen.supportsManualD3
                ? `<input type="text" id="cbt-sp-man-d3" class="field-input compact-input cbt-num cbt-bar-red-input" placeholder="D3 (1-3)" value="${escapeHtml(
                    this.specialActionManualD3Text
                  )}" title="Optional physical D3 heal roll (1–3)" />`
                : ""
            }
          </div>
        `
        : "";

    this.panelEl.innerHTML = `
      <div class="cbt-bar-row cbt-bar-row-1">
        <button
          type="button"
          id="cbt-sp-focus-attacker"
          class="act-code-badge clickable-unit-badge side-${attacker.side} ${
      isAttackerInspected ? "is-inspected" : ""
    }"
          data-no-drag
          title="Click to inspect [${escapeHtml(attacker.code)}] ${escapeHtml(
      attacker.name
    )} in Right Sidebar"
        >★ ${escapeHtml(attacker.code)}</button>
        <select id="cbt-sp-action-select" class="field-input compact-select cbt-bar-weapon-select" title="Choose Special ACTION">
          ${actionSelectOptionsHtml}
        </select>
        ${
          chosen.sourceLabel
            ? `<span class="cbt-source-pill" data-cbt-action-source="${escapeHtml(
                chosen.sourceLabel
              )}" title="Granted by ${escapeHtml(
                chosen.sourceLabel
              )}">via ${escapeHtml(chosen.sourceLabel)}</span>`
            : ""
        }
        <span class="cbt-bar-arrow" aria-hidden="true">→</span>
        ${targetControlHtml}
        ${treatToggleHtml}
        ${oddsPills.join("")}
        ${
          chosen.requiresRoll
            ? `<button type="button" id="cbt-sp-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
                this.specialActionShowManual ? "primary-mini" : ""
              }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>`
            : ""
        }
        <div class="cbt-bar-row1-right">
          <button type="button" id="cbt-sp-execute-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta${
            !canExecute ? " is-disabled" : ""
          }"${
            !canExecute
              ? ` disabled title="${escapeHtml(
                  chosen.lockReason ?? "Action currently unavailable"
                )}"`
              : ""
          }>${executeCtaText}</button>
          <button type="button" id="cbt-sp-close-btn" class="mini-btn cbt-bar-close-btn" title="Close Actions Bar (Esc)">✕</button>
        </div>
      </div>
      ${row2Html}
      ${physStripHtml}
    `;

    this.panelEl.classList.remove("hidden");

    // Bind special actions bar events
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-sp-close-btn")
      ?.addEventListener("click", () => this.close());

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-sp-focus-attacker")
      ?.addEventListener("click", () => {
        this.store.selectEntity(
          { kind: "unit", id: attackerId },
          { forceFocus: true }
        );
      });

    this.panelEl
      .querySelector<HTMLSelectElement>("#cbt-sp-action-select")
      ?.addEventListener("change", (e) => {
        const nextId = (e.target as HTMLSelectElement)
          .value as UnitSpecialActionKey;
        this.openSpecialActionsForUnit(attackerId, nextId);
      });

    this.panelEl
      .querySelector<HTMLSelectElement>("#cbt-sp-target-select")
      ?.addEventListener("change", (e) => {
        this.specialActionTargetId =
          (e.target as HTMLSelectElement).value || null;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-sp-trinket")
      ?.addEventListener("click", () => {
        this.specialActionUseUnholyTrinket =
          !this.specialActionUseUnholyTrinket;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-sp-toggle-manual")
      ?.addEventListener("click", () => {
        this.specialActionShowManual = !this.specialActionShowManual;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-bless")
      ?.addEventListener("change", (e) => {
        this.specialActionBlessSpent = Math.max(
          0,
          Math.min(
            atkBlessMax,
            Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
          )
        );
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-blood")
      ?.addEventListener("change", (e) => {
        this.specialActionBloodSpent = Math.max(
          0,
          Math.min(
            atkBloodMax,
            Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
          )
        );
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-infect")
      ?.addEventListener("change", (e) => {
        this.specialActionInfectionSpent = Math.max(
          0,
          Math.min(
            atkInfectMax,
            Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
          )
        );
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-mod")
      ?.addEventListener("change", (e) => {
        this.specialActionManualMod = Math.max(
          -6,
          Math.min(
            6,
            Number.parseInt((e.target as HTMLInputElement).value, 10) || 0
          )
        );
        this.render();
      });

    this.panelEl
      .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!targetId) return;
          const input = this.panelEl.querySelector<HTMLInputElement>(
            `#${targetId}`
          );
          if (!input || input.disabled) return;
          const min = readInputBoundAttr(input, "min");
          const max = readInputBoundAttr(input, "max");
          const step = readInputBoundAttr(input, "step");
          const cur = Number.parseFloat(input.value);
          const next = stepDarkStepperValue(
            Number.isFinite(cur) ? cur : 0,
            dir,
            min,
            max,
            step
          );
          if (next === cur) return;
          input.value = String(next);
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      });

    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-man-act")
      ?.addEventListener("input", (e) => {
        this.specialActionManualDiceText = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-man-inj")
      ?.addEventListener("input", (e) => {
        this.specialActionManualInjText = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-sp-man-d3")
      ?.addEventListener("input", (e) => {
        this.specialActionManualD3Text = (e.target as HTMLInputElement).value;
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-sp-execute-btn")
      ?.addEventListener("click", () =>
        this.executeSelectedSpecialAction(attacker.side, attackerId, chosen)
      );
  }

  private executeSelectedSpecialAction(
    side: "south" | "north",
    attackerId: string,
    chosen: UnitSpecialActionOption
  ): void {
    if (this.checkHumanDispatchLock().locked) return;
    this.callbacks.onBeforeHumanAction?.();
    if (!chosen.enabled || Boolean(chosen.lockReason)) {
      this.callbacks.onToast(
        `⛔ ${chosen.lockReason ?? "Action currently unavailable."}`,
        "error"
      );
      return;
    }
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    if (chosen.dispatchKind === "break_vessel") {
      const res = applyMatchAction(
        state,
        { type: "break_vessel", side, unitId: attackerId },
        ruleset
      );
      if (!res.ok) {
        this.callbacks.onToast(`⛔ ${res.reason}`, "error");
        return;
      }
      this.store.replaceMatchState(res.state);
      this.specialActionsAttackerId = null;
      this.specialActionSelectedId = null;
      this.callbacks.onToast(`★ ${res.summary}`, "success");
      this.callbacks.onActionResolved?.();
      this.render();
      this.callbacks.onTogglesChanged?.();
      return;
    }

    if (chosen.dispatchKind !== "unit_special_action") return;

    const manualActionDice = this.specialActionShowManual
      ? parseManualDiceCsv(this.specialActionManualDiceText)
      : null;
    const manualInjuryDice = this.specialActionShowManual
      ? parseManualDiceCsv(this.specialActionManualInjText)
      : null;
    const parsedD3 = this.specialActionShowManual
      ? Number.parseInt(this.specialActionManualD3Text.trim(), 10)
      : Number.NaN;
    const manualD3Roll =
      Number.isFinite(parsedD3) && parsedD3 >= 1 && parsedD3 <= 3
        ? parsedD3
        : undefined;

    const res = applyMatchAction(
      state,
      {
        type: "unit_special_action",
        side,
        unitId: attackerId,
        actionId: chosen.actionId as Exclude<
          UnitSpecialActionKey,
          "torture" | "trample" | "break_vessel"
        >,
        ...(chosen.targetKind !== "self" && this.specialActionTargetId
          ? { targetUnitId: this.specialActionTargetId }
          : {}),
        ...(this.specialActionBlessSpent > 0
          ? { attackerBlessingSpent: this.specialActionBlessSpent }
          : {}),
        ...(this.specialActionBloodSpent > 0
          ? { attackerBloodSpentByOpponent: this.specialActionBloodSpent }
          : {}),
        attackerInfectionSpentByOpponent: this.specialActionInfectionSpent,
        ...(this.specialActionManualMod !== 0
          ? { manualActionDiceMod: this.specialActionManualMod }
          : {}),
        ...(manualActionDice ? { manualActionDice } : {}),
        ...(manualInjuryDice ? { manualInjuryDice } : {}),
        ...(manualD3Roll !== undefined ? { manualD3Roll } : {}),
        ...(this.specialActionUseUnholyTrinket
          ? { useUnholyTrinketOnFail: true }
          : {}),
      },
      ruleset
    );

    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason}`, "error");
      return;
    }

    this.store.replaceMatchState(res.state);
    this.specialActionBlessSpent = 0;
    this.specialActionBloodSpent = 0;
    this.specialActionInfectionSpent = 0;
    this.specialActionManualMod = 0;
    this.specialActionManualDiceText = "";
    this.specialActionManualInjText = "";
    this.specialActionManualD3Text = "";
    this.specialActionUseUnholyTrinket = false;

    const pendingAfter = getPendingSpecialChoice(res.state);
    if (pendingAfter) {
      this.specialActionsAttackerId = attackerId;
      this.callbacks.onToast(`★ ${res.summary}`, "info");
      this.render();
      this.callbacks.onTogglesChanged?.();
      return;
    }

    const remainingEnabled = extractUnitSpecialActions(
      res.state,
      ruleset,
      attackerId
    ).filter((o) => o.enabled);
    if (
      remainingEnabled.length === 0 ||
      res.state.activeActivation?.unitId !== attackerId
    ) {
      this.specialActionsAttackerId = null;
      this.specialActionSelectedId = null;
      this.specialActionTargetId = null;
    } else {
      this.specialActionSelectedId = remainingEnabled[0].actionId;
      this.specialActionTargetId =
        remainingEnabled[0].legalTargets[0]?.unitId ?? null;
    }

    const prevRollTopId = state.rollLog[0]?.id ?? null;
    const newRollTop = res.state.rollLog[0] ?? null;
    const specialRollFailed = Boolean(
      chosen.requiresRoll &&
        newRollTop &&
        newRollTop.id !== prevRollTopId &&
        newRollTop.mode === "action" &&
        newRollTop.outcome === "FAIL"
    );
    const specialEndedActivation =
      res.state.activeActivation?.unitId !== attackerId;

    if (specialRollFailed) {
      if (specialEndedActivation) {
        this.callbacks.onToast(`⚠ ${res.summary}`, "error");
      } else {
        this.callbacks.onToast(`★ ${res.summary}`, "warn");
      }
    } else {
      this.callbacks.onToast(`★ ${res.summary}`, "success");
    }
    this.callbacks.onActionResolved?.();
    this.render();
    this.callbacks.onTogglesChanged?.();
  }

  private renderPendingScatterBar(
    state: MatchState,
    pending: {
      reactionId: string;
      awaitingSide: "south" | "north";
      payload: PendingCombatScatterPayload;
    }
  ): void {
    const ruleset = this.store.getRuleset();
    const p = pending.payload;
    const fin = p.finalization;
    const ring = evaluateScatterRing({
      state,
      ruleset,
      attackerSide: fin.attackerSide,
      originPoint: p.originPoint,
      originalTargetUnitId: p.originalTargetUnitId,
      distanceInches: p.scatterDistanceInches,
      blastRadiusInches: p.blastRadiusInches,
      blastIgnoresLoS: p.blastIgnoresLoS,
    });
    const oppName = state.rosters[pending.awaitingSide].name || pending.awaitingSide;
    const attacker = this.store.findUnitProfile(fin.attackerId);

    this.panelEl.classList.remove("hidden");
    this.panelEl.classList.add("is-bottom-bar");
    this.panelEl.innerHTML = `
      <div class="cbt-scatter-bar" data-pending-combat-step="combat_scatter">
        <span class="cbt-step-badge is-scatter">💥 SCATTER • Rolled ${
          fin.actionKeptSum
        } → ${p.scatterDistanceInches}"</span>
        <span class="cbt-bar-status-pill is-info">${escapeHtml(
          attacker ? `[${attacker.code}] ${fin.shortLabel}` : fin.shortLabel
        )}</span>
        <span class="cbt-bar-status-pill ${
          ring.hasAnyLegalAngle ? "is-good" : "is-warn"
        }">${
          ring.hasAnyLegalAngle
            ? `${escapeHtml(oppName)}: click legal green arc on ${
                p.scatterDistanceInches
              }" ring`
            : `0 legal LoS points on ${p.scatterDistanceInches}" ring`
        }</span>
        <div class="cbt-bar-actions-right">
          <button
            type="button"
            id="cbt-scatter-autopick-btn"
            class="action-btn compact-btn"
            ${!ring.hasAnyLegalAngle ? "disabled" : ""}
            title="${
              ring.hasAnyLegalAngle
                ? "Automatically choose an opponent-favorable legal scatter angle"
                : "No legal LoS scatter angle exists"
            }"
          >🎯 Auto-Pick</button>
          <button
            type="button"
            id="cbt-scatter-miss-btn"
            class="${
              ring.hasAnyLegalAngle
                ? "mini-btn"
                : "action-btn dice-roll-btn compact-btn"
            }"
            ${ring.hasAnyLegalAngle ? "disabled" : ""}
            title="${
              ring.hasAnyLegalAngle
                ? 'Disabled: at least 1 legal LoS angle exists on the scatter ring (Rulebook p. 27)'
                : "0 legal LoS points exist — resolve Scatter as a Miss"
            }"
          >No Legal LoS Point (Miss)</button>
        </div>
      </div>
    `;

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-scatter-autopick-btn")
      ?.addEventListener("click", () => this.handleResolveScatter("auto_pick"));
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-scatter-miss-btn")
      ?.addEventListener("click", () =>
        this.handleResolveScatter("no_legal_miss")
      );
  }

  private renderPendingPreInjuryDrawer(
    state: MatchState,
    pending: {
      reactionId: string;
      awaitingSide: "south" | "north";
      payload: PendingCombatPreInjuryPayload;
    }
  ): void {
    const ruleset = this.store.getRuleset();
    const p = pending.payload;
    const fin = p.finalization;

    if (this.step2ReactionId !== pending.reactionId) {
      this.resetStep2Transient();
      this.step2ReactionId = pending.reactionId;
      this.step2BowOfLetheMode =
        fin.toggles.bowOfLetheMode ?? "injury_dice";
      if (p.manualInjuryDiceDefault && p.manualInjuryDiceDefault.length > 0) {
        this.step2ShowManualInjury = true;
        this.step2ManualInjuryCsv = p.manualInjuryDiceDefault.join(",");
      }
    }
    this.lastAffectedTargetIds = p.hitSlots.map((h) => h.unitId);
    if (
      !this.activeDeckUnitId ||
      !this.lastAffectedTargetIds.includes(this.activeDeckUnitId)
    ) {
      this.activeDeckUnitId = this.lastAffectedTargetIds[0] ?? null;
    }

    const attacker = this.store.findUnitProfile(fin.attackerId);
    const attackerState = state.units[fin.attackerId];
    const action = extractUnitCombatActions(state, ruleset, fin.attackerId, {
      freeStrikeOnly: fin.actionMode === "free_strike",
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);

    if (!attacker || !attackerState || !action) {
      this.panelEl.classList.add("hidden");
      return;
    }

    const isHumanAttacker = p.attackerController === "human";
    const bmDonors =
      isHumanAttacker && p.bloodMagicAvailable
        ? getEligibleSinDonors(state, ruleset, attacker.side, attacker.id)
        : [];
    let bmSinReady = true;
    let bmSinChipsHtml = "";
    if (isHumanAttacker && this.step2UseBloodMagic && p.bloodMagicAvailable) {
      if (!this.step2BloodMagicSeeded) {
        const seeded = seedFrontlineSinQueue(bmDonors, 1);
        this.step2BloodMagicSinAlloc = seeded.allocation;
        this.step2BloodMagicSinQueue = {
          donorOrder: seeded.donorOrder,
          autoFilledCount: seeded.autoFilledCount,
        };
        this.step2BloodMagicSeeded = true;
      } else {
        const rec = reconcileSinDonorQueue(
          bmDonors,
          1,
          this.step2BloodMagicSinAlloc,
          this.step2BloodMagicSinQueue.donorOrder,
          this.step2BloodMagicSinQueue.autoFilledCount
        );
        this.step2BloodMagicSinAlloc = rec.allocation;
        this.step2BloodMagicSinQueue = {
          donorOrder: rec.donorOrder,
          autoFilledCount: rec.autoFilledCount,
        };
      }
      bmSinReady = isSinAllocationComplete(
        bmDonors,
        1,
        this.step2BloodMagicSinAlloc
      );
      bmSinChipsHtml = renderSinDonorChipsHtml({
        groupKey: "cbt-step2-bm-sin",
        donors: bmDonors,
        cost: 1,
        allocation: this.step2BloodMagicSinAlloc,
        label: "Blood Magic (1 Sin)",
      });
    }

    const attackerFactionId = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      attacker
    );
    const attackerMetrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: attackerFactionId,
      profile: attacker,
    });
    const attackerKws = new Set(attackerMetrics.keywords);
    const attackerTokens = collectUnitTraitTokens(
      attacker,
      ruleset.catalog,
      attackerFactionId ?? undefined
    );
    const isLongRange =
      action.isRangedAttack &&
      !action.isPistolInMelee &&
      typeof action.rangeInches === "number" &&
      fin.rangeInches > action.rangeInches * 0.5 + 1e-4;
    const impactPoint =
      p.blastOutcome?.blastCenter ??
      fin.targetPoint ??
      (fin.effectiveTargetUnitId && state.units[fin.effectiveTargetUnitId]
        ? {
            x: state.units[fin.effectiveTargetUnitId]!.x,
            y: state.units[fin.effectiveTargetUnitId]!.y,
          }
        : null);

    const effUseBloodMagic = isHumanAttacker
      ? this.step2UseBloodMagic && p.bloodMagicAvailable
      : p.botAutoPlan.useBloodMagic;
    const effBowMode = isHumanAttacker
      ? p.bowOfLetheAvailable
        ? this.step2BowOfLetheMode
        : undefined
      : p.botAutoPlan.bowOfLetheMode;
    const effUseSurgical = isHumanAttacker
      ? this.step2UseSurgicalStrike && p.surgicalStrikeAvailable
      : p.botAutoPlan.useSurgicalStrike;
    const effUseVile = isHumanAttacker
      ? this.step2UseVileFerment && p.vileFermentAvailable
      : p.botAutoPlan.useVileFerment;

    const badgeClass =
      p.step1BadgeKind === "crit"
        ? "is-crit"
        : p.step1BadgeKind === "scatter"
        ? "is-scatter"
        : p.step1BadgeKind === "fumble"
        ? "is-fumble"
        : "is-hit";

    const abilitiesRowButtons = isHumanAttacker
      ? [
          p.bloodMagicAvailable
            ? `<button type="button" id="cbt-step2-bm" class="mini-chip ${
                this.step2UseBloodMagic ? "active" : ""
              }" title="Spend 1 Sin to add +1 INJURY DICE to all Injury Rolls for this attack">🩸 Blood Magic (1 Sin)</button>`
            : "",
          p.bowOfLetheAvailable
            ? `<div class="segmented-group" role="group" aria-label="Fell Arrows Mode">
                <button type="button" class="seg-btn ${
                  this.step2BowOfLetheMode === "injury_dice" ? "active" : ""
                }" data-step2-bow="injury_dice" title="Fell Arrows: +2 INJURY DICE">🏹 +2 InjD</button>
                <button type="button" class="seg-btn ${
                  this.step2BowOfLetheMode === "ignore_armour" ? "active" : ""
                }" data-step2-bow="ignore_armour" title="Fell Arrows: IGNORE ARMOUR">🏹 Ignore Armour</button>
              </div>`
            : "",
          p.surgicalStrikeAvailable
            ? `<button type="button" id="cbt-step2-surgical" class="mini-chip ${
                this.step2UseSurgicalStrike ? "active" : ""
              }" title="Once per Activation: grant IGNORE ARMOUR to this Melee Injury Roll">🗡 Surgical Strike (Ignore Armour)</button>`
            : "",
          p.vileFermentAvailable
            ? `<button type="button" id="cbt-step2-vile" class="mini-chip ${
                this.step2UseVileFerment ? "active" : ""
              }" title="Spend 2 Infection Markers from [${escapeHtml(
                attacker.code
              )}] to add +1 INJURY MODIFIER to all models hit by Vomitus">☣ Vile Ferment (−2☣ → +1 Inj Mod)</button>`
            : "",
        ]
          .filter(Boolean)
          .join("")
      : "";

    const botReadOnlyHeaderHtml =
      !isHumanAttacker && p.botAutoPlan.summaryBadges.length > 0
        ? `<div class="cbt-bot-readonly-chips" data-bot-readonly-spends><span class="cbt-bar-lbl">🤖 Bot:</span>${p.botAutoPlan.summaryBadges
            .map(
              (b) =>
                `<span class="cbt-bot-readonly-chip">${escapeHtml(b)}</span>`
            )
            .join("")}</div>`
        : "";

    const targetRowsHtml = p.hitSlots
      .map((hs, idx) => {
        const tp = this.store.findUnitProfile(hs.unitId);
        const ts = state.units[hs.unitId];
        if (!tp || !ts || isUnitNonBlocking(ts, ruleset.statusFlags)) return "";

        const isEnemy = tp.side !== attacker.side;
        const tgtController = resolveSideController(state, tp.side);
        const curMod = this.step2PerTargetModifiers[tp.id] ?? {};
        const botMod = p.botAutoPlan.perTargetModifiers[tp.id];

        const def = buildTargetDefenseProfile({
          state,
          ruleset,
          attackerProfile: attacker,
          attackerFactionId,
          attackerKws,
          attackerTokens,
          attackerDucatWeregild: attackerMetrics.costDucats,
          action,
          targetProfile: tp,
          targetState: ts,
          isLongRange,
          isPrimaryDirectOrScatterBaseTarget: hs.getsDirectOrScatterBaseBonus,
          impactPoint,
          subAttackIndex0: Math.max(0, fin.subAttackIndex - 1),
          toggles: {
            ...fin.toggles,
            useBloodMagic: effUseBloodMagic,
            ...(effBowMode ? { bowOfLetheMode: effBowMode } : {}),
            useSurgicalStrike: effUseSurgical,
            useVileFerment: effUseVile,
          },
        });

        const useBb = isHumanAttacker
          ? Boolean(isEnemy && curMod.useBloodbath && def.bloodbathAvailable)
          : Boolean(isEnemy && botMod?.useBloodbath);
        const pool = getTargetInjuryMarkerPool(
          tp,
          ts,
          ruleset.catalog,
          def.bloodbathCost,
          useBb
        );
        const atkOver =
          isEnemy &&
          sideHasOverindulgence(state, ruleset.catalog, attacker.side, attacker);

        const rawBloodReq = isHumanAttacker
          ? curMod.spendTargetBlood ?? 0
          : botMod?.spendTargetBlood ?? 0;
        const spendBlood =
          isEnemy && pool.maxExtraBloodDice > 0
            ? atkOver && (useBb || rawBloodReq >= 1)
              ? pool.maxExtraBloodDice
              : Math.max(0, Math.min(pool.maxExtraBloodDice, Math.round(rawBloodReq)))
            : 0;
        const rawInfReq = isHumanAttacker
          ? curMod.spendTargetInfection ?? 0
          : botMod?.spendTargetInfection ?? 0;
        const spendInfect =
          isEnemy && pool.maxExtraInfectionDice > 0
            ? Math.max(0, Math.min(pool.maxExtraInfectionDice, Math.round(rawInfReq)))
            : 0;
        const maxBless = ts.markers.blessing ?? 0;
        const spendBless =
          tgtController === "human"
            ? Math.max(
                0,
                Math.min(maxBless, Math.round(curMod.spendTargetBlessings ?? 0))
              )
            : p.botDefenderBlessingsByUnit[tp.id] ?? 0;

        this.step2PerTargetModifiers[tp.id] = {
          ...(useBb ? { useBloodbath: true } : {}),
          ...(spendBlood > 0 ? { spendTargetBlood: spendBlood } : {}),
          spendTargetInfection: spendInfect,
          ...(spendBless > 0 ? { spendTargetBlessings: spendBless } : {}),
        };

        const isMuradSplashDown = Boolean(
          action.isMuradBombard && !hs.getsDirectOrScatterBaseBonus
        );
        const statusSuffix = `${ts.flags.includes("down") ? " ↓" : ""}${
          def.hasUnspentTough ? " 🛡" : ""
        }`;
        const badgeHtml = hs.isFriendlySplash
          ? `<span class="cbt-target-badge is-friendly">⚠ [${escapeHtml(
              tp.code
            )} • FRIENDLY${statusSuffix}]</span>`
          : `<span class="cbt-target-badge side-${tp.side}">[🎯 ${escapeHtml(
              tp.code
            )}${statusSuffix}]</span>`;

        if (isMuradSplashDown) {
          return `
            <div class="cbt-target-row${
              hs.isFriendlySplash ? " is-friendly" : ""
            }" data-s2-target-row="${escapeHtml(tp.id)}">
              ${badgeHtml}
              <div class="cbt-target-controls">
                <span class="cbt-bar-status-pill is-caution">⬇ Echoing Blast Splash — Taken Down (No Injury Roll)</span>
              </div>
              <span class="cbt-target-odds-pill" data-s2-odds="${escapeHtml(
                tp.id
              )}">Down 100%</span>
            </div>
          `;
        }

        const critBonus = hs.isPrimaryCritEligible ? def.critBonusInjuryDice : 0;
        const netFlat = hs.isPrimaryCritEligible
          ? def.netInjuryOnCrit.netFlatMod
          : def.netInjuryOnNormal.netFlatMod;
        const isEffectiveDeadly = Boolean(
          action.parsed.hasDeadly ||
            def.infernalStrikeDeadly ||
            def.muradDirectDeadly
        );
        const keepCount = getInjuryKeepCount({
          isBloodbath: useBb,
          isDeadly: isEffectiveDeadly,
          isTortureInstrument: Boolean(action.isTortureInstrument),
        });
        const liveOdds = computeInjuryOdds({
          rulesetDice: ruleset.dice,
          keepCount,
          injuryDiceMod:
            def.baseInjuryDiceMod +
            critBonus +
            spendBlood +
            spendInfect -
            spendBless,
          netFlatMod: netFlat,
          isBloodbath: useBb,
          isGolem: def.isGolem,
          hasUnspentTough: def.hasUnspentTough,
          standfastDownToMinor: def.hasStandfast,
          soporificSmogMinorToDown: def.inSoporificSmog,
        });

        const bbDiceLabel = isEffectiveDeadly
          ? "4D6"
          : action.isTortureInstrument
          ? "2D6"
          : "3D6";
        const bbLabel = formatBloodbathMixLabel(
          pool,
          def.bloodbathCost,
          bbDiceLabel
        );

        const step2InjuryChips = buildStep2InjuryModifierChips({
          action,
          defense: def,
          isCrit: hs.isPrimaryCritEligible,
          isDirectOrScatterBase: hs.getsDirectOrScatterBaseBonus,
          isBurningInferno3Sin: Boolean(
            action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
          ),
        });
        const step2InjuryChipsHtml =
          step2InjuryChips.length > 0
            ? `<span class="cbt-s2-injury-chips" data-s2-injury-chips="${escapeHtml(
                tp.id
              )}">${renderModifierChipsHtml(step2InjuryChips)}</span>`
            : "";

        const showAtkMarkerCtrls =
          isHumanAttacker &&
          isEnemy &&
          (pool.blood > 0 || pool.infection > 0);
        const showDefBlessCtrl = tgtController === "human" && maxBless > 0;

        const atkControlsHtml = showAtkMarkerCtrls
          ? `
              ${
                pool.blood > 0
                  ? `<div class="cbt-bar-stepper-cell" title="${escapeHtml(
                      pool.bloodExtraBlocked
                        ? "Blood +1 InjD blocked (Cockroach Vitality / Mendelist Chemicals; Bloodbath still allowed)"
                        : `Spend [${tp.code}] Blood (+1 InjD each, max ${pool.maxExtraBloodDice})`
                    )}">
                      <span class="cbt-bar-lbl">🩸 Blood <em>/${pool.maxExtraBloodDice}</em></span>
                      ${renderDarkStepperHtml({
                        id: `cbt-s2-blood-${idx}`,
                        min: 0,
                        max: pool.maxExtraBloodDice,
                        value: spendBlood,
                        disabled: pool.maxExtraBloodDice <= 0,
                        dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetBlood" },
                      })}
                    </div>`
                  : ""
              }
              ${
                pool.infection > 0 && !pool.infectionExtraBlocked
                  ? `<div class="cbt-bar-stepper-cell is-infection-stepper" title="Spend [${escapeHtml(
                      tp.code
                    )}] Infection (+1 InjD each, max ${pool.maxExtraInfectionDice})">
                      <span class="cbt-bar-lbl">☣ Infect <em>/${pool.maxExtraInfectionDice}</em></span>
                      ${renderDarkStepperHtml({
                        id: `cbt-s2-infect-${idx}`,
                        min: 0,
                        max: pool.maxExtraInfectionDice,
                        value: spendInfect,
                        dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetInfection" },
                      })}
                    </div>`
                  : ""
              }
              ${
                pool.bloodbathAvailable
                  ? `<button type="button" class="mini-chip bloodbath-chip ${
                      useBb ? "active" : ""
                    }" data-s2-bb="${escapeHtml(tp.id)}">🩸 ${escapeHtml(
                      bbLabel
                    )}</button>`
                  : ""
              }
            `
          : !isHumanAttacker && isEnemy && botMod
          ? `<span class="cbt-bot-readonly-chip">🤖 ${
              botMod.useBloodbath ? "Bloodbath " : ""
            }${
              (botMod.spendTargetBlood ?? 0) > 0
                ? `+${botMod.spendTargetBlood}🩸 `
                : ""
            }${
              (botMod.spendTargetInfection ?? 0) > 0
                ? `+${botMod.spendTargetInfection}☣`
                : ""
            }</span>`
          : "";

        const defBlessHtml = showDefBlessCtrl
          ? `<div class="cbt-bar-stepper-cell" title="[${escapeHtml(
              tp.code
            )}] spends Blessing (−1 InjD each, max ${maxBless})">
              <span class="cbt-bar-lbl">✦ Bless <em>/${maxBless}</em></span>
              ${renderDarkStepperHtml({
                id: `cbt-s2-bless-${idx}`,
                min: 0,
                max: maxBless,
                value: spendBless,
                dataAttrs: { "s2-uid": tp.id, "s2-field": "spendTargetBlessings" },
              })}
            </div>`
          : "";

        return `
          <div class="cbt-target-row${
            hs.isFriendlySplash ? " is-friendly" : ""
          }" data-s2-target-row="${escapeHtml(tp.id)}">
            ${badgeHtml}
            ${step2InjuryChipsHtml}
            <div class="cbt-target-controls">
              ${atkControlsHtml}
              ${defBlessHtml}
            </div>
            <span class="cbt-target-odds-pill" data-s2-odds="${escapeHtml(
              tp.id
            )}">Minor ${formatOddsPercent(
          liveOdds.minorHitProb
        )} • Down ${formatOddsPercent(
          liveOdds.downProb
        )} • Kill ${formatOddsPercent(liveOdds.outOfActionProb)}</span>
          </div>
        `;
      })
      .filter(Boolean)
      .join("");

    this.panelEl.classList.remove("hidden");
    this.panelEl.classList.add("is-bottom-bar");
    this.panelEl.innerHTML = `
      <div class="cbt-pre-injury-drawer" data-pending-combat-step="combat_pre_injury">
        <div class="cbt-bar-row cbt-bar-row-1">
          <span class="cbt-step-badge ${badgeClass}">${escapeHtml(
            p.step1SummaryText
          )}</span>
          <span class="cbt-bar-status-pill is-info">⚔ ${escapeHtml(
            attacker.code
          )} • ${escapeHtml(action.shortLabel)}</span>
          ${botReadOnlyHeaderHtml}
          <button type="button" id="cbt-s2-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            this.step2ShowManualInjury ? "primary-mini" : ""
          }" title="Enter physical Injury D6 rolls manually">🎲 Physical D6s</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-step2-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" ${
              !bmSinReady ? "disabled" : ""
            }>🎲 Roll Injury</button>
          </div>
        </div>
        ${
          abilitiesRowButtons
            ? `<div class="cbt-preinj-abilities-row">${abilitiesRowButtons}</div>`
            : ""
        }
        ${
          bmSinChipsHtml
            ? `<div class="cbt-bar-substrip cbt-bar-sin-strip">${bmSinChipsHtml}</div>`
            : ""
        }
        ${
          targetRowsHtml
            ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">${this.renderMultiTargetScrollSectionHtml(
                targetRowsHtml,
                p.hitSlots.length
              )}</div>`
            : ""
        }
        ${
          this.step2ShowManualInjury
            ? `<div class="cbt-bar-substrip cbt-bar-phys-strip">
                <span class="cbt-bar-lbl">🎲 Physical Injury D6s</span>
                <input type="text" id="cbt-s2-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,4)" value="${escapeHtml(
                  this.step2ManualInjuryCsv
                )}" />
              </div>`
            : ""
        }
      </div>
    `;

    // Bind Step 2 events
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-step2-roll-btn")
      ?.addEventListener("click", () => this.handleResolvePreInjury());
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-s2-toggle-manual")
      ?.addEventListener("click", () => {
        this.step2ShowManualInjury = !this.step2ShowManualInjury;
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-s2-man-inj-csv")
      ?.addEventListener("input", (e) => {
        this.step2ManualInjuryCsv = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-step2-bm")
      ?.addEventListener("click", () => {
        this.step2UseBloodMagic = !this.step2UseBloodMagic;
        if (!this.step2UseBloodMagic) {
          this.step2BloodMagicSeeded = false;
          this.step2BloodMagicSinAlloc = {};
        }
        this.render();
        this.callbacks.onTogglesChanged?.();
      });
    if (isHumanAttacker && this.step2UseBloodMagic && p.bloodMagicAvailable) {
      bindSinDonorChipEvents(this.panelEl, {
        groupKey: "cbt-step2-bm-sin",
        donors: bmDonors,
        cost: 1,
        currentAllocation: this.step2BloodMagicSinAlloc,
        donorOrder: this.step2BloodMagicSinQueue.donorOrder,
        autoFilledCount: this.step2BloodMagicSinQueue.autoFilledCount,
        onChange: (next, _c, nextQueue) => {
          this.step2BloodMagicSinAlloc = next;
          if (nextQueue) this.step2BloodMagicSinQueue = nextQueue;
          this.render();
          this.callbacks.onTogglesChanged?.();
        },
      });
    }
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-step2-bow]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.dataset.step2Bow;
          if (mode === "injury_dice" || mode === "ignore_armour") {
            this.step2BowOfLetheMode = mode;
            this.render();
            this.callbacks.onTogglesChanged?.();
          }
        });
      });
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-step2-surgical")
      ?.addEventListener("click", () => {
        this.step2UseSurgicalStrike = !this.step2UseSurgicalStrike;
        this.render();
        this.callbacks.onTogglesChanged?.();
      });
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-step2-vile")
      ?.addEventListener("click", () => {
        this.step2UseVileFerment = !this.step2UseVileFerment;
        this.render();
        this.callbacks.onTogglesChanged?.();
      });
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-s2-bb]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.s2Bb;
          if (!uid) return;
          const prev = this.step2PerTargetModifiers[uid] ?? {};
          this.step2PerTargetModifiers[uid] = {
            ...prev,
            useBloodbath: !prev.useBloodbath,
          };
          this.activeDeckUnitId = uid;
          this.render();
          this.callbacks.onTogglesChanged?.();
        });
      });
    this.panelEl
      .querySelectorAll<HTMLInputElement>("[data-s2-uid][data-s2-field]")
      .forEach((inp) => {
        const apply = () => {
          const uid = inp.dataset.s2Uid;
          const field = inp.dataset.s2Field as
            | "spendTargetBlood"
            | "spendTargetInfection"
            | "spendTargetBlessings"
            | undefined;
          if (!uid || !field) return;
          const val = Math.max(0, Math.round(Number(inp.value) || 0));
          const prev = this.step2PerTargetModifiers[uid] ?? {};
          this.step2PerTargetModifiers[uid] = { ...prev, [field]: val };
          this.activeDeckUnitId = uid;
          this.render();
          this.callbacks.onTogglesChanged?.();
        };
        inp.addEventListener("change", apply);
      });
    this.panelEl
      .querySelectorAll<HTMLElement>("[data-s2-target-row]")
      .forEach((row) => {
        const uid = row.dataset.s2TargetRow;
        if (!uid) return;
        row.addEventListener("pointerenter", () => {
          if (this.activeDeckUnitId !== uid) {
            this.activeDeckUnitId = uid;
            this.callbacks.onTogglesChanged?.();
          }
        });
      });
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const tid = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!tid) return;
          const inp = this.panelEl.querySelector<HTMLInputElement>(`#${tid}`);
          if (!inp || inp.disabled) return;
          const min = readInputBoundAttr(inp, "min");
          const max = readInputBoundAttr(inp, "max");
          const cur = Number.parseFloat(inp.value) || 0;
          const nextVal = stepDarkStepperValue(
            cur,
            dir,
            Number.isFinite(min) ? min : 0,
            Number.isFinite(max) ? max : 6,
            1
          );
          if (nextVal !== cur) {
            inp.value = String(nextVal);
            inp.dispatchEvent(new Event("change"));
          }
        });
      });
    this.bindMultiTargetScrollCue();
  }

  /**
   * Builds a live Step 2 (`combat_pre_injury`) hover snapshot mirroring the exact conditional
   * post-hit `Minor / Down / Kill %` and `🩸 INJURY` chips rendered in the CombatPanel Step 2 drawer.
   */
  buildPendingPreInjuryHoverSnapshot(): XcomStep2HoverSnapshot | null {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingCombatPreInjury(state);
    if (!pending) return null;

    const p = pending.payload;
    const fin = p.finalization;
    const attacker = this.store.findUnitProfile(fin.attackerId);
    const attackerState = state.units[fin.attackerId];
    const action = extractUnitCombatActions(state, ruleset, fin.attackerId, {
      freeStrikeOnly: fin.actionMode === "free_strike",
      ignoreActivationLocks: true,
      activeSequenceActionKey: fin.actionKey,
    }).find((a) => a.actionKey === fin.actionKey);
    if (!attacker || !attackerState || !action) return null;

    const isHumanAttacker = p.attackerController === "human";
    const attackerFactionId = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      attacker
    );
    const attackerMetrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: attackerFactionId,
      profile: attacker,
    });
    const attackerKws = new Set(attackerMetrics.keywords);
    const attackerTokens = collectUnitTraitTokens(
      attacker,
      ruleset.catalog,
      attackerFactionId ?? undefined
    );
    const isLongRange =
      action.isRangedAttack &&
      !action.isPistolInMelee &&
      typeof action.rangeInches === "number" &&
      fin.rangeInches > action.rangeInches * 0.5 + 1e-4;
    const impactPoint =
      p.blastOutcome?.blastCenter ??
      fin.targetPoint ??
      (fin.effectiveTargetUnitId && state.units[fin.effectiveTargetUnitId]
        ? {
            x: state.units[fin.effectiveTargetUnitId]!.x,
            y: state.units[fin.effectiveTargetUnitId]!.y,
          }
        : null);

    const effUseBloodMagic = isHumanAttacker
      ? this.step2UseBloodMagic && p.bloodMagicAvailable
      : p.botAutoPlan.useBloodMagic;
    const effBowMode = isHumanAttacker
      ? p.bowOfLetheAvailable
        ? this.step2BowOfLetheMode
        : undefined
      : p.botAutoPlan.bowOfLetheMode;
    const effUseSurgical = isHumanAttacker
      ? this.step2UseSurgicalStrike && p.surgicalStrikeAvailable
      : p.botAutoPlan.useSurgicalStrike;
    const effUseVile = isHumanAttacker
      ? this.step2UseVileFerment && p.vileFermentAvailable
      : p.botAutoPlan.useVileFerment;

    const targets: XcomStep2TargetCardEntry[] = [];
    for (const hs of p.hitSlots) {
      const tp = this.store.findUnitProfile(hs.unitId);
      const ts = state.units[hs.unitId];
      if (!tp || !ts || isUnitNonBlocking(ts, ruleset.statusFlags)) continue;

      const isEnemy = tp.side !== attacker.side;
      const tgtController = resolveSideController(state, tp.side);
      const curMod = this.step2PerTargetModifiers[tp.id] ?? {};
      const botMod = p.botAutoPlan.perTargetModifiers[tp.id];

      const def = buildTargetDefenseProfile({
        state,
        ruleset,
        attackerProfile: attacker,
        attackerFactionId,
        attackerKws,
        attackerTokens,
        attackerDucatWeregild: attackerMetrics.costDucats,
        action,
        targetProfile: tp,
        targetState: ts,
        isLongRange,
        isPrimaryDirectOrScatterBaseTarget: hs.getsDirectOrScatterBaseBonus,
        impactPoint,
        subAttackIndex0: Math.max(0, fin.subAttackIndex - 1),
        toggles: {
          ...fin.toggles,
          useBloodMagic: effUseBloodMagic,
          ...(effBowMode ? { bowOfLetheMode: effBowMode } : {}),
          useSurgicalStrike: effUseSurgical,
          useVileFerment: effUseVile,
        },
      });

      const useBb = isHumanAttacker
        ? Boolean(isEnemy && curMod.useBloodbath && def.bloodbathAvailable)
        : Boolean(isEnemy && botMod?.useBloodbath);
      const pool = getTargetInjuryMarkerPool(
        tp,
        ts,
        ruleset.catalog,
        def.bloodbathCost,
        useBb
      );
      const atkOver =
        isEnemy &&
        sideHasOverindulgence(state, ruleset.catalog, attacker.side, attacker);
      const rawBloodReq = isHumanAttacker
        ? curMod.spendTargetBlood ?? 0
        : botMod?.spendTargetBlood ?? 0;
      const spendBlood =
        isEnemy && pool.maxExtraBloodDice > 0
          ? atkOver && (useBb || rawBloodReq >= 1)
            ? pool.maxExtraBloodDice
            : Math.max(0, Math.min(pool.maxExtraBloodDice, Math.round(rawBloodReq)))
          : 0;
      const rawInfReq = isHumanAttacker
        ? curMod.spendTargetInfection ?? 0
        : botMod?.spendTargetInfection ?? 0;
      const spendInfect =
        isEnemy && pool.maxExtraInfectionDice > 0
          ? Math.max(0, Math.min(pool.maxExtraInfectionDice, Math.round(rawInfReq)))
          : 0;
      const maxBless = ts.markers.blessing ?? 0;
      const spendBless =
        tgtController === "human"
          ? Math.max(
              0,
              Math.min(maxBless, Math.round(curMod.spendTargetBlessings ?? 0))
            )
          : p.botDefenderBlessingsByUnit[tp.id] ?? 0;

      const isMuradSplashDown = Boolean(
        action.isMuradBombard && !hs.getsDirectOrScatterBaseBonus
      );
      const critBonus = hs.isPrimaryCritEligible ? def.critBonusInjuryDice : 0;
      const netFlat = hs.isPrimaryCritEligible
        ? def.netInjuryOnCrit.netFlatMod
        : def.netInjuryOnNormal.netFlatMod;
      const isEffectiveDeadly = Boolean(
        action.parsed.hasDeadly ||
          def.infernalStrikeDeadly ||
          def.muradDirectDeadly
      );
      const keepCount = getInjuryKeepCount({
        isBloodbath: useBb,
        isDeadly: isEffectiveDeadly,
        isTortureInstrument: Boolean(action.isTortureInstrument),
      });
      const liveOdds = computeInjuryOdds({
        rulesetDice: ruleset.dice,
        keepCount,
        injuryDiceMod:
          def.baseInjuryDiceMod +
          critBonus +
          spendBlood +
          spendInfect -
          spendBless,
        netFlatMod: netFlat,
        isBloodbath: useBb,
        isGolem: def.isGolem,
        hasUnspentTough: def.hasUnspentTough,
        standfastDownToMinor: def.hasStandfast,
        soporificSmogMinorToDown: def.inSoporificSmog,
      });

      const injuryChips: ModifierChip[] = buildStep2InjuryModifierChips({
        action,
        defense: def,
        isCrit: hs.isPrimaryCritEligible,
        isDirectOrScatterBase: hs.getsDirectOrScatterBaseBonus,
        isBurningInferno3Sin: Boolean(
          action.isBurningInferno && (action.sinCostFixed ?? 0) >= 3
        ),
      });
      if (useBb) {
        injuryChips.unshift({
          label: `Bloodbath (${keepCount}D6)`,
          tone: "pos",
          tooltip: `Active Bloodbath: rolling ${keepCount}D6 and adding all dice together.`,
        });
      }
      if (spendBlood > 0) {
        injuryChips.push({
          label: `Blood +${spendBlood} InjD`,
          tone: "pos",
          tooltip: `Spending ${spendBlood} Blood Marker(s) for +${spendBlood} INJURY DICE.`,
        });
      }
      if (spendInfect > 0) {
        injuryChips.push({
          label: `Infect +${spendInfect} InjD`,
          tone: "pos",
          tooltip: `Spending ${spendInfect} Infection Marker(s) for +${spendInfect} INJURY DICE.`,
        });
      }
      if (spendBless > 0) {
        injuryChips.push({
          label: `Blessing −${spendBless} InjD`,
          tone: "neg",
          tooltip: `Defender spending ${spendBless} Blessing Marker(s) for −${spendBless} INJURY DICE.`,
        });
      }
      if (effUseBloodMagic) {
        injuryChips.push({
          label: "Blood Magic +1 InjD",
          tone: "pos",
          tooltip: "Blood Magic (1 Sin): +1 INJURY DICE.",
        });
      }
      if (effUseSurgical) {
        injuryChips.push({
          label: "Surgical Strike",
          tone: "pos",
          tooltip: "Surgical Strike: grants IGNORE ARMOUR to this Melee Injury Roll.",
        });
      }
      if (effUseVile) {
        injuryChips.push({
          label: "Vile Ferment +1 Mod",
          tone: "pos",
          tooltip: "Vile Ferment (−2 Infection): +1 INJURY MODIFIER.",
        });
      }

      const toughStatus =
        def.toughStatus ??
        (def.hasUnspentTough
          ? "ready"
          : def.hasToughKeyword
          ? "spent"
          : "none");

      targets.push({
        unitId: tp.id,
        code: tp.code,
        name: tp.name,
        side: tp.side,
        isFriendlyToAttacker: hs.isFriendlySplash,
        isDown: ts.flags.includes("down"),
        hasUnspentTough: def.hasUnspentTough,
        toughStatus,
        toughBlockerReason: def.toughBlockerReason ?? null,
        isGolem: def.isGolem,
        isMuradSplashDown,
        minorProb: liveOdds.minorHitProb,
        downProb: liveOdds.downProb,
        regularDownProb: liveOdds.regularDownProb,
        stripToughProb: liveOdds.stripToughProb,
        outOfActionProb: liveOdds.outOfActionProb,
        injuryChips,
      });
    }

    if (targets.length === 0) return null;
    const activeUnitId =
      this.activeDeckUnitId &&
      targets.some((t) => t.unitId === this.activeDeckUnitId)
        ? this.activeDeckUnitId
        : targets[0].unitId;
    const rangeBadge = action.isMeleeAttack
      ? `MELEE ${fin.rangeInches.toFixed(2)}"`
      : action.isPistolInMelee
      ? `PISTOL ${fin.rangeInches.toFixed(2)}"`
      : `${fin.rangeInches.toFixed(1)}" ${isLongRange ? "LONG" : "SHORT"}`;

    return {
      weaponLabel: action.shortLabel,
      step1BadgeKind: p.step1BadgeKind,
      step1RollTotal:
        fin.actionOutcome === "AUTO_SUCCESS" || fin.actionOutcome === "NO_ROLL"
          ? null
          : fin.actionKeptSum,
      isAutoHit:
        p.step1BadgeKind === "auto_hit" ||
        fin.actionOutcome === "AUTO_SUCCESS" ||
        fin.actionOutcome === "NO_ROLL",
      rangeBadge,
      targets,
      activeUnitId,
    };
  }

  private renderPendingLedgeFallDrawer(
    state: MatchState,
    pending: {
      reactionId: string;
      awaitingSide: "south" | "north";
      payload: PendingCombatLedgeFallPayload;
    }
  ): void {
    const ruleset = this.store.getRuleset();
    const p = pending.payload;
    const chk = p.checks[0];
    if (!chk) {
      this.panelEl.classList.add("hidden");
      return;
    }
    const victimProf = this.store.findUnitProfile(chk.unitId);
    const victimState = state.units[chk.unitId];
    if (!victimProf || !victimState) {
      this.panelEl.classList.add("hidden");
      return;
    }

    const rKey = `${pending.reactionId}:${chk.unitId}`;
    if (this.ledgeReactionKey !== rKey) {
      this.ledgeReactionKey = rKey;
      this.ledgeBlessSpent = 0;
      this.ledgeBloodSpent = 0;
      this.ledgeInfectSpent = 0;
      this.ledgeShowManual = false;
      this.ledgeManualActionCsv = "";
      this.ledgeManualFallInjCsv = "";
    }

    const victimController = resolveSideController(state, victimProf.side);
    const oppSide = victimProf.side === "south" ? "north" : "south";
    const oppController = resolveSideController(state, oppSide);
    const maxBless = victimState.markers.blessing ?? 0;
    const oppPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: victimProf,
      uState: victimState,
      catalog: ruleset.catalog,
      isMeleeAttack: false,
    });
    this.ledgeBlessSpent = Math.max(0, Math.min(maxBless, this.ledgeBlessSpent));
    this.ledgeBloodSpent = Math.max(
      0,
      Math.min(oppPools.bloodMax, this.ledgeBloodSpent)
    );
    this.ledgeInfectSpent = Math.max(
      0,
      Math.min(oppPools.infectionMax, this.ledgeInfectSpent)
    );

    const previewMods = evaluateUnitStuntModifiers(
      state,
      ruleset,
      chk.unitId,
      "ledge_knockdown",
      {
        overrideIsDown: false,
        blessingSpent: this.ledgeBlessSpent,
        bloodSpentByOpponent: this.ledgeBloodSpent,
        infectionSpentByOpponent: this.ledgeInfectSpent,
      }
    );

    const diceSign =
      previewMods.diceMod > 0
        ? `+${previewMods.diceMod}D`
        : previewMods.diceMod < 0
        ? `${previewMods.diceMod}D`
        : "2D6";
    const showVictimBless = victimController === "human" && maxBless > 0;
    const showOppBlood = oppController === "human" && oppPools.bloodMax > 0;
    const showOppInfect = oppController === "human" && oppPools.infectionMax > 0;

    this.panelEl.classList.remove("hidden");
    this.panelEl.classList.add("is-bottom-bar");
    this.panelEl.innerHTML = `
      <div class="cbt-pre-injury-drawer" data-pending-combat-step="combat_ledge_fall">
        <div class="cbt-bar-row cbt-bar-row-1">
          <span class="cbt-step-badge is-scatter">⚠ LEDGE CHECK: [${escapeHtml(
            chk.code
          )}] within 1" of −${chk.ledge.dropInches.toFixed(1)}" drop — Roll 7+ to hold edge</span>
          <span class="cbt-bar-status-pill is-info">${escapeHtml(
            diceSign
          )} (Pre-Down • 0 Down penalty)${
      chk.ledge.dropInches >= ruleset.movement.fallMinDropInches &&
      !previewMods.immuneToFallInjury
        ? ` • Fail: Fall +${Math.floor(
            chk.ledge.dropInches /
              (ruleset.movement.fallBonusDicePerInches || 3.0)
          )} InjD`
        : ""
    }</span>
          <button type="button" id="cbt-ledge-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
            this.ledgeShowManual ? "primary-mini" : ""
          }" title="Enter physical D6 rolls for Ledge Check & Fall Injury">🎲 Physical D6s</button>
          <div class="cbt-bar-row1-right">
            <button type="button" id="cbt-ledge-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta">🎲 Roll Ledge Check (7+)</button>
          </div>
        </div>
        ${
          showVictimBless || showOppBlood || showOppInfect
            ? `<div class="cbt-bar-substrip cbt-bar-targets-strip">
                <div class="cbt-target-row">
                  <div class="cbt-target-controls">
                    ${
                      showVictimBless
                        ? `<div class="cbt-bar-stepper-cell" title="[${escapeHtml(
                            chk.code
                          )}] spends Blessing (+1D each, max ${maxBless})">
                            <span class="cbt-bar-lbl">✦ Bless (+1D) <em>/${maxBless}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-bless",
                              min: 0,
                              max: maxBless,
                              value: this.ledgeBlessSpent,
                            })}
                          </div>`
                        : ""
                    }
                    ${
                      showOppBlood
                        ? `<div class="cbt-bar-stepper-cell" title="Opponent spends [${escapeHtml(
                            chk.code
                          )}] pre-Down Blood (−1D each, max ${oppPools.bloodMax})">
                            <span class="cbt-bar-lbl">Opponent: 🩸 Blood (−1D) <em>/${oppPools.bloodMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-blood",
                              min: 0,
                              max: oppPools.bloodMax,
                              value: this.ledgeBloodSpent,
                            })}
                          </div>`
                        : ""
                    }
                    ${
                      showOppInfect
                        ? `<div class="cbt-bar-stepper-cell is-infection-stepper" title="Opponent spends [${escapeHtml(
                            chk.code
                          )}] pre-Down Infection (−1D each, max ${oppPools.infectionMax})">
                            <span class="cbt-bar-lbl">☣ Infect (−1D) <em>/${oppPools.infectionMax}</em></span>
                            ${renderDarkStepperHtml({
                              id: "cbt-ledge-infect",
                              min: 0,
                              max: oppPools.infectionMax,
                              value: this.ledgeInfectSpent,
                            })}
                          </div>`
                        : ""
                    }
                  </div>
                </div>
              </div>`
            : ""
        }
        ${
          this.ledgeShowManual
            ? `<div class="cbt-bar-substrip cbt-bar-phys-strip">
                <span class="cbt-bar-lbl">🎲 Ledge Save D6s</span>
                <input type="text" id="cbt-ledge-man-act" class="field-input compact-input cbt-bar-csv-input" placeholder="e.g. 2,3" value="${escapeHtml(
                  this.ledgeManualActionCsv
                )}" />
                <span class="cbt-bar-lbl">Fall Injury D6s</span>
                <input type="text" id="cbt-ledge-man-inj" class="field-input compact-input cbt-bar-csv-input" placeholder="e.g. 6,5,2" value="${escapeHtml(
                  this.ledgeManualFallInjCsv
                )}" />
              </div>`
            : ""
        }
      </div>
    `;

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-ledge-roll-btn")
      ?.addEventListener("click", () => this.handleResolveLedgeFall());
    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-ledge-toggle-manual")
      ?.addEventListener("click", () => {
        this.ledgeShowManual = !this.ledgeShowManual;
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-ledge-man-act")
      ?.addEventListener("input", (e) => {
        this.ledgeManualActionCsv = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-ledge-man-inj")
      ?.addEventListener("input", (e) => {
        this.ledgeManualFallInjCsv = (e.target as HTMLInputElement).value;
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-ledge-bless")
      ?.addEventListener("change", (e) => {
        this.ledgeBlessSpent = Math.max(
          0,
          Math.min(maxBless, Math.round(Number((e.target as HTMLInputElement).value) || 0))
        );
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-ledge-blood")
      ?.addEventListener("change", (e) => {
        this.ledgeBloodSpent = Math.max(
          0,
          Math.min(
            oppPools.bloodMax,
            Math.round(Number((e.target as HTMLInputElement).value) || 0)
          )
        );
        this.render();
      });
    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-ledge-infect")
      ?.addEventListener("change", (e) => {
        this.ledgeInfectSpent = Math.max(
          0,
          Math.min(
            oppPools.infectionMax,
            Math.round(Number((e.target as HTMLInputElement).value) || 0)
          )
        );
        this.render();
      });
    this.panelEl
      .querySelectorAll<HTMLButtonElement>("[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const tid = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!tid) return;
          const inp = this.panelEl.querySelector<HTMLInputElement>(`#${tid}`);
          if (!inp || inp.disabled) return;
          const min = readInputBoundAttr(inp, "min");
          const max = readInputBoundAttr(inp, "max");
          const cur = Number.parseFloat(inp.value) || 0;
          const nextVal = stepDarkStepperValue(
            cur,
            dir,
            Number.isFinite(min) ? min : 0,
            Number.isFinite(max) ? max : 6,
            1
          );
          if (nextVal !== cur) {
            inp.value = String(nextVal);
            inp.dispatchEvent(new Event("change"));
          }
        });
      });
  }

  private renderUnifiedPostRollChoiceBar(input: {
    reactionKey: string;
    containerDataAttr: string;
    badgeText: string;
    badgeClass: string;
    outcomeBadgeText?: string | null;
    outcomeBadgeClass?: string;
    rollBreakdown?: string | null;
    targetLabel?: string | null;
    options: Array<{
      id: string;
      label: string;
      dataAttrs: Record<string, string>;
    }>;
    defaultChoiceId: string;
    onApply: (selectedId: string) => void;
  }): void {
    if (this.postRollChoiceReactionKey !== input.reactionKey) {
      this.postRollChoiceReactionKey = input.reactionKey;
      this.postRollSelectedChoiceId = input.defaultChoiceId;
    }
    if (!input.options.some((o) => o.id === this.postRollSelectedChoiceId)) {
      this.postRollSelectedChoiceId =
        input.options[0]?.id ?? input.defaultChoiceId;
    }

    const pillsHtml = input.options
      .map((opt) => {
        const selected = opt.id === this.postRollSelectedChoiceId;
        const attrs = Object.entries(opt.dataAttrs)
          .map(([k, v]) => `data-${k}="${escapeHtml(v)}"`)
          .join(" ");
        return `<button type="button" class="cbt-choice-pill${
          selected ? " is-selected" : ""
        }" role="radio" aria-checked="${
          selected ? "true" : "false"
        }" data-choice-key="${escapeHtml(opt.id)}" ${attrs}>${
          selected ? "✓ " : ""
        }${escapeHtml(opt.label)}</button>`;
      })
      .join("");

    this.panelEl.classList.remove("hidden");
    this.panelEl.classList.add("is-bottom-bar");
    this.panelEl.innerHTML = `
      <div class="cbt-choice-bar" ${input.containerDataAttr}>
        <div class="cbt-choice-context">
          <span class="${escapeHtml(input.badgeClass)}">${escapeHtml(
            input.badgeText
          )}</span>
          ${
            input.outcomeBadgeText
              ? `<span class="cbt-bar-status-pill ${escapeHtml(
                  input.outcomeBadgeClass ?? "is-good"
                )}">${escapeHtml(input.outcomeBadgeText)}</span>`
              : ""
          }
          ${
            input.rollBreakdown
              ? `<span class="cbt-bar-status-pill is-info cbt-roll-breakdown-pill" data-roll-breakdown>${escapeHtml(
                  input.rollBreakdown
                )}</span>`
              : ""
          }
          ${
            input.targetLabel
              ? `<span class="cbt-bar-status-pill">${escapeHtml(
                  input.targetLabel
                )}</span>`
              : ""
          }
        </div>
        <div class="cbt-choice-pills" role="radiogroup" aria-label="${escapeHtml(
          input.badgeText
        )}">
          ${pillsHtml}
        </div>
        <div class="cbt-choice-apply-zone">
          <button type="button" id="cbt-choice-apply-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-choice-apply>✓ Apply</button>
        </div>
      </div>
    `;

    this.panelEl
      .querySelectorAll<HTMLButtonElement>(".cbt-choice-pill[data-choice-key]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextKey = btn.dataset.choiceKey;
          if (!nextKey) return;
          this.postRollSelectedChoiceId = nextKey;
          this.render();
        });
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-choice-apply-btn")
      ?.addEventListener("click", () => {
        input.onApply(this.postRollSelectedChoiceId);
      });
  }

  private renderPendingPostDeploySecretBar(
    state: MatchState,
    side: "south" | "north"
  ): void {
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    if (!cfg) return;
    const oppSide: "south" | "north" = side === "south" ? "north" : "south";
    const sideName = state.rosters[side].name;
    const key = `${cfg.scenarioId}:${cfg.seed}:${side}`;

    if (cfg.scenarioId === "hunt_for_heroes") {
      const friendlyElites = listDeployedElitesForSide(state, ruleset, side);
      const enemyElites = listDeployedElitesForSide(state, ruleset, oppSide);
      const maxMarks = Math.min(3, enemyElites.length);

      if (this.postDeploySecretKey !== key) {
        this.postDeploySecretKey = key;
        this.postDeploySecretSide = side;
        this.postDeployAssetId = friendlyElites[0]?.id ?? null;
        // Start with 0 Marks pre-selected so the player deliberately picks 1..min(3, enemyElites)
        // per Rulebook p. 80 without an accidental 1-click lock trap.
        this.postDeployMarkIds = [];
        this.postDeployPriorityObjId = null;
        this.store.setHighlightedObjectiveId(null);
      }

      const assetPillsHtml =
        friendlyElites.length === 0
          ? `<span class="cbt-bar-status-pill">No friendly ELITEs deployed (Asset: None)</span>`
          : friendlyElites
              .map((p) => {
                const selected = this.postDeployAssetId === p.id;
                return `<button type="button" class="cbt-choice-pill${
                  selected ? " is-selected" : ""
                }" role="radio" aria-checked="${
                  selected ? "true" : "false"
                }" data-pds-asset="${escapeHtml(p.id)}">${
                  selected ? "✓ " : ""
                }[${escapeHtml(p.code)}] ${escapeHtml(p.name)}</button>`;
              })
              .join("");

      const markPillsHtml =
        enemyElites.length === 0
          ? `<span class="cbt-bar-status-pill">No enemy ELITEs deployed (0 Marks)</span>`
          : enemyElites
              .map((p) => {
                const selected = this.postDeployMarkIds.includes(p.id);
                return `<button type="button" class="cbt-choice-pill${
                  selected ? " is-selected" : ""
                }" role="checkbox" aria-checked="${
                  selected ? "true" : "false"
                }" data-pds-mark="${escapeHtml(p.id)}">${
                  selected ? "✓ " : ""
                }[${escapeHtml(p.code)}] ${escapeHtml(p.name)}</button>`;
              })
              .join("");

      const validAsset =
        friendlyElites.length === 0
          ? this.postDeployAssetId === null
          : Boolean(
              this.postDeployAssetId &&
                friendlyElites.some((p) => p.id === this.postDeployAssetId)
            );
      const validMarks =
        enemyElites.length === 0
          ? this.postDeployMarkIds.length === 0
          : this.postDeployMarkIds.length >= 1 &&
            this.postDeployMarkIds.length <= maxMarks;
      const canLock = validAsset && validMarks;

      this.panelEl.classList.remove("hidden");
      this.panelEl.classList.add("is-bottom-bar");
      this.panelEl.innerHTML = `
        <div class="cbt-choice-bar post-deploy-secret-bar" data-pending-post-deploy="hunt_for_heroes" data-pds-side="${side}">
          <div class="cbt-choice-context">
            <span class="cbt-step-badge is-hit">🕵 ${escapeHtml(
              sideName
            )} • Secret Marks &amp; Asset</span>
            <span class="cbt-bar-status-pill is-info">Locked choices mask immediately</span>
          </div>
          <div class="pds-groups-col">
            <div class="pds-group-row">
              <span class="pds-group-lbl">Asset (1):</span>
              <div class="cbt-choice-pills" role="radiogroup" aria-label="Friendly Asset">${assetPillsHtml}</div>
            </div>
            <div class="pds-group-row">
              <span class="pds-group-lbl">${
                maxMarks > 0
                  ? `Marks (${this.postDeployMarkIds.length}/${maxMarks} — pick 1–${maxMarks}: +2 EoG VP each; all needed for Kill their Leaders):`
                  : "Marks (0/0):"
              }</span>
              <div class="cbt-choice-pills" role="group" aria-label="Enemy Marks">${markPillsHtml}</div>
            </div>
          </div>
          <div class="cbt-choice-apply-zone">
            <button type="button" id="pds-lock-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-pds-lock ${
              canLock ? "" : "disabled"
            }>✓ Lock Intel</button>
          </div>
        </div>
      `;

      this.panelEl
        .querySelectorAll<HTMLButtonElement>("[data-pds-asset]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const uid = btn.dataset.pdsAsset ?? null;
            if (!uid) return;
            this.postDeployAssetId = uid;
            this.render();
            this.callbacks.onTogglesChanged?.();
          });
        });

      this.panelEl
        .querySelectorAll<HTMLButtonElement>("[data-pds-mark]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const uid = btn.dataset.pdsMark ?? "";
            if (!uid) return;
            if (this.postDeployMarkIds.includes(uid)) {
              this.postDeployMarkIds = this.postDeployMarkIds.filter(
                (id) => id !== uid
              );
            } else if (this.postDeployMarkIds.length < maxMarks) {
              this.postDeployMarkIds = [...this.postDeployMarkIds, uid];
            }
            this.render();
            this.callbacks.onTogglesChanged?.();
          });
        });

      this.panelEl
        .querySelector<HTMLButtonElement>("#pds-lock-btn")
        ?.addEventListener("click", () => {
          const curState = this.store.getState();
          const desc = getScenarioDescriptor(curState.matchConfig?.scenarioId);
          const res = applyMatchAction(
            curState,
            {
              type: "select_scenario_post_deploy",
              side,
              assetUnitId: this.postDeployAssetId,
              markUnitIds: [...this.postDeployMarkIds],
            },
            this.store.getRuleset(),
            desc
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          // Mask immediately before re-render / handoff to next side (Hotseat-safe!)
          this.postDeploySecretKey = "";
          this.postDeploySecretSide = null;
          this.postDeployAssetId = null;
          this.postDeployMarkIds = [];
          this.store.setHighlightedObjectiveId(null);
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(`🔒 ${res.summary}`, "success");
        });
      return;
    }

    if (cfg.scenarioId === "the_high_ground") {
      const objGroups = collectObjectiveGroups(state);
      if (this.postDeploySecretKey !== key) {
        this.postDeploySecretKey = key;
        this.postDeploySecretSide = side;
        this.postDeployPriorityObjId = objGroups[0]?.objectiveId ?? null;
        this.postDeployAssetId = null;
        this.postDeployMarkIds = [];
      }

      const objPillsHtml = objGroups
        .map((g) => {
          const selected = this.postDeployPriorityObjId === g.objectiveId;
          return `<button type="button" class="cbt-choice-pill${
            selected ? " is-selected" : ""
          }" role="radio" aria-checked="${
            selected ? "true" : "false"
          }" data-pds-obj="${escapeHtml(g.objectiveId)}">${
            selected ? "✓ " : ""
          }${escapeHtml(g.label)} (${g.maxTopZ.toFixed(1)}")</button>`;
        })
        .join("");

      const canLock = Boolean(
        this.postDeployPriorityObjId &&
          objGroups.some((g) => g.objectiveId === this.postDeployPriorityObjId)
      );

      this.panelEl.classList.remove("hidden");
      this.panelEl.classList.add("is-bottom-bar");
      this.panelEl.innerHTML = `
        <div class="cbt-choice-bar post-deploy-secret-bar" data-pending-post-deploy="the_high_ground" data-pds-side="${side}">
          <div class="cbt-choice-context">
            <span class="cbt-step-badge is-hit">🕵 ${escapeHtml(
              sideName
            )} • Top Priority Objective</span>
            <span class="cbt-bar-status-pill is-info">Hover pill to highlight on map (+3 VP at Game End)</span>
          </div>
          <div class="cbt-choice-pills" role="radiogroup" aria-label="Top Priority Objective">
            ${objPillsHtml}
          </div>
          <div class="cbt-choice-apply-zone">
            <button type="button" id="pds-lock-btn" class="action-btn dice-roll-btn compact-btn cbt-resolve-btn cbt-bar-cta" data-pds-lock ${
              canLock ? "" : "disabled"
            }>✓ Lock Intel</button>
          </div>
        </div>
      `;

      this.panelEl
        .querySelectorAll<HTMLButtonElement>("[data-pds-obj]")
        .forEach((btn) => {
          const objId = btn.dataset.pdsObj ?? null;
          if (!objId) return;
          btn.addEventListener("pointerenter", () => {
            this.store.setHighlightedObjectiveId(objId);
          });
          btn.addEventListener("pointerleave", () => {
            // Guard #2: clear transient highlight on pointerleave
            this.store.setHighlightedObjectiveId(null);
          });
          btn.addEventListener("click", () => {
            this.postDeployPriorityObjId = objId;
            this.store.setHighlightedObjectiveId(objId);
            this.render();
            this.callbacks.onTogglesChanged?.();
          });
        });

      this.panelEl
        .querySelector<HTMLButtonElement>("#pds-lock-btn")
        ?.addEventListener("click", () => {
          const curState = this.store.getState();
          const desc = getScenarioDescriptor(curState.matchConfig?.scenarioId);
          const res = applyMatchAction(
            curState,
            {
              type: "select_scenario_post_deploy",
              side,
              priorityObjectiveId: this.postDeployPriorityObjId,
            },
            this.store.getRuleset(),
            desc
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          // Guard #2 + Hotseat masking: clear transient highlight and selection immediately!
          this.postDeploySecretKey = "";
          this.postDeploySecretSide = null;
          this.postDeployPriorityObjId = null;
          this.store.setHighlightedObjectiveId(null);
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(`🔒 ${res.summary}`, "success");
        });
    }
  }

  private renderPendingPostDamageBar(
    state: MatchState,
    pending: {
      reactionId: string;
      awaitingSide: "south" | "north";
      payload: PendingCombatPostDamagePayload;
    }
  ): void {
    const ruleset = this.store.getRuleset();
    const p = pending.payload;
    const fin = p.finalization;
    const attacker = this.store.findUnitProfile(fin.attackerId);

    type Step3Opt = {
      id: string;
      label: string;
      dataAttrs: Record<string, string>;
    };
    const options: Step3Opt[] = [];
    let title = "Post-Damage Choice";
    let hookKind = "generic";
    let defaultChoiceId = "";

    if (p.blessedMillstoneEligible) {
      title = "Blessed Millstone (Weighted with Sin)";
      hookKind = "millstone";
      const baseMove = attacker
        ? resolveEffectiveUnitMoveCharacteristic(
            attacker,
            ruleset.catalog,
            state
          ).effectiveMoveCharacteristicInches
        : 6;
      options.push(
        {
          id: "drop",
          label: `🪨 Drop Millstone (Move ${baseMove - 1}" → ${
            baseMove + 1
          }" • Lose extra +1 InjD vs Down)`,
          dataAttrs: { "s3-millstone": "drop" },
        },
        {
          id: "keep",
          label: `⛓ Keep Millstone (Stay ${
            baseMove - 1
          }" Move • Keep extra +1 InjD vs Down)`,
          dataAttrs: { "s3-millstone": "keep" },
        }
      );
      defaultChoiceId = "drop";
    } else if (p.knightlyCodeEligible) {
      title = "Knightly Code";
      hookKind = "knightly";
      if (p.knightlyCodeCanGainSelfBlessing) {
        options.push({
          id: "blessing",
          label: "+1 ✦ Blessing (Self)",
          dataAttrs: { "s3-knightly": "blessing" },
        });
      }
      for (const ally of p.knightlyCodeWoundedAllies ?? []) {
        options.push({
          id: `ally:${ally.unitId}`,
          label: `−1 🩸 [${ally.code}]`,
          dataAttrs: { "s3-knightly-ally": ally.unitId },
        });
      }
      options.push({
        id: "skip",
        label: "Skip",
        dataAttrs: { "s3-knightly": "skip" },
      });
      defaultChoiceId = options[0]?.id ?? "skip";
    } else if (p.parasiteHostEligible) {
      title = "Parasite Host";
      hookKind = "parasite";
      if (p.parasiteCanRemoveBlood) {
        options.push({
          id: "remove_blood",
          label: "−1 🩸 Blood",
          dataAttrs: { "s3-parasite": "remove_blood" },
        });
      }
      if (p.parasiteCanRemoveInfection) {
        options.push({
          id: "remove_infection",
          label: "−1 ☣ Infect",
          dataAttrs: { "s3-parasite": "remove_infection" },
        });
      }
      options.push({
        id: "keep",
        label: "Keep Markers",
        dataAttrs: { "s3-parasite": "keep" },
      });
      defaultChoiceId = options[0]?.id ?? "keep";
    } else if (p.visceraSelfSacrificeEligible) {
      title = "Self Sacrifice (Viscera Cannon)";
      hookKind = "viscera";
      options.push({
        id: "0",
        label: "0 (Skip)",
        dataAttrs: { "s3-viscera": "0" },
      });
      for (let n = 1; n <= p.visceraMaxPump; n++) {
        options.push({
          id: String(n),
          label: `+${n}🩸 → +${n}☣`,
          dataAttrs: { "s3-viscera": String(n) },
        });
      }
      defaultChoiceId = p.visceraMaxPump >= 1 ? "1" : "0";
    }

    const primaryOutcomeBadge = /out of action|ooa/i.test(p.injurySummaryText)
      ? "💀 Out of Action"
      : "✓ Hit Resolved";

    this.renderUnifiedPostRollChoiceBar({
      reactionKey: `${pending.reactionId}:${hookKind}`,
      containerDataAttr: 'data-pending-combat-step="combat_post_damage"',
      badgeText: `✦ ${attacker?.code ?? fin.attackerId} • ${title}`,
      badgeClass: "cbt-step-badge is-hit",
      outcomeBadgeText: primaryOutcomeBadge,
      outcomeBadgeClass: "is-good",
      rollBreakdown: p.injurySummaryText,
      targetLabel: null,
      options,
      defaultChoiceId,
      onApply: (selectedId) => {
        if (hookKind === "millstone") {
          const c = selectedId === "keep" ? "keep" : "drop";
          this.handleResolvePostDamage({ blessedMillstoneChoice: c });
        } else if (hookKind === "knightly") {
          if (selectedId === "blessing") {
            this.handleResolvePostDamage({
              knightlyCodeChoice: { kind: "blessing" },
            });
          } else if (selectedId.startsWith("ally:")) {
            this.handleResolvePostDamage({
              knightlyCodeChoice: {
                kind: "heal_blood",
                targetUnitId: selectedId.slice(5),
              },
            });
          } else {
            this.handleResolvePostDamage({
              knightlyCodeChoice: { kind: "skip" },
            });
          }
        } else if (hookKind === "parasite") {
          const c = (selectedId as "remove_blood" | "remove_infection" | "keep") ?? "keep";
          this.handleResolvePostDamage({ parasiteHostChoice: c });
        } else if (hookKind === "viscera") {
          const n = Number(selectedId);
          this.handleResolvePostDamage({
            visceraSelfSacrificeCount: Number.isFinite(n) ? n : 0,
          });
        }
      },
    });
  }

  private renderPendingSpecialChoiceBar(
    _state: MatchState,
    pending: PendingSpecialActionChoice
  ): void {
    const ruleset = this.store.getRuleset();
    const actor = this.store.findUnitProfile(pending.actorUnitId);
    const target = this.store.findUnitProfile(pending.targetUnitId);
    const actionName = getSpecialActionDisplayName(pending.actionId);

    // Compact single-row post-roll D3 Split + Stand-Up Allocator (`Arise and be Healed!` / `'Ilm al-Mīzān`)
    if (pending.d3Allocator) {
      const alloc = pending.d3Allocator;
      if (this.d3AllocReactionId !== pending.reactionId) {
        this.d3AllocReactionId = pending.reactionId;
        this.d3AllocStandUp = alloc.defaultStandUp;
        this.d3AllocBlood = alloc.defaultRemoveBlood;
        this.d3AllocInfect = alloc.defaultRemoveInfection;
      }
      const maxBloodNow = Math.min(
        alloc.removableBlood,
        Math.max(0, alloc.d3Roll - this.d3AllocInfect)
      );
      const maxInfectNow = Math.min(
        alloc.removableInfection,
        Math.max(0, alloc.d3Roll - this.d3AllocBlood)
      );
      const usedBudget = this.d3AllocBlood + this.d3AllocInfect;

      const standBtnHtml = alloc.targetIsDown
        ? `<button
            type="button"
            id="cbt-d3-stand-btn"
            class="cbt-d3-stand-toggle ${
              this.d3AllocStandUp && alloc.canStandUp ? "active" : ""
            }"
            ${!alloc.canStandUp ? "disabled" : ""}
            title="${escapeHtml(
              alloc.canStandUp
                ? "Stand target up at no cost to movement"
                : alloc.standUpBlockedReason ?? "Target cannot stand up"
            )}"
          >${this.d3AllocStandUp && alloc.canStandUp ? "✓ Stand Up" : "☐ Stand Up"}</button>`
        : "";

      const bloodCtrlHtml =
        alloc.removableBlood > 0
          ? `
            <div class="cbt-bar-stepper-cell" title="Remove Blood Markers (budget ${usedBudget}/${alloc.d3Roll})">
              <span class="cbt-bar-lbl">🩸 Blood</span>
              <button type="button" class="step-btn" data-d3-step="blood:-1" ${
                this.d3AllocBlood <= 0 ? "disabled" : ""
              }>−</button>
              <strong data-d3-val="blood">${this.d3AllocBlood}</strong>
              <button type="button" class="step-btn" data-d3-step="blood:1" ${
                this.d3AllocBlood >= maxBloodNow ? "disabled" : ""
              }>+</button>
            </div>
          `
          : alloc.bloodBlockedReason
          ? `<span class="cbt-bar-status-pill is-warn" title="${escapeHtml(
              alloc.bloodBlockedReason
            )}">🩸 Blocked</span>`
          : "";

      const infectCtrlHtml =
        alloc.removableInfection > 0
          ? `
            <div class="cbt-bar-stepper-cell is-infection-stepper" title="Remove Infection Markers (budget ${usedBudget}/${alloc.d3Roll})">
              <span class="cbt-bar-lbl">☣ Infect</span>
              <button type="button" class="step-btn" data-d3-step="infect:-1" ${
                this.d3AllocInfect <= 0 ? "disabled" : ""
              }>−</button>
              <strong data-d3-val="infect">${this.d3AllocInfect}</strong>
              <button type="button" class="step-btn" data-d3-step="infect:1" ${
                this.d3AllocInfect >= maxInfectNow ? "disabled" : ""
              }>+</button>
            </div>
          `
          : "";

      this.panelEl.classList.remove("hidden");
      this.panelEl.classList.add("is-bottom-bar");
      this.panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-main-row cbt-special-choice-row cbt-d3-alloc-bar" data-pending-special-choice="${escapeHtml(
          pending.actionId
        )}" data-d3-allocator="true">
          <span class="cbt-mode-badge mode-special">✨ ${escapeHtml(
            actionName
          )} — D3 = ${alloc.d3Roll}</span>
          ${
            alloc.rollBreakdown
              ? `<span class="cbt-bar-status-pill is-good cbt-roll-breakdown-pill" data-roll-breakdown>${escapeHtml(
                  alloc.rollBreakdown
                )}</span>`
              : ""
          }
          ${
            target
              ? `<span class="cbt-bar-status-pill">→ [${escapeHtml(
                  target.code
                )}] ${escapeHtml(target.name)}</span>`
              : ""
          }
          ${standBtnHtml}
          ${bloodCtrlHtml}
          ${infectCtrlHtml}
          <div class="cbt-bar-actions-right">
            <button type="button" id="cbt-d3-apply-btn" class="cbt-roll-btn" data-sp-choice="d3_allocate">✓ Apply Heal</button>
          </div>
        </div>
      `;

      this.panelEl
        .querySelector<HTMLButtonElement>("#cbt-d3-stand-btn")
        ?.addEventListener("click", () => {
          if (!alloc.canStandUp) return;
          this.d3AllocStandUp = !this.d3AllocStandUp;
          this.render();
        });

      this.panelEl
        .querySelectorAll<HTMLButtonElement>("[data-d3-step]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const [kind, dStr] = (btn.dataset.d3Step ?? "").split(":");
            const delta = Number(dStr);
            if (!Number.isFinite(delta)) return;
            if (kind === "blood") {
              this.d3AllocBlood = Math.max(
                0,
                Math.min(maxBloodNow, this.d3AllocBlood + delta)
              );
            } else if (kind === "infect") {
              this.d3AllocInfect = Math.max(
                0,
                Math.min(maxInfectNow, this.d3AllocInfect + delta)
              );
            }
            this.render();
          });
        });

      this.panelEl
        .querySelector<HTMLButtonElement>("#cbt-d3-apply-btn")
        ?.addEventListener("click", () => {
          const curState = this.store.getState();
          const curActor = this.store.findUnitProfile(pending.actorUnitId);
          const side = curActor?.side ?? curState.activeSide ?? "south";
          const res = applyMatchAction(
            curState,
            {
              type: "resolve_special_choice",
              side,
              reactionId: pending.reactionId,
              choice: "d3_allocate",
              standUp: this.d3AllocStandUp && alloc.canStandUp,
              removeBlood: this.d3AllocBlood,
              removeInfection: this.d3AllocInfect,
            },
            ruleset
          );
          if (!res.ok) {
            this.callbacks.onToast(`⛔ ${res.reason}`, "error");
            return;
          }
          this.d3AllocReactionId = "";
          this.store.replaceMatchState(res.state);
          const remaining = extractUnitSpecialActions(
            res.state,
            ruleset,
            pending.actorUnitId
          ).filter((o) => o.enabled);
          if (
            remaining.length === 0 ||
            res.state.activeActivation?.unitId !== pending.actorUnitId
          ) {
            this.specialActionsAttackerId = null;
            this.specialActionSelectedId = null;
            this.specialActionTargetId = null;
          } else {
            this.specialActionSelectedId = remaining[0].actionId;
            this.specialActionTargetId =
              remaining[0].legalTargets[0]?.unitId ?? null;
          }
          this.callbacks.onToast(`★ ${res.summary}`, "success");
          this.callbacks.onActionResolved?.();
          this.render();
          this.callbacks.onTogglesChanged?.();
        });
      return;
    }

    // Compact single-row Trade Samples split allocator (`Scenario VIII: From Below`)
    if (pending.tradeAllocator) {
      const trade = pending.tradeAllocator;
      if (this.tradeAllocReactionId !== pending.reactionId) {
        this.tradeAllocReactionId = pending.reactionId;
        this.tradeAllocSelfCount = trade.defaultSelfFinalCount;
      }
      const selfCount = Math.max(
        0,
        Math.min(trade.totalSamples, this.tradeAllocSelfCount)
      );
      const allyCount = trade.totalSamples - selfCount;

      this.panelEl.classList.remove("hidden");
      this.panelEl.classList.add("is-bottom-bar");
      this.panelEl.innerHTML = `
        <div class="cbt-bar-row cbt-bar-main-row cbt-special-choice-row" data-pending-special-choice="scenario_trade_samples" data-trade-allocator="true">
          <span class="cbt-mode-badge mode-special">🧪 Trade Samples (${trade.totalSamples} total)</span>
          <div class="cbt-bar-stepper-cell" title="Samples kept by [${escapeHtml(
            trade.selfCode
          )}]">
            <span class="cbt-bar-lbl">[${escapeHtml(trade.selfCode)}]</span>
            <button type="button" class="step-btn" data-trade-step="-1" ${
              selfCount <= 0 ? "disabled" : ""
            }>−</button>
            <strong data-trade-val="self">${selfCount}</strong>
            <button type="button" class="step-btn" data-trade-step="1" ${
              selfCount >= trade.totalSamples ? "disabled" : ""
            }>+</button>
          </div>
          <span class="cbt-bar-status-pill is-info">↔ [${escapeHtml(
            trade.allyCode
          )}]: <strong>${allyCount}</strong></span>
          <div class="cbt-bar-actions-right">
            <button type="button" id="cbt-trade-apply-btn" class="cbt-roll-btn" data-sp-choice="trade_split">✓ Apply Trade</button>
          </div>
        </div>
      `;

      this.panelEl
        .querySelectorAll<HTMLButtonElement>("[data-trade-step]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const delta = Number(btn.dataset.tradeStep ?? "0");
            if (!Number.isFinite(delta)) return;
            this.tradeAllocSelfCount = Math.max(
              0,
              Math.min(trade.totalSamples, selfCount + delta)
            );
            this.render();
          });
        });

      this.panelEl
        .querySelector<HTMLButtonElement>("#cbt-trade-apply-btn")
        ?.addEventListener("click", () => {
          const curState = this.store.getState();
          const curActor = this.store.findUnitProfile(pending.actorUnitId);
          const side = curActor?.side ?? curState.activeSide ?? "south";
          const res = applyMatchAction(
            curState,
            {
              type: "resolve_special_choice",
              side,
              reactionId: pending.reactionId,
              choice: "trade_split",
              tradeSelfFinalCount: selfCount,
            },
            ruleset
          );
          if (!res.ok) {
            this.callbacks.onToast(`⛔ ${res.reason}`, "error");
            return;
          }
          this.tradeAllocReactionId = "";
          this.store.replaceMatchState(res.state);
          const remaining = extractUnitSpecialActions(
            res.state,
            ruleset,
            pending.actorUnitId
          ).filter((o) => o.enabled);
          if (
            remaining.length === 0 ||
            res.state.activeActivation?.unitId !== pending.actorUnitId
          ) {
            this.specialActionsAttackerId = null;
            this.specialActionSelectedId = null;
            this.specialActionTargetId = null;
          } else {
            this.specialActionSelectedId = remaining[0].actionId;
            this.specialActionTargetId =
              remaining[0].legalTargets[0]?.unitId ?? null;
          }
          this.callbacks.onToast(`🧪 ${res.summary}`, "success");
          this.callbacks.onActionResolved?.();
          this.render();
          this.callbacks.onTogglesChanged?.();
        });
      return;
    }

    const tierBadge =
      pending.outcome === "CRITICAL" ? "⚡ Critical" : "✓ Success";

    this.renderUnifiedPostRollChoiceBar({
      reactionKey: `${pending.reactionId}:special:${pending.actionId}`,
      containerDataAttr: `data-pending-special-choice="${escapeHtml(
        pending.actionId
      )}"`,
      badgeText: `★ ${actor?.code ?? "UNIT"} • ${actionName}`,
      badgeClass: "cbt-mode-badge mode-special",
      outcomeBadgeText: tierBadge,
      outcomeBadgeClass:
        pending.outcome === "CRITICAL" ? "is-caution" : "is-good",
      rollBreakdown: pending.rollBreakdown ?? null,
      targetLabel: target ? `Target: [${target.code}] ${target.name}` : null,
      options: pending.options.map((opt) => ({
        id: opt.choiceId,
        label: opt.label,
        dataAttrs: { "sp-choice": opt.choiceId },
      })),
      defaultChoiceId: pending.options[0]?.choiceId ?? "",
      onApply: (selectedId) => {
        const choice = selectedId as SpecialChoiceOptionId;
        if (!choice) return;
        const curState = this.store.getState();
        const curActor = this.store.findUnitProfile(pending.actorUnitId);
        const side = curActor?.side ?? curState.activeSide ?? "south";
        const res = applyMatchAction(
          curState,
          {
            type: "resolve_special_choice",
            side,
            reactionId: pending.reactionId,
            choice,
          },
          ruleset
        );
        if (!res.ok) {
          this.callbacks.onToast(`⛔ ${res.reason}`, "error");
          return;
        }
        this.store.replaceMatchState(res.state);
        const remaining = extractUnitSpecialActions(
          res.state,
          ruleset,
          pending.actorUnitId
        ).filter((o) => o.enabled);
        if (
          remaining.length === 0 ||
          res.state.activeActivation?.unitId !== pending.actorUnitId
        ) {
          this.specialActionsAttackerId = null;
          this.specialActionSelectedId = null;
          this.specialActionTargetId = null;
        } else {
          this.specialActionSelectedId = remaining[0].actionId;
          this.specialActionTargetId =
            remaining[0].legalTargets[0]?.unitId ?? null;
        }
        this.callbacks.onToast(`★ ${res.summary}`, "success");
        this.callbacks.onActionResolved?.();
        this.render();
        this.callbacks.onTogglesChanged?.();
      },
    });
  }

  /**
   * Resolves the currently active queued Retreat Free Strike using the bar's
   * chosen marker spends / manual modifiers / physical dice.
   */
  resolvePendingRetreatFreeStrike(): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingRetreatFreeStrike(state);
    if (!pending) return false;

    const manualActionDice = this.retreatFsShowManual
      ? parseManualDiceCsv(this.retreatFsManualActCsv)
      : null;
    const manualInjuryDice = this.retreatFsShowManual
      ? parseManualDiceCsv(this.retreatFsManualInjCsv)
      : null;

    const res = applyMatchAction(
      state,
      {
        type: "resolve_retreat_free_strike",
        side: pending.awaitingSide,
        reactionId: pending.reactionId,
        ...(this.retreatFsStrikerBless > 0
          ? { attackerBlessingSpent: this.retreatFsStrikerBless }
          : {}),
        ...(this.retreatFsStrikerBlood > 0
          ? { attackerBloodSpentByOpponent: this.retreatFsStrikerBlood }
          : {}),
        attackerInfectionSpentByOpponent: this.retreatFsStrikerInfect,
        ...(this.retreatFsManualActD !== 0
          ? { manualActionDiceMod: this.retreatFsManualActD }
          : {}),
        ...(this.retreatFsTargetBlood > 0
          ? { spendTargetBlood: this.retreatFsTargetBlood }
          : {}),
        spendTargetInfection: this.retreatFsTargetInfect,
        ...(this.retreatFsTargetBless > 0
          ? { spendTargetBlessings: this.retreatFsTargetBless }
          : {}),
        ...(this.retreatFsUseBloodbath ? { useBloodbath: true } : {}),
        ...(this.retreatFsManualInjD !== 0
          ? { manualInjuryDiceMod: this.retreatFsManualInjD }
          : {}),
        ...(this.retreatFsManualFlat !== 0
          ? { manualFlatInjuryMod: this.retreatFsManualFlat }
          : {}),
        ...(manualActionDice ? { manualActionDice } : {}),
        ...(manualInjuryDice ? { manualInjuryDice } : {}),
      },
      ruleset
    );
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason}`, "error");
      return false;
    }

    this.resetRetreatFsModifiers();
    this.store.replaceMatchState(res.state);
    const halted =
      getPendingRetreatFreeStrike(res.state) === null &&
      res.state.activeActivation?.unitId !== pending.retreatingUnitId;
    this.callbacks.onToast(
      halted ? `💀 ${res.summary}` : `⚔ ${res.summary}`,
      halted ? "error" : "info"
    );
    this.callbacks.onActionResolved?.();
    this.render();
    this.callbacks.onTogglesChanged?.();
    return true;
  }

  /**
   * Cancels a staged Retreat before the first Free Strike die is rolled (`anyRollMade === false`),
   * restoring the retreating model's Move/Retreat action unspent.
   */
  cancelPendingRetreatFreeStrike(): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const pending = getPendingRetreatFreeStrike(state);
    if (!pending || pending.anyRollMade) return false;

    const res = applyMatchAction(
      state,
      {
        type: "cancel_retreat_free_strike",
        side: pending.retreatingSide,
        reactionId: pending.reactionId,
      },
      ruleset
    );
    if (!res.ok) {
      this.callbacks.onToast(`⛔ ${res.reason}`, "error");
      return false;
    }

    this.retreatFsKey = "";
    this.resetRetreatFsModifiers();
    this.callbacks.onResetCombatFxNonces?.();
    this.store.replaceMatchState(res.state);
    this.callbacks.onToast(`↩ ${res.summary}`, "info");
    this.render();
    this.callbacks.onTogglesChanged?.();
    return true;
  }

  private renderPendingRetreatFreeStrikeBar(
    state: MatchState,
    pending: PendingRetreatFreeStrikeInfo
  ): void {
    const ruleset = this.store.getRuleset();
    const strike = pending.currentStrike;
    if (!strike) return;

    const fsKey = `${pending.reactionId}:${pending.currentIndex}`;
    if (fsKey !== this.retreatFsKey) {
      this.retreatFsKey = fsKey;
      this.resetRetreatFsModifiers();
    }

    const strikerProf = this.store.findUnitProfile(strike.strikerId);
    const strikerState = state.units[strike.strikerId];
    const retProf = this.store.findUnitProfile(pending.retreatingUnitId);
    const retState = state.units[pending.retreatingUnitId];
    if (!strikerProf || !strikerState || !retProf || !retState) return;

    // Clamp live marker spends against current striker / retreater marker counts
    const rfsOppIsHuman = resolveSideController(state, retProf.side) === "human";
    const strikerBlessMax = strikerState.markers.blessing ?? 0;
    const strikerPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: strikerProf,
      uState: strikerState,
      catalog: ruleset.catalog,
      isMeleeAttack: true,
    });
    const strikerBloodMax = rfsOppIsHuman ? strikerPools.bloodMax : 0;
    const strikerInfectMax = rfsOppIsHuman ? strikerPools.infectionMax : 0;
    const oppOverindulgence = sideHasOverindulgence(
      state,
      ruleset.catalog,
      retProf.side
    );
    this.retreatFsStrikerBless = Math.max(
      0,
      Math.min(strikerBlessMax, this.retreatFsStrikerBless)
    );
    this.retreatFsStrikerBlood = clampOverindulgenceEnemyBloodSpend(
      this.retreatFsStrikerBlood,
      strikerBloodMax,
      oppOverindulgence
    );
    this.retreatFsStrikerInfect = Math.max(
      0,
      Math.min(strikerInfectMax, this.retreatFsStrikerInfect)
    );

    const retDown = retState.flags.includes("down");
    const bgDiscount = getBlackGrailBloodbathDiscount(
      strikerProf,
      ruleset.catalog
    );
    const bbCost = getBloodbathMarkerCost(retDown, bgDiscount);
    const retPool = getTargetInjuryMarkerPool(
      retProf,
      retState,
      ruleset.catalog,
      bbCost,
      this.retreatFsUseBloodbath
    );
    if (this.retreatFsUseBloodbath && !retPool.bloodbathAvailable) {
      this.retreatFsUseBloodbath = false;
    }
    const retMaxBlood = retPool.maxExtraBloodDice;
    const retMaxInfect = retPool.maxExtraInfectionDice;
    const retBlessMax = retState.markers.blessing ?? 0;
    this.retreatFsTargetBlood = Math.max(
      0,
      Math.min(retMaxBlood, this.retreatFsTargetBlood)
    );
    this.retreatFsTargetInfect = Math.max(
      0,
      Math.min(retMaxInfect, this.retreatFsTargetInfect)
    );
    this.retreatFsTargetBless = Math.max(
      0,
      Math.min(retBlessMax, this.retreatFsTargetBless)
    );
    const rfsBbLabel = formatBloodbathMixLabel(retPool, bbCost, "3D6");

    const preview = this.buildPendingRetreatFreeStrikePreview();
    const odds = preview?.odds;
    const oddsBadgeHtml = odds
      ? `<span class="cbt-bar-status-pill is-info" data-rfs-odds>Hit ${formatOddsPercent(
          odds.action.hitProb
        )} • Down ${formatOddsPercent(odds.downProb)} • Kill ${formatOddsPercent(
          odds.outOfActionProb
        )}</span>`
      : "";

    const secondSwingTerm =
      strike.subAttackIndex >= 2
        ? preview?.actionModifiers.find(
            (m) =>
              m.value < 0 &&
              (/off-hand/i.test(m.label) || /champion/i.test(m.label))
          ) ?? null
        : null;
    const secondSwingHtml = secondSwingTerm
      ? `<span class="cbt-bar-status-pill is-warn" data-rfs-second-swing>${escapeHtml(
          secondSwingTerm.label
        )} ${secondSwingTerm.value}D</span>`
      : "";

    const weaponDisplay =
      strike.subAttackTotal > 1
        ? `${strike.weaponLabel} (${strike.subAttackIndex}/${strike.subAttackTotal})`
        : strike.weaponLabel;
    const stepDisplay = `${pending.currentIndex + 1}/${pending.totalStrikes}`;
    const cancelDisabled = pending.anyRollMade;

    const physRowHtml = this.retreatFsShowManual
      ? `
        <div class="cbt-bar-substrip cbt-bar-phys-strip">
          <span class="cbt-bar-lbl">🎲 Physical D6s</span>
          <input type="text" id="cbt-rfs-man-act-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Action D6s (e.g. 5,4)" value="${escapeHtml(
            this.retreatFsManualActCsv
          )}" />
          <input type="text" id="cbt-rfs-man-inj-csv" class="field-input compact-input cbt-bar-csv-input" placeholder="Injury D6s (e.g. 6,3)" value="${escapeHtml(
            this.retreatFsManualInjCsv
          )}" />
        </div>
      `
      : "";

    const strikerIsDownPenalty = Boolean(
      strikerState.flags.includes("down") &&
        !unitHasGures(strikerProf, ruleset.catalog)
    );
    const strikerCodeDisplay = strikerIsDownPenalty
      ? `${strikerProf.code} ↓ (-1D)`
      : strikerProf.code;

    this.panelEl.classList.remove("hidden");
    this.panelEl.classList.add("is-bottom-bar");
    this.panelEl.innerHTML = `
      <div class="cbt-bar-row cbt-bar-row-1 cbt-rfs-row-1" data-pending-retreat-free-strike="${escapeHtml(
        pending.reactionId
      )}">
        <span class="cbt-mode-badge mode-freestrike" data-rfs-header>⚠ Free Strike (${stepDisplay}): [${escapeHtml(
          strikerCodeDisplay
        )}] ${escapeHtml(weaponDisplay)} → [${escapeHtml(retProf.code)}]</span>
        ${oddsBadgeHtml}
        ${secondSwingHtml}
        <button type="button" id="cbt-rfs-toggle-manual" class="mini-btn cbt-bar-phys-btn ${
          this.retreatFsShowManual ? "primary-mini" : ""
        }" title="Enter physical tabletop D6 rolls manually">🎲 Physical Dice</button>
        <div class="cbt-bar-row1-right">
          <button type="button" id="cbt-rfs-roll-btn" class="action-btn dice-roll-btn compact-btn cbt-bar-cta" title="Roll queued Free Strike (${stepDisplay})">🎲 Roll Free Strike (${stepDisplay})</button>
          <button type="button" id="cbt-rfs-cancel-btn" class="mini-btn cbt-bar-close-btn" ${
            cancelDisabled ? "disabled" : ""
          } title="${
            cancelDisabled
              ? "Cannot cancel Retreat after a Free Strike roll has been made"
              : "Cancel Retreat before rolling Free Strikes (Move/Retreat stays unspent)"
          }">✕ Cancel Retreat</button>
        </div>
      </div>
      <div class="cbt-bar-row cbt-bar-row-2 cbt-rfs-row-2">
        <div class="cbt-bar-step-group" title="Success Roll Modifiers">
          <div class="cbt-bar-stepper-cell" title="Spend Striker Blessing Markers (+1D each, max ${strikerBlessMax})">
            <span class="cbt-bar-lbl">Striker Bless (+1D) <em>/${strikerBlessMax}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-atk-bless",
              min: 0,
              max: strikerBlessMax,
              value: this.retreatFsStrikerBless,
            })}
          </div>
          ${
            rfsOppIsHuman
              ? `
                <div class="opp-spend-group" data-opp-spend-group="rfs" title="Opposing player only: spend markers on the acting model for -1 DICE each">
                  <span class="opp-spend-tag">Opponent:</span>
                  <div class="cbt-bar-stepper-cell" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${strikerBloodMax})">
                    <span class="cbt-bar-lbl">🩸 Blood (−1D) <em>/${strikerBloodMax}</em></span>
                    ${renderDarkStepperHtml({
                      id: "cbt-rfs-atk-blood",
                      min: 0,
                      max: strikerBloodMax,
                      value: this.retreatFsStrikerBlood,
                    })}
                  </div>
                  ${
                    strikerInfectMax > 0
                      ? `
                        <div class="cbt-bar-stepper-cell is-infection-stepper" title="Opposing player only: spend markers on the acting model for -1 DICE each (max ${strikerInfectMax})">
                          <span class="cbt-bar-lbl">☣ Infect (−1D) <em>/${strikerInfectMax}</em></span>
                          ${renderDarkStepperHtml({
                            id: "cbt-rfs-atk-infect",
                            min: 0,
                            max: strikerInfectMax,
                            value: this.retreatFsStrikerInfect,
                          })}
                        </div>
                      `
                      : ""
                  }
                </div>
              `
              : ""
          }
          <div class="cbt-bar-stepper-cell" title="Manual Action ±DICE">
            <span class="cbt-bar-lbl">±ActD</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-actd",
              min: -6,
              max: 6,
              value: this.retreatFsManualActD,
            })}
          </div>
        </div>
        <span class="cbt-bar-vsep" aria-hidden="true"></span>
        <div class="cbt-bar-step-group" title="Injury Roll Modifiers">
          <div class="cbt-bar-stepper-cell" title="Spend Retreater Blood Markers (+1 Injury Dice each, max ${retMaxBlood})">
            <span class="cbt-bar-lbl">🩸 Blood (+1 InjD) <em>/${retMaxBlood}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-tgt-blood",
              min: 0,
              max: retMaxBlood,
              value: this.retreatFsTargetBlood,
            })}
          </div>
          ${
            retPool.infection > 0 && !retPool.infectionExtraBlocked
              ? `
                <div class="cbt-bar-stepper-cell is-infection-stepper" title="Spend Retreater Infection Markers (+1 Injury Dice each, max ${retMaxInfect})">
                  <span class="cbt-bar-lbl">☣ Infect (+1 InjD) <em>/${retMaxInfect}</em></span>
                  ${renderDarkStepperHtml({
                    id: "cbt-rfs-tgt-infect",
                    min: 0,
                    max: retMaxInfect,
                    value: this.retreatFsTargetInfect,
                  })}
                </div>
              `
              : ""
          }
          <div class="cbt-bar-stepper-cell" title="Spend Retreater Blessing Markers (−1 Injury Dice each, max ${retBlessMax})">
            <span class="cbt-bar-lbl">✦ Bless (−1 InjD) <em>/${retBlessMax}</em></span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-tgt-bless",
              min: 0,
              max: retBlessMax,
              value: this.retreatFsTargetBless,
            })}
          </div>
          <button type="button" id="cbt-rfs-bloodbath" class="mini-chip ${
            this.retreatFsUseBloodbath ? "active" : ""
          }" ${retPool.bloodbathAvailable ? "" : "disabled"} title="${
            retPool.bloodbathAvailable
              ? `Bloodbath: spend ${bbCost} Blood+Infection on [${retProf.code}] → 3D6 Injury`
              : `Bloodbath requires ${bbCost} Blood+Infection on [${retProf.code}]`
          }">🩸 ${escapeHtml(rfsBbLabel)}</button>
          <div class="cbt-bar-stepper-cell" title="Manual Injury ±DICE">
            <span class="cbt-bar-lbl">±InjD</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-injd",
              min: -6,
              max: 6,
              value: this.retreatFsManualInjD,
            })}
          </div>
          <div class="cbt-bar-stepper-cell" title="Manual Flat Injury Modifier">
            <span class="cbt-bar-lbl">±Flat</span>
            ${renderDarkStepperHtml({
              id: "cbt-rfs-man-flat",
              min: -6,
              max: 6,
              value: this.retreatFsManualFlat,
            })}
          </div>
        </div>
      </div>
      ${physRowHtml}
    `;

    const bindStepperNumber = (
      id: string,
      apply: (val: number) => void
    ): void => {
      this.panelEl
        .querySelector<HTMLInputElement>(`#${id}`)
        ?.addEventListener("change", (e) => {
          const raw = Number.parseInt((e.target as HTMLInputElement).value, 10);
          apply(Number.isFinite(raw) ? raw : 0);
          this.render();
          this.callbacks.onTogglesChanged?.();
        });
    };

    bindStepperNumber("cbt-rfs-atk-bless", (v) => {
      this.retreatFsStrikerBless = Math.max(0, Math.min(strikerBlessMax, v));
    });
    bindStepperNumber("cbt-rfs-atk-blood", (v) => {
      this.retreatFsStrikerBlood = Math.max(0, Math.min(strikerBloodMax, v));
    });
    bindStepperNumber("cbt-rfs-atk-infect", (v) => {
      this.retreatFsStrikerInfect = Math.max(0, Math.min(strikerInfectMax, v));
    });
    bindStepperNumber("cbt-rfs-man-actd", (v) => {
      this.retreatFsManualActD = Math.max(-6, Math.min(6, v));
    });
    bindStepperNumber("cbt-rfs-tgt-blood", (v) => {
      this.retreatFsTargetBlood = Math.max(0, Math.min(retMaxBlood, v));
    });
    bindStepperNumber("cbt-rfs-tgt-infect", (v) => {
      this.retreatFsTargetInfect = Math.max(0, Math.min(retMaxInfect, v));
    });
    bindStepperNumber("cbt-rfs-tgt-bless", (v) => {
      this.retreatFsTargetBless = Math.max(0, Math.min(retBlessMax, v));
    });
    bindStepperNumber("cbt-rfs-man-injd", (v) => {
      this.retreatFsManualInjD = Math.max(-6, Math.min(6, v));
    });
    bindStepperNumber("cbt-rfs-man-flat", (v) => {
      this.retreatFsManualFlat = Math.max(-6, Math.min(6, v));
    });

    this.panelEl
      .querySelectorAll<HTMLButtonElement>(".cbt-step-arrow[data-stepper-target]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.stepperTarget;
          const dir = btn.dataset.stepperDir === "-1" ? -1 : 1;
          if (!targetId) return;
          const input = this.panelEl.querySelector<HTMLInputElement>(
            `#${targetId}`
          );
          if (!input || input.disabled) return;
          const min = readInputBoundAttr(input, "min");
          const max = readInputBoundAttr(input, "max");
          const step = readInputBoundAttr(input, "step");
          const cur = Number.parseFloat(input.value);
          const next = stepDarkStepperValue(
            Number.isFinite(cur) ? cur : 0,
            dir,
            min,
            max,
            step
          );
          if (next === cur) return;
          input.value = String(next);
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-rfs-bloodbath")
      ?.addEventListener("click", () => {
        if (!retPool.bloodbathAvailable) return;
        this.retreatFsUseBloodbath = !this.retreatFsUseBloodbath;
        this.render();
        this.callbacks.onTogglesChanged?.();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-rfs-toggle-manual")
      ?.addEventListener("click", () => {
        this.retreatFsShowManual = !this.retreatFsShowManual;
        this.render();
      });

    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-rfs-man-act-csv")
      ?.addEventListener("input", (e) => {
        this.retreatFsManualActCsv = (e.target as HTMLInputElement).value;
      });

    this.panelEl
      .querySelector<HTMLInputElement>("#cbt-rfs-man-inj-csv")
      ?.addEventListener("input", (e) => {
        this.retreatFsManualInjCsv = (e.target as HTMLInputElement).value;
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-rfs-roll-btn")
      ?.addEventListener("click", () => {
        this.resolvePendingRetreatFreeStrike();
      });

    this.panelEl
      .querySelector<HTMLButtonElement>("#cbt-rfs-cancel-btn")
      ?.addEventListener("click", () => {
        this.cancelPendingRetreatFreeStrike();
      });
  }
}
