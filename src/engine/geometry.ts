import type {
  BaseShape,
  BoardConfig,
  ClimbEvent,
  FallEvent,
  LoSInterval25D,
  LoSRaySample25D,
  LoSResult25D,
  LoSStatus,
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
const FLUSH_CONTACT_MARGIN_IN = 1.5e-3;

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

function getPolygonEdgeOutwardNormal(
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

function transformPolygonToUnitCircleSpace(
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

function closestPointOnEllipseBoundaryLocal(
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

interface SunkenWallSegment {
  a: Point2D;
  b: Point2D;
  nIn: Point2D;
}

function collectSunkenCavityPolygons(
  zEnd: number,
  terrain: readonly TerrainPiece[] | undefined,
  movementRules: MovementRulesConfig | undefined
): TerrainPiece[] {
  if (zEnd >= -1e-5 || !terrain || terrain.length === 0) return [];
  const impassableTag = movementRules?.impassableTag ?? "impassable";
  const freeStep = movementRules?.freeStepUpMaxInches ?? 1.0;
  const slopeTags = movementRules?.slopeTags ?? ["slope", "ramp"];

  const out: TerrainPiece[] = [];
  for (const piece of terrain) {
    if (piece.points.length < 3 || piece.tags.includes(impassableTag)) continue;
    const isSlope = piece.tags.some((t) => slopeTags.includes(t));
    if (
      (piece.floorZ < -1e-5 && piece.floorZ <= zEnd + freeStep + 1e-5) ||
      (isSlope && piece.floorZ >= zEnd - freeStep - 1e-5)
    ) {
      out.push(piece);
    }
  }
  return out;
}

function isSeedNearSunkenCavity(
  seed: Point2D,
  maxR: number,
  cavityPolys: readonly TerrainPiece[]
): boolean {
  for (const poly of cavityPolys) {
    if (pointInPolygon(seed, poly.points)) return true;
    if (distanceToPolygonEdges(seed, poly.points) <= maxR + 1.5) return true;
  }
  return false;
}

function computeSunkenCavityWallSegments(
  cavityPolys: readonly TerrainPiece[]
): SunkenWallSegment[] {
  if (cavityPolys.length === 0) return [];
  const segments: SunkenWallSegment[] = [];

  for (let pIdx = 0; pIdx < cavityPolys.length; pIdx++) {
    const poly = cavityPolys[pIdx];
    const pts = poly.points;
    const isCCW = signedPolygonArea2(pts) >= 0;

    for (let i = 0; i < pts.length; i++) {
      const v0 = pts[i];
      const v1 = pts[(i + 1) % pts.length];
      const edgeLen = distance2D(v0, v1);
      if (edgeLen <= 1e-7) continue;

      const nOut = getPolygonEdgeOutwardNormal(v0, v1, isCCW);
      const nIn: Point2D = { x: -nOut.x, y: -nOut.y };

      const rawTs: number[] = [0, 1];
      for (let oIdx = 0; oIdx < cavityPolys.length; oIdx++) {
        if (oIdx === pIdx) continue;
        const otherPts = cavityPolys[oIdx].points;
        for (let j = 0; j < otherPts.length; j++) {
          collectSegmentEdgeParamTs(
            v0,
            v1,
            otherPts[j],
            otherPts[(j + 1) % otherPts.length],
            rawTs
          );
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

      for (let k = 0; k < uniqueTs.length - 1; k++) {
        const t0 = uniqueTs[k];
        const t1 = uniqueTs[k + 1];
        if ((t1 - t0) * edgeLen <= 1e-5) continue;

        const tMid = (t0 + t1) * 0.5;
        const midX = v0.x + (v1.x - v0.x) * tMid;
        const midY = v0.y + (v1.y - v0.y) * tMid;
        const outsideProbe: Point2D = {
          x: midX + nOut.x * 5e-4,
          y: midY + nOut.y * 5e-4,
        };

        let seamlesslyBridged = false;
        for (let cIdx = 0; cIdx < cavityPolys.length; cIdx++) {
          if (pointInPolygon(outsideProbe, cavityPolys[cIdx].points)) {
            seamlesslyBridged = true;
            break;
          }
        }
        if (seamlesslyBridged) continue;

        segments.push({
          a: {
            x: v0.x + (v1.x - v0.x) * t0,
            y: v0.y + (v1.y - v0.y) * t0,
          },
          b: {
            x: v0.x + (v1.x - v0.x) * t1,
            y: v0.y + (v1.y - v0.y) * t1,
          },
          nIn,
        });
      }
    }
  }

  return segments;
}

function computeBaseSunkenWallsMTV(
  moving: { center: Point2D; rot: number; base: BaseShape },
  cavityPolys: readonly TerrainPiece[],
  wallSegments: readonly SunkenWallSegment[]
): Point2D | null {
  if (cavityPolys.length === 0 || wallSegments.length === 0) return null;
  const { rx, ry, isRound } = getBaseRadiiInches(moving.base);
  if (rx <= 0 || ry <= 0) return null;

  const centerInCavity = cavityPolys.some((p) =>
    pointInPolygon(moving.center, p.points)
  );
  if (!centerInCavity) {
    let bestSeg: SunkenWallSegment | null = null;
    let bestProj: Point2D = moving.center;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const seg of wallSegments) {
      const vx = seg.b.x - seg.a.x;
      const vy = seg.b.y - seg.a.y;
      const lenSq = vx * vx + vy * vy;
      const t =
        lenSq > 1e-10
          ? Math.max(
              0,
              Math.min(
                1,
                ((moving.center.x - seg.a.x) * vx +
                  (moving.center.y - seg.a.y) * vy) /
                  lenSq
              )
            )
          : 0;
      const proj = { x: seg.a.x + t * vx, y: seg.a.y + t * vy };
      const d = distance2D(moving.center, proj);
      if (d < bestDist) {
        bestDist = d;
        bestSeg = seg;
        bestProj = proj;
      }
    }
    if (!bestSeg) return null;
    const rN = baseSupportRadiusInWorldDir(
      moving.rot,
      moving.base,
      bestSeg.nIn
    );
    const target = {
      x: bestProj.x + bestSeg.nIn.x * (rN + FLUSH_CONTACT_MARGIN_IN),
      y: bestProj.y + bestSeg.nIn.y * (rN + FLUSH_CONTACT_MARGIN_IN),
    };
    return {
      x: target.x - moving.center.x,
      y: target.y - moving.center.y,
    };
  }

  let bestPush: Point2D | null = null;
  let maxPenetration = 0;

  for (const seg of wallSegments) {
    const [tA, tB] = transformPolygonToUnitCircleSpace(
      [seg.a, seg.b],
      moving.center,
      moving.rot,
      rx,
      ry
    );
    const normDist = distanceToSegment({ x: 0, y: 0 }, tA, tB);
    if (normDist >= 1 - 1e-5) continue;

    const ex = seg.b.x - seg.a.x;
    const ey = seg.b.y - seg.a.y;
    const eLenSq = ex * ex + ey * ey;
    if (eLenSq <= 1e-10) continue;

    const n = seg.nIn;
    const rN = baseSupportRadiusInWorldDir(moving.rot, moving.base, n);
    const signedInwardDist =
      (moving.center.x - seg.a.x) * n.x + (moving.center.y - seg.a.y) * n.y;

    const nLoc = worldToLocal(n, { x: 0, y: 0 }, moving.rot);
    const contactOffsetLoc = {
      x: -(rx * rx * nLoc.x) / Math.max(1e-9, rN),
      y: -(ry * ry * nLoc.y) / Math.max(1e-9, rN),
    };
    const shiftedCenter = {
      x: moving.center.x + (rN - signedInwardDist) * n.x,
      y: moving.center.y + (rN - signedInwardDist) * n.y,
    };
    const contactWorld = localToWorld(
      contactOffsetLoc,
      shiftedCenter,
      moving.rot
    );
    const tProj =
      ((contactWorld.x - seg.a.x) * ex + (contactWorld.y - seg.a.y) * ey) /
      eLenSq;

    if (tProj >= 0 && tProj <= 1 && signedInwardDist >= -rN) {
      const pen = rN - signedInwardDist;
      if (pen > maxPenetration) {
        maxPenetration = pen;
        const pushMag = pen + FLUSH_CONTACT_MARGIN_IN;
        bestPush = { x: n.x * pushMag, y: n.y * pushMag };
      }
    } else {
      const vertex = tProj < 0 ? seg.a : seg.b;
      const vLoc = worldToLocal(vertex, moving.center, moving.rot);
      const normSq =
        (vLoc.x / rx) * (vLoc.x / rx) + (vLoc.y / ry) * (vLoc.y / ry);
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

function areBaseAndSunkenWallsViolated(
  moving: { center: Point2D; rot: number; base: BaseShape },
  cavityPolys: readonly TerrainPiece[],
  wallSegments: readonly SunkenWallSegment[],
  overlapTolerance = 1e-5
): boolean {
  if (cavityPolys.length === 0 || wallSegments.length === 0) return false;
  const { rx, ry } = getBaseRadiiInches(moving.base);
  if (rx <= 0 || ry <= 0) return false;
  if (!cavityPolys.some((p) => pointInPolygon(moving.center, p.points))) {
    return true;
  }
  const normTol = overlapTolerance / Math.max(rx, ry);
  for (const seg of wallSegments) {
    const [tA, tB] = transformPolygonToUnitCircleSpace(
      [seg.a, seg.b],
      moving.center,
      moving.rot,
      rx,
      ry
    );
    if (distanceToSegment({ x: 0, y: 0 }, tA, tB) < 1 - normTol) {
      return true;
    }
  }
  return false;
}

function collectSolidTerrainObstaclePolygons(
  zEnd: number,
  terrain: readonly TerrainPiece[] | undefined,
  movementRules: MovementRulesConfig | undefined
): TerrainPiece[] {
  if (!terrain || terrain.length === 0) return [];
  const impassableTag = movementRules?.impassableTag ?? "impassable";
  const freeStep = movementRules?.freeStepUpMaxInches ?? 1.0;
  const slopeTags = movementRules?.slopeTags ?? ["slope", "ramp"];

  const out: TerrainPiece[] = [];
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.includes(impassableTag)) {
      out.push(piece);
      continue;
    }
    const isSlope = piece.tags.some((t) => slopeTags.includes(t));
    if (!isSlope && piece.floorZ > zEnd + freeStep + 1e-5) {
      out.push(piece);
    }
  }
  return out;
}

function resolveNonOverlappingWithStatus(
  input: ResolveNonOverlappingInput
): { pos: Point2D; clear: boolean } {
  const {
    candidate,
    rot,
    base,
    zEnd,
    effHeight,
    blockers,
    board,
    approachFrom,
    enemyEngagementBuffer,
    terrain,
    movementRules,
  } = input;

  const exemptIds = enemyEngagementBuffer?.exemptUnitIds
    ? new Set(enemyEngagementBuffer.exemptUnitIds)
    : null;

  const blockerConstraints: {
    blocker: UnitFootprint3D;
    extraHorizBuffer: number;
  }[] = [];

  for (const b of blockers) {
    let extraHorizBuffer = 0;
    if (
      enemyEngagementBuffer &&
      enemyEngagementBuffer.bufferInches > 0 &&
      b.side === enemyEngagementBuffer.opposingSide &&
      (!exemptIds || !exemptIds.has(b.id))
    ) {
      const dz = Math.abs(zEnd - b.z);
      if (dz < enemyEngagementBuffer.bufferInches) {
        extraHorizBuffer = Math.sqrt(
          Math.max(
            0,
            enemyEngagementBuffer.bufferInches *
              enemyEngagementBuffer.bufferInches -
              dz * dz
          )
        );
      }
    }

    const overlapsVertically = areVerticalSpansOverlapping(
      zEnd,
      effHeight,
      b.z,
      b.effHeight
    );
    if (overlapsVertically || extraHorizBuffer > 0) {
      blockerConstraints.push({ blocker: b, extraHorizBuffer });
    }
  }

  const solidPolygons = collectSolidTerrainObstaclePolygons(
    zEnd,
    terrain,
    movementRules
  );
  const { rx, ry } = getBaseRadiiInches(base);
  const maxR = Math.max(rx, ry);
  const rawCavityPolys = collectSunkenCavityPolygons(
    zEnd,
    terrain,
    movementRules
  );
  const sunkenCavityPolys =
    rawCavityPolys.length > 0 &&
    isSeedNearSunkenCavity(candidate, maxR, rawCavityPolys)
      ? rawCavityPolys
      : [];
  const sunkenWallSegments =
    sunkenCavityPolys.length > 0
      ? computeSunkenCavityWallSegments(sunkenCavityPolys)
      : [];

  const halfExtX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const halfExtY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });

  const clampBoard = (pt: Point2D): Point2D => {
    if (!board) return { x: pt.x, y: pt.y };
    const minX = Math.min(halfExtX, board.width * 0.5);
    const maxX = Math.max(minX, board.width - halfExtX);
    const minY = Math.min(halfExtY, board.height * 0.5);
    const maxY = Math.max(minY, board.height - halfExtY);
    return {
      x: Math.max(minX, Math.min(maxX, pt.x)),
      y: Math.max(minY, Math.min(maxY, pt.y)),
    };
  };

  if (
    blockerConstraints.length === 0 &&
    solidPolygons.length === 0 &&
    sunkenWallSegments.length === 0
  ) {
    return { pos: clampBoard(candidate), clear: true };
  }

  const relaxFrom = (
    seed: Point2D,
    maxIters: number
  ): { pos: Point2D; clear: boolean } => {
    let pos = clampBoard(seed);
    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false;
      if (sunkenWallSegments.length > 0) {
        const wallMtv = computeBaseSunkenWallsMTV(
          { center: pos, rot, base },
          sunkenCavityPolys,
          sunkenWallSegments
        );
        if (wallMtv) {
          pos = { x: pos.x + wallMtv.x, y: pos.y + wallMtv.y };
          moved = true;
        }
      }
      for (const poly of solidPolygons) {
        const polyMtv = computeBasePolygonOverlapMTV(
          { center: pos, rot, base },
          poly.points,
          iter === 0 ? approachFrom : undefined
        );
        if (polyMtv) {
          pos = { x: pos.x + polyMtv.x, y: pos.y + polyMtv.y };
          moved = true;
        }
      }
      for (const { blocker, extraHorizBuffer } of blockerConstraints) {
        const mtv = computeBaseOverlapMTV(
          { center: pos, rot, base },
          blocker,
          iter === 0 ? approachFrom : undefined,
          extraHorizBuffer
        );
        if (mtv) {
          pos = { x: pos.x + mtv.x, y: pos.y + mtv.y };
          moved = true;
        }
      }
      pos = clampBoard(pos);
      if (!moved) {
        return { pos, clear: true };
      }
    }

    const stillViolatingUnit = blockerConstraints.some(
      ({ blocker, extraHorizBuffer }) =>
        computeBaseOverlapMTV(
          { center: pos, rot, base },
          blocker,
          undefined,
          extraHorizBuffer
        ) !== null
    );
    const stillViolatingPoly = solidPolygons.some((poly) =>
      areBaseAndPolygonOverlapping2D(
        { center: pos, rot, base },
        poly.points,
        1e-5
      )
    );
    const stillViolatingSunken =
      sunkenWallSegments.length > 0 &&
      areBaseAndSunkenWallsViolated(
        { center: pos, rot, base },
        sunkenCavityPolys,
        sunkenWallSegments,
        1e-5
      );
    return {
      pos,
      clear:
        !stillViolatingUnit && !stillViolatingPoly && !stillViolatingSunken,
    };
  };

  const primary = relaxFrom(candidate, 28);
  if (primary.clear) {
    return primary;
  }

  // Spiral escape fallback if dropped dead-center inside a sealed multi-body pocket
  const prefAngle = approachFrom
    ? Math.atan2(approachFrom.y - candidate.y, approachFrom.x - candidate.x)
    : -Math.PI / 2;
  const maxRings = sunkenWallSegments.length > 0 ? 6 : 16;
  const samples = sunkenWallSegments.length > 0 ? 12 : 16;

  for (let ring = 1; ring <= maxRings; ring++) {
    const radius = ring * 0.65;
    for (let s = 0; s < samples; s++) {
      const offset =
        (s % 2 === 0 ? 1 : -1) * Math.ceil(s / 2) * ((Math.PI * 2) / samples);
      const angle = prefAngle + offset;
      const seed = clampBoard({
        x: candidate.x + Math.cos(angle) * radius,
        y: candidate.y + Math.sin(angle) * radius,
      });
      const attempt = relaxFrom(seed, 14);
      if (attempt.clear) {
        return attempt;
      }
    }
  }

  return primary;
}

/**
 * Resolves overlap at a candidate landing spot (or after Q/E oval rotation or spawn)
 * across all active unit blockers whose vertical `[z, z + effHeight]` span overlaps `[zEnd, zEnd + effHeight]`,
 * optional 3D `enemyEngagementBuffer`, `"impassable"` terrain polygons, higher non-slope
 * sheer walls (`floorZ > zEnd + freeStepUpMaxInches`), and sunken inner earthen trench walls (`zEnd < 0"`),
 * snapping flush into exact `0.00"` contact.
 */
export function resolveNonOverlappingPosition(
  input: ResolveNonOverlappingInput
): Point2D {
  return resolveNonOverlappingWithStatus(input).pos;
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
 * contains `point`, optionally skipping pieces tagged with `opts.ignoreTag`,
 * or `null` if on open ground.
 */
export function getTopmostTerrainAtPoint(
  point: Point2D,
  terrain: readonly TerrainPiece[],
  opts?: { ignoreTag?: string }
): TerrainPiece | null {
  const ignoreTag = opts?.ignoreTag;
  for (let i = terrain.length - 1; i >= 0; i--) {
    const piece = terrain[i];
    if (ignoreTag && piece.tags.includes(ignoreTag)) {
      continue;
    }
    if (pointInPolygon(point, piece.points)) {
      return piece;
    }
  }
  return null;
}

/**
 * Returns walkable `floorZ` of the visually topmost non-impassable terrain polygon
 * containing `point`, or `0` if on open ground.
 */
export function getTerrainFloorAtPoint(
  point: Point2D,
  terrain: readonly TerrainPiece[],
  impassableTag = "impassable"
): number {
  const piece = getTopmostTerrainAtPoint(
    point,
    terrain,
    impassableTag ? { ignoreTag: impassableTag } : undefined
  );
  return piece ? piece.floorZ : 0;
}

/* ============================================================================
 * 35% Tabletop Ledge Overhang Solver & 2D Ground Gap-Squeeze Corner Router
 * ========================================================================== */

export interface BaseFootprintSupportResult {
  supportedRatio: number;
  overhangRatio: number;
  centroidU: number;
  centroidV: number;
}

function exactUnitDiskTriangleSignedArea(a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const qa = dx * dx + dy * dy;
  const splits: number[] = [0, 1];

  if (qa > 1e-12) {
    const qb = 2 * (a.x * dx + a.y * dy);
    const qc = a.x * a.x + a.y * a.y - 1;
    const disc = qb * qb - 4 * qa * qc;
    if (disc > 0) {
      const sqrtD = Math.sqrt(disc);
      const t1 = (-qb - sqrtD) / (2 * qa);
      const t2 = (-qb + sqrtD) / (2 * qa);
      if (t1 > 1e-7 && t1 < 1 - 1e-7) splits.push(t1);
      if (t2 > 1e-7 && t2 < 1 - 1e-7) splits.push(t2);
    }
  }

  splits.sort((x, y) => x - y);
  let area = 0;
  for (let i = 0; i < splits.length - 1; i++) {
    const t0 = splits[i];
    const t1 = splits[i + 1];
    if (t1 - t0 <= 1e-9) continue;
    const u = { x: a.x + dx * t0, y: a.y + dy * t0 };
    const v = { x: a.x + dx * t1, y: a.y + dy * t1 };
    const mx = (u.x + v.x) * 0.5;
    const my = (u.y + v.y) * 0.5;
    const cross = u.x * v.y - u.y * v.x;
    if (mx * mx + my * my < 1 - 1e-9) {
      area += 0.5 * cross;
    } else {
      const dot = u.x * v.x + u.y * v.y;
      area += 0.5 * Math.atan2(cross, dot);
    }
  }
  return area;
}

function exactUnitDiskPolygonAreaRatio(tildePoly: readonly Point2D[]): number {
  if (tildePoly.length < 3) return 0;
  let signedSum = 0;
  for (let i = 0; i < tildePoly.length; i++) {
    signedSum += exactUnitDiskTriangleSignedArea(
      tildePoly[i],
      tildePoly[(i + 1) % tildePoly.length]
    );
  }
  return Math.max(0, Math.min(1, Math.abs(signedSum) / Math.PI));
}

/**
 * Computes the exact closed-form area overlap fraction `[0..1]` of a round or rotated
 * oval base footprint inside a 2D polygon (`Area(Base ∩ Polygon) / Area(Base)`).
 */
export function computeBasePolygonOverlapRatio(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[]
): number {
  if (polygon.length < 3) return 0;
  const { rx, ry } = getBaseRadiiInches(footprint.base);
  if (rx <= 0 || ry <= 0) return 0;
  const tildePoly = transformPolygonToUnitCircleSpace(
    polygon,
    footprint.center,
    footprint.rot,
    rx,
    ry
  );
  return exactUnitDiskPolygonAreaRatio(tildePoly);
}

/**
 * Trench Crusade v1.1 "In Terrain" rule: a model is inside area terrain (Difficult,
 * Dangerous, Objective, etc.) iff strictly more than `minOverlapRatio` (`> 0.50`)
 * of its base footprint area lies inside the terrain boundary.
 */
export function isBaseInAreaTerrain(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  polygon: readonly Point2D[],
  minOverlapRatio = 0.5
): boolean {
  return computeBasePolygonOverlapRatio(footprint, polygon) > minOverlapRatio + 1e-6;
}

/**
 * Exact 2D Euclidean distance from a world point `pt` to a round or rotated oval base footprint
 * (`0` if `pt` lies inside or on the base boundary).
 */
export function measurePointToBaseFootprintDistance2D(
  pt: Point2D,
  footprint: { center: Point2D; rot: number; base: BaseShape }
): number {
  if (footprint.base.kind === "round") {
    const r = mmToInches(footprint.base.mm) * 0.5;
    return Math.max(0, distance2D(pt, footprint.center) - r);
  }

  const { rx, ry } = getBaseRadiiInches(footprint.base);
  if (rx <= 0 || ry <= 0) return distance2D(pt, footprint.center);

  const loc = worldToLocal(pt, footprint.center, footprint.rot);
  const px = Math.abs(loc.x);
  const py = Math.abs(loc.y);
  const normSq = (px / rx) * (px / rx) + (py / ry) * (py / ry);
  if (normSq <= 1 + 1e-12) return 0;

  // Exact point-to-ellipse projection via 1D secular root on t > 0:
  //   (rx * px / (t + rx^2))^2 + (ry * py / (t + ry^2))^2 = 1
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  let lo = 0;
  let hi = Math.max(rx * px, ry * py) * 2 + Math.max(rx2, ry2);
  for (let iter = 0; iter < 32; iter++) {
    const mid = (lo + hi) * 0.5;
    const tx = (rx * px) / (mid + rx2);
    const ty = (ry * py) / (mid + ry2);
    if (tx * tx + ty * ty > 1) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const tStar = (lo + hi) * 0.5;
  const qx = (rx2 * px) / (tStar + rx2);
  const qy = (ry2 * py) / (tStar + ry2);
  return Math.hypot(px - qx, py - qy);
}

/**
 * v1.1 Oval Anti-Pivot Reach Metric:
 * Computes `max_{p in endFootprint} dist(p, startFootprint)` — the furthest distance any
 * point on the model's final base footprint finishes from its starting base footprint.
 */
export function measureMaxBaseFootprintReach2D(
  startFootprint: { center: Point2D; rot: number; base: BaseShape },
  endFootprint: { center: Point2D; rot: number; base: BaseShape },
  samples = 96
): number {
  if (
    startFootprint.base.kind === "round" &&
    endFootprint.base.kind === "round" &&
    startFootprint.base.mm === endFootprint.base.mm
  ) {
    return distance2D(startFootprint.center, endFootprint.center);
  }

  const perim = sampleBasePerimeter(
    endFootprint.center,
    endFootprint.rot,
    endFootprint.base,
    samples
  );
  let maxDist = 0;
  for (const pt of perim) {
    const d = measurePointToBaseFootprintDistance2D(pt, startFootprint);
    if (d > maxDist) {
      maxDist = d;
    }
  }
  return maxDist;
}

/**
 * Clamps `endCenter` back along the segment toward `startCenter` so that no point on
 * `(clampedCenter, endRot)` finishes further than `maxReachInches` from `(startCenter, startRot)`.
 */
export function clampCenterToBaseFootprintReach2D(input: {
  startCenter: Point2D;
  startRot: number;
  endCenter: Point2D;
  endRot: number;
  base: BaseShape;
  maxReachInches: number;
}): { center: Point2D; clamped: boolean; maxReach: number } {
  const { startCenter, startRot, endCenter, endRot, base, maxReachInches } = input;
  const cap = Math.max(0, maxReachInches);
  const startFp = { center: startCenter, rot: startRot, base };
  const curReach = measureMaxBaseFootprintReach2D(startFp, {
    center: endCenter,
    rot: endRot,
    base,
  });
  if (curReach <= cap + 1e-5) {
    return { center: endCenter, clamped: false, maxReach: curReach };
  }

  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 20; iter++) {
    const mid = (lo + hi) * 0.5;
    const cand = {
      x: startCenter.x + (endCenter.x - startCenter.x) * mid,
      y: startCenter.y + (endCenter.y - startCenter.y) * mid,
    };
    const r = measureMaxBaseFootprintReach2D(startFp, {
      center: cand,
      rot: endRot,
      base,
    });
    if (r <= cap) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const clampedCenter = {
    x: startCenter.x + (endCenter.x - startCenter.x) * lo,
    y: startCenter.y + (endCenter.y - startCenter.y) * lo,
  };
  return {
    center: clampedCenter,
    clamped: true,
    maxReach: measureMaxBaseFootprintReach2D(startFp, {
      center: clampedCenter,
      rot: endRot,
      base,
    }),
  };
}

/**
 * Computes the exact supported area fraction `[0..1]` of a round or rotated oval base
 * standing at elevation `zEnd` in normalized unit-circle space:
 *  - Uses closed-form Green's theorem sector-triangle clipping (`1e-15` analytic precision)
 *    for single elevated polygons, and bidirectional (`u` + `v`) 32-chord scanline integration
 *    for multi-layer / co-elevated terrain stacks and inward support-centroid computation.
 */
export function computeBaseSupportAtElevation(
  center: Point2D,
  rot: number,
  base: BaseShape,
  zEnd: number,
  terrain: readonly TerrainPiece[],
  movementRules: MovementRulesConfig
): BaseFootprintSupportResult {
  const { rx, ry } = getBaseRadiiInches(base);
  if (rx <= 0 || ry <= 0) {
    return { supportedRatio: 1, overhangRatio: 0, centroidU: 0, centroidV: 0 };
  }

  const impassableTag = movementRules.impassableTag || "impassable";
  const trenchTag = movementRules.trenchTag || "trench";
  const slopeTags = movementRules.slopeTags;
  const freeStep = movementRules.freeStepUpMaxInches;
  const maxR = Math.max(rx, ry) + 0.05;

  const isSurfaceSupporting = (
    surfPiece: TerrainPiece | null,
    surfZ: number
  ): boolean => {
    if (zEnd < -1e-5) {
      // Inside sunken terrain (zEnd < 0"): z = 0" open ground is solid earthen wall, not floor support
      if (!surfPiece) return false;
      const isSlope = surfPiece.tags.some((t) => slopeTags.includes(t));
      if (isSlope && surfZ >= zEnd - freeStep - 1e-5) return true;
      return surfZ < -1e-5 && Math.abs(surfZ - zEnd) <= freeStep + 1e-5;
    }

    // At zEnd >= 0" (z = 0" open ground / trench parapet, or elevated roof):
    // Subtract deeper drops AND sunken trenches as open air below zEnd
    if (surfZ < zEnd - freeStep - 1e-5) return false;
    if (
      surfPiece &&
      (surfPiece.tags.includes(trenchTag) || surfZ < -1e-5) &&
      surfZ < zEnd - 1e-5
    ) {
      return false;
    }
    if (surfZ > zEnd + freeStep + 1e-5) {
      return Boolean(
        surfPiece && surfPiece.tags.some((t) => slopeTags.includes(t))
      );
    }
    return true;
  };

  // Pre-filter walkable terrain whose AABB intersects the base footprint AABB
  const localWalkable: {
    piece: TerrainPiece;
    floorZ: number;
    tildePoints: Point2D[];
    minU: number;
    maxU: number;
    minV: number;
    maxV: number;
  }[] = [];

  for (let i = 0; i < terrain.length; i++) {
    const piece = terrain[i];
    if (piece.points.length < 3 || piece.tags.includes(impassableTag)) continue;

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const p of piece.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (
      maxX < center.x - maxR ||
      minX > center.x + maxR ||
      maxY < center.y - maxR ||
      minY > center.y + maxR
    ) {
      continue;
    }

    const tildePoints = transformPolygonToUnitCircleSpace(
      piece.points,
      center,
      rot,
      rx,
      ry
    );
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const tp of tildePoints) {
      if (tp.x < minU) minU = tp.x;
      if (tp.x > maxU) maxU = tp.x;
      if (tp.y < minV) minV = tp.y;
      if (tp.y > maxV) maxV = tp.y;
    }
    if (maxU < -1 || minU > 1 || maxV < -1 || minV > 1) continue;
    localWalkable.push({
      piece,
      floorZ: piece.floorZ,
      tildePoints,
      minU,
      maxU,
      minV,
      maxV,
    });
  }

  const openGroundSupports = isSurfaceSupporting(null, 0);
  if (localWalkable.length === 0) {
    return openGroundSupports
      ? { supportedRatio: 1, overhangRatio: 0, centroidU: 0, centroidV: 0 }
      : { supportedRatio: 0, overhangRatio: 1, centroidU: 0, centroidV: 0 };
  }

  const slices = 32;
  let totalChordLen = 0;
  let supportedLen = 0;
  let sumU = 0;
  let sumV = 0;

  // Axis 1: Horizontal v-scanlines
  for (let k = 0; k < slices; k++) {
    const v = -1 + (2 * k + 1) / slices;
    const halfW = Math.sqrt(Math.max(0, 1 - v * v));
    if (halfW <= 1e-7) continue;
    totalChordLen += 2 * halfW;

    const rawBreaks: number[] = [-halfW, halfW];
    const activeOnLine: typeof localWalkable = [];

    for (const poly of localWalkable) {
      if (v < poly.minV || v > poly.maxV) continue;
      activeOnLine.push(poly);
      const pts = poly.tildePoints;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p1 = pts[j];
        const p2 = pts[i];
        if (p1.y > v !== p2.y > v) {
          const uCross = p1.x + ((v - p1.y) * (p2.x - p1.x)) / (p2.y - p1.y);
          if (uCross > -halfW + 1e-7 && uCross < halfW - 1e-7) {
            rawBreaks.push(uCross);
          }
        }
      }
    }

    rawBreaks.sort((a, b) => a - b);

    for (let bIdx = 0; bIdx < rawBreaks.length - 1; bIdx++) {
      const u0 = rawBreaks[bIdx];
      const u1 = rawBreaks[bIdx + 1];
      const du = u1 - u0;
      if (du <= 1e-7) continue;

      const uMid = (u0 + u1) * 0.5;
      let surfPiece: TerrainPiece | null = null;
      let surfZ = 0;
      for (let pIdx = activeOnLine.length - 1; pIdx >= 0; pIdx--) {
        if (pointInPolygon({ x: uMid, y: v }, activeOnLine[pIdx].tildePoints)) {
          surfPiece = activeOnLine[pIdx].piece;
          surfZ = activeOnLine[pIdx].floorZ;
          break;
        }
      }

      if (isSurfaceSupporting(surfPiece, surfZ)) {
        supportedLen += du;
        sumU += du * uMid;
        sumV += du * v;
      }
    }
  }

  // Axis 2: Vertical u-scanlines (eliminates step discretization along horizontal edges)
  for (let k = 0; k < slices; k++) {
    const u = -1 + (2 * k + 1) / slices;
    const halfH = Math.sqrt(Math.max(0, 1 - u * u));
    if (halfH <= 1e-7) continue;
    totalChordLen += 2 * halfH;

    const rawBreaks: number[] = [-halfH, halfH];
    const activeOnCol: typeof localWalkable = [];

    for (const poly of localWalkable) {
      if (u < poly.minU || u > poly.maxU) continue;
      activeOnCol.push(poly);
      const pts = poly.tildePoints;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p1 = pts[j];
        const p2 = pts[i];
        if (p1.x > u !== p2.x > u) {
          const vCross = p1.y + ((u - p1.x) * (p2.y - p1.y)) / (p2.x - p1.x);
          if (vCross > -halfH + 1e-7 && vCross < halfH - 1e-7) {
            rawBreaks.push(vCross);
          }
        }
      }
    }

    rawBreaks.sort((a, b) => a - b);

    for (let bIdx = 0; bIdx < rawBreaks.length - 1; bIdx++) {
      const v0 = rawBreaks[bIdx];
      const v1 = rawBreaks[bIdx + 1];
      const dv = v1 - v0;
      if (dv <= 1e-7) continue;

      const vMid = (v0 + v1) * 0.5;
      let surfPiece: TerrainPiece | null = null;
      let surfZ = 0;
      for (let pIdx = activeOnCol.length - 1; pIdx >= 0; pIdx--) {
        if (pointInPolygon({ x: u, y: vMid }, activeOnCol[pIdx].tildePoints)) {
          surfPiece = activeOnCol[pIdx].piece;
          surfZ = activeOnCol[pIdx].floorZ;
          break;
        }
      }

      if (isSurfaceSupporting(surfPiece, surfZ)) {
        supportedLen += dv;
        sumU += dv * u;
        sumV += dv * vMid;
      }
    }
  }

  let supportedRatio =
    totalChordLen > 1e-9
      ? Math.max(0, Math.min(1, supportedLen / totalChordLen))
      : 1;

  // Closed-form Green's theorem exact area overrides for single-polygon support / single-trench cutout
  if (
    !openGroundSupports &&
    localWalkable.length === 1 &&
    isSurfaceSupporting(localWalkable[0].piece, localWalkable[0].floorZ)
  ) {
    supportedRatio = exactUnitDiskPolygonAreaRatio(
      localWalkable[0].tildePoints
    );
  } else if (
    openGroundSupports &&
    localWalkable.length === 1 &&
    !isSurfaceSupporting(localWalkable[0].piece, localWalkable[0].floorZ)
  ) {
    supportedRatio =
      1 - exactUnitDiskPolygonAreaRatio(localWalkable[0].tildePoints);
  }

  return {
    supportedRatio,
    overhangRatio: 1 - supportedRatio,
    centroidU: supportedLen > 1e-6 ? sumU / supportedLen : 0,
    centroidV: supportedLen > 1e-6 ? sumV / supportedLen : 0,
  };
}

export interface ResolveLandingPosition3DInput {
  candidate: Point2D;
  rot: number;
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  approachFrom?: Point2D;
  enemyEngagementBuffer?: EnemyEngagementBufferSpec;
  bypassLedgeBalance?: boolean;
}

export interface ResolvedLandingPosition3D {
  pos: Point2D;
  z: number;
  pushedByBuffer: boolean;
  clampedToLedge: boolean;
  droppedFromThinLedge: boolean;
}

/**
 * Resolves a unit's 3D landing `(pos, z)` under `Auto-Z`:
 *  1. Rejects `"impassable"` terrain tops (`0.00"` flush outer push) and higher sheer walls.
 *  2. Enforces the `"If It Stands, It Sits"` 35% Tabletop Ledge Overhang rule (`>= 65%` supported
 *     + center inside supporting surface, unless `bypassLedgeBalance` via `Shift` / `Override`):
 *     clamps smoothly inward when slightly past `35%`, and drops `0.00"` flush to lower ground
 *     beside razor-thin features (`0.5"` fences) that cannot support `65%` of the base.
 */
export function resolveLandingPosition3D(
  input: ResolveLandingPosition3DInput
): ResolvedLandingPosition3D {
  const {
    candidate,
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers = [],
    board,
    approachFrom,
    enemyEngagementBuffer,
    bypassLedgeBalance = false,
  } = input;

  const impassableTag = movementRules.impassableTag || "impassable";
  const freeStep = movementRules.freeStepUpMaxInches;
  const maxOverhang = Math.max(
    0,
    Math.min(1, movementRules.maxLedgeOverhangRatio ?? 0.4)
  );
  const minSupportRatio = 1 - maxOverhang;
  const { rx, ry } = getBaseRadiiInches(base);
  const maxR = Math.max(rx, ry);

  const relaxAtZ = (
    pt: Point2D,
    zVal: number
  ): { pos: Point2D; clear: boolean; pushedByBuffer: boolean } => {
    const resolvedWithBuffer = resolveNonOverlappingWithStatus({
      candidate: pt,
      rot,
      base,
      zEnd: zVal,
      effHeight,
      blockers,
      board,
      approachFrom,
      enemyEngagementBuffer,
      terrain,
      movementRules,
    });
    let pushedByBuffer = false;
    if (enemyEngagementBuffer) {
      const resolvedNoBuffer = resolveNonOverlappingWithStatus({
        candidate: pt,
        rot,
        base,
        zEnd: zVal,
        effHeight,
        blockers,
        board,
        approachFrom,
        terrain,
        movementRules,
      });
      pushedByBuffer =
        distance2D(resolvedWithBuffer.pos, resolvedNoBuffer.pos) > 5e-3;
    }
    return {
      pos: resolvedWithBuffer.pos,
      clear: resolvedWithBuffer.clear,
      pushedByBuffer,
    };
  };

  const isPositionClearAtZ = (pt: Point2D, zVal: number): boolean => {
    const relaxed = relaxAtZ(pt, zVal);
    return relaxed.clear && distance2D(pt, relaxed.pos) <= 3e-3;
  };

  let targetZ = getTerrainFloorAtPoint(candidate, terrain, impassableTag);
  const rel0 = relaxAtZ(candidate, targetZ);
  let pos0 = rel0.pos;
  let clear0 = rel0.clear;
  let pushedByBuffer = rel0.pushedByBuffer;
  const postRelaxZ = getTerrainFloorAtPoint(pos0, terrain, impassableTag);

  // If pushing out of an obstacle moved the center onto a different elevation, re-relax once
  if (
    Math.abs(postRelaxZ - targetZ) > freeStep + 1e-5 ||
    targetZ < -1e-5 !== postRelaxZ < -1e-5
  ) {
    targetZ = postRelaxZ;
    const reRelaxed = relaxAtZ(pos0, targetZ);
    pos0 = reRelaxed.pos;
    clear0 = reRelaxed.clear;
    pushedByBuffer = pushedByBuffer || reRelaxed.pushedByBuffer;
  } else {
    targetZ = postRelaxZ;
  }

  if (bypassLedgeBalance || terrain.length === 0) {
    return {
      pos: pos0,
      z: roundCoord(targetZ),
      pushedByBuffer,
      clampedToLedge: false,
      droppedFromThinLedge: false,
    };
  }

  let rejectedSunkenFloor = false;

  // Branch 1: Inside Sunken Terrain (targetZ < 0") — require 100% base footprint fit inside sunken floor union
  if (targetZ < -1e-5) {
    const sunkenMinSupport = 0.995;
    const supSunken0 = computeBaseSupportAtElevation(
      pos0,
      rot,
      base,
      targetZ,
      terrain,
      movementRules
    );
    if (clear0 && supSunken0.supportedRatio >= sunkenMinSupport) {
      return {
        pos: pos0,
        z: roundCoord(targetZ),
        pushedByBuffer,
        clampedToLedge: false,
        droppedFromThinLedge: false,
      };
    }

    const cavityPolys = collectSunkenCavityPolygons(
      targetZ,
      terrain,
      movementRules
    );
    const isValidSunkenFit = (pt: Point2D): boolean => {
      const zPt = getTerrainFloorAtPoint(pt, terrain, impassableTag);
      if (zPt >= -1e-5 || Math.abs(zPt - targetZ) > freeStep + 1e-5) {
        return false;
      }
      if (!isPositionClearAtZ(pt, zPt)) return false;
      const sup = computeBaseSupportAtElevation(
        pt,
        rot,
        base,
        zPt,
        terrain,
        movementRules
      );
      return sup.supportedRatio >= sunkenMinSupport;
    };

    const sunkenSeeds: Point2D[] = [];
    for (const poly of cavityPolys) {
      const c = polygonCentroid(poly.points);
      if (distance2D(candidate, c) <= maxR * 3.0) {
        sunkenSeeds.push(c);
      }
    }
    for (const rMul of [0.3, 0.6, 0.95, 1.35]) {
      const rad = maxR * rMul;
      for (let s = 0; s < 12; s++) {
        const ang = (s / 12) * Math.PI * 2;
        sunkenSeeds.push({
          x: candidate.x + Math.cos(ang) * rad,
          y: candidate.y + Math.sin(ang) * rad,
        });
      }
    }

    let bestSunkenFit: Point2D | null = null;
    let bestSunkenDist = Number.POSITIVE_INFINITY;
    for (const seed of sunkenSeeds) {
      const relSeed = relaxAtZ(seed, targetZ);
      if (!relSeed.clear || !isValidSunkenFit(relSeed.pos)) continue;
      const d = distance2D(candidate, relSeed.pos);
      if (d < bestSunkenDist) {
        bestSunkenDist = d;
        bestSunkenFit = relSeed.pos;
      }
    }

    if (bestSunkenFit && bestSunkenDist <= maxR * 1.8) {
      const zFit = getTerrainFloorAtPoint(bestSunkenFit, terrain, impassableTag);
      return {
        pos: { x: roundCoord(bestSunkenFit.x), y: roundCoord(bestSunkenFit.y) },
        z: roundCoord(zFit),
        pushedByBuffer,
        clampedToLedge: distance2D(candidate, bestSunkenFit) > 5e-3,
        droppedFromThinLedge: false,
      };
    }

    // Sunken trench is too narrow for this base (e.g. 1.80" trench vs 60mm round or broadside 30x60mm oval).
    // Reject the sunken floor and lift candidate onto the nearest non-sunken (z >= 0") parapet lip!
    rejectedSunkenFloor = true;
    const wallSegments = computeSunkenCavityWallSegments(cavityPolys);
    const approachVec =
      approachFrom && distance2D(approachFrom, candidate) > 1e-5
        ? {
            x: approachFrom.x - candidate.x,
            y: approachFrom.y - candidate.y,
          }
        : null;
    const approachLen = approachVec
      ? Math.hypot(approachVec.x, approachVec.y)
      : 0;
    const approachUnit =
      approachVec && approachLen > 1e-5
        ? { x: approachVec.x / approachLen, y: approachVec.y / approachLen }
        : null;

    let bestParapetSeed: Point2D = candidate;
    let bestParapetZ = 0;
    let bestParapetScore = Number.POSITIVE_INFINITY;

    for (const seg of wallSegments) {
      const nOut = { x: -seg.nIn.x, y: -seg.nIn.y };
      const vx = seg.b.x - seg.a.x;
      const vy = seg.b.y - seg.a.y;
      const lenSq = vx * vx + vy * vy;
      const t =
        lenSq > 1e-10
          ? Math.max(
              0,
              Math.min(
                1,
                ((candidate.x - seg.a.x) * vx + (candidate.y - seg.a.y) * vy) /
                  lenSq
              )
            )
          : 0;
      const proj = { x: seg.a.x + t * vx, y: seg.a.y + t * vy };
      const parapetPt = {
        x: proj.x + nOut.x * 0.05,
        y: proj.y + nOut.y * 0.05,
      };
      const seedZ = getTerrainFloorAtPoint(parapetPt, terrain, impassableTag);
      if (seedZ < -1e-5) continue;

      const rawDist = distance2D(candidate, parapetPt);
      const facesApproach = Boolean(
        approachUnit &&
          nOut.x * approachUnit.x + nOut.y * approachUnit.y > 0.15
      );
      const score = facesApproach ? rawDist * 0.55 : rawDist;
      if (score < bestParapetScore) {
        bestParapetScore = score;
        bestParapetSeed = parapetPt;
        bestParapetZ = seedZ;
      }
    }

    targetZ = bestParapetZ;
    const relParapet = relaxAtZ(bestParapetSeed, targetZ);
    pos0 = relParapet.pos;
    pushedByBuffer = pushedByBuffer || relParapet.pushedByBuffer;
  }

  if (minSupportRatio <= 1e-4) {
    return {
      pos: rejectedSunkenFloor
        ? { x: roundCoord(pos0.x), y: roundCoord(pos0.y) }
        : pos0,
      z: roundCoord(targetZ),
      pushedByBuffer,
      clampedToLedge: rejectedSunkenFloor,
      droppedFromThinLedge: false,
    };
  }

  const sup0 = computeBaseSupportAtElevation(
    pos0,
    rot,
    base,
    targetZ,
    terrain,
    movementRules
  );
  if (sup0.supportedRatio >= minSupportRatio - 1e-4) {
    return {
      pos: rejectedSunkenFloor
        ? { x: roundCoord(pos0.x), y: roundCoord(pos0.y) }
        : pos0,
      z: roundCoord(targetZ),
      pushedByBuffer,
      clampedToLedge: rejectedSunkenFloor,
      droppedFromThinLedge: false,
    };
  }

  const isValidBalancedPerch = (pt: Point2D): boolean => {
    const zPt = getTerrainFloorAtPoint(pt, terrain, impassableTag);
    if (zPt < -1e-5) return false;
    if (Math.abs(zPt - targetZ) > freeStep + 1e-5) return false;
    if (!isPositionClearAtZ(pt, zPt)) return false;
    const sup = computeBaseSupportAtElevation(
      pt,
      rot,
      base,
      zPt,
      terrain,
      movementRules
    );
    return sup.supportedRatio >= minSupportRatio - 1e-4;
  };

  const bisectToTightestLedge = (validPt: Point2D): Point2D => {
    let lo = pos0;
    let hi = validPt;
    for (let iter = 0; iter < 12; iter++) {
      const mid = { x: (lo.x + hi.x) * 0.5, y: (lo.y + hi.y) * 0.5 };
      if (isValidBalancedPerch(mid)) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return hi;
  };

  // Step A: Walk inward along the supported-area centroid direction
  let walkCur = { x: pos0.x, y: pos0.y };
  for (let step = 0; step < 10; step++) {
    const sup = computeBaseSupportAtElevation(
      walkCur,
      rot,
      base,
      targetZ,
      terrain,
      movementRules
    );
    if (isValidBalancedPerch(walkCur)) {
      const clamped = bisectToTightestLedge(walkCur);
      const zClamped = getTerrainFloorAtPoint(clamped, terrain, impassableTag);
      return {
        pos: { x: roundCoord(clamped.x), y: roundCoord(clamped.y) },
        z: roundCoord(zClamped),
        pushedByBuffer,
        clampedToLedge: true,
        droppedFromThinLedge: false,
      };
    }

    const dirWorld = localToWorld(
      { x: sup.centroidU * rx, y: sup.centroidV * ry },
      { x: 0, y: 0 },
      rot
    );
    const dirLen = Math.hypot(dirWorld.x, dirWorld.y);
    if (dirLen <= 1e-6) break;

    const deficit = Math.max(0.03, minSupportRatio - sup.supportedRatio);
    const stepInches = Math.max(0.06, deficit * maxR * 1.5);
    const nextSeed = {
      x: walkCur.x + (dirWorld.x / dirLen) * stepInches,
      y: walkCur.y + (dirWorld.y / dirLen) * stepInches,
    };
    walkCur = relaxAtZ(nextSeed, targetZ).pos;
  }

  if (isValidBalancedPerch(walkCur)) {
    const clamped = bisectToTightestLedge(walkCur);
    const zClamped = getTerrainFloorAtPoint(clamped, terrain, impassableTag);
    return {
      pos: { x: roundCoord(clamped.x), y: roundCoord(clamped.y) },
      z: roundCoord(zClamped),
      pushedByBuffer,
      clampedToLedge: true,
      droppedFromThinLedge: false,
    };
  }

  // Step B: Probe supporting piece centroid & local radial ring for narrow corners / L-wings
  const anchorSeeds: Point2D[] = [];
  const hostPiece = getTopmostTerrainAtPoint(pos0, terrain, {
    ignoreTag: impassableTag,
  });
  if (hostPiece) {
    anchorSeeds.push(polygonCentroid(hostPiece.points));
  }
  for (const rMul of [0.3, 0.6, 0.95, 1.3]) {
    const rad = maxR * rMul;
    for (let s = 0; s < 12; s++) {
      const ang = (s / 12) * Math.PI * 2;
      anchorSeeds.push({
        x: pos0.x + Math.cos(ang) * rad,
        y: pos0.y + Math.sin(ang) * rad,
      });
    }
  }

  let bestValidAnchor: Point2D | null = null;
  let bestAnchorDist = Number.POSITIVE_INFINITY;
  for (const seed of anchorSeeds) {
    const relaxedSeed = relaxAtZ(seed, targetZ).pos;
    if (!isValidBalancedPerch(relaxedSeed)) continue;
    const clamped = bisectToTightestLedge(relaxedSeed);
    const d = distance2D(pos0, clamped);
    if (d < bestAnchorDist) {
      bestAnchorDist = d;
      bestValidAnchor = clamped;
    }
  }

  if (
    bestValidAnchor &&
    bestAnchorDist <= maxR * (rejectedSunkenFloor ? 2.5 : 1.8)
  ) {
    const zClamped = getTerrainFloorAtPoint(
      bestValidAnchor,
      terrain,
      impassableTag
    );
    return {
      pos: {
        x: roundCoord(bestValidAnchor.x),
        y: roundCoord(bestValidAnchor.y),
      },
      z: roundCoord(zClamped),
      pushedByBuffer,
      clampedToLedge: true,
      droppedFromThinLedge: false,
    };
  }

  if (rejectedSunkenFloor || targetZ <= 1e-5) {
    return {
      pos: { x: roundCoord(pos0.x), y: roundCoord(pos0.y) },
      z: roundCoord(Math.max(0, targetZ)),
      pushedByBuffer,
      clampedToLedge: rejectedSunkenFloor,
      droppedFromThinLedge: false,
    };
  }

  // Step C: Elevated feature is too thin to support 65% of this base (e.g. 0.5" fence vs 40mm/60mm base).
  // Drop to lower walkable ground beneath/beside the feature and resolve 0.00" flush outside it!
  let lowerZ = 0;
  for (let i = terrain.length - 1; i >= 0; i--) {
    const piece = terrain[i];
    if (piece.tags.includes(impassableTag)) continue;
    if (piece.floorZ >= targetZ - freeStep - 1e-5) continue;
    if (pointInPolygon(candidate, piece.points)) {
      lowerZ = piece.floorZ;
      break;
    }
  }

  const dropped = relaxAtZ(candidate, lowerZ);
  const finalZ = Math.min(
    targetZ - freeStep - 0.01,
    getTerrainFloorAtPoint(dropped.pos, terrain, impassableTag)
  );
  const resolvedZ = finalZ <= targetZ - freeStep ? getTerrainFloorAtPoint(dropped.pos, terrain, impassableTag) : lowerZ;

  return {
    pos: { x: roundCoord(dropped.pos.x), y: roundCoord(dropped.pos.y) },
    z: roundCoord(resolvedZ),
    pushedByBuffer: dropped.pushedByBuffer,
    clampedToLedge: false,
    droppedFromThinLedge: true,
  };
}

function segmentsProperlyOrTouchIntersect(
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

function segmentToSegmentDistance(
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

export interface GroundObstacleRouteResult {
  points: Point2D[];
  routedAroundObstacle: boolean;
  gapTooNarrow: boolean;
}

/**
 * Fast 2D obstacle-avoiding visibility-graph A* router around `"impassable"` terrain polygons
 * inflated in the moving unit's normalized unit-circle space (`rotate(-rot) -> scale(1/rx, 1/ry)`).
 * Respects exact round diameter and rotated `30x60mm` oval cross-width along narrow alleys.
 */
export function routeGroundPathAroundImpassable(input: {
  rawPoints: readonly Point2D[];
  rot: number;
  base: BaseShape;
  terrain: readonly TerrainPiece[];
  impassableTag: string;
  board?: BoardConfig;
  gapSqueezeRatio?: number;
}): GroundObstacleRouteResult {
  const { rawPoints, rot, base, terrain, impassableTag, board } = input;
  if (rawPoints.length < 2) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const impassablePolys = terrain.filter(
    (t) => t.points.length >= 3 && t.tags.includes(impassableTag)
  );
  if (impassablePolys.length === 0) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const { rx, ry } = getBaseRadiiInches(base);
  if (rx <= 0 || ry <= 0) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const baseMinorRadius = Math.min(rx, ry);
  const maxBaseRadius = Math.max(rx, ry);
  const squeezeRatio = Math.max(
    0.1,
    Math.min(1.0, input.gapSqueezeRatio ?? 1.0)
  );
  const canSqueeze = squeezeRatio < 1 - 1e-4;
  const squeezeClearRad = Math.max(
    1e-3,
    squeezeRatio * baseMinorRadius - 1.5e-3
  );

  const worldToTilde = (pt: Point2D): Point2D => {
    const loc = worldToLocal(pt, { x: 0, y: 0 }, rot);
    return { x: loc.x / rx, y: loc.y / ry };
  };

  const tildeToWorld = (tp: Point2D): Point2D =>
    localToWorld({ x: tp.x * rx, y: tp.y * ry }, { x: 0, y: 0 }, rot);

  const halfExtX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const halfExtY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });

  const isWorldInBoard = (pt: Point2D): boolean => {
    if (!board) return true;
    return (
      pt.x >= halfExtX - 3e-3 &&
      pt.x <= board.width - halfExtX + 3e-3 &&
      pt.y >= halfExtY - 3e-3 &&
      pt.y <= board.height - halfExtY + 3e-3
    );
  };

  const tildeObstacles = impassablePolys.map((piece) => {
    const pts = piece.points.map(worldToTilde);
    const isCCW = signedPolygonArea2(pts) >= 0;
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const p of pts) {
      if (p.x < minU) minU = p.x;
      if (p.x > maxU) maxU = p.x;
      if (p.y < minV) minV = p.y;
      if (p.y > maxV) maxV = p.y;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const wp of piece.points) {
      if (wp.x < minX) minX = wp.x;
      if (wp.x > maxX) maxX = wp.x;
      if (wp.y < minY) minY = wp.y;
      if (wp.y > maxY) maxY = wp.y;
    }
    const worldCCW = signedPolygonArea2(piece.points) >= 0;
    return {
      piece,
      pts,
      isCCW,
      minU,
      maxU,
      minV,
      maxV,
      minX,
      maxX,
      minY,
      maxY,
      worldCCW,
    };
  });

  const CLEAR_RAD = 1 - 2.5e-3;

  const isWorldInBoardSqueeze = (pt: Point2D): boolean => {
    if (!board) return true;
    return (
      pt.x >= squeezeClearRad - 3e-3 &&
      pt.x <= board.width - squeezeClearRad + 3e-3 &&
      pt.y >= squeezeClearRad - 3e-3 &&
      pt.y <= board.height - squeezeClearRad + 3e-3
    );
  };

  const pointClearsWorldRadius = (wp: Point2D, minWorldRad: number): boolean => {
    for (const obs of tildeObstacles) {
      if (
        wp.x < obs.minX - minWorldRad ||
        wp.x > obs.maxX + minWorldRad ||
        wp.y < obs.minY - minWorldRad ||
        wp.y > obs.maxY + minWorldRad
      ) {
        continue;
      }
      if (pointInPolygon(wp, obs.piece.points)) return false;
      if (distanceToPolygonEdges(wp, obs.piece.points) < minWorldRad) {
        return false;
      }
    }
    return true;
  };

  const isPointInConfinedOpening = (wp: Point2D): boolean => {
    const confineRange = maxBaseRadius * 2 + squeezeClearRad + 0.15;
    let nearbyObsCount = 0;
    for (const obs of tildeObstacles) {
      if (
        wp.x < obs.minX - confineRange ||
        wp.x > obs.maxX + confineRange ||
        wp.y < obs.minY - confineRange ||
        wp.y > obs.maxY + confineRange
      ) {
        continue;
      }
      const d = distanceToPolygonEdges(wp, obs.piece.points);
      if (d <= confineRange) {
        nearbyObsCount += 1;
        if (nearbyObsCount >= 2) return true;

        // Also support a concave doorway/notch within a single polygon (two non-adjacent opposing edges)
        const wPts = obs.piece.points;
        if (wPts.length >= 5) {
          const closeNormals: Point2D[] = [];
          for (let i = 0; i < wPts.length; i++) {
            const a = wPts[i];
            const b = wPts[(i + 1) % wPts.length];
            if (distanceToSegment(wp, a, b) <= maxBaseRadius * 1.35) {
              closeNormals.push(getPolygonEdgeOutwardNormal(a, b, obs.worldCCW));
            }
          }
          for (let i = 0; i < closeNormals.length; i++) {
            for (let j = i + 1; j < closeNormals.length; j++) {
              if (
                closeNormals[i].x * closeNormals[j].x +
                  closeNormals[i].y * closeNormals[j].y <
                -0.25
              ) {
                return true;
              }
            }
          }
        }
      }
    }
    if (nearbyObsCount === 1 && board) {
      const distToBoardEdge = Math.min(
        wp.x,
        board.width - wp.x,
        wp.y,
        board.height - wp.y
      );
      if (distToBoardEdge <= maxBaseRadius * 2 + 0.1) {
        return true;
      }
    }
    return false;
  };

  const segmentClearsWorldSqueeze = (wU: Point2D, wV: Point2D): boolean => {
    if (!canSqueeze) return false;
    if (!isWorldInBoardSqueeze(wU) || !isWorldInBoardSqueeze(wV)) return false;

    const segMinX = Math.min(wU.x, wV.x) - squeezeClearRad;
    const segMaxX = Math.max(wU.x, wV.x) + squeezeClearRad;
    const segMinY = Math.min(wU.y, wV.y) - squeezeClearRad;
    const segMaxY = Math.max(wU.y, wV.y) + squeezeClearRad;

    for (const obs of tildeObstacles) {
      if (
        obs.maxX < segMinX ||
        obs.minX > segMaxX ||
        obs.maxY < segMinY ||
        obs.minY > segMaxY
      ) {
        continue;
      }
      const wPts = obs.piece.points;
      if (pointInPolygon(wU, wPts) || pointInPolygon(wV, wPts)) return false;
      for (let i = 0; i < wPts.length; i++) {
        const a = wPts[i];
        const b = wPts[(i + 1) % wPts.length];
        if (segmentToSegmentDistance(wU, wV, a, b) < squeezeClearRad) {
          return false;
        }
      }
    }

    // Ensure every sub-100%-clearance portion of the segment is genuinely passing through
    // a confined opening/gap rather than clipping an isolated obstacle's exterior corner!
    const segLen = distance2D(wU, wV);
    const steps = Math.max(4, Math.min(24, Math.ceil(segLen / Math.max(0.25, baseMinorRadius * 0.5))));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const wp = {
        x: wU.x + (wV.x - wU.x) * t,
        y: wU.y + (wV.y - wU.y) * t,
      };
      if (!pointClearsTilde(worldToTilde(wp), CLEAR_RAD)) {
        if (!isPointInConfinedOpening(wp)) {
          return false;
        }
      }
    }
    return true;
  };

  const pointClearsTilde = (tp: Point2D, minRad = CLEAR_RAD): boolean => {
    for (const obs of tildeObstacles) {
      if (
        tp.x < obs.minU - minRad ||
        tp.x > obs.maxU + minRad ||
        tp.y < obs.minV - minRad ||
        tp.y > obs.maxV + minRad
      ) {
        continue;
      }
      if (pointInPolygon(tp, obs.pts)) return false;
      if (distanceToPolygonEdges(tp, obs.pts) < minRad) return false;
    }
    return true;
  };

  const segmentClearsTilde = (
    u: Point2D,
    v: Point2D,
    minRad = CLEAR_RAD
  ): boolean => {
    const segMinU = Math.min(u.x, v.x) - minRad;
    const segMaxU = Math.max(u.x, v.x) + minRad;
    const segMinV = Math.min(u.y, v.y) - minRad;
    const segMaxV = Math.max(u.y, v.y) + minRad;

    for (const obs of tildeObstacles) {
      if (
        obs.maxU < segMinU ||
        obs.minU > segMaxU ||
        obs.maxV < segMinV ||
        obs.minV > segMaxV
      ) {
        continue;
      }
      if (pointInPolygon(u, obs.pts) || pointInPolygon(v, obs.pts)) {
        return false;
      }
      const pts = obs.pts;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (segmentToSegmentDistance(u, v, a, b) < minRad) {
          return false;
        }
      }
    }
    return true;
  };

  // Uninflated centerline ray check (detects narrow gaps between two obstacles vs hitting a single wall)
  const centerlinePiercesSingleImpassable = (
    wA: Point2D,
    wB: Point2D
  ): boolean => {
    for (const piece of impassablePolys) {
      const pts = piece.points;
      if (pointInPolygon(wA, pts) || pointInPolygon(wB, pts)) return true;
      const ts: number[] = [0, 1];
      for (let i = 0; i < pts.length; i++) {
        collectSegmentEdgeParamTs(wA, wB, pts[i], pts[(i + 1) % pts.length], ts);
      }
      if (ts.length > 2) {
        ts.sort((x, y) => x - y);
        for (let k = 0; k < ts.length - 1; k++) {
          if (ts[k + 1] - ts[k] > 1e-5) {
            const tm = (ts[k] + ts[k + 1]) * 0.5;
            const mid = {
              x: wA.x + (wB.x - wA.x) * tm,
              y: wA.y + (wB.y - wA.y) * tm,
            };
            if (pointInPolygon(mid, pts)) return true;
          }
        }
      }
    }
    return false;
  };

  // Pre-build corner-wrapping arc nodes around all impassable polygons once per drag evaluation
  const ARC_RAD = 1.024;
  const MAX_ARC_STEP = Math.PI / 8; // 22.5° -> chord sagitta clearance >= 1.0043 > 1.0
  let cachedObstacleNodes: { world: Point2D; tilde: Point2D }[] | null = null;

  const getObstacleNodes = (): { world: Point2D; tilde: Point2D }[] => {
    if (cachedObstacleNodes) return cachedObstacleNodes;
    const nodes: { world: Point2D; tilde: Point2D }[] = [];

    for (const obs of tildeObstacles) {
      const pts = obs.pts;
      const nPts = pts.length;
      for (let i = 0; i < nPts; i++) {
        const prev = pts[(i - 1 + nPts) % nPts];
        const curr = pts[i];
        const next = pts[(i + 1) % nPts];

        const nPrev = getPolygonEdgeOutwardNormal(prev, curr, obs.isCCW);
        const nNext = getPolygonEdgeOutwardNormal(curr, next, obs.isCCW);
        const a1 = Math.atan2(nPrev.y, nPrev.x);
        let a2 = Math.atan2(nNext.y, nNext.x);
        let diff = a2 - a1;
        while (diff <= -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        a2 = a1 + diff;

        const steps = Math.max(1, Math.ceil(Math.abs(diff) / MAX_ARC_STEP));
        for (let s = 0; s <= steps; s++) {
          const ang = a1 + (diff * s) / steps;
          const tp = {
            x: curr.x + Math.cos(ang) * ARC_RAD,
            y: curr.y + Math.sin(ang) * ARC_RAD,
          };
          if (!pointClearsTilde(tp, 0.9985)) continue;
          const wp = tildeToWorld(tp);
          if (!isWorldInBoard(wp)) continue;
          nodes.push({ world: wp, tilde: tp });
        }
      }
    }

    // Add v1.1 narrow-opening squeeze portal nodes (throat midpoint + entry/exit portals)
    // between pairs of impassable polygons separated by [2 * squeezeClearRad, 2 * maxBaseRadius + 0.25]
    if (canSqueeze) {
      const minGapW = squeezeClearRad * 2;
      const maxGapW = maxBaseRadius * 2 + 0.25;
      const pushPortalCandidate = (wp: Point2D, requireFullClear: boolean) => {
        if (requireFullClear) {
          if (!isWorldInBoard(wp)) return;
          const tp = worldToTilde(wp);
          if (!pointClearsTilde(tp, 0.9985)) return;
          nodes.push({ world: wp, tilde: tp });
        } else {
          if (!isWorldInBoardSqueeze(wp)) return;
          if (!pointClearsWorldRadius(wp, squeezeClearRad)) return;
          nodes.push({ world: wp, tilde: worldToTilde(wp) });
        }
      };

      for (let i = 0; i < tildeObstacles.length; i++) {
        const ptsA = tildeObstacles[i].piece.points;
        for (let j = i + 1; j < tildeObstacles.length; j++) {
          const ptsB = tildeObstacles[j].piece.points;
          if (
            tildeObstacles[j].minX > tildeObstacles[i].maxX + maxGapW ||
            tildeObstacles[j].maxX < tildeObstacles[i].minX - maxGapW ||
            tildeObstacles[j].minY > tildeObstacles[i].maxY + maxGapW ||
            tildeObstacles[j].maxY < tildeObstacles[i].minY - maxGapW
          ) {
            continue;
          }

          const addThroatPair = (pA: Point2D, pB: Point2D) => {
            const gapW = distance2D(pA, pB);
            if (gapW < minGapW || gapW > maxGapW) return;
            const mid = { x: (pA.x + pB.x) * 0.5, y: (pA.y + pB.y) * 0.5 };
            pushPortalCandidate(mid, false);
            const nx = (pB.x - pA.x) / gapW;
            const ny = (pB.y - pA.y) / gapW;
            // Tangent along gap channel is (-ny, nx)
            const tx = -ny;
            const ty = nx;
            for (const dist of [maxBaseRadius + 0.06, maxBaseRadius * 2 + 0.12]) {
              pushPortalCandidate({ x: mid.x + tx * dist, y: mid.y + ty * dist }, true);
              pushPortalCandidate({ x: mid.x - tx * dist, y: mid.y - ty * dist }, true);
              pushPortalCandidate({ x: mid.x + tx * dist, y: mid.y + ty * dist }, false);
              pushPortalCandidate({ x: mid.x - tx * dist, y: mid.y - ty * dist }, false);
            }
          };

          const projectOntoSegment = (
            p: Point2D,
            a: Point2D,
            b: Point2D
          ): Point2D => {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const lenSq = dx * dx + dy * dy;
            if (lenSq <= 1e-12) return { x: a.x, y: a.y };
            const t = Math.max(
              0,
              Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)
            );
            return { x: a.x + dx * t, y: a.y + dy * t };
          };

          for (const vA of ptsA) {
            for (let eb = 0; eb < ptsB.length; eb++) {
              const projB = projectOntoSegment(
                vA,
                ptsB[eb],
                ptsB[(eb + 1) % ptsB.length]
              );
              addThroatPair(vA, projB);
            }
          }
          for (const vB of ptsB) {
            for (let ea = 0; ea < ptsA.length; ea++) {
              const projA = projectOntoSegment(
                vB,
                ptsA[ea],
                ptsA[(ea + 1) % ptsA.length]
              );
              addThroatPair(projA, vB);
            }
          }
        }
      }
    }

    cachedObstacleNodes = nodes;
    return nodes;
  };

  const sanitizeEndpoint = (pt: Point2D, approach: Point2D): Point2D =>
    resolveNonOverlappingPosition({
      candidate: pt,
      rot,
      base,
      zEnd: 0,
      effHeight: 1.5,
      blockers: [],
      board,
      approachFrom: approach,
      terrain: impassablePolys,
      movementRules: {
        meleeRangeInches: 1,
        freeStepUpMaxInches: 1,
        trenchFreeExitMaxInches: 3,
        fallMinDropInches: 3,
        fallBonusDicePerInches: 3,
        maxChargeInches: 12,
        difficultTerrainMultiplier: 2,
        difficultTag: "difficult",
        impassableTag,
        freeClimbBaseWidth: true,
        maxLedgeOverhangRatio: 0.4,
        slowDashMoveInches: 3,
        slopeTags: ["slope", "ramp"],
        trenchTag: "trench",
      },
    });

  const routeSingleLeg = (
    rawStart: Point2D,
    rawGoal: Point2D
  ): { legPoints: Point2D[]; routed: boolean; narrowGap: boolean } => {
    const startW = pointClearsTilde(worldToTilde(rawStart))
      ? rawStart
      : sanitizeEndpoint(rawStart, rawGoal);
    const goalW = pointClearsTilde(worldToTilde(rawGoal))
      ? rawGoal
      : sanitizeEndpoint(rawGoal, startW);

    const startT = worldToTilde(startW);
    const goalT = worldToTilde(goalW);

    // Check if rawGoal was squeezed out of a narrow alley between 2+ distinct impassable polygons
    const rawGoalSqueezedByTwoObstacles = (() => {
      if (distance2D(rawGoal, goalW) <= 0.02) return false;
      if (impassablePolys.some((p) => pointInPolygon(rawGoal, p.points))) {
        return false;
      }
      let overlappingCount = 0;
      for (const p of impassablePolys) {
        if (
          areBaseAndPolygonOverlapping2D(
            { center: rawGoal, rot, base },
            p.points,
            1e-4
          )
        ) {
          overlappingCount += 1;
        }
      }
      return overlappingCount >= 2;
    })();

    if (
      segmentClearsTilde(startT, goalT) ||
      segmentClearsWorldSqueeze(startW, goalW)
    ) {
      return {
        legPoints: [startW, goalW],
        routed: false,
        narrowGap: rawGoalSqueezedByTwoObstacles,
      };
    }

    const directCenterlineClear = !centerlinePiercesSingleImpassable(
      startW,
      rawGoal
    );
    const obsNodes = getObstacleNodes();
    const allNodes: { world: Point2D; tilde: Point2D }[] = [
      { world: startW, tilde: startT },
      { world: goalW, tilde: goalT },
      ...obsNodes,
    ];
    const n = allNodes.length;

    const gCost = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    const fCost = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    const parent = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    gCost[0] = 0;
    fCost[0] = distance2D(startW, goalW);

    while (true) {
      let u = -1;
      let bestF = Number.POSITIVE_INFINITY;
      for (let i = 0; i < n; i++) {
        if (!closed[i] && fCost[i] < bestF) {
          bestF = fCost[i];
          u = i;
        }
      }
      if (u === -1 || u === 1) break;
      closed[u] = 1;

      const uNode = allNodes[u];
      for (let v = 1; v < n; v++) {
        if (closed[v]) continue;
        const vNode = allNodes[v];
        const edgeDist = distance2D(uNode.world, vNode.world);
        const tentativeG = gCost[u] + edgeDist;
        if (tentativeG >= gCost[v] - 1e-7) continue;

        if (
          !segmentClearsTilde(uNode.tilde, vNode.tilde) &&
          !segmentClearsWorldSqueeze(uNode.world, vNode.world)
        ) {
          continue;
        }

        gCost[v] = tentativeG;
        parent[v] = u;
        fCost[v] =
          tentativeG + (v === 1 ? 0 : distance2D(vNode.world, goalW));
      }
    }

    let squeezedThroughGap = false;
    if (parent[1] !== -1) {
      const path: Point2D[] = [];
      let cur = 1;
      while (cur !== -1) {
        const pIdx = parent[cur];
        if (
          pIdx !== -1 &&
          !segmentClearsTilde(allNodes[pIdx].tilde, allNodes[cur].tilde)
        ) {
          squeezedThroughGap = true;
        }
        path.push(allNodes[cur].world);
        cur = pIdx;
      }
      path.reverse();
      return {
        legPoints: path,
        routed: path.length > 2,
        narrowGap:
          (!squeezedThroughGap && directCenterlineClear) ||
          rawGoalSqueezedByTwoObstacles,
      };
    }

    // Goal is in an unreachable sealed region (e.g. cross-board wall with a narrow breach).
    // Advance from the closest reachable node along its ray toward rawGoal up to jaw contact!
    let bestReachIdx = 0;
    let minRemDist = distance2D(startW, rawGoal);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(gCost[i])) continue;
      const d = distance2D(allNodes[i].world, rawGoal);
      if (d < minRemDist) {
        minRemDist = d;
        bestReachIdx = i;
      }
    }

    const anchorNode = allNodes[bestReachIdx];
    const targetT = worldToTilde(rawGoal);
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 14; iter++) {
      const mid = (lo + hi) * 0.5;
      const candT = {
        x: anchorNode.tilde.x + (targetT.x - anchorNode.tilde.x) * mid,
        y: anchorNode.tilde.y + (targetT.y - anchorNode.tilde.y) * mid,
      };
      const candW = tildeToWorld(candT);
      if (
        isWorldInBoard(candW) &&
        pointClearsTilde(candT, 1.001) &&
        segmentClearsTilde(anchorNode.tilde, candT, CLEAR_RAD)
      ) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const jawStopW = tildeToWorld({
      x: anchorNode.tilde.x + (targetT.x - anchorNode.tilde.x) * lo,
      y: anchorNode.tilde.y + (targetT.y - anchorNode.tilde.y) * lo,
    });

    const partialPath: Point2D[] = [];
    let cur = bestReachIdx;
    while (cur !== -1) {
      partialPath.push(allNodes[cur].world);
      cur = parent[cur];
    }
    partialPath.reverse();
    if (distance2D(partialPath[partialPath.length - 1], jawStopW) > 1e-3) {
      partialPath.push(jawStopW);
    }

    return {
      legPoints:
        partialPath.length >= 2 ? partialPath : [startW, jawStopW],
      routed: partialPath.length > 2,
      narrowGap: true,
    };
  };

  const outPoints: Point2D[] = [{ x: rawPoints[0].x, y: rawPoints[0].y }];
  let anyRouted = false;
  let anyNarrowGap = false;

  for (let i = 0; i < rawPoints.length - 1; i++) {
    const legStart = outPoints[outPoints.length - 1];
    const legEnd = rawPoints[i + 1];
    if (distance2D(legStart, legEnd) <= 1e-6) continue;
    const res = routeSingleLeg(legStart, legEnd);
    if (res.routed) anyRouted = true;
    if (res.narrowGap) anyNarrowGap = true;
    for (let k = 1; k < res.legPoints.length; k++) {
      outPoints.push(res.legPoints[k]);
    }
  }

  if (outPoints.length === 1) {
    outPoints.push({ x: rawPoints[0].x, y: rawPoints[0].y });
  }

  return {
    points: outPoints,
    routedAroundObstacle: anyRouted,
    gapTooNarrow: anyNarrowGap,
  };
}

/* ============================================================================
 * 3D Flying vs. Ground Sheer-Wall Climb / Fall Polyline Evaluator
 * ========================================================================== */

export interface EvaluateMovePath3DInput {
  rawPoints: Point2D[];
  startZ: number;
  rot: number;
  base: BaseShape;
  effHeight: number;
  maxMove: number;
  fly: boolean;
  ignoreDifficultTerrain?: boolean;
  ignoreClimbAndFall?: boolean;
  bypassLedgeBalance?: boolean;
  bypassObstacleRouting?: boolean;
  autoSnapZ: boolean;
  clampToMove: boolean;
  terrain: TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  enemyEngagementBuffer?: EnemyEngagementBufferSpec;
  footprintReachCap?: {
    startCenter: Point2D;
    startRot: number;
    maxReachInches: number;
  };
}

export interface EvaluatedMovePath3D {
  landingPos: Point2D;
  landingZ: number;
  desiredEndZ: number;
  horizLength: number;
  effectiveMoveDist: number;
  clampedEffectiveDist: number;
  totalClimbCost: number;
  isClamped: boolean;
  clampedAtWallBase: boolean;
  shortClimbHeight: number | null;
  overshoot: number;
  clampedPath: Point2D[];
  overshootPath: Point2D[];
  routedPath: Point2D[];
  routedAroundObstacle: boolean;
  gapTooNarrow: boolean;
  clampedToLedge: boolean;
  droppedFromThinLedge: boolean;
  climbEvents: ClimbEvent[];
  fallEvents: FallEvent[];
  previewClimbEvents: ClimbEvent[];
  previewFallEvents: FallEvent[];
  traversedHazardTags: string[];
  traversedDifficultPenalty: boolean;
  clampedByEngagementBuffer: boolean;
}

interface PolylineTerrainInterval {
  sStart: number;
  sEnd: number;
  pStart: Point2D;
  pEnd: Point2D;
  segDir: Point2D;
  terrainPiece: TerrainPiece | null;
  floorZ: number;
  overImpassable: boolean;
}

function slicePolylineByTerrain(
  rawPoints: Point2D[],
  terrain: TerrainPiece[],
  impassableTag: string
): PolylineTerrainInterval[] {
  if (rawPoints.length === 0) return [];
  if (rawPoints.length === 1) {
    const p = rawPoints[0];
    const walkablePiece = getTopmostTerrainAtPoint(p, terrain, {
      ignoreTag: impassableTag,
    });
    const rawTop = getTopmostTerrainAtPoint(p, terrain);
    return [
      {
        sStart: 0,
        sEnd: 0,
        pStart: p,
        pEnd: p,
        segDir: { x: 0, y: 1 },
        terrainPiece: walkablePiece,
        floorZ: walkablePiece ? walkablePiece.floorZ : 0,
        overImpassable: Boolean(rawTop && rawTop.tags.includes(impassableTag)),
      },
    ];
  }

  const intervals: PolylineTerrainInterval[] = [];
  let cumS = 0;

  for (let segIdx = 0; segIdx < rawPoints.length - 1; segIdx++) {
    const a = rawPoints[segIdx];
    const b = rawPoints[segIdx + 1];
    const segLen = distance2D(a, b);
    if (segLen <= 1e-7) continue;

    const segDir = { x: (b.x - a.x) / segLen, y: (b.y - a.y) / segLen };
    const rawTs: number[] = [0, 1];
    for (const piece of terrain) {
      const pts = piece.points;
      if (pts.length < 3) continue;
      for (let i = 0; i < pts.length; i++) {
        collectSegmentEdgeParamTs(a, b, pts[i], pts[(i + 1) % pts.length], rawTs);
      }
    }
    rawTs.sort((t1, t2) => t1 - t2);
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

    for (let k = 0; k < uniqueTs.length - 1; k++) {
      const t0 = uniqueTs[k];
      const t1 = uniqueTs[k + 1];
      const ds = (t1 - t0) * segLen;
      if (ds <= 1e-6) continue;

      const tMid = (t0 + t1) * 0.5;
      const midPt: Point2D = {
        x: a.x + (b.x - a.x) * tMid,
        y: a.y + (b.y - a.y) * tMid,
      };
      const walkablePiece = getTopmostTerrainAtPoint(midPt, terrain, {
        ignoreTag: impassableTag,
      });
      const rawTop = getTopmostTerrainAtPoint(midPt, terrain);
      const overImpassable = Boolean(
        rawTop && rawTop.tags.includes(impassableTag)
      );
      const floorZ = walkablePiece ? walkablePiece.floorZ : 0;
      const pStart: Point2D = {
        x: a.x + (b.x - a.x) * t0,
        y: a.y + (b.y - a.y) * t0,
      };
      const pEnd: Point2D = {
        x: a.x + (b.x - a.x) * t1,
        y: a.y + (b.y - a.y) * t1,
      };

      const prev = intervals[intervals.length - 1];
      if (
        prev &&
        (prev.terrainPiece?.id ?? null) === (walkablePiece?.id ?? null) &&
        Math.abs(prev.floorZ - floorZ) < 1e-6 &&
        prev.overImpassable === overImpassable &&
        Math.abs(prev.segDir.x - segDir.x) < 1e-4 &&
        Math.abs(prev.segDir.y - segDir.y) < 1e-4
      ) {
        prev.sEnd = cumS + t1 * segLen;
        prev.pEnd = pEnd;
        prev.segDir = segDir;
      } else {
        intervals.push({
          sStart: cumS + t0 * segLen,
          sEnd: cumS + t1 * segLen,
          pStart,
          pEnd,
          segDir,
          terrainPiece: walkablePiece,
          floorZ,
          overImpassable,
        });
      }
    }

    cumS += segLen;
  }

  if (intervals.length === 0) {
    const p = rawPoints[0];
    const walkablePiece = getTopmostTerrainAtPoint(p, terrain, {
      ignoreTag: impassableTag,
    });
    const rawTop = getTopmostTerrainAtPoint(p, terrain);
    intervals.push({
      sStart: 0,
      sEnd: 0,
      pStart: p,
      pEnd: p,
      segDir: { x: 0, y: 1 },
      terrainPiece: walkablePiece,
      floorZ: walkablePiece ? walkablePiece.floorZ : 0,
      overImpassable: Boolean(rawTop && rawTop.tags.includes(impassableTag)),
    });
  }

  return intervals;
}

function computeWallBasePoint(
  pathPoints: Point2D[],
  sCross: number,
  pCross: Point2D,
  incomingDir: Point2D,
  upperPiece: TerrainPiece | null,
  lowerZ: number,
  rot: number,
  base: BaseShape,
  effHeight: number,
  terrain: TerrainPiece[],
  movementRules: MovementRulesConfig,
  blockers?: readonly UnitFootprint3D[],
  board?: BoardConfig
): { point: Point2D; backoffArcS: number; dirRadius: number } {
  const dirRadius = baseSupportRadiusInWorldDir(rot, base, incomingDir);
  const rawBackoffS = sCross - dirRadius;
  const backoffArcS = rawBackoffS <= 2.5e-3 ? 0 : Math.max(0, rawBackoffS);
  let cand = pointAtDistanceAlongPolyline(pathPoints, backoffArcS).point;

  if (
    upperPiece &&
    areBaseAndPolygonOverlapping2D(
      { center: cand, rot, base },
      upperPiece.points,
      1e-5
    )
  ) {
    const mtv = computeBasePolygonOverlapMTV(
      { center: cand, rot, base },
      upperPiece.points,
      pathPoints[0]
    );
    if (mtv) {
      cand = { x: cand.x + mtv.x, y: cand.y + mtv.y };
    }
  } else if (upperPiece && pointInPolygon(cand, upperPiece.points)) {
    cand = {
      x: pCross.x - incomingDir.x * (dirRadius + FLUSH_CONTACT_MARGIN_IN),
      y: pCross.y - incomingDir.y * (dirRadius + FLUSH_CONTACT_MARGIN_IN),
    };
  }

  cand = resolveNonOverlappingPosition({
    candidate: cand,
    rot,
    base,
    zEnd: lowerZ,
    effHeight,
    blockers: blockers ?? [],
    board,
    approachFrom: pathPoints[0],
    terrain,
    movementRules,
  });

  return {
    point: { x: roundCoord(cand.x), y: roundCoord(cand.y) },
    backoffArcS,
    dirRadius,
  };
}

/**
 * Pure ruleset-driven 3D Flying vs. Ground Sheer-Wall Climb / Drop / Obstacle-Routing evaluator.
 * Reads all vertical thresholds, overhang ratios, and terrain tags strictly from `input.movementRules`.
 */
export function evaluateMovePath3D(
  input: EvaluateMovePath3DInput
): EvaluatedMovePath3D {
  const {
    rawPoints,
    startZ,
    rot,
    base,
    effHeight,
    maxMove,
    fly,
    ignoreDifficultTerrain = false,
    ignoreClimbAndFall = false,
    bypassLedgeBalance = false,
    bypassObstacleRouting = false,
    autoSnapZ,
    clampToMove,
    terrain,
    movementRules,
    blockers,
    board,
    enemyEngagementBuffer,
    footprintReachCap,
  } = input;

  if (rawPoints.length === 0) {
    return {
      landingPos: { x: 0, y: 0 },
      landingZ: startZ,
      desiredEndZ: startZ,
      horizLength: 0,
      effectiveMoveDist: 0,
      clampedEffectiveDist: 0,
      totalClimbCost: 0,
      isClamped: false,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: 0,
      clampedPath: [],
      overshootPath: [],
      routedPath: [],
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: false,
      droppedFromThinLedge: false,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: false,
    };
  }

  const impassableTag = movementRules.impassableTag || "impassable";
  const freeClimbBaseWidth = movementRules.freeClimbBaseWidth ?? true;
  const gapSqueezeRatio = movementRules.gapSqueezeRatio ?? 0.5;
  const minAreaOverlap = movementRules.areaTerrainMinOverlapRatio ?? 0.5;
  const startPos = rawPoints[0];
  const rawDesiredPos = rawPoints[rawPoints.length - 1];
  const cap = Math.max(0, maxMove);

  const { rx: baseRx, ry: baseRy } = getBaseRadiiInches(base);
  const baseArea = Math.PI * baseRx * baseRy;
  const impassablePolys = terrain.filter(
    (p) => p.points.length >= 3 && p.tags.includes(impassableTag)
  );

  const polygonAreaAbs = (pts: readonly Point2D[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) * 0.5;
  };

  const isFootprintInTerrain = (
    center: Point2D,
    piece: TerrainPiece | null,
    forMinedContact = false
  ): boolean => {
    if (!piece || piece.points.length < 3) return false;
    if (isBaseInAreaTerrain({ center, rot, base }, piece.points, minAreaOverlap)) {
      return true;
    }
    if (
      forMinedContact &&
      piece.tags.includes("mined") &&
      polygonAreaAbs(piece.points) <= 0.5 * baseArea + 1e-6
    ) {
      return areBaseAndPolygonOverlapping2D(
        { center, rot, base },
        piece.points,
        1e-5
      );
    }
    return false;
  };

  const collectLandingHazardsAt = (
    pos: Point2D,
    zVal: number,
    includeDifficult: boolean
  ): string[] => {
    const tags = new Set<string>();
    for (const piece of terrain) {
      if (piece.tags.includes(impassableTag)) continue;
      if (
        Math.abs(piece.floorZ - zVal) >
        movementRules.freeStepUpMaxInches + 1e-4
      ) {
        continue;
      }
      if (
        includeDifficult &&
        piece.tags.includes(movementRules.difficultTag || "difficult") &&
        isFootprintInTerrain(pos, piece, false)
      ) {
        tags.add(movementRules.difficultTag || "difficult");
      }
      if (
        piece.tags.includes("dangerous") &&
        isFootprintInTerrain(pos, piece, false)
      ) {
        tags.add("dangerous");
      }
      if (
        piece.tags.includes("mined") &&
        isFootprintInTerrain(pos, piece, true)
      ) {
        tags.add("mined");
      }
    }
    return [...tags];
  };

  const overlapsAnyImpassable = (pt: Point2D): boolean =>
    impassablePolys.some((p) =>
      areBaseAndPolygonOverlapping2D({ center: pt, rot, base }, p.points, 1e-4)
    );

  const resolveFixedZLanding = (
    pt: Point2D,
    zVal: number
  ): { pos: Point2D; pushedByBuffer: boolean } => {
    const resolvedWithBuffer = resolveNonOverlappingPosition({
      candidate: pt,
      rot,
      base,
      zEnd: zVal,
      effHeight,
      blockers: blockers ?? [],
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      terrain,
      movementRules,
    });
    let pushedByBuffer = false;
    if (enemyEngagementBuffer) {
      const resolvedNoBuffer = resolveNonOverlappingPosition({
        candidate: pt,
        rot,
        base,
        zEnd: zVal,
        effHeight,
        blockers: blockers ?? [],
        board,
        approachFrom: startPos,
        terrain,
        movementRules,
      });
      pushedByBuffer =
        distance2D(resolvedWithBuffer, resolvedNoBuffer) > 5e-3;
    }
    return {
      pos: {
        x: roundCoord(resolvedWithBuffer.x),
        y: roundCoord(resolvedWithBuffer.y),
      },
      pushedByBuffer,
    };
  };

  // 1. Auto-Z OFF: pure horizontal 2D movement at fixed startZ (with obstacle routing for non-flying ground moves)
  if (!autoSnapZ) {
    const routeRes =
      !fly && !ignoreClimbAndFall && !bypassObstacleRouting
        ? routeGroundPathAroundImpassable({
            rawPoints,
            rot,
            base,
            terrain,
            impassableTag,
            board,
            gapSqueezeRatio,
          })
        : {
            points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
            routedAroundObstacle: false,
            gapTooNarrow: false,
          };
    const pathPts = routeRes.points;
    const horizLength = totalPolylineLength(pathPts);
    const polyClamp = pointAtDistanceAlongPolyline(pathPts, cap);
    let activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped
      ? polyClamp.point
      : pathPts[pathPts.length - 1];
    let { pos: landingPos, pushedByBuffer } = resolveFixedZLanding(
      rawTarget,
      startZ
    );
    if (clampToMove && footprintReachCap) {
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: footprintReachCap.startCenter,
        startRot: footprintReachCap.startRot,
        endCenter: landingPos,
        endRot: rot,
        base,
        maxReachInches: footprintReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        activelyClamped = true;
        const fixedReach = resolveFixedZLanding(reachRes.center, startZ);
        landingPos = fixedReach.pos;
        pushedByBuffer = pushedByBuffer || fixedReach.pushedByBuffer;
      }
    }
    const clampedPath = activelyClamped
      ? [...polyClamp.clampedPath.slice(0, -1), { x: landingPos.x, y: landingPos.y }]
      : [...pathPts.slice(0, -1), { x: landingPos.x, y: landingPos.y }];
    return {
      landingPos,
      landingZ: startZ,
      desiredEndZ: startZ,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped
        ? polyClamp.clampedLength
        : horizLength,
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath,
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      routedPath: pathPts,
      routedAroundObstacle: routeRes.routedAroundObstacle,
      gapTooNarrow: routeRes.gapTooNarrow,
      clampedToLedge: false,
      droppedFromThinLedge: false,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: pushedByBuffer,
    };
  }

  // 1.5. TELEPORT / FORCED IGNORE CLIMB & DIFFICULT (`ignoreClimbAndFall === true`)
  if (ignoreClimbAndFall) {
    const horizLength = totalPolylineLength(rawPoints);
    const polyClamp = pointAtDistanceAlongPolyline(rawPoints, cap);
    const activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped ? polyClamp.point : rawDesiredPos;
    const resolved3D = resolveLandingPosition3D({
      candidate: rawTarget,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      bypassLedgeBalance,
    });
    const desired3D = activelyClamped
      ? resolveLandingPosition3D({
          candidate: rawDesiredPos,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
        })
      : resolved3D;
    const clampedPath = activelyClamped
      ? polyClamp.clampedPath
      : [...rawPoints.slice(0, -1), resolved3D.pos];

    return {
      landingPos: resolved3D.pos,
      landingZ: resolved3D.z,
      desiredEndZ: desired3D.z,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped
        ? polyClamp.clampedLength
        : totalPolylineLength(clampedPath),
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath,
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      routedPath: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: resolved3D.clampedToLedge,
      droppedFromThinLedge: resolved3D.droppedFromThinLedge,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: resolved3D.pushedByBuffer,
    };
  }

  // 2. FLYING (`fly === true`): ignores mid-path ground obstacle detours, enforces legal destination landing
  //    and true 3D diagonal hypotenuse between actual start (x0, y0, startZ) and actual landing (xEnd, yEnd, zEnd).
  if (fly) {
    const desired3D = resolveLandingPosition3D({
      candidate: rawDesiredPos,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      bypassLedgeBalance,
    });

    const flyPoints = [
      ...rawPoints.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      desired3D.pos,
    ];
    const horizLength = totalPolylineLength(flyPoints);
    const effectiveMoveDist = Math.hypot(horizLength, desired3D.z - startZ);
    const activelyClamped = clampToMove && effectiveMoveDist > cap + 1e-6;

    if (!activelyClamped) {
      let resolvedFly = desired3D;
      let reachWasClamped = false;
      if (clampToMove && footprintReachCap) {
        const reachRes = clampCenterToBaseFootprintReach2D({
          startCenter: footprintReachCap.startCenter,
          startRot: footprintReachCap.startRot,
          endCenter: desired3D.pos,
          endRot: rot,
          base,
          maxReachInches: footprintReachCap.maxReachInches,
        });
        if (reachRes.clamped) {
          reachWasClamped = true;
          resolvedFly = resolveLandingPosition3D({
            candidate: reachRes.center,
            rot,
            base,
            effHeight,
            terrain,
            movementRules,
            blockers,
            board,
            approachFrom: startPos,
            enemyEngagementBuffer,
            bypassLedgeBalance,
          });
        }
      }
      const finalFlyPos: Point2D = {
        x: roundCoord(resolvedFly.pos.x),
        y: roundCoord(resolvedFly.pos.y),
      };
      const finalClampedPath = [...flyPoints.slice(0, -1), finalFlyPos];
      const clampedEff = reachWasClamped
        ? Math.hypot(totalPolylineLength(finalClampedPath), resolvedFly.z - startZ)
        : effectiveMoveDist;
      const flyHazards = collectLandingHazardsAt(
        finalFlyPos,
        resolvedFly.z,
        false
      );
      return {
        landingPos: finalFlyPos,
        landingZ: resolvedFly.z,
        desiredEndZ: desired3D.z,
        horizLength,
        effectiveMoveDist,
        clampedEffectiveDist: clampedEff,
        totalClimbCost: 0,
        isClamped: reachWasClamped,
        clampedAtWallBase: false,
        shortClimbHeight: null,
        overshoot: reachWasClamped
          ? Math.max(0, effectiveMoveDist - clampedEff)
          : 0,
        clampedPath: finalClampedPath,
        overshootPath: reachWasClamped ? [finalFlyPos, desired3D.pos] : [],
        routedPath: flyPoints,
        routedAroundObstacle: false,
        gapTooNarrow: false,
        clampedToLedge: resolvedFly.clampedToLedge,
        droppedFromThinLedge: resolvedFly.droppedFromThinLedge,
        climbEvents: [],
        fallEvents: [],
        previewClimbEvents: [],
        previewFallEvents: [],
        traversedHazardTags: flyHazards,
        traversedDifficultPenalty: false,
        clampedByEngagementBuffer: resolvedFly.pushedByBuffer,
      };
    }

    const intervals = slicePolylineByTerrain(flyPoints, terrain, impassableTag);
    let bestS = 0;
    for (const iv of intervals) {
      if (iv.overImpassable) {
        // Cannot end a clamped flight perched atop an impassable blocker; allow backing off to outer rim
        const preRad = baseSupportRadiusInWorldDir(rot, base, iv.segDir);
        const preS = Math.max(0, iv.sStart - preRad - FLUSH_CONTACT_MARGIN_IN);
        const prePt = pointAtDistanceAlongPolyline(flyPoints, preS).point;
        const preZ = getTerrainFloorAtPoint(prePt, terrain, impassableTag);
        if (
          Math.hypot(preS, preZ - startZ) <= cap + 1e-6 &&
          preS >= bestS &&
          !overlapsAnyImpassable(prePt)
        ) {
          bestS = preS;
        }
        continue;
      }
      const dz = Math.abs(iv.floorZ - startZ);
      if (dz <= cap + 1e-6) {
        const maxHorizOnFloor = Math.sqrt(Math.max(0, cap * cap - dz * dz));
        if (maxHorizOnFloor >= iv.sStart - 1e-6) {
          const candS = Math.min(iv.sEnd, maxHorizOnFloor);
          const candPt = pointAtDistanceAlongPolyline(flyPoints, candS).point;
          if (!overlapsAnyImpassable(candPt)) {
            if (candS >= bestS) {
              bestS = candS;
            }
          } else {
            // Search within [iv.sStart, candS] in case iv.sStart is clear and candS encroached on an upcoming rim
            const startPt = pointAtDistanceAlongPolyline(
              flyPoints,
              iv.sStart
            ).point;
            if (!overlapsAnyImpassable(startPt)) {
              let lo = iv.sStart;
              let hi = candS;
              for (let iter = 0; iter < 14; iter++) {
                const mid = (lo + hi) * 0.5;
                const midPt = pointAtDistanceAlongPolyline(flyPoints, mid).point;
                if (!overlapsAnyImpassable(midPt)) {
                  lo = mid;
                } else {
                  hi = mid;
                }
              }
              if (lo >= bestS) {
                bestS = lo;
              }
            }
          }
        }
      }
    }

    const split = pointAtDistanceAlongPolyline(flyPoints, bestS);
    let clamped3D = resolveLandingPosition3D({
      candidate: split.point,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      bypassLedgeBalance,
    });
    if (clampToMove && footprintReachCap) {
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: footprintReachCap.startCenter,
        startRot: footprintReachCap.startRot,
        endCenter: clamped3D.pos,
        endRot: rot,
        base,
        maxReachInches: footprintReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        clamped3D = resolveLandingPosition3D({
          candidate: reachRes.center,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
        });
      }
    }
    const finalClampedFlyPos: Point2D = {
      x: roundCoord(clamped3D.pos.x),
      y: roundCoord(clamped3D.pos.y),
    };
    const landedPath = [
      ...split.clampedPath.slice(0, -1),
      finalClampedFlyPos,
    ];
    const landedHoriz = totalPolylineLength(landedPath);
    const clampedEff = Math.min(
      cap,
      Math.hypot(landedHoriz, clamped3D.z - startZ)
    );
    const clampedFlyHazards = collectLandingHazardsAt(
      finalClampedFlyPos,
      clamped3D.z,
      false
    );

    return {
      landingPos: finalClampedFlyPos,
      landingZ: clamped3D.z,
      desiredEndZ: desired3D.z,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: clampedEff,
      totalClimbCost: 0,
      isClamped: true,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: Math.max(0, effectiveMoveDist - clampedEff),
      clampedPath: landedPath,
      overshootPath: split.overshootPath,
      routedPath: flyPoints,
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: clamped3D.clampedToLedge,
      droppedFromThinLedge: clamped3D.droppedFromThinLedge,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: clampedFlyHazards,
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: clamped3D.pushedByBuffer,
    };
  }

  // 3. GROUND (`fly === false`, Auto-Z ON):
  //    a) Route around `"impassable"` terrain polygons (with 50% base-width mid-move gap squeeze, unless `bypassObstacleRouting`).
  //    b) Pre-resolve desired 3D landing (`40%` ledge overhang / thin-fence drop / solid walls) so unstandable
  //       `0.5"` fences drop cleanly to `0"` ground without charging false climb costs.
  //    c) Evaluate arc-length intervals with Free Base-Width Upward Sheer Climbs (`freeClimbBaseWidth`).
  const initialRoute = !bypassObstacleRouting
    ? routeGroundPathAroundImpassable({
        rawPoints,
        rot,
        base,
        terrain,
        impassableTag,
        board,
        gapSqueezeRatio,
      })
    : {
        points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
        routedAroundObstacle: false,
        gapTooNarrow: false,
      };

  const preApproach =
    initialRoute.points.length >= 2
      ? initialRoute.points[initialRoute.points.length - 2]
      : startPos;
  const desired3D = resolveLandingPosition3D({
    candidate: initialRoute.points[initialRoute.points.length - 1],
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers,
    board,
    approachFrom: preApproach,
    enemyEngagementBuffer,
    bypassLedgeBalance,
  });

  const routedPoints: Point2D[] = [
    ...initialRoute.points.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
    desired3D.pos,
  ];
  const horizLength = totalPolylineLength(routedPoints);
  const desiredEndZ = desired3D.z;
  const intervals = slicePolylineByTerrain(routedPoints, terrain, impassableTag);

  let cumEffective = 0;
  let totalClimbCost = 0;
  let prevZ = startZ;
  let prevTerrain = getTopmostTerrainAtPoint(startPos, terrain, {
    ignoreTag: impassableTag,
  });
  const diffTag = movementRules.difficultTag || "difficult";
  const diffMult = Math.max(1, movementRules.difficultTerrainMultiplier || 2.0);
  let traversedDifficultPenalty = false;

  const climbEvents: ClimbEvent[] = [];
  const fallEvents: FallEvent[] = [];
  const previewClimbEvents: ClimbEvent[] = [];
  const previewFallEvents: FallEvent[] = [];
  const hazardSet = new Set<string>();

  let hasClamped = false;
  let clampedAtWallBase = false;
  let shortClimbHeight: number | null = null;
  let clampArcS = horizLength;
  let rawClampPoint: Point2D = desired3D.pos;
  let rawClampZ = desiredEndZ;
  let clampedEffectiveDist = 0;

  const intervalEntersAreaTerrain = (
    s0: number,
    s1: number,
    piece: TerrainPiece | null,
    forMined = false
  ): boolean => {
    if (!piece || piece.points.length < 3) return false;
    const endS = Math.max(s0, s1);
    const span = endS - s0;
    const steps = Math.max(2, Math.min(8, Math.ceil(span / 0.25) + 1));
    for (let k = 0; k <= steps; k++) {
      const s = steps === 0 ? s0 : s0 + (span * k) / steps;
      const pt = pointAtDistanceAlongPolyline(routedPoints, s).point;
      if (isFootprintInTerrain(pt, piece, forMined)) {
        return true;
      }
    }
    return false;
  };

  for (const tag of collectLandingHazardsAt(startPos, startZ, true)) {
    hazardSet.add(tag);
  }

  const isUpwardSheerTransition = (
    fromZ: number,
    fromTerrain: TerrainPiece | null,
    toZ: number,
    toTerrain: TerrainPiece | null
  ): boolean => {
    const deltaZ = toZ - fromZ;
    if (deltaZ <= movementRules.freeStepUpMaxInches + 1e-6) return false;
    const isSlope = Boolean(
      toTerrain &&
        toTerrain.tags.some((t) => movementRules.slopeTags.includes(t))
    );
    if (isSlope) return false;
    const isFreeTrenchOrSideExit = Boolean(
      fromTerrain &&
        (fromTerrain.tags.includes(movementRules.trenchTag) ||
          fromTerrain.tags.some((t) => movementRules.slopeTags.includes(t))) &&
        deltaZ <= movementRules.trenchFreeExitMaxInches + 1e-6
    );
    return !isFreeTrenchOrSideExit;
  };

  let pendingFreeRoofEndS = 0;

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const nextZ = iv.floorZ;
    const nextTerrain = iv.terrainPiece;

    if (Math.abs(nextZ - prevZ) > 1e-5 && (i > 0 || iv.sEnd > 1e-6)) {
      const deltaZ = nextZ - prevZ;

      if (deltaZ > 0) {
        if (isUpwardSheerTransition(prevZ, prevTerrain, nextZ, nextTerrain)) {
          // Sheer Climb!
          const wallBase = computeWallBasePoint(
            routedPoints,
            iv.sStart,
            iv.pStart,
            iv.segDir,
            nextTerrain,
            prevZ,
            rot,
            base,
            effHeight,
            terrain,
            movementRules,
            blockers,
            board
          );
          const fullLedgeArcS = Math.min(
            horizLength,
            iv.sStart + wallBase.dirRadius
          );
          const fullLedgePt = pointAtDistanceAlongPolyline(
            routedPoints,
            fullLedgeArcS
          ).point;

          const climbEv: ClimbEvent = {
            climbHeight: roundCoord(deltaZ),
            wallBasePoint: wallBase.point,
            fullLedgePoint: {
              x: roundCoord(fullLedgePt.x),
              y: roundCoord(fullLedgePt.y),
            },
            lowerZ: prevZ,
            upperZ: nextZ,
            terrainId: nextTerrain?.id ?? prevTerrain?.id ?? null,
            terrainLabel:
              nextTerrain?.label ??
              (prevTerrain ? `${prevTerrain.label} Parapet` : "Sheer Wall"),
          };
          previewClimbEvents.push(climbEv);
          totalClimbCost += deltaZ;

          if (freeClimbBaseWidth) {
            pendingFreeRoofEndS = Math.max(
              pendingFreeRoofEndS,
              iv.sStart + wallBase.dirRadius
            );
          }

          if (
            clampToMove &&
            !hasClamped &&
            cumEffective + deltaZ > cap + 1e-6
          ) {
            // Move-Cap runs short of +deltaZ: clamp real unit at wallBasePoint on lowerZ!
            hasClamped = true;
            clampedAtWallBase = true;
            shortClimbHeight = roundCoord(deltaZ);
            clampArcS = wallBase.backoffArcS;
            rawClampPoint = wallBase.point;
            rawClampZ = prevZ;
            clampedEffectiveDist = cumEffective;
          }

          cumEffective += deltaZ;
          if (!hasClamped) {
            climbEvents.push(climbEv);
          }
        }
      } else {
        // Downward transition: 0" vertical cost, zero free base-width jump, check >= fallMinDropInches
        pendingFreeRoofEndS = 0;
        const drop = prevZ - nextZ;
        if (drop >= movementRules.fallMinDropInches - 1e-6) {
          const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
          const fallEv: FallEvent = {
            dropInches: roundCoord(drop),
            bonusInjuryDice: Math.floor((drop + 1e-6) / bonusDiv),
            fromZ: prevZ,
            toZ: nextZ,
            ...(prevTerrain ? { fromTerrainLabel: prevTerrain.label } : {}),
          };
          previewFallEvents.push(fallEv);
          if (!hasClamped) {
            fallEvents.push(fallEv);
          }
        }
      }

      prevZ = nextZ;
      prevTerrain = nextTerrain;
    }

    // Determine paid horizontal arc span `[paidStartS, paidEndS]` on this interval:
    //  - After an upward sheer climb (`freeClimbBaseWidth`), `[iv.sStart, min(iv.sEnd, pendingFreeRoofEndS)]`
    //    is the free `0.00"` ledge placement zone up to `fullLedgePoint` (`+R`).
    //  - Before an upcoming upward sheer climb (`freeClimbBaseWidth`), approach ends at flush outer wall
    //    contact `s_wall - R_dir` (`wallBasePoint`).
    let paidStartS = freeClimbBaseWidth
      ? Math.min(iv.sEnd, Math.max(iv.sStart, pendingFreeRoofEndS))
      : iv.sStart;
    let paidEndS = iv.sEnd;

    if (freeClimbBaseWidth && i + 1 < intervals.length) {
      const nextIv = intervals[i + 1];
      if (
        isUpwardSheerTransition(
          nextZ,
          nextTerrain,
          nextIv.floorZ,
          nextIv.terrainPiece
        )
      ) {
        const approachDirRad = baseSupportRadiusInWorldDir(
          rot,
          base,
          nextIv.segDir
        );
        const rawContactS = nextIv.sStart - approachDirRad;
        const contactS =
          rawContactS <= 2.5e-3 ? 0 : Math.max(iv.sStart, rawContactS);
        paidEndS = Math.min(paidEndS, contactS);
      }
    }

    const ds = Math.max(0, paidEndS - paidStartS);
    const rawIntervalLen = Math.max(0, iv.sEnd - iv.sStart);
    const wasClampedBeforeInterval = hasClamped;
    const isDifficultInterval = Boolean(
      !ignoreDifficultTerrain &&
        rawIntervalLen > 1e-6 &&
        nextTerrain &&
        nextTerrain.tags.includes(diffTag) &&
        diffMult > 1 + 1e-6 &&
        intervalEntersAreaTerrain(iv.sStart, iv.sEnd, nextTerrain, false)
    );
    const segMult = isDifficultInterval && ds > 1e-6 ? diffMult : 1.0;
    const segCost = ds * segMult;

    if (clampToMove && !hasClamped && cumEffective + segCost > cap + 1e-6) {
      const remainAllowance = Math.max(0, cap - cumEffective);
      const remainHoriz = remainAllowance / segMult;
      clampArcS = paidStartS + remainHoriz;
      rawClampPoint = pointAtDistanceAlongPolyline(
        routedPoints,
        clampArcS
      ).point;
      rawClampZ = iv.floorZ;
      clampedEffectiveDist = cap;
      hasClamped = true;
    }

    if (!wasClampedBeforeInterval && nextTerrain) {
      const traversedEndS = hasClamped
        ? Math.min(iv.sEnd, clampArcS)
        : iv.sEnd;
      if (traversedEndS >= iv.sStart - 1e-6) {
        const traversedPaidLen =
          Math.min(paidEndS, traversedEndS) - paidStartS;
        if (
          isDifficultInterval &&
          traversedPaidLen > 1e-6 &&
          intervalEntersAreaTerrain(iv.sStart, traversedEndS, nextTerrain, false)
        ) {
          traversedDifficultPenalty = true;
          hazardSet.add(diffTag);
        }
        if (
          nextTerrain.tags.includes("dangerous") &&
          intervalEntersAreaTerrain(iv.sStart, traversedEndS, nextTerrain, false)
        ) {
          hazardSet.add("dangerous");
        }
        if (
          nextTerrain.tags.includes("mined") &&
          intervalEntersAreaTerrain(iv.sStart, traversedEndS, nextTerrain, true)
        ) {
          hazardSet.add("mined");
        }
      }
    }

    cumEffective += segCost;
    if (iv.sEnd >= pendingFreeRoofEndS - 1e-6) {
      pendingFreeRoofEndS = 0;
    }
  }

  const effectiveMoveDist = cumEffective;

  if (!hasClamped) {
    let resolvedUnclamped = desired3D;
    let reachWasClamped = false;
    if (clampToMove && footprintReachCap) {
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: footprintReachCap.startCenter,
        startRot: footprintReachCap.startRot,
        endCenter: desired3D.pos,
        endRot: rot,
        base,
        maxReachInches: footprintReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        reachWasClamped = true;
        resolvedUnclamped = resolveLandingPosition3D({
          candidate: reachRes.center,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
        });
      }
    }

    const finalLanding: Point2D = {
      x: roundCoord(resolvedUnclamped.pos.x),
      y: roundCoord(resolvedUnclamped.pos.y),
    };
    for (const tag of collectLandingHazardsAt(
      finalLanding,
      resolvedUnclamped.z,
      !ignoreDifficultTerrain
    )) {
      hazardSet.add(tag);
    }
    const finalClampedPath = [
      ...routedPoints.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      finalLanding,
    ];
    const clampedEff = reachWasClamped
      ? Math.min(effectiveMoveDist, totalPolylineLength(finalClampedPath))
      : effectiveMoveDist;
    return {
      landingPos: finalLanding,
      landingZ: resolvedUnclamped.z,
      desiredEndZ,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: clampedEff,
      totalClimbCost,
      isClamped: reachWasClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: reachWasClamped
        ? Math.max(0, effectiveMoveDist - clampedEff)
        : 0,
      clampedPath: finalClampedPath,
      overshootPath: reachWasClamped ? [finalLanding, desired3D.pos] : [],
      routedPath: routedPoints,
      routedAroundObstacle: initialRoute.routedAroundObstacle,
      gapTooNarrow: initialRoute.gapTooNarrow,
      clampedToLedge: resolvedUnclamped.clampedToLedge,
      droppedFromThinLedge: resolvedUnclamped.droppedFromThinLedge,
      climbEvents,
      fallEvents,
      previewClimbEvents,
      previewFallEvents,
      traversedHazardTags: [...hazardSet],
      traversedDifficultPenalty,
      clampedByEngagementBuffer: resolvedUnclamped.pushedByBuffer,
    };
  }

  let resolvedClamp = clampedAtWallBase
    ? {
        pos: rawClampPoint,
        z: rawClampZ,
        pushedByBuffer: false,
        clampedToLedge: false,
        droppedFromThinLedge: false,
      }
    : resolveLandingPosition3D({
        candidate: rawClampPoint,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
      });

  // Mid-squeeze destination check: if clamping stopped inside a 50% narrow gap where 100% of the
  // base cannot fit without overlapping impassable terrain, back off along routedPoints to the entrance.
  if (!clampedAtWallBase && overlapsAnyImpassable(resolvedClamp.pos)) {
    const step = 0.1;
    let sPrev = clampArcS;
    let sFound: number | null = null;
    for (let s = clampArcS - step; s >= -step + 1e-6; s -= step) {
      const sClamped = Math.max(0, s);
      const pt = pointAtDistanceAlongPolyline(routedPoints, sClamped).point;
      if (!overlapsAnyImpassable(pt)) {
        let lo = sClamped;
        let hi = sPrev;
        for (let iter = 0; iter < 12; iter++) {
          const mid = (lo + hi) * 0.5;
          const midPt = pointAtDistanceAlongPolyline(routedPoints, mid).point;
          if (!overlapsAnyImpassable(midPt)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        sFound = lo;
        break;
      }
      sPrev = sClamped;
      if (sClamped <= 0) break;
    }
    if (sFound !== null) {
      const arcDelta = Math.max(0, clampArcS - sFound);
      clampArcS = sFound;
      rawClampPoint = pointAtDistanceAlongPolyline(routedPoints, clampArcS).point;
      clampedEffectiveDist = Math.max(0, clampedEffectiveDist - arcDelta);
      resolvedClamp = resolveLandingPosition3D({
        candidate: rawClampPoint,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
      });
    }
  }

  if (clampToMove && footprintReachCap) {
    const reachRes = clampCenterToBaseFootprintReach2D({
      startCenter: footprintReachCap.startCenter,
      startRot: footprintReachCap.startRot,
      endCenter: resolvedClamp.pos,
      endRot: rot,
      base,
      maxReachInches: footprintReachCap.maxReachInches,
    });
    if (reachRes.clamped) {
      resolvedClamp = resolveLandingPosition3D({
        candidate: reachRes.center,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
      });
    }
  }

  const split = pointAtDistanceAlongPolyline(routedPoints, clampArcS);
  const landingPos: Point2D = {
    x: roundCoord(resolvedClamp.pos.x),
    y: roundCoord(resolvedClamp.pos.y),
  };
  const landingZ = resolvedClamp.z;
  for (const tag of collectLandingHazardsAt(
    landingPos,
    landingZ,
    !ignoreDifficultTerrain
  )) {
    hazardSet.add(tag);
  }

  const clampedPath =
    split.clampedPath.length > 0
      ? [
          ...split.clampedPath.slice(0, -1),
          { x: landingPos.x, y: landingPos.y },
        ]
      : [{ x: landingPos.x, y: landingPos.y }];
  const overshootPath =
    split.overshootPath.length > 0
      ? [{ x: landingPos.x, y: landingPos.y }, ...split.overshootPath.slice(1)]
      : split.overshootPath;

  return {
    landingPos,
    landingZ,
    desiredEndZ,
    horizLength,
    effectiveMoveDist,
    clampedEffectiveDist,
    totalClimbCost,
    isClamped: true,
    clampedAtWallBase,
    shortClimbHeight,
    overshoot: Math.max(0, effectiveMoveDist - clampedEffectiveDist),
    clampedPath,
    overshootPath,
    routedPath: routedPoints,
    routedAroundObstacle: initialRoute.routedAroundObstacle,
    gapTooNarrow: initialRoute.gapTooNarrow,
    clampedToLedge: resolvedClamp.clampedToLedge,
    droppedFromThinLedge: resolvedClamp.droppedFromThinLedge,
    climbEvents,
    fallEvents,
    previewClimbEvents,
    previewFallEvents,
    traversedHazardTags: [...hazardSet],
    traversedDifficultPenalty,
    clampedByEngagementBuffer: resolvedClamp.pushedByBuffer,
  };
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
  infiniteHeightTags?: readonly string[];
}

const DEFAULT_INFINITE_HEIGHT_TAGS: readonly string[] = ["smoke"];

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
  terrain: readonly TerrainPiece[],
  infiniteTagSet?: ReadonlySet<string>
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
  if (infiniteTagSet && infiniteTagSet.size > 0) {
    for (let i = matching.length - 1; i >= 0; i--) {
      const piece = matching[i];
      if (piece.tags.some((t) => infiniteTagSet.has(t))) {
        return {
          floorZ: topmost.floorZ,
          obstacleTop: Number.POSITIVE_INFINITY,
          terrainId: piece.id,
          label: piece.label,
        };
      }
    }
  }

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
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
  } = input;
  const infSet = new Set(infiniteHeightTags);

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

    // Check if either center or contactPt sits inside infinite-height Smoke, or if both sit inside a shared taller obstacle
    let sharedBlocker: TerrainPiece | null = null;
    let infiniteSmokeBlocker: TerrainPiece | null = null;
    for (const piece of terrain) {
      const obsIn = pointInPolygon(
        { x: observerState.x, y: observerState.y },
        piece.points
      );
      const tgtIn = pointInPolygon(
        { x: targetState.x, y: targetState.y },
        piece.points
      );
      const contactIn = pointInPolygon(contactPt, piece.points);
      if (
        (obsIn || tgtIn || contactIn) &&
        piece.tags.some((t) => infSet.has(t))
      ) {
        infiniteSmokeBlocker = piece;
      }
      if (obsIn && tgtIn) {
        if (!sharedBlocker || piece.blockingZ > sharedBlocker.blockingZ) {
          sharedBlocker = piece;
        }
      }
    }

    const activeBlocker = infiniteSmokeBlocker ?? sharedBlocker;
    const obstacleTop = infiniteSmokeBlocker
      ? Number.POSITIVE_INFINITY
      : sharedBlocker
      ? sharedBlocker.blockingZ
      : Math.min(obsFloor, tgtFloor, 0);
    const interval: LoSInterval25D = {
      dStart: 0,
      dEnd: 0,
      floorZ: obsFloor,
      obstacleTop,
      terrainId: activeBlocker?.id ?? null,
      label: activeBlocker?.label ?? "Contact",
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

    const elev = evaluateTerrainPointElevation(midPt, terrain, infSet);
    const prev = intervals[intervals.length - 1];
    if (
      prev &&
      prev.terrainId === elev.terrainId &&
      Math.abs(prev.floorZ - elev.floorZ) < 1e-6 &&
      (prev.obstacleTop === elev.obstacleTop ||
        Math.abs(prev.obstacleTop - elev.obstacleTop) < 1e-6)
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

function findClosestPointOnBasePerimeter2D(
  targetPt: Point2D,
  footprint: { center: Point2D; rot: number; base: BaseShape },
  samples = 96
): { point: Point2D; gap2D: number } {
  const insideDist = measurePointToBaseFootprintDistance2D(targetPt, footprint);
  if (insideDist <= 1e-7) {
    return { point: { x: targetPt.x, y: targetPt.y }, gap2D: 0 };
  }
  if (footprint.base.kind === "round") {
    const r = mmToInches(footprint.base.mm) * 0.5;
    const dx = targetPt.x - footprint.center.x;
    const dy = targetPt.y - footprint.center.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) {
      return {
        point: { x: footprint.center.x + r, y: footprint.center.y },
        gap2D: 0,
      };
    }
    return {
      point: {
        x: footprint.center.x + (dx / len) * r,
        y: footprint.center.y + (dy / len) * r,
      },
      gap2D: Math.max(0, len - r),
    };
  }

  const perim = sampleBasePerimeter(
    footprint.center,
    footprint.rot,
    footprint.base,
    samples
  );
  let bestPt = perim[0] ?? footprint.center;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const pt of perim) {
    const d = distance2D(targetPt, pt);
    if (d < bestDist) {
      bestDist = d;
      bestPt = pt;
    }
  }
  return { point: bestPt, gap2D: insideDist };
}

function evaluateSegmentSpanLoS25D(
  p1: Point2D,
  eyeZ: number,
  p2: Point2D,
  z2: number,
  h2: number,
  terrain: readonly TerrainPiece[],
  infSet: ReadonlySet<string>
): LoSStatus {
  const segLen = distance2D(p1, p2);
  if (segLen <= 1e-5) {
    const elev = evaluateTerrainPointElevation(p1, terrain, infSet);
    if (!Number.isFinite(elev.obstacleTop)) return "BLOCKED";
    const thresh = elev.obstacleTop - LOS_EPSILON;
    if (eyeZ < thresh || z2 + h2 < thresh) return "BLOCKED";
    return z2 >= thresh ? "CLEAR" : "PARTIAL";
  }

  const rawTs: number[] = [0, 1];
  for (const piece of terrain) {
    const pts = piece.points;
    if (pts.length < 3) continue;
    for (let i = 0; i < pts.length; i++) {
      collectSegmentEdgeParamTs(
        p1,
        p2,
        pts[i],
        pts[(i + 1) % pts.length],
        rawTs
      );
    }
  }
  rawTs.sort((a, b) => a - b);
  const uniqueTs: number[] = [];
  for (const t of rawTs) {
    if (uniqueTs.length === 0 || t - uniqueTs[uniqueTs.length - 1] > 1e-6) {
      uniqueTs.push(t);
    }
  }
  if (uniqueTs[uniqueTs.length - 1] < 1 - 1e-6) uniqueTs.push(1);
  else uniqueTs[uniqueTs.length - 1] = 1;

  let eyeSubmergedAtOrigin = false;
  let maxRequiredSlope = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < uniqueTs.length - 1; i++) {
    const t0 = uniqueTs[i];
    const t1 = uniqueTs[i + 1];
    const dStart = t0 * segLen;
    const dEnd = t1 * segLen;
    if (dEnd - dStart <= 1e-5) continue;
    const tMid = (t0 + t1) * 0.5;
    const midPt = {
      x: p1.x + (p2.x - p1.x) * tMid,
      y: p1.y + (p2.y - p1.y) * tMid,
    };
    const elev = evaluateTerrainPointElevation(midPt, terrain, infSet);
    if (!Number.isFinite(elev.obstacleTop)) {
      return "BLOCKED";
    }
    const thresh = elev.obstacleTop - LOS_EPSILON;
    if (dStart <= 1e-6 && eyeZ < thresh) {
      eyeSubmergedAtOrigin = true;
      break;
    }
    if (dStart > 1e-6) {
      maxRequiredSlope = Math.max(maxRequiredSlope, (thresh - eyeZ) / dStart);
    }
    if (dEnd > 1e-6) {
      maxRequiredSlope = Math.max(maxRequiredSlope, (thresh - eyeZ) / dEnd);
    }
  }

  if (eyeSubmergedAtOrigin) return "BLOCKED";
  const minVisZ =
    maxRequiredSlope === Number.NEGATIVE_INFINITY
      ? Number.NEGATIVE_INFINITY
      : eyeZ + maxRequiredSlope * segLen;
  if (minVisZ <= z2 + 1e-6) return "CLEAR";
  if (minVisZ <= z2 + h2 + 1e-6) return "PARTIAL";
  return "BLOCKED";
}

/**
 * 2.5D LoS & 3D base-edge distance from a Unit to a `1mm` (`~0.04"`) battlefield/terrain point `(x, y, z)`.
 * Used for non-Grenade `BLAST` ground-point targeting.
 */
export function computeUnitToPointLoS25D(input: {
  observerProfile: UnitProfile;
  observerState: UnitState;
  targetPoint: { x: number; y: number; z: number };
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  infiniteHeightTags?: readonly string[];
}): { p1: Point2D; p2: Point2D; horizGap: number; gap3D: number; status: LoSStatus } {
  const {
    observerProfile,
    observerState,
    targetPoint,
    terrain,
    statusFlags,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
  } = input;
  const closest = findClosestPointOnBasePerimeter2D(
    { x: targetPoint.x, y: targetPoint.y },
    {
      center: { x: observerState.x, y: observerState.y },
      rot: observerState.rot,
      base: observerProfile.base,
    }
  );
  const h1 = getEffectiveSilhouetteHeight(
    observerProfile,
    observerState,
    statusFlags as StatusFlagDef[]
  );
  const eyeZ = observerState.z + h1;
  const p2 = { x: targetPoint.x, y: targetPoint.y };
  const gap3D = measureBaseEdgeGap3D(closest.gap2D, observerState.z, targetPoint.z);
  const status = evaluateSegmentSpanLoS25D(
    closest.point,
    eyeZ,
    p2,
    targetPoint.z,
    0.04, // 1mm target spot (~0.0394")
    terrain,
    new Set(infiniteHeightTags)
  );
  return {
    p1: closest.point,
    p2,
    horizGap: closest.gap2D,
    gap3D,
    status,
  };
}

/**
 * 2.5D LoS & 3D base-edge distance from a Blast Center point `(x, y, z)` to a Unit `[unit.z, unit.z + effHeight]`.
 */
export function computePointToUnitLoS25D(input: {
  originPoint: { x: number; y: number; z: number };
  targetProfile: UnitProfile;
  targetState: UnitState;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  infiniteHeightTags?: readonly string[];
}): { p1: Point2D; p2: Point2D; horizGap: number; gap3D: number; status: LoSStatus } {
  const {
    originPoint,
    targetProfile,
    targetState,
    terrain,
    statusFlags,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
  } = input;
  const closest = findClosestPointOnBasePerimeter2D(
    { x: originPoint.x, y: originPoint.y },
    {
      center: { x: targetState.x, y: targetState.y },
      rot: targetState.rot,
      base: targetProfile.base,
    }
  );
  const h2 = getEffectiveSilhouetteHeight(
    targetProfile,
    targetState,
    statusFlags as StatusFlagDef[]
  );
  const p1 = { x: originPoint.x, y: originPoint.y };
  const gap3D = measureBaseEdgeGap3D(closest.gap2D, originPoint.z, targetState.z);
  const status = evaluateSegmentSpanLoS25D(
    p1,
    originPoint.z + 0.04,
    closest.point,
    targetState.z,
    h2,
    terrain,
    new Set(infiniteHeightTags)
  );
  return {
    p1,
    p2: closest.point,
    horizGap: closest.gap2D,
    gap3D,
    status,
  };
}

/**
 * 2.5D LoS between two `1mm` points `(x, y, z)` — used for `SCATTER` legality check
 * (Line of Sight between scattered impact point and original target point/model).
 */
export function computePointToPointLoS25D(input: {
  pointA: { x: number; y: number; z: number };
  pointB: { x: number; y: number; z: number };
  terrain: readonly TerrainPiece[];
  infiniteHeightTags?: readonly string[];
}): LoSStatus {
  const infSet = new Set(input.infiniteHeightTags ?? DEFAULT_INFINITE_HEIGHT_TAGS);
  return evaluateSegmentSpanLoS25D(
    { x: input.pointA.x, y: input.pointA.y },
    input.pointA.z + 0.04,
    { x: input.pointB.x, y: input.pointB.y },
    input.pointB.z,
    0.04,
    input.terrain,
    infSet
  );
}

export interface EvaluateTargetCover25DInput {
  observerProfile: UnitProfile;
  observerState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  los?: LoSResult25D;
  /** True for Ranged Cover (`Dug In` applies); false for Melee `Defended Obstacle`. */
  allowDugIn?: boolean;
  /** Maximum base-edge to terrain-edge distance in inches to claim Cover (default 0.5"). */
  contactToleranceInches?: number;
  /** Backwards-compatible alias for `contactToleranceInches`. */
  contactEpsilonInches?: number;
  minHeightInches?: number;
  infiniteHeightTags?: readonly string[];
}

export interface TargetCoverEvaluation25D {
  hasCover: boolean;
  reason: "dug_in" | "terrain" | null;
  terrainId: string | null;
  terrainLabel: string | null;
}

export interface CoverHugContact {
  terrainId: string;
  terrainLabel: string;
  gap2D: number;
  baseEdgePoint: Point2D;
  terrainEdgePoint: Point2D;
  edgeTangent: Point2D;
  angleFromCenterRad: number;
}

function findClosestPointOnPolygonBoundary(
  pt: Point2D,
  polygon: readonly Point2D[]
): { point: Point2D; tangent: Point2D; dist: number } {
  let bestPt: Point2D = polygon[0] ?? pt;
  let bestTan: Point2D = { x: 1, y: 0 };
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-12) {
      t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
    }
    const qx = a.x + dx * t;
    const qy = a.y + dy * t;
    const dSq = (pt.x - qx) * (pt.x - qx) + (pt.y - qy) * (pt.y - qy);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestPt = { x: qx, y: qy };
      const len = Math.sqrt(lenSq);
      bestTan = len > 1e-9 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
    }
  }

  return {
    point: bestPt,
    tangent: bestTan,
    dist: Math.sqrt(bestDistSq),
  };
}

/**
 * Finds all adjacent qualifying Cover terrain pieces within `contactToleranceInches` (default `0.5"`)
 * of a unit's base (`>= minHeightInches` high and `>=` unit base width across the contact normal),
 * returning exact contact points on the base rim and terrain edge for live Cover-Hug visual feedback.
 */
export function computeUnitCoverHugContacts(input: {
  unitProfile: UnitProfile;
  unitPos: { x: number; y: number; z: number; rot: number };
  terrain: readonly TerrainPiece[];
  contactToleranceInches?: number;
  minHeightInches?: number;
  infiniteHeightTags?: readonly string[];
}): CoverHugContact[] {
  const {
    unitProfile,
    unitPos,
    terrain,
    contactToleranceInches = 0.5,
    minHeightInches = 0.5,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
  } = input;

  const infSet = new Set(infiniteHeightTags);
  const center = { x: unitPos.x, y: unitPos.y };
  const footprint = {
    center,
    rot: unitPos.rot,
    base: unitProfile.base,
  };
  const perimeterSamples = sampleBasePerimeter(
    center,
    unitPos.rot,
    unitProfile.base,
    48
  );

  const contacts: CoverHugContact[] = [];

  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infSet.has(t))) continue;

    const isSunken = piece.floorZ < -1e-5;
    const pieceTopZ = isSunken
      ? Math.max(0, piece.blockingZ)
      : Math.max(piece.floorZ, piece.blockingZ);

    if (unitPos.z > pieceTopZ + 0.15) continue;

    const standingOnElevatedTop =
      !isSunken &&
      piece.floorZ >= minHeightInches - 1e-4 &&
      Math.abs(unitPos.z - piece.floorZ) <= 0.15;
    const effectiveWallHeight = isSunken
      ? pieceTopZ - unitPos.z
      : standingOnElevatedTop
      ? pieceTopZ
      : piece.blockingZ - unitPos.z;
    if (effectiveWallHeight < minHeightInches - 1e-4) continue;

    const gap2D = measureBaseToPolygonGap2D(footprint, piece.points);
    if (gap2D > contactToleranceInches + 1e-4) continue;

    // Locate closest boundary contact between base perimeter and polygon edges
    let bestBasePt = center;
    let bestTerrPt = piece.points[0];
    let bestTan: Point2D = { x: 1, y: 0 };
    let bestPairDist = Number.POSITIVE_INFINITY;

    const centerInside = pointInPolygon(center, piece.points);
    if (centerInside) {
      const fromCenter = findClosestPointOnPolygonBoundary(center, piece.points);
      const dirToEdge =
        fromCenter.dist > 1e-6
          ? {
              x: (fromCenter.point.x - center.x) / fromCenter.dist,
              y: (fromCenter.point.y - center.y) / fromCenter.dist,
            }
          : { x: 0, y: 1 };
      const supR = baseSupportRadiusInWorldDir(
        unitPos.rot,
        unitProfile.base,
        dirToEdge
      );
      // Only show edge cover-hug pip when hugging within `contactToleranceInches` of the roof/trench rim
      if (fromCenter.dist - supR > contactToleranceInches + 1e-4) {
        continue;
      }
      bestTerrPt = fromCenter.point;
      bestTan = fromCenter.tangent;
      bestBasePt = {
        x: center.x + dirToEdge.x * Math.min(supR, fromCenter.dist),
        y: center.y + dirToEdge.y * Math.min(supR, fromCenter.dist),
      };
      bestPairDist = Math.max(0, fromCenter.dist - supR);
    } else {
      for (const samplePt of perimeterSamples) {
        const cand = findClosestPointOnPolygonBoundary(samplePt, piece.points);
        if (cand.dist < bestPairDist) {
          bestPairDist = cand.dist;
          bestBasePt = samplePt;
          bestTerrPt = cand.point;
          bestTan = cand.tangent;
        }
      }
    }

    // Width check across perpendicular direction to contact ray (`center -> bestTerrPt`)
    const cdx = bestTerrPt.x - center.x;
    const cdy = bestTerrPt.y - center.y;
    const cLen = Math.hypot(cdx, cdy);
    const perpDir: Point2D =
      cLen > 1e-6 ? { x: -cdy / cLen, y: cdx / cLen } : bestTan;
    const reqWidth =
      2 * baseSupportRadiusInWorldDir(unitPos.rot, unitProfile.base, perpDir);

    let minPerp = Number.POSITIVE_INFINITY;
    let maxPerp = Number.NEGATIVE_INFINITY;
    for (const v of piece.points) {
      const proj = v.x * perpDir.x + v.y * perpDir.y;
      if (proj < minPerp) minPerp = proj;
      if (proj > maxPerp) maxPerp = proj;
    }
    if (maxPerp - minPerp < reqWidth - 1e-3) continue;

    contacts.push({
      terrainId: piece.id,
      terrainLabel: piece.label,
      gap2D: centerInside ? bestPairDist : gap2D,
      baseEdgePoint: bestBasePt,
      terrainEdgePoint: bestTerrPt,
      edgeTangent: bestTan,
      angleFromCenterRad: Math.atan2(bestTerrPt.y - center.y, bestTerrPt.x - center.x),
    });
  }

  return contacts;
}

/**
 * Trench Crusade v1.1 Rulebook p. 19 Strict `Cover` & `Defended Obstacle` Evaluator (`AND`-Logic):
 *
 * CRITICAL RAW RULE: `PARTIAL` LoS alone NEVER grants Cover!
 * A target gets Cover iff:
 *   1. `allowDugIn !== false` and target has `"dug_in"` flag (unmoved `Shovel` on Open terrain), OR
 *   2. ALL THREE hold for *the exact same terrain piece `T`*:
 *      (a) Target is on or within `<= contactToleranceInches` (`0.5"`) of `T` (at compatible elevation),
 *      (b) `T` is at least `minHeightInches` (`0.5"`) high and at least as wide as target's base, AND
 *      (c) *That same piece `T`* lies between attacker and target and partially obscures target's `[z2, z2 + h2]`.
 */
export function evaluateTargetCover25D(
  input: EvaluateTargetCover25DInput
): TargetCoverEvaluation25D {
  const {
    observerProfile,
    observerState,
    targetProfile,
    targetState,
    terrain,
    statusFlags,
    allowDugIn = true,
    minHeightInches = 0.5,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
  } = input;
  const contactTolerance =
    input.contactToleranceInches ?? input.contactEpsilonInches ?? 0.5;

  if (allowDugIn && targetState.flags.includes("dug_in")) {
    return {
      hasCover: true,
      reason: "dug_in",
      terrainId: null,
      terrainLabel: "Dug In (Shovel)",
    };
  }

  const los =
    input.los ??
    computeLoS25D({
      observerProfile,
      observerState,
      targetProfile,
      targetState,
      terrain: terrain as TerrainPiece[],
      statusFlags: statusFlags as StatusFlagDef[],
      infiniteHeightTags,
    });

  if (los.status === "BLOCKED") {
    return {
      hasCover: false,
      reason: null,
      terrainId: null,
      terrainLabel: null,
    };
  }

  const infSet = new Set(infiniteHeightTags);
  const p1 = los.p1;
  const p2 = los.p2;
  const segLen = distance2D(p1, p2);
  const eyeZ = los.eyeZ;
  const z1 = los.z1;
  const z2 = los.z2;

  // Direction perpendicular to sight ray (falls back to center-to-center when bases touch)
  const rawDx =
    segLen > 1e-5 ? p2.x - p1.x : targetState.x - observerState.x;
  const rawDy =
    segLen > 1e-5 ? p2.y - p1.y : targetState.y - observerState.y;
  const rawLen = Math.hypot(rawDx, rawDy);
  const perpDir: Point2D =
    rawLen > 1e-6
      ? { x: -rawDy / rawLen, y: rawDx / rawLen }
      : { x: 1, y: 0 };

  const targetBaseWidth =
    2 *
    baseSupportRadiusInWorldDir(targetState.rot, targetProfile.base, perpDir);

  const targetFootprint = {
    center: { x: targetState.x, y: targetState.y },
    rot: targetState.rot,
    base: targetProfile.base,
  };

  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infSet.has(t))) continue;

    const isSunken = piece.floorZ < -1e-5;
    const pieceTopZ = isSunken
      ? Math.max(0, piece.blockingZ)
      : Math.max(piece.floorZ, piece.blockingZ);

    // Vertical plausibility for contact: target cannot be perched well above `pieceTopZ`
    if (z2 > pieceTopZ + 0.15) continue;

    // (a) Target is on or within `<= contactTolerance` (0.5") of `piece`
    if (
      measureBaseToPolygonGap2D(targetFootprint, piece.points) >
      contactTolerance + 1e-4
    ) {
      continue;
    }

    // (b.1) `piece` is >= minHeightInches (0.5") high relative to target's standing level (or lower ground when perched on `piece`)
    const standingOnElevatedTop =
      !isSunken &&
      piece.floorZ >= minHeightInches - 1e-4 &&
      Math.abs(z2 - piece.floorZ) <= 0.15;
    const effectiveWallHeight = isSunken
      ? pieceTopZ - z2
      : standingOnElevatedTop
      ? pieceTopZ - Math.min(0, z1)
      : piece.blockingZ - z2;
    if (effectiveWallHeight < minHeightInches - 1e-4) {
      continue;
    }

    // (b.2) `piece` is at least as wide as target's base across the attack line
    let minPerp = Number.POSITIVE_INFINITY;
    let maxPerp = Number.NEGATIVE_INFINITY;
    for (const v of piece.points) {
      const proj = v.x * perpDir.x + v.y * perpDir.y;
      if (proj < minPerp) minPerp = proj;
      if (proj > maxPerp) maxPerp = proj;
    }
    if (maxPerp - minPerp < targetBaseWidth - 1e-3) {
      continue;
    }

    // (c) That SAME `piece` lies between attacker and target and partially obscures target's `[z2, z2 + h2]`
    let piecePartiallyObscures = false;

    if (segLen <= 1e-5) {
      // Base-to-base contact across a thin wall/parapet lip
      const obsInside = pointInPolygon(
        { x: observerState.x, y: observerState.y },
        piece.points
      );
      const tgtInside = pointInPolygon(
        { x: targetState.x, y: targetState.y },
        piece.points
      );
      const contactInside = pointInPolygon(p1, piece.points);
      const effectiveObstTop = isSunken ? pieceTopZ : piece.blockingZ;
      if (
        (contactInside || obsInside !== tgtInside) &&
        Math.min(eyeZ, z2) < effectiveObstTop - LOS_EPSILON
      ) {
        piecePartiallyObscures = true;
      }
    } else {
      const pieceTs: number[] = [0, 1];
      for (let i = 0; i < piece.points.length; i++) {
        collectSegmentEdgeParamTs(
          p1,
          p2,
          piece.points[i],
          piece.points[(i + 1) % piece.points.length],
          pieceTs
        );
      }
      pieceTs.sort((a, b) => a - b);
      const uTs: number[] = [];
      for (const t of pieceTs) {
        if (uTs.length === 0 || t - uTs[uTs.length - 1] > 1e-6) {
          uTs.push(t);
        }
      }

      const rayToTargetBaseAt = (d: number): number =>
        eyeZ + (z2 - eyeZ) * (d / segLen);

      if (isSunken && z2 <= piece.floorZ + 0.15) {
        // Target is inside sunken trench: check if ray crosses trench rim from higher ground outside
        for (const tCross of uTs) {
          if (tCross <= 1e-5 || tCross >= 1 - 1e-5) continue;
          const dRim = tCross * segLen;
          const beforePt = {
            x: p1.x + (p2.x - p1.x) * Math.max(0, tCross - 1e-3),
            y: p1.y + (p2.y - p1.y) * Math.max(0, tCross - 1e-3),
          };
          const afterPt = {
            x: p1.x + (p2.x - p1.x) * Math.min(1, tCross + 1e-3),
            y: p1.y + (p2.y - p1.y) * Math.min(1, tCross + 1e-3),
          };
          if (
            !pointInPolygon(beforePt, piece.points) &&
            pointInPolygon(afterPt, piece.points) &&
            rayToTargetBaseAt(dRim) < pieceTopZ - LOS_EPSILON
          ) {
            piecePartiallyObscures = true;
            break;
          }
        }
      } else {
        const obstTop = standingOnElevatedTop ? pieceTopZ : piece.blockingZ;
        for (let i = 0; i < uTs.length - 1; i++) {
          const t0 = uTs[i];
          const t1 = uTs[i + 1];
          if (t1 - t0 <= 1e-6) continue;
          const tMid = (t0 + t1) * 0.5;
          const midPt = {
            x: p1.x + (p2.x - p1.x) * tMid,
            y: p1.y + (p2.y - p1.y) * tMid,
          };
          if (!pointInPolygon(midPt, piece.points)) continue;
          const dStart = t0 * segLen;
          const dEnd = t1 * segLen;
          if (
            (dStart > 1e-6 &&
              rayToTargetBaseAt(dStart) < obstTop - LOS_EPSILON) ||
            (dEnd > 1e-6 && rayToTargetBaseAt(dEnd) < obstTop - LOS_EPSILON)
          ) {
            piecePartiallyObscures = true;
            break;
          }
        }
      }
    }

    if (piecePartiallyObscures) {
      return {
        hasCover: true,
        reason: "terrain",
        terrainId: piece.id,
        terrainLabel: piece.label,
      };
    }
  }

  return {
    hasCover: false,
    reason: null,
    terrainId: null,
    terrainLabel: null,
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
