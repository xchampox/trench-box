import {
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  distance2D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  isUnitOnBattlefield,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
} from "../../geometry";
import type {
  BaseShape,
  BotActionPreviewOverlaySpec,
  ClimbEvent,
  MatchState,
  MoveLoSSightlineResult,
  Point2D,
  RedeployOverlaySpec,
  UnitProfile,
} from "../../types";
import {
  type CombatAffectedSpokeTarget,
  type CombatCanvasOverlaySpec,
  type ActiveUnitDragVisuals,
  VERTEX_HANDLE_RADIUS_PX,
  type CanvasRenderContext,
  drawPillLabel,
  roundRectPath,
  formatSignedInches,
  formatMoveAllowanceDisplay,
} from "../canvasTypes";
import {
  BOARD_MAT_THEME,
  LOS_AND_RING_THEME,
  SCENARIO_TONE_STYLES,
  SIDE_TOKEN_THEME,
} from "../canvasTheme";
import { drawMiniShieldPip } from "../drawUnits";
import {
  getFrameCalloutOccupiedRects,
  getFrameRingLabelRects,
  placeRayMidpointCallout,
  type ScreenRect,
} from "../labelDecollision";

export interface SightlinePillObstacle {
  x: number;
  y: number;
  rxPx: number;
  ryPx: number;
  hasMarkers?: boolean;
}

export interface SightlineMidpointPillPlacement {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  displaced: boolean;
  needsLeader: boolean;
}

/**
 * Pure screen-space collision nudge for sightline midpoint callout pills
 * (`MELEE 0.38" • TRUE LOS`, `7.6" SHORT • TRUE LOS`, `2D/3D • CLEAR`, etc.).
 * If the default midpoint pill overlaps the attacker disc, target disc, or any nearby
 * deployed unit disc + its 12-o'clock counter arc, shifts the pill perpendicularly or
 * vertically clear of all obstacles and flags a subtle leader tick when displaced > `18px`.
 */
export function computeSightlineMidpointPillPlacement(input: {
  p1: Point2D;
  p2: Point2D;
  pillWidth: number;
  pillHeight: number;
  defaultOffsetY?: number;
  obstacles: readonly SightlinePillObstacle[];
  extraObstacleRects?: readonly ScreenRect[];
  viewportWidth: number;
  viewportHeight: number;
  leaderThresholdPx?: number;
}): SightlineMidpointPillPlacement {
  const {
    p1,
    p2,
    pillWidth,
    pillHeight,
    obstacles,
    extraObstacleRects,
    viewportWidth,
    viewportHeight,
  } = input;
  const defaultOffsetY = input.defaultOffsetY ?? -14;
  const leaderThresholdPx = input.leaderThresholdPx ?? 18;
  const segMidX = (p1.x + p2.x) * 0.5;
  const segMidY = (p1.y + p2.y) * 0.5;

  const hw = pillWidth * 0.5;
  const hh = pillHeight * 0.5;
  const minXBound = hw + 8;
  const maxXBound = Math.max(minXBound, viewportWidth - hw - 8);
  const minYBound = hh + 10;
  const maxYBound = Math.max(minYBound, viewportHeight - hh - 10);
  const clampPt = (x: number, y: number): Point2D => ({
    x: Math.max(minXBound, Math.min(maxXBound, x)),
    y: Math.max(minYBound, Math.min(maxYBound, y)),
  });

  const obsRects = obstacles.map((o) => {
    const topPad = o.hasMarkers ? 24 : 6;
    const sidePad = o.hasMarkers ? 8 : 4;
    const bottomPad = 6;
    return {
      minX: o.x - o.rxPx - sidePad,
      maxX: o.x + o.rxPx + sidePad,
      minY: o.y - o.ryPx - topPad,
      maxY: o.y + o.ryPx + bottomPad,
    };
  });
  if (extraObstacleRects) {
    for (const r of extraObstacleRects) {
      obsRects.push({
        minX: r.minX,
        maxX: r.maxX,
        minY: r.minY,
        maxY: r.maxY,
      });
    }
  }

  const overlapArea = (cx: number, cy: number): number => {
    const pMinX = cx - hw - 3;
    const pMaxX = cx + hw + 3;
    const pMinY = cy - hh - 3;
    const pMaxY = cy + hh + 3;
    let total = 0;
    for (const r of obsRects) {
      const ox = Math.min(pMaxX, r.maxX) - Math.max(pMinX, r.minX);
      if (ox <= 0) continue;
      const oy = Math.min(pMaxY, r.maxY) - Math.max(pMinY, r.minY);
      if (oy <= 0) continue;
      total += ox * oy;
    }
    return total;
  };

  const rawCand = clampPt(segMidX, segMidY + defaultOffsetY);
  if (overlapArea(rawCand.x, rawCand.y) <= 0) {
    return {
      x: rawCand.x,
      y: rawCand.y,
      anchorX: segMidX,
      anchorY: segMidY,
      displaced: false,
      needsLeader: false,
    };
  }

  // Build candidate directions: ray 30%/70% fallbacks first on long rays, then perpendicular & vertical shifts
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const segLen = Math.hypot(dx, dy);

  if (segLen >= 48) {
    const rayFallbacks: Array<{ t: number; dyOff: number }> = [
      { t: 0.3, dyOff: defaultOffsetY },
      { t: 0.7, dyOff: defaultOffsetY },
      { t: 0.3, dyOff: defaultOffsetY - (pillHeight + 6) },
      { t: 0.3, dyOff: defaultOffsetY + (pillHeight + 6) },
      { t: 0.7, dyOff: defaultOffsetY - (pillHeight + 6) },
      { t: 0.7, dyOff: defaultOffsetY + (pillHeight + 6) },
    ];
    for (const fb of rayFallbacks) {
      const ax = p1.x + dx * fb.t;
      const ay = p1.y + dy * fb.t;
      const cand = clampPt(ax, ay + fb.dyOff);
      if (overlapArea(cand.x, cand.y) <= 0) {
        const distFromAnchor = Math.hypot(cand.x - ax, cand.y - ay);
        return {
          x: cand.x,
          y: cand.y,
          anchorX: ax,
          anchorY: ay,
          displaced: true,
          needsLeader: distFromAnchor > leaderThresholdPx,
        };
      }
    }
  }
  const dirs: Array<{ x: number; y: number; bias: number }> = [];
  if (segLen > 2) {
    const nx = -dy / segLen;
    const ny = dx / segLen;
    // Prefer whichever perpendicular points downward (+Y) slightly to keep 12-o'clock counters clear
    if (ny >= 0) {
      dirs.push({ x: nx, y: ny, bias: 0 });
      dirs.push({ x: -nx, y: -ny, bias: 2 });
    } else {
      dirs.push({ x: -nx, y: -ny, bias: 0 });
      dirs.push({ x: nx, y: ny, bias: 2 });
    }
  }
  dirs.push(
    { x: 0, y: 1, bias: 1 },
    { x: 1, y: 0, bias: 2 },
    { x: -1, y: 0, bias: 2 },
    { x: 0, y: -1, bias: 4 },
    { x: 0.707, y: 0.707, bias: 3 },
    { x: -0.707, y: 0.707, bias: 3 },
    { x: 0.707, y: -0.707, bias: 5 },
    { x: -0.707, y: -0.707, bias: 5 }
  );

  const steps = [24, 34, 46, 58, 72, 88, 108, 132, 160];
  let bestClear: { x: number; y: number; score: number } | null = null;
  let bestFallback: { x: number; y: number; area: number; dist: number } = {
    x: rawCand.x,
    y: rawCand.y,
    area: overlapArea(rawCand.x, rawCand.y),
    dist: Math.hypot(rawCand.x - segMidX, rawCand.y - segMidY),
  };

  for (const step of steps) {
    for (const d of dirs) {
      const cand = clampPt(segMidX + d.x * step, segMidY + d.y * step);
      const area = overlapArea(cand.x, cand.y);
      const dist = Math.hypot(cand.x - segMidX, cand.y - segMidY);
      if (area <= 0) {
        const score = dist + d.bias;
        if (!bestClear || score < bestClear.score) {
          bestClear = { x: cand.x, y: cand.y, score };
        }
      } else if (
        area < bestFallback.area - 1e-3 ||
        (Math.abs(area - bestFallback.area) <= 1e-3 && dist < bestFallback.dist)
      ) {
        bestFallback = { x: cand.x, y: cand.y, area, dist };
      }
    }
    if (bestClear) break;
  }

  const chosen = bestClear ?? bestFallback;
  const finalDist = Math.hypot(chosen.x - segMidX, chosen.y - segMidY);
  return {
    x: chosen.x,
    y: chosen.y,
    anchorX: segMidX,
    anchorY: segMidY,
    displaced: true,
    needsLeader: finalDist > leaderThresholdPx,
  };
}

function collectDeployedUnitPillObstacles(
  rc: CanvasRenderContext,
  state: MatchState
): SightlinePillObstacle[] {
  const ruleset = rc.store.getRuleset();
  const obstacles: SightlinePillObstacle[] = [];
  for (const sideKey of ["south", "north"] as const) {
    for (const prof of state.rosters[sideKey].profiles) {
      const u = state.units[prof.id];
      if (!isUnitOnBattlefield(u, ruleset.statusFlags)) continue;
      const sp = rc.worldToScreen(u.x, u.y);
      const { rx, ry } = getBaseRadiiInches(prof.base);
      const hasMarkers = ruleset.markerTypes.some(
        (def) => (u.markers[def.id] ?? 0) > 0
      );
      obstacles.push({
        x: sp.x,
        y: sp.y,
        rxPx: Math.max(4, rx * rc.pxPerInch),
        ryPx: Math.max(4, ry * rc.pxPerInch),
        hasMarkers,
      });
    }
  }
  return obstacles;
}

function drawPillLeaderTick(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  anchorY: number,
  pillX: number,
  pillY: number,
  stroke: string
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(anchorX, anchorY);
  ctx.lineTo(pillX, pillY);
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = stroke;
  ctx.globalAlpha = 0.72;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(anchorX, anchorY, 2.4, 0, Math.PI * 2);
  ctx.fillStyle = stroke;
  ctx.fill();
  ctx.restore();
}

export function drawLoSOverlay(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  hasActiveUnitDrag: boolean,
  extraObstacleRects?: readonly ScreenRect[]
): void {
  const pair = rc.store.getLoSPair();
  if (!pair) return;

  const state = rc.store.getState();
  const obsProfile = rc.store.findUnitProfile(pair.observerId);
  const obsState = state.units[pair.observerId];
  const tgtProfile = rc.store.findUnitProfile(pair.targetId);
  const tgtState = state.units[pair.targetId];
  if (!obsProfile || !obsState || !tgtProfile || !tgtState) return;

  const los = computeLoS25D({
    observerProfile: obsProfile,
    observerState: obsState,
    targetProfile: tgtProfile,
    targetState: tgtState,
    terrain: state.terrain,
    statusFlags: rc.store.getRuleset().statusFlags,
    unitOccluders: collectMatchStateUnitLoSOccluders(
      state,
      rc.store.getRuleset().statusFlags,
      [obsProfile.id, tgtProfile.id]
    ),
  });

  const palette =
    los.status === "CLEAR"
      ? LOS_AND_RING_THEME.los.clear
      : los.status === "PARTIAL"
      ? LOS_AND_RING_THEME.los.partial
      : LOS_AND_RING_THEME.los.blocked;

  // Subtle Target & Observer Reticle Rings
  for (const item of [
    { p: obsProfile, u: obsState, tag: "A" },
    { p: tgtProfile, u: tgtState, tag: "B" },
  ]) {
    const sp = rc.worldToScreen(item.u.x, item.u.y);
    const { rx, ry, isRound } = getBaseRadiiInches(item.p.base);
    const rxPx = Math.max(4, rx * rc.pxPerInch) + 7.5;
    const ryPx = Math.max(4, ry * rc.pxPerInch) + 7.5;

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

  const p1Screen = rc.worldToScreen(los.p1.x, los.p1.y);
  const p2Screen = rc.worldToScreen(los.p2.x, los.p2.y);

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
    ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.occludedRay;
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
    ctx.strokeStyle = BOARD_MAT_THEME.voidInk;
    ctx.lineWidth = 3.8;
    ctx.stroke();
    ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.clipMark;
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

  // Crisp range & LoS pill nudged clear of overlapping unit discs & 12-o'clock counters
  const label = `2D: ${los.horizGap.toFixed(2)}" • 3D: ${los.gap3D.toFixed(
    2
  )}" • ${los.status}`;
  ctx.save();
  ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
  const pillW = ctx.measureText(label).width + 20;
  ctx.restore();
  const placement = computeSightlineMidpointPillPlacement({
    p1: p1Screen,
    p2: p2Screen,
    pillWidth: pillW,
    pillHeight: 22,
    defaultOffsetY: hasActiveUnitDrag ? 22 : -14,
    obstacles: collectDeployedUnitPillObstacles(rc, state),
    extraObstacleRects: extraObstacleRects ?? getFrameRingLabelRects(rc),
    viewportWidth: rc.cssWidth,
    viewportHeight: rc.cssHeight,
  });
  if (placement.needsLeader) {
    drawPillLeaderTick(
      ctx,
      placement.anchorX,
      placement.anchorY,
      placement.x,
      placement.y,
      palette.stroke
    );
  }

  drawPillLabel(
    ctx,
    placement.x,
    placement.y,
    label,
    palette.bg,
    palette.stroke,
    palette.fg
  );
}

/**
 * Renders live Two-Stage Ranged Sightlines (`Move LoS (L)`) from the active legal Move Stop
 * or free-roam Scout Ghost to live, visible, in-range enemy targets with zero clutter:
 * - Solid line for Short Range / `IGNORE LONG RANGE`; dashed line for Long Range (`-1D`)
 * - Crisp emerald within safe legal Move budget, softer amber within `Move+Dash`, dimmed slate beyond
 * - Compact shield / `+3"` elevation modifier pips at the target end
 */
export function drawMoveLoSSightlines(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  sightlines: MoveLoSSightlineResult
): void {
  if (!sightlines || sightlines.targets.length === 0) return;

  const isMoveStage = sightlines.originStage === "move";
  const isDashStage = sightlines.originStage === "dash";
  const baseAlpha = isMoveStage ? 0.94 : isDashStage ? 0.80 : 0.62;
  const casingColor = isMoveStage
    ? "rgba(8, 12, 16, 0.72)"
    : isDashStage
    ? "rgba(22, 14, 4, 0.62)"
    : "rgba(10, 12, 16, 0.48)";

  ctx.save();
  ctx.globalAlpha = baseAlpha;

  for (const t of sightlines.targets) {
    const p1 = rc.worldToScreen(t.fromPoint.x, t.fromPoint.y);
    const p2 = rc.worldToScreen(t.toPoint.x, t.toPoint.y);

    const stroke = isMoveStage
      ? t.isSolidLine
        ? LOS_AND_RING_THEME.moveLoS.moveSolid
        : LOS_AND_RING_THEME.moveLoS.moveLong
      : isDashStage
      ? LOS_AND_RING_THEME.moveLoS.dash
      : LOS_AND_RING_THEME.moveLoS.scout;

    // Dark contrast casing behind ray
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    if (!t.isSolidLine) {
      ctx.setLineDash([6, 4]);
    }
    ctx.lineWidth = t.isSolidLine ? 3.8 : 3.2;
    ctx.strokeStyle = casingColor;
    ctx.stroke();

    // Primary sightline (solid = Short Range / Ignore Long Range; dashed = Long Range -1D)
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineWidth = t.isSolidLine ? 2.0 : 1.7;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.setLineDash([]);

    // Origin & target base-edge dots
    ctx.beginPath();
    ctx.arc(p1.x, p1.y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = stroke;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(p2.x, p2.y, 3.8, 0, Math.PI * 2);
    ctx.fillStyle = stroke;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = "#0b0d10";
    ctx.stroke();
    ctx.restore();

    // Target-end modifier pips (Cover -1D / Inverted +1D / Ignored, and +3" Elevated +1D)
    const showCoverPip = t.hasCover && t.coverEffect !== "none";
    const showElevPip = t.hasElevatedBonus;
    if (showCoverPip || showElevPip) {
      const dx = p1.x - p2.x;
      const dy = p1.y - p2.y;
      const rayLen = Math.hypot(dx, dy);
      const ux = rayLen > 1e-3 ? dx / rayLen : 0;
      const uy = rayLen > 1e-3 ? dy / rayLen : -1;
      const pullBack = Math.min(18, Math.max(10, rayLen * 0.22));
      const anchorX = p2.x + ux * pullBack;
      const anchorY = p2.y + uy * pullBack;

      let offsetY = 0;
      if (showCoverPip) {
        const isInverted = t.coverEffect === "inverted";
        const isIgnored = t.coverEffect === "ignored";
        const pipStroke = isInverted
          ? "#34d399"
          : isIgnored
          ? "#38bdf8"
          : "#fbbf24";
        const pipBg = isInverted
          ? "rgba(6, 36, 28, 0.94)"
          : isIgnored
          ? "rgba(8, 28, 42, 0.94)"
          : "rgba(42, 26, 6, 0.94)";
        const pipFg = isInverted
          ? "#a7f3d0"
          : isIgnored
          ? "#bae6fd"
          : "#fef3c7";
        const tag = isInverted ? "+1D" : isIgnored ? "0D" : "-1D";

        drawMiniShieldPip(ctx, anchorX - 11, anchorY, pipStroke, pipBg);
        ctx.save();
        ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
        const tw = ctx.measureText(tag).width + 7;
        const th = 12;
        roundRectPath(ctx, anchorX - 4, anchorY - th * 0.5, tw, th, 4);
        ctx.fillStyle = pipBg;
        ctx.fill();
        ctx.strokeStyle = pipStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = pipFg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, anchorX - 4 + tw * 0.5, anchorY + 0.5);
        ctx.restore();
        offsetY = -14;
      }

      if (showElevPip) {
        const elevTag = "▲+1D";
        const ex = anchorX;
        const ey = anchorY + offsetY;
        ctx.save();
        ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
        const tw = ctx.measureText(elevTag).width + 8;
        const th = 12;
        roundRectPath(ctx, ex - tw * 0.5, ey - th * 0.5, tw, th, 4);
        ctx.fillStyle = "rgba(8, 30, 44, 0.94)";
        ctx.fill();
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#e0f2fe";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(elevTag, ex, ey + 0.5);
        ctx.restore();
      }
    }
  }

  ctx.restore();
}

export function drawGhostBaseOutline(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  profile: UnitProfile,
  worldPos: Point2D,
  rotDeg: number,
  fillColor: string,
  strokeColor: string,
  showFacingNotch: boolean
): void {
  const sp = rc.worldToScreen(worldPos.x, worldPos.y);
  const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
  const rxPx = Math.max(4, rx * rc.pxPerInch);
  const ryPx = Math.max(4, ry * rc.pxPerInch);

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

/**
 * Shifts a straight movement / retreat / staged-move / scout-move travel spoke `(p0 -> p1)`
 * forward along its unit travel direction `u = (p1 - p0) / dist` by `+baseRadius` so it
 * measures front-rim to front-rim (`‖to - from‖ === ‖p1 - p0‖` even when `dist < R`, with
 * zero backward inversion). Weapon/sightline spokes remain closest-rim to closest-rim.
 */
export function computeFrontRimTravelSpoke(
  p0: Point2D,
  p1: Point2D,
  base: BaseShape,
  rotDeg = 0
): { from: Point2D; to: Point2D; dist: number; offsetInches: number } {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4) {
    return { from: { ...p0 }, to: { ...p1 }, dist: 0, offsetInches: 0 };
  }
  const ux = dx / dist;
  const uy = dy / dist;
  const offsetInches = baseSupportRadiusInWorldDir(rotDeg, base, {
    x: ux,
    y: uy,
  });
  return {
    from: { x: p0.x + ux * offsetInches, y: p0.y + uy * offsetInches },
    to: { x: p1.x + ux * offsetInches, y: p1.y + uy * offsetInches },
    dist,
    offsetInches,
  };
}

/**
 * Shifts a travel polyline's endpoints forward along travel direction by `+baseRadius`
 * (front-rim to front-rim, preserving exact length on 2-point travel spokes).
 */
export function shiftTravelPolylineToFrontRim(
  points: readonly Point2D[],
  base: BaseShape,
  rotDeg = 0
): Point2D[] {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  if (points.length === 2) {
    const spoke = computeFrontRimTravelSpoke(points[0], points[1], base, rotDeg);
    return [spoke.from, spoke.to];
  }
  const out = points.map((p) => ({ ...p }));
  const firstSpoke = computeFrontRimTravelSpoke(
    points[0],
    points[1],
    base,
    rotDeg
  );
  if (firstSpoke.dist > 1e-4) {
    out[0] = firstSpoke.from;
  }
  const lastIdx = points.length - 1;
  const lastSpoke = computeFrontRimTravelSpoke(
    points[lastIdx - 1],
    points[lastIdx],
    base,
    rotDeg
  );
  if (lastSpoke.dist > 1e-4) {
    out[lastIdx] = lastSpoke.to;
  }
  return out;
}

export function drawPolylineWorld(rc: CanvasRenderContext, 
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
    const sp = rc.worldToScreen(pt.x, pt.y);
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

export function drawUnitDragUnderlay(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  v: ActiveUnitDragVisuals
): void {
  // 1. Start-position ghost base outline
  drawGhostBaseOutline(rc, 
    ctx,
    v.profile,
    v.startPos,
    v.startRot,
    "rgba(224, 180, 76, 0.12)",
    "rgba(240, 199, 94, 0.72)",
    false
  );

  const startScreen = rc.worldToScreen(v.startPos.x, v.startPos.y);
  const scoutTargetPos = v.scoutPos ?? v.desiredPos;
  const scoutZ = v.scoutZ ?? v.eval3D.desiredEndZ;
  const withinDashBubble =
    v.combinedMoveDashInches !== null &&
    v.combinedMoveDashInches !== undefined &&
    v.eval3D.effectiveMoveDist <= v.combinedMoveDashInches + 1e-4;
  const scoutStroke = withinDashBubble
    ? "rgba(251, 191, 36, 0.90)"
    : "rgba(148, 163, 184, 0.85)";
  const scoutFill = withinDashBubble
    ? "rgba(251, 191, 36, 0.14)"
    : "rgba(148, 163, 184, 0.12)";
  const overshootLineColor = v.isStagedPreview
    ? withinDashBubble
      ? "#fbbf24"
      : "#94a3b8"
    : "#f07850";

  // 2. Movement polyline(s), Move-Cap marker, and Forward Overshoot / Scout Ghost
  if (v.isActivelyClamped || v.awaitingDashUnlock) {
    // 0..cap valid segment (front-rim to front-rim; skip when awaiting Dash unlock since Move stop is already at startPos)
    if (!v.awaitingDashUnlock) {
      drawPolylineWorld(
        rc,
        ctx,
        shiftTravelPolylineToFrontRim(
          v.eval3D.clampedPath,
          v.profile.base,
          v.currentState.rot
        ),
        "#7ee0a8",
        2.3,
        [7, 5]
      );
    }

    // cap..cursor overshoot / Dash tail segment (front-rim to front-rim)
    const tailPolyline =
      v.eval3D.overshootPath.length >= 2
        ? v.eval3D.overshootPath
        : [v.eval3D.landingPos, scoutTargetPos];
    drawPolylineWorld(
      rc,
      ctx,
      shiftTravelPolylineToFrontRim(
        tailPolyline,
        v.profile.base,
        v.currentState.rot
      ),
      overshootLineColor,
      2.0,
      [5, 4]
    );

    // Translucent Forward Overshoot / Scout / Dash Ghost at scoutTargetPos (preserving live oval rotation)
    drawGhostBaseOutline(
      rc,
      ctx,
      v.profile,
      scoutTargetPos,
      v.currentState.rot,
      v.isStagedPreview ? scoutFill : "rgba(240, 120, 80, 0.13)",
      v.isStagedPreview ? scoutStroke : "rgba(245, 138, 98, 0.85)",
      true
    );

    // Center dot + optional elevation pill on Scout Ghost
    const ghostScreen = rc.worldToScreen(scoutTargetPos.x, scoutTargetPos.y);
    const capScreen = rc.worldToScreen(
      v.eval3D.landingPos.x,
      v.eval3D.landingPos.y
    );
    ctx.save();
    ctx.beginPath();
    ctx.arc(ghostScreen.x, ghostScreen.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = overshootLineColor;
    ctx.fill();

    if (v.isStagedPreview && Math.abs(scoutZ - v.startZ) > 0.05) {
      const { ry } = getBaseRadiiInches(v.profile.base);
      const ryPx = Math.max(8, ry * rc.pxPerInch);
      drawPillLabel(
        ctx,
        ghostScreen.x,
        ghostScreen.y + ryPx + 12,
        `Scout Z ${formatSignedInches(scoutZ)}`,
        "rgba(12, 15, 20, 0.92)",
        overshootLineColor,
        withinDashBubble ? "#fef3c7" : "#e2e8f0"
      );
    }

    if (!v.awaitingDashUnlock) {
      ctx.beginPath();
      ctx.arc(capScreen.x, capScreen.y, 6, 0, Math.PI * 2);
      ctx.strokeStyle = v.eval3D.clampedAtWallBase ? "#fbbf24" : "#7ee0a8";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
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
    drawPolylineWorld(
      rc,
      ctx,
      shiftTravelPolylineToFrontRim(
        pathToDraw,
        v.profile.base,
        v.currentState.rot
      ),
      lineColor,
      2.2,
      [7, 5]
    );

    if (
      v.eval3D.gapTooNarrow &&
      distance2D(v.eval3D.landingPos, v.desiredPos) > 0.05
    ) {
      drawPolylineWorld(rc, 
        ctx,
        [v.eval3D.landingPos, v.desiredPos],
        "#f87171",
        1.9,
        [4, 4]
      );
      drawGhostBaseOutline(rc, 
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

  // 2.2. Solid Legal Move / Dash Stop Ghost Disc (rendered in Staged Ghost Mode since real unit stays at startPos)
  if (
    v.isStagedPreview &&
    !v.awaitingDashUnlock &&
    distance2D(v.startPos, v.eval3D.landingPos) >= 0.01
  ) {
    const landSc = rc.worldToScreen(v.eval3D.landingPos.x, v.eval3D.landingPos.y);
    const { rx, ry, isRound } = getBaseRadiiInches(v.profile.base);
    const rxPx = Math.max(5, rx * rc.pxPerInch);
    const ryPx = Math.max(5, ry * rc.pxPerInch);
    const isSouth = v.profile.side === "south";
    const stopFill = isSouth
      ? "rgba(38, 134, 156, 0.62)"
      : "rgba(176, 46, 62, 0.62)";
    const stopRim = v.isParked ? "#34d399" : "#7ee0a8";

    ctx.save();
    ctx.translate(landSc.x, landSc.y);
    ctx.rotate((v.currentState.rot * Math.PI) / 180);

    // Outer confirm halo when parked and ready for 1-click / Space commit
    if (v.isParked) {
      ctx.beginPath();
      if (isRound) ctx.arc(0, 0, rxPx + 5, 0, Math.PI * 2);
      else ctx.ellipse(0, 0, rxPx + 5, ryPx + 5, 0, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.36)";
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    ctx.beginPath();
    if (isRound) ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    else ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    ctx.fillStyle = stopFill;
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = stopRim;
    ctx.stroke();

    // Forward facing notch
    const notchHalfW = Math.max(3, Math.min(7, rxPx * 0.32));
    const notchTipY = -(ryPx + Math.max(3, ryPx * 0.2));
    const notchBaseY = -(ryPx - Math.max(1.5, ryPx * 0.12));
    ctx.beginPath();
    ctx.moveTo(0, notchTipY);
    ctx.lineTo(notchHalfW, notchBaseY);
    ctx.lineTo(-notchHalfW, notchBaseY);
    ctx.closePath();
    ctx.fillStyle = stopRim;
    ctx.fill();
    ctx.restore();

    // Crisp unit code & optional Z tag on solid legal stop ghost
    ctx.save();
    ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(v.profile.code, landSc.x, landSc.y + 0.5);
    if (Math.abs(v.eval3D.landingZ - v.startZ) > 0.05) {
      drawPillLabel(
        ctx,
        landSc.x,
        landSc.y + ryPx + 12,
        `Z ${formatSignedInches(v.eval3D.landingZ)}`,
        "rgba(9, 28, 22, 0.94)",
        stopRim,
        "#d1fae5"
      );
    }
    ctx.restore();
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
      const sTakeoff = rc.worldToScreen(
        jump.takeoffEdgePoint.x,
        jump.takeoffEdgePoint.y
      );
      const sLanding = rc.worldToScreen(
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
      const sp = rc.worldToScreen(wp.x, wp.y);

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

export function drawActiveDragTacticalCues(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  v: ActiveUnitDragVisuals
): void {
  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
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
    const pAScreen = rc.worldToScreen(gapInfo.pointA.x, gapInfo.pointA.y);
    const pBScreen = rc.worldToScreen(gapInfo.pointB.x, gapInfo.pointB.y);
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
      const eProfile = rc.store.findUnitProfile(enemyId);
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
        const pAScreen = rc.worldToScreen(
          gapInfo.pointA.x,
          gapInfo.pointA.y
        );
        const pBScreen = rc.worldToScreen(
          gapInfo.pointB.x,
          gapInfo.pointB.y
        );
        const eCenterScreen = rc.worldToScreen(eState.x, eState.y);
        const { ry } = getBaseRadiiInches(eProfile.base);
        const eRyPx = Math.max(8, ry * rc.pxPerInch);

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

  // 3. Rules-Agnostic Scenario Drag Cues (e.g. pit-rim contact amber highlight & ghost badge)
  const dragCue = rc.callbacks.getActiveDragScenarioCues?.({
    unitId: v.profile.id,
    pose: {
      x: v.eval3D.landingPos.x,
      y: v.eval3D.landingPos.y,
      z: v.eval3D.landingZ,
      rot: v.currentState.rot,
    },
    mode: v.dragModeAtStart,
  });
  if (dragCue) {
    const toneStyle =
      SCENARIO_TONE_STYLES[dragCue.highlightTone ?? dragCue.ghostBadge?.tone ?? "amber"];
    if (dragCue.highlightTerrainIds && dragCue.highlightTerrainIds.length > 0) {
      const idSet = new Set(dragCue.highlightTerrainIds);
      ctx.save();
      for (const piece of state.terrain) {
        if (!idSet.has(piece.id) || piece.points.length < 3) continue;
        ctx.beginPath();
        for (let i = 0; i < piece.points.length; i++) {
          const pt = rc.worldToScreen(piece.points[i].x, piece.points[i].y);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.strokeStyle = toneStyle.stroke;
        ctx.lineWidth = 4.5;
        ctx.globalAlpha = 0.28;
        ctx.stroke();
        ctx.globalAlpha = 0.95;
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 2.3;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
    if (dragCue.ghostBadge) {
      const gScreen = rc.worldToScreen(
        v.eval3D.landingPos.x,
        v.eval3D.landingPos.y
      );
      const { ry } = getBaseRadiiInches(v.profile.base);
      const ryPx = Math.max(8, ry * rc.pxPerInch);
      const badgeStyle = SCENARIO_TONE_STYLES[dragCue.ghostBadge.tone];
      drawPillLabel(
        ctx,
        gScreen.x,
        gScreen.y + ryPx + 18,
        dragCue.ghostBadge.text,
        badgeStyle.fill,
        badgeStyle.stroke,
        badgeStyle.fg
      );
    }
  }
}

/**
 * Sums strictly paid upward Open Climbs (`ΔZ > 0` with `verticalCost > 0`, such as ascending
 * `open_trench`, `open_ladder`, or ascending `open_slope` vertical gain) for `[⇈ OPEN CLIMB +X.X"]`.
 * Free `< 3.0"` downward trench drops (`0" -> -2.0"`) are never added to the climb total.
 */
export function computeOpenClimbBadgeInches(
  openClimbEvents: readonly ClimbEvent[]
): number {
  let total = 0;
  for (const ev of openClimbEvents) {
    if (ev.direction === "down") continue;
    if (!(ev.upperZ > ev.lowerZ + 1e-5)) continue;
    if (ev.verticalCost !== undefined && ev.verticalCost <= 1e-5) continue;
    if (ev.climbHeight > 1e-5) {
      total += ev.climbHeight;
    }
  }
  return roundCoord(total);
}

export function drawUnitDragDistanceBadge(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  v: ActiveUnitDragVisuals
): void {
  const anchorScreen = rc.worldToScreen(v.desiredPos.x, v.desiredPos.y);
  const { ry } = getBaseRadiiInches(v.profile.base);
  const ryPx = Math.max(8, ry * rc.pxPerInch);
  const ruleset = rc.store.getRuleset();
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
  } else if (v.awaitingDashUnlock) {
    const dashBudgetText =
      v.combinedMoveDashInches && v.combinedMoveDashInches > 0
        ? ` / Dash ${v.combinedMoveDashInches.toFixed(1)}"`
        : "";
    distText = `Dash Tail ${ev.effectiveMoveDist.toFixed(2)}"${dashBudgetText} • Roll Dash (Risky)`;
    border = "#fbbf24";
    fg = "#fef3c7";
  } else if (v.isActivelyClamped) {
    if (ev.clampedAtWallBase && ev.shortClimbHeight !== null) {
      distText = `${ev.clampedEffectiveDist.toFixed(
        2
      )}" (Wall Base — Short of +${ev.shortClimbHeight}" Climb) • Ghost ${ev.effectiveMoveDist.toFixed(
        2
      )}"`;
      border = "#fbbf24";
      fg = "#fef3c7";
    } else if (v.isStagedPreview) {
      const confirmHint = v.isParked ? " • ✓ Click / Space" : "";
      distText = `${v.modeLabel} Stop ${ev.clampedEffectiveDist.toFixed(
        2
      )}" • Scout ${ev.effectiveMoveDist.toFixed(2)}" (+${ev.overshoot.toFixed(
        2
      )}")${flySuffix}${confirmHint}`;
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
    const confirmHint = v.isParked ? " • ✓ Click / Space" : "";
    distText = `${ev.effectiveMoveDist.toFixed(2)}" / ${v.modeLabel} ${capText}"${flySuffix}${confirmHint}`;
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

  const state = rc.store.getState();
  const isChargingDrag =
    v.dragModeAtStart === "charge" ||
    (state.activeActivation?.unitId === v.profile.id &&
      state.activeActivation.movementSlot === "charge");

  const isLandingWithinMeleeOfChargeTarget = (
    landingCenter: Point2D,
    landingZ: number
  ): boolean => {
    if (!isChargingDrag) return false;
    const candidateTargets = rc.store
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

  if (!v.profile.fly && rc.store.getAutoSnapZ()) {
    if (!ev.clampedAtWallBase && ev.climbEvents.length > 0) {
      const sheerTotal = ev.climbEvents.reduce((s, c) => s + c.climbHeight, 0);
      callouts.push(`[CLIMB +${sheerTotal.toFixed(1)}" • RISKY]`);
    } else if (!ev.clampedAtWallBase && ev.openClimbEvents.length > 0) {
      const openTotal = computeOpenClimbBadgeInches(ev.openClimbEvents);
      if (openTotal > 1e-4) {
        callouts.push(`[⇈ OPEN CLIMB +${openTotal.toFixed(1)}"]`);
      }
    }

    if (ev.gapJumpEvents.length > 0) {
      const lastJump = ev.gapJumpEvents[ev.gapJumpEvents.length - 1];
      callouts.push(
        `[⚠ GAP JUMP ${lastJump.gapWidthInches.toFixed(1)}" • RISKY]`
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
    const others = rc.store.getActiveUnitFootprints(v.profile.id);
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
    rc.cssWidth * 0.48,
    ctx.measureText(label).width * 0.5 + 14
  );
  ctx.restore();

  const clampedX = Math.max(
    halfW,
    Math.min(rc.cssWidth - halfW, anchorScreen.x)
  );
  const clampedY = Math.max(
    20,
    Math.min(rc.cssHeight - 20, anchorScreen.y - ryPx - 22)
  );

  drawPillLabel(
    ctx,
    clampedX,
    clampedY,
    label,
    "rgba(12, 15, 19, 0.95)",
    border,
    fg
  );
}

export function drawPolygonVertexHandles(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  points: Point2D[],
  entityKind: "terrain" | "dz",
  entityId: string
): void {
  ctx.save();
  for (let i = 0; i < points.length; i++) {
    const sp = rc.worldToScreen(points[i].x, points[i].y);
    const isHovered =
      rc.hoveredVertex?.entityKind === entityKind &&
      rc.hoveredVertex.entityId === entityId &&
      rc.hoveredVertex.vertexIndex === i;

    ctx.beginPath();
    ctx.arc(
      sp.x,
      sp.y,
      isHovered ? VERTEX_HANDLE_RADIUS_PX + 1.5 : VERTEX_HANDLE_RADIUS_PX,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = isHovered ? "#fff1b8" : SIDE_TOKEN_THEME.selectedBrass;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#111317";
    ctx.stroke();
  }
  ctx.restore();
}

function drawDimAffectedUnitSpokes(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  originWorld: Point2D,
  targets: readonly CombatAffectedSpokeTarget[]
): void {
  if (targets.length === 0) return;
  const origSc = rc.worldToScreen(originWorld.x, originWorld.y);

  ctx.save();
  ctx.lineCap = "round";

  for (const t of targets) {
    const tSc = rc.worldToScreen(t.centerWorld.x, t.centerWorld.y);
    const rimPx = Math.max(8, t.baseRadiusInches * rc.pxPerInch) + 5;
    const dx = tSc.x - origSc.x;
    const dy = tSc.y - origSc.y;
    const distPx = Math.hypot(dx, dy);

    const spokeStroke =
      t.tone === "enemy"
        ? "rgba(248, 113, 113, 0.42)"
        : t.tone === "melee_chain"
        ? "rgba(251, 146, 60, 0.50)"
        : "rgba(251, 191, 36, 0.48)";
    const bracketStroke =
      t.tone === "enemy"
        ? "rgba(248, 113, 113, 0.62)"
        : t.tone === "melee_chain"
        ? "rgba(251, 146, 60, 0.72)"
        : "rgba(251, 191, 36, 0.68)";

    // Dim dashed spoke from blast center / attacker base to affected unit's outer rim
    if (distPx > rimPx + 3) {
      const ux = dx / distPx;
      const uy = dy / distPx;
      const endX = tSc.x - ux * rimPx;
      const endY = tSc.y - uy * rimPx;
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = spokeStroke;
      ctx.moveTo(origSc.x, origSc.y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Soft 4-corner rim bracket around affected unit's base (zero text clutter)
    ctx.beginPath();
    const arcSpan = Math.PI * 0.22;
    for (let q = 0; q < 4; q++) {
      const centerAng = q * (Math.PI * 0.5) + Math.PI * 0.25;
      ctx.moveTo(
        tSc.x + Math.cos(centerAng - arcSpan * 0.5) * rimPx,
        tSc.y + Math.sin(centerAng - arcSpan * 0.5) * rimPx
      );
      ctx.arc(
        tSc.x,
        tSc.y,
        rimPx,
        centerAng - arcSpan * 0.5,
        centerAng + arcSpan * 0.5
      );
    }
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = bracketStroke;
    ctx.stroke();
  }

  ctx.restore();
}

export function drawCombatTargetingOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  extraObstacleRects?: readonly ScreenRect[]
): void {
  if (!rc.callbacks.getCombatTargetingOverlay) return;
  const hoveredUnitId =
    rc.hovered?.kind === "unit" ? rc.hovered.id : null;
  const spec = rc.callbacks.getCombatTargetingOverlay(
    hoveredUnitId,
    rc.lastCursorWorld
  );
  if (!spec) return;

  const state = rc.store.getState();
  const atkProfile = rc.store.findUnitProfile(spec.attackerId);
  const atkState = state.units[spec.attackerId];

  // 0. Interactive SCATTER d" ring overlay (legal vs. blocked arcs + live BLAST ghost + P_0 -> P_s sightline)
  if (spec.scatterOverlay) {
    const sc = spec.scatterOverlay;
    const origSc = rc.worldToScreen(sc.originWorld.x, sc.originWorld.y);
    const ringPx = Math.max(8, sc.scatterDistanceInches * rc.pxPerInch);

    // Subtle fill inside scatter ring + origin crosshair
    ctx.save();
    ctx.beginPath();
    ctx.arc(origSc.x, origSc.y, ringPx, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    ctx.fill();

    // Draw each compass arc segment (0° = North/-screenY = -PI/2, 90° = East/+screenX = 0, clockwise)
    for (const seg of sc.arcs) {
      const a0 = ((seg.startDeg - 90) * Math.PI) / 180;
      const a1 = ((seg.endDeg - 90) * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(origSc.x, origSc.y, ringPx, a0, a1, false);
      if (seg.legal) {
        ctx.setLineDash([]);
        ctx.lineWidth = 3.2;
        ctx.strokeStyle = "rgba(52, 211, 153, 0.92)";
      } else {
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 2.0;
        ctx.strokeStyle = "rgba(248, 113, 113, 0.65)";
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Origin P_0 anchor dot
    ctx.beginPath();
    ctx.arc(origSc.x, origSc.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#f0c75e";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#0f172a";
    ctx.stroke();

    // Live cursor-projected point P_s, sightline P_0 -> P_s, and BLAST ghost
    if (sc.previewPoint) {
      const prevSc = rc.worldToScreen(sc.previewPoint.x, sc.previewPoint.y);
      ctx.beginPath();
      ctx.moveTo(origSc.x, origSc.y);
      ctx.lineTo(prevSc.x, prevSc.y);
      ctx.lineWidth = 2.4;
      if (!sc.previewLegal) ctx.setLineDash([6, 4]);
      ctx.strokeStyle = sc.previewLegal ? "#34d399" : "#f87171";
      ctx.stroke();
      ctx.setLineDash([]);

      if (sc.previewLegal && sc.blastRadiusInches > 0) {
        const blastPx = Math.max(8, sc.blastRadiusInches * rc.pxPerInch);
        ctx.beginPath();
        ctx.arc(prevSc.x, prevSc.y, blastPx, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(239, 68, 68, 0.16)";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = "rgba(248, 113, 113, 0.92)";
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Highlighted units hit by the live scatter blast ghost
      const drawScatterHitRing = (
        uid: string,
        strokeCol: string,
        fillCol: string,
        tag?: string
      ): void => {
        const up = rc.store.findUnitProfile(uid);
        const us = state.units[uid];
        if (!up || !us) return;
        const { rx, ry } = getBaseRadiiInches(up.base);
        const usp = rc.worldToScreen(us.x, us.y);
        ctx.save();
        ctx.translate(usp.x, usp.y);
        ctx.rotate((us.rot * Math.PI) / 180);
        ctx.beginPath();
        ctx.ellipse(
          0,
          0,
          rx * rc.pxPerInch + 6,
          ry * rc.pxPerInch + 6,
          0,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = fillCol;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = strokeCol;
        ctx.stroke();
        ctx.restore();
        if (tag) {
          drawPillLabel(
            ctx,
            usp.x,
            Math.max(20, usp.y - ry * rc.pxPerInch - 20),
            tag,
            "rgba(24, 15, 10, 0.94)",
            strokeCol,
            "#fde68a"
          );
        }
      };

      if (sc.previewLegal) {
        const scatterSpokes: CombatAffectedSpokeTarget[] = [];
        const pushScatterSpoke = (
          uid: string,
          tone: "enemy" | "friendly" | "melee_chain"
        ): void => {
          const up = rc.store.findUnitProfile(uid);
          const us = state.units[uid];
          if (!up || !us) return;
          const radii = getBaseRadiiInches(up.base);
          scatterSpokes.push({
            unitId: uid,
            centerWorld: { x: us.x, y: us.y },
            baseRadiusInches: Math.max(0.4, (radii.rx + radii.ry) * 0.5),
            tone,
          });
        };
        for (const eid of sc.previewEnemyUnitIds) {
          pushScatterSpoke(eid, "enemy");
          drawScatterHitRing(eid, "#ef4444", "rgba(239, 68, 68, 0.22)");
        }
        for (const fid of sc.previewFriendlyUnitIds) {
          pushScatterSpoke(fid, "friendly");
          drawScatterHitRing(
            fid,
            "#f59e0b",
            "rgba(245, 158, 11, 0.24)",
            "⚠ FRIENDLY BLAST"
          );
        }
        for (const cid of sc.previewMeleeChainUnitIds) {
          pushScatterSpoke(cid, "melee_chain");
          drawScatterHitRing(
            cid,
            "#fb923c",
            "rgba(251, 146, 60, 0.28)",
            '⚠ 1" MELEE SPLASH'
          );
        }
        drawDimAffectedUnitSpokes(rc, ctx, sc.previewPoint, scatterSpokes);
      }

      // Landed point reticle
      ctx.beginPath();
      ctx.arc(prevSc.x, prevSc.y, 7, 0, Math.PI * 2);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = sc.previewLegal ? "#34d399" : "#f87171";
      ctx.stroke();

      const totalHits =
        sc.previewEnemyUnitIds.length +
        sc.previewFriendlyUnitIds.length +
        sc.previewMeleeChainUnitIds.length;
      const badgeText = sc.previewLegal
        ? `SCATTER ${sc.scatterDistanceInches}" (${Math.round(
            sc.previewAngleDeg ?? 0
          )}°) • ${totalHits} HIT${totalHits === 1 ? "" : "S"}`
        : `⛔ ${sc.previewReason ?? "BLOCKED"}`;
      drawPillLabel(
        ctx,
        prevSc.x,
        Math.max(22, prevSc.y - 20),
        badgeText,
        "rgba(15, 20, 28, 0.94)",
        sc.previewLegal ? "#34d399" : "#f87171",
        sc.previewLegal ? "#d1fae5" : "#fecaca"
      );
    } else if (!sc.hasAnyLegalAngle) {
      drawPillLabel(
        ctx,
        origSc.x,
        Math.max(22, origSc.y - ringPx - 14),
        `SCATTER ${sc.scatterDistanceInches}" — 0 LEGAL LOS POINTS (MISS)`,
        "rgba(28, 16, 16, 0.94)",
        "#f87171",
        "#fecaca"
      );
    }

    ctx.restore();
    return;
  }

  // 0.5. Standard Drag/Click Full-Base Ghost Token for Interrupt Evade / Forced Move / Redeploy (`M8B.6`)
  if (spec.moveGhostPreview) {
    const mg = spec.moveGhostPreview;
    const movedProf = rc.store.findUnitProfile(mg.unitId);
    const movedState = state.units[mg.unitId];
    const ruleset = rc.store.getRuleset();

    // 0.5a. Moved unit's own legal allowance ring (+baseRadius when includeBaseRadius is true)
    if (mg.allowanceRing && mg.allowanceRing.radiusInches > 0) {
      const ar = mg.allowanceRing;
      const ringCenterSc = rc.worldToScreen(ar.centerWorld.x, ar.centerWorld.y);
      const baseRadii =
        ar.includeBaseRadius && movedProf
          ? getBaseRadiiInches(movedProf.base)
          : { rx: 0, ry: 0, isRound: true };
      const ringRxPx = (ar.radiusInches + baseRadii.rx) * rc.pxPerInch;
      const ringRyPx = (ar.radiusInches + baseRadii.ry) * rc.pxPerInch;
      const ringColor =
        ar.tone === "forced"
          ? {
              fill: "rgba(251, 146, 60, 0.10)",
              stroke: "rgba(251, 146, 60, 0.85)",
              fg: "#fed7aa",
            }
          : ar.tone === "blink"
          ? {
              fill: "rgba(192, 132, 252, 0.11)",
              stroke: "rgba(192, 132, 252, 0.88)",
              fg: "#f3e8ff",
            }
          : {
              fill: LOS_AND_RING_THEME.rings.move.fill,
              stroke: LOS_AND_RING_THEME.rings.move.stroke,
              fg: LOS_AND_RING_THEME.rings.move.fg,
            };

      ctx.save();
      ctx.translate(ringCenterSc.x, ringCenterSc.y);
      if (!baseRadii.isRound && movedState) {
        ctx.rotate((movedState.rot * Math.PI) / 180);
      }
      ctx.beginPath();
      if (baseRadii.isRound) {
        ctx.arc(0, 0, ringRxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, ringRxPx, ringRyPx, 0, 0, Math.PI * 2);
      }
      ctx.fillStyle = ringColor.fill;
      ctx.fill();
      ctx.lineWidth = 1.9;
      ctx.setLineDash(ar.tone === "move" ? [] : [6, 4]);
      ctx.strokeStyle = ringColor.stroke;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      if (ar.label) {
        const tagX = Math.max(44, Math.min(rc.cssWidth - 44, ringCenterSc.x));
        const tagY = Math.max(18, Math.min(rc.cssHeight - 18, ringCenterSc.y - ringRyPx));
        drawPillLabel(
          ctx,
          tagX,
          tagY,
          ar.label,
          "rgba(11, 14, 18, 0.90)",
          ringColor.stroke,
          ringColor.fg
        );
      }
    }

    // 0.5b. Optional 1" enemy engagement exclusion rings around opposing battlefield units
    if (mg.showEnemyExclusionRings && movedProf) {
      const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
      const oppSide = movedProf.side === "south" ? "north" : "south";
      const oppProfiles = state.rosters[oppSide].profiles;
      ctx.save();
      for (const ep of oppProfiles) {
        const eu = state.units[ep.id];
        if (!isUnitOnBattlefield(eu, ruleset.statusFlags)) continue;
        const esp = rc.worldToScreen(eu.x, eu.y);
        const { rx, ry, isRound } = getBaseRadiiInches(ep.base);
        const exRx = (rx + meleeRange) * rc.pxPerInch;
        const exRy = (ry + meleeRange) * rc.pxPerInch;
        ctx.save();
        ctx.translate(esp.x, esp.y);
        if (!isRound) ctx.rotate((eu.rot * Math.PI) / 180);
        ctx.beginPath();
        if (isRound) ctx.arc(0, 0, exRx, 0, Math.PI * 2);
        else ctx.ellipse(0, 0, exRx, exRy, 0, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(239, 68, 68, 0.08)";
        ctx.fill();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = "rgba(248, 113, 113, 0.62)";
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }

    // 0.5c. Travel spoke from origin to full-base ghost token
    const pFrom = rc.worldToScreen(spec.fromWorld.x, spec.fromWorld.y);
    const pTo = rc.worldToScreen(spec.toWorld.x, spec.toWorld.y);
    const badges = mg.statusBadges ?? spec.badges;
    const hasBad = !spec.legal || badges.some((b) => b.tone === "bad");
    const hasWarn = !hasBad && badges.some((b) => b.tone === "warn");
    const spokeColor = hasBad
      ? "#f87171"
      : hasWarn
      ? "#fbbf24"
      : mg.isStaged
      ? "#34d399"
      : "#38bdf8";

    if (Math.hypot(pTo.x - pFrom.x, pTo.y - pFrom.y) > 3) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pFrom.x, pFrom.y);
      ctx.lineTo(pTo.x, pTo.y);
      ctx.lineWidth = mg.isStaged ? 2.6 : 2.1;
      ctx.setLineDash(hasBad ? [6, 4] : mg.isStaged ? [] : [7, 4]);
      ctx.strokeStyle = spokeColor;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 0.5d. Full-scale ghost base token (`movedProf.base`, side palette, facing chevron, `[CODE]`, elevation `z`)
    const { rx, ry, isRound } = movedProf
      ? getBaseRadiiInches(movedProf.base)
      : { rx: 0.63, ry: 0.63, isRound: true };
    const rxPx = Math.max(8, rx * rc.pxPerInch);
    const ryPx = Math.max(8, ry * rc.pxPerInch);
    const ghostRot = mg.destRot ?? movedState?.rot ?? 0;
    const sideTheme =
      movedProf?.side === "north" ? SIDE_TOKEN_THEME.north : SIDE_TOKEN_THEME.south;

    ctx.save();
    ctx.translate(pTo.x, pTo.y);
    ctx.save();
    ctx.rotate((ghostRot * Math.PI) / 180);
    ctx.globalAlpha = mg.isStaged ? 0.72 : 0.52;
    ctx.beginPath();
    if (isRound) ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    else ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    ctx.fillStyle = sideTheme.baseGradOuter;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = mg.isStaged ? 2.6 : 2.0;
    ctx.setLineDash(mg.isStaged ? [] : [5, 3]);
    ctx.strokeStyle = spokeColor;
    ctx.stroke();
    ctx.setLineDash([]);

    // Facing chevron notch
    ctx.beginPath();
    ctx.moveTo(0, -ryPx - 1);
    ctx.lineTo(-4.5, -ryPx + 5);
    ctx.lineTo(4.5, -ryPx + 5);
    ctx.closePath();
    ctx.fillStyle = spokeColor;
    ctx.fill();
    ctx.restore();

    if (movedProf) {
      ctx.font = `800 ${Math.max(8.5, Math.min(12, rxPx * 0.62))}px 'Segoe UI', system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(movedProf.code, 0, 0.5);
    }

    if (Math.abs(mg.destZ) > 0.04) {
      const zText = `z${formatSignedInches(mg.destZ)}`;
      ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
      const zw = ctx.measureText(zText).width + 8;
      const zx = rxPx + zw / 2 + 4;
      const zy = ryPx * 0.45;
      ctx.fillStyle = "rgba(12, 15, 19, 0.92)";
      ctx.strokeStyle = mg.destZ > 0 ? "#d4a843" : "#a8825a";
      ctx.lineWidth = 1;
      roundRectPath(ctx, zx - zw / 2, zy - 7, zw, 14, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = mg.destZ > 0 ? "#f0c75e" : "#e2c39e";
      ctx.fillText(zText, zx, zy + 0.5);
    }
    ctx.restore();

    // 0.5e. Inline status pill directly above the ghost token
    if (badges.length > 0) {
      const joined = badges.map((b) => b.text).join(" • ");
      const pillBorder = hasBad ? "#f87171" : hasWarn ? "#fbbf24" : "#34d399";
      const pillFg = hasBad ? "#fecaca" : hasWarn ? "#fef3c7" : "#d1fae5";
      ctx.save();
      ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
      const halfW = Math.min(rc.cssWidth * 0.48, ctx.measureText(joined).width * 0.5 + 14);
      ctx.restore();
      const clampedX = Math.max(halfW, Math.min(rc.cssWidth - halfW, pTo.x));
      const clampedY = Math.max(20, Math.min(rc.cssHeight - 20, pTo.y - ryPx - 20));
      drawPillLabel(
        ctx,
        clampedX,
        clampedY,
        joined,
        "rgba(12, 15, 20, 0.95)",
        pillBorder,
        pillFg
      );
    }
    return;
  }

  // 1. Optional faint weapon max-range contour around attacker
  if (
    atkProfile &&
    atkState &&
    typeof spec.maxRangeInches === "number" &&
    spec.maxRangeInches > 0
  ) {
    const { rx, ry } = getBaseRadiiInches(atkProfile.base);
    const centerSc = rc.worldToScreen(atkState.x, atkState.y);
    ctx.save();
    ctx.translate(centerSc.x, centerSc.y);
    ctx.rotate((atkState.rot * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(
      0,
      0,
      (rx + spec.maxRangeInches) * rc.pxPerInch,
      (ry + spec.maxRangeInches) * rc.pxPerInch,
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
    const centerSc = rc.worldToScreen(bc.center.x, bc.center.y);
    const radPx = bc.radiusInches * rc.pxPerInch;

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
      const up = rc.store.findUnitProfile(uid);
      const us = state.units[uid];
      if (!up || !us) return;
      const { rx, ry } = getBaseRadiiInches(up.base);
      const sc = rc.worldToScreen(us.x, us.y);
      ctx.save();
      ctx.translate(sc.x, sc.y);
      ctx.rotate((us.rot * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(
        0,
        0,
        rx * rc.pxPerInch + 6,
        ry * rc.pxPerInch + 6,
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
        const hasUnitMarkers = rc.store
          .getRuleset()
          .markerTypes.some((def) => (us.markers[def.id] ?? 0) > 0);
        const topLift = hasUnitMarkers ? 32 : 16;
        const tagY = Math.max(20, sc.y - ry * rc.pxPerInch - topLift);
        drawPillLabel(
          ctx,
          sc.x,
          tagY,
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

  // 2.5. Subtle dim dashed spoke lines & rim brackets to every affected area/multi-target unit
  if (spec.affectedSpokes && spec.affectedSpokes.targets.length > 0) {
    drawDimAffectedUnitSpokes(
      rc,
      ctx,
      spec.affectedSpokes.originWorld,
      spec.affectedSpokes.targets
    );
  }

  // 3. Sightline ray from attacker perimeter to hovered/locked target
  const p1 = rc.worldToScreen(spec.fromWorld.x, spec.fromWorld.y);
  const p2 = rc.worldToScreen(spec.toWorld.x, spec.toWorld.y);

  const strokeByTone: Record<CombatCanvasOverlaySpec["lineTone"], string> = {
    clear: LOS_AND_RING_THEME.los.clear.stroke,
    cover: LOS_AND_RING_THEME.los.partial.stroke,
    blocked: LOS_AND_RING_THEME.los.blocked.stroke,
    melee: LOS_AND_RING_THEME.los.melee.stroke,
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

  // 4. Midpoint range / LoS / Cover / Elevation pill strip (nudged clear of engaged unit bases & 12-o'clock counters)
  if (spec.badges.length > 0) {
    const joined = spec.badges.map((b) => b.text).join(" • ");
    const hasBad = spec.badges.some((b) => b.tone === "bad");
    const hasWarn = spec.badges.some((b) => b.tone === "warn");
    const pillBorder = hasBad ? "#f87171" : hasWarn ? "#fbbf24" : "#34d399";
    const pillFg = hasBad ? "#fecaca" : hasWarn ? "#fef3c7" : "#d1fae5";

    ctx.save();
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const pillW = ctx.measureText(joined).width + 20;
    ctx.restore();

    const placement = computeSightlineMidpointPillPlacement({
      p1,
      p2,
      pillWidth: pillW,
      pillHeight: 22,
      defaultOffsetY: -14,
      obstacles: collectDeployedUnitPillObstacles(rc, state),
      extraObstacleRects: extraObstacleRects ?? getFrameRingLabelRects(rc),
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
    });

    if (placement.needsLeader) {
      drawPillLeaderTick(
        ctx,
        placement.anchorX,
        placement.anchorY,
        placement.x,
        placement.y,
        pillBorder
      );
    }

    drawPillLabel(
      ctx,
      placement.x,
      placement.y,
      joined,
      "rgba(12, 15, 20, 0.94)",
      pillBorder,
      pillFg
    );
  }
}

/**
 * Renders a non-cluttered tactical canvas preview for the memoized pending Sparring Bot action:
 * - Pulse/ring on the acting Bot unit (or deploying ghost disc at target `{ x, y, z }`)
 * - Dashed preview path + ghost destination base disc for Move / Dash / Charge / Retreat / push
 * - Target sightline, reticle ring, and optional BLAST radius preview circle for attacks/spells
 */
export function drawBotPreviewOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  preview: BotActionPreviewOverlaySpec,
  occupiedRects?: readonly ScreenRect[]
): void {
  const state = rc.store.getState();
  const sideStroke = preview.side === "south" ? "#38bdf8" : "#fb7185";
  const sideFill =
    preview.side === "south"
      ? "rgba(56, 189, 248, 0.24)"
      : "rgba(251, 113, 133, 0.24)";
  const accentGold = "#fbbf24";

  ctx.save();

  // Helper to resolve live visual pose (interpolated slide/arc/lift/recoil) for smooth 🤖 pill & halo tracking
  const resolveBotOverlayUnitScreen = (
    unitId: string,
    u: { x: number; y: number; z: number }
  ): { world: Point2D; screen: Point2D } => {
    const vPose = rc.getVisualUnitPose
      ? rc.getVisualUnitPose(unitId, { x: u.x, y: u.y, z: u.z })
      : {
          x: u.x,
          y: u.y,
          z: u.z,
          liftPx: 0,
          offsetPxX: 0,
          offsetPxY: 0,
          alpha: 1,
        };
    const baseSc = rc.worldToScreen(vPose.x, vPose.y);
    return {
      world: { x: vPose.x, y: vPose.y },
      screen: {
        x: baseSc.x + vPose.offsetPxX,
        y: baseSc.y + vPose.offsetPxY - vPose.liftPx,
      },
    };
  };

  // 1. Highlighted target unit rings (charge targets, reaction targets, etc.)
  if (preview.highlightUnitIds && preview.highlightUnitIds.length > 0) {
    for (const uid of preview.highlightUnitIds) {
      if (uid === preview.actorUnitId) continue;
      const prof = rc.store.findUnitProfile(uid);
      const u = state.units[uid];
      if (!prof || !u) continue;
      const sp = resolveBotOverlayUnitScreen(uid, u).screen;
      const { rx, ry, isRound } = getBaseRadiiInches(prof.base);
      const rxPx = Math.max(5, rx * rc.pxPerInch) + 6;
      const ryPx = Math.max(5, ry * rc.pxPerInch) + 6;

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((u.rot * Math.PI) / 180);
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      if (isRound) ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
      else ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      ctx.strokeStyle = "#f97316";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Acting Bot unit halo ring (tracks getVisualUnitPose smoothly during slides/flights)
  let pillAnchorWorld: Point2D | null = null;
  let pillAnchorScreenOverride: Point2D | null = null;
  if (preview.actorUnitId) {
    const actorProf = rc.store.findUnitProfile(preview.actorUnitId);
    const actorUnit = state.units[preview.actorUnitId];
    if (actorProf && actorUnit) {
      const resolved = resolveBotOverlayUnitScreen(preview.actorUnitId, actorUnit);
      pillAnchorWorld = resolved.world;
      pillAnchorScreenOverride = resolved.screen;
      const sp = resolved.screen;
      const { rx, ry, isRound } = getBaseRadiiInches(actorProf.base);
      const rxPx = Math.max(5, rx * rc.pxPerInch) + 8;
      const ryPx = Math.max(5, ry * rc.pxPerInch) + 8;

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((actorUnit.rot * Math.PI) / 180);
      ctx.beginPath();
      if (isRound) ctx.arc(0, 0, rxPx + 3, 0, Math.PI * 2);
      else ctx.ellipse(0, 0, rxPx + 3, ryPx + 3, 0, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.32)";
      ctx.lineWidth = 4.5;
      ctx.stroke();

      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (isRound) ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
      else ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      ctx.strokeStyle = accentGold;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Dashed preview movement / charge / retreat path (front-rim to front-rim when actor base is known)
  if (preview.pathPoints && preview.pathPoints.length >= 2) {
    const actorProfForPath = preview.actorUnitId
      ? rc.store.findUnitProfile(preview.actorUnitId)
      : undefined;
    const actorUnitForPath = preview.actorUnitId
      ? state.units[preview.actorUnitId]
      : undefined;
    const pts = actorProfForPath
      ? shiftTravelPolylineToFrontRim(
          preview.pathPoints,
          actorProfForPath.base,
          actorUnitForPath?.rot ?? 0
        )
      : preview.pathPoints;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Dark contrast casing
    ctx.beginPath();
    pts.forEach((pt, idx) => {
      const sp = rc.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.strokeStyle = "rgba(10, 12, 16, 0.78)";
    ctx.lineWidth = 5;
    ctx.stroke();

    // Dashed bright path
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    pts.forEach((pt, idx) => {
      const sp = rc.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.strokeStyle = accentGold;
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.setLineDash([]);

    // Directional chevron tip near destination
    const pPrev = rc.worldToScreen(
      pts[pts.length - 2].x,
      pts[pts.length - 2].y
    );
    const pEnd = rc.worldToScreen(
      pts[pts.length - 1].x,
      pts[pts.length - 1].y
    );
    const dx = pEnd.x - pPrev.x;
    const dy = pEnd.y - pPrev.y;
    const len = Math.hypot(dx, dy);
    if (len >= 8) {
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = ux;
      const tipX = pEnd.x - ux * 4;
      const tipY = pEnd.y - uy * 4;
      ctx.beginPath();
      ctx.moveTo(tipX - ux * 9 + nx * 5.5, tipY - uy * 9 + ny * 5.5);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX - ux * 9 - nx * 5.5, tipY - uy * 9 - ny * 5.5);
      ctx.strokeStyle = accentGold;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Ghost destination / deployment base disc
  if (preview.ghostPose) {
    const g = preview.ghostPose;
    const gProf = rc.store.findUnitProfile(g.unitId);
    if (gProf) {
      pillAnchorWorld = { x: g.x, y: g.y };
      drawGhostBaseOutline(
        rc,
        ctx,
        gProf,
        { x: g.x, y: g.y },
        g.rot,
        sideFill,
        accentGold,
        true
      );
      const sp = rc.worldToScreen(g.x, g.y);
      ctx.save();
      ctx.fillStyle = "#fef3c7";
      ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (g.isDeploy) {
        ctx.fillText(gProf.code, sp.x, sp.y + 0.5);
      }
      if (Math.abs(g.z) > 0.05) {
        const zText = `Z ${formatSignedInches(g.z)}`;
        drawPillLabel(
          ctx,
          sp.x,
          sp.y + Math.max(14, getBaseRadiiInches(gProf.base).ry * rc.pxPerInch + 12),
          zText,
          "rgba(15, 20, 28, 0.92)",
          accentGold,
          "#fde68a"
        );
      }
      ctx.restore();
    }
  }

  // 5. Attack / Spell / Charge / Reaction sightline + optional BLAST preview circle
  if (preview.attackLine) {
    const atk = preview.attackLine;
    const fromSc = rc.worldToScreen(atk.from.x, atk.from.y);
    const toSc = rc.worldToScreen(atk.to.x, atk.to.y);
    pillAnchorWorld = {
      x: (atk.from.x + atk.to.x) * 0.5,
      y: (atk.from.y + atk.to.y) * 0.5,
    };

    const lineColor =
      atk.tone === "spell"
        ? "#c084fc"
        : atk.tone === "charge"
        ? "#f59e0b"
        : atk.tone === "reaction"
        ? "#22d3ee"
        : "#fb7185";

    ctx.save();
    // Transient bot-scatter d" origin ring when reaction overlay shows a scatter displacement
    if (atk.tone === "reaction" && atk.blastRadiusInches && atk.blastRadiusInches > 0) {
      const distInches = Math.hypot(atk.to.x - atk.from.x, atk.to.y - atk.from.y);
      if (distInches > 0.25) {
        ctx.beginPath();
        ctx.arc(fromSc.x, fromSc.y, distInches * rc.pxPerInch, 0, Math.PI * 2);
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = "rgba(34, 211, 238, 0.62)";
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (atk.blastRadiusInches && atk.blastRadiusInches > 0) {
      const blastPx = Math.max(10, atk.blastRadiusInches * rc.pxPerInch);
      ctx.beginPath();
      ctx.arc(toSc.x, toSc.y, blastPx, 0, Math.PI * 2);
      ctx.fillStyle =
        atk.tone === "spell"
          ? "rgba(192, 132, 252, 0.16)"
          : "rgba(251, 113, 133, 0.16)";
      ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Contrast casing
    ctx.beginPath();
    ctx.moveTo(fromSc.x, fromSc.y);
    ctx.lineTo(toSc.x, toSc.y);
    ctx.strokeStyle = "rgba(10, 12, 16, 0.78)";
    ctx.lineWidth = 4.5;
    ctx.stroke();

    // Dashed tactical sightline
    ctx.setLineDash([7, 4]);
    ctx.beginPath();
    ctx.moveTo(fromSc.x, fromSc.y);
    ctx.lineTo(toSc.x, toSc.y);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.setLineDash([]);

    // Target crosshair reticle
    const r = 9;
    ctx.beginPath();
    ctx.arc(toSc.x, toSc.y, r, 0, Math.PI * 2);
    ctx.moveTo(toSc.x - r - 4, toSc.y);
    ctx.lineTo(toSc.x - r + 3, toSc.y);
    ctx.moveTo(toSc.x + r - 3, toSc.y);
    ctx.lineTo(toSc.x + r + 4, toSc.y);
    ctx.moveTo(toSc.x, toSc.y - r - 4);
    ctx.lineTo(toSc.x, toSc.y - r + 3);
    ctx.moveTo(toSc.x, toSc.y + r - 3);
    ctx.lineTo(toSc.x, toSc.y + r + 4);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  // 6. Compact tactical action label pill on canvas (de-collided against ring labels & unit rects)
  if (pillAnchorWorld && preview.label) {
    const labelText = `🤖 ${preview.label}`;
    ctx.save();
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const pillW = ctx.measureText(labelText).width + 20;
    ctx.restore();

    let rayP1 =
      !preview.ghostPose && !preview.attackLine && pillAnchorScreenOverride
        ? pillAnchorScreenOverride
        : rc.worldToScreen(pillAnchorWorld.x, pillAnchorWorld.y);
    let rayP2 = rayP1;
    if (preview.attackLine) {
      rayP1 =
        pillAnchorScreenOverride ??
        rc.worldToScreen(preview.attackLine.from.x, preview.attackLine.from.y);
      rayP2 = rc.worldToScreen(preview.attackLine.to.x, preview.attackLine.to.y);
    } else if (preview.pathPoints && preview.pathPoints.length >= 2) {
      const first = preview.pathPoints[0];
      const last = preview.pathPoints[preview.pathPoints.length - 1];
      rayP1 = pillAnchorScreenOverride ?? rc.worldToScreen(first.x, first.y);
      rayP2 = rc.worldToScreen(last.x, last.y);
    }

    const placement = placeRayMidpointCallout({
      p1: rayP1,
      p2: rayP2,
      pillWidth: pillW,
      pillHeight: 22,
      occupiedRects: occupiedRects ?? getFrameCalloutOccupiedRects(rc),
      defaultOffsetY: -24,
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
    });

    if (placement.needsLeader) {
      drawPillLeaderTick(
        ctx,
        placement.anchorX,
        placement.anchorY,
        placement.x,
        placement.y,
        sideStroke
      );
    }

    drawPillLabel(
      ctx,
      placement.x,
      placement.y,
      labelText,
      "rgba(15, 19, 27, 0.94)",
      sideStroke,
      "#fef3c7"
    );
  }

  ctx.restore();
}

/**
 * Rules-agnostic generic redeploy targeting overlay (e.g. 24.0" teleport circle,
 * subtle terrain-piece highlight, live terrain-snapped placement ghost, and green/red legality pill).
 */
export function drawRedeployOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  spec: RedeployOverlaySpec
): void {
  if (
    rc.callbacks.shouldSuppressRedeployOverlay?.() ||
    rc.callbacks.shouldSuppressMovementRings?.()
  ) {
    return;
  }
  const state = rc.store.getState();
  const originSc = rc.worldToScreen(spec.originCenter.x, spec.originCenter.y);
  const rangePx = Math.max(8, spec.rangeRadiusFromOriginCenterInches * rc.pxPerInch);

  ctx.save();

  // 1. Subtle highlight on eligible terrain pieces inside range
  if (spec.highlightTerrainIds.length > 0) {
    const idSet = new Set(spec.highlightTerrainIds);
    for (const piece of state.terrain) {
      if (!idSet.has(piece.id) || piece.points.length < 3) continue;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < piece.points.length; i++) {
        const sp = rc.worldToScreen(piece.points[i].x, piece.points[i].y);
        if (i === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(168, 85, 247, 0.08)";
      ctx.fill();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "rgba(192, 132, 252, 0.45)";
      ctx.stroke();
      ctx.restore();
    }
  }

  // 1b. Subtle highlight rings on eligible target units inside range (e.g. swap / abduct targets)
  if (spec.highlightUnitIds && spec.highlightUnitIds.length > 0) {
    const allProfiles = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ];
    for (const uid of spec.highlightUnitIds) {
      const u = state.units[uid];
      const p = allProfiles.find((prof) => prof.id === uid);
      if (!u || !p) continue;
      const uSc = rc.worldToScreen(u.x, u.y);
      const { rx, ry } = getBaseRadiiInches(p.base);
      const rPx = Math.max(8, Math.max(rx, ry) * rc.pxPerInch + 5);
      ctx.save();
      ctx.beginPath();
      ctx.arc(uSc.x, uSc.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(192, 132, 252, 0.14)";
      ctx.fill();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = "rgba(216, 180, 254, 0.92)";
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Crisp range circle around redeploy origin
  ctx.save();
  ctx.beginPath();
  ctx.arc(originSc.x, originSc.y, rangePx, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(147, 51, 234, 0.04)";
  ctx.fill();
  ctx.setLineDash([9, 5]);
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = "rgba(192, 132, 252, 0.88)";
  ctx.stroke();
  ctx.setLineDash([]);

  // Range label anchored near top of circle (clamped inside viewport)
  const labelY = Math.max(24, Math.min(rc.cssHeight - 24, originSc.y - rangePx - 12));
  const labelX = Math.max(70, Math.min(rc.cssWidth - 70, originSc.x));
  drawPillLabel(
    ctx,
    labelX,
    labelY,
    spec.rangeLabel,
    "rgba(18, 12, 28, 0.92)",
    "rgba(192, 132, 252, 0.85)",
    "#e9d5ff"
  );
  ctx.restore();

  // 3. Live placement ghost + tether + green/red legality pill
  if (spec.ghost) {
    const g = spec.ghost;
    const gSc = rc.worldToScreen(g.center.x, g.center.y);
    const { rx, ry, isRound } = getBaseRadiiInches(g.base);
    const rxPx = Math.max(4, rx * rc.pxPerInch);
    const ryPx = Math.max(4, ry * rc.pxPerInch);
    const stroke = g.valid ? "#34d399" : "#f87171";
    const fill = g.valid
      ? "rgba(52, 211, 153, 0.22)"
      : "rgba(248, 113, 113, 0.24)";

    // Dashed tether from origin to ghost
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = g.valid
      ? "rgba(192, 132, 252, 0.78)"
      : "rgba(248, 113, 113, 0.65)";
    ctx.beginPath();
    ctx.moveTo(originSc.x, originSc.y);
    ctx.lineTo(gSc.x, gSc.y);
    ctx.stroke();
    ctx.restore();

    // Base ghost footprint
    ctx.save();
    ctx.translate(gSc.x, gSc.y);
    ctx.rotate((g.rot * Math.PI) / 180);
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();

    // Ghost unit code inside base
    ctx.save();
    ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = g.valid ? "#ecfdf5" : "#fef2f2";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(g.code, gSc.x, gSc.y);
    ctx.restore();

    // Legality pill above ghost
    const pillY = Math.max(22, gSc.y - Math.max(rxPx, ryPx) - 18);
    drawPillLabel(
      ctx,
      gSc.x,
      pillY,
      g.badgeText,
      g.valid ? "rgba(6, 40, 32, 0.94)" : "rgba(48, 12, 16, 0.94)",
      stroke,
      g.valid ? "#6ee7b7" : "#fca5a5"
    );
  }

  ctx.restore();
}
