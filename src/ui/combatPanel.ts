import type {
  CombatCanvasBadge,
  CombatCanvasOverlaySpec,
} from "../engine/canvas";
import {
  getBloodbathMarkerCost,
  resolveGroundPointElevationZ,
} from "../engine/combat";
import { formatOddsPercent } from "../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitToPointLoS25D,
  getBaseRadiiInches,
  isUnitNonBlocking,
} from "../engine/geometry";
import type { EngineStore } from "../engine/state";
import type {
  CombatActionMenuGroup,
  CombatActionMode,
  CombatTargetingState,
  Point2D,
} from "../engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  clampOverindulgenceEnemyBloodSpend,
  collectGroundPointLoSOccluders,
  evaluateScatterRing,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  evaluatePetalsBlastShiftPoint,
  evaluateRendTheWorldLine,
  evaluateSinEaterReleasePoint,
  filterCombatActionsForMenuGroup,
  findStowedUnitInCarrier,
  getActiveInterruptFrame,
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
  getTargetInjuryMarkerPool,
  isHumanGameplayDispatchLocked,
  isPendingMultiStepCombatReaction,
  isSideAiControlled,
  isSupplyRaidMatch,
  listAttackableSupplyCachesForUnit,
  projectCursorToScatterAngle,
  resolveEffectiveTenderiserMaulMode,
  resolveMultiStepCombatLedgeFall,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  resolveSideController,
  sideHasOverindulgence,
  sinAllocationMapToDeductions,
  startMultiStepCombatSubAttack,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasWhipOfGod,
  validateScatterCandidatePoint,
  validateSupplyCacheAttackTarget,
  type CombatPreviewContext,
  type KnightlyCodePostDamageChoice,
  type MultiStepCombatResult,
  type PerTargetInjuryDecision,
  type UnitCombatActionOption,
  type UnitSpecialActionKey,
} from "../rulesets/v1_0";
import {
  clampCombatHudLogDragPosition,
  measureVisibleBenchTourBarRect,
  measureVisibleGloriousDeedsOverlayRect,
  resolveCombatHudLogPlacement,
} from "./bottomHudClearance";
import {
  mountJointPartnerBarInPanel,
} from "./combatPanel/jointPartnerBar";
import {
  bindInterruptResolvedBannerEvents,
  clampAndEvaluateDirectionalForcedMoveForUI,
  clampAndValidateInterruptEvadePickForUI,
  createInterruptChoiceBarState,
  dismissInterruptResolvedBanner,
  pickDefaultLegalInterruptDestinationForUI,
  renderInterruptResolvedBannerHtml,
  renderPendingInterruptBar,
  resetInterruptChoiceBarState,
} from "./combatPanel/interruptChoiceBar";
import {
  renderCombatActionPanel,
  type CombatActionStripTransientState,
} from "./combatPanel/actionStripAndTargeting";
import {
  renderHudCombatLog,
  type HudCombatLogState,
} from "./combatPanel/hudCombatLog";
import {
  createPostDeploySecretBarState,
  getStagedPostDeploySecretPreview,
  renderPendingPostDeploySecretBar,
  resetPostDeploySecretState,
} from "./combatPanel/postDeploySecretBar";
import {
  buildPendingPreInjuryHoverSnapshot,
  buildPendingRetreatFreeStrikePreview,
  cancelPendingRetreatFreeStrikeAction,
  createLedgeFallState,
  createPostRollChoiceState,
  createRetreatFreeStrikeState,
  createStep2PreInjuryState,
  renderPendingLedgeFallDrawer,
  renderPendingPostDamageBar,
  renderPendingPreInjuryDrawer,
  renderPendingRetreatFreeStrikeBar,
  renderPendingScatterBar,
  renderPendingSpecialChoiceBar,
  resetRetreatFsModifiers,
  resetStep2Transient,
  resolvePendingRetreatFreeStrikeAction,
} from "./combatPanel/reactionChoiceBars";
import {
  clearSpecialActionsSelection,
  createSpecialActionsBarState,
  executeSelectedSpecialAction,
  renderSpecialActionsBar,
  resetSpecialActionsModifiers,
} from "./combatPanel/specialActionsBar";
import {
  BLAST_GROUND_INNER_CORE_SNAP_RATIO,
  computeDarkStepperBoundsState,
  findInnerCoreBlastSnapTargetUnitId,
  parseManualDiceCsv,
  shouldDefaultGroundTargetMode,
  stepDarkStepperValue,
  type CombatPanelCallbacks,
  type DarkStepperBoundsState,
} from "./combatPanel/types";
import { makeDraggable, type DraggableController } from "./draggable";
import {
  clampManualSinAllocation,
  getTotalSinAllocated,
  isSinAllocationComplete,
  seedFrontlineSinQueue,
} from "./sinDonorChips";
import type { XcomStep2HoverSnapshot } from "./xcomHoverCard";

export {
  BLAST_GROUND_INNER_CORE_SNAP_RATIO,
  computeDarkStepperBoundsState,
  findInnerCoreBlastSnapTargetUnitId,
  shouldDefaultGroundTargetMode,
  stepDarkStepperValue,
  type CombatPanelCallbacks,
  type DarkStepperBoundsState,
};

export class CombatPanel {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: CombatPanelCallbacks;

  private panelEl: HTMLDivElement;
  private hudLogEl: HTMLDivElement;
  private hudLogState: HudCombatLogState = { expanded: false };
  private docked = false;
  private bottomBarMounted = false;
  private dockMountEl: HTMLElement | null = null;
  private showingTaediumUnitId: string | null = null;
  private panelDrag: DraggableController;
  private hudLogDrag: DraggableController;

  // Transient UI state while targeting/resolving an attack
  private ui: CombatActionStripTransientState = {
    toggles: {},
    perTargetModifiers: {},
    attackerSinAlloc: {},
    attackerSinQueue: { donorOrder: [], autoFilledCount: 0 },
    attackerSinSeeded: false,
    defenderSerpentSinAlloc: {},
    defenderSerpentSinQueue: { donorOrder: [], autoFilledCount: 0 },
    defenderSerpentSinSeeded: false,
    defenderOracleSinAlloc: {},
    defenderOracleSinQueue: { donorOrder: [], autoFilledCount: 0 },
    defenderOracleSinSeeded: false,
    scatterAngleDeg: 0,
    mortalSufferingCount: 0,
    mortalSufferingRecipientId: "",
    perversionStripCount: 0,
    oracleBeastCloakUsed: false,
    tormentorPullInches: 12,
    showManualDiceInputs: false,
    manualRedirectDieText: "",
    manualActionDiceText: "",
    manualInjuryDiceText: "",
    pendingManualLedgeChecks: [],
    manualLedgeSaveByUnit: {},
    manualLedgeFallInjByUnit: {},
    swingingAttackedTargetIds: [],
    activeDeckUnitId: null,
    lastAffectedTargetIds: [],
  };

  private lastAttackSignature = "";
  private lastActionScopeKey = "";

  // Sibling `★ Actions` bottom resolver state
  private sp = createSpecialActionsBarState();

  // Interactive Retreat Free Strike bar transient modifier state (resets per queued strike)
  private rfs = createRetreatFreeStrikeState();

  // Multi-step Step 2 (`combat_pre_injury`) transient drawer state (resets per reactionId)
  private step2 = createStep2PreInjuryState();

  // Interactive Ledge-Fall (`combat_ledge_fall`) transient drawer state (resets per reactionId+target)
  private ledge = createLedgeFallState();

  // Unified post-roll branch choice & allocator state
  private choiceState = createPostRollChoiceState();

  // Priority-0 Secret Intel state
  private secretState = createPostDeploySecretBarState();

  // Priority-0 Interrupt Stack bar state (M8B.1)
  private interruptState = createInterruptChoiceBarState();

  public setStagedInterruptEvadeDestination(
    dest: { x: number; y: number; z: number; rot: number } | null
  ): void {
    this.interruptState.stagedEvadeDest = dest ? { ...dest } : null;
    this.render();
  }

  public getStagedInterruptEvadeDestination(): {
    x: number;
    y: number;
    z: number;
    rot: number;
  } | null {
    return this.interruptState.stagedEvadeDest
      ? { ...this.interruptState.stagedEvadeDest }
      : null;
  }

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
    return getStagedPostDeploySecretPreview(
      this.store.getState(),
      this.secretState
    );
  }

  public dismissResolvedInterruptBanner(): boolean {
    return dismissInterruptResolvedBanner(this.interruptState, () =>
      this.render()
    );
  }

  public hasResolvedInterruptBanner(): boolean {
    return this.interruptState.resolvedBanner !== null;
  }

  public enableStep2BloodbathForTour(): boolean {
    if (this.panelEl.classList.contains("hidden")) return false;
    const bbBtn = this.panelEl.querySelector<HTMLButtonElement>(
      "button[data-s2-bb]"
    );
    if (bbBtn && !bbBtn.disabled && !bbBtn.classList.contains("active")) {
      bbBtn.click();
      return true;
    }
    return false;
  }

  /**
   * Triggers the primary enabled action button for an active pending reaction drawer
   * (`combat_pre_injury`, `combat_ledge_fall`, `combat_post_damage`, `retreat_free_strike`,
   * `special_action_choice`, or `post_deploy_secret`) so `Space` advances 1 sub-step at a time.
   * For board-placement interrupts (`SKIRMISHER` evade, `Puppet Master` ray, etc.),
   * auto-stages a legal default destination if none has been staged yet (`M8B.6`).
   */
  public triggerPrimaryPendingReactionAction(): boolean {
    if (this.panelEl.classList.contains("hidden")) return false;
    const state = this.store.getState();
    const topInt = getActiveInterruptFrame(state);
    if (
      topInt &&
      resolveSideController(state, topInt.controllerSide) === "human"
    ) {
      const needsDest =
        (topInt.kind === "evade_reposition" &&
          topInt.evadeSpec?.rolledAllowanceInches != null) ||
        (topInt.kind === "directional_forced_move" &&
          topInt.forcedMoveSpec != null) ||
        (topInt.payload?.rule === "petals_of_blood_roses" &&
          topInt.payload?.phase === "place");
      if (needsDest && !this.interruptState.stagedEvadeDest) {
        const defaultDest = pickDefaultLegalInterruptDestinationForUI({
          state,
          ruleset: this.store.getRuleset(),
          frame: topInt,
        });
        if (defaultDest) {
          this.setStagedInterruptEvadeDestination(defaultDest);
        }
      }
    }
    const selectors = [
      "#cbt-interrupt-primary-btn",
      "#cbt-scatter-autopick-btn",
      "#cbt-step2-roll-btn",
      "#cbt-ledge-roll-btn",
      "#cbt-choice-apply-btn",
      "#cbt-rfs-roll-btn",
      "#pds-lock-btn",
      "#cbt-int-result-dismiss",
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
    if (
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      window.addEventListener("resize", () => this.syncHudLogClearance());
    }

    this.render();
    this.store.subscribe(() => this.render());
    if (typeof document !== "undefined") {
      document.addEventListener("keydown", this.onDocumentKeyDown);
    }
  }

  getRootEl(): HTMLDivElement {
    return this.panelEl;
  }

  getHudLogEl(): HTMLDivElement {
    return this.hudLogEl;
  }

  resetHudLogState(): void {
    this.hudLogState.expanded = false;
    this.hudLogDrag.resetPosition();
    this.hudLogEl.classList.add("hidden");
    this.hudLogEl.innerHTML = "";
    dismissInterruptResolvedBanner(this.interruptState);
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
    if (
      this.dockMountEl === bottomSlotEl &&
      this.bottomBarMounted === Boolean(bottomSlotEl)
    ) {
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
        this.sp.attackerId ||
        getActiveInterruptFrame(st) ||
        getPendingRetreatFreeStrike(st) ||
        isPendingMultiStepCombatReaction(st)
    );
  }

  isSpecialActionsOpenForUnit(unitId: string): boolean {
    return this.sp.attackerId === unitId;
  }

  /**
   * Resets all transient manual roll modifier steppers (`±ActD`, `±InjD`, `±Flat`,
   * manual marker spends, physical dice inputs) across both CombatPanel and `★ Actions`.
   */
  resetTransientRollModifiers(): void {
    this.resetTogglesForNewAction();
    this.ui.showManualDiceInputs = false;
    resetSpecialActionsModifiers(this.sp);
    this.rfs.key = "";
    resetRetreatFsModifiers(this.rfs);
  }

  close(): boolean {
    this.callbacks.onHoverPartnerUnit?.(null);
    dismissInterruptResolvedBanner(this.interruptState);
    const hadTargeting = Boolean(this.store.getCombatTargeting());
    const hadSpecial = Boolean(this.sp.attackerId);
    this.resetTransientRollModifiers();
    this.lastActionScopeKey = "";
    if (!this.store.getState().pendingReaction) {
      this.callbacks.onResetCombatFxNonces?.();
    }
    if (!hadTargeting && !hadSpecial) return false;
    clearSpecialActionsSelection(this.sp);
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

    this.sp.attackerId = attackerId;
    this.sp.selectedId = chosen.actionId;
    this.sp.targetId = chosen.legalTargets[0]?.unitId ?? null;
    resetSpecialActionsModifiers(this.sp);

    if (
      chosen.dispatchKind === "combat_torture" ||
      chosen.dispatchKind === "combat_trample"
    ) {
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
    clearSpecialActionsSelection(this.sp);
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
          this.ui.attackerSinAlloc[d.unitId] =
            (this.ui.attackerSinAlloc[d.unitId] ?? 0) + amt;
          for (let i = 0; i < amt; i++) order.push(d.unitId);
        }
      }
      this.ui.attackerSinQueue = { donorOrder: order, autoFilledCount: 0 };
      this.ui.attackerSinSeeded = true;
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
      this.ui.activeDeckUnitId = autoLockedTargetUnitId;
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
        const specialOpts = extractUnitSpecialActions(
          state,
          ruleset,
          opts.actorId
        );
        const matched = specialOpts.find((o) => o.actionId === actionKey);
        if (matched?.legalTargets.some((t) => t.unitId === opts.targetId)) {
          this.sp.targetId = opts.targetId;
          this.render();
        }
      }
      this.callbacks.onTogglesChanged?.();
      return true;
    }

    clearSpecialActionsSelection(this.sp);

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
      this.ui.toggles.usePuntGunOvercharge = true;
    }
    if (lowMode === "full_auto" && chosen.canAutocannonFullAuto) {
      this.ui.toggles.useAutocannonFullAuto = true;
    }
    if (
      (lowMode === "crushing" || lowMode === "swinging") &&
      chosen.isTenderiserMaul
    ) {
      this.ui.toggles.tenderiserMaulMode = lowMode;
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
      this.ui.attackerSinAlloc = seeded.allocation;
      this.ui.attackerSinQueue = {
        donorOrder: seeded.donorOrder,
        autoFilledCount: seeded.autoFilledCount,
      };
      this.ui.attackerSinSeeded = true;
      sinDeductions = sinAllocationMapToDeductions(
        donors,
        this.ui.attackerSinAlloc
      );
    }

    const useGroundPoint = Boolean(
      opts.groundPoint && !opts.targetScenarioMarkerId
    );
    const lockedPoint =
      useGroundPoint && opts.groundPoint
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
      chosen.canAutocannonFullAuto && this.ui.toggles.useAutocannonFullAuto
        ? 5
        : chosen.isTenderiserMaul &&
          this.ui.toggles.tenderiserMaulMode === "swinging"
        ? Math.max(
            1,
            getEngagedOpposingUnits(state, ruleset, opts.actorId).length
          )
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
      this.ui.activeDeckUnitId = lockedUnitId;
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
    if (this.sp.attackerId && this.sp.selectedId) {
      const attackerId = this.sp.attackerId;
      const attacker = this.store.findUnitProfile(attackerId);
      if (!attacker) return false;
      const spOpts = extractUnitSpecialActions(
        this.store.getState(),
        this.store.getRuleset(),
        attackerId
      );
      const chosen = spOpts.find(
        (o) => o.actionId === this.sp.selectedId && o.enabled
      );
      if (!chosen) return false;
      const revBefore = this.store.getStateRevision();
      executeSelectedSpecialAction(
        {
          store: this.store,
          callbacks: this.callbacks,
          sp: this.sp,
          rerender: () => this.render(),
          checkHumanDispatchLock: () => this.checkHumanDispatchLock(),
        },
        attacker.side,
        attackerId,
        chosen
      );
      return this.store.getStateRevision() !== revBefore;
    }
    return false;
  }

  getActiveDeckUnitId(): string | null {
    return this.ui.activeDeckUnitId;
  }

  setActiveDeckUnitId(unitId: string | null): void {
    const next = unitId || null;
    if (this.ui.activeDeckUnitId === next) return;
    this.ui.activeDeckUnitId = next;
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
    if (!this.isOpen() || this.ui.lastAffectedTargetIds.length < 2) return false;
    const len = this.ui.lastAffectedTargetIds.length;
    const curIdx = this.ui.activeDeckUnitId
      ? this.ui.lastAffectedTargetIds.indexOf(this.ui.activeDeckUnitId)
      : 0;
    const baseIdx = curIdx >= 0 ? curIdx : 0;
    const nextIdx = (baseIdx + delta + len) % len;
    this.setActiveDeckUnitId(this.ui.lastAffectedTargetIds[nextIdx]);
    return true;
  }

  private resetTogglesForNewAction(): void {
    this.ui.toggles = {};
    this.ui.perTargetModifiers = {};
    this.ui.swingingAttackedTargetIds = [];
    this.ui.activeDeckUnitId = null;
    this.ui.lastAffectedTargetIds = [];
    this.ui.attackerSinAlloc = {};
    this.ui.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.ui.attackerSinSeeded = false;
    this.ui.defenderSerpentSinAlloc = {};
    this.ui.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.ui.defenderSerpentSinSeeded = false;
    this.ui.defenderOracleSinAlloc = {};
    this.ui.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.ui.defenderOracleSinSeeded = false;
    this.ui.scatterAngleDeg = 0;
    this.ui.mortalSufferingCount = 0;
    this.ui.mortalSufferingRecipientId = "";
    this.ui.perversionStripCount = 0;
    this.ui.oracleBeastCloakUsed = false;
    this.ui.tormentorPullInches = 12;
    this.ui.manualRedirectDieText = "";
    this.ui.manualActionDiceText = "";
    this.ui.manualInjuryDiceText = "";
    this.ui.pendingManualLedgeChecks = [];
    this.ui.manualLedgeSaveByUnit = {};
    this.ui.manualLedgeFallInjByUnit = {};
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
      if ((this.ui.toggles.attackerBlessingSpent ?? 0) > maxAtkBless) {
        this.ui.toggles.attackerBlessingSpent = maxAtkBless;
      }
      const oppSide = atkProf && atkProf.side === "south" ? "north" : "south";
      const tgtProfForOpp = targetUnitId ? findProf(targetUnitId) : null;
      const oppOverindulgence =
        Boolean(atkProf) &&
        sideHasOverindulgence(state, ruleset.catalog, oppSide, tgtProfForOpp);
      this.ui.toggles.attackerBloodSpentByOpponent =
        clampOverindulgenceEnemyBloodSpend(
          this.ui.toggles.attackerBloodSpentByOpponent ?? 0,
          atkPools.bloodMax,
          oppOverindulgence
        );
      this.ui.toggles.attackerInfectionSpentByOpponent = Math.max(
        0,
        Math.min(
          atkPools.infectionMax,
          Math.round(this.ui.toggles.attackerInfectionSpentByOpponent ?? 0)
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
              Boolean(this.ui.toggles.useBloodbath)
            )
          : {
              bloodbathAvailable: (tgtState.markers.blood ?? 0) >= bbCost,
              maxExtraBloodDice: Math.max(
                0,
                (tgtState.markers.blood ?? 0) -
                  (this.ui.toggles.useBloodbath ? bbCost : 0)
              ),
              maxExtraInfectionDice: 0,
            };
        if (this.ui.toggles.useBloodbath && !pool.bloodbathAvailable) {
          this.ui.toggles.useBloodbath = false;
        }
        const maxExtraBlood = pool.maxExtraBloodDice;
        const maxExtraInfect = pool.maxExtraInfectionDice;
        const atkOverindulgence =
          Boolean(atkProf && tgtProf && tgtProf.side !== atkProf.side) &&
          sideHasOverindulgence(state, ruleset.catalog, atkProf!.side, atkProf);
        if (
          atkOverindulgence &&
          (this.ui.toggles.useBloodbath ||
            (this.ui.toggles.extraBloodDiceSpent ?? 0) >= 1)
        ) {
          this.ui.toggles.extraBloodDiceSpent = maxExtraBlood;
        } else if ((this.ui.toggles.extraBloodDiceSpent ?? 0) > maxExtraBlood) {
          this.ui.toggles.extraBloodDiceSpent = maxExtraBlood;
        }
        this.ui.toggles.extraInfectionDiceSpent = Math.max(
          0,
          Math.min(
            maxExtraInfect,
            Math.round(this.ui.toggles.extraInfectionDiceSpent ?? 0)
          )
        );
        if ((this.ui.toggles.targetBlessingSpent ?? 0) > tgtBless) {
          this.ui.toggles.targetBlessingSpent = tgtBless;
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
    return buildPendingRetreatFreeStrikePreview(this.store, this.rfs);
  }

  /**
   * Builds a live Step 2 (`combat_pre_injury`) hover snapshot mirroring the exact conditional
   * post-hit `Minor / Down / Kill %` and `🩸 INJURY` chips rendered in the CombatPanel Step 2 drawer.
   */
  buildPendingPreInjuryHoverSnapshot(): XcomStep2HoverSnapshot | null {
    return buildPendingPreInjuryHoverSnapshot(
      this.store,
      this.step2,
      this.ui.activeDeckUnitId
    );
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
          requestedMode: this.ui.toggles.tenderiserMaulMode,
          subAttackIndex: subIdxForPreview,
        })
      : null;
    const alreadyAttackedIds = maulStateForPreview
      ? Array.from(
          new Set([
            ...maulStateForPreview.attackedTargetIds,
            ...this.ui.swingingAttackedTargetIds,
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
        ...this.ui.toggles,
        ...(maulStateForPreview
          ? {
              tenderiserMaulMode: maulStateForPreview.mode,
              alreadyAttackedTargetIds: alreadyAttackedIds,
            }
          : {}),
        perTargetModifiers: this.ui.perTargetModifiers,
        oracleBeastCloakPreview: this.ui.oracleBeastCloakUsed,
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
    const topInt = getActiveInterruptFrame(liveState);
    if (
      topInt &&
      topInt.payload?.rule === "petals_of_blood_roses" &&
      topInt.payload?.phase === "place" &&
      resolveSideController(liveState, topInt.controllerSide) === "human"
    ) {
      const payload = topInt.payload as Record<string, unknown>;
      const curCenter = payload.currentBlastCenter as
        | { x: number; y: number; z: number }
        | undefined;
      const shiftDist = Math.max(1, Math.min(6, Number(payload.rolledShiftInches ?? 1)));
      const blastRad = Math.max(0, Number(payload.blastRadiusInches ?? 0));
      const origTgtId = (payload.originalTargetUnitId as string | null) ?? null;
      const origTgtPt =
        (payload.originalTargetPoint as { x: number; y: number; z: number } | null) ??
        null;
      const rawProbe = this.interruptState.stagedEvadeDest ?? cursorWorld;
      if (curCenter && rawProbe) {
        const dx = rawProbe.x - curCenter.x;
        const dy = rawProbe.y - curCenter.y;
        const len = Math.hypot(dx, dy);
        const ux = len > 1e-4 ? dx / len : 1;
        const uy = len > 1e-4 ? dy / len : 0;
        const ringPt = {
          x: curCenter.x + ux * shiftDist,
          y: curCenter.y + uy * shiftDist,
        };
        const ev = evaluatePetalsBlastShiftPoint({
          state: liveState,
          ruleset: this.store.getRuleset(),
          currentBlastCenter: curCenter,
          shiftDistInches: shiftDist,
          candidate: ringPt,
          originalTargetUnitId: origTgtId,
          originalTargetPoint: origTgtPt,
        });
        return {
          attackerId: topInt.sourceUnitId,
          fromWorld: { x: curCenter.x, y: curCenter.y },
          toWorld: { x: ev.point.x, y: ev.point.y },
          legal: ev.ok,
          lineTone: ev.ok ? "clear" : "blocked",
          maxRangeInches: shiftDist,
          badges: [
            {
              text: ev.ok
                ? `🌹 Shift ${shiftDist}" (✓ LoS)`
                : `🌹 Shift ${shiftDist}" (⛔ No LoS)`,
              tone: ev.ok ? "good" : "bad",
            },
          ],
          blastCircle:
            blastRad > 0
              ? {
                  center: { x: ev.point.x, y: ev.point.y },
                  radiusInches: blastRad,
                  enemyUnitIds: [],
                  friendlySplashUnitIds: [],
                  meleeChainFriendlyUnitIds: [],
                }
              : null,
          affectedSpokes: null,
        };
      }
    }
    if (
      topInt &&
      topInt.kind === "directional_forced_move" &&
      topInt.forcedMoveSpec &&
      resolveSideController(liveState, topInt.controllerSide) === "human"
    ) {
      const movedId = topInt.forcedMoveSpec.movedUnitId;
      const movedU = liveState.units[movedId];
      const maxInches = topInt.forcedMoveSpec.maxInches;
      const probePt = this.interruptState.stagedEvadeDest ?? cursorWorld;
      if (movedU) {
        if (probePt) {
          const ev = clampAndEvaluateDirectionalForcedMoveForUI({
            state: liveState,
            ruleset: this.store.getRuleset(),
            movedUnitId: movedId,
            maxInches,
            worldPoint: probePt,
          });
          const badges: CombatCanvasBadge[] = [
            {
              text: `${topInt.forcedMoveSpec.label} ${ev.spentInches.toFixed(1)}" / ${maxInches}"`,
              tone: ev.ok ? "good" : "bad",
            },
          ];
          if (ev.freeStrikeEnemyIds.length > 0) {
            badges.push({
              text: `⚠ ${ev.freeStrikeEnemyIds.length} Free Strike(s)`,
              tone: "warn",
            });
          }
          if (ev.sheerClimbEvent) {
            badges.push({ text: "⚠ Climb Roll", tone: "warn" });
          }
          if (ev.gapJumpEvent) {
            badges.push({ text: "⚠ Gap Jump", tone: "warn" });
          }
          if (ev.fallEvent) {
            badges.push({
              text: `⚠ Fall ${ev.fallEvent.dropInches.toFixed(1)}"`,
              tone: "bad",
            });
          }
          if (!ev.ok && ev.reason) {
            badges.push({ text: `⛔ ${ev.reason}`, tone: "bad" });
          }
          return {
            attackerId: movedId,
            fromWorld: { x: movedU.x, y: movedU.y },
            toWorld: { x: ev.x, y: ev.y },
            legal: ev.ok,
            lineTone: ev.ok ? "clear" : "blocked",
            maxRangeInches: maxInches,
            badges,
            blastCircle: null,
            affectedSpokes: null,
            moveGhostPreview: {
              unitId: movedId,
              destZ: ev.z,
              destRot: ev.rot,
              isStaged: Boolean(this.interruptState.stagedEvadeDest),
              allowanceRing: {
                centerWorld: { x: movedU.x, y: movedU.y },
                radiusInches: maxInches,
                includeBaseRadius: false,
                label: `${topInt.forcedMoveSpec.label} ${maxInches}"`,
                tone: "forced",
              },
              showEnemyExclusionRings: false,
              statusBadges: badges,
            },
          };
        }
        return {
          attackerId: movedId,
          fromWorld: { x: movedU.x, y: movedU.y },
          toWorld: { x: movedU.x, y: movedU.y },
          legal: true,
          lineTone: "clear",
          maxRangeInches: maxInches,
          badges: [],
          blastCircle: null,
          affectedSpokes: null,
          moveGhostPreview: {
            unitId: movedId,
            destZ: movedU.z,
            destRot: movedU.rot,
            isStaged: false,
            allowanceRing: {
              centerWorld: { x: movedU.x, y: movedU.y },
              radiusInches: maxInches,
              includeBaseRadius: false,
              label: `${topInt.forcedMoveSpec.label} ${maxInches}"`,
              tone: "forced",
            },
            showEnemyExclusionRings: false,
            statusBadges: [],
          },
        };
      }
    }
    if (
      topInt &&
      topInt.kind === "evade_reposition" &&
      topInt.evadeSpec &&
      topInt.evadeSpec.rolledAllowanceInches != null &&
      resolveSideController(liveState, topInt.controllerSide) === "human"
    ) {
      const mode = topInt.evadeSpec.mode ?? "skirmisher_evade";
      const payload = (topInt.payload ?? {}) as Record<string, unknown>;
      const evadeUnitId = topInt.evadeSpec.evadeUnitId;
      const evadeU = liveState.units[evadeUnitId];
      const anchorId = String(
        topInt.evadeSpec.anchorUnitId ??
          payload.target2Id ??
          payload.targetId ??
          ""
      );
      const anchorU = anchorId ? liveState.units[anchorId] : undefined;
      const probePt = this.interruptState.stagedEvadeDest ?? cursorWorld;
      const allowIn = topInt.evadeSpec.rolledAllowanceInches;
      const isBlinkMode =
        mode === "time_slip" ||
        mode === "temporal_assassin_redeploy" ||
        mode === "temporal_slipstream";
      const showRing =
        mode !== "secret_paths_arrival" && mode !== "rapid_redeploy";
      const ringCenter: Point2D =
        (mode === "temporal_assassin_redeploy" ||
          mode === "temporal_slipstream") &&
        anchorU
          ? { x: anchorU.x, y: anchorU.y }
          : evadeU
          ? { x: evadeU.x, y: evadeU.y }
          : probePt ?? {
              x: liveState.board.width * 0.5,
              y: liveState.board.height * 0.5,
            };
      const ringLabel =
        mode === "skirmisher_evade"
          ? `Evade ${allowIn}"`
          : mode === "time_slip"
          ? `Time Slip ${allowIn}"`
          : mode === "harrowing_assault"
          ? `Assault ${allowIn}"`
          : mode === "loudspeakers"
          ? `Advance ${allowIn}"`
          : mode === "temporal_assassin_redeploy" ||
            mode === "temporal_slipstream"
          ? `Blink ≤1.0"`
          : undefined;
      const allowanceRing = showRing
        ? {
            centerWorld: ringCenter,
            radiusInches:
              mode === "temporal_assassin_redeploy" ||
              mode === "temporal_slipstream"
                ? 1.0
                : allowIn,
            includeBaseRadius:
              mode === "skirmisher_evade" ||
              mode === "harrowing_assault" ||
              mode === "loudspeakers",
            label: ringLabel,
            tone: (isBlinkMode ? "blink" : "move") as "move" | "blink",
          }
        : null;
      const showEnemyExclusionRings =
        mode === "skirmisher_evade" || mode === "time_slip";

      if (probePt) {
        const evCheck = clampAndValidateInterruptEvadePickForUI({
          state: liveState,
          ruleset: this.store.getRuleset(),
          frame: topInt,
          worldPoint: probePt,
        });
        const fromWorld =
          mode === "secret_paths_arrival" && !evadeU
            ? { x: evCheck.x, y: evCheck.y }
            : ringCenter;
        const badges: CombatCanvasBadge[] = [
          {
            text: evCheck.badgeText,
            tone: evCheck.ok ? "good" : "bad",
          },
        ];
        return {
          attackerId: evadeUnitId,
          fromWorld,
          toWorld: { x: evCheck.x, y: evCheck.y },
          legal: evCheck.ok,
          lineTone: evCheck.ok ? "clear" : "blocked",
          maxRangeInches: showRing ? allowIn : null,
          badges,
          blastCircle: null,
          affectedSpokes: null,
          moveGhostPreview: {
            unitId: evadeUnitId,
            destZ: evCheck.z,
            destRot: evCheck.rot,
            isStaged: Boolean(this.interruptState.stagedEvadeDest),
            allowanceRing,
            showEnemyExclusionRings,
            statusBadges: badges,
          },
        };
      }
      return {
        attackerId: evadeUnitId,
        fromWorld: ringCenter,
        toWorld: ringCenter,
        legal: true,
        lineTone: "clear",
        maxRangeInches: showRing ? allowIn : null,
        badges: [],
        blastCircle: null,
        affectedSpokes: null,
        moveGhostPreview: {
          unitId: evadeUnitId,
          destZ: evadeU?.z ?? 0,
          destRot: evadeU?.rot ?? 0,
          isStaged: false,
          allowanceRing,
          showEnemyExclusionRings,
          statusBadges: [],
        },
      };
    }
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
        (m) =>
          m.value < 0 && (/off-hand/i.test(m.label) || /champion/i.test(m.label))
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
    if (!ct) {
      // M8B.3b: Special ACTION `<canvas>` staging (`Purge ACTION` 1.0" drop ring & `Spear of Apollyon` 12.0" ray)
      if (this.sp.attackerId && (this.sp.selectedId === "purge" || this.sp.selectedId === "rend_the_world")) {
        const ruleset = this.store.getRuleset();
        const actorU = liveState.units[this.sp.attackerId];
        const probe = this.sp.stagedPoint ?? cursorWorld;
        if (actorU && probe) {
          if (this.sp.selectedId === "purge") {
            const stowed = findStowedUnitInCarrier(liveState, this.sp.attackerId);
            if (stowed) {
              const ev = evaluateSinEaterReleasePoint({
                state: liveState,
                ruleset,
                carrierId: this.sp.attackerId,
                victimId: stowed.unitId,
                candidate: probe,
                allowLedgeFall: true,
              });
              const badges: CombatCanvasBadge[] = [
                {
                  text: ev.ok
                    ? `🤮 Purge [${stowed.profile.code}] (${ev.gapToCarrierInches.toFixed(1)}")`
                    : `⛔ ${ev.reason ?? "Illegal Purge point"}`,
                  tone: ev.ok ? "good" : "bad",
                },
              ];
              if (ev.ok && ev.dropInches >= ruleset.movement.fallMinDropInches - 1e-4) {
                badges.push({
                  text: `⚠ Fall ${ev.dropInches.toFixed(1)}"`,
                  tone: "warn",
                });
              }
              return {
                attackerId: this.sp.attackerId,
                fromWorld: { x: actorU.x, y: actorU.y },
                toWorld: { x: ev.x, y: ev.y },
                legal: ev.ok,
                lineTone: ev.ok ? "clear" : "blocked",
                maxRangeInches: 1.0,
                badges,
                blastCircle: null,
                affectedSpokes: null,
              };
            }
          } else if (this.sp.selectedId === "rend_the_world") {
            const ray = evaluateRendTheWorldLine({
              state: liveState,
              ruleset,
              actorId: this.sp.attackerId,
              targetPoint: probe,
            });
            const spokeTargets = ray.ok
              ? ray.touchedModels
                  .filter((t) => !t.isSelf)
                  .map((t) => {
                    const tu = liveState.units[t.unitId];
                    const tp = this.store.findUnitProfile(t.unitId);
                    if (!tu || !tp) return null;
                    const rad = Math.max(
                      getBaseRadiiInches(tp.base).rx,
                      getBaseRadiiInches(tp.base).ry
                    );
                    return {
                      unitId: t.unitId,
                      centerWorld: { x: tu.x, y: tu.y },
                      baseRadiusInches: rad,
                      tone: t.isFriendly ? ("friendly" as const) : ("enemy" as const),
                    };
                  })
                  .filter((x): x is NonNullable<typeof x> => x !== null)
              : [];
            return {
              attackerId: this.sp.attackerId,
              fromWorld: { x: actorU.x, y: actorU.y },
              toWorld: { x: ray.endPoint.x, y: ray.endPoint.y },
              legal: ray.ok,
              lineTone: ray.ok ? "clear" : "blocked",
              maxRangeInches: 12.0,
              badges: [
                {
                  text: ray.ok
                    ? `🔱 Rend the World (${ray.touchedModels.length} model${ray.touchedModels.length === 1 ? "" : "s"})`
                    : `⛔ ${ray.reason ?? "Invalid Rend ray"}`,
                  tone: ray.ok ? "good" : "bad",
                },
              ],
              blastCircle: null,
              affectedSpokes:
                spokeTargets.length > 0
                  ? {
                      originWorld: { x: actorU.x, y: actorU.y },
                      targets: spokeTargets,
                    }
                  : null,
            };
          }
        }
      }
      return null;
    }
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
   * Friendly-Target Click Guard for `★ Actions` (`Ammunition Sacrament`, `Treat`,
   * `God is With Us!`, `Arise and be Healed!`, `Blessed Psalm`, `Trade Samples`, etc.):
   * when `★ Actions` is open and `unitId` is a legal target of the currently selected
   * special action, clicking that unit on `<canvas>` locks it as the target instead
   * of switching active joint-partner focus!
   */
  handleCanvasSpecialActionUnitClick(unitId: string): boolean {
    if (!this.sp.attackerId || !unitId) return false;
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const options = extractUnitSpecialActions(state, ruleset, this.sp.attackerId);
    const chosen =
      options.find((o) => o.actionId === this.sp.selectedId) ??
      options.find((o) => o.enabled) ??
      options[0];
    if (!chosen || chosen.targetKind === "self") return false;
    if (!chosen.legalTargets.some((t) => t.unitId === unitId)) return false;
    this.sp.targetId = unitId;
    this.render();
    this.callbacks.onFocusRequested?.();
    return true;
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
    const topInt = getActiveInterruptFrame(this.store.getState());
    if (
      topInt &&
      topInt.payload?.rule === "petals_of_blood_roses" &&
      topInt.payload?.phase === "place" &&
      resolveSideController(this.store.getState(), topInt.controllerSide) === "human"
    ) {
      const payload = topInt.payload as Record<string, unknown>;
      const curCenter = payload.currentBlastCenter as
        | { x: number; y: number; z: number }
        | undefined;
      const shiftDist = Math.max(1, Math.min(6, Number(payload.rolledShiftInches ?? 1)));
      const origTgtId = (payload.originalTargetUnitId as string | null) ?? null;
      const origTgtPt =
        (payload.originalTargetPoint as { x: number; y: number; z: number } | null) ??
        null;
      if (curCenter) {
        const dx = picked.worldPoint.x - curCenter.x;
        const dy = picked.worldPoint.y - curCenter.y;
        const len = Math.hypot(dx, dy);
        const ux = len > 1e-4 ? dx / len : 1;
        const uy = len > 1e-4 ? dy / len : 0;
        const ringPt = {
          x: curCenter.x + ux * shiftDist,
          y: curCenter.y + uy * shiftDist,
        };
        const ev = evaluatePetalsBlastShiftPoint({
          state: this.store.getState(),
          ruleset: this.store.getRuleset(),
          currentBlastCenter: curCenter,
          shiftDistInches: shiftDist,
          candidate: ringPt,
          originalTargetUnitId: origTgtId,
          originalTargetPoint: origTgtPt,
        });
        if (!ev.ok) {
          this.callbacks.onToast(`⛔ ${ev.reason ?? "No LoS at that point on the ring"}`, "error");
          return true;
        }
        this.setStagedInterruptEvadeDestination({
          x: ev.point.x,
          y: ev.point.y,
          z: ev.point.z,
          rot: 0,
        });
        this.callbacks.onFocusRequested?.();
        return true;
      }
    }
    if (
      topInt &&
      topInt.kind === "directional_forced_move" &&
      topInt.forcedMoveSpec &&
      resolveSideController(this.store.getState(), topInt.controllerSide) === "human"
    ) {
      const ev = clampAndEvaluateDirectionalForcedMoveForUI({
        state: this.store.getState(),
        ruleset: this.store.getRuleset(),
        movedUnitId: topInt.forcedMoveSpec.movedUnitId,
        maxInches: topInt.forcedMoveSpec.maxInches,
        worldPoint: picked.worldPoint,
      });
      if (!ev.ok) {
        return true;
      }
      this.setStagedInterruptEvadeDestination({
        x: ev.x,
        y: ev.y,
        z: ev.z,
        rot: ev.rot,
      });
      this.callbacks.onFocusRequested?.();
      return true;
    }
    if (
      topInt &&
      topInt.kind === "evade_reposition" &&
      topInt.evadeSpec &&
      topInt.evadeSpec.rolledAllowanceInches != null &&
      resolveSideController(this.store.getState(), topInt.controllerSide) === "human"
    ) {
      const evCheck = clampAndValidateInterruptEvadePickForUI({
        state: this.store.getState(),
        ruleset: this.store.getRuleset(),
        frame: topInt,
        worldPoint: picked.worldPoint,
      });
      if (!evCheck.ok) {
        return true;
      }
      this.setStagedInterruptEvadeDestination({
        x: evCheck.x,
        y: evCheck.y,
        z: evCheck.z,
        rot: evCheck.rot,
      });
      this.callbacks.onFocusRequested?.();
      return true;
    }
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
    if (!ct) {
      if (this.sp.attackerId && (this.sp.selectedId === "purge" || this.sp.selectedId === "rend_the_world")) {
        const st = this.store.getState();
        const ruleset = this.store.getRuleset();
        if (this.sp.selectedId === "purge") {
          const stowed = findStowedUnitInCarrier(st, this.sp.attackerId);
          if (!stowed) return false;
          const ev = evaluateSinEaterReleasePoint({
            state: st,
            ruleset,
            carrierId: this.sp.attackerId,
            victimId: stowed.unitId,
            candidate: picked.worldPoint,
            allowLedgeFall: true,
          });
          if (!ev.ok) {
            this.callbacks.onToast(`⛔ ${ev.reason ?? "Illegal Purge point"}`, "error");
            return true;
          }
          this.sp.stagedPoint = { x: ev.x, y: ev.y, z: ev.z };
          this.render();
          this.callbacks.onFocusRequested?.();
          return true;
        }
        if (this.sp.selectedId === "rend_the_world") {
          const ray = evaluateRendTheWorldLine({
            state: st,
            ruleset,
            actorId: this.sp.attackerId,
            targetPoint: picked.worldPoint,
          });
          if (!ray.ok) {
            this.callbacks.onToast(`⛔ ${ray.reason ?? "Illegal Rend the World point"}`, "error");
            return true;
          }
          this.sp.stagedPoint = { ...ray.endPoint };
          this.render();
          this.callbacks.onFocusRequested?.();
          return true;
        }
      }
      return false;
    }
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
      this.ui.activeDeckUnitId = null;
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
        this.ui.activeDeckUnitId = innerSnapUnitId;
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
      this.ui.activeDeckUnitId = null;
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

    if (picked.unitId && picked.unitId !== ct.attackerId) {
      // Clicking a non-target-side unit exits Targeting Mode cleanly instead of locking selection
      // (Explicitly bypassed for `Whip of God` Castigators targeting a friendly model within 1"!)
      if (attackerProfile && pickedProfile && !action.isNecroticGaze) {
        const isSameSide = pickedProfile.side === attackerProfile.side;
        const targetsFriendlyOnly = action.actionMode === "torture";
        const allowsFriendlyWhipOfGod =
          action.isMeleeAttack &&
          action.actionMode === "fight" &&
          unitHasWhipOfGod(attackerProfile, ruleset.catalog);
        const isWrongSideTarget = targetsFriendlyOnly
          ? !isSameSide
          : isSameSide && !allowsFriendlyWhipOfGod;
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

      this.ui.activeDeckUnitId = picked.unitId;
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
    this.ui.manualRedirectDieText = "";
    this.ui.manualActionDiceText = "";
    this.ui.manualInjuryDiceText = "";
    this.ui.pendingManualLedgeChecks = [];
    this.ui.manualLedgeSaveByUnit = {};
    this.ui.manualLedgeFallInjByUnit = {};
    this.ui.toggles.attackerBlessingSpent = 0;
    this.ui.toggles.attackerBloodSpentByOpponent = 0;
    this.ui.toggles.attackerInfectionSpentByOpponent = 0;
    this.ui.toggles.manualActionDiceMod = 0;
    this.ui.toggles.useBlackHeart = false;
    this.ui.toggles.useBestialSkinCloakHit = false;
    this.ui.toggles.useBestialSkinCloakInjury = false;
    this.ui.toggles.useTaediumRisky = false;
    this.ui.toggles.useBloodMagic = false;
    this.ui.toggles.useBloodbath = false;
    this.ui.toggles.extraBloodDiceSpent = 0;
    this.ui.toggles.extraInfectionDiceSpent = 0;
    this.ui.toggles.targetBlessingSpent = 0;
    this.ui.perTargetModifiers = {};
    this.ui.oracleBeastCloakUsed = false;
    resetStep2Transient(this.step2);
    if (!res.nextSubAttackRecommended) {
      this.ui.attackerSinAlloc = {};
      this.ui.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.ui.attackerSinSeeded = false;
    }
    this.ui.defenderSerpentSinAlloc = {};
    this.ui.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.ui.defenderSerpentSinSeeded = false;
    this.ui.defenderOracleSinAlloc = {};
    this.ui.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };
    this.ui.defenderOracleSinSeeded = false;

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
      this.sp.attackerId = null;
      this.sp.selectedId = null;
    }

    const subIdx = res.subAttackIndex;
    const subTotal = res.subAttackTotal;

    // Sin Eater `Tenderiser Maul` `Mulch` Swinging Blow continuation
    if (action.isTenderiserMaul) {
      const postLocked = getLockedTenderiserMaulState(liveState, ct.attackerId);
      const effMode =
        postLocked.lockedMode ?? this.ui.toggles.tenderiserMaulMode ?? "crushing";
      if (effMode === "swinging" && !res.endedAttackerActivation) {
        if (
          ct.lockedTargetUnitId &&
          !this.ui.swingingAttackedTargetIds.includes(ct.lockedTargetUnitId)
        ) {
          this.ui.swingingAttackedTargetIds.push(ct.lockedTargetUnitId);
        }
        const allHitIds = new Set<string>([
          ...postLocked.attackedTargetIds,
          ...this.ui.swingingAttackedTargetIds,
        ]);
        const remainingEngaged = getEngagedOpposingUnits(
          liveState,
          ruleset,
          ct.attackerId
        ).filter((e) => !allHitIds.has(e.unitId));
        if (remainingEngaged.length > 0) {
          this.ui.toggles.tenderiserMaulMode = "swinging";
          this.store.setCombatTargeting({
            ...ct,
            subAttackIndex: subIdx + 1,
            subAttackTotal: Math.max(
              subTotal,
              subIdx + remainingEngaged.length
            ),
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

    if (
      p.attackerController === "human" &&
      this.step2.useBloodMagic &&
      p.bloodMagicAvailable
    ) {
      const attackerProf = this.store.findUnitProfile(fin.attackerId);
      const donors = attackerProf
        ? getEligibleSinDonors(state, ruleset, attackerProf.side, fin.attackerId)
        : [];
      const clamped = clampManualSinAllocation(
        donors,
        1,
        this.step2.bloodMagicSinAlloc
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

    const manualInjuryDice = this.step2.showManualInjury
      ? parseManualDiceCsv(this.step2.manualInjuryCsv)
      : null;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatPreInjury({
      state,
      ruleset,
      reactionId: pending.reactionId,
      useBloodMagic:
        p.attackerController === "human" && this.step2.useBloodMagic,
      bloodMagicSinDeductions: bmDeds,
      bowOfLetheMode:
        p.attackerController === "human" && p.bowOfLetheAvailable
          ? this.step2.bowOfLetheMode
          : undefined,
      useSurgicalStrike:
        p.attackerController === "human" && this.step2.useSurgicalStrike,
      useVileFerment:
        p.attackerController === "human" && this.step2.useVileFerment,
      perTargetModifiers: this.step2.perTargetModifiers,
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

    const manualActionDice = this.ledge.showManual
      ? parseManualDiceCsv(this.ledge.manualActionCsv)
      : null;
    const manualFallInjuryDice = this.ledge.showManual
      ? parseManualDiceCsv(this.ledge.manualFallInjCsv)
      : null;

    const ctBefore = this.store.getCombatTargeting();
    const res = resolveMultiStepCombatLedgeFall({
      state,
      ruleset,
      reactionId: pending.reactionId,
      blessingSpent: this.ledge.blessSpent,
      bloodSpentByOpponent: this.ledge.bloodSpent,
      infectionSpentByOpponent: this.ledge.infectSpent,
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
      const manualAct = this.ui.showManualDiceInputs
        ? parseManualDiceCsv(this.ui.manualActionDiceText)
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
            attackerBlessingSpent: this.ui.toggles.attackerBlessingSpent,
            attackerBloodSpentByOpponent:
              this.ui.toggles.attackerBloodSpentByOpponent,
            attackerInfectionSpentByOpponent:
              this.ui.toggles.attackerInfectionSpentByOpponent,
            manualActionDiceMod: this.ui.toggles.manualActionDiceMod,
            useTaediumRisky: this.ui.toggles.useTaediumRisky,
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
          requestedMode: this.ui.toggles.tenderiserMaulMode,
          subAttackIndex: subIdx,
        })
      : null;
    if (maulState) {
      this.ui.toggles.tenderiserMaulMode = maulState.mode;
    }
    const alreadyAttackedIds = maulState
      ? Array.from(
          new Set([
            ...maulState.attackedTargetIds,
            ...this.ui.swingingAttackedTargetIds,
          ])
        )
      : undefined;
    const subTotal =
      subIdx > 1
        ? ct.subAttackTotal ?? subIdx
        : maulState
        ? maulState.mode === "swinging"
          ? Math.max(
              1,
              getEngagedOpposingUnits(state, ruleset, ct.attackerId).length
            )
          : 1
        : action.canExcruciate && this.ui.toggles.useExcruciate
        ? 2
        : action.canAutocannonFullAuto && this.ui.toggles.useAutocannonFullAuto
        ? 5
        : ct.subAttackTotal ?? action.subAttackCount;

    const manualRedirectDie = this.ui.showManualDiceInputs
      ? parseManualDiceCsv(this.ui.manualRedirectDieText)?.[0] ?? null
      : null;
    const manualActionDice = this.ui.showManualDiceInputs
      ? parseManualDiceCsv(this.ui.manualActionDiceText)
      : null;
    const manualInjuryDice = this.ui.showManualDiceInputs
      ? parseManualDiceCsv(this.ui.manualInjuryDiceText)
      : null;

    const attackerProf = this.store.findUnitProfile(ct.attackerId);
    const attackerDonors = attackerProf
      ? getEligibleSinDonors(state, ruleset, attackerProf.side, ct.attackerId)
      : [];
    const baseSinCost =
      subIdx === 1
        ? action.freeByBrandOfMoloch
          ? 0
          : action.sinCostFixed ?? 0
        : 0;
    const blackHeartCost =
      this.ui.toggles.useBlackHeart &&
      !(
        state.activeActivation?.unitId === ct.attackerId &&
        state.activeActivation.appliedTriggers.includes("brand_of_moloch_free_spell") &&
        !action.freeByBrandOfMoloch
      )
        ? 1
        : 0;
    const totalAttackerSinCost = baseSinCost + blackHeartCost;
    let sinDeductionsOverride: { unitId: string; amount: number }[] | undefined;
    if (totalAttackerSinCost > 0) {
      const clampedAtk = clampManualSinAllocation(
        attackerDonors,
        totalAttackerSinCost,
        this.ui.attackerSinAlloc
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
        mortalSufferingSinConverted: this.ui.mortalSufferingCount,
        mortalSufferingRecipientId:
          this.ui.mortalSufferingRecipientId || undefined,
        perversionSinStripped: this.ui.perversionStripCount,
        naamahriteOpponentIgnoreArmour:
          this.ui.toggles.naamahriteOpponentIgnoreArmour,
        tormentorPullInches: action.isTormentorChain
          ? this.ui.tormentorPullInches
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
        ...this.ui.toggles,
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

  public refreshHudLog(): void {
    renderHudCombatLog({
      hudLogEl: this.hudLogEl,
      hudLogState: this.hudLogState,
      store: this.store,
      callbacks: this.callbacks,
      syncHudLogClearance: () => this.syncHudLogClearance(),
    });
  }

  /**
   * Resolves the currently active queued Retreat Free Strike using the bar's
   * chosen marker spends / manual modifiers / physical dice.
   */
  resolvePendingRetreatFreeStrike(): boolean {
    return resolvePendingRetreatFreeStrikeAction(
      this.store,
      this.callbacks,
      this.rfs,
      () => this.render()
    );
  }

  /**
   * Cancels a staged Retreat before the first Free Strike die is rolled (`anyRollMade === false`),
   * restoring the retreating model's Move/Retreat action unspent.
   */
  cancelPendingRetreatFreeStrike(): boolean {
    return cancelPendingRetreatFreeStrikeAction(
      this.store,
      this.callbacks,
      this.rfs,
      () => this.render()
    );
  }

  private mountResolvedInterruptBannerIfAny(standalone = false): void {
    const banner = this.interruptState.resolvedBanner;
    if (!banner) return;
    if (standalone) {
      this.panelEl.classList.remove("hidden");
      this.panelEl.classList.add("is-joint-bar-only");
      this.panelEl.innerHTML = renderInterruptResolvedBannerHtml(banner);
      bindInterruptResolvedBannerEvents(
        this.panelEl,
        this.interruptState,
        () => this.render()
      );
      return;
    }
    if (
      typeof this.panelEl.querySelector === "function" &&
      this.panelEl.querySelector("#cbt-int-result-banner")
    ) {
      return;
    }
    if (
      typeof document !== "undefined" &&
      typeof document.createElement === "function" &&
      typeof this.panelEl.insertBefore === "function"
    ) {
      const wrap = document.createElement("div");
      wrap.innerHTML = renderInterruptResolvedBannerHtml(banner);
      const el = wrap.firstElementChild as HTMLElement | null;
      if (el) {
        this.panelEl.insertBefore(el, this.panelEl.firstChild ?? null);
        bindInterruptResolvedBannerEvents(
          this.panelEl,
          this.interruptState,
          () => this.render()
        );
      }
    }
  }

  render(): void {
    this.refreshHudLog();

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    // Priority 0 (M8B.1): Controller-scoped Interrupt Stack bar renders before all other bars
    this.panelEl.classList.remove("is-joint-bar-only");
    const activeInterrupt = getActiveInterruptFrame(state);
    if (activeInterrupt) {
      this.showingTaediumUnitId = null;
      if (resolveSideController(state, activeInterrupt.controllerSide) === "human") {
        renderPendingInterruptBar(
          {
            panelEl: this.panelEl,
            store: this.store,
            callbacks: this.callbacks,
            intState: this.interruptState,
            rerender: () => this.render(),
          },
          state,
          activeInterrupt
        );
      } else {
        resetInterruptChoiceBarState(this.interruptState, this.callbacks);
        this.panelEl.classList.add("hidden");
        this.panelEl.innerHTML = "";
      }
      return;
    }
    if (this.interruptState.frameId) {
      resetInterruptChoiceBarState(this.interruptState, this.callbacks, {
        preserveResolvedBanner: true,
      });
    }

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
        renderPendingPostDeploySecretBar(
          {
            panelEl: this.panelEl,
            store: this.store,
            callbacks: this.callbacks,
            secretState: this.secretState,
            rerender: () => this.render(),
          },
          state,
          awaitingSide
        );
        return;
      }
    }
    resetPostDeploySecretState(this.secretState, this.store);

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
      renderPendingScatterBar(
        {
          panelEl: this.panelEl,
          store: this.store,
          handleResolveScatter: (mode, angleDeg) =>
            this.handleResolveScatter(mode, angleDeg),
        },
        state,
        pendingScatter
      );
      return;
    }
    const pendingPreInj = getPendingCombatPreInjury(state);
    if (pendingPreInj) {
      this.showingTaediumUnitId = null;
      renderPendingPreInjuryDrawer(
        {
          panelEl: this.panelEl,
          store: this.store,
          callbacks: this.callbacks,
          step2: this.step2,
          deck: this.ui,
          handleResolvePreInjury: () => this.handleResolvePreInjury(),
          rerender: () => this.render(),
        },
        state,
        pendingPreInj
      );
      this.mountResolvedInterruptBannerIfAny(false);
      return;
    }
    if (this.step2.reactionId) {
      resetStep2Transient(this.step2);
    }
    const pendingLedge = getPendingCombatLedgeFall(state);
    if (pendingLedge) {
      this.showingTaediumUnitId = null;
      renderPendingLedgeFallDrawer(
        {
          panelEl: this.panelEl,
          store: this.store,
          ledge: this.ledge,
          handleResolveLedgeFall: () => this.handleResolveLedgeFall(),
          rerender: () => this.render(),
        },
        state,
        pendingLedge
      );
      return;
    }
    this.ledge.reactionKey = "";
    const pendingPostDmg = getPendingCombatPostDamage(state);
    if (pendingPostDmg) {
      this.showingTaediumUnitId = null;
      renderPendingPostDamageBar(
        {
          panelEl: this.panelEl,
          store: this.store,
          choiceState: this.choiceState,
          handleResolvePostDamage: (opts) => this.handleResolvePostDamage(opts),
          rerender: () => this.render(),
        },
        state,
        pendingPostDmg
      );
      return;
    }
    const pendingSpecialChoice = getPendingSpecialChoice(state);
    if (pendingSpecialChoice) {
      this.showingTaediumUnitId = null;
      renderPendingSpecialChoiceBar(
        {
          panelEl: this.panelEl,
          store: this.store,
          callbacks: this.callbacks,
          choiceState: this.choiceState,
          sp: this.sp,
          rerender: () => this.render(),
        },
        state,
        pendingSpecialChoice
      );
      return;
    }
    const pendingRetreatFs = getPendingRetreatFreeStrike(state);
    if (pendingRetreatFs) {
      this.showingTaediumUnitId = null;
      renderPendingRetreatFreeStrikeBar(
        {
          panelEl: this.panelEl,
          store: this.store,
          callbacks: this.callbacks,
          rfs: this.rfs,
          resolvePendingRetreatFreeStrike: () =>
            this.resolvePendingRetreatFreeStrike(),
          cancelPendingRetreatFreeStrike: () =>
            this.cancelPendingRetreatFreeStrike(),
          rerender: () => this.render(),
        },
        state,
        pendingRetreatFs
      );
      return;
    }
    if (this.rfs.key) {
      this.rfs.key = "";
      resetRetreatFsModifiers(this.rfs);
    }
    if (
      this.sp.attackerId &&
      state.activeActivation?.unitId !== this.sp.attackerId
    ) {
      clearSpecialActionsSelection(this.sp);
      resetSpecialActionsModifiers(this.sp);
    }

    const ct = this.store.getCombatTargeting();
    if (!ct) {
      if (this.sp.attackerId) {
        this.showingTaediumUnitId = null;
        renderSpecialActionsBar({
          panelEl: this.panelEl,
          store: this.store,
          callbacks: this.callbacks,
          sp: this.sp,
          close: () => this.close(),
          openSpecialActionsForUnit: (attackerId, preferredActionId) =>
            this.openSpecialActionsForUnit(attackerId, preferredActionId),
          rerender: () => this.render(),
          checkHumanDispatchLock: () => this.checkHumanDispatchLock(),
        });
        mountJointPartnerBarInPanel(this.panelEl, {
          store: this.store,
          onToast: this.callbacks.onToast,
          onHoverPartnerUnit: this.callbacks.onHoverPartnerUnit,
        });
        return;
      }
      this.callbacks.onHoverPartnerUnit?.(null);
      this.showingTaediumUnitId = null;
      this.lastAttackSignature = "";
      this.lastActionScopeKey = "";
      this.ui.swingingAttackedTargetIds = [];
      this.ui.activeDeckUnitId = null;
      this.ui.lastAffectedTargetIds = [];
      this.ui.attackerSinSeeded = false;
      this.ui.attackerSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.ui.defenderSerpentSinSeeded = false;
      this.ui.defenderSerpentSinQueue = { donorOrder: [], autoFilledCount: 0 };
      this.ui.defenderOracleSinSeeded = false;
      this.ui.defenderOracleSinQueue = { donorOrder: [], autoFilledCount: 0 };

      // M8B.5: Keep `#cbt-joint-partner-bar` persistently visible throughout active
      // simultaneous joint activations even before a Shoot / Fight / ★ Actions drawer opens.
      const activeJoint =
        state.activeActivation &&
        (state.jointActivation || state.activeActivation.fireteamPartnerId);
      const activeSideAiLocked = Boolean(
        state.matchConfig &&
          state.activeSide &&
          isSideAiControlled(state, state.activeSide) &&
          !this.store.getRefereeOverride()
      );
      if (activeJoint && !activeSideAiLocked) {
        this.panelEl.classList.remove("hidden");
        this.panelEl.classList.add("is-joint-bar-only");
        this.panelEl.innerHTML = "";
        mountJointPartnerBarInPanel(this.panelEl, {
          store: this.store,
          onToast: this.callbacks.onToast,
          onHoverPartnerUnit: this.callbacks.onHoverPartnerUnit,
        });
        this.mountResolvedInterruptBannerIfAny(false);
        return;
      }

      if (this.interruptState.resolvedBanner) {
        this.mountResolvedInterruptBannerIfAny(true);
        return;
      }

      this.panelEl.classList.add("hidden");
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
      this.ui.toggles.attackerBlessingSpent = 0;
      this.ui.toggles.attackerBloodSpentByOpponent = 0;
      this.ui.toggles.manualActionDiceMod = 0;
      this.ui.toggles.extraBloodDiceSpent = 0;
      this.ui.toggles.targetBlessingSpent = 0;
      this.ui.toggles.useBloodbath = false;
      this.ui.toggles.manualInjuryDiceMod = 0;
      this.ui.toggles.manualFlatInjuryMod = 0;
      this.ui.perTargetModifiers = {};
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

    this.sanitizeTogglesForLiveState(ct, ct.lockedTargetUnitId ?? null);

    renderCombatActionPanel(
      {
        panelEl: this.panelEl,
        store: this.store,
        callbacks: this.callbacks,
        bottomBarMounted: this.bottomBarMounted,
        docked: this.docked,
        panelDragClamp: () => this.panelDrag.clampIntoBounds(),
        specialActionsAttackerId: this.sp.attackerId,
        ui: this.ui,
        setActiveDeckUnitId: (uid) => this.setActiveDeckUnitId(uid),
        close: () => this.close(),
        openSpecialActionsForUnit: (attackerId, preferredActionId) =>
          this.openSpecialActionsForUnit(attackerId, preferredActionId),
        resetTogglesForNewAction: () => this.resetTogglesForNewAction(),
        handleResolveAttack: () => this.handleResolveAttack(),
        rerender: () => this.render(),
        onShowingTaediumUnitId: (uid) => {
          this.showingTaediumUnitId = uid;
        },
      },
      {
        state,
        ct,
        attacker,
        atkState,
        allActions,
        action,
      }
    );
    mountJointPartnerBarInPanel(this.panelEl, {
      store: this.store,
      onToast: this.callbacks.onToast,
      onHoverPartnerUnit: this.callbacks.onHoverPartnerUnit,
    });
  }
}
