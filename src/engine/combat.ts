import { clampInt, formatSignedInt } from "./dice";
import type { KeepDiceCount } from "./diceOdds";
import {
  buildUnitLoSOccluders,
  computeBaseOverlapMTV,
  computeLoS25D,
  computePointToPointLoS25D,
  computePointToUnitLoS25D,
  computeUnitToPointLoS25D,
  distance2D,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInBase,
  pointInPolygon,
  resolveNonOverlappingPosition,
  type UnitFootprint3D,
} from "./geometry";
import type {
  ActionRollOutcome,
  BoardConfig,
  DiceRulesConfig,
  InjuryRollOutcome,
  LoSRulesConfig,
  LoSStatus,
  Point2D,
  RolledDie,
  Side,
  StatusFlagDef,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "./types";

/* ============================================================================
 * Rules-Agnostic Pure Combat, Blast/Scatter & Injury Resolution Engine
 * ----------------------------------------------------------------------------
 * ZERO hardcoded faction, warband, weapon, or spell names live in this module.
 * All ruleset-specific traits are passed in via normalized combat specs.
 * ========================================================================== */

export interface CombatModifierTerm {
  label: string;
  value: number;
}

export interface AttackTargetLegalityInput {
  board: BoardConfig;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  losRules?: LoSRulesConfig;
  meleeRangeInches: number;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  allUnits: ReadonlyArray<{ profile: UnitProfile; state: UnitState }>;
  /** Attack mode traits */
  isMeleeAttack: boolean;
  isRangedAttack: boolean;
  isPistolInMelee?: boolean;
  targetsFriendlyNonDemonicOnly?: boolean;
  targetIsDemonic?: boolean;
  rangeInches: number | "melee";
  requiresLoS: boolean;
  allowGroundPointTarget?: boolean;
  isGrenade?: boolean;
  /** Candidate target: either a unit, a targetable destructible terrain piece, OR a 3D battlefield point. */
  targetUnit?: { profile: UnitProfile; state: UnitState } | null;
  targetPoint?: { x: number; y: number; z: number } | null;
  targetTerrainId?: string | null;
  ignoreTerrainIds?: ReadonlySet<string>;
  /** Sequential multi-attack constraints (e.g. AUTOMATIC 6" spread, Focused Fire same-target lock). */
  previousTargetUnit?: { profile: UnitProfile; state: UnitState } | null;
  maxSpreadFromPreviousInches?: number | null;
  lockedSameTargetId?: string | null;
}

export interface ShootingIntoMeleeInfo {
  applies: boolean;
  engagedFriendlyIds: string[];
  validRedirectFriendlyIds: string[];
}

export interface AttackTargetLegalityResult {
  legal: boolean;
  reason: string | null;
  gap2D: number;
  gap3D: number;
  losStatus: LoSStatus;
  isLongRange: boolean;
  isElevatedPosition: boolean;
  attackerEngagedWithEnemy: boolean;
  shootingIntoMelee: ShootingIntoMeleeInfo;
}

function getInfiniteHeightTags(losRules?: LoSRulesConfig): readonly string[] {
  return losRules?.infiniteHeightTags ?? ["smoke"];
}

/**
 * Resolves the standing surface `z` at a 2D battlefield point `(x, y)` from active terrain
 * (ignoring infinite-height volume tags such as `"smoke"`).
 */
export function resolveGroundPointElevationZ(
  point: Point2D,
  terrain: readonly TerrainPiece[],
  losRules?: LoSRulesConfig
): number {
  const infSet = new Set(getInfiniteHeightTags(losRules));
  let bestZ: number | null = null;
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infSet.has(t))) continue;
    if (pointInPolygon(point, piece.points)) {
      if (bestZ === null || piece.floorZ > bestZ) {
        bestZ = piece.floorZ;
      }
    }
  }
  return bestZ ?? 0;
}

/**
 * Pure geometric + engagement legality check for targeting a unit or `1mm` ground point.
 */
export function evaluateAttackTargetLegality(
  input: AttackTargetLegalityInput
): AttackTargetLegalityResult {
  const {
    board,
    terrain,
    statusFlags,
    losRules,
    meleeRangeInches,
    attackerProfile,
    attackerState,
    allUnits,
  } = input;

  const infTags = getInfiniteHeightTags(losRules);
  const elevThreshold = losRules?.elevatedAdvantageInches ?? 3.0;

  const emptyMeleeInfo: ShootingIntoMeleeInfo = {
    applies: false,
    engagedFriendlyIds: [],
    validRedirectFriendlyIds: [],
  };

  if (isUnitNonBlocking(attackerState, statusFlags)) {
    return {
      legal: false,
      reason: "Attacker is Out of Action.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "BLOCKED",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy: false,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  // Check whether attacker is currently within melee reach (1") of any active enemy
  let attackerEngagedWithEnemy = false;
  for (const u of allUnits) {
    if (u.profile.id === attackerProfile.id) continue;
    if (u.profile.side === attackerProfile.side) continue;
    if (isUnitNonBlocking(u.state, statusFlags)) continue;
    const gap = measureBaseEdgeGap2D(
      {
        center: { x: attackerState.x, y: attackerState.y },
        rot: attackerState.rot,
        base: attackerProfile.base,
      },
      {
        center: { x: u.state.x, y: u.state.y },
        rot: u.state.rot,
        base: u.profile.base,
      }
    );
    const g3 = measureBaseEdgeGap3D(gap.gap2D, attackerState.z, u.state.z);
    if (g3 <= meleeRangeInches + 1e-4) {
      attackerEngagedWithEnemy = true;
      break;
    }
  }

  // Normal Ranged Shoot cannot be used while within 1" of an enemy (except PISTOL used in Fight / Free Strike)
  if (
    input.isRangedAttack &&
    !input.isPistolInMelee &&
    attackerEngagedWithEnemy
  ) {
    return {
      legal: false,
      reason: `Cannot Shoot while engaged within ${meleeRangeInches}" of an enemy.`,
      gap2D: 0,
      gap3D: 0,
      losStatus: "CLEAR",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy: true,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  // Ground-point or targetable-terrain targeting (non-Grenade BLAST, or direct attack on targetTerrainId e.g. Field Shrine)
  if (input.targetPoint && !input.targetUnit) {
    const targetingDestructibleTerrain = Boolean(input.targetTerrainId);
    if (
      !targetingDestructibleTerrain &&
      (input.isGrenade || !input.allowGroundPointTarget)
    ) {
      return {
        legal: false,
        reason: input.isGrenade
          ? "Grenades with BLAST must target an enemy model (cannot target ground)."
          : "This attack must target a model.",
        gap2D: 0,
        gap3D: 0,
        losStatus: "BLOCKED",
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }

    const pt = input.targetPoint;
    if (
      pt.x < 0 ||
      pt.x > board.width ||
      pt.y < 0 ||
      pt.y > board.height
    ) {
      return {
        legal: false,
        reason: "Target point is outside the battlefield.",
        gap2D: 0,
        gap3D: 0,
        losStatus: "BLOCKED",
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }

    const effectiveIgnore = new Set<string>(input.ignoreTerrainIds ?? []);
    if (input.targetTerrainId) {
      effectiveIgnore.add(input.targetTerrainId);
    }
    for (const piece of terrain) {
      if (
        piece.tags.includes("targetable_terrain") &&
        pointInPolygon({ x: pt.x, y: pt.y }, piece.points)
      ) {
        effectiveIgnore.add(piece.id);
      }
    }

    const ptLoS = computeUnitToPointLoS25D({
      observerProfile: attackerProfile,
      observerState: attackerState,
      targetPoint: pt,
      terrain,
      statusFlags,
      infiniteHeightTags: infTags,
      ignoreTerrainIds: effectiveIgnore.size > 0 ? effectiveIgnore : undefined,
      unitOccluders: buildUnitLoSOccluders({
        units: allUnits,
        statusFlags,
        excludeUnitIds: [attackerProfile.id],
      }),
    });

    const maxRange =
      typeof input.rangeInches === "number"
        ? input.rangeInches
        : meleeRangeInches;
    if (ptLoS.gap3D > maxRange + 1e-4) {
      return {
        legal: false,
        reason: `Out of range (${ptLoS.gap3D.toFixed(1)}" > ${maxRange}").`,
        gap2D: ptLoS.horizGap,
        gap3D: ptLoS.gap3D,
        losStatus: ptLoS.status,
        isLongRange: ptLoS.gap3D > maxRange * 0.5 + 1e-4,
        isElevatedPosition: attackerState.z - pt.z >= elevThreshold - 1e-4,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }

    if (input.requiresLoS && ptLoS.status === "BLOCKED") {
      return {
        legal: false,
        reason: "Line of Sight to target point is BLOCKED.",
        gap2D: ptLoS.horizGap,
        gap3D: ptLoS.gap3D,
        losStatus: "BLOCKED",
        isLongRange: ptLoS.gap3D > maxRange * 0.5 + 1e-4,
        isElevatedPosition: attackerState.z - pt.z >= elevThreshold - 1e-4,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }

    return {
      legal: true,
      reason: null,
      gap2D: ptLoS.horizGap,
      gap3D: ptLoS.gap3D,
      losStatus: ptLoS.status,
      isLongRange:
        typeof input.rangeInches === "number" &&
        !input.isPistolInMelee &&
        ptLoS.gap3D > input.rangeInches * 0.5 + 1e-4,
      isElevatedPosition: attackerState.z - pt.z >= elevThreshold - 1e-4,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  // Unit targeting
  const target = input.targetUnit;
  if (!target) {
    return {
      legal: false,
      reason: "Select a valid target.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "BLOCKED",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (target.profile.id === attackerProfile.id) {
    return {
      legal: false,
      reason: "Cannot target self.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "BLOCKED",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (isUnitNonBlocking(target.state, statusFlags)) {
    return {
      legal: false,
      reason: "Target is Out of Action.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "BLOCKED",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (input.targetsFriendlyNonDemonicOnly) {
    if (target.profile.side !== attackerProfile.side) {
      return {
        legal: false,
        reason: "Torture ACTION must target a friendly model.",
        gap2D: 0,
        gap3D: 0,
        losStatus: "CLEAR",
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }
    if (input.targetIsDemonic) {
      return {
        legal: false,
        reason: "Torture ACTION cannot target a DEMONIC model.",
        gap2D: 0,
        gap3D: 0,
        losStatus: "CLEAR",
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }
  } else if (target.profile.side === attackerProfile.side) {
    return {
      legal: false,
      reason: "Cannot directly target a friendly model.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "CLEAR",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (
    input.lockedSameTargetId &&
    target.profile.id !== input.lockedSameTargetId
  ) {
    return {
      legal: false,
      reason: "Focused Fire: must target the same model as the first attack.",
      gap2D: 0,
      gap3D: 0,
      losStatus: "CLEAR",
      isLongRange: false,
      isElevatedPosition: false,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (
    input.previousTargetUnit &&
    typeof input.maxSpreadFromPreviousInches === "number" &&
    target.profile.id !== input.previousTargetUnit.profile.id
  ) {
    const prevGap = measureBaseEdgeGap2D(
      {
        center: {
          x: input.previousTargetUnit.state.x,
          y: input.previousTargetUnit.state.y,
        },
        rot: input.previousTargetUnit.state.rot,
        base: input.previousTargetUnit.profile.base,
      },
      {
        center: { x: target.state.x, y: target.state.y },
        rot: target.state.rot,
        base: target.profile.base,
      }
    );
    const prevGap3D = measureBaseEdgeGap3D(
      prevGap.gap2D,
      input.previousTargetUnit.state.z,
      target.state.z
    );
    if (prevGap3D > input.maxSpreadFromPreviousInches + 1e-4) {
      return {
        legal: false,
        reason: `AUTOMATIC target must be within ${input.maxSpreadFromPreviousInches}" of previous target (${prevGap3D.toFixed(1)}").`,
        gap2D: 0,
        gap3D: 0,
        losStatus: "CLEAR",
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy,
        shootingIntoMelee: emptyMeleeInfo,
      };
    }
  }

  const sightlineOccluders = buildUnitLoSOccluders({
    units: allUnits,
    statusFlags,
    excludeUnitIds: [attackerProfile.id],
  });

  const los = computeLoS25D({
    observerProfile: attackerProfile,
    observerState: attackerState,
    targetProfile: target.profile,
    targetState: target.state,
    terrain: terrain as TerrainPiece[],
    statusFlags: statusFlags as StatusFlagDef[],
    infiniteHeightTags: infTags,
    unitOccluders: sightlineOccluders,
  });

  const effectiveMaxRange =
    input.isMeleeAttack || input.isPistolInMelee || input.rangeInches === "melee"
      ? meleeRangeInches
      : input.rangeInches;

  const isLongRange =
    input.isRangedAttack &&
    !input.isPistolInMelee &&
    typeof input.rangeInches === "number" &&
    los.gap3D > input.rangeInches * 0.5 + 1e-4;

  const isElevatedPosition =
    input.isRangedAttack &&
    attackerState.z - target.state.z >= elevThreshold - 1e-4;

  if (los.gap3D > effectiveMaxRange + 1e-4) {
    return {
      legal: false,
      reason: `Out of range (${los.gap3D.toFixed(2)}" > ${effectiveMaxRange}").`,
      gap2D: los.horizGap,
      gap3D: los.gap3D,
      losStatus: los.status,
      isLongRange,
      isElevatedPosition,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  if (input.requiresLoS && los.status === "BLOCKED") {
    return {
      legal: false,
      reason: "Line of Sight is BLOCKED.",
      gap2D: los.horizGap,
      gap3D: los.gap3D,
      losStatus: "BLOCKED",
      isLongRange,
      isElevatedPosition,
      attackerEngagedWithEnemy,
      shootingIntoMelee: emptyMeleeInfo,
    };
  }

  // Evaluate Shooting into Melee (Ranged attacks against an enemy within 1" of any friendly model)
  let shootingIntoMelee = emptyMeleeInfo;
  if (input.isRangedAttack && !input.isPistolInMelee) {
    const engagedFriendlyIds: string[] = [];
    const validRedirectFriendlyIds: string[] = [];

    for (const u of allUnits) {
      if (u.profile.id === attackerProfile.id) continue;
      if (u.profile.side !== attackerProfile.side) continue;
      if (isUnitNonBlocking(u.state, statusFlags)) continue;

      const fg = measureBaseEdgeGap2D(
        {
          center: { x: target.state.x, y: target.state.y },
          rot: target.state.rot,
          base: target.profile.base,
        },
        {
          center: { x: u.state.x, y: u.state.y },
          rot: u.state.rot,
          base: u.profile.base,
        }
      );
      const fg3 = measureBaseEdgeGap3D(fg.gap2D, target.state.z, u.state.z);
      if (fg3 <= meleeRangeInches + 1e-4) {
        engagedFriendlyIds.push(u.profile.id);
        const fLos = computeLoS25D({
          observerProfile: attackerProfile,
          observerState: attackerState,
          targetProfile: u.profile,
          targetState: u.state,
          terrain: terrain as TerrainPiece[],
          statusFlags: statusFlags as StatusFlagDef[],
          infiniteHeightTags: infTags,
          unitOccluders: sightlineOccluders,
        });
        if (
          fLos.gap3D <= effectiveMaxRange + 1e-4 &&
          (!input.requiresLoS || fLos.status !== "BLOCKED")
        ) {
          validRedirectFriendlyIds.push(u.profile.id);
        }
      }
    }

    if (engagedFriendlyIds.length > 0) {
      shootingIntoMelee = {
        applies: true,
        engagedFriendlyIds,
        validRedirectFriendlyIds,
      };
    }
  }

  return {
    legal: true,
    reason: null,
    gap2D: los.horizGap,
    gap3D: los.gap3D,
    losStatus: los.status,
    isLongRange,
    isElevatedPosition,
    attackerEngagedWithEnemy,
    shootingIntoMelee,
  };
}

/* ============================================================================
 * Generic k-of-N Pool Roller (Supports Auto-RNG & Explicit Physical Tabletop Dice)
 * ========================================================================== */

function rollSingleD6(rng: () => number): number {
  const face = Math.floor(rng() * 6) + 1;
  return Math.max(1, Math.min(6, face));
}

export function describeGenericDicePool(
  keepCount: KeepDiceCount,
  rawDiceMod: number
): {
  keepCount: KeepDiceCount;
  poolSize: number;
  keepDirection: "highest" | "lowest";
  diceMod: number;
  summaryText: string;
} {
  const diceMod = clampInt(rawDiceMod, -12, 12);
  const poolSize = keepCount + Math.abs(diceMod);
  const keepDirection = diceMod >= 0 ? "highest" : "lowest";
  const summaryText =
    diceMod === 0
      ? `0 DICE (${poolSize}d6 keep ${keepCount})`
      : `${formatSignedInt(diceMod)} DICE (${poolSize}d6 keep ${keepCount} ${keepDirection})`;
  return {
    keepCount,
    poolSize,
    keepDirection,
    diceMod,
    summaryText,
  };
}

export function rollKeepDicePool(input: {
  keepCount: KeepDiceCount;
  diceMod: number;
  manualDiceValues?: readonly number[] | null;
  fixedDieValues?: readonly number[] | null;
  rng?: () => number;
}): {
  poolSize: number;
  allDice: RolledDie[];
  keptSum: number;
  poolSummary: string;
  fixedDieValues?: number[];
} {
  const desc = describeGenericDicePool(input.keepCount, input.diceMod);
  const rng = input.rng ?? Math.random;
  const rolledValues: number[] = [];
  const appliedFixed: number[] = [];

  if (input.fixedDieValues && input.fixedDieValues.length > 0) {
    for (const rawFix of input.fixedDieValues) {
      if (appliedFixed.length >= desc.poolSize) break;
      if (typeof rawFix === "number" && Number.isFinite(rawFix)) {
        const clamped = clampInt(rawFix, 1, 6);
        appliedFixed.push(clamped);
        rolledValues.push(clamped);
      }
    }
  }

  if (input.manualDiceValues && input.manualDiceValues.length > 0) {
    let manualIdx = 0;
    while (rolledValues.length < desc.poolSize) {
      const v = input.manualDiceValues[manualIdx];
      manualIdx += 1;
      rolledValues.push(
        typeof v === "number" && Number.isFinite(v)
          ? clampInt(v, 1, 6)
          : rollSingleD6(rng)
      );
    }
  } else {
    while (rolledValues.length < desc.poolSize) {
      rolledValues.push(rollSingleD6(rng));
    }
  }

  const indices = rolledValues.map((_, idx) => idx);
  if (desc.diceMod >= 0) {
    indices.sort((a, b) => rolledValues[b] - rolledValues[a] || a - b);
  } else {
    indices.sort((a, b) => rolledValues[a] - rolledValues[b] || a - b);
  }

  const allDice: RolledDie[] = indices.map((origIdx, rank) => ({
    value: rolledValues[origIdx],
    kept: rank < desc.keepCount,
  }));

  const keptSum = allDice.reduce(
    (acc, d) => (d.kept ? acc + d.value : acc),
    0
  );

  return {
    poolSize: desc.poolSize,
    allDice,
    keptSum,
    poolSummary: desc.summaryText,
    ...(appliedFixed.length > 0 ? { fixedDieValues: appliedFixed } : {}),
  };
}

/* ============================================================================
 * Shooting-into-Melee Pre-Roll & Action / Success Roll Resolution
 * ========================================================================== */

export function resolveShootingIntoMeleePreRoll(input: {
  shootingIntoMelee: ShootingIntoMeleeInfo;
  manualDie?: number | null;
  preferredRedirectFriendlyId?: string | null;
  rng?: () => number;
}): {
  rolled: boolean;
  die: number;
  redirectedToUnitId: string | null;
  autoFailed: boolean;
} {
  if (!input.shootingIntoMelee.applies) {
    return {
      rolled: false,
      die: 6,
      redirectedToUnitId: null,
      autoFailed: false,
    };
  }
  const rng = input.rng ?? Math.random;
  const die =
    typeof input.manualDie === "number" && Number.isFinite(input.manualDie)
      ? clampInt(input.manualDie, 1, 6)
      : rollSingleD6(rng);

  if (die >= 4) {
    return {
      rolled: true,
      die,
      redirectedToUnitId: null,
      autoFailed: false,
    };
  }

  const valid = input.shootingIntoMelee.validRedirectFriendlyIds;
  if (valid.length === 0) {
    return {
      rolled: true,
      die,
      redirectedToUnitId: null,
      autoFailed: true,
    };
  }

  let chosen = valid[0];
  if (
    input.preferredRedirectFriendlyId &&
    valid.includes(input.preferredRedirectFriendlyId)
  ) {
    chosen = input.preferredRedirectFriendlyId;
  } else if (valid.length > 1) {
    const idx = Math.min(valid.length - 1, Math.floor(rng() * valid.length));
    chosen = valid[idx];
  }

  return {
    rolled: true,
    die,
    redirectedToUnitId: chosen,
    autoFailed: false,
  };
}

export type ResolvedActionOutcome =
  | ActionRollOutcome
  | "AUTO_SUCCESS"
  | "FUMBLE"
  | "NO_ROLL";

export interface ResolveCombatActionInput {
  rulesetDice: DiceRulesConfig;
  rollKind: "2d6" | "auto_success" | "no_roll";
  diceMod: number;
  successTargetOverride?: number;
  critTargetOverride?: number;
  canCrit?: boolean;
  hasFumble?: boolean;
  isRisky?: boolean;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  rng?: () => number;
}

export interface ResolvedCombatActionRoll {
  outcome: ResolvedActionOutcome;
  isHit: boolean;
  isCrit: boolean;
  isFumbleSelfHit: boolean;
  endsActivationOnRiskyFail: boolean;
  poolSummary: string;
  allDice: RolledDie[];
  keptSum: number;
}

export function resolveCombatActionRoll(
  input: ResolveCombatActionInput
): ResolvedCombatActionRoll {
  if (input.rollKind === "no_roll") {
    return {
      outcome: "NO_ROLL",
      isHit: true,
      isCrit: false,
      isFumbleSelfHit: false,
      endsActivationOnRiskyFail: false,
      poolSummary: "No Roll Required",
      allDice: [],
      keptSum: 0,
    };
  }

  if (input.rollKind === "auto_success") {
    return {
      outcome: "AUTO_SUCCESS",
      isHit: true,
      isCrit: false,
      isFumbleSelfHit: false,
      endsActivationOnRiskyFail: false,
      poolSummary: "Automatic Success",
      allDice: [],
      keptSum: input.successTargetOverride ?? input.rulesetDice.successTarget,
    };
  }

  const rolled = rollKeepDicePool({
    keepCount: 2,
    diceMod: input.diceMod,
    manualDiceValues: input.manualActionDice,
    fixedDieValues: input.fixedActionDieValues,
    rng: input.rng,
  });

  const successTarget =
    input.successTargetOverride ?? input.rulesetDice.successTarget;
  const critTarget = input.critTargetOverride ?? input.rulesetDice.critTarget;
  const canCrit = input.canCrit ?? true;

  // Fix #7: FUMBLE on <= 2 treats the attack as an automatic Successful attack targeting the attacker
  // (overriding SCATTER!).
  if (input.hasFumble && rolled.keptSum <= 2) {
    return {
      outcome: "FUMBLE",
      isHit: false,
      isCrit: false,
      isFumbleSelfHit: true,
      endsActivationOnRiskyFail: Boolean(input.isRisky),
      poolSummary: rolled.poolSummary,
      allDice: rolled.allDice,
      keptSum: rolled.keptSum,
    };
  }

  if (canCrit && rolled.keptSum >= critTarget) {
    return {
      outcome: "CRITICAL",
      isHit: true,
      isCrit: true,
      isFumbleSelfHit: false,
      endsActivationOnRiskyFail: false,
      poolSummary: rolled.poolSummary,
      allDice: rolled.allDice,
      keptSum: rolled.keptSum,
    };
  }

  if (rolled.keptSum >= successTarget) {
    return {
      outcome: "SUCCESS",
      isHit: true,
      isCrit: false,
      isFumbleSelfHit: false,
      endsActivationOnRiskyFail: false,
      poolSummary: rolled.poolSummary,
      allDice: rolled.allDice,
      keptSum: rolled.keptSum,
    };
  }

  return {
    outcome: "FAIL",
    isHit: false,
    isCrit: false,
    isFumbleSelfHit: false,
    endsActivationOnRiskyFail: Boolean(input.isRisky),
    poolSummary: rolled.poolSummary,
    allDice: rolled.allDice,
    keptSum: rolled.keptSum,
  };
}

/* ============================================================================
 * BLAST, SCATTER, FUMBLE Self-Blast & 1" Friendly Melee Chain-Splash Resolver
 * ========================================================================== */

export interface BlastTargetHit {
  unitId: string;
  side: Side;
  /** True iff this model was the directly targeted model on a direct hit (Crit +INJURY DICE eligible). */
  isPrimaryTarget: boolean;
  /** True iff friendly to the attacker. */
  isFriendlyToAttacker: boolean;
  /** True iff outside the BLAST X" sphere, pulled into the blast via <= 1" proximity to a blasted enemy. */
  isMeleeChainSplash: boolean;
  /**
   * Fix #8 (3-Sin Burning Inferno): True ONLY for the directly targeted enemy on a hit,
   * OR a model whose base contains the scattered target point on a Failed SCATTER roll.
   */
  getsDirectOrScatterBaseHitBonus: boolean;
  distanceFromCenter3D: number;
}

export interface ResolveBlastAndScatterInput {
  board: BoardConfig;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  losRules?: LoSRulesConfig;
  impassableTag?: string;
  meleeRangeInches: number;
  attackerSide: Side;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  allUnits: ReadonlyArray<{ profile: UnitProfile; state: UnitState }>;
  blastRadiusInches: number;
  blastIgnoresLoS?: boolean;
  hasScatter?: boolean;
  /** Compass angle in degrees (0 = North/+y, 90 = East/+x, clockwise) chosen by opponent on SCATTER. */
  scatterAngleDeg?: number;
  successTarget: number;
  actionOutcome: ResolvedActionOutcome;
  actionKeptSum: number;
  primaryTargetUnit?: { profile: UnitProfile; state: UnitState } | null;
  originalTargetPoint?: { x: number; y: number; z: number } | null;
}

export interface ResolvedBlastOutcome {
  blastOccurred: boolean;
  blastCenter: { x: number; y: number; z: number } | null;
  scatterApplied: boolean;
  scatterDistanceInches: number;
  scatterAngleDeg: number;
  scatterBlockedOrOffBoard: boolean;
  scatterBlockReason: string | null;
  hits: BlastTargetHit[];
}

/**
 * Computes the scattered impact point `d = (successTarget - roll)"` along `angleDeg`
 * (`0°` = North/+y, `90°` = East/+x, clockwise) and validates board bounds + LoS to original target.
 */
export function computeScatteredBlastPoint(input: {
  board: BoardConfig;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  losRules?: LoSRulesConfig;
  impassableTag?: string;
  originPoint: { x: number; y: number; z: number };
  originalTargetUnit?: { profile: UnitProfile; state: UnitState } | null;
  distanceInches: number;
  angleDeg: number;
}): {
  point: { x: number; y: number; z: number };
  blocked: boolean;
  reason: string | null;
} {
  const rad = (input.angleDeg * Math.PI) / 180;
  const x = input.originPoint.x + input.distanceInches * Math.sin(rad);
  const y = input.originPoint.y + input.distanceInches * Math.cos(rad);
  const z = resolveGroundPointElevationZ({ x, y }, input.terrain, input.losRules);
  const pt = { x, y, z };

  if (
    x < 0 ||
    x > input.board.width ||
    y < 0 ||
    y > input.board.height
  ) {
    return {
      point: pt,
      blocked: true,
      reason: "Scattered off the battlefield.",
    };
  }

  const impTag = input.impassableTag ?? "impassable";
  const infSet = new Set(getInfiniteHeightTags(input.losRules));
  for (const piece of input.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infSet.has(t))) continue;
    if (
      piece.tags.includes(impTag) &&
      piece.blockingZ > piece.floorZ + 0.1 &&
      pointInPolygon({ x, y }, piece.points)
    ) {
      return {
        point: pt,
        blocked: true,
        reason: `Scattered into impassable terrain (${piece.label}).`,
      };
    }
  }

  const infTags = getInfiniteHeightTags(input.losRules);
  const losStatus = input.originalTargetUnit
    ? computePointToUnitLoS25D({
        originPoint: pt,
        targetProfile: input.originalTargetUnit.profile,
        targetState: input.originalTargetUnit.state,
        terrain: input.terrain,
        statusFlags: input.statusFlags,
        infiniteHeightTags: infTags,
      }).status
    : computePointToPointLoS25D({
        pointA: pt,
        pointB: input.originPoint,
        terrain: input.terrain,
        infiniteHeightTags: infTags,
      });

  if (losStatus === "BLOCKED") {
    return {
      point: pt,
      blocked: true,
      reason: "Scattered to a point with no Line of Sight to original target.",
    };
  }

  return {
    point: pt,
    blocked: false,
    reason: null,
  };
}

export function resolveBlastAndScatterTargets(
  input: ResolveBlastAndScatterInput
): ResolvedBlastOutcome {
  const {
    board,
    terrain,
    statusFlags,
    losRules,
    meleeRangeInches,
    attackerSide,
    attackerProfile,
    attackerState,
    allUnits,
    blastRadiusInches,
    actionOutcome,
  } = input;

  const infTags = getInfiniteHeightTags(losRules);
  const initialOrigin: { x: number; y: number; z: number } =
    input.primaryTargetUnit
      ? {
          x: input.primaryTargetUnit.state.x,
          y: input.primaryTargetUnit.state.y,
          z: input.primaryTargetUnit.state.z,
        }
      : input.originalTargetPoint ?? {
          x: attackerState.x,
          y: attackerState.y,
          z: attackerState.z,
        };

  let blastCenter: { x: number; y: number; z: number } | null = null;
  let scatterApplied = false;
  let scatterDistanceInches = 0;
  const scatterAngleDeg = input.scatterAngleDeg ?? 0;

  if (actionOutcome === "FUMBLE") {
    // Fix #7: FUMBLE overrides SCATTER and centers the BLAST directly on the attacking model's base!
    blastCenter = {
      x: attackerState.x,
      y: attackerState.y,
      z: attackerState.z,
    };
  } else if (
    actionOutcome === "SUCCESS" ||
    actionOutcome === "CRITICAL" ||
    actionOutcome === "AUTO_SUCCESS" ||
    actionOutcome === "NO_ROLL"
  ) {
    blastCenter = initialOrigin;
  } else if (actionOutcome === "FAIL") {
    if (!input.hasScatter) {
      return {
        blastOccurred: false,
        blastCenter: null,
        scatterApplied: false,
        scatterDistanceInches: 0,
        scatterAngleDeg,
        scatterBlockedOrOffBoard: false,
        scatterBlockReason: null,
        hits: [],
      };
    }

    scatterApplied = true;
    scatterDistanceInches = Math.max(0, input.successTarget - input.actionKeptSum);
    const scattered = computeScatteredBlastPoint({
      board,
      terrain,
      statusFlags,
      losRules,
      impassableTag: input.impassableTag,
      originPoint: initialOrigin,
      originalTargetUnit: input.primaryTargetUnit,
      distanceInches: scatterDistanceInches,
      angleDeg: scatterAngleDeg,
    });

    if (scattered.blocked) {
      return {
        blastOccurred: false,
        blastCenter: scattered.point,
        scatterApplied: true,
        scatterDistanceInches,
        scatterAngleDeg,
        scatterBlockedOrOffBoard: true,
        scatterBlockReason: scattered.reason,
        hits: [],
      };
    }
    blastCenter = scattered.point;
  }

  if (!blastCenter) {
    return {
      blastOccurred: false,
      blastCenter: null,
      scatterApplied: false,
      scatterDistanceInches: 0,
      scatterAngleDeg,
      scatterBlockedOrOffBoard: false,
      scatterBlockReason: null,
      hits: [],
    };
  }

  // Deduplicated hit map keyed by unitId (Fix #8)
  const hitMap = new Map<string, BlastTargetHit>();
  const blastedEnemies: Array<{ profile: UnitProfile; state: UnitState }> = [];

  const isDirectSuccessOnTargetModel =
    !scatterApplied &&
    actionOutcome !== "FUMBLE" &&
    Boolean(input.primaryTargetUnit);

  // Pass 1: All active models within BLAST X" (3D distance) and LoS from `blastCenter`
  for (const u of allUnits) {
    if (isUnitNonBlocking(u.state, statusFlags)) continue;

    const isDirectModelCenter =
      (actionOutcome === "FUMBLE" && u.profile.id === attackerProfile.id) ||
      (isDirectSuccessOnTargetModel &&
        u.profile.id === input.primaryTargetUnit?.profile.id);

    const ptLoS = computePointToUnitLoS25D({
      originPoint: blastCenter,
      targetProfile: u.profile,
      targetState: u.state,
      terrain,
      statusFlags,
      infiniteHeightTags: infTags,
    });

    const withinRadius =
      isDirectModelCenter || ptLoS.gap3D <= blastRadiusInches + 1e-4;
    if (!withinRadius) continue;

    const hasLoSFromCenter =
      isDirectModelCenter ||
      Boolean(input.blastIgnoresLoS) ||
      ptLoS.status !== "BLOCKED";
    if (!hasLoSFromCenter) continue;

    const isScatterPointOnBase =
      scatterApplied &&
      pointInBase(
        { x: blastCenter.x, y: blastCenter.y },
        { x: u.state.x, y: u.state.y },
        u.state.rot,
        u.profile.base
      ) &&
      Math.abs(u.state.z - blastCenter.z) <= 0.5;

    const isPrimaryTarget = Boolean(
      isDirectSuccessOnTargetModel &&
        u.profile.id === input.primaryTargetUnit?.profile.id
    );

    // v1.1 RAW (e.g. 3-Sin Burning Inferno): direct-target / scatter-onto-base bonus
    // applies ONLY when targeting an enemy model directly or when SCATTER lands onto a model's base —
    // NEVER when deliberately targeting a Ground Point.
    const getsDirectOrScatterBaseHitBonus =
      isPrimaryTarget || isScatterPointOnBase;

    hitMap.set(u.profile.id, {
      unitId: u.profile.id,
      side: u.profile.side,
      isPrimaryTarget,
      isFriendlyToAttacker: u.profile.side === attackerSide,
      isMeleeChainSplash: false,
      getsDirectOrScatterBaseHitBonus,
      distanceFromCenter3D: isDirectModelCenter ? 0 : ptLoS.gap3D,
    });

    if (u.profile.side !== attackerSide) {
      blastedEnemies.push(u);
    }
  }

  // Pass 2: Attacker-friendly active models within 1" (3D) of ANY enemy hit by the blast!
  // Deduplicated via `hitMap.has(u.profile.id)` so a friendly both inside X" and within 1" of an enemy is hit once.
  if (blastedEnemies.length > 0) {
    for (const u of allUnits) {
      if (u.profile.side !== attackerSide) continue;
      if (hitMap.has(u.profile.id)) continue;
      if (isUnitNonBlocking(u.state, statusFlags)) continue;

      let withinMeleeOfBlastedEnemy = false;
      for (const enemy of blastedEnemies) {
        const g2 = measureBaseEdgeGap2D(
          {
            center: { x: u.state.x, y: u.state.y },
            rot: u.state.rot,
            base: u.profile.base,
          },
          {
            center: { x: enemy.state.x, y: enemy.state.y },
            rot: enemy.state.rot,
            base: enemy.profile.base,
          }
        );
        const g3 = measureBaseEdgeGap3D(g2.gap2D, u.state.z, enemy.state.z);
        if (g3 <= meleeRangeInches + 1e-4) {
          withinMeleeOfBlastedEnemy = true;
          break;
        }
      }

      if (withinMeleeOfBlastedEnemy) {
        const ptLoS = computePointToUnitLoS25D({
          originPoint: blastCenter,
          targetProfile: u.profile,
          targetState: u.state,
          terrain,
          statusFlags,
          infiniteHeightTags: infTags,
        });
        hitMap.set(u.profile.id, {
          unitId: u.profile.id,
          side: u.profile.side,
          isPrimaryTarget: false,
          isFriendlyToAttacker: true,
          isMeleeChainSplash: true,
          getsDirectOrScatterBaseHitBonus: false,
          distanceFromCenter3D: ptLoS.gap3D,
        });
      }
    }
  }

  // Sort deterministic order: primary target first, then enemies by distance, then friendlies by distance
  const hits = [...hitMap.values()].sort(
    (a, b) =>
      Number(b.isPrimaryTarget) - Number(a.isPrimaryTarget) ||
      Number(a.isFriendlyToAttacker) - Number(b.isFriendlyToAttacker) ||
      a.distanceFromCenter3D - b.distanceFromCenter3D ||
      a.unitId.localeCompare(b.unitId)
  );

  return {
    blastOccurred: true,
    blastCenter,
    scatterApplied,
    scatterDistanceInches,
    scatterAngleDeg,
    scatterBlockedOrOffBoard: false,
    scatterBlockReason: null,
    hits,
  };
}

/* ============================================================================
 * Injury Flat Modifier, Bloodbath / 4D6 DEADLY Pool & Rider Resolution
 * ========================================================================== */

export interface ComputeNetInjuryModifierInput {
  rulesetDice: DiceRulesConfig;
  /** Non-IMPERVIOUS negative armour + shield modifiers (e.g. Desecrated Saint -3, Pit Locust -2, Standard Armour -1, Shield -1). */
  nonImperviousArmourMod: number;
  /** IMPERVIOUS negative armour + shield modifiers (e.g. Hell Knight Infernal Iron Armour -2). */
  imperviousArmourMod: number;
  ignoreArmour: boolean;
  /** Number of ARMOUR PIERCING steps (usually 0 or 1; shifts surviving negative armour +1 toward 0). */
  armourPiercingCount: number;
  /** Flat weapon / conditional modifiers (e.g. Headtaker +2, Desidian Matchlock +1, Great Hammer +1). */
  weaponFlatMod: number;
  /** Defender reaction modifiers (e.g. Blessing of the Serpent Moon -1/-2/-3). */
  defenderReactionFlatMod?: number;
  /** Manual referee flat modifier override. */
  manualFlatMod?: number;
}

export interface NetInjuryModifierBreakdown {
  survivingArmourMod: number;
  rawUncappedTotal: number;
  netFlatMod: number;
  wasCappedAtArmourCap: boolean;
}

/**
 * Fix #9:
 * 1. `IGNORE ARMOUR` zeroes `nonImperviousArmourMod` (including profile-only non-IMPERVIOUS armour like
 *    Desecrated Saint `-3` and Pit Locust `-2`), while preserving `imperviousArmourMod` (Hell Knight `-2`).
 * 2. `ARMOUR PIERCING` shifts any surviving negative armour/shield modifier toward `0` by `armourPiercingCount`.
 * 3. Sums ALL `+` and `-` flat modifiers FIRST, then clamps any net negative total at `rulesetDice.armourCap` (`-3`).
 */
export function computeNetInjuryModifier(
  input: ComputeNetInjuryModifierInput
): NetInjuryModifierBreakdown {
  const nonImp = Math.min(0, Math.round(input.nonImperviousArmourMod));
  const imp = Math.min(0, Math.round(input.imperviousArmourMod));

  let survivingArmour = (input.ignoreArmour ? 0 : nonImp) + imp;
  const ap = Math.max(0, Math.round(input.armourPiercingCount));
  if (ap > 0 && survivingArmour < 0) {
    survivingArmour = Math.min(0, survivingArmour + ap);
  }

  const rawUncappedTotal =
    survivingArmour +
    Math.round(input.weaponFlatMod) +
    Math.round(input.defenderReactionFlatMod ?? 0) +
    Math.round(input.manualFlatMod ?? 0);

  const negCap = -Math.abs(Math.round(input.rulesetDice.armourCap));
  const wasCappedAtArmourCap = rawUncappedTotal < negCap;
  const netFlatMod = wasCappedAtArmourCap ? negCap : rawUncappedTotal;

  return {
    survivingArmourMod: survivingArmour,
    rawUncappedTotal,
    netFlatMod,
    wasCappedAtArmourCap,
  };
}

export function getInjuryKeepCount(opts: {
  isBloodbath: boolean;
  isDeadly: boolean;
  isTortureInstrument: boolean;
}): KeepDiceCount {
  if (opts.isTortureInstrument) {
    return opts.isBloodbath ? 2 : 1;
  }
  if (opts.isDeadly && opts.isBloodbath) {
    return 4;
  }
  if (opts.isDeadly || opts.isBloodbath) {
    return 3;
  }
  return 2;
}

export function getBloodbathMarkerCost(
  targetIsDown: boolean,
  discount = 0
): number {
  const base = targetIsDown ? 3 : 6;
  return Math.max(2, base - Math.max(0, Math.round(discount)));
}

export interface ResolveTargetInjuryInput {
  rulesetDice: DiceRulesConfig;
  targetCurrentBlood: number;
  targetCurrentBlessing: number;
  targetIsAlreadyDown: boolean;
  targetIsActiveInActivation: boolean;
  /** Bloodbath + extra Blood/Blessing spend */
  useBloodbath: boolean;
  bloodbathCostDiscount?: number;
  /** Extra Blood Markers spent for +1 INJURY DICE each ON TOP OF any Bloodbath cost (Fix #9). */
  extraBloodDiceSpent: number;
  /** Blessing Markers on target spent for -1 INJURY DICE each. */
  targetBlessingSpent: number;
  /** Weapon / spell / Crit / Down / Blood Magic / Manual injury dice sum BEFORE target Blood/Blessing spend. */
  baseInjuryDiceMod: number;
  netFlatMod: number;
  isDeadly?: boolean;
  isTortureInstrument?: boolean;
  /** Doubles Blood Markers caused by the Injury Roll itself (Torture Instrument / Demonic Aura Grenade). */
  doubleRollBloodMarkers?: boolean;
  /** Special roll bypasses */
  forceMinorHitNoRoll?: boolean; // Tormentor Chain
  forceTakenDownNoRoll?: boolean; // Torture ACTION
  directBloodPlacementNoRoll?: number | null; // Raining Blood (1) / Dispassionate Gaze (1 or 2)
  /** Riders & target defenses */
  hasFire?: boolean;
  hasGas?: boolean;
  hasShrapnel?: boolean;
  targetNegatesFire?: boolean;
  targetNegatesGas?: boolean;
  targetNegatesShrapnel?: boolean;
  targetIsGolem?: boolean;
  targetHasUnspentTough?: boolean;
  targetHasStandfast?: boolean;
  targetInSoporificSmog?: boolean;
  naamahriteMinorAsNoEffect?: boolean;
  /** Post-roll Oracle Beast Cloak (3 Sin, once per Turn) -> forces No Effect on Injury Roll. */
  oracleBeastCloakUsed?: boolean;
  /** Economy conversions */
  /** Base Court Mortal Suffering: number of Blood Markers converted into +Sin on friendly DEMONIC model. */
  mortalSufferingSinConverted?: number;
  /** Opponent choice Perversion of God's Laws: number of Blood Markers replaced by stripping 1 Sin from DEMONIC target. */
  perversionSinStripped?: number;
  targetCurrentSin?: number;
  /** Optional physical tabletop dice */
  manualInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export interface ResolvedTargetInjury {
  keepCount: KeepDiceCount;
  totalInjuryDiceMod: number;
  poolSummary: string;
  allDice: RolledDie[];
  keptSum: number;
  netFlatMod: number;
  total: number;
  rawOutcome: InjuryRollOutcome | "TAKEN_DOWN" | "BLOOD_ONLY";
  finalOutcome: InjuryRollOutcome | "TAKEN_DOWN" | "BLOOD_ONLY";
  outcomeLabel: string;
  bloodSpentFromTarget: number;
  blessingSpentFromTarget: number;
  rollBloodGenerated: number;
  riderBloodGenerated: number;
  totalBloodBeforeConversions: number;
  mortalSufferingSinGained: number;
  perversionSinStripped: number;
  finalBloodPlacedOnTarget: number;
  appliesDownFlag: boolean;
  appliesOoaFlag: boolean;
  spendsToughFlag: boolean;
  endsTargetActivation: boolean;
  notes: string[];
}

export function resolveTargetInjury(
  input: ResolveTargetInjuryInput
): ResolvedTargetInjury {
  const notes: string[] = [];

  // 1. Direct Blood-only spell placement (Raining Blood / Dispassionate Gaze)
  if (
    typeof input.directBloodPlacementNoRoll === "number" &&
    input.directBloodPlacementNoRoll > 0
  ) {
    const rawBlood = Math.round(input.directBloodPlacementNoRoll);
    const maxMortal = Math.max(
      0,
      Math.min(rawBlood, Math.round(input.mortalSufferingSinConverted ?? 0))
    );
    const afterMortal = rawBlood - maxMortal;
    const maxPerv = Math.max(
      0,
      Math.min(
        afterMortal,
        Math.round(input.targetCurrentSin ?? 0),
        Math.round(input.perversionSinStripped ?? 0)
      )
    );
    const finalBlood = afterMortal - maxPerv;
    if (maxMortal > 0) {
      notes.push(`Mortal Suffering: +${maxMortal} Sin instead of Blood`);
    }
    if (maxPerv > 0) {
      notes.push(`Perversion of God's Laws: stripped ${maxPerv} Sin instead of Blood`);
    }
    return {
      keepCount: 2,
      totalInjuryDiceMod: 0,
      poolSummary: "Direct Spell Effect",
      allDice: [],
      keptSum: 0,
      netFlatMod: 0,
      total: 0,
      rawOutcome: "BLOOD_ONLY",
      finalOutcome: "BLOOD_ONLY",
      outcomeLabel: `+${rawBlood} Blood`,
      bloodSpentFromTarget: 0,
      blessingSpentFromTarget: 0,
      rollBloodGenerated: 0,
      riderBloodGenerated: rawBlood,
      totalBloodBeforeConversions: rawBlood,
      mortalSufferingSinGained: maxMortal,
      perversionSinStripped: maxPerv,
      finalBloodPlacedOnTarget: finalBlood,
      appliesDownFlag: false,
      appliesOoaFlag: false,
      spendsToughFlag: false,
      endsTargetActivation: false,
      notes,
    };
  }

  // 2. Torture ACTION (no Injury Roll: +1 Sin handled on attacker, target is Taken Down -> full Down entry!)
  if (input.forceTakenDownNoRoll) {
    const rollBlood = input.targetIsAlreadyDown ? 2 : 1;
    const appliesDown = !input.targetIsAlreadyDown;
    const maxPerv = Math.max(
      0,
      Math.min(
        rollBlood,
        Math.round(input.targetCurrentSin ?? 0),
        Math.round(input.perversionSinStripped ?? 0)
      )
    );
    const finalBlood = rollBlood - maxPerv;
    notes.push(
      input.targetIsAlreadyDown
        ? "Taken Down (already Down -> +2 Blood)"
        : "Taken Down (+1 Blood & Down)"
    );
    return {
      keepCount: 1,
      totalInjuryDiceMod: 0,
      poolSummary: "Torture ACTION (No Injury Roll)",
      allDice: [],
      keptSum: 0,
      netFlatMod: 0,
      total: 0,
      rawOutcome: "TAKEN_DOWN",
      finalOutcome: "TAKEN_DOWN",
      outcomeLabel: "Taken Down",
      bloodSpentFromTarget: 0,
      blessingSpentFromTarget: 0,
      rollBloodGenerated: rollBlood,
      riderBloodGenerated: 0,
      totalBloodBeforeConversions: rollBlood,
      mortalSufferingSinGained: 0,
      perversionSinStripped: maxPerv,
      finalBloodPlacedOnTarget: finalBlood,
      appliesDownFlag: appliesDown,
      appliesOoaFlag: false,
      spendsToughFlag: false,
      endsTargetActivation: input.targetIsActiveInActivation,
      notes,
    };
  }

  // 3. Validate Bloodbath + Extra Remaining Blood Markers (Fix #9) & Target Blessing Markers
  const bbCost = getBloodbathMarkerCost(
    input.targetIsAlreadyDown,
    input.bloodbathCostDiscount ?? 0
  );
  const canAffordBloodbath =
    input.useBloodbath && input.targetCurrentBlood >= bbCost;
  const actualBbSpent = canAffordBloodbath ? bbCost : 0;
  const remainingBloodAfterBb = Math.max(
    0,
    input.targetCurrentBlood - actualBbSpent
  );
  const actualExtraBloodDice = clampInt(
    input.extraBloodDiceSpent,
    0,
    remainingBloodAfterBb
  );
  const totalBloodSpent = actualBbSpent + actualExtraBloodDice;
  const actualBlessingSpent = clampInt(
    input.targetBlessingSpent,
    0,
    Math.max(0, input.targetCurrentBlessing)
  );

  if (canAffordBloodbath) {
    notes.push(
      actualExtraBloodDice > 0
        ? `Bloodbath (${actualBbSpent} Blood) + ${actualExtraBloodDice} extra Blood (+${actualExtraBloodDice} INJURY DICE)`
        : `Bloodbath (${actualBbSpent} Blood)`
    );
  } else if (actualExtraBloodDice > 0) {
    notes.push(`Spent ${actualExtraBloodDice} Blood (+${actualExtraBloodDice} INJURY DICE)`);
  }
  if (actualBlessingSpent > 0) {
    notes.push(
      `Target spent ${actualBlessingSpent} Blessing (-${actualBlessingSpent} INJURY DICE)`
    );
  }

  const keepCount = getInjuryKeepCount({
    isBloodbath: canAffordBloodbath,
    isDeadly: Boolean(input.isDeadly),
    isTortureInstrument: Boolean(input.isTortureInstrument),
  });

  const totalInjuryDiceMod =
    Math.round(input.baseInjuryDiceMod) +
    actualExtraBloodDice -
    actualBlessingSpent;

  let allDice: RolledDie[] = [];
  let keptSum = 0;
  let total = 0;
  let poolSummary = "";
  let rawOutcome: InjuryRollOutcome;

  if (input.forceMinorHitNoRoll) {
    // Tormentor Chain: always Minor Hit (do not roll)
    poolSummary = "Dragged Forwards (Auto Minor Hit)";
    rawOutcome = "MINOR_HIT";
    keptSum = input.rulesetDice.injuryBrackets.minorMax;
    total = keptSum;
  } else {
    const rolled = rollKeepDicePool({
      keepCount,
      diceMod: totalInjuryDiceMod,
      manualDiceValues: input.manualInjuryDice,
      rng: input.rng,
    });
    allDice = rolled.allDice;
    keptSum = rolled.keptSum;
    total = keptSum + Math.round(input.netFlatMod);
    poolSummary = rolled.poolSummary;

    const { noEffectMax, minorMax, downMax } = input.rulesetDice.injuryBrackets;
    if (total <= noEffectMax) rawOutcome = "NO_EFFECT";
    else if (total <= minorMax) rawOutcome = "MINOR_HIT";
    else if (total <= downMax) rawOutcome = "DOWN";
    else rawOutcome = "OUT_OF_ACTION";
  }

  let finalOutcome: InjuryRollOutcome = rawOutcome;
  let spendsToughFlag = false;

  if (input.oracleBeastCloakUsed) {
    finalOutcome = "NO_EFFECT";
    notes.push("Oracle Beast Cloak (3 Sin): Injury result changed to No Effect");
  } else {
    // Out of Action defenses: GOLEM (unless Bloodbath), then TOUGH
    if (finalOutcome === "OUT_OF_ACTION") {
      if (input.targetIsGolem && !canAffordBloodbath) {
        finalOutcome = "DOWN";
        notes.push("GOLEM: Out of Action treated as Down (non-Bloodbath)");
      } else if (input.targetHasUnspentTough) {
        finalOutcome = "DOWN";
        spendsToughFlag = true;
        notes.push("TOUGH spent: Out of Action reduced to Down");
      }
    }

    // Minor Hit / Down conversions (Soporific Smog overrides Machine Armour Standfast)
    if (finalOutcome === "MINOR_HIT" && input.naamahriteMinorAsNoEffect) {
      finalOutcome = "NO_EFFECT";
      notes.push("As the Tyrant Made Us: Minor Hit counts as No Effect");
    } else if (finalOutcome === "MINOR_HIT" && input.targetInSoporificSmog) {
      finalOutcome = "DOWN";
      notes.push("Soporific Smog (8\"): Minor Hit becomes Down");
    } else if (
      finalOutcome === "DOWN" &&
      input.targetHasStandfast &&
      !input.targetInSoporificSmog
    ) {
      finalOutcome = "MINOR_HIT";
      notes.push("Standfast (Machine Armour): Down treated as Minor Hit");
    }
  }

  // Compute Injury-Table Blood + Down/OoA state
  let rollBloodGenerated = 0;
  let appliesDownFlag = false;
  let appliesOoaFlag = false;
  let endsTargetActivation = false;

  if (finalOutcome === "MINOR_HIT") {
    rollBloodGenerated = 1;
  } else if (finalOutcome === "DOWN") {
    if (input.targetIsAlreadyDown) {
      rollBloodGenerated = 2;
      notes.push("Already Down: suffers +2 Blood Markers");
    } else {
      rollBloodGenerated = 1;
      appliesDownFlag = true;
      endsTargetActivation = input.targetIsActiveInActivation;
    }
  } else if (finalOutcome === "OUT_OF_ACTION") {
    appliesOoaFlag = true;
    endsTargetActivation = input.targetIsActiveInActivation;
  }

  if (input.doubleRollBloodMarkers && rollBloodGenerated > 0) {
    rollBloodGenerated *= 2;
    notes.push(`Doubled Injury Roll Blood Markers (-> ${rollBloodGenerated})`);
  }

  // Riders: FIRE / GAS / SHRAPNEL (+1 extra Blood even on No Effect unless negated)
  let riderBloodGenerated = 0;
  if (!appliesOoaFlag) {
    if (input.hasFire) {
      if (input.targetNegatesFire) {
        notes.push("NEGATE FIRE blocked +1 Fire Blood");
      } else {
        riderBloodGenerated += 1;
        notes.push("FIRE: +1 Blood");
      }
    }
    if (input.hasGas) {
      if (input.targetNegatesGas) {
        notes.push("NEGATE GAS blocked +1 Gas Blood");
      } else {
        riderBloodGenerated += 1;
        notes.push("GAS: +1 Blood");
      }
    }
    if (input.hasShrapnel) {
      if (input.targetNegatesShrapnel) {
        notes.push("NEGATE SHRAPNEL blocked +1 Shrapnel Blood");
      } else {
        riderBloodGenerated += 1;
        notes.push("SHRAPNEL: +1 Blood");
      }
    }
  }

  const totalBloodBeforeConversions = appliesOoaFlag
    ? 0
    : rollBloodGenerated + riderBloodGenerated;

  // Fix #10: Mortal Suffering converts Blood -> Sin on friendly DEMONIC model while STILL placing target Down!
  const mortalSufferingSinGained = Math.max(
    0,
    Math.min(
      totalBloodBeforeConversions,
      Math.round(input.mortalSufferingSinConverted ?? 0)
    )
  );
  const afterMortal = totalBloodBeforeConversions - mortalSufferingSinGained;
  if (mortalSufferingSinGained > 0) {
    notes.push(
      `Mortal Suffering: converted ${mortalSufferingSinGained} Blood -> +${mortalSufferingSinGained} Sin`
    );
  }

  // Perversion of God's Laws: opponent may strip 1 Sin per remaining Blood on a DEMONIC target
  const perversionSinStripped = Math.max(
    0,
    Math.min(
      afterMortal,
      Math.round(input.targetCurrentSin ?? 0),
      Math.round(input.perversionSinStripped ?? 0)
    )
  );
  const finalBloodPlacedOnTarget = afterMortal - perversionSinStripped;
  if (perversionSinStripped > 0) {
    notes.push(
      `Perversion of God's Laws: opponent stripped ${perversionSinStripped} Sin instead of placing Blood`
    );
  }

  const outcomeLabels: Record<InjuryRollOutcome, string> = {
    NO_EFFECT: "No Effect",
    MINOR_HIT: "Minor Hit",
    DOWN: "Down",
    OUT_OF_ACTION: "Out of Action",
  };

  return {
    keepCount,
    totalInjuryDiceMod,
    poolSummary,
    allDice,
    keptSum,
    netFlatMod: Math.round(input.netFlatMod),
    total,
    rawOutcome,
    finalOutcome,
    outcomeLabel: outcomeLabels[finalOutcome],
    bloodSpentFromTarget: totalBloodSpent,
    blessingSpentFromTarget: actualBlessingSpent,
    rollBloodGenerated,
    riderBloodGenerated,
    totalBloodBeforeConversions,
    mortalSufferingSinGained,
    perversionSinStripped,
    finalBloodPlacedOnTarget,
    appliesDownFlag,
    appliesOoaFlag,
    spendsToughFlag,
    endsTargetActivation,
    notes,
  };
}

/* ============================================================================
 * Straight-Line Forced Pull Calculator (Tormentor Chain <= 12" on <= 40mm base)
 * ========================================================================== */

export function isBaseEligibleForMaxDiameterMm(
  profile: UnitProfile,
  maxMm: number
): boolean {
  if (profile.base.kind === "round") {
    return profile.base.mm <= maxMm + 1e-3;
  }
  return Math.max(profile.base.widthMm, profile.base.lengthMm) <= maxMm + 1e-3;
}

/**
 * Computes the exact final `{ x, y, z }` destination when pulling `target` up to `pullDistanceInches`
 * (`0..12"`) in a straight line directly toward `attacker`, stopping flush against `attacker` or any
 * blocking unit / impassable wall along the segment without overlapping bases.
 */
export function computeStraightLinePullDestination(input: {
  board: BoardConfig;
  terrain: readonly TerrainPiece[];
  statusFlags: readonly StatusFlagDef[];
  losRules?: LoSRulesConfig;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState;
  allUnits: ReadonlyArray<{ profile: UnitProfile; state: UnitState }>;
  pullDistanceInches: number;
}): { x: number; y: number; z: number; movedInches: number } {
  const {
    board,
    terrain,
    statusFlags,
    losRules,
    attackerProfile,
    attackerState,
    targetProfile,
    targetState,
    allUnits,
  } = input;

  const maxPull = Math.max(0, input.pullDistanceInches);
  const start = { x: targetState.x, y: targetState.y };
  const goal = { x: attackerState.x, y: attackerState.y };
  const totalCenterDist = distance2D(start, goal);
  if (maxPull <= 1e-4 || totalCenterDist <= 1e-4) {
    return {
      x: targetState.x,
      y: targetState.y,
      z: targetState.z,
      movedInches: 0,
    };
  }

  // Measure current 2D base-edge gap so we don't overshoot through the attacker's center
  const curGap = measureBaseEdgeGap2D(
    { center: start, rot: targetState.rot, base: targetProfile.base },
    { center: goal, rot: attackerState.rot, base: attackerProfile.base }
  );
  const desiredTravel = Math.min(maxPull, curGap.gap2D);
  if (desiredTravel <= 1e-4) {
    return {
      x: targetState.x,
      y: targetState.y,
      z: targetState.z,
      movedInches: 0,
    };
  }

  const ux = (goal.x - start.x) / totalCenterDist;
  const uy = (goal.y - start.y) / totalCenterDist;
  const rawCandidate: Point2D = {
    x: start.x + ux * desiredTravel,
    y: start.y + uy * desiredTravel,
  };
  const candidateZ = resolveGroundPointElevationZ(
    rawCandidate,
    terrain,
    losRules
  );
  const targetEffH = getEffectiveSilhouetteHeight(
    targetProfile,
    targetState,
    statusFlags as StatusFlagDef[]
  );

  const blockers: UnitFootprint3D[] = [];
  for (const u of allUnits) {
    if (u.profile.id === targetProfile.id) continue;
    if (isUnitNonBlocking(u.state, statusFlags)) continue;
    blockers.push({
      id: u.profile.id,
      side: u.profile.side,
      center: { x: u.state.x, y: u.state.y },
      rot: u.state.rot,
      base: u.profile.base,
      z: u.state.z,
      effHeight: getEffectiveSilhouetteHeight(
        u.profile,
        u.state,
        statusFlags as StatusFlagDef[]
      ),
    });
  }

  // Also ensure no overlap with attacker even if attacker sits at a slightly different elevation
  const resolvedPos = resolveNonOverlappingPosition({
    candidate: rawCandidate,
    rot: targetState.rot,
    base: targetProfile.base,
    zEnd: candidateZ,
    effHeight: targetEffH,
    blockers,
    board,
    approachFrom: start,
    terrain,
  });

  // Guarantee 2D non-overlap against attacker base only when on the same vertical collision tier (|Δz| < 2.0")
  const atkMtv =
    Math.abs(candidateZ - attackerState.z) < 2.0 - 1e-4
      ? computeBaseOverlapMTV(
          { center: resolvedPos, rot: targetState.rot, base: targetProfile.base },
          { center: goal, rot: attackerState.rot, base: attackerProfile.base },
          start,
          0
        )
      : null;
  const finalXY = atkMtv
    ? { x: resolvedPos.x + atkMtv.x, y: resolvedPos.y + atkMtv.y }
    : resolvedPos;
  const finalZ = resolveGroundPointElevationZ(finalXY, terrain, losRules);

  return {
    x: Number(finalXY.x.toFixed(3)),
    y: Number(finalXY.y.toFixed(3)),
    z: finalZ,
    movedInches: distance2D(start, finalXY),
  };
}
