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
}

/**
 * Resolves overlap at a candidate landing spot (or after Q/E oval rotation or spawn)
 * across all active blockers whose vertical `[z, z + effHeight]` span overlaps `[zEnd, zEnd + effHeight]`
 * (plus any optional 3D `enemyEngagementBuffer` around non-exempt opposing units),
 * snapping flush into exact `0.00"` contact (or `> bufferInches` separation) via multi-body relaxation.
 */
export function resolveNonOverlappingPosition(
  input: ResolveNonOverlappingInput
): Point2D {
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

  if (blockerConstraints.length === 0) {
    return clampBoard(candidate);
  }

  const relaxFrom = (
    seed: Point2D,
    maxIters: number
  ): { pos: Point2D; clear: boolean } => {
    let pos = clampBoard(seed);
    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false;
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

    const stillViolating = blockerConstraints.some(
      ({ blocker, extraHorizBuffer }) =>
        computeBaseOverlapMTV(
          { center: pos, rot, base },
          blocker,
          undefined,
          extraHorizBuffer
        ) !== null
    );
    return { pos, clear: !stillViolating };
  };

  const primary = relaxFrom(candidate, 28);
  if (primary.clear) {
    return primary.pos;
  }

  // Spiral escape fallback if dropped dead-center inside a sealed multi-body pocket
  const prefAngle = approachFrom
    ? Math.atan2(approachFrom.y - candidate.y, approachFrom.x - candidate.x)
    : -Math.PI / 2;

  for (let ring = 1; ring <= 16; ring++) {
    const radius = ring * 0.45;
    const samples = 16;
    for (let s = 0; s < samples; s++) {
      const offset = (s % 2 === 0 ? 1 : -1) * Math.ceil(s / 2) * ((Math.PI * 2) / samples);
      const angle = prefAngle + offset;
      const seed = clampBoard({
        x: candidate.x + Math.cos(angle) * radius,
        y: candidate.y + Math.sin(angle) * radius,
      });
      const attempt = relaxFrom(seed, 12);
      if (attempt.clear) {
        return attempt.pos;
      }
    }
  }

  return primary.pos;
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
  autoSnapZ: boolean;
  clampToMove: boolean;
  terrain: TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  enemyEngagementBuffer?: EnemyEngagementBufferSpec;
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
}

function slicePolylineByTerrain(
  rawPoints: Point2D[],
  terrain: TerrainPiece[]
): PolylineTerrainInterval[] {
  if (rawPoints.length === 0) return [];
  if (rawPoints.length === 1) {
    const p = rawPoints[0];
    const piece = getTopmostTerrainAtPoint(p, terrain);
    return [
      {
        sStart: 0,
        sEnd: 0,
        pStart: p,
        pEnd: p,
        segDir: { x: 0, y: 1 },
        terrainPiece: piece,
        floorZ: piece ? piece.floorZ : 0,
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
      const piece = getTopmostTerrainAtPoint(midPt, terrain);
      const floorZ = piece ? piece.floorZ : 0;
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
        (prev.terrainPiece?.id ?? null) === (piece?.id ?? null) &&
        Math.abs(prev.floorZ - floorZ) < 1e-6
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
          terrainPiece: piece,
          floorZ,
        });
      }
    }

    cumS += segLen;
  }

  if (intervals.length === 0) {
    const p = rawPoints[0];
    const piece = getTopmostTerrainAtPoint(p, terrain);
    intervals.push({
      sStart: 0,
      sEnd: 0,
      pStart: p,
      pEnd: p,
      segDir: { x: 0, y: 1 },
      terrainPiece: piece,
      floorZ: piece ? piece.floorZ : 0,
    });
  }

  return intervals;
}

function closestPointOnPolygonBoundary(
  pt: Point2D,
  polygon: Point2D[]
): { point: Point2D; outwardNormal: Point2D } {
  let bestPt = pt;
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestNormal = { x: 0, y: -1 };
  const centroid = polygonCentroid(polygon);

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    if (lenSq <= 1e-9) continue;
    let t = ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const proj = { x: a.x + t * vx, y: a.y + t * vy };
    const dx = pt.x - proj.x;
    const dy = pt.y - proj.y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestPt = proj;
      const len = Math.sqrt(lenSq);
      let nx = -vy / len;
      let ny = vx / len;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      if ((midX - centroid.x) * nx + (midY - centroid.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      if (!pointInPolygon({ x: proj.x + nx * 0.05, y: proj.y + ny * 0.05 }, polygon)) {
        bestNormal = { x: nx, y: ny };
      } else {
        bestNormal = { x: -nx, y: -ny };
      }
    }
  }

  return { point: bestPt, outwardNormal: bestNormal };
}

function computeWallBasePoint(
  rawPoints: Point2D[],
  sCross: number,
  pCross: Point2D,
  incomingDir: Point2D,
  upperPiece: TerrainPiece | null,
  lowerZ: number,
  rot: number,
  base: BaseShape,
  effHeight: number,
  terrain: TerrainPiece[],
  blockers?: readonly UnitFootprint3D[],
  board?: BoardConfig
): { point: Point2D; backoffArcS: number } {
  const dirRadius = baseSupportRadiusInWorldDir(rot, base, incomingDir);
  const backoff = dirRadius + 0.04;
  const backoffArcS = Math.max(0, sCross - backoff);
  let cand = pointAtDistanceAlongPolyline(rawPoints, backoffArcS).point;

  // Ensure center is strictly outside the sheer wall polygon on lowerZ
  if (upperPiece && pointInPolygon(cand, upperPiece.points)) {
    const edgeInfo = closestPointOnPolygonBoundary(pCross, upperPiece.points);
    const nRadius = baseSupportRadiusInWorldDir(
      rot,
      base,
      edgeInfo.outwardNormal
    );
    cand = {
      x: edgeInfo.point.x + edgeInfo.outwardNormal.x * (nRadius + 0.05),
      y: edgeInfo.point.y + edgeInfo.outwardNormal.y * (nRadius + 0.05),
    };
  } else if (Math.abs(getTerrainFloorAtPoint(cand, terrain) - lowerZ) > 1e-4) {
    // Step slightly further back along incoming direction if needed
    const extraPt = {
      x: pCross.x - incomingDir.x * (dirRadius + 0.08),
      y: pCross.y - incomingDir.y * (dirRadius + 0.08),
    };
    if (Math.abs(getTerrainFloorAtPoint(extraPt, terrain) - lowerZ) <= 1e-4) {
      cand = extraPt;
    }
  }

  if (blockers && blockers.length > 0) {
    cand = resolveNonOverlappingPosition({
      candidate: cand,
      rot,
      base,
      zEnd: lowerZ,
      effHeight,
      blockers,
      board,
      approachFrom: rawPoints[0],
    });
  }

  return {
    point: { x: roundCoord(cand.x), y: roundCoord(cand.y) },
    backoffArcS,
  };
}

/**
 * Pure ruleset-driven 3D Flying vs. Ground Sheer-Wall Climb / Drop evaluator.
 * Reads all vertical thresholds and terrain tags strictly from `input.movementRules`.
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
    autoSnapZ,
    clampToMove,
    terrain,
    movementRules,
    blockers,
    board,
    enemyEngagementBuffer,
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
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: false,
    };
  }

  const startPos = rawPoints[0];
  const desiredPos = rawPoints[rawPoints.length - 1];
  const horizLength = totalPolylineLength(rawPoints);
  const cap = Math.max(0, maxMove);

  const resolveLanding = (
    pt: Point2D,
    zVal: number
  ): { pos: Point2D; pushedByBuffer: boolean } => {
    if (!blockers || blockers.length === 0) {
      return {
        pos: { x: roundCoord(pt.x), y: roundCoord(pt.y) },
        pushedByBuffer: false,
      };
    }
    const resolvedWithBuffer = resolveNonOverlappingPosition({
      candidate: pt,
      rot,
      base,
      zEnd: zVal,
      effHeight,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
    });
    let pushedByBuffer = false;
    if (enemyEngagementBuffer) {
      const resolvedNoBuffer = resolveNonOverlappingPosition({
        candidate: pt,
        rot,
        base,
        zEnd: zVal,
        effHeight,
        blockers,
        board,
        approachFrom: startPos,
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

  // 1. Auto-Z OFF: pure horizontal 2D movement at fixed startZ (zero climb/fall)
  if (!autoSnapZ) {
    const polyClamp = pointAtDistanceAlongPolyline(rawPoints, cap);
    const activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped ? polyClamp.point : desiredPos;
    const { pos: landingPos, pushedByBuffer } = resolveLanding(rawTarget, startZ);
    return {
      landingPos,
      landingZ: startZ,
      desiredEndZ: startZ,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped ? polyClamp.clampedLength : horizLength,
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath: activelyClamped
        ? polyClamp.clampedPath
        : rawPoints.map((p) => ({ x: p.x, y: p.y })),
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: pushedByBuffer,
    };
  }

  const intervals = slicePolylineByTerrain(rawPoints, terrain);
  const desiredEndZ = getTerrainFloorAtPoint(desiredPos, terrain);

  // 1.5. TELEPORT / FORCED IGNORE CLIMB & DIFFICULT (`ignoreClimbAndFall === true`)
  if (ignoreClimbAndFall) {
    const polyClamp = pointAtDistanceAlongPolyline(rawPoints, cap);
    const activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped ? polyClamp.point : desiredPos;
    const rawZ = getTerrainFloorAtPoint(rawTarget, terrain);
    const { pos: landingPos, pushedByBuffer } = resolveLanding(rawTarget, rawZ);
    const landingZ = getTerrainFloorAtPoint(landingPos, terrain);
    return {
      landingPos,
      landingZ,
      desiredEndZ,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped ? polyClamp.clampedLength : horizLength,
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath: activelyClamped
        ? polyClamp.clampedPath
        : rawPoints.map((p) => ({ x: p.x, y: p.y })),
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: pushedByBuffer,
    };
  }

  // 2. FLYING (`fly === true`): true 3D diagonal hypotenuse distance, zero climb/fall/difficult penalty
  if (fly) {
    const effectiveMoveDist = Math.hypot(horizLength, desiredEndZ - startZ);
    const activelyClamped = clampToMove && effectiveMoveDist > cap + 1e-6;

    if (!activelyClamped) {
      const { pos: landingPos, pushedByBuffer } = resolveLanding(
        desiredPos,
        desiredEndZ
      );
      const landingZ = getTerrainFloorAtPoint(landingPos, terrain);
      return {
        landingPos,
        landingZ,
        desiredEndZ,
        horizLength,
        effectiveMoveDist,
        clampedEffectiveDist: Math.hypot(
          distance2D(startPos, landingPos),
          landingZ - startZ
        ),
        totalClimbCost: 0,
        isClamped: false,
        clampedAtWallBase: false,
        shortClimbHeight: null,
        overshoot: 0,
        clampedPath: rawPoints.map((p) => ({ x: p.x, y: p.y })),
        overshootPath: [],
        climbEvents: [],
        fallEvents: [],
        previewClimbEvents: [],
        previewFallEvents: [],
        traversedHazardTags: [],
        traversedDifficultPenalty: false,
        clampedByEngagementBuffer: pushedByBuffer,
      };
    }

    // Find furthest horizontal arc length sClamp along intervals where hypot(s, floorZ(s) - startZ) <= cap
    let bestS = 0;
    let bestZ = getTerrainFloorAtPoint(startPos, terrain);
    for (const iv of intervals) {
      const dz = Math.abs(iv.floorZ - startZ);
      if (dz <= cap + 1e-6) {
        const maxHorizOnFloor = Math.sqrt(Math.max(0, cap * cap - dz * dz));
        if (maxHorizOnFloor >= iv.sStart - 1e-6) {
          const candS = Math.min(iv.sEnd, maxHorizOnFloor);
          if (candS >= bestS) {
            bestS = candS;
            bestZ = iv.floorZ;
          }
        }
      }
    }

    const split = pointAtDistanceAlongPolyline(rawPoints, bestS);
    const { pos: landingPos, pushedByBuffer } = resolveLanding(
      split.point,
      bestZ
    );
    const landingZ = getTerrainFloorAtPoint(landingPos, terrain);
    const clampedEff = Math.min(cap, Math.hypot(bestS, landingZ - startZ));

    return {
      landingPos,
      landingZ,
      desiredEndZ,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: clampedEff,
      totalClimbCost: 0,
      isClamped: true,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: Math.max(0, effectiveMoveDist - clampedEff),
      clampedPath: split.clampedPath,
      overshootPath: split.overshootPath,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: pushedByBuffer,
    };
  }

  // 3. GROUND (`fly === false`, Auto-Z ON): sheer climbs, free steps/slopes/trench exits, 2x difficult terrain, and 3"+ drops
  let cumEffective = 0;
  let totalClimbCost = 0;
  let prevZ = startZ;
  let prevTerrain = getTopmostTerrainAtPoint(startPos, terrain);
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
  let rawClampPoint: Point2D = desiredPos;
  let rawClampZ = desiredEndZ;
  let clampedEffectiveDist = 0;

  const collectHazards = (piece: TerrainPiece | null) => {
    if (!piece) return;
    for (const tag of ["mined", "dangerous", "difficult"]) {
      if (piece.tags.includes(tag)) {
        hazardSet.add(tag);
      }
    }
  };

  collectHazards(prevTerrain);

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const nextZ = iv.floorZ;
    const nextTerrain = iv.terrainPiece;

    if (Math.abs(nextZ - prevZ) > 1e-5 && (i > 0 || iv.sEnd > 1e-6)) {
      const deltaZ = nextZ - prevZ;

      if (deltaZ > 0) {
        const isSmallStep =
          deltaZ <= movementRules.freeStepUpMaxInches + 1e-6;
        const isSlope = Boolean(
          nextTerrain &&
            nextTerrain.tags.some((t) => movementRules.slopeTags.includes(t))
        );
        const isFreeTrenchExit = Boolean(
          prevTerrain &&
            prevTerrain.tags.includes(movementRules.trenchTag) &&
            deltaZ < movementRules.trenchFreeExitMaxInches - 1e-6
        );

        if (!isSmallStep && !isSlope && !isFreeTrenchExit) {
          // Sheer Climb!
          const wallBase = computeWallBasePoint(
            rawPoints,
            iv.sStart,
            iv.pStart,
            iv.segDir,
            nextTerrain,
            prevZ,
            rot,
            base,
            effHeight,
            terrain,
            blockers,
            board
          );
          const climbEv: ClimbEvent = {
            climbHeight: roundCoord(deltaZ),
            wallBasePoint: wallBase.point,
            lowerZ: prevZ,
            upperZ: nextZ,
            terrainId: nextTerrain?.id ?? null,
            terrainLabel: nextTerrain?.label ?? "Sheer Wall",
          };
          previewClimbEvents.push(climbEv);
          totalClimbCost += deltaZ;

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
        // Downward transition: 0" vertical cost, check >= fallMinDropInches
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

    const ds = Math.max(0, iv.sEnd - iv.sStart);
    const isDifficultInterval = Boolean(
      !ignoreDifficultTerrain &&
        ds > 1e-6 &&
        nextTerrain &&
        nextTerrain.tags.includes(diffTag) &&
        diffMult > 1 + 1e-6
    );
    const segMult = isDifficultInterval ? diffMult : 1.0;
    const segCost = ds * segMult;

    if (isDifficultInterval) {
      traversedDifficultPenalty = true;
    }
    if (!hasClamped) {
      collectHazards(nextTerrain);
    }

    if (clampToMove && !hasClamped && cumEffective + segCost > cap + 1e-6) {
      const remainAllowance = Math.max(0, cap - cumEffective);
      const remainHoriz = remainAllowance / segMult;
      clampArcS = iv.sStart + remainHoriz;
      rawClampPoint = pointAtDistanceAlongPolyline(rawPoints, clampArcS).point;
      rawClampZ = iv.floorZ;
      clampedEffectiveDist = cap;
      hasClamped = true;
    }

    cumEffective += segCost;
  }

  const effectiveMoveDist = cumEffective;

  if (!hasClamped) {
    const { pos: landingPos, pushedByBuffer } = resolveLanding(
      desiredPos,
      prevZ
    );
    const landingZ = getTerrainFloorAtPoint(landingPos, terrain);
    return {
      landingPos,
      landingZ,
      desiredEndZ,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: effectiveMoveDist,
      totalClimbCost,
      isClamped: false,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: 0,
      clampedPath: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      overshootPath: [],
      climbEvents,
      fallEvents,
      previewClimbEvents,
      previewFallEvents,
      traversedHazardTags: [...hazardSet],
      traversedDifficultPenalty,
      clampedByEngagementBuffer: pushedByBuffer,
    };
  }

  const split = pointAtDistanceAlongPolyline(rawPoints, clampArcS);
  const resolvedClamp = clampedAtWallBase
    ? { pos: rawClampPoint, pushedByBuffer: false }
    : resolveLanding(rawClampPoint, rawClampZ);
  const landingPos = resolvedClamp.pos;
  const landingZ = clampedAtWallBase
    ? rawClampZ
    : getTerrainFloorAtPoint(landingPos, terrain);

  // If clamped at wall base, ensure clampedPath ends visually at landingPos
  const clampedPath =
    clampedAtWallBase && split.clampedPath.length > 0
      ? [
          ...split.clampedPath.slice(0, -1),
          { x: landingPos.x, y: landingPos.y },
        ]
      : split.clampedPath;
  const overshootPath =
    clampedAtWallBase && split.overshootPath.length > 0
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
