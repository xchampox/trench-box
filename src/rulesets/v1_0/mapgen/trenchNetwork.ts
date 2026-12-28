import {
  computeTerrainPiecesCentroid,
  distance2D,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../../engine/geometry";
import type {
  BattlefieldArchetypeId,
  BoardConfig,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
} from "../../../engine/types";
import {
  type BBox2D,
  bboxGap,
  bboxesOverlap,
  computePointsBBox,
  computePolygonMinOrientedWidth,
  getEnemyDzDirectionForY,
  isDeepCentralNmlY,
  isPolygonGapBelow,
  isSimpleNonSelfIntersectingPolygon,
  mirror180Pieces,
  type PlacedFootprintEnvelope,
  type PrefabSpawnContext,
  polygonSignedArea,
  polygonsInteriorOverlap,
  registerPlacedGroup,
  shuffleInPlace,
} from "./organicVariation";

/* ============================================================================
 * Continuous Mitered WWI Trench Network Builder
 *  - Flush shared-vertex convex quads ([leftJoin, rightJoin], 0.00" gap, 0.00" overlap)
 *  - Inscribed-circle convex chamfered Firebay Hubs (3.0"-3.4" across) at T/Y-junctions
 *  - Sunken floorZ: -2.0", blockingZ: 0.0" (<= 3.0" Open trench walls, v1.1 pp. 19, 31-32)
 *  - Intermittent 0.40" enemy-facing sandbag parapets (0.75" Z, 0.03" offset, >= 3.4" open bays)
 * ========================================================================== */

export type TrenchTopologyKind =
  | "zigzag_bayonet"
  | "shattered_cross"
  | "asymmetric_sap_bastions"
  | "broken_crescent_moat"
  | "serpentine_switchbacks";

export const TRENCH_TOPOLOGY_KINDS: readonly TrenchTopologyKind[] = [
  "zigzag_bayonet",
  "shattered_cross",
  "asymmetric_sap_bastions",
  "broken_crescent_moat",
  "serpentine_switchbacks",
];

export interface TrenchSeamPort {
  id: string;
  /** Facing OUTWARD along `outDir`: `left` is `+tangent` (CCW), `right` is `-tangent` (CW). */
  left: Point2D;
  right: Point2D;
  mid: Point2D;
  outDir: Point2D;
  halfWidth: number;
}

export interface FirebayHubSpec {
  id: string;
  angleRad: number;
  halfWidth: number;
}

export interface BuiltFirebayHub {
  points: Point2D[];
  bbox: BBox2D;
  ports: Map<string, TrenchSeamPort>;
}

export type TrenchSpineEndSpec =
  | { kind: "table_edge_west" }
  | { kind: "table_edge_east"; boardWidth: number }
  | { kind: "port"; left: Point2D; right: Point2D }
  | { kind: "chamfer_tip" };

export interface ExtrudedTrenchSegment {
  points: Point2D[];
  bbox: BBox2D;
  spineStart: Point2D;
  spineEnd: Point2D;
  leftEdge: [Point2D, Point2D];
  leftNormal: Point2D;
  rightEdge: [Point2D, Point2D];
  rightNormal: Point2D;
}

const roundPt = (x: number, y: number): Point2D => ({
  x: roundCoord(x),
  y: roundCoord(y),
});
const normAnglePos = (rad: number): number =>
  ((rad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

export function isStrictlyConvexPolygon(
  pts: readonly Point2D[],
  minEdgeLen = 0.19
): boolean {
  const n = pts.length;
  if (
    n < 4 ||
    !isSimpleNonSelfIntersectingPolygon(pts, minEdgeLen) ||
    polygonSignedArea(pts) <= 0.25
  ) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const c = pts[(i + 2) % n];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 1e-4) {
      return false;
    }
  }
  return true;
}

/**
 * Builds an inscribed-circle convex chamfered Firebay Hub polygon (`3.0"–3.4"` across)
 * whose port edges match incoming/outgoing trench quads vertex-for-vertex (`0` gaps, `0` overlaps).
 */
export function buildFirebayHubPolygon(
  center: Point2D,
  radiusInches: number,
  portSpecs: readonly FirebayHubSpec[]
): BuiltFirebayHub | null {
  if (portSpecs.length < 2) return null;
  const sorted = [...portSpecs]
    .map((ps) => {
      const ratio = ps.halfWidth / radiusInches;
      if (ratio >= 0.87 || ratio <= 0.2) return null;
      return { ...ps, alpha: normAnglePos(ps.angleRad), delta: Math.asin(ratio) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.alpha - b.alpha);
  if (sorted.length !== portSpecs.length) return null;

  const twoPi = Math.PI * 2;
  const vertices: Point2D[] = [];
  const ports = new Map<string, TrenchSeamPort>();

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const next = sorted[(i + 1) % sorted.length];
    const aMinus = cur.alpha - cur.delta;
    const aPlus = cur.alpha + cur.delta;
    const pRight = roundPt(
      center.x + radiusInches * Math.cos(aMinus),
      center.y + radiusInches * Math.sin(aMinus)
    );
    const pLeft = roundPt(
      center.x + radiusInches * Math.cos(aPlus),
      center.y + radiusInches * Math.sin(aPlus)
    );
    vertices.push(pRight, pLeft);
    ports.set(cur.id, {
      id: cur.id,
      left: pLeft,
      right: pRight,
      mid: { x: (pLeft.x + pRight.x) * 0.5, y: (pLeft.y + pRight.y) * 0.5 },
      outDir: { x: Math.cos(cur.alpha), y: Math.sin(cur.alpha) },
      halfWidth: cur.halfWidth,
    });

    const nextMinus =
      i === sorted.length - 1
        ? next.alpha - next.delta + twoPi
        : next.alpha - next.delta;
    const angularGap = nextMinus - aPlus;
    if (angularGap < 0.12) return null;
    const extraVerts =
      angularGap > 2.05
        ? 3
        : angularGap > 1.05
        ? 2
        : angularGap > 0.62
        ? 1
        : 0;
    for (let k = 1; k <= extraVerts; k++) {
      const ang = aPlus + (angularGap * k) / (extraVerts + 1);
      vertices.push(
        roundPt(
          center.x + radiusInches * Math.cos(ang),
          center.y + radiusInches * Math.sin(ang)
        )
      );
    }
  }

  if (!isStrictlyConvexPolygon(vertices, 0.19)) return null;
  return { points: vertices, bbox: computePointsBBox(vertices), ports };
}

/**
 * Extrudes a polyline spine (`spine.length >= 2`) into strictly convex trench polygons sharing
 * exact mitered seam vertices `[leftJoin, rightJoin]` (`0.00"` gap, `0.00"` overlap).
 */
export function extrudeMiteredTrenchSpine(
  spine: readonly Point2D[],
  halfWidth: number,
  startEnd: TrenchSpineEndSpec,
  finishEnd: TrenchSpineEndSpec,
  maxSegmentRunInches = 13.8
): ExtrudedTrenchSegment[] | null {
  const m = spine.length - 1;
  if (m < 1) return null;

  const tangents: Point2D[] = [];
  const leftNormals: Point2D[] = [];
  for (let k = 0; k < m; k++) {
    const dx = spine[k + 1].x - spine[k].x;
    const dy = spine[k + 1].y - spine[k].y;
    const len = Math.hypot(dx, dy);
    if (len < 1.05 || len > maxSegmentRunInches) return null;
    tangents.push({ x: dx / len, y: dy / len });
    leftNormals.push({ x: -dy / len, y: dx / len });
  }
  for (let k = 1; k < m; k++) {
    if (
      tangents[k - 1].x * tangents[k].x + tangents[k - 1].y * tangents[k].y <
      0.52
    ) {
      return null;
    }
  }

  const leftJoins: Point2D[] = new Array(m + 1);
  const rightJoins: Point2D[] = new Array(m + 1);

  if (startEnd.kind === "port") {
    leftJoins[0] = { x: startEnd.left.x, y: startEnd.left.y };
    rightJoins[0] = { x: startEnd.right.x, y: startEnd.right.y };
  } else if (startEnd.kind === "table_edge_west") {
    if (tangents[0].x < 0.45) return null;
    leftJoins[0] = {
      x: 0,
      y: roundCoord(spine[0].y + halfWidth / tangents[0].x),
    };
    rightJoins[0] = {
      x: 0,
      y: roundCoord(spine[0].y - halfWidth / tangents[0].x),
    };
  } else if (startEnd.kind === "table_edge_east") {
    if (tangents[0].x > -0.45) return null;
    const W = startEnd.boardWidth;
    leftJoins[0] = {
      x: W,
      y: roundCoord(spine[0].y + halfWidth / tangents[0].x),
    };
    rightJoins[0] = {
      x: W,
      y: roundCoord(spine[0].y - halfWidth / tangents[0].x),
    };
  } else {
    leftJoins[0] = roundPt(
      spine[0].x + leftNormals[0].x * halfWidth,
      spine[0].y + leftNormals[0].y * halfWidth
    );
    rightJoins[0] = roundPt(
      spine[0].x - leftNormals[0].x * halfWidth,
      spine[0].y - leftNormals[0].y * halfWidth
    );
  }

  for (let k = 1; k < m; k++) {
    const bxRaw = leftNormals[k - 1].x + leftNormals[k].x;
    const byRaw = leftNormals[k - 1].y + leftNormals[k].y;
    const bLen = Math.hypot(bxRaw, byRaw);
    if (bLen < 1e-4) return null;
    const bx = bxRaw / bLen;
    const by = byRaw / bLen;
    const cosHalf = bx * leftNormals[k].x + by * leftNormals[k].y;
    if (cosHalf < 0.72) return null;
    const miter = halfWidth / cosHalf;
    leftJoins[k] = roundPt(spine[k].x + bx * miter, spine[k].y + by * miter);
    rightJoins[k] = roundPt(spine[k].x - bx * miter, spine[k].y - by * miter);
  }

  if (finishEnd.kind === "port") {
    leftJoins[m] = { x: finishEnd.left.x, y: finishEnd.left.y };
    rightJoins[m] = { x: finishEnd.right.x, y: finishEnd.right.y };
  } else if (finishEnd.kind === "table_edge_east") {
    if (tangents[m - 1].x < 0.45) return null;
    const W = finishEnd.boardWidth;
    leftJoins[m] = {
      x: W,
      y: roundCoord(spine[m].y + halfWidth / tangents[m - 1].x),
    };
    rightJoins[m] = {
      x: W,
      y: roundCoord(spine[m].y - halfWidth / tangents[m - 1].x),
    };
  } else if (finishEnd.kind === "table_edge_west") {
    if (tangents[m - 1].x > -0.45) return null;
    leftJoins[m] = {
      x: 0,
      y: roundCoord(spine[m].y + halfWidth / tangents[m - 1].x),
    };
    rightJoins[m] = {
      x: 0,
      y: roundCoord(spine[m].y - halfWidth / tangents[m - 1].x),
    };
  } else {
    leftJoins[m] = roundPt(
      spine[m].x + leftNormals[m - 1].x * halfWidth,
      spine[m].y + leftNormals[m - 1].y * halfWidth
    );
    rightJoins[m] = roundPt(
      spine[m].x - leftNormals[m - 1].x * halfWidth,
      spine[m].y - leftNormals[m - 1].y * halfWidth
    );
  }

  const out: ExtrudedTrenchSegment[] = [];
  for (let k = 0; k < m; k++) {
    const u = tangents[k];
    const nL = leftNormals[k];
    const isStartChamfer = k === 0 && startEnd.kind === "chamfer_tip";
    const isEndChamfer = k === m - 1 && finishEnd.kind === "chamfer_tip";
    const chamferInset = 0.48;
    const tipHalfW = halfWidth * 0.56;

    let pts: Point2D[];
    let leftEdge: [Point2D, Point2D] = [leftJoins[k], leftJoins[k + 1]];
    let rightEdge: [Point2D, Point2D] = [rightJoins[k], rightJoins[k + 1]];

    if (isStartChamfer && !isEndChamfer) {
      const rShoulder = roundPt(
        spine[0].x + u.x * chamferInset - nL.x * halfWidth,
        spine[0].y + u.y * chamferInset - nL.y * halfWidth
      );
      const lShoulder = roundPt(
        spine[0].x + u.x * chamferInset + nL.x * halfWidth,
        spine[0].y + u.y * chamferInset + nL.y * halfWidth
      );
      const rTip = roundPt(
        spine[0].x - nL.x * tipHalfW,
        spine[0].y - nL.y * tipHalfW
      );
      const lTip = roundPt(
        spine[0].x + nL.x * tipHalfW,
        spine[0].y + nL.y * tipHalfW
      );
      pts = [rTip, rShoulder, rightJoins[1], leftJoins[1], lShoulder, lTip];
      leftEdge = [lShoulder, leftJoins[1]];
      rightEdge = [rShoulder, rightJoins[1]];
    } else if (isEndChamfer && !isStartChamfer) {
      const rShoulder = roundPt(
        spine[m].x - u.x * chamferInset - nL.x * halfWidth,
        spine[m].y - u.y * chamferInset - nL.y * halfWidth
      );
      const lShoulder = roundPt(
        spine[m].x - u.x * chamferInset + nL.x * halfWidth,
        spine[m].y - u.y * chamferInset + nL.y * halfWidth
      );
      const rTip = roundPt(
        spine[m].x - nL.x * tipHalfW,
        spine[m].y - nL.y * tipHalfW
      );
      const lTip = roundPt(
        spine[m].x + nL.x * tipHalfW,
        spine[m].y + nL.y * tipHalfW
      );
      pts = [rightJoins[k], rShoulder, rTip, lTip, lShoulder, leftJoins[k]];
      leftEdge = [leftJoins[k], lShoulder];
      rightEdge = [rightJoins[k], rShoulder];
    } else {
      pts = [rightJoins[k], rightJoins[k + 1], leftJoins[k + 1], leftJoins[k]];
    }

    if (!isStrictlyConvexPolygon(pts, 0.19)) return null;
    out.push({
      points: pts,
      bbox: computePointsBBox(pts),
      spineStart: spine[k],
      spineEnd: spine[k + 1],
      leftEdge,
      leftNormal: { x: nL.x, y: nL.y },
      rightEdge,
      rightNormal: { x: -nL.x, y: -nL.y },
    });
  }

  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (
        bboxesOverlap(out[i].bbox, out[j].bbox, -1e-4) &&
        polygonsInteriorOverlap(
          out[i].points,
          out[j].points,
          out[i].bbox,
          out[j].bbox
        )
      ) {
        return null;
      }
    }
  }
  return out;
}

/**
 * Verifies that no unbroken collinear run along an extruded spine exceeds `maxRunInches`
 * (segments bending by `< minDoglegDeg` accumulate into one continuous sightline run).
 */
export function computeMaxUnbrokenStraightRunInches(
  segments: readonly ExtrudedTrenchSegment[] | readonly Point2D[],
  minDoglegDeg = 12
): number {
  if (segments.length === 0) return 0;
  const cosSplit = Math.cos((minDoglegDeg * Math.PI) / 180);
  if ("x" in segments[0]) {
    const pts = segments as readonly Point2D[];
    if (pts.length < 2) return 0;
    let maxRun = 0;
    let curRun = 0;
    let prevDir: Point2D | null = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const dir = { x: dx / len, y: dy / len };
      if (prevDir && prevDir.x * dir.x + prevDir.y * dir.y > cosSplit) {
        curRun += len;
      } else {
        curRun = len;
      }
      if (curRun > maxRun) maxRun = curRun;
      prevDir = dir;
    }
    return maxRun;
  }

  const extrudedSegs = segments as readonly ExtrudedTrenchSegment[];
  let maxRun = 0;
  let curRun = 0;
  let prevDir: Point2D | null = null;
  let prevEndPt: Point2D | null = null;

  for (const seg of extrudedSegs) {
    const dx = seg.spineEnd.x - seg.spineStart.x;
    const dy = seg.spineEnd.y - seg.spineStart.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const dir = { x: dx / len, y: dy / len };
    if (
      prevDir &&
      prevEndPt &&
      distance2D(seg.spineStart, prevEndPt) <= 0.05 &&
      prevDir.x * dir.x + prevDir.y * dir.y > cosSplit
    ) {
      curRun += len;
    } else {
      curRun = len;
    }
    if (curRun > maxRun) maxRun = curRun;
    prevDir = dir;
    prevEndPt = seg.spineEnd;
  }
  return maxRun;
}

function buildCrenellatedSpineBetween(
  pStart: Point2D,
  pEnd: Point2D,
  opts: {
    segCount: number;
    amplitudeInches: number;
    zigSign: 1 | -1;
    tSkew: number;
    yMin: number;
    yMax: number;
    xMin: number;
    xMax: number;
    targetMidY?: number;
    splitRatios?: readonly number[];
  }
): Point2D[] | null {
  const {
    segCount,
    amplitudeInches,
    zigSign,
    tSkew,
    yMin,
    yMax,
    xMin,
    xMax,
    targetMidY,
    splitRatios,
  } = opts;
  if (segCount < 2) return [pStart, pEnd];
  const dx = pEnd.x - pStart.x;
  const dy = pEnd.y - pStart.y;
  const chord = Math.hypot(dx, dy);
  if (chord < segCount * 1.42) return null;
  const nx = -dy / chord;
  const ny = dx / chord;

  const minStepT = Math.min(
    1 / segCount - 0.004,
    Math.max(0.145, 2.72 / chord)
  );
  const tStops: number[] = [];
  if (splitRatios && splitRatios.length === segCount - 1) {
    let prevT = 0;
    for (let k = 1; k < segCount; k++) {
      const remSegs = segCount - k;
      const hi = Math.max(prevT + minStepT, 1 - remSegs * minStepT);
      const lo = prevT + minStepT;
      const clamped = Math.max(lo, Math.min(hi, splitRatios[k - 1]));
      tStops.push(clamped);
      prevT = clamped;
    }
  } else {
    const maxCohShift =
      segCount >= 5 ? 0.045 : segCount === 4 ? 0.075 : chord < 10.0 ? 0.065 : 0.11;
    const cohShift = Math.max(
      -maxCohShift,
      Math.min(maxCohShift, tSkew * 0.42)
    );
    let prevT = 0;
    for (let k = 1; k < segCount; k++) {
      const remSegs = segCount - k;
      const altSkew = (k % 2 === 1 ? 1 : -0.65) * cohShift;
      const rawT =
        segCount === 2 ? 0.5 + tSkew * 0.78 : k / segCount + altSkew;
      const lo = prevT + minStepT;
      const hi = Math.max(lo, 1 - remSegs * minStepT);
      const clamped = Math.max(lo, Math.min(hi, rawT));
      tStops.push(clamped);
      prevT = clamped;
    }
  }

  let minSegSpanT = 1;
  for (let k = 0; k < segCount; k++) {
    const t0 = k === 0 ? 0 : tStops[k - 1];
    const t1 = k === segCount - 1 ? 1 : tStops[k];
    if (t1 - t0 < minSegSpanT) minSegSpanT = t1 - t0;
  }
  const safeAmpCap = Math.max(0.44, minSegSpanT * chord * 0.245);
  const clampedAmp = Math.min(amplitudeInches, safeAmpCap);

  const pts: Point2D[] = [pStart];
  for (let k = 1; k < segCount; k++) {
    const t = tStops[k - 1];
    const sign = (k % 2 === 1 ? 1 : -1) * zigSign;
    const envWeight =
      segCount === 2 ? 1.0 : 0.85 + 0.15 * Math.sin((k / segCount) * Math.PI);
    const off = sign * clampedAmp * envWeight;
    const rawX = pStart.x + dx * t + nx * off;
    const rawY =
      targetMidY !== undefined && segCount === 2
        ? targetMidY
        : pStart.y + dy * t + ny * off;
    pts.push(
      roundPt(
        Math.max(xMin, Math.min(xMax, rawX)),
        Math.max(yMin, Math.min(yMax, rawY))
      )
    );
  }
  pts.push(pEnd);
  return pts;
}

function isPolyValidAgainstBoardAndEnvelopes(
  pts: readonly Point2D[],
  bb: BBox2D,
  board: BoardConfig,
  yBoundMin: number,
  yBoundMax: number,
  allowTableEdgeX: boolean,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  waterMinGap: number,
  otherMinGap: number
): boolean {
  if (bb.minY < yBoundMin - 1e-3 || bb.maxY > yBoundMax + 1e-3) return false;
  if (allowTableEdgeX) {
    if (bb.minX < -1e-3 || bb.maxX > board.width + 1e-3) return false;
  } else if (bb.minX < 1.55 - 1e-3 || bb.maxX > board.width - 1.55 + 1e-3) {
    return false;
  }

  for (let i = 0; i < envelopes.length; i++) {
    const ex = envelopes[i];
    const isIchorPit = ex.parts.some((p) => p.tags.includes("ichor_pit"));
    const isWaterOrFord = ex.parts.some(
      (p) =>
        p.tags.includes("watercourse") ||
        p.tags.includes("watercourse_crossing") ||
        p.tags.includes("ford") ||
        p.tags.includes("footbridge")
    );
    const reqGap = isIchorPit
      ? 1.05
      : ex.isBuildingOrObjective
      ? buildingMinGap
      : isWaterOrFord
      ? waterMinGap
      : otherMinGap;
    if (
      !bboxesOverlap(bb, ex.bbox, reqGap + 0.02) ||
      bboxGap(bb, ex.bbox) >= reqGap
    ) {
      continue;
    }
    if (!isPolygonGapBelow(pts, ex.hull, reqGap, bb, ex.bbox)) continue;
    for (let p = 0; p < ex.parts.length; p++) {
      if (
        isPolygonGapBelow(pts, ex.parts[p].points, reqGap, bb, ex.partBBoxes[p])
      ) {
        return false;
      }
    }
  }
  return true;
}

function makeTrenchPiece(
  ctx: PrefabSpawnContext,
  points: Point2D[],
  label: string,
  networkTag: string,
  extraTags: readonly string[] = []
): TerrainPiece {
  return {
    id: `ter_gen_${++ctx.seq}_trench`,
    label,
    presetId: "trench",
    floorZ: -2.0,
    blockingZ: 0.0,
    tags: ["trench", "cover", networkTag, ...extraTags],
    locked: false,
    points,
    partRole: "trench_lane",
  };
}

/**
 * Slim `0.40"` intermittent sandbagged parapet strips (`floorZ: 0.75", blockingZ: 0.75"`,
 * `cover, blocking, non_standable, trench_parapet`) snapped STRICTLY to the enemy-facing
 * trench lip (`dot >= 0.82` in DZs & outer NML; `dot >= 0.55` in deep central NML — never on
 * rear lips or vertical N-S sap planks), leaving wide `>= 3.4"` un-parapeted climbing bays.
 */
function buildIntermittentParapetPieces(
  ctx: PrefabSpawnContext,
  segments: readonly ExtrudedTrenchSegment[],
  allTrenchPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  board: BoardConfig,
  yBoundMin: number,
  yBoundMax: number,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  waterMinGap: number,
  labelPrefix: string,
  phaseOffset: number
): TerrainPiece[] {
  const parapets: TerrainPiece[] = [];
  const parapetBoxes: Array<{ points: Point2D[]; bbox: BBox2D }> = [];
  let lastParapetedIdx = -2;

  const isFrontlinePass = labelPrefix === "Frontline";
  const minParapetStride = !isFrontlinePass && segments.length >= 7 ? 3 : 2;
  for (let i = 0; i < segments.length; i++) {
    if ((i + phaseOffset) % 2 !== 0) continue;
    if (i - lastParapetedIdx < minParapetStride) continue;

    const seg = segments[i];
    const midY = (seg.spineStart.y + seg.spineEnd.y) * 0.5;
    if (Math.abs(midY - board.height * 0.5) < 0.45) continue;

    const toEnemyDir = getEnemyDzDirectionForY(midY, board.height);
    const reqDot = isDeepCentralNmlY(midY, board.height) ? 0.57 : 0.84;

    const dotLeft =
      seg.leftNormal.x * toEnemyDir.x + seg.leftNormal.y * toEnemyDir.y;
    const dotRight =
      seg.rightNormal.x * toEnemyDir.x + seg.rightNormal.y * toEnemyDir.y;

    // Strictly enemy-facing trench lip ONLY (never fall back to the friendly rear lip!)
    const best =
      dotLeft >= dotRight
        ? { edge: seg.leftEdge, nOut: seg.leftNormal, dot: dotLeft }
        : { edge: seg.rightEdge, nOut: seg.rightNormal, dot: dotRight };
    if (best.dot < reqDot) continue;

    const [eA, eB] = best.edge;
    const { nOut } = best;
    const edgeLen = distance2D(eA, eB);
    const trim = isFrontlinePass ? 0.42 : 0.58;
    if (edgeLen < trim * 2 + 1.05) continue;

    const tx = (eB.x - eA.x) / edgeLen;
    const ty = (eB.y - eA.y) / edgeLen;
    let p0 = { x: eA.x + tx * trim, y: eA.y + ty * trim };
    let p1 = { x: eB.x - tx * trim, y: eB.y - ty * trim };

    const clampX = (pt: Point2D, other: Point2D): Point2D => {
      if (pt.x < 1.65 && other.x > 1.75) {
        const u = (1.65 - pt.x) / (other.x - pt.x);
        return { x: 1.65, y: pt.y + (other.y - pt.y) * u };
      }
      if (pt.x > board.width - 1.65 && other.x < board.width - 1.75) {
        const u = (board.width - 1.65 - pt.x) / (other.x - pt.x);
        return {
          x: board.width - 1.65,
          y: pt.y + (other.y - pt.y) * u,
        };
      }
      return pt;
    };
    p0 = clampX(p0, p1);
    p1 = clampX(p1, p0);
    if (distance2D(p0, p1) < 1.1) continue;

    const rawQuad = [
      roundPt(p0.x + nOut.x * 0.03, p0.y + nOut.y * 0.03),
      roundPt(p1.x + nOut.x * 0.03, p1.y + nOut.y * 0.03),
      roundPt(p1.x + nOut.x * 0.43, p1.y + nOut.y * 0.43),
      roundPt(p0.x + nOut.x * 0.43, p0.y + nOut.y * 0.43),
    ];
    const quad =
      polygonSignedArea(rawQuad) >= 0 ? rawQuad : [...rawQuad].reverse();
    if (!isStrictlyConvexPolygon(quad, 0.2)) continue;
    const qBB = computePointsBBox(quad);

    // Re-verify post-rounding world outward normal satisfies threat-facing dot threshold
    const qMidY = (qBB.minY + qBB.maxY) * 0.5;
    const postEnemyDir = getEnemyDzDirectionForY(qMidY, board.height);
    const postReqDot = isDeepCentralNmlY(qMidY, board.height) ? 0.56 : 0.83;
    if (nOut.x * postEnemyDir.x + nOut.y * postEnemyDir.y < postReqDot) {
      continue;
    }

    if (
      !isPolyValidAgainstBoardAndEnvelopes(
        quad,
        qBB,
        board,
        yBoundMin,
        yBoundMax,
        false,
        envelopes,
        buildingMinGap,
        waterMinGap,
        0.3
      )
    ) {
      continue;
    }
    const hitsTrenchOrParapet =
      allTrenchPolys.some(
        (tp) =>
          bboxesOverlap(qBB, tp.bbox, 0.02) &&
          (polygonsInteriorOverlap(quad, tp.points, qBB, tp.bbox) ||
            isPolygonGapBelow(quad, tp.points, 0.015, qBB, tp.bbox))
      ) ||
      parapetBoxes.some(
        (pb) =>
          bboxesOverlap(qBB, pb.bbox, 0.25) &&
          isPolygonGapBelow(quad, pb.points, 0.25, qBB, pb.bbox)
      );
    if (hitsTrenchOrParapet) continue;

    parapets.push({
      id: `ter_gen_${++ctx.seq}_parapet`,
      label: `${labelPrefix} Sandbag Parapet ${parapets.length + 1}`,
      presetId: "low_wall",
      floorZ: 1.0,
      blockingZ: 1.0,
      tags: ["cover", "blocking", "non_standable", "trench_parapet"],
      locked: false,
      points: quad,
      partRole: "cover",
    });
    parapetBoxes.push({ points: quad, bbox: qBB });
    lastParapetedIdx = i;
  }
  return parapets;
}

/* ============================================================================
 * 1. `trench_lines` — Forward-DZ Edge-to-Edge Frontlines + >=2 NML Branches
 * ========================================================================== */

interface BuiltSideFrontline {
  hubs: Array<{ key: "west" | "east"; hub: BuiltFirebayHub; hasSapPort: boolean }>;
  segments: ExtrudedTrenchSegment[];
  allPolys: Array<{
    points: Point2D[];
    bbox: BBox2D;
    label: string;
    isHub: boolean;
  }>;
}

function tryBuildSingleSideFrontline(
  board: BoardConfig,
  dzBandYMin: number,
  dzBandYMax: number,
  isNorthSide: boolean,
  corrHalfW: number,
  sapHalfW: number,
  hubRadius: number,
  westHasSapPort: boolean,
  eastHasSapPort: boolean,
  westHubPos: Point2D,
  eastHubPos: Point2D,
  yWestEdge: number,
  yEastEdge: number,
  centralApexY: number,
  zigAmp: number,
  zigSign: 1 | -1,
  reachSegCounts: readonly [number, number, number],
  reachTSkews: readonly [number, number, number],
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  rng?: () => number,
  reachZigSigns?: readonly [1 | -1, 1 | -1, 1 | -1]
): BuiltSideFrontline | null {
  const W = board.width;
  const sapAngle = isNorthSide ? -Math.PI * 0.5 : Math.PI * 0.5;
  const wingTilt = isNorthSide ? -0.35 : 0.35; // ~20° anti-enfilade dogleg at every firebay hub!

  const makePortLayout = (includeSap: boolean): FirebayHubSpec[] =>
    includeSap
      ? [
          { id: "east", angleRad: -wingTilt, halfWidth: corrHalfW },
          { id: "sap", angleRad: sapAngle, halfWidth: sapHalfW },
          { id: "west", angleRad: Math.PI + wingTilt, halfWidth: corrHalfW },
        ]
      : [
          { id: "east", angleRad: -wingTilt, halfWidth: corrHalfW },
          { id: "west", angleRad: Math.PI + wingTilt, halfWidth: corrHalfW },
        ];

  const westHub = buildFirebayHubPolygon(
    westHubPos,
    hubRadius,
    makePortLayout(westHasSapPort)
  );
  const eastHub = buildFirebayHubPolygon(
    eastHubPos,
    hubRadius,
    makePortLayout(eastHasSapPort)
  );
  if (!westHub || !eastHub) return null;

  const hubs: BuiltSideFrontline["hubs"] = [
    { key: "west", hub: westHub, hasSapPort: westHasSapPort },
    { key: "east", hub: eastHub, hasSapPort: eastHasSapPort },
  ];

  for (const h of hubs) {
    if (
      !isPolyValidAgainstBoardAndEnvelopes(
        h.hub.points,
        h.hub.bbox,
        board,
        dzBandYMin,
        dzBandYMax,
        false,
        envelopes,
        buildingMinGap,
        0.55,
        0.35
      )
    ) {
      return null;
    }
  }
  if (
    bboxesOverlap(westHub.bbox, eastHub.bbox, 0.5) &&
    isPolygonGapBelow(
      westHub.points,
      eastHub.points,
      0.5,
      westHub.bbox,
      eastHub.bbox
    )
  ) {
    return null;
  }

  const firstW = westHub.ports.get("west")!;
  const westE = westHub.ports.get("east")!;
  const eastW = eastHub.ports.get("west")!;
  const lastE = eastHub.ports.get("east")!;

  const tasks: Array<{
    p0: Point2D;
    p1: Point2D;
    startSpec: TrenchSpineEndSpec;
    endSpec: TrenchSpineEndSpec;
    allowEdgeX: boolean;
    isCentralReach: boolean;
  }> = [
    {
      p0: { x: 0, y: yWestEdge },
      p1: firstW.mid,
      startSpec: { kind: "table_edge_west" },
      endSpec: { kind: "port", left: firstW.right, right: firstW.left },
      allowEdgeX: true,
      isCentralReach: false,
    },
    {
      p0: westE.mid,
      p1: eastW.mid,
      startSpec: { kind: "port", left: westE.left, right: westE.right },
      endSpec: { kind: "port", left: eastW.right, right: eastW.left },
      allowEdgeX: false,
      isCentralReach: true,
    },
    {
      p0: lastE.mid,
      p1: { x: W, y: yEastEdge },
      startSpec: { kind: "port", left: lastE.left, right: lastE.right },
      endSpec: { kind: "table_edge_east", boardWidth: W },
      allowEdgeX: true,
      isCentralReach: false,
    },
  ];

  const isCompactHighDz =
    W < 44 &&
    (isNorthSide ? dzBandYMax < board.height - 2.05 : dzBandYMin > 2.05);
  const ySpineMin = isCompactHighDz
    ? isNorthSide
      ? roundCoord(board.height - 5.18)
      : 3.86
    : dzBandYMin + corrHalfW * 1.11 + 0.02;
  const ySpineMax = isCompactHighDz
    ? isNorthSide
      ? roundCoord(board.height - 3.86)
      : 5.18
    : dzBandYMax - corrHalfW * 1.11 - 0.02;
  const hubPolys: BuiltSideFrontline["allPolys"] = hubs.map((h, idx) => ({
    points: h.hub.points,
    bbox: h.hub.bbox,
    label: `${isNorthSide ? "North" : "South"} Firebay Hub ${idx + 1}`,
    isHub: true,
  }));

  const rand = (): number => (rng ? rng() : 0.5);
  const sampleAsymmetricSplits = (count: number, distInches: number): number[] => {
    if (count <= 1) return [];
    const minStep = Math.min(
      1 / count - 0.004,
      Math.max(0.145, 2.74 / Math.max(4.0, distInches))
    );
    const slack = Math.max(0, 1 - count * minStep);
    const weights: number[] = [];
    let wSum = 0;
    for (let i = 0; i < count; i++) {
      const w = 0.12 + rand() * 0.95;
      weights.push(w);
      wSum += w;
    }
    const stops: number[] = [];
    let acc = 0;
    for (let i = 0; i < count - 1; i++) {
      acc += minStep + (slack * weights[i]) / Math.max(1e-6, wSum);
      stops.push(acc);
    }
    return stops;
  };

  const taskOptions: ExtrudedTrenchSegment[][][] = [[], [], []];

  for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
    const task = tasks[tIdx];
    const dist = distance2D(task.p0, task.p1);
    const desiredSegs = Math.max(2, reachSegCounts[tIdx % 3]);
    const maxSegCap = W >= 44 ? 5 : 4;
    const maxByDist = Math.max(2, Math.floor(dist / 2.74));
    const segCount = Math.max(
      2,
      Math.min(maxSegCap, Math.min(desiredSegs, maxByDist))
    );
    const tSkew = reachTSkews[tIdx % 3];
    const reachZig = reachZigSigns ? reachZigSigns[tIdx % 3] : zigSign;
    const basePool = W >= 44 ? [3, 4, 5, 2] : [3, 4, 2];
    const remPool = basePool.filter(
      (c) => c !== segCount && c <= Math.max(2, maxByDist)
    );
    if (rng && remPool.length > 1) {
      shuffleInPlace(remPool, rng);
    }
    const segCandidates = [segCount, ...remPool];

    const primaryScaleMag = roundCoord(0.84 + rand() * 0.56);
    const secondaryScaleMag = roundCoord(0.84 + rand() * 0.56);
    const ampScales = [
      primaryScaleMag,
      -secondaryScaleMag,
      1.16,
      -1.16,
      1.4,
      -1.4,
      0.8,
      -0.8,
    ];

    const tryAcceptExtrudedCandidate = (
      extruded: ExtrudedTrenchSegment[] | null
    ): boolean => {
      if (!extruded) return false;
      if (computeMaxUnbrokenStraightRunInches(extruded, 11) > 13.5) {
        return false;
      }
      if (
        extruded.some(
          (seg) => computePolygonMinOrientedWidth(seg.points) < 2.482
        )
      ) {
        return false;
      }

      for (let s = 0; s < extruded.length; s++) {
        const seg = extruded[s];
        const touchesEdge =
          task.allowEdgeX &&
          ((tIdx === 0 && s === 0) ||
            (tIdx === tasks.length - 1 && s === extruded.length - 1));
        if (
          !isPolyValidAgainstBoardAndEnvelopes(
            seg.points,
            seg.bbox,
            board,
            dzBandYMin,
            dzBandYMax,
            touchesEdge,
            envelopes,
            buildingMinGap,
            0.55,
            0.3
          )
        ) {
          return false;
        }
        if (
          hubPolys.some(
            (prev) =>
              bboxesOverlap(seg.bbox, prev.bbox, -1e-4) &&
              polygonsInteriorOverlap(
                seg.points,
                prev.points,
                seg.bbox,
                prev.bbox
              )
          )
        ) {
          return false;
        }
      }
      taskOptions[tIdx].push(extruded);
      return true;
    };

    if (isCompactHighDz && !task.isCentralReach && dist >= 7.6) {
      const yLo = isNorthSide ? roundCoord(board.height - 4.98) : 3.84;
      const yHi = isNorthSide ? roundCoord(board.height - 3.84) : 4.98;
      const yLoVar = isNorthSide
        ? roundCoord(board.height - (4.86 + rand() * 0.16))
        : roundCoord(3.82 + rand() * 0.14);
      const yHiVar = isNorthSide
        ? roundCoord(board.height - (3.82 + rand() * 0.14))
        : roundCoord(4.86 + rand() * 0.16);
      const dxSpan = task.p1.x - task.p0.x;
      const isWestOuter = tIdx === 0;

      const variedTrapSpines: Point2D[][] = [];
      if (dist >= 10.6 && segCount >= 4) {
        const sp4 = sampleAsymmetricSplits(4, dist);
        const yPat4 =
          reachZig > 0
            ? [yHiVar, yLoVar, yHiVar]
            : [yLoVar, yHiVar, yLoVar];
        variedTrapSpines.push([
          task.p0,
          roundPt(task.p0.x + dxSpan * sp4[0], yPat4[0]),
          roundPt(task.p0.x + dxSpan * sp4[1], yPat4[1]),
          roundPt(task.p0.x + dxSpan * sp4[2], yPat4[2]),
          task.p1,
        ]);
      }
      const sp3 = sampleAsymmetricSplits(3, dist);
      const yPat3 =
        reachZig > 0 ? [yHiVar, yLoVar] : [yLoVar, yHiVar];
      variedTrapSpines.push([
        task.p0,
        roundPt(task.p0.x + dxSpan * sp3[0], yPat3[0]),
        roundPt(task.p0.x + dxSpan * sp3[1], yPat3[1]),
        task.p1,
      ]);

      const fallbackTrapSpines: Point2D[][] =
        dist >= 10.0
          ? isWestOuter
            ? [
                [
                  task.p0,
                  roundPt(task.p0.x + dxSpan * 0.25, yHi),
                  roundPt(task.p0.x + dxSpan * 0.5, yHi),
                  roundPt(task.p0.x + dxSpan * 0.75, yLo),
                  task.p1,
                ],
                [
                  task.p0,
                  roundPt(task.p0.x + dxSpan * 0.25, yLo),
                  roundPt(task.p0.x + dxSpan * 0.5, yHi),
                  roundPt(task.p0.x + dxSpan * 0.75, yHi),
                  task.p1,
                ],
              ]
            : [
                [
                  task.p0,
                  roundPt(task.p0.x + dxSpan * 0.25, yLo),
                  roundPt(task.p0.x + dxSpan * 0.5, yHi),
                  roundPt(task.p0.x + dxSpan * 0.75, yHi),
                  task.p1,
                ],
                [
                  task.p0,
                  roundPt(task.p0.x + dxSpan * 0.25, yHi),
                  roundPt(task.p0.x + dxSpan * 0.5, yHi),
                  roundPt(task.p0.x + dxSpan * 0.75, yLo),
                  task.p1,
                ],
              ]
          : isWestOuter
          ? [
              [
                task.p0,
                roundPt(task.p0.x + dxSpan * 0.34, yHi),
                roundPt(task.p0.x + dxSpan * 0.67, yLo),
                task.p1,
              ],
              [
                task.p0,
                roundPt(task.p0.x + dxSpan * 0.34, yHi),
                roundPt(task.p0.x + dxSpan * 0.67, yHi),
                task.p1,
              ],
            ]
          : [
              [
                task.p0,
                roundPt(task.p0.x + dxSpan * 0.34, yLo),
                roundPt(task.p0.x + dxSpan * 0.67, yHi),
                task.p1,
              ],
              [
                task.p0,
                roundPt(task.p0.x + dxSpan * 0.34, yHi),
                roundPt(task.p0.x + dxSpan * 0.67, yHi),
                task.p1,
              ],
            ];
      for (const sp of [...variedTrapSpines, ...fallbackTrapSpines]) {
        tryAcceptExtrudedCandidate(
          extrudeMiteredTrenchSpine(
            sp,
            corrHalfW,
            task.startSpec,
            task.endSpec,
            13.2
          )
        );
      }
    }

    if (W < 44 && task.isCentralReach) {
      const yArch = isCompactHighDz
        ? isNorthSide
          ? roundCoord(board.height - 4.25)
          : 4.25
        : isNorthSide
        ? roundCoord(ySpineMax - 0.05)
        : roundCoord(ySpineMin + 0.05);
      const yArchLow = isCompactHighDz
        ? isNorthSide
          ? roundCoord(board.height - 4.22)
          : 4.22
        : isNorthSide
        ? roundCoord(ySpineMax - 0.16)
        : roundCoord(ySpineMin + 0.16);
      const ySpanAvail = Math.max(0.16, ySpineMax - ySpineMin - 0.1);
      const yVarA = roundCoord(ySpineMin + 0.05 + rand() * ySpanAvail);
      const yVarB = roundCoord(ySpineMin + 0.05 + rand() * ySpanAvail);
      const midXBase = (task.p0.x + task.p1.x) * 0.5;
      const dxSpan = task.p1.x - task.p0.x;

      const variedCentral: Point2D[][] = [];
      if (segCount >= 4 && dist >= 10.8) {
        const sp4 = sampleAsymmetricSplits(4, dist);
        variedCentral.push([
          task.p0,
          roundPt(task.p0.x + dxSpan * sp4[0], yVarA),
          roundPt(task.p0.x + dxSpan * sp4[1], yVarB),
          roundPt(task.p0.x + dxSpan * sp4[2], yVarA),
          task.p1,
        ]);
      }
      if (segCount === 3 || dist >= 8.4) {
        const sp3 = sampleAsymmetricSplits(3, dist);
        const first3: Point2D[] = [
          task.p0,
          roundPt(task.p0.x + dxSpan * sp3[0], yVarA),
          roundPt(task.p0.x + dxSpan * sp3[1], yVarB),
          task.p1,
        ];
        if (segCount === 3) variedCentral.unshift(first3);
        else variedCentral.push(first3);
      }
      if (dxSpan >= 5.5) {
        const apexJitX = roundCoord(
          Math.max(
            task.p0.x + 2.55,
            Math.min(task.p1.x - 2.55, midXBase + (rand() - 0.5) * 4.2)
          )
        );
        const first2: Point2D[] = [task.p0, roundPt(apexJitX, yVarA), task.p1];
        if (segCount === 2) variedCentral.unshift(first2);
        else variedCentral.push(first2);
      }

      const arch3Spines: Point2D[][] = [
        [
          task.p0,
          roundPt(task.p0.x + dxSpan * 0.34, yArch),
          roundPt(task.p0.x + dxSpan * 0.66, yArch),
          task.p1,
        ],
        [
          task.p0,
          roundPt(task.p0.x + dxSpan * 0.34, yArchLow),
          roundPt(task.p0.x + dxSpan * 0.66, yArch),
          task.p1,
        ],
        [
          task.p0,
          roundPt(task.p0.x + dxSpan * 0.34, yArch),
          roundPt(task.p0.x + dxSpan * 0.66, yArchLow),
          task.p1,
        ],
      ];
      const apex2Spines: Point2D[][] = [
        [
          task.p0,
          roundPt(
            Math.max(
              task.p0.x + 2.45,
              Math.min(task.p1.x - 2.45, midXBase + tSkew * 2.4)
            ),
            yArch
          ),
          task.p1,
        ],
        [task.p0, roundPt(midXBase, yArch), task.p1],
      ];
      const orderedCentral =
        isCompactHighDz || segCount >= 3
          ? [variedCentral, arch3Spines, apex2Spines]
          : [variedCentral, apex2Spines, arch3Spines];
      for (const grp of orderedCentral) {
        if (taskOptions[tIdx].length >= 2) break;
        for (const sp of grp) {
          tryAcceptExtrudedCandidate(
            extrudeMiteredTrenchSpine(
              sp,
              corrHalfW,
              task.startSpec,
              task.endSpec,
              13.2
            )
          );
          if (taskOptions[tIdx].length >= 2) break;
        }
      }
    }

    for (const sTry of segCandidates) {
      if (isCompactHighDz && taskOptions[tIdx].length > 0) {
        break;
      }
      if (taskOptions[tIdx].length >= 2) {
        break;
      }
      let addedForSeg = 0;
      for (let aIdx = 0; aIdx < ampScales.length; aIdx++) {
        const ampScale = ampScales[aIdx];
        if (addedForSeg >= 2 || taskOptions[tIdx].length >= 2) break;
        const effAmp = Math.abs(zigAmp * ampScale) * (sTry >= 4 ? 0.84 : 0.94);
        const targetMid =
          task.isCentralReach && sTry === 2 && Math.abs(ampScale) >= 0.8
            ? ampScale >= 0 || W < 44
              ? centralApexY
              : roundCoord(ySpineMin + (ySpineMax - centralApexY))
            : undefined;
        const useRandomSplits = rng !== undefined && aIdx < 3;
        const spine = buildCrenellatedSpineBetween(task.p0, task.p1, {
          segCount: sTry,
          amplitudeInches: Math.max(0.45, effAmp),
          zigSign: (ampScale >= 0 ? reachZig : -reachZig) as 1 | -1,
          tSkew,
          yMin: ySpineMin,
          yMax: ySpineMax,
          xMin: 2.0,
          xMax: W - 2.0,
          targetMidY: targetMid,
          splitRatios: useRandomSplits
            ? sampleAsymmetricSplits(sTry, dist)
            : undefined,
        });
        if (!spine) continue;
        const extruded = extrudeMiteredTrenchSpine(
          spine,
          corrHalfW,
          task.startSpec,
          task.endSpec,
          13.2
        );
        if (tryAcceptExtrudedCandidate(extruded)) {
          addedForSeg += 1;
        }
      }
    }
    if (taskOptions[tIdx].length === 0) return null;
  }

  let bestCombined: ExtrudedTrenchSegment[] | null = null;
  let bestStraightRun = Number.POSITIVE_INFINITY;

  for (const opt0 of taskOptions[0]) {
    for (const opt1 of taskOptions[1]) {
      const overlap01 = opt1.some((s1) =>
        opt0.some(
          (s0) =>
            bboxesOverlap(s1.bbox, s0.bbox, -1e-4) &&
            polygonsInteriorOverlap(s1.points, s0.points, s1.bbox, s0.bbox)
        )
      );
      if (overlap01) continue;
      for (const opt2 of taskOptions[2]) {
        const overlap2 = opt2.some(
          (s2) =>
            opt0.some(
              (s0) =>
                bboxesOverlap(s2.bbox, s0.bbox, -1e-4) &&
                polygonsInteriorOverlap(s2.points, s0.points, s2.bbox, s0.bbox)
            ) ||
            opt1.some(
              (s1) =>
                bboxesOverlap(s2.bbox, s1.bbox, -1e-4) &&
                polygonsInteriorOverlap(s2.points, s1.points, s2.bbox, s1.bbox)
            )
        );
        if (overlap2) continue;
        const candidate = [...opt0, ...opt1, ...opt2];
        const centroids = candidate.map((seg) => polygonCentroid(seg.points));
        const run = computeMaxUnbrokenStraightRunInches(centroids, 12);
        if (run < bestStraightRun) {
          bestStraightRun = run;
          bestCombined = candidate;
          if (run <= 13.6) break;
        }
      }
      if (bestStraightRun <= 13.6) break;
    }
    if (bestStraightRun <= 13.6) break;
  }

  if (!bestCombined || bestStraightRun > 13.95) return null;

  const allPolys: BuiltSideFrontline["allPolys"] = [...hubPolys];
  for (let i = 0; i < bestCombined.length; i++) {
    const seg = bestCombined[i];
    allPolys.push({
      points: seg.points,
      bbox: seg.bbox,
      label: `${isNorthSide ? "North" : "South"} Frontline Bay ${i + 1}`,
      isHub: false,
    });
  }
  return { hubs, segments: bestCombined, allPolys };
}

function tryBuildCrossNmlCommunicationSap(
  southSapPort: TrenchSeamPort,
  northSapPort: TrenchSeamPort,
  sapHalfW: number,
  corridorCenterX: number,
  zigAmp: number,
  zigSign: 1 | -1,
  sapSegTarget: number,
  sapTSkew: number,
  board: BoardConfig,
  yBoundMin: number,
  yBoundMax: number,
  existingNetworkPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  rng?: () => number
): ExtrudedTrenchSegment[] | null {
  const W = board.width;
  const p0 = southSapPort.mid;
  const p1 = northSapPort.mid;
  const dist = distance2D(p0, p1);
  if (dist < 4.2) return null;

  const minSegs = Math.max(3, Math.ceil(dist / 10.5));
  const segCount = Math.max(
    minSegs,
    Math.min(6, Math.max(sapSegTarget, minSegs))
  );
  const startSpec: TrenchSpineEndSpec = {
    kind: "port",
    left: southSapPort.left,
    right: southSapPort.right,
  };
  const endSpec: TrenchSpineEndSpec = {
    kind: "port",
    left: northSapPort.right,
    right: northSapPort.left,
  };
  const isWestSap = corridorCenterX <= W * 0.5;
  const H = board.height;
  const halfH = H * 0.5;
  const compact = W < 44;

  const hasMandatoryDoglegOffset = (
    segs: readonly ExtrudedTrenchSegment[]
  ): boolean => {
    if (!compact) return true;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let polyMinX = Number.POSITIVE_INFINITY;
    let polyMaxX = Number.NEGATIVE_INFINITY;
    for (const s of segs) {
      if (s.spineStart.x < minX) minX = s.spineStart.x;
      if (s.spineStart.x > maxX) maxX = s.spineStart.x;
      if (s.spineEnd.x < minX) minX = s.spineEnd.x;
      if (s.spineEnd.x > maxX) maxX = s.spineEnd.x;
      if (s.bbox.minX < polyMinX) polyMinX = s.bbox.minX;
      if (s.bbox.maxX > polyMaxX) polyMaxX = s.bbox.maxX;
    }
    if (maxX - minX < 3.8 - 1e-3) return false;
    // Verify no vertical X=const ray stays inside the sap channel from y=6" to y=30"
    const sampleYs = [7.5, 10.5, 13.5, 16.5, 18.0, 19.5, 22.5, 25.5, 28.5];
    for (let x = Math.ceil(polyMinX * 2) * 0.5; x <= polyMaxX; x += 0.5) {
      let allInside = true;
      for (const y of sampleYs) {
        const pt = { x, y };
        const insideAny = segs.some(
          (s) =>
            x >= s.bbox.minX &&
            x <= s.bbox.maxX &&
            y >= s.bbox.minY &&
            y <= s.bbox.maxY &&
            pointInPolygon(pt, s.points)
        );
        if (!insideAny) {
          allInside = false;
          break;
        }
      }
      if (allInside) return false;
    }
    return true;
  };

  const tryValidateSapSpine = (
    candSpine: readonly Point2D[]
  ): ExtrudedTrenchSegment[] | null => {
    const extruded = extrudeMiteredTrenchSpine(
      candSpine,
      sapHalfW,
      startSpec,
      endSpec,
      13.2
    );
    if (!extruded) return null;
    if (!hasMandatoryDoglegOffset(extruded)) return null;
    if (computeMaxUnbrokenStraightRunInches(extruded, 10) > 13.6) return null;
    const valid = extruded.every(
      (seg) =>
        isPolyValidAgainstBoardAndEnvelopes(
          seg.points,
          seg.bbox,
          board,
          yBoundMin,
          yBoundMax,
          false,
          envelopes,
          buildingMinGap,
          0.55,
          0.35
        ) &&
        !existingNetworkPolys.some(
          (ex) =>
            bboxesOverlap(seg.bbox, ex.bbox, -1e-4) &&
            polygonsInteriorOverlap(seg.points, ex.points, seg.bbox, ex.bbox)
        )
    );
    return valid ? extruded : null;
  };

  // Measure actual flank & central Objective bounds so the equator dogleg centers directly inside the open flank gap!
  const southFlankObj = envelopes.find(
    (e) =>
      e.isBuildingOrObjective &&
      (isWestSap ? e.bbox.maxX < W * 0.5 : e.bbox.minX > W * 0.5) &&
      e.bbox.maxY < H * 0.62
  );
  const northFlankObj = envelopes.find(
    (e) =>
      e.isBuildingOrObjective &&
      (isWestSap ? e.bbox.maxX < W * 0.5 : e.bbox.minX > W * 0.5) &&
      e.bbox.minY > H * 0.38
  );
  const centerObj = envelopes.find(
    (e) =>
      e.isBuildingOrObjective &&
      e.bbox.minX < W * 0.5 &&
      e.bbox.maxX > W * 0.5
  );

  const gapYMin = southFlankObj ? southFlankObj.bbox.maxY : halfH - 3.2;
  const gapYMax = northFlankObj ? northFlankObj.bbox.minY : halfH + 3.2;
  const gapMidY = roundCoord(
    Math.max(halfH - 1.35, Math.min(halfH + 1.35, (gapYMin + gapYMax) * 0.5))
  );
  const throatSouthX = roundCoord(
    southFlankObj && centerObj
      ? isWestSap
        ? (southFlankObj.bbox.maxX + centerObj.bbox.minX) * 0.5
        : (centerObj.bbox.maxX + southFlankObj.bbox.minX) * 0.5
      : corridorCenterX
  );
  const throatNorthX = roundCoord(
    northFlankObj && centerObj
      ? isWestSap
        ? (northFlankObj.bbox.maxX + centerObj.bbox.minX) * 0.5
        : (centerObj.bbox.maxX + northFlankObj.bbox.minX) * 0.5
      : corridorCenterX
  );

  const randVal = (): number => (rng ? rng() : 0.5);

  // Priority 1A: 7-segment Flat-Apex Trapezoid V-dogleg into the equator flank gap (|Δx| >= 3.8" mandatory on 36x36).
  // Leaves the central-South & central-North NML aprons 100% open for dangerous/difficult/raised scatter on Attempt 1,
  // while seed-jittering bow depth, apex height, and Y-offset so consecutive seeds diverge cleanly (<35% similarity).
  const baseTrapBowDeltas = compact
    ? [3.95 + randVal() * 0.55, 4.32, 3.88]
    : zigSign > 0
    ? [roundCoord(3.25 + randVal() * 0.4), 3.15, 2.55]
    : [roundCoord(2.05 + randVal() * 0.35), 2.35, 2.95];
  const baseFlatHalves = compact
    ? zigSign > 0
      ? [roundCoord(1.28 + randVal() * 0.16), 1.08]
      : [roundCoord(0.74 + randVal() * 0.14), 1.04]
    : zigSign > 0
    ? [roundCoord(1.88 + randVal() * 0.25), 1.65]
    : [roundCoord(1.05 + randVal() * 0.22), 1.35];
  const yJitterBase = roundCoord((randVal() - 0.5) * (compact ? 0.4 : 0.6));
  const vYShifts = compact
    ? zigSign > 0
      ? [roundCoord(0.58 + randVal() * 0.16), 0.32, 0, -0.32]
      : [roundCoord(-0.58 - randVal() * 0.16), -0.32, 0, 0.32]
    : zigSign > 0
    ? [roundCoord(0.95 + randVal() * 0.35), 0.45, 0, -0.42]
    : [roundCoord(-0.95 - randVal() * 0.35), -0.45, 0, 0.42];
  const sYShifts = compact
    ? zigSign > 0
      ? [roundCoord(0.54 + randVal() * 0.16), 0.28, 0, -0.32]
      : [roundCoord(-0.54 - randVal() * 0.16), -0.28, 0, 0.32]
    : [yJitterBase, 0, 0.45, -0.45];

  const tryVSpineFamily = (): ExtrudedTrenchSegment[] | null => {
    const inwardTries = compact
      ? zigSign > 0
        ? [roundCoord(0.42 + randVal() * 0.28), -0.15, -0.65, 0.95]
        : [roundCoord(-0.42 - randVal() * 0.28), 0.15, 0.75, -0.85]
      : zigSign > 0
      ? [roundCoord(0.85 + randVal() * 0.45), 0.3, -0.35]
      : [roundCoord(-0.65 - randVal() * 0.4), 0.3, 0.75];
    const outwardTries = compact
      ? zigSign > 0
        ? [roundCoord(2.45 + randVal() * 0.35), 3.15, 3.88, 4.25]
        : [roundCoord(4.15 + randVal() * 0.25), 3.88, 3.45, 2.85]
      : baseTrapBowDeltas;
    const minPortLeadDy = compact ? 2.65 : 3.8;
    for (const rawInward of inwardTries) {
      const leadSouthX = roundCoord(
        isWestSap
          ? Math.max(
              3.4,
              Math.min(
                W * 0.5 - 2.35,
                Math.min(p0.x + 1.85, throatSouthX + rawInward)
              )
            )
          : Math.min(
              W - 3.4,
              Math.max(
                W * 0.5 + 2.35,
                Math.max(p0.x - 1.85, throatSouthX - rawInward)
              )
            )
      );
      const leadNorthX = roundCoord(
        isWestSap
          ? Math.max(
              3.4,
              Math.min(
                W * 0.5 - 2.35,
                Math.min(p1.x + 1.85, throatNorthX + rawInward)
              )
            )
          : Math.min(
              W - 3.4,
              Math.max(
                W * 0.5 + 2.35,
                Math.max(p1.x - 1.85, throatNorthX - rawInward)
              )
            )
      );
      for (const rawBowDx of outwardTries) {
        const bowDx = roundCoord(rawBowDx);
        const baseRefX = isWestSap
          ? Math.min(throatSouthX, throatNorthX)
          : Math.max(throatSouthX, throatNorthX);
        const apexX = roundCoord(
          isWestSap
            ? Math.max(3.15, baseRefX - bowDx)
            : Math.min(W - 3.15, baseRefX + bowDx)
        );
        const actualDx = Math.max(
          Math.abs(leadSouthX - apexX),
          Math.abs(leadNorthX - apexX),
          Math.abs(throatSouthX - apexX),
          Math.abs(throatNorthX - apexX)
        );
        if (compact ? actualDx < 3.85 : actualDx < 1.8) continue;
        const eqStepDx = Math.max(
          Math.abs(throatSouthX - apexX),
          Math.abs(throatNorthX - apexX)
        );
        const diagDy = compact
          ? Math.max(1.85, roundCoord(eqStepDx * 0.82))
          : Math.max(2.35, roundCoord(eqStepDx * 0.78));
        const leadT = compact
          ? zigSign > 0
            ? 0.62 + randVal() * 0.08
            : 0.36 + randVal() * 0.08
          : zigSign > 0
          ? 0.62 + randVal() * 0.08
          : 0.35 + randVal() * 0.08;
        for (const flatHalfY of baseFlatHalves) {
          for (const yShift of vYShifts) {
            const midY = roundCoord(gapMidY + yShift);
            const y2a = roundCoord(midY - flatHalfY);
            const y2b = roundCoord(midY + flatHalfY);
            const y1 = roundCoord(y2a - diagDy);
            const y3 = roundCoord(y2b + diagDy);
            if (y1 <= p0.y + minPortLeadDy || y3 >= p1.y - minPortLeadDy) {
              continue;
            }

            const vSpine: Point2D[] = [
              p0,
              roundPt(leadSouthX, p0.y + (y1 - p0.y) * leadT),
              roundPt(throatSouthX, y1),
              roundPt(apexX, y2a),
              roundPt(apexX, y2b),
              roundPt(throatNorthX, y3),
              roundPt(leadNorthX, y3 + (p1.y - y3) * (1 - leadT)),
              p1,
            ];
            const extrudedV = tryValidateSapSpine(vSpine);
            if (extrudedV) return extrudedV;
          }
        }
      }
    }
    return null;
  };

  const trySCurve9Family = (): ExtrudedTrenchSegment[] | null => {
    const centerSouthClearY = centerObj ? centerObj.bbox.minY : halfH - 4.5;
    const centerNorthClearY = centerObj ? centerObj.bbox.maxY : halfH + 4.5;
    const apronYMaxS = Math.min(halfH - 6.1, centerSouthClearY - 1.15);
    const apronYMinN = Math.max(halfH + 6.1, centerNorthClearY + 1.15);

    const elbowTries = compact
      ? [roundCoord(1.0 + randVal() * 1.4), 1.65, 2.25]
      : [roundCoord(0.95 + randVal() * 1.45), 1.6];
    const eqBowTries = compact
      ? [roundCoord(2.25 + randVal() * 1.65), 3.15, 3.95]
      : [roundCoord(2.05 + randVal() * 1.45), 2.7];

    for (const elbowInward of elbowTries) {
      const jIn = roundCoord((randVal() - 0.5) * 0.35);
      const elbowSouthX = roundCoord(
        isWestSap
          ? Math.min(
              W * 0.5 - 2.35,
              Math.min(p0.x + 1.45, throatSouthX + elbowInward + jIn)
            )
          : Math.max(
              W * 0.5 + 2.35,
              Math.max(p0.x - 1.45, throatSouthX - elbowInward - jIn)
            )
      );
      const elbowNorthX = roundCoord(
        isWestSap
          ? Math.min(
              W * 0.5 - 2.35,
              Math.min(p1.x + 1.45, throatNorthX + elbowInward - jIn)
            )
          : Math.max(
              W * 0.5 + 2.35,
              Math.max(p1.x - 1.45, throatNorthX - elbowInward + jIn)
            )
      );
      const apronJit = (randVal() - 0.5) * 0.65;
      const apronCapY = compact ? 8.85 : 13.4;
      const yApronS = roundCoord(
        Math.max(p0.y + 1.85, Math.min(apronCapY, apronYMaxS - 2.75 + apronJit))
      );
      const yThroatEntryS = roundCoord(Math.min(apronYMaxS, yApronS + 2.85));
      const yApronN = roundCoord(
        Math.min(
          p1.y - 1.85,
          Math.max(H - apronCapY, apronYMinN + 2.75 - apronJit)
        )
      );
      const yThroatEntryN = roundCoord(Math.max(apronYMinN, yApronN - 2.85));
      if (yThroatEntryS - yApronS < 1.95 || yApronN - yThroatEntryN < 1.95) {
        continue;
      }

      for (const eqBow of eqBowTries) {
        const apexX = roundCoord(
          isWestSap
            ? Math.max(3.15, Math.min(throatSouthX, throatNorthX) - eqBow)
            : Math.min(W - 3.15, Math.max(throatSouthX, throatNorthX) + eqBow)
        );
        const nmlSpanDx = Math.max(
          Math.abs(elbowSouthX - apexX),
          Math.abs(elbowNorthX - apexX),
          Math.abs(throatSouthX - apexX),
          Math.abs(throatNorthX - apexX)
        );
        if (compact && nmlSpanDx < 3.85) continue;

        const eqDiagDx = Math.max(
          Math.abs(throatSouthX - apexX),
          Math.abs(throatNorthX - apexX)
        );
        const eqDiagDy = Math.max(1.85, roundCoord(eqDiagDx * 0.84));
        for (const flatHalfY of baseFlatHalves) {
          for (const yShift of sYShifts) {
            const midY = roundCoord(gapMidY + yShift);
            const y2a = roundCoord(midY - flatHalfY);
            const y2b = roundCoord(midY + flatHalfY);
            const y1 = roundCoord(y2a - eqDiagDy);
            const y3 = roundCoord(y2b + eqDiagDy);
            if (
              y1 < yThroatEntryS + (compact ? 1.1 : 1.35) ||
              y3 > yThroatEntryN - (compact ? 1.1 : 1.35)
            ) {
              continue;
            }

            const sCurve9: Point2D[] = [
              p0,
              roundPt(elbowSouthX, yApronS),
              roundPt(throatSouthX, yThroatEntryS),
              roundPt(throatSouthX, y1),
              roundPt(apexX, y2a),
              roundPt(apexX, y2b),
              roundPt(throatNorthX, y3),
              roundPt(throatNorthX, yThroatEntryN),
              roundPt(elbowNorthX, yApronN),
              p1,
            ];
            const built9 = tryValidateSapSpine(sCurve9);
            if (built9) return built9;
          }
        }
      }
    }
    return null;
  };

  // Always try apron-friendly 7-bay V-trapezoid first so NML scatter quotas succeed on Attempt 1 (<=45ms)!
  void randVal();
  const vFirst = tryVSpineFamily() ?? trySCurve9Family();
  if (vFirst) return vFirst;

  const extremeOutwardFlankBowX = isWestSap
    ? Math.max(3.05, corridorCenterX - 4.75)
    : Math.min(W - 3.05, corridorCenterX + 4.75);
  const deepOutwardFlankBowX = isWestSap
    ? Math.max(3.25, corridorCenterX - 4.35)
    : Math.min(W - 3.25, corridorCenterX + 4.35);
  const outwardFlankBowX = isWestSap
    ? Math.max(3.4, corridorCenterX - 3.95)
    : Math.min(W - 3.4, corridorCenterX + 3.95);
  const moderateFlankBowX = isWestSap
    ? Math.max(5.4, corridorCenterX - 2.4)
    : Math.min(W - 5.4, corridorCenterX + 2.4);
  const innerAvenueX = compact
    ? [
        deepOutwardFlankBowX,
        outwardFlankBowX,
        extremeOutwardFlankBowX,
        moderateFlankBowX,
      ]
    : [
        outwardFlankBowX,
        moderateFlankBowX,
        corridorCenterX,
        (p0.x + p1.x) * 0.5,
        corridorCenterX - 0.85,
        corridorCenterX + 0.85,
        corridorCenterX - 1.5,
        corridorCenterX + 1.5,
      ];

  for (const midX of innerAvenueX) {
    const isFlankBow = Math.abs(midX - corridorCenterX) >= 2.0;
    for (const ampTry of [
      zigAmp,
      -zigAmp,
      zigAmp * 0.72,
      -zigAmp * 0.72,
      0.56,
      -0.56,
      0.32,
      -0.32,
    ]) {
      const spine: Point2D[] = [p0];
      const signBase = (ampTry >= 0 ? zigSign : -zigSign) as 1 | -1;
      const amp = Math.abs(ampTry);
      for (let k = 1; k < segCount; k++) {
        const rawT =
          k / segCount +
          ((k % 2 === 1 ? 1 : -1) * sapTSkew * 0.48) / segCount;
        const t = Math.max(0.16, Math.min(0.84, rawT));
        const baseY = p0.y + (p1.y - p0.y) * t;
        const sinT = Math.sin(t * Math.PI);
        const blendArch = isFlankBow
          ? Math.pow(sinT, 4) * 0.98
          : sinT * 0.82;
        const guideX =
          (p0.x + (p1.x - p0.x) * t) * (1 - blendArch) + midX * blendArch;
        const zigOff =
          (k % 2 === 1 ? 1 : -1) * signBase * (isFlankBow ? amp * 0.35 : amp);
        spine.push(
          roundPt(
            Math.max(
              1.6 + sapHalfW,
              Math.min(W - 1.6 - sapHalfW, guideX + zigOff)
            ),
            Math.max(
              yBoundMin + sapHalfW + 0.16,
              Math.min(yBoundMax - sapHalfW - 0.16, baseY)
            )
          )
        );
      }
      spine.push(p1);

      const extruded = tryValidateSapSpine(spine);
      if (extruded) return extruded;
    }
  }
  return null;
}

/**
 * Routes an organic 2-3-segment midfield lateral spur trench (`8"–13"` into No Man's Land)
 * out of an open Firebay Hub port (`0.00"` shared port seam -> single connected network!)
 * with a chamfered dead-end sap head curving around Objective ruins.
 */
function tryBuildMidfieldLateralSpurFromPort(
  sapPort: TrenchSeamPort,
  isFromNorthHub: boolean,
  sapHalfW: number,
  corridorCenterX: number,
  board: BoardConfig,
  dzDepth: number,
  existingNetworkPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  rng: () => number
): ExtrudedTrenchSegment[] | null {
  const W = board.width;
  const H = board.height;
  const p0 = sapPort.mid;
  const dirY = isFromNorthHub ? -1 : 1;
  const startSpec: TrenchSpineEndSpec = {
    kind: "port",
    left: sapPort.left,
    right: sapPort.right,
  };
  const endSpec: TrenchSpineEndSpec = { kind: "chamfer_tip" };

  const targetDepths =
    W < 44 ? [8.6, 7.0, 5.6, 4.4, 3.4, 2.6] : [10.5, 8.8, 7.2];
  const baseLateralOffsets =
    rng() < 0.5
      ? [2.1, -2.1, 1.2, -1.2, 0.35, -0.35, 0]
      : [-2.1, 2.1, -1.2, 1.2, -0.35, 0.35, 0];
  const lateralOffsets =
    W < 44
      ? [...baseLateralOffsets, 3.1, -3.1, 4.1, -4.1]
      : baseLateralOffsets;

  const isSpurExtrusionValid = (extruded: ExtrudedTrenchSegment[] | null): boolean => {
    if (!extruded) return false;
    return extruded.every(
      (seg, segIdx) =>
        isPolyValidAgainstBoardAndEnvelopes(
          seg.points,
          seg.bbox,
          board,
          1.6,
          H - 1.6,
          false,
          envelopes,
          buildingMinGap,
          0.55,
          0.4
        ) &&
        !existingNetworkPolys.some(
          (ex) =>
            bboxesOverlap(seg.bbox, ex.bbox, segIdx === 0 ? -1e-4 : 0.25) &&
            (polygonsInteriorOverlap(
              seg.points,
              ex.points,
              seg.bbox,
              ex.bbox
            ) ||
              (segIdx > 0 &&
                isPolygonGapBelow(
                  seg.points,
                  ex.points,
                  0.25,
                  seg.bbox,
                  ex.bbox
                )))
        )
    );
  };

  for (const depth of targetDepths) {
    const tipY = roundCoord(
      isFromNorthHub
        ? Math.max(H * 0.5 - 1.5, Math.min(H - dzDepth - 1.75, p0.y - depth))
        : Math.min(H * 0.5 + 1.5, Math.max(dzDepth + 1.75, p0.y + depth))
    );
    if (Math.abs(tipY - p0.y) < (W < 44 ? 2.15 : 4.5)) continue;

    for (const latOff of lateralOffsets) {
      const midX = roundCoord(
        Math.max(
          3.2,
          Math.min(W - 3.2, (p0.x + corridorCenterX) * 0.5 + latOff * 0.45)
        )
      );
      const midY = roundCoord(p0.y + dirY * Math.abs(tipY - p0.y) * 0.52);
      const tipX = roundCoord(
        Math.max(3.2, Math.min(W - 3.2, corridorCenterX + latOff))
      );
      const spine2: Point2D[] = [p0, { x: midX, y: midY }, { x: tipX, y: tipY }];
      const extruded2 = extrudeMiteredTrenchSpine(
        spine2,
        sapHalfW,
        startSpec,
        endSpec,
        12.5
      );
      if (isSpurExtrusionValid(extruded2)) return extruded2;

      if (W < 44 && Math.abs(tipY - p0.y) <= 4.6) {
        const spine1: Point2D[] = [p0, { x: tipX, y: tipY }];
        const extruded1 = extrudeMiteredTrenchSpine(
          spine1,
          sapHalfW,
          startSpec,
          endSpec,
          12.5
        );
        if (isSpurExtrusionValid(extruded1)) return extruded1;
      }
    }
  }
  return null;
}

function tryBuildStandaloneNmlDuckboardSpurFallback(
  sapHalfW: number,
  preferEastHalf: boolean,
  board: BoardConfig,
  dzDepth: number,
  existingNetworkPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number
): ExtrudedTrenchSegment[] | null {
  const W = board.width;
  const H = board.height;
  const halfH = H * 0.5;
  const xPrimary = preferEastHalf
    ? [W - 4.6, W - 7.2, W * 0.5 + 2.2, W * 0.5, W * 0.5 - 2.2, 7.2, 4.6]
    : [4.6, 7.2, W * 0.5 - 2.2, W * 0.5, W * 0.5 + 2.2, W - 7.2, W - 4.6];
  const yCandidates = [
    halfH,
    halfH - 2.2,
    halfH + 2.2,
    dzDepth + 3.6,
    H - dzDepth - 3.6,
    dzDepth + 5.0,
    H - dzDepth - 5.0,
  ];
  const rotCandidates = [0, 90, -25, 25, 65, -65];

  for (const runLen of [5.2, 4.3]) {
    for (const cy of yCandidates) {
      for (const cx of xPrimary) {
        for (const rot of rotCandidates) {
          const spine = buildLocalChevronOrSapSpine(
            { x: roundCoord(cx), y: roundCoord(cy) },
            rot,
            3,
            runLen,
            22,
            "zigzag_bayonet"
          );
          const extruded = extrudeMiteredTrenchSpine(
            spine,
            sapHalfW,
            { kind: "chamfer_tip" },
            { kind: "chamfer_tip" },
            10.0
          );
          if (!extruded) continue;
          const valid = extruded.every(
            (seg) =>
              isPolyValidAgainstBoardAndEnvelopes(
                seg.points,
                seg.bbox,
                board,
                dzDepth + 1.15,
                H - dzDepth - 1.15,
                false,
                envelopes,
                buildingMinGap,
                0.55,
                0.4
              ) &&
              !existingNetworkPolys.some(
                (ex) =>
                  bboxesOverlap(seg.bbox, ex.bbox, 0.45) &&
                  (polygonsInteriorOverlap(
                    seg.points,
                    ex.points,
                    seg.bbox,
                    ex.bbox
                  ) ||
                    isPolygonGapBelow(
                      seg.points,
                      ex.points,
                      0.45,
                      seg.bbox,
                      ex.bbox
                    ))
              )
          );
          if (valid) return extruded;
        }
      }
    }
  }
  return null;
}

/**
 * Generates the `trench_lines` connected WWI frontline + NML trench network
 * (Rulebook v1.1 pp. 19, 31-32):
 *  - Edge-to-edge frontlines sit INSIDE the forward band of each Deployment Zone
 *    (`12"` DZs: spine `~2.4"-4.4"` inside DZ front line; `6"` DZs: `~1.8"-3.2"` inside DZ front line)
 *  - Channel width `2.5"-2.8"` (firebay hubs `3.0"-3.4"`) so `25mm-60mm` bases fit wholly inside
 *  - Alternating `15°-32°` anti-enfilade doglegs & stepped firebays (`<= 14"` max straight run)
 *  - Routes `2` cross-NML communication saps (or `1` cross-NML sap + `1-2` midfield lateral spurs)
 *    around the already-placed off-axis kitbashed Objective ruins.
 */
export function buildConnectedFrontlineTrenchNetwork(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  preferHighSalient = false,
  topologyPhase = 0,
  allowBandFallback = true
): boolean {
  const W = board.width;
  const H = board.height;
  const compact = W < 44;
  const drawnPhase = topologyPhase;
  const phase5 = ((drawnPhase % 5) + 5) % 5;
  const phase4 = ((drawnPhase % 4) + 4) % 4;
  const topologyKind: TrenchTopologyKind = TRENCH_TOPOLOGY_KINDS[phase5];
  const topologyTag = `trench_topo_${topologyKind}`;
  const isOddPhase = preferHighSalient;

  // Channel width 2.66"-2.79" (strictly >=2.50" oriented width even at port bends, within 2.5"-2.8");
  // firebays 3.0"-3.36" oriented min-width across (within 3.0"-3.4")
  const isCompactHighBand = compact && isOddPhase;
  const isStdHighBand = !compact && isOddPhase;
  const corrWidth = roundCoord(
    isCompactHighBand
      ? 2.58 + rng() * 0.03
      : (compact ? 2.66 : 2.61) + rng() * (compact ? 0.06 : 0.09)
  );
  const corrHalfW = roundCoord(corrWidth * 0.5);
  const sapHalfW = roundCoord(Math.max(1.22, corrHalfW - 0.06));
  const hubRadius = roundCoord(
    isCompactHighBand
      ? 1.78
      : Math.min(1.82, Math.max(1.78, corrHalfW * 1.35 + rng() * 0.02))
  );

  // Forward DZ bands:
  const southDzBandMin = compact
    ? isCompactHighBand
      ? 2.48
      : 1.52
    : isStdHighBand
    ? 5.52
    : 4.8;
  const southHubBandMin = compact && isCompactHighBand ? 2.52 : southDzBandMin;
  const southDzBandMax = compact
    ? isCompactHighBand
      ? 6.46
      : 5.86
    : isStdHighBand
    ? 10.78
    : 9.76;
  const northDzBandMin = H - southDzBandMax;
  const northDzBandMax = H - southDzBandMin;
  const northHubBandMax = H - southHubBandMin;

  const southCentralApexY = compact
    ? isCompactHighBand
      ? roundCoord(4.2 + rng() * 0.18)
      : roundCoord(3.02 + rng() * 0.18)
    : isStdHighBand
    ? roundCoord(8.62 + rng() * 0.18)
    : roundCoord(7.58 + rng() * 0.18);
  const northCentralApexY =
    symmetry === "rotational_180"
      ? roundCoord(H - southCentralApexY)
      : compact
      ? isCompactHighBand
        ? roundCoord(H - (4.2 + rng() * 0.18))
        : roundCoord(H - (3.02 + rng() * 0.18))
      : isStdHighBand
      ? roundCoord(H - (8.62 + rng() * 0.18))
      : roundCoord(H - (7.58 + rng() * 0.18));

  const topoAmpBoost =
    topologyKind === "serpentine_switchbacks"
      ? 1.18
      : topologyKind === "zigzag_bayonet"
      ? 1.1
      : topologyKind === "broken_crescent_moat"
      ? 0.92
      : 1.0;
  const zigAmp = roundCoord(
    ((compact ? 0.7 : 0.78) + rng() * (compact ? 0.22 : 0.34)) * topoAmpBoost
  );
  const zigSign: 1 | -1 = isOddPhase ? 1 : -1;
  const southReachZigSigns: [1 | -1, 1 | -1, 1 | -1] = [
    rng() < 0.5 ? 1 : -1,
    rng() < 0.5 ? 1 : -1,
    rng() < 0.5 ? 1 : -1,
  ];
  const northReachZigSigns: [1 | -1, 1 | -1, 1 | -1] =
    symmetry === "rotational_180"
      ? southReachZigSigns
      : [
          rng() < 0.5 ? 1 : -1,
          rng() < 0.5 ? 1 : -1,
          rng() < 0.5 ? 1 : -1,
        ];

  const pickReachSegCounts = (): [number, number, number] => {
    if (compact) {
      const compactPatterns: Array<[number, number, number]> =
        isCompactHighBand
          ? [
              [4, 3, 3],
              [3, 4, 3],
              [3, 3, 4],
              [4, 2, 4],
              [3, 2, 4],
              [4, 2, 3],
            ]
          : [
              [3, 3, 3],
              [4, 3, 3],
              [3, 3, 4],
              [3, 4, 3],
              [2, 3, 4],
              [4, 3, 2],
              [2, 4, 3],
            ];
      return compactPatterns[Math.floor(rng() * compactPatterns.length)];
    }
    const stdPatterns: Array<[number, number, number]> = isStdHighBand
      ? [
          [4, 3, 5],
          [5, 3, 4],
          [4, 5, 4],
          [5, 4, 4],
        ]
      : [
          [3, 4, 3],
          [3, 3, 4],
          [4, 3, 3],
          [3, 5, 3],
        ];
    return stdPatterns[Math.floor(rng() * stdPatterns.length)];
  };

  const reachSegCounts: [number, number, number] = pickReachSegCounts();
  const northReachSegCounts: [number, number, number] =
    symmetry === "rotational_180" ? reachSegCounts : pickReachSegCounts();

  const pickSkew = (): number =>
    roundCoord((rng() < 0.5 ? 1 : -1) * (0.14 + rng() * 0.16));
  const reachTSkews: [number, number, number] = [
    pickSkew(),
    pickSkew(),
    pickSkew(),
  ];
  const northReachTSkews: [number, number, number] = [
    pickSkew(),
    pickSkew(),
    pickSkew(),
  ];
  const sapSegTarget = compact ? (rng() < 0.5 ? 4 : 5) : rng() < 0.5 ? 5 : 6;
  const sapTSkew = pickSkew();
  const hubJitterW = roundCoord(
    compact ? (rng() - 0.5) * 2.4 : (rng() - 0.5) * 2.2
  );
  const hubJitterE = roundCoord(
    compact ? (rng() - 0.5) * 2.4 : (rng() - 0.5) * 2.2
  );
  const hubJitterW2 = roundCoord(
    compact ? (rng() - 0.5) * 2.2 : (rng() - 0.5) * 1.8
  );
  const hubJitterE2 = roundCoord(
    compact ? (rng() - 0.5) * 2.2 : (rng() - 0.5) * 1.8
  );
  void rng();
  const parapetPhase = isOddPhase ? 1 : 0;
  const networkTag = "trench_net_1";

  const southObjWest = ctx.envelopes.find(
    (e) =>
      e.isBuildingOrObjective && e.bbox.maxX < W * 0.5 && e.bbox.minY < H * 0.5
  );
  const southObjEast = ctx.envelopes.find(
    (e) =>
      e.isBuildingOrObjective && e.bbox.minX > W * 0.5 && e.bbox.minY < H * 0.5
  );
  const centerObj = ctx.envelopes.find(
    (e) =>
      e.isBuildingOrObjective &&
      e.bbox.minX < W * 0.5 &&
      e.bbox.maxX > W * 0.5
  );
  const westCorridorCenter =
    southObjWest && centerObj
      ? (southObjWest.bbox.maxX + centerObj.bbox.minX) * 0.5
      : W * 0.32;
  const eastCorridorCenter =
    southObjEast && centerObj
      ? (centerObj.bbox.maxX + southObjEast.bbox.minX) * 0.5
      : W * 0.68;

  const hubXMinW = compact ? 10.2 : 11.2;
  const hubXMaxW = W * 0.5 - (compact ? 5.25 : 5.2);
  const hubXMinE = W * 0.5 + (compact ? 5.25 : 5.2);
  const hubXMaxE = W - (compact ? 10.2 : 11.2);

  const compactSafeWMin = Math.max(
    hubXMinW,
    (southObjWest ? southObjWest.bbox.maxX : 10.2) + 0.35
  );
  const compactSafeWMax = Math.max(
    compactSafeWMin + 0.4,
    hubXMaxW
  );
  const phaseFracW = [0.06, 0.96, 0.14, 0.9][phase4];
  const phaseTargetW = roundCoord(
    compactSafeWMin + (compactSafeWMax - compactSafeWMin) * phaseFracW
  );
  const compactPhaseDxW = roundCoord(phaseTargetW - westCorridorCenter);
  const compactPhaseDxE = roundCoord(-compactPhaseDxW);

  const compactHubStagger = compact
    ? roundCoord((isOddPhase ? -1 : 1) * (0.08 + rng() * 0.1))
    : roundCoord((isOddPhase ? -1 : 1) * (0.06 + rng() * 0.06));
  const compactEdgeStagger = roundCoord(
    (isOddPhase ? 1 : -1) * (compact ? 0.12 + rng() * 0.18 : 0.12 + rng() * 0.14)
  );
  const baseSouthHubY = compact
    ? isCompactHighBand
      ? roundCoord(4.36 + rng() * 0.08)
      : roundCoord(3.36 + rng() * 0.08)
    : isStdHighBand
    ? roundCoord(8.52 + rng() * 0.12)
    : roundCoord(7.56 + rng() * 0.12);
  const baseSouthEdgeY = compact
    ? isCompactHighBand
      ? roundCoord(4.12 + rng() * 0.18)
      : roundCoord(3.04 + rng() * 0.16)
    : isStdHighBand
    ? roundCoord(8.46 + rng() * 0.14)
    : roundCoord(7.44 + rng() * 0.14);

  const southHubYCandidates = compact
    ? isCompactHighBand
      ? [baseSouthHubY, 4.38, 4.32]
      : [baseSouthHubY, 3.4, 3.48]
    : isStdHighBand
    ? [baseSouthHubY, 8.52, 8.38]
    : [baseSouthHubY, 7.56, 7.66];

  const buildingGapTries = compact ? [0.24, 0.14] : [0.55, 0.3, 0.16];
  const savedSeq = ctx.seq;

  if (symmetry === "rotational_180") {
    const dxPairs: Array<[number, number]> = compact
      ? [
          [compactPhaseDxW, compactPhaseDxE],
          [hubJitterW, hubJitterE],
          [hubJitterW2, hubJitterE2],
          [-1.05, 1.05],
          [-1.45, 1.45],
          [-0.65, 0.65],
          [0, 0],
          [0.95, -0.95],
        ]
      : [
          [hubJitterW, hubJitterE],
          [hubJitterW2, hubJitterE2],
          [0, 0],
          [-0.95, 0.95],
          [0.95, -0.95],
        ];
    for (const buildingGap of buildingGapTries) {
      for (const hubY of southHubYCandidates) {
        for (const [dxW, dxE] of dxPairs) {
          ctx.seq = savedSeq;
          const xHubW = roundCoord(
            Math.max(hubXMinW, Math.min(hubXMaxW, westCorridorCenter + dxW))
          );
          const xHubE = roundCoord(
            Math.max(hubXMinE, Math.min(hubXMaxE, eastCorridorCenter + dxE))
          );
          const yHubW = roundCoord(
            Math.max(
              southHubBandMin + hubRadius + 0.05,
              Math.min(
                southDzBandMax - hubRadius - 0.05,
                hubY - compactHubStagger
              )
            )
          );
          const yHubE = roundCoord(
            Math.max(
              southHubBandMin + hubRadius + 0.05,
              Math.min(
                southDzBandMax - hubRadius - 0.05,
                hubY + compactHubStagger
              )
            )
          );
          const edgeMargin = compact ? corrHalfW * 1.1 : corrHalfW * 1.34;
          const yEdgeW = roundCoord(
            Math.max(
              southDzBandMin + edgeMargin,
              Math.min(
                southDzBandMax - edgeMargin,
                baseSouthEdgeY + compactEdgeStagger
              )
            )
          );
          const yEdgeE = roundCoord(
            Math.max(
              southDzBandMin + edgeMargin,
              Math.min(
                southDzBandMax - edgeMargin,
                baseSouthEdgeY - compactEdgeStagger
              )
            )
          );

          const southFront = tryBuildSingleSideFrontline(
            board,
            southDzBandMin,
            southDzBandMax,
            false,
            corrHalfW,
            sapHalfW,
            hubRadius,
            true,
            true,
            { x: xHubW, y: yHubW },
            { x: xHubE, y: yHubE },
            yEdgeW,
            yEdgeE,
            southCentralApexY,
            zigAmp,
            zigSign,
            reachSegCounts,
            reachTSkews,
            ctx.envelopes,
            buildingGap,
            rng,
            southReachZigSigns
          );
          if (!southFront) continue;

          const portSW = southFront.hubs
            .find((h) => h.key === "west")!
            .hub.ports.get("sap")!;
          const portSE = southFront.hubs
            .find((h) => h.key === "east")!
            .hub.ports.get("sap")!;
          const mirroredPortNW: TrenchSeamPort = {
            id: "sap",
            left: roundPt(W - portSE.left.x, H - portSE.left.y),
            right: roundPt(W - portSE.right.x, H - portSE.right.y),
            mid: { x: W - portSE.mid.x, y: H - portSE.mid.y },
            outDir: { x: -portSE.outDir.x, y: -portSE.outDir.y },
            halfWidth: portSE.halfWidth,
          };

          const northFrontPolys = southFront.allPolys.map((p) => {
            const mPts = p.points.map((pt) => roundPt(W - pt.x, H - pt.y));
            return { points: mPts, bbox: computePointsBBox(mPts) };
          });
          const existingNetPolys = [
            ...southFront.allPolys.map((p) => ({
              points: p.points,
              bbox: p.bbox,
            })),
            ...northFrontPolys,
          ];

          const westSapSegs = tryBuildCrossNmlCommunicationSap(
            portSW,
            mirroredPortNW,
            sapHalfW,
            westCorridorCenter,
            zigAmp * 0.9,
            zigSign,
            sapSegTarget,
            sapTSkew,
            board,
            1.6,
            H - 1.6,
            existingNetPolys,
            ctx.envelopes,
            buildingGap,
            rng
          );
          if (!westSapSegs) continue;

          const eastSapPolys = westSapSegs.map((seg) => {
            const mPts = seg.points.map((pt) => roundPt(W - pt.x, H - pt.y));
            return { points: mPts, bbox: computePointsBBox(mPts) };
          });
          const mirrorSapClean = eastSapPolys.every(
            (esp) =>
              isPolyValidAgainstBoardAndEnvelopes(
                esp.points,
                esp.bbox,
                board,
                1.6,
                H - 1.6,
                false,
                ctx.envelopes,
                buildingGap,
                0.55,
                0.35
              ) &&
              !westSapSegs.some(
                (wSeg) =>
                  bboxesOverlap(esp.bbox, wSeg.bbox, -1e-4) &&
                  polygonsInteriorOverlap(
                    esp.points,
                    wSeg.points,
                    esp.bbox,
                    wSeg.bbox
                  )
              ) &&
              !existingNetPolys.some(
                (fp) =>
                  bboxesOverlap(esp.bbox, fp.bbox, -1e-4) &&
                  polygonsInteriorOverlap(
                    esp.points,
                    fp.points,
                    esp.bbox,
                    fp.bbox
                  )
              )
          );
          if (!mirrorSapClean) continue;

          const southPieces = southFront.allPolys.map((p) =>
            makeTrenchPiece(
              ctx,
              p.points,
              `${p.label} A`,
              networkTag,
              p.isHub
                ? ["firebay_hub", "frontline_dz_trench", topologyTag]
                : ["frontline_dz_trench", topologyTag]
            )
          );
          const northPieces = southPieces.map(
            (sp) => mirror180Pieces(ctx, [sp], board, "B")[0]
          );
          const westSapPieces = westSapSegs.map((seg, idx) =>
            makeTrenchPiece(
              ctx,
              seg.points,
              `Communication Sap Bay ${idx + 1} A`,
              networkTag,
              ["communication_sap", "nml_trench_branch", "nml_branch_west", topologyTag]
            )
          );
          const eastSapPieces = westSapPieces.map((wp) => {
            const mp = mirror180Pieces(ctx, [wp], board, "B")[0];
            mp.tags = mp.tags.map((t) =>
              t === "nml_branch_west" ? "nml_branch_east" : t
            );
            return mp;
          });
          const fullTrenchPolys = [
            ...existingNetPolys,
            ...westSapSegs.map((s) => ({ points: s.points, bbox: s.bbox })),
            ...eastSapPolys,
          ];

          // Only build source parapets on South-half segments (`midY < H/2 - 0.5`) so 180° mirrors sit cleanly on North-half enemy lips!
          const southHalfSegs = [
            ...southFront.segments,
            ...westSapSegs.filter(
              (s) => (s.spineStart.y + s.spineEnd.y) * 0.5 < H * 0.5 - 0.5
            ),
          ];
          const southParapets = buildIntermittentParapetPieces(
            ctx,
            southHalfSegs,
            fullTrenchPolys,
            board,
            1.58,
            H - 1.58,
            ctx.envelopes,
            buildingGap,
            0.55,
            "Frontline",
            parapetPhase
          );
          const keptSouthParapets: TerrainPiece[] = [];
          const keptNorthParapets: TerrainPiece[] = [];
          for (const sp of southParapets) {
            const np = mirror180Pieces(ctx, [sp], board, "B")[0];
            const spBB = computePointsBBox(sp.points);
            const npBB = computePointsBBox(np.points);
            if (
              bboxesOverlap(spBB, npBB, 0.25) &&
              isPolygonGapBelow(sp.points, np.points, 0.25, spBB, npBB)
            ) {
              continue;
            }
            const hitsExisting = fullTrenchPolys.some(
              (tp) =>
                bboxesOverlap(npBB, tp.bbox, 0.02) &&
                (polygonsInteriorOverlap(
                  np.points,
                  tp.points,
                  npBB,
                  tp.bbox
                ) ||
                  isPolygonGapBelow(np.points, tp.points, 0.015, npBB, tp.bbox))
            );
            if (hitsExisting) continue;
            keptSouthParapets.push(sp);
            keptNorthParapets.push(np);
          }

          for (const p of [
            ...southPieces,
            ...northPieces,
            ...westSapPieces,
            ...eastSapPieces,
            ...keptSouthParapets,
            ...keptNorthParapets,
          ]) {
            registerPlacedGroup(ctx, [p]);
          }
          return true;
        }
      }
    }
    ctx.seq = savedSeq;
    if (allowBandFallback) {
      return buildConnectedFrontlineTrenchNetwork(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        !preferHighSalient,
        drawnPhase + 1,
        false
      );
    }
    return false;
  }

  // `quasi_symmetric` & `asymmetric`: independent South & North DZ frontlines + 2 NML saps (or 1 cross-NML sap + 1-2 midfield lateral spurs)
  const northObjWest = ctx.envelopes.find(
    (e) =>
      e.isBuildingOrObjective && e.bbox.maxX < W * 0.5 && e.bbox.maxY > H * 0.5
  );
  const northObjEast = ctx.envelopes.find(
    (e) =>
      e.isBuildingOrObjective && e.bbox.minX > W * 0.5 && e.bbox.maxY > H * 0.5
  );
  const northWestCorr =
    northObjWest && centerObj
      ? (northObjWest.bbox.maxX + centerObj.bbox.minX) * 0.5
      : W * 0.32;
  const northEastCorr =
    northObjEast && centerObj
      ? (centerObj.bbox.maxX + northObjEast.bbox.minX) * 0.5
      : W * 0.68;

  // On 36x36 (`compact`): route 1 cross-NML communication sap (with |Δx| >= 3.8") + 1-2 shorter midfield lateral spurs
  // prioritizing whichever flank gap (West OBJ 1/4 vs OBJ 3, or East OBJ 3 vs OBJ 2/5) has wider horizontal clearance!
  const westClearanceMin = Math.min(
    southObjWest && centerObj ? centerObj.bbox.minX - southObjWest.bbox.maxX : 6,
    northObjWest && centerObj ? centerObj.bbox.minX - northObjWest.bbox.maxX : 6
  );
  const eastClearanceMin = Math.min(
    southObjEast && centerObj ? southObjEast.bbox.minX - centerObj.bbox.maxX : 6,
    northObjEast && centerObj ? northObjEast.bbox.minX - centerObj.bbox.maxX : 6
  );
  const bothCompactFlanksWide =
    compact && Math.min(westClearanceMin, eastClearanceMin) >= 3.75;
  const flankCoin = rng();
  const preferWestFirst =
    !bothCompactFlanksWide &&
    Math.abs(westClearanceMin - eastClearanceMin) > 0.45
      ? westClearanceMin > eastClearanceMin
      : compact
      ? isOddPhase
      : flankCoin < 0.5;
  const layoutModes: Array<
    "two_saps" | "west_sap_east_spurs" | "east_sap_west_spurs"
  > = compact
    ? preferWestFirst
      ? ["west_sap_east_spurs", "east_sap_west_spurs", "two_saps"]
      : ["east_sap_west_spurs", "west_sap_east_spurs", "two_saps"]
    : ["two_saps"];
  const wantSingleSpurOnCompactAsym =
    compact && symmetry === "asymmetric" && rng() < 0.5;
  const preferSouthSpurFirst = rng() < 0.5;

  const dxCandidates = compact
    ? [
        ...shuffleInPlace(
          [
            roundCoord(-0.7 + rng() * 0.35),
            roundCoord(-0.1 + rng() * 0.35),
            roundCoord(0.45 + rng() * 0.4),
            roundCoord(0.95 + rng() * 0.25),
          ],
          rng
        ),
        0.85,
        0.35,
        0,
        -0.45,
      ]
    : [
        ...shuffleInPlace(
          [
            roundCoord(-1.28 + rng() * 0.42),
            roundCoord(-0.52 + rng() * 0.38),
            roundCoord(0.24 + rng() * 0.38),
            roundCoord(0.82 + rng() * 0.34),
          ],
          rng
        ),
        0,
        -0.7,
        0.7,
      ];

  for (const buildingGap of buildingGapTries) {
    for (const layoutMode of layoutModes) {
      for (const southHubY of southHubYCandidates) {
        const northHubJitter =
          symmetry === "asymmetric"
            ? (rng() - 0.5) * (compact ? 0.34 : 0.36)
            : (rng() - 0.5) * (compact ? 0.14 : 0.18);
        const rawNorthHubY = H - southHubY + northHubJitter;

        for (const dxTry of dxCandidates) {
          ctx.seq = savedSeq;
          const nDx =
            symmetry === "asymmetric"
              ? isCompactHighBand
                ? dxTry + (rng() - 0.5) * 0.25
                : dxTry + (rng() - 0.5) * 0.55
              : dxTry;

          const westShiftS =
            isCompactHighBand || layoutMode !== "east_sap_west_spurs"
              ? dxTry
              : 0;
          const eastShiftS =
            isCompactHighBand || layoutMode !== "west_sap_east_spurs"
              ? dxTry
              : 0;
          const westShiftN =
            isCompactHighBand || layoutMode !== "east_sap_west_spurs"
              ? nDx
              : 0;
          const eastShiftN =
            isCompactHighBand || layoutMode !== "west_sap_east_spurs"
              ? nDx
              : 0;

          const sHubW = {
            x: roundCoord(
              Math.max(hubXMinW, Math.min(hubXMaxW, westCorridorCenter + westShiftS))
            ),
            y: roundCoord(
              Math.max(
                southHubBandMin + hubRadius + 0.05,
                Math.min(
                  southDzBandMax - hubRadius - 0.05,
                  southHubY - compactHubStagger
                )
              )
            ),
          };
          const sHubE = {
            x: roundCoord(
              Math.max(hubXMinE, Math.min(hubXMaxE, eastCorridorCenter - eastShiftS))
            ),
            y: roundCoord(
              Math.max(
                southHubBandMin + hubRadius + 0.05,
                Math.min(
                  southDzBandMax - hubRadius - 0.05,
                  southHubY +
                    compactHubStagger +
                    (symmetry === "asymmetric" ? (rng() - 0.5) * 0.28 : 0)
                )
              )
            ),
          };
          const nHubW = {
            x: roundCoord(
              Math.max(hubXMinW, Math.min(hubXMaxW, northWestCorr + westShiftN))
            ),
            y: roundCoord(
              Math.max(
                northDzBandMin + hubRadius + 0.05,
                Math.min(
                  northHubBandMax - hubRadius - 0.05,
                  rawNorthHubY + compactHubStagger
                )
              )
            ),
          };
          const nHubE = {
            x: roundCoord(
              Math.max(hubXMinE, Math.min(hubXMaxE, northEastCorr - eastShiftN))
            ),
            y: roundCoord(
              Math.max(
                northDzBandMin + hubRadius + 0.05,
                Math.min(
                  northHubBandMax - hubRadius - 0.05,
                  rawNorthHubY -
                    compactHubStagger +
                    (symmetry === "asymmetric" ? (rng() - 0.5) * 0.28 : 0)
                )
              )
            ),
          };

          const clampEdgeY = (
            val: number,
            bandMin: number,
            bandMax: number
          ): number =>
            roundCoord(
              Math.max(
                bandMin + corrHalfW * (compact ? 1.04 : 1.34),
                Math.min(bandMax - corrHalfW * (compact ? 1.04 : 1.34), val)
              )
            );

          const southFront = tryBuildSingleSideFrontline(
            board,
            southDzBandMin,
            southDzBandMax,
            false,
            corrHalfW,
            sapHalfW,
            hubRadius,
            true,
            true,
            sHubW,
            sHubE,
            clampEdgeY(
              baseSouthEdgeY + (rng() - 0.5) * (compact ? 0.38 : 0.34),
              southDzBandMin,
              southDzBandMax
            ),
            clampEdgeY(
              baseSouthEdgeY + (rng() - 0.5) * (compact ? 0.38 : 0.34),
              southDzBandMin,
              southDzBandMax
            ),
            southCentralApexY,
            zigAmp,
            zigSign,
            reachSegCounts,
            reachTSkews,
            ctx.envelopes,
            buildingGap,
            rng,
            southReachZigSigns
          );
          if (!southFront) continue;

          const northEdgeBase =
            symmetry === "asymmetric"
              ? compact
                ? isCompactHighBand
                  ? H - (4.12 + rng() * 0.18)
                  : H - (3.04 + rng() * 0.16)
                : isStdHighBand
                ? H - (8.46 + rng() * 0.14)
                : H - (7.44 + rng() * 0.14)
              : H - baseSouthEdgeY;
          const northFront = tryBuildSingleSideFrontline(
            board,
            northDzBandMin,
            northDzBandMax,
            true,
            corrHalfW,
            sapHalfW,
            hubRadius,
            true,
            true,
            nHubW,
            nHubE,
            clampEdgeY(
              northEdgeBase + (rng() - 0.5) * (compact ? 0.38 : 0.34),
              northDzBandMin,
              northDzBandMax
            ),
            clampEdgeY(
              northEdgeBase + (rng() - 0.5) * (compact ? 0.38 : 0.34),
              northDzBandMin,
              northDzBandMax
            ),
            northCentralApexY,
            zigAmp * (0.86 + rng() * 0.22),
            (-zigSign) as 1 | -1,
            northReachSegCounts,
            northReachTSkews,
            ctx.envelopes,
            buildingGap,
            rng,
            northReachZigSigns
          );
          if (!northFront) continue;

          const netPolys = [
            ...southFront.allPolys.map((p) => ({
              points: p.points,
              bbox: p.bbox,
            })),
            ...northFront.allPolys.map((p) => ({
              points: p.points,
              bbox: p.bbox,
            })),
          ];
          const nmlBranchEntries: Array<{
            segs: ExtrudedTrenchSegment[];
            labelPrefix: string;
            tags: string[];
          }> = [];

          const pSW = southFront.hubs
            .find((h) => h.key === "west")!
            .hub.ports.get("sap")!;
          const pSE = southFront.hubs
            .find((h) => h.key === "east")!
            .hub.ports.get("sap")!;
          const pNW = northFront.hubs
            .find((h) => h.key === "west")!
            .hub.ports.get("sap")!;
          const pNE = northFront.hubs
            .find((h) => h.key === "east")!
            .hub.ports.get("sap")!;

          if (layoutMode === "two_saps") {
            const wSap = tryBuildCrossNmlCommunicationSap(
              pSW,
              pNW,
              sapHalfW,
              (westCorridorCenter + northWestCorr) * 0.5,
              zigAmp * 0.88,
              zigSign,
              sapSegTarget,
              sapTSkew,
              board,
              1.6,
              H - 1.6,
              netPolys,
              ctx.envelopes,
              buildingGap,
              rng
            );
            if (!wSap) continue;
            nmlBranchEntries.push({
              segs: wSap,
              labelPrefix: "West Communication Sap",
              tags: ["communication_sap", "nml_trench_branch", "nml_branch_west"],
            });
            for (const s of wSap) {
              netPolys.push({ points: s.points, bbox: s.bbox });
            }

            const eSap = tryBuildCrossNmlCommunicationSap(
              pSE,
              pNE,
              sapHalfW,
              (eastCorridorCenter + northEastCorr) * 0.5,
              zigAmp * 0.88,
              (-zigSign) as 1 | -1,
              sapSegTarget,
              -sapTSkew,
              board,
              1.6,
              H - 1.6,
              netPolys,
              ctx.envelopes,
              buildingGap,
              rng
            );
            if (!eSap) continue;
            nmlBranchEntries.push({
              segs: eSap,
              labelPrefix: "East Communication Sap",
              tags: ["communication_sap", "nml_trench_branch", "nml_branch_east"],
            });
            for (const s of eSap) {
              netPolys.push({ points: s.points, bbox: s.bbox });
            }
          } else {
            const westIsCross = layoutMode === "west_sap_east_spurs";
            const mainSap = tryBuildCrossNmlCommunicationSap(
              westIsCross ? pSW : pSE,
              westIsCross ? pNW : pNE,
              sapHalfW,
              westIsCross
                ? (westCorridorCenter + northWestCorr) * 0.5
                : (eastCorridorCenter + northEastCorr) * 0.5,
              zigAmp * 0.88,
              zigSign,
              sapSegTarget,
              sapTSkew,
              board,
              1.6,
              H - 1.6,
              netPolys,
              ctx.envelopes,
              buildingGap,
              rng
            );
            if (!mainSap) continue;
            nmlBranchEntries.push({
              segs: mainSap,
              labelPrefix: "Communication Sap",
              tags: [
                "communication_sap",
                "nml_trench_branch",
                westIsCross ? "nml_branch_west" : "nml_branch_east",
              ],
            });
            for (const s of mainSap) {
              netPolys.push({ points: s.points, bbox: s.bbox });
            }

            const spurCorrS = westIsCross ? eastCorridorCenter : westCorridorCenter;
            const spurCorrN = westIsCross ? northEastCorr : northWestCorr;
            const spurPortS = westIsCross ? pSE : pSW;
            const spurPortN = westIsCross ? pNE : pNW;

            const tryAddSpurSide = (fromNorth: boolean): void => {
              if (wantSingleSpurOnCompactAsym && nmlBranchEntries.length >= 2) {
                return;
              }
              const builtSpur = tryBuildMidfieldLateralSpurFromPort(
                fromNorth ? spurPortN : spurPortS,
                fromNorth,
                sapHalfW,
                fromNorth ? spurCorrN : spurCorrS,
                board,
                dzDepth,
                netPolys,
                ctx.envelopes,
                buildingGap,
                rng
              );
              if (builtSpur) {
                nmlBranchEntries.push({
                  segs: builtSpur,
                  labelPrefix: fromNorth
                    ? "North Midfield Spur"
                    : "South Midfield Spur",
                  tags: [
                    "midfield_spur",
                    "nml_trench_branch",
                    fromNorth ? "nml_branch_spur_n" : "nml_branch_spur_s",
                  ],
                });
                for (const s of builtSpur) {
                  netPolys.push({ points: s.points, bbox: s.bbox });
                }
              }
            };

            if (preferSouthSpurFirst) {
              tryAddSpurSide(false);
              tryAddSpurSide(true);
            } else {
              tryAddSpurSide(true);
              tryAddSpurSide(false);
            }

            if (nmlBranchEntries.length < 2 && compact) {
              const standaloneSpur = tryBuildStandaloneNmlDuckboardSpurFallback(
                sapHalfW,
                westIsCross,
                board,
                dzDepth,
                netPolys,
                ctx.envelopes,
                buildingGap
              );
              if (standaloneSpur) {
                nmlBranchEntries.push({
                  segs: standaloneSpur,
                  labelPrefix: "Midfield Duckboard Spur",
                  tags: [
                    "midfield_spur",
                    "nml_trench_branch",
                    "nml_branch_standalone",
                  ],
                });
                for (const s of standaloneSpur) {
                  netPolys.push({ points: s.points, bbox: s.bbox });
                }
              }
            }

            if (nmlBranchEntries.length < 2) continue;
          }

          const allBranchSegs = nmlBranchEntries.flatMap((b) => b.segs);
          const trenchPieces: TerrainPiece[] = [
            ...southFront.allPolys.map((p) =>
              makeTrenchPiece(
                ctx,
                p.points,
                p.label,
                networkTag,
                p.isHub
                  ? ["firebay_hub", "frontline_dz_trench", topologyTag]
                  : ["frontline_dz_trench", topologyTag]
              )
            ),
            ...northFront.allPolys.map((p) =>
              makeTrenchPiece(
                ctx,
                p.points,
                p.label,
                networkTag,
                p.isHub
                  ? ["firebay_hub", "frontline_dz_trench", topologyTag]
                  : ["frontline_dz_trench", topologyTag]
              )
            ),
            ...nmlBranchEntries.flatMap((b) =>
              b.segs.map((s, idx) =>
                makeTrenchPiece(
                  ctx,
                  s.points,
                  `${b.labelPrefix} Bay ${idx + 1}`,
                  networkTag,
                  [...b.tags, topologyTag]
                )
              )
            ),
          ];
          const parapets = buildIntermittentParapetPieces(
            ctx,
            [...southFront.segments, ...northFront.segments, ...allBranchSegs],
            netPolys,
            board,
            1.58,
            H - 1.58,
            ctx.envelopes,
            buildingGap,
            0.55,
            "Frontline",
            parapetPhase
          );
          for (const p of [...trenchPieces, ...parapets]) {
            registerPlacedGroup(ctx, [p]);
          }
          return true;
        }
      }
    }
  }

  ctx.seq = savedSeq;
  if (allowBandFallback) {
    return buildConnectedFrontlineTrenchNetwork(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      !preferHighSalient,
      drawnPhase + 1,
      false
    );
  }
  return false;
}

/* ============================================================================
 * 2. `no_mans_land` & `decimated_ruins` — Anti-Clumped Multi-Segment NML Trenches
 * ========================================================================== */

function buildLocalChevronOrSapSpine(
  center: Point2D,
  rotDeg: number,
  segCount: 3 | 4,
  totalRunInches: number,
  bendDeg: number,
  style: TrenchTopologyKind
): Point2D[] {
  const segLen = totalRunInches / segCount;
  const halfAngle = ((bendDeg * Math.PI) / 180) * 0.5;
  const localRaw: Point2D[] = [{ x: 0, y: 0 }];

  for (let i = 0; i < segCount; i++) {
    let heading = 0;
    let stepLen = segLen;
    if (style === "zigzag_bayonet") {
      // Crisp alternating WWI bayonet traverses
      heading = (i % 2 === 0 ? 1 : -1) * halfAngle * 1.15;
    } else if (style === "broken_crescent_moat") {
      // Smooth concave crescent arc embracing midfield flanks
      heading =
        segCount === 3
          ? i === 0
            ? halfAngle * 1.1
            : i === 1
            ? 0
            : -halfAngle * 1.1
          : i === 0
          ? halfAngle * 1.15
          : i === 1
          ? halfAngle * 0.35
          : i === 2
          ? -halfAngle * 0.35
          : -halfAngle * 1.15;
    } else if (style === "serpentine_switchbacks") {
      // Deep S-curve serpentine switchbacks
      heading =
        segCount === 3
          ? i === 0
            ? halfAngle * 1.2
            : i === 1
            ? -halfAngle * 1.25
            : halfAngle * 0.95
          : i === 0
          ? halfAngle * 1.15
          : i === 1
          ? -halfAngle * 1.2
          : i === 2
          ? -halfAngle * 0.45
          : halfAngle * 1.1;
    } else if (style === "asymmetric_sap_bastions") {
      // Asymmetric elbow bastion with unequal forward/flank sap legs
      heading =
        i === 0
          ? halfAngle * 0.85
          : i === 1
          ? -halfAngle * 1.15
          : -halfAngle * 0.25;
      stepLen = segLen * (i === 0 ? 1.22 : i === segCount - 1 ? 0.78 : 1.0);
    } else {
      // shattered_cross: lateral spine with pronounced central dogleg offset
      heading =
        segCount === 3
          ? i === 0
            ? -halfAngle * 0.3
            : i === 1
            ? halfAngle * 1.25
            : -halfAngle * 0.3
          : i === 0
          ? -halfAngle * 0.25
          : i === 1
          ? halfAngle * 1.15
          : i === 2
          ? -halfAngle * 1.15
          : halfAngle * 0.25;
    }
    const prev = localRaw[localRaw.length - 1];
    localRaw.push({
      x: prev.x + Math.cos(heading) * stepLen,
      y: prev.y + Math.sin(heading) * stepLen,
    });
  }

  const bb = computePointsBBox(localRaw);
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  return localRaw.map((p) => {
    const lx = p.x - cx;
    const ly = p.y - cy;
    return roundPt(
      center.x + lx * cos + ly * sin,
      center.y - lx * sin + ly * cos
    );
  });
}

/**
 * Optional 3-arm chamfered Firebay Hub T-junction builder for `shattered_cross` and
 * 2-arm angled elbow bastion builder for `asymmetric_sap_bastions` in open NML pockets.
 * Returns null if geometry is too tight so caller seamlessly falls back to spline extrusion.
 */
function tryBuildHubBranchedStandaloneTrench(
  center: Point2D,
  rotDeg: number,
  corrHalfW: number,
  style: "shattered_cross" | "asymmetric_sap_bastions",
  board: BoardConfig,
  yMin: number,
  yMax: number,
  envelopes: readonly PlacedFootprintEnvelope[],
  bldgGap: number,
  waterGap: number,
  otherGap: number
): {
  hubPoints: Point2D[];
  hubBBox: BBox2D;
  armSegs: ExtrudedTrenchSegment[];
} | null {
  const hubRadius = roundCoord(Math.max(1.62, corrHalfW * 1.32));
  const rad = (rotDeg * Math.PI) / 180;
  const portSpecs: FirebayHubSpec[] =
    style === "shattered_cross"
      ? [
          { id: "a", angleRad: rad, halfWidth: corrHalfW },
          { id: "b", angleRad: rad + Math.PI, halfWidth: corrHalfW },
          { id: "c", angleRad: rad + Math.PI * 0.5, halfWidth: roundCoord(corrHalfW * 0.96) },
        ]
      : [
          { id: "a", angleRad: rad, halfWidth: corrHalfW },
          { id: "b", angleRad: rad + (125 * Math.PI) / 180, halfWidth: corrHalfW },
        ];
  const hub = buildFirebayHubPolygon(center, hubRadius, portSpecs);
  if (!hub) return null;
  if (
    !isPolyValidAgainstBoardAndEnvelopes(
      hub.points,
      hub.bbox,
      board,
      yMin,
      yMax,
      false,
      envelopes,
      bldgGap,
      waterGap,
      otherGap
    )
  ) {
    return null;
  }

  const armLengths: Record<string, number> =
    style === "shattered_cross"
      ? { a: 2.35, b: 2.35, c: 2.15 }
      : { a: 3.15, b: 2.25 };
  const armSegs: ExtrudedTrenchSegment[] = [];

  for (const ps of portSpecs) {
    const port = hub.ports.get(ps.id)!;
    const armLen = armLengths[ps.id] ?? 2.3;
    const tip = roundPt(
      port.mid.x + port.outDir.x * armLen,
      port.mid.y + port.outDir.y * armLen
    );
    const extruded = extrudeMiteredTrenchSpine(
      [port.mid, tip],
      ps.halfWidth,
      { kind: "port", left: port.left, right: port.right },
      { kind: "chamfer_tip" },
      6.0
    );
    if (!extruded || extruded.length === 0) return null;
    for (const seg of extruded) {
      if (
        !isPolyValidAgainstBoardAndEnvelopes(
          seg.points,
          seg.bbox,
          board,
          yMin,
          yMax,
          false,
          envelopes,
          bldgGap,
          waterGap,
          otherGap
        )
      ) {
        return null;
      }
      if (
        bboxesOverlap(seg.bbox, hub.bbox, -1e-4) &&
        polygonsInteriorOverlap(seg.points, hub.points, seg.bbox, hub.bbox)
      ) {
        return null;
      }
      if (
        armSegs.some(
          (prev) =>
            bboxesOverlap(seg.bbox, prev.bbox, 0.25) &&
            isPolygonGapBelow(seg.points, prev.points, 0.25, seg.bbox, prev.bbox)
        )
      ) {
        return null;
      }
      armSegs.push(seg);
    }
  }

  return {
    hubPoints: hub.points,
    hubBBox: hub.bbox,
    armSegs,
  };
}

function collectExistingStandaloneNmlTrenchCentroids(
  terrain: readonly TerrainPiece[]
): Point2D[] {
  const byNet = new Map<string, TerrainPiece[]>();
  for (const p of terrain) {
    if (!p.tags.includes("trench")) continue;
    if (p.tags.includes("frontline_dz_trench")) continue;
    const netTag = p.tags.find((t) => t.startsWith("trench_net_"));
    if (!netTag || netTag === "trench_net_1" && p.tags.includes("communication_sap")) {
      continue;
    }
    const arr = byNet.get(netTag) ?? [];
    arr.push(p);
    byNet.set(netTag, arr);
  }
  return [...byNet.values()].map((parts) => computeTerrainPiecesCentroid(parts));
}

/**
 * Places anti-clumped `3–4`-segment bent chevron / zig-zag duckboard NML trenches (`>= 2.5"` wide,
 * chamfered ends, enemy-facing sandbag parapets), strictly enforcing:
 *  - `>= 8.0"` (`>= 8.2"`) actual centroid separation between all standalone NML trenches
 *  - Whenever `>= 2` NML trenches exist, at least `1` sits in South NML (`centroid.y < H/2`)
 *    and at least `1` sits in North NML (`centroid.y > H/2`), using independent organic shapes
 *    and X-offsets in `asymmetric` mode!
 */
export function placeBentChevronEntrenchments(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  targetGroups = 1,
  opts?: { relaxParapets?: boolean; minBuildingGap?: number }
): number {
  if (targetGroups <= 0) return 0;
  const W = board.width;
  const H = board.height;
  const halfH = H * 0.5;
  const dzMargin = archetype === "decimated_ruins" ? 0.95 : 0.84;
  const dzClearYMin = dzDepth + dzMargin;
  const dzClearYMax = H - dzDepth - dzMargin;
  if (dzClearYMax - dzClearYMin < 6.0) return 0;

  const MIN_TRENCH_CENTROID_SEP = 8.22;
  const existingCentroids = collectExistingStandaloneNmlTrenchCentroids(
    ctx.terrain
  );
  let hasSouthNml = existingCentroids.some((c) => c.y < halfH - 0.25);
  let hasNorthNml = existingCentroids.some((c) => c.y > halfH + 0.25);

  const southCandidates: Point2D[] = [];
  const northCandidates: Point2D[] = [];

  for (let gy = dzClearYMin + 1.45; gy <= halfH - 1.35 + 1e-3; gy += 1.75) {
    for (let gx = 4.5; gx <= W - 4.5 + 1e-3; gx += 2.15) {
      const insideEnv = ctx.envelopes.some(
        (env) =>
          gx >= env.bbox.minX - 0.85 &&
          gx <= env.bbox.maxX + 0.85 &&
          gy >= env.bbox.minY - 0.85 &&
          gy <= env.bbox.maxY + 0.85
      );
      if (!insideEnv) {
        southCandidates.push(
          roundPt(
            Math.max(4.3, Math.min(W - 4.3, gx + (rng() - 0.5) * 0.85)),
            Math.max(
              dzClearYMin + 1.35,
              Math.min(halfH - 1.35, gy + (rng() - 0.5) * 0.55)
            )
          )
        );
      }
    }
  }
  for (let gy = halfH + 1.35; gy <= dzClearYMax - 1.45 + 1e-3; gy += 1.75) {
    for (let gx = 4.5; gx <= W - 4.5 + 1e-3; gx += 2.15) {
      const insideEnv = ctx.envelopes.some(
        (env) =>
          gx >= env.bbox.minX - 0.85 &&
          gx <= env.bbox.maxX + 0.85 &&
          gy >= env.bbox.minY - 0.85 &&
          gy <= env.bbox.maxY + 0.85
      );
      if (!insideEnv) {
        northCandidates.push(
          roundPt(
            Math.max(4.3, Math.min(W - 4.3, gx + (rng() - 0.5) * 0.85)),
            Math.max(
              halfH + 1.35,
              Math.min(dzClearYMax - 1.35, gy + (rng() - 0.5) * 0.55)
            )
          )
        );
      }
    }
  }
  shuffleInPlace(southCandidates, rng);
  shuffleInPlace(northCandidates, rng);

  let netCounter =
    ctx.terrain.filter((p) => p.tags.some((t) => t.startsWith("trench_net_")))
      .length + 1;
  let placedGroups = 0;

  const isCentroidFarEnough = (
    c: Point2D,
    extraList: readonly Point2D[] = []
  ): boolean =>
    existingCentroids.every((ex) => distance2D(ex, c) >= MIN_TRENCH_CENTROID_SEP) &&
    extraList.every((ex) => distance2D(ex, c) >= MIN_TRENCH_CENTROID_SEP);

  const hasWatercourseOnBoard =
    W < 44 && ctx.terrain.some((p) => p.tags.includes("watercourse"));
  if (hasWatercourseOnBoard || (opts?.minBuildingGap ?? 0) >= 1.0) {
    const gxStep = (opts?.minBuildingGap ?? 0) >= 1.0 ? 0.9 : 1.6;
    const gyStep = (opts?.minBuildingGap ?? 0) >= 1.0 ? 1.15 : 1.2;
    for (let gy = dzClearYMin + 1.05; gy <= halfH - 1.05 + 1e-3; gy += gyStep) {
      for (let gx = 3.8; gx <= W - 3.8 + 1e-3; gx += gxStep) {
        southCandidates.push(roundPt(gx, gy));
      }
    }
    for (let gy = halfH + 1.05; gy <= dzClearYMax - 1.05 + 1e-3; gy += gyStep) {
      for (let gx = 3.8; gx <= W - 3.8 + 1e-3; gx += gxStep) {
        northCandidates.push(roundPt(gx, gy));
      }
    }
  }
  const minBldgGapFloor = opts?.minBuildingGap ?? 0;
  const sizePasses = [
    {
      kind: "primary" as const,
      bldgGap: Math.max(1.06, minBldgGapFloor),
      waterGap: 0.78,
      otherGap: 0.36,
    },
    {
      kind: "compact" as const,
      bldgGap: Math.max(1.02, minBldgGapFloor),
      waterGap: 0.62,
      otherGap: 0.32,
    },
    {
      kind: "urban_fit" as const,
      bldgGap: Math.max(1.0, minBldgGapFloor),
      waterGap: 0.52,
      otherGap: 0.28,
    },
    ...(hasWatercourseOnBoard
      ? [
          {
            kind: "watercourse_fit" as const,
            bldgGap: Math.max(0.24, minBldgGapFloor),
            waterGap: 0.16,
            otherGap: 0.16,
          },
        ]
      : []),
  ];

  // Asymmetric mode: place `targetGroups` independent individual NML trenches,
  // guaranteeing South NML + North NML split with distinct X-offsets & varied topologies!
  if (symmetry === "asymmetric") {
    const startSouthFirst = rng() < 0.5;
    let lastPlacedX: number | null = null;
    let lastStyle: TrenchTopologyKind | null = null;

    for (let slot = 0; slot < targetGroups; slot++) {
      let requiredHalf: "south" | "north" | "either" = "either";
      if (!hasSouthNml && (!hasNorthNml ? (slot === 0 ? startSouthFirst : !startSouthFirst) : true)) {
        requiredHalf = "south";
      } else if (!hasNorthNml) {
        requiredHalf = "north";
      } else {
        requiredHalf = (slot + (startSouthFirst ? 0 : 1)) % 2 === 0 ? "south" : "north";
      }

      const orderedPools =
        requiredHalf === "south"
          ? [southCandidates]
          : requiredHalf === "north"
          ? [northCandidates]
          : slot % 2 === 0
          ? [southCandidates, northCandidates]
          : [northCandidates, southCandidates];

      let placedThisSlot = false;
      for (const pass of sizePasses) {
        if (placedThisSlot) break;
        for (const pool of orderedPools) {
          if (placedThisSlot) break;
          // Sort copy so opposite X-flank from previous trench is tried first in asymmetric mode!
          const sortedPool =
            lastPlacedX !== null
              ? [...pool].sort(
                  (a, b) =>
                    Math.abs(b.x - lastPlacedX!) - Math.abs(a.x - lastPlacedX!)
                )
              : pool;

          for (const center of sortedPool) {
            if (!isCentroidFarEnough(center)) continue;

            const segCount: 3 | 4 =
              pass.kind === "watercourse_fit" ||
              pass.kind === "urban_fit" ||
              pass.kind === "compact"
                ? 3
                : rng() < 0.55
                ? 3
                : 4;
            const baseRun =
              pass.kind === "watercourse_fit"
                ? 4.25 + rng() * 0.45
                : pass.kind === "urban_fit"
                ? minBldgGapFloor >= 1.0
                  ? 4.35 + rng() * 0.45
                  : 4.95 + rng() * 0.45
                : pass.kind === "compact"
                ? 6.85 + rng() * 0.6
                : archetype === "decimated_ruins"
                ? 7.1 + rng() * 1.8
                : 7.4 + rng() * 2.7;
            const minSegRun =
              pass.kind === "watercourse_fit"
                ? 1.38
                : pass.kind === "urban_fit"
                ? minBldgGapFloor >= 1.0
                  ? 1.4
                  : 1.55
                : 1.95;
            const totalRun = Math.max(segCount * minSegRun, Math.min(10.5, baseRun));
            const corrHalfW =
              pass.kind === "watercourse_fit" || pass.kind === "urban_fit"
                ? minBldgGapFloor >= 1.0
                  ? 1.2
                  : 1.26
                : pass.kind === "compact"
                ? 1.3
                : roundCoord(1.31 + rng() * 0.12);
            const bendDeg =
              pass.kind === "urban_fit" ? 26 : 28 + rng() * 18;
            const styleCandidates = TRENCH_TOPOLOGY_KINDS.filter(
              (k) => k !== lastStyle
            );
            const style: TrenchTopologyKind =
              styleCandidates[Math.floor(rng() * styleCandidates.length)];
            const topoTag = `trench_topo_${style}`;
            const rotChoices =
              pass.kind !== "primary"
                ? [0, 90, -90, -22, 22, 180, 158, -158]
                : shuffleInPlace(
                    [-32, -16, 0, 16, 32, 148, 180, 212],
                    rng
                  ).slice(0, 5);

            for (const rotDeg of rotChoices) {
              const savedSeq = ctx.seq;
              let segs: ExtrudedTrenchSegment[] | null = null;
              let hubPolyForPieces: { points: Point2D[]; bbox: BBox2D } | null = null;

              if (
                pass.kind === "primary" &&
                (style === "shattered_cross" || style === "asymmetric_sap_bastions")
              ) {
                const hubBuilt = tryBuildHubBranchedStandaloneTrench(
                  center,
                  rotDeg,
                  corrHalfW,
                  style,
                  board,
                  dzClearYMin,
                  dzClearYMax,
                  ctx.envelopes,
                  pass.bldgGap,
                  pass.waterGap,
                  pass.otherGap
                );
                if (hubBuilt) {
                  segs = hubBuilt.armSegs;
                  hubPolyForPieces = {
                    points: hubBuilt.hubPoints,
                    bbox: hubBuilt.hubBBox,
                  };
                }
              }

              if (!segs) {
                const spine = buildLocalChevronOrSapSpine(
                  center,
                  rotDeg,
                  segCount,
                  totalRun,
                  bendDeg,
                  style
                );
                segs = extrudeMiteredTrenchSpine(
                  spine,
                  corrHalfW,
                  { kind: "chamfer_tip" },
                  { kind: "chamfer_tip" }
                );
                if (!segs) continue;

                if (
                  !segs.every((s) =>
                    isPolyValidAgainstBoardAndEnvelopes(
                      s.points,
                      s.bbox,
                      board,
                      dzClearYMin,
                      dzClearYMax,
                      false,
                      ctx.envelopes,
                      pass.bldgGap,
                      pass.waterGap,
                      pass.otherGap
                    )
                  )
                ) {
                  continue;
                }
              }

              const netTag = `trench_net_${++netCounter}`;
              const trenchPieces: TerrainPiece[] = [
                ...(hubPolyForPieces
                  ? [
                      makeTrenchPiece(
                        ctx,
                        hubPolyForPieces.points,
                        `Sap Entrenchment ${existingCentroids.length + 1} Hub`,
                        netTag,
                        ["firebay_hub", "chevron_entrenchment", "standalone_nml_trench", topoTag]
                      ),
                    ]
                  : []),
                ...segs.map((s, idx) =>
                  makeTrenchPiece(
                    ctx,
                    s.points,
                    `Sap Entrenchment ${existingCentroids.length + 1} Bay ${
                      idx + 1
                    }`,
                    netTag,
                    ["chevron_entrenchment", "standalone_nml_trench", topoTag]
                  )
                ),
              ];
              const actualCentroid = computeTerrainPiecesCentroid(trenchPieces);
              if (
                (requiredHalf === "south" && actualCentroid.y >= halfH - 0.15) ||
                (requiredHalf === "north" && actualCentroid.y <= halfH + 0.15) ||
                !isCentroidFarEnough(actualCentroid)
              ) {
                ctx.seq = savedSeq;
                continue;
              }

              const allTrenchPolys = [
                ...(hubPolyForPieces ? [hubPolyForPieces] : []),
                ...segs.map((s) => ({ points: s.points, bbox: s.bbox })),
              ];
              const parapets = opts?.relaxParapets
                ? []
                : buildIntermittentParapetPieces(
                    ctx,
                    segs,
                    allTrenchPolys,
                    board,
                    dzClearYMin,
                    dzClearYMax,
                    ctx.envelopes,
                    pass.bldgGap,
                    pass.waterGap,
                    `Entrenchment ${existingCentroids.length + 1}`,
                    slot % 2
                  );

              for (const p of [...trenchPieces, ...parapets]) {
                registerPlacedGroup(ctx, [p]);
              }
              existingCentroids.push(actualCentroid);
              if (actualCentroid.y < halfH) hasSouthNml = true;
              if (actualCentroid.y > halfH) hasNorthNml = true;
              lastPlacedX = actualCentroid.x;
              lastStyle = style;
              placedGroups += 1;
              placedThisSlot = true;
              break;
            }
            if (placedThisSlot) break;
          }
        }
      }
    }
    return placedGroups;
  }

  // `rotational_180` & `quasi_symmetric`: each placed pair adds 1 South NML trench + 1 North NML trench (>= 8.22" apart!)
  for (const pass of sizePasses) {
    if (placedGroups >= targetGroups) break;
    for (const center of southCandidates) {
      if (placedGroups >= targetGroups) break;
      // Ensure 180° mirror will also be >= 8.22" from `center` (`2 * hypot(cx - W/2, cy - H/2) >= 8.5"`)
      if (Math.hypot(center.x - W * 0.5, center.y - halfH) < 4.35) continue;
      if (!isCentroidFarEnough(center)) continue;

      const segCount: 3 | 4 =
        pass.kind !== "primary" ? 3 : rng() < 0.58 ? 3 : 4;
      const baseRun =
        pass.kind === "watercourse_fit"
          ? 4.25 + rng() * 0.45
          : pass.kind === "urban_fit"
          ? minBldgGapFloor >= 1.0
            ? 4.35 + rng() * 0.45
            : 4.95 + rng() * 0.45
          : pass.kind === "compact"
          ? 6.9
          : archetype === "decimated_ruins"
          ? 7.15 + rng() * 1.8
          : 7.4 + rng() * 2.7;
      const minSegRun =
        pass.kind === "watercourse_fit"
          ? 1.38
          : pass.kind === "urban_fit"
          ? minBldgGapFloor >= 1.0
            ? 1.4
            : 1.55
          : 1.95;
      const totalRun = Math.max(segCount * minSegRun, Math.min(10.5, baseRun));
      const corrHalfW =
        pass.kind === "watercourse_fit" || pass.kind === "urban_fit"
          ? minBldgGapFloor >= 1.0
            ? 1.2
            : 1.26
          : pass.kind === "compact"
          ? 1.31
          : roundCoord(1.32 + rng() * 0.12);
      const bendDeg = pass.kind !== "primary" ? 32 : 30 + rng() * 16;
      const style: TrenchTopologyKind =
        TRENCH_TOPOLOGY_KINDS[Math.floor(rng() * TRENCH_TOPOLOGY_KINDS.length)];
      const topoTag = `trench_topo_${style}`;
      const rotChoices =
        pass.kind === "watercourse_fit" || pass.kind === "urban_fit"
          ? shuffleInPlace([0, 90, -24, 24, 180, -90], rng)
          : pass.kind !== "primary"
          ? shuffleInPlace([0, -24, 24, 180], rng)
          : shuffleInPlace([-28, -14, 0, 14, 28, 152, 180, 208], rng).slice(
              0,
              4
            );

      for (const rotDeg of rotChoices) {
        const savedSeq = ctx.seq;
        let segs: ExtrudedTrenchSegment[] | null = null;
        let hubPolyForPieces: { points: Point2D[]; bbox: BBox2D } | null = null;

        if (
          pass.kind === "primary" &&
          (style === "shattered_cross" || style === "asymmetric_sap_bastions")
        ) {
          const hubBuilt = tryBuildHubBranchedStandaloneTrench(
            center,
            rotDeg,
            corrHalfW,
            style,
            board,
            dzClearYMin,
            halfH - 0.35,
            ctx.envelopes,
            pass.bldgGap,
            pass.waterGap,
            pass.otherGap
          );
          if (hubBuilt) {
            segs = hubBuilt.armSegs;
            hubPolyForPieces = {
              points: hubBuilt.hubPoints,
              bbox: hubBuilt.hubBBox,
            };
          }
        }

        if (!segs) {
          const spine = buildLocalChevronOrSapSpine(
            center,
            rotDeg,
            segCount,
            totalRun,
            bendDeg,
            style
          );
          segs = extrudeMiteredTrenchSpine(
            spine,
            corrHalfW,
            { kind: "chamfer_tip" },
            { kind: "chamfer_tip" }
          );
          if (!segs) continue;

          if (
            !segs.every((s) =>
              isPolyValidAgainstBoardAndEnvelopes(
                s.points,
                s.bbox,
                board,
                dzClearYMin,
                halfH - 0.35,
                false,
                ctx.envelopes,
                pass.bldgGap,
                pass.waterGap,
                pass.otherGap
              )
            )
          ) {
            continue;
          }
        }

        const southNetTag = `trench_net_${++netCounter}`;
        const southPolys = [
          ...(hubPolyForPieces ? [hubPolyForPieces] : []),
          ...segs.map((s) => ({
            points: s.points,
            bbox: s.bbox,
          })),
        ];
        const southTrenchPieces: TerrainPiece[] = [
          ...(hubPolyForPieces
            ? [
                makeTrenchPiece(
                  ctx,
                  hubPolyForPieces.points,
                  `Sap Entrenchment ${placedGroups + 1} Hub A`,
                  southNetTag,
                  ["firebay_hub", "chevron_entrenchment", "standalone_nml_trench", topoTag]
                ),
              ]
            : []),
          ...segs.map((s, idx) =>
            makeTrenchPiece(
              ctx,
              s.points,
              `Sap Entrenchment ${placedGroups + 1} Bay ${idx + 1} A`,
              southNetTag,
              ["chevron_entrenchment", "standalone_nml_trench", topoTag]
            )
          ),
        ];
        const southCentroid = computeTerrainPiecesCentroid(southTrenchPieces);
        if (
          southCentroid.y >= halfH - 0.25 ||
          !isCentroidFarEnough(southCentroid)
        ) {
          ctx.seq = savedSeq;
          continue;
        }

        const southParapets = opts?.relaxParapets
          ? []
          : buildIntermittentParapetPieces(
              ctx,
              segs,
              southPolys,
              board,
              dzClearYMin,
              dzClearYMax,
              ctx.envelopes,
              pass.bldgGap,
              pass.waterGap,
              `Entrenchment ${placedGroups + 1}`,
              0
            );

        if (symmetry === "rotational_180") {
          const northNetTag = `trench_net_${++netCounter}`;
          const northTrenchPieces = southTrenchPieces.map((sp) => {
            const mp = mirror180Pieces(ctx, [sp], board, "B")[0];
            mp.tags = mp.tags.map((t) =>
              t === southNetTag ? northNetTag : t
            );
            return mp;
          });
          const northCentroid = computeTerrainPiecesCentroid(northTrenchPieces);
          if (
            northCentroid.y <= halfH + 0.25 ||
            !isCentroidFarEnough(northCentroid, [southCentroid])
          ) {
            ctx.seq = savedSeq;
            continue;
          }

          const northParapets = southParapets.map(
            (sp) => mirror180Pieces(ctx, [sp], board, "B")[0]
          );
          const allSouth = [...southTrenchPieces, ...southParapets];
          const allNorth = [...northTrenchPieces, ...northParapets];
          const southBoxes = allSouth.map((p) => computePointsBBox(p.points));

          const northClean = allNorth.every((np) => {
            const npBB = computePointsBBox(np.points);
            if (
              !isPolyValidAgainstBoardAndEnvelopes(
                np.points,
                npBB,
                board,
                halfH + 0.35,
                dzClearYMax,
                false,
                ctx.envelopes,
                pass.bldgGap,
                pass.waterGap,
                pass.otherGap
              )
            ) {
              return false;
            }
            return !allSouth.some(
              (sp, si) =>
                bboxesOverlap(npBB, southBoxes[si], pass.otherGap) &&
                isPolygonGapBelow(
                  np.points,
                  sp.points,
                  pass.otherGap,
                  npBB,
                  southBoxes[si]
                )
            );
          });
          if (!northClean) {
            ctx.seq = savedSeq;
            continue;
          }

          for (const p of [...allSouth, ...allNorth]) {
            registerPlacedGroup(ctx, [p]);
          }
          existingCentroids.push(southCentroid, northCentroid);
          placedGroups += 1;
          break;
        }

        // `quasi_symmetric`: paired North NML trench with organic shape variation & >= 8.22" centroid separation
        const allSouth = [...southTrenchPieces, ...southParapets];
        const southBoxes = allSouth.map((p) => computePointsBBox(p.points));
        let committedQuasi = false;

        const northTryCenters = [
          roundPt(
            Math.max(4.3, Math.min(W - 4.3, W - center.x + (rng() - 0.5) * 1.4)),
            Math.max(
              halfH + 1.35,
              Math.min(dzClearYMax - 1.35, H - center.y + (rng() - 0.5) * 1.0)
            )
          ),
          roundPt(W - center.x, H - center.y),
          ...northCandidates.slice(0, 12),
        ];

        for (const nCenter of northTryCenters) {
          if (!isCentroidFarEnough(nCenter, [southCentroid])) continue;
          const seqNorth = ctx.seq;
          const northStylePool = TRENCH_TOPOLOGY_KINDS.filter((k) => k !== style);
          const northStyle: TrenchTopologyKind =
            northStylePool[Math.floor(rng() * northStylePool.length)];
          const northTopoTag = `trench_topo_${northStyle}`;
          const nSpine = buildLocalChevronOrSapSpine(
            nCenter,
            rotDeg + 180,
            segCount,
            totalRun,
            bendDeg,
            northStyle
          );
          const nSegs = extrudeMiteredTrenchSpine(
            nSpine,
            corrHalfW,
            { kind: "chamfer_tip" },
            { kind: "chamfer_tip" }
          );
          if (!nSegs) continue;

          const nValid = nSegs.every(
            (ns) =>
              isPolyValidAgainstBoardAndEnvelopes(
                ns.points,
                ns.bbox,
                board,
                halfH + 0.35,
                dzClearYMax,
                false,
                ctx.envelopes,
                pass.bldgGap,
                pass.waterGap,
                pass.otherGap
              ) &&
              !allSouth.some(
                (sp, si) =>
                  bboxesOverlap(ns.bbox, southBoxes[si], pass.otherGap) &&
                  isPolygonGapBelow(
                    ns.points,
                    sp.points,
                    pass.otherGap,
                    ns.bbox,
                    southBoxes[si]
                  )
              )
          );
          if (!nValid) {
            ctx.seq = seqNorth;
            continue;
          }

          const northNetTag = `trench_net_${++netCounter}`;
          const nPolys = nSegs.map((s) => ({
            points: s.points,
            bbox: s.bbox,
          }));
          const nTrenchPieces = nSegs.map((s, idx) =>
            makeTrenchPiece(
              ctx,
              s.points,
              `Sap Entrenchment ${placedGroups + 1} Bay ${idx + 1} B`,
              northNetTag,
              ["chevron_entrenchment", "standalone_nml_trench", northTopoTag]
            )
          );
          const northCentroid = computeTerrainPiecesCentroid(nTrenchPieces);
          if (
            northCentroid.y <= halfH + 0.25 ||
            !isCentroidFarEnough(northCentroid, [southCentroid])
          ) {
            ctx.seq = seqNorth;
            continue;
          }

          const nParapets = opts?.relaxParapets
            ? []
            : buildIntermittentParapetPieces(
                ctx,
                nSegs,
                [...nPolys, ...southPolys],
                board,
                dzClearYMin,
                dzClearYMax,
                ctx.envelopes,
                pass.bldgGap,
                pass.waterGap,
                `Entrenchment ${placedGroups + 1} B`,
                1
              ).filter((np) => {
                const npBB = computePointsBBox(np.points);
                return !allSouth.some(
                  (sp, si) =>
                    bboxesOverlap(npBB, southBoxes[si], 0.3) &&
                    isPolygonGapBelow(
                      np.points,
                      sp.points,
                      0.3,
                      npBB,
                      southBoxes[si]
                    )
                );
              });

          for (const p of [...allSouth, ...nTrenchPieces, ...nParapets]) {
            registerPlacedGroup(ctx, [p]);
          }
          existingCentroids.push(southCentroid, northCentroid);
          placedGroups += 1;
          committedQuasi = true;
          break;
        }

        if (committedQuasi) break;
        ctx.seq = savedSeq;
      }
    }
  }
  return placedGroups;
}

/* ============================================================================
 * 3. Scenario IX (*Fields of Glory*, Rulebook p. 93) — Trench Raider Sections
 * ========================================================================== */

export interface TrenchRaiderSectionInfo {
  sectionId: string;
  /** "south_band" = y in [dzDepth, dzDepth + 8] (6..14 on 36x36); "north_band" = y in [H - dzDepth - 8, H - dzDepth] (22..30 on 36x36). */
  band: "south_band" | "north_band";
  lengthInches: number;
  minY: number;
  maxY: number;
  pieceIds: string[];
}

/**
 * Lists all Trench Raider eligible trench sections (`>= 6.0"` long and wholly within `8.0"`
 * of either the South DZ (`y in [dzDepth, dzDepth + 8]`) or the North DZ
 * (`y in [boardHeight - dzDepth - 8, boardHeight - dzDepth]`), Rulebook p. 93).
 */
export function listTrenchRaiderEligibleSections(
  terrain: readonly TerrainPiece[],
  dzDepth: number,
  boardHeight = 36
): TrenchRaiderSectionInfo[] {
  const southMinY = dzDepth - 1e-2;
  const southMaxY = dzDepth + 8.0 + 1e-2;
  const northMinY = boardHeight - dzDepth - 8.0 - 1e-2;
  const northMaxY = boardHeight - dzDepth + 1e-2;

  const trenchPieces = terrain.filter(
    (p) => p.tags.includes("trench") && p.floorZ < -0.5 && p.points.length >= 3
  );
  if (trenchPieces.length === 0) return [];

  const analyzeBand = (
    band: "south_band" | "north_band",
    loY: number,
    hiY: number
  ): TrenchRaiderSectionInfo[] => {
    const inBand = trenchPieces.filter((p) => {
      const bb = computePointsBBox(p.points);
      return bb.minY >= loY && bb.maxY <= hiY;
    });
    if (inBand.length === 0) return [];

    // Group by explicit `trench_section_*` tag if present, otherwise by connected adjacency (<= 0.15" gap)
    const visited = new Set<number>();
    const results: TrenchRaiderSectionInfo[] = [];

    for (let i = 0; i < inBand.length; i++) {
      if (visited.has(i)) continue;
      const compIndices: number[] = [i];
      visited.add(i);
      const explicitTag = inBand[i].tags.find((t) =>
        t.startsWith("trench_section_")
      );

      let head = 0;
      while (head < compIndices.length) {
        const cur = inBand[compIndices[head++]];
        const curBB = computePointsBBox(cur.points);
        for (let j = 0; j < inBand.length; j++) {
          if (visited.has(j)) continue;
          const cand = inBand[j];
          const candTag = cand.tags.find((t) =>
            t.startsWith("trench_section_")
          );
          if (explicitTag && candTag && explicitTag !== candTag) continue;
          const candBB = computePointsBBox(cand.points);
          if (
            bboxesOverlap(curBB, candBB, 0.16) &&
            isPolygonGapBelow(cur.points, cand.points, 0.16, curBB, candBB)
          ) {
            visited.add(j);
            compIndices.push(j);
          }
        }
      }

      const compPieces = compIndices.map((idx) => inBand[idx]);
      const allPts = compPieces.flatMap((p) => p.points);
      const bb = computePointsBBox(allPts);
      // Compute true connected length via max pairwise vertex chord + segment-area / width check
      let maxChord = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
      for (let a = 0; a < allPts.length; a++) {
        for (let b = a + 1; b < allPts.length; b++) {
          const d = distance2D(allPts[a], allPts[b]);
          if (d > maxChord) maxChord = d;
        }
      }
      // Also estimate centerline run length from total area / nominal width (2.5")
      const totalArea = compPieces.reduce(
        (acc, p) => acc + Math.abs(polygonSignedArea(p.points)),
        0
      );
      const areaRunLen = totalArea / 2.6;
      const lengthInches = roundCoord(Math.max(maxChord - 1.2, areaRunLen));

      if (lengthInches >= 6.0 - 1e-2) {
        const tagId =
          compPieces
            .flatMap((p) => p.tags)
            .find((t) => t.startsWith("trench_section_")) ??
          `trench_section_${band}_${results.length + 1}`;
        results.push({
          sectionId: tagId,
          band,
          lengthInches,
          minY: roundCoord(bb.minY),
          maxY: roundCoord(bb.maxY),
          pieceIds: compPieces.map((p) => p.id),
        });
      }
    }

    return results;
  };

  return [
    ...analyzeBand("south_band", southMinY, southMaxY),
    ...analyzeBand("north_band", northMinY, northMaxY),
  ];
}

/**
 * Guarantees at least one `>= 6.0"` long connected Trench Raider section wholly within
 * `y in [dzDepth, dzDepth + 8]` (`[6, 14]` on 36x36) AND at least one wholly within
 * `y in [H - dzDepth - 8, H - dzDepth]` (`[22, 30]` on 36x36) for Scenario IX *Fields of Glory*.
 */
export function placeFieldsOfGloryTrenchRaiderSections(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number
): { southCount: number; northCount: number } {
  const W = board.width;
  const H = board.height;
  const existing = listTrenchRaiderEligibleSections(ctx.terrain, dzDepth, H);
  let southCount = existing.filter((s) => s.band === "south_band").length;
  let northCount = existing.filter((s) => s.band === "north_band").length;
  if (southCount >= 1 && northCount >= 1) {
    return { southCount, northCount };
  }

  const halfW = 1.25; // 2.5" wide trench section
  const buildSectionInBand = (
    band: "south_band" | "north_band",
    sectionTag: string,
    netTag: string,
    preferX?: number
  ): TerrainPiece[] | null => {
    const loY = band === "south_band" ? dzDepth + 0.35 : H - dzDepth - 7.65;
    const hiY = band === "south_band" ? dzDepth + 7.65 : H - dzDepth - 0.35;
    const midYBase = (loY + hiY) * 0.5;
    const xCenters = preferX !== undefined
      ? [preferX, W * 0.5, W * 0.32, W * 0.68, W * 0.24, W * 0.76]
      : shuffleInPlace([W * 0.5, W * 0.33, W * 0.67, W * 0.26, W * 0.74], rng);
    const yTries = [midYBase, midYBase - 1.1, midYBase + 1.1, midYBase - 1.8, midYBase + 1.8];
    const runLenTries = [7.6, 7.0, 6.6];

    for (const runLen of runLenTries) {
      for (const cy of yTries) {
        if (cy - 1.75 < loY || cy + 1.75 > hiY) continue;
        for (const cx of xCenters) {
          if (cx - runLen * 0.5 - 0.8 < 2.2 || cx + runLen * 0.5 + 0.8 > W - 2.2) {
            continue;
          }
          const savedSeq = ctx.seq;
          const zigSign: 1 | -1 = rng() < 0.5 ? 1 : -1;
          const spine: Point2D[] = [
            roundPt(cx - runLen * 0.5, cy - zigSign * 0.38),
            roundPt(cx - runLen * 0.16, cy + zigSign * 0.42),
            roundPt(cx + runLen * 0.18, cy - zigSign * 0.42),
            roundPt(cx + runLen * 0.5, cy + zigSign * 0.38),
          ];
          const extruded = extrudeMiteredTrenchSpine(
            spine,
            halfW,
            { kind: "chamfer_tip" },
            { kind: "chamfer_tip" },
            8.0
          );
          if (!extruded) continue;
          const valid = extruded.every((seg) =>
            isPolyValidAgainstBoardAndEnvelopes(
              seg.points,
              seg.bbox,
              board,
              loY,
              hiY,
              false,
              ctx.envelopes,
              0.45,
              0.55,
              0.38
            )
          );
          if (!valid) {
            ctx.seq = savedSeq;
            continue;
          }
          const pieces = extruded.map((seg, idx) =>
            makeTrenchPiece(
              ctx,
              seg.points,
              `${band === "south_band" ? "South" : "North"} Raider Trench Bay ${idx + 1}`,
              netTag,
              ["trench_raider_section", sectionTag]
            )
          );
          return pieces;
        }
      }
    }
    return null;
  };

  if (southCount < 1 && northCount < 1 && symmetry === "rotational_180") {
    const southPieces = buildSectionInBand(
      "south_band",
      "trench_section_south_1",
      "trench_net_raider_s"
    );
    if (southPieces) {
      const northPieces = mirror180Pieces(ctx, southPieces, board, "B").map(
        (p) => ({
          ...p,
          tags: [
            ...p.tags.filter(
              (t) =>
                t !== "trench_section_south_1" && t !== "trench_net_raider_s"
            ),
            "trench_section_north_1",
            "trench_net_raider_n",
          ],
        })
      );
      const northValid = northPieces.every((np) =>
        isPolyValidAgainstBoardAndEnvelopes(
          np.points,
          computePointsBBox(np.points),
          board,
          H - dzDepth - 7.9,
          H - dzDepth - 0.1,
          false,
          ctx.envelopes,
          0.45,
          0.55,
          0.38
        )
      );
      if (northValid) {
        for (const p of [...southPieces, ...northPieces]) {
          registerPlacedGroup(ctx, [p]);
        }
        return { southCount: 1, northCount: 1 };
      }
    }
  }

  if (southCount < 1) {
    const southPieces = buildSectionInBand(
      "south_band",
      "trench_section_south_1",
      "trench_net_raider_s"
    );
    if (southPieces) {
      for (const p of southPieces) registerPlacedGroup(ctx, [p]);
      southCount += 1;
    }
  }
  if (northCount < 1) {
    const northPieces = buildSectionInBand(
      "north_band",
      "trench_section_north_1",
      "trench_net_raider_n"
    );
    if (northPieces) {
      for (const p of northPieces) registerPlacedGroup(ctx, [p]);
      northCount += 1;
    }
  }

  return { southCount, northCount };
}
