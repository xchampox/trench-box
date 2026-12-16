import type {
  BaseShape,
  LoSInterval25D,
  LoSRaySample25D,
  LoSResult25D,
  LoSStatus,
  LoSSuspendedSlab25D,
  LoSUnitBodySpan25D,
  LoSUnitOccluder25D,
  MatchState,
  Point2D,
  StatusFlagDef,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../types";
import {
  mmToInches,
  distance2D,
  getBaseRadiiInches,
  baseSupportRadiusInWorldDir,
  sampleBasePerimeter,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseToPolygonGap2D,
  pointInPolygon,
  collectSegmentEdgeParamTs,
} from "./primitives";
import {
  computeBasePolygonOverlapRatio,
  getTerrainFloorAtPoint,
  measurePointToBaseFootprintDistance2D,
} from "./elevationSupport";

export const LOS_EPSILON = 1e-3;

export interface ComputeLoS25DInput {
  observerProfile: UnitProfile;
  observerState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState;
  terrain: TerrainPiece[];
  statusFlags: StatusFlagDef[];
  infiniteHeightTags?: readonly string[];
  ignoreTerrainIds?: ReadonlySet<string>;
  /** Optional deployed, non-OoA interposing unit body-core occluders (observer & target always excluded). */
  unitOccluders?: readonly LoSUnitOccluder25D[];
}

/**
 * Computes a model's opaque 2.5D body-core radius (`baseRadius * 0.5`), representing torso mass
 * while excluding base rims, arms, and overhanging weapons.
 */
export function getUnitBodyCoreRadiusInches(base: BaseShape): number {
  const { rx, ry } = getBaseRadiiInches(base);
  return Math.min(rx, ry) * 0.5;
}

function toExcludeIdSet(
  excludeUnitIds?: ReadonlySet<string> | readonly string[]
): ReadonlySet<string> | null {
  if (!excludeUnitIds) return null;
  if (Array.isArray(excludeUnitIds)) {
    return excludeUnitIds.length > 0 ? new Set(excludeUnitIds) : null;
  }
  const set = excludeUnitIds as ReadonlySet<string>;
  return set.size > 0 ? set : null;
}

/**
 * Rules-agnostic builder converting deployed, non-OoA units into 2.5D vertical body-core cylinders.
 */
export function buildUnitLoSOccluders(input: {
  units: ReadonlyArray<{ profile: UnitProfile; state: UnitState }>;
  statusFlags: readonly StatusFlagDef[];
  excludeUnitIds?: ReadonlySet<string> | readonly string[];
}): LoSUnitOccluder25D[] {
  const excl = toExcludeIdSet(input.excludeUnitIds);
  const out: LoSUnitOccluder25D[] = [];
  for (let i = 0; i < input.units.length; i++) {
    const { profile, state } = input.units[i];
    if (excl?.has(profile.id)) continue;
    if (isUnitNonBlocking(state, input.statusFlags)) continue;
    const coreRadius = getUnitBodyCoreRadiusInches(profile.base);
    const bodyHeight = getEffectiveSilhouetteHeight(
      profile,
      state,
      input.statusFlags as StatusFlagDef[]
    );
    if (coreRadius <= 1e-4 || bodyHeight <= 2 * LOS_EPSILON) continue;
    out.push({
      id: profile.id,
      code: profile.code,
      side: profile.side,
      x: state.x,
      y: state.y,
      z: state.z,
      coreRadius,
      bodyHeight,
    });
  }
  return out;
}

/**
 * Rules-agnostic convenience helper collecting 2.5D body-core occluders from a `MatchState`.
 */
export function collectMatchStateUnitLoSOccluders(
  state: MatchState,
  statusFlags: readonly StatusFlagDef[],
  excludeUnitIds?: ReadonlySet<string> | readonly string[]
): LoSUnitOccluder25D[] {
  const excl = toExcludeIdSet(excludeUnitIds);
  const out: LoSUnitOccluder25D[] = [];
  const rosters = [state.rosters.south.profiles, state.rosters.north.profiles];
  for (let s = 0; s < rosters.length; s++) {
    const list = rosters[s];
    for (let i = 0; i < list.length; i++) {
      const profile = list[i];
      if (excl?.has(profile.id)) continue;
      const uState = state.units[profile.id];
      if (!uState || isUnitNonBlocking(uState, statusFlags)) continue;
      const coreRadius = getUnitBodyCoreRadiusInches(profile.base);
      const bodyHeight = getEffectiveSilhouetteHeight(
        profile,
        uState,
        statusFlags as StatusFlagDef[]
      );
      if (coreRadius <= 1e-4 || bodyHeight <= 2 * LOS_EPSILON) continue;
      out.push({
        id: profile.id,
        code: profile.code,
        side: profile.side,
        x: uState.x,
        y: uState.y,
        z: uState.z,
        coreRadius,
        bodyHeight,
      });
    }
  }
  return out;
}

function collectSegmentCircleParamTs(
  p1: Point2D,
  p2: Point2D,
  cx: number,
  cy: number,
  radius: number,
  outTs: number[]
): boolean {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const a = dx * dx + dy * dy;
  if (a <= 1e-10 || radius <= 1e-5) return false;
  const fx = p1.x - cx;
  const fy = p1.y - cy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc <= 1e-9) return false;
  const sqrtDisc = Math.sqrt(disc);
  const inv2a = 0.5 / a;
  const t0 = (-b - sqrtDisc) * inv2a;
  const t1 = (-b + sqrtDisc) * inv2a;
  const tEnter = Math.max(0, t0);
  const tExit = Math.min(1, t1);
  if (tExit - tEnter <= 1e-6) return false;
  outTs.push(tEnter, tExit);
  return true;
}

function collectUnitBodiesAtPoint(
  pt: Point2D,
  unitOccluders: readonly LoSUnitOccluder25D[]
): LoSUnitBodySpan25D[] {
  if (unitOccluders.length === 0) return [];
  const out: LoSUnitBodySpan25D[] = [];
  for (let i = 0; i < unitOccluders.length; i++) {
    const u = unitOccluders[i];
    const dx = pt.x - u.x;
    const dy = pt.y - u.y;
    if (dx * dx + dy * dy < u.coreRadius * u.coreRadius - 1e-9) {
      out.push({
        bottomZ: u.z,
        topZ: u.z + u.bodyHeight,
        unitId: u.id,
        code: u.code,
        side: u.side,
      });
    }
  }
  return out;
}

function areUnitBodyListsEqual(
  a: readonly LoSUnitBodySpan25D[] | undefined,
  b: readonly LoSUnitBodySpan25D[] | undefined
): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) {
    const ua = a![i];
    const ub = b![i];
    if (
      ua.unitId !== ub.unitId ||
      Math.abs(ua.bottomZ - ub.bottomZ) > 1e-6 ||
      Math.abs(ua.topZ - ub.topZ) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

function filterIgnoredTerrainPieces(
  terrain: readonly TerrainPiece[],
  ignoreTerrainIds?: ReadonlySet<string>
): TerrainPiece[] {
  if (!ignoreTerrainIds || ignoreTerrainIds.size === 0) {
    return terrain as TerrainPiece[];
  }
  return terrain.filter(
    (t) =>
      !ignoreTerrainIds.has(t.id) &&
      (!t.compoundId || !ignoreTerrainIds.has(t.compoundId))
  );
}

const DEFAULT_INFINITE_HEIGHT_TAGS: readonly string[] = ["smoke"];

function evaluateTerrainPointElevation(
  pt: Point2D,
  terrain: readonly TerrainPiece[],
  infiniteTagSet?: ReadonlySet<string>
): {
  floorZ: number;
  obstacleTop: number;
  terrainId: string | null;
  label: string;
  slabs: LoSSuspendedSlab25D[];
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
      slabs: [],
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
          slabs: [],
        };
      }
    }
  }

  const solidPieces = matching.filter((p) => p.undersideZ === undefined);
  const hollowPieces = matching.filter((p) => p.undersideZ !== undefined);

  const hasExcavation = solidPieces.some((p) => p.floorZ < 0);
  const naturalSurface = hasExcavation
    ? Math.min(...solidPieces.map((p) => p.floorZ))
    : 0;

  let bestSolidBlocker: TerrainPiece | null = null;
  for (const piece of solidPieces) {
    if (
      !bestSolidBlocker ||
      piece.blockingZ >= bestSolidBlocker.blockingZ
    ) {
      bestSolidBlocker = piece;
    }
  }

  const obstacleTop = bestSolidBlocker
    ? Math.max(naturalSurface, bestSolidBlocker.blockingZ)
    : naturalSurface;

  const rawSlabs: LoSSuspendedSlab25D[] = [];
  for (const hp of hollowPieces) {
    const bot = hp.undersideZ!;
    const top = Math.max(hp.floorZ, hp.blockingZ);
    if (top > bot + 1e-4 && top > obstacleTop + 1e-4) {
      rawSlabs.push({
        bottomZ: Math.max(bot, obstacleTop),
        topZ: top,
        terrainId: hp.id,
        label: hp.label,
      });
    }
  }
  rawSlabs.sort((a, b) => a.bottomZ - b.bottomZ || a.topZ - b.topZ);
  const slabs: LoSSuspendedSlab25D[] = [];
  for (const s of rawSlabs) {
    const last = slabs[slabs.length - 1];
    if (last && s.bottomZ <= last.topZ + 1e-4) {
      if (s.topZ > last.topZ) {
        last.topZ = s.topZ;
        last.terrainId = s.terrainId;
        last.label = s.label;
      }
    } else {
      slabs.push({ ...s });
    }
  }

  return {
    floorZ: bestSolidBlocker ? bestSolidBlocker.floorZ : 0,
    obstacleTop,
    terrainId: bestSolidBlocker?.id ?? null,
    label: bestSolidBlocker?.label ?? "Open Ground",
    slabs,
  };
}

function areSlabListsEqual(
  a: readonly LoSSuspendedSlab25D[] | undefined,
  b: readonly LoSSuspendedSlab25D[] | undefined
): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) {
    const sa = a![i];
    const sb = b![i];
    if (
      sa.terrainId !== sb.terrainId ||
      Math.abs(sa.bottomZ - sb.bottomZ) > 1e-6 ||
      Math.abs(sa.topZ - sb.topZ) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Computes exact 1D shadow intervals `[lowZ, highZ]` projected from `eyeZ` at `d = 0`
 * through all solid ground blocks `[-∞, obstacleTop]` and suspended hollow slabs `[bottomZ, topZ]`
 * onto the target vertical line at `d = segLen`, returning `{ fullVisible, anyVisible, minVisibleTargetZ }`.
 */
function evaluateTargetVerticalVisibilityWindow(
  eyeZ: number,
  z2: number,
  h2: number,
  segLen: number,
  intervals: readonly LoSInterval25D[],
  includeUnitBodies = true
): {
  fullVisible: boolean;
  anyVisible: boolean;
  minVisibleTargetZ: number;
} {
  const shadows: Array<{ lo: number; hi: number }> = [];
  const addShadowForRect = (
    dStart: number,
    dEnd: number,
    zLow: number,
    zHigh: number
  ): boolean => {
    if (zHigh <= zLow + 2 * LOS_EPSILON) return false;
    const L = Number.isFinite(zLow) ? zLow + LOS_EPSILON : Number.NEGATIVE_INFINITY;
    const U = Number.isFinite(zHigh) ? zHigh - LOS_EPSILON : Number.POSITIVE_INFINITY;
    if (U <= L) return false;

    if (dStart <= 1e-6) {
      if (eyeZ > L && eyeZ < U) {
        shadows.push({
          lo: Number.NEGATIVE_INFINITY,
          hi: Number.POSITIVE_INFINITY,
        });
        return true;
      }
      if (dEnd <= 1e-6) return false;
      const projEndL = Number.isFinite(L)
        ? eyeZ + (L - eyeZ) * (segLen / dEnd)
        : Number.NEGATIVE_INFINITY;
      const projEndU = Number.isFinite(U)
        ? eyeZ + (U - eyeZ) * (segLen / dEnd)
        : Number.POSITIVE_INFINITY;
      if (eyeZ >= U) {
        shadows.push({
          lo: Number.NEGATIVE_INFINITY,
          hi: projEndU,
        });
      } else {
        shadows.push({
          lo: projEndL,
          hi: Number.POSITIVE_INFINITY,
        });
      }
      return false;
    }

    const proj1L = Number.isFinite(L)
      ? eyeZ + (L - eyeZ) * (segLen / dStart)
      : Number.NEGATIVE_INFINITY;
    const proj2L = Number.isFinite(L)
      ? eyeZ + (L - eyeZ) * (segLen / dEnd)
      : Number.NEGATIVE_INFINITY;
    const proj1U = Number.isFinite(U)
      ? eyeZ + (U - eyeZ) * (segLen / dStart)
      : Number.POSITIVE_INFINITY;
    const proj2U = Number.isFinite(U)
      ? eyeZ + (U - eyeZ) * (segLen / dEnd)
      : Number.POSITIVE_INFINITY;

    shadows.push({
      lo: Math.min(proj1L, proj2L),
      hi: Math.max(proj1U, proj2U),
    });
    return false;
  };

  for (const iv of intervals) {
    if (!Number.isFinite(iv.obstacleTop)) {
      return {
        fullVisible: false,
        anyVisible: false,
        minVisibleTargetZ: Number.POSITIVE_INFINITY,
      };
    }
    if (
      addShadowForRect(
        iv.dStart,
        iv.dEnd,
        Number.NEGATIVE_INFINITY,
        iv.obstacleTop
      )
    ) {
      return {
        fullVisible: false,
        anyVisible: false,
        minVisibleTargetZ: Number.POSITIVE_INFINITY,
      };
    }
    if (iv.slabs) {
      for (const slab of iv.slabs) {
        if (addShadowForRect(iv.dStart, iv.dEnd, slab.bottomZ, slab.topZ)) {
          return {
            fullVisible: false,
            anyVisible: false,
            minVisibleTargetZ: Number.POSITIVE_INFINITY,
          };
        }
      }
    }
    if (includeUnitBodies && iv.unitBodies) {
      for (const ub of iv.unitBodies) {
        if (addShadowForRect(iv.dStart, iv.dEnd, ub.bottomZ, ub.topZ)) {
          return {
            fullVisible: false,
            anyVisible: false,
            minVisibleTargetZ: Number.POSITIVE_INFINITY,
          };
        }
      }
    }
  }

  const tgtLo = z2;
  const tgtHi = z2 + h2;
  const clipped = shadows
    .filter((s) => s.hi > tgtLo + 1e-6 && s.lo < tgtHi - 1e-6)
    .map((s) => ({
      lo: Math.max(tgtLo, s.lo),
      hi: Math.min(tgtHi, s.hi),
    }))
    .sort((a, b) => a.lo - b.lo || a.hi - b.hi);

  if (clipped.length === 0) {
    return {
      fullVisible: true,
      anyVisible: true,
      minVisibleTargetZ: tgtLo,
    };
  }

  const merged: Array<{ lo: number; hi: number }> = [];
  for (const seg of clipped) {
    const last = merged[merged.length - 1];
    if (last && seg.lo <= last.hi + 1e-6) {
      last.hi = Math.max(last.hi, seg.hi);
    } else {
      merged.push({ ...seg });
    }
  }

  if (merged[0].lo > tgtLo + 1e-6) {
    return {
      fullVisible: false,
      anyVisible: true,
      minVisibleTargetZ: tgtLo,
    };
  }
  if (merged[0].hi < tgtHi - 1e-6) {
    return {
      fullVisible: false,
      anyVisible: true,
      minVisibleTargetZ: merged[0].hi,
    };
  }
  return {
    fullVisible: false,
    anyVisible: false,
    minVisibleTargetZ: Number.POSITIVE_INFINITY,
  };
}

function clipRayAgainstRect(
  dStart: number,
  dEnd: number,
  zStart: number,
  zEnd: number,
  zLow: number,
  zHigh: number
): { clipDist: number; clipZ: number } | null {
  const L = Number.isFinite(zLow) ? zLow + LOS_EPSILON : Number.NEGATIVE_INFINITY;
  const U = Number.isFinite(zHigh) ? zHigh - LOS_EPSILON : Number.POSITIVE_INFINITY;
  if (U <= L) return null;
  if (Math.max(zStart, zEnd) <= L || Math.min(zStart, zEnd) >= U) {
    return null;
  }
  if (zStart > L && zStart < U) {
    return { clipDist: dStart, clipZ: zStart };
  }
  const dz = zEnd - zStart;
  if (Math.abs(dz) <= 1e-9) {
    return { clipDist: dStart, clipZ: zStart };
  }
  const hitFaceZ = dz > 0 ? zLow : zHigh;
  const threshZ = dz > 0 ? L : U;
  const frac = Math.max(0, Math.min(1, (threshZ - zStart) / dz));
  return {
    clipDist: dStart + frac * (dEnd - dStart),
    clipZ: Number.isFinite(hitFaceZ) ? hitFaceZ : zStart,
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
    terrain: rawTerrain,
    statusFlags,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
    ignoreTerrainIds,
    unitOccluders: rawUnitOccluders,
  } = input;
  const terrain = filterIgnoredTerrainPieces(rawTerrain, ignoreTerrainIds);
  const infSet = new Set(infiniteHeightTags);
  const unitOccluders: LoSUnitOccluder25D[] =
    rawUnitOccluders && rawUnitOccluders.length > 0
      ? rawUnitOccluders.filter(
          (u) => u.id !== observerProfile.id && u.id !== targetProfile.id
        )
      : [];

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
    let sharedSolidBlocker: TerrainPiece | null = null;
    const sharedSlabs: LoSSuspendedSlab25D[] = [];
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
        if (piece.undersideZ !== undefined) {
          const top = Math.max(piece.floorZ, piece.blockingZ);
          if (top > piece.undersideZ + 1e-4) {
            sharedSlabs.push({
              bottomZ: piece.undersideZ,
              topZ: top,
              terrainId: piece.id,
              label: piece.label,
            });
          }
        } else if (
          !sharedSolidBlocker ||
          piece.blockingZ > sharedSolidBlocker.blockingZ
        ) {
          sharedSolidBlocker = piece;
        }
      }
    }

    const activeBlocker = infiniteSmokeBlocker ?? sharedSolidBlocker;
    const obstacleTop = infiniteSmokeBlocker
      ? Number.POSITIVE_INFINITY
      : sharedSolidBlocker
      ? sharedSolidBlocker.blockingZ
      : Math.min(obsFloor, tgtFloor, 0);
    const interval: LoSInterval25D = {
      dStart: 0,
      dEnd: 0,
      floorZ: obsFloor,
      obstacleTop,
      terrainId: activeBlocker?.id ?? null,
      label: activeBlocker?.label ?? "Contact",
      ...(sharedSlabs.length > 0 ? { slabs: sharedSlabs } : {}),
    };

    const thresh = obstacleTop - LOS_EPSILON;
    const eyeBlockedBySolid = eyeZ < thresh;
    const eyeBlockedBySlab = sharedSlabs.some(
      (s) => eyeZ > s.bottomZ + LOS_EPSILON && eyeZ < s.topZ - LOS_EPSILON
    );
    const evalZeroRay = (targetZ: number): LoSRaySample25D => {
      if (eyeBlockedBySolid || targetZ < thresh) {
        return {
          targetZ,
          clear: false,
          clipDist: 0,
          clipZ: Math.min(eyeZ, obstacleTop),
        };
      }
      if (eyeBlockedBySlab) {
        return {
          targetZ,
          clear: false,
          clipDist: 0,
          clipZ: eyeZ,
        };
      }
      const lo = Math.min(eyeZ, targetZ);
      const hi = Math.max(eyeZ, targetZ);
      for (const s of sharedSlabs) {
        if (hi > s.bottomZ + LOS_EPSILON && lo < s.topZ - LOS_EPSILON) {
          return {
            targetZ,
            clear: false,
            clipDist: 0,
            clipZ: eyeZ <= s.bottomZ ? s.bottomZ : s.topZ,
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

    const topRay = evalZeroRay(z2 + h2);
    const midRay = evalZeroRay(z2 + h2 * 0.5);
    const baseRay = evalZeroRay(z2);
    const minVisibleTargetZ =
      topRay.clear || midRay.clear || baseRay.clear
        ? baseRay.clear
          ? z2
          : Math.max(z2, thresh)
        : Number.POSITIVE_INFINITY;
    const status: LoSStatus =
      topRay.clear && baseRay.clear
        ? "CLEAR"
        : topRay.clear || midRay.clear || baseRay.clear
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

  // 1. Collect all intersection breakpoints t in [0, 1] across all terrain edges & interposing unit body-cores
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
  const intersectingUnits: LoSUnitOccluder25D[] = [];
  for (let i = 0; i < unitOccluders.length; i++) {
    const u = unitOccluders[i];
    if (collectSegmentCircleParamTs(p1, p2, u.x, u.y, u.coreRadius, rawTs)) {
      intersectingUnits.push(u);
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
    const unitBodies = collectUnitBodiesAtPoint(midPt, intersectingUnits);
    const prev = intervals[intervals.length - 1];
    if (
      prev &&
      prev.terrainId === elev.terrainId &&
      Math.abs(prev.floorZ - elev.floorZ) < 1e-6 &&
      (prev.obstacleTop === elev.obstacleTop ||
        Math.abs(prev.obstacleTop - elev.obstacleTop) < 1e-6) &&
      areSlabListsEqual(prev.slabs, elev.slabs) &&
      areUnitBodyListsEqual(prev.unitBodies, unitBodies)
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
        ...(elev.slabs.length > 0 ? { slabs: elev.slabs } : {}),
        ...(unitBodies.length > 0 ? { unitBodies } : {}),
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

  // 3. Evaluate top, mid, and base sight rays with exact first-hit clip coordinates
  //    against both solid `[-∞, obstacleTop]` and suspended hollow slabs `[bottomZ, topZ]`
  const evaluateRay = (targetZ: number): LoSRaySample25D => {
    const rayAt = (d: number): number =>
      eyeZ + (targetZ - eyeZ) * (d / segLen);

    for (const iv of intervals) {
      if (!Number.isFinite(iv.obstacleTop)) {
        return {
          targetZ,
          clear: false,
          clipDist: iv.dStart,
          clipZ: rayAt(iv.dStart),
        };
      }
      const zStart = rayAt(iv.dStart);
      const zEnd = rayAt(iv.dEnd);

      let bestHit = clipRayAgainstRect(
        iv.dStart,
        iv.dEnd,
        zStart,
        zEnd,
        Number.NEGATIVE_INFINITY,
        iv.obstacleTop
      );
      if (iv.slabs) {
        for (const slab of iv.slabs) {
          const slabHit = clipRayAgainstRect(
            iv.dStart,
            iv.dEnd,
            zStart,
            zEnd,
            slab.bottomZ,
            slab.topZ
          );
          if (
            slabHit &&
            (!bestHit || slabHit.clipDist < bestHit.clipDist - 1e-6)
          ) {
            bestHit = slabHit;
          }
        }
      }
      if (iv.unitBodies) {
        for (const ub of iv.unitBodies) {
          const unitHit = clipRayAgainstRect(
            iv.dStart,
            iv.dEnd,
            zStart,
            zEnd,
            ub.bottomZ,
            ub.topZ
          );
          if (
            unitHit &&
            (!bestHit || unitHit.clipDist < bestHit.clipDist - 1e-6)
          ) {
            bestHit = unitHit;
          }
        }
      }
      if (bestHit) {
        return {
          targetZ,
          clear: false,
          clipDist: bestHit.clipDist,
          clipZ: bestHit.clipZ,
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

  const visWindow = evaluateTargetVerticalVisibilityWindow(
    eyeZ,
    z2,
    h2,
    segLen,
    intervals,
    true
  );
  const terrainVisWindow =
    intersectingUnits.length > 0
      ? evaluateTargetVerticalVisibilityWindow(
          eyeZ,
          z2,
          h2,
          segLen,
          intervals,
          false
        )
      : visWindow;
  const minVisibleTargetZ = visWindow.minVisibleTargetZ;

  let status: LoSStatus;
  if (
    visWindow.anyVisible ||
    topRay.clear ||
    midRay.clear ||
    baseRay.clear
  ) {
    // Interposing unit body-cores NEVER grant Cover / PARTIAL on their own;
    // PARTIAL is reserved strictly for terrain obstruction.
    if (terrainVisWindow.fullVisible) {
      status = "CLEAR";
    } else {
      status = "PARTIAL";
    }
  } else {
    status = "BLOCKED";
    // For non-point target models blocked ONLY by interposing unit body-cores along p1->p2,
    // verify whether either side of the target's body-core peeks past the interposing model
    // (so a 25mm model cannot body-block a wider 50mm+ model behind it, while a 50mm+ model
    // completely body-blocks a 25mm model tucked directly behind it).
    if (intersectingUnits.length > 0 && terrainVisWindow.anyVisible) {
      const targetCoreR = getUnitBodyCoreRadiusInches(targetProfile.base);
      if (targetCoreR > 0.05) {
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-5) {
          const perpX = -dy / len;
          const perpY = dx / len;
          const off = targetCoreR * 0.9;
          const leftPt: Point2D = {
            x: targetState.x + perpX * off,
            y: targetState.y + perpY * off,
          };
          const rightPt: Point2D = {
            x: targetState.x - perpX * off,
            y: targetState.y - perpY * off,
          };
          const leftStatus = evaluateSegmentSpanLoS25D(
            p1,
            eyeZ,
            leftPt,
            z2,
            h2,
            terrain,
            infSet,
            unitOccluders
          );
          const rightStatus =
            leftStatus === "BLOCKED"
              ? evaluateSegmentSpanLoS25D(
                  p1,
                  eyeZ,
                  rightPt,
                  z2,
                  h2,
                  terrain,
                  infSet,
                  unitOccluders
                )
              : leftStatus;
          if (leftStatus !== "BLOCKED" || rightStatus !== "BLOCKED") {
            status = terrainVisWindow.fullVisible ? "CLEAR" : "PARTIAL";
          }
        }
      }
    }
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
  infSet: ReadonlySet<string>,
  unitOccluders: readonly LoSUnitOccluder25D[] = []
): LoSStatus {
  const segLen = distance2D(p1, p2);
  if (segLen <= 1e-5) {
    const elev = evaluateTerrainPointElevation(p1, terrain, infSet);
    if (!Number.isFinite(elev.obstacleTop)) return "BLOCKED";
    const thresh = elev.obstacleTop - LOS_EPSILON;
    if (eyeZ < thresh || z2 + h2 < thresh) return "BLOCKED";
    for (const s of elev.slabs) {
      if (
        (eyeZ > s.bottomZ + LOS_EPSILON && eyeZ < s.topZ - LOS_EPSILON) ||
        (Math.max(eyeZ, z2 + h2) > s.bottomZ + LOS_EPSILON &&
          Math.min(eyeZ, z2) < s.topZ - LOS_EPSILON)
      ) {
        return "BLOCKED";
      }
    }
    const uBodies = collectUnitBodiesAtPoint(p1, unitOccluders);
    for (const ub of uBodies) {
      if (
        (eyeZ > ub.bottomZ + LOS_EPSILON && eyeZ < ub.topZ - LOS_EPSILON) ||
        (Math.max(eyeZ, z2 + h2) > ub.bottomZ + LOS_EPSILON &&
          Math.min(eyeZ, z2) < ub.topZ - LOS_EPSILON)
      ) {
        return "BLOCKED";
      }
    }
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
  const intersectingUnits: LoSUnitOccluder25D[] = [];
  for (let i = 0; i < unitOccluders.length; i++) {
    const u = unitOccluders[i];
    if (collectSegmentCircleParamTs(p1, p2, u.x, u.y, u.coreRadius, rawTs)) {
      intersectingUnits.push(u);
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

  const intervals: LoSInterval25D[] = [];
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
    const unitBodies = collectUnitBodiesAtPoint(midPt, intersectingUnits);
    intervals.push({
      dStart,
      dEnd,
      floorZ: elev.floorZ,
      obstacleTop: elev.obstacleTop,
      terrainId: elev.terrainId,
      label: elev.label,
      ...(elev.slabs.length > 0 ? { slabs: elev.slabs } : {}),
      ...(unitBodies.length > 0 ? { unitBodies } : {}),
    });
  }

  const visWindow = evaluateTargetVerticalVisibilityWindow(
    eyeZ,
    z2,
    h2,
    segLen,
    intervals,
    true
  );
  if (!visWindow.anyVisible) return "BLOCKED";
  if (intersectingUnits.length === 0) {
    return visWindow.fullVisible ? "CLEAR" : "PARTIAL";
  }
  const terrainVis = evaluateTargetVerticalVisibilityWindow(
    eyeZ,
    z2,
    h2,
    segLen,
    intervals,
    false
  );
  return terrainVis.fullVisible ? "CLEAR" : "PARTIAL";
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
  ignoreTerrainIds?: ReadonlySet<string>;
  unitOccluders?: readonly LoSUnitOccluder25D[];
}): { p1: Point2D; p2: Point2D; horizGap: number; gap3D: number; status: LoSStatus } {
  const {
    observerProfile,
    observerState,
    targetPoint,
    terrain: rawTerrain,
    statusFlags,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
    ignoreTerrainIds,
    unitOccluders: rawUnitOccluders,
  } = input;
  const terrain = filterIgnoredTerrainPieces(rawTerrain, ignoreTerrainIds);
  const unitOccluders =
    rawUnitOccluders && rawUnitOccluders.length > 0
      ? rawUnitOccluders.filter((u) => u.id !== observerProfile.id)
      : [];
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
    new Set(infiniteHeightTags),
    unitOccluders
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
  ignoreTerrainIds?: ReadonlySet<string>;
}): { p1: Point2D; p2: Point2D; horizGap: number; gap3D: number; status: LoSStatus } {
  const {
    originPoint,
    targetProfile,
    targetState,
    terrain: rawTerrain,
    statusFlags,
    infiniteHeightTags = DEFAULT_INFINITE_HEIGHT_TAGS,
    ignoreTerrainIds,
  } = input;
  const terrain = filterIgnoredTerrainPieces(rawTerrain, ignoreTerrainIds);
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
  ignoreTerrainIds?: ReadonlySet<string>;
}): LoSStatus {
  const infSet = new Set(input.infiniteHeightTags ?? DEFAULT_INFINITE_HEIGHT_TAGS);
  const terrain = filterIgnoredTerrainPieces(input.terrain, input.ignoreTerrainIds);
  return evaluateSegmentSpanLoS25D(
    { x: input.pointA.x, y: input.pointA.y },
    input.pointA.z + 0.04,
    { x: input.pointB.x, y: input.pointB.y },
    input.pointB.z,
    0.04,
    terrain,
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
  mergedTerrainIds?: string[];
  gap2D: number;
  baseEdgePoint: Point2D;
  terrainEdgePoint: Point2D;
  edgeTangent: Point2D;
  angleFromCenterRad: number;
}

/**
 * Returns true if a flat/recessed area piece (e.g. a crater dug into the ground, tagged
 * `"interior_cover_only"` / `"crater"`) only grants Cover to models standing *inside* its
 * boundary (`>50%` base area / center inside), never to models outside touching its outer rim.
 */
function isInteriorOnlyCoverPiece(piece: TerrainPiece): boolean {
  if (
    piece.tags.includes("interior_cover_only") ||
    piece.tags.includes("crater")
  ) {
    return true;
  }
  return (
    piece.floorZ <= 1e-5 &&
    piece.blockingZ <= 0.55 &&
    /\b(crater|shellscrape)\b/i.test(piece.label)
  );
}

function isBaseInsideInteriorCoverPiece(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  polygon: Point2D[]
): boolean {
  return (
    pointInPolygon(footprint.center, polygon) ||
    computeBasePolygonOverlapRatio(footprint, polygon) > 0.5 + 1e-6
  );
}

function isTerrainPieceCoverWallAtElevation(
  piece: TerrainPiece,
  unitZ: number,
  minHeightInches: number,
  infSet: ReadonlySet<string>
): boolean {
  if (piece.points.length < 3) return false;
  if (piece.tags.some((t) => infSet.has(t))) return false;
  if (
    piece.partRole === "ladder" ||
    piece.partRole === "floor" ||
    piece.partRole === "footprint" ||
    piece.partRole === "breach" ||
    piece.tags.includes("ladder") ||
    piece.tags.includes("stairs") ||
    piece.tags.includes("ramp") ||
    piece.tags.includes("climb_device")
  ) {
    return false;
  }
  if (piece.undersideZ !== undefined && piece.undersideZ > unitZ + 0.25) {
    return false;
  }
  const effectiveObstTopZ =
    piece.floorZ < -1e-5 ? Math.max(0, piece.blockingZ) : piece.blockingZ;
  if (effectiveObstTopZ <= unitZ + 0.05) {
    return false;
  }
  return effectiveObstTopZ >= unitZ + minHeightInches - 1e-4;
}

function angularDistanceRad(a: number, b: number): number {
  let diff = Math.abs(a - b) % (Math.PI * 2);
  if (diff > Math.PI) diff = Math.PI * 2 - diff;
  return diff;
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

  const rawContacts: Array<{ contact: CoverHugContact; obstTopZ: number }> = [];

  for (const piece of terrain) {
    if (
      !isTerrainPieceCoverWallAtElevation(
        piece,
        unitPos.z,
        minHeightInches,
        infSet
      )
    ) {
      continue;
    }

    const isSunken = piece.floorZ < -1e-5;
    const isInteriorOnly = isInteriorOnlyCoverPiece(piece);
    const pieceTopZ = isSunken
      ? Math.max(0, piece.blockingZ)
      : piece.blockingZ;

    if (isInteriorOnly) {
      if (!isBaseInsideInteriorCoverPiece(footprint, piece.points)) {
        continue;
      }
    } else {
      const gap2D = measureBaseToPolygonGap2D(footprint, piece.points);
      if (gap2D > contactToleranceInches + 1e-4) continue;
    }
    const gap2D = measureBaseToPolygonGap2D(footprint, piece.points);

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
      // (interior-only cover areas such as craters grant Cover anywhere inside their depression)
      if (!isInteriorOnly && fromCenter.dist - supR > contactToleranceInches + 1e-4) {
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
    const widthParts = piece.compoundId
      ? terrain.filter(
          (sib) =>
            sib.compoundId === piece.compoundId &&
            isTerrainPieceCoverWallAtElevation(
              sib,
              unitPos.z,
              minHeightInches,
              infSet
            )
        )
      : [piece];
    for (const wp of widthParts) {
      for (const v of wp.points) {
        const proj = v.x * perpDir.x + v.y * perpDir.y;
        if (proj < minPerp) minPerp = proj;
        if (proj > maxPerp) maxPerp = proj;
      }
    }
    if (maxPerp - minPerp < reqWidth - 1e-3) continue;

    rawContacts.push({
      obstTopZ: pieceTopZ,
      contact: {
        terrainId: piece.id,
        terrainLabel: piece.compoundLabel ?? piece.label,
        mergedTerrainIds: [piece.id],
        gap2D: centerInside ? bestPairDist : gap2D,
        baseEdgePoint: bestBasePt,
        terrainEdgePoint: bestTerrPt,
        edgeTangent: bestTan,
        angleFromCenterRad: Math.atan2(
          bestTerrPt.y - center.y,
          bestTerrPt.x - center.x
        ),
      },
    });
  }

  // Deduplicate adjacent/corner sub-part contacts by direction & edge proximity so shield pips never stack
  rawContacts.sort((a, b) => {
    const gapDiff = a.contact.gap2D - b.contact.gap2D;
    if (Math.abs(gapDiff) > 0.025) return gapDiff;
    return b.obstTopZ - a.obstTopZ;
  });

  const contacts: CoverHugContact[] = [];
  for (const item of rawContacts) {
    const cand = item.contact;
    const existing = contacts.find(
      (kept) =>
        angularDistanceRad(
          kept.angleFromCenterRad,
          cand.angleFromCenterRad
        ) < 0.55 ||
        distance2D(kept.terrainEdgePoint, cand.terrainEdgePoint) < 0.45
    );
    if (existing) {
      if (!existing.mergedTerrainIds) {
        existing.mergedTerrainIds = [existing.terrainId];
      }
      if (!existing.mergedTerrainIds.includes(cand.terrainId)) {
        existing.mergedTerrainIds.push(cand.terrainId);
      }
      continue;
    }
    contacts.push(cand);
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
 *      (b) `T` is at least `minHeightInches` (`0.5"`) high above `target.z` (`blockingZ >= target.z + 0.5"`) and at least as wide as target's base, AND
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
    if (
      !isTerrainPieceCoverWallAtElevation(piece, z2, minHeightInches, infSet)
    ) {
      continue;
    }

    const isSunken = piece.floorZ < -1e-5;
    const isInteriorOnly = isInteriorOnlyCoverPiece(piece);
    const pieceTopZ = isSunken
      ? Math.max(0, piece.blockingZ)
      : piece.blockingZ;

    // For compound terrain (`compoundId`), gather all qualifying >= minHeightInches cover parts of the same logical piece
    const compoundQualifyingParts = piece.compoundId
      ? terrain.filter(
          (sib) =>
            sib.compoundId === piece.compoundId &&
            isTerrainPieceCoverWallAtElevation(sib, z2, minHeightInches, infSet)
        )
      : [piece];

    // (a) Target is inside an interior-only depression (crater) OR on/within `<= contactTolerance` (0.5") of a raised cover wall
    if (isInteriorOnly) {
      if (!isBaseInsideInteriorCoverPiece(targetFootprint, piece.points)) {
        continue;
      }
    } else {
      const minCompoundGap = Math.min(
        ...compoundQualifyingParts.map((part) =>
          measureBaseToPolygonGap2D(targetFootprint, part.points)
        )
      );
      if (minCompoundGap > contactTolerance + 1e-4) {
        continue;
      }
    }

    // (b.2) `piece` (or its connected compound cover structure) is at least as wide as target's base across the attack line
    let minPerp = Number.POSITIVE_INFINITY;
    let maxPerp = Number.NEGATIVE_INFINITY;
    for (const wp of compoundQualifyingParts) {
      for (const v of wp.points) {
        const proj = v.x * perpDir.x + v.y * perpDir.y;
        if (proj < minPerp) minPerp = proj;
        if (proj > maxPerp) maxPerp = proj;
      }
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
        const obstTop = piece.blockingZ;
        const obstBot = piece.undersideZ ?? Number.NEGATIVE_INFINITY;
        const rayToTargetTopAt = (d: number): number =>
          eyeZ + (z2 + los.h2 - eyeZ) * (d / segLen);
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
          const startHits =
            dStart > 1e-6 &&
            rayToTargetBaseAt(dStart) < obstTop - LOS_EPSILON &&
            rayToTargetTopAt(dStart) > obstBot + LOS_EPSILON;
          const endHits =
            dEnd > 1e-6 &&
            rayToTargetBaseAt(dEnd) < obstTop - LOS_EPSILON &&
            rayToTargetTopAt(dEnd) > obstBot + LOS_EPSILON;
          if (startHits || endHits) {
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
        terrainLabel: piece.compoundLabel ?? piece.label,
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
