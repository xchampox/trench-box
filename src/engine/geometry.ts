import type {
  BaseShape,
  LoSInterval25D,
  LoSRaySample25D,
  LoSResult25D,
  LoSStatus,
  Point2D,
  StatusFlagDef,
  TerrainFootprintShape,
  TerrainPiece,
  UnitAura,
  UnitProfile,
  UnitState,
} from "./types";

export const MM_PER_INCH = 25.4;

export function mmToInches(mm: number): number {
  return mm / MM_PER_INCH;
}

export function normalizeDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function getBaseRadiiInches(base: BaseShape): {
  rx: number;
  ry: number;
  isRound: boolean;
} {
  if (base.kind === "round") {
    const r = mmToInches(base.mm) / 2;
    return { rx: r, ry: r, isRound: true };
  }
  return {
    rx: mmToInches(base.widthMm) / 2,
    ry: mmToInches(base.lengthMm) / 2,
    isRound: false,
  };
}

export function formatBaseLabel(base: BaseShape): string {
  if (base.kind === "round") {
    return `${base.mm}mm Round`;
  }
  return `${base.widthMm}×${base.lengthMm}mm Oval`;
}

/**
 * Transforms a local base coordinate (where +y is forward/North at rot=0 and +x is right/East)
 * into world coordinates (+x East, +y North) under a clockwise rotation of `rotDeg` degrees.
 */
export function localToWorld(
  local: Point2D,
  center: Point2D,
  rotDeg: number
): Point2D {
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: center.x + local.x * cos + local.y * sin,
    y: center.y - local.x * sin + local.y * cos,
  };
}

/**
 * Inverse of `localToWorld`: maps world coordinates into local base coordinates
 * under clockwise rotation `rotDeg`.
 */
export function worldToLocal(
  world: Point2D,
  center: Point2D,
  rotDeg: number
): Point2D {
  const dx = world.x - center.x;
  const dy = world.y - center.y;
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: dx * cos - dy * sin,
    y: dx * sin + dy * cos,
  };
}

export function distance2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export interface PolylineClampResult {
  point: Point2D;
  totalLength: number;
  clampedLength: number;
  overshoot: number;
  isClamped: boolean;
  clampedPath: Point2D[];
  overshootPath: Point2D[];
}

export function totalPolylineLength(points: Point2D[]): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distance2D(points[i - 1], points[i]);
  }
  return total;
}

/**
 * Evaluates a multi-segment movement polyline `[start, ...waypoints, cursor]`
 * against `maxDist` (in inches), returning the exact clamped `{ x, y }` point,
 * overshoot distance, and split sub-polylines (`0..maxDist` and `maxDist..cursor`).
 */
export function pointAtDistanceAlongPolyline(
  points: Point2D[],
  maxDist: number
): PolylineClampResult {
  if (points.length === 0) {
    return {
      point: { x: 0, y: 0 },
      totalLength: 0,
      clampedLength: 0,
      overshoot: 0,
      isClamped: false,
      clampedPath: [],
      overshootPath: [],
    };
  }

  if (points.length === 1) {
    const p = { x: points[0].x, y: points[0].y };
    return {
      point: p,
      totalLength: 0,
      clampedLength: 0,
      overshoot: 0,
      isClamped: false,
      clampedPath: [p],
      overshootPath: [],
    };
  }

  const cap = Math.max(0, maxDist);
  const totalLength = totalPolylineLength(points);

  if (totalLength <= cap + 1e-6) {
    const last = points[points.length - 1];
    return {
      point: { x: last.x, y: last.y },
      totalLength,
      clampedLength: totalLength,
      overshoot: 0,
      isClamped: false,
      clampedPath: points.map((p) => ({ x: p.x, y: p.y })),
      overshootPath: [],
    };
  }

  if (cap <= 1e-9) {
    const start = { x: points[0].x, y: points[0].y };
    return {
      point: start,
      totalLength,
      clampedLength: 0,
      overshoot: totalLength,
      isClamped: true,
      clampedPath: [start],
      overshootPath: points.map((p) => ({ x: p.x, y: p.y })),
    };
  }

  let accumulated = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = distance2D(a, b);
    if (segLen <= 1e-9) continue;

    if (accumulated + segLen >= cap - 1e-9) {
      const remain = Math.max(0, cap - accumulated);
      const t = Math.max(0, Math.min(1, remain / segLen));
      const capPoint: Point2D = {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      };
      const clampedPath = [
        ...points.slice(0, i + 1).map((p) => ({ x: p.x, y: p.y })),
        capPoint,
      ];
      const overshootPath = [
        capPoint,
        ...points.slice(i + 1).map((p) => ({ x: p.x, y: p.y })),
      ];
      return {
        point: capPoint,
        totalLength,
        clampedLength: cap,
        overshoot: Math.max(0, totalLength - cap),
        isClamped: true,
        clampedPath,
        overshootPath,
      };
    }
    accumulated += segLen;
  }

  const fallback = points[points.length - 1];
  return {
    point: { x: fallback.x, y: fallback.y },
    totalLength,
    clampedLength: totalLength,
    overshoot: 0,
    isClamped: false,
    clampedPath: points.map((p) => ({ x: p.x, y: p.y })),
    overshootPath: [],
  };
}

export function pointInBase(
  point: Point2D,
  center: Point2D,
  rotDeg: number,
  base: BaseShape
): boolean {
  if (base.kind === "round") {
    const r = mmToInches(base.mm) / 2;
    return distance2D(point, center) <= r;
  }
  const rx = mmToInches(base.widthMm) / 2;
  const ry = mmToInches(base.lengthMm) / 2;
  if (rx <= 0 || ry <= 0) return false;
  const local = worldToLocal(point, center, rotDeg);
  const nx = local.x / rx;
  const ny = local.y / ry;
  return nx * nx + ny * ny <= 1;
}

/**
 * Samples `sampleCount` points around a round or rotated oval base perimeter in world space.
 * Index 0 starts at the forward facing notch (local +y).
 */
export function sampleBasePerimeter(
  center: Point2D,
  rotDeg: number,
  base: BaseShape,
  sampleCount = 96
): Point2D[] {
  const { rx, ry } = getBaseRadiiInches(base);
  const pts: Point2D[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const theta = (i / sampleCount) * Math.PI * 2;
    const local = {
      x: rx * Math.sin(theta),
      y: ry * Math.cos(theta),
    };
    pts.push(localToWorld(local, center, rotDeg));
  }
  return pts;
}

/**
 * Measures horizontal 2D base-edge to base-edge distance in inches and returns
 * the closest perimeter points on each base (0 if overlapping).
 */
export function measureBaseEdgeGap2D(
  a: { center: Point2D; rot: number; base: BaseShape },
  b: { center: Point2D; rot: number; base: BaseShape },
  sampleCount = 96
): { gap2D: number; pointA: Point2D; pointB: Point2D } {
  if (a.base.kind === "round" && b.base.kind === "round") {
    const r1 = mmToInches(a.base.mm) / 2;
    const r2 = mmToInches(b.base.mm) / 2;
    const dx = b.center.x - a.center.x;
    const dy = b.center.y - a.center.y;
    const centerDist = Math.hypot(dx, dy);
    const ux = centerDist > 1e-6 ? dx / centerDist : 0;
    const uy = centerDist > 1e-6 ? dy / centerDist : 1;
    return {
      gap2D: Math.max(0, centerDist - r1 - r2),
      pointA: { x: a.center.x + ux * r1, y: a.center.y + uy * r1 },
      pointB: { x: b.center.x - ux * r2, y: b.center.y - uy * r2 },
    };
  }

  const ptsA = sampleBasePerimeter(a.center, a.rot, a.base, sampleCount);
  const ptsB = sampleBasePerimeter(b.center, b.rot, b.base, sampleCount);

  let overlapping =
    pointInBase(a.center, b.center, b.rot, b.base) ||
    pointInBase(b.center, a.center, a.rot, a.base);

  if (!overlapping) {
    for (const pa of ptsA) {
      if (pointInBase(pa, b.center, b.rot, b.base)) {
        overlapping = true;
        break;
      }
    }
  }
  if (!overlapping) {
    for (const pb of ptsB) {
      if (pointInBase(pb, a.center, a.rot, a.base)) {
        overlapping = true;
        break;
      }
    }
  }

  let minDistSq = Number.POSITIVE_INFINITY;
  let bestA: Point2D = ptsA[0] ?? a.center;
  let bestB: Point2D = ptsB[0] ?? b.center;

  for (let i = 0; i < ptsA.length; i++) {
    const pa = ptsA[i];
    for (let j = 0; j < ptsB.length; j++) {
      const pb = ptsB[j];
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestA = pa;
        bestB = pb;
      }
    }
  }

  return {
    gap2D: overlapping ? 0 : Math.sqrt(minDistSq),
    pointA: bestA,
    pointB: bestB,
  };
}

export function measureBaseEdgeGap3D(
  horizGap: number,
  z1: number,
  z2: number
): number {
  return Math.hypot(horizGap, z2 - z1);
}

export function getEffectiveSilhouetteHeight(
  profile: UnitProfile,
  state: UnitState,
  statusFlags: StatusFlagDef[]
): number {
  const halves = statusFlags.some(
    (def) => def.halvesHeight && state.flags.includes(def.id)
  );
  return halves ? profile.silhouetteHeight * 0.5 : profile.silhouetteHeight;
}

/* ============================================================================
 * Polygon Geometry & Footprint Builders
 * ========================================================================== */

export function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function distanceToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return distance2D(p, a);
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

export function distanceToPolygonEdges(
  p: Point2D,
  polygon: Point2D[]
): number {
  if (polygon.length === 0) return Number.POSITIVE_INFINITY;
  if (polygon.length === 1) return distance2D(p, polygon[0]);
  let minD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const d = distanceToSegment(p, a, b);
    if (d < minD) minD = d;
  }
  return minD;
}

export function polygonCentroid(points: Point2D[]): Point2D {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length < 3) {
    const sum = points.reduce(
      (acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }),
      { x: 0, y: 0 }
    );
    return { x: sum.x / points.length, y: sum.y / points.length };
  }

  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % points.length];
    const cross = p0.x * p1.y - p1.x * p0.y;
    twiceArea += cross;
    cx += (p0.x + p1.x) * cross;
    cy += (p0.y + p1.y) * cross;
  }

  if (Math.abs(twiceArea) < 1e-6) {
    const sum = points.reduce(
      (acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }),
      { x: 0, y: 0 }
    );
    return { x: sum.x / points.length, y: sum.y / points.length };
  }

  const factor = 1 / (3 * twiceArea);
  return {
    x: cx * factor,
    y: cy * factor,
  };
}

export function translatePolygon(
  points: Point2D[],
  dx: number,
  dy: number
): Point2D[] {
  return points.map((p) => ({
    x: roundCoord(p.x + dx),
    y: roundCoord(p.y + dy),
  }));
}

/**
 * Rotates polygon vertices clockwise around their centroid in world coordinates
 * (+x East, +y North).
 */
export function rotatePolygonAroundCentroid(
  points: Point2D[],
  deltaDeg: number
): Point2D[] {
  const center = polygonCentroid(points);
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return points.map((p) => {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    return {
      x: roundCoord(center.x + dx * cos + dy * sin),
      y: roundCoord(center.y - dx * sin + dy * cos),
    };
  });
}

export function roundCoord(val: number): number {
  return Math.round(val * 1000) / 1000;
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function parseAuraRadiiInput(raw: string): UnitAura[] {
  if (!raw.trim()) return [];
  const parts = raw.split(",");
  const seen = new Set<number>();
  const result: UnitAura[] = [];

  for (const part of parts) {
    const cleaned = part.replace(/[^0-9.]/g, "").trim();
    if (!cleaned) continue;
    const val = Number.parseFloat(cleaned);
    if (Number.isFinite(val) && val > 0 && val <= 96) {
      const rounded = Math.round(val * 100) / 100;
      if (!seen.has(rounded)) {
        seen.add(rounded);
        result.push({
          radiusInches: rounded,
          label: `${rounded}" Aura`,
        });
      }
    }
  }
  return result;
}

export function formatAuraRadiiInput(auras: UnitAura[]): string {
  return auras.map((a) => `${a.radiusInches}`).join(", ");
}

/**
 * Returns the visually topmost TerrainPiece (reverse draw order) whose polygon
 * contains `point`, or `null` if on open ground.
 */
export function getTopmostTerrainAtPoint(
  point: Point2D,
  terrain: TerrainPiece[]
): TerrainPiece | null {
  for (let i = terrain.length - 1; i >= 0; i--) {
    const piece = terrain[i];
    if (pointInPolygon(point, piece.points)) {
      return piece;
    }
  }
  return null;
}

/**
 * Returns `floorZ` of the visually topmost terrain polygon containing `point`,
 * or `0` if on open ground.
 */
export function getTerrainFloorAtPoint(
  point: Point2D,
  terrain: TerrainPiece[]
): number {
  const piece = getTopmostTerrainAtPoint(point, terrain);
  return piece ? piece.floorZ : 0;
}

/* ============================================================================
 * 2.5D Vertical Line-of-Sight Raycasting
 * ========================================================================== */

export const LOS_EPSILON = 1e-3;

export interface ComputeLoS25DInput {
  observerProfile: UnitProfile;
  observerState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState;
  terrain: TerrainPiece[];
  statusFlags: StatusFlagDef[];
}

function collectSegmentEdgeParamTs(
  p1: Point2D,
  p2: Point2D,
  v0: Point2D,
  v1: Point2D,
  outTs: number[]
): void {
  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = v1.x - v0.x;
  const sy = v1.y - v0.y;
  const qpx = v0.x - p1.x;
  const qpy = v0.y - p1.y;

  const rxs = rx * sy - ry * sx;
  const qpxr = qpx * ry - qpy * rx;

  if (Math.abs(rxs) > 1e-9) {
    const t = (qpx * sy - qpy * sx) / rxs;
    const u = qpxr / rxs;
    if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
      outTs.push(Math.max(0, Math.min(1, t)));
    }
    return;
  }

  // Collinear overlap: push projected endpoints of v0..v1 onto p1..p2
  if (Math.abs(qpxr) <= 1e-7) {
    const rLenSq = rx * rx + ry * ry;
    if (rLenSq <= 1e-12) return;
    const t0 = (qpx * rx + qpy * ry) / rLenSq;
    const t1 = ((v1.x - p1.x) * rx + (v1.y - p1.y) * ry) / rLenSq;
    if (t0 >= -1e-7 && t0 <= 1 + 1e-7) {
      outTs.push(Math.max(0, Math.min(1, t0)));
    }
    if (t1 >= -1e-7 && t1 <= 1 + 1e-7) {
      outTs.push(Math.max(0, Math.min(1, t1)));
    }
  }
}

function evaluateTerrainPointElevation(
  pt: Point2D,
  terrain: TerrainPiece[]
): {
  floorZ: number;
  obstacleTop: number;
  terrainId: string | null;
  label: string;
} {
  const matching: TerrainPiece[] = [];
  for (let i = 0; i < terrain.length; i++) {
    if (pointInPolygon(pt, terrain[i].points)) {
      matching.push(terrain[i]);
    }
  }

  if (matching.length === 0) {
    return {
      floorZ: 0,
      obstacleTop: 0,
      terrainId: null,
      label: "Open Ground",
    };
  }

  const topmost = matching[matching.length - 1];
  const hasExcavation = matching.some((p) => p.floorZ < 0);
  const naturalSurface = hasExcavation
    ? Math.min(...matching.map((p) => p.floorZ))
    : 0;

  let bestBlocker = topmost;
  for (const piece of matching) {
    if (piece.blockingZ >= bestBlocker.blockingZ) {
      bestBlocker = piece;
    }
  }

  const obstacleTop = Math.max(naturalSurface, bestBlocker.blockingZ);

  return {
    floorZ: topmost.floorZ,
    obstacleTop,
    terrainId: bestBlocker.id,
    label: bestBlocker.label,
  };
}

/**
 * Slices the 2D base-edge segment `p1 -> p2` across all terrain polygons and
 * open-ground intervals, then evaluates 2.5D vertical sight rays from Observer
 * eye (`z1 + h1`) to Target `[z2, z2 + h2]`.
 */
export function computeLoS25D(input: ComputeLoS25DInput): LoSResult25D {
  const {
    observerProfile,
    observerState,
    targetProfile,
    targetState,
    terrain,
    statusFlags,
  } = input;

  const gapInfo = measureBaseEdgeGap2D(
    {
      center: { x: observerState.x, y: observerState.y },
      rot: observerState.rot,
      base: observerProfile.base,
    },
    {
      center: { x: targetState.x, y: targetState.y },
      rot: targetState.rot,
      base: targetProfile.base,
    }
  );

  const z1 = observerState.z;
  const z2 = targetState.z;
  const h1 = getEffectiveSilhouetteHeight(
    observerProfile,
    observerState,
    statusFlags
  );
  const h2 = getEffectiveSilhouetteHeight(
    targetProfile,
    targetState,
    statusFlags
  );
  const eyeZ = z1 + h1;
  const horizGap = gapInfo.gap2D;
  const gap3D = measureBaseEdgeGap3D(horizGap, z1, z2);

  // Degenerate base-to-base contact / overlapping bases (horizGap ~ 0)
  if (horizGap <= 1e-5) {
    const contactPt: Point2D = {
      x: (gapInfo.pointA.x + gapInfo.pointB.x) * 0.5,
      y: (gapInfo.pointA.y + gapInfo.pointB.y) * 0.5,
    };
    const obsFloor = getTerrainFloorAtPoint(
      { x: observerState.x, y: observerState.y },
      terrain
    );
    const tgtFloor = getTerrainFloorAtPoint(
      { x: targetState.x, y: targetState.y },
      terrain
    );

    // Check if both centers sit inside a shared taller solid obstacle
    let sharedBlocker: TerrainPiece | null = null;
    for (const piece of terrain) {
      if (
        pointInPolygon({ x: observerState.x, y: observerState.y }, piece.points) &&
        pointInPolygon({ x: targetState.x, y: targetState.y }, piece.points)
      ) {
        if (!sharedBlocker || piece.blockingZ > sharedBlocker.blockingZ) {
          sharedBlocker = piece;
        }
      }
    }

    const obstacleTop = sharedBlocker
      ? sharedBlocker.blockingZ
      : Math.min(obsFloor, tgtFloor, 0);
    const interval: LoSInterval25D = {
      dStart: 0,
      dEnd: 0,
      floorZ: obsFloor,
      obstacleTop,
      terrainId: sharedBlocker?.id ?? null,
      label: sharedBlocker?.label ?? "Contact",
    };

    const thresh = obstacleTop - LOS_EPSILON;
    const eyeBlocked = eyeZ < thresh;
    const evalZeroRay = (targetZ: number): LoSRaySample25D => {
      const clear = !eyeBlocked && targetZ >= thresh;
      return {
        targetZ,
        clear,
        clipDist: clear ? null : 0,
        clipZ: clear ? null : Math.min(eyeZ, obstacleTop),
      };
    };

    const topRay = evalZeroRay(z2 + h2);
    const midRay = evalZeroRay(z2 + h2 * 0.5);
    const baseRay = evalZeroRay(z2);
    const minVisibleTargetZ = eyeBlocked ? Number.POSITIVE_INFINITY : thresh;
    const status: LoSStatus =
      topRay.clear && baseRay.clear
        ? "CLEAR"
        : topRay.clear
        ? "PARTIAL"
        : "BLOCKED";

    return {
      observerId: observerProfile.id,
      targetId: targetProfile.id,
      p1: contactPt,
      p2: contactPt,
      horizGap: 0,
      gap3D,
      z1,
      h1,
      eyeZ,
      z2,
      h2,
      minVisibleTargetZ,
      status,
      intervals: [interval],
      topRay,
      midRay,
      baseRay,
    };
  }

  const p1 = gapInfo.pointA;
  const p2 = gapInfo.pointB;
  const segLen = Math.max(1e-5, distance2D(p1, p2));

  // 1. Collect all intersection breakpoints t in [0, 1] across all terrain edges
  const rawTs: number[] = [0, 1];
  for (const piece of terrain) {
    const pts = piece.points;
    if (pts.length < 3) continue;
    for (let i = 0; i < pts.length; i++) {
      const v0 = pts[i];
      const v1 = pts[(i + 1) % pts.length];
      collectSegmentEdgeParamTs(p1, p2, v0, v1, rawTs);
    }
  }

  rawTs.sort((a, b) => a - b);
  const uniqueTs: number[] = [];
  for (const t of rawTs) {
    if (
      uniqueTs.length === 0 ||
      t - uniqueTs[uniqueTs.length - 1] > 1e-6
    ) {
      uniqueTs.push(t);
    }
  }
  if (uniqueTs[uniqueTs.length - 1] < 1 - 1e-6) {
    uniqueTs.push(1);
  } else {
    uniqueTs[uniqueTs.length - 1] = 1;
  }

  // 2. Build & merge exact [dStart, dEnd] elevation intervals
  const intervals: LoSInterval25D[] = [];
  for (let i = 0; i < uniqueTs.length - 1; i++) {
    const t0 = uniqueTs[i];
    const t1 = uniqueTs[i + 1];
    const dStart = t0 * segLen;
    const dEnd = t1 * segLen;
    if (dEnd - dStart <= 1e-5) continue;

    const tMid = (t0 + t1) * 0.5;
    const midPt: Point2D = {
      x: p1.x + (p2.x - p1.x) * tMid,
      y: p1.y + (p2.y - p1.y) * tMid,
    };

    const elev = evaluateTerrainPointElevation(midPt, terrain);
    const prev = intervals[intervals.length - 1];
    if (
      prev &&
      prev.terrainId === elev.terrainId &&
      Math.abs(prev.floorZ - elev.floorZ) < 1e-6 &&
      Math.abs(prev.obstacleTop - elev.obstacleTop) < 1e-6
    ) {
      prev.dEnd = dEnd;
    } else {
      intervals.push({
        dStart,
        dEnd,
        floorZ: elev.floorZ,
        obstacleTop: elev.obstacleTop,
        terrainId: elev.terrainId,
        label: elev.label,
      });
    }
  }

  if (intervals.length === 0) {
    intervals.push({
      dStart: 0,
      dEnd: segLen,
      floorZ: 0,
      obstacleTop: 0,
      terrainId: null,
      label: "Open Ground",
    });
  }

  // 3. Analytic minimum visible target Z across all obstacle intervals
  let eyeSubmergedAtOrigin = false;
  let maxRequiredSlope = Number.NEGATIVE_INFINITY;

  for (const iv of intervals) {
    const thresh = iv.obstacleTop - LOS_EPSILON;
    if (iv.dStart <= 1e-6 && eyeZ < thresh) {
      eyeSubmergedAtOrigin = true;
      break;
    }
    if (iv.dStart > 1e-6) {
      maxRequiredSlope = Math.max(maxRequiredSlope, (thresh - eyeZ) / iv.dStart);
    }
    if (iv.dEnd > 1e-6) {
      maxRequiredSlope = Math.max(maxRequiredSlope, (thresh - eyeZ) / iv.dEnd);
    }
  }

  const minVisibleTargetZ = eyeSubmergedAtOrigin
    ? Number.POSITIVE_INFINITY
    : maxRequiredSlope === Number.NEGATIVE_INFINITY
    ? Number.NEGATIVE_INFINITY
    : eyeZ + maxRequiredSlope * segLen;

  // 4. Evaluate top, mid, and base sight rays with exact first-hit clip coordinates
  const evaluateRay = (targetZ: number): LoSRaySample25D => {
    const rayAt = (d: number): number =>
      eyeZ + (targetZ - eyeZ) * (d / segLen);

    for (const iv of intervals) {
      const thresh = iv.obstacleTop - LOS_EPSILON;
      const zStart = rayAt(iv.dStart);
      const zEnd = rayAt(iv.dEnd);

      if (zStart < thresh) {
        return {
          targetZ,
          clear: false,
          clipDist: iv.dStart,
          clipZ: zStart,
        };
      }
      if (zEnd < thresh) {
        const dz = zEnd - zStart;
        const frac =
          Math.abs(dz) > 1e-9
            ? Math.max(0, Math.min(1, (thresh - zStart) / dz))
            : 0;
        const clipDist = iv.dStart + frac * (iv.dEnd - iv.dStart);
        return {
          targetZ,
          clear: false,
          clipDist,
          clipZ: iv.obstacleTop,
        };
      }
    }

    return {
      targetZ,
      clear: true,
      clipDist: null,
      clipZ: null,
    };
  };

  const topRay = evaluateRay(z2 + h2);
  const midRay = evaluateRay(z2 + h2 * 0.5);
  const baseRay = evaluateRay(z2);

  const anyVisible =
    !eyeSubmergedAtOrigin && minVisibleTargetZ <= z2 + h2 + 1e-6;
  const fullVisible =
    !eyeSubmergedAtOrigin &&
    topRay.clear &&
    baseRay.clear &&
    minVisibleTargetZ <= z2 + 1e-6;

  let status: LoSStatus;
  if (fullVisible) {
    status = "CLEAR";
  } else if (anyVisible || topRay.clear || midRay.clear || baseRay.clear) {
    status = "PARTIAL";
  } else {
    status = "BLOCKED";
  }

  return {
    observerId: observerProfile.id,
    targetId: targetProfile.id,
    p1,
    p2,
    horizGap,
    gap3D,
    z1,
    h1,
    eyeZ,
    z2,
    h2,
    minVisibleTargetZ,
    status,
    intervals,
    topRay,
    midRay,
    baseRay,
  };
}

export function buildTerrainFootprint(
  shape: TerrainFootprintShape,
  center: Point2D
): Point2D[] {
  const cx = center.x;
  const cy = center.y;

  switch (shape) {
    case "box_6x6": {
      const hw = 3;
      const hh = 3;
      return [
        { x: cx - hw, y: cy - hh },
        { x: cx + hw, y: cy - hh },
        { x: cx + hw, y: cy + hh },
        { x: cx - hw, y: cy + hh },
      ].map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
    }

    case "l_ruin_8x5": {
      // 8" wide x 5" deep L-shaped corner ruin (2.25" wing thickness)
      const ox = cx - 4;
      const oy = cy - 2.5;
      return [
        { x: ox, y: oy },
        { x: ox + 8, y: oy },
        { x: ox + 8, y: oy + 2.25 },
        { x: ox + 2.25, y: oy + 2.25 },
        { x: ox + 2.25, y: oy + 5 },
        { x: ox, y: oy + 5 },
      ].map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
    }

    case "strip_8x2_5": {
      const hw = 4;
      const hh = 1.25;
      return [
        { x: cx - hw, y: cy - hh },
        { x: cx + hw, y: cy - hh },
        { x: cx + hw, y: cy + hh },
        { x: cx - hw, y: cy + hh },
      ].map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
    }

    case "crater_4": {
      // 4" diameter (radius ~2") slightly irregular 8-point crater polygon
      const radii = [2.05, 1.85, 2.1, 1.9, 2.0, 1.82, 2.08, 1.88];
      return radii.map((r, i) => {
        const theta = (i / radii.length) * Math.PI * 2;
        return {
          x: roundCoord(cx + r * Math.cos(theta)),
          y: roundCoord(cy + r * Math.sin(theta)),
        };
      });
    }
  }
}
