import {
  computeTerrainPiecesCentroid,
  distance2D,
  distanceToPolygonEdges,
  getBaseRadiiInches,
  isUnitNonBlocking,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../geometry";
import type {
  CanvasLabelMode,
  DeploymentZone,
  MatchState,
  Point2D,
  TerrainPiece,
} from "../types";
import {
  type CanvasRenderContext,
  drawPillLabel,
  roundRectPath,
  formatSignedInches,
  isFloorElevationPillCandidate,
  arePolygonsTouchingOrAdjacent,
  computeFloorPillWorldAnchor,
  findConnectedUpperDeckFloorZ,
  shouldUseOuterMarginNameplate,
  computeOuterMarginNameplateBox,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
  isPieceEffectivelyLocked,
} from "./canvasTypes";

export function drawBoardAndGrid(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  boardW: number,
  boardH: number
): void {
  const topLeft = rc.worldToScreen(0, boardH); // North-West corner on screen
  const pxW = boardW * rc.pxPerInch;
  const pxH = boardH * rc.pxPerInch;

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
  if (rc.pxPerInch >= 8) {
    const minorAlpha = Math.min(0.075, ((rc.pxPerInch - 8) / 14) * 0.075);
    ctx.strokeStyle = `rgba(220, 214, 198, ${minorAlpha.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 1; x < boardW; x++) {
      if (x % 6 === 0) continue;
      const sx = Math.round(topLeft.x + x * rc.pxPerInch) + 0.5;
      ctx.moveTo(sx, topLeft.y);
      ctx.lineTo(sx, topLeft.y + pxH);
    }
    for (let y = 1; y < boardH; y++) {
      if (y % 6 === 0) continue;
      const sy = Math.round(topLeft.y + (boardH - y) * rc.pxPerInch) + 0.5;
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
    const sx = Math.round(topLeft.x + x * rc.pxPerInch) + 0.5;
    ctx.moveTo(sx, topLeft.y);
    ctx.lineTo(sx, topLeft.y + pxH);
  }
  for (let y = 6; y < boardH; y += 6) {
    const sy = Math.round(topLeft.y + (boardH - y) * rc.pxPerInch) + 0.5;
    ctx.moveTo(topLeft.x, sy);
    ctx.lineTo(topLeft.x + pxW, sy);
  }
  ctx.stroke();

  // Subtle center crosshair
  const centerScreen = rc.worldToScreen(boardW / 2, boardH / 2);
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
    rc.pxPerInch >= 38 ? 1 : rc.pxPerInch >= 20 ? 2 : 6;

  ctx.fillStyle = "#9d988c";
  ctx.strokeStyle = "#6e6249";
  ctx.lineWidth = 1;
  ctx.font = "600 11px 'Segoe UI', system-ui, sans-serif";

  // South (bottom) & North (top) X-axis labels
  ctx.textAlign = "center";
  for (let x = 0; x <= boardW; x += step) {
    const sx = topLeft.x + x * rc.pxPerInch;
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
    const sy = topLeft.y + (boardH - y) * rc.pxPerInch;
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

export function drawDeploymentZone(rc: CanvasRenderContext, 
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
    const sp = rc.worldToScreen(pt.x, pt.y);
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
  const sc = rc.worldToScreen(c.x, c.y);
  drawPillLabel(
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

export function drawTerrainPiece(rc: CanvasRenderContext, 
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
      const sp = rc.worldToScreen(pt.x, pt.y);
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
    drawTerrainSubPartDetail(rc, ctx, piece, aperture);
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
      drawTerrainSubPartDetail(rc, ctx, piece, aperture);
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

  const trenchSeams = isTrenchChannelPiece(piece) ? findTrenchSeamEdgeFlags(piece, allTerrain) : null;
  if (trenchSeams && !xray) {
    drawTrenchChannelVisuals(rc, ctx, piece, trenchSeams);
    traceScreenPolygon();
  }

  if (isGroundWindowUpperLintel) {
    // Semi-transparent upper wall lintel above a ground-only `WIN @0"` sill so the +1" amber ground sill shines through clearly
    ctx.lineWidth = isSelected ? 2.2 : 1.25;
    ctx.strokeStyle = isSelected
      ? "#f0c75e"
      : "rgba(226, 232, 240, 0.45)";
    ctx.stroke();
  } else if (isSolidSheerWall) {
    // Double white/grey architectural wall border matching the Visual Terrain Legend
    if (rc.pxPerInch >= 11) {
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
    if (rc.pxPerInch >= 11) {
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
    if (rc.pxPerInch >= 11) {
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
    strokePolygonSkippingBreaches(rc, ctx, piece.points, siblingBreaches);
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
    if (trenchSeams?.some(Boolean) && !(singlePartMode && (isSelected || isHovered))) {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      traceOuterTrenchEdges(rc, ctx, piece.points, trenchSeams);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Architectural vector details for ladders, multi-floor windows/breaches, bridges, and hazards
  drawTerrainSubPartDetail(rc, ctx, piece, aperture);

  // Compact deployable Shrine / Altar emblem directly on the 40mm / 60mm base
  const isFieldShrine = piece.tags.includes("field_shrine");
  const isAltarOfTorment = piece.tags.includes("altar_of_torment");
  if (isFieldShrine || isAltarOfTorment) {
    const c = polygonCentroid(piece.points);
    const sc = rc.worldToScreen(c.x, c.y);
    const isSouthOwner = piece.tags.includes("owner_south");
    const isNorthOwner = piece.tags.includes("owner_north");
    const accent = isSouthOwner
      ? "#7dd3fc"
      : isNorthOwner
      ? "#fda4af"
      : "#f0c75e";
    const ringRadPx = Math.max(
      8,
      (isAltarOfTorment ? 0.82 : 0.56) * rc.pxPerInch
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
    const placed = computeOuterMarginScreenCenter(rc, 
      [piece],
      boxH
    );
    labelCx = placed.cx;
    labelCy = placed.cy;
  } else {
    const c = polygonCentroid(piece.points);
    const sc = rc.worldToScreen(c.x, c.y);
    labelCx = sc.x;
    labelCy = sc.y;
  }

  const overlapsUnit = doesScreenBoxOverlapAnyActiveUnit(rc, 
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

export function isTrenchChannelPiece(p: TerrainPiece): boolean {
  return (p.floorZ < -0.2 || p.tags.includes("trench") || p.presetId === "trench") && !p.tags.includes("non_standable") && !p.tags.includes("impassable");
}

export function findTrenchSeamEdgeFlags(piece: TerrainPiece, allTerrain: readonly TerrainPiece[]): boolean[] {
  const n = piece.points.length, flags = new Array<boolean>(n).fill(false);
  if (n < 3 || !isTrenchChannelPiece(piece)) return flags;
  const peers = allTerrain.filter((o) => o.id !== piece.id && o.points.length >= 3 && isTrenchChannelPiece(o) && Math.abs(o.floorZ - piece.floorZ) <= 0.05);
  if (peers.length === 0) return flags;
  for (let i = 0; i < n; i++) {
    const a = piece.points[i], b = piece.points[(i + 1) % n];
    flags[i] = peers.some((o) => o.points.some((oa, j) => {
      const ob = o.points[(j + 1) % o.points.length];
      return (distance2D(a, ob) <= 0.025 && distance2D(b, oa) <= 0.025) || (distance2D(a, oa) <= 0.025 && distance2D(b, ob) <= 0.025);
    }));
  }
  return flags;
}

function traceOuterTrenchEdges(rc: CanvasRenderContext, ctx: CanvasRenderingContext2D, pts: readonly Point2D[], seams: readonly boolean[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (seams[i]) continue;
    const sa = rc.worldToScreen(pts[i].x, pts[i].y), sb = rc.worldToScreen(pts[(i + 1) % pts.length].x, pts[(i + 1) % pts.length].y);
    if (i === 0 || seams[i - 1]) ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
  }
}

function drawTrenchChannelVisuals(rc: CanvasRenderContext, ctx: CanvasRenderingContext2D, piece: TerrainPiece, seamFlags: readonly boolean[]): void {
  if (rc.pxPerInch < 9) return;
  const pts = piece.points, n = pts.length;
  ctx.save();
  ctx.beginPath();
  pts.forEach((pt, i) => { const sp = rc.worldToScreen(pt.x, pt.y); if (i === 0) ctx.moveTo(sp.x, sp.y); else ctx.lineTo(sp.x, sp.y); });
  ctx.closePath();
  ctx.clip();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  traceOuterTrenchEdges(rc, ctx, pts, seamFlags);
  ctx.lineWidth = Math.max(4, Math.min(12, rc.pxPerInch * 0.42));
  ctx.strokeStyle = "rgba(8, 6, 4, 0.52)";
  ctx.stroke();
  if (rc.pxPerInch < 10) { ctx.restore(); return; }

  const seamIds = seamFlags.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  const edgeMid = (idx: number): Point2D => ({ x: (pts[idx].x + pts[(idx + 1) % n].x) * 0.5, y: (pts[idx].y + pts[(idx + 1) % n].y) * 0.5 });
  const lineSeg = (ax: number, ay: number, bx: number, by: number): void => {
    const sa = rc.worldToScreen(ax, ay), sb = rc.worldToScreen(bx, by);
    ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y);
  };
  const strokeWood = (color: string, inchScale: number, minPx: number): void => {
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(minPx, rc.pxPerInch * inchScale); ctx.stroke();
  };
  const isHubDeck = piece.tags.includes("firebay_hub") || seamIds.length >= 3 || (n >= 7 && seamIds.length >= 2) || (n >= 10 && seamIds.length === 0);

  if (isHubDeck) {
    const c = polygonCentroid(pts), r = Math.max(0.55, Math.min(0.9, distanceToPolygonEdges(c, pts) - 0.36));
    let ux = 1, uy = 0;
    if (seamIds.length > 0) {
      const s0 = seamIds[0], eDx = pts[(s0 + 1) % n].x - pts[s0].x, eDy = pts[(s0 + 1) % n].y - pts[s0].y, eLen = Math.hypot(eDx, eDy) || 1;
      ux = -eDy / eLen; uy = eDx / eLen;
    }
    const nx = -uy, ny = ux;
    ctx.beginPath();
    for (const off of [-0.62 * r, 0, 0.62 * r]) lineSeg(c.x + ux * off - nx * r, c.y + uy * off - ny * r, c.x + ux * off + nx * r, c.y + uy * off + ny * r);
    strokeWood("rgba(98, 73, 47, 0.34)", 0.08, 1.1);
    ctx.beginPath();
    for (let k = -2; k <= 2; k++) { const off = (k / 2.3) * r; lineSeg(c.x - ux * r + nx * off, c.y - uy * r + ny * off, c.x + ux * r + nx * off, c.y + uy * r + ny * off); }
    strokeWood("rgba(142, 109, 73, 0.38)", 0.1, 1.2);
  } else {
    let spineA: Point2D | null = null, spineB: Point2D | null = null, trimA = 0.28, trimB = 0.28;
    if (seamIds.length === 2) { spineA = edgeMid(seamIds[0]); spineB = edgeMid(seamIds[1]); trimA = trimB = 0.08; }
    else if (seamIds.length === 1 && n % 2 === 0) { spineA = edgeMid(seamIds[0]); spineB = edgeMid((seamIds[0] + n / 2) % n); trimA = 0.08; }
    else if (n === 4) {
      const d02 = distance2D(pts[0], pts[1]) + distance2D(pts[2], pts[3]), d13 = distance2D(pts[1], pts[2]) + distance2D(pts[3], pts[0]);
      spineA = d02 >= d13 ? edgeMid(3) : edgeMid(0); spineB = d02 >= d13 ? edgeMid(1) : edgeMid(2);
    }
    if (spineA && spineB) {
      const dx = spineB.x - spineA.x, dy = spineB.y - spineA.y, len = Math.hypot(dx, dy);
      if (len > trimA + trimB + 0.35) {
        const ux = dx / len, uy = dy / len, nx = -uy, ny = ux, usable = len - trimA - trimB, slats = Math.max(2, Math.round(usable / 0.42));
        ctx.beginPath();
        for (const sOff of [-0.33, 0.33]) lineSeg(spineA.x + ux * trimA + nx * sOff, spineA.y + uy * trimA + ny * sOff, spineB.x - ux * trimB + nx * sOff, spineB.y - uy * trimB + ny * sOff);
        strokeWood("rgba(98, 73, 47, 0.35)", 0.075, 1.1);
        ctx.beginPath();
        for (let s = 0; s < slats; s++) {
          const d = trimA + ((s + 0.5) / slats) * usable, cx = spineA.x + ux * d, cy = spineA.y + uy * d;
          lineSeg(cx - nx * 0.54, cy - ny * 0.54, cx + nx * 0.54, cy + ny * 0.54);
        }
        strokeWood("rgba(142, 109, 73, 0.38)", 0.095, 1.2);
      }
    }
  }
  ctx.restore();
}

export function strokePolygonSkippingBreaches(rc: CanvasRenderContext, 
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
      const sp = rc.worldToScreen(wx, wy);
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

export function computeOuterMarginScreenCenter(rc: CanvasRenderContext, 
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
    const sc = rc.worldToScreen(centroid.x, centroid.y);
    return { cx: sc.x, cy: sc.y };
  }
  const anchorWX = Math.max(
    minWX,
    Math.min(maxWX, (minWX + maxWX) * 0.5 * 0.7 + centroid.x * 0.3)
  );
  const southSc = rc.worldToScreen(anchorWX, minWY);
  const northSc = rc.worldToScreen(anchorWX, maxWY);
  return computeOuterMarginNameplateBox({
    anchorScreenX: southSc.x,
    southScreenY: southSc.y,
    northScreenY: northSc.y,
    minWorldY: minWY,
    boxHeightPx: boxH,
    viewportHeightPx: rc.cssHeight,
  });
}

export function doesScreenBoxOverlapAnyActiveUnit(rc: CanvasRenderContext, 
  boxLeft: number,
  boxRight: number,
  boxTop: number,
  boxBottom: number
): boolean {
  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
  for (const profile of [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ]) {
    const u = state.units[profile.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const sc = rc.worldToScreen(u.x, u.y);
    const { rx, ry } = getBaseRadiiInches(profile.base);
    const rPx = Math.max(rx, ry) * rc.pxPerInch + 12;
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

export function drawTerrainSubPartDetail(rc: CanvasRenderContext, 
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
      const a = rc.worldToScreen(
        rA0.x + (rA1.x - rA0.x) * t,
        rA0.y + (rA1.y - rA0.y) * t
      );
      const b = rc.worldToScreen(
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
    const sA = rc.worldToScreen(mA.x, mA.y);
    const sB = rc.worldToScreen(mB.x, mB.y);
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

export function computeFloorBadgeInwardDirections(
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

export function computePieceScreenAxes(rc: CanvasRenderContext, piece: TerrainPiece): {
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
  const sa = rc.worldToScreen(bestA.x, bestA.y);
  const sb = rc.worldToScreen(bestB.x, bestB.y);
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

export function drawCompoundTerrainGroupBadges(rc: CanvasRenderContext, 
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

  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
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
    const sc = rc.worldToScreen(u.x, u.y);
    const { rx, ry } = getBaseRadiiInches(profile.base);
    const rPx = Math.max(rx, ry) * rc.pxPerInch + 12;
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
    const southSc = rc.worldToScreen(anchorWX, minWY);
    const northSc = rc.worldToScreen(anchorWX, maxWY);
    let cy = southSc.y + boxH * 0.5 + 7;
    if (minWY < 2.2 || cy + boxH * 0.5 > rc.cssHeight - 16) {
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

export function drawXRayElevationOverlay(rc: CanvasRenderContext, 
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
      const sp = rc.worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    });
    ctx.closePath();
    ctx.fillStyle = fillTint;
    ctx.fill();
    ctx.strokeStyle = strokeTint;
    ctx.lineWidth = 1.8;
    const trenchSeams = isTrenchChannelPiece(piece) ? findTrenchSeamEdgeFlags(piece, terrain) : null;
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
    ctx.strokeStyle = "rgba(251, 113, 133, 0.92)";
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
        const sp = rc.worldToScreen(pt.x, pt.y);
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
        pointInPolygon(rc.screenToWorld(cand.x, cand.y), piece.points),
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

export function drawXRayHudBanner(rc: CanvasRenderContext, ctx: CanvasRenderingContext2D): void {
  const text =
    '👁 X-RAY ELEVATION [Tab / Hold V]  •  Teal: +3"  •  Violet: +6"  •  ⇈ Open Climb  •  🧗 Sheer  •  Coral: 1" Ledge';
  ctx.save();
  ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
  const w = Math.min(rc.cssWidth - 28, ctx.measureText(text).width + 22);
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

export function getTerrainVisualStyle(piece: TerrainPiece): {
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

export function isLadderTerrainPiece(p: TerrainPiece): boolean {
  return (
    p.partRole === "ladder" ||
    p.tags.includes("ladder") ||
    p.tags.includes("stairs") ||
    p.tags.includes("ramp") ||
    p.tags.includes("climb_device")
  );
}

export function isWalkableXRayDeckPiece(p: TerrainPiece): boolean {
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
