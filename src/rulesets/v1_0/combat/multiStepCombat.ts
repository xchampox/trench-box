import {
  isBaseEligibleForMaxDiameterMm,
  resolveBlastAndScatterTargets,
  resolveCombatActionRoll,
  resolveGroundPointElevationZ,
  resolveShootingIntoMeleePreRoll,
  type BlastTargetHit,
  type ResolvedBlastOutcome,
  type ResolvedCombatActionRoll,
} from "../../../engine/combat";
import { computeInjuryOdds } from "../../../engine/diceOdds";
import {
  buildUnitLoSOccluders,
  computePointToPointLoS25D,
  computePointToUnitLoS25D,
  distance2D,
  detectLedgeDropOffProximity,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  pointInBase,
  pointInPolygon,
  roundCoord,
} from "../../../engine/geometry";
import {
  peekInterruptFrame,
  popInterruptFrame,
  pushInterruptFrame,
} from "../../../engine/interruptStack";
import {
  checkImmediateTableWipe,
  nextDeterministicMatchRng,
  oppositeSide,
  resolveSafeLedgeOrDisplacementLanding,
} from "../../../engine/matchLoop";
import type {
  CombatLogEntry,
  LedgeDropProximity,
  MatchState,
  Point2D,
  RollLogEntry,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import { formatToastActionOutcome, formatDiceRollBreakdown } from "../diceToastFormat";
import {
  buildBlackGrailShieldInterruptFrame,
  buildDirectionalForcedMoveFrame,
  buildEyeOfGodInterruptFrame,
  buildHarrowingAssaultFrame,
  buildHerodicPressDownInterruptFrame,
  buildHitSwapInterruptFrame,
  buildNaamahriteScourgeInterruptFrame,
  buildPetalsOfBloodRosesDecideFrame,
  buildPetalsOfBloodRosesPlaceFrame,
  buildTalismanInterruptFrame,
  buildTemporalAssassinRedeployFrame,
  buildTemporalSlipstreamFrame,
  buildTimeSlipInterruptFrame,
  canOfferEyeOfGodReroll,
  canOfferTalismanActivationSave,
  collectHitSwapCandidates,
  consumeSilverDieForSide,
  didEyeOfGodRerollTriggerOne,
  evaluatePetalsBlastShiftPoint,
  findBestLegalTargetRingSpot,
  findBestPetalsBlastShiftPoint,
  findBestTimeSlipSpot,
  sortBlastHitUnitIdsForCadreOfFlesh,
  syncPieceOfSilverPoolOnUnitOoA,
  unitHasBlackGrailShield,
  validateTimeSlipDestination,
  type HitSwapCandidate,
  type UnspentTalismanSpec,
} from "../interruptRules";
import { canUnitBeForcedMoved } from "./keywordsAndArmour";
import {
  ejectStowedUnitFromCarrier,
  runForcedDisplacementPostHooks,
} from "./forcedDisplacement";
import { executeRetreatFreeStrikes } from "./retreatFreeStrikes";
import { isActiveJointActivationNonRisky } from "../fireteamRules";
import {
  closeInProgressMovementActions,
  collectUnitTraitTokens,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeStandardMoveAllowance,
  getTemporalAssassinActivationState,
  resolveEffectiveUnitMoveCharacteristic,
  spellUsesCastSpellAction,
  unitHasUnholyTrinket,
  validateSinDeductions,
} from "../activationRules";
import {
  unitHasTimeSlip,
} from "../factions/ironSultanatePassives";
import {
  computeUnitWeregildAndStats,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER,
  canCastGoeticSpell,
  hasBrandOfMolochFreeSpell,
  isBestialSkinCloakAvailableThisTurn,
  markBestialSkinCloakUsedThisTurn,
  spendGoeticSpellCost,
} from "../goeticRules";
import { unitHasSurgicalStrike } from "../passiveModifiers";
import {
  evaluateUnitStuntModifiers,
  executeV1FallingInjury,
} from "../stuntRules";
import {
  evaluateCoinSongBlessingGain,
  evaluateOmniaDevorandaMeleeDownSinGain,
  findEligiblePetalsOfBloodRosesBearer,
  findOpposingDisturbingPresenceWarlock,
  is40BoreRingGunWeapon,
  isJawsOfIronWeapon,
  isRuinousPernachWeapon,
  isTargetEligibleForHerodicPressDown,
  sideHasOverindulgence,
} from "../factions/courtPassives";
import {
  getOpponentSpendableSuccessRollPools,
  getTargetInjuryMarkerPool,
  isParasiteGrenadesWeapon,
  resolveOpponentSuccessRollMarkerSpend,
  unitHasParasiteHost,
} from "../factions/blackGrailPassives";
import {
  isAtonementBellWeapon,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasEireBerserker,
  unitHasSupremePontiffsCrucifix,
} from "../factions/newAntiochPassives";
import {
  clearBrokenStealthFlagsOnDraft,
  isTartarusClawsWeapon,
  STEALTH_FLAGS,
  unitHasStealthFlag,
} from "../factions/hereticLegionPassives";
import {
  collectKnightlyCodeKillOptions,
  shouldTriggerBlessedMillstoneUnburden,
  shouldTrenchantGaleroGrantPreInjuryBlessing,
  unitHasActiveSacrificialLamb,
  unitHasMartyrdomDevice,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasWhipOfGod,
  type KnightlyCodeWoundedAllyOption,
} from "../factions/trenchPilgrimsPassives";
import {
  findStowedUnitInCarrier,
  isGoeticWarlockInHereticWarband,
  unitHasMartyrdomCompanion,
} from "../factions/mercenariesPassives";
import { findUnitProfile, listAllBoardUnits } from "./keywordsAndArmour";
import {
  buildStateWithPendingSinDeltas,
  clearAutomaticSequenceTriggers,
  extractUnitCombatActions,
  formatActiveAutomaticSequenceTrigger,
  planDefaultSinDeductions,
  type UnitCombatActionOption,
} from "./actionExtractor";
import {
  buildTargetDefenseProfile,
  evaluateAttack,
  resolveEffectiveTenderiserMaulMode,
  type CombatAttackToggles,
  type PerTargetInjuryModifiers,
} from "./previewAndOdds";
import {
  executeCombatSubAttack,
  type DeferredLedgeFallCheckPlan,
  type ExecutedCombatSubAttackPlan,
  type PerTargetInjuryDecision,
  type PreComputedCombatHitSlot,
  type PreComputedCombatStep1,
  type UnitCombatStateDelta,
} from "./subAttackExecutor";

/* ============================================================================
 * Milestone M6H.2 — Conditional Up-to-3-Step Combat & Interactive SCATTER Loop
 * ----------------------------------------------------------------------------
 * Acyclic DAG position:
 *   keywordsAndArmour -> actionExtractor -> previewAndOdds
 *     -> subAttackExecutor -> multiStepCombat -> retreatFreeStrikes
 *
 * Uses JSON-serializable `MatchState.pendingReaction` entries:
 *   - "combat_scatter"     (Step 1B — interactive opposing-controller d" ring)
 *   - "combat_pre_injury"  (Step 2  — conditional human pre-Injury choices)
 *   - "combat_post_damage" (Step 3  — conditional Parasite Host / Viscera Cannon)
 * ========================================================================== */

export type EffectiveSideController = "human" | "bot";

export type MultiStepCombatStage =
  | "done"
  | "interrupt"
  | "combat_scatter"
  | "combat_pre_injury"
  | "combat_ledge_fall"
  | "combat_post_damage";

export interface TransientBotScatterVisual {
  side: Side;
  origin: Point2D;
  landedPoint: Point2D | null;
  distanceInches: number;
  blastRadiusInches: number;
  angleDeg: number | null;
  hitCount: number;
  summary: string;
}

export interface ScatterArcSegment {
  startDeg: number;
  endDeg: number;
  legal: boolean;
}

export interface EvaluatedScatterCandidate {
  angleDeg: number;
  point: { x: number; y: number; z: number };
  legal: boolean;
  reason: string | null;
  hits: BlastTargetHit[];
}

export interface EvaluatedScatterRing {
  originPoint: { x: number; y: number; z: number };
  distanceInches: number;
  blastRadiusInches: number;
  arcs: ScatterArcSegment[];
  legalCandidates: EvaluatedScatterCandidate[];
  hasAnyLegalAngle: boolean;
}

export interface DeferredCombatFinalizationContext {
  attackerId: string;
  attackerSide: Side;
  actionKey: string;
  actionMode: UnitCombatActionOption["actionMode"];
  weaponSlotKey: string;
  sourceId: string;
  shortLabel: string;
  isAssaultWeapon: boolean;
  isHeavyWeapon: boolean;
  isMeleeAttack: boolean;
  isRangedAttack: boolean;
  isSubmachineGun: boolean;
  isSubmachineGunSecondBurst: boolean;
  isTenderiserMaul: boolean;
  tenderiserMaulMode?: "crushing" | "swinging";
  isTrampleAction: boolean;
  prevFightUsedBeforeTrample: boolean;
  subAttackIndex: number;
  subAttackTotal: number;
  targetUnitId: string | null;
  extraTargetUnitIds: string[];
  targetPoint: { x: number; y: number; z: number } | null;
  toggles: CombatAttackToggles;
  useUnholyTrinketOnFail?: boolean;
  hasReload: boolean;
  puntGunOverchargeExecuted: boolean;
  consumesCharmOfAcedia: boolean;
  consumesTaediumRisky: boolean;
  consumesDivingChargeBonus: boolean;
  usedDivingCharge: boolean;
  usedLongRangeModifier: boolean;
  usedDefendedObstacle: boolean;
  wasRiskyRoll: boolean;
  marksOmniaDevorandaMeleeDown: boolean;
  appliedActivationTriggerKeys: string[];
  endsAttackerActivationOnRiskyFail: boolean;
  actionOutcome: ResolvedCombatActionRoll["outcome"];
  actionKeptSum: number;
  actionAllDice: ResolvedCombatActionRoll["allDice"];
  actionPoolSummary: string;
  meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"];
  effectiveTargetUnitId: string | null;
  rangeInches: number;
  /** M8B.3b: True once `Petals of Blood Roses` has been checked/resolved for this Ranged BLAST attack. */
  petalsChecked?: boolean;
  /** M8B.3b: Resolved opponent `Naamahrite Scourge` choices per target (`true` = IGNORE ARMOUR + Minor->NoEffect, `false` = +1 SIN). */
  naamahriteDecisions?: Record<string, boolean>;
}

export interface PendingCombatScatterPayload {
  finalization: DeferredCombatFinalizationContext;
  originPoint: { x: number; y: number; z: number };
  originalTargetUnitId: string | null;
  scatterDistanceInches: number;
  blastRadiusInches: number;
  blastIgnoresLoS: boolean;
  isBurningInferno3Sin: boolean;
  hasAnyLegalAngle: boolean;
}

export interface BotPreInjuryAutoPlan {
  useBloodMagic: boolean;
  bowOfLetheMode?: "injury_dice" | "ignore_armour";
  useSurgicalStrike: boolean;
  useVileFerment: boolean;
  perTargetModifiers: Record<string, PerTargetInjuryModifiers>;
  summaryBadges: string[];
}

export interface PendingCombatPreInjuryPayload {
  finalization: DeferredCombatFinalizationContext;
  attackerController: EffectiveSideController;
  humanAttackerHasChoice: boolean;
  humanDefenderUnitIds: string[];
  step1BadgeKind: "hit" | "crit" | "scatter" | "fumble" | "auto_hit";
  step1SummaryText: string;
  blastOutcome: ResolvedBlastOutcome | null;
  hitSlots: PreComputedCombatHitSlot[];
  skipTrenchantGaleroPreBlessingIds: string[];
  bloodMagicAvailable: boolean;
  bowOfLetheAvailable: boolean;
  surgicalStrikeAvailable: boolean;
  vileFermentAvailable: boolean;
  botAutoPlan: BotPreInjuryAutoPlan;
  botDefenderBlessingsByUnit: Record<string, number>;
  manualInjuryDiceDefault?: number[] | null;
}

export type KnightlyCodePostDamageChoice =
  | { kind: "blessing" }
  | { kind: "heal_blood"; targetUnitId: string }
  | { kind: "skip" };

export interface PendingLedgeFallCheckEntry {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  ledge: LedgeDropProximity;
  pendingDownMarkerDeltas: Record<string, number>;
  pendingAddFlags: string[];
  pendingRemoveFlags: string[];
  wasActiveUnit: boolean;
}

export interface PendingCombatLedgeFallPayload {
  finalization: DeferredCombatFinalizationContext;
  combatLogEntryId: string;
  checks: PendingLedgeFallCheckEntry[];
  injurySummaryText: string;
  attackerSelfIncapacitated: boolean;
  bloodMagicCastSpent: boolean;
  extraAppliedTriggerKeys: string[];
  bloodPlacedTargetIds?: string[];
  deferredPostDamage?: Omit<
    PendingCombatPostDamagePayload,
    | "finalization"
    | "combatLogEntryId"
    | "injurySummaryText"
    | "attackerSelfIncapacitated"
    | "bloodMagicCastSpent"
    | "extraAppliedTriggerKeys"
  > | null;
}

export interface PendingCombatPostDamagePayload {
  finalization: DeferredCombatFinalizationContext;
  combatLogEntryId: string;
  parasiteHostEligible: boolean;
  parasiteCanRemoveBlood: boolean;
  parasiteCanRemoveInfection: boolean;
  visceraSelfSacrificeEligible: boolean;
  visceraTargetUnitId: string | null;
  visceraMaxPump: number;
  knightlyCodeEligible?: boolean;
  knightlyCodeCanGainSelfBlessing?: boolean;
  knightlyCodeWoundedAllies?: KnightlyCodeWoundedAllyOption[];
  blessedMillstoneEligible?: boolean;
  injurySummaryText: string;
  attackerSelfIncapacitated: boolean;
  bloodMagicCastSpent: boolean;
  extraAppliedTriggerKeys: string[];
  bloodPlacedTargetIds?: string[];
}

export interface MultiStepCombatResult {
  ok: boolean;
  reason?: string;
  state: MatchState;
  stage: MultiStepCombatStage;
  toastMessage: string;
  toastTone: "info" | "success" | "warn" | "error";
  nextSubAttackRecommended: boolean;
  subAttackIndex: number;
  subAttackTotal: number;
  endedAttackerActivation: boolean;
  botScatterVisual?: TransientBotScatterVisual | null;
  committedLogEntry?: CombatLogEntry | null;
  committedPlan?: ExecutedCombatSubAttackPlan | null;
}

/* ============================================================================
 * Shared Controller & Angle Geometry Helpers (Single Source of Truth)
 * ========================================================================== */

/**
 * Resolves the effective controller for `side`:
 * - Sandbox (`matchConfig == null`) and Proving Ground benches (`provingGround === true`): `"human"`
 * - Match with `matchConfig.controllers[side] === "ai"`: `"bot"`
 * - Otherwise: `"human"`
 */
export function resolveSideController(
  state: MatchState,
  side: Side
): EffectiveSideController {
  if (!state.matchConfig || state.matchConfig.provingGround === true) {
    return "human";
  }
  const ctrl = state.matchConfig.controllers?.[side];
  return ctrl === "ai" ? "bot" : "human";
}

/**
 * Converts a compass scatter angle (`0°` = North `+y`, `90°` = East `+x`, clockwise)
 * and distance `d"` around `origin` into world coordinates.
 * Shared across `multiStepCombat.ts` and `CombatPanel` so cursor projection and arcs never drift.
 */
export function scatterAngleToWorldPoint(
  origin: Point2D,
  distanceInches: number,
  angleDeg: number
): Point2D {
  const rad = (normalizeDegrees(angleDeg) * Math.PI) / 180;
  return {
    x: roundCoord(origin.x + distanceInches * Math.sin(rad)),
    y: roundCoord(origin.y + distanceInches * Math.cos(rad)),
  };
}

/**
 * Projects a cursor world point onto the compass bearing (`0°` = North `+y`, `90°` = East `+x`, clockwise)
 * measured from `origin`. Exact inverse of `scatterAngleToWorldPoint`.
 */
export function projectCursorToScatterAngle(
  origin: Point2D,
  cursorWorld: Point2D
): number {
  const dx = cursorWorld.x - origin.x;
  const dy = cursorWorld.y - origin.y;
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  return normalizeDegrees((Math.atan2(dx, dy) * 180) / Math.PI);
}

/**
 * Returns true for attacks/abilities whose on-hit effect never rolls on the Injury Table
 * (1-click finalization; never pauses on Step 2 `Pre-Injury`).
 */
export function isNoInjuryRollAttack(
  action: UnitCombatActionOption,
  targetProfile?: UnitProfile | null
): boolean {
  if (
    action.actionMode === "torture" ||
    action.isTormentorChain ||
    action.isAtonementBell ||
    action.isNecroticGaze ||
    action.isRainingBlood ||
    action.isDispassionateGaze ||
    action.isCharmOfAcedia
  ) {
    return true;
  }
  const lowId = action.sourceId.trim().toLowerCase();
  const lowLabel = action.shortLabel.trim().toLowerCase();
  if (
    lowId === "ab_armourofthefly" ||
    lowId === "ab_suckeddry" ||
    lowLabel.includes("sucked dry")
  ) {
    return true;
  }
  if (
    (lowId === "ab_beelzebubsembrace" ||
      lowLabel.includes("beelzebub's embrace") ||
      lowLabel.includes("beelzebubs embrace")) &&
    targetProfile &&
    isBaseEligibleForMaxDiameterMm(targetProfile, 32)
  ) {
    return true;
  }
  return false;
}

/* ============================================================================
 * Pending Reaction Typed Readers
 * ========================================================================== */

export function getPendingCombatScatter(
  state: MatchState
): { reactionId: string; awaitingSide: Side; payload: PendingCombatScatterPayload } | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "combat_scatter" || !rx.payload) return null;
  const payload = rx.payload as unknown as PendingCombatScatterPayload;
  if (!payload.finalization || !payload.originPoint) return null;
  return { reactionId: rx.id, awaitingSide: rx.awaitingSide, payload };
}

export function getPendingCombatPreInjury(
  state: MatchState
): { reactionId: string; awaitingSide: Side; payload: PendingCombatPreInjuryPayload } | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "combat_pre_injury" || !rx.payload) return null;
  const payload = rx.payload as unknown as PendingCombatPreInjuryPayload;
  if (!payload.finalization || !Array.isArray(payload.hitSlots)) return null;
  return { reactionId: rx.id, awaitingSide: rx.awaitingSide, payload };
}

export function getPendingCombatLedgeFall(
  state: MatchState
): { reactionId: string; awaitingSide: Side; payload: PendingCombatLedgeFallPayload } | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "combat_ledge_fall" || !rx.payload) return null;
  const payload = rx.payload as unknown as PendingCombatLedgeFallPayload;
  if (!payload.finalization || !Array.isArray(payload.checks) || payload.checks.length === 0) {
    return null;
  }
  return { reactionId: rx.id, awaitingSide: rx.awaitingSide, payload };
}

export function getPendingCombatPostDamage(
  state: MatchState
): { reactionId: string; awaitingSide: Side; payload: PendingCombatPostDamagePayload } | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "combat_post_damage" || !rx.payload) return null;
  const payload = rx.payload as unknown as PendingCombatPostDamagePayload;
  if (!payload.finalization) return null;
  return { reactionId: rx.id, awaitingSide: rx.awaitingSide, payload };
}

export function isPendingMultiStepCombatReaction(state: MatchState): boolean {
  const k = state.pendingReaction?.kind;
  return (
    k === "combat_scatter" ||
    k === "combat_pre_injury" ||
    k === "combat_ledge_fall" ||
    k === "combat_post_damage"
  );
}

/* ============================================================================
 * Internal Draft State Mutation Helpers (Zero Non-Canvas Engine Edits)
 * ========================================================================== */

function makeId(prefix: string, state: MatchState): string {
  const seq = (state.combatLog?.length ?? 0) + (state.rollLog?.length ?? 0) + (state.rngCursor ?? 0) + 1;
  return `${prefix}_${state.turn}_${seq}_${Math.random().toString(36).slice(2, 6)}`;
}

function adjustDraftMarker(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  markerId: string,
  delta: number
): void {
  const u = draft.units[unitId];
  if (!u || !delta) return;
  if (markerId === "blood" && delta > 0) {
    const p = findUnitProfile(draft, unitId);
    if (
      p &&
      (unitHasEireBerserker(p, ruleset.catalog) ||
        unitHasPilgrimBloodMarkerImmunity(p, ruleset.catalog))
    ) {
      return;
    }
  }
  const maxVal = ruleset.markerTypes.find((m) => m.id === markerId)?.max ?? 6;
  const next = Math.max(0, Math.min(maxVal, Math.round((u.markers[markerId] ?? 0) + delta)));
  if (next <= 0) delete u.markers[markerId];
  else u.markers[markerId] = next;
}

export function spawnFallenMartyrdomDeviceMarkerIfNeeded(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const u = draft.units[unitId];
  const prof = findUnitProfile(draft, unitId);
  if (!u || !prof) return false;
  if (!u.flags.includes("ooa")) return false;
  if (
    u.flags.includes("martyrdom_device_spent") ||
    u.flags.includes("awaited_morale_exempt")
  ) {
    return false;
  }
  const hasDevice =
    unitHasMartyrdomDevice(prof, ruleset.catalog) ||
    unitHasMartyrdomCompanion(prof, ruleset.catalog);
  if (!hasDevice) return false;
  const markerId = `martyrdom_marker_${unitId}`;
  if (draft.scenarioMarkers.some((m) => m.id === markerId)) return false;
  draft.scenarioMarkers.push({
    id: markerId,
    label: `💣 Martyrdom Device (${prof.code})`,
    kind: "interactable",
    x: roundCoord(u.x),
    y: roundCoord(u.y),
    z: roundCoord(u.z),
    controlledBy: prof.side,
  });
  return true;
}

function applyDraftUnitDelta(
  draft: MatchState,
  ruleset: RulesetConstants,
  delta: UnitCombatStateDelta,
  causedByUnitId?: string | null
): void {
  const u = draft.units[delta.unitId];
  if (!u) return;
  for (const [mk, mv] of Object.entries(delta.markerDeltas)) {
    adjustDraftMarker(draft, ruleset, delta.unitId, mk, Number(mv));
  }
  if (delta.removeFlags.length > 0) {
    const rem = new Set(delta.removeFlags);
    u.flags = u.flags.filter((f) => !rem.has(f));
  }
  for (const addF of delta.addFlags) {
    if (addF && !u.flags.includes(addF)) u.flags.push(addF);
  }
  // M8B.3b: Sin Eater Forced Ejection on Out of Action result (even if reduced to Down by TOUGH)
  if (
    (delta.addFlags.includes("ooa") || delta.addFlags.includes("tough_spent")) &&
    findStowedUnitInCarrier(draft, delta.unitId)
  ) {
    const ej = ejectStowedUnitFromCarrier({
      draft,
      ruleset,
      carrierId: delta.unitId,
      mode: "forced_ooa",
      rng: nextDeterministicMatchRng(draft, `sin_eater_eject_${delta.unitId}`),
    });
    if (ej.fallRollLogEntries.length > 0) {
      draft.rollLog = [...ej.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
    }
  }
  if (u.flags.includes("ooa")) {
    u.flags = u.flags.filter((f) => f !== "down");
    syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
    spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, delta.unitId);
  }
  if (typeof delta.setOracleCloakUsedTurn === "number") {
    u.oracleCloakUsedTurn = Math.max(1, Math.round(delta.setOracleCloakUsedTurn));
  }
  if (delta.movedTo) {
    const prevPose = { x: u.x, y: u.y, z: u.z, rot: u.rot };
    const prof = findUnitProfile(draft, delta.unitId);
    if (prof && !isUnitNonBlocking(u, ruleset.statusFlags)) {
      const prevZ = u.z;
      const safe = findSafeLedgeLandingSpot(
        draft,
        ruleset,
        prof,
        u.rot,
        { x: delta.movedTo.x, y: delta.movedTo.y },
        delta.movedTo.z,
        {
          upperZ: prevZ,
          requireBelowUpperZ: delta.movedTo.z < prevZ - 0.05,
          fallbackPos: { x: u.x, y: u.y, z: prevZ },
        }
      );
      u.x = roundCoord(safe.x);
      u.y = roundCoord(safe.y);
      u.z = roundCoord(safe.z);
    } else {
      u.x = roundCoord(delta.movedTo.x);
      u.y = roundCoord(delta.movedTo.y);
      u.z = roundCoord(delta.movedTo.z);
    }
    u.flags = u.flags.filter((f) => f !== "fortified" && f !== "dug_in");

    const movedNow =
      Math.hypot(u.x - prevPose.x, u.y - prevPose.y, u.z - prevPose.z) > 1e-4;
    if (movedNow) {
      // Combat Biologist `Vivisector` `Inflict Pain`: forced retreat triggers Retreat Free Strikes
      if (
        delta.triggersRetreatFreeStrikes &&
        !isUnitNonBlocking(u, ruleset.statusFlags)
      ) {
        const destPose = { x: u.x, y: u.y, z: u.z };
        u.x = prevPose.x;
        u.y = prevPose.y;
        u.z = prevPose.z;
        const fsRes = executeRetreatFreeStrikes({
          draft,
          ruleset,
          retreatingUnitId: delta.unitId,
          rngFactory: (salt) =>
            nextDeterministicMatchRng(draft, `vivisector_fs_${delta.unitId}_${salt}`),
        });
        if (!fsRes.haltedByDownOrOoa && !isUnitNonBlocking(u, ruleset.statusFlags)) {
          u.x = destPose.x;
          u.y = destPose.y;
          u.z = destPose.z;
        }
        if (fsRes.rollLogEntries.length > 0) {
          draft.rollLog = [...fsRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
        }
        if (fsRes.combatLogEntries.length > 0) {
          draft.combatLog = [...fsRes.combatLogEntries, ...(draft.combatLog ?? [])].slice(0, 40);
        }
      }

      // Acyclic scenario forced-move hooks (e.g. Scenario VIII `From Below` Ichor Pit Volatile Reaction)
      runForcedDisplacementPostHooks({
        draft,
        ruleset,
        movedUnitId: delta.unitId,
        causedByUnitId: delta.forcedMovedByUnitId ?? causedByUnitId ?? null,
        prevPose,
      });
    }
  }
}

function getOrCreateDelta(
  map: Map<string, UnitCombatStateDelta>,
  unitId: string
): UnitCombatStateDelta {
  let d = map.get(unitId);
  if (!d) {
    d = { unitId, markerDeltas: {}, addFlags: [], removeFlags: [] };
    map.set(unitId, d);
  }
  return d;
}

function addDeltaMarker(
  d: UnitCombatStateDelta,
  markerId: string,
  delta: number
): void {
  if (delta === 0) return;
  d.markerDeltas[markerId] = (d.markerDeltas[markerId] ?? 0) + delta;
}

function collectActionFromState(
  state: MatchState,
  ruleset: RulesetConstants,
  fin: DeferredCombatFinalizationContext
): UnitCombatActionOption | null {
  const acts = extractUnitCombatActions(state, ruleset, fin.attackerId, {
    freeStrikeOnly: fin.actionMode === "free_strike",
    ignoreActivationLocks: true,
    activeSequenceActionKey: fin.actionKey,
  });
  return acts.find((a) => a.actionKey === fin.actionKey) ?? null;
}

/* ============================================================================
 * Interactive SCATTER Candidate Validator & Ring Sampler (Rulebook p. 27)
 * ========================================================================== */

/**
 * Validates a single candidate scatter point `P_s(theta)` at exact distance `d"` from `P_0`:
 * - Must lie strictly inside board bounds and outside impassable blocking terrain interiors.
 * - Checks 2.5D Line of Sight strictly between `P_0` and `P_s` (never re-checking attacker LoS or range).
 * - When the original target was a model, tests `1mm` `P_s` on `z_surface` against that model's
 *   vertical silhouette band (excluding that original target's body-core cylinder and any landed-on
 *   model's body-core cylinder so landing on a base never self-occludes).
 * - When the original target was `⊕ Ground`, tests point-to-point `1mm` height.
 */
export function validateScatterCandidatePoint(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerSide: Side;
  originPoint: { x: number; y: number; z: number };
  originalTargetUnitId: string | null;
  distanceInches: number;
  angleDeg: number;
  blastRadiusInches: number;
  blastIgnoresLoS: boolean;
}): EvaluatedScatterCandidate {
  const {
    state,
    ruleset,
    attackerSide,
    originPoint,
    originalTargetUnitId,
    distanceInches,
    blastRadiusInches,
    blastIgnoresLoS,
  } = input;
  const angleDeg = normalizeDegrees(input.angleDeg);
  const xy = scatterAngleToWorldPoint(originPoint, distanceInches, angleDeg);
  const z = resolveGroundPointElevationZ(xy, state.terrain, ruleset.los);
  const point = { x: xy.x, y: xy.y, z };

  if (
    xy.x < 0 ||
    xy.x > state.board.width ||
    xy.y < 0 ||
    xy.y > state.board.height
  ) {
    return {
      angleDeg,
      point,
      legal: false,
      reason: "Scatter point is outside battlefield bounds.",
      hits: [],
    };
  }

  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const infSet = new Set(infTags);
  const impTag = ruleset.movement.impassableTag ?? "impassable";
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infSet.has(t))) continue;
    if (
      piece.tags.includes(impTag) &&
      piece.blockingZ > piece.floorZ + 0.1 &&
      pointInPolygon(xy, piece.points)
    ) {
      return {
        angleDeg,
        point,
        legal: false,
        reason: `Scatter point lands inside impassable terrain (${piece.label}).`,
        hits: [],
      };
    }
  }

  const allUnits = listAllBoardUnits(state);
  const excludeIds: string[] = [];
  if (originalTargetUnitId) excludeIds.push(originalTargetUnitId);

  // Exclude any model whose base contains P_s so landing on a model's base does not self-occlude
  for (const u of allUnits) {
    if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;
    if (
      pointInBase(xy, { x: u.state.x, y: u.state.y }, u.state.rot, u.profile.base) &&
      Math.abs(u.state.z - z) <= 0.5
    ) {
      if (!excludeIds.includes(u.profile.id)) {
        excludeIds.push(u.profile.id);
      }
    }
  }

  const unitOccluders = buildUnitLoSOccluders({
    units: allUnits,
    statusFlags: ruleset.statusFlags,
    excludeUnitIds: excludeIds,
  });

  const origProfile = originalTargetUnitId
    ? findUnitProfile(state, originalTargetUnitId)
    : undefined;
  const origState = origProfile ? state.units[origProfile.id] : undefined;

  const isRayBlockedByUnitOccluders = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number }
  ): boolean => {
    if (unitOccluders.length === 0) return false;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-8) return false;
    for (const oc of unitOccluders) {
      const t = ((oc.x - a.x) * dx + (oc.y - a.y) * dy) / lenSq;
      if (t <= 0.005 || t >= 0.995) continue;
      const cx = a.x + dx * t;
      const cy = a.y + dy * t;
      const dist = Math.hypot(oc.x - cx, oc.y - cy);
      if (dist >= oc.coreRadius - 1e-4) continue;
      const rayZ = a.z + (b.z - a.z) * t;
      if (rayZ > oc.z + 1e-3 && rayZ < oc.z + oc.bodyHeight - 1e-3) {
        return true;
      }
    }
    return false;
  };

  // Test 1mm point P_s on z_surface against original target unit's vertical silhouette band,
  // or point-to-point 1mm height when original target was Ground, checking both terrain and interposing unit body-cores.
  const psLoS = { x: point.x, y: point.y, z: point.z + 0.04 };
  let losStatus: "CLEAR" | "PARTIAL" | "BLOCKED";
  if (origProfile && origState && !isUnitNonBlocking(origState, ruleset.statusFlags)) {
    losStatus = computePointToUnitLoS25D({
      originPoint: point,
      targetProfile: origProfile,
      targetState: origState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: infTags,
    }).status;
    if (losStatus !== "BLOCKED" && unitOccluders.length > 0) {
      const origH = getEffectiveSilhouetteHeight(
        origProfile,
        origState,
        ruleset.statusFlags
      );
      const samplesZ = [
        origState.z + 0.04,
        origState.z + origH * 0.5,
        origState.z + origH,
      ];
      const anyUnblockedByUnits = samplesZ.some(
        (zSample) =>
          !isRayBlockedByUnitOccluders(psLoS, {
            x: origState.x,
            y: origState.y,
            z: zSample,
          })
      );
      if (!anyUnblockedByUnits) losStatus = "BLOCKED";
    }
  } else {
    losStatus = computePointToPointLoS25D({
      pointA: point,
      pointB: originPoint,
      terrain: state.terrain,
      infiniteHeightTags: infTags,
    });
    if (
      losStatus !== "BLOCKED" &&
      isRayBlockedByUnitOccluders(psLoS, {
        x: originPoint.x,
        y: originPoint.y,
        z: originPoint.z + 0.04,
      })
    ) {
      losStatus = "BLOCKED";
    }
  }

  if (losStatus === "BLOCKED") {
    return {
      angleDeg,
      point,
      legal: false,
      reason: "Line of Sight blocked between original target and scatter point.",
      hits: [],
    };
  }

  // Legal scatter point — collect BLAST X" targets (including Demonic Aura terrain-ignoring blast & 1" melee chain-splash)
  const hitMap = new Map<string, BlastTargetHit>();
  const blastedEnemies: Array<{ profile: UnitProfile; state: UnitState }> = [];

  for (const u of allUnits) {
    if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;
    const ptLoS = computePointToUnitLoS25D({
      originPoint: point,
      targetProfile: u.profile,
      targetState: u.state,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: infTags,
    });
    if (ptLoS.gap3D > blastRadiusInches + 1e-4) continue;
    if (!blastIgnoresLoS && ptLoS.status === "BLOCKED") continue;

    const landedOnBase =
      pointInBase(xy, { x: u.state.x, y: u.state.y }, u.state.rot, u.profile.base) &&
      Math.abs(u.state.z - z) <= 0.5;

    hitMap.set(u.profile.id, {
      unitId: u.profile.id,
      side: u.profile.side,
      isPrimaryTarget: false,
      isFriendlyToAttacker: u.profile.side === attackerSide,
      isMeleeChainSplash: false,
      getsDirectOrScatterBaseHitBonus: landedOnBase,
      distanceFromCenter3D: ptLoS.gap3D,
    });
    if (u.profile.side !== attackerSide) {
      blastedEnemies.push(u);
    }
  }

  // Pass 2: friendly-to-attacker models within 1" of any enemy hit by the blast
  if (blastedEnemies.length > 0) {
    const meleeRange = ruleset.movement.meleeRangeInches;
    for (const u of allUnits) {
      if (u.profile.side !== attackerSide) continue;
      if (hitMap.has(u.profile.id)) continue;
      if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;

      let withinMelee = false;
      for (const enemy of blastedEnemies) {
        const g2 = measureBaseEdgeGap2D(
          { center: { x: u.state.x, y: u.state.y }, rot: u.state.rot, base: u.profile.base },
          { center: { x: enemy.state.x, y: enemy.state.y }, rot: enemy.state.rot, base: enemy.profile.base }
        ).gap2D;
        if (measureBaseEdgeGap3D(g2, u.state.z, enemy.state.z) <= meleeRange + 1e-4) {
          withinMelee = true;
          break;
        }
      }
      if (withinMelee) {
        const ptLoS = computePointToUnitLoS25D({
          originPoint: point,
          targetProfile: u.profile,
          targetState: u.state,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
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

  const hits = [...hitMap.values()].sort(
    (a, b) =>
      Number(a.isFriendlyToAttacker) - Number(b.isFriendlyToAttacker) ||
      a.distanceFromCenter3D - b.distanceFromCenter3D ||
      a.unitId.localeCompare(b.unitId)
  );

  return {
    angleDeg,
    point,
    legal: true,
    reason: null,
    hits,
  };
}

function collectBlastHitsAroundPoint(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerSide: Side;
  point: { x: number; y: number; z: number };
  blastRadiusInches: number;
  blastIgnoresLoS: boolean;
}): BlastTargetHit[] {
  const { state, ruleset, attackerSide, point, blastRadiusInches, blastIgnoresLoS } = input;
  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const allUnits = listAllBoardUnits(state);
  const xy = { x: point.x, y: point.y };
  const z = point.z;
  const hitMap = new Map<string, BlastTargetHit>();
  const blastedEnemies: Array<{ profile: UnitProfile; state: UnitState }> = [];

  for (const u of allUnits) {
    if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;
    const ptLoS = computePointToUnitLoS25D({
      originPoint: point,
      targetProfile: u.profile,
      targetState: u.state,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: infTags,
    });
    if (ptLoS.gap3D > blastRadiusInches + 1e-4) continue;
    if (!blastIgnoresLoS && ptLoS.status === "BLOCKED") continue;

    const landedOnBase =
      pointInBase(xy, { x: u.state.x, y: u.state.y }, u.state.rot, u.profile.base) &&
      Math.abs(u.state.z - z) <= 0.5;

    hitMap.set(u.profile.id, {
      unitId: u.profile.id,
      side: u.profile.side,
      isPrimaryTarget: false,
      isFriendlyToAttacker: u.profile.side === attackerSide,
      isMeleeChainSplash: false,
      getsDirectOrScatterBaseHitBonus: landedOnBase,
      distanceFromCenter3D: ptLoS.gap3D,
    });
    if (u.profile.side !== attackerSide) {
      blastedEnemies.push(u);
    }
  }

  if (blastedEnemies.length > 0) {
    const meleeRange = ruleset.movement.meleeRangeInches;
    for (const u of allUnits) {
      if (u.profile.side !== attackerSide) continue;
      if (hitMap.has(u.profile.id)) continue;
      if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;

      let withinMelee = false;
      for (const enemy of blastedEnemies) {
        const g2 = measureBaseEdgeGap2D(
          { center: { x: u.state.x, y: u.state.y }, rot: u.state.rot, base: u.profile.base },
          { center: { x: enemy.state.x, y: enemy.state.y }, rot: enemy.state.rot, base: enemy.profile.base }
        ).gap2D;
        if (measureBaseEdgeGap3D(g2, u.state.z, enemy.state.z) <= meleeRange + 1e-4) {
          withinMelee = true;
          break;
        }
      }
      if (withinMelee) {
        const ptLoS = computePointToUnitLoS25D({
          originPoint: point,
          targetProfile: u.profile,
          targetState: u.state,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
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

  return [...hitMap.values()].sort(
    (a, b) =>
      Number(a.isFriendlyToAttacker) - Number(b.isFriendlyToAttacker) ||
      a.distanceFromCenter3D - b.distanceFromCenter3D ||
      a.unitId.localeCompare(b.unitId)
  );
}

/**
 * Samples the full 360° scatter ring at 5° increments plus exact bearings to every unit
 * intersecting the `d"` ring, producing contiguous legal/blocked arcs for canvas rendering
 * and the complete legal candidate pool for Auto-Pick / Bot scatter selection.
 */
export function evaluateScatterRing(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerSide: Side;
  originPoint: { x: number; y: number; z: number };
  originalTargetUnitId: string | null;
  distanceInches: number;
  blastRadiusInches: number;
  blastIgnoresLoS: boolean;
}): EvaluatedScatterRing {
  const stepDeg = 5;
  const ringSamples: EvaluatedScatterCandidate[] = [];
  const legalCandidates: EvaluatedScatterCandidate[] = [];

  for (let deg = 0; deg < 360; deg += stepDeg) {
    const c = validateScatterCandidatePoint({
      ...input,
      angleDeg: deg,
    });
    ringSamples.push(c);
    if (c.legal) legalCandidates.push(c);
  }

  // Merge contiguous legal/blocked arcs
  const arcs: ScatterArcSegment[] = [];
  for (let i = 0; i < ringSamples.length; i++) {
    const sDeg = i * stepDeg;
    const eDeg = (i + 1) * stepDeg;
    const isLeg = ringSamples[i].legal;
    const prev = arcs[arcs.length - 1];
    if (prev && prev.legal === isLeg && Math.abs(prev.endDeg - sDeg) < 1e-6) {
      prev.endDeg = eDeg;
    } else {
      arcs.push({ startDeg: sDeg, endDeg: eDeg, legal: isLeg });
    }
  }

  // Also test exact bearings toward every active unit near the d" ring so base-landings are never missed
  const allUnits = listAllBoardUnits(input.state);
  const testedKey = new Set(ringSamples.map((s) => Math.round(s.angleDeg * 10)));
  for (const u of allUnits) {
    if (isUnitNonBlocking(u.state, input.ruleset.statusFlags)) continue;
    const dist = distance2D(input.originPoint, { x: u.state.x, y: u.state.y });
    const { rx, ry } = getBaseRadiiInches(u.profile.base);
    const maxR = Math.max(rx, ry);
    if (Math.abs(dist - input.distanceInches) > maxR + 0.15) continue;
    const exactDeg = projectCursorToScatterAngle(input.originPoint, {
      x: u.state.x,
      y: u.state.y,
    });
    const k = Math.round(exactDeg * 10);
    if (testedKey.has(k)) continue;
    testedKey.add(k);
    const c = validateScatterCandidatePoint({
      ...input,
      angleDeg: exactDeg,
    });
    if (c.legal) legalCandidates.push(c);
  }

  return {
    originPoint: input.originPoint,
    distanceInches: input.distanceInches,
    blastRadiusInches: input.blastRadiusInches,
    arcs,
    legalCandidates,
    hasAnyLegalAngle: legalCandidates.length > 0,
  };
}

/**
 * Deterministically picks the opponent-favorable legal scatter candidate on the `d"` ring:
 * maximizes hits on the attacker's side while avoiding hits on the opposing (choosing) side.
 */
export function pickOpponentOptimalScatterCandidate(input: {
  ring: EvaluatedScatterRing;
  state: MatchState;
  ruleset: RulesetConstants;
  opposingSide: Side;
  isBurningInferno3Sin?: boolean;
}): EvaluatedScatterCandidate | null {
  const { ring, state, ruleset, opposingSide, isBurningInferno3Sin } = input;
  if (ring.legalCandidates.length === 0) return null;

  const oppUnits = state.rosters[opposingSide].profiles
    .map((p) => ({ p, u: state.units[p.id] }))
    .filter((x) => x.u && !isUnitNonBlocking(x.u, ruleset.statusFlags));

  let best: EvaluatedScatterCandidate | null = null;
  let bestScore = -Infinity;

  for (const cand of ring.legalCandidates) {
    let score = 0;
    for (const h of cand.hits) {
      if (h.side === opposingSide) {
        score -= 4.5;
        if (isBurningInferno3Sin && h.getsDirectOrScatterBaseHitBonus) {
          score -= 2.0;
        }
      } else {
        // Attacker's own units caught in scatter!
        score += 3.0;
        if (isBurningInferno3Sin && h.getsDirectOrScatterBaseHitBonus) {
          score += 1.5;
        }
      }
    }
    // Slight deterministic preference to push blast away from opposing units when tied
    if (oppUnits.length > 0) {
      let minOppDist = Infinity;
      for (const ou of oppUnits) {
        const d = distance2D(cand.point, { x: ou.u!.x, y: ou.u!.y });
        if (d < minOppDist) minOppDist = d;
      }
      score += Math.min(20, minOppDist) * 0.01;
    }

    if (
      !best ||
      score > bestScore + 1e-6 ||
      (Math.abs(score - bestScore) <= 1e-6 && cand.angleDeg < best.angleDeg)
    ) {
      best = cand;
      bestScore = score;
    }
  }

  return best;
}

/* ============================================================================
 * Step 2 Pre-Injury Choice Evaluation & Bot Heuristics
 * ========================================================================== */

function computeBotOptimalMarkerSpendForTarget(input: {
  ruleset: RulesetConstants;
  targetProfile: UnitProfile;
  targetState: UnitState;
  bloodbathAvailable: boolean;
  bloodbathCost: number;
  baseInjuryDiceMod: number;
  netFlatMod: number;
  isDeadly: boolean;
  isTortureInstrument: boolean;
  isGolem: boolean;
  hasUnspentTough: boolean;
  hasStandfast: boolean;
  inSoporificSmog: boolean;
  attackerHasOverindulgence: boolean;
}): { useBloodbath: boolean; spendTargetBlood: number; spendTargetInfection: number } {
  const pool = getTargetInjuryMarkerPool(
    input.targetProfile,
    input.targetState,
    input.ruleset.catalog,
    input.bloodbathCost,
    false
  );
  if (
    !pool.bloodbathAvailable &&
    pool.maxExtraBloodDice === 0 &&
    pool.maxExtraInfectionDice === 0
  ) {
    return { useBloodbath: false, spendTargetBlood: 0, spendTargetInfection: 0 };
  }

  const evalOption = (useBb: boolean, reqB: number, reqI: number): number => {
    const p = getTargetInjuryMarkerPool(
      input.targetProfile,
      input.targetState,
      input.ruleset.catalog,
      input.bloodbathCost,
      useBb
    );
    const extraB = Math.min(p.maxExtraBloodDice, reqB);
    const extraI = Math.min(p.maxExtraInfectionDice, reqI);
    const extraTotal = extraB + extraI;
    const totalSpent =
      (useBb ? p.bloodForBloodbath + p.infectionForBloodbath : 0) + extraTotal;
    const keepCount = input.isTortureInstrument
      ? useBb
        ? 2
        : 1
      : input.isDeadly && useBb
      ? 4
      : input.isDeadly || useBb
      ? 3
      : 2;
    const odds = computeInjuryOdds({
      rulesetDice: input.ruleset.dice,
      keepCount,
      injuryDiceMod: input.baseInjuryDiceMod + extraTotal,
      netFlatMod: input.netFlatMod,
      isBloodbath: useBb,
      isGolem: input.isGolem,
      hasUnspentTough: input.hasUnspentTough,
      standfastDownToMinor: input.hasStandfast,
      soporificSmogMinorToDown: input.inSoporificSmog,
    });
    return (
      odds.outOfActionProb * 5.2 +
      odds.downProb * 2.1 +
      odds.minorHitProb * 0.5 -
      totalSpent * 0.28
    );
  };

  let best = { useBloodbath: false, spendTargetBlood: 0, spendTargetInfection: 0 };
  let bestVal = evalOption(false, 0, 0);

  const testCand = (useBb: boolean, b: number, i: number) => {
    const p = getTargetInjuryMarkerPool(
      input.targetProfile,
      input.targetState,
      input.ruleset.catalog,
      input.bloodbathCost,
      useBb
    );
    const effB =
      input.attackerHasOverindulgence && (useBb || b > 0) && p.maxExtraBloodDice > 0
        ? p.maxExtraBloodDice
        : Math.min(p.maxExtraBloodDice, b);
    const effI = Math.min(p.maxExtraInfectionDice, i);
    const v = evalOption(useBb, effB, effI);
    if (v > bestVal + 0.04) {
      bestVal = v;
      best = {
        useBloodbath: useBb,
        spendTargetBlood: effB,
        spendTargetInfection: effI,
      };
    }
  };

  for (let b = 0; b <= pool.maxExtraBloodDice; b++) {
    for (let i = 0; i <= pool.maxExtraInfectionDice; i++) {
      testCand(false, b, i);
    }
  }
  if (pool.bloodbathAvailable) {
    const bbPool = getTargetInjuryMarkerPool(
      input.targetProfile,
      input.targetState,
      input.ruleset.catalog,
      input.bloodbathCost,
      true
    );
    for (let b = 0; b <= bbPool.maxExtraBloodDice; b++) {
      for (let i = 0; i <= bbPool.maxExtraInfectionDice; i++) {
        testCand(true, b, i);
      }
    }
  }

  return best;
}

function buildPreInjuryEvaluation(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  action: UnitCombatActionOption;
  fin: DeferredCombatFinalizationContext;
  hitSlots: PreComputedCombatHitSlot[];
  blastOutcome: ResolvedBlastOutcome | null;
  step1BadgeKind: PendingCombatPreInjuryPayload["step1BadgeKind"];
  step1SummaryText: string;
  manualInjuryDiceDefault?: number[] | null;
}): PendingCombatPreInjuryPayload {
  const { draft, ruleset, action, fin, hitSlots } = input;
  const attackerProfile = findUnitProfile(draft, fin.attackerId)!;
  const attackerState = draft.units[fin.attackerId]!;
  const attackerSide = attackerProfile.side;
  const attackerController = resolveSideController(draft, attackerSide);

  // 1. Pre-apply Trenchant Galero (+1 Blessing before SHRAPNEL Injury Roll) BEFORE checking choices
  const skipTrenchantGaleroPreBlessingIds: string[] = [];
  if (action.parsed.hasShrapnel) {
    const maxBless = ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
    for (const hs of hitSlots) {
      const tp = findUnitProfile(draft, hs.unitId);
      const ts = draft.units[hs.unitId];
      if (!tp || !ts) continue;
      if (
        shouldTrenchantGaleroGrantPreInjuryBlessing(tp, ruleset.catalog, true) &&
        (ts.markers.blessing ?? 0) < maxBless
      ) {
        adjustDraftMarker(draft, ruleset, tp.id, "blessing", 1);
        skipTrenchantGaleroPreBlessingIds.push(tp.id);
      }
    }
  }

  const attackerFactionId = resolveUnitEffectiveFactionId(
    draft,
    ruleset.catalog,
    attackerProfile
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state: draft,
    ruleset,
    factionId: attackerFactionId,
    profile: attackerProfile,
  });
  const attackerKws = new Set(attackerMetrics.keywords);
  const attackerTokens = collectUnitTraitTokens(
    attackerProfile,
    ruleset.catalog,
    attackerFactionId ?? undefined
  );

  // 2. Check unlocked attacker pre-Injury abilities / spells
  // M.U.R.A.D. Bombard (`Echoing Blast`): only direct-hit or scatter-onto-base models take an Injury Roll;
  // all other models in the 3" blast go Down without an Injury Roll.
  const injuryHitSlots = action.isMuradBombard
    ? hitSlots.filter((hs) => hs.getsDirectOrScatterBaseBonus)
    : hitSlots;

  const bloodMagicAvailable = Boolean(
    injuryHitSlots.length > 0 &&
      canCastGoeticSpell(draft, ruleset, fin.attackerId, "up_bloodmagic", {
        excludePrimaryTargetId: fin.effectiveTargetUnitId ?? null,
      }).canCast
  );

  const bowOfLetheAvailable = Boolean(
    action.isBowOfLethe && injuryHitSlots.length > 0
  );

  const vileFermentAvailable = Boolean(
    action.isVomitus &&
      injuryHitSlots.length > 0 &&
      (attackerState.markers.infection ?? 0) >= 2
  );

  const attackerHasSurgicalSkill =
    action.isMeleeAttack &&
    action.actionMode !== "torture" &&
    unitHasSurgicalStrike(attackerProfile, ruleset.catalog) &&
    !(draft.activeActivation?.appliedTriggers ?? []).includes(
      "surgical_strike_used"
    );

  let surgicalStrikeAvailable = false;
  let humanAttackerHasTargetChoice = false;
  const humanDefenderUnitIds: string[] = [];
  const botDefenderBlessingsByUnit: Record<string, number> = {};
  const botPerTargetMods: Record<string, PerTargetInjuryModifiers> = {};
  const botSummaryBadges: string[] = [];

  const isLongRange =
    action.isRangedAttack &&
    !action.isPistolInMelee &&
    typeof action.rangeInches === "number" &&
    fin.rangeInches > action.rangeInches * 0.5 + 1e-4;

  const impactPoint =
    input.blastOutcome?.blastCenter ??
    fin.targetPoint ??
    (fin.effectiveTargetUnitId && draft.units[fin.effectiveTargetUnitId]
      ? {
          x: draft.units[fin.effectiveTargetUnitId]!.x,
          y: draft.units[fin.effectiveTargetUnitId]!.y,
        }
      : null);

  let botMaxTargetNonImpArmour = 0;

  for (const hs of hitSlots) {
    // M.U.R.A.D. Bombard splash-only victims go Down with no Injury Roll — never pause Step 2 for them
    if (action.isMuradBombard && !hs.getsDirectOrScatterBaseBonus) continue;
    const tp = findUnitProfile(draft, hs.unitId);
    const ts = draft.units[hs.unitId];
    if (!tp || !ts || isUnitNonBlocking(ts, ruleset.statusFlags)) continue;

    const def = buildTargetDefenseProfile({
      state: draft,
      ruleset,
      attackerProfile,
      attackerFactionId,
      attackerKws,
      attackerTokens,
      attackerDucatWeregild: attackerMetrics.costDucats,
      action,
      targetProfile: tp,
      targetState: ts,
      isLongRange,
      isPrimaryDirectOrScatterBaseTarget: hs.getsDirectOrScatterBaseBonus,
      impactPoint,
      subAttackIndex0: Math.max(0, fin.subAttackIndex - 1),
      toggles: {
        ...fin.toggles,
        useBloodMagic: false,
        useSurgicalStrike: false,
        useVileFerment: false,
        bowOfLetheMode: action.isBowOfLethe ? "injury_dice" : undefined,
      },
    });

    const isEnemyTarget = tp.side !== attackerSide;
    const targetController = resolveSideController(draft, tp.side);

    // Surgical Strike check: melee hit, target has reducible non-IMPERVIOUS armour < 0, attack doesn't already ignore armour
    const alreadyIgnoresArmour = hs.isPrimaryCritEligible
      ? Boolean(def.flatInjuryPresentation?.ignoreArmourOnCrit)
      : Boolean(def.flatInjuryPresentation?.ignoreArmourNormal);
    if (
      attackerHasSurgicalSkill &&
      isEnemyTarget &&
      !alreadyIgnoresArmour &&
      def.armourSplit.nonImperviousArmourMod < 0
    ) {
      surgicalStrikeAvailable = true;
    }
    if (isEnemyTarget && def.armourSplit.nonImperviousArmourMod < botMaxTargetNonImpArmour) {
      botMaxTargetNonImpArmour = def.armourSplit.nonImperviousArmourMod;
    }

    // Attacker marker spend (enemy targets ONLY; never friendly splash or FUMBLE self-hit)
    if (isEnemyTarget) {
      const pool = getTargetInjuryMarkerPool(
        tp,
        ts,
        ruleset.catalog,
        def.bloodbathCost,
        false
      );
      const hasSpendableMarker =
        pool.maxExtraBloodDice > 0 ||
        pool.maxExtraInfectionDice > 0 ||
        pool.bloodbathAvailable;

      if (attackerController === "human") {
        if (hasSpendableMarker) {
          humanAttackerHasTargetChoice = true;
        }
      } else if (hasSpendableMarker) {
        const atkOver = sideHasOverindulgence(
          draft,
          ruleset.catalog,
          attackerSide,
          attackerProfile
        );
        const pick = computeBotOptimalMarkerSpendForTarget({
          ruleset,
          targetProfile: tp,
          targetState: ts,
          bloodbathAvailable: pool.bloodbathAvailable,
          bloodbathCost: def.bloodbathCost,
          baseInjuryDiceMod:
            def.baseInjuryDiceMod +
            (hs.isPrimaryCritEligible ? def.critBonusInjuryDice : 0),
          netFlatMod: hs.isPrimaryCritEligible
            ? def.netInjuryOnCrit.netFlatMod
            : def.netInjuryOnNormal.netFlatMod,
          isDeadly: Boolean(
            action.parsed.hasDeadly ||
              def.infernalStrikeDeadly ||
              def.muradDirectDeadly
          ),
          isTortureInstrument: Boolean(action.isTortureInstrument),
          isGolem: def.isGolem,
          hasUnspentTough: def.hasUnspentTough,
          hasStandfast: def.hasStandfast,
          inSoporificSmog: def.inSoporificSmog,
          attackerHasOverindulgence: atkOver,
        });
        if (
          pick.useBloodbath ||
          pick.spendTargetBlood > 0 ||
          pick.spendTargetInfection > 0
        ) {
          botPerTargetMods[tp.id] = {
            ...(pick.useBloodbath ? { useBloodbath: true } : {}),
            ...(pick.spendTargetBlood > 0
              ? { spendTargetBlood: pick.spendTargetBlood }
              : {}),
            spendTargetInfection: pick.spendTargetInfection,
          };
          const parts: string[] = [];
          if (pick.useBloodbath) parts.push("Bloodbath");
          if (pick.spendTargetBlood > 0) parts.push(`+${pick.spendTargetBlood}🩸`);
          if (pick.spendTargetInfection > 0) parts.push(`+${pick.spendTargetInfection}☣`);
          botSummaryBadges.push(`[${tp.code}]: ${parts.join(" ")}`);
        }
      }
    }

    // Defender Blessing spend (applies to ANY hit target with Blessing > 0, including friendly splash & FUMBLE)
    const curBless = ts.markers.blessing ?? 0;
    if (curBless > 0) {
      if (targetController === "human") {
        if (!humanDefenderUnitIds.includes(tp.id)) {
          humanDefenderUnitIds.push(tp.id);
        }
      } else {
        // Bot defender heuristic: spend 1 Blessing if target is Elite or hit with >= 0 net Injury mod, 2 if Elite & Bloodbath/Crit
        const isElite = tp.keywords.some((k) => k.toUpperCase() === "ELITE");
        const spend =
          isElite && (hs.isPrimaryCritEligible || botPerTargetMods[tp.id]?.useBloodbath)
            ? Math.min(curBless, 2)
            : isElite || def.netInjuryOnNormal.netFlatMod >= -1
            ? 1
            : 0;
        if (spend > 0) {
          botDefenderBlessingsByUnit[tp.id] = spend;
        }
      }
    }
  }

  // Bot attacker pre-Injury ability decisions
  let botUseBloodMagic = false;
  let botBowMode: "injury_dice" | "ignore_armour" | undefined;
  let botUseSurgicalStrike = false;
  let botUseVileFerment = false;

  if (attackerController === "bot") {
    if (bloodMagicAvailable) {
      const sinAvail = planDefaultSinDeductions(
        draft,
        ruleset,
        attackerSide,
        fin.attackerId,
        1
      ).totalAvailable;
      if (sinAvail >= 2 || hitSlots.length >= 2) {
        botUseBloodMagic = true;
        botSummaryBadges.push("Blood Magic (+1 InjD)");
      }
    }
    if (bowOfLetheAvailable) {
      botBowMode =
        fin.toggles.bowOfLetheMode ??
        (botMaxTargetNonImpArmour <= -2 ? "ignore_armour" : "injury_dice");
      botSummaryBadges.push(
        botBowMode === "ignore_armour"
          ? "Fell Arrows: Ignore Armour"
          : "Fell Arrows: +2 InjD"
      );
    }
    if (surgicalStrikeAvailable) {
      botUseSurgicalStrike = true;
      botSummaryBadges.push("Surgical Strike (Ignore Armour)");
    }
    if (vileFermentAvailable) {
      botUseVileFerment = true;
      botSummaryBadges.push("Vile Ferment (-2☣ → +1 InjMod)");
    }
  }

  const humanAttackerHasChoice =
    attackerController === "human" &&
    (humanAttackerHasTargetChoice ||
      bloodMagicAvailable ||
      bowOfLetheAvailable ||
      surgicalStrikeAvailable ||
      vileFermentAvailable);

  return {
    finalization: fin,
    attackerController,
    humanAttackerHasChoice,
    humanDefenderUnitIds,
    step1BadgeKind: input.step1BadgeKind,
    step1SummaryText: input.step1SummaryText,
    blastOutcome: input.blastOutcome,
    hitSlots,
    skipTrenchantGaleroPreBlessingIds,
    bloodMagicAvailable: attackerController === "human" && bloodMagicAvailable,
    bowOfLetheAvailable: attackerController === "human" && bowOfLetheAvailable,
    surgicalStrikeAvailable:
      attackerController === "human" && surgicalStrikeAvailable,
    vileFermentAvailable: attackerController === "human" && vileFermentAvailable,
    botAutoPlan: {
      useBloodMagic: botUseBloodMagic,
      bowOfLetheMode: botBowMode,
      useSurgicalStrike: botUseSurgicalStrike,
      useVileFerment: botUseVileFerment,
      perTargetModifiers: botPerTargetMods,
      summaryBadges: botSummaryBadges,
    },
    botDefenderBlessingsByUnit,
    manualInjuryDiceDefault: input.manualInjuryDiceDefault ?? null,
  };
}

/* ============================================================================
 * Deferred Sub-Attack Finalization (Step 1 Fast Path / Step 1B Miss / Step 2 / Step 3)
 * ========================================================================== */

function finalizeDeferredCombatSubAttack(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  fin: DeferredCombatFinalizationContext;
  attackerSelfIncapacitated: boolean;
  bloodMagicCastSpent: boolean;
  extraAppliedTriggerKeys?: readonly string[];
  hitTargetIds?: readonly string[];
  bloodPlacedTargetIds?: readonly string[];
  skipTalismanPrompt?: boolean;
}): {
  endedAttackerActivation: boolean;
  endsReason: string | null;
  nextSubAttackRecommended: boolean;
  talismanPrompted?: boolean;
} {
  const {
    draft,
    ruleset,
    fin,
    attackerSelfIncapacitated,
    bloodMagicCastSpent,
    extraAppliedTriggerKeys,
    hitTargetIds,
    bloodPlacedTargetIds,
    skipTalismanPrompt = false,
  } = input;

  draft.pendingReaction = null;

  const attackerProf = findUnitProfile(draft, fin.attackerId);
  const act = draft.activeActivation;
  const isOutOfActivationCmd = Boolean(fin.toggles?.isOutOfActivationCommand);
  let endsReason: string | null = null;
  let talismanPrompted = false;

  if (isOutOfActivationCmd) {
    // Rulebook p. 13 Law 4: failing a Risky roll or RELOAD during an out-of-activation
    // commanded ACTION ends ONLY that out-of-activation command, never the active turn-owner.
    endsReason = null;
  } else if (attackerSelfIncapacitated) {
    endsReason = "Attacker incapacitated by self-hit";
  } else if (fin.puntGunOverchargeExecuted) {
    endsReason = "Punt Gun Overcharge completed";
  } else if (
    fin.endsAttackerActivationOnRiskyFail &&
    attackerProf &&
    !unitHasSupremePontiffsCrucifix(attackerProf, ruleset.catalog) &&
    !isActiveJointActivationNonRisky(draft, fin.attackerId)
  ) {
    const atkU = draft.units[fin.attackerId];
    if (
      fin.useUnholyTrinketOnFail &&
      atkU &&
      unitHasUnholyTrinket(attackerProf, atkU, ruleset.catalog)
    ) {
      if (!atkU.flags.includes("unholy_trinket_spent")) {
        atkU.flags.push("unholy_trinket_spent");
      }
    } else if (
      !skipTalismanPrompt &&
      act &&
      act.unitId === fin.attackerId &&
      atkU
    ) {
      const talisman = canOfferTalismanActivationSave(
        draft,
        ruleset,
        attackerProf,
        atkU
      );
      if (talisman) {
        const frame = buildTalismanInterruptFrame({
          frameId: makeId("int_tal", draft),
          dedupKey: `talisman:${draft.turn}:${fin.attackerId}:${fin.actionKey}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
          actorProfile: attackerProf,
          talisman,
          failedRollLabel: fin.shortLabel,
          payload: {
            contextKind: "combat_talisman",
            fin,
          },
        });
        if (pushInterruptFrame(draft, frame)) {
          talismanPrompted = true;
        } else {
          endsReason = "RISKY Success Roll failed";
        }
      } else {
        endsReason = "RISKY Success Roll failed";
      }
    } else {
      endsReason = "RISKY Success Roll failed";
    }
  } else if (fin.hasReload && fin.subAttackIndex >= fin.subAttackTotal) {
    endsReason = "RELOAD completed";
  }

  let endedAttackerActivation = false;
  if (!isOutOfActivationCmd && act && act.unitId === fin.attackerId) {
    // RAW non-BG3 cross-partner movement closure: Partner B committing an attack closes Partner A's in-progress movement
    if (act.fireteamPartnerSnapshot) {
      if (
        act.fireteamPartnerSnapshot.movementSlot !== null &&
        act.fireteamPartnerSnapshot.moveUsedInches > 1e-4
      ) {
        act.fireteamPartnerSnapshot.moveActionClosed = true;
      }
      if (
        act.fireteamPartnerSnapshot.dashAttempted &&
        act.fireteamPartnerSnapshot.dashPassed
      ) {
        act.fireteamPartnerSnapshot.dashActionClosed = true;
      }
    }

    if (
      (act.fireteamPartnerId || draft.jointActivation) &&
      (fin.actionOutcome === "SUCCESS" ||
        fin.actionOutcome === "CRITICAL" ||
        fin.actionOutcome === "AUTO_SUCCESS") &&
      hitTargetIds &&
      hitTargetIds.length > 0
    ) {
      const joint = act.jointHitTargetIds ?? [];
      for (const tid of hitTargetIds) {
        const k = `${fin.attackerId}:${tid}`;
        if (!joint.includes(k)) joint.push(k);
      }
      act.jointHitTargetIds = joint;
      if (
        draft.jointActivation &&
        draft.jointActivation.unitIds.includes(fin.attackerId)
      ) {
        const prevHits =
          draft.jointActivation.hitsInflictedByUnitId[fin.attackerId] ?? [];
        const nextHits = [...prevHits];
        for (const tid of hitTargetIds) {
          if (!nextHits.includes(tid)) nextHits.push(tid);
        }
        draft.jointActivation.hitsInflictedByUnitId[fin.attackerId] = nextHits;
      }
    }

    if (
      !act.appliedTriggers.includes("first_action_charge") &&
      !act.appliedTriggers.includes("first_action_non_charge")
    ) {
      act.appliedTriggers.push("first_action_non_charge");
    }

    if (fin.actionMode === "shoot") {
      closeInProgressMovementActions(act, "shoot");
      if (!act.shootUsed && fin.isSubmachineGun) {
        if (!act.appliedTriggers.includes("smg_first_burst_used")) {
          act.appliedTriggers.push("smg_first_burst_used");
        }
      } else if (fin.isSubmachineGunSecondBurst) {
        if (!act.appliedTriggers.includes("smg_second_burst_used")) {
          act.appliedTriggers.push("smg_second_burst_used");
        }
      }
      act.shootWasAssault = act.shootUsed
        ? act.shootWasAssault && fin.isAssaultWeapon
        : fin.isAssaultWeapon;
      act.shootUsed = true;
      act.shootWasHeavy = act.shootWasHeavy || fin.isHeavyWeapon;
    } else if (fin.isTrampleAction) {
      closeInProgressMovementActions(act, "fight");
      act.fightUsed = fin.prevFightUsedBeforeTrample;
      if (!act.appliedTriggers.includes("special_action:trample")) {
        act.appliedTriggers.push("special_action:trample");
      }
    } else if (fin.actionMode === "fight") {
      closeInProgressMovementActions(act, "fight");
      act.fightUsed = true;
      const used = act.fightWeaponsUsed ?? [];
      if (!used.includes(fin.weaponSlotKey)) {
        act.fightWeaponsUsed = [...used, fin.weaponSlotKey];
      }
      if (fin.isTenderiserMaul && fin.tenderiserMaulMode) {
        const modeKey = `mulch_mode:${fin.tenderiserMaulMode}`;
        if (!act.appliedTriggers.includes(modeKey)) {
          act.appliedTriggers.push(modeKey);
        }
        if (fin.tenderiserMaulMode === "swinging" && fin.targetUnitId) {
          const hitKey = `mulch_hit:${fin.targetUnitId}`;
          if (!act.appliedTriggers.includes(hitKey)) {
            act.appliedTriggers.push(hitKey);
          }
        }
      }
    } else if (fin.actionMode === "torture") {
      closeInProgressMovementActions(act, "fight");
      act.fightUsed = true;
      const used = act.fightWeaponsUsed ?? [];
      if (!used.includes("torture")) {
        act.fightWeaponsUsed = [...used, "torture"];
      }
      if (!act.appliedTriggers.includes("special_action:torture")) {
        act.appliedTriggers.push("special_action:torture");
      }
    } else if (fin.actionMode === "spell") {
      if (spellUsesCastSpellAction(fin.sourceId, ruleset.catalog)) {
        closeInProgressMovementActions(act, "cast_spell");
      }
      if (fin.subAttackIndex <= 1) {
        act.spellsCastIds.push(fin.sourceId);
      }
    }

    if (bloodMagicCastSpent && !act.spellsCastIds.includes("up_bloodmagic")) {
      act.spellsCastIds.push("up_bloodmagic");
    }
    if (fin.consumesCharmOfAcedia) act.charmOfAcediaPending = false;
    if (fin.consumesTaediumRisky) {
      act.taediumRiskyPending = false;
      if (!act.appliedTriggers.includes("taedium_operandi")) {
        act.appliedTriggers.push("taedium_operandi");
      }
    }
    if (
      fin.consumesDivingChargeBonus ||
      (fin.actionMode === "fight" && fin.isMeleeAttack)
    ) {
      act.divingChargeBonusPending = false;
    }
    if (fin.hasReload && fin.subAttackIndex >= fin.subAttackTotal) {
      act.reloadEndPending = true;
    }
    if (
      fin.marksOmniaDevorandaMeleeDown &&
      !act.appliedTriggers.includes("omnia_devoranda_melee_down")
    ) {
      act.appliedTriggers.push("omnia_devoranda_melee_down");
    }
    for (const k of [
      ...fin.appliedActivationTriggerKeys,
      ...(extraAppliedTriggerKeys ?? []),
    ]) {
      if (k && !act.appliedTriggers.includes(k)) {
        act.appliedTriggers.push(k);
      }
    }

    if (fin.actionMode === "fight") {
      act.appliedTriggers = act.appliedTriggers.filter(
        (t) => !t.startsWith("harrowing_assault_bonus_fight:")
      );
    }

    const selfU = draft.units[fin.attackerId];
    const selfIncapNow = Boolean(
      selfU &&
        (selfU.flags.includes("ooa") ||
          (selfU.flags.includes("down") && !act.beganActivationDown))
    );
    if (endsReason || selfIncapNow) {
      endedAttackerActivation = true;
      const jointNow = draft.jointActivation;
      const isIndependentCarryOn = Boolean(
        jointNow && jointNow.endPolicy === "independent_carry_on"
      );

      if (isIndependentCarryOn && jointNow) {
        const curU = draft.units[act.unitId];
        if (curU) {
          curU.flags = curU.flags.filter(
            (f) =>
              f !== "deferred" &&
              f !== "ammo_sacrament_guided" &&
              f !== "ammo_sacrament_wrath" &&
              f !== "ammo_sacrament_echo"
          );
          if (!curU.flags.includes("activated")) curU.flags.push("activated");
        }
        if (!jointNow.endedUnitIds.includes(act.unitId)) {
          jointNow.endedUnitIds = [...jointNow.endedUnitIds, act.unitId];
        }
        const partnerId = act.fireteamPartnerId ?? null;
        const partnerU = partnerId ? draft.units[partnerId] : undefined;
        const partnerCanCarryOn = Boolean(
          partnerId &&
            partnerU &&
            !isUnitNonBlocking(partnerU, ruleset.statusFlags) &&
            !partnerU.flags.includes("activated") &&
            !jointNow.endedUnitIds.includes(partnerId) &&
            act.fireteamPartnerSnapshot
        );
        if (partnerCanCarryOn && act.fireteamPartnerSnapshot) {
          draft.activeActivation = {
            ...structuredClone(act.fireteamPartnerSnapshot),
            fireteamPartnerId: null,
            fireteamPartnerSnapshot: null,
            jointHitTargetIds: [...(act.jointHitTargetIds ?? [])],
            refereeOverride: act.refereeOverride,
            activeDragMode: "idle",
          };
        } else {
          draft.activeActivation = null;
          draft.jointActivation = null;
        }
      } else {
        for (const id of [
          act.unitId,
          ...(act.fireteamPartnerId ? [act.fireteamPartnerId] : []),
        ]) {
          const u = draft.units[id];
          if (!u) continue;
          u.flags = u.flags.filter(
            (f) =>
              f !== "deferred" &&
              f !== "ammo_sacrament_guided" &&
              f !== "ammo_sacrament_wrath" &&
              f !== "ammo_sacrament_echo"
          );
          if (!u.flags.includes("activated")) u.flags.push("activated");
        }
        draft.activeActivation = null;
        draft.jointActivation = null;
      }

      if (!draft.activeActivation) {
        if (draft.scenarioState?.sideFirstActivationTaken) {
          draft.scenarioState.sideFirstActivationTaken[fin.attackerSide] = true;
        }
        if (!draft.matchConfig?.provingGround && draft.scenarioState) {
          const opp = oppositeSide(fin.attackerSide);
          const oppHasReady = draft.rosters[opp].profiles.some((p) => {
            const u = draft.units[p.id];
            return u && !isUnitNonBlocking(u, ruleset.statusFlags) && !u.flags.includes("activated");
          });
          const ownHasReady = draft.rosters[fin.attackerSide].profiles.some((p) => {
            const u = draft.units[p.id];
            return u && !isUnitNonBlocking(u, ruleset.statusFlags) && !u.flags.includes("activated");
          });
          draft.activeSide = oppHasReady
            ? opp
            : ownHasReady
            ? fin.attackerSide
            : draft.activeSide;
        }
      }
    }
  }

  // M8B.2 Post-Hit / Post-Damage Hooks:
  // 1. `Whip of God`: friendly Melee OoA banks +1D for Warband's next Morale Check
  // 2. `Atonement Bell` (`Channelled Sorrow`): hit pushes D3" directional forced move
  // 3. `Parasite Grenades` (`Terrifying Hallucinations`): hit pushes 3" directional forced move
  // 4. `Tartarus Claws` (`Harrowing Assault`): once/Turn 3" reposition + bonus Fight on Down/OoA
  const attackLanded =
    fin.actionOutcome === "SUCCESS" ||
    fin.actionOutcome === "CRITICAL" ||
    fin.actionOutcome === "AUTO_SUCCESS";
  const resolvedHitIds =
    hitTargetIds && hitTargetIds.length > 0
      ? hitTargetIds
      : attackLanded && (fin.effectiveTargetUnitId ?? fin.targetUnitId)
      ? [(fin.effectiveTargetUnitId ?? fin.targetUnitId)!]
      : [];

  if (attackerProf && resolvedHitIds.length > 0) {
    // 1. Whip of God Morale D6 bank
    if (
      fin.isMeleeAttack &&
      fin.actionMode === "fight" &&
      unitHasWhipOfGod(attackerProf, ruleset.catalog)
    ) {
      for (const tid of resolvedHitIds) {
        if (tid === attackerProf.id) continue;
        const tp = findUnitProfile(draft, tid);
        const tu = draft.units[tid];
        if (
          tp &&
          tu &&
          tp.side === attackerProf.side &&
          tu.flags.includes("ooa") &&
          !tu.flags.includes("whip_of_god_counted")
        ) {
          tu.flags.push("whip_of_god_counted");
          draft.sidePools[attackerProf.side].whipOfGodMoraleDice =
            Math.max(
              0,
              Math.round(draft.sidePools[attackerProf.side].whipOfGodMoraleDice ?? 0)
            ) + 1;
        }
      }
    }

    // 2. Atonement Bell (`Channelled Sorrow`) D3" directional forced move
    if (
      attackLanded &&
      isAtonementBellWeapon(fin.sourceId, fin.shortLabel)
    ) {
      const rngBell = nextDeterministicMatchRng(
        draft,
        `atonement_bell_${fin.attackerId}_s${fin.subAttackIndex}`
      );
      for (const tid of resolvedHitIds) {
        const tp = findUnitProfile(draft, tid);
        const tu = draft.units[tid];
        if (
          !tp ||
          !tu ||
          isUnitNonBlocking(tu, ruleset.statusFlags) ||
          tu.flags.includes("down") ||
          !canUnitBeForcedMoved(tp, ruleset.catalog)
        ) {
          continue;
        }
        const d3 = Math.floor(rngBell() * 3) + 1;
        pushInterruptFrame(
          draft,
          buildDirectionalForcedMoveFrame({
            frameId: makeId("int_bell", draft),
            dedupKey: `bell_move:${draft.turn}:${fin.attackerId}:${tid}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
            controllerSide: attackerProf.side,
            actorProfile: attackerProf,
            movedProfile: tp,
            maxInches: d3,
            sourceLabel: "Atonement Bell (Channelled Sorrow)",
          })
        );
      }
    }

    // 3. Parasite Grenades (`Terrifying Hallucinations`) 3" directional forced move after Injury Roll
    if (
      attackLanded &&
      isParasiteGrenadesWeapon(fin.sourceId, fin.shortLabel)
    ) {
      for (const tid of resolvedHitIds) {
        const tp = findUnitProfile(draft, tid);
        const tu = draft.units[tid];
        if (
          !tp ||
          !tu ||
          isUnitNonBlocking(tu, ruleset.statusFlags) ||
          tu.flags.includes("down") ||
          !canUnitBeForcedMoved(tp, ruleset.catalog)
        ) {
          continue;
        }
        pushInterruptFrame(
          draft,
          buildDirectionalForcedMoveFrame({
            frameId: makeId("int_para", draft),
            dedupKey: `parasite_move:${draft.turn}:${fin.attackerId}:${tid}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
            controllerSide: attackerProf.side,
            actorProfile: attackerProf,
            movedProfile: tp,
            maxInches: 3,
            sourceLabel: "Parasite Grenades (Terrifying Hallucinations)",
          })
        );
      }
    }

    // 4. Tartarus Claws (`Harrowing Assault`) once/Turn 3" follow-up + bonus Fight on Down/OoA
    if (
      attackLanded &&
      !isOutOfActivationCmd &&
      fin.isMeleeAttack &&
      isTartarusClawsWeapon(fin.sourceId, fin.shortLabel)
    ) {
      const atkU = draft.units[attackerProf.id];
      const turnFlag = `harrowing_assault_turn_${draft.turn}`;
      if (
        atkU &&
        !isUnitNonBlocking(atkU, ruleset.statusFlags) &&
        !atkU.flags.includes("down") &&
        !atkU.flags.includes(turnFlag) &&
        draft.activeActivation?.unitId === attackerProf.id &&
        !endedAttackerActivation
      ) {
        const downedOrKilledEnemyId = resolvedHitIds.find((tid) => {
          const tp = findUnitProfile(draft, tid);
          const tu = draft.units[tid];
          return Boolean(
            tp &&
              tu &&
              tp.side !== attackerProf.side &&
              (tu.flags.includes("down") || tu.flags.includes("ooa"))
          );
        });
        if (downedOrKilledEnemyId) {
          const victimProf = findUnitProfile(draft, downedOrKilledEnemyId)!;
          pushInterruptFrame(
            draft,
            buildHarrowingAssaultFrame({
              frameId: makeId("int_ha", draft),
              dedupKey: `harrowing_assault:${draft.turn}:${attackerProf.id}:${downedOrKilledEnemyId}`,
              attackerProfile: attackerProf,
              victimProfile: victimProf,
            })
          );
        }
      }
    }

    // 5. M8B.4: `Assassin's Dagger` (`Slashing Attack`, Sultanate p. 8)
    const bloodTargets = bloodPlacedTargetIds ?? [];
    if (
      !isOutOfActivationCmd &&
      fin.sourceId.toLowerCase() === "eq_assassinsdagger" &&
      bloodTargets.length > 0 &&
      draft.activeActivation?.unitId === attackerProf.id &&
      !draft.activeActivation.appliedTriggers.includes("slashing_attack_active")
    ) {
      draft.activeActivation.appliedTriggers.push("slashing_attack_active");
    }

    // 6. M8B.4: `Bow of Alamut` (`Temporal Slipstream`, Sultanate p. 18)
    if (
      fin.sourceId.toLowerCase() === "eq_bowofalamut" &&
      bloodTargets.length > 0 &&
      !endedAttackerActivation
    ) {
      const atkU = draft.units[attackerProf.id];
      const survivingBloodTargetId = bloodTargets.find((tid) => {
        const tp = findUnitProfile(draft, tid);
        const tu = draft.units[tid];
        return Boolean(
          tp &&
            tu &&
            tp.side !== attackerProf.side &&
            !isUnitNonBlocking(tu, ruleset.statusFlags)
        );
      });
      if (
        atkU &&
        !isUnitNonBlocking(atkU, ruleset.statusFlags) &&
        survivingBloodTargetId &&
        findBestLegalTargetRingSpot(
          draft,
          ruleset,
          attackerProf.id,
          survivingBloodTargetId,
          1.0
        )
      ) {
        const targetProf = findUnitProfile(draft, survivingBloodTargetId)!;
        pushInterruptFrame(
          draft,
          buildTemporalSlipstreamFrame({
            frameId: makeId("int_slipstream", draft),
            dedupKey: `temporal_slipstream:${draft.turn}:${attackerProf.id}:${survivingBloodTargetId}:${draft.rngCursor ?? 0}`,
            attackerProfile: attackerProf,
            targetProfile: targetProf,
          })
        );
      }
    }
  }

  checkImmediateTableWipe(draft, ruleset);

  const nextSubAttackRecommended =
    !endedAttackerActivation &&
    !endsReason &&
    fin.subAttackIndex < fin.subAttackTotal;

  // M8B.4: `Temporal Assassin` (Sultanate p. 13) Fight 1 -> Target-2 <= 1.0" Redeploy -> Fight 2 -> Lockout
  if (
    attackerProf &&
    fin.isMeleeAttack &&
    !isOutOfActivationCmd &&
    draft.activeActivation?.unitId === fin.attackerId
  ) {
    const actRef = draft.activeActivation;
    const temporalSt = getTemporalAssassinActivationState(actRef);
    if (temporalSt.active && !temporalSt.phase2Active) {
      if (!temporalSt.weaponId) {
        actRef.appliedTriggers.push(`temporal_assassin_weapon:${fin.sourceId}`);
      }
      if (!temporalSt.weaponSlotKey && fin.weaponSlotKey) {
        actRef.appliedTriggers.push(
          `temporal_assassin_weapon_slot:${fin.weaponSlotKey}`
        );
      }
      if (!nextSubAttackRecommended) {
        const atkU = draft.units[attackerProf.id];
        const target2Id = temporalSt.target2Id;
        const target2Prof = target2Id ? findUnitProfile(draft, target2Id) : undefined;
        const target2U = target2Id ? draft.units[target2Id] : undefined;
        const canRedeployToTarget2 = Boolean(
          !endedAttackerActivation &&
            !endsReason &&
            atkU &&
            !isUnitNonBlocking(atkU, ruleset.statusFlags) &&
            !atkU.flags.includes("down") &&
            target2Prof &&
            target2U &&
            !isUnitNonBlocking(target2U, ruleset.statusFlags) &&
            findBestLegalTargetRingSpot(
              draft,
              ruleset,
              attackerProf.id,
              target2Prof.id,
              1.0
            )
        );
        if (canRedeployToTarget2 && target2Prof) {
          pushInterruptFrame(
            draft,
            buildTemporalAssassinRedeployFrame({
              frameId: makeId("int_ta_redep", draft),
              dedupKey: `temporal_assassin_redeploy:${draft.turn}:${attackerProf.id}:${target2Prof.id}:${draft.rngCursor ?? 0}`,
              assassinProfile: attackerProf,
              target2Profile: target2Prof,
              weaponId: temporalSt.weaponId ?? fin.sourceId,
              weaponSlotKey: temporalSt.weaponSlotKey ?? fin.weaponSlotKey,
            })
          );
        } else {
          if (!actRef.appliedTriggers.includes("temporal_assassin_completed")) {
            actRef.appliedTriggers.push("temporal_assassin_completed");
          }
          actRef.fightUsed = true;
        }
      }
    } else if (temporalSt.phase2Active && !nextSubAttackRecommended) {
      actRef.appliedTriggers = actRef.appliedTriggers.filter(
        (t) => !t.startsWith("temporal_assassin_phase2:")
      );
      if (!actRef.appliedTriggers.includes("temporal_assassin_completed")) {
        actRef.appliedTriggers.push("temporal_assassin_completed");
      }
      actRef.fightUsed = true;
    }
  }

  if (draft.activeActivation?.unitId === fin.attackerId) {
    clearAutomaticSequenceTriggers(draft.activeActivation.appliedTriggers);
    if (
      nextSubAttackRecommended &&
      fin.actionMode === "shoot" &&
      fin.subAttackIndex < fin.subAttackTotal
    ) {
      const prevTgtId = fin.effectiveTargetUnitId ?? fin.targetUnitId ?? null;
      const prevTgtU = prevTgtId ? draft.units[prevTgtId] : undefined;
      draft.activeActivation.appliedTriggers.push(
        formatActiveAutomaticSequenceTrigger({
          actionKey: fin.actionKey,
          nextSubAttackIndex: fin.subAttackIndex + 1,
          subAttackTotal: fin.subAttackTotal,
          previousTargetUnitId: prevTgtId,
          previousTargetPos: prevTgtU
            ? { x: prevTgtU.x, y: prevTgtU.y, z: prevTgtU.z }
            : fin.targetPoint
            ? { x: fin.targetPoint.x, y: fin.targetPoint.y, z: fin.targetPoint.z }
            : null,
        })
      );
    }
  }

  return {
    endedAttackerActivation,
    endsReason,
    nextSubAttackRecommended,
    talismanPrompted,
  };
}

/* ============================================================================
 * Shared Step 2 -> Injury -> Step 3 Transition Helper
 * ========================================================================== */

function proceedFromPreInjuryToInjuryAndPostDamage(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  prePayload: PendingCombatPreInjuryPayload;
  action: UnitCombatActionOption;
  step2Selection: {
    useBloodMagic?: boolean;
    bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
    useBestialSkinCloakInjury?: boolean;
    bowOfLetheMode?: "injury_dice" | "ignore_armour";
    useSurgicalStrike?: boolean;
    useVileFerment?: boolean;
    perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
    perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
    manualInjuryDice?: readonly number[] | null;
  };
  autoDrainSteps?: boolean;
  botScatterVisual?: TransientBotScatterVisual | null;
  rng?: () => number;
}): MultiStepCombatResult {
  const { draft, ruleset, prePayload, action, step2Selection } = input;
  const fin = prePayload.finalization;
  const rng =
    input.rng ??
    nextDeterministicMatchRng(draft, `ms_inj_${fin.attackerId}_s${fin.subAttackIndex}`);
  const attackerProf = findUnitProfile(draft, fin.attackerId)!;
  const attackerController = prePayload.attackerController;

  // Merge controller-scoped Step 2 decisions:
  // - Bot attacker's auto-plan is authoritative (read-only to human defender).
  // - Human defender's Blessing spends override any defaults on human-controlled targets.
  const effectiveUseBloodMagic =
    attackerController === "bot"
      ? prePayload.botAutoPlan.useBloodMagic
      : Boolean(step2Selection.useBloodMagic && prePayload.bloodMagicAvailable);
  const effectiveBowMode =
    attackerController === "bot"
      ? prePayload.botAutoPlan.bowOfLetheMode
      : action.isBowOfLethe
      ? step2Selection.bowOfLetheMode ?? "injury_dice"
      : undefined;
  const effectiveSurgicalStrike =
    attackerController === "bot"
      ? prePayload.botAutoPlan.useSurgicalStrike
      : Boolean(
          step2Selection.useSurgicalStrike && prePayload.surgicalStrikeAvailable
        );
  const effectiveVileFerment =
    attackerController === "bot"
      ? prePayload.botAutoPlan.useVileFerment
      : Boolean(step2Selection.useVileFerment && prePayload.vileFermentAvailable);

  const mergedPerTargetMods: Record<string, PerTargetInjuryModifiers> = {};
  const mergedPerTargetDecs: Record<string, PerTargetInjuryDecision> = {};

  for (const hs of prePayload.hitSlots) {
    const tp = findUnitProfile(draft, hs.unitId);
    if (!tp) continue;
    const isEnemy = tp.side !== fin.attackerSide;
    const tgtController = resolveSideController(draft, tp.side);

    const atkMod =
      attackerController === "bot"
        ? prePayload.botAutoPlan.perTargetModifiers[hs.unitId]
        : step2Selection.perTargetModifiers?.[hs.unitId];
    const defBless =
      tgtController === "bot"
        ? prePayload.botDefenderBlessingsByUnit[hs.unitId] ?? 0
        : step2Selection.perTargetModifiers?.[hs.unitId]?.spendTargetBlessings ??
          step2Selection.perTargetDecisions?.[hs.unitId]?.targetBlessingSpent ??
          0;

    mergedPerTargetMods[hs.unitId] = {
      ...(isEnemy && atkMod?.useBloodbath ? { useBloodbath: true } : {}),
      ...(isEnemy && (atkMod?.spendTargetBlood ?? 0) > 0
        ? { spendTargetBlood: atkMod!.spendTargetBlood }
        : {}),
      spendTargetInfection:
        isEnemy ? atkMod?.spendTargetInfection ?? 0 : 0,
      ...(defBless > 0 ? { spendTargetBlessings: defBless } : {}),
      ...(atkMod?.manualInjuryDiceMod
        ? { manualInjuryDiceMod: atkMod.manualInjuryDiceMod }
        : {}),
      ...(atkMod?.manualFlatInjuryMod
        ? { manualFlatInjuryMod: atkMod.manualFlatInjuryMod }
        : {}),
    };

    const rawDec = step2Selection.perTargetDecisions?.[hs.unitId];
    const injDice =
      rawDec?.manualInjuryDice ??
      step2Selection.manualInjuryDice ??
      prePayload.manualInjuryDiceDefault ??
      null;
    const naamahriteDec = fin.naamahriteDecisions?.[hs.unitId];
    if (rawDec || injDice || naamahriteDec !== undefined) {
      mergedPerTargetDecs[hs.unitId] = {
        ...(rawDec ?? {}),
        ...(injDice ? { manualInjuryDice: injDice } : {}),
        ...(naamahriteDec !== undefined
          ? { naamahriteOpponentIgnoreArmour: naamahriteDec }
          : {}),
      };
    }
  }

  const deferParasiteHost =
    attackerController === "human" &&
    !input.autoDrainSteps &&
    action.isMeleeAttack &&
    action.actionMode !== "torture" &&
    unitHasParasiteHost(attackerProf, ruleset.catalog);
  const deferPilgrimKillChoices =
    attackerController === "human" &&
    !input.autoDrainSteps &&
    action.isMeleeAttack &&
    action.actionMode !== "torture";

  const preStep1: PreComputedCombatStep1 = {
    actionRoll: {
      outcome: fin.actionOutcome,
      isHit:
        fin.actionOutcome === "SUCCESS" ||
        fin.actionOutcome === "CRITICAL" ||
        fin.actionOutcome === "AUTO_SUCCESS" ||
        fin.actionOutcome === "NO_ROLL",
      isCrit: fin.actionOutcome === "CRITICAL",
      isFumbleSelfHit: fin.actionOutcome === "FUMBLE",
      endsActivationOnRiskyFail: fin.endsAttackerActivationOnRiskyFail,
      poolSummary: fin.actionPoolSummary,
      allDice: fin.actionAllDice,
      keptSum: fin.actionKeptSum,
    },
    meleeRedirect: fin.meleeRedirect,
    effectiveTargetUnitId: fin.effectiveTargetUnitId,
    blastOutcome: prePayload.blastOutcome,
    hitSlots: prePayload.hitSlots,
    consumesCharmOfAcedia: fin.consumesCharmOfAcedia,
    consumesTaediumRisky: fin.consumesTaediumRisky,
    usedDivingCharge: fin.usedDivingCharge || fin.consumesDivingChargeBonus,
    usedLongRangeModifier: fin.usedLongRangeModifier,
    usedDefendedObstacle: fin.usedDefendedObstacle,
    wasRiskyRoll: fin.wasRiskyRoll,
    appliedActivationTriggerKeys: [],
    marksOmniaDevorandaMeleeDown: fin.marksOmniaDevorandaMeleeDown,
    skipTrenchantGaleroPreBlessingIds:
      prePayload.skipTrenchantGaleroPreBlessingIds,
  };

  const hasHumanParticipantForLedge =
    resolveSideController(draft, fin.attackerSide) === "human" ||
    resolveSideController(draft, oppositeSide(fin.attackerSide)) === "human";

  const plan = executeCombatSubAttack({
    state: draft,
    ruleset,
    attackerId: fin.attackerId,
    action,
    targetUnitId: fin.targetUnitId,
    extraTargetUnitIds: fin.extraTargetUnitIds,
    targetPoint: fin.targetPoint,
    toggles: {
      ...fin.toggles,
      useBloodMagic: effectiveUseBloodMagic,
      ...(step2Selection.useBestialSkinCloakInjury
        ? { useBestialSkinCloakInjury: true }
        : {}),
      ...(effectiveBowMode ? { bowOfLetheMode: effectiveBowMode } : {}),
      useSurgicalStrike: effectiveSurgicalStrike,
      useVileFerment: effectiveVileFerment,
      useBloodbath: false,
      extraBloodDiceSpent: 0,
      extraInfectionDiceSpent: 0,
      targetBlessingSpent: 0,
    },
    perTargetModifiers: mergedPerTargetMods,
    perTargetDecisions: mergedPerTargetDecs,
    bloodMagicSinDeductions: step2Selection.bloodMagicSinDeductions,
    subAttackIndex: fin.subAttackIndex,
    subAttackTotal: fin.subAttackTotal,
    deferInteractiveLedgeChecks: hasHumanParticipantForLedge && !input.autoDrainSteps,
    deferParasiteHostToPostDamage: deferParasiteHost,
    deferPilgrimKillChoicesToPostDamage: deferPilgrimKillChoices,
    preComputedStep1: preStep1,
    rng,
  });

  if (!plan.legal) {
    return {
      ok: false,
      reason: plan.illegalReason ?? "Illegal Step 2 Injury resolution.",
      state: draft,
      stage: "combat_pre_injury",
      toastMessage: plan.illegalReason ?? "Illegal Step 2 Injury resolution.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  // Apply Injury deltas, removed terrain, and logs
  if (plan.removedTerrainIds?.length) {
    const rem = new Set(plan.removedTerrainIds);
    draft.terrain = draft.terrain.filter((t) => !rem.has(t.id));
  }
  for (const delta of plan.unitDeltas) {
    applyDraftUnitDelta(draft, ruleset, delta, fin.attackerId);
  }
  // M8B.3b: Also eject stowed model if a carrier rolled raw OUT_OF_ACTION reduced by GOLEM/non-TOUGH rule
  for (const ti of plan.targetInjuries) {
    const negatedByCloakOrMemento = ti.injury.notes.some((n) =>
      /Oracle Beast Cloak|Memento Mori/i.test(n)
    );
    if (
      ti.injury.rawOutcome === "OUT_OF_ACTION" &&
      !negatedByCloakOrMemento &&
      findStowedUnitInCarrier(draft, ti.targetProfile.id)
    ) {
      const ej = ejectStowedUnitFromCarrier({
        draft,
        ruleset,
        carrierId: ti.targetProfile.id,
        mode: "forced_ooa",
        rng: nextDeterministicMatchRng(draft, `sin_eater_raw_eject_${ti.targetProfile.id}`),
      });
      if (ej.fallRollLogEntries.length > 0) {
        draft.rollLog = [...ej.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
      }
    }
  }
  clearBrokenStealthFlagsOnDraft(draft, ruleset);

  if (plan.rollLogEntries.length > 0) {
    draft.rollLog = [...plan.rollLogEntries, ...draft.rollLog].slice(0, 30);
  }
  draft.combatLog = [plan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);

  // Measure markers placed on targets for Step 3 Parasite Host check
  const totalMarkersPlacedOnTargets = plan.unitDeltas.reduce((sum, d) => {
    if (d.unitId === fin.attackerId) return sum;
    const b = Math.max(0, d.markerDeltas.blood ?? 0);
    const inf = Math.max(0, d.markerDeltas.infection ?? 0);
    return sum + b + inf;
  }, 0);

  const atkUnitAfter = draft.units[fin.attackerId];
  const atkAlive = Boolean(
    atkUnitAfter && !isUnitNonBlocking(atkUnitAfter, ruleset.statusFlags)
  );
  const atkBlockedBloodRemoval = Boolean(
    findOpposingDisturbingPresenceWarlock(draft, ruleset, fin.attackerId)
  );
  const atkBloodAfter = atkUnitAfter?.markers.blood ?? 0;
  const atkInfAfter = atkUnitAfter?.markers.infection ?? 0;

  const parasiteHostEligible = Boolean(
    action.isMeleeAttack &&
      action.actionMode !== "torture" &&
      unitHasParasiteHost(attackerProf, ruleset.catalog) &&
      totalMarkersPlacedOnTargets >= 1 &&
      atkAlive &&
      ((atkBloodAfter > 0 && !atkBlockedBloodRemoval) || atkInfAfter > 0)
  );

  // Viscera Cannon Self Sacrifice check
  const primaryHitTargetId =
    fin.effectiveTargetUnitId ?? prePayload.hitSlots[0]?.unitId ?? null;
  const primaryHitUnitAfter = primaryHitTargetId
    ? draft.units[primaryHitTargetId]
    : undefined;
  const atkBloodImmune =
    unitHasEireBerserker(attackerProf, ruleset.catalog) ||
    unitHasPilgrimBloodMarkerImmunity(attackerProf, ruleset.catalog);
  const visceraMaxPump =
    action.isVisceraCannon &&
    atkAlive &&
    !atkBloodImmune &&
    primaryHitUnitAfter &&
    !isUnitNonBlocking(primaryHitUnitAfter, ruleset.statusFlags)
      ? Math.min(3, Math.max(0, 6 - atkBloodAfter))
      : 0;
  const visceraSelfSacrificeEligible = visceraMaxPump >= 1;

  // Pilgrims Step 3 Melee OoA Kill Hooks: `Blessed Millstone` & `Knightly Code`
  const slainEnemies = plan.targetInjuries.filter(
    (ti) =>
      ti.injury.appliesOoaFlag && ti.targetProfile.side !== attackerProf.side
  );
  let blessedMillstoneEligible = false;
  let knightlyCodeEligible = false;
  let knightlyCodeCanGainSelfBlessing = false;
  let knightlyCodeWoundedAllies: KnightlyCodeWoundedAllyOption[] = [];
  const postAutoKillNotes: string[] = [];

  if (
    deferPilgrimKillChoices &&
    atkAlive &&
    atkUnitAfter &&
    slainEnemies.length > 0
  ) {
    // 1. Blessed Millstone (PSA p. 16): optional Drop vs Keep on Melee OoA kill
    if (
      slainEnemies.some((se) =>
        shouldTriggerBlessedMillstoneUnburden(
          attackerProf,
          atkUnitAfter,
          se.targetProfile,
          action.isMeleeAttack,
          ruleset.catalog
        )
      )
    ) {
      blessedMillstoneEligible = true;
    }

    // 2. Knightly Code (PSA p. 41): pause ONLY if 2+ distinct choices exist; auto-apply in 1 click if 1 unambiguous option
    let anyEliteSlain = false;
    let firstSlain = slainEnemies[0]!;
    let firstSlainKws = new Set<string>();
    for (const se of slainEnemies) {
      const seFid = resolveUnitEffectiveFactionId(
        draft,
        ruleset.catalog,
        se.targetProfile
      );
      const seKws = resolveEffectiveUnitKeywords(
        draft,
        ruleset.catalog,
        seFid,
        se.targetProfile
      );
      if (se === firstSlain) firstSlainKws = seKws;
      if (seKws.has("ELITE")) {
        anyEliteSlain = true;
        firstSlain = se;
        firstSlainKws = seKws;
      }
    }
    const kcOpts = collectKnightlyCodeKillOptions(
      draft,
      ruleset,
      attackerProf,
      atkUnitAfter,
      firstSlain.targetProfile,
      anyEliteSlain ? new Set([...firstSlainKws, "ELITE"]) : firstSlainKws,
      action.isMeleeAttack,
      {
        isBloodRemovalBlocked: (uid) =>
          Boolean(findOpposingDisturbingPresenceWarlock(draft, ruleset, uid)),
      }
    );
    if (kcOpts.eligible) {
      const totalDistinct =
        (kcOpts.canGainSelfBlessing ? 1 : 0) + kcOpts.woundedAllies.length;
      if (totalDistinct >= 2) {
        knightlyCodeEligible = true;
        knightlyCodeCanGainSelfBlessing = kcOpts.canGainSelfBlessing;
        knightlyCodeWoundedAllies = kcOpts.woundedAllies;
      } else if (totalDistinct === 1) {
        if (kcOpts.canGainSelfBlessing) {
          adjustDraftMarker(draft, ruleset, attackerProf.id, "blessing", 1);
          postAutoKillNotes.push(
            `Knightly Code: slain ELITE → +1 Blessing on [${attackerProf.code}]`
          );
        } else if (kcOpts.woundedAllies[0]) {
          const ally = kcOpts.woundedAllies[0];
          adjustDraftMarker(draft, ruleset, ally.unitId, "blood", -1);
          postAutoKillNotes.push(
            `Knightly Code: −1 Blood from [${ally.code}]`
          );
        }
      }
    }
    if (postAutoKillNotes.length > 0) {
      const logEntryRef = draft.combatLog?.find(
        (e) => e.id === plan.combatLogEntry.id
      );
      if (logEntryRef?.targets[0]) {
        logEntryRef.targets[0].notes.push(...postAutoKillNotes);
      }
    }
  }

  const injurySummaryText =
    plan.targetInjuries.length > 0
      ? plan.targetInjuries
          .map((ti) => {
            const injFace = ti.injury.allDice.length > 0
              ? formatDiceRollBreakdown({
                  allDice: ti.injury.allDice,
                  netDiceDiff: ti.injury.totalInjuryDiceMod,
                  poolDesc: ti.injury.poolSummary,
                  total: ti.injury.total,
                  mode:
                    action.parsed.hasDeadly
                      ? "deadly"
                      : ti.injury.poolSummary.toLowerCase().includes("bloodbath")
                      ? "bloodbath"
                      : "injury",
                })
              : "";
            return `[${ti.targetProfile.code}] ${ti.injury.outcomeLabel}${
              injFace ? ` (${injFace})` : ""
            }${
              ti.injury.finalBloodPlacedOnTarget > 0
                ? ` (+${ti.injury.finalBloodPlacedOnTarget})`
                : ""
            }${
              ti.forcedMoveTelemetry ? ` • ${ti.forcedMoveTelemetry}` : ""
            }`;
          })
          .join(", ")
      : "Resolved";

  const attackerSelfIncapacitated = plan.targetInjuries.some(
    (ti) =>
      ti.targetProfile.id === fin.attackerId &&
      (ti.injury.appliesDownFlag || ti.injury.appliesOoaFlag)
  );

  // Interactive RAW v1.1 Ledge-Fall Check (Rulebook p. 23):
  // Pause BEFORE placing standing victim(s) Down when within 1.0" of a >= 1.0" ledge drop!
  const deferredLedgeChecks: DeferredLedgeFallCheckPlan[] =
    plan.deferredLedgeChecks ?? [];
  if (deferredLedgeChecks.length > 0 && !input.autoDrainSteps) {
    const firstCheck = deferredLedgeChecks[0];
    const hasDeferredPostDamage =
      attackerController === "human" &&
      (parasiteHostEligible ||
        visceraSelfSacrificeEligible ||
        knightlyCodeEligible ||
        blessedMillstoneEligible);
    const ledgePayload: PendingCombatLedgeFallPayload = {
      finalization: fin,
      combatLogEntryId: plan.combatLogEntry.id,
      checks: deferredLedgeChecks.map((c) => ({ ...c })),
      injurySummaryText,
      attackerSelfIncapacitated,
      bloodMagicCastSpent: Boolean(plan.bloodMagicCastSpent),
      extraAppliedTriggerKeys: plan.appliedActivationTriggerKeys ?? [],
      deferredPostDamage: hasDeferredPostDamage
        ? {
            parasiteHostEligible,
            parasiteCanRemoveBlood: atkBloodAfter > 0 && !atkBlockedBloodRemoval,
            parasiteCanRemoveInfection: atkInfAfter > 0,
            visceraSelfSacrificeEligible,
            visceraTargetUnitId: primaryHitTargetId,
            visceraMaxPump,
            ...(knightlyCodeEligible
              ? {
                  knightlyCodeEligible: true,
                  knightlyCodeCanGainSelfBlessing,
                  knightlyCodeWoundedAllies,
                }
              : {}),
            ...(blessedMillstoneEligible
              ? { blessedMillstoneEligible: true }
              : {}),
          }
        : null,
    };
    draft.pendingReaction = {
      id: makeId("rx_ledge", draft),
      kind: "combat_ledge_fall",
      awaitingSide: firstCheck.side,
      actorUnitId: fin.attackerId,
      targetUnitId: firstCheck.unitId,
      payload: ledgePayload as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_ledge_fall",
      toastMessage: `⚠ LEDGE CHECK: [${firstCheck.code}] within 1" of −${firstCheck.ledge.dropInches.toFixed(
        1
      )}" drop — Roll 7+ before Down`,
      toastTone: "warn",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      botScatterVisual: input.botScatterVisual ?? null,
      committedLogEntry: plan.combatLogEntry,
      committedPlan: plan,
    };
  }

  const bloodPlacedTargetIds = plan.unitDeltas
    .filter((d) => d.unitId !== fin.attackerId && (d.markerDeltas.blood ?? 0) > 0)
    .map((d) => d.unitId);

  // Step 3 check: pause ONLY for human attacker with an optional Post-Damage choice
  if (
    attackerController === "human" &&
    !input.autoDrainSteps &&
    (parasiteHostEligible ||
      visceraSelfSacrificeEligible ||
      knightlyCodeEligible ||
      blessedMillstoneEligible)
  ) {
    const postPayload: PendingCombatPostDamagePayload = {
      finalization: fin,
      combatLogEntryId: plan.combatLogEntry.id,
      parasiteHostEligible,
      parasiteCanRemoveBlood: atkBloodAfter > 0 && !atkBlockedBloodRemoval,
      parasiteCanRemoveInfection: atkInfAfter > 0,
      visceraSelfSacrificeEligible,
      visceraTargetUnitId: primaryHitTargetId,
      visceraMaxPump,
      ...(knightlyCodeEligible
        ? {
            knightlyCodeEligible: true,
            knightlyCodeCanGainSelfBlessing,
            knightlyCodeWoundedAllies,
          }
        : {}),
      ...(blessedMillstoneEligible ? { blessedMillstoneEligible: true } : {}),
      injurySummaryText,
      attackerSelfIncapacitated,
      bloodMagicCastSpent: Boolean(plan.bloodMagicCastSpent),
      extraAppliedTriggerKeys: plan.appliedActivationTriggerKeys ?? [],
      bloodPlacedTargetIds,
    };
    draft.pendingReaction = {
      id: makeId("rx_post", draft),
      kind: "combat_post_damage",
      awaitingSide: fin.attackerSide,
      actorUnitId: fin.attackerId,
      targetUnitId: primaryHitTargetId,
      payload: postPayload as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_post_damage",
      toastMessage: `${action.shortLabel}: ${injurySummaryText} — choose post-damage effect`,
      toastTone: "info",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      botScatterVisual: input.botScatterVisual ?? null,
      committedLogEntry: plan.combatLogEntry,
      committedPlan: plan,
    };
  }

  // Bot attacker or auto-drain Step 3 auto-resolution
  if (visceraSelfSacrificeEligible && primaryHitTargetId) {
    const autoPump = Math.min(
      visceraMaxPump,
      atkBloodAfter <= 1 ? 2 : atkBloodAfter <= 3 ? 1 : 0
    );
    if (autoPump > 0) {
      adjustDraftMarker(draft, ruleset, fin.attackerId, "blood", autoPump);
      adjustDraftMarker(draft, ruleset, primaryHitTargetId, "infection", autoPump);
      const entry = draft.combatLog?.find((e) => e.id === plan.combatLogEntry.id);
      if (entry?.targets[0]) {
        entry.targets[0].notes.push(
          `Self Sacrifice (Viscera Cannon): +${autoPump} Blood on shooter → +${autoPump} Infection on target`
        );
      }
    }
  }

  const finalRes = finalizeDeferredCombatSubAttack({
    draft,
    ruleset,
    fin,
    attackerSelfIncapacitated,
    bloodMagicCastSpent: Boolean(plan.bloodMagicCastSpent),
    extraAppliedTriggerKeys: plan.appliedActivationTriggerKeys,
    hitTargetIds: plan.targetInjuries.map((t) => t.targetProfile.id),
    bloodPlacedTargetIds,
  });

  if (finalRes.endsReason) {
    const topEntry = draft.combatLog?.find((e) => e.id === plan.combatLogEntry.id);
    if (topEntry) topEntry.activationEndedReason = finalRes.endsReason;
  }

  const subTag = fin.subAttackTotal > 1 ? ` [${fin.subAttackIndex}/${fin.subAttackTotal}]` : "";
  const isFumble = fin.actionOutcome === "FUMBLE";
  const isScatter = Boolean(prePayload.blastOutcome?.scatterApplied);
  const actFaceStr = fin.actionAllDice.length > 0
    ? formatDiceRollBreakdown({
        allDice: fin.actionAllDice,
        poolDesc: fin.actionPoolSummary,
        total: fin.actionKeptSum,
        mode: "action",
      })
    : "";
  const prefix = input.botScatterVisual
    ? `${input.botScatterVisual.summary} → `
    : isFumble
    ? `⚠ FUMBLE (${actFaceStr || fin.actionKeptSum}) → `
    : isScatter
    ? `💥 SCATTER (${actFaceStr || fin.actionKeptSum}) → `
    : `${action.shortLabel}${subTag}: ${formatToastActionOutcome(fin.actionOutcome)}${
        actFaceStr ? ` (${actFaceStr})` : ""
      } → `;

  // M8B.3b: Herodic Hammer (`Press Down`, Greed p. 23) — optional 2nd Melee Attack vs surviving non-ELITE <=32mm target
  if (
    action.isHerodicHammer &&
    !action.isPressDownFollowUp &&
    !input.autoDrainSteps &&
    !draft.pendingReaction &&
    draft.activeActivation?.unitId === fin.attackerId &&
    !draft.activeActivation.appliedTriggers.includes("herodic_press_down_used") &&
    !finalRes.endedAttackerActivation
  ) {
    const atkU = draft.units[fin.attackerId];
    const primaryTi = plan.targetInjuries.find(
      (ti) => ti.targetProfile.side !== attackerProf.side
    );
    if (
      atkU &&
      !isUnitNonBlocking(atkU, ruleset.statusFlags) &&
      primaryTi &&
      !primaryTi.injury.appliesOoaFlag &&
      !isUnitNonBlocking(draft.units[primaryTi.targetProfile.id], ruleset.statusFlags) &&
      isTargetEligibleForHerodicPressDown(draft, ruleset.catalog, primaryTi.targetProfile)
    ) {
      pushInterruptFrame(
        draft,
        buildHerodicPressDownInterruptFrame({
          frameId: makeId("int_press", draft),
          dedupKey: `herodic_press_down:${draft.turn}:${fin.attackerId}:${primaryTi.targetProfile.id}:${draft.rngCursor ?? 0}`,
          attackerProfile: attackerProf,
          targetProfile: primaryTi.targetProfile,
          actionKey: action.actionKey,
        })
      );
    }
  }

  return {
    ok: true,
    state: draft,
    stage: "done",
    toastMessage: `${prefix}${injurySummaryText}${
      finalRes.endsReason ? ` (${finalRes.endsReason} — Activation ends)` : ""
    }`,
    toastTone:
      finalRes.endsReason && fin.endsAttackerActivationOnRiskyFail
        ? "error"
        : isFumble
        ? "warn"
        : "success",
    nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
    subAttackIndex: fin.subAttackIndex,
    subAttackTotal: fin.subAttackTotal,
    endedAttackerActivation: finalRes.endedAttackerActivation,
    botScatterVisual: input.botScatterVisual ?? null,
    committedLogEntry: plan.combatLogEntry,
    committedPlan: plan,
  };
}

/* ============================================================================
 * Public Step 1 Entry Point: `startMultiStepCombatSubAttack`
 * ========================================================================== */

export interface StartMultiStepCombatInput {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  targetUnitId?: string | null;
  extraTargetUnitIds?: readonly string[];
  targetPoint?: { x: number; y: number; z: number } | null;
  toggles?: CombatAttackToggles;
  sinDeductionsOverride?: readonly {
    unitId: string;
    amount: number;
    markerId?: "sin" | "blood";
  }[];
  bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
  manualRedirectDie?: number | null;
  preferredRedirectFriendlyId?: string | null;
  manualActionDice?: readonly number[] | null;
  manualInjuryDice?: readonly number[] | null;
  subAttackIndex?: number;
  subAttackTotal?: number;
  useUnholyTrinketOnFail?: boolean;
  /** When true (BenchTourBar Space cadence / headless auto-drain), drains all intermediate steps synchronously. */
  autoDrainSteps?: boolean;
  /** Internal resume hook after pre-shot Black Grail Shield or Eye of God interrupt. */
  _resumeStep1?: {
    skipPreRollCosts: boolean;
    effectiveTargetUnitId: string | null;
    meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"];
    forcedActionRoll?: ResolvedCombatActionRoll;
    skipEyeOfGod?: boolean;
  };
  rng?: () => number;
}

export function startMultiStepCombatSubAttack(
  input: StartMultiStepCombatInput
): MultiStepCombatResult {
  const { ruleset, attackerId, action } = input;
  const draft = structuredClone(input.state);
  const rawToggles = input.toggles ?? {};
  const rng =
    input.rng ??
    nextDeterministicMatchRng(
      draft,
      `ms_step1_${attackerId}_s${input.subAttackIndex ?? 1}`
    );

  const subIdx = input.subAttackIndex ?? 1;
  const effectiveMaul = action.isTenderiserMaul
    ? resolveEffectiveTenderiserMaulMode({
        state: draft,
        attackerId,
        requestedMode: rawToggles.tenderiserMaulMode,
        subAttackIndex: subIdx,
      })
    : null;
  const toggles: CombatAttackToggles = effectiveMaul
    ? { ...rawToggles, tenderiserMaulMode: effectiveMaul.mode }
    : rawToggles;
  const subTotal =
    effectiveMaul?.mode === "crushing"
      ? 1
      : input.subAttackTotal ??
        (action.canExcruciate && toggles.useExcruciate
          ? 2
          : action.canAutocannonFullAuto && toggles.useAutocannonFullAuto
          ? 5
          : action.subAttackCount);

  const attackerProfile = findUnitProfile(draft, attackerId);
  const attackerState = draft.units[attackerId];
  if (!attackerProfile || !attackerState) {
    return {
      ok: false,
      reason: "Attacker not found on battlefield.",
      state: input.state,
      stage: "done",
      toastMessage: "Attacker not found on battlefield.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      endedAttackerActivation: false,
    };
  }

  // Special 1-click self-buff: Casting `Charm of Acedia` itself (Refinement #2)
  if (action.isCharmOfAcedia) {
    const plan = executeCombatSubAttack({
      state: draft,
      ruleset,
      attackerId,
      action,
      sinDeductionsOverride: input.sinDeductionsOverride,
      rng,
    });
    if (!plan.legal) {
      return {
        ok: false,
        reason: plan.illegalReason ?? "Cannot cast Charm of Acedia.",
        state: input.state,
        stage: "done",
        toastMessage: plan.illegalReason ?? "Cannot cast Charm of Acedia.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: 1,
        subAttackTotal: 1,
        endedAttackerActivation: false,
      };
    }
    for (const d of plan.unitDeltas) {
      applyDraftUnitDelta(draft, ruleset, d, attackerId);
    }
    if (draft.activeActivation?.unitId === attackerId) {
      if (spellUsesCastSpellAction(action.sourceId, ruleset.catalog)) {
        closeInProgressMovementActions(draft.activeActivation, "cast_spell");
      }
      draft.activeActivation.charmOfAcediaPending = true;
      if (!draft.activeActivation.spellsCastIds.includes(action.sourceId)) {
        draft.activeActivation.spellsCastIds.push(action.sourceId);
      }
      if (
        !draft.activeActivation.appliedTriggers.includes("first_action_charge") &&
        !draft.activeActivation.appliedTriggers.includes("first_action_non_charge")
      ) {
        draft.activeActivation.appliedTriggers.push("first_action_non_charge");
      }
    }
    draft.combatLog = [plan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: `[${attackerProfile.code}] cast Charm of Acedia (next Success Roll auto-succeeds)`,
      toastTone: "success",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
      committedLogEntry: plan.combatLogEntry,
      committedPlan: plan,
    };
  }

  // Validate legality via shared read-only evaluator
  const subIdx0 = Math.max(0, Math.trunc(subIdx - 1));
  const preview = evaluateAttack({
    state: draft,
    ruleset,
    attackerId,
    action,
    targetUnitId: input.targetUnitId,
    targetPoint: input.targetPoint,
    toggles,
    subAttackIndex: subIdx0,
  });

  if (!preview || !preview.legality.legal) {
    const reason = preview?.legality.reason ?? "Invalid attack configuration.";
    return {
      ok: false,
      reason,
      state: input.state,
      stage: "done",
      toastMessage: reason,
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      endedAttackerActivation: false,
    };
  }

  const prevFightUsedBeforeTrample = Boolean(
    draft.activeActivation?.unitId === attackerId &&
      draft.activeActivation.fightUsed
  );
  const isSmgSecond =
    Boolean(action.isSubmachineGun) &&
    Boolean(draft.activeActivation?.shootUsed) &&
    subIdx === 1;

  // No-Injury-Roll attacks (`Torture`, `Tormentor Chain`, `Necrotic Gaze`, `Raining Blood`,
  // `Dispassionate Gaze`, `Sucked Dry`, 4th `Beelzebub's Embrace` <= 32mm) finalize in 1 click!
  if (isNoInjuryRollAttack(action, preview.targetUnit?.profile ?? null)) {
    const plan = executeCombatSubAttack({
      state: draft,
      ruleset,
      attackerId,
      action,
      targetUnitId: input.targetUnitId,
      extraTargetUnitIds: input.extraTargetUnitIds,
      targetPoint: input.targetPoint,
      toggles,
      perTargetModifiers: input.perTargetModifiers,
      perTargetDecisions: input.perTargetDecisions,
      sinDeductionsOverride: input.sinDeductionsOverride,
      manualRedirectDie: input.manualRedirectDie,
      preferredRedirectFriendlyId: input.preferredRedirectFriendlyId,
      manualActionDice: input.manualActionDice,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      rng,
    });
    if (!plan.legal) {
      return {
        ok: false,
        reason: plan.illegalReason ?? "Illegal attack.",
        state: input.state,
        stage: "done",
        toastMessage: plan.illegalReason ?? "Illegal attack.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }
    for (const d of plan.unitDeltas) {
      applyDraftUnitDelta(draft, ruleset, d, attackerId);
    }
    clearBrokenStealthFlagsOnDraft(draft, ruleset);
    if (plan.rollLogEntries.length > 0) {
      draft.rollLog = [...plan.rollLogEntries, ...draft.rollLog].slice(0, 30);
    }
    draft.combatLog = [plan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);

    const fin: DeferredCombatFinalizationContext = {
      attackerId,
      attackerSide: attackerProfile.side,
      actionKey: action.actionKey,
      actionMode: action.actionMode,
      weaponSlotKey: action.slotKey,
      sourceId: action.sourceId,
      shortLabel: action.shortLabel,
      isAssaultWeapon: action.parsed.hasAssault,
      isHeavyWeapon: action.parsed.hasHeavy,
      isMeleeAttack: action.isMeleeAttack,
      isRangedAttack: action.isRangedAttack,
      isSubmachineGun: Boolean(action.isSubmachineGun),
      isSubmachineGunSecondBurst: isSmgSecond,
      isTenderiserMaul: Boolean(action.isTenderiserMaul),
      tenderiserMaulMode: effectiveMaul?.mode,
      isTrampleAction: Boolean(action.isTrampleAction),
      prevFightUsedBeforeTrample,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      targetUnitId: input.targetUnitId ?? null,
      extraTargetUnitIds: [...(input.extraTargetUnitIds ?? [])],
      targetPoint: preview.targetPoint,
      toggles,
      useUnholyTrinketOnFail: input.useUnholyTrinketOnFail,
      hasReload: Boolean(
        action.parsed.hasReload ||
          (action.canExcruciate && toggles.useExcruciate) ||
          (action.canPuntGunOvercharge && toggles.usePuntGunOvercharge) ||
          (action.canAutocannonFullAuto && toggles.useAutocannonFullAuto)
      ),
      puntGunOverchargeExecuted: Boolean(
        action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
      ),
      consumesCharmOfAcedia: plan.consumesCharmOfAcedia,
      consumesTaediumRisky: plan.consumesTaediumRisky,
      consumesDivingChargeBonus: Boolean(plan.consumesDivingChargeBonus),
      usedDivingCharge: Boolean(plan.combatLogEntry.usedDivingCharge),
      usedLongRangeModifier: Boolean(plan.combatLogEntry.usedLongRangeModifier),
      usedDefendedObstacle: Boolean(plan.combatLogEntry.usedDefendedObstacle),
      wasRiskyRoll: Boolean(plan.combatLogEntry.wasRiskyRoll),
      marksOmniaDevorandaMeleeDown: Boolean(plan.marksOmniaDevorandaMeleeDown),
      appliedActivationTriggerKeys: plan.appliedActivationTriggerKeys ?? [],
      endsAttackerActivationOnRiskyFail: Boolean(
        plan.actionRoll?.endsActivationOnRiskyFail
      ),
      actionOutcome: plan.actionRoll?.outcome ?? "NO_ROLL",
      actionKeptSum: plan.actionRoll?.keptSum ?? 0,
      actionAllDice: plan.actionRoll?.allDice ?? [],
      actionPoolSummary: plan.actionRoll?.poolSummary ?? "",
      meleeRedirect: plan.meleeRedirect,
      effectiveTargetUnitId: input.targetUnitId ?? null,
      rangeInches: preview.legality.gap3D,
    };

    const noInjHitIds =
      plan.targetInjuries.length > 0
        ? plan.targetInjuries.map((t) => t.targetProfile.id)
        : plan.actionRoll &&
          plan.actionRoll.outcome !== "FAIL" &&
          plan.actionRoll.outcome !== "FUMBLE" &&
          input.targetUnitId
        ? [input.targetUnitId]
        : [];
    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset,
      fin,
      attackerSelfIncapacitated: false,
      bloodMagicCastSpent: false,
      hitTargetIds: noInjHitIds,
    });
    const isFail =
      plan.actionRoll?.outcome === "FAIL" ||
      plan.actionRoll?.outcome === "FUMBLE";
    const rollFace =
      plan.actionRoll && plan.actionRoll.allDice.length > 0
        ? formatDiceRollBreakdown({
            allDice: plan.actionRoll.allDice,
            poolDesc: plan.actionRoll.poolSummary,
            total: plan.actionRoll.keptSum,
            mode: "action",
          })
        : `${plan.actionRoll?.keptSum ?? 0} on 2D6`;
    const tgtText = plan.targetInjuries
      .map(
        (t) =>
          `[${t.targetProfile.code}] ${t.injury.outcomeLabel}${
            t.forcedMoveTelemetry ? ` • ${t.forcedMoveTelemetry}` : ""
          }`
      )
      .join(", ");
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: isFail
        ? finalRes.endsReason
          ? `⚠ ${action.shortLabel}: Failed Risky Roll (${rollFace} — ${finalRes.endsReason} — Activation ends)`
          : `${action.shortLabel}: Missed (${rollFace} — Activation continues)`
        : `${action.shortLabel}${
            plan.actionRoll && plan.actionRoll.allDice.length > 0
              ? ` (${rollFace})`
              : ""
          }: ${tgtText || "Applied"}`,
      toastTone: isFail
        ? finalRes.endsReason
          ? "error"
          : "warn"
        : "success",
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
      committedLogEntry: plan.combatLogEntry,
      committedPlan: plan,
    };
  }

  // =========================================================================
  // Step 1 Execution: Hit-Stage Costs, Redirect Pre-Roll, Action Roll
  // =========================================================================
  const deltaMap = new Map<string, UnitCombatStateDelta>();
  const attackerFactionId = resolveUnitEffectiveFactionId(
    draft,
    ruleset.catalog,
    attackerProfile
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state: draft,
    ruleset,
    factionId: attackerFactionId,
    profile: attackerProfile,
  });
  const attackerKws = new Set(attackerMetrics.keywords);

  // 1a-1d. Hit-stage costs & Shooting into Melee Pre-Roll (skipped when resuming from Black Grail Shield / Eye of God)
  let effectiveTargetUnit = preview.targetUnit;
  let effectiveActionDiceMod = preview.totalActionDiceMod;
  let meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"] = null;
  const puntGunOverchargeExecuted = Boolean(
    action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
  );
  const hasReload = Boolean(
    action.parsed.hasReload ||
      (action.canExcruciate && toggles.useExcruciate) ||
      puntGunOverchargeExecuted ||
      (action.canAutocannonFullAuto && toggles.useAutocannonFullAuto)
  );
  const oppSide = oppositeSide(attackerProfile.side);

  if (input._resumeStep1?.skipPreRollCosts) {
    meleeRedirect = input._resumeStep1.meleeRedirect;
    if (input._resumeStep1.effectiveTargetUnitId) {
      const ep = findUnitProfile(draft, input._resumeStep1.effectiveTargetUnitId);
      const es = ep ? draft.units[ep.id] : undefined;
      if (ep && es) {
        effectiveTargetUnit = { profile: ep, state: es };
        if (meleeRedirect?.redirectedToUnitId === ep.id) {
          const redEval = evaluateAttack({
            state: draft,
            ruleset,
            attackerId,
            action,
            targetUnitId: ep.id,
            toggles,
            subAttackIndex: subIdx0,
            allowFriendlyRedirectTarget: true,
            lightweightSightlineOnly: true,
          });
          if (redEval) effectiveActionDiceMod = redEval.totalActionDiceMod;
        }
      }
    } else {
      effectiveTargetUnit = null;
    }
  } else {
  // 1a. Hit-stage attacker Blessing / opponent Blood & Infection spends
  const atkBlessSpent = Math.max(
    0,
    Math.min(
      attackerState.markers.blessing ?? 0,
      Math.round(toggles.attackerBlessingSpent ?? 0)
    )
  );
  if (atkBlessSpent > 0) {
    addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blessing", -atkBlessSpent);
  }
  const immuneToBloodPenalty = unitBlocksOpponentBloodSpendOnAttack(
    attackerProfile,
    ruleset.catalog,
    {
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      actionMode: action.actionMode,
    }
  );
  const atkPools = getOpponentSpendableSuccessRollPools({
    state: draft,
    profile: attackerProfile,
    uState: attackerState,
    catalog: ruleset.catalog,
    isMeleeAttack: action.isMeleeAttack,
    isBloodBlocked: immuneToBloodPenalty,
  });
  const oppSide = oppositeSide(attackerProfile.side);
  const oppHasOver = sideHasOverindulgence(
    draft,
    ruleset.catalog,
    oppSide,
    input.targetUnitId ? findUnitProfile(draft, input.targetUnitId) ?? null : null
  );
  const atkSplit = resolveOpponentSuccessRollMarkerSpend({
    pools: atkPools,
    requestedBlood: toggles.attackerBloodSpentByOpponent,
    requestedInfection: toggles.attackerInfectionSpentByOpponent,
    oppHasOverindulgence: oppHasOver,
  });
  if (atkSplit.bloodSpent > 0) {
    addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blood", -atkSplit.bloodSpent);
  }
  if (atkSplit.infectionSpent > 0) {
    addDeltaMarker(
      getOrCreateDelta(deltaMap, attackerId),
      "infection",
      -atkSplit.infectionSpent
    );
  }

  // 1b. Hit-stage Sin cost (Spell base Sin + Black Heart 1 Sin — NEVER Blood Magic here!)
  const baseMolochFreeMs = Boolean(
    subIdx === 1 &&
      (action.sinCostFixed ?? 0) > 0 &&
      (action.freeByBrandOfMoloch || hasBrandOfMolochFreeSpell(draft, attackerId))
  );
  let preRollSinCost =
    subIdx === 1 ? (baseMolochFreeMs ? 0 : action.sinCostFixed ?? 0) : 0;
  const bhUsedMs = Boolean(
    toggles.useBlackHeart &&
      preview.blackHeartAvailable &&
      preview.effectiveRollKind === "2d6"
  );
  const bhMolochFreeMs = Boolean(
    !baseMolochFreeMs && bhUsedMs && preview.blackHeartFreeByMoloch
  );
  if (bhUsedMs && !bhMolochFreeMs) {
    preRollSinCost += 1;
  }
  if (
    (baseMolochFreeMs || bhMolochFreeMs) &&
    draft.activeActivation?.unitId === attackerId
  ) {
    draft.activeActivation.appliedTriggers =
      draft.activeActivation.appliedTriggers.filter(
        (t) => t !== BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER
      );
  }
  if (bhUsedMs && draft.activeActivation?.unitId === attackerId) {
    draft.activeActivation.spellsCastIds.push("up_goetic_greed_blackheart");
  }
  if (
    toggles.useBestialSkinCloakHit &&
    action.isMeleeAttack &&
    action.actionMode !== "torture" &&
    isBestialSkinCloakAvailableThisTurn(
      draft,
      attackerProfile,
      draft.units[attackerId],
      ruleset.catalog
    )
  ) {
    markBestialSkinCloakUsedThisTurn(draft, attackerId);
  }
  if (preRollSinCost > 0) {
    const defaultMarker = isGoeticWarlockInHereticWarband(
      draft,
      ruleset.catalog,
      attackerProfile
    )
      ? "blood"
      : "sin";
    if (input.sinDeductionsOverride && input.sinDeductionsOverride.length > 0) {
      const cleanOv = input.sinDeductionsOverride
        .filter((d) => d.amount > 0)
        .map((d) => ({ unitId: d.unitId, amount: Math.round(d.amount) }));
      const checkPre = validateSinDeductions(
        draft,
        ruleset,
        attackerProfile.side,
        attackerId,
        Math.min(preRollSinCost, cleanOv.reduce((s, d) => s + d.amount, 0)),
        cleanOv
      );
      if (!checkPre.ok) {
        return {
          ok: false,
          reason: checkPre.reason ?? "Invalid Sin donor allocation.",
          state: input.state,
          stage: "done",
          toastMessage: checkPre.reason ?? "Invalid Sin donor allocation.",
          toastTone: "error",
          nextSubAttackRecommended: false,
          subAttackIndex: subIdx,
          subAttackTotal: subTotal,
          endedAttackerActivation: false,
        };
      }
      let rem = preRollSinCost;
      for (const sd of checkPre.deductions) {
        const take = Math.min(rem, sd.amount);
        if (take > 0) {
          addDeltaMarker(
            getOrCreateDelta(deltaMap, sd.unitId),
            sd.markerId ?? defaultMarker,
            -take
          );
          rem -= take;
        }
      }
      if (rem > 0) {
        const stPart = buildStateWithPendingSinDeltas(draft, ruleset, deltaMap);
        const topUp = planDefaultSinDeductions(
          stPart,
          ruleset,
          attackerProfile.side,
          attackerId,
          rem
        );
        for (const sd of topUp.deductions) {
          addDeltaMarker(
            getOrCreateDelta(deltaMap, sd.unitId),
            sd.markerId ?? defaultMarker,
            -sd.amount
          );
        }
      }
    } else {
      const planSin = planDefaultSinDeductions(
        draft,
        ruleset,
        attackerProfile.side,
        attackerId,
        preRollSinCost
      );
      for (const sd of planSin.deductions) {
        addDeltaMarker(
          getOrCreateDelta(deltaMap, sd.unitId),
          sd.markerId ?? defaultMarker,
          -sd.amount
        );
      }
    }
  }

  // 1c. Satchel Charge / RPG expended flags & Hide/Fade stealth break
  if (action.isSatchelCharge) {
    const aDelta = getOrCreateDelta(deltaMap, attackerId);
    if (!aDelta.addFlags.includes("satchel_charge_spent")) {
      aDelta.addFlags.push("satchel_charge_spent");
    }
  }
  if (action.isRocketPropelledGrenade) {
    const aDelta = getOrCreateDelta(deltaMap, attackerId);
    if (!aDelta.addFlags.includes("rpg_spent")) {
      aDelta.addFlags.push("rpg_spent");
    }
  }
  if (action.isRangedAttack && unitHasStealthFlag(attackerState)) {
    const atkDelta = getOrCreateDelta(deltaMap, attackerId);
    for (const sFlag of STEALTH_FLAGS) {
      if (attackerState.flags.includes(sFlag) && !atkDelta.removeFlags.includes(sFlag)) {
        atkDelta.removeFlags.push(sFlag);
      }
    }
  }

  // 1d. Shooting into Melee Pre-Roll
  if (preview.legality.shootingIntoMelee.applies) {
    const pre = resolveShootingIntoMeleePreRoll({
      shootingIntoMelee: preview.legality.shootingIntoMelee,
      manualDie: input.manualRedirectDie,
      preferredRedirectFriendlyId: input.preferredRedirectFriendlyId,
      rng,
    });
    if (pre.autoFailed) {
      meleeRedirect = {
        rolled: true,
        die: pre.die,
        redirectedToUnitId: null,
        redirectedToLabel: null,
        autoFailed: true,
      };
      if (puntGunOverchargeExecuted) {
        if (
          unitHasActiveSacrificialLamb(
            attackerProfile,
            attackerState,
            ruleset.catalog
          )
        ) {
          getOrCreateDelta(deltaMap, attackerId).addFlags.push(
            "sacrificial_lamb_spent"
          );
        } else {
          addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
        }
      }
      for (const d of deltaMap.values()) applyDraftUnitDelta(draft, ruleset, d);
      const logEntry: CombatLogEntry = {
        id: makeId("cbt", draft),
        timestamp: Date.now(),
        turn: draft.turn,
        kind: action.actionMode,
        attackerId,
        attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
        weaponOrSpellLabel: action.shortLabel,
        targetLabel: preview.targetUnit
          ? `[${preview.targetUnit.profile.code}] ${preview.targetUnit.profile.name}`
          : "Target",
        rangeInches: Number(preview.legality.gap3D.toFixed(2)),
        subAttackIndex: subTotal > 1 ? subIdx : undefined,
        subAttackTotal: subTotal > 1 ? subTotal : undefined,
        meleeRedirectRoll: {
          die: pre.die,
          redirectedToUnitId: null,
          redirectedToLabel: null,
          autoFailed: true,
        },
        actionOutcome: "FAIL",
        targets: [],
      };
      draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
      const finAutoFail: DeferredCombatFinalizationContext = {
        attackerId,
        attackerSide: attackerProfile.side,
        actionKey: action.actionKey,
        actionMode: action.actionMode,
        weaponSlotKey: action.slotKey,
        sourceId: action.sourceId,
        shortLabel: action.shortLabel,
        isAssaultWeapon: action.parsed.hasAssault,
        isHeavyWeapon: action.parsed.hasHeavy,
        isMeleeAttack: action.isMeleeAttack,
        isRangedAttack: action.isRangedAttack,
        isSubmachineGun: Boolean(action.isSubmachineGun),
        isSubmachineGunSecondBurst: isSmgSecond,
        isTenderiserMaul: Boolean(action.isTenderiserMaul),
        tenderiserMaulMode: effectiveMaul?.mode,
        isTrampleAction: Boolean(action.isTrampleAction),
        prevFightUsedBeforeTrample,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        targetUnitId: input.targetUnitId ?? null,
        extraTargetUnitIds: [...(input.extraTargetUnitIds ?? [])],
        targetPoint: preview.targetPoint,
        toggles,
        useUnholyTrinketOnFail: input.useUnholyTrinketOnFail,
        hasReload,
        puntGunOverchargeExecuted,
        consumesCharmOfAcedia: false,
        consumesTaediumRisky: false,
        consumesDivingChargeBonus: false,
        usedDivingCharge: false,
        usedLongRangeModifier: false,
        usedDefendedObstacle: false,
        wasRiskyRoll: false,
        marksOmniaDevorandaMeleeDown: false,
        appliedActivationTriggerKeys: [],
        endsAttackerActivationOnRiskyFail: false,
        actionOutcome: "FAIL",
        actionKeptSum: 0,
        actionAllDice: [],
        actionPoolSummary: "Shooting into Melee Redirect Auto-Fail",
        meleeRedirect,
        effectiveTargetUnitId: null,
        rangeInches: preview.legality.gap3D,
      };
      const finRes = finalizeDeferredCombatSubAttack({
        draft,
        ruleset,
        fin: finAutoFail,
        attackerSelfIncapacitated: false,
        bloodMagicCastSpent: false,
      });
      return {
        ok: true,
        state: draft,
        stage: "done",
        toastMessage: `${action.shortLabel}: Shooting into Melee rolled ${pre.die} (no valid friendly redirect — auto-missed)`,
        toastTone: "warn",
        nextSubAttackRecommended: finRes.nextSubAttackRecommended,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: finRes.endedAttackerActivation,
        committedLogEntry: logEntry,
      };
    }

    if (pre.redirectedToUnitId) {
      const redProf = findUnitProfile(draft, pre.redirectedToUnitId);
      const redState = redProf ? draft.units[redProf.id] : undefined;
      if (redProf && redState) {
        effectiveTargetUnit = { profile: redProf, state: redState };
        meleeRedirect = {
          rolled: true,
          die: pre.die,
          redirectedToUnitId: redProf.id,
          redirectedToLabel: `[${redProf.code}] ${redProf.name}`,
          autoFailed: false,
        };
        const redEval = evaluateAttack({
          state: draft,
          ruleset,
          attackerId,
          action,
          targetUnitId: redProf.id,
          toggles,
          subAttackIndex: subIdx0,
          allowFriendlyRedirectTarget: true,
          lightweightSightlineOnly: true,
        });
        if (redEval) effectiveActionDiceMod = redEval.totalActionDiceMod;
      }
    } else {
      meleeRedirect = {
        rolled: true,
        die: pre.die,
        redirectedToUnitId: null,
        redirectedToLabel: null,
        autoFailed: false,
      };
    }
  }
  } // end !skipPreRollCosts

  // 1e. Taedium +Sin credit & Charm of Acedia consumption
  const consumesCharm = Boolean(
    action.rollKind === "2d6" &&
      (toggles.useCharmOfAcedia ??
        (draft.activeActivation?.unitId === attackerId &&
          draft.activeActivation.charmOfAcediaPending))
  );
  const consumesTaedium = Boolean(!consumesCharm && preview.taediumIsOn);
  if (
    !input._resumeStep1?.skipPreRollCosts &&
    consumesTaedium &&
    !preview.taediumArmedFromBar
  ) {
    const maxSin = ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
    const curSin = Math.max(
      0,
      (attackerState.markers.sin ?? 0) +
        (deltaMap.get(attackerId)?.markerDeltas.sin ?? 0)
    );
    const credit = Math.max(
      0,
      Math.min(maxSin, curSin + preview.taediumSinGain) - curSin
    );
    if (credit > 0) {
      addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "sin", credit);
    }
  }

  // 1e.5. Pre-Shot `Black Grail Shield` (`Power of the Black Grail`, Black Grail p. 8)
  // Triggers once the shield-bearer is the finalized model target of a Ranged Attack
  // (including after Shooting-into-Melee randomization; excludes ground-point BLAST & FLAMETHROWER).
  if (
    action.isRangedAttack &&
    effectiveTargetUnit &&
    !consumesCharm &&
    preview.effectiveRollKind === "2d6" &&
    !toggles.blackGrailShieldResolved &&
    unitHasBlackGrailShield(effectiveTargetUnit.profile, ruleset.catalog)
  ) {
    // Commit hit-stage costs once before pausing so resume never double-charges them
    for (const d of deltaMap.values()) applyDraftUnitDelta(draft, ruleset, d);
    deltaMap.clear();
    if (draft.activeActivation?.unitId === attackerId) {
      closeInProgressMovementActions(draft.activeActivation, "shoot");
    }

    const shieldFrame = buildBlackGrailShieldInterruptFrame({
      frameId: makeId("int_bgs", draft),
      dedupKey: `black_grail_shield:${draft.turn}:${attackerId}:${effectiveTargetUnit.profile.id}:s${subIdx}:${draft.rngCursor ?? 0}`,
      attackerProfile,
      defenderProfile: effectiveTargetUnit.profile,
      defenderIsDown: effectiveTargetUnit.state.flags.includes("down"),
      weaponLabel: action.shortLabel,
      payload: {
        contextKind: "black_grail_shield",
        attackerId,
        actionKey: action.actionKey,
        actionMode: action.actionMode,
        targetUnitId: input.targetUnitId ?? null,
        effectiveTargetUnitId: effectiveTargetUnit.profile.id,
        extraTargetUnitIds: [...(input.extraTargetUnitIds ?? [])],
        targetPoint: preview.targetPoint,
        toggles: { ...toggles, blackGrailShieldResolved: true },
        meleeRedirect,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        useUnholyTrinketOnFail: input.useUnholyTrinketOnFail,
        manualActionDice: input.manualActionDice ? [...input.manualActionDice] : null,
        manualInjuryDice: input.manualInjuryDice ? [...input.manualInjuryDice] : null,
        perTargetModifiers: input.perTargetModifiers ?? null,
        perTargetDecisions: input.perTargetDecisions ?? null,
      },
    });
    if (pushInterruptFrame(draft, shieldFrame)) {
      if (input.autoDrainSteps) {
        return resolveCombatInterruptFrame({
          state: draft,
          ruleset,
          frameId: shieldFrame.frameId,
          optionId: "roll_shield",
          autoDrainSteps: true,
          rng,
        });
      }
      return {
        ok: true,
        state: draft,
        stage: "interrupt",
        toastMessage: `🛡 [${effectiveTargetUnit.profile.code}] Black Grail Shield — roll Power of the Black Grail before [${attackerProfile.code}] shoots`,
        toastTone: "info",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }
  }

  // 1f. Action / Success Roll (Auto-Hit / Charm of Acedia skips dice roll -> AUTO_SUCCESS)
  let silverUsedOnStep1 = false;
  if (
    !input._resumeStep1?.forcedActionRoll &&
    !consumesCharm &&
    preview.effectiveRollKind === "2d6" &&
    toggles.usePieceOfSilver
  ) {
    silverUsedOnStep1 = consumeSilverDieForSide(draft, ruleset, attackerProfile.side);
  }

  const actionRoll =
    input._resumeStep1?.forcedActionRoll ??
    resolveCombatActionRoll({
      rulesetDice: ruleset.dice,
      rollKind: consumesCharm ? "auto_success" : preview.effectiveRollKind,
      diceMod: effectiveActionDiceMod,
      critTargetOverride: preview.critThreshold,
      canCrit: !consumesCharm && preview.effectiveRollKind === "2d6",
      hasFumble: action.parsed.hasFumble,
      isRisky: preview.isRisky,
      manualActionDice: input.manualActionDice,
      fixedActionDieValues: silverUsedOnStep1 ? [6] : undefined,
      rng,
    });

  if (actionRoll.allDice.length > 0 && !input._resumeStep1?.forcedActionRoll) {
    const rollEntry: RollLogEntry = {
      id: makeId("roll", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `[${attackerProfile.code}] ${action.shortLabel}`,
      diceMod: effectiveActionDiceMod,
      armourMod: 0,
      flatMod: 0,
      allDice: actionRoll.allDice,
      ...(silverUsedOnStep1 ? { fixedDieValues: [6] } : {}),
      keptSum: actionRoll.keptSum,
      total: actionRoll.keptSum,
      outcome:
        actionRoll.outcome === "CRITICAL"
          ? "CRITICAL"
          : actionRoll.outcome === "SUCCESS"
          ? "SUCCESS"
          : "FAIL",
      outcomeLabel:
        actionRoll.outcome === "FUMBLE" ? "Fumble!" : actionRoll.outcome,
    };
    draft.rollLog = [rollEntry, ...draft.rollLog].slice(0, 30);
  }

  // 1f.5. Observer `Eye of God` (`ab_eyeofgod`, Mercenaries p. 10) on failed Step 1 Success/Risky Roll
  const step1RollTxId = `combat_s1:${draft.turn}:${attackerId}:${action.actionKey}:s${subIdx}:${draft.rngCursor ?? 0}`;
  if (
    !input._resumeStep1?.skipEyeOfGod &&
    !input._resumeStep1?.forcedActionRoll &&
    (actionRoll.outcome === "FAIL" || actionRoll.outcome === "FUMBLE") &&
    canOfferEyeOfGodReroll(draft, attackerProfile, step1RollTxId, ruleset.catalog) &&
    !input.autoDrainSteps
  ) {
    for (const d of deltaMap.values()) applyDraftUnitDelta(draft, ruleset, d);
    deltaMap.clear();
    if (draft.activeActivation?.unitId === attackerId) {
      if (action.actionMode === "shoot") {
        closeInProgressMovementActions(draft.activeActivation, "shoot");
      } else if (action.actionMode === "fight" || action.actionMode === "torture" || action.isTrampleAction) {
        closeInProgressMovementActions(draft.activeActivation, "fight");
      } else if (action.actionMode === "spell" && spellUsesCastSpellAction(action.sourceId, ruleset.catalog)) {
        closeInProgressMovementActions(draft.activeActivation, "cast_spell");
      }
    }
    const eyeFrame = buildEyeOfGodInterruptFrame({
      frameId: makeId("int_eog", draft),
      rollTxId: step1RollTxId,
      observerProfile: attackerProfile,
      rollLabel: action.shortLabel,
      failedTotal: actionRoll.keptSum,
      poolSummary: actionRoll.poolSummary,
      payload: {
        contextKind: "combat_step1_eye_of_god",
        attackerId,
        actionKey: action.actionKey,
        actionMode: action.actionMode,
        targetUnitId: input.targetUnitId ?? null,
        effectiveTargetUnitId: effectiveTargetUnit?.profile.id ?? null,
        extraTargetUnitIds: [...(input.extraTargetUnitIds ?? [])],
        targetPoint: preview.targetPoint,
        toggles: { ...toggles, usePieceOfSilver: false, blackGrailShieldResolved: true },
        meleeRedirect,
        effectiveActionDiceMod,
        critThreshold: preview.critThreshold,
        isRisky: preview.isRisky,
        hasFumble: action.parsed.hasFumble,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        useUnholyTrinketOnFail: input.useUnholyTrinketOnFail,
        failedActionRoll: actionRoll,
        perTargetModifiers: input.perTargetModifiers ?? null,
        perTargetDecisions: input.perTargetDecisions ?? null,
        manualInjuryDice: input.manualInjuryDice ? [...input.manualInjuryDice] : null,
      },
    });
    if (pushInterruptFrame(draft, eyeFrame)) {
      return {
        ok: true,
        state: draft,
        stage: "interrupt",
        toastMessage: `👁 [${attackerProfile.code}] failed ${action.shortLabel} (${actionRoll.keptSum}) — Eye of God re-roll available`,
        toastTone: "warn",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }
  }

  // 1g. Step 1 weapon self-triggers & activation trigger keys
  if (action.isUsurpersSawWire) {
    const atkDelta = getOrCreateDelta(deltaMap, attackerId);
    if (!atkDelta.addFlags.includes("usurpers_sawwire_spent")) {
      atkDelta.addFlags.push("usurpers_sawwire_spent");
    }
  }
  if (actionRoll.isHit) {
    if (action.isAntiTankHammer) {
      addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
    }
    if (action.isIronMaidenFlail && toggles.ironMaidenCrushedInside) {
      addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "sin", 1);
    }
  }
  if (puntGunOverchargeExecuted) {
    addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
  }
  const omniaMeleeDownSin = evaluateOmniaDevorandaMeleeDownSinGain({
    state: draft,
    catalog: ruleset.catalog,
    attackerProfile,
    attackerKws,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    targetIsDown: Boolean(effectiveTargetUnit?.state.flags.includes("down")),
  });
  let marksOmniaDevorandaMeleeDown = false;
  if (omniaMeleeDownSin > 0) {
    addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "sin", omniaMeleeDownSin);
    marksOmniaDevorandaMeleeDown = true;
  }

  const appliedActivationTriggerKeys: string[] = [];
  if (action.actionMode === "shoot") {
    appliedActivationTriggerKeys.push(`additional_arm_shoot:${action.slotKey}`);
    if (action.parsed.hasPistol) {
      appliedActivationTriggerKeys.push(`gunslinger_pistol_shoot:${action.slotKey}`);
    }
  }
  if (
    action.actionMode === "fight" &&
    action.isMeleeAttack &&
    !action.isTrampleAction &&
    draft.activeActivation?.unitId === attackerId
  ) {
    const priorReal = (draft.activeActivation.fightWeaponsUsed ?? []).filter(
      (s) => s !== "torture" && !s.toLowerCase().startsWith("ab_trample")
    );
    if (priorReal.length === 0) {
      if (isRuinousPernachWeapon(action.sourceId) && effectiveTargetUnit) {
        appliedActivationTriggerKeys.push(
          `ruinous_pernach_target:${effectiveTargetUnit.profile.id}`
        );
      } else {
        appliedActivationTriggerKeys.push("first_melee_not_pernach");
      }
    }
  }
  if (
    isJawsOfIronWeapon(action.sourceId) &&
    actionRoll.isHit &&
    effectiveTargetUnit
  ) {
    appliedActivationTriggerKeys.push(
      `jaws_of_iron_hit:${effectiveTargetUnit.profile.id}`
    );
  }
  if (is40BoreRingGunWeapon(action.sourceId)) {
    if (subIdx === 1) {
      appliedActivationTriggerKeys.push(
        actionRoll.isHit ? "ringgun_shot1_hit" : "ringgun_shot1_miss"
      );
    } else if (subIdx === 2) {
      const csBless = evaluateCoinSongBlessingGain({
        state: draft,
        attackerId,
        sourceId: action.sourceId,
        subAttackIndex: subIdx,
        actionOutcome: actionRoll.outcome,
      });
      if (csBless > 0) {
        addDeltaMarker(getOrCreateDelta(deltaMap, attackerId), "blessing", csBless);
      }
    }
  }

  // Commit Step 1 deltas onto `draft` right now so Step 2 sees live Sin/Blood/Infection pools
  for (const d of deltaMap.values()) applyDraftUnitDelta(draft, ruleset, d);

  // RAW v1.1 Movement Action Closure: entering Step 1 of an actual Shoot / Fight / Cast Spell
  // closes any open Move or Dash ACTION immediately (even if Step 1 pauses on scatter or pre_injury).
  if (draft.activeActivation?.unitId === attackerId) {
    if (action.actionMode === "shoot") {
      closeInProgressMovementActions(draft.activeActivation, "shoot");
    } else if (
      action.actionMode === "fight" ||
      action.actionMode === "torture" ||
      action.isTrampleAction
    ) {
      closeInProgressMovementActions(draft.activeActivation, "fight");
    } else if (
      action.actionMode === "spell" &&
      spellUsesCastSpellAction(action.sourceId, ruleset.catalog)
    ) {
      closeInProgressMovementActions(draft.activeActivation, "cast_spell");
    }
  }

  const fin: DeferredCombatFinalizationContext = {
    attackerId,
    attackerSide: attackerProfile.side,
    actionKey: action.actionKey,
    actionMode: action.actionMode,
    weaponSlotKey: action.slotKey,
    sourceId: action.sourceId,
    shortLabel: action.shortLabel,
    isAssaultWeapon: action.parsed.hasAssault,
    isHeavyWeapon: action.parsed.hasHeavy,
    isMeleeAttack: action.isMeleeAttack,
    isRangedAttack: action.isRangedAttack,
    isSubmachineGun: Boolean(action.isSubmachineGun),
    isSubmachineGunSecondBurst: isSmgSecond,
    isTenderiserMaul: Boolean(action.isTenderiserMaul),
    tenderiserMaulMode: effectiveMaul?.mode,
    isTrampleAction: Boolean(action.isTrampleAction),
    prevFightUsedBeforeTrample,
    subAttackIndex: subIdx,
    subAttackTotal: subTotal,
    targetUnitId: input.targetUnitId ?? null,
    extraTargetUnitIds: [...(input.extraTargetUnitIds ?? [])],
    targetPoint: preview.targetPoint,
    toggles,
    useUnholyTrinketOnFail: input.useUnholyTrinketOnFail,
    hasReload,
    puntGunOverchargeExecuted,
    consumesCharmOfAcedia: consumesCharm,
    consumesTaediumRisky: consumesTaedium,
    consumesDivingChargeBonus: preview.divingChargeBonusActive,
    usedDivingCharge: preview.divingChargeBonusActive,
    usedLongRangeModifier: Boolean(
      action.isRangedAttack &&
        preview.legality.isLongRange &&
        !preview.effectiveIgnoreLongRange
    ),
    usedDefendedObstacle: Boolean(
      action.isMeleeAttack &&
        preview.actionModifiers.some((m) => m.label === "Defended Obstacle")
    ),
    wasRiskyRoll: Boolean(preview.isRisky),
    marksOmniaDevorandaMeleeDown,
    appliedActivationTriggerKeys,
    endsAttackerActivationOnRiskyFail: actionRoll.endsActivationOnRiskyFail,
    actionOutcome: actionRoll.outcome,
    actionKeptSum: actionRoll.keptSum,
    actionAllDice: actionRoll.allDice,
    actionPoolSummary: actionRoll.poolSummary,
    meleeRedirect,
    effectiveTargetUnitId: effectiveTargetUnit?.profile.id ?? null,
    rangeInches: preview.legality.gap3D,
  };

  const execBlastRadius = puntGunOverchargeExecuted
    ? 3
    : action.parsed.blastRadiusInches;

  // =========================================================================
  // Branch 1: `FUMBLE` (roll <= 2 on FUMBLE weapon — STRICTLY BEFORE SCATTER!)
  // =========================================================================
  if (actionRoll.isFumbleSelfHit) {
    let blastOutcome: ResolvedBlastOutcome | null = null;
    const hitSlots: PreComputedCombatHitSlot[] = [];

    if (execBlastRadius > 0) {
      blastOutcome = resolveBlastAndScatterTargets({
        board: draft.board,
        terrain: draft.terrain,
        statusFlags: ruleset.statusFlags,
        losRules: ruleset.los,
        impassableTag: ruleset.movement.impassableTag,
        meleeRangeInches: ruleset.movement.meleeRangeInches,
        attackerSide: attackerProfile.side,
        attackerProfile,
        attackerState: draft.units[attackerId]!,
        allUnits: listAllBoardUnits(draft),
        blastRadiusInches: execBlastRadius,
        blastIgnoresLoS: action.isDemonicAuraGrenade,
        hasScatter: action.parsed.hasScatter,
        scatterAngleDeg: 0,
        successTarget: ruleset.dice.successTarget,
        actionOutcome: "FUMBLE",
        actionKeptSum: actionRoll.keptSum,
        primaryTargetUnit: effectiveTargetUnit,
        originalTargetPoint: preview.targetPoint,
      });
      for (const h of blastOutcome.hits) {
        hitSlots.push({
          unitId: h.unitId,
          isPrimaryCritEligible: false,
          getsDirectOrScatterBaseBonus: h.getsDirectOrScatterBaseHitBonus,
          isFriendlySplash: h.isFriendlyToAttacker,
          isMeleeChainSplash: h.isMeleeChainSplash,
        });
      }
    } else {
      hitSlots.push({
        unitId: attackerId,
        isPrimaryCritEligible: false,
        getsDirectOrScatterBaseBonus: true,
        isFriendlySplash: true,
        isMeleeChainSplash: false,
      });
    }

    return enterOrDrainPreInjuryStep({
      draft,
      ruleset,
      action,
      fin,
      hitSlots,
      blastOutcome,
      step1BadgeKind: "fumble",
      step1SummaryText: `⚠ FUMBLE (Rolled ${actionRoll.keptSum}) — Self-Hit on [${attackerProfile.code}]`,
      step2Overrides: {
        useBloodMagic: toggles.useBloodMagic,
        bloodMagicSinDeductions: input.bloodMagicSinDeductions,
        bowOfLetheMode: toggles.bowOfLetheMode,
        useSurgicalStrike: toggles.useSurgicalStrike,
        useVileFerment: toggles.useVileFerment,
        perTargetModifiers: input.perTargetModifiers,
        perTargetDecisions: input.perTargetDecisions,
        manualInjuryDice: input.manualInjuryDice,
      },
      autoDrainSteps: input.autoDrainSteps,
      rng,
    });
  }

  // =========================================================================
  // Branch 2: `SCATTER` (`FAIL` + `BLAST` + `SCATTER` without `FUMBLE` trigger;
  //   Refinement #1: non-FUMBLE weapons scatter 5" on snake eyes `2`!)
  // =========================================================================
  if (
    actionRoll.outcome === "FAIL" &&
    execBlastRadius > 0 &&
    action.parsed.hasScatter
  ) {
    const scatterDistance = Math.max(
      1,
      ruleset.dice.successTarget - actionRoll.keptSum
    );
    const originPoint = effectiveTargetUnit
      ? {
          x: effectiveTargetUnit.state.x,
          y: effectiveTargetUnit.state.y,
          z: effectiveTargetUnit.state.z,
        }
      : preview.targetPoint ?? {
          x: attackerState.x,
          y: attackerState.y,
          z: attackerState.z,
        };
    const isBurningInferno3Sin = Boolean(
      action.isBurningInferno && action.sinCostFixed === 3
    );

    const ring = evaluateScatterRing({
      state: draft,
      ruleset,
      attackerSide: attackerProfile.side,
      originPoint,
      originalTargetUnitId: effectiveTargetUnit?.profile.id ?? null,
      distanceInches: scatterDistance,
      blastRadiusInches: execBlastRadius,
      blastIgnoresLoS: Boolean(action.isDemonicAuraGrenade),
    });

    const oppController = resolveSideController(draft, oppSide);
    if (oppController === "human" && !input.autoDrainSteps) {
      const scatterPayload: PendingCombatScatterPayload = {
        finalization: fin,
        originPoint,
        originalTargetUnitId: effectiveTargetUnit?.profile.id ?? null,
        scatterDistanceInches: scatterDistance,
        blastRadiusInches: execBlastRadius,
        blastIgnoresLoS: Boolean(action.isDemonicAuraGrenade),
        isBurningInferno3Sin,
        hasAnyLegalAngle: ring.hasAnyLegalAngle,
      };
      draft.pendingReaction = {
        id: makeId("rx_scatter", draft),
        kind: "combat_scatter",
        awaitingSide: oppSide,
        actorUnitId: attackerId,
        targetUnitId: effectiveTargetUnit?.profile.id ?? null,
        payload: scatterPayload as unknown as Record<string, unknown>,
      };
      return {
        ok: true,
        state: draft,
        stage: "combat_scatter",
        toastMessage: `💥 SCATTER! ${
          actionRoll.allDice.length > 0
            ? formatDiceRollBreakdown({
                allDice: actionRoll.allDice,
                poolDesc: actionRoll.poolSummary,
                total: actionRoll.keptSum,
                mode: "action",
              })
            : `Rolled ${actionRoll.keptSum}`
        } → ${scatterDistance}" — ${
          ring.hasAnyLegalAngle
            ? "opponent chooses legal LoS direction on ring"
            : "0 legal LoS points on ring (Miss)"
        }`,
        toastTone: "warn",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }

    // Opposing controller is `"bot"` (or auto-draining): deterministically pick optimal legal angle without pausing!
    const picked = pickOpponentOptimalScatterCandidate({
      ring,
      state: draft,
      ruleset,
      opposingSide: oppSide,
      isBurningInferno3Sin,
    });

    if (!picked) {
      const botMissVis: TransientBotScatterVisual = {
        side: oppSide,
        origin: { x: originPoint.x, y: originPoint.y },
        landedPoint: null,
        distanceInches: scatterDistance,
        blastRadiusInches: execBlastRadius,
        angleDeg: null,
        hitCount: 0,
        summary: `🤖 Bot scattered ${scatterDistance}" (0 legal LoS points — Miss)`,
      };
      return finalizeScatterMiss({
        draft,
        ruleset,
        fin,
        scatterDistance,
        originPoint,
        botScatterVisual: botMissVis,
        customToastPrefix: botMissVis.summary,
      });
    }

    const botVis: TransientBotScatterVisual = {
      side: oppSide,
      origin: { x: originPoint.x, y: originPoint.y },
      landedPoint: { x: picked.point.x, y: picked.point.y },
      distanceInches: scatterDistance,
      blastRadiusInches: execBlastRadius,
      angleDeg: picked.angleDeg,
      hitCount: picked.hits.length,
      summary: `🤖 Bot scattered ${scatterDistance}" to (${picked.point.x.toFixed(
        1
      )}", ${picked.point.y.toFixed(1)}") — ${picked.hits.length} hit(s)`,
    };

    return proceedFromLandedScatter({
      draft,
      ruleset,
      action,
      fin,
      scatterDistance,
      candidate: picked,
      botScatterVisual: botVis,
      step2Overrides: {
        useBloodMagic: toggles.useBloodMagic,
        bloodMagicSinDeductions: input.bloodMagicSinDeductions,
        bowOfLetheMode: toggles.bowOfLetheMode,
        useSurgicalStrike: toggles.useSurgicalStrike,
        useVileFerment: toggles.useVileFerment,
        perTargetModifiers: input.perTargetModifiers,
        perTargetDecisions: input.perTargetDecisions,
        manualInjuryDice: input.manualInjuryDice,
      },
      autoDrainSteps: input.autoDrainSteps,
      rng,
    });
  }

  // =========================================================================
  // Branch 3: Standard Miss (Failure without FUMBLE or SCATTER) — 1 Click!
  // =========================================================================
  if (actionRoll.outcome === "FAIL") {
    const targetLabel = effectiveTargetUnit
      ? `[${effectiveTargetUnit.profile.code}] ${effectiveTargetUnit.profile.name}`
      : preview.targetPoint
      ? `Point (${preview.targetPoint.x.toFixed(1)}", ${preview.targetPoint.y.toFixed(1)}")`
      : "Target";

    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset,
      fin,
      attackerSelfIncapacitated: false,
      bloodMagicCastSpent: false,
    });

    const logEntry: CombatLogEntry = {
      id: makeId("cbt", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      kind: action.actionMode,
      attackerId,
      attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
      weaponOrSpellLabel: action.shortLabel,
      targetLabel,
      rangeInches: Number(preview.legality.gap3D.toFixed(2)),
      subAttackIndex: subTotal > 1 ? subIdx : undefined,
      subAttackTotal: subTotal > 1 ? subTotal : undefined,
      actionPoolDesc: actionRoll.poolSummary,
      actionDice: actionRoll.allDice.length > 0 ? actionRoll.allDice : undefined,
      actionTotal: actionRoll.keptSum,
      actionOutcome: "FAIL",
      targets: [],
      activationEndedReason: finalRes.endsReason,
    };
    draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);

    const subTag = subTotal > 1 ? ` [${subIdx}/${subTotal}]` : "";
    const riskyEnded = Boolean(
      finalRes.endsReason && fin.endsAttackerActivationOnRiskyFail
    );
    const missFace =
      actionRoll.allDice.length > 0
        ? formatDiceRollBreakdown({
            allDice: actionRoll.allDice,
            poolDesc: actionRoll.poolSummary,
            total: actionRoll.keptSum,
            mode: "action",
          })
        : `${actionRoll.keptSum} on 2D6`;
    // M8B.4: `Time Slip` (Sultanate p. 13) on failed opponent Ranged/Melee Attack Success Roll
    let timeSlipPrompted = false;
    if (
      effectiveTargetUnit &&
      effectiveTargetUnit.profile.side !== attackerProfile.side &&
      !isUnitNonBlocking(draft.units[effectiveTargetUnit.profile.id], ruleset.statusFlags) &&
      unitHasTimeSlip(effectiveTargetUnit.profile, ruleset.catalog) &&
      actionRoll.allDice.length > 0 &&
      !input.autoDrainSteps
    ) {
      const tsFrame = buildTimeSlipInterruptFrame({
        frameId: makeId("int_timeslip", draft),
        dedupKey: `time_slip:${draft.turn}:${attackerId}:${effectiveTargetUnit.profile.id}:s${subIdx}:${draft.rngCursor ?? 0}`,
        assassinProfile: effectiveTargetUnit.profile,
        attackerProfile,
        weaponLabel: action.shortLabel,
      });
      if (pushInterruptFrame(draft, tsFrame)) {
        timeSlipPrompted = true;
      }
    }

    return {
      ok: true,
      state: draft,
      stage: finalRes.talismanPrompted || timeSlipPrompted ? "interrupt" : "done",
      toastMessage: finalRes.talismanPrompted
        ? `✨ ${action.shortLabel}${subTag}: Failed Risky Roll (${missFace}) — Talisman available to keep Activation!`
        : timeSlipPrompted
        ? `⏳ ${action.shortLabel}${subTag}: Missed (${missFace}) — [${effectiveTargetUnit!.profile.code}] Time Slip available!`
        : riskyEnded
        ? `⚠ ${action.shortLabel}${subTag}: Failed Risky Roll (${missFace} — ${finalRes.endsReason} — Activation ends)`
        : `${action.shortLabel}${subTag}: Missed (${missFace} — Activation continues)`,
      toastTone: finalRes.talismanPrompted ? "warn" : riskyEnded ? "error" : "warn",
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
      committedLogEntry: logEntry,
    };
  }

  // =========================================================================
  // Branch 4: Hit / Crit / Auto-Hit -> Collect Hit Targets -> Step 2 Check
  // =========================================================================
  const hitSlots: PreComputedCombatHitSlot[] = [];
  let blastOutcome: ResolvedBlastOutcome | null = null;
  const allUnits = listAllBoardUnits(draft);
  const liveAtkState = draft.units[attackerId]!;

  if (action.isGasCenserCloud) {
    for (const s of ["south", "north"] as const) {
      for (const hp of draft.rosters[s].profiles) {
        if (hp.id === attackerId) continue;
        const hs = draft.units[hp.id];
        if (!hs || isUnitNonBlocking(hs, ruleset.statusFlags)) continue;
        const g2 = measureBaseEdgeGap2D(
          { center: { x: liveAtkState.x, y: liveAtkState.y }, rot: liveAtkState.rot, base: attackerProfile.base },
          { center: { x: hs.x, y: hs.y }, rot: hs.rot, base: hp.base }
        ).gap2D;
        if (measureBaseEdgeGap3D(g2, liveAtkState.z, hs.z) <= 6.0 + 1e-4) {
          hitSlots.push({
            unitId: hp.id,
            isPrimaryCritEligible: false,
            getsDirectOrScatterBaseBonus: false,
            isFriendlySplash: hp.side === attackerProfile.side,
            isMeleeChainSplash: false,
          });
        }
      }
    }
  } else if (execBlastRadius > 0) {
    blastOutcome = resolveBlastAndScatterTargets({
      board: draft.board,
      terrain: draft.terrain,
      statusFlags: ruleset.statusFlags,
      losRules: ruleset.los,
      impassableTag: ruleset.movement.impassableTag,
      meleeRangeInches: ruleset.movement.meleeRangeInches,
      attackerSide: attackerProfile.side,
      attackerProfile,
      attackerState: liveAtkState,
      allUnits,
      blastRadiusInches: execBlastRadius,
      blastIgnoresLoS: action.isDemonicAuraGrenade,
      hasScatter: action.parsed.hasScatter,
      scatterAngleDeg: 0,
      successTarget: ruleset.dice.successTarget,
      actionOutcome: actionRoll.outcome,
      actionKeptSum: actionRoll.keptSum,
      primaryTargetUnit: effectiveTargetUnit,
      originalTargetPoint: preview.targetPoint,
    });
    for (const h of blastOutcome.hits) {
      hitSlots.push({
        unitId: h.unitId,
        isPrimaryCritEligible: h.isPrimaryTarget && actionRoll.isCrit,
        getsDirectOrScatterBaseBonus: h.getsDirectOrScatterBaseHitBonus,
        isFriendlySplash: h.isFriendlyToAttacker,
        isMeleeChainSplash: h.isMeleeChainSplash,
      });
    }
  } else if (effectiveTargetUnit || (action.isVomitus && preview.targetPoint)) {
    if (effectiveTargetUnit) {
      hitSlots.push({
        unitId: effectiveTargetUnit.profile.id,
        isPrimaryCritEligible: actionRoll.isCrit,
        getsDirectOrScatterBaseBonus: true,
        isFriendlySplash:
          effectiveTargetUnit.profile.side === attackerProfile.side,
        isMeleeChainSplash: false,
      });
    }
    if (action.isVomitus) {
      const aimX = effectiveTargetUnit ? effectiveTargetUnit.state.x : preview.targetPoint!.x;
      const aimY = effectiveTargetUnit ? effectiveTargetUnit.state.y : preview.targetPoint!.y;
      const dx = aimX - liveAtkState.x;
      const dy = aimY - liveAtkState.y;
      const aimLen = Math.hypot(dx, dy);
      if (aimLen > 1e-4) {
        const ux = dx / aimLen;
        const uy = dy / aimLen;
        const lineLen = Math.min(8.0, Math.max(aimLen, 0.1));
        const shooterTopZ =
          liveAtkState.z +
          getEffectiveSilhouetteHeight(
            attackerProfile,
            liveAtkState,
            ruleset.statusFlags
          );
        const seenVom = new Set(hitSlots.map((h) => h.unitId));
        for (const cand of allUnits) {
          if (cand.profile.id === attackerId || seenVom.has(cand.profile.id)) continue;
          if (isUnitNonBlocking(cand.state, ruleset.statusFlags)) continue;
          const relX = cand.state.x - liveAtkState.x;
          const relY = cand.state.y - liveAtkState.y;
          const proj = relX * ux + relY * uy;
          if (proj < -1e-4 || proj > lineLen + 1.5) continue;
          const clampedProj = Math.max(0, Math.min(lineLen, proj));
          const closestX = liveAtkState.x + ux * clampedProj;
          const closestY = liveAtkState.y + uy * clampedProj;
          const distToLine = Math.hypot(cand.state.x - closestX, cand.state.y - closestY);
          const { rx, ry } = getBaseRadiiInches(cand.profile.base);
          if (distToLine > Math.max(rx, ry) + 0.04) continue;
          const losToCand = computePointToPointLoS25D({
            pointA: { x: liveAtkState.x, y: liveAtkState.y, z: shooterTopZ - 0.05 },
            pointB: { x: cand.state.x, y: cand.state.y, z: cand.state.z + 0.2 },
            terrain: draft.terrain,
            infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          });
          if (losToCand === "BLOCKED") continue;
          seenVom.add(cand.profile.id);
          hitSlots.push({
            unitId: cand.profile.id,
            isPrimaryCritEligible: false,
            getsDirectOrScatterBaseBonus: false,
            isFriendlySplash: cand.profile.side === attackerProfile.side,
            isMeleeChainSplash: false,
          });
        }
      }
    }
  }

  // If 0 models were hit (e.g. BLAST onto empty ground with nobody in radius), finalize immediately!
  if (hitSlots.length === 0) {
    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset,
      fin,
      attackerSelfIncapacitated: false,
      bloodMagicCastSpent: false,
    });
    const logEntry: CombatLogEntry = {
      id: makeId("cbt", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      kind: action.actionMode,
      attackerId,
      attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
      weaponOrSpellLabel: action.shortLabel,
      targetLabel: preview.targetPoint
        ? `Point (${preview.targetPoint.x.toFixed(1)}", ${preview.targetPoint.y.toFixed(1)}")`
        : "Target",
      rangeInches: Number(preview.legality.gap3D.toFixed(2)),
      actionPoolDesc: actionRoll.poolSummary,
      actionDice: actionRoll.allDice.length > 0 ? actionRoll.allDice : undefined,
      actionTotal:
        actionRoll.outcome === "NO_ROLL" ? undefined : actionRoll.keptSum,
      actionOutcome: actionRoll.outcome,
      targets: [],
      activationEndedReason: finalRes.endsReason,
    };
    draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: `${action.shortLabel}: ${formatToastActionOutcome(actionRoll.outcome)} (0 models caught in area)`,
      toastTone: "info",
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
      committedLogEntry: logEntry,
    };
  }

  const badgeKind: PendingCombatPreInjuryPayload["step1BadgeKind"] =
    actionRoll.outcome === "CRITICAL"
      ? "crit"
      : actionRoll.outcome === "AUTO_SUCCESS" || actionRoll.outcome === "NO_ROLL"
      ? "auto_hit"
      : "hit";

  const diceStr =
    actionRoll.allDice.length > 0
      ? ` (${actionRoll.keptSum} on [${actionRoll.allDice
          .map((d) => (d.kept ? `${d.value}*` : `${d.value}`))
          .join(",")}])`
      : "";
  const summaryText =
    badgeKind === "crit"
      ? `⚡ CRIT${diceStr}`
      : badgeKind === "auto_hit"
      ? `✦ AUTO-HIT (${action.shortLabel})`
      : `🎯 HIT${diceStr}`;

  return enterOrDrainPreInjuryStep({
    draft,
    ruleset,
    action,
    fin,
    hitSlots,
    blastOutcome,
    step1BadgeKind: badgeKind,
    step1SummaryText: summaryText,
    step2Overrides: {
      useBloodMagic: toggles.useBloodMagic,
      bloodMagicSinDeductions: input.bloodMagicSinDeductions,
      bowOfLetheMode: toggles.bowOfLetheMode,
      useSurgicalStrike: toggles.useSurgicalStrike,
      useVileFerment: toggles.useVileFerment,
      perTargetModifiers: input.perTargetModifiers,
      perTargetDecisions: input.perTargetDecisions,
      manualInjuryDice: input.manualInjuryDice,
    },
    autoDrainSteps: input.autoDrainSteps,
    rng,
  });
}

function enterOrDrainPreInjuryStep(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  action: UnitCombatActionOption;
  fin: DeferredCombatFinalizationContext;
  hitSlots: PreComputedCombatHitSlot[];
  blastOutcome: ResolvedBlastOutcome | null;
  step1BadgeKind: PendingCombatPreInjuryPayload["step1BadgeKind"];
  step1SummaryText: string;
  botScatterVisual?: TransientBotScatterVisual | null;
  step2Overrides?: {
    useBloodMagic?: boolean;
    bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
    bowOfLetheMode?: "injury_dice" | "ignore_armour";
    useSurgicalStrike?: boolean;
    useVileFerment?: boolean;
    perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
    perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
    manualInjuryDice?: readonly number[] | null;
  };
  autoDrainSteps?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const { draft, ruleset, action, fin } = input;

  // Step 1.5a: Great Hunger `Cadre of Flesh` BLAST ordering (Matagot Hag resolves first)
  const orderedSlots: PreComputedCombatHitSlot[] = input.blastOutcome
    ? sortBlastHitUnitIdsForCadreOfFlesh(draft, ruleset.catalog, input.hitSlots)
    : [...input.hitSlots];

  // Step 1.5b: Unified Post-Hit / Pre-Injury Hit-Swaps (`Bodyguard`, `Meat Shield`, `Secrets of Takwin`, `Cadre of Flesh`)
  const isBlastAttack = Boolean(input.blastOutcome);
  const lowSourceId = action.sourceId.trim().toLowerCase();
  const isMultiModelAttack = Boolean(
    isBlastAttack ||
      action.isGasCenserCloud ||
      action.isVomitus ||
      lowSourceId === "eq_flamecannon" ||
      lowSourceId === "eq_martyrdomdevice" ||
      /flame\s*cannon/i.test(action.shortLabel)
  );
  const attackerProf = findUnitProfile(draft, fin.attackerId);
  // M8B.3b: `Petals of Blood Roses` (`Glorious Advance`, Pride p. 19) — BEFORE Hit-Swaps & Injury Rolls
  if (
    attackerProf &&
    !input.autoDrainSteps &&
    action.isRangedAttack &&
    isBlastAttack &&
    input.blastOutcome?.blastCenter &&
    !fin.petalsChecked
  ) {
    const petalsMatch = findEligiblePetalsOfBloodRosesBearer(
      draft,
      ruleset,
      orderedSlots.map((s) => s.unitId),
      attackerProf.side
    );
    if (petalsMatch) {
      const bearerProf = findUnitProfile(draft, petalsMatch.bearerId);
      if (bearerProf) {
        const protectedCodes = petalsMatch.protectedDemonicIds.map(
          (id) => `[${findUnitProfile(draft, id)?.code ?? id}]`
        );
        const frame = buildPetalsOfBloodRosesDecideFrame({
          frameId: makeId("int_petals", draft),
          dedupKey: `petals_blood_roses:${draft.turn}:${fin.attackerId}:${petalsMatch.bearerId}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
          defenderSide: petalsMatch.defenderSide,
          bearerProfile: bearerProf,
          attackerProfile: attackerProf,
          weaponLabel: action.shortLabel,
          blastRadiusInches: action.parsed.blastRadiusInches,
          protectedDemonicCodes: protectedCodes,
          payload: {
            contextKind: "combat_petals_of_blood_roses",
            fin,
            hitSlots: orderedSlots,
            blastOutcome: input.blastOutcome,
            step1BadgeKind: input.step1BadgeKind,
            step1SummaryText: input.step1SummaryText,
            botScatterVisual: input.botScatterVisual ?? null,
            step2Overrides: input.step2Overrides ?? null,
          },
        });
        if (pushInterruptFrame(draft, frame)) {
          return {
            ok: true,
            state: draft,
            stage: "interrupt",
            toastMessage: `🌹 Petals of Blood Roses ([${bearerProf.code}]): shift ${action.shortLabel} BLAST 1D6"?`,
            toastTone: "info",
            nextSubAttackRecommended: false,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            endedAttackerActivation: false,
            botScatterVisual: input.botScatterVisual ?? null,
          };
        }
      }
    }
    fin.petalsChecked = true;
  }

  if (attackerProf && !input.autoDrainSteps) {
    for (let i = 0; i < orderedSlots.length; i++) {
      const slot = orderedSlots[i];
      if (slot.hitSwapChecked) continue;
      const targetProf = findUnitProfile(draft, slot.unitId);
      const targetState = targetProf ? draft.units[targetProf.id] : undefined;
      if (!targetProf || !targetState || isUnitNonBlocking(targetState, ruleset.statusFlags)) {
        slot.hitSwapChecked = true;
        continue;
      }
      const candidates = collectHitSwapCandidates({
        state: draft,
        ruleset,
        targetUnitId: slot.unitId,
        isBlastAttack,
        isMultiModelAttack,
      });
      if (candidates.length > 0) {
        const frame = buildHitSwapInterruptFrame({
          frameId: makeId("int_swap", draft),
          dedupKey: `hit_swap:${draft.turn}:${fin.attackerId}:${slot.unitId}:idx${i}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
          attackerProfile: attackerProf,
          targetProfile: targetProf,
          weaponLabel: action.shortLabel,
          isCritical: slot.isPrimaryCritEligible,
          candidates,
          payload: {
            contextKind: "combat_hit_swap",
            slotIndex: i,
            fin,
            hitSlots: orderedSlots,
            blastOutcome: input.blastOutcome,
            step1BadgeKind: input.step1BadgeKind,
            step1SummaryText: input.step1SummaryText,
            botScatterVisual: input.botScatterVisual ?? null,
            step2Overrides: input.step2Overrides ?? null,
          },
        });
        if (pushInterruptFrame(draft, frame)) {
          return {
            ok: true,
            state: draft,
            stage: "interrupt",
            toastMessage: `🛡 [${targetProf.code}] hit by ${action.shortLabel} — ${candidates[0].ruleLabel} redirect available`,
            toastTone: "info",
            nextSubAttackRecommended: false,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            endedAttackerActivation: false,
            botScatterVisual: input.botScatterVisual ?? null,
          };
        }
      }
      slot.hitSwapChecked = true;
    }

    // M8B.3b: `Naamahrite Scourge` (`As the Tyrant Made Us`, Lust p. 27) — AFTER Hit-Swaps so final target.side chooses
    if (
      action.isNaamahriteScourge &&
      fin.toggles.naamahriteOpponentIgnoreArmour === undefined
    ) {
      for (let i = 0; i < orderedSlots.length; i++) {
        const slot = orderedSlots[i];
        if (fin.naamahriteDecisions && slot.unitId in fin.naamahriteDecisions) {
          continue;
        }
        const targetProf = findUnitProfile(draft, slot.unitId);
        const targetState = targetProf ? draft.units[targetProf.id] : undefined;
        if (
          !targetProf ||
          !targetState ||
          isUnitNonBlocking(targetState, ruleset.statusFlags)
        ) {
          continue;
        }
        const frame = buildNaamahriteScourgeInterruptFrame({
          frameId: makeId("int_naam", draft),
          dedupKey: `naamahrite_scourge:${draft.turn}:${fin.attackerId}:${targetProf.id}:idx${i}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
          attackerProfile: attackerProf,
          targetProfile: targetProf,
          payload: {
            contextKind: "combat_naamahrite_scourge",
            slotIndex: i,
            fin,
            hitSlots: orderedSlots,
            blastOutcome: input.blastOutcome,
            step1BadgeKind: input.step1BadgeKind,
            step1SummaryText: input.step1SummaryText,
            botScatterVisual: input.botScatterVisual ?? null,
            step2Overrides: input.step2Overrides ?? null,
          },
        });
        if (pushInterruptFrame(draft, frame)) {
          return {
            ok: true,
            state: draft,
            stage: "interrupt",
            toastMessage: `⚔ Naamahrite Scourge hit [${targetProf.code}] — awaiting As the Tyrant Made Us choice`,
            toastTone: "info",
            nextSubAttackRecommended: false,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            endedAttackerActivation: false,
            botScatterVisual: input.botScatterVisual ?? null,
          };
        }
      }
    }
  }

  const prePayload = buildPreInjuryEvaluation({
    draft,
    ruleset,
    action,
    fin,
    hitSlots: orderedSlots,
    blastOutcome: input.blastOutcome,
    step1BadgeKind: input.step1BadgeKind,
    step1SummaryText: input.step1SummaryText,
    manualInjuryDiceDefault: input.step2Overrides?.manualInjuryDice
      ? [...input.step2Overrides.manualInjuryDice]
      : null,
  });

  const hasHumanPreInjuryChoice =
    prePayload.humanAttackerHasChoice ||
    prePayload.humanDefenderUnitIds.length > 0;

  if (hasHumanPreInjuryChoice && !input.autoDrainSteps) {
    const awaitingSide: Side = prePayload.humanAttackerHasChoice
      ? fin.attackerSide
      : findUnitProfile(draft, prePayload.humanDefenderUnitIds[0])?.side ??
        oppositeSide(fin.attackerSide);
    draft.pendingReaction = {
      id: makeId("rx_preinj", draft),
      kind: "combat_pre_injury",
      awaitingSide,
      actorUnitId: fin.attackerId,
      targetUnitId: prePayload.hitSlots[0]?.unitId ?? fin.targetUnitId,
      payload: prePayload as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_pre_injury",
      toastMessage: input.botScatterVisual
        ? `${input.botScatterVisual.summary} — select pre-Injury modifiers`
        : `${input.step1SummaryText} — select pre-Injury modifiers`,
      toastTone: "info",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      botScatterVisual: input.botScatterVisual ?? null,
    };
  }

  return proceedFromPreInjuryToInjuryAndPostDamage({
    draft,
    ruleset,
    prePayload,
    action,
    step2Selection: input.step2Overrides ?? {},
    autoDrainSteps: input.autoDrainSteps,
    botScatterVisual: input.botScatterVisual ?? null,
    rng: input.rng,
  });
}

function finalizeScatterMiss(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  fin: DeferredCombatFinalizationContext;
  scatterDistance: number;
  originPoint: { x: number; y: number; z: number };
  botScatterVisual?: TransientBotScatterVisual | null;
  customToastPrefix?: string;
}): MultiStepCombatResult {
  const { draft, ruleset, fin, scatterDistance, originPoint } = input;
  const attackerProf = findUnitProfile(draft, fin.attackerId);
  const finalRes = finalizeDeferredCombatSubAttack({
    draft,
    ruleset,
    fin,
    attackerSelfIncapacitated: false,
    bloodMagicCastSpent: false,
  });

  const logEntry: CombatLogEntry = {
    id: makeId("cbt", draft),
    timestamp: Date.now(),
    turn: draft.turn,
    kind: fin.actionMode,
    attackerId: fin.attackerId,
    attackerLabel: attackerProf
      ? `[${attackerProf.code}] ${attackerProf.name}`
      : fin.attackerId,
    weaponOrSpellLabel: fin.shortLabel,
    targetLabel: fin.effectiveTargetUnitId
      ? `[${findUnitProfile(draft, fin.effectiveTargetUnitId)?.code ?? fin.effectiveTargetUnitId}]`
      : `Point (${originPoint.x.toFixed(1)}", ${originPoint.y.toFixed(1)}")`,
    rangeInches: Number(fin.rangeInches.toFixed(2)),
    actionPoolDesc: fin.actionPoolSummary,
    actionDice: fin.actionAllDice.length > 0 ? fin.actionAllDice : undefined,
    actionTotal: fin.actionKeptSum,
    actionOutcome: "FAIL",
    scatterInfo: {
      distanceInches: scatterDistance,
      angleDeg: 0,
      finalPoint: { x: originPoint.x, y: originPoint.y },
      blocked: true,
    },
    targets: [],
    activationEndedReason: finalRes.endsReason,
  };
  draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);

  const riskyEnded = Boolean(
    finalRes.endsReason && fin.endsAttackerActivationOnRiskyFail
  );

  return {
    ok: true,
    state: draft,
    stage: "done",
    toastMessage: `${
      input.customToastPrefix ??
      `${fin.shortLabel}: Scatter ${scatterDistance}" had 0 legal LoS points (Miss)`
    }${finalRes.endsReason ? ` — ${finalRes.endsReason} — Activation ends` : ""}`,
    toastTone: riskyEnded ? "error" : "warn",
    nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
    subAttackIndex: fin.subAttackIndex,
    subAttackTotal: fin.subAttackTotal,
    endedAttackerActivation: finalRes.endedAttackerActivation,
    botScatterVisual: input.botScatterVisual ?? null,
    committedLogEntry: logEntry,
  };
}

function proceedFromLandedScatter(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  action: UnitCombatActionOption;
  fin: DeferredCombatFinalizationContext;
  scatterDistance: number;
  candidate: EvaluatedScatterCandidate;
  botScatterVisual?: TransientBotScatterVisual | null;
  step2Overrides?: {
    useBloodMagic?: boolean;
    bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
    bowOfLetheMode?: "injury_dice" | "ignore_armour";
    useSurgicalStrike?: boolean;
    useVileFerment?: boolean;
    perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
    perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
    manualInjuryDice?: readonly number[] | null;
  };
  autoDrainSteps?: boolean;
  skipPostScatterTimeSlip?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const { draft, ruleset, action, fin, scatterDistance, candidate } = input;

  // M8B.4: `Time Slip` SCATTER ordering (Sultanate p. 13)
  if (
    !input.skipPostScatterTimeSlip &&
    !input.autoDrainSteps &&
    fin.effectiveTargetUnitId
  ) {
    const origTargetProf = findUnitProfile(draft, fin.effectiveTargetUnitId);
    const origTargetU = draft.units[fin.effectiveTargetUnitId];
    const atkProf = findUnitProfile(draft, fin.attackerId);
    if (
      origTargetProf &&
      origTargetU &&
      atkProf &&
      origTargetProf.side !== atkProf.side &&
      !isUnitNonBlocking(origTargetU, ruleset.statusFlags) &&
      unitHasTimeSlip(origTargetProf, ruleset.catalog)
    ) {
      const blastRadius = action.parsed.blastRadiusInches ?? 0;
      const tsScatterFrame = buildTimeSlipInterruptFrame({
        frameId: makeId("int_ts_scat", draft),
        dedupKey: `time_slip_scatter:${draft.turn}:${fin.attackerId}:${origTargetProf.id}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
        assassinProfile: origTargetProf,
        attackerProfile: atkProf,
        weaponLabel: fin.shortLabel,
        isPostScatter: true,
        payload: {
          contextKind: "combat_post_scatter_time_slip",
          fin,
          action,
          scatterDistance,
          landedPoint: candidate.point,
          angleDeg: candidate.angleDeg,
          blastRadiusInches: blastRadius,
          blastIgnoresLoS: Boolean(action.isDemonicAuraGrenade),
          botScatterVisual: input.botScatterVisual ?? null,
          step2Overrides: input.step2Overrides ?? null,
        },
      });
      if (pushInterruptFrame(draft, tsScatterFrame)) {
        return {
          ok: true,
          state: draft,
          stage: "interrupt",
          toastMessage: `⏳ Scattered ${scatterDistance}" to (${candidate.point.x.toFixed(
            1
          )}", ${candidate.point.y.toFixed(1)}") — [${origTargetProf.code}] Time Slip before BLAST hits!`,
          toastTone: "warn",
          nextSubAttackRecommended: false,
          subAttackIndex: fin.subAttackIndex,
          subAttackTotal: fin.subAttackTotal,
          endedAttackerActivation: false,
          botScatterVisual: input.botScatterVisual ?? null,
        };
      }
    }
  }

  const blastOutcome: ResolvedBlastOutcome = {
    blastOccurred: true,
    blastCenter: candidate.point,
    scatterApplied: true,
    scatterDistanceInches: scatterDistance,
    scatterAngleDeg: candidate.angleDeg,
    scatterBlockedOrOffBoard: false,
    scatterBlockReason: null,
    hits: candidate.hits,
  };

  if (candidate.hits.length === 0) {
    const attackerProf = findUnitProfile(draft, fin.attackerId);
    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset,
      fin,
      attackerSelfIncapacitated: false,
      bloodMagicCastSpent: false,
    });
    const logEntry: CombatLogEntry = {
      id: makeId("cbt", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      kind: fin.actionMode,
      attackerId: fin.attackerId,
      attackerLabel: attackerProf
        ? `[${attackerProf.code}] ${attackerProf.name}`
        : fin.attackerId,
      weaponOrSpellLabel: fin.shortLabel,
      targetLabel: `Scattered (${candidate.point.x.toFixed(1)}", ${candidate.point.y.toFixed(1)}")`,
      rangeInches: Number(fin.rangeInches.toFixed(2)),
      actionPoolDesc: fin.actionPoolSummary,
      actionDice: fin.actionAllDice.length > 0 ? fin.actionAllDice : undefined,
      actionTotal: fin.actionKeptSum,
      actionOutcome: "FAIL",
      scatterInfo: {
        distanceInches: scatterDistance,
        angleDeg: candidate.angleDeg,
        finalPoint: { x: candidate.point.x, y: candidate.point.y },
        blocked: false,
      },
      targets: [],
      activationEndedReason: finalRes.endsReason,
    };
    draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
    const riskyEnded = Boolean(
      finalRes.endsReason && fin.endsAttackerActivationOnRiskyFail
    );
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: `${
        input.botScatterVisual
          ? input.botScatterVisual.summary
          : `💥 Scattered ${scatterDistance}" to (${candidate.point.x.toFixed(
              1
            )}", ${candidate.point.y.toFixed(1)}") — 0 models hit`
      }${finalRes.endsReason ? ` (${finalRes.endsReason} — Activation ends)` : ""}`,
      toastTone: riskyEnded ? "error" : "warn",
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
      botScatterVisual: input.botScatterVisual ?? null,
      committedLogEntry: logEntry,
    };
  }

  const hitSlots: PreComputedCombatHitSlot[] = candidate.hits.map((h) => ({
    unitId: h.unitId,
    isPrimaryCritEligible: false,
    getsDirectOrScatterBaseBonus: h.getsDirectOrScatterBaseHitBonus,
    isFriendlySplash: h.isFriendlyToAttacker,
    isMeleeChainSplash: h.isMeleeChainSplash,
  }));

  return enterOrDrainPreInjuryStep({
    draft,
    ruleset,
    action,
    fin,
    hitSlots,
    blastOutcome,
    step1BadgeKind: "scatter",
    step1SummaryText: `💥 SCATTER ${scatterDistance}" → (${candidate.point.x.toFixed(
      1
    )}", ${candidate.point.y.toFixed(1)}")`,
    botScatterVisual: input.botScatterVisual ?? null,
    step2Overrides: input.step2Overrides,
    autoDrainSteps: input.autoDrainSteps,
    rng: input.rng,
  });
}

/* ============================================================================
 * Public Step 1B Resolver: `resolveMultiStepCombatScatter`
 * ========================================================================== */

export function resolveMultiStepCombatScatter(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  reactionId?: string;
  mode: "point" | "auto_pick" | "no_legal_miss";
  angleDeg?: number;
  autoDrainSteps?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const pending = getPendingCombatScatter(input.state);
  if (!pending) {
    return {
      ok: false,
      reason: "No pending combat scatter reaction.",
      state: input.state,
      stage: "done",
      toastMessage: "No pending combat scatter reaction.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
    };
  }
  if (input.reactionId && pending.reactionId !== input.reactionId) {
    return {
      ok: false,
      reason: "Scatter reaction ID mismatch.",
      state: input.state,
      stage: "combat_scatter",
      toastMessage: "Scatter reaction ID mismatch.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: pending.payload.finalization.subAttackIndex,
      subAttackTotal: pending.payload.finalization.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  const draft = structuredClone(input.state);
  const p = pending.payload;
  const fin = p.finalization;
  const action = collectActionFromState(draft, input.ruleset, fin);
  if (!action) {
    return {
      ok: false,
      reason: "Scatter source weapon/spell no longer available.",
      state: input.state,
      stage: "combat_scatter",
      toastMessage: "Scatter source weapon/spell no longer available.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  const ring = evaluateScatterRing({
    state: draft,
    ruleset: input.ruleset,
    attackerSide: fin.attackerSide,
    originPoint: p.originPoint,
    originalTargetUnitId: p.originalTargetUnitId,
    distanceInches: p.scatterDistanceInches,
    blastRadiusInches: p.blastRadiusInches,
    blastIgnoresLoS: p.blastIgnoresLoS,
  });

  if (input.mode === "no_legal_miss") {
    if (ring.hasAnyLegalAngle) {
      return {
        ok: false,
        reason:
          "Cannot declare Scatter Miss: at least 1 legal LoS point exists on the scatter ring.",
        state: input.state,
        stage: "combat_scatter",
        toastMessage:
          "Legal LoS angles exist on the scatter ring — click a green arc or Auto-Pick.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }
    return finalizeScatterMiss({
      draft,
      ruleset: input.ruleset,
      fin,
      scatterDistance: p.scatterDistanceInches,
      originPoint: p.originPoint,
    });
  }

  let chosen: EvaluatedScatterCandidate | null = null;
  if (input.mode === "auto_pick") {
    chosen = pickOpponentOptimalScatterCandidate({
      ring,
      state: draft,
      ruleset: input.ruleset,
      opposingSide: pending.awaitingSide,
      isBurningInferno3Sin: p.isBurningInferno3Sin,
    });
    if (!chosen) {
      return finalizeScatterMiss({
        draft,
        ruleset: input.ruleset,
        fin,
        scatterDistance: p.scatterDistanceInches,
        originPoint: p.originPoint,
      });
    }
  } else {
    const angle = typeof input.angleDeg === "number" ? input.angleDeg : 0;
    const check = validateScatterCandidatePoint({
      state: draft,
      ruleset: input.ruleset,
      attackerSide: fin.attackerSide,
      originPoint: p.originPoint,
      originalTargetUnitId: p.originalTargetUnitId,
      distanceInches: p.scatterDistanceInches,
      angleDeg: angle,
      blastRadiusInches: p.blastRadiusInches,
      blastIgnoresLoS: p.blastIgnoresLoS,
    });
    if (!check.legal) {
      return {
        ok: false,
        reason: check.reason ?? "Illegal scatter direction.",
        state: input.state,
        stage: "combat_scatter",
        toastMessage: check.reason ?? "Illegal scatter direction.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }
    chosen = check;
  }

  draft.pendingReaction = null;
  return proceedFromLandedScatter({
    draft,
    ruleset: input.ruleset,
    action,
    fin,
    scatterDistance: p.scatterDistanceInches,
    candidate: chosen,
    autoDrainSteps: input.autoDrainSteps,
    rng: input.rng,
  });
}

/* ============================================================================
 * Public Step 2 Resolver: `resolveMultiStepCombatPreInjury`
 * ========================================================================== */

export function resolveMultiStepCombatPreInjury(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  reactionId?: string;
  useBloodMagic?: boolean;
  bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
  useBestialSkinCloakInjury?: boolean;
  bowOfLetheMode?: "injury_dice" | "ignore_armour";
  useSurgicalStrike?: boolean;
  useVileFerment?: boolean;
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
  manualInjuryDice?: readonly number[] | null;
  autoDrainSteps?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const pending = getPendingCombatPreInjury(input.state);
  if (!pending) {
    return {
      ok: false,
      reason: "No pending pre-Injury reaction.",
      state: input.state,
      stage: "done",
      toastMessage: "No pending pre-Injury reaction.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
    };
  }
  if (input.reactionId && pending.reactionId !== input.reactionId) {
    return {
      ok: false,
      reason: "Pre-Injury reaction ID mismatch.",
      state: input.state,
      stage: "combat_pre_injury",
      toastMessage: "Pre-Injury reaction ID mismatch.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: pending.payload.finalization.subAttackIndex,
      subAttackTotal: pending.payload.finalization.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  const draft = structuredClone(input.state);
  draft.pendingReaction = null;
  const action = collectActionFromState(
    draft,
    input.ruleset,
    pending.payload.finalization
  );
  if (!action) {
    return {
      ok: false,
      reason: "Attack action no longer available for Injury resolution.",
      state: input.state,
      stage: "combat_pre_injury",
      toastMessage: "Attack action no longer available.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: pending.payload.finalization.subAttackIndex,
      subAttackTotal: pending.payload.finalization.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  return proceedFromPreInjuryToInjuryAndPostDamage({
    draft,
    ruleset: input.ruleset,
    prePayload: pending.payload,
    action,
    step2Selection: {
      useBloodMagic: input.useBloodMagic,
      bloodMagicSinDeductions: input.bloodMagicSinDeductions,
      useBestialSkinCloakInjury: input.useBestialSkinCloakInjury,
      bowOfLetheMode: input.bowOfLetheMode,
      useSurgicalStrike: input.useSurgicalStrike,
      useVileFerment: input.useVileFerment,
      perTargetModifiers: input.perTargetModifiers,
      perTargetDecisions: input.perTargetDecisions,
      manualInjuryDice: input.manualInjuryDice,
    },
    autoDrainSteps: input.autoDrainSteps,
    rng: input.rng,
  });
}

/* ============================================================================
 * Public Step 2B Resolver: `resolveMultiStepCombatLedgeFall` (Rulebook pp. 20, 22-23, 78)
 * ========================================================================== */

function findSafeLedgeLandingSpot(
  draft: MatchState,
  ruleset: RulesetConstants,
  victimProfile: UnitProfile,
  victimRot: number,
  rawPos: Point2D,
  landingZ: number,
  opts?: {
    upperZ?: number;
    requireBelowUpperZ?: boolean;
    outwardDir?: Point2D;
    fallbackPos?: { x: number; y: number; z: number };
  }
): { x: number; y: number; z: number } {
  const victimState = draft.units[victimProfile.id];
  const blockers = listAllBoardUnits(draft)
    .filter(
      (u) =>
        u.profile.id !== victimProfile.id &&
        !isUnitNonBlocking(u.state, ruleset.statusFlags)
    )
    .map((u) => ({
      id: u.profile.id,
      side: u.profile.side,
      center: { x: u.state.x, y: u.state.y },
      rot: u.state.rot,
      base: u.profile.base,
      z: u.state.z,
      effHeight: getEffectiveSilhouetteHeight(
        u.profile,
        u.state,
        ruleset.statusFlags
      ),
    }));
  const effHeight = victimState
    ? getEffectiveSilhouetteHeight(
        victimProfile,
        victimState,
        ruleset.statusFlags
      )
    : victimProfile.silhouetteHeight;

  return resolveSafeLedgeOrDisplacementLanding({
    preferredPos: rawPos,
    preferredZ: landingZ,
    rot: victimRot,
    base: victimProfile.base,
    effHeight,
    terrain: draft.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: draft.board,
    upperZ: opts?.upperZ ?? victimState?.z,
    requireBelowUpperZ: opts?.requireBelowUpperZ ?? true,
    outwardDir: opts?.outwardDir,
    fallbackPos:
      opts?.fallbackPos ??
      (victimState
        ? { x: victimState.x, y: victimState.y, z: victimState.z }
        : undefined),
  });
}

export function resolveMultiStepCombatLedgeFall(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  reactionId?: string;
  blessingSpent?: number;
  bloodSpentByOpponent?: number;
  infectionSpentByOpponent?: number;
  useBlackHeart?: boolean;
  usePieceOfSilver?: boolean;
  sinDeductionsOverride?: readonly { unitId: string; amount: number }[];
  manualActionDice?: readonly number[] | null;
  manualFallInjuryDice?: readonly number[] | null;
  autoDrainSteps?: boolean;
  _forcedSaveRoll?: ResolvedCombatActionRoll;
  _skipEyeOfGod?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const pending = getPendingCombatLedgeFall(input.state);
  if (!pending) {
    return {
      ok: false,
      reason: "No pending Ledge-Fall reaction.",
      state: input.state,
      stage: "done",
      toastMessage: "No pending Ledge-Fall reaction.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
    };
  }
  if (input.reactionId && pending.reactionId !== input.reactionId) {
    return {
      ok: false,
      reason: "Ledge-Fall reaction ID mismatch.",
      state: input.state,
      stage: "combat_ledge_fall",
      toastMessage: "Ledge-Fall reaction ID mismatch.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: pending.payload.finalization.subAttackIndex,
      subAttackTotal: pending.payload.finalization.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  const draft = structuredClone(input.state);
  const p = structuredClone(pending.payload);
  const fin = p.finalization;
  const chk = p.checks.shift()!;
  const victimProf = findUnitProfile(draft, chk.unitId);
  const victimState = draft.units[chk.unitId];

  if (!victimProf || !victimState) {
    draft.pendingReaction = null;
    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset: input.ruleset,
      fin,
      attackerSelfIncapacitated: p.attackerSelfIncapacitated,
      bloodMagicCastSpent: p.bloodMagicCastSpent,
      extraAppliedTriggerKeys: p.extraAppliedTriggerKeys,
    });
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: `${fin.shortLabel}: Ledge check target no longer on battlefield.`,
      toastTone: "info",
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
    };
  }

  const rng =
    input.rng ??
    nextDeterministicMatchRng(draft, `ms_ledge_${chk.unitId}_s${fin.subAttackIndex}`);

  // 1. Pre-Down 2D6 Success Roll (Rulebook p. 23: BEFORE model is taken Down -> 0 -1D Down penalty;
  //    ONLY markers currently on the model prior to the Down transition can be spent!)
  const stuntMods = evaluateUnitStuntModifiers(
    draft,
    input.ruleset,
    chk.unitId,
    "ledge_knockdown",
    {
      overrideIsDown: false,
      blessingSpent: input.blessingSpent,
      bloodSpentByOpponent: input.bloodSpentByOpponent,
      infectionSpentByOpponent: input.infectionSpentByOpponent,
      useBlackHeart: input.useBlackHeart,
      sinDeductionsOverride: input.sinDeductionsOverride,
    }
  );

  if (stuntMods.actualBlessingSpent > 0) {
    adjustDraftMarker(draft, input.ruleset, chk.unitId, "blessing", -stuntMods.actualBlessingSpent);
  }
  if (stuntMods.actualBloodSpent > 0) {
    adjustDraftMarker(draft, input.ruleset, chk.unitId, "blood", -stuntMods.actualBloodSpent);
  }
  if (stuntMods.actualInfectionSpent > 0) {
    adjustDraftMarker(draft, input.ruleset, chk.unitId, "infection", -stuntMods.actualInfectionSpent);
  }
  if (stuntMods.blackHeartApplied) {
    spendGoeticSpellCost({
      draft,
      ruleset: input.ruleset,
      casterId: chk.unitId,
      spellId: "up_goetic_greed_blackheart",
      donorDeductions:
        stuntMods.sinDeductions.length > 0 ? stuntMods.sinDeductions : undefined,
    });
  }

  let silverUsedOnLedgeSave = false;
  if (!input._forcedSaveRoll && input.usePieceOfSilver) {
    silverUsedOnLedgeSave = consumeSilverDieForSide(
      draft,
      input.ruleset,
      victimProf.side
    );
  }

  const saveRoll =
    input._forcedSaveRoll ??
    resolveCombatActionRoll({
      rulesetDice: input.ruleset.dice,
      rollKind: "2d6",
      diceMod: stuntMods.diceMod,
      isRisky: false,
      canCrit: true,
      manualActionDice: input.manualActionDice,
      fixedActionDieValues: silverUsedOnLedgeSave ? [6] : undefined,
      rng,
    });

  if (saveRoll.allDice.length > 0 && !input._forcedSaveRoll) {
    const saveLog: RollLogEntry = {
      id: makeId("roll_ledge", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `[${victimProf.code}] Ledge Fall Check (${chk.ledge.gapToLedgeInches.toFixed(2)}" to edge)`,
      diceMod: stuntMods.diceMod,
      armourMod: 0,
      flatMod: 0,
      allDice: saveRoll.allDice,
      ...(silverUsedOnLedgeSave ? { fixedDieValues: [6] } : {}),
      keptSum: saveRoll.keptSum,
      total: saveRoll.keptSum,
      outcome:
        saveRoll.outcome === "CRITICAL"
          ? "CRITICAL"
          : saveRoll.outcome === "SUCCESS"
          ? "SUCCESS"
          : "FAIL",
      outcomeLabel: saveRoll.outcome,
    };
    draft.rollLog = [saveLog, ...draft.rollLog].slice(0, 30);
  }

  // Observer `Eye of God` on failed Ledge Fall 2D6 Success Roll
  const ledgeRollTxId = `ledge_save:${draft.turn}:${chk.unitId}:${pending.reactionId}`;
  if (
    !input._skipEyeOfGod &&
    !input._forcedSaveRoll &&
    saveRoll.outcome === "FAIL" &&
    canOfferEyeOfGodReroll(draft, victimProf, ledgeRollTxId, input.ruleset.catalog) &&
    !input.autoDrainSteps
  ) {
    p.checks.unshift(chk);
    draft.pendingReaction = {
      ...pending,
      id: pending.reactionId,
      kind: "combat_ledge_fall",
      awaitingSide: victimProf.side,
      actorUnitId: fin.attackerId,
      targetUnitId: chk.unitId,
      payload: p as unknown as Record<string, unknown>,
    };
    const eyeFrame = buildEyeOfGodInterruptFrame({
      frameId: makeId("int_eog_ledge", draft),
      rollTxId: ledgeRollTxId,
      observerProfile: victimProf,
      rollLabel: "Ledge Fall Check",
      failedTotal: saveRoll.keptSum,
      poolSummary: saveRoll.poolSummary,
      payload: {
        contextKind: "combat_ledge_eye_of_god",
        reactionId: pending.reactionId,
        diceMod: stuntMods.diceMod,
        failedSaveRoll: saveRoll,
        manualFallInjuryDice: input.manualFallInjuryDice
          ? [...input.manualFallInjuryDice]
          : null,
      },
    });
    if (pushInterruptFrame(draft, eyeFrame)) {
      return {
        ok: true,
        state: draft,
        stage: "interrupt",
        toastMessage: `👁 [${victimProf.code}] failed Ledge Check (${saveRoll.keptSum}) — Eye of God re-roll available`,
        toastTone: "warn",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }
  }

  const saveFaceStr =
    saveRoll.allDice.length > 0
      ? formatDiceRollBreakdown({
          allDice: saveRoll.allDice,
          fixedDieValues: silverUsedOnLedgeSave ? [6] : undefined,
          poolDesc: saveRoll.poolSummary,
          total: saveRoll.keptSum,
          mode: "action",
        })
      : `${saveRoll.keptSum}`;

  const logEntry =
    draft.combatLog?.find((e) => e.id === p.combatLogEntryId) ?? null;
  const targetLog =
    logEntry?.targets.find((t) => t.unitId === chk.unitId) ?? null;

  const endVictimActivationIfActive = (): void => {
    const act = draft.activeActivation;
    if (!act || act.unitId !== chk.unitId) return;
    const vu = draft.units[chk.unitId];
    if (vu) {
      vu.flags = vu.flags.filter((f) => f !== "deferred");
      if (!vu.flags.includes("activated")) vu.flags.push("activated");
    }
    draft.activeActivation = null;
    draft.jointActivation = null;
  };

  let stepToast = "";
  let stepTone: MultiStepCombatResult["toastTone"] = "info";
  const emittedDeltas: UnitCombatStateDelta[] = [];

  if (saveRoll.isHit) {
    // 7+ Success: Holds the ledge, placed Down at upper position
    const delta: UnitCombatStateDelta = {
      unitId: chk.unitId,
      markerDeltas: { ...chk.pendingDownMarkerDeltas },
      addFlags: [...chk.pendingAddFlags],
      removeFlags: [...chk.pendingRemoveFlags],
    };
    applyDraftUnitDelta(draft, input.ruleset, delta);
    emittedDeltas.push(delta);
    endVictimActivationIfActive();

    if (targetLog) {
      targetLog.ledgeCheck = {
        rolledDice: saveRoll.allDice,
        total: saveRoll.keptSum,
        passed: true,
      };
      targetLog.notes.push(
        `Ledge Check PASSED (${saveFaceStr}) — [${victimProf.code}] holds edge & is placed Down.`
      );
    }
    stepToast = `✓ LEDGE HELD: [${victimProf.code}] passed Ledge Check (${saveFaceStr}) — placed Down on upper ledge`;
    stepTone = "success";
  } else {
    // 2-6 Failure (Rulebook pp. 20, 22-23, 78):
    // 1) Displace victim off nearest ledge onto standable surface below (0 Free Strikes)
    const relocated = findSafeLedgeLandingSpot(
      draft,
      input.ruleset,
      victimProf,
      victimState.rot,
      chk.ledge.fallLandingPos,
      chk.ledge.fallLandingZ,
      {
        upperZ: victimState.z,
        requireBelowUpperZ: true,
        outwardDir: chk.ledge.outwardNormal,
        fallbackPos: { x: victimState.x, y: victimState.y, z: victimState.z },
      }
    );
    const dropInches = roundCoord(Math.max(0, victimState.z - relocated.z));

    // 2) Place victim Down (applying pending Down markers & flags, e.g. tough_spent)
    const fallPlaceDelta: UnitCombatStateDelta = {
      unitId: chk.unitId,
      markerDeltas: { ...chk.pendingDownMarkerDeltas },
      addFlags: [...chk.pendingAddFlags],
      removeFlags: [...chk.pendingRemoveFlags],
      movedTo: relocated,
    };
    applyDraftUnitDelta(draft, input.ruleset, fallPlaceDelta);
    emittedDeltas.push(fallPlaceDelta);
    endVictimActivationIfActive();

    // 3) If drop >= 3.0" and not FLYING/Levitate, immediately roll Falling Injury while Down
    let fallInjuryDice: RollLogEntry["allDice"] | undefined;
    let fallInjuryTotal: number | undefined;
    let fallOutcomeLabel =
      dropInches < input.ruleset.movement.fallMinDropInches - 1e-6
        ? `No Fall Injury Roll (<${input.ruleset.movement.fallMinDropInches}")`
        : stuntMods.immuneToFallInjury
        ? "FLYING (No Fall Injury Roll)"
        : "No Fall Injury Roll";
    let fallCausedOoA = false;
    let fallFaceStr = "";

    if (
      dropInches >= input.ruleset.movement.fallMinDropInches - 1e-6 &&
      !stuntMods.immuneToFallInjury
    ) {
      const fallRes = executeV1FallingInjury(
        draft,
        input.ruleset,
        chk.unitId,
        {
          fallLandingPos: { x: relocated.x, y: relocated.y },
          fallLandingZ: relocated.z,
          dropInches,
        },
        {
          manualInjuryDice: input.manualFallInjuryDice,
          overrideAlreadyDown: true,
          rng,
        }
      );
      if (fallRes) {
        const injDelta: UnitCombatStateDelta = {
          unitId: chk.unitId,
          markerDeltas: { ...fallRes.markerDeltas },
          addFlags: [...fallRes.addFlags],
          removeFlags: [...fallRes.removeFlags],
        };
        applyDraftUnitDelta(draft, input.ruleset, injDelta);
        emittedDeltas.push(injDelta);
        if (fallRes.rollLogEntries.length > 0) {
          draft.rollLog = [...fallRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
        }
        if (fallRes.injuryResult) {
          fallInjuryDice =
            fallRes.injuryResult.allDice.length > 0
              ? fallRes.injuryResult.allDice
              : undefined;
          fallInjuryTotal =
            fallRes.injuryResult.allDice.length > 0
              ? fallRes.injuryResult.total
              : undefined;
          fallOutcomeLabel = fallRes.injuryResult.outcomeLabel;
          fallCausedOoA = Boolean(fallRes.injuryResult.appliesOoaFlag);
          if (fallInjuryDice && fallInjuryDice.length > 0) {
            fallFaceStr = formatDiceRollBreakdown({
              allDice: fallInjuryDice,
              netDiceDiff: fallRes.injuryResult.totalInjuryDiceMod,
              poolDesc: fallRes.injuryResult.poolSummary,
              total: fallRes.injuryResult.total,
              mode: "injury",
            });
          }
        }
        if (targetLog && fallRes.notes.length > 0) {
          targetLog.notes.push(...fallRes.notes);
        }
      }
    }

    // 4) Deed Telemetry (Rulebook p. 78): Fall OoA sets fallCausedOoA=true, directAttackOoA=false
    if (targetLog) {
      targetLog.ledgeCheck = {
        rolledDice: saveRoll.allDice,
        total: saveRoll.keptSum,
        passed: false,
        dropInches,
        ...(fallInjuryDice ? { fallInjuryDice } : {}),
        ...(typeof fallInjuryTotal === "number" ? { fallInjuryTotal } : {}),
        fallOutcomeLabel,
        relocatedTo: relocated,
      };
      if (fallCausedOoA) {
        targetLog.outcome = "OUT_OF_ACTION";
        targetLog.outcomeLabel = "Out of Action (Ledge Fall)";
        targetLog.fallCausedOoA = true;
        targetLog.directAttackOoA = false;
      }
      targetLog.notes.push(
        `Ledge Check FAILED (${saveFaceStr}) — [${victimProf.code}] fell −${dropInches.toFixed(
          1
        )}" to Z ${relocated.z.toFixed(1)}" → ${fallOutcomeLabel}${
          fallFaceStr ? ` (${fallFaceStr})` : ""
        }.`
      );
    }

    stepToast = `⚠ LEDGE FALL: [${victimProf.code}] failed (${saveFaceStr}) → fell −${dropInches.toFixed(
      1
    )}" → ${fallOutcomeLabel}${fallFaceStr ? ` (${fallFaceStr})` : ""}`;
    stepTone = fallCausedOoA ? "error" : "warn";
  }

  // If attacker self-incapacitated via ledge check
  const attackerIncapNow =
    p.attackerSelfIncapacitated ||
    (chk.unitId === fin.attackerId &&
      Boolean(
        draft.units[fin.attackerId]?.flags.includes("down") ||
          draft.units[fin.attackerId]?.flags.includes("ooa")
      ));
  p.attackerSelfIncapacitated = attackerIncapNow;

  // Remaining ledge checks?
  if (p.checks.length > 0) {
    const nextChk = p.checks[0];
    draft.pendingReaction = {
      id: pending.reactionId,
      kind: "combat_ledge_fall",
      awaitingSide: nextChk.side,
      actorUnitId: fin.attackerId,
      targetUnitId: nextChk.unitId,
      payload: p as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_ledge_fall",
      toastMessage: `${stepToast} — next Ledge Check: [${nextChk.code}]`,
      toastTone: stepTone,
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      committedLogEntry: logEntry,
    };
  }

  // Deferred Step 3 post-damage choices?
  if (p.deferredPostDamage && !input.autoDrainSteps) {
    const postPayload: PendingCombatPostDamagePayload = {
      finalization: fin,
      combatLogEntryId: p.combatLogEntryId,
      ...p.deferredPostDamage,
      injurySummaryText: p.injurySummaryText,
      attackerSelfIncapacitated: p.attackerSelfIncapacitated,
      bloodMagicCastSpent: p.bloodMagicCastSpent,
      extraAppliedTriggerKeys: p.extraAppliedTriggerKeys,
    };
    draft.pendingReaction = {
      id: makeId("rx_post", draft),
      kind: "combat_post_damage",
      awaitingSide: fin.attackerSide,
      actorUnitId: fin.attackerId,
      targetUnitId: fin.effectiveTargetUnitId ?? chk.unitId,
      payload: postPayload as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_post_damage",
      toastMessage: `${stepToast} — choose post-damage effect`,
      toastTone: stepTone,
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      committedLogEntry: logEntry,
    };
  }

  // Finalize sub-attack
  const finalRes = finalizeDeferredCombatSubAttack({
    draft,
    ruleset: input.ruleset,
    fin,
    attackerSelfIncapacitated: p.attackerSelfIncapacitated,
    bloodMagicCastSpent: p.bloodMagicCastSpent,
    extraAppliedTriggerKeys: p.extraAppliedTriggerKeys,
    hitTargetIds: logEntry?.targets.map((t) => t.unitId) ?? [],
    bloodPlacedTargetIds: p.bloodPlacedTargetIds,
  });

  if (logEntry && finalRes.endsReason) {
    logEntry.activationEndedReason = finalRes.endsReason;
  }

  return {
    ok: true,
    state: draft,
    stage: "done",
    toastMessage: `${stepToast}${
      finalRes.endsReason ? ` (${finalRes.endsReason} — Activation ends)` : ""
    }`,
    toastTone: stepTone,
    nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
    subAttackIndex: fin.subAttackIndex,
    subAttackTotal: fin.subAttackTotal,
    endedAttackerActivation: finalRes.endedAttackerActivation,
    committedLogEntry: logEntry,
    committedPlan: {
      legal: true,
      illegalReason: null,
      actionRoll: null,
      meleeRedirect: null,
      blastOutcome: null,
      targetInjuries: [],
      unitDeltas: emittedDeltas,
      endsAttackerActivationReason: finalRes.endsReason,
      marksReloadEndAfterSequence: false,
      setsCharmOfAcediaPending: false,
      consumesCharmOfAcedia: false,
      consumesTaediumRisky: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
      combatLogEntry: logEntry ?? {
        id: p.combatLogEntryId,
        timestamp: Date.now(),
        turn: draft.turn,
        kind: fin.actionMode,
        attackerId: fin.attackerId,
        attackerLabel: fin.attackerId,
        weaponOrSpellLabel: fin.shortLabel,
        targetLabel: chk.code,
        targets: [],
      },
      rollLogEntries: [],
    },
  };
}

/* ============================================================================
 * Public Step 3 Resolver: `resolveMultiStepCombatPostDamage`
 * ========================================================================== */

export function resolveMultiStepCombatPostDamage(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  reactionId?: string;
  parasiteHostChoice?: "remove_blood" | "remove_infection" | "keep";
  visceraSelfSacrificeCount?: number;
  knightlyCodeChoice?: KnightlyCodePostDamageChoice;
  blessedMillstoneChoice?: "drop" | "keep";
}): MultiStepCombatResult {
  const pending = getPendingCombatPostDamage(input.state);
  if (!pending) {
    return {
      ok: false,
      reason: "No pending post-damage reaction.",
      state: input.state,
      stage: "done",
      toastMessage: "No pending post-damage reaction.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
    };
  }
  if (input.reactionId && pending.reactionId !== input.reactionId) {
    return {
      ok: false,
      reason: "Post-damage reaction ID mismatch.",
      state: input.state,
      stage: "combat_post_damage",
      toastMessage: "Post-damage reaction ID mismatch.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: pending.payload.finalization.subAttackIndex,
      subAttackTotal: pending.payload.finalization.subAttackTotal,
      endedAttackerActivation: false,
    };
  }

  const draft = structuredClone(input.state);
  const p = structuredClone(pending.payload);
  const fin = p.finalization;
  const notes: string[] = [];

  const hasExplicitChoice =
    input.parasiteHostChoice !== undefined ||
    input.visceraSelfSacrificeCount !== undefined ||
    input.knightlyCodeChoice !== undefined ||
    input.blessedMillstoneChoice !== undefined;

  if (p.parasiteHostEligible && (input.parasiteHostChoice !== undefined || !hasExplicitChoice)) {
    const choice = input.parasiteHostChoice ?? "keep";
    if (choice === "remove_blood" && p.parasiteCanRemoveBlood) {
      adjustDraftMarker(draft, input.ruleset, fin.attackerId, "blood", -1);
      notes.push("Parasite Host: −1 Blood on attacker");
    } else if (choice === "remove_infection" && p.parasiteCanRemoveInfection) {
      adjustDraftMarker(draft, input.ruleset, fin.attackerId, "infection", -1);
      notes.push("Parasite Host: −1 Infection on attacker");
    } else {
      notes.push("Parasite Host: kept markers");
    }
    p.parasiteHostEligible = false;
  }

  if (
    p.visceraSelfSacrificeEligible &&
    p.visceraTargetUnitId &&
    (input.visceraSelfSacrificeCount !== undefined || !hasExplicitChoice)
  ) {
    const rawPump = Math.round(input.visceraSelfSacrificeCount ?? 0);
    const pump = Math.max(0, Math.min(p.visceraMaxPump, rawPump));
    if (pump > 0) {
      adjustDraftMarker(draft, input.ruleset, fin.attackerId, "blood", pump);
      adjustDraftMarker(
        draft,
        input.ruleset,
        p.visceraTargetUnitId,
        "infection",
        pump
      );
      notes.push(
        `Self Sacrifice (Viscera Cannon): +${pump} Blood on shooter → +${pump} Infection on target`
      );
    } else {
      notes.push("Self Sacrifice (Viscera Cannon): skipped (0 Blood pumped)");
    }
    p.visceraSelfSacrificeEligible = false;
  }

  if (
    p.blessedMillstoneEligible &&
    (input.blessedMillstoneChoice !== undefined || !hasExplicitChoice)
  ) {
    const choice = input.blessedMillstoneChoice ?? "drop";
    const atkProf = findUnitProfile(draft, fin.attackerId);
    const atkU = draft.units[fin.attackerId];
    const baseMove = atkProf
      ? resolveEffectiveUnitMoveCharacteristic(
          atkProf,
          input.ruleset.catalog,
          draft
        ).effectiveMoveCharacteristicInches
      : 6;
    if (choice === "drop" && atkU) {
      if (!atkU.flags.includes("millstone_freed")) {
        atkU.flags.push("millstone_freed");
      }
      // Immediately resync activeActivation move/dash allowances so Move ring, ActivationBar,
      // and move_unit validation immediately jump from (Base - 1)" to (Base + 1)".
      const act = draft.activeActivation;
      if (act && atkProf) {
        const isDownLocked =
          act.downDecision === "pending" ||
          act.downDecision === "stay_down" ||
          atkU.flags.includes("down");
        if (act.unitId === fin.attackerId) {
          if (act.movementSlot === "charge" && act.chargeBonusRoll !== null) {
            act.moveAllowanceInches = computeChargeMoveAllowance(
              atkProf,
              input.ruleset,
              act.stoodUpFromDown,
              act.chargeBonusRoll,
              isDownLocked,
              draft
            );
          } else {
            act.moveAllowanceInches = computeStandardMoveAllowance(
              atkProf,
              act.stoodUpFromDown,
              isDownLocked,
              input.ruleset.catalog,
              draft,
              input.ruleset
            );
          }
          act.dashAllowanceInches = computeDashMoveAllowance(
            atkProf,
            input.ruleset,
            act.stoodUpFromDown,
            draft.rosters[atkProf.side].faction,
            isDownLocked,
            draft
          );
        } else if (
          act.fireteamPartnerId === fin.attackerId &&
          act.fireteamPartnerSnapshot
        ) {
          act.fireteamPartnerSnapshot.moveAllowanceInches =
            computeStandardMoveAllowance(
              atkProf,
              act.fireteamPartnerSnapshot.stoodUpFromDown,
              atkU.flags.includes("down"),
              input.ruleset.catalog,
              draft,
              input.ruleset
            );
          act.fireteamPartnerSnapshot.dashAllowanceInches =
            computeDashMoveAllowance(
              atkProf,
              input.ruleset,
              act.fireteamPartnerSnapshot.stoodUpFromDown,
              draft.rosters[atkProf.side].faction,
              atkU.flags.includes("down"),
              draft
            );
        }
      }
      notes.push(
        `Weighted with Sin (Blessed Millstone): [${
          atkProf?.code ?? fin.attackerId
        }] dropped Millstone (Move ${baseMove - 1}" → ${
          baseMove + 1
        }" • Lose extra +1 InjD vs Down)`
      );
    } else {
      notes.push(
        `Weighted with Sin (Blessed Millstone): [${
          atkProf?.code ?? fin.attackerId
        }] kept Millstone (Stay ${
          baseMove - 1
        }" Move • Keep extra +1 InjD vs Down)`
      );
    }
    p.blessedMillstoneEligible = false;
  }

  if (
    p.knightlyCodeEligible &&
    (input.knightlyCodeChoice !== undefined || !hasExplicitChoice)
  ) {
    const choice = input.knightlyCodeChoice ?? { kind: "skip" };
    const atkProf = findUnitProfile(draft, fin.attackerId);
    if (choice.kind === "blessing" && p.knightlyCodeCanGainSelfBlessing) {
      adjustDraftMarker(draft, input.ruleset, fin.attackerId, "blessing", 1);
      notes.push(
        `Knightly Code: slain ELITE → +1 Blessing on [${atkProf?.code ?? fin.attackerId}]`
      );
    } else if (choice.kind === "heal_blood") {
      const targetAlly = (p.knightlyCodeWoundedAllies ?? []).find(
        (a) => a.unitId === choice.targetUnitId
      );
      if (targetAlly) {
        adjustDraftMarker(draft, input.ruleset, targetAlly.unitId, "blood", -1);
        notes.push(`Knightly Code: −1 Blood from [${targetAlly.code}]`);
      } else {
        notes.push("Knightly Code: skipped");
      }
    } else {
      notes.push("Knightly Code: skipped");
    }
    p.knightlyCodeEligible = false;
  }

  const logEntry = draft.combatLog?.find((e) => e.id === p.combatLogEntryId) ?? null;
  if (logEntry && notes.length > 0 && logEntry.targets[0]) {
    logEntry.targets[0].notes.push(...notes);
  }

  // Sequential drain: if another Step 3 kill/post-damage hook still awaits resolution,
  // stay in `combat_post_damage` before running deferred finalization (`RELOAD`, Risky end, multi-swing).
  const hasRemainingStep3 = Boolean(
    p.parasiteHostEligible ||
      p.visceraSelfSacrificeEligible ||
      p.blessedMillstoneEligible ||
      p.knightlyCodeEligible
  );
  if (hasRemainingStep3) {
    draft.pendingReaction = {
      id: pending.reactionId,
      kind: "combat_post_damage",
      awaitingSide: pending.awaitingSide,
      actorUnitId: fin.attackerId,
      targetUnitId: draft.pendingReaction?.targetUnitId ?? null,
      payload: p as unknown as Record<string, unknown>,
    };
    return {
      ok: true,
      state: draft,
      stage: "combat_post_damage",
      toastMessage: `${fin.shortLabel}: ${notes.join(" • ")} — choose next post-damage effect`,
      toastTone: "info",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: false,
      committedLogEntry: logEntry,
    };
  }

  const finalRes = finalizeDeferredCombatSubAttack({
    draft,
    ruleset: input.ruleset,
    fin,
    attackerSelfIncapacitated: p.attackerSelfIncapacitated,
    bloodMagicCastSpent: p.bloodMagicCastSpent,
    extraAppliedTriggerKeys: p.extraAppliedTriggerKeys,
    hitTargetIds: logEntry?.targets.map((t) => t.unitId) ?? [],
    bloodPlacedTargetIds: p.bloodPlacedTargetIds,
  });

  if (logEntry && finalRes.endsReason) {
    logEntry.activationEndedReason = finalRes.endsReason;
  }

  return {
    ok: true,
    state: draft,
    stage: "done",
    toastMessage: `${fin.shortLabel}: ${
      notes.length > 0 ? notes.join(" • ") : p.injurySummaryText
    }${finalRes.endsReason ? ` (${finalRes.endsReason} — Activation ends)` : ""}`,
    toastTone: "success",
    nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
    subAttackIndex: fin.subAttackIndex,
    subAttackTotal: fin.subAttackTotal,
    endedAttackerActivation: finalRes.endedAttackerActivation,
    committedLogEntry: logEntry,
  };
}

/* ============================================================================
 * Public Combat Interrupt Resolver (`M8B.1`)
 * Handles `black_grail_shield`, `combat_step1_eye_of_god`, `combat_ledge_eye_of_god`,
 * `combat_hit_swap` (all 4 Hit-Swaps + BLAST Cadre of Flesh Hag-first sequencing),
 * and `combat_talisman` (`Blessed Icon` / `Unholy Trinket`).
 * ========================================================================== */

export function isCombatOwnedInterruptFrame(
  frame: Pick<import("../../../engine/types").EngineInterruptFrame, "payload"> | null | undefined
): boolean {
  const ctx = frame?.payload?.contextKind;
  return (
    ctx === "black_grail_shield" ||
    ctx === "combat_step1_eye_of_god" ||
    ctx === "combat_ledge_eye_of_god" ||
    ctx === "combat_petals_of_blood_roses" ||
    ctx === "combat_post_scatter_time_slip" ||
    ctx === "combat_hit_swap" ||
    ctx === "combat_naamahrite_scourge" ||
    ctx === "combat_talisman"
  );
}

export function resolveCombatInterruptFrame(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frameId: string;
  optionId: string;
  blessingSpent?: number;
  bloodSpent?: number;
  infectionSpent?: number;
  usePieceOfSilver?: boolean;
  shiftPoint?: { x: number; y: number; z?: number } | null;
  manualDice?: readonly number[] | null;
  autoDrainSteps?: boolean;
  rng?: () => number;
}): MultiStepCombatResult {
  const top = peekInterruptFrame(input.state);
  if (!top || top.frameId !== input.frameId) {
    return {
      ok: false,
      reason: "No matching combat interrupt frame on top of stack.",
      state: input.state,
      stage: "done",
      toastMessage: "Interrupt frame mismatch.",
      toastTone: "error",
      nextSubAttackRecommended: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      endedAttackerActivation: false,
    };
  }

  const draft = structuredClone(input.state);
  const payload = structuredClone(top.payload ?? {}) as Record<string, unknown>;
  const ctxKind = String(payload.contextKind ?? "");
  const rng =
    input.rng ?? nextDeterministicMatchRng(draft, `int_cbt_${top.frameId}`);

  // -------------------------------------------------------------------------
  // 1. `Black Grail Shield` (`Power of the Black Grail`, Black Grail p. 8)
  // -------------------------------------------------------------------------
  if (ctxKind === "black_grail_shield") {
    popInterruptFrame(draft, { recordDedup: true });
    const attackerId = String(payload.attackerId ?? "");
    const effectiveTargetUnitId = String(payload.effectiveTargetUnitId ?? "");
    const defenderProf = findUnitProfile(draft, effectiveTargetUnitId);
    const defenderState = draft.units[effectiveTargetUnitId];
    const attackerProf = findUnitProfile(draft, attackerId);
    const subIdx = Number(payload.subAttackIndex ?? 1);
    const subTotal = Number(payload.subAttackTotal ?? 1);
    const toggles = (payload.toggles ?? {}) as CombatAttackToggles;
    const actionKey = String(payload.actionKey ?? "");
    const actionMode = String(payload.actionMode ?? "shoot") as UnitCombatActionOption["actionMode"];
    const meleeRedirect = (payload.meleeRedirect ?? null) as ExecutedCombatSubAttackPlan["meleeRedirect"];
    const action = extractUnitCombatActions(draft, input.ruleset, attackerId, {
      freeStrikeOnly: actionMode === "free_strike",
      ignoreActivationLocks: true,
      activeSequenceActionKey: actionKey,
    }).find((a) => a.actionKey === actionKey);

    if (!defenderProf || !defenderState || !attackerProf || !action) {
      return {
        ok: false,
        reason: "Black Grail Shield units or weapon no longer available.",
        state: input.state,
        stage: "done",
        toastMessage: "Black Grail Shield target unavailable.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }

    // Defender's Success Roll: includes -1D when Down (p. 23) + shell_shocked + marker spends + Piece of Silver.
    // Guard #1: Failing this out-of-activation defender roll NEVER ends the active attacker's Activation (p. 13)!
    const defenderIsDown = defenderState.flags.includes("down");
    const blessSpent = Math.max(
      0,
      Math.min(defenderState.markers.blessing ?? 0, Math.round(input.blessingSpent ?? 0))
    );
    const oppPools = getOpponentSpendableSuccessRollPools({
      state: draft,
      profile: defenderProf,
      uState: defenderState,
      catalog: input.ruleset.catalog,
    });
    const oppSpend = resolveOpponentSuccessRollMarkerSpend({
      pools: oppPools,
      requestedBlood: input.bloodSpent,
      requestedInfection: input.infectionSpent,
      oppHasOverindulgence: sideHasOverindulgence(
        draft,
        input.ruleset.catalog,
        oppositeSide(defenderProf.side)
      ),
    });
    if (blessSpent > 0) {
      adjustDraftMarker(draft, input.ruleset, defenderProf.id, "blessing", -blessSpent);
    }
    if (oppSpend.bloodSpent > 0) {
      adjustDraftMarker(draft, input.ruleset, defenderProf.id, "blood", -oppSpend.bloodSpent);
    }
    if (oppSpend.infectionSpent > 0) {
      adjustDraftMarker(draft, input.ruleset, defenderProf.id, "infection", -oppSpend.infectionSpent);
    }

    const shieldDiceMod =
      (defenderIsDown ? -1 : 0) +
      (defenderState.flags.includes("shell_shocked") ? -1 : 0) +
      blessSpent -
      oppSpend.bloodSpent -
      oppSpend.infectionSpent;

    let usedSilver = false;
    if (input.usePieceOfSilver) {
      usedSilver = consumeSilverDieForSide(draft, input.ruleset, defenderProf.side);
    }

    const shieldRoll = resolveCombatActionRoll({
      rulesetDice: input.ruleset.dice,
      rollKind: "2d6",
      diceMod: shieldDiceMod,
      isRisky: false, // Out-of-activation defender roll NEVER ends attacker's activation
      canCrit: true,
      manualActionDice: input.manualDice,
      fixedActionDieValues: usedSilver ? [6] : undefined,
      rng,
    });

    const shieldRollLog: RollLogEntry = {
      id: makeId("roll_bgs", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `[${defenderProf.code}] Black Grail Shield`,
      diceMod: shieldDiceMod,
      armourMod: 0,
      flatMod: 0,
      allDice: shieldRoll.allDice,
      ...(usedSilver ? { fixedDieValues: [6] } : {}),
      keptSum: shieldRoll.keptSum,
      total: shieldRoll.keptSum,
      outcome:
        shieldRoll.outcome === "CRITICAL"
          ? "CRITICAL"
          : shieldRoll.outcome === "SUCCESS"
          ? "SUCCESS"
          : "FAIL",
      outcomeLabel: shieldRoll.outcome,
    };
    draft.rollLog = [shieldRollLog, ...draft.rollLog].slice(0, 30);

    const shieldFace = formatDiceRollBreakdown({
      allDice: shieldRoll.allDice,
      fixedDieValues: usedSilver ? [6] : undefined,
      poolDesc: shieldRoll.poolSummary,
      total: shieldRoll.keptSum,
      mode: "action",
    });

    if (shieldRoll.outcome === "CRITICAL") {
      // 12+: Ranged Attack is automatically a Failure (no Step 1 roll, no Scatter!)
      const finAutoMiss: DeferredCombatFinalizationContext = {
        attackerId,
        attackerSide: attackerProf.side,
        actionKey: action.actionKey,
        actionMode: action.actionMode,
        weaponSlotKey: action.slotKey,
        sourceId: action.sourceId,
        shortLabel: action.shortLabel,
        isAssaultWeapon: action.parsed.hasAssault,
        isHeavyWeapon: action.parsed.hasHeavy,
        isMeleeAttack: false,
        isRangedAttack: true,
        isSubmachineGun: Boolean(action.isSubmachineGun),
        isSubmachineGunSecondBurst:
          Boolean(action.isSubmachineGun) &&
          Boolean(draft.activeActivation?.shootUsed) &&
          subIdx === 1,
        isTenderiserMaul: false,
        isTrampleAction: false,
        prevFightUsedBeforeTrample: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        targetUnitId: (payload.targetUnitId as string | null) ?? null,
        extraTargetUnitIds: (payload.extraTargetUnitIds as string[]) ?? [],
        targetPoint: (payload.targetPoint as { x: number; y: number; z: number } | null) ?? null,
        toggles,
        useUnholyTrinketOnFail: Boolean(payload.useUnholyTrinketOnFail),
        hasReload: Boolean(
          action.parsed.hasReload ||
            (action.canExcruciate && toggles.useExcruciate) ||
            (action.canPuntGunOvercharge && toggles.usePuntGunOvercharge) ||
            (action.canAutocannonFullAuto && toggles.useAutocannonFullAuto)
        ),
        puntGunOverchargeExecuted: Boolean(
          action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
        ),
        consumesCharmOfAcedia: false,
        consumesTaediumRisky: false,
        consumesDivingChargeBonus: false,
        usedDivingCharge: false,
        usedLongRangeModifier: false,
        usedDefendedObstacle: false,
        wasRiskyRoll: false,
        marksOmniaDevorandaMeleeDown: false,
        appliedActivationTriggerKeys: [],
        endsAttackerActivationOnRiskyFail: false,
        actionOutcome: "FAIL",
        actionKeptSum: 0,
        actionAllDice: [],
        actionPoolSummary: "Blocked by Black Grail Shield Critical (12+)",
        meleeRedirect,
        effectiveTargetUnitId,
        rangeInches: 0,
      };
      const finalRes = finalizeDeferredCombatSubAttack({
        draft,
        ruleset: input.ruleset,
        fin: finAutoMiss,
        attackerSelfIncapacitated: false,
        bloodMagicCastSpent: false,
      });
      const logEntry: CombatLogEntry = {
        id: makeId("cbt", draft),
        timestamp: Date.now(),
        turn: draft.turn,
        kind: action.actionMode,
        attackerId,
        attackerLabel: `[${attackerProf.code}] ${attackerProf.name}`,
        weaponOrSpellLabel: action.shortLabel,
        targetLabel: `[${defenderProf.code}] ${defenderProf.name}`,
        subAttackIndex: subTotal > 1 ? subIdx : undefined,
        subAttackTotal: subTotal > 1 ? subTotal : undefined,
        actionPoolDesc: "Black Grail Shield Critical (12+) — Auto-Miss",
        actionOutcome: "FAIL",
        isRangedAttack: true,
        targets: [],
        activationEndedReason: finalRes.endsReason,
      };
      draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
      return {
        ok: true,
        state: draft,
        stage: "done",
        toastMessage: `🛡 [${defenderProf.code}] Black Grail Shield CRITICAL (${shieldFace}) — [${attackerProf.code}] ${action.shortLabel} automatically missed!`,
        toastTone: "success",
        nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: finalRes.endedAttackerActivation,
        committedLogEntry: logEntry,
      };
    }

    const shieldPenalty = shieldRoll.outcome === "SUCCESS" ? -2 : 0;
    const resumed = startMultiStepCombatSubAttack({
      state: draft,
      ruleset: input.ruleset,
      attackerId,
      action,
      targetUnitId: (payload.targetUnitId as string | null) ?? null,
      extraTargetUnitIds: (payload.extraTargetUnitIds as string[]) ?? [],
      targetPoint: (payload.targetPoint as { x: number; y: number; z: number } | null) ?? null,
      toggles: {
        ...toggles,
        blackGrailShieldResolved: true,
        blackGrailShieldPenalty: shieldPenalty,
      },
      perTargetModifiers: (payload.perTargetModifiers as Record<string, PerTargetInjuryModifiers> | null) ?? undefined,
      perTargetDecisions: (payload.perTargetDecisions as Record<string, PerTargetInjuryDecision> | null) ?? undefined,
      manualActionDice: (payload.manualActionDice as number[] | null) ?? null,
      manualInjuryDice: (payload.manualInjuryDice as number[] | null) ?? null,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      useUnholyTrinketOnFail: Boolean(payload.useUnholyTrinketOnFail),
      autoDrainSteps: input.autoDrainSteps,
      _resumeStep1: {
        skipPreRollCosts: true,
        effectiveTargetUnitId,
        meleeRedirect,
      },
      rng,
    });
    const shieldPrefix =
      shieldPenalty < 0
        ? `🛡 Black Grail Shield (${shieldFace} → -2D) • `
        : `🛡 Black Grail Shield Failed (${shieldFace}) • `;
    return {
      ...resumed,
      toastMessage: `${shieldPrefix}${resumed.toastMessage}`,
    };
  }

  // -------------------------------------------------------------------------
  // 2. `Observer` `Eye of God` on Combat Step 1 (`ab_eyeofgod`, Mercenaries p. 10)
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_step1_eye_of_god") {
    popInterruptFrame(draft, { recordDedup: true });
    const attackerId = String(payload.attackerId ?? "");
    const attackerProf = findUnitProfile(draft, attackerId);
    const attackerState = draft.units[attackerId];
    const actionKey = String(payload.actionKey ?? "");
    const actionMode = String(payload.actionMode ?? "shoot") as UnitCombatActionOption["actionMode"];
    const toggles = (payload.toggles ?? {}) as CombatAttackToggles;
    const subIdx = Number(payload.subAttackIndex ?? 1);
    const subTotal = Number(payload.subAttackTotal ?? 1);
    const meleeRedirect = (payload.meleeRedirect ?? null) as ExecutedCombatSubAttackPlan["meleeRedirect"];
    const effectiveTargetUnitId = (payload.effectiveTargetUnitId as string | null) ?? null;
    const failedActionRoll = payload.failedActionRoll as ResolvedCombatActionRoll;
    const action = extractUnitCombatActions(draft, input.ruleset, attackerId, {
      freeStrikeOnly: actionMode === "free_strike",
      ignoreActivationLocks: true,
      activeSequenceActionKey: actionKey,
    }).find((a) => a.actionKey === actionKey);

    if (!attackerProf || !attackerState || !action) {
      return {
        ok: false,
        reason: "Observer or combat action unavailable for Eye of God.",
        state: input.state,
        stage: "done",
        toastMessage: "Eye of God context unavailable.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: false,
      };
    }

    if (input.optionId !== "reroll_eye_of_god") {
      return startMultiStepCombatSubAttack({
        state: draft,
        ruleset: input.ruleset,
        attackerId,
        action,
        targetUnitId: (payload.targetUnitId as string | null) ?? null,
        extraTargetUnitIds: (payload.extraTargetUnitIds as string[]) ?? [],
        targetPoint: (payload.targetPoint as { x: number; y: number; z: number } | null) ?? null,
        toggles,
        perTargetModifiers: (payload.perTargetModifiers as Record<string, PerTargetInjuryModifiers> | null) ?? undefined,
        perTargetDecisions: (payload.perTargetDecisions as Record<string, PerTargetInjuryDecision> | null) ?? undefined,
        manualInjuryDice: (payload.manualInjuryDice as number[] | null) ?? null,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        useUnholyTrinketOnFail: Boolean(payload.useUnholyTrinketOnFail),
        autoDrainSteps: input.autoDrainSteps,
        _resumeStep1: {
          skipPreRollCosts: true,
          effectiveTargetUnitId,
          meleeRedirect,
          forcedActionRoll: failedActionRoll,
          skipEyeOfGod: true,
        },
        rng,
      });
    }

    // Re-roll full xD6 pool
    const diceMod = Number(payload.effectiveActionDiceMod ?? 0);
    const critThreshold = Number(payload.critThreshold ?? input.ruleset.dice.critTarget);
    const isRisky = Boolean(payload.isRisky);
    const hasFumble = Boolean(payload.hasFumble);
    const reroll = resolveCombatActionRoll({
      rulesetDice: input.ruleset.dice,
      rollKind: "2d6",
      diceMod,
      critTargetOverride: critThreshold,
      canCrit: true,
      hasFumble,
      isRisky,
      manualActionDice: input.manualDice,
      rng,
    });
    const triggeredOne = didEyeOfGodRerollTriggerOne(reroll.allDice);
    const rerollFace = formatDiceRollBreakdown({
      allDice: reroll.allDice,
      poolDesc: reroll.poolSummary,
      total: reroll.keptSum,
      mode: "action",
    });

    const rerollLog: RollLogEntry = {
      id: makeId("roll_eog", draft),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `[${attackerProf.code}] Eye of God Re-roll (${action.shortLabel})`,
      diceMod,
      armourMod: 0,
      flatMod: 0,
      allDice: reroll.allDice,
      keptSum: reroll.keptSum,
      total: reroll.keptSum,
      outcome: triggeredOne
        ? "FAIL"
        : reroll.outcome === "CRITICAL"
        ? "CRITICAL"
        : reroll.outcome === "SUCCESS"
        ? "SUCCESS"
        : "FAIL",
      outcomeLabel: triggeredOne ? "Eye of God (1 → Down!)" : reroll.outcome,
    };
    draft.rollLog = [rerollLog, ...draft.rollLog].slice(0, 30);

    if (triggeredOne) {
      // Strict All-Dice 1 Rule: Force Failure, +1 Blood + Down (with Ledge Fall check if <=1.0" of ledge), End Activation immediately!
      const wasStanding = !attackerState.flags.includes("down");
      const ledge = wasStanding
        ? detectLedgeDropOffProximity({
            unitPos: {
              x: attackerState.x,
              y: attackerState.y,
              z: attackerState.z,
              rot: attackerState.rot,
            },
            base: attackerProf.base,
            effHeight: getEffectiveSilhouetteHeight(
              attackerProf,
              attackerState,
              input.ruleset.statusFlags
            ),
            terrain: draft.terrain,
            movementRules: input.ruleset.movement,
            board: draft.board,
          })
        : null;
      const finDown: DeferredCombatFinalizationContext = {
        attackerId,
        attackerSide: attackerProf.side,
        actionKey: action.actionKey,
        actionMode: action.actionMode,
        weaponSlotKey: action.slotKey,
        sourceId: action.sourceId,
        shortLabel: action.shortLabel,
        isAssaultWeapon: action.parsed.hasAssault,
        isHeavyWeapon: action.parsed.hasHeavy,
        isMeleeAttack: action.isMeleeAttack,
        isRangedAttack: action.isRangedAttack,
        isSubmachineGun: Boolean(action.isSubmachineGun),
        isSubmachineGunSecondBurst: false,
        isTenderiserMaul: false,
        isTrampleAction: Boolean(action.isTrampleAction),
        prevFightUsedBeforeTrample: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        targetUnitId: (payload.targetUnitId as string | null) ?? null,
        extraTargetUnitIds: (payload.extraTargetUnitIds as string[]) ?? [],
        targetPoint: (payload.targetPoint as { x: number; y: number; z: number } | null) ?? null,
        toggles,
        hasReload: false,
        puntGunOverchargeExecuted: false,
        consumesCharmOfAcedia: false,
        consumesTaediumRisky: false,
        consumesDivingChargeBonus: false,
        usedDivingCharge: false,
        usedLongRangeModifier: false,
        usedDefendedObstacle: false,
        wasRiskyRoll: isRisky,
        marksOmniaDevorandaMeleeDown: false,
        appliedActivationTriggerKeys: [],
        endsAttackerActivationOnRiskyFail: false,
        actionOutcome: "FAIL",
        actionKeptSum: reroll.keptSum,
        actionAllDice: reroll.allDice,
        actionPoolSummary: reroll.poolSummary,
        meleeRedirect,
        effectiveTargetUnitId,
        rangeInches: 0,
      };
      const logEntry: CombatLogEntry = {
        id: makeId("cbt", draft),
        timestamp: Date.now(),
        turn: draft.turn,
        kind: action.actionMode,
        attackerId,
        attackerLabel: `[${attackerProf.code}] ${attackerProf.name}`,
        weaponOrSpellLabel: action.shortLabel,
        targetLabel: effectiveTargetUnitId
          ? `[${findUnitProfile(draft, effectiveTargetUnitId)?.code ?? effectiveTargetUnitId}]`
          : "Target",
        actionPoolDesc: `${reroll.poolSummary} (Eye of God rolled 1)`,
        actionDice: reroll.allDice,
        actionTotal: reroll.keptSum,
        actionOutcome: "FAIL",
        targets: [],
        activationEndedReason: "Eye of God rolled 1 — Observer taken Down",
      };
      draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);

      const bloodDelta: Record<string, number> = {};
      const addFlags: string[] = ["down"];
      if (
        unitHasActiveSacrificialLamb(attackerProf, attackerState, input.ruleset.catalog)
      ) {
        addFlags.push("sacrificial_lamb_spent");
      } else {
        bloodDelta.blood = 1;
      }

      if (ledge && ledge.withinThreshold && !input.autoDrainSteps) {
        const ledgePayload: PendingCombatLedgeFallPayload = {
          finalization: finDown,
          combatLogEntryId: logEntry.id,
          checks: [
            {
              unitId: attackerId,
              code: attackerProf.code,
              name: attackerProf.name,
              side: attackerProf.side,
              ledge,
              pendingDownMarkerDeltas: bloodDelta,
              pendingAddFlags: addFlags,
              pendingRemoveFlags: [],
              wasActiveUnit: draft.activeActivation?.unitId === attackerId,
            },
          ],
          injurySummaryText: `Eye of God rolled 1 (${rerollFace}) — [${attackerProf.code}] taken Down near ledge!`,
          attackerSelfIncapacitated: true,
          bloodMagicCastSpent: false,
          extraAppliedTriggerKeys: [],
        };
        draft.pendingReaction = {
          id: makeId("rx_ledge_eog", draft),
          kind: "combat_ledge_fall",
          awaitingSide: attackerProf.side,
          actorUnitId: attackerId,
          targetUnitId: attackerId,
          payload: ledgePayload as unknown as Record<string, unknown>,
        };
        return {
          ok: true,
          state: draft,
          stage: "combat_ledge_fall",
          toastMessage: `👁 [${attackerProf.code}] Eye of God rolled a 1 (${rerollFace}) — Ledge Fall Check before going Down!`,
          toastTone: "error",
          nextSubAttackRecommended: false,
          subAttackIndex: subIdx,
          subAttackTotal: subTotal,
          endedAttackerActivation: false,
          committedLogEntry: logEntry,
        };
      }

      applyDraftUnitDelta(draft, input.ruleset, {
        unitId: attackerId,
        markerDeltas: bloodDelta,
        addFlags,
        removeFlags: [],
      });
      const finalRes = finalizeDeferredCombatSubAttack({
        draft,
        ruleset: input.ruleset,
        fin: finDown,
        attackerSelfIncapacitated: true,
        bloodMagicCastSpent: false,
        skipTalismanPrompt: true,
      });
      return {
        ok: true,
        state: draft,
        stage: "done",
        toastMessage: `👁 [${attackerProf.code}] Eye of God rolled a 1 (${rerollFace}) — Failure, +1 Blood, Down, Activation ended!`,
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        endedAttackerActivation: finalRes.endedAttackerActivation,
        committedLogEntry: logEntry,
      };
    }

    // Clean re-roll (no 1 in pool): continue Step 1 with the re-rolled outcome
    const resumed = startMultiStepCombatSubAttack({
      state: draft,
      ruleset: input.ruleset,
      attackerId,
      action,
      targetUnitId: (payload.targetUnitId as string | null) ?? null,
      extraTargetUnitIds: (payload.extraTargetUnitIds as string[]) ?? [],
      targetPoint: (payload.targetPoint as { x: number; y: number; z: number } | null) ?? null,
      toggles,
      perTargetModifiers: (payload.perTargetModifiers as Record<string, PerTargetInjuryModifiers> | null) ?? undefined,
      perTargetDecisions: (payload.perTargetDecisions as Record<string, PerTargetInjuryDecision> | null) ?? undefined,
      manualInjuryDice: (payload.manualInjuryDice as number[] | null) ?? null,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      useUnholyTrinketOnFail: Boolean(payload.useUnholyTrinketOnFail),
      autoDrainSteps: input.autoDrainSteps,
      _resumeStep1: {
        skipPreRollCosts: true,
        effectiveTargetUnitId,
        meleeRedirect,
        forcedActionRoll: reroll,
        skipEyeOfGod: true,
      },
      rng,
    });
    return {
      ...resumed,
      toastMessage: `👁 Eye of God (${rerollFace}) • ${resumed.toastMessage}`,
    };
  }

  // -------------------------------------------------------------------------
  // 3. `Observer` `Eye of God` on Ledge Fall 2D6 Check
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_ledge_eye_of_god") {
    popInterruptFrame(draft, { recordDedup: true });
    const reactionId = String(payload.reactionId ?? "");
    const failedSaveRoll = payload.failedSaveRoll as ResolvedCombatActionRoll;
    const manualFallInjuryDice = (payload.manualFallInjuryDice as number[] | null) ?? null;

    if (input.optionId !== "reroll_eye_of_god") {
      return resolveMultiStepCombatLedgeFall({
        state: draft,
        ruleset: input.ruleset,
        reactionId,
        manualFallInjuryDice,
        autoDrainSteps: input.autoDrainSteps,
        _forcedSaveRoll: failedSaveRoll,
        _skipEyeOfGod: true,
        rng,
      });
    }

    const diceMod = Number(payload.diceMod ?? 0);
    const reroll = resolveCombatActionRoll({
      rulesetDice: input.ruleset.dice,
      rollKind: "2d6",
      diceMod,
      isRisky: false,
      canCrit: true,
      manualActionDice: input.manualDice,
      rng,
    });
    const triggeredOne = didEyeOfGodRerollTriggerOne(reroll.allDice);
    const effectiveSave: ResolvedCombatActionRoll = triggeredOne
      ? { ...reroll, outcome: "FAIL", isHit: false, isCrit: false }
      : reroll;

    const res = resolveMultiStepCombatLedgeFall({
      state: draft,
      ruleset: input.ruleset,
      reactionId,
      manualFallInjuryDice,
      autoDrainSteps: input.autoDrainSteps,
      _forcedSaveRoll: effectiveSave,
      _skipEyeOfGod: true,
      rng,
    });
    return {
      ...res,
      toastMessage: `👁 Eye of God Ledge Re-roll${triggeredOne ? " (rolled 1 → Fail!)" : ""} • ${res.toastMessage}`,
    };
  }

  // -------------------------------------------------------------------------
  // 4. All 4 Post-Hit / Pre-Injury Hit-Swaps (`Bodyguard`, `Meat Shield`,
  //    `Secrets of Takwin`, `Cadre of Flesh` + BLAST Hag-first ordering)
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_hit_swap") {
    popInterruptFrame(draft, { recordDedup: true });
    const slotIndex = Number(payload.slotIndex ?? 0);
    const fin = payload.fin as DeferredCombatFinalizationContext;
    const hitSlots = (payload.hitSlots as PreComputedCombatHitSlot[]).map((s) => ({
      ...s,
    }));
    const blastOutcome = (payload.blastOutcome as ResolvedBlastOutcome | null) ?? null;
    const step1BadgeKind = payload.step1BadgeKind as PendingCombatPreInjuryPayload["step1BadgeKind"];
    const step1SummaryText = String(payload.step1SummaryText ?? "");
    const botScatterVisual = (payload.botScatterVisual as TransientBotScatterVisual | null) ?? null;
    const step2Overrides = (payload.step2Overrides as Record<string, unknown> | null) ?? undefined;
    const candidates = (payload.candidates as HitSwapCandidate[]) ?? [];

    const action = collectActionFromState(draft, input.ruleset, fin);
    if (!action || slotIndex < 0 || slotIndex >= hitSlots.length) {
      return {
        ok: false,
        reason: "Hit-Swap target slot no longer available.",
        state: input.state,
        stage: "done",
        toastMessage: "Hit-Swap slot unavailable.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }

    const slot = hitSlots[slotIndex];
    const origProf = findUnitProfile(draft, slot.unitId);
    let swapPrefix = "";

    if (input.optionId.startsWith("redirect:")) {
      const protectorId = input.optionId.slice("redirect:".length);
      const cand = candidates.find((c) => c.protectorId === protectorId);
      const protProf = findUnitProfile(draft, protectorId);
      const protState = protProf ? draft.units[protProf.id] : undefined;
      if (cand && protProf && protState && !isUnitNonBlocking(protState, input.ruleset.statusFlags)) {
        const origCode = origProf?.code ?? slot.unitId;
        slot.unitId = protProf.id;
        slot.isFriendlySplash = protProf.side === fin.attackerSide;
        slot.hitSwapChecked = true;
        slot.hitSwapNote = `${cand.ruleLabel}: hit redirected from [${origCode}] to [${protProf.code}]`;
        if (fin.effectiveTargetUnitId === origProf?.id) {
          fin.effectiveTargetUnitId = protProf.id;
        }
        swapPrefix = `${cand.calloutText} ([${origCode}] → [${protProf.code}]) • `;

        // Special BLAST + Cadre of Flesh sequential resolution (Great Hunger p. 12):
        // If the chosen Ravenous was ALSO caught in the same BLAST in another slot,
        // resolve the redirected Matagot Hag hit FIRST so that if the Ravenous goes OoA,
        // its own blast hit is skipped; if it survives, its own blast hit still resolves!
        const duplicateLaterIdx = blastOutcome
          ? hitSlots.findIndex((s, idx) => idx !== slotIndex && s.unitId === protProf.id)
          : -1;
        if (duplicateLaterIdx >= 0) {
          const singleStep1: PreComputedCombatStep1 = {
            actionRoll: {
              outcome: fin.actionOutcome,
              isHit: fin.actionOutcome !== "FAIL" && fin.actionOutcome !== "FUMBLE",
              isCrit: fin.actionOutcome === "CRITICAL",
              isFumbleSelfHit: fin.actionOutcome === "FUMBLE",
              endsActivationOnRiskyFail: fin.endsAttackerActivationOnRiskyFail,
              poolSummary: fin.actionPoolSummary,
              allDice: fin.actionAllDice,
              keptSum: fin.actionKeptSum,
            },
            meleeRedirect: fin.meleeRedirect,
            effectiveTargetUnitId: protProf.id,
            blastOutcome,
            hitSlots: [slot],
            consumesCharmOfAcedia: false,
            consumesTaediumRisky: false,
          };
          const firstPlan = executeCombatSubAttack({
            state: draft,
            ruleset: input.ruleset,
            attackerId: fin.attackerId,
            action,
            targetUnitId: protProf.id,
            targetPoint: fin.targetPoint,
            toggles: fin.toggles,
            preComputedStep1: singleStep1,
            perTargetDecisions:
              step2Overrides?.manualInjuryDice &&
              (step2Overrides.manualInjuryDice as readonly number[]).length > 0
                ? {
                    [protProf.id]: {
                      manualInjuryDice: step2Overrides.manualInjuryDice as readonly number[],
                    },
                  }
                : undefined,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            rng,
          });
          if (firstPlan.legal) {
            for (const d of firstPlan.unitDeltas) {
              applyDraftUnitDelta(draft, input.ruleset, d, fin.attackerId);
            }
            if (firstPlan.rollLogEntries.length > 0) {
              draft.rollLog = [...firstPlan.rollLogEntries, ...draft.rollLog].slice(0, 30);
            }
            draft.combatLog = [firstPlan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
          }
          // Remove resolved Hag slot and filter out any later slot whose model is now OoA
          const remainingSlots = hitSlots.filter((s, idx) => {
            if (idx === slotIndex) return false;
            const u = draft.units[s.unitId];
            return Boolean(u && !isUnitNonBlocking(u, input.ruleset.statusFlags));
          });
          if (remainingSlots.length === 0) {
            const finalRes = finalizeDeferredCombatSubAttack({
              draft,
              ruleset: input.ruleset,
              fin,
              attackerSelfIncapacitated: false,
              bloodMagicCastSpent: false,
              hitTargetIds: [protProf.id],
            });
            return {
              ok: true,
              state: draft,
              stage: "done",
              toastMessage: `${swapPrefix}${firstPlan.combatLogEntry.targets[0]?.outcomeLabel ?? "Resolved"} (remaining blast hits skipped — [${protProf.code}] OoA)`,
              toastTone: "success",
              nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
              subAttackIndex: fin.subAttackIndex,
              subAttackTotal: fin.subAttackTotal,
              endedAttackerActivation: finalRes.endedAttackerActivation,
              committedLogEntry: firstPlan.combatLogEntry,
            };
          }
          const nextRes = enterOrDrainPreInjuryStep({
            draft,
            ruleset: input.ruleset,
            action,
            fin,
            hitSlots: remainingSlots,
            blastOutcome,
            step1BadgeKind,
            step1SummaryText,
            botScatterVisual,
            step2Overrides: step2Overrides as Parameters<typeof enterOrDrainPreInjuryStep>[0]["step2Overrides"],
            autoDrainSteps: input.autoDrainSteps,
            rng,
          });
          return {
            ...nextRes,
            toastMessage: `${swapPrefix}${firstPlan.combatLogEntry.targets[0]?.outcomeLabel ?? "Resolved"} • ${nextRes.toastMessage}`,
          };
        }
      } else {
        slot.hitSwapChecked = true;
      }
    } else {
      slot.hitSwapChecked = true;
    }

    const continued = enterOrDrainPreInjuryStep({
      draft,
      ruleset: input.ruleset,
      action,
      fin,
      hitSlots,
      blastOutcome,
      step1BadgeKind,
      step1SummaryText,
      botScatterVisual,
      step2Overrides: step2Overrides as Parameters<typeof enterOrDrainPreInjuryStep>[0]["step2Overrides"],
      autoDrainSteps: input.autoDrainSteps,
      rng,
    });
    return {
      ...continued,
      toastMessage: swapPrefix
        ? `${swapPrefix}${continued.toastMessage}`
        : continued.toastMessage,
    };
  }

  // -------------------------------------------------------------------------
  // 4B. `Petals of Blood Roses` (`Glorious Advance`, Pride p. 19)
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_petals_of_blood_roses") {
    popInterruptFrame(draft, { recordDedup: true });
    const phase = String(payload.phase ?? "decide");
    const fin = payload.fin as DeferredCombatFinalizationContext;
    const hitSlots = (payload.hitSlots as PreComputedCombatHitSlot[]).map((s) => ({
      ...s,
    }));
    const blastOutcome = (payload.blastOutcome as ResolvedBlastOutcome | null) ?? null;
    const step1BadgeKind = payload.step1BadgeKind as PendingCombatPreInjuryPayload["step1BadgeKind"];
    const step1SummaryText = String(payload.step1SummaryText ?? "");
    const botScatterVisual = (payload.botScatterVisual as TransientBotScatterVisual | null) ?? null;
    const step2Overrides = (payload.step2Overrides as Record<string, unknown> | null) ?? undefined;
    const bearerId = String(payload.bearerId ?? top.sourceUnitId);
    const defenderSide = (payload.defenderSide as Side) ?? top.controllerSide;
    const action = collectActionFromState(draft, input.ruleset, fin);

    if (!action || !blastOutcome?.blastCenter) {
      return {
        ok: false,
        reason: "Petals of Blood Roses BLAST context missing.",
        state: input.state,
        stage: "done",
        toastMessage: "Petals context unavailable.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }

    if (phase === "decide" && input.optionId !== "use_petals") {
      fin.petalsChecked = true;
      return enterOrDrainPreInjuryStep({
        draft,
        ruleset: input.ruleset,
        action,
        fin,
        hitSlots,
        blastOutcome,
        step1BadgeKind,
        step1SummaryText,
        botScatterVisual,
        step2Overrides: step2Overrides as Parameters<typeof enterOrDrainPreInjuryStep>[0]["step2Overrides"],
        autoDrainSteps: input.autoDrainSteps,
        rng,
      });
    }

    const applyShiftedBlastCenter = (
      shiftDist: number,
      shiftedPt: { x: number; y: number; z: number }
    ): MultiStepCombatResult => {
      fin.petalsChecked = true;
      const attackerProf = findUnitProfile(draft, fin.attackerId)!;
      const attackerState = draft.units[fin.attackerId]!;
      const allBoardUnits = listAllBoardUnits(draft);
      const recomputed = resolveBlastAndScatterTargets({
        board: draft.board,
        terrain: draft.terrain,
        statusFlags: input.ruleset.statusFlags,
        losRules: input.ruleset.los,
        impassableTag: input.ruleset.movement.impassableTag,
        meleeRangeInches: input.ruleset.movement.meleeRangeInches,
        attackerSide: attackerProf.side,
        attackerProfile: attackerProf,
        attackerState,
        allUnits: allBoardUnits,
        blastRadiusInches: action.parsed.blastRadiusInches,
        blastIgnoresLoS: Boolean(action.isDemonicAuraGrenade),
        hasScatter: false,
        scatterAngleDeg: 0,
        successTarget: input.ruleset.dice.successTarget,
        actionOutcome: "SUCCESS",
        actionKeptSum: 7,
        primaryTargetUnit: null,
        originalTargetPoint: shiftedPt,
      });
      const newSlots: PreComputedCombatHitSlot[] = recomputed.hits.map((h) => ({
        unitId: h.unitId,
        isPrimaryCritEligible: false,
        getsDirectOrScatterBaseBonus: h.getsDirectOrScatterBaseHitBonus,
        isFriendlySplash: h.isFriendlyToAttacker,
        isMeleeChainSplash: h.isMeleeChainSplash,
      }));
      if (newSlots.length === 0) {
        const logEntry: CombatLogEntry = {
          id: makeId("cbt", draft),
          timestamp: Date.now(),
          turn: draft.turn,
          kind: action.actionMode,
          attackerId: fin.attackerId,
          attackerLabel: `[${attackerProf.code}] ${attackerProf.name}`,
          weaponOrSpellLabel: action.shortLabel,
          targetLabel: `Shifted BLAST (${shiftDist}") — 0 Hits`,
          rangeInches: fin.rangeInches,
          actionOutcome: fin.actionOutcome,
          isRangedAttack: fin.isRangedAttack,
          isMeleeAttack: fin.isMeleeAttack,
          targets: [],
        };
        draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
        const finalRes = finalizeDeferredCombatSubAttack({
          draft,
          ruleset: input.ruleset,
          fin,
          attackerSelfIncapacitated: false,
          bloodMagicCastSpent: false,
        });
        return {
          ok: true,
          state: draft,
          stage: "done",
          toastMessage: `🌹 Petals of Blood Roses shifted ${action.shortLabel} BLAST ${shiftDist}" → 0 models hit!`,
          toastTone: "info",
          nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
          subAttackIndex: fin.subAttackIndex,
          subAttackTotal: fin.subAttackTotal,
          endedAttackerActivation: finalRes.endedAttackerActivation,
          committedLogEntry: logEntry,
        };
      }
      const res = enterOrDrainPreInjuryStep({
        draft,
        ruleset: input.ruleset,
        action,
        fin,
        hitSlots: newSlots,
        blastOutcome: recomputed,
        step1BadgeKind,
        step1SummaryText: `${step1SummaryText} • 🌹 Petals shifted ${shiftDist}"`,
        botScatterVisual,
        step2Overrides: step2Overrides as Parameters<typeof enterOrDrainPreInjuryStep>[0]["step2Overrides"],
        autoDrainSteps: input.autoDrainSteps,
        rng,
      });
      return {
        ...res,
        toastMessage: `🌹 Petals shifted BLAST ${shiftDist}" (${newSlots.length} hit) • ${res.toastMessage}`,
      };
    };

    if (phase === "decide") {
      const manualRoll =
        input.manualDice && input.manualDice.length > 0
          ? Math.max(1, Math.min(6, Math.round(input.manualDice[0]!)))
          : null;
      const shiftDist = manualRoll ?? (Math.floor(rng() * 6) + 1);
      const bearerProf = findUnitProfile(draft, bearerId);
      const attackerProf = findUnitProfile(draft, fin.attackerId)!;
      draft.rollLog = [
        {
          id: makeId("roll_petals", draft),
          timestamp: Date.now(),
          turn: draft.turn,
          mode: "action" as const,
          actorLabel: `[${bearerProf?.code ?? bearerId}] Petals of Blood Roses (1D6" Shift)`,
          diceMod: 0,
          armourMod: 0,
          flatMod: 0,
          allDice: [{ value: shiftDist, kept: true }],
          keptSum: shiftDist,
          total: shiftDist,
          outcome: "SUCCESS" as const,
          outcomeLabel: `${shiftDist}"`,
        },
        ...draft.rollLog,
      ].slice(0, 30);

      if (input.shiftPoint) {
        const ev = evaluatePetalsBlastShiftPoint({
          state: draft,
          ruleset: input.ruleset,
          currentBlastCenter: blastOutcome.blastCenter,
          shiftDistInches: shiftDist,
          candidate: input.shiftPoint,
          originalTargetUnitId: fin.targetUnitId,
          originalTargetPoint: fin.targetPoint,
        });
        if (!ev.ok) {
          return {
            ok: false,
            reason: ev.reason ?? "Invalid Petals of Blood Roses shift point.",
            state: input.state,
            stage: "interrupt",
            toastMessage: ev.reason ?? "Invalid shift point.",
            toastTone: "error",
            nextSubAttackRecommended: false,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            endedAttackerActivation: false,
          };
        }
        return applyShiftedBlastCenter(shiftDist, ev.point);
      }

      const scan = findBestPetalsBlastShiftPoint({
        state: draft,
        ruleset: input.ruleset,
        defenderSide,
        currentBlastCenter: blastOutcome.blastCenter,
        shiftDistInches: shiftDist,
        blastRadiusInches: action.parsed.blastRadiusInches,
        originalTargetUnitId: fin.targetUnitId,
        originalTargetPoint: fin.targetPoint,
      });

      if (!scan.bestPoint) {
        // Pride p. 19: "If this is impossible for any reason, treat the attack as a miss"
        const logEntry: CombatLogEntry = {
          id: makeId("cbt", draft),
          timestamp: Date.now(),
          turn: draft.turn,
          kind: action.actionMode,
          attackerId: fin.attackerId,
          attackerLabel: `[${attackerProf.code}] ${attackerProf.name}`,
          weaponOrSpellLabel: action.shortLabel,
          targetLabel: `Petals of Blood Roses (${shiftDist}") — No LoS → MISS`,
          rangeInches: fin.rangeInches,
          actionOutcome: "FAIL",
          isRangedAttack: fin.isRangedAttack,
          isMeleeAttack: fin.isMeleeAttack,
          targets: [],
        };
        draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);
        const finalRes = finalizeDeferredCombatSubAttack({
          draft,
          ruleset: input.ruleset,
          fin,
          attackerSelfIncapacitated: false,
          bloodMagicCastSpent: false,
        });
        return {
          ok: true,
          state: draft,
          stage: "done",
          toastMessage: `🌹 Petals of Blood Roses rolled ${shiftDist}" — no valid LoS shift point → ${action.shortLabel} treated as a MISS!`,
          toastTone: "info",
          nextSubAttackRecommended: finalRes.nextSubAttackRecommended,
          subAttackIndex: fin.subAttackIndex,
          subAttackTotal: fin.subAttackTotal,
          endedAttackerActivation: finalRes.endedAttackerActivation,
          committedLogEntry: logEntry,
        };
      }

      if (input.autoDrainSteps || resolveSideController(draft, defenderSide) === "bot") {
        return applyShiftedBlastCenter(shiftDist, scan.bestPoint);
      }

      const placeFrame = buildPetalsOfBloodRosesPlaceFrame({
        frameId: makeId("int_petals_pt", draft),
        dedupKey: `petals_blood_roses_place:${draft.turn}:${fin.attackerId}:${bearerId}:s${fin.subAttackIndex}:${draft.rngCursor ?? 0}`,
        defenderSide,
        bearerProfile: bearerProf ?? attackerProf,
        attackerProfile: attackerProf,
        rolledShiftInches: shiftDist,
        blastRadiusInches: action.parsed.blastRadiusInches,
        bestPoint: scan.bestPoint,
        payload: {
          contextKind: "combat_petals_of_blood_roses",
          fin,
          hitSlots,
          blastOutcome,
          step1BadgeKind,
          step1SummaryText,
          botScatterVisual,
          step2Overrides,
          currentBlastCenter: blastOutcome.blastCenter,
          originalTargetUnitId: fin.targetUnitId,
          originalTargetPoint: fin.targetPoint,
        },
      });
      pushInterruptFrame(draft, placeFrame);
      return {
        ok: true,
        state: draft,
        stage: "interrupt",
        toastMessage: `🌹 Petals of Blood Roses rolled ${shiftDist}" — choose new BLAST center on the ${shiftDist}" ring`,
        toastTone: "info",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
        botScatterVisual,
      };
    }

    // phase === "place"
    const rolledShiftInches = Math.max(
      1,
      Math.min(6, Math.round(Number(payload.rolledShiftInches ?? 1)))
    );
    const chosenCandidate =
      input.shiftPoint ??
      (payload.defaultShiftPoint as { x: number; y: number; z: number } | undefined);
    if (!chosenCandidate) {
      return {
        ok: false,
        reason: "Missing shift destination for Petals of Blood Roses.",
        state: input.state,
        stage: "interrupt",
        toastMessage: "Missing shift point.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }
    const ev = evaluatePetalsBlastShiftPoint({
      state: draft,
      ruleset: input.ruleset,
      currentBlastCenter: blastOutcome.blastCenter,
      shiftDistInches: rolledShiftInches,
      candidate: chosenCandidate,
      originalTargetUnitId: fin.targetUnitId,
      originalTargetPoint: fin.targetPoint,
    });
    if (!ev.ok) {
      return {
        ok: false,
        reason: ev.reason ?? "Invalid Petals of Blood Roses shift point.",
        state: input.state,
        stage: "interrupt",
        toastMessage: ev.reason ?? "Invalid shift point.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }
    return applyShiftedBlastCenter(rolledShiftInches, ev.point);
  }

  // -------------------------------------------------------------------------
  // 4C. `Naamahrite Scourge` (`As the Tyrant Made Us`, Lust p. 27)
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_naamahrite_scourge") {
    popInterruptFrame(draft, { recordDedup: true });
    const slotIndex = Number(payload.slotIndex ?? 0);
    const fin = payload.fin as DeferredCombatFinalizationContext;
    const hitSlots = (payload.hitSlots as PreComputedCombatHitSlot[]).map((s) => ({
      ...s,
    }));
    const blastOutcome = (payload.blastOutcome as ResolvedBlastOutcome | null) ?? null;
    const step1BadgeKind = payload.step1BadgeKind as PendingCombatPreInjuryPayload["step1BadgeKind"];
    const step1SummaryText = String(payload.step1SummaryText ?? "");
    const botScatterVisual = (payload.botScatterVisual as TransientBotScatterVisual | null) ?? null;
    const step2Overrides = (payload.step2Overrides as Record<string, unknown> | null) ?? undefined;
    const action = collectActionFromState(draft, input.ruleset, fin);

    if (!action || slotIndex < 0 || slotIndex >= hitSlots.length) {
      return {
        ok: false,
        reason: "Naamahrite Scourge slot unavailable.",
        state: input.state,
        stage: "done",
        toastMessage: "Naamahrite Scourge context unavailable.",
        toastTone: "error",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }

    const slot = hitSlots[slotIndex]!;
    const choseIgnoreArmour = input.optionId === "ignore_armour";
    fin.naamahriteDecisions = {
      ...(fin.naamahriteDecisions ?? {}),
      [slot.unitId]: choseIgnoreArmour,
    };
    const res = enterOrDrainPreInjuryStep({
      draft,
      ruleset: input.ruleset,
      action,
      fin,
      hitSlots,
      blastOutcome,
      step1BadgeKind,
      step1SummaryText,
      botScatterVisual,
      step2Overrides: step2Overrides as Parameters<typeof enterOrDrainPreInjuryStep>[0]["step2Overrides"],
      autoDrainSteps: input.autoDrainSteps,
      rng,
    });
    const notePrefix = choseIgnoreArmour
      ? "⚔ Naamahrite (IGNORE ARMOUR, Minor→No Effect) • "
      : "😈 Naamahrite (+1 SIN to attacker) • ";
    return {
      ...res,
      toastMessage: `${notePrefix}${res.toastMessage}`,
    };
  }

  // -------------------------------------------------------------------------
  // 5. `Blessed Icon` / `Unholy Trinket` *Talisman* on Risky Combat Failure
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_talisman") {
    popInterruptFrame(draft, { recordDedup: true });
    const fin = payload.fin as DeferredCombatFinalizationContext;
    const talisman = payload.talisman as UnspentTalismanSpec;
    const atkProf = findUnitProfile(draft, fin.attackerId);
    const atkState = draft.units[fin.attackerId];

    if (input.optionId === "use_talisman" && atkState && talisman) {
      if (!atkState.flags.includes(talisman.spentFlag)) {
        atkState.flags.push(talisman.spentFlag);
      }
      return {
        ok: true,
        state: draft,
        stage: "done",
        toastMessage: `✨ [${atkProf?.code ?? fin.attackerId}] used ${talisman.label} — roll stays Failure, Activation continues!`,
        toastTone: "success",
        nextSubAttackRecommended: false,
        subAttackIndex: fin.subAttackIndex,
        subAttackTotal: fin.subAttackTotal,
        endedAttackerActivation: false,
      };
    }

    const finalRes = finalizeDeferredCombatSubAttack({
      draft,
      ruleset: input.ruleset,
      fin,
      attackerSelfIncapacitated: false,
      bloodMagicCastSpent: false,
      skipTalismanPrompt: true,
    });
    return {
      ok: true,
      state: draft,
      stage: "done",
      toastMessage: `[${atkProf?.code ?? fin.attackerId}] declined ${talisman?.label ?? "Talisman"} — Activation ended.`,
      toastTone: "warn",
      nextSubAttackRecommended: false,
      subAttackIndex: fin.subAttackIndex,
      subAttackTotal: fin.subAttackTotal,
      endedAttackerActivation: finalRes.endedAttackerActivation,
    };
  }

  // -------------------------------------------------------------------------
  // 5b. `Time Slip` Post-SCATTER / Pre-BLAST Continuation (`M8B.4`)
  // -------------------------------------------------------------------------
  if (ctxKind === "combat_post_scatter_time_slip") {
    popInterruptFrame(draft, { recordDedup: true });
    const fin = payload.fin as DeferredCombatFinalizationContext;
    const action = payload.action as UnitCombatActionOption;
    const scatterDistance = Number(payload.scatterDistance ?? 1);
    const landedPoint = payload.landedPoint as { x: number; y: number; z: number };
    const angleDeg = Number(payload.angleDeg ?? 0);
    const blastRadiusInches = Number(payload.blastRadiusInches ?? 0);
    const blastIgnoresLoS = Boolean(payload.blastIgnoresLoS);
    const assassinId = String(payload.assassinId ?? fin.effectiveTargetUnitId ?? "");
    const assassinProf = findUnitProfile(draft, assassinId);
    const assassinU = draft.units[assassinId];
    let slipNote = "";

    if (input.optionId === "confirm_evade" && assassinProf && assassinU) {
      const targetDest =
        input.shiftPoint ??
        findBestTimeSlipSpot(draft, input.ruleset, assassinId, landedPoint);
      if (targetDest) {
        const val = validateTimeSlipDestination(draft, input.ruleset, assassinId, targetDest);
        if (!val.ok) {
          return {
            ok: false,
            reason: val.reason ?? "Illegal Time Slip destination.",
            state: input.state,
            stage: "interrupt",
            toastMessage: val.reason ?? "Illegal Time Slip destination.",
            toastTone: "error",
            nextSubAttackRecommended: false,
            subAttackIndex: fin.subAttackIndex,
            subAttackTotal: fin.subAttackTotal,
            endedAttackerActivation: false,
          };
        }
        assassinU.x = val.x;
        assassinU.y = val.y;
        assassinU.z = val.z;
        assassinU.rot = val.rot;
        slipNote = `⏳ [${assassinProf.code}] Time Slipped to (${val.x.toFixed(1)}", ${val.y.toFixed(1)}") before BLAST • `;
      }
    }

    const refreshedHits = collectBlastHitsAroundPoint({
      state: draft,
      ruleset: input.ruleset,
      attackerSide: fin.attackerSide,
      point: landedPoint,
      blastRadiusInches,
      blastIgnoresLoS,
    });
    const refreshedCand: EvaluatedScatterCandidate = {
      angleDeg,
      point: landedPoint,
      legal: true,
      reason: null,
      hits: refreshedHits,
    };
    const res = proceedFromLandedScatter({
      draft,
      ruleset: input.ruleset,
      action,
      fin,
      scatterDistance,
      candidate: refreshedCand,
      botScatterVisual:
        (payload.botScatterVisual as TransientBotScatterVisual | null) ?? null,
      step2Overrides:
        (payload.step2Overrides as Parameters<typeof proceedFromLandedScatter>[0]["step2Overrides"]) ??
        undefined,
      autoDrainSteps: input.autoDrainSteps,
      skipPostScatterTimeSlip: true,
      rng,
    });
    return {
      ...res,
      toastMessage: slipNote ? `${slipNote}${res.toastMessage}` : res.toastMessage,
    };
  }

  return {
    ok: false,
    reason: `Unsupported combat interrupt context: ${ctxKind}`,
    state: input.state,
    stage: "done",
    toastMessage: "Unsupported combat interrupt.",
    toastTone: "error",
    nextSubAttackRecommended: false,
    subAttackIndex: 1,
    subAttackTotal: 1,
    endedAttackerActivation: false,
  };
}

/**
 * Deterministically drains any active `combat_scatter`, `combat_pre_injury`,
 * `combat_ledge_fall`, `combat_post_damage`, or combat-owned `interruptStack`
 * reaction (used by `BenchTourBar` Beat-1 Space auto-execution).
 */
export function drainPendingMultiStepCombat(
  state: MatchState,
  ruleset: RulesetConstants,
  rng?: () => number
): MatchState {
  let cur = state;
  for (let guard = 0; guard < 12; guard++) {
    const topInt = peekInterruptFrame(cur);
    if (topInt && isCombatOwnedInterruptFrame(topInt)) {
      const defaultOpt =
        topInt.options.find((o) => o.id === "roll_shield")?.id ??
        topInt.options.find((o) => o.id === "keep_target")?.id ??
        topInt.options.find((o) => o.id === "keep_failure")?.id ??
        topInt.options.find((o) => o.id === "let_end")?.id ??
        topInt.options[0]?.id ??
        "";
      const res = resolveCombatInterruptFrame({
        state: cur,
        ruleset,
        frameId: topInt.frameId,
        optionId: defaultOpt,
        autoDrainSteps: true,
        rng,
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    const sc = getPendingCombatScatter(cur);
    if (sc) {
      const res = resolveMultiStepCombatScatter({
        state: cur,
        ruleset,
        reactionId: sc.reactionId,
        mode: sc.payload.hasAnyLegalAngle ? "auto_pick" : "no_legal_miss",
        autoDrainSteps: true,
        rng,
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    const pi = getPendingCombatPreInjury(cur);
    if (pi) {
      const res = resolveMultiStepCombatPreInjury({
        state: cur,
        ruleset,
        reactionId: pi.reactionId,
        autoDrainSteps: true,
        rng,
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    const lf = getPendingCombatLedgeFall(cur);
    if (lf) {
      const res = resolveMultiStepCombatLedgeFall({
        state: cur,
        ruleset,
        reactionId: lf.reactionId,
        autoDrainSteps: true,
        rng,
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    const pd = getPendingCombatPostDamage(cur);
    if (pd) {
      const firstAlly = pd.payload.knightlyCodeWoundedAllies?.[0];
      const res = resolveMultiStepCombatPostDamage({
        state: cur,
        ruleset,
        reactionId: pd.reactionId,
        ...(pd.payload.parasiteHostEligible
          ? {
              parasiteHostChoice: pd.payload.parasiteCanRemoveInfection
                ? "remove_infection"
                : pd.payload.parasiteCanRemoveBlood
                ? "remove_blood"
                : "keep",
            }
          : {}),
        ...(pd.payload.visceraSelfSacrificeEligible
          ? { visceraSelfSacrificeCount: Math.min(pd.payload.visceraMaxPump, 1) }
          : {}),
        ...(pd.payload.blessedMillstoneEligible
          ? { blessedMillstoneChoice: "drop" }
          : {}),
        ...(pd.payload.knightlyCodeEligible
          ? {
              knightlyCodeChoice: pd.payload.knightlyCodeCanGainSelfBlessing
                ? { kind: "blessing" }
                : firstAlly
                ? { kind: "heal_blood", targetUnitId: firstAlly.unitId }
                : { kind: "skip" },
            }
          : {}),
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    break;
  }
  return cur;
}
