import { resolveTargetInjury } from "../../engine/combat";
import {
  getOpponentSpendableSuccessRollPools,
  resolveOpponentSuccessRollMarkerSpend,
  unitHasCommandBereavedAction,
  unitIsBereaved,
} from "./factions/blackGrailPassives";
import { describeDicePool, rollDicePool } from "../../engine/dice";
import {
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  detectLedgeDropOffProximity,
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
  pushSimultaneousInterruptFrames,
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
  computeReinforcementRailAnalysis,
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
  sanitizeLedgeDropOffLanding,
  scoreTurnObjectivesAndAdvance,
  setUnitOffBoardReserveDuringDeployment,
  swapDeploymentZoneSides,
  validateDeploymentPlacement,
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
  evaluateCompulsoryStartOfActivationCharge,
  evaluateEndOfActivationCourtTicks,
  evaluateMove,
  evaluatePerversionOfGodsLawsOption,
  evaluateStartOfActivationHooks,
  getEngagedOpposingUnits,
  planFrontlineFirstSinDeductions,
  resolveLockedChargeDestination,
  resolveEffectiveUnitMoveCharacteristic,
  resolveOpponentPerversionChoice,
  resolveUnitChargeBonusSpec,
  spellUsesCastSpellAction,
  unitHasChthonicVessel,
  unitHasEntropysArrow,
  unitHasLeftHandPath,
  unitHasShadowWalker,
  unitHasShockCharge,
  unitHasSlavemaster,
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
  parseWeaponKeywords,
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
  spawnFallenMartyrdomDeviceMarkerIfNeeded,
  startMultiStepCombatSubAttack,
  unitHasStandfastArmour,
  canUnitBeForcedMoved,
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
  buildAstragaloiBetInterruptFrame,
  buildDirectionalForcedMoveFrame,
  buildEyeOfGodInterruptFrame,
  buildFlowerOfLytosInterruptFrame,
  buildFoolsRewardPocketsInterruptFrame,
  buildHarrowingAssaultFrame,
  buildHerodicPressDownInterruptFrame,
  buildLoudspeakersMoveFrame,
  buildOracleBeastCloakInterruptFrame,
  buildRapidRedeployPickUnitFrame,
  buildRapidRedeployPlaceFrame,
  buildRendTheWorldPairInterruptFrame,
  buildSecretPathsArrivalFrame,
  buildSerpentMoonInterruptFrame,
  buildSkirmisherDecideFrame,
  buildSkirmisherRepositionFrame,
  buildTalismanInterruptFrame,
  buildTemporalAssassinSplitFrame,
  buildTimeSlipInterruptFrame,
  buildTooProudToFallInterruptFrame,
  canOfferEyeOfGodReroll,
  canOfferOracleBeastCloakInterrupt,
  canOfferSerpentMoonInterrupt,
  canOfferTalismanActivationSave,
  canOfferTooProudToFallInterrupt,
  canUnitSkirmisherEvade,
  computeOptimalLoudspeakersDestination,
  consumeSilverDieForSide,
  didEyeOfGodRerollTriggerOne,
  evaluateDirectionalForcedMovePath,
  findBestLegalTargetRingSpot,
  findBestSecretPathsArrivalSpot,
  findBestTimeSlipSpot,
  findNearestVisibleEnemyForUnit,
  isUnitEligibleForTurnHijack,
  pruneStaleForcedNextActivation,
  syncPieceOfSilverPoolOnUnitOoA,
  validateHarrowingAssaultDestination,
  validateLoudspeakersMoveDestination,
  validateSecretPathsArrivalDestination,
  validateSkirmisherEvadeDestination,
  validateTargetRingRedeployDestination,
  validateTimeSlipDestination,
  type UnspentTalismanSpec,
} from "./interruptRules";
import {
  BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER,
  canCastGoeticSpell,
  collectGreedyHeartsEligibleDonors,
  findBestGoeticPortalAbductPlacement,
  findEligibleInfanticideWretchedTargets,
  findLiveFriendlyHornOfLuxuriaBearer,
  findOpposingRaptInPleasureBearer,
  isBestialSkinCloakAvailableThisTurn,
  listGoeticPortalAbductableEnemies,
  listUncaringGluttonyTargets,
  listWhatIsYoursIsMineTargets,
  markBestialSkinCloakUsedThisTurn,
  spendGoeticSpellCost,
  validateCovetedPositionSwap,
  validateGoeticPortalAbducteeDestination,
  validateGoeticPortalWarlockDestination,
  type SinDeductionEntry,
} from "./goeticRules";
import {
  ejectStowedUnitFromCarrier,
  resolveRulesetForcedDisplacement,
  runForcedDisplacementPostHooks,
} from "./combat/forcedDisplacement";
import { formatDiceRollBreakdown, formatToastActionOutcome } from "./diceToastFormat";
import { v1_0Ruleset } from "./index";
import {
  evaluateLeftHandPathAvailability,
  LEFT_HAND_PATH_SPELL_ID,
  validateLeftHandPathDestination,
} from "./leftHandPathRules";
import {
  evaluateCourtStartOfTurnTicks,
  findOpposingDisturbingPresenceWarlock,
  findOpposingLanxCiborumBearer,
  isTargetEligibleForHerodicPressDown,
  listLanxCiborumActivationPullTargets,
  unitHasActiveAstragaloi,
  unitHasActiveFlowerOfLytos,
  unitHasActivePetalsOfBloodRoses,
  unitHasIscariotsRope,
  unitHasPyriteMirrorPavise,
  unitHasSpearOfApollyon,
} from "./factions/courtPassives";
import {
  findEngagedAnqaBirdBearer,
  findOpposingBannerOfDesertWindBearer,
  findPinningEnemyLionOfJabir,
  isIronSultanateSpecialActionId,
  unitHasAlInbiqKit,
  unitHasCartographyAndGeometry,
  unitHasElixirOfAlKhidr,
  unitHasHashashinLeaf,
  unitHasIronWallKalkan,
  unitHasRapidRedeployment,
  unitHasSchoolOfMedicine,
  unitHasSecretPaths,
  unitHasTemporalAssassin,
  unitHasTimeSlip,
  unitHasWindAmulet,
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
  unitHasHoldYourFireAction,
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
  unitHasPuppetMasterAction,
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
  unitHasAwaited,
  unitHasDayOfHisWrathAction,
  unitHasEnforcedOrthodoxyAction,
  unitHasGiftOfTheSacramentAction,
  unitHasHolyDieselEngine,
  unitHasHyssopWeave,
  unitHasLayingOnOfHandsAction,
  unitHasLoudspeakersAction,
  unitHasMartyrdomDevice,
  unitHasMartyrPenitent,
  unitHasMementoMori,
  unitHasMinenhelm,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasPistonLegs,
  unitHasUnusedMementoMori,
  unitHasWhipOfGod,
  unitHasWritOfAbsolution,
  unitIsUnguidedBlessedFlockCommunicantAtPosition,
  resolveKnightlyCodeKillEffect,
  shouldPenitentsPhylacteryPlaceExtraBlood,
  shouldTriggerBlessedMillstoneUnburden,
  type PilgrimSpecialActionId,
} from "./factions/trenchPilgrimsPassives";
import {
  AMMO_SACRAMENT_FLAGS,
  canSinEaterDevourTarget,
  findStowedUnitInCarrier,
  getAmmoSacramentDisplayName,
  isMercenariesSpecialActionId,
  shouldFoundGuiltyPlaceExtraBlood,
  stripAmmoSacramentFlags,
  unitHasAmmunitionSacramentAction,
  unitHasDevourTheGuiltyAction,
  unitHasDivineJudgementAction,
  unitHasMartyrdomCompanion,
  unitHasMercyCompanionTraining,
  unitHasTemporalFugue,
  unitHasVoiceOfGodAction,
  unitIsSinEater,
  type AmmoSacramentKind,
  type MercenariesSpecialActionId,
  type TenderiserMaulMode,
} from "./factions/mercenariesPassives";
import { unitHasRuinousGospelAction } from "./passiveModifiers";
import {
  buildOptimalRendTheWorldPairings,
  evaluateRendTheWorldLine,
  getPendingSpecialChoice,
  getSpecialActionDisplayName,
  listMockingReflectionCopyableActions,
  type PendingD3HealAllocator,
  type ScenarioSpecialActionId,
  type SpecialChoiceOptionId,
} from "./specialActions";
import {
  computeUnitWeregildAndStats,
  isUnitEquipmentDisabled,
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
  dropCarriedIchorSamplesForUnit,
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
  executeV1LedgeKnockdown,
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
  useBestialSkinCloakHit?: boolean;
  useBestialSkinCloakInjury?: boolean;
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
  naamahriteOpponentIgnoreArmour?: boolean;
  lyingKnifeCopiedKeyword?: string;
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
      useHashashinLeaf?: boolean;
      useElixirOfAlKhidr?: boolean;
    }
  | { type: "toggle_secret_paths_reserve"; side: Side; unitId: string; inReserve: boolean }
  | { type: "select_cartography_infiltrators"; side: Side; unitIds: string[] }
  | { type: "use_wind_amulet"; side: Side; unitId: string }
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
  | {
      type: "stand_up_decision";
      side: Side;
      unitId: string;
      decision: "stood_half" | "stood_free" | "stay_down";
      /** Optional Rapt in Pleasure (Horn of Luxuria ≤4") Stand-Up Success Roll modifiers. */
      attackerBlessingSpent?: number;
      attackerBloodSpentByOpponent?: number;
      attackerInfectionSpentByOpponent?: number;
      useBlackHeart?: boolean;
      blackHeartSinDeductions?: { unitId: string; amount: number }[];
      usePieceOfSilver?: boolean;
      manualActionDice?: number[];
    }
  | { type: "switch_fireteam_member"; side: Side; fromUnitId: string; toUnitId: string }
  | { type: "switch_joint_active_unit"; side: Side; unitId: string }
  | { type: "arm_taedium_operandi"; side: Side; unitId: string }
  | { type: "break_vessel"; side: Side; unitId: string }
  | { type: "defer_activation"; side: Side; unitId: string; sinDeductions?: { unitId: string; amount: number }[] }
  | {
      type: "attempt_dash";
      side: Side;
      unitId: string;
      attackerBlessingSpent?: number;
      useUnholyTrinketOnFail?: boolean;
      useHolyDieselBoost?: boolean;
      useBlackHeart?: boolean;
      blackHeartSinDeductions?: { unitId: string; amount: number }[];
      useBlackSerenade?: boolean;
      blackSerenadeSinDeductions?: { unitId: string; amount: number }[];
      useBestialSkinCloakDash?: boolean;
      usePieceOfSilver?: boolean;
      manualActionDice?: number[];
    }
  | {
      type: "declare_charge";
      side: Side;
      unitId: string;
      targetUnitId?: string;
      targetUnitIds?: string[];
      temporalSecondTargetId?: string | null;
      manualBonusRoll?: number;
      usePieceOfSilver?: boolean;
      useFlowerOfLytos?: boolean;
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
      type: "cast_goetic_spell";
      side: Side;
      unitId: string;
      spellId:
        | "up_exquisitepain"
        | "up_covetedposition"
        | "up_whatisyoursismine"
        | "up_greedyhearts"
        | "up_calloftheflesh"
        | "up_uncaringgluttony"
        | "up_goeticportal";
      tier?: 1 | 2 | 3;
      targetUnitId?: string;
      targetEquipmentId?: string;
      useVetitiVoluptas?: boolean;
      markerRemovals?: Array<{
        unitId: string;
        markerId: "blood" | "blessing" | "sin" | "infection";
        amount: number;
      }>;
      destPos?: { x: number; y: number; z?: number };
      abductUnitId?: string | null;
      abductDestPos?: { x: number; y: number } | null;
      sinDeductions?: { unitId: string; amount: number }[];
      manualFallInjuryDice?: number[];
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
      useBestialSkinCloakInjury?: boolean;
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
      type: "use_iscariots_rope";
      side: Side;
      unitId: string;
    }
  | {
      type: "unit_special_action";
      side: Side;
      unitId: string;
      actionId:
        | "infanticide"
        | "tempt_fate"
        | "rend_the_world"
        | "command_bereaved"
        | "ruinous_gospel"
        | "mocking_reflection"
        | ScenarioSpecialActionId
        | NewAntiochSpecialActionId
        | HereticSpecialActionId
        | PilgrimSpecialActionId
        | MercenariesSpecialActionId
        | IronSultanateSpecialActionId;
      targetUnitId?: string | null;
      targetPoint?: { x: number; y: number; z?: number } | null;
      preferLedgeDrop?: boolean;
      sinCount?: number;
      sinDeductions?: { unitId: string; amount: number }[];
      dicePairings?: Array<{ unitId: string; dieIndex: number }>;
      manualFallInjuryDice?: number[];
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
      bereavedCommands?: Array<{
        bereavedUnitId: string;
        command: "move" | "charge" | "shoot" | "fight";
        targetUnitId?: string;
        moveTo?: { x: number; y: number; z?: number };
        manualChargeDie?: number;
        manualActionDice?: number[];
      }>;
      infectionDonorUnitIds?: string[];
      chosenWeaponKey?: string;
      copiedActionKey?: string;
      copiedTargetUnitId?: string;
      mockingReflectionMimic?: boolean;
      manualD6?: number;
      manualSelfInjuryDice?: number[];
      attackerBlessingSpent?: number;
      attackerBloodSpentByOpponent?: number;
      attackerInfectionSpentByOpponent?: number;
      useBlackHeart?: boolean;
      blackHeartSinDeductions?: { unitId: string; amount: number }[];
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
      forcedMoveDestination?: { x: number; y: number; z?: number; rot?: number } | null;
      shiftPoint?: { x: number; y: number; z?: number } | null;
      dicePairings?: Array<{ unitId: string; dieIndex: number }>;
      chosenTargetUnitId?: string | null;
      sinDeductions?: { unitId: string; amount: number }[];
      blessingSpent?: number;
      bloodSpent?: number;
      infectionSpent?: number;
      usePieceOfSilver?: boolean;
      manualDice?: number[] | null;
      manualClimbDice?: number[] | null;
      manualFallDice?: number[] | null;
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
      useBestialSkinCloakHit?: boolean;
      useBestialSkinCloakInjury?: boolean;
      serpentMoonSinSpent?: 0 | 2 | 4 | 6;
      serpentMoonAlreadyPaid?: boolean;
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
  const resumeSideTrigger = act?.appliedTriggers.find((t) =>
    t.startsWith("forced_resume_side:")
  );
  const forcedResumeSideAfter: Side | null =
    resumeSideTrigger === "forced_resume_side:south"
      ? "south"
      : resumeSideTrigger === "forced_resume_side:north"
      ? "north"
      : null;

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
  if (checkImmediateTableWipe(draft, ruleset, descriptor)) {
    draft.pendingReaction = null;
    delete draft.forcedNextActivation;
    return;
  }
  const forcedNext = pruneStaleForcedNextActivation(draft, ruleset);
  if (forcedNext) {
    draft.activeSide = forcedNext.side;
  } else if (draft.matchConfig?.provingGround) {
    draft.activeSide = forcedResumeSideAfter ?? actorSide;
    return;
  } else if (
    forcedResumeSideAfter &&
    hasUnactivatedUnitsForSide(draft, ruleset, forcedResumeSideAfter)
  ) {
    draft.activeSide = forcedResumeSideAfter;
  } else {
    const opp = oppositeSide(actorSide);
    draft.activeSide = hasUnactivatedUnitsForSide(draft, ruleset, opp)
      ? opp
      : hasUnactivatedUnitsForSide(draft, ruleset, actorSide)
      ? actorSide
      : draft.activeSide;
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

/**
 * `Flower of Lytos` (`Lotus Eater`, Sloth p. 42, CONSUMABLE):
 * Consumes `flower_of_lytos_spent`, leaves the charging model stationary, and forces
 * the declared Charge target (unless Down or forced-move immune) to make a forced charge
 * move of up to `min(12", target.M + rolledChargeBonus)` directly toward the eater
 * (retreating w/ Free Strikes, crossing Dangerous Terrain, Climbing/Jumping/Jumping Down).
 * The eater still counts as charging (`movementSlot === "charge"`, `chargeSucceeded`, `BLOCK`, `Fight`).
 */
function executeFlowerOfLytosReverseCharge(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  descriptor: ScenarioDescriptor;
  chargerProf: UnitProfile;
  targetProf: UnitProfile;
  rolledChargeBonus: number;
  targetPullMaxInches: number;
}): string {
  const {
    draft,
    ruleset,
    chargerProf,
    targetProf,
    rolledChargeBonus,
    targetPullMaxInches,
  } = input;
  const chargerU = draft.units[chargerProf.id];
  const targetU = draft.units[targetProf.id];
  if (!chargerU || !targetU) return "Flower of Lytos units missing.";

  if (!chargerU.flags.includes("flower_of_lytos_spent")) {
    chargerU.flags.push("flower_of_lytos_spent");
  }

  let movedNote = "target could not move";
  if (targetU.flags.includes("down")) {
    movedNote = `[${targetProf.code}] is Down (cannot move)`;
  } else if (!canUnitBeForcedMoved(targetProf, ruleset.catalog)) {
    movedNote = `[${targetProf.code}] is immune to forced moves`;
  } else if (targetPullMaxInches > 1e-4) {
    const prevPose = { x: targetU.x, y: targetU.y, z: targetU.z };
    const engagedBefore = getEngagedOpposingUnits(draft, ruleset, targetProf.id);
    const disp = resolveRulesetForcedDisplacement({
      state: draft,
      ruleset,
      targetProfile: targetProf,
      targetState: targetU,
      targetIsDown: false,
      distanceInches: targetPullMaxInches,
      direction: "pull_toward",
      originPoint: { x: chargerU.x, y: chargerU.y },
      sourceLabel: "Flower of Lytos (Lotus Eater)",
      allowUpwardClimb: true,
      allowDownwardDrop: true,
      forbidEnemyEngagementZone: false,
      allowWhenDown: false,
      blockers: buildActiveBlockers(draft, ruleset, targetProf.id),
      rng: nextDeterministicMatchRng(draft, `lytos_pull_${targetProf.id}`),
    });

    if (disp.moved && disp.movedTo) {
      // Retreat Free Strikes if pulled away from any previously engaged enemy
      if (engagedBefore.length > 0) {
        const stillEngaged = new Set(
          engagedBefore
            .filter((e) => {
              const ep = findProfile(draft, e.unitId);
              const eu = draft.units[e.unitId];
              if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return false;
              const g2 = measureBaseEdgeGap2D(
                { center: { x: disp.movedTo!.x, y: disp.movedTo!.y }, rot: targetU.rot, base: targetProf.base },
                { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
              ).gap2D;
              return measureBaseEdgeGap3D(g2, disp.movedTo!.z, eu.z) <= 1.0 + 1e-3;
            })
            .map((e) => e.unitId)
        );
        if (engagedBefore.some((e) => !stillEngaged.has(e.unitId))) {
          const fsRes = executeRetreatFreeStrikes({
            draft,
            ruleset,
            retreatingUnitId: targetProf.id,
            rngFactory: (salt) =>
              nextDeterministicMatchRng(draft, `lytos_retreat_fs_${targetProf.id}_${salt}`),
          });
          if (fsRes.rollLogEntries.length > 0) {
            draft.rollLog = [...fsRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
          }
          if (fsRes.combatLogEntries.length > 0) {
            draft.combatLog = [...fsRes.combatLogEntries, ...(draft.combatLog ?? [])].slice(0, 40);
          }
        }
      }

      if (!isUnitNonBlocking(draft.units[targetProf.id], ruleset.statusFlags)) {
        applySingleUnitDelta(
          draft,
          ruleset,
          {
            unitId: targetProf.id,
            markerDeltas: disp.fallMarkerDeltas,
            addFlags: disp.fallAddFlags,
            removeFlags: [],
            movedTo: disp.movedTo,
          },
          chargerProf.id
        );
        if (disp.fallRollLogEntries.length > 0) {
          draft.rollLog = [...disp.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
        }
        runForcedDisplacementPostHooks({
          draft,
          ruleset,
          movedUnitId: targetProf.id,
          causedByUnitId: chargerProf.id,
          prevPose,
        });
      }
      movedNote = `[${targetProf.code}] pulled ${disp.movedInches.toFixed(1)}" toward [${chargerProf.code}]`;
    } else {
      movedNote = `[${targetProf.code}] halted (${disp.telemetryTag ?? "blocked"})`;
    }
  }

  // Charger still counts as charging (BLOCK, Fight vs target if <=1.0", Charge Glorious Deeds)
  const tgtAfter = draft.units[targetProf.id];
  const gapAfter =
    tgtAfter && !isUnitNonBlocking(tgtAfter, ruleset.statusFlags)
      ? measureBaseEdgeGap3D(
          measureBaseEdgeGap2D(
            { center: { x: chargerU.x, y: chargerU.y }, rot: chargerU.rot, base: chargerProf.base },
            { center: { x: tgtAfter.x, y: tgtAfter.y }, rot: tgtAfter.rot, base: targetProf.base }
          ).gap2D,
          chargerU.z,
          tgtAfter.z
        )
      : 999;
  const reachedMelee = gapAfter <= 1.0 + 1e-3;
  const act = draft.activeActivation;
  if (act && act.unitId === chargerProf.id) {
    act.movementSlot = "charge";
    act.declaredChargeTargetId = targetProf.id;
    act.chargeBonusRoll = rolledChargeBonus;
    act.chargeSucceeded = reachedMelee;
    act.chargeTargetIds = reachedMelee ? [targetProf.id] : [];
    act.moveUsedInches = 0;
    act.moveActionClosed = true;
    act.activeDragMode = "idle";
  }

  return `🌸 [${chargerProf.code}] consumed Flower of Lytos (+${rolledChargeBonus}" bonus): ${movedNote} (${
    reachedMelee ? "Charge Succeeded — in melee!" : `gap ${gapAfter.toFixed(1)}"`
  }).`;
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
    if (h.key === "sin_eater_digestion" && h.markerDelta) {
      const victimId = h.markerDelta.unitId;
      const victimProf = findProfile(draft, victimId);
      const victimU = draft.units[victimId];
      if (victimProf && victimU && victimU.stowedInUnitId === unitId) {
        if (unitHasActiveSacrificialLamb(victimProf, victimU, ruleset.catalog)) {
          if (!victimU.flags.includes("sacrificial_lamb_spent")) {
            victimU.flags.push("sacrificial_lamb_spent");
          }
        } else {
          adjustMarker(draft, ruleset, victimId, "blood", 1);
          if ((victimU.markers.blood ?? 0) >= 6) {
            // Mercenaries p. 14: at 6 Blood Markers, immediately taken Out of Action (bypassing TOUGH/GOLEM/any rule)
            delete victimU.stowedInUnitId;
            victimU.flags = victimU.flags.filter((f) => f !== "down" && f !== "dug_in");
            if (!victimU.flags.includes("ooa")) victimU.flags.push("ooa");
            syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
            spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, victimId);
            checkImmediateTableWipe(draft, ruleset, descriptor);
          }
        }
      }
      if (triggerList && !triggerList.includes(h.key)) triggerList.push(h.key);
    } else if (h.key === "lanx_irresistible_delights") {
      // Gluttony p. 35: on Activation, all live models within 8" without BLACK GRAIL or DEMONIC
      // make a 3" forced move directly toward bearer (retreating w/ Free Strikes, crossing Dangerous Terrain, Climbing/Jumping/Jumping Down).
      const bearerU = draft.units[unitId];
      if (bearerU) {
        const pullTargets = listLanxCiborumActivationPullTargets(draft, ruleset, unitId);
        for (const pt of pullTargets) {
          const tp = findProfile(draft, pt.unitId);
          const tu = draft.units[pt.unitId];
          if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
          const prevPose = { x: tu.x, y: tu.y, z: tu.z };
          // Check Retreat Free Strikes if pulled away from engaged enemies
          const engagedBefore = getEngagedOpposingUnits(draft, ruleset, tp.id);
          const disp = resolveRulesetForcedDisplacement({
            state: draft,
            ruleset,
            targetProfile: tp,
            targetState: tu,
            targetIsDown: tu.flags.includes("down"),
            distanceInches: 3.0,
            direction: "pull_toward",
            originPoint: { x: bearerU.x, y: bearerU.y },
            sourceLabel: "Irresistible Delights (Lanx Ciborum)",
            allowUpwardClimb: true,
            allowDownwardDrop: true,
            forbidEnemyEngagementZone: false,
            allowWhenDown: false,
            blockers: buildActiveBlockers(draft, ruleset, tp.id),
            rng: nextDeterministicMatchRng(draft, `lanx_pull_${tp.id}`),
          });
          if (disp.moved && disp.movedTo) {
            if (engagedBefore.length > 0) {
              const stillEngagedIds = new Set(
                engagedBefore
                  .filter((e) => {
                    const ep = findProfile(draft, e.unitId);
                    const eu = draft.units[e.unitId];
                    if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return false;
                    const g2 = measureBaseEdgeGap2D(
                      { center: { x: disp.movedTo!.x, y: disp.movedTo!.y }, rot: tu.rot, base: tp.base },
                      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
                    ).gap2D;
                    return measureBaseEdgeGap3D(g2, disp.movedTo!.z, eu.z) <= 1.0 + 1e-3;
                  })
                  .map((e) => e.unitId)
              );
              const leftAny = engagedBefore.some((e) => !stillEngagedIds.has(e.unitId));
              if (leftAny) {
                const fsRes = executeRetreatFreeStrikes({
                  draft,
                  ruleset,
                  retreatingUnitId: tp.id,
                  rngFactory: (salt) =>
                    nextDeterministicMatchRng(draft, `lanx_retreat_fs_${tp.id}_${salt}`),
                });
                if (fsRes.rollLogEntries.length > 0) {
                  draft.rollLog = [...fsRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
                }
                if (fsRes.combatLogEntries.length > 0) {
                  draft.combatLog = [...fsRes.combatLogEntries, ...(draft.combatLog ?? [])].slice(0, 40);
                }
              }
            }
            if (!isUnitNonBlocking(draft.units[tp.id], ruleset.statusFlags)) {
              applySingleUnitDelta(
                draft,
                ruleset,
                {
                  unitId: tp.id,
                  markerDeltas: disp.fallMarkerDeltas,
                  addFlags: disp.fallAddFlags,
                  removeFlags: [],
                  movedTo: disp.movedTo,
                },
                unitId
              );
              if (disp.fallRollLogEntries.length > 0) {
                draft.rollLog = [...disp.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
              }
              runForcedDisplacementPostHooks({
                draft,
                ruleset,
                movedUnitId: tp.id,
                causedByUnitId: unitId,
                prevPose,
              });
            }
          }
        }
      }
      if (triggerList && !triggerList.includes(h.key)) triggerList.push(h.key);
    } else if (h.kind === "apply_marker" && h.markerDelta) {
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
  const deferredInterruptFrames: import("../../engine/types").EngineInterruptFrame[] = [];
  const injuryByTarget = new Map(plan.targetInjuries.map((ti) => [ti.targetProfile.id, ti]));
  let deferSelfDownEndForTooProud = false;

  for (const delta of plan.unitDeltas) {
    const targetProf = findProfile(draft, delta.unitId);
    const targetUnit = draft.units[delta.unitId];
    const ti = injuryByTarget.get(delta.unitId);

    // 1. Oracle Beast Cloak (defender post-injury 3 Sin / FREE reaction on interruptStack; skips NO_EFFECT!)
    if (ti && targetProf && targetUnit && targetProf.side !== attackerProf.side) {
      const obcDedup = `oracle_cloak:${draft.turn}:${targetProf.id}:${draft.rngCursor ?? 0}:${plan.combatLogEntry.id}`;
      const obcCheck = canOfferOracleBeastCloakInterrupt(
        draft,
        ruleset,
        targetProf.id,
        ti.injury.finalOutcome,
        obcDedup
      );
      if (obcCheck.canOffer) {
        deferredInterruptFrames.push(
          buildOracleBeastCloakInterruptFrame({
            frameId: makeReactionId(draft, "int_obc"),
            dedupKey: obcDedup,
            defenderProfile: targetProf,
            injurySummaryLabel: ti.injury.outcomeLabel,
            freeByBrandOfMoloch: obcCheck.freeByBrandOfMoloch,
            fuelKind: obcCheck.fuelKind,
            payload: {
              heldDelta: structuredClone(delta),
              riderBloodGenerated: Math.max(0, ti.injury.riderBloodGenerated ?? 0),
              incomingBlood: Math.max(0, ti.injury.finalBloodPlacedOnTarget),
              targetIsDemonic: unitIsDemonic(targetProf, ruleset.catalog),
              attackerId,
              isFoolsReward: Boolean(action.isFoolsReward),
              foolsRewardPriorFills: Number(
                (draft.sidePools[targetProf.side] ?? {})[`foolsRewardFills:${targetProf.id}`] ?? 0
              ),
              weaponLabel: action.shortLabel,
            },
          })
        );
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

    // M8B.3b: Also eject stowed model if a carrier rolled raw OUT_OF_ACTION reduced by GOLEM/non-TOUGH rule
    if (
      ti &&
      ti.injury.rawOutcome === "OUT_OF_ACTION" &&
      !ti.injury.notes.some((n) => /Oracle Beast Cloak|Memento Mori/i.test(n)) &&
      findStowedUnitInCarrier(draft, delta.unitId)
    ) {
      const ej = ejectStowedUnitFromCarrier({
        draft,
        ruleset,
        carrierId: delta.unitId,
        mode: "forced_ooa",
        rng: nextDeterministicMatchRng(draft, `sin_eater_raw_eject_${delta.unitId}`),
      });
      if (ej.fallRollLogEntries.length > 0) {
        draft.rollLog = [...ej.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
      }
    }

    // M8B.3b: Herodic Hammer (`Press Down`, Greed p. 23) — optional 2nd Melee Attack vs surviving non-ELITE <=32mm target
    if (
      action.isHerodicHammer &&
      !action.isPressDownFollowUp &&
      ti &&
      targetProf &&
      targetProf.side !== attackerProf.side &&
      !delta.addFlags.includes("ooa") &&
      !isUnitNonBlocking(draft.units[targetProf.id], ruleset.statusFlags) &&
      draft.activeActivation?.unitId === attackerId &&
      !draft.activeActivation.appliedTriggers.includes("herodic_press_down_used") &&
      isTargetEligibleForHerodicPressDown(draft, ruleset.catalog, targetProf)
    ) {
      deferredInterruptFrames.push(
        buildHerodicPressDownInterruptFrame({
          frameId: makeReactionId(draft, "int_press"),
          dedupKey: `herodic_press_down:${draft.turn}:${attackerId}:${targetProf.id}:${draft.rngCursor ?? 0}`,
          attackerProfile: attackerProf,
          targetProfile: targetProf,
          actionKey: action.actionKey,
        })
      );
    }

    // Law of Hell (HL p. 11 / HNR p. 29): Heretic Wretched taking an enemy ELITE OoA gains immediate freedom
    if (
      ti &&
      targetProf &&
      delta.addFlags.includes("ooa") &&
      shouldTriggerLawOfHell(draft, ruleset, attackerProf, targetProf)
    ) {
      applyLawOfHellFreedomToDraft(draft, attackerId);
    }

    // 3. Too Proud to Fall (2 Sin / FREE post-Down reaction on interruptStack — covers Injury Down, TOUGH OoA->Down, Torture, New Sensations)
    if (
      targetProf &&
      targetUnit &&
      !delta.addFlags.includes("ooa") &&
      delta.addFlags.includes("down")
    ) {
      const tptfDedup = `too_proud:${draft.turn}:${targetProf.id}:${draft.rngCursor ?? 0}:${plan.combatLogEntry.id}`;
      const tptfCheck = canOfferTooProudToFallInterrupt(
        draft,
        ruleset,
        targetProf.id,
        tptfDedup
      );
      if (tptfCheck.canOffer) {
        const isCurrentlyActive = draft.activeActivation?.unitId === targetProf.id;
        if (isCurrentlyActive) deferSelfDownEndForTooProud = true;
        deferredInterruptFrames.push(
          buildTooProudToFallInterruptFrame({
            frameId: makeReactionId(draft, "int_tptf"),
            dedupKey: tptfDedup,
            defenderProfile: targetProf,
            sourceLabel: action.shortLabel,
            freeByBrandOfMoloch: tptfCheck.freeByBrandOfMoloch,
            fuelKind: tptfCheck.fuelKind,
            payload: {
              endActivationIfDown: isCurrentlyActive,
              actorSide: targetProf.side,
            },
          })
        );
      }
    }

    // 4. Fool's Reward (`Fill Pockets`, Greed p. 21): if target survived the Flamethrower/Shrapnel hit, offer Fill Pockets
    if (
      action.isFoolsReward &&
      ti &&
      targetProf &&
      targetUnit &&
      targetProf.side !== attackerProf.side &&
      !delta.addFlags.includes("ooa") &&
      !isUnitNonBlocking(draft.units[targetProf.id], ruleset.statusFlags)
    ) {
      const poolKey = `foolsRewardFills:${targetProf.id}`;
      const priorFills = Math.max(
        0,
        Math.round(draft.sidePools[targetProf.side]?.[poolKey] ?? 0)
      );
      deferredInterruptFrames.push(
        buildFoolsRewardPocketsInterruptFrame({
          frameId: makeReactionId(draft, "int_fools"),
          dedupKey: `fools_reward:${draft.turn}:${attackerId}:${targetProf.id}:${priorFills}:${draft.rngCursor ?? 0}`,
          casterProfile: attackerProf,
          targetProfile: targetProf,
          priorFills,
          payload: {
            attackerId,
            targetId: targetProf.id,
            priorFills,
          },
        })
      );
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
      if (
        (action.freeByBrandOfMoloch || (action.sinCostFixed ?? 0) > 0) &&
        act.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER)
      ) {
        act.appliedTriggers = act.appliedTriggers.filter(
          (t) => t !== BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER
        );
      }
    }
    if (plan.bloodMagicCastSpent) {
      act.spellsCastIds.push("up_bloodmagic");
      if (act.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER)) {
        act.appliedTriggers = act.appliedTriggers.filter(
          (t) => t !== BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER
        );
      }
    }
    if (
      act.spellsCastIds.includes("up_goetic_greed_blackheart") &&
      act.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER)
    ) {
      act.appliedTriggers = act.appliedTriggers.filter(
        (t) => t !== BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER
      );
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
    if (
      selfU &&
      (selfU.flags.includes("ooa") ||
        (selfU.flags.includes("down") &&
          !act.beganActivationDown &&
          !deferSelfDownEndForTooProud))
    ) {
      shouldEndActivation = true;
    }
  }

  // Push deferred Goetic reactive interrupt frames in reverse order (LIFO so 1st pushed resolves first)
  for (let i = deferredInterruptFrames.length - 1; i >= 0; i--) {
    pushInterruptFrame(draft, deferredInterruptFrames[i]);
  }

  if (plan.combatLogEntry) draft.combatLog = [plan.combatLogEntry, ...(draft.combatLog ?? [])].slice(0, 40);
  if (plan.rollLogEntries.length > 0) draft.rollLog = [...plan.rollLogEntries, ...draft.rollLog].slice(0, 30);

  // M8B.2 1-step commit parity: Whip of God Morale bank, Atonement Bell D3", Parasite Grenades 3", Tartarus Claws Harrowing Assault
  if (act && act.unitId === attackerId && action.actionMode === "fight") {
    act.appliedTriggers = act.appliedTriggers.filter(
      (t) => !t.startsWith("harrowing_assault_bonus_fight:")
    );
  }
  const hitOutcome = plan.actionRoll?.outcome ?? plan.combatLogEntry.actionOutcome;
  const landed =
    hitOutcome === "SUCCESS" ||
    hitOutcome === "CRITICAL" ||
    hitOutcome === "AUTO_SUCCESS";
  const hitIds =
    plan.targetInjuries.length > 0
      ? plan.targetInjuries.map((t) => t.targetProfile.id)
      : plan.combatLogEntry.targets.map((t) => t.unitId);
  if (landed && hitIds.length > 0) {
    if (
      action.isMeleeAttack &&
      action.actionMode === "fight" &&
      unitHasWhipOfGod(attackerProf, ruleset.catalog)
    ) {
      for (const tid of hitIds) {
        if (tid === attackerProf.id) continue;
        const tp = findProfile(draft, tid);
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
    if (action.isAtonementBell) {
      const rngBell = nextDeterministicMatchRng(draft, `bell_1s_${attackerProf.id}`);
      for (const tid of hitIds) {
        const tp = findProfile(draft, tid);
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
            frameId: makeReactionId(draft, "int_bell"),
            dedupKey: `bell_move:${draft.turn}:${attackerProf.id}:${tid}:${draft.rngCursor ?? 0}`,
            controllerSide: attackerProf.side,
            actorProfile: attackerProf,
            movedProfile: tp,
            maxInches: d3,
            sourceLabel: "Atonement Bell (Channelled Sorrow)",
          })
        );
      }
    }
    if (action.isParasiteGrenades) {
      for (const tid of hitIds) {
        const tp = findProfile(draft, tid);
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
            frameId: makeReactionId(draft, "int_para"),
            dedupKey: `parasite_move:${draft.turn}:${attackerProf.id}:${tid}:${draft.rngCursor ?? 0}`,
            controllerSide: attackerProf.side,
            actorProfile: attackerProf,
            movedProfile: tp,
            maxInches: 3,
            sourceLabel: "Parasite Grenades (Terrifying Hallucinations)",
          })
        );
      }
    }
    if (action.isTartarusClaws && action.isMeleeAttack) {
      const atkU = draft.units[attackerProf.id];
      const turnFlag = `harrowing_assault_turn_${draft.turn}`;
      if (
        atkU &&
        !isUnitNonBlocking(atkU, ruleset.statusFlags) &&
        !atkU.flags.includes("down") &&
        !atkU.flags.includes(turnFlag) &&
        draft.activeActivation?.unitId === attackerProf.id &&
        !shouldEndActivation
      ) {
        const victimId = hitIds.find((tid) => {
          const tp = findProfile(draft, tid);
          const tu = draft.units[tid];
          return Boolean(
            tp &&
              tu &&
              tp.side !== attackerProf.side &&
              (tu.flags.includes("down") || tu.flags.includes("ooa"))
          );
        });
        if (victimId) {
          const victimProf = findProfile(draft, victimId)!;
          pushInterruptFrame(
            draft,
            buildHarrowingAssaultFrame({
              frameId: makeReactionId(draft, "int_ha"),
              dedupKey: `harrowing_assault:${draft.turn}:${attackerProf.id}:${victimId}`,
              attackerProfile: attackerProf,
              victimProfile: victimProf,
            })
          );
        }
      }
    }
  }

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
  serpentMoonAlreadyPaid?: boolean;
  serpentMoonTargetId?: string;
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
      serpentMoonSinSpent:
        !input.serpentMoonTargetId || input.serpentMoonTargetId === packet.targetUnitId
          ? input.serpentMoonSinSpent
          : undefined,
      serpentMoonAlreadyPaid:
        !input.serpentMoonTargetId || input.serpentMoonTargetId === packet.targetUnitId
          ? input.serpentMoonAlreadyPaid
          : undefined,
      serpentMoonSinDeductions: input.serpentMoonSinDeductions,
      tormentorPullInches: packet.tormentorPullInches,
    };
  }
  if (
    input.serpentMoonTargetId &&
    input.serpentMoonTargetId !== packet.targetUnitId &&
    (input.serpentMoonSinSpent ?? 0) > 0
  ) {
    perTargetDecisions[input.serpentMoonTargetId] = {
      ...(perTargetDecisions[input.serpentMoonTargetId] ?? {}),
      serpentMoonSinSpent: input.serpentMoonSinSpent,
      serpentMoonAlreadyPaid: input.serpentMoonAlreadyPaid,
      serpentMoonSinDeductions: input.serpentMoonSinDeductions,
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
    const mergedPerTargetDecs =
      subIdx === startSubIdx &&
      packet.manualInjuryDice &&
      packet.manualInjuryDice.length > 0 &&
      curTargetUnitId
        ? {
            ...(perTargetDecisions ?? {}),
            [curTargetUnitId]: {
              ...(perTargetDecisions?.[curTargetUnitId] ?? {}),
              manualInjuryDice: [...packet.manualInjuryDice],
            },
          }
        : subIdx === startSubIdx
        ? perTargetDecisions
        : undefined;
    const plan = executeCombatSubAttack({
      state: draft, ruleset, attackerId: attackerProf.id, action,
      targetUnitId: curTargetUnitId, extraTargetUnitIds: packet.extraTargetUnitIds,
      targetPoint: packet.targetPoint, toggles: subToggles,
      perTargetModifiers: subIdx === startSubIdx ? perTargetModifiers : undefined,
      perTargetDecisions: mergedPerTargetDecs,
      sinDeductionsOverride: subIdx === startSubIdx ? packet.sinDeductionsOverride : undefined,
      bloodMagicSinDeductions: subIdx === startSubIdx ? packet.bloodMagicSinDeductions : undefined,
      manualActionDice: subIdx === startSubIdx ? packet.manualActionDice : undefined,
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
    forcedNextActivation: state.forcedNextActivation
      ? { ...state.forcedNextActivation }
      : undefined,
    pendingReaction: state.pendingReaction ? structuredClone(state.pendingReaction) : null,
    interruptStack: state.interruptStack ? structuredClone(state.interruptStack) : undefined,
    resolvedInterruptDedupKeys: state.resolvedInterruptDedupKeys
      ? [...state.resolvedInterruptDedupKeys]
      : undefined,
    offBoardReserves: state.offBoardReserves
      ? structuredClone(state.offBoardReserves)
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

function executeMartyrdomDeviceDetonation(input: {
  draft: MatchState;
  before: MatchState;
  ruleset: RulesetConstants;
  descriptor: ScenarioDescriptor;
  originPoint: Point2D;
  originZ: number;
  detonatorProfile: UnitProfile | null;
  detonatorSide: Side;
  hasMinenhelm: boolean;
  markerIdToRemove?: string | null;
  actorLabelPrefix: string;
  manualSelfInjuryDice?: readonly number[] | null;
  manualInjuryDice?: readonly number[] | null;
}): {
  summary: string;
  victimsHit: number;
  selfOutcome: string;
} {
  const {
    draft,
    before,
    ruleset,
    descriptor,
    originPoint,
    originZ,
    detonatorProfile,
    detonatorSide,
    hasMinenhelm,
    markerIdToRemove,
    actorLabelPrefix,
    manualSelfInjuryDice,
    manualInjuryDice,
  } = input;
  const hooks = descriptor.buildLifecycleHooks();
  const rng = nextDeterministicMatchRng(
    draft,
    `martyr_det_${detonatorProfile?.id ?? markerIdToRemove ?? "mkr"}`
  );

  // 1. Consume device or remove fallen marker
  if (detonatorProfile) {
    const du = draft.units[detonatorProfile.id];
    if (du && !du.flags.includes("martyrdom_device_spent")) {
      du.flags.push("martyrdom_device_spent");
    }
  }
  if (markerIdToRemove) {
    draft.scenarioMarkers = draft.scenarioMarkers.filter(
      (m) => m.id !== markerIdToRemove
    );
  }

  // 2. Auto-hit every OTHER visible alive model within 3.0" with SHRAPNEL Ranged Attack
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    draft,
    ruleset.statusFlags,
    detonatorProfile ? [detonatorProfile.id] : []
  );
  const detState = detonatorProfile ? draft.units[detonatorProfile.id] : null;
  const targetsLog: CombatLogTargetSummary[] = [];
  let victimsHit = 0;

  for (const side of ["south", "north"] as const) {
    for (const tp of draft.rosters[side].profiles) {
      if (detonatorProfile && tp.id === detonatorProfile.id) continue;
      const tu = draft.units[tp.id];
      if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;

      let gap3D: number;
      if (detonatorProfile && detState) {
        const g2 = measureBaseEdgeGap2D(
          { center: { x: detState.x, y: detState.y }, rot: detState.rot, base: detonatorProfile.base },
          { center: { x: tu.x, y: tu.y }, rot: tu.rot, base: tp.base }
        ).gap2D;
        gap3D = roundCoord(measureBaseEdgeGap3D(g2, detState.z, tu.z));
      } else {
        const g2 = measureBaseEdgeGap2D(
          { center: originPoint, rot: 0, base: { kind: "round", mm: 25 } },
          { center: { x: tu.x, y: tu.y }, rot: tu.rot, base: tp.base }
        ).gap2D;
        gap3D = roundCoord(measureBaseEdgeGap3D(g2, originZ, tu.z));
      }
      if (gap3D > 3.0 + 1e-4) continue;

      // 2.5D LoS check from detonation point / bearer to victim
      const observerProxy: UnitProfile = detonatorProfile ?? {
        ...tp,
        id: "__martyr_marker__",
        base: { kind: "round", mm: 25 },
        silhouetteHeight: 0.75,
      };
      const observerStateProxy = detState ?? {
        id: "__martyr_marker__",
        x: originPoint.x,
        y: originPoint.y,
        z: originZ,
        rot: 0,
        markers: {},
        flags: [],
      };
      const los = computeLoS25D({
        observerProfile: observerProxy,
        observerState: observerStateProxy,
        targetProfile: tp,
        targetState: tu,
        terrain: draft.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders,
      });
      if (los.status === "BLOCKED") continue;

      victimsHit += 1;
      const within1 = gap3D <= 1.0 + 1e-4;
      const bonusInjDice = within1 ? (hasMinenhelm ? 2 : 1) : 0;

      const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, tp);
      const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, tp);
      const tTokens = collectUnitTraitTokens(tp, ruleset.catalog, tFid ?? undefined);
      const armourSplit = resolveDefenderArmourSplit(draft, ruleset, tp);
      const netArmourFlat = Math.max(
        ruleset.dice.armourCap,
        armourSplit.totalArmourBeforeIgnore
      );
      const hasUnusedMemento = unitHasUnusedMementoMori(tp, tu, ruleset.catalog);
      const inj = resolveTargetInjury({
        rulesetDice: ruleset.dice,
        targetCurrentBlood: tu.markers.blood ?? 0,
        targetCurrentBlessing: tu.markers.blessing ?? 0,
        targetIsAlreadyDown: tu.flags.includes("down"),
        targetIsActiveInActivation: draft.activeActivation?.unitId === tp.id,
        useBloodbath: false,
        extraBloodDiceSpent: 0,
        targetBlessingSpent: 0,
        baseInjuryDiceMod: bonusInjDice,
        netFlatMod: netArmourFlat,
        hasShrapnel: true,
        targetNegatesShrapnel: tKws.has("NEGATE SHRAPNEL"),
        targetIsGolem: tKws.has("GOLEM"),
        targetHasUnspentTough:
          tKws.has("TOUGH") && !tKws.has("GOLEM") && !tu.flags.includes("tough_spent"),
        targetHasStandfast: unitHasStandfastArmour(tTokens),
        manualInjuryDice: victimsHit === 1 ? manualInjuryDice ?? undefined : undefined,
        rng,
      });

      let triggeredMemento = false;
      if (hasUnusedMemento && inj.finalOutcome === "OUT_OF_ACTION") {
        triggeredMemento = true;
        inj.finalOutcome = "NO_EFFECT";
        inj.outcomeLabel = "No Effect (Memento Mori!)";
        inj.appliesOoaFlag = false;
        inj.appliesDownFlag = false;
        inj.finalBloodPlacedOnTarget = tKws.has("NEGATE SHRAPNEL") ? 0 : 1;
      }

      const bloodImmune =
        unitHasEireBerserker(tp, ruleset.catalog) ||
        unitHasPilgrimBloodMarkerImmunity(tp, ruleset.catalog);
      let bloodToAdd = bloodImmune ? 0 : inj.finalBloodPlacedOnTarget;
      if (
        bloodToAdd > 0 &&
        unitHasActiveSacrificialLamb(tp, tu, ruleset.catalog)
      ) {
        bloodToAdd = Math.max(0, bloodToAdd - 1);
        if (!tu.flags.includes("sacrificial_lamb_spent")) {
          tu.flags.push("sacrificial_lamb_spent");
        }
      }
      if (bloodToAdd > 0) adjustMarker(draft, ruleset, tp.id, "blood", bloodToAdd);
      if (inj.spendsToughFlag && !tu.flags.includes("tough_spent")) {
        tu.flags.push("tough_spent");
      }
      if (triggeredMemento && !tu.flags.includes("memento_mori_spent")) {
        tu.flags.push("memento_mori_spent");
      }
      if (inj.finalOutcome === "OUT_OF_ACTION") {
        tu.flags = tu.flags.filter((f) => f !== "down");
        if (!tu.flags.includes("ooa")) tu.flags.push("ooa");
        syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
        spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, tp.id);
      } else if (
        inj.finalOutcome === "DOWN" ||
        inj.finalOutcome === "TAKEN_DOWN"
      ) {
        if (!tu.flags.includes("down")) tu.flags.push("down");
        tu.flags = tu.flags.filter((f) => f !== "dug_in" && f !== "fortified");
      }

      if (inj.allDice.length > 0) {
        draft.rollLog = [
          {
            id: makeReactionId(draft, "roll_martyr"),
            timestamp: Date.now(),
            turn: draft.turn,
            mode: "injury" as const,
            actorLabel: `💣 Martyrdom Blast → [${tp.code}]${within1 ? ` (+${bonusInjDice} InjD ≤1")` : ""}`,
            diceMod: bonusInjDice,
            armourMod: Math.min(0, netArmourFlat),
            flatMod: Math.max(0, netArmourFlat),
            allDice: inj.allDice,
            keptSum: inj.keptSum,
            total: inj.total,
            outcome:
              inj.finalOutcome === "OUT_OF_ACTION"
                ? ("OUT_OF_ACTION" as const)
                : inj.finalOutcome === "DOWN" || inj.finalOutcome === "TAKEN_DOWN"
                ? ("DOWN" as const)
                : inj.finalOutcome === "MINOR_HIT"
                ? ("MINOR_HIT" as const)
                : ("NO_EFFECT" as const),
            outcomeLabel: inj.outcomeLabel,
          },
          ...draft.rollLog,
        ].slice(0, 30);
      }
      targetsLog.push({
        unitId: tp.id,
        code: tp.code,
        name: tp.name,
        injuryPoolDesc: inj.poolSummary,
        injuryDice: inj.allDice.length > 0 ? inj.allDice : undefined,
        injuryFlatMod: netArmourFlat,
        injuryTotal: inj.allDice.length > 0 ? inj.total : undefined,
        outcome: inj.finalOutcome,
        outcomeLabel: inj.outcomeLabel,
        bloodPlaced: bloodToAdd,
        notes: [
          `SHRAPNEL (${gap3D.toFixed(1)}"${within1 ? `, +${bonusInjDice} InjD` : ""})`,
        ],
      });
    }
  }

  // 3. Self-blast on unit-borne Martyrdom Device (`Last Act` auto-OoA with Minenhelm vs `Seek Martyrdom` 4D6 summed!)
  let selfOutcome = "Marker removed";
  if (detonatorProfile && detState) {
    if (hasMinenhelm) {
      detState.flags = detState.flags.filter((f) => f !== "down");
      if (!detState.flags.includes("ooa")) detState.flags.push("ooa");
      if (
        unitHasAwaited(detonatorProfile, ruleset.catalog) &&
        !detState.flags.includes("awaited_morale_exempt")
      ) {
        detState.flags.push("awaited_morale_exempt");
      }
      selfOutcome = "Out of Action (Minenhelm Last Act — Awaited Morale Exempt)";
    } else {
      // Seek Martyrdom: roll 4D6 summed together + armour/modifiers on Injury Table
      const dice4: number[] = [];
      for (let i = 0; i < 4; i++) {
        const manualV = manualSelfInjuryDice?.[i];
        dice4.push(
          typeof manualV === "number" && manualV >= 1 && manualV <= 6
            ? Math.round(manualV)
            : rollD6WithRng(rng)
        );
      }
      const sum4 = dice4.reduce((a, b) => a + b, 0);
      const armourSplit = resolveDefenderArmourSplit(draft, ruleset, detonatorProfile);
      const netArmourFlat = Math.max(
        ruleset.dice.armourCap,
        armourSplit.totalArmourBeforeIgnore
      );
      const total = sum4 + netArmourFlat;
      const dFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, detonatorProfile);
      const dKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, dFid, detonatorProfile);
      const hasUnspentTough =
        dKws.has("TOUGH") &&
        !dKws.has("GOLEM") &&
        !detState.flags.includes("tough_spent");
      const alreadyDown = detState.flags.includes("down");

      let finalOutcome: "NO_EFFECT" | "MINOR_HIT" | "DOWN" | "OUT_OF_ACTION" = "NO_EFFECT";
      let bloodAdded = 0;
      if (total >= ruleset.dice.injuryBrackets.downMax + 1) {
        if (hasUnspentTough) {
          if (!detState.flags.includes("tough_spent")) detState.flags.push("tough_spent");
          finalOutcome = "DOWN";
          bloodAdded = alreadyDown ? 2 : 1;
        } else {
          finalOutcome = "OUT_OF_ACTION";
        }
      } else if (total >= ruleset.dice.injuryBrackets.minorMax + 1) {
        finalOutcome = "DOWN";
        bloodAdded = alreadyDown ? 2 : 1;
      } else if (total >= ruleset.dice.injuryBrackets.noEffectMax + 1) {
        finalOutcome = "MINOR_HIT";
        bloodAdded = 1;
      }

      if (finalOutcome === "OUT_OF_ACTION") {
        detState.flags = detState.flags.filter((f) => f !== "down");
        if (!detState.flags.includes("ooa")) detState.flags.push("ooa");
        if (
          unitHasAwaited(detonatorProfile, ruleset.catalog) &&
          !detState.flags.includes("awaited_morale_exempt")
        ) {
          detState.flags.push("awaited_morale_exempt");
        }
      } else if (finalOutcome === "DOWN") {
        if (!detState.flags.includes("down")) detState.flags.push("down");
        if (bloodAdded > 0) adjustMarker(draft, ruleset, detonatorProfile.id, "blood", bloodAdded);
      } else if (bloodAdded > 0) {
        adjustMarker(draft, ruleset, detonatorProfile.id, "blood", bloodAdded);
      }

      selfOutcome = `${finalOutcome} (4D6 [${dice4.join("+")}]=${sum4}${
        netArmourFlat !== 0 ? (netArmourFlat > 0 ? `+${netArmourFlat}` : `${netArmourFlat}`) : ""
      } → ${total})`;
      draft.rollLog = [
        {
          id: makeReactionId(draft, "roll_m4d6"),
          timestamp: Date.now(),
          turn: draft.turn,
          mode: "injury" as const,
          actorLabel: `💣 [${detonatorProfile.code}] Seek Martyrdom (4D6 Self-Blast)`,
          diceMod: 0,
          armourMod: Math.min(0, netArmourFlat),
          flatMod: Math.max(0, netArmourFlat),
          allDice: dice4.map((v) => ({ value: v, kept: true })),
          keptSum: sum4,
          total,
          outcome: finalOutcome,
          outcomeLabel: finalOutcome,
        },
        ...draft.rollLog,
      ].slice(0, 30);
    }
    syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
  }

  draft.combatLog = [
    {
      id: `martyr_${draft.turn}_${(draft.combatLog?.length ?? 0) + 1}`,
      timestamp: Date.now(),
      turn: draft.turn,
      kind: "shoot" as const,
      attackerId: detonatorProfile?.id ?? markerIdToRemove ?? "__martyr__",
      attackerLabel: actorLabelPrefix,
      weaponOrSpellLabel: hasMinenhelm
        ? "💣 Martyrdom Device + Minenhelm"
        : "💣 Martyrdom Device",
      targetLabel: `${victimsHit} model(s) within 3" LoS`,
      actionOutcome: "AUTO_SUCCESS" as const,
      targets: targetsLog,
    },
    ...(draft.combatLog ?? []),
  ].slice(0, 40);

  if (
    detonatorProfile &&
    draft.activeActivation?.unitId === detonatorProfile.id &&
    detState &&
    (detState.flags.includes("ooa") ||
      (detState.flags.includes("down") && !draft.activeActivation.beganActivationDown))
  ) {
    finishActiveActivation(draft, ruleset, descriptor, detonatorSide, {
      endingUnitId: detonatorProfile.id,
    });
  } else {
    checkImmediateTableWipe(draft, ruleset, descriptor);
  }
  hooks.onUnitMarkersOrFlagsChanged?.({ draft, before, ruleset });

  return {
    summary: `💣 ${actorLabelPrefix} detonated Martyrdom Device — hit ${victimsHit} model(s) within 3" LoS; self: ${selfOutcome}.`,
    victimsHit,
    selfOutcome,
  };
}

function executeRuinousGospelSelfMelee(input: {
  draft: MatchState;
  before: MatchState;
  ruleset: RulesetConstants;
  descriptor: ScenarioDescriptor;
  casterProfile: UnitProfile;
  victimProfile: UnitProfile;
  weapon: ReturnType<typeof extractUnitCombatActions>[number];
  manualActionDice?: readonly number[] | null;
  manualInjuryDice?: readonly number[] | null;
}): { ok: boolean; reason?: string; summary: string } {
  const {
    draft,
    before,
    ruleset,
    descriptor,
    casterProfile,
    victimProfile,
    weapon,
    manualActionDice,
    manualInjuryDice,
  } = input;
  // Rulebook p. 15 & p. 45: single Melee Attack against itself, 0 extra CLEAVE swings,
  // 0 `-DICE` Blood/Infection spending allowed on the forced enemy's Success Roll!
  const singleSwingWeapon = {
    ...weapon,
    subAttackCount: 1,
    isOffHand: false,
  };
  const plan = executeCombatSubAttack({
    state: draft,
    ruleset,
    attackerId: victimProfile.id,
    action: singleSwingWeapon,
    targetUnitId: victimProfile.id,
    toggles: {
      isOutOfActivationCommand: true,
      forbidEnemyMarkerDebuffs: true,
      allowSelfTargetMelee: true,
    },
    subAttackIndex: 1,
    subAttackTotal: 1,
    manualActionDice: manualActionDice ?? undefined,
    perTargetDecisions:
      manualInjuryDice && manualInjuryDice.length > 0
        ? { [victimProfile.id]: { manualInjuryDice: [...manualInjuryDice] } }
        : undefined,
    rng: nextDeterministicMatchRng(draft, `ruinous_gospel_${victimProfile.id}`),
  });
  if (!plan.legal) {
    return {
      ok: false,
      reason: plan.illegalReason ?? "Failed to execute Ruinous Gospel self-melee.",
      summary: "",
    };
  }
  commitCombatPlanWithInterrupts({
    draft,
    before,
    ruleset,
    descriptor,
    attackerId: victimProfile.id,
    action: singleSwingWeapon,
    plan,
  });
  const outcomeStr =
    plan.targetInjuries[0]?.injury.outcomeLabel ??
    plan.combatLogEntry.actionOutcome;
  return {
    ok: true,
    summary: `🗣 [${casterProfile.code}] Ruinous Gospel forced [${victimProfile.code}] to strike itself with ${weapon.shortLabel}: ${outcomeStr}.`,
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
      cleanPacket.type === "cast_goetic_spell" ||
      cleanPacket.type === "cast_slavemaster" ||
      cleanPacket.type === "defer_activation" ||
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
  const isIscariotsRopePacket =
    cleanPacket.type === "use_iscariots_rope" &&
    !topInterrupt &&
    !state.pendingReaction;
  const expectedSide =
    rawExpectedSide ??
    (isSandboxActiveSpecialAction || isRefereeResetPacket || isIscariotsRopePacket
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
    !isIscariotsRopePacket &&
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
    pruneStaleForcedNextActivation(draft, ruleset);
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
      const prevWave = draft.scenarioState?.deployment?.wave;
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
        if (unitHasHashashinLeaf(depProf, ruleset.catalog)) {
          const useLeaf = cleanPacket.useHashashinLeaf ?? true;
          const flag = useLeaf ? "hashashin_leaf_active" : "hashashin_leaf_declined";
          if (!du.flags.includes(flag)) du.flags.push(flag);
        }
        if (unitHasElixirOfAlKhidr(depProf, ruleset.catalog)) {
          const depKws = resolveEffectiveUnitKeywords(
            draft,
            ruleset.catalog,
            resolveUnitEffectiveFactionId(draft, ruleset.catalog, depProf),
            depProf
          );
          if (!depKws.has("ARTIFICIAL")) {
            const useElixir = cleanPacket.useElixirOfAlKhidr ?? true;
            const flag = useElixir ? "elixir_active" : "elixir_declined";
            if (!du.flags.includes(flag)) du.flags.push(flag);
          }
        }
      }
      if (res.ok && prevWave === "standard" && draft.scenarioState?.deployment?.wave !== "standard") {
        // Silahdar `Rapid Redeployment` (Defenders of the Iron Wall p. 19): after both warbands finish standard deployment, before Infiltrators
        const rrFrames: import("../../engine/types").EngineInterruptFrame[] = [];
        for (const rrSide of ["south", "north"] as const) {
          const sil = draft.rosters[rrSide].profiles.find((sp) => {
            const su = draft.units[sp.id];
            return Boolean(
              su &&
                !isUnitNonBlocking(su, ruleset.statusFlags) &&
                unitHasRapidRedeployment(sp, ruleset.catalog)
            );
          });
          if (!sil) continue;
          const eligibleUnits = draft.rosters[rrSide].profiles
            .filter((fp) => {
              const fu = draft.units[fp.id];
              return Boolean(fu && !isUnitNonBlocking(fu, ruleset.statusFlags));
            })
            .map((fp) => ({ id: fp.id, code: fp.code, name: fp.name }));
          if (eligibleUnits.length === 0) continue;
          rrFrames.push(
            buildRapidRedeployPickUnitFrame({
              frameId: makeReactionId(draft, `int_rr_${rrSide}`),
              dedupKey: `rapid_redeploy:${rrSide}`,
              silahdarProfile: sil,
              eligibleUnits,
            })
          );
        }
        if (rrFrames.length > 0) {
          pushSimultaneousInterruptFrames(
            draft,
            rrFrames,
            draft.scenarioState?.deployment?.firstStandardSide ?? "south"
          );
        }
      }
      if (res.ok && draft.scenarioState?.phase === "initiative") {
        if (applyCourtStartOfTurnTicksToDraft(draft, ruleset) > 0) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        }
      }
      return res.ok ? succeed(`Deployed ${cleanPacket.unitId}.`) : fail(res.reason);
    }

    case "toggle_secret_paths_reserve": {
      const spProf = findProfile(draft, cleanPacket.unitId);
      if (!spProf || spProf.side !== cleanPacket.side) {
        return fail("Secret Paths unit not found on side.");
      }
      if (!unitHasSecretPaths(spProf, ruleset.catalog)) {
        return fail(`[${spProf.code}] does not have the Secret Paths ability.`);
      }
      const res = setUnitOffBoardReserveDuringDeployment(draft, ruleset, descriptor, {
        unitId: spProf.id,
        side: spProf.side,
        inReserve: cleanPacket.inReserve,
        minTurn: 2,
        label: "Secret Paths",
      });
      if (!res.ok) return fail(res.reason);
      return succeed(
        cleanPacket.inReserve
          ? `🌑 [${spProf.code}] held in Secret Paths Reserve (arrives Turn 2+ on any edge >8" from enemies).`
          : `[${spProf.code}] removed from Secret Paths Reserve.`
      );
    }

    case "select_cartography_infiltrators": {
      if (draft.scenarioState && draft.scenarioState.phase !== "deployment") {
        return fail("Cartography & Geometry must be declared before deployment finishes.");
      }
      const hasAlch = draft.rosters[cleanPacket.side].profiles.some((ap) =>
        unitHasCartographyAndGeometry(ap, ruleset.catalog)
      );
      if (!hasAlch) {
        return fail("No Jabirean Alchemist with Cartography & Geometry on this side.");
      }
      const uniqueIds = Array.from(new Set(cleanPacket.unitIds)).slice(0, 2);
      for (const uid of uniqueIds) {
        const tp = draft.rosters[cleanPacket.side].profiles.find((p) => p.id === uid);
        if (!tp) return fail(`Unit "${uid}" not found in roster.`);
        const maxMm =
          tp.base.kind === "round"
            ? tp.base.mm
            : Math.max(tp.base.widthMm, tp.base.lengthMm);
        if (maxMm > 32 + 1e-3) {
          return fail(
            `Cartography & Geometry: [${tp.code}] base (${maxMm}mm) exceeds 32mm limit.`
          );
        }
      }
      if (draft.scenarioState) {
        if (!draft.scenarioState.customData) {
          draft.scenarioState.customData = {};
        }
        const prevMap =
          ((draft.scenarioState.customData as Record<string, unknown>)
            .cartographyInfiltratorIds as Record<string, string[]> | undefined) ??
          {};
        (draft.scenarioState.customData as Record<string, unknown>).cartographyInfiltratorIds = {
          ...prevMap,
          [cleanPacket.side]: uniqueIds,
        };
      }
      for (const uid of uniqueIds) {
        const u = draft.units[uid];
        if (u && !u.flags.includes("cartography_infiltrator")) {
          u.flags.push("cartography_infiltrator");
        }
      }
      const codes = uniqueIds
        .map((id) => `[${findProfile(draft, id)?.code ?? id}]`)
        .join(", ");
      return succeed(
        uniqueIds.length > 0
          ? `🧭 Cartography & Geometry granted INFILTRATOR to ${codes}.`
          : "🧭 Cartography & Geometry selection cleared."
      );
    }

    case "use_wind_amulet": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) {
        return fail("Unit is not currently active.");
      }
      const p = findProfile(draft, act.unitId);
      const u = draft.units[act.unitId];
      if (!p || !u || p.side !== cleanPacket.side) {
        return fail("Active unit state missing.");
      }
      if (
        !unitHasWindAmulet(p, ruleset.catalog) ||
        isUnitEquipmentDisabled(u, "eq_windamulet")
      ) {
        return fail(`[${p.code}] does not have an active Wind Amulet.`);
      }
      if (u.flags.includes("wind_amulet_spent")) {
        return fail("Wind Amulet has already been used this game.");
      }
      const anyActionTaken =
        act.movementSlot !== null ||
        act.moveUsedInches > 1e-4 ||
        act.dashAttempted ||
        act.shootUsed ||
        act.fightUsed ||
        act.spellsCastIds.length > 0 ||
        act.appliedTriggers.some(
          (t) =>
            t.startsWith("special_action:") ||
            t === "first_action_charge" ||
            t === "first_action_non_charge"
        );
      if (anyActionTaken && !act.refereeOverride) {
        return fail(
          "Wind Amulet (Gusts of Wind) must be declared before taking any ACTIONS this Activation."
        );
      }
      u.flags.push("wind_amulet_spent");
      if (!act.appliedTriggers.includes("wind_amulet_active")) {
        act.appliedTriggers.push("wind_amulet_active");
      }
      act.moveAllowanceInches = computeStandardMoveAllowance(
        p,
        act.stoodUpFromDown,
        u.flags.includes("down") && act.downDecision !== "stood_half" && act.downDecision !== "stood_free",
        ruleset.catalog,
        draft,
        ruleset
      );
      act.dashAllowanceInches = computeDashMoveAllowance(
        p,
        ruleset,
        act.stoodUpFromDown,
        draft.rosters[p.side].faction,
        u.flags.includes("down") && act.downDecision !== "stood_half" && act.downDecision !== "stood_free",
        draft
      );
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(
        `🌪 [${p.code}] activated Wind Amulet (Gusts of Wind) — +3" Movement Characteristic (${act.moveAllowanceInches}") for this Activation!`
      );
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
        if (
          unitHasHashashinLeaf(dp, ruleset.catalog) &&
          !du.flags.includes("hashashin_leaf_active")
        ) {
          du.flags.push("hashashin_leaf_active");
        }
        if (
          unitHasElixirOfAlKhidr(dp, ruleset.catalog) &&
          !du.flags.includes("elixir_active") &&
          !resolveEffectiveUnitKeywords(
            draft,
            ruleset.catalog,
            resolveUnitEffectiveFactionId(draft, ruleset.catalog, dp),
            dp
          ).has("ARTIFICIAL")
        ) {
          du.flags.push("elixir_active");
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
      if (res.ok && draft.sidePools[cleanPacket.targetSide]?.whipOfGodMoraleDice) {
        draft.sidePools[cleanPacket.targetSide].whipOfGodMoraleDice = 0;
      }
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

    case "use_iscariots_rope": {
      if (draft.pendingReaction || hasPendingInterrupt(draft)) {
        return fail("Iscariot's Rope can only be used between ACTIONS.");
      }
      if (draft.scenarioState && draft.scenarioState.phase !== "activation") {
        return fail("Iscariot's Rope can only be used during the Activation Phase.");
      }
      const p = findProfile(draft, cleanPacket.unitId);
      const u = draft.units[cleanPacket.unitId];
      if (!p || !u || p.side !== cleanPacket.side || isUnitNonBlocking(u, ruleset.statusFlags)) {
        return fail("Unit unavailable for Iscariot's Rope.");
      }
      if (!unitHasIscariotsRope(p, ruleset.catalog)) {
        return fail(`[${p.code}] does not carry Iscariot's Rope.`);
      }
      if (u.flags.includes("iscariots_rope_unsummoned")) {
        return fail("Iscariot's Rope has already been used.");
      }
      if (findStowedUnitInCarrier(draft, p.id)) {
        const ej = ejectStowedUnitFromCarrier({
          draft,
          ruleset,
          carrierId: p.id,
          mode: "forced_ooa",
          rng: nextDeterministicMatchRng(draft, `sin_eater_rope_eject_${p.id}`),
        });
        if (ej.fallRollLogEntries.length > 0) {
          draft.rollLog = [...ej.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
        }
      }
      u.flags = u.flags.filter((f) => f !== "down");
      u.flags.push("iscariots_rope_unsummoned", "ooa");
      syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
      spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, p.id);
      pruneStaleForcedNextActivation(draft, ruleset);
      if (draft.activeActivation?.unitId === p.id) {
        finishActiveActivation(draft, ruleset, descriptor, p.side, {
          endingUnitId: p.id,
        });
      } else {
        checkImmediateTableWipe(draft, ruleset, descriptor);
      }
      hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
      return succeed(
        `🪢 [${p.code}] pulled Iscariot's Rope (Unsummon) — taken Out of Action (Full Recovery in Trauma Step).`
      );
    }

    case "start_activation": {
      if (draft.scenarioState?.phase !== "activation" || draft.activeActivation) return fail("Cannot start activation.");
      const p = findProfile(draft, cleanPacket.unitId);
      const reserveEntry = draft.offBoardReserves?.[cleanPacket.unitId];
      if (p && p.side === cleanPacket.side && reserveEntry && !draft.units[cleanPacket.unitId]) {
        if (draft.turn < reserveEntry.minTurn) {
          return fail(
            `${reserveEntry.label}: [${p.code}] cannot Activate until Turn ${reserveEntry.minTurn}.`
          );
        }
        if (reserveEntry.blockedTurn === draft.turn) {
          return fail(
            `${reserveEntry.label}: [${p.code}] already passed arrival this Turn (all edges blocked).`
          );
        }
        const forcedLockRes = pruneStaleForcedNextActivation(draft, ruleset);
        if (forcedLockRes && (forcedLockRes.unitId !== p.id || forcedLockRes.side !== p.side)) {
          const lockedP = findProfile(draft, forcedLockRes.unitId);
          return fail(
            `Turn order locked (${forcedLockRes.reason ?? "Forced Activation"}): must Activate [${lockedP?.code ?? forcedLockRes.unitId}] next.`
          );
        }
        const railAnalysis = computeReinforcementRailAnalysis(
          draft,
          ruleset,
          descriptor,
          p,
          undefined,
          { allFourEdges: true }
        );
        const arrivalFrame = buildSecretPathsArrivalFrame({
          frameId: makeReactionId(draft, "int_sp_arrive"),
          dedupKey: `secret_paths_arrival:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
          assassinProfile: p,
          hasAnyLegalEdgeSpot: railAnalysis.hasAnyLegalSpot,
        });
        pushInterruptFrame(draft, arrivalFrame);
        return succeed(
          railAnalysis.hasAnyLegalSpot
            ? `🌑 [${p.code}] emerging from Secret Paths — pick any battlefield edge >8" from enemies!`
            : `🌑 [${p.code}] Secret Paths: all edges currently blocked within 8" of enemies — pass arrival for Turn ${draft.turn}.`
        );
      }
      const u = draft.units[cleanPacket.unitId];
      if (!p || !u || p.side !== cleanPacket.side || isUnitNonBlocking(u, ruleset.statusFlags) || u.flags.includes("activated")) {
        return fail("Unit is unavailable for activation.");
      }
      const forcedLock = pruneStaleForcedNextActivation(draft, ruleset);
      if (forcedLock && (forcedLock.unitId !== p.id || forcedLock.side !== p.side)) {
        const lockedP = findProfile(draft, forcedLock.unitId);
        return fail(
          `Turn order locked (${forcedLock.reason ?? "Forced Activation"}): must Activate [${lockedP?.code ?? forcedLock.unitId}] next.`
        );
      }
      const lock = isUnitLockedByMorpheanMind(draft, ruleset, p.id);
      if (lock.locked && !forcedLock) return fail(lock.reason ?? "Unit locked by Morphean Mind.");
      if (u.flags.includes("deferred") && !forcedLock) {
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
        const pCompulsion = evaluateCompulsoryStartOfActivationCharge(draft, ruleset, pp.id);
        if (pCompulsion?.kind === "tarnished_armour") {
          pStartTriggers.push(`tarnished_must_charge:${pCompulsion.targetIds[0]}`);
        } else if (pCompulsion?.kind === "wrathful") {
          pStartTriggers.push(`wrathful_must_charge:${pCompulsion.targetIds.join(",")}`);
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
      const mainCompulsion = evaluateCompulsoryStartOfActivationCharge(draft, ruleset, p.id);
      if (mainCompulsion?.kind === "tarnished_armour") {
        mainStartTriggers.push(`tarnished_must_charge:${mainCompulsion.targetIds[0]}`);
      } else if (mainCompulsion?.kind === "wrathful") {
        mainStartTriggers.push(`wrathful_must_charge:${mainCompulsion.targetIds.join(",")}`);
      }
      if (forcedLock?.resumeSideAfter) {
        mainStartTriggers.push(`forced_resume_side:${forcedLock.resumeSideAfter}`);
      }
      if (forcedLock) {
        delete draft.forcedNextActivation;
      }
      // M8B.3a: Consume `Call of the Flesh` compulsion on the opponent's next activated model (Court p. 25)
      if (
        draft.forcedFirstMoveCompulsion &&
        draft.forcedFirstMoveCompulsion.targetSide === p.side &&
        draft.forcedFirstMoveCompulsion.turn === draft.turn
      ) {
        const comp = draft.forcedFirstMoveCompulsion;
        mainStartTriggers.push(`call_of_the_flesh_move:${comp.towardsUnitId}`);
        const banFlag = `forbid_attack_target:${comp.forbidAttackUnitId}:${draft.turn}`;
        if (!u.flags.includes(banFlag)) u.flags.push(banFlag);
        delete draft.forcedFirstMoveCompulsion;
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
        // M8B.3a: `Horn of Luxuria` (`Rapt in Pleasure`, Court p. 27): non-ARTIFICIAL Down enemy within 4" must pass a Success Roll to stand up
        const raptBearer = findOpposingRaptInPleasureBearer(draft, ruleset, p.id);
        if (raptBearer && !act.refereeOverride) {
          const bless = Math.max(0, Math.min(u.markers.blessing ?? 0, Math.round(cleanPacket.attackerBlessingSpent ?? 0)));
          if (bless > 0) adjustMarker(draft, ruleset, p.id, "blessing", -bless);
          const oppBlood = Math.max(0, Math.min(u.markers.blood ?? 0, Math.round(cleanPacket.attackerBloodSpentByOpponent ?? 0)));
          if (oppBlood > 0) adjustMarker(draft, ruleset, p.id, "blood", -oppBlood);
          const oppInfect = Math.max(0, Math.min(u.markers.infection ?? 0, Math.round(cleanPacket.attackerInfectionSpentByOpponent ?? 0)));
          if (oppInfect > 0) adjustMarker(draft, ruleset, p.id, "infection", -oppInfect);
          let bhBonus = 0;
          if (
            cleanPacket.useBlackHeart &&
            canCastGoeticSpell(draft, ruleset, p.id, "up_goetic_greed_blackheart").canCast
          ) {
            const spendBh = spendGoeticSpellCost({
              draft,
              ruleset,
              casterId: p.id,
              spellId: "up_goetic_greed_blackheart",
              donorDeductions: cleanPacket.blackHeartSinDeductions,
            });
            if (!spendBh.ok) return fail(spendBh.reason ?? "Black Heart fuel error.");
            bhBonus = 1;
          }
          let passedStand = false;
          let standFace = "";
          if (act.charmOfAcediaPending) {
            act.charmOfAcediaPending = false;
            passedStand = true;
          } else {
            let usedSilver = false;
            if (cleanPacket.usePieceOfSilver) {
              usedSilver = consumeSilverDieForSide(draft, ruleset, p.side);
            }
            const baseRng = nextDeterministicMatchRng(draft, `rapt_stand_${p.id}`);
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
            const standDiceMod = bless + bhBonus - oppBlood - oppInfect - 1; // -1D while Down
            const entry = rollDicePool({
              rulesetDice: ruleset.dice,
              mode: "action",
              diceMod: standDiceMod,
              fixedDieValues: usedSilver ? [6] : undefined,
              turn: draft.turn,
              actorLabel: `[${p.code}] Rapt in Pleasure (Stand Up)`,
              rng: effRng,
            });
            draft.rollLog = [entry, ...draft.rollLog].slice(0, 30);
            passedStand = entry.outcome !== "FAIL";
            standFace = formatDiceRollBreakdown({
              allDice: entry.allDice,
              fixedDieValues: entry.fixedDieValues,
              netDiceDiff: entry.diceMod,
              total: entry.total,
              mode: "action",
            });
          }
          const standEcon = evaluateActivationEconomy(draft, ruleset, p.id);
          const isForcedRiskyStand = Boolean(
            act.taediumRiskyPending ||
              draft.sideState?.[p.side]?.shaken ||
              standEcon?.isRollForcedRisky
          );
          if (act.taediumRiskyPending) act.taediumRiskyPending = false;
          if (!passedStand) {
            act.downDecision = "stay_down";
            if (!u.flags.includes("down")) u.flags.push("down");
            act.stoodUpFromDown = false;
            act.moveAllowanceInches = 0;
            act.dashAllowanceInches = 0;
            if (isForcedRiskyStand && !isActiveJointActivationNonRisky(draft, p.id)) {
              finishActiveActivation(draft, ruleset, descriptor, p.side);
              return succeed(
                `[${p.code}] failed Risky Rapt in Pleasure Stand-Up (${standFace}) — remains Down & Activation ended.`
              );
            }
            return succeed(
              `[${p.code}] failed Rapt in Pleasure Stand-Up (${standFace}, Horn of Luxuria [${raptBearer.code}] ≤4") — remains Down (Activation continues).`
            );
          }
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
      const spendEnt = spendGoeticSpellCost({
        draft,
        ruleset,
        casterId: p.id,
        spellId: "up_entropysarrow",
        donorDeductions: cleanPacket.sinDeductions,
      });
      if (!spendEnt.ok) {
        return fail(spendEnt.reason ?? "Insufficient Sin for Entropy's Arrow (requires 2 Sin).");
      }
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
      let dashExtraDice = 0;
      const dashExtraNotes: string[] = [];
      // M8B.3a: Unified `Black Heart` (+1D, 1 Sin/Blood or FREE via Brand of Moloch) on Dash
      if (cleanPacket.useBlackHeart) {
        const bhCheck = canCastGoeticSpell(draft, ruleset, p.id, "up_goetic_greed_blackheart");
        if (!bhCheck.canCast) {
          return fail(bhCheck.reason ?? "Black Heart unavailable for Dash.");
        }
        const bhSpend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: p.id,
          spellId: "up_goetic_greed_blackheart",
          donorDeductions: cleanPacket.blackHeartSinDeductions,
        });
        if (!bhSpend.ok) return fail(bhSpend.reason ?? "Black Heart fuel error.");
        dashExtraDice += 1;
        dashExtraNotes.push(bhSpend.freeByBrandOfMoloch ? "Black Heart FREE +1D" : "Black Heart +1D");
      }
      // M8B.3a: `Horn of Luxuria` (`Black Serenade`, Court p. 27): spend 1 Sin for +1D Dash in Lust
      if (cleanPacket.useBlackSerenade) {
        const hornBearer = findLiveFriendlyHornOfLuxuriaBearer(draft, ruleset, p.side, p);
        if (!hornBearer) {
          return fail("Black Serenade requires a live friendly Horn of Luxuria bearer in a Flesh Divan of Lust Warband.");
        }
        const bsSpend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: p.id,
          spellId: "eq_hornofluxuria",
          customCostOverride: 1,
          donorDeductions: cleanPacket.blackSerenadeSinDeductions,
          skipRecordSpellCast: true,
        });
        if (!bsSpend.ok) return fail(bsSpend.reason ?? "Insufficient Sin for Black Serenade (1 Sin).");
        dashExtraDice += 1;
        dashExtraNotes.push("Black Serenade +1D");
      }
      // M8B.3a: `Bestial Skin Cloak` (`Spirit of the Beast`, Rulebook p. 68, 1/Turn): +1D Dash
      if (cleanPacket.useBestialSkinCloakDash) {
        if (!isBestialSkinCloakAvailableThisTurn(draft, p, u, ruleset.catalog)) {
          return fail("Bestial Skin Cloak is not available this Turn.");
        }
        markBestialSkinCloakUsedThisTurn(draft, p.id);
        dashExtraDice += 1;
        dashExtraNotes.push("Bestial Skin Cloak +1D");
      }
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
      const dashDiceModTotal = dashMods.diceMod + bless + dashExtraDice;
      if (dashExtraNotes.length > 0) {
        holyDieselBloodNote += ` (${dashExtraNotes.join(", ")})`;
      }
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
        if (
          econ.compulsoryChargeTargetIds.length > 0 &&
          !econ.compulsoryChargeTargetIds.includes(requestedTargetId)
        ) {
          return fail(
            econ.compulsoryChargeReason ??
              "Must Charge the compulsory target as first ACTION."
          );
        }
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

      // M8B.3b: `Flower of Lytos` (`Lotus Eater`, Sloth p. 42, CONSUMABLE)
      // After rolling Charge Bonus, instead of moving charger, pull target up to min(12", target.M + rolledBonus) toward charger.
      const chargerHasFlower = unitHasActiveFlowerOfLytos(
        p,
        draft.units[p.id],
        ruleset.catalog
      );
      if (chargerHasFlower && tgtProf && draft.units[tgtProf.id]) {
        const tgtU = draft.units[tgtProf.id]!;
        const tgtMove = resolveEffectiveUnitMoveCharacteristic(
          tgtProf,
          ruleset.catalog,
          draft
        ).effectiveMoveCharacteristicInches;
        const pullMax = roundCoord(Math.min(12, tgtMove + bonusRoll));
        if (cleanPacket.useFlowerOfLytos === true) {
          const msg = executeFlowerOfLytosReverseCharge({
            draft,
            ruleset,
            descriptor,
            chargerProf: p,
            targetProf: tgtProf,
            rolledChargeBonus: bonusRoll,
            targetPullMaxInches: pullMax,
          });
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          checkImmediateTableWipe(draft, ruleset, descriptor);
          return succeed(msg);
        }
        if (
          cleanPacket.useFlowerOfLytos === undefined &&
          !tgtU.flags.includes("down") &&
          canUnitBeForcedMoved(tgtProf, ruleset.catalog)
        ) {
          const flowerFrame = buildFlowerOfLytosInterruptFrame({
            frameId: makeReactionId(draft, "int_lytos"),
            dedupKey: `flower_of_lytos:${draft.turn}:${p.id}:${tgtProf.id}:${draft.rngCursor ?? 0}`,
            chargerProfile: p,
            targetProfile: tgtProf,
            rolledChargeBonus: bonusRoll,
            targetPullMaxInches: pullMax,
          });
          if (pushInterruptFrame(draft, flowerFrame)) {
            return succeed(
              `🌸 [${p.code}] rolled Charge Bonus +${bonusRoll}"${silverTag} — use Flower of Lytos to pull [${tgtCode}] (≤${pullMax.toFixed(1)}") or Charge normally?`
            );
          }
        }
      }

      // M8B.4: `Temporal Assassin` (Sultanate p. 13):
      // After determining Charge Bonus for an Assassin/Master Assassin that has not yet fought,
      // offer splitting through time to pick a 2nd enemy target within 12" & LoS (neither target interposes).
      if (
        unitHasTemporalAssassin(p, ruleset.catalog) &&
        !act.fightUsed &&
        tgtProf
      ) {
        const splitCandidates = evaluateChargeTargetCandidates(draft, ruleset, p.id, {
          nonInterposingTargetIds: [requestedTargetId],
        }).filter((c) => c.eligible && c.targetId !== requestedTargetId);

        if (cleanPacket.temporalSecondTargetId) {
          const picked2 = splitCandidates.find(
            (c) => c.targetId === cleanPacket.temporalSecondTargetId
          );
          if (!picked2) {
            return fail(
              `Temporal Assassin 2nd target "${cleanPacket.temporalSecondTargetId}" is not a legal Charge target.`
            );
          }
          act.appliedTriggers.push(`temporal_assassin_target2:${picked2.targetId}`);
          act.chargeTargetIds = [requestedTargetId, picked2.targetId];
        } else if (
          cleanPacket.temporalSecondTargetId === undefined &&
          splitCandidates.length > 0
        ) {
          const taFrame = buildTemporalAssassinSplitFrame({
            frameId: makeReactionId(draft, "int_ta_split"),
            dedupKey: `temporal_assassin_split:${draft.turn}:${p.id}:${requestedTargetId}:${draft.rngCursor ?? 0}`,
            assassinProfile: p,
            primaryTargetProfile: tgtProf,
            chargeAllowanceInches: act.moveAllowanceInches,
            secondTargetCandidates: splitCandidates.map((c) => ({
              targetId: c.targetId,
              code: c.code,
              name: c.name,
              gap3D: c.gap3D,
            })),
          });
          if (pushInterruptFrame(draft, taFrame)) {
            return succeed(
              `⏳ [${p.code}] rolled Charge reach ${act.moveAllowanceInches}"${silverTag} → [${tgtCode}] — Temporal Assassin split available!`
            );
          }
        }
      }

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
          // M8B.3a: Fixed v1.1 Shadow-Walker Cost 2 (Court p. 13) routed through goeticRules.ts
          const swCheck = canCastGoeticSpell(draft, ruleset, p.id, "up_shadowwalker");
          if (!swCheck.canCast) {
            return fail(swCheck.reason ?? "Shadow-Walker requires 2 Sin.");
          }
          const swSpend = spendGoeticSpellCost({
            draft,
            ruleset,
            casterId: p.id,
            spellId: "up_shadowwalker",
            donorDeductions: cleanPacket.shadowWalkerSinDeductions,
          });
          if (!swSpend.ok) {
            return fail(swSpend.reason ?? "Invalid Shadow-Walker fuel donor.");
          }
          suppress = true;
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
          enemyEngagementBuffer:
            mode === "retreat" ||
            (mode === "dash" &&
              act.appliedTriggers.includes("slashing_attack_active"))
              ? undefined
              : {
                  opposingSide: oppositeSide(p.side),
                  bufferInches: ruleset.movement.meleeRangeInches,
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

      // M8B.3a: Lust `Call of the Flesh` compulsory first move/retreat must move closer to the caster (Court p. 25)
      if (
        econ.callOfTheFleshPending &&
        !act.refereeOverride &&
        (mode === "move" || mode === "retreat")
      ) {
        const cotfCasterP = findProfile(draft, econ.callOfTheFleshPending.casterId);
        const cotfCasterU = draft.units[econ.callOfTheFleshPending.casterId];
        if (cotfCasterP && cotfCasterU && !isUnitNonBlocking(cotfCasterU, ruleset.statusFlags)) {
          const prevGap = measureBaseEdgeGap2D(
            { center: { x: prevPos.x, y: prevPos.y }, rot: u.rot, base: p.base },
            { center: { x: cotfCasterU.x, y: cotfCasterU.y }, rot: cotfCasterU.rot, base: cotfCasterP.base }
          ).gap2D;
          if (prevGap > ruleset.movement.meleeRangeInches + 1e-4) {
            const beforeDist = Math.hypot(prevPos.x - cotfCasterU.x, prevPos.y - cotfCasterU.y);
            const afterDist = Math.hypot(u.x - cotfCasterU.x, u.y - cotfCasterU.y);
            if (afterDist >= beforeDist - 1e-3) {
              return fail(
                `Call of the Flesh: [${p.code}] must move as close to [${cotfCasterP.code}] as possible.`
              );
            }
          }
        }
      }

      // Rulebook p. 17: Dash can never be used to leave <=1" engagement (except Assassin's Dagger Slashing Attack)
      if (mode === "dash") {
        const landedDashEval = evaluateMove(draft, p.id, {
          ruleset,
          intent: "dash",
          fromPoseOverride: prevPos,
          toPoseOverride: { x: u.x, y: u.y, z: u.z, rot: u.rot },
        });
        if (
          landedDashEval.dashLeavesEngagementBlocked &&
          !act.appliedTriggers.includes("slashing_attack_active")
        ) {
          return fail('Dash cannot be used to leave ≤1" engagement (use Retreat instead).');
        }
        if (
          landedDashEval.isEngagedAtStart &&
          act.appliedTriggers.includes("slashing_attack_active") &&
          landedDashEval.dashBlockedReason
        ) {
          return fail(landedDashEval.dashBlockedReason);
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
          if (!chargeSucceededNow) {
            // Failed Charge: cancel any pending Temporal Assassin split and lock Fight
            act.appliedTriggers = act.appliedTriggers.filter(
              (t) =>
                !t.startsWith("temporal_assassin_target2:") &&
                !t.startsWith("temporal_assassin_phase2:")
            );
            act.fightUsed = true;
          }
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
          if (stRes.endsActivation) {
            const fallTptfDedup = `too_proud_fall:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`;
            const fallTptf =
              !u.flags.includes("ooa") && u.flags.includes("down")
                ? canOfferTooProudToFallInterrupt(draft, ruleset, p.id, fallTptfDedup)
                : { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" as const };
            if (fallTptf.canOffer) {
              pushInterruptFrame(
                draft,
                buildTooProudToFallInterruptFrame({
                  frameId: makeReactionId(draft, "int_tptf_fall"),
                  dedupKey: fallTptfDedup,
                  defenderProfile: p,
                  sourceLabel: "Falling Injury",
                  freeByBrandOfMoloch: fallTptf.freeByBrandOfMoloch,
                  fuelKind: fallTptf.fuelKind,
                  payload: { endActivationIfDown: true, actorSide: p.side },
                })
              );
            } else {
              finishActiveActivation(draft, ruleset, descriptor, p.side);
            }
          }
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
          if (dtRes.endsActivation) {
            const dtTptfDedup = `too_proud_dt:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`;
            const dtTptf =
              !u.flags.includes("ooa") && u.flags.includes("down")
                ? canOfferTooProudToFallInterrupt(draft, ruleset, p.id, dtTptfDedup)
                : { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" as const };
            if (dtTptf.canOffer) {
              pushInterruptFrame(
                draft,
                buildTooProudToFallInterruptFrame({
                  frameId: makeReactionId(draft, "int_tptf_dt"),
                  dedupKey: dtTptfDedup,
                  defenderProfile: p,
                  sourceLabel: "Dangerous Terrain",
                  freeByBrandOfMoloch: dtTptf.freeByBrandOfMoloch,
                  fuelKind: dtTptf.fuelKind,
                  payload: { endActivationIfDown: true, actorSide: p.side },
                })
              );
            } else {
              finishActiveActivation(draft, ruleset, descriptor, p.side);
            }
          }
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

      // Validate & deduct 2 fuel (or FREE via Brand of Moloch) through unified goeticRules.ts
      const lhpSpend = spendGoeticSpellCost({
        draft,
        ruleset,
        casterId: p.id,
        spellId: LEFT_HAND_PATH_SPELL_ID,
        donorDeductions: cleanPacket.sinDeductions,
        skipRecordSpellCast: true,
      });
      if (!lhpSpend.ok) {
        return fail(lhpSpend.reason ?? "Insufficient fuel for Left-Hand Path.");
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
      const slvCheck = canCastGoeticSpell(draft, ruleset, caster.id, "up_slavemaster");
      if (!slvCheck.canCast) return fail(slvCheck.reason ?? "Slavemaster unavailable.");
      const slvSpend = spendGoeticSpellCost({
        draft,
        ruleset,
        casterId: caster.id,
        spellId: "up_slavemaster",
        donorDeductions: cleanPacket.sinDeductions,
      });
      if (!slvSpend.ok) return fail(slvSpend.reason ?? "Insufficient fuel for Slavemaster.");
      const smVKey = isFromBelowMatch(draft)
        ? nextVolatileActionInvocationKey(draft, "spell_slavemaster")
        : null;
      if (smVKey) armVolatileReactionForAction(draft, ruleset, caster.id, smVKey);
      if (spellUsesCastSpellAction("up_slavemaster", ruleset.catalog)) {
        closeInProgressMovementActions(act, "cast_spell");
      }

      if (cleanPacket.command === "sacrifice") {
        if (!yfU.flags.includes("ooa")) yfU.flags.push("ooa");
        yfU.flags = yfU.flags.filter((f) => f !== "down");
        syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
        spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, yf.id);
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(`[${caster.code}] cast Slavemaster (Sacrifice [${yf.code}]).`);
      }
      if (cleanPacket.command === "fight" && cleanPacket.targetUnitId) {
        const yfOpt = extractUnitCombatActions(draft, ruleset, yf.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "fight" && a.enabled);
        if (!yfOpt) return fail("Yoke Fiend has no melee attack.");
        const plan = executeCombatSubAttack({
          state: draft, ruleset, attackerId: yf.id, action: yfOpt, targetUnitId: cleanPacket.targetUnitId,
          toggles: { isOutOfActivationCommand: true },
          rng: nextDeterministicMatchRng(draft, `slave_fight_${yf.id}`),
        });
        if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Slavemaster Fight.");
        commitCombatPlanWithInterrupts({ draft, before: state, ruleset, descriptor, attackerId: yf.id, action: yfOpt, plan });
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        return succeed(`[${caster.code}] cast Slavemaster (Fight [${yf.code}] — out-of-activation).`);
      }
      if (cleanPacket.command === "shoot" && cleanPacket.targetUnitId) {
        const yfOpt = extractUnitCombatActions(draft, ruleset, yf.id, { ignoreActivationLocks: true }).find((a) => a.actionMode === "shoot" && a.enabled);
        if (!yfOpt) return fail("Yoke Fiend has no ranged attack.");
        const plan = executeCombatSubAttack({
          state: draft, ruleset, attackerId: yf.id, action: yfOpt, targetUnitId: cleanPacket.targetUnitId,
          toggles: { isOutOfActivationCommand: true },
          rng: nextDeterministicMatchRng(draft, `slave_shoot_${yf.id}`),
        });
        if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Slavemaster Shoot.");
        commitCombatPlanWithInterrupts({ draft, before: state, ruleset, descriptor, attackerId: yf.id, action: yfOpt, plan });
        if (smVKey) resolveArmedVolatileReactionBlood(draft, ruleset, caster.id, smVKey);
        return succeed(`[${caster.code}] cast Slavemaster (Shoot [${yf.code}] — out-of-activation).`);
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

    case "cast_goetic_spell": {
      const act = draft.activeActivation;
      if (!act || act.unitId !== cleanPacket.unitId) return fail("Unit is not active.");
      const caster = findProfile(draft, cleanPacket.unitId);
      const casterU = draft.units[cleanPacket.unitId];
      if (!caster || !casterU || isUnitNonBlocking(casterU, ruleset.statusFlags)) {
        return fail("Active spellcaster unavailable.");
      }
      if (act.dashFailedEndPending || act.reloadEndPending) {
        return fail("Activation has already ended.");
      }
      if (!act.refereeOverride) {
        const econ = evaluateActivationEconomy(draft, ruleset, caster.id);
        if (econ && !econ.castSpellStatus.enabled) {
          return fail(econ.castSpellStatus.reason ?? "Cast Spell ACTION unavailable.");
        }
      }

      const spellId = cleanPacket.spellId;
      const checkSpell = canCastGoeticSpell(draft, ruleset, caster.id, spellId, {
        requestedTier: cleanPacket.tier,
      });
      if (!checkSpell.canCast) {
        return fail(checkSpell.reason ?? `Cannot cast ${spellId}.`);
      }

      // 1. Exquisite Pain (Lust, Cost 1-3, board-wide LoS friend or foe -> +N Blood, +Vetiti Voluptas option)
      if (spellId === "up_exquisitepain") {
        const tid = cleanPacket.targetUnitId ?? "";
        const target = findProfile(draft, tid);
        const tu = draft.units[tid];
        if (!target || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) {
          return fail("Exquisite Pain requires a live target model in Line of Sight.");
        }
        const occluders = collectMatchStateUnitLoSOccluders(draft, ruleset.statusFlags);
        const los = computeLoS25D({
          observerProfile: caster,
          observerState: casterU,
          targetProfile: target,
          targetState: tu,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: occluders,
        });
        if (los.status === "BLOCKED") {
          return fail(`Line of Sight to [${target.code}] is BLOCKED.`);
        }
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          requestedTier: cleanPacket.tier ?? 1,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Exquisite Pain.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const bloodAmt = spend.resolvedTier;
        const isOtherFriendly = target.side === caster.side && target.id !== caster.id;
        const isLustCaster =
          /lust/i.test(resolveUnitEffectiveFactionId(draft, ruleset.catalog, caster) ?? "") ||
          /lust/i.test(draft.rosters[caster.side].faction ?? "");
        const useVetiti = Boolean(
          isOtherFriendly &&
            isLustCaster &&
            bloodAmt >= 2 &&
            cleanPacket.useVetitiVoluptas !== false
        );
        if (useVetiti) {
          adjustMarker(draft, ruleset, target.id, "blood", 1);
          adjustMarker(draft, ruleset, caster.id, "sin", 1);
        } else {
          adjustMarker(draft, ruleset, target.id, "blood", bloodAmt);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          useVetiti
            ? `[${caster.code}] cast Exquisite Pain (${spend.freeByBrandOfMoloch ? "FREE MAX" : `${spend.costPaid} Sin`}) on [${target.code}] → Vetiti Voluptas: +1 Blood on [${target.code}], +1 Sin on [${caster.code}].`
            : `[${caster.code}] cast Exquisite Pain (${spend.freeByBrandOfMoloch ? "FREE MAX" : `${spend.costPaid} Sin`}) → +${bloodAmt} Blood on [${target.code}].`
        );
      }

      // 2. Coveted Position (Envy, Cost 2, <=12" LoS >1" isolated target, engaged 0-Free-Strike center-to-center swap)
      if (spellId === "up_covetedposition") {
        const tid = cleanPacket.targetUnitId ?? "";
        const swapEval = validateCovetedPositionSwap(draft, ruleset, caster.id, tid);
        if (!swapEval.eligibleTarget) {
          return fail(swapEval.blockedReason ?? "Illegal Coveted Position target.");
        }
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Coveted Position.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const target = findProfile(draft, tid)!;
        const tu = draft.units[tid]!;
        if (!swapEval.swapFits || !swapEval.casterDest || !swapEval.targetDest) {
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `[${caster.code}] cast Coveted Position on [${target.code}], but swap was impossible (${swapEval.blockedReason ?? "base overlap"}) — both models remain in place.`
          );
        }
        const prevCaster = { x: casterU.x, y: casterU.y, z: casterU.z };
        const prevTarget = { x: tu.x, y: tu.y, z: tu.z };
        casterU.x = swapEval.casterDest.x;
        casterU.y = swapEval.casterDest.y;
        casterU.z = swapEval.casterDest.z;
        tu.x = swapEval.targetDest.x;
        tu.y = swapEval.targetDest.y;
        tu.z = swapEval.targetDest.z;
        casterU.flags = stripStealthFlags(
          casterU.flags.filter((f) => f !== "dug_in" && f !== "fortified")
        );
        tu.flags = stripStealthFlags(
          tu.flags.filter((f) => f !== "dug_in" && f !== "fortified")
        );
        clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [caster.id, target.id] });
        for (const m of draft.scenarioMarkers) {
          if (m.carriedByUnitId === caster.id) {
            m.x = casterU.x;
            m.y = casterU.y;
            m.z = casterU.z;
          } else if (m.carriedByUnitId === target.id) {
            m.x = tu.x;
            m.y = tu.y;
            m.z = tu.z;
          }
        }
        runForcedDisplacementPostHooks({
          draft,
          ruleset,
          movedUnitId: target.id,
          causedByUnitId: caster.id,
          prevPose: prevTarget,
        });
        void prevCaster;
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `🌀 [${caster.code}] cast Coveted Position — swapped places with [${target.code}] (0 Free Strikes).`
        );
      }

      // 3. What is Yours is Mine (Envy, Cost 1-3, board-wide LoS excl. self; blood|blessing|sin ONLY, NEVER infection)
      if (spellId === "up_whatisyoursismine") {
        const tid = cleanPacket.targetUnitId ?? "";
        const eligibleTargets = listWhatIsYoursIsMineTargets(draft, ruleset, caster.id);
        const match = eligibleTargets.find((t) => t.unitId === tid);
        if (!match) {
          return fail(
            "What is Yours is Mine requires a live model (excl. self) in LoS with transferable Blood, Blessing, or Sin markers."
          );
        }
        const explicitRemovals = (cleanPacket.markerRemovals ?? []).filter(
          (r) => r.unitId === tid && r.amount > 0
        );
        for (const r of explicitRemovals) {
          if (r.markerId === "infection") {
            return fail("What is Yours is Mine cannot transfer INFECTION MARKERS (Court p. 29).");
          }
          if (r.markerId === "blood" && match.bloodBlockedReason) {
            return fail(match.bloodBlockedReason);
          }
        }
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          requestedTier: cleanPacket.tier ?? 1,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for What is Yours is Mine.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const quota = spend.resolvedTier;
        let rem = quota;
        const transferred: Record<"blood" | "blessing" | "sin", number> = {
          blood: 0,
          blessing: 0,
          sin: 0,
        };
        if (explicitRemovals.length > 0) {
          for (const r of explicitRemovals) {
            if (r.markerId === "infection") {
              return fail("What is Yours is Mine cannot transfer INFECTION MARKERS (Court p. 29).");
            }
            if (rem <= 0) break;
            const avail = match.available[r.markerId] - transferred[r.markerId];
            const take = Math.min(rem, Math.max(0, avail), Math.round(r.amount));
            if (take > 0) {
              adjustMarker(draft, ruleset, tid, r.markerId, -take);
              adjustMarker(draft, ruleset, caster.id, r.markerId, take);
              transferred[r.markerId] += take;
              rem -= take;
            }
          }
        } else {
          // Smart default priority: steal enemy Blessing -> Sin -> Blood (or friendly Blood -> Sin -> Blessing)
          const priority: Array<"blessing" | "sin" | "blood"> =
            match.side === caster.side
              ? ["blood", "sin", "blessing"]
              : ["blessing", "sin", "blood"];
          for (const mk of priority) {
            if (rem <= 0) break;
            const avail = match.available[mk];
            const take = Math.min(rem, avail);
            if (take > 0) {
              adjustMarker(draft, ruleset, tid, mk, -take);
              adjustMarker(draft, ruleset, caster.id, mk, take);
              transferred[mk] += take;
              rem -= take;
            }
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        const parts = (["blessing", "sin", "blood"] as const)
          .filter((k) => transferred[k] > 0)
          .map((k) => `${transferred[k]} ${k}`);
        return succeed(
          `[${caster.code}] cast What is Yours is Mine on [${match.code}] → transferred ${
            parts.length > 0 ? parts.join(", ") : "0 markers"
          }.`
        );
      }

      // 4. Greedy Hearts (Greed, Cost 1, <=3" Weregild-qualifying models excl. self, up to 6 markers incl. infection)
      if (spellId === "up_greedyhearts") {
        const eligibleDonors = collectGreedyHeartsEligibleDonors(draft, ruleset, caster.id);
        if (eligibleDonors.length === 0) {
          return fail(
            'Greedy Hearts: no eligible model within 3.0" meets the Weregild Threshold with transferable markers.'
          );
        }
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Greedy Hearts.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        let rem = 6;
        const transferred: Record<"blood" | "blessing" | "sin" | "infection", number> = {
          blood: 0,
          blessing: 0,
          sin: 0,
          infection: 0,
        };
        const donorMap = new Map(eligibleDonors.map((d) => [d.unitId, d]));
        const takenByKey = new Map<string, number>();

        if (cleanPacket.markerRemovals && cleanPacket.markerRemovals.length > 0) {
          for (const r of cleanPacket.markerRemovals) {
            if (rem <= 0) break;
            const d = donorMap.get(r.unitId);
            if (!d || r.amount <= 0) continue;
            const k = `${r.unitId}:${r.markerId}`;
            const already = takenByKey.get(k) ?? 0;
            const avail = Math.max(0, d.available[r.markerId] - already);
            const take = Math.min(rem, avail, Math.round(r.amount));
            if (take > 0) {
              adjustMarker(draft, ruleset, r.unitId, r.markerId, -take);
              adjustMarker(draft, ruleset, caster.id, r.markerId, take);
              takenByKey.set(k, already + take);
              transferred[r.markerId] += take;
              rem -= take;
            }
          }
        } else {
          // Smart default: pull Blessings & Sin first, then Infection & Blood (up to 6 total)
          for (const mk of ["blessing", "sin", "infection", "blood"] as const) {
            for (const d of eligibleDonors) {
              if (rem <= 0) break;
              const take = Math.min(rem, d.available[mk]);
              if (take > 0) {
                adjustMarker(draft, ruleset, d.unitId, mk, -take);
                adjustMarker(draft, ruleset, caster.id, mk, take);
                transferred[mk] += take;
                rem -= take;
              }
            }
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        const parts = (["blessing", "sin", "infection", "blood"] as const)
          .filter((k) => transferred[k] > 0)
          .map((k) => `${transferred[k]} ${k}`);
        return succeed(
          `[${caster.code}] cast Greedy Hearts → seized ${
            parts.length > 0 ? parts.join(", ") : "0 markers"
          } within 3.0".`
        );
      }

      // 5. Call of the Flesh (Lust, Cost 2 -> immediately end caster Activation & compel next opponent Activation)
      if (spellId === "up_calloftheflesh") {
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Call of the Flesh.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        draft.forcedFirstMoveCompulsion = {
          targetSide: oppositeSide(caster.side),
          towardsUnitId: caster.id,
          forbidAttackUnitId: caster.id,
          turn: draft.turn,
          label: `Call of the Flesh ([${caster.code}])`,
        };
        finishActiveActivation(draft, ruleset, descriptor, caster.side, {
          endingUnitId: caster.id,
        });
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `[${caster.code}] cast Call of the Flesh — Activation ended; opponent's next Activation must Move/Charge/Retreat toward [${caster.code}] and cannot attack [${caster.code}] this Turn.`
        );
      }

      // 6. Uncaring Gluttony (Gluttony, Cost 2 -> disable 1 strict `Equipment` on 1 unactivated enemy)
      if (spellId === "up_uncaringgluttony") {
        const targets = listUncaringGluttonyTargets(draft, ruleset, caster.id);
        const tid = cleanPacket.targetUnitId ?? "";
        const target = targets.find((t) => t.unitId === tid);
        if (!target) {
          return fail(
            "Uncaring Gluttony requires an unactivated enemy model carrying an eligible piece of Equipment."
          );
        }
        const rawEqId = (cleanPacket.targetEquipmentId ?? "").trim().toLowerCase();
        const eqMatch = rawEqId
          ? target.eligibleEquipment.find((e) => e.id === rawEqId)
          : target.eligibleEquipment[0];
        if (!eqMatch) {
          return fail(
            `Equipment "${cleanPacket.targetEquipmentId ?? ""}" is not eligible for Uncaring Gluttony (must be active Battlekit Type: Equipment).`
          );
        }
        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Uncaring Gluttony.");
        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const tu = draft.units[target.unitId]!;
        const disabled = new Set(tu.disabledEquipmentIds ?? []);
        disabled.add(eqMatch.id);
        tu.disabledEquipmentIds = [...disabled];
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `[${caster.code}] cast Uncaring Gluttony on [${target.code}] — chewed & disabled ${eqMatch.name} for the rest of the match!`
        );
      }

      // 7. Goetic Portal (Goetic Warlock, Cost 2 -> 6.0" center-to-center teleport + optional <=32mm enemy abduction incl. ledge drop)
      if (spellId === "up_goeticportal") {
        if (!cleanPacket.destPos) {
          return fail("Goetic Portal requires a destination within 6.0\" center-to-center.");
        }
        const portalCheck = validateGoeticPortalWarlockDestination({
          state: draft,
          ruleset,
          warlockId: caster.id,
          candidatePos: cleanPacket.destPos,
          explicitZ: cleanPacket.destPos.z,
        });
        if (!portalCheck.valid) {
          return fail(portalCheck.reason ?? "Illegal Goetic Portal destination.");
        }

        // Snapshot eligible <=32mm enemies within 1.0" of Warlock's ORIGINAL position before moving
        const abductableBefore = listGoeticPortalAbductableEnemies(
          draft,
          ruleset,
          caster.id
        );
        const requestedAbductId = cleanPacket.abductUnitId ?? null;
        if (
          requestedAbductId &&
          !abductableBefore.some((a) => a.unitId === requestedAbductId)
        ) {
          return fail(
            'Abducted enemy must be a live ≤32mm enemy model within 1.0" of the Warlock\'s starting position.'
          );
        }
        if (requestedAbductId && cleanPacket.abductDestPos) {
          const preCheck = validateGoeticPortalAbducteeDestination({
            state: draft,
            ruleset,
            warlockId: caster.id,
            warlockNewPos: portalCheck.destPos,
            abductUnitId: requestedAbductId,
            candidatePos: cleanPacket.abductDestPos,
          });
          if (!preCheck.valid) {
            return fail(
              preCheck.reason ??
                'Illegal Goetic Portal abduction destination (must be within 1.0" of the Warlock).'
            );
          }
        }

        const spend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: caster.id,
          spellId,
          donorDeductions: cleanPacket.sinDeductions,
        });
        if (!spend.ok) return fail(spend.reason ?? "Insufficient fuel for Goetic Portal.");

        closePartnerInProgressMovementOnDraft(draft);
        closeInProgressMovementActions(act, "cast_spell");
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }

        // Move Warlock FIRST (0 Free Strikes)
        casterU.x = portalCheck.destPos.x;
        casterU.y = portalCheck.destPos.y;
        casterU.z = portalCheck.destPos.z;
        casterU.flags = stripStealthFlags(
          casterU.flags.filter((f) => f !== "dug_in" && f !== "fortified")
        );
        for (const m of draft.scenarioMarkers) {
          if (m.carriedByUnitId === caster.id) {
            m.x = casterU.x;
            m.y = casterU.y;
            m.z = casterU.z;
          }
        }

        let abductSummary = "";
        if (requestedAbductId) {
          const abductProf = findProfile(draft, requestedAbductId)!;
          const abductU = draft.units[requestedAbductId]!;
          const abductCheck = cleanPacket.abductDestPos
            ? validateGoeticPortalAbducteeDestination({
                state: draft,
                ruleset,
                warlockId: caster.id,
                warlockNewPos: portalCheck.destPos,
                abductUnitId: requestedAbductId,
                candidatePos: cleanPacket.abductDestPos,
              })
            : findBestGoeticPortalAbductPlacement({
                state: draft,
                ruleset,
                warlockId: caster.id,
                warlockNewPos: portalCheck.destPos,
                abductUnitId: requestedAbductId,
                preferLedgeDrop: true,
              });

          if (!abductCheck || !abductCheck.valid) {
            // Per Mercenaries p. 13: if no legal placement within 1" exists, enemy stays at original location
            abductSummary = ` — [${abductProf.code}] stayed at original location (no legal ≤1" drop spot).`;
          } else {
            const prevAbduct = { x: abductU.x, y: abductU.y, z: abductU.z };
            abductU.x = abductCheck.finalLandingPos.x;
            abductU.y = abductCheck.finalLandingPos.y;
            abductU.z = abductCheck.finalLandingPos.z;
            abductU.flags = stripStealthFlags(
              abductU.flags.filter((f) => f !== "dug_in" && f !== "fortified")
            );
            for (const m of draft.scenarioMarkers) {
              if (m.carriedByUnitId === requestedAbductId) {
                m.x = abductU.x;
                m.y = abductU.y;
                m.z = abductU.z;
              }
            }
            if (abductCheck.triggersFallInjury) {
              const fallRes = executeV1FallingInjury(
                draft,
                ruleset,
                requestedAbductId,
                {
                  dropInches: abductCheck.dropInches,
                  fallLandingPos: {
                    x: abductCheck.finalLandingPos.x,
                    y: abductCheck.finalLandingPos.y,
                  },
                  fallLandingZ: abductCheck.finalLandingPos.z,
                },
                {
                  manualInjuryDice: cleanPacket.manualFallInjuryDice ?? null,
                  rng: nextDeterministicMatchRng(draft, `portal_fall_${requestedAbductId}`),
                }
              );
              if (fallRes) {
                if (fallRes.rollLogEntries.length > 0) {
                  draft.rollLog = [...fallRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
                }
                const fallOutcome = fallRes.injuryResult?.finalOutcome ?? "NO_EFFECT";
                const obcDedup = `portal_fall_obc:${draft.turn}:${requestedAbductId}:${draft.rngCursor ?? 0}`;
                const obcCheck = canOfferOracleBeastCloakInterrupt(
                  draft,
                  ruleset,
                  requestedAbductId,
                  fallOutcome,
                  obcDedup
                );
                if (obcCheck.canOffer) {
                  pushInterruptFrame(
                    draft,
                    buildOracleBeastCloakInterruptFrame({
                      frameId: makeReactionId(draft, "int_obc_fall"),
                      dedupKey: obcDedup,
                      defenderProfile: abductProf,
                      injurySummaryLabel:
                        fallRes.injuryResult?.outcomeLabel ?? `Fall (${abductCheck.dropInches.toFixed(1)}")`,
                      freeByBrandOfMoloch: obcCheck.freeByBrandOfMoloch,
                      fuelKind: obcCheck.fuelKind,
                      payload: {
                        heldDelta: {
                          unitId: requestedAbductId,
                          markerDeltas: fallRes.markerDeltas,
                          addFlags: fallRes.addFlags,
                          removeFlags: fallRes.removeFlags,
                        },
                        riderBloodGenerated: 0,
                        incomingBlood: Math.max(0, fallRes.markerDeltas.blood ?? 0),
                        targetIsDemonic: unitIsDemonic(abductProf, ruleset.catalog),
                        attackerId: caster.id,
                        weaponLabel: "Goetic Portal Fall",
                      },
                    })
                  );
                } else {
                  applySingleUnitDelta(
                    draft,
                    ruleset,
                    {
                      unitId: requestedAbductId,
                      markerDeltas: fallRes.markerDeltas,
                      addFlags: fallRes.addFlags,
                      removeFlags: fallRes.removeFlags,
                    },
                    caster.id
                  );
                  if (
                    fallRes.addFlags.includes("down") &&
                    !fallRes.addFlags.includes("ooa")
                  ) {
                    const tptfDedup = `portal_fall_tptf:${draft.turn}:${requestedAbductId}:${draft.rngCursor ?? 0}`;
                    const tptfCheck = canOfferTooProudToFallInterrupt(
                      draft,
                      ruleset,
                      requestedAbductId,
                      tptfDedup
                    );
                    if (tptfCheck.canOffer) {
                      pushInterruptFrame(
                        draft,
                        buildTooProudToFallInterruptFrame({
                          frameId: makeReactionId(draft, "int_tptf_fall"),
                          dedupKey: tptfDedup,
                          defenderProfile: abductProf,
                          sourceLabel: `Goetic Portal Fall (${abductCheck.dropInches.toFixed(1)}")`,
                          freeByBrandOfMoloch: tptfCheck.freeByBrandOfMoloch,
                          fuelKind: tptfCheck.fuelKind,
                          payload: { endActivationIfDown: false },
                        })
                      );
                    }
                  }
                }
                abductSummary = ` & abducted [${abductProf.code}] off ledge (${abductCheck.dropInches.toFixed(
                  1
                )}" drop → ${fallRes.injuryResult?.outcomeLabel ?? "Down"})!`;
              } else {
                abductSummary = ` & abducted [${abductProf.code}] (${abductCheck.dropInches.toFixed(1)}" drop).`;
              }
            } else {
              abductSummary = ` & abducted [${abductProf.code}] within 1.0".`;
            }
            runForcedDisplacementPostHooks({
              draft,
              ruleset,
              movedUnitId: requestedAbductId,
              causedByUnitId: caster.id,
              prevPose: prevAbduct,
            });
          }
        }

        clearBrokenStealthFlagsOnDraft(draft, ruleset, {
          movedUnitIds: requestedAbductId ? [caster.id, requestedAbductId] : [caster.id],
        });
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `🌀 [${caster.code}] cast Goetic Portal (${portalCheck.centerDistanceInches.toFixed(1)}")${abductSummary}`
        );
      }

      return fail(`Unsupported Goetic Spell "${spellId}".`);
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
      const requiresM8B3bCombatInterrupt =
        (action.isNaamahriteScourge &&
          cleanPacket.toggles?.naamahriteOpponentIgnoreArmour === undefined) ||
        (action.isRangedAttack &&
          action.parsed.blastRadiusInches > 0 &&
          (["south", "north"] as const).some((s) =>
            draft.rosters[s].profiles.some((rp) => {
              const ru = draft.units[rp.id];
              return (
                ru &&
                !isUnitNonBlocking(ru, ruleset.statusFlags) &&
                unitHasActivePetalsOfBloodRoses(rp, ru, ruleset.catalog)
              );
            })
          ));
      if (
        cleanPacket.multiStep === true ||
        botAttackingHuman ||
        requiresM8B3bCombatInterrupt
      ) {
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

      // M8B.3a: Defensive `Blessing of the Serpent Moon` on `interruptStack` (covers single target & BLAST targets)
      if (
        !action.isCharmOfAcedia &&
        !action.isRainingBlood &&
        !action.isDispassionateGaze &&
        !action.isNecroticGaze &&
        action.actionMode !== "torture"
      ) {
        const prev = buildCombatPreviewContext({
          state: draft,
          ruleset,
          attackerId: attackerProf.id,
          action,
          targetUnitId: cleanPacket.targetUnitId,
          targetPoint: cleanPacket.targetPoint,
          toggles: cleanPacket.toggles as CombatAttackToggles | undefined,
        });
        if (cleanPacket.targetUnitId && !prev?.legality.legal) {
          return fail(prev?.legality.reason ?? "Illegal attack target.");
        }
        const candidateDefIds: string[] = [];
        if (cleanPacket.targetUnitId) candidateDefIds.push(cleanPacket.targetUnitId);
        for (const af of prev?.affectedTargets ?? []) {
          if (!candidateDefIds.includes(af.unitId)) candidateDefIds.push(af.unitId);
        }
        for (const defId of candidateDefIds) {
          const tp = findProfile(draft, defId);
          if (!tp || tp.side === attackerProf.side) continue;
          const smDedup = `serpent_moon:${draft.turn}:${attackerProf.id}:${action.actionKey}:${tp.id}:${draft.rngCursor ?? 0}`;
          const smCheck = canOfferSerpentMoonInterrupt(draft, ruleset, tp.id, smDedup);
          if (smCheck.canOffer && smCheck.maxAffordableSin >= 2) {
            pushInterruptFrame(
              draft,
              buildSerpentMoonInterruptFrame({
                state: draft,
                ruleset,
                frameId: makeReactionId(draft, "int_sm"),
                dedupKey: smDedup,
                defenderProfile: tp,
                sourceLabel: `${action.shortLabel} from [${attackerProf.code}]`,
                maxAffordableSin: smCheck.maxAffordableSin as 2 | 4 | 6,
                freeByBrandOfMoloch: smCheck.freeByBrandOfMoloch,
                fuelKind: smCheck.fuelKind,
                payload: {
                  deferredPacket: cleanPacket,
                  defenderId: tp.id,
                },
              })
            );
            return succeed(
              `[${attackerProf.code}] declared ${action.shortLabel} — awaiting Blessing of the Serpent Moon from [${tp.code}].`
            );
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
      if (!act.refereeOverride) {
        const spEcon = evaluateActivationEconomy(draft, ruleset, p.id);
        if (spEcon && spEcon.compulsoryChargeTargetIds.length > 0) {
          return fail(
            spEcon.compulsoryChargeReason ??
              "Must declare compulsory Charge as first ACTION."
          );
        }
      }
      const actionId = cleanPacket.actionId;
      const isMockingMimic = Boolean(cleanPacket.mockingReflectionMimic);
      const usedKey = isMockingMimic
        ? "special_action:mocking_reflection"
        : `special_action:${actionId}`;
      if (!isMockingMimic && act.appliedTriggers.includes(usedKey)) {
        return fail(`Special action "${actionId}" already taken this Activation.`);
      }
      if (isMockingMimic) {
        const copyableList = listMockingReflectionCopyableActions(draft, ruleset, p.id);
        if (
          !unitHasPyriteMirrorPavise(p, ruleset.catalog) ||
          !copyableList.some(
            (c) => c.kind === "special_action" && c.actionId === actionId
          )
        ) {
          return fail(
            `Mocking Reflection cannot copy "${actionId}" (must be an adjacent enemy's non-Battlekit Entry or Skill ACTION).`
          );
        }
      }
      if (actionId !== "holy_diesel_boost") {
        closeInProgressMovementActions(act, "special_action");
      }

      // M8B.3a: `Brand of Moloch` — `Infanticide ACTION` (Envy, Court p. 31)
      if (actionId === "infanticide") {
        const eligibleWretched = findEligibleInfanticideWretchedTargets(draft, ruleset, p.id);
        if (eligibleWretched.length === 0) {
          return fail(
            'Infanticide ACTION requires an ELITE bearer of Brand of Moloch within 1.0" of a friendly Wretched of the Court.'
          );
        }
        const chosenW = cleanPacket.targetUnitId
          ? eligibleWretched.find((w) => w.unitId === cleanPacket.targetUnitId)
          : eligibleWretched[0];
        if (!chosenW) {
          return fail('Selected model is not a friendly Wretched of the Court within 1.0".');
        }
        const wu = draft.units[chosenW.unitId]!;
        if (findStowedUnitInCarrier(draft, chosenW.unitId)) {
          ejectStowedUnitFromCarrier({
            draft,
            ruleset,
            carrierId: chosenW.unitId,
            mode: "forced_ooa",
            rng: nextDeterministicMatchRng(draft, `sin_eater_inf_eject_${chosenW.unitId}`),
          });
        }
        if (!wu.flags.includes("ooa")) wu.flags.push("ooa");
        wu.flags = wu.flags.filter((f) => f !== "down");
        act.appliedTriggers.push(usedKey);
        if (!act.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER)) {
          act.appliedTriggers.push(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER);
        }
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
        spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, chosenW.unitId);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          `🔥 [${p.code}] took Infanticide ACTION (sacrificed [${chosenW.code}] → OoA) — next Goetic Spell this Activation is FREE at MAX cost!`
        );
      }

      // M8B.3b: Sin Eater `Purge ACTION` (Mercenaries p. 14)
      if (actionId === "purge") {
        if (!unitIsSinEater(p, ruleset.catalog) && !findStowedUnitInCarrier(draft, p.id)) {
          return fail(`[${p.code}] cannot take Purge ACTION.`);
        }
        const stowed = findStowedUnitInCarrier(draft, p.id);
        if (!stowed) {
          return fail(`[${p.code}] does not currently hold a devoured model.`);
        }
        const ej = ejectStowedUnitFromCarrier({
          draft,
          ruleset,
          carrierId: p.id,
          mode: "purge",
          preferredPoint: cleanPacket.targetPoint ?? null,
          preferLedgeDrop: Boolean(cleanPacket.preferLedgeDrop),
          manualFallInjuryDice: cleanPacket.manualFallInjuryDice ?? null,
          rng: nextDeterministicMatchRng(draft, `purge_${p.id}_${stowed.unitId}`),
        });
        if (!ej.ok) {
          return fail(
            ej.reason ??
              `No legal placement within 1.0" — [${stowed.profile.code}] remains inside [${p.code}].`
          );
        }
        if (ej.fallRollLogEntries.length > 0) {
          draft.rollLog = [...ej.fallRollLogEntries, ...draft.rollLog].slice(0, 30);
        }
        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          `🤮 [${p.code}] Purged [${stowed.profile.code}] Down within 1.0"${
            ej.dropInches >= ruleset.movement.fallMinDropInches - 1e-4
              ? ` (Fell ${ej.dropInches.toFixed(1)}"!)`
              : ""
          }.`
        );
      }

      // M8B.3b: Sin Eater `Devour the Guilty ACTION` (Mercenaries p. 14)
      if (actionId === "devour_the_guilty") {
        if (!unitHasDevourTheGuiltyAction(p, ruleset.catalog)) {
          return fail(`[${p.code}] cannot take Devour the Guilty ACTION.`);
        }
        const targetId = cleanPacket.targetUnitId;
        if (!targetId) return fail("Select a target model (≤40mm within 1.0\") for Devour the Guilty.");
        const tp = findProfile(draft, targetId);
        const tu = draft.units[targetId];
        if (!tp || !tu) return fail("Devour target not found.");
        const check = canSinEaterDevourTarget({
          state: draft,
          ruleset,
          sinEaterProfile: p,
          sinEaterState: u,
          targetProfile: tp,
          targetState: tu,
          appliedTriggers: act.appliedTriggers,
        });
        if (!check.ok) return fail(check.reason ?? "Illegal Devour the Guilty target.");

        const isFriendly = check.isFriendly;
        const baseMod = isFriendly ? 1 : 0;
        const downPen = u.flags.includes("down") ? -1 : 0;
        const shellPen = u.flags.includes("shell_shocked") ? -1 : 0;
        const hymnsPen = findOpposingUnholyHymnsBearer(draft, ruleset, p.id) ? -1 : 0;
        let bhBonus = 0;
        if (cleanPacket.useBlackHeart) {
          const bhSpend = spendGoeticSpellCost({
            draft,
            ruleset,
            casterId: p.id,
            spellId: "up_goetic_greed_blackheart",
            donorDeductions: cleanPacket.blackHeartSinDeductions,
          });
          if (!bhSpend.ok) return fail(bhSpend.reason ?? "Cannot pay Black Heart.");
          bhBonus = 1;
        }
        const blessSpend = Math.max(
          0,
          Math.min(u.markers.blessing ?? 0, Math.round(cleanPacket.attackerBlessingSpent ?? 0))
        );
        if (blessSpend > 0) adjustMarker(draft, ruleset, p.id, "blessing", -blessSpend);
        const oppPools = getOpponentSpendableSuccessRollPools({
          state: draft,
          profile: p,
          uState: u,
          catalog: ruleset.catalog,
          isMeleeAttack: false,
        });
        const oppSpent = resolveOpponentSuccessRollMarkerSpend({
          pools: oppPools,
          requestedBlood: cleanPacket.attackerBloodSpentByOpponent ?? 0,
          requestedInfection: cleanPacket.attackerInfectionSpentByOpponent ?? 0,
        });
        if (oppSpent.bloodSpent > 0) adjustMarker(draft, ruleset, p.id, "blood", -oppSpent.bloodSpent);
        if (oppSpent.infectionSpent > 0) adjustMarker(draft, ruleset, p.id, "infection", -oppSpent.infectionSpent);

        const totalMod =
          baseMod +
          downPen +
          shellPen +
          hymnsPen +
          bhBonus +
          blessSpend -
          oppSpent.bloodSpent -
          oppSpent.infectionSpent +
          Math.round(cleanPacket.manualActionDiceMod ?? 0);

        const isRisky =
          (!isFriendly || Boolean(findOpposingLanxCiborumBearer(draft, ruleset, p.id))) &&
          !isActiveJointActivationNonRisky(draft, p.id);

        const autoPassByCharm = Boolean(act.charmOfAcediaPending);
        if (autoPassByCharm) act.charmOfAcediaPending = false;
        const usedSilver =
          !autoPassByCharm &&
          Boolean(cleanPacket.usePieceOfSilver) &&
          consumeSilverDieForSide(draft, ruleset, p.side);

        let passed = autoPassByCharm;
        let rollSummary = "Auto-Success (Charm of Acedia)";
        if (!autoPassByCharm) {
          const baseRng = nextDeterministicMatchRng(draft, `devour_${p.id}_${tp.id}`);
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
          const rollEntry = rollDicePool({
            rulesetDice: ruleset.dice,
            mode: "action",
            diceMod: totalMod,
            fixedDieValues: usedSilver ? [6] : undefined,
            turn: draft.turn,
            actorLabel: `[${p.code}] Devour the Guilty → [${tp.code}]${isFriendly ? " (Ally +1D)" : " (Risky)"}`,
            rng: effRng,
          });
          draft.rollLog = [rollEntry, ...draft.rollLog].slice(0, 30);
          passed = rollEntry.outcome !== "FAIL";
          rollSummary = `${rollEntry.outcomeLabel} (${rollEntry.total})`;
        }

        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }

        if (!passed) {
          if (isRisky && !unitHasSupremePontiffsCrucifix(p, ruleset.catalog)) {
            const talisman = canOfferTalismanActivationSave(draft, ruleset, p, u);
            if (talisman && cleanPacket.useUnholyTrinketOnFail) {
              if (!u.flags.includes(talisman.spentFlag)) u.flags.push(talisman.spentFlag);
              return succeed(
                `🦷 [${p.code}] failed Devour the Guilty (${rollSummary}) — ${talisman.label} saved Activation!`
              );
            }
            if (talisman) {
              pushInterruptFrame(
                draft,
                buildTalismanInterruptFrame({
                  frameId: makeReactionId(draft, "int_tal_devour"),
                  dedupKey: `talisman_devour:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
                  actorProfile: p,
                  talisman,
                  failedRollLabel: "Devour the Guilty",
                  payload: { actorSide: p.side },
                })
              );
              return succeed(
                `🦷 [${p.code}] failed Devour the Guilty (${rollSummary}) — ${talisman.label} available!`
              );
            }
            finishActiveActivation(draft, ruleset, descriptor, p.side, { endingUnitId: p.id });
            return succeed(
              `🦷 [${p.code}] failed Risky Devour the Guilty (${rollSummary}) — Activation ends!`
            );
          }
          return succeed(`🦷 [${p.code}] failed Devour the Guilty (${rollSummary}).`);
        }

        // Success (7+): drop carried scenario items/samples at victim's coordinates, clear forced/joint focus, stow off-board
        for (const m of draft.scenarioMarkers) {
          if (m.carriedByUnitId === tp.id) {
            m.carriedByUnitId = null;
            m.x = tu.x;
            m.y = tu.y;
            m.z = tu.z;
          }
        }
        if (isFromBelowMatch(draft)) {
          dropCarriedIchorSamplesForUnit(draft, tp.id);
        }
        if (draft.forcedNextActivation?.unitId === tp.id) {
          delete draft.forcedNextActivation;
        }
        if (draft.jointActivation?.unitIds.includes(tp.id)) {
          if (!draft.jointActivation.endedUnitIds.includes(tp.id)) {
            draft.jointActivation.endedUnitIds.push(tp.id);
          }
        }
        tu.stowedInUnitId = p.id;
        tu.flags = tu.flags.filter((f) => f !== "dug_in");

        let digestedNow = false;
        if ((tu.markers.blood ?? 0) >= 6) {
          // Immediately die at 6 Blood Markers (bypassing TOUGH/GOLEM)
          delete tu.stowedInUnitId;
          tu.flags = tu.flags.filter((f) => f !== "down");
          if (!tu.flags.includes("ooa")) tu.flags.push("ooa");
          syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
          spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, tp.id);
          digestedNow = true;
        }

        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          digestedNow
            ? `🦷 [${p.code}] Devoured [${tp.code}] (${rollSummary}) — already at 6 Blood → immediately Out of Action!`
            : `🦷 [${p.code}] Devoured [${tp.code}] (${rollSummary}) — stowed inside Sin Eater!`
        );
      }

      // M8B.3b: Lust `Astrágaloi` — `Tempt Fate ACTION` (Court p. 27, once/game, enemy ≤6")
      if (actionId === "tempt_fate") {
        if (!unitHasActiveAstragaloi(p, u, ruleset.catalog)) {
          return fail(`[${p.code}] does not have an unspent active Astrágaloi.`);
        }
        const targetId = cleanPacket.targetUnitId;
        if (!targetId) return fail('Select an enemy model within 6.0" for Tempt Fate.');
        const tp = findProfile(draft, targetId);
        const tu = draft.units[targetId];
        if (!tp || !tu || tp.side === p.side || isUnitNonBlocking(tu, ruleset.statusFlags)) {
          return fail("Selected model is not a live enemy.");
        }
        const g2 = measureBaseEdgeGap2D(
          { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
          { center: { x: tu.x, y: tu.y }, rot: tu.rot, base: tp.base }
        ).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, u.z, tu.z);
        if (g3 > 6.0 + 1e-3 && !act.refereeOverride) {
          return fail(`[${tp.code}] is ${g3.toFixed(2)}" away (max 6.0" for Tempt Fate).`);
        }
        if (!u.flags.includes("astragaloi_spent")) u.flags.push("astragaloi_spent");
        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        pushInterruptFrame(
          draft,
          buildAstragaloiBetInterruptFrame({
            frameId: makeReactionId(draft, "int_astr"),
            dedupKey: `astragaloi_bet:${draft.turn}:${p.id}:${tp.id}:${draft.rngCursor ?? 0}`,
            actorProfile: p,
            targetProfile: tp,
          })
        );
        return succeed(
          `🎲 [${p.code}] used Astrágaloi (Tempt Fate) on [${tp.code}] — awaiting opponent's 2D6 bet (<7 / =7 / >7)!`
        );
      }

      // M8B.3b: Wrath `Spear of Apollyon` — `Rend the World ACTION` (Court p. 38, replaces Fight)
      if (actionId === "rend_the_world") {
        if (!unitHasSpearOfApollyon(p, ruleset.catalog)) {
          return fail(`[${p.code}] does not carry Spear of Apollyon.`);
        }
        if (act.fightUsed && !act.refereeOverride) {
          return fail("Rend the World replaces Fight ACTION (Fight already used this Activation).");
        }
        const targetPt =
          cleanPacket.targetPoint ??
          (cleanPacket.targetUnitId && draft.units[cleanPacket.targetUnitId]
            ? {
                x: draft.units[cleanPacket.targetUnitId]!.x,
                y: draft.units[cleanPacket.targetUnitId]!.y,
                z: draft.units[cleanPacket.targetUnitId]!.z,
              }
            : null);
        if (!targetPt) {
          return fail('Choose a visible point within 12.0" for Rend the World.');
        }
        const lineEval = evaluateRendTheWorldLine({
          state: draft,
          ruleset,
          actorId: p.id,
          targetPoint: targetPt,
        });
        if (!lineEval.ok) {
          return fail(lineEval.reason ?? "Illegal Rend the World line.");
        }
        const requestedSin = Math.max(
          1,
          Math.round(
            cleanPacket.sinDeductions && cleanPacket.sinDeductions.length > 0
              ? cleanPacket.sinDeductions.reduce((s, d) => s + Math.max(0, Math.round(d.amount)), 0)
              : cleanPacket.sinCount ?? Math.min(lineEval.touchedModels.length, 2)
          )
        );
        const fuelSpend = spendGoeticSpellCost({
          draft,
          ruleset,
          casterId: p.id,
          spellId: "eq_spearofapollyon",
          customCostOverride: requestedSin,
          donorDeductions: cleanPacket.sinDeductions,
          skipRecordSpellCast: true,
        });
        if (!fuelSpend.ok) {
          return fail(fuelSpend.reason ?? `Requires ${requestedSin} friendly SIN MARKER(s).`);
        }
        act.fightUsed = true;
        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const rng = nextDeterministicMatchRng(draft, `rend_world_${p.id}`);
        const rolledDice: number[] = [];
        for (let i = 0; i < fuelSpend.costPaid; i++) {
          const mVal = cleanPacket.manualActionDice?.[i];
          rolledDice.push(
            typeof mVal === "number" && Number.isFinite(mVal)
              ? Math.max(1, Math.min(6, Math.round(mVal)))
              : rollD6WithRng(rng)
          );
        }
        draft.rollLog = [
          {
            id: makeReactionId(draft, "roll_rend"),
            timestamp: Date.now(),
            turn: draft.turn,
            mode: "action" as const,
            actorLabel: `[${p.code}] Rend the World (${rolledDice.length}D6 · ${lineEval.touchedModels.length} touched)`,
            diceMod: 0,
            armourMod: 0,
            flatMod: 0,
            allDice: rolledDice.map((v) => ({ value: v, kept: true })),
            keptSum: rolledDice.reduce((a, b) => a + b, 0),
            total: rolledDice.reduce((a, b) => a + b, 0),
            outcome: "SUCCESS" as const,
            outcomeLabel: `[${rolledDice.join(", ")}]`,
          },
          ...draft.rollLog,
        ].slice(0, 30);

        const pairCount = Math.min(rolledDice.length, lineEval.touchedModels.length);
        const optimal = buildOptimalRendTheWorldPairings(
          p.id,
          lineEval.touchedModels,
          rolledDice
        );

        const applyRendPairings = (
          pairings: ReadonlyArray<{ unitId: string; dieIndex: number; dieValue: number }>
        ): string => {
          const parts: string[] = [];
          for (const pr of pairings) {
            const tp = findProfile(draft, pr.unitId);
            const tu = draft.units[pr.unitId];
            if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
            if (
              !unitHasEireBerserker(tp, ruleset.catalog) &&
              !unitHasPilgrimBloodMarkerImmunity(tp, ruleset.catalog)
            ) {
              adjustMarker(draft, ruleset, pr.unitId, "blood", pr.dieValue);
            }
            parts.push(`[${tp.code}] +${pr.dieValue} Blood`);
          }
          return parts.join(", ");
        };

        if (cleanPacket.dicePairings && cleanPacket.dicePairings.length > 0) {
          if (cleanPacket.dicePairings.length !== pairCount) {
            return fail(`Must assign exactly ${pairCount} die pairing(s).`);
          }
          const touchedSet = new Set(lineEval.touchedModels.map((m) => m.unitId));
          const usedUnits = new Set<string>();
          const usedDice = new Set<number>();
          const resolved: Array<{ unitId: string; dieIndex: number; dieValue: number }> = [];
          for (const dp of cleanPacket.dicePairings) {
            if (!touchedSet.has(dp.unitId) || usedUnits.has(dp.unitId)) {
              return fail(`Invalid or duplicate touched model "${dp.unitId}" in Rend the World pairing.`);
            }
            if (
              dp.dieIndex < 0 ||
              dp.dieIndex >= rolledDice.length ||
              usedDice.has(dp.dieIndex)
            ) {
              return fail(`Invalid or duplicate die index ${dp.dieIndex}.`);
            }
            usedUnits.add(dp.unitId);
            usedDice.add(dp.dieIndex);
            resolved.push({
              unitId: dp.unitId,
              dieIndex: dp.dieIndex,
              dieValue: rolledDice[dp.dieIndex]!,
            });
          }
          if (!usedUnits.has(p.id)) {
            return fail(
              `Rend the World requires pairing at least 1 rolled D6 with the attacking wielder [${p.code}].`
            );
          }
          const summary = applyRendPairings(resolved);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `⚡ [${p.code}] Rend the World (${fuelSpend.costPaid} Sin → [${rolledDice.join(", ")}]): ${summary}.`
          );
        }

        const allDiceIdentical = rolledDice.every((d) => d === rolledDice[0]);
        const isBotSide = resolveSideController(draft, p.side) === "bot";
        if (pairCount <= 1 || allDiceIdentical || isBotSide) {
          const summary = applyRendPairings(optimal);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `⚡ [${p.code}] Rend the World (${fuelSpend.costPaid} Sin → [${rolledDice.join(", ")}]): ${summary}.`
          );
        }

        pushInterruptFrame(
          draft,
          buildRendTheWorldPairInterruptFrame({
            frameId: makeReactionId(draft, "int_rend"),
            dedupKey: `rend_the_world:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
            actorProfile: p,
            rolledDice,
            touchedModels: lineEval.touchedModels,
            optimalPairings: optimal,
            payload: {},
          })
        );
        return succeed(
          `⚡ [${p.code}] Rend the World rolled [${rolledDice.join(", ")}] — confirm die assignment across ${lineEval.touchedModels.length} touched model(s).`
        );
      }

      // M8B.2: Court Envy `Pyrite Mirror Pavise` — `Mocking Reflection ACTION` (Court p. 31)
      if (actionId === "mocking_reflection") {
        if (!unitHasPyriteMirrorPavise(p, ruleset.catalog)) {
          return fail(`[${p.code}] does not carry a Pyrite Mirror Pavise.`);
        }
        const copyable = listMockingReflectionCopyableActions(draft, ruleset, p.id);
        if (copyable.length === 0) {
          return fail(
            'No enemy within ≤1" has a copyable Warband Entry, Goetic Power, or Skill ACTION (Battlekit excluded).'
          );
        }
        const requestedKey = cleanPacket.copiedActionKey;
        const chosen = requestedKey
          ? copyable.find(
              (c) => c.copyKey === requestedKey || c.actionId === requestedKey
            )
          : copyable.length === 1
          ? copyable[0]
          : null;

        if (!chosen) {
          // Push interactive picker interrupt frame for human controller
          const frameId = makeReactionId(draft, "int_mock");
          pushInterruptFrame(draft, {
            frameId,
            kind: "command_action",
            controllerSide: p.side,
            sourceUnitId: p.id,
            actorUnitId: p.id,
            dedupKey: `mocking_reflection:${draft.turn}:${p.id}:${draft.rngCursor ?? 0}`,
            title: `Mocking Reflection — [${p.code}] ${p.name}`,
            summary:
              'Choose 1 Warband Entry, Goetic Power, or Skill ACTION from an adjacent enemy within 1" to execute immediately (Battlekit excluded):',
            options: copyable.map((c) => ({
              id: c.copyKey,
              label: `🪞 ${c.label}`,
              tone: "primary" as const,
              highlightUnitId: c.sourceEnemyId,
            })),
            payload: {
              rule: "mocking_reflection_pick",
              actorUnitId: p.id,
              copyable,
              copiedTargetUnitId: cleanPacket.copiedTargetUnitId ?? null,
            },
          });
          return succeed(
            `🪞 [${p.code}] Mocking Reflection — choose an enemy ACTION to mirror.`
          );
        }

        if (chosen.kind === "special_action") {
          const delegatedRes = applyMatchAction(
            draft,
            {
              ...cleanPacket,
              actionId: chosen.actionId as Extract<
                MatchActionPacket,
                { type: "unit_special_action" }
              >["actionId"],
              targetUnitId: cleanPacket.copiedTargetUnitId ?? cleanPacket.targetUnitId,
              mockingReflectionMimic: true,
              copiedActionKey: undefined,
            },
            ruleset,
            descriptor
          );
          if (!delegatedRes.ok) return fail(delegatedRes.reason);
          return {
            ok: true,
            state: delegatedRes.state,
            awaitingSide: delegatedRes.awaitingSide,
            summary: `🪞 Mocking Reflection (${chosen.label}) • ${delegatedRes.summary}`,
          };
        }

        // Goetic Power spell copy — pay Sin normally!
        const sinNeeded = Math.max(1, chosen.sinCost ?? 1);
        const sinPlan = planDefaultSinDeductions(draft, ruleset, p.side, p.id, sinNeeded);
        if (!sinPlan.canAfford) {
          return fail(
            `Mocking Reflection (${chosen.label}) requires ${sinNeeded} Sin (only ${sinPlan.totalAvailable} available).`
          );
        }
        const spellOpts = extractUnitCombatActions(draft, ruleset, chosen.sourceEnemyId, {
          ignoreActivationLocks: true,
        }).filter((a) => a.actionMode === "spell" && a.sourceId === chosen.actionId);
        const spellAction = spellOpts[0];
        if (!spellAction) {
          return fail(`Copied Goetic Spell "${chosen.label}" cannot be resolved.`);
        }
        const spellTargetId =
          cleanPacket.copiedTargetUnitId ?? cleanPacket.targetUnitId ?? chosen.sourceEnemyId;
        const plan = executeCombatSubAttack({
          state: draft,
          ruleset,
          attackerId: p.id,
          action: spellAction,
          targetUnitId: spellTargetId,
          sinDeductionsOverride: sinPlan.deductions,
          rng: nextDeterministicMatchRng(draft, `mock_spell_${p.id}_${chosen.actionId}`),
        });
        if (!plan.legal) {
          return fail(plan.illegalReason ?? `Copied spell "${chosen.label}" is illegal.`);
        }
        act.appliedTriggers.push("special_action:mocking_reflection");
        commitCombatPlanWithInterrupts({
          draft,
          before: state,
          ruleset,
          descriptor,
          attackerId: p.id,
          action: spellAction,
          plan,
        });
        return succeed(
          `🪞 [${p.code}] Mocking Reflection cast ${chosen.label} (−${sinNeeded} Sin)!`
        );
      }

      // M8B.2: Dirge of the Lost Hegemon `Command Bereaved ACTION` (Black Grail p. 17)
      if (actionId === "command_bereaved") {
        if (!isMockingMimic && !unitHasCommandBereavedAction(draft, ruleset.catalog, p)) {
          return fail(`[${p.code}] cannot take Command Bereaved ACTION.`);
        }
        const turnFlag = `bereaved_commanded_turn_${draft.turn}`;
        const rawCmds = cleanPacket.bereavedCommands ?? [];
        if (rawCmds.length === 0) {
          return fail("Specify at least 1 Bereaved command for Command Bereaved ACTION.");
        }
        // Validate distinct uncommanded friendly Bereaved within 18"
        const seenBereaved = new Set<string>();
        for (const cmd of rawCmds) {
          if (seenBereaved.has(cmd.bereavedUnitId)) {
            return fail("Each Bereaved may receive at most 1 Command per Turn.");
          }
          seenBereaved.add(cmd.bereavedUnitId);
          const bp = findProfile(draft, cmd.bereavedUnitId);
          const bu = draft.units[cmd.bereavedUnitId];
          if (
            !bp ||
            !bu ||
            bp.side !== p.side ||
            isUnitNonBlocking(bu, ruleset.statusFlags) ||
            !unitIsBereaved(bp, ruleset.catalog)
          ) {
            return fail(`Target "${cmd.bereavedUnitId}" is not an alive friendly Bereaved.`);
          }
          if (bu.flags.includes(turnFlag)) {
            return fail(`[${bp.code}] already received a Command this Turn (max 1/Turn).`);
          }
          const g2 = measureBaseEdgeGap2D(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base },
            { center: { x: bu.x, y: bu.y }, rot: bu.rot, base: bp.base }
          ).gap2D;
          if (measureBaseEdgeGap3D(g2, u.z, bu.z) > 18.0 + 1e-4) {
            return fail(`[${bp.code}] is beyond 18" of [${p.code}].`);
          }
        }
        // Remove N enemy Infection Markers
        const oppSide = oppositeSide(p.side);
        let neededInfect = rawCmds.length;
        const donorOrder =
          cleanPacket.infectionDonorUnitIds && cleanPacket.infectionDonorUnitIds.length > 0
            ? cleanPacket.infectionDonorUnitIds
            : draft.rosters[oppSide].profiles.map((ep) => ep.id);
        const totalAvailInfect = donorOrder.reduce((sum, eid) => {
          const eu = draft.units[eid];
          if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return sum;
          return sum + Math.max(0, Math.round(eu.markers.infection ?? 0));
        }, 0);
        if (totalAvailInfect < neededInfect) {
          return fail(
            `Command Bereaved requires ${neededInfect} enemy INFECTION MARKER(s) (only ${totalAvailInfect} available).`
          );
        }
        for (const eid of donorOrder) {
          if (neededInfect <= 0) break;
          const eu = draft.units[eid];
          if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
          const have = Math.max(0, Math.round(eu.markers.infection ?? 0));
          const take = Math.min(have, neededInfect);
          if (take > 0) {
            adjustMarker(draft, ruleset, eid, "infection", -take);
            neededInfect -= take;
          }
        }

        act.appliedTriggers.push(usedKey);
        if (
          !act.appliedTriggers.includes("first_action_charge") &&
          !act.appliedTriggers.includes("first_action_non_charge")
        ) {
          act.appliedTriggers.push("first_action_non_charge");
        }
        const notes: string[] = [];
        for (const cmd of rawCmds) {
          const bp = findProfile(draft, cmd.bereavedUnitId)!;
          const bu = draft.units[cmd.bereavedUnitId]!;
          if (!bu.flags.includes(turnFlag)) bu.flags.push(turnFlag);
          // Out-of-activation Law 1: NEVER mark Bereaved `activated`!
          if (cmd.command === "move" && cmd.moveTo) {
            const prevPos = { x: bu.x, y: bu.y, z: bu.z, rot: bu.rot };
            const ev = evaluateMovePath3D({
              rawPoints: [
                { x: bu.x, y: bu.y },
                { x: cmd.moveTo.x, y: cmd.moveTo.y },
              ],
              startZ: bu.z,
              rot: bu.rot,
              base: bp.base,
              effHeight: getEffectiveSilhouetteHeight(bp, bu, ruleset.statusFlags),
              maxMove: bp.move,
              fly: bp.fly,
              autoSnapZ: true,
              clampToMove: true,
              terrain: draft.terrain,
              movementRules: ruleset.movement,
              blockers: buildActiveBlockers(draft, ruleset, bp.id),
              board: draft.board,
              enemyEngagementBuffer: {
                opposingSide: oppSide,
                bufferInches: ruleset.movement.meleeRangeInches,
              },
            });
            bu.x = roundCoord(ev.landingPos.x);
            bu.y = roundCoord(ev.landingPos.y);
            bu.z = roundCoord(ev.landingZ);
            bu.flags = bu.flags.filter((f) => f !== "fortified" && f !== "dug_in");
            snapNonOverlappingSafe(draft, ruleset, bp.id, prevPos);
            runForcedDisplacementPostHooks({
              draft,
              ruleset,
              movedUnitId: bp.id,
              causedByUnitId: p.id,
              prevPose: prevPos,
            });
            notes.push(`[${bp.code}] Move`);
          } else if (cmd.command === "charge" && cmd.targetUnitId) {
            const tp = findProfile(draft, cmd.targetUnitId);
            const tu = draft.units[cmd.targetUnitId];
            if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
            const rngCh = nextDeterministicMatchRng(draft, `bereaved_ch_${bp.id}`);
            const bonus =
              typeof cmd.manualChargeDie === "number"
                ? Math.max(1, Math.min(6, Math.round(cmd.manualChargeDie)))
                : rollD6WithRng(rngCh);
            const allowance = Math.min(12, bp.move + bonus);
            const prevPos = { x: bu.x, y: bu.y, z: bu.z, rot: bu.rot };
            const destX = cmd.moveTo?.x ?? tu.x;
            const destY = cmd.moveTo?.y ?? tu.y;
            const ev = evaluateMovePath3D({
              rawPoints: [
                { x: bu.x, y: bu.y },
                { x: destX, y: destY },
              ],
              startZ: bu.z,
              rot: bu.rot,
              base: bp.base,
              effHeight: getEffectiveSilhouetteHeight(bp, bu, ruleset.statusFlags),
              maxMove: allowance,
              fly: bp.fly,
              autoSnapZ: true,
              clampToMove: true,
              terrain: draft.terrain,
              movementRules: ruleset.movement,
              blockers: buildActiveBlockers(draft, ruleset, bp.id),
              board: draft.board,
            });
            bu.x = roundCoord(ev.landingPos.x);
            bu.y = roundCoord(ev.landingPos.y);
            bu.z = roundCoord(ev.landingZ);
            bu.flags = bu.flags.filter((f) => f !== "fortified" && f !== "dug_in");
            snapNonOverlappingSafe(draft, ruleset, bp.id, prevPos);
            runForcedDisplacementPostHooks({
              draft,
              ruleset,
              movedUnitId: bp.id,
              causedByUnitId: p.id,
              prevPose: prevPos,
            });
            notes.push(`[${bp.code}] Charge (+${bonus}")`);
          } else if (cmd.command === "shoot" && cmd.targetUnitId) {
            const opt = extractUnitCombatActions(draft, ruleset, bp.id, {
              ignoreActivationLocks: true,
            }).find((a) => a.actionMode === "shoot" && a.enabled);
            if (!opt) return fail(`[${bp.code}] has no ranged weapon for Shoot Command.`);
            const plan = executeCombatSubAttack({
              state: draft,
              ruleset,
              attackerId: bp.id,
              action: opt,
              targetUnitId: cmd.targetUnitId,
              toggles: { isOutOfActivationCommand: true },
              manualActionDice: cmd.manualActionDice,
              rng: nextDeterministicMatchRng(draft, `bereaved_sh_${bp.id}`),
            });
            if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Bereaved Shoot Command.");
            commitCombatPlanWithInterrupts({
              draft,
              before: state,
              ruleset,
              descriptor,
              attackerId: bp.id,
              action: opt,
              plan,
            });
            notes.push(`[${bp.code}] Shoot`);
          } else if (cmd.command === "fight" && cmd.targetUnitId) {
            const opt = extractUnitCombatActions(draft, ruleset, bp.id, {
              ignoreActivationLocks: true,
            }).find((a) => a.actionMode === "fight" && a.enabled);
            if (!opt) return fail(`[${bp.code}] has no melee weapon for Fight Command.`);
            const plan = executeCombatSubAttack({
              state: draft,
              ruleset,
              attackerId: bp.id,
              action: opt,
              targetUnitId: cmd.targetUnitId,
              toggles: { isOutOfActivationCommand: true },
              manualActionDice: cmd.manualActionDice,
              rng: nextDeterministicMatchRng(draft, `bereaved_fi_${bp.id}`),
            });
            if (!plan.legal) return fail(plan.illegalReason ?? "Illegal Bereaved Fight Command.");
            commitCombatPlanWithInterrupts({
              draft,
              before: state,
              ruleset,
              descriptor,
              attackerId: bp.id,
              action: opt,
              plan,
            });
            notes.push(`[${bp.code}] Fight`);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `☣ [${p.code}] Command Bereaved (−${rawCmds.length} Enemy Infection): ${notes.join(", ")}.`
        );
      }

      // M8B.2: Trench Pilgrims `Detonate ACTION` (`Martyrdom Device` / `Martyrdom Companion`)
      if (actionId === "detonate") {
        if (
          !unitHasMartyrdomDevice(p, ruleset.catalog) &&
          !unitHasMartyrdomCompanion(p, ruleset.catalog)
        ) {
          return fail(`[${p.code}] does not carry a Martyrdom Device.`);
        }
        if (u.flags.includes("martyrdom_device_spent")) {
          return fail(`[${p.code}]'s Martyrdom Device has already been detonated.`);
        }
        act.appliedTriggers.push(usedKey);
        const detRes = executeMartyrdomDeviceDetonation({
          draft,
          before: state,
          ruleset,
          descriptor,
          originPoint: { x: u.x, y: u.y },
          originZ: u.z,
          detonatorProfile: p,
          detonatorSide: p.side,
          hasMinenhelm: unitHasMinenhelm(p, ruleset.catalog),
          actorLabelPrefix: `[${p.code}] ${p.name}`,
          manualSelfInjuryDice: cleanPacket.manualSelfInjuryDice ?? null,
          manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
        });
        return succeed(detRes.summary);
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
        if (!isMockingMimic && !unitHasSniperAimAction(p, ruleset.catalog)) {
          return fail("Unit does not have Aim ACTION.");
        }
      } else if (actionId === "god_is_with_us") {
        if (!isMockingMimic && !unitHasGodIsWithUsAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have God is With Us! ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail("God is With Us! requires a live friendly target.");
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('God is With Us! target must be within 6".');
        }
      } else if (actionId === "fortify") {
        if (!isMockingMimic && !unitHasFortifyAction(p, ruleset.catalog)) {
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
        if (!isMockingMimic && !unitHasBlessedPsalmAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Blessed Psalm ACTION.");
        }
        if ((u.markers.blessing ?? 0) < 1) {
          return fail("Blessed Psalm requires at least 1 BLESSING MARKER on the Holy Warrior.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || targetP.id === p.id || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail("Blessed Psalm requires another live friendly target.");
        }
      } else if (actionId === "arise_and_be_healed") {
        if (!isMockingMimic && !unitHasAriseAndBeHealedAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Arise and be Healed! ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Arise and be Healed! requires self or a live friendly model within 3".');
        }
        if (measureGap(p, u, targetP, targetU) > 3.0 + 1e-4) {
          return fail('Arise and be Healed! target must be within 3".');
        }
      } else if (actionId === "away_serpents") {
        if (!isMockingMimic && !unitHasAwaySerpentsAction(draft, ruleset.catalog, p)) {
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
        if (!isMockingMimic && !unitHasPriceOfGreedAction(draft, ruleset.catalog, p)) {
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
        if (!isMockingMimic && !unitHasLayingOnOfHandsAction(draft, ruleset.catalog, p)) {
          return fail("Unit does not have Laying on of Hands ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Laying on of Hands requires self or a live friendly model within 6".');
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('Laying on of Hands target must be within 6".');
        }
      } else if (actionId === "gift_of_the_sacrament") {
        if (!isMockingMimic && !unitHasGiftOfTheSacramentAction(p, ruleset.catalog)) {
          return fail("Unit does not have Gift of the Sacrament ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('Gift of the Sacrament requires self or a live friendly model within 6".');
        }
        if (measureGap(p, u, targetP, targetU) > 6.0 + 1e-4) {
          return fail('Gift of the Sacrament target must be within 6".');
        }
      } else if (actionId === "enforced_orthodoxy") {
        if (!isMockingMimic && !unitHasEnforcedOrthodoxyAction(p, ruleset.catalog)) {
          return fail("Unit does not have Enforced Orthodoxy ACTION.");
        }
      } else if (actionId === "day_of_his_wrath") {
        if (!isMockingMimic && !unitHasDayOfHisWrathAction(draft, ruleset.catalog, p)) {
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
        if (!isMockingMimic && !unitHasDivineJudgementAction(p, ruleset.catalog)) {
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
        if (!isMockingMimic && !unitHasAmmunitionSacramentAction(p, ruleset.catalog)) {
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
        if (!isMockingMimic && !unitHasSchoolOfMedicine(p, ruleset.catalog)) {
          return fail("Unit does not have School of Medicine ACTION.");
        }
        if (!targetP || !targetU || targetP.side !== p.side || isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          return fail('School of Medicine requires self or a live friendly model within 1".');
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('School of Medicine target must be within 1".');
        }
      } else if (actionId === "hold_your_fire") {
        if (!isMockingMimic && !unitHasHoldYourFireAction(p, ruleset.catalog)) {
          return fail("Unit does not have Hold Your Fire! ACTION.");
        }
        if (
          !targetP ||
          !targetU ||
          targetP.side === p.side ||
          !isUnitEligibleForTurnHijack(draft, ruleset, targetP.id)
        ) {
          return fail("Hold Your Fire! requires a visible unactivated eligible enemy model.");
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
          return fail("Hold Your Fire! target is not in Line of Sight.");
        }
      } else if (actionId === "voice_of_god") {
        if (!isMockingMimic && !unitHasVoiceOfGodAction(p, ruleset.catalog)) {
          return fail("Unit does not have Voice of God ACTION.");
        }
        if (
          !targetP ||
          !targetU ||
          targetP.id === p.id ||
          !isUnitEligibleForTurnHijack(draft, ruleset, targetP.id)
        ) {
          return fail("Voice of God requires another unactivated eligible model on the battlefield.");
        }
      } else if (actionId === "ruinous_gospel") {
        if (!isMockingMimic && !unitHasRuinousGospelAction(p, ruleset.catalog)) {
          return fail("Unit does not have Silvered Tongue (Ruinous Gospel ACTION).");
        }
        if (
          !targetP ||
          !targetU ||
          targetP.side === p.side ||
          isUnitNonBlocking(targetU, ruleset.statusFlags)
        ) {
          return fail('Ruinous Gospel requires an alive enemy model within 1".');
        }
        if (measureGap(p, u, targetP, targetU) > 1.0 + 1e-4) {
          return fail('Ruinous Gospel target must be within 1".');
        }
      } else if (actionId === "puppet_master") {
        if (!isMockingMimic && !unitHasPuppetMasterAction(p, ruleset.catalog)) {
          return fail("Unit does not have Puppet Master ACTION.");
        }
        if (
          !targetP ||
          !targetU ||
          targetP.id === p.id ||
          isUnitNonBlocking(targetU, ruleset.statusFlags)
        ) {
          return fail('Puppet Master requires another alive model within 12" and Line of Sight.');
        }
        if (measureGap(p, u, targetP, targetU) > 12.0 + 1e-4) {
          return fail('Puppet Master target must be within 12".');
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
          return fail("Puppet Master target is not in Line of Sight.");
        }
      } else if (actionId === "words_of_absolution") {
        if (!unitHasWritOfAbsolution(p, ruleset.catalog)) {
          return fail("Unit does not carry a Writ of Absolution.");
        }
        const rawTgtId = cleanPacket.targetUnitId ?? "";
        if (rawTgtId.startsWith("marker:")) {
          const mId = rawTgtId.slice("marker:".length);
          const mkr = draft.scenarioMarkers.find(
            (m) => m.id === mId && m.controlledBy === p.side
          );
          if (!mkr) return fail("Target fallen Martyrdom Device Marker not found.");
          const dist = roundCoord(Math.hypot(mkr.x - u.x, mkr.y - u.y, mkr.z - u.z));
          if (dist > 8.0 + 1e-4) {
            return fail('Martyrdom Device Marker must be within 8".');
          }
        } else {
          if (
            !targetP ||
            !targetU ||
            targetP.side !== p.side ||
            isUnitNonBlocking(targetU, ruleset.statusFlags) ||
            (!unitHasMartyrdomDevice(targetP, ruleset.catalog) &&
              !unitHasMartyrdomCompanion(targetP, ruleset.catalog)) ||
            targetU.flags.includes("martyrdom_device_spent")
          ) {
            return fail('Words of Absolution requires a friendly unspent Martyrdom Device within 8".');
          }
          if (measureGap(p, u, targetP, targetU) > 8.0 + 1e-4) {
            return fail('Words of Absolution target must be within 8".');
          }
        }
      } else if (actionId === "loudspeakers") {
        if (!isMockingMimic && !unitHasLoudspeakersAction(p, ruleset.catalog)) {
          return fail("Unit does not have Loudspeakers ACTION.");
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
        id === "holy_diesel_boost" ||
        id === "detonate" ||
        id === "words_of_absolution" ||
        id === "loudspeakers";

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
      const bonus =
        actionId === "ruinous_gospel"
          ? { diceMod: 0, requiresRoll: true, isRisky: false, badges: ["Ruinous Gospel (Non-Risky)"] }
          : isHereticSpecialActionId(actionId)
          ? actionId === "hide" || actionId === "fade"
            ? { diceMod: 1, requiresRoll: true, isRisky: true, badges: [`${actionId === "hide" ? "Hide" : "Fade"} +1D`] }
            : actionId === "price_of_greed"
            ? { diceMod: 0, requiresRoll: true, isRisky: true, badges: ["Price of Greed (Risky)"] }
            : actionId === "puppet_master"
            ? { diceMod: 0, requiresRoll: true, isRisky: true, badges: ["Puppet Master (Risky)"] }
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
            : actionId === "loudspeakers"
            ? { diceMod: 2, requiresRoll: true, isRisky: true, badges: ["Loudspeakers +2D (Risky)"] }
            : actionId === "words_of_absolution"
            ? { diceMod: 0, requiresRoll: true, isRisky: false, badges: ["Words of Absolution (7+)"] }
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
            : actionId === "voice_of_god"
            ? {
                diceMod: 0,
                requiresRoll: true,
                isRisky: true,
                badges: ["Voice of God (Risky, Board-wide)"],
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
              actionId: actionId as NewAntiochSpecialActionId,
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
          let blackHeartSpecialBonus = 0;
          if (cleanPacket.useBlackHeart) {
            const bhCheck = canCastGoeticSpell(draft, ruleset, p.id, "up_goetic_greed_blackheart");
            if (!bhCheck.canCast) {
              return fail(bhCheck.reason ?? "Black Heart unavailable for this ACTION.");
            }
            const bhSpend = spendGoeticSpellCost({
              draft,
              ruleset,
              casterId: p.id,
              spellId: "up_goetic_greed_blackheart",
              donorDeductions: cleanPacket.blackHeartSinDeductions,
            });
            if (!bhSpend.ok) return fail(bhSpend.reason ?? "Black Heart fuel error.");
            blackHeartSpecialBonus = 1;
          }
          const hymnsPen = findOpposingUnholyHymnsBearer(draft, ruleset, p.id) ? -1 : 0;
          let diceMod =
            bonus.diceMod +
            staffBonus.diceMod +
            hymnsPen +
            bless +
            blackHeartSpecialBonus -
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

      if (actionId === "hold_your_fire" && targetP) {
        draft.forcedNextActivation = {
          side: targetP.side,
          unitId: targetP.id,
          reason: `Hold Your Fire! ([${p.code}])`,
        };
        pushSpecialCombatLog();
        finishActiveActivation(draft, ruleset, descriptor, p.side, {
          endingUnitId: p.id,
        });
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `🎯 [${p.code}] Hold Your Fire! — Activation ended; opponent must Activate [${targetP.code}] next!`
        );
      }

      if (actionId === "voice_of_god" && targetP) {
        const isFriendlyTarget = targetP.side === p.side;
        draft.forcedNextActivation = {
          side: targetP.side,
          unitId: targetP.id,
          ...(isFriendlyTarget ? { resumeSideAfter: oppositeSide(p.side) } : {}),
          reason: `Voice of God ([${p.code}])`,
        };
        pushSpecialCombatLog();
        finishActiveActivation(draft, ruleset, descriptor, p.side, {
          endingUnitId: p.id,
        });
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `👁 [${p.code}] Voice of God${rollFaceTag} — Activation ended; [${targetP.code}] (${targetP.side.toUpperCase()}) Activates immediately next!`
        );
      }

      if (actionId === "ruinous_gospel" && targetP && targetU) {
        const meleeOpts = extractUnitCombatActions(draft, ruleset, targetP.id, {
          ignoreActivationLocks: true,
        }).filter(
          (a) =>
            a.isMeleeAttack &&
            a.actionMode === "fight" &&
            !a.isAtonementBell
        );
        const chosenWeapon = cleanPacket.chosenWeaponKey
          ? meleeOpts.find(
              (w) =>
                w.actionKey === cleanPacket.chosenWeaponKey ||
                w.sourceId === cleanPacket.chosenWeaponKey
            ) ?? meleeOpts[0]
          : meleeOpts.length <= 1 || actorController === "bot"
          ? meleeOpts[0]
          : null;

        if (!chosenWeapon) {
          pushInterruptFrame(draft, {
            frameId: makeReactionId(draft, "int_rg_wpn"),
            kind: "command_action",
            controllerSide: p.side,
            sourceUnitId: targetP.id,
            actorUnitId: p.id,
            commandedUnitId: targetP.id,
            dedupKey: `ruinous_gospel_wpn:${draft.turn}:${p.id}:${targetP.id}:${draft.rngCursor ?? 0}`,
            title: `Ruinous Gospel — Choose [${targetP.code}]'s Melee Weapon`,
            summary: `[${p.code}] succeeded on Ruinous Gospel${rollFaceTag}! Pick which Melee Weapon [${targetP.code}] must strike itself with (1 single attack, 0 −DICE marker spend):`,
            options: meleeOpts.map((w) => ({
              id: w.actionKey,
              label: `⚔ ${w.shortLabel}`,
              tone: "primary" as const,
              highlightUnitId: targetP.id,
            })),
            payload: {
              rule: "ruinous_gospel_weapon",
              casterUnitId: p.id,
              victimUnitId: targetP.id,
            },
          });
          pushSpecialCombatLog();
          return succeed(
            `🗣 [${p.code}] Ruinous Gospel${rollFaceTag} succeeded — choose [${targetP.code}]'s Melee Weapon!`
          );
        }

        const rgRes = executeRuinousGospelSelfMelee({
          draft,
          before: state,
          ruleset,
          descriptor,
          casterProfile: p,
          victimProfile: targetP,
          weapon: chosenWeapon,
          manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
        });
        if (!rgRes.ok) return fail(rgRes.reason ?? "Ruinous Gospel failed.");
        return succeed(`${rgRes.summary} (${rollFaceTag.trim() || "7+"})`);
      }

      if (actionId === "puppet_master" && targetP && targetU) {
        const rngPm = nextDeterministicMatchRng(draft, `puppet_master_${p.id}_${targetP.id}`);
        const d6 =
          typeof cleanPacket.manualD6 === "number"
            ? Math.max(1, Math.min(6, Math.round(cleanPacket.manualD6)))
            : rollD6WithRng(rngPm);
        pushSpecialCombatLog();
        if (targetU.flags.includes("down")) {
          return succeed(
            `🎭 [${p.code}] Puppet Master${rollFaceTag} rolled ${d6}", but [${targetP.code}] is Down (cannot be forced to move).`
          );
        }
        if (!canUnitBeForcedMoved(targetP, ruleset.catalog)) {
          return succeed(
            `🎭 [${p.code}] Puppet Master${rollFaceTag} rolled ${d6}", but [${targetP.code}] is immune to forced moves.`
          );
        }
        pushInterruptFrame(
          draft,
          buildDirectionalForcedMoveFrame({
            frameId: makeReactionId(draft, "int_pm"),
            dedupKey: `puppet_master:${draft.turn}:${p.id}:${targetP.id}:${draft.rngCursor ?? 0}`,
            controllerSide: p.side,
            actorProfile: p,
            movedProfile: targetP,
            maxInches: d6,
            sourceLabel: "Puppet Master",
          })
        );
        return succeed(
          `🎭 [${p.code}] Puppet Master${rollFaceTag} rolled D6 = ${d6}" — move [${targetP.code}] up to ${d6}" in any straight-line direction!`
        );
      }

      if (actionId === "words_of_absolution") {
        const rawTgtId = cleanPacket.targetUnitId ?? "";
        if (rawTgtId.startsWith("marker:")) {
          const mId = rawTgtId.slice("marker:".length);
          const mkr = draft.scenarioMarkers.find(
            (m) => m.id === mId && m.controlledBy === p.side
          );
          if (!mkr) return fail("Martyrdom Device Marker not found.");
          const detRes = executeMartyrdomDeviceDetonation({
            draft,
            before: state,
            ruleset,
            descriptor,
            originPoint: { x: mkr.x, y: mkr.y },
            originZ: mkr.z,
            detonatorProfile: null,
            detonatorSide: p.side,
            hasMinenhelm: false,
            markerIdToRemove: mkr.id,
            actorLabelPrefix: `[${p.code}] Words of Absolution (${mkr.label})`,
            manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
          });
          return succeed(`📜 [${p.code}] Words of Absolution${rollFaceTag} • ${detRes.summary}`);
        }
        if (targetP && targetU) {
          const detRes = executeMartyrdomDeviceDetonation({
            draft,
            before: state,
            ruleset,
            descriptor,
            originPoint: { x: targetU.x, y: targetU.y },
            originZ: targetU.z,
            detonatorProfile: targetP,
            detonatorSide: p.side,
            hasMinenhelm: unitHasMinenhelm(targetP, ruleset.catalog),
            actorLabelPrefix: `[${p.code}] Words of Absolution → [${targetP.code}]`,
            manualSelfInjuryDice: cleanPacket.manualSelfInjuryDice ?? null,
            manualInjuryDice: cleanPacket.manualInjuryDice ?? null,
          });
          return succeed(`📜 [${p.code}] Words of Absolution${rollFaceTag} • ${detRes.summary}`);
        }
        return fail("Words of Absolution target missing.");
      }

      if (actionId === "loudspeakers") {
        const movers: UnitProfile[] = [];
        for (const ally of draft.rosters[p.side].profiles) {
          const au = draft.units[ally.id];
          if (!au || isUnitNonBlocking(au, ruleset.statusFlags)) continue;
          if (au.flags.includes("down")) continue;
          if (!canUnitBeForcedMoved(ally, ruleset.catalog)) continue;
          if (measureGap(p, u, ally, au) <= 8.0 + 1e-4) {
            movers.push(ally);
          }
        }
        movers.sort((a, b) => a.code.localeCompare(b.code));
        // Push in reverse order so first mover sits at top of LIFO interruptStack
        for (let i = movers.length - 1; i >= 0; i--) {
          const mp = movers[i];
          const nearest = findNearestVisibleEnemyForUnit(draft, ruleset, mp.id);
          pushInterruptFrame(
            draft,
            buildLoudspeakersMoveFrame({
              frameId: makeReactionId(draft, `int_ls_${i}`),
              dedupKey: `loudspeakers:${draft.turn}:${p.id}:${mp.id}:${draft.rngCursor ?? 0}`,
              prophetProfile: p,
              moverProfile: mp,
              nearestVisibleEnemy: nearest?.enemyProfile ?? null,
            })
          );
        }
        pushSpecialCombatLog();
        return succeed(
          `📢 [${p.code}] Loudspeakers${rollFaceTag} succeeded — ${movers.length} friendly model(s) within 8" may move up to 3"!`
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
        // M8B.3a: Defensive `Blessing of the Serpent Moon` before Retreat Free Strike
        if (!cleanPacket.serpentMoonAlreadyPaid) {
          const fsSmDedup = `serpent_moon_fs:${draft.turn}:${activeStrike.strikerId}:${nextPayload.currentIndex}:${retP.id}`;
          const fsSmCheck = canOfferSerpentMoonInterrupt(draft, ruleset, retP.id, fsSmDedup);
          if (fsSmCheck.canOffer && fsSmCheck.maxAffordableSin >= 2) {
            pushInterruptFrame(
              draft,
              buildSerpentMoonInterruptFrame({
                state: draft,
                ruleset,
                frameId: makeReactionId(draft, "int_sm_fs"),
                dedupKey: fsSmDedup,
                defenderProfile: retP,
                sourceLabel: `Retreat Free Strike (${activeStrike.weaponLabel}) from [${activeStrike.strikerCode}]`,
                maxAffordableSin: fsSmCheck.maxAffordableSin as 2 | 4 | 6,
                freeByBrandOfMoloch: fsSmCheck.freeByBrandOfMoloch,
                fuelKind: fsSmCheck.fuelKind,
                payload: {
                  deferredFreeStrikePacket: cleanPacket,
                  defenderId: retP.id,
                },
              })
            );
            return succeed(
              `Retreat Free Strike from [${activeStrike.strikerCode}] — awaiting Blessing of the Serpent Moon from [${retP.code}].`
            );
          }
        }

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
          ...(cleanPacket.useBestialSkinCloakHit
            ? { useBestialSkinCloakHit: true }
            : {}),
          ...(cleanPacket.useBestialSkinCloakInjury
            ? { useBestialSkinCloakInjury: true }
            : {}),
          ...(cleanPacket.serpentMoonSinSpent
            ? {
                serpentMoonSinSpent: cleanPacket.serpentMoonSinSpent,
                serpentMoonAlreadyPaid: Boolean(cleanPacket.serpentMoonAlreadyPaid),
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
          const fsTptfDedup = `too_proud_fs:${draft.turn}:${retP.id}:${nextPayload.currentIndex}:${draft.rngCursor ?? 0}`;
          const fsTptf =
            !retU.flags.includes("ooa") && retU.flags.includes("down")
              ? canOfferTooProudToFallInterrupt(draft, ruleset, retP.id, fsTptfDedup)
              : { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" as const };
          if (fsTptf.canOffer) {
            nextPayload.currentIndex += 1;
            draft.pendingReaction = {
              id: pending.reactionId,
              kind: "retreat_free_strike",
              awaitingSide: pending.awaitingSide,
              actorUnitId:
                nextPayload.strikesQueue[nextPayload.currentIndex]?.strikerId ??
                activeStrike.strikerId,
              targetUnitId: pending.retreatingUnitId,
              payload: nextPayload as unknown as Record<string, unknown>,
            };
            pushInterruptFrame(
              draft,
              buildTooProudToFallInterruptFrame({
                frameId: makeReactionId(draft, "int_tptf_fs"),
                dedupKey: fsTptfDedup,
                defenderProfile: retP,
                sourceLabel: `Retreat Free Strike (${activeStrike.weaponLabel})`,
                freeByBrandOfMoloch: fsTptf.freeByBrandOfMoloch,
                fuelKind: fsTptf.fuelKind,
                payload: {
                  endActivationIfDown: true,
                  actorSide: retP.side,
                  clearRetreatPendingIfDeclined: true,
                },
              })
            );
            return succeed(
              `[${retP.code}] knocked Down by Free Strike — Too Proud to Fall available!`
            );
          }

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

        // M8B.4: `Time Slip` on failed Retreat Free Strike (Sultanate p. 13):
        // If defender accepts & redeploys <= 6" (>1" from all enemies), retreat ends immediately!
        const fsLog = fsRes.plan?.combatLogEntry;
        const strikerProf = findProfile(draft, activeStrike.strikerId);
        if (
          fsLog &&
          fsLog.actionOutcome === "FAIL" &&
          (fsLog.actionDice?.length ?? 0) > 0 &&
          strikerProf &&
          !isUnitNonBlocking(retU, ruleset.statusFlags) &&
          unitHasTimeSlip(retP, ruleset.catalog)
        ) {
          // Keep remaining retreat context in pendingReaction so declining Time Slip resumes cleanly
          draft.pendingReaction = {
            id: pending.reactionId,
            kind: "retreat_free_strike",
            awaitingSide: pending.awaitingSide,
            actorUnitId:
              nextPayload.strikesQueue[nextPayload.currentIndex]?.strikerId ??
              activeStrike.strikerId,
            targetUnitId: pending.retreatingUnitId,
            payload: nextPayload as unknown as Record<string, unknown>,
          };
          const tsFsFrame = buildTimeSlipInterruptFrame({
            frameId: makeReactionId(draft, "int_ts_fs"),
            dedupKey: `time_slip_fs:${draft.turn}:${activeStrike.strikerId}:${retP.id}:${nextPayload.currentIndex}:${draft.rngCursor ?? 0}`,
            assassinProfile: retP,
            attackerProfile: strikerProf,
            weaponLabel: `${activeStrike.weaponLabel} (Retreat Free Strike)`,
            isRetreatFreeStrike: true,
          });
          if (pushInterruptFrame(draft, tsFsFrame)) {
            return succeed(
              `⏳ [${activeStrike.strikerCode}] missed Retreat Free Strike — [${retP.code}] Time Slip available (redeploying ends Retreat immediately)!`
            );
          }
        }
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
        useBestialSkinCloakInjury: cleanPacket.useBestialSkinCloakInjury,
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
          shiftPoint:
            cleanPacket.shiftPoint ??
            cleanPacket.forcedMoveDestination ??
            cleanPacket.evadeDestination ??
            null,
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

      // 7. M8B.2: Arbitrary-Direction Straight-Line Forced Move (`Puppet Master` D6", `Parasite Grenades` 3", `Atonement Bell` D3")
      if (ruleTag === "directional_forced_move") {
        popInterruptFrame(draft, { recordDedup: true });
        const movedUnitId = String(payload.movedUnitId ?? top.sourceUnitId);
        const maxInches = Number(payload.maxInches ?? top.forcedMoveSpec?.maxInches ?? 3);
        const sourceLabel = String(payload.sourceLabel ?? "Forced Move");
        const movedProf = findProfile(draft, movedUnitId);
        const movedU = draft.units[movedUnitId];
        if (!movedProf || !movedU || isUnitNonBlocking(movedU, ruleset.statusFlags)) {
          return succeed(`${sourceLabel}: target unavailable.`);
        }
        if (cleanPacket.optionId === "skip_forced_move") {
          return succeed(`${sourceLabel}: [${movedProf.code}] remained in place (0").`);
        }
        const dest =
          cleanPacket.forcedMoveDestination ?? cleanPacket.evadeDestination ?? null;
        if (!dest) {
          return fail("Choose a destination point on the board for the forced move.");
        }
        const evalMove = evaluateDirectionalForcedMovePath(
          draft,
          ruleset,
          movedUnitId,
          maxInches,
          dest
        );
        if (!evalMove.ok) {
          // Re-push frame so player can adjust if invalid
          pushInterruptFrame(draft, top);
          return fail(evalMove.reason ?? "Illegal forced move destination.");
        }
        const prevPose = { x: movedU.x, y: movedU.y, z: movedU.z, rot: movedU.rot };
        const notes: string[] = [];

        // A. Trigger Retreat Free Strikes if forced move vacates <= 1.0" of enemies opposing movedProf!
        if (evalMove.freeStrikeEnemyIds.length > 0) {
          const fsRes = executeRetreatFreeStrikes({
            draft,
            ruleset,
            retreatingUnitId: movedUnitId,
            rngFactory: (salt) =>
              nextDeterministicMatchRng(draft, `dir_fm_fs_${movedUnitId}_${salt}`),
          });
          if (fsRes.combatLogEntries.length > 0) {
            draft.combatLog = [...fsRes.combatLogEntries, ...(draft.combatLog ?? [])].slice(0, 40);
          }
          if (fsRes.rollLogEntries.length > 0) {
            draft.rollLog = [...fsRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
          }
          notes.push(`triggered ${fsRes.strikes.length} Free Strike(s)`);
          if (
            fsRes.haltedByDownOrOoa ||
            movedU.flags.includes("down") ||
            movedU.flags.includes("ooa")
          ) {
            syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
            spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, movedUnitId);
            checkImmediateTableWipe(draft, ruleset, descriptor);
            return succeed(
              `${sourceLabel}: [${movedProf.code}] halted by Free Strike (${movedU.flags.includes("ooa") ? "OoA" : "Down"})!`
            );
          }
        }

        let finalX = evalMove.x;
        let finalY = evalMove.y;
        let finalZ = evalMove.z;
        let fallDropInches = evalMove.fallEvent?.dropInches ?? 0;

        // B. Sheer Climb Risky roll (failing stops at wall base WITHOUT ending caster/attacker's Activation!)
        if (evalMove.sheerClimbEvent) {
          const climbRes = executeV1SheerClimb(
            draft,
            ruleset,
            movedUnitId,
            evalMove.sheerClimbEvent,
            {
              manualActionDice: cleanPacket.manualClimbDice ?? null,
              rng: nextDeterministicMatchRng(draft, `dir_fm_climb_${movedUnitId}`),
            }
          );
          if (climbRes) {
            draft.rollLog = [...climbRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
            if (!climbRes.passed) {
              finalX = roundCoord(evalMove.sheerClimbEvent.wallBasePoint.x);
              finalY = roundCoord(evalMove.sheerClimbEvent.wallBasePoint.y);
              finalZ = roundCoord(evalMove.sheerClimbEvent.lowerZ);
              fallDropInches = 0;
              notes.push("failed Climb (stopped at base; caster Activation continues)");
            } else {
              notes.push("passed Climb");
            }
          }
        }

        // C. Gap Jump Risky roll (failing drops into gap WITHOUT ending caster/attacker's Activation!)
        if (evalMove.gapJumpEvent && !notes.some((n) => n.includes("failed Climb"))) {
          const jumpRes = executeV1GapJump(
            draft,
            ruleset,
            movedUnitId,
            evalMove.gapJumpEvent,
            {
              manualActionDice: cleanPacket.manualClimbDice ?? null,
              rng: nextDeterministicMatchRng(draft, `dir_fm_jump_${movedUnitId}`),
            }
          );
          if (jumpRes) {
            draft.rollLog = [...jumpRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
            if (!jumpRes.passed) {
              finalX = roundCoord(evalMove.gapJumpEvent.takeoffFallLanding.pos.x);
              finalY = roundCoord(evalMove.gapJumpEvent.takeoffFallLanding.pos.y);
              finalZ = roundCoord(evalMove.gapJumpEvent.takeoffFallLanding.z);
              fallDropInches = evalMove.gapJumpEvent.takeoffFallLanding.dropInches;
              notes.push("failed Gap Jump (fell into gap)");
            } else {
              notes.push("passed Gap Jump");
            }
          }
        }

        movedU.x = finalX;
        movedU.y = finalY;
        movedU.z = finalZ;
        movedU.rot = roundCoord(normalizeDegrees(evalMove.rot));
        movedU.flags = movedU.flags.filter((f) => f !== "fortified" && f !== "dug_in");

        // D. Jump Down / Fall >= 3.0" Falling Injury Roll
        if (fallDropInches >= (ruleset.movement.fallMinDropInches ?? 3.0) - 1e-4) {
          const fallRes = executeV1FallingInjury(
            draft,
            ruleset,
            movedUnitId,
            {
              dropInches: fallDropInches,
              fallLandingPos: { x: finalX, y: finalY },
              fallLandingZ: finalZ,
            },
            {
              manualInjuryDice: cleanPacket.manualFallDice ?? null,
              rng: nextDeterministicMatchRng(draft, `dir_fm_fall_${movedUnitId}`),
            }
          );
          if (fallRes) {
            for (const [mk, mv] of Object.entries(fallRes.markerDeltas)) {
              adjustMarker(draft, ruleset, movedUnitId, mk, mv);
            }
            for (const f of fallRes.addFlags) {
              if (!movedU.flags.includes(f)) movedU.flags.push(f);
            }
            if (movedU.flags.includes("ooa")) {
              movedU.flags = movedU.flags.filter((f) => f !== "down");
            }
            draft.rollLog = [...fallRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
            notes.push(`Fall ${fallDropInches.toFixed(1)}" (${fallRes.injuryResult?.outcomeLabel ?? "Resolved"})`);
          }
        }

        runForcedDisplacementPostHooks({
          draft,
          ruleset,
          movedUnitId,
          causedByUnitId: top.actorUnitId ?? null,
          prevPose,
        });
        syncPieceOfSilverPoolOnUnitOoA(draft, ruleset);
        spawnFallenMartyrdomDeviceMarkerIfNeeded(draft, ruleset, movedUnitId);
        checkImmediateTableWipe(draft, ruleset, descriptor);
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `${sourceLabel}: moved [${movedProf.code}] ${evalMove.spentInches.toFixed(1)}" to (${finalX.toFixed(1)}", ${finalY.toFixed(1)}")${
            notes.length > 0 ? ` • ${notes.join("; ")}` : ""
          }.`
        );
      }

      // 8. M8B.2: `Tartarus Claws` `Harrowing Assault` 3" Follow-up + Bonus Fight
      if (ruleTag === "harrowing_assault") {
        const attackerId = String(payload.attackerId ?? top.sourceUnitId);
        const victimId = String(payload.victimId ?? "");
        const atkProf = findProfile(draft, attackerId);
        const atkU = draft.units[attackerId];
        if (!atkProf || !atkU || isUnitNonBlocking(atkU, ruleset.statusFlags)) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed("Harrowing Assault skipped (attacker unavailable).");
        }
        if (cleanPacket.optionId === "skip_harrowing") {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed(`[${atkProf.code}] declined Harrowing Assault follow-up.`);
        }
        const dest =
          cleanPacket.evadeDestination ?? cleanPacket.forcedMoveDestination ?? null;
        if (!dest) {
          return fail('Choose a destination within 3.0" for Harrowing Assault.');
        }
        const check = validateHarrowingAssaultDestination(
          draft,
          ruleset,
          attackerId,
          victimId,
          dest
        );
        if (!check.ok) {
          return fail(check.reason ?? "Illegal Harrowing Assault destination.");
        }
        popInterruptFrame(draft, { recordDedup: true });
        const prevPose = { x: atkU.x, y: atkU.y, z: atkU.z, rot: atkU.rot };
        atkU.x = check.x;
        atkU.y = check.y;
        atkU.z = check.z;
        atkU.rot = check.rot;
        atkU.flags = atkU.flags.filter((f) => f !== "fortified" && f !== "dug_in");
        const turnFlag = `harrowing_assault_turn_${draft.turn}`;
        if (!atkU.flags.includes(turnFlag)) atkU.flags.push(turnFlag);
        runForcedDisplacementPostHooks({
          draft,
          ruleset,
          movedUnitId: attackerId,
          causedByUnitId: attackerId,
          prevPose,
        });
        let bonusNote = "";
        if (
          check.adjacentOtherEnemyIds.length > 0 &&
          draft.activeActivation?.unitId === attackerId &&
          !isUnitNonBlocking(atkU, ruleset.statusFlags)
        ) {
          draft.activeActivation.fightUsed = false;
          draft.activeActivation.fightWeaponsUsed = [];
          draft.activeActivation.appliedTriggers.push(
            `harrowing_assault_bonus_fight:${victimId}`
          );
          const adjCodes = check.adjacentOtherEnemyIds
            .map((id) => `[${findProfile(draft, id)?.code ?? id}]`)
            .join(", ");
          bonusNote = ` — Bonus Fight ACTION unlocked vs ${adjCodes}!`;
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `⚔ [${atkProf.code}] Harrowing Assault moved ${check.spentInches.toFixed(1)}" (0 Free Strikes)${bonusNote}`
        );
      }

      // 9. M8B.2: `Loudspeakers` 3" Forced-Charge Chorus Step
      if (ruleTag === "loudspeakers_move") {
        const moverId = String(payload.moverUnitId ?? top.sourceUnitId);
        const nearestId = (payload.nearestVisibleEnemyId as string | null) ?? null;
        const moverProf = findProfile(draft, moverId);
        const moverU = draft.units[moverId];
        if (!moverProf || !moverU || isUnitNonBlocking(moverU, ruleset.statusFlags)) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed("Loudspeakers step skipped (model unavailable).");
        }
        if (cleanPacket.optionId === "skip_loudspeakers") {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed(`📢 [${moverProf.code}] stayed put (0").`);
        }
        let targetCheck:
          | {
              ok: true;
              x: number;
              y: number;
              z: number;
              rot: number;
              spentInches: number;
              enteredEnemyMelee: boolean;
            }
          | null = null;
        if (
          cleanPacket.optionId === "auto_advance_loudspeakers" &&
          !cleanPacket.evadeDestination &&
          !cleanPacket.forcedMoveDestination
        ) {
          const opt = computeOptimalLoudspeakersDestination(draft, ruleset, moverId);
          if (opt) {
            targetCheck = { ok: true, ...opt };
          }
        } else {
          const dest =
            cleanPacket.evadeDestination ?? cleanPacket.forcedMoveDestination ?? null;
          if (!dest) {
            const opt = computeOptimalLoudspeakersDestination(draft, ruleset, moverId);
            if (opt) targetCheck = { ok: true, ...opt };
          } else {
            const v = validateLoudspeakersMoveDestination(
              draft,
              ruleset,
              moverId,
              nearestId,
              dest
            );
            if (!v.ok) return fail(v.reason ?? "Illegal Loudspeakers destination.");
            targetCheck = { ...v, ok: true };
          }
        }
        popInterruptFrame(draft, { recordDedup: true });
        if (!targetCheck) {
          return succeed(`📢 [${moverProf.code}] could not move.`);
        }
        const prevPose = { x: moverU.x, y: moverU.y, z: moverU.z, rot: moverU.rot };
        moverU.x = targetCheck.x;
        moverU.y = targetCheck.y;
        moverU.z = targetCheck.z;
        moverU.rot = targetCheck.rot;
        moverU.flags = moverU.flags.filter((f) => f !== "fortified" && f !== "dug_in");
        if (targetCheck.enteredEnemyMelee) {
          if (!moverU.flags.includes("loudspeakers_charged")) {
            moverU.flags.push("loudspeakers_charged");
          }
        }
        runForcedDisplacementPostHooks({
          draft,
          ruleset,
          movedUnitId: moverId,
          causedByUnitId: top.actorUnitId ?? null,
          prevPose,
        });
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `📢 [${moverProf.code}] advanced ${targetCheck.spentInches.toFixed(1)}"${
            targetCheck.enteredEnemyMelee ? ' (entered ≤1" — counts as charging!)' : ""
          }.`
        );
      }

      // 10. M8B.2: `Ruinous Gospel` Weapon Picker
      if (ruleTag === "ruinous_gospel_weapon") {
        popInterruptFrame(draft, { recordDedup: true });
        const casterId = String(payload.casterUnitId ?? top.actorUnitId ?? "");
        const victimId = String(payload.victimUnitId ?? top.sourceUnitId);
        const casterP = findProfile(draft, casterId);
        const victimP = findProfile(draft, victimId);
        if (!casterP || !victimP) return succeed("Ruinous Gospel cleared.");
        const meleeOpts = extractUnitCombatActions(draft, ruleset, victimP.id, {
          ignoreActivationLocks: true,
        }).filter(
          (a) =>
            a.isMeleeAttack &&
            a.actionMode === "fight" &&
            !a.isAtonementBell
        );
        const weapon =
          meleeOpts.find((w) => w.actionKey === cleanPacket.optionId) ?? meleeOpts[0];
        if (!weapon) return fail("No melee weapon found for Ruinous Gospel.");
        const rgRes = executeRuinousGospelSelfMelee({
          draft,
          before: state,
          ruleset,
          descriptor,
          casterProfile: casterP,
          victimProfile: victimP,
          weapon,
          manualActionDice: cleanPacket.manualDice ?? null,
        });
        if (!rgRes.ok) return fail(rgRes.reason ?? "Ruinous Gospel failed.");
        return succeed(rgRes.summary);
      }

      // 11. M8B.2: `Mocking Reflection` Action Picker
      if (ruleTag === "mocking_reflection_pick") {
        popInterruptFrame(draft, { recordDedup: true });
        const actorId = String(payload.actorUnitId ?? top.sourceUnitId);
        const copiedTarget =
          cleanPacket.chosenTargetUnitId ??
          (payload.copiedTargetUnitId as string | null) ??
          undefined;
        const rerun = applyMatchAction(
          draft,
          {
            type: "unit_special_action",
            side: top.controllerSide,
            unitId: actorId,
            actionId: "mocking_reflection",
            copiedActionKey: cleanPacket.optionId,
            copiedTargetUnitId: copiedTarget,
          },
          ruleset,
          descriptor
        );
        if (!rerun.ok) return fail(rerun.reason);
        return {
          ok: true,
          state: rerun.state,
          awaitingSide: rerun.awaitingSide,
          summary: rerun.summary,
        };
      }

      // 12. M8B.3a: `Blessing of the Serpent Moon` pre-Injury interrupt (`-1/-2/-3 INJURY MODIFIER`)
      if (ruleTag === "serpent_moon") {
        popInterruptFrame(draft, { recordDedup: true });
        const defenderId = String(payload.defenderId ?? top.sourceUnitId);
        const defProf = findProfile(draft, defenderId);
        let chosenTier: 0 | 2 | 4 | 6 = 0;
        if (cleanPacket.optionId === "serpent_6") chosenTier = 6;
        else if (cleanPacket.optionId === "serpent_4") chosenTier = 4;
        else if (cleanPacket.optionId === "serpent_2") chosenTier = 2;

        let spentDeds: SinDeductionEntry[] | undefined;
        if (chosenTier > 0 && defProf) {
          const smSpend = spendGoeticSpellCost({
            draft,
            ruleset,
            casterId: defProf.id,
            spellId: "up_blessingoftheserpentmoon",
            requestedTier: chosenTier,
            donorDeductions: cleanPacket.sinDeductions,
          });
          if (!smSpend.ok) {
            return fail(smSpend.reason ?? "Invalid Blessing of the Serpent Moon fuel allocation.");
          }
          chosenTier = (smSpend.resolvedTier === 6
            ? 6
            : smSpend.resolvedTier === 4
            ? 4
            : 2) as 2 | 4 | 6;
          // Fuel was already spent via `spendGoeticSpellCost`, so pass empty override to runAttackSequence
          spentDeds = [];
        }

        const deferred = payload.deferredPacket as
          | Extract<MatchActionPacket, { type: "declare_attack" }>
          | undefined;
        if (deferred) {
          const action = extractUnitCombatActions(draft, ruleset, deferred.unitId).find(
            (a) => a.actionKey === deferred.actionKey
          );
          const attackerProf = findProfile(draft, deferred.unitId);
          if (!action || !attackerProf) {
            return fail("Deferred Serpent Moon attack no longer valid.");
          }
          const seq = runAttackSequence({
            draft,
            before: state,
            ruleset,
            descriptor,
            attackerProf,
            action,
            packet: deferred,
            serpentMoonSinSpent: chosenTier,
            serpentMoonAlreadyPaid: chosenTier > 0,
            serpentMoonTargetId: defenderId,
            serpentMoonSinDeductions: spentDeds,
          });
          if (!seq.ok) return fail(seq.reason);
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            chosenTier > 0
              ? `🌙 [${defProf?.code ?? defenderId}] cast Blessing of the Serpent Moon (−${chosenTier / 2} Injury Mod). ${seq.summary}`
              : seq.summary
          );
        }
        const deferredFs = payload.deferredFreeStrikePacket as
          | Extract<MatchActionPacket, { type: "resolve_retreat_free_strike" }>
          | undefined;
        if (deferredFs) {
          const rerunFs = applyMatchAction(
            draft,
            {
              ...deferredFs,
              serpentMoonSinSpent: chosenTier,
              serpentMoonAlreadyPaid: true,
            },
            ruleset,
            descriptor
          );
          if (!rerunFs.ok) return fail(rerunFs.reason);
          return {
            ok: true,
            state: rerunFs.state,
            awaitingSide: rerunFs.awaitingSide,
            summary:
              chosenTier > 0
                ? `🌙 [${defProf?.code ?? defenderId}] cast Blessing of the Serpent Moon (−${chosenTier / 2} Injury Mod). ${rerunFs.summary}`
                : rerunFs.summary,
          };
        }
        return succeed("Serpent Moon resolved.");
      }

      // 13. M8B.3a: `Oracle Beast Cloak` post-Injury interrupt (`-> No Effect`, 1/Turn)
      if (ruleTag === "oracle_beast_cloak") {
        popInterruptFrame(draft, { recordDedup: true });
        const defenderId = String(payload.defenderId ?? top.sourceUnitId);
        const defProf = findProfile(draft, defenderId);
        const heldDelta = structuredClone(payload.heldDelta as UnitCombatStateDelta);
        const riderBlood = Math.max(0, Number(payload.riderBloodGenerated ?? 0));
        const incomingBlood = Math.max(0, Number(payload.incomingBlood ?? 0));
        const attackerId = String(payload.attackerId ?? "");

        if (cleanPacket.optionId === "cast_oracle_cloak" && defProf) {
          const obcSpend = spendGoeticSpellCost({
            draft,
            ruleset,
            casterId: defProf.id,
            spellId: "up_oraclebeastcloak",
            donorDeductions: cleanPacket.sinDeductions,
          });
          if (!obcSpend.ok) {
            return fail(obcSpend.reason ?? "Insufficient fuel for Oracle Beast Cloak.");
          }
          // Injury Table result becomes No Effect, while keyword Blood riders (FIRE/GAS/SHRAPNEL) still evaluate
          if (riderBlood > 0) {
            adjustMarker(draft, ruleset, defProf.id, "blood", riderBlood);
          }
          if (Boolean(payload.isFoolsReward) && attackerId) {
            const attackerProf = findProfile(draft, attackerId);
            if (attackerProf && !isUnitNonBlocking(draft.units[defProf.id], ruleset.statusFlags)) {
              const priorFills = Math.max(0, Number(payload.foolsRewardPriorFills ?? 0));
              pushInterruptFrame(
                draft,
                buildFoolsRewardPocketsInterruptFrame({
                  frameId: makeReactionId(draft, "int_fools"),
                  dedupKey: `fools_reward:${draft.turn}:${attackerId}:${defProf.id}:${priorFills}:${draft.rngCursor ?? 0}`,
                  casterProfile: attackerProf,
                  targetProfile: defProf,
                  priorFills,
                  payload: { attackerId, targetId: defProf.id, priorFills },
                })
              );
            }
          }
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `🔮 [${defProf.code}] cast Oracle Beast Cloak → Injury Roll changed to No Effect${
              riderBlood > 0 ? ` (+${riderBlood} keyword Blood rider)` : ""
            }!`
          );
        }

        // Declined Oracle Beast Cloak -> apply held delta normally (plus Perversion / Too Proud / Fool's Reward checks)
        if (
          defProf &&
          Boolean(payload.targetIsDemonic) &&
          !heldDelta.addFlags.includes("ooa") &&
          incomingBlood > 0 &&
          (draft.units[defenderId]?.markers.sin ?? 0) > 0
        ) {
          heldDelta.markerDeltas.blood = (heldDelta.markerDeltas.blood ?? 0) - incomingBlood;
          enqueueOrActivateReaction(draft, [
            {
              kind: "perversion_sin_strip",
              awaitingSide: oppositeSide(defProf.side),
              actorUnitId: attackerId,
              targetUnitId: defenderId,
              payload: {
                incomingBlood,
                currentSin: draft.units[defenderId].markers.sin ?? 0,
                maxRemovable: Math.min(incomingBlood, draft.units[defenderId].markers.sin ?? 0),
              },
            },
          ]);
        }
        applySingleUnitDelta(draft, ruleset, heldDelta, attackerId || undefined);
        if (
          defProf &&
          !heldDelta.addFlags.includes("ooa") &&
          heldDelta.addFlags.includes("down")
        ) {
          const tptfDedup = `too_proud_after_obc:${draft.turn}:${defenderId}:${draft.rngCursor ?? 0}`;
          const tptfCheck = canOfferTooProudToFallInterrupt(
            draft,
            ruleset,
            defenderId,
            tptfDedup
          );
          if (tptfCheck.canOffer) {
            pushInterruptFrame(
              draft,
              buildTooProudToFallInterruptFrame({
                frameId: makeReactionId(draft, "int_tptf"),
                dedupKey: tptfDedup,
                defenderProfile: defProf,
                sourceLabel: String(payload.weaponLabel ?? "Injury"),
                freeByBrandOfMoloch: tptfCheck.freeByBrandOfMoloch,
                fuelKind: tptfCheck.fuelKind,
                payload: {
                  endActivationIfDown: draft.activeActivation?.unitId === defenderId,
                  actorSide: defProf.side,
                },
              })
            );
          }
        }
        if (
          defProf &&
          Boolean(payload.isFoolsReward) &&
          attackerId &&
          !heldDelta.addFlags.includes("ooa") &&
          !isUnitNonBlocking(draft.units[defenderId], ruleset.statusFlags)
        ) {
          const attackerProf = findProfile(draft, attackerId);
          if (attackerProf) {
            const priorFills = Math.max(0, Number(payload.foolsRewardPriorFills ?? 0));
            pushInterruptFrame(
              draft,
              buildFoolsRewardPocketsInterruptFrame({
                frameId: makeReactionId(draft, "int_fools"),
                dedupKey: `fools_reward:${draft.turn}:${attackerId}:${defenderId}:${priorFills}:${draft.rngCursor ?? 0}`,
                casterProfile: attackerProf,
                targetProfile: defProf,
                priorFills,
                payload: { attackerId, targetId: defenderId, priorFills },
              })
            );
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          `[${defProf?.code ?? defenderId}] accepted Injury result (${String(payload.injurySummaryLabel ?? "applied")}).`
        );
      }

      // 14. M8B.3a: `Too Proud to Fall` post-Down interrupt (stay standing & preserve active turn!)
      if (ruleTag === "too_proud_to_fall") {
        popInterruptFrame(draft, { recordDedup: true });
        const defenderId = String(payload.defenderId ?? top.sourceUnitId);
        const defProf = findProfile(draft, defenderId);
        const defU = draft.units[defenderId];
        if (cleanPacket.optionId === "cast_too_proud" && defProf && defU) {
          const tptfSpend = spendGoeticSpellCost({
            draft,
            ruleset,
            casterId: defProf.id,
            spellId: "up_goetic_pride_tooproudtofall",
            donorDeductions: cleanPacket.sinDeductions,
          });
          if (!tptfSpend.ok) {
            return fail(tptfSpend.reason ?? "Insufficient fuel for Too Proud to Fall.");
          }
          defU.flags = defU.flags.filter((f) => f !== "down");
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `👑 [${defProf.code}] cast Too Proud to Fall — ignored Down and remains standing!`
          );
        }
        // Declined -> if Astragaloi caused standing->Down near a ledge, resolve ledge fall check now
        if (
          Boolean(payload.checkLedgeFallIfDeclined) &&
          defProf &&
          defU &&
          !isUnitNonBlocking(defU, ruleset.statusFlags)
        ) {
          const uPos = { x: defU.x, y: defU.y, z: defU.z, rot: defU.rot };
          const uEffH = getEffectiveSilhouetteHeight(defProf, defU, ruleset.statusFlags);
          const uBlockers = buildActiveBlockers(draft, ruleset, defProf.id);
          const ledge = sanitizeLedgeDropOffLanding({
            ledge: detectLedgeDropOffProximity({
              unitPos: uPos,
              base: defProf.base,
              effHeight: uEffH,
              terrain: draft.terrain,
              movementRules: ruleset.movement,
              blockers: uBlockers,
              board: draft.board,
            }),
            unitPos: uPos,
            base: defProf.base,
            effHeight: uEffH,
            terrain: draft.terrain,
            movementRules: ruleset.movement,
            blockers: uBlockers,
            board: draft.board,
          });
          if (ledge) {
            const ledgeRes = executeV1LedgeKnockdown(draft, ruleset, defProf.id, ledge, {
              rng: nextDeterministicMatchRng(draft, `tptf_declined_ledge_${defProf.id}`),
              applyTriggeringDownDirectly: false,
            });
            if (ledgeRes) {
              applySingleUnitDelta(
                draft,
                ruleset,
                {
                  unitId: defProf.id,
                  markerDeltas: ledgeRes.markerDeltas,
                  addFlags: ledgeRes.addFlags,
                  removeFlags: [],
                  movedTo: ledgeRes.relocateTo ?? undefined,
                },
                null
              );
              if (ledgeRes.rollLogEntries.length > 0) {
                draft.rollLog = [...ledgeRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
              }
            }
          }
        }
        // Declined -> if this was the currently active model, end its Activation now
        if (Boolean(payload.clearRetreatPendingIfDeclined)) {
          draft.pendingReaction = null;
        }
        if (
          Boolean(payload.endActivationIfDown) &&
          draft.activeActivation?.unitId === defenderId &&
          defProf
        ) {
          finishActiveActivation(draft, ruleset, descriptor, defProf.side, {
            endingUnitId: defenderId,
          });
        }
        return succeed(`[${defProf?.code ?? defenderId}] declined Too Proud to Fall (remains Down).`);
      }

      // 15. M8B.3a: Greed `Fool's Reward` (`Fill Pockets` opponent repeat loop, Court p. 21)
      if (ruleTag === "fools_reward_pockets") {
        popInterruptFrame(draft, { recordDedup: true });
        const attackerId = String(payload.attackerId ?? top.actorUnitId ?? "");
        const targetId = String(payload.targetId ?? top.sourceUnitId);
        const priorFills = Math.max(0, Number(payload.priorFills ?? 0));
        const nextDucats = 10 + 5 * priorFills;
        const attackerProf = findProfile(draft, attackerId);
        const targetProf = findProfile(draft, targetId);
        if (cleanPacket.optionId !== "fill_pockets" || !attackerProf || !targetProf) {
          return succeed(
            `[${targetProf?.code ?? targetId}] declined Fill Pockets — Fool's Reward ends.`
          );
        }
        const sidePool = (draft.sidePools[targetProf.side] ??= {});
        sidePool.foolsRewardDucats = (sidePool.foolsRewardDucats ?? 0) + nextDucats;
        sidePool[`foolsRewardFills:${targetProf.id}`] = priorFills + 1;

        // Immediately resolve another 8" FLAMETHROWER, SHRAPNEL Ranged Attack (0 additional Sin cost)
        const baseFoolsAction = extractUnitCombatActions(draft, ruleset, attackerId, {
          ignoreActivationLocks: true,
        }).find((a) => a.isFoolsReward);
        const repeatAction: ReturnType<typeof extractUnitCombatActions>[number] = baseFoolsAction
          ? { ...baseFoolsAction, sinCostFixed: 0, freeByBrandOfMoloch: false, enabled: true }
          : {
              actionKey: "spell:up_foolsreward:repeat",
              actionMode: "spell",
              sourceId: "up_foolsreward",
              slotKey: "up_foolsreward:repeat",
              label: "Fool's Reward (Fill Pockets Follow-Up)",
              shortLabel: "Fool's Reward",
              category: "spell",
              isRangedAttack: true,
              isMeleeAttack: false,
              isPistolInMelee: false,
              isGrenade: false,
              isOffHand: false,
              rangeInches: 8,
              rangeDisplay: '8"',
              requiresLoS: true,
              allowGroundPointTarget: false,
              rollKind: "auto_success",
              keywords: ["FLAMETHROWER", "SHRAPNEL"],
              parsed: parseWeaponKeywords(["FLAMETHROWER", "SHRAPNEL"]),
              rulesText: "Fool's Reward repeat Ranged Attack (FLAMETHROWER, SHRAPNEL).",
              subAttackCount: 1,
              focusedFireSameTargetOnly: false,
              automaticSpreadInches: null,
              maxTargetsCount: 1,
              sinCostFixed: 0,
              isFoolsReward: true,
              enabled: true,
              disabledReason: null,
            };

        const repeatPlan = executeCombatSubAttack({
          state: draft,
          ruleset,
          attackerId: attackerProf.id,
          action: repeatAction,
          targetUnitId: targetProf.id,
          ...(cleanPacket.manualDice && cleanPacket.manualDice.length > 0
            ? {
                perTargetDecisions: {
                  [targetProf.id]: {
                    manualInjuryDice: cleanPacket.manualDice,
                  },
                },
              }
            : {}),
          rng: nextDeterministicMatchRng(draft, `fools_repeat_${targetProf.id}_${priorFills + 1}`),
        });
        if (repeatPlan.legal) {
          commitCombatPlanWithInterrupts({
            draft,
            before: state,
            ruleset,
            descriptor,
            attackerId: attackerProf.id,
            action: repeatAction,
            plan: repeatPlan,
          });
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `💰 [${targetProf.code}] Filled Pockets (+${nextDucats}D, total ${sidePool.foolsRewardDucats}D) & suffered another Fool's Reward hit!`
        );
      }

      // 16. M8B.3b: `Flower of Lytos` (`Lotus Eater`, Sloth p. 42)
      if (ruleTag === "flower_of_lytos") {
        popInterruptFrame(draft, { recordDedup: true });
        const chargerId = String(payload.chargerId ?? top.actorUnitId ?? "");
        const targetId = String(payload.targetId ?? "");
        const rolledBonus = Math.max(0, Math.round(Number(payload.rolledChargeBonus ?? 0)));
        const pullMax = Math.max(0, Number(payload.targetPullMaxInches ?? 6));
        const chargerProf = findProfile(draft, chargerId);
        const targetProf = findProfile(draft, targetId);
        if (!chargerProf || !targetProf) {
          return fail("Flower of Lytos charger or target missing.");
        }
        if (cleanPacket.optionId === "use_flower_of_lytos") {
          const msg = executeFlowerOfLytosReverseCharge({
            draft,
            ruleset,
            descriptor,
            chargerProf,
            targetProf,
            rolledChargeBonus: rolledBonus,
            targetPullMaxInches: pullMax,
          });
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          checkImmediateTableWipe(draft, ruleset, descriptor);
          return succeed(msg);
        }
        // Declined -> proceed with normal Charge & check SKIRMISHER Evade
        const act = draft.activeActivation;
        if (
          act &&
          act.unitId === chargerProf.id &&
          canUnitSkirmisherEvade(draft, ruleset, targetProf.id)
        ) {
          pushInterruptFrame(
            draft,
            buildSkirmisherDecideFrame({
              frameId: makeReactionId(draft, "int_skirm"),
              dedupKey: `skirmisher_evade:${draft.turn}:${chargerProf.id}:${targetProf.id}:${draft.rngCursor ?? 0}`,
              chargerProfile: chargerProf,
              targetProfile: targetProf,
              chargeAllowanceInches: act.moveAllowanceInches,
            })
          );
          return succeed(
            `[${chargerProf.code}] kept Flower of Lytos — [${targetProf.code}] SKIRMISHER Evade available!`
          );
        }
        return succeed(
          `[${chargerProf.code}] kept Flower of Lytos — proceeding with normal Charge (${draft.activeActivation?.moveAllowanceInches ?? 0}").`
        );
      }

      // 17. M8B.3b: Lust `Astrágaloi` (`Tempt Fate ACTION`, Court p. 27)
      if (ruleTag === "astragaloi_bet") {
        popInterruptFrame(draft, { recordDedup: true });
        const actorId = String(payload.actorId ?? top.actorUnitId ?? "");
        const targetId = String(payload.targetId ?? "");
        const actorProf = findProfile(draft, actorId);
        const targetProf = findProfile(draft, targetId);
        const targetU = draft.units[targetId];
        if (!actorProf || !targetProf || !targetU) {
          return fail("Astrágaloi actor or target missing.");
        }
        const bet = cleanPacket.optionId;
        if (bet !== "bet_under_7" && bet !== "bet_exact_7" && bet !== "bet_over_7") {
          return fail(`Invalid Astrágaloi bet "${bet}".`);
        }
        const rng = nextDeterministicMatchRng(draft, `astragaloi_${actorId}_${targetId}`);
        const d1 =
          cleanPacket.manualDice && typeof cleanPacket.manualDice[0] === "number"
            ? Math.max(1, Math.min(6, Math.round(cleanPacket.manualDice[0])))
            : rollD6WithRng(rng);
        const d2 =
          cleanPacket.manualDice && typeof cleanPacket.manualDice[1] === "number"
            ? Math.max(1, Math.min(6, Math.round(cleanPacket.manualDice[1])))
            : rollD6WithRng(rng);
        const sum = d1 + d2;
        const betCorrect =
          (bet === "bet_under_7" && sum < 7) ||
          (bet === "bet_exact_7" && sum === 7) ||
          (bet === "bet_over_7" && sum > 7);

        draft.rollLog = [
          {
            id: makeReactionId(draft, "roll_astr"),
            timestamp: Date.now(),
            turn: draft.turn,
            mode: "action" as const,
            actorLabel: `[${actorProf.code}] Astrágaloi vs [${targetProf.code}] (Bet ${
              bet === "bet_under_7" ? "<7" : bet === "bet_exact_7" ? "=7" : ">7"
            })`,
            diceMod: 0,
            armourMod: 0,
            flatMod: 0,
            allDice: [
              { value: d1, kept: true },
              { value: d2, kept: true },
            ],
            keptSum: sum,
            total: sum,
            outcome: (betCorrect ? "SUCCESS" : "FAIL") as "SUCCESS" | "FAIL",
            outcomeLabel: `${sum} (${betCorrect ? "Bet Correct" : "Bet Wrong"})`,
          },
          ...draft.rollLog,
        ].slice(0, 30);

        let sinGain = 0;
        let blessGain = 0;
        let takeDown = false;
        if (bet === "bet_exact_7") {
          if (betCorrect) {
            blessGain = 1;
          } else {
            sinGain = 3;
            takeDown = true;
          }
        } else {
          sinGain = 1;
          if (!betCorrect) takeDown = true;
        }

        if (sinGain > 0) adjustMarker(draft, ruleset, actorProf.id, "sin", sinGain);
        if (blessGain > 0) adjustMarker(draft, ruleset, targetProf.id, "blessing", blessGain);

        let ledgeNote = "";
        if (takeDown && !isUnitNonBlocking(targetU, ruleset.statusFlags)) {
          const wasStanding = !targetU.flags.includes("down");
          if (wasStanding) {
            targetU.flags.push("down");
            targetU.flags = targetU.flags.filter((f) => f !== "dug_in");
          }
          // Check Too Proud to Fall first; if available, offer reactive cancel (otherwise resolve ledge drop check!)
          const tptfDedup = `too_proud_astr:${draft.turn}:${targetProf.id}:${draft.rngCursor ?? 0}`;
          const tptfCheck = canOfferTooProudToFallInterrupt(
            draft,
            ruleset,
            targetProf.id,
            tptfDedup
          );
          if (wasStanding && tptfCheck.canOffer) {
            pushInterruptFrame(
              draft,
              buildTooProudToFallInterruptFrame({
                frameId: makeReactionId(draft, "int_tptf_astr"),
                dedupKey: tptfDedup,
                defenderProfile: targetProf,
                sourceLabel: "Astrágaloi (Tempt Fate)",
                freeByBrandOfMoloch: tptfCheck.freeByBrandOfMoloch,
                fuelKind: tptfCheck.fuelKind,
                payload: {
                  endActivationIfDown: false,
                  actorSide: targetProf.side,
                  checkLedgeFallIfDeclined: true,
                },
              })
            );
          } else if (wasStanding) {
            const uPos = { x: targetU.x, y: targetU.y, z: targetU.z, rot: targetU.rot };
            const uEffH = getEffectiveSilhouetteHeight(targetProf, targetU, ruleset.statusFlags);
            const uBlockers = buildActiveBlockers(draft, ruleset, targetProf.id);
            const ledge = sanitizeLedgeDropOffLanding({
              ledge: detectLedgeDropOffProximity({
                unitPos: uPos,
                base: targetProf.base,
                effHeight: uEffH,
                terrain: draft.terrain,
                movementRules: ruleset.movement,
                blockers: uBlockers,
                board: draft.board,
              }),
              unitPos: uPos,
              base: targetProf.base,
              effHeight: uEffH,
              terrain: draft.terrain,
              movementRules: ruleset.movement,
              blockers: uBlockers,
              board: draft.board,
            });
            if (ledge) {
              const ledgeRes = executeV1LedgeKnockdown(draft, ruleset, targetProf.id, ledge, {
                rng: nextDeterministicMatchRng(draft, `astr_ledge_${targetProf.id}`),
                manualInjuryDice: cleanPacket.manualFallDice ?? undefined,
                applyTriggeringDownDirectly: false,
              });
              if (ledgeRes) {
                applySingleUnitDelta(
                  draft,
                  ruleset,
                  {
                    unitId: targetProf.id,
                    markerDeltas: ledgeRes.markerDeltas,
                    addFlags: ledgeRes.addFlags,
                    removeFlags: [],
                    movedTo: ledgeRes.relocateTo ?? undefined,
                  },
                  actorProf.id
                );
                if (ledgeRes.rollLogEntries.length > 0) {
                  draft.rollLog = [...ledgeRes.rollLogEntries, ...draft.rollLog].slice(0, 30);
                }
                ledgeNote = ` • ${ledgeRes.summary}`;
              }
            }
          }
        }

        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          `🎲 Astrágaloi rolled ${d1}+${d2}=${sum} (${betCorrect ? "Correct" : "Wrong"}): ${
            sinGain > 0 ? `+${sinGain} Sin on [${actorProf.code}]` : ""
          }${blessGain > 0 ? `+${blessGain} Blessing on [${targetProf.code}]` : ""}${
            takeDown ? ` & [${targetProf.code}] taken Down` : ""
          }${ledgeNote}.`
        );
      }

      // 18. M8B.3b: Greed `Herodic Hammer` (`Press Down`, Court p. 23)
      if (ruleTag === "herodic_press_down") {
        popInterruptFrame(draft, { recordDedup: true });
        const attackerId = String(payload.attackerId ?? top.actorUnitId ?? "");
        const targetId = String(payload.targetId ?? "");
        const actionKey = String(payload.actionKey ?? "");
        const attackerProf = findProfile(draft, attackerId);
        const targetProf = findProfile(draft, targetId);
        if (cleanPacket.optionId !== "press_down_attack" || !attackerProf || !targetProf) {
          return succeed(`[${attackerProf?.code ?? attackerId}] declined Press Down bonus attack.`);
        }
        if (draft.activeActivation?.unitId === attackerId) {
          if (!draft.activeActivation.appliedTriggers.includes("herodic_press_down_used")) {
            draft.activeActivation.appliedTriggers.push("herodic_press_down_used");
          }
        }
        const actions = extractUnitCombatActions(draft, ruleset, attackerId, {
          ignoreActivationLocks: true,
        });
        const baseHammer =
          actions.find((a) => a.actionKey === actionKey) ??
          actions.find((a) => a.isHerodicHammer);
        if (!baseHammer) {
          return fail("Herodic Hammer action unavailable for Press Down.");
        }
        const pressDownAction = {
          ...baseHammer,
          isPressDownFollowUp: true,
          enabled: true,
        };
        const plan = executeCombatSubAttack({
          state: draft,
          ruleset,
          attackerId: attackerProf.id,
          action: pressDownAction,
          targetUnitId: targetProf.id,
          manualActionDice: cleanPacket.manualDice ?? undefined,
          rng: nextDeterministicMatchRng(draft, `press_down_${attackerId}_${targetId}`),
        });
        if (plan.legal) {
          commitCombatPlanWithInterrupts({
            draft,
            before: state,
            ruleset,
            descriptor,
            attackerId: attackerProf.id,
            action: pressDownAction,
            plan,
          });
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        checkImmediateTableWipe(draft, ruleset, descriptor);
        return succeed(
          `🔨 [${attackerProf.code}] Press Down bonus Herodic Hammer attack vs [${targetProf.code}] (${formatToastActionOutcome(
            plan.combatLogEntry.actionOutcome,
            "Resolved"
          )})!`
        );
      }

      // 19. M8B.3b: Wrath `Spear of Apollyon` (`Rend the World` die pairing, Court p. 38)
      if (ruleTag === "rend_the_world_pair") {
        popInterruptFrame(draft, { recordDedup: true });
        const actorId = String(payload.actorId ?? top.actorUnitId ?? "");
        const rolledDice = (payload.rolledDice as number[]) ?? [];
        const touchedModels = (payload.touchedModels as Array<{
          unitId: string;
          code: string;
          name: string;
          isSelf: boolean;
          isFriendly: boolean;
        }>) ?? [];
        const optimalPairings = (payload.optimalPairings as Array<{
          unitId: string;
          dieIndex: number;
          dieValue: number;
        }>) ?? [];
        const actorProf = findProfile(draft, actorId);
        let chosenPairings = optimalPairings;

        if (cleanPacket.dicePairings && cleanPacket.dicePairings.length > 0) {
          const pairCount = Math.min(rolledDice.length, touchedModels.length);
          const touchedSet = new Set(touchedModels.map((m) => m.unitId));
          const usedUnits = new Set<string>();
          const usedDice = new Set<number>();
          const custom: Array<{ unitId: string; dieIndex: number; dieValue: number }> = [];
          for (const dp of cleanPacket.dicePairings) {
            if (!touchedSet.has(dp.unitId) || usedUnits.has(dp.unitId)) {
              return fail(`Invalid or duplicate touched model "${dp.unitId}".`);
            }
            if (dp.dieIndex < 0 || dp.dieIndex >= rolledDice.length || usedDice.has(dp.dieIndex)) {
              return fail(`Invalid or duplicate die index ${dp.dieIndex}.`);
            }
            usedUnits.add(dp.unitId);
            usedDice.add(dp.dieIndex);
            custom.push({
              unitId: dp.unitId,
              dieIndex: dp.dieIndex,
              dieValue: rolledDice[dp.dieIndex]!,
            });
          }
          if (custom.length !== pairCount || !usedUnits.has(actorId)) {
            return fail("Rend the World requires assigning all pairs including >=1 die on the wielder.");
          }
          chosenPairings = custom;
        } else if (cleanPacket.optionId === "pair_alt" && optimalPairings.length >= 2) {
          const revDice = [...optimalPairings.map((p) => ({ dieIndex: p.dieIndex, dieValue: p.dieValue }))].reverse();
          chosenPairings = optimalPairings.map((p, idx) => ({
            unitId: p.unitId,
            dieIndex: revDice[idx]!.dieIndex,
            dieValue: revDice[idx]!.dieValue,
          }));
        }

        const parts: string[] = [];
        for (const pr of chosenPairings) {
          const tp = findProfile(draft, pr.unitId);
          const tu = draft.units[pr.unitId];
          if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
          if (
            !unitHasEireBerserker(tp, ruleset.catalog) &&
            !unitHasPilgrimBloodMarkerImmunity(tp, ruleset.catalog)
          ) {
            adjustMarker(draft, ruleset, pr.unitId, "blood", pr.dieValue);
          }
          parts.push(`[${tp.code}] +${pr.dieValue} Blood`);
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `⚡ [${actorProf?.code ?? actorId}] Rend the World assigned: ${parts.join(", ")}.`
        );
      }

      // M8B.4: `Temporal Assassin` — Pick 2nd Charge Target vs Standard Charge
      if (ruleTag === "temporal_assassin_split") {
        popInterruptFrame(draft, { recordDedup: true });
        const assassinId = String(payload.assassinId ?? top.sourceUnitId);
        const primaryTargetId = String(payload.primaryTargetId ?? "");
        const act = draft.activeActivation;
        const assassinProf = findProfile(draft, assassinId);
        const primaryProf = findProfile(draft, primaryTargetId);
        let note = `[${assassinProf?.code ?? assassinId}] declined Temporal Assassin split — standard Charge → [${primaryProf?.code ?? primaryTargetId}].`;
        if (
          cleanPacket.optionId.startsWith("split:") &&
          act &&
          act.unitId === assassinId
        ) {
          const secondTargetId = cleanPacket.optionId.slice("split:".length);
          const secondProf = findProfile(draft, secondTargetId);
          if (secondProf) {
            act.appliedTriggers = act.appliedTriggers.filter(
              (t) => !t.startsWith("temporal_assassin_target2:")
            );
            act.appliedTriggers.push(`temporal_assassin_target2:${secondTargetId}`);
            act.chargeTargetIds = Array.from(
              new Set([primaryTargetId, secondTargetId])
            );
            note = `⏳ [${assassinProf?.code ?? assassinId}] split through time! Charge [${primaryProf?.code ?? primaryTargetId}] → Fight 1 → blink ≤1" to [${secondProf.code}] → Fight 2.`;
          }
        }
        // After Temporal Assassin split decision, check SKIRMISHER Evade on primary target
        if (
          primaryProf &&
          assassinProf &&
          act &&
          canUnitSkirmisherEvade(draft, ruleset, primaryProf.id)
        ) {
          const skirmFrame = buildSkirmisherDecideFrame({
            frameId: makeReactionId(draft, "int_skirm"),
            dedupKey: `skirmisher_evade:${draft.turn}:${assassinProf.id}:${primaryProf.id}:${draft.rngCursor ?? 0}`,
            chargerProfile: assassinProf,
            targetProfile: primaryProf,
            chargeAllowanceInches: act.moveAllowanceInches,
          });
          if (pushInterruptFrame(draft, skirmFrame)) {
            return succeed(`${note} [${primaryProf.code}] SKIRMISHER Evade available!`);
          }
        }
        return succeed(note);
      }

      // M8B.4: `Temporal Assassin` — Redeploy <= 1.0" of Target 2 and unlock 2nd Fight ACTION
      if (ruleTag === "temporal_assassin_redeploy") {
        const assassinId = String(payload.assassinId ?? top.sourceUnitId);
        const target2Id = String(payload.target2Id ?? "");
        const weaponId = String(payload.weaponId ?? "");
        const weaponSlotKey = String(payload.weaponSlotKey ?? "");
        const assassinProf = findProfile(draft, assassinId);
        const assassinU = draft.units[assassinId];
        const target2Prof = findProfile(draft, target2Id);
        const act = draft.activeActivation;

        if (
          cleanPacket.optionId === "skip_redeploy" ||
          !assassinProf ||
          !assassinU ||
          !target2Prof ||
          !draft.units[target2Id] ||
          isUnitNonBlocking(draft.units[target2Id], ruleset.statusFlags)
        ) {
          popInterruptFrame(draft, { recordDedup: true });
          if (act && act.unitId === assassinId) {
            if (!act.appliedTriggers.includes("temporal_assassin_completed")) {
              act.appliedTriggers.push("temporal_assassin_completed");
            }
            act.fightUsed = true;
          }
          return succeed(
            `[${assassinProf?.code ?? assassinId}] skipped Temporal Assassin 2nd timeline — Fight locked.`
          );
        }

        const dest =
          cleanPacket.evadeDestination ??
          findBestLegalTargetRingSpot(draft, ruleset, assassinId, target2Id, 1.0);
        if (!dest) {
          popInterruptFrame(draft, { recordDedup: true });
          if (act && act.unitId === assassinId) {
            if (!act.appliedTriggers.includes("temporal_assassin_completed")) {
              act.appliedTriggers.push("temporal_assassin_completed");
            }
            act.fightUsed = true;
          }
          return succeed(
            `[${assassinProf.code}] has no legal ≤1" space around [${target2Prof.code}] — 2nd Fight skipped.`
          );
        }
        const check = validateTargetRingRedeployDestination(
          draft,
          ruleset,
          assassinId,
          target2Id,
          dest,
          1.0
        );
        if (!check.ok) {
          return fail(check.reason ?? "Illegal Temporal Assassin redeploy destination.");
        }
        popInterruptFrame(draft, { recordDedup: true });
        assassinU.x = check.x;
        assassinU.y = check.y;
        assassinU.z = check.z;
        assassinU.rot = check.rot;
        if (act && act.unitId === assassinId) {
          act.fightUsed = false;
          act.fightWeaponsUsed = [];
          act.appliedTriggers = act.appliedTriggers.filter(
            (t) => !t.startsWith("temporal_assassin_phase2:")
          );
          act.appliedTriggers.push(`temporal_assassin_phase2:${target2Id}`);
          if (weaponId && !act.appliedTriggers.some((t) => t.startsWith("temporal_assassin_weapon:"))) {
            act.appliedTriggers.push(`temporal_assassin_weapon:${weaponId}`);
          }
          if (weaponSlotKey && !act.appliedTriggers.some((t) => t.startsWith("temporal_assassin_weapon_slot:"))) {
            act.appliedTriggers.push(`temporal_assassin_weapon_slot:${weaponSlotKey}`);
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `⏳ [${assassinProf.code}] blinked within 1" of [${target2Prof.code}] (${check.x.toFixed(
            1
          )}", ${check.y.toFixed(1)}") — resolve 2nd Fight ACTION!`
        );
      }

      // M8B.4: `Bow of Alamut` (`Temporal Slipstream`) — Optional <= 1.0" blink to wounded surviving target
      if (ruleTag === "temporal_slipstream") {
        const attackerId = String(payload.attackerId ?? top.sourceUnitId);
        const targetId = String(payload.targetId ?? "");
        const atkProf = findProfile(draft, attackerId);
        const atkU = draft.units[attackerId];
        const tgtProf = findProfile(draft, targetId);
        if (cleanPacket.optionId === "stay_put" || !atkProf || !atkU || !tgtProf) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed(
            `[${atkProf?.code ?? attackerId}] declined Temporal Slipstream and stayed put.`
          );
        }
        const dest =
          cleanPacket.evadeDestination ??
          findBestLegalTargetRingSpot(draft, ruleset, attackerId, targetId, 1.0);
        if (!dest) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed(
            `[${atkProf.code}] has no legal ≤1" space around [${tgtProf.code}] — stayed put.`
          );
        }
        const check = validateTargetRingRedeployDestination(
          draft,
          ruleset,
          attackerId,
          targetId,
          dest,
          1.0
        );
        if (!check.ok) {
          return fail(check.reason ?? "Illegal Temporal Slipstream destination.");
        }
        popInterruptFrame(draft, { recordDedup: true });
        atkU.x = check.x;
        atkU.y = check.y;
        atkU.z = check.z;
        atkU.rot = check.rot;
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `🏹 [${atkProf.code}] rode Temporal Slipstream to within 1" of [${tgtProf.code}] (${check.x.toFixed(
            1
          )}", ${check.y.toFixed(1)}")!`
        );
      }

      // M8B.4: `Time Slip` (Standard Miss & Retreat Free Strike Miss)
      if (ruleTag === "time_slip") {
        const assassinId = String(payload.assassinId ?? top.sourceUnitId);
        const isRetreatFs = Boolean(payload.isRetreatFreeStrike);
        const assassinProf = findProfile(draft, assassinId);
        const assassinU = draft.units[assassinId];

        if (cleanPacket.optionId === "stay_put" || !assassinProf || !assassinU) {
          popInterruptFrame(draft, { recordDedup: true });
          // If declined during interactive Retreat Free Strikes and 0 strikes remain, complete the staged Retreat!
          if (isRetreatFs) {
            const pendingFs = getPendingRetreatFreeStrike(draft);
            if (pendingFs && pendingFs.currentIndex >= pendingFs.strikesQueue.length) {
              draft.pendingReaction = null;
              const act = draft.activeActivation;
              if (assassinU && assassinProf) {
                const prevPos = { x: assassinU.x, y: assassinU.y, z: assassinU.z };
                const destRot = normalizeDegrees(pendingFs.destination.rot ?? assassinU.rot);
                const maxRemain =
                  act && act.unitId === assassinProf.id
                    ? Math.max(0.05, act.moveAllowanceInches - act.moveUsedInches)
                    : Math.max(
                        0.05,
                        computeStandardMoveAllowance(
                          assassinProf,
                          false,
                          assassinU.flags.includes("down"),
                          ruleset.catalog,
                          draft,
                          ruleset
                        )
                      );
                const evalPath = evaluateMovePath3D({
                  rawPoints: [
                    { x: assassinU.x, y: assassinU.y },
                    { x: pendingFs.destination.x, y: pendingFs.destination.y },
                  ],
                  startZ: assassinU.z,
                  rot: destRot,
                  base: assassinProf.base,
                  effHeight: getEffectiveSilhouetteHeight(
                    assassinProf,
                    assassinU,
                    ruleset.statusFlags
                  ),
                  maxMove: maxRemain,
                  effectiveMoveCharacteristic: maxRemain,
                  preferClimbDown: pendingFs.preferClimbDown,
                  fly: assassinProf.fly,
                  autoSnapZ: true,
                  clampToMove: true,
                  terrain: buildEffectiveMoveTerrainForUnit(draft, assassinProf, ruleset),
                  movementRules: ruleset.movement,
                  blockers: buildActiveBlockers(draft, ruleset, assassinProf.id),
                  board: draft.board,
                });
                assassinU.x = roundCoord(evalPath.landingPos.x);
                assassinU.y = roundCoord(evalPath.landingPos.y);
                assassinU.z = roundCoord(evalPath.landingZ);
                assassinU.rot = destRot;
                snapNonOverlappingSafe(draft, ruleset, assassinProf.id, prevPos);
                if (act && act.unitId === assassinProf.id) {
                  act.movementSlot = "retreat";
                  act.moveUsedInches = roundCoord(
                    Math.min(
                      act.moveAllowanceInches,
                      act.moveUsedInches + Math.max(0.01, evalPath.clampedEffectiveDist)
                    )
                  );
                }
              }
              return succeed(
                `[${assassinProf?.code ?? assassinId}] declined Time Slip and completed Retreat.`
              );
            }
          }
          return succeed(
            `[${assassinProf?.code ?? assassinId}] declined Time Slip and stayed put.`
          );
        }

        const dest =
          cleanPacket.evadeDestination ??
          findBestTimeSlipSpot(draft, ruleset, assassinId);
        if (!dest) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed(
            `[${assassinProf.code}] has no legal Time Slip spot (>1" from enemies) — stayed put.`
          );
        }
        const check = validateTimeSlipDestination(draft, ruleset, assassinId, dest);
        if (!check.ok) {
          return fail(check.reason ?? "Illegal Time Slip destination.");
        }
        popInterruptFrame(draft, { recordDedup: true });
        assassinU.x = check.x;
        assassinU.y = check.y;
        assassinU.z = check.z;
        assassinU.rot = check.rot;
        if (isRetreatFs) {
          // Sultanate p. 13: Time Slip on a Retreat Free Strike immediately ends the Retreat move!
          draft.pendingReaction = null;
          const act = draft.activeActivation;
          if (act && act.unitId === assassinId) {
            act.movementSlot = "retreat";
            act.moveUsedInches = act.moveAllowanceInches;
            act.moveActionClosed = true;
            if (
              !act.appliedTriggers.includes("first_action_charge") &&
              !act.appliedTriggers.includes("first_action_non_charge")
            ) {
              act.appliedTriggers.push("first_action_non_charge");
            }
          }
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          isRetreatFs
            ? `⏳ [${assassinProf.code}] Time Slipped ${check.centerDistInches.toFixed(
                1
              )}" to (${check.x.toFixed(1)}", ${check.y.toFixed(
                1
              )}") — Retreat move ended immediately (remaining Free Strikes canceled)!`
            : `⏳ [${assassinProf.code}] Time Slipped ${check.centerDistInches.toFixed(
                1
              )}" to (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")!`
        );
      }

      // M8B.4: `Secret Paths` Turn 2+ 4-Edge Battlefield Arrival
      if (ruleTag === "secret_paths_arrival") {
        const assassinId = String(payload.assassinId ?? top.sourceUnitId);
        const assassinProf = findProfile(draft, assassinId);
        const reserveEntry = draft.offBoardReserves?.[assassinId];
        if (!assassinProf || !reserveEntry) {
          popInterruptFrame(draft, { recordDedup: true });
          return fail("Secret Paths Assassin reserve entry missing.");
        }
        if (cleanPacket.optionId === "cannot_arrive_pass") {
          popInterruptFrame(draft, { recordDedup: true });
          reserveEntry.blockedTurn = draft.turn;
          if (draft.scenarioState?.phase === "activation") {
            const opp = oppositeSide(assassinProf.side);
            if (hasUnactivatedUnitsForSide(draft, ruleset, opp)) {
              draft.activeSide = opp;
            }
          }
          return succeed(
            `🌑 [${assassinProf.code}] could not arrive via Secret Paths on Turn ${draft.turn} (all edges blocked >8") — remains in reserve.`
          );
        }

        const dest =
          cleanPacket.evadeDestination ??
          findBestSecretPathsArrivalSpot(draft, ruleset, descriptor, assassinProf);
        if (!dest) {
          popInterruptFrame(draft, { recordDedup: true });
          reserveEntry.blockedTurn = draft.turn;
          return succeed(
            `🌑 [${assassinProf.code}] has 0 legal edge spots on Turn ${draft.turn} — remains in Secret Paths reserve.`
          );
        }
        const check = validateSecretPathsArrivalDestination(
          draft,
          ruleset,
          descriptor,
          assassinId,
          dest
        );
        if (!check.ok) {
          return fail(check.reason ?? "Illegal Secret Paths arrival position.");
        }
        popInterruptFrame(draft, { recordDedup: true });
        if (draft.offBoardReserves) {
          delete draft.offBoardReserves[assassinId];
          if (Object.keys(draft.offBoardReserves).length === 0) {
            delete draft.offBoardReserves;
          }
        }
        const cls = descriptor.classifyDeploymentUnit(draft, ruleset, assassinProf);
        const initFlags: string[] = [];
        if (unitHasHashashinLeaf(assassinProf, ruleset.catalog)) {
          initFlags.push("hashashin_leaf_active");
        }
        if (
          unitHasElixirOfAlKhidr(assassinProf, ruleset.catalog) &&
          !resolveEffectiveUnitKeywords(
            draft,
            ruleset.catalog,
            resolveUnitEffectiveFactionId(draft, ruleset.catalog, assassinProf),
            assassinProf
          ).has("ARTIFICIAL")
        ) {
          initFlags.push("elixir_active");
        }
        draft.units[assassinId] = {
          x: check.x,
          y: check.y,
          z: check.z,
          rot: check.rot,
          markers: { ...(cls.initialMarkers ?? {}) },
          flags: initFlags,
          ...(Object.keys(cls.boundAmmunitionMap).length > 0
            ? { boundAmmunition: { ...cls.boundAmmunitionMap } }
            : {}),
        };
        // Immediately start the Assassin's normal Activation!
        const bannerTag = findOpposingBannerOfDesertWindBearer(draft, ruleset, assassinId)
          ? "banner_desert_wind_sandstorm"
          : "banner_desert_wind_clear";
        draft.activeActivation = {
          unitId: assassinId,
          beganActivationDown: false,
          refereeOverride: false,
          downDecision: "stood_free",
          stoodUpFromDown: false,
          movementSlot: null,
          moveAllowanceInches: computeStandardMoveAllowance(
            assassinProf,
            false,
            false,
            ruleset.catalog,
            draft,
            ruleset
          ),
          moveUsedInches: 0,
          moveActionClosed: false,
          moveStartPose: { x: check.x, y: check.y, rot: check.rot },
          declaredChargeTargetId: null,
          chargeSucceeded: null,
          chargeTargetIds: [],
          chargeBonusRoll: null,
          dashAttempted: false,
          dashPassed: false,
          dashFailedEndPending: false,
          dashAllowanceInches: computeDashMoveAllowance(
            assassinProf,
            ruleset,
            false,
            draft.rosters[assassinProf.side].faction,
            false,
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
          appliedTriggers: [bannerTag, "secret_paths_arrived"],
        };
        if (draft.scenarioState?.sideFirstActivationTaken) {
          draft.scenarioState.sideFirstActivationTaken[assassinProf.side] = true;
        }
        hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
        return succeed(
          `🌑 [${assassinProf.code}] emerged from Secret Paths at (${check.x.toFixed(
            1
          )}", ${check.y.toFixed(1)}") — Activation started!`
        );
      }

      // M8B.4: `Silahdar` `Rapid Redeployment` (Defenders of the Iron Wall p. 19)
      if (ruleTag === "rapid_redeploy") {
        const phase = String(payload.phase ?? "pick_unit");
        const silahdarId = String(payload.silahdarId ?? top.actorUnitId ?? "");
        const silahdarProf = findProfile(draft, silahdarId);
        if (cleanPacket.optionId === "skip_rapid_redeploy" || !silahdarProf) {
          popInterruptFrame(draft, { recordDedup: true });
          return succeed("Skipped Silahdar Rapid Redeployment.");
        }
        if (phase === "pick_unit" && cleanPacket.optionId.startsWith("pick:")) {
          const pickedId = cleanPacket.optionId.slice("pick:".length);
          const pickedProf = findProfile(draft, pickedId);
          if (!pickedProf || !draft.units[pickedId]) {
            return fail("Selected Rapid Redeployment model is not deployed.");
          }
          replaceTopInterruptFrame(
            draft,
            buildRapidRedeployPlaceFrame({
              frameId: top.frameId,
              dedupKey: top.dedupKey,
              silahdarProfile: silahdarProf,
              targetProfile: pickedProf,
            })
          );
          return succeed(
            `🔁 Rapid Redeployment: pick a new Deployment Zone spot for [${pickedProf.code}].`
          );
        }
        if (phase === "place") {
          const targetUnitId = String(payload.targetUnitId ?? top.sourceUnitId);
          const targetProf = findProfile(draft, targetUnitId);
          const targetU = draft.units[targetUnitId];
          if (!targetProf || !targetU) {
            popInterruptFrame(draft, { recordDedup: true });
            return fail("Rapid Redeployment target unit missing.");
          }
          const dest = cleanPacket.evadeDestination;
          if (!dest) {
            popInterruptFrame(draft, { recordDedup: true });
            return succeed(`[${targetProf.code}] kept its current position.`);
          }
          // Temporarily remove unit to validate standard DZ placement at new spot
          const savedU = structuredClone(targetU);
          delete draft.units[targetUnitId];
          const prevWave = draft.scenarioState?.deployment?.wave;
          if (draft.scenarioState?.deployment) {
            draft.scenarioState.deployment.wave = "standard";
          }
          const check = validateDeploymentPlacement(draft, ruleset, descriptor, {
            unitId: targetUnitId,
            x: dest.x,
            y: dest.y,
            z: dest.z,
            rot: dest.rot ?? savedU.rot,
            ignoreTurnOrder: true,
            useNormalFallback: true,
          });
          if (draft.scenarioState?.deployment && prevWave) {
            draft.scenarioState.deployment.wave = prevWave;
          }
          if (!check.ok) {
            draft.units[targetUnitId] = savedU;
            return fail(check.reason);
          }
          popInterruptFrame(draft, { recordDedup: true });
          draft.units[targetUnitId] = {
            ...savedU,
            x: roundCoord(dest.x),
            y: roundCoord(dest.y),
            z: roundCoord(check.z),
            rot: roundCoord(check.rot),
          };
          hooks.onUnitMarkersOrFlagsChanged?.({ draft, before: state, ruleset });
          return succeed(
            `🔁 Rapid Redeployment moved [${targetProf.code}] to (${roundCoord(
              dest.x
            ).toFixed(1)}", ${roundCoord(dest.y).toFixed(1)}").`
          );
        }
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
