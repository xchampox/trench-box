import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitCoverHugContacts,
  distance2D,
  distanceToPolygonEdges,
  extractUnifiedTerrainOutlinePolygons,
  getBaseRadiiInches,
  isUnitNonBlocking,
  isUnitUnderOverhangingDeck,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../geometry";
import {
  computeIncomingOverwatchLines,
  computeSelectedThreatSightlines,
  resolveSelectedThreatSubjectId,
  resolveThreatViewerSide,
  ThreatLoSCache,
  type ThreatSightline,
  type ThreatUnitContour,
} from "../threatLoS";
import {
  MovementContourCache,
  type MovementContourKind,
} from "../movementContour";
import type {
  BotActionPreviewOverlaySpec,
  CanvasLabelMode,
  ClimbEvent,
  MatchState,
  MoveLoSSightlineResult,
  Point2D,
  RedeployOverlaySpec,
  ScenarioCanvasOverlaySpec,
  ScenarioMarker,
  Side,
  StatusFlagDef,
  TerrainPiece,
  UnitProfile,
} from "../types";
import {
  type CombatCanvasOverlaySpec,
  type ActiveUnitDragVisuals,
  VERTEX_HANDLE_RADIUS_PX,
  type CanvasRenderContext,
  drawPillLabel,
  roundRectPath,
  formatSignedInches,
  formatMoveAllowanceDisplay,
  isFloorElevationPillCandidate,
  selectRepresentativeFloorPillIds,
  computeFloorPillWorldAnchor,
  computeDeploymentZonePillWorldAnchor,
  findConnectedUpperDeckFloorZ,
  computeMaxPolygonEdgeLength,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
  formatObjectiveMedallionText,
} from "./canvasTypes";
import {
  computeFloorBadgeInwardDirections,
  computePieceScreenAxes,
  isLadderTerrainPiece,
  isWalkableRampPiece,
  classifyMultiFloorAperturePiece,
} from "./drawTerrain";
import { drawMiniShieldPip } from "./drawUnits";
import {
  collectDeployedUnitScreenRects,
  getFrameActiveUnitScreenRects,
  getFrameCalloutOccupiedRects,
  getFrameDzGuideLabelRects,
  getFrameOverlayPillRects,
  getFrameRingLabelRects,
  getFrameUnitScreenRects,
  makeCenteredScreenRect,
  placeDeploymentZonePill,
  placeRayMidpointCallout,
  placeTerrainElevationPill,
  placeViewportClampedAuraRimBadge,
  placeViewportClampedFloatingPill,
  registerFrameDzGuideLabelRect,
  registerFrameOverlayPillRect,
  registerFrameRingLabelRect,
  screenRectsOverlap,
  type ScreenRect,
} from "./labelDecollision";
export * from "./labelDecollision";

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

    drawPillLabel(
      ctx,
      placed.x,
      placed.y,
      pillLabelText,
      isSouth ? "rgba(15, 42, 50, 0.93)" : "rgba(54, 16, 22, 0.93)",
      isSelected
        ? "#f0c75e"
        : isHovered
        ? "#e5d5a7"
        : isSouth
        ? "rgba(84, 188, 209, 0.82)"
        : "rgba(219, 86, 98, 0.82)",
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
      if (!placed.collidedFallback) {
        placedBoxes.push(placed.rect);
      }
    }
    ctx.restore();
  }
}

export function drawScenarioMarker(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  marker: ScenarioMarker,
  isSelected: boolean,
  isHovered: boolean,
  handledByScenarioOverlay = false,
  resolvedMedallionScreen?: Point2D
): void {
  const sp = rc.worldToScreen(marker.x, marker.y);
  const radiusPx = Math.max(10, 0.58 * rc.pxPerInch);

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
      if (!u || u.flags.includes("ooa")) continue;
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
        ? "#34d399"
        : "#2dd4bf"
      : isDashStage
      ? "#fbbf24"
      : "#94a3b8";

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
    // 0..cap valid segment (skip when awaiting Dash unlock since Move stop is already at startPos)
    if (!v.awaitingDashUnlock) {
      drawPolylineWorld(
        rc,
        ctx,
        v.eval3D.clampedPath,
        "#7ee0a8",
        2.3,
        [7, 5]
      );
    }

    // cap..cursor overshoot / Dash tail segment
    const tailPolyline =
      v.eval3D.overshootPath.length >= 2
        ? v.eval3D.overshootPath
        : [v.eval3D.landingPos, scoutTargetPos];
    drawPolylineWorld(
      rc,
      ctx,
      tailPolyline,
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
    drawPolylineWorld(rc, ctx, pathToDraw, lineColor, 2.2, [7, 5]);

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
    ctx.fillStyle = isHovered ? "#fff1b8" : "#f0c75e";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#111317";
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
        for (const eid of sc.previewEnemyUnitIds) {
          drawScatterHitRing(eid, "#ef4444", "rgba(239, 68, 68, 0.22)");
        }
        for (const fid of sc.previewFriendlyUnitIds) {
          drawScatterHitRing(
            fid,
            "#f59e0b",
            "rgba(245, 158, 11, 0.24)",
            "⚠ FRIENDLY BLAST"
          );
        }
        for (const cid of sc.previewMeleeChainUnitIds) {
          drawScatterHitRing(
            cid,
            "#fb923c",
            "rgba(251, 146, 60, 0.28)",
            '⚠ 1" MELEE SPLASH'
          );
        }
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

  // 3. Sightline ray from attacker perimeter to hovered/locked target
  const p1 = rc.worldToScreen(spec.fromWorld.x, spec.fromWorld.y);
  const p2 = rc.worldToScreen(spec.toWorld.x, spec.toWorld.y);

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
    ctx.fillStyle = isSouth ? "#7dd3fc" : "#fda4af";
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
  for (const obj of overlay.objectives) {
    const sp = rc.worldToScreen(obj.center.x, obj.center.y);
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
    const stroke = ghost.valid ? "#34d399" : "#f87171";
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
 * Renders a non-cluttered tactical canvas preview for the memoized pending AI Bot action:
 * - Pulse/ring on the acting AI unit (or deploying ghost disc at target `{ x, y, z }`)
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

  // 1. Highlighted target unit rings (charge targets, reaction targets, etc.)
  if (preview.highlightUnitIds && preview.highlightUnitIds.length > 0) {
    for (const uid of preview.highlightUnitIds) {
      if (uid === preview.actorUnitId) continue;
      const prof = rc.store.findUnitProfile(uid);
      const u = state.units[uid];
      if (!prof || !u) continue;
      const sp = rc.worldToScreen(u.x, u.y);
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

  // 2. Acting AI unit halo ring (when on board)
  let pillAnchorWorld: Point2D | null = null;
  if (preview.actorUnitId) {
    const actorProf = rc.store.findUnitProfile(preview.actorUnitId);
    const actorUnit = state.units[preview.actorUnitId];
    if (actorProf && actorUnit) {
      pillAnchorWorld = { x: actorUnit.x, y: actorUnit.y };
      const sp = rc.worldToScreen(actorUnit.x, actorUnit.y);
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

  // 3. Dashed preview movement / charge / retreat path
  if (preview.pathPoints && preview.pathPoints.length >= 2) {
    const pts = preview.pathPoints;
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

    let rayP1 = rc.worldToScreen(pillAnchorWorld.x, pillAnchorWorld.y);
    let rayP2 = rayP1;
    if (preview.attackLine) {
      rayP1 = rc.worldToScreen(preview.attackLine.from.x, preview.attackLine.from.y);
      rayP2 = rc.worldToScreen(preview.attackLine.to.x, preview.attackLine.to.y);
    } else if (preview.pathPoints && preview.pathPoints.length >= 2) {
      const first = preview.pathPoints[0];
      const last = preview.pathPoints[preview.pathPoints.length - 1];
      rayP1 = rc.worldToScreen(first.x, first.y);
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
 * Rules-agnostic generic redeploy targeting overlay (e.g. 24.0" teleport circle,
 * subtle terrain-piece highlight, live terrain-snapped placement ghost, and green/red legality pill).
 */
export function drawRedeployOverlay(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  spec: RedeployOverlaySpec
): void {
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

const ENEMY_CONTOUR_PALETTE: ReadonlyArray<{
  rgb: string;
  text: string;
  dash: number[];
}> = [
  { rgb: "248, 113, 113", text: "#fecaca", dash: [] },
  { rgb: "251, 146, 60", text: "#fed7aa", dash: [10, 4] },
  { rgb: "244, 114, 182", text: "#fbcfe8", dash: [] },
  { rgb: "250, 204, 21", text: "#fef08a", dash: [7, 4] },
  { rgb: "251, 113, 133", text: "#fecdd3", dash: [12, 4, 3, 4] },
  { rgb: "192, 132, 252", text: "#e9d5ff", dash: [] },
];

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
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();

  const focalUnitId =
    state.activeActivation?.unitId ??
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
    footprintReachCap,
  });

  const stroke =
    tone === "charge"
      ? "rgba(251, 146, 60, 0.88)"
      : tone === "retreat"
      ? "rgba(248, 113, 113, 0.85)"
      : "rgba(94, 234, 212, 0.88)";
  const flatRefStroke =
    tone === "charge"
      ? "rgba(251, 146, 60, 0.24)"
      : tone === "retreat"
      ? "rgba(248, 113, 113, 0.24)"
      : "rgba(94, 234, 212, 0.24)";
  const fill =
    tone === "charge"
      ? "rgba(251, 146, 60, 0.045)"
      : tone === "retreat"
      ? "rgba(248, 113, 113, 0.045)"
      : "rgba(45, 212, 191, 0.048)";
  const fg =
    tone === "charge"
      ? "#fed7aa"
      : tone === "retreat"
      ? "#fecaca"
      : "#ccfbf1";

  const boardTopLeft = rc.worldToScreen(0, state.board.height);
  const boardWpx = state.board.width * rc.pxPerInch;
  const boardHpx = state.board.height * rc.pxPerInch;
  const sp = rc.worldToScreen(anchorPos.x, anchorPos.y);
  const flatRadiusPx = spec.innerMoveRadiusInches * rc.pxPerInch;

  ctx.save();
  ctx.beginPath();
  ctx.rect(boardTopLeft.x, boardTopLeft.y, boardWpx, boardHpx);
  ctx.clip();

  // 1. Subtle low-opacity dashed Euclidean reference circle at flat `remainingMove` when shrunk
  if (!contour || contour.isShrunkFromFlat) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, flatRadiusPx, 0, Math.PI * 2);
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = flatRefStroke;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 2. Solid dynamic 2.5D reachable movement contour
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
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, flatRadiusPx, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  ctx.restore();

  // 3. Compact `Move X.X"` ring label anchored to the top of the dynamic contour
  if (spec.innerMoveLabel) {
    const labelSc = contour
      ? rc.worldToScreen(contour.topLabelAnchor.x, contour.topLabelAnchor.y)
      : { x: sp.x, y: sp.y - flatRadiusPx };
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

const SCENARIO_TONE_STYLES: Record<
  "amber" | "crimson" | "teal" | "muted",
  { fill: string; stroke: string; fg: string; discFill: string }
> = {
  amber: {
    fill: "rgba(38, 25, 8, 0.94)",
    stroke: "#f59e0b",
    fg: "#fde68a",
    discFill: "rgba(180, 83, 9, 0.88)",
  },
  crimson: {
    fill: "rgba(48, 12, 18, 0.94)",
    stroke: "#f43f5e",
    fg: "#fecdd3",
    discFill: "rgba(159, 18, 57, 0.88)",
  },
  teal: {
    fill: "rgba(9, 34, 42, 0.94)",
    stroke: "#2dd4bf",
    fg: "#ccfbf1",
    discFill: "rgba(15, 118, 110, 0.88)",
  },
  muted: {
    fill: "rgba(18, 22, 28, 0.88)",
    stroke: "rgba(148, 163, 184, 0.58)",
    fg: "#cbd5e1",
    discFill: "rgba(51, 65, 85, 0.84)",
  },
};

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
