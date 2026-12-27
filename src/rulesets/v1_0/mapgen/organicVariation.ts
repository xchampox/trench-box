import {
  distance2D,
  distanceToPolygonEdges,
  isNonStandableBarrierPiece,
  localToWorld,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../../engine/geometry";
export { createMulberry32, hashSeedInput } from "../../../engine/matchLoop";
import type {
  BoardConfig,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
} from "../../../engine/types";
import {
  TERRAIN_PREFABS_V1_1,
} from "../terrainPrefabs";
import {
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  EXTENDED_CENTERPIECE_TEMPLATES,
  FLANK_OBJECTIVE_TEMPLATES,
} from "./objectiveFloorplans";

export function normalizeSymmetryMode(raw?: string): MatchSymmetryMode {
  const cleaned = (raw ?? "rotational_180").trim().toLowerCase();
  if (cleaned === "quasi_symmetric") return "quasi_symmetric";
  if (cleaned === "asymmetric") return "asymmetric";
  return "rotational_180";
}

/* ============================================================================
 * 2D Convex Hull, Exact Polygon Overlap & Unified Footprint Envelopes
 * ========================================================================== */

export interface BBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computePointsBBox(pts: readonly Point2D[]): BBox2D {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function bboxesOverlap(a: BBox2D, b: BBox2D, pad = 0): boolean {
  return !(
    a.maxX + pad < b.minX ||
    b.maxX + pad < a.minX ||
    a.maxY + pad < b.minY ||
    b.maxY + pad < a.minY
  );
}

export function bboxGap(a: BBox2D, b: BBox2D): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

export function computeConvexHull2D(pts: readonly Point2D[]): Point2D[] {
  if (pts.length <= 2) return [...pts];
  const sorted = [...pts].sort((a, b) =>
    Math.abs(a.x - b.x) > 1e-6 ? a.x - b.x : a.y - b.y
  );
  const cross = (o: Point2D, a: Point2D, b: Point2D): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-7
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-7
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = [...lower, ...upper];
  return hull.length >= 3 ? hull : [...pts];
}

export function segmentsIntersectInclusive(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  eps = 1e-4
): boolean {
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-8) return false;
  const qpx = b1.x - a1.x;
  const qpy = b1.y - a1.y;
  const t = (qpx * d2y - qpy * d2x) / denom;
  const u = (qpx * d1y - qpy * d1x) / denom;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

export function polygonsInteriorOverlap(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
  preBBa?: BBox2D,
  preBBb?: BBox2D
): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  const bbA = preBBa ?? computePointsBBox(polyA);
  const bbB = preBBb ?? computePointsBBox(polyB);
  if (!bboxesOverlap(bbA, bbB, -1e-4)) return false;

  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (segmentsIntersectInclusive(a1, a2, b1, b2, 5e-4)) return true;
    }
  }

  const checkPointsInside = (
    src: readonly Point2D[],
    dst: Point2D[],
    dstBB: BBox2D
  ): boolean => {
    for (let i = 0; i < src.length; i++) {
      const p = src[i];
      if (
        p.x >= dstBB.minX &&
        p.x <= dstBB.maxX &&
        p.y >= dstBB.minY &&
        p.y <= dstBB.maxY &&
        pointInPolygon(p, dst) &&
        distanceToPolygonEdges(p, dst) > 1e-3
      ) {
        return true;
      }
      const next = src[(i + 1) % src.length];
      const mid = { x: (p.x + next.x) * 0.5, y: (p.y + next.y) * 0.5 };
      if (
        mid.x >= dstBB.minX &&
        mid.x <= dstBB.maxX &&
        mid.y >= dstBB.minY &&
        mid.y <= dstBB.maxY &&
        pointInPolygon(mid, dst) &&
        distanceToPolygonEdges(mid, dst) > 1e-3
      ) {
        return true;
      }
    }
    const c = polygonCentroid(src as Point2D[]);
    return (
      c.x >= dstBB.minX &&
      c.x <= dstBB.maxX &&
      c.y >= dstBB.minY &&
      c.y <= dstBB.maxY &&
      pointInPolygon(c, dst) &&
      distanceToPolygonEdges(c, dst) > 1e-3
    );
  };

  if (checkPointsInside(polyA, polyB as Point2D[], bbB)) return true;
  if (checkPointsInside(polyB, polyA as Point2D[], bbA)) return true;
  return false;
}

export function minPolygonGap(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
  preBBa?: BBox2D,
  preBBb?: BBox2D
): number {
  const bbA = preBBa ?? computePointsBBox(polyA);
  const bbB = preBBb ?? computePointsBBox(polyB);
  if (
    bboxesOverlap(bbA, bbB, -1e-4) &&
    polygonsInteriorOverlap(polyA, polyB, bbA, bbB)
  ) {
    return 0;
  }
  let best = Number.POSITIVE_INFINITY;
  for (const p of polyA) {
    const d = distanceToPolygonEdges(p, polyB as Point2D[]);
    if (d < best) best = d;
  }
  for (const p of polyB) {
    const d = distanceToPolygonEdges(p, polyA as Point2D[]);
    if (d < best) best = d;
  }
  return best;
}

export function isPolygonGapBelow(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
  threshold: number,
  preBBa?: BBox2D,
  preBBb?: BBox2D
): boolean {
  const bbA = preBBa ?? computePointsBBox(polyA);
  const bbB = preBBb ?? computePointsBBox(polyB);
  if (!bboxesOverlap(bbA, bbB, threshold)) return false;
  if (bboxGap(bbA, bbB) >= threshold) return false;
  if (
    bboxesOverlap(bbA, bbB, -1e-4) &&
    polygonsInteriorOverlap(polyA, polyB, bbA, bbB)
  ) {
    return true;
  }
  for (const p of polyA) {
    if (distanceToPolygonEdges(p, polyB as Point2D[]) < threshold) return true;
  }
  for (const p of polyB) {
    if (distanceToPolygonEdges(p, polyA as Point2D[]) < threshold) return true;
  }
  return false;
}

export function polygonSignedArea(pts: readonly Point2D[]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/**
 * Computes the minimum interior corner angle (in degrees) across all vertices of a simple polygon.
 * Convex corners lie in `(0°, 180°)` and reflex (concave L-notch) corners lie in `(180°, 360°)`;
 * also rejects sharp `< minDeg` reflex spikes so neither acute pizza-slice tips nor acute inward spikes pass.
 */
export function computeMinPolygonInteriorCornerDeg(
  pts: readonly Point2D[]
): number {
  const n = pts.length;
  if (n < 3) return 0;
  const area = polygonSignedArea(pts);
  if (Math.abs(area) < 1e-5) return 0;
  const isCCW = area >= 0;

  let minDeg = 360;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const ux = prev.x - cur.x;
    const uy = prev.y - cur.y;
    const vx = next.x - cur.x;
    const vy = next.y - cur.y;
    const uLen = Math.hypot(ux, uy);
    const vLen = Math.hypot(vx, vy);
    if (uLen < 1e-5 || vLen < 1e-5) return 0;

    // Skip nearly-collinear subdivided straight-edge vertices (~180° interior angle)
    const cosTheta = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (uLen * vLen)));
    const unsignedDeg = (Math.acos(cosTheta) * 180) / Math.PI;
    // Outgoing edge eOut = next - cur, incoming edge eIn = cur - prev = -u
    const turnCross = -ux * vy - -uy * vx; // eIn.x * eOut.y - eIn.y * eOut.x
    const isConvexTurn = isCCW ? turnCross >= -1e-5 : turnCross <= 1e-5;
    const interiorDeg = isConvexTurn ? unsignedDeg : 360 - unsignedDeg;
    const effectiveCornerDeg = Math.min(interiorDeg, unsignedDeg);
    if (effectiveCornerDeg < minDeg) {
      minDeg = effectiveCornerDeg;
    }
  }
  return minDeg;
}

/**
 * Computes the minimum oriented bounding-box width across polygon edge orientations.
 */
export function computePolygonMinOrientedWidth(pts: readonly Point2D[]): number {
  const hull = computeConvexHull2D(pts);
  if (hull.length < 3) return 0;
  let minSpan = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-5) continue;
    const nx = -dy / len;
    const ny = dx / len;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const p of hull) {
      const proj = p.x * nx + p.y * ny;
      if (proj < lo) lo = proj;
      if (proj > hi) hi = proj;
    }
    const span = hi - lo;
    if (span < minSpan) minSpan = span;
  }
  return Number.isFinite(minSpan) ? minSpan : 0;
}

/**
 * Anti-Wedge Ruin Guard: enforces `>= 75°` interior corner angles on ruin `footprint` and `floor`
 * polygons and `>= 2.4"` minimum interior room width on ruin `footprint` polygons.
 */
export function isRuinPolygonAntiWedgeValid(
  pts: readonly Point2D[],
  opts?: {
    minCornerDeg?: number;
    minWidthInches?: number;
  }
): boolean {
  const minCornerDeg = opts?.minCornerDeg ?? 75;
  if (computeMinPolygonInteriorCornerDeg(pts) < minCornerDeg - 1e-3) {
    return false;
  }
  if (opts?.minWidthInches !== undefined && opts.minWidthInches > 0) {
    if (computePolygonMinOrientedWidth(pts) < opts.minWidthInches - 1e-3) {
      return false;
    }
  }
  return true;
}

/* ============================================================================
 * Two-Zone Threat-Facing Directional Terrain Yaw Clamping
 * ========================================================================== */

export interface DirectionalPrefabSpec {
  /** Local threat-facing forward normal (all standard directional prefabs face `+Y`: `{ x: 0, y: 1 }`). */
  localForward: Point2D;
  /** True for symmetric linear walls/barricades/traps where `rot` and `rot + 180°` present the same broadside. */
  bilateral: boolean;
}

export const DIRECTIONAL_PREFAB_SPECS: Readonly<Record<string, DirectionalPrefabSpec>> = {
  earthwork_artillery_berm: { localForward: { x: 0, y: 1 }, bilateral: false },
  rocky_plateau: { localForward: { x: 0, y: 1 }, bilateral: false },
  cover_supply_strongpoint: { localForward: { x: 0, y: 1 }, bilateral: false },
  cover_crescent_sandbags: { localForward: { x: 0, y: 1 }, bilateral: false },
  bunker_armoured: { localForward: { x: 0, y: 1 }, bilateral: false },
  trench_zigzag_firebay: { localForward: { x: 0, y: 1 }, bilateral: false },
  emplacement_mortar_pit: { localForward: { x: 0, y: 1 }, bilateral: false },
  sandbag_barricade: { localForward: { x: 0, y: 1 }, bilateral: true },
  ruined_stone_wall: { localForward: { x: 0, y: 1 }, bilateral: true },
  high_curtain_wall: { localForward: { x: 0, y: 1 }, bilateral: true },
  cover_tank_traps: { localForward: { x: 0, y: 1 }, bilateral: true },
  barbed_wire_roll: { localForward: { x: 0, y: 1 }, bilateral: true },
};

export function isDirectionalPrefabId(prefabId: string): boolean {
  return Boolean(DIRECTIONAL_PREFAB_SPECS[prefabId]);
}

export function getEnemyDzDirectionForY(
  y: number,
  boardHeight: number
): Point2D {
  return y <= boardHeight * 0.5 ? { x: 0, y: 1 } : { x: 0, y: -1 };
}

export function isDeepCentralNmlY(y: number, boardHeight: number): boolean {
  return Math.abs(y - boardHeight * 0.5) <= 4.5;
}

function signedAngleDeltaDeg(angleDeg: number, refDeg: number): number {
  let d = ((angleDeg - refDeg) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/**
 * Clamps world rotation of directional terrain prefabs using the two-zone threat-facing rules:
 *  - Inside DZs & Outer NML Approach Bands (`|y - H/2| > 4.5"`, covering all DZs and `<= 5.0"` off DZ lines):
 *    clamp within `±28°` (`<= ±30°`, `dot >= 0.88 >= 0.82`) of facing the opposing DZ.
 *  - Deep Central NML (`|y - H/2| <= 4.5"`):
 *    allow oblique flank angles up to `±52°` (`<= ±55°`, `dot >= 0.61 >= 0.55`) while forbidding `75°–90°` vertical planks.
 */
export function clampDirectionalPrefabWorldYaw(
  prefabId: string,
  center: Point2D,
  rawRotDeg: number,
  board: BoardConfig
): number {
  const spec = DIRECTIONAL_PREFAB_SPECS[prefabId];
  if (!spec) return normalizeDegrees(rawRotDeg);

  const isNorthHalf = center.y > board.height * 0.5;
  const baseFacingDeg = isNorthHalf ? 180 : 0;
  const maxOffsetDeg = isDeepCentralNmlY(center.y, board.height) ? 48 : 26;

  let candidateRot = normalizeDegrees(rawRotDeg);
  let delta = signedAngleDeltaDeg(candidateRot, baseFacingDeg);

  // If a caller generated South-oriented angles (e.g. [-30..+30]) for a North-half point in asymmetric mode,
  // or passed the back side of a bilateral wall, flip by 180° first to preserve organic signed variety!
  if (Math.abs(delta) > 95) {
    candidateRot = normalizeDegrees(candidateRot + 180);
    delta = signedAngleDeltaDeg(candidateRot, baseFacingDeg);
  }

  if (Math.abs(delta) > maxOffsetDeg) {
    // Map steep 75°-90° angles in central NML into crisp oblique flank angles (32°-50°) rather than 0°
    if (isDeepCentralNmlY(center.y, board.height) && Math.abs(delta) >= 70) {
      const sign = delta >= 0 ? 1 : center.x < board.width * 0.5 ? 1 : -1;
      delta = sign * 42;
    } else {
      delta = Math.max(-maxOffsetDeg, Math.min(maxOffsetDeg, delta));
    }
  }

  return normalizeDegrees(baseFacingDeg + delta);
}

export function isSimpleNonSelfIntersectingPolygon(
  pts: readonly Point2D[],
  minEdgeLen = 0.22
): boolean {
  const n = pts.length;
  if (n < 3) return false;
  if (Math.abs(polygonSignedArea(pts)) < 0.25) return false;

  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    if (distance2D(a1, a2) < minEdgeLen) return false;

    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (segmentsIntersectInclusive(a1, a2, b1, b2, -1e-4)) {
        return false;
      }
      if (
        distanceToPolygonEdges(a1, [b1, b2]) < 0.08 &&
        j !== (i + n - 1) % n
      ) {
        // Guard against near-pinched non-adjacent folds
        const mx = (b1.x + b2.x) * 0.5;
        const my = (b1.y + b2.y) * 0.5;
        if (distance2D(a1, { x: mx, y: my }) < 0.14) {
          return false;
        }
      }
    }
  }
  return true;
}

export function isPolygonWhollyInsidePolygon(
  inner: readonly Point2D[],
  outer: readonly Point2D[],
  minInsetInches = 0
): boolean {
  if (inner.length < 3 || outer.length < 3) return false;
  const outerPts = outer as Point2D[];
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i];
    const b = inner[(i + 1) % inner.length];
    const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    if (!pointInPolygon(a, outerPts) || !pointInPolygon(mid, outerPts)) {
      return false;
    }
    if (minInsetInches > 1e-5) {
      if (
        distanceToPolygonEdges(a, outerPts) < minInsetInches - 1e-4 ||
        distanceToPolygonEdges(mid, outerPts) < minInsetInches - 1e-4
      ) {
        return false;
      }
    }
  }
  for (let i = 0; i < inner.length; i++) {
    const a1 = inner[i];
    const a2 = inner[(i + 1) % inner.length];
    for (let j = 0; j < outer.length; j++) {
      const b1 = outer[j];
      const b2 = outer[(j + 1) % outer.length];
      if (segmentsIntersectInclusive(a1, a2, b1, b2, -1e-5)) {
        return false;
      }
    }
  }
  return true;
}

export function isStackedHilltopChildPair(
  a: TerrainPiece,
  b: TerrainPiece
): boolean {
  const checkParentChild = (
    parent: TerrainPiece,
    child: TerrainPiece
  ): boolean => {
    if (parent.undersideZ !== undefined) return false;
    if (child.undersideZ === undefined) return false;
    if (!parent.tags.includes("raised_ground") || parent.floorZ < 1.0) {
      return false;
    }
    if (Math.abs(child.undersideZ - parent.floorZ) > 0.05) return false;
    if (child.floorZ < parent.floorZ - 0.05) return false;
    return isPolygonWhollyInsidePolygon(child.points, parent.points, 0.05);
  };
  return checkParentChild(a, b) || checkParentChild(b, a);
}

/**
 * Headless verifier for inter-piece polygon overlaps across distinct logical pieces
 * (`(a.compoundId ?? a.id) !== (b.compoundId ?? b.id)`), excluding intentional elevated
 * bridge deck-lip abutments and valid stacked hilltop child pieces (`undersideZ === plateau.floorZ`).
 */
export function findNonBridgeDistinctPieceOverlaps(
  terrain: readonly TerrainPiece[]
): Array<{ pieceAId: string; pieceBId: string; labelA: string; labelB: string }> {
  const overlaps: Array<{
    pieceAId: string;
    pieceBId: string;
    labelA: string;
    labelB: string;
  }> = [];
  const boxes = terrain.map((p) => computePointsBBox(p.points));
  for (let i = 0; i < terrain.length; i++) {
    const a = terrain[i];
    if (a.tags.includes("bridge")) continue;
    const groupA = a.compoundId ?? a.id;
    const bbA = boxes[i];
    for (let j = i + 1; j < terrain.length; j++) {
      const b = terrain[j];
      if (b.tags.includes("bridge")) continue;
      const groupB = b.compoundId ?? b.id;
      if (groupA === groupB) continue;
      if (!bboxesOverlap(bbA, boxes[j], -1e-4)) continue;
      if (isStackedHilltopChildPair(a, b)) continue;
      if (polygonsInteriorOverlap(a.points, b.points)) {
        overlaps.push({
          pieceAId: a.id,
          pieceBId: b.id,
          labelA: a.label,
          labelB: b.label,
        });
      }
    }
  }
  return overlaps;
}

/* ============================================================================
 * Deterministic Prefab Instantiation & Unified Footprint Exclusion Registry
 * ========================================================================== */

export interface PlacedFootprintEnvelope {
  groupId: string;
  isBuildingOrObjective: boolean;
  isTrench: boolean;
  isBridge: boolean;
  isSolid60mmBlocker: boolean;
  isSmoke: boolean;
  objectiveGroundEntranceIndices: number[];
  hull: Point2D[];
  bbox: BBox2D;
  parts: TerrainPiece[];
  partBBoxes: BBox2D[];
}

export interface PrefabSpawnContext {
  seq: number;
  terrain: TerrainPiece[];
  envelopes: PlacedFootprintEnvelope[];
}

let customPrefabResolver: ((prefabId: string) => TerrainPrefabDef | undefined) | null =
  null;

export function registerCustomPrefabResolver(
  resolver: ((prefabId: string) => TerrainPrefabDef | undefined) | null
): void {
  customPrefabResolver = resolver;
}

export function findPrefabDef(prefabId: string): TerrainPrefabDef {
  if (customPrefabResolver) {
    const dynamicDef = customPrefabResolver(prefabId);
    if (dynamicDef) return dynamicDef;
  }
  const central = CENTRAL_OBJECTIVE_TEMPLATES_180.find((p) => p.id === prefabId);
  if (central) return central;
  const extCentral = EXTENDED_CENTERPIECE_TEMPLATES.find((p) => p.id === prefabId);
  if (extCentral) return extCentral;
  const flank = FLANK_OBJECTIVE_TEMPLATES.find((p) => p.id === prefabId);
  if (flank) return flank;
  const found = TERRAIN_PREFABS_V1_1.find((p) => p.id === prefabId);
  if (!found) {
    throw new Error(`Unknown v1.1 terrain prefab "${prefabId}" in mapGen.`);
  }
  return found;
}

export const ORGANIC_AREA_PREFAB_IDS = new Set<string>([
  "thick_smoke_bank",
  "shell_crater",
  "rubble_field",
  "shallow_stream_ford",
  "difficult_mud_shellscrape",
  "burning_hellfire_crater",
  "mustard_gas_bog",
]);

export const EDGE_CHIPPABLE_NATURAL_PREFAB_IDS = new Set<string>([
  "rocky_plateau",
  "trench_revetment_block",
  "shell_crater",
  "rubble_field",
  "shallow_stream_ford",
  "difficult_mud_shellscrape",
  "burning_hellfire_crater",
  "mustard_gas_bog",
]);

/**
 * Track A — Deterministic Organic Edge-Subdivision + Normal-Chipping Pass:
 * Subdivides single-polygon natural terrain edges `> 2.5"` to inject 1–2 chamfer/crag vertices
 * with clamped normal jitter, validated strictly against polygon self-intersection.
 * Never run on compound building parts (whose wall/aperture/ladder joints must stay 0.00" flush).
 */
export function chipOrganicPolygonEdges(
  basePoints: readonly Point2D[],
  rng: () => number,
  opts?: {
    minEdgeLengthInches?: number;
    maxNormalJitterInches?: number;
  }
): Point2D[] {
  const n = basePoints.length;
  if (n < 3) return basePoints.map((p) => ({ x: p.x, y: p.y }));

  const minEdgeLen = opts?.minEdgeLengthInches ?? 2.5;
  const maxJitter = opts?.maxNormalJitterInches ?? 0.24;
  const isCCW = polygonSignedArea(basePoints) >= 0;

  let anySubdivided = false;
  const chipped: Point2D[] = [];

  for (let i = 0; i < n; i++) {
    const a = basePoints[i];
    const b = basePoints[(i + 1) % n];
    chipped.push({ x: roundCoord(a.x), y: roundCoord(a.y) });

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const edgeLen = Math.hypot(dx, dy);
    if (edgeLen <= minEdgeLen + 1e-4) continue;

    anySubdivided = true;
    const ux = dx / edgeLen;
    const uy = dy / edgeLen;
    // Outward normal for CCW is (uy, -ux); for CW is (-uy, ux)
    const nx = isCCW ? uy : -uy;
    const ny = isCCW ? -ux : ux;

    const clampedCap = Math.min(maxJitter, edgeLen * 0.095);
    const injectTwo = edgeLen >= 4.1 || rng() < 0.58;

    if (!injectTwo) {
      const t = 0.36 + rng() * 0.28;
      const sign = rng() < 0.5 ? -1 : 1;
      const mag = (0.38 + rng() * 0.62) * clampedCap;
      const dn = sign * mag;
      chipped.push({
        x: roundCoord(a.x + dx * t + nx * dn),
        y: roundCoord(a.y + dy * t + ny * dn),
      });
    } else {
      const t1 = 0.25 + rng() * 0.14;
      const t2 = 0.61 + rng() * 0.14;
      const sign1 = rng() < 0.5 ? -1 : 1;
      const sign2 = rng() < 0.68 ? -sign1 : sign1;
      const dn1 = sign1 * (0.35 + rng() * 0.65) * clampedCap;
      const dn2 = sign2 * (0.35 + rng() * 0.65) * clampedCap;
      chipped.push({
        x: roundCoord(a.x + dx * t1 + nx * dn1),
        y: roundCoord(a.y + dy * t1 + ny * dn1),
      });
      chipped.push({
        x: roundCoord(a.x + dx * t2 + nx * dn2),
        y: roundCoord(a.y + dy * t2 + ny * dn2),
      });
    }
  }

  if (!anySubdivided) {
    return basePoints.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
  }

  if (isSimpleNonSelfIntersectingPolygon(chipped, 0.22)) {
    return chipped;
  }
  return basePoints.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
}

export function varyOrganicAreaLocalPoints(
  prefabId: string,
  basePoints: readonly Point2D[],
  rng: () => number
): Point2D[] {
  if (prefabId === "thick_smoke_bank") {
    // Multi-lobe drifting cloud plume (strictly star-shaped polar curve -> 0 self-intersections)
    const vertexCount = 14;
    const lobes = 2 + Math.floor(rng() * 3); // 2, 3, or 4 billows
    const ph0 = rng() * Math.PI * 2;
    const ph1 = rng() * Math.PI * 2;
    const ph2 = rng() * Math.PI * 2;
    const rx = 2.15 + rng() * 0.4; // 2.15" .. 2.55" half-span
    const ry = 1.08 + rng() * 0.4; // 1.08" .. 1.48" half-depth
    const pts: Point2D[] = [];
    for (let i = 0; i < vertexCount; i++) {
      const theta = (i / vertexCount) * Math.PI * 2;
      const harmonic =
        1.0 +
        0.11 * Math.cos(theta + ph0) +
        0.14 * Math.sin(lobes * theta + ph1) +
        0.08 * Math.cos((lobes + 1) * theta + ph2) +
        (rng() - 0.5) * 0.06;
      const r = Math.max(0.78, Math.min(1.18, harmonic));
      pts.push({
        x: roundCoord(r * rx * Math.cos(theta)),
        y: roundCoord(r * ry * Math.sin(theta)),
      });
    }
    return pts;
  }

  const c = polygonCentroid(basePoints as Point2D[]);
  const sx = 0.88 + rng() * 0.24;
  const sy = 0.88 + rng() * 0.24;
  const freq = 2 + Math.floor(rng() * 3);
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  return basePoints.map((lp) => {
    const dx = (lp.x - c.x) * sx;
    const dy = (lp.y - c.y) * sy;
    const ang = Math.atan2(dy, dx);
    const mult = Math.max(
      0.78,
      Math.min(
        1.22,
        1.0 +
          0.11 * Math.sin(freq * ang + ph1) +
          0.07 * Math.cos((freq + 2) * ang + ph2) +
          (rng() - 0.5) * 0.07
      )
    );
    return {
      x: roundCoord(c.x + dx * mult),
      y: roundCoord(c.y + dy * mult),
    };
  });
}

export function buildPrefabPieces(
  ctx: PrefabSpawnContext,
  prefabId: string,
  opts: {
    center: Point2D;
    rotDeg: number;
    label?: string;
    objectiveId?: string;
    extraTags?: readonly string[];
    compoundIdOverride?: string;
    rng?: () => number;
  }
): TerrainPiece[] {
  const prefab = findPrefabDef(prefabId);
  const rot = normalizeDegrees(opts.rotDeg);
  const instanceIdx = ++ctx.seq;
  const baseName =
    opts.label?.trim() || `${prefab.shortLabel} ${instanceIdx}`;
  const isCompound = prefab.isCompound || prefab.parts.length > 1;
  const compoundId = isCompound
    ? opts.compoundIdOverride ?? `cmp_gen_${instanceIdx}`
    : undefined;
  const applyOrganicJitter =
    Boolean(opts.rng) && ORGANIC_AREA_PREFAB_IDS.has(prefabId);
  const applyEdgeChipping =
    Boolean(opts.rng) &&
    !isCompound &&
    EDGE_CHIPPABLE_NATURAL_PREFAB_IDS.has(prefabId);

  return prefab.parts.map((part, pIdx) => {
    let localPts =
      applyOrganicJitter && opts.rng
        ? varyOrganicAreaLocalPoints(prefabId, part.localPoints, opts.rng)
        : part.localPoints;
    if (applyEdgeChipping && opts.rng) {
      localPts = chipOrganicPolygonEdges(localPts, opts.rng, {
        minEdgeLengthInches: 2.5,
        maxNormalJitterInches: prefabId === "rocky_plateau" ? 0.22 : 0.25,
      });
    }
    const worldPts = localPts.map((lp) => {
      const wp = localToWorld(lp, opts.center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    const tagSet = new Set<string>([
      ...part.tags,
      `prefab_${prefabId}`,
      ...(isDirectionalPrefabId(prefabId) ? ["directional_terrain"] : []),
      ...(opts.extraTags ?? []),
      ...(opts.objectiveId ? ["objective", "indestructible"] : []),
    ]);
    return {
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label: isCompound ? `${baseName} • ${part.label}` : baseName,
      presetId: part.presetId,
      floorZ: roundCoord(part.floorZ),
      blockingZ: roundCoord(part.blockingZ),
      ...(part.undersideZ !== undefined
        ? { undersideZ: roundCoord(part.undersideZ) }
        : {}),
      tags: [...tagSet],
      locked: false,
      points: worldPts,
      ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
      partRole: part.partRole,
      ...(opts.objectiveId ? { objectiveId: opts.objectiveId } : {}),
    };
  });
}

export function buildEnvelopeForGroup(pieces: readonly TerrainPiece[]): PlacedFootprintEnvelope {
  const partBBoxes = pieces.map((p) => computePointsBBox(p.points));
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const allPts: Point2D[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const bb = partBBoxes[i];
    if (bb.minX < minX) minX = bb.minX;
    if (bb.minY < minY) minY = bb.minY;
    if (bb.maxX > maxX) maxX = bb.maxX;
    if (bb.maxY > maxY) maxY = bb.maxY;
    for (const pt of pieces[i].points) {
      allPts.push(pt);
    }
  }
  const hull = computeConvexHull2D(allPts);
  const bbox = { minX, minY, maxX, maxY };
  const isTrench = pieces.some((p) => p.tags.includes("trench"));
  const isBridge = pieces.some((p) => p.tags.includes("bridge"));
  const isWatercourseCrossing = pieces.some(
    (p) =>
      p.tags.includes("watercourse_crossing") ||
      p.tags.includes("ford") ||
      p.tags.includes("footbridge")
  );
  const isCompound = pieces.length > 1 || Boolean(pieces[0]?.compoundId);
  const isBuildingOrObjective =
    !isBridge &&
    !isTrench &&
    !isWatercourseCrossing &&
    (pieces.some((p) => Boolean(p.objectiveId)) ||
      (isCompound &&
        pieces.some(
          (p) =>
            p.partRole === "footprint" ||
            (p.partRole === "floor" && !p.tags.includes("raised_ground"))
        )));
  const isSmoke = pieces.some((p) => p.tags.includes("smoke"));
  const isSolid60mmBlocker = pieces.some(
    (c) =>
      !c.tags.includes("smoke") &&
      (c.tags.includes("impassable") ||
        (isNonStandableBarrierPiece(c) && c.blockingZ > 1.0 + 1e-4) ||
        (c.floorZ > 1.0 + 1e-4 &&
          !c.tags.includes("trench") &&
          !c.tags.includes("slope") &&
          !c.tags.includes("ramp") &&
          !c.tags.includes("ladder")))
  );
  const objectiveGroundEntranceIndices: number[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (!p.objectiveId) continue;
    const isGroundEntrance =
      p.partRole === "breach" ||
      p.partRole === "doorway" ||
      p.tags.includes("aperture_breach_both") ||
      p.tags.includes("aperture_door_ground") ||
      ((p.partRole === "ladder" || p.tags.includes("ladder")) &&
        p.floorZ <= 0.55);
    if (isGroundEntrance) {
      objectiveGroundEntranceIndices.push(i);
    }
  }
  return {
    groupId: pieces[0].compoundId ?? pieces[0].id,
    isBuildingOrObjective,
    isTrench,
    isBridge,
    isSolid60mmBlocker,
    isSmoke,
    objectiveGroundEntranceIndices,
    hull,
    bbox,
    parts: [...pieces],
    partBBoxes,
  };
}

export function registerPlacedGroup(
  ctx: PrefabSpawnContext,
  pieces: readonly TerrainPiece[]
): void {
  if (pieces.length === 0) return;
  ctx.terrain.push(...pieces);
  ctx.envelopes.push(buildEnvelopeForGroup(pieces));
}

export function mirror180Pieces(
  ctx: PrefabSpawnContext,
  sourcePieces: readonly TerrainPiece[],
  board: BoardConfig,
  mirrorLabelSuffix = "B"
): TerrainPiece[] {
  const W = board.width;
  const H = board.height;
  const instanceIdx = ++ctx.seq;
  const isCompound = Boolean(sourcePieces[0]?.compoundId);
  const rawBaseLabel =
    sourcePieces[0]?.compoundLabel ?? sourcePieces[0]?.label ?? "Terrain";
  const cleanBase = rawBaseLabel.replace(/\s+A$/, "");
  const mirrorCompoundLabel = `${cleanBase} ${mirrorLabelSuffix}`;
  const compoundId = isCompound ? `cmp_gen_${instanceIdx}` : undefined;

  return sourcePieces.map((src, pIdx) => {
    const mirroredPts = src.points.map((pt) => ({
      x: roundCoord(W - pt.x),
      y: roundCoord(H - pt.y),
    }));
    const partSubLabel = src.label.includes("•")
      ? src.label.split("•").slice(1).join("•").trim()
      : "";
    return {
      ...src,
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label:
        isCompound && partSubLabel
          ? `${mirrorCompoundLabel} • ${partSubLabel}`
          : mirrorCompoundLabel,
      points: mirroredPts,
      ...(compoundId
        ? { compoundId, compoundLabel: mirrorCompoundLabel }
        : {}),
    };
  });
}

export function areCandidatePiecesValidAgainstEnvelopes(
  envelopes: readonly PlacedFootprintEnvelope[],
  candidates: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number,
  opts?: {
    buildingBufferInches?: number;
    scatterBufferInches?: number;
    trenchBankBufferInches?: number;
    allowTightBuildingSatellite?: boolean;
    allowInDz?: boolean;
    allowDeploymentZoneTerrain?: boolean;
  }
): boolean {
  if (candidates.length === 0) return false;
  const buildingBuf = opts?.buildingBufferInches ?? 0.78;
  const scatterBuf = opts?.scatterBufferInches ?? 0.32;
  const trenchBankBuf = opts?.trenchBankBufferInches ?? 0.08;
  const allowTightSatellite = opts?.allowTightBuildingSatellite ?? false;
  const allowInDz = opts?.allowInDz ?? false;
  const allowDzTerrain = opts?.allowDeploymentZoneTerrain ?? true;

  const candEnv = buildEnvelopeForGroup(candidates);
  const candIsSolid60mmBlocker = candEnv.isSolid60mmBlocker;
  const candIsSmoke = candEnv.isSmoke;
  const candIsDangerous = candidates.some((c) => c.tags.includes("dangerous"));
  const candIsGiantDugout =
    candEnv.isTrench &&
    (candEnv.bbox.maxX - candEnv.bbox.minX) *
      (candEnv.bbox.maxY - candEnv.bbox.minY) >=
      42.0;
  const candIsTrenchBank = candidates.some(
    (c) =>
      c.partRole === "bank" ||
      c.tags.includes("trench_wall") ||
      c.partRole === "cover"
  );

  for (const cand of candidates) {
    const isEdgeToEdgeLinear =
      cand.tags.includes("trench") ||
      cand.tags.includes("watercourse") ||
      cand.tags.includes("edge_buttressed_sector");
    for (const pt of cand.points) {
      if (cand.tags.includes("edge_buttressed_sector")) {
        if (
          pt.x < -1e-3 ||
          pt.x > board.width + 1e-3 ||
          pt.y < -1e-3 ||
          pt.y > board.height + 1e-3
        ) {
          return false;
        }
      } else if (isEdgeToEdgeLinear) {
        if (
          pt.x < -1e-3 ||
          pt.x > board.width + 1e-3 ||
          pt.y < 1.55 - 1e-3 ||
          pt.y > board.height - 1.55 + 1e-3
        ) {
          return false;
        }
      } else {
        if (
          pt.x < 1.55 - 1e-3 ||
          pt.x > board.width - 1.55 + 1e-3 ||
          pt.y < 1.55 - 1e-3 ||
          pt.y > board.height - 1.55 + 1e-3
        ) {
          return false;
        }
      }
      // When allowDeploymentZoneTerrain is explicitly false (Scenarios IV / X), keep ALL non-trench terrain strictly outside DZs!
      if (!allowDzTerrain && !candEnv.isTrench) {
        if (
          pt.y < dzDepth + 0.25 - 1e-3 ||
          pt.y > board.height - dzDepth - 0.25 + 1e-3
        ) {
          return false;
        }
      }
      // Keep Dangerous hazards & giant 8"x7" dugouts strictly outside North/South DZs (>= 1.0" NML buffer)
      if (candIsDangerous || candIsGiantDugout) {
        if (
          pt.y < dzDepth + 1.0 - 1e-3 ||
          pt.y > board.height - dzDepth - 1.0 + 1e-3
        ) {
          return false;
        }
      }
      // Keep NML Ruined Buildings outside North/South DZs unless explicitly placed via DZ populator (`allowInDz`)
      if (candEnv.isBuildingOrObjective && !allowInDz) {
        if (
          pt.y < dzDepth + 0.35 - 1e-3 ||
          pt.y > board.height - dzDepth - 0.35 + 1e-3
        ) {
          return false;
        }
      }
      // Keep Thick Smoke Banks strictly inside No Man's Land (y in [dzDepth + 2", H - dzDepth - 2"])
      if (candIsSmoke) {
        if (
          pt.y < dzDepth + 2.0 - 1e-3 ||
          pt.y > board.height - dzDepth - 2.0 + 1e-3 ||
          pt.x < 1.55 - 1e-3 ||
          pt.x > board.width - 1.55 + 1e-3
        ) {
          return false;
        }
      }
    }
  }

  // Never line up >= 3 smoke pods in a horizontal row across y = H*0.5 (or any single Y band)
  if (candIsSmoke) {
    const candCy = (candEnv.bbox.minY + candEnv.bbox.maxY) * 0.5;
    const candPts = candidates[0].points;
    const candAvgY =
      candPts.reduce((acc, p) => acc + p.y, 0) / Math.max(1, candPts.length);
    const halfH = board.height * 0.5;
    const nearEquator =
      Math.abs(candCy - halfH) < 2.25 || Math.abs(candAvgY - halfH) < 2.25;
    let sameBandSmokeCount = 0;
    let equatorSmokeCount = 0;
    for (const ex of envelopes) {
      if (ex.groupId === candEnv.groupId || !ex.isSmoke) continue;
      const exCy = (ex.bbox.minY + ex.bbox.maxY) * 0.5;
      const exPts = ex.parts[0].points;
      const exAvgY =
        exPts.reduce((acc, p) => acc + p.y, 0) / Math.max(1, exPts.length);
      if (
        Math.abs(exCy - candCy) < 2.15 ||
        Math.abs(exAvgY - candAvgY) < 2.15
      ) {
        sameBandSmokeCount += 1;
        if (sameBandSmokeCount >= 2) {
          return false;
        }
      }
      if (
        nearEquator &&
        (Math.abs(exCy - halfH) < 2.25 || Math.abs(exAvgY - halfH) < 2.25)
      ) {
        equatorSmokeCount += 1;
        if (equatorSmokeCount >= 2) {
          return false;
        }
      }
    }
  }

  // >= 1.8" Objective Ground Entrance Hazard Buffer: dangerous terrain must stay >= 1.85" clear of Objective doors, breaches, and ground ladders
  if (candIsDangerous) {
    for (const ex of envelopes) {
      if (ex.objectiveGroundEntranceIndices.length === 0) continue;
      if (!bboxesOverlap(candEnv.bbox, ex.bbox, 1.9)) continue;
      for (const eIdx of ex.objectiveGroundEntranceIndices) {
        const entPart = ex.parts[eIdx];
        const entBB = ex.partBBoxes[eIdx];
        if (!bboxesOverlap(candEnv.bbox, entBB, 1.9)) continue;
        for (let ci = 0; ci < candidates.length; ci++) {
          if (!candidates[ci].tags.includes("dangerous")) continue;
          if (
            isPolygonGapBelow(
              candidates[ci].points,
              entPart.points,
              1.85,
              candEnv.partBBoxes[ci],
              entBB
            )
          ) {
            return false;
          }
        }
      }
    }
  }

  const candMinFloorZ = Math.min(...candidates.map((c) => c.floorZ));
  const candMaxFloorZ = Math.max(...candidates.map((c) => c.floorZ));

  for (const ex of envelopes) {
    if (ex.groupId === candEnv.groupId) continue;
    const isIchorPair =
      candidates.some((c) => c.tags.includes("ichor_pit")) ||
      ex.parts.some((p) => p.tags.includes("ichor_pit"));
    const exIsSolid60mmBlocker = ex.isSolid60mmBlocker;
    // Bimodal Gap Rule: keep separate solid/elevated compounds >= 2.60" apart (60mm monster lanes)
    // and standalone solid blockers >= 1.60" apart (zero dead 0.25"-1.2" micro-cracks!).
    const effectiveBuildingBuf =
      !allowTightSatellite && candIsSolid60mmBlocker && exIsSolid60mmBlocker
        ? Math.max(buildingBuf, 2.6)
        : buildingBuf;

    let effectiveTrenchBankBuf = trenchBankBuf;
    if (candEnv.isTrench || ex.isTrench) {
      let exMinZ = Number.POSITIVE_INFINITY;
      let exMaxZ = Number.NEGATIVE_INFINITY;
      for (const ep of ex.parts) {
        if (ep.floorZ < exMinZ) exMinZ = ep.floorZ;
        if (ep.floorZ > exMaxZ) exMaxZ = ep.floorZ;
      }
      const stepZ = Math.max(
        Math.abs(candMaxFloorZ - exMinZ),
        Math.abs(exMaxZ - candMinFloorZ)
      );
      if (stepZ > 3.0 + 1e-3) {
        effectiveTrenchBankBuf = Math.max(scatterBuf, 0.42);
      }
    }

    const baseReqBuf =
      candEnv.isBuildingOrObjective || ex.isBuildingOrObjective
        ? effectiveBuildingBuf
        : (candEnv.isTrench && candIsTrenchBank) ||
          (candIsTrenchBank && ex.isTrench) ||
          (candEnv.isTrench && ex.isTrench)
        ? effectiveTrenchBankBuf
        : !allowTightSatellite && candIsSolid60mmBlocker && exIsSolid60mmBlocker
        ? Math.max(scatterBuf, 1.6)
        : scatterBuf;
    // Rulebook p. 91: Terrain pieces cannot be set up within 1.0" of an Ichor Pit.
    const reqBuf = isIchorPair ? Math.max(baseReqBuf, 1.05) : baseReqBuf;

    if (!bboxesOverlap(candEnv.bbox, ex.bbox, reqBuf + 0.02)) continue;
    if (bboxGap(candEnv.bbox, ex.bbox) >= reqBuf) continue;

    // Convex hull theorem: if outer convex hulls have gap >= reqBuf, all inner sub-parts are guaranteed non-overlapping and >= reqBuf apart!
    if (!isPolygonGapBelow(candEnv.hull, ex.hull, reqBuf, candEnv.bbox, ex.bbox)) {
      continue;
    }

    // Unified outer hull buffer around buildings & Objective Ruins is mandatory unless placing verified tight tactical satellites into L-wing pockets
    if (
      !allowTightSatellite &&
      (candEnv.isBuildingOrObjective || ex.isBuildingOrObjective)
    ) {
      return false;
    }

    let subPartsClean = true;
    for (let ci = 0; ci < candidates.length; ci++) {
      const cPart = candidates[ci];
      const cBB = candEnv.partBBoxes[ci];
      for (let ei = 0; ei < ex.parts.length; ei++) {
        if (
          isPolygonGapBelow(
            cPart.points,
            ex.parts[ei].points,
            reqBuf,
            cBB,
            ex.partBBoxes[ei]
          )
        ) {
          subPartsClean = false;
          break;
        }
      }
      if (!subPartsClean) break;
    }
    if (!subPartsClean) return false;
  }

  return true;
}

export function randomRot15(rng: () => number): number {
  return Math.floor(rng() * 24) * 15;
}

export function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function tryPlaceSymmetryAwarePrefab(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  spec: {
    southPrefabId: string;
    northPrefabId?: string;
    center: Point2D;
    rotDeg: number;
    labelPrefix?: string;
    buildingBufferInches?: number;
    scatterBufferInches?: number;
    allowInDz?: boolean;
    allowDeploymentZoneTerrain?: boolean;
    extraTags?: readonly string[];
  }
): boolean {
  const W = board.width;
  const H = board.height;
  const startSeq = ctx.seq;

  const isDeadCenter =
    Math.abs(spec.center.x - W * 0.5) < 0.15 &&
    Math.abs(spec.center.y - H * 0.5) < 0.15;

  const isDirectionalSouth = isDirectionalPrefabId(spec.southPrefabId);
  if (isDeadCenter && isDirectionalSouth) {
    return false;
  }

  let effectiveSouthY = spec.center.y;
  if (isDirectionalSouth && Math.abs(effectiveSouthY - H * 0.5) < 0.95) {
    effectiveSouthY =
      effectiveSouthY <= H * 0.5 ? H * 0.5 - 1.05 : H * 0.5 + 1.05;
  }
  const southCenter = {
    x: roundCoord(spec.center.x),
    y: roundCoord(effectiveSouthY),
  };
  const southRotDeg = clampDirectionalPrefabWorldYaw(
    spec.southPrefabId,
    southCenter,
    spec.rotDeg,
    board
  );

  const southPieces = buildPrefabPieces(ctx, spec.southPrefabId, {
    center: southCenter,
    rotDeg: southRotDeg,
    label: spec.labelPrefix ? `${spec.labelPrefix} A` : undefined,
    extraTags: spec.extraTags,
    rng: symmetry === "rotational_180" && isDeadCenter ? undefined : rng,
  });

  if (
    !areCandidatePiecesValidAgainstEnvelopes(
      ctx.envelopes,
      southPieces,
      board,
      dzDepth,
      {
        buildingBufferInches: spec.buildingBufferInches,
        scatterBufferInches: spec.scatterBufferInches,
        allowInDz: spec.allowInDz,
        allowDeploymentZoneTerrain: spec.allowDeploymentZoneTerrain,
      }
    )
  ) {
    ctx.seq = startSeq;
    return false;
  }

  if (symmetry === "asymmetric" || isDeadCenter) {
    registerPlacedGroup(ctx, southPieces);
    return true;
  }

  let northPieces: TerrainPiece[];
  if (symmetry === "rotational_180") {
    northPieces = mirror180Pieces(ctx, southPieces, board, "B");
  } else {
    const northId = spec.northPrefabId ?? spec.southPrefabId;
    const jx = (rng() - 0.5) * 1.1;
    const jy = (rng() - 0.5) * 0.9;
    const clampedNx = Math.max(
      3.15,
      Math.min(W - 3.15, W - southCenter.x + jx)
    );
    let clampedNy = Math.max(
      2.6,
      Math.min(H - 2.6, H - southCenter.y + jy)
    );
    if (isDirectionalPrefabId(northId) && Math.abs(clampedNy - H * 0.5) < 0.95) {
      clampedNy = southCenter.y <= H * 0.5 ? H * 0.5 + 1.05 : H * 0.5 - 1.05;
    }
    const northCenter = {
      x: roundCoord(clampedNx),
      y: roundCoord(clampedNy),
    };
    const northRotDeg = clampDirectionalPrefabWorldYaw(
      northId,
      northCenter,
      normalizeDegrees(southRotDeg + 180),
      board
    );
    northPieces = buildPrefabPieces(ctx, northId, {
      center: northCenter,
      rotDeg: northRotDeg,
      label: spec.labelPrefix ? `${spec.labelPrefix} B` : undefined,
      extraTags: spec.extraTags,
      rng,
    });
  }

  const tempEnvelopes = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
  if (
    !areCandidatePiecesValidAgainstEnvelopes(
      tempEnvelopes,
      northPieces,
      board,
      dzDepth,
      {
        buildingBufferInches: spec.buildingBufferInches,
        scatterBufferInches: spec.scatterBufferInches,
        allowInDz: spec.allowInDz,
        allowDeploymentZoneTerrain: spec.allowDeploymentZoneTerrain,
      }
    )
  ) {
    ctx.seq = startSeq;
    return false;
  }

  registerPlacedGroup(ctx, southPieces);
  registerPlacedGroup(ctx, northPieces);
  return true;
}

/**
 * Generates Poisson-disc free-space candidate coordinates within a target bounding band
 * and attempts organic `15°`-rotated prefab placements respecting `+0.75"` building exclusion buffers.
 */
export function scatterViaPoissonFreeSpace(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  request: {
    prefabPool: readonly string[];
    targetPairsOrCount: number;
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    minPoissonDist: number;
    rotChoicesDeg?: readonly number[];
    allowDeploymentZoneTerrain?: boolean;
  }
): number {
  const acceptedCenters: Point2D[] = [];
  let placedGroups = 0;
  const maxDarts = Math.max(18, request.targetPairsOrCount * 14);

  for (let dart = 0; dart < maxDarts && placedGroups < request.targetPairsOrCount; dart++) {
    const cx = roundCoord(
      request.xMin + rng() * Math.max(0.1, request.xMax - request.xMin)
    );
    const cy = roundCoord(
      request.yMin + rng() * Math.max(0.1, request.yMax - request.yMin)
    );
    const cand = { x: cx, y: cy };
    if (
      acceptedCenters.some((p) => distance2D(p, cand) < request.minPoissonDist)
    ) {
      continue;
    }

    const southPrefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const northPrefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const rotDeg = request.rotChoicesDeg
      ? request.rotChoicesDeg[
          Math.floor(rng() * request.rotChoicesDeg.length)
        ]
      : randomRot15(rng);

    const ok = tryPlaceSymmetryAwarePrefab(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      {
        southPrefabId,
        northPrefabId,
        center: cand,
        rotDeg,
        allowDeploymentZoneTerrain: request.allowDeploymentZoneTerrain,
      }
    );
    if (ok) {
      acceptedCenters.push(cand);
      placedGroups += 1;
    }
  }

  return placedGroups;
}

/* ============================================================================
 * Oriented Quad Builder & Clean Trench Routing Around Objective Ruins
 * ========================================================================== */

export function buildOrientedQuad(
  p1: Point2D,
  p2: Point2D,
  halfWidth: number,
  trimEnds = 0.05
): Point2D[] | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= trimEnds * 2 + 0.6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const a = { x: p1.x + ux * trimEnds, y: p1.y + uy * trimEnds };
  const b = { x: p2.x - ux * trimEnds, y: p2.y - uy * trimEnds };
  return [
    { x: roundCoord(a.x - nx * halfWidth), y: roundCoord(a.y - ny * halfWidth) },
    { x: roundCoord(b.x - nx * halfWidth), y: roundCoord(b.y - ny * halfWidth) },
    { x: roundCoord(b.x + nx * halfWidth), y: roundCoord(b.y + ny * halfWidth) },
    { x: roundCoord(a.x + nx * halfWidth), y: roundCoord(a.y + ny * halfWidth) },
  ];
}
