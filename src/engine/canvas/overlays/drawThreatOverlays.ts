import {
  getBaseRadiiInches,
  isUnitNonBlocking,
  roundCoord,
} from "../../geometry";
import { hasPendingInterrupt } from "../../interruptStack";
import {
  computeIncomingOverwatchLines,
  computeSelectedThreatSightlines,
  resolveSelectedThreatSubjectId,
  resolveThreatViewerSide,
  ThreatLoSCache,
  type ThreatSightline,
  type ThreatUnitContour,
} from "../../threatLoS";
import {
  MovementContourCache,
  type MovementContourKind,
} from "../../movementContour";
import type {
  MatchState,
  Point2D,
  Side,
  UnitProfile,
} from "../../types";
import {
  type ActiveUnitDragVisuals,
  type CanvasRenderContext,
  drawPillLabel,
  roundRectPath,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
  shouldSuppressActiveBotHumanOverlays,
} from "../canvasTypes";
import {
  ENEMY_CONTOUR_PALETTE,
  LOS_AND_RING_THEME,
} from "../canvasTheme";
import {
  makeCenteredScreenRect,
  registerFrameRingLabelRect,
  type ScreenRect,
} from "../labelDecollision";

/* ============================================================================
 * 2.5D LoS-True `🎯 Threat (T)` Pose-Keyed Crisp Vector Contours & Overwatch Sightlines
 * ========================================================================== */

/**
 * Wraps the pose-keyed `ThreatLoSCache` for crisp world-space vector contour rendering
 * (zero blurry stretched offscreen bitmaps; zero recomputation on non-pose store mutations).
 */
export class ThreatOffscreenWashCache {
  readonly losCache = new ThreatLoSCache();

  clear(): void {
    this.losCache.clear();
  }
}

function resolveGhostPoseForThreat(
  activeDrag: ActiveUnitDragVisuals | null
): { unitId: string; pose: { x: number; y: number; z: number; rot: number } } | null {
  if (!activeDrag) return null;
  const useScout =
    Boolean(activeDrag.awaitingDashUnlock) ||
    activeDrag.eval3D.effectiveMoveDist > activeDrag.maxMove + 1e-4;
  if (useScout && activeDrag.scoutPos) {
    return {
      unitId: activeDrag.profile.id,
      pose: {
        x: roundCoord(activeDrag.scoutPos.x),
        y: roundCoord(activeDrag.scoutPos.y),
        z: roundCoord(activeDrag.scoutZ ?? activeDrag.eval3D.desiredEndZ),
        rot: roundCoord(activeDrag.currentState.rot),
      },
    };
  }
  return {
    unitId: activeDrag.profile.id,
    pose: {
      x: roundCoord(activeDrag.eval3D.landingPos.x),
      y: roundCoord(activeDrag.eval3D.landingPos.y),
      z: roundCoord(activeDrag.eval3D.landingZ),
      rot: roundCoord(activeDrag.currentState.rot),
    },
  };
}


function traceContourLoopsPath(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  loops: readonly Point2D[][]
): void {
  ctx.beginPath();
  for (let i = 0; i < loops.length; i++) {
    const loop = loops[i];
    if (loop.length < 3) continue;
    const p0 = rc.worldToScreen(loop[0].x, loop[0].y);
    ctx.moveTo(p0.x, p0.y);
    for (let j = 1; j < loop.length; j++) {
      const pj = rc.worldToScreen(loop[j].x, loop[j].y);
      ctx.lineTo(pj.x, pj.y);
    }
    ctx.closePath();
  }
}

function drawClippedUnitThreatContour(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  contour: ThreatUnitContour,
  profile: UnitProfile,
  style: {
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    dash?: readonly number[];
    casingStyle?: string;
    casingWidth?: number;
  }
): void {
  if (contour.loops.length === 0) return;

  const boardTopLeft = rc.worldToScreen(0, contour.boardHeight);
  const boardWpx = contour.boardWidth * rc.pxPerInch;
  const boardHpx = contour.boardHeight * rc.pxPerInch;

  const sp = rc.worldToScreen(contour.pose.x, contour.pose.y);
  const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
  // Match sample infantry base radius (~0.492") so range clip aligns seamlessly with sampled 3D gap
  const samplePad = 0.5;
  const clipRxPx = (rx + contour.maxThreatRangeInches + samplePad) * rc.pxPerInch;
  const clipRyPx = (ry + contour.maxThreatRangeInches + samplePad) * rc.pxPerInch;

  ctx.save();
  // Clip 1: Strict playable board bounds
  ctx.beginPath();
  ctx.rect(boardTopLeft.x, boardTopLeft.y, boardWpx, boardHpx);
  ctx.clip();

  // Clip 2: Exact smooth mathematical max-range boundary
  ctx.save();
  ctx.translate(sp.x, sp.y);
  if (!isRound) {
    ctx.rotate((contour.pose.rot * Math.PI) / 180);
  }
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, clipRxPx, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, clipRxPx, clipRyPx, 0, 0, Math.PI * 2);
  }
  ctx.restore();
  ctx.clip();

  traceContourLoopsPath(rc, ctx, contour.loops);
  ctx.fillStyle = style.fillStyle;
  ctx.fill("evenodd");

  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (style.casingStyle && style.casingWidth) {
    ctx.setLineDash([]);
    ctx.strokeStyle = style.casingStyle;
    ctx.lineWidth = style.casingWidth;
    ctx.stroke();
  }

  ctx.setLineDash(style.dash ? [...style.dash] : []);
  ctx.strokeStyle = style.strokeStyle;
  ctx.lineWidth = style.lineWidth;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function resolveFriendlyTargetForOverwatch(
  rc: CanvasRenderContext,
  state: MatchState,
  viewerSide: Side,
  activeDrag: ActiveUnitDragVisuals | null
): {
  targetUnitId: string;
  targetPoseOverride: { x: number; y: number; z: number; rot: number } | null;
} | null {
  const selection = rc.store.getSelection();
  const ghost = resolveGhostPoseForThreat(activeDrag);

  if (ghost) {
    const gProf = rc.store.findUnitProfile(ghost.unitId);
    if (gProf && gProf.side === viewerSide) {
      return { targetUnitId: ghost.unitId, targetPoseOverride: ghost.pose };
    }
  }
  if (selection?.kind === "unit") {
    const selProf = rc.store.findUnitProfile(selection.id);
    if (selProf && selProf.side === viewerSide) {
      return { targetUnitId: selection.id, targetPoseOverride: null };
    }
  }
  if (state.activeActivation) {
    const actProf = rc.store.findUnitProfile(state.activeActivation.unitId);
    if (actProf && actProf.side === viewerSide) {
      return { targetUnitId: actProf.id, targetPoseOverride: null };
    }
  }
  return null;
}

/**
 * Draws pose-keyed crisp 2.5D LoS vector contour borders beneath tokens:
 * - `Selected`: Crisp `2px` vector contour border + light `~7%` vector fill tracing the
 *   selected unit's exact 2.5D LoS shadow & max weapon range.
 * - `All`: Crisp per-enemy individual vector contour borders with compact `[CODE]` perimeter
 *   labels, brightening any hovered enemy or enemy with live LoS to the active unit/staged ghost
 *   while keeping interior fill ultra-subtle (`<= 4%`).
 */
export function drawThreatVisibilityUnderlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  washCache: ThreatOffscreenWashCache,
  activeDrag: ActiveUnitDragVisuals | null
): void {
  const threatMode = rc.store.getThreatMode();
  if (threatMode === "off") return;
  const getThreatProfile = rc.callbacks.getUnitThreatProfile;
  if (!getThreatProfile) return;

  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();
  const viewerSide = resolveThreatViewerSide(state, selection);

  if (threatMode === "selected") {
    const subjectId = resolveSelectedThreatSubjectId(state, selection);
    if (!subjectId) return;
    const profile = rc.store.findUnitProfile(subjectId);
    const uState = state.units[subjectId];
    if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
      return;
    }
    const threatProfile = getThreatProfile(subjectId);
    if (!threatProfile || !(threatProfile.maxThreatRangeInches > 0)) return;

    const ghost = resolveGhostPoseForThreat(activeDrag);
    const poseOverride =
      ghost && ghost.unitId === subjectId ? ghost.pose : null;

    const { contour } = washCache.losCache.getUnitThreatContour({
      state,
      ruleset,
      unitId: subjectId,
      poseOverride,
      threatProfile,
    });
    if (!contour) return;

    const isFriendly = profile.side === viewerSide;
    const rgb = isFriendly ? "56, 189, 248" : "248, 113, 113";
    const stroke = `rgba(${rgb}, 0.90)`;
    const fill = `rgba(${rgb}, 0.07)`;
    const pillFg = isFriendly ? "#bae6fd" : "#fecaca";

    drawClippedUnitThreatContour(rc, ctx, contour, profile, {
      fillStyle: fill,
      strokeStyle: stroke,
      lineWidth: 2.0,
      casingStyle: "rgba(9, 12, 16, 0.55)",
      casingWidth: 3.4,
    });

    // Subtle outer max-range reference ring + compact range pill
    const cx = poseOverride?.x ?? uState.x;
    const cy = poseOverride?.y ?? uState.y;
    const rotDeg = poseOverride?.rot ?? uState.rot;
    const sp = rc.worldToScreen(cx, cy);
    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const ringRxPx = (rx + threatProfile.maxThreatRangeInches) * rc.pxPerInch;
    const ringRyPx = (ry + threatProfile.maxThreatRangeInches) * rc.pxPerInch;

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
    ctx.setLineDash([7, 6]);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = `rgba(${rgb}, 0.42)`;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    const pillText = `[${profile.code}] ${threatProfile.rangeLabel}`;
    const pillY = Math.max(20, Math.min(rc.cssHeight - 20, sp.y - ringRyPx));
    const pillX = Math.max(70, Math.min(rc.cssWidth - 70, sp.x));
    drawPillLabel(
      ctx,
      pillX,
      pillY,
      pillText,
      "rgba(11, 14, 18, 0.90)",
      stroke,
      pillFg
    );
    return;
  }

  // `All` mode: Crisp per-enemy individual 2.5D vector contour borders with `[CODE]` perimeter labels
  const ghost = resolveGhostPoseForThreat(activeDrag);
  const { contours } = washCache.losCache.getAllEnemyThreatContours({
    state,
    ruleset,
    viewerSide,
    getThreatProfile,
    excludeUnitId: ghost?.unitId ?? null,
  });
  if (contours.length === 0) return;

  const hoveredUnitId =
    rc.hovered?.kind === "unit" ? rc.hovered.id : null;
  const liveOverwatchEnemyIds = new Set<string>();
  const friendlyTgt = resolveFriendlyTargetForOverwatch(
    rc,
    state,
    viewerSide,
    activeDrag
  );
  if (friendlyTgt) {
    const incoming = computeIncomingOverwatchLines({
      state,
      ruleset,
      targetUnitId: friendlyTgt.targetUnitId,
      targetPoseOverride: friendlyTgt.targetPoseOverride,
      getThreatProfile,
    });
    for (const line of incoming) {
      liveOverwatchEnemyIds.add(line.fromUnitId);
    }
  }

  const ordered = contours
    .map((contour, idx) => ({
      contour,
      palette: ENEMY_CONTOUR_PALETTE[idx % ENEMY_CONTOUR_PALETTE.length],
      highlighted:
        contour.unitId === hoveredUnitId ||
        liveOverwatchEnemyIds.has(contour.unitId),
    }))
    .sort((a, b) => Number(a.highlighted) - Number(b.highlighted));

  const placedLabels: ScreenBadgeBox[] = [];

  for (const item of ordered) {
    const profile = rc.store.findUnitProfile(item.contour.unitId);
    if (!profile) continue;

    const { rgb, text, dash } = item.palette;
    const isHi = item.highlighted;

    drawClippedUnitThreatContour(rc, ctx, item.contour, profile, {
      fillStyle: `rgba(${rgb}, ${isHi ? 0.04 : 0.022})`,
      strokeStyle: `rgba(${rgb}, ${isHi ? 0.96 : 0.72})`,
      lineWidth: isHi ? 2.3 : 1.6,
      dash: isHi ? [] : dash,
      casingStyle: isHi ? "rgba(9, 12, 16, 0.72)" : undefined,
      casingWidth: isHi ? 3.8 : undefined,
    });

    // Compact `[CODE]` perimeter label along this enemy's contour border
    if (item.contour.labelAnchor) {
      const rawSc = rc.worldToScreen(
        item.contour.labelAnchor.x,
        item.contour.labelAnchor.y
      );
      if (
        rawSc.x >= 16 &&
        rawSc.x <= rc.cssWidth - 16 &&
        rawSc.y >= 16 &&
        rawSc.y <= rc.cssHeight - 16
      ) {
        const tag = `[${item.contour.unitCode}]`;
        ctx.save();
        ctx.font = isHi
          ? "800 9.5px 'Segoe UI', system-ui, sans-serif"
          : "700 9px 'Segoe UI', system-ui, sans-serif";
        const tw = ctx.measureText(tag).width + 8;
        const th = 14;
        const placed =
          placeNonOverlappingXRayBadge({
            cx: rawSc.x,
            cy: rawSc.y,
            width: tw,
            height: th,
            text: tag,
            placedBoxes: placedLabels,
            normalDir: { x: 0, y: -1 },
            tangentDir: { x: 1, y: 0 },
          }) ?? rawSc;
        ctx.fillStyle = isHi
          ? "rgba(11, 14, 19, 0.96)"
          : "rgba(11, 14, 19, 0.86)";
        ctx.strokeStyle = `rgba(${rgb}, ${isHi ? 0.96 : 0.78})`;
        ctx.lineWidth = isHi ? 1.4 : 1.05;
        roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isHi ? "#ffffff" : text;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, placed.x, placed.y + 0.5);
        ctx.restore();
      }
    }
  }
}

function drawThreatSightlineBatch(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  lines: readonly ThreatSightline[],
  opts: { isIncomingOverwatch: boolean; viewerSide: Side }
): void {
  if (lines.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const line of lines) {
    const fromSc = rc.worldToScreen(line.fromPoint.x, line.fromPoint.y);
    const toSc = rc.worldToScreen(line.toPoint.x, line.toPoint.y);
    const isCover = line.losStatus === "PARTIAL";
    const isFriendlySource = line.fromSide === opts.viewerSide;

    const stroke = opts.isIncomingOverwatch
      ? isCover
        ? "rgba(251, 191, 36, 0.92)"
        : "rgba(248, 113, 113, 0.95)"
      : isFriendlySource
      ? isCover
        ? "rgba(251, 191, 36, 0.9)"
        : "rgba(56, 189, 248, 0.92)"
      : isCover
      ? "rgba(251, 146, 60, 0.9)"
      : "rgba(248, 113, 113, 0.92)";

    // Subtle dark contrast casing
    ctx.beginPath();
    ctx.setLineDash([]);
    ctx.moveTo(fromSc.x, fromSc.y);
    ctx.lineTo(toSc.x, toSc.y);
    ctx.strokeStyle = "rgba(9, 12, 16, 0.72)";
    ctx.lineWidth = 3.8;
    ctx.stroke();

    // Primary sightline (CLEAR = solid, COVER/PARTIAL = dashed)
    ctx.beginPath();
    ctx.setLineDash(isCover ? [6, 4] : []);
    ctx.moveTo(fromSc.x, fromSc.y);
    ctx.lineTo(toSc.x, toSc.y);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.setLineDash([]);

    // Directional chevron near target endpoint
    const dx = toSc.x - fromSc.x;
    const dy = toSc.y - fromSc.y;
    const len = Math.hypot(dx, dy);
    if (len >= 18) {
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = ux;
      const tipX = toSc.x - ux * 6;
      const tipY = toSc.y - uy * 6;
      ctx.beginPath();
      ctx.moveTo(tipX - ux * 8 + nx * 4.5, tipY - uy * 8 + ny * 4.5);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX - ux * 8 - nx * 4.5, tipY - uy * 8 - ny * 4.5);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.0;
      ctx.stroke();

      // Compact midpoint badge
      const mx = fromSc.x + dx * 0.5;
      const my = fromSc.y + dy * 0.5;
      const tag = opts.isIncomingOverwatch
        ? `⚠ [${line.fromCode}] ${line.gap3D.toFixed(1)}"${isCover ? " COV" : ""}`
        : `${line.gap3D.toFixed(1)}"${isCover ? " COV" : ""}`;
      ctx.save();
      ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 10;
      ctx.fillStyle = "rgba(11, 14, 18, 0.90)";
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, mx - tw / 2, my - 7.5, tw, 15, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isCover
        ? "#fde68a"
        : opts.isIncomingOverwatch || !isFriendlySource
        ? "#fecaca"
        : "#e0f2fe";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, mx, my + 0.5);
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Draws crisp 2.5D LoS sightlines above unit tokens:
 * - `Selected` mode: outgoing sightlines (`CLEAR` solid / `COVER` dashed) from inspected unit to visible enemies in range.
 * - `All` mode: incoming red/amber overwatch lines from enemies with real 2.5D LoS + range to the selected/active friendly unit or active staged ghost.
 */
export function drawThreatSightlinesOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  activeDrag: ActiveUnitDragVisuals | null
): void {
  const threatMode = rc.store.getThreatMode();
  if (threatMode === "off") return;
  const getThreatProfile = rc.callbacks.getUnitThreatProfile;
  if (!getThreatProfile) return;

  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();
  const viewerSide = resolveThreatViewerSide(state, selection);

  if (threatMode === "selected") {
    const subjectId = resolveSelectedThreatSubjectId(state, selection);
    if (!subjectId) return;
    const threatProfile = getThreatProfile(subjectId);
    if (!threatProfile || !(threatProfile.maxThreatRangeInches > 0)) return;
    const ghost = resolveGhostPoseForThreat(activeDrag);
    const poseOverride =
      ghost && ghost.unitId === subjectId ? ghost.pose : null;
    const lines = computeSelectedThreatSightlines({
      state,
      ruleset,
      unitId: subjectId,
      poseOverride,
      threatProfile,
    });
    drawThreatSightlineBatch(rc, ctx, lines, {
      isIncomingOverwatch: false,
      viewerSide,
    });
    return;
  }

  // `All` mode: live incoming overwatch lines to friendly unit or active staged ghost
  const ghost = resolveGhostPoseForThreat(activeDrag);
  let targetUnitId: string | null = null;
  let targetPoseOverride: { x: number; y: number; z: number; rot: number } | null =
    null;

  if (ghost) {
    const gProf = rc.store.findUnitProfile(ghost.unitId);
    if (gProf && gProf.side === viewerSide) {
      targetUnitId = ghost.unitId;
      targetPoseOverride = ghost.pose;
    }
  }

  if (!targetUnitId && selection?.kind === "unit") {
    const selProf = rc.store.findUnitProfile(selection.id);
    if (selProf && selProf.side === viewerSide) {
      targetUnitId = selection.id;
    }
  }
  if (!targetUnitId && state.activeActivation) {
    const actProf = rc.store.findUnitProfile(state.activeActivation.unitId);
    if (actProf && actProf.side === viewerSide) {
      targetUnitId = actProf.id;
    }
  }

  if (!targetUnitId) return;

  const incoming = computeIncomingOverwatchLines({
    state,
    ruleset,
    targetUnitId,
    targetPoseOverride,
    getThreatProfile,
  });
  drawThreatSightlineBatch(rc, ctx, incoming, {
    isIncomingOverwatch: true,
    viewerSide,
  });
}

/**
 * Renders the active/selected unit's pose-keyed dynamic 2.5D reachable **1st movement ring**:
 * - Solid cyan (or Charge orange / Retreat red) vector contour tracing exact roll-free safe reach
 *   from `(anchorX, anchorY, anchorZ)` across trench climbs, ledges, ascending ramps, `DIFFICULT`
 *   craters, `IMPASSABLE` walls, and enemy `1"` engagement zones.
 * - Subtle, very low-opacity dashed Euclidean circle at flat `remainingMove` whenever terrain or
 *   obstacles shrink the solid contour, showing how much range was shortened and revealing the
 *   extended Risky Gap-Jump / Sheer-Climb band.
 */
export function drawDynamicFirstMovementRing(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  contourCache: MovementContourCache,
  activeDrag: ActiveUnitDragVisuals | null,
  occupiedRects?: ScreenRect[]
): void {
  const getSpec = rc.callbacks.getUnitOverlaySpec;
  if (!getSpec) return;

  const state = rc.store.getState();
  if (
    rc.store.getCombatTargeting() ||
    state.pendingReaction ||
    hasPendingInterrupt(state)
  ) {
    return;
  }
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();
  const hoveredUnitId = rc.hovered?.kind === "unit" ? rc.hovered.id : null;
  if (
    shouldSuppressActiveBotHumanOverlays(
      state,
      rc.store.getRefereeOverride(),
      hoveredUnitId
    )
  ) {
    return;
  }

  const focalUnitId =
    hoveredUnitId &&
    shouldSuppressActiveBotHumanOverlays(state, rc.store.getRefereeOverride(), null)
      ? hoveredUnitId
      : state.activeActivation?.unitId ??
        (selection?.kind === "unit" ? selection.id : null);
  if (!focalUnitId) return;

  const profile = rc.store.findUnitProfile(focalUnitId);
  const uState = state.units[focalUnitId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return;
  }

  const spec = getSpec(focalUnitId);
  if (!spec || !spec.innerMoveRadiusInches || spec.innerMoveRadiusInches <= 0) {
    return;
  }

  const anchorPos =
    activeDrag && activeDrag.profile.id === focalUnitId
      ? activeDrag.startPos
      : { x: uState.x, y: uState.y };
  const anchorZ =
    activeDrag && activeDrag.profile.id === focalUnitId
      ? activeDrag.startZ
      : uState.z;
  const anchorRot =
    activeDrag && activeDrag.profile.id === focalUnitId
      ? activeDrag.startRot
      : uState.rot;

  const tone = spec.innerMoveTone ?? "move";
  const allow = spec.activeDragAllowance;
  const moveKind: MovementContourKind =
    allow?.modeLabel === "Dash" ? "dash" : tone;

  const act = state.activeActivation;
  let footprintReachCap:
    | { startCenter: Point2D; startRot: number; maxReachInches: number }
    | undefined;
  if (act?.unitId === profile.id) {
    if (act.activeDragMode === "dash") {
      const pose = act.dashStartPose ?? {
        x: anchorPos.x,
        y: anchorPos.y,
        rot: anchorRot,
      };
      footprintReachCap = {
        startCenter: { x: pose.x, y: pose.y },
        startRot: pose.rot,
        maxReachInches: act.dashAllowanceInches,
      };
    } else if (
      moveKind !== "charge" &&
      moveKind !== "retreat" &&
      act.movementSlot !== "charge" &&
      act.movementSlot !== "retreat"
    ) {
      const pose = act.moveStartPose ?? {
        x: anchorPos.x,
        y: anchorPos.y,
        rot: anchorRot,
      };
      footprintReachCap = {
        startCenter: { x: pose.x, y: pose.y },
        startRot: pose.rot,
        maxReachInches: act.moveAllowanceInches,
      };
    }
  }

  const { contour } = contourCache.getContour({
    state,
    ruleset,
    unitId: focalUnitId,
    anchorPos,
    anchorZ,
    anchorRot,
    remainingMove: spec.innerMoveRadiusInches,
    effectiveMoveCharacteristic:
      allow?.effectiveMoveCharacteristicInches ?? spec.innerMoveRadiusInches,
    moveKind,
    ignoreDifficultTerrain: Boolean(allow?.ignoreDifficultTerrain),
    ignoreClimbAndFall: Boolean(allow?.ignoreClimbAndFall),
    enforceEnemyEngagementBuffer: Boolean(allow?.enforceEnemyEngagementBuffer),
    exemptEnemyTargetIds: allow?.exemptEnemyTargetIds,
    autoSnapZ: rc.store.getAutoSnapZ(),
    effectiveTerrain: allow?.effectiveTerrain,
    footprintReachCap,
  });

  const ringTheme = LOS_AND_RING_THEME.rings[tone];
  const stroke = ringTheme.stroke;
  const flatRefStroke = ringTheme.flatRefStroke;
  const fill = ringTheme.fill;
  const fg = ringTheme.fg;

  const boardTopLeft = rc.worldToScreen(0, state.board.height);
  const boardWpx = state.board.width * rc.pxPerInch;
  const boardHpx = state.board.height * rc.pxPerInch;
  const sp = rc.worldToScreen(anchorPos.x, anchorPos.y);
  const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
  // Outer base-rim visual radius (`M + R`), while pill labels always display true tabletop `M` (`M8A.4`).
  const flatRxPx = (spec.innerMoveRadiusInches + rx) * rc.pxPerInch;
  const flatRyPx = (spec.innerMoveRadiusInches + ry) * rc.pxPerInch;

  ctx.save();
  ctx.beginPath();
  ctx.rect(boardTopLeft.x, boardTopLeft.y, boardWpx, boardHpx);
  ctx.clip();

  // 1. Subtle low-opacity dashed Euclidean reference circle at flat `remainingMove + R` when shrunk
  if (!contour || contour.isShrunkFromFlat) {
    ctx.save();
    ctx.translate(sp.x, sp.y);
    if (!isRound) {
      ctx.rotate((anchorRot * Math.PI) / 180);
    }
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, flatRxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, flatRxPx, flatRyPx, 0, 0, Math.PI * 2);
    }
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = flatRefStroke;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 2. Solid dynamic 2.5D reachable movement contour (outer base-rim envelope)
  if (contour && contour.loops.length > 0) {
    traceContourLoopsPath(rc, ctx, contour.loops);
    ctx.fillStyle = fill;
    ctx.fill("evenodd");
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  } else {
    // Graceful fallback if contour produced zero loops
    ctx.save();
    ctx.translate(sp.x, sp.y);
    if (!isRound) {
      ctx.rotate((anchorRot * Math.PI) / 180);
    }
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, flatRxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, flatRxPx, flatRyPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  // 3. Compact `Move X.X"` ring label anchored to the top of the dynamic contour
  if (spec.innerMoveLabel) {
    const labelSc = contour
      ? rc.worldToScreen(contour.topLabelAnchor.x, contour.topLabelAnchor.y)
      : { x: sp.x, y: sp.y - flatRyPx };
    const tagX = Math.max(40, Math.min(rc.cssWidth - 40, labelSc.x));
    const tagY = Math.max(16, Math.min(rc.cssHeight - 16, labelSc.y));
    ctx.save();
    ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(spec.innerMoveLabel).width + 10;
    const th = 15;
    ctx.fillStyle = "rgba(11, 14, 18, 0.88)";
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.1;
    roundRectPath(ctx, tagX - tw / 2, tagY - th / 2, tw, th, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(spec.innerMoveLabel, tagX, tagY + 0.5);
    ctx.restore();
    const ringRect = makeCenteredScreenRect(tagX, tagY, tw, th, {
      kind: "ring_label",
      text: spec.innerMoveLabel,
    });
    registerFrameRingLabelRect(rc, ringRect);
    occupiedRects?.push(ringRect);
  }
}
