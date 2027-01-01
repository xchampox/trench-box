import { BattlefieldCanvas } from "./engine/canvas";
import {
  buildScenarioCanvasOverlaySpec,
  clampPointToDeploymentBounds,
  validateDeploymentPlacement,
} from "./engine/matchLoop";
import {
  isPreActivationScoutModeEligible,
  type ScoutGhostPose,
} from "./engine/canvas/scoutGhosts";
import {
  canConfirmStagedMove,
  evaluateStagedMoveGhost,
} from "./engine/stagedMove";
import { EngineStore } from "./engine/state";
import {
  applyMatchAction,
  applyRetreatOnLeaveHooks,
  buildScoutCanvasOverlayBundle,
  buildUnitSpatialOverlaySpec,
  canAutoStageRetreatForEngagedUnit,
  chooseBotInterruptAction,
  classifyEngagedMoveDestination,
  clearBrokenStealthFlagsOnDraft,
  collectEligibleRetreatFreeStrikes,
  computeMoveLoSSightlines,
  computeUnitThreatProfileSpec,
  createRegistryScenarioLifecycleHooks,
  evaluateFromBelowDragContactCue,
  evaluateMove,
  getActiveInterruptFrame,
  getPendingRetreatFreeStrike,
  getProvingGroundBench,
  getScenarioDescriptor,
  isHumanGameplayDispatchLocked,
  isSideAiControlled,
  MemoizedAiPreviewCache,
  resolveLockedChargeDestination,
  resolveSideController,
  resolveVisibleSecretIntelForViewer,
  SparringBeatScheduler,
  unitHasStealthFlag,
  v1_0Ruleset,
  type EvaluateScoutOverlayBundleResult,
  type MatchActionPacket,
} from "./rulesets/v1_0";
import "./style.css";
import { ActivationBar } from "./ui/activationBar";
import {
  ActivationReplayController,
  shallowCloneReplayState,
} from "./ui/activationReplay";
import { ActivationRibbon } from "./ui/activationRibbon";
import { AssistToast } from "./ui/assistToast";
import {
  bindBottomHudClearanceObserver,
  type BottomHudClearanceBinding,
} from "./ui/bottomHudClearance";
import {
  BenchTourBar,
  BenchTourController,
  parseExplicitUrlSeedParam,
  reseedBenchMatchStateForBrowser,
} from "./ui/benchTourBar";
import { CombatPanel } from "./ui/combatPanel";
import {
  computeUnifiedGuideModalBounds,
  ContextualHelpOverlay,
  normalizeRect,
  shouldHandleContextualHelpHotkey,
  type HelpOverlayMode,
} from "./ui/contextualHelpOverlay";
import { makeDraggable } from "./ui/draggable";
import {
  getBotBeatDelayMs,
  getFxDurationMultiplier,
  subscribeFxSpeed,
} from "./ui/fxSpeed";
import { GloriousDeedsOverlay } from "./ui/gloriousDeedsOverlay";
import {
  LeftTacticalDock,
  type LeftDockScoutPreviewContext,
} from "./ui/leftTacticalDock";
import { LoSHudCard } from "./ui/losHudCard";
import { PieceInspectorModal } from "./ui/pieceInspectorModal";
import { syncToastContainerPlacement } from "./ui/toastManager";
import { ScoutGhostPill } from "./ui/scoutGhostPill";
import type { Inspector3DRaySpec } from "./engine/canvas/pieceInspector3d";
import {
  PreGameSetupPanel,
  type SetupLaunchMode,
} from "./ui/preGameSetupPanel";
import {
  QuickStartGuideModal,
  shouldHandleQuickStartHotkey,
} from "./ui/quickStartGuideModal";
import {
  clearAllToasts,
  mountHoverSafeToast,
  RightSidebar,
  type ToastTone,
} from "./ui/rightSidebar";
import { SpawnerDrawer } from "./ui/spawnerDrawer";
import {
  ShowcaseAutoPlayer,
  shouldAutoLaunchShowcaseFromUrl,
} from "./ui/showcaseAutoPlayer";
import {
  CombatStep1FxNonceTracker,
  translateMatchStateTransitionToFx,
  type StagedMoveFxHint,
} from "./ui/tacticalFxTranslator";
import { TopBar } from "./ui/topBar";
import { TurnHud } from "./ui/turnHud";
import { WarbandImportModal } from "./ui/warbandImportModal";
import {
  launchInstantClashDemo,
  shouldAutoLaunchInstantClashFromUrl,
  ViewportBanner,
  WelcomeOverlay,
} from "./ui/welcomeOverlay";
import {
  resolveTargetDeckCycleKeyDelta,
  XcomHoverCard,
} from "./ui/xcomHoverCard";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export interface BootstrappedApp {
  store: EngineStore;
  leftTacticalDock: LeftTacticalDock;
  preGameSetupPanel: PreGameSetupPanel;
  combatPanel: CombatPanel;
  canvas: BattlefieldCanvas;
  topBar: TopBar;
  turnHud: TurnHud;
  gloriousDeedsOverlay: GloriousDeedsOverlay;
  activationRibbon: ActivationRibbon;
  activationBar: ActivationBar;
  benchTourBar: BenchTourBar;
  benchTourController: BenchTourController;
  activationReplay: ActivationReplayController;
  showcaseAutoPlayer: ShowcaseAutoPlayer;
  spawnerDrawer: SpawnerDrawer;
  rightSidebar: RightSidebar;
  xcomHoverCard: XcomHoverCard;
  quickStartGuideModal: QuickStartGuideModal;
  contextualHelpOverlay: ContextualHelpOverlay;
  welcomeOverlay: WelcomeOverlay;
  viewportBanner: ViewportBanner;
  aiPreviewCache: MemoizedAiPreviewCache;
  botBeatScheduler: SparringBeatScheduler;
}

export function bootstrap(): BootstrappedApp {
  const appRoot = document.querySelector<HTMLDivElement>("#app");
  if (!appRoot) {
    throw new Error("Missing #app container");
  }

  appRoot.innerHTML = `
    <div class="app-shell">
      <div id="viewport-banner-mount"></div>
      <header id="top-bar" class="top-bar"></header>
      <div class="workspace-body">
        <aside id="spawner-drawer" class="side-drawer"></aside>
        <main id="canvas-stage" class="canvas-stage"></main>
        <aside id="inspector-sidebar" class="side-drawer right-drawer"></aside>
      </div>
    </div>

    <div id="clear-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="clear-modal-title">
      <div class="modal-dialog">
        <div class="modal-drag-head draggable-handle">
          <div class="pop-head-title-row">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <h3 id="clear-modal-title">Clear / New Table?</h3>
          </div>
          <div class="header-drag-actions">
            <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
            <button type="button" id="modal-close-clear" class="mini-btn" title="Close (Esc)">✕</button>
          </div>
        </div>
        <p>
          Reset the battlefield to a clean blank board? All tokens, terrain polygons, deployment zones, and markers will be cleared.
          <br /><br />
          <em>Tip: You can still press <kbd>Ctrl+Z</kbd> immediately afterward to undo.</em>
        </p>
        <div class="modal-actions">
          <button type="button" id="modal-cancel-clear" class="action-btn ghost-btn">Cancel</button>
          <button type="button" id="modal-confirm-clear" class="action-btn danger-btn">Clear Table</button>
        </div>
      </div>
    </div>

    <div id="paste-state-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="paste-modal-title">
      <div class="modal-dialog paste-modal-dialog">
        <div class="modal-drag-head draggable-handle">
          <div class="pop-head-title-row">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <h3 id="paste-modal-title">Paste STATE JSON</h3>
          </div>
          <div class="header-drag-actions">
            <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
            <button type="button" id="modal-close-paste" class="mini-btn" title="Close (Esc)">✕</button>
          </div>
        </div>
        <p>
          Paste a compact <code>STATE</code> JSON string or <code>.tc-match.json</code> payload below. Validated state pushes onto the Undo stack (<kbd>Ctrl+Z</kbd> reverts).
        </p>
        <textarea
          id="paste-state-textarea"
          class="field-input paste-textarea"
          rows="8"
          spellcheck="false"
          placeholder='{"schemaVersion":1,"rulesetId":"v1_0",...}'
        ></textarea>
        <div id="paste-state-error" class="paste-error-banner hidden"></div>
        <div class="modal-actions paste-modal-actions">
          <button type="button" id="modal-read-clipboard" class="action-btn secondary-btn compact-btn">
            📋 Read Clipboard
          </button>
          <div class="modal-actions-right">
            <button type="button" id="modal-cancel-paste" class="action-btn ghost-btn">Cancel</button>
            <button type="button" id="modal-confirm-paste" class="action-btn primary-btn">Apply STATE</button>
          </div>
        </div>
      </div>
    </div>

    <div id="warband-modal-mount"></div>
    <div id="quickstart-guide-modal-mount"></div>

    <div id="global-drop-overlay" class="global-drop-overlay hidden" aria-hidden="true">
      <div class="global-drop-box">
        <div class="global-drop-title">⬇ Drop JSON File to Import</div>
        <div class="global-drop-sub">
          Trench Companion <code>.json</code> warband → Pre-Deploy Staging Checklist
          <br />
          <code>.tc-match.json</code> match file → Load Match State (<kbd>Ctrl+Z</kbd> undoable)
        </div>
      </div>
    </div>
  `;

  const viewportBannerMountEl = appRoot.querySelector<HTMLDivElement>(
    "#viewport-banner-mount"
  )!;
  const topBarEl = appRoot.querySelector<HTMLElement>("#top-bar")!;
  const leftDrawerEl = appRoot.querySelector<HTMLElement>("#spawner-drawer")!;
  const canvasStageEl = appRoot.querySelector<HTMLElement>("#canvas-stage")!;
  const rightSidebarEl =
    appRoot.querySelector<HTMLElement>("#inspector-sidebar")!;
  const clearModalEl = appRoot.querySelector<HTMLDivElement>("#clear-modal")!;
  const pasteModalEl =
    appRoot.querySelector<HTMLDivElement>("#paste-state-modal")!;
  const pasteTextareaEl = appRoot.querySelector<HTMLTextAreaElement>(
    "#paste-state-textarea"
  )!;
  const pasteErrorEl =
    appRoot.querySelector<HTMLDivElement>("#paste-state-error")!;
  const warbandModalMountEl = appRoot.querySelector<HTMLDivElement>(
    "#warband-modal-mount"
  )!;
  const globalDropOverlayEl = appRoot.querySelector<HTMLDivElement>(
    "#global-drop-overlay"
  )!;
  const bottomHudEl = document.createElement("div");
  bottomHudEl.id = "bottom-center-hud";
  bottomHudEl.className = "bottom-center-hud";
  const bottomCombatSlotEl = document.createElement("div");
  bottomCombatSlotEl.id = "bottom-combat-slot";
  bottomCombatSlotEl.className = "bottom-combat-slot";
  bottomHudEl.appendChild(bottomCombatSlotEl);
  const toastContainerEl = document.createElement("div");
  toastContainerEl.id = "toast-container";
  toastContainerEl.className = "toast-container";
  toastContainerEl.setAttribute("aria-live", "polite");

  let bottomHudClearance: BottomHudClearanceBinding | null = null;

  const showToast = (
    message: string,
    tone: ToastTone = "info",
    opts?: { isResolution?: boolean }
  ): void => {
    bottomHudClearance?.sync();
    mountHoverSafeToast({
      container: toastContainerEl,
      message,
      tone,
      isResolution: opts?.isResolution,
    });
  };

  const store = new EngineStore(v1_0Ruleset);
  store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());

  const aiPreviewCache = new MemoizedAiPreviewCache();
  const combatFxTracker = new CombatStep1FxNonceTracker();
  let autoDeployBotActive = false;
  let autoDeployBotScheduled = false;
  let pendingStagedMoveFxHint: StagedMoveFxHint | null = null;
  let prevFxRevision = store.getStateRevision();
  let prevFxStateSnapshot =
    getFxDurationMultiplier() > 0 ? structuredClone(store.getState()) : null;
  let prevReplayStateSnapshot = shallowCloneReplayState(store.getState());

  let topBar: TopBar | null = null;
  let turnHud: TurnHud | null = null;
  let preGameSetupPanel: PreGameSetupPanel | null = null;
  let activationBar: ActivationBar | null = null;
  let activationRibbon: ActivationRibbon | null = null;
  let canvasRef: BattlefieldCanvas | null = null;
  let combatPanel: CombatPanel | null = null;
  let leftTacticalDock: LeftTacticalDock | null = null;
  let spawnerDrawer: SpawnerDrawer | null = null;
  let rightSidebar: RightSidebar | null = null;
  let benchTourController: BenchTourController | null = null;
  let benchTourBar: BenchTourBar | null = null;
  let showcaseAutoPlayer: ShowcaseAutoPlayer | null = null;
  let scoutGhostPill: ScoutGhostPill | null = null;
  let pieceInspector3D: PieceInspectorModal | null = null;
  let scoutEvalCacheKey = "";
  let scoutEvalCacheResult: EvaluateScoutOverlayBundleResult | null = null;
  let lastScoutCursorScreen: { x: number; y: number } | null = null;

  const isScoutModeCurrentlyEligible = (): boolean =>
    isPreActivationScoutModeEligible({
      state: store.getState(),
      refereeOverride: store.getRefereeOverride(),
      isGameplayDispatchLocked: getHumanDispatchLock().locked,
      isReplayActive: activationReplay.isPlaying(),
      isShowcasePlaying: showcaseAutoPlayer?.isPlaying() ?? false,
      isCleanHud: showcaseAutoPlayer?.isCleanHud() ?? false,
      hasCombatTargeting: Boolean(store.getCombatTargeting()),
      hasCanvasPickMode: Boolean(store.getCanvasPickMode()),
    });

  const buildScoutCacheKey = (
    ghosts: ReadonlyMap<string, ScoutGhostPose>,
    focusedUnitId: string | null,
    hoveredTargetUnitId: string | null
  ): string => {
    const rev = store.getStateRevision();
    const parts: string[] = [
      String(rev),
      focusedUnitId ?? "",
      hoveredTargetUnitId ?? "",
    ];
    for (const g of ghosts.values()) {
      parts.push(`${g.unitId}:${g.x},${g.y},${g.z},${g.rot}#${g.orderIndex}`);
    }
    return parts.join("|");
  };

  const evaluateMemoizedScoutBundle = (
    ghosts: ReadonlyMap<string, ScoutGhostPose>,
    focusedUnitId: string | null,
    hoveredTargetUnitId: string | null
  ): EvaluateScoutOverlayBundleResult | null => {
    if (ghosts.size === 0) {
      scoutEvalCacheKey = "";
      scoutEvalCacheResult = null;
      return null;
    }
    const key = buildScoutCacheKey(ghosts, focusedUnitId, hoveredTargetUnitId);
    if (key === scoutEvalCacheKey && scoutEvalCacheResult) {
      return scoutEvalCacheResult;
    }
    const bundle = buildScoutCanvasOverlayBundle({
      state: store.getState(),
      ruleset: store.getRuleset(),
      scoutGhosts: ghosts,
      focusedUnitId,
      hoveredTargetUnitId,
    });
    scoutEvalCacheKey = key;
    scoutEvalCacheResult = bundle;
    return bundle;
  };

  const clearAllScoutGhosts = (): boolean => {
    scoutEvalCacheKey = "";
    scoutEvalCacheResult = null;
    lastScoutCursorScreen = null;
    scoutGhostPill?.hide();
    const hadGhosts = canvasRef?.clearScoutGhosts() ?? false;
    if (hadGhosts) {
      xcomHoverCard.hide();
      syncDockMountsAndSightline();
    }
    return hadGhosts;
  };

  const activationReplay = new ActivationReplayController({
    getRuleset: () => store.getRuleset(),
    getCanvas: () => canvasRef,
    stageContainer: canvasStageEl,
    onStatusChanged: () => {
      if (activationReplay.isPlaying()) {
        clearAllScoutGhosts();
      }
      activationBar?.refresh();
      combatPanel?.refreshHudLog();
    },
  });

  const botBeatScheduler = new SparringBeatScheduler({
    getDelayMs: (beatKind) => getBotBeatDelayMs(beatKind),
    onBeatStateChanged: () => {
      if (botBeatScheduler.isBeatInFlight()) {
        clearAllScoutGhosts();
      }
      activationBar?.refresh();
      canvasRef?.requestRender();
    },
  });

  const getHumanDispatchLock = () =>
    isHumanGameplayDispatchLocked({
      state: store.getState(),
      ruleset: store.getRuleset(),
      refereeOverride: store.getRefereeOverride(),
      botBeatInFlight: botBeatScheduler.isBeatInFlight(),
    });

  let transientBotScatterOverlay: {
    spec: import("./engine/types").BotActionPreviewOverlaySpec;
    expiresAt: number;
    timerId: number | null;
  } | null = null;
  const clearTransientBotScatter = (): void => {
    if (transientBotScatterOverlay?.timerId != null) {
      window.clearTimeout(transientBotScatterOverlay.timerId);
    }
    transientBotScatterOverlay = null;
  };

  const flushTransientFxAndBotBeats = (opts?: {
    clearToasts?: boolean;
    clearReplayTapes?: boolean;
  }): void => {
    clearAllScoutGhosts();
    activationReplay.stopReplay();
    if (opts?.clearReplayTapes) {
      activationReplay.clearAllTapes();
    }
    botBeatScheduler.cancelPendingBeats();
    autoDeployBotActive = false;
    autoDeployBotScheduled = false;
    pendingStagedMoveFxHint = null;
    combatFxTracker.clear();
    clearTransientBotScatter();
    canvasRef?.setHighlightedPartnerUnitId(null);
    canvasRef?.clearAllAnimations();
    if (opts?.clearToasts) {
      clearAllToasts(toastContainerEl);
    }
  };

  subscribeFxSpeed((mode) => {
    if (mode === "instant") {
      combatFxTracker.clear();
      canvasRef?.clearAllAnimations();
      prevFxStateSnapshot = null;
    } else {
      prevFxRevision = store.getStateRevision();
      prevFxStateSnapshot = structuredClone(store.getState());
    }
  });

  const confirmBotAction = (): boolean => {
    activationReplay.stopReplay();
    canvasRef?.snapInFlightUnitMotions();
    let appliedAny = false;
    let firstError: string | null = null;
    botBeatScheduler.runConsecutiveBeats({
      store,
      previewCache: aiPreviewCache,
      maxSteps: 12,
      shouldContinue: (nextPreview, _count, lastPacket) => {
        const curState = store.getState();
        if (curState.pendingReaction) return false;
        if (curState.scenarioState?.phase !== "activation") return false;
        if (!curState.activeActivation) return false;
        return (
          nextPreview.awaitingSide === lastPacket.side &&
          isSideAiControlled(curState, nextPreview.awaitingSide)
        );
      },
      onStepApplied: (res) => {
        appliedAny = true;
        showToast(`🤖 ${res.summary}`, "info");
      },
      onStepError: (reason) => {
        firstError = reason;
      },
    });
    if (!appliedAny && firstError) {
      showToast(firstError, "error");
      return false;
    }
    return appliedAny;
  };

  const applyReactionPacket = (packet: MatchActionPacket): boolean => {
    activationReplay.stopReplay();
    canvasRef?.snapInFlightUnitMotions();
    const res = aiPreviewCache.applyPacket(store, packet);
    if (!res.ok) {
      showToast(res.reason, "error");
      return false;
    }
    showToast(`⚡ ${res.summary}`, "success");
    return true;
  };

  const triggerAutoDeployBot = (): void => {
    canvasRef?.snapInFlightUnitMotions();
    autoDeployBotActive = true;
    const res = aiPreviewCache.autoDeployBotSteps(store);
    if (!res.ok) {
      showToast(res.reason ?? "Auto-Deploy Bot failed.", "error");
      return;
    }
    if (res.finalPhase !== "deployment" && res.finalPhase !== "deployment_rolloff") {
      autoDeployBotActive = false;
    }
    if (res.stepsApplied > 0) {
      const tail =
        res.finalPhase === "initiative"
          ? " — Turn 1 Initiative started!"
          : " (Bot will auto-deploy after each of your remaining drops).";
      showToast(
        `🤖 Auto-deployed ${res.stepsApplied} Bot placement${
          res.stepsApplied === 1 ? "" : "s"
        }${tail}`,
        "success"
      );
    } else {
      showToast(
        "🤖 Auto-Deploy Bot armed — Bot will automatically place its models after your drops.",
        "info"
      );
    }
  };

  const assistToast = new AssistToast(canvasStageEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
    onStuntResolved: () => {
      benchTourController?.notifyExternalResolution();
    },
  });

  const xcomHoverCard = new XcomHoverCard(canvasStageEl, {
    onSelectUnit: (uid) => {
      combatPanel?.setActiveDeckUnitId(uid);
    },
    onCycle: (delta) => {
      combatPanel?.cycleDeckCard(delta);
    },
    isSuppressed: () =>
      Boolean(
        showcaseAutoPlayer?.isPlaying() ||
          showcaseAutoPlayer?.isCleanHud() ||
          getActiveInterruptFrame(store.getState()) != null
      ),
  });

  const syncDockMountsAndSightline = (): void => {
    if (!leftTacticalDock) return;
    const hasMatch = Boolean(store.getState().matchConfig);
    if (activationRibbon) {
      activationRibbon.setDockMount(
        hasMatch ? leftTacticalDock.getTurnSlotEl() : null
      );
    }
    if (combatPanel) {
      const hasScoutGhosts = canvasRef?.hasScoutGhosts() ?? false;
      let scoutPreviewCtx: LeftDockScoutPreviewContext | null = null;
      if (hasScoutGhosts && canvasRef) {
        const ghosts = canvasRef.getScoutGhosts();
        const focusedId = canvasRef.getFocusedScoutGhostUnitId();
        const hoveredTgtId = canvasRef.getHoveredScoutTargetUnitId();
        const bundle = evaluateMemoizedScoutBundle(
          ghosts,
          focusedId,
          hoveredTgtId
        );
        if (bundle && focusedId && hoveredTgtId && bundle.outgoingPreview) {
          const atkProf = store.findUnitProfile(focusedId);
          const activeSideNow = store.getState().activeSide ?? "south";
          if (atkProf) {
            scoutPreviewCtx = {
              projectedState: bundle.projectedState,
              observerId: focusedId,
              targetUnitId: hoveredTgtId,
              preview: bundle.outgoingPreview,
              cursorScreen: lastScoutCursorScreen,
              attackerCode: atkProf.code,
              attackerName: atkProf.name,
              isEnemyGhost: atkProf.side !== activeSideNow,
            };
          }
        }
      }
      leftTacticalDock.refreshSightlineAndOdds(
        combatPanel,
        xcomHoverCard,
        canvasRef
          ? {
              worldToScreen: (wx, wy) => canvasRef!.worldToScreen(wx, wy),
              getPxPerInch: () => canvasRef!.getPxPerInch(),
            }
          : undefined,
        {
          hasActiveScoutGhosts: hasScoutGhosts,
          scoutPreview: scoutPreviewCtx,
        }
      );
    }
    pieceInspector3D?.refresh();
  };

  leftTacticalDock = new LeftTacticalDock(leftDrawerEl, store, {
    onLayoutResize: () => {
      canvasRef?.resize();
    },
    onModeChanged: () => {
      syncDockMountsAndSightline();
    },
  });

  combatPanel = new CombatPanel(canvasStageEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
    onHoverPartnerUnit: (partnerId, anchorId) => {
      canvasRef?.setHighlightedPartnerUnitId(partnerId, anchorId);
    },
    isHumanDispatchLocked: () => getHumanDispatchLock(),
    onBeforeHumanAction: () => {
      assistToast.dismissIfResolved();
      activationReplay.stopReplay();
      canvasRef?.snapInFlightUnitMotions();
    },
    onResetCombatFxNonces: () => {
      combatFxTracker.clear();
    },
    canReplayLatest: () => activationReplay.getStatus().hasLatestTape,
    isReplayActive: () => activationReplay.isPlaying(),
    onReplayLatest: () => {
      showcaseAutoPlayer?.notifyUserInteraction();
      activationReplay.playLatestActivation();
    },
    onStopReplay: () => {
      activationReplay.stopReplay();
    },
    onTogglesChanged: () => {
      syncDockMountsAndSightline();
      activationBar?.refresh();
      canvasRef?.requestRender();
    },
    onFocusRequested: () => {
      leftTacticalDock?.ensureTacticalHudAndScrollToCombat();
      syncDockMountsAndSightline();
    },
    onActionResolved: () => {
      const rx = store.getState().pendingReaction;
      if (!rx || rx.kind !== "combat_pre_injury") {
        leftTacticalDock?.clearLiveHover();
        xcomHoverCard.resetAndHide();
      }
      benchTourController?.notifyExternalResolution();
    },
    onTransientBotScatter: (vis) => {
      clearTransientBotScatter();
      if (!vis.landedPoint) return;
      const spec: import("./engine/types").BotActionPreviewOverlaySpec = {
        side: vis.side,
        actionType: "resolve_combat_scatter",
        label: vis.summary,
        reason: vis.summary,
        attackLine: {
          from: vis.origin,
          to: vis.landedPoint,
          tone: "reaction",
          blastRadiusInches: vis.blastRadiusInches,
        },
      };
      const timerId = window.setTimeout(() => {
        transientBotScatterOverlay = null;
        canvasRef?.requestRender();
      }, 4500);
      transientBotScatterOverlay = {
        spec,
        expiresAt: Date.now() + 4500,
        timerId,
      };
      canvasRef?.requestRender();
    },
  });
  combatPanel.setBottomBarMount(bottomCombatSlotEl);

  const hudTooltipDockEl = document.createElement("div");
  hudTooltipDockEl.id = "hud-tooltip-dock";
  hudTooltipDockEl.className = "hud-tooltip-dock hidden";
  hudTooltipDockEl.setAttribute("role", "status");
  canvasStageEl.appendChild(hudTooltipDockEl);

  let activeHudTipTarget: HTMLElement | null = null;
  const hideHudTooltip = (): void => {
    activeHudTipTarget = null;
    hudTooltipDockEl.textContent = "";
    hudTooltipDockEl.classList.add("hidden");
  };
  const showHudTooltip = (el: HTMLElement, text: string): void => {
    if (!text.trim()) {
      hideHudTooltip();
      return;
    }
    activeHudTipTarget = el;
    hudTooltipDockEl.textContent = text;
    hudTooltipDockEl.classList.remove("hidden");
  };

  document.addEventListener("pointerover", (e) => {
    const target =
      e.target instanceof Element
        ? e.target.closest<HTMLElement>("[data-hud-tip]")
        : null;
    if (!target) {
      if (activeHudTipTarget) hideHudTooltip();
      return;
    }
    if (target !== activeHudTipTarget) {
      showHudTooltip(target, target.dataset.hudTip ?? "");
    }
  });
  document.addEventListener("pointerout", (e) => {
    if (!activeHudTipTarget) return;
    const related =
      e.relatedTarget instanceof Element
        ? e.relatedTarget.closest<HTMLElement>("[data-hud-tip]")
        : null;
    if (!related || related !== activeHudTipTarget) {
      hideHudTooltip();
    }
  });
  document.addEventListener("pointerdown", () => hideHudTooltip());
  window.addEventListener("blur", () => hideHudTooltip());

  let lastAutoSelectedAiUnitId: string | null = null;
  let aiAutoSelectScheduled = false;
  let prevUnitPositions = new Map<string, { x: number; y: number; z: number }>();
  let isSyncingRulesSideEffects = false;

  const confirmStagedMoveWithAutoRetreat = (): boolean => {
    const stagedNow = store.getStagedMove();
    const stateNow = store.getState();
    const actNow = stateNow.activeActivation;
    let isAutoRetreat = false;
    if (
      stagedNow &&
      actNow &&
      actNow.unitId === stagedNow.unitId &&
      actNow.movementSlot === null &&
      actNow.activeDragMode !== "retreat" &&
      canAutoStageRetreatForEngagedUnit(
        stateNow,
        store.getRuleset(),
        stagedNow.unitId
      )
    ) {
      const evalNow = evaluateStagedMoveGhost({
        store,
        staged: stagedNow,
        shiftBypass: false,
      });
      if (
        evalNow &&
        classifyEngagedMoveDestination(
          stateNow,
          store.getRuleset(),
          stagedNow.unitId,
          evalNow.landingPos,
          evalNow.landingZ,
          stagedNow.desiredRot,
          stagedNow.initialEngagedEnemyIds
        ) === "retreat"
      ) {
        isAutoRetreat = true;
        store.updateActiveActivation(
          { activeDragMode: "retreat" },
          { commit: false }
        );
      }
    }

    // Rulebook pp. 9, 14, 18, 23, 27: Stage interactive Retreat Free Strike confirmation when 1+ strikers
    // are eligible (or complete immediately with 0 extra prompt when 0 enemies can Free Strike).
    const stForRetreat = store.getState();
    const actForRetreat = stForRetreat.activeActivation;
    const isInitialRetreatExecution = Boolean(
      stagedNow &&
        actForRetreat &&
        actForRetreat.unitId === stagedNow.unitId &&
        !actForRetreat.refereeOverride &&
        actForRetreat.moveUsedInches < 0.05 &&
        (actForRetreat.activeDragMode === "retreat" || isAutoRetreat)
    );
    if (isInitialRetreatExecution && stagedNow && actForRetreat) {
      if (canConfirmStagedMove(store, stagedNow)) {
        const evalDest = evaluateStagedMoveGhost({
          store,
          staged: stagedNow,
          shiftBypass: false,
        });
        const eligible = collectEligibleRetreatFreeStrikes({
          state: stForRetreat,
          ruleset: store.getRuleset(),
          retreatingUnitId: stagedNow.unitId,
        });

        if (eligible.strikesQueue.length > 0 && evalDest) {
          const retProf = store.findUnitProfile(stagedNow.unitId);
          if (retProf) {
            const stageRes = applyMatchAction(
              stForRetreat,
              {
                type: "move_unit",
                side: retProf.side,
                unitId: stagedNow.unitId,
                mode: "retreat",
                x: evalDest.landingPos.x,
                y: evalDest.landingPos.y,
                z: evalDest.landingZ,
                rot: stagedNow.desiredRot,
                awaitFreeStrikes: true,
              },
              store.getRuleset()
            );
            if (stageRes.ok) {
              canvasRef?.cancelStagedMove();
              store.replaceMatchState(stageRes.state);
              showToast(`⚠ ${stageRes.summary}`, "info");
              syncDockMountsAndSightline();
              return true;
            }
          }
        } else {
          // 0 eligible Free Strikers (e.g. Disengage, Grand Anchorite, Shadow-Walker, Elitist vs non-ELITE):
          // apply any one-time on-retreat hooks (Leech Grip / Pride Burning Shame) and complete Retreat immediately!
          let hookNotes: string[] = [];
          store.applyMatchStateMutation(
            (draft) => {
              hookNotes = applyRetreatOnLeaveHooks(
                draft,
                store.getRuleset(),
                stagedNow.unitId
              );
            },
            { commit: false }
          );
          const parts: string[] = [];
          if (hookNotes.length > 0) parts.push(hookNotes.join("; "));
          if (eligible.exemptReason) parts.push(eligible.exemptReason);
          if (parts.length > 0) {
            showToast(`↩ Retreat: ${parts.join(" • ")}`, "info");
          }
        }
      }
    }

    // RAW v1.1 Target-Locked Charge (Rulebook pp. 18, 22): snap staged Charge destination strictly
    // toward `declaredChargeTargetId` (allowing Suicidal Bravery rim-slides & Diving Charge drops).
    const stForCharge = store.getState();
    const actForCharge = stForCharge.activeActivation;
    const isLockedChargeConfirm = Boolean(
      stagedNow &&
        actForCharge &&
        actForCharge.unitId === stagedNow.unitId &&
        !actForCharge.refereeOverride &&
        (actForCharge.activeDragMode === "charge" ||
          actForCharge.movementSlot === "charge") &&
        (actForCharge.declaredChargeTargetId || actForCharge.chargeTargetIds.length > 0)
    );
    if (isLockedChargeConfirm && stagedNow && actForCharge) {
      const targetId =
        actForCharge.declaredChargeTargetId ?? actForCharge.chargeTargetIds[0];
      const remBudget = Math.max(
        0,
        actForCharge.moveAllowanceInches - actForCharge.moveUsedInches
      );
      if (targetId && remBudget >= 0.05) {
        const locked = resolveLockedChargeDestination({
          state: stForCharge,
          ruleset: store.getRuleset(),
          chargerId: stagedNow.unitId,
          targetUnitId: targetId,
          chargeBudget: remBudget,
          desiredPos: stagedNow.desiredPos,
          desiredZ: stagedNow.preferredTargetZ ?? null,
          desiredRot: stagedNow.desiredRot,
        });
        if (locked.ok) {
          const arcWaypoints =
            locked.evalPath && locked.evalPath.clampedPath.length > 2
              ? locked.evalPath.clampedPath.slice(1, -1)
              : [];
          store.setStagedMove({
            ...stagedNow,
            waypoints: arcWaypoints,
            desiredPos: locked.landingPos,
            preferredTargetZ: locked.landingZ,
          });
          const committed =
            canvasRef?.confirmStagedMove(locked.evalPath) ?? false;
          if (committed) {
            store.updateActiveActivation(
              {
                chargeSucceeded: locked.chargeSucceeded,
                ...(locked.chargeSucceeded && locked.engagedEnemyIds.length > 0
                  ? {
                      chargeTargetIds: Array.from(
                        new Set([targetId, ...locked.engagedEnemyIds])
                      ),
                    }
                  : {}),
              },
              { commit: false }
            );
            const chargerProf = store.findUnitProfile(stagedNow.unitId);
            const targetProf = store.findUnitProfile(targetId);
            if (!locked.chargeSucceeded) {
              showToast(
                `⚠ [${chargerProf?.code ?? stagedNow.unitId}] Charge Failed (short by ${locked.shortByInches.toFixed(
                  1
                )}") toward [${targetProf?.code ?? targetId}]`,
                "warn"
              );
            }
            benchTourController?.notifyExternalResolution();
          }
          return committed;
        }
      }
    }

    const committed = canvasRef?.confirmStagedMove() ?? false;
    if (committed) {
      benchTourController?.notifyExternalResolution();
    }
    return committed;
  };

  const cancelStagedMoveWithAutoRetreatCleanup = (): boolean => {
    const cancelled = canvasRef?.cancelStagedMove() ?? false;
    const actAfter = store.getState().activeActivation;
    if (
      actAfter &&
      actAfter.movementSlot === null &&
      actAfter.activeDragMode === "retreat"
    ) {
      store.updateActiveActivation(
        { activeDragMode: "idle" },
        { commit: false }
      );
    }
    return cancelled;
  };

  store.subscribe(() => {
    if (!isSyncingRulesSideEffects) {
      isSyncingRulesSideEffects = true;
      try {
        const st = store.getState();
        const rs = store.getRuleset();

        // 1. Single-source-of-truth Hide/Fade stealth cleanup across ALL move/reveal/OoA triggers
        // (covers Proving Grounds & free sandbox where `scenarioState == null`!)
        let anyUnitHasStealth = false;
        for (const u of Object.values(st.units)) {
          if (unitHasStealthFlag(u)) {
            anyUnitHasStealth = true;
            break;
          }
        }
        if (anyUnitHasStealth) {
          const probe = structuredClone(st);
          const revealed = clearBrokenStealthFlagsOnDraft(probe, rs, {
            prevPositions: prevUnitPositions,
          });
          if (revealed.length > 0) {
            store.applyMatchStateMutation(
              (draft) => {
                clearBrokenStealthFlagsOnDraft(draft, rs, {
                  prevPositions: prevUnitPositions,
                });
              },
              { commit: false }
            );
          }
        }
        const nextPositions = new Map<string, { x: number; y: number; z: number }>();
        for (const [uid, u] of Object.entries(store.getState().units)) {
          nextPositions.set(uid, { x: u.x, y: u.y, z: u.z });
        }
        prevUnitPositions = nextPositions;

        // 2. Engaged canvas auto-retreat staging handoff
        const postSt = store.getState();
        const postAct = postSt.activeActivation;
        const staged = store.getStagedMove();
        if (postAct && postAct.movementSlot === null) {
          if (
            staged &&
            !staged.awaitingDashUnlock &&
            staged.unitId === postAct.unitId &&
            staged.startedEngaged &&
            postAct.activeDragMode === "idle" &&
            canAutoStageRetreatForEngagedUnit(postSt, rs, staged.unitId)
          ) {
            const evalStaged = evaluateStagedMoveGhost({
              store,
              staged,
              shiftBypass: false,
            });
            if (
              evalStaged &&
              classifyEngagedMoveDestination(
                postSt,
                rs,
                staged.unitId,
                evalStaged.landingPos,
                evalStaged.landingZ,
                staged.desiredRot,
                staged.initialEngagedEnemyIds
              ) === "retreat"
            ) {
              store.updateActiveActivation(
                { activeDragMode: "retreat" },
                { commit: false }
              );
            }
          } else if (
            !staged &&
            postAct.activeDragMode === "retreat"
          ) {
            store.updateActiveActivation(
              { activeDragMode: "idle" },
              { commit: false }
            );
          }
        }
      } finally {
        isSyncingRulesSideEffects = false;
      }
    }

    leftTacticalDock?.syncModeFromStore();
    syncDockMountsAndSightline();
    aiPreviewCache.syncLastBotAction(store);
    bottomHudClearance?.sync();
    if (store.getCombatTargeting()) {
      hideHudTooltip();
    }

    // Auto-clear transient Multi-Ghost Scouting on any mutating store action, activation, Referee ON, Bot turn, or phase exit
    const curFxRev = store.getStateRevision();
    if (
      canvasRef?.hasScoutGhosts() &&
      (curFxRev !== prevFxRevision || !isScoutModeCurrentlyEligible())
    ) {
      clearAllScoutGhosts();
    }

    // Transient M7F.1 FX translation & Undo/Redo/Clear/Import atomic flush
    if (curFxRev !== prevFxRevision) {
      const changeKind = store.getLastChangeKind();
      const nextSnapshotState = store.getState();
      const stagedHint = pendingStagedMoveFxHint;
      pendingStagedMoveFxHint = null;
      if (
        changeKind === "undo" ||
        changeKind === "redo" ||
        changeKind === "clear" ||
        changeKind === "import" ||
        changeKind === "cancel_gesture"
      ) {
        flushTransientFxAndBotBeats();
        activationReplay.recordTransition({
          prev: prevReplayStateSnapshot,
          next: nextSnapshotState,
          changeKind,
          stagedMoveHint: stagedHint,
        });
      } else {
        activationReplay.recordTransition({
          prev: prevReplayStateSnapshot,
          next: nextSnapshotState,
          changeKind,
          stagedMoveHint: stagedHint,
        });
        if (getFxDurationMultiplier() > 0 && prevFxStateSnapshot) {
          const fxSpecs = translateMatchStateTransitionToFx({
            prev: prevFxStateSnapshot,
            next: nextSnapshotState,
            ruleset: store.getRuleset(),
            stagedMoveHint: stagedHint,
            combatFxTracker,
          });
          if (fxSpecs.length > 0) {
            canvasRef?.enqueueAnimations(fxSpecs);
          }
        }
      }
      prevFxRevision = curFxRev;
      prevReplayStateSnapshot = shallowCloneReplayState(nextSnapshotState);
      prevFxStateSnapshot =
        getFxDurationMultiplier() > 0
          ? structuredClone(nextSnapshotState)
          : null;

      // M8B.1: Auto-resolve Bot-owned interrupt stack frames via SparringBeatScheduler
      // even during a Human player's active turn, handing control cleanly back to the Human.
      const topIntAfter = getActiveInterruptFrame(nextSnapshotState);
      if (
        topIntAfter &&
        isSideAiControlled(nextSnapshotState, topIntAfter.controllerSide) &&
        !store.getRefereeOverride() &&
        !botBeatScheduler.isBeatInFlight()
      ) {
        const expectedFrameId = topIntAfter.frameId;
        const reactDelay = getBotBeatDelayMs("activate_or_phase");
        botBeatScheduler.scheduleBeat(() => {
          const liveSt = store.getState();
          const liveTop = getActiveInterruptFrame(liveSt);
          if (!liveTop || liveTop.frameId !== expectedFrameId) return;
          if (!isSideAiControlled(liveSt, liveTop.controllerSide)) return;
          if (store.getRefereeOverride()) return;
          const dec = chooseBotInterruptAction(liveSt, liveTop.controllerSide, {
            ruleset: store.getRuleset(),
          });
          if (!dec) return;
          const res = aiPreviewCache.applyPacket(store, dec.packet);
          if (res.ok) {
            showToast(`🤖 ${res.summary}`, "info");
          }
        }, reactDelay);
      }
    }

    // Auto-select AI previewed acting unit so its datasheet opens in RightSidebar immediately
    const aiPreviewNow = aiPreviewCache.getPreview(store);
    const aiUnitId =
      aiPreviewNow?.overlay.actorUnitId ??
      aiPreviewNow?.overlay.ghostPose?.unitId ??
      null;
    if (!aiUnitId) {
      lastAutoSelectedAiUnitId = null;
    } else if (
      aiUnitId !== lastAutoSelectedAiUnitId &&
      !aiAutoSelectScheduled &&
      store.findUnitProfile(aiUnitId)
    ) {
      lastAutoSelectedAiUnitId = aiUnitId;
      aiAutoSelectScheduled = true;
      window.setTimeout(() => {
        aiAutoSelectScheduled = false;
        const curSel = store.getSelection();
        if (
          lastAutoSelectedAiUnitId &&
          store.findUnitProfile(lastAutoSelectedAiUnitId) &&
          (curSel?.kind !== "unit" || curSel.id !== lastAutoSelectedAiUnitId)
        ) {
          store.selectUnit(lastAutoSelectedAiUnitId, {
            forceFocus: true,
            preservePickMode: true,
          });
        }
      }, 0);
    }

    const ph = store.getState().scenarioState?.phase;
    if (ph !== "deployment" && ph !== "deployment_rolloff") {
      autoDeployBotActive = false;
    } else if (
      autoDeployBotActive &&
      !autoDeployBotScheduled &&
      aiPreviewNow
    ) {
      autoDeployBotScheduled = true;
      botBeatScheduler.scheduleBeat(() => {
        autoDeployBotScheduled = false;
        if (!autoDeployBotActive) return;
        const stepRes = aiPreviewCache.autoDeployBotSteps(store);
        if (
          stepRes.finalPhase !== "deployment" &&
          stepRes.finalPhase !== "deployment_rolloff"
        ) {
          autoDeployBotActive = false;
          if (stepRes.stepsApplied > 0 && stepRes.finalPhase === "initiative") {
            showToast(
              "🤖 Bot finished deployment — Turn 1 Initiative started!",
              "success"
            );
          }
        }
      });
    }
  });

  const topCenterHudEl = document.createElement("div");
  topCenterHudEl.id = "top-center-hud";
  topCenterHudEl.className = "top-center-hud";

  const canvas = new BattlefieldCanvas(canvasStageEl, store, {
    onTelemetry: (telemetry) => {
      topBar?.updateTelemetry(telemetry);
      const ctNow = store.getCombatTargeting();
      if (ctNow && (ctNow.lockedTargetUnitId || ctNow.lockedTargetPoint)) {
        syncDockMountsAndSightline();
      }
    },
    getTopHudInsetPx: () => {
      if (!topCenterHudEl.isConnected) return 0;
      const h = topCenterHudEl.getBoundingClientRect().height;
      return Number.isFinite(h) && h > 4 ? h + 10 : 0;
    },
    isSpawnerOpen: () =>
      !leftDrawerEl.classList.contains("collapsed") &&
      leftTacticalDock?.getActiveMode() === "spawner",
    onStartDrag: () => {
      activationReplay.stopReplay();
      assistToast.dismiss();
      xcomHoverCard.hide();
    },
    onCancelReplay: () => activationReplay.stopReplay(),
    onUserCanvasInteraction: () => {
      assistToast.dismissIfResolved();
      showcaseAutoPlayer?.notifyUserInteraction();
    },
    shouldSuppressMovementRings: () =>
      Boolean(
        showcaseAutoPlayer?.isPlaying() || showcaseAutoPlayer?.isCleanHud()
      ),
    shouldSuppressRedeployOverlay: () =>
      Boolean(
        showcaseAutoPlayer?.isPlaying() || showcaseAutoPlayer?.isCleanHud()
      ),
    isScoutModeEligible: () => isScoutModeCurrentlyEligible(),
    getScoutCanvasOverlay: ({ ghosts, focusedUnitId, hoveredTargetUnitId }) =>
      evaluateMemoizedScoutBundle(ghosts, focusedUnitId, hoveredTargetUnitId)
        ?.overlay ?? null,
    onScoutGhostsChanged: ({
      ghosts,
      focusedUnitId,
      hoveredTargetUnitId,
      cursorScreen,
    }) => {
      lastScoutCursorScreen = cursorScreen;
      const bundle = evaluateMemoizedScoutBundle(
        ghosts,
        focusedUnitId,
        hoveredTargetUnitId
      );
      if (!bundle || ghosts.size === 0) {
        scoutGhostPill?.hide();
      } else {
        const focusedProf = focusedUnitId
          ? store.findUnitProfile(focusedUnitId)
          : undefined;
        scoutGhostPill?.update({
          ghostCount: ghosts.size,
          focusedCode: focusedProf?.code ?? null,
          focusedSide: focusedProf?.side ?? null,
          incomingCount: bundle.incomingCount,
          indirectNoLosThreats: bundle.indirectNoLosThreats,
        });
      }
      syncDockMountsAndSightline();
    },
    onInspectTerrain3D: (target) => {
      showcaseAutoPlayer?.notifyUserInteraction();
      pieceInspector3D?.open(target);
    },
    resolveLockedChargeDragEvaluation: ({
      unitId,
      desiredPos,
      desiredZ,
      desiredRot,
      maxMove,
      effectiveTerrain,
    }) => {
      const st = store.getState();
      const act = st.activeActivation;
      if (!act || act.unitId !== unitId || act.refereeOverride) return null;
      const targetId = act.declaredChargeTargetId ?? act.chargeTargetIds[0];
      if (!targetId || maxMove < 0.05) return null;
      const locked = resolveLockedChargeDestination({
        state: st,
        ruleset: store.getRuleset(),
        chargerId: unitId,
        targetUnitId: targetId,
        chargeBudget: maxMove,
        desiredPos,
        desiredZ,
        desiredRot,
        terrainOverride: effectiveTerrain,
      });
      return locked.ok ? locked.evalPath : null;
    },
    isGameplayDispatchLocked: () => getHumanDispatchLock(),
    onStagedMoveCommitted: (info) => {
      pendingStagedMoveFxHint = info;
    },
    onCompleteUnitDrag: (ev) => {
      assistToast.presentFromDrag(ev);
    },
    onBlockedUnitDrag: (_unitId, reason) => {
      showToast(reason, "info");
    },
    getUnitOverlaySpec: (unitId) => {
      const st = store.getState();
      const rs = store.getRuleset();
      const topInt = getActiveInterruptFrame(st);
      if (
        topInt &&
        topInt.kind === "directional_forced_move" &&
        topInt.forcedMoveSpec &&
        topInt.forcedMoveSpec.movedUnitId === unitId &&
        resolveSideController(st, topInt.controllerSide) === "human"
      ) {
        const maxDist = topInt.forcedMoveSpec.maxInches;
        return {
          innerMoveRadiusInches: maxDist,
          innerMoveLabel: `${topInt.forcedMoveSpec.label} (${maxDist}")`,
          innerMoveTone: "retreat",
          outerDashRadiusInches: null,
          threatRadiusInches: null,
          activeDragAllowance: {
            maxMoveInches: maxDist,
            effectiveMoveCharacteristicInches: maxDist,
            modeLabel: `${topInt.forcedMoveSpec.label} (${maxDist}")`,
            ignoreDifficultTerrain: false,
            ignoreClimbAndFall: false,
            suppressFreeStrikes: false,
            enforceEnemyEngagementBuffer: false,
            requireEndDisengaged: false,
          },
        };
      }
      if (
        topInt &&
        topInt.kind === "evade_reposition" &&
        topInt.evadeSpec &&
        topInt.evadeSpec.rolledAllowanceInches != null &&
        topInt.evadeSpec.evadeUnitId === unitId &&
        resolveSideController(st, topInt.controllerSide) === "human"
      ) {
        const d3 = topInt.evadeSpec.rolledAllowanceInches;
        const forbidEnemy = topInt.evadeSpec.forbidEnemyEngagementZone;
        const mode = topInt.evadeSpec.mode ?? "skirmisher_evade";
        const modeLabel =
          mode === "harrowing_assault"
            ? `Harrowing Assault (${d3}")`
            : mode === "loudspeakers"
            ? `Loudspeakers (${d3}")`
            : mode === "time_slip"
            ? 'Time Slip (≤6" Blink)'
            : mode === "temporal_assassin_redeploy"
            ? 'Temporal Assassin (≤1" Target 2)'
            : mode === "temporal_slipstream"
            ? 'Temporal Slipstream (≤1" Target)'
            : mode === "secret_paths_arrival"
            ? 'Secret Paths (4-Edge >8")'
            : mode === "rapid_redeploy"
            ? "Rapid Redeployment"
            : `SKIRMISHER Evade (${d3}")`;
        const evMove = evaluateMove(st, unitId, { ruleset: rs, intent: "move" });
        const isBlinkRing =
          mode === "time_slip" ||
          mode === "temporal_assassin_redeploy" ||
          mode === "temporal_slipstream";
        return {
          innerMoveRadiusInches: isBlinkRing ? d3 : d3,
          innerMoveLabel: modeLabel,
          innerMoveTone:
            mode === "harrowing_assault" ||
            mode === "loudspeakers" ||
            mode === "temporal_assassin_redeploy" ||
            mode === "temporal_slipstream"
              ? "charge"
              : "retreat",
          outerDashRadiusInches: null,
          threatRadiusInches: null,
          activeDragAllowance: {
            maxMoveInches: d3,
            effectiveMoveCharacteristicInches: d3,
            modeLabel,
            ignoreDifficultTerrain: isBlinkRing || evMove.ignoresDifficultTerrain,
            ignoreClimbAndFall: isBlinkRing,
            suppressFreeStrikes: true,
            enforceEnemyEngagementBuffer: forbidEnemy,
            requireEndDisengaged: forbidEnemy,
          },
        };
      }
      return buildUnitSpatialOverlaySpec(
        st,
        rs,
        unitId,
        store.getForcedMoveConfig()
      );
    },
    getUnitThreatProfile: (unitId) =>
      computeUnitThreatProfileSpec(store.getState(), store.getRuleset(), unitId),
    getMoveLoSSightlines: (input) =>
      computeMoveLoSSightlines({
        state: store.getState(),
        ruleset: store.getRuleset(),
        unitId: input.unitId,
        originPos: input.originPos,
        originStage: input.originStage,
      }),
    onPickChargeTarget: (chargerId, targetId) => {
      activationBar?.handleBoardPickedChargeTarget(chargerId, targetId);
    },
    getCombatTargetingOverlay: (hoveredUnitId, cursorWorld) =>
      combatPanel?.buildCanvasOverlaySpec(hoveredUnitId, cursorWorld) ?? null,
    onCombatHoverUpdate: ({ screenPos, worldPos, hoveredUnitId }) => {
      leftTacticalDock?.updateLiveHover({
        screenPos,
        worldPos,
        hoveredUnitId,
        activeDragGhost: leftTacticalDock.getLastHover().activeDragGhost,
      });
      syncDockMountsAndSightline();
    },
    onCanvasHoverUpdate: (info) => {
      leftTacticalDock?.updateLiveHover(info);
      syncDockMountsAndSightline();
    },
    onPickCombatTarget: (picked) => {
      const handled = combatPanel?.handleCanvasPick(picked) ?? false;
      syncDockMountsAndSightline();
      return handled;
    },
    onTryPickSpecialActionUnit: (unitId) => {
      const handled =
        combatPanel?.handleCanvasSpecialActionUnitClick(unitId) ?? false;
      if (handled) syncDockMountsAndSightline();
      return handled;
    },
    onClickCoActivePartner: (partnerUnitId) => {
      const st = store.getState();
      if (st.pendingReaction || getActiveInterruptFrame(st) || !st.activeActivation) return false;
      if (st.activeActivation.fireteamPartnerId !== partnerUnitId) return false;
      if (getHumanDispatchLock().locked) return false;
      activationReplay.stopReplay();
      canvasRef?.snapInFlightUnitMotions();
      if (st.matchConfig && st.scenarioState) {
        const res = applyMatchAction(
          st,
          {
            type: "switch_joint_active_unit",
            side: st.activeSide ?? "south",
            unitId: partnerUnitId,
          },
          store.getRuleset()
        );
        if (!res.ok) {
          showToast(res.reason, "error");
          return false;
        }
        store.replaceMatchState(res.state);
        store.selectEntity({ kind: "unit", id: partnerUnitId }, { forceFocus: true });
        showToast(res.summary, "info");
        return true;
      }
      if (store.switchJointActiveUnit(partnerUnitId)) {
        store.selectEntity({ kind: "unit", id: partnerUnitId }, { forceFocus: true });
        return true;
      }
      return false;
    },
    getScenarioOverlay: (cursorWorld) => {
      const st = store.getState();
      if (!st.matchConfig || !st.scenarioState) return null;
      const sel = store.getSelection();
      const isRef = store.getRefereeOverride();
      const visibleIntel = resolveVisibleSecretIntelForViewer(st, {
        refereeOverride: isRef,
        stagedPreview: combatPanel?.getStagedPostDeploySecretPreview() ?? null,
      });
      return buildScenarioCanvasOverlaySpec(
        st,
        store.getRuleset(),
        getScenarioDescriptor(st.matchConfig.scenarioId),
        store.getCanvasPickMode(),
        cursorWorld,
        {
          hoveredDeployUnitId: store.getHoveredDeployUnitId(),
          selectedUnitId: sel?.kind === "unit" ? sel.id : null,
          highlightedObjectiveId: store.getHighlightedObjectiveId(),
          unitHighlights: visibleIntel.unitHighlights,
          objectiveHighlightBadges: visibleIntel.objectiveHighlights,
          stagedReinforcementGhost: turnHud?.getStagedReinforcement() ?? null,
          refereeOverride: isRef,
        }
      );
    },
    getActiveDragScenarioCues: ({ unitId, pose }) =>
      evaluateFromBelowDragContactCue(store.getState(), unitId, pose),
    getBotPreviewOverlay: () => {
      const liveBot = aiPreviewCache.getPreview(store)?.overlay ?? null;
      if (liveBot) return liveBot;
      if (
        transientBotScatterOverlay &&
        Date.now() < transientBotScatterOverlay.expiresAt
      ) {
        return transientBotScatterOverlay.spec;
      }
      return null;
    },
    getRedeployOverlay: (cursorWorld) =>
      activationBar?.buildLeftHandPathOverlay(cursorWorld) ?? null,
    onPickRedeployPoint: (unitId, worldPoint) =>
      activationBar?.handleCanvasRedeployPick(unitId, worldPoint) ?? false,
    onPickPreDeployMarker: (worldPoint) =>
      turnHud ? turnHud.handleCanvasPreDeployMarkerPick(worldPoint) : false,
    onPickDeployPoint: (unitId, worldPoint) =>
      turnHud ? turnHud.handleCanvasDeployPick(unitId, worldPoint) : false,
    onPickReinforcementPoint: (unitId, worldPoint) =>
      turnHud
        ? turnHud.handleCanvasReinforcementPick(unitId, worldPoint)
        : false,
    onRightClickCancelStagedReinforcement: () =>
      turnHud?.cancelStagedReinforcement() ?? false,
    clampUnitDragPosition: (input) => {
      const st = store.getState();
      if (
        !st.matchConfig ||
        st.scenarioState?.phase !== "deployment" ||
        input.shiftBypass ||
        store.getRefereeOverride()
      ) {
        return { x: input.x, y: input.y };
      }
      const prof = store.findUnitProfile(input.unitId);
      if (!prof) return { x: input.x, y: input.y };
      const desc = getScenarioDescriptor(st.matchConfig.scenarioId);
      const cls = desc.classifyDeploymentUnit(st, store.getRuleset(), prof);
      const dep = st.scenarioState.deployment;
      const useNormalFallback =
        dep?.infiltratorMode === "normal" || dep?.wave === "standard";
      const allowAnywhereOnBoard =
        cls.isInfiltrator &&
        dep?.infiltratorMode === "special" &&
        dep?.wave === "infiltrator";
      if (cls.isInfiltrator && desc.clampInfiltratorInteractivePose) {
        const clamped = desc.clampInfiltratorInteractivePose(
          st,
          store.getRuleset(),
          prof,
          { x: input.x, y: input.y },
          {
            rot: input.rot,
            infiltratorMode: dep?.infiltratorMode,
            infiltratorBandInches: dep?.infiltratorBandInches ?? 6,
            useNormalFallback,
            refereeOverride: false,
          }
        );
        return { x: clamped.x, y: clamped.y };
      }
      return clampPointToDeploymentBounds(
        st,
        prof,
        { x: input.x, y: input.y },
        {
          rot: input.rot,
          allowInfiltratorBand:
            cls.isInfiltrator && dep?.infiltratorMode !== "special",
          infiltratorBandInches: dep?.infiltratorBandInches ?? 6,
          allowAnywhereOnBoard,
        }
      );
    },
    validateUnitDrop: (input) => {
      const st = store.getState();
      if (
        !st.matchConfig ||
        st.scenarioState?.phase !== "deployment" ||
        input.shiftBypass ||
        store.getRefereeOverride()
      ) {
        return { ok: true };
      }
      const desc = getScenarioDescriptor(st.matchConfig.scenarioId);
      const check = validateDeploymentPlacement(st, store.getRuleset(), desc, {
        unitId: input.unitId,
        x: input.x,
        y: input.y,
        z: input.z,
        rot: input.rot,
        useNormalFallback:
          st.scenarioState.deployment?.infiltratorMode === "normal",
        ignoreTurnOrder: true,
      });
      if (!check.ok) {
        showToast(check.reason, "error");
        return { ok: false, reason: check.reason };
      }
      return { ok: true };
    },
  });
  canvas.setAnimationDurationMultiplierGetter(() => getFxDurationMultiplier());
  canvasRef = canvas;

  const panToUnit = (unitId: string): void => {
    const u = store.getState().units[unitId];
    if (u) {
      canvas.panToWorld(u.x, u.y);
    }
  };

  canvasStageEl.appendChild(topCenterHudEl);

  const openPreGameSetup = (
    mode: SetupLaunchMode = "scenario_match",
    opts?: { preserveExistingTerrainReview?: boolean }
  ): void => {
    flushTransientFxAndBotBeats();
    welcomeOverlay?.dismissForSession();
    preGameSetupPanel?.open(mode, opts);
    leftTacticalDock?.setCollapsed(false);
    leftTacticalDock?.syncModeFromStore();
    leftTacticalDock?.setManualTab("tactical");
    syncDockMountsAndSightline();
  };

  preGameSetupPanel = new PreGameSetupPanel(
    leftTacticalDock.getSetupSlotEl(),
    store,
    {
      onToast: (msg, tone) => showToast(msg, tone),
      onHoverPartnerUnit: (partnerId, anchorId) => {
        canvasRef?.setHighlightedPartnerUnitId(partnerId, anchorId);
      },
      onOpenSpawner: () => {
        leftTacticalDock?.setManualTab("spawner");
      },
      onStandaloneOpenChanged: (open) => {
        leftTacticalDock?.setStandaloneSetupOpen(open);
        syncDockMountsAndSightline();
      },
      onDoneStandalone: () => {
        leftTacticalDock?.setStandaloneSetupOpen(false);
        leftTacticalDock?.syncModeFromStore();
        syncDockMountsAndSightline();
      },
      onMatchOrMapApplied: () => {
        showcaseAutoPlayer?.stop();
        flushTransientFxAndBotBeats({ clearReplayTapes: true });
        benchTourController?.clear();
        aiPreviewCache.clearLastBotAction();
        lastTourFocusPoint = null;
        activeBenchId = null;
        topBar?.setActiveBenchId(null);
        syncBenchQueryParam(null);
        combatPanel?.close();
        combatPanel?.resetHudLogState();
      },
      onFitBoard: () => {
        canvasRef?.resize();
        canvasRef?.fitBoard();
        window.requestAnimationFrame(() => {
          canvasRef?.resize();
          canvasRef?.ensureTopHudClearance();
        });
      },
    }
  );

  const gloriousDeedsOverlay = new GloriousDeedsOverlay(canvasStageEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
    onToggleStateChanged: () => {
      turnHud?.syncDeedsChipState();
    },
  });

  turnHud = new TurnHud(leftTacticalDock.getTurnSlotEl(), store, {
    docked: true,
    hideDuringTerrainReview: true,
    onToast: (msg, tone) => showToast(msg, tone),
    onHoverPartnerUnit: (partnerId, anchorId) => {
      canvasRef?.setHighlightedPartnerUnitId(partnerId, anchorId);
    },
    onOpenMatchSetup: () => openPreGameSetup("scenario_match"),
    onOpenSpawner: () => leftTacticalDock?.setManualTab("spawner"),
    onPanToUnit: (unitId) => panToUnit(unitId),
    onFitBoard: () => canvasRef?.fitBoard(),
    onLayoutChanged: () => {
      window.requestAnimationFrame(() => canvasRef?.ensureTopHudClearance());
    },
    onAutoDeployBot: () => triggerAutoDeployBot(),
    onToggleDeedsOverlay: () => gloriousDeedsOverlay.toggle(),
    isDeedsOverlayExpanded: () => gloriousDeedsOverlay.isExpanded(),
    onStagedReinforcementChanged: () => canvasRef?.requestRender(),
    onMapRerolled: () => flushTransientFxAndBotBeats({ clearReplayTapes: true }),
  });

  activationRibbon = new ActivationRibbon(topCenterHudEl, store, {
    onPanToUnit: (unitId) => panToUnit(unitId),
    onToast: (msg, tone) => showToast(msg, tone),
    onScenarioEndTurn: () => turnHud?.triggerEndTurnToMorale(),
    onOpenLaunchpad: () => {
      showcaseAutoPlayer?.stop();
      flushTransientFxAndBotBeats({ clearReplayTapes: true });
      welcomeOverlay?.reopen();
    },
  });
  syncDockMountsAndSightline();

  new LoSHudCard(canvasStageEl, store);
  scoutGhostPill = new ScoutGhostPill(canvasStageEl, {
    onClear: () => {
      clearAllScoutGhosts();
    },
  });

  const viewportBanner = new ViewportBanner(viewportBannerMountEl);
  let contextualHelpOverlay: ContextualHelpOverlay | null = null;
  let quickStartGuideModal!: QuickStartGuideModal;

  const isUnifiedHelpOpen = (): boolean =>
    Boolean(contextualHelpOverlay?.isOpen() || quickStartGuideModal?.isOpen());

  const openUnifiedHelp = (opts?: {
    mode?: HelpOverlayMode;
    tabIndex?: number;
  }): void => {
    const mode = opts?.mode ?? "zones";
    topBar?.closeBugReportPopover();
    topBar?.closeTestBenchPopover();
    if (mode === "inspect") {
      quickStartGuideModal.setUnifiedCoOpen(true);
      quickStartGuideModal.open(opts?.tabIndex);
      contextualHelpOverlay?.open("inspect");
    } else {
      quickStartGuideModal.setUnifiedCoOpen(true);
      quickStartGuideModal.close();
      contextualHelpOverlay?.open("zones");
    }
  };

  const closeUnifiedHelp = (): void => {
    quickStartGuideModal.setUnifiedCoOpen(false);
    quickStartGuideModal.close();
    contextualHelpOverlay?.close();
  };

  const toggleUnifiedHelp = (opts?: {
    mode?: HelpOverlayMode;
    tabIndex?: number;
  }): void => {
    if (isUnifiedHelpOpen()) {
      closeUnifiedHelp();
    } else {
      openUnifiedHelp(opts);
    }
  };

  quickStartGuideModal = new QuickStartGuideModal(
    document.body,
    store,
    {
      onOpenChanged: (open) => {
        topBar?.setQuickStartGuideOpen(open);
      },
      onSwitchToZoneOverview: () => {
        openUnifiedHelp({ mode: "zones" });
      },
      onOpenContextualHelp: () => {
        openUnifiedHelp({ mode: "zones" });
      },
      onUserCloseRequested: () => {
        closeUnifiedHelp();
      },
      onLayoutChanged: () => {
        contextualHelpOverlay?.scheduleRemeasure();
      },
    }
  );
  contextualHelpOverlay = new ContextualHelpOverlay(document.body, {
    onOpenChanged: (open) => {
      if (!open) {
        quickStartGuideModal.setUnifiedCoOpen(false);
        quickStartGuideModal.close();
      } else {
        topBar?.closeBugReportPopover();
        topBar?.closeTestBenchPopover();
      }
      topBar?.setContextualHelpOpen(open);
    },
    onModeChanged: (mode) => {
      if (!contextualHelpOverlay?.isOpen()) return;
      if (mode === "inspect") {
        quickStartGuideModal.setUnifiedCoOpen(true);
        quickStartGuideModal.open();
      } else {
        quickStartGuideModal.close();
      }
    },
    onActiveInspectChanged: (controlId) => {
      quickStartGuideModal.setInspectDimmed(Boolean(controlId));
    },
    onHeaderLayoutChanged: (geometry, bottomBarRect) => {
      if (!quickStartGuideModal.isOpen()) return;
      const bounds = computeUnifiedGuideModalBounds({
        headerBottom: geometry.bottom,
        canvasStageRect: geometry.stageRect,
        bottomBarRect,
        viewport: {
          width: Math.max(320, window.innerWidth || 1536),
          height: Math.max(240, window.innerHeight || 864),
        },
      });
      quickStartGuideModal.applyUnifiedBounds(bounds);
    },
    getSuppressedOverlapRect: () => {
      if (!quickStartGuideModal.isOpen()) return null;
      const dialog = quickStartGuideModal.getDialogElement();
      if (typeof dialog.getBoundingClientRect !== "function") return null;
      const r = dialog.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) return null;
      return normalizeRect({
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
    },
    onSwapToFullGuide: () => {
      openUnifiedHelp({ mode: "inspect" });
    },
  });

  canvasStageEl.appendChild(bottomHudEl);
  canvasStageEl.appendChild(toastContainerEl);

  bottomHudClearance = bindBottomHudClearanceObserver(
    canvasStageEl,
    bottomHudEl,
    () => [canvasStageEl.querySelector<HTMLElement>("#bench-tour-bar")],
    () => {
      pieceInspector3D?.syncDefaultPlacement();
      syncToastContainerPlacement(toastContainerEl, canvasStageEl);
    }
  );

  activationBar = new ActivationBar(canvasStageEl, store, {
    mountEl: bottomHudEl,
    onToast: (msg, tone) => showToast(msg, tone),
    onPanToUnit: (unitId) => panToUnit(unitId),
    onHoverPartnerUnit: (partnerId, anchorId) => {
      canvasRef?.setHighlightedPartnerUnitId(partnerId, anchorId);
    },
    isClimbPromptOpen: () => assistToast.isOpen(),
    isCombatPanelShowingTaedium: (unitId) =>
      combatPanel?.isShowingTaediumForUnit(unitId) ?? false,
    isSpecialActionsOpen: (unitId) =>
      combatPanel?.isSpecialActionsOpenForUnit(unitId) ?? false,
    aiPreviewCache,
    onConfirmBotAction: () => {
      confirmBotAction();
    },
    onAutoDeployBot: () => triggerAutoDeployBot(),
    onConfirmStagedMove: () => confirmStagedMoveWithAutoRetreat(),
    onCancelStagedMove: () => cancelStagedMoveWithAutoRetreatCleanup(),
    onApplyReactionPacket: (packet) => {
      applyReactionPacket(packet);
    },
    onOpenCombatPanel: (unitId, opts) => {
      combatPanel?.openForUnit(unitId, opts);
    },
    onOpenSpecialActions: (unitId) => {
      combatPanel?.openSpecialActionsForUnit(unitId);
    },
    onOpenDangerousTerrainPrompt: (unitId, hazard) => {
      assistToast.presentStartActivationDanger(unitId, hazard);
    },
    onLeftHandPathResolved: () => {
      benchTourController?.notifyExternalResolution();
    },
    isHumanDispatchLocked: () => getHumanDispatchLock(),
    onBeforeHumanAction: () => {
      assistToast.dismissIfResolved();
      activationReplay.stopReplay();
      canvasRef?.snapInFlightUnitMotions();
    },
    canReplayLastBot: () => activationReplay.getStatus().hasLastBotTape,
    isReplayActive: () => activationReplay.isPlaying(),
    onReplayLastBot: () => {
      showcaseAutoPlayer?.notifyUserInteraction();
      activationReplay.playLastBotActivation();
    },
    onStopReplay: () => {
      activationReplay.stopReplay();
    },
  });

  const clearModalDialogEl =
    clearModalEl.querySelector<HTMLDivElement>(".modal-dialog")!;
  const clearModalDrag = makeDraggable(clearModalDialogEl, ".modal-drag-head", {
    paddingPx: 12,
  });

  const pasteModalDialogEl =
    pasteModalEl.querySelector<HTMLDivElement>(".modal-dialog")!;
  const pasteModalDrag = makeDraggable(pasteModalDialogEl, ".modal-drag-head", {
    paddingPx: 12,
  });

  const openClearModal = (): void => {
    clearModalEl.classList.remove("hidden");
  };

  const closeClearModal = (): void => {
    clearModalEl.classList.add("hidden");
    clearModalDrag.resetPosition();
  };

  const openPasteModal = (): void => {
    pasteErrorEl.classList.add("hidden");
    pasteErrorEl.textContent = "";
    pasteModalEl.classList.remove("hidden");
    pasteTextareaEl.focus();
    pasteTextareaEl.select();
  };

  const closePasteModal = (): void => {
    pasteModalEl.classList.add("hidden");
    pasteModalDrag.resetPosition();
    pasteErrorEl.classList.add("hidden");
    pasteErrorEl.textContent = "";
  };

  const warbandModal = new WarbandImportModal(warbandModalMountEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
  });

  let activeBenchId: string | null = null;

  const syncBenchQueryParam = (
    benchId: string | null,
    stepOneBased?: number | null
  ): void => {
    try {
      const url = new URL(window.location.href);
      if (benchId) {
        url.searchParams.set("bench", benchId);
        if (stepOneBased && stepOneBased >= 1) {
          url.searchParams.set("step", String(stepOneBased));
        } else {
          url.searchParams.delete("step");
        }
      } else {
        url.searchParams.delete("bench");
        url.searchParams.delete("step");
      }
      const nextSearch = url.searchParams.toString();
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
      window.history.replaceState(null, "", nextUrl);
    } catch {
      // Ignore history errors in restricted browser contexts
    }
  };

  let lastTourFocusPoint: { x: number; y: number } | null = null;
  let benchTourUpdateUrl = true;

  const focusCameraOnWorldPoint = (worldPoint: { x: number; y: number }): void => {
    lastTourFocusPoint = { x: worldPoint.x, y: worldPoint.y };
    canvas.focusWorldPoint(worldPoint, 105);
  };

  const explicitUrlSeed = parseExplicitUrlSeedParam(window.location.search);

  benchTourController = new BenchTourController(store, {
    armCombatStep: (step) => {
      if (!combatPanel) return false;
      if (step.kind.type === "shoot") {
        return combatPanel.armForTourStep({
          actorId: step.actorId,
          mode: "shoot",
          weaponId: step.kind.weaponId,
          targetId: step.kind.targetId,
          targetScenarioMarkerId: step.kind.targetScenarioMarkerId,
          groundPoint: step.kind.groundPoint,
          firingMode: step.kind.firingMode,
        });
      }
      if (step.kind.type === "melee") {
        return combatPanel.armForTourStep({
          actorId: step.actorId,
          mode: "melee",
          weaponId: step.kind.weaponId,
          targetId: step.kind.targetId,
          targetScenarioMarkerId: step.kind.targetScenarioMarkerId,
          firingMode: step.kind.firingMode,
        });
      }
      if (step.kind.type === "spell") {
        return combatPanel.armForTourStep({
          actorId: step.actorId,
          mode: "spell",
          spellId: step.kind.spellId,
          targetId: step.kind.targetId,
          groundPoint: step.kind.groundPoint,
          sinTier: step.kind.sinTier,
        });
      }
      if (step.kind.type === "special_action") {
        return combatPanel.armForTourStep({
          actorId: step.actorId,
          mode: "special_action",
          actionId: step.kind.actionId,
          targetId: step.kind.targetId,
        });
      }
      return false;
    },
    executeCombatStep: (opts) => combatPanel?.executeArmedAction(opts) ?? false,
    armChargeStep: (step) => {
      if (step.kind.type !== "declare_charge") return false;
      return (
        activationBar?.armChargeForTourStep(
          step.actorId,
          step.kind.targetId,
          step.kind.manualBonusDice
        ) ?? false
      );
    },
    executeChargeStep: (step) => {
      if (step.kind.type !== "declare_charge") return false;
      if (activationBar?.triggerOpenChargeRoll()) return true;
      const curSt = store.getState();
      const actorProf = store.findUnitProfile(step.actorId);
      if (!actorProf) return false;
      const res = applyMatchAction(
        curSt,
        {
          type: "declare_charge",
          side: actorProf.side,
          unitId: step.actorId,
          targetUnitId: step.kind.targetId,
          ...(step.kind.manualBonusDice
            ? { manualBonusDice: step.kind.manualBonusDice }
            : {}),
        },
        store.getRuleset()
      );
      if (!res.ok) {
        showToast(res.reason, "error");
        return false;
      }
      store.replaceMatchState(res.state);
      showToast(res.summary, "info");
      return true;
    },
    closeCombatPanel: () => {
      combatPanel?.close();
      xcomHoverCard.resetAndHide();
    },
    armLeftHandPath: (unitId, destination) =>
      activationBar?.armLeftHandPathForUnit(unitId, destination) ?? false,
    executeLeftHandPath: (unitId, destination) =>
      activationBar?.handleCanvasRedeployPick(unitId, destination) ?? false,
    confirmStagedMove: () => confirmStagedMoveWithAutoRetreat(),
    hasOpenStuntPrompt: () => assistToast.isOpen(),
    hasPendingUnresolvedStuntPrompt: () =>
      assistToast.hasPendingUnresolvedPrompt(),
    confirmStuntPrompt: () => assistToast.triggerPrimaryAction(),
    dismissStuntPrompt: () => assistToast.dismiss(),
    triggerActivePendingReaction: () =>
      combatPanel?.triggerPrimaryPendingReactionAction() ?? false,
    hasResolvedInterruptBanner: () =>
      combatPanel?.hasResolvedInterruptBanner() ?? false,
    dismissResolvedInterruptBanner: () =>
      combatPanel?.dismissResolvedInterruptBanner() ?? false,
    enableStep2Bloodbath: () =>
      combatPanel?.enableStep2BloodbathForTour() ?? false,
    hasStagedReinforcement: () => turnHud?.hasStagedReinforcement() ?? false,
    confirmStagedReinforcement: () =>
      turnHud?.confirmStagedReinforcement() ?? false,
    focusCamera: (worldPoint) => focusCameraOnWorldPoint(worldPoint),
    fitBoardToViewport: () => {
      lastTourFocusPoint = null;
      canvas.fitBoardToViewport(24);
    },
    hasActiveAnimations: () => canvas.hasActiveAnimations(),
    openInspectorTab: () => rightSidebar?.setActiveTab("inspector"),
    onBeforeStateReset: () => {
      flushTransientFxAndBotBeats({ clearToasts: true });
      canvasRef?.clearHoverState();
      leftTacticalDock?.clearLiveHover();
      xcomHoverCard.resetAndHide();
    },
    onStepStartActivationFx: (preActivationState, postActivationState) => {
      if (getFxDurationMultiplier() <= 0) return;
      const fxSpecs = translateMatchStateTransitionToFx({
        prev: preActivationState,
        next: postActivationState,
        ruleset: store.getRuleset(),
        combatFxTracker,
      });
      if (fxSpecs.length > 0) {
        canvasRef?.enqueueAnimations(fxSpecs);
      }
    },
    onSyncUrl: (benchId, stepOneBased) => {
      if (benchTourUpdateUrl) {
        syncBenchQueryParam(benchId, stepOneBased);
      }
    },
    onStateChanged: (snap) => {
      benchTourBar?.render(snap);
      showcaseAutoPlayer?.syncTourSnapshot(snap);
      syncDockMountsAndSightline();
      combatPanel?.syncHudLogClearance();
      gloriousDeedsOverlay.syncLayout();
      xcomHoverCard.syncLayout();
    },
  }, {
    explicitSeed: explicitUrlSeed,
  });

  showcaseAutoPlayer = new ShowcaseAutoPlayer({
    benchTourController,
    stageContainer: canvasStageEl,
    hasActiveAnimations: () => canvas.hasActiveAnimations(),
    onLayoutResize: () => {
      const lockFullBoard = Boolean(
        benchTourController?.getBench()?.lockFullBoardCamera
      );
      canvas.resize();
      if (lockFullBoard) {
        canvas.fitBoardToViewport(24);
      } else if (lastTourFocusPoint) {
        focusCameraOnWorldPoint(lastTourFocusPoint);
      } else {
        canvas.fitBoard();
      }
      window.requestAnimationFrame(() => {
        canvas.resize();
        if (lockFullBoard) {
          canvas.fitBoardToViewport(24);
        } else if (lastTourFocusPoint) {
          focusCameraOnWorldPoint(lastTourFocusPoint);
        }
      });
    },
    onPlayNow: () => {
      startInstantClashDemo();
    },
    onStatusChanged: (status) => {
      if (status.isPlaying || status.cleanHud) {
        clearAllScoutGhosts();
        xcomHoverCard.hide();
      }
      pieceInspector3D?.syncSuppression();
      canvas.requestRender();
      if (benchTourController) {
        benchTourBar?.render(benchTourController.getSnapshot());
      }
    },
  });

  benchTourBar = new BenchTourBar(canvasStageEl, store, benchTourController, {
    isAutoPlayActive: () => showcaseAutoPlayer?.isPlaying() ?? false,
    isCleanHudActive: () => showcaseAutoPlayer?.isCleanHud() ?? false,
    onToggleAutoPlay: () => {
      activationReplay.stopReplay();
      showcaseAutoPlayer?.togglePlay();
    },
    onToggleCleanHud: () => {
      showcaseAutoPlayer?.toggleCleanHud();
    },
    onManualUserNav: () => {
      activationReplay.stopReplay();
      showcaseAutoPlayer?.notifyUserInteraction();
    },
  });

  let welcomeOverlay: WelcomeOverlay | null = null;

  const loadProvingGroundBench = (
    benchId: string,
    opts?: {
      updateUrl?: boolean;
      isReset?: boolean;
      stepIndex?: number;
      preserveShowcaseMode?: boolean;
    }
  ): boolean => {
    const bench = getProvingGroundBench(benchId);
    if (!bench) {
      showToast(`Unknown Proving Ground bench "${benchId}".`, "error");
      return false;
    }

    if (!opts?.preserveShowcaseMode) {
      showcaseAutoPlayer?.pause();
    }
    flushTransientFxAndBotBeats({ clearToasts: true, clearReplayTapes: true });
    preGameSetupPanel?.closeStandalone({ silent: true });
    aiPreviewCache.clearLastBotAction();
    combatPanel?.close();
    combatPanel?.resetHudLogState();
    benchTourUpdateUrl = opts?.updateUrl !== false;
    activeBenchId = bench.id;
    topBar?.setActiveBenchId(bench.id);
    const stepIdx = Math.max(
      0,
      Math.min(
        Math.max(0, bench.tourSteps.length - 1),
        opts?.stepIndex ?? 0
      )
    );

    if (bench.tourSteps.length > 0 && benchTourController) {
      benchTourController.startBench(bench.id, {
        stepIndex: stepIdx,
        forceCleanReset: true,
      });
    } else {
      const builtState = bench.buildState();
      reseedBenchMatchStateForBrowser(builtState, {
        explicitSeed: explicitUrlSeed,
      });
      store.replaceMatchState(builtState);
      store.setRefereeOverride(false);
      if (opts?.updateUrl !== false) {
        syncBenchQueryParam(bench.id);
      }
    }

    const lockFullBoard = Boolean(bench.lockFullBoardCamera);
    if (lockFullBoard) {
      lastTourFocusPoint = null;
    }

    canvas.resize();
    if (lockFullBoard) {
      canvas.fitBoardToViewport(24);
    } else if (lastTourFocusPoint) {
      focusCameraOnWorldPoint(lastTourFocusPoint);
    } else {
      canvas.fitBoard();
    }
    window.requestAnimationFrame(() => {
      canvas.resize();
      if (lockFullBoard) {
        canvas.fitBoardToViewport(24);
      } else if (lastTourFocusPoint) {
        focusCameraOnWorldPoint(lastTourFocusPoint);
      } else {
        canvas.ensureTopHudClearance();
      }
      syncDockMountsAndSightline();
    });

    showToast(
      opts?.isReset
        ? `↺ Reset Proving Ground: ${bench.title} (Step ${stepIdx + 1}/${bench.tourSteps.length})`
        : `🧪 Loaded Proving Ground: ${bench.title} — Press Space to step through (${stepIdx + 1}/${bench.tourSteps.length})`,
      "success"
    );
    return true;
  };

  const launchTacticalShowcase = (opts?: {
    cleanHud?: boolean;
    autoPlay?: boolean;
    updateUrl?: boolean;
  }): boolean => {
    const loaded = loadProvingGroundBench("fx_showcase", {
      updateUrl: opts?.updateUrl ?? false,
      stepIndex: 0,
      preserveShowcaseMode: true,
    });
    if (!loaded) return false;
    const cleanHud = opts?.cleanHud ?? true;
    const autoPlay = opts?.autoPlay ?? true;
    if (autoPlay) {
      showcaseAutoPlayer?.start({ cleanHud });
    } else if (cleanHud) {
      showcaseAutoPlayer?.setCleanHud(true);
    }
    return true;
  };

  const startInstantClashDemo = (opts?: { seed?: number | null }): boolean => {
    showcaseAutoPlayer?.stop();
    flushTransientFxAndBotBeats({ clearToasts: true, clearReplayTapes: true });
    preGameSetupPanel?.closeStandalone({ silent: true });
    aiPreviewCache.clearLastBotAction();
    benchTourController?.clear();
    combatPanel?.close();
    combatPanel?.resetHudLogState();
    lastTourFocusPoint = null;
    activeBenchId = null;
    topBar?.setActiveBenchId(null);

    const res = launchInstantClashDemo(store, {
      seed: opts?.seed !== undefined ? opts.seed : explicitUrlSeed,
    });
    if (!res.ok) {
      showToast(
        `Instant Clash failed: ${res.reason ?? "Unable to initialize match."}`,
        "error"
      );
      return false;
    }

    leftTacticalDock?.syncModeFromStore();
    leftTacticalDock?.setManualTab("tactical");
    canvas.resize();
    canvas.fitBoard();
    window.requestAnimationFrame(() => {
      canvas.resize();
      canvas.ensureTopHudClearance();
      syncDockMountsAndSightline();
    });
    aiPreviewCache.getPreview(store);

    const turnNotice =
      res.firstSide === "north"
        ? "Sparring Bot (North) holds Turn 1 initiative — press Space to step!"
        : "Turn 1 Activation 1 — select a South model to act!";
    showToast(
      `⚡ Instant Clash live (${res.southRosterName} vs ${res.northRosterName} • Seed ${res.seed}) — ${turnNotice}`,
      "success"
    );
    return true;
  };

  welcomeOverlay = new WelcomeOverlay(canvasStageEl, store, {
    onLaunchInstantClash: () => {
      startInstantClashDemo();
    },
    onLaunchShowcase: () => {
      launchTacticalShowcase({ cleanHud: true, autoPlay: true, updateUrl: false });
    },
    onOpenWarbandImport: () => warbandModal.open(),
    onOpenMatchSetup: () => openPreGameSetup("scenario_match"),
    onLoadProvingGroundBench: (benchId) => {
      loadProvingGroundBench(benchId, {
        updateUrl: true,
        stepIndex: 0,
      });
    },
    onOpenQuickStartGuide: (tabIndex) => {
      openUnifiedHelp({ mode: "inspect", tabIndex: tabIndex ?? 0 });
    },
    onDismissToSandbox: () => {
      leftDrawerEl.classList.remove("collapsed");
      leftTacticalDock?.setManualTab("spawner");
      canvas.resize();
    },
  });

  topBar = new TopBar(topBarEl, store, {
    onFitBoard: () => canvas.fitBoard(),
    onToggleLeftDrawer: () => {
      leftTacticalDock?.handleTopBarToggle();
    },
    onToggleRightSidebar: () => {
      rightSidebarEl.classList.toggle("collapsed");
      canvas.resize();
      window.requestAnimationFrame(() => canvas.resize());
    },
    onRequestClearTable: () => openClearModal(),
    onOpenWarbandImport: () => warbandModal.open(),
    onOpenMatchSetup: () =>
      openPreGameSetup("scenario_match", {
        preserveExistingTerrainReview: true,
      }),
    onToggleQuickStartGuide: () => {
      toggleUnifiedHelp({ mode: "zones" });
    },
    onToggleContextualHelp: () => {
      toggleUnifiedHelp({ mode: "zones" });
    },
    onLoadProvingGroundBench: (benchId, opts) => {
      loadProvingGroundBench(benchId, {
        updateUrl: true,
        isReset: opts?.isReset,
        stepIndex: opts?.stepIndex,
      });
    },
    onToast: (msg, tone) => showToast(msg, tone),
  });

  spawnerDrawer = new SpawnerDrawer(leftTacticalDock.getSpawnerPaneEl(), store, {
    onOpenWarbandImport: (preferredSide) => warbandModal.open(preferredSide),
    onOpenStandaloneMap: () => openPreGameSetup("standalone_map"),
    onToast: (msg, tone) => showToast(msg, tone),
  });
  rightSidebar = new RightSidebar(rightSidebarEl, store, {
    onToast: (msg, tone) => showToast(msg, tone),
    onOpenPasteModal: () => openPasteModal(),
    onHoverPartnerUnit: (partnerId, anchorId) => {
      canvasRef?.setHighlightedPartnerUnitId(partnerId, anchorId);
    },
    onInspect3D: (target) => {
      showcaseAutoPlayer?.notifyUserInteraction();
      pieceInspector3D?.open(target);
    },
  });

  pieceInspector3D = new PieceInspectorModal(canvasStageEl, store, {
    getScoutGhosts: () => canvas.getScoutGhosts(),
    isSuppressed: () =>
      Boolean(
        showcaseAutoPlayer?.isPlaying() || showcaseAutoPlayer?.isCleanHud()
      ),
    onLayoutChanged: () => {
      syncToastContainerPlacement(toastContainerEl, canvasStageEl);
    },
    getActiveRays: () => {
      const rays: Inspector3DRaySpec[] = [];
      const seen = new Set<string>();
      const pushRay = (r: Inspector3DRaySpec): void => {
        const key = `${r.observerId}->${r.targetId}`;
        if (seen.has(key)) return;
        seen.add(key);
        rays.push(r);
      };

      // 1. Focused `👁 SCOUT` ghost outgoing preview & incoming exposure spokes
      if (canvas.hasScoutGhosts()) {
        const ghosts = canvas.getScoutGhosts();
        const focusedId = canvas.getFocusedScoutGhostUnitId();
        const hoveredTgtId = canvas.getHoveredScoutTargetUnitId();
        const bundle = evaluateMemoizedScoutBundle(
          ghosts,
          focusedId,
          hoveredTgtId
        );
        if (bundle) {
          if (
            bundle.overlay.outgoingLine &&
            !(
              bundle.overlay.outgoingLine.isIndirectNoLoS &&
              bundle.overlay.outgoingLine.losStatus === "BLOCKED"
            )
          ) {
            const out = bundle.overlay.outgoingLine;
            pushRay({
              id: `scout-out:${out.fromUnitId}:${out.toUnitId}`,
              observerId: out.fromUnitId,
              targetId: out.toUnitId,
              isIndirectNoLoS: Boolean(out.isIndirectNoLoS),
              statusOverride: out.statusTag,
              stateOverride: bundle.projectedState,
            });
          }
          for (const spoke of (bundle.overlay.tradeSpokes ?? []).slice(0, 3)) {
            if (!bundle.overlay.focusedUnitId) continue;
            const obsId =
              spoke.direction === "can_shoot_only"
                ? bundle.overlay.focusedUnitId
                : spoke.opponentUnitId;
            const tgtId =
              spoke.direction === "can_shoot_only"
                ? spoke.opponentUnitId
                : bundle.overlay.focusedUnitId;
            pushRay({
              id: `scout-trade:${obsId}:${tgtId}`,
              observerId: obsId,
              targetId: tgtId,
              isIndirectNoLoS: false,
              statusOverride: spoke.statusTag,
              stateOverride: bundle.projectedState,
            });
          }
        }
      }

      // 2. Active Combat Targeting hovered pair
      const cbt = store.getCombatTargeting();
      const liveHoverId = leftTacticalDock?.getLastHover().hoveredUnitId ?? null;
      if (cbt && liveHoverId && liveHoverId !== cbt.attackerId) {
        pushRay({
          id: `combat:${cbt.attackerId}:${liveHoverId}`,
          observerId: cbt.attackerId,
          targetId: liveHoverId,
        });
      }

      // 3. Explicit Left-Dock 2.5D LoS pair
      const losPair = store.getLoSPair();
      if (losPair && losPair.observerId !== losPair.targetId) {
        pushRay({
          id: `los:${losPair.observerId}:${losPair.targetId}`,
          observerId: losPair.observerId,
          targetId: losPair.targetId,
        });
      }

      return rays;
    },
  });

  // Sync initial zoom telemetry
  topBar.updateTelemetry({
    cursorWorld: null,
    inBounds: false,
    zoomPercent: canvas.getZoomPercent(),
  });

  // Clear Table confirmation modal handlers
  appRoot
    .querySelector<HTMLButtonElement>("#modal-close-clear")!
    .addEventListener("click", () => closeClearModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-cancel-clear")!
    .addEventListener("click", () => closeClearModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-confirm-clear")!
    .addEventListener("click", () => {
      showcaseAutoPlayer?.stop();
      assistToast.dismiss();
      flushTransientFxAndBotBeats({ clearReplayTapes: true });
      preGameSetupPanel?.closeStandalone({ silent: true });
      benchTourController?.clear();
      aiPreviewCache.clearLastBotAction();
      combatPanel?.close();
      combatPanel?.resetHudLogState();
      lastTourFocusPoint = null;
      welcomeOverlay?.dismissForSession();
      store.clearTable();
      store.selectEntity(null);
      activeBenchId = null;
      topBar?.setActiveBenchId(null);
      syncBenchQueryParam(null);
      closeClearModal();
      showToast("Cleared table to blank board (Ctrl+Z to undo).", "info");
    });

  clearModalEl.addEventListener("click", (e) => {
    if (e.target === clearModalEl) {
      closeClearModal();
    }
  });

  // Paste STATE modal handlers
  appRoot
    .querySelector<HTMLButtonElement>("#modal-close-paste")!
    .addEventListener("click", () => closePasteModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-cancel-paste")!
    .addEventListener("click", () => closePasteModal());

  appRoot
    .querySelector<HTMLButtonElement>("#modal-read-clipboard")!
    .addEventListener("click", async () => {
      try {
        const clipText = await navigator.clipboard.readText();
        pasteTextareaEl.value = clipText;
        pasteErrorEl.classList.add("hidden");
        pasteTextareaEl.focus();
      } catch {
        pasteErrorEl.textContent =
          "Browser blocked direct clipboard read — press Ctrl+V inside the text box.";
        pasteErrorEl.classList.remove("hidden");
        pasteTextareaEl.focus();
      }
    });

  appRoot
    .querySelector<HTMLButtonElement>("#modal-confirm-paste")!
    .addEventListener("click", () => {
      const res = store.importMatchStateJson(pasteTextareaEl.value);
      if (!res.ok) {
        pasteErrorEl.textContent = res.error;
        pasteErrorEl.classList.remove("hidden");
        showToast(`Invalid STATE JSON: ${res.error}`, "error");
        return;
      }
      pasteTextareaEl.value = "";
      closePasteModal();
      showToast("Applied STATE JSON (press Ctrl+Z to undo).", "success");
    });

  pasteModalEl.addEventListener("click", (e) => {
    if (e.target === pasteModalEl) {
      closePasteModal();
    }
  });

  // Global window .json / .tc-match.json file drag-and-drop
  let fileDragDepth = 0;
  const eventHasFiles = (e: DragEvent): boolean =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files"));

  window.addEventListener("dragenter", (e) => {
    if (!eventHasFiles(e)) return;
    e.preventDefault();
    fileDragDepth += 1;
    if (!warbandModal.isOpen()) {
      globalDropOverlayEl.classList.remove("hidden");
    }
  });

  window.addEventListener("dragover", (e) => {
    if (!eventHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    if (!warbandModal.isOpen()) {
      globalDropOverlayEl.classList.remove("hidden");
    }
  });

  window.addEventListener("dragleave", (e) => {
    if (!eventHasFiles(e)) return;
    e.preventDefault();
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0 || e.relatedTarget === null) {
      fileDragDepth = 0;
      globalDropOverlayEl.classList.add("hidden");
    }
  });

  window.addEventListener("drop", async (e) => {
    if (!eventHasFiles(e)) return;
    e.preventDefault();
    fileDragDepth = 0;
    globalDropOverlayEl.classList.add("hidden");

    const file = e.dataTransfer?.files?.[0];
    if (!file) return;

    try {
      const text = (await file.text()).replace(/^\uFEFF/, "");
      let isMatchState = file.name.toLowerCase().endsWith(".tc-match.json");
      if (!isMatchState) {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            (parsed.schemaVersion === 1 ||
              ("rosters" in parsed && "units" in parsed && "board" in parsed))
          ) {
            isMatchState = true;
          }
        } catch {
          // Non-JSON or malformed JSON falls through to warband modal error banner
        }
      }

      if (isMatchState) {
        if (warbandModal.isOpen()) {
          warbandModal.close();
        }
        const res = store.importMatchStateJson(text);
        if (!res.ok) {
          showToast(`Match import failed: ${res.error}`, "error");
          return;
        }
        showToast(
          `Loaded match save "${file.name}" (press Ctrl+Z to undo).`,
          "success"
        );
        return;
      }

      warbandModal.openWithJsonText(text, file.name);
    } catch {
      showToast(`Failed to read dropped file "${file.name}".`, "error");
    }
  });

  // Global keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    canvas.setShiftPressed(e.shiftKey);

    if (shouldHandleContextualHelpHotkey(e)) {
      e.preventDefault();
      if (typeof e.stopPropagation === "function") e.stopPropagation();
      toggleUnifiedHelp({ mode: "zones" });
      return;
    }

    if (contextualHelpOverlay?.isOpen()) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (typeof e.stopPropagation === "function") e.stopPropagation();
        closeUnifiedHelp();
        return;
      }
      if (shouldHandleQuickStartHotkey(e)) {
        e.preventDefault();
        closeUnifiedHelp();
        return;
      }
      return;
    }

    const clearOpen = !clearModalEl.classList.contains("hidden");
    const pasteOpen = !pasteModalEl.classList.contains("hidden");
    const warbandOpen = warbandModal.isOpen();
    const quickStartOpen = quickStartGuideModal.isOpen();
    if (clearOpen || pasteOpen || warbandOpen || quickStartOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (quickStartOpen) closeUnifiedHelp();
        if (warbandOpen) warbandModal.close();
        if (clearOpen) closeClearModal();
        if (pasteOpen) closePasteModal();
      } else if (quickStartOpen && shouldHandleQuickStartHotkey(e)) {
        e.preventDefault();
        closeUnifiedHelp();
      }
      return;
    }

    // Escape mid-drag cancels active drag cleanly with zero Undo entry; next dismisses popovers, Assist toast, and unpinned LoS
    if (e.key === "Escape") {
      if (showcaseAutoPlayer?.restoreMinimizedPill()) {
        e.preventDefault();
        return;
      }
      if (activationReplay.stopReplay()) {
        e.preventDefault();
        return;
      }
      if (topBar?.disarmClearConfirm() || topBar?.disarmMatchSetupConfirm()) {
        e.preventDefault();
        return;
      }
      if (turnHud?.disarmMatchSetupConfirm()) {
        e.preventDefault();
        return;
      }
      if (topBar?.closeTestBenchPopover()) {
        e.preventDefault();
        return;
      }
      if (topBar?.closeBugReportPopover()) {
        e.preventDefault();
        return;
      }
      if (canvas.cancelActiveDrag()) {
        e.preventDefault();
        return;
      }
      if (clearAllScoutGhosts()) {
        e.preventDefault();
        return;
      }
      if (store.getCanvasPickMode()?.kind === "redeploy_point") {
        e.preventDefault();
        store.clearCanvasPickMode();
        return;
      }
      if (getPendingRetreatFreeStrike(store.getState())) {
        e.preventDefault();
        combatPanel?.cancelPendingRetreatFreeStrike();
        return;
      }
      if (cancelStagedMoveWithAutoRetreatCleanup()) {
        e.preventDefault();
        return;
      }
      if (combatPanel?.close()) {
        e.preventDefault();
        xcomHoverCard.resetAndHide();
        return;
      }
      if (turnHud?.cancelStagedReinforcement()) {
        e.preventDefault();
        return;
      }
      if (store.getCanvasPickMode()) {
        e.preventDefault();
        store.clearCanvasPickMode();
        return;
      }
      if (pieceInspector3D?.close()) {
        e.preventDefault();
        return;
      }
      if (turnHud?.closePopovers()) {
        e.preventDefault();
        return;
      }
      if (activationBar?.closeSubPopover()) {
        e.preventDefault();
        return;
      }
      if (activationRibbon?.isMoraleOpen()) {
        e.preventDefault();
        activationRibbon.closeMoralePopover();
        return;
      }
      if (assistToast.isOpen()) {
        e.preventDefault();
        assistToast.dismiss();
        return;
      }
      if (!isEditableElement(e.target)) {
        if (store.dismissUnpinnedLoS()) {
          e.preventDefault();
          return;
        }
        if (store.getSelection()) {
          store.selectEntity(null);
        } else if (store.getLoSPair()) {
          store.clearLoSPair();
        }
      }
      return;
    }

    // Mid-unit-drag or parked staged ghost keyboard controls: Backspace pops waypoint, Alt toggles stacked target floor
    if (canvas.isDraggingUnit() || canvas.hasStagedMove()) {
      if (e.key === "Alt") {
        e.preventDefault();
        if (!e.repeat) {
          canvas.cycleActiveDragTargetFloor();
        }
        return;
      }
      if (e.key === "Backspace" && (canvas.isDraggingUnit() || !isEditableElement(e.target))) {
        if (canvas.popDragWaypoint()) {
          e.preventDefault();
          return;
        }
      }
      if (canvas.isDraggingUnit() && e.key === "Delete") {
        e.preventDefault();
        return;
      }
    }

    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    // Undo: Ctrl+Z
    if (ctrlOrMeta && !e.shiftKey && e.key.toLowerCase() === "z") {
      if (!isEditableElement(e.target) && !canvas.isDraggingUnit()) {
        e.preventDefault();
        assistToast.dismissIfResolved();
        flushTransientFxAndBotBeats();
        store.undo();
      }
      return;
    }

    // Redo: Ctrl+Y or Ctrl+Shift+Z
    if (
      (ctrlOrMeta && e.key.toLowerCase() === "y") ||
      (ctrlOrMeta && e.shiftKey && e.key.toLowerCase() === "z")
    ) {
      if (!isEditableElement(e.target) && !canvas.isDraggingUnit()) {
        e.preventDefault();
        assistToast.dismissIfResolved();
        flushTransientFxAndBotBeats();
        store.redo();
      }
      return;
    }

    if (isEditableElement(e.target)) {
      return;
    }

    if (e.key === "Enter" && !e.repeat && turnHud?.hasStagedReinforcement()) {
      e.preventDefault();
      turnHud.confirmStagedReinforcement();
      return;
    }

    // QWERTZ-safe Joint Activation Partner Switch hotkey (`B`): avoids Tab, Space, Q/E, F1, 1-9, Ctrl+Z
    if (
      !ctrlOrMeta &&
      !e.altKey &&
      !e.repeat &&
      e.key.toLowerCase() === "b" &&
      !canvas.isDraggingUnit()
    ) {
      const stNow = store.getState();
      const partnerId = stNow.activeActivation?.fireteamPartnerId ?? null;
      if (
        partnerId &&
        !stNow.pendingReaction &&
        !getActiveInterruptFrame(stNow) &&
        !getHumanDispatchLock().locked
      ) {
        e.preventDefault();
        assistToast.dismissIfResolved();
        canvas.setHighlightedPartnerUnitId(null);
        activationReplay.stopReplay();
        canvas.snapInFlightUnitMotions();
        if (stNow.matchConfig && stNow.scenarioState) {
          const res = applyMatchAction(
            stNow,
            {
              type: "switch_joint_active_unit",
              side: stNow.activeSide ?? "south",
              unitId: partnerId,
            },
            store.getRuleset()
          );
          if (res.ok) {
            store.replaceMatchState(res.state);
            store.clearCombatTargeting();
            store.selectEntity({ kind: "unit", id: partnerId }, { forceFocus: true });
            panToUnit(partnerId);
            showToast(res.summary, "info");
          }
        } else if (store.switchJointActiveUnit(partnerId)) {
          store.clearCombatTargeting();
          store.selectEntity({ kind: "unit", id: partnerId }, { forceFocus: true });
          panToUnit(partnerId);
        }
        return;
      }
    }

    if (e.code === "Space") {
      e.preventDefault();
      if (
        !topBar?.isBugReportOpen() &&
        !topBar?.isTestBenchOpen() &&
        !canvas.isDraggingUnit()
      ) {
        if (!e.repeat) {
          activationReplay.stopReplay();
          showcaseAutoPlayer?.notifyUserInteraction();
          // Snap any in-flight unit motion slide/lunge/arc immediately on Space progression
          canvas.snapInFlightUnitMotions();
          // Priority 1: Active staged reinforcement confirm, open Roll Charge popover,
          // pending AssistToast stunt prompt, or active multi-step CombatPanel reaction
          // ALWAYS advances 1 sub-step before advancing a Tour Step.
          if (turnHud?.hasStagedReinforcement()) {
            turnHud.confirmStagedReinforcement();
            return;
          }
          if (activationBar?.triggerOpenChargeRoll()) {
            return;
          }
          if (
            benchTourController?.shouldInterceptSpace() &&
            !activationBar?.hasOpenPopover()
          ) {
            benchTourController.handleSpace({ shiftKey: e.shiftKey });
            return;
          }
          if (assistToast.isOpen() && assistToast.hasPendingUnresolvedPrompt()) {
            assistToast.triggerPrimaryAction();
            return;
          }
          if (combatPanel?.triggerPrimaryPendingReactionAction()) {
            return;
          }
          if (aiPreviewCache.getPreview(store)) {
            confirmBotAction();
            return;
          }
          if (
            !store.getState().pendingReaction &&
            !assistToast.isOpen() &&
            !combatPanel?.isOpen() &&
            !activationBar?.hasOpenPopover() &&
            canvas.canConfirmStagedMove()
          ) {
            confirmStagedMoveWithAutoRetreat();
            return;
          }
        }
        return;
      }
      canvas.setSpacePressed(true);
      return;
    }

    const deckCycleDelta = resolveTargetDeckCycleKeyDelta(e);
    if (deckCycleDelta !== null && combatPanel?.cycleDeckCard(deckCycleDelta)) {
      e.preventDefault();
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "q") {
      e.preventDefault();
      canvas.rotateActiveOrHovered(e.shiftKey ? -45 : -15);
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "e") {
      e.preventDefault();
      canvas.rotateActiveOrHovered(e.shiftKey ? 45 : 15);
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key === "Tab") {
      e.preventDefault();
      store.toggleXRay();
      return;
    }

    if (shouldHandleQuickStartHotkey(e)) {
      e.preventDefault();
      openUnifiedHelp({ mode: "zones" });
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      const enabled = store.toggleShowMoveLoS();
      showToast(
        enabled
          ? "👁 Move LoS: ON (live 2.5D sightlines during movement)"
          : "👁 Move LoS: OFF",
        "info"
      );
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "v") {
      if (!e.repeat) {
        store.setXRayMomentary(true);
      }
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      const mode = store.cycleLabelMode();
      const modeLabel =
        mode === "clean"
          ? "Clean (Spotlight + Compact ⊕ OBJ)"
          : mode === "tactical"
          ? "Tactical (Board-Wide ⊕ OBJ & Z +X\")"
          : "Full (All Nameplates & Pills)";
      showToast(`🏷 Labels: ${modeLabel}`, "info");
      return;
    }

    if (!ctrlOrMeta && !e.altKey && e.key.toLowerCase() === "t") {
      e.preventDefault();
      const mode = store.cycleThreatMode();
      const modeLabel =
        mode === "selected"
          ? "Selected (Single-Model 2.5D LoS & Range)"
          : mode === "all"
          ? "All (Enemy 2.5D LoS Killzone + Overwatch)"
          : "Off";
      showToast(`🎯 Threat: ${modeLabel}`, "info");
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      if (store.deleteSelectedEntity()) {
        e.preventDefault();
      }
      return;
    }
  });

  window.addEventListener("keyup", (e) => {
    canvas.setShiftPressed(e.shiftKey);
    if (e.code === "Space") {
      canvas.setSpacePressed(false);
    }
    if (e.key.toLowerCase() === "v") {
      store.setXRayMomentary(false);
    }
  });

  window.addEventListener("blur", () => {
    canvas.setSpacePressed(false);
    canvas.setShiftPressed(false);
    store.setXRayMomentary(false);
  });

  // Optional `?showcase=1` or `?bench=<id>&step=<1-based>` auto-loader (runs strictly AFTER default blank boot)
  const initialSearchParams = new URLSearchParams(window.location.search);
  const initialBenchParam = initialSearchParams.get("bench");
  if (shouldAutoLaunchShowcaseFromUrl(window.location.search)) {
    launchTacticalShowcase({ cleanHud: true, autoPlay: true, updateUrl: false });
  } else if (initialBenchParam) {
    const matchedBench = getProvingGroundBench(initialBenchParam);
    if (matchedBench) {
      const rawStepParam = Number.parseInt(
        initialSearchParams.get("step") ?? "",
        10
      );
      const initialStepIndex =
        Number.isFinite(rawStepParam) && rawStepParam >= 1
          ? rawStepParam - 1
          : 0;
      loadProvingGroundBench(matchedBench.id, {
        updateUrl: false,
        stepIndex: initialStepIndex,
      });
    } else {
      showToast(
        `Unknown ?bench="${initialBenchParam}" — booted clean blank sandbox.`,
        "info"
      );
    }
  } else if (shouldAutoLaunchInstantClashFromUrl(window.location.search)) {
    startInstantClashDemo({ seed: explicitUrlSeed });
  } else if (store.getState().matchConfig) {
    // Re-sync canvas sizing after restoring an autosaved match into Tactical HUD mode
    canvas.resize();
    canvas.fitBoard();
    window.requestAnimationFrame(() => {
      canvas.resize();
      canvas.ensureTopHudClearance();
    });
  }
  void activeBenchId;

  return {
    store,
    leftTacticalDock,
    preGameSetupPanel: preGameSetupPanel!,
    combatPanel,
    canvas,
    topBar,
    turnHud,
    gloriousDeedsOverlay,
    activationRibbon,
    activationBar,
    benchTourBar,
    benchTourController,
    activationReplay,
    showcaseAutoPlayer: showcaseAutoPlayer!,
    spawnerDrawer,
    rightSidebar,
    xcomHoverCard,
    quickStartGuideModal,
    contextualHelpOverlay: contextualHelpOverlay!,
    welcomeOverlay,
    viewportBanner,
    aiPreviewCache,
    botBeatScheduler,
  };
}

if (typeof document !== "undefined" && document.querySelector("#app")) {
  bootstrap();
}
