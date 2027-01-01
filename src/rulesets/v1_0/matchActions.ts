import { resolveTargetInjury } from "../../engine/combat";
import {
  getOpponentSpendableSuccessRollPools,
  resolveOpponentSuccessRollMarkerSpend,
} from "./factions/blackGrailPassives";
import { describeDicePool, rollDicePool } from "../../engine/dice";
import {
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  resolveNonOverlappingPosition,
  roundCoord,
  type UnitFootprint3D,
} from "../../engine/geometry";
import {
  clearInterruptStack,
  hasPendingInterrupt,
  peekInterruptFrame,
  popInterruptFrame,
  pushInterruptFrame,
  replaceTopInterruptFrame,
} from "../../engine/interruptStack";
import {
  advanceProvingGroundTurn,
  applyMorpheanMindDecision,
  autoDeployRemainingUnits,
  autoDeployTurnReinforcements,
  autoPlaceRemainingPreDeployMarkers,
  beginMoralePhase,
  checkImmediateTableWipe,
  chooseFirstActivationSide,
  chooseSimultaneousMoraleOrder,
  commitScenarioPostDeployChoice,
  deployReinforcementUnit,
  deployUnitFromBench,
  getAwaitingSide,
  hasUnactivatedUnitsForSide,
  isFootprintCleanAgainstSunkenTrenches,
  isUnitLockedByMorpheanMind,
  lockTerrainAndBeginDzRollOff,
  nextDeterministicMatchRng,
  oppositeSide,
  placePreDeployScenarioMarker,
  queueUnitToReinforcements,
  resolveDzChoiceAndStartDeployment,
  resolveSafeLedgeOrDisplacementLanding,
  resolveSideMoraleCheck,
  rollD6WithRng,
  scoreTurnObjectivesAndAdvance,
  swapDeploymentZoneSides,
  type ScenarioDescriptor,
} from "../../engine/matchLoop";
import type {
  ActiveActivationState,
  CombatLogEntry,
  CombatLogTargetSummary,
  FireteamMemberEconomySnapshot,
  GapJumpEvent,
  MatchState,
  Point2D,
  RollLogEntry,
  RulesetConstants,
  SerializedMatchAction,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  collectUnitTraitTokens,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeDashRollModifiers,
  buildEffectiveMoveTerrainForUnit,
  closeInProgressMovementActions,
  computeStandardMoveAllowance,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  evaluateEndOfActivationCourtTicks,
  evaluateMove,
  evaluatePerversionOfGodsLawsOption,
  evaluateStartOfActivationHooks,
  getEngagedOpposingUnits,
  planFrontlineFirstSinDeductions,
  resolveLockedChargeDestination,
  resolveOpponentPerversionChoice,
  resolveUnitChargeBonusSpec,
  spellUsesCastSpellAction,
  unitHasChthonicVessel,
  unitHasEntropysArrow,
  unitHasLeftHandPath,
  unitHasShadowWalker,
  unitHasShockCharge,
  unitHasSlavemaster,
  unitHasTooProudToFall,
  unitHasUnholyTrinket,
  unitIgnoresDifficultTerrain,
  unitIsDemonic,
  unitStandsUpWithoutPenalty,
  validateSinDeductions,
} from "./activationRules";
import {
  applyRetreatOnLeaveHooks,
  buildCombatPreviewContext,
  clearAutomaticSequenceTriggers,
  collectEligibleRetreatFreeStrikes,
  executeCombatSubAttack,
  executeDirectAttackAgainstFieldShrine,
  executeDirectAttackAgainstScenarioMarker,
  executeRetreatFreeStrikes,
  extractUnitCombatActions,
  formatActiveAutomaticSequenceTrigger,
  getLockedTenderiserMaulState,
  getPendingCombatLedgeFall,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  getPendingRetreatFreeStrike,
  isCombatOwnedInterruptFrame,
  parseActiveAutomaticSequence,
  planDefaultSinDeductions,
  resolveCombatInterruptFrame,
  resolveDefenderArmourSplit,
  resolveMultiStepCombatLedgeFall,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  resolveOthismosPush,
  resolveSideController,
  resolveSingleRetreatFreeStrike,
  startMultiStepCombatSubAttack,
  unitHasStandfastArmour,
  type CombatAttackToggles,
  type ExecutedCombatSubAttackPlan,
  type KnightlyCodePostDamageChoice,
  type PendingRetreatFreeStrikePayload,
  type PerTargetInjuryDecision,
  type PerTargetInjuryModifiers,
  type UnitCombatStateDelta,
} from "./combatRules";
import {
  isActiveJointActivationNonRisky,
  validateJointActivationPair,
} from "./fireteamRules";
import {
  buildEyeOfGodInterruptFrame,
  buildSkirmisherDecideFrame,
  buildSkirmisherRepositionFrame,
  buildTalismanInterruptFrame,
  canOfferEyeOfGodReroll,
  canOfferTalismanActivationSave,
  canUnitSkirmisherEvade,
  consumeSilverDieForSide,
  didEyeOfGodRerollTriggerOne,
  syncPieceOfSilverPoolOnUnitOoA,
  validateSkirmisherEvadeDestination,
  type UnspentTalismanSpec,
} from "./interruptRules";
import { runForcedDisplacementPostHooks } from "./combat/forcedDisplacement";
import { formatDiceRollBreakdown, formatToastActionOutcome } from "./diceToastFormat";
import { v1_0Ruleset } from "./index";
import {
  evaluateLeftHandPathAvailability,
  LEFT_HAND_PATH_SIN_COST,
  LEFT_HAND_PATH_SPELL_ID,
  validateLeftHandPathDestination,
} from "./leftHandPathRules";
import {
  evaluateCourtStartOfTurnTicks,
  findOpposingDisturbingPresenceWarlock,
} from "./factions/courtPassives";
import {
  findEngagedAnqaBirdBearer,
  findOpposingBannerOfDesertWindBearer,
  findPinningEnemyLionOfJabir,
  isIronSultanateSpecialActionId,
  unitHasAlInbiqKit,
  unitHasIronWallKalkan,
  unitHasSchoolOfMedicine,
  type IronSultanateSpecialActionId,
} from "./factions/ironSultanatePassives";
import {
  evaluateNewAntiochSpecialActionRollBonus,
  findLiveFriendlyTabotBearers,
  unitCarriesHolySmoke,
  unitCarriesHolyWaterOfLalibela,
  unitHasActiveHolyWaterOfLalibela,
  unitHasAriseAndBeHealedAction,
  unitHasAwaySerpentsAction,
  unitHasBlessedPsalmAction,
  unitHasEireBerserker,
  unitHasFortifyAction,
  unitHasGodIsWithUsAction,
  unitHasMediKit,
  unitHasSniperAimAction,
  unitHasSupremePontiffsCrucifix,
  type NewAntiochSpecialActionId,
} from "./factions/newAntiochPassives";
import {
  applyLawOfHellFreedomToDraft,
  checkHideOrFadeTerrainEligibility,
  checkSharkToothBloodFrenzyEligibility,
  clearBrokenStealthFlagsOnDraft,
  computePriceOfGreedInjuryDiceBonus,
  evaluateBlasphemousStaffRollBonus,
  findDarkBlessingRecipient,
  findFriendlyArmourOfCobarBearers,
  findHellboundSoulContractVictims,
  findOpposingBarbedWireBanshee,
  findOpposingStandardOfMammonBearer,
  findOpposingUnholyHymnsBearer,
  HIDDEN_STEALTH_FLAG,
  isHereticSpecialActionId,
  shouldTriggerLawOfHell,
  stripStealthFlags,
  unitHasPriceOfGreedAction,
  unitHasTheMarkOfCain,
  type HereticSpecialActionId,
} from "./factions/hereticLegionPassives";
import {
  evaluatePilgrimStartOfTurnTicks,
  findOpposingWrathfulCherubFaceBearer,
  isBaseAtMostMm,
  isUnitInSacredAfflictionWarband,
  isUnitSufferingBlessedFlockGuidanceRisky,
  isPilgrimMercenary,
  unitHasActiveSacrificialLamb,
  unitHasBlessedMillstone,
  isBlessedMillstoneFreed,
  unitHasDayOfHisWrathAction,
  unitHasEnforcedOrthodoxyAction,
  unitHasGiftOfTheSacramentAction,
  unitHasHolyDieselEngine,
  unitHasHyssopWeave,
  unitHasLayingOnOfHandsAction,
  unitHasMartyrPenitent,
  unitHasMementoMori,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasPistonLegs,
  unitHasUnusedMementoMori,
  unitIsUnguidedBlessedFlockCommunicantAtPosition,
  resolveKnightlyCodeKillEffect,
  shouldPenitentsPhylacteryPlaceExtraBlood,
  shouldTriggerBlessedMillstoneUnburden,
  type PilgrimSpecialActionId,
} from "./factions/trenchPilgrimsPassives";
import {
  AMMO_SACRAMENT_FLAGS,
  getAmmoSacramentDisplayName,
  isMercenariesSpecialActionId,
  shouldFoundGuiltyPlaceExtraBlood,
  stripAmmoSacramentFlags,
  unitHasAmmunitionSacramentAction,
  unitHasDivineJudgementAction,
  unitHasMercyCompanionTraining,
  unitHasTemporalFugue,
  type AmmoSacramentKind,
  type MercenariesSpecialActionId,
  type TenderiserMaulMode,
} from "./factions/mercenariesPassives";
import {
  getPendingSpecialChoice,
  getSpecialActionDisplayName,
  type PendingD3HealAllocator,
  type ScenarioSpecialActionId,
  type SpecialChoiceOptionId,
} from "./specialActions";
import {
  computeUnitWeregildAndStats,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import { getScenarioDescriptor } from "./scenarios/index";
import {
  applyClaimReliquarySuccess,
  findActiveReliquariesWithin1Inch,
  isRelicHuntMatch,
} from "./scenarios/relicHunt";
import {
  destroySupplyCacheOnHit,
  isSupplyRaidMatch,
  syncSupplyRaidVp,
  validateSupplyCacheAttackTarget,
} from "./scenarios/supplyRaid";
import {
  armVolatileReactionForAction,
  checkIchorPitForcedMove,
  executeFromBelowSecureSamples,
  executeFromBelowStealSamples,
  executeFromBelowTakeSample,
  executeFromBelowTradeSamples,
  findContactedGroundDrops,
  findContactedIchorPits,
  flushAllArmedVolatileReactionBlood,
  getUnitCarriedIchorSamples,
  isFromBelowMatch,
  nextVolatileActionInvocationKey,
  resolveArmedVolatileReactionBlood,
  syncFromBelowOoADropsAndVisuals,
} from "./scenarios/fromBelow";
import {
  checkDivingChargeEligibility,
  executeV1DangerousTerrain,
  executeV1DivingCharge,
  executeV1FallingInjury,
  executeV1GapJump,
  executeV1SheerClimb,
} from "./stuntRules";

export type MatchReactionKind =
  | "perversion_sin_strip"
  | "gap_jump_landing"
  | "serpent_moon_defense"
  | "oracle_beast_cloak"
  | "too_proud_to_fall"
  | "bow_of_lethe_mode"
  | "scatter_direction";

export interface MatchAttackPacketToggles {
  attackerBlessingSpent?: number;
  attackerBloodSpentByOpponent?: number;
  attackerInfectionSpentByOpponent?: number;
  manualActionDiceMod?: number;
  useBlackHeart?: boolean;
  useCharmOfAcedia?: boolean;
  useTaediumRisky?: boolean;
  useBloodMagic?: boolean;
  useSurgicalStrike?: boolean;
  useVileFerment?: boolean;
  useExcruciate?: boolean;
  usePuntGunOvercharge?: boolean;
  useAutocannonFullAuto?: boolean;
  bowOfLetheMode?: "injury_dice" | "ignore_armour";
  tenderiserMaulMode?: TenderiserMaulMode;
  useBloodbath?: boolean;
  extraBloodDiceSpent?: number;
  extraInfectionDiceSpent?: number;
  spendTargetBlood?: number;
  spendTargetInfection?: number;
  targetBlessingSpent?: number;
  spendTargetBlessings?: number;
  manualInjuryDiceMod?: number;
  manualInjuryFlatMod?: number;
  manualFlatInjuryMod?: number;
  perTargetModifiers?: Record<string, PerTargetInjuryModifiers>;
  useUnholyTrinketOnFail?: boolean;
  usePieceOfSilver?: boolean;
}

export const SELECT_SCENARIO_POST_DEPLOY = "select_scenario_post_deploy" as const;
export const RESOLVE_LEDGE_FALL = "resolve_ledge_fall" as const;
export const RESOLVE_INTERRUPT = "resolve_interrupt" as const;

export type MatchActionPacket =
  | { type: "lock_terrain"; side: Side; editedManually?: boolean; builderSide?: Side }
  | { type: "swap_dz_sides"; side: Side }
  | { type: "resolve_dz_choice"; side: Side; swapSides?: boolean; sacrificedUnitIds?: string[] }
  | { type: "place_scenario_marker"; side: Side; x: number; y: number }
  | { type: "auto_place_scenario_markers"; side: Side }
  | {
      type: "deploy_unit";
      side: Side;
      unitId: string;
      x: number;
      y: number;
      z?: number;
      rot?: number;
      useNormalFallback?: boolean;
      useMartyrdomPills?: boolean;
      useHolySmoke?: boolean;
      useHolyWater?: boolean;
    }
  | { type: "queue_reinforcement"; side: Side; unitId: string }
  | { type: "auto_deploy_remaining"; side: Side }
  | {
      type: "deploy_reinforcement_unit";
      side: Side;
      unitId: string;
      x: number;
      y: number;
      z?: number;
      rot?: number;
      useMartyrdomPills?: boolean;
      useHolySmoke?: boolean;
      useHolyWater?: boolean;
    }
  | { type: "auto_deploy_reinforcements"; side: Side }
  | {
      type: "select_scenario_post_deploy";
      side: Side;
      assetUnitId?: string | null;
      markUnitIds?: string[];
      priorityObjectiveId?: string | null;
    }
  | { type: "morphean_mind_decision"; side: Side; giveInitiative: boolean; lockedEnemyUnitId?: string | null }
  | { type: "choose_first_activation"; side: Side; firstSide: Side }
  | { type: "begin_morale_phase"; side: Side }
  | { type: "choose_morale_order"; side: Side; firstSide: Side }
  | { type: "resolve_morale_check"; side: Side; targetSide: Side; mode: "roll" | "sound_retreat" | "great_banner_pass" | "great_banner_flee"; usePieceOfSilver?: boolean }
  | { type: "score_turn_objectives"; side: Side }
  | {
      type: "start_activation";
      side: Side;
      unitId: string;
      fireteamPartnerId?: string | null;
      jointPartnerUnitId?: string | null;
    }
  | {
      type: "join_partner_activation";
      side: Side;
      unitId: string;
      partnerUnitId: string;
    }
  | { type: "stand_up_decision"; side: Side; unitId: string; decision: "stood_half" | "stood_free" | "stay_down" }
  | { type: "switch_fireteam_member"; side: Side; fromUnitId: string; toUnitId: string }
  | { type: "switch_joint_active_unit"; side: Side; unitId: string }
  | { type: "arm_taedium_operandi"; side: Side; unitId: string }
  | { type: "break_vessel"; side: Side; unitId: string }
  | { type: "defer_activation"; side: Side; unitId: string; sinDeductions?: { unitId: string; amount: number }[] }
  | { type: "attempt_dash"; side: Side; unitId: string; attackerBlessingSpent?: number; useUnholyTrinketOnFail?: boolean; useHolyDieselBoost?: boolean; usePieceOfSilver?: boolean; manualActionDice?: number[] }
  | {
      type: "declare_charge";
      side: Side;
      unitId: string;
      targetUnitId?: string;
      targetUnitIds?: string[];
      manualBonusRoll?: number;
      usePieceOfSilver?: boolean;
    }
  | {
      type: "move_unit";
      side: Side;
      unitId: string;
      mode: "move" | "charge" | "retreat" | "dash";
      x: number;
      y: number;
      z?: number;
      rot?: number;
      preferClimbDown?: boolean;
      useDivingCharge?: boolean;
      divingChargeUseBlackHeart?: boolean;
      divingChargeSinDeductions?: { unitId: string; amount: number }[];
      divingChargeBlessingSpent?: number;
      divingChargeBloodSpent?: number;
      divingChargeInfectionSpent?: number;
      useShadowWalker?: boolean;
      shadowWalkerSinDeductions?: { unitId: string; amount: number }[];
      manualMammonChargeDice?: number[];
      useUnholyTrinketOnFail?: boolean;
      /** When true on `mode: "retreat"`, stages interactive `pendingReaction` (`kind: "retreat_free_strike"`) if 1+ strikers are eligible instead of auto-rolling immediately. */
      awaitFreeStrikes?: boolean;
    }
  | {
      type: "cast_left_hand_path";
      side: Side;
      unitId: string;
      actionKind: "move" | "dash";
      x: number;
      y: number;
      z?: number;
      rot?: number;
      preTeleportMoveTo?: {
        x: number;
        y: number;
        z?: number;
        spentInches?: number;
      } | null;
      sinDeductions?: { unitId: string; amount: number }[];
    }
  | {
      type: "cast_slavemaster";
      side: Side;
      unitId: string;
      yokeFiendId: string;
      command: "move" | "fight" | "shoot" | "sacrifice";
      moveTo?: { x: number; y: number; z?: number };
      targetUnitId?: string;
      sinDeductions?: { unitId: string; amount: number }[];
    }
  | {
      type: "declare_attack";
      side: Side;
      unitId: string;
      actionKey: string;
      targetUnitId?: string | null;
      extraTargetUnitIds?: string[];
      targetPoint?: { x: number; y: number; z: number } | null;
      shrineTerrainId?: string | null;
      targetScenarioMarkerId?: string | null;
      toggles?: MatchAttackPacketToggles;
      perTargetModifiers?: Record<string, PerTargetInjuryModifiers>;
      sinDeductionsOverride?: { unitId: string; amount: number }[];
      bloodMagicSinDeductions?: { unitId: string; amount: number }[];
      scatterAngleDeg?: number;
      tormentorPullInches?: number;
      interactiveScatter?: boolean;
      multiStep?: boolean;
      manualActionDice?: number[];
      manualInjuryDice?: number[];
    }
  | {
      type: "resolve_combat_scatter";
      side: Side;
      reactionId?: string;
      mode: "point" | "auto_pick" | "no_legal_miss";
      angleDeg?: number;
    }
  | {
      type: "resolve_combat_pre_injury";
      side: Side;
      reactionId?: string;
      useBloodMagic?: boolean;
      bloodMagicSinDeductions?: { unitId: string; amount: number }[];
      bowOfLetheMode?: "injury_dice" | "ignore_armour";
      useSurgicalStrike?: boolean;
      useVileFerment?: boolean;
      perTargetModifiers?: Record<string, PerTargetInjuryModifiers>;
      manualInjuryDice?: number[];
    }
  | {
      type: "resolve_ledge_fall";
      side: Side;
      reactionId?: string;
      blessingSpent?: number;
      bloodSpentByOpponent?: number;
      infectionSpentByOpponent?: number;
      useBlackHeart?: boolean;
      usePieceOfSilver?: boolean;
      sinDeductionsOverride?: { unitId: string; amount: number }[];
      manualActionDice?: number[];
      manualFallInjuryDice?: number[];
    }
  | {
      type: "resolve_combat_post_damage";
      side: Side;
      reactionId?: string;
      parasiteHostChoice?: "remove_blood" | "remove_infection" | "keep";
      visceraSelfSacrificeCount?: number;
      knightlyCodeChoice?: KnightlyCodePostDamageChoice;
      blessedMillstoneChoice?: "drop" | "keep";
    }
  | {
      type: "resolve_reaction";
      side: Side;
      reactionId: string;
      kind: MatchReactionKind;
      sinToStrip?: number;
      landingSide?: "takeoff" | "landing";
      serpentMoonSinSpent?: 0 | 2 | 4 | 6;
      useOracleBeastCloak?: boolean;
      useTooProudToFall?: boolean;
      sinDeductions?: { unitId: string; amount: number }[];
      bowOfLetheMode?: "injury_dice" | "ignore_armour";
      scatterAngleDeg?: number;
    }
  | {
      type: "unit_special_action";
      side: Side;
      unitId: string;
      actionId:
        | ScenarioSpecialActionId
        | NewAntiochSpecialActionId
        | HereticSpecialActionId
        | PilgrimSpecialActionId
        | MercenariesSpecialActionId
        | IronSultanateSpecialActionId;
      targetUnitId?: string | null;
      treatMode?: "remove_blood" | "stand_up";
      sacramentMode?: "blood" | "infection" | "keep";
      schoolOfMedicineMode?: "remove_blood_2" | "remove_infection" | "stand_up";
      ammoSacramentMode?: AmmoSacramentKind;
      takeSource?: "pit" | "ground";
      pitTerrainId?: string;
      reliquaryId?: string;
      tradeSelfFinalCount?: number;
      stealCount?: number;
      secureCount?: number;
      d3Allocation?: {
        standUp?: boolean;
        removeBlood?: number;
        removeInfection?: number;
      };
      attackerBlessingSpent?: number;
      attackerBloodSpentByOpponent?: number;
      attackerInfectionSpentByOpponent?: number;
      manualActionDiceMod?: number;
      manualActionDice?: number[];
      manualInjuryDice?: number[];
      manualD3Roll?: number;
      useUnholyTrinketOnFail?: boolean;
      usePieceOfSilver?: boolean;
    }
  | {
      type: "resolve_interrupt";
      side: Side;
      frameId: string;
      optionId: string;
      evadeDestination?: { x: number; y: number; z?: number; rot?: number } | null;
      blessingSpent?: number;
      bloodSpent?: number;
      infectionSpent?: number;
      usePieceOfSilver?: boolean;
      manualDice?: number[] | null;
    }
  | {
      type: "resolve_special_choice";
      side: Side;
      reactionId?: string;
      choice: SpecialChoiceOptionId;
      standUp?: boolean;
      removeBlood?: number;
      removeInfection?: number;
      tradeSelfFinalCount?: number;
    }
  | {
      type: "resolve_retreat_free_strike";
      side: Side;
      reactionId?: string;
      attackerBlessingSpent?: number;
      attackerBloodSpentByOpponent?: number;
      attackerInfectionSpentByOpponent?: number;
      manualActionDiceMod?: number;
      spendTargetBlood?: number;
      spendTargetInfection?: number;
      spendTargetBlessings?: number;
      useBloodbath?: boolean;
      manualInjuryDiceMod?: number;
      manualFlatInjuryMod?: number;
      manualActionDice?: number[];
      manualInjuryDice?: number[];
    }
  | {
      type: "cancel_retreat_free_strike";
      side: Side;
      reactionId?: string;
    }
  | { type: "referee_reset_activation"; side: Side; unitId: string }
  | { type: "end_activation"; side: Side; unitId: string; endBoth?: boolean }
  | { type: "end_turn"; side: Side };

export type ApplyMatchActionResult =
  | { ok: true; state: MatchState; awaitingSide: Side | null; summary: string }
  | { ok: false; state: MatchState; awaitingSide: Side | null; reason: string };

function isPlainJsonValue(val: unknown): boolean {
  if (val === null || val === undefined || typeof val === "string" || typeof val === "boolean") return true;
  if (typeof val === "number") return Number.isFinite(val);
  if (Array.isArray(val)) return val.every(isPlainJsonValue);
  if (typeof val === "object") {
    const proto = Object.getPrototypeOf(val);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(val as Record<string, unknown>).every(isPlainJsonValue);
  }
  return false;
}

export function validateMatchActionPacketJson(
  packet: MatchActionPacket
): { ok: true; cloned: MatchActionPacket } | { ok: false; reason: string } {
  if (!isPlainJsonValue(packet)) {
    return { ok: false, reason: "MatchActionPacket contains non-JSON value." };
  }
  const serialized = JSON.stringify(packet);
  const parsed = JSON.parse(serialized) as MatchActionPacket;
  if (JSON.stringify(parsed) !== serialized) {
    return { ok: false, reason: "MatchActionPacket failed lossless JSON round-trip." };
  }
  return { ok: true, cloned: parsed };
}

function findProfile(state: MatchState, unitId: string): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function makeReactionId(draft: MatchState, kind: string): string {
  return `rx_${kind}_t${draft.turn}_s${(draft.actionLog?.length ?? 0) + (draft.rngCursor ?? 0) + 1}`;
}

function adjustMarker(draft: MatchState, ruleset: RulesetConstants, unitId: string, markerId: string, delta: number): void {
  const u = draft.units[unitId];
  if (!delta || !u) return;
  // Éire Rangers `Berserker`: BLOOD MARKERS are never placed on the model from any source
  if (markerId === "blood" && delta > 0) {
    const p = findProfile(draft, unitId);
    if (p && unitHasEireBerserker(p, ruleset.catalog)) {
      return;
    }
  }
  const max = ruleset.markerTypes.find((m) => m.id === markerId)?.max ?? 6;
  const next = Math.max(0, Math.min(max, Math.round((u.markers[markerId] ?? 0) + delta)));
  if (next <= 0) delete u.markers[markerId];
  else u.markers[markerId] = next;
}

/** Applies automatic Start-of-Turn Court ticks (Envy fewest-Sin Hell Knight +1 Sin/Turn & Gluttony Turn 1 Conspicuous Consumption +2 Sin) idempotently per turn. */
export function applyCourtStartOfTurnTicksToDraft(
  draft: MatchState,
  ruleset: RulesetConstants
): number {
  const ticks = [
    ...evaluateCourtStartOfTurnTicks(draft, ruleset),
    ...evaluatePilgrimStartOfTurnTicks(draft, ruleset),
  ];
  if (ticks.length === 0) return 0;
  const initTasks = draft.scenarioState?.initiative?.pendingStartOfTurnTasks;
  let applied = 0;
  for (const tick of ticks) {
    const existing = initTasks?.find((t) => t.id === tick.key);
    if (existing?.resolved) continue;
    adjustMarker(draft, ruleset, tick.unitId, tick.markerId, tick.delta);
    applied += 1;
    if (existing) {
      existing.resolved = true;
    } else if (initTasks) {
      initTasks.push({
        id: tick.key,
        side: tick.side,
        unitId: tick.unitId,
        label: tick.label,
        detail: tick.detail,
        resolved: true,
      });
    }
  }
  return applied;
}

function buildActiveBlockers(state: MatchState, ruleset: RulesetConstants, excludeUnitId: string): UnitFootprint3D[] {
  const out: UnitFootprint3D[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === excludeUnitId) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      out.push({
        id: p.id, side: p.side, center: { x: u.x, y: u.y }, rot: u.rot, base: p.base, z: u.z,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
      });
    }
  }
  return out;
}

function snapNonOverlappingSafe(draft: MatchState, ruleset: RulesetConstants, unitId: string, approachFrom?: Point2D & { z?: number }): void {
  const p = findProfile(draft, unitId);
  const u = draft.units[unitId];
  if (!p || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return;
  const blockers = buildActiveBlockers(draft, ruleset, unitId);
  const curFootprint = { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base };
  const curOverlaps = blockers.some(
    (b) => Math.abs(b.z - u.z) < 2.0 && areBasesOverlapping2D(curFootprint, { center: b.center, rot: b.rot, base: b.base })
  );
  const curClean = isFootprintCleanAgainstSunkenTrenches(curFootprint, u.z, draft.terrain, ruleset.movement.trenchTag);
  if (!curOverlaps && curClean) return;

  const effHeight = getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags);
  const snapped = resolveNonOverlappingPosition({
    candidate: { x: u.x, y: u.y }, base: p.base, rot: u.rot, zEnd: u.z,
    effHeight,
    blockers, board: draft.board, approachFrom, terrain: draft.terrain, movementRules: ruleset.movement,
  });
  const snapFp = { center: snapped, rot: u.rot, base: p.base };
  const snapClean = isFootprintCleanAgainstSunkenTrenches(
    snapFp, u.z, draft.terrain, ruleset.movement.trenchTag
  );
  const snapOverlaps = blockers.some(
    (b) => Math.abs(b.z - u.z) < 2.0 && areBasesOverlapping2D(snapFp, { center: b.center, rot: b.rot, base: b.base })
  );
  const supX = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 0, y: 1 });
  const snapInBounds =
    snapped.x >= supX - 1e-3 &&
    snapped.x <= draft.board.width - supX + 1e-3 &&
    snapped.y >= supY - 1e-3 &&
    snapped.y <= draft.board.height - supY + 1e-3;
  if (snapClean && !snapOverlaps && snapInBounds) {
    u.x = roundCoord(snapped.x);
    u.y = roundCoord(snapped.y);
    return;
  }

  const safe = resolveSafeLedgeOrDisplacementLanding({
    preferredPos: { x: u.x, y: u.y },
    preferredZ: u.z,
    rot: u.rot,
    base: p.base,
    effHeight,
    terrain: draft.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: draft.board,
    ...(approachFrom && typeof approachFrom.z === "number"
      ? {
          upperZ: approachFrom.z,
          requireBelowUpperZ: u.z < approachFrom.z - 0.05,
          fallbackPos: { x: approachFrom.x, y: approachFrom.y, z: approachFrom.z },
        }
      : {}),
  });
  u.x = roundCoord(safe.x);
  u.y = roundCoord(safe.y);
  u.z = roundCoord(safe.z);
}

function applyEndOfActivationCourtTicksToDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  allowPerversionQueue: boolean
): { pervQueue: QueuedPostReaction[]; appliedCount: number; sources: string[] } {
  const act = draft.activeActivation;
  if (act && act.unitId === unitId) {
    if (act.appliedTriggers.includes("end_activation_court_ticks")) {
      return { pervQueue: [], appliedCount: 0, sources: [] };
    }
    act.appliedTriggers.push("end_activation_court_ticks");
  }
  const groups = evaluateEndOfActivationCourtTicks(draft, ruleset, unitId);
  const pervQueue: QueuedPostReaction[] = [];
  let appliedCount = 0;
  const sources: string[] = [];
  for (const g of groups) {
    let groupHit = false;
    for (const st of g.targets) {
      if (st.negatesFire) continue;
      groupHit = true;
      const perv = evaluatePerversionOfGodsLawsOption(draft, ruleset, st.unitId, 1);
      const tp = findProfile(draft, st.unitId);
      if (allowPerversionQueue && perv.eligible && perv.maxSinRemovableByOpponent > 0 && tp) {
        pervQueue.push({
          kind: "perversion_sin_strip",
          awaitingSide: oppositeSide(tp.side),
          actorUnitId: unitId,
          targetUnitId: st.unitId,
          payload: { incomingBlood: 1, currentSin: perv.currentSinMarkers, maxRemovable: 1 },
        });
      } else {
        adjustMarker(draft, ruleset, st.unitId, "blood", 1);
        appliedCount += 1;
      }
    }
    if (groupHit) sources.push(g.sourceLabel);
  }
  return { pervQueue, appliedCount, sources };
}

function captureUnitResetSnapshot(u: MatchState["units"][string]): {
  x: number;
  y: number;
  z: number;
  rot: number;
  markers: Record<string, number>;
  flags: string[];
} {
  return {
    x: roundCoord(u.x),
    y: roundCoord(u.y),
    z: roundCoord(u.z),
    rot: roundCoord(normalizeDegrees(u.rot)),
    markers: { ...u.markers },
    flags: [...u.flags],
  };
}

/**
 * RAW v1.1 non-BG3 cross-partner movement closure:
 * switching active focus to Partner B to inspect ranges/LoS does NOT lock Partner A's
 * unclosed movement, but as soon as Partner B commits any move, stunt, attack, spell,
 * or `★ Action`, close any in-progress Move/Dash ACTION on Partner A's saved snapshot.
 */
function closePartnerInProgressMovementOnDraft(draft: MatchState): void {
  const snap = draft.activeActivation?.fireteamPartnerSnapshot;
  if (!snap) return;
  if (snap.movementSlot !== null && snap.moveUsedInches > 1e-4) {
    snap.moveActionClosed = true;
  }
  if (snap.dashAttempted && snap.dashPassed) {
    snap.dashActionClosed = true;
  }
}

function finishActiveActivation(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  actorSide: Side,
  opts?: { endingUnitId?: string; forceEndBoth?: boolean }
): void {
  const act = draft.activeActivation;
  const joint = draft.jointActivation;
  const hooks = descriptor.buildLifecycleHooks();

  if (act) {
    const endingUnitId = opts?.endingUnitId ?? act.unitId;
    const isIndependentCarryOn =
      !opts?.forceEndBoth &&
      Boolean(joint && joint.endPolicy === "independent_carry_on");

    if (isIndependentCarryOn && joint) {
      flushAllArmedVolatileReactionBlood(draft, ruleset, endingUnitId);
      applyEndOfActivationCourtTicksToDraft(draft, ruleset, endingUnitId, false);
      const uEnd = draft.units[endingUnitId];
      if (uEnd) {
        uEnd.flags = stripAmmoSacramentFlags(uEnd.flags.filter((f) => f !== "deferred"));
        if (!uEnd.flags.includes("activated")) uEnd.flags.push("activated");
      }
      if (!joint.endedUnitIds.includes(endingUnitId)) {
        joint.endedUnitIds = [...joint.endedUnitIds, endingUnitId];
      }
      hooks.onActivationEnded?.({ draft, ruleset, unitId: endingUnitId });

      const otherId =
        act.unitId === endingUnitId ? act.fireteamPartnerId ?? null : act.unitId;
      const otherU = otherId ? draft.units[otherId] : undefined;
      const otherCanCarryOn = Boolean(
        otherId &&
          otherU &&
          !isUnitNonBlocking(otherU, ruleset.statusFlags) &&
          !otherU.flags.includes("activated") &&
          !joint.endedUnitIds.includes(otherId)
      );
      if (otherCanCarryOn && otherId) {
        if (act.unitId === endingUnitId && act.fireteamPartnerSnapshot) {
          draft.activeActivation = {
            ...structuredClone(act.fireteamPartnerSnapshot),
            fireteamPartnerId: null,
            fireteamPartnerSnapshot: null,
            jointHitTargetIds: [...(act.jointHitTargetIds ?? [])],
            refereeOverride: act.refereeOverride,
            activeDragMode: "idle",
          };
        } else {
          act.fireteamPartnerId = null;
          act.fireteamPartnerSnapshot = null;
        }
        return;
      }

      // Both partners have ended
      draft.activeActivation = null;
      draft.jointActivation = null;
    } else {
      // Shared (or solo / forceEndBoth): end all un-ended units in this activation
      const alreadyEnded = new Set<string>(joint?.endedUnitIds ?? []);
      const endedUnitIds: string[] = [];
      const candidates = [
        act.unitId,
        ...(act.fireteamPartnerId ? [act.fireteamPartnerId] : []),
        ...(joint ? joint.unitIds : []),
      ];
      for (const id of candidates) {
        if (!id || alreadyEnded.has(id) || endedUnitIds.includes(id)) continue;
        endedUnitIds.push(id);
      }
      for (const id of endedUnitIds) {
        flushAllArmedVolatileReactionBlood(draft, ruleset, id);
        applyEndOfActivationCourtTicksToDraft(draft, ruleset, id, false);
        const u = draft.units[id];
        if (!u) continue;
        u.flags = stripAmmoSacramentFlags(u.flags.filter((f) => f !== "deferred"));
        if (!u.flags.includes("activated")) u.flags.push("activated");
      }
      draft.activeActivation = null;
      draft.jointActivation = null;
      for (const id of endedUnitIds) {
        hooks.onActivationEnded?.({ draft, ruleset, unitId: id });
      }
    }
  }
  if (draft.scenarioState?.sideFirstActivationTaken) draft.scenarioState.sideFirstActivationTaken[actorSide] = true;
  if (draft.matchConfig?.provingGround) {
    draft.activeSide = actorSide;
    return;
  }
  const opp = oppositeSide(actorSide);
  draft.activeSide = hasUnactivatedUnitsForSide(draft, ruleset, opp)
    ? opp
    : hasUnactivatedUnitsForSide(draft, ruleset, actorSide)
    ? actorSide
    : draft.activeSide;
  if (checkImmediateTableWipe(draft, ruleset, descriptor)) {
    draft.pendingReaction = null;
    return;
  }
  if (
    draft.scenarioState?.phase === "activation" &&
    !draft.activeActivation &&
    !draft.pendingReaction &&
    !hasUnactivatedUnitsForSide(draft, ruleset, "south") &&
    !hasUnactivatedUnitsForSide(draft, ruleset, "north")
  ) {
    beginMoralePhase(draft, ruleset, descriptor);
  }
}

function applySingleUnitDelta(
  draft: MatchState,
  ruleset: RulesetConstants,
  delta: UnitCombatStateDelta,
  causedByUnitId: string | null = null
): void {
  const u = draft.units[delta.unitId];
  if (!u) return;
  for (const [mk, mv] of Object.entries(delta.markerDeltas)) adjustMarker(draft, ruleset, delta.unitId, mk, mv);
  if (delta.removeFlags.length > 0) {
    const rem = new Set(delta.removeFlags);
    u.flags = u.flags.filter((f) => !rem.has(f));
  }
  for (const addF of delta.addFlags) if (addF && !u.flags.includes(addF)) u.flags.push(addF);
  if (typeof delta.setOracleCloakUsedTurn === "number") u.oracleCloakUsedTurn = Math.max(1, Math.round(delta.setOracleCloakUsedTurn));
  if (delta.movedTo) {
    const p = findProfile(draft, delta.unitId);
    const prev = { x: u.x, y: u.y, z: u.z, rot: u.rot };
    let targetX = roundCoord(delta.movedTo.x);
    let targetY = roundCoord(delta.movedTo.y);
    let targetZ = roundCoord(delta.movedTo.z);
    if (p && !isUnitNonBlocking(u, ruleset.statusFlags)) {
      const safe = resolveSafeLedgeOrDisplacementLanding({
        preferredPos: { x: targetX, y: targetY },
        preferredZ: targetZ,
        rot: u.rot,
        base: p.base,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
        terrain: draft.terrain,
        movementRules: ruleset.movement,
        blockers: buildActiveBlockers(draft, ruleset, delta.unitId),
        board: draft.board,
        upperZ: prev.z,
        requireBelowUpperZ: targetZ < prev.z - 0.05,
        outwardDir: { x: targetX - prev.x, y: targetY - prev.y },
        fallbackPos: { x: prev.x, y: prev.y, z: prev.z },
      });
      targetX = roundCoord(safe.x);
      targetY = roundCoord(safe.y);
      targetZ = roundCoord(safe.z);
    }
    u.x = targetX;
    u.y = targetY;
    u.z = targetZ;
    snapNonOverlappingSafe(draft, ruleset, delta.unitId, prev);
    if (Math.hypot(u.x - prev.x, u.y - prev.y, u.z - prev.z) > 1e-4) {
      u.flags = u.flags.filter((f) => f !== "fortified");
      // Micro-Guardrail #3: check forced-move entry into a non-empty Ichor Pit
      if (isFromBelowMatch(draft)) {
        checkIchorPitForcedMove(
          draft,
          delta.unitId,
          causedByUnitId,
          nextDeterministicMatchRng(draft, `ichor_forced_${delta.unitId}`),
          ruleset,
          prev
        );
      }
    }
  }
}

function buildFireteamSnapshot(act: ActiveActivationState): FireteamMemberEconomySnapshot {
  return {
    unitId: act.unitId, beganActivationDown: act.beganActivationDown, downDecision: act.downDecision,
    stoodUpFromDown: act.stoodUpFromDown, movementSlot: act.movementSlot,
    moveAllowanceInches: act.moveAllowanceInches, moveUsedInches: act.moveUsedInches,
    ...(act.moveActionClosed ? { moveActionClosed: true } : {}),
    moveStartPose: act.moveStartPose ? { ...act.moveStartPose } : null,
    ...(act.declaredChargeTargetId !== undefined ? { declaredChargeTargetId: act.declaredChargeTargetId } : {}),
    ...(act.chargeSucceeded !== undefined ? { chargeSucceeded: act.chargeSucceeded } : {}),
    chargeTargetIds: [...act.chargeTargetIds], chargeBonusRoll: act.chargeBonusRoll,
    dashAttempted: act.dashAttempted, dashPassed: act.dashPassed, dashFailedEndPending: act.dashFailedEndPending,
    dashAllowanceInches: act.dashAllowanceInches, dashUsedInches: act.dashUsedInches,
    ...(act.dashActionClosed ? { dashActionClosed: true } : {}),
    dashStartPose: act.dashStartPose ? { ...act.dashStartPose } : null, activeDragMode: "idle",
    shootUsed: act.shootUsed, shootWasAssault: act.shootWasAssault, shootWasHeavy: act.shootWasHeavy,
    fightUsed: act.fightUsed, ...(act.fightWeaponsUsed ? { fightWeaponsUsed: [...act.fightWeaponsUsed] } : {}),
    spellsCastIds: [...act.spellsCastIds], taediumRiskyPending: act.taediumRiskyPending,
    ...(act.charmOfAcediaPending ? { charmOfAcediaPending: true } : {}),
    ...(act.reloadEndPending ? { reloadEndPending: true } : {}),
    ...(act.divingChargeBonusPending ? { divingChargeBonusPending: true } : {}),
    appliedTriggers: [...act.appliedTriggers],
  };
}

function applyStartOfActivationHooksToUnit(draft: MatchState, ruleset: RulesetConstants, descriptor: ScenarioDescriptor, unitId: string): boolean {
  const act = draft.activeActivation;
  const triggerList =
    act && act.unitId === unitId
      ? act.appliedTriggers
      : act && act.fireteamPartnerId === unitId && act.fireteamPartnerSnapshot
      ? act.fireteamPartnerSnapshot.appliedTriggers
      : null;
  for (const h of evaluateStartOfActivationHooks(draft, ruleset, unitId)) {
    if (h.applied) continue;
    if (h.kind === "apply_marker" && h.markerDelta) {
      const prevMarkerVal =
        draft.units[h.markerDelta.unitId]?.markers[h.markerDelta.markerId] ?? 0;
      adjustMarker(draft, ruleset, h.markerDelta.unitId, h.markerDelta.markerId, h.markerDelta.delta);
      const nextMarkerVal =
        draft.units[h.markerDelta.unitId]?.markers[h.markerDelta.markerId] ?? 0;
      if (h.markerDelta.alsoBlessing) adjustMarker(draft, ruleset, h.markerDelta.unitId, "blessing", h.markerDelta.alsoBlessing);
      if (triggerList) {
        if (!triggerList.includes(h.key)) triggerList.push(h.key);
        if (h.key === "infection_tick") {
          const transTag = `infection_tick_transition:${prevMarkerVal}->${nextMarkerVal}`;
          if (!triggerList.some((t) => t.startsWith("infection_tick_transition:"))) {
            triggerList.push(transTag);
          }
        }
      }
    } else if (h.key === "banner_desert_wind_sandstorm") {
      if (triggerList && !triggerList.includes(h.key)) triggerList.push(h.key);
    } else if (h.key === "start_dangerous_terrain" && h.dangerousTerrain) {
      const res = executeV1DangerousTerrain(draft, ruleset, unitId, h.dangerousTerrain, "activation_start", {
        rng: nextDeterministicMatchRng(draft, `start_danger_${unitId}`),
      });
      if (res) {
        applySingleUnitDelta(draft, ruleset, { unitId, markerDeltas: res.markerDeltas, addFlags: res.addFlags, removeFlags: res.removeFlags });
        if (res.rollLogEntries.length > 0) draft.rollLog = [...res.rollLogEntries, ...draft.rollLog].slice(0, 30);
        if (triggerList && !triggerList.includes(h.key)) triggerList.push(h.key);
        if (res.endsActivation) {
          const p = findProfile(draft, unitId);
          if (p) finishActiveActivation(draft, ruleset, descriptor, p.side, { endingUnitId: unitId });
          return true;
        }
      }
    }
  }
  return false;
}

interface QueuedPostReaction {
  kind: "perversion_sin_strip" | "oracle_beast_cloak" | "too_proud_to_fall";
  awaitingSide: Side;
  actorUnitId: string;
  targetUnitId: string;
  payload: Record<string, unknown>;
}

function enqueueOrActivateReaction(draft: MatchState, reactions: QueuedPostReaction[], endAfterAll?: { actorSide: Side } | null): void {
  if (reactions.length === 0) return;
  const [first, ...rest] = reactions;
  draft.pendingReaction = {
    id: makeReactionId(draft, first.kind),
    kind: first.kind,
    awaitingSide: first.awaitingSide,
    actorUnitId: first.actorUnitId,
    targetUnitId: first.targetUnitId,
    payload: {
      ...first.payload,
      ...(rest.length > 0 ? { nextQueue: rest } : {}),
      ...(endAfterAll ? { endActivationForSide: endAfterAll.actorSide } : {}),
    },
  };
}

function commitCombatPlanWithInterrupts(input: {
  draft: MatchState;
  before: MatchState;
  ruleset: RulesetConstants;
  descriptor: ScenarioDescriptor;
  attackerId: string;
  action: ReturnType<typeof extractUnitCombatActions>[number];
  plan: ExecutedCombatSubAttackPlan;
  useUnholyTrinketOnFail?: boolean;
}): void {
  const { draft, before, ruleset, descriptor, attackerId, action, plan } = input;
  const attackerProf = findProfile(draft, attackerId);
  if (!attackerProf) return;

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

  if (plan.removedTerrainIds?.length) {
    const rem = new Set(plan.removedTerrainIds);
    draft.terrain = draft.terrain.filter((t) => !rem.has(t.id));
  }

  const queuedReactions: QueuedPostReaction[] = [];
  const injuryByTarget = new Map(plan.targetInjuries.map((ti) => [ti.targetProfile.id, ti]));

  for (const delta of plan.unitDeltas) {
    const targetProf = findProfile(draft, delta.unitId);
    const targetUnit = draft.units[delta.unitId];
    const ti = injuryByTarget.get(delta.unitId);

    // 1. Oracle Beast Cloak (defender post-injury 3 Sin reaction)
    if (ti && targetProf && targetUnit && targetProf.side !== attackerProf.side && (ti.injury.appliesDownFlag || ti.injury.appliesOoaFlag)) {
      const hasCloak =
        (targetProf.loadout?.upgrades ?? []).some((u) => u.id.toLowerCase() === "up_oraclebeastcloak") ||
        (targetProf.loadout?.abilities ?? []).some((a) => a.id.toLowerCase() === "up_oraclebeastcloak");
      if (hasCloak && targetUnit.oracleCloakUsedTurn !== draft.turn && planDefaultSinDeductions(draft, ruleset, targetProf.side, targetProf.id, 3).canAfford) {
        queuedReactions.push({
          kind: "oracle_beast_cloak",
          awaitingSide: targetProf.side,
          actorUnitId: attackerId,
          targetUnitId: targetProf.id,
          payload: {
            heldDelta: structuredClone(delta),
            incomingBlood: Math.max(0, ti.injury.finalBloodPlacedOnTarget),
            targetIsDemonic: unitIsDemonic(targetProf, ruleset.catalog),
          },
        });
        continue;
      }
    }

    // 2. Perversion of God's Laws (OPPONENT of DEMONIC target chooses Sin strip vs Blood)
    const adjustedDelta: UnitCombatStateDelta = {
      ...delta, markerDeltas: { ...delta.markerDeltas }, addFlags: [...delta.addFlags], removeFlags: [...delta.removeFlags],
    };
    if (ti && targetProf && targetUnit && !delta.addFlags.includes("ooa") && ti.injury.finalBloodPlacedOnTarget > 0) {
      const perv = evaluatePerversionOfGodsLawsOption(draft, ruleset, targetProf.id, ti.injury.finalBloodPlacedOnTarget);
      if (perv.eligible && perv.maxSinRemovableByOpponent > 0) {
        adjustedDelta.markerDeltas.blood = (adjustedDelta.markerDeltas.blood ?? 0) - ti.injury.finalBloodPlacedOnTarget;
        queuedReactions.push({
          kind: "perversion_sin_strip",
          awaitingSide: oppositeSide(targetProf.side),
          actorUnitId: attackerId,
          targetUnitId: targetProf.id,
          payload: { incomingBlood: ti.injury.finalBloodPlacedOnTarget, currentSin: perv.currentSinMarkers, maxRemovable: perv.maxSinRemovableByOpponent },
        });
      }
    }

    applySingleUnitDelta(draft, ruleset, adjustedDelta, attackerId);

    // Law of Hell (HL p. 11 / HNR p. 29): Heretic Wretched taking an enemy ELITE OoA gains immediate freedom
    if (
      ti &&
      targetProf &&
      delta.addFlags.includes("ooa") &&
      shouldTriggerLawOfHell(draft, ruleset, attackerProf, targetProf)
    ) {
      applyLawOfHellFreedomToDraft(draft, attackerId);
    }

    // 3. Too Proud to Fall (defender 2 Sin post-Down reaction)
    if (
      ti && targetProf && targetUnit && !delta.addFlags.includes("ooa") && delta.addFlags.includes("down") &&
      unitHasTooProudToFall(targetProf, ruleset.catalog) &&
      planDefaultSinDeductions(draft, ruleset, targetProf.side, targetProf.id, 2).canAfford
    ) {
      queuedReactions.push({
        kind: "too_proud_to_fall",
        awaitingSide: targetProf.side,
        actorUnitId: attackerId,
        targetUnitId: targetProf.id,
        payload: { sinCost: 2 },
      });
    }
  }

  // Also immediately strip any Hide/Fade stealth broken by OoA/position changes from combat deltas
  clearBrokenStealthFlagsOnDraft(draft, ruleset);

  const act = draft.activeActivation;
  let shouldEndActivation = false;
  if (act && act.unitId === attackerId) {
    closePartnerInProgressMovementOnDraft(draft);
    if (
      (act.fireteamPartnerId || draft.jointActivation) &&
      plan.actionRoll &&
      (plan.actionRoll.outcome === "SUCCESS" || plan.actionRoll.outcome === "CRITICAL" || plan.actionRoll.outcome === "AUTO_SUCCESS")
    ) {
      const joint = act.jointHitTargetIds ?? [];
      for (const t of plan.combatLogEntry.targets) {
        const k = `${attackerId}:${t.unitId}`;
        if (!joint.includes(k)) joint.push(k);
      }
      act.jointHitTargetIds = joint;
      if (
        draft.jointActivation &&
        draft.jointActivation.unitIds.includes(attackerId)
      ) {
        const prevHits =
          draft.jointActivation.hitsInflictedByUnitId[attackerId] ?? [];
        const nextHits = [...prevHits];
        for (const t of plan.combatLogEntry.targets) {
          if (!nextHits.includes(t.unitId)) nextHits.push(t.unitId);
        }
        draft.jointActivation.hitsInflictedByUnitId[attackerId] = nextHits;
      }
    }

    if (action.actionMode === "shoot") {
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      if (!act.shootUsed && action.isSubmachineGun) {
        if (!act.appliedTriggers.includes("smg_first_burst_used")) act.appliedTriggers.push("smg_first_burst_used");
      } else if (act.shootUsed && action.isSubmachineGun) {
        if (!act.appliedTriggers.includes("smg_second_burst_used")) act.appliedTriggers.push("smg_second_burst_used");
      }
      act.shootWasAssault = act.shootUsed
        ? act.shootWasAssault && action.parsed.hasAssault
        : action.parsed.hasAssault;
      act.shootUsed = true;
      act.shootWasHeavy = act.shootWasHeavy || action.parsed.hasHeavy;
    } else if (action.isTrampleAction) {
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      if (!act.appliedTriggers.includes("special_action:trample")) {
        act.appliedTriggers.push("special_action:trample");
      }
    } else if (action.actionMode === "fight") {
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      act.fightUsed = true;
      const used = act.fightWeaponsUsed ?? [];
      if (!used.includes(action.slotKey)) act.fightWeaponsUsed = [...used, action.slotKey];
    } else if (action.actionMode === "torture") {
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      act.fightUsed = true;
      const used = act.fightWeaponsUsed ?? [];
      if (!used.includes("torture")) act.fightWeaponsUsed = [...used, "torture"];
      if (!act.appliedTriggers.includes("special_action:torture")) {
        act.appliedTriggers.push("special_action:torture");
      }
    } else if (action.actionMode === "spell") {
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      act.spellsCastIds.push(action.sourceId);
    }
    if (plan.bloodMagicCastSpent) {
      act.spellsCastIds.push("up_bloodmagic");
    }

    if (plan.setsCharmOfAcediaPending) act.charmOfAcediaPending = true;
    else if (plan.consumesCharmOfAcedia) act.charmOfAcediaPending = false;
    if (plan.consumesTaediumRisky) {
      act.taediumRiskyPending = false;
      if (!act.appliedTriggers.includes("taedium_operandi")) act.appliedTriggers.push("taedium_operandi");
    }
    if (
      plan.consumesDivingChargeBonus ||
      (action.actionMode === "fight" && action.isMeleeAttack)
    ) {
      act.divingChargeBonusPending = false;
    }
    if (plan.marksReloadEndAfterSequence) act.reloadEndPending = true;
    if (plan.marksOmniaDevorandaMeleeDown && !act.appliedTriggers.includes("omnia_devoranda_melee_down")) {
      act.appliedTriggers.push("omnia_devoranda_melee_down");
    }
    for (const trigKey of plan.appliedActivationTriggerKeys ?? []) {
      if (trigKey && !act.appliedTriggers.includes(trigKey)) {
        act.appliedTriggers.push(trigKey);
      }
    }

    if (plan.endsAttackerActivationReason) {
      const attackerU = draft.units[attackerId];
      if (
        plan.endsAttackerActivationReason === "RISKY Success Roll failed" &&
        (unitHasSupremePontiffsCrucifix(attackerProf, ruleset.catalog) ||
          isActiveJointActivationNonRisky(draft, attackerId))
      ) {
        // Supreme Pontiff's Crucifix (Papal States p. 16) or Plutocracy joint activation: failed Risky rolls do not end Activation
      } else if (
        plan.endsAttackerActivationReason === "RISKY Success Roll failed" &&
        input.useUnholyTrinketOnFail &&
        unitHasUnholyTrinket(attackerProf, attackerU, ruleset.catalog)
      ) {
        attackerU.flags.push("unholy_trinket_spent");
      } else {
        shouldEndActivation = true;
      }
    }
    const selfU = draft.units[attackerId];
    if (selfU && (selfU.flags.includes("ooa") || (selfU.flags.includes("down") && !act.beganActivationDown))) {
      shouldEndActivation = true;
    }
  }

  if (plan.combatLogEntry) draft.combatLog = [plan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
  if (plan.rollLogEntries.length > 0) draft.rollLog = [...plan.rollLogEntries, ...draft.rollLog].slice(0, 30);

  descriptor.buildLifecycleHooks().onCombatSubAttackCommitted?.({
    draft, before, ruleset, attackerId, actionMode: action.actionMode, isMeleeAttack: action.isMeleeAttack,
    isTrueAttack:
      action.actionMode === "shoot" || action.actionMode === "fight" || action.actionMode === "free_strike" ||
      (action.actionMode === "spell" && !action.isRainingBlood && !action.isDispassionateGaze && !action.isCharmOfAcedia),
    unitDeltas: plan.unitDeltas, combatLogEntry: plan.combatLogEntry,
  });

  if (checkImmediateTableWipe(draft, ruleset, descriptor)) {
    draft.pendingReaction = null;
    draft.activeActivation = null;
    draft.jointActivation = null;
    return;
  }
  if (queuedReactions.length > 0) enqueueOrActivateReaction(draft, queuedReactions, shouldEndActivation ? { actorSide: attackerProf.side } : null);
  else if (shouldEndActivation) finishActiveActivation(draft, ruleset, descriptor, attackerProf.side);
}

function pickNextAutomaticSubAttackTarget(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProf: UnitProfile;
  action: ReturnType<typeof extractUnitCombatActions>[number];
  previousTargetUnitId: string | null;
  previousTargetPos: { x: number; y: number; z: number } | null;
}): string | null {
  const { state, ruleset, attackerProf, action, previousTargetUnitId, previousTargetPos } = input;
  if (previousTargetUnitId) {
    const prevU = state.units[previousTargetUnitId];
    if (prevU && !isUnitNonBlocking(prevU, ruleset.statusFlags)) {
      return previousTargetUnitId;
    }
  }
  if (action.focusedFireSameTargetOnly) {
    return null;
  }
  const oppSide = oppositeSide(attackerProf.side);
  const spread = action.automaticSpreadInches ?? 6;
  const anchorPos =
    previousTargetPos ??
    (previousTargetUnitId && state.units[previousTargetUnitId]
      ? {
          x: state.units[previousTargetUnitId].x,
          y: state.units[previousTargetUnitId].y,
          z: state.units[previousTargetUnitId].z,
        }
      : null);

  let bestId: string | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    if (anchorPos && previousTargetUnitId) {
      const prevProf = findProfile(state, previousTargetUnitId);
      const dist = prevProf
        ? measureBaseEdgeGap2D(
            { center: { x: anchorPos.x, y: anchorPos.y }, rot: 0, base: prevProf.base },
            { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
          ).gap2D
        : Math.hypot(eu.x - anchorPos.x, eu.y - anchorPos.y);
      if (dist > spread + 0.05) continue;
    }
    const pv = buildCombatPreviewContext({
      state,
      ruleset,
      attackerId: attackerProf.id,
      action,
      targetUnitId: ep.id,
      toggles: previousTargetUnitId ? { previousTargetId: previousTargetUnitId } : undefined,
      skipMaxSpendProjection: true,
    });
    if (!pv?.legality.legal) continue;
    const score = (pv.odds?.outOfActionProb ?? 0) * 5 + (pv.odds?.downProb ?? 0) * 2 + (pv.odds?.action.hitProb ?? 0.5);
    if (score > bestScore) {
      bestScore = score;
      bestId = ep.id;
    }
  }
  return bestId;
}

function stripOneShotSubAttackToggles(
  toggles: CombatAttackToggles | undefined,
  previousTargetUnitId: string | null
): CombatAttackToggles | undefined {
  if (!toggles && !previousTargetUnitId) return undefined;
  return {
    ...(toggles ?? {}),
    useBloodbath: false,
    extraBloodDiceSpent: 0,
    extraInfectionDiceSpent: 0,
    spendTargetBlood: 0,
    spendTargetBlessings: 0,
    targetBlessingSpent: 0,
    useBloodMagic: false,
    ...(previousTargetUnitId ? { previousTargetId: previousTargetUnitId } : {}),
  };
}

function runAttackSequence(input: {
  draft: MatchState;
  before: MatchState;
  ruleset: RulesetConstants;
  descriptor: ScenarioDescriptor;
  attackerProf: UnitProfile;
  action: ReturnType<typeof extractUnitCombatActions>[number];
  packet: Extract<MatchActionPacket, { type: "declare_attack" }>;
  serpentMoonSinSpent?: 0 | 2 | 4 | 6;
  serpentMoonSinDeductions?: { unitId: string; amount: number }[];
}): { ok: true; summary: string } | { ok: false; reason: string } {
  const { draft, before, ruleset, descriptor, attackerProf, action, packet } = input;

  // Sin Eater `Tenderiser Maul` `Mulch` (Mercenaries p. 14):
  // Mode locks for the entire Fight ACTION after attack 1 resolves:
  // - `Crushing Blow` -> 1 single-target attack (+2 INJURY MODIFIER) and finishes immediately.
  // - `Swinging Blow` -> 1 Melee Attack (+1 INJURY MODIFIER) against EACH enemy within 1" (never hitting the same enemy twice).
  if (action.isTenderiserMaul) {
    const lockedMaul = getLockedTenderiserMaulState(draft, attackerProf.id);
    if (lockedMaul.lockedMode === "crushing") {
      return {
        ok: false,
        reason: "Tenderiser Maul Crushing Blow already completed this Fight ACTION.",
      };
    }
    if (
      lockedMaul.lockedMode === "swinging" &&
      packet.toggles?.tenderiserMaulMode === "crushing"
    ) {
      return {
        ok: false,
        reason: "Tenderiser Maul mode is locked to Swinging Blow for this Fight ACTION.",
      };
    }
    const effectiveMaulMode: TenderiserMaulMode =
      lockedMaul.lockedMode ?? packet.toggles?.tenderiserMaulMode ?? "crushing";
    if (effectiveMaulMode === "swinging") {
      const atkU = draft.units[attackerProf.id];
      if (!atkU) return { ok: false, reason: "Attacker unit missing." };
      const engaged = getEngagedOpposingUnits(draft, ruleset, attackerProf.id);
      const orderedIds: string[] = [];
      const seen = new Set<string>(lockedMaul.attackedTargetIds);
      const addIfInLoS = (tid: string) => {
        if (seen.has(tid)) return;
        const tp = findProfile(draft, tid);
        const tu = draft.units[tid];
        if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) return;
        const los = computeLoS25D({
          observerProfile: attackerProf,
          observerState: atkU,
          targetProfile: tp,
          targetState: tu,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags, [attackerProf.id, tp.id]),
        });
        if (los.status === "BLOCKED") return;
        seen.add(tid);
        orderedIds.push(tid);
      };
      if (packet.targetUnitId && engaged.some((e) => e.unitId === packet.targetUnitId)) {
        addIfInLoS(packet.targetUnitId);
      }
      for (const e of engaged) {
        addIfInLoS(e.unitId);
      }
      if (orderedIds.length === 0) {
        return { ok: false, reason: 'Swinging Blow requires at least 1 unattacked enemy within 1" and Line of Sight.' };
      }
      const perTargetModifiers = packet.perTargetModifiers ?? packet.toggles?.perTargetModifiers;
      let lastSummary = `[${attackerProf.code}] Swinging Blow`;
      const outcomes: string[] = [];
      for (let i = 0; i < orderedIds.length; i++) {
        const tid = orderedIds[i];
        const tu = draft.units[tid];
        if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
        const rng = nextDeterministicMatchRng(draft, `swing_${attackerProf.id}_${i + 1}`);
        const plan = executeCombatSubAttack({
          state: draft,
          ruleset,
          attackerId: attackerProf.id,
          action,
          targetUnitId: tid,
          toggles: { ...(packet.toggles as CombatAttackToggles | undefined), tenderiserMaulMode: "swinging" },
          perTargetModifiers,
          subAttackIndex: lockedMaul.attackedTargetIds.length + i + 1,
          subAttackTotal: lockedMaul.attackedTargetIds.length + orderedIds.length,
          rng,
        });
        if (!plan.legal) {
          if (i === 0) return { ok: false, reason: plan.illegalReason ?? "Illegal Swinging Blow target." };
          continue;
        }
        commitCombatPlanWithInterrupts({
          draft,
          before,
          ruleset,
          descriptor,
          attackerId: attackerProf.id,
          action,
          plan,
          useUnholyTrinketOnFail: packet.toggles?.useUnholyTrinketOnFail,
        });
        if (draft.activeActivation?.unitId === attackerProf.id) {
          if (!draft.activeActivation.appliedTriggers.includes("mulch_mode:swinging")) {
            draft.activeActivation.appliedTriggers.push("mulch_mode:swinging");
          }
          const hitKey = `mulch_hit:${tid}`;
          if (!draft.activeActivation.appliedTriggers.includes(hitKey)) {
            draft.activeActivation.appliedTriggers.push(hitKey);
          }
        }
        const tp = findProfile(draft, tid);
        outcomes.push(`[${tp?.code ?? tid}] ${formatToastActionOutcome(plan.combatLogEntry.actionOutcome, "OK")}`);
        lastSummary = `[${attackerProf.code}] Swinging Blow (${outcomes.join(", ")})`;
        if (draft.pendingReaction || !draft.activeActivation || draft.scenarioState?.phase === "game_over") break;
      }
      return { ok: true, summary: lastSummary };
    }
  }

  const activeAutoSeq =
    draft.activeActivation?.unitId === attackerProf.id
      ? parseActiveAutomaticSequence(draft.activeActivation.appliedTriggers)
      : null;
  const isResumingAutoSeq = Boolean(
    activeAutoSeq && activeAutoSeq.actionKey === action.actionKey
  );
  const startSubIdx = isResumingAutoSeq ? activeAutoSeq!.nextSubAttackIndex : 1;
  const subTotal = isResumingAutoSeq
    ? activeAutoSeq!.subAttackTotal
    : action.canExcruciate && packet.toggles?.useExcruciate
    ? 2
    : action.canAutocannonFullAuto && packet.toggles?.useAutocannonFullAuto
    ? 5
    : action.subAttackCount;
  const perTargetModifiers =
    packet.perTargetModifiers ?? packet.toggles?.perTargetModifiers;
  const perTargetDecisions: Record<string, PerTargetInjuryDecision> = {};
  if (packet.targetUnitId) {
    const hasExplicitPerTargetForPrimary = Boolean(
      perTargetModifiers?.[packet.targetUnitId]
    );
    perTargetDecisions[packet.targetUnitId] = {
      ...(!hasExplicitPerTargetForPrimary
        ? {
            useBloodbath: packet.toggles?.useBloodbath,
            extraBloodDiceSpent:
              packet.toggles?.extraBloodDiceSpent ??
              packet.toggles?.spendTargetBlood,
            targetBlessingSpent:
              packet.toggles?.targetBlessingSpent ??
              packet.toggles?.spendTargetBlessings,
            manualInjuryDiceMod: packet.toggles?.manualInjuryDiceMod,
            manualFlatInjuryMod:
              packet.toggles?.manualFlatInjuryMod ??
              packet.toggles?.manualInjuryFlatMod,
          }
        : {}),
      serpentMoonSinSpent: input.serpentMoonSinSpent,
      serpentMoonSinDeductions: input.serpentMoonSinDeductions,
      tormentorPullInches: packet.tormentorPullInches,
    };
  }

  let curTargetUnitId = packet.targetUnitId;
  let prevTargetUnitId: string | null = isResumingAutoSeq
    ? activeAutoSeq!.previousTargetUnitId
    : packet.targetUnitId ?? null;
  let prevTargetPos: { x: number; y: number; z: number } | null = isResumingAutoSeq
    ? activeAutoSeq!.previousTargetPos
    : packet.targetUnitId && draft.units[packet.targetUnitId]
    ? {
        x: draft.units[packet.targetUnitId].x,
        y: draft.units[packet.targetUnitId].y,
        z: draft.units[packet.targetUnitId].z,
      }
    : null;

  let lastSummary = `[${attackerProf.code}] used ${action.shortLabel}`;
  for (let subIdx = startSubIdx; subIdx <= subTotal; subIdx++) {
    if (subIdx > startSubIdx && curTargetUnitId) {
      const tu = draft.units[curTargetUnitId];
      if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) {
        if (action.actionMode !== "shoot") break;
        const nextTgt = pickNextAutomaticSubAttackTarget({
          state: draft,
          ruleset,
          attackerProf,
          action,
          previousTargetUnitId: prevTargetUnitId,
          previousTargetPos: prevTargetPos,
        });
        if (!nextTgt) break;
        curTargetUnitId = nextTgt;
      }
    }
    const subToggles =
      subIdx > startSubIdx
        ? stripOneShotSubAttackToggles(
            packet.toggles as CombatAttackToggles | undefined,
            prevTargetUnitId
          )
        : isResumingAutoSeq && prevTargetUnitId
        ? {
            ...(packet.toggles as CombatAttackToggles | undefined),
            previousTargetId: prevTargetUnitId,
          }
        : (packet.toggles as CombatAttackToggles | undefined);
    const rng = nextDeterministicMatchRng(draft, `atk_${attackerProf.id}_s${subIdx}`);
    const scatterDeg = typeof packet.scatterAngleDeg === "number" ? packet.scatterAngleDeg : Math.floor(rng() * 360);
    const plan = executeCombatSubAttack({
      state: draft, ruleset, attackerId: attackerProf.id, action,
      targetUnitId: curTargetUnitId, extraTargetUnitIds: packet.extraTargetUnitIds,
      targetPoint: packet.targetPoint, toggles: subToggles,
      perTargetModifiers: subIdx === startSubIdx ? perTargetModifiers : undefined,
      perTargetDecisions: subIdx === startSubIdx ? perTargetDecisions : undefined,
      sinDeductionsOverride: subIdx === startSubIdx ? packet.sinDeductionsOverride : undefined,
      bloodMagicSinDeductions: subIdx === startSubIdx ? packet.bloodMagicSinDeductions : undefined,
      scatterAngleDeg: scatterDeg, subAttackIndex: subIdx, subAttackTotal: subTotal, rng,
    });
    if (!plan.legal) return subIdx === startSubIdx ? { ok: false, reason: plan.illegalReason ?? "Illegal attack." } : { ok: true, summary: lastSummary };
    commitCombatPlanWithInterrupts({
      draft, before, ruleset, descriptor, attackerId: attackerProf.id, action, plan,
      useUnholyTrinketOnFail: packet.toggles?.useUnholyTrinketOnFail,
    });
    if (curTargetUnitId && draft.units[curTargetUnitId]) {
      prevTargetUnitId = curTargetUnitId;
      prevTargetPos = {
        x: draft.units[curTargetUnitId].x,
        y: draft.units[curTargetUnitId].y,
        z: draft.units[curTargetUnitId].z,
      };
    }
    if (action.isTenderiserMaul && draft.activeActivation?.unitId === attackerProf.id) {
      if (!draft.activeActivation.appliedTriggers.includes("mulch_mode:crushing")) {
        draft.activeActivation.appliedTriggers.push("mulch_mode:crushing");
      }
    }
    if (draft.activeActivation?.unitId === attackerProf.id) {
      clearAutomaticSequenceTriggers(draft.activeActivation.appliedTriggers);
      if (
        action.actionMode === "shoot" &&
        subIdx < subTotal &&
        plan.nextSubAttackRecommended
      ) {
        draft.activeActivation.appliedTriggers.push(
          formatActiveAutomaticSequenceTrigger({
            actionKey: action.actionKey,
            nextSubAttackIndex: subIdx + 1,
            subAttackTotal: subTotal,
            previousTargetUnitId: prevTargetUnitId,
            previousTargetPos: prevTargetPos,
          })
        );
      }
    }
    lastSummary = `[${attackerProf.code}] ${action.shortLabel} (${formatToastActionOutcome(plan.combatLogEntry.actionOutcome, "OK")})`;
    if (draft.pendingReaction || !draft.activeActivation || draft.scenarioState?.phase === "game_over") break;
  }
  if (
    draft.activeActivation?.unitId === attackerProf.id &&
    !draft.pendingReaction
  ) {
    clearAutomaticSequenceTriggers(draft.activeActivation.appliedTriggers);
  }
  return { ok: true, summary: lastSummary };
}

function cloneMatchStateForAction(
  state: MatchState,
  needsMutableTerrain: boolean,
  needsMutableRosters: boolean
): MatchState {
  return {
    ...state,
    board: { ...state.board },
    sideState: state.sideState
      ? { south: { ...state.sideState.south }, north: { ...state.sideState.north } }
      : undefined,
    activeActivation: state.activeActivation ? structuredClone(state.activeActivation) : null,
    jointActivation: state.jointActivation ? structuredClone(state.jointActivation) : null,
    pendingReaction: state.pendingReaction ? structuredClone(state.pendingReaction) : null,
    interruptStack: state.interruptStack ? structuredClone(state.interruptStack) : undefined,
    resolvedInterruptDedupKeys: state.resolvedInterruptDedupKeys
      ? [...state.resolvedInterruptDedupKeys]
      : undefined,
    matchConfig: state.matchConfig ? { ...state.matchConfig } : state.matchConfig,
    scenarioState: state.scenarioState ? structuredClone(state.scenarioState) : state.scenarioState,
    vp: { ...state.vp },
    deedsVp: { ...state.deedsVp },
    sidePools: { south: { ...state.sidePools.south }, north: { ...state.sidePools.north } },
    deploymentZones: state.deploymentZones,
    terrain: needsMutableTerrain ? structuredClone(state.terrain) : state.terrain,
    scenarioMarkers: state.scenarioMarkers.map((m) => ({ ...m })),
    rosters: needsMutableRosters ? structuredClone(state.rosters) : state.rosters,
    units: structuredClone(state.units),
    rollLog: [...state.rollLog],
    combatLog: state.combatLog ? [...state.combatLog] : [],
    actionLog: state.actionLog ? [...state.actionLog] : [],
  };
}

export function applyMatchAction(
  state: MatchState,
  packet: MatchActionPacket,
  ruleset: RulesetConstants = v1_0Ruleset,
  descriptorOverride?: ScenarioDescriptor
): ApplyMatchActionResult {
  const jsonCheck = validateMatchActionPacketJson(packet);
  if (!jsonCheck.ok) return { ok: false, state, awaitingSide: getAwaitingSide(state, ruleset), reason: jsonCheck.reason };
  const cleanPacket = jsonCheck.cloned;

  const rawExpectedSide = getAwaitingSide(state, ruleset);
  const topInterrupt = peekInterruptFrame(state);
  const isSandboxActiveSpecialAction =
    !rawExpectedSide &&
    (cleanPacket.type === "unit_special_action" ||
      cleanPacket.type === "resolve_special_choice" ||
      cleanPacket.type === "break_vessel" ||
      cleanPacket.type === "resolve_interrupt" ||
      cleanPacket.type === "resolve_retreat_free_strike" ||
      cleanPacket.type === "cancel_retreat_free_strike" ||
      cleanPacket.type === "resolve_combat_scatter" ||
      cleanPacket.type === "resolve_combat_pre_injury" ||
      cleanPacket.type === "resolve_ledge_fall" ||
      cleanPacket.type === "resolve_combat_post_damage" ||
      (cleanPacket.type === "move_unit" &&
        cleanPacket.mode === "retreat" &&
        Boolean(cleanPacket.awaitFreeStrikes))) &&
    Boolean(
      (state.activeActivation &&
        ("unitId" in cleanPacket ? state.activeActivation.unitId === cleanPacket.unitId : true)) ||
        hasPendingInterrupt(state) ||
        state.pendingReaction?.kind === "retreat_free_strike" ||
        state.pendingReaction?.kind === "special_action_choice" ||
        state.pendingReaction?.kind === "combat_scatter" ||
        state.pendingReaction?.kind === "combat_pre_injury" ||
        state.pendingReaction?.kind === "combat_ledge_fall" ||
        state.pendingReaction?.kind === "combat_post_damage"
    );
  const isRefereeResetPacket = cleanPacket.type === "referee_reset_activation";
  const expectedSide =
    rawExpectedSide ??
    (isSandboxActiveSpecialAction || isRefereeResetPacket
      ? cleanPacket.side
      : null);
  if (!expectedSide) return { ok: false, state, awaitingSide: null, reason: "Match is complete or in Blank Sandbox." };
  const isProvingGroundFreeStart =
    Boolean(state.matchConfig?.provingGround) &&
    state.scenarioState?.phase === "activation" &&
    !state.activeActivation &&
    !state.pendingReaction &&
    !hasPendingInterrupt(state) &&
    (cleanPacket.type === "start_activation" || cleanPacket.type === "end_turn");
  const isInterruptSideExempt =
    Boolean(topInterrupt) &&
    cleanPacket.type === "resolve_interrupt" &&
    (Boolean(state.matchConfig?.provingGround) || !state.scenarioState);
  const isRetreatFsSideExempt =
    state.pendingReaction?.kind === "retreat_free_strike" &&
    (cleanPacket.type === "cancel_retreat_free_strike" ||
      (cleanPacket.type === "resolve_retreat_free_strike" &&
        (Boolean(state.matchConfig?.provingGround) || !state.scenarioState)));
  const isCombatMultiStepSideExempt =
    (Boolean(state.matchConfig?.provingGround) || !state.scenarioState) &&
    ((state.pendingReaction?.kind === "combat_scatter" &&
      cleanPacket.type === "resolve_combat_scatter") ||
      (state.pendingReaction?.kind === "combat_pre_injury" &&
        cleanPacket.type === "resolve_combat_pre_injury") ||
      (state.pendingReaction?.kind === "combat_ledge_fall" &&
        cleanPacket.type === "resolve_ledge_fall") ||
      (state.pendingReaction?.kind === "combat_post_damage" &&
        cleanPacket.type === "resolve_combat_post_damage"));
  if (
    !isRefereeResetPacket &&
    !isProvingGroundFreeStart &&
    !isInterruptSideExempt &&
    !isRetreatFsSideExempt &&
    !isCombatMultiStepSideExempt &&
    cleanPacket.side !== expectedSide
  ) {
    return { ok: false, state, awaitingSide: expectedSide, reason: `Wrong side for "${cleanPacket.type}": awaiting "${expectedSide}", got "${cleanPacket.side}".` };
  }
  if (topInterrupt && !isRefereeResetPacket) {
    if (cleanPacket.type !== "resolve_interrupt") {
      return {
        ok: false,
        state,
        awaitingSide: topInterrupt.controllerSide,
        reason: `Pending interrupt "${topInterrupt.title}" must be resolved first.`,
      };
    }
  } else if (state.pendingReaction && !isRefereeResetPacket) {
    const isSpecialChoice = state.pendingReaction.kind === "special_action_choice";
    const isRetreatFs = state.pendingReaction.kind === "retreat_free_strike";
    const isCombatScatter = state.pendingReaction.kind === "combat_scatter";
    const isCombatPreInjury = state.pendingReaction.kind === "combat_pre_injury";
    const isCombatLedgeFall = state.pendingReaction.kind === "combat_ledge_fall";
    const isCombatPostDamage = state.pendingReaction.kind === "combat_post_damage";
    if (isSpecialChoice) {
      if (cleanPacket.type !== "resolve_special_choice") {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending special action choice must be resolved first.`,
        };
      }
    } else if (isRetreatFs) {
      if (
        cleanPacket.type !== "resolve_retreat_free_strike" &&
        cleanPacket.type !== "cancel_retreat_free_strike"
      ) {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending Retreat Free Strike must be resolved or cancelled first.`,
        };
      }
    } else if (isCombatScatter) {
      if (cleanPacket.type !== "resolve_combat_scatter") {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending SCATTER placement must be resolved first.`,
        };
      }
    } else if (isCombatPreInjury) {
      if (cleanPacket.type !== "resolve_combat_pre_injury") {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending Pre-Injury roll choice must be resolved first.`,
        };
      }
    } else if (isCombatLedgeFall) {
      if (cleanPacket.type !== "resolve_ledge_fall") {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending Ledge-Fall Success Roll must be resolved first.`,
        };
      }
    } else if (isCombatPostDamage) {
      if (cleanPacket.type !== "resolve_combat_post_damage") {
        return {
          ok: false,
          state,
          awaitingSide: expectedSide,
          reason: `Pending Post-Damage choice must be resolved first.`,
        };
      }
    } else if (cleanPacket.type !== "resolve_reaction") {
      return {
        ok: false,
        state,
        awaitingSide: expectedSide,
        reason: `Pending reaction "${state.pendingReaction.kind}" must be resolved first.`,
      };
    }
  }

  const descriptor = descriptorOverride ?? getScenarioDescriptor(state.matchConfig?.scenarioId ?? "claim_no_mans_land");
  const mutatesTerrain =
    cleanPacket.type === "lock_terrain" ||
    cleanPacket.type === "resolve_dz_choice" ||
    cleanPacket.type === "deploy_unit" ||
    cleanPacket.type === "auto_deploy_remaining" ||
    cleanPacket.type === "deploy_reinforcement_unit" ||
    cleanPacket.type === "auto_deploy_reinforcements";
  const mutatesRosters =
    cleanPacket.type === "swap_dz_sides" ||
    cleanPacket.type === "resolve_dz_choice" ||
    cleanPacket.type === "declare_attack" ||
    cleanPacket.type === "resolve_interrupt" ||
    cleanPacket.type === "resolve_combat_scatter" ||
    cleanPacket.type === "resolve_combat_pre_injury" ||
    cleanPacket.type === "resolve_combat_post_damage" ||
    cleanPacket.type === "resolve_reaction";
  const draft = cloneMatchStateForAction(state, mutatesTerrain, mutatesRosters);
  const hooks = descriptor.buildLifecycleHooks();
  const fail = (reason: string): ApplyMatchActionResult => ({ ok: false, state, awaitingSide: expectedSide, reason });
  const succeed = (summary: string): ApplyMatchActionResult => {
    syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
    if (isSupplyRaidMatch(draft)) {
      syncSupplyRaidVp(draft, ruleset);
    }
    if (isFromBelowMatch(draft)) {
      if (
        !draft.pendingReaction &&
        draft.activeActivation &&
        (cleanPacket.type === "unit_special_action" ||
          cleanPacket.type === "resolve_special_choice")
      ) {
        const spKeys = draft.activeActivation.appliedTriggers
          .filter(
            (t) =>
              t.startsWith("volatile_armed:sp_") ||
              t.startsWith("volatile_armed:scenario_")
          )
          .map((t) => t.slice("volatile_armed:".length));
        for (const k of spKeys) {
          resolveArmedVolatileReactionBlood(
            draft,
            ruleset,
            draft.activeActivation.unitId,
            k
          );
        }
      }
      syncFromBelowOoADropsAndVisuals(draft, ruleset);
    }
    draft.actionLog = [...(draft.actionLog ?? []), cleanPacket as SerializedMatchAction];
    return { ok: true, state: draft, awaitingSide: getAwaitingSide(draft, ruleset), summary };
  };

  // RAW v1.1: AUTOMATIC N shots are a single Shoot ACTION and cannot be split across
  // movement, dashes, spells, or other actions — clear any pending sequence token on non-continuing actions.
  if (
    draft.activeActivation &&
    cleanPacket.type !== "declare_attack" &&
    cleanPacket.type !== "resolve_interrupt" &&
    cleanPacket.type !== "resolve_reaction" &&
    cleanPacket.type !== "resolve_combat_scatter" &&
    cleanPacket.type !== "resolve_combat_pre_injury" &&
    cleanPacket.type !== "resolve_ledge_fall" &&
    cleanPacket.type !== "resolve_combat_post_damage"
  ) {
    clearAutomaticSequenceTriggers(draft.activeActivation.appliedTriggers);
  }

  switch (cleanPacket.type) {
    case "lock_terrain":
      if (draft.scenarioState?.phase !== "terrain_review") return fail("Not in terrain_review phase.");
      lockTerrainAndBeginDzRollOff(draft, { editedManually: cleanPacket.editedManually, builderSide: cleanPacket.builderSide });
      return succeed("Locked terrain and started DZ roll-off.");

    case "swap_dz_sides":
      if (draft.scenarioState?.phase !== "deployment_rolloff") return fail("Not in deployment_rolloff phase.");
      swapDeploymentZoneSides(draft, ruleset, descriptor);
      return succeed("Swapped North ⇄ South Deployment Zones.");

    case "resolve_dz_choice":
      if (draft.scenarioState?.phase !== "deployment_rolloff") return fail("Not in deployment_rolloff phase.");
      resolveDzChoiceAndStartDeployment(draft, ruleset, descriptor, { swapSides: cleanPacket.swapSides, sacrificedUnitIds: cleanPacket.sacrificedUnitIds });
      return succeed(cleanPacket.swapSides ? "Swapped sides and began Deployment." : "Kept sides and began Deployment.");

    case "place_scenario_marker": {
      const res = placePreDeployScenarioMarker(
        draft,
        ruleset,
        descriptor,
        cleanPacket.side,
        { x: cleanPacket.x, y: cleanPacket.y }
      );
      if (!res.ok) return fail(res.reason);
      return succeed(
        res.completed
          ? `Placed ${res.label} — entering Deployment Phase.`
          : `Placed ${res.label} at (${cleanPacket.x.toFixed(1)}", ${cleanPacket.y.toFixed(1)}").`
      );
    }

    case "auto_place_scenario_markers": {
      if (draft.scenarioState?.phase !== "pre_deploy_markers") {
        return fail("Not in pre-deploy markers phase.");
      }
      const res = autoPlaceRemainingPreDeployMarkers(draft, ruleset, descriptor);
      if (!res.ok) return fail(res.reason);
      return succeed(
        `Auto-placed ${res.placedMarkerIds.length} scenario marker(s) — entering Deployment Phase.`
      );
    }

    case "queue_reinforcement": {
      const res = queueUnitToReinforcements(
        draft,
        ruleset,
        descriptor,
        cleanPacket.side,
        cleanPacket.unitId
      );
      if (!res.ok) return fail(res.reason);
      return succeed(`Queued ${cleanPacket.unitId} into Reinforcements.`);
    }

    case "deploy_reinforcement_unit": {
      const depProf = findProfile(draft, cleanPacket.unitId);
      const res = deployReinforcementUnit(draft, ruleset, descriptor, cleanPacket);
      if (!res.ok) return fail(res.reason);
      if (depProf && draft.units[depProf.id]) {
        const du = draft.units[depProf.id];
        if (unitCarriesHolySmoke(depProf, ruleset.catalog)) {
          const useSmoke = cleanPacket.useHolySmoke ?? true;
          const flag = useSmoke ? "holy_smoke" : "holy_smoke_declined";
          if (!du.flags.includes(flag)) du.flags.push(flag);
        }
        if (unitCarriesHolyWaterOfLalibela(depProf, ruleset.catalog)) {
          const useWater = cleanPacket.useHolyWater ?? true;
          const flag = useWater ? "holy_water_lalibela" : "holy_water_declined";
          if (!du.flags.includes(flag)) du.flags.push(flag);
        }
      }
      const postReinforcePhase = draft.scenarioState?.phase as
        | MatchState["scenarioState"]
        | string
        | undefined;
      if (postReinforcePhase === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return succeed(
        `Reinforcement [${depProf?.code ?? cleanPacket.unitId}] entered at (${res.x.toFixed(1)}", ${res.y.toFixed(1)}").`
      );
    }

    case "auto_deploy_reinforcements": {
      if (draft.scenarioState?.phase !== "turn_start_reinforcements") {
        return fail("Not in Turn-Start Reinforcements phase.");
      }
      const placed = autoDeployTurnReinforcements(draft, ruleset, descriptor);
      for (const uid of placed) {
        const dp = findProfile(draft, uid);
        const du = draft.units[uid];
        if (dp && du) {
          if (unitCarriesHolySmoke(dp, ruleset.catalog) && !du.flags.includes("holy_smoke")) {
            du.flags.push("holy_smoke");
          }
          if (
            unitCarriesHolyWaterOfLalibela(dp, ruleset.catalog) &&
            !du.flags.includes("holy_water_lalibela")
          ) {
            du.flags.push("holy_water_lalibela");
          }
        }
      }
      const postReinforcePhase = draft.scenarioState?.phase as
        | MatchState["scenarioState"]
        | string
        | undefined;
      if (postReinforcePhase === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return succeed(`Deployed ${placed.length} Turn ${draft.turn} Reinforcement(s).`);
    }

    case "deploy_unit": {
      const depProf = findProfile(draft, cleanPacket.unitId);
      const res = deployUnitFromBench(draft, ruleset, descriptor, cleanPacket);
      if (res.ok && depProf && draft.units[depProf.id]) {
        const du = draft.units[depProf.id];
        if (unitCarriesHolySmoke(depProf, ruleset.catalog)) {
          const useSmoke = cleanPacket.useHolySmoke ?? true;
          const flag = useSmoke ? "holy_smoke" : "holy_smoke_declined";
          if (!du.flags.includes(flag)) du.flags.push(flag);
        }
        if (unitCarriesHolyWaterOfLalibela(depProf, ruleset.catalog)) {
          const useWater = cleanPacket.useHolyWater ?? true;
          const flag = useWater ? "holy_water_lalibela" : "holy_water_declined";
          if (!du.flags.includes(flag)) du.flags.push(flag);
        }
      }
      if (res.ok && draft.scenarioState?.phase === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return res.ok ? succeed(`Deployed ${cleanPacket.unitId}.`) : fail(res.reason);
    }

    case "select_scenario_post_deploy": {
      const selection: Record<string, unknown> = {};
      if ("assetUnitId" in cleanPacket) {
        selection.assetUnitId = cleanPacket.assetUnitId ?? null;
      }
      if ("markUnitIds" in cleanPacket) {
        selection.markUnitIds = Array.isArray(cleanPacket.markUnitIds)
          ? cleanPacket.markUnitIds
          : [];
      }
      if ("priorityObjectiveId" in cleanPacket) {
        selection.priorityObjectiveId = cleanPacket.priorityObjectiveId ?? null;
      }
      const res = commitScenarioPostDeployChoice(
        draft,
        ruleset,
        descriptor,
        cleanPacket.side,
        selection
      );
      if (!res.ok) return fail(res.reason);
      if (res.bothCompleted && draft.scenarioState?.phase === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return succeed(
        res.bothCompleted
          ? `${draft.rosters[cleanPacket.side].name} locked Secret Intel — Turn 1 Initiative started.`
          : `${draft.rosters[cleanPacket.side].name} locked Secret Intel.`
      );
    }

    case "auto_deploy_remaining": {
      if (draft.scenarioState?.phase !== "deployment") return fail("Not in deployment phase.");
      const placed = autoDeployRemainingUnits(draft, ruleset, descriptor);
      for (const uid of placed) {
        const dp = findProfile(draft, uid);
        const du = draft.units[uid];
        if (!dp || !du) continue;
        if (unitCarriesHolySmoke(dp, ruleset.catalog) && !du.flags.includes("holy_smoke")) {
          du.flags.push("holy_smoke");
        }
        if (
          unitCarriesHolyWaterOfLalibela(dp, ruleset.catalog) &&
          !du.flags.includes("holy_water_lalibela")
        ) {
          du.flags.push("holy_water_lalibela");
        }
      }
      if (placed.length > 0 && (draft.scenarioState?.phase as string) === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return placed.length > 0 ? succeed(`Auto-deployed ${placed.length} model(s).`) : fail("No remaining units could be auto-deployed.");
    }

    case "morphean_mind_decision": {
      const res = applyMorpheanMindDecision(draft, ruleset, cleanPacket);
      return res.ok ? succeed(cleanPacket.giveInitiative ? `Morphean Mind locked ${cleanPacket.lockedEnemyUnitId}.` : "Kept Initiative.") : fail(res.reason);
    }

    case "choose_first_activation": {
      const sotApplied = applyCourtStartOfTurnTicksToDraft(draft, ruleset);
      const res = chooseFirstActivationSide(draft, cleanPacket.firstSide);
      if (res.ok && sotApplied > 0) {
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      }
      return res.ok ? succeed(`Chose ${cleanPacket.firstSide} to activate first.`) : fail(res.reason);
    }

    case "begin_morale_phase":
      if (draft.scenarioState?.phase !== "activation" || draft.activeActivation) return fail("Cannot enter Morale phase right now.");
      if (hasUnactivatedUnitsForSide(draft, ruleset, "south") || hasUnactivatedUnitsForSide(draft, ruleset, "north")) return fail("Unactivated models still remain.");
      beginMoralePhase(draft, ruleset, descriptor);
      return succeed("Entered Morale Phase.");

    case "choose_morale_order": {
      const res = chooseSimultaneousMoraleOrder(draft, cleanPacket.firstSide);
      return res.ok ? succeed(`Ordered ${cleanPacket.firstSide} to roll Morale first.`) : fail(res.reason);
    }

    case "resolve_morale_check": {
      const prevTopId = draft.rollLog[0]?.id ?? null;
      let usedSilver = false;
      if (cleanPacket.mode === "roll" && cleanPacket.usePieceOfSilver) {
        usedSilver = consumeSilverDieForSide(draft, ruleset, cleanPacket.targetSide);
      }
      const res = resolveSideMoraleCheck(draft, ruleset, descriptor, {
        side: cleanPacket.targetSide,
        mode: cleanPacket.mode,
        fixedDieValues: usedSilver ? [6] : undefined,
      });
      const newTop = draft.rollLog[0];
      const moraleFace =
        newTop && newTop.id !== prevTopId && newTop.allDice.length > 0
          ? ` (${formatDiceRollBreakdown({ allDice: newTop.allDice, fixedDieValues: newTop.fixedDieValues, netDiceDiff: newTop.diceMod, total: newTop.total, mode: "action" })})`
          : "";
      return res.ok ? succeed(`Morale (${cleanPacket.targetSide}): ${res.fled ? "FLED" : res.passed ? "PASSED" : "SHAKEN"}${moraleFace}.`) : fail(res.reason);
    }

    case "score_turn_objectives": {
      const res = scoreTurnObjectivesAndAdvance(draft, ruleset, descriptor);
      if (res.ok && !res.gameEnded) {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return res.ok ? succeed(`Scored Turn objectives (+${res.awardedVp.south}S / +${res.awardedVp.north}N).`) : fail(res.reason);
    }

    case "start_activation": {
      if (draft.scenarioState?.phase !== "activation" || draft.activeActivation) return fail("Cannot start activation.");
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      if (!p || !u || p.side !== cleanPacket.side || isUnitNonBlocking(u, ruleset.statusFlags) || u.flags.includes("activated")) {
        return fail("Unit is unavailable for activation.");
      }
      const lock = isUnitLockedByMorpheanMind(draft, ruleset, p.id);
      if (lock.locked) return fail(lock.reason ?? "Unit locked by Morphean Mind.");
      if (u.flags.includes("deferred")) {
        const hasNonDef = draft.rosters[p.side].profiles.some((o) => {
          const ou = draft.units[o.id];
          return ou && !isUnitNonBlocking(ou, ruleset.statusFlags) && !ou.flags.includes("activated") && !ou.flags.includes("deferred");
        });
        if (hasNonDef) return fail("Deferred unit must wait until non-deferred allies activate.");
      }

      const startingDown = u.flags.includes("down");
      const requestedPartnerId =
        cleanPacket.jointPartnerUnitId ?? cleanPacket.fireteamPartnerId ?? null;
      let validPartnerId: string | null = null;
      let partnerSnap: FireteamMemberEconomySnapshot | null = null;
      let jointSpec: ReturnType<typeof validateJointActivationPair> | null = null;
      if (requestedPartnerId) {
        jointSpec = validateJointActivationPair(draft, ruleset, p.id, requestedPartnerId);
        if (!jointSpec.ok) {
          return fail(jointSpec.reason);
        }
        const pp = findProfile(draft, requestedPartnerId)!;
        const pu = draft.units[requestedPartnerId]!;
        validPartnerId = pp.id;
        const pDown = pu.flags.includes("down");
        const pBannerTag = findOpposingBannerOfDesertWindBearer(draft, ruleset, pp.id)
          ? "banner_desert_wind_sandstorm"
          : "banner_desert_wind_clear";
        const pStartTriggers: string[] = [pBannerTag, "ft_partner_hooks_run"];
        if (unitIsUnguidedBlessedFlockCommunicantAtPosition(draft, ruleset, pp.id)) {
          pStartTriggers.push("guidance_risky");
        } else {
          pStartTriggers.push("guidance_guided");
        }
        if (findOpposingWrathfulCherubFaceBearer(draft, ruleset, pp.id)) {
          pStartTriggers.push("cherub_must_retreat");
        }
        partnerSnap = {
          unitId: pp.id, beganActivationDown: pDown, downDecision: pDown ? "pending" : "stood_free", stoodUpFromDown: false,
          movementSlot: null, moveAllowanceInches: computeStandardMoveAllowance(pp, false, pDown, ruleset.catalog, draft, ruleset), moveUsedInches: 0,
          moveActionClosed: false,
          moveStartPose: { x: roundCoord(pu.x), y: roundCoord(pu.y), rot: roundCoord(normalizeDegrees(pu.rot)) },
          chargeTargetIds: [], chargeBonusRoll: null, dashAttempted: false, dashPassed: false, dashFailedEndPending: false,
          dashAllowanceInches: computeDashMoveAllowance(pp, ruleset, false, draft.rosters[pp.side].faction, pDown, draft), dashUsedInches: 0,
          dashActionClosed: false,
          dashStartPose: null, activeDragMode: "idle", shootUsed: false, shootWasAssault: false, shootWasHeavy: false,
          fightUsed: false, spellsCastIds: [], taediumRiskyPending: false, appliedTriggers: pStartTriggers,
        };
      }

      const mainBannerTag = findOpposingBannerOfDesertWindBearer(draft, ruleset, p.id)
        ? "banner_desert_wind_sandstorm"
        : "banner_desert_wind_clear";
      const mainStartTriggers: string[] = [mainBannerTag];
      if (unitIsUnguidedBlessedFlockCommunicantAtPosition(draft, ruleset, p.id)) {
        mainStartTriggers.push("guidance_risky");
      } else {
        mainStartTriggers.push("guidance_guided");
      }
      if (findOpposingWrathfulCherubFaceBearer(draft, ruleset, p.id)) {
        mainStartTriggers.push("cherub_must_retreat");
      }
      draft.activeSide = p.side;
      if (draft.scenarioState?.sideFirstActivationTaken) draft.scenarioState.sideFirstActivationTaken[p.side] = true;
      draft.activeActivation = {
        unitId: p.id, fireteamPartnerId: validPartnerId,
        ...(partnerSnap ? { fireteamPartnerSnapshot: partnerSnap } : {}),
        ...(validPartnerId ? { jointHitTargetIds: [] } : {}),
        beganActivationDown: startingDown, refereeOverride: false, downDecision: startingDown ? "pending" : "stood_free",
        stoodUpFromDown: false, movementSlot: null,
        moveAllowanceInches: computeStandardMoveAllowance(p, false, startingDown, ruleset.catalog, draft, ruleset), moveUsedInches: 0,
        moveActionClosed: false,
        moveStartPose: { x: roundCoord(u.x), y: roundCoord(u.y), rot: roundCoord(normalizeDegrees(u.rot)) },
        chargeTargetIds: [], chargeBonusRoll: null, dashAttempted: false, dashPassed: false, dashFailedEndPending: false,
        dashAllowanceInches: computeDashMoveAllowance(p, ruleset, false, draft.rosters[p.side].faction, startingDown, draft),
        dashUsedInches: 0, dashActionClosed: false, dashStartPose: null, activeDragMode: "idle", shootUsed: false, shootWasAssault: false,
        shootWasHeavy: false, fightUsed: false, spellsCastIds: [], taediumRiskyPending: false, appliedTriggers: mainStartTriggers,
      };
      if (validPartnerId && jointSpec && jointSpec.ok) {
        const pu = draft.units[validPartnerId]!;
        draft.jointActivation = {
          unitIds: [p.id, validPartnerId],
          endPolicy: jointSpec.spec.endPolicy,
          endedUnitIds: [],
          hitsInflictedByUnitId: {
            [p.id]: [],
            [validPartnerId]: [],
          },
          ...(jointSpec.spec.nonRiskyJointRolls ? { nonRiskyJointRolls: true } : {}),
          ruleLabel: jointSpec.spec.ruleLabel,
          preActivationSnapshots: {
            [p.id]: captureUnitResetSnapshot(u),
            [validPartnerId]: captureUnitResetSnapshot(pu),
          },
        };
      } else {
        draft.jointActivation = null;
      }
      const mainEndedAtStart = applyStartOfActivationHooksToUnit(draft, ruleset, descriptor, p.id);
      hooks.onActivationStarted?.({ draft, ruleset, unitId: p.id });
      if (validPartnerId && draft.activeActivation) {
        applyStartOfActivationHooksToUnit(draft, ruleset, descriptor, validPartnerId);
        hooks.onActivationStarted?.({ draft, ruleset, unitId: validPartnerId });
      }
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      const partnerProfForMsg = validPartnerId ? findProfile(draft, validPartnerId) : null;
      return succeed(
        partnerProfForMsg
          ? `Started joint activation (${jointSpec?.ok ? jointSpec.spec.ruleLabel : "Fireteam"}) for [${p.code}] + [${partnerProfForMsg.code}]${mainEndedAtStart ? " (hazard triggered)" : ""}.`
          : `Started activation for [${p.code}].`
      );
    }

    case "join_partner_activation": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      if (draft.pendingReaction) return fail("Cannot join a partner while a reaction is pending.");
      if (act.fireteamPartnerId || draft.jointActivation) {
        return fail("A joint activation partner is already attached.");
      }
      const isUntouched =
        act.movementSlot === null &&
        act.moveUsedInches < 1e-4 &&
        !act.dashAttempted &&
        act.dashUsedInches < 1e-4 &&
        !act.shootUsed &&
        !act.fightUsed &&
        act.spellsCastIds.length === 0;
      if (!isUntouched) {
        return fail("Can only attach a joint partner before moving or taking any ACTION.");
      }
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      if (!p || !u) return fail("Active unit missing.");
      const val = validateJointActivationPair(draft, ruleset, p.id, cleanPacket.partnerUnitId);
      if (!val.ok) return fail(val.reason);
      const pp = findProfile(draft, cleanPacket.partnerUnitId)!;
      const pu = draft.units[cleanPacket.partnerUnitId]!;
      const pDown = pu.flags.includes("down");
      const pBannerTag = findOpposingBannerOfDesertWindBearer(draft, ruleset, pp.id)
        ? "banner_desert_wind_sandstorm"
        : "banner_desert_wind_clear";
      const pStartTriggers: string[] = [pBannerTag, "ft_partner_hooks_run"];
      if (unitIsUnguidedBlessedFlockCommunicantAtPosition(draft, ruleset, pp.id)) {
        pStartTriggers.push("guidance_risky");
      } else {
        pStartTriggers.push("guidance_guided");
      }
      if (findOpposingWrathfulCherubFaceBearer(draft, ruleset, pp.id)) {
        pStartTriggers.push("cherub_must_retreat");
      }
      act.fireteamPartnerId = pp.id;
      act.jointHitTargetIds = [];
      act.fireteamPartnerSnapshot = {
        unitId: pp.id, beganActivationDown: pDown, downDecision: pDown ? "pending" : "stood_free", stoodUpFromDown: false,
        movementSlot: null, moveAllowanceInches: computeStandardMoveAllowance(pp, false, pDown, ruleset.catalog, draft, ruleset), moveUsedInches: 0,
        moveActionClosed: false,
        moveStartPose: { x: roundCoord(pu.x), y: roundCoord(pu.y), rot: roundCoord(normalizeDegrees(pu.rot)) },
        chargeTargetIds: [], chargeBonusRoll: null, dashAttempted: false, dashPassed: false, dashFailedEndPending: false,
        dashAllowanceInches: computeDashMoveAllowance(pp, ruleset, false, draft.rosters[pp.side].faction, pDown, draft), dashUsedInches: 0,
        dashActionClosed: false,
        dashStartPose: null, activeDragMode: "idle", shootUsed: false, shootWasAssault: false, shootWasHeavy: false,
        fightUsed: false, spellsCastIds: [], taediumRiskyPending: false, appliedTriggers: pStartTriggers,
      };
      draft.jointActivation = {
        unitIds: [p.id, pp.id],
        endPolicy: val.spec.endPolicy,
        endedUnitIds: [],
        hitsInflictedByUnitId: {
          [p.id]: [],
          [pp.id]: [],
        },
        ...(val.spec.nonRiskyJointRolls ? { nonRiskyJointRolls: true } : {}),
        ruleLabel: val.spec.ruleLabel,
        preActivationSnapshots: {
          [p.id]: captureUnitResetSnapshot(u),
          [pp.id]: captureUnitResetSnapshot(pu),
        },
      };
      applyStartOfActivationHooksToUnit(draft, ruleset, descriptor, pp.id);
      hooks.onActivationStarted?.({ draft, ruleset, unitId: pp.id });
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(`Joined [${pp.code}] into ${val.spec.ruleLabel} with [${p.code}].`);
    }

    case "stand_up_decision": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      if (!p || !u) return fail("Active unit missing.");
      const eff = cleanPacket.decision === "stay_down" ? "stay_down" : unitStandsUpWithoutPenalty(p, ruleset.catalog) ? "stood_free" : "stood_half";
      if (eff !== "stay_down") {
        const pinningLion = findPinningEnemyLionOfJabir(draft, ruleset, p.id);
        if (pinningLion) {
          return fail(`Pinned by enemy Lion of Jabir [${pinningLion.code}] ≤1" — cannot stand up while Down.`);
        }
        const mammonBearer = findOpposingStandardOfMammonBearer(draft, ruleset, p, u);
        if (mammonBearer) {
          return fail(`Kneel Before Me (Standard of Mammon [${mammonBearer.code}] ≤1") — cannot stand up while Down.`);
        }
      }
      act.downDecision = eff;
      if (eff === "stay_down") {
        if (!u.flags.includes("down")) u.flags.push("down");
        act.stoodUpFromDown = false;
        act.moveAllowanceInches = 0;
        act.dashAllowanceInches = 0;
      } else {
        u.flags = u.flags.filter((f) => f !== "down");
        act.stoodUpFromDown = eff === "stood_half";
        act.moveAllowanceInches = computeStandardMoveAllowance(p, act.stoodUpFromDown, false, ruleset.catalog, draft, ruleset);
        act.dashAllowanceInches = computeDashMoveAllowance(p, ruleset, act.stoodUpFromDown, draft.rosters[p.side].faction, false, draft);
      }
      return succeed(`[${p.code}] Down decision: ${eff}.`);
    }

    case "switch_fireteam_member":
    case "switch_joint_active_unit": {
      const act = draft.activeActivation;
      if (draft.pendingReaction) {
        return fail("Cannot switch joint activation partner while a reaction is pending.");
      }
      const targetPartnerId =
        cleanPacket.type === "switch_joint_active_unit"
          ? cleanPacket.unitId
          : cleanPacket.toUnitId;
      const expectedFromId =
        cleanPacket.type === "switch_joint_active_unit"
          ? act?.unitId
          : cleanPacket.fromUnitId;
      if (
        !act ||
        act.unitId !== expectedFromId ||
        act.fireteamPartnerId !== targetPartnerId ||
        !act.fireteamPartnerSnapshot
      ) {
        return fail("Invalid joint activation partner switch.");
      }
      if (draft.jointActivation?.endedUnitIds.includes(targetPartnerId)) {
        return fail("Joint partner has already ended its activation.");
      }
      const partnerU = draft.units[targetPartnerId];
      const partnerP = findProfile(draft, targetPartnerId);
      if (
        !partnerU ||
        !partnerP ||
        isUnitNonBlocking(partnerU, ruleset.statusFlags) ||
        partnerU.flags.includes("activated")
      ) {
        return fail("Joint activation partner unavailable.");
      }
      if (
        partnerU.flags.includes("down") &&
        !act.fireteamPartnerSnapshot.beganActivationDown
      ) {
        return fail("Cannot switch to partner knocked Down during this activation.");
      }
      const oldSnap = buildFireteamSnapshot(act);
      if (!oldSnap.appliedTriggers.includes("ft_visited")) {
        oldSnap.appliedTriggers.push("ft_visited");
      }
      draft.activeActivation = {
        ...structuredClone(act.fireteamPartnerSnapshot),
        fireteamPartnerId: act.unitId,
        fireteamPartnerSnapshot: oldSnap,
        jointHitTargetIds: [...(act.jointHitTargetIds ?? [])],
        refereeOverride: act.refereeOverride,
        activeDragMode: "idle",
      };
      if (!draft.activeActivation.appliedTriggers.includes("ft_visited")) {
        draft.activeActivation.appliedTriggers.push("ft_visited");
      }
      if (!draft.activeActivation.appliedTriggers.includes("ft_partner_hooks_run")) {
        draft.activeActivation.appliedTriggers.push("ft_partner_hooks_run");
        applyStartOfActivationHooksToUnit(draft, ruleset, descriptor, partnerP.id);
      }
      return succeed(`Switched joint control to [${partnerP.code}].`);
    }

    case "arm_taedium_operandi": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const econ = evaluateActivationEconomy(draft, ruleset, cleanPacket.unitId);
      if (!econ?.taediumStatus.visible || !econ.taediumStatus.enabled || act.taediumRiskyPending) return fail("Taedium Operandi not eligible.");
      closePartnerInProgressMovementOnDraft(draft);
      adjustMarker(draft, ruleset, cleanPacket.unitId, "sin", econ.taediumSinGain);
      act.taediumRiskyPending = true;
      act.appliedTriggers.push("taedium_operandi");
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(`Armed Taedium Operandi (+${econ.taediumSinGain} Sin).`);
    }

    case "break_vessel": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      if (!p || !u || !unitHasChthonicVessel(p, u, ruleset.catalog)) return fail("No unspent Chthonic Vessel.");
      closePartnerInProgressMovementOnDraft(draft);
      const vKey = isFromBelowMatch(draft)
        ? nextVolatileActionInvocationKey(draft, "break_vessel")
        : null;
      if (vKey) armVolatileReactionForAction(draft, ruleset, p.id, vKey);
      u.flags.push("chthonic_vessel_spent");
      adjustMarker(draft, ruleset, p.id, "sin", 2);
      if (vKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, vKey);
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(`[${p.code}] broke Chthonic Vessel (+2 Sin).`);
    }

    case "defer_activation": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      const econ = evaluateActivationEconomy(draft, ruleset, cleanPacket.unitId);
      if (!p || !u || !econ?.deferStatus.enabled || !unitHasEntropysArrow(p, ruleset.catalog)) return fail("Cannot defer activation.");
      const deds = cleanPacket.sinDeductions ?? planDefaultSinDeductions(draft, ruleset, p.side, p.id, 2).deductions;
      if (deds.reduce((s, d) => s + d.amount, 0) < 2) return fail("Insufficient Sin for Entropy's Arrow (requires 2 Sin).");
      for (const d of deds) adjustMarker(draft, ruleset, d.unitId, "sin", -d.amount);
      if (!u.flags.includes("deferred")) u.flags.push("deferred");
      draft.activeActivation = null;
      draft.jointActivation = null;
      if (!draft.matchConfig?.provingGround) {
        const opp = oppositeSide(p.side);
        if (hasUnactivatedUnitsForSide(draft, ruleset, opp)) draft.activeSide = opp;
      }
      return succeed(`[${p.code}] deferred activation via Entropy's Arrow.`);
    }

    case "attempt_dash": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      const econ = evaluateActivationEconomy(draft, ruleset, act.unitId);
      if (!p || !u || !econ?.dashStatus.enabled || act.dashAttempted) return fail("Dash not available.");
      closePartnerInProgressMovementOnDraft(draft);
      const dashVKey = isFromBelowMatch(draft)
        ? nextVolatileActionInvocationKey(draft, "dash")
        : null;
      if (dashVKey) armVolatileReactionForAction(draft, ruleset, p.id, dashVKey);
      if (
        cleanPacket.useHolyDieselBoost &&
        unitHasHolyDieselEngine(p, ruleset.catalog) &&
        !act.appliedTriggers.includes("holy_diesel_dash_armed")
      ) {
        act.appliedTriggers.push("holy_diesel_dash_armed");
      }
      const usesHolyDiesel =
        unitHasHolyDieselEngine(p, ruleset.catalog) &&
        act.appliedTriggers.includes("holy_diesel_dash_armed");
      const dashMods = computeDashRollModifiers(draft, ruleset, p.id);
      let holyDieselBloodNote = "";
      if (usesHolyDiesel) {
        act.appliedTriggers = act.appliedTriggers.filter(
          (k) => k !== "holy_diesel_dash_armed"
        );
        if (!unitHasPilgrimBloodMarkerImmunity(p, ruleset.catalog)) {
          if (unitHasActiveSacrificialLamb(p, u, ruleset.catalog)) {
            u.flags.push("sacrificial_lamb_spent");
            holyDieselBloodNote = " (Holy Diesel: Sacrificial Lamb absorbed +1 Blood)";
          } else {
            adjustMarker(draft, ruleset, p.id, "blood", 1);
            holyDieselBloodNote = " (+1 Blood: Holy Diesel)";
          }
        }
      }
      const bless = Math.max(0, Math.min(u.markers.blessing ?? 0, Math.round(cleanPacket.attackerBlessingSpent ?? 0)));
      if (bless > 0) adjustMarker(draft, ruleset, p.id, "blessing", -bless);
      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      closeInProgressMovementActions(act, "dash");
      act.dashAttempted = true;
      let passed = false;
      let dashFace = "";
      let dashRollEntry: RollLogEntry | null = null;
      const dashDiceModTotal = dashMods.diceMod + bless;
      if (act.charmOfAcediaPending) {
        act.charmOfAcediaPending = false;
        passed = true;
      } else {
        let usedSilver = false;
        if (cleanPacket.usePieceOfSilver) {
          usedSilver = consumeSilverDieForSide(draft, ruleset, p.side);
        }
        const baseRng = nextDeterministicMatchRng(draft, `dash_${p.id}`);
        let mIdx = 0;
        const effRng =
          cleanPacket.manualActionDice && cleanPacket.manualActionDice.length > 0
            ? () => {
                const v = cleanPacket.manualActionDice![mIdx++];
                return typeof v === "number" && v >= 1 && v <= 6
                  ? (Math.round(v) - 0.5) / 6
                  : baseRng();
              }
            : baseRng;
        const entry = rollDicePool({
          rulesetDice: ruleset.dice,
          mode: "action",
          diceMod: dashDiceModTotal,
          fixedDieValues: usedSilver ? [6] : undefined,
          turn: draft.turn,
          actorLabel: `[${p.code}] Dash`,
          rng: effRng,
        });
        dashRollEntry = entry;
        draft.rollLog = [entry, ...draft.rollLog].slice(0, 30);
        passed = entry.outcome !== "FAIL";
        dashFace = formatDiceRollBreakdown({
          allDice: entry.allDice,
          fixedDieValues: entry.fixedDieValues,
          netDiceDiff: entry.diceMod,
          total: entry.total,
          mode: "action",
        });
      }
      const dashFaceTag = dashFace ? ` (${dashFace})` : "";
      if (passed) {
        act.dashPassed = true;
        act.activeDragMode = "dash";
        act.dashStartPose = { x: roundCoord(u.x), y: roundCoord(u.y), rot: roundCoord(normalizeDegrees(u.rot)) };
        hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Dash" });
        return succeed(`[${p.code}] passed Dash${dashFaceTag}${holyDieselBloodNote} — up to ${act.dashAllowanceInches}".`);
      }

      // Observer `Eye of God` on failed Dash Risky Roll
      const dashRollTxId = `dash:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`;
      if (
        dashRollEntry &&
        canOfferEyeOfGodReroll(draft, p, dashRollTxId, ruleset.catalog)
      ) {
        const eyeFrame = buildEyeOfGodInterruptFrame({
          frameId: makeReactionId(draft, "int_eog_dash"),
          rollTxId: dashRollTxId,
          observerProfile: p,
          rollLabel: "Risky Dash",
          failedTotal: dashRollEntry.total,
          poolSummary: describeDicePool("action", dashDiceModTotal).summaryText,
          payload: {
            contextKind: "dash_eye_of_god",
            unitId: p.id,
            diceMod: dashDiceModTotal,
            dashVKey,
            holyDieselBloodNote,
            useUnholyTrinketOnFail: Boolean(cleanPacket.useUnholyTrinketOnFail),
          },
        });
        if (pushInterruptFrame(draft, eyeFrame)) {
          return succeed(`👁 [${p.code}] failed Risky Dash${dashFaceTag}${holyDieselBloodNote} — Eye of God re-roll available.`);
        }
      }

      if (isActiveJointActivationNonRisky(draft, p.id)) {
        if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
        return succeed(`[${p.code}] failed Dash${dashFaceTag}${holyDieselBloodNote} (Plutocracy joint roll: normal Success Roll, Activation continues).`);
      }
      if (unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
        if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
        return succeed(`[${p.code}] failed Risky Dash${dashFaceTag}${holyDieselBloodNote}, but Supreme Pontiff's Crucifix keeps Activation open.`);
      }
      if (cleanPacket.useUnholyTrinketOnFail && unitHasUnholyTrinket(p, u, ruleset.catalog)) {
        u.flags.push("unholy_trinket_spent");
        if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
        return succeed(`[${p.code}] failed Dash${dashFaceTag}${holyDieselBloodNote} but spent Unholy Trinket.`);
      }
      // Blessed Icon / Unholy Trinket interactive Talisman Activation Save
      const dashTalisman = canOfferTalismanActivationSave(draft, ruleset, p, u);
      if (dashTalisman) {
        const talFrame = buildTalismanInterruptFrame({
          frameId: makeReactionId(draft, "int_tal_dash"),
          dedupKey: `talisman_dash:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
          actorProfile: p,
          talisman: dashTalisman,
          failedRollLabel: "Dash",
          payload: {
            contextKind: "dash_talisman",
            unitId: p.id,
            dashVKey,
            holyDieselBloodNote,
          },
        });
        if (pushInterruptFrame(draft, talFrame)) {
          return succeed(`✨ [${p.code}] failed Risky Dash${dashFaceTag}${holyDieselBloodNote} — ${dashTalisman.label} available to keep Activation!`);
        }
      }
      act.dashFailedEndPending = true;
      finishActiveActivation(draft, ruleset, descriptor, p.side);
      return succeed(`[${p.code}] failed Risky Dash${dashFaceTag}${holyDieselBloodNote} — Activation ended.`);
    }

    case "declare_charge": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      const econ = evaluateActivationEconomy(draft, ruleset, act.unitId);
      if (!p || !econ?.chargeStatus.enabled) return fail("Charge not available.");
      closePartnerInProgressMovementOnDraft(draft);

      const candidates = evaluateChargeTargetCandidates(draft, ruleset, p.id);
      const requestedTargetId =
        cleanPacket.targetUnitId ??
        (Array.isArray(cleanPacket.targetUnitIds) && cleanPacket.targetUnitIds.length > 0
          ? cleanPacket.targetUnitIds[0]
          : undefined) ??
        candidates.find((c) => c.eligible)?.targetId ??
        null;
      if (!requestedTargetId) {
        return fail('No legal Charge target within 12" and Line of Sight.');
      }
      const matchedCand = candidates.find((c) => c.targetId === requestedTargetId);
      if (!act.refereeOverride) {
        if (!matchedCand) {
          return fail("Declared Charge target is not an active enemy model.");
        }
        if (!matchedCand.eligible) {
          return fail(
            matchedCand.ineligibleReason ??
              `[${matchedCand.code}] is not a legal Charge target.`
          );
        }
      }

      if (isFromBelowMatch(draft)) {
        const chVKey = nextVolatileActionInvocationKey(draft, "charge");
        armVolatileReactionForAction(draft, ruleset, p.id, chVKey);
      }
      const spec = resolveUnitChargeBonusSpec(p, ruleset.catalog, ruleset, draft);
      const rng = nextDeterministicMatchRng(draft, `charge_${p.id}`);
      const hasManualBonus =
        typeof cleanPacket.manualBonusRoll === "number" &&
        Number.isFinite(cleanPacket.manualBonusRoll);
      let usedSilverOnCharge = false;
      if (
        cleanPacket.usePieceOfSilver &&
        spec.kind === "d6" &&
        !hasManualBonus
      ) {
        usedSilverOnCharge = consumeSilverDieForSide(draft, ruleset, p.side);
      }
      const bonusRoll =
        spec.kind === "heavy_zero"
          ? 0
          : spec.kind === "flat_max"
          ? spec.maxBonusInches
          : hasManualBonus
          ? Math.max(1, Math.min(spec.dieSides, Math.round(cleanPacket.manualBonusRoll!)))
          : usedSilverOnCharge
          ? unitHasShockCharge(p, ruleset.catalog)
            ? Math.max(6, rollD6WithRng(rng))
            : 6
          : spec.kind === "d6"
          ? unitHasShockCharge(p, ruleset.catalog)
            ? Math.max(rollD6WithRng(rng), rollD6WithRng(rng))
            : rollD6WithRng(rng)
          : Math.ceil(rollD6WithRng(rng) / 2);
      if (
        !act.dashAttempted &&
        !act.shootUsed &&
        !act.fightUsed &&
        act.spellsCastIds.length === 0 &&
        act.movementSlot === null &&
        !act.appliedTriggers.includes("first_action_non_charge") &&
        !act.appliedTriggers.includes("first_action_charge")
      ) {
        act.appliedTriggers.push("first_action_charge");
      }
      closeInProgressMovementActions(act, "charge");
      act.movementSlot = "charge";
      act.activeDragMode = "charge";
      act.declaredChargeTargetId = requestedTargetId;
      act.chargeSucceeded = null;
      act.chargeTargetIds = [requestedTargetId];
      act.chargeBonusRoll = bonusRoll;
      act.moveAllowanceInches = computeChargeMoveAllowance(p, ruleset, act.stoodUpFromDown, bonusRoll, false, draft);
      const tgtProf = findProfile(draft, requestedTargetId);
      const tgtCode = matchedCand?.code ?? tgtProf?.code ?? requestedTargetId;
      const silverTag = usedSilverOnCharge ? " [🪙 Silver 6]" : "";

      // Rulebook p. 27: `SKIRMISHER` pre-charge D3" Evade interrupt before charger moves
      if (tgtProf && canUnitSkirmisherEvade(draft, ruleset, tgtProf.id)) {
        const skirmFrame = buildSkirmisherDecideFrame({
          frameId: makeReactionId(draft, "int_skirm"),
          dedupKey: `skirmisher_evade:${draft.turn}:${p.id}:${tgtProf.id}:${draft.rngCursor ?? 0}`,
          chargerProfile: p,
          targetProfile: tgtProf,
          chargeAllowanceInches: act.moveAllowanceInches,
        });
        if (pushInterruptFrame(draft, skirmFrame)) {
          return succeed(
            `[${p.code}] declared Charge → [${tgtCode}] (${act.moveAllowanceInches}"${silverTag}) — [${tgtCode}] SKIRMISHER Evade available!`
          );
        }
      }

      return succeed(`[${p.code}] declared Charge → [${tgtCode}] (${act.moveAllowanceInches}"${silverTag}).`);
    }

    case "move_unit": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      const econ = evaluateActivationEconomy(draft, ruleset, act.unitId);
      if (!p || !u || !econ) return fail("Active unit state missing.");
      const mode = cleanPacket.mode;
      if (
        (mode === "move" && !econ.moveStatus.enabled) ||
        (mode === "charge" && !econ.chargeStatus.enabled) ||
        (mode === "retreat" && !econ.retreatStatus.enabled) ||
        (mode === "dash" &&
          (!act.dashPassed ||
            act.dashAllowanceInches <= 0 ||
            (!act.refereeOverride && Boolean(act.dashActionClosed))))
      ) {
        return fail(`${mode} is locked.`);
      }
      closeInProgressMovementActions(
        act,
        mode === "dash" ? "continue_dash" : "continue_move"
      );

      if (
        isFromBelowMatch(draft) &&
        (mode === "move" || mode === "retreat") &&
        act.moveUsedInches < 1e-4
      ) {
        const mvVKey = nextVolatileActionInvocationKey(draft, mode);
        armVolatileReactionForAction(draft, ruleset, p.id, mvVKey);
      }

      if (mode === "retreat" && act.movementSlot !== "retreat") {
        // Takwin Anqa Bird (Cause Confusion, Sultanate p. 10): engaged enemy must pass Risky Success Roll before retreating or Activation ends
        const anqaBearer = findEngagedAnqaBirdBearer(draft, ruleset, p.id);
        if (anqaBearer) {
          const anqaRoll = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod: u.flags.includes("shell_shocked") ? -1 : 0,
            turn: draft.turn,
            actorLabel: `[${p.code}] Retreat vs Takwin Anqā Bird ([${anqaBearer.code}])`,
            rng: nextDeterministicMatchRng(draft, `anqa_retreat_${p.id}`),
          });
          draft.rollLog = [anqaRoll, ...draft.rollLog].slice(0, 30);
          if (anqaRoll.outcome === "FAIL") {
            finishActiveActivation(draft, ruleset, descriptor, p.side);
            return succeed(`[${p.code}] failed Risky Retreat vs Takwin Anqā Bird ([${anqaBearer.code}]) — Activation ended.`);
          }
        }
        let suppress = false;
        if (cleanPacket.useShadowWalker && unitHasShadowWalker(p, ruleset.catalog)) {
          const swCheck =
            cleanPacket.shadowWalkerSinDeductions &&
            cleanPacket.shadowWalkerSinDeductions.length > 0
              ? validateSinDeductions(
                  draft,
                  ruleset,
                  p.side,
                  p.id,
                  1,
                  cleanPacket.shadowWalkerSinDeductions
                )
              : null;
          if (swCheck && !swCheck.ok) {
            return fail(swCheck.reason ?? "Invalid Shadow-Walker Sin donor.");
          }
          const swDeds = swCheck?.ok
            ? swCheck.deductions
            : planFrontlineFirstSinDeductions(draft, ruleset, p.side, p.id, 1)
                .deductions;
          if (swDeds.reduce((s, d) => s + d.amount, 0) >= 1) {
            let remSw = 1;
            for (const d of swDeds) {
              if (remSw <= 0) break;
              const take = Math.min(remSw, d.amount);
              adjustMarker(draft, ruleset, d.unitId, "sin", -take);
              remSw -= take;
            }
            act.spellsCastIds.push("up_shadowwalker");
            suppress = true;
          }
        }
        if (cleanPacket.awaitFreeStrikes) {
          const collected = collectEligibleRetreatFreeStrikes({
            state: draft,
            ruleset,
            retreatingUnitId: p.id,
            shadowWalkerActive: suppress,
          });
          if (collected.strikesQueue.length > 0) {
            const payload: PendingRetreatFreeStrikePayload = {
              retreatingUnitId: p.id,
              retreatingSide: p.side,
              destination: {
                x: roundCoord(cleanPacket.x),
                y: roundCoord(cleanPacket.y),
                z: typeof cleanPacket.z === "number" ? roundCoord(cleanPacket.z) : u.z,
                rot: normalizeDegrees(cleanPacket.rot ?? u.rot),
              },
              preferClimbDown: Boolean(cleanPacket.preferClimbDown),
              onRetreatHooksApplied: false,
              onRetreatNotes: [],
              strikesQueue: collected.strikesQueue,
              currentIndex: 0,
              anyRollMade: false,
              resolvedSummaries: [],
            };
            draft.pendingReaction = {
              id: makeReactionId(draft, "retreat_free_strike"),
              kind: "retreat_free_strike",
              awaitingSide: oppositeSide(p.side),
              actorUnitId: collected.strikesQueue[0].strikerId,
              targetUnitId: p.id,
              payload: payload as unknown as Record<string, unknown>,
            };
            return succeed(
              `[${p.code}] Retreat staged — awaiting ${collected.strikesQueue.length} Free Strike${
                collected.strikesQueue.length === 1 ? "" : "s"
              }.`
            );
          }
          // 0 eligible strikers: apply one-time on-retreat hooks (Leech Grip / Burning Shame) and execute Retreat immediately
          applyRetreatOnLeaveHooks(draft, ruleset, p.id);
        } else {
          const fsResult = executeRetreatFreeStrikes({
            draft,
            ruleset,
            retreatingUnitId: p.id,
            shadowWalkerActive: suppress,
            rngFactory: (salt) => nextDeterministicMatchRng(draft, salt),
          });
          if (fsResult.haltedByDownOrOoa) {
            act.movementSlot = "retreat";
            if (
              !act.appliedTriggers.includes("first_action_charge") &&
              !act.appliedTriggers.includes("first_action_non_charge")
            ) {
              act.appliedTriggers.push("first_action_non_charge");
            }
            finishActiveActivation(draft, ruleset, descriptor, p.side);
            return succeed(
              fsResult.haltedReason ??
                `[${p.code}] felled by Free Strikes during Retreat.`
            );
          }
        }
      }

      if (
        (mode === "move" || mode === "retreat") &&
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      const maxRemain = mode === "dash" ? Math.max(0, act.dashAllowanceInches - act.dashUsedInches) : Math.max(0, act.moveAllowanceInches - act.moveUsedInches);
      if (maxRemain < 0.05) return fail(`No remaining ${mode} allowance.`);

      const rot = normalizeDegrees(cleanPacket.rot ?? u.rot);
      const blockers = buildActiveBlockers(draft, ruleset, p.id);
      const destPosPreview = {
        x: roundCoord(cleanPacket.x),
        y: roundCoord(cleanPacket.y),
        z: u.z,
        rot,
      };
      const execMoveEval = evaluateMove(draft, p.id, {
        ruleset,
        intent: mode,
        toPoseOverride: destPosPreview,
      });
      const effectiveMoveTerrain = buildEffectiveMoveTerrainForUnit(
        draft,
        p,
        ruleset,
        execMoveEval
      );
      const moveExemptEnemyIds =
        mode === "charge"
          ? act.chargeTargetIds
          : mode === "move" && execMoveEval.ignoresEngagement
          ? execMoveEval.exemptEngagementEnemyIds
          : undefined;
      const declaredChargeId =
        mode === "charge"
          ? act.declaredChargeTargetId ?? act.chargeTargetIds[0] ?? null
          : null;
      const lockedChargeRes =
        mode === "charge" && declaredChargeId && !act.refereeOverride
          ? resolveLockedChargeDestination({
              state: draft,
              ruleset,
              chargerId: p.id,
              targetUnitId: declaredChargeId,
              chargeBudget: maxRemain,
              desiredPos: { x: roundCoord(cleanPacket.x), y: roundCoord(cleanPacket.y) },
              desiredZ: typeof cleanPacket.z === "number" ? roundCoord(cleanPacket.z) : null,
              desiredRot: rot,
              preferClimbDown: cleanPacket.preferClimbDown,
              ignoreDifficultTerrain: execMoveEval.ignoresDifficultTerrain,
              terrainOverride: effectiveMoveTerrain,
            })
          : null;
      const evalPath =
        lockedChargeRes?.evalPath ??
        evaluateMovePath3D({
          rawPoints: [{ x: u.x, y: u.y }, { x: roundCoord(cleanPacket.x), y: roundCoord(cleanPacket.y) }],
          startZ: u.z, rot, base: p.base, effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
          maxMove: maxRemain, effectiveMoveCharacteristic: mode === "dash" ? act.dashAllowanceInches : act.moveAllowanceInches,
          preferClimbDown: cleanPacket.preferClimbDown, fly: p.fly,
          ignoreDifficultTerrain: execMoveEval.ignoresDifficultTerrain,
          autoSnapZ: true, clampToMove: true,
          terrain: effectiveMoveTerrain, movementRules: ruleset.movement, blockers, board: draft.board,
          enemyEngagementBuffer: mode === "retreat" ? undefined : {
            opposingSide: oppositeSide(p.side), bufferInches: ruleset.movement.meleeRangeInches,
            exemptUnitIds: moveExemptEnemyIds,
          },
        });

      const usedBefore = mode === "dash" ? act.dashUsedInches : act.moveUsedInches;
      const prevPos = { x: u.x, y: u.y, z: u.z };

      if (evalPath.gapJumpEvents.length > 0 && !p.fly) {
        const gj = evalPath.gapJumpEvents[0];
        const gjRoll = executeV1GapJump(draft, ruleset, p.id, gj, { failedFallSide: "takeoff", rng: nextDeterministicMatchRng(draft, `gapjump_${p.id}`) });
        if (gjRoll && !gjRoll.passed) {
          if (gjRoll.rollLogEntries.length > 0) draft.rollLog = [gjRoll.rollLogEntries[0], ...draft.rollLog].slice(0, 30);
          draft.pendingReaction = {
            id: makeReactionId(draft, "gap_jump_landing"), kind: "gap_jump_landing", awaitingSide: oppositeSide(p.side),
            actorUnitId: p.id, targetUnitId: p.id, payload: { gapJumpEvent: structuredClone(gj), usedBefore, mode },
          };
          return succeed(`[${p.code}] failed Gap Jump — awaiting opponent landing pick.`);
        }
        if (gjRoll?.passed && gjRoll.rollLogEntries.length > 0) {
          hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Gap Jump" });
        }
      }

      if (evalPath.climbEvents.length > 0 && !p.fly && evalPath.climbEvents[0].requiresRiskyRoll !== false) {
        const clRes = executeV1SheerClimb(draft, ruleset, p.id, evalPath.climbEvents[0], { rng: nextDeterministicMatchRng(draft, `climb_${p.id}`) });
        if (clRes && !clRes.passed) {
          closePartnerInProgressMovementOnDraft(draft);
          if (clRes.relocateTo) {
            u.x = roundCoord(clRes.relocateTo.x);
            u.y = roundCoord(clRes.relocateTo.y);
            u.z = roundCoord(clRes.relocateTo.z);
            snapNonOverlappingSafe(draft, ruleset, p.id, prevPos);
          }
          if (isActiveJointActivationNonRisky(draft, p.id)) {
            return succeed(`[${p.code}] failed Climb (Plutocracy joint roll: normal Success Roll, Activation continues).`);
          }
          if (unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
            return succeed(`[${p.code}] failed Risky Climb, but Supreme Pontiff's Crucifix keeps Activation open.`);
          }
          if (cleanPacket.useUnholyTrinketOnFail && unitHasUnholyTrinket(p, u, ruleset.catalog)) {
            u.flags.push("unholy_trinket_spent");
            return succeed(`[${p.code}] failed Climb but spent Unholy Trinket.`);
          }
          const climbTal = canOfferTalismanActivationSave(draft, ruleset, p, u);
          if (climbTal) {
            const talFrame = buildTalismanInterruptFrame({
              frameId: makeReactionId(draft, "int_tal_climb"),
              dedupKey: `talisman_climb:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
              actorProfile: p,
              talisman: climbTal,
              failedRollLabel: "Sheer Climb",
              payload: { contextKind: "special_talisman", unitId: p.id, actionLabel: "Sheer Climb" },
            });
            if (pushInterruptFrame(draft, talFrame)) {
              return succeed(`✨ [${p.code}] failed Risky Climb — ${climbTal.label} available to keep Activation!`);
            }
          }
          finishActiveActivation(draft, ruleset, descriptor, p.side);
          return succeed(`[${p.code}] failed Risky Climb — Activation ended.`);
        }
        if (clRes?.passed && clRes.rollLogEntries.length > 0) {
          hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Climb" });
        }
      }

      u.x = roundCoord(evalPath.landingPos.x);
      u.y = roundCoord(evalPath.landingPos.y);
      u.z = roundCoord(evalPath.landingZ);
      u.rot = rot;
      snapNonOverlappingSafe(draft, ruleset, p.id, prevPos);

      const supX = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 1, y: 0 });
      const supY = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 0, y: 1 });
      const outOfBounds = u.x < supX - 1e-3 || u.x > draft.board.width - supX + 1e-3 || u.y < supY - 1e-3 || u.y > draft.board.height - supY + 1e-3;
      const trenchClean = isFootprintCleanAgainstSunkenTrenches({ center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }, u.z, draft.terrain, ruleset.movement.trenchTag);
      const overlapsUnit = blockers.some(
        (b) => Math.abs(b.z - u.z) < 2.0 && areBasesOverlapping2D({ center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }, { center: b.center, rot: b.rot, base: b.base })
      );
      if (outOfBounds || !trenchClean || overlapsUnit) {
        return fail(`Move destination invalid (${outOfBounds ? "OOB" : !trenchClean ? "trench rim straddle" : "unit overlap"}).`);
      }

      const disp3D = Math.hypot(u.x - prevPos.x, u.y - prevPos.y, u.z - prevPos.z);
      if (disp3D < 0.02) return fail('Move produced <0.02" displacement.');

      // Rulebook p. 17: Dash can never be used to leave <=1" engagement (Retreat)
      if (mode === "dash") {
        const landedDashEval = evaluateMove(draft, p.id, {
          ruleset,
          intent: "dash",
          fromPoseOverride: prevPos,
          toPoseOverride: { x: u.x, y: u.y, z: u.z, rot: u.rot },
        });
        if (landedDashEval.dashLeavesEngagementBlocked) {
          return fail('Dash cannot be used to leave ≤1" engagement (use Retreat instead).');
        }
      }

      u.flags = stripStealthFlags(
        u.flags.filter((f) => f !== "dug_in" && f !== "fortified")
      );
      closePartnerInProgressMovementOnDraft(draft);
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [p.id] });
      const spent = roundCoord(Math.max(0.01, evalPath.clampedEffectiveDist));
      if (mode === "dash") {
        act.dashUsedInches = roundCoord(usedBefore + spent);
        act.activeDragMode = "dash";
      } else {
        act.movementSlot = mode;
        act.activeDragMode = mode;
        act.moveUsedInches = roundCoord(usedBefore + spent);
        if (mode === "charge" && declaredChargeId) {
          const declProf = findProfile(draft, declaredChargeId);
          const declUnit = draft.units[declaredChargeId];
          let chargeSucceededNow = lockedChargeRes ? lockedChargeRes.chargeSucceeded : true;
          if (declProf && declUnit) {
            const g2 = measureBaseEdgeGap2D(
              { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
              { center: { x: declUnit.x, y: declUnit.y }, rot: declUnit.rot, base: declProf.base }
            ).gap2D;
            const g3 = measureBaseEdgeGap3D(g2, u.z, declUnit.z);
            chargeSucceededNow = g3 <= ruleset.movement.meleeRangeInches + 1e-4;
          }
          act.chargeSucceeded = chargeSucceededNow;
          if (chargeSucceededNow && lockedChargeRes && lockedChargeRes.engagedEnemyIds.length > 0) {
            act.chargeTargetIds = Array.from(
              new Set([declaredChargeId, ...lockedChargeRes.engagedEnemyIds])
            );
          }
        }
      }

      const minDiveDrop =
        ruleset.movement.divingChargeMinDropInches ??
        ruleset.movement.fallMinDropInches ??
        3.0;
      const netChargeDrop = roundCoord(prevPos.z - u.z);
      const flyChargeDrop =
        p.fly &&
        mode === "charge" &&
        netChargeDrop >= minDiveDrop - 1e-4
          ? {
              dropInches: netChargeDrop,
              landingPos: { x: u.x, y: u.y },
              landingZ: u.z,
            }
          : null;
      const steppedChargeDrop =
        !p.fly &&
        mode === "charge" &&
        evalPath.fallEvents.length === 0 &&
        evalPath.climbEvents.length === 0 &&
        evalPath.openClimbEvents.length === 0 &&
        netChargeDrop >= minDiveDrop - 1e-4 &&
        cleanPacket.useDivingCharge !== false
          ? {
              dropInches: netChargeDrop,
              bonusInjuryDice: Math.floor(
                (netChargeDrop + 1e-6) /
                  Math.max(0.1, ruleset.movement.fallBonusDicePerInches ?? 3.0)
              ),
              fromZ: prevPos.z,
              toZ: u.z,
              topLedgePos: { x: prevPos.x, y: prevPos.y },
              fallLandingPos: { x: u.x, y: u.y },
              fallLandingZ: u.z,
              spentInchesAtDrop: spent,
              canClimbDown: false,
            }
          : null;
      const resolvedFallEvent = evalPath.fallEvents[0] ?? steppedChargeDrop;

      if (resolvedFallEvent && !p.fly) {
        const fe = resolvedFallEvent;
        const diveLandPos = fe.fallLandingPos ?? { x: u.x, y: u.y };
        const diveLandZ = fe.fallLandingZ ?? u.z;
        const diveElig =
          mode === "charge"
            ? checkDivingChargeEligibility(draft, ruleset, p.id, {
                dropInches: fe.dropInches,
                fallLandingPos: diveLandPos,
                fallLandingZ: diveLandZ,
                forceChargeContext: true,
              })
            : null;
        const chooseDive =
          Boolean(diveElig?.eligible) && cleanPacket.useDivingCharge !== false;
        const stRes = chooseDive
          ? executeV1DivingCharge(
              draft,
              ruleset,
              p.id,
              {
                dropInches: fe.dropInches,
                landingPos: diveLandPos,
                landingZ: diveLandZ,
                spentInchesAtLanding: fe.spentInchesAtDrop,
              },
              {
                useBlackHeart: cleanPacket.divingChargeUseBlackHeart,
                sinDeductionsOverride: cleanPacket.divingChargeSinDeductions,
                blessingSpent: cleanPacket.divingChargeBlessingSpent,
                bloodSpentByOpponent: cleanPacket.divingChargeBloodSpent,
                infectionSpentByOpponent: cleanPacket.divingChargeInfectionSpent,
                rng: nextDeterministicMatchRng(draft, `dive_${p.id}`),
              }
            )
          : executeV1FallingInjury(draft, ruleset, p.id, fe, {
              rng: nextDeterministicMatchRng(draft, `fall_${p.id}`),
            });
        if (stRes) {
          for (const ded of stRes.extraMarkerDeductions ?? []) {
            if (ded.amount > 0) {
              applySingleUnitDelta(draft, ruleset, {
                unitId: ded.unitId,
                markerDeltas: { [ded.markerId]: -ded.amount },
                addFlags: [],
                removeFlags: [],
              });
            }
          }
          applySingleUnitDelta(draft, ruleset, {
            unitId: p.id,
            markerDeltas: stRes.markerDeltas,
            addFlags: stRes.addFlags,
            removeFlags: stRes.removeFlags,
          });
          if (stRes.setsDivingChargeBonusPending) act.divingChargeBonusPending = true;
          if (stRes.consumesCharmOfAcedia) act.charmOfAcediaPending = false;
          if (stRes.rollLogEntries.length > 0) {
            draft.rollLog = [...stRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
            if (chooseDive && stRes.passed && !stRes.skippedRoll) {
              hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Diving Charge" });
            }
          }
          if (stRes.endsActivation) finishActiveActivation(draft, ruleset, descriptor, p.side);
        }
      } else if (flyChargeDrop && cleanPacket.useDivingCharge !== false) {
        const flyDiveElig = checkDivingChargeEligibility(draft, ruleset, p.id, {
          dropInches: flyChargeDrop.dropInches,
          fallLandingPos: flyChargeDrop.landingPos,
          fallLandingZ: flyChargeDrop.landingZ,
          forceChargeContext: true,
        });
        if (flyDiveElig.eligible) {
          const stRes = executeV1DivingCharge(
            draft,
            ruleset,
            p.id,
            flyChargeDrop,
            {
              useBlackHeart: cleanPacket.divingChargeUseBlackHeart,
              sinDeductionsOverride: cleanPacket.divingChargeSinDeductions,
              blessingSpent: cleanPacket.divingChargeBlessingSpent,
              bloodSpentByOpponent: cleanPacket.divingChargeBloodSpent,
              infectionSpentByOpponent: cleanPacket.divingChargeInfectionSpent,
              rng: nextDeterministicMatchRng(draft, `dive_${p.id}`),
            }
          );
          if (stRes) {
            for (const ded of stRes.extraMarkerDeductions ?? []) {
              if (ded.amount > 0) {
                applySingleUnitDelta(draft, ruleset, {
                  unitId: ded.unitId,
                  markerDeltas: { [ded.markerId]: -ded.amount },
                  addFlags: [],
                  removeFlags: [],
                });
              }
            }
            applySingleUnitDelta(draft, ruleset, {
              unitId: p.id,
              markerDeltas: stRes.markerDeltas,
              addFlags: stRes.addFlags,
              removeFlags: stRes.removeFlags,
            });
            if (stRes.setsDivingChargeBonusPending) act.divingChargeBonusPending = true;
            if (stRes.consumesCharmOfAcedia) act.charmOfAcediaPending = false;
            if (stRes.rollLogEntries.length > 0) {
              draft.rollLog = [...stRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
              if (stRes.passed && !stRes.skippedRoll) {
                hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Diving Charge" });
              }
            }
            if (stRes.endsActivation) finishActiveActivation(draft, ruleset, descriptor, p.side);
          }
        }
      }

      if (evalPath.dangerousTerrainEvents.length > 0 && draft.activeActivation) {
        const dtRes = executeV1DangerousTerrain(draft, ruleset, p.id, evalPath.dangerousTerrainEvents[0], "move_entry", { rng: nextDeterministicMatchRng(draft, `danger_${p.id}`) });
        if (dtRes) {
          applySingleUnitDelta(draft, ruleset, { unitId: p.id, markerDeltas: dtRes.markerDeltas, addFlags: dtRes.addFlags, removeFlags: dtRes.removeFlags });
          if (dtRes.endsActivation) finishActiveActivation(draft, ruleset, descriptor, p.side);
        }
      }

      // If unit went OoA from Fall / Dangerous Terrain, fire Dark Blessing / Fiery Exodus / Armour of Cobar
      if (u.flags.includes("ooa")) {
        const fiery = findHellboundSoulContractVictims(draft, ruleset, p, u);
        for (const v of fiery) adjustMarker(draft, ruleset, v.unitId, "blood", 1);
        const darkRec = findDarkBlessingRecipient(draft, ruleset, p, u);
        if (darkRec) adjustMarker(draft, ruleset, darkRec.unitId, "blessing", 1);
        for (const cb of findFriendlyArmourOfCobarBearers(draft, ruleset, p.side, p.id)) {
          adjustMarker(draft, ruleset, cb.unitId, "blessing", 1);
        }
      }

      // Knights of Avarice `Standard of Mammon` (`Kneel Before Me`, HL p. 16): enemy finishing a Charge <=1" must pass Success Roll or be marked Down
      if (
        mode === "charge" &&
        !isUnitNonBlocking(u, ruleset.statusFlags) &&
        !u.flags.includes("down")
      ) {
        const mammonBearer = findOpposingStandardOfMammonBearer(draft, ruleset, p, u);
        if (mammonBearer) {
          let mMod = 0;
          const staffB = evaluateBlasphemousStaffRollBonus(p, ruleset.catalog, "mammon_charge_test");
          mMod += staffB.diceMod;
          if (findOpposingUnholyHymnsBearer(draft, ruleset, p.id)) mMod -= 1;
          if (u.flags.includes("shell_shocked")) mMod -= 1;
          const rngM = nextDeterministicMatchRng(draft, `mammon_charge_${p.id}`);
          let mIdx = 0;
          const effRngM =
            cleanPacket.manualMammonChargeDice && cleanPacket.manualMammonChargeDice.length > 0
              ? () => {
                  const d = cleanPacket.manualMammonChargeDice![mIdx++];
                  return typeof d === "number" && d >= 1 && d <= 6 ? (Math.round(d) - 0.5) / 6 : rngM();
                }
              : rngM;
          const mRoll = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod: mMod,
            turn: draft.turn,
            actorLabel: `[${p.code}] Kneel Before Me vs [${mammonBearer.code}]`,
            rng: effRngM,
          });
          draft.rollLog = [mRoll, ...draft.rollLog].slice(0, 30);
          if (mRoll.outcome === "FAIL") {
            u.flags.push("down");
            u.flags = u.flags.filter((f) => f !== "dug_in" && f !== "fortified");
          }
        }
      }

      hooks.onUnitMoveCommitted?.({
        draft,
        before: state,
        ruleset,
        unitId: p.id,
        mode,
        spentInches: spent,
        pathPoints:
          evalPath.clampedPath && evalPath.clampedPath.length > 0
            ? evalPath.clampedPath
            : [
                { x: prevPos.x, y: prevPos.y },
                { x: u.x, y: u.y },
              ],
      });
      if (isFromBelowMatch(draft) && !draft.pendingReaction) {
        flushAllArmedVolatileReactionBlood(draft, ruleset, p.id);
      }
      checkImmediateTableWipe(draft, ruleset, descriptor);
      if (mode === "charge" && act.chargeSucceeded === false) {
        const shortBy = lockedChargeRes?.shortByInches ?? 0.1;
        return succeed(
          `[${p.code}] Charge Failed (short by ${shortBy.toFixed(1)}") — advanced ${spent.toFixed(1)}" toward target.`
        );
      }
      return succeed(`[${p.code}] ${mode} ${spent.toFixed(1)}" to (${u.x.toFixed(1)}, ${u.y.toFixed(1)}, z=${u.z.toFixed(1)}).`);
    }

    case "cast_left_hand_path": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      const lhpVKey = isFromBelowMatch(draft)
        ? nextVolatileActionInvocationKey(draft, "spell_lhp")
        : null;
      if (lhpVKey && p) armVolatileReactionForAction(draft, ruleset, p.id, lhpVKey);
      if (!p || !u || !unitHasLeftHandPath(p, ruleset.catalog)) {
        return fail("Unit does not have the Left-Hand Path Goetic Spell.");
      }
      const actionKind = cleanPacket.actionKind;
      if (actionKind !== "move" && actionKind !== "dash") {
        return fail("Left-Hand Path can only be cast during a Move or Dash ACTION.");
      }

      const avail = evaluateLeftHandPathAvailability(draft, ruleset, p.id);
      if (actionKind === "move" && !avail.canUseMove) {
        return fail(
          avail.blockedReason ??
            "Left-Hand Path cannot be cast during Move right now (never during Charge or Retreat)."
        );
      }
      if (actionKind === "dash" && !avail.canUseDash) {
        return fail(
          avail.blockedReason ??
            "Left-Hand Path during Dash requires a passed Dash ACTION with remaining budget."
        );
      }

      // Optional mid-Move/Dash pre-teleport step (e.g. interrupting after d_used inches)
      let originPos = { x: u.x, y: u.y, z: u.z };
      let preSpent = 0;
      if (cleanPacket.preTeleportMoveTo) {
        const pre = cleanPacket.preTeleportMoveTo;
        const maxRem =
          actionKind === "dash"
            ? Math.max(0, act.dashAllowanceInches - act.dashUsedInches)
            : Math.max(0, act.moveAllowanceInches - act.moveUsedInches);
        const computedPre =
          typeof pre.spentInches === "number" && Number.isFinite(pre.spentInches)
            ? roundCoord(Math.max(0, pre.spentInches))
            : roundCoord(
                Math.hypot(
                  pre.x - u.x,
                  pre.y - u.y,
                  (pre.z ?? u.z) - u.z
                )
              );
        if (computedPre > maxRem + 1e-4) {
          return fail(
            `Pre-teleport movement (${computedPre.toFixed(1)}") exceeds remaining ${actionKind} budget (${maxRem.toFixed(1)}").`
          );
        }
        preSpent = computedPre;
        originPos = {
          x: roundCoord(pre.x),
          y: roundCoord(pre.y),
          z: roundCoord(pre.z ?? u.z),
        };
      }

      // Validate destination (<= 24.0" base-to-base, terrain contact, > 1.0" from enemies, no overlap/trench-rim straddle)
      const destCheck = validateLeftHandPathDestination({
        state: draft,
        ruleset,
        unitId: p.id,
        candidatePos: { x: cleanPacket.x, y: cleanPacket.y },
        explicitZ: cleanPacket.z,
        rot: cleanPacket.rot,
        originPos,
      });
      if (!destCheck.valid) {
        return fail(destCheck.reason ?? "Illegal Left-Hand Path destination.");
      }

      // Validate & deduct 2 Sin
      const sinDeds =
        cleanPacket.sinDeductions && cleanPacket.sinDeductions.length > 0
          ? validateSinDeductions(
              draft,
              ruleset,
              p.side,
              p.id,
              LEFT_HAND_PATH_SIN_COST,
              cleanPacket.sinDeductions
            )
          : (() => {
              const plan = planFrontlineFirstSinDeductions(
                draft,
                ruleset,
                p.side,
                p.id,
                LEFT_HAND_PATH_SIN_COST
              );
              return plan.canAfford
                ? { ok: true as const, deductions: plan.deductions }
                : {
                    ok: false as const,
                    reason: `Insufficient Sin for Left-Hand Path (requires ${LEFT_HAND_PATH_SIN_COST}, ${plan.totalAvailable} available).`,
                    deductions: [],
                  };
            })();
      if (!sinDeds.ok) {
        return fail(sinDeds.reason ?? "Insufficient Sin for Left-Hand Path.");
      }

      let remSin = LEFT_HAND_PATH_SIN_COST;
      for (const d of sinDeds.deductions) {
        if (remSin <= 0) break;
        const take = Math.min(remSin, d.amount);
        adjustMarker(draft, ruleset, d.unitId, "sin", -take);
        remSin -= take;
      }

      const nextRot = roundCoord(normalizeDegrees(cleanPacket.rot ?? u.rot));
      u.x = destCheck.destPos.x;
      u.y = destCheck.destPos.y;
      u.z = destCheck.destPos.z;
      u.rot = nextRot;
      u.flags = stripStealthFlags(
        u.flags.filter((f) => f !== "dug_in" && f !== "fortified")
      );
      closePartnerInProgressMovementOnDraft(draft);
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [p.id] });
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === p.id) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }

      act.spellsCastIds.push(LEFT_HAND_PATH_SPELL_ID);
      if (actionKind === "dash") {
        act.activeDragMode = "dash";
        act.dashUsedInches = roundCoord(
          Math.min(act.dashAllowanceInches, act.dashUsedInches + preSpent)
        );
        act.dashStartPose = { x: u.x, y: u.y, rot: nextRot };
      } else {
        act.movementSlot = "move";
        act.activeDragMode = "move";
        act.moveUsedInches = roundCoord(
          Math.min(act.moveAllowanceInches, act.moveUsedInches + preSpent)
        );
        act.moveStartPose = { x: u.x, y: u.y, rot: nextRot };
      }

      if (lhpVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, lhpVKey);
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      const remAfter =
        actionKind === "dash"
          ? Math.max(0, roundCoord(act.dashAllowanceInches - act.dashUsedInches))
          : Math.max(0, roundCoord(act.moveAllowanceInches - act.moveUsedInches));
      return succeed(
        `[${p.code}] cast Left-Hand Path (−2 Sin, ${destCheck.gap3DFromOrigin.toFixed(
          1
        )}" onto ${destCheck.contactTerrainLabel ?? "terrain"}, ${remAfter.toFixed(
          1
        )}" ${actionKind} left).`
      );
    }

    case "cast_slavemaster": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId || act.spellsCastIds.includes("up_slavemaster")) return fail("Slavemaster unavailable.");
      const caster = findProfile(draft, cleanPacket.unitId);
      const casterU = draft.units[cleanPacket.unitId];
      const yf = findProfile(draft, cleanPacket.yokeFiendId);
      const yfU = draft.units[cleanPacket.yokeFiendId];
      if (!caster || !casterU || !unitHasSlavemaster(caster, ruleset.catalog) || !yf || !yfU || yf.side !== caster.side || isUnitNonBlocking(yfU, ruleset.statusFlags)) {
        return fail("Invalid Slavemaster caster or Yoke Fiend.");
      }
      const g2 = measureBaseEdgeGap2D({ center: { x: casterU.x, y: casterU.y }, rot: casterU.rot, base: caster.base }, { center: { x: yfU.x, y: yfU.y }, rot: yfU.rot, base: yf.base }).gap2D;
      if (measureBaseEdgeGap3D(g2, casterU.z, yfU.z) > 18.0 + 1e-4) return fail('Yoke Fiend beyond 18".');
      const deds = cleanPacket.sinDeductions ?? planDefaultSinDeductions(draft, ruleset, caster.side, caster.id, 1).deductions;
      if (deds.reduce((s, d) => s + d.amount, 0) < 1) return fail("Insufficient Sin for Slavemaster (requires 1 Sin).");
      for (const d of deds) adjustMarker(draft, ruleset, d.unitId, "sin", -d.amount);
      const smVKey = isFromBelowMatch(draft)
        ? nextVolatileActionInvocationKey(draft, "spell_slavemaster")
        : null;
      if (smVKey) armVolatileReactionForAction(draft, ruleset, caster.id, smVKey);
      if (spellUsesCastSpellAction("up_slavemaster", ruleset.catalog)) {
        closeInProgressMovementActions(act, "cast_spell");
      }
      act.spellsCastIds.push("up_slavemaster");

      if (cleanPacket.command === "sacrifice") {
        if (!yfU.flags.includes("ooa")) yfU.flags.push("ooa");
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(`[${caster.code}] cast Slavemaster (Sacrifice [${yf.code}]).`);
      }
      if (cleanPacket.command === "fight" && cleanPacket.targetUnitId) {
        const yfOpt = extractUnitCombatActions(draft, ruleset, yf.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "fight" && a.enabled);
        if (!yfOpt) return fail("Yoke Fiend has no melee attack.");
        const plan = executeCombatSubAttack({
          state: draft, ruleset, attackerId: yf.id, action: yfOpt, targetUnitId: cleanPacket.targetUnitId,
          rng: nextDeterministicMatchRng(draft, `slave_fight_${yf.id}`),
        });
        if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Slavemaster Fight.");
        commitCombatPlanWithInterrupts({ draft, before: state, ruleset, descriptor, attackerId: yf.id, action: yfOpt, plan });
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        return succeed(`[${caster.code}] cast Slavemaster (Fight [${yf.code}]).`);
      }
      if (cleanPacket.command === "shoot" && cleanPacket.targetUnitId) {
        const yfOpt = extractUnitCombatActions(draft, ruleset, yf.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "shoot" && a.enabled);
        if (!yfOpt) return fail("Yoke Fiend has no ranged attack.");
        const plan = executeCombatSubAttack({
          state: draft, ruleset, attackerId: yf.id, action: yfOpt, targetUnitId: cleanPacket.targetUnitId,
          rng: nextDeterministicMatchRng(draft, `slave_shoot_${yf.id}`),
        });
        if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Slavemaster Shoot.");
        commitCombatPlanWithInterrupts({ draft, before: state, ruleset, descriptor, attackerId: yf.id, action: yfOpt, plan });
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        return succeed(`[${caster.code}] cast Slavemaster (Shoot [${yf.code}]).`);
      }
      if (cleanPacket.command === "move" && cleanPacket.moveTo) {
        const prevYf = { x: yfU.x, y: yfU.y, z: yfU.z };
        const ev = evaluateMovePath3D({
          rawPoints: [{ x: yfU.x, y: yfU.y }, { x: cleanPacket.moveTo.x, y: cleanPacket.moveTo.y }],
          startZ: yfU.z, rot: yfU.rot, base: yf.base, effHeight: getEffectiveSilhouetteHeight(yf, yfU, ruleset.statusFlags),
          maxMove: yf.move, fly: yf.fly, autoSnapZ: true, clampToMove: true, terrain: draft.terrain,
          movementRules: ruleset.movement, blockers: buildActiveBlockers(draft, ruleset, yf.id), board: draft.board,
          enemyEngagementBuffer: { opposingSide: oppositeSide(yf.side), bufferInches: ruleset.movement.meleeRangeInches },
        });
        yfU.x = roundCoord(ev.landingPos.x);
        yfU.y = roundCoord(ev.landingPos.y);
        yfU.z = roundCoord(ev.landingZ);
        snapNonOverlappingSafe(draft, ruleset, yf.id, prevYf);
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        return succeed(`[${caster.code}] cast Slavemaster (Move [${yf.code}]).`);
      }
      return fail("Unsupported Slavemaster command.");
    }

    case "declare_attack": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Attacker is not active.");
      const attackerProf = findProfile(draft, cleanPacket.unitId);
      if (!attackerProf) return fail("Attacker profile missing.");
      const activeSeqForLookup = parseActiveAutomaticSequence(act.appliedTriggers);
      const action = extractUnitCombatActions(draft, ruleset, cleanPacket.unitId, {
        activeSequenceActionKey: activeSeqForLookup?.actionKey,
      }).find((a) => a.actionKey === cleanPacket.actionKey);
      if (!action || !action.enabled) return fail(action?.disabledReason ?? "Combat action unavailable.");

      // Micro-Guardrail #2: per-invocation Volatile Reaction arming (skipping only Off-Hand continuation
      // of an already-started Fight ACTION; legal 2nd Shoot / Cast Spell invocations each get a fresh key!)
      const isOffHandFightContinuation =
        action.actionMode === "fight" &&
        !action.isTrampleAction &&
        act.fightUsed;
      const atkVolatileKey =
        isFromBelowMatch(draft) && !isOffHandFightContinuation
          ? nextVolatileActionInvocationKey(
              draft,
              action.isTrampleAction ? "special_trample" : action.actionMode
            )
          : null;
      if (atkVolatileKey) {
        armVolatileReactionForAction(draft, ruleset, attackerProf.id, atkVolatileKey);
      }

      if (cleanPacket.targetScenarioMarkerId) {
        const check = validateSupplyCacheAttackTarget({
          state: draft,
          ruleset,
          attackerId: cleanPacket.unitId,
          action,
          cacheId: cleanPacket.targetScenarioMarkerId,
        });
        if (!check.ok) return fail(check.reason);
        closeInProgressMovementActions(
          act,
          action.actionMode === "shoot" ? "shoot" : "fight"
        );

        const isBotSide =
          resolveSideController(draft, attackerProf.side) === "bot";
        const subTotal =
          action.canAutocannonFullAuto &&
          cleanPacket.toggles?.useAutocannonFullAuto
            ? 5
            : Math.max(1, action.subAttackCount);
        const maxSwings = isBotSide ? subTotal : 1;

        let destroyed = false;
        let lastLabel = check.cache.label;
        let lastSummary = `[${attackerProf.code}] attacked ${check.cache.label} (MISS)`;

        for (let swing = 1; swing <= maxSwings; swing++) {
          const mkRes = executeDirectAttackAgainstScenarioMarker({
            state: draft,
            ruleset,
            attackerId: cleanPacket.unitId,
            action,
            markerLabel: check.cache.label,
            distanceInches: check.distanceInches,
            isLongRange: check.isLongRange,
            isElevatedPosition: check.isElevatedPosition,
            toggles: cleanPacket.toggles,
            manualActionDice: swing === 1 ? cleanPacket.manualActionDice : undefined,
            rng: nextDeterministicMatchRng(
              draft,
              `scmarker_${cleanPacket.unitId}_${swing}`
            ),
          });
          if (mkRes.blessingSpent > 0) {
            adjustMarker(draft, ruleset, attackerProf.id, "blessing", -mkRes.blessingSpent);
          }
          if (mkRes.bloodSpentByOpponent > 0) {
            adjustMarker(draft, ruleset, attackerProf.id, "blood", -mkRes.bloodSpentByOpponent);
          }
          if (mkRes.infectionSpentByOpponent > 0) {
            adjustMarker(draft, ruleset, attackerProf.id, "infection", -mkRes.infectionSpentByOpponent);
          }
          if (mkRes.taediumTriggered) {
            act.taediumRiskyPending = false;
            if (!act.appliedTriggers.includes("taedium_operandi")) {
              act.appliedTriggers.push("taedium_operandi");
            }
            adjustMarker(draft, ruleset, attackerProf.id, "sin", 2);
          }
          if (mkRes.combatLogEntry) {
            draft.combatLog = [mkRes.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
          }
          if (mkRes.rollLogEntries.length > 0) {
            draft.rollLog = [...mkRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
          }

          if (mkRes.hit) {
            const destRes = destroySupplyCacheOnHit(
              draft,
              ruleset,
              attackerProf.id,
              check.cache.id
            );
            if (destRes.ok) {
              destroyed = true;
              lastLabel = destRes.cacheLabel;
              lastSummary = `[${attackerProf.code}] destroyed ${destRes.cacheLabel} (+1 VP)!`;
            }
            break;
          }

          if (mkRes.isFumble) {
            const uSelf = draft.units[attackerProf.id];
            if (uSelf && !uSelf.flags.includes("down")) {
              uSelf.flags.push("down");
            }
            act.dashFailedEndPending = true;
            lastSummary = `[${attackerProf.code}] FUMBLED attack vs ${check.cache.label} — knocked Down & Activation ends!`;
            break;
          }

          if (mkRes.riskyFailedEndActivation) {
            const hasTrinket =
              cleanPacket.toggles?.useUnholyTrinketOnFail &&
              unitHasUnholyTrinket(attackerProf, draft.units[attackerProf.id]!, ruleset.catalog);
            if (hasTrinket) {
              draft.units[attackerProf.id]!.flags.push("unholy_trinket_spent");
              lastSummary = `[${attackerProf.code}] missed ${check.cache.label} (Unholy Trinket kept Activation open).`;
            } else {
              act.dashFailedEndPending = true;
              lastSummary = `[${attackerProf.code}] failed Risky attack vs ${check.cache.label} — Activation ends!`;
              break;
            }
          }
        }

        // Mark slot usage, RELOAD, CONSUMABLE cleanly (Guardrail #3: no dangling marker lock)
        if (action.actionMode === "shoot") {
          act.shootUsed = true;
          act.shootWasAssault = action.parsed.hasAssault;
          act.shootWasHeavy = action.parsed.hasHeavy;
        } else if (action.actionMode === "fight") {
          act.fightUsed = true;
          act.fightWeaponsUsed = [...(act.fightWeaponsUsed ?? []), action.slotKey];
        }
        const eqDef = ruleset.catalog.equipment[action.sourceId.toLowerCase()];
        if (
          eqDef &&
          [...(eqDef.keywords ?? []), ...(eqDef.modifiers ?? [])].some(
            (k) => k.trim().toUpperCase() === "CONSUMABLE"
          )
        ) {
          const consKey = `consumable_used:${action.slotKey}`;
          if (!act.appliedTriggers.includes(consKey)) {
            act.appliedTriggers.push(consKey);
          }
        }
        if (action.parsed.hasReload) {
          act.reloadEndPending = true;
        }
        if (atkVolatileKey) {
          resolveArmedVolatileReactionBlood(draft, ruleset, attackerProf.id, atkVolatileKey);
        }
        if (isSupplyRaidMatch(draft)) {
          syncSupplyRaidVp(draft, ruleset);
        }
        if (act.reloadEndPending || act.dashFailedEndPending) {
          finishActiveActivation(draft, ruleset, descriptor, attackerProf.side);
        }
        return succeed(destroyed ? lastSummary : lastSummary || `[${attackerProf.code}] missed ${lastLabel}.`);
      }

      if (cleanPacket.shrineTerrainId) {
        const shRes = executeDirectAttackAgainstFieldShrine({
          state: draft, ruleset, attackerId: cleanPacket.unitId, action, shrineTerrainId: cleanPacket.shrineTerrainId,
          rng: nextDeterministicMatchRng(draft, `shrine_${cleanPacket.unitId}`),
        });
        if (!shRes.legal) return fail(shRes.illegalReason ?? "Illegal Field Shrine attack.");
        closeInProgressMovementActions(
          act,
          action.actionMode === "shoot" ? "shoot" : "fight"
        );
        if (shRes.removedTerrainIds.length > 0) {
          const rem = new Set(shRes.removedTerrainIds);
          draft.terrain = draft.terrain.filter((t) => !rem.has(t.id));
        }
        if (action.actionMode === "shoot") {
          act.shootUsed = true;
          act.shootWasAssault = action.parsed.hasAssault;
          act.shootWasHeavy = action.parsed.hasHeavy;
        } else if (action.actionMode === "fight") {
          act.fightUsed = true;
          act.fightWeaponsUsed = [...(act.fightWeaponsUsed ?? []), action.slotKey];
        }
        if (shRes.combatLogEntry) draft.combatLog = [shRes.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
        if (shRes.rollLogEntries.length > 0) draft.rollLog = [...shRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
        if (atkVolatileKey) resolveArmedVolatileReactionBlood(draft, ruleset, attackerProf.id, atkVolatileKey);
        return succeed(`[${attackerProf.code}] attacked Field Shrine (${shRes.hit ? "DESTROYED" : "MISS"}).`);
      }

      const botAttackingHuman =
        Boolean(draft.matchConfig?.controllers) &&
        resolveSideController(draft, attackerProf.side) === "bot" &&
        resolveSideController(draft, oppositeSide(attackerProf.side)) === "human";
      if (cleanPacket.multiStep === true || botAttackingHuman) {
        const hadActiveBeforeMs = Boolean(draft.activeActivation?.unitId === attackerProf.id);
        const activeAutoSeq = parseActiveAutomaticSequence(
          draft.activeActivation?.appliedTriggers
        );
        const isResumingAutoSeq = Boolean(
          activeAutoSeq && activeAutoSeq.actionKey === action.actionKey
        );
        if (
          draft.activeActivation &&
          activeAutoSeq &&
          activeAutoSeq.actionKey !== action.actionKey
        ) {
          clearAutomaticSequenceTriggers(draft.activeActivation.appliedTriggers);
        }
        const startSubIdx = isResumingAutoSeq ? activeAutoSeq!.nextSubAttackIndex : 1;
        const subTotal = isResumingAutoSeq
          ? activeAutoSeq!.subAttackTotal
          : action.canExcruciate && cleanPacket.toggles?.useExcruciate
          ? 2
          : action.canAutocannonFullAuto &&
            cleanPacket.toggles?.useAutocannonFullAuto
          ? 5
          : action.subAttackCount;
        const atkIsBot =
          resolveSideController(draft, attackerProf.side) === "bot";
        // For Bot AUTOMATIC N ranged bursts vs Human, fire 1 shot per beat so each shot gets
        // crisp pacing, fresh target/Blood evaluation, and seamless Step-2 pause continuation via `auto_seq:`.
        const maxSwingsEnd =
          atkIsBot && action.actionMode === "shoot" && subTotal > 1
            ? startSubIdx
            : atkIsBot
            ? subTotal
            : startSubIdx;
        let curDraft = draft;
        let lastToast = `[${attackerProf.code}] used ${action.shortLabel}`;
        let msFinished = false;
        let curTargetId = cleanPacket.targetUnitId;
        let prevTargetId: string | null = isResumingAutoSeq
          ? activeAutoSeq!.previousTargetUnitId
          : cleanPacket.targetUnitId ?? null;
        let prevTargetPos: { x: number; y: number; z: number } | null =
          isResumingAutoSeq
            ? activeAutoSeq!.previousTargetPos
            : cleanPacket.targetUnitId && curDraft.units[cleanPacket.targetUnitId]
            ? {
                x: curDraft.units[cleanPacket.targetUnitId].x,
                y: curDraft.units[cleanPacket.targetUnitId].y,
                z: curDraft.units[cleanPacket.targetUnitId].z,
              }
            : null;
        for (let subIdx = startSubIdx; subIdx <= maxSwingsEnd; subIdx++) {
          if (subIdx > startSubIdx && curTargetId) {
            const tu = curDraft.units[curTargetId];
            if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) {
              if (action.actionMode !== "shoot") break;
              const nextTgt = pickNextAutomaticSubAttackTarget({
                state: curDraft,
                ruleset,
                attackerProf,
                action,
                previousTargetUnitId: prevTargetId,
                previousTargetPos: prevTargetPos,
              });
              if (!nextTgt) break;
              curTargetId = nextTgt;
            }
          }
          const stepToggles =
            subIdx > startSubIdx
              ? stripOneShotSubAttackToggles(
                  cleanPacket.toggles as CombatAttackToggles | undefined,
                  prevTargetId
                )
              : isResumingAutoSeq && prevTargetId
              ? {
                  ...(cleanPacket.toggles as CombatAttackToggles | undefined),
                  previousTargetId: prevTargetId,
                }
              : (cleanPacket.toggles as CombatAttackToggles | undefined);
          const msRes = startMultiStepCombatSubAttack({
            state: curDraft,
            ruleset,
            attackerId: attackerProf.id,
            action,
            targetUnitId: curTargetId,
            extraTargetUnitIds: cleanPacket.extraTargetUnitIds,
            targetPoint: cleanPacket.targetPoint,
            toggles: stepToggles,
            perTargetModifiers:
              subIdx === startSubIdx
                ? cleanPacket.perTargetModifiers ??
                  cleanPacket.toggles?.perTargetModifiers
                : undefined,
            sinDeductionsOverride:
              subIdx === startSubIdx
                ? cleanPacket.sinDeductionsOverride
                : undefined,
            bloodMagicSinDeductions:
              subIdx === startSubIdx
                ? cleanPacket.bloodMagicSinDeductions
                : undefined,
            manualActionDice:
              subIdx === startSubIdx ? cleanPacket.manualActionDice : undefined,
            manualInjuryDice:
              subIdx === startSubIdx ? cleanPacket.manualInjuryDice : undefined,
            useUnholyTrinketOnFail: cleanPacket.toggles?.useUnholyTrinketOnFail,
            subAttackIndex: subIdx,
            subAttackTotal: subTotal,
            rng: nextDeterministicMatchRng(
              curDraft,
              `ms_atk_${attackerProf.id}_s${subIdx}`
            ),
          });
          if (!msRes.ok) {
            return fail(msRes.reason ?? "Illegal attack.");
          }
          curDraft = msRes.state;
          lastToast = msRes.toastMessage;
          if (curTargetId && curDraft.units[curTargetId]) {
            prevTargetId = curTargetId;
            prevTargetPos = {
              x: curDraft.units[curTargetId].x,
              y: curDraft.units[curTargetId].y,
              z: curDraft.units[curTargetId].z,
            };
          }
          if (msRes.committedLogEntry) {
            hooks.onCombatSubAttackCommitted?.({
              draft: curDraft,
              before: state,
              ruleset,
              attackerId: attackerProf.id,
              actionMode: action.actionMode,
              isMeleeAttack: action.isMeleeAttack,
              isTrueAttack:
                action.actionMode === "shoot" ||
                action.actionMode === "fight" ||
                action.actionMode === "free_strike" ||
                (action.actionMode === "spell" &&
                  !action.isRainingBlood &&
                  !action.isDispassionateGaze &&
                  !action.isCharmOfAcedia),
              unitDeltas: msRes.committedPlan?.unitDeltas ?? [],
              combatLogEntry: msRes.committedLogEntry,
            });
          }
          if (msRes.stage === "done") msFinished = true;
          if (
            msRes.stage !== "done" ||
            !msRes.nextSubAttackRecommended ||
            !curDraft.activeActivation ||
            curDraft.scenarioState?.phase === "game_over"
          ) {
            break;
          }
        }
        if (msFinished) {
          if (isFromBelowMatch(curDraft) && atkVolatileKey) {
            resolveArmedVolatileReactionBlood(
              curDraft,
              ruleset,
              attackerProf.id,
              atkVolatileKey,
              true
            );
          }
          if (hadActiveBeforeMs && !curDraft.activeActivation) {
            hooks.onActivationEnded?.({
              draft: curDraft,
              ruleset,
              unitId: attackerProf.id,
            });
          }
          if (isFromBelowMatch(curDraft)) {
            syncFromBelowOoADropsAndVisuals(curDraft, ruleset);
          }
        }
        if (
          curDraft.scenarioState?.phase === "activation" &&
          !curDraft.activeActivation &&
          !curDraft.pendingReaction &&
          !hasUnactivatedUnitsForSide(curDraft, ruleset, "south") &&
          !hasUnactivatedUnitsForSide(curDraft, ruleset, "north")
        ) {
          beginMoralePhase(curDraft, ruleset, descriptor);
        }
        curDraft.actionLog = [
          ...(state.actionLog ?? []),
          cleanPacket as SerializedMatchAction,
        ];
        return {
          ok: true,
          state: curDraft,
          awaitingSide: getAwaitingSide(curDraft, ruleset),
          summary: lastToast,
        };
      }

      if (action.isBowOfLethe && !cleanPacket.toggles?.bowOfLetheMode) {
        draft.pendingReaction = {
          id: makeReactionId(draft, "bow_of_lethe_mode"), kind: "bow_of_lethe_mode", awaitingSide: attackerProf.side,
          actorUnitId: attackerProf.id, targetUnitId: cleanPacket.targetUnitId ?? null, payload: { deferredPacket: cleanPacket },
        };
        return succeed(`[${attackerProf.code}] Bow of Lethe — awaiting Fell Arrows choice.`);
      }

      if (cleanPacket.targetUnitId && !action.isCharmOfAcedia && !action.isRainingBlood && !action.isDispassionateGaze && action.actionMode !== "torture") {
        const tp = findProfile(draft, cleanPacket.targetUnitId);
        if (tp && tp.side !== attackerProf.side) {
          const hasSm = (tp.loadout?.upgrades ?? []).some((u) => u.id.toLowerCase() === "up_blessingoftheserpentmoon") ||
            (tp.loadout?.abilities ?? []).some((a) => a.id.toLowerCase() === "up_blessingoftheserpentmoon");
          const smPlan = hasSm ? planDefaultSinDeductions(draft, ruleset, tp.side, tp.id, 2) : null;
          if (smPlan?.canAfford) {
            const prev = buildCombatPreviewContext({
              state: draft, ruleset, attackerId: attackerProf.id, action, targetUnitId: cleanPacket.targetUnitId,
              targetPoint: cleanPacket.targetPoint, toggles: cleanPacket.toggles as CombatAttackToggles | undefined,
            });
            if (!prev?.legality.legal) return fail(prev?.legality.reason ?? "Illegal attack target.");
            draft.pendingReaction = {
              id: makeReactionId(draft, "serpent_moon_defense"), kind: "serpent_moon_defense", awaitingSide: tp.side,
              actorUnitId: attackerProf.id, targetUnitId: tp.id,
              payload: { deferredPacket: cleanPacket, maxSinAvailable: Math.min(6, Math.floor(smPlan.totalAvailable / 2) * 2) },
            };
            return succeed(`[${attackerProf.code}] declared ${action.shortLabel} — awaiting Serpent Moon.`);
          }
        }
      }

      const seq = runAttackSequence({ draft, before: state, ruleset, descriptor, attackerProf, action, packet: cleanPacket });
      if (seq.ok && atkVolatileKey && !draft.pendingReaction) {
        resolveArmedVolatileReactionBlood(draft, ruleset, attackerProf.id, atkVolatileKey);
      }
      return seq.ok ? succeed(seq.summary) : fail(seq.reason);
    }

    case "resolve_reaction": {
      const rx = draft.pendingReaction;
      if (!rx || rx.id !== cleanPacket.reactionId || rx.kind !== cleanPacket.kind) return fail("Pending reaction mismatch.");
      const payload = rx.payload as Record<string, unknown>;
      const nextQueue = Array.isArray(payload.nextQueue) ? (payload.nextQueue as QueuedPostReaction[]) : [];
      const endSide = payload.endActivationForSide === "south" || payload.endActivationForSide === "north" ? (payload.endActivationForSide as Side) : null;
      draft.pendingReaction = null;

      const advanceQueueOrFinish = (): void => {
        if (checkImmediateTableWipe(draft, ruleset, descriptor)) {
          draft.pendingReaction = null;
          draft.activeActivation = null;
          draft.jointActivation = null;
          return;
        }
        if (nextQueue.length > 0) enqueueOrActivateReaction(draft, nextQueue, endSide ? { actorSide: endSide } : null);
        else if (endSide) finishActiveActivation(draft, ruleset, descriptor, endSide);
      };

      if (rx.kind === "perversion_sin_strip") {
        const tid = rx.targetUnitId ?? "";
        const resolved = resolveOpponentPerversionChoice({
          incomingBloodMarkers: Number(payload.incomingBlood ?? 0),
          currentSinMarkers: draft.units[tid]?.markers.sin ?? 0,
          opponentChosenSinToRemove: cleanPacket.sinToStrip ?? 0,
        });
        if (resolved.sinMarkersToRemove > 0) adjustMarker(draft, ruleset, tid, "sin", -resolved.sinMarkersToRemove);
        if (resolved.bloodMarkersToPlace > 0) adjustMarker(draft, ruleset, tid, "blood", resolved.bloodMarkersToPlace);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        advanceQueueOrFinish();
        return succeed(`Perversion (${cleanPacket.side}): stripped ${resolved.sinMarkersToRemove} Sin, placed ${resolved.bloodMarkersToPlace} Blood.`);
      }

      if (rx.kind === "gap_jump_landing") {
        const jumperId = rx.actorUnitId;
        const jumperProf = findProfile(draft, jumperId);
        const gj = payload.gapJumpEvent as GapJumpEvent;
        const sidePick = cleanPacket.landingSide === "landing" ? "landing" : "takeoff";
        const fallSpec = sidePick === "landing" ? gj.landingFallLanding : gj.takeoffFallLanding;
        const fallRes = executeV1FallingInjury(draft, ruleset, jumperId, { dropInches: fallSpec.dropInches, fallLandingPos: fallSpec.pos, fallLandingZ: fallSpec.z }, { rng: nextDeterministicMatchRng(draft, `gapjump_fall_${jumperId}`) });
        const u = draft.units[jumperId];
        if (u) {
          const prev = { x: u.x, y: u.y, z: u.z };
          if (jumperProf && !isUnitNonBlocking(u, ruleset.statusFlags)) {
            const safe = resolveSafeLedgeOrDisplacementLanding({
              preferredPos: { x: fallSpec.pos.x, y: fallSpec.pos.y },
              preferredZ: fallSpec.z,
              rot: u.rot,
              base: jumperProf.base,
              effHeight: getEffectiveSilhouetteHeight(jumperProf, u, ruleset.statusFlags),
              terrain: draft.terrain,
              movementRules: ruleset.movement,
              blockers: buildActiveBlockers(draft, ruleset, jumperId),
              board: draft.board,
              upperZ: prev.z,
              requireBelowUpperZ: fallSpec.z < prev.z - 0.05,
              fallbackPos: prev,
            });
            u.x = roundCoord(safe.x);
            u.y = roundCoord(safe.y);
            u.z = roundCoord(safe.z);
          } else {
            u.x = roundCoord(fallSpec.pos.x);
            u.y = roundCoord(fallSpec.pos.y);
            u.z = roundCoord(fallSpec.z);
          }
          snapNonOverlappingSafe(draft, ruleset, jumperId, prev);
          u.flags = stripStealthFlags(
            u.flags.filter((f) => f !== "dug_in" && f !== "fortified")
          );
          clearBrokenStealthFlagsOnDraft(draft, ruleset, {
            movedUnitIds: [jumperId],
          });
        }
        if (fallRes) applySingleUnitDelta(draft, ruleset, { unitId: jumperId, markerDeltas: fallRes.markerDeltas, addFlags: fallRes.addFlags, removeFlags: fallRes.removeFlags });
        const jumperU = draft.units[jumperId];
        const knockedDownOrOoa = Boolean(
          fallRes?.addFlags.includes("down") ||
            fallRes?.addFlags.includes("ooa") ||
            jumperU?.flags.includes("down") ||
            jumperU?.flags.includes("ooa")
        );
        const nonRiskySurvives =
          !knockedDownOrOoa &&
          Boolean(
            jumperProf &&
              (isActiveJointActivationNonRisky(draft, jumperId) ||
                unitHasSupremePontiffsCrucifix(jumperProf, ruleset.catalog))
          );
        if (jumperProf && !nonRiskySurvives) {
          finishActiveActivation(draft, ruleset, descriptor, jumperProf.side, {
            endingUnitId: jumperId,
          });
        }
        return succeed(
          nonRiskySurvives
            ? `Failed Gap Jump landing (${sidePick}) resolved (non-Risky — Activation continues).`
            : `Failed Gap Jump landing (${sidePick}) resolved.`
        );
      }

      if (rx.kind === "oracle_beast_cloak") {
        const tid = rx.targetUnitId ?? "";
        const tp = findProfile(draft, tid);
        if (cleanPacket.useOracleBeastCloak && tp) {
          const checkO =
            cleanPacket.sinDeductions && cleanPacket.sinDeductions.length > 0
              ? validateSinDeductions(
                  draft,
                  ruleset,
                  tp.side,
                  tp.id,
                  3,
                  cleanPacket.sinDeductions
                )
              : null;
          if (checkO && !checkO.ok) {
            return fail(checkO.reason ?? "Invalid Oracle Beast Cloak Sin donor.");
          }
          const deds = checkO?.ok
            ? checkO.deductions
            : planFrontlineFirstSinDeductions(draft, ruleset, tp.side, tp.id, 3)
                .deductions;
          if (deds.reduce((s, d) => s + d.amount, 0) >= 3) {
            let rem = 3;
            for (const d of deds) {
              if (rem <= 0) break;
              const take = Math.min(rem, d.amount);
              adjustMarker(draft, ruleset, d.unitId, "sin", -take);
              rem -= take;
            }
            if (draft.units[tid]) draft.units[tid].oracleCloakUsedTurn = draft.turn;
            hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
            advanceQueueOrFinish();
            return succeed(`[${tp.code}] invoked Oracle Beast Cloak (No Effect).`);
          }
        }
        const heldDelta = structuredClone(payload.heldDelta as UnitCombatStateDelta);
        const incomingBlood = Number(payload.incomingBlood ?? 0);
        if (tp && Boolean(payload.targetIsDemonic) && !heldDelta.addFlags.includes("ooa") && incomingBlood > 0 && (draft.units[tid]?.markers.sin ?? 0) > 0) {
          heldDelta.markerDeltas.blood = (heldDelta.markerDeltas.blood ?? 0) - incomingBlood;
          nextQueue.unshift({
            kind: "perversion_sin_strip", awaitingSide: oppositeSide(tp.side), actorUnitId: rx.actorUnitId, targetUnitId: tid,
            payload: { incomingBlood, currentSin: draft.units[tid].markers.sin ?? 0, maxRemovable: Math.min(incomingBlood, draft.units[tid].markers.sin ?? 0) },
          });
        }
        applySingleUnitDelta(draft, ruleset, heldDelta);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        advanceQueueOrFinish();
        return succeed("Declined Oracle Beast Cloak; injury applied.");
      }

      if (rx.kind === "too_proud_to_fall") {
        const tid = rx.targetUnitId ?? "";
        const tp = findProfile(draft, tid);
        if (cleanPacket.useTooProudToFall && tp && draft.units[tid]) {
          const checkP =
            cleanPacket.sinDeductions && cleanPacket.sinDeductions.length > 0
              ? validateSinDeductions(
                  draft,
                  ruleset,
                  tp.side,
                  tp.id,
                  2,
                  cleanPacket.sinDeductions
                )
              : null;
          if (checkP && !checkP.ok) {
            return fail(checkP.reason ?? "Invalid Too Proud to Fall Sin donor.");
          }
          const deds = checkP?.ok
            ? checkP.deductions
            : planFrontlineFirstSinDeductions(draft, ruleset, tp.side, tp.id, 2)
                .deductions;
          if (deds.reduce((s, d) => s + d.amount, 0) >= 2) {
            let rem = 2;
            for (const d of deds) {
              if (rem <= 0) break;
              const take = Math.min(rem, d.amount);
              adjustMarker(draft, ruleset, d.unitId, "sin", -take);
              rem -= take;
            }
            draft.units[tid].flags = draft.units[tid].flags.filter((f) => f !== "down");
            hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
            advanceQueueOrFinish();
            return succeed(`[${tp.code}] cast Too Proud to Fall.`);
          }
        }
        advanceQueueOrFinish();
        return succeed("Declined Too Proud to Fall.");
      }

      if (rx.kind === "serpent_moon_defense") {
        const deferred = payload.deferredPacket as Extract<MatchActionPacket, { type: "declare_attack" }>;
        const smSin = cleanPacket.serpentMoonSinSpent;
        const validSmSin: 0 | 2 | 4 | 6 = smSin === 2 || smSin === 4 || smSin === 6 ? smSin : 0;
        const action = extractUnitCombatActions(draft, ruleset, deferred.unitId).find((a) => a.actionKey === deferred.actionKey);
        const attackerProf = findProfile(draft, deferred.unitId);
        if (!action || !attackerProf) {
          advanceQueueOrFinish();
          return fail("Deferred Serpent Moon attack no longer valid.");
        }
        if (
          validSmSin > 0 &&
          cleanPacket.sinDeductions &&
          cleanPacket.sinDeductions.length > 0 &&
          rx.targetUnitId
        ) {
          const tp = findProfile(draft, rx.targetUnitId);
          if (tp) {
            const checkSm = validateSinDeductions(
              draft,
              ruleset,
              tp.side,
              tp.id,
              validSmSin,
              cleanPacket.sinDeductions
            );
            if (!checkSm.ok) {
              return fail(checkSm.reason ?? "Invalid Serpent Moon Sin donor.");
            }
          }
        }
        runAttackSequence({
          draft,
          before: state,
          ruleset,
          descriptor,
          attackerProf,
          action,
          packet: deferred,
          serpentMoonSinSpent: validSmSin,
          serpentMoonSinDeductions: cleanPacket.sinDeductions,
        });
        return succeed(`Serpent Moon (${validSmSin} Sin) resolved.`);
      }

      if (rx.kind === "bow_of_lethe_mode" || rx.kind === "scatter_direction") {
        const deferred = payload.deferredPacket as Extract<MatchActionPacket, { type: "declare_attack" }>;
        const merged: MatchActionPacket =
          rx.kind === "bow_of_lethe_mode"
            ? { ...deferred, toggles: { ...(deferred.toggles ?? {}), bowOfLetheMode: cleanPacket.bowOfLetheMode === "ignore_armour" ? "ignore_armour" : "injury_dice" } }
            : { ...deferred, scatterAngleDeg: normalizeDegrees(cleanPacket.scatterAngleDeg ?? 0), interactiveScatter: false };
        const res = applyMatchAction(draft, merged, ruleset, descriptor);
        if (!res.ok) return fail(res.reason);
        res.state.actionLog = [...(state.actionLog ?? []), cleanPacket as SerializedMatchAction];
        const rxLabel =
          rx.kind === "bow_of_lethe_mode"
            ? "Bow of Lethe"
            : rx.kind === "scatter_direction"
            ? "Scatter Direction"
            : getSpecialActionDisplayName(rx.kind);
        return { ok: true, state: res.state, awaitingSide: res.awaitingSide, summary: `${rxLabel} resolved.` };
      }

      return fail(`Unhandled reaction kind "${rx.kind}".`);
    }

    case "unit_special_action": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      if (!p || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
        return fail("Active unit unavailable.");
      }
      if (act.dashFailedEndPending || act.reloadEndPending) {
        return fail("Activation has already ended.");
      }
      const actionId = cleanPacket.actionId;
      const usedKey = `special_action:${actionId}`;
      if (act.appliedTriggers.includes(usedKey)) {
        return fail(`Special action "${actionId}" already taken this Activation.`);
      }
      if (actionId !== "holy_diesel_boost") {
        closeInProgressMovementActions(act, "special_action");
      }

      // Defenders of the Iron Wall: `Othismos ACTION` (`Iron Wall Kalkan`, Sultanate p. 20)
      if (actionId === "othismos") {
        if (!unitHasIronWallKalkan(p, ruleset.catalog)) {
          return fail(`[${p.code}] does not carry an Iron Wall Kalkan.`);
        }
        if (
          !act.refereeOverride &&
          (act.movementSlot !== null ||
            act.moveUsedInches > 1e-4 ||
            act.dashAttempted ||
            act.dashUsedInches > 1e-4 ||
            act.appliedTriggers.includes("othismos_used"))
        ) {
          return fail(
            "Othismos ACTION replaces Move, Dash, and Charge (already used this Activation)."
          );
        }
        const targetId = cleanPacket.targetUnitId ?? null;
        const targetP = targetId ? findProfile(draft, targetId) : undefined;
        const targetU = targetId ? draft.units[targetId] : undefined;
        if (
          !targetP ||
          !targetU ||
          targetP.side === p.side ||
          isUnitNonBlocking(targetU, ruleset.statusFlags)
        ) {
          return fail("Select an active enemy model in base contact for Othismos.");
        }
        const g2 = measureBaseEdgeGap2D(
          { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
          { center: { x: targetU.x, y: targetU.y }, rot: targetU.rot, base: targetP.base }
        ).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, u.z, targetU.z);
        if (!act.refereeOverride && g3 > 0.12) {
          return fail(
            `Othismos requires base contact with [${targetP.code}] (currently ${g3.toFixed(2)}").`
          );
        }

        const blockersExcludingBoth: UnitFootprint3D[] = [];
        for (const s of ["south", "north"] as const) {
          for (const op of draft.rosters[s].profiles) {
            if (op.id === p.id || op.id === targetP.id) continue;
            const ou = draft.units[op.id];
            if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
            blockersExcludingBoth.push({
              id: op.id,
              side: op.side,
              center: { x: ou.x, y: ou.y },
              rot: ou.rot,
              base: op.base,
              z: ou.z,
              effHeight: getEffectiveSilhouetteHeight(op, ou, ruleset.statusFlags),
            });
          }
        }

        const maxBullMove = computeStandardMoveAllowance(
          p,
          act.stoodUpFromDown,
          false,
          ruleset.catalog,
          draft,
          ruleset
        );
        const prevEnemyPose = { x: targetU.x, y: targetU.y, z: targetU.z, rot: targetU.rot };
        const prevBullPose = { x: u.x, y: u.y, z: u.z, rot: u.rot };
        const othRes = resolveOthismosPush({
          state: draft,
          ruleset,
          bullProfile: p,
          bullState: u,
          enemyProfile: targetP,
          enemyState: targetU,
          maxMoveInches: maxBullMove,
          blockersExcludingBoth,
          manualSlamInjuryDice: cleanPacket.manualInjuryDice ?? null,
          rng: nextDeterministicMatchRng(draft, `othismos_${p.id}_${targetP.id}`),
        });
        if (!othRes.ok) {
          return fail(othRes.reason ?? "Othismos ACTION failed.");
        }

        // Consume movement/dash/charge replacement lock
        act.appliedTriggers.push(usedKey);
        if (!act.appliedTriggers.includes("othismos_used")) {
          act.appliedTriggers.push("othismos_used");
        }
        act.movementSlot = "move";
        act.moveActionClosed = true;
        act.dashAttempted = true;
        act.dashActionClosed = true;
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }

        if (!othRes.immune) {
          u.x = othRes.bullTo.x;
          u.y = othRes.bullTo.y;
          u.z = othRes.bullTo.z;
          u.flags = u.flags.filter((f) => f !== "fortified" && f !== "dug_in");

          targetU.x = othRes.enemyTo.x;
          targetU.y = othRes.enemyTo.y;
          targetU.z = othRes.enemyTo.z;
          targetU.flags = targetU.flags.filter((f) => f !== "fortified" && f !== "dug_in");

          for (const [mk, mv] of Object.entries(othRes.slamMarkerDeltas)) {
            adjustMarker(draft, ruleset, targetP.id, mk, mv);
          }
          for (const f of othRes.slamAddFlags) {
            if (!targetU.flags.includes(f)) targetU.flags.push(f);
          }
          if (targetU.flags.includes("ooa")) {
            targetU.flags = targetU.flags.filter((f) => f !== "down");
          }
          for (const [mk, mv] of Object.entries(othRes.fallMarkerDeltas)) {
            adjustMarker(draft, ruleset, targetP.id, mk, mv);
          }
          for (const f of othRes.fallAddFlags) {
            if (!targetU.flags.includes(f)) targetU.flags.push(f);
          }
          if (targetU.flags.includes("ooa")) {
            targetU.flags = targetU.flags.filter((f) => f !== "down");
          }
          if (othRes.slamInjuryRollLog) {
            draft.rollLog = [othRes.slamInjuryRollLog, ...draft.rollLog].slice(0, 30);
          }
          if (othRes.fallRollLogEntries.length > 0) {
            draft.rollLog = [...othRes.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
          }

          if (othRes.movedInches > 1e-4) {
            runForcedDisplacementPostHooks({
              draft,
              ruleset,
              movedUnitId: targetP.id,
              causedByUnitId: p.id,
              prevPose: prevEnemyPose,
            });
            runForcedDisplacementPostHooks({
              draft,
              ruleset,
              movedUnitId: p.id,
              causedByUnitId: p.id,
              prevPose: prevBullPose,
            });
          }
        }

        const cbtEntry: CombatLogEntry = {
          id: `othismos_${draft.turn}_${(draft.combatLog?.length ?? 0) + 1}`,
          timestamp: Date.now(),
          turn: draft.turn,
          kind: "fight",
          attackerId: p.id,
          attackerLabel: `[${p.code}] ${p.name}`,
          weaponOrSpellLabel: "★ Othismos (Iron Wall Kalkan)",
          targetLabel: `[${targetP.code}] ${targetP.name}`,
          actionOutcome: "NO_ROLL",
          targets: [
            {
              unitId: targetP.id,
              code: targetP.code,
              name: targetP.name,
              injuryDice: othRes.slamInjuryRollLog?.allDice,
              injuryTotal: othRes.slamInjuryRollLog?.total,
              outcome: targetU.flags.includes("ooa")
                ? "OUT_OF_ACTION"
                : targetU.flags.includes("down")
                ? "DOWN"
                : othRes.slamMarkerDeltas.blood
                ? "MINOR_HIT"
                : "NO_EFFECT",
              outcomeLabel: othRes.slamOutcomeLabel ?? "Pushed",
              bloodPlaced:
                (othRes.slamMarkerDeltas.blood ?? 0) +
                (othRes.fallMarkerDeltas.blood ?? 0),
              forcedPullFall: othRes.fallSummary,
              forcedMoveTelemetry: `Pushed ${othRes.movedInches.toFixed(1)}"${
                othRes.terrainSlamTriggered
                  ? ` (slammed ${othRes.haltingTerrainLabel ?? "terrain"})`
                  : othRes.haltedBy === "unit"
                  ? " (stopped by model)"
                  : ""
              }`,
              notes: othRes.notes,
            },
          ],
        };
        draft.combatLog = [cbtEntry, ...(draft.combatLog ?? [])].slice(0, 40);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset);
        return succeed(
          othRes.immune
            ? `[${p.code}] Othismos: [${targetP.code}] is immune to forced moves.`
            : `[${p.code}] Othismos pushed [${targetP.code}] ${othRes.movedInches.toFixed(
                1
              )}"${
                othRes.terrainSlamTriggered
                  ? ` into ${othRes.haltingTerrainLabel ?? "terrain"} → ${
                      othRes.slamOutcomeLabel ?? "Injury Roll"
                    }`
                  : othRes.haltedBy === "unit"
                  ? " (stopped by another model)"
                  : othRes.haltedBy === "bull_blocked"
                  ? " (Bull halted by narrow obstacle)"
                  : ""
              }.`
        );
      }

      // Scenario VIII (From Below) — 4 Roll-Free Scenario ★ Actions (Rulebook p. 91)
      if (
        actionId === "scenario_take_sample" ||
        actionId === "scenario_trade_samples" ||
        actionId === "scenario_steal_samples" ||
        actionId === "scenario_secure_samples"
      ) {
        if (!isFromBelowMatch(draft)) {
          return fail("Scenario VIII Ichor Sample ACTIONs are only available in From Below.");
        }
        // Arm Volatile Reaction BEFORE mutating pit counts so scooping the 6th sample (1 -> 0)
        // still places +1 Blood after the ACTION resolves!
        const spVKey = nextVolatileActionInvocationKey(draft, actionId);
        armVolatileReactionForAction(draft, ruleset, p.id, spVKey);

        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }

        if (actionId === "scenario_take_sample") {
          const nonEmptyPits = findContactedIchorPits(draft, p.id, {
            nonEmptyOnly: true,
          });
          const drops = findContactedGroundDrops(draft, p.id);
          const dropTotal = drops.reduce((s, d) => s + d.count, 0);
          const isHuman = resolveSideController(draft, p.side) === "human";

          if (
            !cleanPacket.takeSource &&
            nonEmptyPits.length > 0 &&
            drops.length > 0 &&
            isHuman
          ) {
            act.appliedTriggers.push(usedKey);
            draft.pendingReaction = {
              id: makeReactionId(draft, "special_choice"),
              kind: "special_action_choice",
              awaitingSide: p.side,
              actorUnitId: p.id,
              targetUnitId: p.id,
              payload: {
                actionId: "scenario_take_sample",
                targetUnitId: p.id,
                outcome: "SUCCESS",
                removeAmount: 1,
                pitTerrainId: nonEmptyPits[0].id,
                options: [
                  {
                    choiceId: "take_pit",
                    label: `🧪 From ${nonEmptyPits[0].label} (+1)`,
                  },
                  {
                    choiceId: "take_ground",
                    label: `🧪 Ground Samples (+${dropTotal})`,
                  },
                ],
              },
            };
            return succeed(
              `[${p.code}] Take Sample — choose Ichor Pit (+1) or Ground Samples (+${dropTotal}).`
            );
          }

          const resolvedSource: "pit" | "ground" | undefined =
            cleanPacket.takeSource ??
            (nonEmptyPits.length > 0 && drops.length > 0
              ? dropTotal >= 2
                ? "ground"
                : "pit"
              : undefined);
          const res = executeFromBelowTakeSample(draft, ruleset, p.id, {
            takeSource: resolvedSource,
            pitTerrainId: cleanPacket.pitTerrainId,
          });
          if (!res.ok) return fail(res.reason);
          act.appliedTriggers.push(usedKey);
          const vRes = resolveArmedVolatileReactionBlood(draft, ruleset, p.id, spVKey);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(vRes.note ? `${res.summary} • ${vRes.note}` : res.summary);
        }

        if (actionId === "scenario_trade_samples") {
          const allyId = cleanPacket.targetUnitId;
          if (!allyId) return fail("Select a friendly model in base contact to Trade Samples.");
          const allyP = findProfile(draft, allyId);
          if (!allyP || allyP.side !== p.side) {
            return fail("Trade Samples requires a friendly model in base contact.");
          }
          const selfCount = getUnitCarriedIchorSamples(draft, p.id);
          const allyCount = getUnitCarriedIchorSamples(draft, allyId);
          const totalSamples = selfCount + allyCount;
          if (totalSamples <= 0) {
            return fail("Neither model carries any Ichor Samples to trade.");
          }
          const isHuman = resolveSideController(draft, p.side) === "human";
          if (
            cleanPacket.tradeSelfFinalCount === undefined &&
            totalSamples >= 2 &&
            isHuman
          ) {
            const preCheck = executeFromBelowTradeSamples(
              structuredClone(draft),
              ruleset,
              p.id,
              allyId,
              { selfFinalCount: selfCount > 0 ? 0 : totalSamples }
            );
            if (!preCheck.ok) return fail(preCheck.reason);
            act.appliedTriggers.push(usedKey);
            draft.pendingReaction = {
              id: makeReactionId(draft, "special_choice"),
              kind: "special_action_choice",
              awaitingSide: p.side,
              actorUnitId: p.id,
              targetUnitId: allyId,
              payload: {
                actionId: "scenario_trade_samples",
                targetUnitId: allyId,
                outcome: "SUCCESS",
                removeAmount: totalSamples,
                tradeAllocator: {
                  selfCode: p.code,
                  allyCode: allyP.code,
                  totalSamples,
                  initialSelfCount: selfCount,
                  defaultSelfFinalCount: selfCount > 0 ? 0 : totalSamples,
                },
                options: [
                  { choiceId: "trade_split", label: "✓ Apply Trade" },
                ],
              },
            };
            return succeed(
              `[${p.code}] Trade Samples with [${allyP.code}] (total ${totalSamples}) — choose split.`
            );
          }

          const res = executeFromBelowTradeSamples(draft, ruleset, p.id, allyId, {
            selfFinalCount: cleanPacket.tradeSelfFinalCount,
          });
          if (!res.ok) return fail(res.reason);
          act.appliedTriggers.push(usedKey);
          const vRes = resolveArmedVolatileReactionBlood(draft, ruleset, p.id, spVKey);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(vRes.note ? `${res.summary} • ${vRes.note}` : res.summary);
        }

        if (actionId === "scenario_steal_samples") {
          const enemyId = cleanPacket.targetUnitId;
          if (!enemyId) return fail("Select a Down enemy model carrying Ichor Samples in base contact.");
          const res = executeFromBelowStealSamples(draft, ruleset, p.id, enemyId, {
            stealCount: cleanPacket.stealCount,
          });
          if (!res.ok) return fail(res.reason);
          act.appliedTriggers.push(usedKey);
          const vRes = resolveArmedVolatileReactionBlood(draft, ruleset, p.id, spVKey);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(vRes.note ? `${res.summary} • ${vRes.note}` : res.summary);
        }

        // scenario_secure_samples
        const res = executeFromBelowSecureSamples(draft, ruleset, p.id, {
          secureCount: cleanPacket.secureCount,
        });
        if (!res.ok) return fail(res.reason);
        act.appliedTriggers.push(usedKey);
        const vRes = resolveArmedVolatileReactionBlood(draft, ruleset, p.id, spVKey);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(vRes.note ? `${res.summary} • ${vRes.note}` : res.summary);
      }

      // Scenario III (Relic Hunt) — Claim Reliquary ACTION (Rulebook p. 81)
      if (actionId === "scenario_claim_reliquary") {
        if (!isRelicHuntMatch(draft)) {
          return fail("Claim Reliquary ACTION is only available in Relic Hunt.");
        }
        const nearUnclaimed = findActiveReliquariesWithin1Inch(draft, p.id, {
          unclaimedOnly: true,
        });
        const requestedId =
          cleanPacket.reliquaryId ?? cleanPacket.targetUnitId ?? nearUnclaimed[0]?.reliquary.id;
        const chosenEntry = requestedId
          ? nearUnclaimed.find((e) => e.reliquary.id === requestedId)
          : nearUnclaimed[0];
        if (!chosenEntry) {
          return fail('No unclaimed Reliquary Marker within 1" to claim.');
        }

        const staffBonus = evaluateBlasphemousStaffRollBonus(
          p,
          ruleset.catalog,
          "special_action"
        );
        const hymnsPen = findOpposingUnholyHymnsBearer(draft, ruleset, p.id) ? -1 : 0;
        const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
        const downPen = u.flags.includes("down") ? -1 : 0;
        const blessMax = u.markers.blessing ?? 0;
        const blessSpent = Math.max(
          0,
          Math.min(blessMax, Math.round(cleanPacket.attackerBlessingSpent ?? 0))
        );
        const oppPools = getOpponentSpendableSuccessRollPools({
          state: draft,
          profile: p,
          uState: u,
          catalog: ruleset.catalog,
          isMeleeAttack: false,
        });
        const oppSpend = resolveOpponentSuccessRollMarkerSpend({
          pools: oppPools,
          requestedBlood: cleanPacket.attackerBloodSpentByOpponent ?? 0,
          requestedInfection: cleanPacket.attackerInfectionSpentByOpponent ?? 0,
        });
        const manualMod = Math.max(
          -6,
          Math.min(6, Math.round(cleanPacket.manualActionDiceMod ?? 0))
        );
        const diceMod =
          staffBonus.diceMod +
          hymnsPen +
          shellShockPen +
          downPen +
          blessSpent -
          oppSpend.bloodSpent -
          oppSpend.infectionSpent +
          manualMod;

        if (blessSpent > 0) adjustMarker(draft, ruleset, p.id, "blessing", -blessSpent);
        if (oppSpend.bloodSpent > 0) adjustMarker(draft, ruleset, p.id, "blood", -oppSpend.bloodSpent);
        if (oppSpend.infectionSpent > 0) adjustMarker(draft, ruleset, p.id, "infection", -oppSpend.infectionSpent);

        const taediumActive = Boolean(act.taediumRiskyPending);
        if (taediumActive) {
          act.taediumRiskyPending = false;
          if (!act.appliedTriggers.includes("taedium_operandi")) {
            act.appliedTriggers.push("taedium_operandi");
          }
          adjustMarker(draft, ruleset, p.id, "sin", 2);
        }
        const isRisky = Boolean(
          taediumActive ||
            draft.sideState?.[p.side]?.shaken ||
            isUnitSufferingBlessedFlockGuidanceRisky(draft, ruleset, p.id)
        );

        const rng = nextDeterministicMatchRng(draft, `claim_rel_${p.id}`);
        const rollEntry =
          cleanPacket.manualActionDice && cleanPacket.manualActionDice.length > 0
            ? (() => {
                const pool = describeDicePool("action", diceMod);
                const faces = cleanPacket.manualActionDice.slice(0, pool.poolSize);
                const indexed = faces.map((value, idx) => ({ value, idx }));
                const sorted = [...indexed].sort((a, b) =>
                  pool.keepDirection === "highest"
                    ? b.value - a.value || a.idx - b.idx
                    : a.value - b.value || a.idx - b.idx
                );
                const keptSet = new Set(
                  sorted.slice(0, pool.keepCount).map((x) => x.idx)
                );
                const allDice = indexed.map((x) => ({
                  value: x.value,
                  kept: keptSet.has(x.idx),
                }));
                const total = allDice
                  .filter((d) => d.kept)
                  .reduce((s, d) => s + d.value, 0);
                const outcome =
                  total >= ruleset.dice.critTarget
                    ? ("CRITICAL" as const)
                    : total >= ruleset.dice.successTarget
                    ? ("SUCCESS" as const)
                    : ("FAIL" as const);
                return {
                  id: `roll_rel_t${draft.turn}_s${draft.rollLog.length + 1}`,
                  timestamp: Date.now(),
                  turn: draft.turn,
                  mode: "action" as const,
                  actorLabel: `[${p.code}] Claim ${chosenEntry.reliquary.label}`,
                  diceMod,
                  armourMod: 0,
                  flatMod: 0,
                  allDice,
                  keptSum: total,
                  total,
                  outcome,
                  outcomeLabel:
                    outcome === "CRITICAL"
                      ? "Critical"
                      : outcome === "SUCCESS"
                      ? "Success"
                      : "Fail",
                };
              })()
            : rollDicePool({
                rulesetDice: ruleset.dice,
                mode: "action",
                diceMod,
                turn: draft.turn,
                actorLabel: `[${p.code}] Claim ${chosenEntry.reliquary.label}`,
                rng,
              });

        draft.rollLog = [rollEntry, ...draft.rollLog].slice(0, 30);
        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }

        const passed = rollEntry.outcome !== "FAIL";
        const breakdown = formatDiceRollBreakdown({
          allDice: rollEntry.allDice,
          netDiceDiff: diceMod,
          total: rollEntry.total,
          mode: "action",
        });

        if (passed) {
          if (isRisky) {
            hooks.onRiskyRollPassed?.({
              draft,
              ruleset,
              unitId: p.id,
              sourceLabel: `Claim ${chosenEntry.reliquary.label}`,
            });
          }
          const claimRes = applyClaimReliquarySuccess(
            draft,
            ruleset,
            p.id,
            chosenEntry.reliquary.id
          );
          if (!claimRes.ok) return fail(claimRes.reason);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          const vpNote = claimRes.cappedByTurnLimit
            ? "denied enemy (4 VP turn cap reached)"
            : `+${claimRes.vpAwarded} VP`;
          return succeed(
            `⛪ [${p.code}] claimed ${claimRes.reliquaryLabel} (${breakdown}) — ${vpNote}!`
          );
        }

        if (isRisky) {
          const hasTrinket =
            cleanPacket.useUnholyTrinketOnFail &&
            unitHasUnholyTrinket(p, u, ruleset.catalog);
          if (hasTrinket) {
            u.flags.push("unholy_trinket_spent");
            return succeed(
              `⛪ [${p.code}] failed Risky Claim ${chosenEntry.reliquary.label} (${breakdown}) — Unholy Trinket kept Activation open.`
            );
          }
          act.dashFailedEndPending = true;
          finishActiveActivation(draft, ruleset, descriptor, p.side);
          return succeed(
            `⛪ [${p.code}] failed Risky Claim ${chosenEntry.reliquary.label} (${breakdown}) — Activation ends!`
          );
        }

        return succeed(
          `⛪ [${p.code}] failed to claim ${chosenEntry.reliquary.label} (${breakdown}).`
        );
      }

      // Non-scenario ★ Action: arm Volatile Reaction before executing (resolved via succeed/finishActiveActivation/resolve_special_choice)
      if (isFromBelowMatch(draft)) {
        const spVKey = nextVolatileActionInvocationKey(draft, `sp_${actionId}`);
        armVolatileReactionForAction(draft, ruleset, p.id, spVKey);
      }

      const measureGap = (
        pA: UnitProfile,
        uA: { x: number; y: number; z: number; rot: number },
        pB: UnitProfile,
        uB: { x: number; y: number; z: number; rot: number }
      ): number => {
        if (pA.id === pB.id) return 0;
        const g2 = measureBaseEdgeGap2D(
          { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
          { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
        ).gap2D;
        return measureBaseEdgeGap3D(g2, uA.z, uB.z);
      };

      const targetId = cleanPacket.targetUnitId ?? p.id;
      const targetP = findProfile(draft, targetId);
      const targetU = targetP ? draft.units[targetP.id] : undefined;

      // Eligibility & range validation per special ACTION
      if (actionId === "aim") {
        if (!unitHasSniperAimAction(p, ruleset.catalog)) {
          return fail("Unit does not have Aim ACTION.");
        }
      } else if (actionId === "god_is_with_us") {
        if (!unitHasGodIsWithUsAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have God is With Us! ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail("God is With Us! requires a live friendly target.");
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('God is With Us! target must be within 6".');
        }
      } else if (actionId === "fortify") {
        if (!unitHasFortifyAction(p, ruleset.catalog)) {
          return fail("Unit does not have Fortify ACTION.");
        }
      } else if (actionId === "treat") {
        if (
          !unitHasMediKit(p, ruleset.catalog) &&
          !unitHasMercyCompanionTraining(p, ruleset.catalog)
        ) {
          return fail("Unit does not have a Medi-kit for Treat ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Treat ACTION requires self or a live friendly model within 1".');
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('Treat ACTION target must be within 1".');
        }
      } else if (actionId === "blessed_psalm") {
        if (!unitHasBlessedPsalmAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Blessed Psalm ACTION.");
        }
        if ((u.markers.blessing ?? 0) < 1) {
          return fail("Blessed Psalm requires at least 1 BLESSING MARKER on the Holy Warrior.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || targetP.id === p.id || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail("Blessed Psalm requires another live friendly target.");
        }
      } else if (actionId === "arise_and_be_healed") {
        if (!unitHasAriseAndBeHealedAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Arise and be Healed! ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Arise and be Healed! requires self or a live friendly model within 3".');
        }
        if (measureGap(p, u, targetP, targetU) > 3.0 + 1e-4) {
          return fail('Arise and be Healed! target must be within 3".');
        }
      } else if (actionId === "away_serpents") {
        if (!unitHasAwaySerpentsAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Away Serpents! ACTION.");
        }
        if (!targetP || !targetU || targetP.side === p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Away Serpents! requires a live enemy model within 12".');
        }
        if (measureGap(p, u, targetP, targetU) > 12.0 + 1e-4) {
          return fail('Away Serpents! target must be within 12".');
        }
      } else if (actionId === "hide" || actionId === "fade") {
        const elig = checkHideOrFadeTerrainEligibility(
          draft,
          ruleset.catalog,
          p,
          u,
          actionId
        );
        if (!elig.eligible) {
          return fail(elig.reason ?? `Cannot take ${actionId} ACTION.`);
        }
      } else if (actionId === "blood_frenzy") {
        const elig = checkSharkToothBloodFrenzyEligibility(draft, ruleset, p.id);
        if (!elig.eligible) {
          return fail(elig.reason ?? "Cannot invoke Blood Frenzy.");
        }
      } else if (actionId === "price_of_greed") {
        if (!unitHasPriceOfGreedAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Price of Greed ACTION.");
        }
        if (!targetP || !targetU || targetP.side === p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Price of Greed ACTION requires a live enemy model within 12" and LoS.');
        }
        if (measureGap(p, u, targetP, targetU) > 12.0 + 1e-4) {
          return fail('Price of Greed target must be within 12".');
        }
        const los = computeLoS25D({
          observerProfile: p,
          observerState: u,
          targetProfile: targetP,
          targetState: targetU,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags, [p.id]),
        });
        if (los.status === "BLOCKED") {
          return fail("Price of Greed target is not in Line of Sight.");
        }
      } else if (actionId === "laying_on_of_hands") {
        if (!unitHasLayingOnOfHandsAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Laying on of Hands ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Laying on of Hands requires self or a live friendly model within 6".');
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('Laying on of Hands target must be within 6".');
        }
      } else if (actionId === "gift_of_the_sacrament") {
        if (!unitHasGiftOfTheSacramentAction(p, ruleset.catalog)) {
          return fail("Unit does not have Gift of the Sacrament ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Gift of the Sacrament requires self or a live friendly model within 6".');
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('Gift of the Sacrament target must be within 6".');
        }
      } else if (actionId === "enforced_orthodoxy") {
        if (!unitHasEnforcedOrthodoxyAction(p, ruleset.catalog)) {
          return fail("Unit does not have Enforced Orthodoxy ACTION.");
        }
      } else if (actionId === "day_of_his_wrath") {
        if (!unitHasDayOfHisWrathAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Day of His Wrath ACTION.");
        }
        if (!targetP || !targetU || targetP.side === p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Day of His Wrath requires a live enemy model within 3".');
        }
        if (measureGap(p, u, targetP, targetU) > 3.0 + 1e-4) {
          return fail('Day of His Wrath target must be within 3".');
        }
      } else if (actionId === "purifying_rite") {
        if (!unitHasHyssopWeave(p, ruleset.catalog)) {
          return fail("Unit does not have Hyssop Weave for Purifying Rite ACTION.");
        }
        if ((u.markers.blessing ?? 0) < 1) {
          return fail("Purifying Rite requires at least 1 BLESSING MARKER on bearer.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || targetP.id === p.id || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Purifying Rite requires another live friendly PILGRIM within 6" & LoS.');
        }
        const tFac = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFac, targetP);
        if (!tKws.has("PILGRIM")) {
          return fail("Purifying Rite target must have the PILGRIM Keyword.");
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('Purifying Rite target must be within 6".');
        }
        const los = computeLoS25D({
          observerProfile: p,
          observerState: u,
          targetProfile: targetP,
          targetState: targetU,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags, [p.id]),
        });
        if (los.status === "BLOCKED") {
          return fail("Purifying Rite target is not in Line of Sight.");
        }
        const maxBless = ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
        if ((targetU.markers.blessing ?? 0) >= maxBless) {
          return fail("Purifying Rite target already has maximum BLESSING MARKERS.");
        }
      } else if (actionId === "grind_to_dust") {
        if (!unitHasPistonLegs(p, ruleset.catalog)) {
          return fail("Unit does not have Piston Legs for Grind to Dust ACTION.");
        }
        if (!targetP || !targetU || targetP.side === p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Grind to Dust requires a live Down enemy (≤32mm) within 1".');
        }
        if (!targetU.flags.includes("down")) {
          return fail("Grind to Dust target must be Down.");
        }
        if (!isBaseAtMostMm(targetP.base, 32)) {
          return fail("Grind to Dust target must be on a 32mm base or smaller.");
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('Grind to Dust target must be within 1".');
        }
      } else if (actionId === "holy_diesel_boost") {
        if (!unitHasHolyDieselEngine(p, ruleset.catalog)) {
          return fail("Unit does not have a Holy Diesel Engine.");
        }
        if (act.dashAttempted) {
          return fail("Dash has already been attempted this Activation.");
        }
        if (act.appliedTriggers.includes("holy_diesel_dash_armed")) {
          return fail("Holy Diesel Engine Dash boost is already armed.");
        }
      } else if (actionId === "divine_judgement") {
        if (!unitHasDivineJudgementAction(p, ruleset.catalog)) {
          return fail("Unit does not have Divine Judgement ACTION.");
        }
        if (!act.refereeOverride && getEngagedOpposingUnits(draft, ruleset, p.id).length > 0) {
          return fail('Cannot use Divine Judgement while engaged within 1" of an enemy.');
        }
        if (!targetP || !targetU || targetP.side === p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Divine Judgement requires a live enemy target within 18".');
        }
        if (measureGap(p, u, targetP, targetU) > 18.0 + 1e-4) {
          return fail('Divine Judgement target must be within 18".');
        }
      } else if (actionId === "ammunition_sacrament") {
        if (!unitHasAmmunitionSacramentAction(p, ruleset.catalog)) {
          return fail("Unit does not have Ammunition Sacrament ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || targetP.id === p.id || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Ammunition Sacrament requires another live friendly model within 1" and Line of Sight.');
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('Ammunition Sacrament target must be within 1".');
        }
        const los = computeLoS25D({
          observerProfile: p,
          observerState: u,
          targetProfile: targetP,
          targetState: targetU,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags, [p.id]),
        });
        if (los.status === "BLOCKED") {
          return fail("Ammunition Sacrament target is not in Line of Sight.");
        }
      } else if (actionId === "ilm_al_mizan") {
        if (!unitHasAlInbiqKit(p, ruleset.catalog)) {
          return fail("Unit does not carry an Al-inbīq Kit for 'Ilm al-Mīzān ACTION.");
        }
        if (!act.refereeOverride && getEngagedOpposingUnits(draft, ruleset, p.id).length > 0) {
          return fail('Cannot use \'Ilm al-Mīzān while engaged within 1" of an enemy.');
        }
        if (!targetP || !targetU || targetP.side !== p.side || targetP.id === p.id || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('\'Ilm al-Mīzān requires a friendly ARTIFICIAL model within 6" and Line of Sight.');
        }
        const tFidArt = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKwsArt = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFidArt, targetP);
        if (!tKwsArt.has("ARTIFICIAL")) {
          return fail("'Ilm al-Mīzān target must have the ARTIFICIAL Keyword.");
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('\'Ilm al-Mīzān target must be within 6".');
        }
        const los = computeLoS25D({
          observerProfile: p,
          observerState: u,
          targetProfile: targetP,
          targetState: targetU,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags, [p.id]),
        });
        if (los.status === "BLOCKED") {
          return fail("'Ilm al-Mīzān target is not in Line of Sight.");
        }
      } else if (actionId === "school_of_medicine") {
        if (!unitHasSchoolOfMedicine(p, ruleset.catalog)) {
          return fail("Unit does not have School of Medicine ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('School of Medicine requires self or a live friendly model within 1".');
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('School of Medicine target must be within 1".');
        }
      }

      const isPilgrimSpecialAction = (
        id: string
      ): id is PilgrimSpecialActionId =>
        id === "laying_on_of_hands" ||
        id === "gift_of_the_sacrament" ||
        id === "enforced_orthodoxy" ||
        id === "day_of_his_wrath" ||
        id === "purifying_rite" ||
        id === "grind_to_dust" ||
        id === "holy_diesel_boost";

      const pEffFacForSpecial = resolveUnitEffectiveFactionId(draft, ruleset.catalog, p);
      const pMetricsForSpecial =
        actionId === "grind_to_dust" || actionId === "divine_judgement"
          ? computeUnitWeregildAndStats({
              state: draft,
              ruleset,
              factionId: pEffFacForSpecial,
              profile: p,
            })
          : null;
      const hasHolyWaterSpecialBonus = unitHasActiveHolyWaterOfLalibela(
        p,
        u,
        ruleset.catalog
      );
      const bonus = isHereticSpecialActionId(actionId)
        ? actionId === "hide" || actionId === "fade"
          ? { diceMod: 1, requiresRoll: true, isRisky: true, badges: [`${actionId === "hide" ? "Hide" : "Fade"} +1D`] }
          : actionId === "price_of_greed"
          ? { diceMod: 0, requiresRoll: true, isRisky: true, badges: ["Price of Greed (Risky)"] }
          : { diceMod: 0, requiresRoll: false, isRisky: false, badges: ["Blood Frenzy (No Roll)"] }
        : isIronSultanateSpecialActionId(actionId)
        ? actionId === "school_of_medicine"
          ? {
              diceMod: 1 + (hasHolyWaterSpecialBonus ? 1 : 0),
              requiresRoll: true,
              isRisky: false,
              badges: [
                "School of Medicine +1D",
                ...(hasHolyWaterSpecialBonus ? ["Holy Water of Lalibela +1D"] : []),
              ],
            }
          : {
              diceMod: hasHolyWaterSpecialBonus ? 1 : 0,
              requiresRoll: true,
              isRisky: true,
              badges: hasHolyWaterSpecialBonus
                ? ["Holy Water of Lalibela +1D"]
                : [],
            }
        : isPilgrimSpecialAction(actionId)
        ? actionId === "enforced_orthodoxy"
          ? { diceMod: 1, requiresRoll: true, isRisky: true, badges: ["Enforced Orthodoxy +1D"] }
          : actionId === "day_of_his_wrath"
          ? { diceMod: 0, requiresRoll: true, isRisky: true, badges: ["Day of His Wrath (Risky)"] }
          : actionId === "laying_on_of_hands" || actionId === "gift_of_the_sacrament"
          ? {
              diceMod: hasHolyWaterSpecialBonus ? 1 : 0,
              requiresRoll: true,
              isRisky: false,
              badges: hasHolyWaterSpecialBonus
                ? ["Holy Water of Lalibela +1D"]
                : [],
            }
          : actionId === "grind_to_dust"
          ? { diceMod: pMetricsForSpecial?.meleeDice ?? 0, requiresRoll: true, isRisky: false, badges: [] }
          : { diceMod: 0, requiresRoll: false, isRisky: false, badges: [] }
        : isMercenariesSpecialActionId(actionId)
        ? actionId === "divine_judgement"
          ? {
              diceMod:
                (pMetricsForSpecial?.rangedDice ?? 0) +
                (targetP && unitHasTemporalFugue(targetP, ruleset.catalog) ? -1 : 0),
              requiresRoll: true,
              isRisky: false,
              badges: ["Divine Judgement (18\" No-LoS, FIRE)"],
            }
          : {
              diceMod: 0,
              requiresRoll: true,
              isRisky: true,
              badges: ["Ammunition Sacrament (Risky, 0D Base)"],
            }
        : evaluateNewAntiochSpecialActionRollBonus({
            state: draft,
            ruleset,
            actorProfile: p,
            actorState: u,
            actionId,
            targetProfile: targetP ?? null,
          });

      const nonRiskyByPlutocracy = isActiveJointActivationNonRisky(draft, p.id);
      const effectiveSpecialIsRisky =
        !nonRiskyByPlutocracy &&
        bonus.requiresRoll &&
        (bonus.isRisky ||
          isUnitSufferingBlessedFlockGuidanceRisky(draft, ruleset, p.id) ||
          Boolean(draft.sideState?.[p.side]?.shaken));

      const actionLabel = getSpecialActionDisplayName(actionId);

      if (effectiveSpecialIsRisky && !act.refereeOverride) {
        const cherubBlock = findOpposingWrathfulCherubFaceBearer(draft, ruleset, p.id);
        if (cherubBlock) {
          return fail(
            `Cower Before The Lord (≤1" [${cherubBlock.code}] Wrathful Cherub Face): cannot take Risky ${actionLabel} while within 1".`
          );
        }
      }

      closePartnerInProgressMovementOnDraft(draft);

      if (
        !act.appliedTriggers.includes("first_action_charge") &&
        !act.appliedTriggers.includes("first_action_non_charge")
      ) {
        act.appliedTriggers.push("first_action_non_charge");
      }
      act.appliedTriggers.push(usedKey);

      let passed = true;
      let actionOutcome: "FAIL" | "SUCCESS" | "CRITICAL" = "SUCCESS";
      let actionRollEntry: RollLogEntry | null = null;
      let autoPassedByCharm = false;
      if (bonus.requiresRoll) {
        if (act.charmOfAcediaPending) {
          act.charmOfAcediaPending = false;
          autoPassedByCharm = true;
          passed = true;
          actionOutcome = "SUCCESS";
        } else {
          const bless = Math.max(
            0,
            Math.min(u.markers.blessing ?? 0, Math.round(cleanPacket.attackerBlessingSpent ?? 0))
          );
          if (bless > 0) adjustMarker(draft, ruleset, p.id, "blessing", -bless);
          const spPools = getOpponentSpendableSuccessRollPools({
            state: draft,
            profile: p,
            uState: u,
            catalog: ruleset.catalog,
            isMeleeAttack: actionId === "grind_to_dust",
          });
          const spSpent = resolveOpponentSuccessRollMarkerSpend({
            pools: spPools,
            requestedBlood: cleanPacket.attackerBloodSpentByOpponent,
            requestedInfection: cleanPacket.attackerInfectionSpentByOpponent,
          });
          if (spSpent.bloodSpent > 0) adjustMarker(draft, ruleset, p.id, "blood", -spSpent.bloodSpent);
          if (spSpent.infectionSpent > 0) adjustMarker(draft, ruleset, p.id, "infection", -spSpent.infectionSpent);
          const staffBonus = evaluateBlasphemousStaffRollBonus(p, ruleset.catalog, "special_action");
          const hymnsPen = findOpposingUnholyHymnsBearer(draft, ruleset, p.id) ? -1 : 0;
          let diceMod =
            bonus.diceMod +
            staffBonus.diceMod +
            hymnsPen +
            bless -
            spSpent.bloodSpent -
            spSpent.infectionSpent +
            Math.round(cleanPacket.manualActionDiceMod ?? 0);
          if (u.flags.includes("shell_shocked")) diceMod -= 1;
          if (u.flags.includes("down")) diceMod -= 1;

          const rng = nextDeterministicMatchRng(draft, `special_${actionId}_${p.id}`);
          let manualIdx = 0;
          const effRng =
            cleanPacket.manualActionDice && cleanPacket.manualActionDice.length > 0
              ? () => {
                  const d = cleanPacket.manualActionDice![manualIdx++];
                  if (typeof d === "number" && d >= 1 && d <= 6) {
                    return (Math.round(d) - 0.5) / 6;
                  }
                  return rng();
                }
              : rng;
          let usedSilverSpecial = false;
          if (cleanPacket.usePieceOfSilver) {
            usedSilverSpecial = consumeSilverDieForSide(draft, ruleset, p.side);
          }
          const entry = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod,
            fixedDieValues: usedSilverSpecial ? [6] : undefined,
            turn: draft.turn,
            actorLabel: `[${p.code}] ${actionLabel}`,
            rng: effRng,
          });
          actionRollEntry = entry;
          draft.rollLog = [entry, ...draft.rollLog].slice(0, 30);
          actionOutcome = entry.outcome === "CRITICAL" ? "CRITICAL" : entry.outcome === "SUCCESS" ? "SUCCESS" : "FAIL";
          passed = entry.outcome !== "FAIL";
        }
      }

      const pushSpecialCombatLog = (opts?: {
        targets?: CombatLogTargetSummary[];
        activationEndedReason?: string | null;
      }): void => {
        const targetLbl = targetP
          ? `[${targetP.code}] ${targetP.name}`
          : "Self / Aura";
        const cbtEntry: CombatLogEntry = {
          id: `sp_${actionId}_${draft.turn}_${(draft.combatLog?.length ?? 0) + 1}`,
          timestamp: Date.now(),
          turn: draft.turn,
          kind: "spell",
          attackerId: p.id,
          attackerLabel: `[${p.code}] ${p.name}`,
          weaponOrSpellLabel: `★ ${actionLabel}`,
          targetLabel: targetLbl,
          actionPoolDesc: actionRollEntry
            ? describeDicePool("action", actionRollEntry.diceMod).summaryText
            : undefined,
          actionDice: actionRollEntry ? actionRollEntry.allDice : undefined,
          actionTotal: actionRollEntry ? actionRollEntry.total : undefined,
          actionOutcome: !bonus.requiresRoll
            ? "NO_ROLL"
            : autoPassedByCharm
            ? "AUTO_SUCCESS"
            : actionOutcome,
          targets: opts?.targets ?? [],
          activationEndedReason: opts?.activationEndedReason ?? null,
        };
        draft.combatLog = [cbtEntry, ...(draft.combatLog ?? [])].slice(0, 40);
      };

      const rollFaceBreakdown =
        actionRollEntry && actionRollEntry.allDice.length > 0
          ? formatDiceRollBreakdown({
              allDice: actionRollEntry.allDice,
              fixedDieValues: actionRollEntry.fixedDieValues,
              netDiceDiff: actionRollEntry.diceMod,
              total: actionRollEntry.total,
              mode: "action",
            })
          : "";
      const rollFaceTag = rollFaceBreakdown ? ` (${rollFaceBreakdown})` : "";

      if (!passed) {
        const rollTotalStr = rollFaceBreakdown || (actionRollEntry ? `${actionRollEntry.total} on 2D6` : "2D6");
        // Observer `Eye of God` on failed ★ Action Success/Risky Roll
        const spRollTxId = `special:${draft.turn}:${p.id}:${actionId}:${draft.rngCursor ?? 0}`;
        if (
          actionRollEntry &&
          canOfferEyeOfGodReroll(draft, p, spRollTxId, ruleset.catalog)
        ) {
          const eyeFrame = buildEyeOfGodInterruptFrame({
            frameId: makeReactionId(draft, "int_eog_sp"),
            rollTxId: spRollTxId,
            observerProfile: p,
            rollLabel: actionLabel,
            failedTotal: actionRollEntry.total,
            poolSummary: describeDicePool("action", actionRollEntry.diceMod).summaryText,
            payload: {
              contextKind: "special_eye_of_god",
              unitId: p.id,
              actionId,
              actionLabel,
              diceMod: actionRollEntry.diceMod,
              effectiveSpecialIsRisky,
              packet: { ...cleanPacket, usePieceOfSilver: false },
            },
          });
          if (pushInterruptFrame(draft, eyeFrame)) {
            return succeed(`👁 [${p.code}] failed ${actionLabel} (${rollTotalStr}) — Eye of God re-roll available.`);
          }
        }
        if (!effectiveSpecialIsRisky) {
          pushSpecialCombatLog();
          return succeed(`[${p.code}] missed ${actionLabel} (${rollTotalStr} — Activation continues)`);
        }
        if (unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
          pushSpecialCombatLog();
          return succeed(`[${p.code}] failed Risky ${actionLabel} (${rollTotalStr} — Supreme Pontiff's Crucifix keeps Activation open)`);
        }
        if (cleanPacket.useUnholyTrinketOnFail && unitHasUnholyTrinket(p, u, ruleset.catalog)) {
          u.flags.push("unholy_trinket_spent");
          pushSpecialCombatLog();
          return succeed(`[${p.code}] failed Risky ${actionLabel} (${rollTotalStr} — spent Unholy Trinket, Activation continues)`);
        }
        const spTalisman = canOfferTalismanActivationSave(draft, ruleset, p, u);
        if (spTalisman) {
          const talFrame = buildTalismanInterruptFrame({
            frameId: makeReactionId(draft, "int_tal_sp"),
            dedupKey: `talisman_sp:${draft.turn}:${p.id}:${actionId}:${draft.rngCursor ?? 0}`,
            actorProfile: p,
            talisman: spTalisman,
            failedRollLabel: actionLabel,
            payload: {
              contextKind: "special_talisman",
              unitId: p.id,
              actionLabel,
            },
          });
          if (pushInterruptFrame(draft, talFrame)) {
            pushSpecialCombatLog();
            return succeed(`✨ [${p.code}] failed Risky ${actionLabel} (${rollTotalStr}) — ${spTalisman.label} available to keep Activation!`);
          }
        }
        finishActiveActivation(draft, ruleset, descriptor, p.side);
        pushSpecialCombatLog({ activationEndedReason: `Failed Risky ${actionLabel}` });
        return succeed(`[${p.code}] failed Risky ${actionLabel} (${rollTotalStr} — Activation ends)`);
      }

      if (bonus.requiresRoll && effectiveSpecialIsRisky) {
        hooks.onRiskyRollPassed?.({
          draft,
          ruleset,
          unitId: p.id,
          sourceLabel: actionLabel,
        });
      }

      const actorController = resolveSideController(draft, p.side);
      const awardTabotBlessings = () => {
        for (const bearer of findLiveFriendlyTabotBearers(draft, ruleset, p.side)) {
          adjustMarker(draft, ruleset, bearer.id, "blessing", 1);
        }
      };

      if (actionId === "aim") {
        if (!act.appliedTriggers.includes("sniper_aim_active")) {
          act.appliedTriggers.push("sniper_aim_active");
        }
        pushSpecialCombatLog();
        return succeed(`[${p.code}] succeeded Aim ACTION${rollFaceTag} (+2D Ranged for rest of Activation).`);
      }

      if (actionId === "god_is_with_us" && targetP) {
        adjustMarker(draft, ruleset, targetP.id, "blessing", 1);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(`[${p.code}] God is With Us!${rollFaceTag} (+1 BLESSING MARKER on [${targetP.code}]).`);
      }

      if (actionId === "fortify") {
        if (!u.flags.includes("fortified")) u.flags.push("fortified");
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(`[${p.code}] succeeded Fortify ACTION${rollFaceTag} (COVER until moving).`);
      }

      if (actionId === "treat" && targetP && targetU) {
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const bloodBlocked =
          Boolean(findOpposingDisturbingPresenceWarlock(draft, ruleset, targetP.id)) ||
          tKws.has("GOLEM");
        const curBlood = targetU.markers.blood ?? 0;
        const canRemoveBlood = !bloodBlocked && curBlood > 0;
        const canStandUp =
          targetU.flags.includes("down") &&
          targetP.id !== p.id &&
          !findPinningEnemyLionOfJabir(draft, ruleset, targetP.id) &&
          !findOpposingStandardOfMammonBearer(draft, ruleset, targetP, targetU);

        // Strict v1.1 2-branch Medi-kit: pause ONLY for human controller when BOTH options apply
        if (actorController === "human" && !cleanPacket.treatMode && canRemoveBlood && canStandUp) {
          draft.pendingReaction = {
            id: makeReactionId(draft, "special_action_choice"),
            kind: "special_action_choice",
            awaitingSide: p.side,
            actorUnitId: p.id,
            targetUnitId: targetP.id,
            payload: {
              actionId: "treat",
              targetUnitId: targetP.id,
              outcome: actionOutcome,
              removeAmount: 1,
              ...(rollFaceBreakdown ? { rollBreakdown: rollFaceBreakdown } : {}),
              options: [
                { choiceId: "remove_blood", label: "−1 🩸 Blood" },
                { choiceId: "stand_up", label: "Stand Up" },
              ],
            },
          };
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] Treat ACTION${rollFaceTag} — choose Remove 1 Blood or Stand Up for [${targetP.code}].`
          );
        }

        const modeChoice =
          cleanPacket.treatMode ?? (canStandUp && !canRemoveBlood ? "stand_up" : "remove_blood");
        if (modeChoice === "stand_up") {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          pushSpecialCombatLog();
          return succeed(`[${p.code}] Treat ACTION${rollFaceTag} stood up [${targetP.code}].`);
        }
        const removed = canRemoveBlood ? 1 : 0;
        if (removed > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", -removed);
          awardTabotBlessings();
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          removed > 0
            ? `[${p.code}] Treat ACTION${rollFaceTag} removed 1 BLOOD MARKER from [${targetP.code}].`
            : `[${p.code}] Treat ACTION${rollFaceTag} succeeded (0 Blood removed from [${targetP.code}]).`
        );
      }

      if (actionId === "school_of_medicine" && targetP && targetU) {
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const bloodBlocked =
          Boolean(findOpposingDisturbingPresenceWarlock(draft, ruleset, targetP.id)) ||
          tKws.has("GOLEM");
        const curBlood = targetU.markers.blood ?? 0;
        const curInf = targetU.markers.infection ?? 0;
        const removableBlood = bloodBlocked ? 0 : curBlood;
        const canRemoveBlood = removableBlood >= 1;
        const canRemoveInf = curInf >= 1;
        const canStandUp =
          targetU.flags.includes("down") &&
          targetP.id !== p.id &&
          !findPinningEnemyLionOfJabir(draft, ruleset, targetP.id) &&
          !findOpposingStandardOfMammonBearer(draft, ruleset, targetP, targetU);

        const validOptions: Array<{ choiceId: SpecialChoiceOptionId; label: string }> = [];
        if (canRemoveBlood) {
          const remAmt = Math.min(2, removableBlood);
          validOptions.push({
            choiceId: "remove_blood_2",
            label: `Remove ${remAmt} 🩸 Blood`,
          });
        }
        if (canRemoveInf) {
          validOptions.push({
            choiceId: "remove_infection",
            label: "Remove 1 ☣ Infect",
          });
        }
        if (canStandUp) {
          validOptions.push({
            choiceId: "stand_up",
            label: "Stand Up",
          });
        }

        if (
          actorController === "human" &&
          !cleanPacket.schoolOfMedicineMode &&
          validOptions.length >= 2
        ) {
          draft.pendingReaction = {
            id: makeReactionId(draft, "special_action_choice"),
            kind: "special_action_choice",
            awaitingSide: p.side,
            actorUnitId: p.id,
            targetUnitId: targetP.id,
            payload: {
              actionId: "school_of_medicine",
              targetUnitId: targetP.id,
              outcome: actionOutcome,
              removeAmount: 2,
              ...(rollFaceBreakdown ? { rollBreakdown: rollFaceBreakdown } : {}),
              options: validOptions,
            },
          };
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] School of Medicine${rollFaceTag} — choose heal/stand-up effect for [${targetP.code}].`
          );
        }

        const chosenMode =
          cleanPacket.schoolOfMedicineMode ??
          (canStandUp
            ? "stand_up"
            : canRemoveInf
            ? "remove_infection"
            : "remove_blood_2");
        if (chosenMode === "stand_up" && canStandUp) {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          pushSpecialCombatLog();
          return succeed(`[${p.code}] School of Medicine${rollFaceTag} stood up [${targetP.code}].`);
        }
        if (chosenMode === "remove_infection" && canRemoveInf) {
          adjustMarker(draft, ruleset, targetP.id, "infection", -1);
          awardTabotBlessings();
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          pushSpecialCombatLog();
          return succeed(`[${p.code}] School of Medicine${rollFaceTag} removed 1 Infection Marker from [${targetP.code}].`);
        }
        const remBlood = canRemoveBlood ? Math.min(2, removableBlood) : 0;
        if (remBlood > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", -remBlood);
          awardTabotBlessings();
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          remBlood > 0
            ? `[${p.code}] School of Medicine${rollFaceTag} removed ${remBlood} Blood Marker(s) from [${targetP.code}].`
            : `[${p.code}] School of Medicine${rollFaceTag} succeeded (0 markers removed on [${targetP.code}]).`
        );
      }

      if (actionId === "blessed_psalm" && targetP) {
        adjustMarker(draft, ruleset, p.id, "blessing", -1);
        adjustMarker(draft, ruleset, targetP.id, "blessing", 1);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(`[${p.code}] Blessed Psalm transferred 1 BLESSING MARKER to [${targetP.code}].`);
      }

      if ((actionId === "arise_and_be_healed" || actionId === "ilm_al_mizan") && targetP && targetU) {
        const rng = nextDeterministicMatchRng(draft, `${actionId}_d3_${p.id}`);
        const d3 =
          typeof cleanPacket.manualD3Roll === "number" && Number.isFinite(cleanPacket.manualD3Roll)
            ? Math.max(1, Math.min(3, Math.round(cleanPacket.manualD3Roll)))
            : Math.ceil(rollD6WithRng(rng) / 2);
        const tFidHeal = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKwsHeal = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFidHeal, targetP);
        const dpWarlock = findOpposingDisturbingPresenceWarlock(draft, ruleset, targetP.id);
        const isGolemTarget = tKwsHeal.has("GOLEM");
        const bloodBlocked = Boolean(dpWarlock) || isGolemTarget;
        const bloodBlockedReason = isGolemTarget
          ? "GOLEM: cannot remove Blood Markers"
          : dpWarlock
          ? `Disturbing Presence ([${dpWarlock.code}]): cannot remove Blood Markers`
          : null;
        const pinningLion = findPinningEnemyLionOfJabir(draft, ruleset, targetP.id);
        const mammonBearer = findOpposingStandardOfMammonBearer(draft, ruleset, targetP, targetU);
        const targetIsDown = targetU.flags.includes("down");
        const canStandUp = targetIsDown && !pinningLion && !mammonBearer;
        const standUpBlockedReason = pinningLion
          ? `Pinned by [${pinningLion.code}] (cannot stand up)`
          : mammonBearer
          ? `Kneel Before Me ([${mammonBearer.code}]): cannot stand up`
          : null;

        const removableBlood = bloodBlocked ? 0 : Math.max(0, targetU.markers.blood ?? 0);
        const removableInfection = Math.max(0, targetU.markers.infection ?? 0);

        const defaultRemoveInfection = Math.min(removableInfection, d3);
        const defaultRemoveBlood = Math.min(removableBlood, Math.max(0, d3 - defaultRemoveInfection));
        const defaultStandUp = canStandUp;

        const hasHumanChoice =
          actorController === "human" &&
          !cleanPacket.d3Allocation &&
          ((d3 > 0 && (removableBlood > 0 || removableInfection > 0)) ||
            (targetIsDown && canStandUp));

        if (hasHumanChoice) {
          const allocator: PendingD3HealAllocator = {
            d3Roll: d3,
            rollBreakdown: rollFaceBreakdown,
            targetIsDown,
            canStandUp,
            standUpBlockedReason,
            removableBlood,
            bloodBlockedReason,
            removableInfection,
            defaultStandUp,
            defaultRemoveBlood,
            defaultRemoveInfection,
          };
          draft.pendingReaction = {
            id: makeReactionId(draft, "special_action_choice"),
            kind: "special_action_choice",
            awaitingSide: p.side,
            actorUnitId: p.id,
            targetUnitId: targetP.id,
            payload: {
              actionId,
              targetUnitId: targetP.id,
              outcome: actionOutcome,
              removeAmount: d3,
              ...(rollFaceBreakdown ? { rollBreakdown: rollFaceBreakdown } : {}),
              d3Allocator: allocator,
              options: [{ choiceId: "d3_allocate", label: "Apply Heal" }],
            },
          };
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] ${actionLabel}${rollFaceTag} — D3 = ${d3}; allocate heal & stand-up for [${targetP.code}].`
          );
        }

        const wantStand = cleanPacket.d3Allocation?.standUp ?? defaultStandUp;
        let takeInf = Math.max(
          0,
          Math.min(
            removableInfection,
            Math.round(cleanPacket.d3Allocation?.removeInfection ?? defaultRemoveInfection)
          )
        );
        let takeBlood = Math.max(
          0,
          Math.min(
            removableBlood,
            Math.round(cleanPacket.d3Allocation?.removeBlood ?? defaultRemoveBlood)
          )
        );
        if (takeInf + takeBlood > d3) {
          takeBlood = Math.max(0, d3 - takeInf);
        }
        const didStand = Boolean(wantStand && canStandUp);
        if (didStand) {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          if (targetP.id === p.id && act.beganActivationDown) {
            act.downDecision = "stood_free";
            act.stoodUpFromDown = false;
            act.moveAllowanceInches = computeStandardMoveAllowance(p, false, false, ruleset.catalog, draft, ruleset);
            act.dashAllowanceInches = computeDashMoveAllowance(p, ruleset, false, draft.rosters[p.side].faction, false, draft);
          }
        }
        if (takeInf > 0) adjustMarker(draft, ruleset, targetP.id, "infection", -takeInf);
        if (takeBlood > 0) adjustMarker(draft, ruleset, targetP.id, "blood", -takeBlood);
        const totalRemoved = takeInf + takeBlood;
        if (totalRemoved > 0) {
          awardTabotBlessings();
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] ${actionLabel}${rollFaceTag}${didStand ? ` stood [${targetP.code}] up &` : ""} removed ${totalRemoved} marker(s) (D3=${d3}).`
        );
      }

      if (actionId === "away_serpents" && targetP && targetU) {
        if (!targetU.flags.includes("down")) targetU.flags.push("down");
        targetU.flags = targetU.flags.filter((f) => f !== "dug_in" && f !== "fortified");
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(`[${p.code}] Away Serpents!${rollFaceTag} knocked [${targetP.code}] Down.`);
      }

      if (actionId === "hide" || actionId === "fade") {
        if (!u.flags.includes(HIDDEN_STEALTH_FLAG)) {
          u.flags.push(HIDDEN_STEALTH_FLAG);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] succeeded ${actionId === "hide" ? "Hide" : "Fade"} ACTION${rollFaceTag} (hidden from direct Ranged/Charge targeting).`
        );
      }

      if (actionId === "blood_frenzy") {
        if (!u.flags.includes("shark_tooth_spent")) u.flags.push("shark_tooth_spent");
        if (!act.appliedTriggers.includes("blood_frenzy_active")) {
          act.appliedTriggers.push("blood_frenzy_active");
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(`[${p.code}] invoked Blood Frenzy (+1D Melee for rest of Activation).`);
      }

      if (actionId === "price_of_greed" && targetP && targetU) {
        const armourSplit = resolveDefenderArmourSplit(draft, ruleset, targetP);
        const armourFlat = Math.max(ruleset.dice.armourCap, armourSplit.totalArmourBeforeIgnore);
        const isCrit = actionOutcome === "CRITICAL";
        const greedDiceBonus = computePriceOfGreedInjuryDiceBonus(armourFlat, isCrit);
        const bansheeBonus = findOpposingBarbedWireBanshee(draft, ruleset, targetP, targetU) ? 1 : 0;
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const tTokens = collectUnitTraitTokens(targetP, ruleset.catalog, tFid ?? undefined);
        const injRng = nextDeterministicMatchRng(draft, `price_of_greed_inj_${p.id}_${targetP.id}`);
        const injury = resolveTargetInjury({
          rulesetDice: ruleset.dice,
          targetCurrentBlood: targetU.markers.blood ?? 0,
          targetCurrentBlessing: targetU.markers.blessing ?? 0,
          targetIsAlreadyDown: targetU.flags.includes("down"),
          targetIsActiveInActivation: false,
          useBloodbath: false,
          bloodbathCostDiscount: 0,
          extraBloodDiceSpent: 0,
          targetBlessingSpent: 0,
          baseInjuryDiceMod: greedDiceBonus + bansheeBonus,
          netFlatMod: armourFlat,
          isDeadly: false,
          isTortureInstrument: false,
          doubleRollBloodMarkers: false,
          forceMinorHitNoRoll: false,
          forceTakenDownNoRoll: false,
          directBloodPlacementNoRoll: 0,
          hasFire: false,
          hasGas: false,
          hasShrapnel: false,
          targetNegatesFire: false,
          targetNegatesGas: false,
          targetNegatesShrapnel: false,
          targetIsGolem: tKws.has("GOLEM"),
          targetHasUnspentTough: tKws.has("TOUGH") && !targetU.flags.includes("tough_spent"),
          targetHasStandfast: unitHasStandfastArmour(tTokens),
          targetInSoporificSmog: false,
          naamahriteMinorAsNoEffect: false,
          oracleBeastCloakUsed: false,
          mortalSufferingSinConverted: 0,
          perversionSinStripped: 0,
          targetCurrentSin: targetU.markers.sin ?? 0,
          manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
          rng: injRng,
        });
        if (injury.allDice.length > 0) {
          draft.rollLog = [
            {
              id: `pog_${draft.turn}_${draft.rollLog.length + 1}`,
              timestamp: Date.now(),
              turn: draft.turn,
              mode: "injury" as const,
              actorLabel: `[${targetP.code}] Price of Greed Injury (${greedDiceBonus >= 0 ? `+${greedDiceBonus}` : greedDiceBonus}D, ${armourFlat})`,
              diceMod: injury.totalInjuryDiceMod,
              armourMod: Math.min(0, armourFlat),
              flatMod: Math.max(0, armourFlat),
              allDice: injury.allDice,
              keptSum: injury.keptSum,
              total: injury.total,
              outcome:
                injury.finalOutcome === "TAKEN_DOWN"
                  ? "DOWN"
                  : injury.finalOutcome === "BLOOD_ONLY"
                  ? "MINOR_HIT"
                  : injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
            },
            ...draft.rollLog,
          ].slice(0, 30);
        }
        const bloodPlaced = unitHasEireBerserker(targetP, ruleset.catalog)
          ? 0
          : injury.finalBloodPlacedOnTarget;
        if (bloodPlaced > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", bloodPlaced);
          if (unitHasTheMarkOfCain(targetP, ruleset.catalog)) {
            adjustMarker(draft, ruleset, p.id, "blood", bloodPlaced);
          }
        }
        if (injury.appliesDownFlag && !targetU.flags.includes("down")) {
          targetU.flags.push("down");
          targetU.flags = targetU.flags.filter((f) => f !== "dug_in" && f !== "fortified");
        }
        if (injury.spendsToughFlag && !targetU.flags.includes("tough_spent")) {
          targetU.flags.push("tough_spent");
        }
        if (injury.appliesOoaFlag) {
          if (!targetU.flags.includes("ooa")) targetU.flags.push("ooa");
          targetU.flags = targetU.flags.filter((f) => f !== "dug_in" && f !== "fortified");
          for (const v of findHellboundSoulContractVictims(draft, ruleset, targetP, targetU)) {
            adjustMarker(draft, ruleset, v.unitId, "blood", 1);
          }
          const darkRec = findDarkBlessingRecipient(draft, ruleset, targetP, targetU);
          if (darkRec) adjustMarker(draft, ruleset, darkRec.unitId, "blessing", 1);
          for (const cb of findFriendlyArmourOfCobarBearers(draft, ruleset, targetP.side, targetP.id)) {
            adjustMarker(draft, ruleset, cb.unitId, "blessing", 1);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        pushSpecialCombatLog({
          targets: [
            {
              unitId: targetP.id,
              code: targetP.code,
              name: targetP.name,
              injuryPoolDesc: injury.poolSummary,
              injuryDice: injury.allDice.length > 0 ? injury.allDice : undefined,
              injuryFlatMod: armourFlat,
              injuryTotal: injury.allDice.length > 0 ? injury.total : undefined,
              outcome: injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
              bloodPlaced,
              notes: [],
            },
          ],
        });
        const pogInjFace = injury.allDice.length > 0
          ? ` | Inj ${formatDiceRollBreakdown({ allDice: injury.allDice, netDiceDiff: injury.totalInjuryDiceMod, poolDesc: injury.poolSummary, total: injury.total, mode: "injury" })}`
          : "";
        return succeed(
          `[${p.code}] Price of Greed${rollFaceTag} vs [${targetP.code}]: ${injury.outcomeLabel}${pogInjFace} (+${greedDiceBonus} InjD, ${armourFlat} Armour).`
        );
      }

      if (actionId === "laying_on_of_hands" && targetP && targetU) {
        const removeAmt = actionOutcome === "CRITICAL" ? 3 : 1;
        const tFidLay = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKwsLay = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFidLay, targetP);
        const bloodBlocked =
          Boolean(findOpposingDisturbingPresenceWarlock(draft, ruleset, targetP.id)) ||
          tKwsLay.has("GOLEM");
        const beforeBlood = bloodBlocked ? 0 : targetU.markers.blood ?? 0;
        const removed = Math.min(beforeBlood, removeAmt);
        if (removed > 0) adjustMarker(draft, ruleset, targetP.id, "blood", -removed);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          bloodBlocked
            ? `[${p.code}] Laying on of Hands${rollFaceTag} blocked from removing Blood on [${targetP.code}].`
            : `[${p.code}] Laying on of Hands${rollFaceTag} (${actionOutcome}) removed ${removed} Blood from [${targetP.code}].`
        );
      }

      if (actionId === "gift_of_the_sacrament" && targetP && targetU) {
        const removeAmt = actionOutcome === "CRITICAL" ? 3 : 1;
        const curBlood = targetU.markers.blood ?? 0;
        const curInfection = targetU.markers.infection ?? 0;
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const bloodBlocked =
          Boolean(findOpposingDisturbingPresenceWarlock(draft, ruleset, targetP.id)) ||
          tKws.has("GOLEM");
        const canRemoveBlood = !bloodBlocked && curBlood > 0;
        const canRemoveInfection = curInfection > 0;

        // Post-roll choice ONLY for human controller when BOTH Blood and Infection exist on target and caller did not pre-specify sacramentMode
        if (
          actorController === "human" &&
          !cleanPacket.sacramentMode &&
          canRemoveBlood &&
          canRemoveInfection
        ) {
          draft.pendingReaction = {
            id: makeReactionId(draft, "special_action_choice"),
            kind: "special_action_choice",
            awaitingSide: p.side,
            actorUnitId: p.id,
            targetUnitId: targetP.id,
            payload: {
              actionId: "gift_of_the_sacrament",
              targetUnitId: targetP.id,
              outcome: actionOutcome,
              removeAmount: removeAmt,
              ...(rollFaceBreakdown ? { rollBreakdown: rollFaceBreakdown } : {}),
              options: [
                { choiceId: "blood", label: `−${removeAmt} 🩸 Blood` },
                { choiceId: "infection", label: `−${removeAmt} ☣ Infect` },
                { choiceId: "keep", label: "Keep" },
              ],
            },
          };
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] Gift of the Sacrament${rollFaceTag} (${actionOutcome}) — choose Remove ${removeAmt} Blood, Remove ${removeAmt} Infection, or Keep on [${targetP.code}].`
          );
        }

        if (cleanPacket.sacramentMode === "keep") {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] Gift of the Sacrament${rollFaceTag} (${actionOutcome}) kept markers on [${targetP.code}].`
          );
        }

        const chosenMarker: "blood" | "infection" =
          cleanPacket.sacramentMode ??
          (canRemoveInfection && !canRemoveBlood ? "infection" : "blood");
        const beforeCount =
          chosenMarker === "blood" && bloodBlocked
            ? 0
            : targetU.markers[chosenMarker] ?? 0;
        const removed = Math.min(beforeCount, removeAmt);
        if (removed > 0) {
          adjustMarker(draft, ruleset, targetP.id, chosenMarker, -removed);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] Gift of the Sacrament${rollFaceTag} (${actionOutcome}) removed ${removed} ${chosenMarker === "infection" ? "Infection" : "Blood"} from [${targetP.code}].`
        );
      }

      if (actionId === "enforced_orthodoxy") {
        const stoodUpCodes: string[] = [];
        for (const friend of draft.rosters[p.side].profiles) {
          const fu = draft.units[friend.id];
          if (!fu || isUnitNonBlocking(fu, ruleset.statusFlags)) continue;
          if (!fu.flags.includes("down")) continue;
          if (measureGap(p, u, friend, fu) > 8.0 + 1e-4) continue;
          // Respect enemy pinning rules (Kneel Before Me / On your Knees!)
          if (findPinningEnemyLionOfJabir(draft, ruleset, friend.id)) continue;
          if (findOpposingStandardOfMammonBearer(draft, ruleset, friend, fu)) continue;
          fu.flags = fu.flags.filter((f) => f !== "down");
          stoodUpCodes.push(friend.code);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          stoodUpCodes.length > 0
            ? `[${p.code}] Enforced Orthodoxy stood up [${stoodUpCodes.join(", ")}] within 8".`
            : `[${p.code}] Enforced Orthodoxy succeeded (no unpinned Down allies within 8").`
        );
      }

      if (actionId === "purifying_rite" && targetP && targetU) {
        adjustMarker(draft, ruleset, p.id, "blessing", -1);
        adjustMarker(draft, ruleset, targetP.id, "blessing", 1);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] Purifying Rite transferred 1 Blessing Marker to [${targetP.code}].`
        );
      }

      if (actionId === "holy_diesel_boost") {
        if (!act.appliedTriggers.includes("holy_diesel_dash_armed")) {
          act.appliedTriggers.push("holy_diesel_dash_armed");
        }
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] armed Holy Diesel Engine (+2D to Dash, +1 Blood on Dash).`
        );
      }

      if ((actionId === "day_of_his_wrath" || actionId === "grind_to_dust") && targetP && targetU) {
        const isGrind = actionId === "grind_to_dust";
        const isCrit = actionOutcome === "CRITICAL";
        const armourSplit = resolveDefenderArmourSplit(draft, ruleset, targetP);
        // Day of His Wrath has IGNORE ARMOUR (only IMPERVIOUS survives); Grind to Dust uses normal armour
        const netArmourFlat = isGrind
          ? Math.max(ruleset.dice.armourCap, armourSplit.totalArmourBeforeIgnore)
          : Math.max(ruleset.dice.armourCap, armourSplit.imperviousArmourMod);
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const tTokens = collectUnitTraitTokens(targetP, ruleset.catalog, tFid ?? undefined);
        const targetIsMartyrPenitent = unitHasMartyrPenitent(targetP, ruleset.catalog);
        const millstoneBonus =
          isGrind &&
          targetU.flags.includes("down") &&
          isUnitInSacredAfflictionWarband(draft, ruleset.catalog, p) &&
          !isPilgrimMercenary(draft, ruleset.catalog, p)
            ? unitHasBlessedMillstone(p, ruleset.catalog) && !isBlessedMillstoneFreed(u)
              ? 2
              : 1
            : 0;
        const baseInjDice =
          (isCrit ? 1 : 0) +
          (isGrind && targetU.flags.includes("down") ? 1 : 0) +
          millstoneBonus +
          (targetIsMartyrPenitent ? -1 : 0);
        const injRng = nextDeterministicMatchRng(
          draft,
          `${actionId}_inj_${p.id}_${targetP.id}`
        );
        const injury = resolveTargetInjury({
          rulesetDice: ruleset.dice,
          targetCurrentBlood: targetU.markers.blood ?? 0,
          targetCurrentBlessing: targetU.markers.blessing ?? 0,
          targetIsAlreadyDown: targetU.flags.includes("down"),
          targetIsActiveInActivation: false,
          useBloodbath: false,
          bloodbathCostDiscount: 0,
          extraBloodDiceSpent: 0,
          targetBlessingSpent: 0,
          baseInjuryDiceMod: baseInjDice,
          netFlatMod: netArmourFlat,
          isDeadly: false,
          isTortureInstrument: false,
          doubleRollBloodMarkers: false,
          forceMinorHitNoRoll: false,
          forceTakenDownNoRoll: false,
          directBloodPlacementNoRoll: 0,
          hasFire: false,
          hasGas: false,
          hasShrapnel: false,
          targetNegatesFire: false,
          targetNegatesGas: false,
          targetNegatesShrapnel: false,
          targetIsGolem: tKws.has("GOLEM"),
          targetHasUnspentTough:
            tKws.has("TOUGH") &&
            !targetU.flags.includes("tough_spent") &&
            !unitHasMementoMori(targetP, ruleset.catalog),
          targetHasStandfast: unitHasStandfastArmour(tTokens),
          targetInSoporificSmog: false,
          naamahriteMinorAsNoEffect: false,
          oracleBeastCloakUsed: false,
          mortalSufferingSinConverted: 0,
          perversionSinStripped: 0,
          targetCurrentSin: targetU.markers.sin ?? 0,
          manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
          rng: injRng,
        });

        // Memento Mori intercept on first OoA
        if (
          injury.finalOutcome === "OUT_OF_ACTION" &&
          unitHasUnusedMementoMori(targetP, targetU, ruleset.catalog)
        ) {
          injury.finalOutcome = "NO_EFFECT";
          injury.outcomeLabel = "No Effect (Memento Mori!)";
          injury.appliesOoaFlag = false;
          injury.appliesDownFlag = false;
          injury.finalBloodPlacedOnTarget = 0;
          if (!targetU.flags.includes("memento_mori_spent")) {
            targetU.flags.push("memento_mori_spent");
          }
        }

        if (injury.allDice.length > 0) {
          draft.rollLog = [
            {
              id: `${actionId}_${draft.turn}_${draft.rollLog.length + 1}`,
              timestamp: Date.now(),
              turn: draft.turn,
              mode: "injury" as const,
              actorLabel: `[${targetP.code}] ${isGrind ? "Grind to Dust" : "Day of His Wrath"} Injury`,
              diceMod: injury.totalInjuryDiceMod,
              armourMod: Math.min(0, netArmourFlat),
              flatMod: Math.max(0, netArmourFlat),
              allDice: injury.allDice,
              keptSum: injury.keptSum,
              total: injury.total,
              outcome:
                injury.finalOutcome === "TAKEN_DOWN"
                  ? "DOWN"
                  : injury.finalOutcome === "BLOOD_ONLY"
                  ? "MINOR_HIT"
                  : injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
            },
            ...draft.rollLog,
          ].slice(0, 30);
        }

        let bloodPlaced =
          unitHasEireBerserker(targetP, ruleset.catalog) ||
          unitHasPilgrimBloodMarkerImmunity(targetP, ruleset.catalog)
            ? 0
            : injury.finalBloodPlacedOnTarget;
        if (
          isGrind &&
          !injury.appliesOoaFlag &&
          shouldPenitentsPhylacteryPlaceExtraBlood(
            p,
            tKws,
            true,
            false,
            ruleset.catalog
          ) &&
          !unitHasEireBerserker(targetP, ruleset.catalog) &&
          !unitHasPilgrimBloodMarkerImmunity(targetP, ruleset.catalog)
        ) {
          bloodPlaced += 1;
        }
        if (
          bloodPlaced > 0 &&
          unitHasActiveSacrificialLamb(targetP, targetU, ruleset.catalog)
        ) {
          targetU.flags.push("sacrificial_lamb_spent");
          bloodPlaced = Math.max(0, bloodPlaced - 1);
        }
        if (bloodPlaced > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", bloodPlaced);
        }
        if (injury.appliesDownFlag && !targetU.flags.includes("down")) {
          targetU.flags.push("down");
          targetU.flags = targetU.flags.filter(
            (f) => f !== "dug_in" && f !== "fortified"
          );
        }
        if (injury.spendsToughFlag && !targetU.flags.includes("tough_spent")) {
          targetU.flags.push("tough_spent");
        }
        if (injury.appliesOoaFlag) {
          if (!targetU.flags.includes("ooa")) targetU.flags.push("ooa");
          targetU.flags = targetU.flags.filter(
            (f) => f !== "dug_in" && f !== "fortified"
          );
          if (
            isGrind &&
            shouldTriggerBlessedMillstoneUnburden(
              p,
              u,
              targetP,
              true,
              ruleset.catalog
            ) &&
            !u.flags.includes("millstone_freed")
          ) {
            u.flags.push("millstone_freed");
            if (act.unitId === p.id) {
              const isDownLocked =
                act.downDecision === "pending" ||
                act.downDecision === "stay_down" ||
                u.flags.includes("down");
              if (act.movementSlot === "charge" && act.chargeBonusRoll !== null) {
                act.moveAllowanceInches = computeChargeMoveAllowance(
                  p,
                  ruleset,
                  act.stoodUpFromDown,
                  act.chargeBonusRoll,
                  isDownLocked,
                  draft
                );
              } else {
                act.moveAllowanceInches = computeStandardMoveAllowance(
                  p,
                  act.stoodUpFromDown,
                  isDownLocked,
                  ruleset.catalog,
                  draft,
                  ruleset
                );
              }
              act.dashAllowanceInches = computeDashMoveAllowance(
                p,
                ruleset,
                act.stoodUpFromDown,
                draft.rosters[p.side].faction,
                isDownLocked,
                draft
              );
            }
          }
          const kEffect = resolveKnightlyCodeKillEffect(
            draft,
            ruleset,
            p,
            u,
            targetP,
            tKws,
            isGrind
          );
          if (kEffect?.kind === "blessing") {
            adjustMarker(draft, ruleset, kEffect.targetUnitId, "blessing", 1);
          } else if (kEffect?.kind === "heal_blood") {
            adjustMarker(draft, ruleset, kEffect.targetUnitId, "blood", -1);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        pushSpecialCombatLog({
          targets: [
            {
              unitId: targetP.id,
              code: targetP.code,
              name: targetP.name,
              injuryPoolDesc: injury.poolSummary,
              injuryDice: injury.allDice.length > 0 ? injury.allDice : undefined,
              injuryFlatMod: netArmourFlat,
              injuryTotal: injury.allDice.length > 0 ? injury.total : undefined,
              outcome: injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
              bloodPlaced,
              notes: [],
            },
          ],
        });
        const gdInjFace = injury.allDice.length > 0
          ? ` | Inj ${formatDiceRollBreakdown({ allDice: injury.allDice, netDiceDiff: injury.totalInjuryDiceMod, poolDesc: injury.poolSummary, total: injury.total, mode: "injury" })}`
          : "";
        return succeed(
          `[${p.code}] ${isGrind ? "Grind to Dust" : "Day of His Wrath"}${rollFaceTag} vs [${targetP.code}]: ${injury.outcomeLabel}${gdInjFace}.`
        );
      }

      if (actionId === "divine_judgement" && targetP && targetU) {
        const armourSplit = resolveDefenderArmourSplit(draft, ruleset, targetP);
        const netArmourFlat = Math.max(
          ruleset.dice.armourCap,
          armourSplit.totalArmourBeforeIgnore
        );
        const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, targetP);
        const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, targetP);
        const tTokens = collectUnitTraitTokens(targetP, ruleset.catalog, tFid ?? undefined);
        const bansheeBonus = findOpposingBarbedWireBanshee(draft, ruleset, targetP, targetU) ? 1 : 0;
        const critBonus = actionOutcome === "CRITICAL" ? 1 : 0;
        const targetNegatesFire = tKws.has("NEGATE FIRE") || tKws.has("DEMONIC");
        const rng = nextDeterministicMatchRng(draft, `divine_judgement_inj_${p.id}`);
        // Divine Judgement (Mercenaries p. 6): any Out of Action Injury Table result becomes Down instead
        // WITHOUT consuming TOUGH! Pass targetHasUnspentTough: false so TOUGH is never spent, then convert OoA -> Down.
        const injury = resolveTargetInjury({
          rulesetDice: ruleset.dice,
          targetCurrentBlood: targetU.markers.blood ?? 0,
          targetCurrentBlessing: targetU.markers.blessing ?? 0,
          targetIsAlreadyDown: targetU.flags.includes("down"),
          targetIsActiveInActivation: draft.activeActivation?.unitId === targetP.id,
          useBloodbath: false,
          bloodbathCostDiscount: 0,
          extraBloodDiceSpent: 0,
          targetBlessingSpent: 0,
          baseInjuryDiceMod: critBonus + bansheeBonus,
          netFlatMod: netArmourFlat,
          isDeadly: false,
          isTortureInstrument: false,
          doubleRollBloodMarkers: false,
          forceMinorHitNoRoll: false,
          forceTakenDownNoRoll: false,
          directBloodPlacementNoRoll: null,
          hasFire: true,
          hasGas: false,
          hasShrapnel: false,
          targetNegatesFire,
          targetNegatesGas: false,
          targetNegatesShrapnel: false,
          targetIsGolem: tKws.has("GOLEM"),
          targetHasUnspentTough: false,
          targetHasStandfast: unitHasStandfastArmour(tTokens),
          targetInSoporificSmog: false,
          naamahriteMinorAsNoEffect: false,
          oracleBeastCloakUsed: false,
          mortalSufferingSinConverted: 0,
          perversionSinStripped: 0,
          targetCurrentSin: targetU.markers.sin ?? 0,
          manualInjuryDice: cleanPacket.manualInjuryDice,
          rng,
        });
        if (injury.finalOutcome === "OUT_OF_ACTION") {
          injury.finalOutcome = "TAKEN_DOWN";
          injury.outcomeLabel = "Down (Divine Judgement: OoA → Down)";
          injury.appliesOoaFlag = false;
          injury.appliesDownFlag = true;
          injury.spendsToughFlag = false;
          // Down result generates 2 Blood Markers (plus FIRE rider if not negated)
          const rollBlood = 2;
          const fireRider = targetNegatesFire ? 0 : 1;
          injury.rollBloodGenerated = rollBlood;
          injury.riderBloodGenerated = fireRider;
          injury.finalBloodPlacedOnTarget = rollBlood + fireRider;
        }
        const notes: string[] = [...injury.notes];
        const foundGuiltyBonus = shouldFoundGuiltyPlaceExtraBlood({
          state: draft,
          catalog: ruleset.catalog,
          attackerProfile: p,
          targetProfile: targetP,
          sourceId: "divine_judgement",
        })
          ? 1
          : 0;
        if (foundGuiltyBonus > 0) {
          notes.push("Found Guilty: +1 extra Blood Marker vs Fallen Warband");
        }
        if (injury.allDice.length > 0) {
          draft.rollLog = [
            {
              id: `roll_divine_judgement_${draft.turn}_${draft.rollLog.length + 1}`,
              timestamp: Date.now(),
              turn: draft.turn,
              mode: "injury" as const,
              actorLabel: `[${targetP.code}] Injury vs Divine Judgement`,
              diceMod: injury.totalInjuryDiceMod,
              armourMod: Math.min(0, netArmourFlat),
              flatMod: Math.max(0, netArmourFlat),
              allDice: injury.allDice,
              keptSum: injury.keptSum,
              total: injury.total,
              outcome:
                injury.finalOutcome === "TAKEN_DOWN"
                  ? "DOWN"
                  : injury.finalOutcome === "BLOOD_ONLY"
                  ? "MINOR_HIT"
                  : injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
            },
            ...draft.rollLog,
          ].slice(0, 30);
        }
        const totalBloodToPlace =
          unitHasEireBerserker(targetP, ruleset.catalog) ||
          unitHasPilgrimBloodMarkerImmunity(targetP, ruleset.catalog)
            ? 0
            : injury.finalBloodPlacedOnTarget + foundGuiltyBonus;
        if (totalBloodToPlace > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", totalBloodToPlace);
          if (unitHasTheMarkOfCain(targetP, ruleset.catalog)) {
            adjustMarker(draft, ruleset, p.id, "blood", totalBloodToPlace);
          }
        }
        if (injury.appliesDownFlag && !targetU.flags.includes("down")) {
          targetU.flags.push("down");
          targetU.flags = targetU.flags.filter((f) => f !== "dug_in" && f !== "fortified");
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        pushSpecialCombatLog({
          targets: [
            {
              unitId: targetP.id,
              code: targetP.code,
              name: targetP.name,
              injuryPoolDesc: injury.poolSummary,
              injuryDice: injury.allDice.length > 0 ? injury.allDice : undefined,
              injuryFlatMod: netArmourFlat,
              injuryTotal: injury.allDice.length > 0 ? injury.total : undefined,
              outcome: injury.finalOutcome,
              outcomeLabel: injury.outcomeLabel,
              bloodPlaced: totalBloodToPlace,
              notes,
            },
          ],
        });
        const djInjFace = injury.allDice.length > 0
          ? ` | Inj ${formatDiceRollBreakdown({ allDice: injury.allDice, netDiceDiff: injury.totalInjuryDiceMod, poolDesc: injury.poolSummary, total: injury.total, mode: "injury" })}`
          : "";
        return succeed(
          `[${p.code}] Divine Judgement${rollFaceTag} vs [${targetP.code}]: ${injury.outcomeLabel}${djInjFace} (+${totalBloodToPlace} Blood).`
        );
      }

      if (actionId === "ammunition_sacrament" && targetP && targetU) {
        const autoMode =
          cleanPacket.ammoSacramentMode ??
          (actorController === "bot" ? "echo" : undefined);
        if (autoMode) {
          targetU.flags = stripAmmoSacramentFlags(targetU.flags);
          targetU.flags.push(AMMO_SACRAMENT_FLAGS[autoMode]);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          pushSpecialCombatLog();
          return succeed(
            `[${p.code}] Ammunition Sacrament${rollFaceTag} granted ${getAmmoSacramentDisplayName(autoMode)} to [${targetP.code}].`
          );
        }
        draft.pendingReaction = {
          id: makeReactionId(draft, "special_action_choice"),
          kind: "special_action_choice",
          awaitingSide: p.side,
          actorUnitId: p.id,
          targetUnitId: targetP.id,
          payload: {
            actionId: "ammunition_sacrament",
            targetUnitId: targetP.id,
            outcome: actionOutcome,
            removeAmount: 1,
            ...(rollFaceBreakdown ? { rollBreakdown: rollFaceBreakdown } : {}),
            options: [
              { choiceId: "sacrament_guided", label: "Bullet of the Guided Path (Ignore Cover/Long)" },
              { choiceId: "sacrament_wrath", label: 'Cartridge of His Wrath (BLAST 2", SHRAPNEL)' },
              { choiceId: "sacrament_echo", label: "Echo of His Word (+1 InjD Ranged)" },
            ],
          },
        };
        pushSpecialCombatLog();
        return succeed(
          `[${p.code}] Ammunition Sacrament${rollFaceTag} (${actionOutcome}) — choose a Sacrament for [${targetP.code}].`
        );
      }

      return fail(`Unsupported special action "${actionLabel}".`);
    }

    case "resolve_special_choice": {
      const pending = getPendingSpecialChoice(draft);
      if (!pending) return fail("No pending special action choice to resolve.");
      if (cleanPacket.reactionId && cleanPacket.reactionId !== pending.reactionId) {
        return fail("Pending special choice ID mismatch.");
      }
      if (
        !pending.d3Allocator &&
        !pending.options.some((o) => o.choiceId === cleanPacket.choice)
      ) {
        return fail(
          `Choice "${cleanPacket.choice}" is not valid for ${getSpecialActionDisplayName(pending.actionId)}.`
        );
      }
      const actorP = findProfile(draft, pending.actorUnitId);
      const targetP = findProfile(draft, pending.targetUnitId);
      const targetU = draft.units[pending.targetUnitId];
      if (!actorP || !targetP || !targetU) {
        draft.pendingReaction = null;
        return fail("Target unit missing for pending special choice.");
      }

      draft.pendingReaction = null;

      if (pending.actionId === "scenario_take_sample") {
        const takeSource: "pit" | "ground" =
          cleanPacket.choice === "take_ground" ? "ground" : "pit";
        const res = executeFromBelowTakeSample(draft, ruleset, actorP.id, {
          takeSource,
        });
        if (!res.ok) return fail(res.reason);
        const vNotes = flushAllArmedVolatileReactionBlood(draft, ruleset, actorP.id);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          vNotes.length > 0 ? `${res.summary} • ${vNotes.join(" • ")}` : res.summary
        );
      }

      if (pending.actionId === "scenario_trade_samples") {
        const res = executeFromBelowTradeSamples(
          draft,
          ruleset,
          actorP.id,
          targetP.id,
          {
            selfFinalCount:
              typeof cleanPacket.tradeSelfFinalCount === "number"
                ? cleanPacket.tradeSelfFinalCount
                : pending.tradeAllocator?.defaultSelfFinalCount,
          }
        );
        if (!res.ok) return fail(res.reason);
        const vNotes = flushAllArmedVolatileReactionBlood(draft, ruleset, actorP.id);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          vNotes.length > 0 ? `${res.summary} • ${vNotes.join(" • ")}` : res.summary
        );
      }

      if (
        (pending.actionId === "arise_and_be_healed" ||
          pending.actionId === "ilm_al_mizan") &&
        pending.d3Allocator
      ) {
        const alloc = pending.d3Allocator;
        const reqStand =
          typeof cleanPacket.standUp === "boolean"
            ? cleanPacket.standUp
            : alloc.defaultStandUp;
        let reqBlood =
          typeof cleanPacket.removeBlood === "number" &&
          Number.isFinite(cleanPacket.removeBlood)
            ? Math.max(0, Math.min(alloc.removableBlood, Math.round(cleanPacket.removeBlood)))
            : alloc.defaultRemoveBlood;
        let reqInf =
          typeof cleanPacket.removeInfection === "number" &&
          Number.isFinite(cleanPacket.removeInfection)
            ? Math.max(0, Math.min(alloc.removableInfection, Math.round(cleanPacket.removeInfection)))
            : alloc.defaultRemoveInfection;
        if (reqBlood + reqInf > alloc.d3Roll) {
          reqBlood = Math.max(0, alloc.d3Roll - reqInf);
        }

        const didStand = Boolean(reqStand && alloc.canStandUp);
        if (didStand) {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          const curAct = draft.activeActivation;
          if (
            curAct &&
            curAct.unitId === actorP.id &&
            targetP.id === actorP.id &&
            curAct.beganActivationDown
          ) {
            curAct.downDecision = "stood_free";
            curAct.stoodUpFromDown = false;
            curAct.moveAllowanceInches = computeStandardMoveAllowance(
              actorP,
              false,
              false,
              ruleset.catalog,
              draft,
              ruleset
            );
            curAct.dashAllowanceInches = computeDashMoveAllowance(
              actorP,
              ruleset,
              false,
              draft.rosters[actorP.side].faction,
              false,
              draft
            );
          }
        }
        if (reqInf > 0) {
          adjustMarker(draft, ruleset, targetP.id, "infection", -reqInf);
        }
        if (reqBlood > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", -reqBlood);
        }
        const totalRemoved = reqInf + reqBlood;
        if (totalRemoved > 0) {
          for (const bearer of findLiveFriendlyTabotBearers(draft, ruleset, actorP.side)) {
            adjustMarker(draft, ruleset, bearer.id, "blessing", 1);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        const actDisplay = getSpecialActionDisplayName(pending.actionId);
        const parts: string[] = [];
        if (didStand) parts.push("stood up");
        if (reqBlood > 0) parts.push(`−${reqBlood} Blood`);
        if (reqInf > 0) parts.push(`−${reqInf} Infection`);
        return succeed(
          `[${actorP.code}] ${actDisplay} (D3=${alloc.d3Roll}) on [${targetP.code}]: ${
            parts.length > 0 ? parts.join(", ") : "no changes"
          }.`
        );
      }

      if (pending.actionId === "school_of_medicine") {
        if (cleanPacket.choice === "stand_up") {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(`[${actorP.code}] School of Medicine stood up [${targetP.code}].`);
        }
        if (cleanPacket.choice === "remove_infection") {
          const rem = (targetU.markers.infection ?? 0) > 0 ? 1 : 0;
          if (rem > 0) {
            adjustMarker(draft, ruleset, targetP.id, "infection", -1);
            for (const bearer of findLiveFriendlyTabotBearers(draft, ruleset, actorP.side)) {
              adjustMarker(draft, ruleset, bearer.id, "blessing", 1);
            }
          }
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(`[${actorP.code}] School of Medicine removed ${rem} Infection Marker from [${targetP.code}].`);
        }
        const beforeBlood = targetU.markers.blood ?? 0;
        const removed = Math.min(2, beforeBlood);
        if (removed > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", -removed);
          for (const bearer of findLiveFriendlyTabotBearers(draft, ruleset, actorP.side)) {
            adjustMarker(draft, ruleset, bearer.id, "blessing", 1);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `[${actorP.code}] School of Medicine removed ${removed} Blood Marker(s) from [${targetP.code}].`
        );
      }

      if (pending.actionId === "gift_of_the_sacrament") {
        if (cleanPacket.choice === "keep") {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `[${actorP.code}] Gift of the Sacrament (${pending.outcome}) kept markers on [${targetP.code}].`
          );
        }
        const chosenMarker: "blood" | "infection" =
          cleanPacket.choice === "infection" ? "infection" : "blood";
        const beforeCount = targetU.markers[chosenMarker] ?? 0;
        const removed = Math.min(beforeCount, pending.removeAmount);
        if (removed > 0) {
          adjustMarker(draft, ruleset, targetP.id, chosenMarker, -removed);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `[${actorP.code}] Gift of the Sacrament (${pending.outcome}) removed ${removed} ${chosenMarker === "infection" ? "Infection" : "Blood"} from [${targetP.code}].`
        );
      }

      if (pending.actionId === "treat") {
        if (cleanPacket.choice === "stand_up") {
          targetU.flags = targetU.flags.filter((f) => f !== "down");
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(`[${actorP.code}] Treat ACTION stood up [${targetP.code}].`);
        }
        const beforeBlood = targetU.markers.blood ?? 0;
        const removed = beforeBlood > 0 ? 1 : 0;
        if (removed > 0) {
          adjustMarker(draft, ruleset, targetP.id, "blood", -removed);
          for (const bearer of findLiveFriendlyTabotBearers(draft, ruleset, actorP.side)) {
            adjustMarker(draft, ruleset, bearer.id, "blessing", 1);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          removed > 0
            ? `[${actorP.code}] Treat ACTION removed 1 BLOOD MARKER from [${targetP.code}].`
            : `[${actorP.code}] Treat ACTION succeeded (0 Blood removed from [${targetP.code}]).`
        );
      }

      if (pending.actionId === "ammunition_sacrament") {
        const kind: AmmoSacramentKind =
          cleanPacket.choice === "sacrament_wrath"
            ? "wrath"
            : cleanPacket.choice === "sacrament_echo"
            ? "echo"
            : "guided";
        targetU.flags = stripAmmoSacramentFlags(targetU.flags);
        targetU.flags.push(AMMO_SACRAMENT_FLAGS[kind]);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `[${actorP.code}] Ammunition Sacrament granted ${getAmmoSacramentDisplayName(kind)} to [${targetP.code}] until the end of its next Activation.`
        );
      }

      return fail("Unsupported pending special choice action.");
    }

    case "cancel_retreat_free_strike": {
      const pending = getPendingRetreatFreeStrike(draft);
      if (!pending) return fail("No pending Retreat Free Strike to cancel.");
      if (cleanPacket.reactionId && cleanPacket.reactionId !== pending.reactionId) {
        return fail("Pending Retreat Free Strike ID mismatch.");
      }
      if (pending.anyRollMade) {
        return fail("Cannot cancel Retreat after a Free Strike roll has already been made.");
      }
      draft.pendingReaction = null;
      const act = draft.activeActivation;
      if (
        act &&
        act.unitId === pending.retreatingUnitId &&
        act.moveUsedInches < 0.05
      ) {
        if (act.movementSlot === "retreat") {
          act.movementSlot = null;
        }
        if (act.activeDragMode === "retreat") {
          act.activeDragMode = "idle";
        }
      }
      const retP = findProfile(draft, pending.retreatingUnitId);
      return succeed(
        `[${retP?.code ?? pending.retreatingUnitId}] cancelled Retreat before Free Strikes (Move/Retreat unspent).`
      );
    }

    case "resolve_retreat_free_strike": {
      const pending = getPendingRetreatFreeStrike(draft);
      if (!pending) return fail("No pending Retreat Free Strike to resolve.");
      if (cleanPacket.reactionId && cleanPacket.reactionId !== pending.reactionId) {
        return fail("Pending Retreat Free Strike ID mismatch.");
      }
      const retP = findProfile(draft, pending.retreatingUnitId);
      const retU = draft.units[pending.retreatingUnitId];
      if (!retP || !retU) {
        draft.pendingReaction = null;
        return fail("Retreating unit missing.");
      }

      const nextPayload: PendingRetreatFreeStrikePayload = {
        retreatingUnitId: pending.retreatingUnitId,
        retreatingSide: pending.retreatingSide,
        destination: { ...pending.destination },
        preferClimbDown: pending.preferClimbDown,
        onRetreatHooksApplied: pending.onRetreatHooksApplied,
        onRetreatNotes: [...pending.onRetreatNotes],
        strikesQueue: pending.strikesQueue.map((s) => ({ ...s })),
        currentIndex: pending.currentIndex,
        anyRollMade: pending.anyRollMade,
        resolvedSummaries: [...pending.resolvedSummaries],
      };

      // Apply Leech Grip / Lockjaw Bite / Pride Burning Shame strictly ONCE before roll #1
      if (!nextPayload.onRetreatHooksApplied) {
        const notes = applyRetreatOnLeaveHooks(
          draft,
          ruleset,
          pending.retreatingUnitId
        );
        nextPayload.onRetreatNotes.push(...notes);
        nextPayload.onRetreatHooksApplied = true;
      }

      // Skip any striker that is no longer alive/active before rolling
      while (
        nextPayload.currentIndex < nextPayload.strikesQueue.length &&
        (!draft.units[nextPayload.strikesQueue[nextPayload.currentIndex].strikerId] ||
          isUnitNonBlocking(
            draft.units[nextPayload.strikesQueue[nextPayload.currentIndex].strikerId],
            ruleset.statusFlags
          ))
      ) {
        nextPayload.currentIndex += 1;
      }

      const activeStrike =
        nextPayload.strikesQueue[nextPayload.currentIndex] ?? null;
      let lastStrikeSummary = "";

      if (activeStrike) {
        nextPayload.anyRollMade = true;
        const toggles: CombatAttackToggles = {
          ...(cleanPacket.attackerBlessingSpent
            ? { attackerBlessingSpent: cleanPacket.attackerBlessingSpent }
            : {}),
          ...(cleanPacket.attackerBloodSpentByOpponent !== undefined
            ? {
                attackerBloodSpentByOpponent:
                  cleanPacket.attackerBloodSpentByOpponent,
              }
            : {}),
          ...(cleanPacket.attackerInfectionSpentByOpponent !== undefined
            ? {
                attackerInfectionSpentByOpponent:
                  cleanPacket.attackerInfectionSpentByOpponent,
              }
            : {}),
          ...(cleanPacket.manualActionDiceMod
            ? { manualActionDiceMod: cleanPacket.manualActionDiceMod }
            : {}),
          ...(cleanPacket.spendTargetBlood !== undefined
            ? {
                spendTargetBlood: cleanPacket.spendTargetBlood,
                extraBloodDiceSpent: cleanPacket.spendTargetBlood,
              }
            : {}),
          ...(cleanPacket.spendTargetInfection !== undefined
            ? {
                spendTargetInfection: cleanPacket.spendTargetInfection,
                extraInfectionDiceSpent: cleanPacket.spendTargetInfection,
              }
            : {}),
          ...(cleanPacket.spendTargetBlessings
            ? {
                spendTargetBlessings: cleanPacket.spendTargetBlessings,
                targetBlessingSpent: cleanPacket.spendTargetBlessings,
              }
            : {}),
          ...(cleanPacket.useBloodbath ? { useBloodbath: true } : {}),
          ...(cleanPacket.manualInjuryDiceMod
            ? { manualInjuryDiceMod: cleanPacket.manualInjuryDiceMod }
            : {}),
          ...(cleanPacket.manualFlatInjuryMod
            ? {
                manualFlatInjuryMod: cleanPacket.manualFlatInjuryMod,
                manualInjuryFlatMod: cleanPacket.manualFlatInjuryMod,
              }
            : {}),
        };

        const rng = nextDeterministicMatchRng(
          draft,
          `retreat_fs_${activeStrike.strikerId}_s${activeStrike.subAttackIndex}_i${nextPayload.currentIndex}`
        );
        const fsRes = resolveSingleRetreatFreeStrike({
          draft,
          ruleset,
          retreatingUnitId: pending.retreatingUnitId,
          strike: activeStrike,
          toggles,
          manualActionDice: cleanPacket.manualActionDice ?? null,
          manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
          rng,
        });
        if (!fsRes.ok) {
          return fail(fsRes.reason ?? "Failed to resolve Retreat Free Strike.");
        }

        if (fsRes.plan && fsRes.action) {
          hooks.onCombatSubAttackCommitted?.({
            draft,
            before: state,
            ruleset,
            attackerId: activeStrike.strikerId,
            actionMode: "free_strike",
            isMeleeAttack: fsRes.action.isMeleeAttack,
            isTrueAttack: true,
            unitDeltas: fsRes.plan.unitDeltas,
            combatLogEntry: fsRes.plan.combatLogEntry,
          });
        }

        lastStrikeSummary = `[${activeStrike.strikerCode}] ${activeStrike.weaponLabel}${
          activeStrike.subAttackTotal > 1
            ? ` (${activeStrike.subAttackIndex}/${activeStrike.subAttackTotal})`
            : ""
        }: ${fsRes.outcomeSummary}`;
        nextPayload.resolvedSummaries.push(lastStrikeSummary);

        if (checkImmediateTableWipe(draft, ruleset, descriptor)) {
          draft.pendingReaction = null;
          draft.activeActivation = null;
          draft.jointActivation = null;
          return succeed(fsRes.haltedReason ?? lastStrikeSummary);
        }

        if (fsRes.haltedByDownOrOoa) {
          draft.pendingReaction = null;
          const act = draft.activeActivation;
          if (act && act.unitId === retP.id) {
            act.movementSlot = "retreat";
            if (
              !act.appliedTriggers.includes("first_action_charge") &&
              !act.appliedTriggers.includes("first_action_non_charge")
            ) {
              act.appliedTriggers.push("first_action_non_charge");
            }
          }
          if (draft.scenarioState) {
            finishActiveActivation(draft, ruleset, descriptor, retP.side);
          } else {
            if (!retU.flags.includes("activated")) {
              retU.flags.push("activated");
            }
            draft.activeActivation = null;
            draft.jointActivation = null;
          }
          return succeed(
            fsRes.haltedReason ??
              `[${retP.code}] felled by Free Strike during Retreat — Activation ended.`
          );
        }

        nextPayload.currentIndex += 1;
      }

      // Advance past any dead strikers before checking if queue is complete
      while (
        nextPayload.currentIndex < nextPayload.strikesQueue.length &&
        (!draft.units[nextPayload.strikesQueue[nextPayload.currentIndex].strikerId] ||
          isUnitNonBlocking(
            draft.units[nextPayload.strikesQueue[nextPayload.currentIndex].strikerId],
            ruleset.statusFlags
          ))
      ) {
        nextPayload.currentIndex += 1;
      }

      // If more Free Strikes remain in queue, stay in pendingReaction for the next strike
      if (nextPayload.currentIndex < nextPayload.strikesQueue.length) {
        const nextStrike = nextPayload.strikesQueue[nextPayload.currentIndex];
        draft.pendingReaction = {
          id: pending.reactionId,
          kind: "retreat_free_strike",
          awaitingSide: pending.awaitingSide,
          actorUnitId: nextStrike.strikerId,
          targetUnitId: pending.retreatingUnitId,
          payload: nextPayload as unknown as Record<string, unknown>,
        };
        return succeed(
          `Free Strike ${nextPayload.currentIndex}/${nextPayload.strikesQueue.length} (${lastStrikeSummary}) — next: [${nextStrike.strikerCode}] ${nextStrike.weaponLabel}.`
        );
      }

      // All Free Strikes survived! Clear pendingReaction and complete the Retreat move cleanly.
      draft.pendingReaction = null;
      const act = draft.activeActivation;
      const prevPos = { x: retU.x, y: retU.y, z: retU.z };
      const destRot = normalizeDegrees(nextPayload.destination.rot ?? retU.rot);
      const maxRemain =
        act && act.unitId === retP.id
          ? Math.max(0.05, act.moveAllowanceInches - act.moveUsedInches)
          : Math.max(
              0.05,
              computeStandardMoveAllowance(
                retP,
                false,
                false,
                ruleset.catalog,
                draft,
                ruleset
              )
            );
      const blockers = buildActiveBlockers(draft, ruleset, retP.id);
      const effectiveRetreatTerrain = buildEffectiveMoveTerrainForUnit(
        draft,
        retP,
        ruleset
      );
      const evalPath = evaluateMovePath3D({
        rawPoints: [
          { x: retU.x, y: retU.y },
          { x: nextPayload.destination.x, y: nextPayload.destination.y },
        ],
        startZ: retU.z,
        rot: destRot,
        base: retP.base,
        effHeight: getEffectiveSilhouetteHeight(retP, retU, ruleset.statusFlags),
        maxMove: maxRemain,
        effectiveMoveCharacteristic:
          act && act.unitId === retP.id ? act.moveAllowanceInches : maxRemain,
        preferClimbDown: nextPayload.preferClimbDown,
        fly: retP.fly,
        ignoreDifficultTerrain: unitIgnoresDifficultTerrain(
          retP,
          ruleset.catalog,
          draft.rosters[retP.side].faction,
          draft
        ),
        autoSnapZ: true,
        clampToMove: true,
        terrain: effectiveRetreatTerrain,
        movementRules: ruleset.movement,
        blockers,
        board: draft.board,
      });

      retU.x = roundCoord(evalPath.landingPos.x);
      retU.y = roundCoord(evalPath.landingPos.y);
      retU.z = roundCoord(evalPath.landingZ);
      retU.rot = destRot;
      snapNonOverlappingSafe(draft, ruleset, retP.id, prevPos);

      retU.flags = stripStealthFlags(
        retU.flags.filter((f) => f !== "dug_in" && f !== "fortified")
      );
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [retP.id] });

      const spent = roundCoord(Math.max(0.01, evalPath.clampedEffectiveDist));
      if (act && act.unitId === retP.id) {
        act.movementSlot = "retreat";
        act.activeDragMode = "idle";
        act.moveUsedInches = roundCoord(act.moveUsedInches + spent);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
      }

      hooks.onUnitMoveCommitted?.({
        draft,
        before: state,
        ruleset,
        unitId: retP.id,
        mode: "retreat",
        spentInches: spent,
      });
      if (isFromBelowMatch(draft)) {
        flushAllArmedVolatileReactionBlood(draft, ruleset, retP.id);
      }

      const summaryParts: string[] = [];
      if (nextPayload.onRetreatNotes.length > 0) {
        summaryParts.push(nextPayload.onRetreatNotes.join("; "));
      }
      if (nextPayload.resolvedSummaries.length > 0) {
        summaryParts.push(nextPayload.resolvedSummaries.join(" | "));
      }
      return succeed(
        `[${retP.code}] survived Free Strikes (${summaryParts.join(" • ")}) and completed Retreat to (${retU.x.toFixed(1)}", ${retU.y.toFixed(1)}").`
      );
    }

    case "resolve_combat_scatter": {
      const pending = getPendingCombatScatter(draft);
      if (!pending) return fail("No pending combat scatter reaction.");
      const msRes = resolveMultiStepCombatScatter({
        state: draft,
        ruleset,
        reactionId: cleanPacket.reactionId,
        mode: cleanPacket.mode,
        angleDeg: cleanPacket.angleDeg,
        rng: nextDeterministicMatchRng(draft, `ms_scat_${pending.reactionId}`),
      });
      if (!msRes.ok) return fail(msRes.reason ?? "Illegal scatter resolution.");
      const nextState = msRes.state;
      const hadActiveScatter = Boolean(
        draft.activeActivation?.unitId === pending.payload.finalization.attackerId
      );
      if (msRes.committedLogEntry) {
        if (isFromBelowMatch(nextState)) {
          for (const d of msRes.committedPlan?.unitDeltas ?? []) {
            if (d.movedTo) {
              checkIchorPitForcedMove(
                nextState,
                d.unitId,
                pending.payload.finalization.attackerId,
                nextDeterministicMatchRng(nextState, `ichor_scat_${d.unitId}`),
                ruleset,
                state.units[d.unitId]
              );
            }
          }
        }
        hooks.onCombatSubAttackCommitted?.({
          draft: nextState,
          before: state,
          ruleset,
          attackerId: pending.payload.finalization.attackerId,
          actionMode: pending.payload.finalization.actionMode,
          isMeleeAttack: pending.payload.finalization.isMeleeAttack,
          isTrueAttack: true,
          unitDeltas: msRes.committedPlan?.unitDeltas ?? [],
          combatLogEntry: msRes.committedLogEntry,
        });
      }
      if (msRes.stage === "done") {
        if (isFromBelowMatch(nextState)) {
          flushAllArmedVolatileReactionBlood(
            nextState,
            ruleset,
            pending.payload.finalization.attackerId
          );
        }
        if (hadActiveScatter && !nextState.activeActivation) {
          hooks.onActivationEnded?.({
            draft: nextState,
            ruleset,
            unitId: pending.payload.finalization.attackerId,
          });
        }
        if (isFromBelowMatch(nextState)) {
          syncFromBelowOoADropsAndVisuals(nextState, ruleset);
        }
      }
      if (
        nextState.scenarioState?.phase === "activation" &&
        !nextState.activeActivation &&
        !nextState.pendingReaction &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "south") &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "north")
      ) {
        beginMoralePhase(nextState, ruleset, descriptor);
      }
      nextState.actionLog = [
        ...(state.actionLog ?? []),
        cleanPacket as SerializedMatchAction,
      ];
      return {
        ok: true,
        state: nextState,
        awaitingSide: getAwaitingSide(nextState, ruleset),
        summary: msRes.toastMessage,
      };
    }

    case "resolve_combat_pre_injury": {
      const pending = getPendingCombatPreInjury(draft);
      if (!pending) return fail("No pending pre-Injury reaction.");
      const msRes = resolveMultiStepCombatPreInjury({
        state: draft,
        ruleset,
        reactionId: cleanPacket.reactionId,
        useBloodMagic: cleanPacket.useBloodMagic,
        bloodMagicSinDeductions: cleanPacket.bloodMagicSinDeductions,
        bowOfLetheMode: cleanPacket.bowOfLetheMode,
        useSurgicalStrike: cleanPacket.useSurgicalStrike,
        useVileFerment: cleanPacket.useVileFerment,
        perTargetModifiers: cleanPacket.perTargetModifiers,
        manualInjuryDice: cleanPacket.manualInjuryDice,
        rng: nextDeterministicMatchRng(draft, `ms_preinj_${pending.reactionId}`),
      });
      if (!msRes.ok) return fail(msRes.reason ?? "Illegal pre-Injury resolution.");
      const nextState = msRes.state;
      const hadActivePreInj = Boolean(
        draft.activeActivation?.unitId === pending.payload.finalization.attackerId
      );
      if (msRes.committedLogEntry) {
        if (isFromBelowMatch(nextState)) {
          for (const d of msRes.committedPlan?.unitDeltas ?? []) {
            if (d.movedTo) {
              checkIchorPitForcedMove(
                nextState,
                d.unitId,
                pending.payload.finalization.attackerId,
                nextDeterministicMatchRng(nextState, `ichor_pi_${d.unitId}`),
                ruleset,
                state.units[d.unitId]
              );
            }
          }
        }
        hooks.onCombatSubAttackCommitted?.({
          draft: nextState,
          before: state,
          ruleset,
          attackerId: pending.payload.finalization.attackerId,
          actionMode: pending.payload.finalization.actionMode,
          isMeleeAttack: pending.payload.finalization.isMeleeAttack,
          isTrueAttack: true,
          unitDeltas: msRes.committedPlan?.unitDeltas ?? [],
          combatLogEntry: msRes.committedLogEntry,
        });
      }
      if (msRes.stage === "done") {
        if (isFromBelowMatch(nextState)) {
          flushAllArmedVolatileReactionBlood(
            nextState,
            ruleset,
            pending.payload.finalization.attackerId
          );
        }
        if (hadActivePreInj && !nextState.activeActivation) {
          hooks.onActivationEnded?.({
            draft: nextState,
            ruleset,
            unitId: pending.payload.finalization.attackerId,
          });
        }
        if (isFromBelowMatch(nextState)) {
          syncFromBelowOoADropsAndVisuals(nextState, ruleset);
        }
      }
      if (
        nextState.scenarioState?.phase === "activation" &&
        !nextState.activeActivation &&
        !nextState.pendingReaction &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "south") &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "north")
      ) {
        beginMoralePhase(nextState, ruleset, descriptor);
      }
      nextState.actionLog = [
        ...(state.actionLog ?? []),
        cleanPacket as SerializedMatchAction,
      ];
      return {
        ok: true,
        state: nextState,
        awaitingSide: getAwaitingSide(nextState, ruleset),
        summary: msRes.toastMessage,
      };
    }

    case "resolve_ledge_fall": {
      const pending = getPendingCombatLedgeFall(draft);
      if (!pending) return fail("No pending Ledge-Fall reaction.");
      const msRes = resolveMultiStepCombatLedgeFall({
        state: draft,
        ruleset,
        reactionId: cleanPacket.reactionId,
        blessingSpent: cleanPacket.blessingSpent,
        bloodSpentByOpponent: cleanPacket.bloodSpentByOpponent,
        infectionSpentByOpponent: cleanPacket.infectionSpentByOpponent,
        useBlackHeart: cleanPacket.useBlackHeart,
        usePieceOfSilver: cleanPacket.usePieceOfSilver,
        sinDeductionsOverride: cleanPacket.sinDeductionsOverride,
        manualActionDice: cleanPacket.manualActionDice,
        manualFallInjuryDice: cleanPacket.manualFallInjuryDice,
        rng: nextDeterministicMatchRng(draft, `ms_ledge_${pending.reactionId}`),
      });
      if (!msRes.ok) return fail(msRes.reason ?? "Illegal Ledge-Fall resolution.");
      const nextState = msRes.state;
      const fin = pending.payload.finalization;
      const hadActiveLedge = Boolean(draft.activeActivation?.unitId === fin.attackerId);
      if (msRes.committedLogEntry) {
        if (isFromBelowMatch(nextState)) {
          for (const d of msRes.committedPlan?.unitDeltas ?? []) {
            if (d.movedTo) {
              checkIchorPitForcedMove(
                nextState,
                d.unitId,
                fin.attackerId,
                nextDeterministicMatchRng(nextState, `ichor_lf_${d.unitId}`),
                ruleset,
                state.units[d.unitId]
              );
            }
          }
        }
        hooks.onCombatSubAttackCommitted?.({
          draft: nextState,
          before: state,
          ruleset,
          attackerId: fin.attackerId,
          actionMode: fin.actionMode,
          isMeleeAttack: fin.isMeleeAttack,
          isTrueAttack: true,
          unitDeltas: msRes.committedPlan?.unitDeltas ?? [],
          combatLogEntry: msRes.committedLogEntry,
        });
      }
      if (msRes.stage === "done") {
        if (isFromBelowMatch(nextState)) {
          flushAllArmedVolatileReactionBlood(nextState, ruleset, fin.attackerId);
        }
        if (hadActiveLedge && !nextState.activeActivation) {
          hooks.onActivationEnded?.({
            draft: nextState,
            ruleset,
            unitId: fin.attackerId,
          });
        }
        if (isFromBelowMatch(nextState)) {
          syncFromBelowOoADropsAndVisuals(nextState, ruleset);
        }
      }
      if (
        nextState.scenarioState?.phase === "activation" &&
        !nextState.activeActivation &&
        !nextState.pendingReaction &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "south") &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "north")
      ) {
        beginMoralePhase(nextState, ruleset, descriptor);
      }
      nextState.actionLog = [
        ...(state.actionLog ?? []),
        cleanPacket as SerializedMatchAction,
      ];
      return {
        ok: true,
        state: nextState,
        awaitingSide: getAwaitingSide(nextState, ruleset),
        summary: msRes.toastMessage,
      };
    }

    case "resolve_combat_post_damage": {
      const pending = getPendingCombatPostDamage(draft);
      if (!pending) return fail("No pending post-damage reaction.");
      const msRes = resolveMultiStepCombatPostDamage({
        state: draft,
        ruleset,
        reactionId: cleanPacket.reactionId,
        parasiteHostChoice: cleanPacket.parasiteHostChoice,
        visceraSelfSacrificeCount: cleanPacket.visceraSelfSacrificeCount,
        knightlyCodeChoice: cleanPacket.knightlyCodeChoice,
        blessedMillstoneChoice: cleanPacket.blessedMillstoneChoice,
      });
      if (!msRes.ok) return fail(msRes.reason ?? "Illegal post-damage resolution.");
      const nextState = msRes.state;
      const postDmgAttackerId = pending.payload.finalization.attackerId;
      const hadActivePostDmg = Boolean(
        draft.activeActivation?.unitId === postDmgAttackerId
      );
      if (msRes.stage === "done") {
        if (isFromBelowMatch(nextState)) {
          flushAllArmedVolatileReactionBlood(
            nextState,
            ruleset,
            postDmgAttackerId
          );
        }
        if (hadActivePostDmg && !nextState.activeActivation) {
          hooks.onActivationEnded?.({
            draft: nextState,
            ruleset,
            unitId: postDmgAttackerId,
          });
        }
        if (isFromBelowMatch(nextState)) {
          syncFromBelowOoADropsAndVisuals(nextState, ruleset);
        }
      }
      if (
        nextState.scenarioState?.phase === "activation" &&
        !nextState.activeActivation &&
        !nextState.pendingReaction &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "south") &&
        !hasUnactivatedUnitsForSide(nextState, ruleset, "north")
      ) {
        beginMoralePhase(nextState, ruleset, descriptor);
      }
      nextState.actionLog = [
        ...(state.actionLog ?? []),
        cleanPacket as SerializedMatchAction,
      ];
      return {
        ok: true,
        state: nextState,
        awaitingSide: getAwaitingSide(nextState, ruleset),
        summary: msRes.toastMessage,
      };
    }

    case "resolve_interrupt": {
      const top = peekInterruptFrame(draft);
      if (!top) return fail("No pending interrupt frame to resolve.");
      if (top.frameId !== cleanPacket.frameId) {
        return fail(`Interrupt frame ID mismatch (expected "${top.frameId}", got "${cleanPacket.frameId}").`);
      }

      // 1. Combat-owned interrupt frames (`Black Grail Shield`, `Eye of God` combat/ledge, 4 Hit-Swaps, Combat Talisman)
      if (isCombatOwnedInterruptFrame(top)) {
        const hadActive = Boolean(draft.activeActivation);
        const activeUid = draft.activeActivation?.unitId ?? null;
        const msRes = resolveCombatInterruptFrame({
          state: draft,
          ruleset,
          frameId: cleanPacket.frameId,
          optionId: cleanPacket.optionId,
          blessingSpent: cleanPacket.blessingSpent,
          bloodSpent: cleanPacket.bloodSpent,
          infectionSpent: cleanPacket.infectionSpent,
          usePieceOfSilver: cleanPacket.usePieceOfSilver,
          manualDice: cleanPacket.manualDice ?? null,
          rng: nextDeterministicMatchRng(draft, `int_cbt_${top.frameId}`),
        });
        if (!msRes.ok) {
          return fail(msRes.reason ?? "Failed to resolve combat interrupt.");
        }
        const nextState = msRes.state;
        syncPieceOfSilverPoolOnUnitOoA(nextState, ruleset);
        if (isSupplyRaidMatch(nextState)) {
          syncSupplyRaidVp(nextState, ruleset);
        }
        if (msRes.committedLogEntry) {
          hooks.onCombatSubAttackCommitted?.({
            draft: nextState,
            before: state,
            ruleset,
            attackerId: msRes.committedLogEntry.attackerId,
            actionMode: msRes.committedLogEntry.kind,
            isMeleeAttack: msRes.committedLogEntry.isMeleeAttack,
            isTrueAttack: true,
            unitDeltas: msRes.committedPlan?.unitDeltas ?? [],
            combatLogEntry: msRes.committedLogEntry,
          });
        }
        if (hadActive && activeUid && !nextState.activeActivation) {
          hooks.onActivationEnded?.({
            draft: nextState,
            ruleset,
            unitId: activeUid,
          });
        }
        if (isFromBelowMatch(nextState)) {
          syncFromBelowOoADropsAndVisuals(nextState, ruleset);
        }
        nextState.actionLog = [
          ...(nextState.actionLog ?? []),
          cleanPacket as SerializedMatchAction,
        ];
        return {
          ok: true,
          state: nextState,
          awaitingSide: getAwaitingSide(nextState, ruleset),
          summary: msRes.toastMessage,
        };
      }

      const payload = (top.payload ?? {}) as Record<string, unknown>;
      const ruleTag = String(payload.rule ?? "");
      const ctxKind = String(payload.contextKind ?? "");

      // 2. `SKIRMISHER` Pre-Charge `D3"` Evade & Post-Evade Interposing Redirect (Rulebook p. 27)
      if (ruleTag === "skirmisher_evade") {
        const phase = String(payload.phase ?? "decide");
        const chargerId = String(payload.chargerId ?? "");
        const targetId = String(payload.targetId ?? "");
        const chargeAllowance = Number(payload.chargeAllowanceInches ?? 6);
        const chargerProf = findProfile(draft, chargerId);
        const targetProf = findProfile(draft, targetId);
        const targetU = draft.units[targetId];
        if (!chargerProf || !targetProf || !targetU) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed("SKIRMISHER evade skipped (unit unavailable).");
        }

        if (phase === "decide") {
          if (cleanPacket.optionId === "hold_ground") {
            popInterruptFrame(draft, { recordDedup: true });
            return succeed(`[${targetProf.code}] held ground against [${chargerProf.code}]'s Charge.`);
          }
          // Roll D3" (1..3) and transition to active reposition stage
          const rng = nextDeterministicMatchRng(draft, `skirm_d3_${targetId}`);
          const manualD3 =
            Array.isArray(cleanPacket.manualDice) &&
            typeof cleanPacket.manualDice[0] === "number"
              ? Math.max(1, Math.min(3, Math.round(cleanPacket.manualDice[0])))
              : Math.ceil(rollD6WithRng(rng) / 2);
          const repoFrame = buildSkirmisherRepositionFrame({
            frameId: `${top.frameId}_repo`,
            dedupKey: top.dedupKey,
            chargerProfile: chargerProf,
            targetProfile: targetProf,
            chargeAllowanceInches: chargeAllowance,
            rolledAllowanceInches: manualD3,
          });
          replaceTopInterruptFrame(draft, repoFrame);
          return succeed(
            `💨 [${targetProf.code}] rolled D3 = ${manualD3}" for SKIRMISHER Evade — choose legal destination (>1" from all enemies).`
          );
        }

        // Phase === "reposition"
        const rolledD3 = Number(payload.rolledAllowanceInches ?? 1);
        let movedNote = `stayed put (0")`;
        if (cleanPacket.optionId !== "stay_put" && cleanPacket.evadeDestination) {
          const check = validateSkirmisherEvadeDestination(
            draft,
            ruleset,
            targetId,
            rolledD3,
            cleanPacket.evadeDestination
          );
          if (!check.ok) {
            return fail(check.reason ?? "Illegal SKIRMISHER evade destination.");
          }
          targetU.x = check.x;
          targetU.y = check.y;
          targetU.z = check.z;
          targetU.rot = roundCoord(normalizeDegrees(check.rot));
          targetU.flags = targetU.flags.filter((f) => f !== "fortified" && f !== "dug_in");
          movedNote = `evaded ${check.spentInches.toFixed(1)}" to (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")`;
        }
        popInterruptFrame(draft, { recordDedup: true });

        // Post-Evade Interposing Enemy Redirect (Rulebook p. 27 & p. 18):
        // Re-evaluate shortest-route Interposing Enemy geometry from charger to target's NEW position.
        let redirectNote = "";
        const act = draft.activeActivation;
        if (act && act.unitId === chargerId && act.movementSlot === "charge") {
          const reCandidates = evaluateChargeTargetCandidates(draft, ruleset, chargerId);
          const updatedTargetCand = reCandidates.find((c) => c.targetId === targetId);
          if (
            updatedTargetCand &&
            updatedTargetCand.interposingScreens.length > 0
          ) {
            // Pick nearest interposing enemy model (already sorted by route/distance)
            const newTargetId = updatedTargetCand.interposingScreens[0].unitId;
            const newTargetProf = findProfile(draft, newTargetId);
            act.declaredChargeTargetId = newTargetId;
            act.chargeTargetIds = [newTargetId];
            redirectNote = ` — Interposing Enemy [${newTargetProf?.code ?? newTargetId}] becomes mandatory Charge target!`;
          }
        }
        return succeed(`💨 [${targetProf.code}] ${movedNote}${redirectNote}`);
      }

      // 3. `Observer` `Eye of God` on Risky Dash
      if (ctxKind === "dash_eye_of_god") {
        popInterruptFrame(draft, { recordDedup: true });
        const uid = String(payload.unitId ?? "");
        const p = findProfile(draft, uid);
        const u = draft.units[uid];
        const act = draft.activeActivation;
        const dashVKey = (payload.dashVKey as string | null) ?? null;
        const holyDieselBloodNote = String(payload.holyDieselBloodNote ?? "");
        if (!p || !u || !act || act.unitId !== uid) {
          return succeed("Eye of God Dash interrupt cleared.");
        }

        if (cleanPacket.optionId === "reroll_eye_of_god") {
          const diceMod = Number(payload.diceMod ?? 0);
          const baseRng = nextDeterministicMatchRng(draft, `eog_dash_${uid}`);
          let mIdx = 0;
          const effRng =
            cleanPacket.manualDice && cleanPacket.manualDice.length > 0
              ? () => {
                  const v = cleanPacket.manualDice![mIdx++];
                  return typeof v === "number" && v >= 1 && v <= 6
                    ? (Math.round(v) - 0.5) / 6
                    : baseRng();
                }
              : baseRng;
          const reroll = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod,
            turn: draft.turn,
            actorLabel: `[${p.code}] Eye of God Re-roll (Dash)`,
            rng: effRng,
          });
          draft.rollLog = [reroll, ...draft.rollLog].slice(0, 30);
          const triggeredOne = didEyeOfGodRerollTriggerOne(reroll.allDice);
          const face = formatDiceRollBreakdown({
            allDice: reroll.allDice,
            netDiceDiff: reroll.diceMod,
            total: reroll.total,
            mode: "action",
          });
          if (triggeredOne) {
            if (unitHasActiveSacrificialLamb(p, u, ruleset.catalog)) {
              u.flags.push("sacrificial_lamb_spent");
            } else {
              adjustMarker(draft, ruleset, p.id, "blood", 1);
            }
            if (!u.flags.includes("down")) u.flags.push("down");
            act.dashFailedEndPending = true;
            finishActiveActivation(draft, ruleset, descriptor, p.side);
            return succeed(
              `👁 [${p.code}] Eye of God Dash re-roll rolled a 1 (${face}) — Failure, +1 Blood, Down, Activation ended!`
            );
          }
          if (reroll.outcome !== "FAIL") {
            act.dashPassed = true;
            act.activeDragMode = "dash";
            act.dashStartPose = {
              x: roundCoord(u.x),
              y: roundCoord(u.y),
              rot: roundCoord(normalizeDegrees(u.rot)),
            };
            hooks.onRiskyRollPassed?.({ draft, ruleset, unitId: p.id, sourceLabel: "Dash" });
            return succeed(
              `👁 [${p.code}] Eye of God Dash succeeded (${face})${holyDieselBloodNote} — up to ${act.dashAllowanceInches}".`
            );
          }
        }

        // Still failed after Eye of God (or declined): check Talisman / Crucifix / Plutocracy
        if (isActiveJointActivationNonRisky(draft, p.id)) {
          if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
          return succeed(`[${p.code}] failed Dash (Plutocracy joint roll — Activation continues).`);
        }
        if (unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
          if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
          return succeed(`[${p.code}] failed Risky Dash (Supreme Pontiff's Crucifix keeps Activation open).`);
        }
        const tal = canOfferTalismanActivationSave(draft, ruleset, p, u);
        if (tal) {
          const talFrame = buildTalismanInterruptFrame({
            frameId: makeReactionId(draft, "int_tal_dash"),
            dedupKey: `talisman_dash:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
            actorProfile: p,
            talisman: tal,
            failedRollLabel: "Dash",
            payload: { contextKind: "dash_talisman", unitId: p.id, dashVKey, holyDieselBloodNote },
          });
          if (pushInterruptFrame(draft, talFrame)) {
            return succeed(`✨ [${p.code}] failed Risky Dash — ${tal.label} available!`);
          }
        }
        act.dashFailedEndPending = true;
        finishActiveActivation(draft, ruleset, descriptor, p.side);
        return succeed(`[${p.code}] failed Risky Dash — Activation ended.`);
      }

      // 4. `Blessed Icon` / `Unholy Trinket` *Talisman* on Risky Dash
      if (ctxKind === "dash_talisman") {
        popInterruptFrame(draft, { recordDedup: true });
        const uid = String(payload.unitId ?? "");
        const p = findProfile(draft, uid);
        const u = draft.units[uid];
        const act = draft.activeActivation;
        const tal = payload.talisman as UnspentTalismanSpec | undefined;
        const dashVKey = (payload.dashVKey as string | null) ?? null;
        if (!p || !u || !act || act.unitId !== uid) {
          return succeed("Talisman Dash interrupt cleared.");
        }
        if (cleanPacket.optionId === "use_talisman" && tal) {
          if (!u.flags.includes(tal.spentFlag)) u.flags.push(tal.spentFlag);
          if (dashVKey) resolveArmedVolatileReactionBlood(draft, ruleset, p.id, dashVKey);
          return succeed(
            `✨ [${p.code}] used ${tal.label} — Dash remains a Failure, Activation continues!`
          );
        }
        act.dashFailedEndPending = true;
        finishActiveActivation(draft, ruleset, descriptor, p.side);
        return succeed(`[${p.code}] declined ${tal?.label ?? "Talisman"} — Activation ended.`);
      }

      // 5. `Observer` `Eye of God` on ★ Action
      if (ctxKind === "special_eye_of_god") {
        popInterruptFrame(draft, { recordDedup: true });
        const uid = String(payload.unitId ?? "");
        const p = findProfile(draft, uid);
        const u = draft.units[uid];
        const act = draft.activeActivation;
        const actionLabel = String(payload.actionLabel ?? "Action");
        const effectiveSpecialIsRisky = Boolean(payload.effectiveSpecialIsRisky);
        if (!p || !u || !act || act.unitId !== uid) {
          return succeed("Eye of God Action interrupt cleared.");
        }
        if (cleanPacket.optionId === "reroll_eye_of_god") {
          const diceMod = Number(payload.diceMod ?? 0);
          const baseRng = nextDeterministicMatchRng(draft, `eog_sp_${uid}`);
          let mIdx = 0;
          const effRng =
            cleanPacket.manualDice && cleanPacket.manualDice.length > 0
              ? () => {
                  const v = cleanPacket.manualDice![mIdx++];
                  return typeof v === "number" && v >= 1 && v <= 6
                    ? (Math.round(v) - 0.5) / 6
                    : baseRng();
                }
              : baseRng;
          const reroll = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod,
            turn: draft.turn,
            actorLabel: `[${p.code}] Eye of God Re-roll (${actionLabel})`,
            rng: effRng,
          });
          draft.rollLog = [reroll, ...draft.rollLog].slice(0, 30);
          const triggeredOne = didEyeOfGodRerollTriggerOne(reroll.allDice);
          const face = formatDiceRollBreakdown({
            allDice: reroll.allDice,
            netDiceDiff: reroll.diceMod,
            total: reroll.total,
            mode: "action",
          });
          if (triggeredOne) {
            if (unitHasActiveSacrificialLamb(p, u, ruleset.catalog)) {
              u.flags.push("sacrificial_lamb_spent");
            } else {
              adjustMarker(draft, ruleset, p.id, "blood", 1);
            }
            if (!u.flags.includes("down")) u.flags.push("down");
            finishActiveActivation(draft, ruleset, descriptor, p.side);
            return succeed(
              `👁 [${p.code}] Eye of God ${actionLabel} re-roll rolled a 1 (${face}) — Failure, +1 Blood, Down, Activation ended!`
            );
          }
          if (reroll.outcome !== "FAIL") {
            // Re-run the ★ Action with forced passing dice so its full effect applies cleanly
            const origPkt = payload.packet as Extract<MatchActionPacket, { type: "unit_special_action" }>;
            const usedKey = `special_action:${origPkt.actionId}`;
            act.appliedTriggers = act.appliedTriggers.filter((k) => k !== usedKey);
            const rerunRes = applyMatchAction(
              draft,
              {
                ...origPkt,
                manualActionDice: reroll.allDice.map((d) => d.value),
                usePieceOfSilver: false,
              },
              ruleset,
              descriptor
            );
            if (rerunRes.ok) {
              return {
                ok: true,
                state: rerunRes.state,
                awaitingSide: rerunRes.awaitingSide,
                summary: `👁 Eye of God (${face}) • ${rerunRes.summary}`,
              };
            }
          }
        }
        if (!effectiveSpecialIsRisky) {
          return succeed(`[${p.code}] missed ${actionLabel} — Activation continues.`);
        }
        if (unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
          return succeed(`[${p.code}] failed Risky ${actionLabel} (Supreme Pontiff's Crucifix keeps Activation open).`);
        }
        const tal = canOfferTalismanActivationSave(draft, ruleset, p, u);
        if (tal) {
          const talFrame = buildTalismanInterruptFrame({
            frameId: makeReactionId(draft, "int_tal_sp"),
            dedupKey: `talisman_sp:${draft.turn}:${p.id}:${actionLabel}:${draft.rngCursor ?? 0}`,
            actorProfile: p,
            talisman: tal,
            failedRollLabel: actionLabel,
            payload: { contextKind: "special_talisman", unitId: p.id, actionLabel },
          });
          if (pushInterruptFrame(draft, talFrame)) {
            return succeed(`✨ [${p.code}] failed Risky ${actionLabel} — ${tal.label} available!`);
          }
        }
        finishActiveActivation(draft, ruleset, descriptor, p.side);
        return succeed(`[${p.code}] failed Risky ${actionLabel} — Activation ended.`);
      }

      // 6. `Blessed Icon` / `Unholy Trinket` *Talisman* on Risky ★ Action
      if (ctxKind === "special_talisman") {
        popInterruptFrame(draft, { recordDedup: true });
        const uid = String(payload.unitId ?? "");
        const p = findProfile(draft, uid);
        const u = draft.units[uid];
        const tal = payload.talisman as UnspentTalismanSpec | undefined;
        const actionLabel = String(payload.actionLabel ?? "Action");
        if (!p || !u) return succeed("Talisman interrupt cleared.");
        if (cleanPacket.optionId === "use_talisman" && tal) {
          if (!u.flags.includes(tal.spentFlag)) u.flags.push(tal.spentFlag);
          return succeed(
            `✨ [${p.code}] used ${tal.label} — ${actionLabel} remains a Failure, Activation continues!`
          );
        }
        finishActiveActivation(draft, ruleset, descriptor, p.side);
        return succeed(`[${p.code}] declined ${tal?.label ?? "Talisman"} — Activation ended.`);
      }

      popInterruptFrame(draft, { recordDedup: true });
      return succeed(`Resolved interrupt "${top.title}".`);
    }

    case "referee_reset_activation": {
      clearInterruptStack(draft, { clearDedup: true });
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      if (!p || !u) {
        return fail("Target unit is not deployed on the battlefield.");
      }
      if (isUnitNonBlocking(u, ruleset.statusFlags)) {
        return fail("Cannot reset activation for an Out of Action model.");
      }

      if (
        draft.activeActivation &&
        (draft.activeActivation.unitId === p.id ||
          draft.activeActivation.fireteamPartnerId === p.id ||
          draft.jointActivation?.unitIds.includes(p.id))
      ) {
        const prevAct = draft.activeActivation;
        const prevJoint = draft.jointActivation;

        // If resetting a joint activation, restore BOTH partners' pre-activation state (poses, markers, flags, jointActivation)
        if (prevJoint) {
          const [idA, idB] = prevJoint.unitIds;
          const pA = findProfile(draft, idA);
          const pB = findProfile(draft, idB);
          const uA = draft.units[idA];
          const uB = draft.units[idB];
          if (pA && pB && uA && uB) {
            const snapA = prevJoint.preActivationSnapshots?.[idA];
            const snapB = prevJoint.preActivationSnapshots?.[idB];
            if (snapA) {
              uA.x = snapA.x;
              uA.y = snapA.y;
              uA.z = snapA.z;
              uA.rot = snapA.rot;
              uA.markers = { ...snapA.markers };
              uA.flags = [...snapA.flags];
            } else {
              uA.flags = uA.flags.filter((f) => f !== "activated" && f !== "deferred");
            }
            if (snapB) {
              uB.x = snapB.x;
              uB.y = snapB.y;
              uB.z = snapB.z;
              uB.rot = snapB.rot;
              uB.markers = { ...snapB.markers };
              uB.flags = [...snapB.flags];
            } else {
              uB.flags = uB.flags.filter((f) => f !== "activated" && f !== "deferred");
            }
            const aDown = uA.flags.includes("down");
            const bDown = uB.flags.includes("down");
            const buildFreshTriggers = (uid: string, includePartnerHooksTag: boolean): string[] => {
              const t: string[] = [
                findOpposingBannerOfDesertWindBearer(draft, ruleset, uid)
                  ? "banner_desert_wind_sandstorm"
                  : "banner_desert_wind_clear",
                ...(includePartnerHooksTag ? ["ft_partner_hooks_run"] : []),
              ];
              if (unitIsUnguidedBlessedFlockCommunicantAtPosition(draft, ruleset, uid)) {
                t.push("guidance_risky");
              } else {
                t.push("guidance_guided");
              }
              if (findOpposingWrathfulCherubFaceBearer(draft, ruleset, uid)) {
                t.push("cherub_must_retreat");
              }
              return t;
            };
            const partnerSnapReset: FireteamMemberEconomySnapshot = {
              unitId: idB,
              beganActivationDown: bDown,
              downDecision: bDown ? "pending" : "stood_free",
              stoodUpFromDown: false,
              movementSlot: null,
              moveAllowanceInches: computeStandardMoveAllowance(pB, false, bDown, ruleset.catalog, draft, ruleset),
              moveUsedInches: 0,
              moveActionClosed: false,
              moveStartPose: { x: roundCoord(uB.x), y: roundCoord(uB.y), rot: roundCoord(normalizeDegrees(uB.rot)) },
              declaredChargeTargetId: null,
              chargeSucceeded: null,
              chargeTargetIds: [],
              chargeBonusRoll: null,
              dashAttempted: false,
              dashPassed: false,
              dashFailedEndPending: false,
              dashAllowanceInches: computeDashMoveAllowance(pB, ruleset, false, draft.rosters[pB.side].faction, bDown, draft),
              dashUsedInches: 0,
              dashActionClosed: false,
              dashStartPose: null,
              activeDragMode: "idle",
              shootUsed: false,
              shootWasAssault: false,
              shootWasHeavy: false,
              fightUsed: false,
              fightWeaponsUsed: [],
              spellsCastIds: [],
              taediumRiskyPending: false,
              divingChargeBonusPending: false,
              appliedTriggers: buildFreshTriggers(idB, true),
            };
            draft.activeActivation = {
              unitId: idA,
              fireteamPartnerId: idB,
              fireteamPartnerSnapshot: partnerSnapReset,
              jointHitTargetIds: [],
              beganActivationDown: aDown,
              refereeOverride: prevAct.refereeOverride,
              downDecision: aDown ? "pending" : "stood_free",
              stoodUpFromDown: false,
              movementSlot: null,
              moveAllowanceInches: computeStandardMoveAllowance(pA, false, aDown, ruleset.catalog, draft, ruleset),
              moveUsedInches: 0,
              moveActionClosed: false,
              moveStartPose: { x: roundCoord(uA.x), y: roundCoord(uA.y), rot: roundCoord(normalizeDegrees(uA.rot)) },
              declaredChargeTargetId: null,
              chargeSucceeded: null,
              chargeTargetIds: [],
              chargeBonusRoll: null,
              dashAttempted: false,
              dashPassed: false,
              dashFailedEndPending: false,
              dashAllowanceInches: computeDashMoveAllowance(pA, ruleset, false, draft.rosters[pA.side].faction, aDown, draft),
              dashUsedInches: 0,
              dashActionClosed: false,
              dashStartPose: null,
              activeDragMode: "idle",
              shootUsed: false,
              shootWasAssault: false,
              shootWasHeavy: false,
              fightUsed: false,
              fightWeaponsUsed: [],
              spellsCastIds: [],
              taediumRiskyPending: false,
              divingChargeBonusPending: false,
              appliedTriggers: buildFreshTriggers(idA, false),
            };
            draft.jointActivation = {
              ...prevJoint,
              endedUnitIds: [],
              hitsInflictedByUnitId: { [idA]: [], [idB]: [] },
            };
            if (
              draft.pendingReaction &&
              (draft.pendingReaction.actorUnitId === idA ||
                draft.pendingReaction.actorUnitId === idB)
            ) {
              draft.pendingReaction = null;
            }
            return succeed(
              `⚖ Referee reset joint activation for [${pA.code}] + [${pB.code}] (both partners restored).`
            );
          }
        }

        const startingDown = u.flags.includes("down");
        const mainBannerTag = findOpposingBannerOfDesertWindBearer(draft, ruleset, p.id)
          ? "banner_desert_wind_sandstorm"
          : "banner_desert_wind_clear";
        const resetTriggers: string[] = [mainBannerTag];
        if (unitIsUnguidedBlessedFlockCommunicantAtPosition(draft, ruleset, p.id)) {
          resetTriggers.push("guidance_risky");
        } else {
          resetTriggers.push("guidance_guided");
        }
        if (findOpposingWrathfulCherubFaceBearer(draft, ruleset, p.id)) {
          resetTriggers.push("cherub_must_retreat");
        }
        draft.activeActivation = {
          unitId: p.id,
          fireteamPartnerId: prevAct.fireteamPartnerId,
          ...(prevAct.fireteamPartnerSnapshot
            ? { fireteamPartnerSnapshot: prevAct.fireteamPartnerSnapshot }
            : {}),
          ...(prevAct.fireteamPartnerId ? { jointHitTargetIds: [] } : {}),
          beganActivationDown: startingDown,
          refereeOverride: prevAct.refereeOverride,
          downDecision: startingDown ? "pending" : "stood_free",
          stoodUpFromDown: false,
          movementSlot: null,
          moveAllowanceInches: computeStandardMoveAllowance(
            p,
            false,
            startingDown,
            ruleset.catalog,
            draft,
            ruleset
          ),
          moveUsedInches: 0,
          moveActionClosed: false,
          moveStartPose: {
            x: roundCoord(u.x),
            y: roundCoord(u.y),
            rot: roundCoord(normalizeDegrees(u.rot)),
          },
          declaredChargeTargetId: null,
          chargeSucceeded: null,
          chargeTargetIds: [],
          chargeBonusRoll: null,
          dashAttempted: false,
          dashPassed: false,
          dashFailedEndPending: false,
          dashAllowanceInches: computeDashMoveAllowance(
            p,
            ruleset,
            false,
            draft.rosters[p.side].faction,
            startingDown,
            draft
          ),
          dashUsedInches: 0,
          dashActionClosed: false,
          dashStartPose: null,
          activeDragMode: "idle",
          shootUsed: false,
          shootWasAssault: false,
          shootWasHeavy: false,
          fightUsed: false,
          fightWeaponsUsed: [],
          spellsCastIds: [],
          taediumRiskyPending: false,
          divingChargeBonusPending: false,
          appliedTriggers: resetTriggers,
        };
        if (draft.pendingReaction?.actorUnitId === p.id) {
          draft.pendingReaction = null;
        }
        return succeed(
          `⚖ Referee reset active locks for [${p.code}] (Move/Dash/Charge/Shoot/Fight/Spells cleared).`
        );
      }

      u.flags = u.flags.filter((f) => f !== "activated" && f !== "deferred");
      return succeed(
        `⚖ Referee reset activation status for [${p.code}] (ready to activate again).`
      );
    }

    case "end_activation": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const p = findProfile(draft, act.unitId);
      if (!p) return fail("Active unit profile missing.");
      const endEcon = evaluateActivationEconomy(draft, ruleset, p.id);
      if (endEcon?.cherubMustRetreatPending) {
        return fail(
          endEcon.cherubMustRetreatReason ??
            "Cower Before The Lord: must take a Retreat ACTION before ending Activation."
        );
      }
      const endTicks = applyEndOfActivationCourtTicksToDraft(draft, ruleset, p.id, true);
      if (endTicks.pervQueue.length > 0) {
        enqueueOrActivateReaction(draft, endTicks.pervQueue, { actorSide: p.side });
        return succeed(`[${p.code}] ended activation (${endTicks.sources.join(" + ")} awaiting Perversion).`);
      }
      finishActiveActivation(draft, ruleset, descriptor, p.side, {
        endingUnitId: p.id,
        forceEndBoth: cleanPacket.endBoth,
      });
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(
        draft.activeActivation
          ? `[${p.code}] ended activation — [${findProfile(draft, draft.activeActivation.unitId)?.code ?? draft.activeActivation.unitId}] carries on.`
          : `Ended activation for [${p.code}].`
      );
    }

    case "end_turn": {
      if (!draft.matchConfig?.provingGround) {
        return fail('Manual "end_turn" without Morale is only available in Proving Grounds.');
      }
      if (draft.scenarioState?.phase !== "activation" || draft.activeActivation) {
        return fail("Cannot end turn while an activation is still open.");
      }
      const prevTurn = draft.turn;
      const adv = advanceProvingGroundTurn(draft);
      if (!adv.ok) return fail(adv.reason);
      if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      }
      return succeed(`Ended Turn ${prevTurn} — started Turn ${adv.turn} (Activation).`);
    }
  }
}

export function replayMatchActionLog(
  initialState: MatchState,
  actionLog: readonly MatchActionPacket[],
  ruleset: RulesetConstants = v1_0Ruleset,
  descriptorOverride?: ScenarioDescriptor
): MatchState {
  let cur = structuredClone(initialState);
  for (let i = 0; i < actionLog.length; i++) {
    const parsed = JSON.parse(JSON.stringify(actionLog[i])) as MatchActionPacket;
    const res = applyMatchAction(cur, parsed, ruleset, descriptorOverride);
    if (!res.ok) throw new Error(`Replay failed at packet #${i} (${parsed.type}, side=${parsed.side}): ${res.reason}`);
    cur = res.state;
  }
  return cur;
}

export { getAwaitingSide };
