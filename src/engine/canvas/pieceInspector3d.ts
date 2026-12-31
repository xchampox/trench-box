import {
  collectMatchStateUnitLoSOccluders,
  collectSegmentEdgeParamTs,
  computeLoS25D,
  distance2D,
  distanceToPolygonEdges,
  distanceToSegment,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  getPolygonEdgeOutwardNormal,
  getUnitBodyCoreRadiusInches,
  isNonStandableBarrierPiece,
  isSlopedRampPiece,
  isUnitNonBlocking,
  pointInPolygon,
  polygonCentroid,
  resolveSlopedRampGradient,
  roundCoord,
  sampleSlopedRampElevationAtPoint,
  signedPolygonArea2,
} from "../geometry";
import type {
  LoSResult25D,
  LoSStatus,
  MatchState,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../types";
import {
  BOARD_MAT_THEME,
  INSPECTOR_3D_MASONRY_THEME,
  INSPECTOR_3D_VOLUME_PLUME_THEME,
  LOS_AND_RING_THEME,
  OBJECTIVE_RETICLE_THEME,
  SCOUT_GHOST_THEME,
  SIDE_TOKEN_THEME,
  TERRAIN_MATERIAL_THEME,
  XRAY_ELEVATION_THEME,
} from "./canvasTheme";
import {
  arePolygonsTouchingOrAdjacent,
  findConnectedUpperDeckFloorZ,
  formatSignedInches,
  formatTerrainDisplayName,
  resolveObjectiveStandableFloorZ,
  roundRectPath,
} from "./canvasTypes";
import {
  placeViewportClampedFloatingPill,
  type ScreenRect,
} from "./labelDecollision";
import type { ScoutGhostPose } from "./scoutGhosts";
import {
  classifyMultiFloorAperturePiece,
  isLadderTerrainPiece,
  isWalkableRampPiece,
} from "./terrainClassifiers";

/* ============================================================================
 * Rules-Agnostic Zero-Dependency 3D Piece & LoS Inspector (`M7F.7`)
 * ----------------------------------------------------------------------------
 * Pure TypeScript + HTML5 2D `<canvas>` axonometric projection.
 * Strictly zero Three.js/WebGL dependencies, zero MatchState/Undo mutations,
 * and zero faction, item, Sin/Infection, or scenario IDs.
 * ========================================================================== */

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface Inspector3DCamera {
  /** Horizontal orbit yaw in degrees (`0..360`, default `35`). */
  yawDeg: number;
  /** Vertical tilt pitch in degrees (`20..75`, default `45`). */
  pitchDeg: number;
  /** Zoom multiplier (`0.6..2.4`, default `1.0`). */
  zoom: number;
}

export const DEFAULT_INSPECTOR_3D_CAMERA: Readonly<Inspector3DCamera> = {
  yawDeg: 35,
  pitchDeg: 45,
  zoom: 1.0,
};

export function clampInspector3DCamera(
  cam: Partial<Inspector3DCamera>
): Inspector3DCamera {
  const rawYaw =
    typeof cam.yawDeg === "number" && Number.isFinite(cam.yawDeg)
      ? cam.yawDeg
      : DEFAULT_INSPECTOR_3D_CAMERA.yawDeg;
  const yawDeg = ((rawYaw % 360) + 360) % 360;
  const rawPitch =
    typeof cam.pitchDeg === "number" && Number.isFinite(cam.pitchDeg)
      ? cam.pitchDeg
      : DEFAULT_INSPECTOR_3D_CAMERA.pitchDeg;
  const pitchDeg = Math.max(20, Math.min(75, rawPitch));
  const rawZoom =
    typeof cam.zoom === "number" && Number.isFinite(cam.zoom)
      ? cam.zoom
      : DEFAULT_INSPECTOR_3D_CAMERA.zoom;
  const zoom = Math.max(0.6, Math.min(2.4, rawZoom));
  return {
    yawDeg: roundCoord(yawDeg),
    pitchDeg: roundCoord(pitchDeg),
    zoom: Number(zoom.toFixed(3)),
  };
}

export interface ProjectedPoint3D {
  x: number;
  y: number;
  /** Camera-space depth: larger values are closer to the viewer (drawn later in painter's sort). */
  depth: number;
}

export interface Inspector3DViewport {
  width: number;
  height: number;
  baseScale: number;
}

/**
 * Pure orthographic/axonometric 3D -> 2D projection matching the engine's coordinate frame:
 * `+X` = East (right at yaw 0°), `+Y` = North (away/up at yaw 0°), `+Z` = Up.
 */
export function projectPoint3D(
  pt: Point3D,
  centroid: Point3D,
  camera: Inspector3DCamera,
  viewport: Inspector3DViewport
): ProjectedPoint3D {
  const yawRad = (camera.yawDeg * Math.PI) / 180;
  const pitchRad = (camera.pitchDeg * Math.PI) / 180;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const dx = pt.x - centroid.x;
  const dy = pt.y - centroid.y;
  const dz = pt.z - centroid.z;

  const rx = dx * cosY - dy * sinY;
  const ry = dx * sinY + dy * cosY;

  const scale = viewport.baseScale * camera.zoom;
  const sx = viewport.width * 0.5 + rx * scale;
  const sy = viewport.height * 0.54 - (ry * sinP + dz * cosP) * scale;
  const depth = -ry * cosP + dz * sinP;

  return { x: sx, y: sy, depth };
}

export interface TerrainVerticalBounds3D {
  bottomZ: number;
  topZ: number;
  isHollow: boolean;
  isSunken: boolean;
  isFlatFootprint: boolean;
}

/**
 * Resolves true engine-truth 3D vertical extrusion bounds `[bottomZ, topZ]` for any `TerrainPiece`:
 * - Hollow/overhanging slabs, lofts & plank bridges (`undersideZ !== undefined`): strictly `[undersideZ, topZ]`
 *   preserving open air beneath the slab instead of filling down to `z = 0`.
 * - Sunken trenches (`floorZ < 0` walkable cavities): recessed `[floorZ, 0]` below ground grid.
 * - Solid walls, pillars, sills, hills & bastions: `[0, max(floorZ, blockingZ)]`.
 */
export function resolveTerrainPieceVerticalBounds(
  piece: TerrainPiece
): TerrainVerticalBounds3D {
  if (piece.undersideZ !== undefined) {
    const bot = roundCoord(piece.undersideZ);
    const rawTop = Math.max(piece.floorZ, piece.blockingZ);
    const top = roundCoord(Math.max(bot + 0.14, rawTop));
    return {
      bottomZ: bot,
      topZ: top,
      isHollow: true,
      isSunken: false,
      isFlatFootprint: false,
    };
  }

  const isSunken =
    piece.floorZ < -0.05 &&
    !isNonStandableBarrierPiece(piece) &&
    !piece.tags.includes("impassable");
  if (isSunken) {
    return {
      bottomZ: roundCoord(piece.floorZ),
      topZ: 0,
      isHollow: false,
      isSunken: true,
      isFlatFootprint: false,
    };
  }

  const rawTop = Math.max(piece.floorZ, piece.blockingZ);
  if (rawTop <= 0.08) {
    return {
      bottomZ: 0,
      topZ: 0.06,
      isHollow: false,
      isSunken: false,
      isFlatFootprint: true,
    };
  }

  return {
    bottomZ: 0,
    topZ: roundCoord(rawTop),
    isHollow: false,
    isSunken: false,
    isFlatFootprint: false,
  };
}

export const CUTAWAY_GROUND_WALL_STUMP_Z = 1.4;
export const WALL_QUAD_SUBDIVISION_MAX_INCHES = 1.25;
export const SUNKEN_FLOOR_Z_SEAM_TOL = 0.05;
export const SUNKEN_XY_SEAM_TOL = 0.05;
export const SKY_HIGH_LOS_VOLUME_MIN_BLOCKING_Z = 20;
export const SKY_HIGH_PLUME_CLEARANCE_ABOVE_SOLID_IN = 1.5;
export const SKY_HIGH_PLUME_MIN_HEIGHT_IN = 5.0;

/**
 * Rules-agnostic detector for infinite-height / sky-high non-standable LoS volume
 * blockers (`blockingZ >= 20"`), driven strictly by numeric elevation properties.
 */
export function isSkyHighLoSVolumePiece(piece: TerrainPiece): boolean {
  return (
    piece.blockingZ >= SKY_HIGH_LOS_VOLUME_MIN_BLOCKING_Z &&
    piece.floorZ < SKY_HIGH_LOS_VOLUME_MIN_BLOCKING_Z
  );
}

/**
 * Returns the tallest `< 20"` solid/standable terrain top elevation among `pieces`
 * (minimum `0"`), used to cap sky-high obscuring volumes cleanly above local cover/ruins.
 */
export function computeMaxSolidNonSkyTopZ(
  pieces: readonly TerrainPiece[]
): number {
  let maxTop = 0;
  for (const p of pieces) {
    if (isSkyHighLoSVolumePiece(p)) continue;
    const vb = resolveTerrainPieceVerticalBounds(p);
    if (vb.topZ < SKY_HIGH_LOS_VOLUME_MIN_BLOCKING_Z && vb.topZ > maxTop) {
      maxTop = vb.topZ;
    }
  }
  return roundCoord(maxTop);
}

/**
 * Computes the 3D Inspector visual extrusion top elevation for a piece (`M7F.9b`):
 * - Regular `< 20"` terrain returns its true engine `topZ`.
 * - Sky-high non-standable LoS volume blockers (`blockingZ >= 20"`) clamp visually to
 *   `Math.max(maxSolidNonSkyTopZ + 1.5, baseZ + 5.0)` so camera framing stays tight.
 */
export function resolveInspectorVisualTopZ(
  piece: TerrainPiece,
  contextPieces: readonly TerrainPiece[]
): number {
  const vb = resolveTerrainPieceVerticalBounds(piece);
  if (!isSkyHighLoSVolumePiece(piece)) {
    return vb.topZ;
  }
  const baseZ = vb.bottomZ;
  const maxSolidNonSkyTopZ = computeMaxSolidNonSkyTopZ(contextPieces);
  return roundCoord(
    Math.max(
      maxSolidNonSkyTopZ + SKY_HIGH_PLUME_CLEARANCE_ABOVE_SOLID_IN,
      baseZ + SKY_HIGH_PLUME_MIN_HEIGHT_IN
    )
  );
}

/**
 * Formats the header Z-range label for the 3D Inspector, showing `∞` when the
 * compound includes a sky-high obscuring LoS volume (`blockingZ >= 20"`).
 */
export function formatInspectorZRangeLabel(
  bounds: Pick<
    InspectableCompoundBounds,
    "minZ" | "maxZ" | "rawMaxZ" | "hasInfiniteHeightVolume"
  >
): string {
  const isInfinite =
    Boolean(bounds.hasInfiniteHeightVolume) ||
    (bounds.rawMaxZ !== undefined &&
      bounds.rawMaxZ >= SKY_HIGH_LOS_VOLUME_MIN_BLOCKING_Z);
  const maxLabel = isInfinite ? "∞" : formatSignedInches(bounds.maxZ);
  return `Z ${formatSignedInches(bounds.minZ)} → ${maxLabel}`;
}

export interface EdgeInterval {
  t0: number;
  t1: number;
}

/**
 * True when `piece` is a walkable recessed basin / sunken trench cavity (`floorZ < 0`).
 */
export function isSunkenBasinPiece(piece: TerrainPiece): boolean {
  return resolveTerrainPieceVerticalBounds(piece).isSunken;
}

/**
 * Subtracts interior edge intervals `[t0, t1]` along edge `edgeIndex` of a sunken
 * basin polygon that abut or lie inside any co-level sunken peer (`|ΔfloorZ| <= 0.05"`
 * within `<= seamTolerance` XY, default `0.05"`), handling full shared miter seams,
 * partial T-junction overlaps, and overlapping bays so multi-bay trenches extrude
 * strictly along their outer perimeter as one continuous excavated channel.
 */
export function computeSunkenExteriorEdgeIntervals(
  piece: TerrainPiece,
  edgeIndex: number,
  peers: readonly TerrainPiece[],
  seamTolerance = SUNKEN_XY_SEAM_TOL
): EdgeInterval[] {
  const pts = piece.points;
  const n = pts.length;
  if (n < 3 || edgeIndex < 0 || edgeIndex >= n || !isSunkenBasinPiece(piece)) {
    return [];
  }

  const v0 = pts[edgeIndex];
  const v1 = pts[(edgeIndex + 1) % n];
  const edgeLen = distance2D(v0, v1);
  if (edgeLen <= 1e-5) return [];

  const matchingPeers = peers.filter(
    (other) =>
      other.id !== piece.id &&
      other.points.length >= 3 &&
      isSunkenBasinPiece(other) &&
      Math.abs(other.floorZ - piece.floorZ) <= SUNKEN_FLOOR_Z_SEAM_TOL + 1e-6
  );
  if (matchingPeers.length === 0) {
    return [{ t0: 0, t1: 1 }];
  }

  const isCCW = signedPolygonArea2(pts) >= 0;
  const nOut = getPolygonEdgeOutwardNormal(v0, v1, isCCW);
  const dx = v1.x - v0.x;
  const dy = v1.y - v0.y;
  const lenSq = dx * dx + dy * dy;

  const rawTs: number[] = [0, 1];
  const peerEdgeMeta: Array<{
    peer: TerrainPiece;
    edges: Array<{ a: Point2D; b: Point2D; nOut: Point2D }>;
  }> = [];

  for (const peer of matchingPeers) {
    const oPts = peer.points;
    const oCCW = signedPolygonArea2(oPts) >= 0;
    const oEdges: Array<{ a: Point2D; b: Point2D; nOut: Point2D }> = [];
    for (let j = 0; j < oPts.length; j++) {
      const oa = oPts[j];
      const ob = oPts[(j + 1) % oPts.length];
      oEdges.push({
        a: oa,
        b: ob,
        nOut: getPolygonEdgeOutwardNormal(oa, ob, oCCW),
      });
      collectSegmentEdgeParamTs(v0, v1, oa, ob, rawTs);
      // Project peer vertices within XY seam tolerance so tiny-gap T-junctions split cleanly
      if (distanceToSegment(oa, v0, v1) <= seamTolerance + 1e-4) {
        const t = ((oa.x - v0.x) * dx + (oa.y - v0.y) * dy) / lenSq;
        if (t > 1e-5 && t < 1 - 1e-5) rawTs.push(t);
      }
      if (distanceToSegment(ob, v0, v1) <= seamTolerance + 1e-4) {
        const t = ((ob.x - v0.x) * dx + (ob.y - v0.y) * dy) / lenSq;
        if (t > 1e-5 && t < 1 - 1e-5) rawTs.push(t);
      }
    }
    peerEdgeMeta.push({ peer, edges: oEdges });
  }

  rawTs.sort((a, b) => a - b);
  const uniqueTs: number[] = [];
  for (const t of rawTs) {
    const clamped = Math.max(0, Math.min(1, t));
    if (
      uniqueTs.length === 0 ||
      clamped - uniqueTs[uniqueTs.length - 1] > 1e-5
    ) {
      uniqueTs.push(clamped);
    }
  }
  if (uniqueTs[0] !== 0) uniqueTs[0] = 0;
  if (uniqueTs[uniqueTs.length - 1] !== 1) {
    uniqueTs[uniqueTs.length - 1] = 1;
  }

  const kept: EdgeInterval[] = [];
  for (let k = 0; k < uniqueTs.length - 1; k++) {
    const t0 = uniqueTs[k];
    const t1 = uniqueTs[k + 1];
    if ((t1 - t0) * edgeLen <= 1e-4) continue;

    const tMid = (t0 + t1) * 0.5;
    const mid: Point2D = {
      x: v0.x + dx * tMid,
      y: v0.y + dy * tMid,
    };
    const tightProbe: Point2D = {
      x: mid.x + nOut.x * 0.005,
      y: mid.y + nOut.y * 0.005,
    };

    let isInteriorSeam = false;
    for (const { peer, edges } of peerEdgeMeta) {
      if (
        pointInPolygon(mid, peer.points) ||
        pointInPolygon(tightProbe, peer.points)
      ) {
        isInteriorSeam = true;
        break;
      }
      for (const oe of edges) {
        const d = distanceToSegment(mid, oe.a, oe.b);
        if (d > seamTolerance + 1e-5) continue;
        // Require opposing outward normals so perpendicular corners stay intact
        const normDot = nOut.x * oe.nOut.x + nOut.y * oe.nOut.y;
        if (normDot >= -0.5) continue;
        const seamProbe: Point2D = {
          x: mid.x + nOut.x * (d + 0.005),
          y: mid.y + nOut.y * (d + 0.005),
        };
        if (pointInPolygon(seamProbe, peer.points)) {
          isInteriorSeam = true;
          break;
        }
      }
      if (isInteriorSeam) break;
    }

    if (!isInteriorSeam) {
      if (kept.length > 0 && Math.abs(t0 - kept[kept.length - 1].t1) <= 1e-4) {
        kept[kept.length - 1].t1 = t1;
      } else {
        kept.push({ t0, t1 });
      }
    }
  }

  return kept;
}

/**
 * Predicate for `cutawayUpperFloors`: hides/ghosts overhanging slabs/bridges (`(undersideZ ?? 0) > 0`)
 * and elevated upper floors/decks/walls/parapets (`floorZ >= 2.0"`) so players can inspect ground-floor
 * interiors, rooms, and ground-level LoS clearly.
 */
export function isPieceCutawayGhosted(piece: TerrainPiece): boolean {
  if (piece.undersideZ !== undefined && piece.undersideZ > 0.05) {
    return true;
  }
  if (piece.floorZ >= 2.0 - 1e-4) {
    return true;
  }
  return false;
}

export interface CutawayVerticalBoundsResult {
  bounds: TerrainVerticalBounds3D;
  isCutawayGhosted: boolean;
  isClampedToStump: boolean;
  effectiveTopZ: number;
}

/**
 * Resolves effective vertical bounds when `cutawayUpperFloors` is toggled:
 * - Upper floors, lofts, bridges (`(undersideZ ?? 0) > 0` or `floorZ >= 2.0"`) are hidden/ghosted.
 * - Ground-anchored tall walls/pillars/barriers (`floorZ < 2.0"` and `topZ > 1.4"`) are clamped
 *   to a `1.4"` cutaway wall stump, preserving doorway/breach gaps and ground-floor room outlines.
 */
export function resolveCutawayEffectiveVerticalBounds(
  piece: TerrainPiece,
  cutawayUpperFloors: boolean,
  contextPieces?: readonly TerrainPiece[]
): CutawayVerticalBoundsResult {
  const bounds = resolveTerrainPieceVerticalBounds(piece);
  const isSkyHigh = isSkyHighLoSVolumePiece(piece);
  const cappedTopZ =
    isSkyHigh && contextPieces
      ? resolveInspectorVisualTopZ(piece, contextPieces)
      : bounds.topZ;
  const isRamp = isSlopedRampPiece(piece) || isWalkableRampPiece(piece);
  let isGroundAnchoredRamp = false;
  if (isRamp) {
    const grad = contextPieces
      ? resolveSlopedRampGradient(piece, contextPieces)
      : null;
    isGroundAnchoredRamp = grad
      ? grad.lowZ < 2.0 - 1e-4
      : piece.floorZ < 2.0 - 1e-4;
  }
  const isCutawayGhosted =
    cutawayUpperFloors && !isGroundAnchoredRamp && isPieceCutawayGhosted(piece);
  const isWallOrPillar =
    !isRamp &&
    (piece.partRole === "wall" ||
      piece.tags.includes("wall") ||
      piece.tags.includes("impassable") ||
      isNonStandableBarrierPiece(piece));
  const shouldClampToStump =
    cutawayUpperFloors &&
    !isCutawayGhosted &&
    !isRamp &&
    !isSkyHigh &&
    !bounds.isHollow &&
    !bounds.isSunken &&
    !bounds.isFlatFootprint &&
    piece.floorZ < 2.0 - 1e-4 &&
    cappedTopZ > CUTAWAY_GROUND_WALL_STUMP_Z + 1e-4 &&
    isWallOrPillar;

  return {
    bounds,
    isCutawayGhosted,
    isClampedToStump: shouldClampToStump,
    effectiveTopZ: shouldClampToStump
      ? CUTAWAY_GROUND_WALL_STUMP_Z
      : cappedTopZ,
  };
}

export interface SubdividedWallQuad3D {
  points: Point3D[];
  isFirstSegment: boolean;
  isLastSegment: boolean;
}

/**
 * Subdivides a vertical wall quad `(p0 -> p1) × [zBottom..zTop]` into `<= maxSegmentLength`
 * sub-quads prior to Painter's back-to-front depth sorting so unit cylinders standing behind
 * long outer walls never poke visually through the wall face at oblique yaw angles.
 */
export function subdivideVerticalWallQuad(
  p0: Point2D,
  p1: Point2D,
  zBottom: number,
  zTop: number,
  maxSegmentLength = WALL_QUAD_SUBDIVISION_MAX_INCHES
): SubdividedWallQuad3D[] {
  const segLen = distance2D(p0, p1);
  const maxSeg = Math.max(0.25, maxSegmentLength);
  if (segLen <= maxSeg + 1e-4) {
    return [
      {
        points: [
          { x: p0.x, y: p0.y, z: zBottom },
          { x: p1.x, y: p1.y, z: zBottom },
          { x: p1.x, y: p1.y, z: zTop },
          { x: p0.x, y: p0.y, z: zTop },
        ],
        isFirstSegment: true,
        isLastSegment: true,
      },
    ];
  }

  const count = Math.ceil(segLen / maxSeg);
  const out: SubdividedWallQuad3D[] = [];
  for (let i = 0; i < count; i++) {
    const t0 = i / count;
    const t1 = (i + 1) / count;
    const a: Point2D = {
      x: roundCoord(p0.x + (p1.x - p0.x) * t0),
      y: roundCoord(p0.y + (p1.y - p0.y) * t0),
    };
    const b: Point2D = {
      x: roundCoord(p0.x + (p1.x - p0.x) * t1),
      y: roundCoord(p0.y + (p1.y - p0.y) * t1),
    };
    out.push({
      points: [
        { x: a.x, y: a.y, z: zBottom },
        { x: b.x, y: b.y, z: zBottom },
        { x: b.x, y: b.y, z: zTop },
        { x: a.x, y: a.y, z: zTop },
      ],
      isFirstSegment: i === 0,
      isLastSegment: i === count - 1,
    });
  }
  return out;
}

/**
 * Subdivides a sloped trapezoidal/triangular vertical side-cheek quad `(p0 -> p1)`
 * from `zBottom` up to linearly varying `(zTop0 -> zTop1)` into `<= maxSegmentLength`
 * sub-quads so nearby unit cylinders depth-sort cleanly with zero Z-fighting.
 */
export function subdivideSlopedVerticalWallQuad(
  p0: Point2D,
  p1: Point2D,
  zBottom: number,
  zTop0: number,
  zTop1: number,
  maxSegmentLength = WALL_QUAD_SUBDIVISION_MAX_INCHES
): SubdividedWallQuad3D[] {
  const segLen = distance2D(p0, p1);
  const maxSeg = Math.max(0.25, maxSegmentLength);
  const count = segLen <= maxSeg + 1e-4 ? 1 : Math.ceil(segLen / maxSeg);
  const out: SubdividedWallQuad3D[] = [];
  for (let i = 0; i < count; i++) {
    const t0 = i / count;
    const t1 = (i + 1) / count;
    const a: Point2D = {
      x: roundCoord(p0.x + (p1.x - p0.x) * t0),
      y: roundCoord(p0.y + (p1.y - p0.y) * t0),
    };
    const b: Point2D = {
      x: roundCoord(p0.x + (p1.x - p0.x) * t1),
      y: roundCoord(p0.y + (p1.y - p0.y) * t1),
    };
    const za = roundCoord(zTop0 + (zTop1 - zTop0) * t0);
    const zb = roundCoord(zTop0 + (zTop1 - zTop0) * t1);
    if (Math.max(za, zb) <= zBottom + 0.03) continue;
    out.push({
      points: [
        { x: a.x, y: a.y, z: zBottom },
        { x: b.x, y: b.y, z: zBottom },
        { x: b.x, y: b.y, z: zb },
        { x: a.x, y: a.y, z: za },
      ],
      isFirstSegment: i === 0,
      isLastSegment: i === count - 1,
    });
  }
  return out;
}

/**
 * Subdivides elongated 4-vertex horizontal wall top caps (`> maxSegmentLength`) along their
 * longest edge pair so top caps sort consistently alongside their subdivided vertical side faces.
 */
function subdivideHorizontalStripQuad(
  pts: readonly Point2D[],
  z: number,
  maxSegmentLength = WALL_QUAD_SUBDIVISION_MAX_INCHES
): SubdividedWallQuad3D[] {
  if (pts.length !== 4) {
    return [
      {
        points: pts.map((p) => ({ x: p.x, y: p.y, z })),
        isFirstSegment: true,
        isLastSegment: true,
      },
    ];
  }
  const len01 = distance2D(pts[0], pts[1]);
  const len12 = distance2D(pts[1], pts[2]);
  const maxSeg = Math.max(0.25, maxSegmentLength);
  const longLen = Math.max(len01, len12);
  if (longLen <= maxSeg + 1e-4) {
    return [
      {
        points: pts.map((p) => ({ x: p.x, y: p.y, z })),
        isFirstSegment: true,
        isLastSegment: true,
      },
    ];
  }
  const count = Math.ceil(longLen / maxSeg);
  const splitAlong01 = len01 >= len12;
  const out: SubdividedWallQuad3D[] = [];
  for (let i = 0; i < count; i++) {
    const t0 = i / count;
    const t1 = (i + 1) / count;
    if (splitAlong01) {
      const a0 = {
        x: roundCoord(pts[0].x + (pts[1].x - pts[0].x) * t0),
        y: roundCoord(pts[0].y + (pts[1].y - pts[0].y) * t0),
        z,
      };
      const a1 = {
        x: roundCoord(pts[0].x + (pts[1].x - pts[0].x) * t1),
        y: roundCoord(pts[0].y + (pts[1].y - pts[0].y) * t1),
        z,
      };
      const b1 = {
        x: roundCoord(pts[3].x + (pts[2].x - pts[3].x) * t1),
        y: roundCoord(pts[3].y + (pts[2].y - pts[3].y) * t1),
        z,
      };
      const b0 = {
        x: roundCoord(pts[3].x + (pts[2].x - pts[3].x) * t0),
        y: roundCoord(pts[3].y + (pts[2].y - pts[3].y) * t0),
        z,
      };
      out.push({
        points: [a0, a1, b1, b0],
        isFirstSegment: i === 0,
        isLastSegment: i === count - 1,
      });
    } else {
      const a0 = {
        x: roundCoord(pts[1].x + (pts[2].x - pts[1].x) * t0),
        y: roundCoord(pts[1].y + (pts[2].y - pts[1].y) * t0),
        z,
      };
      const a1 = {
        x: roundCoord(pts[1].x + (pts[2].x - pts[1].x) * t1),
        y: roundCoord(pts[1].y + (pts[2].y - pts[1].y) * t1),
        z,
      };
      const b1 = {
        x: roundCoord(pts[0].x + (pts[3].x - pts[0].x) * t1),
        y: roundCoord(pts[0].y + (pts[3].y - pts[0].y) * t1),
        z,
      };
      const b0 = {
        x: roundCoord(pts[0].x + (pts[3].x - pts[0].x) * t0),
        y: roundCoord(pts[0].y + (pts[3].y - pts[0].y) * t0),
        z,
      };
      out.push({
        points: [b0, a0, a1, b1],
        isFirstSegment: i === 0,
        isLastSegment: i === count - 1,
      });
    }
  }
  return out;
}

export interface Unit3DCylinderSpec {
  standingHeight: number;
  effHeight: number;
  isDown: boolean;
  hasStandingReferenceCage: boolean;
  activeTopZ: number;
  referenceCageTopZ: number;
}

/**
 * Resolves exact 3D cylinder heights & Down standing-height reference cage metadata
 * for any deployed unit or parked `👁 SCOUT` ghost.
 */
export function resolveUnit3DCylinderSpec(
  profile: UnitProfile,
  unitFlags: readonly string[],
  z: number,
  statusFlags: RulesetConstants["statusFlags"]
): Unit3DCylinderSpec {
  const standingHeight = roundCoord(Math.max(0.25, profile.silhouetteHeight));
  const effHeight = roundCoord(
    getEffectiveSilhouetteHeight(
      profile,
      { x: 0, y: 0, z, rot: 0, markers: {}, flags: [...unitFlags] },
      statusFlags
    )
  );
  const isDown =
    unitFlags.includes("down") ||
    statusFlags.some((f) => f.halvesHeight && unitFlags.includes(f.id));
  return {
    standingHeight,
    effHeight,
    isDown,
    hasStandingReferenceCage: isDown && standingHeight > effHeight + 0.05,
    activeTopZ: roundCoord(z + effHeight),
    referenceCageTopZ: roundCoord(z + standingHeight),
  };
}

export interface WallFaceApertureCutout {
  kind: "window" | "door" | "breach";
  uMin: number;
  uMax: number;
  bottomZ: number;
  topZ: number;
}

export interface SlicedWallQuad {
  uMin: number;
  uMax: number;
  zBottom: number;
  zTop: number;
}

/**
 * Exact 2D `(u, z)` wall-face cutter: slices a rectangular wall face `[uMin..uMax] × [zBottom..zTop]`
 * around any list of `[uMin..uMax] × [bottomZ..topZ]` aperture openings (`window`, `door`, `breach`),
 * returning the non-overlapping solid masonry sub-quads (jambs, sill below `bottomZ`, lintel above `topZ`)
 * while leaving each aperture visibly cut out of the wall face.
 */
export function sliceWallFaceAroundApertures(input: {
  uMin: number;
  uMax: number;
  zBottom: number;
  zTop: number;
  apertures: readonly WallFaceApertureCutout[];
}): SlicedWallQuad[] {
  const eps = 1e-4;
  if (input.uMax - input.uMin <= eps || input.zTop - input.zBottom <= eps) {
    return [];
  }

  let quads: SlicedWallQuad[] = [
    {
      uMin: input.uMin,
      uMax: input.uMax,
      zBottom: input.zBottom,
      zTop: input.zTop,
    },
  ];

  for (const ap of input.apertures) {
    const au0 = Math.min(ap.uMin, ap.uMax);
    const au1 = Math.max(ap.uMin, ap.uMax);
    const az0 = Math.min(ap.bottomZ, ap.topZ);
    const az1 = Math.max(ap.bottomZ, ap.topZ);
    if (au1 - au0 <= eps || az1 - az0 <= eps) continue;

    const next: SlicedWallQuad[] = [];
    for (const q of quads) {
      const ou0 = Math.max(q.uMin, au0);
      const ou1 = Math.min(q.uMax, au1);
      const oz0 = Math.max(q.zBottom, az0);
      const oz1 = Math.min(q.zTop, az1);

      if (ou1 - ou0 <= eps || oz1 - oz0 <= eps) {
        next.push(q);
        continue;
      }

      // Left jamb
      if (ou0 - q.uMin > eps) {
        next.push({
          uMin: q.uMin,
          uMax: ou0,
          zBottom: q.zBottom,
          zTop: q.zTop,
        });
      }
      // Right jamb
      if (q.uMax - ou1 > eps) {
        next.push({
          uMin: ou1,
          uMax: q.uMax,
          zBottom: q.zBottom,
          zTop: q.zTop,
        });
      }
      // Sill below opening
      if (oz0 - q.zBottom > eps) {
        next.push({
          uMin: ou0,
          uMax: ou1,
          zBottom: q.zBottom,
          zTop: oz0,
        });
      }
      // Lintel above opening
      if (q.zTop - oz1 > eps) {
        next.push({
          uMin: ou0,
          uMax: ou1,
          zBottom: oz1,
          zTop: q.zTop,
        });
      }
    }
    quads = next;
  }

  return quads;
}

export interface CompoundApertureOpening {
  pieceId: string;
  kind: "window" | "door" | "breach";
  points: Point2D[];
  bottomZ: number;
  topZ: number;
  label: string;
}

/**
 * Extracts visible `[bottomZ, topZ]` aperture cutout volumes from a compound's terrain pieces
 * (windows with physical sill height `bottomZ = sill.blockingZ` up to co-located lintel `undersideZ`,
 * doorways `[0, lintel.undersideZ]`, and full-height breaches `[0, wallTop]`).
 */
export function collectCompoundApertureOpenings(
  pieces: readonly TerrainPiece[]
): CompoundApertureOpening[] {
  const openings: CompoundApertureOpening[] = [];
  const maxWallZ = Math.max(
    3.0,
    ...pieces
      .filter((p) => p.partRole === "wall" || p.tags.includes("wall"))
      .map((p) => Math.max(p.floorZ, p.blockingZ))
  );

  for (const piece of pieces) {
    if (piece.points.length < 3) continue;
    const classified = classifyMultiFloorAperturePiece(piece, pieces);
    if (!classified) continue;

    if (classified.kind === "breach_both") {
      openings.push({
        pieceId: piece.id,
        kind: "breach",
        points: piece.points,
        bottomZ: 0,
        topZ: roundCoord(maxWallZ),
        label: "BREACH",
      });
      continue;
    }

    if (classified.kind === "door_ground") {
      const topZ =
        piece.undersideZ !== undefined && piece.undersideZ > 0.5
          ? roundCoord(piece.undersideZ)
          : 2.5;
      openings.push({
        pieceId: piece.id,
        kind: "door",
        points: piece.points,
        bottomZ: 0,
        topZ,
        label: `DOOR 0"→${topZ}"`,
      });
      continue;
    }

    if (piece.partRole === "window") {
      const sillTop = roundCoord(piece.blockingZ);
      const center = polygonCentroid(piece.points);
      // Look for co-located overhead lintel wall or upper window sill above this sill
      let lintelBottom: number | null = null;
      for (const other of pieces) {
        if (other.id === piece.id || other.points.length < 3) continue;
        if (other.undersideZ === undefined || other.undersideZ <= sillTop + 0.15) {
          continue;
        }
        const oc = polygonCentroid(other.points);
        if (
          distance2D(center, oc) < 0.45 ||
          pointInPolygon(center, other.points) ||
          pointInPolygon(oc, piece.points)
        ) {
          if (lintelBottom === null || other.undersideZ < lintelBottom) {
            lintelBottom = other.undersideZ;
          }
        }
      }
      // If no co-located overhead lintel exists, extend the open window void up to the
      // adjacent wall topZ so welded wall-window runs show a crisp cutout height.
      let adjacentWallTopZ: number | null = null;
      if (lintelBottom === null) {
        for (const other of pieces) {
          if (other.id === piece.id || other.points.length < 3) continue;
          if (other.partRole !== "wall" && !other.tags.includes("wall")) {
            continue;
          }
          const wallTop = Math.max(other.floorZ, other.blockingZ);
          if (wallTop <= sillTop + 0.15) continue;
          if (arePolygonsTouchingOrAdjacent(piece.points, other.points, 0.15)) {
            if (adjacentWallTopZ === null || wallTop < adjacentWallTopZ) {
              adjacentWallTopZ = wallTop;
            }
          }
        }
      }
      const openTop = roundCoord(
        lintelBottom ?? adjacentWallTopZ ?? sillTop + 1.5
      );
      openings.push({
        pieceId: piece.id,
        kind: "window",
        points: piece.points,
        bottomZ: sillTop,
        topZ: openTop,
        label: `WIN ${sillTop}"→${openTop}"`,
      });
    }
  }

  return openings;
}

export interface InspectableCompoundBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  /** Visual/camera-framed max Z (capping `blockingZ >= 20"` sky-high volumes). */
  maxZ: number;
  /** True engine-truth max Z before visual plume capping. */
  rawMaxZ?: number;
  /** True when any primary piece in the compound is a sky-high volume (`blockingZ >= 20"`). */
  hasInfiniteHeightVolume?: boolean;
  cx: number;
  cy: number;
  cz: number;
  radiusXY: number;
}

export interface InspectableCompoundResult {
  seedTerrainId: string | null;
  objectiveMarkerId: string | null;
  compoundId: string | null;
  title: string;
  pieces: TerrainPiece[];
  nearbyPieces: TerrainPiece[];
  objectives: Array<{ marker: ScenarioMarker; objFloorZ: number }>;
  apertures: CompoundApertureOpening[];
  bounds: InspectableCompoundBounds;
}

export interface ExtractInspectableCompoundInput {
  state: MatchState;
  terrainId?: string | null;
  objectiveMarkerId?: string | null;
  /** Optional bounding margin in inches to gather contextual nearby terrain (default `0`; set `2.0` when inspecting LoS rays). */
  includeMarginInches?: number;
  /** Optional active LoS ray endpoints; any terrain touching the ray inside expanded bounds joins `nearbyPieces`. */
  rayPoints?: readonly Point2D[];
  impassableTag?: string;
}

function computePolygonAabb(points: readonly Point2D[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, maxX, minY, maxY };
}

function aabbOverlapsWithMargin(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
  margin: number
): boolean {
  return (
    a.maxX + margin >= b.minX &&
    a.minX - margin <= b.maxX &&
    a.maxY + margin >= b.minY &&
    a.minY - margin <= b.maxY
  );
}

/**
 * Rules-agnostic compound grouper for the 3D Piece & LoS Inspector:
 * Given a clicked `TerrainPiece` (or Objective marker), flood-fills all connected/overlapping
 * pieces belonging to the same compound (`compoundId` match, overlapping multi-story ruin polygons,
 * stitched courtyard/annex pieces, or touching stairs/ladders/parapets within `0.25"`), plus
 * optional nearby terrain within `includeMarginInches` (`+2.0"` when a LoS ray crosses the compound).
 */
export function extractInspectableCompound(
  input: ExtractInspectableCompoundInput
): InspectableCompoundResult | null {
  const { state } = input;
  const terrain = state.terrain;
  const impassableTag = input.impassableTag ?? "impassable";

  let objectiveMarker: ScenarioMarker | null = null;
  if (input.objectiveMarkerId) {
    objectiveMarker =
      state.scenarioMarkers.find((m) => m.id === input.objectiveMarkerId) ??
      null;
  }

  let seedPiece: TerrainPiece | null = null;
  if (input.terrainId) {
    seedPiece = terrain.find((t) => t.id === input.terrainId) ?? null;
  }

  if (!seedPiece && objectiveMarker) {
    // Prefer a compound or non-smoke piece containing (or within 1.0" of) the Objective
    let bestCandidate: TerrainPiece | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    const mPt = { x: objectiveMarker.x, y: objectiveMarker.y };
    for (let i = terrain.length - 1; i >= 0; i--) {
      const p = terrain[i];
      if (p.points.length < 3 || p.tags.includes("smoke")) continue;
      if (pointInPolygon(mPt, p.points)) {
        if (!bestCandidate || (p.compoundId && !bestCandidate.compoundId)) {
          bestCandidate = p;
          bestDist = 0;
          if (p.compoundId) break;
        }
      } else {
        const d = distanceToPolygonEdges(mPt, p.points);
        if (d <= 1.0 && d < bestDist) {
          bestDist = d;
          bestCandidate = p;
        }
      }
    }
    seedPiece = bestCandidate;
  }

  if (!seedPiece && !objectiveMarker) return null;

  const compoundIds = new Set<string>();
  const pieces: TerrainPiece[] = [];
  const seedIsTrench = Boolean(
    seedPiece &&
      (seedPiece.partRole === "trench_lane" ||
        (seedPiece.floorZ < -0.1 && seedPiece.tags.includes("trench")))
  );
  const seedIsSkyVolume = Boolean(
    seedPiece &&
      (seedPiece.tags.includes("smoke") || isSkyHighLoSVolumePiece(seedPiece))
  );

  if (seedPiece) {
    const queue: TerrainPiece[] = [seedPiece];
    compoundIds.add(seedPiece.id);

    while (queue.length > 0) {
      const cur = queue.shift()!;
      pieces.push(cur);

      for (const other of terrain) {
        if (compoundIds.has(other.id) || other.points.length < 3) continue;
        if (
          (other.tags.includes("smoke") || isSkyHighLoSVolumePiece(other)) &&
          !seedIsSkyVolume
        ) {
          continue;
        }

        const sameCompoundId = Boolean(
          cur.compoundId &&
            other.compoundId &&
            cur.compoundId === other.compoundId
        );
        if (sameCompoundId) {
          compoundIds.add(other.id);
          queue.push(other);
          continue;
        }

        // Prevent a clicked ruin near a board-spanning trench network from pulling in unrelated trench lanes
        const otherIsUnrelatedTrench =
          !seedIsTrench &&
          (other.partRole === "trench_lane" ||
            (other.floorZ < -0.1 && other.tags.includes("trench"))) &&
          (!seedPiece.compoundId || other.compoundId !== seedPiece.compoundId);
        if (otherIsUnrelatedTrench) continue;

        if (arePolygonsTouchingOrAdjacent(cur.points, other.points, 0.25)) {
          compoundIds.add(other.id);
          queue.push(other);
        }
      }
    }
  }

  // Compute primary compound XY bounds first so nearby context can inform sky-high plume capping
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = 0;
  let maxZ = 1.5;
  let rawMaxZ = 1.5;
  let hasInfiniteHeightVolume = false;

  if (pieces.length > 0) {
    for (const p of pieces) {
      const vb = resolveTerrainPieceVerticalBounds(p);
      if (vb.bottomZ < minZ) minZ = vb.bottomZ;
      if (vb.topZ > rawMaxZ) rawMaxZ = vb.topZ;
      if (isSkyHighLoSVolumePiece(p)) hasInfiniteHeightVolume = true;
      for (const pt of p.points) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }
  } else if (objectiveMarker) {
    minX = objectiveMarker.x - 3.0;
    maxX = objectiveMarker.x + 3.0;
    minY = objectiveMarker.y - 3.0;
    maxY = objectiveMarker.y + 3.0;
    minZ = Math.min(0, objectiveMarker.z);
    maxZ = Math.max(2.5, objectiveMarker.z + 2.0);
    rawMaxZ = maxZ;
  }

  const baseBox = { minX, maxX, minY, maxY };
  const margin = Math.max(
    0,
    input.includeMarginInches ??
      (input.rayPoints && input.rayPoints.length > 0 ? 2.0 : 0)
  );
  const nearbyPieces: TerrainPiece[] = [];

  if (margin > 0) {
    for (const other of terrain) {
      if (compoundIds.has(other.id) || other.points.length < 3) continue;
      const oBox = computePolygonAabb(other.points);
      if (aabbOverlapsWithMargin(baseBox, oBox, margin)) {
        nearbyPieces.push(other);
      }
    }
  }

  const allTerrainForObj = [...pieces, ...nearbyPieces];
  if (pieces.length > 0) {
    for (const p of pieces) {
      const visTop = resolveInspectorVisualTopZ(p, allTerrainForObj);
      if (visTop > maxZ) maxZ = visTop;
    }
  }
  const objectives: Array<{ marker: ScenarioMarker; objFloorZ: number }> = [];
  for (const m of state.scenarioMarkers) {
    if (m.kind !== "objective") continue;
    if (m.carriedByUnitId && state.units[m.carriedByUnitId]) continue;
    const inBounds =
      m.id === objectiveMarker?.id ||
      (m.x >= minX - 1.0 &&
        m.x <= maxX + 1.0 &&
        m.y >= minY - 1.0 &&
        m.y <= maxY + 1.0);
    if (!inBounds) continue;
    const objFloorZ = resolveObjectiveStandableFloorZ(
      { x: m.x, y: m.y },
      terrain,
      impassableTag
    );
    objectives.push({ marker: m, objFloorZ });
    if (objFloorZ + 0.5 > maxZ) maxZ = objFloorZ + 0.5;
    if (objFloorZ + 0.5 > rawMaxZ) rawMaxZ = objFloorZ + 0.5;
  }

  const cx = roundCoord((minX + maxX) * 0.5);
  const cy = roundCoord((minY + maxY) * 0.5);
  const cz = roundCoord((minZ + maxZ) * 0.5);
  const spanX = Math.max(2.0, maxX - minX);
  const spanY = Math.max(2.0, maxY - minY);
  const radiusXY = roundCoord(Math.hypot(spanX * 0.5, spanY * 0.5));

  const rawTitle = seedPiece
    ? seedPiece.compoundLabel ?? seedPiece.label
    : objectiveMarker?.label ?? "Terrain Piece";
  const title = formatTerrainDisplayName(rawTitle, "tactical");

  return {
    seedTerrainId: seedPiece?.id ?? null,
    objectiveMarkerId: objectiveMarker?.id ?? null,
    compoundId: seedPiece?.compoundId ?? null,
    title,
    pieces,
    nearbyPieces,
    objectives,
    apertures: collectCompoundApertureOpenings(allTerrainForObj),
    bounds: {
      minX: roundCoord(minX),
      maxX: roundCoord(maxX),
      minY: roundCoord(minY),
      maxY: roundCoord(maxY),
      minZ: roundCoord(minZ),
      maxZ: roundCoord(maxZ),
      rawMaxZ: roundCoord(rawMaxZ),
      hasInfiniteHeightVolume,
      cx,
      cy,
      cz,
      radiusXY,
    },
  };
}

export interface Inspector3DRaySpec {
  id: string;
  observerId: string;
  targetId: string;
  label?: string;
  isIndirectNoLoS?: boolean;
  /** Optional explicit cover tag override (e.g. `"COVER"`, `"CLEAR (IGN. COVER)"`, `"INDIRECT (NO LOS)"`). */
  statusOverride?: string;
  /** Optional projected state (e.g. `👁 SCOUT` ghosts) used instead of raw `MatchState`. */
  stateOverride?: MatchState;
}

export interface Inspector3DRayTraceResult {
  id: string;
  observerId: string;
  targetId: string;
  observerCode: string;
  targetCode: string;
  eyePoint: Point3D;
  targetTopPoint: Point3D;
  targetMidPoint: Point3D;
  targetBasePoint: Point3D;
  status: LoSStatus;
  isIndirectNoLoS: boolean;
  statusLabel: string;
  los: LoSResult25D;
  /** Exact 3D occlusion point of the highest ray (`topRay`, or `midRay`/`baseRay` if `PARTIAL`). */
  hitPoint3D: (Point3D & { blockerLabel: string }) | null;
  /** When `PARTIAL`, exact 3D occlusion point where the lower base ray clips a sill/wall. */
  partialClipPoint3D: (Point3D & { blockerLabel: string }) | null;
}

function findUnitProfileById(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function resolveBlockerLabelAtDist(
  los: LoSResult25D,
  clipDist: number,
  clipZ: number
): string {
  for (const iv of los.intervals) {
    if (clipDist < iv.dStart - 0.05 || clipDist > iv.dEnd + 0.05) continue;
    if (iv.unitBodies) {
      for (const ub of iv.unitBodies) {
        if (clipZ >= ub.bottomZ - 0.08 && clipZ <= ub.topZ + 0.08) {
          return `[${ub.code}] Body`;
        }
      }
    }
    if (iv.slabs) {
      for (const slab of iv.slabs) {
        if (clipZ >= slab.bottomZ - 0.08 && clipZ <= slab.topZ + 0.08) {
          return slab.label;
        }
      }
    }
    if (iv.label) return iv.label;
  }
  return "Terrain";
}

/**
 * Evaluates a live 3D `computeLoS25D` sightline ray between two units, extracting exact 3D
 * eye/target endpoints and exact 3D hit/occlusion point coordinates `(x, y, z)` on any
 * blocking wall, window sill, loft slab, or interposing `baseRadius * 0.5` body-core cylinder.
 */
export function computeInspector3DRayTrace(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  ray: Inspector3DRaySpec;
}): Inspector3DRayTraceResult | null {
  const effectiveState = input.ray.stateOverride ?? input.state;
  const obsProf = findUnitProfileById(effectiveState, input.ray.observerId);
  const obsState = effectiveState.units[input.ray.observerId];
  const tgtProf = findUnitProfileById(effectiveState, input.ray.targetId);
  const tgtState = effectiveState.units[input.ray.targetId];
  if (!obsProf || !obsState || !tgtProf || !tgtState) return null;

  const unitOccluders = collectMatchStateUnitLoSOccluders(
    effectiveState,
    input.ruleset.statusFlags,
    [obsProf.id, tgtProf.id]
  );
  const los = computeLoS25D({
    observerProfile: obsProf,
    observerState: obsState,
    targetProfile: tgtProf,
    targetState: tgtState,
    terrain: effectiveState.terrain,
    statusFlags: input.ruleset.statusFlags,
    infiniteHeightTags: input.ruleset.los?.infiniteHeightTags,
    unitOccluders,
  });

  const segLen = Math.max(1e-5, distance2D(los.p1, los.p2));
  const pointAlongRay = (clipDist: number, clipZ: number): Point3D => {
    const t = Math.max(0, Math.min(1, clipDist / segLen));
    return {
      x: roundCoord(los.p1.x + (los.p2.x - los.p1.x) * t),
      y: roundCoord(los.p1.y + (los.p2.y - los.p1.y) * t),
      z: roundCoord(clipZ),
    };
  };

  let hitPoint3D: (Point3D & { blockerLabel: string }) | null = null;
  if (los.status === "BLOCKED") {
    const blockedSample =
      (!los.topRay.clear && los.topRay.clipDist != null ? los.topRay : null) ??
      (!los.midRay.clear && los.midRay.clipDist != null ? los.midRay : null) ??
      (!los.baseRay.clear && los.baseRay.clipDist != null ? los.baseRay : null);
    if (
      blockedSample &&
      blockedSample.clipDist != null &&
      blockedSample.clipZ != null
    ) {
      const pt = pointAlongRay(blockedSample.clipDist, blockedSample.clipZ);
      hitPoint3D = {
        ...pt,
        blockerLabel: resolveBlockerLabelAtDist(
          los,
          blockedSample.clipDist,
          blockedSample.clipZ
        ),
      };
    }
  }

  let partialClipPoint3D: (Point3D & { blockerLabel: string }) | null = null;
  if (
    los.status === "PARTIAL" &&
    !los.baseRay.clear &&
    los.baseRay.clipDist != null &&
    los.baseRay.clipZ != null
  ) {
    const pt = pointAlongRay(los.baseRay.clipDist, los.baseRay.clipZ);
    partialClipPoint3D = {
      ...pt,
      blockerLabel: resolveBlockerLabelAtDist(
        los,
        los.baseRay.clipDist,
        los.baseRay.clipZ
      ),
    };
  }

  const isIndirectNoLoS = Boolean(input.ray.isIndirectNoLoS);
  const statusLabel =
    input.ray.statusOverride ??
    (isIndirectNoLoS
      ? "INDIRECT (NO LOS)"
      : los.status === "BLOCKED"
      ? "✕ BLOCKED"
      : los.status === "PARTIAL"
      ? "COVER"
      : "✓ CLEAR");

  return {
    id: input.ray.id,
    observerId: obsProf.id,
    targetId: tgtProf.id,
    observerCode: obsProf.code,
    targetCode: tgtProf.code,
    eyePoint: { x: los.p1.x, y: los.p1.y, z: roundCoord(los.eyeZ) },
    targetTopPoint: { x: los.p2.x, y: los.p2.y, z: roundCoord(los.z2 + los.h2) },
    targetMidPoint: {
      x: los.p2.x,
      y: los.p2.y,
      z: roundCoord(los.z2 + los.h2 * 0.5),
    },
    targetBasePoint: { x: los.p2.x, y: los.p2.y, z: roundCoord(los.z2) },
    status: los.status,
    isIndirectNoLoS,
    statusLabel,
    los,
    hitPoint3D,
    partialClipPoint3D,
  };
}

export interface Inspector3DRenderOptions {
  state: MatchState;
  ruleset: RulesetConstants;
  compound: InspectableCompoundResult;
  camera: Inspector3DCamera;
  viewportWidth: number;
  viewportHeight: number;
  cutawayUpperFloors: boolean;
  highlightApertures: boolean;
  scoutGhosts?: ReadonlyMap<string, ScoutGhostPose>;
  activeRays?: readonly Inspector3DRaySpec[];
}

interface RenderQuad3D {
  points: Point3D[];
  fill: string;
  stroke: string | null;
  lineWidth: number;
  dash?: number[];
  alpha?: number;
  layerBias: number;
  /** True for opaque vertical walls/pillars and solid upper loft slabs that can occlude units behind/beneath them. */
  isSolidOccluder?: boolean;
  /** Optional edge stroke mask for subdivided quad seams (`[e01, e12, e23, e30]`) to hide interior split seams. */
  edgeStrokeMask?: readonly [boolean, boolean, boolean, boolean];
  /** Optional subtle grade-direction tread lines rendered across a sloped ramp deck. */
  treadLines3D?: ReadonlyArray<readonly [Point3D, Point3D]>;
  treadStroke?: string;
}

export interface MaterialColors3D {
  topFill: string;
  sideFillLight: string;
  sideFillDark: string;
  stroke: string;
  isNonStandableRim: boolean;
}

/**
 * Resolves 3D surface fill/stroke palette for any `TerrainPiece` (`M7F.9`):
 * Solid windowsill bases (`[floorZ, blockingZ]`), doorway overhead lintels
 * (`[undersideZ, topZ]`), and adjacent `wall` blocks share the exact same cohesive
 * masonry wall fill/stroke palette so welded wall-window-pillar runs read as one structure.
 */
export function resolvePiece3DMaterial(
  piece: TerrainPiece,
  vb: TerrainVerticalBounds3D,
  highlightApertures: boolean
): MaterialColors3D {
  const isNonStandable =
    isNonStandableBarrierPiece(piece) || piece.tags.includes("non_standable");
  if (piece.tags.includes("smoke") || isSkyHighLoSVolumePiece(piece)) {
    return {
      topFill: INSPECTOR_3D_VOLUME_PLUME_THEME.topWashFill,
      sideFillLight: INSPECTOR_3D_VOLUME_PLUME_THEME.sideFillLight,
      sideFillDark: INSPECTOR_3D_VOLUME_PLUME_THEME.sideFillDark,
      stroke: INSPECTOR_3D_VOLUME_PLUME_THEME.rimStroke,
      isNonStandableRim: false,
    };
  }
  if (vb.isSunken) {
    return {
      topFill: "rgba(38, 28, 22, 0.92)",
      sideFillLight: "rgba(74, 56, 40, 0.88)",
      sideFillDark: "rgba(50, 38, 28, 0.92)",
      stroke: TERRAIN_MATERIAL_THEME.sunkenTrench.stroke,
      isNonStandableRim: false,
    };
  }
  if (piece.partRole === "window") {
    return {
      topFill: INSPECTOR_3D_MASONRY_THEME.wall.topFill,
      sideFillLight: INSPECTOR_3D_MASONRY_THEME.wall.sideFillLight,
      sideFillDark: INSPECTOR_3D_MASONRY_THEME.wall.sideFillDark,
      stroke: highlightApertures
        ? INSPECTOR_3D_MASONRY_THEME.aperture.windowFrameStrokeXRay
        : INSPECTOR_3D_MASONRY_THEME.wall.stroke,
      isNonStandableRim: true,
    };
  }
  if (piece.partRole === "doorway") {
    return {
      topFill: INSPECTOR_3D_MASONRY_THEME.wall.topFill,
      sideFillLight: INSPECTOR_3D_MASONRY_THEME.wall.sideFillLight,
      sideFillDark: INSPECTOR_3D_MASONRY_THEME.wall.sideFillDark,
      stroke: highlightApertures
        ? INSPECTOR_3D_MASONRY_THEME.aperture.doorFrameStrokeXRay
        : INSPECTOR_3D_MASONRY_THEME.wall.stroke,
      isNonStandableRim: true,
    };
  }
  if (piece.partRole === "breach" || piece.tags.includes("aperture_breach_both")) {
    return {
      topFill: highlightApertures
        ? INSPECTOR_3D_MASONRY_THEME.aperture.breachFrameFillXRay
        : INSPECTOR_3D_MASONRY_THEME.aperture.breachThresholdFillDefault,
      sideFillLight: highlightApertures
        ? "rgba(34, 211, 238, 0.12)"
        : "rgba(34, 211, 238, 0.03)",
      sideFillDark: highlightApertures
        ? "rgba(34, 211, 238, 0.12)"
        : "rgba(34, 211, 238, 0.03)",
      stroke: highlightApertures
        ? INSPECTOR_3D_MASONRY_THEME.aperture.breachFrameStrokeXRay
        : INSPECTOR_3D_MASONRY_THEME.aperture.breachThresholdStrokeDefault,
      isNonStandableRim: false,
    };
  }
  if (piece.tags.includes("bridge")) {
    return {
      topFill: "rgba(116, 86, 52, 0.92)",
      sideFillLight: "rgba(92, 66, 38, 0.94)",
      sideFillDark: "rgba(68, 48, 28, 0.95)",
      stroke: TERRAIN_MATERIAL_THEME.bridge.sliceSlabStroke,
      isNonStandableRim: false,
    };
  }
  if (isWalkableRampPiece(piece)) {
    return {
      topFill: "rgba(112, 92, 64, 0.88)",
      sideFillLight: "rgba(90, 72, 50, 0.90)",
      sideFillDark: "rgba(68, 54, 38, 0.92)",
      stroke: TERRAIN_MATERIAL_THEME.walkableRamp.stroke,
      isNonStandableRim: false,
    };
  }
  if (piece.partRole === "wall" || piece.tags.includes("wall") || piece.tags.includes("impassable")) {
    return {
      topFill: INSPECTOR_3D_MASONRY_THEME.wall.topFill,
      sideFillLight: INSPECTOR_3D_MASONRY_THEME.wall.sideFillLight,
      sideFillDark: INSPECTOR_3D_MASONRY_THEME.wall.sideFillDark,
      stroke: highlightApertures
        ? INSPECTOR_3D_MASONRY_THEME.wall.highlightStroke
        : INSPECTOR_3D_MASONRY_THEME.wall.stroke,
      isNonStandableRim: true,
    };
  }
  if (vb.isHollow || piece.floorZ >= 2.0 - 1e-4) {
    const isHigh = piece.floorZ >= 5.0 - 1e-4;
    return {
      topFill: isHigh
        ? "rgba(104, 86, 134, 0.86)"
        : "rgba(76, 98, 118, 0.86)",
      sideFillLight: isHigh
        ? "rgba(82, 66, 108, 0.90)"
        : "rgba(58, 78, 96, 0.90)",
      sideFillDark: isHigh
        ? "rgba(60, 48, 82, 0.92)"
        : "rgba(44, 58, 74, 0.92)",
      stroke: isHigh
        ? XRAY_ELEVATION_THEME.highElevated.strokeTint
        : XRAY_ELEVATION_THEME.midElevated.strokeTint,
      isNonStandableRim: isNonStandable,
    };
  }
  if (piece.partRole === "cover" || isNonStandable) {
    return {
      topFill: "rgba(128, 104, 70, 0.88)",
      sideFillLight: "rgba(102, 82, 54, 0.92)",
      sideFillDark: "rgba(76, 60, 40, 0.94)",
      stroke: highlightApertures ? "#fb7185" : TERRAIN_MATERIAL_THEME.lowCover.stroke,
      isNonStandableRim: true,
    };
  }
  if (piece.partRole === "difficult" || piece.tags.includes("difficult")) {
    return {
      topFill: "rgba(96, 82, 60, 0.52)",
      sideFillLight: "rgba(76, 64, 46, 0.62)",
      sideFillDark: "rgba(58, 48, 34, 0.66)",
      stroke: TERRAIN_MATERIAL_THEME.difficultGround.stroke,
      isNonStandableRim: false,
    };
  }
  return {
    topFill: "rgba(66, 74, 84, 0.58)",
    sideFillLight: "rgba(54, 60, 70, 0.72)",
    sideFillDark: "rgba(40, 46, 54, 0.78)",
    stroke: TERRAIN_MATERIAL_THEME.ruin.stroke,
    isNonStandableRim: false,
  };
}

export interface SlopedRampWedgeGeometry {
  lowZ: number;
  highZ: number;
  baseZ: number;
  vertexTopZs: number[];
  topDeck: Point3D[];
  sideCheekQuads: Array<{
    quad: SubdividedWallQuad3D;
    shadeLight: boolean;
    totalSubsForEdge: number;
  }>;
  treadSegments: Array<[Point3D, Point3D]>;
  culledCrestEdgeCount: number;
}

function isRampCrestEdgeFlushWithDeck(
  p0: Point2D,
  p1: Point2D,
  z0: number,
  z1: number,
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): boolean {
  if (Math.abs(z0 - z1) > 0.15) return false;
  const mid: Point2D = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
  for (const other of allTerrain) {
    if (other.id === piece.id || other.points.length < 3) continue;
    if (
      other.tags.includes("smoke") ||
      other.tags.includes("impassable") ||
      isNonStandableBarrierPiece(other) ||
      isSlopedRampPiece(other)
    ) {
      continue;
    }
    if (Math.abs(other.floorZ - z0) > 0.18) continue;
    if (
      pointInPolygon(mid, other.points) ||
      distanceToPolygonEdges(mid, other.points) <= 0.12
    ) {
      return true;
    }
  }
  return false;
}

function isDeckEdgeFlushWithRampCrest(
  p0: Point2D,
  p1: Point2D,
  deckFloorZ: number,
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): boolean {
  const mid: Point2D = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
  for (const other of allTerrain) {
    if (other.id === piece.id || other.points.length < 3) continue;
    if (!isSlopedRampPiece(other) && !isWalkableRampPiece(other)) continue;
    const grad = resolveSlopedRampGradient(other, allTerrain);
    if (!grad || Math.abs(grad.highZ - deckFloorZ) > 0.18) continue;
    if (
      pointInPolygon(mid, other.points) ||
      distanceToPolygonEdges(mid, other.points) <= 0.12
    ) {
      const z0 = sampleSlopedRampElevationAtPoint(p0, other, allTerrain, grad);
      const z1 = sampleSlopedRampElevationAtPoint(p1, other, allTerrain, grad);
      if (Math.abs(z0 - deckFloorZ) <= 0.18 && Math.abs(z1 - deckFloorZ) <= 0.18) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Builds complete watertight 3D wedge geometry for a sloped `open_slope` ramp piece:
 * - Resolves each vertex's exact top elevation `topZ(v)` from `lowZ` (toe) to `highZ` (crest).
 * - Emits sloped top deck, grade-direction tread contour ribs, and subdivided (`<= 1.25"`)
 *   vertical side-cheek quads while culling internal co-planar crest seam faces.
 */
export function buildSlopedRampWedgeGeometry(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): SlopedRampWedgeGeometry {
  const pts = piece.points;
  const grad = resolveSlopedRampGradient(piece, allTerrain);
  const lowZ = grad ? grad.lowZ : Math.min(0, roundCoord(piece.floorZ));
  const highZ = grad
    ? grad.highZ
    : roundCoord(Math.max(piece.floorZ, piece.blockingZ));
  const baseZ =
    piece.undersideZ !== undefined
      ? roundCoord(piece.undersideZ)
      : Math.min(0, lowZ);

  const vertexTopZs = pts.map((pt) =>
    sampleSlopedRampElevationAtPoint(pt, piece, allTerrain, grad)
  );
  const topDeck: Point3D[] = pts.map((pt, idx) => ({
    x: pt.x,
    y: pt.y,
    z: vertexTopZs[idx],
  }));

  const sideCheekQuads: SlopedRampWedgeGeometry["sideCheekQuads"] = [];
  let culledCrestEdgeCount = 0;

  for (let i = 0; i < pts.length; i++) {
    const next = (i + 1) % pts.length;
    const p0 = pts[i];
    const p1 = pts[next];
    const z0 = vertexTopZs[i];
    const z1 = vertexTopZs[next];
    if (Math.max(z0, z1) <= baseZ + 0.05) continue;
    if (isRampCrestEdgeFlushWithDeck(p0, p1, z0, z1, piece, allTerrain)) {
      culledCrestEdgeCount += 1;
      continue;
    }
    const shadeLight = p1.x - p0.x + (p1.y - p0.y) >= 0;
    const subs = subdivideSlopedVerticalWallQuad(p0, p1, baseZ, z0, z1);
    for (const quad of subs) {
      sideCheekQuads.push({
        quad,
        shadeLight,
        totalSubsForEdge: subs.length,
      });
    }
  }

  // Grade-direction tread lines across the sloped deck (perpendicular to upslope)
  const treadSegments: Array<[Point3D, Point3D]> = [];
  if (grad && highZ > lowZ + 0.15) {
    const tx = -grad.upslope.y;
    const ty = grad.upslope.x;
    const treadCount = Math.max(3, Math.min(6, Math.round(grad.span * 2.2)));
    for (let k = 1; k <= treadCount; k++) {
      const frac = k / (treadCount + 1);
      const targetProj = grad.minProj + grad.span * frac;
      const zVal = roundCoord(lowZ + (highZ - lowZ) * frac + 0.015);
      const hits: Array<{ pt: Point2D; lat: number }> = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const pa =
          (a.x - grad.centroid.x) * grad.upslope.x +
          (a.y - grad.centroid.y) * grad.upslope.y;
        const pb =
          (b.x - grad.centroid.x) * grad.upslope.x +
          (b.y - grad.centroid.y) * grad.upslope.y;
        const dMin = Math.min(pa, pb);
        const dMax = Math.max(pa, pb);
        if (targetProj < dMin - 1e-5 || targetProj > dMax + 1e-5) continue;
        if (Math.abs(pb - pa) <= 1e-5) continue;
        const t = Math.max(0, Math.min(1, (targetProj - pa) / (pb - pa)));
        const ix = a.x + (b.x - a.x) * t;
        const iy = a.y + (b.y - a.y) * t;
        const lat = (ix - grad.centroid.x) * tx + (iy - grad.centroid.y) * ty;
        hits.push({ pt: { x: ix, y: iy }, lat });
      }
      if (hits.length >= 2) {
        hits.sort((u, v) => u.lat - v.lat);
        const a = hits[0].pt;
        const b = hits[hits.length - 1].pt;
        if (distance2D(a, b) > 0.25) {
          // Inset slightly from ramp cheeks for crisp visual trim
          const inset = Math.min(0.14, distance2D(a, b) * 0.08);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          treadSegments.push([
            {
              x: roundCoord(a.x + (dx / len) * inset),
              y: roundCoord(a.y + (dy / len) * inset),
              z: zVal,
            },
            {
              x: roundCoord(b.x - (dx / len) * inset),
              y: roundCoord(b.y - (dy / len) * inset),
              z: zVal,
            },
          ]);
        }
      }
    }
  }

  return {
    lowZ,
    highZ,
    baseZ,
    vertexTopZs,
    topDeck,
    sideCheekQuads,
    treadSegments,
    culledCrestEdgeCount,
  };
}

function drawPolygonProjected(
  ctx: CanvasRenderingContext2D,
  pts: readonly ProjectedPoint3D[],
  fill: string | null,
  stroke: string | null,
  lineWidth = 1,
  dash?: number[],
  edgeStrokeMask?: readonly [boolean, boolean, boolean, boolean]
): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  if (pts.length >= 3) ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    if (dash && dash.length > 0) ctx.setLineDash(dash);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    if (edgeStrokeMask && pts.length === 4) {
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        if (!edgeStrokeMask[i]) continue;
        const a = pts[i];
        const b = pts[(i + 1) % 4];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    } else {
      ctx.stroke();
    }
    if (dash && dash.length > 0) ctx.setLineDash([]);
  }
}

function drawTopCapAmberHazardHatching(
  ctx: CanvasRenderingContext2D,
  topPts: readonly ProjectedPoint3D[]
): void {
  if (topPts.length < 3) return;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of topPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const span = Math.max(maxX - minX, maxY - minY);
  if (span < 3) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(topPts[0].x, topPts[0].y);
  for (let i = 1; i < topPts.length; i++) {
    ctx.lineTo(topPts[i].x, topPts[i].y);
  }
  ctx.closePath();
  ctx.clip();

  ctx.strokeStyle = "rgba(251, 191, 36, 0.80)";
  ctx.lineWidth = 1.15;
  const step = 4.5;
  ctx.beginPath();
  for (let d = -span; d <= span * 2; d += step) {
    ctx.moveTo(minX + d, minY - 2);
    ctx.lineTo(minX + d - (maxY - minY + 4), maxY + 2);
  }
  ctx.stroke();
  ctx.restore();
}

function drawDownStandingReferenceCage(input: {
  ctx: CanvasRenderingContext2D;
  center: Point3D;
  rx: number;
  ry: number;
  effHeight: number;
  standingHeight: number;
  centroid: Point3D;
  camera: Inspector3DCamera;
  viewport: Inspector3DViewport;
}): void {
  const {
    ctx,
    center,
    rx,
    ry,
    effHeight,
    standingHeight,
    centroid,
    camera,
    viewport,
  } = input;
  if (standingHeight <= effHeight + 0.05) return;
  const segs = 18;
  const activeTopPts: ProjectedPoint3D[] = [];
  const standTopPts: ProjectedPoint3D[] = [];
  for (let i = 0; i < segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    const wx = center.x + rx * Math.cos(theta);
    const wy = center.y + ry * Math.sin(theta);
    activeTopPts.push(
      projectPoint3D(
        { x: wx, y: wy, z: center.z + effHeight },
        centroid,
        camera,
        viewport
      )
    );
    standTopPts.push(
      projectPoint3D(
        { x: wx, y: wy, z: center.z + standingHeight },
        centroid,
        camera,
        viewport
      )
    );
  }

  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < segs; i++) {
    if (standTopPts[i].x < standTopPts[minIdx].x) minIdx = i;
    if (standTopPts[i].x > standTopPts[maxIdx].x) maxIdx = i;
  }

  ctx.save();
  // Faint dotted standing-height top ellipse
  drawPolygonProjected(
    ctx,
    standTopPts,
    "rgba(251, 191, 36, 0.05)",
    "rgba(251, 191, 36, 0.46)",
    1.0,
    [2.5, 3]
  );

  // Two vertical dotted side guide lines from active halved cap up to standing reference cap
  ctx.strokeStyle = "rgba(251, 191, 36, 0.42)";
  ctx.lineWidth = 0.95;
  ctx.setLineDash([2.5, 3]);
  ctx.beginPath();
  ctx.moveTo(activeTopPts[minIdx].x, activeTopPts[minIdx].y);
  ctx.lineTo(standTopPts[minIdx].x, standTopPts[minIdx].y);
  ctx.moveTo(activeTopPts[maxIdx].x, activeTopPts[maxIdx].y);
  ctx.lineTo(standTopPts[maxIdx].x, standTopPts[maxIdx].y);
  ctx.stroke();

  // Subtle `↓` drop tick from standing top center down toward active halved cap center
  const standCenter = projectPoint3D(
    { x: center.x, y: center.y, z: center.z + standingHeight },
    centroid,
    camera,
    viewport
  );
  const activeCenter = projectPoint3D(
    { x: center.x, y: center.y, z: center.z + effHeight },
    centroid,
    camera,
    viewport
  );
  const dropDy = activeCenter.y - standCenter.y;
  if (dropDy > 4) {
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(251, 191, 36, 0.72)";
    ctx.lineWidth = 1.1;
    const tipY = activeCenter.y - 2;
    const startY = standCenter.y + 2;
    ctx.beginPath();
    ctx.moveTo(standCenter.x, startY);
    ctx.lineTo(activeCenter.x, tipY);
    ctx.moveTo(activeCenter.x - 2.6, tipY - 3);
    ctx.lineTo(activeCenter.x, tipY);
    ctx.lineTo(activeCenter.x + 2.6, tipY - 3);
    ctx.stroke();
  }
  ctx.restore();
}

function draw3DCylinder(input: {
  ctx: CanvasRenderingContext2D;
  center: Point3D;
  rx: number;
  ry: number;
  rotDeg: number;
  height: number;
  centroid: Point3D;
  camera: Inspector3DCamera;
  viewport: Inspector3DViewport;
  baseFill: string;
  wallFill: string;
  topFill: string;
  stroke: string;
  dashed?: boolean;
  topCapHazardHatch?: boolean;
}): void {
  const {
    ctx,
    center,
    rx,
    ry,
    rotDeg,
    height,
    centroid,
    camera,
    viewport,
    baseFill,
    wallFill,
    topFill,
    stroke,
    dashed,
    topCapHazardHatch,
  } = input;
  const segs = 18;
  const rotRad = (rotDeg * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  const botPts: ProjectedPoint3D[] = [];
  const topPts: ProjectedPoint3D[] = [];
  for (let i = 0; i < segs; i++) {
    const theta = (i / segs) * Math.PI * 2;
    const lx = rx * Math.cos(theta);
    const ly = ry * Math.sin(theta);
    const wx = center.x + lx * cosR - ly * sinR;
    const wy = center.y + lx * sinR + ly * cosR;
    botPts.push(
      projectPoint3D({ x: wx, y: wy, z: center.z }, centroid, camera, viewport)
    );
    topPts.push(
      projectPoint3D(
        { x: wx, y: wy, z: center.z + height },
        centroid,
        camera,
        viewport
      )
    );
  }

  ctx.save();
  // Base disc
  drawPolygonProjected(
    ctx,
    botPts,
    baseFill,
    stroke,
    1.15,
    dashed ? [4, 3] : undefined
  );

  // Cylinder side wall panels (only front-facing / sorted back-to-front)
  if (height > 0.05) {
    const sideQuads: Array<{ depth: number; pts: ProjectedPoint3D[] }> = [];
    for (let i = 0; i < segs; i++) {
      const next = (i + 1) % segs;
      const pts = [botPts[i], botPts[next], topPts[next], topPts[i]];
      const depth =
        (pts[0].depth + pts[1].depth + pts[2].depth + pts[3].depth) * 0.25;
      sideQuads.push({ depth, pts });
    }
    sideQuads.sort((a, b) => a.depth - b.depth);
    for (const sq of sideQuads) {
      drawPolygonProjected(ctx, sq.pts, wallFill, null, 0);
    }

    // Silhouette vertical outline edges (leftmost & rightmost screen X)
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 1; i < segs; i++) {
      if (botPts[i].x < botPts[minIdx].x) minIdx = i;
      if (botPts[i].x > botPts[maxIdx].x) maxIdx = i;
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.1;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(botPts[minIdx].x, botPts[minIdx].y);
    ctx.lineTo(topPts[minIdx].x, topPts[minIdx].y);
    ctx.moveTo(botPts[maxIdx].x, botPts[maxIdx].y);
    ctx.lineTo(topPts[maxIdx].x, topPts[maxIdx].y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Top eye cap
    drawPolygonProjected(
      ctx,
      topPts,
      topFill,
      stroke,
      1.25,
      dashed ? [4, 3] : undefined
    );
    if (topCapHazardHatch) {
      drawTopCapAmberHazardHatching(ctx, topPts);
    }
  }
  ctx.restore();
}

export interface Inspector3DPlacedLabel {
  id: string;
  kind: "unit" | "aperture" | "plume";
  text: string;
  rect: ScreenRect;
}

export interface Inspector3DRenderSummary {
  drawnFaceCount: number;
  /** Number of 3D sloped-ramp wedge faces (top deck + subdivided side cheeks) emitted (`M8A.4`). */
  slopedRampFaceCount: number;
  /** Number of sunken trench vertical wall sub-quads emitted after interior miter culling (`M7F.9b`). */
  sunkenWallQuadCount: number;
  /** Number of sky-high (`blockingZ >= 20"`) obscuring volumes rendered with capped plume height. */
  cappedPlumeCount: number;
  unitCount: number;
  downReferenceCageCount: number;
  drawnBreachVolumeCount: number;
  occludedUnitIds: string[];
  placedLabels: Inspector3DPlacedLabel[];
  rayTraces: Inspector3DRayTraceResult[];
}

/**
 * Renders the zero-dependency rotatable 3D Piece & LoS Inspector scene onto a 2D `<canvas>`.
 * Pure read-only presentation — zero `MatchState` mutations.
 */
export function renderPieceInspector3D(
  ctx: CanvasRenderingContext2D,
  options: Inspector3DRenderOptions
): Inspector3DRenderSummary {
  const {
    state,
    ruleset,
    compound,
    viewportWidth: W,
    viewportHeight: H,
    cutawayUpperFloors,
    highlightApertures,
    scoutGhosts,
    activeRays,
  } = options;
  const camera = clampInspector3DCamera(options.camera);
  const { bounds } = compound;
  const centroid: Point3D = { x: bounds.cx, y: bounds.cy, z: bounds.cz };

  const spanXY = Math.max(
    4.0,
    bounds.maxX - bounds.minX,
    bounds.maxY - bounds.minY
  );
  const spanZ = Math.max(2.5, bounds.maxZ - bounds.minZ);
  const baseScale = Math.min(
    (W * 0.64) / Math.max(4.5, spanXY * 1.18),
    (H * 0.62) / Math.max(4.5, spanXY * 0.85 + spanZ * 0.95)
  );
  const viewport: Inspector3DViewport = { width: W, height: H, baseScale };

  // 1. Studio backdrop
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = BOARD_MAT_THEME.sliceBg;
  ctx.fillRect(0, 0, W, H);

  // 2. Z = 0 Ground Reference Grid
  const gridPad = 1.5;
  const gx0 = Math.floor(bounds.minX - gridPad);
  const gx1 = Math.ceil(bounds.maxX + gridPad);
  const gy0 = Math.floor(bounds.minY - gridPad);
  const gy1 = Math.ceil(bounds.maxY + gridPad);

  ctx.save();
  ctx.lineWidth = 0.75;
  for (let gx = gx0; gx <= gx1; gx++) {
    const a = projectPoint3D({ x: gx, y: gy0, z: 0 }, centroid, camera, viewport);
    const b = projectPoint3D({ x: gx, y: gy1, z: 0 }, centroid, camera, viewport);
    ctx.strokeStyle =
      gx % 3 === 0 ? "rgba(212, 168, 67, 0.16)" : "rgba(148, 163, 184, 0.08)";
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let gy = gy0; gy <= gy1; gy++) {
    const a = projectPoint3D({ x: gx0, y: gy, z: 0 }, centroid, camera, viewport);
    const b = projectPoint3D({ x: gx1, y: gy, z: 0 }, centroid, camera, viewport);
    ctx.strokeStyle =
      gy % 3 === 0 ? "rgba(212, 168, 67, 0.16)" : "rgba(148, 163, 184, 0.08)";
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Collect all 3D terrain faces for painter's-algorithm depth sort
  const allPieces: Array<{ piece: TerrainPiece; isNearby: boolean }> = [
    ...compound.pieces.map((piece) => ({ piece, isNearby: false })),
    ...compound.nearbyPieces.map((piece) => ({ piece, isNearby: true })),
  ];
  const allTerrainFlat = allPieces.map((e) => e.piece);

  const quads: RenderQuad3D[] = [];
  let slopedRampFaceCount = 0;
  let sunkenWallQuadCount = 0;
  let cappedPlumeCount = 0;
  const pendingPlumeLabels: Array<{
    id: string;
    text: string;
    anchor: Point2D;
    wisps: Array<{ a: Point3D; b: Point3D }>;
    alpha: number;
  }> = [];

  for (const { piece, isNearby } of allPieces) {
    if (piece.points.length < 3) continue;
    const isSkyHigh = isSkyHighLoSVolumePiece(piece);
    const cutaway = resolveCutawayEffectiveVerticalBounds(
      piece,
      cutawayUpperFloors,
      allTerrainFlat
    );
    const vb = cutaway.bounds;
    const ghostedByCutaway = cutaway.isCutawayGhosted;
    const isClampedWallStump = cutaway.isClampedToStump;
    const effectiveTopZ = cutaway.effectiveTopZ;
    const baseAlpha = isNearby ? 0.34 : ghostedByCutaway ? 0.09 : 1.0;

    const mat = resolvePiece3DMaterial(piece, vb, highlightApertures);
    const pts = piece.points;
    const isRamp = isSlopedRampPiece(piece) || isWalkableRampPiece(piece);
    const isLadder = !isRamp && isLadderTerrainPiece(piece);
    const isSolidOpaquePiece =
      !isNearby &&
      !ghostedByCutaway &&
      !isSkyHigh &&
      !piece.tags.includes("smoke") &&
      !vb.isFlatFootprint &&
      !vb.isSunken;

    if (isLadder) {
      // Ladders are drawn in a dedicated crisp structural sub-pass
      continue;
    }

    if (isSkyHigh) {
      cappedPlumeCount += 1;
      const plumeAlpha = isNearby ? 0.28 : ghostedByCutaway ? 0.14 : 0.72;
      // Translucent vertical volume walls up to capped `effectiveTopZ` (never opaque occluders)
      for (let i = 0; i < pts.length; i++) {
        const next = (i + 1) % pts.length;
        const p0 = pts[i];
        const p1 = pts[next];
        const shadeLight = p1.x - p0.x + (p1.y - p0.y) >= 0;
        quads.push({
          points: [
            { x: p0.x, y: p0.y, z: vb.bottomZ },
            { x: p1.x, y: p1.y, z: vb.bottomZ },
            { x: p1.x, y: p1.y, z: effectiveTopZ },
            { x: p0.x, y: p0.y, z: effectiveTopZ },
          ],
          fill: shadeLight ? mat.sideFillLight : mat.sideFillDark,
          stroke: mat.stroke,
          lineWidth: 1.0,
          dash: [4, 3],
          alpha: plumeAlpha,
          layerBias: 0.45,
          isSolidOccluder: false,
        });
      }
      // Open-topped dashed cap rim signaling infinite upward extent
      quads.push({
        points: pts.map((p) => ({ x: p.x, y: p.y, z: effectiveTopZ })),
        fill: mat.topFill,
        stroke: INSPECTOR_3D_VOLUME_PLUME_THEME.rimStroke,
        lineWidth: 1.25,
        dash: [4, 3],
        alpha: plumeAlpha,
        layerBias: 0.5,
        isSolidOccluder: false,
      });
      // Rising vertical wisp ticks at up to 4 perimeter vertices
      const wispStep = Math.max(1, Math.floor(pts.length / 4));
      const wisps: Array<{ a: Point3D; b: Point3D }> = [];
      for (let i = 0; i < pts.length && wisps.length < 4; i += wispStep) {
        const wp = pts[i];
        wisps.push({
          a: { x: wp.x, y: wp.y, z: effectiveTopZ },
          b: { x: wp.x, y: wp.y, z: effectiveTopZ + 0.55 },
        });
      }
      const pc = polygonCentroid(pts);
      const topAnchor = projectPoint3D(
        { x: pc.x, y: pc.y, z: effectiveTopZ + 0.35 },
        centroid,
        camera,
        viewport
      );
      pendingPlumeLabels.push({
        id: `plume:${piece.id}`,
        text: "↑ ∞",
        anchor: { x: topAnchor.x, y: topAnchor.y },
        wisps,
        alpha: isNearby ? 0.58 : 0.96,
      });
      continue;
    }

    if (isRamp) {
      const wedge = buildSlopedRampWedgeGeometry(piece, allTerrainFlat);
      slopedRampFaceCount += 1;
      quads.push({
        points: wedge.topDeck,
        fill: mat.topFill,
        stroke: mat.stroke,
        lineWidth: 1.25,
        alpha: baseAlpha,
        layerBias: 0.35,
        isSolidOccluder: false,
        treadLines3D: wedge.treadSegments,
        treadStroke: TERRAIN_MATERIAL_THEME.walkableRamp.stroke,
      });
      for (const cheek of wedge.sideCheekQuads) {
        slopedRampFaceCount += 1;
        quads.push({
          points: cheek.quad.points,
          fill: cheek.shadeLight ? mat.sideFillLight : mat.sideFillDark,
          stroke: mat.stroke,
          lineWidth: 0.9,
          alpha: baseAlpha,
          layerBias: 0.2,
          isSolidOccluder: isSolidOpaquePiece,
          edgeStrokeMask:
            cheek.totalSubsForEdge > 1
              ? [
                  true,
                  cheek.quad.isLastSegment,
                  true,
                  cheek.quad.isFirstSegment,
                ]
              : undefined,
        });
      }
      continue;
    }

    if (vb.isSunken) {
      // Continuous recessed trench floor fill (no interior seam strokes dividing bays)
      quads.push({
        points: pts.map((p) => ({ x: p.x, y: p.y, z: vb.bottomZ })),
        fill: mat.topFill,
        stroke: null,
        lineWidth: 0,
        alpha: baseAlpha,
        layerBias: -1.5,
      });
      // Extrude vertical basin walls & z = 0 top rim strokes strictly along exterior intervals
      for (let i = 0; i < pts.length; i++) {
        const exteriorIntervals = computeSunkenExteriorEdgeIntervals(
          piece,
          i,
          allTerrainFlat
        );
        if (exteriorIntervals.length === 0) continue;

        const next = (i + 1) % pts.length;
        const p0 = pts[i];
        const p1 = pts[next];
        const edx = p1.x - p0.x;
        const edy = p1.y - p0.y;
        const shadeLight = edx - edy >= 0;

        for (const iv of exteriorIntervals) {
          const a: Point2D = {
            x: p0.x + edx * iv.t0,
            y: p0.y + edy * iv.t0,
          };
          const b: Point2D = {
            x: p0.x + edx * iv.t1,
            y: p0.y + edy * iv.t1,
          };
          const subWalls = subdivideVerticalWallQuad(a, b, vb.bottomZ, 0);
          for (const sw of subWalls) {
            sunkenWallQuadCount += 1;
            quads.push({
              points: sw.points,
              fill: shadeLight ? mat.sideFillLight : mat.sideFillDark,
              stroke: mat.stroke,
              lineWidth: 0.85,
              alpha: baseAlpha,
              layerBias: -1.2,
              edgeStrokeMask:
                subWalls.length > 1
                  ? [true, sw.isLastSegment, true, sw.isFirstSegment]
                  : undefined,
            });
          }
        }
      }
      continue;
    }

    if (vb.isFlatFootprint) {
      const isBreachStrip =
        piece.partRole === "breach" ||
        piece.tags.includes("aperture_breach_both");
      quads.push({
        points: pts.map((p) => ({ x: p.x, y: p.y, z: 0.02 })),
        fill: mat.topFill,
        stroke: isBreachStrip && !highlightApertures
          ? "rgba(34, 211, 238, 0.16)"
          : mat.stroke,
        lineWidth: isBreachStrip ? (highlightApertures ? 1.5 : 0.7) : 0.9,
        dash: isBreachStrip && highlightApertures ? [5, 3] : undefined,
        alpha: baseAlpha,
        layerBias: -0.5,
      });
      continue;
    }

    const isWallOrBarrier =
      piece.partRole === "wall" ||
      piece.tags.includes("wall") ||
      piece.tags.includes("impassable") ||
      isNonStandableBarrierPiece(piece);
    const canOccludeUnits =
      isSolidOpaquePiece && (isWallOrBarrier || vb.isHollow || effectiveTopZ >= 1.2);

    // Hollow overhanging deck/loft/bridge/lintel: draw underside tint so floating clearance is unmistakable
    if (vb.isHollow) {
      quads.push({
        points: pts.map((p) => ({ x: p.x, y: p.y, z: vb.bottomZ })),
        fill: "rgba(15, 23, 36, 0.55)",
        stroke: "rgba(148, 163, 184, 0.45)",
        lineWidth: 0.75,
        dash: [3, 3],
        alpha: baseAlpha,
        layerBias: 0.05,
        isSolidOccluder: canOccludeUnits,
      });
    }

    // Vertical side faces between `[vb.bottomZ, effectiveTopZ]` — subdivided into <= 1.25" sub-quads
    // Cull internal co-planar seam edges where a solid platform docks flush against an open_slope ramp crest.
    for (let i = 0; i < pts.length; i++) {
      const next = (i + 1) % pts.length;
      const p0 = pts[i];
      const p1 = pts[next];
      if (
        !isWallOrBarrier &&
        !vb.isHollow &&
        isDeckEdgeFlushWithRampCrest(p0, p1, effectiveTopZ, piece, allTerrainFlat)
      ) {
        continue;
      }
      const shadeLight = p1.x - p0.x + (p1.y - p0.y) >= 0;
      const subWalls = subdivideVerticalWallQuad(
        p0,
        p1,
        vb.bottomZ,
        effectiveTopZ
      );
      for (const sw of subWalls) {
        quads.push({
          points: sw.points,
          fill: shadeLight ? mat.sideFillLight : mat.sideFillDark,
          stroke: mat.stroke,
          lineWidth: highlightApertures && mat.isNonStandableRim ? 1.25 : 0.85,
          alpha: baseAlpha,
          layerBias: 0.15,
          isSolidOccluder: canOccludeUnits,
          edgeStrokeMask:
            subWalls.length > 1
              ? [true, sw.isLastSegment, true, sw.isFirstSegment]
              : undefined,
        });
      }
    }

    // Top surface cap (subdivided along long strips for walls/barriers so depth sort matches side sub-quads)
    const capSubs = isWallOrBarrier
      ? subdivideHorizontalStripQuad(pts, effectiveTopZ)
      : [
          {
            points: pts.map((p) => ({ x: p.x, y: p.y, z: effectiveTopZ })),
            isFirstSegment: true,
            isLastSegment: true,
          },
        ];
    const capFill = isClampedWallStump
      ? "rgba(96, 108, 124, 0.96)"
      : mat.topFill;
    const capStroke = isClampedWallStump
      ? "#d4a843"
      : highlightApertures && mat.isNonStandableRim
      ? "#fb7185"
      : mat.stroke;
    for (const cap of capSubs) {
      quads.push({
        points: cap.points,
        fill: capFill,
        stroke: capStroke,
        lineWidth:
          isClampedWallStump || (highlightApertures && mat.isNonStandableRim)
            ? 1.5
            : 1.15,
        dash:
          ghostedByCutaway || (highlightApertures && mat.isNonStandableRim)
            ? [4, 3]
            : undefined,
        alpha: baseAlpha,
        layerBias: 0.3,
        isSolidOccluder:
          canOccludeUnits && (vb.isHollow || isWallOrBarrier),
        edgeStrokeMask:
          capSubs.length > 1
            ? [true, cap.isLastSegment, true, cap.isFirstSegment]
            : undefined,
      });
    }
  }

  // 4. Compute live 3D LoS ray traces & gather units/ghosts so units interleave in Painter's depth sort
  const rayTraces: Inspector3DRayTraceResult[] = [];
  const rayUnitIds = new Set<string>();
  if (activeRays && activeRays.length > 0) {
    for (const ray of activeRays) {
      const trace = computeInspector3DRayTrace({ state, ruleset, ray });
      if (!trace) continue;
      rayTraces.push(trace);
      rayUnitIds.add(trace.observerId);
      rayUnitIds.add(trace.targetId);
    }
  }

  interface RenderUnit3D {
    unitId: string;
    code: string;
    side: Side;
    x: number;
    y: number;
    z: number;
    rot: number;
    base: UnitProfile["base"];
    standingHeight: number;
    effHeight: number;
    isDown: boolean;
    hasStandingReferenceCage: boolean;
    isGhost: boolean;
    orderIndex?: number;
    sortKey: number;
    bodyScreen: ProjectedPoint3D;
    capScreen: ProjectedPoint3D;
  }

  const unitEntries: RenderUnit3D[] = [];
  const unitMargin = 2.5;
  const inUnitWindow = (x: number, y: number, id: string): boolean =>
    rayUnitIds.has(id) ||
    (x >= bounds.minX - unitMargin &&
      x <= bounds.maxX + unitMargin &&
      y >= bounds.minY - unitMargin &&
      y <= bounds.maxY + unitMargin);

  for (const side of ["south", "north"] as const) {
    for (const prof of state.rosters[side].profiles) {
      const u = state.units[prof.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const ghost = scoutGhosts?.get(prof.id);
      const ux = ghost ? ghost.x : u.x;
      const uy = ghost ? ghost.y : u.y;
      const uz = ghost ? ghost.z : u.z;
      const urot = ghost ? ghost.rot : u.rot;
      if (!inUnitWindow(ux, uy, prof.id)) continue;

      const cylSpec = resolveUnit3DCylinderSpec(
        prof,
        u.flags,
        uz,
        ruleset.statusFlags
      );
      const bodyScreen = projectPoint3D(
        { x: ux, y: uy, z: uz + cylSpec.effHeight * 0.5 },
        centroid,
        camera,
        viewport
      );
      const capScreen = projectPoint3D(
        { x: ux, y: uy, z: uz + cylSpec.effHeight },
        centroid,
        camera,
        viewport
      );
      unitEntries.push({
        unitId: prof.id,
        code: prof.code,
        side: prof.side,
        x: ux,
        y: uy,
        z: uz,
        rot: urot,
        base: prof.base,
        standingHeight: cylSpec.standingHeight,
        effHeight: cylSpec.effHeight,
        isDown: cylSpec.isDown,
        hasStandingReferenceCage: cylSpec.hasStandingReferenceCage,
        isGhost: Boolean(ghost),
        orderIndex: ghost?.orderIndex,
        sortKey: bodyScreen.depth + 0.04 + (uz + cylSpec.effHeight * 0.5) * 0.01,
        bodyScreen,
        capScreen,
      });
    }
  }

  const drawSolidUnit3D = (ue: RenderUnit3D): void => {
    const { rx, ry } = getBaseRadiiInches(ue.base);
    const coreR = getUnitBodyCoreRadiusInches(ue.base);
    const sidePal =
      ue.side === "south" ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
    const ghostPal =
      ue.side === "south" ? SCOUT_GHOST_THEME.south : SCOUT_GHOST_THEME.north;

    // Prone amber base ring for unmistakable Down status
    if (ue.isDown) {
      const segs = 20;
      const rotRad = (ue.rot * Math.PI) / 180;
      const cosR = Math.cos(rotRad);
      const sinR = Math.sin(rotRad);
      const pronePts: ProjectedPoint3D[] = [];
      for (let i = 0; i < segs; i++) {
        const theta = (i / segs) * Math.PI * 2;
        const lx = (rx + 0.09) * Math.cos(theta);
        const ly = (ry + 0.09) * Math.sin(theta);
        const wx = ue.x + lx * cosR - ly * sinR;
        const wy = ue.y + lx * sinR + ly * cosR;
        pronePts.push(
          projectPoint3D({ x: wx, y: wy, z: ue.z + 0.02 }, centroid, camera, viewport)
        );
      }
      drawPolygonProjected(
        ctx,
        pronePts,
        "rgba(251, 191, 36, 0.14)",
        SIDE_TOKEN_THEME.downRingStroke,
        1.65,
        ue.isGhost ? [4, 3] : undefined
      );
    }

    // True-scale base disc on `z`
    draw3DCylinder({
      ctx,
      center: { x: ue.x, y: ue.y, z: ue.z },
      rx,
      ry,
      rotDeg: ue.rot,
      height: 0.08,
      centroid,
      camera,
      viewport,
      baseFill: ue.isGhost ? ghostPal.discFill : sidePal.baseGradOuter,
      wallFill: ue.isGhost ? ghostPal.discFill : sidePal.baseGradInner,
      topFill: ue.isGhost ? ghostPal.discFill : sidePal.baseGradInner,
      stroke: ue.isDown
        ? SIDE_TOKEN_THEME.downRingStroke
        : ue.isGhost
        ? ghostPal.rimStroke
        : sidePal.rimStroke,
      dashed: ue.isGhost,
    });

    // Translucent `baseRadius * 0.5` body-core LoS cylinder (`effHeight`, halved with amber hazard top cap when Down)
    draw3DCylinder({
      ctx,
      center: { x: ue.x, y: ue.y, z: ue.z },
      rx: coreR,
      ry: coreR,
      rotDeg: 0,
      height: ue.effHeight,
      centroid,
      camera,
      viewport,
      baseFill: "rgba(0,0,0,0)",
      wallFill: ue.isDown
        ? "rgba(217, 119, 6, 0.44)"
        : sidePal.bodyCoreFill,
      topFill: ue.isDown
        ? "rgba(180, 83, 9, 0.72)"
        : sidePal.silhouetteFill,
      stroke: ue.isDown ? SIDE_TOKEN_THEME.downRingStroke : sidePal.bodyCoreStroke,
      dashed: ue.isGhost,
      topCapHazardHatch: ue.isDown,
    });

    // Faint dotted full standing-height reference cage above halved Down cylinder
    if (ue.hasStandingReferenceCage) {
      drawDownStandingReferenceCage({
        ctx,
        center: { x: ue.x, y: ue.y, z: ue.z },
        rx: coreR,
        ry: coreR,
        effHeight: ue.effHeight,
        standingHeight: ue.standingHeight,
        centroid,
        camera,
        viewport,
      });
    }
  };

  // Project terrain quads and compute AABBs for fast 60 FPS unit-occlusion detection
  interface ProjectedQuadEntry {
    quad: RenderQuad3D;
    proj: ProjectedPoint3D[];
    sortKey: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }

  const projectedQuads: ProjectedQuadEntry[] = quads.map((q) => {
    const proj = q.points.map((pt) =>
      projectPoint3D(pt, centroid, camera, viewport)
    );
    let sumDepth = 0;
    let sumZ = 0;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < proj.length; i++) {
      sumDepth += proj[i].depth;
      sumZ += q.points[i].z;
      if (proj[i].x < minX) minX = proj[i].x;
      if (proj[i].x > maxX) maxX = proj[i].x;
      if (proj[i].y < minY) minY = proj[i].y;
      if (proj[i].y > maxY) maxY = proj[i].y;
    }
    const avgDepth = sumDepth / proj.length;
    const avgZ = sumZ / q.points.length;
    return {
      quad: q,
      proj,
      sortKey: avgDepth + q.layerBias * 0.15 + avgZ * 0.01,
      minX,
      maxX,
      minY,
      maxY,
    };
  });

  // Unified Painter's Algorithm sort interleaving subdivided terrain quads and solid unit cylinders
  type PainterItem =
    | { kind: "quad"; sortKey: number; item: ProjectedQuadEntry }
    | { kind: "unit"; sortKey: number; unit: RenderUnit3D };

  const painterItems: PainterItem[] = [
    ...projectedQuads.map((item) => ({
      kind: "quad" as const,
      sortKey: item.sortKey,
      item,
    })),
    ...unitEntries.map((unit) => ({
      kind: "unit" as const,
      sortKey: unit.sortKey,
      unit,
    })),
  ];
  painterItems.sort((a, b) => a.sortKey - b.sortKey);

  for (const entry of painterItems) {
    if (entry.kind === "quad") {
      const { item } = entry;
      ctx.save();
      if (item.quad.alpha !== undefined && item.quad.alpha < 1) {
        ctx.globalAlpha = item.quad.alpha;
      }
      drawPolygonProjected(
        ctx,
        item.proj,
        item.quad.fill,
        item.quad.stroke,
        item.quad.lineWidth,
        item.quad.dash,
        item.quad.edgeStrokeMask
      );
      if (item.quad.treadLines3D && item.quad.treadLines3D.length > 0) {
        ctx.strokeStyle =
          item.quad.treadStroke ?? TERRAIN_MATERIAL_THEME.walkableRamp.stroke;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        for (const [ta, tb] of item.quad.treadLines3D) {
          const sa = projectPoint3D(ta, centroid, camera, viewport);
          const sb = projectPoint3D(tb, centroid, camera, viewport);
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
        }
        ctx.stroke();
      }
      ctx.restore();
    } else {
      drawSolidUnit3D(entry.unit);
    }
  }

  // 5. Ladders (3D vertical rails & rungs)
  for (const { piece, isNearby } of allPieces) {
    if (!isLadderTerrainPiece(piece) || piece.points.length < 3) continue;
    if (cutawayUpperFloors && piece.floorZ >= 2.0 - 1e-4) continue;
    const upperZ =
      findConnectedUpperDeckFloorZ(piece, allTerrainFlat) ?? piece.floorZ + 3.0;
    const c = polygonCentroid(piece.points);
    // Compute long axis for twin ladder rails
    let bestEdge = { dx: 0.35, dy: 0 };
    let bestLen = 0;
    for (let i = 0; i < piece.points.length; i++) {
      const a = piece.points[i];
      const b = piece.points[(i + 1) % piece.points.length];
      const len = distance2D(a, b);
      if (len > bestLen) {
        bestLen = len;
        bestEdge = {
          dx: ((b.x - a.x) / Math.max(1e-4, len)) * 0.28,
          dy: ((b.y - a.y) / Math.max(1e-4, len)) * 0.28,
        };
      }
    }
    const r1Bot = projectPoint3D(
      { x: c.x - bestEdge.dx, y: c.y - bestEdge.dy, z: piece.floorZ },
      centroid,
      camera,
      viewport
    );
    const r1Top = projectPoint3D(
      { x: c.x - bestEdge.dx, y: c.y - bestEdge.dy, z: upperZ },
      centroid,
      camera,
      viewport
    );
    const r2Bot = projectPoint3D(
      { x: c.x + bestEdge.dx, y: c.y + bestEdge.dy, z: piece.floorZ },
      centroid,
      camera,
      viewport
    );
    const r2Top = projectPoint3D(
      { x: c.x + bestEdge.dx, y: c.y + bestEdge.dy, z: upperZ },
      centroid,
      camera,
      viewport
    );

    ctx.save();
    ctx.globalAlpha = isNearby ? 0.38 : 0.95;
    ctx.strokeStyle = XRAY_ELEVATION_THEME.openClimb.stroke;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(r1Bot.x, r1Bot.y);
    ctx.lineTo(r1Top.x, r1Top.y);
    ctx.moveTo(r2Bot.x, r2Bot.y);
    ctx.lineTo(r2Top.x, r2Top.y);
    const rungs = Math.max(3, Math.round((upperZ - piece.floorZ) * 2));
    for (let r = 1; r < rungs; r++) {
      const f = r / rungs;
      ctx.moveTo(
        r1Bot.x + (r1Top.x - r1Bot.x) * f,
        r1Bot.y + (r1Top.y - r1Bot.y) * f
      );
      ctx.lineTo(
        r2Bot.x + (r2Top.x - r2Bot.x) * f,
        r2Bot.y + (r2Top.y - r2Bot.y) * f
      );
    }
    ctx.stroke();
    ctx.restore();
  }

  // 6. Aperture Cutout Frames (`window`, `door`, `breach`) — default subtle trim vs. full `X-Ray Openings` volumes
  interface PendingApertureLabel {
    id: string;
    text: string;
    anchor: Point2D;
    color: string;
  }
  const pendingApertureLabels: PendingApertureLabel[] = [];
  let drawnBreachVolumeCount = 0;

  for (const ap of compound.apertures) {
    if (cutawayUpperFloors && ap.bottomZ >= CUTAWAY_GROUND_WALL_STUMP_Z) continue;
    const apTheme = INSPECTOR_3D_MASONRY_THEME.aperture;
    const pillColor =
      ap.kind === "window"
        ? apTheme.windowFrameStrokeXRay
        : ap.kind === "door"
        ? apTheme.doorFrameStrokeXRay
        : apTheme.breachFrameStrokeXRay;

    // Find the longest edge of the aperture polygon to frame the actual opening plane cleanly
    let bestA = ap.points[0];
    let bestB = ap.points[1];
    let bestLen = 0;
    for (let i = 0; i < ap.points.length; i++) {
      const a = ap.points[i];
      const b = ap.points[(i + 1) % ap.points.length];
      const d = distance2D(a, b);
      if (d > bestLen) {
        bestLen = d;
        bestA = a;
        bestB = b;
      }
    }
    const c = polygonCentroid(ap.points);
    const dx = bestB.x - bestA.x;
    const dy = bestB.y - bestA.y;
    const halfX = dx * 0.5;
    const halfY = dy * 0.5;
    const endA = { x: c.x - halfX, y: c.y - halfY };
    const endB = { x: c.x + halfX, y: c.y + halfY };

    const frameTopZ = cutawayUpperFloors
      ? Math.min(ap.topZ, CUTAWAY_GROUND_WALL_STUMP_Z)
      : ap.topZ;
    if (frameTopZ <= ap.bottomZ + 0.05) continue;

    if (ap.kind === "breach" && !highlightApertures) {
      // Normal 3D viewing: suppress tall dashed BREACH boxes, showing only a subtle ground threshold tick
      const threshA = projectPoint3D(
        { x: endA.x, y: endA.y, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      const threshB = projectPoint3D(
        { x: endB.x, y: endB.y, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      const tickLen = Math.max(1e-4, Math.hypot(dx, dy));
      const nx = (-dy / tickLen) * 0.16;
      const ny = (dx / tickLen) * 0.16;
      const capA0 = projectPoint3D(
        { x: endA.x - nx, y: endA.y - ny, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      const capA1 = projectPoint3D(
        { x: endA.x + nx, y: endA.y + ny, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      const capB0 = projectPoint3D(
        { x: endB.x - nx, y: endB.y - ny, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      const capB1 = projectPoint3D(
        { x: endB.x + nx, y: endB.y + ny, z: 0.03 },
        centroid,
        camera,
        viewport
      );
      ctx.save();
      ctx.strokeStyle = apTheme.breachThresholdStrokeDefault;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(threshA.x, threshA.y);
      ctx.lineTo(threshB.x, threshB.y);
      ctx.moveTo(capA0.x, capA0.y);
      ctx.lineTo(capA1.x, capA1.y);
      ctx.moveTo(capB0.x, capB0.y);
      ctx.lineTo(capB1.x, capB1.y);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const framePts = [
      projectPoint3D({ x: endA.x, y: endA.y, z: ap.bottomZ }, centroid, camera, viewport),
      projectPoint3D({ x: endB.x, y: endB.y, z: ap.bottomZ }, centroid, camera, viewport),
      projectPoint3D({ x: endB.x, y: endB.y, z: frameTopZ }, centroid, camera, viewport),
      projectPoint3D({ x: endA.x, y: endA.y, z: frameTopZ }, centroid, camera, viewport),
    ];

    const frameStroke = highlightApertures
      ? pillColor
      : ap.kind === "window"
      ? apTheme.windowFrameStrokeDefault
      : apTheme.doorFrameStrokeDefault;
    const frameFill = highlightApertures
      ? ap.kind === "window"
        ? apTheme.windowFrameFillXRay
        : ap.kind === "door"
        ? apTheme.doorFrameFillXRay
        : apTheme.breachFrameFillXRay
      : ap.kind === "window"
      ? apTheme.windowFrameFillDefault
      : apTheme.doorFrameFillDefault;

    ctx.save();
    drawPolygonProjected(
      ctx,
      framePts,
      frameFill,
      frameStroke,
      highlightApertures ? 1.85 : 1.05,
      highlightApertures ? [5, 3] : undefined
    );
    // In normal 3D viewing, crisp sill/lintel trim edges reinforce window/door openings on masonry walls
    if (!highlightApertures && ap.kind === "window") {
      ctx.strokeStyle = apTheme.windowSillTrimDefault;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(framePts[0].x, framePts[0].y);
      ctx.lineTo(framePts[1].x, framePts[1].y);
      ctx.stroke();
    } else if (!highlightApertures && ap.kind === "door") {
      ctx.strokeStyle = apTheme.doorFrameStrokeDefault;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.moveTo(framePts[2].x, framePts[2].y);
      ctx.lineTo(framePts[3].x, framePts[3].y);
      ctx.stroke();
    }
    ctx.restore();

    if (ap.kind === "breach" && highlightApertures) {
      drawnBreachVolumeCount += 1;
    }

    if (highlightApertures) {
      const midP = projectPoint3D(
        { x: c.x, y: c.y, z: (ap.bottomZ + frameTopZ) * 0.5 },
        centroid,
        camera,
        viewport
      );
      pendingApertureLabels.push({
        id: `ap:${ap.pieceId}`,
        text: ap.label,
        anchor: { x: midP.x, y: midP.y },
        color: pillColor,
      });
    }
  }

  // 7. Objective `( + )` Reticles projected onto their `objFloorZ` plane
  for (const obj of compound.objectives) {
    const pal =
      obj.marker.controlledBy === "south"
        ? OBJECTIVE_RETICLE_THEME.south
        : obj.marker.controlledBy === "north"
        ? OBJECTIVE_RETICLE_THEME.north
        : OBJECTIVE_RETICLE_THEME.neutral;
    const ringPts: ProjectedPoint3D[] = [];
    const segs = 24;
    const rad = 0.85;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      ringPts.push(
        projectPoint3D(
          {
            x: obj.marker.x + Math.cos(a) * rad,
            y: obj.marker.y + Math.sin(a) * rad,
            z: obj.objFloorZ + 0.04,
          },
          centroid,
          camera,
          viewport
        )
      );
    }
    ctx.save();
    drawPolygonProjected(ctx, ringPts, pal.ringWash, pal.ringStroke, 1.8);
    // Crosshair ticks
    const tickPairs: Array<[Point3D, Point3D]> = [
      [
        { x: obj.marker.x - 1.1, y: obj.marker.y, z: obj.objFloorZ + 0.05 },
        { x: obj.marker.x + 1.1, y: obj.marker.y, z: obj.objFloorZ + 0.05 },
      ],
      [
        { x: obj.marker.x, y: obj.marker.y - 1.1, z: obj.objFloorZ + 0.05 },
        { x: obj.marker.x, y: obj.marker.y + 1.1, z: obj.objFloorZ + 0.05 },
      ],
    ];
    ctx.strokeStyle = pal.crosshairStroke;
    ctx.lineWidth = 1.2;
    for (const [pA, pB] of tickPairs) {
      const sa = projectPoint3D(pA, centroid, camera, viewport);
      const sb = projectPoint3D(pB, centroid, camera, viewport);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 8. 60 FPS Occluded-Unit X-Ray Silhouette Pass (zero `ctx.filter`, soft-dashed ~0.24 alpha over nearer walls/lofts)
  const solidOccluders = projectedQuads.filter(
    (entry) => entry.quad.isSolidOccluder && (entry.quad.alpha ?? 1) >= 0.5
  );
  const occludedUnitIdSet = new Set<string>();
  const occludedUnitIds: string[] = [];

  for (const ue of unitEntries) {
    const probes = [ue.bodyScreen, ue.capScreen];
    let isOccluded = false;
    for (const occ of solidOccluders) {
      if (occ.sortKey <= ue.sortKey + 0.02) continue;
      for (const p of probes) {
        if (
          p.x < occ.minX ||
          p.x > occ.maxX ||
          p.y < occ.minY ||
          p.y > occ.maxY
        ) {
          continue;
        }
        if (pointInPolygon(p, occ.proj)) {
          isOccluded = true;
          break;
        }
      }
      if (isOccluded) break;
    }

    if (isOccluded) {
      occludedUnitIdSet.add(ue.unitId);
      occludedUnitIds.push(ue.unitId);
      const { rx, ry } = getBaseRadiiInches(ue.base);
      const coreR = getUnitBodyCoreRadiusInches(ue.base);
      const sidePal =
        ue.side === "south" ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;

      ctx.save();
      ctx.globalAlpha = 0.24;
      draw3DCylinder({
        ctx,
        center: { x: ue.x, y: ue.y, z: ue.z },
        rx,
        ry,
        rotDeg: ue.rot,
        height: 0.08,
        centroid,
        camera,
        viewport,
        baseFill: sidePal.baseGradInner,
        wallFill: sidePal.baseGradInner,
        topFill: sidePal.baseGradInner,
        stroke: ue.isDown ? SIDE_TOKEN_THEME.downRingStroke : sidePal.silhouetteStroke,
        dashed: true,
      });
      draw3DCylinder({
        ctx,
        center: { x: ue.x, y: ue.y, z: ue.z },
        rx: coreR,
        ry: coreR,
        rotDeg: 0,
        height: ue.effHeight,
        centroid,
        camera,
        viewport,
        baseFill: "rgba(0,0,0,0)",
        wallFill: sidePal.silhouetteFill,
        topFill: sidePal.silhouetteVisibleFill,
        stroke: ue.isDown ? SIDE_TOKEN_THEME.downRingStroke : sidePal.silhouetteStroke,
        dashed: true,
      });
      ctx.restore();
    }
  }

  // 8.5. De-collided 3D Pill Pass: Unit `[CODE]` Caps & `X-Ray Openings` Pills (`BREACH` / `DOOR` / `WIN`)
  const occupiedLabelRects: ScreenRect[] = [];
  const placedLabels: Inspector3DPlacedLabel[] = [];
  const downReferenceCageCount = unitEntries.filter(
    (u) => u.hasStandingReferenceCage
  ).length;

  for (const ue of unitEntries) {
    const isOccluded = occludedUnitIdSet.has(ue.unitId);
    const sidePal =
      ue.side === "south" ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
    const labelZ = ue.hasStandingReferenceCage
      ? ue.z + ue.standingHeight + 0.3
      : ue.z + ue.effHeight + 0.35;
    const capP = projectPoint3D(
      { x: ue.x, y: ue.y, z: labelZ },
      centroid,
      camera,
      viewport
    );
    const tag = `${ue.isGhost && ue.orderIndex ? `#${ue.orderIndex} ` : ""}[${
      ue.code
    }]${ue.isDown ? " ↓ DOWN" : ""}`;

    ctx.save();
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(tag).width + 8;
    const th = 14;
    const placed = placeViewportClampedFloatingPill({
      anchor: { x: capP.x, y: capP.y },
      pillWidth: tw,
      pillHeight: th,
      viewportWidth: W,
      viewportHeight: Math.max(60, H - 24),
      occupiedRects: occupiedLabelRects,
      insetPx: 8,
      gapPx: 3,
      preferredNudgeY: "up",
      meta: { kind: "badge", id: `u3d:${ue.unitId}`, text: tag },
    });
    occupiedLabelRects.push(placed.rect);
    placedLabels.push({
      id: `u3d:${ue.unitId}`,
      kind: "unit",
      text: tag,
      rect: placed.rect,
    });

    if (isOccluded) {
      ctx.globalAlpha = 0.68;
    }
    if (Math.hypot(placed.x - capP.x, placed.y - capP.y) > 8) {
      ctx.strokeStyle = ue.isDown
        ? "rgba(251, 191, 36, 0.55)"
        : "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(capP.x, capP.y);
      ctx.lineTo(placed.x, placed.y);
      ctx.stroke();
    }
    roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 4);
    ctx.fillStyle = "rgba(9, 13, 19, 0.92)";
    ctx.fill();
    ctx.strokeStyle = ue.isGhost
      ? SCOUT_GHOST_THEME.focusedHalo
      : ue.isDown
      ? SIDE_TOKEN_THEME.downRingStroke
      : sidePal.rimStroke;
    ctx.lineWidth = 1.1;
    if (isOccluded) ctx.setLineDash([3, 2]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = ue.isDown
      ? "#fde68a"
      : SIDE_TOKEN_THEME.codeLabelFill;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, placed.x, placed.y + 0.5);
    ctx.restore();
  }

  for (const apLbl of pendingApertureLabels) {
    ctx.save();
    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(apLbl.text).width + 8;
    const th = 13;
    const placed = placeViewportClampedFloatingPill({
      anchor: apLbl.anchor,
      pillWidth: tw,
      pillHeight: th,
      viewportWidth: W,
      viewportHeight: Math.max(60, H - 24),
      occupiedRects: occupiedLabelRects,
      insetPx: 8,
      gapPx: 3,
      preferredNudgeY: "up",
      meta: { kind: "badge", id: apLbl.id, text: apLbl.text },
    });
    occupiedLabelRects.push(placed.rect);
    placedLabels.push({
      id: apLbl.id,
      kind: "aperture",
      text: apLbl.text,
      rect: placed.rect,
    });

    if (Math.hypot(placed.x - apLbl.anchor.x, placed.y - apLbl.anchor.y) > 7) {
      ctx.strokeStyle = apLbl.color;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(apLbl.anchor.x, apLbl.anchor.y);
      ctx.lineTo(placed.x, placed.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 4);
    ctx.fillStyle = "rgba(10, 14, 20, 0.92)";
    ctx.fill();
    ctx.strokeStyle = apLbl.color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = apLbl.color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(apLbl.text, placed.x, placed.y + 0.5);
    ctx.restore();
  }

  // Rising wisp ticks & `↑ ∞` pills for capped sky-high obscuring volumes
  for (const plume of pendingPlumeLabels) {
    ctx.save();
    ctx.globalAlpha = plume.alpha;
    ctx.strokeStyle = INSPECTOR_3D_VOLUME_PLUME_THEME.wispStroke;
    ctx.lineWidth = 1.0;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    for (const w of plume.wisps) {
      const sa = projectPoint3D(w.a, centroid, camera, viewport);
      const sb = projectPoint3D(w.b, centroid, camera, viewport);
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
    const tw = ctx.measureText(plume.text).width + 8;
    const th = 13;
    const placed = placeViewportClampedFloatingPill({
      anchor: plume.anchor,
      pillWidth: tw,
      pillHeight: th,
      viewportWidth: W,
      viewportHeight: Math.max(60, H - 24),
      occupiedRects: occupiedLabelRects,
      insetPx: 8,
      gapPx: 3,
      preferredNudgeY: "up",
      meta: { kind: "badge", id: plume.id, text: plume.text },
    });
    occupiedLabelRects.push(placed.rect);
    placedLabels.push({
      id: plume.id,
      kind: "plume",
      text: plume.text,
      rect: placed.rect,
    });

    roundRectPath(ctx, placed.x - tw * 0.5, placed.y - th * 0.5, tw, th, 4);
    ctx.fillStyle = INSPECTOR_3D_VOLUME_PLUME_THEME.pillBg;
    ctx.fill();
    ctx.strokeStyle = INSPECTOR_3D_VOLUME_PLUME_THEME.pillBorder;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 2]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = INSPECTOR_3D_VOLUME_PLUME_THEME.pillFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(plume.text, placed.x, placed.y + 0.5);
    ctx.restore();
  }

  // 9. Active 3D `computeLoS25D` Sightline Rays & Exact 3D Hit / Occlusion Pins
  for (const trace of rayTraces) {
    const sEye = projectPoint3D(trace.eyePoint, centroid, camera, viewport);
    const sTop = projectPoint3D(trace.targetTopPoint, centroid, camera, viewport);
    const sBase = projectPoint3D(trace.targetBasePoint, centroid, camera, viewport);

    ctx.save();
    if (trace.isIndirectNoLoS) {
      const midWorld: Point3D = {
        x: (trace.eyePoint.x + trace.targetTopPoint.x) * 0.5,
        y: (trace.eyePoint.y + trace.targetTopPoint.y) * 0.5,
        z: Math.max(trace.eyePoint.z, trace.targetTopPoint.z, bounds.maxZ) + 2.2,
      };
      const sApex = projectPoint3D(midWorld, centroid, camera, viewport);
      ctx.strokeStyle = SCOUT_GHOST_THEME.exposure.indirectStroke;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.quadraticCurveTo(sApex.x, sApex.y, sTop.x, sTop.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const pillText = `${trace.observerCode}→${trace.targetCode} INDIRECT (NO LOS)`;
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const pw = ctx.measureText(pillText).width + 10;
      const ph = 15;
      roundRectPath(ctx, sApex.x - pw * 0.5, sApex.y - ph * 0.5, pw, ph, 4);
      ctx.fillStyle = "rgba(18, 14, 30, 0.94)";
      ctx.fill();
      ctx.strokeStyle = SCOUT_GHOST_THEME.exposure.indirectStroke;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = SCOUT_GHOST_THEME.exposure.indirectFg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pillText, sApex.x, sApex.y + 0.5);
    } else if (trace.status === "BLOCKED") {
      const sHit = trace.hitPoint3D
        ? projectPoint3D(trace.hitPoint3D, centroid, camera, viewport)
        : sTop;

      // Solid crimson ray from eye to exact 3D occlusion point
      ctx.strokeStyle = "rgba(8, 10, 14, 0.72)";
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.lineTo(sHit.x, sHit.y);
      ctx.stroke();

      ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.stroke;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.lineTo(sHit.x, sHit.y);
      ctx.stroke();

      // Dim dotted occluded post-hit tail
      if (trace.hitPoint3D) {
        ctx.strokeStyle = "rgba(248, 113, 113, 0.35)";
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(sHit.x, sHit.y);
        ctx.lineTo(sTop.x, sTop.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Exact 3D occlusion pin `✕ BLOCKED`
      ctx.fillStyle = "#ef4444";
      ctx.strokeStyle = "#fee2e2";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sHit.x, sHit.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const hitTag = trace.hitPoint3D
        ? `✕ BLOCKED (Z ${formatSignedInches(trace.hitPoint3D.z)})`
        : "✕ BLOCKED";
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const pw = ctx.measureText(hitTag).width + 10;
      const ph = 15;
      const py = Math.max(14, sHit.y - 16);
      roundRectPath(ctx, sHit.x - pw * 0.5, py - ph * 0.5, pw, ph, 4);
      ctx.fillStyle = LOS_AND_RING_THEME.los.blocked.bg;
      ctx.fill();
      ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.stroke;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = LOS_AND_RING_THEME.los.blocked.fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(hitTag, sHit.x, py + 0.5);
    } else {
      const isPartial = trace.status === "PARTIAL";
      const rayStroke = isPartial
        ? LOS_AND_RING_THEME.los.partial.stroke
        : LOS_AND_RING_THEME.los.clear.stroke;
      const pillBg = isPartial
        ? LOS_AND_RING_THEME.los.partial.bg
        : LOS_AND_RING_THEME.los.clear.bg;
      const pillFg = isPartial
        ? LOS_AND_RING_THEME.los.partial.fg
        : LOS_AND_RING_THEME.los.clear.fg;

      // Translucent vertical sight fan from eye to target top..base
      ctx.fillStyle = isPartial
        ? LOS_AND_RING_THEME.los.partial.coneFill
        : LOS_AND_RING_THEME.los.clear.coneFill;
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.lineTo(sTop.x, sTop.y);
      ctx.lineTo(sBase.x, sBase.y);
      ctx.closePath();
      ctx.fill();

      // Primary clear top ray
      ctx.strokeStyle = "rgba(8, 10, 14, 0.68)";
      ctx.lineWidth = 4.0;
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.lineTo(sTop.x, sTop.y);
      ctx.stroke();

      ctx.strokeStyle = rayStroke;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(sEye.x, sEye.y);
      ctx.lineTo(sTop.x, sTop.y);
      ctx.stroke();

      // If PARTIAL, draw exact sill/cover clip point on lower base ray
      if (trace.partialClipPoint3D) {
        const sClip = projectPoint3D(
          trace.partialClipPoint3D,
          centroid,
          camera,
          viewport
        );
        ctx.strokeStyle = LOS_AND_RING_THEME.los.partial.horizonRay;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(sEye.x, sEye.y);
        ctx.lineTo(sClip.x, sClip.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = "#fbbf24";
        ctx.beginPath();
        ctx.arc(sClip.x, sClip.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      const mx = (sEye.x + sTop.x) * 0.5;
      const my = Math.max(14, (sEye.y + sTop.y) * 0.5 - 12);
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const pw = ctx.measureText(trace.statusLabel).width + 10;
      const ph = 15;
      roundRectPath(ctx, mx - pw * 0.5, my - ph * 0.5, pw, ph, 4);
      ctx.fillStyle = pillBg;
      ctx.fill();
      ctx.strokeStyle = rayStroke;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.fillStyle = pillFg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(trace.statusLabel, mx, my + 0.5);
    }

    // Eye-origin brass dot
    ctx.fillStyle = LOS_AND_RING_THEME.los.eyeMarkerFill;
    ctx.beginPath();
    ctx.arc(sEye.x, sEye.y, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 10. Rotating Mini Compass Gizmo (bottom-right) & Camera Readout (bottom-left)
  ctx.save();
  const compassX = W - 26;
  const compassY = H - 24;
  const compassR = 14;
  const yawRad = (camera.yawDeg * Math.PI) / 180;
  // North vector `(0, +1)` projected into compass screen space
  const nx = -Math.sin(yawRad) * compassR;
  const ny = -Math.cos(yawRad) * compassR;
  ctx.fillStyle = "rgba(10, 14, 20, 0.80)";
  ctx.strokeStyle = "rgba(212, 168, 67, 0.42)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(compassX, compassY, compassR + 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = "#f06e7c";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(compassX, compassY);
  ctx.lineTo(compassX + nx, compassY + ny);
  ctx.stroke();

  ctx.strokeStyle = "#58bed1";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(compassX, compassY);
  ctx.lineTo(compassX - nx * 0.7, compassY - ny * 0.7);
  ctx.stroke();

  ctx.font = "800 8px 'Segoe UI', system-ui, sans-serif";
  ctx.fillStyle = "#fda4af";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("N", compassX + nx * 0.72, compassY + ny * 0.72);

  // Camera telemetry chip
  const camText = `Yaw ${Math.round(camera.yawDeg)}° • Pitch ${Math.round(
    camera.pitchDeg
  )}° • ${camera.zoom.toFixed(1)}×`;
  ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
  const cw = ctx.measureText(camText).width + 10;
  roundRectPath(ctx, 8, H - 22, cw, 15, 4);
  ctx.fillStyle = "rgba(10, 14, 20, 0.82)";
  ctx.fill();
  ctx.fillStyle = "#94a3b8";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(camText, 13, H - 14.5);
  ctx.restore();

  ctx.restore();

  return {
    drawnFaceCount: projectedQuads.length,
    slopedRampFaceCount,
    sunkenWallQuadCount,
    cappedPlumeCount,
    unitCount: unitEntries.length,
    downReferenceCageCount,
    drawnBreachVolumeCount,
    occludedUnitIds,
    placedLabels,
    rayTraces,
  };
}
