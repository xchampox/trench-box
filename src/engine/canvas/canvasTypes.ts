import {
  distance2D,
  distanceToPolygonEdges,
  type EvaluatedMovePath3D,
  isNonStandableBarrierPiece,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../geometry";
import type {
  EngineStore,
} from "../state";
import type { MovementContourCache } from "../movementContour";
import type { Point3D, VisualUnitPose } from "./canvasAnimations";
import type {
  ScoutCanvasOverlaySpec,
  ScoutGhostPose,
} from "./scoutGhosts";
import type {
  ActiveDragAllowanceMode,
  BoardConfig,
  BotActionPreviewOverlaySpec,
  CanvasLabelMode,
  ClimbEvent,
  DangerousTerrainEvent,
  DeploymentZone,
  EntitySelection,
  FallEvent,
  GapJumpEvent,
  MatchState,
  MoveLoSOriginStage,
  MoveLoSSightlineResult,
  Point2D,
  RedeployOverlaySpec,
  ScenarioCanvasOverlaySpec,
  ScenarioMarker,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitSpatialOverlaySpec,
  UnitState,
  UnitThreatProfileSpec,
} from "../types";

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
  preferDivingCharge?: boolean;
}

export interface CombatCanvasBadge {
  text: string;
  tone: "neutral" | "good" | "warn" | "bad";
}

export interface CombatScatterArcSegmentSpec {
  startDeg: number;
  endDeg: number;
  legal: boolean;
}

export interface CombatScatterCanvasOverlaySpec {
  originWorld: Point2D;
  scatterDistanceInches: number;
  blastRadiusInches: number;
  arcs: CombatScatterArcSegmentSpec[];
  hasAnyLegalAngle: boolean;
  previewAngleDeg: number | null;
  previewPoint: Point2D | null;
  previewLegal: boolean;
  previewReason: string | null;
  previewEnemyUnitIds: string[];
  previewFriendlyUnitIds: string[];
  previewMeleeChainUnitIds: string[];
}

export interface CombatAffectedSpokeTarget {
  unitId: string;
  centerWorld: Point2D;
  baseRadiusInches: number;
  tone: "enemy" | "friendly" | "melee_chain";
}

export interface CombatMoveGhostOverlaySpec {
  /** Unit whose full-scale base token ghost is drawn at `toWorld` (uses `unit.base`, side palette, `[CODE]`). */
  unitId: string;
  /** Landing elevation `z` in inches displayed on the ghost token. */
  destZ: number;
  /** Optional landing rotation in degrees (defaults to current unit rot). */
  destRot?: number;
  /** True when the destination is staged on the board; false when live cursor preview only. */
  isStaged: boolean;
  /** Optional legal allowance ring centered on `centerWorld` (defaults to `fromWorld`). */
  allowanceRing?: {
    centerWorld: Point2D;
    radiusInches: number;
    /** When true, adds unit base radii (`M + R`) to show outer base-rim reach. */
    includeBaseRadius?: boolean;
    label?: string;
    tone?: "move" | "forced" | "blink";
  } | null;
  /** When true, draws dashed 1" enemy engagement exclusion rings around opposing battlefield units. */
  showEnemyExclusionRings?: boolean;
  /** Inline status badges rendered directly above the ghost base token. */
  statusBadges?: CombatCanvasBadge[];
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
  affectedSpokes?: {
    originWorld: Point2D;
    targets: CombatAffectedSpokeTarget[];
  } | null;
  scatterOverlay?: CombatScatterCanvasOverlaySpec | null;
  moveGhostPreview?: CombatMoveGhostOverlaySpec | null;
}

export interface LiveCanvasDragGhost {
  unitId: string;
  effectiveMoveDist: number;
  maxMove: number;
  awaitingDashUnlock: boolean;
  moveStop: { x: number; y: number; z: number; rot: number };
  scoutStop: { x: number; y: number; z: number; rot: number };
}

export interface BattlefieldCanvasCallbacks {
  onTelemetry?: (telemetry: ViewportTelemetry) => void;
  onStartDrag?: () => void;
  onCompleteUnitDrag?: (event: CompletedUnitDragEvent) => void;
  onBlockedUnitDrag?: (unitId: string, reason: string) => void;
  getUnitOverlaySpec?: (unitId: string) => UnitSpatialOverlaySpec | null;
  getUnitThreatProfile?: (unitId: string) => UnitThreatProfileSpec | null;
  getMoveLoSSightlines?: (input: {
    unitId: string;
    originPos: { x: number; y: number; z: number; rot: number };
    originStage: MoveLoSOriginStage;
  }) => MoveLoSSightlineResult | null;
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
  onCanvasHoverUpdate?: (info: {
    screenPos: Point2D | null;
    worldPos: Point2D | null;
    hoveredUnitId: string | null;
    activeDragGhost: LiveCanvasDragGhost | null;
  }) => void;
  onPickCombatTarget?: (picked: {
    unitId: string | null;
    markerId?: string | null;
    worldPoint: Point2D;
  }) => boolean;
  /** Friendly-target click guard: when a `★ Actions` picker is armed, clicking a legal unit targets it instead of switching joint focus. */
  onTryPickSpecialActionUnit?: (unitId: string) => boolean;
  /** Idle click on the co-activated joint partner switches active focus to that partner. */
  onClickCoActivePartner?: (partnerUnitId: string) => boolean;
  getScenarioOverlay?: (
    cursorWorld: Point2D | null
  ) => ScenarioCanvasOverlaySpec | null;
  getActiveDragScenarioCues?: (input: {
    unitId: string;
    pose: { x: number; y: number; z: number; rot: number };
    mode: ActiveDragAllowanceMode;
  }) => {
    ghostBadge?: { text: string; tone: "amber" | "crimson" | "teal" } | null;
    highlightTerrainIds?: string[];
    highlightTone?: "amber" | "crimson" | "teal";
  } | null;
  getBotPreviewOverlay?: () => BotActionPreviewOverlaySpec | null;
  onPickPreDeployMarker?: (worldPoint: Point2D) => boolean;
  onPickDeployPoint?: (unitId: string, worldPoint: Point2D) => boolean;
  onPickReinforcementPoint?: (unitId: string, worldPoint: Point2D) => boolean;
  onRightClickCancelStagedReinforcement?: () => boolean;
  getRedeployOverlay?: (cursorWorld: Point2D | null) => RedeployOverlaySpec | null;
  onPickRedeployPoint?: (unitId: string, worldPoint: Point2D) => boolean;
  /** Live rendered height in CSS px of any top-center HUD (`TurnHud` / phase drawers / ribbon) so camera framing keeps North DZ visible below open drawers. */
  getTopHudInsetPx?: () => number;
  /** True when the Left-Dock `🧱 Spawner` drawer is actively open/visible for sandbox/terrain editing. */
  isSpawnerOpen?: () => boolean;
  validateUnitDrop?: (input: {
    unitId: string;
    x: number;
    y: number;
    z: number;
    rot: number;
    shiftBypass: boolean;
  }) => { ok: boolean; reason?: string | null };
  /** Optional rules-agnostic gameplay dispatch lock (e.g., while an automated controller owns the turn or a beat timer is in flight). Camera, selection/inspection, and X-Ray remain responsive. */
  isGameplayDispatchLocked?: () =>
    | { locked: boolean; reason?: string | null }
    | boolean;
  /** Optional notification carrying transient 3D waypoints from a committed staged move (zero MatchState fields). */
  onStagedMoveCommitted?: (info: {
    unitId: string;
    mode: ActiveDragAllowanceMode;
    waypoints: readonly Point3D[];
    hasGapJump: boolean;
    isDivingCharge: boolean;
  }) => void;
  /** Optional generic world-bounds clamp applied while dragging a unit (e.g. solid DZ line collision during deployment). */
  clampUnitDragPosition?: (input: {
    unitId: string;
    x: number;
    y: number;
    rot: number;
    shiftBypass: boolean;
  }) => Point2D;
  /** Optional hook invoked when a canvas pointerdown cancels an active read-only replay display pass. */
  onCancelReplay?: () => boolean | void;
  /** Optional notification invoked on canvas pointer/wheel interaction (e.g. pausing hands-free showcase auto-play). */
  onUserCanvasInteraction?: () => void;
  /** Optional predicate suppressing active movement rings & Move+Dash contours (e.g. during hands-free playback or Clean HUD). */
  shouldSuppressMovementRings?: () => boolean;
  /** Optional predicate suppressing active redeploy range circles & cursor validation pills (e.g. during hands-free playback or Clean HUD). */
  shouldSuppressRedeployOverlay?: () => boolean;
  /** Optional predicate enabling transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`) on canvas drags. */
  isScoutModeEligible?: () => boolean;
  /** Optional read-only overlay builder for transient Multi-Ghost Pre-Activation Scouting. */
  getScoutCanvasOverlay?: (info: {
    ghosts: ReadonlyMap<string, ScoutGhostPose>;
    focusedUnitId: string | null;
    hoveredTargetUnitId: string | null;
  }) => ScoutCanvasOverlaySpec | null;
  /** Optional notification whenever transient scout ghosts, focused ghost, or scout hover target changes. */
  onScoutGhostsChanged?: (info: {
    ghosts: ReadonlyMap<string, ScoutGhostPose>;
    focusedUnitId: string | null;
    hoveredTargetUnitId: string | null;
    cursorScreen: Point2D | null;
  }) => void;
  /** Optional hook invoked on `Alt + Left-Click` on a terrain piece or Objective marker to open the 3D Piece & LoS Inspector. */
  onInspectTerrain3D?: (target: { kind: "terrain" | "marker"; id: string }) => void;
  /** Optional rules-agnostic locked-Charge drag evaluator for live continuous 0.00" rim-slide previews & commits. */
  resolveLockedChargeDragEvaluation?: (input: {
    unitId: string;
    desiredPos: Point2D;
    desiredZ: number | null;
    desiredRot: number;
    maxMove: number;
    effectiveTerrain?: readonly TerrainPiece[];
  }) => EvaluatedMovePath3D | null;
}

export type DragState =
  | {
      kind: "pan";
      pointerId: number;
      panButton: number;
      startScreenX: number;
      startScreenY: number;
      startOffsetX: number;
      startOffsetY: number;
      movedPx?: number;
      rightClickScoutGhostUnitId?: string | null;
    }
  | {
      kind: "scout_ghost_drag";
      pointerId: number;
      unitId: string;
      startedFromGhost: boolean;
      grabOffsetWorld: Point2D;
      startScreenX: number;
      startScreenY: number;
      movedPx: number;
      spawnedOrMoved: boolean;
      cycleStackedUnitOnClickId: string | null;
    }
  | {
      kind: "interrupt_move_drag";
      pointerId: number;
      unitId: string;
      startScreenX: number;
      startScreenY: number;
      movedPx: number;
      lastWorld: Point2D;
    }
  | {
      kind: "pick_or_pan";
      pointerId: number;
      startScreenX: number;
      startScreenY: number;
      startWorld: Point2D;
      startOffsetX: number;
      startOffsetY: number;
      movedPx: number;
      mode: "pick_mode" | "combat_target";
    }
  | {
      kind: "blocked_unit";
      pointerId: number;
      unitId: string;
      reason: string;
      startScreenX: number;
      startScreenY: number;
      notified: boolean;
    }
  | {
      kind: "unit";
      pointerId: number;
      unitId: string;
      grabOffsetWorld: Point2D;
      startUnitPos: Point2D;
      startZ: number;
      startRot: number;
      desiredRot: number;
      startScreenX: number;
      startScreenY: number;
      movedPx: number;
      isStagedDrag: boolean;
      startedFromParkedGhost?: "landing" | "scout" | null;
      combinedMoveDashInches: number | null;
      startedEngaged: boolean;
      initialEngagedEnemyIds: string[];
      isActivatedUnitDrag: boolean;
      forcedMoveAtStart: boolean;
      refereeOverrideAtStart: boolean;
      isFreeRefereeReposition?: boolean;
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
      effectiveTerrainAtStart?: readonly TerrainPiece[];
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

export interface ActiveUnitDragVisuals {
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
  isStagedPreview?: boolean;
  isParked?: boolean;
  awaitingDashUnlock?: boolean;
  combinedMoveDashInches?: number | null;
  scoutPos?: Point2D;
  scoutZ?: number;
}

export const BASE_PX_PER_INCH = 18;
export const MIN_PX_PER_INCH = 5;
export const MAX_PX_PER_INCH = 140;
export const VERTEX_HANDLE_RADIUS_PX = 6;
export const VERTEX_HIT_RADIUS_PX = 10;

export interface CanvasRenderContext {
  readonly store: EngineStore;
  readonly callbacks: BattlefieldCanvasCallbacks;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly pxPerInch: number;
  readonly dragState: DragState | null;
  readonly hovered: EntitySelection;
  readonly hoveredVertex: {
    entityKind: "terrain" | "dz";
    entityId: string;
    vertexIndex: number;
  } | null;
  readonly lastCursorWorld: Point2D | null;
  readonly domTerrainTooltipActive?: boolean;
  readonly movementContourCache?: MovementContourCache;
  readonly scoutGhosts?: ReadonlyMap<string, ScoutGhostPose>;
  readonly highlightedPartnerUnitId?: string | null;
  readonly highlightedPartnerAnchorUnitId?: string | null;
  getVisualUnitPose?(unitId: string, logicalPose: Point3D): VisualUnitPose;
  worldToScreen(wx: number, wy: number): Point2D;
  screenToWorld(sx: number, sy: number): Point2D;
}

export function shouldSuppressActiveBotHumanOverlays(
  state: MatchState,
  refereeOverride: boolean,
  hoveredUnitId?: string | null
): boolean {
  if (refereeOverride) return false;
  const activeUnitId = state.activeActivation?.unitId ?? null;
  if (!activeUnitId) return false;
  const controllers = state.matchConfig?.controllers;
  if (!controllers) return false;
  const isSouthActive = state.rosters.south.profiles.some(
    (p) => p.id === activeUnitId
  );
  const activeSide: Side | null = isSouthActive
    ? "south"
    : state.rosters.north.profiles.some((p) => p.id === activeUnitId)
    ? "north"
    : null;
  if (!activeSide || controllers[activeSide] !== "ai") return false;
  if (hoveredUnitId) return false;
  return true;
}

export function drawPillLabel(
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

export function roundRectPath(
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

export function formatMoveAllowanceDisplay(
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

export function polygonUnsignedArea(points: readonly Point2D[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function arePolygonsTouchingOrAdjacent(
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

export function findConnectedUpperDeckFloorZ(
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

export function computeMaxPolygonEdgeLength(points: readonly Point2D[]): number {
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

export interface XRayElevatedUnitVisualStyle {
  blurred: boolean;
  filter: string;
  alphaMultiplier: number;
}

/**
 * Returns `true` when a unit at `(pos, unitZ)` is physically standing ON TOP of
 * the elevated terrain surface at its footprint (`unitZ >= pieceTopZ - 0.05` for
 * every elevated piece containing `pos`), rather than underneath a higher roof/overhang.
 */
export function isUnitStandingOnTopSurface(
  pos: Point2D,
  unitZ: number,
  terrain: readonly TerrainPiece[]
): boolean {
  let matchedElevatedPiece = false;
  for (const piece of terrain) {
    if (piece.points.length < 3 || piece.tags.includes("smoke")) continue;
    if (!pointInPolygon(pos, piece.points)) continue;
    const pieceTopZ =
      piece.floorZ < -1e-5
        ? Math.max(0, piece.blockingZ)
        : Math.max(piece.floorZ, piece.blockingZ);
    if (pieceTopZ > 0.5 + 1e-4) {
      matchedElevatedPiece = true;
      if (unitZ < pieceTopZ - 0.05) {
        return false;
      }
    }
  }
  return matchedElevatedPiece;
}

/**
 * Computes the symmetric light depth-of-field blur (`blur(0.9px)` at `+3"`, `blur(1.15px)` at `+6"`)
 * and `0.76` alpha applied to elevated units (`z > 0.5"`) while Tactical X-Ray (`Tab` / `Hold V`) is active,
 * snapping to `0px` blur / `1.0` alpha whenever standing on top of an embankment/roof surface
 * (`unitZ >= pieceTopZ - 0.05`) or actively dragged, hovered, or targeted.
 */
export function computeXRayElevatedUnitVisualStyle(input: {
  xrayActive: boolean;
  unitZ: number;
  isActivelyDragged: boolean;
  isHoveredCombatTarget: boolean;
  isHoveredUnit?: boolean;
  isStandingOnTopSurface?: boolean;
}): XRayElevatedUnitVisualStyle {
  if (
    !input.xrayActive ||
    input.unitZ <= 0.5 + 1e-4 ||
    input.isStandingOnTopSurface ||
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

export function escapeHtml(raw: string): string {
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

/**
 * Gates ONLY the floating DOM hover tooltip card (`Click to select & drag corner vertices to reshape`)
 * while preserving `isDzReshapeAllowed(state)` for click-selection and vertex dragging.
 * Suppresses the tooltip during `terrain_review` and locked match play unless Spawner / terrain-reshape
 * editing is actively open/unlocked so it never overlaps the centered DZ pill.
 */
export function shouldShowDzReshapeTooltip(input: {
  state: MatchState;
  dzPoints: readonly Point2D[];
  cursorWorld: Point2D | null;
  editTerrainActive: boolean;
  hasHoveredDzVertex?: boolean;
  spawnerOpen?: boolean;
}): boolean {
  if (!isDzReshapeAllowed(input.state)) return false;
  if (input.spawnerOpen === false && !input.editTerrainActive) {
    return false;
  }
  const inTerrainReview = input.state.scenarioState?.phase === "terrain_review";
  if (inTerrainReview && !input.spawnerOpen && !input.editTerrainActive) {
    return false;
  }
  if (input.editTerrainActive || input.hasHoveredDzVertex) return true;
  if (!input.cursorWorld) return false;
  for (const pt of input.dzPoints) {
    if (distance2D(input.cursorWorld, pt) <= 0.85) {
      return true;
    }
  }
  return false;
}

const INTERNAL_PROCEDURAL_TERRAIN_TAGS = new Set<string>([
  "carved_earthwork_sector",
  "carved_sector",
  "earthwork_sector",
  "edge_buttressed_sector",
  "layer_cake_child",
  "directional_terrain",
  "plaza_skirt",
  "courtyard_plaza",
  "open_plaza",
  "hilltop_child",
  "exterior_terrace",
  "firebay_hub",
  "rear_approach",
  "catwalk_narrow",
  "trench_overpass",
  "aperture_breach_both",
  "aperture_door_ground",
  "aperture_window_lintel",
  "owner_north",
  "owner_south",
  "dz_terrain",
  "dz_ruin",
  "dz_earthwork",
  "frontline_dz_trench",
  "communication_sap",
  "chevron_entrenchment",
  "standalone_nml_trench",
  "trench_raider_section",
  "kitbashed_ruin",
  "courtyard_annex",
  "bridge_standard",
  "infantry_squeeze_pillar",
  "interior_cover_only",
  "belfry",
  "objective",
]);

const INTERNAL_PROCEDURAL_TAG_PREFIX_RE =
  /^(carved_|compound_|stitched_|plaza_|owner_|mapgen_|procedural_|aperture_|hilltop_|sector_|debug_|internal_|prefab_|trench_net_|trench_topo_|trench_section_|nml_branch_|dz_)/i;

const TERRAIN_TAG_DISPLAY_LABELS: Record<string, string> = {
  cover: "Cover",
  blocking: "Blocking",
  elevated: "Elevated",
  climbable: "Climbable",
  climb_device: "Climb Device",
  trench: "Trench",
  trench_wall: "Trench Wall",
  trench_parapet: "Trench Parapet",
  earthwork_rim_parapet: "Sandbag Parapet",
  difficult: "Difficult",
  dangerous: "Dangerous",
  dangerous_fire: "Dangerous (Fire)",
  dangerous_gas: "Dangerous (Gas)",
  dangerous_shrapnel: "Dangerous (Shrapnel)",
  impassable: "Impassable",
  indestructible: "Indestructible",
  mined: "Mined",
  smoke: "Smoke",
  slope: "Slope",
  ramp: "Ramp",
  ladder: "Ladder",
  stairs: "Stairs",
  bridge: "Bridge",
  plank: "Plank",
  footbridge: "Footbridge",
  ford: "Ford",
  wall: "Wall",
  non_standable: "Non-Standable",
  raised_ground: "Raised Ground",
  high_ground: "High Ground",
  ruined_building: "Ruined Building",
  cathedral_masonry: "Cathedral Masonry",
  timber_scaffolding: "Timber Scaffolding",
  rocky_crag: "Rocky Crag",
  ferro_concrete: "Ferro-Concrete",
  pillbox: "Pillbox",
  landmark: "Landmark",
  barbed_wire: "Barbed Wire",
  watercourse: "Watercourse",
  watercourse_crossing: "Ford Crossing",
  ichor_pit: "Ichor Pit",
  field_shrine: "Field Shrine",
  altar_of_torment: "Altar of Torment",
};

/**
 * Returns true when `tag` is an internal procedural-generator / layout marker
 * (`carved_earthwork_sector`, `compound_*`, `stitched_*`, `plaza_skirt`, etc.)
 * that should stay hidden from players unless Spawner / Referee debug editing is open.
 */
export function isInternalProceduralTerrainTag(tag: string): boolean {
  const norm = tag.trim().toLowerCase();
  if (!norm) return true;
  if (INTERNAL_PROCEDURAL_TERRAIN_TAGS.has(norm)) return true;
  return INTERNAL_PROCEDURAL_TAG_PREFIX_RE.test(norm);
}

/**
 * Formats a terrain tag into a clean Title Case display label (`climb_device` -> `Climb Device`).
 */
export function formatTerrainTagLabel(tag: string): string {
  const trimmed = tag.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const mapped = TERRAIN_TAG_DISPLAY_LABELS[lower];
  if (mapped) return mapped;
  return trimmed
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Filters and formats terrain piece tags for user-facing hover tooltips and inspectors:
 * hides internal procedural generator tags unless `includeInternal` is true, and formats
 * remaining tags cleanly into deduplicated Title Case labels.
 */
export function formatTerrainTagsForDisplay(
  tags: readonly string[],
  opts?: { includeInternal?: boolean }
): string[] {
  const includeInternal = Boolean(opts?.includeInternal);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    if (!raw || (!includeInternal && isInternalProceduralTerrainTag(raw))) {
      continue;
    }
    const label = formatTerrainTagLabel(raw);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function formatSingleTerrainNameSegment(
  rawSegment: string,
  labelMode: CanvasLabelMode
): string {
  const trimmed = rawSegment.trim();
  const match = /^(.*[A-Za-z)"\]])\s+#?(\d+)(\s+Copy)?$/i.exec(trimmed);
  if (!match) return rawSegment;
  const [, base, num, copySuffix] = match;
  const suffix = copySuffix ?? "";
  if (labelMode === "full") {
    return `${base} #${num}${suffix}`;
  }
  return `${base}${suffix}`;
}

/**
 * Display-only terrain name formatter: strips auto-appended numeric instance suffixes
 * in `clean` and `tactical` modes (`"Desecrated Shrine 27"` -> `"Desecrated Shrine"`),
 * showing `#27` (`"Desecrated Shrine #27"`) only in `full` mode. Never mutates state.
 */
export function formatTerrainDisplayName(
  rawName: string,
  labelMode: CanvasLabelMode
): string {
  if (!rawName) return rawName;
  const sep = " • ";
  const sepIdx = rawName.indexOf(sep);
  if (sepIdx > 0) {
    const prefix = rawName.slice(0, sepIdx);
    const rest = rawName.slice(sepIdx + sep.length);
    return `${formatSingleTerrainNameSegment(prefix, labelMode)}${sep}${rest}`;
  }
  return formatSingleTerrainNameSegment(rawName, labelMode);
}

/**
 * Anchors North/South Deployment Zone pills near the outer board edges (`y ≈ boardHeight - 0.8"`
 * and `y ≈ 0.8"`) and nudges laterally if a DZ terrain piece sits under `boardWidth / 2`.
 */
export function computeDeploymentZonePillWorldAnchor(
  dz: DeploymentZone,
  board: BoardConfig,
  terrain: readonly TerrainPiece[]
): Point2D {
  if (dz.points.length === 0) {
    return { x: board.width * 0.5, y: dz.side === "north" ? board.height - 0.8 : 0.8 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of dz.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const targetOuterY = dz.side === "north" ? board.height - 0.8 : 0.8;
  const spanY = maxY - minY;
  const anchorY =
    spanY >= 1.1
      ? Math.max(minY + 0.55, Math.min(maxY - 0.55, targetOuterY))
      : (minY + maxY) * 0.5;

  const spanX = maxX - minX;
  const midX = (minX + maxX) * 0.5;
  const minCandX = spanX >= 7 ? minX + 3.2 : minX + spanX * 0.2;
  const maxCandX = spanX >= 7 ? maxX - 3.2 : maxX - spanX * 0.2;

  const measureTerrainClearance = (cx: number): number => {
    let minClear = Number.POSITIVE_INFINITY;
    const sampleXs = [cx - 2.4, cx - 1.2, cx, cx + 1.2, cx + 2.4];
    const sampleYs = [anchorY - 0.4, anchorY, anchorY + 0.4];
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      for (const sx of sampleXs) {
        for (const sy of sampleYs) {
          const probe = { x: sx, y: sy };
          if (pointInPolygon(probe, piece.points)) {
            return 0;
          }
          const d = distanceToPolygonEdges(probe, piece.points);
          if (d < minClear) minClear = d;
        }
      }
    }
    return minClear;
  };

  const xOffsets = [0, -4.5, 4.5, -9, 9, -13.5, 13.5, -18, 18];
  let bestX = Math.max(minCandX, Math.min(maxCandX, midX));
  let bestClearance = -1;

  for (const dx of xOffsets) {
    const candX = Math.max(minCandX, Math.min(maxCandX, midX + dx));
    if (
      dz.points.length >= 3 &&
      !pointInPolygon({ x: candX, y: anchorY }, dz.points) &&
      distanceToPolygonEdges({ x: candX, y: anchorY }, dz.points) > 0.35
    ) {
      continue;
    }
    const clearance = measureTerrainClearance(candX);
    if (clearance >= 0.45) {
      return { x: roundCoord(candX), y: roundCoord(anchorY) };
    }
    if (clearance > bestClearance) {
      bestClearance = clearance;
      bestX = candX;
    }
  }

  return { x: roundCoord(bestX), y: roundCoord(anchorY) };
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

export interface UnitDragPermissionInput {
  unitId: string;
  state: MatchState;
  refereeOverride: boolean;
  forcedMoveActive: boolean;
  moveCapMode: "clamp" | "free";
}

export interface UnitDragPermissionResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Pure movement drag-lock guardrail:
 * - During active structured match play (`matchConfig != null` and `phase === "activation"`),
 *   strictly blocks canvas drag-moving any model that is NOT the currently activated unit
 *   (or active simultaneous `FIRETEAM` partner) unless `Override` (or Forced Move) is ON.
 *   Never bypassed by `Shift` or `moveCapMode === "free"`.
 * - Outside match activation (Blank Sandbox / Deployment repositioning), preserves free dragging
 *   unless another unit is mid-activation in Clamp mode.
 */
/**
 * Resolves the standable surface elevation `objFloorZ` at `(point.x, point.y)` for
 * elevation-layered Objective `( + )` floor reticles (100% rules-agnostic):
 * - Ignores `smoke`, `impassable`, `non_standable` barriers (`wall`, `window`, `doorway`),
 *   solid `cover`/`landmark` blocks, and overhanging upper lofts (`undersideZ !== undefined`)
 *   so an Objective centered on an interior blocking pillar resolves to the room's walkable
 *   floor `z`, while an Objective on a solid walkable hill/bastion resolves to that `topZ`.
 */
export function resolveObjectiveStandableFloorZ(
  point: Point2D,
  terrain: readonly TerrainPiece[],
  impassableTag = "impassable"
): number {
  let highestSolidFloorZ: number | null = null;
  for (let i = 0; i < terrain.length; i++) {
    const piece = terrain[i];
    if (piece.points.length < 3) continue;
    if (piece.tags.includes("smoke")) continue;
    if (impassableTag && piece.tags.includes(impassableTag)) continue;
    if (isNonStandableBarrierPiece(piece)) continue;
    if (piece.partRole === "cover" || piece.partRole === "landmark") continue;
    if (piece.undersideZ !== undefined) continue;
    if (!pointInPolygon(point, piece.points)) continue;
    if (highestSolidFloorZ === null || piece.floorZ > highestSolidFloorZ) {
      highestSolidFloorZ = piece.floorZ;
    }
  }
  return highestSolidFloorZ !== null ? roundCoord(highestSolidFloorZ) : 0;
}

/**
 * Computes the effective visual elevation top (`layerTopZ`) of a terrain piece for
 * elevation-sorted terrain / Objective-reticle interleaving.
 * Walkable sunken trench cavities resolve to their recessed `floorZ` (`< 0"`), while
 * walkable hills/floors resolve to `floorZ` and walls/pillars/parapets/lofts resolve to
 * `Math.max(floorZ, blockingZ)`.
 */
export function getTerrainPieceLayerTopZ(piece: TerrainPiece): number {
  if (
    piece.floorZ < -0.1 &&
    !isNonStandableBarrierPiece(piece) &&
    !piece.tags.includes("impassable")
  ) {
    return roundCoord(piece.floorZ);
  }
  return roundCoord(Math.max(piece.floorZ, piece.blockingZ));
}

export type TerrainPassDrawItem =
  | {
      kind: "terrain";
      piece: TerrainPiece;
      layerTopZ: number;
    }
  | {
      kind: "objective_reticle";
      marker: ScenarioMarker;
      objFloorZ: number;
    };

/**
 * Pure elevation-sorted draw-order planner for the terrain pass (100% rules-agnostic):
 * - Resolves each uncarried Objective marker's standable surface elevation `objFloorZ` via
 *   `resolveObjectiveStandableFloorZ` (ignoring `non_standable` / solid blocking pillars & walls).
 * - Interleaves terrain pieces by `layerTopZ = getTerrainPieceLayerTopZ(piece)` (preserving
 *   intra-bucket array order) so Objective `( + )` floor reticles draw ABOVE walkable surfaces
 *   with `topZ <= objFloorZ` and UNDERNEATH walls, interior blocking pillars, `non_standable`
 *   parapets, and upper lofts whose `topZ > objFloorZ`.
 * - Smoke banks always flush last after all solid terrain and Objective floor reticles.
 */
export function planTerrainAndObjectiveDrawOrder(
  terrain: readonly TerrainPiece[],
  scenarioMarkers: readonly ScenarioMarker[],
  units: MatchState["units"] = {},
  impassableTag = "impassable"
): TerrainPassDrawItem[] {
  const nonSmokeBase: Array<{ piece: TerrainPiece; layerTopZ: number }> = [];
  const elevatedBridges: Array<{ piece: TerrainPiece; layerTopZ: number }> = [];
  const smokePieces: Array<{ piece: TerrainPiece; layerTopZ: number }> = [];

  for (const piece of terrain) {
    const layerTopZ = getTerrainPieceLayerTopZ(piece);
    if (piece.tags.includes("smoke")) {
      smokePieces.push({ piece, layerTopZ });
    } else if (piece.tags.includes("bridge") && piece.floorZ >= 2.0 - 1e-4) {
      elevatedBridges.push({ piece, layerTopZ });
    } else {
      nonSmokeBase.push({ piece, layerTopZ });
    }
  }

  const objectiveEntries: Array<{ marker: ScenarioMarker; objFloorZ: number }> =
    [];
  for (const marker of scenarioMarkers) {
    if (marker.kind !== "objective") continue;
    if (marker.carriedByUnitId && units[marker.carriedByUnitId]) continue;
    const objFloorZ = resolveObjectiveStandableFloorZ(
      { x: marker.x, y: marker.y },
      terrain,
      impassableTag
    );
    objectiveEntries.push({ marker, objFloorZ });
  }

  if (objectiveEntries.length === 0) {
    const out: TerrainPassDrawItem[] = [];
    for (const item of nonSmokeBase) {
      out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
    }
    for (const item of elevatedBridges) {
      out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
    }
    for (const item of smokePieces) {
      out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
    }
    return out;
  }

  const sortedZs = objectiveEntries
    .map((e) => e.objFloorZ)
    .sort((a, b) => a - b);
  const zLevels: number[] = [];
  for (const z of sortedZs) {
    if (zLevels.length === 0 || z - zLevels[zLevels.length - 1] > 0.05) {
      zLevels.push(z);
    }
  }

  const bucketCount = zLevels.length + 1;
  const baseBuckets: Array<Array<{ piece: TerrainPiece; layerTopZ: number }>> =
    Array.from({ length: bucketCount }, () => []);
  const bridgeBuckets: Array<
    Array<{ piece: TerrainPiece; layerTopZ: number }>
  > = Array.from({ length: bucketCount }, () => []);

  const resolveBucketIndex = (layerTopZ: number): number => {
    for (let k = 0; k < zLevels.length; k++) {
      if (layerTopZ <= zLevels[k] + 0.05) return k;
    }
    return zLevels.length;
  };

  for (const item of nonSmokeBase) {
    baseBuckets[resolveBucketIndex(item.layerTopZ)].push(item);
  }
  for (const item of elevatedBridges) {
    bridgeBuckets[resolveBucketIndex(item.layerTopZ)].push(item);
  }

  const out: TerrainPassDrawItem[] = [];
  for (let b = 0; b < bucketCount; b++) {
    for (const item of baseBuckets[b]) {
      out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
    }
    for (const item of bridgeBuckets[b]) {
      out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
    }
    if (b < zLevels.length) {
      const levelZ = zLevels[b];
      for (const obj of objectiveEntries) {
        if (Math.abs(obj.objFloorZ - levelZ) <= 0.05) {
          out.push({
            kind: "objective_reticle",
            marker: obj.marker,
            objFloorZ: obj.objFloorZ,
          });
        }
      }
    }
  }

  for (const item of smokePieces) {
    out.push({ kind: "terrain", piece: item.piece, layerTopZ: item.layerTopZ });
  }
  return out;
}

export function evaluateUnitDragPermission(
  input: UnitDragPermissionInput
): UnitDragPermissionResult {
  const { unitId, state, refereeOverride, forcedMoveActive, moveCapMode } =
    input;
  const act = state.activeActivation;
  const effectiveOverride = Boolean(refereeOverride || act?.refereeOverride);

  const isMatchActivationPhase = Boolean(
    state.matchConfig && state.scenarioState?.phase === "activation"
  );
  if (isMatchActivationPhase) {
    if (effectiveOverride || forcedMoveActive) {
      return { allowed: true };
    }
    if (act && (act.unitId === unitId || act.fireteamPartnerId === unitId)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: "Activate this model first (or toggle Override to reposition)",
    };
  }

  if (!act) return { allowed: true };
  if (act.unitId === unitId || act.fireteamPartnerId === unitId) {
    return { allowed: true };
  }
  if (effectiveOverride || forcedMoveActive || moveCapMode === "free") {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: "Activate this model first (or toggle Override to reposition)",
  };
}
