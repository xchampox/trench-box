import {
  distance2D,
  distanceToPolygonEdges,
  getBaseRadiiInches,
  isUnitNonBlocking,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../geometry";
import type { Point2D, TerrainPiece } from "../types";
import {
  type CanvasRenderContext,
  formatSignedInches,
  isFloorElevationPillCandidate,
  arePolygonsTouchingOrAdjacent,
  type ScreenBadgeBox,
  polygonUnsignedArea,
} from "./canvasTypes";

interface CachedTerrainLookup {
  breachesByCompound: Map<string, TerrainPiece[]>;
  trenchChannels: TerrainPiece[];
}

const terrainLookupCache = new WeakMap<
  readonly TerrainPiece[],
  CachedTerrainLookup
>();

export function getCachedTerrainLookup(
  allTerrain: readonly TerrainPiece[]
): CachedTerrainLookup {
  let cached = terrainLookupCache.get(allTerrain);
  if (cached) return cached;
  const breachesByCompound = new Map<string, TerrainPiece[]>();
  const trenchChannels: TerrainPiece[] = [];
  for (const p of allTerrain) {
    if (
      p.compoundId &&
      (p.partRole === "breach" || p.tags.includes("aperture_breach_both"))
    ) {
      let arr = breachesByCompound.get(p.compoundId);
      if (!arr) {
        arr = [];
        breachesByCompound.set(p.compoundId, arr);
      }
      arr.push(p);
    }
    if (p.points.length >= 3 && isTrenchChannelPiece(p)) {
      trenchChannels.push(p);
    }
  }
  cached = { breachesByCompound, trenchChannels };
  terrainLookupCache.set(allTerrain, cached);
  return cached;
}

export function isTrenchChannelPiece(p: TerrainPiece): boolean {
  return (p.floorZ < -0.2 || p.tags.includes("trench") || p.presetId === "trench") && !p.tags.includes("non_standable") && !p.tags.includes("impassable");
}

export function findTrenchSeamEdgeFlags(piece: TerrainPiece, allTerrain: readonly TerrainPiece[]): boolean[] {
  const n = piece.points.length, flags = new Array<boolean>(n).fill(false);
  if (n < 3 || !isTrenchChannelPiece(piece)) return flags;
  const candidates =
    allTerrain.length > 0
      ? getCachedTerrainLookup(allTerrain).trenchChannels
      : [];
  const peers = candidates.filter((o) => o.id !== piece.id && Math.abs(o.floorZ - piece.floorZ) <= 0.05);
  if (peers.length === 0) return flags;
  for (let i = 0; i < n; i++) {
    const a = piece.points[i], b = piece.points[(i + 1) % n];
    flags[i] = peers.some((o) => {
      const m = o.points.length;
      for (let j = 0; j < m; j++) {
        const oa = o.points[j], ob = o.points[(j + 1) % m];
        if (
          (Math.abs(a.x - ob.x) <= 0.026 &&
            Math.abs(a.y - ob.y) <= 0.026 &&
            Math.abs(b.x - oa.x) <= 0.026 &&
            Math.abs(b.y - oa.y) <= 0.026 &&
            distance2D(a, ob) <= 0.025 &&
            distance2D(b, oa) <= 0.025) ||
          (Math.abs(a.x - oa.x) <= 0.026 &&
            Math.abs(a.y - oa.y) <= 0.026 &&
            Math.abs(b.x - ob.x) <= 0.026 &&
            Math.abs(b.y - ob.y) <= 0.026 &&
            distance2D(a, oa) <= 0.025 &&
            distance2D(b, ob) <= 0.025)
        ) {
          return true;
        }
      }
      return false;
    });
  }
  return flags;
}

export function traceOuterTrenchEdges(rc: CanvasRenderContext, ctx: CanvasRenderingContext2D, pts: readonly Point2D[], seams: readonly boolean[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (seams[i]) continue;
    const sa = rc.worldToScreen(pts[i].x, pts[i].y), sb = rc.worldToScreen(pts[(i + 1) % pts.length].x, pts[(i + 1) % pts.length].y);
    if (i === 0 || seams[i - 1]) ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
  }
}

export function strokePolygonSkippingBreaches(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  points: readonly Point2D[],
  breachPieces: readonly TerrainPiece[]
): void {
  const n = points.length;
  if (n < 2) return;

  const breachBounds = breachPieces.map((bp) => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of bp.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    return { bp, minX: minX - 0.08, maxX: maxX + 0.08, minY: minY - 0.08, maxY: maxY + 0.08 };
  });

  ctx.beginPath();
  const samples = 24;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const edgeLen = distance2D(a, b);
    if (edgeLen <= 1e-5) continue;

    const eMinX = Math.min(a.x, b.x);
    const eMaxX = Math.max(a.x, b.x);
    const eMinY = Math.min(a.y, b.y);
    const eMaxY = Math.max(a.y, b.y);
    const nearBreaches = breachBounds.filter(
      (bb) =>
        eMaxX >= bb.minX &&
        eMinX <= bb.maxX &&
        eMaxY >= bb.minY &&
        eMinY <= bb.maxY
    );
    if (nearBreaches.length === 0) {
      const sa = rc.worldToScreen(a.x, a.y);
      const sb = rc.worldToScreen(b.x, b.y);
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      continue;
    }

    const steps = Math.max(samples, Math.ceil(edgeLen / 0.15));
    let penDown = false;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const wx = a.x + (b.x - a.x) * t;
      const wy = a.y + (b.y - a.y) * t;
      const pt = { x: wx, y: wy };
      const insideBreach = nearBreaches.some(
        ({ bp, minX, maxX, minY, maxY }) =>
          wx >= minX &&
          wx <= maxX &&
          wy >= minY &&
          wy <= maxY &&
          (pointInPolygon(pt, bp.points) ||
            distanceToPolygonEdges(pt, bp.points) <= 0.06)
      );
      const sp = rc.worldToScreen(wx, wy);
      if (insideBreach) {
        penDown = false;
      } else if (!penDown) {
        ctx.moveTo(sp.x, sp.y);
        penDown = true;
      } else {
        ctx.lineTo(sp.x, sp.y);
      }
    }
  }
  ctx.stroke();
}

export function doesScreenBoxOverlapAnyActiveUnit(rc: CanvasRenderContext, 
  boxLeft: number,
  boxRight: number,
  boxTop: number,
  boxBottom: number
): boolean {
  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
  for (const profile of [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ]) {
    const u = state.units[profile.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const sc = rc.worldToScreen(u.x, u.y);
    const { rx, ry } = getBaseRadiiInches(profile.base);
    const rPx = Math.max(rx, ry) * rc.pxPerInch + 12;
    if (
      sc.x + rPx >= boxLeft - 4 &&
      sc.x - rPx <= boxRight + 4 &&
      sc.y + rPx + 12 >= boxTop - 4 &&
      sc.y - rPx <= boxBottom + 4
    ) {
      return true;
    }
  }
  return false;
}

export function isFerroConcretePillboxPiece(piece: TerrainPiece): boolean {
  if (piece.tags.includes("high_ground")) return false;
  return (
    piece.tags.includes("pillbox") || piece.tags.includes("ferro_concrete")
  );
}

export function isHighGroundTerracePiece(piece: TerrainPiece): boolean {
  if (!piece.tags.includes("high_ground")) return false;
  if (isWalkableRampPiece(piece)) return false;
  if (
    piece.partRole === "wall" ||
    piece.partRole === "cover" ||
    piece.partRole === "footprint" ||
    piece.tags.includes("non_standable") ||
    piece.tags.includes("impassable")
  ) {
    return false;
  }
  return (
    piece.partRole !== "ladder" &&
    !piece.tags.includes("ladder") &&
    !piece.tags.includes("stairs")
  );
}

export function isIchorPitPiece(piece: TerrainPiece): boolean {
  return piece.tags.includes("ichor_pit");
}

export function isCourtyardPlazaPiece(piece: TerrainPiece): boolean {
  return (
    piece.tags.includes("courtyard_plaza") ||
    piece.tags.includes("open_plaza")
  );
}

export function isLandmarkPiece(piece: TerrainPiece): boolean {
  if (
    piece.partRole === "wall" ||
    piece.partRole === "doorway" ||
    piece.partRole === "window" ||
    piece.tags.includes("wall")
  ) {
    return false;
  }
  return (
    piece.tags.includes("landmark") ||
    piece.partRole === "landmark" ||
    piece.tags.includes("field_shrine") ||
    piece.tags.includes("altar_of_torment") ||
    piece.presetId === "landmark"
  );
}

export function isBarbedWirePiece(piece: TerrainPiece): boolean {
  return (
    piece.presetId === "barbed_wire" ||
    piece.tags.includes("barbed_wire") ||
    /barbed\s*wire|razor\s*wire/i.test(piece.label)
  );
}

export function isWalkableRampPiece(piece: TerrainPiece): boolean {
  if (
    piece.partRole === "ladder" ||
    piece.tags.includes("ladder") ||
    piece.tags.includes("stairs") ||
    piece.tags.includes("non_standable") ||
    piece.tags.includes("impassable") ||
    piece.tags.includes("smoke")
  ) {
    return false;
  }
  return (
    piece.tags.includes("rear_approach") ||
    piece.presetId === "ramp" ||
    piece.tags.includes("ramp") ||
    piece.tags.includes("slope")
  );
}

export function isRockyPlateauOrHillPiece(piece: TerrainPiece): boolean {
  if (
    isWalkableRampPiece(piece) ||
    isLandmarkPiece(piece) ||
    isFerroConcretePillboxPiece(piece) ||
    isHighGroundTerracePiece(piece)
  ) {
    return false;
  }
  if (piece.presetId === "hill") return true;
  return (
    piece.tags.includes("raised_ground") &&
    !piece.tags.includes("trench_wall")
  );
}

export function isRaisedEarthworkBankPiece(piece: TerrainPiece): boolean {
  if (
    isWalkableRampPiece(piece) ||
    isRockyPlateauOrHillPiece(piece) ||
    isFerroConcretePillboxPiece(piece) ||
    isHighGroundTerracePiece(piece)
  ) {
    return false;
  }
  return (
    piece.tags.includes("raised_ground") &&
    piece.tags.includes("trench_wall") &&
    piece.floorZ > 0.25
  );
}

export function isElevatedBridgeSpanPiece(piece: TerrainPiece): boolean {
  return (
    piece.tags.includes("bridge") &&
    piece.floorZ >= 2.0 - 1e-4 &&
    piece.partRole !== "cover" &&
    !piece.tags.includes("non_standable")
  );
}

export function isLinearCoverOrParapetPiece(piece: TerrainPiece): boolean {
  if (
    piece.tags.includes("smoke") ||
    piece.tags.includes("catwalk_narrow") ||
    piece.partRole === "wall" ||
    piece.partRole === "window" ||
    piece.partRole === "doorway" ||
    piece.partRole === "breach" ||
    piece.tags.includes("wall") ||
    isLandmarkPiece(piece) ||
    isLadderTerrainPiece(piece)
  ) {
    return false;
  }
  return (
    piece.partRole === "cover" ||
    (piece.presetId === "low_wall" && !piece.partRole)
  );
}

/**
 * Computes the unit upslope direction vector for a walkable ramp/rear-approach piece:
 *  1. Finds the sibling platform piece sharing `rampPiece.compoundId` (`other.id !== rampPiece.id`,
 *     picking highest `floorZ`, or largest polygon area / highest `blockingZ` if `floorZ` ties).
 *  2. Finds the ramp polygon edge `(A, B)` whose midpoint has minimum distance to that sibling platform polygon.
 *  3. Computes the unit normal perpendicular to `(B - A)` and flips sign so `dot(normal, siblingCentroid - rampCentroid) > 0`.
 *     (Fallback when standalone with no sibling: normal to longest edge oriented toward `rampCentroid -> boardCenter`.)
 */
export function computeRampUpslopeVector(
  rampPiece: TerrainPiece,
  allTerrain: readonly TerrainPiece[],
  boardCenter: Point2D = { x: 24, y: 24 }
): Point2D {
  const pts = rampPiece.points;
  const n = pts.length;
  if (n < 2) return { x: 0, y: 1 };

  const rampCentroid = polygonCentroid(pts);

  let sibling: TerrainPiece | null = null;
  let siblingArea = -1;
  if (rampPiece.compoundId) {
    for (const other of allTerrain) {
      if (
        other.id === rampPiece.id ||
        other.compoundId !== rampPiece.compoundId ||
        other.points.length < 3
      ) {
        continue;
      }
      const area = polygonUnsignedArea(other.points);
      if (!sibling) {
        sibling = other;
        siblingArea = area;
        continue;
      }
      const dz = other.floorZ - sibling.floorZ;
      if (dz > 1e-4) {
        sibling = other;
        siblingArea = area;
      } else if (Math.abs(dz) <= 1e-4) {
        const dArea = area - siblingArea;
        if (dArea > 1e-4) {
          sibling = other;
          siblingArea = area;
        } else if (
          Math.abs(dArea) <= 1e-4 &&
          other.blockingZ > sibling.blockingZ + 1e-4
        ) {
          sibling = other;
          siblingArea = area;
        }
      }
    }
  }

  if (sibling) {
    const siblingCentroid = polygonCentroid(sibling.points);
    const toSibX = siblingCentroid.x - rampCentroid.x;
    const toSibY = siblingCentroid.y - rampCentroid.y;
    const toSibLen = Math.hypot(toSibX, toSibY);

    let bestDist = Number.POSITIVE_INFINITY;
    let bestScore = -1;
    let bestNormal: Point2D | null = null;

    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const eLen = Math.hypot(ex, ey);
      if (eLen <= 1e-5) continue;

      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      const dist = pointInPolygon(mid, sibling.points)
        ? 0
        : distanceToPolygonEdges(mid, sibling.points);

      let nx = -ey / eLen;
      let ny = ex / eLen;
      let dotSib = nx * toSibX + ny * toSibY;
      if (dotSib < 0) {
        nx = -nx;
        ny = -ny;
        dotSib = -dotSib;
      } else if (Math.abs(dotSib) <= 1e-9) {
        const toMidX = mid.x - rampCentroid.x;
        const toMidY = mid.y - rampCentroid.y;
        if (nx * toMidX + ny * toMidY < 0) {
          nx = -nx;
          ny = -ny;
        }
      }

      const align = toSibLen > 1e-5 ? Math.max(0.05, dotSib / toSibLen) : 1;
      const tieScore = eLen * align;

      if (
        dist < bestDist - 1e-3 ||
        (Math.abs(dist - bestDist) <= 1e-3 && tieScore > bestScore)
      ) {
        bestDist = dist;
        bestScore = tieScore;
        bestNormal = { x: nx, y: ny };
      }
    }

    if (bestNormal) {
      return bestNormal;
    }
  }

  // Standalone fallback: normal to longest edge oriented toward `rampCentroid -> boardCenter`
  let longestLen = 0;
  let bestA = pts[0];
  let bestB = pts[1 % n];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const eLen = distance2D(a, b);
    if (eLen > longestLen) {
      longestLen = eLen;
      bestA = a;
      bestB = b;
    }
  }
  if (longestLen <= 1e-5) {
    return { x: 0, y: 1 };
  }
  let nx = -(bestB.y - bestA.y) / longestLen;
  let ny = (bestB.x - bestA.x) / longestLen;
  const toCenterX = boardCenter.x - rampCentroid.x;
  const toCenterY = boardCenter.y - rampCentroid.y;
  if (nx * toCenterX + ny * toCenterY < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: nx, y: ny };
}

export function computeFloorBadgeInwardDirections(
  floorScreenAnchor: Point2D,
  placedBoxes: readonly ScreenBadgeBox[]
): { normalDir: Point2D; tangentDir: Point2D } {
  let nearestDist = Number.POSITIVE_INFINITY;
  let awayX = 0;
  let awayY = -1;
  for (const b of placedBoxes) {
    const bcx = (b.minX + b.maxX) * 0.5;
    const bcy = (b.minY + b.maxY) * 0.5;
    const dx = floorScreenAnchor.x - bcx;
    const dy = floorScreenAnchor.y - bcy;
    const dist = Math.hypot(dx, dy);
    if (dist < nearestDist && dist <= 90) {
      nearestDist = dist;
      if (dist > 1e-3) {
        awayX = dx / dist;
        awayY = dy / dist;
      }
    }
  }
  return {
    normalDir: { x: awayX, y: awayY },
    tangentDir: { x: -awayY, y: awayX },
  };
}

export function computePieceScreenAxes(rc: CanvasRenderContext, piece: TerrainPiece): {
  tangentDir: Point2D;
  normalDir: Point2D;
  edgeLenPx: number;
} {
  let bestLen = 0;
  let bestA = piece.points[0] ?? { x: 0, y: 0 };
  let bestB = piece.points[1] ?? { x: 1, y: 0 };
  for (let i = 0; i < piece.points.length; i++) {
    const a = piece.points[i];
    const b = piece.points[(i + 1) % piece.points.length];
    const len = distance2D(a, b);
    if (len > bestLen) {
      bestLen = len;
      bestA = a;
      bestB = b;
    }
  }
  const sa = rc.worldToScreen(bestA.x, bestA.y);
  const sb = rc.worldToScreen(bestB.x, bestB.y);
  const dx = sb.x - sa.x;
  const dy = sb.y - sa.y;
  const sLen = Math.hypot(dx, dy);
  if (sLen <= 1e-4) {
    return {
      tangentDir: { x: 1, y: 0 },
      normalDir: { x: 0, y: 1 },
      edgeLenPx: 0,
    };
  }
  const tx = dx / sLen;
  const ty = dy / sLen;
  return {
    tangentDir: { x: tx, y: ty },
    normalDir: { x: -ty, y: tx },
    edgeLenPx: sLen,
  };
}

export function isLadderTerrainPiece(p: TerrainPiece): boolean {
  if (isWalkableRampPiece(p)) return false;
  return (
    p.partRole === "ladder" ||
    p.tags.includes("ladder") ||
    p.tags.includes("stairs") ||
    p.tags.includes("climb_device")
  );
}

export function isWalkableXRayDeckPiece(p: TerrainPiece): boolean {
  return (
    !p.tags.includes("impassable") &&
    !p.tags.includes("wall") &&
    !p.tags.includes("non_standable") &&
    !p.tags.includes("aperture_breach_both") &&
    p.partRole !== "wall" &&
    p.partRole !== "window" &&
    p.partRole !== "doorway" &&
    p.partRole !== "breach" &&
    p.partRole !== "cover" &&
    p.partRole !== "landmark" &&
    !isLadderTerrainPiece(p)
  );
}

export type MultiFloorApertureKind =
  | "door_ground"
  | "win_ground"
  | "win_upper"
  | "win_both"
  | "breach_both";

export interface ClassifiedMultiFloorAperture {
  kind: MultiFloorApertureKind;
  pillText: string;
  isUpperOnly: boolean;
  isSecondaryHiddenPart: boolean;
  dualTierTicks: boolean;
  fgColor: string;
  borderColor: string;
}

/**
 * Classifies multi-story ruin doorways, windows, and breaches into the three v1.1 elevation tiers:
 *  1. Ground-Only (`DOOR @0"`, `WIN @0"`) — open/step-over at `Z 0"`, solid upper lintel at `Z +3"`.
 *  2. Upper-Floor-Only (`WIN @+3"`, `WIN @+6"`) — solid `0"→+3"` lower wall + `1"` upper sill (fades in X-Ray).
 *  3. Both Floors (`WIN 0"&+3"`, `BREACH 0"&+3"`) — open/climb-through on both ground and upper floor.
 */
export function classifyMultiFloorAperturePiece(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): ClassifiedMultiFloorAperture | null {
  if (piece.points.length < 3) return null;
  if (
    piece.partRole !== "breach" &&
    piece.partRole !== "doorway" &&
    piece.partRole !== "wall" &&
    piece.partRole !== "window" &&
    !piece.tags.includes("aperture_breach_both") &&
    !piece.tags.includes("wall")
  ) {
    return null;
  }

  if (
    piece.partRole === "breach" ||
    piece.tags.includes("aperture_breach_both")
  ) {
    return {
      kind: "breach_both",
      pillText: 'BREACH 0"&+3"',
      isUpperOnly: false,
      isSecondaryHiddenPart: false,
      dualTierTicks: true,
      fgColor: "#a5f3fc",
      borderColor: "#22d3ee",
    };
  }

  const c = polygonCentroid(piece.points);
  const isCoLocated = (other: TerrainPiece): boolean => {
    if (other.id === piece.id || other.points.length < 3) return false;
    if (
      piece.compoundId &&
      other.compoundId &&
      piece.compoundId !== other.compoundId
    ) {
      return false;
    }
    const p0 = other.points[0];
    if (Math.abs(p0.x - c.x) > 8 && Math.abs(p0.y - c.y) > 8) return false;
    const oc = polygonCentroid(other.points);
    return (
      distance2D(c, oc) < 0.45 ||
      pointInPolygon(c, other.points) ||
      pointInPolygon(oc, piece.points)
    );
  };

  if (piece.partRole === "doorway") {
    return {
      kind: "door_ground",
      pillText: 'DOOR @0"',
      isUpperOnly: false,
      isSecondaryHiddenPart: false,
      dualTierTicks: false,
      fgColor: "#a7f3d0",
      borderColor: "#34d399",
    };
  }

  const isWallPart =
    piece.partRole === "wall" || piece.tags.includes("wall");
  if (isWallPart) {
    if (piece.undersideZ !== undefined && piece.undersideZ >= 1.8) {
      const hasGroundWindowBelow = allTerrain.some(
        (other) =>
          other.partRole === "window" &&
          other.undersideZ === undefined &&
          other.blockingZ <= 2.0 &&
          isCoLocated(other)
      );
      if (hasGroundWindowBelow) {
        return {
          kind: "win_ground",
          pillText: 'WIN @0"',
          isUpperOnly: false,
          isSecondaryHiddenPart: true,
          dualTierTicks: false,
          fgColor: "#fef08a",
          borderColor: "#eab308",
        };
      }
      return {
        kind: "door_ground",
        pillText: 'DOOR @0"',
        isUpperOnly: false,
        isSecondaryHiddenPart: false,
        dualTierTicks: false,
        fgColor: "#a7f3d0",
        borderColor: "#34d399",
      };
    }
    return null;
  }

  if (piece.partRole === "window") {
    const isGroundTierWindow =
      piece.undersideZ === undefined && piece.blockingZ <= 2.0;
    if (isGroundTierWindow) {
      const upperWindowAbove = allTerrain.find(
        (other) =>
          other.partRole === "window" &&
          other.blockingZ >= 2.5 &&
          isCoLocated(other)
      );
      if (upperWindowAbove) {
        const upperDeckZ = roundCoord(
          upperWindowAbove.floorZ >= 1.5
            ? upperWindowAbove.floorZ
            : Math.max(3, upperWindowAbove.blockingZ - 1.0)
        );
        return {
          kind: "win_both",
          pillText: `WIN 0"&${formatSignedInches(upperDeckZ)}`,
          isUpperOnly: false,
          isSecondaryHiddenPart: false,
          dualTierTicks: true,
          fgColor: "#fef08a",
          borderColor: "#38bdf8",
        };
      }
      return {
        kind: "win_ground",
        pillText: 'WIN @0"',
        isUpperOnly: false,
        isSecondaryHiddenPart: false,
        dualTierTicks: false,
        fgColor: "#fef08a",
        borderColor: "#eab308",
      };
    }

    // Elevated window/parapet (`blockingZ > 2.0`)
    const hasCoLocatedGroundWindow = allTerrain.some(
      (other) =>
        other.partRole === "window" &&
        other.undersideZ === undefined &&
        other.blockingZ <= 2.0 &&
        isCoLocated(other)
    );
    if (hasCoLocatedGroundWindow) {
      return {
        kind: "win_both",
        pillText: 'WIN 0"&+3"',
        isUpperOnly: false,
        isSecondaryHiddenPart: true,
        dualTierTicks: true,
        fgColor: "#fef08a",
        borderColor: "#38bdf8",
      };
    }

    let upperDeckZ = piece.floorZ >= 1.5 ? roundCoord(piece.floorZ) : 0;
    if (upperDeckZ < 1.5) {
      const adjDeck = allTerrain.find(
        (other) =>
          isFloorElevationPillCandidate(other) &&
          other.floorZ >= 1.5 &&
          other.floorZ < piece.blockingZ - 0.25 &&
          arePolygonsTouchingOrAdjacent(piece.points, other.points, 0.35)
      );
      upperDeckZ = adjDeck
        ? roundCoord(adjDeck.floorZ)
        : roundCoord(Math.max(3, piece.blockingZ - 1.0));
    }

    return {
      kind: "win_upper",
      pillText: `WIN @${formatSignedInches(upperDeckZ)}`,
      isUpperOnly: true,
      isSecondaryHiddenPart: false,
      dualTierTicks: false,
      fgColor: "#fde68a",
      borderColor: "#f59e0b",
    };
  }

  return null;
}
