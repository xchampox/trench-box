import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  distance2D,
  doesImpassableOrBarrierBlockAtZ,
  evaluateMovePath3D,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureMaxBaseFootprintReach2D,
  pointInPolygon,
  roundCoord,
  type EnemyEngagementBufferSpec,
  type UnitFootprint3D,
} from "./geometry";
import type {
  BaseShape,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  TerrainPiece,
  UnitProfile,
} from "./types";

/* ============================================================================
 * Pose-Keyed 2.5D Reachable 1st Movement Ring Contour Sampler (Rules-Agnostic)
 * ----------------------------------------------------------------------------
 * Computes crisp closed world-space contour loops representing a model's exact
 * roll-free safe reachable base-center envelope from `(anchorX, anchorY, anchorZ)`
 * using `evaluateMovePath3D` (`disallowRiskyStunts: true`).
 *
 * Strictly rules-agnostic (`0` faction, item, Sin/Infection, or scenario IDs).
 * Cached strictly on pose & geometry signature — NEVER on `getStateRevision()`
 * so 60fps mouse hover hits the cache in O(1) with 0ms recomputation.
 * ========================================================================== */

export type MovementContourKind = "move" | "charge" | "retreat" | "dash";

export interface DynamicMovementContourRequest {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  anchorPos: Point2D;
  anchorZ: number;
  anchorRot: number;
  remainingMove: number;
  effectiveMoveCharacteristic?: number;
  moveKind: MovementContourKind;
  ignoreDifficultTerrain?: boolean;
  ignoreClimbAndFall?: boolean;
  enforceEnemyEngagementBuffer?: boolean;
  exemptEnemyTargetIds?: readonly string[];
  autoSnapZ?: boolean;
  /** Optional rules-agnostic terrain override (falls back to `state.terrain` when omitted). */
  effectiveTerrain?: readonly TerrainPiece[];
  footprintReachCap?: {
    startCenter: Point2D;
    startRot: number;
    maxReachInches: number;
  };
  cellSizeOverride?: number;
}

export interface DynamicMovementContour {
  key: string;
  unitId: string;
  anchorPos: Point2D;
  anchorZ: number;
  anchorRot: number;
  remainingMove: number;
  /** Maximum base support radius (`Math.max(rx, ry)`) dilated outward onto the outer base-rim envelope (`M8A.4`). */
  baseOuterRadiusInches?: number;
  moveKind: MovementContourKind;
  isFlying: boolean;
  boardWidth: number;
  boardHeight: number;
  /** Closed world-space contour loops (outer reachable perimeter + interior cutout holes). */
  loops: Point2D[][];
  /** True when terrain, elevation, engagement zones, or board edges shrunk reach inside flat `remainingMove`. */
  isShrunkFromFlat: boolean;
  /** World-space point along the top of the contour for clean `Move X.X"` pill placement. */
  topLabelAnchor: Point2D;
}

interface LocalTerrainBox {
  piece: TerrainPiece;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  isImpassable: boolean;
  isBarrier: boolean;
}

function fnv1aFeed(hash: number, text: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function findUnitProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function formatBaseKey(base: BaseShape): string {
  return base.kind === "round"
    ? `r${base.mm}`
    : `o${base.widthMm}x${base.lengthMm}`;
}

/**
 * Deterministic geometry signature over board size, movement rule constants, and terrain polygons.
 * Invalidates ONLY when board/terrain/movement rules actually change (never on UI/revision ticks).
 */
export function computeMovementTerrainSignature(
  state: MatchState,
  ruleset: RulesetConstants,
  terrainOverride?: readonly TerrainPiece[]
): string {
  const terrain = terrainOverride ?? state.terrain;
  const m = ruleset.movement;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const header = `${roundCoord(state.board.width)}x${roundCoord(
    state.board.height
  )}|${m.freeStepUpMaxInches}|${m.trenchFreeExitMaxInches}|${
    m.fallMinDropInches
  }|${m.difficultTerrainMultiplier}|${m.impassableTag}|${m.difficultTag}|${
    m.dangerousTag ?? "dangerous"
  }|${terrain.length}`;
  h1 = fnv1aFeed(h1, header);
  h2 = fnv1aFeed(h2, header);

  for (let i = 0; i < terrain.length; i++) {
    const piece = terrain[i];
    if (piece.points.length < 3) continue;
    const part = `|${piece.id}:${piece.partRole ?? ""}:${roundCoord(
      piece.floorZ
    )}:${roundCoord(piece.blockingZ)}:${
      piece.undersideZ === undefined ? "n" : roundCoord(piece.undersideZ)
    }:${piece.tags.join(",")}:`;
    h1 = fnv1aFeed(h1, part);
    h2 = fnv1aFeed(h2, part);
    for (let j = 0; j < piece.points.length; j++) {
      const pt = piece.points[j];
      const coord = `${Math.round(pt.x * 100)},${Math.round(pt.y * 100)};`;
      h1 = fnv1aFeed(h1, coord);
      h2 = fnv1aFeed(h2, coord);
    }
  }
  return `t${terrain.length}_${h1.toString(16)}_${h2.toString(16)}`;
}

function collectActiveBlockers(
  state: MatchState,
  ruleset: RulesetConstants,
  excludeUnitId: string,
  anchorPos: Point2D,
  maxRadius: number
): UnitFootprint3D[] {
  const out: UnitFootprint3D[] = [];
  for (const sideKey of ["south", "north"] as const) {
    for (const prof of state.rosters[sideKey].profiles) {
      if (prof.id === excludeUnitId) continue;
      const u = state.units[prof.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const radii = getBaseRadiiInches(prof.base);
      const bMaxR = Math.max(radii.rx, radii.ry);
      const lim = maxRadius + bMaxR;
      const dx = u.x - anchorPos.x;
      const dy = u.y - anchorPos.y;
      if (dx * dx + dy * dy > lim * lim) continue;
      out.push({
        id: prof.id,
        side: prof.side,
        center: { x: u.x, y: u.y },
        rot: u.rot,
        base: prof.base,
        z: u.z,
        effHeight: getEffectiveSilhouetteHeight(prof, u, ruleset.statusFlags),
      });
    }
  }
  return out;
}

function computeNearbyBlockersSignature(
  blockers: readonly UnitFootprint3D[]
): string {
  if (blockers.length === 0) return "b0";
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < blockers.length; i++) {
    const b = blockers[i];
    const rotKey = b.base.kind === "round" ? 0 : Math.round(b.rot);
    const part = `|${b.id}:${b.side}:${Math.round(b.center.x * 100)},${Math.round(
      b.center.y * 100
    )},${Math.round(b.z * 100)}:${rotKey}:${formatBaseKey(b.base)}`;
    h1 = fnv1aFeed(h1, part);
    h2 = fnv1aFeed(h2, part);
  }
  return `b${blockers.length}_${h1.toString(16)}_${h2.toString(16)}`;
}

/**
 * Pure even-odd point-in-contour test across all loops (outer rings + interior holes).
 */
export function isPointInsideMovementContour(
  pt: Point2D,
  loops: readonly Point2D[][]
): boolean {
  let inside = false;
  for (let i = 0; i < loops.length; i++) {
    if (loops[i].length >= 3 && pointInPolygon(pt, loops[i])) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Samples the maximum distance from `contour.anchorPos` along unit direction `dir`
 * that remains continuously inside `contour.loops` (useful for tests and inspection).
 */
export function sampleMovementContourReachAlongRay(
  contour: DynamicMovementContour,
  dir: Point2D,
  samples = 80
): number {
  const len = Math.hypot(dir.x, dir.y);
  if (len <= 1e-6 || contour.loops.length === 0) return 0;
  const ux = dir.x / len;
  const uy = dir.y / len;
  const maxR =
    contour.remainingMove + (contour.baseOuterRadiusInches ?? 0) + 0.25;
  let furthest = 0;
  for (let k = 1; k <= samples; k++) {
    const d = (maxR * k) / samples;
    const pt = {
      x: contour.anchorPos.x + ux * d,
      y: contour.anchorPos.y + uy * d,
    };
    if (isPointInsideMovementContour(pt, contour.loops)) {
      furthest = d;
    } else if (furthest > 0) {
      break;
    }
  }
  return roundCoord(furthest);
}

const MIN_CONTOUR_LOOP_AREA_SQ_IN = 0.3;

/**
 * Computes unsigned 2D area (sq in) of a closed polygon ring via the shoelace formula.
 */
export function computePolygonUnsignedArea(loop: readonly Point2D[]): number {
  if (loop.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function simplifyAndDedupeLoop(loop: readonly Point2D[], minSegLen = 0.015): Point2D[] {
  if (loop.length < 3) return [];
  const dedup: Point2D[] = [];
  for (let i = 0; i < loop.length; i++) {
    const pt = loop[i];
    const prev = dedup.length > 0 ? dedup[dedup.length - 1] : null;
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > minSegLen) {
      dedup.push(pt);
    }
  }
  if (
    dedup.length >= 2 &&
    Math.hypot(
      dedup[0].x - dedup[dedup.length - 1].x,
      dedup[0].y - dedup[dedup.length - 1].y
    ) <= minSegLen
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  const out: Point2D[] = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const prev = dedup[(i - 1 + n) % n];
    const cur = dedup[i];
    const next = dedup[(i + 1) % n];
    const ux = cur.x - prev.x;
    const uy = cur.y - prev.y;
    const vx = next.x - cur.x;
    const vy = next.y - cur.y;
    const cross = Math.abs(ux * vy - uy * vx);
    const lenProd = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (lenProd > 1e-6 && cross / lenProd < 1e-3) {
      continue;
    }
    out.push(cur);
  }
  return out.length >= 3 ? out : dedup;
}

/**
 * Single-pass orthogonal speckle cleanup on the signed-margin reachability grid:
 * - Fills isolated 1-cell unreachable `◇` pinholes whose 4 orthogonal neighbors are all
 *   reachable at compatible elevation (`|Δz| <= 1.0"`).
 * - Drops isolated 1-cell reachable islands whose 4 orthogonal neighbors are all unreachable
 *   (preserving the anchor cell itself when `remainingMove` is tiny).
 */
export function despeckleMovementMarginGrid(input: {
  marginGrid: Float32Array;
  cellZGrid: Float32Array;
  xs: readonly number[];
  ys: readonly number[];
  cols: number;
  rows: number;
  step: number;
  anchorPos: Point2D;
}): Float32Array {
  const { marginGrid, cellZGrid, xs, ys, cols, rows, step, anchorPos } = input;
  const cleaned = new Float32Array(marginGrid);
  const hardBlockVal = -0.5 * step;
  const anchorProtectDist = step * 0.65;

  for (let r = 1; r < rows - 1; r++) {
    const rowOff = r * cols;
    const py = ys[r];
    for (let c = 1; c < cols - 1; c++) {
      const idx = rowOff + c;
      const v = marginGrid[idx];
      const n = marginGrid[idx + cols];
      const s = marginGrid[idx - cols];
      const e = marginGrid[idx + 1];
      const w = marginGrid[idx - 1];

      if (v <= 0) {
        if (n > 0 && s > 0 && e > 0 && w > 0) {
          const zN = cellZGrid[idx + cols];
          const zS = cellZGrid[idx - cols];
          const zE = cellZGrid[idx + 1];
          const zW = cellZGrid[idx - 1];
          if (
            Number.isFinite(zN) &&
            Number.isFinite(zS) &&
            Number.isFinite(zE) &&
            Number.isFinite(zW)
          ) {
            const minZ = Math.min(zN, zS, zE, zW);
            const maxZ = Math.max(zN, zS, zE, zW);
            if (maxZ - minZ <= 1.0 + 1e-4) {
              cleaned[idx] = Math.max(0.01, 0.25 * (n + s + e + w));
            }
          }
        }
      } else if (n <= 0 && s <= 0 && e <= 0 && w <= 0) {
        const px = xs[c];
        if (Math.hypot(px - anchorPos.x, py - anchorPos.y) > anchorProtectDist) {
          cleaned[idx] = hardBlockVal;
        }
      }
    }
  }
  return cleaned;
}

/**
 * 1-pass conservative closed-ring Chaikin corner softening bounded to `<= maxDrift`
 * (`0.35 * gridStep`), keeping straight walls crisp and never drifting outside board
 * bounds or beyond `remainingMove` from `anchorPos`.
 */
function smoothClosedLoopBounded(input: {
  loop: readonly Point2D[];
  maxDrift: number;
  anchorPos: Point2D;
  remainingMove: number;
  boardWidth: number;
  boardHeight: number;
}): Point2D[] {
  const { loop, maxDrift, anchorPos, remainingMove, boardWidth, boardHeight } =
    input;
  const n = loop.length;
  if (n < 3 || maxDrift <= 1e-5) return loop.map((p) => ({ x: p.x, y: p.y }));

  const out: Point2D[] = [];
  const clampPoint = (pt: Point2D): Point2D => {
    let x = Math.max(0, Math.min(boardWidth, pt.x));
    let y = Math.max(0, Math.min(boardHeight, pt.y));
    const dx = x - anchorPos.x;
    const dy = y - anchorPos.y;
    const dist = Math.hypot(dx, dy);
    if (dist > remainingMove + 1e-4) {
      const scale = remainingMove / dist;
      x = anchorPos.x + dx * scale;
      y = anchorPos.y + dy * scale;
    }
    return { x, y };
  };

  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen <= 1e-5) continue;
    const alpha = Math.min(0.25, maxDrift / segLen);
    const q: Point2D = {
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
    };
    const r: Point2D = {
      x: a.x + (b.x - a.x) * (1 - alpha),
      y: a.y + (b.y - a.y) * (1 - alpha),
    };
    out.push(clampPoint(q));
    if (segLen * (1 - 2 * alpha) > 0.02) {
      out.push(clampPoint(r));
    }
  }

  return simplifyAndDedupeLoop(out, 0.015);
}

function collectMarchingSquaresSegments(input: {
  xs: readonly number[];
  ys: readonly number[];
  field: Float32Array;
  cols: number;
  rows: number;
  clampMin?: number;
  clampMax?: number;
  edgeZeroCrossing?: (
    idxA: number,
    idxB: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    va: number,
    vb: number
  ) => Point2D | null;
}): Array<[Point2D, Point2D]> {
  const { xs, ys, field, cols, rows, edgeZeroCrossing } = input;
  const cMin = input.clampMin ?? 0.12;
  const cMax = input.clampMax ?? 0.88;
  const segments: Array<[Point2D, Point2D]> = [];
  const interp = (a: number, b: number, va: number, vb: number): number => {
    const denom = va - vb;
    if (Math.abs(denom) < 1e-9) return (a + b) * 0.5;
    const t = Math.max(cMin, Math.min(cMax, va / denom));
    return a + t * (b - a);
  };

  for (let row = 0; row < rows - 1; row++) {
    const y0 = ys[row];
    const y1 = ys[row + 1];
    const r0 = row * cols;
    const r1 = (row + 1) * cols;

    for (let col = 0; col < cols - 1; col++) {
      const iBL = r0 + col;
      const iBR = r0 + col + 1;
      const iTR = r1 + col + 1;
      const iTL = r1 + col;
      const vBL = field[iBL];
      const vBR = field[iBR];
      const vTR = field[iTR];
      const vTL = field[iTL];

      const mask =
        (vBL > 0 ? 1 : 0) |
        (vBR > 0 ? 2 : 0) |
        (vTR > 0 ? 4 : 0) |
        (vTL > 0 ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      const x0 = xs[col];
      const x1 = xs[col + 1];

      const e0 = (): Point2D =>
        edgeZeroCrossing?.(iBL, iBR, x0, y0, x1, y0, vBL, vBR) ?? {
          x: interp(x0, x1, vBL, vBR),
          y: y0,
        };
      const e1 = (): Point2D =>
        edgeZeroCrossing?.(iBR, iTR, x1, y0, x1, y1, vBR, vTR) ?? {
          x: x1,
          y: interp(y0, y1, vBR, vTR),
        };
      const e2 = (): Point2D =>
        edgeZeroCrossing?.(iTL, iTR, x0, y1, x1, y1, vTL, vTR) ?? {
          x: interp(x0, x1, vTL, vTR),
          y: y1,
        };
      const e3 = (): Point2D =>
        edgeZeroCrossing?.(iBL, iTL, x0, y0, x0, y1, vBL, vTL) ?? {
          x: x0,
          y: interp(y0, y1, vBL, vTL),
        };

      switch (mask) {
        case 1:
          segments.push([e0(), e3()]);
          break;
        case 2:
          segments.push([e1(), e0()]);
          break;
        case 3:
          segments.push([e1(), e3()]);
          break;
        case 4:
          segments.push([e2(), e1()]);
          break;
        case 5: {
          const vC = (vBL + vBR + vTR + vTL) * 0.25;
          if (vC > 0) {
            segments.push([e2(), e3()]);
            segments.push([e0(), e1()]);
          } else {
            segments.push([e0(), e3()]);
            segments.push([e2(), e1()]);
          }
          break;
        }
        case 6:
          segments.push([e2(), e0()]);
          break;
        case 7:
          segments.push([e2(), e3()]);
          break;
        case 8:
          segments.push([e3(), e2()]);
          break;
        case 9:
          segments.push([e0(), e2()]);
          break;
        case 10: {
          const vC = (vBL + vBR + vTR + vTL) * 0.25;
          if (vC > 0) {
            segments.push([e3(), e0()]);
            segments.push([e1(), e2()]);
          } else {
            segments.push([e1(), e0()]);
            segments.push([e3(), e2()]);
          }
          break;
        }
        case 11:
          segments.push([e1(), e2()]);
          break;
        case 12:
          segments.push([e3(), e1()]);
          break;
        case 13:
          segments.push([e0(), e1()]);
          break;
        case 14:
          segments.push([e3(), e0()]);
          break;
      }
    }
  }
  return segments;
}

/**
 * Minkowski `+baseRadius` outer base-rim dilation over the exact legal center-reachability
 * scalar field (`M8A.4`): transforms `C` into `E = Union_{c in C} Base(c)` using exact sub-cell
 * Euclidean distance to `∂C` without ever inflating center reachability around wall corners.
 */
export function dilateMovementMarginFieldByBaseRadius(input: {
  xs: readonly number[];
  ys: readonly number[];
  centerField: Float32Array;
  cols: number;
  rows: number;
  base: BaseShape;
  rotDeg: number;
  step: number;
  edgeZeroCrossing?: (
    idxA: number,
    idxB: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    va: number,
    vb: number
  ) => Point2D | null;
}): Float32Array {
  const {
    xs,
    ys,
    centerField,
    cols,
    rows,
    base,
    rotDeg,
    step,
    edgeZeroCrossing,
  } = input;
  const { rx, ry, isRound } = getBaseRadiiInches(base);
  const baseMaxR = Math.max(rx, ry);
  const hardBlock = -0.5 * step;

  const dilated = new Float32Array(cols * rows);
  dilated.fill(hardBlock);
  if (baseMaxR <= 1e-4) {
    dilated.set(centerField);
    return dilated;
  }

  // Extract tight sub-cell boundary segments of the legal center-reachability region `C`
  const boundarySegs = collectMarchingSquaresSegments({
    xs,
    ys,
    field: centerField,
    cols,
    rows,
    clampMin: 0.02,
    clampMax: 0.98,
    edgeZeroCrossing,
  });

  if (boundarySegs.length === 0) {
    dilated.set(centerField);
    return dilated;
  }

  const segMeta = boundarySegs.map(([a, b]) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    return {
      ax: a.x,
      ay: a.y,
      dx,
      dy,
      lenSq,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
    };
  });

  const maxSearchDist = baseMaxR + step * 1.45;
  const deepInteriorVal = baseMaxR + step;

  // Keep the 1-cell outer sentinel ring strictly negative so Marching Squares closes cleanly on board edges.
  // Produce a consistent unit-gradient signed distance field (`rDir ± dist`) across both sides of `∂C`
  // so Marching Squares recovers exact sub-cell wall flushness (`0.00"`) and enemy `1.00"` clearance.
  for (let r = 1; r < rows - 1; r++) {
    const py = ys[r];
    const rowOff = r * cols;
    for (let c = 1; c < cols - 1; c++) {
      const idx = rowOff + c;
      const cv = centerField[idx];
      const isInsideCenter = cv > 0;
      if (isInsideCenter) {
        const allNeighborsInside =
          centerField[idx - 1] > 0 &&
          centerField[idx + 1] > 0 &&
          centerField[idx - cols] > 0 &&
          centerField[idx + cols] > 0 &&
          centerField[idx - cols - 1] > 0 &&
          centerField[idx - cols + 1] > 0 &&
          centerField[idx + cols - 1] > 0 &&
          centerField[idx + cols + 1] > 0;
        if (allNeighborsInside) {
          dilated[idx] = deepInteriorVal;
          continue;
        }
      }

      const px = xs[c];
      let bestDistSq = maxSearchDist * maxSearchDist;
      let bestNearX = px;
      let bestNearY = py;
      let found = false;

      for (let s = 0; s < segMeta.length; s++) {
        const sm = segMeta[s];
        const pad = Math.sqrt(bestDistSq);
        if (
          px < sm.minX - pad ||
          px > sm.maxX + pad ||
          py < sm.minY - pad ||
          py > sm.maxY + pad
        ) {
          continue;
        }
        let t = 0;
        if (sm.lenSq > 1e-10) {
          t = ((px - sm.ax) * sm.dx + (py - sm.ay) * sm.dy) / sm.lenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        const nx = sm.ax + sm.dx * t;
        const ny = sm.ay + sm.dy * t;
        const ddx = px - nx;
        const ddy = py - ny;
        const dSq = ddx * ddx + ddy * ddy;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestNearX = nx;
          bestNearY = ny;
          found = true;
        }
      }

      if (!found) {
        dilated[idx] = isInsideCenter ? deepInteriorVal : hardBlock;
        continue;
      }

      const dist = Math.sqrt(bestDistSq);
      let rDir = rx;
      if (!isRound) {
        if (dist > 1e-6) {
          rDir = baseSupportRadiusInWorldDir(rotDeg, base, {
            x: (px - bestNearX) / dist,
            y: (py - bestNearY) / dist,
          });
        } else {
          rDir = baseMaxR;
        }
      }
      dilated[idx] = isInsideCenter ? rDir + dist : rDir - dist;
    }
  }

  return dilated;
}

/**
 * Extracts closed world-space movement contour loops from the despeckled signed-margin grid:
 * - Linear zero-crossing interpolation clamped to `[0.12, 0.88]` for smooth sub-cell circular arcs.
 * - Stitches segments into closed polyline rings and prunes micro-loops with unsigned area `< 0.30` sq in
 *   (preserving the primary anchor-enclosing loop even when `remainingMove < 0.5"`).
 * - Applies 1 pass of conservative Chaikin corner softening bounded to `<= 0.35 * step`.
 */
export function extractMovementContourLoops(input: {
  xs: readonly number[];
  ys: readonly number[];
  field: Float32Array;
  cols: number;
  rows: number;
  step: number;
  anchorPos: Point2D;
  remainingMove: number;
  /** Maximum radial clamp from `anchorPos` (defaults to `remainingMove`; set `remainingMove + baseMaxR` for dilated outer-rim contours). */
  maxOuterRadius?: number;
  boardWidth: number;
  boardHeight: number;
}): Point2D[][] {
  const {
    xs,
    ys,
    field,
    cols,
    rows,
    step,
    anchorPos,
    remainingMove,
    boardWidth,
    boardHeight,
  } = input;
  const maxOuterRadius = input.maxOuterRadius ?? remainingMove;

  const segments = collectMarchingSquaresSegments({
    xs,
    ys,
    field,
    cols,
    rows,
    clampMin: 0.04,
    clampMax: 0.96,
  });

  if (segments.length === 0) return [];

  const keyOf = (pt: Point2D): string =>
    `${Math.round(pt.x * 1000)},${Math.round(pt.y * 1000)}`;

  const outgoing = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const k = keyOf(segments[i][0]);
    const list = outgoing.get(k);
    if (list) list.push(i);
    else outgoing.set(k, [i]);
  }

  const used = new Uint8Array(segments.length);
  const rawStitched: Array<{ loop: Point2D[]; area: number }> = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const rawLoop: Point2D[] = [segments[startIdx][0], segments[startIdx][1]];
    const startKey = keyOf(segments[startIdx][0]);
    let curKey = keyOf(segments[startIdx][1]);

    let guard = 0;
    while (curKey !== startKey && guard <= segments.length) {
      guard += 1;
      const candidates = outgoing.get(curKey);
      if (!candidates) break;
      let nextIdx = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (!used[candidates[i]]) {
          nextIdx = candidates[i];
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      const nextPt = segments[nextIdx][1];
      rawLoop.push(nextPt);
      curKey = keyOf(nextPt);
    }

    const clamped = rawLoop.map((pt) => ({
      x: Math.max(0, Math.min(boardWidth, pt.x)),
      y: Math.max(0, Math.min(boardHeight, pt.y)),
    }));
    const simplified = simplifyAndDedupeLoop(clamped, 0.01);
    if (simplified.length >= 3) {
      rawStitched.push({
        loop: simplified,
        area: computePolygonUnsignedArea(simplified),
      });
    }
  }

  if (rawStitched.length === 0) return [];

  // Identify primary loop enclosing (or nearest to) anchorPos so tiny remainingMove (< 0.5") never gets pruned away
  let primaryIdx = -1;
  let primaryBestArea = -1;
  for (let i = 0; i < rawStitched.length; i++) {
    if (pointInPolygon(anchorPos, rawStitched[i].loop)) {
      if (rawStitched[i].area > primaryBestArea) {
        primaryBestArea = rawStitched[i].area;
        primaryIdx = i;
      }
    }
  }
  if (primaryIdx < 0) {
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < rawStitched.length; i++) {
      let loopMinDist = Number.POSITIVE_INFINITY;
      for (const pt of rawStitched[i].loop) {
        const d = distance2D(pt, anchorPos);
        if (d < loopMinDist) loopMinDist = d;
      }
      if (loopMinDist < bestDist) {
        bestDist = loopMinDist;
        primaryIdx = i;
      }
    }
  }

  const maxDrift = 0.35 * step;
  const kept: Point2D[][] = [];
  const hasAnyLoopAboveThreshold = rawStitched.some(
    (entry) => entry.area >= MIN_CONTOUR_LOOP_AREA_SQ_IN
  );

  for (let i = 0; i < rawStitched.length; i++) {
    const entry = rawStitched[i];
    const isProtectedPrimary =
      i === primaryIdx &&
      (remainingMove < 0.5 || !hasAnyLoopAboveThreshold);
    if (entry.area < MIN_CONTOUR_LOOP_AREA_SQ_IN && !isProtectedPrimary) {
      continue;
    }
    const smoothed = smoothClosedLoopBounded({
      loop: entry.loop,
      maxDrift,
      anchorPos,
      remainingMove: maxOuterRadius,
      boardWidth,
      boardHeight,
    });
    if (smoothed.length >= 3) {
      const smoothedArea = computePolygonUnsignedArea(smoothed);
      if (smoothedArea >= MIN_CONTOUR_LOOP_AREA_SQ_IN || isProtectedPrimary) {
        kept.push(smoothed);
      }
    }
  }

  return kept;
}

function buildFlatDilatedLoop(
  center: Point2D,
  radius: number,
  base: BaseShape,
  rotDeg: number,
  segments = 64
): Point2D[] {
  const { rx, isRound } = getBaseRadiiInches(base);
  if (isRound) {
    return buildFlatCircleLoop(center, radius + rx, segments);
  }
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const r = radius + baseSupportRadiusInWorldDir(rotDeg, base, { x: ux, y: uy });
    pts.push({
      x: center.x + ux * r,
      y: center.y + uy * r,
    });
  }
  return pts;
}

function buildFlatCircleLoop(
  center: Point2D,
  radius: number,
  segments = 64
): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    pts.push({
      x: center.x + Math.cos(ang) * radius,
      y: center.y + Math.sin(ang) * radius,
    });
  }
  return pts;
}

function selectTopLabelAnchor(
  loops: readonly Point2D[][],
  anchorPos: Point2D,
  remainingMove: number,
  boardWidth: number,
  boardHeight: number
): Point2D {
  // Sample upward ray from anchorPos so the pill sits cleanly on the North rim of the dynamic contour
  let bestY = anchorPos.y;
  for (let k = 1; k <= 40; k++) {
    const candY = anchorPos.y + (remainingMove * k) / 40;
    if (candY > boardHeight) break;
    if (
      isPointInsideMovementContour(
        { x: anchorPos.x, y: candY },
        loops
      )
    ) {
      bestY = candY;
    }
  }
  if (bestY > anchorPos.y + 0.35) {
    return {
      x: Math.max(0.5, Math.min(boardWidth - 0.5, anchorPos.x)),
      y: Math.min(boardHeight - 0.25, bestY),
    };
  }
  // Fallback: highest vertex across all loops
  let topPt: Point2D = {
    x: anchorPos.x,
    y: Math.min(boardHeight - 0.25, anchorPos.y + remainingMove),
  };
  let maxY = Number.NEGATIVE_INFINITY;
  for (const loop of loops) {
    for (const pt of loop) {
      if (pt.y > maxY) {
        maxY = pt.y;
        topPt = pt;
      }
    }
  }
  return topPt;
}

/**
 * Evaluates the pose-keyed 2.5D roll-free reachable movement contour from `anchorPos`.
 */
export function buildDynamicMovementContour(
  input: DynamicMovementContourRequest & {
    key: string;
    localBlockers?: UnitFootprint3D[];
  }
): DynamicMovementContour | null {
  const {
    key,
    state,
    ruleset,
    unitId,
    anchorPos,
    anchorZ,
    anchorRot,
    remainingMove,
    effectiveMoveCharacteristic,
    moveKind,
    ignoreDifficultTerrain = false,
    ignoreClimbAndFall = false,
    enforceEnemyEngagementBuffer = false,
    exemptEnemyTargetIds,
    autoSnapZ = true,
    footprintReachCap,
    cellSizeOverride,
  } = input;

  if (!(remainingMove > 1e-4)) return null;
  const profile = findUnitProfile(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return null;
  }

  const boardW = state.board.width;
  const boardH = state.board.height;
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    uState,
    ruleset.statusFlags
  );
  const { rx, ry } = getBaseRadiiInches(profile.base);
  const baseMaxR = Math.max(rx, ry);
  const halfExtX = baseSupportRadiusInWorldDir(anchorRot, profile.base, {
    x: 1,
    y: 0,
  });
  const halfExtY = baseSupportRadiusInWorldDir(anchorRot, profile.base, {
    x: 0,
    y: 1,
  });

  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const freeStep = ruleset.movement.freeStepUpMaxInches;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
  const localPad = remainingMove + baseMaxR + 1.5;
  const minLocalX = anchorPos.x - localPad;
  const maxLocalX = anchorPos.x + localPad;
  const minLocalY = anchorPos.y - localPad;
  const maxLocalY = anchorPos.y + localPad;

  const activeTerrain = input.effectiveTerrain ?? state.terrain;
  const localTerrainBoxes: LocalTerrainBox[] = [];
  const localTerrain: TerrainPiece[] = [];
  for (let i = 0; i < activeTerrain.length; i++) {
    const piece = activeTerrain[i];
    if (piece.points.length < 3) continue;
    let pMinX = Number.POSITIVE_INFINITY;
    let pMaxX = Number.NEGATIVE_INFINITY;
    let pMinY = Number.POSITIVE_INFINITY;
    let pMaxY = Number.NEGATIVE_INFINITY;
    for (let j = 0; j < piece.points.length; j++) {
      const pt = piece.points[j];
      if (pt.x < pMinX) pMinX = pt.x;
      if (pt.x > pMaxX) pMaxX = pt.x;
      if (pt.y < pMinY) pMinY = pt.y;
      if (pt.y > pMaxY) pMaxY = pt.y;
    }
    if (
      pMaxX < minLocalX ||
      pMinX > maxLocalX ||
      pMaxY < minLocalY ||
      pMinY > maxLocalY
    ) {
      continue;
    }
    localTerrain.push(piece);
    localTerrainBoxes.push({
      piece,
      minX: pMinX,
      maxX: pMaxX,
      minY: pMinY,
      maxY: pMaxY,
      isImpassable: piece.tags.includes(impassableTag),
      isBarrier: isNonStandableBarrierPiece(piece),
    });
  }

  const localBlockers =
    input.localBlockers ??
    collectActiveBlockers(
      state,
      ruleset,
      unitId,
      anchorPos,
      remainingMove + baseMaxR + 2.0
    );

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const enemyEngagementBuffer: EnemyEngagementBufferSpec | undefined =
    enforceEnemyEngagementBuffer
      ? {
          opposingSide: oppSide,
          bufferInches: ruleset.movement.meleeRangeInches,
          exemptUnitIds: exemptEnemyTargetIds,
        }
      : undefined;

  // Fast path: 100% flat open ground with zero local terrain, zero nearby blockers, and clear of board edges
  const clearOfBoardEdges =
    anchorPos.x - remainingMove >= halfExtX + 0.05 &&
    anchorPos.x + remainingMove <= boardW - halfExtX - 0.05 &&
    anchorPos.y - remainingMove >= halfExtY + 0.05 &&
    anchorPos.y + remainingMove <= boardH - halfExtY - 0.05;

  if (
    localTerrain.length === 0 &&
    localBlockers.length === 0 &&
    Math.abs(anchorZ) < 1e-4 &&
    clearOfBoardEdges &&
    !footprintReachCap
  ) {
    const circleLoop = buildFlatDilatedLoop(
      anchorPos,
      remainingMove,
      profile.base,
      anchorRot,
      64
    );
    return {
      key,
      unitId,
      anchorPos: { x: roundCoord(anchorPos.x), y: roundCoord(anchorPos.y) },
      anchorZ: roundCoord(anchorZ),
      anchorRot: roundCoord(anchorRot),
      remainingMove: roundCoord(remainingMove),
      baseOuterRadiusInches: roundCoord(baseMaxR),
      moveKind,
      isFlying: profile.fly,
      boardWidth: boardW,
      boardHeight: boardH,
      loops: [circleLoop],
      isShrunkFromFlat: false,
      topLabelAnchor: {
        x: anchorPos.x,
        y: Math.min(boardH - 0.25, anchorPos.y + remainingMove + halfExtY),
      },
    };
  }

  // Adaptive sampling grid expanded by `+ baseMaxR + step` for outer base-rim Minkowski dilation
  // while keeping center reachability evaluation strictly bounded to `remainingMove`.
  const step =
    cellSizeOverride ??
    (remainingMove <= 7.0 ? 0.5 : remainingMove <= 10.0 ? 0.65 : 0.75);

  const minX = Math.max(
    0,
    Math.floor((anchorPos.x - remainingMove - baseMaxR - step) / step) * step
  );
  const maxX = Math.min(
    boardW,
    Math.ceil((anchorPos.x + remainingMove + baseMaxR + step) / step) * step
  );
  const minY = Math.max(
    0,
    Math.floor((anchorPos.y - remainingMove - baseMaxR - step) / step) * step
  );
  const maxY = Math.min(
    boardH,
    Math.ceil((anchorPos.y + remainingMove + baseMaxR + step) / step) * step
  );

  const innerXs: number[] = [];
  for (let x = minX; x < maxX - 1e-4; x += step) {
    innerXs.push(Number(x.toFixed(4)));
  }
  innerXs.push(Number(maxX.toFixed(4)));

  const innerYs: number[] = [];
  for (let y = minY; y < maxY - 1e-4; y += step) {
    innerYs.push(Number(y.toFixed(4)));
  }
  innerYs.push(Number(maxY.toFixed(4)));

  // Pad by 1 outside ring (-0.5 * step) so Marching Squares closes all contours cleanly on board edges
  const xs = [
    innerXs[0] - 0.002,
    ...innerXs,
    innerXs[innerXs.length - 1] + 0.002,
  ];
  const ys = [
    innerYs[0] - 0.002,
    ...innerYs,
    innerYs[innerYs.length - 1] + 0.002,
  ];
  const cols = xs.length;
  const rows = ys.length;
  const hardBlockMargin = -0.5 * step;
  const marginGrid = new Float32Array(cols * rows);
  marginGrid.fill(hardBlockMargin);
  const hardBlockedGrid = new Uint8Array(cols * rows);
  const cellZGrid = new Float32Array(cols * rows);
  cellZGrid.fill(Number.NaN);

  const impassableBoxes = localTerrainBoxes.filter((b) => b.isImpassable);
  const blockerRadii = localBlockers.map((b) => {
    const br = getBaseRadiiInches(b.base);
    return Math.max(br.rx, br.ry);
  });

  const isPointBlockedByTerrainAtZ = (
    pt: Point2D,
    zVal: number,
    ignoreHigherSteps = false
  ): boolean => {
    for (let i = 0; i < localTerrainBoxes.length; i++) {
      const tb = localTerrainBoxes[i];
      const p = tb.piece;
      if (p.tags.includes("smoke")) continue;
      if (
        pt.x < tb.minX - baseMaxR ||
        pt.x > tb.maxX + baseMaxR ||
        pt.y < tb.minY - baseMaxR ||
        pt.y > tb.maxY + baseMaxR
      ) {
        continue;
      }
      if (
        p.undersideZ !== undefined &&
        zVal + effHeight <= p.undersideZ + 1e-4
      ) {
        continue;
      }
      const blocksAsBarrier =
        (tb.isImpassable || tb.isBarrier) &&
        doesImpassableOrBarrierBlockAtZ(p, zVal, effHeight, impassableTag);
      const isHigherSolidStep =
        !ignoreHigherSteps &&
        !p.tags.some((t) => slopeTags.includes(t)) &&
        p.floorZ > zVal + freeStep + 1e-5;
      if (!blocksAsBarrier && !isHigherSolidStep) {
        continue;
      }
      if (
        areBaseAndPolygonOverlapping2D(
          { center: pt, rot: anchorRot, base: profile.base },
          p.points,
          1e-4
        )
      ) {
        return true;
      }
    }
    return false;
  };

  const isCenterHardBlocked = (pt: Point2D, zVal: number): boolean => {
    if (
      pt.x < halfExtX - 1e-4 ||
      pt.x > boardW - halfExtX + 1e-4 ||
      pt.y < halfExtY - 1e-4 ||
      pt.y > boardH - halfExtY + 1e-4
    ) {
      return true;
    }
    if (isPointBlockedByTerrainAtZ(pt, zVal, profile.fly || ignoreClimbAndFall)) {
      return true;
    }
    for (let i = 0; i < localBlockers.length; i++) {
      const b = localBlockers[i];
      const zOverlap =
        zVal < b.z + b.effHeight - 1e-4 && b.z < zVal + effHeight - 1e-4;
      if (!zOverlap) continue;
      const moverFp = { center: pt, rot: anchorRot, base: profile.base };
      const blockerFp = { center: b.center, rot: b.rot, base: b.base };
      if (areBasesOverlapping2D(moverFp, blockerFp, -1e-4)) {
        return true;
      }
      if (
        enemyEngagementBuffer &&
        b.side === enemyEngagementBuffer.opposingSide &&
        !enemyEngagementBuffer.exemptUnitIds?.includes(b.id)
      ) {
        const gap = measureBaseEdgeGap2D(moverFp, blockerFp).gap2D;
        if (gap <= enemyEngagementBuffer.bufferInches - 1e-4) {
          return true;
        }
      }
    }
    return false;
  };

  const maxEvalDist = remainingMove + step * 1.25;
  const maxEvalDistSq = maxEvalDist * maxEvalDist;
  const effMoveChar = effectiveMoveCharacteristic ?? remainingMove;
  const startFp = footprintReachCap
    ? {
        center: footprintReachCap.startCenter,
        rot: footprintReachCap.startRot,
        base: profile.base,
      }
    : null;

  for (let iy = 0; iy < innerYs.length; iy++) {
    const py = innerYs[iy];
    const dy = py - anchorPos.y;
    const dySq = dy * dy;
    const rowOff = (iy + 1) * cols;

    for (let ix = 0; ix < innerXs.length; ix++) {
      const px = innerXs[ix];
      const dx = px - anchorPos.x;
      const distSq = dx * dx + dySq;
      if (distSq > maxEvalDistSq) continue;

      if (
        px < halfExtX - 2e-3 ||
        px > boardW - halfExtX + 2e-3 ||
        py < halfExtY - 2e-3 ||
        py > boardH - halfExtY + 2e-3
      ) {
        marginGrid[rowOff + ix + 1] = hardBlockMargin;
        hardBlockedGrid[rowOff + ix + 1] = 1;
        continue;
      }

      const pt: Point2D = { x: px, y: py };
      const dist2D = Math.sqrt(distSq);

      if (dist2D <= 1e-4) {
        marginGrid[rowOff + ix + 1] = Math.max(0.05, remainingMove);
        cellZGrid[rowOff + ix + 1] = anchorZ;
        continue;
      }

      let reachCapMargin = Number.POSITIVE_INFINITY;
      if (startFp && footprintReachCap) {
        const reach = measureMaxBaseFootprintReach2D(startFp, {
          center: pt,
          rot: anchorRot,
          base: profile.base,
        });
        reachCapMargin = footprintReachCap.maxReachInches - reach;
        if (reachCapMargin < -step * 1.15) {
          marginGrid[rowOff + ix + 1] = Math.min(-0.01, reachCapMargin);
          continue;
        }
      }

      // Check fast open-ray path when anchor is at z = 0 and segment clears all local terrain & blockers
      const segMinX = (anchorPos.x < px ? anchorPos.x : px) - baseMaxR - 0.1;
      const segMaxX = (anchorPos.x > px ? anchorPos.x : px) + baseMaxR + 0.1;
      const segMinY = (anchorPos.y < py ? anchorPos.y : py) - baseMaxR - 0.1;
      const segMaxY = (anchorPos.y > py ? anchorPos.y : py) + baseMaxR + 0.1;

      let nearAnyTerrain = false;
      for (let t = 0; t < localTerrainBoxes.length; t++) {
        const tb = localTerrainBoxes[t];
        if (
          tb.maxX >= segMinX &&
          tb.minX <= segMaxX &&
          tb.maxY >= segMinY &&
          tb.minY <= segMaxY
        ) {
          nearAnyTerrain = true;
          break;
        }
      }

      let nearAnyBlocker = false;
      for (let bIdx = 0; bIdx < localBlockers.length; bIdx++) {
        const b = localBlockers[bIdx];
        const padB = baseMaxR + blockerRadii[bIdx] + 1.1;
        if (
          Math.abs(b.center.x - px) <= padB &&
          Math.abs(b.center.y - py) <= padB
        ) {
          nearAnyBlocker = true;
          break;
        }
      }

      if (!nearAnyTerrain && !nearAnyBlocker && Math.abs(anchorZ) < 1e-4) {
        const margin = Math.min(remainingMove - dist2D, reachCapMargin);
        if (margin >= 0) {
          marginGrid[rowOff + ix + 1] = Math.max(0.01, margin);
          cellZGrid[rowOff + ix + 1] = anchorZ;
        } else {
          marginGrid[rowOff + ix + 1] = Math.min(-0.01, margin);
        }
        continue;
      }

      // Check if straight segment passes near an impassable piece (enabling A* routing only when needed)
      let rayNearImpassable = false;
      if (!profile.fly && !ignoreClimbAndFall) {
        for (let t = 0; t < impassableBoxes.length; t++) {
          const tb = impassableBoxes[t];
          if (
            tb.maxX >= segMinX &&
            tb.minX <= segMaxX &&
            tb.maxY >= segMinY &&
            tb.minY <= segMaxY
          ) {
            rayNearImpassable = true;
            break;
          }
        }
      }

      const ev = evaluateMovePath3D({
        rawPoints: [anchorPos, pt],
        startZ: anchorZ,
        rot: anchorRot,
        base: profile.base,
        effHeight,
        maxMove: remainingMove,
        effectiveMoveCharacteristic: effMoveChar,
        fly: profile.fly,
        ignoreDifficultTerrain,
        ignoreClimbAndFall,
        bypassObstacleRouting: profile.fly || !rayNearImpassable,
        disallowRiskyStunts: true,
        autoSnapZ,
        clampToMove: true,
        terrain: localTerrain,
        movementRules: ruleset.movement,
        blockers: localBlockers,
        board: state.board,
        enemyEngagementBuffer,
        footprintReachCap,
      });

      const isRollFree =
        ev.climbEvents.length === 0 &&
        ev.gapJumpEvents.length === 0 &&
        ev.fallEvents.length === 0 &&
        ev.dangerousTerrainEvents.length === 0;
      const landingShift = distance2D(ev.landingPos, pt);
      const blockedAtPt = isPointBlockedByTerrainAtZ(pt, ev.landingZ);

      // Reject points inside walls/impassable/enemy-engagement-buffers or pushed far off-target by blockers
      const shiftLimit = Math.max(0.16, baseMaxR + 0.08);

      if (
        isRollFree &&
        !ev.isClamped &&
        !ev.clampedAtWallBase &&
        !ev.clampedByEngagementBuffer &&
        !ev.gapTooNarrow &&
        !blockedAtPt &&
        landingShift <= shiftLimit &&
        ev.effectiveMoveDist <= remainingMove + 1e-4 &&
        reachCapMargin >= -1e-4
      ) {
        const margin = Math.min(
          remainingMove - ev.effectiveMoveDist,
          reachCapMargin
        );
        marginGrid[rowOff + ix + 1] = Math.max(0.01, margin);
        cellZGrid[rowOff + ix + 1] = ev.landingZ;
      } else {
        const hasHardBlock =
          !isRollFree ||
          ev.previewClimbEvents.length > 0 ||
          ev.previewGapJumpEvents.length > 0 ||
          ev.previewFallEvents.length > 0 ||
          ev.clampedAtWallBase ||
          ev.clampedByEngagementBuffer ||
          ev.gapTooNarrow ||
          blockedAtPt;

        if (!hasHardBlock && ev.effectiveMoveDist > remainingMove + 1e-4) {
          const margin = Math.min(
            remainingMove - ev.effectiveMoveDist,
            reachCapMargin
          );
          marginGrid[rowOff + ix + 1] = Math.min(-0.01, margin);
        } else if (!hasHardBlock && reachCapMargin < -1e-4) {
          marginGrid[rowOff + ix + 1] = Math.min(-0.01, reachCapMargin);
        } else {
          marginGrid[rowOff + ix + 1] = hardBlockMargin;
          hardBlockedGrid[rowOff + ix + 1] = 1;
        }
      }
    }
  }

  const cleanedCenterField = despeckleMovementMarginGrid({
    marginGrid,
    cellZGrid,
    xs,
    ys,
    cols,
    rows,
    step,
    anchorPos,
  });

  const edgeZeroCrossing = (
    idxA: number,
    idxB: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    va: number,
    vb: number
  ): Point2D | null => {
    const reachIsA = va > 0 && vb <= 0;
    const reachIsB = vb > 0 && va <= 0;
    if (!reachIsA && !reachIsB) return null;
    const idxReach = reachIsA ? idxA : idxB;
    const idxBlock = reachIsA ? idxB : idxA;
    if (!hardBlockedGrid[idxBlock]) return null;

    const rx0 = reachIsA ? ax : bx;
    const ry0 = reachIsA ? ay : by;
    const bx0 = reachIsA ? bx : ax;
    const by0 = reachIsA ? by : ay;
    const zReach = Number.isFinite(cellZGrid[idxReach])
      ? cellZGrid[idxReach]
      : anchorZ;

    if (
      !isCenterHardBlocked({ x: rx0, y: ry0 }, zReach) &&
      isCenterHardBlocked({ x: bx0, y: by0 }, zReach)
    ) {
      let loX = rx0;
      let loY = ry0;
      let hiX = bx0;
      let hiY = by0;
      for (let iter = 0; iter < 7; iter++) {
        const mx = (loX + hiX) * 0.5;
        const my = (loY + hiY) * 0.5;
        if (isCenterHardBlocked({ x: mx, y: my }, zReach)) {
          hiX = mx;
          hiY = my;
        } else {
          loX = mx;
          loY = my;
        }
      }
      return { x: (loX + hiX) * 0.5, y: (loY + hiY) * 0.5 };
    }
    // Non-local hard block (e.g., >=3" drop or risky gap): avoid skewing toward positive remaining-move margin
    return { x: (rx0 + bx0) * 0.5, y: (ry0 + by0) * 0.5 };
  };

  // Transform legal base-center reachability `C` into physical outer base-rim envelope `E = C ⊕ Base`
  const dilatedField = dilateMovementMarginFieldByBaseRadius({
    xs,
    ys,
    centerField: cleanedCenterField,
    cols,
    rows,
    base: profile.base,
    rotDeg: anchorRot,
    step,
    edgeZeroCrossing,
  });

  const loops = extractMovementContourLoops({
    xs,
    ys,
    field: dilatedField,
    cols,
    rows,
    step,
    anchorPos,
    remainingMove,
    maxOuterRadius: remainingMove + baseMaxR,
    boardWidth: boardW,
    boardHeight: boardH,
  });

  // Detect whether terrain, vertical climbs, engagement buffers, or board bounds shrank reach inside flat remainingMove + R
  let isShrunkFromFlat = !clearOfBoardEdges;
  if (!isShrunkFromFlat) {
    const baseMinR = Math.min(rx, ry);
    const probeR = Math.max(0.25, remainingMove + baseMinR - 0.3);
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const probe: Point2D = {
        x: anchorPos.x + Math.cos(ang) * probeR,
        y: anchorPos.y + Math.sin(ang) * probeR,
      };
      if (!isPointInsideMovementContour(probe, loops)) {
        isShrunkFromFlat = true;
        break;
      }
    }
  }
  if (!isShrunkFromFlat && loops.length > 1) {
    // Interior hole (e.g., impassable pillar or enemy 1" engagement exclusion bubble)
    isShrunkFromFlat = true;
  }

  const topLabelAnchor = selectTopLabelAnchor(
    loops,
    anchorPos,
    remainingMove + halfExtY,
    boardW,
    boardH
  );

  return {
    key,
    unitId,
    anchorPos: { x: roundCoord(anchorPos.x), y: roundCoord(anchorPos.y) },
    anchorZ: roundCoord(anchorZ),
    anchorRot: roundCoord(anchorRot),
    remainingMove: roundCoord(remainingMove),
    baseOuterRadiusInches: roundCoord(baseMaxR),
    moveKind,
    isFlying: profile.fly,
    boardWidth: boardW,
    boardHeight: boardH,
    loops,
    isShrunkFromFlat,
    topLabelAnchor,
  };
}

const MAX_MOVEMENT_CONTOUR_CACHE_ENTRIES = 48;

/**
 * Pose-keyed LRU cache for the active/selected unit's dynamic 2.5D 1st movement ring contour.
 * Keyed strictly on `(unitId, anchorX, anchorY, anchorZ, remainingMove, moveKind, isFlying,
 * terrainAndUnitPoseSignature)` — NEVER `getStateRevision()` — guaranteeing O(1) 0ms cache hits
 * during 60fps mouse hover and staging previews.
 */
export class MovementContourCache {
  private entries = new Map<string, DynamicMovementContour>();
  public builds = 0;
  public cacheHits = 0;

  getContour(input: DynamicMovementContourRequest): {
    contour: DynamicMovementContour | null;
    fromCache: boolean;
  } {
    if (!(input.remainingMove > 1e-4)) {
      return { contour: null, fromCache: false };
    }
    const profile = findUnitProfile(input.state, input.unitId);
    const uState = input.state.units[input.unitId];
    if (
      !profile ||
      !uState ||
      isUnitNonBlocking(uState, input.ruleset.statusFlags)
    ) {
      return { contour: null, fromCache: false };
    }

    const { rx, ry } = getBaseRadiiInches(profile.base);
    const baseMaxR = Math.max(rx, ry);
    const localBlockers = collectActiveBlockers(
      input.state,
      input.ruleset,
      input.unitId,
      input.anchorPos,
      input.remainingMove + baseMaxR + 2.0
    );

    const terrainSig = computeMovementTerrainSignature(
      input.state,
      input.ruleset,
      input.effectiveTerrain
    );
    const blockersSig = computeNearbyBlockersSignature(localBlockers);
    const rotKey =
      profile.base.kind === "round" ? "0" : Math.round(input.anchorRot).toString();
    const exemptKey = input.exemptEnemyTargetIds
      ? [...input.exemptEnemyTargetIds].sort().join(",")
      : "";
    const reachCapKey = input.footprintReachCap
      ? `${roundCoord(input.footprintReachCap.startCenter.x).toFixed(
          2
        )},${roundCoord(input.footprintReachCap.startCenter.y).toFixed(2)},${
          profile.base.kind === "round"
            ? 0
            : Math.round(input.footprintReachCap.startRot)
        },${roundCoord(input.footprintReachCap.maxReachInches).toFixed(2)}`
      : "none";
    const effHeight = getEffectiveSilhouetteHeight(
      profile,
      uState,
      input.ruleset.statusFlags
    );

    const key = [
      input.unitId,
      roundCoord(input.anchorPos.x).toFixed(2),
      roundCoord(input.anchorPos.y).toFixed(2),
      roundCoord(input.anchorZ).toFixed(2),
      `r${rotKey}`,
      `m${roundCoord(input.remainingMove).toFixed(2)}`,
      `ec${roundCoord(
        input.effectiveMoveCharacteristic ?? input.remainingMove
      ).toFixed(2)}`,
      input.moveKind,
      `f${profile.fly ? 1 : 0}`,
      `id${input.ignoreDifficultTerrain ? 1 : 0}`,
      `ic${input.ignoreClimbAndFall ? 1 : 0}`,
      `eb${input.enforceEnemyEngagementBuffer ? 1 : 0}`,
      `ex:${exemptKey}`,
      `az${(input.autoSnapZ ?? true) ? 1 : 0}`,
      `fc:${reachCapKey}`,
      `b:${formatBaseKey(profile.base)}`,
      `h:${roundCoord(effHeight).toFixed(2)}`,
      `s:${input.cellSizeOverride ?? "auto"}`,
      terrainSig,
      blockersSig,
    ].join("|");

    const cached = this.entries.get(key);
    if (cached) {
      this.cacheHits += 1;
      return { contour: cached, fromCache: true };
    }

    const built = buildDynamicMovementContour({
      ...input,
      key,
      localBlockers,
    });
    if (!built) return { contour: null, fromCache: false };

    if (this.entries.size >= MAX_MOVEMENT_CONTOUR_CACHE_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, built);
    this.builds += 1;
    return { contour: built, fromCache: false };
  }

  clear(): void {
    this.entries.clear();
  }
}
