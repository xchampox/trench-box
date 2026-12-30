import {
  baseSupportRadiusInWorldDir,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  pointInBase,
  resolveLandingPosition3D,
  roundCoord,
  type UnitFootprint3D,
} from "../geometry";
import type {
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  StatusFlagDef,
  UnitProfile,
  UnitState,
} from "../types";

export type ScoutReachabilityTier = "move" | "move_dash" | "scout";

export interface ScoutGhostPose {
  unitId: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  orderIndex: number;
}

export type ScoutExposureStatusTag =
  | "CLEAR"
  | "COVER"
  | "CLEAR (IGN. COVER)"
  | "INDIRECT (NO LOS)";

export type ScoutOutgoingStatusTag = ScoutExposureStatusTag | "BLOCKED";

export type ScoutTradeDirection =
  | "can_shoot_only"
  | "mutual_trade"
  | "exposed_only";

export type ScoutTradeCoverTag = "CLEAR" | "COVER" | "CLEAR (IGN. COVER)";

export interface ScoutTradeSpoke {
  focusedUnitId: string;
  opponentUnitId: string;
  opponentCode: string;
  opponentSide: Side;
  fromPoint: Point2D;
  toPoint: Point2D;
  direction: ScoutTradeDirection;
  gap3D: number;
  hasCover: boolean;
  ignoresCover: boolean;
  statusTag: ScoutTradeCoverTag;
  outgoingActionLabel?: string;
  incomingActionLabel?: string;
  outgoingHasCover?: boolean;
  incomingHasCover?: boolean;
}

export interface ScoutIndirectThreatInfo {
  attackerUnitId: string;
  attackerCode: string;
  attackerSide: Side;
  actionLabel: string;
  rangeInches: number;
  gap3D: number;
}

export interface ScoutExposureSpoke {
  shooterUnitId: string;
  shooterCode: string;
  shooterSide: Side;
  fromPoint: Point2D;
  toPoint: Point2D;
  gap3D: number;
  hasCover: boolean;
  ignoresCover?: boolean;
  isIndirectNoLoS?: boolean;
  statusTag?: ScoutExposureStatusTag;
  losStatus: "CLEAR" | "PARTIAL" | "BLOCKED";
  bestActionLabel: string;
}

export interface ScoutOutgoingPreviewLine {
  fromUnitId: string;
  toUnitId: string;
  fromPoint: Point2D;
  toPoint: Point2D;
  gap3D: number;
  hasCover: boolean;
  ignoresCover?: boolean;
  isIndirectNoLoS?: boolean;
  statusTag?: ScoutOutgoingStatusTag;
  legal: boolean;
  losStatus: "CLEAR" | "PARTIAL" | "BLOCKED";
  actionLabel: string;
}

export interface ScoutGhostRenderInfo {
  pose: ScoutGhostPose;
  reachTier: ScoutReachabilityTier;
  reachLabel: string;
  isFocused: boolean;
}

export interface ScoutCanvasOverlaySpec {
  ghosts: ScoutGhostRenderInfo[];
  focusedUnitId: string | null;
  hoveredTargetUnitId?: string | null;
  /** Merged single-per-pair bidirectional True-LoS trade spokes (`→ / ↔ / ←`). */
  tradeSpokes?: ScoutTradeSpoke[];
  /** Wall-blocked No-LoS threats kept strictly off `<canvas>` and surfaced inside `#scout-ghost-pill`. */
  indirectNoLosThreats?: ScoutIndirectThreatInfo[];
  incomingSpokes: ScoutExposureSpoke[];
  outgoingLine: ScoutOutgoingPreviewLine | null;
}

export interface ScoutModeEligibilityInput {
  state: MatchState;
  refereeOverride: boolean;
  isGameplayDispatchLocked: boolean;
  isReplayActive: boolean;
  isShowcasePlaying: boolean;
  isCleanHud: boolean;
  hasCombatTargeting: boolean;
  hasCanvasPickMode: boolean;
}

/**
 * Rules-agnostic eligibility gate for transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`):
 * Enabled strictly during `"activation"` phase when no unit is currently activated (`activeActivation == null`),
 * no `pendingReaction` is open, `refereeOverride === false`, gameplay dispatch is unlocked (human turn),
 * and neither Replay nor Showcase Auto-Play / Clean HUD / Combat Targeting / Canvas Pick Mode is active.
 */
export function isPreActivationScoutModeEligible(
  input: ScoutModeEligibilityInput
): boolean {
  if (input.refereeOverride) return false;
  if (input.isGameplayDispatchLocked) return false;
  if (input.isReplayActive) return false;
  if (input.isShowcasePlaying || input.isCleanHud) return false;
  if (input.hasCombatTargeting || input.hasCanvasPickMode) return false;
  if (input.state.scenarioState?.phase !== "activation") return false;
  if (input.state.activeActivation != null) return false;
  if (input.state.pendingReaction != null) return false;
  return true;
}

function findUnitProfileInState(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

/**
 * Fast, read-only shallow projection substituting `{ x, y, z, rot }` for every parked
 * scout ghost (zero `structuredClone`, zero `MatchState` mutation).
 * Automatically vacates each ghosted unit's real origin coordinates so subsequent ghosts,
 * `computeLoS25D` body-core cylinders, `1"` melee engagement checks, Cover/Elevation modifiers,
 * and positional auras evaluate cleanly against the combined multi-ghost board.
 */
export function buildProjectedScoutState(
  state: MatchState,
  scoutGhosts: ReadonlyMap<string, ScoutGhostPose> | readonly ScoutGhostPose[]
): MatchState {
  const entries: Iterable<ScoutGhostPose> = Array.isArray(scoutGhosts)
    ? scoutGhosts
    : (scoutGhosts as ReadonlyMap<string, ScoutGhostPose>).values();
  let nextUnits: Record<string, UnitState> | null = null;

  for (const ghost of entries) {
    const existing = state.units[ghost.unitId];
    if (!existing) continue;
    if (!nextUnits) {
      nextUnits = { ...state.units };
    }
    nextUnits[ghost.unitId] = {
      ...existing,
      x: roundCoord(ghost.x),
      y: roundCoord(ghost.y),
      z: roundCoord(ghost.z),
      rot: roundCoord(ghost.rot),
    };
  }

  if (!nextUnits) return state;
  return {
    ...state,
    units: nextUnits,
  };
}

/**
 * Collects active non-OoA unit footprints in the projected multi-ghost board layout
 * (excluding `excludeUnitId`) for non-overlapping ghost placement snapping.
 */
export function collectProjectedScoutBlockers(
  projectedState: MatchState,
  statusFlags: StatusFlagDef[],
  excludeUnitId: string
): UnitFootprint3D[] {
  const blockers: UnitFootprint3D[] = [];
  for (const side of ["south", "north"] as const) {
    for (const prof of projectedState.rosters[side].profiles) {
      if (prof.id === excludeUnitId) continue;
      const u = projectedState.units[prof.id];
      if (!u || isUnitNonBlocking(u, statusFlags)) continue;
      blockers.push({
        id: prof.id,
        side: prof.side,
        center: { x: u.x, y: u.y },
        z: u.z,
        rot: u.rot,
        base: prof.base,
        effHeight: getEffectiveSilhouetteHeight(prof, u, statusFlags),
      });
    }
  }
  return blockers;
}

/**
 * Snaps a candidate scout ghost drop point inside board bounds `[R, W - R] x [R, H - R]`,
 * snaps `z` to the standable 2.5D `floorZ` at `(x, y)` (never perching on `non_standable`
 * walls or blocking pillars), and resolves flush non-overlap outside every other occupied
 * unit pose in the projected multi-ghost layout.
 */
export function snapScoutGhostPose(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  scoutGhosts: ReadonlyMap<string, ScoutGhostPose>;
  unitId: string;
  desiredPos: Point2D;
  desiredRot?: number;
  orderIndex: number;
}): ScoutGhostPose | null {
  const { state, ruleset, scoutGhosts, unitId, desiredPos, orderIndex } = input;
  const profile = findUnitProfileInState(state, unitId);
  const realUnit = state.units[unitId];
  if (!profile || !realUnit) return null;
  if (isUnitNonBlocking(realUnit, ruleset.statusFlags)) return null;

  const rot = roundCoord(input.desiredRot ?? realUnit.rot);
  const halfExtX = baseSupportRadiusInWorldDir(rot, profile.base, {
    x: 1,
    y: 0,
  });
  const halfExtY = baseSupportRadiusInWorldDir(rot, profile.base, {
    x: 0,
    y: 1,
  });
  const minX = Math.min(halfExtX, state.board.width * 0.5);
  const maxX = Math.max(minX, state.board.width - halfExtX);
  const minY = Math.min(halfExtY, state.board.height * 0.5);
  const maxY = Math.max(minY, state.board.height - halfExtY);

  const clampedCandidate: Point2D = {
    x: Math.max(minX, Math.min(maxX, desiredPos.x)),
    y: Math.max(minY, Math.min(maxY, desiredPos.y)),
  };

  const projectedOthers = buildProjectedScoutState(state, scoutGhosts);
  const blockers = collectProjectedScoutBlockers(
    projectedOthers,
    ruleset.statusFlags,
    unitId
  );
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    realUnit,
    ruleset.statusFlags
  );

  const landed = resolveLandingPosition3D({
    candidate: clampedCandidate,
    rot,
    base: profile.base,
    effHeight,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    approachFrom: { x: realUnit.x, y: realUnit.y },
  });

  const finalX = roundCoord(Math.max(minX, Math.min(maxX, landed.pos.x)));
  const finalY = roundCoord(Math.max(minY, Math.min(maxY, landed.pos.y)));
  const finalZ = roundCoord(landed.z);

  return {
    unitId,
    x: finalX,
    y: finalY,
    z: finalZ,
    rot,
    orderIndex,
  };
}

/**
 * Hit-tests parked scout ghost discs at a world point (focused ghost first, then reverse orderIndex).
 */
export function hitTestScoutGhosts(
  world: Point2D,
  scoutGhosts: ReadonlyMap<string, ScoutGhostPose>,
  state: MatchState,
  focusedUnitId: string | null
): ScoutGhostPose | null {
  if (scoutGhosts.size === 0) return null;
  const ordered = Array.from(scoutGhosts.values()).sort((a, b) => {
    if (a.unitId === focusedUnitId) return -1;
    if (b.unitId === focusedUnitId) return 1;
    return b.orderIndex - a.orderIndex;
  });
  for (const ghost of ordered) {
    const profile = findUnitProfileInState(state, ghost.unitId);
    if (!profile) continue;
    if (
      pointInBase(
        world,
        { x: ghost.x, y: ghost.y },
        ghost.rot,
        profile.base
      )
    ) {
      return ghost;
    }
  }
  return null;
}

/**
 * Hit-tests opposing non-OoA units at their `projectedState` pose (ghost pose for ghosted
 * units, real pose for un-ghosted units — skipping vacated real origins of ghosted units).
 */
export function hitTestProjectedOpposingUnit(
  world: Point2D,
  scoutGhosts: ReadonlyMap<string, ScoutGhostPose>,
  state: MatchState,
  focusedUnitId: string,
  statusFlags: readonly StatusFlagDef[]
): string | null {
  const focusedProfile = findUnitProfileInState(state, focusedUnitId);
  if (!focusedProfile) return null;
  const oppSide: Side = focusedProfile.side === "south" ? "north" : "south";
  const projectedState = buildProjectedScoutState(state, scoutGhosts);

  // Prefer ghosted opposing units first so overlapping hit tests stay intuitive
  const oppProfiles = projectedState.rosters[oppSide].profiles;
  for (const preferGhost of [true, false]) {
    for (const prof of oppProfiles) {
      const hasGhost = scoutGhosts.has(prof.id);
      if (hasGhost !== preferGhost) continue;
      const u = projectedState.units[prof.id];
      if (!u || isUnitNonBlocking(u, statusFlags)) continue;
      if (pointInBase(world, { x: u.x, y: u.y }, u.rot, prof.base)) {
        return prof.id;
      }
    }
  }
  return null;
}
