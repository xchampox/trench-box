import type {
  BaseShape,
  BoardConfig,
  MeleeEngagementPair,
  MovementRulesConfig,
  Point2D,
  Side,
  StatusFlagDef,
  TerrainFootprintShape,
  TerrainPiece,
  UnitAura,
  UnitProfile,
  UnitState,
} from "../types";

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

export function basePerimeterPointAtAngle(
  center: Point2D,
  rotDeg: number,
  base: BaseShape,
  thetaRad: number
): Point2D {
  const { rx, ry } = getBaseRadiiInches(base);
  return localToWorld(
    {
      x: rx * Math.sin(thetaRad),
      y: ry * Math.cos(thetaRad),
    },
    center,
    rotDeg
  );
}

/**
 * Exact convex support function of a round or rotated oval base in world unit direction `worldDir`.
 * Returns `max_{p in Base - center} (p · worldDir)` in inches.
 */
export function baseSupportRadiusInWorldDir(
  rotDeg: number,
  base: BaseShape,
  worldDir: Point2D
): number {
  if (base.kind === "round") {
    return mmToInches(base.mm) / 2;
  }
  const { rx, ry } = getBaseRadiiInches(base);
  const localDir = worldToLocal(worldDir, { x: 0, y: 0 }, rotDeg);
  return Math.hypot(rx * localDir.x, ry * localDir.y);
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
 * Exact separating-axis interior overlap check between any two round or rotated oval bases.
 * Returns true iff the open interiors of the two bases intersect (strictly positive penetration).
 */
export function areBasesOverlapping2D(
  a: { center: Point2D; rot: number; base: BaseShape },
  b: { center: Point2D; rot: number; base: BaseShape },
  overlapTolerance = 1e-4
): boolean {
  if (a.base.kind === "round" && b.base.kind === "round") {
    const rSum = mmToInches(a.base.mm) / 2 + mmToInches(b.base.mm) / 2;
    return distance2D(a.center, b.center) < rSum - overlapTolerance;
  }
  const dx = a.center.x - b.center.x;
  const dy = a.center.y - b.center.y;
  const sampleDirs = 96;
  // Because both shapes are centrally symmetric convex sets, checking phi in [0, pi)
  // via |d · n| >= hA(n) + hB(n) covers all separating hyperplanes on the unit circle.
  let maxSep = Number.NEGATIVE_INFINITY;
  let bestPhi = 0;
  for (let k = 0; k < sampleDirs; k++) {
    const phi = (k / sampleDirs) * Math.PI;
    const dir = { x: Math.cos(phi), y: Math.sin(phi) };
    const proj = Math.abs(dx * dir.x + dy * dir.y);
    const sup =
      baseSupportRadiusInWorldDir(a.rot, a.base, dir) +
      baseSupportRadiusInWorldDir(b.rot, b.base, dir);
    const sep = proj - sup;
    if (sep >= -overlapTolerance) {
      return false;
    }
    if (sep > maxSep) {
      maxSep = sep;
      bestPhi = phi;
    }
  }

  // Sub-angle refinement around best candidate separating normal
  let step = Math.PI / sampleDirs;
  for (let iter = 0; iter < 8; iter++) {
    step *= 0.5;
    for (const candidatePhi of [bestPhi - step, bestPhi + step]) {
      const dir = { x: Math.cos(candidatePhi), y: Math.sin(candidatePhi) };
      const sep =
        Math.abs(dx * dir.x + dy * dir.y) -
        (baseSupportRadiusInWorldDir(a.rot, a.base, dir) +
          baseSupportRadiusInWorldDir(b.rot, b.base, dir));
      if (sep >= -overlapTolerance) {
        return false;
      }
      if (sep > maxSep) {
        maxSep = sep;
        bestPhi = candidatePhi;
      }
    }
  }

  return true;
}

/**
 * Measures horizontal 2D base-edge to base-edge distance in inches and returns
 * the closest perimeter points on each base (0 if overlapping).
 * Uses 96-point perimeter sampling followed by fast local angle refinement so rotated
 * oval-to-oval flush contacts measure exact 0.00" across all rotation angles.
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
    areBasesOverlapping2D(a, b, 1e-5) ||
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
  let bestI = 0;
  let bestJ = 0;

  for (let i = 0; i < ptsA.length; i++) {
    const pa = ptsA[i];
    for (let j = 0; j < ptsB.length; j++) {
      const pb = ptsB[j];
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestI = i;
        bestJ = j;
      }
    }
  }

  let thetaA = (bestI / sampleCount) * Math.PI * 2;
  let thetaB = (bestJ / sampleCount) * Math.PI * 2;
  let bestA: Point2D = ptsA[bestI] ?? a.center;
  let bestB: Point2D = ptsB[bestJ] ?? b.center;

  // Sub-sample local coordinate refinement on smooth ellipse perimeters
  if (!overlapping && sampleCount > 0) {
    let step = (Math.PI * 2) / sampleCount;
    for (let iter = 0; iter < 8; iter++) {
      step *= 0.5;
      for (const candThetaA of [thetaA - step, thetaA + step]) {
        const pa = basePerimeterPointAtAngle(a.center, a.rot, a.base, candThetaA);
        const dx = bestB.x - pa.x;
        const dy = bestB.y - pa.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDistSq) {
          minDistSq = dSq;
          thetaA = candThetaA;
          bestA = pa;
        }
      }
      for (const candThetaB of [thetaB - step, thetaB + step]) {
        const pb = basePerimeterPointAtAngle(b.center, b.rot, b.base, candThetaB);
        const dx = pb.x - bestA.x;
        const dy = pb.y - bestA.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDistSq) {
          minDistSq = dSq;
          thetaB = candThetaB;
          bestB = pb;
        }
      }
    }
  }

  const rawGap = overlapping ? 0 : Math.sqrt(minDistSq);
  return {
    gap2D: rawGap < 2.5e-3 ? 0 : rawGap,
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

/**
 * Checks whether a unit is marked non-blocking / inactive (e.g. Out of Action)
 * via ruleset statusFlags (`def.nonBlocking`) or fallback `"ooa"` flag.
 */
export function isUnitNonBlocking(
  state: UnitState,
  statusFlags: readonly StatusFlagDef[]
): boolean {
  for (const def of statusFlags) {
    if (def.nonBlocking && state.flags.includes(def.id)) {
      return true;
    }
  }
  return state.flags.includes("ooa");
}

/**
 * Returns true iff vertical spans `[zA, zA + hA]` and `[zB, zB + hB]` strictly overlap
 * (so a z=0", h=1.5" ground unit does not collide with a z=+3.0" upper-floor unit).
 */
export function areVerticalSpansOverlapping(
  zA: number,
  hA: number,
  zB: number,
  hB: number
): boolean {
  return zA < zB + hB - 1e-4 && zB < zA + hA - 1e-4;
}

export interface UnitFootprint3D {
  id: string;
  side?: Side;
  center: Point2D;
  rot: number;
  base: BaseShape;
  z: number;
  effHeight: number;
}

/**
 * Tiny separation margin (0.0015" = 0.038mm) so 3-decimal `roundCoord` quantization
 * never re-introduces interior overlap while `measureBaseEdgeGap2D` resolves to exact `0.00"`.
 */
export const FLUSH_CONTACT_MARGIN_IN = 1.5e-3;

/**
 * Computes the exact Minimum Translation Vector (MTV) `{ x, y }` to push `moving`
 * out of `blocker` (optionally inflated by `extraBufferInches` via Minkowski disk sum)
 * into flush contact, or `null` if they do not violate the required separation.
 * Works across round-round, round-oval, and rotated oval-oval bases.
 */
export function computeBaseOverlapMTV(
  moving: { center: Point2D; rot: number; base: BaseShape },
  blocker: { center: Point2D; rot: number; base: BaseShape },
  approachFrom?: Point2D,
  extraBufferInches = 0
): Point2D | null {
  const extra = Math.max(0, extraBufferInches);
  const dx = moving.center.x - blocker.center.x;
  const dy = moving.center.y - blocker.center.y;
  const centerDist = Math.hypot(dx, dy);

  const resolveFallbackApproachUnit = (): Point2D => {
    if (approachFrom) {
      const ax = approachFrom.x - blocker.center.x;
      const ay = approachFrom.y - blocker.center.y;
      const aLen = Math.hypot(ax, ay);
      if (aLen > 1e-5) {
        return { x: ax / aLen, y: ay / aLen };
      }
    }
    return { x: 0, y: -1 };
  };

  if (moving.base.kind === "round" && blocker.base.kind === "round") {
    const minDist =
      mmToInches(moving.base.mm) / 2 +
      mmToInches(blocker.base.mm) / 2 +
      extra;
    if (centerDist >= minDist - 1e-5) {
      return null;
    }
    if (centerDist > 1e-5) {
      const push = minDist + FLUSH_CONTACT_MARGIN_IN - centerDist;
      return {
        x: (dx / centerDist) * push,
        y: (dy / centerDist) * push,
      };
    }
    const u = resolveFallbackApproachUnit();
    const targetDist = minDist + FLUSH_CONTACT_MARGIN_IN;
    return {
      x: blocker.center.x + u.x * targetDist - moving.center.x,
      y: blocker.center.y + u.y * targetDist - moving.center.y,
    };
  }

  // Degenerate dead-center drop for oval/round pairs: slide back along approach ray `u`
  // to exact ray-tangent distance t* = min_{u·n > 0} (hA(n) + hB(n) + extra) / (u·n).
  if (centerDist < 1e-4) {
    const u = resolveFallbackApproachUnit();
    const dirs = 96;
    let minT = Number.POSITIVE_INFINITY;
    let bestAngle = Math.atan2(u.y, u.x);

    for (let k = 0; k < dirs; k++) {
      const phi = (k / dirs) * Math.PI * 2;
      const n = { x: Math.cos(phi), y: Math.sin(phi) };
      const dot = u.x * n.x + u.y * n.y;
      if (dot <= 1e-3) continue;
      const sup =
        baseSupportRadiusInWorldDir(moving.rot, moving.base, n) +
        baseSupportRadiusInWorldDir(blocker.rot, blocker.base, n) +
        extra;
      const t = sup / dot;
      if (t < minT) {
        minT = t;
        bestAngle = phi;
      }
    }

    let step = (Math.PI * 2) / dirs;
    for (let iter = 0; iter < 8; iter++) {
      step *= 0.5;
      for (const candPhi of [bestAngle - step, bestAngle + step]) {
        const n = { x: Math.cos(candPhi), y: Math.sin(candPhi) };
        const dot = u.x * n.x + u.y * n.y;
        if (dot <= 1e-3) continue;
        const sup =
          baseSupportRadiusInWorldDir(moving.rot, moving.base, n) +
          baseSupportRadiusInWorldDir(blocker.rot, blocker.base, n) +
          extra;
        const t = sup / dot;
        if (t < minT) {
          minT = t;
          bestAngle = candPhi;
        }
      }
    }

    const finalDist = minT + FLUSH_CONTACT_MARGIN_IN;
    return {
      x: blocker.center.x + u.x * finalDist - moving.center.x,
      y: blocker.center.y + u.y * finalDist - moving.center.y,
    };
  }

  // General case (|d| >= 1e-4): evaluate signed separation sep(n) = (d · n) - (hA(n) + hB(n) + extra)
  // over all unit normals n on [0, 2*pi). If max_n sep(n) >= 0, bases do NOT violate separation.
  // Otherwise n* = argmax_n sep(n) is the exact Minimum Translation Vector normal!
  const dirs = 96;
  let maxSep = Number.NEGATIVE_INFINITY;
  let bestPhi = 0;

  const evalSep = (phi: number): number => {
    const n = { x: Math.cos(phi), y: Math.sin(phi) };
    const sup =
      baseSupportRadiusInWorldDir(moving.rot, moving.base, n) +
      baseSupportRadiusInWorldDir(blocker.rot, blocker.base, n) +
      extra;
    return dx * n.x + dy * n.y - sup;
  };

  for (let k = 0; k < dirs; k++) {
    const phi = (k / dirs) * Math.PI * 2;
    const sep = evalSep(phi);
    if (sep >= -1e-5) {
      return null;
    }
    if (sep > maxSep) {
      maxSep = sep;
      bestPhi = phi;
    }
  }

  let step = (Math.PI * 2) / dirs;
  for (let iter = 0; iter < 8; iter++) {
    step *= 0.5;
    for (const candPhi of [bestPhi - step, bestPhi + step]) {
      const sep = evalSep(candPhi);
      if (sep >= -1e-5) {
        return null;
      }
      if (sep > maxSep) {
        maxSep = sep;
        bestPhi = candPhi;
      }
    }
  }

  const penetration = -maxSep;
  const push = penetration + FLUSH_CONTACT_MARGIN_IN;
  return {
    x: Math.cos(bestPhi) * push,
    y: Math.sin(bestPhi) * push,
  };
}

export interface EnemyEngagementBufferSpec {
  opposingSide: Side;
  bufferInches: number;
  exemptUnitIds?: readonly string[];
}

export interface ResolveNonOverlappingInput {
  candidate: Point2D;
  rot: number;
  base: BaseShape;
  zEnd: number;
  effHeight: number;
  blockers: readonly UnitFootprint3D[];
  board?: BoardConfig;
  approachFrom?: Point2D;
  enemyEngagementBuffer?: EnemyEngagementBufferSpec;
  terrain?: readonly TerrainPiece[];
  movementRules?: MovementRulesConfig;
}

/**
 * Signed twice-area of a 2D polygon (+ for CCW in +x East / +y North, - for CW).
 */
export function signedPolygonArea2(polygon: readonly Point2D[]): number {
  if (polygon.length < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p0 = polygon[i];
    const p1 = polygon[(i + 1) % polygon.length];
    area2 += p0.x * p1.y - p1.x * p0.y;
  }
  return area2;
}

export function getPolygonEdgeOutwardNormal(
  a: Point2D,
  b: Point2D,
  isCCW: boolean
): Point2D {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return { x: 0, y: -1 };
  return isCCW
    ? { x: dy / len, y: -dx / len }
    : { x: -dy / len, y: dx / len };
}

export function transformPolygonToUnitCircleSpace(
  polygon: readonly Point2D[],
  center: Point2D,
  rotDeg: number,
  rx: number,
  ry: number
): Point2D[] {
  return polygon.map((pt) => {
    const loc = worldToLocal(pt, center, rotDeg);
    return { x: loc.x / rx, y: loc.y / ry };
  });
}

export function closestPointOnEllipseBoundaryLocal(
  pLoc: Point2D,
  rx: number,
  ry: number,
  isRound: boolean
): Point2D {
  if (isRound) {
    const d = Math.hypot(pLoc.x, pLoc.y);
    if (d <= 1e-9) return { x: 0, y: -rx };
    return { x: (pLoc.x / d) * rx, y: (pLoc.y / d) * rx };
  }

  let bestTheta = Math.atan2(pLoc.x / rx, pLoc.y / ry);
  let minDistSq = Number.POSITIVE_INFINITY;
  const samples = 48;

  for (let i = 0; i < samples; i++) {
    const theta = (i / samples) * Math.PI * 2;
    const qx = rx * Math.sin(theta);
    const qy = ry * Math.cos(theta);
    const dSq = (qx - pLoc.x) * (qx - pLoc.x) + (qy - pLoc.y) * (qy - pLoc.y);
    if (dSq < minDistSq) {
      minDistSq = dSq;
      bestTheta = theta;
    }
  }

  let step = (Math.PI * 2) / samples;
  for (let iter = 0; iter < 10; iter++) {
    step *= 0.5;
    for (const cand of [bestTheta - step, bestTheta + step]) {
      const qx = rx * Math.sin(cand);
      const qy = ry * Math.cos(cand);
      const dSq =
        (qx - pLoc.x) * (qx - pLoc.x) + (qy - pLoc.y) * (qy - pLoc.y);
      if (dSq < minDistSq) {
        minDistSq = dSq;
        bestTheta = cand;
      }
    }
  }

  return {
    x: rx * Math.sin(bestTheta),
    y: ry * Math.cos(bestTheta),
  };
}

/**
 * Exact interior overlap test between a round or rotated oval base and a 2D polygon
 * via affine transformation into the base's normalized unit-circle space
 * (`rotate(-rot) -> scale(1/rx, 1/ry)`).
 */
export function areBaseAndPolygonOverlapping2D(
  moving: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[],
  overlapTolerance = 1e-4
): boolean {
  if (polygon.length < 3) return false;
  const { rx, ry } = getBaseRadiiInches(moving.base);
  if (rx <= 0 || ry <= 0) return false;

  const tildePoly = transformPolygonToUnitCircleSpace(
    polygon,
    moving.center,
    moving.rot,
    rx,
    ry
  );
  if (pointInPolygon({ x: 0, y: 0 }, tildePoly)) {
    return true;
  }
  const normTol = overlapTolerance / Math.max(rx, ry);
  return distanceToPolygonEdges({ x: 0, y: 0 }, tildePoly) < 1 - normTol;
}

/**
 * Measures horizontal 2D base-edge to polygon-boundary gap in inches (`0` if overlapping).
 */
export function measureBaseToPolygonGap2D(
  moving: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[]
): number {
  if (polygon.length < 3) return Number.POSITIVE_INFINITY;
  if (areBaseAndPolygonOverlapping2D(moving, polygon, 1e-5)) {
    return 0;
  }
  const { rx, isRound } = getBaseRadiiInches(moving.base);
  if (isRound) {
    const raw = Math.max(0, distanceToPolygonEdges(moving.center, [...polygon]) - rx);
    return raw < 2.5e-3 ? 0 : raw;
  }

  const polyArr = [...polygon];
  const sampleCount = 96;
  let minD = Number.POSITIVE_INFINITY;
  let bestIdx = 0;

  for (let i = 0; i < sampleCount; i++) {
    const theta = (i / sampleCount) * Math.PI * 2;
    const pt = basePerimeterPointAtAngle(
      moving.center,
      moving.rot,
      moving.base,
      theta
    );
    const d = distanceToPolygonEdges(pt, polyArr);
    if (d < minD) {
      minD = d;
      bestIdx = i;
    }
  }

  let bestTheta = (bestIdx / sampleCount) * Math.PI * 2;
  let step = (Math.PI * 2) / sampleCount;
  for (let iter = 0; iter < 8; iter++) {
    step *= 0.5;
    for (const candTheta of [bestTheta - step, bestTheta + step]) {
      const pt = basePerimeterPointAtAngle(
        moving.center,
        moving.rot,
        moving.base,
        candTheta
      );
      const d = distanceToPolygonEdges(pt, polyArr);
      if (d < minD) {
        minD = d;
        bestTheta = candTheta;
      }
    }
  }

  // Also check polygon vertices to smooth ellipse perimeter
  const { ry } = getBaseRadiiInches(moving.base);
  for (const v of polygon) {
    const vLoc = worldToLocal(v, moving.center, moving.rot);
    const qLoc = closestPointOnEllipseBoundaryLocal(vLoc, rx, ry, false);
    const d = Math.hypot(vLoc.x - qLoc.x, vLoc.y - qLoc.y);
    if (d < minD) minD = d;
  }

  return minD < 2.5e-3 ? 0 : minD;
}

function computeRimOnlyBasePolygonMTV(
  moving: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[],
  isCCW: boolean,
  rx: number,
  ry: number,
  isRound: boolean,
  tildePoly: Point2D[]
): Point2D | null {
  let bestPush: Point2D | null = null;
  let maxPenetration = 0;

  for (let i = 0; i < polygon.length; i++) {
    const nextIdx = (i + 1) % polygon.length;
    const tA = tildePoly[i];
    const tB = tildePoly[nextIdx];
    const normDist = distanceToSegment({ x: 0, y: 0 }, tA, tB);
    if (normDist >= 1 - 1e-5) continue;

    const a = polygon[i];
    const b = polygon[nextIdx];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const eLenSq = ex * ex + ey * ey;
    if (eLenSq <= 1e-10) continue;

    const n = getPolygonEdgeOutwardNormal(a, b, isCCW);
    const rN = baseSupportRadiusInWorldDir(moving.rot, moving.base, n);
    const signedDist = (moving.center.x - a.x) * n.x + (moving.center.y - a.y) * n.y;

    // Locate where the ellipse's support point in direction -n projects onto segment a..b
    const nLoc = worldToLocal(n, { x: 0, y: 0 }, moving.rot);
    const contactOffsetLoc = {
      x: -(rx * rx * nLoc.x) / Math.max(1e-9, rN),
      y: -(ry * ry * nLoc.y) / Math.max(1e-9, rN),
    };
    const shiftedCenter = {
      x: moving.center.x + (rN - signedDist) * n.x,
      y: moving.center.y + (rN - signedDist) * n.y,
    };
    const contactWorld = localToWorld(
      contactOffsetLoc,
      shiftedCenter,
      moving.rot
    );
    const tProj =
      ((contactWorld.x - a.x) * ex + (contactWorld.y - a.y) * ey) / eLenSq;

    if (tProj >= 0 && tProj <= 1 && signedDist >= -rN) {
      const pen = rN - signedDist;
      if (pen > maxPenetration) {
        maxPenetration = pen;
        const pushMag = pen + FLUSH_CONTACT_MARGIN_IN;
        bestPush = { x: n.x * pushMag, y: n.y * pushMag };
      }
    } else {
      const vertex = tProj < 0 ? a : b;
      const vLoc = worldToLocal(vertex, moving.center, moving.rot);
      const normSq = (vLoc.x / rx) * (vLoc.x / rx) + (vLoc.y / ry) * (vLoc.y / ry);
      if (normSq < 1 - 1e-6) {
        const qLoc = closestPointOnEllipseBoundaryLocal(vLoc, rx, ry, isRound);
        const dxLoc = vLoc.x - qLoc.x;
        const dyLoc = vLoc.y - qLoc.y;
        const pen = Math.hypot(dxLoc, dyLoc);
        if (pen > maxPenetration && pen > 1e-8) {
          maxPenetration = pen;
          const scale = (pen + FLUSH_CONTACT_MARGIN_IN) / pen;
          bestPush = localToWorld(
            { x: dxLoc * scale, y: dyLoc * scale },
            { x: 0, y: 0 },
            moving.rot
          );
        }
      }
    }
  }

  return bestPush;
}

/**
 * Analytic Minimum Translation Vector (MTV) `{ x, y }` pushing a round or rotated oval
 * base `0.00"` flush outside an arbitrary convex or concave 2D terrain polygon, or `null`
 * if the base footprint does not overlap the polygon interior.
 */
export function computeBasePolygonOverlapMTV(
  moving: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[],
  approachFrom?: Point2D
): Point2D | null {
  if (polygon.length < 3) return null;
  const { rx, ry, isRound } = getBaseRadiiInches(moving.base);
  if (rx <= 0 || ry <= 0) return null;

  const tildePoly = transformPolygonToUnitCircleSpace(
    polygon,
    moving.center,
    moving.rot,
    rx,
    ry
  );
  const centerInside = pointInPolygon({ x: 0, y: 0 }, tildePoly);
  if (!centerInside) {
    const minNormDist = distanceToPolygonEdges({ x: 0, y: 0 }, tildePoly);
    if (minNormDist >= 1 - 1e-5) {
      return null;
    }
  }

  const isCCW = signedPolygonArea2(polygon) >= 0;

  if (!centerInside) {
    return computeRimOnlyBasePolygonMTV(
      moving,
      polygon,
      isCCW,
      rx,
      ry,
      isRound,
      tildePoly
    );
  }

  // Center is inside polygon: evaluate flush boundary exit candidates across all edges
  // (plus approach-ray entry point when approachFrom lies outside the polygon).
  const candidates: { pos: Point2D; preferApproach: boolean }[] = [];
  const polyArr = [...polygon];

  const approachVec =
    approachFrom &&
    distance2D(approachFrom, moving.center) > 1e-5
      ? {
          x: approachFrom.x - moving.center.x,
          y: approachFrom.y - moving.center.y,
        }
      : null;
  const approachUnit = approachVec
    ? {
        x: approachVec.x / Math.hypot(approachVec.x, approachVec.y),
        y: approachVec.y / Math.hypot(approachVec.x, approachVec.y),
      }
    : null;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    if (lenSq <= 1e-10) continue;

    let t =
      ((moving.center.x - a.x) * vx + (moving.center.y - a.y) * vy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const proj = { x: a.x + t * vx, y: a.y + t * vy };
    const n = getPolygonEdgeOutwardNormal(a, b, isCCW);
    const rN = baseSupportRadiusInWorldDir(moving.rot, moving.base, n);
    const pushDist = rN + FLUSH_CONTACT_MARGIN_IN;
    const facesApproach = Boolean(
      approachUnit && n.x * approachUnit.x + n.y * approachUnit.y > 0.25
    );
    candidates.push({
      pos: { x: proj.x + n.x * pushDist, y: proj.y + n.y * pushDist },
      preferApproach: facesApproach,
    });
  }

  if (approachFrom && !pointInPolygon(approachFrom, polyArr)) {
    const hitTs: number[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i];
      const b = polygon[(i + 1) % polygon.length];
      const prevLen = hitTs.length;
      collectSegmentEdgeParamTs(approachFrom, moving.center, a, b, hitTs);
      if (hitTs.length > prevLen) {
        const tHit = hitTs[hitTs.length - 1];
        const hitPt = {
          x: approachFrom.x + (moving.center.x - approachFrom.x) * tHit,
          y: approachFrom.y + (moving.center.y - approachFrom.y) * tHit,
        };
        const n = getPolygonEdgeOutwardNormal(a, b, isCCW);
        const rN = baseSupportRadiusInWorldDir(moving.rot, moving.base, n);
        candidates.push({
          pos: {
            x: hitPt.x + n.x * (rN + FLUSH_CONTACT_MARGIN_IN),
            y: hitPt.y + n.y * (rN + FLUSH_CONTACT_MARGIN_IN),
          },
          preferApproach: true,
        });
      }
    }
  }

  let bestExit: Point2D | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    let cur = { x: cand.pos.x, y: cand.pos.y };
    for (let step = 0; step < 4; step++) {
      const tPoly = transformPolygonToUnitCircleSpace(
        polygon,
        cur,
        moving.rot,
        rx,
        ry
      );
      if (pointInPolygon({ x: 0, y: 0 }, tPoly)) break;
      const rimMtv = computeRimOnlyBasePolygonMTV(
        { center: cur, rot: moving.rot, base: moving.base },
        polygon,
        isCCW,
        rx,
        ry,
        isRound,
        tPoly
      );
      if (!rimMtv) break;
      cur = { x: cur.x + rimMtv.x, y: cur.y + rimMtv.y };
    }

    if (
      !areBaseAndPolygonOverlapping2D(
        { center: cur, rot: moving.rot, base: moving.base },
        polygon,
        1e-5
      )
    ) {
      const rawDist = distance2D(moving.center, cur);
      const score = cand.preferApproach ? rawDist * 0.72 : rawDist;
      if (score < bestScore) {
        bestScore = score;
        bestExit = cur;
      }
    }
  }

  if (bestExit) {
    return {
      x: bestExit.x - moving.center.x,
      y: bestExit.y - moving.center.y,
    };
  }

  // Ultimate fallback toward approachFrom
  const fallbackDir = approachUnit ?? { x: 0, y: -1 };
  const maxR = Math.max(rx, ry) + 4;
  return {
    x: fallbackDir.x * maxR,
    y: fallbackDir.y * maxR,
  };
}

/**
 * Evaluates 3D base-edge melee engagements (`gap3D <= meleeRangeInches`) across
 * active non-blocking units on the board.
 */
export function computeMeleeEngagements(
  units: readonly UnitFootprint3D[],
  meleeRangeInches: number
): MeleeEngagementPair[] {
  const pairs: MeleeEngagementPair[] = [];
  for (let i = 0; i < units.length; i++) {
    const a = units[i];
    for (let j = i + 1; j < units.length; j++) {
      const b = units[j];
      const gapInfo = measureBaseEdgeGap2D(a, b);
      const gap3D = measureBaseEdgeGap3D(gapInfo.gap2D, a.z, b.z);
      if (gap3D <= meleeRangeInches + 1e-4) {
        pairs.push({
          unitAId: a.id,
          unitBId: b.id,
          opposing: Boolean(a.side && b.side && a.side !== b.side),
          gap2D: gapInfo.gap2D,
          gap3D,
          pointA: gapInfo.pointA,
          pointB: gapInfo.pointB,
        });
      }
    }
  }
  return pairs;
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
  return rotatePolygonAroundPivot(points, center, deltaDeg);
}

export function rotatePolygonAroundPivot(
  points: readonly Point2D[],
  pivot: Point2D,
  deltaDeg: number
): Point2D[] {
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return points.map((p) => {
    const dx = p.x - pivot.x;
    const dy = p.y - pivot.y;
    return {
      x: roundCoord(pivot.x + dx * cos + dy * sin),
      y: roundCoord(pivot.y - dx * sin + dy * cos),
    };
  });
}

/**
 * Returns all TerrainPieces belonging to the same compound group (`compoundId`),
 * or `[piece]` for standalone single-polygon terrain pieces.
 */
export function getCompoundGroupPieces(
  terrainIdOrCompoundId: string,
  terrain: readonly TerrainPiece[]
): TerrainPiece[] {
  const direct = terrain.find((p) => p.id === terrainIdOrCompoundId);
  if (direct) {
    if (direct.compoundId) {
      return terrain.filter((p) => p.compoundId === direct.compoundId);
    }
    return [direct];
  }
  const byCompound = terrain.filter(
    (p) => p.compoundId === terrainIdOrCompoundId
  );
  if (byCompound.length > 0) return byCompound;
  return terrain.filter((p) => p.objectiveId === terrainIdOrCompoundId);
}

/**
 * Computes the area-weighted centroid of a compound terrain group (falling back to
 * vertex mean for zero-area segments).
 */
export function computeTerrainPiecesCentroid(
  pieces: readonly TerrainPiece[]
): Point2D {
  if (pieces.length === 0) return { x: 0, y: 0 };
  if (pieces.length === 1) return polygonCentroid(pieces[0].points);

  let totalArea = 0;
  let sumX = 0;
  let sumY = 0;
  let vertCount = 0;
  let vSumX = 0;
  let vSumY = 0;

  for (const piece of pieces) {
    for (const pt of piece.points) {
      vSumX += pt.x;
      vSumY += pt.y;
      vertCount += 1;
    }
    if (piece.points.length < 3) continue;
    const area = Math.abs(signedPolygonArea2(piece.points)) * 0.5;
    if (area <= 1e-6) continue;
    const c = polygonCentroid(piece.points);
    totalArea += area;
    sumX += c.x * area;
    sumY += c.y * area;
  }

  if (totalArea > 1e-6) {
    return { x: sumX / totalArea, y: sumY / totalArea };
  }
  if (vertCount > 0) {
    return { x: vSumX / vertCount, y: vSumY / vertCount };
  }
  return { x: 0, y: 0 };
}

export function translateTerrainPieces(
  pieces: readonly TerrainPiece[],
  dx: number,
  dy: number
): TerrainPiece[] {
  return pieces.map((piece) => ({
    ...piece,
    points: translatePolygon(piece.points, dx, dy),
  }));
}

export function rotateTerrainPiecesAroundPivot(
  pieces: readonly TerrainPiece[],
  pivot: Point2D,
  deltaDeg: number
): TerrainPiece[] {
  return pieces.map((piece) => ({
    ...piece,
    points: rotatePolygonAroundPivot(piece.points, pivot, deltaDeg),
  }));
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

export function segmentsProperlyOrTouchIntersect(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): boolean {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  const qpX = c.x - a.x;
  const qpY = c.y - a.y;

  if (Math.abs(denom) > 1e-10) {
    const t = (qpX * sY - qpY * sX) / denom;
    const u = (qpX * rY - qpY * rX) / denom;
    return t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7;
  }
  return false;
}

export function segmentToSegmentDistance(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): number {
  if (segmentsProperlyOrTouchIntersect(a, b, c, d)) {
    return 0;
  }
  return Math.min(
    distanceToSegment(a, c, d),
    distanceToSegment(b, c, d),
    distanceToSegment(c, a, b),
    distanceToSegment(d, a, b)
  );
}

export function collectSegmentEdgeParamTs(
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

    case "wire_6x1_5": {
      const hw = 3;
      const hh = 0.75;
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
