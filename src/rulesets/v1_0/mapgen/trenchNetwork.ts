import { distance2D, roundCoord } from "../../../engine/geometry";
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
 * Continuous Mitered WWI Trench Network Builder (< 900 lines)
 *  - Flush shared-vertex convex quads ([leftJoin, rightJoin], 0.00" gap, 0.00" overlap)
 *  - Inscribed-circle convex chamfered Firebay Hubs (3.5"-4.0" across) at T/Y-junctions
 *  - Sunken floorZ: -2.0", blockingZ: 0.0" (<= 3.0" Open trench walls, v1.1 pp. 19, 31)
 *  - Intermittent 0.40" sandbag parapets (0.75" Z, 0.03" offset, >= 3.4" open bays)
 * ========================================================================== */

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

const roundPt = (x: number, y: number): Point2D => ({ x: roundCoord(x), y: roundCoord(y) });
const normAnglePos = (rad: number): number => ((rad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

export function isStrictlyConvexPolygon(pts: readonly Point2D[], minEdgeLen = 0.22): boolean {
  const n = pts.length;
  if (n < 4 || !isSimpleNonSelfIntersectingPolygon(pts, minEdgeLen) || polygonSignedArea(pts) <= 0.25) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const c = pts[(i + 2) % n];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 1e-4) return false;
  }
  return true;
}

/**
 * Builds an inscribed-circle convex chamfered Firebay Hub polygon (`3.5"–4.0"` across)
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
      if (ratio >= 0.82 || ratio <= 0.2) return null;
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
    const pRight = roundPt(center.x + radiusInches * Math.cos(aMinus), center.y + radiusInches * Math.sin(aMinus));
    const pLeft = roundPt(center.x + radiusInches * Math.cos(aPlus), center.y + radiusInches * Math.sin(aPlus));
    vertices.push(pRight, pLeft);
    ports.set(cur.id, {
      id: cur.id,
      left: pLeft,
      right: pRight,
      mid: { x: (pLeft.x + pRight.x) * 0.5, y: (pLeft.y + pRight.y) * 0.5 },
      outDir: { x: Math.cos(cur.alpha), y: Math.sin(cur.alpha) },
      halfWidth: cur.halfWidth,
    });

    const nextMinus = i === sorted.length - 1 ? next.alpha - next.delta + twoPi : next.alpha - next.delta;
    const angularGap = nextMinus - aPlus;
    if (angularGap < 0.13) return null;
    const extraVerts = angularGap > 2.05 ? 3 : angularGap > 1.05 ? 2 : angularGap > 0.62 ? 1 : 0;
    for (let k = 1; k <= extraVerts; k++) {
      const ang = aPlus + (angularGap * k) / (extraVerts + 1);
      vertices.push(roundPt(center.x + radiusInches * Math.cos(ang), center.y + radiusInches * Math.sin(ang)));
    }
  }

  if (!isStrictlyConvexPolygon(vertices, 0.23)) return null;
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
  finishEnd: TrenchSpineEndSpec
): ExtrudedTrenchSegment[] | null {
  const m = spine.length - 1;
  if (m < 1) return null;

  const tangents: Point2D[] = [];
  const leftNormals: Point2D[] = [];
  for (let k = 0; k < m; k++) {
    const dx = spine[k + 1].x - spine[k].x;
    const dy = spine[k + 1].y - spine[k].y;
    const len = Math.hypot(dx, dy);
    if (len < 1.05) return null;
    tangents.push({ x: dx / len, y: dy / len });
    leftNormals.push({ x: -dy / len, y: dx / len });
  }
  for (let k = 1; k < m; k++) {
    if (tangents[k - 1].x * tangents[k].x + tangents[k - 1].y * tangents[k].y < 0.52) return null;
  }

  const leftJoins: Point2D[] = new Array(m + 1);
  const rightJoins: Point2D[] = new Array(m + 1);

  if (startEnd.kind === "port") {
    leftJoins[0] = { x: startEnd.left.x, y: startEnd.left.y };
    rightJoins[0] = { x: startEnd.right.x, y: startEnd.right.y };
  } else if (startEnd.kind === "table_edge_west") {
    if (tangents[0].x < 0.45) return null;
    leftJoins[0] = { x: 0, y: roundCoord(spine[0].y + halfWidth / tangents[0].x) };
    rightJoins[0] = { x: 0, y: roundCoord(spine[0].y - halfWidth / tangents[0].x) };
  } else if (startEnd.kind === "table_edge_east") {
    if (tangents[0].x > -0.45) return null;
    const W = startEnd.boardWidth;
    leftJoins[0] = { x: W, y: roundCoord(spine[0].y + halfWidth / tangents[0].x) };
    rightJoins[0] = { x: W, y: roundCoord(spine[0].y - halfWidth / tangents[0].x) };
  } else {
    leftJoins[0] = roundPt(spine[0].x + leftNormals[0].x * halfWidth, spine[0].y + leftNormals[0].y * halfWidth);
    rightJoins[0] = roundPt(spine[0].x - leftNormals[0].x * halfWidth, spine[0].y - leftNormals[0].y * halfWidth);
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
    leftJoins[m] = { x: W, y: roundCoord(spine[m].y + halfWidth / tangents[m - 1].x) };
    rightJoins[m] = { x: W, y: roundCoord(spine[m].y - halfWidth / tangents[m - 1].x) };
  } else if (finishEnd.kind === "table_edge_west") {
    if (tangents[m - 1].x > -0.45) return null;
    leftJoins[m] = { x: 0, y: roundCoord(spine[m].y + halfWidth / tangents[m - 1].x) };
    rightJoins[m] = { x: 0, y: roundCoord(spine[m].y - halfWidth / tangents[m - 1].x) };
  } else {
    leftJoins[m] = roundPt(spine[m].x + leftNormals[m - 1].x * halfWidth, spine[m].y + leftNormals[m - 1].y * halfWidth);
    rightJoins[m] = roundPt(spine[m].x - leftNormals[m - 1].x * halfWidth, spine[m].y - leftNormals[m - 1].y * halfWidth);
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
      const rShoulder = roundPt(spine[0].x + u.x * chamferInset - nL.x * halfWidth, spine[0].y + u.y * chamferInset - nL.y * halfWidth);
      const lShoulder = roundPt(spine[0].x + u.x * chamferInset + nL.x * halfWidth, spine[0].y + u.y * chamferInset + nL.y * halfWidth);
      const rTip = roundPt(spine[0].x - nL.x * tipHalfW, spine[0].y - nL.y * tipHalfW);
      const lTip = roundPt(spine[0].x + nL.x * tipHalfW, spine[0].y + nL.y * tipHalfW);
      pts = [rTip, rShoulder, rightJoins[1], leftJoins[1], lShoulder, lTip];
      leftEdge = [lShoulder, leftJoins[1]];
      rightEdge = [rShoulder, rightJoins[1]];
    } else if (isEndChamfer && !isStartChamfer) {
      const rShoulder = roundPt(spine[m].x - u.x * chamferInset - nL.x * halfWidth, spine[m].y - u.y * chamferInset - nL.y * halfWidth);
      const lShoulder = roundPt(spine[m].x - u.x * chamferInset + nL.x * halfWidth, spine[m].y - u.y * chamferInset + nL.y * halfWidth);
      const rTip = roundPt(spine[m].x - nL.x * tipHalfW, spine[m].y - nL.y * tipHalfW);
      const lTip = roundPt(spine[m].x + nL.x * tipHalfW, spine[m].y + nL.y * tipHalfW);
      pts = [rightJoins[k], rShoulder, rTip, lTip, lShoulder, leftJoins[k]];
      leftEdge = [leftJoins[k], lShoulder];
      rightEdge = [rightJoins[k], rShoulder];
    } else {
      pts = [rightJoins[k], rightJoins[k + 1], leftJoins[k + 1], leftJoins[k]];
    }

    if (!isStrictlyConvexPolygon(pts, 0.23)) return null;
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
      if (bboxesOverlap(out[i].bbox, out[j].bbox, -1e-4) && polygonsInteriorOverlap(out[i].points, out[j].points, out[i].bbox, out[j].bbox)) {
        return null;
      }
    }
  }
  return out;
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
  }
): Point2D[] | null {
  const { segCount, amplitudeInches, zigSign, tSkew, yMin, yMax, xMin, xMax } = opts;
  if (segCount < 2) return [pStart, pEnd];
  const dx = pEnd.x - pStart.x;
  const dy = pEnd.y - pStart.y;
  const chord = Math.hypot(dx, dy);
  if (chord < segCount * 1.42) return null;
  const nx = -dy / chord;
  const ny = dx / chord;

  const pts: Point2D[] = [pStart];
  for (let k = 1; k < segCount; k++) {
    const rawT =
      segCount === 2
        ? 0.5 + tSkew
        : k / segCount + ((k % 2 === 1 ? 1 : -1) * tSkew * 0.55) / segCount;
    const t = Math.max(0.24, Math.min(0.76, rawT));
    const sign = (k % 2 === 1 ? 1 : -1) * zigSign;
    const envWeight = segCount === 2 ? 1.0 : 0.85 + 0.15 * Math.sin((k / segCount) * Math.PI);
    const off = sign * amplitudeInches * envWeight;
    pts.push(
      roundPt(
        Math.max(xMin, Math.min(xMax, pStart.x + dx * t + nx * off)),
        Math.max(yMin, Math.min(yMax, pStart.y + dy * t + ny * off))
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
  dzClearYMin: number,
  dzClearYMax: number,
  allowTableEdgeX: boolean,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  waterMinGap: number,
  otherMinGap: number
): boolean {
  if (bb.minY < dzClearYMin - 1e-3 || bb.maxY > dzClearYMax + 1e-3) return false;
  if (allowTableEdgeX) {
    if (bb.minX < -1e-3 || bb.maxX > board.width + 1e-3) return false;
  } else if (bb.minX < 1.55 - 1e-3 || bb.maxX > board.width - 1.55 + 1e-3) {
    return false;
  }

  for (let i = 0; i < envelopes.length; i++) {
    const ex = envelopes[i];
    const isWaterOrFord = ex.parts.some(
      (p) =>
        p.tags.includes("watercourse") ||
        p.tags.includes("watercourse_crossing") ||
        p.tags.includes("ford") ||
        p.tags.includes("footbridge")
    );
    const reqGap = ex.isBuildingOrObjective ? buildingMinGap : isWaterOrFord ? waterMinGap : otherMinGap;
    if (!bboxesOverlap(bb, ex.bbox, reqGap + 0.02) || bboxGap(bb, ex.bbox) >= reqGap) continue;
    if (!isPolygonGapBelow(pts, ex.hull, reqGap, bb, ex.bbox)) continue;
    for (let p = 0; p < ex.parts.length; p++) {
      if (isPolygonGapBelow(pts, ex.parts[p].points, reqGap, bb, ex.partBBoxes[p])) return false;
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
 * `cover, blocking, non_standable`) offset `0.03"` outside ~40–50% of straight forward-facing
 * traverse rims (never consecutive -> leaving wide `>= 3.4"` un-parapeted climbing/crossing bays).
 */
function buildIntermittentParapetPieces(
  ctx: PrefabSpawnContext,
  segments: readonly ExtrudedTrenchSegment[],
  allTrenchPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  board: BoardConfig,
  dzClearYMin: number,
  dzClearYMax: number,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number,
  waterMinGap: number,
  labelPrefix: string,
  phaseOffset: number
): TerrainPiece[] {
  const parapets: TerrainPiece[] = [];
  const parapetBoxes: Array<{ points: Point2D[]; bbox: BBox2D }> = [];
  let lastParapetedIdx = -2;

  const minParapetStride = segments.length >= 7 ? 3 : 2;
  for (let i = 0; i < segments.length; i++) {
    if (i - lastParapetedIdx < minParapetStride) continue;
    if ((i + phaseOffset) % 2 !== 0 && i > 0) continue;

    const seg = segments[i];
    const midY = (seg.spineStart.y + seg.spineEnd.y) * 0.5;
    const midX = (seg.spineStart.x + seg.spineEnd.x) * 0.5;
    const targetDirX = board.width * 0.5 - midX;
    const targetDirY = (board.height * 0.5 - midY) * 1.8;
    const dotLeft = seg.leftNormal.x * targetDirX + seg.leftNormal.y * targetDirY;
    const dotRight = seg.rightNormal.x * targetDirX + seg.rightNormal.y * targetDirY;
    const candidateEdges =
      dotLeft >= dotRight
        ? [{ edge: seg.leftEdge, nOut: seg.leftNormal }, { edge: seg.rightEdge, nOut: seg.rightNormal }]
        : [{ edge: seg.rightEdge, nOut: seg.rightNormal }, { edge: seg.leftEdge, nOut: seg.leftNormal }];

    for (const { edge, nOut } of candidateEdges) {
      const [eA, eB] = edge;
      const edgeLen = distance2D(eA, eB);
      const trim = 0.58;
      if (edgeLen < trim * 2 + 1.15) continue;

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
          return { x: board.width - 1.65, y: pt.y + (other.y - pt.y) * u };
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
      const quad = polygonSignedArea(rawQuad) >= 0 ? rawQuad : [...rawQuad].reverse();
      if (!isStrictlyConvexPolygon(quad, 0.22)) continue;
      const qBB = computePointsBBox(quad);

      if (!isPolyValidAgainstBoardAndEnvelopes(quad, qBB, board, dzClearYMin, dzClearYMax, false, envelopes, buildingMinGap, waterMinGap, 0.3)) {
        continue;
      }
      const hitsTrenchOrParapet =
        allTrenchPolys.some(
          (tp) =>
            bboxesOverlap(qBB, tp.bbox, 0.02) &&
            (polygonsInteriorOverlap(quad, tp.points, qBB, tp.bbox) || isPolygonGapBelow(quad, tp.points, 0.015, qBB, tp.bbox))
        ) ||
        parapetBoxes.some((pb) => bboxesOverlap(qBB, pb.bbox, 0.25) && isPolygonGapBelow(quad, pb.points, 0.25, qBB, pb.bbox));
      if (hitsTrenchOrParapet) continue;

      parapets.push({
        id: `ter_gen_${++ctx.seq}_parapet`,
        label: `${labelPrefix} Sandbag Parapet ${parapets.length + 1}`,
        presetId: "low_wall",
        floorZ: 0.75,
        blockingZ: 0.75,
        tags: ["cover", "blocking", "non_standable", "trench_parapet"],
        locked: false,
        points: quad,
        partRole: "cover",
      });
      parapetBoxes.push({ points: quad, bbox: qBB });
      lastParapetedIdx = i;
      break;
    }
  }
  return parapets;
}

/* ============================================================================
 * 1. `trench_lines` — Edge-to-Edge Frontlines + Cross-NML Communication Saps
 * ========================================================================== */

interface BuiltSideFrontline {
  hubs: Array<{ key: "west" | "east"; hub: BuiltFirebayHub }>;
  segments: ExtrudedTrenchSegment[];
  allPolys: Array<{ points: Point2D[]; bbox: BBox2D; label: string; isHub: boolean }>;
}

function tryBuildSingleSideFrontline(
  board: BoardConfig,
  dzClearYMin: number,
  dzClearYMax: number,
  isNorthSide: boolean,
  corrHalfW: number,
  hubRadius: number,
  includeWestHub: boolean,
  includeEastHub: boolean,
  westHubPos: Point2D,
  eastHubPos: Point2D,
  yWestEdge: number,
  yEastEdge: number,
  zigAmp: number,
  zigSign: 1 | -1,
  reachSegCounts: readonly [number, number, number],
  reachTSkews: readonly [number, number, number],
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number
): BuiltSideFrontline | null {
  const W = board.width;
  const sapAngle = isNorthSide ? -Math.PI * 0.5 : Math.PI * 0.5;
  const wingTilt = isNorthSide ? -0.2 : 0.2;
  const portLayout: FirebayHubSpec[] = [
    { id: "east", angleRad: -wingTilt, halfWidth: corrHalfW },
    { id: "sap", angleRad: sapAngle, halfWidth: corrHalfW },
    { id: "west", angleRad: Math.PI + wingTilt, halfWidth: corrHalfW },
  ];

  const hubs: Array<{ key: "west" | "east"; hub: BuiltFirebayHub }> = [];
  let westHub: BuiltFirebayHub | null = null;
  let eastHub: BuiltFirebayHub | null = null;

  if (includeWestHub) {
    westHub = buildFirebayHubPolygon(westHubPos, hubRadius, portLayout);
    if (!westHub) return null;
    hubs.push({ key: "west", hub: westHub });
  }
  if (includeEastHub) {
    eastHub = buildFirebayHubPolygon(eastHubPos, hubRadius, portLayout);
    if (!eastHub) return null;
    hubs.push({ key: "east", hub: eastHub });
  }

  for (const h of hubs) {
    if (!isPolyValidAgainstBoardAndEnvelopes(h.hub.points, h.hub.bbox, board, dzClearYMin, dzClearYMax, false, envelopes, buildingMinGap, 0.55, 0.35)) {
      return null;
    }
  }
  if (westHub && eastHub && bboxesOverlap(westHub.bbox, eastHub.bbox, 0.5) && isPolygonGapBelow(westHub.points, eastHub.points, 0.5, westHub.bbox, eastHub.bbox)) {
    return null;
  }

  const tasks: Array<{ p0: Point2D; p1: Point2D; startSpec: TrenchSpineEndSpec; endSpec: TrenchSpineEndSpec; allowEdgeX: boolean }> = [];
  const activeHubs = [...(westHub ? [westHub] : []), ...(eastHub ? [eastHub] : [])];

  if (activeHubs.length === 0) {
    tasks.push({ p0: { x: 0, y: yWestEdge }, p1: { x: W, y: yEastEdge }, startSpec: { kind: "table_edge_west" }, endSpec: { kind: "table_edge_east", boardWidth: W }, allowEdgeX: true });
  } else {
    const firstW = activeHubs[0].ports.get("west")!;
    tasks.push({
      p0: { x: 0, y: yWestEdge },
      p1: firstW.mid,
      startSpec: { kind: "table_edge_west" },
      endSpec: { kind: "port", left: firstW.right, right: firstW.left },
      allowEdgeX: true,
    });
    for (let hIdx = 0; hIdx < activeHubs.length - 1; hIdx++) {
      const ePort = activeHubs[hIdx].ports.get("east")!;
      const nextW = activeHubs[hIdx + 1].ports.get("west")!;
      tasks.push({
        p0: ePort.mid,
        p1: nextW.mid,
        startSpec: { kind: "port", left: ePort.left, right: ePort.right },
        endSpec: { kind: "port", left: nextW.right, right: nextW.left },
        allowEdgeX: false,
      });
    }
    const lastE = activeHubs[activeHubs.length - 1].ports.get("east")!;
    tasks.push({
      p0: lastE.mid,
      p1: { x: W, y: yEastEdge },
      startSpec: { kind: "port", left: lastE.left, right: lastE.right },
      endSpec: { kind: "table_edge_east", boardWidth: W },
      allowEdgeX: true,
    });
  }

  const ySpineMin = dzClearYMin + corrHalfW + 0.06;
  const ySpineMax = dzClearYMax - corrHalfW - 0.06;
  const allSegments: ExtrudedTrenchSegment[] = [];
  const allPolys: BuiltSideFrontline["allPolys"] = hubs.map((h, idx) => ({
    points: h.hub.points,
    bbox: h.hub.bbox,
    label: `${isNorthSide ? "North" : "South"} Firebay Hub ${idx + 1}`,
    isHub: true,
  }));

  for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
    const task = tasks[tIdx];
    const dist = distance2D(task.p0, task.p1);
    const desiredSegs = reachSegCounts[tIdx % 3];
    const segCount = Math.max(1, Math.min(5, Math.min(desiredSegs, Math.max(1, Math.floor(dist / 1.55)))));
    const tSkew = reachTSkews[tIdx % 3];
    let taskSegs: ExtrudedTrenchSegment[] | null = null;
    const edgeReliefY = isNorthSide ? ySpineMax - 0.05 : ySpineMin + 0.05;
    const endpointTries: Array<[Point2D, Point2D]> = [
      [task.p0, task.p1],
      ...(task.startSpec.kind === "table_edge_west"
        ? [[{ x: 0, y: roundCoord(edgeReliefY) }, task.p1] as [Point2D, Point2D]]
        : []),
      ...(task.endSpec.kind === "table_edge_east"
        ? [[task.p0, { x: W, y: roundCoord(edgeReliefY) }] as [Point2D, Point2D]]
        : []),
    ];

    for (const [ep0, ep1] of endpointTries) {
      if (taskSegs) break;
      for (const sTry of segCount === 1 ? [1] : [segCount, 2, 1]) {
        if (taskSegs) break;
        for (const ampScale of sTry === 1 ? [0] : [1.0, -1.0, 0.62, -0.62, 0.32, -0.32, 0.15, -0.15]) {
          const spine =
            sTry === 1
              ? [ep0, ep1]
              : buildCrenellatedSpineBetween(ep0, ep1, {
                  segCount: sTry,
                  amplitudeInches: Math.abs(zigAmp * ampScale),
                  zigSign: (ampScale >= 0 ? zigSign : -zigSign) as 1 | -1,
                  tSkew,
                  yMin: ySpineMin,
                  yMax: ySpineMax,
                  xMin: 1.9,
                  xMax: W - 1.9,
                });
          if (!spine) continue;
          const extruded = extrudeMiteredTrenchSpine(spine, corrHalfW, task.startSpec, task.endSpec);
          if (!extruded) continue;

          let valid = true;
          for (let s = 0; s < extruded.length; s++) {
            const seg = extruded[s];
            const touchesEdge = task.allowEdgeX && ((tIdx === 0 && s === 0) || (tIdx === tasks.length - 1 && s === extruded.length - 1));
            if (!isPolyValidAgainstBoardAndEnvelopes(seg.points, seg.bbox, board, dzClearYMin, dzClearYMax, touchesEdge, envelopes, buildingMinGap, 0.55, 0.3)) {
              valid = false;
              break;
            }
            if (allPolys.some((prev) => bboxesOverlap(seg.bbox, prev.bbox, -1e-4) && polygonsInteriorOverlap(seg.points, prev.points, seg.bbox, prev.bbox))) {
              valid = false;
              break;
            }
          }
          if (valid) {
            taskSegs = extruded;
            break;
          }
        }
      }
    }
    if (!taskSegs) return null;
    for (const seg of taskSegs) {
      allSegments.push(seg);
      allPolys.push({ points: seg.points, bbox: seg.bbox, label: `${isNorthSide ? "North" : "South"} Frontline Bay ${allSegments.length}`, isHub: false });
    }
  }
  return { hubs, segments: allSegments, allPolys };
}

function tryBuildCrossNmlCommunicationSap(
  southSapPort: TrenchSeamPort,
  northSapPort: TrenchSeamPort,
  corrHalfW: number,
  corridorCenterX: number,
  zigAmp: number,
  zigSign: 1 | -1,
  sapSegTarget: number,
  sapTSkew: number,
  board: BoardConfig,
  dzClearYMin: number,
  dzClearYMax: number,
  existingNetworkPolys: ReadonlyArray<{ points: Point2D[]; bbox: BBox2D }>,
  envelopes: readonly PlacedFootprintEnvelope[],
  buildingMinGap: number
): ExtrudedTrenchSegment[] | null {
  const W = board.width;
  const p0 = southSapPort.mid;
  const p1 = northSapPort.mid;
  const dist = distance2D(p0, p1);
  if (dist < 4.2) return null;

  const segCount = Math.max(2, Math.min(6, Math.min(sapSegTarget, Math.floor(dist / 2.2))));
  const startSpec: TrenchSpineEndSpec = { kind: "port", left: southSapPort.left, right: southSapPort.right };
  const endSpec: TrenchSpineEndSpec = { kind: "port", left: northSapPort.right, right: northSapPort.left };
  const innerAvenueX = [
    corridorCenterX,
    (p0.x + p1.x) * 0.5,
    corridorCenterX - 0.55,
    corridorCenterX + 0.55,
  ];

  for (const midX of innerAvenueX) {
    for (const ampTry of [zigAmp, zigAmp * 0.72, -zigAmp * 0.75, 0.48, -0.48, 0.24, -0.24, 0.12, -0.12]) {
      const spine: Point2D[] = [p0];
      const signBase = (ampTry >= 0 ? zigSign : -zigSign) as 1 | -1;
      const amp = Math.abs(ampTry);
      for (let k = 1; k < segCount; k++) {
        const rawT =
          segCount === 2
            ? 0.5 + sapTSkew
            : k / segCount + ((k % 2 === 1 ? 1 : -1) * sapTSkew * 0.55) / segCount;
        const t = Math.max(0.24, Math.min(0.76, rawT));
        const baseY = p0.y + (p1.y - p0.y) * t;
        const blendArch = Math.sin(t * Math.PI) * 0.75;
        const guideX = (p0.x + (p1.x - p0.x) * t) * (1 - blendArch) + midX * blendArch;
        const zigOff = (k % 2 === 1 ? 1 : -1) * signBase * amp;
        spine.push(
          roundPt(
            Math.max(1.6 + corrHalfW, Math.min(W - 1.6 - corrHalfW, guideX + zigOff)),
            Math.max(dzClearYMin + corrHalfW + 0.16, Math.min(dzClearYMax - corrHalfW - 0.16, baseY))
          )
        );
      }
      spine.push(p1);

      const extruded = extrudeMiteredTrenchSpine(spine, corrHalfW, startSpec, endSpec);
      if (!extruded) continue;
      const valid = extruded.every(
        (seg) =>
          isPolyValidAgainstBoardAndEnvelopes(seg.points, seg.bbox, board, dzClearYMin, dzClearYMax, false, envelopes, buildingMinGap, 0.55, 0.35) &&
          !existingNetworkPolys.some((ex) => bboxesOverlap(seg.bbox, ex.bbox, -1e-4) && polygonsInteriorOverlap(seg.points, ex.points, seg.bbox, ex.bbox))
      );
      if (valid) return extruded;
    }
  }
  return null;
}

/**
 * Generates the `trench_lines` connected edge-to-edge + cross-NML WWI trench network
 * (Rulebook v1.1 p. 32: two sinuous frontlines connected across NML by 1-2 communication saps).
 */
export function buildConnectedFrontlineTrenchNetwork(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  preferHighSalient = false
): boolean {
  const W = board.width;
  const H = board.height;
  const compact = W < 44;
  const dzClearYMin = dzDepth + 0.84;
  const dzClearYMax = H - dzDepth - 0.84;

  const corrWidth = roundCoord((compact ? 2.7 : 2.74) + rng() * (compact ? 0.1 : 0.28));
  const corrHalfW = roundCoord(corrWidth * 0.5);
  const hubRadius = roundCoord(Math.max(corrHalfW * 1.37, 1.84 + rng() * 0.06));
  const zigAmp = roundCoord((compact ? 0.56 : 0.76) + rng() * 0.38);
  const zigSign: 1 | -1 = preferHighSalient ? 1 : -1;
  // Use 2 crisp WWI firebays per reach with opposite ±0.22 longitudinal joint skew (`t = 0.28` vs `t = 0.72`)
  // so every bay centroid shifts >= 2.0"-3.4" (> 1.0" similarity radius) between consecutive seeds while running 2x faster!
  const reachSegCounts: [number, number, number] = [2, 2, 2];
  const baseSkewSign = preferHighSalient ? 1 : -1;
  const pickSkew = (mult = 1): number =>
    roundCoord(baseSkewSign * mult * (0.21 + rng() * 0.04));
  const reachTSkews: [number, number, number] = [pickSkew(1), pickSkew(1), pickSkew(1)];
  const northReachSegCounts: [number, number, number] = [2, 2, 2];
  const northReachTSkews: [number, number, number] = [pickSkew(-1), pickSkew(-1), pickSkew(-1)];
  const sapSegTarget = 2;
  const sapTSkew = pickSkew(1);
  const hubJitterW = roundCoord(baseSkewSign * (0.72 + rng() * 0.28));
  const hubJitterE = roundCoord(-baseSkewSign * (0.72 + rng() * 0.28));
  const parapetPhase = preferHighSalient ? 1 : 0;
  const networkTag = "trench_net_1";

  const southObjWest = ctx.envelopes.find((e) => e.isBuildingOrObjective && e.bbox.maxX < W * 0.5 && e.bbox.minY < H * 0.5);
  const southObjEast = ctx.envelopes.find((e) => e.isBuildingOrObjective && e.bbox.minX > W * 0.5 && e.bbox.minY < H * 0.5);
  const centerObj = ctx.envelopes.find((e) => e.isBuildingOrObjective && e.bbox.minX < W * 0.5 && e.bbox.maxX > W * 0.5);
  const westCorridorCenter = southObjWest && centerObj ? (southObjWest.bbox.maxX + centerObj.bbox.minX) * 0.5 : W * 0.33;
  const eastCorridorCenter = southObjEast && centerObj ? (centerObj.bbox.maxX + southObjEast.bbox.minX) * 0.5 : W * 0.67;
  const hubXMinW = 8.6;
  const hubXMaxW = W * 0.5 - 3.9;
  const hubXMinE = W * 0.5 + 3.9;
  const hubXMaxE = W - 8.6;

  const lowBaseY = dzClearYMin + corrHalfW + 0.1;
  const highBaseY = compact ? lowBaseY + 0.42 : dzDepth + 4.45;
  const baseSouthYCandidates = preferHighSalient
    ? [highBaseY, lowBaseY + 0.2, lowBaseY]
    : [lowBaseY, lowBaseY + 0.25];
  const savedSeq = ctx.seq;

  if (symmetry === "rotational_180") {
    const dxPairs: Array<[number, number]> = [
      [hubJitterW, hubJitterE],
      [0, 0],
      [-0.75, 0.75],
      [0.75, -0.75],
    ];
    for (const buildingGap of [0.55, 0.28, 0.14]) {
      for (const baseY of baseSouthYCandidates) {
        for (const [dxW, dxE] of dxPairs) {
          ctx.seq = savedSeq;
          const xHubW = roundCoord(Math.max(hubXMinW, Math.min(hubXMaxW, westCorridorCenter + dxW)));
          const xHubE = roundCoord(Math.max(hubXMinE, Math.min(hubXMaxE, eastCorridorCenter + dxE)));
          const yHubW = roundCoord(Math.max(dzClearYMin + hubRadius + 0.04, baseY));
          const yHubE = roundCoord(Math.max(dzClearYMin + hubRadius + 0.04, baseY));
          const yWestEdge = roundCoord(Math.max(dzClearYMin + corrHalfW + 0.1, baseY));
          const yEastEdge = roundCoord(Math.max(dzClearYMin + corrHalfW + 0.1, baseY));

          const southFront = tryBuildSingleSideFrontline(
            board, dzClearYMin, H * 0.5 - 1.1, false, corrHalfW, hubRadius, true, true,
            { x: xHubW, y: yHubW }, { x: xHubE, y: yHubE }, yWestEdge, yEastEdge, zigAmp, zigSign,
            reachSegCounts, reachTSkews, ctx.envelopes, buildingGap
          );
          if (!southFront) continue;

          const portSW = southFront.hubs.find((h) => h.key === "west")!.hub.ports.get("sap")!;
          const portSE = southFront.hubs.find((h) => h.key === "east")!.hub.ports.get("sap")!;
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
            ...southFront.allPolys.map((p) => ({ points: p.points, bbox: p.bbox })),
            ...northFrontPolys,
          ];

          const westSapSegs = tryBuildCrossNmlCommunicationSap(
            portSW, mirroredPortNW, corrHalfW, westCorridorCenter, zigAmp * 0.88, zigSign, sapSegTarget, sapTSkew,
            board, dzClearYMin, dzClearYMax, existingNetPolys, ctx.envelopes, buildingGap
          );
          if (!westSapSegs) continue;

          const eastSapPolys = westSapSegs.map((seg) => {
            const mPts = seg.points.map((pt) => roundPt(W - pt.x, H - pt.y));
            return { points: mPts, bbox: computePointsBBox(mPts) };
          });
          const mirrorSapClean = eastSapPolys.every(
            (esp) =>
              isPolyValidAgainstBoardAndEnvelopes(esp.points, esp.bbox, board, dzClearYMin, dzClearYMax, false, ctx.envelopes, buildingGap, 0.55, 0.35) &&
              !westSapSegs.some((wSeg) => bboxesOverlap(esp.bbox, wSeg.bbox, -1e-4) && polygonsInteriorOverlap(esp.points, wSeg.points, esp.bbox, wSeg.bbox)) &&
              !existingNetPolys.some((fp) => bboxesOverlap(esp.bbox, fp.bbox, -1e-4) && polygonsInteriorOverlap(esp.points, fp.points, esp.bbox, fp.bbox))
          );
          if (!mirrorSapClean) continue;

          const southPieces = southFront.allPolys.map((p) => makeTrenchPiece(ctx, p.points, `${p.label} A`, networkTag, p.isHub ? ["firebay_hub"] : []));
          const northPieces = southPieces.map((sp) => mirror180Pieces(ctx, [sp], board, "B")[0]);
          const westSapPieces = westSapSegs.map((seg, idx) => makeTrenchPiece(ctx, seg.points, `Communication Sap Bay ${idx + 1} A`, networkTag, ["communication_sap"]));
          const eastSapPieces = westSapPieces.map((wp) => mirror180Pieces(ctx, [wp], board, "B")[0]);
          const fullTrenchPolys = [...existingNetPolys, ...westSapSegs.map((s) => ({ points: s.points, bbox: s.bbox })), ...eastSapPolys];

          const southParapets = buildIntermittentParapetPieces(
            ctx, [...southFront.segments, ...westSapSegs], fullTrenchPolys, board,
            dzClearYMin, dzClearYMax, ctx.envelopes, buildingGap, 0.55, "Frontline", parapetPhase
          );
          const keptSouthParapets: TerrainPiece[] = [];
          const keptNorthParapets: TerrainPiece[] = [];
          for (const sp of southParapets) {
            const np = mirror180Pieces(ctx, [sp], board, "B")[0];
            const spBB = computePointsBBox(sp.points);
            const npBB = computePointsBBox(np.points);
            if (bboxesOverlap(spBB, npBB, 0.25) && isPolygonGapBelow(sp.points, np.points, 0.25, spBB, npBB)) continue;
            const hitsExisting = fullTrenchPolys.some(
              (tp) => bboxesOverlap(npBB, tp.bbox, 0.02) && (polygonsInteriorOverlap(np.points, tp.points, npBB, tp.bbox) || isPolygonGapBelow(np.points, tp.points, 0.015, npBB, tp.bbox))
            );
            if (hitsExisting) continue;
            keptSouthParapets.push(sp);
            keptNorthParapets.push(np);
          }

          for (const p of [...southPieces, ...northPieces, ...westSapPieces, ...eastSapPieces, ...keptSouthParapets, ...keptNorthParapets]) {
            registerPlacedGroup(ctx, [p]);
          }
          return true;
        }
      }
    }
  }

  const northObjWest = ctx.envelopes.find((e) => e.isBuildingOrObjective && e.bbox.maxX < W * 0.5 && e.bbox.maxY > H * 0.5);
  const northObjEast = ctx.envelopes.find((e) => e.isBuildingOrObjective && e.bbox.minX > W * 0.5 && e.bbox.maxY > H * 0.5);
  const northWestCorr = northObjWest && centerObj ? (northObjWest.bbox.maxX + centerObj.bbox.minX) * 0.5 : W * 0.33;
  const northEastCorr = northObjEast && centerObj ? (centerObj.bbox.maxX + northObjEast.bbox.minX) * 0.5 : W * 0.67;

  const preferTwoSaps = rng() < 0.52;
  const sapModes = preferTwoSaps
    ? [{ west: true, east: true }, { west: true, east: false }, { west: false, east: true }]
    : rng() < 0.5
    ? [{ west: true, east: false }, { west: false, east: true }, { west: true, east: true }]
    : [{ west: false, east: true }, { west: true, east: false }, { west: true, east: true }];

  for (const buildingGap of [0.55, 0.28, 0.14]) {
    for (const mode of sapModes) {
      for (const baseSouthY of baseSouthYCandidates) {
        const baseNorthY = H - baseSouthY + (rng() - 0.5) * 0.55;
        for (const dxTry of [0, -0.75, 0.75, -1.3, 1.3]) {
          ctx.seq = savedSeq;
          const sHubW = { x: roundCoord(Math.max(hubXMinW, Math.min(hubXMaxW, westCorridorCenter + dxTry))), y: roundCoord(Math.max(dzClearYMin + hubRadius + 0.06, baseSouthY)) };
          const sHubE = { x: roundCoord(Math.max(hubXMinE, Math.min(hubXMaxE, eastCorridorCenter - dxTry))), y: roundCoord(Math.max(dzClearYMin + hubRadius + 0.06, baseSouthY)) };
          const nHubW = { x: roundCoord(Math.max(hubXMinW, Math.min(hubXMaxW, northWestCorr + dxTry))), y: roundCoord(Math.min(dzClearYMax - hubRadius - 0.06, baseNorthY)) };
          const nHubE = { x: roundCoord(Math.max(hubXMinE, Math.min(hubXMaxE, northEastCorr - dxTry))), y: roundCoord(Math.min(dzClearYMax - hubRadius - 0.06, baseNorthY)) };

          const southFront = tryBuildSingleSideFrontline(
            board, dzClearYMin, H * 0.5 - 1.1, false, corrHalfW, hubRadius, mode.west, mode.east, sHubW, sHubE,
            roundCoord(Math.max(dzClearYMin + corrHalfW + 0.12, baseSouthY + (rng() - 0.5) * 0.7)),
            roundCoord(Math.max(dzClearYMin + corrHalfW + 0.12, baseSouthY + (rng() - 0.5) * 0.7)),
            zigAmp, zigSign, reachSegCounts, reachTSkews, ctx.envelopes, buildingGap
          );
          if (!southFront) continue;

          const northFront = tryBuildSingleSideFrontline(
            board, H * 0.5 + 1.1, dzClearYMax, true, corrHalfW, hubRadius, mode.west, mode.east, nHubW, nHubE,
            roundCoord(Math.min(dzClearYMax - corrHalfW - 0.12, baseNorthY + (rng() - 0.5) * 0.7)),
            roundCoord(Math.min(dzClearYMax - corrHalfW - 0.12, baseNorthY + (rng() - 0.5) * 0.7)),
            zigAmp * 0.94, (-zigSign) as 1 | -1, northReachSegCounts, northReachTSkews, ctx.envelopes, buildingGap
          );
          if (!northFront) continue;

          const netPolys = [
            ...southFront.allPolys.map((p) => ({ points: p.points, bbox: p.bbox })),
            ...northFront.allPolys.map((p) => ({ points: p.points, bbox: p.bbox })),
          ];
          const sapSegsAll: ExtrudedTrenchSegment[] = [];
          let sapsOk = true;

          if (mode.west) {
            const pSW = southFront.hubs.find((h) => h.key === "west")!.hub.ports.get("sap")!;
            const pNW = northFront.hubs.find((h) => h.key === "west")!.hub.ports.get("sap")!;
            const wSap = tryBuildCrossNmlCommunicationSap(pSW, pNW, corrHalfW, (westCorridorCenter + northWestCorr) * 0.5, zigAmp * 0.85, zigSign, sapSegTarget, sapTSkew, board, dzClearYMin, dzClearYMax, netPolys, ctx.envelopes, buildingGap);
            if (!wSap) sapsOk = false;
            else {
              sapSegsAll.push(...wSap);
              for (const s of wSap) netPolys.push({ points: s.points, bbox: s.bbox });
            }
          }
          if (sapsOk && mode.east) {
            const pSE = southFront.hubs.find((h) => h.key === "east")!.hub.ports.get("sap")!;
            const pNE = northFront.hubs.find((h) => h.key === "east")!.hub.ports.get("sap")!;
            const eSap = tryBuildCrossNmlCommunicationSap(pSE, pNE, corrHalfW, (eastCorridorCenter + northEastCorr) * 0.5, zigAmp * 0.85, (-zigSign) as 1 | -1, Math.max(2, sapSegTarget - 1), -sapTSkew, board, dzClearYMin, dzClearYMax, netPolys, ctx.envelopes, buildingGap);
            if (!eSap) sapsOk = false;
            else {
              sapSegsAll.push(...eSap);
              for (const s of eSap) netPolys.push({ points: s.points, bbox: s.bbox });
            }
          }
          if (!sapsOk) continue;

          const trenchPieces: TerrainPiece[] = [
            ...southFront.allPolys.map((p) => makeTrenchPiece(ctx, p.points, p.label, networkTag, p.isHub ? ["firebay_hub"] : [])),
            ...northFront.allPolys.map((p) => makeTrenchPiece(ctx, p.points, p.label, networkTag, p.isHub ? ["firebay_hub"] : [])),
            ...sapSegsAll.map((s, idx) => makeTrenchPiece(ctx, s.points, `Communication Sap Bay ${idx + 1}`, networkTag, ["communication_sap"])),
          ];
          const parapets = buildIntermittentParapetPieces(
            ctx, [...southFront.segments, ...northFront.segments, ...sapSegsAll], netPolys, board,
            dzClearYMin, dzClearYMax, ctx.envelopes, buildingGap, 0.55, "Frontline", parapetPhase
          );
          for (const p of [...trenchPieces, ...parapets]) registerPlacedGroup(ctx, [p]);
          return true;
        }
      }
    }
  }

  ctx.seq = savedSeq;
  return false;
}

/* ============================================================================
 * 2. `no_mans_land` & `decimated_ruins` — 3–4-Segment Bent Chevron / Sap Entrenchments
 * ========================================================================== */

function buildLocalChevronOrSapSpine(
  center: Point2D,
  rotDeg: number,
  segCount: 3 | 4,
  totalRunInches: number,
  bendDeg: number,
  style: "chevron" | "zigzag_sap"
): Point2D[] {
  const segLen = totalRunInches / segCount;
  const halfAngle = ((bendDeg * Math.PI) / 180) * 0.5;
  const localRaw: Point2D[] = [{ x: 0, y: 0 }];

  for (let i = 0; i < segCount; i++) {
    const heading =
      style === "chevron"
        ? segCount === 3
          ? i === 0 ? halfAngle : i === 1 ? -halfAngle * 0.15 : -halfAngle
          : i === 0 ? halfAngle : i === 1 ? -halfAngle * 0.45 : i === 2 ? halfAngle * 0.45 : -halfAngle
        : (i % 2 === 0 ? 1 : -1) * halfAngle;
    const prev = localRaw[localRaw.length - 1];
    localRaw.push({ x: prev.x + Math.cos(heading) * segLen, y: prev.y + Math.sin(heading) * segLen });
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
    return roundPt(center.x + lx * cos + ly * sin, center.y - lx * sin + ly * cos);
  });
}

/**
 * Places continuous `3–4`-segment bent chevron / sap entrenchments (`7"–11"` total run with
 * chamfered terminal ends and intermittent `0.40"` sandbag parapets), kept `>= 0.8"` clear
 * of DZs, Objectives, and watercourses/fords.
 */
export function placeBentChevronEntrenchments(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  targetGroups = 1
): number {
  if (targetGroups <= 0) return 0;
  const W = board.width;
  const H = board.height;
  const dzMargin = archetype === "decimated_ruins" ? 1.35 : 0.84;
  const dzClearYMin = dzDepth + dzMargin;
  const dzClearYMax = H - dzDepth - dzMargin;
  if (dzClearYMax - dzClearYMin < 6.0) return 0;

  const ySearchMax = symmetry === "asymmetric" ? dzClearYMax - 1.5 : H * 0.5 - 1.1;
  const candidateCenters: Point2D[] = [];
  for (let gy = dzClearYMin + 1.8; gy <= ySearchMax + 1e-3; gy += 2.2) {
    for (let gx = 4.8; gx <= W - 4.8 + 1e-3; gx += 2.6) {
      const insideEnv = ctx.envelopes.some(
        (env) => gx >= env.bbox.minX - 1.2 && gx <= env.bbox.maxX + 1.2 && gy >= env.bbox.minY - 1.2 && gy <= env.bbox.maxY + 1.2
      );
      if (!insideEnv) {
        candidateCenters.push(
          roundPt(
            Math.max(4.5, Math.min(W - 4.5, gx + (rng() - 0.5) * 0.9)),
            Math.max(dzClearYMin + 1.55, Math.min(ySearchMax, gy + (rng() - 0.5) * 0.7))
          )
        );
      }
    }
  }
  shuffleInPlace(candidateCenters, rng);

  const acceptedAnchors: Point2D[] = [];
  let placedGroups = 0;
  let netCounter = ctx.terrain.filter((p) => p.tags.some((t) => t.startsWith("trench_net_"))).length + 1;

  for (const sizePass of ["primary", "compact"] as const) {
    if (placedGroups >= targetGroups) break;
    for (const center of candidateCenters) {
      if (placedGroups >= targetGroups) break;
      if (acceptedAnchors.some((a) => distance2D(a, center) < 7.2)) continue;

      const segCount: 3 | 4 = sizePass === "compact" ? 3 : rng() < 0.58 ? 3 : 4;
      const baseRun =
        sizePass === "compact"
          ? 7.05
          : archetype === "decimated_ruins"
          ? 7.2 + rng() * 1.9
          : 7.4 + rng() * 2.8;
      const totalRun = Math.max(segCount * 2.15, Math.min(10.6, baseRun));
      const corrHalfW = sizePass === "compact" ? 1.35 : roundCoord(1.36 + rng() * 0.14);
      const bendDeg = sizePass === "compact" ? 32 : 30 + rng() * 16;
      const style: "chevron" | "zigzag_sap" = rng() < 0.52 ? "zigzag_sap" : "chevron";
      const rotChoices =
        sizePass === "compact"
          ? [0, 90, -24, 24]
          : shuffleInPlace([-28, -14, 0, 14, 28, 76, -76], rng).slice(0, 4);

      for (const rotDeg of rotChoices) {
      const savedSeq = ctx.seq;
      const spine = buildLocalChevronOrSapSpine(center, rotDeg, segCount, totalRun, bendDeg, style);
      const segs = extrudeMiteredTrenchSpine(spine, corrHalfW, { kind: "chamfer_tip" }, { kind: "chamfer_tip" });
      if (!segs) continue;

      if (!segs.every((s) => isPolyValidAgainstBoardAndEnvelopes(s.points, s.bbox, board, dzClearYMin, dzClearYMax, false, ctx.envelopes, 0.82, 0.82, 0.38))) {
        continue;
      }

      const southNetTag = `trench_net_${++netCounter}`;
      const southPolys = segs.map((s) => ({ points: s.points, bbox: s.bbox }));
      const southTrenchPieces = segs.map((s, idx) =>
        makeTrenchPiece(ctx, s.points, `Sap Entrenchment ${placedGroups + 1} Bay ${idx + 1}${symmetry === "asymmetric" ? "" : " A"}`, southNetTag, ["chevron_entrenchment"])
      );
      const southParapets = buildIntermittentParapetPieces(
        ctx, segs, southPolys, board, dzClearYMin, dzClearYMax, ctx.envelopes, 0.82, 0.82, `Entrenchment ${placedGroups + 1}`, 0
      );

      if (symmetry === "asymmetric") {
        for (const p of [...southTrenchPieces, ...southParapets]) registerPlacedGroup(ctx, [p]);
        acceptedAnchors.push(center);
        placedGroups += 1;
        break;
      }

      if (symmetry === "rotational_180") {
        const northNetTag = `trench_net_${++netCounter}`;
        const northTrenchPieces = southTrenchPieces.map((sp) => {
          const mp = mirror180Pieces(ctx, [sp], board, "B")[0];
          mp.tags = mp.tags.map((t) => (t === southNetTag ? northNetTag : t));
          return mp;
        });
        const northParapets = southParapets.map((sp) => mirror180Pieces(ctx, [sp], board, "B")[0]);
        const allSouth = [...southTrenchPieces, ...southParapets];
        const allNorth = [...northTrenchPieces, ...northParapets];
        const southBoxes = allSouth.map((p) => computePointsBBox(p.points));

        const northClean = allNorth.every((np) => {
          const npBB = computePointsBBox(np.points);
          if (!isPolyValidAgainstBoardAndEnvelopes(np.points, npBB, board, dzClearYMin, dzClearYMax, false, ctx.envelopes, 0.82, 0.82, 0.38)) {
            return false;
          }
          return !allSouth.some((sp, si) => bboxesOverlap(npBB, southBoxes[si], 0.38) && isPolygonGapBelow(np.points, sp.points, 0.38, npBB, southBoxes[si]));
        });
        if (!northClean) {
          ctx.seq = savedSeq;
          continue;
        }

        for (const p of [...allSouth, ...allNorth]) registerPlacedGroup(ctx, [p]);
        acceptedAnchors.push(center, { x: W - center.x, y: H - center.y });
        placedGroups += 1;
        break;
      }

      const allSouth = [...southTrenchPieces, ...southParapets];
      const southBoxes = allSouth.map((p) => computePointsBBox(p.points));
      let committedQuasi = false;

      for (const [jx, jy] of [[(rng() - 0.5) * 1.1, (rng() - 0.5) * 0.9], [0, 0], [-1.8, 0], [1.8, 0]]) {
        const nCenter = roundPt(
          Math.max(4.5, Math.min(W - 4.5, W - center.x + jx)),
          Math.max(H * 0.5 + 1.1, Math.min(dzClearYMax - 1.55, H - center.y + jy))
        );
        const seqNorth = ctx.seq;
        const nSpine = buildLocalChevronOrSapSpine(nCenter, rotDeg + 180, segCount, totalRun, bendDeg, style === "chevron" ? "zigzag_sap" : "chevron");
        const nSegs = extrudeMiteredTrenchSpine(nSpine, corrHalfW, { kind: "chamfer_tip" }, { kind: "chamfer_tip" });
        if (!nSegs) continue;

        const nValid = nSegs.every(
          (ns) =>
            isPolyValidAgainstBoardAndEnvelopes(ns.points, ns.bbox, board, dzClearYMin, dzClearYMax, false, ctx.envelopes, 0.82, 0.82, 0.38) &&
            !allSouth.some((sp, si) => bboxesOverlap(ns.bbox, southBoxes[si], 0.38) && isPolygonGapBelow(ns.points, sp.points, 0.38, ns.bbox, southBoxes[si]))
        );
        if (!nValid) {
          ctx.seq = seqNorth;
          continue;
        }

        const northNetTag = `trench_net_${++netCounter}`;
        const nPolys = nSegs.map((s) => ({ points: s.points, bbox: s.bbox }));
        const nTrenchPieces = nSegs.map((s, idx) =>
          makeTrenchPiece(ctx, s.points, `Sap Entrenchment ${placedGroups + 1} Bay ${idx + 1} B`, northNetTag, ["chevron_entrenchment"])
        );
        const nParapets = buildIntermittentParapetPieces(
          ctx, nSegs, [...nPolys, ...southPolys], board, dzClearYMin, dzClearYMax, ctx.envelopes, 0.82, 0.82, `Entrenchment ${placedGroups + 1} B`, 1
        ).filter((np) => {
          const npBB = computePointsBBox(np.points);
          return !allSouth.some((sp, si) => bboxesOverlap(npBB, southBoxes[si], 0.3) && isPolygonGapBelow(np.points, sp.points, 0.3, npBB, southBoxes[si]));
        });

        for (const p of [...allSouth, ...nTrenchPieces, ...nParapets]) registerPlacedGroup(ctx, [p]);
        acceptedAnchors.push(center, nCenter);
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
