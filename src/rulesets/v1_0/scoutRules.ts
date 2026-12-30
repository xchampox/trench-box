import {
  distance2D,
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  roundCoord,
} from "../../engine/geometry";
import {
  buildProjectedScoutState,
  type ScoutCanvasOverlaySpec,
  type ScoutExposureSpoke,
  type ScoutExposureStatusTag,
  type ScoutGhostPose,
  type ScoutGhostRenderInfo,
  type ScoutIndirectThreatInfo,
  type ScoutOutgoingPreviewLine,
  type ScoutOutgoingStatusTag,
  type ScoutReachabilityTier,
  type ScoutTradeCoverTag,
  type ScoutTradeDirection,
  type ScoutTradeSpoke,
} from "../../engine/canvas/scoutGhosts";
import type {
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  buildEffectiveMoveTerrainForUnit,
  evaluateMove,
} from "./activationRules";
import {
  evaluateAttack,
  extractUnitCombatActions,
  type CombatPreviewContext,
  type UnitCombatActionOption,
} from "./combatRules";

type EvaluateAttackResult = NonNullable<ReturnType<typeof evaluateAttack>>;

function findProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function isScoutOffensiveRangedAction(
  action: UnitCombatActionOption
): action is UnitCombatActionOption & { rangeInches: number } {
  if (action.actionMode === "fight" || action.isPistolInMelee) return false;
  if (action.isCharmOfAcedia || action.actionMode === "torture") return false;
  if (typeof action.rangeInches !== "number" || action.rangeInches <= 0) {
    return false;
  }
  return Boolean(
    action.isRangedAttack ||
      action.isGrenade ||
      action.isBurningInferno ||
      action.isLightOfSamael ||
      action.isDispassionateGaze ||
      action.actionMode === "spell"
  );
}

export interface ScoutGhostReachabilityClassification {
  tier: ScoutReachabilityTier;
  label: string;
  pathCostInches: number;
  moveBudgetInches: number;
  moveDashBudgetInches: number;
}

/**
 * Classifies a parked scout ghost's reachability from its unit's real pose via shared
 * read-only `evaluateMove` + `evaluateMovePath3D` (`clampToMove: false`), never blocking
 * or clamping placement range:
 * - `"move"` (`"Move"`): legal within 1 standard Move
 * - `"move_dash"` (`"Move + Dash"`): beyond 1 Move up to roughly `2×` Move envelope
 * - `"scout"` (`"Scout"`): beyond Move + Dash / multi-turn probe
 */
export function classifyScoutGhostReachability(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  ghostPose: ScoutGhostPose
): ScoutGhostReachabilityClassification {
  const profile = findProfile(state, unitId);
  const realUnit = state.units[unitId];
  if (!profile || !realUnit) {
    return {
      tier: "scout",
      label: "Scout",
      pathCostInches: 0,
      moveBudgetInches: 0,
      moveDashBudgetInches: 0,
    };
  }

  const moveEval = evaluateMove(state, unitId, { ruleset, intent: "move" });
  const moveBudget = Math.max(0, moveEval.standardAllowanceInches);
  const dashExtra = Math.max(
    0,
    moveEval.dashAllowanceInches || moveEval.effectiveMoveCharacteristicInches
  );
  const moveDashBudget = roundCoord(moveBudget + dashExtra);

  const effTerrain = buildEffectiveMoveTerrainForUnit(
    state,
    profile,
    ruleset,
    moveEval
  );
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    realUnit,
    ruleset.statusFlags
  );
  const eval3D = evaluateMovePath3D({
    rawPoints: [
      { x: realUnit.x, y: realUnit.y },
      { x: ghostPose.x, y: ghostPose.y },
    ],
    startZ: realUnit.z,
    rot: ghostPose.rot,
    base: profile.base,
    effHeight,
    maxMove: Math.max(moveDashBudget, 120),
    effectiveMoveCharacteristic: moveEval.effectiveMoveCharacteristicInches,
    preferredTargetZ: ghostPose.z,
    fly: profile.fly,
    ignoreDifficultTerrain: moveEval.ignoresDifficultTerrain,
    ignoreClimbAndFall: moveEval.autoPassClimbAndJump,
    bypassLedgeBalance: true,
    bypassObstacleRouting: true,
    autoSnapZ: true,
    clampToMove: false,
    terrain: effTerrain,
    movementRules: ruleset.movement,
    blockers: [],
    board: state.board,
  });

  const pathCost = roundCoord(
    Math.max(
      eval3D.effectiveMoveDist,
      distance2D(realUnit, ghostPose)
    )
  );

  if (moveBudget > 0 && pathCost <= moveBudget + 1e-4) {
    return {
      tier: "move",
      label: "Move",
      pathCostInches: pathCost,
      moveBudgetInches: moveBudget,
      moveDashBudgetInches: moveDashBudget,
    };
  }
  if (moveDashBudget > 0 && pathCost <= moveDashBudget + 1e-4) {
    return {
      tier: "move_dash",
      label: "Move + Dash",
      pathCostInches: pathCost,
      moveBudgetInches: moveBudget,
      moveDashBudgetInches: moveDashBudget,
    };
  }
  return {
    tier: "scout",
    label: "Scout",
    pathCostInches: pathCost,
    moveBudgetInches: moveBudget,
    moveDashBudgetInches: moveDashBudget,
  };
}

/**
 * Evaluates incoming ranged/spell exposure on `focusedUnitId` inside `projectedState`:
 * Routes EVERY candidate opposing ranged weapon/spell strictly through shared read-only
 * `evaluateAttack` (single-source parity with live targeting for True LoS, `Down` halved
 * cylinder heights, `baseRadius * 0.5` unit body-core blockers, Cover, `IGNORE COVER`,
 * `1"` melee engagement locks, min/max range, and stealth).
 *
 * Direct True-LoS vs. Indirect Disambiguation:
 * - If an opposing unit has at least one legal True-LoS ranged attack/spell (`requiresLoS`),
 *   emits a direct spoke with its true `evaluateAttack` status (`CLEAR`, `COVER`, or
 *   `CLEAR (IGN. COVER)` when physical cover exists but is ignored).
 * - If an opposing unit's ONLY legal ranged threat is a no-LoS ability (`!requiresLoS`, e.g.
 *   `Raining Blood`), NEVER renders a `"CLEAR"` straight-line laser through solid walls —
 *   emits an indirect spoke (`isIndirectNoLoS: true`, `statusTag: "INDIRECT (NO LOS)"`)
 *   preserving the true physical `losStatus` (`"BLOCKED"` behind a wall).
 */
export function computeScoutIncomingExposure(
  projectedState: MatchState,
  ruleset: RulesetConstants,
  focusedUnitId: string
): ScoutExposureSpoke[] {
  const focusedProfile = findProfile(projectedState, focusedUnitId);
  const focusedUnit = projectedState.units[focusedUnitId];
  if (
    !focusedProfile ||
    !focusedUnit ||
    isUnitNonBlocking(focusedUnit, ruleset.statusFlags)
  ) {
    return [];
  }

  const oppSide: Side = focusedProfile.side === "south" ? "north" : "south";
  const spokes: ScoutExposureSpoke[] = [];

  for (const shooterProfile of projectedState.rosters[oppSide].profiles) {
    const shooterUnit = projectedState.units[shooterProfile.id];
    if (!shooterUnit || isUnitNonBlocking(shooterUnit, ruleset.statusFlags)) {
      continue;
    }

    const actions = extractUnitCombatActions(
      projectedState,
      ruleset,
      shooterProfile.id,
      { ignoreActivationLocks: true }
    ).filter(isScoutOffensiveRangedAction);
    if (actions.length === 0) continue;

    interface CandidateSpokeEval {
      action: UnitCombatActionOption & { rangeInches: number };
      evalRes: EvaluateAttackResult;
      effectiveCoverPenalty: boolean;
      ignoresCover: boolean;
      statusTag: ScoutExposureStatusTag;
      gap3D: number;
    }

    let bestDirect: CandidateSpokeEval | null = null;
    let bestIndirect: CandidateSpokeEval | null = null;

    for (const action of actions) {
      const evalRes = evaluateAttack({
        state: projectedState,
        ruleset,
        attackerId: shooterProfile.id,
        action,
        targetUnitId: focusedUnitId,
        subAttackIndex: 0,
        lightweightSightlineOnly: true,
      });
      if (!evalRes || !evalRes.legality.legal) continue;

      const physicalCover = Boolean(evalRes.cover.hasCover);
      const ignoresCover =
        physicalCover &&
        (evalRes.coverEffect === "ignored" ||
          evalRes.effectiveRollKind !== "2d6");
      const effectiveCoverPenalty =
        physicalCover &&
        evalRes.coverEffect === "penalty" &&
        evalRes.effectiveRollKind === "2d6";
      const gap3D = roundCoord(evalRes.legality.gap3D);

      if (action.requiresLoS) {
        if (evalRes.legality.losStatus === "BLOCKED") continue;
        const statusTag: ScoutExposureStatusTag = ignoresCover
          ? "CLEAR (IGN. COVER)"
          : effectiveCoverPenalty
          ? "COVER"
          : "CLEAR";
        const cand: CandidateSpokeEval = {
          action,
          evalRes,
          effectiveCoverPenalty,
          ignoresCover,
          statusTag,
          gap3D,
        };
        if (
          !bestDirect ||
          (bestDirect.effectiveCoverPenalty && !cand.effectiveCoverPenalty) ||
          (bestDirect.effectiveCoverPenalty === cand.effectiveCoverPenalty &&
            Number(cand.action.isRangedAttack) >
              Number(bestDirect.action.isRangedAttack)) ||
          (bestDirect.effectiveCoverPenalty === cand.effectiveCoverPenalty &&
            cand.action.isRangedAttack === bestDirect.action.isRangedAttack &&
            !cand.evalRes.legality.isLongRange &&
            bestDirect.evalRes.legality.isLongRange)
        ) {
          bestDirect = cand;
        }
      } else {
        const cand: CandidateSpokeEval = {
          action,
          evalRes,
          effectiveCoverPenalty: false,
          ignoresCover: false,
          statusTag: "INDIRECT (NO LOS)",
          gap3D,
        };
        if (
          !bestIndirect ||
          cand.action.rangeInches > bestIndirect.action.rangeInches
        ) {
          bestIndirect = cand;
        }
      }
    }

    if (bestDirect) {
      spokes.push({
        shooterUnitId: shooterProfile.id,
        shooterCode: shooterProfile.code,
        shooterSide: shooterProfile.side,
        fromPoint: { x: shooterUnit.x, y: shooterUnit.y },
        toPoint: { x: focusedUnit.x, y: focusedUnit.y },
        gap3D: bestDirect.gap3D,
        hasCover: bestDirect.effectiveCoverPenalty,
        ignoresCover: bestDirect.ignoresCover,
        isIndirectNoLoS: false,
        statusTag: bestDirect.statusTag,
        losStatus:
          bestDirect.evalRes.legality.losStatus === "PARTIAL"
            ? "PARTIAL"
            : "CLEAR",
        bestActionLabel: bestDirect.action.shortLabel,
      });
    } else if (bestIndirect) {
      spokes.push({
        shooterUnitId: shooterProfile.id,
        shooterCode: shooterProfile.code,
        shooterSide: shooterProfile.side,
        fromPoint: { x: shooterUnit.x, y: shooterUnit.y },
        toPoint: { x: focusedUnit.x, y: focusedUnit.y },
        gap3D: bestIndirect.gap3D,
        hasCover: false,
        ignoresCover: false,
        isIndirectNoLoS: true,
        statusTag: "INDIRECT (NO LOS)",
        losStatus: bestIndirect.evalRes.legality.losStatus,
        bestActionLabel: bestIndirect.action.shortLabel,
      });
    }
  }

  return spokes;
}

/**
 * Picks the focused ghost's best/default ranged weapon or offensive ranged spell
 * (preferring legal True-LoS in-range ranged attacks, then legal indirect no-LoS actions,
 * falling back to longest-range ranged attack or melee if none are legal) and builds a
 * read-only `CombatPreviewContext` strictly via shared `evaluateAttack` on `projectedState`.
 * Works symmetrically for friendly OR enemy focused ghosts.
 */
export function evaluateScoutOutgoingPreview(
  projectedState: MatchState,
  ruleset: RulesetConstants,
  focusedUnitId: string,
  targetUnitId: string
): {
  preview: CombatPreviewContext;
  outgoingLine: ScoutOutgoingPreviewLine;
} | null {
  const attackerProfile = findProfile(projectedState, focusedUnitId);
  const attackerUnit = projectedState.units[focusedUnitId];
  const targetProfile = findProfile(projectedState, targetUnitId);
  const targetUnit = projectedState.units[targetUnitId];
  if (
    !attackerProfile ||
    !attackerUnit ||
    !targetProfile ||
    !targetUnit ||
    attackerProfile.side === targetProfile.side ||
    isUnitNonBlocking(attackerUnit, ruleset.statusFlags) ||
    isUnitNonBlocking(targetUnit, ruleset.statusFlags)
  ) {
    return null;
  }

  const allActions = extractUnitCombatActions(
    projectedState,
    ruleset,
    focusedUnitId,
    { ignoreActivationLocks: true }
  ).filter((a) => !a.isCharmOfAcedia && a.actionMode !== "torture");
  if (allActions.length === 0) return null;

  const rangedActions = allActions.filter(isScoutOffensiveRangedAction);

  let bestLegalDirect: EvaluateAttackResult | null = null;
  let bestLegalIndirect: EvaluateAttackResult | null = null;
  let bestFallbackPreview: EvaluateAttackResult | null = null;

  const candidates =
    rangedActions.length > 0
      ? [...rangedActions].sort((a, b) => {
          const prio =
            Number(b.isRangedAttack && !b.isGrenade && !b.isOffHand) -
            Number(a.isRangedAttack && !a.isGrenade && !a.isOffHand);
          if (prio !== 0) return prio;
          return b.rangeInches - a.rangeInches;
        })
      : allActions;

  for (const action of candidates) {
    const evalRes = evaluateAttack({
      state: projectedState,
      ruleset,
      attackerId: focusedUnitId,
      action,
      targetUnitId,
      subAttackIndex: 0,
      skipMaxSpendProjection: false,
    });
    if (!evalRes) continue;
    if (!bestFallbackPreview) {
      bestFallbackPreview = evalRes;
    }
    if (evalRes.legality.legal) {
      if (action.requiresLoS) {
        const curCovPenalty =
          evalRes.cover.hasCover && evalRes.coverEffect === "penalty";
        const bestCovPenalty = Boolean(
          bestLegalDirect &&
            bestLegalDirect.cover.hasCover &&
            bestLegalDirect.coverEffect === "penalty"
        );
        if (
          !bestLegalDirect ||
          (!evalRes.legality.isLongRange &&
            bestLegalDirect.legality.isLongRange) ||
          (!curCovPenalty && bestCovPenalty)
        ) {
          bestLegalDirect = evalRes;
        }
      } else if (!bestLegalIndirect) {
        bestLegalIndirect = evalRes;
      }
    }
  }

  const chosen =
    bestLegalDirect ?? bestLegalIndirect ?? bestFallbackPreview;
  if (!chosen) return null;

  const isIndirectNoLoS = Boolean(
    chosen.legality.legal && !chosen.action.requiresLoS
  );
  const physicalCover = Boolean(chosen.cover.hasCover);
  const ignoresCover =
    !isIndirectNoLoS &&
    physicalCover &&
    (chosen.coverEffect === "ignored" || chosen.effectiveRollKind !== "2d6");
  const hasEffectiveCover =
    !isIndirectNoLoS &&
    physicalCover &&
    chosen.coverEffect === "penalty" &&
    chosen.effectiveRollKind === "2d6";
  const statusTag: ScoutOutgoingStatusTag = isIndirectNoLoS
    ? "INDIRECT (NO LOS)"
    : !chosen.legality.legal || chosen.legality.losStatus === "BLOCKED"
    ? "BLOCKED"
    : ignoresCover
    ? "CLEAR (IGN. COVER)"
    : hasEffectiveCover
    ? "COVER"
    : "CLEAR";

  const outgoingLine: ScoutOutgoingPreviewLine = {
    fromUnitId: focusedUnitId,
    toUnitId: targetUnitId,
    fromPoint: { x: attackerUnit.x, y: attackerUnit.y },
    toPoint: { x: targetUnit.x, y: targetUnit.y },
    gap3D: roundCoord(chosen.legality.gap3D),
    hasCover: hasEffectiveCover,
    ignoresCover,
    isIndirectNoLoS,
    statusTag,
    legal: Boolean(chosen.legality.legal),
    losStatus: chosen.legality.losStatus,
    actionLabel: chosen.action.shortLabel,
  };

  return { preview: chosen, outgoingLine };
}

export interface ScoutBidirectionalTradeAnalysis {
  tradeSpokes: ScoutTradeSpoke[];
  indirectNoLosThreats: ScoutIndirectThreatInfo[];
  directIncomingSpokes: ScoutExposureSpoke[];
}

interface DirectSpokeCandidate {
  action: UnitCombatActionOption & { rangeInches: number };
  evalRes: EvaluateAttackResult;
  effectiveCoverPenalty: boolean;
  ignoresCover: boolean;
  statusTag: ScoutTradeCoverTag;
  gap3D: number;
}

function evaluateBestDirectAndIndirectRangedOnPair(
  projectedState: MatchState,
  ruleset: RulesetConstants,
  attackerId: string,
  targetId: string,
  cachedAttackerActions?: ReadonlyArray<
    UnitCombatActionOption & { rangeInches: number }
  >
): {
  bestDirect: DirectSpokeCandidate | null;
  bestWallBlockedIndirect: {
    action: UnitCombatActionOption & { rangeInches: number };
    gap3D: number;
  } | null;
} {
  const actions =
    cachedAttackerActions ??
    extractUnitCombatActions(projectedState, ruleset, attackerId, {
      ignoreActivationLocks: true,
    }).filter(isScoutOffensiveRangedAction);
  if (actions.length === 0) {
    return { bestDirect: null, bestWallBlockedIndirect: null };
  }

  let bestDirect: DirectSpokeCandidate | null = null;
  let bestWallBlockedIndirect: {
    action: UnitCombatActionOption & { rangeInches: number };
    gap3D: number;
  } | null = null;

  for (const action of actions) {
    const evalRes = evaluateAttack({
      state: projectedState,
      ruleset,
      attackerId,
      action,
      targetUnitId: targetId,
      subAttackIndex: 0,
      lightweightSightlineOnly: true,
    });
    if (!evalRes || !evalRes.legality.legal) continue;

    const gap3D = roundCoord(evalRes.legality.gap3D);
    const isWallBlockedNoLoS =
      !action.requiresLoS && evalRes.legality.losStatus === "BLOCKED";
    if (isWallBlockedNoLoS) {
      if (
        !bestWallBlockedIndirect ||
        action.rangeInches > bestWallBlockedIndirect.action.rangeInches
      ) {
        bestWallBlockedIndirect = { action, gap3D };
      }
      continue;
    }
    if (evalRes.legality.losStatus === "BLOCKED") continue;

    const physicalCover = Boolean(evalRes.cover.hasCover);
    const ignoresCover =
      physicalCover &&
      (evalRes.coverEffect === "ignored" ||
        evalRes.effectiveRollKind !== "2d6");
    const effectiveCoverPenalty =
      physicalCover &&
      evalRes.coverEffect === "penalty" &&
      evalRes.effectiveRollKind === "2d6";
    const statusTag: ScoutTradeCoverTag = ignoresCover
      ? "CLEAR (IGN. COVER)"
      : effectiveCoverPenalty
      ? "COVER"
      : "CLEAR";
    const cand: DirectSpokeCandidate = {
      action,
      evalRes,
      effectiveCoverPenalty,
      ignoresCover,
      statusTag,
      gap3D,
    };

    if (
      !bestDirect ||
      (bestDirect.effectiveCoverPenalty && !cand.effectiveCoverPenalty) ||
      (bestDirect.effectiveCoverPenalty === cand.effectiveCoverPenalty &&
        Number(cand.action.isRangedAttack) >
          Number(bestDirect.action.isRangedAttack)) ||
      (bestDirect.effectiveCoverPenalty === cand.effectiveCoverPenalty &&
        cand.action.isRangedAttack === bestDirect.action.isRangedAttack &&
        !cand.evalRes.legality.isLongRange &&
        bestDirect.evalRes.legality.isLongRange)
    ) {
      bestDirect = cand;
    }
  }

  return { bestDirect, bestWallBlockedIndirect };
}

/**
 * Computes merged single-per-pair bidirectional True-LoS trade spokes (`can_shoot_only` `→`,
 * `mutual_trade` `↔`, `exposed_only` `←`) for `focusedUnitId` against every opposing non-OoA
 * unit on `projectedState`, while relocating wall-blocked No-LoS threats (such as `Raining Blood`
 * behind a solid wall) strictly off `<canvas>` into `indirectNoLosThreats` for `#scout-ghost-pill`.
 */
export function computeScoutBidirectionalTrades(
  projectedState: MatchState,
  ruleset: RulesetConstants,
  focusedUnitId: string
): ScoutBidirectionalTradeAnalysis {
  const focusedProfile = findProfile(projectedState, focusedUnitId);
  const focusedUnit = projectedState.units[focusedUnitId];
  if (
    !focusedProfile ||
    !focusedUnit ||
    isUnitNonBlocking(focusedUnit, ruleset.statusFlags)
  ) {
    return {
      tradeSpokes: [],
      indirectNoLosThreats: [],
      directIncomingSpokes: [],
    };
  }

  const oppSide: Side = focusedProfile.side === "south" ? "north" : "south";
  const focusedRangedActions = extractUnitCombatActions(
    projectedState,
    ruleset,
    focusedUnitId,
    { ignoreActivationLocks: true }
  ).filter(isScoutOffensiveRangedAction);

  const tradeSpokes: ScoutTradeSpoke[] = [];
  const indirectNoLosThreats: ScoutIndirectThreatInfo[] = [];
  const directIncomingSpokes: ScoutExposureSpoke[] = [];

  for (const oppProfile of projectedState.rosters[oppSide].profiles) {
    const oppUnit = projectedState.units[oppProfile.id];
    if (!oppUnit || isUnitNonBlocking(oppUnit, ruleset.statusFlags)) continue;

    const outEval = evaluateBestDirectAndIndirectRangedOnPair(
      projectedState,
      ruleset,
      focusedUnitId,
      oppProfile.id,
      focusedRangedActions
    );
    const inEval = evaluateBestDirectAndIndirectRangedOnPair(
      projectedState,
      ruleset,
      oppProfile.id,
      focusedUnitId
    );

    if (!inEval.bestDirect && inEval.bestWallBlockedIndirect) {
      const cleanActionLabel = inEval.bestWallBlockedIndirect.action.shortLabel
        .replace(/\s*\(\d+\s*Sin\)\s*$/i, "")
        .trim();
      indirectNoLosThreats.push({
        attackerUnitId: oppProfile.id,
        attackerCode: oppProfile.code,
        attackerSide: oppProfile.side,
        actionLabel:
          cleanActionLabel || inEval.bestWallBlockedIndirect.action.shortLabel,
        rangeInches: inEval.bestWallBlockedIndirect.action.rangeInches,
        gap3D: inEval.bestWallBlockedIndirect.gap3D,
      });
    }

    if (inEval.bestDirect) {
      directIncomingSpokes.push({
        shooterUnitId: oppProfile.id,
        shooterCode: oppProfile.code,
        shooterSide: oppProfile.side,
        fromPoint: { x: oppUnit.x, y: oppUnit.y },
        toPoint: { x: focusedUnit.x, y: focusedUnit.y },
        gap3D: inEval.bestDirect.gap3D,
        hasCover: inEval.bestDirect.effectiveCoverPenalty,
        ignoresCover: inEval.bestDirect.ignoresCover,
        isIndirectNoLoS: false,
        statusTag: inEval.bestDirect.statusTag,
        losStatus:
          inEval.bestDirect.evalRes.legality.losStatus === "PARTIAL"
            ? "PARTIAL"
            : "CLEAR",
        bestActionLabel: inEval.bestDirect.action.shortLabel,
      });
    }

    const canShoot = Boolean(outEval.bestDirect);
    const isExposed = Boolean(inEval.bestDirect);
    if (!canShoot && !isExposed) continue;

    const direction: ScoutTradeDirection =
      canShoot && isExposed
        ? "mutual_trade"
        : canShoot
        ? "can_shoot_only"
        : "exposed_only";

    const hasCover =
      direction === "can_shoot_only"
        ? Boolean(outEval.bestDirect?.effectiveCoverPenalty)
        : direction === "exposed_only"
        ? Boolean(inEval.bestDirect?.effectiveCoverPenalty)
        : Boolean(
            outEval.bestDirect?.effectiveCoverPenalty ||
              inEval.bestDirect?.effectiveCoverPenalty
          );
    const ignoresCover =
      !hasCover &&
      (direction === "can_shoot_only"
        ? Boolean(outEval.bestDirect?.ignoresCover)
        : direction === "exposed_only"
        ? Boolean(inEval.bestDirect?.ignoresCover)
        : Boolean(
            outEval.bestDirect?.ignoresCover || inEval.bestDirect?.ignoresCover
          ));
    const statusTag: ScoutTradeCoverTag = hasCover
      ? "COVER"
      : ignoresCover
      ? "CLEAR (IGN. COVER)"
      : "CLEAR";
    const gap3D = outEval.bestDirect?.gap3D ?? inEval.bestDirect!.gap3D;

    tradeSpokes.push({
      focusedUnitId,
      opponentUnitId: oppProfile.id,
      opponentCode: oppProfile.code,
      opponentSide: oppProfile.side,
      fromPoint: { x: focusedUnit.x, y: focusedUnit.y },
      toPoint: { x: oppUnit.x, y: oppUnit.y },
      direction,
      gap3D,
      hasCover,
      ignoresCover,
      statusTag,
      ...(outEval.bestDirect
        ? {
            outgoingActionLabel: outEval.bestDirect.action.shortLabel,
            outgoingHasCover: outEval.bestDirect.effectiveCoverPenalty,
          }
        : {}),
      ...(inEval.bestDirect
        ? {
            incomingActionLabel: inEval.bestDirect.action.shortLabel,
            incomingHasCover: inEval.bestDirect.effectiveCoverPenalty,
          }
        : {}),
    });
  }

  return { tradeSpokes, indirectNoLosThreats, directIncomingSpokes };
}

export interface EvaluateScoutOverlayBundleResult {
  projectedState: MatchState;
  overlay: ScoutCanvasOverlaySpec;
  incomingCount: number;
  indirectNoLosThreats: ScoutIndirectThreatInfo[];
  outgoingPreview: CombatPreviewContext | null;
}

export function buildScoutCanvasOverlayBundle(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  scoutGhosts: ReadonlyMap<string, ScoutGhostPose>;
  focusedUnitId: string | null;
  hoveredTargetUnitId: string | null;
}): EvaluateScoutOverlayBundleResult {
  const { state, ruleset, scoutGhosts, focusedUnitId, hoveredTargetUnitId } =
    input;
  const projectedState = buildProjectedScoutState(state, scoutGhosts);

  const ghosts: ScoutGhostRenderInfo[] = [];
  const orderedGhosts = Array.from(scoutGhosts.values()).sort(
    (a, b) => a.orderIndex - b.orderIndex
  );
  for (const pose of orderedGhosts) {
    const reach = classifyScoutGhostReachability(
      state,
      ruleset,
      pose.unitId,
      pose
    );
    ghosts.push({
      pose,
      reachTier: reach.tier,
      reachLabel: reach.label,
      isFocused: pose.unitId === focusedUnitId,
    });
  }

  const validFocusedId =
    focusedUnitId && scoutGhosts.has(focusedUnitId) ? focusedUnitId : null;
  const tradeAnalysis = validFocusedId
    ? computeScoutBidirectionalTrades(projectedState, ruleset, validFocusedId)
    : {
        tradeSpokes: [],
        indirectNoLosThreats: [],
        directIncomingSpokes: [],
      };

  const outgoing =
    validFocusedId && hoveredTargetUnitId
      ? evaluateScoutOutgoingPreview(
          projectedState,
          ruleset,
          validFocusedId,
          hoveredTargetUnitId
        )
      : null;

  return {
    projectedState,
    overlay: {
      ghosts,
      focusedUnitId: validFocusedId,
      hoveredTargetUnitId,
      tradeSpokes: tradeAnalysis.tradeSpokes,
      indirectNoLosThreats: tradeAnalysis.indirectNoLosThreats,
      incomingSpokes: tradeAnalysis.directIncomingSpokes,
      outgoingLine: outgoing?.outgoingLine ?? null,
    },
    incomingCount: tradeAnalysis.directIncomingSpokes.length,
    indirectNoLosThreats: tradeAnalysis.indirectNoLosThreats,
    outgoingPreview: outgoing?.preview ?? null,
  };
}
