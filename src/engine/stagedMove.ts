import {
  distance2D,
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  getTerrainFloorAtPoint,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  roundCoord,
  type EvaluatedMovePath3D,
} from "./geometry";
import type { Point3D } from "./canvas/canvasAnimations";
import type { CompletedUnitDragEvent } from "./canvas/canvasTypes";
import type { EngineStore } from "./state";
import type {
  ActiveDragAllowanceMode,
  MatchState,
  Point2D,
  Side,
  StagedMoveGhost,
  TerrainPiece,
  UnitSpatialOverlaySpec,
} from "./types";

/**
 * Pure guardrail deciding whether Park-and-Confirm Staged Ghost Movement applies:
 * - ON strictly during active match play (`matchConfig != null && phase === "activation"`),
 *   when `refereeOverride` is OFF, Forced Move is OFF, and a Human player is moving the
 *   currently activated unit (or active simultaneous `FIRETEAM` partner).
 * - OFF in pure Sandbox (`matchConfig == null`), `deployment`, `refereeOverride === true`,
 *   Forced Move, or AI-controlled turns (instant drop preserved).
 */
export function shouldUseStagedGhostMovement(input: {
  unitId: string;
  state: MatchState;
  refereeOverride: boolean;
  forcedMoveActive: boolean;
}): boolean {
  const { unitId, state, refereeOverride, forcedMoveActive } = input;
  if (!state.matchConfig || state.scenarioState?.phase !== "activation") {
    return false;
  }
  const act = state.activeActivation;
  if (!act) return false;
  if (refereeOverride || act.refereeOverride || forcedMoveActive) {
    return false;
  }
  if (act.unitId !== unitId && act.fireteamPartnerId !== unitId) {
    return false;
  }
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  if (!profile) return false;
  if (state.matchConfig.controllers?.[profile.side] === "ai") {
    return false;
  }
  return true;
}

function collectInitialEngagedEnemyIds(
  store: EngineStore,
  unitId: string
): string[] {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const profile = store.findUnitProfile(unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return [];
  const meleeRange = ruleset.movement.meleeRangeInches;
  const ids: string[] = [];
  const others = store.getActiveUnitFootprints(unitId);
  for (const other of others) {
    if (other.side === profile.side) continue;
    const gap2D = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      other
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, u.z, other.z);
    if (gap3D <= meleeRange + 1e-4) {
      ids.push(other.id);
    }
  }
  return ids;
}

function deriveStagedBudgetFromActivation(input: {
  store: EngineStore;
  unitId: string;
  overlaySpec?: UnitSpatialOverlaySpec | null;
  startedEngaged: boolean;
}): {
  dragMode: ActiveDragAllowanceMode;
  modeLabel: string;
  usedAtStageStart: number;
  maxMoveInches: number;
  combinedMoveDashInches: number | null;
  effectiveMoveCharacteristicInches: number;
  ignoreDifficultTerrain: boolean;
  ignoreClimbAndFall: boolean;
  suppressFreeStrikes: boolean;
  enforceEnemyEngagementBuffer: boolean;
  exemptEnemyTargetIds?: readonly string[];
  requireEndDisengaged: boolean;
  effectiveTerrain?: readonly TerrainPiece[];
} {
  const { store, unitId, overlaySpec, startedEngaged } = input;
  const state = store.getState();
  const profile = store.findUnitProfile(unitId);
  const u = state.units[unitId];
  const act = state.activeActivation;
  const isPrimary = Boolean(act && act.unitId === unitId);
  const partnerSnap =
    act && act.fireteamPartnerId === unitId
      ? act.fireteamPartnerSnapshot ?? null
      : null;

  const allow = overlaySpec?.activeDragAllowance;
  const activeMode: ActiveDragAllowanceMode = isPrimary && act
    ? act.activeDragMode === "idle" && act.movementSlot === null && !startedEngaged
      ? "move"
      : act.activeDragMode === "idle"
      ? act.movementSlot ?? "move"
      : act.activeDragMode
    : partnerSnap
    ? partnerSnap.activeDragMode === "idle"
      ? partnerSnap.movementSlot ?? "move"
      : partnerSnap.activeDragMode
    : "move";

  const moveAllowance = isPrimary && act
    ? act.moveAllowanceInches
    : partnerSnap
    ? partnerSnap.moveAllowanceInches
    : profile?.move ?? 0;
  const moveUsed = isPrimary && act
    ? act.moveUsedInches
    : partnerSnap
    ? partnerSnap.moveUsedInches
    : 0;
  const dashAllowance = isPrimary && act
    ? act.dashAllowanceInches
    : partnerSnap
    ? partnerSnap.dashAllowanceInches
    : profile?.move ?? 0;
  const dashUsed = isPrimary && act
    ? act.dashUsedInches
    : partnerSnap
    ? partnerSnap.dashUsedInches
    : 0;
  const dashAttempted = isPrimary && act
    ? act.dashAttempted
    : partnerSnap?.dashAttempted ?? false;
  const dashPassed = isPrimary && act
    ? act.dashPassed
    : partnerSnap?.dashPassed ?? false;

  const remMove = Math.max(0, roundCoord(moveAllowance - moveUsed));
  const remDash =
    !dashAttempted || dashPassed
      ? Math.max(0, roundCoord(dashAllowance - dashUsed))
      : 0;

  const isDashLeg = activeMode === "dash" && dashPassed;
  const usedAtStageStart = isDashLeg ? dashUsed : moveUsed;
  const fallbackMax = isDashLeg ? remDash : startedEngaged && activeMode === "move" ? 0 : remMove;
  const maxMoveInches = allow
    ? allow.maxMoveInches
    : u?.flags.includes("down")
    ? 0
    : fallbackMax;

  let combinedMoveDashInches: number | null =
    overlaySpec?.outerDashRadiusInches ?? null;
  if (combinedMoveDashInches === null) {
    if (!isDashLeg && remDash > 0 && remMove + remDash > remMove + 1e-4) {
      combinedMoveDashInches = roundCoord(remMove + remDash);
    } else if (isDashLeg && remMove > 0) {
      combinedMoveDashInches = roundCoord(remDash + remMove);
    }
  }

  return {
    dragMode: isDashLeg ? "dash" : activeMode,
    modeLabel:
      allow?.modeLabel ??
      (isDashLeg
        ? "Dash"
        : activeMode === "charge"
        ? "Charge"
        : activeMode === "retreat"
        ? "Retreat"
        : "Move"),
    usedAtStageStart,
    maxMoveInches,
    combinedMoveDashInches,
    effectiveMoveCharacteristicInches:
      allow?.effectiveMoveCharacteristicInches ??
      (isDashLeg ? dashAllowance : moveAllowance || profile?.move || 6),
    ignoreDifficultTerrain: Boolean(allow?.ignoreDifficultTerrain),
    ignoreClimbAndFall: Boolean(allow?.ignoreClimbAndFall),
    suppressFreeStrikes: Boolean(allow?.suppressFreeStrikes),
    enforceEnemyEngagementBuffer:
      allow?.enforceEnemyEngagementBuffer ?? activeMode !== "retreat",
    exemptEnemyTargetIds:
      allow?.exemptEnemyTargetIds ??
      (isPrimary && act && activeMode === "charge"
        ? act.chargeTargetIds
        : undefined),
    requireEndDisengaged:
      allow?.requireEndDisengaged ?? activeMode === "retreat",
    ...(allow?.effectiveTerrain
      ? { effectiveTerrain: allow.effectiveTerrain }
      : {}),
  };
}

/**
 * Builds a parked `StagedMoveGhost` snapshot anchored at the unit's current `MatchState` pose
 * without mutating `MatchState` or spending `Move` / `Dash`.
 */
export function createStagedMoveGhost(input: {
  store: EngineStore;
  unitId: string;
  desiredPos: Point2D;
  waypoints?: Point2D[];
  desiredRot?: number;
  preferredTargetZ?: number | null;
  overlaySpec?: UnitSpatialOverlaySpec | null;
  awaitingDashUnlock?: boolean;
}): StagedMoveGhost | null {
  const { store, unitId, desiredPos, overlaySpec } = input;
  const state = store.getState();
  const u = state.units[unitId];
  const profile = store.findUnitProfile(unitId);
  if (!u || !profile) return null;

  const initialEngagedEnemyIds = collectInitialEngagedEnemyIds(store, unitId);
  const startedEngaged = initialEngagedEnemyIds.length > 0;
  const budget = deriveStagedBudgetFromActivation({
    store,
    unitId,
    overlaySpec,
    startedEngaged,
  });

  const awaitingDashUnlock = Boolean(input.awaitingDashUnlock);

  return {
    unitId,
    startPos: { x: roundCoord(u.x), y: roundCoord(u.y) },
    startZ: roundCoord(u.z),
    startRot: roundCoord(normalizeDegrees(u.rot)),
    desiredRot: roundCoord(normalizeDegrees(input.desiredRot ?? u.rot)),
    waypoints: (input.waypoints ?? []).map((p) => ({
      x: roundCoord(p.x),
      y: roundCoord(p.y),
    })),
    desiredPos: { x: roundCoord(desiredPos.x), y: roundCoord(desiredPos.y) },
    preferredTargetZ: input.preferredTargetZ ?? null,
    startedEngaged,
    initialEngagedEnemyIds,
    dragMode: awaitingDashUnlock ? "dash" : budget.dragMode,
    modeLabel: awaitingDashUnlock ? "Dash" : budget.modeLabel,
    usedAtStageStart: awaitingDashUnlock ? 0 : budget.usedAtStageStart,
    maxMoveInches: awaitingDashUnlock ? 0 : budget.maxMoveInches,
    combinedMoveDashInches: awaitingDashUnlock
      ? overlaySpec?.outerDashRadiusInches ??
        state.activeActivation?.dashAllowanceInches ??
        profile.move
      : budget.combinedMoveDashInches,
    effectiveMoveCharacteristicInches: budget.effectiveMoveCharacteristicInches,
    ignoreDifficultTerrain: budget.ignoreDifficultTerrain,
    ignoreClimbAndFall: budget.ignoreClimbAndFall,
    suppressFreeStrikes: budget.suppressFreeStrikes,
    enforceEnemyEngagementBuffer: budget.enforceEnemyEngagementBuffer,
    exemptEnemyTargetIds: budget.exemptEnemyTargetIds,
    requireEndDisengaged: budget.requireEndDisengaged,
    ...(budget.effectiveTerrain
      ? { effectiveTerrain: budget.effectiveTerrain }
      : {}),
    awaitingDashUnlock,
  };
}

/**
 * Pure 3D path evaluator for a staged (or actively dragged staged) movement ghost.
 */
export function evaluateStagedMoveGhost(input: {
  store: EngineStore;
  staged: StagedMoveGhost;
  shiftBypass?: boolean;
}): EvaluatedMovePath3D | null {
  const { store, staged, shiftBypass = false } = input;
  const state = store.getState();
  const ruleset = store.getRuleset();
  const profile = store.findUnitProfile(staged.unitId);
  const uState = state.units[staged.unitId];
  if (!profile || !uState) return null;

  const rawPoints: Point2D[] = [
    staged.startPos,
    ...staged.waypoints,
    staged.desiredPos,
  ];
  const effHeight = getEffectiveSilhouetteHeight(
    profile,
    uState,
    ruleset.statusFlags
  );
  const blockers = isUnitNonBlocking(uState, ruleset.statusFlags)
    ? []
    : store.getActiveUnitFootprints(staged.unitId);
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const enemyEngagementBuffer =
    staged.enforceEnemyEngagementBuffer && !shiftBypass
      ? {
          opposingSide: oppSide,
          bufferInches: ruleset.movement.meleeRangeInches,
          exemptUnitIds: staged.exemptEnemyTargetIds,
        }
      : undefined;

  const maxMove = staged.awaitingDashUnlock ? 0 : staged.maxMoveInches;
  const clampToMove = !shiftBypass;

  let footprintReachCap:
    | { startCenter: Point2D; startRot: number; maxReachInches: number }
    | undefined;
  const act = state.activeActivation;
  if (clampToMove && !staged.awaitingDashUnlock && act?.unitId === profile.id) {
    if (staged.dragMode === "dash") {
      const pose = act.dashStartPose ?? {
        x: staged.startPos.x,
        y: staged.startPos.y,
        rot: staged.desiredRot,
      };
      footprintReachCap = {
        startCenter: { x: pose.x, y: pose.y },
        startRot: pose.rot,
        maxReachInches: act.dashAllowanceInches,
      };
    } else if (
      staged.dragMode !== "charge" &&
      staged.dragMode !== "retreat" &&
      act.movementSlot !== "charge" &&
      act.movementSlot !== "retreat"
    ) {
      const pose = act.moveStartPose ?? {
        x: staged.startPos.x,
        y: staged.startPos.y,
        rot: staged.desiredRot,
      };
      footprintReachCap = {
        startCenter: { x: pose.x, y: pose.y },
        startRot: pose.rot,
        maxReachInches: act.moveAllowanceInches,
      };
    }
  }

  return evaluateMovePath3D({
    rawPoints,
    startZ: staged.startZ,
    rot: staged.desiredRot,
    base: profile.base,
    effHeight,
    maxMove,
    effectiveMoveCharacteristic: staged.effectiveMoveCharacteristicInches,
    preferredTargetZ: staged.preferredTargetZ,
    fly: profile.fly,
    ignoreDifficultTerrain: staged.ignoreDifficultTerrain,
    ignoreClimbAndFall: staged.ignoreClimbAndFall,
    bypassLedgeBalance: shiftBypass,
    bypassObstacleRouting: shiftBypass,
    autoSnapZ: store.getAutoSnapZ(),
    clampToMove,
    terrain: (staged.effectiveTerrain ?? state.terrain) as TerrainPiece[],
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    enemyEngagementBuffer,
    footprintReachCap,
  });
}

/**
 * Re-synchronizes a parked `StagedMoveGhost` after `activeActivation` economy changes
 * (e.g. **Dash-First** pass unlocking the Dash budget on an already-parked ghost,
 * **Post-Move Dash** pass unlocking a retained tail ghost for 1-click confirm,
 * or Dash failure / mode change clearing it cleanly).
 */
export function syncStagedMoveWithActivation(input: {
  store: EngineStore;
  staged: StagedMoveGhost;
  overlaySpec?: UnitSpatialOverlaySpec | null;
}): StagedMoveGhost | null {
  const { store, staged, overlaySpec } = input;
  const state = store.getState();
  if (
    !shouldUseStagedGhostMovement({
      unitId: staged.unitId,
      state,
      refereeOverride: store.getRefereeOverride(),
      forcedMoveActive: store.getForcedMoveConfig().active,
    })
  ) {
    return null;
  }

  const act = state.activeActivation;
  const u = state.units[staged.unitId];
  if (!act || !u) return null;
  if (act.dashFailedEndPending || act.reloadEndPending) return null;
  if (
    distance2D({ x: u.x, y: u.y }, staged.startPos) > 0.05 ||
    Math.abs(u.z - staged.startZ) > 0.1
  ) {
    return null;
  }

  // If unit passed Dash (either Dash-First or after confirming the Move leg), unlock immediately into Dash mode!
  if (act.unitId === staged.unitId && act.dashPassed) {
    const remDash = Math.max(
      0,
      roundCoord(act.dashAllowanceInches - act.dashUsedInches)
    );
    if (staged.awaitingDashUnlock || act.activeDragMode === "dash") {
      if (remDash <= 1e-4) return null;
      const remMove = Math.max(
        0,
        roundCoord(act.moveAllowanceInches - act.moveUsedInches)
      );
      return {
        ...staged,
        dragMode: "dash",
        modeLabel: "Dash",
        usedAtStageStart: act.dashUsedInches,
        maxMoveInches:
          act.activeDragMode === "dash" && overlaySpec?.activeDragAllowance
            ? overlaySpec.activeDragAllowance.maxMoveInches
            : remDash,
        combinedMoveDashInches:
          remMove > 1e-4 ? roundCoord(remDash + remMove) : remDash,
        effectiveMoveCharacteristicInches: act.dashAllowanceInches,
        enforceEnemyEngagementBuffer: true,
        requireEndDisengaged: false,
        effectiveTerrain:
          overlaySpec?.activeDragAllowance?.effectiveTerrain ??
          staged.effectiveTerrain,
        awaitingDashUnlock: false,
      };
    }
  }

  // Still awaiting Dash unlock (Move was committed and Dash hasn't been rolled yet)
  if (staged.awaitingDashUnlock) {
    const canStillDash =
      !act.dashAttempted && act.dashAllowanceInches > 0;
    if (!canStillDash) return null;
    return {
      ...staged,
      dragMode: "dash",
      modeLabel: "Dash",
      maxMoveInches: 0,
      combinedMoveDashInches:
        overlaySpec?.outerDashRadiusInches ?? act.dashAllowanceInches,
      effectiveTerrain:
        overlaySpec?.activeDragAllowance?.effectiveTerrain ??
        staged.effectiveTerrain,
      awaitingDashUnlock: true,
    };
  }

  // Refresh normal Move / Charge / Retreat budget cleanly (e.g. if player clicked Stand Up, Charge, or Retreat)
  const budget = deriveStagedBudgetFromActivation({
    store,
    unitId: staged.unitId,
    overlaySpec,
    startedEngaged: staged.startedEngaged,
  });

  return {
    ...staged,
    ...budget,
    effectiveTerrain:
      budget.effectiveTerrain ??
      overlaySpec?.activeDragAllowance?.effectiveTerrain ??
      staged.effectiveTerrain,
    awaitingDashUnlock: false,
  };
}

export function canConfirmStagedMove(
  store: EngineStore,
  staged: StagedMoveGhost | null = store.getStagedMove()
): boolean {
  if (!staged) return false;
  if (staged.awaitingDashUnlock) return false;
  const state = store.getState();
  if (state.pendingReaction) return false;
  if (
    !shouldUseStagedGhostMovement({
      unitId: staged.unitId,
      state,
      refereeOverride: store.getRefereeOverride(),
      forcedMoveActive: store.getForcedMoveConfig().active,
    })
  ) {
    return false;
  }
  return staged.maxMoveInches > 1e-4;
}

export interface CommitStagedMoveResult {
  ok: boolean;
  committed: boolean;
  reason?: string;
  landedPos?: { x: number; y: number; z: number };
  spentInches?: number;
  retainedTail: StagedMoveGhost | null;
  completedUnitDrag: CompletedUnitDragEvent | null;
  committedWaypoints3D?: Point3D[];
  committedMode?: ActiveDragAllowanceMode;
  hasGapJump?: boolean;
  isDivingCharge?: boolean;
}

/**
 * Commits the currently parked `StagedMoveGhost` to the exact legal Move/Dash Stop:
 * - Never auto-rolls `Dash (Risky)`!
 * - Commits strictly `<= maxMoveInches` in a single `Ctrl+Z` Undo snapshot.
 * - If parked beyond `maxMoveInches` and a follow-up movement leg (e.g. unattempted `Dash`
 *   or unspent `Move` after Dash-First) is available, retains the exact remaining tail
 *   waypoints to the parked Scout Ghost for 1-click follow-up confirmation.
 */
export function commitStagedMoveAction(input: {
  store: EngineStore;
  staged?: StagedMoveGhost | null;
  eval3DOverride?: EvaluatedMovePath3D | null;
  getOverlaySpec?: (unitId: string) => UnitSpatialOverlaySpec | null;
  onBeforeCommit?: (info: {
    unitId: string;
    mode: ActiveDragAllowanceMode;
    waypoints: readonly Point3D[];
    hasGapJump: boolean;
    isDivingCharge: boolean;
  }) => void;
}): CommitStagedMoveResult {
  const { store, getOverlaySpec } = input;
  const rawStaged = input.staged ?? store.getStagedMove();
  if (!rawStaged) {
    return {
      ok: false,
      committed: false,
      reason: "No staged move parked.",
      retainedTail: null,
      completedUnitDrag: null,
    };
  }

  const synced = syncStagedMoveWithActivation({
    store,
    staged: rawStaged,
    overlaySpec: getOverlaySpec?.(rawStaged.unitId) ?? null,
  });
  if (!synced) {
    store.clearStagedMove();
    return {
      ok: false,
      committed: false,
      reason: "Staged move is no longer valid.",
      retainedTail: null,
      completedUnitDrag: null,
    };
  }

  if (synced.awaitingDashUnlock) {
    return {
      ok: false,
      committed: false,
      reason: "Roll Dash (Risky) first to unlock the remaining staged tail move.",
      retainedTail: synced,
      completedUnitDrag: null,
    };
  }

  if (synced.maxMoveInches <= 1e-4) {
    return {
      ok: false,
      committed: false,
      reason: "No remaining movement allowance for this leg.",
      retainedTail: null,
      completedUnitDrag: null,
    };
  }

  const eval3D =
    input.eval3DOverride ??
    evaluateStagedMoveGhost({
      store,
      staged: synced,
      shiftBypass: false,
    });
  if (!eval3D) {
    store.clearStagedMove();
    return {
      ok: false,
      committed: false,
      reason: "Unable to evaluate staged path.",
      retainedTail: null,
      completedUnitDrag: null,
    };
  }

  const nextX = roundCoord(eval3D.landingPos.x);
  const nextY = roundCoord(eval3D.landingPos.y);
  const nextZ = roundCoord(eval3D.landingZ);
  const disp3D = Math.hypot(
    nextX - synced.startPos.x,
    nextY - synced.startPos.y,
    nextZ - synced.startZ
  );
  const spentInches =
    disp3D < 0.01 || eval3D.clampedEffectiveDist < 0.01
      ? 0
      : roundCoord(eval3D.clampedEffectiveDist);

  if (disp3D < 0.01) {
    store.clearStagedMove();
    return {
      ok: false,
      committed: false,
      reason: "Move stop is identical to starting position.",
      retainedTail: null,
      completedUnitDrag: null,
    };
  }

  // If moving the simultaneous Fireteam partner directly, switch active focus to partner first
  const actBefore = store.getState().activeActivation;
  if (actBefore && actBefore.fireteamPartnerId === synced.unitId) {
    store.switchFireteamActiveMember();
  }

  const commitMode: ActiveDragAllowanceMode =
    synced.dragMode === "idle" ? "move" : synced.dragMode;

  const terrainBefore = store.getState().terrain;
  const impassableTag = store.getRuleset().movement.impassableTag || "impassable";
  const rawClamped2D =
    eval3D.clampedPath.length >= 2
      ? eval3D.clampedPath
      : [synced.startPos, { x: nextX, y: nextY }];
  const committedWaypoints3D: Point3D[] = rawClamped2D.map((pt, idx) => {
    if (idx === 0) {
      return { x: synced.startPos.x, y: synced.startPos.y, z: synced.startZ };
    }
    if (idx === rawClamped2D.length - 1) {
      return { x: nextX, y: nextY, z: nextZ };
    }
    const zAt = roundCoord(
      getTerrainFloorAtPoint(pt, terrainBefore, impassableTag)
    );
    return { x: roundCoord(pt.x), y: roundCoord(pt.y), z: zAt };
  });

  const preCommitProfile = store.findUnitProfile(synced.unitId);
  const preCommitMinDive =
    store.getRuleset().movement.divingChargeMinDropInches ?? 3.0;
  const preCommitIsDivingCharge = Boolean(
    (commitMode === "charge" ||
      store.getState().activeActivation?.movementSlot === "charge") &&
      ((preCommitProfile?.fly && synced.startZ - nextZ >= preCommitMinDive - 1e-4) ||
        eval3D.fallEvents.some((fe) => fe.dropInches >= preCommitMinDive - 1e-4) ||
        synced.startZ - nextZ >= preCommitMinDive - 1e-4)
  );
  input.onBeforeCommit?.({
    unitId: synced.unitId,
    mode: commitMode,
    waypoints: committedWaypoints3D,
    hasGapJump: eval3D.gapJumpEvents.length > 0,
    isDivingCharge: preCommitIsDivingCharge,
  });

  store.commitActivatedUnitMove({
    unitId: synced.unitId,
    x: nextX,
    y: nextY,
    z: nextZ,
    rot: synced.desiredRot,
    spentInches,
    usedAtDragStart: synced.usedAtStageStart,
    mode: commitMode,
    approachFrom: synced.startPos,
  });

  const landedUnit = store.getState().units[synced.unitId];
  const landedPos = landedUnit
    ? { x: landedUnit.x, y: landedUnit.y, z: landedUnit.z }
    : { x: nextX, y: nextY, z: nextZ };

  // Build Smart Assist Climb / Fall / Gap Jump / Dangerous / Diving Charge event
  let completedUnitDrag: CompletedUnitDragEvent | null = null;
  let perchedFlyDrop: CompletedUnitDragEvent["perchedFlyDrop"] = null;
  const draggedProfile = store.findUnitProfile(synced.unitId);
  const minDiveDrop =
    store.getRuleset().movement.divingChargeMinDropInches ?? 3.0;
  if (
    draggedProfile?.fly &&
    eval3D.fallEvents.length === 0 &&
    synced.startZ - landedPos.z >= minDiveDrop - 1e-4 &&
    (commitMode === "charge" ||
      store.getState().activeActivation?.movementSlot === "charge")
  ) {
    perchedFlyDrop = {
      dropInches: roundCoord(synced.startZ - landedPos.z),
      landingPos: { x: landedPos.x, y: landedPos.y },
      landingZ: landedPos.z,
    };
  }

  if (
    eval3D.climbEvents.length > 0 ||
    eval3D.fallEvents.length > 0 ||
    eval3D.gapJumpEvents.length > 0 ||
    eval3D.dangerousTerrainEvents.length > 0 ||
    Boolean(perchedFlyDrop)
  ) {
    completedUnitDrag = {
      unitId: synced.unitId,
      climbEvents: eval3D.climbEvents,
      openClimbEvents: eval3D.openClimbEvents,
      fallEvents: eval3D.fallEvents,
      gapJumpEvents: eval3D.gapJumpEvents,
      dangerousTerrainEvents: eval3D.dangerousTerrainEvents,
      perchedFlyDrop,
      dragModeAtStart: commitMode,
      usedAtDragStart: synced.usedAtStageStart,
      effectiveMoveCharacteristicAtStart:
        synced.effectiveMoveCharacteristicInches,
      shiftBypass: false,
      autoSnapZ: store.getAutoSnapZ(),
      ...(typeof synced.preferDivingCharge === "boolean"
        ? { preferDivingCharge: synced.preferDivingCharge }
        : {}),
    };
  }

  // Dual-Stop Tail Retention: if parked beyond maxMove, retain remaining tail to Scout Ghost
  // for post-Dash 1-click confirm (or remaining Move leg after Dash-First!)
  let retainedTail: StagedMoveGhost | null = null;
  const scoutTarget: Point2D =
    eval3D.overshootPath.length >= 2
      ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
      : synced.desiredPos;
  const tailDist = distance2D(landedPos, scoutTarget);
  const hasRemainingTail =
    eval3D.isClamped &&
    tailDist > 0.15 &&
    !eval3D.clampedAtWallBase &&
    !eval3D.gapTooNarrow;

  const actAfter = store.getState().activeActivation;
  if (hasRemainingTail && actAfter && actAfter.unitId === synced.unitId) {
    const rawTailWaypoints =
      eval3D.overshootPath.length > 2
        ? eval3D.overshootPath.slice(1, -1).filter(
            (pt) =>
              distance2D(pt, landedPos) > 0.1 &&
              distance2D(pt, scoutTarget) > 0.1
          )
        : [];
    const nextOverlay = getOverlaySpec?.(synced.unitId) ?? null;

    if (commitMode !== "dash") {
      // Committed Move/Charge/Retreat leg -> retain tail for Dash if Dash is available!
      const remDash = Math.max(
        0,
        roundCoord(actAfter.dashAllowanceInches - actAfter.dashUsedInches)
      );
      const dashStillAvailable =
        (!actAfter.dashAttempted &&
          remDash > 0.05 &&
          (nextOverlay === null ||
            (nextOverlay.outerDashRadiusInches ?? 0) > 0.05)) ||
        (actAfter.dashPassed && remDash > 0.05);

      if (dashStillAvailable) {
        retainedTail = createStagedMoveGhost({
          store,
          unitId: synced.unitId,
          desiredPos: scoutTarget,
          waypoints: rawTailWaypoints,
          desiredRot: synced.desiredRot,
          preferredTargetZ: synced.preferredTargetZ,
          overlaySpec: nextOverlay,
          awaitingDashUnlock: !actAfter.dashPassed,
        });
        if (retainedTail && actAfter.dashPassed) {
          retainedTail.dragMode = "dash";
          retainedTail.modeLabel = "Dash";
          retainedTail.usedAtStageStart = actAfter.dashUsedInches;
          retainedTail.maxMoveInches = remDash;
          retainedTail.combinedMoveDashInches = remDash;
          retainedTail.awaitingDashUnlock = false;
        }
      }
    } else {
      // Committed Dash-First leg -> retain tail for remaining Move leg if unused!
      const remMove = Math.max(
        0,
        roundCoord(actAfter.moveAllowanceInches - actAfter.moveUsedInches)
      );
      if (remMove > 0.05) {
        retainedTail = createStagedMoveGhost({
          store,
          unitId: synced.unitId,
          desiredPos: scoutTarget,
          waypoints: rawTailWaypoints,
          desiredRot: synced.desiredRot,
          preferredTargetZ: synced.preferredTargetZ,
          overlaySpec: nextOverlay,
          awaitingDashUnlock: false,
        });
        if (retainedTail) {
          retainedTail.dragMode = "move";
          retainedTail.modeLabel = "Move";
          retainedTail.usedAtStageStart = actAfter.moveUsedInches;
          retainedTail.maxMoveInches = remMove;
          retainedTail.combinedMoveDashInches = remMove;
          retainedTail.awaitingDashUnlock = false;
        }
      }
    }
  }

  if (retainedTail) {
    store.setStagedMove(retainedTail);
  } else {
    store.clearStagedMove();
  }

  const isDivingCharge = Boolean(
    (commitMode === "charge" ||
      store.getState().activeActivation?.movementSlot === "charge") &&
      (Boolean(perchedFlyDrop) ||
        eval3D.fallEvents.some((fe) => fe.dropInches >= minDiveDrop - 1e-4) ||
        synced.startZ - landedPos.z >= minDiveDrop - 1e-4)
  );

  return {
    ok: true,
    committed: true,
    landedPos,
    spentInches,
    retainedTail,
    completedUnitDrag,
    committedWaypoints3D,
    committedMode: commitMode,
    hasGapJump: eval3D.gapJumpEvents.length > 0,
    isDivingCharge,
  };
}
