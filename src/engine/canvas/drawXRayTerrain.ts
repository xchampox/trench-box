import {
  distance2D,
  distanceToPolygonEdges,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../geometry";
import type { Point2D, TerrainPiece } from "../types";
import {
  type CanvasRenderContext,
  roundRectPath,
  formatSignedInches,
  isFloorElevationPillCandidate,
  computeFloorPillWorldAnchor,
  findConnectedUpperDeckFloorZ,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
} from "./canvasTypes";
import { XRAY_ELEVATION_THEME } from "./canvasTheme";
import {
  getFrameUnitScreenRects,
  placeTerrainElevationPill,
  type ScreenRect,
} from "./labelDecollision";
import {
  classifyMultiFloorAperturePiece,
  computeFloorBadgeInwardDirections,
  computePieceScreenAxes,
  doesScreenBoxOverlapAnyActiveUnit,
  findTrenchSeamEdgeFlags,
  isLadderTerrainPiece,
  isTrenchChannelPiece,
  isWalkableXRayDeckPiece,
  strokePolygonSkippingBreaches,
  traceOuterTrenchEdges,
} from "./terrainClassifiers";

/**
 * Draws the X-Ray elevation color-tint fill & outer outline for a single walkable deck piece.
 * Used both by the elevation-interleaved terrain pass (so `objFloorZ` Objective floor reticles
 * sit cleanly ABOVE walkable floor tints and UNDERNEATH walls/pillars/upper decks) and by the
 * combined `drawXRayElevationOverlay` helper.
 */
export function drawXRayWalkableDeckTint(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  piece: TerrainPiece,
  terrain: readonly TerrainPiece[]
): void {
  if (piece.points.length < 3) return;
  if (!isWalkableXRayDeckPiece(piece)) return;

  let fillTint: string = XRAY_ELEVATION_THEME.ground.fillTint;
  let strokeTint: string = XRAY_ELEVATION_THEME.ground.strokeTint;
  if (piece.floorZ < -0.1) {
    fillTint = XRAY_ELEVATION_THEME.sunken.fillTint;
    strokeTint = XRAY_ELEVATION_THEME.sunken.strokeTint;
  } else if (piece.floorZ > 3.5) {
    fillTint = XRAY_ELEVATION_THEME.highElevated.fillTint;
    strokeTint = XRAY_ELEVATION_THEME.highElevated.strokeTint;
  } else if (piece.floorZ >= 0.5) {
    fillTint = XRAY_ELEVATION_THEME.midElevated.fillTint;
    strokeTint = XRAY_ELEVATION_THEME.midElevated.strokeTint;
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
    const sp = rc.worldToScreen(pt.x, pt.y);
    if (idx === 0) ctx.moveTo(sp.x, sp.y);
    else ctx.lineTo(sp.x, sp.y);
  });
  ctx.closePath();
  ctx.fillStyle = fillTint;
  ctx.fill();
  ctx.strokeStyle = strokeTint;
  ctx.lineWidth = 1.8;
  const trenchSeams = isTrenchChannelPiece(piece)
    ? findTrenchSeamEdgeFlags(piece, terrain)
    : null;
  if (siblingBreaches.length > 0) {
    strokePolygonSkippingBreaches(rc, ctx, piece.points, siblingBreaches);
  } else if (trenchSeams?.some(Boolean)) {
    traceOuterTrenchEdges(rc, ctx, piece.points, trenchSeams);
    ctx.stroke();
  } else {
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws X-Ray open-ledge 1.0" coral drop-off rims and ladder polygon fills/strokes
 * strictly BEFORE the unified post-terrain pill pass so no geometry strokes can cross pills.
 */
export function drawXRayLedgeRimsAndLadderSurfaces(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  terrain: readonly TerrainPiece[]
): ComputedXRayLedgeSegment[] {
  if (terrain.length === 0) return [];
  const { rimSegments, climbPillSegments } =
    computeOpenXRayLedgeSegments(terrain);

  // Draw coral-red 1.0" Ledge Knockdown rims ONLY along genuine open un-walled drop-off segments
  ctx.save();
  for (const rim of rimSegments) {
    const sa = rc.worldToScreen(rim.start.x, rim.start.y);
    const sb = rc.worldToScreen(rim.end.x, rim.end.y);
    ctx.beginPath();
    ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
    ctx.strokeStyle = XRAY_ELEVATION_THEME.ledgeRim.stroke;
    ctx.lineWidth = 2.8;
    ctx.stroke();

    const insetWorld = Math.min(1.0, rim.segLenInches * 0.45);
    const ia = rc.worldToScreen(
      rim.start.x - rim.outNormal.x * insetWorld,
      rim.start.y - rim.outNormal.y * insetWorld
    );
    const ib = rc.worldToScreen(
      rim.end.x - rim.outNormal.x * insetWorld,
      rim.end.y - rim.outNormal.y * insetWorld
    );
    ctx.beginPath();
    ctx.moveTo(ia.x, ia.y);
    ctx.lineTo(ib.x, ib.y);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = XRAY_ELEVATION_THEME.ledgeRim.insetStroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  // Flush all ladder polygon fills/strokes BEFORE any X-Ray pills draw
  for (const piece of terrain) {
    if (piece.points.length < 3 || !isLadderTerrainPiece(piece)) continue;
    ctx.save();
    ctx.beginPath();
    piece.points.forEach((pt, idx) => {
      const sp = rc.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.closePath();
    ctx.fillStyle = XRAY_ELEVATION_THEME.openClimb.ladderFill;
    ctx.fill();
    ctx.strokeStyle = XRAY_ELEVATION_THEME.openClimb.stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  return climbPillSegments;
}

/**
 * Unified Post-Terrain X-Ray Pill Pass:
 * Flushes ALL ladder, aperture (`WIN`/`DOOR`/`BREACH`), standalone climbable wall (`SHEER`),
 * `Z +X"` floor contour, and open-ledge climb pills strictly AFTER all terrain polygons,
 * wall outlines, blocking pillars, Objective `( + )` floor reticles, aperture tick strokes,
 * ledge rims, and ladder fills have finished drawing.
 */
export function drawXRayTerrainPills(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  terrain: readonly TerrainPiece[],
  floorPillIds?: ReadonlySet<string>,
  sharedPlacedBoxes?: ScreenBadgeBox[],
  unitScreenRects?: readonly ScreenRect[],
  precomputedClimbPillSegments?: readonly ComputedXRayLedgeSegment[]
): void {
  if (terrain.length === 0) return;

  const placedBoxes: ScreenBadgeBox[] = sharedPlacedBoxes ?? [];
  const resolvedUnitRects = unitScreenRects ?? getFrameUnitScreenRects(rc);
  const climbPillSegments =
    precomputedClimbPillSegments ??
    computeOpenXRayLedgeSegments(terrain).climbPillSegments;

  // Pass 2 (Pills Only): Ladders, Explicit Multi-Floor Apertures (`WIN`, `DOOR`, `BREACH`) & Standalone Climbable Walls
  // Placed into `placedBoxes` first so aperture badges stay pinned to their exact wall opening.
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    const isLadder = isLadderTerrainPiece(piece);
    const aperture = classifyMultiFloorAperturePiece(piece, terrain);

    if (isLadder) {
      ctx.save();
      const c = polygonCentroid(piece.points);
      const sc = rc.worldToScreen(c.x, c.y);
      const axes = computePieceScreenAxes(rc, piece);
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
          const wPt = rc.screenToWorld(cand.x, cand.y);
          return (
            pointInPolygon(wPt, piece.points) ||
            distanceToPolygonEdges(wPt, piece.points) <= 0.45
          );
        },
      });
      if (placed) {
        ctx.fillStyle = XRAY_ELEVATION_THEME.openClimb.ladderBg;
        ctx.strokeStyle = XRAY_ELEVATION_THEME.openClimb.stroke;
        ctx.lineWidth = 1.2;
        roundRectPath(ctx, placed.x - lw / 2, placed.y - lh / 2, lw, lh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = XRAY_ELEVATION_THEME.openClimb.fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lText, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    } else if (
      aperture &&
      !aperture.isSecondaryHiddenPart &&
      rc.pxPerInch >= 13
    ) {
      const c = polygonCentroid(piece.points);
      const sc = rc.worldToScreen(c.x, c.y);
      const axes = computePieceScreenAxes(rc, piece);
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
          const wPt = rc.screenToWorld(cand.x, cand.y);
          return (
            pointInPolygon(wPt, piece.points) ||
            distanceToPolygonEdges(wPt, piece.points) <= 0.45
          );
        },
      });
      if (placed) {
        ctx.fillStyle = XRAY_ELEVATION_THEME.aperturePillBg;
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
      const sc = rc.worldToScreen(c.x, c.y);
      const axes = computePieceScreenAxes(rc, piece);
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
          const wPt = rc.screenToWorld(cand.x, cand.y);
          return (
            pointInPolygon(wPt, piece.points) ||
            distanceToPolygonEdges(wPt, piece.points) <= 0.45
          );
        },
      });
      if (placed) {
        ctx.fillStyle = XRAY_ELEVATION_THEME.sheerClimb.bg;
        ctx.strokeStyle = XRAY_ELEVATION_THEME.sheerClimb.stroke;
        ctx.lineWidth = 1.1;
        roundRectPath(ctx, placed.x - ww / 2, placed.y - wh / 2, ww, wh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = XRAY_ELEVATION_THEME.sheerClimb.fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(wText, placed.x, placed.y + 0.5);
      }
      ctx.restore();
    }
  }

  // Pass 3: `Z +X"` Floor Contour Badges in the SAME shared `placedBoxes` collision pass,
  // avoiding unit rects (`[CODE]`, OoA markers) and previously placed terrain badges while staying inside the deck polygon.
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
        ? XRAY_ELEVATION_THEME.sunken.strokeTint
        : piece.floorZ > 3.5
        ? XRAY_ELEVATION_THEME.highElevated.strokeTint
        : XRAY_ELEVATION_THEME.midElevated.strokeTint;
    const badgeFg =
      piece.floorZ < -0.1
        ? XRAY_ELEVATION_THEME.sunken.badgeFg
        : piece.floorZ > 3.5
        ? XRAY_ELEVATION_THEME.highElevated.badgeFg
        : XRAY_ELEVATION_THEME.midElevated.badgeFg;

    const c = computeFloorPillWorldAnchor(piece, terrain);
    const sc = rc.worldToScreen(c.x, c.y);
    const { normalDir, tangentDir } = computeFloorBadgeInwardDirections(
      sc,
      placedBoxes
    );
    const zLabel = `Z ${formatSignedInches(piece.floorZ)}`;
    ctx.save();
    ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
    const zw = ctx.measureText(zLabel).width + 10;
    const zh = 16;
    const polyScreen = piece.points.map((pt) => rc.worldToScreen(pt.x, pt.y));
    const placed = placeTerrainElevationPill({
      anchor: sc,
      width: zw,
      height: zh,
      polygonScreen: polyScreen,
      occupiedRects: placedBoxes,
      unitRects: resolvedUnitRects,
      normalDir,
      tangentDir,
      gapPx: 3,
      meta: { kind: "terrain_elev", id: piece.id, text: zLabel },
    });
    if (placed.dimmed) {
      ctx.globalAlpha *= placed.alpha;
    }
    ctx.fillStyle = XRAY_ELEVATION_THEME.pillBg;
    ctx.strokeStyle = strokeTint;
    ctx.lineWidth = 1.3;
    roundRectPath(ctx, placed.x - zw / 2, placed.y - zh / 2, zw, zh, 5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = badgeFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(zLabel, placed.x, placed.y + 0.5);
    if (!placed.collidedFallback) {
      placedBoxes.push(placed.rect);
    }
    ctx.restore();
  }

  // Pass 4: Prioritized Open-Ledge Climb Pills (`🧗 +6.0"` before `🧗 +3.0"`, max 1 per open ledge direction),
  // nudging away from unit tokens and skipping any `🧗` pill that overlaps an active unit token.
  if (rc.pxPerInch >= 12 && climbPillSegments.length > 0) {
    ctx.save();
    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const seg of climbPillSegments) {
      const sa = rc.worldToScreen(seg.start.x, seg.start.y);
      const sb = rc.worldToScreen(seg.end.x, seg.end.y);
      const sm = rc.worldToScreen(seg.mid.x, seg.mid.y);
      const sOut = rc.worldToScreen(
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
          !doesScreenBoxOverlapAnyActiveUnit(rc, 
            cand.x - bw * 0.5,
            cand.x + bw * 0.5,
            cand.y - bh * 0.5,
            cand.y + bh * 0.5
          ),
      });
      if (!placed) continue;

      ctx.fillStyle = seg.isOpenTraversal
        ? XRAY_ELEVATION_THEME.openClimb.bg
        : XRAY_ELEVATION_THEME.sheerClimb.bg;
      ctx.strokeStyle = seg.isOpenTraversal
        ? XRAY_ELEVATION_THEME.openClimb.stroke
        : XRAY_ELEVATION_THEME.sheerClimb.stroke;
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, placed.x - bw / 2, placed.y - bh / 2, bw, bh, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = seg.isOpenTraversal
        ? XRAY_ELEVATION_THEME.openClimb.fg
        : XRAY_ELEVATION_THEME.sheerClimb.fg;
      ctx.fillText(seg.badgeText, placed.x, placed.y + 0.5);
    }
    ctx.restore();
  }
}

export function drawXRayElevationOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  terrain: readonly TerrainPiece[],
  floorPillIds?: ReadonlySet<string>,
  sharedPlacedBoxes?: ScreenBadgeBox[],
  unitScreenRects?: readonly ScreenRect[]
): void {
  if (terrain.length === 0) return;
  for (const piece of terrain) {
    drawXRayWalkableDeckTint(rc, ctx, piece, terrain);
  }
  const climbPillSegments = drawXRayLedgeRimsAndLadderSurfaces(rc, ctx, terrain);
  drawXRayTerrainPills(
    rc,
    ctx,
    terrain,
    floorPillIds,
    sharedPlacedBoxes,
    unitScreenRects,
    climbPillSegments
  );
}

export function drawXRayHudBanner(rc: CanvasRenderContext, ctx: CanvasRenderingContext2D): void {
  const text =
    '👁 X-RAY ELEVATION [Tab / Hold V]  •  Teal: +3"  •  Violet: +6"  •  ⇈ Open Climb  •  🧗 Sheer  •  Coral: 1" Ledge';
  ctx.save();
  ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
  const w = Math.min(rc.cssWidth - 28, ctx.measureText(text).width + 22);
  const x = 14;
  const y = 14;
  ctx.fillStyle = XRAY_ELEVATION_THEME.hudBanner.bg;
  ctx.strokeStyle = XRAY_ELEVATION_THEME.hudBanner.stroke;
  ctx.lineWidth = 1.4;
  roundRectPath(ctx, x, y, w, 24, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = XRAY_ELEVATION_THEME.hudBanner.fg;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 11, y + 12.5);
  ctx.restore();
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
