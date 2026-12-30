import {
  computeUnitCoverHugContacts,
  distance2D,
  distanceToPolygonEdges,
  extractUnifiedTerrainOutlinePolygons,
  getBaseRadiiInches,
  isUnitNonBlocking,
  isUnitUnderOverhangingDeck,
  pointInPolygon,
  polygonCentroid,
} from "../../geometry";
import type {
  CanvasLabelMode,
  MatchState,
  Point2D,
  ScenarioCanvasOverlaySpec,
  ScenarioMarker,
  Side,
  StatusFlagDef,
  TerrainPiece,
} from "../../types";
import {
  type CanvasRenderContext,
  drawPillLabel,
  roundRectPath,
  formatSignedInches,
  isFloorElevationPillCandidate,
  selectRepresentativeFloorPillIds,
  computeFloorPillWorldAnchor,
  computeDeploymentZonePillWorldAnchor,
  findConnectedUpperDeckFloorZ,
  computeMaxPolygonEdgeLength,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
  formatObjectiveMedallionText,
} from "../canvasTypes";
import {
  LOS_AND_RING_THEME,
  OBJECTIVE_RETICLE_THEME,
  SCENARIO_TONE_STYLES,
  SIDE_TOKEN_THEME,
  XRAY_ELEVATION_THEME,
} from "../canvasTheme";
import {
  classifyMultiFloorAperturePiece,
  computeFloorBadgeInwardDirections,
  computePieceScreenAxes,
  isLadderTerrainPiece,
  isWalkableRampPiece,
} from "../terrainClassifiers";
import { drawMiniShieldPip } from "../drawUnits";
import {
  collectDeployedUnitScreenRects,
  getFrameActiveUnitScreenRects,
  getFrameDzGuideLabelRects,
  getFrameOverlayPillRects,
  getFrameUnitScreenRects,
  makeCenteredScreenRect,
  placeDeploymentZonePill,
  placeTerrainElevationPill,
  placeViewportClampedAuraRimBadge,
  placeViewportClampedFloatingPill,
  registerFrameDzGuideLabelRect,
  registerFrameOverlayPillRect,
  screenRectsOverlap,
  type ScreenRect,
} from "../labelDecollision";

function formatShortWarbandOwnerLabel(rawName: string): string {
  return rawName
    .replace(/\s*\(\s*\d+\s*D[^)]*\)\s*$/i, "")
    .trim();
}

export function formatDeploymentZonePillLabel(
  dz: { side: Side; label: string },
  state: MatchState
): string {
  const phase = state.scenarioState?.phase;
  if (
    !state.matchConfig ||
    (phase !== "terrain_review" &&
      phase !== "deployment_rolloff" &&
      phase !== "deployment")
  ) {
    return dz.label;
  }
  const dirIcon = dz.side === "south" ? "▼" : "▲";
  const owner = formatShortWarbandOwnerLabel(state.rosters[dz.side].name);
  const ctrl =
    state.matchConfig.controllers?.[dz.side] === "ai" ? "Bot" : "Human";
  if (!owner) return `${dirIcon} ${dz.label} (${ctrl})`;
  return `${dirIcon} ${dz.label} • ${owner} (${ctrl})`;
}

/**
 * In `Clean` label mode, caps compound-ruin aperture micro-pills (`DOOR`, `WIN`, `BREACH`)
 * to at most `maxPerUnit` (`3`) when dense aperture badges cluster within `radiusInches` (`2.5"`)
 * of an occupied Objective unit so unit tokens and status pills remain cleanly readable.
 * Returns a Set of suppressed TerrainPiece IDs.
 */
export function collectCleanModeSuppressedObjectiveApertureIds(
  terrain: readonly TerrainPiece[],
  state: MatchState,
  labelMode: CanvasLabelMode,
  opts?: {
    maxPerUnit?: number;
    radiusInches?: number;
    statusFlags?: readonly StatusFlagDef[];
  }
): Set<string> {
  const suppressed = new Set<string>();
  if (labelMode !== "clean" || terrain.length === 0) return suppressed;

  const maxPerUnit = opts?.maxPerUnit ?? 3;
  const radiusInches = opts?.radiusInches ?? 2.5;
  const statusFlags: readonly StatusFlagDef[] = opts?.statusFlags ?? [
    { id: "ooa", label: "OoA", nonBlocking: true },
  ];

  // 1. Identify Objective anchor points & objective terrain polygons
  const objectiveMarkers = state.scenarioMarkers.filter(
    (m) => m.kind === "objective"
  );
  const objectiveTerrain = terrain.filter(
    (t) => Boolean(t.objectiveId) && t.points.length >= 3
  );
  if (objectiveMarkers.length === 0 && objectiveTerrain.length === 0) {
    return suppressed;
  }

  // 2. Collect alive units occupying an Objective
  const occupiedObjectiveUnitPos: Point2D[] = [];
  for (const sideKey of ["south", "north"] as const) {
    for (const prof of state.rosters[sideKey].profiles) {
      const u = state.units[prof.id];
      if (!u || isUnitNonBlocking(u, statusFlags)) continue;
      const uPt: Point2D = { x: u.x, y: u.y };
      const nearObjMarker = objectiveMarkers.some(
        (m) => distance2D(uPt, { x: m.x, y: m.y }) <= 3.5
      );
      const nearObjTerrain =
        !nearObjMarker &&
        objectiveTerrain.some(
          (t) =>
            pointInPolygon(uPt, t.points) ||
            distanceToPolygonEdges(uPt, t.points) <= 1.0
        );
      if (nearObjMarker || nearObjTerrain) {
        occupiedObjectiveUnitPos.push(uPt);
      }
    }
  }
  if (occupiedObjectiveUnitPos.length === 0) return suppressed;

  // 3. Identify visible compound aperture pieces (`DOOR`, `WIN`, `BREACH`)
  const aperturePieces: Array<{
    piece: TerrainPiece;
    centroid: Point2D;
    priority: number;
  }> = [];
  for (const piece of terrain) {
    if (piece.points.length < 3 || !piece.compoundId) continue;
    const ap = classifyMultiFloorAperturePiece(piece, terrain);
    if (!ap || ap.isSecondaryHiddenPart) continue;
    const priority =
      ap.kind === "breach_both" ? 0 : ap.kind === "door_ground" ? 1 : 2;
    aperturePieces.push({
      piece,
      centroid: polygonCentroid(piece.points),
      priority,
    });
  }
  if (aperturePieces.length <= maxPerUnit) return suppressed;

  // 4. For each occupied Objective unit, cap nearby aperture badges to `maxPerUnit`
  for (const uPt of occupiedObjectiveUnitPos) {
    const nearby: Array<{
      pieceId: string;
      dist: number;
      priority: number;
    }> = [];
    for (const entry of aperturePieces) {
      const d = Math.min(
        distance2D(uPt, entry.centroid),
        distanceToPolygonEdges(uPt, entry.piece.points)
      );
      if (d <= radiusInches + 1e-4) {
        nearby.push({
          pieceId: entry.piece.id,
          dist: d,
          priority: entry.priority,
        });
      }
    }
    if (nearby.length <= maxPerUnit) continue;
    // Keep up to `maxPerUnit` badges: prioritize BREACH/DOOR over WIN and keep pills slightly further from token center so the token itself stays unobstructed
    nearby.sort(
      (a, b) =>
        a.priority - b.priority ||
        b.dist - a.dist ||
        a.pieceId.localeCompare(b.pieceId)
    );
    for (let i = maxPerUnit; i < nearby.length; i++) {
      suppressed.add(nearby[i].pieceId);
    }
  }

  return suppressed;
}

export function resolveFrameObjectiveMedallions(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  state: MatchState,
  scenarioOverlay: ScenarioCanvasOverlaySpec | null,
  frameBadgeBoxes: ScreenBadgeBox[]
): Map<string, Point2D> {
  const resolvedObjectiveMedallions = new Map<string, Point2D>();

  ctx.save();
  ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
  if (scenarioOverlay) {
    const discRadiusPx = Math.max(10, 0.58 * rc.pxPerInch);
    for (const obj of scenarioOverlay.objectives) {
      const sp = rc.worldToScreen(obj.center.x, obj.center.y);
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
    const sp = rc.worldToScreen(marker.x, marker.y);
    const radiusPx = Math.max(10, Math.min(20, 0.55 * rc.pxPerInch));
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
  return resolvedObjectiveMedallions;
}

export function drawDeploymentZonePills(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  state: MatchState,
  selectedDzId: string | null,
  hoveredDzId: string | null,
  frameBadgeBoxes: ScreenBadgeBox[]
): Map<string, Point2D> {
  const resolvedCenters = new Map<string, Point2D>();
  if (state.deploymentZones.length === 0) return resolvedCenters;

  const activeUnitRects =
    state === rc.store.getState()
      ? getFrameActiveUnitScreenRects(rc)
      : collectDeployedUnitScreenRects(rc, state, {
          excludeOoA: true,
          ringPadPx: 6,
        });
  const guideLabelRects = getFrameDzGuideLabelRects(rc);

  const markerObstacleRects: ScreenRect[] = [];
  for (const marker of state.scenarioMarkers) {
    if (marker.carriedByUnitId && state.units[marker.carriedByUnitId]) continue;
    const sp = rc.worldToScreen(marker.x, marker.y);
    const radiusPx = Math.max(10, 0.58 * rc.pxPerInch) + 6;
    markerObstacleRects.push(
      makeCenteredScreenRect(sp.x, sp.y, radiusPx * 2, radiusPx * 2, {
        kind: "marker",
        id: marker.id,
      })
    );
  }

  const boardTopLeft = rc.worldToScreen(0, state.board.height);
  const boardBottomRight = rc.worldToScreen(state.board.width, 0);
  const boardLeftScreen = Math.min(boardTopLeft.x, boardBottomRight.x);
  const boardRightScreen = Math.max(boardTopLeft.x, boardBottomRight.x);
  const boardTopScreen = Math.min(boardTopLeft.y, boardBottomRight.y);
  const boardBottomScreen = Math.max(boardTopLeft.y, boardBottomRight.y);

  ctx.save();
  ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
  for (const dz of state.deploymentZones) {
    if (dz.points.length < 3) continue;
    const isSouth = dz.side === "south";
    const isSelected = selectedDzId === dz.id;
    const isHovered = hoveredDzId === dz.id;

    const rawWorldAnchor = computeDeploymentZonePillWorldAnchor(
      dz,
      state.board,
      state.terrain
    );
    let minDzY = Number.POSITIVE_INFINITY;
    let maxDzY = Number.NEGATIVE_INFINITY;
    let polyMinScreenX = Number.POSITIVE_INFINITY;
    let polyMaxScreenX = Number.NEGATIVE_INFINITY;
    let polyMinScreenY = Number.POSITIVE_INFINITY;
    let polyMaxScreenY = Number.NEGATIVE_INFINITY;
    for (const pt of dz.points) {
      if (pt.y < minDzY) minDzY = pt.y;
      if (pt.y > maxDzY) maxDzY = pt.y;
      const sp = rc.worldToScreen(pt.x, pt.y);
      if (sp.x < polyMinScreenX) polyMinScreenX = sp.x;
      if (sp.x > polyMaxScreenX) polyMaxScreenX = sp.x;
      if (sp.y < polyMinScreenY) polyMinScreenY = sp.y;
      if (sp.y > polyMaxScreenY) polyMaxScreenY = sp.y;
    }

    const rimInsetInches = 1.0;
    const targetRimY = isSouth
      ? Math.max(rawWorldAnchor.y, rimInsetInches)
      : Math.min(rawWorldAnchor.y, state.board.height - rimInsetInches);
    const worldAnchor: Point2D =
      maxDzY - minDzY >= 1.5
        ? {
            x: rawWorldAnchor.x,
            y: Math.max(minDzY + 0.55, Math.min(maxDzY - 0.55, targetRimY)),
          }
        : rawWorldAnchor;

    const pillLabelText = formatDeploymentZonePillLabel(dz, state);
    const rawSc = rc.worldToScreen(worldAnchor.x, worldAnchor.y);
    const pw = ctx.measureText(pillLabelText).width + 20;
    const ph = 22;
    const minScreenY = ph * 0.5 + 10;
    const maxScreenY = Math.max(minScreenY, rc.cssHeight - (ph * 0.5 + 10));
    const dzVisibleVertically =
      polyMaxScreenY >= 0 && polyMinScreenY <= rc.cssHeight;
    const clampScreenY = (sy: number): number =>
      dzVisibleVertically ? Math.max(minScreenY, Math.min(maxScreenY, sy)) : sy;

    // Keep DZ pills strictly inside the DZ screen strip, never crossing `y = board.height` or `y = 0"`
    // into board-edge ruler ticks / compass headers or past the inner DZ boundary line.
    const rulerClearancePad = 4;
    const lineClearancePad = 4;
    const dzTopScreen = Math.max(polyMinScreenY, boardTopScreen);
    const dzBottomScreen = Math.min(polyMaxScreenY, boardBottomScreen);
    const rawBandMinY =
      dzTopScreen + ph * 0.5 + (isSouth ? lineClearancePad : rulerClearancePad);
    const rawBandMaxY =
      dzBottomScreen - ph * 0.5 - (isSouth ? rulerClearancePad : lineClearancePad);

    let bandMinY = dzVisibleVertically
      ? Math.max(rawBandMinY, minScreenY)
      : rawBandMinY;
    let bandMaxY = dzVisibleVertically
      ? Math.min(rawBandMaxY, maxScreenY)
      : rawBandMaxY;
    if (bandMinY > bandMaxY) {
      const midY = clampScreenY((dzTopScreen + dzBottomScreen) * 0.5);
      bandMinY = midY;
      bandMaxY = midY;
    }

    const horizontalEdgePad = 12;
    let bandMinX =
      Math.max(boardLeftScreen, polyMinScreenX) + horizontalEdgePad + pw * 0.5;
    let bandMaxX =
      Math.min(boardRightScreen, polyMaxScreenX) - horizontalEdgePad - pw * 0.5;
    if (bandMinX > bandMaxX) {
      const midX = (polyMinScreenX + polyMaxScreenX) * 0.5;
      bandMinX = midX;
      bandMaxX = midX;
    }

    const sc: Point2D = {
      x: Math.max(bandMinX, Math.min(bandMaxX, rawSc.x)),
      y: Math.max(bandMinY, Math.min(bandMaxY, clampScreenY(rawSc.y))),
    };

    const occupiedRects: ScreenRect[] = [
      ...activeUnitRects,
      ...markerObstacleRects,
      ...guideLabelRects,
      ...frameBadgeBoxes.map((b) => ({
        minX: b.minX,
        maxX: b.maxX,
        minY: b.minY,
        maxY: b.maxY,
        kind: "badge" as const,
        text: b.text,
      })),
    ];

    const isInDzPolygon = (cand: Point2D): boolean => {
      const wPt = rc.screenToWorld(cand.x, cand.y);
      return (
        pointInPolygon(wPt, dz.points) ||
        distanceToPolygonEdges(wPt, dz.points) <= 0.55
      );
    };

    const placedRes = placeDeploymentZonePill({
      anchor: sc,
      width: pw,
      height: ph,
      side: dz.side,
      bandMinY,
      bandMaxY,
      bandMinX,
      bandMaxX,
      occupiedRects,
      gapPx: 4,
      isInDzPolygon,
      isValidCandidate: (cand) => {
        if (!isInDzPolygon(cand)) return false;
        const wPt = rc.screenToWorld(cand.x, cand.y);
        for (const piece of state.terrain) {
          if (piece.points.length < 3) continue;
          if (pointInPolygon(wPt, piece.points)) return false;
        }
        return true;
      },
      meta: { kind: "dz_pill", id: dz.id, text: pillLabelText },
    });

    frameBadgeBoxes.push({
      minX: placedRes.rect.minX,
      maxX: placedRes.rect.maxX,
      minY: placedRes.rect.minY,
      maxY: placedRes.rect.maxY,
      text: pillLabelText,
    });

    const placed: Point2D = {
      x: placedRes.x,
      y: placedRes.y,
    };

    resolvedCenters.set(dz.id, placed);

    const sideTheme = isSouth ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
    drawPillLabel(
      ctx,
      placed.x,
      placed.y,
      pillLabelText,
      sideTheme.dzPillBg,
      isSelected
        ? SIDE_TOKEN_THEME.selectedBrass
        : isHovered
        ? SIDE_TOKEN_THEME.hoveredBrass
        : sideTheme.dzPillBorder,
      "#f1ede2"
    );
  }
  ctx.restore();
  return resolvedCenters;
}

export function drawNormalTerrainMicroBadges(rc: CanvasRenderContext, 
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
  sharedPlacedBoxes?: ScreenBadgeBox[],
  unitScreenRects?: readonly ScreenRect[]
): void {
  if (terrain.length === 0 || rc.pxPerInch < 12) return;
  const resolvedUnitRects = unitScreenRects ?? getFrameUnitScreenRects(rc);

  const SPOTLIGHT_RADIUS_INCHES = 6.5;
  const isZoomedIn = rc.pxPerInch >= 28;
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
  const suppressedObjectiveApertureIds =
    labelMode === "clean"
      ? collectCleanModeSuppressedObjectiveApertureIds(
          terrain,
          rc.store.getState(),
          labelMode,
          { statusFlags: rc.store.getRuleset().statusFlags }
        )
      : new Set<string>();

  // Sub-Pass 1: Primary Platform Floor Elevation Pills (`Z +2.5"`, `Z +3"`) anchor FIRST
  // inside their walkable polygon, avoiding top-priority unit rects (`[CODE]` / OoA) and prior terrain pills.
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
        ? XRAY_ELEVATION_THEME.sunken.badgeFg
        : piece.floorZ > 3.5
        ? XRAY_ELEVATION_THEME.highElevated.microBadgeFg
        : XRAY_ELEVATION_THEME.midElevated.microBadgeFg;
    const border =
      piece.floorZ < -0.1
        ? XRAY_ELEVATION_THEME.sunken.strokeTint
        : piece.floorZ > 3.5
        ? XRAY_ELEVATION_THEME.highElevated.strokeTint
        : XRAY_ELEVATION_THEME.midElevated.strokeTint;

    const worldAnchor = computeFloorPillWorldAnchor(piece, terrain);
    const sc = rc.worldToScreen(worldAnchor.x, worldAnchor.y);
    const { normalDir, tangentDir } = computeFloorBadgeInwardDirections(
      sc,
      placedBoxes
    );
    const polyScreen = piece.points.map((pt) => rc.worldToScreen(pt.x, pt.y));

    ctx.save();
    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(tag).width + 8;
    const th = 13;
    const placed = placeTerrainElevationPill({
      anchor: sc,
      width: tw,
      height: th,
      polygonScreen: polyScreen,
      occupiedRects: placedBoxes,
      unitRects: resolvedUnitRects,
      normalDir,
      tangentDir,
      gapPx: 3,
      meta: { kind: "terrain_elev", id: piece.id, text: tag },
    });

    if (placed.dimmed) {
      ctx.globalAlpha *= placed.alpha;
    }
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
    if (!placed.collidedFallback) {
      placedBoxes.push(placed.rect);
    }
    ctx.restore();
  }

  // Sub-Pass 2: Compound Ramp (`⇈ RAMP →+3"`), Ladder (`⇈ LADDER`) & Aperture (`BREACH`, `DOOR`, `WIN`) Pills
  // Test against top-priority unit rects AND already-placed terrain pills, offsetting cleanly along the ramp/wall axis.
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

    if (!highlighted && suppressedObjectiveApertureIds.has(piece.id)) {
      continue;
    }

    const isWalkableRamp = isWalkableRampPiece(piece);
    const isLadder =
      !isWalkableRamp &&
      (piece.partRole === "ladder" ||
        piece.tags.includes("ladder") ||
        piece.tags.includes("stairs") ||
        piece.tags.includes("ramp") ||
        piece.tags.includes("climb_device"));
    const aperture = classifyMultiFloorAperturePiece(piece, terrain);

    let tag: string | null = null;
    let fg = "#fde68a";
    let border = "rgba(212, 168, 67, 0.8)";

    if (isWalkableRamp) {
      const upperZ = findConnectedUpperDeckFloorZ(piece, terrain);
      tag =
        rc.pxPerInch >= 16
          ? upperZ !== null
            ? `⇈ RAMP →${formatSignedInches(upperZ)}`
            : "⇈ RAMP"
          : "⇈";
      fg = "#fde68a";
      border = "#d99b38";
    } else if (isLadder) {
      const upperZ = findConnectedUpperDeckFloorZ(piece, terrain);
      if (piece.floorZ > 0.1 && upperZ !== null) {
        tag =
          rc.pxPerInch >= 16
            ? `⇈ ${formatSignedInches(piece.floorZ)}→${formatSignedInches(upperZ)}`
            : "⇈";
      } else {
        tag = rc.pxPerInch >= 16 ? "⇈ LADDER" : "⇈";
      }
      fg = "#a7f3d0";
      border = "#34d399";
    } else if (aperture && !aperture.isSecondaryHiddenPart) {
      const maxEdge = computeMaxPolygonEdgeLength(piece.points);
      if (highlighted || (rc.pxPerInch >= 13 && maxEdge >= 0.95)) {
        tag = aperture.pillText;
        fg = aperture.fgColor;
        border = aperture.borderColor;
      }
    }

    if (!tag) continue;

    const c = polygonCentroid(piece.points);
    const sc = rc.worldToScreen(c.x, c.y);

    // Deduplicate identical pill text at virtually the same seam location
    const isNearDuplicate = placedBoxes.some((b) => {
      if (b.text !== tag) return false;
      const bcx = (b.minX + b.maxX) * 0.5;
      const bcy = (b.minY + b.maxY) * 0.5;
      return Math.hypot(bcx - sc.x, bcy - sc.y) <= 18;
    });
    if (isNearDuplicate) continue;

    const axes = computePieceScreenAxes(rc, piece);
    const polyScreen = piece.points.map((pt) => rc.worldToScreen(pt.x, pt.y));
    ctx.save();
    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(tag).width + 8;
    const th = 13;
    const placed = placeTerrainElevationPill({
      anchor: sc,
      width: tw,
      height: th,
      polygonScreen: polyScreen,
      occupiedRects: placedBoxes,
      unitRects: resolvedUnitRects,
      tangentDir: axes.tangentDir,
      normalDir: axes.normalDir,
      outsideTolerancePx: Math.max(8, 0.45 * rc.pxPerInch),
      gapPx: 3,
      meta: {
        kind: isWalkableRamp ? "terrain_ramp" : "terrain_aperture",
        id: piece.id,
        text: tag,
      },
    });
    if (!placed.collidedFallback || placed.dimmed) {
      if (placed.dimmed) {
        ctx.globalAlpha *= placed.alpha;
      }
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
      placedBoxes.push(placed.rect);
    }
    ctx.restore();
  }
}

/**
 * Draws an elevation-layered, translucent hollow Objective `( + )` floor reticle at `objFloorZ`.
 * Styled wide enough (`>= 0.72"` radius) so the outer target ring and 4 cardinal crosshair ticks
 * stay crisp around a narrow central structural pillar, while walls/pillars/upper lofts drawn in
 * higher elevation tiers naturally sit on top of its center.
 */
export function drawObjectiveFloorReticle(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  marker: ScenarioMarker,
  isSelected: boolean,
  isHovered: boolean,
  opts?: { controlledByOverride?: Side | "neutral" | "contested" }
): void {
  const sp = rc.worldToScreen(marker.x, marker.y);
  const ringRadiusPx = Math.max(13, 0.72 * rc.pxPerInch);
  const ctrl = opts?.controlledByOverride ?? marker.controlledBy;
  const tone =
    ctrl === "south"
      ? OBJECTIVE_RETICLE_THEME.south
      : ctrl === "north"
      ? OBJECTIVE_RETICLE_THEME.north
      : ctrl === "contested"
      ? OBJECTIVE_RETICLE_THEME.contested
      : OBJECTIVE_RETICLE_THEME.neutral;

  ctx.save();
  ctx.translate(sp.x, sp.y);

  if (isSelected || isHovered) {
    ctx.beginPath();
    ctx.arc(0, 0, ringRadiusPx + 5.5, 0, Math.PI * 2);
    ctx.strokeStyle = isSelected
      ? OBJECTIVE_RETICLE_THEME.selectedHalo
      : OBJECTIVE_RETICLE_THEME.hoverHalo;
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  // Subtle translucent floor wash (never an opaque dark medallion)
  ctx.beginPath();
  ctx.arc(0, 0, ringRadiusPx, 0, Math.PI * 2);
  ctx.fillStyle = tone.ringWash;
  ctx.fill();

  // Dark obsidian contrast casing behind outer hollow target ring & 4 outer crosshair ticks
  const tickIn = ringRadiusPx + 1.5;
  const tickOut = ringRadiusPx + 6.5;
  ctx.lineCap = "round";
  ctx.strokeStyle = OBJECTIVE_RETICLE_THEME.obsidianHalo;
  ctx.lineWidth = 4.0;
  ctx.beginPath();
  ctx.arc(0, 0, ringRadiusPx, 0, Math.PI * 2);
  ctx.stroke();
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

  // Foreground hollow target ring & outer crosshair ticks
  ctx.strokeStyle = tone.ringStroke;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(0, 0, ringRadiusPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1.8;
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

  // Inner subtle dashed guide ring
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.arc(0, 0, ringRadiusPx * 0.56, 0, Math.PI * 2);
  ctx.strokeStyle = tone.innerRingStroke;
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp hollow-center crosshair `+` (naturally occluded beneath any central blocking pillar)
  const crossR = Math.max(4, ringRadiusPx * 0.36);
  ctx.strokeStyle = OBJECTIVE_RETICLE_THEME.obsidianHalo;
  ctx.lineWidth = 3.0;
  ctx.beginPath();
  ctx.moveTo(-crossR, 0);
  ctx.lineTo(crossR, 0);
  ctx.moveTo(0, -crossR);
  ctx.lineTo(0, crossR);
  ctx.stroke();

  ctx.strokeStyle = tone.crosshairStroke;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-crossR, 0);
  ctx.lineTo(crossR, 0);
  ctx.moveTo(0, -crossR);
  ctx.lineTo(0, crossR);
  ctx.stroke();

  ctx.restore();
}

export function drawScenarioMarker(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  marker: ScenarioMarker,
  isSelected: boolean,
  isHovered: boolean,
  handledByScenarioOverlay = false,
  resolvedMedallionScreen?: Point2D,
  opts?: { skipObjectiveFloorReticle?: boolean }
): void {
  const sp = rc.worldToScreen(marker.x, marker.y);
  const radiusPx = Math.max(10, 0.58 * rc.pxPerInch);

  const rimColor =
    marker.controlledBy === "south"
      ? SIDE_TOKEN_THEME.south.markerRim
      : marker.controlledBy === "north"
      ? SIDE_TOKEN_THEME.north.markerRim
      : "#e0b44c";

  if (marker.kind === "objective") {
    if (!opts?.skipObjectiveFloorReticle) {
      drawObjectiveFloorReticle(rc, ctx, marker, isSelected, isHovered);
    }
    if (!handledByScenarioOverlay) {
      ctx.save();
      ctx.translate(sp.x, sp.y);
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
        : Math.max(13, 0.72 * rc.pxPerInch) + 11;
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
      ctx.restore();
    }
    return;
  }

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

  ctx.fillStyle = "#f7eed7";
  ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(marker.label, 0, 0.5);

  if (marker.z !== 0) {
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

export function drawScenarioOverlayUnderlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  overlay: ScenarioCanvasOverlaySpec,
  frameBadgeBoxes?: ScreenBadgeBox[]
): void {
  ctx.save();

  // 0. Rules-Agnostic Legal Placement Zone (e.g. Pre-Deploy Supply Cache Available Area & Contour)
  if (overlay.legalPlacementZone) {
    const lz = overlay.legalPlacementZone;
    const isAmber = lz.tone === "amber";
    const fillStyle = isAmber
      ? "rgba(245, 158, 11, 0.12)"
      : "rgba(52, 211, 153, 0.12)";
    const strokeStyle = isAmber
      ? "rgba(251, 191, 36, 0.88)"
      : "rgba(52, 211, 153, 0.88)";

    ctx.save();
    ctx.fillStyle = fillStyle;
    for (const r of lz.fillRects) {
      const pTopLeft = rc.worldToScreen(r.x, r.y + r.h);
      const pBotRight = rc.worldToScreen(r.x + r.w, r.y);
      const sx = Math.min(pTopLeft.x, pBotRight.x);
      const sy = Math.min(pTopLeft.y, pBotRight.y);
      const sw = Math.abs(pBotRight.x - pTopLeft.x);
      const sh = Math.abs(pBotRight.y - pTopLeft.y);
      if (sw > 0.25 && sh > 0.25) {
        ctx.fillRect(sx, sy, sw + 0.5, sh + 0.5);
      }
    }

    if (lz.contourSegments.length > 0) {
      ctx.beginPath();
      for (const seg of lz.contourSegments) {
        const a = rc.worldToScreen(seg.p1.x, seg.p1.y);
        const b = rc.worldToScreen(seg.p2.x, seg.p2.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.lineCap = "round";
      ctx.strokeStyle = "rgba(8, 12, 16, 0.52)";
      ctx.lineWidth = 3.4;
      ctx.stroke();

      ctx.setLineDash([7, 4]);
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1.9;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 1. Deployment +6" Infiltrator Guide Lines (viewport-clamped & de-collided)
  const activeUnitRects = getFrameActiveUnitScreenRects(rc);
  const guideOccupied: ScreenRect[] = [
    ...activeUnitRects,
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

  for (const line of overlay.guideLines) {
    const a = rc.worldToScreen(line.p1.x, line.p1.y);
    const b = rc.worldToScreen(line.p2.x, line.p2.y);
    const isSouth = line.side === "south";
    const sideTheme = isSouth ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
    const stroke = sideTheme.guideStroke;

    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const defaultMidX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5 + (isSouth ? -10 : 10);
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(line.label).width;
    const pw = tw + 14;
    const ph = 16;

    const lineMinX = Math.min(a.x, b.x) + pw * 0.5 + 12;
    const lineMaxX = Math.max(a.x, b.x) - pw * 0.5 - 12;
    const clampGuideX = (x: number): number =>
      lineMinX <= lineMaxX ? Math.max(lineMinX, Math.min(lineMaxX, x)) : defaultMidX;

    let midX = clampGuideX(defaultMidX);
    let bestGuideY = midY;
    let foundClean = false;
    for (const dx of [0, -70, 70, -140, 140, -210, 210, -280, 280]) {
      const candX = clampGuideX(defaultMidX + dx);
      const candRect = makeCenteredScreenRect(candX, midY, pw, ph, {
        kind: "dz_guide",
        text: line.label,
      });
      if (
        candRect.minX >= 8 &&
        candRect.maxX <= rc.cssWidth - 8 &&
        candRect.minY >= 8 &&
        candRect.maxY <= rc.cssHeight - 8 &&
        !guideOccupied.some((u) => screenRectsOverlap(candRect, u, 4))
      ) {
        midX = candX;
        foundClean = true;
        break;
      }
    }
    if (!foundClean) {
      const placed = placeViewportClampedFloatingPill({
        anchor: { x: midX, y: midY },
        pillWidth: pw,
        pillHeight: ph,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: guideOccupied,
        insetPx: 8,
        gapPx: 4,
        preferredNudgeY: isSouth ? "up" : "down",
        meta: { kind: "dz_guide", text: line.label },
      });
      midX = placed.x;
      bestGuideY = placed.y;
    }

    const guideRect = makeCenteredScreenRect(midX, bestGuideY, pw, ph, {
      kind: "dz_guide",
      text: line.label,
    });
    guideOccupied.push(guideRect);
    registerFrameDzGuideLabelRect(rc, guideRect);
    registerFrameOverlayPillRect(rc, guideRect);

    roundRectPath(ctx, midX - pw * 0.5, bestGuideY - ph * 0.5, pw, ph, 4);
    ctx.fillStyle = "rgba(12, 15, 19, 0.88)";
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = sideTheme.guideFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(line.label, midX, bestGuideY);
    ctx.restore();
  }

  // 1b. Turn-Start Reinforcements Segmented Outer DZ Edge Bands (Emerald Legal vs Dimmed/Hatched Red Blocked)
  if (overlay.reinforcementEdgeBands && overlay.reinforcementEdgeBands.length > 0) {
    ctx.save();
    for (const band of overlay.reinforcementEdgeBands) {
      const hasSegmented =
        (band.legalSegments && band.legalSegments.length > 0) ||
        (band.blockedSegments && band.blockedSegments.length > 0);
      if (hasSegmented) {
        // Blocked intervals first: dimmed red underlay + dashed red rail + diagonal hatch ticks
        for (const seg of band.blockedSegments ?? []) {
          const a = rc.worldToScreen(seg.p1.x, seg.p1.y);
          const b = rc.worldToScreen(seg.p2.x, seg.p2.y);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = "rgba(239, 68, 68, 0.22)";
          ctx.lineWidth = 10;
          ctx.lineCap = "butt";
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = "rgba(248, 113, 113, 0.78)";
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.setLineDash([]);

          // Short diagonal hatch ticks along the blocked segment
          const sdx = b.x - a.x;
          const sdy = b.y - a.y;
          const segPx = Math.hypot(sdx, sdy);
          if (segPx >= 10) {
            const ux = sdx / segPx;
            const uy = sdy / segPx;
            const nx = -uy;
            const ny = ux;
            ctx.beginPath();
            for (let d = 5; d < segPx - 3; d += 10) {
              const mx = a.x + ux * d;
              const my = a.y + uy * d;
              ctx.moveTo(mx - nx * 4 - ux * 2.5, my - ny * 4 - uy * 2.5);
              ctx.lineTo(mx + nx * 4 + ux * 2.5, my + ny * 4 + uy * 2.5);
            }
            ctx.strokeStyle = "rgba(248, 113, 113, 0.58)";
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
        }

        // Legal intervals on top: bright emerald glow + crisp rail
        for (const seg of band.legalSegments ?? []) {
          const a = rc.worldToScreen(seg.p1.x, seg.p1.y);
          const b = rc.worldToScreen(seg.p2.x, seg.p2.y);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = "rgba(52, 211, 153, 0.34)";
          ctx.lineWidth = 11;
          ctx.lineCap = "round";
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 3.4;
          ctx.stroke();
        }
      } else {
        for (const seg of band.segments) {
          const a = rc.worldToScreen(seg.p1.x, seg.p1.y);
          const b = rc.worldToScreen(seg.p2.x, seg.p2.y);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = "rgba(52, 211, 153, 0.30)";
          ctx.lineWidth = 10;
          ctx.lineCap = "round";
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 3.2;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // 1c. Rules-Agnostic Exclusion Discs (Anti-Infiltrator 16"/12", Reinforcement >8.0", Cache 6.0", Buffers)
  if (overlay.exclusionDiscs && overlay.exclusionDiscs.length > 0) {
    ctx.save();
    for (const disc of overlay.exclusionDiscs) {
      const sp = rc.worldToScreen(disc.center.x, disc.center.y);
      const rPx = Math.max(8, disc.radiusInches * rc.pxPerInch);
      let fill = "rgba(239, 68, 68, 0.055)";
      let stroke = "rgba(248, 113, 113, 0.80)";
      let dash: number[] = [7, 5];
      if (disc.tone === "scenario_buffer") {
        fill = "rgba(245, 158, 11, 0.045)";
        stroke = "rgba(251, 191, 36, 0.68)";
        dash = [5, 5];
      } else if (disc.tone === "marker_buffer") {
        fill = "rgba(248, 113, 113, 0.04)";
        stroke = "rgba(251, 191, 36, 0.72)";
        dash = [6, 4];
      } else if (disc.tone === "enemy_proximity") {
        fill = "rgba(239, 68, 68, 0.045)";
        stroke = "rgba(248, 113, 113, 0.76)";
        dash = [6, 4];
      }

      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();

      ctx.setLineDash(dash);
      ctx.lineWidth = disc.tone === "anti_infiltrator" ? 1.85 : 1.5;
      ctx.strokeStyle = stroke;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // 2. Polygon-True Objective Footprint Outlines around the Objective Buildings
  const terrainForOutlines = rc.store.getState().terrain;
  for (const obj of overlay.objectives) {
    let ringStroke = "rgba(212, 168, 67, 0.72)";
    let ringFill = "rgba(212, 168, 67, 0.045)";
    if (obj.highlighted) {
      ringStroke = "rgba(251, 191, 36, 0.98)";
      ringFill = "rgba(251, 191, 36, 0.18)";
    } else if (obj.controlledBy === "south") {
      ringStroke = "rgba(56, 189, 248, 0.88)";
      ringFill = "rgba(38, 118, 135, 0.10)";
    } else if (obj.controlledBy === "north") {
      ringStroke = "rgba(244, 63, 94, 0.88)";
      ringFill = "rgba(156, 40, 52, 0.10)";
    } else if (obj.controlledBy === "contested") {
      ringStroke = "rgba(245, 158, 11, 0.90)";
      ringFill = "rgba(245, 158, 11, 0.09)";
    }

    const contours =
      obj.footprintPolygons && obj.footprintPolygons.length > 0
        ? obj.footprintPolygons
        : extractUnifiedTerrainOutlinePolygons(
            obj.objectiveId,
            terrainForOutlines
          );

    ctx.save();
    if (contours.length > 0) {
      for (const poly of contours) {
        if (poly.length < 3) continue;
        ctx.beginPath();
        for (let i = 0; i < poly.length; i++) {
          const sp = rc.worldToScreen(poly[i].x, poly[i].y);
          if (i === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        }
        ctx.closePath();
        ctx.fillStyle = ringFill;
        ctx.fill();

        // Dark outer contrast casing so dashed perimeter stays razor-crisp on stone & dirt
        ctx.setLineDash([]);
        ctx.lineJoin = "round";
        ctx.lineWidth = obj.controlledBy === "neutral" ? 3.2 : 4.2;
        ctx.strokeStyle = "rgba(10, 12, 16, 0.55)";
        ctx.stroke();

        ctx.setLineDash(obj.highlighted ? [] : [7, 4]);
        ctx.lineWidth = obj.highlighted
          ? 3.4
          : obj.controlledBy === "neutral"
          ? 1.8
          : 2.5;
        ctx.strokeStyle = ringStroke;
        ctx.stroke();
      }
    } else {
      // Fallback only when an Objective marker sits on bare ground with zero Objective terrain polygons
      const sp = rc.worldToScreen(obj.center.x, obj.center.y);
      const rPx = Math.max(18, obj.radiusInches * rc.pxPerInch);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = ringFill;
      ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = obj.controlledBy === "neutral" ? 1.4 : 2.1;
      ctx.strokeStyle = ringStroke;
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();
}

export function drawScenarioOverlayTop(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  overlay: ScenarioCanvasOverlaySpec,
  resolvedObjectiveMedallions?: ReadonlyMap<string, Point2D>,
  frameBadgeBoxes?: ScreenBadgeBox[]
): void {
  ctx.save();

  const topOccupiedRects: ScreenRect[] = [
    ...getFrameActiveUnitScreenRects(rc),
    ...getFrameDzGuideLabelRects(rc),
    ...getFrameOverlayPillRects(rc),
    ...(frameBadgeBoxes ?? []).map((b) => ({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      kind: "dz_pill" as const,
      text: b.text,
    })),
  ];

  // 1. Unified Compact Objective Medallion (`⊕ OBJ 1` / `⊕ OBJ 1 • SOUTH 1:0`)
  // + top-layer emphasis ring for highlighted / ★ PRIORITY objectives so roofed priority targets stay readable
  for (const obj of overlay.objectives) {
    const sp = rc.worldToScreen(obj.center.x, obj.center.y);
    const hasPriorityNote = Boolean(
      obj.badgeNote && /priority/i.test(obj.badgeNote)
    );
    if (obj.highlighted || hasPriorityNote) {
      const emphR = Math.max(15, 0.78 * rc.pxPerInch);
      ctx.save();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, emphR, 0, Math.PI * 2);
      ctx.strokeStyle = OBJECTIVE_RETICLE_THEME.obsidianHalo;
      ctx.lineWidth = 4.0;
      ctx.stroke();
      ctx.setLineDash(obj.highlighted ? [] : [5, 3]);
      ctx.strokeStyle = OBJECTIVE_RETICLE_THEME.priorityHalo;
      ctx.lineWidth = obj.highlighted ? 2.4 : 1.9;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    const baseBadgeText = formatObjectiveMedallionText({
      idOrLabel: obj.objectiveId || obj.label,
      controlledBy: obj.controlledBy,
      southCount: obj.southCount,
      northCount: obj.northCount,
    });
    const badgeText = obj.badgeNote
      ? `${baseBadgeText} • ${obj.badgeNote}`
      : baseBadgeText;
    let fg = "#f3cf7a";
    let border = "rgba(212, 168, 67, 0.78)";
    if (obj.highlighted) {
      fg = "#fef08a";
      border = "#fbbf24";
    } else if (obj.controlledBy === "south") {
      fg = "#7dd3fc";
      border = "#38bdf8";
    } else if (obj.controlledBy === "north") {
      fg = "#fda4af";
      border = "#f43f5e";
    } else if (obj.controlledBy === "contested") {
      fg = "#fde047";
      border = "#eab308";
    }

    const discRadiusPx = Math.max(10, 0.58 * rc.pxPerInch);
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

  // 1b. Viewport-Clamped & De-Collided Exclusion Ring Rim Badges (`[LT] +16"`, `[CODE] >8.0"`, `CACHE 1 >6.0"`)
  if (overlay.exclusionDiscs && overlay.exclusionDiscs.length > 0) {
    ctx.save();
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    for (const disc of overlay.exclusionDiscs) {
      const sp = rc.worldToScreen(disc.center.x, disc.center.y);
      const rPx = Math.max(8, disc.radiusInches * rc.pxPerInch);
      const tw = ctx.measureText(disc.label).width + 12;
      const th = 16;
      const placed = placeViewportClampedAuraRimBadge({
        circleCenter: sp,
        rxPx: rPx,
        ryPx: rPx,
        pillWidth: tw,
        pillHeight: th,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        gapPx: 4,
        meta: { kind: "aura_label", id: disc.id, text: disc.label },
      });
      topOccupiedRects.push(placed.rect);
      registerFrameOverlayPillRect(rc, placed.rect);

      const isAmber =
        disc.tone === "scenario_buffer" || disc.tone === "marker_buffer";
      const border = isAmber
        ? "rgba(251, 191, 36, 0.85)"
        : "rgba(248, 113, 113, 0.88)";
      const fg = isAmber ? "#fde68a" : "#fecaca";
      roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 8);
      ctx.fillStyle = "rgba(13, 16, 20, 0.90)";
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(disc.label, placed.x, placed.y + 0.5);
    }
    ctx.restore();
  }

  // 1c. Rules-Agnostic Viewer-Scoped Unit Highlights (e.g. 🛡 ASSET, 🎯 MARK, S:🎯 / N:🎯)
  if (overlay.unitHighlights && overlay.unitHighlights.length > 0) {
    const state = rc.store.getState();
    const ruleset = rc.store.getRuleset();
    ctx.save();
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    for (const hl of overlay.unitHighlights) {
      const u = state.units[hl.unitId];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const prof =
        state.rosters.south.profiles.find((p) => p.id === hl.unitId) ??
        state.rosters.north.profiles.find((p) => p.id === hl.unitId);
      if (!prof) continue;

      const sp = rc.worldToScreen(u.x, u.y);
      const { rx, ry } = getBaseRadiiInches(prof.base);
      const rxPx = Math.max(8, rx * rc.pxPerInch) + 4.5;
      const ryPx = Math.max(8, ry * rc.pxPerInch) + 4.5;

      const palette =
        hl.tone === "emerald_gold"
          ? {
              ring: "#34d399",
              accent: "#fbbf24",
              fill: "rgba(16, 185, 129, 0.14)",
              fg: "#fde68a",
              border: "rgba(52, 211, 153, 0.9)",
            }
          : hl.tone === "crimson"
          ? {
              ring: "#f43f5e",
              accent: "#fb7185",
              fill: "rgba(244, 63, 94, 0.14)",
              fg: "#fecdd3",
              border: "rgba(244, 63, 94, 0.92)",
            }
          : {
              ring: "#fbbf24",
              accent: "#fde68a",
              fill: "rgba(251, 191, 36, 0.14)",
              fg: "#fef08a",
              border: "rgba(251, 191, 36, 0.9)",
            };

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.rotate((u.rot * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
      ctx.fillStyle = palette.fill;
      ctx.fill();
      ctx.strokeStyle = palette.ring;
      ctx.lineWidth = 2.0;
      ctx.stroke();

      if (hl.tone === "emerald_gold") {
        ctx.beginPath();
        ctx.ellipse(0, 0, rxPx + 2.5, ryPx + 2.5, 0, 0, Math.PI * 2);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (hl.ringStyle === "crosshair") {
        const tick = 5.5;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, -ryPx - tick);
        ctx.lineTo(0, -ryPx + 2);
        ctx.moveTo(0, ryPx - 2);
        ctx.lineTo(0, ryPx + tick);
        ctx.moveTo(-rxPx - tick, 0);
        ctx.lineTo(-rxPx + 2, 0);
        ctx.moveTo(rxPx - 2, 0);
        ctx.lineTo(rxPx + tick, 0);
        ctx.stroke();
      }
      ctx.restore();

      const tw = ctx.measureText(hl.badgeText).width + 11;
      const th = 15;
      const placed = placeViewportClampedFloatingPill({
        anchor: { x: sp.x, y: sp.y - Math.max(rxPx, ryPx) - 11 },
        pillWidth: tw,
        pillHeight: th,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        meta: { kind: "aura_label", id: `hl:${hl.unitId}`, text: hl.badgeText },
      });
      topOccupiedRects.push(placed.rect);
      registerFrameOverlayPillRect(rc, placed.rect);

      roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 7.5);
      ctx.fillStyle = "rgba(11, 14, 19, 0.93)";
      ctx.fill();
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.15;
      ctx.stroke();
      ctx.fillStyle = palette.fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(hl.badgeText, placed.x, placed.y + 0.5);
    }
    ctx.restore();
  }

  // 2. Interactive Deployment Placement Ghost (Exact Base Hitbox + Live Cover/Dug-In + DZ Rim Feedback + Clamp Tether)
  const ghost = overlay.deployGhost;
  if (ghost) {
    const state = rc.store.getState();
    const ruleset = rc.store.getRuleset();
    const sp = rc.worldToScreen(ghost.center.x, ghost.center.y);
    const { rx, ry, isRound } = getBaseRadiiInches(ghost.base);
    const rxPx = Math.max(4, rx * rc.pxPerInch);
    const ryPx = Math.max(4, ry * rc.pxPerInch);
    const isSouth = ghost.side === "south";
    const stroke = ghost.valid
      ? LOS_AND_RING_THEME.los.clear.stroke
      : LOS_AND_RING_THEME.los.blocked.stroke;
    const fill = ghost.valid
      ? isSouth
        ? "rgba(56, 189, 248, 0.24)"
        : "rgba(251, 113, 133, 0.24)"
      : "rgba(239, 68, 68, 0.26)";

    // Reserve ghost disc rect so nearby pills never paint across the ghost code
    topOccupiedRects.push(
      makeCenteredScreenRect(sp.x, sp.y, rxPx * 2 + 10, ryPx * 2 + 10, {
        kind: "unit",
        id: ghost.unitId ?? "deploy_ghost",
        text: ghost.code,
      })
    );

    // 2a-pre. Subtle Dashed Tether Line From Raw Cursor When Clamped by an Exclusion Aura / Rail
    const hasClampTether = Boolean(
      ghost.clampedFromWorld &&
        distance2D(ghost.clampedFromWorld, ghost.center) >= 0.05
    );
    let rawCursorScreen: Point2D | null = null;
    if (hasClampTether && ghost.clampedFromWorld) {
      rawCursorScreen = rc.worldToScreen(
        ghost.clampedFromWorld.x,
        ghost.clampedFromWorld.y
      );
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(rawCursorScreen.x, rawCursorScreen.y);
      ctx.lineTo(sp.x, sp.y);
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.78)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(rawCursorScreen.x, rawCursorScreen.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(11, 14, 19, 0.85)";
      ctx.fill();
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    // 2a. DZ / +6" Infiltrator Rim-Contact Feedback Line & De-Collided Clearance Pill
    if (ghost.dzRimContact && ghost.dzRimContact.gapInches <= 1.5) {
      const rim = ghost.dzRimContact;
      const bSc = rc.worldToScreen(rim.boundaryPoint.x, rim.boundaryPoint.y);
      const isFlushOrTouch = rim.gapInches >= -1e-3 && rim.gapInches <= 0.22;
      const isOutside = rim.gapInches < -1e-3;
      const rimColor = isOutside
        ? "#f87171"
        : isFlushOrTouch
        ? "#fbbf24"
        : "#34d399";
      const segHalfPx = Math.max(24, Math.max(rxPx, ryPx) * 1.9);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bSc.x - segHalfPx, bSc.y);
      ctx.lineTo(bSc.x + segHalfPx, bSc.y);
      ctx.strokeStyle = isOutside
        ? "rgba(248, 113, 113, 0.35)"
        : "rgba(251, 191, 36, 0.32)";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(bSc.x - segHalfPx, bSc.y);
      ctx.lineTo(bSc.x + segHalfPx, bSc.y);
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      const rimEdgeY = isSouth ? sp.y - ryPx : sp.y + ryPx;
      ctx.beginPath();
      ctx.moveTo(sp.x, rimEdgeY);
      ctx.lineTo(bSc.x, bSc.y);
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      const rimText = isOutside
        ? `${rim.bandLabel}: OVER +${Math.abs(rim.gapInches).toFixed(2)}"`
        : isFlushOrTouch
        ? `${rim.bandLabel}: FLUSH (${rim.gapInches.toFixed(2)}")`
        : `${rim.bandLabel}: ${rim.gapInches.toFixed(2)}" IN`;
      ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
      const rimW = ctx.measureText(rimText).width + 20;
      const rimH = 22;
      const placedRim = placeViewportClampedFloatingPill({
        anchor: { x: bSc.x + segHalfPx + rimW * 0.5 + 6, y: bSc.y },
        pillWidth: rimW,
        pillHeight: rimH,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        gapPx: 4,
        preferredNudgeY: isSouth ? "down" : "up",
        meta: { kind: "callout", text: rimText },
      });
      topOccupiedRects.push(placedRim.rect);
      registerFrameOverlayPillRect(rc, placedRim.rect);

      drawPillLabel(
        ctx,
        placedRim.x,
        placedRim.y,
        rimText,
        "rgba(11, 14, 19, 0.94)",
        rimColor,
        isOutside ? "#fecaca" : isFlushOrTouch ? "#fef3c7" : "#a7f3d0"
      );
      ctx.restore();
    }

    // 2b. Live Directional Cover Arcs & Shield Pips at Candidate Position
    const ghostProfile = ghost.unitId
      ? rc.store.findUnitProfile(ghost.unitId)
      : undefined;
    let coverContactsCount = 0;
    if (ghostProfile && state.terrain.length > 0) {
      const tol =
        ruleset.los?.coverContactToleranceInches ??
        ruleset.los?.coverContactEpsilonInches ??
        0.5;
      const minH = ruleset.los?.coverMinHeightInches ?? 0.5;
      const infTags = ruleset.los?.infiniteHeightTags;
      const contacts = computeUnitCoverHugContacts({
        unitProfile: ghostProfile,
        unitPos: {
          x: ghost.center.x,
          y: ghost.center.y,
          z: ghost.z ?? 0,
          rot: ghost.rot,
        },
        terrain: state.terrain,
        contactToleranceInches: tol,
        minHeightInches: minH,
        infiniteHeightTags: infTags,
      });
      coverContactsCount = contacts.length;
      const avgRadPx = (rxPx + ryPx) * 0.5 + 4.5;
      for (const c of contacts) {
        const terrSc = rc.worldToScreen(
          c.terrainEdgePoint.x,
          c.terrainEdgePoint.y
        );
        const screenAngle = Math.atan2(terrSc.y - sp.y, terrSc.x - sp.x);
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, avgRadPx, screenAngle - 0.52, screenAngle + 0.52);
        ctx.lineWidth = 4.2;
        ctx.lineCap = "round";
        ctx.strokeStyle = "rgba(52, 211, 153, 0.3)";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(sp.x, sp.y, avgRadPx, screenAngle - 0.48, screenAngle + 0.48);
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.strokeStyle = "#34d399";
        ctx.stroke();

        const halfTickPx = Math.min(18, Math.max(8, 0.45 * rc.pxPerInch));
        const tx = c.edgeTangent.x;
        const ty = -c.edgeTangent.y;
        ctx.beginPath();
        ctx.moveTo(terrSc.x - tx * halfTickPx, terrSc.y - ty * halfTickPx);
        ctx.lineTo(terrSc.x + tx * halfTickPx, terrSc.y + ty * halfTickPx);
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.strokeStyle = "#34d399";
        ctx.stroke();

        drawMiniShieldPip(
          ctx,
          terrSc.x,
          terrSc.y,
          "#34d399",
          "rgba(6, 36, 28, 0.95)"
        );
        ctx.restore();
      }
    }

    // 2c. Exact Base-Rim Hitbox + Facing Chevron + Code Center
    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate((ghost.rot * Math.PI) / 180);

    // Outer subtle legality halo (pulsing double halo when staged for 2-step confirm)
    if (ghost.isStaged) {
      const pulse =
        0.5 + 0.5 * Math.sin(((typeof performance !== "undefined" ? performance.now() : Date.now()) / 240));
      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, rxPx + 5.5 + pulse * 2.5, 0, Math.PI * 2);
      } else {
        ctx.ellipse(
          0,
          0,
          rxPx + 5.5 + pulse * 2.5,
          ryPx + 5.5 + pulse * 2.5,
          0,
          0,
          Math.PI * 2
        );
      }
      ctx.strokeStyle = `rgba(52, 211, 153, ${(0.35 + pulse * 0.45).toFixed(2)})`;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx + 2.5, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + 2.5, ryPx + 2.5, 0, 0, Math.PI * 2);
    }
    ctx.strokeStyle = ghost.valid
      ? ghost.isStaged
        ? "rgba(52, 211, 153, 0.82)"
        : "rgba(52, 211, 153, 0.42)"
      : "rgba(248, 113, 113, 0.48)";
    ctx.lineWidth = ghost.isStaged ? 3.5 : 3;
    ctx.stroke();

    // Exact metric base disc & rim
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.setLineDash(ghost.valid ? [] : [5, 3]);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.setLineDash([]);

    // Forward facing notch
    const tipY = -ryPx + 1;
    ctx.beginPath();
    ctx.moveTo(0, tipY - 5);
    ctx.lineTo(-4, tipY + 2);
    ctx.lineTo(4, tipY + 2);
    ctx.closePath();
    ctx.fillStyle = stroke;
    ctx.fill();
    ctx.restore();

    // Unit code centered inside ghost base
    ctx.save();
    ctx.font = "800 10px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(ghost.code, sp.x, sp.y + 0.5);
    ctx.restore();

    // Top legality / deploy pill (viewport-clamped & de-collided against guide/flush/unit pills)
    const pillText = ghost.statusPillText
      ? ghost.statusPillText
      : ghost.valid
      ? `DEPLOY [${ghost.code}]${ghost.isInfiltrator ? " • 🥷 INFIL" : ""}`
      : `${ghost.code}: ${ghost.reason ?? "Illegal placement"}`;
    const pillBorder = !ghost.valid
      ? "#f87171"
      : ghost.deployTier === "special_board_wide"
      ? "#a78bfa"
      : ghost.deployTier === "normal_dz_plus_6"
      ? "#38bdf8"
      : stroke;
    const pillFg = !ghost.valid
      ? "#fecaca"
      : ghost.deployTier === "special_board_wide"
      ? "#ddd6fe"
      : ghost.deployTier === "normal_dz_plus_6"
      ? "#bae6fd"
      : "#a7f3d0";
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(pillText).width;
    const pw = tw + 14;
    const ph = 19;
    const placedStatus = placeViewportClampedFloatingPill({
      anchor: { x: sp.x, y: sp.y - Math.max(rxPx, ryPx) - 16 },
      pillWidth: pw,
      pillHeight: ph,
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
      occupiedRects: topOccupiedRects,
      insetPx: 8,
      gapPx: 4,
      preferredNudgeY: "up",
      meta: { kind: "callout", text: pillText },
    });
    topOccupiedRects.push(placedStatus.rect);
    registerFrameOverlayPillRect(rc, placedStatus.rect);

    roundRectPath(
      ctx,
      placedStatus.x - pw * 0.5,
      placedStatus.y - ph * 0.5,
      pw,
      ph,
      4
    );
    ctx.fillStyle = "rgba(11, 14, 18, 0.92)";
    ctx.fill();
    ctx.strokeStyle = pillBorder;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = pillFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(pillText, placedStatus.x, placedStatus.y);

    // Compact clamping reason badge (`🛡 Clamped: [CODE] +16"` / `🛡 Safe Harbor (Own DZ)` / `🛡 Clamped >8.0" from [CODE]`)
    if (ghost.clampReasonPill) {
      ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
      const cw = ctx.measureText(ghost.clampReasonPill).width + 16;
      const ch = 19;
      const clampAnchor = rawCursorScreen
        ? {
            x: (rawCursorScreen.x + sp.x) * 0.5,
            y: Math.min(rawCursorScreen.y, sp.y) - 14,
          }
        : { x: sp.x, y: placedStatus.y - ph - 6 };
      const placedClamp = placeViewportClampedFloatingPill({
        anchor: clampAnchor,
        pillWidth: cw,
        pillHeight: ch,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        gapPx: 4,
        preferredNudgeY: "up",
        meta: { kind: "clamp_pill", text: ghost.clampReasonPill },
      });
      topOccupiedRects.push(placedClamp.rect);
      registerFrameOverlayPillRect(rc, placedClamp.rect);

      roundRectPath(
        ctx,
        placedClamp.x - cw * 0.5,
        placedClamp.y - ch * 0.5,
        cw,
        ch,
        5
      );
      ctx.fillStyle = "rgba(24, 18, 8, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = "#fef3c7";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ghost.clampReasonPill, placedClamp.x, placedClamp.y + 0.5);
    }

    // Bottom live Cover / Dug-In / Elevation status pill
    const statusParts: string[] = [];
    if (coverContactsCount > 0) statusParts.push("🛡 COVER");
    if (ghost.willBeDugIn) statusParts.push("⛏ DUG IN");
    if (ghost.z !== undefined && Math.abs(ghost.z) > 0.05) {
      statusParts.push(`Z ${formatSignedInches(ghost.z)}`);
    }
    if (statusParts.length > 0) {
      const botText = statusParts.join(" • ");
      ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
      const bw = ctx.measureText(botText).width + 20;
      const placedBot = placeViewportClampedFloatingPill({
        anchor: { x: sp.x, y: sp.y + Math.max(rxPx, ryPx) + 14 },
        pillWidth: bw,
        pillHeight: 22,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        gapPx: 4,
        preferredNudgeY: "down",
        meta: { kind: "callout", text: botText },
      });
      topOccupiedRects.push(placedBot.rect);
      drawPillLabel(
        ctx,
        placedBot.x,
        placedBot.y,
        botText,
        "rgba(9, 28, 22, 0.93)",
        coverContactsCount > 0 || ghost.willBeDugIn ? "#34d399" : "#94a3b8",
        "#d1fae5"
      );
    }
  }

  // 3. Interactive Pre-Deploy Scenario Marker Placement Ghost (e.g. Supply Caches + Clamp Tether)
  const markerGhost = overlay.preDeployMarkerGhost;
  if (markerGhost) {
    const sp = rc.worldToScreen(markerGhost.center.x, markerGhost.center.y);
    const rPx = Math.max(8, markerGhost.radiusInches * rc.pxPerInch);
    const stroke = markerGhost.valid ? "#34d399" : "#f87171";
    const fill = markerGhost.valid
      ? "rgba(52, 211, 153, 0.28)"
      : "rgba(239, 68, 68, 0.28)";

    ctx.save();
    let rawCursorScreen: Point2D | null = null;
    if (
      markerGhost.clampedFromWorld &&
      distance2D(markerGhost.clampedFromWorld, markerGhost.center) >= 0.05
    ) {
      rawCursorScreen = rc.worldToScreen(
        markerGhost.clampedFromWorld.x,
        markerGhost.clampedFromWorld.y
      );
      ctx.beginPath();
      ctx.moveTo(rawCursorScreen.x, rawCursorScreen.y);
      ctx.lineTo(sp.x, sp.y);
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "rgba(251, 191, 36, 0.82)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(rawCursorScreen.x, rawCursorScreen.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(11, 14, 19, 0.85)";
      ctx.fill();
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(sp.x, sp.y, rPx + 3, 0, Math.PI * 2);
    ctx.strokeStyle = markerGhost.valid
      ? "rgba(52, 211, 153, 0.42)"
      : "rgba(248, 113, 113, 0.48)";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.setLineDash(markerGhost.valid ? [] : [4, 3]);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.setLineDash([]);

    const pillText = markerGhost.valid
      ? markerGhost.statusPillText ?? `✓ Place ${markerGhost.label}`
      : `✗ ${markerGhost.reason ?? "Illegal placement"}`;
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const mpw = ctx.measureText(pillText).width + 20;
    const placedMain = placeViewportClampedFloatingPill({
      anchor: { x: sp.x, y: sp.y - rPx - 16 },
      pillWidth: mpw,
      pillHeight: 22,
      viewportWidth: rc.cssWidth,
      viewportHeight: rc.cssHeight,
      occupiedRects: topOccupiedRects,
      insetPx: 8,
      gapPx: 4,
      preferredNudgeY: "up",
      meta: { kind: "callout", text: pillText },
    });
    topOccupiedRects.push(placedMain.rect);
    drawPillLabel(
      ctx,
      placedMain.x,
      placedMain.y,
      pillText,
      "rgba(11, 14, 18, 0.94)",
      stroke,
      markerGhost.valid ? "#a7f3d0" : "#fecaca"
    );

    if (markerGhost.clampReasonPill) {
      ctx.font = "700 10.5px 'Segoe UI', system-ui, sans-serif";
      const cw = ctx.measureText(markerGhost.clampReasonPill).width + 18;
      const clampAnchor = rawCursorScreen
        ? {
            x: (rawCursorScreen.x + sp.x) * 0.5,
            y: Math.max(sp.y + rPx + 18, rawCursorScreen.y + 14),
          }
        : { x: sp.x, y: sp.y + rPx + 18 };
      const placedClamp = placeViewportClampedFloatingPill({
        anchor: clampAnchor,
        pillWidth: cw,
        pillHeight: 20,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects: topOccupiedRects,
        insetPx: 8,
        gapPx: 4,
        preferredNudgeY: "down",
        meta: { kind: "clamp_pill", text: markerGhost.clampReasonPill },
      });
      topOccupiedRects.push(placedClamp.rect);
      drawPillLabel(
        ctx,
        placedClamp.x,
        placedClamp.y,
        markerGhost.clampReasonPill,
        "rgba(24, 18, 8, 0.94)",
        "#fbbf24",
        "#fef3c7"
      );
    }
    ctx.restore();
  }

  ctx.restore();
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

/**
 * Rules-agnostic terrain status badge renderer driven strictly by
 * `state.scenarioState.terrainBadges` (keyed by `terrain.id`).
 */
export function drawScenarioTerrainBadges(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  state: MatchState,
  frameBadgeBoxes: ScreenBadgeBox[]
): void {
  const badges = state.scenarioState?.terrainBadges;
  if (!badges) return;
  const keys = Object.keys(badges);
  if (keys.length === 0) return;

  const byTerrainId = new Map<string, TerrainPiece>();
  for (const piece of state.terrain) {
    if (piece.points.length >= 3) byTerrainId.set(piece.id, piece);
  }

  ctx.save();
  ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
  for (const tid of keys) {
    const badge = badges[tid];
    const piece = byTerrainId.get(tid);
    if (!badge || !piece) continue;
    const centroid = polygonCentroid(piece.points);
    const sp = rc.worldToScreen(centroid.x, centroid.y);
    const text = badge.sublabel
      ? `${badge.label} • ${badge.sublabel}`
      : badge.label;
    const style = SCENARIO_TONE_STYLES[badge.tone ?? "amber"];
    const pw = ctx.measureText(text).width + 14;
    const ph = 17;
    const placed =
      placeNonOverlappingXRayBadge({
        cx: sp.x,
        cy: sp.y,
        width: pw,
        height: ph,
        text,
        placedBoxes: frameBadgeBoxes,
      }) ?? { x: sp.x, y: sp.y };

    roundRectPath(ctx, placed.x - pw * 0.5, placed.y - ph * 0.5, pw, ph, 8);
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.fillStyle = style.fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, placed.x, placed.y + 0.5);
  }
  ctx.restore();
}

/**
 * Rules-agnostic scenario board marker renderer driven strictly by
 * `state.scenarioState.scenarioMarkers` (ground tokens, caches, reliquaries, etc.).
 */
export function drawScenarioBoardMarkers(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  state: MatchState
): void {
  const markers = state.scenarioState?.scenarioMarkers;
  if (!markers || markers.length === 0) return;

  ctx.save();
  for (const marker of markers) {
    const sp = rc.worldToScreen(marker.x, marker.y);
    const radiusPx = Math.max(8, marker.radiusInches * rc.pxPerInch);
    const style = SCENARIO_TONE_STYLES[marker.tone ?? "amber"];

    ctx.save();
    ctx.translate(sp.x, sp.y);

    // Subtle outer halo
    ctx.beginPath();
    ctx.arc(0, 0, radiusPx + 3, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(10, 12, 16, 0.35)";
    ctx.fill();

    // Main token disc
    ctx.beginPath();
    ctx.arc(0, 0, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = style.discFill;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = style.stroke;
    ctx.stroke();

    // Inner ring
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(3, radiusPx * 0.65), 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.stroke();

    // Center count or glyph
    const centerText =
      typeof marker.count === "number" ? String(marker.count) : "★";
    ctx.font = `800 ${Math.max(9, Math.min(13, Math.round(radiusPx * 0.95)))}px 'Segoe UI', system-ui, sans-serif`;
    ctx.fillStyle = "#fffbeb";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(centerText, 0, 0.5);

    // Label pill below disc
    const pillText = marker.sublabel
      ? `${marker.label} • ${marker.sublabel}`
      : marker.label;
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    const pw = ctx.measureText(pillText).width + 10;
    const ph = 14;
    const py = radiusPx + 10;
    roundRectPath(ctx, -pw * 0.5, py - ph * 0.5, pw, ph, 6);
    ctx.fillStyle = style.fill;
    ctx.fill();
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = style.fg;
    ctx.fillText(pillText, 0, py + 0.5);

    ctx.restore();
  }
  ctx.restore();
}
