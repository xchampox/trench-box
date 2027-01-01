import {
  distance2D,
  distanceToPolygonEdges,
  evaluateMovePath3D,
  type EvaluatedMovePath3D,
  formatBaseLabel,
  getCompoundGroupPieces,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  isUnitOnBattlefield,
  isUnitStowed,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  pointInBase,
  pointInPolygon,
  roundCoord,
} from "./geometry";
import { resolveSafeLedgeOrDisplacementLanding } from "./matchLoop";
import {
  canConfirmStagedMove,
  commitStagedMoveAction,
  createStagedMoveGhost,
  evaluateStagedMoveGhost,
  shouldUseStagedGhostMovement,
  syncStagedMoveWithActivation,
} from "./stagedMove";
import type {
  EngineStore,
} from "./state";
import type {
  ActiveDragAllowanceMode,
  EntitySelection,
  MatchState,
  MoveLoSOriginStage,
  MoveLoSSightlineResult,
  Point2D,
  Side,
  StagedMoveGhost,
  TerrainPiece,
  UnitProfile,
} from "./types";
import {
  type ViewportTelemetry,
  type CompletedUnitDragEvent,
  type BattlefieldCanvasCallbacks,
  type LiveCanvasDragGhost,
  type DragState,
  type ActiveUnitDragVisuals,
  BASE_PX_PER_INCH,
  MIN_PX_PER_INCH,
  MAX_PX_PER_INCH,
  VERTEX_HIT_RADIUS_PX,
  type CanvasRenderContext,
  formatSignedInches,
  formatTerrainDisplayName,
  formatTerrainTagsForDisplay,
  computeDeploymentZonePillWorldAnchor,
  selectRepresentativeFloorPillIds,
  type ScreenBadgeBox,
  sortStackedUnitHitsForPicking,
  escapeHtml,
  isTerrainEditModeActive,
  isDzReshapeAllowed,
  shouldShowDzReshapeTooltip,
  isPieceEffectivelyLocked,
  evaluateUnitDragPermission,
  type UnitDragPermissionResult,
  shouldSuppressActiveBotHumanOverlays,
  planTerrainAndObjectiveDrawOrder,
} from "./canvas/canvasTypes";
import {
  drawBoardAndGrid,
  drawDeploymentZone,
  drawTerrainPiece,
  drawCompoundTerrainGroupBadges,
  drawXRayWalkableDeckTint,
  drawXRayLedgeRimsAndLadderSurfaces,
  drawXRayTerrainPills,
  drawXRayHudBanner,
} from "./canvas/drawTerrain";
import {
  renderSortedUnitTokens,
  drawDynamicAuras,
  drawHighlightedPartnerLocator,
  drawMeleeRingsUnderlay,
  drawMeleeEngagementTethers,
  drawUnderDeckUnitCues,
  drawMovementAndThreatContours,
  drawCoverHugFeedback,
} from "./canvas/drawUnits";
import {
  resolveFrameObjectiveMedallions,
  drawDeploymentZonePills,
  drawNormalTerrainMicroBadges,
  drawObjectiveFloorReticle,
  drawScenarioMarker,
  drawScenarioTerrainBadges,
  drawScenarioBoardMarkers,
  drawLoSOverlay,
  drawMoveLoSSightlines,
  drawUnitDragUnderlay,
  drawActiveDragTacticalCues,
  drawUnitDragDistanceBadge,
  drawPolygonVertexHandles,
  drawRedeployOverlay,
  drawCombatTargetingOverlay,
  drawBotPreviewOverlay,
  drawScenarioOverlayUnderlay,
  drawScenarioOverlayTop,
  ThreatOffscreenWashCache,
  drawThreatVisibilityUnderlay,
  drawThreatSightlinesOverlay,
  drawDynamicFirstMovementRing,
  drawScoutGhostsOverlay,
} from "./canvas/drawOverlays";
import {
  hitTestProjectedOpposingUnit,
  hitTestScoutGhosts,
  snapScoutGhostPose,
  type ScoutGhostPose,
} from "./canvas/scoutGhosts";
import {
  CanvasAnimationController,
  type ActiveCanvasAnimation,
  type CanvasAnimationSpec,
  type Point3D,
  type VisualUnitPose,
} from "./canvas/canvasAnimations";
import {
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
} from "./canvas/drawAnimations";
import { MovementContourCache } from "./movementContour";

/** Screen-space drag travel above this threshold (in CSS px) is treated as a camera pan/drag and suppresses pick-mode click dispatch. */
export const CANVAS_PAN_DRAG_SUPPRESS_THRESHOLD_PX = 6;

export function shouldSuppressCanvasPickAfterDrag(movedPx: number): boolean {
  return Number.isFinite(movedPx) && movedPx > CANVAS_PAN_DRAG_SUPPRESS_THRESHOLD_PX;
}

export class BattlefieldCanvas {
  private container: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tooltipEl: HTMLDivElement;
  private store: EngineStore;
  private callbacks: BattlefieldCanvasCallbacks;

  private cssWidth = 800;
  private cssHeight = 600;
  private dpr = 1;

  // Viewport transform:
  // sx = offsetX + wx * pxPerInch
  // sy = offsetY + (board.height - wy) * pxPerInch
  private pxPerInch = BASE_PX_PER_INCH;
  private offsetX = 60;
  private offsetY = 60;
  private lastBoardKey = "";

  // Interaction state
  private dragState: DragState | null = null;
  private hovered: EntitySelection = null;
  private hoveredVertex: {
    entityKind: "terrain" | "dz";
    entityId: string;
    vertexIndex: number;
  } | null = null;
  private lastCursorScreen: Point2D | null = null;
  private lastCursorWorld: Point2D | null = null;
  private isSpacePressed = false;
  private isShiftPressed = false;
  private isSyncingUnitDrag = false;
  private isSyncingStagedMove = false;
  private isFinishingDrag = false;
  private xrayCycledElevatedUnitId: string | null = null;
  private lastResolvedDzPillScreens = new Map<string, Point2D>();
  private lastWaypointTimestamp = 0;
  private rafPending = false;
  private resizeObserver: ResizeObserver;

  // 60fps Memoization Caches (recomputed strictly when ghost pose/waypoints or stateRevision changes)
  private cachedDragEvalKey = "";
  private cachedDragEval: EvaluatedMovePath3D | null = null;
  private cachedMoveLoSKey = "";
  private cachedMoveLoS: MoveLoSSightlineResult | null = null;
  private threatWashCache = new ThreatOffscreenWashCache();
  private movementContourCache = new MovementContourCache();
  private animController: CanvasAnimationController;
  private replayDisplayState: MatchState | null = null;
  private replayStateVersion = 0;

  // Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`) — zero MatchState fields, zero Undo mutations
  private scoutGhosts = new Map<string, ScoutGhostPose>();
  private scoutNextOrderIndex = 1;
  private focusedScoutGhostUnitId: string | null = null;
  private hoveredScoutTargetUnitId: string | null = null;

  // Transient UI-hover Partner Locator (`🔗 FT#` / Joint Partner) — zero MatchState fields
  private highlightedPartnerUnitId: string | null = null;
  private highlightedPartnerAnchorUnitId: string | null = null;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacksOrTelemetry?:
      | BattlefieldCanvasCallbacks
      | ((telemetry: ViewportTelemetry) => void)
  ) {
    this.container = container;
    this.store = store;
    this.callbacks =
      typeof callbacksOrTelemetry === "function"
        ? { onTelemetry: callbacksOrTelemetry }
        : callbacksOrTelemetry ?? {};

    this.canvas = document.createElement("canvas");
    this.canvas.className = "battlefield-canvas";
    this.container.appendChild(this.canvas);

    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }
    this.ctx = ctx;

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "canvas-tooltip hidden";
    this.container.appendChild(this.tooltipEl);

    const board = this.store.getState().board;
    this.lastBoardKey = `${board.width}x${board.height}`;

    this.animController = new CanvasAnimationController({
      onFrameRender: () => this.requestRender(),
    });

    this.resizeObserver = new ResizeObserver(() => {
      const wasInitial = this.cssWidth === 800 && this.cssHeight === 600;
      this.syncCanvasSize();
      if (wasInitial) {
        this.fitBoard();
      } else {
        this.requestRender();
      }
    });
    this.resizeObserver.observe(this.container);

    this.bindEvents();
    this.syncCanvasSize();
    this.fitBoard();

    this.store.subscribe(() => {
      const changeKind = this.store.getLastChangeKind();
      if (
        changeKind === "clear" ||
        changeKind === "init" ||
        changeKind === "import"
      ) {
        this.highlightedPartnerUnitId = null;
        this.highlightedPartnerAnchorUnitId = null;
      } else if (this.highlightedPartnerUnitId) {
        const curU = this.store.getState().units[this.highlightedPartnerUnitId];
        if (!isUnitOnBattlefield(curU, this.store.getRuleset().statusFlags)) {
          this.highlightedPartnerUnitId = null;
          this.highlightedPartnerAnchorUnitId = null;
        }
      }
      if (
        this.dragState?.kind === "unit" &&
        !this.dragState.isStagedDrag &&
        !this.isSyncingUnitDrag
      ) {
        this.syncDraggedUnitPosition();
      } else if (
        this.dragState?.kind !== "unit" &&
        !this.isSyncingStagedMove
      ) {
        this.syncParkedStagedMoveFromStore();
      }
      const b = this.store.getState().board;
      const key = `${b.width}x${b.height}`;
      if (key !== this.lastBoardKey) {
        this.lastBoardKey = key;
        this.fitBoard();
      } else {
        this.requestRender();
      }
    });
  }

  /* ==========================================================================
   * Coordinate Transforms (Y-Flipped: y=0 South at BOTTOM, y=H North at TOP)
   * ======================================================================== */

  worldToScreen(wx: number, wy: number): Point2D {
    const boardHeight = (this.replayDisplayState ?? this.store.getState()).board.height;
    return {
      x: this.offsetX + wx * this.pxPerInch,
      y: this.offsetY + (boardHeight - wy) * this.pxPerInch,
    };
  }

  screenToWorld(sx: number, sy: number): Point2D {
    const boardHeight = (this.replayDisplayState ?? this.store.getState()).board.height;
    return {
      x: (sx - this.offsetX) / this.pxPerInch,
      y: boardHeight - (sy - this.offsetY) / this.pxPerInch,
    };
  }

  fitBoard(): void {
    this.fitBoardToViewport();
  }

  /**
   * Fits the entire tabletop board cleanly inside the visible canvas stage.
   * When `paddingPx` is provided, applies uniform viewport breathing padding (e.g. stationary
   * full-board framing); otherwise respects top HUD inset clearance.
   */
  fitBoardToViewport(paddingPx?: number): void {
    const { width, height } = this.store.getState().board;
    const hasExplicitPad =
      typeof paddingPx === "number" && Number.isFinite(paddingPx);
    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    const padX = hasExplicitPad ? Math.max(8, paddingPx!) : 56;
    const padTop = hasExplicitPad
      ? Math.max(8, paddingPx!, Math.ceil(topHudInset) + 12)
      : Math.max(68, Math.ceil(topHudInset) + 26);
    const padBottom = hasExplicitPad ? Math.max(8, paddingPx!) : 56;
    const availW = Math.max(120, this.cssWidth - padX * 2);
    const availH = Math.max(120, this.cssHeight - padTop - padBottom);

    this.pxPerInch = Math.max(
      MIN_PX_PER_INCH,
      Math.min(MAX_PX_PER_INCH, Math.min(availW / width, availH / height))
    );

    const boardPxW = width * this.pxPerInch;
    const boardPxH = height * this.pxPerInch;
    this.offsetX = (this.cssWidth - boardPxW) / 2;
    this.offsetY = padTop + (availH - boardPxH) / 2;

    this.emitTelemetry();
    this.requestRender();
  }

  /**
   * Ensures an expanded `TurnHud` phase drawer (Deployment Bench, Morale, etc.) does not
   * cover the North board edge (`y = H` / North DZ) at board-overview zoom levels.
   */
  ensureTopHudClearance(): void {
    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    if (topHudInset <= 0 || this.cssHeight <= 160) return;
    const { width, height } = this.store.getState().board;
    const minTopY = Math.ceil(topHudInset) + 20;
    if (this.offsetY >= minTopY) return;

    const boardPxH = height * this.pxPerInch;
    const availH = this.cssHeight - minTopY - 40;
    if (boardPxH <= Math.max(120, availH)) {
      this.offsetY = minTopY + Math.max(0, (availH - boardPxH) * 0.5);
      this.emitTelemetry();
      this.requestRender();
    } else if (width * this.pxPerInch <= this.cssWidth - 60) {
      // Board is near full-table fit zoom, so re-fit cleanly below the open drawer
      this.fitBoard();
    }
  }

  panToWorld(wx: number, wy: number): void {
    const boardHeight = (this.replayDisplayState ?? this.store.getState()).board.height;
    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    const centerScreenY = ( Math.min(this.cssHeight * 0.45, topHudInset) + this.cssHeight ) * 0.5;
    this.offsetX = this.cssWidth * 0.5 - wx * this.pxPerInch;
    this.offsetY = centerScreenY - (boardHeight - wy) * this.pxPerInch;
    this.emitTelemetry();
    this.requestRender();
  }

  /**
   * Deterministically frames a world coordinate at least at `minZoomPercent` (default `105%`),
   * without relying on synthetic `WheelEvent` loops.
   */
  focusWorldPoint(worldPoint: Point2D, minZoomPercent = 105): void {
    const targetPxPerInch = Math.max(
      MIN_PX_PER_INCH,
      Math.min(MAX_PX_PER_INCH, BASE_PX_PER_INCH * (minZoomPercent / 100))
    );
    if (this.pxPerInch < targetPxPerInch) {
      this.pxPerInch = targetPxPerInch;
    }
    this.panToWorld(worldPoint.x, worldPoint.y);
  }

  /**
   * Consent-based camera framing: smoothly pans & fits a world-space action bounding box
   * into the visible viewport whenever any corner falls outside the central viewport band.
   */
  focusWorldBounds(
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
    options?: {
      paddingPx?: number;
      minZoomPercent?: number;
      maxZoomPercent?: number;
      onlyIfOutsideViewportRatio?: number;
    }
  ): void {
    const minX = Math.min(bounds.minX, bounds.maxX);
    const maxX = Math.max(bounds.minX, bounds.maxX);
    const minY = Math.min(bounds.minY, bounds.maxY);
    const maxY = Math.max(bounds.minY, bounds.maxY);
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxY)
    ) {
      return;
    }

    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    const ratio = options?.onlyIfOutsideViewportRatio;
    if (ratio !== undefined && ratio > 0 && ratio <= 1) {
      const marginX = ((1 - ratio) * 0.5) * this.cssWidth;
      const effTop = Math.min(this.cssHeight * 0.4, topHudInset);
      const availH = Math.max(40, this.cssHeight - effTop);
      const marginY = ((1 - ratio) * 0.5) * availH;
      const topLeft = this.worldToScreen(minX, maxY);
      const bottomRight = this.worldToScreen(maxX, minY);
      const fitsInsideCentral =
        topLeft.x >= marginX &&
        bottomRight.x <= this.cssWidth - marginX &&
        topLeft.y >= effTop + marginY &&
        bottomRight.y <= this.cssHeight - marginY;
      if (fitsInsideCentral) {
        return;
      }
    }

    const paddingPx = Math.max(16, options?.paddingPx ?? 64);
    const minZoomPx = Math.max(
      MIN_PX_PER_INCH,
      BASE_PX_PER_INCH * ((options?.minZoomPercent ?? 85) / 100)
    );
    const maxZoomPx = Math.min(
      MAX_PX_PER_INCH,
      BASE_PX_PER_INCH * ((options?.maxZoomPercent ?? 135) / 100)
    );
    const availW = Math.max(120, this.cssWidth - paddingPx * 2);
    const padTop = Math.max(paddingPx, Math.ceil(topHudInset) + 20);
    const availH = Math.max(120, this.cssHeight - padTop - paddingPx);
    const spanW = Math.max(3.5, maxX - minX);
    const spanH = Math.max(3.5, maxY - minY);
    const idealScale = Math.min(availW / spanW, availH / spanH);

    this.pxPerInch = Math.max(
      minZoomPx,
      Math.min(maxZoomPx, idealScale)
    );
    this.panToWorld((minX + maxX) * 0.5, (minY + maxY) * 0.5);
  }

  /**
   * Transient read-only display state override (used by `ActivationReplayController`).
   * Renders the supplied snapshot without mutating `EngineStore` or Undo history.
   */
  setReplayDisplayState(state: MatchState | null): void {
    this.replayDisplayState = state;
    this.replayStateVersion += 1;
    if (state !== null) {
      this.hovered = null;
      this.hoveredVertex = null;
      this.highlightedPartnerUnitId = null;
      this.highlightedPartnerAnchorUnitId = null;
      this.hideTooltip();
    }
    this.updateCursorStyle();
    this.requestRender();
  }

  isReplayDisplayActive(): boolean {
    return this.replayDisplayState !== null;
  }

  /* ==========================================================================
   * Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`, Zero MatchState)
   * ======================================================================== */

  getScoutGhosts(): ReadonlyMap<string, ScoutGhostPose> {
    return this.scoutGhosts;
  }

  getFocusedScoutGhostUnitId(): string | null {
    return this.focusedScoutGhostUnitId;
  }

  getHoveredScoutTargetUnitId(): string | null {
    return this.hoveredScoutTargetUnitId;
  }

  hasScoutGhosts(): boolean {
    return this.scoutGhosts.size > 0;
  }

  private notifyScoutGhostsChanged(): void {
    this.callbacks.onScoutGhostsChanged?.({
      ghosts: this.scoutGhosts,
      focusedUnitId: this.focusedScoutGhostUnitId,
      hoveredTargetUnitId: this.hoveredScoutTargetUnitId,
      cursorScreen: this.lastCursorScreen,
    });
  }

  upsertScoutGhost(
    unitId: string,
    rawWorldPos: Point2D,
    desiredRot?: number
  ): ScoutGhostPose | null {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const existing = this.scoutGhosts.get(unitId);
    const orderIndex = existing ? existing.orderIndex : this.scoutNextOrderIndex;
    const snapped = snapScoutGhostPose({
      state,
      ruleset,
      scoutGhosts: this.scoutGhosts,
      unitId,
      desiredPos: rawWorldPos,
      desiredRot: desiredRot ?? existing?.rot,
      orderIndex,
    });
    if (!snapped) return null;
    if (!existing) {
      this.scoutNextOrderIndex += 1;
    }
    this.scoutGhosts.set(unitId, snapped);
    this.focusedScoutGhostUnitId = unitId;
    this.hoveredScoutTargetUnitId = null;
    this.notifyScoutGhostsChanged();
    this.updateCursorStyle();
    this.requestRender();
    return snapped;
  }

  focusScoutGhost(unitId: string): boolean {
    if (!this.scoutGhosts.has(unitId)) return false;
    this.focusedScoutGhostUnitId = unitId;
    this.hoveredScoutTargetUnitId = null;
    this.store.selectEntity({ kind: "unit", id: unitId }, { forceFocus: true });
    this.notifyScoutGhostsChanged();
    this.requestRender();
    return true;
  }

  removeScoutGhost(unitId: string): boolean {
    if (!this.scoutGhosts.delete(unitId)) return false;
    if (this.scoutGhosts.size === 0) {
      this.scoutNextOrderIndex = 1;
      this.focusedScoutGhostUnitId = null;
      this.hoveredScoutTargetUnitId = null;
    } else if (this.focusedScoutGhostUnitId === unitId) {
      let latest: ScoutGhostPose | null = null;
      for (const g of this.scoutGhosts.values()) {
        if (!latest || g.orderIndex > latest.orderIndex) {
          latest = g;
        }
      }
      this.focusedScoutGhostUnitId = latest?.unitId ?? null;
      this.hoveredScoutTargetUnitId = null;
    }
    this.notifyScoutGhostsChanged();
    this.updateCursorStyle();
    this.requestRender();
    return true;
  }

  clearScoutGhosts(): boolean {
    if (
      this.scoutGhosts.size === 0 &&
      this.focusedScoutGhostUnitId === null &&
      this.hoveredScoutTargetUnitId === null
    ) {
      return false;
    }
    this.scoutGhosts.clear();
    this.scoutNextOrderIndex = 1;
    this.focusedScoutGhostUnitId = null;
    this.hoveredScoutTargetUnitId = null;
    if (this.dragState?.kind === "scout_ghost_drag") {
      const pid = this.dragState.pointerId;
      this.dragState = null;
      if (this.canvas.hasPointerCapture(pid)) {
        this.canvas.releasePointerCapture(pid);
      }
    }
    this.notifyScoutGhostsChanged();
    this.updateCursorStyle();
    this.requestRender();
    return true;
  }

  /**
   * Sets or clears the transient UI-hover partner unit locator highlight (`0` MatchState mutations).
   */
  setHighlightedPartnerUnitId(
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ): void {
    const nextPartner =
      typeof partnerUnitId === "string" && partnerUnitId.trim().length > 0
        ? partnerUnitId
        : null;
    const nextAnchor =
      nextPartner &&
      typeof anchorUnitId === "string" &&
      anchorUnitId.trim().length > 0 &&
      anchorUnitId !== nextPartner
        ? anchorUnitId
        : null;
    if (
      this.highlightedPartnerUnitId === nextPartner &&
      this.highlightedPartnerAnchorUnitId === nextAnchor
    ) {
      return;
    }
    this.highlightedPartnerUnitId = nextPartner;
    this.highlightedPartnerAnchorUnitId = nextAnchor;
    this.requestRender();
  }

  getHighlightedPartnerUnitId(): string | null {
    return this.highlightedPartnerUnitId;
  }

  getHighlightedPartnerAnchorUnitId(): string | null {
    return this.highlightedPartnerAnchorUnitId;
  }

  /**
   * Clears transient pointer hover, partner locator, and tooltip state (e.g. on tour station jumps).
   */
  clearHoverState(): void {
    this.hovered = null;
    this.hoveredVertex = null;
    this.highlightedPartnerUnitId = null;
    this.highlightedPartnerAnchorUnitId = null;
    this.hideTooltip();
    this.updateCursorStyle();
    this.requestRender();
  }

  /**
   * Alias clearing transient live hover & partner locator highlights.
   */
  clearLiveHover(): void {
    this.clearHoverState();
  }

  getZoomPercent(): number {
    return Math.round((this.pxPerInch / BASE_PX_PER_INCH) * 100);
  }

  getPxPerInch(): number {
    return this.pxPerInch;
  }

  /* ==========================================================================
   * Transient Canvas Animation Controls (Zero MatchState Fields, Demand-Only rAF)
   * ======================================================================== */

  setAnimationDurationMultiplierGetter(fn: () => number): void {
    this.animController.setDurationMultiplierGetter(fn);
  }

  enqueueAnimations(
    specs: readonly CanvasAnimationSpec[],
    nowMs?: number
  ): number {
    return this.animController.enqueueAnimations(specs, nowMs);
  }

  snapInFlightUnitMotions(): number {
    return this.animController.snapInFlightUnitMotions();
  }

  clearAllAnimations(): void {
    this.animController.clearAllAnimations();
  }

  stepAnimationsAt(nowMs: number): number {
    const remaining = this.animController.stepAnimationsAt(nowMs);
    this.requestRender();
    return remaining;
  }

  getActiveAnimationsSnapshot(nowMs?: number): readonly ActiveCanvasAnimation[] {
    return this.animController.getActiveAnimationsSnapshot(nowMs);
  }

  hasActiveAnimations(nowMs?: number): boolean {
    return this.animController.hasActiveAnimations(nowMs);
  }

  isAnimationLoopActive(): boolean {
    return this.animController.isRafActive();
  }

  getVisualUnitPose(
    unitId: string,
    logicalPose?: Point3D,
    nowMs?: number
  ): VisualUnitPose {
    const fallback = logicalPose ?? (() => {
      const u = (this.replayDisplayState ?? this.store.getState()).units[unitId];
      return u ? { x: u.x, y: u.y, z: u.z } : { x: 0, y: 0, z: 0 };
    })();
    return this.animController.getVisualUnitPose(unitId, fallback, nowMs);
  }

  private getGameplayDispatchLock(): { locked: boolean; reason: string | null } {
    const res = this.callbacks.isGameplayDispatchLocked?.();
    if (!res) return { locked: false, reason: null };
    if (typeof res === "boolean") {
      return {
        locked: res,
        reason: res
          ? "Gameplay actions are locked while Sparring Bot is acting."
          : null,
      };
    }
    return {
      locked: Boolean(res.locked),
      reason: res.reason ?? null,
    };
  }

  private getUnitDragPermission(unitId: string): UnitDragPermissionResult {
    const dispatchLock = this.getGameplayDispatchLock();
    if (dispatchLock.locked) {
      return {
        allowed: false,
        reason:
          dispatchLock.reason ??
          "Gameplay actions are locked while Sparring Bot is acting.",
      };
    }
    return evaluateUnitDragPermission({
      unitId,
      state: this.store.getState(),
      refereeOverride: this.store.getRefereeOverride(),
      forcedMoveActive: this.store.getForcedMoveConfig().active,
      moveCapMode: this.store.getMoveCapMode(),
    });
  }

  private canDragUnit(unitId: string): boolean {
    return this.getUnitDragPermission(unitId).allowed;
  }

  private syncParkedStagedMoveFromStore(): void {
    const staged = this.store.getStagedMove();
    if (!staged) return;
    const synced = syncStagedMoveWithActivation({
      store: this.store,
      staged,
      overlaySpec: this.callbacks.getUnitOverlaySpec?.(staged.unitId) ?? null,
    });
    if (!synced) {
      this.isSyncingStagedMove = true;
      try {
        this.store.clearStagedMove();
      } finally {
        this.isSyncingStagedMove = false;
      }
      return;
    }
    const changed =
      synced.dragMode !== staged.dragMode ||
      synced.modeLabel !== staged.modeLabel ||
      Math.abs(synced.maxMoveInches - staged.maxMoveInches) > 1e-4 ||
      synced.combinedMoveDashInches !== staged.combinedMoveDashInches ||
      Boolean(synced.awaitingDashUnlock) !== Boolean(staged.awaitingDashUnlock) ||
      synced.usedAtStageStart !== staged.usedAtStageStart ||
      synced.enforceEnemyEngagementBuffer !== staged.enforceEnemyEngagementBuffer ||
      synced.requireEndDisengaged !== staged.requireEndDisengaged;
    if (changed) {
      this.isSyncingStagedMove = true;
      try {
        this.store.setStagedMove(synced);
      } finally {
        this.isSyncingStagedMove = false;
      }
    }
  }

  hasStagedMove(): boolean {
    return this.store.getStagedMove() !== null;
  }

  canConfirmStagedMove(): boolean {
    return canConfirmStagedMove(this.store);
  }

  confirmStagedMove(eval3DOverride?: EvaluatedMovePath3D | null): boolean {
    if (this.getGameplayDispatchLock().locked) return false;
    this.animController.snapInFlightUnitMotions();
    const res = commitStagedMoveAction({
      store: this.store,
      eval3DOverride,
      getOverlaySpec: this.callbacks.getUnitOverlaySpec,
      onBeforeCommit: this.callbacks.onStagedMoveCommitted,
    });
    this.updateCursorStyle();
    this.updateTooltip();
    this.requestRender();
    if (res.completedUnitDrag) {
      this.callbacks.onCompleteUnitDrag?.(res.completedUnitDrag);
    }
    return res.committed;
  }

  cancelStagedMove(): boolean {
    const cleared = this.store.clearStagedMove();
    if (cleared) {
      this.updateCursorStyle();
      this.updateTooltip();
      this.requestRender();
    }
    return cleared;
  }

  /**
   * Rotates the currently selected entity (or hovered entity if nothing is selected)
   * by `deltaDeg` clockwise. During staged ghost dragging/parking, rotates the ghost
   * without mutating committed MatchState until confirmed.
   */
  rotateActiveOrHovered(deltaDeg: number): boolean {
    if (this.getGameplayDispatchLock().locked) return false;
    if (this.dragState?.kind === "unit" && this.dragState.isStagedDrag) {
      this.dragState.desiredRot = roundCoord(
        normalizeDegrees(this.dragState.desiredRot + deltaDeg)
      );
      this.requestRender();
      return true;
    }

    const parked = this.store.getStagedMove();
    const curSel = this.store.getSelection();
    if (
      parked &&
      (!curSel || (curSel.kind === "unit" && curSel.id === parked.unitId))
    ) {
      this.store.setStagedMove({
        ...parked,
        desiredRot: roundCoord(normalizeDegrees(parked.desiredRot + deltaDeg)),
      });
      this.requestRender();
      return true;
    }

    const midGesture =
      this.dragState !== null && this.dragState.kind !== "pan";
    const target: EntitySelection =
      this.dragState?.kind === "unit"
        ? { kind: "unit", id: this.dragState.unitId }
        : this.store.getSelection() ?? this.hovered;
    if (!target) return false;

    if (target.kind === "unit") {
      if (!midGesture && !this.canDragUnit(target.id)) {
        return false;
      }
      this.store.rotateUnit(target.id, deltaDeg, { commit: !midGesture });
      this.updateTooltip();
      return true;
    }
    if (target.kind === "terrain") {
      const piece = this.store
        .getState()
        .terrain.find((t) => t.id === target.id);
      if (piece && !piece.locked) {
        this.store.rotateTerrain(target.id, deltaDeg, { commit: !midGesture });
        this.updateTooltip();
        return true;
      }
    }
    return false;
  }

  setSpacePressed(pressed: boolean): void {
    if (this.isSpacePressed === pressed) return;
    this.isSpacePressed = pressed;
    this.updateCursorStyle();
  }

  setShiftPressed(pressed: boolean): void {
    if (this.isShiftPressed === pressed) return;
    this.isShiftPressed = pressed;
    if (this.dragState?.kind === "unit") {
      if (!this.dragState.isStagedDrag) {
        this.syncDraggedUnitPosition();
      }
      this.requestRender();
    }
  }

  isDraggingUnit(): boolean {
    return this.dragState?.kind === "unit";
  }

  popDragWaypoint(): boolean {
    if (this.dragState?.kind === "unit") {
      if (this.dragState.waypoints.length === 0) return false;
      this.dragState.waypoints.pop();
      if (!this.dragState.isStagedDrag) {
        this.syncDraggedUnitPosition();
      }
      this.requestRender();
      return true;
    }
    const parked = this.store.getStagedMove();
    if (parked && parked.waypoints.length > 0) {
      this.store.setStagedMove({
        ...parked,
        waypoints: parked.waypoints.slice(0, -1),
      });
      this.requestRender();
      return true;
    }
    return false;
  }

  cancelActiveDrag(): boolean {
    if (!this.dragState) return false;
    const { pointerId, kind } = this.dragState;
    const wasStagedUnit =
      this.dragState.kind === "unit" && this.dragState.isStagedDrag;
    this.dragState = null;
    if (this.canvas.hasPointerCapture(pointerId)) {
      this.canvas.releasePointerCapture(pointerId);
    }
    if (kind !== "pan" && kind !== "blocked_unit" && kind !== "scout_ghost_drag" && !wasStagedUnit) {
      this.store.cancelGesture();
    }
    this.callbacks.onCanvasHoverUpdate?.({
      screenPos: this.lastCursorScreen,
      worldPos: this.lastCursorWorld,
      hoveredUnitId: this.hovered?.kind === "unit" ? this.hovered.id : null,
      activeDragGhost: null,
    });
    this.updateCursorStyle();
    this.updateTooltip();
    this.requestRender();
    return true;
  }

  /* ==========================================================================
   * Sizing & Event Wiring
   * ======================================================================== */

  /**
   * Synchronizes canvas backing resolution & viewport bounds with `#canvas-stage`
   * (e.g., immediately after left/right sidebar toggles or width transitions).
   */
  resize(): void {
    this.syncCanvasSize();
    this.requestRender();
  }

  private syncCanvasSize(): void {
    const rect = this.container.getBoundingClientRect();
    this.cssWidth = Math.max(1, Math.floor(rect.width));
    this.cssHeight = Math.max(1, Math.floor(rect.height));
    this.dpr = window.devicePixelRatio || 1;

    this.canvas.width = Math.floor(this.cssWidth * this.dpr);
    this.canvas.height = Math.floor(this.cssHeight * this.dpr);
    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
  }

  private bindEvents(): void {
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.callbacks.onUserCanvasInteraction?.();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;

        const worldBefore = this.screenToWorld(sx, sy);
        const zoomFactor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextScale = Math.max(
          MIN_PX_PER_INCH,
          Math.min(MAX_PX_PER_INCH, this.pxPerInch * zoomFactor)
        );

        const boardHeight = (this.replayDisplayState ?? this.store.getState()).board.height;
        this.pxPerInch = nextScale;
        this.offsetX = sx - worldBefore.x * this.pxPerInch;
        this.offsetY = sy - (boardHeight - worldBefore.y) * this.pxPerInch;

        this.lastCursorScreen = { x: sx, y: sy };
        this.lastCursorWorld = this.screenToWorld(sx, sy);
        this.emitTelemetry();
        this.updateTooltip();
        this.requestRender();
      },
      { passive: false }
    );

    this.canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    window.addEventListener("pointermove", (e) => this.onPointerMove(e));
    window.addEventListener("pointerup", (e) => this.onPointerUp(e));
    window.addEventListener("pointercancel", (e) => this.onPointerUp(e));
    this.canvas.addEventListener("lostpointercapture", () => {
      if (this.dragState) this.finishActiveDrag();
    });
    window.addEventListener("blur", () => {
      if (this.dragState) this.finishActiveDrag();
    });
    this.canvas.addEventListener("mousedown", (e) => this.onMouseDown(e));
    window.addEventListener("mouseup", (e) => this.onMouseUp(e));
    this.canvas.addEventListener("pointerleave", () => {
      if (!this.dragState) {
        this.lastCursorWorld = null;
        this.lastCursorScreen = null;
        this.hovered = null;
        this.hoveredVertex = null;
        this.hideTooltip();
        this.callbacks.onCombatHoverUpdate?.({
          screenPos: null,
          worldPos: null,
          hoveredUnitId: null,
        });
        this.callbacks.onCanvasHoverUpdate?.({
          screenPos: null,
          worldPos: null,
          hoveredUnitId: null,
          activeDragGhost: null,
        });
        if (this.hoveredScoutTargetUnitId !== null) {
          this.hoveredScoutTargetUnitId = null;
          this.notifyScoutGhostsChanged();
        }
        this.emitTelemetry();
        this.requestRender();
      }
    });
  }

  private buildLiveDragGhostSnapshot(): LiveCanvasDragGhost | null {
    if (
      this.dragState?.kind !== "unit" ||
      !this.dragState.isStagedDrag ||
      !this.dragState.moved
    ) {
      return null;
    }
    const eval3D = this.computeActiveDragEvaluation();
    if (!eval3D) return null;
    const scoutPos =
      eval3D.overshootPath.length >= 2
        ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
        : this.dragState.desiredPos;
    const awaitingDashUnlock = Boolean(
      this.dragState.startedFromParkedGhost &&
        this.store.getStagedMove()?.awaitingDashUnlock
    );
    const rot = roundCoord(this.dragState.desiredRot);
    return {
      unitId: this.dragState.unitId,
      effectiveMoveDist: eval3D.effectiveMoveDist,
      maxMove: awaitingDashUnlock ? 0 : this.dragState.remainingAtDragStart,
      awaitingDashUnlock,
      moveStop: {
        x: roundCoord(eval3D.landingPos.x),
        y: roundCoord(eval3D.landingPos.y),
        z: roundCoord(eval3D.landingZ),
        rot,
      },
      scoutStop: {
        x: roundCoord(scoutPos.x),
        y: roundCoord(scoutPos.y),
        z: roundCoord(eval3D.desiredEndZ),
        rot,
      },
    };
  }

  private onMouseDown(e: MouseEvent): void {
    // Handle chorded Right-Click while Left-dragging a unit token (W3C Pointer Events
    // do not emit a second pointerdown for chorded mouse buttons).
    if (this.dragState?.kind === "unit" && e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = this.screenToWorld(sx, sy);
      this.tryAddUnitDragWaypoint(world);
    }
  }

  private onMouseUp(e: MouseEvent): void {
    // If left button is released while right button was still held during a chorded click,
    // commit the unit drag immediately.
    if (this.dragState?.kind === "unit" && e.button === 0) {
      this.finishActiveDrag();
    }
  }

  private tryAddUnitDragWaypoint(cursorWorld: Point2D): void {
    if (this.dragState?.kind !== "unit") return;
    const now = performance.now();
    if (now - this.lastWaypointTimestamp < 25) return;

    const wp: Point2D = {
      x: cursorWorld.x + this.dragState.grabOffsetWorld.x,
      y: cursorWorld.y + this.dragState.grabOffsetWorld.y,
    };
    const lastAnchor =
      this.dragState.waypoints.length > 0
        ? this.dragState.waypoints[this.dragState.waypoints.length - 1]
        : this.dragState.startUnitPos;

    if (distance2D(lastAnchor, wp) < 0.02) return;

    this.lastWaypointTimestamp = now;
    this.dragState.waypoints.push(wp);
    this.dragState.desiredPos = { x: wp.x, y: wp.y };
    this.dragState.moved = true;
    if (!this.dragState.isStagedDrag) {
      this.syncDraggedUnitPosition();
    }
    this.requestRender();
  }

  /**
   * Cycles the desired target elevation (`[Alt]` mid-drag or parked-ghost floor switcher) whenever
   * the destination hovers 2+ valid stacked walkable floors (e.g. `0"` under a bridge vs `+3"` on top,
   * or `+3"` vs `+6"` under the Sniper Tower overhang).
   */
  cycleActiveDragTargetFloor(): number | null {
    if (this.dragState?.kind === "unit") {
      const eval3D = this.computeActiveDragEvaluation();
      if (!eval3D || eval3D.availableTargetFloors.length < 2) return null;
      const floors = eval3D.availableTargetFloors;
      const curZ = eval3D.landingZ;
      let curIdx = floors.findIndex((f) => Math.abs(f - curZ) <= 0.2);
      if (curIdx < 0) curIdx = 0;
      const nextZ = floors[(curIdx + 1) % floors.length];
      this.dragState.preferredTargetZ = nextZ;
      if (!this.dragState.isStagedDrag) {
        this.syncDraggedUnitPosition();
      }
      this.requestRender();
      return nextZ;
    }

    const parked = this.store.getStagedMove();
    if (parked) {
      const eval3D = this.getMemoizedStagedEvaluation(parked);
      if (!eval3D || eval3D.availableTargetFloors.length < 2) return null;
      const floors = eval3D.availableTargetFloors;
      const curZ = eval3D.landingZ;
      let curIdx = floors.findIndex((f) => Math.abs(f - curZ) <= 0.2);
      if (curIdx < 0) curIdx = 0;
      const nextZ = floors[(curIdx + 1) % floors.length];
      this.store.setStagedMove({
        ...parked,
        preferredTargetZ: nextZ,
      });
      this.requestRender();
      return nextZ;
    }
    return null;
  }

  private buildWaypointKey(points: readonly Point2D[]): string {
    if (points.length === 0) return "";
    return points.map((p) => `${roundCoord(p.x)},${roundCoord(p.y)}`).join(";");
  }

  private getMemoizedStagedEvaluation(
    staged: StagedMoveGhost
  ): EvaluatedMovePath3D | null {
    const rev = this.store.getStateRevision();
    const key = [
      "staged",
      rev,
      staged.unitId,
      roundCoord(staged.startPos.x),
      roundCoord(staged.startPos.y),
      roundCoord(staged.startZ),
      roundCoord(staged.desiredRot),
      this.buildWaypointKey(staged.waypoints),
      roundCoord(staged.desiredPos.x),
      roundCoord(staged.desiredPos.y),
      staged.preferredTargetZ ?? "auto",
      roundCoord(staged.maxMoveInches),
      staged.dragMode,
      staged.awaitingDashUnlock ? 1 : 0,
      this.store.getAutoSnapZ() ? 1 : 0,
    ].join("|");
    if (key === this.cachedDragEvalKey) {
      return this.cachedDragEval;
    }
    const state = this.store.getState();
    const act = state.activeActivation;
    const isLockedChargeStaged = Boolean(
      !staged.awaitingDashUnlock &&
        !this.store.getRefereeOverride() &&
        act &&
        act.unitId === staged.unitId &&
        !act.refereeOverride &&
        (staged.dragMode === "charge" || act.movementSlot === "charge") &&
        (act.declaredChargeTargetId || act.chargeTargetIds.length > 0) &&
        this.callbacks.resolveLockedChargeDragEvaluation
    );
    const evaluated = isLockedChargeStaged
      ? this.callbacks.resolveLockedChargeDragEvaluation!({
          unitId: staged.unitId,
          desiredPos: staged.desiredPos,
          desiredZ: staged.preferredTargetZ ?? null,
          desiredRot: staged.desiredRot,
          maxMove: staged.maxMoveInches,
          effectiveTerrain: staged.effectiveTerrain,
        }) ??
        evaluateStagedMoveGhost({
          store: this.store,
          staged,
          shiftBypass: false,
        })
      : evaluateStagedMoveGhost({
          store: this.store,
          staged,
          shiftBypass: false,
        });
    this.cachedDragEvalKey = key;
    this.cachedDragEval = evaluated;
    return evaluated;
  }

  private getMemoizedMoveLoS(
    v: ActiveUnitDragVisuals
  ): MoveLoSSightlineResult | null {
    if (
      !this.store.getShowMoveLoS() ||
      !this.callbacks.getMoveLoSSightlines
    ) {
      return null;
    }

    const scoutPos =
      v.scoutPos ??
      (v.eval3D.overshootPath.length >= 2
        ? v.eval3D.overshootPath[v.eval3D.overshootPath.length - 1]
        : v.desiredPos);
    const scoutZ = v.scoutZ ?? v.eval3D.desiredEndZ;
    const rot = roundCoord(v.currentState.rot);

    let originStage: MoveLoSOriginStage;
    let originPos: { x: number; y: number; z: number; rot: number };

    if (v.awaitingDashUnlock) {
      const withinDash =
        v.combinedMoveDashInches !== null &&
        v.combinedMoveDashInches !== undefined &&
        v.eval3D.effectiveMoveDist <= v.combinedMoveDashInches + 1e-4;
      originStage = withinDash ? "dash" : "beyond_dash";
      originPos = {
        x: roundCoord(scoutPos.x),
        y: roundCoord(scoutPos.y),
        z: roundCoord(scoutZ),
        rot,
      };
    } else if (v.eval3D.effectiveMoveDist <= v.maxMove + 1e-4) {
      originStage = "move";
      originPos = {
        x: roundCoord(v.eval3D.landingPos.x),
        y: roundCoord(v.eval3D.landingPos.y),
        z: roundCoord(v.eval3D.landingZ),
        rot,
      };
    } else {
      const withinDashBubble =
        v.combinedMoveDashInches !== null &&
        v.combinedMoveDashInches !== undefined &&
        v.combinedMoveDashInches > v.maxMove + 1e-4 &&
        v.eval3D.effectiveMoveDist <= v.combinedMoveDashInches + 1e-4;
      originStage = withinDashBubble ? "dash" : "beyond_dash";
      originPos = {
        x: roundCoord(scoutPos.x),
        y: roundCoord(scoutPos.y),
        z: roundCoord(scoutZ),
        rot,
      };
    }

    const rev = this.store.getStateRevision();
    const key = [
      rev,
      v.profile.id,
      originStage,
      originPos.x,
      originPos.y,
      originPos.z,
      originPos.rot,
    ].join("|");
    if (key === this.cachedMoveLoSKey) {
      return this.cachedMoveLoS;
    }

    const result = this.callbacks.getMoveLoSSightlines({
      unitId: v.profile.id,
      originPos,
      originStage,
    });
    this.cachedMoveLoSKey = key;
    this.cachedMoveLoS = result;
    return result;
  }

  private hitTestParkedStagedGhost(
    world: Point2D
  ): { kind: "landing" | "scout"; staged: StagedMoveGhost; eval3D: EvaluatedMovePath3D } | null {
    const staged = this.store.getStagedMove();
    if (!staged) return null;
    const profile = this.store.findUnitProfile(staged.unitId);
    if (!profile) return null;
    const eval3D = this.getMemoizedStagedEvaluation(staged);
    if (!eval3D) return null;

    if (
      !staged.awaitingDashUnlock &&
      distance2D(staged.startPos, eval3D.landingPos) >= 0.01 &&
      pointInBase(world, eval3D.landingPos, staged.desiredRot, profile.base)
    ) {
      return { kind: "landing", staged, eval3D };
    }

    const scoutPos =
      eval3D.overshootPath.length >= 2
        ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
        : staged.desiredPos;
    if (
      (eval3D.isClamped || staged.awaitingDashUnlock) &&
      pointInBase(world, scoutPos, staged.desiredRot, profile.base)
    ) {
      return { kind: "scout", staged, eval3D };
    }

    return null;
  }

  private computeActiveDragEvaluation(): EvaluatedMovePath3D | null {
    if (this.dragState?.kind !== "unit") return null;
    const profile = this.store.findUnitProfile(this.dragState.unitId);
    const uState = this.store.getState().units[this.dragState.unitId];
    if (!profile || !uState) return null;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const isActiveUnit = this.dragState.isActivatedUnitDrag;
    const refereeOverride = this.dragState.refereeOverrideAtStart;
    const maxMove = this.dragState.remainingAtDragStart;
    const clampToMove =
      !this.dragState.forcedMoveAtStart &&
      !refereeOverride &&
      (isActiveUnit ||
        this.dragState.isStagedDrag ||
        this.store.getMoveCapMode() === "clamp") &&
      (!this.isShiftPressed || this.dragState.isStagedDrag);
    const effectiveRot = this.dragState.isStagedDrag
      ? this.dragState.desiredRot
      : uState.rot;

    const rev = this.store.getStateRevision();
    const key = [
      "drag",
      rev,
      this.dragState.unitId,
      roundCoord(this.dragState.startUnitPos.x),
      roundCoord(this.dragState.startUnitPos.y),
      roundCoord(this.dragState.startZ),
      roundCoord(effectiveRot),
      this.buildWaypointKey(this.dragState.waypoints),
      roundCoord(this.dragState.desiredPos.x),
      roundCoord(this.dragState.desiredPos.y),
      this.dragState.preferredTargetZ ?? "auto",
      roundCoord(maxMove),
      this.dragState.dragModeAtStart,
      clampToMove ? 1 : 0,
      this.isShiftPressed ? 1 : 0,
      this.store.getAutoSnapZ() ? 1 : 0,
      this.dragState.isStagedDrag ? 1 : 0,
    ].join("|");
    if (key === this.cachedDragEvalKey) {
      return this.cachedDragEval;
    }

    const isLockedChargeDrag = Boolean(
      isActiveUnit &&
        !refereeOverride &&
        !this.isShiftPressed &&
        !this.dragState.forcedMoveAtStart &&
        state.activeActivation &&
        state.activeActivation.unitId === profile.id &&
        !state.activeActivation.refereeOverride &&
        (this.dragState.dragModeAtStart === "charge" ||
          state.activeActivation.movementSlot === "charge") &&
        (state.activeActivation.declaredChargeTargetId ||
          state.activeActivation.chargeTargetIds.length > 0) &&
        this.callbacks.resolveLockedChargeDragEvaluation
    );
    if (isLockedChargeDrag) {
      const lockedEval = this.callbacks.resolveLockedChargeDragEvaluation!({
        unitId: this.dragState.unitId,
        desiredPos: this.dragState.desiredPos,
        desiredZ: this.dragState.preferredTargetZ ?? null,
        desiredRot: effectiveRot,
        maxMove,
        effectiveTerrain: this.dragState.effectiveTerrainAtStart,
      });
      if (lockedEval) {
        this.cachedDragEvalKey = key;
        this.cachedDragEval = lockedEval;
        return lockedEval;
      }
    }

    const rawPoints: Point2D[] = [
      this.dragState.startUnitPos,
      ...this.dragState.waypoints,
      this.dragState.desiredPos,
    ];

    const effHeight = getEffectiveSilhouetteHeight(
      profile,
      uState,
      ruleset.statusFlags
    );
    const blockers = isUnitNonBlocking(uState, ruleset.statusFlags)
      ? []
      : this.store.getActiveUnitFootprints(this.dragState.unitId);

    const oppSide: Side = profile.side === "south" ? "north" : "south";
    const bypassEscapeHatch =
      (!this.dragState.isStagedDrag && this.isShiftPressed) || refereeOverride;
    const enemyEngagementBuffer =
      this.dragState.enforceEnemyEngagementBufferAtStart && !bypassEscapeHatch
        ? {
            opposingSide: oppSide,
            bufferInches: ruleset.movement.meleeRangeInches,
            exemptUnitIds: this.dragState.exemptEnemyTargetIdsAtStart,
          }
        : undefined;

    let footprintReachCap:
      | { startCenter: Point2D; startRot: number; maxReachInches: number }
      | undefined;
    if (
      clampToMove &&
      isActiveUnit &&
      state.activeActivation?.unitId === profile.id
    ) {
      const act = state.activeActivation;
      if (act.activeDragMode === "dash") {
        const pose = act.dashStartPose ?? {
          x: this.dragState.startUnitPos.x,
          y: this.dragState.startUnitPos.y,
          rot: effectiveRot,
        };
        footprintReachCap = {
          startCenter: { x: pose.x, y: pose.y },
          startRot: pose.rot,
          maxReachInches: act.dashAllowanceInches,
        };
      } else if (
        act.activeDragMode !== "charge" &&
        act.activeDragMode !== "retreat" &&
        act.movementSlot !== "charge" &&
        act.movementSlot !== "retreat"
      ) {
        const pose = act.moveStartPose ?? {
          x: this.dragState.startUnitPos.x,
          y: this.dragState.startUnitPos.y,
          rot: effectiveRot,
        };
        footprintReachCap = {
          startCenter: { x: pose.x, y: pose.y },
          startRot: pose.rot,
          maxReachInches: act.moveAllowanceInches,
        };
      }
    }

    const evaluated = evaluateMovePath3D({
      rawPoints,
      startZ: this.dragState.startZ,
      rot: effectiveRot,
      base: profile.base,
      effHeight,
      maxMove,
      effectiveMoveCharacteristic:
        this.dragState.effectiveMoveCharacteristicAtStart,
      preferredTargetZ: this.dragState.preferredTargetZ,
      fly: profile.fly,
      ignoreDifficultTerrain: this.dragState.ignoreDifficultTerrainAtStart,
      ignoreClimbAndFall: this.dragState.ignoreClimbAndFallAtStart,
      bypassLedgeBalance: bypassEscapeHatch,
      bypassObstacleRouting: bypassEscapeHatch,
      autoSnapZ: this.store.getAutoSnapZ(),
      clampToMove,
      terrain: (this.dragState.effectiveTerrainAtStart ?? state.terrain) as TerrainPiece[],
      movementRules: ruleset.movement,
      blockers,
      board: state.board,
      enemyEngagementBuffer,
      footprintReachCap,
    });
    this.cachedDragEvalKey = key;
    this.cachedDragEval = evaluated;
    return evaluated;
  }

  private syncDraggedUnitPosition(): void {
    if (this.dragState?.kind !== "unit") return;
    const uState = this.store.getState().units[this.dragState.unitId];
    if (!uState) return;
    const eval3D = this.computeActiveDragEvaluation();
    if (!eval3D) return;

    const nextX = roundCoord(eval3D.landingPos.x);
    const nextY = roundCoord(eval3D.landingPos.y);
    const nextZ = roundCoord(eval3D.landingZ);
    if (
      Math.abs(uState.x - nextX) <= 1e-4 &&
      Math.abs(uState.y - nextY) <= 1e-4 &&
      Math.abs(uState.z - nextZ) <= 1e-4
    ) {
      return;
    }

    this.isSyncingUnitDrag = true;
    try {
      this.store.moveUnit(this.dragState.unitId, nextX, nextY, {
        commit: false,
        z: nextZ,
        approachFrom: this.dragState.startUnitPos,
      });
    } finally {
      this.isSyncingUnitDrag = false;
    }
  }

  private onPointerDown(e: PointerEvent): void {
    // Clicking/dragging canvas while read-only replay is active cancels replay cleanly
    // and consumes the event so no live unit underneath is accidentally dragged or picked.
    if (this.replayDisplayState !== null) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onCancelReplay?.();
      if (this.replayDisplayState !== null) {
        this.setReplayDisplayState(null);
      }
      return;
    }

    this.callbacks.onUserCanvasInteraction?.();

    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);

    this.isShiftPressed = e.shiftKey;
    this.lastCursorScreen = { x: sx, y: sy };
    this.lastCursorWorld = world;

    // If already left-dragging a unit, Right-Click drops a corner waypoint instead of panning
    if (this.dragState?.kind === "unit") {
      if (e.button === 2) {
        e.preventDefault();
        this.tryAddUnitDragWaypoint(world);
      }
      return;
    }

    // Right-drag, Middle-drag, or Space + Left-drag -> Camera Pan
    // (Short Right-Click <= 6px on an existing scout ghost removes only that ghost!)
    if (
      e.button === 2 ||
      e.button === 1 ||
      (e.button === 0 && this.isSpacePressed)
    ) {
      e.preventDefault();
      const rightClickGhost =
        e.button === 2 && this.scoutGhosts.size > 0
          ? hitTestScoutGhosts(
              world,
              this.scoutGhosts,
              this.store.getState(),
              this.focusedScoutGhostUnitId
            )
          : null;
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "pan",
        pointerId: e.pointerId,
        panButton: e.button,
        startScreenX: sx,
        startScreenY: sy,
        startOffsetX: this.offsetX,
        startOffsetY: this.offsetY,
        movedPx: 0,
        rightClickScoutGhostUnitId: rightClickGhost?.unitId ?? null,
      };
      this.hideTooltip();
      this.updateCursorStyle();
      return;
    }

    if (e.button !== 0) return;

    // Alt + Left-Click: on a unit sets transient 2.5D LoS Target; on terrain or Objective opens 3D Piece & LoS Inspector
    if (e.altKey) {
      const altHit = this.hitTestEntity(world, sx, sy);
      if (altHit?.kind === "unit") {
        const sel = this.store.getSelection();
        const existingPair = this.store.getLoSPair();
        const observerId =
          sel?.kind === "unit"
            ? sel.id
            : existingPair?.observerId ?? null;

        if (observerId && observerId !== altHit.id) {
          this.store.setLoSPair({
            observerId,
            targetId: altHit.id,
          });
        } else {
          this.store.selectEntity(altHit);
        }
        this.updateCursorStyle();
        this.updateTooltip();
        this.requestRender();
      } else if (altHit?.kind === "terrain" || altHit?.kind === "marker") {
        e.preventDefault();
        this.hideTooltip();
        this.callbacks.onInspectTerrain3D?.({
          kind: altHit.kind,
          id: altHit.id,
        });
      }
      return;
    }

    // Interactive board target-picking modes (LoS Target, Charge Target, Pre-Deploy Marker, Deploy Unit, Reinforcement)
    // and Combat Targeting mode defer click dispatch until pointerup so >6px camera pan-drags never trigger accidental picks.
    // Standard reaction/evade/forced-move ghost staging (`overlaySpec.moveGhostPreview`) supports direct drag-or-click
    // anywhere on `<canvas>` (or dragging the moved unit's token directly) with zero camera-pan hijack (`M8B.6`).
    const pickMode = this.store.getCanvasPickMode();
    const activeOverlaySpec =
      !pickMode
        ? this.callbacks.getCombatTargetingOverlay?.(null, world) ?? null
        : null;
    if (
      !pickMode &&
      activeOverlaySpec?.moveGhostPreview &&
      e.button === 0 &&
      !e.altKey
    ) {
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "interrupt_move_drag",
        pointerId: e.pointerId,
        unitId: activeOverlaySpec.moveGhostPreview.unitId,
        startScreenX: sx,
        startScreenY: sy,
        movedPx: 0,
        lastWorld: world,
      };
      this.callbacks.onPickCombatTarget?.({
        unitId: null,
        markerId: null,
        worldPoint: world,
      });
      this.hideTooltip();
      this.updateCursorStyle();
      this.requestRender();
      return;
    }
    const hasActiveOverlayPick = Boolean(
      this.store.getCombatTargeting() || activeOverlaySpec != null
    );
    if (pickMode || hasActiveOverlayPick) {
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "pick_or_pan",
        pointerId: e.pointerId,
        startScreenX: sx,
        startScreenY: sy,
        startWorld: world,
        startOffsetX: this.offsetX,
        startOffsetY: this.offsetY,
        movedPx: 0,
        mode: pickMode ? "pick_mode" : "combat_target",
      };
      this.hideTooltip();
      this.updateCursorStyle();
      return;
    }

    // Auto-dismiss unpinned LoS whenever clicking board entities or empty ground
    this.store.dismissUnpinnedLoS();

    // 1. Check vertex handle hit on currently selected editable polygon
    const vertexHit = this.hitTestSelectedPolygonVertex(sx, sy);
    if (vertexHit && !this.getGameplayDispatchLock().locked) {
      this.animController.snapInFlightUnitMotions();
      this.callbacks.onStartDrag?.();
      this.canvas.setPointerCapture(e.pointerId);
      this.store.beginGesture();
      this.dragState = {
        kind: "vertex",
        pointerId: e.pointerId,
        entityKind: vertexHit.entityKind,
        entityId: vertexHit.entityId,
        vertexIndex: vertexHit.vertexIndex,
        moved: false,
      };
      this.hideTooltip();
      this.updateCursorStyle();
      return;
    }

    // 1.5. Hit-test parked Staged Move Ghost discs (click landing ghost = 1-click confirm; drag either ghost = re-stage)
    const parkedHit = this.hitTestParkedStagedGhost(world);
    if (parkedHit && !this.getGameplayDispatchLock().locked) {
      this.animController.snapInFlightUnitMotions();
      const { kind: ghostKind, staged, eval3D } = parkedHit;
      const anchorPos =
        ghostKind === "landing"
          ? eval3D.landingPos
          : eval3D.overshootPath.length >= 2
          ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
          : staged.desiredPos;
      this.callbacks.onStartDrag?.();
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "unit",
        pointerId: e.pointerId,
        unitId: staged.unitId,
        grabOffsetWorld: {
          x: anchorPos.x - world.x,
          y: anchorPos.y - world.y,
        },
        startUnitPos: { x: staged.startPos.x, y: staged.startPos.y },
        startZ: staged.startZ,
        startRot: staged.startRot,
        desiredRot: staged.desiredRot,
        startScreenX: sx,
        startScreenY: sy,
        movedPx: 0,
        isStagedDrag: true,
        startedFromParkedGhost: ghostKind,
        combinedMoveDashInches: staged.combinedMoveDashInches,
        startedEngaged: staged.startedEngaged,
        initialEngagedEnemyIds: [...staged.initialEngagedEnemyIds],
        isActivatedUnitDrag: true,
        forcedMoveAtStart: false,
        refereeOverrideAtStart: false,
        dragModeAtStart: staged.dragMode,
        usedAtDragStart: staged.usedAtStageStart,
        remainingAtDragStart: staged.awaitingDashUnlock
          ? 0
          : staged.maxMoveInches,
        effectiveMoveCharacteristicAtStart:
          staged.effectiveMoveCharacteristicInches,
        modeLabelAtStart: staged.modeLabel,
        ignoreDifficultTerrainAtStart: staged.ignoreDifficultTerrain,
        ignoreClimbAndFallAtStart: staged.ignoreClimbAndFall,
        suppressFreeStrikesAtStart: staged.suppressFreeStrikes,
        enforceEnemyEngagementBufferAtStart:
          staged.enforceEnemyEngagementBuffer,
        exemptEnemyTargetIdsAtStart: staged.exemptEnemyTargetIds,
        requireEndDisengagedAtStart: staged.requireEndDisengaged,
        effectiveTerrainAtStart: staged.effectiveTerrain,
        preferredTargetZ: staged.preferredTargetZ,
        cycleStackedUnitOnClickId: null,
        waypoints: staged.waypoints.map((p) => ({ x: p.x, y: p.y })),
        desiredPos: { x: staged.desiredPos.x, y: staged.desiredPos.y },
        moved: true,
      };
      this.hideTooltip();
      this.updateCursorStyle();
      this.requestRender();
      return;
    }

    // 1.75. Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`): hit-test parked ghosts first
    const scoutEligible = Boolean(this.callbacks.isScoutModeEligible?.());
    if (scoutEligible && this.scoutGhosts.size > 0) {
      const hitGhost = hitTestScoutGhosts(
        world,
        this.scoutGhosts,
        this.store.getState(),
        this.focusedScoutGhostUnitId
      );
      if (hitGhost) {
        this.focusScoutGhost(hitGhost.unitId);
        this.canvas.setPointerCapture(e.pointerId);
        this.dragState = {
          kind: "scout_ghost_drag",
          pointerId: e.pointerId,
          unitId: hitGhost.unitId,
          startedFromGhost: true,
          grabOffsetWorld: {
            x: hitGhost.x - world.x,
            y: hitGhost.y - world.y,
          },
          startScreenX: sx,
          startScreenY: sy,
          movedPx: 0,
          spawnedOrMoved: false,
          cycleStackedUnitOnClickId: null,
        };
        this.hideTooltip();
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
    }

    // 2. Hit-test entities in priority order: Unit -> Marker -> Terrain -> DZ border
    const prevSelection = this.store.getSelection();
    const hit = this.hitTestEntity(world, sx, sy);
    if (!hit) {
      // Left-dragging empty map ground pans camera cleanly; plain click deselects without breaking parked ghost
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "pan",
        pointerId: e.pointerId,
        panButton: 0,
        startScreenX: sx,
        startScreenY: sy,
        startOffsetX: this.offsetX,
        startOffsetY: this.offsetY,
        movedPx: 0,
      };
      this.hideTooltip();
      this.updateCursorStyle();
      return;
    }

    let cycleStackedUnitOnClickId: string | null = null;
    if (hit.kind === "unit") {
      const stackedUnits = this.getUnitsAtWorldPoint(world);
      if (stackedUnits.length >= 2 && prevSelection?.kind === "unit") {
        const curIdx = stackedUnits.findIndex(
          (uProf) => uProf.id === prevSelection.id
        );
        if (curIdx >= 0) {
          cycleStackedUnitOnClickId =
            stackedUnits[(curIdx + 1) % stackedUnits.length].id;
        }
      }
    }

    if (hit.kind === "unit") {
      // Friendly-target click guard: when a `★ Actions` target picker is armed in CombatPanel,
      // clicking a legal target unit (including a co-activated partner!) targets it instead of switching focus.
      if (this.callbacks.onTryPickSpecialActionUnit?.(hit.id)) {
        this.hideTooltip();
        this.updateCursorStyle();
        this.requestRender();
        return;
      }

      const dragPerm = this.getUnitDragPermission(hit.id);
      if (!dragPerm.allowed) {
        const stNow = this.store.getState();
        const hitU = stNow.units[hit.id];
        if (
          scoutEligible &&
          hitU &&
          !isUnitNonBlocking(hitU, this.store.getRuleset().statusFlags)
        ) {
          this.store.selectEntity(
            { kind: "unit", id: hit.id },
            { forceFocus: true }
          );
          this.canvas.setPointerCapture(e.pointerId);
          this.dragState = {
            kind: "scout_ghost_drag",
            pointerId: e.pointerId,
            unitId: hit.id,
            startedFromGhost: false,
            grabOffsetWorld: {
              x: hitU.x - world.x,
              y: hitU.y - world.y,
            },
            startScreenX: sx,
            startScreenY: sy,
            movedPx: 0,
            spawnedOrMoved: false,
            cycleStackedUnitOnClickId,
          };
          this.hideTooltip();
          this.updateCursorStyle();
          this.requestRender();
          return;
        }
        const targetSelectId = cycleStackedUnitOnClickId ?? hit.id;
        this.store.selectEntity(
          { kind: "unit", id: targetSelectId },
          { forceFocus: true }
        );
        this.canvas.setPointerCapture(e.pointerId);
        this.dragState = {
          kind: "blocked_unit",
          pointerId: e.pointerId,
          unitId: hit.id,
          reason:
            dragPerm.reason ??
            "Activate this model first (or toggle Override to reposition)",
          startScreenX: sx,
          startScreenY: sy,
          notified: false,
        };
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
    }

    this.store.selectEntity(hit, { forceFocus: true });

    if (hit.kind === "unit") {
      const u = this.store.getState().units[hit.id];
      const profile = this.store.findUnitProfile(hit.id);
      if (u && profile) {
        this.animController.snapInFlightUnitMotions();
        this.callbacks.onStartDrag?.();
        const ruleset = this.store.getRuleset();
        const meleeRange = ruleset.movement.meleeRangeInches;
        const initialEngagedEnemyIds: string[] = [];
        if (!isUnitNonBlocking(u, ruleset.statusFlags)) {
          const others = this.store.getActiveUnitFootprints(hit.id);
          for (const other of others) {
            if (other.side === profile.side) continue;
            const gap2D = measureBaseEdgeGap2D(
              { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
              other
            ).gap2D;
            const gap3D = measureBaseEdgeGap3D(gap2D, u.z, other.z);
            if (gap3D <= meleeRange + 1e-4) {
              initialEngagedEnemyIds.push(other.id);
            }
          }
        }
        const startedEngaged = initialEngagedEnemyIds.length > 0;

        const forcedAtStart = this.store.getForcedMoveConfig();
        const useStagedMode = shouldUseStagedGhostMovement({
          unitId: hit.id,
          state: this.store.getState(),
          refereeOverride: this.store.getRefereeOverride(),
          forcedMoveActive: forcedAtStart.active,
        });

        this.canvas.setPointerCapture(e.pointerId);
        if (!useStagedMode) {
          this.store.beginGesture();
        }

        // Smooth ergonomics: in instant-drop mode, auto-arm "move" mode on drag start,
        // EXCEPT when Referee Override is ON without an explicitly armed Move/Dash/Charge/Retreat mode
        // (free Referee token reposition leaves moveUsed=false and never hijacks activeUnitId).
        const preAct = this.store.getState().activeActivation;
        const refereeOnAtStart = Boolean(
          this.store.getRefereeOverride() || preAct?.refereeOverride
        );
        const hasExplicitArmedMoveMode = Boolean(
          preAct &&
            (preAct.unitId === hit.id || preAct.fireteamPartnerId === hit.id) &&
            preAct.activeDragMode !== "idle"
        );
        const isFreeRefereeReposition = Boolean(
          refereeOnAtStart &&
            !forcedAtStart.active &&
            !hasExplicitArmedMoveMode
        );
        const isDownLocked =
          u.flags.includes("down") ||
          preAct?.downDecision === "pending" ||
          preAct?.downDecision === "stay_down";
        if (
          !useStagedMode &&
          !forcedAtStart.active &&
          !isFreeRefereeReposition &&
          preAct &&
          preAct.unitId === hit.id &&
          !isDownLocked &&
          !startedEngaged &&
          preAct.movementSlot === null &&
          preAct.activeDragMode === "idle" &&
          !preAct.dashFailedEndPending
        ) {
          const preSpec = this.callbacks.getUnitOverlaySpec?.(hit.id) ?? null;
          if ((preSpec?.activeDragAllowance?.maxMoveInches ?? 0) > 0) {
            this.store.updateActiveActivation(
              {
                movementSlot: "move",
                activeDragMode: "move",
              },
              { commit: false }
            );
          }
        }

        const actNow = this.store.getState().activeActivation;
        const overlayAtStart =
          this.callbacks.getUnitOverlaySpec?.(hit.id) ?? null;
        const dragAllowAtStart = overlayAtStart?.activeDragAllowance;
        const isActivatedUnitDrag = Boolean(
          !forcedAtStart.active &&
            !isFreeRefereeReposition &&
            actNow &&
            (actNow.unitId === hit.id || actNow.fireteamPartnerId === hit.id)
        );
        const dragModeAtStart: ActiveDragAllowanceMode =
          isActivatedUnitDrag && actNow && actNow.unitId === hit.id
            ? actNow.activeDragMode === "idle" &&
              actNow.movementSlot === null &&
              !startedEngaged
              ? "move"
              : actNow.activeDragMode
            : "move";
        const usedAtDragStart =
          isActivatedUnitDrag && actNow && actNow.unitId === hit.id
            ? actNow.activeDragMode === "dash"
              ? actNow.dashUsedInches
              : actNow.moveUsedInches
            : 0;
        const remainingAtDragStart = dragAllowAtStart
          ? dragAllowAtStart.maxMoveInches
          : u.flags.includes("down")
          ? roundCoord(profile.move * 0.5)
          : profile.move;
        const effectiveMoveCharacteristicAtStart =
          dragAllowAtStart?.effectiveMoveCharacteristicInches ??
          remainingAtDragStart;

        this.dragState = {
          kind: "unit",
          pointerId: e.pointerId,
          unitId: hit.id,
          grabOffsetWorld: { x: u.x - world.x, y: u.y - world.y },
          startUnitPos: { x: u.x, y: u.y },
          startZ: u.z,
          startRot: u.rot,
          desiredRot: u.rot,
          startScreenX: sx,
          startScreenY: sy,
          movedPx: 0,
          isStagedDrag: useStagedMode,
          startedFromParkedGhost: null,
          combinedMoveDashInches: overlayAtStart?.outerDashRadiusInches ?? null,
          startedEngaged,
          initialEngagedEnemyIds,
          isActivatedUnitDrag,
          forcedMoveAtStart: forcedAtStart.active,
          refereeOverrideAtStart: Boolean(
            refereeOnAtStart || (isActivatedUnitDrag && actNow?.refereeOverride)
          ),
          isFreeRefereeReposition,
          dragModeAtStart,
          usedAtDragStart,
          remainingAtDragStart,
          effectiveMoveCharacteristicAtStart,
          modeLabelAtStart: dragAllowAtStart
            ? dragAllowAtStart.modeLabel
            : "Move",
          ignoreDifficultTerrainAtStart: Boolean(
            dragAllowAtStart?.ignoreDifficultTerrain
          ),
          ignoreClimbAndFallAtStart: Boolean(
            dragAllowAtStart?.ignoreClimbAndFall
          ),
          suppressFreeStrikesAtStart: Boolean(
            dragAllowAtStart?.suppressFreeStrikes
          ),
          enforceEnemyEngagementBufferAtStart: Boolean(
            dragAllowAtStart?.enforceEnemyEngagementBuffer
          ),
          exemptEnemyTargetIdsAtStart: dragAllowAtStart?.exemptEnemyTargetIds,
          requireEndDisengagedAtStart: Boolean(
            dragAllowAtStart?.requireEndDisengaged
          ),
          effectiveTerrainAtStart: dragAllowAtStart?.effectiveTerrain,
          preferredTargetZ: null,
          cycleStackedUnitOnClickId,
          waypoints: [],
          desiredPos: { x: u.x, y: u.y },
          moved: false,
        };
        this.hideTooltip();
      }
    } else if (hit.kind === "marker" && !this.getGameplayDispatchLock().locked) {
      const stNow = this.store.getState();
      const m = stNow.scenarioMarkers.find((item) => item.id === hit.id);
      const canDragMarker =
        Boolean(m) && (!stNow.scenarioState || m!.kind !== "objective");
      if (m && canDragMarker) {
        this.callbacks.onStartDrag?.();
        this.canvas.setPointerCapture(e.pointerId);
        this.store.beginGesture();
        this.dragState = {
          kind: "marker",
          pointerId: e.pointerId,
          markerId: hit.id,
          grabOffsetWorld: { x: m.x - world.x, y: m.y - world.y },
          moved: false,
        };
        this.hideTooltip();
      }
    } else if (hit.kind === "terrain" && !this.getGameplayDispatchLock().locked) {
      const stNow = this.store.getState();
      const piece = stNow.terrain.find((item) => item.id === hit.id);
      if (piece && !isPieceEffectivelyLocked(piece, stNow)) {
        this.callbacks.onStartDrag?.();
        this.canvas.setPointerCapture(e.pointerId);
        this.store.beginGesture();
        this.dragState = {
          kind: "terrain",
          pointerId: e.pointerId,
          terrainId: hit.id,
          lastWorld: world,
          moved: false,
        };
        this.hideTooltip();
      }
    } else if (hit.kind === "dz" && !this.getGameplayDispatchLock().locked) {
      if (isDzReshapeAllowed(this.store.getState())) {
        this.callbacks.onStartDrag?.();
        this.canvas.setPointerCapture(e.pointerId);
        this.store.beginGesture();
        this.dragState = {
          kind: "dz",
          pointerId: e.pointerId,
          dzId: hit.id,
          lastWorld: world,
          moved: false,
        };
        this.hideTooltip();
      }
    }

    this.updateCursorStyle();
    this.requestRender();
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.dragState && e.target !== this.canvas) {
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = this.screenToWorld(sx, sy);

    this.isShiftPressed = e.shiftKey;
    this.lastCursorScreen = { x: sx, y: sy };
    this.lastCursorWorld = world;
    this.emitTelemetry();

    if (this.dragState) {
      if (e.pointerType === "mouse") {
        const buttonStillHeld =
          this.dragState.kind === "pan"
            ? e.buttons !== 0
            : (e.buttons & 1) !== 0;
        if (!buttonStillHeld) {
          this.finishActiveDrag();
          return;
        }
      }

      if (this.dragState.kind === "interrupt_move_drag") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (distPx > this.dragState.movedPx) {
          this.dragState.movedPx = distPx;
        }
        this.dragState.lastWorld = world;
        this.callbacks.onPickCombatTarget?.({
          unitId: null,
          markerId: null,
          worldPoint: world,
        });
        this.requestRender();
        return;
      }

      if (this.dragState.kind === "pick_or_pan") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (distPx > this.dragState.movedPx) {
          this.dragState.movedPx = distPx;
        }
        if (shouldSuppressCanvasPickAfterDrag(this.dragState.movedPx)) {
          this.offsetX =
            this.dragState.startOffsetX + (sx - this.dragState.startScreenX);
          this.offsetY =
            this.dragState.startOffsetY + (sy - this.dragState.startScreenY);
          this.lastCursorWorld = this.screenToWorld(sx, sy);
          this.emitTelemetry();
          this.requestRender();
        }
        return;
      }

      if (this.dragState.kind === "pan") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (distPx > (this.dragState.movedPx ?? 0)) {
          this.dragState.movedPx = distPx;
        }
        this.offsetX =
          this.dragState.startOffsetX + (sx - this.dragState.startScreenX);
        this.offsetY =
          this.dragState.startOffsetY + (sy - this.dragState.startScreenY);
        this.lastCursorWorld = this.screenToWorld(sx, sy);
        this.emitTelemetry();
        this.requestRender();
        return;
      }

      if (this.dragState.kind === "scout_ghost_drag") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (distPx > this.dragState.movedPx) {
          this.dragState.movedPx = distPx;
        }
        if (shouldSuppressCanvasPickAfterDrag(this.dragState.movedPx)) {
          this.dragState.spawnedOrMoved = true;
          this.upsertScoutGhost(this.dragState.unitId, {
            x: world.x + this.dragState.grabOffsetWorld.x,
            y: world.y + this.dragState.grabOffsetWorld.y,
          });
        }
        return;
      }

      if (this.dragState.kind === "blocked_unit") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (!this.dragState.notified && distPx >= 5) {
          this.dragState.notified = true;
          this.callbacks.onBlockedUnitDrag?.(
            this.dragState.unitId,
            this.dragState.reason
          );
        }
        return;
      }

      if (this.dragState.kind === "unit") {
        const distPx = Math.hypot(
          sx - this.dragState.startScreenX,
          sy - this.dragState.startScreenY
        );
        if (distPx > this.dragState.movedPx) {
          this.dragState.movedPx = distPx;
        }
        // Only update desiredPos once pointer genuinely moves when grabbing a parked ghost (so a <5px click confirms exact parked point!)
        if (
          !this.dragState.startedFromParkedGhost ||
          this.dragState.movedPx >= 5
        ) {
          let nextX = world.x + this.dragState.grabOffsetWorld.x;
          let nextY = world.y + this.dragState.grabOffsetWorld.y;
          if (!this.dragState.isStagedDrag && this.callbacks.clampUnitDragPosition) {
            const clamped = this.callbacks.clampUnitDragPosition({
              unitId: this.dragState.unitId,
              x: nextX,
              y: nextY,
              rot: this.dragState.desiredRot,
              shiftBypass: this.isShiftPressed,
            });
            nextX = clamped.x;
            nextY = clamped.y;
          }
          this.dragState.desiredPos = { x: nextX, y: nextY };
          if (
            !this.dragState.moved &&
            distance2D(this.dragState.startUnitPos, { x: nextX, y: nextY }) >=
              0.02
          ) {
            this.dragState.moved = true;
          }
          if (this.dragState.moved && !this.dragState.isStagedDrag) {
            this.syncDraggedUnitPosition();
          }
        }
        if (this.callbacks.onCanvasHoverUpdate) {
          const draggedUnitId = this.dragState.unitId;
          const hits = this.getUnitsAtWorldPoint(world);
          const otherUnit = hits.find((h) => h.id !== draggedUnitId);
          this.callbacks.onCanvasHoverUpdate({
            screenPos: this.lastCursorScreen,
            worldPos: world,
            hoveredUnitId: otherUnit?.id ?? null,
            activeDragGhost: this.buildLiveDragGhostSnapshot(),
          });
        }
        this.requestRender();
        return;
      }

      if (this.dragState.kind === "marker") {
        const nextX = world.x + this.dragState.grabOffsetWorld.x;
        const nextY = world.y + this.dragState.grabOffsetWorld.y;
        this.dragState.moved = true;
        this.store.moveScenarioMarker(this.dragState.markerId, nextX, nextY, {
          commit: false,
        });
        return;
      }

      if (this.dragState.kind === "terrain") {
        const dx = world.x - this.dragState.lastWorld.x;
        const dy = world.y - this.dragState.lastWorld.y;
        this.dragState.lastWorld = world;
        this.dragState.moved = true;
        this.store.moveTerrain(this.dragState.terrainId, dx, dy, {
          commit: false,
        });
        return;
      }

      if (this.dragState.kind === "dz") {
        const dx = world.x - this.dragState.lastWorld.x;
        const dy = world.y - this.dragState.lastWorld.y;
        this.dragState.lastWorld = world;
        this.dragState.moved = true;
        this.store.moveDeploymentZone(this.dragState.dzId, dx, dy, {
          commit: false,
        });
        return;
      }

      if (this.dragState.kind === "vertex") {
        this.dragState.moved = true;
        if (this.dragState.entityKind === "terrain") {
          this.store.moveTerrainVertex(
            this.dragState.entityId,
            this.dragState.vertexIndex,
            world.x,
            world.y,
            { commit: false }
          );
        } else {
          this.store.moveDeploymentZoneVertex(
            this.dragState.entityId,
            this.dragState.vertexIndex,
            world.x,
            world.y,
            { commit: false }
          );
        }
        return;
      }
    }

    // Idle hover inspection
    const prevHovered = this.hovered;
    const prevVertex = this.hoveredVertex;

    this.hoveredVertex = this.hitTestSelectedPolygonVertex(sx, sy);
    this.hovered = this.hoveredVertex
      ? this.store.getSelection()
      : this.hitTestEntity(world, sx, sy);

    this.updateCursorStyle();
    this.updateTooltip();

    const hoveredUnitId = this.hovered?.kind === "unit" ? this.hovered.id : null;
    const prevHoveredUnitId =
      prevHovered?.kind === "unit" ? prevHovered.id : null;

    if (this.store.getCombatTargeting()) {
      this.callbacks.onCombatHoverUpdate?.({
        screenPos: this.lastCursorScreen,
        worldPos: this.lastCursorWorld,
        hoveredUnitId,
      });
      this.callbacks.onCanvasHoverUpdate?.({
        screenPos: this.lastCursorScreen,
        worldPos: this.lastCursorWorld,
        hoveredUnitId,
        activeDragGhost: null,
      });
      this.requestRender();
      return;
    }

    // Focused Scout Ghost hover: detect opposing units at their `projectedState` pose
    if (
      this.focusedScoutGhostUnitId &&
      this.scoutGhosts.has(this.focusedScoutGhostUnitId)
    ) {
      const nextScoutTarget = hitTestProjectedOpposingUnit(
        world,
        this.scoutGhosts,
        this.store.getState(),
        this.focusedScoutGhostUnitId,
        this.store.getRuleset().statusFlags
      );
      if (nextScoutTarget !== this.hoveredScoutTargetUnitId) {
        this.hoveredScoutTargetUnitId = nextScoutTarget;
        this.notifyScoutGhostsChanged();
        this.requestRender();
      }
    } else if (this.hoveredScoutTargetUnitId !== null) {
      this.hoveredScoutTargetUnitId = null;
      this.notifyScoutGhostsChanged();
      this.requestRender();
    }

    if (hoveredUnitId !== prevHoveredUnitId) {
      this.callbacks.onCanvasHoverUpdate?.({
        screenPos: this.lastCursorScreen,
        worldPos: this.lastCursorWorld,
        hoveredUnitId,
        activeDragGhost: null,
      });
    }

    const curPickKind = this.store.getCanvasPickMode()?.kind;
    if (
      curPickKind === "deploy_unit" ||
      curPickKind === "deploy_reinforcement" ||
      curPickKind === "place_scenario_marker" ||
      curPickKind === "redeploy_point"
    ) {
      this.requestRender();
      return;
    }

    if (
      prevHovered?.kind !== this.hovered?.kind ||
      prevHovered?.id !== this.hovered?.id ||
      prevVertex?.vertexIndex !== this.hoveredVertex?.vertexIndex
    ) {
      this.requestRender();
    }
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.dragState) return;
    if (e.type === "pointerup") {
      if (this.dragState.kind === "pan") {
        if (e.button !== this.dragState.panButton) return;
      } else {
        // Entity/vertex drags are primary (left-button === 0) gestures.
        // Releasing secondary buttons (such as Right-Click button === 2 after dropping a waypoint)
        // must never terminate the active left-drag.
        if (e.button !== 0) return;
      }
    }
    this.finishActiveDrag();
  }

  private finishActiveDrag(): void {
    if (!this.dragState || this.isFinishingDrag) return;
    this.isFinishingDrag = true;
    try {
      const activeDrag = this.dragState;
      const { pointerId, kind } = activeDrag;
      if (kind !== "unit" || activeDrag.isStagedDrag) {
        // Clear dragState BEFORE releasing pointer capture so synchronous/re-entrant
        // `lostpointercapture` can never re-enter `finishActiveDrag()` and snap freshly
        // enqueued animations (e.g. `void_blink_swap` after `onPickRedeployPoint`).
        this.dragState = null;
      }
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }

    let completedUnitDrag: CompletedUnitDragEvent | null = null;

    if (kind === "unit") {
      if (activeDrag.isStagedDrag) {
        this.dragState = null;

        // Direct click (< 5px) on parked legal landing ghost disc -> 1-click Confirm!
        if (
          activeDrag.startedFromParkedGhost === "landing" &&
          activeDrag.movedPx < 5
        ) {
          this.callbacks.onCanvasHoverUpdate?.({
            screenPos: this.lastCursorScreen,
            worldPos: this.lastCursorWorld,
            hoveredUnitId: this.hovered?.kind === "unit" ? this.hovered.id : null,
            activeDragGhost: null,
          });
          this.confirmStagedMove();
          return;
        }

        // Direct click (< 5px) on parked Scout/Dash ghost disc -> keep parked (never auto-roll Dash!)
        if (
          activeDrag.startedFromParkedGhost === "scout" &&
          activeDrag.movedPx < 5
        ) {
          this.callbacks.onCanvasHoverUpdate?.({
            screenPos: this.lastCursorScreen,
            worldPos: this.lastCursorWorld,
            hoveredUnitId: this.hovered?.kind === "unit" ? this.hovered.id : null,
            activeDragGhost: null,
          });
          this.updateCursorStyle();
          this.updateTooltip();
          this.requestRender();
          return;
        }

        if (!activeDrag.moved) {
          const stNowClick = this.store.getState();
          const isIdleCoActivePartnerClick = Boolean(
            !stNowClick.pendingReaction &&
              !this.store.getCanvasPickMode() &&
              !this.store.getCombatTargeting() &&
              stNowClick.activeActivation?.fireteamPartnerId === activeDrag.unitId
          );
          if (
            isIdleCoActivePartnerClick &&
            this.callbacks.onClickCoActivePartner?.(activeDrag.unitId)
          ) {
            this.updateCursorStyle();
            this.requestRender();
            return;
          }
          if (activeDrag.cycleStackedUnitOnClickId) {
            const nextId = activeDrag.cycleStackedUnitOnClickId;
            const nextZ = this.store.getState().units[nextId]?.z ?? 0;
            this.xrayCycledElevatedUnitId =
              this.store.isXRayActive() && nextZ > 0.5 + 1e-4 ? nextId : null;
            this.store.selectEntity(
              { kind: "unit", id: nextId },
              { forceFocus: true }
            );
          }
        } else if (
          activeDrag.waypoints.length === 0 &&
          distance2D(activeDrag.startUnitPos, activeDrag.desiredPos) < 0.02
        ) {
          this.store.clearStagedMove();
        } else {
          // Park the Staged Move Ghost cleanly with ZERO MatchState mutation!
          const curParked = this.store.getStagedMove();
          const keepAwaitingDash = Boolean(
            activeDrag.startedFromParkedGhost && curParked?.awaitingDashUnlock
          );
          const staged = createStagedMoveGhost({
            store: this.store,
            unitId: activeDrag.unitId,
            desiredPos: activeDrag.desiredPos,
            waypoints: activeDrag.waypoints,
            desiredRot: activeDrag.desiredRot,
            preferredTargetZ: activeDrag.preferredTargetZ,
            overlaySpec:
              this.callbacks.getUnitOverlaySpec?.(activeDrag.unitId) ?? null,
            awaitingDashUnlock: keepAwaitingDash,
          });
          if (staged) {
            this.store.setStagedMove(staged);
          }
        }
      } else {
        const eval3D = activeDrag.moved
          ? this.computeActiveDragEvaluation()
          : null;
        // Clear dragState BEFORE committing to store so store subscribers never re-enter syncDraggedUnitPosition()
        this.dragState = null;

        if (!activeDrag.moved || !eval3D) {
          this.store.cancelGesture();
          const stNowClick = this.store.getState();
          const isIdleCoActivePartnerClick = Boolean(
            !activeDrag.moved &&
              !stNowClick.pendingReaction &&
              !this.store.getCanvasPickMode() &&
              !this.store.getCombatTargeting() &&
              stNowClick.activeActivation?.fireteamPartnerId === activeDrag.unitId
          );
          if (
            isIdleCoActivePartnerClick &&
            this.callbacks.onClickCoActivePartner?.(activeDrag.unitId)
          ) {
            this.updateCursorStyle();
            this.requestRender();
            return;
          }
          if (!activeDrag.moved && activeDrag.cycleStackedUnitOnClickId) {
            const nextId = activeDrag.cycleStackedUnitOnClickId;
            const nextZ = this.store.getState().units[nextId]?.z ?? 0;
            this.xrayCycledElevatedUnitId =
              this.store.isXRayActive() && nextZ > 0.5 + 1e-4 ? nextId : null;
            this.store.selectEntity(
              { kind: "unit", id: nextId },
              { forceFocus: true }
            );
          }
        } else {
          const nextX = roundCoord(eval3D.landingPos.x);
          const nextY = roundCoord(eval3D.landingPos.y);
          const nextZ = roundCoord(eval3D.landingZ);
          const disp3D = Math.hypot(
            nextX - activeDrag.startUnitPos.x,
            nextY - activeDrag.startUnitPos.y,
            nextZ - activeDrag.startZ
          );
          const spentInches =
            disp3D < 0.01 || eval3D.clampedEffectiveDist < 0.01
              ? 0
              : roundCoord(eval3D.clampedEffectiveDist);

          if (disp3D < 0.01) {
            this.store.cancelGesture();
          } else if (
            !activeDrag.isActivatedUnitDrag &&
            this.callbacks.validateUnitDrop &&
            !this.callbacks.validateUnitDrop({
              unitId: activeDrag.unitId,
              x: nextX,
              y: nextY,
              z: nextZ,
              rot: this.store.getState().units[activeDrag.unitId]?.rot ?? activeDrag.startRot,
              shiftBypass: this.isShiftPressed,
            }).ok
          ) {
            this.store.cancelGesture();
          } else {
            if (activeDrag.isFreeRefereeReposition) {
              const curState = this.store.getState();
              const ruleset = this.store.getRuleset();
              const prof = this.store.findUnitProfile(activeDrag.unitId);
              const curU = curState.units[activeDrag.unitId];
              let finalX = nextX;
              let finalY = nextY;
              let finalZ = nextZ;
              if (prof && curU && this.store.getAutoSnapZ()) {
                const effH = getEffectiveSilhouetteHeight(
                  prof,
                  curU,
                  ruleset.statusFlags
                );
                const blockers = isUnitNonBlocking(curU, ruleset.statusFlags)
                  ? []
                  : this.store.getActiveUnitFootprints(activeDrag.unitId);
                const safePose = resolveSafeLedgeOrDisplacementLanding({
                  preferredPos: { x: nextX, y: nextY },
                  preferredZ: nextZ,
                  rot: curU.rot,
                  base: prof.base,
                  effHeight: effH,
                  terrain: curState.terrain,
                  movementRules: ruleset.movement,
                  blockers,
                  board: curState.board,
                  fallbackPos: {
                    x: activeDrag.startUnitPos.x,
                    y: activeDrag.startUnitPos.y,
                    z: activeDrag.startZ,
                  },
                });
                finalX = roundCoord(safePose.x);
                finalY = roundCoord(safePose.y);
                finalZ = roundCoord(safePose.z);
              }
              this.store.moveUnit(activeDrag.unitId, finalX, finalY, {
                commit: false,
                z: finalZ,
                approachFrom: activeDrag.startUnitPos,
              });
              this.store.commitGesture();
            } else if (activeDrag.isActivatedUnitDrag) {
              this.store.commitActivatedUnitMove({
                unitId: activeDrag.unitId,
                x: nextX,
                y: nextY,
                z: nextZ,
                spentInches,
                usedAtDragStart: activeDrag.usedAtDragStart,
                mode: activeDrag.dragModeAtStart,
                approachFrom: activeDrag.startUnitPos,
              });
            } else {
              this.store.moveUnit(activeDrag.unitId, nextX, nextY, {
                commit: false,
                z: nextZ,
                approachFrom: activeDrag.startUnitPos,
              });
              this.store.commitGesture();
            }

            if (activeDrag.isFreeRefereeReposition) {
              this.updateCursorStyle();
              this.updateTooltip();
              this.requestRender();
              return;
            }

            let perchedFlyDrop: CompletedUnitDragEvent["perchedFlyDrop"] = null;
            const draggedProfile = this.store.findUnitProfile(activeDrag.unitId);
            const minDiveDrop =
              this.store.getRuleset().movement.divingChargeMinDropInches ?? 3.0;
            const isChargeDrag =
              activeDrag.dragModeAtStart === "charge" ||
              this.store.getState().activeActivation?.movementSlot === "charge";
            const netDropInches = roundCoord(activeDrag.startZ - nextZ);
            const effectiveFallEvents = [...eval3D.fallEvents];
            if (
              draggedProfile?.fly &&
              effectiveFallEvents.length === 0 &&
              netDropInches >= minDiveDrop - 1e-4 &&
              isChargeDrag
            ) {
              perchedFlyDrop = {
                dropInches: netDropInches,
                landingPos: { x: nextX, y: nextY },
                landingZ: nextZ,
              };
            } else if (
              !draggedProfile?.fly &&
              effectiveFallEvents.length === 0 &&
              eval3D.climbEvents.length === 0 &&
              eval3D.openClimbEvents.length === 0 &&
              netDropInches >= minDiveDrop - 1e-4 &&
              isChargeDrag
            ) {
              const bonusDiv = Math.max(
                0.1,
                this.store.getRuleset().movement.fallBonusDicePerInches ?? 3.0
              );
              effectiveFallEvents.push({
                dropInches: netDropInches,
                bonusInjuryDice: Math.floor((netDropInches + 1e-6) / bonusDiv),
                fromZ: activeDrag.startZ,
                toZ: nextZ,
                topLedgePos: {
                  x: activeDrag.startUnitPos.x,
                  y: activeDrag.startUnitPos.y,
                },
                fallLandingPos: { x: nextX, y: nextY },
                fallLandingZ: nextZ,
                spentInchesAtDrop: spentInches,
                canClimbDown: false,
              });
            }

            if (
              eval3D.climbEvents.length > 0 ||
              effectiveFallEvents.length > 0 ||
              eval3D.gapJumpEvents.length > 0 ||
              eval3D.dangerousTerrainEvents.length > 0 ||
              Boolean(perchedFlyDrop)
            ) {
              completedUnitDrag = {
                unitId: activeDrag.unitId,
                climbEvents: eval3D.climbEvents,
                openClimbEvents: eval3D.openClimbEvents,
                fallEvents: effectiveFallEvents,
                gapJumpEvents: eval3D.gapJumpEvents,
                dangerousTerrainEvents: eval3D.dangerousTerrainEvents,
                perchedFlyDrop,
                dragModeAtStart: activeDrag.dragModeAtStart,
                usedAtDragStart: activeDrag.usedAtDragStart,
                effectiveMoveCharacteristicAtStart:
                  activeDrag.effectiveMoveCharacteristicAtStart,
                shiftBypass: this.isShiftPressed,
                autoSnapZ: this.store.getAutoSnapZ(),
              };
            }
          }
        }
      }
    } else if (kind === "interrupt_move_drag") {
      this.dragState = null;
      this.callbacks.onPickCombatTarget?.({
        unitId: null,
        markerId: null,
        worldPoint: activeDrag.lastWorld,
      });
      this.updateCursorStyle();
      this.requestRender();
      return;
    } else if (kind === "pick_or_pan") {
      this.dragState = null;
      if (!shouldSuppressCanvasPickAfterDrag(activeDrag.movedPx)) {
        const dispatchLock = this.getGameplayDispatchLock();
        const sx = activeDrag.startScreenX;
        const sy = activeDrag.startScreenY;
        const world = activeDrag.startWorld;
        const pickMode = this.store.getCanvasPickMode();
        if (dispatchLock.locked && pickMode?.kind !== "los_target") {
          const pickedHit = this.hitTestEntity(world, sx, sy);
          if (pickedHit?.kind === "unit") {
            this.store.selectEntity(pickedHit, { forceFocus: true });
          }
          this.updateCursorStyle();
          this.requestRender();
          return;
        }
        if (activeDrag.mode === "pick_mode" && pickMode) {
          this.animController.snapInFlightUnitMotions();
          if (pickMode.kind === "place_scenario_marker") {
            this.callbacks.onPickPreDeployMarker?.(world);
          } else if (pickMode.kind === "deploy_unit") {
            this.callbacks.onPickDeployPoint?.(pickMode.unitId, world);
          } else if (pickMode.kind === "deploy_reinforcement") {
            this.callbacks.onPickReinforcementPoint?.(pickMode.unitId, world);
          } else if (pickMode.kind === "redeploy_point") {
            this.callbacks.onPickRedeployPoint?.(pickMode.unitId, world);
          } else {
            const pickedHit = this.hitTestEntity(world, sx, sy);
            if (pickedHit?.kind === "unit") {
              this.store.selectEntity(pickedHit, {
                forceFocus: true,
                preservePickMode: true,
              });
            }
            if (pickMode.kind === "los_target") {
              if (
                pickedHit?.kind === "unit" &&
                pickedHit.id !== pickMode.observerId
              ) {
                this.store.setLoSPair({
                  observerId: pickMode.observerId,
                  targetId: pickedHit.id,
                });
              }
              this.store.clearCanvasPickMode();
            } else if (pickMode.kind === "charge_target") {
              if (pickedHit?.kind === "unit") {
                const charger = this.store.findUnitProfile(pickMode.chargerId);
                const target = this.store.findUnitProfile(pickedHit.id);
                if (charger && target && charger.side !== target.side) {
                  this.callbacks.onPickChargeTarget?.(
                    pickMode.chargerId,
                    pickedHit.id
                  );
                }
              }
              this.store.clearCanvasPickMode();
            }
          }
        } else if (
          activeDrag.mode === "combat_target" &&
          (this.store.getCombatTargeting() ||
            this.callbacks.getCombatTargetingOverlay?.(null, world) != null)
        ) {
          const pickedHit = this.hitTestEntity(world, sx, sy);
          const pickedUnitId = pickedHit?.kind === "unit" ? pickedHit.id : null;
          let pickedMarkerId: string | null = null;
          if (!pickedUnitId) {
            const boardMarkers =
              this.store.getState().scenarioState?.scenarioMarkers ?? [];
            for (const bm of boardMarkers) {
              const hitR = Math.max(
                bm.radiusInches + 0.35,
                14 / Math.max(8, this.pxPerInch)
              );
              if (Math.hypot(world.x - bm.x, world.y - bm.y) <= hitR) {
                pickedMarkerId = bm.id;
                break;
              }
            }
          }
          if (pickedHit?.kind === "unit") {
            this.store.selectEntity(pickedHit, { forceFocus: true });
          }
          this.callbacks.onPickCombatTarget?.({
            unitId: pickedUnitId,
            markerId: pickedMarkerId,
            worldPoint: world,
          });
        }
      }
      this.updateCursorStyle();
      this.requestRender();
      return;
    } else if (kind === "scout_ghost_drag") {
      this.dragState = null;
      if (
        !activeDrag.spawnedOrMoved &&
        !activeDrag.startedFromGhost &&
        activeDrag.cycleStackedUnitOnClickId
      ) {
        const nextId = activeDrag.cycleStackedUnitOnClickId;
        const nextZ = this.store.getState().units[nextId]?.z ?? 0;
        this.xrayCycledElevatedUnitId =
          this.store.isXRayActive() && nextZ > 0.5 + 1e-4 ? nextId : null;
        this.store.selectEntity(
          { kind: "unit", id: nextId },
          { forceFocus: true }
        );
      }
    } else if (kind === "blocked_unit") {
      this.dragState = null;
    } else if (kind === "pan") {
      const wasShortLeftClick =
        activeDrag.panButton === 0 &&
        !shouldSuppressCanvasPickAfterDrag(activeDrag.movedPx ?? 0);
      const wasShortRightClick =
        activeDrag.panButton === 2 &&
        !shouldSuppressCanvasPickAfterDrag(activeDrag.movedPx ?? 0);
      const rightClickGhostId = activeDrag.rightClickScoutGhostUnitId ?? null;
      this.dragState = null;
      if (wasShortLeftClick) {
        this.store.selectEntity(null);
      } else if (wasShortRightClick) {
        if (rightClickGhostId && this.removeScoutGhost(rightClickGhostId)) {
          // Removed single parked scout ghost cleanly
        } else if (this.callbacks.onRightClickCancelStagedReinforcement?.()) {
          // Canceled staged reinforcement ghost while keeping deploy_reinforcement armed
        } else if (this.store.getCombatTargeting()) {
          this.store.clearCombatTargeting();
        } else if (this.store.getCanvasPickMode()) {
          this.store.clearCanvasPickMode();
        }
      }
    } else {
      this.dragState = null;
      this.store.commitGesture();
    }

    if (kind === "unit") {
      this.callbacks.onCanvasHoverUpdate?.({
        screenPos: this.lastCursorScreen,
        worldPos: this.lastCursorWorld,
        hoveredUnitId: this.hovered?.kind === "unit" ? this.hovered.id : null,
        activeDragGhost: null,
      });
    }
    this.updateCursorStyle();
    this.updateTooltip();
    this.requestRender();

    if (completedUnitDrag) {
      this.callbacks.onCompleteUnitDrag?.(completedUnitDrag);
    }
    } finally {
      this.isFinishingDrag = false;
    }
  }

  /* ==========================================================================
   * Hit-Testing
   * ======================================================================== */

  private hitTestSelectedPolygonVertex(
    sx: number,
    sy: number
  ): {
    entityKind: "terrain" | "dz";
    entityId: string;
    vertexIndex: number;
  } | null {
    const sel = this.store.getSelection();
    if (!sel) return null;

    if (sel.kind === "terrain") {
      const stNow = this.store.getState();
      const piece = stNow.terrain.find((t) => t.id === sel.id);
      if (!piece || isPieceEffectivelyLocked(piece, stNow)) return null;
      if (piece.compoundId && !this.store.getTerrainSinglePartEditMode()) {
        return null;
      }
      for (let i = 0; i < piece.points.length; i++) {
        const sp = this.worldToScreen(piece.points[i].x, piece.points[i].y);
        if (Math.hypot(sx - sp.x, sy - sp.y) <= VERTEX_HIT_RADIUS_PX) {
          return { entityKind: "terrain", entityId: piece.id, vertexIndex: i };
        }
      }
    } else if (sel.kind === "dz") {
      const stNow = this.store.getState();
      if (!isDzReshapeAllowed(stNow)) return null;
      const dz = stNow.deploymentZones.find((d) => d.id === sel.id);
      if (!dz) return null;
      for (let i = 0; i < dz.points.length; i++) {
        const sp = this.worldToScreen(dz.points[i].x, dz.points[i].y);
        if (Math.hypot(sx - sp.x, sy - sp.y) <= VERTEX_HIT_RADIUS_PX) {
          return { entityKind: "dz", entityId: dz.id, vertexIndex: i };
        }
      }
    }
    return null;
  }

  private getUnitsAtWorldPoint(world: Point2D): UnitProfile[] {
    const state = this.store.getState();
    const xrayActive = this.store.isXRayActive();
    if (!xrayActive) {
      this.xrayCycledElevatedUnitId = null;
    }
    const allUnits = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];
    const hits: Array<{ profile: UnitProfile; z: number; order: number }> = [];
    for (let i = 0; i < allUnits.length; i++) {
      const profile = allUnits[i];
      const uState = state.units[profile.id];
      if (!uState || isUnitStowed(uState)) continue;
      if (
        pointInBase(
          world,
          { x: uState.x, y: uState.y },
          uState.rot,
          profile.base
        )
      ) {
        hits.push({ profile, z: uState.z, order: i });
      }
    }
    return sortStackedUnitHitsForPicking(hits, xrayActive);
  }

  private hitTestEntity(
    world: Point2D,
    sx: number,
    sy: number
  ): EntitySelection {
    const state = this.store.getState();
    const xrayActive = this.store.isXRayActive();

    // 1. Units (topmost Z wins normally; in X-Ray mode lower Z <= 0.5" units win first, while still allowing intentional click-cycling)
    const unitHits = this.getUnitsAtWorldPoint(world);
    if (unitHits.length > 0) {
      if (unitHits.length >= 2) {
        const curSel = this.store.getSelection();
        if (curSel?.kind === "unit") {
          const matchedSel = unitHits.find((u) => u.id === curSel.id);
          if (matchedSel) {
            const firstHitZ = state.units[unitHits[0].id]?.z ?? 0;
            const curSelZ = state.units[matchedSel.id]?.z ?? 0;
            const preferLowerGroundInXRay =
              xrayActive &&
              firstHitZ <= 0.5 + 1e-4 &&
              curSelZ > 0.5 + 1e-4 &&
              this.xrayCycledElevatedUnitId !== matchedSel.id;
            if (!preferLowerGroundInXRay) {
              return { kind: "unit", id: matchedSel.id };
            }
          }
        }
      }
      return { kind: "unit", id: unitHits[0].id };
    }

    // 2. Scenario Markers (skip ground hit-test if actively carried on a unit base)
    const markerHitRadiusWorld = Math.max(0.75, 12 / this.pxPerInch);
    for (let i = state.scenarioMarkers.length - 1; i >= 0; i--) {
      const marker = state.scenarioMarkers[i];
      if (marker.carriedByUnitId && state.units[marker.carriedByUnitId]) {
        continue;
      }
      if (distance2D(world, { x: marker.x, y: marker.y }) <= markerHitRadiusWorld) {
        return { kind: "marker", id: marker.id };
      }
    }

    // 3. Terrain Pieces (reverse draw order)
    for (let i = state.terrain.length - 1; i >= 0; i--) {
      const piece = state.terrain[i];
      if (pointInPolygon(world, piece.points)) {
        return { kind: "terrain", id: piece.id };
      }
    }

    // 4. Deployment Zones (hit border within 9px or label badge ONLY in pure Sandbox or `terrain_review`)
    if (isDzReshapeAllowed(state)) {
      const edgeThresholdWorld = 9 / this.pxPerInch;
      for (let i = state.deploymentZones.length - 1; i >= 0; i--) {
        const dz = state.deploymentZones[i];
        if (distanceToPolygonEdges(world, dz.points) <= edgeThresholdWorld) {
          return { kind: "dz", id: dz.id };
        }
        const resolvedSc =
          this.lastResolvedDzPillScreens.get(dz.id) ??
          (() => {
            const anchor = computeDeploymentZonePillWorldAnchor(
              dz,
              state.board,
              state.terrain
            );
            return this.worldToScreen(anchor.x, anchor.y);
          })();
        if (
          Math.abs(sx - resolvedSc.x) <= 78 &&
          Math.abs(sy - resolvedSc.y) <= 14
        ) {
          return { kind: "dz", id: dz.id };
        }
      }
    }

    return null;
  }

  private updateCursorStyle(): void {
    if (this.dragState?.kind === "pan") {
      this.canvas.style.cursor = "grabbing";
      return;
    }
    if (this.isSpacePressed) {
      this.canvas.style.cursor = "grab";
      return;
    }
    if (this.dragState) {
      this.canvas.style.cursor = "grabbing";
      return;
    }
    if (this.store.getCanvasPickMode() || this.store.getCombatTargeting()) {
      this.canvas.style.cursor = "crosshair";
      return;
    }
    if (this.hoveredVertex) {
      this.canvas.style.cursor = "crosshair";
      return;
    }
    if (this.lastCursorWorld) {
      if (this.scoutGhosts.size > 0) {
        const hitScoutGhost = hitTestScoutGhosts(
          this.lastCursorWorld,
          this.scoutGhosts,
          this.store.getState(),
          this.focusedScoutGhostUnitId
        );
        if (hitScoutGhost) {
          this.canvas.style.cursor = "grab";
          return;
        }
      }
      const ghostHover = this.hitTestParkedStagedGhost(this.lastCursorWorld);
      if (ghostHover) {
        this.canvas.style.cursor =
          ghostHover.kind === "landing" ? "pointer" : "grab";
        return;
      }
    }
    if (this.hovered) {
      if (this.hovered.kind === "terrain") {
        const stNow = this.store.getState();
        const piece = stNow.terrain.find((t) => t.id === this.hovered?.id);
        this.canvas.style.cursor =
          piece && isPieceEffectivelyLocked(piece, stNow) ? "pointer" : "move";
        return;
      }
      if (this.hovered.kind === "marker") {
        const stNow = this.store.getState();
        const m = stNow.scenarioMarkers.find((item) => item.id === this.hovered?.id);
        this.canvas.style.cursor =
          stNow.scenarioState && m?.kind === "objective" ? "pointer" : "move";
        return;
      }
      if (this.hovered.kind === "dz" && this.store.getState().scenarioState) {
        this.canvas.style.cursor = "default";
        return;
      }
      if (this.hovered.kind === "unit" && !this.canDragUnit(this.hovered.id)) {
        this.canvas.style.cursor = this.callbacks.isScoutModeEligible?.()
          ? "grab"
          : "pointer";
        return;
      }
      this.canvas.style.cursor = "move";
      return;
    }
    this.canvas.style.cursor = "default";
  }

  private emitTelemetry(): void {
    if (!this.callbacks.onTelemetry) return;
    const board = this.store.getState().board;
    const w = this.lastCursorWorld;
    const inBounds = Boolean(
      w && w.x >= 0 && w.x <= board.width && w.y >= 0 && w.y <= board.height
    );
    this.callbacks.onTelemetry({
      cursorWorld: w,
      inBounds,
      zoomPercent: this.getZoomPercent(),
    });
  }

  /* ==========================================================================
   * Hover Tooltip
   * ======================================================================== */

  private hideTooltip(): void {
    this.tooltipEl.classList.add("hidden");
  }

  private updateTooltip(): void {
    if (
      this.dragState ||
      !this.hovered ||
      !this.lastCursorScreen ||
      this.store.getCombatTargeting()
    ) {
      this.hideTooltip();
      return;
    }

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    let html = "";

    if (this.hovered.kind === "unit") {
      const profile = this.store.findUnitProfile(this.hovered.id);
      const uState = state.units[this.hovered.id];
      if (!profile || !uState || isUnitStowed(uState)) {
        this.hideTooltip();
        return;
      }
      const effHeight = getEffectiveSilhouetteHeight(
        profile,
        uState,
        ruleset.statusFlags
      );
      const isHalved = Math.abs(effHeight - profile.silhouetteHeight) > 1e-4;
      const sideBadge =
        profile.side === "south"
          ? `<span class="tt-pill tt-south">SOUTH</span>`
          : `<span class="tt-pill tt-north">NORTH</span>`;
      const auraSummary =
        profile.auras.length > 0
          ? `<div class="tt-row">Auras: <strong>${profile.auras
              .map((a) => {
                const defaultLabel = `${a.radiusInches}" Aura`;
                return a.label && a.label !== defaultLabel
                  ? `${a.radiusInches}" (${escapeHtml(a.label)})`
                  : `${a.radiusInches}"`;
              })
              .join(", ")}</strong> (base-edge)</div>`
          : "";
      const typeLabel = (profile.unitTypeLabel ?? profile.unitType ?? "").trim();
      const showTypeRow =
        Boolean(typeLabel) &&
        typeLabel !== "Trooper" &&
        typeLabel.toLowerCase() !== profile.name.trim().toLowerCase();
      const typeRow = showTypeRow
        ? `<div class="tt-row tt-muted">${escapeHtml(typeLabel)}</div>`
        : "";

      const activeMarkerBits = ruleset.markerTypes
        .filter((m) => (uState.markers[m.id] ?? 0) > 0)
        .map(
          (m) =>
            `<span style="color:${escapeHtml(m.color)};font-weight:700">${escapeHtml(
              m.label
            )}: ${uState.markers[m.id]}</span>`
        );
      const markerRow =
        activeMarkerBits.length > 0
          ? `<div class="tt-row">Markers: ${activeMarkerBits.join(" • ")}</div>`
          : "";

      const activeFlagLabels = uState.flags.map((fid) => {
        const def = ruleset.statusFlags.find((f) => f.id === fid);
        return def ? def.label : fid;
      });
      const flagRow =
        activeFlagLabels.length > 0
          ? `<div class="tt-row">Status: <strong>${escapeHtml(
              activeFlagLabels.join(", ")
            )}</strong></div>`
          : "";

      html = `
        <div class="tt-head">
          <strong>[${escapeHtml(profile.code)}] ${escapeHtml(profile.name)}</strong>
          ${sideBadge}
        </div>
        ${typeRow}
        <div class="tt-row">Base: <strong>${escapeHtml(
          formatBaseLabel(profile.base)
        )}</strong> • Silhouette: <strong>${effHeight}"${
          isHalved ? ` (½ of ${profile.silhouetteHeight}")` : ""
        }</strong></div>
        <div class="tt-row">Move: <strong>${profile.move}"${
          profile.fly ? " (FLY)" : ""
        }</strong> • Z: <strong>${formatSignedInches(
          uState.z
        )}</strong> • Facing: <strong>${Math.round(uState.rot)}°</strong></div>
        ${markerRow}
        ${flagRow}
        ${auraSummary}
      `;
    } else if (this.hovered.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === this.hovered?.id);
      if (!piece) {
        this.hideTooltip();
        return;
      }
      const labelMode = this.store.getLabelMode();
      const displayLabel = formatTerrainDisplayName(piece.label, labelMode);
      const displayCompoundLabel = piece.compoundLabel
        ? formatTerrainDisplayName(piece.compoundLabel, labelMode)
        : piece.compoundId ?? "";
      const effectivelyLocked = isPieceEffectivelyLocked(piece, state);
      const lockBadge = effectivelyLocked
        ? `<span class="tt-pill tt-locked">LOCKED</span>`
        : `<span class="tt-pill">UNLOCKED</span>`;
      const showDebugTags = Boolean(
        this.callbacks.isSpawnerOpen?.() ||
          this.store.getRefereeOverride() ||
          this.store.getTerrainSinglePartEditMode()
      );
      const formattedTags = formatTerrainTagsForDisplay(piece.tags, {
        includeInternal: showDebugTags,
      });
      const tagsText =
        formattedTags.length > 0 ? formattedTags.join(", ") : "None";
      const compoundRow = piece.compoundId
        ? `<div class="tt-row">Compound: <strong>${escapeHtml(
            displayCompoundLabel
          )}</strong> (${
            getCompoundGroupPieces(piece.id, state.terrain).length
          } parts • ${
            this.store.getTerrainSinglePartEditMode()
              ? "Single-Part Mode"
              : "Unified Group"
          })</div>`
        : "";
      html = `
        <div class="tt-head">
          <strong>${escapeHtml(displayLabel)}</strong>
          ${lockBadge}
        </div>
        ${compoundRow}
        <div class="tt-row">Floor Z: <strong>${formatSignedInches(piece.floorZ)}</strong> • Blocking Z: <strong>${
          piece.tags.includes("smoke") || piece.blockingZ >= 50
            ? "∞ (Infinite LoS)"
            : formatSignedInches(piece.blockingZ)
        }</strong></div>
        <div class="tt-row tt-muted">Tags: ${escapeHtml(tagsText)}</div>
      `;
    } else if (this.hovered.kind === "marker") {
      const marker = state.scenarioMarkers.find(
        (m) => m.id === this.hovered?.id
      );
      if (!marker) {
        this.hideTooltip();
        return;
      }
      const ctrlClass =
        marker.controlledBy === "south"
          ? "tt-south"
          : marker.controlledBy === "north"
          ? "tt-north"
          : "";
      const carrier = marker.carriedByUnitId
        ? this.store.findUnitProfile(marker.carriedByUnitId)
        : undefined;
      const carrierRow = carrier
        ? `<div class="tt-row">Carried by: <strong>[${escapeHtml(
            carrier.code
          )}] ${escapeHtml(carrier.name)}</strong></div>`
        : "";
      html = `
        <div class="tt-head">
          <strong>${escapeHtml(marker.label)}</strong>
          <span class="tt-pill ${ctrlClass}">${escapeHtml(
            marker.kind.toUpperCase()
          )} • ${marker.controlledBy.toUpperCase()}</span>
        </div>
        <div class="tt-row">Pos: <strong>(${marker.x.toFixed(
          1
        )}", ${marker.y.toFixed(1)}")</strong> • Z: <strong>${formatSignedInches(
          marker.z
        )}</strong></div>
        ${carrierRow}
      `;
    } else if (this.hovered.kind === "dz") {
      const dz = state.deploymentZones.find((d) => d.id === this.hovered?.id);
      if (
        !dz ||
        !shouldShowDzReshapeTooltip({
          state,
          dzPoints: dz.points,
          cursorWorld: this.lastCursorWorld,
          editTerrainActive: this.store.getTerrainSinglePartEditMode(),
          hasHoveredDzVertex: this.hoveredVertex?.entityKind === "dz",
          spawnerOpen: this.callbacks.isSpawnerOpen
            ? this.callbacks.isSpawnerOpen()
            : false,
        })
      ) {
        this.hideTooltip();
        return;
      }
      html = `
        <div class="tt-head">
          <strong>${escapeHtml(dz.label)}</strong>
          <span class="tt-pill ${dz.side === "south" ? "tt-south" : "tt-north"}">${dz.side.toUpperCase()}</span>
        </div>
        <div class="tt-row tt-muted">Click to select &amp; drag corner vertices to reshape</div>
      `;
    }

    this.tooltipEl.innerHTML = html;
    this.tooltipEl.classList.remove("hidden");

    const pad = 14;
    const tipRect = this.tooltipEl.getBoundingClientRect();
    let left = this.lastCursorScreen.x + 16;
    let top = this.lastCursorScreen.y + 16;

    if (left + tipRect.width + pad > this.cssWidth) {
      left = Math.max(pad, this.lastCursorScreen.x - tipRect.width - 16);
    }
    if (top + tipRect.height + pad > this.cssHeight) {
      top = Math.max(pad, this.lastCursorScreen.y - tipRect.height - 16);
    }

    this.tooltipEl.style.left = `${left}px`;
    this.tooltipEl.style.top = `${top}px`;
  }

  /* ==========================================================================
   * Render Pipeline
   * ======================================================================== */

  requestRender(): void {
    if (this.rafPending) return;
    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      this.render();
      return;
    }
    this.rafPending = true;
    window.requestAnimationFrame(() => {
      this.rafPending = false;
      this.render();
    });
  }

  private buildReplayStoreProxy(replayState: MatchState): EngineStore {
    const liveStore = this.store;
    const rev = -(this.replayStateVersion + 1);
    const proxy = Object.create(liveStore) as EngineStore;
    proxy.getState = () => replayState;
    proxy.findUnitProfile = (id: string) =>
      replayState.rosters.south.profiles.find((p) => p.id === id) ??
      replayState.rosters.north.profiles.find((p) => p.id === id);
    proxy.getActiveUnitFootprints = (excludeUnitId?: string) =>
      liveStore.getActiveUnitFootprints(excludeUnitId, replayState);
    proxy.getSelection = () => null;
    proxy.getCombatTargeting = () => null;
    proxy.getLoSPair = () => null;
    proxy.getStagedMove = () => null;
    proxy.getCanvasPickMode = () => null;
    proxy.getThreatMode = () => "off";
    proxy.getStateRevision = () => rev;
    return proxy;
  }

  private getRenderContext(animNowMs?: number): CanvasRenderContext {
    const isReplay = this.replayDisplayState !== null;
    const effectiveStore = isReplay
      ? this.buildReplayStoreProxy(this.replayDisplayState!)
      : this.store;
    const domTerrainTooltipActive = Boolean(
      !isReplay &&
        !this.dragState &&
        this.hovered?.kind === "terrain" &&
        this.lastCursorScreen &&
        !this.store.getCombatTargeting() &&
        !this.tooltipEl.classList.contains("hidden")
    );
    const frameNow = animNowMs ?? this.animController.now();
    return {
      store: effectiveStore,
      callbacks: this.callbacks,
      cssWidth: this.cssWidth,
      cssHeight: this.cssHeight,
      pxPerInch: this.pxPerInch,
      dragState: isReplay ? null : this.dragState,
      hovered: isReplay ? null : this.hovered,
      hoveredVertex: isReplay ? null : this.hoveredVertex,
      lastCursorWorld: isReplay ? null : this.lastCursorWorld,
      domTerrainTooltipActive,
      movementContourCache: this.movementContourCache,
      scoutGhosts:
        !isReplay && this.scoutGhosts.size > 0 ? this.scoutGhosts : undefined,
      highlightedPartnerUnitId: isReplay ? null : this.highlightedPartnerUnitId,
      highlightedPartnerAnchorUnitId: isReplay
        ? null
        : this.highlightedPartnerAnchorUnitId,
      getVisualUnitPose: (unitId: string, logicalPose: Point3D) =>
        this.animController.getVisualUnitPose(unitId, logicalPose, frameNow),
      worldToScreen: (wx: number, wy: number) => this.worldToScreen(wx, wy),
      screenToWorld: (sx: number, sy: number) => this.screenToWorld(sx, sy),
    };
  }

  private render(): void {
    const ctx = this.ctx;
    const isReplay = this.replayDisplayState !== null;
    const state = this.replayDisplayState ?? this.store.getState();
    const selection = isReplay ? null : this.store.getSelection();
    const animNowMs = this.animController.now();
    const activeAnimations =
      this.animController.getActiveAnimationsSnapshot(animNowMs);
    const rc = this.getRenderContext(animNowMs);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Background table void
    ctx.fillStyle = "#0b0d10";
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    // 2. Board surface, 1"/6" grid, and 4-edge coordinate labels
    drawBoardAndGrid(rc, ctx, state.board.width, state.board.height);

    // 3. Deployment Zones
    for (const dz of state.deploymentZones) {
      const isSelected = selection?.kind === "dz" && selection.id === dz.id;
      const isHovered =
        this.hovered?.kind === "dz" && this.hovered.id === dz.id;
      drawDeploymentZone(rc, ctx, dz, isSelected, isHovered);
    }

    // 4. Terrain Polygons (+ Compound Unified Group Badges & X-Ray Elevation Overlay)
    const xray = this.store.isXRayActive();
    const labelMode = this.store.getLabelMode();
    const editTerrainMode = isTerrainEditModeActive(state);
    const singlePartMode = this.store.getTerrainSinglePartEditMode();
    const selectedTerrainPiece =
      selection?.kind === "terrain"
        ? state.terrain.find((t) => t.id === selection.id)
        : undefined;
    const hoveredTerrainPiece =
      this.hovered?.kind === "terrain"
        ? state.terrain.find((t) => t.id === this.hovered?.id)
        : undefined;
    const selectedCompoundId =
      !singlePartMode && selectedTerrainPiece?.compoundId
        ? selectedTerrainPiece.compoundId
        : null;
    const hoveredCompoundId =
      !singlePartMode && hoveredTerrainPiece?.compoundId
        ? hoveredTerrainPiece.compoundId
        : null;

    // 6.5" local spotlight anchors around actively dragged, acting, selected, or hovered units
    const spotlightWorldCenters: Point2D[] = [];
    const pushUnitSpotlight = (uid?: string | null): void => {
      if (!uid) return;
      const us = state.units[uid];
      if (us) {
        spotlightWorldCenters.push({ x: us.x, y: us.y });
      }
    };
    if (this.dragState?.kind === "unit") {
      pushUnitSpotlight(this.dragState.unitId);
      spotlightWorldCenters.push({
        x: this.dragState.desiredPos.x,
        y: this.dragState.desiredPos.y,
      });
    } else {
      const parkedSpot = this.store.getStagedMove();
      if (parkedSpot) {
        pushUnitSpotlight(parkedSpot.unitId);
        spotlightWorldCenters.push({
          x: parkedSpot.desiredPos.x,
          y: parkedSpot.desiredPos.y,
        });
      }
    }
    const hoveredUnitIdForBotCheck =
      this.hovered?.kind === "unit" ? this.hovered.id : null;
    const suppressBotSpotlights = shouldSuppressActiveBotHumanOverlays(
      state,
      this.store.getRefereeOverride(),
      hoveredUnitIdForBotCheck
    );
    if (state.activeActivation && !suppressBotSpotlights) {
      pushUnitSpotlight(state.activeActivation.unitId);
      pushUnitSpotlight(state.activeActivation.fireteamPartnerId);
    }
    if (selection?.kind === "unit") {
      pushUnitSpotlight(selection.id);
    }
    if (this.hovered?.kind === "unit") {
      pushUnitSpotlight(this.hovered.id);
    }
    if (this.highlightedPartnerUnitId) {
      pushUnitSpotlight(this.highlightedPartnerUnitId);
    }

    const floorPillIds = selectRepresentativeFloorPillIds(state.terrain);
    const scenarioOverlay = isReplay
      ? null
      : this.callbacks.getScenarioOverlay?.(this.lastCursorWorld) ?? null;

    // Shared per-frame screen-space badge collision registry across `⊕ OBJ`, `Z +X"`, apertures, and `⬇ UNDER Z 0"`
    const frameBadgeBoxes: ScreenBadgeBox[] = [];
    const resolvedObjectiveMedallions = resolveFrameObjectiveMedallions(
      rc,
      ctx,
      state,
      scenarioOverlay,
      frameBadgeBoxes
    );
    const renderPiece = (piece: (typeof state.terrain)[number]): void => {
      const isSelected =
        (selection?.kind === "terrain" && selection.id === piece.id) ||
        Boolean(selectedCompoundId && piece.compoundId === selectedCompoundId);
      const isHovered =
        (this.hovered?.kind === "terrain" && this.hovered.id === piece.id) ||
        Boolean(hoveredCompoundId && piece.compoundId === hoveredCompoundId);
      drawTerrainPiece(
        rc,
        ctx,
        piece,
        isSelected,
        isHovered,
        xray,
        singlePartMode,
        state.terrain,
        labelMode,
        editTerrainMode,
        state
      );
    };

    // Layer 4a–4c: Elevation-interleaved terrain polygons + Objective `( + )` floor reticles at standable `objFloorZ`
    // (Walkable floors/plazas/hills with topZ <= objFloorZ -> Objective floor reticle -> taller walls/pillars/lofts/bridges -> smoke)
    const terrainDrawOrder = planTerrainAndObjectiveDrawOrder(
      state.terrain,
      state.scenarioMarkers,
      state.units,
      this.store.getRuleset().movement.impassableTag || "impassable"
    );
    for (const item of terrainDrawOrder) {
      if (item.kind === "terrain") {
        renderPiece(item.piece);
        if (xray && !item.piece.tags.includes("smoke")) {
          drawXRayWalkableDeckTint(rc, ctx, item.piece, state.terrain);
        }
      } else {
        const marker = item.marker;
        const isSelected =
          selection?.kind === "marker" && selection.id === marker.id;
        const isHovered =
          this.hovered?.kind === "marker" && this.hovered.id === marker.id;
        const matchedObj = scenarioOverlay?.objectives.find(
          (obj) =>
            obj.objectiveId === marker.id ||
            distance2D(obj.center, { x: marker.x, y: marker.y }) <= 0.75
        );
        drawObjectiveFloorReticle(rc, ctx, marker, isSelected, isHovered, {
          controlledByOverride: matchedObj?.controlledBy,
        });
      }
    }

    // Layer 4d (X-Ray geometry): Open-ledge drop-off rims & ladder fills strictly BEFORE unified post-terrain pill pass
    const xrayClimbPillSegments = xray
      ? drawXRayLedgeRimsAndLadderSurfaces(rc, ctx, state.terrain)
      : null;

    // Layer 4e: Unified Post-Terrain Pill Pass (ALL `Z`, `LADDER`/`RAMP`, `BREACH`/`WIN`/`DOOR`, `SHEER`, and climb pills
    // flush strictly AFTER all terrain polygons, wall outlines, blocking pillars, Objective floor reticles, and aperture ticks)
    if (!xray && !singlePartMode) {
      drawNormalTerrainMicroBadges(
        rc,
        ctx,
        state.terrain,
        floorPillIds,
        selection?.kind === "terrain" ? selection.id : null,
        this.hovered?.kind === "terrain" ? this.hovered.id : null,
        selectedCompoundId,
        hoveredCompoundId,
        labelMode,
        editTerrainMode,
        spotlightWorldCenters,
        frameBadgeBoxes
      );
    }

    if (xray) {
      drawXRayTerrainPills(
        rc,
        ctx,
        state.terrain,
        floorPillIds,
        frameBadgeBoxes,
        undefined,
        xrayClimbPillSegments ?? undefined
      );
    }

    if (!singlePartMode) {
      drawCompoundTerrainGroupBadges(
        rc,
        ctx,
        state.terrain,
        selectedCompoundId,
        hoveredCompoundId,
        xray,
        labelMode,
        editTerrainMode
      );
    }

    // 4.85. Rules-Agnostic Scenario Terrain Badges (e.g. pit sample counts / status)
    drawScenarioTerrainBadges(rc, ctx, state, frameBadgeBoxes);

    // 4.9. Scenario Underlay (Infiltrator +6" Guide Lines, Legal Zones, Exclusion Discs & Objective Control Rings)
    if (scenarioOverlay) {
      drawScenarioOverlayUnderlay(rc, ctx, scenarioOverlay, frameBadgeBoxes);
    }

    // 4.95. Deployment Zone Pills (rendered ABOVE terrain fills/outlines & nudged clear of DZ terrain)
    this.lastResolvedDzPillScreens = drawDeploymentZonePills(
      rc,
      ctx,
      state,
      selection?.kind === "dz" ? selection.id : null,
      this.hovered?.kind === "dz" ? this.hovered.id : null,
      frameBadgeBoxes
    );

    // 5. Dynamic Base-Edge Aura Rings (beneath tokens for clean readability)
    drawDynamicAuras(rc, ctx, frameBadgeBoxes);

    // 5.5. Prepare Active Unit Drag or Parked Staged Ghost 3D Evaluation (memoized at 60fps!)
    let activeDragVisuals: ActiveUnitDragVisuals | null = null;

    if (
      !isReplay &&
      this.dragState?.kind === "unit" &&
      this.dragState.moved &&
      (this.dragState.waypoints.length > 0 ||
        distance2D(this.dragState.startUnitPos, this.dragState.desiredPos) >=
          0.02)
    ) {
      const profile = this.store.findUnitProfile(this.dragState.unitId);
      const uState = state.units[this.dragState.unitId];
      const eval3D = this.computeActiveDragEvaluation();
      if (profile && uState && eval3D) {
        const rawPoints: Point2D[] = [
          this.dragState.startUnitPos,
          ...this.dragState.waypoints,
          this.dragState.desiredPos,
        ];
        const moveCapMode = this.store.getMoveCapMode();
        const isActiveUnit = this.dragState.isActivatedUnitDrag;
        const shiftBypass =
          !this.dragState.isStagedDrag &&
          (isActiveUnit || moveCapMode === "clamp") &&
          this.isShiftPressed;
        const virtualCurrentState = this.dragState.isStagedDrag
          ? {
              ...uState,
              x: roundCoord(eval3D.landingPos.x),
              y: roundCoord(eval3D.landingPos.y),
              z: roundCoord(eval3D.landingZ),
              rot: this.dragState.desiredRot,
            }
          : uState;
        const scoutPos =
          eval3D.overshootPath.length >= 2
            ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
            : this.dragState.desiredPos;

        activeDragVisuals = {
          profile,
          currentState: virtualCurrentState,
          startPos: this.dragState.startUnitPos,
          startZ: this.dragState.startZ,
          startRot: this.dragState.startRot,
          startedEngaged: this.dragState.startedEngaged,
          initialEngagedEnemyIds: this.dragState.initialEngagedEnemyIds,
          waypoints: this.dragState.waypoints,
          desiredPos: this.dragState.desiredPos,
          rawPoints,
          eval3D,
          maxMove: this.dragState.remainingAtDragStart,
          modeLabel: this.dragState.modeLabelAtStart,
          dragModeAtStart: this.dragState.dragModeAtStart,
          exemptEnemyTargetIds: this.dragState.exemptEnemyTargetIdsAtStart,
          suppressFreeStrikes: this.dragState.suppressFreeStrikesAtStart,
          requireEndDisengaged: this.dragState.requireEndDisengagedAtStart,
          isActivelyClamped: eval3D.isClamped,
          shiftBypass,
          isStagedPreview: this.dragState.isStagedDrag,
          isParked: false,
          awaitingDashUnlock: Boolean(
            this.dragState.startedFromParkedGhost &&
              this.store.getStagedMove()?.awaitingDashUnlock
          ),
          combinedMoveDashInches: this.dragState.combinedMoveDashInches,
          scoutPos,
          scoutZ: eval3D.desiredEndZ,
        };
      }
    } else if (!isReplay && this.dragState?.kind !== "unit") {
      const parked = this.store.getStagedMove();
      if (parked) {
        const profile = this.store.findUnitProfile(parked.unitId);
        const uState = state.units[parked.unitId];
        const eval3D = this.getMemoizedStagedEvaluation(parked);
        if (profile && uState && eval3D) {
          const rawPoints: Point2D[] = [
            parked.startPos,
            ...parked.waypoints,
            parked.desiredPos,
          ];
          const scoutPos =
            eval3D.overshootPath.length >= 2
              ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
              : parked.desiredPos;
          const virtualCurrentState = {
            ...uState,
            x: roundCoord(eval3D.landingPos.x),
            y: roundCoord(eval3D.landingPos.y),
            z: roundCoord(eval3D.landingZ),
            rot: parked.desiredRot,
          };
          activeDragVisuals = {
            profile,
            currentState: virtualCurrentState,
            startPos: parked.startPos,
            startZ: parked.startZ,
            startRot: parked.startRot,
            startedEngaged: parked.startedEngaged,
            initialEngagedEnemyIds: parked.initialEngagedEnemyIds,
            waypoints: parked.waypoints,
            desiredPos: parked.desiredPos,
            rawPoints,
            eval3D,
            maxMove: parked.awaitingDashUnlock ? 0 : parked.maxMoveInches,
            modeLabel: parked.modeLabel,
            dragModeAtStart: parked.dragMode,
            exemptEnemyTargetIds: parked.exemptEnemyTargetIds,
            suppressFreeStrikes: parked.suppressFreeStrikes,
            requireEndDisengaged: parked.requireEndDisengaged,
            isActivelyClamped: eval3D.isClamped,
            shiftBypass: false,
            isStagedPreview: true,
            isParked: true,
            awaitingDashUnlock: Boolean(parked.awaitingDashUnlock),
            combinedMoveDashInches: parked.combinedMoveDashInches,
            scoutPos,
            scoutZ: eval3D.desiredEndZ,
          };
        }
      }
    }

    // 5.54. 2.5D LoS-True Threat Visibility Wash (`Selected` or `All`, memoized offscreen bitmap)
    if (!isReplay) {
      drawThreatVisibilityUnderlay(rc, ctx, this.threatWashCache, activeDragVisuals);

      // 5.55. Two-Tone Move / Dash Contours (suppressed while aiming, pending reaction, or Showcase Auto-Play)
      const suppressMovementRings =
        Boolean(this.store.getCombatTargeting()) ||
        Boolean(state.pendingReaction) ||
        Boolean(this.callbacks.shouldSuppressMovementRings?.());
      if (!suppressMovementRings) {
        drawMovementAndThreatContours(rc, ctx, activeDragVisuals);
        drawDynamicFirstMovementRing(
          rc,
          ctx,
          this.movementContourCache,
          activeDragVisuals
        );
      }
    }

    // 5.6. 1" Melee Engagement Rings (beneath tokens)
    drawMeleeRingsUnderlay(rc, ctx, activeDragVisuals);

    // 6. Scenario Markers (on ground; carried markers render as carrier tether badges on their carrier unit)
    for (const marker of state.scenarioMarkers) {
      if (marker.carriedByUnitId && state.units[marker.carriedByUnitId]) {
        continue;
      }
      const isSelected =
        selection?.kind === "marker" && selection.id === marker.id;
      const isHovered =
        this.hovered?.kind === "marker" && this.hovered.id === marker.id;
      const handledByScenarioOverlay = Boolean(
        marker.kind === "objective" &&
          scenarioOverlay?.objectives.some(
            (obj) =>
              obj.objectiveId === marker.id ||
              distance2D(obj.center, { x: marker.x, y: marker.y }) <= 0.75
          )
      );
      drawScenarioMarker(
        rc,
        ctx,
        marker,
        isSelected,
        isHovered,
        handledByScenarioOverlay,
        resolvedObjectiveMedallions.get(`marker:${marker.id}`),
        { skipObjectiveFloorReticle: marker.kind === "objective" }
      );
    }

    // 6.1. Rules-Agnostic Scenario Board Markers (dropped tokens / caches / reliquaries)
    drawScenarioBoardMarkers(rc, ctx, state);

    // 7. Active Token Drag Ghost, Multi-Segment Path & Forward Overshoot Ghost (behind live token)
    if (activeDragVisuals) {
      drawUnitDragUnderlay(rc, ctx, activeDragVisuals);
    }

    // 7.5. Transient Ground Decal Bucket (`ground_decal`: above terrain floors, below unit tokens)
    if (activeAnimations.length > 0) {
      drawGroundDecalAnimations(rc, ctx, activeAnimations, animNowMs);
    }

    // 8. Unit Tokens (sorted ascending by Z normally; in X-Ray mode blurred elevated units draw beneath razor-sharp ground/focused units)
    const sortedUnits = renderSortedUnitTokens(rc, ctx, state, selection, xray);
    // 8.1. Under-Deck X-Ray Ghost Rings & Stacked Underpass Callouts (always visible even when Tab X-Ray is OFF)
    drawUnderDeckUnitCues(rc, 
      ctx,
      sortedUnits,
      selection,
      activeDragVisuals,
      frameBadgeBoxes
    );

    // 8.15. Transient Over-Unit FX Bucket (`over_unit_fx`: above unit tokens & roofs, strictly below screen-space pills & DOM overlays)
    if (activeAnimations.length > 0) {
      drawOverUnitFxAnimations(rc, ctx, activeAnimations, animNowMs);
    }

    // 8.25. High-Visibility ⚔ Melee Engagement Tethers (above tokens so 0.00" contact badges stay crisp)
    drawMeleeEngagementTethers(rc, ctx, activeDragVisuals);

    // 8.28. Transient UI-Hover Partner Locator Halo, Rim Cue & Anchor->Partner Tether
    if (!isReplay && this.highlightedPartnerUnitId) {
      drawHighlightedPartnerLocator(rc, ctx);
    }

    // 8.35. Live Drag Tactical Cues (🔗 Aura Snap Tethers & 💀 Free-Strike Skulls)
    if (activeDragVisuals) {
      drawActiveDragTacticalCues(rc, ctx, activeDragVisuals);
    }

    // 8.45. Live Cover-Hug Placement & Targeting Arcs + Shield Pips (<=0.5" qualifying terrain)
    drawCoverHugFeedback(rc, ctx, activeDragVisuals);

    // 8.5. Live Two-Token 2D/3D Range & 2.5D Vertical LoS Ray Overlay
    drawLoSOverlay(rc, ctx, Boolean(activeDragVisuals));

    // 8.55. Live Two-Stage Ranged Sightlines (`Move LoS (L)`, memoized at 60fps)
    if (activeDragVisuals) {
      const moveLoS = this.getMemoizedMoveLoS(activeDragVisuals);
      if (moveLoS) {
        drawMoveLoSSightlines(rc, ctx, moveLoS);
      }
    }

    // 8.56. 2.5D LoS Threat Sightlines (`Selected` outgoing / `All` live incoming overwatch)
    if (!isReplay) {
      drawThreatSightlinesOverlay(rc, ctx, activeDragVisuals);
    }

    // 8.6. Active XCOM Combat Targeting Ray & BLAST Splash Overlay
    if (
      !isReplay &&
      !activeDragVisuals &&
      (this.store.getCombatTargeting() ||
        this.callbacks.getCombatTargetingOverlay?.(
          this.hovered?.kind === "unit" ? this.hovered.id : null,
          this.lastCursorWorld
        ) != null)
    ) {
      drawCombatTargetingOverlay(rc, ctx);
    }

    // 8.65. Memoized Pending Sparring Bot Preview Overlay (read-only O(1) cache, never runs bot search per frame)
    if (!isReplay && !activeDragVisuals) {
      const botPreview = this.callbacks.getBotPreviewOverlay?.() ?? null;
      if (botPreview) {
        drawBotPreviewOverlay(rc, ctx, botPreview);
      }
    }

    // 8.7. Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`) Ghosts & Focus-Gated Sightlines
    if (!isReplay && this.scoutGhosts.size > 0) {
      const scoutOverlay =
        this.callbacks.getScoutCanvasOverlay?.({
          ghosts: this.scoutGhosts,
          focusedUnitId: this.focusedScoutGhostUnitId,
          hoveredTargetUnitId: this.hoveredScoutTargetUnitId,
        }) ?? null;
      if (scoutOverlay) {
        drawScoutGhostsOverlay(rc, ctx, scoutOverlay, frameBadgeBoxes);
      }
    }

    // 9. Live Drag Ruler Distance Pill (on top of tokens so never obscured)
    if (activeDragVisuals) {
      drawUnitDragDistanceBadge(rc, ctx, activeDragVisuals);
    }

    // 9.5. Scenario Top Badges, Exclusion Rim Badges & Deployment Ghost Preview
    if (scenarioOverlay) {
      drawScenarioOverlayTop(
        rc,
        ctx,
        scenarioOverlay,
        resolvedObjectiveMedallions,
        frameBadgeBoxes
      );
    }

    // 9.6. Active Redeploy Range Ring & Placement Ghost (suppressed during showcase/Clean HUD or replay)
    const suppressRedeployOverlay =
      this.isReplayDisplayActive() ||
      Boolean(this.callbacks.shouldSuppressRedeployOverlay?.()) ||
      Boolean(this.callbacks.shouldSuppressMovementRings?.());
    const redeployOverlay =
      !suppressRedeployOverlay &&
      this.store.getCanvasPickMode()?.kind === "redeploy_point"
        ? this.callbacks.getRedeployOverlay?.(this.lastCursorWorld) ?? null
        : null;
    if (redeployOverlay) {
      drawRedeployOverlay(rc, ctx, redeployOverlay);
    }

    // 10. Polygon Vertex Handles for Selected Editable Polygon
    if (!isReplay && selection?.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === selection.id);
      if (
        piece &&
        !isPieceEffectivelyLocked(piece, state) &&
        (!piece.compoundId || this.store.getTerrainSinglePartEditMode())
      ) {
        drawPolygonVertexHandles(rc, ctx, piece.points, "terrain", piece.id);
      }
    } else if (selection?.kind === "dz" && isDzReshapeAllowed(state)) {
      const dz = state.deploymentZones.find((d) => d.id === selection.id);
      if (dz) {
        drawPolygonVertexHandles(rc, ctx, dz.points, "dz", dz.id);
      }
    }

    // 11. Tactical X-Ray HUD Indicator Banner
    if (xray) {
      drawXRayHudBanner(rc, ctx);
    }

    ctx.restore();
  }
}

export * from "./canvas/canvasTheme";
export * from "./canvas/canvasAnimations";
export * from "./canvas/drawAnimations";
export * from "./canvas/canvasTypes";
export * from "./canvas/drawTerrain";
export * from "./canvas/drawUnits";
export * from "./canvas/drawOverlays";
export type { BaseShape } from "./types";
