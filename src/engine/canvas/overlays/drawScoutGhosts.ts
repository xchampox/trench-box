import { getBaseRadiiInches } from "../../geometry";
import type {
  ScoutCanvasOverlaySpec,
  ScoutExposureStatusTag,
  ScoutOutgoingStatusTag,
} from "../scoutGhosts";
import { SCOUT_GHOST_THEME } from "../canvasTheme";
import {
  formatSignedInches,
  roundRectPath,
  type CanvasRenderContext,
  type ScreenBadgeBox,
} from "../canvasTypes";
import {
  getFrameActiveUnitScreenRects,
  getFrameOverlayPillRects,
  makeCenteredScreenRect,
  placeViewportClampedFloatingPill,
  registerFrameOverlayPillRect,
  type ScreenRect,
} from "../labelDecollision";
import {
  computeFrontRimTravelSpoke,
  computeSightlineMidpointPillPlacement,
} from "./drawDragAndSightlineOverlays";

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  color: string,
  size = 7.5,
  insetPx = 2
): void {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 6 + insetPx) return;
  const ux = dx / len;
  const uy = dy / len;
  const tipX = toX - ux * insetPx;
  const tipY = toY - uy * insetPx;
  const baseX = tipX - ux * size;
  const baseY = tipY - uy * size;
  const nx = -uy;
  const ny = ux;
  const halfW = size * 0.48;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseX + nx * halfW, baseY + ny * halfW);
  ctx.lineTo(baseX - nx * halfW, baseY - ny * halfW);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function computeIndirectArcControlPoint(
  from: { x: number; y: number },
  to: { x: number; y: number }
): { cx: number; cy: number; apex: { x: number; y: number } } {
  const mx = (from.x + to.x) * 0.5;
  const my = (from.y + to.y) * 0.5;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.max(1, Math.hypot(dx, dy));
  const lift = Math.min(46, Math.max(18, len * 0.22));
  // Arch gently upward in screen space (`ny <= 0`) for readable indirect lob feel
  let nx = -dy / len;
  let ny = dx / len;
  if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  const cx = mx + nx * lift;
  const cy = my + ny * lift;
  return {
    cx,
    cy,
    apex: {
      x: 0.25 * from.x + 0.5 * cx + 0.25 * to.x,
      y: 0.25 * from.y + 0.5 * cy + 0.25 * to.y,
    },
  };
}

/**
 * Renders transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`) overlays:
 * 1. Faint dashed origin-to-ghost tether lines & vacated-origin ring markers.
 * 2. Focus-gated Incoming Exposure Spokes (only for `focusedUnitId`, distinguishing direct
 *    True-LoS `CLEAR` / `COVER` / `CLEAR (IGN. COVER)` rays from dim dotted curved arcs for
 *    no-LoS abilities labeled `INDIRECT (NO LOS)`).
 * 3. Focus-gated Outgoing Hover Preview sightline with midpoint distance/cover tick.
 * 4. Translucent dashed side-palette ghost tokens (`[CODE]`, de-collided `#1`/`#2`/`#3` order
 *    badge, `Z +X"` elevation badge when `z !== 0`, and de-collided `Move` / `Move + Dash` /
 *    `Scout` reachability pill avoiding `BREACH`, `WIN`, `DOOR`, `⊕ OBJ`, and deployed units).
 * 100% rules-agnostic, zero `MatchState` mutations.
 */
export function drawScoutGhostsOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  overlay: ScoutCanvasOverlaySpec,
  frameBadgeBoxes?: ScreenBadgeBox[]
): void {
  if (overlay.ghosts.length === 0) return;

  const state = rc.store.getState();
  const occupiedRects: ScreenRect[] = [
    ...getFrameActiveUnitScreenRects(rc),
    ...getFrameOverlayPillRects(rc),
    ...(frameBadgeBoxes ?? []).map((b) => ({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      kind: "badge" as const,
      text: b.text,
    })),
  ];

  // Reserve screen rects for all parked ghosts (skipping duplicates already added by getFrameActiveUnitScreenRects)
  const existingGhostRectIds = new Set(
    occupiedRects
      .map((r) => r.id)
      .filter((id): id is string => Boolean(id && id.startsWith("scout:")))
  );
  const ghostScreenCenters = new Map<
    string,
    { x: number; y: number; rxPx: number; ryPx: number }
  >();
  for (const g of overlay.ghosts) {
    const prof = rc.store.findUnitProfile(g.pose.unitId);
    if (!prof) continue;
    const sp = rc.worldToScreen(g.pose.x, g.pose.y);
    const { rx, ry } = getBaseRadiiInches(prof.base);
    const rxPx = Math.max(7, rx * rc.pxPerInch);
    const ryPx = Math.max(7, ry * rc.pxPerInch);
    ghostScreenCenters.set(g.pose.unitId, { x: sp.x, y: sp.y, rxPx, ryPx });
    const scoutRectId = `scout:${g.pose.unitId}`;
    if (!existingGhostRectIds.has(scoutRectId)) {
      occupiedRects.push(
        makeCenteredScreenRect(sp.x, sp.y, rxPx * 2 + 12, ryPx * 2 + 12, {
          kind: "unit",
          id: scoutRectId,
          text: prof.code,
        })
      );
      existingGhostRectIds.add(scoutRectId);
    }
  }

  ctx.save();

  // Pass 1: Faint dashed origin-to-ghost tether lines & vacated-origin ring
  for (const g of overlay.ghosts) {
    const prof = rc.store.findUnitProfile(g.pose.unitId);
    const realU = state.units[g.pose.unitId];
    if (!prof || !realU) continue;
    const sidePalette =
      prof.side === "south" ? SCOUT_GHOST_THEME.south : SCOUT_GHOST_THEME.north;
    const sFrom = rc.worldToScreen(realU.x, realU.y);
    const { rx, ry } = getBaseRadiiInches(prof.base);
    const rxPx = Math.max(6, rx * rc.pxPerInch);
    const ryPx = Math.max(6, ry * rc.pxPerInch);

    // Vacated-origin subtle dashed marker ring
    ctx.save();
    ctx.translate(sFrom.x, sFrom.y);
    ctx.rotate((realU.rot * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, rxPx + 2.5, ryPx + 2.5, 0, 0, Math.PI * 2);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = sidePalette.tetherStroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Dashed front-rim-to-front-rim tether line (`M8A.4`)
    const rimSpoke = computeFrontRimTravelSpoke(
      { x: realU.x, y: realU.y },
      { x: g.pose.x, y: g.pose.y },
      prof.base,
      g.pose.rot
    );
    const sSpokeFrom = rc.worldToScreen(rimSpoke.from.x, rimSpoke.from.y);
    const sSpokeTo = rc.worldToScreen(rimSpoke.to.x, rimSpoke.to.y);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(sSpokeFrom.x, sSpokeFrom.y);
    ctx.lineTo(sSpokeTo.x, sSpokeTo.y);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = sidePalette.tetherStroke;
    ctx.lineWidth = g.isFocused ? 1.8 : 1.3;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Pass 2: Merged Single-Per-Pair Bidirectional True-LoS Trade Spokes (`→ / ↔ / ←`)
  // Strictly zero `<canvas>` lines or arcs for wall-blocked No-LoS abilities (surfaced in `#scout-ghost-pill`).
  const drawnTradeOpponentIds = new Set<string>();
  const hasMergedTradeModel = overlay.tradeSpokes !== undefined;

  if (overlay.focusedUnitId && overlay.tradeSpokes && overlay.tradeSpokes.length > 0) {
    const focusedGeom = ghostScreenCenters.get(overlay.focusedUnitId);
    const focusedInset = focusedGeom
      ? Math.max(8, Math.max(focusedGeom.rxPx, focusedGeom.ryPx) + 3)
      : 10;

    for (const spoke of overlay.tradeSpokes) {
      drawnTradeOpponentIds.add(spoke.opponentUnitId);
      const sFrom = rc.worldToScreen(spoke.fromPoint.x, spoke.fromPoint.y);
      const sTo = rc.worldToScreen(spoke.toPoint.x, spoke.toPoint.y);
      const oppProf = rc.store.findUnitProfile(spoke.opponentUnitId);
      const oppRadii = oppProf ? getBaseRadiiInches(oppProf.base) : null;
      const oppInset = oppRadii
        ? Math.max(8, Math.max(oppRadii.rx, oppRadii.ry) * rc.pxPerInch + 3)
        : 10;

      const pal = SCOUT_GHOST_THEME.trade[spoke.direction];
      const isHoveredPair = overlay.hoveredTargetUnitId === spoke.opponentUnitId;
      const lineW = isHoveredPair ? 2.55 : 1.9;
      const arrowSize = isHoveredPair ? 8.5 : 7.5;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      ctx.strokeStyle = isHoveredPair
        ? "rgba(8, 10, 14, 0.78)"
        : "rgba(8, 10, 14, 0.58)";
      ctx.lineWidth = lineW + 2.0;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      if (spoke.hasCover) {
        ctx.setLineDash([6, 4]);
      }
      ctx.strokeStyle = pal.stroke;
      ctx.lineWidth = lineW;
      ctx.stroke();
      ctx.setLineDash([]);

      if (
        spoke.direction === "can_shoot_only" ||
        spoke.direction === "mutual_trade"
      ) {
        drawArrowhead(
          ctx,
          sFrom.x,
          sFrom.y,
          sTo.x,
          sTo.y,
          pal.stroke,
          arrowSize,
          oppInset
        );
      }
      if (
        spoke.direction === "exposed_only" ||
        spoke.direction === "mutual_trade"
      ) {
        drawArrowhead(
          ctx,
          sTo.x,
          sTo.y,
          sFrom.x,
          sFrom.y,
          pal.stroke,
          arrowSize,
          focusedInset
        );
      }

      const segPx = Math.hypot(sTo.x - sFrom.x, sTo.y - sFrom.y);
      if (segPx >= 42) {
        const coverShort =
          spoke.statusTag === "CLEAR (IGN. COVER)"
            ? "IGN.COV"
            : spoke.statusTag;
        const tickText = `${pal.glyph} ${spoke.gap3D.toFixed(1)}" ${coverShort}`;
        ctx.font = isHoveredPair
          ? "800 9.5px 'Segoe UI', system-ui, sans-serif"
          : "700 9px 'Segoe UI', system-ui, sans-serif";
        const pw = ctx.measureText(tickText).width + 10;
        const ph = isHoveredPair ? 15.5 : 14;
        const placed = computeSightlineMidpointPillPlacement({
          p1: sFrom,
          p2: sTo,
          pillWidth: pw,
          pillHeight: ph,
          defaultOffsetY: -10,
          obstacles: [],
          extraObstacleRects: occupiedRects,
          viewportWidth: rc.cssWidth,
          viewportHeight: rc.cssHeight,
        });
        const pillRect = makeCenteredScreenRect(placed.x, placed.y, pw, ph, {
          kind: "callout",
          id: `trade:${spoke.opponentUnitId}`,
          text: tickText,
        });
        occupiedRects.push(pillRect);
        registerFrameOverlayPillRect(rc, pillRect);

        roundRectPath(
          ctx,
          placed.x - pw * 0.5,
          placed.y - ph * 0.5,
          pw,
          ph,
          4
        );
        ctx.fillStyle = pal.pillBg;
        ctx.fill();
        ctx.strokeStyle = isHoveredPair
          ? SCOUT_GHOST_THEME.focusedHalo
          : pal.stroke;
        ctx.lineWidth = isHoveredPair ? 1.45 : 1.05;
        ctx.stroke();
        ctx.fillStyle = pal.fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tickText, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }
  } else if (
    !hasMergedTradeModel &&
    overlay.focusedUnitId &&
    overlay.incomingSpokes.length > 0
  ) {
    // Legacy direct-only fallback (skipping any wall-blocked No-LoS lines)
    for (const spoke of overlay.incomingSpokes) {
      if (spoke.isIndirectNoLoS && spoke.losStatus === "BLOCKED") continue;
      const sFrom = rc.worldToScreen(spoke.fromPoint.x, spoke.fromPoint.y);
      const sTo = rc.worldToScreen(spoke.toPoint.x, spoke.toPoint.y);
      const statusTag: ScoutExposureStatusTag =
        spoke.statusTag ??
        (spoke.ignoresCover
          ? "CLEAR (IGN. COVER)"
          : spoke.hasCover
          ? "COVER"
          : "CLEAR");
      const stroke = spoke.ignoresCover
        ? SCOUT_GHOST_THEME.exposure.ignoreCoverStroke
        : spoke.hasCover
        ? SCOUT_GHOST_THEME.exposure.coverStroke
        : SCOUT_GHOST_THEME.exposure.clearStroke;
      const fg = spoke.ignoresCover
        ? SCOUT_GHOST_THEME.exposure.ignoreCoverFg
        : spoke.hasCover
        ? SCOUT_GHOST_THEME.exposure.coverFg
        : SCOUT_GHOST_THEME.exposure.clearFg;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      ctx.strokeStyle = "rgba(8, 10, 14, 0.55)";
      ctx.lineWidth = 3.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      if (spoke.hasCover) {
        ctx.setLineDash([6, 4]);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.setLineDash([]);
      drawArrowhead(ctx, sFrom.x, sFrom.y, sTo.x, sTo.y, stroke, 7.5);

      const segPx = Math.hypot(sTo.x - sFrom.x, sTo.y - sFrom.y);
      if (segPx >= 44) {
        const tickText = `← ${spoke.gap3D.toFixed(1)}" ${statusTag}`;
        ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
        const pw = ctx.measureText(tickText).width + 10;
        const ph = 14;
        const placed = computeSightlineMidpointPillPlacement({
          p1: sFrom,
          p2: sTo,
          pillWidth: pw,
          pillHeight: ph,
          defaultOffsetY: -10,
          obstacles: [],
          extraObstacleRects: occupiedRects,
          viewportWidth: rc.cssWidth,
          viewportHeight: rc.cssHeight,
        });
        const pillRect = makeCenteredScreenRect(placed.x, placed.y, pw, ph, {
          kind: "callout",
          id: `exp:${spoke.shooterUnitId}`,
          text: tickText,
        });
        occupiedRects.push(pillRect);
        registerFrameOverlayPillRect(rc, pillRect);

        roundRectPath(
          ctx,
          placed.x - pw * 0.5,
          placed.y - ph * 0.5,
          pw,
          ph,
          4
        );
        ctx.fillStyle = SCOUT_GHOST_THEME.exposure.pillBg;
        ctx.fill();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.05;
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(tickText, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }
  }

  // Pass 3: Focus-gated Outgoing Hover Preview Sightline
  // Only drawn when the hovered opponent does NOT already have a merged trade spoke
  // and is NOT a wall-blocked No-LoS ability (no cross-wall arcs on `<canvas>`).
  if (
    overlay.outgoingLine &&
    !drawnTradeOpponentIds.has(overlay.outgoingLine.toUnitId) &&
    !(
      overlay.outgoingLine.isIndirectNoLoS &&
      overlay.outgoingLine.losStatus === "BLOCKED"
    )
  ) {
    const out = overlay.outgoingLine;
    const sFrom = rc.worldToScreen(out.fromPoint.x, out.fromPoint.y);
    const sTo = rc.worldToScreen(out.toPoint.x, out.toPoint.y);
    const isIndirect = Boolean(out.isIndirectNoLoS);
    const statusTag: ScoutOutgoingStatusTag =
      out.statusTag ??
      (isIndirect
        ? "INDIRECT (NO LOS)"
        : !out.legal || out.losStatus === "BLOCKED"
        ? "BLOCKED"
        : out.ignoresCover
        ? "CLEAR (IGN. COVER)"
        : out.hasCover
        ? "COVER"
        : "CLEAR");
    const stroke = isIndirect
      ? SCOUT_GHOST_THEME.outgoing.indirectStroke
      : !out.legal || out.losStatus === "BLOCKED"
      ? SCOUT_GHOST_THEME.outgoing.blockedStroke
      : out.ignoresCover
      ? SCOUT_GHOST_THEME.outgoing.ignoreCoverStroke
      : out.hasCover
      ? SCOUT_GHOST_THEME.outgoing.coverStroke
      : SCOUT_GHOST_THEME.outgoing.clearStroke;

    ctx.save();
    let pillAnchorA = sFrom;
    let pillAnchorB = sTo;
    if (isIndirect) {
      const arc = computeIndirectArcControlPoint(sFrom, sTo);
      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.quadraticCurveTo(arc.cx, arc.cy, sTo.x, sTo.y);
      ctx.strokeStyle = "rgba(8, 10, 14, 0.52)";
      ctx.lineWidth = 3.8;
      ctx.setLineDash([3, 5]);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.quadraticCurveTo(arc.cx, arc.cy, sTo.x, sTo.y);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.0;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      drawArrowhead(ctx, arc.cx, arc.cy, sTo.x, sTo.y, stroke, 7.5);
      pillAnchorA = arc.apex;
      pillAnchorB = arc.apex;
    } else {
      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      ctx.strokeStyle = "rgba(8, 10, 14, 0.65)";
      ctx.lineWidth = 4.4;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sFrom.x, sFrom.y);
      ctx.lineTo(sTo.x, sTo.y);
      if (!out.legal || out.hasCover) {
        ctx.setLineDash([7, 4]);
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.3;
      ctx.stroke();
      ctx.setLineDash([]);
      drawArrowhead(ctx, sFrom.x, sFrom.y, sTo.x, sTo.y, stroke, 8.5);
    }

    const tickText = `👁 ${out.gap3D.toFixed(1)}" • ${statusTag}`;
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    const pw = ctx.measureText(tickText).width + 12;
    const ph = 16;
    const placed = isIndirect
      ? placeViewportClampedFloatingPill({
          anchor: { x: pillAnchorA.x, y: pillAnchorA.y - 10 },
          pillWidth: pw,
          pillHeight: ph,
          viewportWidth: rc.cssWidth,
          viewportHeight: rc.cssHeight,
          occupiedRects,
          insetPx: 8,
          gapPx: 4,
          preferredNudgeY: "up",
          meta: {
            kind: "callout",
            id: `out:${out.fromUnitId}:${out.toUnitId}`,
            text: tickText,
          },
        })
      : computeSightlineMidpointPillPlacement({
          p1: pillAnchorA,
          p2: pillAnchorB,
          pillWidth: pw,
          pillHeight: ph,
          defaultOffsetY: -14,
          obstacles: [],
          extraObstacleRects: occupiedRects,
          viewportWidth: rc.cssWidth,
          viewportHeight: rc.cssHeight,
        });
    const pillRect = makeCenteredScreenRect(placed.x, placed.y, pw, ph, {
      kind: "callout",
      id: `out:${out.fromUnitId}:${out.toUnitId}`,
      text: tickText,
    });
    occupiedRects.push(pillRect);
    registerFrameOverlayPillRect(rc, pillRect);

    roundRectPath(ctx, placed.x - pw * 0.5, placed.y - ph * 0.5, pw, ph, 5);
    ctx.fillStyle = SCOUT_GHOST_THEME.outgoing.pillBg;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.fillStyle = stroke;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tickText, placed.x, placed.y + 0.5);
    ctx.restore();
  }

  // Pass 4: Parked Ghost Token Discs, De-Collided `#N` Order Badges, `Z` Elevation Tags & Reachability Pills
  for (const g of overlay.ghosts) {
    const prof = rc.store.findUnitProfile(g.pose.unitId);
    const geom = ghostScreenCenters.get(g.pose.unitId);
    if (!prof || !geom) continue;

    const sidePalette =
      prof.side === "south" ? SCOUT_GHOST_THEME.south : SCOUT_GHOST_THEME.north;
    const tierPalette = SCOUT_GHOST_THEME.tiers[g.reachTier];
    const selfGhostRectId = `scout:${g.pose.unitId}`;
    const externalObstaclesForRim = occupiedRects.filter(
      (r) => r.id !== selfGhostRectId
    );

    ctx.save();
    ctx.translate(geom.x, geom.y);

    // Focused brass halo
    if (g.isFocused) {
      ctx.save();
      ctx.rotate((g.pose.rot * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(0, 0, geom.rxPx + 4.5, geom.ryPx + 4.5, 0, 0, Math.PI * 2);
      ctx.strokeStyle = SCOUT_GHOST_THEME.focusedHalo;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }

    // Translucent dashed side-palette base disc
    ctx.save();
    ctx.rotate((g.pose.rot * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, geom.rxPx, geom.ryPx, 0, 0, Math.PI * 2);
    ctx.fillStyle = sidePalette.discFill;
    ctx.fill();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = g.isFocused
      ? SCOUT_GHOST_THEME.focusedHalo
      : sidePalette.rimStroke;
    ctx.lineWidth = g.isFocused ? 2.1 : 1.7;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // `[CODE]` label inside ghost disc
    const codeFontPx = Math.max(
      8.5,
      Math.min(11.5, Math.min(geom.rxPx, geom.ryPx) * 0.85)
    );
    ctx.font = `800 ${codeFontPx.toFixed(1)}px 'Segoe UI', system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = "rgba(8, 10, 14, 0.88)";
    ctx.strokeText(prof.code, 0, 0.5);
    ctx.fillStyle = sidePalette.codeFill;
    ctx.fillText(prof.code, 0, 0.5);
    ctx.restore();

    // De-collided `#N` order badge around ghost rim (avoids BREACH/WIN/DOOR/⊕ OBJ & other units)
    ctx.save();
    const orderText = `#${g.pose.orderIndex}`;
    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    const ow = Math.max(15, ctx.measureText(orderText).width + 6);
    const oh = 13;
    const placedOrder = placeViewportClampedFloatingPill({
      anchor: {
        x: geom.x - geom.rxPx * 0.72,
        y: geom.y - geom.ryPx * 0.78,
      },
      pillWidth: ow,
      pillHeight: oh,
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
      occupiedRects: externalObstaclesForRim,
      insetPx: 8,
      gapPx: 2.5,
      preferredNudgeY: "up",
      meta: {
        kind: "badge",
        id: `order:${g.pose.unitId}`,
        text: orderText,
      },
    });
    occupiedRects.push(placedOrder.rect);
    externalObstaclesForRim.push(placedOrder.rect);
    registerFrameOverlayPillRect(rc, placedOrder.rect);

    roundRectPath(
      ctx,
      placedOrder.x - ow * 0.5,
      placedOrder.y - oh * 0.5,
      ow,
      oh,
      6.5
    );
    ctx.fillStyle = SCOUT_GHOST_THEME.orderBadgeBg;
    ctx.fill();
    ctx.strokeStyle = g.isFocused
      ? SCOUT_GHOST_THEME.focusedHalo
      : SCOUT_GHOST_THEME.orderBadgeBorder;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = SCOUT_GHOST_THEME.orderBadgeFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(orderText, placedOrder.x, placedOrder.y + 0.5);
    ctx.restore();

    // De-collided `Z +X"` elevation tag when `z !== 0`
    if (Math.abs(g.pose.z) > 0.05) {
      ctx.save();
      const zText = `Z ${formatSignedInches(g.pose.z)}`;
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const zw = ctx.measureText(zText).width + 7;
      const zh = 13;
      const placedZ = placeViewportClampedFloatingPill({
        anchor: {
          x: geom.x + geom.rxPx * 0.76,
          y: geom.y - geom.ryPx * 0.78,
        },
        pillWidth: zw,
        pillHeight: zh,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: externalObstaclesForRim,
        insetPx: 8,
        gapPx: 2.5,
        preferredNudgeY: "up",
        meta: {
          kind: "badge",
          id: `scoutz:${g.pose.unitId}`,
          text: zText,
        },
      });
      occupiedRects.push(placedZ.rect);
      externalObstaclesForRim.push(placedZ.rect);
      registerFrameOverlayPillRect(rc, placedZ.rect);

      roundRectPath(
        ctx,
        placedZ.x - zw * 0.5,
        placedZ.y - zh * 0.5,
        zw,
        zh,
        4
      );
      ctx.fillStyle = "rgba(11, 14, 19, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.05;
      ctx.stroke();
      ctx.fillStyle = "#bae6fd";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zText, placedZ.x, placedZ.y + 0.5);
      ctx.restore();
    }

    // Compact de-collided reachability label (`Move` / `Move + Dash` / `Scout`)
    ctx.save();
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    const rw = ctx.measureText(g.reachLabel).width + 10;
    const rh = 14;
    const placedReach = placeViewportClampedFloatingPill({
      anchor: { x: geom.x, y: geom.y + geom.ryPx + 10 },
      pillWidth: rw,
      pillHeight: rh,
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
      occupiedRects,
      insetPx: 8,
      gapPx: 3,
      preferredNudgeY: "down",
      meta: {
        kind: "badge",
        id: `reach:${g.pose.unitId}`,
        text: g.reachLabel,
      },
    });
    occupiedRects.push(placedReach.rect);
    registerFrameOverlayPillRect(rc, placedReach.rect);

    roundRectPath(
      ctx,
      placedReach.x - rw * 0.5,
      placedReach.y - rh * 0.5,
      rw,
      rh,
      4
    );
    ctx.fillStyle = tierPalette.bg;
    ctx.fill();
    ctx.strokeStyle = tierPalette.border;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = tierPalette.fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(g.reachLabel, placedReach.x, placedReach.y + 0.5);
    ctx.restore();
  }

  ctx.restore();
}
