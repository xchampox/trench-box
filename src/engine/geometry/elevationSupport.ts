import type {
  BaseShape,
  BoardConfig,
  DangerousTerrainEvent,
  GapJumpFallLandingSpec,
  LedgeDropProximity,
  MovementRulesConfig,
  Point2D,
  TerrainPiece,
} from "../types";
import {
  mmToInches,
  getBaseRadiiInches,
  localToWorld,
  worldToLocal,
  distance2D,
  baseSupportRadiusInWorldDir,
  sampleBasePerimeter,
  type UnitFootprint3D,
  FLUSH_CONTACT_MARGIN_IN,
  computeBaseOverlapMTV,
  type EnemyEngagementBufferSpec,
  type ResolveNonOverlappingInput,
  signedPolygonArea2,
  getPolygonEdgeOutwardNormal,
  transformPolygonToUnitCircleSpace,
  closestPointOnEllipseBoundaryLocal,
  areBaseAndPolygonOverlapping2D,
  measureBaseToPolygonGap2D,
  computeBasePolygonOverlapMTV,
  pointInPolygon,
  distanceToSegment,
  distanceToPolygonEdges,
  polygonCentroid,
  getCompoundGroupPieces,
  roundCoord,
  collectSegmentEdgeParamTs,
} from "./primitives";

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

/**
 * Returns true if `piece` is a structural barrier (wall, window sill, parapet, or
 * linear cover wall tagged `"non_standable"` / `"wall"`) on which a unit base may
 * NEVER rest at the end of a move, spawn, or deployment (though non-impassable
 * barriers may still be vaulted/crossed onto a walkable surface beyond).
 */
export function isNonStandableBarrierPiece(piece: TerrainPiece): boolean {
  if (piece.points.length < 3) return false;
  if (piece.tags.includes("smoke")) return false;
  if (piece.partRole === "breach") return false;
  if (
    piece.partRole === "wall" ||
    piece.partRole === "window" ||
    piece.partRole === "doorway"
  ) {
    return true;
  }
  if (piece.tags.includes("non_standable") || piece.tags.includes("wall")) {
    return true;
  }
  return false;
}

export function doesPieceSolidMassOverlapUnitZ(
  piece: TerrainPiece,
  zEnd: number,
  effHeight: number
): boolean {
  if (piece.tags.includes("smoke")) return false;
  const lowZ = piece.undersideZ ?? Number.NEGATIVE_INFINITY;
  const pieceTopZ =
    piece.floorZ < -1e-5
      ? Math.max(0, piece.blockingZ)
      : Math.max(piece.floorZ, piece.blockingZ);
  return pieceTopZ > zEnd + 0.05 && lowZ < zEnd + effHeight - 1e-4;
}

/**
 * Elevation-aware impassable/barrier check:
 * - Barriers or walls whose `blockingZ <= zEnd + 0.05` never block a unit standing or moving on
 *   an overhead walkable `floorZ` (e.g. `+2.95"` perimeter walls beneath a flush `+3.0"` bunker roof).
 * - Suspended lintels/overhangs (`undersideZ`) with clear headroom (`zEnd + effHeight <= undersideZ`) do not block underpasses.
 * - Ground-level impassable voids/chasms (`blockingZ <= 0`, no `undersideZ`) block at/below their rim without blocking overhead bridges.
 */
export function doesImpassableOrBarrierBlockAtZ(
  piece: TerrainPiece,
  zEnd: number,
  effHeight: number,
  impassableTag = "impassable"
): boolean {
  if (piece.points.length < 3 || piece.tags.includes("smoke")) return false;
  if (
    piece.undersideZ !== undefined &&
    zEnd + effHeight <= piece.undersideZ + 1e-4
  ) {
    return false;
  }
  if (doesPieceSolidMassOverlapUnitZ(piece, zEnd, effHeight)) {
    return true;
  }
  if (
    piece.tags.includes(impassableTag) &&
    !isNonStandableBarrierPiece(piece) &&
    piece.undersideZ === undefined
  ) {
    const pieceTopZ =
      piece.floorZ < -1e-5
        ? Math.max(0, piece.blockingZ)
        : Math.max(piece.floorZ, piece.blockingZ);
    return zEnd <= pieceTopZ + 0.02;
  }
  return false;
}

function collectSolidTerrainObstaclePolygons(
  zEnd: number,
  effHeight: number,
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
    if (piece.tags.includes("smoke")) continue;
    // Hollow suspended bridges/overhangs/lintels (`undersideZ`) with clear headroom above the unit do not block the underpass
    if (
      piece.undersideZ !== undefined &&
      zEnd + effHeight <= piece.undersideZ + 1e-4
    ) {
      continue;
    }
    if (piece.tags.includes(impassableTag)) {
      if (
        doesImpassableOrBarrierBlockAtZ(piece, zEnd, effHeight, impassableTag)
      ) {
        out.push(piece);
      }
      continue;
    }
    if (
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, zEnd, effHeight)
    ) {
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

    // Rulebook pp. 15, 18, 20: Unit-to-unit base footprints only block overlap when |z1 - z2| < 2.0"
    // (never colliding Z 0" underpass units with Z +3" overhead bridge/mezzanine units).
    const overlapsVertically = Math.abs(zEnd - b.z) < 2.0 - 1e-4;
    if (overlapsVertically || extraHorizBuffer > 0) {
      blockerConstraints.push({ blocker: b, extraHorizBuffer });
    }
  }

  const solidPolygons = collectSolidTerrainObstaclePolygons(
    zEnd,
    effHeight,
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
 * Returns walkable `floorZ` of the visually topmost standable (non-impassable,
 * non-barrier) terrain polygon containing `point`, or `0` if on open ground.
 */
export function getTerrainFloorAtPoint(
  point: Point2D,
  terrain: readonly TerrainPiece[],
  impassableTag = "impassable"
): number {
  for (let i = terrain.length - 1; i >= 0; i--) {
    const piece = terrain[i];
    if (piece.tags.includes("smoke")) continue;
    if (impassableTag && piece.tags.includes(impassableTag)) continue;
    if (isNonStandableBarrierPiece(piece)) continue;
    if (pointInPolygon(point, piece.points)) {
      return piece.floorZ;
    }
  }
  return 0;
}

/**
 * Returns all valid stacked walkable floor elevations (`floorZ`, sorted ascending)
 * at `point` that have sufficient vertical headroom clearance (`floorZ + effHeight <= undersideZ`)
 * beneath any overhead suspended bridge or upper deck.
 */
export function getStackedWalkableFloorsAtPoint(
  point: Point2D,
  effHeight: number,
  terrain: readonly TerrainPiece[],
  movementRules: MovementRulesConfig
): number[] {
  const impassableTag = movementRules.impassableTag || "impassable";
  const freeStep = movementRules.freeStepUpMaxInches;

  const containing: TerrainPiece[] = [];
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (pointInPolygon(point, piece.points)) {
      containing.push(piece);
    }
  }
  if (containing.length === 0) return [0];

  const rawCandidates: number[] = [];
  const zeroReplacedBySolidToEarth = containing.some((p) => {
    if (p.undersideZ !== undefined) return false;
    if (p.tags.includes("smoke")) return false;
    if (p.tags.includes(impassableTag) || isNonStandableBarrierPiece(p)) {
      return true;
    }
    return Math.abs(p.floorZ) > 1e-4;
  });
  if (!zeroReplacedBySolidToEarth) {
    rawCandidates.push(0);
  }

  for (const p of containing) {
    if (p.tags.includes(impassableTag) || isNonStandableBarrierPiece(p)) {
      continue;
    }
    rawCandidates.push(roundCoord(p.floorZ));
  }

  rawCandidates.sort((a, b) => a - b);
  const uniqueCandidates: number[] = [];
  for (const z of rawCandidates) {
    if (
      uniqueCandidates.length === 0 ||
      Math.abs(z - uniqueCandidates[uniqueCandidates.length - 1]) > 0.05
    ) {
      uniqueCandidates.push(z);
    }
  }

  const validFloors: number[] = [];
  for (const fz of uniqueCandidates) {
    let blockedByCeilingOrMass = false;
    for (const above of containing) {
      if (above.tags.includes("smoke")) continue;
      const aboveTop =
        above.floorZ < -1e-5
          ? Math.max(0, above.blockingZ)
          : Math.max(above.floorZ, above.blockingZ);

      if (above.undersideZ !== undefined) {
        const isStandingSurfaceItself =
          !above.tags.includes(impassableTag) &&
          !isNonStandableBarrierPiece(above) &&
          Math.abs(above.floorZ - fz) <= 0.05;
        if (isStandingSurfaceItself) continue;

        if (
          fz + effHeight > above.undersideZ + 1e-4 &&
          fz < aboveTop - 1e-4
        ) {
          blockedByCeilingOrMass = true;
          break;
        }
      } else {
        if (
          above.tags.includes(impassableTag) ||
          isNonStandableBarrierPiece(above)
        ) {
          if (aboveTop > fz + 0.05) {
            blockedByCeilingOrMass = true;
            break;
          }
        } else if (above.floorZ > fz + freeStep + 1e-4) {
          blockedByCeilingOrMass = true;
          break;
        }
      }
    }
    if (!blockedByCeilingOrMass) {
      validFloors.push(fz);
    }
  }

  return validFloors;
}

/**
 * Returns the highest overhanging suspended deck (`piece.undersideZ !== undefined`)
 * directly above a unit standing at `(pos, unitZ)` (`unitZ < piece.floorZ`), or `null`.
 */
export function isUnitUnderOverhangingDeck(
  pos: Point2D,
  unitZ: number,
  terrain: readonly TerrainPiece[]
): TerrainPiece | null {
  let highestDeck: TerrainPiece | null = null;
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (piece.undersideZ === undefined) continue;
    if (isNonStandableBarrierPiece(piece)) continue;
    if (unitZ >= piece.floorZ - 0.1) continue;
    if (!pointInPolygon(pos, piece.points)) continue;
    if (!highestDeck || piece.floorZ > highestDeck.floorZ) {
      highestDeck = piece;
    }
  }
  return highestDeck;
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
 * Computes the area overlap fraction `[0..1]` of a base footprint with the 2D union
 * of multiple polygons (used for unified compound terrain `"on or in the terrain piece"` checks).
 */
export function computeBasePolygonUnionOverlapRatio(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  polygons: readonly (readonly Point2D[])[]
): number {
  const valid = polygons.filter((p) => p.length >= 3);
  if (valid.length === 0) return 0;
  if (valid.length === 1) {
    return computeBasePolygonOverlapRatio(footprint, valid[0]);
  }
  const { rx, ry } = getBaseRadiiInches(footprint.base);
  if (rx <= 0 || ry <= 0) return 0;

  const tildePolys = valid.map((poly) =>
    transformPolygonToUnitCircleSpace(
      poly,
      footprint.center,
      footprint.rot,
      rx,
      ry
    )
  );

  const slices = 48;
  let totalChordLen = 0;
  let coveredLen = 0;

  for (let k = 0; k < slices; k++) {
    const v = -1 + (2 * k + 1) / slices;
    const halfW = Math.sqrt(Math.max(0, 1 - v * v));
    if (halfW <= 1e-7) continue;
    totalChordLen += 2 * halfW;

    const breaks: number[] = [-halfW, halfW];
    for (const pts of tildePolys) {
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p1 = pts[j];
        const p2 = pts[i];
        if (p1.y > v !== p2.y > v) {
          const uCross = p1.x + ((v - p1.y) * (p2.x - p1.x)) / (p2.y - p1.y);
          if (uCross > -halfW + 1e-7 && uCross < halfW - 1e-7) {
            breaks.push(uCross);
          }
        }
      }
    }
    breaks.sort((a, b) => a - b);
    for (let b = 0; b < breaks.length - 1; b++) {
      const du = breaks[b + 1] - breaks[b];
      if (du <= 1e-7) continue;
      const mid = { x: (breaks[b] + breaks[b + 1]) * 0.5, y: v };
      if (tildePolys.some((pts) => pointInPolygon(mid, pts))) {
        coveredLen += du;
      }
    }
  }

  for (let k = 0; k < slices; k++) {
    const u = -1 + (2 * k + 1) / slices;
    const halfH = Math.sqrt(Math.max(0, 1 - u * u));
    if (halfH <= 1e-7) continue;
    totalChordLen += 2 * halfH;

    const breaks: number[] = [-halfH, halfH];
    for (const pts of tildePolys) {
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p1 = pts[j];
        const p2 = pts[i];
        if (p1.x > u !== p2.x > u) {
          const vCross = p1.y + ((u - p1.x) * (p2.y - p1.y)) / (p2.x - p1.x);
          if (vCross > -halfH + 1e-7 && vCross < halfH - 1e-7) {
            breaks.push(vCross);
          }
        }
      }
    }
    breaks.sort((a, b) => a - b);
    for (let b = 0; b < breaks.length - 1; b++) {
      const dv = breaks[b + 1] - breaks[b];
      if (dv <= 1e-7) continue;
      const mid = { x: u, y: (breaks[b] + breaks[b + 1]) * 0.5 };
      if (tildePolys.some((pts) => pointInPolygon(mid, pts))) {
        coveredLen += dv;
      }
    }
  }

  return totalChordLen > 1e-9
    ? Math.max(0, Math.min(1, coveredLen / totalChordLen))
    : 0;
}

/**
 * Evaluates whether a model is `"on or in"` a standalone or compound terrain piece
 * (`> 50%` base area inside the unified compound footprint or standing on one of its decks).
 */
export function isBaseOnOrInUnifiedTerrain(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  unitZ: number,
  terrainIdOrCompoundId: string,
  terrain: readonly TerrainPiece[],
  minOverlapRatio = 0.5
): boolean {
  const group = getCompoundGroupPieces(terrainIdOrCompoundId, terrain);
  if (group.length === 0) return false;
  const maxTopZ = Math.max(
    ...group.map((p) => Math.max(p.floorZ, p.blockingZ))
  );
  const minFloorZ = Math.min(...group.map((p) => p.floorZ));
  if (unitZ < minFloorZ - 0.25 || unitZ > maxTopZ + 0.25) return false;
  const walkableParts = group.filter((p) => !isNonStandableBarrierPiece(p));
  const unionPolys = (walkableParts.length > 0 ? walkableParts : group).map(
    (p) => p.points
  );
  return (
    computeBasePolygonUnionOverlapRatio(footprint, unionPolys) >
    minOverlapRatio + 1e-6
  );
}

function normalizePolygonCCW(raw: readonly Point2D[]): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of raw) {
    if (
      cleaned.length === 0 ||
      distance2D(cleaned[cleaned.length - 1], pt) > 1e-5
    ) {
      cleaned.push({ x: pt.x, y: pt.y });
    }
  }
  if (
    cleaned.length >= 2 &&
    distance2D(cleaned[0], cleaned[cleaned.length - 1]) <= 1e-5
  ) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return [];
  const area2 = signedPolygonArea2(cleaned);
  if (Math.abs(area2) <= 1e-7) return [];
  if (area2 < 0) cleaned.reverse();
  return cleaned;
}

function simplifyCollinearClosedLoop(loop: readonly Point2D[]): Point2D[] {
  if (loop.length <= 3) return loop.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
  const pts = loop.map((p) => ({ x: p.x, y: p.y }));
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const cur = pts[i];
      const next = pts[(i + 1) % pts.length];
      const dx1 = cur.x - prev.x;
      const dy1 = cur.y - prev.y;
      const dx2 = next.x - cur.x;
      const dy2 = next.y - cur.y;
      const len1 = Math.hypot(dx1, dy1);
      const len2 = Math.hypot(dx2, dy2);
      if (len1 <= 1e-5 || len2 <= 1e-5) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (len1 * len2);
      const dot = (dx1 * dx2 + dy1 * dy2) / (len1 * len2);
      if (cross <= 1e-4 && dot > 0) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
}

function segmentsProperlyIntersect2D(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): boolean {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= 1e-9) return false;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  return t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4;
}

function isPolygonContainedInOther(
  inner: readonly Point2D[],
  outer: readonly Point2D[]
): boolean {
  const n = inner.length;
  for (let i = 0; i < n; i++) {
    const a = inner[i];
    const b = inner[(i + 1) % n];
    if (
      !pointInPolygon(a, outer as Point2D[]) &&
      distanceToPolygonEdges(a, outer as Point2D[]) > 1e-3
    ) {
      return false;
    }
    const mid: Point2D = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    if (
      !pointInPolygon(mid, outer as Point2D[]) &&
      distanceToPolygonEdges(mid, outer as Point2D[]) > 1e-3
    ) {
      return false;
    }
    // Check slightly inward point (CCW inward normal is (-dy, dx))
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      const probeIn: Point2D = {
        x: mid.x + (-dy / len) * 2e-3,
        y: mid.y + (dx / len) * 2e-3,
      };
      if (
        !pointInPolygon(probeIn, outer as Point2D[]) &&
        distanceToPolygonEdges(probeIn, outer as Point2D[]) > 1e-3
      ) {
        return false;
      }
    }
    for (let j = 0; j < outer.length; j++) {
      if (
        segmentsProperlyIntersect2D(
          a,
          b,
          outer[j],
          outer[(j + 1) % outer.length]
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Computes exact outer boundary polygon contour(s) of the 2D union of one or more
 * simple polygons (e.g. an L-shaped compound ruin footprint + overhanging slabs).
 * Strips internal seams and fully-contained interior slabs so perimeter rendering
 * matches the exact union footprint without bounding-circle over-approximation.
 */
export function computePolygonUnionBoundaries(
  polygons: ReadonlyArray<readonly Point2D[]>
): Point2D[][] {
  const normalized: Point2D[][] = [];
  for (const poly of polygons) {
    const ccw = normalizePolygonCCW(poly);
    if (ccw.length >= 3) normalized.push(ccw);
  }
  if (normalized.length === 0) return [];
  if (normalized.length === 1) {
    return [simplifyCollinearClosedLoop(normalized[0])];
  }

  // Drop polygons completely contained inside another polygon (keeps larger outer footprints cleanly)
  const areas = normalized.map((p) => Math.abs(signedPolygonArea2(p)) * 0.5);
  const kept: Point2D[][] = [];
  for (let i = 0; i < normalized.length; i++) {
    let contained = false;
    for (let j = 0; j < normalized.length; j++) {
      if (i === j) continue;
      if (areas[j] + 1e-4 < areas[i]) continue;
      if (Math.abs(areas[j] - areas[i]) <= 1e-4 && j > i) continue;
      if (isPolygonContainedInOther(normalized[i], normalized[j])) {
        contained = true;
        break;
      }
    }
    if (!contained) kept.push(normalized[i]);
  }

  if (kept.length === 0) {
    return [simplifyCollinearClosedLoop(normalized[0])];
  }
  if (kept.length === 1) {
    return [simplifyCollinearClosedLoop(kept[0])];
  }

  // Split every edge against all other polygons and retain only true exterior boundary sub-segments
  interface DirectedSeg {
    from: Point2D;
    to: Point2D;
    used: boolean;
  }
  const outerSegs: DirectedSeg[] = [];

  for (let i = 0; i < kept.length; i++) {
    const poly = kept[i];
    for (let eIdx = 0; eIdx < poly.length; eIdx++) {
      const a = poly[eIdx];
      const b = poly[(eIdx + 1) % poly.length];
      const segDx = b.x - a.x;
      const segDy = b.y - a.y;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen <= 1e-5) continue;

      const ts: number[] = [0, 1];
      for (let j = 0; j < kept.length; j++) {
        if (j === i) continue;
        const other = kept[j];
        for (let oe = 0; oe < other.length; oe++) {
          collectSegmentEdgeParamTs(
            a,
            b,
            other[oe],
            other[(oe + 1) % other.length],
            ts
          );
        }
        // Also project collinear vertices of `other` lying on segment AB
        for (const v of other) {
          const vx = v.x - a.x;
          const vy = v.y - a.y;
          const proj = (vx * segDx + vy * segDy) / (segLen * segLen);
          if (proj > 1e-5 && proj < 1 - 1e-5) {
            const perp = Math.abs(vx * segDy - vy * segDx) / segLen;
            if (perp <= 1e-3) {
              ts.push(proj);
            }
          }
        }
      }

      ts.sort((u, v) => u - v);
      const uniqueTs: number[] = [ts[0]];
      for (let k = 1; k < ts.length; k++) {
        if (ts[k] - uniqueTs[uniqueTs.length - 1] > 1e-5) {
          uniqueTs.push(ts[k]);
        }
      }

      for (let k = 0; k + 1 < uniqueTs.length; k++) {
        const t0 = uniqueTs[k];
        const t1 = uniqueTs[k + 1];
        const p: Point2D = {
          x: a.x + segDx * t0,
          y: a.y + segDy * t0,
        };
        const q: Point2D = {
          x: a.x + segDx * t1,
          y: a.y + segDy * t1,
        };
        const subLen = distance2D(p, q);
        if (subLen <= 1e-4) continue;

        const mid: Point2D = { x: (p.x + q.x) * 0.5, y: (p.y + q.y) * 0.5 };
        // CCW outward normal is to the right of directed edge (p -> q)
        const nx = (q.y - p.y) / subLen;
        const ny = -(q.x - p.x) / subLen;
        const probeOut: Point2D = {
          x: mid.x + nx * 2e-3,
          y: mid.y + ny * 2e-3,
        };

        let outsideAll = true;
        for (let m = 0; m < kept.length; m++) {
          if (pointInPolygon(probeOut, kept[m])) {
            outsideAll = false;
            break;
          }
        }
        if (!outsideAll) continue;

        // Deduplicate identical directed outer sub-segments
        const isDup = outerSegs.some(
          (s) =>
            distance2D(s.from, p) <= 1.5e-3 && distance2D(s.to, q) <= 1.5e-3
        );
        if (!isDup) {
          outerSegs.push({ from: p, to: q, used: false });
        }
      }
    }
  }

  // Chain directed outer segments into closed loops
  const loops: Point2D[][] = [];
  const SNAP_TOL = 2.5e-3;

  for (let startIdx = 0; startIdx < outerSegs.length; startIdx++) {
    if (outerSegs[startIdx].used) continue;
    outerSegs[startIdx].used = true;
    const chain: Point2D[] = [outerSegs[startIdx].from];
    let cur = outerSegs[startIdx].to;
    let prev = outerSegs[startIdx].from;

    let guard = 0;
    while (guard < outerSegs.length + 4) {
      guard += 1;
      if (distance2D(cur, chain[0]) <= SNAP_TOL && chain.length >= 3) {
        break;
      }
      chain.push(cur);

      const inAngle = Math.atan2(cur.y - prev.y, cur.x - prev.x);
      let bestIdx = -1;
      let bestTurn = Number.POSITIVE_INFINITY;
      let bestSnapDist = Number.POSITIVE_INFINITY;

      for (let j = 0; j < outerSegs.length; j++) {
        if (outerSegs[j].used) continue;
        const sd = distance2D(outerSegs[j].from, cur);
        if (sd > SNAP_TOL) continue;
        const outAngle = Math.atan2(
          outerSegs[j].to.y - outerSegs[j].from.y,
          outerSegs[j].to.x - outerSegs[j].from.x
        );
        // Prefer rightmost (most exterior) continuation at pinch vertices
        let turn = outAngle - inAngle;
        while (turn <= -Math.PI) turn += Math.PI * 2;
        while (turn > Math.PI) turn -= Math.PI * 2;
        if (
          bestIdx < 0 ||
          turn < bestTurn - 1e-4 ||
          (Math.abs(turn - bestTurn) <= 1e-4 && sd < bestSnapDist)
        ) {
          bestIdx = j;
          bestTurn = turn;
          bestSnapDist = sd;
        }
      }

      if (bestIdx < 0) break;
      outerSegs[bestIdx].used = true;
      prev = cur;
      cur = outerSegs[bestIdx].to;
    }

    if (chain.length >= 3 && Math.abs(signedPolygonArea2(chain)) > 1e-4) {
      loops.push(simplifyCollinearClosedLoop(chain));
    }
  }

  return loops.length > 0
    ? loops
    : kept.map((p) => simplifyCollinearClosedLoop(p));
}

/**
 * Extracts polygon-true outer perimeter contour(s) for a standalone or compound
 * terrain group (`compoundId` / `objectiveId`) using the exact same walkable/footprint
 * polygons evaluated by `isBaseOnOrInUnifiedTerrain` for `> 50%` Objective control.
 */
export function extractUnifiedTerrainOutlinePolygons(
  terrainIdOrCompoundId: string,
  terrain: readonly TerrainPiece[]
): Point2D[][] {
  const group = getCompoundGroupPieces(terrainIdOrCompoundId, terrain);
  if (group.length === 0) return [];
  const walkableParts = group.filter((p) => !isNonStandableBarrierPiece(p));
  const sourceParts = walkableParts.length > 0 ? walkableParts : group;
  return computePolygonUnionBoundaries(sourceParts.map((p) => p.points));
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
    if (surfPiece && isNonStandableBarrierPiece(surfPiece)) {
      return false;
    }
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
  // (ignoring overhead suspended decks `undersideZ` that float above `zEnd`)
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
    if (
      isNonStandableBarrierPiece(piece) &&
      !doesPieceSolidMassOverlapUnitZ(piece, zEnd, 1.5)
    ) {
      continue;
    }
    if (
      piece.undersideZ !== undefined &&
      piece.floorZ > zEnd + freeStep + 1e-5 &&
      piece.undersideZ >= zEnd + 0.25
    ) {
      continue;
    }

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
        const cand = activeOnCol[pIdx];
        if (
          cand.piece.undersideZ !== undefined &&
          isSurfaceSupporting(cand.piece, cand.floorZ) &&
          pointInPolygon({ x: u, y: vMid }, cand.tildePoints)
        ) {
          surfPiece = cand.piece;
          surfZ = cand.floorZ;
          break;
        }
      }
      if (!surfPiece) {
        for (let pIdx = activeOnCol.length - 1; pIdx >= 0; pIdx--) {
          if (pointInPolygon({ x: u, y: vMid }, activeOnCol[pIdx].tildePoints)) {
            surfPiece = activeOnCol[pIdx].piece;
            surfZ = activeOnCol[pIdx].floorZ;
            break;
          }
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
  /** Optional desired elevation layer when `candidate` sits under/on stacked walkable floors (`undersideZ`). */
  preferredTargetZ?: number | null;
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
    preferredTargetZ = null,
  } = input;

  // When explicitly targeting a lower underpass elevation (`preferredTargetZ`), ignore suspended
  // overhead decks/parapets whose `undersideZ` clears `[preferredTargetZ, preferredTargetZ + effHeight]`.
  const rawTerrain = terrain;
  const terrainForLayer =
    preferredTargetZ !== null && preferredTargetZ !== undefined
      ? rawTerrain.filter(
          (p) =>
            !(
              p.undersideZ !== undefined &&
              preferredTargetZ + effHeight <= p.undersideZ + 1e-4
            )
        )
      : rawTerrain;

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
      terrain: terrainForLayer,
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
        terrain: terrainForLayer,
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

  const getFloorAt = (pt: Point2D): number =>
    getTerrainFloorAtPoint(pt, terrainForLayer, impassableTag);

  let targetZ = getFloorAt(candidate);
  const rel0 = relaxAtZ(candidate, targetZ);
  let pos0 = rel0.pos;
  let clear0 = rel0.clear;
  let pushedByBuffer = rel0.pushedByBuffer;
  const postRelaxZ = getFloorAt(pos0);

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

  if (bypassLedgeBalance || terrainForLayer.length === 0) {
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
      terrainForLayer,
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
      terrainForLayer,
      movementRules
    );
    const isValidSunkenFit = (pt: Point2D): boolean => {
      const zPt = getFloorAt(pt);
      if (zPt >= -1e-5 || Math.abs(zPt - targetZ) > freeStep + 1e-5) {
        return false;
      }
      if (!isPositionClearAtZ(pt, zPt)) return false;
      const sup = computeBaseSupportAtElevation(
        pt,
        rot,
        base,
        zPt,
        terrainForLayer,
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
      const zFit = getFloorAt(bestSunkenFit);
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
      const seedZ = getFloorAt(parapetPt);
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
    terrainForLayer,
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
    const zPt = getFloorAt(pt);
    if (zPt < -1e-5) return false;
    if (Math.abs(zPt - targetZ) > freeStep + 1e-5) return false;
    if (!isPositionClearAtZ(pt, zPt)) return false;
    const sup = computeBaseSupportAtElevation(
      pt,
      rot,
      base,
      zPt,
      terrainForLayer,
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
      terrainForLayer,
      movementRules
    );
    if (isValidBalancedPerch(walkCur)) {
      const clamped = bisectToTightestLedge(walkCur);
      const zClamped = getFloorAt(clamped);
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
    const zClamped = getFloorAt(clamped);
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
  const hostPiece = getTopmostTerrainAtPoint(pos0, terrainForLayer, {
    ignoreTag: impassableTag,
  });
  if (hostPiece && !isNonStandableBarrierPiece(hostPiece)) {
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
    const zClamped = getFloorAt(bestValidAnchor);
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
  for (let i = terrainForLayer.length - 1; i >= 0; i--) {
    const piece = terrainForLayer[i];
    if (piece.tags.includes(impassableTag) || isNonStandableBarrierPiece(piece)) {
      continue;
    }
    if (piece.floorZ >= targetZ - freeStep - 1e-5) continue;
    if (pointInPolygon(candidate, piece.points)) {
      lowerZ = piece.floorZ;
      break;
    }
  }

  const dropped = relaxAtZ(candidate, lowerZ);
  const finalZ = Math.min(
    targetZ - freeStep - 0.01,
    getFloorAt(dropped.pos)
  );
  const resolvedZ =
    finalZ <= targetZ - freeStep ? getFloorAt(dropped.pos) : lowerZ;

  return {
    pos: { x: roundCoord(dropped.pos.x), y: roundCoord(dropped.pos.y) },
    z: roundCoord(resolvedZ),
    pushedByBuffer: dropped.pushedByBuffer,
    clampedToLedge: false,
    droppedFromThinLedge: true,
  };
}

export function extractDangerousTerrainRiders(piece: TerrainPiece): {
  hasFire: boolean;
  hasGas: boolean;
  hasShrapnel: boolean;
} {
  return {
    hasFire:
      piece.tags.includes("dangerous_fire") || piece.tags.includes("fire"),
    hasGas: piece.tags.includes("dangerous_gas") || piece.tags.includes("gas"),
    hasShrapnel:
      piece.tags.includes("dangerous_shrapnel") ||
      piece.tags.includes("shrapnel"),
  };
}

/**
 * Checks whether a unit currently standing at `(pos, z)` has `> 50%` base footprint
 * overlap inside any `DANGEROUS` terrain piece at compatible elevation (used for
 * Rulebook p. 25 Start-of-Activation Dangerous Terrain checks).
 */
export function detectDangerousTerrainAtPosition(input: {
  pos: Point2D;
  z: number;
  rot: number;
  base: BaseShape;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
}): DangerousTerrainEvent | null {
  const { pos, z, rot, base, terrain, movementRules } = input;
  const impassableTag = movementRules.impassableTag || "impassable";
  const dangerousTag = movementRules.dangerousTag || "dangerous";
  const minOverlap = movementRules.areaTerrainMinOverlapRatio ?? 0.5;
  const footprint = { center: pos, rot, base };

  for (let i = terrain.length - 1; i >= 0; i--) {
    const piece = terrain[i];
    if (piece.points.length < 3 || piece.tags.includes(impassableTag)) continue;
    if (!piece.tags.includes(dangerousTag)) continue;
    if (Math.abs(piece.floorZ - z) > movementRules.freeStepUpMaxInches + 1e-4) {
      continue;
    }
    if (isBaseInAreaTerrain(footprint, piece.points, minOverlap)) {
      const riders = extractDangerousTerrainRiders(piece);
      return {
        terrainId: piece.id,
        terrainLabel: piece.compoundLabel
          ? `${piece.compoundLabel} (${piece.label})`
          : piece.label,
        entryPos: { x: roundCoord(pos.x), y: roundCoord(pos.y) },
        entryZ: roundCoord(z),
        spentInchesAtEntry: 0,
        ...riders,
      };
    }
  }
  return null;
}

/**
 * Solves the lowest/first valid flat walkable surface directly beneath an elevated
 * ledge edge `(edgePoint, outwardDir, upperZ)`, keeping the fallen base clear of
 * walls, impassable terrain, board edges, and unit blockers.
 */
export function solveFlatSurfaceBelowLedgeEdge(input: {
  edgePoint: Point2D;
  outwardDir: Point2D;
  upperZ: number;
  rot: number;
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
}): GapJumpFallLandingSpec {
  const {
    edgePoint,
    outwardDir,
    upperZ,
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers = [],
    board,
  } = input;
  const impassableTag = movementRules.impassableTag || "impassable";
  const dLen = Math.hypot(outwardDir.x, outwardDir.y);
  const uDir =
    dLen > 1e-6
      ? { x: outwardDir.x / dLen, y: outwardDir.y / dLen }
      : { x: 0, y: -1 };
  const dirRadius = baseSupportRadiusInWorldDir(rot, base, uDir);
  const probeCenter: Point2D = {
    x: edgePoint.x + uDir.x * (dirRadius + FLUSH_CONTACT_MARGIN_IN + 0.04),
    y: edgePoint.y + uDir.y * (dirRadius + FLUSH_CONTACT_MARGIN_IN + 0.04),
  };

  // Filter out terrain decks at or above `upperZ - 0.05"` so the fallen base lands BELOW the ledge
  const lowerTerrain = terrain.filter(
    (p) =>
      p.tags.includes(impassableTag) ||
      p.floorZ < upperZ - 0.05
  );
  const rawBelowZ = getTerrainFloorAtPoint(
    probeCenter,
    lowerTerrain,
    impassableTag
  );
  const targetBelowZ = rawBelowZ < upperZ - 1e-4 ? rawBelowZ : 0;

  const landed = resolveLandingPosition3D({
    candidate: probeCenter,
    rot,
    base,
    effHeight,
    terrain: lowerTerrain,
    movementRules,
    blockers,
    board,
    approachFrom: edgePoint,
  });

  const finalZ =
    landed.z < upperZ - 1e-4 ? landed.z : roundCoord(Math.min(0, targetBelowZ));
  const finalPos =
    landed.z < upperZ - 1e-4
      ? { x: roundCoord(landed.pos.x), y: roundCoord(landed.pos.y) }
      : (() => {
          const rel = resolveNonOverlappingPosition({
            candidate: probeCenter,
            rot,
            base,
            zEnd: finalZ,
            effHeight,
            blockers,
            board,
            approachFrom: edgePoint,
            terrain: lowerTerrain,
            movementRules,
          });
          return { x: roundCoord(rel.x), y: roundCoord(rel.y) };
        })();

  const dropInches = roundCoord(Math.max(0, upperZ - finalZ));
  const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
  const bonusInjuryDice =
    dropInches >= movementRules.fallMinDropInches - 1e-6
      ? Math.floor((dropInches + 1e-6) / bonusDiv)
      : 0;

  return {
    pos: finalPos,
    z: finalZ,
    dropInches,
    bonusInjuryDice,
  };
}

/**
 * Rulebook p. 23 Ledge Knockdown Drop-Off Detector:
 * Checks whether a model standing at `(unitPos, z)` is within `thresholdInches` (default `1.0"`)
 * of an open ledge drop-off (`outsideFloorZ < unitZ - freeStepUpMaxInches`), ignoring co-elevated
 * connected decks/bridges and blocking falls across ANY solid wall segment whose absolute
 * `blockingZ >= unitZ + 1.5"` (or `floorZ >= unitZ + 1.5"`), regardless of `"climbable"` vs `"impassable"`.
 */
export function detectLedgeDropOffProximity(input: {
  unitPos: { x: number; y: number; z: number; rot: number };
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  thresholdInches?: number;
}): LedgeDropProximity | null {
  const {
    unitPos,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers = [],
    board,
  } = input;
  const threshold =
    input.thresholdInches ?? movementRules.ledgeFallProximityInches ?? 1.0;
  const impassableTag = movementRules.impassableTag || "impassable";
  const freeStep = movementRules.freeStepUpMaxInches;
  const unitZ = unitPos.z;
  const center = { x: unitPos.x, y: unitPos.y };
  const footprint = { center, rot: unitPos.rot, base };

  const isEdgeSampleBlockedByTallWall = (
    q: Point2D,
    outDir: Point2D
  ): boolean => {
    const wallMinTopZ = unitZ + 1.5 - 1e-4;
    const pIn = { x: q.x - outDir.x * 0.12, y: q.y - outDir.y * 0.12 };
    const pOut1 = { x: q.x + outDir.x * 0.08, y: q.y + outDir.y * 0.08 };
    const pOut2 = { x: q.x + outDir.x * 0.28, y: q.y + outDir.y * 0.28 };

    for (const w of terrain) {
      if (w.points.length < 3) continue;
      if (w.tags.includes("smoke")) continue;
      if (w.blockingZ < wallMinTopZ && w.floorZ < wallMinTopZ) continue;
      if (w.undersideZ !== undefined && w.undersideZ >= unitZ + 1.0) continue;
      if (
        pointInPolygon(pIn, w.points) ||
        pointInPolygon(q, w.points) ||
        pointInPolygon(pOut1, w.points) ||
        pointInPolygon(pOut2, w.points)
      ) {
        return true;
      }
      const ts: number[] = [];
      for (let i = 0; i < w.points.length; i++) {
        collectSegmentEdgeParamTs(
          pIn,
          pOut2,
          w.points[i],
          w.points[(i + 1) % w.points.length],
          ts
        );
        if (ts.length > 0) return true;
      }
    }
    return false;
  };

  let bestGap = Number.POSITIVE_INFINITY;
  let bestDrop = 0;
  let bestEdgePt = null as Point2D | null;
  let bestOutDir: Point2D = { x: 0, y: -1 };
  let bestPiece = null as TerrainPiece | null;

  const projectOnSeg = (p: Point2D, a: Point2D, b: Point2D): Point2D => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-12) return { x: a.x, y: a.y };
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    return { x: a.x + dx * t, y: a.y + dy * t };
  };

  const evaluateCandidateEdgePoint = (
    q: Point2D,
    outDir: Point2D,
    sourcePiece: TerrainPiece
  ) => {
    const gap = measurePointToBaseFootprintDistance2D(q, footprint);
    if (gap > threshold + 1e-4) return;

    const qOut = { x: q.x + outDir.x * 0.15, y: q.y + outDir.y * 0.15 };
    if (
      board &&
      (qOut.x < 0.05 ||
        qOut.x > board.width - 0.05 ||
        qOut.y < 0.05 ||
        qOut.y > board.height - 0.05)
    ) {
      return;
    }

    const rawTopOut = getTopmostTerrainAtPoint(qOut, terrain);
    if (
      rawTopOut &&
      rawTopOut.tags.includes(impassableTag) &&
      (rawTopOut.undersideZ === undefined ||
        rawTopOut.undersideZ < unitZ + 1.0) &&
      (rawTopOut.blockingZ >= unitZ + 1.5 - 1e-4 ||
        rawTopOut.floorZ >= unitZ - freeStep - 1e-4)
    ) {
      return;
    }

    const outsideFloorZ = getTerrainFloorAtPoint(qOut, terrain, impassableTag);
    const drop = unitZ - outsideFloorZ;
    if (drop <= freeStep + 1e-4) return;

    if (isEdgeSampleBlockedByTallWall(q, outDir)) return;

    if (
      gap < bestGap - 1e-4 ||
      (Math.abs(gap - bestGap) <= 1e-4 && drop > bestDrop)
    ) {
      bestGap = gap;
      bestDrop = drop;
      bestEdgePt = q;
      bestOutDir = outDir;
      bestPiece = sourcePiece;
    }
  };

  // 1. Elevated decks supporting the standing model (`floorZ ~ unitZ > 0`)
  if (unitZ > 1e-4) {
    const deckPieces = terrain.filter(
      (p) =>
        p.points.length >= 3 &&
        !p.tags.includes(impassableTag) &&
        Math.abs(p.floorZ - unitZ) <= 0.15 &&
        computeBasePolygonOverlapRatio(footprint, p.points) > 1e-4
    );

    for (const piece of deckPieces) {
      const pts = piece.points;
      const isCCW = signedPolygonArea2(pts) >= 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const segLen = distance2D(a, b);
        if (segLen <= 1e-6) continue;
        const outDir = getPolygonEdgeOutwardNormal(a, b, isCCW);

        evaluateCandidateEdgePoint(projectOnSeg(center, a, b), outDir, piece);
        const steps = Math.max(2, Math.ceil(segLen / 0.2));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          // Nudge endpoints slightly inward from corners so corner normals don't hit adjacent walls falsely
          const tClamped = Math.max(0.02, Math.min(0.98, t));
          evaluateCandidateEdgePoint(
            { x: a.x + (b.x - a.x) * tClamped, y: a.y + (b.y - a.y) * tClamped },
            outDir,
            piece
          );
        }
      }
    }
  }

  // 2. Sunken pits/deep trenches adjacent to the standing model (`cavity.floorZ < unitZ - freeStep`)
  const sunkenCavities = terrain.filter(
    (p) =>
      p.points.length >= 3 &&
      !p.tags.includes(impassableTag) &&
      p.floorZ < unitZ - freeStep - 1e-4 &&
      measureBaseToPolygonGap2D(footprint, p.points) <= threshold + 1e-4
  );
  for (const cavity of sunkenCavities) {
    const pts = cavity.points;
    const isCCW = signedPolygonArea2(pts) >= 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const segLen = distance2D(a, b);
      if (segLen <= 1e-6) continue;
      const extNormal = getPolygonEdgeOutwardNormal(a, b, isCCW);
      const intoCavityDir = { x: -extNormal.x, y: -extNormal.y };

      evaluateCandidateEdgePoint(projectOnSeg(center, a, b), intoCavityDir, cavity);
      const steps = Math.max(2, Math.ceil(segLen / 0.2));
      for (let s = 0; s <= steps; s++) {
        const tClamped = Math.max(0.02, Math.min(0.98, s / steps));
        evaluateCandidateEdgePoint(
          { x: a.x + (b.x - a.x) * tClamped, y: a.y + (b.y - a.y) * tClamped },
          intoCavityDir,
          cavity
        );
      }
    }
  }

  if (!bestEdgePt || !bestPiece) {
    return null;
  }

  const landing = solveFlatSurfaceBelowLedgeEdge({
    edgePoint: bestEdgePt,
    outwardDir: bestOutDir,
    upperZ: unitZ,
    rot: unitPos.rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers,
    board,
  });

  if (landing.dropInches <= freeStep + 1e-4) {
    return null;
  }

  const chosenPiece: TerrainPiece = bestPiece;
  return {
    withinThreshold: true,
    gapToLedgeInches: roundCoord(bestGap),
    ledgeEdgePoint: { x: roundCoord(bestEdgePt.x), y: roundCoord(bestEdgePt.y) },
    outwardNormal: bestOutDir,
    fromZ: roundCoord(unitZ),
    fromTerrainId: chosenPiece.id,
    fromTerrainLabel: chosenPiece.compoundLabel ?? chosenPiece.label,
    fallLandingPos: landing.pos,
    fallLandingZ: landing.z,
    dropInches: landing.dropInches,
    bonusInjuryDice: landing.bonusInjuryDice,
  };
}
