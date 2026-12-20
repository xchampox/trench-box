import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  distance2D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInBase,
  roundCoord,
} from "../../engine/geometry";
import type {
  LoSUnitOccluder25D,
  MatchState,
  MoveLoSOriginStage,
  MoveLoSSightlineResult,
  MoveLoSSightlineTarget,
  Point2D,
  RulesetConstants,
  Side,
  StatusFlagDef,
  UnitState,
  UnitThreatProfileSpec,
} from "../../engine/types";
import {
  evaluateMove,
  type EvaluateMoveOptions,
  type MoveEvaluationIntent,
  type MoveEvaluationResult,
} from "./activationRules";
import {
  evaluateAttack,
  extractUnitCombatActions,
  type AttackEvaluationResult,
  type UnitCombatActionOption,
} from "./combatRules";
import { isUnitCurrentlyHiddenOrFaded } from "./factions/hereticLegionPassives";

export {
  evaluateMove,
  type EvaluateMoveOptions,
  type MoveEvaluationIntent,
  type MoveEvaluationResult,
};

export interface MoveLoSSightlineTargetExtended extends MoveLoSSightlineTarget {
  /** Net Ranged ±DICE modifier from Court Greed/Lust/Envy/Gluttony rules evaluated at the ghost pose. */
  courtRangedDiceMod?: number;
  /** Breakdown labels mirroring `combatRules.ts` Ranged modifiers at the ghost pose. */
  courtRangedModifiers?: Array<{ label: string; value: number }>;
}

export interface MoveLoSSightlineResultExtended extends MoveLoSSightlineResult {
  targets: MoveLoSSightlineTargetExtended[];
}

function isEligibleMoveLoSRangedAction(
  action: UnitCombatActionOption
): action is UnitCombatActionOption & { rangeInches: number } {
  if (action.actionMode === "fight" || action.isPistolInMelee) return false;
  if (typeof action.rangeInches !== "number" || action.rangeInches <= 0) {
    return false;
  }
  if (!action.requiresLoS) return false;
  return Boolean(
    action.isRangedAttack ||
      action.isGrenade ||
      action.isBurningInferno ||
      action.isLightOfSamael ||
      action.isDispassionateGaze
  );
}

function coverEffectRank(
  effect: "none" | "penalty" | "inverted" | "ignored"
): number {
  if (effect === "inverted") return 3;
  if (effect === "none" || effect === "ignored") return 2;
  return 1;
}

export interface ComputeMoveLoSSightlinesInput {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  originPos: { x: number; y: number; z: number; rot: number };
  originStage: MoveLoSOriginStage;
}

/**
 * Computes zero-clutter live 2.5D ranged sightlines from a dragged or parked ghost pose
 * (`originPos`) to all live (non-OoA) enemy units that are BOTH in 2.5D LoS (`computeLoS25D`)
 * AND within max ranged weapon / grenade / ranged Goetic attack spell range.
 *
 * Returns `null` when the unit carries no eligible ranged weapon, grenade, or ranged Goetic spell.
 */
export function computeMoveLoSSightlines(
  input: ComputeMoveLoSSightlinesInput
): MoveLoSSightlineResultExtended | null {
  const { state, ruleset, unitId, originPos, originStage } = input;
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const currentState = state.units[unitId];
  if (!profile || !currentState) return null;

  const actions = extractUnitCombatActions(state, ruleset, unitId, {
    ignoreActivationLocks: true,
  });
  const rangedActions = actions.filter(isEligibleMoveLoSRangedAction);
  if (rangedActions.length === 0) return null;

  let maxWeaponRangeInches = 0;
  for (const a of rangedActions) {
    if (a.rangeInches > maxWeaponRangeInches) {
      maxWeaponRangeInches = a.rangeInches;
    }
  }
  if (maxWeaponRangeInches <= 0) return null;

  const virtualObserverState: UnitState = {
    ...currentState,
    x: roundCoord(originPos.x),
    y: roundCoord(originPos.y),
    z: roundCoord(originPos.z),
    rot: roundCoord(originPos.rot),
  };

  const obsRadii = getBaseRadiiInches(profile.base);
  const obsMaxR = Math.max(obsRadii.rx, obsRadii.ry);
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const infiniteHeightTags = ruleset.los?.infiniteHeightTags;

  const targets: MoveLoSSightlineTargetExtended[] = [];
  // Exclude active moving unit's pre-move body so a unit never blocks its own stagedMove / Move LoS ghost!
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [unitId]
  );

  for (const targetProfile of state.rosters[oppSide].profiles) {
    const targetState = state.units[targetProfile.id];
    if (!targetState || isUnitNonBlocking(targetState, ruleset.statusFlags)) {
      continue;
    }
    // Hidden Death Commando / Faded Abyssal Commando cannot be chosen as direct Ranged target
    // unless the observer (or its Move LoS origin ghost) is within 1.5" base-edge (reveals stealth!)
    if (isUnitCurrentlyHiddenOrFaded(state, ruleset, targetProfile, targetState)) {
      const ghostGap2D = measureBaseEdgeGap2D(
        {
          center: { x: virtualObserverState.x, y: virtualObserverState.y },
          rot: virtualObserverState.rot,
          base: profile.base,
        },
        {
          center: { x: targetState.x, y: targetState.y },
          rot: targetState.rot,
          base: targetProfile.base,
        }
      ).gap2D;
      const ghostGap3D = measureBaseEdgeGap3D(
        ghostGap2D,
        virtualObserverState.z,
        targetState.z
      );
      if (ghostGap3D > 1.5 + 1e-4) {
        continue;
      }
    }

    // Fast center-to-center cull before running 2.5D LoS raycast
    const tgtRadii = getBaseRadiiInches(targetProfile.base);
    const tgtMaxR = Math.max(tgtRadii.rx, tgtRadii.ry);
    const centerDist2D = distance2D(virtualObserverState, targetState);
    if (centerDist2D - obsMaxR - tgtMaxR > maxWeaponRangeInches + 0.5) {
      continue;
    }

    const los = computeLoS25D({
      observerProfile: profile,
      observerState: virtualObserverState,
      targetProfile,
      targetState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags,
      unitOccluders,
    });

    if (los.status === "BLOCKED") continue;
    if (los.gap3D > maxWeaponRangeInches + 1e-4) continue;

    const inRangeActions = rangedActions.filter(
      (a) =>
        a.rangeInches >= los.gap3D - 1e-4 &&
        (!a.minRangeInches || los.gap3D >= a.minRangeInches - 1e-4)
    );
    if (inRangeActions.length === 0) continue;

    // Pick best in-range weapon/spell via shared `evaluateAttack` at the ghost `originPos`:
    // prefer Short Range / IGNORE LONG RANGE solid lines, then Cover inversion/ignore,
    // then primary ranged attacks, then longest range.
    interface CandidateScore {
      action: UnitCombatActionOption & { rangeInches: number };
      evalResult: AttackEvaluationResult;
    }

    let best: CandidateScore | null = null;
    for (const action of inRangeActions) {
      const evalResult = evaluateAttack({
        state,
        ruleset,
        attackerId: unitId,
        action,
        targetUnitId: targetProfile.id,
        attackerPoseOverride: virtualObserverState,
        subAttackIndex: 0,
        lightweightSightlineOnly: true,
      });
      if (!evalResult) continue;

      if (!best) {
        best = { action, evalResult };
        continue;
      }

      const betterSolid =
        Number(evalResult.isSolidLine) - Number(best.evalResult.isSolidLine);
      if (betterSolid !== 0) {
        if (betterSolid > 0) {
          best = { action, evalResult };
        }
        continue;
      }

      const betterCover =
        coverEffectRank(evalResult.coverEffect) -
        coverEffectRank(best.evalResult.coverEffect);
      if (betterCover !== 0) {
        if (betterCover > 0) {
          best = { action, evalResult };
        }
        continue;
      }

      const betterRanged =
        Number(action.isRangedAttack) - Number(best.action.isRangedAttack);
      if (betterRanged !== 0) {
        if (betterRanged > 0) {
          best = { action, evalResult };
        }
        continue;
      }

      if (action.rangeInches > best.action.rangeInches) {
        best = { action, evalResult };
      }
    }

    if (!best) continue;

    const courtRangedModifiers = best.evalResult.factionRangedPreviewModifiers;
    const courtRangedDiceMod = best.evalResult.factionRangedPreviewDiceMod;

    targets.push({
      targetUnitId: targetProfile.id,
      targetCode: targetProfile.code,
      fromPoint: los.p1,
      toPoint: los.p2,
      horizGap: roundCoord(los.horizGap),
      gap3D: roundCoord(los.gap3D),
      losStatus: los.status,
      bestActionLabel: best.action.shortLabel,
      maxRangeInches: best.action.rangeInches,
      isSolidLine: best.evalResult.isSolidLine,
      isLongRange: best.evalResult.legality.isLongRange,
      ignoresLongRange: best.evalResult.ignoresLongRange,
      hasCover: best.evalResult.cover.hasCover,
      coverEffect: best.evalResult.coverEffect,
      hasElevatedBonus: best.evalResult.hasElevatedBonus,
      ...(courtRangedModifiers.length > 0
        ? { courtRangedDiceMod, courtRangedModifiers }
        : {}),
    });
  }

  return {
    unitId,
    originStage,
    originPos: {
      x: virtualObserverState.x,
      y: virtualObserverState.y,
      z: virtualObserverState.z,
      rot: virtualObserverState.rot,
    },
    maxWeaponRangeInches,
    targets,
  };
}

/**
 * Resolves the active Two-Stage Move LoS origin handoff:
 * - Stage 1 (`effectiveMoveDist <= currentLegalMoveBudget` and not awaiting Dash unlock):
 *   casts sightlines from the legal Move Stop Ghost (`landingPos`, `landingZ`).
 * - Stage 2 (`effectiveMoveDist > currentLegalMoveBudget` or awaiting Dash unlock):
 *   seamlessly hands off sightline origin to the free-roam Scout Ghost (`scoutPos`, `scoutZ`),
 *   classifying `"dash"` when within `combinedMoveDashBudget` and `"beyond_dash"` beyond it.
 */
export function resolveTwoStageMoveLoSOrigin(input: {
  landingPos: Point2D;
  landingZ: number;
  scoutPos: Point2D;
  scoutZ: number;
  rot: number;
  effectiveMoveDist: number;
  currentLegalMoveBudget: number;
  combinedMoveDashBudget: number | null;
  awaitingDashUnlock?: boolean;
}): {
  originStage: MoveLoSOriginStage;
  originPos: { x: number; y: number; z: number; rot: number };
} {
  const {
    landingPos,
    landingZ,
    scoutPos,
    scoutZ,
    rot,
    effectiveMoveDist,
    currentLegalMoveBudget,
    combinedMoveDashBudget,
    awaitingDashUnlock,
  } = input;

  if (awaitingDashUnlock) {
    const withinDash =
      combinedMoveDashBudget !== null &&
      effectiveMoveDist <= combinedMoveDashBudget + 1e-4;
    return {
      originStage: withinDash ? "dash" : "beyond_dash",
      originPos: {
        x: roundCoord(scoutPos.x),
        y: roundCoord(scoutPos.y),
        z: roundCoord(scoutZ),
        rot: roundCoord(rot),
      },
    };
  }

  if (effectiveMoveDist <= currentLegalMoveBudget + 1e-4) {
    return {
      originStage: "move",
      originPos: {
        x: roundCoord(landingPos.x),
        y: roundCoord(landingPos.y),
        z: roundCoord(landingZ),
        rot: roundCoord(rot),
      },
    };
  }

  const withinDashBubble =
    combinedMoveDashBudget !== null &&
    combinedMoveDashBudget > currentLegalMoveBudget + 1e-4 &&
    effectiveMoveDist <= combinedMoveDashBudget + 1e-4;

  return {
    originStage: withinDashBubble ? "dash" : "beyond_dash",
    originPos: {
      x: roundCoord(scoutPos.x),
      y: roundCoord(scoutPos.y),
      z: roundCoord(scoutZ),
      rot: roundCoord(rot),
    },
  };
}

export function computeTwoStageMoveLoSSightlines(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  landingPos: Point2D;
  landingZ: number;
  scoutPos: Point2D;
  scoutZ: number;
  rot: number;
  effectiveMoveDist: number;
  currentLegalMoveBudget: number;
  combinedMoveDashBudget: number | null;
  awaitingDashUnlock?: boolean;
}): MoveLoSSightlineResultExtended | null {
  const resolved = resolveTwoStageMoveLoSOrigin(input);
  return computeMoveLoSSightlines({
    state: input.state,
    ruleset: input.ruleset,
    unitId: input.unitId,
    originPos: resolved.originPos,
    originStage: resolved.originStage,
  });
}

/**
 * Resolves a unit's effective 2.5D Threat range & kind for `Threat: Selected | All (T)`:
 * - Uses max LoS-requiring Ranged weapon / Grenade / Goetic attack spell range when available.
 * - Falls back to melee-only reach (`Move + maxCharge + meleeRange`) when the unit carries no ranged attacks.
 */
export function computeUnitThreatProfileSpec(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): UnitThreatProfileSpec | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = state.units[unitId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return null;
  }

  const actions = extractUnitCombatActions(state, ruleset, unitId, {
    ignoreActivationLocks: true,
  });
  const rangedActions = actions.filter(isEligibleMoveLoSRangedAction);

  let maxRanged = 0;
  let longestLabel = "";
  for (const a of rangedActions) {
    if (a.rangeInches > maxRanged) {
      maxRanged = a.rangeInches;
      longestLabel = a.shortLabel;
    }
  }

  if (maxRanged > 0) {
    return {
      unitId,
      maxThreatRangeInches: roundCoord(maxRanged),
      threatKind: "ranged",
      rangeLabel: longestLabel ? `${maxRanged}" ${longestLabel}` : `${maxRanged}" Ranged`,
    };
  }

  const meleeThreat = evaluateMove(state, unitId, {
    ruleset,
    intent: "charge",
  }).maxThreatReachInches;
  if (meleeThreat > 0) {
    return {
      unitId,
      maxThreatRangeInches: meleeThreat,
      threatKind: "melee",
      rangeLabel: `${meleeThreat}" Melee Threat`,
    };
  }

  return null;
}

export interface MovePreviewTerrainParity {
  dashAllowanceInches: number;
  ignoresDifficultTerrain: boolean;
  goldenCalfDifficultApplied: boolean;
  abyssalArmourWaterOpen: boolean;
  autoPassClimbAndJump: boolean;
  immuneToFallInjury: boolean;
}

/**
 * Collects 2.5D unit body-core LoS occluders for evaluating True LoS to a `BLAST` ground point
 * `(x, y)` (`⊕ Ground` ON). Excludes `excludeUnitIds` plus any deployed unit whose base footprint
 * contains `(x, y)` (`dist(unit, point) <= baseRadius` or `pointInBase`), so a model's own
 * `baseRadius * 0.5` body-core cylinder never self-blocks LoS to the ground point beneath its base.
 */
export function collectGroundPointLoSOccluders(
  state: MatchState,
  statusFlags: readonly StatusFlagDef[],
  targetPoint: Point2D,
  excludeUnitIds?: ReadonlySet<string> | readonly string[]
): LoSUnitOccluder25D[] {
  const excluded = new Set<string>(excludeUnitIds ?? []);
  const rosters = [state.rosters.south.profiles, state.rosters.north.profiles];
  for (let s = 0; s < rosters.length; s++) {
    const list = rosters[s];
    for (let i = 0; i < list.length; i++) {
      const profile = list[i];
      if (excluded.has(profile.id)) continue;
      const uState = state.units[profile.id];
      if (!uState || isUnitNonBlocking(uState, statusFlags)) continue;
      const { rx, ry } = getBaseRadiiInches(profile.base);
      const baseRadius = Math.max(rx, ry);
      if (
        distance2D(uState, targetPoint) <= baseRadius + 1e-4 ||
        pointInBase(
          targetPoint,
          { x: uState.x, y: uState.y },
          uState.rot,
          profile.base
        )
      ) {
        excluded.add(profile.id);
      }
    }
  }
  return collectMatchStateUnitLoSOccluders(state, statusFlags, excluded);
}

/**
 * Evaluates movement/terrain preview parity for `moveLosRules.ts` (3" Trench Ghost Dash,
 * Undead Horror Difficult Terrain immunity, carried Golden Calf Altar 3" Difficult Terrain
 * even for FLYING, Abyssal Armour water-as-Open, and Levitate / Leviathan Bell Climb/Jump/Fall).
 */
export function evaluateMovePreviewTerrainParity(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  fromPos: { x: number; y: number; z: number; rot: number },
  toPos?: { x: number; y: number; z: number; rot: number }
): MovePreviewTerrainParity | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = state.units[unitId];
  if (!profile || !uState) return null;

  const isDown = uState.flags.includes("down");
  const moveEval = evaluateMove(state, unitId, {
    ruleset,
    intent: "dash",
    fromPoseOverride: fromPos,
    toPoseOverride: toPos,
    stoodUpFromDown: false,
    isDownOrStayingDown: isDown,
  });

  return {
    dashAllowanceInches: moveEval.rawDashAllowanceInches,
    ignoresDifficultTerrain: moveEval.ignoresDifficultTerrain,
    goldenCalfDifficultApplied: moveEval.goldenCalfDifficultApplied,
    abyssalArmourWaterOpen: moveEval.abyssalArmourWaterOpen,
    autoPassClimbAndJump: moveEval.autoPassClimbAndJump,
    immuneToFallInjury: moveEval.immuneToFallInjury,
  };
}
