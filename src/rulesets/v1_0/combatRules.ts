/**
 * Trench Crusade v1.1 combat rules barrel facade.
 * Domain modules live under ./combat/* with strictly acyclic dependencies:
 *   keywordsAndArmour -> actionExtractor -> previewAndOdds -> subAttackExecutor -> retreatFreeStrikes
 */

export {
  resolveAmmunitionConferredKeyword,
  isWeaponEligibleForAmmunition,
  type ParsedWeaponKeywords,
  parseWeaponKeywords,
  type DefenderArmourSplit,
  canUnitBeForcedMoved,
  resolveDefenderArmourSplit,
  unitHasStandfastArmour,
  unitHasSaintsReliquary,
} from "./combat/keywordsAndArmour";
export {
  type UnitCombatActionOption,
  planDefaultSinDeductions,
  filterCombatActionsForMenuGroup,
  extractUnitCombatActions,
} from "./combat/actionExtractor";
export {
  type PerTargetInjuryModifiers,
  type CombatAttackToggles,
  type FlatInjuryPresentationBreakdown,
  type TargetDefenseProfile,
  type CombatPreviewContext,
  type EvaluateAttackInput,
  type AttackEvaluationResult,
  isTargetInOpposingSlothSoporificSmog,
  buildTargetDefenseProfile,
  type LockedTenderiserMaulState,
  getLockedTenderiserMaulState,
  resolveEffectiveTenderiserMaulMode,
  evaluateAttack,
  buildCombatPreviewContext,
  type AffectedTargetInjuryPreview,
  buildAffectedTargetInjuryPreviews,
} from "./combat/previewAndOdds";
export {
  type PerTargetInjuryDecision,
  type PendingManualLedgeCheck,
  type ExecuteCombatSubAttackInput,
  type UnitCombatStateDelta,
  type ExecutedCombatSubAttackPlan,
  executeCombatSubAttack,
  executeDirectAttackAgainstFieldShrine,
} from "./combat/subAttackExecutor";
export {
  type RetreatFreeStrikeStepSummary,
  type RetreatFreeStrikesResult,
  selectBestFreeStrikeAction,
  type RetreatFreeStrikeQueueItem,
  type PendingRetreatFreeStrikePayload,
  type PendingRetreatFreeStrikeInfo,
  getPendingRetreatFreeStrike,
  applyRetreatOnLeaveHooks,
  collectEligibleRetreatFreeStrikes,
  type ResolveSingleRetreatFreeStrikeResult,
  resolveSingleRetreatFreeStrike,
  executeRetreatFreeStrikes,
} from "./combat/retreatFreeStrikes";
