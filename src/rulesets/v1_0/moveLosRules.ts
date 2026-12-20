import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  distance2D,
  evaluateTargetCover25D,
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
  computeDashMoveAllowance,
  computeUnitMaxThreatReachInches,
  unitIgnoresDifficultTerrain,
} from "./activationRules";
import {
  extractUnitCombatActions,
  unitHasSaintsReliquary,
  type UnitCombatActionOption,
} from "./combatRules";
import {
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import { evaluatePassiveRangedKeywords } from "./passiveModifiers";
import { evaluateCourtOtherSinsAttackActionModifiers } from "./factions/courtPassives";
import { evaluateBlackGrailAttackActionModifiers } from "./factions/blackGrailPassives";
import { evaluateIronSultanateAttackActionModifiers } from "./factions/ironSultanatePassives";
import {
  evaluateNewAntiochAttackActionModifiers,
  unitHasFortifyCover,
} from "./factions/newAntiochPassives";
import {
  evaluateHereticAttackActionModifiers,
  findOpposingGoldenCalfAltarForMover,
  getTankPalanquinVirtualElevationBonus,
  isUnitCurrentlyHiddenOrFaded,
  isWaterTerrainPiece,
  unitHasAbyssalArmour,
  unitHasAbyssalArmourWaterCover,
  unitHasHereticLevitate,
} from "./factions/hereticLegionPassives";
import { evaluateMercenariesAttackActionModifiers } from "./factions/mercenariesPassives";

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

function actionIgnoresLongRange(
  action: UnitCombatActionOption,
  passiveIgnoreLongRange = false
): boolean {
  return Boolean(
    action.parsed.hasIgnoreLongRange ||
      passiveIgnoreLongRange ||
      action.isOphidianRifle ||
      action.isGrenade ||
      action.isTormentorChain ||
      action.parsed.hasShotgun ||
      action.rollKind === "no_roll"
  );
}

function evaluateActionCoverEffect(
  action: UnitCombatActionOption,
  targetHasCover: boolean,
  targetHasSaintsReliquary = false,
  passiveIgnoreCover = false
): "none" | "penalty" | "inverted" | "ignored" {
  if (!targetHasCover) return "none";
  if (action.isOphidianRifle) return "inverted";
  if (
    action.parsed.hasIgnoreCover ||
    passiveIgnoreCover ||
    action.rollKind === "no_roll" ||
    targetHasSaintsReliquary
  ) {
    return "ignored";
  }
  return "penalty";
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
  const contactTol =
    ruleset.los?.coverContactToleranceInches ??
    ruleset.los?.coverContactEpsilonInches ??
    0.5;
  const coverMinH = ruleset.los?.coverMinHeightInches ?? 0.5;
  const elevThreshold = ruleset.los?.elevatedAdvantageInches ?? 3.0;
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

    const coverEval = evaluateTargetCover25D({
      observerProfile: profile,
      observerState: virtualObserverState,
      targetProfile,
      targetState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      contactToleranceInches: contactTol,
      minHeightInches: coverMinH,
      infiniteHeightTags,
    });
    const targetFactionId = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      targetProfile
    );
    const targetKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      targetFactionId,
      targetProfile
    );
    const targetHasCover =
      coverEval.hasCover ||
      targetKws.has("COVER") ||
      unitHasFortifyCover(targetState) ||
      unitHasAbyssalArmourWaterCover(state, ruleset.catalog, targetProfile, targetState);
    const targetHasSaintsReliquary = unitHasSaintsReliquary(targetProfile);

    const palanquinElevBonus = getTankPalanquinVirtualElevationBonus(
      profile,
      ruleset.catalog
    );
    const isElevated =
      virtualObserverState.z + palanquinElevBonus - targetState.z >=
      elevThreshold - 1e-4;

    // Pick best in-range weapon/spell: prefer Short Range / IGNORE LONG RANGE solid lines,
    // then Cover inversion/ignore, then primary ranged attacks, then longest range.
    interface CandidateScore {
      action: UnitCombatActionOption & { rangeInches: number };
      isLongRange: boolean;
      ignoresLongRange: boolean;
      isSolidLine: boolean;
      coverEffect: "none" | "penalty" | "inverted" | "ignored";
      hasElevatedBonus: boolean;
    }

    let best: CandidateScore | null = null;
    for (const action of inRangeActions) {
      const passiveRanged = evaluatePassiveRangedKeywords({
        attackerProfile: profile,
        catalog: ruleset.catalog,
        isRangedAttack: action.isRangedAttack,
        category: action.category,
        shortLabel: action.shortLabel,
        isGrenade: action.isGrenade,
        isPistolInMelee: action.isPistolInMelee,
        hasPistol: action.parsed.hasPistol,
        hasShotgun: action.parsed.hasShotgun,
      });
      const isLongRange = los.gap3D > action.rangeInches * 0.5 + 1e-4;
      const ignoresLR = actionIgnoresLongRange(
        action,
        passiveRanged.ignoreLongRange
      );
      const isSolidLine = !isLongRange || ignoresLR;
      const coverEffect = evaluateActionCoverEffect(
        action,
        targetHasCover,
        targetHasSaintsReliquary,
        passiveRanged.ignoreCover
      );
      const hasElevatedBonus = Boolean(
        isElevated &&
          action.isRangedAttack &&
          !action.parsed.hasIgnoreElevatedPosition &&
          action.rollKind !== "no_roll"
      );

      if (!best) {
        best = {
          action,
          isLongRange,
          ignoresLongRange: ignoresLR,
          isSolidLine,
          coverEffect,
          hasElevatedBonus,
        };
        continue;
      }

      const betterSolid = Number(isSolidLine) - Number(best.isSolidLine);
      if (betterSolid !== 0) {
        if (betterSolid > 0) {
          best = {
            action,
            isLongRange,
            ignoresLongRange: ignoresLR,
            isSolidLine,
            coverEffect,
            hasElevatedBonus,
          };
        }
        continue;
      }

      const betterCover =
        coverEffectRank(coverEffect) - coverEffectRank(best.coverEffect);
      if (betterCover !== 0) {
        if (betterCover > 0) {
          best = {
            action,
            isLongRange,
            ignoresLongRange: ignoresLR,
            isSolidLine,
            coverEffect,
            hasElevatedBonus,
          };
        }
        continue;
      }

      const betterRanged =
        Number(action.isRangedAttack) - Number(best.action.isRangedAttack);
      if (betterRanged !== 0) {
        if (betterRanged > 0) {
          best = {
            action,
            isLongRange,
            ignoresLongRange: ignoresLR,
            isSolidLine,
            coverEffect,
            hasElevatedBonus,
          };
        }
        continue;
      }

      if (action.rangeInches > best.action.rangeInches) {
        best = {
          action,
          isLongRange,
          ignoresLongRange: ignoresLR,
          isSolidLine,
          coverEffect,
          hasElevatedBonus,
        };
      }
    }

    if (!best) continue;

    // Mirror Court Greed/Lust/Envy/Gluttony + Black Grail + Iron Sultanate Ranged ±DICE modifiers at the ghost pose for UI preview parity with combatRules.ts
    const courtRangedModifiers =
      best.action.rollKind === "2d6"
        ? [
            ...evaluateCourtOtherSinsAttackActionModifiers({
              state,
              ruleset,
              attackerProfile: profile,
              attackerState: virtualObserverState,
              targetProfile,
              targetState,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
              isTorture: false,
            }),
            ...evaluateBlackGrailAttackActionModifiers({
              state,
              ruleset,
              attackerProfile: profile,
              attackerState: virtualObserverState,
              targetProfile,
              targetState,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
              isTorture: false,
              isLongRange: best.isLongRange,
            }).terms,
            ...evaluateIronSultanateAttackActionModifiers({
              state,
              ruleset,
              attackerProfile: profile,
              attackerState: virtualObserverState,
              targetProfile,
              targetState,
              weaponId: best.action.sourceId,
              weaponSlotKey: best.action.slotKey,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
              isTorture: false,
              isElevated: best.hasElevatedBonus,
              targetHasCoverPenalty: best.coverEffect === "penalty",
              mirrorWeaponAmmoAndElevatedForMoveLoS: true,
            }),
            ...evaluateNewAntiochAttackActionModifiers({
              state,
              ruleset,
              attackerProfile: profile,
              attackerState: virtualObserverState,
              targetProfile,
              targetState,
              actionMode: best.action.actionMode,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
              isTorture: false,
              isGrenade: best.action.isGrenade,
              isHeavy: best.action.parsed.hasHeavy,
              isLongRange: best.isLongRange,
            }).terms,
            ...evaluateHereticAttackActionModifiers({
              state,
              ruleset,
              attackerProfile: profile,
              attackerState: virtualObserverState,
              targetProfile,
              targetState,
              actionMode: best.action.actionMode,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
              isTorture: false,
            }).terms,
            ...evaluateMercenariesAttackActionModifiers({
              catalog: ruleset.catalog,
              attackerProfile: profile,
              targetProfile,
              sourceId: best.action.sourceId,
              isRangedAttack: best.action.isRangedAttack,
              isMeleeAttack: best.action.isMeleeAttack,
            }),
          ]
        : [];
    const courtRangedDiceMod = courtRangedModifiers.reduce(
      (sum, t) => sum + t.value,
      0
    );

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
      isSolidLine: best.isSolidLine,
      isLongRange: best.isLongRange,
      ignoresLongRange: best.ignoresLongRange,
      hasCover: targetHasCover,
      coverEffect: best.coverEffect,
      hasElevatedBonus: best.hasElevatedBonus,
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

  const meleeThreat = computeUnitMaxThreatReachInches(
    profile,
    uState,
    ruleset,
    state
  );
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

  const rosterFaction = state.rosters[profile.side].faction;
  const dashAllowanceInches = computeDashMoveAllowance(
    profile,
    ruleset,
    false,
    rosterFaction,
    uState.flags.includes("down"),
    state
  );
  const goldenCalfMatch = findOpposingGoldenCalfAltarForMover(
    state,
    ruleset,
    profile,
    toPos ?? fromPos,
    fromPos
  );
  const goldenCalfDifficultApplied = Boolean(goldenCalfMatch);
  const baseIgnoresDiff = unitIgnoresDifficultTerrain(
    profile,
    ruleset.catalog,
    rosterFaction,
    state
  );
  const ignoresDifficultTerrain = goldenCalfDifficultApplied
    ? false
    : baseIgnoresDiff;
  const hasAbyssal = unitHasAbyssalArmour(profile, ruleset.catalog);
  const abyssalArmourWaterOpen =
    hasAbyssal && state.terrain.some((t) => isWaterTerrainPiece(t));
  const hasLev = unitHasHereticLevitate(profile, ruleset.catalog);
  const effFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFid, profile);

  return {
    dashAllowanceInches,
    ignoresDifficultTerrain,
    goldenCalfDifficultApplied,
    abyssalArmourWaterOpen,
    autoPassClimbAndJump: hasLev,
    immuneToFallInjury: Boolean(profile.fly || kws.has("FLYING") || hasLev),
  };
}
