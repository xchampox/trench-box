import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  computeBasePolygonOverlapMTV,
  computeBaseSupportAtElevation,
  distanceToPolygonEdges,
  doesImpassableOrBarrierBlockAtZ,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  getStackedWalkableFloorsAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  measureBaseToPolygonGap2D,
  normalizeDegrees,
  pointInPolygon,
  roundCoord,
  type EvaluatedMovePath3D,
} from "../../engine/geometry";
import { isFootprintCleanAgainstSunkenTrenches } from "../../engine/matchLoop";
import type {
  MatchState,
  Point2D,
  RedeployOverlaySpec,
  RulesetConstants,
  Side,
  StagedMoveGhost,
  TerrainPiece,
  UnitProfile,
} from "../../engine/types";
import {
  getEngagedOpposingUnits,
  planFrontlineFirstSinDeductions,
  unitHasLeftHandPath,
  unitHasShroudOfBalak,
  unitHasStrong,
} from "./activationRules";
import { canCastGoeticSpell } from "./goeticRules";

export const LEFT_HAND_PATH_SPELL_ID = "up_lefthandpath";
export const LEFT_HAND_PATH_SIN_COST = 2;
export const LEFT_HAND_PATH_RANGE_INCHES = 24.0;
export const LEFT_HAND_PATH_CONTACT_TOLERANCE_INCHES = 0.05;

export interface LeftHandPathAvailability {
  hasSpell: boolean;
  eligibleSinPool: number;
  canAffordSin: boolean;
  canUseMove: boolean;
  canUseDash: boolean;
  canCastNow: boolean;
  needsDashRollHint: boolean;
  blockedReason: string | null;
  defaultActionKind: "move" | "dash" | null;
  remainingMoveInches: number;
  remainingDashInches: number;
  preTeleportMoveSpent: number;
  preTeleportDashSpent: number;
  moveOriginPos: { x: number; y: number; z: number } | null;
  dashOriginPos: { x: number; y: number; z: number } | null;
  castsSoFarThisActivation: number;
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

/**
 * Evaluates whether `unitId` (Hunter of the Left-Hand Path) can cast `Left-Hand Path`
 * right now during its active `Move` or `Dash` ACTION (strictly NEVER `Charge` or `Retreat`).
 */
export function evaluateLeftHandPathAvailability(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    stagedMove?: StagedMoveGhost | null;
    stagedEval?: EvaluatedMovePath3D | null;
  }
): LeftHandPathAvailability {
  const empty: LeftHandPathAvailability = {
    hasSpell: false,
    eligibleSinPool: 0,
    canAffordSin: false,
    canUseMove: false,
    canUseDash: false,
    canCastNow: false,
    needsDashRollHint: false,
    blockedReason: null,
    defaultActionKind: null,
    remainingMoveInches: 0,
    remainingDashInches: 0,
    preTeleportMoveSpent: 0,
    preTeleportDashSpent: 0,
    moveOriginPos: null,
    dashOriginPos: null,
    castsSoFarThisActivation: 0,
  };

  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  const act = state.activeActivation;
  if (!profile || !u || !act || act.unitId !== unitId) return empty;
  if (isUnitNonBlocking(u, ruleset.statusFlags)) return empty;

  const hasSpell = unitHasLeftHandPath(profile, ruleset.catalog);
  if (!hasSpell) return empty;

  const goeticCheck = canCastGoeticSpell(
    state,
    ruleset,
    unitId,
    LEFT_HAND_PATH_SPELL_ID
  );
  const effectiveCost = goeticCheck.freeByBrandOfMoloch
    ? 0
    : LEFT_HAND_PATH_SIN_COST;
  const sinPlan = planFrontlineFirstSinDeductions(
    state,
    ruleset,
    profile.side,
    unitId,
    effectiveCost
  );
  const castsSoFarThisActivation = act.spellsCastIds.filter(
    (s) => s.trim().toLowerCase() === LEFT_HAND_PATH_SPELL_ID
  ).length;

  const override = act.refereeOverride;
  const activationEnded =
    act.dashFailedEndPending || Boolean(act.reloadEndPending);
  const isDownLocked =
    act.downDecision === "pending" ||
    act.downDecision === "stay_down" ||
    u.flags.includes("down");
  const hasStrong = unitHasStrong(profile, ruleset.catalog);
  const hasShroud = unitHasShroudOfBalak(profile, ruleset.catalog);
  const heavyShootLocked =
    !override && act.shootUsed && act.shootWasHeavy && !hasStrong;
  const isEngaged = getEngagedOpposingUnits(state, ruleset, unitId).length > 0;

  const staged =
    opts?.stagedMove && opts.stagedMove.unitId === unitId
      ? opts.stagedMove
      : null;
  const stagedEval = staged ? opts?.stagedEval ?? null : null;

  let preTeleportMoveSpent = 0;
  let moveOriginPos = { x: u.x, y: u.y, z: u.z };
  if (
    staged &&
    !staged.awaitingDashUnlock &&
    staged.dragMode === "move" &&
    stagedEval &&
    stagedEval.clampedEffectiveDist >= 0.01
  ) {
    preTeleportMoveSpent = roundCoord(stagedEval.clampedEffectiveDist);
    moveOriginPos = {
      x: roundCoord(stagedEval.landingPos.x),
      y: roundCoord(stagedEval.landingPos.y),
      z: roundCoord(stagedEval.landingZ),
    };
  }

  let preTeleportDashSpent = 0;
  let dashOriginPos = { x: u.x, y: u.y, z: u.z };
  if (
    staged &&
    !staged.awaitingDashUnlock &&
    staged.dragMode === "dash" &&
    stagedEval &&
    stagedEval.clampedEffectiveDist >= 0.01
  ) {
    preTeleportDashSpent = roundCoord(stagedEval.clampedEffectiveDist);
    dashOriginPos = {
      x: roundCoord(stagedEval.landingPos.x),
      y: roundCoord(stagedEval.landingPos.y),
      z: roundCoord(stagedEval.landingZ),
    };
  }

  const remainingMoveInches = Math.max(
    0,
    roundCoord(act.moveAllowanceInches - act.moveUsedInches)
  );
  const remainingDashInches = act.dashPassed
    ? Math.max(0, roundCoord(act.dashAllowanceInches - act.dashUsedInches))
    : 0;

  const moveSlotLockedToOther =
    act.movementSlot === "charge" || act.movementSlot === "retreat";

  // Move is eligible when Move slot is unspent or still has remaining inches ("move") — NEVER during Charge or Retreat!
  const canUseMove =
    !activationEnded &&
    !isDownLocked &&
    !heavyShootLocked &&
    !moveSlotLockedToOther &&
    (!isEngaged || act.movementSlot === "move") &&
    remainingMoveInches > 0.01;

  // Dash is eligible once Dash (Risky) has passed and Dash still has remaining inches
  const canUseDash =
    !activationEnded &&
    !isDownLocked &&
    !heavyShootLocked &&
    act.dashPassed &&
    remainingDashInches > 0.01;

  const needsDashRollHint =
    !activationEnded &&
    !isDownLocked &&
    !heavyShootLocked &&
    !canUseMove &&
    !canUseDash &&
    !act.dashAttempted &&
    (!hasShroud || override);

  let blockedReason: string | null = null;
  if (activationEnded) {
    blockedReason = "Activation has ended.";
  } else if (isDownLocked) {
    blockedReason = "Unit is Down — Stand Up first.";
  } else if (heavyShootLocked) {
    blockedReason = "Fired HEAVY weapon without STRONG — cannot Move/Dash.";
  } else if (!sinPlan.canAfford) {
    blockedReason = `Requires ${LEFT_HAND_PATH_SIN_COST} Sin (${sinPlan.totalAvailable} available).`;
  } else if (!canUseMove && !canUseDash) {
    if (moveSlotLockedToOther) {
      blockedReason =
        "Left-Hand Path can only be cast during a Move or Dash ACTION (never Charge or Retreat).";
    } else if (isEngaged) {
      blockedReason =
        'Engaged ≤1" — cannot take Move ACTION (roll Dash or Retreat).';
    } else if (needsDashRollHint) {
      blockedReason =
        "Move spent — roll Dash (Risky) first to cast Left-Hand Path during Dash.";
    } else {
      blockedReason = "No Move or Dash ACTION available.";
    }
  }

  let defaultActionKind: "move" | "dash" | null = null;
  if (act.activeDragMode === "dash" && canUseDash) {
    defaultActionKind = "dash";
  } else if (canUseMove) {
    defaultActionKind = "move";
  } else if (canUseDash) {
    defaultActionKind = "dash";
  }

  return {
    hasSpell: true,
    eligibleSinPool: sinPlan.totalAvailable,
    canAffordSin: sinPlan.canAfford,
    canUseMove,
    canUseDash,
    canCastNow: sinPlan.canAfford && (canUseMove || canUseDash),
    needsDashRollHint,
    blockedReason,
    defaultActionKind,
    remainingMoveInches,
    remainingDashInches,
    preTeleportMoveSpent,
    preTeleportDashSpent,
    moveOriginPos,
    dashOriginPos,
    castsSoFarThisActivation,
  };
}

function isTerrainEligibleForLeftHandPathContact(piece: TerrainPiece): boolean {
  if (piece.points.length < 3) return false;
  if (piece.tags.includes("smoke")) return false;
  if (piece.partRole === "smoke") return false;
  return true;
}

export interface LeftHandPathValidationResult {
  valid: boolean;
  reason: string | null;
  originPos: { x: number; y: number; z: number };
  destPos: { x: number; y: number; z: number };
  gap2DFromOrigin: number;
  gap3DFromOrigin: number;
  contactTerrainId: string | null;
  contactTerrainLabel: string | null;
  nearestEnemyGap3D: number | null;
  nearestEnemyCode: string | null;
}

/**
 * Resolves the standable floor elevation `z` at `pos` for a Left-Hand Path redeploy,
 * preferring `explicitZ` / `preferredZ` if valid, otherwise choosing the highest valid walkable floor.
 */
export function resolveLeftHandPathLandingZ(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  pos: Point2D,
  rot: number,
  explicitZ?: number | null
): number {
  const effHeight = profile.silhouetteHeight;
  const floors = getStackedWalkableFloorsAtPoint(
    pos,
    effHeight,
    state.terrain,
    ruleset.movement
  );
  if (typeof explicitZ === "number" && Number.isFinite(explicitZ)) {
    return roundCoord(explicitZ);
  }
  if (floors.length === 0) return 0;

  // Prefer highest floor where the base has valid overhang support (<= maxLedgeOverhangRatio)
  const maxOverhang = ruleset.movement.maxLedgeOverhangRatio ?? 0.35;
  for (let i = floors.length - 1; i >= 0; i--) {
    const z = floors[i];
    if (Math.abs(z) <= 1e-4) {
      return 0;
    }
    const sup = computeBaseSupportAtElevation(
      pos,
      rot,
      profile.base,
      z,
      state.terrain,
      ruleset.movement
    );
    if (sup.overhangRatio <= maxOverhang + 1e-3) {
      return roundCoord(z);
    }
  }
  return roundCoord(floors[0]);
}

/**
 * Strict v1.1 validator for `Left-Hand Path` redeploy destination:
 * 1. Within board bounds.
 * 2. Within `<= 24.0"` (3D base-to-base) of teleport origin.
 * 3. Does not overlap impassable terrain interior, non-standable walls, other live units,
 *    or straddle a `-2"` sunken trench rim.
 * 4. In contact with a terrain piece (standing on a walkable terrain piece OR base rim
 *    within `<= 0.05"` contact of a terrain piece at matching elevation).
 * 5. Strictly `> 1.0"` (3D base-to-base) from all live enemy models.
 */
export function validateLeftHandPathDestination(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  candidatePos: Point2D;
  explicitZ?: number | null;
  rot?: number;
  originPos?: { x: number; y: number; z: number };
}): LeftHandPathValidationResult {
  const { state, ruleset, unitId, candidatePos } = input;
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  const fallbackOrigin = input.originPos ?? {
    x: u?.x ?? 0,
    y: u?.y ?? 0,
    z: u?.z ?? 0,
  };

  if (!profile || !u) {
    return {
      valid: false,
      reason: "Unit not found.",
      originPos: fallbackOrigin,
      destPos: { x: candidatePos.x, y: candidatePos.y, z: 0 },
      gap2DFromOrigin: 0,
      gap3DFromOrigin: 0,
      contactTerrainId: null,
      contactTerrainLabel: null,
      nearestEnemyGap3D: null,
      nearestEnemyCode: null,
    };
  }

  const rot = normalizeDegrees(input.rot ?? u.rot);
  const destX = roundCoord(candidatePos.x);
  const destY = roundCoord(candidatePos.y);
  const destZ = resolveLeftHandPathLandingZ(
    state,
    ruleset,
    profile,
    { x: destX, y: destY },
    rot,
    input.explicitZ
  );
  const destPos = { x: destX, y: destY, z: destZ };
  const originPos = {
    x: roundCoord(fallbackOrigin.x),
    y: roundCoord(fallbackOrigin.y),
    z: roundCoord(fallbackOrigin.z),
  };

  const footprint = { center: { x: destX, y: destY }, rot, base: profile.base };
  const originFootprint = {
    center: { x: originPos.x, y: originPos.y },
    rot: u.rot,
    base: profile.base,
  };
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    u,
    ruleset.statusFlags
  );

  const gap2DFromOrigin = roundCoord(
    measureBaseEdgeGap2D(originFootprint, footprint).gap2D
  );
  const gap3DFromOrigin = roundCoord(
    measureBaseEdgeGap3D(gap2DFromOrigin, originPos.z, destZ)
  );

  // Measure nearest enemy distance (useful both for validation and UI feedback)
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  let nearestEnemyGap3D: number | null = null;
  let nearestEnemyCode: string | null = null;
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(footprint, {
      center: { x: eu.x, y: eu.y },
      rot: eu.rot,
      base: ep.base,
    }).gap2D;
    const g3 = roundCoord(measureBaseEdgeGap3D(g2, destZ, eu.z));
    if (nearestEnemyGap3D === null || g3 < nearestEnemyGap3D) {
      nearestEnemyGap3D = g3;
      nearestEnemyCode = ep.code;
    }
  }

  const failWith = (reason: string): LeftHandPathValidationResult => ({
    valid: false,
    reason,
    originPos,
    destPos,
    gap2DFromOrigin,
    gap3DFromOrigin,
    contactTerrainId: null,
    contactTerrainLabel: null,
    nearestEnemyGap3D,
    nearestEnemyCode,
  });

  // 1. Board bounds check
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  if (
    destX < supX - 1e-3 ||
    destX > state.board.width - supX + 1e-3 ||
    destY < supY - 1e-3 ||
    destY > state.board.height - supY + 1e-3
  ) {
    return failWith("Destination is outside battlefield bounds.");
  }

  // 2. Range check (<= 24.0" base-to-base)
  if (gap3DFromOrigin > LEFT_HAND_PATH_RANGE_INCHES + 1e-4) {
    return failWith(
      `Out of range (${gap3DFromOrigin.toFixed(1)}" > ${LEFT_HAND_PATH_RANGE_INCHES.toFixed(
        1
      )}").`
    );
  }

  // 3. Impassable / wall / non-standable barrier interior overlap check
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? [];
  for (const piece of state.terrain) {
    const isImpassable =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(piece, destZ, effHeight, impassableTag);
    const isBarrier =
      isNonStandableBarrierPiece(piece) &&
      doesImpassableOrBarrierBlockAtZ(piece, destZ, effHeight, impassableTag);
    const isSolidAbove =
      piece.floorZ > destZ + freeStep + 1e-4 &&
      (piece.undersideZ === undefined ||
        destZ + effHeight > piece.undersideZ + 1e-4) &&
      !piece.tags.includes("ladder") &&
      !piece.tags.some((t) => slopeTags.includes(t));

    if (
      (isImpassable || isBarrier || isSolidAbove) &&
      areBaseAndPolygonOverlapping2D(footprint, piece.points)
    ) {
      return failWith(`Overlaps impassable terrain / wall (${piece.label}).`);
    }
  }

  // 4. Sunken trench rim straddle check & elevated ledge support check
  if (
    !isFootprintCleanAgainstSunkenTrenches(
      footprint,
      destZ,
      state.terrain,
      ruleset.movement.trenchTag
    )
  ) {
    return failWith("Cannot straddle a sunken trench rim.");
  }
  if (destZ > 0.05) {
    const sup = computeBaseSupportAtElevation(
      { x: destX, y: destY },
      rot,
      profile.base,
      destZ,
      state.terrain,
      ruleset.movement
    );
    const maxOverhang = ruleset.movement.maxLedgeOverhangRatio ?? 0.35;
    if (sup.overhangRatio > maxOverhang + 1e-3) {
      return failWith("Insufficient elevated floor support (>35% overhang).");
    }
  }

  // 5. Overlap with other live units check
  for (const s of ["south", "north"] as const) {
    for (const op of state.rosters[s].profiles) {
      if (op.id === unitId) continue;
      const ou = state.units[op.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      const otherH = getEffectiveSilhouetteHeight(op, ou, ruleset.statusFlags);
      const zOverlap =
        destZ < ou.z + otherH - 1e-4 && ou.z < destZ + effHeight - 1e-4;
      if (!zOverlap) continue;
      if (
        areBasesOverlapping2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: op.base,
        })
      ) {
        return failWith(`Overlaps unit [${op.code}] ${op.name}.`);
      }
    }
  }

  // 6. Enemy clearance check (strictly > 1.0" 3D base-to-base)
  const meleeClearance = ruleset.movement.meleeRangeInches ?? 1.0;
  if (
    nearestEnemyGap3D !== null &&
    nearestEnemyGap3D <= meleeClearance + 1e-4
  ) {
    return failWith(
      `Must be >${meleeClearance.toFixed(1)}" from enemies ([${
        nearestEnemyCode ?? "Enemy"
      }] is ${nearestEnemyGap3D.toFixed(2)}").`
    );
  }

  // 7. Terrain-piece contact check (standing on walkable terrain piece OR base rim within <= 0.05")
  let contactPiece: TerrainPiece | null = null;
  let bestContactScore = Number.POSITIVE_INFINITY;

  for (const piece of state.terrain) {
    if (!isTerrainEligibleForLeftHandPathContact(piece)) continue;
    if (
      piece.undersideZ !== undefined &&
      destZ + effHeight <= piece.undersideZ + 1e-4
    ) {
      // Suspended bridge strictly overhead without touching Hunter's silhouette
      continue;
    }

    const pieceTopZ =
      piece.floorZ < -1e-5
        ? Math.max(0, piece.blockingZ)
        : Math.max(piece.floorZ, piece.blockingZ);
    const pieceLowZ =
      piece.undersideZ ?? (piece.floorZ < -1e-5 ? piece.floorZ : 0);

    // Must vertically interact with the Hunter's standing elevation or silhouette
    const touchesStandingZ =
      Math.abs(piece.floorZ - destZ) <= 0.55 ||
      (pieceTopZ >= destZ - 0.1 && pieceLowZ <= destZ + effHeight + 0.1);
    if (!touchesStandingZ) continue;

    const overlapping = areBaseAndPolygonOverlapping2D(footprint, piece.points);
    if (overlapping) {
      // Standing on/in a walkable terrain piece (floor, trench, crater, hill, barbed wire, etc.)
      if (0 < bestContactScore) {
        bestContactScore = 0;
        contactPiece = piece;
      }
      continue;
    }

    const rimGap = measureBaseToPolygonGap2D(footprint, piece.points);
    if (rimGap <= LEFT_HAND_PATH_CONTACT_TOLERANCE_INCHES + 1e-4) {
      if (rimGap < bestContactScore) {
        bestContactScore = rimGap;
        contactPiece = piece;
      }
    }
  }

  if (!contactPiece) {
    return failWith(
      'Must be in contact with a terrain piece (on terrain or rim ≤0.05").'
    );
  }

  return {
    valid: true,
    reason: null,
    originPos,
    destPos,
    gap2DFromOrigin,
    gap3DFromOrigin,
    contactTerrainId: contactPiece.id,
    contactTerrainLabel: contactPiece.compoundLabel ?? contactPiece.label,
    nearestEnemyGap3D,
    nearestEnemyCode,
  };
}

/**
 * Interactive cursor helper: when hovering slightly into a solid wall/landmark edge (or just
 * ~0.06..0.22" outside a wall rim), gently snaps flush (`0.01"` outside) so players don't have
 * to pixel-hunt `0.05"` contact on walls, while keeping open ground far from terrain untouched.
 */
export function snapLeftHandPathCursor(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  cursorWorld: Point2D;
  rot?: number;
}): Point2D {
  const { state, ruleset, unitId, cursorWorld } = input;
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u) return cursorWorld;

  const rot = normalizeDegrees(input.rot ?? u.rot);
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    u,
    ruleset.statusFlags
  );
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const candidateZ = resolveLeftHandPathLandingZ(
    state,
    ruleset,
    profile,
    cursorWorld,
    rot
  );

  // If cursor slightly clips a blocking wall/landmark, push out via MTV to flush contact!
  const fp = { center: cursorWorld, rot, base: profile.base };
  for (const piece of state.terrain) {
    if (
      !(
        piece.tags.includes(impassableTag) || isNonStandableBarrierPiece(piece)
      ) ||
      !doesImpassableOrBarrierBlockAtZ(piece, candidateZ, effHeight, impassableTag)
    ) {
      continue;
    }
    if (areBaseAndPolygonOverlapping2D(fp, piece.points)) {
      const mtv = computeBasePolygonOverlapMTV(fp, piece.points);
      if (mtv) {
        const mag = Math.hypot(mtv.x, mtv.y);
        const { rx, ry } = getBaseRadiiInches(profile.base);
        if (mag > 1e-4 && mag <= Math.max(rx, ry) * 1.5) {
          return {
            x: roundCoord(cursorWorld.x + mtv.x),
            y: roundCoord(cursorWorld.y + mtv.y),
          };
        }
      }
    }
  }
  return { x: roundCoord(cursorWorld.x), y: roundCoord(cursorWorld.y) };
}

/**
 * Lists terrain piece IDs within `24.0"` base-to-base reach of `originCenter` for subtle canvas highlight.
 */
export function getTerrainIdsWithinLeftHandPathRange(
  state: MatchState,
  profile: UnitProfile,
  originCenter: Point2D
): string[] {
  const { rx, ry } = getBaseRadiiInches(profile.base);
  const maxReachFromCenter =
    LEFT_HAND_PATH_RANGE_INCHES + Math.max(rx, ry) * 2 + 0.1;
  const ids: string[] = [];

  for (const piece of state.terrain) {
    if (!isTerrainEligibleForLeftHandPathContact(piece)) continue;
    if (
      pointInPolygon(originCenter, piece.points) ||
      distanceToPolygonEdges(originCenter, piece.points) <= maxReachFromCenter
    ) {
      ids.push(piece.id);
    }
  }
  return ids;
}

/**
 * Builds the 100% rules-agnostic `RedeployOverlaySpec` consumed by `BattlefieldCanvas` / `drawOverlays.ts`.
 */
export function buildLeftHandPathOverlaySpec(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  originPos: { x: number; y: number; z: number };
  cursorWorld: Point2D | null;
}): RedeployOverlaySpec | null {
  const { state, ruleset, unitId, originPos, cursorWorld } = input;
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u) return null;

  const { rx, ry } = getBaseRadiiInches(profile.base);
  const unitR = Math.max(rx, ry);
  const rangeRadiusFromOriginCenterInches = roundCoord(
    unitR + LEFT_HAND_PATH_RANGE_INCHES + unitR
  );
  const highlightTerrainIds = getTerrainIdsWithinLeftHandPathRange(
    state,
    profile,
    originPos
  );

  let ghost: RedeployOverlaySpec["ghost"] = null;
  if (cursorWorld) {
    const snapped = snapLeftHandPathCursor({
      state,
      ruleset,
      unitId,
      cursorWorld,
    });
    const check = validateLeftHandPathDestination({
      state,
      ruleset,
      unitId,
      candidatePos: snapped,
      originPos,
    });
    const badgeText = check.valid
      ? `✓ Legal ${check.gap3DFromOrigin.toFixed(1)}" • ${
          check.contactTerrainLabel ?? "Terrain"
        }${check.destPos.z !== 0 ? ` (Z ${check.destPos.z > 0 ? "+" : ""}${check.destPos.z.toFixed(1)}")` : ""}`
      : `⛔ ${check.reason ?? "Illegal Destination"}`;

    ghost = {
      center: { x: check.destPos.x, y: check.destPos.y },
      z: check.destPos.z,
      rot: u.rot,
      base: profile.base,
      side: profile.side,
      code: profile.code,
      valid: check.valid,
      badgeText,
      contactTerrainLabel: check.contactTerrainLabel,
    };
  }

  return {
    unitId,
    originCenter: { x: originPos.x, y: originPos.y },
    originZ: originPos.z,
    rangeRadiusFromOriginCenterInches,
    rangeLabel: `🌀 24.0" Left-Hand Path`,
    highlightTerrainIds,
    ghost,
  };
}
