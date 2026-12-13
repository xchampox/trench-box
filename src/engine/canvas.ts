import {
  computeLoS25D,
  computeMeleeEngagements,
  computeTerrainPiecesCentroid,
  computeUnitCoverHugContacts,
  distance2D,
  distanceToPolygonEdges,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  type EvaluatedMovePath3D,
  formatBaseLabel,
  getBaseRadiiInches,
  getCompoundGroupPieces,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  isUnitUnderOverhangingDeck,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInBase,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "./geometry";
import type { EngineStore } from "./state";
import type {
  ActiveDragAllowanceMode,
  BaseShape,
  CanvasLabelMode,
  ClimbEvent,
  DangerousTerrainEvent,
  DeploymentZone,
  EntitySelection,
  FallEvent,
  GapJumpEvent,
  MatchState,
  Point2D,
  ScenarioCanvasOverlaySpec,
  ScenarioMarker,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitSpatialOverlaySpec,
  UnitState,
} from "./types";

export interface ViewportTelemetry {
  cursorWorld: Point2D | null;
  inBounds: boolean;
  zoomPercent: number;
}

export interface CompletedUnitDragEvent {
  unitId: string;
  climbEvents: ClimbEvent[];
  openClimbEvents: ClimbEvent[];
  fallEvents: FallEvent[];
  gapJumpEvents: GapJumpEvent[];
  dangerousTerrainEvents: DangerousTerrainEvent[];
  perchedFlyDrop?: {
    dropInches: number;
    landingPos: Point2D;
    landingZ: number;
  } | null;
  dragModeAtStart: ActiveDragAllowanceMode;
  usedAtDragStart: number;
  effectiveMoveCharacteristicAtStart: number;
  shiftBypass: boolean;
  autoSnapZ: boolean;
}

export interface CombatCanvasBadge {
  text: string;
  tone: "neutral" | "good" | "warn" | "bad";
}

export interface CombatCanvasOverlaySpec {
  attackerId: string;
  fromWorld: Point2D;
  toWorld: Point2D;
  legal: boolean;
  lineTone: "clear" | "cover" | "blocked" | "melee";
  maxRangeInches?: number | null;
  badges: CombatCanvasBadge[];
  blastCircle?: {
    center: Point2D;
    radiusInches: number;
    enemyUnitIds: string[];
    friendlySplashUnitIds: string[];
    meleeChainFriendlyUnitIds: string[];
  } | null;
}

export interface BattlefieldCanvasCallbacks {
  onTelemetry?: (telemetry: ViewportTelemetry) => void;
  onStartDrag?: () => void;
  onCompleteUnitDrag?: (event: CompletedUnitDragEvent) => void;
  getUnitOverlaySpec?: (unitId: string) => UnitSpatialOverlaySpec | null;
  onPickChargeTarget?: (chargerId: string, targetId: string) => void;
  getCombatTargetingOverlay?: (
    hoveredUnitId: string | null,
    cursorWorld: Point2D | null
  ) => CombatCanvasOverlaySpec | null;
  onCombatHoverUpdate?: (info: {
    screenPos: Point2D | null;
    worldPos: Point2D | null;
    hoveredUnitId: string | null;
  }) => void;
  onPickCombatTarget?: (picked: {
    unitId: string | null;
    worldPoint: Point2D;
  }) => boolean;
  getScenarioOverlay?: (
    cursorWorld: Point2D | null
  ) => ScenarioCanvasOverlaySpec | null;
  onPickDeployPoint?: (unitId: string, worldPoint: Point2D) => boolean;
  /** Live rendered height in CSS px of any top-center HUD (`TurnHud` / phase drawers / ribbon) so camera framing keeps North DZ visible below open drawers. */
  getTopHudInsetPx?: () => number;
  validateUnitDrop?: (input: {
    unitId: string;
    x: number;
    y: number;
    z: number;
    rot: number;
    shiftBypass: boolean;
  }) => { ok: boolean; reason?: string | null };
}

type DragState =
  | {
      kind: "pan";
      pointerId: number;
      panButton: number;
      startScreenX: number;
      startScreenY: number;
      startOffsetX: number;
      startOffsetY: number;
    }
  | {
      kind: "unit";
      pointerId: number;
      unitId: string;
      grabOffsetWorld: Point2D;
      startUnitPos: Point2D;
      startZ: number;
      startRot: number;
      startedEngaged: boolean;
      initialEngagedEnemyIds: string[];
      isActivatedUnitDrag: boolean;
      forcedMoveAtStart: boolean;
      refereeOverrideAtStart: boolean;
      dragModeAtStart: ActiveDragAllowanceMode;
      usedAtDragStart: number;
      remainingAtDragStart: number;
      effectiveMoveCharacteristicAtStart: number;
      modeLabelAtStart: string;
      ignoreDifficultTerrainAtStart: boolean;
      ignoreClimbAndFallAtStart: boolean;
      suppressFreeStrikesAtStart: boolean;
      enforceEnemyEngagementBufferAtStart: boolean;
      exemptEnemyTargetIdsAtStart?: readonly string[];
      requireEndDisengagedAtStart: boolean;
      preferredTargetZ: number | null;
      cycleStackedUnitOnClickId: string | null;
      waypoints: Point2D[];
      desiredPos: Point2D;
      moved: boolean;
    }
  | {
      kind: "marker";
      pointerId: number;
      markerId: string;
      grabOffsetWorld: Point2D;
      moved: boolean;
    }
  | {
      kind: "terrain";
      pointerId: number;
      terrainId: string;
      lastWorld: Point2D;
      moved: boolean;
    }
  | {
      kind: "dz";
      pointerId: number;
      dzId: string;
      lastWorld: Point2D;
      moved: boolean;
    }
  | {
      kind: "vertex";
      pointerId: number;
      entityKind: "terrain" | "dz";
      entityId: string;
      vertexIndex: number;
      moved: boolean;
    };

interface ActiveUnitDragVisuals {
  profile: UnitProfile;
  currentState: UnitState;
  startPos: Point2D;
  startZ: number;
  startRot: number;
  startedEngaged: boolean;
  initialEngagedEnemyIds: string[];
  waypoints: Point2D[];
  desiredPos: Point2D;
  rawPoints: Point2D[];
  eval3D: EvaluatedMovePath3D;
  maxMove: number;
  modeLabel: string;
  dragModeAtStart: ActiveDragAllowanceMode;
  exemptEnemyTargetIds?: readonly string[];
  suppressFreeStrikes: boolean;
  requireEndDisengaged: boolean;
  isActivelyClamped: boolean;
  shiftBypass: boolean;
}

const BASE_PX_PER_INCH = 18;
const MIN_PX_PER_INCH = 5;
const MAX_PX_PER_INCH = 140;
const VERTEX_HANDLE_RADIUS_PX = 6;
const VERTEX_HIT_RADIUS_PX = 10;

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
  private xrayCycledElevatedUnitId: string | null = null;
  private lastWaypointTimestamp = 0;
  private rafPending = false;
  private resizeObserver: ResizeObserver;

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
      if (this.dragState?.kind === "unit" && !this.isSyncingUnitDrag) {
        this.syncDraggedUnitPosition();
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
    const boardHeight = this.store.getState().board.height;
    return {
      x: this.offsetX + wx * this.pxPerInch,
      y: this.offsetY + (boardHeight - wy) * this.pxPerInch,
    };
  }

  screenToWorld(sx: number, sy: number): Point2D {
    const boardHeight = this.store.getState().board.height;
    return {
      x: (sx - this.offsetX) / this.pxPerInch,
      y: boardHeight - (sy - this.offsetY) / this.pxPerInch,
    };
  }

  fitBoard(): void {
    const { width, height } = this.store.getState().board;
    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    const padX = 56;
    const padTop = Math.max(68, Math.ceil(topHudInset) + 26);
    const padBottom = 56;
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
    const boardHeight = this.store.getState().board.height;
    const topHudInset = Math.max(0, this.callbacks.getTopHudInsetPx?.() ?? 0);
    const centerScreenY = ( Math.min(this.cssHeight * 0.45, topHudInset) + this.cssHeight ) * 0.5;
    this.offsetX = this.cssWidth * 0.5 - wx * this.pxPerInch;
    this.offsetY = centerScreenY - (boardHeight - wy) * this.pxPerInch;
    this.emitTelemetry();
    this.requestRender();
  }

  getZoomPercent(): number {
    return Math.round((this.pxPerInch / BASE_PX_PER_INCH) * 100);
  }

  private canDragUnit(unitId: string): boolean {
    const act = this.store.getState().activeActivation;
    if (!act) return true;
    if (act.unitId === unitId) return true;
    if (act.refereeOverride) return true;
    if (this.store.getForcedMoveConfig().active) return true;
    if (this.store.getMoveCapMode() === "free") return true;
    return false;
  }

  /**
   * Rotates the currently selected entity (or hovered entity if nothing is selected)
   * by `deltaDeg` clockwise.
   */
  rotateActiveOrHovered(deltaDeg: number): boolean {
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
      this.syncDraggedUnitPosition();
      this.requestRender();
    }
  }

  isDraggingUnit(): boolean {
    return this.dragState?.kind === "unit";
  }

  popDragWaypoint(): boolean {
    if (this.dragState?.kind !== "unit") return false;
    if (this.dragState.waypoints.length === 0) return false;
    this.dragState.waypoints.pop();
    this.syncDraggedUnitPosition();
    this.requestRender();
    return true;
  }

  cancelActiveDrag(): boolean {
    if (!this.dragState) return false;
    const { pointerId, kind } = this.dragState;
    if (this.canvas.hasPointerCapture(pointerId)) {
      this.canvas.releasePointerCapture(pointerId);
    }
    this.dragState = null;
    if (kind !== "pan") {
      this.store.cancelGesture();
    }
    this.updateCursorStyle();
    this.updateTooltip();
    this.requestRender();
    return true;
  }

  /* ==========================================================================
   * Sizing & Event Wiring
   * ======================================================================== */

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
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;

        const worldBefore = this.screenToWorld(sx, sy);
        const zoomFactor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextScale = Math.max(
          MIN_PX_PER_INCH,
          Math.min(MAX_PX_PER_INCH, this.pxPerInch * zoomFactor)
        );

        const boardHeight = this.store.getState().board.height;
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
        this.emitTelemetry();
        this.requestRender();
      }
    });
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
    this.syncDraggedUnitPosition();
    this.requestRender();
  }

  /**
   * Cycles the desired target elevation (`[Alt]` mid-drag floor switcher) whenever
   * the active drag destination hovers 2+ valid stacked walkable floors (e.g. `0"`
   * under a bridge vs `+3"` on top, or `+3"` vs `+6"` under the Sniper Tower overhang).
   */
  cycleActiveDragTargetFloor(): number | null {
    if (this.dragState?.kind !== "unit") return null;
    const eval3D = this.computeActiveDragEvaluation();
    if (!eval3D || eval3D.availableTargetFloors.length < 2) return null;
    const floors = eval3D.availableTargetFloors;
    const curZ = eval3D.landingZ;
    let curIdx = floors.findIndex((f) => Math.abs(f - curZ) <= 0.2);
    if (curIdx < 0) curIdx = 0;
    const nextZ = floors[(curIdx + 1) % floors.length];
    this.dragState.preferredTargetZ = nextZ;
    this.syncDraggedUnitPosition();
    this.requestRender();
    return nextZ;
  }

  private computeActiveDragEvaluation(): EvaluatedMovePath3D | null {
    if (this.dragState?.kind !== "unit") return null;
    const profile = this.store.findUnitProfile(this.dragState.unitId);
    const uState = this.store.getState().units[this.dragState.unitId];
    if (!profile || !uState) return null;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const rawPoints: Point2D[] = [
      this.dragState.startUnitPos,
      ...this.dragState.waypoints,
      this.dragState.desiredPos,
    ];
    const isActiveUnit = this.dragState.isActivatedUnitDrag;
    const refereeOverride = this.dragState.refereeOverrideAtStart;
    const maxMove = this.dragState.remainingAtDragStart;
    const clampToMove =
      !this.dragState.forcedMoveAtStart &&
      !refereeOverride &&
      (isActiveUnit || this.store.getMoveCapMode() === "clamp") &&
      !this.isShiftPressed;

    const effHeight = getEffectiveSilhouetteHeight(
      profile,
      uState,
      ruleset.statusFlags
    );
    const blockers = isUnitNonBlocking(uState, ruleset.statusFlags)
      ? []
      : this.store.getActiveUnitFootprints(this.dragState.unitId);

    const oppSide: Side = profile.side === "south" ? "north" : "south";
    const bypassEscapeHatch = this.isShiftPressed || refereeOverride;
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
          rot: uState.rot,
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
          rot: uState.rot,
        };
        footprintReachCap = {
          startCenter: { x: pose.x, y: pose.y },
          startRot: pose.rot,
          maxReachInches: act.moveAllowanceInches,
        };
      }
    }

    return evaluateMovePath3D({
      rawPoints,
      startZ: this.dragState.startZ,
      rot: uState.rot,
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
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers,
      board: state.board,
      enemyEngagementBuffer,
      footprintReachCap,
    });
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
    if (
      e.button === 2 ||
      e.button === 1 ||
      (e.button === 0 && this.isSpacePressed)
    ) {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.dragState = {
        kind: "pan",
        pointerId: e.pointerId,
        panButton: e.button,
        startScreenX: sx,
        startScreenY: sy,
        startOffsetX: this.offsetX,
        startOffsetY: this.offsetY,
      };
      this.hideTooltip();
      this.updateCursorStyle();
      return;
    }

    if (e.button !== 0) return;

    // Alt + Left-Click on a unit sets transient 2.5D LoS Target without dragging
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
      }
      return;
    }

    // Interactive board target-picking modes (LoS Target, Charge Target, or Deploy Unit)
    const pickMode = this.store.getCanvasPickMode();
    if (pickMode) {
      if (pickMode.kind === "deploy_unit") {
        this.callbacks.onPickDeployPoint?.(pickMode.unitId, world);
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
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
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
      if (pickMode.kind === "charge_target") {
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
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
    }

    // Interactive Combat Targeting mode (Shoot / Fight / Free Strike / Torture / Offensive Spell)
    if (this.store.getCombatTargeting()) {
      const pickedHit = this.hitTestEntity(world, sx, sy);
      const pickedUnitId = pickedHit?.kind === "unit" ? pickedHit.id : null;
      if (pickedHit?.kind === "unit") {
        this.store.selectEntity(pickedHit, { forceFocus: true });
      }
      const handled = this.callbacks.onPickCombatTarget?.({
        unitId: pickedUnitId,
        worldPoint: world,
      });
      if (handled) {
        this.updateCursorStyle();
        this.requestRender();
        return;
      }
    }

    // Auto-dismiss unpinned LoS whenever clicking board entities or empty ground
    this.store.dismissUnpinnedLoS();

    // 1. Check vertex handle hit on currently selected editable polygon
    const vertexHit = this.hitTestSelectedPolygonVertex(sx, sy);
    if (vertexHit) {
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

    // 2. Hit-test entities in priority order: Unit -> Marker -> Terrain -> DZ border
    const prevSelection = this.store.getSelection();
    const hit = this.hitTestEntity(world, sx, sy);
    if (!hit) {
      this.store.selectEntity(null);
      this.updateCursorStyle();
      this.requestRender();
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

    if (hit.kind === "unit" && !this.canDragUnit(hit.id)) {
      const targetSelectId = cycleStackedUnitOnClickId ?? hit.id;
      this.store.selectEntity(
        { kind: "unit", id: targetSelectId },
        { forceFocus: true }
      );
      this.updateCursorStyle();
      this.requestRender();
      return;
    }

    this.store.selectEntity(hit, { forceFocus: true });

    if (hit.kind === "unit") {
      const u = this.store.getState().units[hit.id];
      const profile = this.store.findUnitProfile(hit.id);
      if (u && profile) {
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

        this.canvas.setPointerCapture(e.pointerId);
        this.store.beginGesture();

        // Smooth ergonomics: if actively activating, not Down, not engaged (>1"),
        // and no movement slot is chosen yet, auto-arm "move" mode on drag start.
        const forcedAtStart = this.store.getForcedMoveConfig();
        const preAct = this.store.getState().activeActivation;
        const isDownLocked =
          u.flags.includes("down") ||
          preAct?.downDecision === "pending" ||
          preAct?.downDecision === "stay_down";
        if (
          !forcedAtStart.active &&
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
          !forcedAtStart.active && actNow && actNow.unitId === hit.id
        );
        const dragModeAtStart: ActiveDragAllowanceMode =
          isActivatedUnitDrag && actNow ? actNow.activeDragMode : "move";
        const usedAtDragStart =
          isActivatedUnitDrag && actNow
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
          startedEngaged,
          initialEngagedEnemyIds,
          isActivatedUnitDrag,
          forcedMoveAtStart: forcedAtStart.active,
          refereeOverrideAtStart: Boolean(
            isActivatedUnitDrag && actNow?.refereeOverride
          ),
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
          preferredTargetZ: null,
          cycleStackedUnitOnClickId,
          waypoints: [],
          desiredPos: { x: u.x, y: u.y },
          moved: false,
        };
        this.hideTooltip();
      }
    } else if (hit.kind === "marker") {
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
    } else if (hit.kind === "terrain") {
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
    } else if (hit.kind === "dz") {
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

      if (this.dragState.kind === "pan") {
        this.offsetX =
          this.dragState.startOffsetX + (sx - this.dragState.startScreenX);
        this.offsetY =
          this.dragState.startOffsetY + (sy - this.dragState.startScreenY);
        this.lastCursorWorld = this.screenToWorld(sx, sy);
        this.emitTelemetry();
        this.requestRender();
        return;
      }

      if (this.dragState.kind === "unit") {
        const nextX = world.x + this.dragState.grabOffsetWorld.x;
        const nextY = world.y + this.dragState.grabOffsetWorld.y;
        this.dragState.desiredPos = { x: nextX, y: nextY };
        if (
          !this.dragState.moved &&
          distance2D(this.dragState.startUnitPos, { x: nextX, y: nextY }) >=
            0.02
        ) {
          this.dragState.moved = true;
        }
        if (this.dragState.moved) {
          this.syncDraggedUnitPosition();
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

    if (this.store.getCombatTargeting()) {
      this.callbacks.onCombatHoverUpdate?.({
        screenPos: this.lastCursorScreen,
        worldPos: this.lastCursorWorld,
        hoveredUnitId: this.hovered?.kind === "unit" ? this.hovered.id : null,
      });
      this.requestRender();
      return;
    }

    if (this.store.getCanvasPickMode()?.kind === "deploy_unit") {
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
    if (!this.dragState) return;
    const activeDrag = this.dragState;
    const { pointerId, kind } = activeDrag;
    if (this.canvas.hasPointerCapture(pointerId)) {
      this.canvas.releasePointerCapture(pointerId);
    }

    let completedUnitDrag: CompletedUnitDragEvent | null = null;

    if (kind === "unit") {
      const eval3D = activeDrag.moved
        ? this.computeActiveDragEvaluation()
        : null;
      // Clear dragState BEFORE committing to store so store subscribers never re-enter syncDraggedUnitPosition()
      this.dragState = null;

      if (!activeDrag.moved || !eval3D) {
        this.store.cancelGesture();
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
          if (activeDrag.isActivatedUnitDrag) {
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

          let perchedFlyDrop: CompletedUnitDragEvent["perchedFlyDrop"] = null;
          const draggedProfile = this.store.findUnitProfile(activeDrag.unitId);
          const minDiveDrop =
            this.store.getRuleset().movement.divingChargeMinDropInches ?? 3.0;
          if (
            draggedProfile?.fly &&
            eval3D.fallEvents.length === 0 &&
            activeDrag.startZ - nextZ >= minDiveDrop - 1e-4 &&
            (activeDrag.dragModeAtStart === "charge" ||
              this.store.getState().activeActivation?.movementSlot === "charge")
          ) {
            perchedFlyDrop = {
              dropInches: roundCoord(activeDrag.startZ - nextZ),
              landingPos: { x: nextX, y: nextY },
              landingZ: nextZ,
            };
          }

          if (
            eval3D.climbEvents.length > 0 ||
            eval3D.fallEvents.length > 0 ||
            eval3D.gapJumpEvents.length > 0 ||
            eval3D.dangerousTerrainEvents.length > 0 ||
            Boolean(perchedFlyDrop)
          ) {
            completedUnitDrag = {
              unitId: activeDrag.unitId,
              climbEvents: eval3D.climbEvents,
              openClimbEvents: eval3D.openClimbEvents,
              fallEvents: eval3D.fallEvents,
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
    } else {
      this.dragState = null;
      if (kind !== "pan") {
        this.store.commitGesture();
      }
    }

    this.updateCursorStyle();
    this.updateTooltip();
    this.requestRender();

    if (completedUnitDrag) {
      this.callbacks.onCompleteUnitDrag?.(completedUnitDrag);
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
      if (!uState) continue;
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
        const c = polygonCentroid(dz.points);
        const sc = this.worldToScreen(c.x, c.y);
        if (Math.abs(sx - sc.x) <= 72 && Math.abs(sy - sc.y) <= 15) {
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
        this.canvas.style.cursor = "pointer";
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
      if (!profile || !uState) {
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
      const effectivelyLocked = isPieceEffectivelyLocked(piece, state);
      const lockBadge = effectivelyLocked
        ? `<span class="tt-pill tt-locked">LOCKED</span>`
        : `<span class="tt-pill">UNLOCKED</span>`;
      const tagsText =
        piece.tags.length > 0 ? piece.tags.join(", ") : "none";
      const compoundRow = piece.compoundId
        ? `<div class="tt-row">Compound: <strong>${escapeHtml(
            piece.compoundLabel ?? piece.compoundId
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
          <strong>${escapeHtml(piece.label)}</strong>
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
      if (!isDzReshapeAllowed(state)) {
        this.hideTooltip();
        return;
      }
      const dz = state.deploymentZones.find((d) => d.id === this.hovered?.id);
      if (!dz) {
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
    this.rafPending = true;
    window.requestAnimationFrame(() => {
      this.rafPending = false;
      this.render();
    });
  }

  private render(): void {
    const ctx = this.ctx;
    const state = this.store.getState();
    const selection = this.store.getSelection();

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Background table void
    ctx.fillStyle = "#0b0d10";
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    // 2. Board surface, 1"/6" grid, and 4-edge coordinate labels
    this.drawBoardAndGrid(ctx, state.board.width, state.board.height);

    // 3. Deployment Zones
    for (const dz of state.deploymentZones) {
      const isSelected = selection?.kind === "dz" && selection.id === dz.id;
      const isHovered =
        this.hovered?.kind === "dz" && this.hovered.id === dz.id;
      this.drawDeploymentZone(ctx, dz, isSelected, isHovered);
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
    }
    if (state.activeActivation) {
      pushUnitSpotlight(state.activeActivation.unitId);
      pushUnitSpotlight(state.activeActivation.fireteamPartnerId);
    }
    if (selection?.kind === "unit") {
      pushUnitSpotlight(selection.id);
    }
    if (this.hovered?.kind === "unit") {
      pushUnitSpotlight(this.hovered.id);
    }

    const floorPillIds = selectRepresentativeFloorPillIds(state.terrain);
    const scenarioOverlay =
      this.callbacks.getScenarioOverlay?.(this.lastCursorWorld) ?? null;

    // Shared per-frame screen-space badge collision registry across `⊕ OBJ`, `Z +X"`, apertures, and `⬇ UNDER Z 0"`
    const frameBadgeBoxes: ScreenBadgeBox[] = [];
    const resolvedObjectiveMedallions = new Map<string, Point2D>();

    ctx.save();
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    if (scenarioOverlay) {
      const discRadiusPx = Math.max(10, 0.58 * this.pxPerInch);
      for (const obj of scenarioOverlay.objectives) {
        const sp = this.worldToScreen(obj.center.x, obj.center.y);
        const badgeText = formatObjectiveMedallionText({
          idOrLabel: obj.objectiveId || obj.label,
          controlledBy: obj.controlledBy,
          southCount: obj.southCount,
          northCount: obj.northCount,
        });
        const pw = ctx.measureText(badgeText).width + 12;
        const ph = 15;
        const py = sp.y + discRadiusPx + 11;
        const placed =
          placeNonOverlappingXRayBadge({
            cx: sp.x,
            cy: py,
            width: pw,
            height: ph,
            text: badgeText,
            placedBoxes: frameBadgeBoxes,
          }) ?? { x: sp.x, y: py };
        resolvedObjectiveMedallions.set(`overlay:${obj.objectiveId}`, placed);
      }
    }
    for (const marker of state.scenarioMarkers) {
      if (marker.carriedByUnitId && state.units[marker.carriedByUnitId]) {
        continue;
      }
      if (marker.kind !== "objective") continue;
      const handledByScenarioOverlay = Boolean(
        scenarioOverlay?.objectives.some(
          (obj) =>
            obj.objectiveId === marker.id ||
            distance2D(obj.center, { x: marker.x, y: marker.y }) <= 0.75
        )
      );
      if (handledByScenarioOverlay) continue;
      const sp = this.worldToScreen(marker.x, marker.y);
      const radiusPx = Math.max(10, Math.min(20, 0.55 * this.pxPerInch));
      const medallion = formatObjectiveMedallionText({
        idOrLabel: marker.label || marker.id,
        controlledBy: marker.controlledBy,
      });
      const mw = ctx.measureText(medallion).width + 12;
      const mh = 15;
      const my = sp.y + radiusPx + 11;
      const placed =
        placeNonOverlappingXRayBadge({
          cx: sp.x,
          cy: my,
          width: mw,
          height: mh,
          text: medallion,
          placedBoxes: frameBadgeBoxes,
        }) ?? { x: sp.x, y: my };
      resolvedObjectiveMedallions.set(`marker:${marker.id}`, placed);
    }
    ctx.restore();

    for (const piece of state.terrain) {
      const isSelected =
        (selection?.kind === "terrain" && selection.id === piece.id) ||
        Boolean(selectedCompoundId && piece.compoundId === selectedCompoundId);
      const isHovered =
        (this.hovered?.kind === "terrain" && this.hovered.id === piece.id) ||
        Boolean(hoveredCompoundId && piece.compoundId === hoveredCompoundId);
      this.drawTerrainPiece(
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
    }

    if (!xray && !singlePartMode) {
      this.drawNormalTerrainMicroBadges(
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

    if (!singlePartMode) {
      this.drawCompoundTerrainGroupBadges(
        ctx,
        state.terrain,
        selectedCompoundId,
        hoveredCompoundId,
        xray,
        labelMode,
        editTerrainMode
      );
    }

    if (xray) {
      this.drawXRayElevationOverlay(
        ctx,
        state.terrain,
        floorPillIds,
        frameBadgeBoxes
      );
    }

    // 4.9. Scenario Underlay (Infiltrator +6" Guide Lines & Objective Control Rings)
    if (scenarioOverlay) {
      this.drawScenarioOverlayUnderlay(ctx, scenarioOverlay);
    }

    // 5. Dynamic Base-Edge Aura Rings (beneath tokens for clean readability)
    this.drawDynamicAuras(ctx);

    // 5.5. Prepare Active Unit Drag 3D Evaluation (only while actively previewing a non-zero drag)
    let activeDragVisuals: ActiveUnitDragVisuals | null = null;

    if (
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
          (isActiveUnit || moveCapMode === "clamp") && this.isShiftPressed;

        activeDragVisuals = {
          profile,
          currentState: uState,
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
        };
      }
    }

    // 5.55. Two-Tone Move / Dash Contours & Threat (T) Rings (beneath tokens)
    this.drawMovementAndThreatContours(ctx, activeDragVisuals);

    // 5.6. 1" Melee Engagement Rings (beneath tokens)
    this.drawMeleeRingsUnderlay(ctx, activeDragVisuals);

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
      this.drawScenarioMarker(
        ctx,
        marker,
        isSelected,
        isHovered,
        handledByScenarioOverlay,
        resolvedObjectiveMedallions.get(`marker:${marker.id}`)
      );
    }

    // 7. Active Token Drag Ghost, Multi-Segment Path & Forward Overshoot Ghost (behind live token)
    if (activeDragVisuals) {
      this.drawUnitDragUnderlay(ctx, activeDragVisuals);
    }

    // 8. Unit Tokens (sorted ascending by Z normally; in X-Ray mode blurred elevated units draw beneath razor-sharp ground/focused units)
    const allUnits = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];
    const combatTargetingNow = this.store.getCombatTargeting();
    const isUnitOutOfFocus = (unitId: string, uState: UnitState): boolean => {
      const isDragged = Boolean(
        this.dragState?.kind === "unit" && this.dragState.unitId === unitId
      );
      const isHoveredNow = Boolean(
        this.hovered?.kind === "unit" && this.hovered.id === unitId
      );
      const isCombatTargetNow = Boolean(
        combatTargetingNow &&
          (isHoveredNow || combatTargetingNow.lockedTargetUnitId === unitId)
      );
      if (xray) {
        return computeXRayElevatedUnitVisualStyle({
          xrayActive: true,
          unitZ: uState.z,
          isActivelyDragged: isDragged,
          isHoveredCombatTarget: isCombatTargetNow,
          isHoveredUnit: isHoveredNow,
        }).blurred;
      }
      return computeUnderDeckUnitVisualStyle({
        xrayActive: false,
        isUnderOverhangingDeck: Boolean(
          !uState.flags.includes("ooa") &&
            isUnitUnderOverhangingDeck(
              { x: uState.x, y: uState.y },
              uState.z,
              state.terrain
            )
        ),
        isActivelyDragged: isDragged,
        isHoveredOrTargeted: isHoveredNow || isCombatTargetNow,
      }).blurred;
    };

    const sortedUnits = allUnits
      .map((profile, idx) => ({
        profile,
        uState: state.units[profile.id],
        idx,
      }))
      .filter(
        (entry): entry is { profile: UnitProfile; uState: UnitState; idx: number } =>
          Boolean(entry.uState)
      )
      .sort((a, b) => {
        const aBlur = isUnitOutOfFocus(a.profile.id, a.uState);
        const bBlur = isUnitOutOfFocus(b.profile.id, b.uState);
        if (aBlur !== bBlur) return aBlur ? -1 : 1;
        if (Math.abs(a.uState.z - b.uState.z) > 0.05) {
          return a.uState.z - b.uState.z;
        }
        return a.idx - b.idx;
      });

    for (const { profile, uState } of sortedUnits) {
      const isSelected =
        selection?.kind === "unit" && selection.id === profile.id;
      const isHovered =
        this.hovered?.kind === "unit" && this.hovered.id === profile.id;
      this.drawUnitToken(ctx, profile, uState, isSelected, isHovered);
    }

    // 8.1. Under-Deck X-Ray Ghost Rings & Stacked Underpass Callouts (always visible even when Tab X-Ray is OFF)
    this.drawUnderDeckUnitCues(
      ctx,
      sortedUnits,
      selection,
      activeDragVisuals,
      frameBadgeBoxes
    );

    // 8.25. High-Visibility ⚔ Melee Engagement Tethers (above tokens so 0.00" contact badges stay crisp)
    this.drawMeleeEngagementTethers(ctx, activeDragVisuals);

    // 8.35. Live Drag Tactical Cues (🔗 Aura Snap Tethers & 💀 Free-Strike Skulls)
    if (activeDragVisuals) {
      this.drawActiveDragTacticalCues(ctx, activeDragVisuals);
    }

    // 8.45. Live Cover-Hug Placement & Targeting Arcs + Shield Pips (<=0.5" qualifying terrain)
    this.drawCoverHugFeedback(ctx, activeDragVisuals);

    // 8.5. Live Two-Token 2D/3D Range & 2.5D Vertical LoS Ray Overlay
    this.drawLoSOverlay(ctx, Boolean(activeDragVisuals));

    // 8.6. Active XCOM Combat Targeting Ray & BLAST Splash Overlay
    if (!activeDragVisuals && this.store.getCombatTargeting()) {
      this.drawCombatTargetingOverlay(ctx);
    }

    // 9. Live Drag Ruler Distance Pill (on top of tokens so never obscured)
    if (activeDragVisuals) {
      this.drawUnitDragDistanceBadge(ctx, activeDragVisuals);
    }

    // 9.5. Scenario Top Badges & Deployment Ghost Preview
    if (scenarioOverlay) {
      this.drawScenarioOverlayTop(
        ctx,
        scenarioOverlay,
        resolvedObjectiveMedallions
      );
    }

    // 10. Polygon Vertex Handles for Selected Editable Polygon
    if (selection?.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === selection.id);
      if (
        piece &&
        !isPieceEffectivelyLocked(piece, state) &&
        (!piece.compoundId || this.store.getTerrainSinglePartEditMode())
      ) {
        this.drawPolygonVertexHandles(ctx, piece.points, "terrain", piece.id);
      }
    } else if (selection?.kind === "dz" && isDzReshapeAllowed(state)) {
      const dz = state.deploymentZones.find((d) => d.id === selection.id);
      if (dz) {
        this.drawPolygonVertexHandles(ctx, dz.points, "dz", dz.id);
      }
    }

    // 11. Tactical X-Ray HUD Indicator Banner
    if (xray) {
      this.drawXRayHudBanner(ctx);
    }

    ctx.restore();
  }

  private drawBoardAndGrid(
    ctx: CanvasRenderingContext2D,
    boardW: number,
    boardH: number
  ): void {
    const topLeft = this.worldToScreen(0, boardH); // North-West corner on screen
    const pxW = boardW * this.pxPerInch;
    const pxH = boardH * this.pxPerInch;

    // Drop shadow & grimdark tabletop mat gradient
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 8;
    const grad = ctx.createRadialGradient(
      topLeft.x + pxW * 0.5,
      topLeft.y + pxH * 0.5,
      Math.min(pxW, pxH) * 0.1,
      topLeft.x + pxW * 0.5,
      topLeft.y + pxH * 0.5,
      Math.max(pxW, pxH) * 0.75
    );
    grad.addColorStop(0, "#1a1f24");
    grad.addColorStop(1, "#12161a");
    ctx.fillStyle = grad;
    ctx.fillRect(topLeft.x, topLeft.y, pxW, pxH);
    ctx.restore();

    // 1" Subtle Minor Grid
    if (this.pxPerInch >= 8) {
      const minorAlpha = Math.min(0.075, ((this.pxPerInch - 8) / 14) * 0.075);
      ctx.strokeStyle = `rgba(220, 214, 198, ${minorAlpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < boardW; x++) {
        if (x % 6 === 0) continue;
        const sx = Math.round(topLeft.x + x * this.pxPerInch) + 0.5;
        ctx.moveTo(sx, topLeft.y);
        ctx.lineTo(sx, topLeft.y + pxH);
      }
      for (let y = 1; y < boardH; y++) {
        if (y % 6 === 0) continue;
        const sy = Math.round(topLeft.y + (boardH - y) * this.pxPerInch) + 0.5;
        ctx.moveTo(topLeft.x, sy);
        ctx.lineTo(topLeft.x + pxW, sy);
      }
      ctx.stroke();
    }

    // 6" Major Grid
    ctx.strokeStyle = "rgba(212, 168, 67, 0.17)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 6; x < boardW; x += 6) {
      const sx = Math.round(topLeft.x + x * this.pxPerInch) + 0.5;
      ctx.moveTo(sx, topLeft.y);
      ctx.lineTo(sx, topLeft.y + pxH);
    }
    for (let y = 6; y < boardH; y += 6) {
      const sy = Math.round(topLeft.y + (boardH - y) * this.pxPerInch) + 0.5;
      ctx.moveTo(topLeft.x, sy);
      ctx.lineTo(topLeft.x + pxW, sy);
    }
    ctx.stroke();

    // Subtle center crosshair
    const centerScreen = this.worldToScreen(boardW / 2, boardH / 2);
    ctx.strokeStyle = "rgba(212, 168, 67, 0.35)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(centerScreen.x - 8, centerScreen.y);
    ctx.lineTo(centerScreen.x + 8, centerScreen.y);
    ctx.moveTo(centerScreen.x, centerScreen.y - 8);
    ctx.lineTo(centerScreen.x, centerScreen.y + 8);
    ctx.stroke();

    // Board frame border
    ctx.strokeStyle = "#6e6249";
    ctx.lineWidth = 2;
    ctx.strokeRect(topLeft.x, topLeft.y, pxW, pxH);

    // Inch Coordinate Labels along all 4 board edges
    const step =
      this.pxPerInch >= 38 ? 1 : this.pxPerInch >= 20 ? 2 : 6;

    ctx.fillStyle = "#9d988c";
    ctx.strokeStyle = "#6e6249";
    ctx.lineWidth = 1;
    ctx.font = "600 11px 'Segoe UI', system-ui, sans-serif";

    // South (bottom) & North (top) X-axis labels
    ctx.textAlign = "center";
    for (let x = 0; x <= boardW; x += step) {
      const sx = topLeft.x + x * this.pxPerInch;
      const bottomY = topLeft.y + pxH;
      const topY = topLeft.y;

      ctx.beginPath();
      ctx.moveTo(sx, bottomY);
      ctx.lineTo(sx, bottomY + 5);
      ctx.moveTo(sx, topY);
      ctx.lineTo(sx, topY - 5);
      ctx.stroke();

      ctx.textBaseline = "top";
      ctx.fillText(`${x}"`, sx, bottomY + 7);
      ctx.textBaseline = "bottom";
      ctx.fillText(`${x}"`, sx, topY - 7);
    }

    // West (left) & East (right) Y-axis labels (y=0 at bottom, y=boardH at top)
    ctx.textBaseline = "middle";
    for (let y = 0; y <= boardH; y += step) {
      const sy = topLeft.y + (boardH - y) * this.pxPerInch;
      const leftX = topLeft.x;
      const rightX = topLeft.x + pxW;

      ctx.beginPath();
      ctx.moveTo(leftX, sy);
      ctx.lineTo(leftX - 5, sy);
      ctx.moveTo(rightX, sy);
      ctx.lineTo(rightX + 5, sy);
      ctx.stroke();

      ctx.textAlign = "right";
      ctx.fillText(`${y}"`, leftX - 8, sy);
      ctx.textAlign = "left";
      ctx.fillText(`${y}"`, rightX + 8, sy);
    }

    // Compass Side Labels (NORTH top, SOUTH bottom)
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";

    ctx.fillStyle = "rgba(214, 92, 102, 0.78)";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      `▲ NORTH EDGE (y = ${boardH}")`,
      topLeft.x + pxW / 2,
      topLeft.y - 24
    );

    ctx.fillStyle = "rgba(92, 190, 209, 0.82)";
    ctx.textBaseline = "top";
    ctx.fillText(
      `▼ SOUTH EDGE (y = 0")`,
      topLeft.x + pxW / 2,
      topLeft.y + pxH + 24
    );
  }

  private drawDeploymentZone(
    ctx: CanvasRenderingContext2D,
    dz: DeploymentZone,
    isSelected: boolean,
    isHovered: boolean
  ): void {
    if (dz.points.length < 3) return;
    const isSouth = dz.side === "south";

    ctx.save();
    ctx.beginPath();
    dz.points.forEach((pt, idx) => {
      const sp = this.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.closePath();

    ctx.fillStyle = isSouth
      ? "rgba(38, 118, 135, 0.13)"
      : "rgba(156, 40, 52, 0.13)";
    ctx.fill();

    ctx.setLineDash([7, 5]);
    ctx.lineWidth = isSelected ? 2.5 : isHovered ? 2 : 1.5;
    ctx.strokeStyle = isSelected
      ? "#f0c75e"
      : isSouth
      ? "rgba(84, 188, 209, 0.68)"
      : "rgba(219, 86, 98, 0.68)";
    ctx.stroke();
    ctx.setLineDash([]);

    // Label pill at centroid
    const c = polygonCentroid(dz.points);
    const sc = this.worldToScreen(c.x, c.y);
    this.drawPillLabel(
      ctx,
      sc.x,
      sc.y,
      dz.label,
      isSouth ? "rgba(17, 46, 54, 0.86)" : "rgba(58, 18, 23, 0.86)",
      isSelected
        ? "#f0c75e"
        : isSouth
        ? "rgba(84, 188, 209, 0.7)"
        : "rgba(219, 86, 98, 0.7)",
      "#e8e4da"
    );
    ctx.restore();
  }

  private drawTerrainPiece(
    ctx: CanvasRenderingContext2D,
    piece: TerrainPiece,
    isSelected: boolean,
    isHovered: boolean,
    xray = false,
    singlePartMode = false,
    allTerrain: readonly TerrainPiece[] = [],
    labelMode: CanvasLabelMode = "clean",
    editTerrainMode = true,
    state?: MatchState
  ): void {
    if (piece.points.length < 3) return;

    const palette = getTerrainVisualStyle(piece);
    const aperture = classifyMultiFloorAperturePiece(piece, allTerrain);
    const isGroundWindowUpperLintel =
      aperture?.kind === "win_ground" && aperture.isSecondaryHiddenPart;
    const isSolidSheerWall =
      (piece.partRole === "wall" || piece.tags.includes("wall")) &&
      piece.partRole !== "doorway" &&
      aperture?.kind !== "door_ground" &&
      !isGroundWindowUpperLintel;
    const isTallWallOrRoof =
      piece.blockingZ > 1.5 + 1e-4 &&
      (piece.partRole === "wall" ||
        piece.partRole === "doorway" ||
        piece.tags.includes("wall") ||
        (piece.tags.includes("impassable") &&
          piece.blockingZ > piece.floorZ + 0.5) ||
        (piece.tags.includes("impassable") && piece.floorZ >= 2.0));

    const siblingBreaches =
      piece.compoundId && !aperture
        ? allTerrain.filter(
            (other) =>
              other.id !== piece.id &&
              other.compoundId === piece.compoundId &&
              (other.partRole === "breach" ||
                other.tags.includes("aperture_breach_both"))
          )
        : [];

    const traceScreenPolygon = (): void => {
      ctx.beginPath();
      piece.points.forEach((pt, idx) => {
        const sp = this.worldToScreen(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.closePath();
    };

    ctx.save();
    traceScreenPolygon();

    if (aperture?.kind === "breach_both") {
      // Full-height un-linteled breach (`BREACH 0"&+3"`): open threshold (no solid outer box stroke!), broken jambs + chevron track
      ctx.fillStyle = xray
        ? "rgba(34, 211, 238, 0.14)"
        : "rgba(34, 211, 238, 0.08)";
      ctx.fill();
      if (isSelected || isHovered) {
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = isSelected ? 2.2 : 1.6;
        ctx.strokeStyle = isSelected ? "#f0c75e" : "#67e8f9";
        ctx.stroke();
        ctx.setLineDash([]);
      }
      this.drawTerrainSubPartDetail(ctx, piece, aperture);
      ctx.restore();
      return;
    }

    if (xray && isTallWallOrRoof) {
      // Tactical X-Ray: fade tall walls, upper lintels & solid roofs to ghostly wireframe
      ctx.fillStyle =
        aperture?.kind === "door_ground"
          ? "rgba(16, 46, 40, 0.14)"
          : "rgba(30, 41, 59, 0.16)";
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = isSelected ? 2.2 : 1.35;
      ctx.strokeStyle = isSelected
        ? "rgba(240, 199, 94, 0.72)"
        : aperture?.kind === "door_ground"
        ? "rgba(52, 211, 153, 0.45)"
        : "rgba(125, 211, 252, 0.38)";
      ctx.stroke();
      ctx.setLineDash([]);
      if (aperture?.kind === "door_ground") {
        // Keep ground-level DOOR @0" archway ticks crisp in X-Ray (pill rendered by X-Ray non-overlapping badge pass)
        this.drawTerrainSubPartDetail(ctx, piece, aperture);
      }
      ctx.restore();
      return;
    }

    if (xray && aperture?.isUpperOnly) {
      // Fade upper-floor-only `@+3"` / `@+6"` windows in Tab X-Ray so `@0"` & `0"&+3"` openings stand out
      ctx.globalAlpha *= 0.28;
    }

    ctx.fillStyle =
      aperture?.kind === "door_ground"
        ? "rgba(40, 50, 60, 0.88)"
        : isGroundWindowUpperLintel
        ? "rgba(40, 50, 60, 0.32)"
        : aperture?.kind === "win_both"
        ? "rgba(92, 118, 110, 0.48)"
        : palette.fill;
    ctx.fill();

    if (isGroundWindowUpperLintel) {
      // Semi-transparent upper wall lintel above a ground-only `WIN @0"` sill so the +1" amber ground sill shines through clearly
      ctx.lineWidth = isSelected ? 2.2 : 1.25;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : "rgba(226, 232, 240, 0.45)";
      ctx.stroke();
    } else if (isSolidSheerWall) {
      // Double white/grey architectural wall border matching the Visual Terrain Legend
      if (this.pxPerInch >= 11) {
        ctx.save();
        traceScreenPolygon();
        ctx.clip();
        ctx.lineWidth = 6.2;
        ctx.strokeStyle = "rgba(148, 163, 184, 0.86)";
        ctx.stroke();
        ctx.lineWidth = 3.8;
        ctx.strokeStyle = "rgba(15, 19, 26, 0.96)";
        ctx.stroke();
        ctx.restore();
        traceScreenPolygon();
      }
      ctx.lineWidth = isSelected ? 2.6 : isHovered ? 2.2 : 1.75;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#e5d5a7"
        : "#f1f5f9";
      ctx.stroke();
    } else if (aperture?.kind === "door_ground") {
      // Lintelled Ground Doorway (`DOOR @0"`): upper solid wall band with subtle masonry inner border + emerald ground-arch frame
      if (this.pxPerInch >= 11) {
        ctx.save();
        traceScreenPolygon();
        ctx.clip();
        ctx.lineWidth = 4.6;
        ctx.strokeStyle = "rgba(148, 163, 184, 0.52)";
        ctx.stroke();
        ctx.restore();
        traceScreenPolygon();
      }
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = isSelected ? 2.4 : isHovered ? 2.0 : 1.65;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#a7f3d0"
        : "#34d399";
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (aperture?.kind === "win_both") {
      // Two-tone amber + cyan double dashed frame for Dual-Level Stacked Windows (`WIN 0"&+3"`)
      if (this.pxPerInch >= 11) {
        ctx.save();
        traceScreenPolygon();
        ctx.clip();
        ctx.setLineDash([5, 3]);
        ctx.lineDashOffset = 4;
        ctx.lineWidth = 4.2;
        ctx.strokeStyle = "#38bdf8";
        ctx.stroke();
        ctx.restore();
        traceScreenPolygon();
      }
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = isSelected ? 2.6 : isHovered ? 2.2 : 1.85;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#fef08a"
        : "#facc15";
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (siblingBreaches.length > 0) {
      // Break/omit solid outer footprint & deck strokes across full-height `BREACH 0"&+3"` openings
      if (palette.dashed) {
        ctx.setLineDash([6, 4]);
      }
      ctx.lineWidth = isSelected ? 2.8 : isHovered ? 2.2 : palette.borderWidth;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#e5d5a7"
        : palette.stroke;
      this.strokePolygonSkippingBreaches(ctx, piece.points, siblingBreaches);
      ctx.setLineDash([]);
    } else {
      if (palette.dashed) {
        ctx.setLineDash([6, 4]);
      }
      ctx.lineWidth = isSelected ? 2.8 : isHovered ? 2.2 : palette.borderWidth;
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#e5d5a7"
        : palette.stroke;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Architectural vector details for ladders, multi-floor windows/breaches, bridges, and hazards
    this.drawTerrainSubPartDetail(ctx, piece, aperture);

    // Compact deployable Shrine / Altar emblem directly on the 40mm / 60mm base
    const isFieldShrine = piece.tags.includes("field_shrine");
    const isAltarOfTorment = piece.tags.includes("altar_of_torment");
    if (isFieldShrine || isAltarOfTorment) {
      const c = polygonCentroid(piece.points);
      const sc = this.worldToScreen(c.x, c.y);
      const isSouthOwner = piece.tags.includes("owner_south");
      const isNorthOwner = piece.tags.includes("owner_north");
      const accent = isSouthOwner
        ? "#7dd3fc"
        : isNorthOwner
        ? "#fda4af"
        : "#f0c75e";
      const ringRadPx = Math.max(
        8,
        (isAltarOfTorment ? 0.82 : 0.56) * this.pxPerInch
      );
      ctx.save();
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, ringRadPx, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(12, 16, 22, 0.78)";
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = accent;
      ctx.stroke();

      const fontPx = Math.max(10, Math.min(18, Math.round(ringRadPx * 1.15)));
      ctx.font = `700 ${fontPx}px 'Segoe UI Emoji', 'Segoe UI Symbol', 'Segoe UI', sans-serif`;
      ctx.fillStyle = accent;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(isFieldShrine ? "⛩" : "⛧", sc.x, sc.y + 0.5);
      ctx.restore();
    }

    // If part of a compound group in Unified Group mode, skip cluttered per-wall 2-line boxes
    // (handled cleanly by `drawNormalTerrainMicroBadges` + `drawCompoundTerrainGroupBadges`)
    if (piece.compoundId && !singlePartMode) {
      ctx.restore();
      return;
    }

    // Clean & Tactical modes hide standalone terrain nameplates & Floor • Block subtitles
    // unless directly hovered or selected while editing terrain.
    const showStandaloneNameplate =
      labelMode === "full" ||
      isHovered ||
      (isSelected && (editTerrainMode || singlePartMode));
    if (!showStandaloneNameplate) {
      ctx.restore();
      return;
    }

    // Standalone terrain nameplate (outer South/North margin + 0.26 unit-overlap fade on walkable/area pieces; centroid in Single-Part Edit mode)
    const minedPrefix = piece.tags.includes("mined")
      ? "💣 "
      : piece.tags.includes("dangerous_fire")
      ? "🔥 "
      : piece.tags.includes("dangerous_gas")
      ? "☣ "
      : "";
    const effectivelyLocked = state
      ? isPieceEffectivelyLocked(piece, state)
      : piece.locked;
    const titleText = effectivelyLocked
      ? `🔒 ${minedPrefix}${piece.label}`
      : `${minedPrefix}${piece.label}`;
    const blockStr =
      piece.tags.includes("smoke") || piece.blockingZ >= 50
        ? "∞"
        : formatSignedInches(piece.blockingZ);
    const elevText = `Floor ${formatSignedInches(piece.floorZ)} • Block ${blockStr}`;

    ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
    const w1 = ctx.measureText(titleText).width;
    ctx.font = "600 9.5px 'Segoe UI', system-ui, sans-serif";
    const w2 = ctx.measureText(elevText).width;
    const boxW = Math.max(w1, w2) + 14;
    const boxH = 29;

    const useOuterMargin =
      !singlePartMode && shouldUseOuterMarginNameplate(piece);
    let labelCx: number;
    let labelCy: number;
    if (useOuterMargin) {
      const placed = this.computeOuterMarginScreenCenter(
        [piece],
        boxH
      );
      labelCx = placed.cx;
      labelCy = placed.cy;
    } else {
      const c = polygonCentroid(piece.points);
      const sc = this.worldToScreen(c.x, c.y);
      labelCx = sc.x;
      labelCy = sc.y;
    }

    const overlapsUnit = this.doesScreenBoxOverlapAnyActiveUnit(
      labelCx - boxW * 0.5,
      labelCx + boxW * 0.5,
      labelCy - boxH * 0.5,
      labelCy + boxH * 0.5
    );
    if (!isSelected && !isHovered) {
      if (overlapsUnit) {
        ctx.globalAlpha *= 0.26;
      } else if (xray) {
        ctx.globalAlpha *= 0.72;
      }
    }

    ctx.fillStyle = "rgba(11, 15, 20, 0.88)";
    ctx.strokeStyle = isSelected
      ? "#f0c75e"
      : isHovered
      ? "#e5d5a7"
      : palette.stroke;
    ctx.lineWidth = isSelected ? 1.8 : 1.05;
    roundRectPath(
      ctx,
      labelCx - boxW / 2,
      labelCy - boxH / 2,
      boxW,
      boxH,
      5
    );
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#ece8de";
    ctx.fillText(titleText, labelCx, labelCy - 5.8);

    ctx.font = "600 9.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#d4a843";
    ctx.fillText(elevText, labelCx, labelCy + 6.8);

    ctx.restore();
  }

  private strokePolygonSkippingBreaches(
    ctx: CanvasRenderingContext2D,
    points: readonly Point2D[],
    breachPieces: readonly TerrainPiece[]
  ): void {
    const n = points.length;
    if (n < 2) return;
    ctx.beginPath();
    const samples = 24;
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + 1) % n];
      const edgeLen = distance2D(a, b);
      if (edgeLen <= 1e-5) continue;
      const steps = Math.max(samples, Math.ceil(edgeLen / 0.15));
      let penDown = false;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const wx = a.x + (b.x - a.x) * t;
        const wy = a.y + (b.y - a.y) * t;
        const pt = { x: wx, y: wy };
        const insideBreach = breachPieces.some(
          (bp) =>
            pointInPolygon(pt, bp.points) ||
            distanceToPolygonEdges(pt, bp.points) <= 0.06
        );
        const sp = this.worldToScreen(wx, wy);
        if (insideBreach) {
          penDown = false;
        } else if (!penDown) {
          ctx.moveTo(sp.x, sp.y);
          penDown = true;
        } else {
          ctx.lineTo(sp.x, sp.y);
        }
      }
    }
    ctx.stroke();
  }

  private computeOuterMarginScreenCenter(
    parts: readonly TerrainPiece[],
    boxH: number
  ): { cx: number; cy: number } {
    const centroid = computeTerrainPiecesCentroid(parts);
    let minWX = Number.POSITIVE_INFINITY;
    let maxWX = Number.NEGATIVE_INFINITY;
    let minWY = Number.POSITIVE_INFINITY;
    let maxWY = Number.NEGATIVE_INFINITY;
    for (const part of parts) {
      for (const pt of part.points) {
        if (pt.x < minWX) minWX = pt.x;
        if (pt.x > maxWX) maxWX = pt.x;
        if (pt.y < minWY) minWY = pt.y;
        if (pt.y > maxWY) maxWY = pt.y;
      }
    }
    if (!Number.isFinite(minWY)) {
      const sc = this.worldToScreen(centroid.x, centroid.y);
      return { cx: sc.x, cy: sc.y };
    }
    const anchorWX = Math.max(
      minWX,
      Math.min(maxWX, (minWX + maxWX) * 0.5 * 0.7 + centroid.x * 0.3)
    );
    const southSc = this.worldToScreen(anchorWX, minWY);
    const northSc = this.worldToScreen(anchorWX, maxWY);
    return computeOuterMarginNameplateBox({
      anchorScreenX: southSc.x,
      southScreenY: southSc.y,
      northScreenY: northSc.y,
      minWorldY: minWY,
      boxHeightPx: boxH,
      viewportHeightPx: this.cssHeight,
    });
  }

  private doesScreenBoxOverlapAnyActiveUnit(
    boxLeft: number,
    boxRight: number,
    boxTop: number,
    boxBottom: number
  ): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    for (const profile of [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ]) {
      const u = state.units[profile.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const sc = this.worldToScreen(u.x, u.y);
      const { rx, ry } = getBaseRadiiInches(profile.base);
      const rPx = Math.max(rx, ry) * this.pxPerInch + 12;
      if (
        sc.x + rPx >= boxLeft - 4 &&
        sc.x - rPx <= boxRight + 4 &&
        sc.y + rPx + 12 >= boxTop - 4 &&
        sc.y - rPx <= boxBottom + 4
      ) {
        return true;
      }
    }
    return false;
  }

  private drawTerrainSubPartDetail(
    ctx: CanvasRenderingContext2D,
    piece: TerrainPiece,
    aperture: ClassifiedMultiFloorAperture | null = null
  ): void {
    const isLadder =
      piece.partRole === "ladder" ||
      piece.tags.includes("ladder") ||
      piece.tags.includes("stairs") ||
      piece.tags.includes("ramp") ||
      piece.tags.includes("climb_device");
    if (isLadder && piece.points.length >= 4) {
      // Draw crisp ladder rungs between opposite longer rails
      const p0 = piece.points[0];
      const p1 = piece.points[1];
      const p2 = piece.points[2];
      const p3 = piece.points[3];
      const d01 = distance2D(p0, p1);
      const d12 = distance2D(p1, p2);
      const [rA0, rA1, rB0, rB1] =
        d12 >= d01 ? [p1, p2, p0, p3] : [p0, p1, p3, p2];
      const rungs = Math.max(3, Math.min(8, Math.round(Math.max(d01, d12) * 3.5)));
      ctx.save();
      ctx.strokeStyle = "rgba(52, 211, 153, 0.88)";
      ctx.lineWidth = 1.6;
      for (let i = 1; i <= rungs; i++) {
        const t = i / (rungs + 1);
        const a = this.worldToScreen(
          rA0.x + (rA1.x - rA0.x) * t,
          rA0.y + (rA1.y - rA0.y) * t
        );
        const b = this.worldToScreen(
          rB0.x + (rB1.x - rB0.x) * t,
          rB0.y + (rB1.y - rB0.y) * t
        );
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (
      (piece.partRole === "window" ||
        piece.partRole === "doorway" ||
        piece.partRole === "breach" ||
        aperture?.kind === "door_ground" ||
        aperture?.kind === "breach_both") &&
      piece.points.length >= 4
    ) {
      if (aperture?.isSecondaryHiddenPart) return;
      const p0 = piece.points[0];
      const p1 = piece.points[1];
      const p2 = piece.points[2];
      const p3 = piece.points[3];
      const d01 = distance2D(p0, p1);
      const d12 = distance2D(p1, p2);
      const mA =
        d01 >= d12
          ? { x: (p0.x + p3.x) * 0.5, y: (p0.y + p3.y) * 0.5 }
          : { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
      const mB =
        d01 >= d12
          ? { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 }
          : { x: (p3.x + p2.x) * 0.5, y: (p3.y + p2.y) * 0.5 };
      const sA = this.worldToScreen(mA.x, mA.y);
      const sB = this.worldToScreen(mB.x, mB.y);
      const dx = sB.x - sA.x;
      const dy = sB.y - sA.y;
      const len = Math.hypot(dx, dy);
      if (len < 3) return;
      const nx = -dy / len;
      const ny = dx / len;
      const ux = dx / len;
      const uy = dy / len;

      ctx.save();
      if (aperture?.kind === "breach_both") {
        // Broken-wall jagged masonry jamb ticks on both flanking ends + subtle pass-through chevron track
        const jambHalf = 5.0;
        ctx.lineWidth = 2.1;
        ctx.strokeStyle = "#e2e8f0";
        for (const [endPt, dirSign] of [
          [sA, 1],
          [sB, -1],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(
            endPt.x - nx * jambHalf,
            endPt.y - ny * jambHalf
          );
          ctx.lineTo(
            endPt.x - nx * (jambHalf * 0.28) + ux * dirSign * 2.4,
            endPt.y - ny * (jambHalf * 0.28) + uy * dirSign * 2.4
          );
          ctx.lineTo(
            endPt.x + nx * (jambHalf * 0.32) + ux * dirSign * 0.6,
            endPt.y + ny * (jambHalf * 0.32) + uy * dirSign * 0.6
          );
          ctx.lineTo(
            endPt.x + nx * jambHalf,
            endPt.y + ny * jambHalf
          );
          ctx.stroke();
        }

        // Subtle cyan pass-through threshold track + perpendicular chevrons
        const midX = (sA.x + sB.x) * 0.5;
        const midY = (sA.y + sB.y) * 0.5;
        ctx.setLineDash([2.5, 2.5]);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = "rgba(103, 232, 249, 0.78)";
        ctx.beginPath();
        ctx.moveTo(sA.x + ux * 3, sA.y + uy * 3);
        ctx.lineTo(sB.x - ux * 3, sB.y - uy * 3);
        ctx.stroke();
        ctx.setLineDash([]);

        if (len >= 12) {
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = "rgba(34, 211, 238, 0.88)";
          for (const sideOff of [-len * 0.22, len * 0.22]) {
            const cx = midX + ux * sideOff;
            const cy = midY + uy * sideOff;
            ctx.beginPath();
            ctx.moveTo(cx - ux * 2.3 - nx * 2.2, cy - uy * 2.3 - ny * 2.2);
            ctx.lineTo(cx + nx * 2.2, cy + ny * 2.2);
            ctx.lineTo(cx + ux * 2.3 - nx * 2.2, cy + uy * 2.3 - ny * 2.2);
            ctx.stroke();
          }
        }
      } else if (aperture?.kind === "win_both") {
        // Two-tone amber + cyan dual-tier sill ticks for Stacked Windows (`WIN 0"&+3"`)
        const off = 2.2;
        ctx.setLineDash([3, 2.5]);
        ctx.lineWidth = 1.65;
        ctx.strokeStyle = "#fde68a";
        ctx.beginPath();
        ctx.moveTo(sA.x - nx * off, sA.y - ny * off);
        ctx.lineTo(sB.x - nx * off, sB.y - ny * off);
        ctx.stroke();

        ctx.strokeStyle = "#38bdf8";
        ctx.beginPath();
        ctx.moveTo(sA.x + nx * off, sA.y + ny * off);
        ctx.lineTo(sB.x + nx * off, sB.y + ny * off);
        ctx.stroke();
        ctx.setLineDash([]);

        const tickHalf = 4.0;
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = "#7dd3fc";
        for (const endPt of [sA, sB]) {
          ctx.beginPath();
          ctx.moveTo(endPt.x - nx * tickHalf, endPt.y - ny * tickHalf);
          ctx.lineTo(endPt.x + nx * tickHalf, endPt.y + ny * tickHalf);
          ctx.stroke();
        }
      } else if (aperture?.kind === "door_ground") {
        // Ground-only doorway under lintel (`DOOR @0"`): ground threshold arch dashes + inward jamb brackets
        ctx.setLineDash([3, 2.5]);
        ctx.strokeStyle = "#6ee7b7";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const tickHalf = 3.8;
        ctx.lineWidth = 1.9;
        ctx.strokeStyle = "#34d399";
        for (const [endPt, dirSign] of [
          [sA, 1],
          [sB, -1],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(
            endPt.x - nx * tickHalf + ux * dirSign * 2.2,
            endPt.y - ny * tickHalf + uy * dirSign * 2.2
          );
          ctx.lineTo(
            endPt.x - nx * tickHalf,
            endPt.y - ny * tickHalf
          );
          ctx.lineTo(
            endPt.x + nx * tickHalf,
            endPt.y + ny * tickHalf
          );
          ctx.lineTo(
            endPt.x + nx * tickHalf + ux * dirSign * 2.2,
            endPt.y + ny * tickHalf + uy * dirSign * 2.2
          );
          ctx.stroke();
        }
      } else {
        // Single-floor window sill (`WIN @0"`, `WIN @+3"`, `WIN @+6"`)
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = aperture?.isUpperOnly ? "#fcd34d" : "#fde68a";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sA.x, sA.y);
        ctx.lineTo(sB.x, sB.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  private computeFloorBadgeInwardDirections(
    floorScreenAnchor: Point2D,
    placedBoxes: readonly ScreenBadgeBox[]
  ): { normalDir: Point2D; tangentDir: Point2D } {
    let nearestDist = Number.POSITIVE_INFINITY;
    let awayX = 0;
    let awayY = -1;
    for (const b of placedBoxes) {
      const bcx = (b.minX + b.maxX) * 0.5;
      const bcy = (b.minY + b.maxY) * 0.5;
      const dx = floorScreenAnchor.x - bcx;
      const dy = floorScreenAnchor.y - bcy;
      const dist = Math.hypot(dx, dy);
      if (dist < nearestDist && dist <= 90) {
        nearestDist = dist;
        if (dist > 1e-3) {
          awayX = dx / dist;
          awayY = dy / dist;
        }
      }
    }
    return {
      normalDir: { x: awayX, y: awayY },
      tangentDir: { x: -awayY, y: awayX },
    };
  }

  private computePieceScreenAxes(piece: TerrainPiece): {
    tangentDir: Point2D;
    normalDir: Point2D;
    edgeLenPx: number;
  } {
    let bestLen = 0;
    let bestA = piece.points[0] ?? { x: 0, y: 0 };
    let bestB = piece.points[1] ?? { x: 1, y: 0 };
    for (let i = 0; i < piece.points.length; i++) {
      const a = piece.points[i];
      const b = piece.points[(i + 1) % piece.points.length];
      const len = distance2D(a, b);
      if (len > bestLen) {
        bestLen = len;
        bestA = a;
        bestB = b;
      }
    }
    const sa = this.worldToScreen(bestA.x, bestA.y);
    const sb = this.worldToScreen(bestB.x, bestB.y);
    const dx = sb.x - sa.x;
    const dy = sb.y - sa.y;
    const sLen = Math.hypot(dx, dy);
    if (sLen <= 1e-4) {
      return {
        tangentDir: { x: 1, y: 0 },
        normalDir: { x: 0, y: 1 },
        edgeLenPx: 0,
      };
    }
    const tx = dx / sLen;
    const ty = dy / sLen;
    return {
      tangentDir: { x: tx, y: ty },
      normalDir: { x: -ty, y: tx },
      edgeLenPx: sLen,
    };
  }

  private drawNormalTerrainMicroBadges(
    ctx: CanvasRenderingContext2D,
    terrain: readonly TerrainPiece[],
    floorPillIds: ReadonlySet<string>,
    selectedTerrainId: string | null,
    hoveredTerrainId: string | null,
    selectedCompoundId: string | null,
    hoveredCompoundId: string | null,
    labelMode: CanvasLabelMode = "clean",
    editTerrainMode = true,
    spotlightWorldCenters: readonly Point2D[] = [],
    sharedPlacedBoxes?: ScreenBadgeBox[]
  ): void {
    if (terrain.length === 0 || this.pxPerInch < 12) return;

    const SPOTLIGHT_RADIUS_INCHES = 6.5;
    const isZoomedIn = this.pxPerInch >= 28;
    const isPieceSpotlighted = (piece: TerrainPiece): boolean => {
      if (
        hoveredTerrainId === piece.id ||
        Boolean(hoveredCompoundId && piece.compoundId === hoveredCompoundId)
      ) {
        return true;
      }
      if (
        editTerrainMode &&
        (selectedTerrainId === piece.id ||
          Boolean(selectedCompoundId && piece.compoundId === selectedCompoundId))
      ) {
        return true;
      }
      for (const center of spotlightWorldCenters) {
        if (
          pointInPolygon(center, piece.points) ||
          distanceToPolygonEdges(center, piece.points) <= SPOTLIGHT_RADIUS_INCHES
        ) {
          return true;
        }
      }
      return false;
    };

    const placedBoxes: ScreenBadgeBox[] = sharedPlacedBoxes ?? [];

    // Sub-Pass 1: Aperture Pills (`BREACH`, `DOOR`, `WIN`) & `⇈ LADDER` Pills
    // Rendered AFTER all terrain polygons so upper lintels/walls never dim `@0"` pill text (`>= 0.95` contrast).
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (!piece.compoundId) continue;

      const spotlighted = isPieceSpotlighted(piece);
      if (labelMode !== "full" && !isZoomedIn && !spotlighted) {
        continue;
      }

      const highlighted =
        hoveredTerrainId === piece.id ||
        Boolean(hoveredCompoundId && piece.compoundId === hoveredCompoundId) ||
        (editTerrainMode &&
          (selectedTerrainId === piece.id ||
            Boolean(
              selectedCompoundId && piece.compoundId === selectedCompoundId
            )));

      const isLadder =
        piece.partRole === "ladder" ||
        piece.tags.includes("ladder") ||
        piece.tags.includes("stairs") ||
        piece.tags.includes("ramp") ||
        piece.tags.includes("climb_device");
      const aperture = classifyMultiFloorAperturePiece(piece, terrain);

      let tag: string | null = null;
      let fg = "#fde68a";
      let border = "rgba(212, 168, 67, 0.8)";

      if (isLadder) {
        const upperZ = findConnectedUpperDeckFloorZ(piece, terrain);
        if (piece.floorZ > 0.1 && upperZ !== null) {
          tag =
            this.pxPerInch >= 16
              ? `⇈ ${formatSignedInches(piece.floorZ)}→${formatSignedInches(upperZ)}`
              : "⇈";
        } else {
          tag = this.pxPerInch >= 16 ? "⇈ LADDER" : "⇈";
        }
        fg = "#a7f3d0";
        border = "#34d399";
      } else if (aperture && !aperture.isSecondaryHiddenPart) {
        const maxEdge = computeMaxPolygonEdgeLength(piece.points);
        if (highlighted || (this.pxPerInch >= 13 && maxEdge >= 0.95)) {
          tag = aperture.pillText;
          fg = aperture.fgColor;
          border = aperture.borderColor;
        }
      }

      if (!tag) continue;

      const c = polygonCentroid(piece.points);
      const sc = this.worldToScreen(c.x, c.y);
      const axes = this.computePieceScreenAxes(piece);
      ctx.save();
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 8;
      const th = 13;
      const placed = placeNonOverlappingXRayBadge({
        cx: sc.x,
        cy: sc.y,
        width: tw,
        height: th,
        text: tag,
        placedBoxes,
        tangentDir: axes.tangentDir,
        normalDir: axes.normalDir,
        edgeLenPx: axes.edgeLenPx,
        isValidCandidate: (cand) => {
          const wPt = this.screenToWorld(cand.x, cand.y);
          return (
            pointInPolygon(wPt, piece.points) ||
            distanceToPolygonEdges(wPt, piece.points) <= 0.45
          );
        },
      });
      if (placed) {
        ctx.fillStyle = "rgba(11, 14, 19, 0.94)";
        ctx.strokeStyle = border;
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, placed.x - tw / 2, placed.y - th / 2, tw, th, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }

    // Sub-Pass 2: `Z +X"` Walkable Floor Badges in the SAME shared `placedBoxes` collision pass,
    // strictly inside their walkable deck polygon so `Z +3"` never floats outside or overlaps `BREACH`/`DOOR`.
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (!isFloorElevationPillCandidate(piece) || !floorPillIds.has(piece.id)) {
        continue;
      }
      if (
        labelMode === "clean" &&
        !isZoomedIn &&
        !isPieceSpotlighted(piece)
      ) {
        continue;
      }

      const tag = `Z ${formatSignedInches(piece.floorZ)}`;
      const fg =
        piece.floorZ < -0.1
          ? "#fde68a"
          : piece.floorZ > 3.5
          ? "#f5d0fe"
          : "#99f6e4";
      const border =
        piece.floorZ < -0.1
          ? "#f59e0b"
          : piece.floorZ > 3.5
          ? "#e879f9"
          : "#2dd4bf";

      const worldAnchor = computeFloorPillWorldAnchor(piece, terrain);
      const sc = this.worldToScreen(worldAnchor.x, worldAnchor.y);
      const { normalDir, tangentDir } = this.computeFloorBadgeInwardDirections(
        sc,
        placedBoxes
      );

      ctx.save();
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 8;
      const th = 13;
      const placed = placeNonOverlappingXRayBadge({
        cx: sc.x,
        cy: sc.y,
        width: tw,
        height: th,
        text: tag,
        placedBoxes,
        normalDir,
        tangentDir,
        inwardStepsPx: [6, 12, 18, 25],
        isValidCandidate: (cand) =>
          pointInPolygon(this.screenToWorld(cand.x, cand.y), piece.points),
      });

      if (placed) {
        ctx.fillStyle = "rgba(11, 14, 19, 0.94)";
        ctx.strokeStyle = border;
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, placed.x - tw / 2, placed.y - th / 2, tw, th, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }
  }

  private drawCompoundTerrainGroupBadges(
    ctx: CanvasRenderingContext2D,
    terrain: readonly TerrainPiece[],
    selectedCompoundId: string | null,
    hoveredCompoundId: string | null,
    xray: boolean,
    labelMode: CanvasLabelMode = "clean",
    editTerrainMode = true
  ): void {
    const groups = new Map<string, TerrainPiece[]>();
    for (const p of terrain) {
      if (!p.compoundId) continue;
      let list = groups.get(p.compoundId);
      if (!list) {
        list = [];
        groups.set(p.compoundId, list);
      }
      list.push(p);
    }
    if (groups.size === 0) return;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const activeTokenScreenBoxes: Array<{
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    }> = [];
    for (const profile of [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ]) {
      const u = state.units[profile.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const sc = this.worldToScreen(u.x, u.y);
      const { rx, ry } = getBaseRadiiInches(profile.base);
      const rPx = Math.max(rx, ry) * this.pxPerInch + 12;
      activeTokenScreenBoxes.push({
        minX: sc.x - rPx,
        maxX: sc.x + rPx,
        minY: sc.y - rPx,
        maxY: sc.y + rPx + 12,
      });
    }

    for (const [cid, parts] of groups.entries()) {
      const isSelected = selectedCompoundId === cid;
      const isHovered = hoveredCompoundId === cid;
      const showCompoundNameplate =
        labelMode === "full" || isHovered || (isSelected && editTerrainMode);
      if (!showCompoundNameplate) continue;

      const centroid = computeTerrainPiecesCentroid(parts);

      let minWX = Number.POSITIVE_INFINITY;
      let maxWX = Number.NEGATIVE_INFINITY;
      let minWY = Number.POSITIVE_INFINITY;
      let maxWY = Number.NEGATIVE_INFINITY;
      for (const part of parts) {
        for (const pt of part.points) {
          if (pt.x < minWX) minWX = pt.x;
          if (pt.x > maxWX) maxWX = pt.x;
          if (pt.y < minWY) minWY = pt.y;
          if (pt.y > maxWY) maxWY = pt.y;
        }
      }
      if (!Number.isFinite(minWY)) continue;

      const anyLocked = parts.some((p) => isPieceEffectivelyLocked(p, state));
      const baseTitle =
        parts.find((p) => p.compoundLabel)?.compoundLabel ?? parts[0].label;
      const titleText = anyLocked ? `🔒 ${baseTitle}` : baseTitle;

      const numericDeckZs = Array.from(
        new Set(
          parts
            .filter((p) => isFloorElevationPillCandidate(p))
            .map((p) => roundCoord(p.floorZ))
        )
      ).sort((a, b) => a - b);
      const maxBlock = Math.max(...parts.map((p) => p.blockingZ));
      const subText =
        numericDeckZs.length > 1
          ? `Decks ${numericDeckZs.map((z) => formatSignedInches(z)).join(" / ")}`
          : numericDeckZs.length === 1
          ? `Deck ${formatSignedInches(numericDeckZs[0])}`
          : `Height ${formatSignedInches(maxBlock)}`;

      ctx.save();
      ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
      const w1 = ctx.measureText(titleText).width;
      ctx.font = "600 9.5px 'Segoe UI', system-ui, sans-serif";
      const w2 = ctx.measureText(subText).width;
      const boxW = Math.max(w1, w2) + 14;
      const boxH = 28;

      // Anchor cleanly along the outer South (bottom) margin of the compound footprint
      // (flipping to outer North margin if near the South board edge or viewport bottom)
      const anchorWX = Math.max(
        minWX,
        Math.min(maxWX, (minWX + maxWX) * 0.5 * 0.7 + centroid.x * 0.3)
      );
      const southSc = this.worldToScreen(anchorWX, minWY);
      const northSc = this.worldToScreen(anchorWX, maxWY);
      let cy = southSc.y + boxH * 0.5 + 7;
      if (minWY < 2.2 || cy + boxH * 0.5 > this.cssHeight - 16) {
        cy = northSc.y - boxH * 0.5 - 7;
      }
      const cx = southSc.x;

      const boxLeft = cx - boxW * 0.5;
      const boxRight = cx + boxW * 0.5;
      const boxTop = cy - boxH * 0.5;
      const boxBottom = cy + boxH * 0.5;

      const overlapsUnit = activeTokenScreenBoxes.some(
        (tb) =>
          tb.maxX >= boxLeft - 4 &&
          tb.minX <= boxRight + 4 &&
          tb.maxY >= boxTop - 4 &&
          tb.minY <= boxBottom + 4
      );

      if (!isSelected && !isHovered) {
        if (overlapsUnit) {
          ctx.globalAlpha = 0.26;
        } else if (xray) {
          ctx.globalAlpha = 0.72;
        }
      }

      ctx.fillStyle = "rgba(11, 15, 20, 0.88)";
      ctx.strokeStyle = isSelected
        ? "#f0c75e"
        : isHovered
        ? "#e5d5a7"
        : "rgba(148, 163, 184, 0.65)";
      ctx.lineWidth = isSelected ? 1.8 : 1.1;
      roundRectPath(ctx, boxLeft, boxTop, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
      ctx.fillStyle = "#f1ede2";
      ctx.fillText(titleText, cx, cy - 5.5);
      ctx.font = "600 9.5px 'Segoe UI', system-ui, sans-serif";
      ctx.fillStyle = "#d4a843";
      ctx.fillText(subText, cx, cy + 6.5);
      ctx.restore();
    }
  }

  private drawXRayElevationOverlay(
    ctx: CanvasRenderingContext2D,
    terrain: readonly TerrainPiece[],
    floorPillIds?: ReadonlySet<string>,
    sharedPlacedBoxes?: ScreenBadgeBox[]
  ): void {
    if (terrain.length === 0) return;

    const placedBoxes: ScreenBadgeBox[] = sharedPlacedBoxes ?? [];

    // Pass 1: Walkable Elevation Tier Color-Tinting & Sliced Open-Only 1.0" Ledge Drop-Off Rims
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (!isWalkableXRayDeckPiece(piece)) continue;

      let fillTint = "rgba(148, 163, 184, 0.08)";
      let strokeTint = "rgba(148, 163, 184, 0.45)";
      if (piece.floorZ < -0.1) {
        fillTint = "rgba(217, 119, 6, 0.22)";
        strokeTint = "#f59e0b";
      } else if (piece.floorZ > 3.5) {
        fillTint = "rgba(192, 132, 254, 0.26)";
        strokeTint = "#e879f9";
      } else if (piece.floorZ >= 0.5) {
        fillTint = "rgba(45, 212, 191, 0.22)";
        strokeTint = "#2dd4bf";
      }

      const siblingBreaches = piece.compoundId
        ? terrain.filter(
            (other) =>
              other.id !== piece.id &&
              other.compoundId === piece.compoundId &&
              (other.partRole === "breach" ||
                other.tags.includes("aperture_breach_both"))
          )
        : [];

      ctx.save();
      ctx.beginPath();
      piece.points.forEach((pt, idx) => {
        const sp = this.worldToScreen(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.closePath();
      ctx.fillStyle = fillTint;
      ctx.fill();
      ctx.strokeStyle = strokeTint;
      ctx.lineWidth = 1.8;
      if (siblingBreaches.length > 0) {
        this.strokePolygonSkippingBreaches(ctx, piece.points, siblingBreaches);
      } else {
        ctx.stroke();
      }
      ctx.restore();
    }

    const { rimSegments, climbPillSegments } =
      computeOpenXRayLedgeSegments(terrain);

    // Draw coral-red 1.0" Ledge Knockdown rims ONLY along genuine open un-walled drop-off segments
    ctx.save();
    for (const rim of rimSegments) {
      const sa = this.worldToScreen(rim.start.x, rim.start.y);
      const sb = this.worldToScreen(rim.end.x, rim.end.y);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.strokeStyle = "rgba(251, 113, 133, 0.92)";
      ctx.lineWidth = 2.8;
      ctx.stroke();

      const insetWorld = Math.min(1.0, rim.segLenInches * 0.45);
      const ia = this.worldToScreen(
        rim.start.x - rim.outNormal.x * insetWorld,
        rim.start.y - rim.outNormal.y * insetWorld
      );
      const ib = this.worldToScreen(
        rim.end.x - rim.outNormal.x * insetWorld,
        rim.end.y - rim.outNormal.y * insetWorld
      );
      ctx.beginPath();
      ctx.moveTo(ia.x, ia.y);
      ctx.lineTo(ib.x, ib.y);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgba(251, 113, 133, 0.52)";
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // Pass 2: Ladders, Explicit Multi-Floor Apertures (`WIN`, `DOOR`, `BREACH`) & Standalone Climbable Walls
    // Placed into `placedBoxes` first so aperture badges stay pinned to their exact wall opening.
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      const isLadder = isLadderTerrainPiece(piece);
      const aperture = classifyMultiFloorAperturePiece(piece, terrain);

      if (isLadder) {
        ctx.save();
        ctx.beginPath();
        piece.points.forEach((pt, idx) => {
          const sp = this.worldToScreen(pt.x, pt.y);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
        ctx.fillStyle = "rgba(16, 185, 129, 0.28)";
        ctx.fill();
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 2;
        ctx.stroke();

        const c = polygonCentroid(piece.points);
        const sc = this.worldToScreen(c.x, c.y);
        const axes = this.computePieceScreenAxes(piece);
        const upperZ = findConnectedUpperDeckFloorZ(piece, terrain);
        const lText =
          piece.floorZ > 0.1 && upperZ !== null
            ? `⇈ ${formatSignedInches(piece.floorZ)}→${formatSignedInches(upperZ)}`
            : "⇈ OPEN CLIMB";
        ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
        const lw = ctx.measureText(lText).width + 8;
        const lh = 14;
        const placed = placeNonOverlappingXRayBadge({
          cx: sc.x,
          cy: sc.y,
          width: lw,
          height: lh,
          text: lText,
          placedBoxes,
          tangentDir: axes.tangentDir,
          normalDir: axes.normalDir,
          edgeLenPx: axes.edgeLenPx,
          isValidCandidate: (cand) => {
            const wPt = this.screenToWorld(cand.x, cand.y);
            return (
              pointInPolygon(wPt, piece.points) ||
              distanceToPolygonEdges(wPt, piece.points) <= 0.45
            );
          },
        });
        if (placed) {
          ctx.fillStyle = "rgba(6, 40, 32, 0.94)";
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 1.2;
          roundRectPath(ctx, placed.x - lw / 2, placed.y - lh / 2, lw, lh, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#a7f3d0";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(lText, placed.x, placed.y + 0.5);
        }
        ctx.restore();
      } else if (
        aperture &&
        !aperture.isSecondaryHiddenPart &&
        this.pxPerInch >= 13
      ) {
        const c = polygonCentroid(piece.points);
        const sc = this.worldToScreen(c.x, c.y);
        const axes = this.computePieceScreenAxes(piece);
        ctx.save();
        if (aperture.isUpperOnly) {
          ctx.globalAlpha *= 0.28;
        }
        ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
        const ww = ctx.measureText(aperture.pillText).width + 8;
        const wh = 13;
        const placed = placeNonOverlappingXRayBadge({
          cx: sc.x,
          cy: sc.y,
          width: ww,
          height: wh,
          text: aperture.pillText,
          placedBoxes,
          tangentDir: axes.tangentDir,
          normalDir: axes.normalDir,
          edgeLenPx: axes.edgeLenPx,
          isValidCandidate: (cand) => {
            const wPt = this.screenToWorld(cand.x, cand.y);
            return (
              pointInPolygon(wPt, piece.points) ||
              distanceToPolygonEdges(wPt, piece.points) <= 0.45
            );
          },
        });
        if (placed) {
          ctx.fillStyle = "rgba(16, 20, 28, 0.94)";
          ctx.strokeStyle = aperture.borderColor;
          ctx.lineWidth = 1.1;
          roundRectPath(ctx, placed.x - ww / 2, placed.y - wh / 2, ww, wh, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = aperture.fgColor;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(aperture.pillText, placed.x, placed.y + 0.5);
        }
        ctx.restore();
      } else if (
        !isWalkableXRayDeckPiece(piece) &&
        !isLadder &&
        !piece.tags.includes("impassable") &&
        piece.blockingZ > 1.0 + 1e-4 &&
        !piece.tags.includes("smoke") &&
        !aperture
      ) {
        // Climbable standalone linear wall (e.g. 1.5" Ruined Stone Wall / 3.5" High Curtain Wall)
        const c = polygonCentroid(piece.points);
        const sc = this.worldToScreen(c.x, c.y);
        const axes = this.computePieceScreenAxes(piece);
        const wText = `🧗 SHEER +${piece.blockingZ.toFixed(1)}"`;
        ctx.save();
        ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
        const ww = ctx.measureText(wText).width + 8;
        const wh = 13;
        const placed = placeNonOverlappingXRayBadge({
          cx: sc.x,
          cy: sc.y,
          width: ww,
          height: wh,
          text: wText,
          placedBoxes,
          tangentDir: axes.tangentDir,
          normalDir: axes.normalDir,
          edgeLenPx: axes.edgeLenPx,
          isValidCandidate: (cand) => {
            const wPt = this.screenToWorld(cand.x, cand.y);
            return (
              pointInPolygon(wPt, piece.points) ||
              distanceToPolygonEdges(wPt, piece.points) <= 0.45
            );
          },
        });
        if (placed) {
          ctx.fillStyle = "rgba(48, 26, 6, 0.94)";
          ctx.strokeStyle = "#f59e0b";
          ctx.lineWidth = 1.1;
          roundRectPath(ctx, placed.x - ww / 2, placed.y - wh / 2, ww, wh, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#fde68a";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(wText, placed.x, placed.y + 0.5);
        }
        ctx.restore();
      }
    }

    // Pass 3: `Z +X"` Floor Contour Badges in the SAME shared `placedBoxes` collision pass,
    // nudging inward away from `BREACH 0"&+3"` / `DOOR @0"` while staying inside the walkable deck polygon.
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (
        !isFloorElevationPillCandidate(piece) ||
        (floorPillIds && !floorPillIds.has(piece.id))
      ) {
        continue;
      }
      const strokeTint =
        piece.floorZ < -0.1
          ? "#f59e0b"
          : piece.floorZ > 3.5
          ? "#e879f9"
          : "#2dd4bf";
      const badgeFg =
        piece.floorZ < -0.1
          ? "#fde68a"
          : piece.floorZ > 3.5
          ? "#fae8ff"
          : "#ccfbf1";

      const c = computeFloorPillWorldAnchor(piece, terrain);
      const sc = this.worldToScreen(c.x, c.y);
      const { normalDir, tangentDir } = this.computeFloorBadgeInwardDirections(
        sc,
        placedBoxes
      );
      const zLabel = `Z ${formatSignedInches(piece.floorZ)}`;
      ctx.save();
      ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
      const zw = ctx.measureText(zLabel).width + 10;
      const zh = 16;
      const placed = placeNonOverlappingXRayBadge({
        cx: sc.x,
        cy: sc.y,
        width: zw,
        height: zh,
        text: zLabel,
        placedBoxes,
        normalDir,
        tangentDir,
        inwardStepsPx: [8, 16, 24, 34],
        isValidCandidate: (cand) =>
          pointInPolygon(this.screenToWorld(cand.x, cand.y), piece.points),
      });
      if (placed) {
        ctx.fillStyle = "rgba(9, 13, 18, 0.94)";
        ctx.strokeStyle = strokeTint;
        ctx.lineWidth = 1.3;
        roundRectPath(ctx, placed.x - zw / 2, placed.y - zh / 2, zw, zh, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = badgeFg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(zLabel, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }

    // Pass 4: Prioritized Open-Ledge Climb Pills (`🧗 +6.0"` before `🧗 +3.0"`, max 1 per open ledge direction),
    // nudging away from unit tokens and skipping any `🧗` pill that overlaps an active unit token.
    if (this.pxPerInch >= 12 && climbPillSegments.length > 0) {
      ctx.save();
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const seg of climbPillSegments) {
        const sa = this.worldToScreen(seg.start.x, seg.start.y);
        const sb = this.worldToScreen(seg.end.x, seg.end.y);
        const sm = this.worldToScreen(seg.mid.x, seg.mid.y);
        const sOut = this.worldToScreen(
          seg.mid.x + seg.outNormal.x,
          seg.mid.y + seg.outNormal.y
        );
        const sDx = sb.x - sa.x;
        const sDy = sb.y - sa.y;
        const sLen = Math.hypot(sDx, sDy);
        const nDx = sOut.x - sm.x;
        const nDy = sOut.y - sm.y;
        const nLen = Math.hypot(nDx, nDy);

        const bw = ctx.measureText(seg.badgeText).width + 7;
        const bh = 13;
        const placed = placeNonOverlappingXRayBadge({
          cx: sm.x,
          cy: sm.y,
          width: bw,
          height: bh,
          text: seg.badgeText,
          placedBoxes,
          tangentDir:
            sLen > 1e-4 ? { x: sDx / sLen, y: sDy / sLen } : { x: 1, y: 0 },
          normalDir:
            nLen > 1e-4 ? { x: nDx / nLen, y: nDy / nLen } : { x: 0, y: 1 },
          edgeLenPx: sLen,
          isValidCandidate: (cand) =>
            !this.doesScreenBoxOverlapAnyActiveUnit(
              cand.x - bw * 0.5,
              cand.x + bw * 0.5,
              cand.y - bh * 0.5,
              cand.y + bh * 0.5
            ),
        });
        if (!placed) continue;

        ctx.fillStyle = seg.isOpenTraversal
          ? "rgba(6, 42, 34, 0.94)"
          : "rgba(48, 26, 6, 0.94)";
        ctx.strokeStyle = seg.isOpenTraversal ? "#34d399" : "#f59e0b";
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, placed.x - bw / 2, placed.y - bh / 2, bw, bh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = seg.isOpenTraversal ? "#a7f3d0" : "#fde68a";
        ctx.fillText(seg.badgeText, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }
  }

  private drawXRayHudBanner(ctx: CanvasRenderingContext2D): void {
    const text =
      '👁 X-RAY ELEVATION [Tab / Hold V]  •  Teal: +3"  •  Violet: +6"  •  ⇈ Open Climb  •  🧗 Sheer  •  Coral: 1" Ledge';
    ctx.save();
    ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
    const w = Math.min(this.cssWidth - 28, ctx.measureText(text).width + 22);
    const x = 14;
    const y = 14;
    ctx.fillStyle = "rgba(9, 16, 24, 0.92)";
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.4;
    roundRectPath(ctx, x, y, w, 24, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#e0f2fe";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 11, y + 12.5);
    ctx.restore();
  }

  private drawDynamicAuras(ctx: CanvasRenderingContext2D): void {
    const mode = this.store.getAuraMode();
    if (mode === "off") return;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const selection = this.store.getSelection();
    const allUnits = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];

    for (const profile of allUnits) {
      if (profile.auras.length === 0) continue;
      const isSelectedUnit =
        selection?.kind === "unit" && selection.id === profile.id;
      const isHoveredUnit =
        this.hovered?.kind === "unit" && this.hovered.id === profile.id;

      if (mode === "selected" && !isSelectedUnit && !isHoveredUnit) {
        continue;
      }

      const uState = state.units[profile.id];
      if (!uState) continue;
      if (isUnitNonBlocking(uState, ruleset.statusFlags)) continue;

      const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
      const centerScreen = this.worldToScreen(uState.x, uState.y);
      const isSouth = profile.side === "south";

      for (const aura of profile.auras) {
        if (
          aura.radiusInches <= 0 ||
          !this.store.isAuraRadiusEnabled(aura.radiusInches)
        ) {
          continue;
        }

        const auraRxPx = (rx + aura.radiusInches) * this.pxPerInch;
        const auraRyPx = (ry + aura.radiusInches) * this.pxPerInch;

        ctx.save();
        ctx.translate(centerScreen.x, centerScreen.y);
        if (!isRound) {
          ctx.rotate((uState.rot * Math.PI) / 180);
        }

        ctx.beginPath();
        if (isRound) {
          ctx.arc(0, 0, auraRxPx, 0, Math.PI * 2);
        } else {
          ctx.ellipse(0, 0, auraRxPx, auraRyPx, 0, 0, Math.PI * 2);
        }

        ctx.fillStyle = isSouth
          ? "rgba(72, 181, 201, 0.055)"
          : "rgba(219, 86, 98, 0.055)";
        ctx.fill();

        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isSouth
          ? "rgba(104, 206, 224, 0.65)"
          : "rgba(235, 112, 122, 0.65)";
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Small upright aura radius badge at North/top edge of ring
        const tagY = centerScreen.y - auraRyPx;
        ctx.save();
        ctx.font = "600 10px 'Segoe UI', system-ui, sans-serif";
        const tagText = `${profile.code} +${aura.radiusInches}"`;
        const tw = ctx.measureText(tagText).width + 10;
        ctx.fillStyle = "rgba(13, 16, 20, 0.82)";
        ctx.strokeStyle = isSouth
          ? "rgba(104, 206, 224, 0.65)"
          : "rgba(235, 112, 122, 0.65)";
        ctx.lineWidth = 1;
        roundRectPath(ctx, centerScreen.x - tw / 2, tagY - 8, tw, 16, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isSouth ? "#8be1f0" : "#f59ca4";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tagText, centerScreen.x, tagY);
        ctx.restore();
      }
    }
  }

  private drawMeleeRingsUnderlay(
    ctx: CanvasRenderingContext2D,
    activeDrag: ActiveUnitDragVisuals | null
  ): void {
    const showAllMelee = this.store.getShowMeleeRange();
    if (!showAllMelee && !activeDrag) return;

    const ruleset = this.store.getRuleset();
    const meleeRange = ruleset.movement.meleeRangeInches;
    if (meleeRange <= 0) return;

    const footprints = this.store.getActiveUnitFootprints();
    if (footprints.length === 0) return;

    const engagements = computeMeleeEngagements(footprints, meleeRange);
    const engagedOpposingIds = new Set<string>();
    for (const pair of engagements) {
      if (pair.opposing) {
        engagedOpposingIds.add(pair.unitAId);
        engagedOpposingIds.add(pair.unitBId);
      }
    }

    const dragId = activeDrag?.profile.id ?? null;
    const dragSide = activeDrag?.profile.side ?? null;

    for (const fp of footprints) {
      if (!showAllMelee && activeDrag) {
        if (fp.id !== dragId) {
          // While dragging, auto-highlight nearby opposing 1" melee rings
          if (fp.side === dragSide) continue;
          const distLanding = distance2D(fp.center, {
            x: activeDrag.currentState.x,
            y: activeDrag.currentState.y,
          });
          const distDesired = distance2D(fp.center, activeDrag.desiredPos);
          if (Math.min(distLanding, distDesired) > meleeRange + 4.0) {
            continue;
          }
        }
      }

      const { rx, ry, isRound } = getBaseRadiiInches(fp.base);
      const ringRxPx = (rx + meleeRange) * this.pxPerInch;
      const ringRyPx = (ry + meleeRange) * this.pxPerInch;
      const sp = this.worldToScreen(fp.center.x, fp.center.y);
      const isEngaged = engagedOpposingIds.has(fp.id);

      ctx.save();
      ctx.translate(sp.x, sp.y);
      if (!isRound) {
        ctx.rotate((fp.rot * Math.PI) / 180);
      }

      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, ringRxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, ringRxPx, ringRyPx, 0, 0, Math.PI * 2);
      }

      ctx.fillStyle = isEngaged
        ? "rgba(239, 68, 68, 0.085)"
        : "rgba(245, 158, 11, 0.035)";
      ctx.fill();

      ctx.setLineDash([4, 4]);
      ctx.lineWidth = isEngaged ? 1.7 : 1.25;
      ctx.strokeStyle = isEngaged
        ? "rgba(248, 113, 113, 0.78)"
        : "rgba(245, 180, 75, 0.45)";
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  private drawMeleeEngagementTethers(
    ctx: CanvasRenderingContext2D,
    activeDrag: ActiveUnitDragVisuals | null
  ): void {
    const showAllMelee = this.store.getShowMeleeRange();
    if (!showAllMelee && !activeDrag) return;

    const meleeRange = this.store.getRuleset().movement.meleeRangeInches;
    if (meleeRange <= 0) return;

    const footprints = this.store.getActiveUnitFootprints();
    if (footprints.length < 2) return;

    const engagements = computeMeleeEngagements(footprints, meleeRange);
    const dragId = activeDrag?.profile.id ?? null;

    for (const pair of engagements) {
      if (!pair.opposing) continue;
      if (
        !showAllMelee &&
        pair.unitAId !== dragId &&
        pair.unitBId !== dragId
      ) {
        continue;
      }

      const pAScreen = this.worldToScreen(pair.pointA.x, pair.pointA.y);
      const pBScreen = this.worldToScreen(pair.pointB.x, pair.pointB.y);
      const isFlush = pair.gap3D <= 0.02;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pAScreen.x, pAScreen.y);
      ctx.lineTo(pBScreen.x, pBScreen.y);
      ctx.strokeStyle = "rgba(10, 12, 16, 0.85)";
      ctx.lineWidth = 4.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pAScreen.x, pAScreen.y);
      ctx.lineTo(pBScreen.x, pBScreen.y);
      ctx.strokeStyle = isFlush ? "#fde047" : "#f87171";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      for (const pt of [pAScreen, pBScreen]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.0, 0, Math.PI * 2);
        ctx.fillStyle = isFlush ? "#fde047" : "#f87171";
        ctx.fill();
      }
      ctx.restore();

      const midX = (pAScreen.x + pBScreen.x) * 0.5;
      const midY = (pAScreen.y + pBScreen.y) * 0.5;
      const badgeText = isFlush
        ? `⚔ 0.00"`
        : `⚔ ${pair.gap3D.toFixed(2)}"`;

      ctx.save();
      ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
      const bw = ctx.measureText(badgeText).width + 10;
      const bh = 16;
      ctx.fillStyle = isFlush
        ? "rgba(66, 20, 24, 0.96)"
        : "rgba(44, 16, 20, 0.92)";
      ctx.strokeStyle = isFlush ? "#fde047" : "#f87171";
      ctx.lineWidth = 1.25;
      roundRectPath(ctx, midX - bw / 2, midY - bh / 2, bw, bh, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isFlush ? "#fef08a" : "#fecaca";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, midX, midY + 0.5);
      ctx.restore();
    }
  }

  private drawScenarioMarker(
    ctx: CanvasRenderingContext2D,
    marker: ScenarioMarker,
    isSelected: boolean,
    isHovered: boolean,
    handledByScenarioOverlay = false,
    resolvedMedallionScreen?: Point2D
  ): void {
    const sp = this.worldToScreen(marker.x, marker.y);
    const radiusPx = Math.max(10, 0.58 * this.pxPerInch);

    const rimColor =
      marker.controlledBy === "south"
        ? "#58bed1"
        : marker.controlledBy === "north"
        ? "#f06e7c"
        : "#e0b44c";

    ctx.save();
    ctx.translate(sp.x, sp.y);

    if (isSelected || isHovered) {
      ctx.beginPath();
      ctx.arc(0, 0, radiusPx + 5, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? "#f5d061" : "rgba(245, 208, 97, 0.55)";
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    // Outer tactical ticks / relic diamond frame
    ctx.strokeStyle = rimColor;
    ctx.lineWidth = 1.5;
    if (marker.kind === "relic") {
      const d = radiusPx + 5;
      ctx.beginPath();
      ctx.moveTo(0, -d);
      ctx.lineTo(d, 0);
      ctx.lineTo(0, d);
      ctx.lineTo(-d, 0);
      ctx.closePath();
      ctx.stroke();
    } else {
      const tickIn = radiusPx + 1;
      const tickOut = radiusPx + 5;
      ctx.beginPath();
      ctx.moveTo(0, -tickIn);
      ctx.lineTo(0, -tickOut);
      ctx.moveTo(0, tickIn);
      ctx.lineTo(0, tickOut);
      ctx.moveTo(-tickIn, 0);
      ctx.lineTo(-tickOut, 0);
      ctx.moveTo(tickIn, 0);
      ctx.lineTo(tickOut, 0);
      ctx.stroke();
    }

    // Marker disc tinted by controlledBy
    ctx.beginPath();
    ctx.arc(0, 0, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle =
      marker.controlledBy === "south"
        ? "rgba(30, 108, 125, 0.88)"
        : marker.controlledBy === "north"
        ? "rgba(142, 34, 46, 0.88)"
        : "rgba(38, 33, 24, 0.88)";
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = rimColor;
    ctx.stroke();

    // Inner crosshair / ring
    ctx.beginPath();
    ctx.arc(0, 0, radiusPx * 0.65, 0, Math.PI * 2);
    ctx.strokeStyle =
      marker.controlledBy === "south"
        ? "rgba(139, 225, 240, 0.45)"
        : marker.controlledBy === "north"
        ? "rgba(247, 156, 164, 0.45)"
        : "rgba(224, 180, 76, 0.4)";
    ctx.lineWidth = 1;
    ctx.stroke();

    if (marker.kind === "objective") {
      // Crisp white-cross reticle pip inside disc (never cramming "Objective 1 (SW)" across a 12px disc)
      const crossR = Math.max(3.5, radiusPx * 0.42);
      ctx.strokeStyle = "#f7eed7";
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(-crossR, 0);
      ctx.lineTo(crossR, 0);
      ctx.moveTo(0, -crossR);
      ctx.lineTo(0, crossR);
      ctx.stroke();

      // Single compact medallion when not already rendered by active Scenario Overlay
      if (!handledByScenarioOverlay) {
        const medallion = formatObjectiveMedallionText({
          idOrLabel: marker.label || marker.id,
          controlledBy: marker.controlledBy,
        });
        ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
        const mw = ctx.measureText(medallion).width + 12;
        const mh = 15;
        const mx = resolvedMedallionScreen ? resolvedMedallionScreen.x - sp.x : 0;
        const my = resolvedMedallionScreen
          ? resolvedMedallionScreen.y - sp.y
          : radiusPx + 11;
        ctx.fillStyle = "rgba(11, 14, 19, 0.92)";
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1.15;
        roundRectPath(ctx, mx - mw * 0.5, my - mh * 0.5, mw, mh, 7.5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle =
          marker.controlledBy === "south"
            ? "#7dd3fc"
            : marker.controlledBy === "north"
            ? "#fda4af"
            : "#f3cf7a";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(medallion, mx, my + 0.5);
      }
    } else {
      ctx.fillStyle = "#f7eed7";
      ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(marker.label, 0, 0.5);
    }

    if (marker.z !== 0 && marker.kind !== "objective") {
      const zTxt = `z${formatSignedInches(marker.z)}`;
      ctx.font = "700 8.5px 'Segoe UI', system-ui, sans-serif";
      const zw = ctx.measureText(zTxt).width + 6;
      ctx.fillStyle = "rgba(12, 15, 19, 0.9)";
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1;
      roundRectPath(ctx, -zw / 2, radiusPx + 4, zw, 12, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f0c75e";
      ctx.fillText(zTxt, 0, radiusPx + 10.5);
    }

    ctx.restore();
  }

  private drawUnderDeckUnitCues(
    ctx: CanvasRenderingContext2D,
    sortedUnits: ReadonlyArray<{
      profile: UnitProfile;
      uState: UnitState;
      idx: number;
    }>,
    selection: EntitySelection,
    activeDragVisuals: ActiveUnitDragVisuals | null = null,
    sharedPlacedBoxes?: ScreenBadgeBox[]
  ): void {
    const state = this.store.getState();
    if (state.terrain.length === 0 || sortedUnits.length === 0) return;
    const placedBoxes = sharedPlacedBoxes ?? [];

    for (const { profile, uState } of sortedUnits) {
      if (uState.flags.includes("ooa")) continue;
      const overhangDeck = isUnitUnderOverhangingDeck(
        { x: uState.x, y: uState.y },
        uState.z,
        state.terrain
      );
      if (!overhangDeck) continue;

      const isSelected =
        selection?.kind === "unit" && selection.id === profile.id;
      const isHovered =
        this.hovered?.kind === "unit" && this.hovered.id === profile.id;
      const sp = this.worldToScreen(uState.x, uState.y);
      const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
      const rxPx = Math.max(5, rx * this.pxPerInch);
      const ryPx = Math.max(5, ry * this.pxPerInch);

      // Check if an upper-deck unit overlaps this under-deck unit in 2D
      const coveredByUpperUnit = sortedUnits.some(
        (other) =>
          other.profile.id !== profile.id &&
          !other.uState.flags.includes("ooa") &&
          other.uState.z > uState.z + 0.25 &&
          distance2D(
            { x: uState.x, y: uState.y },
            { x: other.uState.x, y: other.uState.y }
          ) <=
            Math.max(rx, ry) + 1.0
      );

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((uState.rot * Math.PI) / 180);

      // Dashed X-Ray ghost ring around base perimeter so token is unmistakable under bridges/overhangs
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, rxPx + 2.5, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, rxPx + 2.5, ryPx + 2.5, 0, 0, Math.PI * 2);
      }
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = isSelected ? 2.4 : 1.75;
      ctx.strokeStyle = isSelected
        ? "#ffe07d"
        : isHovered
        ? "#7dd3fc"
        : "rgba(56, 189, 248, 0.88)";
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Suppress token underpass pill during an active drag of this unit (drag ruler pill already prints `⬇ Under Z 0"`)
      const isActivelyDraggingThisUnit =
        activeDragVisuals?.profile.id === profile.id;
      if (
        !isActivelyDraggingThisUnit &&
        (this.pxPerInch >= 11 || coveredByUpperUnit || isSelected)
      ) {
        const tag = coveredByUpperUnit
          ? `⬇ ${profile.code} Z ${formatSignedInches(uState.z)}`
          : `⬇ UNDER Z ${formatSignedInches(uState.z)}`;
        ctx.save();
        ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
        const tw = ctx.measureText(tag).width + 8;
        const bottomOffset = uState.flags.includes("down") ? 24 : 11;
        const badgeX = coveredByUpperUnit ? sp.x + rxPx + tw * 0.5 + 5 : sp.x;
        const badgeY = coveredByUpperUnit
          ? sp.y - 2
          : sp.y + ryPx + bottomOffset;
        const placed =
          placeNonOverlappingXRayBadge({
            cx: badgeX,
            cy: badgeY,
            width: tw,
            height: 13,
            text: tag,
            placedBoxes,
            normalDir: { x: 0, y: 1 },
            tangentDir: { x: 1, y: 0 },
            inwardStepsPx: [
              15,
              -2 * (ryPx + bottomOffset),
              30,
              -2 * (ryPx + bottomOffset) - 15,
            ],
          }) ?? { x: badgeX, y: badgeY };
        ctx.fillStyle = "rgba(8, 22, 34, 0.92)";
        ctx.strokeStyle = isSelected ? "#ffe07d" : "#38bdf8";
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, placed.x - tw / 2, placed.y - 6.5, tw, 13, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isSelected ? "#fef08a" : "#bae6fd";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, placed.x, placed.y + 0.5);
        ctx.restore();
      }
    }
  }

  private drawUnitToken(
    ctx: CanvasRenderingContext2D,
    profile: UnitProfile,
    uState: UnitState,
    isSelected: boolean,
    isHovered: boolean
  ): void {
    const sp = this.worldToScreen(uState.x, uState.y);
    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const rxPx = Math.max(4, rx * this.pxPerInch);
    const ryPx = Math.max(4, ry * this.pxPerInch);
    const isSouth = profile.side === "south";

    const ruleset = this.store.getRuleset();
    const state = this.store.getState();
    const selection = this.store.getSelection();

    const isOoA = uState.flags.includes("ooa");
    const isActivated = uState.flags.includes("activated");
    const isHalvedHeight = ruleset.statusFlags.some(
      (f) => f.halvesHeight && uState.flags.includes(f.id)
    );
    const isDown = uState.flags.includes("down") || isHalvedHeight;
    const isActiveTurnUnit = state.activeActivation?.unitId === profile.id;
    const extraFlags = uState.flags.filter((fid) => {
      if (fid === "ooa" || fid === "activated" || fid === "down") return false;
      const def = ruleset.statusFlags.find((f) => f.id === fid);
      if (def?.halvesHeight) return false;
      return true;
    });

    const combatTargeting = this.store.getCombatTargeting();
    const xrayActive = this.store.isXRayActive();
    const isActivelyDragged = Boolean(
      this.dragState?.kind === "unit" && this.dragState.unitId === profile.id
    );
    const isHoveredCombatTarget = Boolean(
      combatTargeting &&
        (isHovered || combatTargeting.lockedTargetUnitId === profile.id)
    );
    const xrayStyle = computeXRayElevatedUnitVisualStyle({
      xrayActive,
      unitZ: uState.z,
      isActivelyDragged,
      isHoveredCombatTarget,
      isHoveredUnit: isHovered,
    });
    const underDeckStyle = computeUnderDeckUnitVisualStyle({
      xrayActive,
      isUnderOverhangingDeck: Boolean(
        !isOoA &&
          isUnitUnderOverhangingDeck(
            { x: uState.x, y: uState.y },
            uState.z,
            state.terrain
          )
      ),
      isActivelyDragged,
      isHoveredOrTargeted: isHovered || isHoveredCombatTarget,
    });

    ctx.save();
    if (xrayStyle.blurred) {
      ctx.globalAlpha *= xrayStyle.alphaMultiplier;
      if ("filter" in ctx) {
        ctx.filter = xrayStyle.filter;
      }
    } else if (underDeckStyle.blurred) {
      ctx.globalAlpha *= underDeckStyle.alphaMultiplier;
      if ("filter" in ctx) {
        ctx.filter = underDeckStyle.filter;
      }
    }
    ctx.translate(sp.x, sp.y);

    // 1. Acting-unit halo + Inspected selection / hover halo
    if (isActiveTurnUnit && !isOoA) {
      ctx.save();
      ctx.rotate((uState.rot * Math.PI) / 180);
      ctx.beginPath();
      const actPad = isSelected ? 7.5 : 4.8;
      if (isRound) {
        ctx.arc(0, 0, rxPx + actPad, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, rxPx + actPad, ryPx + actPad, 0, 0, Math.PI * 2);
      }
      ctx.setLineDash([6, 3]);
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2.1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (isSelected || isHovered) {
      ctx.save();
      ctx.rotate((uState.rot * Math.PI) / 180);
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, rxPx + 4.5, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, rxPx + 4.5, ryPx + 4.5, 0, 0, Math.PI * 2);
      }
      ctx.strokeStyle = isSelected ? "#ffe07d" : "rgba(255, 224, 125, 0.55)";
      ctx.lineWidth = isSelected ? 2.6 : 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // 2. Rotated base body & facing notch (dimmed to 35% when OoA, or 76% + cool overhead shadow tint when under a deck in Normal view)
    ctx.save();
    if (isOoA) {
      ctx.globalAlpha *= 0.35;
    } else if (underDeckStyle.isUnderDeckShaded) {
      ctx.globalAlpha *= underDeckStyle.discAlphaMultiplier;
    }
    ctx.rotate((uState.rot * Math.PI) / 180);

    // Shadow + Base Fill
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2;
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    const baseGrad = ctx.createRadialGradient(
      0,
      -ryPx * 0.25,
      Math.min(rxPx, ryPx) * 0.1,
      0,
      0,
      Math.max(rxPx, ryPx)
    );
    if (isSouth) {
      baseGrad.addColorStop(0, "#2b6f7e");
      baseGrad.addColorStop(1, "#163b44");
    } else {
      baseGrad.addColorStop(0, "#992834");
      baseGrad.addColorStop(1, "#52131a");
    }
    ctx.fillStyle = baseGrad;
    ctx.fill();
    ctx.restore();

    if (underDeckStyle.coolShadowOverlayAlpha > 0) {
      ctx.save();
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      }
      ctx.fillStyle = `rgba(10, 22, 38, ${underDeckStyle.coolShadowOverlayAlpha})`;
      ctx.fill();
      ctx.restore();
    }

    // Metallic base rim
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.lineWidth = Math.max(1.8, Math.min(3, rxPx * 0.14));
    ctx.strokeStyle = isSouth ? "#dfb44b" : "#cf8a4c";
    ctx.stroke();

    // Cracked-iron fracture accent around base rim when `tough_spent` is active
    if (uState.flags.includes("tough_spent") && !isOoA) {
      ctx.save();
      const crackAngles = [-0.68, 0.72, 2.38, -2.35];
      for (const ang of crackAngles) {
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const rOuterX = rxPx + 1.5;
        const rOuterY = ryPx + 1.5;
        const rMidX = Math.max(2, rxPx - 2.6);
        const rMidY = Math.max(2, ryPx - 2.6);
        const rInX = Math.max(1, rxPx - 5.2);
        const rInY = Math.max(1, ryPx - 5.2);

        ctx.beginPath();
        ctx.moveTo(cosA * rOuterX, sinA * rOuterY);
        ctx.lineTo(
          Math.cos(ang + 0.11) * rMidX,
          Math.sin(ang + 0.11) * rMidY
        );
        ctx.lineTo(
          Math.cos(ang - 0.08) * rInX,
          Math.sin(ang - 0.08) * rInY
        );
        ctx.strokeStyle = "#080a0d";
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.strokeStyle = "#e2e8f0";
        ctx.lineWidth = 1.15;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Dashed amber inner ring when Down / halved silhouette height
    if (isDown && !isOoA) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      const inRx = Math.max(2, rxPx - 3.0);
      const inRy = Math.max(2, ryPx - 3.0);
      if (isRound) {
        ctx.arc(0, 0, inRx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, inRx, inRy, 0, 0, Math.PI * 2);
      }
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // Clear Directional Facing Notch / Chevron at forward edge (screen -Y at rot=0)
    const notchHalfW = Math.max(3.5, Math.min(8, rxPx * 0.36));
    const notchTipY = -(ryPx + Math.max(3.5, ryPx * 0.22));
    const notchBaseY = -(ryPx - Math.max(2, ryPx * 0.14));

    ctx.beginPath();
    ctx.moveTo(0, notchTipY);
    ctx.lineTo(notchHalfW, notchBaseY);
    ctx.lineTo(-notchHalfW, notchBaseY);
    ctx.closePath();
    ctx.fillStyle = isSouth ? "#ffe082" : "#f5b97a";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#111317";
    ctx.stroke();

    ctx.restore(); // Restore rotation & OoA alpha

    // 3. Upright Unit Code Label (dimmed when OoA)
    ctx.save();
    if (isOoA) {
      ctx.globalAlpha = 0.42;
    }
    const fontSize = Math.max(9, Math.min(13, Math.round(rxPx * 0.72)));
    ctx.font = `700 ${fontSize}px 'Segoe UI', system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#f7f3e8";
    ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
    ctx.shadowBlur = 3;
    ctx.fillText(profile.code, 0, isOoA ? 6 : 0.5);
    ctx.restore();

    // 4. Out of Action Skull & Crossed-X Overlay (high contrast over dimmed 35% token)
    if (isOoA) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      const xSpan = Math.max(6, Math.min(rxPx, ryPx) * 0.65);
      ctx.beginPath();
      ctx.moveTo(-xSpan, -xSpan);
      ctx.lineTo(xSpan, xSpan);
      ctx.moveTo(xSpan, -xSpan);
      ctx.lineTo(-xSpan, xSpan);
      ctx.strokeStyle = "#0b0d10";
      ctx.lineWidth = 4.2;
      ctx.lineCap = "round";
      ctx.stroke();

      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.font = `${Math.max(10, Math.round(rxPx * 0.75))}px 'Segoe UI Emoji', 'Segoe UI Symbol', sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f5f0e6";
      ctx.fillText("☠", 0, -2);
      ctx.restore();
    }

    // 5. Diegetic Orbiting Base-Rim Marker Pips (`Blood`, `Sin`, `Blessing`, `Infection`)
    //    + Crisp numeric summary pills on hover/selection/zoom-out so 5 vs 6 never blurs
    const activeMarkers = ruleset.markerTypes
      .map((def) => ({ def, count: uState.markers[def.id] ?? 0 }))
      .filter((item) => item.count > 0);

    if (activeMarkers.length > 0) {
      const showIndividualRimPips = this.pxPerInch >= 14 && !isOoA;

      if (showIndividualRimPips) {
        const pipR = Math.max(2.6, Math.min(4.2, rxPx * 0.2));
        const orbitRx = rxPx + pipR + 2.4;
        const orbitRy = ryPx + pipR + 2.4;

        // Build individual pip list grouped by marker type across upper rim arc (-90° center)
        const totalPips = activeMarkers.reduce((s, m) => s + m.count, 0);
        const groupGaps = Math.max(0, activeMarkers.length - 1);
        const maxArcRad = Math.PI * 1.32; // ~238° upper arc avoiding bottom DOWN seal
        const rawStepRad = 0.27;
        const rawGroupGapRad = 0.2;
        const neededSpan =
          Math.max(0, totalPips - 1) * rawStepRad + groupGaps * rawGroupGapRad;
        const scale = neededSpan > maxArcRad ? maxArcRad / neededSpan : 1;
        const stepRad = rawStepRad * scale;
        const gapRad = rawGroupGapRad * scale;
        const actualSpan =
          Math.max(0, totalPips - 1) * stepRad + groupGaps * gapRad;

        let cursorAngle = -Math.PI * 0.5 - actualSpan * 0.5;

        ctx.save();
        activeMarkers.forEach((group, gIdx) => {
          const isSin = group.def.id === "sin";
          for (let k = 0; k < group.count; k++) {
            const px = Math.cos(cursorAngle) * orbitRx;
            const py = Math.sin(cursorAngle) * orbitRy;

            ctx.beginPath();
            ctx.arc(px, py, pipR, 0, Math.PI * 2);
            ctx.fillStyle = group.def.color;
            ctx.fill();
            ctx.lineWidth = isSin ? 1.4 : 1.2;
            ctx.strokeStyle = isSin ? "#f0c75e" : "#0b0d10";
            ctx.stroke();

            if (k < group.count - 1) {
              cursorAngle += stepRad;
            }
          }
          if (gIdx < activeMarkers.length - 1) {
            cursorAngle += stepRad + gapRad;
          }
        });
        ctx.restore();
      }

      // Render crisp numeric count pills when zoomed out, hovered/selected, or any count >= 4
      const hasHighCount = activeMarkers.some((m) => m.count >= 4);
      if (!showIndividualRimPips || isHovered || isSelected || hasHighCount) {
        const pillR = 6.2;
        const stepX = 14.2;
        const startX = -((activeMarkers.length - 1) * stepX) / 2;
        const pipY = showIndividualRimPips ? -(ryPx + 15.5) : -(ryPx + 9);

        ctx.save();
        ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        activeMarkers.forEach((item, idx) => {
          const px = startX + idx * stepX;
          ctx.beginPath();
          ctx.arc(px, pipY, pillR, 0, Math.PI * 2);
          ctx.fillStyle = item.def.color;
          ctx.fill();
          ctx.lineWidth = item.def.id === "sin" ? 1.4 : 1.3;
          ctx.strokeStyle = item.def.id === "sin" ? "#f0c75e" : "#0b0d10";
          ctx.stroke();

          ctx.fillStyle = "#ffffff";
          ctx.fillText(`${item.count}`, px, pipY + 0.5);
        });
        ctx.restore();
      }
    }

    // 6. Active Status Flag Seals (`Activated ✓`, `Deferred ⏳`, high-contrast `⬇ DOWN`, `TOUGH`/secondary)
    const isDeferred = uState.flags.includes("deferred");

    if (isActiveTurnUnit && !isOoA) {
      const ax = rxPx * 0.78;
      const ay = -ryPx * 0.72;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 6.6, 0, Math.PI * 2);
      ctx.fillStyle = "#3f2e08";
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "#f0c75e";
      ctx.stroke();
      ctx.fillStyle = "#fde68a";
      ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("▶", ax + 0.5, ay + 0.5);
      ctx.restore();
    } else if (isActivated && !isOoA) {
      const ax = rxPx * 0.78;
      const ay = -ryPx * 0.72;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = "#10382e";
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "#34d399";
      ctx.stroke();
      ctx.fillStyle = "#a7f3d0";
      ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("✓", ax, ay + 0.5);
      ctx.restore();
    } else if (isDeferred && !isOoA) {
      const ax = rxPx * 0.78;
      const ay = -ryPx * 0.72;
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, 6.6, 0, Math.PI * 2);
      ctx.fillStyle = "#2b163d";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#d8b4fe";
      ctx.stroke();
      ctx.fillStyle = "#f3e8ff";
      ctx.font = "700 8.5px 'Segoe UI Emoji', 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⏳", ax, ay + 0.5);
      ctx.restore();
    }

    if (isDown && !isOoA) {
      const dy = Math.max(ryPx + 5.5, 11);
      const dText = "⬇ DOWN";
      ctx.save();
      ctx.translate(0, dy);
      ctx.font = "900 8.8px 'Segoe UI', system-ui, sans-serif";
      const dw = Math.ceil(ctx.measureText(dText).width) + 10;
      const dh = 13.5;

      // High-contrast obsidian halo so the badge pops over dark terrain, mud, and adjacent bases
      roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, 4);
      ctx.strokeStyle = "rgba(5, 7, 10, 0.96)";
      ctx.lineWidth = 3.2;
      ctx.stroke();

      const downGrad = ctx.createLinearGradient(0, -dh / 2, 0, dh / 2);
      downGrad.addColorStop(0, "#fbbf24");
      downGrad.addColorStop(1, "#d97706");
      ctx.fillStyle = downGrad;
      ctx.fill();

      ctx.strokeStyle = "#fef08a";
      ctx.lineWidth = 1.15;
      ctx.stroke();

      ctx.fillStyle = "#170d02";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(dText, 0, 0.5);
      ctx.restore();
    }

    const filteredExtraFlags = extraFlags.filter((fid) => fid !== "deferred");
    if (filteredExtraFlags.length > 0 && !isOoA) {
      const hasToughSpent = filteredExtraFlags.includes("tough_spent");
      const shortTags = filteredExtraFlags
        .map((fid) => {
          if (fid === "shaken") return "SHK";
          if (fid === "tough_spent") return "⚡TGH";
          const def = ruleset.statusFlags.find((f) => f.id === fid);
          return (def?.label ?? fid).slice(0, 3).toUpperCase();
        })
        .join("•");
      const fx = -rxPx * 0.78;
      const fy = ryPx * 0.72;
      ctx.save();
      ctx.font = "800 8px 'Segoe UI', system-ui, sans-serif";
      const fw = ctx.measureText(shortTags).width + 7;
      ctx.fillStyle = hasToughSpent
        ? "rgba(46, 18, 22, 0.94)"
        : "rgba(24, 28, 36, 0.92)";
      ctx.strokeStyle = hasToughSpent ? "#fca5a5" : "#94a3b8";
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, fx - fw / 2, fy - 6.5, fw, 13, 3.5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = hasToughSpent ? "#fee2e2" : "#e2e8f0";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(shortTags, fx, fy + 0.5);
      ctx.restore();
    }

    // 7. Carried Scenario Marker Tether Badge (cleanly outside left rim so never overlaps top marker pips)
    const carriedMarkers = state.scenarioMarkers.filter(
      (m) => m.carriedByUnitId === profile.id
    );
    if (carriedMarkers.length > 0) {
      const anySelected = carriedMarkers.some(
        (m) => selection?.kind === "marker" && selection.id === m.id
      );
      const first = carriedMarkers[0];
      const tagText = `⊕ ${carriedMarkers.map((m) => m.label).join(",")}`;
      ctx.save();
      ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
      const cw = ctx.measureText(tagText).width + 8;
      const cx = -(rxPx + cw / 2 + 4);
      const cy = 0;
      ctx.fillStyle =
        first.controlledBy === "south"
          ? "rgba(22, 82, 96, 0.95)"
          : first.controlledBy === "north"
          ? "rgba(116, 26, 36, 0.95)"
          : "rgba(44, 36, 20, 0.95)";
      ctx.strokeStyle = anySelected ? "#ffe07d" : "#f0c75e";
      ctx.lineWidth = anySelected ? 1.8 : 1.2;
      roundRectPath(ctx, cx - cw / 2, cy - 7, cw, 14, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff3c4";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tagText, cx, cy + 0.5);
      ctx.restore();
    }

    // 8. Z elevation micro-tag if z !== 0
    if (uState.z !== 0) {
      const zText = `z${formatSignedInches(uState.z)}`;
      ctx.save();
      ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
      const zw = ctx.measureText(zText).width + 8;
      const zx = rxPx + zw / 2 + 4;
      const zy = ryPx * 0.45;
      ctx.fillStyle = "rgba(12, 15, 19, 0.92)";
      ctx.strokeStyle = uState.z > 0 ? "#d4a843" : "#a8825a";
      ctx.lineWidth = 1;
      roundRectPath(ctx, zx - zw / 2, zy - 7, zw, 14, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = uState.z > 0 ? "#f0c75e" : "#e2c39e";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zText, zx, zy + 0.5);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawLoSOverlay(
    ctx: CanvasRenderingContext2D,
    hasActiveUnitDrag: boolean
  ): void {
    const pair = this.store.getLoSPair();
    if (!pair) return;

    const state = this.store.getState();
    const obsProfile = this.store.findUnitProfile(pair.observerId);
    const obsState = state.units[pair.observerId];
    const tgtProfile = this.store.findUnitProfile(pair.targetId);
    const tgtState = state.units[pair.targetId];
    if (!obsProfile || !obsState || !tgtProfile || !tgtState) return;

    const los = computeLoS25D({
      observerProfile: obsProfile,
      observerState: obsState,
      targetProfile: tgtProfile,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: this.store.getRuleset().statusFlags,
    });

    const palette =
      los.status === "CLEAR"
        ? {
            stroke: "#34d399",
            bg: "rgba(9, 34, 26, 0.95)",
            fg: "#d1fae5",
          }
        : los.status === "PARTIAL"
        ? {
            stroke: "#fbbf24",
            bg: "rgba(42, 28, 6, 0.95)",
            fg: "#fef3c7",
          }
        : {
            stroke: "#f87171",
            bg: "rgba(48, 14, 18, 0.95)",
            fg: "#fee2e2",
          };

    // Subtle Target & Observer Reticle Rings
    for (const item of [
      { p: obsProfile, u: obsState, tag: "A" },
      { p: tgtProfile, u: tgtState, tag: "B" },
    ]) {
      const sp = this.worldToScreen(item.u.x, item.u.y);
      const { rx, ry, isRound } = getBaseRadiiInches(item.p.base);
      const rxPx = Math.max(4, rx * this.pxPerInch) + 7.5;
      const ryPx = Math.max(4, ry * this.pxPerInch) + 7.5;

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((item.u.rot * Math.PI) / 180);
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      }
      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }

    const p1Screen = this.worldToScreen(los.p1.x, los.p1.y);
    const p2Screen = this.worldToScreen(los.p2.x, los.p2.y);

    ctx.save();

    // Dark outer contrast casing behind sight line
    ctx.beginPath();
    ctx.moveTo(p1Screen.x, p1Screen.y);
    ctx.lineTo(p2Screen.x, p2Screen.y);
    ctx.strokeStyle = "rgba(10, 12, 16, 0.72)";
    ctx.lineWidth = 4.5;
    ctx.stroke();

    if (
      los.status === "BLOCKED" &&
      los.horizGap > 1e-5 &&
      los.topRay.clipDist !== null
    ) {
      const frac = Math.max(
        0,
        Math.min(1, los.topRay.clipDist / los.horizGap)
      );
      const clipScreen: Point2D = {
        x: p1Screen.x + (p2Screen.x - p1Screen.x) * frac,
        y: p1Screen.y + (p2Screen.y - p1Screen.y) * frac,
      };

      // Solid ray up to blocking face
      ctx.beginPath();
      ctx.moveTo(p1Screen.x, p1Screen.y);
      ctx.lineTo(clipScreen.x, clipScreen.y);
      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Dashed occluded ray beyond blocker
      ctx.beginPath();
      ctx.moveTo(clipScreen.x, clipScreen.y);
      ctx.lineTo(p2Screen.x, p2Screen.y);
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(248, 113, 113, 0.6)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);

      // Bold 'X' at clip point
      const r = 5;
      ctx.beginPath();
      ctx.moveTo(clipScreen.x - r, clipScreen.y - r);
      ctx.lineTo(clipScreen.x + r, clipScreen.y + r);
      ctx.moveTo(clipScreen.x + r, clipScreen.y - r);
      ctx.lineTo(clipScreen.x - r, clipScreen.y + r);
      ctx.strokeStyle = "#0b0d10";
      ctx.lineWidth = 3.8;
      ctx.stroke();
      ctx.strokeStyle = "#fca5a5";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(p1Screen.x, p1Screen.y);
      ctx.lineTo(p2Screen.x, p2Screen.y);
      if (los.status === "PARTIAL") {
        ctx.setLineDash([8, 4]);
      }
      ctx.strokeStyle = palette.stroke;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Closest base-edge endpoint dots
    for (const pt of [p1Screen, p2Screen]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = palette.stroke;
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "#0b0d10";
      ctx.stroke();
    }

    ctx.restore();

    // Crisp range & LoS pill centered along p1 -> p2
    const midX = (p1Screen.x + p2Screen.x) * 0.5;
    const midY =
      (p1Screen.y + p2Screen.y) * 0.5 + (hasActiveUnitDrag ? 22 : -14);
    const clampedX = Math.max(130, Math.min(this.cssWidth - 130, midX));
    const clampedY = Math.max(22, Math.min(this.cssHeight - 22, midY));
    const label = `2D: ${los.horizGap.toFixed(2)}" • 3D: ${los.gap3D.toFixed(
      2
    )}" • ${los.status}`;

    this.drawPillLabel(
      ctx,
      clampedX,
      clampedY,
      label,
      palette.bg,
      palette.stroke,
      palette.fg
    );
  }

  private drawGhostBaseOutline(
    ctx: CanvasRenderingContext2D,
    profile: UnitProfile,
    worldPos: Point2D,
    rotDeg: number,
    fillColor: string,
    strokeColor: string,
    showFacingNotch: boolean
  ): void {
    const sp = this.worldToScreen(worldPos.x, worldPos.y);
    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const rxPx = Math.max(4, rx * this.pxPerInch);
    const ryPx = Math.max(4, ry * this.pxPerInch);

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate((rotDeg * Math.PI) / 180);

    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = fillColor;
    ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();
    ctx.setLineDash([]);

    if (showFacingNotch) {
      const notchHalfW = Math.max(3, Math.min(7, rxPx * 0.32));
      const notchTipY = -(ryPx + Math.max(3, ryPx * 0.2));
      const notchBaseY = -(ryPx - Math.max(1.5, ryPx * 0.12));
      ctx.beginPath();
      ctx.moveTo(0, notchTipY);
      ctx.lineTo(notchHalfW, notchBaseY);
      ctx.lineTo(-notchHalfW, notchBaseY);
      ctx.closePath();
      ctx.fillStyle = strokeColor;
      ctx.fill();
    }

    ctx.restore();
  }

  private drawPolylineWorld(
    ctx: CanvasRenderingContext2D,
    points: Point2D[],
    strokeStyle: string,
    lineWidth: number,
    dash: number[]
  ): void {
    if (points.length < 2) return;
    ctx.save();
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const sp = this.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.setLineDash(dash);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = strokeStyle;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawUnitDragUnderlay(
    ctx: CanvasRenderingContext2D,
    v: ActiveUnitDragVisuals
  ): void {
    // 1. Start-position ghost base outline
    this.drawGhostBaseOutline(
      ctx,
      v.profile,
      v.startPos,
      v.startRot,
      "rgba(224, 180, 76, 0.12)",
      "rgba(240, 199, 94, 0.72)",
      false
    );

    const startScreen = this.worldToScreen(v.startPos.x, v.startPos.y);

    // 2. Movement polyline(s), Move-Cap marker, and Forward Overshoot Ghost
    if (v.isActivelyClamped) {
      // 0..cap valid segment
      this.drawPolylineWorld(
        ctx,
        v.eval3D.clampedPath,
        "#7ee0a8",
        2.2,
        [7, 5]
      );

      // cap..cursor overshoot segment
      this.drawPolylineWorld(
        ctx,
        v.eval3D.overshootPath,
        "#f07850",
        1.9,
        [4, 4]
      );

      // Translucent Forward Overshoot Ghost at cursor desiredPos (preserving live oval rotation)
      this.drawGhostBaseOutline(
        ctx,
        v.profile,
        v.desiredPos,
        v.currentState.rot,
        "rgba(240, 120, 80, 0.13)",
        "rgba(245, 138, 98, 0.85)",
        true
      );

      // Center dot inside forward ghost + Cap marker ring at exact clamped landing point
      const ghostScreen = this.worldToScreen(v.desiredPos.x, v.desiredPos.y);
      const capScreen = this.worldToScreen(
        v.eval3D.landingPos.x,
        v.eval3D.landingPos.y
      );
      ctx.save();
      ctx.beginPath();
      ctx.arc(ghostScreen.x, ghostScreen.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = "#f58a62";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(capScreen.x, capScreen.y, 6, 0, Math.PI * 2);
      ctx.strokeStyle = v.eval3D.clampedAtWallBase ? "#fbbf24" : "#7ee0a8";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    } else {
      const overMove = v.eval3D.effectiveMoveDist > v.maxMove + 1e-4;
      const lineColor = v.shiftBypass
        ? "#f0c75e"
        : overMove
        ? "#f09848"
        : "#7ee0a8";
      const pathToDraw =
        v.eval3D.clampedPath.length >= 2 ? v.eval3D.clampedPath : v.rawPoints;
      this.drawPolylineWorld(ctx, pathToDraw, lineColor, 2.2, [7, 5]);

      if (
        v.eval3D.gapTooNarrow &&
        distance2D(v.eval3D.landingPos, v.desiredPos) > 0.05
      ) {
        this.drawPolylineWorld(
          ctx,
          [v.eval3D.landingPos, v.desiredPos],
          "#f87171",
          1.9,
          [4, 4]
        );
        this.drawGhostBaseOutline(
          ctx,
          v.profile,
          v.desiredPos,
          v.currentState.rot,
          "rgba(248, 113, 113, 0.12)",
          "rgba(248, 113, 113, 0.85)",
          true
        );
      }
    }

    // Start anchor dot
    ctx.save();
    ctx.beginPath();
    ctx.arc(startScreen.x, startScreen.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = "#f0c75e";
    ctx.fill();
    ctx.restore();

    // 2.5. Gap Jump Leap Arcs across elevated gaps
    if (v.eval3D.previewGapJumpEvents.length > 0) {
      for (const jump of v.eval3D.previewGapJumpEvents) {
        const sTakeoff = this.worldToScreen(
          jump.takeoffEdgePoint.x,
          jump.takeoffEdgePoint.y
        );
        const sLanding = this.worldToScreen(
          jump.landingEdgePoint.x,
          jump.landingEdgePoint.y
        );
        const midX = (sTakeoff.x + sLanding.x) * 0.5;
        const midY =
          (sTakeoff.y + sLanding.y) * 0.5 -
          Math.max(14, Math.hypot(sLanding.x - sTakeoff.x, sLanding.y - sTakeoff.y) * 0.28);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sTakeoff.x, sTakeoff.y);
        ctx.quadraticCurveTo(midX, midY, sLanding.x, sLanding.y);
        ctx.setLineDash([5, 3]);
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.setLineDash([]);

        for (const pt of [sTakeoff, sLanding]) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = "#38bdf8";
          ctx.fill();
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = "#0b0d10";
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. Numbered corner waypoint nodes (1, 2, 3...)
    if (v.waypoints.length > 0) {
      let cumDist = 0;
      let prev = v.startPos;
      ctx.save();
      ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (let i = 0; i < v.waypoints.length; i++) {
        const wp = v.waypoints[i];
        cumDist += distance2D(prev, wp);
        prev = wp;
        const beyondCap =
          v.isActivelyClamped && cumDist > v.maxMove + 1e-4;
        const sp = this.worldToScreen(wp.x, wp.y);

        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 8.5, 0, Math.PI * 2);
        ctx.fillStyle = "#101419";
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = beyondCap ? "#f07850" : "#7ee0a8";
        ctx.stroke();

        ctx.fillStyle = beyondCap ? "#ffd4c2" : "#e8fff1";
        ctx.fillText(`${i + 1}`, sp.x, sp.y + 0.5);
      }
      ctx.restore();
    }
  }

  private drawMovementAndThreatContours(
    ctx: CanvasRenderingContext2D,
    activeDrag: ActiveUnitDragVisuals | null
  ): void {
    const getSpec = this.callbacks.getUnitOverlaySpec;
    if (!getSpec) return;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const selection = this.store.getSelection();
    const showThreat = this.store.getShowThreatRings();
    const meleeRange = ruleset.movement.meleeRangeInches;

    const drawBaseRing = (
      profile: UnitProfile,
      center: Point2D,
      rotDeg: number,
      radiusInches: number,
      fillStyle: string,
      strokeStyle: string,
      lineWidth: number,
      dash: number[],
      badgeText: string | undefined,
      badgeAnchor: "top" | "bottom",
      badgeFg: string
    ) => {
      if (radiusInches <= 0) return;
      const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
      const ringRxPx = (rx + radiusInches) * this.pxPerInch;
      const ringRyPx = (ry + radiusInches) * this.pxPerInch;
      const sp = this.worldToScreen(center.x, center.y);

      ctx.save();
      ctx.translate(sp.x, sp.y);
      if (!isRound) {
        ctx.rotate((rotDeg * Math.PI) / 180);
      }
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, ringRxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, ringRxPx, ringRyPx, 0, 0, Math.PI * 2);
      }
      ctx.fillStyle = fillStyle;
      ctx.fill();
      ctx.setLineDash(dash);
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = strokeStyle;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      if (badgeText) {
        const tagY =
          badgeAnchor === "top" ? sp.y - ringRyPx : sp.y + ringRyPx;
        ctx.save();
        ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
        const tw = ctx.measureText(badgeText).width + 10;
        ctx.fillStyle = "rgba(11, 14, 18, 0.88)";
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, sp.x - tw / 2, tagY - 7.5, tw, 15, 7);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = badgeFg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, sp.x, tagY + 0.5);
        ctx.restore();
      }
    };

    // 1. Selected / Activating Unit Two-Tone Move & Move+Dash Contours
    const focalUnitId =
      state.activeActivation?.unitId ??
      (selection?.kind === "unit" ? selection.id : null);

    if (focalUnitId) {
      const profile = this.store.findUnitProfile(focalUnitId);
      const uState = state.units[focalUnitId];
      if (
        profile &&
        uState &&
        !isUnitNonBlocking(uState, ruleset.statusFlags)
      ) {
        const spec = getSpec(focalUnitId);
        const anchorPos =
          activeDrag && activeDrag.profile.id === focalUnitId
            ? activeDrag.startPos
            : { x: uState.x, y: uState.y };
        const anchorRot =
          activeDrag && activeDrag.profile.id === focalUnitId
            ? activeDrag.startRot
            : uState.rot;

        if (spec) {
          if (spec.outerDashRadiusInches && spec.outerDashRadiusInches > 0) {
            drawBaseRing(
              profile,
              anchorPos,
              anchorRot,
              spec.outerDashRadiusInches,
              "rgba(212, 168, 67, 0.025)",
              "rgba(240, 199, 94, 0.58)",
              1.45,
              [7, 5],
              spec.outerDashLabel,
              "bottom",
              "#fde68a"
            );
          }
          if (spec.innerMoveRadiusInches && spec.innerMoveRadiusInches > 0) {
            const tone = spec.innerMoveTone ?? "move";
            const stroke =
              tone === "charge"
                ? "rgba(251, 146, 60, 0.85)"
                : tone === "retreat"
                ? "rgba(248, 113, 113, 0.82)"
                : "rgba(94, 234, 212, 0.82)";
            const fill =
              tone === "charge"
                ? "rgba(251, 146, 60, 0.04)"
                : tone === "retreat"
                ? "rgba(248, 113, 113, 0.04)"
                : "rgba(45, 212, 191, 0.038)";
            const fg =
              tone === "charge"
                ? "#fed7aa"
                : tone === "retreat"
                ? "#fecaca"
                : "#ccfbf1";

            drawBaseRing(
              profile,
              anchorPos,
              anchorRot,
              spec.innerMoveRadiusInches,
              fill,
              stroke,
              1.9,
              [],
              spec.innerMoveLabel,
              "top",
              fg
            );
          }
        }
      }
    }

    // 2. Threat (T) Melee Reach Contours & Friendly 1" Interposing Screen Bubbles
    if (!showThreat) return;

    const selectedUnitProfile =
      selection?.kind === "unit"
        ? this.store.findUnitProfile(selection.id)
        : undefined;
    const hoveredUnitProfile =
      this.hovered?.kind === "unit"
        ? this.store.findUnitProfile(this.hovered.id)
        : undefined;

    const friendlyRefSide: Side =
      (focalUnitId ? this.store.findUnitProfile(focalUnitId)?.side : undefined) ??
      state.activeSide ??
      "south";
    const enemySide: Side = friendlyRefSide === "south" ? "north" : "south";

    // Highlight 1" friendly screen bubbles so Wretched / chaff charge-blocking lanes stand out
    for (const fProfile of state.rosters[friendlyRefSide].profiles) {
      const fState = state.units[fProfile.id];
      if (!fState || isUnitNonBlocking(fState, ruleset.statusFlags)) continue;
      drawBaseRing(
        fProfile,
        { x: fState.x, y: fState.y },
        fState.rot,
        meleeRange,
        "rgba(56, 189, 248, 0.055)",
        "rgba(56, 189, 248, 0.52)",
        1.3,
        [3, 3],
        undefined,
        "top",
        "#bae6fd"
      );
    }

    // Project melee threat contours on hovered/selected enemy (or all Ready enemies if none hovered/selected)
    const specificEnemyIds = new Set<string>();
    if (selectedUnitProfile && selectedUnitProfile.side === enemySide) {
      specificEnemyIds.add(selectedUnitProfile.id);
    }
    if (hoveredUnitProfile && hoveredUnitProfile.side === enemySide) {
      specificEnemyIds.add(hoveredUnitProfile.id);
    }

    for (const eProfile of state.rosters[enemySide].profiles) {
      const eState = state.units[eProfile.id];
      if (!eState || isUnitNonBlocking(eState, ruleset.statusFlags)) continue;
      if (specificEnemyIds.size > 0) {
        if (!specificEnemyIds.has(eProfile.id)) continue;
      } else if (eState.flags.includes("activated")) {
        continue;
      }

      const eSpec = getSpec(eProfile.id);
      if (eSpec?.threatRadiusInches && eSpec.threatRadiusInches > 0) {
        drawBaseRing(
          eProfile,
          { x: eState.x, y: eState.y },
          eState.rot,
          eSpec.threatRadiusInches,
          "rgba(239, 68, 68, 0.045)",
          "rgba(248, 113, 113, 0.75)",
          1.7,
          [8, 5],
          `[${eProfile.code}] ${eSpec.threatLabel ?? `Threat ${eSpec.threatRadiusInches}"`}`,
          "top",
          "#fecaca"
        );
      }
    }
  }

  private drawActiveDragTacticalCues(
    ctx: CanvasRenderingContext2D,
    v: ActiveUnitDragVisuals
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const meleeRange = ruleset.movement.meleeRangeInches;
    if (isUnitNonBlocking(v.currentState, ruleset.statusFlags)) return;

    const dragFootprint = {
      center: { x: v.currentState.x, y: v.currentState.y },
      rot: v.currentState.rot,
      base: v.profile.base,
    };

    const allUnits = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];

    // 1. Live Aura Snap Tethers (`🔗`) when candidate base sits within any aura boundary
    for (const other of allUnits) {
      if (other.id === v.profile.id) continue;
      const oState = state.units[other.id];
      if (!oState || isUnitNonBlocking(oState, ruleset.statusFlags)) continue;

      const gapInfo = measureBaseEdgeGap2D(
        dragFootprint,
        {
          center: { x: oState.x, y: oState.y },
          rot: oState.rot,
          base: other.base,
        },
        48
      );
      const gap3D = measureBaseEdgeGap3D(gapInfo.gap2D, v.currentState.z, oState.z);

      // Check other unit's auras reaching the dragged unit, plus dragged unit's auras reaching other
      const matchingAuras: { radiusInches: number; label: string }[] = [];
      for (const aura of other.auras) {
        if (aura.radiusInches > 0 && gap3D <= aura.radiusInches + 1e-4) {
          matchingAuras.push(aura);
        }
      }
      for (const ownAura of v.profile.auras) {
        if (ownAura.radiusInches > 0 && gap3D <= ownAura.radiusInches + 1e-4) {
          if (
            !matchingAuras.some(
              (m) =>
                Math.abs(m.radiusInches - ownAura.radiusInches) < 1e-3 &&
                m.label === ownAura.label
            )
          ) {
            matchingAuras.push(ownAura);
          }
        }
      }

      if (matchingAuras.length === 0) continue;

      // Pick tightest active aura tether to avoid label stacking between the same pair
      matchingAuras.sort((a, b) => a.radiusInches - b.radiusInches);
      const primary = matchingAuras[0];
      const pAScreen = this.worldToScreen(gapInfo.pointA.x, gapInfo.pointA.y);
      const pBScreen = this.worldToScreen(gapInfo.pointB.x, gapInfo.pointB.y);
      const isFriendly = other.side === v.profile.side;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pAScreen.x, pAScreen.y);
      ctx.lineTo(pBScreen.x, pBScreen.y);
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.65;
      ctx.strokeStyle = isFriendly
        ? "rgba(240, 199, 94, 0.85)"
        : "rgba(216, 180, 254, 0.8)";
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      const midX = (pAScreen.x + pBScreen.x) * 0.5;
      const midY = (pAScreen.y + pBScreen.y) * 0.5 - 10;
      const cleanLabel = primary.label.replace(/\s*Aura$/i, "");
      const tag = `🔗 ${primary.radiusInches}" ${cleanLabel}`;

      ctx.save();
      ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 10;
      ctx.fillStyle = "rgba(15, 18, 23, 0.92)";
      ctx.strokeStyle = isFriendly ? "#d4a843" : "#c084fc";
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, midX - tw / 2, midY - 7.5, tw, 15, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isFriendly ? "#fde68a" : "#f3e8ff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, midX, midY + 0.5);
      ctx.restore();
    }

    // 2. Free Strike Skulls (`💀 FREE STRIKE`) when a non-Forced drag exits <=1" enemy engagement
    if (!v.suppressFreeStrikes && v.initialEngagedEnemyIds.length > 0) {
      for (const enemyId of v.initialEngagedEnemyIds) {
        const eProfile = this.store.findUnitProfile(enemyId);
        const eState = state.units[enemyId];
        if (
          !eProfile ||
          !eState ||
          isUnitNonBlocking(eState, ruleset.statusFlags)
        ) {
          continue;
        }

        const gapInfo = measureBaseEdgeGap2D(
          dragFootprint,
          {
            center: { x: eState.x, y: eState.y },
            rot: eState.rot,
            base: eProfile.base,
          },
          48
        );
        const gap3D = measureBaseEdgeGap3D(
          gapInfo.gap2D,
          v.currentState.z,
          eState.z
        );

        if (gap3D > meleeRange + 1e-4) {
          const pAScreen = this.worldToScreen(
            gapInfo.pointA.x,
            gapInfo.pointA.y
          );
          const pBScreen = this.worldToScreen(
            gapInfo.pointB.x,
            gapInfo.pointB.y
          );
          const eCenterScreen = this.worldToScreen(eState.x, eState.y);
          const { ry } = getBaseRadiiInches(eProfile.base);
          const eRyPx = Math.max(8, ry * this.pxPerInch);

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(pAScreen.x, pAScreen.y);
          ctx.lineTo(pBScreen.x, pBScreen.y);
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();

          const skullText = "💀 FREE STRIKE";
          ctx.save();
          ctx.font = "900 10px 'Segoe UI', system-ui, sans-serif";
          const sw = ctx.measureText(skullText).width + 12;
          const sy = eCenterScreen.y - eRyPx - 14;
          ctx.fillStyle = "rgba(69, 10, 14, 0.96)";
          ctx.strokeStyle = "#f87171";
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, eCenterScreen.x - sw / 2, sy - 9, sw, 18, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#fee2e2";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(skullText, eCenterScreen.x, sy + 0.5);
          ctx.restore();
        }
      }
    }
  }

  private drawUnitDragDistanceBadge(
    ctx: CanvasRenderingContext2D,
    v: ActiveUnitDragVisuals
  ): void {
    const anchorScreen = this.worldToScreen(v.desiredPos.x, v.desiredPos.y);
    const { ry } = getBaseRadiiInches(v.profile.base);
    const ryPx = Math.max(8, ry * this.pxPerInch);
    const ruleset = this.store.getRuleset();
    const meleeRange = ruleset.movement.meleeRangeInches;
    const ev = v.eval3D;

    const deltaFlyZ = roundCoord(ev.desiredEndZ - v.startZ);
    const flySuffix = v.profile.fly
      ? Math.abs(deltaFlyZ) > 1e-4
        ? ` • 3D FLY (ΔZ ${formatSignedInches(deltaFlyZ)})`
        : " • FLY"
      : "";

    const isForcedMode =
      v.modeLabel === "FORCED MOVE" || v.modeLabel === "TELEPORT";

    let distText: string;
    let border: string;
    let fg: string;

    if (isForcedMode) {
      distText = `⇄ ${ev.effectiveMoveDist.toFixed(2)}" [${v.modeLabel}]`;
      border = v.modeLabel === "TELEPORT" ? "#c084fc" : "#38bdf8";
      fg = v.modeLabel === "TELEPORT" ? "#f3e8ff" : "#e0f2fe";
    } else if (v.isActivelyClamped) {
      if (ev.clampedAtWallBase && ev.shortClimbHeight !== null) {
        distText = `${ev.clampedEffectiveDist.toFixed(
          2
        )}" (Wall Base — Short of +${ev.shortClimbHeight}" Climb) • Ghost ${ev.effectiveMoveDist.toFixed(
          2
        )}"`;
        border = "#fbbf24";
        fg = "#fef3c7";
      } else {
        distText = `${ev.clampedEffectiveDist.toFixed(
          2
        )}" (${v.modeLabel} Cap) • Ghost ${ev.effectiveMoveDist.toFixed(
          2
        )}" (+${ev.overshoot.toFixed(2)}")${flySuffix}`;
        border = "#f07850";
        fg = "#ffd4c2";
      }
    } else if (v.shiftBypass) {
      const capText = formatMoveAllowanceDisplay(
        v.maxMove,
        v.profile.move,
        v.currentState.flags.includes("down")
      );
      distText = `${ev.effectiveMoveDist.toFixed(2)}" / ${v.modeLabel} ${capText}"${flySuffix} [SHIFT FREE]`;
      border = "#f0c75e";
      fg = "#fff1bf";
    } else if (ev.effectiveMoveDist > v.maxMove + 1e-4) {
      const capText = formatMoveAllowanceDisplay(
        v.maxMove,
        v.profile.move,
        v.currentState.flags.includes("down")
      );
      distText = `${ev.effectiveMoveDist.toFixed(2)}" / ${v.modeLabel} ${capText}"${flySuffix} [FREE]`;
      border = "#f09848";
      fg = "#ffd2a6";
    } else {
      const capText = formatMoveAllowanceDisplay(
        v.maxMove,
        v.profile.move,
        v.currentState.flags.includes("down")
      );
      distText = `${ev.effectiveMoveDist.toFixed(2)}" / ${v.modeLabel} ${capText}"${flySuffix}`;
      border = "#7ee0a8";
      fg = "#d8ffea";
    }

    // Collect tactical verticality, obstacle routing/gap, terrain hazard, difficult 2x, and 3D melee proximity callouts
    const callouts: string[] = [];

    if (ev.availableTargetFloors.length >= 2) {
      const floors = ev.availableTargetFloors;
      const curFloorIdx = Math.max(
        0,
        floors.findIndex((f) => Math.abs(f - ev.landingZ) <= 0.2)
      );
      const nextFloorZ = floors[(curFloorIdx + 1) % floors.length];
      const isUnderpass = curFloorIdx < floors.length - 1;
      const curTag = isUnderpass
        ? `⬇ Under Z ${formatSignedInches(ev.landingZ)}`
        : `⬆ Top Z ${formatSignedInches(ev.landingZ)}`;
      const nextTag =
        nextFloorZ < ev.landingZ - 0.1
          ? `Under ${formatSignedInches(nextFloorZ)}`
          : `Top ${formatSignedInches(nextFloorZ)}`;
      callouts.push(`${curTag} • [Alt] ${nextTag}`);
    }

    if (ev.gapTooNarrow) {
      callouts.push("⛔ GAP TOO NARROW");
      border = "#f87171";
    }
    if (ev.routedAroundObstacle) {
      callouts.push("🧱 ROUTED AROUND OBSTACLE");
    }

    if (ev.traversedDifficultPenalty) {
      callouts.push("🌿 DIFFICULT ×2");
    }

    const state = this.store.getState();
    const isChargingDrag =
      v.dragModeAtStart === "charge" ||
      (state.activeActivation?.unitId === v.profile.id &&
        state.activeActivation.movementSlot === "charge");

    const isLandingWithinMeleeOfChargeTarget = (
      landingCenter: Point2D,
      landingZ: number
    ): boolean => {
      if (!isChargingDrag) return false;
      const candidateTargets = this.store
        .getActiveUnitFootprints(v.profile.id)
        .filter((o) => {
          if (o.side === v.profile.side) return false;
          if (
            v.exemptEnemyTargetIds &&
            v.exemptEnemyTargetIds.length > 0 &&
            !v.exemptEnemyTargetIds.includes(o.id)
          ) {
            return false;
          }
          return true;
        });
      for (const tgt of candidateTargets) {
        const g2 = measureBaseEdgeGap2D(
          {
            center: landingCenter,
            rot: v.currentState.rot,
            base: v.profile.base,
          },
          tgt
        ).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, landingZ, tgt.z);
        if (g3 <= meleeRange + 1e-4) return true;
      }
      return false;
    };

    if (!v.profile.fly && this.store.getAutoSnapZ()) {
      if (!ev.clampedAtWallBase && ev.climbEvents.length > 0) {
        const sheerTotal = ev.climbEvents.reduce((s, c) => s + c.climbHeight, 0);
        callouts.push(`[CLIMB +${sheerTotal.toFixed(1)}" • RISKY]`);
      } else if (!ev.clampedAtWallBase && ev.openClimbEvents.length > 0) {
        const openTotal = ev.openClimbEvents.reduce((s, c) => s + c.climbHeight, 0);
        callouts.push(`[⇈ OPEN CLIMB +${openTotal.toFixed(1)}"]`);
      }

      if (ev.gapJumpEvents.length > 0) {
        const lastJump = ev.gapJumpEvents[ev.gapJumpEvents.length - 1];
        callouts.push(
          `[JUMP ${lastJump.gapWidthInches.toFixed(1)}" GAP • RISKY]`
        );
      }

      if (ev.fallEvents.length > 0) {
        const lastFall = ev.fallEvents[ev.fallEvents.length - 1];
        const minDiveDrop = ruleset.movement.divingChargeMinDropInches ?? 3.0;
        const fallPos = lastFall.fallLandingPos ?? ev.landingPos;
        const fallZ = lastFall.fallLandingZ ?? lastFall.toZ;
        if (
          lastFall.dropInches >= minDiveDrop - 1e-4 &&
          isLandingWithinMeleeOfChargeTarget(fallPos, fallZ)
        ) {
          callouts.push(
            `[🦅 DIVING CHARGE -${lastFall.dropInches.toFixed(1)}" • RISKY → +1D MELEE]`
          );
          border = "#38bdf8";
          fg = "#e0f2fe";
        } else {
          callouts.push(
            `[DROP -${lastFall.dropInches.toFixed(1)}" • FALL +${lastFall.bonusInjuryDice} InjD]`
          );
        }
      }
    } else if (v.profile.fly && isChargingDrag) {
      const minDiveDrop = ruleset.movement.divingChargeMinDropInches ?? 3.0;
      const flyDrop = v.startZ - ev.landingZ;
      if (
        flyDrop >= minDiveDrop - 1e-4 &&
        isLandingWithinMeleeOfChargeTarget(ev.landingPos, ev.landingZ)
      ) {
        callouts.push(
          `[🦅 DIVING CHARGE -${flyDrop.toFixed(1)}" • RISKY → +1D MELEE]`
        );
        border = "#38bdf8";
        fg = "#e0f2fe";
      }
    }

    if (ev.traversedHazardTags.includes("mined")) {
      callouts.push("💣 MINED");
    }
    if (ev.dangerousTerrainEvents.length > 0) {
      const ev0 = ev.dangerousTerrainEvents[0];
      const rider = ev0.hasFire
        ? " (FIRE)"
        : ev0.hasGas
        ? " (GAS)"
        : ev0.hasShrapnel
        ? " (SHRAPNEL)"
        : "";
      callouts.push(`[⚠ DANGEROUS${rider} • RISKY]`);
    } else if (ev.traversedHazardTags.includes("dangerous")) {
      callouts.push("⚠ DANGEROUS");
    }

    if (ev.clampedByEngagementBuffer) {
      callouts.push(`⛔ >${meleeRange}" ENEMY BUFFER`);
      border = "#fbbf24";
    }

    if (!isUnitNonBlocking(v.currentState, ruleset.statusFlags)) {
      const others = this.store.getActiveUnitFootprints(v.profile.id);
      let minEnemyGap3D = Number.POSITIVE_INFINITY;
      let exitedFreeStrikes = 0;

      for (const other of others) {
        if (other.side === v.profile.side) continue;
        const gap2D = measureBaseEdgeGap2D(
          {
            center: { x: v.currentState.x, y: v.currentState.y },
            rot: v.currentState.rot,
            base: v.profile.base,
          },
          other
        ).gap2D;
        const gap3D = measureBaseEdgeGap3D(gap2D, v.currentState.z, other.z);
        if (gap3D < minEnemyGap3D) {
          minEnemyGap3D = gap3D;
        }
        if (
          !v.suppressFreeStrikes &&
          v.initialEngagedEnemyIds.includes(other.id) &&
          gap3D > meleeRange + 1e-4
        ) {
          exitedFreeStrikes += 1;
        }
      }

      if (exitedFreeStrikes > 0) {
        callouts.push(
          exitedFreeStrikes > 1
            ? `💀 FREE STRIKE ×${exitedFreeStrikes}`
            : "💀 FREE STRIKE"
        );
        border = "#f87171";
      }

      if (v.startedEngaged && !v.suppressFreeStrikes) {
        if (minEnemyGap3D <= meleeRange + 1e-4) {
          if (minEnemyGap3D <= 0.02) {
            callouts.push(`⚔ BASE CONTACT 0.00"`);
          }
          callouts.push(
            v.requireEndDisengaged
              ? `⚠ RETREAT: END >${meleeRange}"`
              : "⚠ ENGAGED"
          );
        }
      } else if (!v.startedEngaged) {
        if (minEnemyGap3D <= 0.02) {
          callouts.push(`⚔ BASE CONTACT 0.00"`);
          border = "#fde047";
          fg = "#fef9c3";
        } else if (minEnemyGap3D <= meleeRange + 1e-4) {
          callouts.push(`⚔ ≤${meleeRange}" ENEMY`);
          border = "#fb923c";
        }
      }
    }

    const label =
      callouts.length > 0 ? `${distText} • ${callouts.join(" • ")}` : distText;

    ctx.save();
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const halfW = Math.min(
      this.cssWidth * 0.48,
      ctx.measureText(label).width * 0.5 + 14
    );
    ctx.restore();

    const clampedX = Math.max(
      halfW,
      Math.min(this.cssWidth - halfW, anchorScreen.x)
    );
    const clampedY = Math.max(
      20,
      Math.min(this.cssHeight - 20, anchorScreen.y - ryPx - 22)
    );

    this.drawPillLabel(
      ctx,
      clampedX,
      clampedY,
      label,
      "rgba(12, 15, 19, 0.95)",
      border,
      fg
    );
  }

  private drawPolygonVertexHandles(
    ctx: CanvasRenderingContext2D,
    points: Point2D[],
    entityKind: "terrain" | "dz",
    entityId: string
  ): void {
    ctx.save();
    for (let i = 0; i < points.length; i++) {
      const sp = this.worldToScreen(points[i].x, points[i].y);
      const isHovered =
        this.hoveredVertex?.entityKind === entityKind &&
        this.hoveredVertex.entityId === entityId &&
        this.hoveredVertex.vertexIndex === i;

      ctx.beginPath();
      ctx.arc(
        sp.x,
        sp.y,
        isHovered ? VERTEX_HANDLE_RADIUS_PX + 1.5 : VERTEX_HANDLE_RADIUS_PX,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = isHovered ? "#fff1b8" : "#f0c75e";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#111317";
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawPillLabel(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    bg: string,
    border: string,
    fg: string
  ): void {
    ctx.save();
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const padX = 10;
    const h = 22;
    const w = ctx.measureText(text).width + padX * 2;
    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.25;
    roundRectPath(ctx, cx - w / 2, cy - h / 2, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  private drawCombatTargetingOverlay(ctx: CanvasRenderingContext2D): void {
    if (!this.callbacks.getCombatTargetingOverlay) return;
    const hoveredUnitId =
      this.hovered?.kind === "unit" ? this.hovered.id : null;
    const spec = this.callbacks.getCombatTargetingOverlay(
      hoveredUnitId,
      this.lastCursorWorld
    );
    if (!spec) return;

    const state = this.store.getState();
    const atkProfile = this.store.findUnitProfile(spec.attackerId);
    const atkState = state.units[spec.attackerId];

    // 1. Optional faint weapon max-range contour around attacker
    if (
      atkProfile &&
      atkState &&
      typeof spec.maxRangeInches === "number" &&
      spec.maxRangeInches > 0
    ) {
      const { rx, ry } = getBaseRadiiInches(atkProfile.base);
      const centerSc = this.worldToScreen(atkState.x, atkState.y);
      ctx.save();
      ctx.translate(centerSc.x, centerSc.y);
      ctx.rotate((atkState.rot * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(
        0,
        0,
        (rx + spec.maxRangeInches) * this.pxPerInch,
        (ry + spec.maxRangeInches) * this.pxPerInch,
        0,
        0,
        Math.PI * 2
      );
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = "rgba(240, 199, 94, 0.35)";
      ctx.stroke();
      ctx.restore();
    }

    // 2. Optional BLAST radius preview circle + unit splash highlights (including 1" friendly melee chain-splash!)
    if (spec.blastCircle && spec.blastCircle.radiusInches > 0) {
      const bc = spec.blastCircle;
      const centerSc = this.worldToScreen(bc.center.x, bc.center.y);
      const radPx = bc.radiusInches * this.pxPerInch;

      ctx.save();
      ctx.beginPath();
      ctx.arc(centerSc.x, centerSc.y, radPx, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = "rgba(248, 113, 113, 0.85)";
      ctx.stroke();
      ctx.restore();

      const drawUnitSplashRing = (
        uid: string,
        stroke: string,
        fill: string,
        tagText?: string
      ): void => {
        const up = this.store.findUnitProfile(uid);
        const us = state.units[uid];
        if (!up || !us) return;
        const { rx, ry } = getBaseRadiiInches(up.base);
        const sc = this.worldToScreen(us.x, us.y);
        ctx.save();
        ctx.translate(sc.x, sc.y);
        ctx.rotate((us.rot * Math.PI) / 180);
        ctx.beginPath();
        ctx.ellipse(
          0,
          0,
          rx * this.pxPerInch + 6,
          ry * this.pxPerInch + 6,
          0,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = stroke;
        ctx.stroke();
        ctx.restore();

        if (tagText) {
          this.drawPillLabel(
            ctx,
            sc.x,
            sc.y - ry * this.pxPerInch - 16,
            tagText,
            "rgba(24, 15, 10, 0.94)",
            stroke,
            "#fde68a"
          );
        }
      };

      for (const eid of bc.enemyUnitIds) {
        drawUnitSplashRing(eid, "#ef4444", "rgba(239, 68, 68, 0.2)");
      }
      for (const fid of bc.friendlySplashUnitIds) {
        drawUnitSplashRing(
          fid,
          "#f59e0b",
          "rgba(245, 158, 11, 0.24)",
          "⚠ FRIENDLY BLAST"
        );
      }
      for (const cid of bc.meleeChainFriendlyUnitIds) {
        drawUnitSplashRing(
          cid,
          "#fb923c",
          "rgba(251, 146, 60, 0.28)",
          '⚠ 1" MELEE SPLASH'
        );
      }
    }

    // 3. Sightline ray from attacker perimeter to hovered/locked target
    const p1 = this.worldToScreen(spec.fromWorld.x, spec.fromWorld.y);
    const p2 = this.worldToScreen(spec.toWorld.x, spec.toWorld.y);

    const strokeByTone: Record<CombatCanvasOverlaySpec["lineTone"], string> = {
      clear: "#34d399",
      cover: "#fbbf24",
      blocked: "#f87171",
      melee: "#f0c75e",
    };
    const stroke = strokeByTone[spec.lineTone];

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineWidth = 2.5;
    if (!spec.legal || spec.lineTone === "blocked") {
      ctx.setLineDash([6, 5]);
    }
    ctx.strokeStyle = stroke;
    ctx.stroke();

    // Reticle ring at target point
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(p2.x, p2.y, 7, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();

    // 4. Midpoint range / LoS / Cover / Elevation pill strip
    if (spec.badges.length > 0) {
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5 - 14;
      const joined = spec.badges.map((b) => b.text).join(" • ");
      const hasBad = spec.badges.some((b) => b.tone === "bad");
      const hasWarn = spec.badges.some((b) => b.tone === "warn");
      const pillBorder = hasBad ? "#f87171" : hasWarn ? "#fbbf24" : "#34d399";
      const pillFg = hasBad ? "#fecaca" : hasWarn ? "#fef3c7" : "#d1fae5";
      this.drawPillLabel(
        ctx,
        Math.max(90, Math.min(this.cssWidth - 90, midX)),
        Math.max(22, Math.min(this.cssHeight - 22, midY)),
        joined,
        "rgba(12, 15, 20, 0.94)",
        pillBorder,
        pillFg
      );
    }
  }

  /**
   * Draws subtle Cover-Hug arcs & miniature shield pips along any adjacent qualifying terrain
   * piece within `coverContactToleranceInches` (`0.5"`):
   * - During unit drag/move: highlights every qualifying terrain wall/parapet within `0.5"` so
   *   the player knows before releasing that the unit can claim Cover from that piece.
   * - During Combat Targeting / LoS hover: shows shield pips on the target's adjacent walls,
   *   glowing bright amber-emerald when that wall actively blocks/grants Cover against the current
   *   sightline, and muted brass-slate when flanked.
   */
  private drawCoverHugFeedback(
    ctx: CanvasRenderingContext2D,
    activeDragVisuals: ActiveUnitDragVisuals | null
  ): void {
    const state = this.store.getState();
    if (state.terrain.length === 0) return;
    const ruleset = this.store.getRuleset();
    const tol =
      ruleset.los?.coverContactToleranceInches ??
      ruleset.los?.coverContactEpsilonInches ??
      0.5;
    const minH = ruleset.los?.coverMinHeightInches ?? 0.5;
    const infTags = ruleset.los?.infiniteHeightTags;

    interface CoverHugSubject {
      profile: UnitProfile;
      pos: UnitState;
      observerProfile?: UnitProfile;
      observerState?: UnitState;
    }

    const subjects: CoverHugSubject[] = [];

    if (activeDragVisuals) {
      subjects.push({
        profile: activeDragVisuals.profile,
        pos: activeDragVisuals.currentState,
      });
    } else {
      const ct = this.store.getCombatTargeting();
      if (ct) {
        const obsProf = this.store.findUnitProfile(ct.attackerId);
        const obsState = state.units[ct.attackerId];
        const candTargetId =
          ct.lockedTargetUnitId ??
          (this.hovered?.kind === "unit" && this.hovered.id !== ct.attackerId
            ? this.hovered.id
            : null);
        if (candTargetId) {
          const tgtProf = this.store.findUnitProfile(candTargetId);
          const tgtState = state.units[candTargetId];
          if (tgtProf && tgtState && !isUnitNonBlocking(tgtState, ruleset.statusFlags)) {
            subjects.push({
              profile: tgtProf,
              pos: tgtState,
              observerProfile: obsProf,
              observerState: obsState,
            });
          }
        }
      } else {
        const losPair = this.store.getLoSPair();
        if (losPair) {
          const obsProf = this.store.findUnitProfile(losPair.observerId);
          const obsState = state.units[losPair.observerId];
          const tgtProf = this.store.findUnitProfile(losPair.targetId);
          const tgtState = state.units[losPair.targetId];
          if (tgtProf && tgtState && !isUnitNonBlocking(tgtState, ruleset.statusFlags)) {
            subjects.push({
              profile: tgtProf,
              pos: tgtState,
              observerProfile: obsProf,
              observerState: obsState,
            });
          }
        }
      }
    }

    if (subjects.length === 0) return;

    for (const subj of subjects) {
      const contacts = computeUnitCoverHugContacts({
        unitProfile: subj.profile,
        unitPos: subj.pos,
        terrain: state.terrain,
        contactToleranceInches: tol,
        minHeightInches: minH,
        infiniteHeightTags: infTags,
      });
      if (contacts.length === 0) continue;

      let activeCoverTerrainId: string | null = null;
      const hasObserver = Boolean(subj.observerProfile && subj.observerState);
      if (subj.observerProfile && subj.observerState) {
        const cov = evaluateTargetCover25D({
          observerProfile: subj.observerProfile,
          observerState: subj.observerState,
          targetProfile: subj.profile,
          targetState: subj.pos,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          allowDugIn: false,
          contactToleranceInches: tol,
          minHeightInches: minH,
          infiniteHeightTags: infTags,
        });
        if (cov.hasCover && cov.terrainId) {
          activeCoverTerrainId = cov.terrainId;
        }
      }

      const { rx, ry } = getBaseRadiiInches(subj.profile.base);
      const centerSc = this.worldToScreen(subj.pos.x, subj.pos.y);

      for (const c of contacts) {
        const isGrantingAgainstRay =
          !hasObserver ||
          (activeCoverTerrainId !== null &&
            (activeCoverTerrainId === c.terrainId ||
              Boolean(c.mergedTerrainIds?.includes(activeCoverTerrainId))));
        const primaryStroke = !hasObserver
          ? "#34d399"
          : isGrantingAgainstRay
          ? "#fbbf24"
          : "rgba(148, 163, 184, 0.55)";
        const glowStroke = !hasObserver
          ? "rgba(52, 211, 153, 0.28)"
          : isGrantingAgainstRay
          ? "rgba(251, 191, 36, 0.32)"
          : "rgba(148, 163, 184, 0.16)";

        const terrSc = this.worldToScreen(
          c.terrainEdgePoint.x,
          c.terrainEdgePoint.y
        );
        const baseSc = this.worldToScreen(c.baseEdgePoint.x, c.baseEdgePoint.y);

        // Screen-space angle from unit center toward terrain contact (note Y-flip!)
        const screenAngle = Math.atan2(
          terrSc.y - centerSc.y,
          terrSc.x - centerSc.x
        );
        const avgRadPx = ((rx + ry) * 0.5) * this.pxPerInch + 4;

        ctx.save();
        // 1. Subtle Cover-Hug Arc along the base rim facing the wall
        ctx.beginPath();
        ctx.arc(
          centerSc.x,
          centerSc.y,
          avgRadPx,
          screenAngle - 0.54,
          screenAngle + 0.54
        );
        ctx.lineWidth = 4.5;
        ctx.lineCap = "round";
        ctx.strokeStyle = glowStroke;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(
          centerSc.x,
          centerSc.y,
          avgRadPx,
          screenAngle - 0.5,
          screenAngle + 0.5
        );
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.strokeStyle = primaryStroke;
        ctx.stroke();

        // 2. Short tether + highlighted 0.8" edge bar along the terrain boundary
        if (c.gap2D > 0.03) {
          ctx.beginPath();
          ctx.moveTo(baseSc.x, baseSc.y);
          ctx.lineTo(terrSc.x, terrSc.y);
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = primaryStroke;
          ctx.stroke();
          ctx.setLineDash([]);
        }

        const halfTickPx = Math.min(18, Math.max(8, 0.45 * this.pxPerInch));
        // Note: world +y flips to screen -y
        const tx = c.edgeTangent.x;
        const ty = -c.edgeTangent.y;
        ctx.beginPath();
        ctx.moveTo(terrSc.x - tx * halfTickPx, terrSc.y - ty * halfTickPx);
        ctx.lineTo(terrSc.x + tx * halfTickPx, terrSc.y + ty * halfTickPx);
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.strokeStyle = primaryStroke;
        ctx.stroke();

        // 3. Tiny Vector Shield Crest Pip centered on `terrSc`
        this.drawMiniShieldPip(
          ctx,
          terrSc.x,
          terrSc.y,
          isGrantingAgainstRay ? primaryStroke : "#94a3b8",
          !hasObserver
            ? "rgba(6, 36, 28, 0.95)"
            : isGrantingAgainstRay
            ? "rgba(42, 28, 6, 0.95)"
            : "rgba(15, 23, 34, 0.88)"
        );
        ctx.restore();
      }
    }
  }

  private drawMiniShieldPip(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    stroke: string,
    fill: string
  ): void {
    const w = 6.2;
    const h = 7.4;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.lineTo(w, -h * 0.62);
    ctx.lineTo(w * 0.88, h * 0.12);
    ctx.quadraticCurveTo(w * 0.45, h * 0.72, 0, h);
    ctx.quadraticCurveTo(-w * 0.45, h * 0.72, -w * 0.88, h * 0.12);
    ctx.lineTo(-w, -h * 0.62);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    // Inner vertical shield spine accent
    ctx.beginPath();
    ctx.moveTo(0, -h * 0.55);
    ctx.lineTo(0, h * 0.58);
    ctx.lineWidth = 1;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();
  }

  private drawScenarioOverlayUnderlay(
    ctx: CanvasRenderingContext2D,
    overlay: ScenarioCanvasOverlaySpec
  ): void {
    ctx.save();

    // 1. Deployment +6" Infiltrator Guide Lines
    for (const line of overlay.guideLines) {
      const a = this.worldToScreen(line.p1.x, line.p1.y);
      const b = this.worldToScreen(line.p2.x, line.p2.y);
      const isSouth = line.side === "south";
      const stroke = isSouth
        ? "rgba(92, 190, 209, 0.55)"
        : "rgba(214, 92, 102, 0.55)";

      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5 + (isSouth ? -10 : 10);
      ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(line.label).width;
      const pw = tw + 14;
      const ph = 16;
      roundRectPath(ctx, midX - pw * 0.5, midY - ph * 0.5, pw, ph, 4);
      ctx.fillStyle = "rgba(12, 15, 19, 0.86)";
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = isSouth ? "#7dd3fc" : "#fda4af";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(line.label, midX, midY);
      ctx.restore();
    }

    // 2. Objective Control Rings around the 5 Objective Ruins
    for (const obj of overlay.objectives) {
      const sp = this.worldToScreen(obj.center.x, obj.center.y);
      const rPx = Math.max(18, obj.radiusInches * this.pxPerInch);
      let ringStroke = "rgba(212, 168, 67, 0.52)";
      let ringFill = "rgba(212, 168, 67, 0.04)";
      if (obj.controlledBy === "south") {
        ringStroke = "rgba(92, 190, 209, 0.78)";
        ringFill = "rgba(38, 118, 135, 0.09)";
      } else if (obj.controlledBy === "north") {
        ringStroke = "rgba(214, 92, 102, 0.78)";
        ringFill = "rgba(156, 40, 52, 0.09)";
      } else if (obj.controlledBy === "contested") {
        ringStroke = "rgba(250, 204, 21, 0.82)";
        ringFill = "rgba(250, 204, 21, 0.08)";
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = ringFill;
      ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = obj.controlledBy === "neutral" ? 1.4 : 2.1;
      ctx.strokeStyle = ringStroke;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  private drawScenarioOverlayTop(
    ctx: CanvasRenderingContext2D,
    overlay: ScenarioCanvasOverlaySpec,
    resolvedObjectiveMedallions?: ReadonlyMap<string, Point2D>
  ): void {
    ctx.save();

    // 1. Unified Compact Objective Medallion (`⊕ OBJ 1` / `⊕ OBJ 1 • SOUTH 1:0`)
    for (const obj of overlay.objectives) {
      const sp = this.worldToScreen(obj.center.x, obj.center.y);
      const badgeText = formatObjectiveMedallionText({
        idOrLabel: obj.objectiveId || obj.label,
        controlledBy: obj.controlledBy,
        southCount: obj.southCount,
        northCount: obj.northCount,
      });
      let fg = "#f3cf7a";
      let border = "rgba(212, 168, 67, 0.78)";
      if (obj.controlledBy === "south") {
        fg = "#7dd3fc";
        border = "#38bdf8";
      } else if (obj.controlledBy === "north") {
        fg = "#fda4af";
        border = "#f43f5e";
      } else if (obj.controlledBy === "contested") {
        fg = "#fde047";
        border = "#eab308";
      }

      const discRadiusPx = Math.max(10, 0.58 * this.pxPerInch);
      const resolved = resolvedObjectiveMedallions?.get(
        `overlay:${obj.objectiveId}`
      );
      const px = resolved ? resolved.x : sp.x;
      const py = resolved ? resolved.y : sp.y + discRadiusPx + 11;
      ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(badgeText).width;
      const pw = tw + 12;
      const ph = 15;
      roundRectPath(ctx, px - pw * 0.5, py - ph * 0.5, pw, ph, 7.5);
      ctx.fillStyle = "rgba(11, 14, 19, 0.92)";
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = 1.15;
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, px, py + 0.5);
    }

    // 2. Interactive Deployment Placement Ghost
    const ghost = overlay.deployGhost;
    if (ghost) {
      const sp = this.worldToScreen(ghost.center.x, ghost.center.y);
      const { rx, ry } = getBaseRadiiInches(ghost.base);
      const rxPx = rx * this.pxPerInch;
      const ryPx = ry * this.pxPerInch;
      const stroke = ghost.valid ? "#34d399" : "#f87171";
      const fill = ghost.valid
        ? "rgba(16, 185, 129, 0.25)"
        : "rgba(239, 68, 68, 0.25)";

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((ghost.rot * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.setLineDash(ghost.valid ? [] : [5, 3]);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = stroke;
      ctx.stroke();
      ctx.restore();

      const pillText = ghost.valid
        ? `DEPLOY [${ghost.code}]`
        : `${ghost.code}: ${ghost.reason ?? "Illegal placement"}`;
      ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(pillText).width;
      const pw = tw + 14;
      const ph = 19;
      const py = sp.y - Math.max(rxPx, ryPx) - 16;
      roundRectPath(ctx, sp.x - pw * 0.5, py - ph * 0.5, pw, ph, 4);
      ctx.fillStyle = "rgba(11, 14, 18, 0.92)";
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = ghost.valid ? "#a7f3d0" : "#fecaca";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pillText, sp.x, py);
    }

    ctx.restore();
  }
}

/* ============================================================================
 * Visual Helpers
 * ========================================================================== */

function getTerrainVisualStyle(piece: TerrainPiece): {
  fill: string;
  stroke: string;
  borderWidth: number;
  dashed: boolean;
} {
  if (piece.tags.includes("smoke")) {
    return {
      fill: "rgba(148, 163, 184, 0.36)",
      stroke: "#cbd5e1",
      borderWidth: 2,
      dashed: true,
    };
  }
  if (
    piece.partRole === "ladder" ||
    piece.tags.includes("ladder") ||
    piece.tags.includes("stairs") ||
    piece.tags.includes("ramp") ||
    piece.tags.includes("climb_device")
  ) {
    return {
      fill: "rgba(20, 74, 58, 0.78)",
      stroke: "#34d399",
      borderWidth: 1.9,
      dashed: false,
    };
  }
  if (piece.partRole === "window") {
    return {
      fill: "rgba(168, 130, 72, 0.56)",
      stroke: "#facc15",
      borderWidth: 1.8,
      dashed: true,
    };
  }
  if (piece.partRole === "wall" || piece.tags.includes("wall")) {
    return {
      fill: "rgba(44, 50, 60, 0.90)",
      stroke: "#cbd5e1",
      borderWidth: 2.1,
      dashed: false,
    };
  }
  if (piece.tags.includes("bridge")) {
    return {
      fill: "rgba(116, 86, 52, 0.72)",
      stroke: "#d9a76a",
      borderWidth: 2.0,
      dashed: false,
    };
  }
  if (
    (piece.partRole === "floor" && piece.floorZ > 0.5) ||
    (piece.floorZ > 3.5 && piece.tags.includes("elevated"))
  ) {
    return {
      fill:
        piece.floorZ > 3.5
          ? "rgba(88, 76, 108, 0.68)"
          : "rgba(68, 82, 96, 0.64)",
      stroke: piece.floorZ > 3.5 ? "#d8b4fe" : "#93c5fd",
      borderWidth: 1.9,
      dashed: false,
    };
  }
  if (piece.tags.includes("impassable") && !piece.tags.includes("blocking")) {
    return {
      fill: "rgba(32, 16, 18, 0.88)",
      stroke: "#f87171",
      borderWidth: 2.1,
      dashed: true,
    };
  }
  if (piece.tags.includes("impassable")) {
    return {
      fill: "rgba(30, 34, 40, 0.92)",
      stroke: "#e2e8f0",
      borderWidth: 2.3,
      dashed: false,
    };
  }
  if (piece.tags.includes("dangerous_fire")) {
    return {
      fill: "rgba(180, 52, 20, 0.48)",
      stroke: "#fb923c",
      borderWidth: 1.9,
      dashed: true,
    };
  }
  if (piece.tags.includes("dangerous_gas")) {
    return {
      fill: "rgba(116, 148, 28, 0.42)",
      stroke: "#bef264",
      borderWidth: 1.9,
      dashed: true,
    };
  }
  if (piece.tags.includes("trench_wall") && piece.floorZ > 0) {
    return {
      fill: "rgba(86, 72, 52, 0.64)",
      stroke: "#c2a174",
      borderWidth: 2.0,
      dashed: false,
    };
  }
  if (piece.presetId === "blocker") {
    return {
      fill: "rgba(52, 58, 68, 0.82)",
      stroke: "#cbd5e1",
      borderWidth: 2.1,
      dashed: false,
    };
  }
  if (piece.presetId === "ruin") {
    return {
      fill: "rgba(74, 82, 94, 0.58)",
      stroke: "#a3b1c2",
      borderWidth: 1.8,
      dashed: false,
    };
  }
  if (piece.presetId === "low_wall") {
    return {
      fill: "rgba(126, 102, 66, 0.62)",
      stroke: "#deb97e",
      borderWidth: 1.8,
      dashed: false,
    };
  }
  if (piece.presetId === "hill") {
    return {
      fill: "rgba(74, 92, 62, 0.48)",
      stroke: "#9ebd84",
      borderWidth: 1.8,
      dashed: false,
    };
  }
  if (piece.presetId === "trench" || piece.tags.includes("trench")) {
    return {
      fill: "rgba(33, 25, 20, 0.8)",
      stroke: "#9c7853",
      borderWidth: 2,
      dashed: false,
    };
  }
  if (piece.tags.includes("mined")) {
    return {
      fill: "rgba(154, 52, 18, 0.44)",
      stroke: "#fb923c",
      borderWidth: 1.9,
      dashed: true,
    };
  }
  if (piece.presetId === "barbed_wire") {
    return {
      fill: "rgba(104, 56, 38, 0.46)",
      stroke: "#e58e65",
      borderWidth: 1.8,
      dashed: true,
    };
  }
  if (piece.presetId === "dangerous" || piece.tags.includes("dangerous")) {
    return {
      fill: "rgba(138, 48, 34, 0.42)",
      stroke: "#e06d53",
      borderWidth: 1.6,
      dashed: true,
    };
  }
  return {
    fill: "rgba(94, 80, 58, 0.42)",
    stroke: "#bfa378",
    borderWidth: 1.6,
    dashed: true,
  };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function formatSignedInches(val: number): string {
  if (val > 0) return `+${val}"`;
  return `${val}"`;
}

function formatMoveAllowanceDisplay(
  val: number,
  baseMove: number,
  isDown: boolean
): string {
  if (Math.abs(val - Math.round(val)) < 1e-4) {
    return isDown || val < baseMove - 1e-4
      ? val.toFixed(1)
      : `${Math.round(val)}`;
  }
  if (Math.abs(val * 10 - Math.round(val * 10)) < 1e-3) {
    return val.toFixed(1);
  }
  return val.toFixed(2);
}

/**
 * Strict `partRole` filter for `Z +X"` floor elevation badges:
 * ONLY walkable `"floor"`, `"bank"`, or `"trench_lane"` surfaces with `floorZ !== 0`
 * (or legacy/standalone non-wall/non-ladder terrain), NEVER `"window"`, `"wall"`,
 * `"cover"`, `"ladder"`, or `"footprint"` sub-parts.
 */
export function isFloorElevationPillCandidate(piece: TerrainPiece): boolean {
  if (piece.points.length < 3) return false;
  if (Math.abs(piece.floorZ) <= 0.05) return false;
  if (piece.partRole) {
    return (
      piece.partRole === "floor" ||
      piece.partRole === "bank" ||
      piece.partRole === "trench_lane"
    );
  }
  return (
    !piece.tags.includes("impassable") &&
    !piece.tags.includes("wall") &&
    !piece.tags.includes("ladder") &&
    !piece.tags.includes("stairs") &&
    !piece.tags.includes("ramp") &&
    !piece.tags.includes("climb_device") &&
    !piece.tags.includes("smoke")
  );
}

function polygonUnsignedArea(points: readonly Point2D[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function arePolygonsTouchingOrAdjacent(
  polyA: Point2D[],
  polyB: Point2D[],
  maxGapInches = 0.25
): boolean {
  for (const pt of polyA) {
    if (
      pointInPolygon(pt, polyB) ||
      distanceToPolygonEdges(pt, polyB) <= maxGapInches
    ) {
      return true;
    }
  }
  for (const pt of polyB) {
    if (
      pointInPolygon(pt, polyA) ||
      distanceToPolygonEdges(pt, polyA) <= maxGapInches
    ) {
      return true;
    }
  }
  for (let i = 0; i < polyA.length; i++) {
    const mid = {
      x: (polyA[i].x + polyA[(i + 1) % polyA.length].x) * 0.5,
      y: (polyA[i].y + polyA[(i + 1) % polyA.length].y) * 0.5,
    };
    if (
      pointInPolygon(mid, polyB) ||
      distanceToPolygonEdges(mid, polyB) <= maxGapInches
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Deduplicates co-elevated adjacent floor slabs so a continuous deck at the same `floorZ`
 * displays one clean `Z +X"` pill while distinct elevation tiers (e.g. `+3"` & `+6"` on
 * `2-Story Sniper Tower`) or separated walkways across a chasm each display their own badge.
 */
export function selectRepresentativeFloorPillIds(
  terrain: readonly TerrainPiece[]
): Set<string> {
  const candidates = terrain.filter(isFloorElevationPillCandidate);
  const visited = new Set<string>();
  const kept = new Set<string>();

  for (let i = 0; i < candidates.length; i++) {
    const seed = candidates[i];
    if (visited.has(seed.id)) continue;

    const cluster: TerrainPiece[] = [seed];
    visited.add(seed.id);
    for (let q = 0; q < cluster.length; q++) {
      const cur = cluster[q];
      for (let j = 0; j < candidates.length; j++) {
        const other = candidates[j];
        if (visited.has(other.id)) continue;
        if (Math.abs(cur.floorZ - other.floorZ) > 0.05) continue;
        if (
          arePolygonsTouchingOrAdjacent(cur.points, other.points, 0.25)
        ) {
          visited.add(other.id);
          cluster.push(other);
        }
      }
    }

    let best = cluster[0];
    let bestArea = polygonUnsignedArea(best.points);
    for (let k = 1; k < cluster.length; k++) {
      const area = polygonUnsignedArea(cluster[k].points);
      if (area > bestArea) {
        best = cluster[k];
        bestArea = area;
      }
    }
    kept.add(best.id);
  }

  return kept;
}

/**
 * Finds an uncovered interior world anchor for a floor deck's `Z +X"` badge so lower-tier
 * badges (e.g. `+3"` Tier-1 deck under a `+6"` Crow's Nest, or L-shaped decks) sit cleanly
 * on the visible playable floor rather than underneath an upper story or wall.
 */
export function computeFloorPillWorldAnchor(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): Point2D {
  const rawCentroid = polygonCentroid(piece.points);
  const upperOverlays = allTerrain.filter(
    (other) =>
      other.id !== piece.id &&
      other.points.length >= 3 &&
      (other.floorZ > piece.floorZ + 0.25 ||
        (other.blockingZ > piece.floorZ + 0.25 &&
          (other.partRole === "wall" ||
            other.partRole === "window" ||
            other.partRole === "doorway" ||
            other.partRole === "breach" ||
            other.partRole === "ladder")))
  );

  const isUncoveredInterior = (pt: Point2D): boolean => {
    if (!pointInPolygon(pt, piece.points)) return false;
    for (const ov of upperOverlays) {
      if (pointInPolygon(pt, ov.points)) return false;
    }
    return true;
  };

  if (
    isUncoveredInterior(rawCentroid) &&
    distanceToPolygonEdges(rawCentroid, piece.points) >= 0.45 &&
    upperOverlays.every(
      (ov) => distanceToPolygonEdges(rawCentroid, ov.points) >= 0.35
    )
  ) {
    return rawCentroid;
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of piece.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  let bestPt: Point2D | null = null;
  let bestClearance = -1;
  const steps = 6;
  for (let ix = 1; ix <= steps; ix++) {
    const x = minX + ((maxX - minX) * ix) / (steps + 1);
    for (let iy = 1; iy <= steps; iy++) {
      const y = minY + ((maxY - minY) * iy) / (steps + 1);
      const cand = { x, y };
      if (!isUncoveredInterior(cand)) continue;
      let clearance = distanceToPolygonEdges(cand, piece.points);
      for (const ov of upperOverlays) {
        clearance = Math.min(clearance, distanceToPolygonEdges(cand, ov.points));
      }
      if (clearance > bestClearance) {
        bestClearance = clearance;
        bestPt = cand;
      }
    }
  }

  return bestPt ?? rawCentroid;
}

function findConnectedUpperDeckFloorZ(
  ladderPiece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): number | null {
  let bestUpperZ: number | null = null;
  for (const other of allTerrain) {
    if (other.id === ladderPiece.id || other.points.length < 3) continue;
    if (!isFloorElevationPillCandidate(other)) continue;
    if (other.floorZ <= ladderPiece.floorZ + 0.45) continue;
    if (!arePolygonsTouchingOrAdjacent(ladderPiece.points, other.points, 0.35)) {
      continue;
    }
    if (bestUpperZ === null || other.floorZ > bestUpperZ) {
      bestUpperZ = roundCoord(other.floorZ);
    }
  }
  return bestUpperZ;
}

function computeMaxPolygonEdgeLength(points: readonly Point2D[]): number {
  let maxLen = 0;
  for (let i = 0; i < points.length; i++) {
    const d = distance2D(points[i], points[(i + 1) % points.length]);
    if (d > maxLen) maxLen = d;
  }
  return maxLen;
}

export interface UnitUnderDeckNormalVisualStyle {
  isUnderDeckShaded: boolean;
  blurred: boolean;
  filter: string;
  alphaMultiplier: number;
  discAlphaMultiplier: number;
  coolShadowOverlayAlpha: number;
}

/**
 * Computes Normal-view light out-of-focus treatment (`blur(0.85px)` + `0.78` alpha)
 * for units standing underneath a suspended bridge/overhang (`unit.z < deck.floorZ`),
 * snapping back to `0px` blur / `1.0` crisp opacity when Tactical X-Ray is ON or while
 * actively dragged, hovered, or targeted.
 */
export function computeUnderDeckUnitVisualStyle(input: {
  xrayActive: boolean;
  isUnderOverhangingDeck: boolean;
  isActivelyDragged: boolean;
  isHoveredOrTargeted?: boolean;
}): UnitUnderDeckNormalVisualStyle {
  if (
    input.xrayActive ||
    !input.isUnderOverhangingDeck ||
    input.isActivelyDragged ||
    input.isHoveredOrTargeted
  ) {
    return {
      isUnderDeckShaded: false,
      blurred: false,
      filter: "none",
      alphaMultiplier: 1,
      discAlphaMultiplier: 1,
      coolShadowOverlayAlpha: 0,
    };
  }
  return {
    isUnderDeckShaded: true,
    blurred: true,
    filter: "blur(0.85px)",
    alphaMultiplier: 0.78,
    discAlphaMultiplier: 1,
    coolShadowOverlayAlpha: 0.14,
  };
}

export function shouldUseOuterMarginNameplate(piece: TerrainPiece): boolean {
  if (piece.compoundId) return false;
  if (
    piece.partRole === "wall" ||
    piece.partRole === "window" ||
    piece.partRole === "doorway" ||
    piece.partRole === "cover" ||
    piece.partRole === "landmark"
  ) {
    return false;
  }
  if (piece.tags.includes("impassable") || piece.tags.includes("non_standable")) {
    return false;
  }
  return true;
}

export function computeOuterMarginNameplateBox(input: {
  anchorScreenX: number;
  southScreenY: number;
  northScreenY: number;
  minWorldY: number;
  boxHeightPx: number;
  viewportHeightPx: number;
}): { cx: number; cy: number; side: "south" | "north" } {
  const southCy = input.southScreenY + input.boxHeightPx * 0.5 + 7;
  if (
    input.minWorldY < 2.2 ||
    southCy + input.boxHeightPx * 0.5 > input.viewportHeightPx - 16
  ) {
    return {
      cx: input.anchorScreenX,
      cy: input.northScreenY - input.boxHeightPx * 0.5 - 7,
      side: "north",
    };
  }
  return {
    cx: input.anchorScreenX,
    cy: southCy,
    side: "south",
  };
}

export interface ScreenBadgeBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  text?: string;
}

/**
 * Deduplicates and nudges screen-space badges (`🧗 +X"`, `⇈`, `Z +X"`, aperture tags)
 * across a shared `placedBoxes` pass so multi-tier edges, walkways, and openings
 * never render overlapping pills.
 */
export function placeNonOverlappingXRayBadge(input: {
  cx: number;
  cy: number;
  width: number;
  height: number;
  text: string;
  placedBoxes: ScreenBadgeBox[];
  tangentDir?: Point2D;
  normalDir?: Point2D;
  edgeLenPx?: number;
  paddingPx?: number;
  inwardStepsPx?: readonly number[];
  isValidCandidate?: (cand: Point2D) => boolean;
}): Point2D | null {
  const pad = input.paddingPx ?? 3;
  const hw = input.width * 0.5;
  const hh = input.height * 0.5;

  // Deduplicate identical pill text at virtually the same seam location
  for (const b of input.placedBoxes) {
    if (b.text === input.text) {
      const bcx = (b.minX + b.maxX) * 0.5;
      const bcy = (b.minY + b.maxY) * 0.5;
      if (Math.hypot(bcx - input.cx, bcy - input.cy) <= 18) {
        return null;
      }
    }
  }

  const collides = (x: number, y: number): boolean => {
    const minX = x - hw - pad;
    const maxX = x + hw + pad;
    const minY = y - hh - pad;
    const maxY = y + hh + pad;
    for (const b of input.placedBoxes) {
      if (
        b.maxX >= minX &&
        b.minX <= maxX &&
        b.maxY >= minY &&
        b.minY <= maxY
      ) {
        return true;
      }
    }
    return false;
  };

  const candidates: Point2D[] = [{ x: input.cx, y: input.cy }];
  const tx = input.tangentDir?.x ?? 1;
  const ty = input.tangentDir?.y ?? 0;
  const nx = input.normalDir?.x ?? 0;
  const ny = input.normalDir?.y ?? 1;
  const maxTanShift =
    input.edgeLenPx !== undefined
      ? Math.max(0, input.edgeLenPx * 0.45 - hw * 0.25)
      : Math.max(48, input.width + pad + 6);

  const tanClear = Math.ceil(input.width + pad + 2);
  const normClear = Math.ceil(input.height + pad + 2);

  if (input.inwardStepsPx && input.inwardStepsPx.length > 0) {
    for (const inStep of input.inwardStepsPx) {
      candidates.push({
        x: input.cx + nx * inStep,
        y: input.cy + ny * inStep,
      });
    }
    for (const inStep of [0, 6, 12]) {
      for (const tStep of [normClear, -normClear, normClear * 1.8, -normClear * 1.8]) {
        candidates.push({
          x: input.cx + nx * inStep + tx * tStep,
          y: input.cy + ny * inStep + ty * tStep,
        });
      }
    }
  }

  for (const shift of [8, -8, 14, -14, 22, -22, tanClear, -tanClear]) {
    if (Math.abs(shift) <= maxTanShift + 1e-3) {
      candidates.push({
        x: input.cx + tx * shift,
        y: input.cy + ty * shift,
      });
    }
  }
  for (const nShift of [6, -6, 11, -11, normClear, -normClear, normClear * 2, -normClear * 2]) {
    candidates.push({
      x: input.cx + nx * nShift,
      y: input.cy + ny * nShift,
    });
    if (maxTanShift >= 10) {
      const stepT = Math.min(18, maxTanShift);
      candidates.push({
        x: input.cx + tx * stepT + nx * nShift,
        y: input.cy + ty * stepT + ny * nShift,
      });
      candidates.push({
        x: input.cx - tx * stepT + nx * nShift,
        y: input.cy - ty * stepT + ny * nShift,
      });
    }
  }

  for (const cand of candidates) {
    if (input.isValidCandidate && !input.isValidCandidate(cand)) {
      continue;
    }
    if (!collides(cand.x, cand.y)) {
      input.placedBoxes.push({
        minX: cand.x - hw,
        maxX: cand.x + hw,
        minY: cand.y - hh,
        maxY: cand.y + hh,
        text: input.text,
      });
      return cand;
    }
  }

  return null;
}

export interface ComputedXRayLedgeSegment {
  pieceId: string;
  groupKey: string;
  pieceFloorZ: number;
  start: Point2D;
  end: Point2D;
  mid: Point2D;
  outNormal: Point2D;
  segLenInches: number;
  dropDelta: number;
  isOpenTraversal: boolean;
  badgeText: string;
}

function isLadderTerrainPiece(p: TerrainPiece): boolean {
  return (
    p.partRole === "ladder" ||
    p.tags.includes("ladder") ||
    p.tags.includes("stairs") ||
    p.tags.includes("ramp") ||
    p.tags.includes("climb_device")
  );
}

function isWalkableXRayDeckPiece(p: TerrainPiece): boolean {
  return (
    !p.tags.includes("impassable") &&
    !p.tags.includes("wall") &&
    !p.tags.includes("non_standable") &&
    !p.tags.includes("aperture_breach_both") &&
    p.partRole !== "wall" &&
    p.partRole !== "window" &&
    p.partRole !== "doorway" &&
    p.partRole !== "breach" &&
    p.partRole !== "cover" &&
    p.partRole !== "landmark" &&
    !isLadderTerrainPiece(p)
  );
}

/**
 * Slices elevated walkable deck edges to extract:
 *  1. `rimSegments`: Open un-walled `>= 1.0"` drop-off segments (excluding solid perimeter walls & lintels).
 *  2. `climbPillSegments`: Deduplicated & prioritized `🧗 +X"` / `⇈ OPEN +X"` climb pills
 *     (computing true base-landing drop height so `+6.0"` beats narrow `+3.0"` outer lips,
 *     excluding wall/ladder/window/breach spans, and capping to at most `1` pill per continuous open ledge direction).
 */
export function computeOpenXRayLedgeSegments(
  terrain: readonly TerrainPiece[]
): {
  rimSegments: ComputedXRayLedgeSegment[];
  climbPillSegments: ComputedXRayLedgeSegment[];
} {
  const rimSegments: ComputedXRayLedgeSegment[] = [];
  const rawClimbCandidates: ComputedXRayLedgeSegment[] = [];

  for (const piece of terrain) {
    if (piece.points.length < 3 || piece.floorZ < 1.0 - 1e-4) continue;
    if (!isWalkableXRayDeckPiece(piece)) continue;

    const isTrenchOpenEdge =
      piece.tags.includes("trench_wall") && piece.floorZ <= 3.0 + 1e-4;
    const groupKey = piece.compoundId ?? piece.id;
    const nPts = piece.points.length;

    for (let i = 0; i < nPts; i++) {
      const a = piece.points[i];
      const b = piece.points[(i + 1) % nPts];
      const edgeLen = distance2D(a, b);
      if (edgeLen < 0.35) continue;

      const edgeMid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      let nx = -(b.y - a.y) / edgeLen;
      let ny = (b.x - a.x) / edgeLen;
      if (
        pointInPolygon(
          { x: edgeMid.x + nx * 0.08, y: edgeMid.y + ny * 0.08 },
          piece.points
        )
      ) {
        nx = -nx;
        ny = -ny;
      }

      const steps = Math.max(4, Math.ceil(edgeLen / 0.15));
      interface SliceEval {
        t0: number;
        t1: number;
        rimOpen: boolean;
        climbEligible: boolean;
        dropDelta: number;
      }
      const slices: SliceEval[] = [];

      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const tm = (s + 0.5) / steps;
        const mx = a.x + (b.x - a.x) * tm;
        const my = a.y + (b.y - a.y) * tm;

        let blockedByWall = false;
        let touchesLadder = false;
        let touchesWindowOrBreach = false;
        let seamBridged = false;

        for (const other of terrain) {
          if (other.id === piece.id || other.points.length < 3) continue;
          const otherWalkable = isWalkableXRayDeckPiece(other);
          const otherLadder = isLadderTerrainPiece(other);
          const topZ = Math.max(other.floorZ, other.blockingZ);
          const botZ = other.undersideZ ?? Number.NEGATIVE_INFINITY;

          // Solid walls, pillars, and upper doorway/window lintels blocking `[piece.floorZ, piece.floorZ + 1.45"]`
          if (
            !otherWalkable &&
            !otherLadder &&
            topZ >= piece.floorZ + 1.45 &&
            botZ <= piece.floorZ + 1.0
          ) {
            for (const d of [-0.30, -0.14, 0.0, 0.14, 0.28, 0.42]) {
              if (
                pointInPolygon({ x: mx + nx * d, y: my + ny * d }, other.points)
              ) {
                blockedByWall = true;
                break;
              }
            }
          }
          if (blockedByWall) break;

          if (otherLadder) {
            for (const d of [-0.32, -0.14, 0.0, 0.14, 0.35]) {
              if (
                pointInPolygon({ x: mx + nx * d, y: my + ny * d }, other.points)
              ) {
                touchesLadder = true;
                break;
              }
            }
          }

          if (
            other.partRole === "window" &&
            other.blockingZ >= piece.floorZ + 0.45 &&
            botZ <= piece.floorZ + 0.5
          ) {
            for (const d of [-0.32, -0.14, 0.0, 0.14, 0.32]) {
              if (
                pointInPolygon({ x: mx + nx * d, y: my + ny * d }, other.points)
              ) {
                touchesWindowOrBreach = true;
                break;
              }
            }
          } else if (
            other.partRole === "breach" ||
            other.tags.includes("aperture_breach_both")
          ) {
            for (const d of [-0.25, 0.0, 0.25]) {
              if (
                pointInPolygon({ x: mx + nx * d, y: my + ny * d }, other.points)
              ) {
                touchesWindowOrBreach = true;
                break;
              }
            }
          }

          // Co-elevated adjacent walkable slab or higher solid bank just outside the seam
          if (otherWalkable) {
            const probeSeam = { x: mx + nx * 0.12, y: my + ny * 0.12 };
            if (pointInPolygon(probeSeam, other.points)) {
              if (Math.abs(other.floorZ - piece.floorZ) <= 0.05) {
                seamBridged = true;
              } else if (
                other.floorZ > piece.floorZ + 0.05 &&
                (other.undersideZ === undefined ||
                  other.undersideZ <= piece.floorZ + 1.0)
              ) {
                blockedByWall = true;
                break;
              }
            }
          }
        }

        if (blockedByWall || seamBridged) {
          slices.push({
            t0,
            t1,
            rimOpen: false,
            climbEligible: false,
            dropDelta: 0,
          });
          continue;
        }

        // Measure actual landing floor elevation at +0.55" outward (real base-landing distance),
        // so narrow <0.55" lower-deck lips beneath a +6.0" overhang resolve to the true +6.0" outer drop.
        const probeLanding = { x: mx + nx * 0.55, y: my + ny * 0.55 };
        let landingFloorZ = 0;
        let foundLowerWalkable = false;
        for (const other of terrain) {
          if (other.id === piece.id || other.points.length < 3) continue;
          if (!isWalkableXRayDeckPiece(other)) continue;
          if (other.floorZ >= piece.floorZ - 0.05) continue;
          if (pointInPolygon(probeLanding, other.points)) {
            if (!foundLowerWalkable || other.floorZ > landingFloorZ) {
              landingFloorZ = other.floorZ;
              foundLowerWalkable = true;
            }
          }
        }

        const dropDelta = roundCoord(piece.floorZ - landingFloorZ);
        if (dropDelta < 1.0 - 1e-4) {
          slices.push({
            t0,
            t1,
            rimOpen: false,
            climbEligible: false,
            dropDelta: 0,
          });
          continue;
        }

        slices.push({
          t0,
          t1,
          rimOpen: true,
          climbEligible: !touchesLadder && !touchesWindowOrBreach,
          dropDelta,
        });
      }

      const emitContiguousRuns = (
        filterFn: (sl: SliceEval) => boolean,
        minLenInches: number,
        targetList: ComputedXRayLedgeSegment[]
      ): void => {
        let runStartIdx = -1;
        let runDrop = 0;
        const flushRun = (endIdxInclusive: number): void => {
          if (runStartIdx < 0) return;
          const tStart = slices[runStartIdx].t0;
          const tEnd = slices[endIdxInclusive].t1;
          const segLenInches = (tEnd - tStart) * edgeLen;
          if (segLenInches >= minLenInches) {
            const start = {
              x: a.x + (b.x - a.x) * tStart,
              y: a.y + (b.y - a.y) * tStart,
            };
            const end = {
              x: a.x + (b.x - a.x) * tEnd,
              y: a.y + (b.y - a.y) * tEnd,
            };
            const mid = {
              x: (start.x + end.x) * 0.5,
              y: (start.y + end.y) * 0.5,
            };
            const isOpenTraversal =
              isTrenchOpenEdge && runDrop <= 3.0 + 1e-4;
            const badgeText = isOpenTraversal
              ? `⇈ OPEN +${runDrop.toFixed(1)}"`
              : `🧗 +${runDrop.toFixed(1)}"`;
            targetList.push({
              pieceId: piece.id,
              groupKey,
              pieceFloorZ: piece.floorZ,
              start,
              end,
              mid,
              outNormal: { x: nx, y: ny },
              segLenInches,
              dropDelta: runDrop,
              isOpenTraversal,
              badgeText,
            });
          }
          runStartIdx = -1;
        };

        for (let s = 0; s < slices.length; s++) {
          const sl = slices[s];
          if (!filterFn(sl)) {
            flushRun(s - 1);
            continue;
          }
          if (runStartIdx < 0) {
            runStartIdx = s;
            runDrop = sl.dropDelta;
          } else if (Math.abs(sl.dropDelta - runDrop) > 0.2) {
            flushRun(s - 1);
            runStartIdx = s;
            runDrop = sl.dropDelta;
          }
        }
        flushRun(slices.length - 1);
      };

      emitContiguousRuns((sl) => sl.rimOpen, 0.35, rimSegments);
      emitContiguousRuns((sl) => sl.climbEligible, 0.95, rawClimbCandidates);
    }
  }

  // Sort highest actual drop (`+6.0"` before `+3.0"`), then highest deck Z, then longest open ledge
  rawClimbCandidates.sort(
    (a, b) =>
      b.dropDelta - a.dropDelta ||
      b.pieceFloorZ - a.pieceFloorZ ||
      b.segLenInches - a.segLenInches
  );

  // Cluster co-directional parallel/stacked open ledges within each compound/piece
  // so at most `1` climb pill renders per continuous open ledge direction (and `+6.0"` always wins over `+3.0"`).
  const climbPillSegments: ComputedXRayLedgeSegment[] = [];
  for (const cand of rawClimbCandidates) {
    const tx = -cand.outNormal.y;
    const ty = cand.outNormal.x;
    const candT0 = Math.min(
      cand.start.x * tx + cand.start.y * ty,
      cand.end.x * tx + cand.end.y * ty
    );
    const candT1 = Math.max(
      cand.start.x * tx + cand.start.y * ty,
      cand.end.x * tx + cand.end.y * ty
    );

    const subsumed = climbPillSegments.some((kept) => {
      if (kept.groupKey !== cand.groupKey) return false;
      const dotN =
        kept.outNormal.x * cand.outNormal.x +
        kept.outNormal.y * cand.outNormal.y;
      if (dotN < 0.88) return false;

      const normalOffset = Math.abs(
        (cand.mid.x - kept.mid.x) * kept.outNormal.x +
          (cand.mid.y - kept.mid.y) * kept.outNormal.y
      );
      if (normalOffset > 0.65) return false;

      // Same continuous open ledge direction & normal plane (or stacked +6" over +3" outer rim)
      const keptT0 = Math.min(
        kept.start.x * tx + kept.start.y * ty,
        kept.end.x * tx + kept.end.y * ty
      );
      const keptT1 = Math.max(
        kept.start.x * tx + kept.start.y * ty,
        kept.end.x * tx + kept.end.y * ty
      );
      const tangentGap = Math.max(0, Math.max(candT0, keptT0) - Math.min(candT1, keptT1));
      return tangentGap <= 2.5;
    });

    if (!subsumed) {
      climbPillSegments.push(cand);
    }
  }

  return { rimSegments, climbPillSegments };
}

export interface XRayElevatedUnitVisualStyle {
  blurred: boolean;
  filter: string;
  alphaMultiplier: number;
}

/**
 * Computes the symmetric light depth-of-field blur (`blur(0.9px)` at `+3"`, `blur(1.15px)` at `+6"`)
 * and `0.76` alpha applied to elevated units (`z > 0.5"`) while Tactical X-Ray (`Tab` / `Hold V`) is active,
 * snapping to `0px` blur / `1.0` alpha whenever actively dragged, hovered, or targeted.
 */
export function computeXRayElevatedUnitVisualStyle(input: {
  xrayActive: boolean;
  unitZ: number;
  isActivelyDragged: boolean;
  isHoveredCombatTarget: boolean;
  isHoveredUnit?: boolean;
}): XRayElevatedUnitVisualStyle {
  if (
    !input.xrayActive ||
    input.unitZ <= 0.5 + 1e-4 ||
    input.isActivelyDragged ||
    input.isHoveredCombatTarget ||
    input.isHoveredUnit
  ) {
    return { blurred: false, filter: "none", alphaMultiplier: 1 };
  }
  const blurPx = input.unitZ >= 4.5 ? "blur(1.15px)" : "blur(0.9px)";
  return {
    blurred: true,
    filter: blurPx,
    alphaMultiplier: 0.76,
  };
}

/**
 * Sorts stacked overlapping unit hit-test candidates:
 * - Normal mode: topmost `Z` first (`b.z - a.z`).
 * - Tactical X-Ray mode: lower-elevation (`Z <= 0.5"`) ground/underpass units first (`a.z - b.z`).
 */
export function sortStackedUnitHitsForPicking(
  hits: ReadonlyArray<{ profile: UnitProfile; z: number; order: number }>,
  xrayActive: boolean
): UnitProfile[] {
  const copy = [...hits];
  if (xrayActive) {
    copy.sort((a, b) => {
      const aLow = a.z <= 0.5 + 1e-4;
      const bLow = b.z <= 0.5 + 1e-4;
      if (aLow !== bLow) return aLow ? -1 : 1;
      if (Math.abs(a.z - b.z) > 0.05) return a.z - b.z;
      return b.order - a.order;
    });
  } else {
    copy.sort((a, b) => {
      if (Math.abs(b.z - a.z) > 0.05) return b.z - a.z;
      return b.order - a.order;
    });
  }
  return copy.map((h) => h.profile);
}

export type MultiFloorApertureKind =
  | "door_ground"
  | "win_ground"
  | "win_upper"
  | "win_both"
  | "breach_both";

export interface ClassifiedMultiFloorAperture {
  kind: MultiFloorApertureKind;
  pillText: string;
  isUpperOnly: boolean;
  isSecondaryHiddenPart: boolean;
  dualTierTicks: boolean;
  fgColor: string;
  borderColor: string;
}

/**
 * Classifies multi-story ruin doorways, windows, and breaches into the three v1.1 elevation tiers:
 *  1. Ground-Only (`DOOR @0"`, `WIN @0"`) — open/step-over at `Z 0"`, solid upper lintel at `Z +3"`.
 *  2. Upper-Floor-Only (`WIN @+3"`, `WIN @+6"`) — solid `0"→+3"` lower wall + `1"` upper sill (fades in X-Ray).
 *  3. Both Floors (`WIN 0"&+3"`, `BREACH 0"&+3"`) — open/climb-through on both ground and upper floor.
 */
export function classifyMultiFloorAperturePiece(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): ClassifiedMultiFloorAperture | null {
  if (piece.points.length < 3) return null;

  if (
    piece.partRole === "breach" ||
    piece.tags.includes("aperture_breach_both")
  ) {
    return {
      kind: "breach_both",
      pillText: 'BREACH 0"&+3"',
      isUpperOnly: false,
      isSecondaryHiddenPart: false,
      dualTierTicks: true,
      fgColor: "#a5f3fc",
      borderColor: "#22d3ee",
    };
  }

  const c = polygonCentroid(piece.points);
  const isCoLocated = (other: TerrainPiece): boolean => {
    if (other.id === piece.id || other.points.length < 3) return false;
    if (
      piece.compoundId &&
      other.compoundId &&
      piece.compoundId !== other.compoundId
    ) {
      return false;
    }
    return (
      pointInPolygon(c, other.points) ||
      pointInPolygon(polygonCentroid(other.points), piece.points) ||
      distance2D(c, polygonCentroid(other.points)) < 0.45
    );
  };

  if (piece.partRole === "doorway") {
    return {
      kind: "door_ground",
      pillText: 'DOOR @0"',
      isUpperOnly: false,
      isSecondaryHiddenPart: false,
      dualTierTicks: false,
      fgColor: "#a7f3d0",
      borderColor: "#34d399",
    };
  }

  const isWallPart =
    piece.partRole === "wall" || piece.tags.includes("wall");
  if (isWallPart) {
    if (piece.undersideZ !== undefined && piece.undersideZ >= 1.8) {
      const hasGroundWindowBelow = allTerrain.some(
        (other) =>
          other.partRole === "window" &&
          other.undersideZ === undefined &&
          other.blockingZ <= 2.0 &&
          isCoLocated(other)
      );
      if (hasGroundWindowBelow) {
        return {
          kind: "win_ground",
          pillText: 'WIN @0"',
          isUpperOnly: false,
          isSecondaryHiddenPart: true,
          dualTierTicks: false,
          fgColor: "#fef08a",
          borderColor: "#eab308",
        };
      }
      return {
        kind: "door_ground",
        pillText: 'DOOR @0"',
        isUpperOnly: false,
        isSecondaryHiddenPart: false,
        dualTierTicks: false,
        fgColor: "#a7f3d0",
        borderColor: "#34d399",
      };
    }
    return null;
  }

  if (piece.partRole === "window") {
    const isGroundTierWindow =
      piece.undersideZ === undefined && piece.blockingZ <= 2.0;
    if (isGroundTierWindow) {
      const upperWindowAbove = allTerrain.find(
        (other) =>
          other.partRole === "window" &&
          other.blockingZ >= 2.5 &&
          isCoLocated(other)
      );
      if (upperWindowAbove) {
        const upperDeckZ = roundCoord(
          upperWindowAbove.floorZ >= 1.5
            ? upperWindowAbove.floorZ
            : Math.max(3, upperWindowAbove.blockingZ - 1.0)
        );
        return {
          kind: "win_both",
          pillText: `WIN 0"&${formatSignedInches(upperDeckZ)}`,
          isUpperOnly: false,
          isSecondaryHiddenPart: false,
          dualTierTicks: true,
          fgColor: "#fef08a",
          borderColor: "#38bdf8",
        };
      }
      return {
        kind: "win_ground",
        pillText: 'WIN @0"',
        isUpperOnly: false,
        isSecondaryHiddenPart: false,
        dualTierTicks: false,
        fgColor: "#fef08a",
        borderColor: "#eab308",
      };
    }

    // Elevated window/parapet (`blockingZ > 2.0`)
    const hasCoLocatedGroundWindow = allTerrain.some(
      (other) =>
        other.partRole === "window" &&
        other.undersideZ === undefined &&
        other.blockingZ <= 2.0 &&
        isCoLocated(other)
    );
    if (hasCoLocatedGroundWindow) {
      return {
        kind: "win_both",
        pillText: 'WIN 0"&+3"',
        isUpperOnly: false,
        isSecondaryHiddenPart: true,
        dualTierTicks: true,
        fgColor: "#fef08a",
        borderColor: "#38bdf8",
      };
    }

    let upperDeckZ = piece.floorZ >= 1.5 ? roundCoord(piece.floorZ) : 0;
    if (upperDeckZ < 1.5) {
      const adjDeck = allTerrain.find(
        (other) =>
          isFloorElevationPillCandidate(other) &&
          other.floorZ >= 1.5 &&
          other.floorZ < piece.blockingZ - 0.25 &&
          arePolygonsTouchingOrAdjacent(piece.points, other.points, 0.35)
      );
      upperDeckZ = adjDeck
        ? roundCoord(adjDeck.floorZ)
        : roundCoord(Math.max(3, piece.blockingZ - 1.0));
    }

    return {
      kind: "win_upper",
      pillText: `WIN @${formatSignedInches(upperDeckZ)}`,
      isUpperOnly: true,
      isSecondaryHiddenPart: false,
      dualTierTicks: false,
      fgColor: "#fde68a",
      borderColor: "#f59e0b",
    };
  }

  return null;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function isTerrainEditModeActive(state: MatchState): boolean {
  return !state.scenarioState || state.scenarioState.phase === "terrain_review";
}

/**
 * Deployment Zone hover reshape card, click-selection, and corner vertex dragging
 * are ONLY enabled in pure Sandbox (`matchConfig == null`) or during pre-game `terrain_review`.
 */
export function isDzReshapeAllowed(state: MatchState): boolean {
  return (
    state.matchConfig == null && state.scenarioState == null
  ) || state.scenarioState?.phase === "terrain_review";
}

export function isPieceEffectivelyLocked(
  piece: TerrainPiece,
  state: MatchState
): boolean {
  if (piece.locked) return true;
  if (
    !isTerrainEditModeActive(state) &&
    (Boolean(piece.objectiveId) || piece.tags.includes("indestructible"))
  ) {
    return true;
  }
  return false;
}

export function formatCompactObjectiveTag(idOrLabel: string): string {
  const m = /obj(?:ective)?[_\s-]*(\d+)/i.exec(idOrLabel);
  if (m) return `OBJ ${m[1]}`;
  const trimmed = idOrLabel.trim();
  return trimmed.length <= 10
    ? trimmed.toUpperCase()
    : `${trimmed.slice(0, 9).toUpperCase()}…`;
}

export function formatObjectiveMedallionText(input: {
  idOrLabel: string;
  controlledBy: "neutral" | "contested" | Side;
  southCount?: number;
  northCount?: number;
}): string {
  const tag = formatCompactObjectiveTag(input.idOrLabel);
  const s = input.southCount;
  const n = input.northCount;
  const hasCounts = typeof s === "number" && typeof n === "number";
  if (input.controlledBy === "south") {
    return hasCounts ? `⊕ ${tag} • SOUTH ${s}:${n}` : `⊕ ${tag} • SOUTH`;
  }
  if (input.controlledBy === "north") {
    return hasCounts ? `⊕ ${tag} • NORTH ${n}:${s}` : `⊕ ${tag} • NORTH`;
  }
  if (input.controlledBy === "contested") {
    return hasCounts ? `⊕ ${tag} • CONTESTED ${s}:${n}` : `⊕ ${tag} • CONTESTED`;
  }
  return `⊕ ${tag}`;
}

/**
 * Deterministic headless auditor for compound micro-pill (`WIN`, `DOOR`, `BREACH`, `⇈ LADDER`, `Z +X"`)
 * placement across arbitrary board translations, rotations, and zoom scales (`pxPerInch`).
 * Verifies zero disembodied ghost pills float > `0.45"` away from their sub-part polygon.
 */
export function auditCompoundMicroPillWorldAnchors(
  terrain: readonly TerrainPiece[],
  pxPerInch: number
): {
  totalPlaced: number;
  maxDetachInches: number;
  detachedPills: Array<{ pieceId: string; text: string; distInches: number }>;
} {
  const worldToScreen = (wx: number, wy: number): Point2D => ({
    x: wx * pxPerInch,
    y: -wy * pxPerInch,
  });
  const screenToWorld = (sx: number, sy: number): Point2D => ({
    x: sx / pxPerInch,
    y: -sy / pxPerInch,
  });

  const placedBoxes: ScreenBadgeBox[] = [];
  const floorPillIds = selectRepresentativeFloorPillIds(terrain);
  let totalPlaced = 0;
  let maxDetachInches = 0;
  const detachedPills: Array<{
    pieceId: string;
    text: string;
    distInches: number;
  }> = [];

  for (const piece of terrain) {
    if (piece.points.length < 3 || !piece.compoundId) continue;
    const isLadder = isLadderTerrainPiece(piece);
    const aperture = classifyMultiFloorAperturePiece(piece, terrain);
    let tag: string | null = null;
    if (isLadder) {
      tag = pxPerInch >= 16 ? "⇈ LADDER" : "⇈";
    } else if (aperture && !aperture.isSecondaryHiddenPart) {
      const maxEdge = computeMaxPolygonEdgeLength(piece.points);
      if (pxPerInch >= 13 && maxEdge >= 0.95) {
        tag = aperture.pillText;
      }
    }
    if (!tag) continue;

    let bestLen = 0;
    let bestA = piece.points[0];
    let bestB = piece.points[1];
    for (let i = 0; i < piece.points.length; i++) {
      const a = piece.points[i];
      const b = piece.points[(i + 1) % piece.points.length];
      const len = distance2D(a, b);
      if (len > bestLen) {
        bestLen = len;
        bestA = a;
        bestB = b;
      }
    }
    const sa = worldToScreen(bestA.x, bestA.y);
    const sb = worldToScreen(bestB.x, bestB.y);
    const sLen = Math.hypot(sb.x - sa.x, sb.y - sa.y);
    const tx = sLen > 1e-4 ? (sb.x - sa.x) / sLen : 1;
    const ty = sLen > 1e-4 ? (sb.y - sa.y) / sLen : 0;

    const c = polygonCentroid(piece.points);
    const sc = worldToScreen(c.x, c.y);
    const tw = tag.length * 5.6 + 8;
    const th = 13;

    const placed = placeNonOverlappingXRayBadge({
      cx: sc.x,
      cy: sc.y,
      width: tw,
      height: th,
      text: tag,
      placedBoxes,
      tangentDir: { x: tx, y: ty },
      normalDir: { x: -ty, y: tx },
      edgeLenPx: sLen,
      isValidCandidate: (cand) => {
        const wPt = screenToWorld(cand.x, cand.y);
        return (
          pointInPolygon(wPt, piece.points) ||
          distanceToPolygonEdges(wPt, piece.points) <= 0.45
        );
      },
    });
    if (placed) {
      totalPlaced += 1;
      const wPt = screenToWorld(placed.x, placed.y);
      const dist = pointInPolygon(wPt, piece.points)
        ? 0
        : distanceToPolygonEdges(wPt, piece.points);
      if (dist > maxDetachInches) maxDetachInches = dist;
      if (dist > 0.46) {
        detachedPills.push({ pieceId: piece.id, text: tag, distInches: dist });
      }
    }
  }

  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (!isFloorElevationPillCandidate(piece) || !floorPillIds.has(piece.id)) {
      continue;
    }
    const tag = `Z ${formatSignedInches(piece.floorZ)}`;
    const worldAnchor = computeFloorPillWorldAnchor(piece, terrain);
    const sc = worldToScreen(worldAnchor.x, worldAnchor.y);
    const tw = tag.length * 5.6 + 8;
    const th = 13;
    const placed = placeNonOverlappingXRayBadge({
      cx: sc.x,
      cy: sc.y,
      width: tw,
      height: th,
      text: tag,
      placedBoxes,
      normalDir: { x: 0, y: -1 },
      tangentDir: { x: 1, y: 0 },
      inwardStepsPx: [6, 12, 18, 25],
      isValidCandidate: (cand) =>
        pointInPolygon(screenToWorld(cand.x, cand.y), piece.points),
    });
    if (placed) {
      totalPlaced += 1;
      const wPt = screenToWorld(placed.x, placed.y);
      const dist = pointInPolygon(wPt, piece.points)
        ? 0
        : distanceToPolygonEdges(wPt, piece.points);
      if (dist > maxDetachInches) maxDetachInches = dist;
      if (dist > 1e-3) {
        detachedPills.push({ pieceId: piece.id, text: tag, distInches: dist });
      }
    }
  }

  return { totalPlaced, maxDetachInches, detachedPills };
}

/**
 * Deterministic headless screen-space badge collision auditor verifying that `⊕ OBJ`, `Z +X"` floor
 * elevation pills, and `⬇ UNDER Z 0"` under-deck unit callouts share a unified collision registry
 * and nudge cleanly with zero overlapping boxes.
 */
export function auditStackedBadgeCollisionLayout(input: {
  terrain: readonly TerrainPiece[];
  objectives: ReadonlyArray<{
    id: string;
    x: number;
    y: number;
    controlledBy?: "neutral" | "contested" | Side;
  }>;
  underDeckUnits: ReadonlyArray<{
    code: string;
    x: number;
    y: number;
    z: number;
    baseRadiusInches: number;
    isDown?: boolean;
  }>;
  pxPerInch: number;
}): {
  placedBoxes: ScreenBadgeBox[];
  overlappingPairs: Array<{ a: string; b: string }>;
} {
  const { terrain, objectives, underDeckUnits, pxPerInch } = input;
  const worldToScreen = (wx: number, wy: number): Point2D => ({
    x: wx * pxPerInch,
    y: -wy * pxPerInch,
  });
  const screenToWorld = (sx: number, sy: number): Point2D => ({
    x: sx / pxPerInch,
    y: -sy / pxPerInch,
  });

  const placedBoxes: ScreenBadgeBox[] = [];
  const discRadiusPx = Math.max(10, 0.58 * pxPerInch);

  // 1. Objective Medallions (`⊕ OBJ`)
  for (const obj of objectives) {
    const sp = worldToScreen(obj.x, obj.y);
    const text = formatObjectiveMedallionText({
      idOrLabel: obj.id,
      controlledBy: obj.controlledBy ?? "neutral",
    });
    const pw = text.length * 6.0 + 12;
    const ph = 15;
    placeNonOverlappingXRayBadge({
      cx: sp.x,
      cy: sp.y + discRadiusPx + 11,
      width: pw,
      height: ph,
      text,
      placedBoxes,
    });
  }

  // 2. Floor Elevation Badges (`Z +3"`)
  const floorPillIds = selectRepresentativeFloorPillIds(terrain);
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (!isFloorElevationPillCandidate(piece) || !floorPillIds.has(piece.id)) {
      continue;
    }
    const tag = `Z ${formatSignedInches(piece.floorZ)}`;
    const anchor = computeFloorPillWorldAnchor(piece, terrain);
    const sc = worldToScreen(anchor.x, anchor.y);
    const tw = tag.length * 5.6 + 8;
    const th = 13;
    placeNonOverlappingXRayBadge({
      cx: sc.x,
      cy: sc.y,
      width: tw,
      height: th,
      text: tag,
      placedBoxes,
      normalDir: { x: 0, y: -1 },
      tangentDir: { x: 1, y: 0 },
      inwardStepsPx: [6, 12, 18, 25],
      isValidCandidate: (cand) =>
        pointInPolygon(screenToWorld(cand.x, cand.y), piece.points),
    });
  }

  // 3. Under-Deck Unit Callouts (`⬇ UNDER Z 0"`)
  for (const u of underDeckUnits) {
    const overhang = isUnitUnderOverhangingDeck(
      { x: u.x, y: u.y },
      u.z,
      terrain
    );
    if (!overhang) continue;
    const sp = worldToScreen(u.x, u.y);
    const ryPx = Math.max(5, u.baseRadiusInches * pxPerInch);
    const bottomOffset = u.isDown ? 24 : 11;
    const tag = `⬇ UNDER Z ${formatSignedInches(u.z)}`;
    const tw = tag.length * 5.6 + 8;
    const badgeY = sp.y + ryPx + bottomOffset;
    placeNonOverlappingXRayBadge({
      cx: sp.x,
      cy: badgeY,
      width: tw,
      height: 13,
      text: tag,
      placedBoxes,
      normalDir: { x: 0, y: 1 },
      tangentDir: { x: 1, y: 0 },
      inwardStepsPx: [
        15,
        -2 * (ryPx + bottomOffset),
        30,
        -2 * (ryPx + bottomOffset) - 15,
      ],
    });
  }

  const overlappingPairs: Array<{ a: string; b: string }> = [];
  for (let i = 0; i < placedBoxes.length; i++) {
    const a = placedBoxes[i];
    for (let j = i + 1; j < placedBoxes.length; j++) {
      const b = placedBoxes[j];
      if (
        a.maxX > b.minX + 1e-3 &&
        a.minX < b.maxX - 1e-3 &&
        a.maxY > b.minY + 1e-3 &&
        a.minY < b.maxY - 1e-3
      ) {
        overlappingPairs.push({ a: a.text ?? "", b: b.text ?? "" });
      }
    }
  }

  return { placedBoxes, overlappingPairs };
}

// Keep unused-type check happy if BaseShape referenced indirectly
export type { BaseShape };
