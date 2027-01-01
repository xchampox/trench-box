import {
  computeStraightLinePullDestination,
  evaluateAttackTargetLegality,
  getInjuryKeepCount,
  resolveBlastAndScatterTargets,
  resolveCombatActionRoll,
  resolveShootingIntoMeleePreRoll,
  resolveTargetInjury,
  type ResolvedBlastOutcome,
  type ResolvedCombatActionRoll,
  type ResolvedTargetInjury,
} from "../../../engine/combat";
import {
  computeLoS25D,
  computePointToPointLoS25D,
  detectLedgeDropOffProximity,
  distanceToPolygonEdges,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInPolygon,
  roundCoord,
  type UnitFootprint3D,
} from "../../../engine/geometry";
import {
  resolveSafeLedgeOrDisplacementLanding,
  sanitizeLedgeDropOffLanding,
} from "../../../engine/matchLoop";
import type {
  CombatLogEntry,
  CombatLogTargetSummary,
  LedgeDropProximity,
  MatchState,
  RollLogEntry,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import { isActiveJointActivationNonRisky } from "../fireteamRules";
import {
  collectUnitTraitTokens,
  getSideCritThreshold,
  validateSinDeductions,
} from "../activationRules";
import {
  bestialSkinCloakTurnFlag,
  hasBrandOfMolochFreeSpell,
  isBestialSkinCloakAvailableThisTurn,
} from "../goeticRules";
import {
  computeUnitWeregildAndStats,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  evaluateUnitStuntModifiers,
  executeV1LedgeKnockdown,
} from "../stuntRules";
import {
  evaluatePassiveRangedKeywords,
  getElevatedRangedDiceBonus,
  unitHasApollyonsEmber,
  unitHasSevereNerveDamage,
} from "../passiveModifiers";
import {
  evaluateBellyOfTheBeastBloodRetaliation,
  evaluateCoinSongBlessingGain,
  evaluateEaterOfTheFleshBloodHeal,
  evaluateExterminansOmniumSinGain,
  evaluateOmniaDevorandaDownSinGain,
  evaluateOmniaDevorandaMeleeDownSinGain,
  evaluatePotestasNegataSinRecipients,
  evaluateTargetWeregildStatus,
  evaluateWoundedPrideBloodReflection,
  findOpposingDisturbingPresenceWarlock,
  findOpposingLanxCiborumBearer,
  is40BoreRingGunWeapon,
  isAvaritianAuditActiveForAttacker,
  isJawsOfIronWeapon,
  isRuinousPernachWeapon,
  sideHasOverindulgence,
} from "../factions/courtPassives";
import {
  attackInflictsInfectionMarkers,
  evaluateAmalgamAbsorbTriggers,
  evaluateBlackGrailPostInjuryHooks,
  getOpponentSpendableSuccessRollPools,
  getTargetInjuryMarkerPool,
  resolveOpponentSuccessRollMarkerSpend,
  resolveTargetInjuryMarkerSpend,
} from "../factions/blackGrailPassives";
import {
  evaluatePrizeSpecimensBlessingGain,
  unitHasGures,
  unitHasMarksmanshipOfIronWall,
} from "../factions/ironSultanatePassives";
import {
  rollMeltArmourInjuryDice,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasEireBerserker,
  unitHasSupremePontiffsCrucifix,
} from "../factions/newAntiochPassives";
import {
  findDarkBlessingRecipient,
  findFriendlyArmourOfCobarBearers,
  findHellboundSoulContractVictims,
  shouldTriggerChosenSonsTough,
  STEALTH_FLAGS,
  unitHasCoinHammerWeapon,
  unitHasStealthFlag,
  unitHasTheMarkOfCain,
} from "../factions/hereticLegionPassives";
import {
  resolveKnightlyCodeKillEffect,
  shouldPenitentsPhylacteryPlaceExtraBlood,
  shouldTrenchantGaleroGrantPreInjuryBlessing,
  shouldTriggerBlessedMillstoneUnburden,
  unitHasActiveSacrificialLamb,
  unitHasPilgrimBloodMarkerImmunity,
} from "../factions/trenchPilgrimsPassives";
import {
  computeNecroticGazeBloodDelta,
  isGoeticWarlockInHereticWarband,
  shouldFoundGuiltyPlaceExtraBlood,
} from "../factions/mercenariesPassives";
import {
  findUnitProfile,
  listAllBoardUnits,
} from "./keywordsAndArmour";
import {
  type UnitCombatActionOption,
  planDefaultSinDeductions,
  buildStateWithPendingSinDeltas,
} from "./actionExtractor";
import {
  type PerTargetInjuryModifiers,
  type CombatAttackToggles,
  applyLyingKnifeMercurialBlade,
  buildTargetDefenseProfile,
  resolveEffectiveTenderiserMaulMode,
  evaluateAttack,
} from "./previewAndOdds";
import {
  resolveRulesetForcedDisplacement,
  type RulesetForcedDisplacementResult,
} from "./forcedDisplacement";

/* ============================================================================
 * Deterministic Combat Sub-Attack Executor (Produces Atomic State Commit Plan)
 * ========================================================================== */

export interface PerTargetInjuryDecision {
  useBloodbath?: boolean;
  extraBloodDiceSpent?: number;
  extraInfectionDiceSpent?: number;
  targetBlessingSpent?: number;
  manualInjuryDiceMod?: number;
  manualFlatInjuryMod?: number;
  serpentMoonSinSpent?: 0 | 2 | 4 | 6;
  serpentMoonAlreadyPaid?: boolean;
  serpentMoonSinDeductions?: readonly { unitId: string; amount: number }[];
  oracleBeastCloakUsed?: boolean;
  oracleCloakSinDeductions?: readonly { unitId: string; amount: number }[];
  mortalSufferingSinConverted?: number;
  mortalSufferingRecipientId?: string;
  perversionSinStripped?: number;
  naamahriteOpponentIgnoreArmour?: boolean;
  tormentorPullInches?: number;
  lancePullInches?: number;
  forcedMoveDistanceOverride?: number;
  manualInjuryDice?: readonly number[] | null;
  manualLedgeSaveDice?: readonly number[] | null;
  manualLedgeFallInjuryDice?: readonly number[] | null;
  manualPullFallInjuryDice?: readonly number[] | null;
}

export interface PendingManualLedgeCheck {
  unitId: string;
  code: string;
  name: string;
  ledge: LedgeDropProximity;
  saveDiceMod: number;
  saveBadges: string[];
  immuneToFallInjury: boolean;
  fallInjuryDiceMod: number;
}

export interface PreComputedCombatHitSlot {
  unitId: string;
  isPrimaryCritEligible: boolean;
  getsDirectOrScatterBaseBonus: boolean;
  isFriendlySplash: boolean;
  isMeleeChainSplash: boolean;
  /** True once Hit-Swap eligibility has been checked/resolved for this slot. */
  hitSwapChecked?: boolean;
  /** Optional note appended to target combat log notes when redirected via Hit-Swap. */
  hitSwapNote?: string;
}

export interface PreComputedCombatStep1 {
  actionRoll: ResolvedCombatActionRoll;
  meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"];
  effectiveTargetUnitId: string | null;
  blastOutcome: ResolvedBlastOutcome | null;
  hitSlots: PreComputedCombatHitSlot[];
  consumesCharmOfAcedia: boolean;
  consumesTaediumRisky: boolean;
  usedDivingCharge?: boolean;
  usedLongRangeModifier?: boolean;
  usedDefendedObstacle?: boolean;
  wasRiskyRoll?: boolean;
  appliedActivationTriggerKeys?: string[];
  marksOmniaDevorandaMeleeDown?: boolean;
  skipTrenchantGaleroPreBlessingIds?: string[];
}

export interface ExecuteCombatSubAttackInput {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  targetUnitId?: string | null;
  /** Additional targets for multi-target roll-less spells like Raining Blood (2-3 Sin). */
  extraTargetUnitIds?: readonly string[];
  targetPoint?: { x: number; y: number; z: number } | null;
  toggles?: CombatAttackToggles;
  scatterAngleDeg?: number;
  /** JSON-serializable per-target injury modifiers keyed by target `unitId`. */
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  perTargetDecisions?: Readonly<Record<string, PerTargetInjuryDecision>>;
  sinDeductionsOverride?: readonly {
    unitId: string;
    amount: number;
    markerId?: "sin" | "blood";
  }[];
  bloodMagicSinDeductions?: readonly { unitId: string; amount: number }[];
  manualRedirectDie?: number | null;
  preferredRedirectFriendlyId?: string | null;
  manualActionDice?: readonly number[] | null;
  subAttackIndex?: number;
  subAttackTotal?: number;
  /** When true (Manual Physical Dice UI), pauses before committing if a standing <=1.0" ledge target was knocked Down without manualLedgeSaveDice filled yet. */
  pauseBeforeUnfilledManualLedgeChecks?: boolean;
  /** When true (interactive multi-step combat), defers standing-to-Down <=1.0" ledge checks into `deferredLedgeChecks` instead of auto-rolling immediately. */
  deferInteractiveLedgeChecks?: boolean;
  /** When true (multi-step Step 2->3 flow), defers Parasite Host Blood/Infection removal to Step 3 choice. */
  deferParasiteHostToPostDamage?: boolean;
  /** When true (multi-step Step 2->3 flow), defers human Blessed Millstone / Knightly Code kill choices to Step 3. */
  deferPilgrimKillChoicesToPostDamage?: boolean;
  /** When provided by multiStepCombat Step 2, skips Step 1 roll/costs and resolves Injury & Riders directly from locked Step 1 hits. */
  preComputedStep1?: PreComputedCombatStep1;
  rng?: () => number;
}

export interface UnitCombatStateDelta {
  unitId: string;
  markerDeltas: Record<string, number>;
  addFlags: string[];
  removeFlags: string[];
  setOracleCloakUsedTurn?: number;
  movedTo?: { x: number; y: number; z: number };
  forcedMovedByUnitId?: string;
  triggersRetreatFreeStrikes?: boolean;
}

export interface DeferredLedgeFallCheckPlan {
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

export interface ExecutedCombatSubAttackPlan {
  legal: boolean;
  illegalReason: string | null;
  actionRoll: ResolvedCombatActionRoll | null;
  meleeRedirect: {
    rolled: boolean;
    die: number;
    redirectedToUnitId: string | null;
    redirectedToLabel: string | null;
    autoFailed: boolean;
  } | null;
  blastOutcome: ResolvedBlastOutcome | null;
  targetInjuries: Array<{
    targetProfile: UnitProfile;
    isFriendlySplash: boolean;
    isMeleeChainSplash: boolean;
    injury: ResolvedTargetInjury;
    pulledTo?: { x: number; y: number; z: number; movedInches: number } | null;
    forcedMoveTelemetry?: string | null;
  }>;
  unitDeltas: UnitCombatStateDelta[];
  removedTerrainIds?: string[];
  endsAttackerActivationReason: string | null;
  marksReloadEndAfterSequence: boolean;
  setsCharmOfAcediaPending: boolean;
  consumesCharmOfAcedia: boolean;
  consumesTaediumRisky: boolean;
  consumesDivingChargeBonus?: boolean;
  marksOmniaDevorandaMeleeDown?: boolean;
  appliedActivationTriggerKeys?: string[];
  bloodMagicCastSpent?: boolean;
  pendingManualLedgeChecks?: PendingManualLedgeCheck[];
  deferredLedgeChecks?: DeferredLedgeFallCheckPlan[];
  subAttackIndex: number;
  subAttackTotal: number;
  nextSubAttackRecommended: boolean;
  combatLogEntry: CombatLogEntry;
  rollLogEntries: RollLogEntry[];
}

function getOrCreateDelta(
  map: Map<string, UnitCombatStateDelta>,
  unitId: string
): UnitCombatStateDelta {
  let d = map.get(unitId);
  if (!d) {
    d = {
      unitId,
      markerDeltas: {},
      addFlags: [],
      removeFlags: [],
    };
    map.set(unitId, d);
  }
  return d;
}

function addMarkerDelta(
  d: UnitCombatStateDelta,
  markerId: string,
  delta: number
): void {
  if (delta === 0) return;
  d.markerDeltas[markerId] = (d.markerDeltas[markerId] ?? 0) + delta;
}

function makeCombatId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

export function executeCombatSubAttack(
  input: ExecuteCombatSubAttackInput
): ExecutedCombatSubAttackPlan {
  const { state, ruleset, attackerId } = input;
  const rawToggles = input.toggles ?? {};
  const rng = input.rng ?? Math.random;
  const subIdx = input.subAttackIndex ?? 1;
  const targetProfForKnife = input.targetUnitId
    ? findUnitProfile(state, input.targetUnitId)
    : undefined;
  const lyingKnifeResolved = input.action.isLyingKnife
    ? applyLyingKnifeMercurialBlade(
        input.action,
        ruleset.catalog,
        targetProfForKnife,
        rawToggles.lyingKnifeCopiedKeyword
      )
    : null;
  const action = lyingKnifeResolved ? lyingKnifeResolved.action : input.action;
  const effectiveMaul = action.isTenderiserMaul
    ? resolveEffectiveTenderiserMaulMode({
        state,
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

  const deltaMap = new Map<string, UnitCombatStateDelta>();
  const rollLogEntries: RollLogEntry[] = [];

  // Self-buff spell: Charm of Acedia (no target required)
  if (action.isCharmOfAcedia) {
    const attackerProfile = findUnitProfile(state, attackerId)!;
    const isFreeMoloch =
      action.freeByBrandOfMoloch || hasBrandOfMolochFreeSpell(state, attackerId);
    const sinCost = isFreeMoloch ? 0 : action.sinCostFixed ?? 1;
    const sinDeductions =
      sinCost > 0
        ? input.sinDeductionsOverride ??
          planDefaultSinDeductions(
            state,
            ruleset,
            attackerProfile.side,
            attackerId,
            sinCost
          ).deductions
        : [];
    for (const sd of sinDeductions) {
      const donorMarker =
        sd.markerId ??
        (isGoeticWarlockInHereticWarband(state, ruleset.catalog, attackerProfile)
          ? "blood"
          : "sin");
      addMarkerDelta(getOrCreateDelta(deltaMap, sd.unitId), donorMarker, -sd.amount);
    }

    const logEntry: CombatLogEntry = {
      id: makeCombatId("cbt"),
      timestamp: Date.now(),
      turn: state.turn,
      kind: "spell",
      attackerId,
      attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
      weaponOrSpellLabel: action.shortLabel,
      targetLabel: "Self",
      actionOutcome: "NO_ROLL",
      targets: [],
    };

    return {
      legal: true,
      illegalReason: null,
      actionRoll: null,
      meleeRedirect: null,
      blastOutcome: null,
      targetInjuries: [],
      unitDeltas: [...deltaMap.values()],
      endsAttackerActivationReason: null,
      marksReloadEndAfterSequence: false,
      setsCharmOfAcediaPending: true,
      consumesCharmOfAcedia: false,
      consumesTaediumRisky: false,
      subAttackIndex: 1,
      subAttackTotal: 1,
      nextSubAttackRecommended: false,
      combatLogEntry: logEntry,
      rollLogEntries: [],
    };
  }

  // Convert 1-based executor `subAttackIndex` strictly at the wrapper boundary into 0-based `evaluateAttack`
  const subIdx0 = Math.max(0, Math.trunc(subIdx - 1));
  const preview = evaluateAttack({
    state,
    ruleset,
    attackerId,
    action,
    targetUnitId: input.targetUnitId,
    targetPoint: input.targetPoint,
    toggles,
    subAttackIndex: subIdx0,
  });

  if (!preview || !preview.legality.legal) {
    const fallbackAtk = findUnitProfile(state, attackerId);
    const reason = preview?.legality.reason ?? "Invalid attack configuration.";
    return {
      legal: false,
      illegalReason: reason,
      actionRoll: null,
      meleeRedirect: null,
      blastOutcome: null,
      targetInjuries: [],
      unitDeltas: [],
      endsAttackerActivationReason: null,
      marksReloadEndAfterSequence: false,
      setsCharmOfAcediaPending: false,
      consumesCharmOfAcedia: false,
      consumesTaediumRisky: false,
      subAttackIndex: subIdx,
      subAttackTotal: subTotal,
      nextSubAttackRecommended: false,
      combatLogEntry: {
        id: makeCombatId("cbt"),
        timestamp: Date.now(),
        turn: state.turn,
        kind: action.actionMode,
        attackerId,
        attackerLabel: fallbackAtk
          ? `[${fallbackAtk.code}] ${fallbackAtk.name}`
          : attackerId,
        weaponOrSpellLabel: action.shortLabel,
        targetLabel: "Illegal Target",
        targets: [],
      },
      rollLogEntries: [],
    };
  }

  const { attackerProfile, attackerState } = preview;
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state,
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

  // 1. Deduct attacker pre-roll markers & Sin costs (only deduct spell base Sin on subAttackIndex === 1)
  const preStep1 = input.preComputedStep1 ?? null;
  let remainingOverrideForBloodMagic: { unitId: string; amount: number }[] = [];
  let effectiveTargetUnit = preview.targetUnit;
  let effectiveActionDiceMod = preview.totalActionDiceMod;
  let meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"] = null;
  let consumesCharm = false;
  let consumesTaedium = false;
  let actionRoll: ResolvedCombatActionRoll;
  let marksOmniaDevorandaMeleeDown = false;
  const appliedActivationTriggerKeys: string[] = [];
  const puntGunOverchargeExecuted = Boolean(
    action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
  );

  interface ResolvedHitSlot {
    profile: UnitProfile;
    state: UnitState;
    isPrimaryCritEligible: boolean;
    getsDirectOrScatterBaseBonus: boolean;
    isFriendlySplash: boolean;
    isMeleeChainSplash: boolean;
    hitSwapNote?: string;
  }

  const hitSlots: ResolvedHitSlot[] = [];
  let blastOutcome: ResolvedBlastOutcome | null = null;
  const allUnits = listAllBoardUnits(state);

  if (preStep1) {
    actionRoll = preStep1.actionRoll;
    meleeRedirect = preStep1.meleeRedirect;
    blastOutcome = preStep1.blastOutcome;
    consumesCharm = preStep1.consumesCharmOfAcedia;
    consumesTaedium = preStep1.consumesTaediumRisky;
    marksOmniaDevorandaMeleeDown = Boolean(preStep1.marksOmniaDevorandaMeleeDown);
    if (preStep1.appliedActivationTriggerKeys?.length) {
      appliedActivationTriggerKeys.push(...preStep1.appliedActivationTriggerKeys);
    }
    if (preStep1.effectiveTargetUnitId) {
      const ep = findUnitProfile(state, preStep1.effectiveTargetUnitId);
      const es = ep ? state.units[ep.id] : undefined;
      if (ep && es) {
        effectiveTargetUnit = { profile: ep, state: es };
      }
    }
    for (const hs of preStep1.hitSlots) {
      const hp = findUnitProfile(state, hs.unitId);
      const hst = hp ? state.units[hp.id] : undefined;
      if (!hp || !hst || isUnitNonBlocking(hst, ruleset.statusFlags)) continue;
      hitSlots.push({
        profile: hp,
        state: hst,
        isPrimaryCritEligible: hs.isPrimaryCritEligible,
        getsDirectOrScatterBaseBonus: hs.getsDirectOrScatterBaseBonus,
        isFriendlySplash: hs.isFriendlySplash,
        isMeleeChainSplash: hs.isMeleeChainSplash,
        ...(hs.hitSwapNote ? { hitSwapNote: hs.hitSwapNote } : {}),
      });
    }
  } else {
  const atkBlessSpent = Math.max(
    0,
    Math.min(
      attackerState.markers.blessing ?? 0,
      Math.round(toggles.attackerBlessingSpent ?? 0)
    )
  );
  if (atkBlessSpent > 0) {
    addMarkerDelta(
      getOrCreateDelta(deltaMap, attackerId),
      "blessing",
      -atkBlessSpent
    );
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
    state,
    profile: attackerProfile,
    uState: attackerState,
    catalog: ruleset.catalog,
    isMeleeAttack: action.isMeleeAttack,
    isBloodBlocked: immuneToBloodPenalty,
  });
  const oppSideForResolveOverindulgence: Side =
    attackerProfile.side === "south" ? "north" : "south";
  const oppHasResolveOverindulgence = sideHasOverindulgence(
    state,
    ruleset.catalog,
    oppSideForResolveOverindulgence,
    input.targetUnitId ? findUnitProfile(state, input.targetUnitId) ?? null : null
  );
  const atkSplit = toggles.forbidEnemyMarkerDebuffs
    ? { bloodSpent: 0, infectionSpent: 0 }
    : resolveOpponentSuccessRollMarkerSpend({
        pools: atkPools,
        requestedBlood: toggles.attackerBloodSpentByOpponent,
        requestedInfection: toggles.attackerInfectionSpentByOpponent,
        oppHasOverindulgence: oppHasResolveOverindulgence,
      });
  if (atkSplit.bloodSpent > 0) {
    addMarkerDelta(
      getOrCreateDelta(deltaMap, attackerId),
      "blood",
      -atkSplit.bloodSpent
    );
  }
  if (atkSplit.infectionSpent > 0) {
    addMarkerDelta(
      getOrCreateDelta(deltaMap, attackerId),
      "infection",
      -atkSplit.infectionSpent
    );
  }

  const baseMolochFreeOuter = Boolean(
    subIdx === 1 &&
      (action.sinCostFixed ?? 0) > 0 &&
      (action.freeByBrandOfMoloch || hasBrandOfMolochFreeSpell(state, attackerId))
  );
  const bhMolochFreeOuter = Boolean(
    !baseMolochFreeOuter &&
      toggles.useBlackHeart &&
      preview.blackHeartAvailable &&
      preview.effectiveRollKind === "2d6" &&
      preview.blackHeartFreeByMoloch
  );
  const baseMolochFree = baseMolochFreeOuter;
  const bhMolochFree = bhMolochFreeOuter;
  let preRollSinCostToPay =
    subIdx === 1 ? (baseMolochFree ? 0 : action.sinCostFixed ?? 0) : 0;
  if (
    toggles.useBlackHeart &&
    preview.blackHeartAvailable &&
    preview.effectiveRollKind === "2d6" &&
    !bhMolochFree
  ) {
    preRollSinCostToPay += 1;
  }

  // Bestial Skin Cloak (Rulebook p. 68, 1/Turn): mark used if applied to Melee Hit or Melee Injury
  const bestialCloakReady = isBestialSkinCloakAvailableThisTurn(
    state,
    attackerProfile,
    attackerState,
    ruleset.catalog
  );
  if (
    bestialCloakReady &&
    action.isMeleeAttack &&
    action.actionMode !== "torture" &&
    (toggles.useBestialSkinCloakHit || toggles.useBestialSkinCloakInjury)
  ) {
    const aDelta = getOrCreateDelta(deltaMap, attackerId);
    const bFlag = bestialSkinCloakTurnFlag(state.turn);
    if (!aDelta.addFlags.includes(bFlag)) {
      aDelta.addFlags.push(bFlag);
    }
  }

  // Carry any unused portion of `sinDeductionsOverride` forward to Blood Magic (e.g. normal weapon + Blood Magic)
  if (input.sinDeductionsOverride && input.sinDeductionsOverride.length > 0) {
    const cleanOverride = input.sinDeductionsOverride
      .filter((d) => d.amount > 0)
      .map((d) => ({ unitId: d.unitId, amount: Math.round(d.amount) }));
    const overrideTotal = cleanOverride.reduce((s, d) => s + d.amount, 0);
    if (preRollSinCostToPay > 0) {
      const checkPre = validateSinDeductions(
        state,
        ruleset,
        attackerProfile.side,
        attackerId,
        Math.min(preRollSinCostToPay, overrideTotal),
        cleanOverride
      );
      if (!checkPre.ok) {
        return {
          legal: false,
          illegalReason: checkPre.reason ?? "Invalid Sin donor allocation.",
          actionRoll: null,
          meleeRedirect: null,
          blastOutcome: null,
          targetInjuries: [],
          unitDeltas: [],
          endsAttackerActivationReason: null,
          marksReloadEndAfterSequence: false,
          setsCharmOfAcediaPending: false,
          consumesCharmOfAcedia: false,
          consumesTaediumRisky: false,
          subAttackIndex: subIdx,
          subAttackTotal: subTotal,
          nextSubAttackRecommended: false,
          combatLogEntry: {
            id: makeCombatId("cbt"),
            timestamp: Date.now(),
            turn: state.turn,
            kind: action.actionMode,
            attackerId,
            attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
            weaponOrSpellLabel: action.shortLabel,
            targetLabel: "Illegal Sin Donor",
            targets: [],
          },
          rollLogEntries: [],
        };
      }
      let remPre = preRollSinCostToPay;
      const defaultPreMarker = isGoeticWarlockInHereticWarband(
        state,
        ruleset.catalog,
        attackerProfile
      )
        ? "blood"
        : "sin";
      for (const sd of checkPre.deductions) {
        const take = Math.min(remPre, sd.amount);
        if (take > 0) {
          addMarkerDelta(
            getOrCreateDelta(deltaMap, sd.unitId),
            sd.markerId ?? defaultPreMarker,
            -take
          );
          remPre -= take;
        }
        const leftover = sd.amount - take;
        if (leftover > 0) {
          remainingOverrideForBloodMagic.push({
            unitId: sd.unitId,
            amount: leftover,
          });
        }
      }
      if (remPre > 0) {
        const stateAfterPartial = buildStateWithPendingSinDeltas(
          state,
          ruleset,
          deltaMap
        );
        const topUp = planDefaultSinDeductions(
          stateAfterPartial,
          ruleset,
          attackerProfile.side,
          attackerId,
          remPre
        );
        for (const sd of topUp.deductions) {
          addMarkerDelta(
            getOrCreateDelta(deltaMap, sd.unitId),
            sd.markerId ?? defaultPreMarker,
            -sd.amount
          );
        }
      }
    } else {
      remainingOverrideForBloodMagic = cleanOverride;
    }
  } else if (preRollSinCostToPay > 0) {
    const sinDeductions = planDefaultSinDeductions(
      state,
      ruleset,
      attackerProfile.side,
      attackerId,
      preRollSinCostToPay
    ).deductions;
    for (const sd of sinDeductions) {
      const donorMarker =
        sd.markerId ??
        (isGoeticWarlockInHereticWarband(state, ruleset.catalog, attackerProfile)
          ? "blood"
          : "sin");
      addMarkerDelta(getOrCreateDelta(deltaMap, sd.unitId), donorMarker, -sd.amount);
    }
  }

  // Satchel Charge `Heavy Explosive` & Rocket-Propelled Grenade `Disposable Rocket`:
  // once used (including miss/scatter/fumble/redirect auto-fail), expended for rest of match.
  // Standard grenades (Frag, Gas, Incendiary, Molotov, Holy, Parasite, Warcross, Jaws of Iron, Demonic Aura)
  // are reusable every Turn per Rulebook p. 38 and are NEVER consumed here.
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

  // Making a Ranged Attack (including PISTOL in melee & redirected auto-fail) breaks Hide/Fade stealth immediately
  if (action.isRangedAttack && unitHasStealthFlag(attackerState)) {
    const atkDelta = getOrCreateDelta(deltaMap, attackerId);
    for (const sFlag of STEALTH_FLAGS) {
      if (
        attackerState.flags.includes(sFlag) &&
        !atkDelta.removeFlags.includes(sFlag)
      ) {
        atkDelta.removeFlags.push(sFlag);
      }
    }
  }

  // 2. Shooting into Melee Pre-Roll (1D6: 1-3 redirects to friendly within 1" in LoS/range, or auto-fails)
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

      const puntOverchargeAutoFail = Boolean(
        action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
      );
      if (
        puntOverchargeAutoFail &&
        !unitHasEireBerserker(attackerProfile, ruleset.catalog) &&
        !unitHasPilgrimBloodMarkerImmunity(attackerProfile, ruleset.catalog)
      ) {
        if (
          unitHasActiveSacrificialLamb(
            attackerProfile,
            attackerState,
            ruleset.catalog
          )
        ) {
          const aDelta = getOrCreateDelta(deltaMap, attackerId);
          if (!aDelta.addFlags.includes("sacrificial_lamb_spent")) {
            aDelta.addFlags.push("sacrificial_lamb_spent");
          }
        } else {
          addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
        }
      }

      const marksReload =
        action.parsed.hasReload ||
        Boolean(action.canExcruciate && toggles.useExcruciate) ||
        puntOverchargeAutoFail ||
        Boolean(action.canAutocannonFullAuto && toggles.useAutocannonFullAuto);

      const targetLabel = preview.targetUnit
        ? `[${preview.targetUnit.profile.code}] ${preview.targetUnit.profile.name}`
        : "Target";

      return {
        legal: true,
        illegalReason: null,
        actionRoll: null,
        meleeRedirect,
        blastOutcome: null,
        targetInjuries: [],
        unitDeltas: [...deltaMap.values()],
        endsAttackerActivationReason: puntOverchargeAutoFail
          ? "Punt Gun Overcharge completed"
          : null,
        marksReloadEndAfterSequence: marksReload && subIdx >= subTotal,
        setsCharmOfAcediaPending: false,
        consumesCharmOfAcedia: false,
        consumesTaediumRisky: false,
        subAttackIndex: subIdx,
        subAttackTotal: subTotal,
        nextSubAttackRecommended: !puntOverchargeAutoFail && subIdx < subTotal,
        combatLogEntry: {
          id: makeCombatId("cbt"),
          timestamp: Date.now(),
          turn: state.turn,
          kind: action.actionMode,
          attackerId,
          attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
          weaponOrSpellLabel: action.shortLabel,
          targetLabel,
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
        },
        rollLogEntries,
      };
    }

    if (pre.redirectedToUnitId) {
      const redProf = findUnitProfile(state, pre.redirectedToUnitId);
      const redState = redProf ? state.units[redProf.id] : undefined;
      if (redProf && redState) {
        effectiveTargetUnit = { profile: redProf, state: redState };
        meleeRedirect = {
          rolled: true,
          die: pre.die,
          redirectedToUnitId: redProf.id,
          redirectedToLabel: `[${redProf.code}] ${redProf.name}`,
          autoFailed: false,
        };
        // Re-evaluate full Action Dice modifier breakdown against the redirected friendly model via shared `evaluateAttack`
        const redirectedEval = evaluateAttack({
          state,
          ruleset,
          attackerId,
          action,
          targetUnitId: redProf.id,
          toggles,
          subAttackIndex: subIdx0,
          allowFriendlyRedirectTarget: true,
          lightweightSightlineOnly: true,
        });
        if (redirectedEval) {
          effectiveActionDiceMod = redirectedEval.totalActionDiceMod;
        }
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

  // 3. Resolve Action / Success Roll (and credit Sloth `Taedium Operandi` +2/+1 Sin right here BEFORE Injury Rolls!)
  consumesCharm = Boolean(
    action.rollKind === "2d6" &&
      (toggles.useCharmOfAcedia ??
        (state.activeActivation?.unitId === attackerId &&
          state.activeActivation.charmOfAcediaPending))
  );
  consumesTaedium = Boolean(!consumesCharm && preview.taediumIsOn);
  if (consumesTaedium && !preview.taediumArmedFromBar) {
    const maxSin = ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
    const curSinAfterPreRoll = Math.max(
      0,
      (attackerState.markers.sin ?? 0) +
        (deltaMap.get(attackerId)?.markerDeltas.sin ?? 0)
    );
    const taediumCredit = Math.max(
      0,
      Math.min(maxSin, curSinAfterPreRoll + preview.taediumSinGain) -
        curSinAfterPreRoll
    );
    if (taediumCredit > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "sin",
        taediumCredit
      );
    }
  }

  actionRoll = resolveCombatActionRoll({
    rulesetDice: ruleset.dice,
    rollKind: preview.effectiveRollKind,
    diceMod: effectiveActionDiceMod,
    critTargetOverride: preview.critThreshold,
    canCrit: preview.effectiveRollKind === "2d6",
    hasFumble: action.parsed.hasFumble,
    isRisky: preview.isRisky,
    manualActionDice: input.manualActionDice,
    rng,
  });

  if (actionRoll.allDice.length > 0) {
    rollLogEntries.push({
      id: makeCombatId("roll"),
      timestamp: Date.now(),
      turn: state.turn,
      mode: "action",
      actorLabel: `[${attackerProfile.code}] ${action.shortLabel}`,
      diceMod: effectiveActionDiceMod,
      armourMod: 0,
      flatMod: 0,
      allDice: actionRoll.allDice,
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
    });
  }

  // Weapon self-triggers on hit / completion:
  // - Usurper's Saw-Wire (`De-Coronate`): once/game flag spent upon taking the attack (even if missed)
  if (action.isUsurpersSawWire) {
    const atkDelta = getOrCreateDelta(deltaMap, attackerId);
    if (!atkDelta.addFlags.includes("usurpers_sawwire_spent")) {
      atkDelta.addFlags.push("usurpers_sawwire_spent");
    }
  }
  // - Anti-Tank Hammer (`Dangerous`): +1 Blood on attacker on Success/Crit
  // - Punt Gun (`Overcharge`): +1 Blood on attacker after resolving Overcharged attack
  // - Iron Maiden Flail (`Crushed Inside`): +1 Sin on attacker on Success/Crit
  // - Torture ACTION: +1 Sin on attacker on Success/Crit
  if (actionRoll.isHit) {
    if (action.isAntiTankHammer) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
    }
    if (action.isIronMaidenFlail && toggles.ironMaidenCrushedInside) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "sin", 1);
    }
    if (action.actionMode === "torture") {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "sin", 1);
    }
  }
  if (puntGunOverchargeExecuted) {
    addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blood", 1);
  }

  // Gluttony `Omnia Devoranda` (p. 33): first time each Activation a friendly DEMONIC model makes a Melee Attack targeting a Down model -> +1 Sin
  const omniaMeleeDownSinGained = evaluateOmniaDevorandaMeleeDownSinGain({
    state,
    catalog: ruleset.catalog,
    attackerProfile,
    attackerKws,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    targetIsDown: Boolean(effectiveTargetUnit?.state.flags.includes("down")),
  });
  if (omniaMeleeDownSinGained > 0) {
    addMarkerDelta(
      getOrCreateDelta(deltaMap, attackerId),
      "sin",
      omniaMeleeDownSinGained
    );
    marksOmniaDevorandaMeleeDown = true;
  }

  // Milestone 5E.2 activation-scoped trigger keys (Additional Arm 2-weapon Shoot,
  // Ruinous Pernach Crushed Plate, Jaws of Iron Snap Shut, 40-Bore Ring Gun Coin Song)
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
    state.activeActivation?.unitId === attackerId
  ) {
    const priorRealFights = (state.activeActivation.fightWeaponsUsed ?? []).filter(
      (s) => s !== "torture" && !s.toLowerCase().startsWith("ab_trample")
    );
    if (priorRealFights.length === 0) {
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
      const coinSongBlessing = evaluateCoinSongBlessingGain({
        state,
        attackerId,
        sourceId: action.sourceId,
        subAttackIndex: subIdx,
        actionOutcome: actionRoll.outcome,
      });
      if (coinSongBlessing > 0) {
        addMarkerDelta(
          getOrCreateDelta(deltaMap, attackerId),
          "blessing",
          coinSongBlessing
        );
      }
    }
  }

  // 4. Determine Hit Targets (Single / Multi-Target Spell / FUMBLE Self-Hit / BLAST + SCATTER)
  const execBlastRadiusInches = puntGunOverchargeExecuted
    ? 3
    : action.parsed.blastRadiusInches;

  if (action.isGasCenserCloud) {
    // Cloud of Gas (Methodius p. 16): no Success Roll; hits ALL other models (friend or foe) within 6" regardless of LoS
    for (const s of ["south", "north"] as const) {
      for (const hp of state.rosters[s].profiles) {
        if (hp.id === attackerId) continue;
        const hs = state.units[hp.id];
        if (!hs || isUnitNonBlocking(hs, ruleset.statusFlags)) continue;
        const g2 = measureBaseEdgeGap2D(
          {
            center: { x: attackerState.x, y: attackerState.y },
            rot: attackerState.rot,
            base: attackerProfile.base,
          },
          { center: { x: hs.x, y: hs.y }, rot: hs.rot, base: hp.base }
        ).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, attackerState.z, hs.z);
        if (g3 <= 6.0 + 1e-4) {
          hitSlots.push({
            profile: hp,
            state: hs,
            isPrimaryCritEligible: false,
            getsDirectOrScatterBaseBonus: false,
            isFriendlySplash: hp.side === attackerProfile.side,
            isMeleeChainSplash: false,
          });
        }
      }
    }
  } else if (execBlastRadiusInches > 0) {
    // Fix #7 & Fix #8: BLAST + SCATTER + FUMBLE Self-Blast + 1" Melee Friendly Chain-Splash + Deduplication
    blastOutcome = resolveBlastAndScatterTargets({
      board: state.board,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      losRules: ruleset.los,
      impassableTag: ruleset.movement.impassableTag,
      meleeRangeInches: ruleset.movement.meleeRangeInches,
      attackerSide: attackerProfile.side,
      attackerProfile,
      attackerState,
      allUnits,
      blastRadiusInches: execBlastRadiusInches,
      blastIgnoresLoS: action.isDemonicAuraGrenade,
      hasScatter: action.parsed.hasScatter,
      scatterAngleDeg: input.scatterAngleDeg ?? 0,
      successTarget: ruleset.dice.successTarget,
      actionOutcome: actionRoll.outcome,
      actionKeptSum: actionRoll.keptSum,
      primaryTargetUnit: effectiveTargetUnit,
      originalTargetPoint: preview.targetPoint,
    });

    for (const h of blastOutcome.hits) {
      const hp = findUnitProfile(state, h.unitId);
      const hs = hp ? state.units[hp.id] : undefined;
      if (!hp || !hs) continue;
      hitSlots.push({
        profile: hp,
        state: hs,
        isPrimaryCritEligible: h.isPrimaryTarget && actionRoll.isCrit,
        getsDirectOrScatterBaseBonus: h.getsDirectOrScatterBaseHitBonus,
        isFriendlySplash: h.isFriendlyToAttacker,
        isMeleeChainSplash: h.isMeleeChainSplash,
      });
    }
  } else if (actionRoll.isFumbleSelfHit) {
    // Non-BLAST FUMBLE hits the attacking model itself as a Normal Success
    hitSlots.push({
      profile: attackerProfile,
      state: attackerState,
      isPrimaryCritEligible: false,
      getsDirectOrScatterBaseBonus: true,
      isFriendlySplash: true,
      isMeleeChainSplash: false,
    });
  } else if (actionRoll.isHit && (effectiveTargetUnit || (action.isVomitus && preview.targetPoint))) {
    if (effectiveTargetUnit) {
      hitSlots.push({
        profile: effectiveTargetUnit.profile,
        state: effectiveTargetUnit.state,
        isPrimaryCritEligible: actionRoll.isCrit,
        getsDirectOrScatterBaseBonus: true,
        isFriendlySplash:
          effectiveTargetUnit.profile.side === attackerProfile.side,
        isMeleeChainSplash: false,
      });
    }

    // Vomitus `Torrent of Bile`: 8" x 1mm straight line hitting every other model touched (stopped by terrain taller than shooter)
    if (action.isVomitus) {
      const aimX = effectiveTargetUnit ? effectiveTargetUnit.state.x : preview.targetPoint!.x;
      const aimY = effectiveTargetUnit ? effectiveTargetUnit.state.y : preview.targetPoint!.y;
      const dx = aimX - attackerState.x;
      const dy = aimY - attackerState.y;
      const aimLen = Math.hypot(dx, dy);
      if (aimLen > 1e-4) {
        const ux = dx / aimLen;
        const uy = dy / aimLen;
        const lineLen = Math.min(8.0, Math.max(aimLen, 0.1));
        const shooterTopZ =
          attackerState.z +
          getEffectiveSilhouetteHeight(
            attackerProfile,
            attackerState,
            ruleset.statusFlags
          );
        const seenVom = new Set(hitSlots.map((h) => h.profile.id));
        for (const cand of allUnits) {
          if (cand.profile.id === attackerId || seenVom.has(cand.profile.id)) continue;
          if (isUnitNonBlocking(cand.state, ruleset.statusFlags)) continue;
          const relX = cand.state.x - attackerState.x;
          const relY = cand.state.y - attackerState.y;
          const proj = relX * ux + relY * uy;
          if (proj < -1e-4 || proj > lineLen + 1.5) continue;
          const clampedProj = Math.max(0, Math.min(lineLen, proj));
          const closestX = attackerState.x + ux * clampedProj;
          const closestY = attackerState.y + uy * clampedProj;
          const distToLine = Math.hypot(cand.state.x - closestX, cand.state.y - closestY);
          const candRad =
            cand.profile.base.kind === "round"
              ? cand.profile.base.mm / 50.8
              : Math.max(cand.profile.base.widthMm, cand.profile.base.lengthMm) / 50.8;
          if (distToLine > candRad + 0.04) continue;
          const losToCand = computePointToPointLoS25D({
            pointA: { x: attackerState.x, y: attackerState.y, z: shooterTopZ - 0.05 },
            pointB: { x: cand.state.x, y: cand.state.y, z: cand.state.z + 0.2 },
            terrain: state.terrain,
            infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          });
          if (losToCand === "BLOCKED") continue;
          seenVom.add(cand.profile.id);
          hitSlots.push({
            profile: cand.profile,
            state: cand.state,
            isPrimaryCritEligible: false,
            getsDirectOrScatterBaseBonus: false,
            isFriendlySplash: cand.profile.side === attackerProfile.side,
            isMeleeChainSplash: false,
          });
        }
      }
    }

    // Multi-target Raining Blood (2-3 Sin)
    if (action.isRainingBlood && (input.extraTargetUnitIds?.length ?? 0) > 0) {
      const seen = new Set<string>(hitSlots.map((h) => h.profile.id));
      for (const extraId of input.extraTargetUnitIds!) {
        if (hitSlots.length >= action.maxTargetsCount) break;
        if (seen.has(extraId)) continue;
        const ep = findUnitProfile(state, extraId);
        const es = ep ? state.units[ep.id] : undefined;
        if (!ep || !es || ep.side === attackerProfile.side) continue;
        if (isUnitNonBlocking(es, ruleset.statusFlags)) continue;
        const los = computeLoS25D({
          observerProfile: attackerProfile,
          observerState: attackerState,
          targetProfile: ep,
          targetState: es,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        });
        if (los.gap3D <= 18 + 1e-4) {
          seen.add(extraId);
          hitSlots.push({
            profile: ep,
            state: es,
            isPrimaryCritEligible: false,
            getsDirectOrScatterBaseBonus: true,
            isFriendlySplash: false,
            isMeleeChainSplash: false,
          });
        }
      }
    }
  }
  } // end if (!preStep1)

  // Step 2 pre-injury ability costs / triggers (`Vile Ferment` -2 Infection & `Surgical Strike` once/Activation)
  const effectiveVileFermentActive = Boolean(
    action.isVomitus &&
      toggles.useVileFerment &&
      hitSlots.length > 0 &&
      Math.max(
        0,
        (attackerState.markers.infection ?? 0) +
          (deltaMap.get(attackerId)?.markerDeltas.infection ?? 0)
      ) >= 2
  );
  if (effectiveVileFermentActive) {
    addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "infection", -2);
  }
  const effectiveSurgicalStrikeActive = Boolean(
    toggles.useSurgicalStrike &&
      action.isMeleeAttack &&
      action.actionMode !== "torture" &&
      hitSlots.length > 0 &&
      !(state.activeActivation?.appliedTriggers ?? []).includes("surgical_strike_used")
  );
  if (effectiveSurgicalStrikeActive) {
    appliedActivationTriggerKeys.push("surgical_strike_used");
  }

  // 5. Resolve Injury & Riders for Each Hit Target (deducting `Blood Magic` 1 Sin right before Injury Rolls!)
  const effectiveBloodMagicActive = Boolean(
    toggles.useBloodMagic &&
      preview.bloodMagicAvailable &&
      hitSlots.length > 0
  );
  let bloodMagicCastSpent = false;
  if (effectiveBloodMagicActive && (subIdx === 1 || Boolean(preStep1))) {
    const stateAfterRoll = buildStateWithPendingSinDeltas(
      state,
      ruleset,
      deltaMap
    );
    const preferredBmDeductions =
      input.bloodMagicSinDeductions && input.bloodMagicSinDeductions.length > 0
        ? input.bloodMagicSinDeductions
        : remainingOverrideForBloodMagic.length > 0
        ? remainingOverrideForBloodMagic
        : null;

    if (preferredBmDeductions) {
      const checkBm = validateSinDeductions(
        stateAfterRoll,
        ruleset,
        attackerProfile.side,
        attackerId,
        1,
        preferredBmDeductions
      );
      if (checkBm.ok) {
        let remBm = 1;
        const defaultBmMarker = isGoeticWarlockInHereticWarband(
          state,
          ruleset.catalog,
          attackerProfile
        )
          ? "blood"
          : "sin";
        for (const sd of checkBm.deductions) {
          if (remBm <= 0) break;
          const take = Math.min(remBm, sd.amount);
          if (take > 0) {
            addMarkerDelta(
              getOrCreateDelta(deltaMap, sd.unitId),
              sd.markerId ?? defaultBmMarker,
              -take
            );
            remBm -= take;
          }
        }
        bloodMagicCastSpent = remBm === 0;
      } else {
        // Explicit custom donor invalid (e.g. Pride Non Pavebo Goetic ally) — do NOT silently bypass!
        return {
          legal: false,
          illegalReason: checkBm.reason ?? "Invalid Blood Magic Sin donor.",
          actionRoll: null,
          meleeRedirect: null,
          blastOutcome: null,
          targetInjuries: [],
          unitDeltas: [],
          endsAttackerActivationReason: null,
          marksReloadEndAfterSequence: false,
          setsCharmOfAcediaPending: false,
          consumesCharmOfAcedia: false,
          consumesTaediumRisky: false,
          subAttackIndex: subIdx,
          subAttackTotal: subTotal,
          nextSubAttackRecommended: false,
          combatLogEntry: {
            id: makeCombatId("cbt"),
            timestamp: Date.now(),
            turn: state.turn,
            kind: action.actionMode,
            attackerId,
            attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
            weaponOrSpellLabel: action.shortLabel,
            targetLabel: "Illegal Sin Donor",
            targets: [],
          },
          rollLogEntries: [],
        };
      }
    } else {
      const bmFreeByMoloch = Boolean(
        !(
          subIdx === 1 &&
          (action.sinCostFixed ?? 0) > 0 &&
          (action.freeByBrandOfMoloch ||
            hasBrandOfMolochFreeSpell(state, attackerId))
        ) &&
          !(
            toggles.useBlackHeart &&
            preview.blackHeartAvailable &&
            preview.effectiveRollKind === "2d6" &&
            preview.blackHeartFreeByMoloch
          ) &&
          hasBrandOfMolochFreeSpell(state, attackerId)
      );
      if (bmFreeByMoloch) {
        bloodMagicCastSpent = true;
      } else {
        const bmPlan = planDefaultSinDeductions(
          stateAfterRoll,
          ruleset,
          attackerProfile.side,
          attackerId,
          1,
          { excludePrimaryTargetId: input.targetUnitId ?? null }
        );
        if (bmPlan.canAfford) {
          const defaultBmMarker = isGoeticWarlockInHereticWarband(
            state,
            ruleset.catalog,
            attackerProfile
          )
            ? "blood"
            : "sin";
          for (const sd of bmPlan.deductions) {
            addMarkerDelta(
              getOrCreateDelta(deltaMap, sd.unitId),
              sd.markerId ?? defaultBmMarker,
              -sd.amount
            );
          }
          bloodMagicCastSpent = true;
        }
      }
    }
  }

  const targetInjuries: ExecutedCombatSubAttackPlan["targetInjuries"] = [];
  const logTargets: CombatLogTargetSummary[] = [];
  const pendingManualLedgeChecks: PendingManualLedgeCheck[] = [];
  const deferredLedgeChecks: DeferredLedgeFallCheckPlan[] = [];

  const buildActiveBlockersExcluding = (
    excludeUnitId: string
  ): UnitFootprint3D[] =>
    allUnits
      .filter((u) => {
        if (u.profile.id === excludeUnitId) return false;
        if (isUnitNonBlocking(u.state, ruleset.statusFlags)) return false;
        const d = deltaMap.get(u.profile.id);
        if (d?.addFlags.includes("ooa")) return false;
        return true;
      })
      .map((u) => {
        const d = deltaMap.get(u.profile.id);
        const pos = d?.movedTo ?? u.state;
        return {
          id: u.profile.id,
          side: u.profile.side,
          center: { x: pos.x, y: pos.y },
          rot: u.state.rot,
          base: u.profile.base,
          z: pos.z,
          effHeight: getEffectiveSilhouetteHeight(
            u.profile,
            u.state,
            ruleset.statusFlags
          ),
        };
      });

  const maybeResolvePostDownLedgeKnockdown = (opts: {
    targetProfile: UnitProfile;
    targetState: UnitState;
    wasStandingBefore: boolean;
    tDelta: UnitCombatStateDelta;
    tDecision?: PerTargetInjuryDecision;
    notesOut: string[];
    pendingPlacedBlood?: number;
    pendingPlacedInfection?: number;
  }): {
    summary?: CombatLogTargetSummary["ledgeCheck"];
    deferred: boolean;
  } => {
    const {
      targetProfile,
      targetState,
      wasStandingBefore,
      tDelta,
      tDecision,
      notesOut,
    } = opts;
    if (!wasStandingBefore) return { deferred: false };
    if (tDelta.addFlags.includes("ooa") || !tDelta.addFlags.includes("down")) {
      return { deferred: false };
    }

    const checkPos = tDelta.movedTo ?? {
      x: targetState.x,
      y: targetState.y,
      z: targetState.z,
    };
    const ledgeUnitPos = {
      x: checkPos.x,
      y: checkPos.y,
      z: checkPos.z,
      rot: targetState.rot,
    };
    const ledgeEffH = getEffectiveSilhouetteHeight(
      targetProfile,
      targetState,
      ruleset.statusFlags
    );
    const ledgeBlockers = buildActiveBlockersExcluding(targetProfile.id);
    const ledge = sanitizeLedgeDropOffLanding({
      ledge: detectLedgeDropOffProximity({
        unitPos: ledgeUnitPos,
        base: targetProfile.base,
        effHeight: ledgeEffH,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: ledgeBlockers,
        board: state.board,
      }),
      unitPos: ledgeUnitPos,
      base: targetProfile.base,
      effHeight: ledgeEffH,
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers: ledgeBlockers,
      board: state.board,
    });

    if (!ledge || !ledge.withinThreshold) return { deferred: false };

    if (
      input.deferInteractiveLedgeChecks &&
      (!tDecision?.manualLedgeSaveDice ||
        tDecision.manualLedgeSaveDice.length === 0)
    ) {
      // Defer the `down` transition + newly placed markers from the Down result until AFTER
      // the pre-Down 2D6 Ledge Check resolves (Rulebook p. 23: 0 -1D Down penalty; only pre-Down markers spendable).
      const pendingDownMarkerDeltas: Record<string, number> = {};
      const deferBlood = Math.max(0, Math.round(opts.pendingPlacedBlood ?? 0));
      const deferInfection = Math.max(
        0,
        Math.round(opts.pendingPlacedInfection ?? 0)
      );
      if (deferBlood > 0) {
        pendingDownMarkerDeltas.blood = deferBlood;
        addMarkerDelta(tDelta, "blood", -deferBlood);
      }
      if (deferInfection > 0) {
        pendingDownMarkerDeltas.infection = deferInfection;
        addMarkerDelta(tDelta, "infection", -deferInfection);
      }
      const deferredFlags = tDelta.addFlags.filter(
        (f) => f === "down" || f === "tough_spent"
      );
      tDelta.addFlags = tDelta.addFlags.filter(
        (f) => f !== "down" && f !== "tough_spent"
      );
      const deferredRemoveFlags = tDelta.removeFlags.filter(
        (f) => f === "dug_in" || f === "fortified"
      );
      tDelta.removeFlags = tDelta.removeFlags.filter(
        (f) => f !== "dug_in" && f !== "fortified"
      );
      deferredLedgeChecks.push({
        unitId: targetProfile.id,
        code: targetProfile.code,
        name: targetProfile.name,
        side: targetProfile.side,
        ledge,
        pendingDownMarkerDeltas,
        pendingAddFlags: deferredFlags.includes("down")
          ? deferredFlags
          : ["down", ...deferredFlags],
        pendingRemoveFlags: deferredRemoveFlags.includes("dug_in")
          ? deferredRemoveFlags
          : ["dug_in", ...deferredRemoveFlags],
        wasActiveUnit: state.activeActivation?.unitId === targetProfile.id,
      });
      notesOut.push(
        `⚠ Ledge Check Pending (${ledge.gapToLedgeInches.toFixed(
          2
        )}" to −${ledge.dropInches.toFixed(1)}" drop — roll 7+ before Down)`
      );
      return { deferred: true };
    }

    if (
      input.pauseBeforeUnfilledManualLedgeChecks &&
      (!tDecision?.manualLedgeSaveDice ||
        tDecision.manualLedgeSaveDice.length === 0)
    ) {
      const stuntMods = evaluateUnitStuntModifiers(
        state,
        ruleset,
        targetProfile.id,
        "ledge_knockdown",
        { overrideIsDown: false }
      );
      pendingManualLedgeChecks.push({
        unitId: targetProfile.id,
        code: targetProfile.code,
        name: targetProfile.name,
        ledge,
        saveDiceMod: stuntMods.diceMod,
        saveBadges: stuntMods.badges,
        immuneToFallInjury: stuntMods.immuneToFallInjury,
        fallInjuryDiceMod:
          ledge.bonusInjuryDice + stuntMods.fallInjuryDiceMod,
      });
      return { deferred: false };
    }

    const ledgeRes = executeV1LedgeKnockdown(
      state,
      ruleset,
      targetProfile.id,
      ledge,
      {
        applyTriggeringDownDirectly: false,
        currentBloodOverride: Math.max(
          0,
          (targetState.markers.blood ?? 0) + (tDelta.markerDeltas.blood ?? 0)
        ),
        currentBlessingOverride: Math.max(
          0,
          (targetState.markers.blessing ?? 0) +
            (tDelta.markerDeltas.blessing ?? 0)
        ),
        currentSinOverride: Math.max(
          0,
          (targetState.markers.sin ?? 0) + (tDelta.markerDeltas.sin ?? 0)
        ),
        manualActionDice: tDecision?.manualLedgeSaveDice,
        manualInjuryDice: tDecision?.manualLedgeFallInjuryDice,
        rng,
      }
    );
    if (!ledgeRes || !ledgeRes.actionRoll) return { deferred: false };

    for (const [mKey, mVal] of Object.entries(ledgeRes.markerDeltas)) {
      addMarkerDelta(tDelta, mKey, mVal);
    }
    if ((ledgeRes.extraAlreadyDownBloodFromTrigger ?? 0) > 0) {
      addMarkerDelta(
        tDelta,
        "blood",
        ledgeRes.extraAlreadyDownBloodFromTrigger!
      );
    }
    for (const f of ledgeRes.addFlags) {
      if (f && !tDelta.addFlags.includes(f)) {
        tDelta.addFlags.push(f);
      }
    }
    if (ledgeRes.addFlags.includes("ooa")) {
      tDelta.addFlags = tDelta.addFlags.filter((f) => f !== "down");
    }
    let resolvedRelocateTo = ledgeRes.relocateTo;
    if (resolvedRelocateTo) {
      const safeLanding = resolveSafeLedgeOrDisplacementLanding({
        preferredPos: { x: resolvedRelocateTo.x, y: resolvedRelocateTo.y },
        preferredZ: resolvedRelocateTo.z,
        rot: targetState.rot,
        base: targetProfile.base,
        effHeight: getEffectiveSilhouetteHeight(
          targetProfile,
          targetState,
          ruleset.statusFlags
        ),
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: buildActiveBlockersExcluding(targetProfile.id),
        board: state.board,
        upperZ: checkPos.z,
        requireBelowUpperZ: true,
        outwardDir: ledge.outwardNormal,
        fallbackPos: { x: checkPos.x, y: checkPos.y, z: checkPos.z },
      });
      resolvedRelocateTo = {
        x: roundCoord(safeLanding.x),
        y: roundCoord(safeLanding.y),
        z: roundCoord(safeLanding.z),
      };
      tDelta.movedTo = resolvedRelocateTo;
      if (!tDelta.removeFlags.includes("dug_in")) {
        tDelta.removeFlags.push("dug_in");
      }
    }
    rollLogEntries.push(...ledgeRes.rollLogEntries);
    notesOut.push(...ledgeRes.notes);

    const effectiveDropInches = resolvedRelocateTo
      ? roundCoord(Math.max(0, checkPos.z - resolvedRelocateTo.z))
      : ledge.dropInches;

    return {
      deferred: false,
      summary: {
        rolledDice: ledgeRes.actionRoll.allDice,
        total: ledgeRes.actionRoll.keptSum,
        passed: ledgeRes.passed,
        ...(ledgeRes.passed
          ? {}
          : {
              dropInches: effectiveDropInches,
              fallInjuryDice:
                ledgeRes.injuryResult && ledgeRes.injuryResult.allDice.length > 0
                  ? ledgeRes.injuryResult.allDice
                  : undefined,
              fallInjuryTotal:
                ledgeRes.injuryResult && ledgeRes.injuryResult.allDice.length > 0
                  ? ledgeRes.injuryResult.total
                  : undefined,
              fallOutcomeLabel:
                ledgeRes.injuryResult?.outcomeLabel ?? "No Fall Injury Roll",
              relocatedTo: resolvedRelocateTo ?? undefined,
            }),
      },
    };
  };

  const hasPerTargetModifiersMap = Boolean(
    (input.perTargetModifiers &&
      Object.keys(input.perTargetModifiers).length > 0) ||
      (toggles.perTargetModifiers &&
        Object.keys(toggles.perTargetModifiers).length > 0)
  );

  for (const slot of hitSlots) {
    const isPrimarySlot = slot.profile.id === effectiveTargetUnit?.profile.id;
    const perMod =
      input.perTargetModifiers?.[slot.profile.id] ??
      toggles.perTargetModifiers?.[slot.profile.id];
    const explicitDec = input.perTargetDecisions?.[slot.profile.id];

    const resolvedUseBloodbath =
      explicitDec?.useBloodbath !== undefined
        ? explicitDec.useBloodbath
        : perMod?.useBloodbath !== undefined
        ? perMod.useBloodbath
        : !hasPerTargetModifiersMap && isPrimarySlot
        ? Boolean(toggles.useBloodbath)
        : false;
    const resolvedExtraBlood =
      explicitDec?.extraBloodDiceSpent !== undefined
        ? explicitDec.extraBloodDiceSpent
        : perMod?.spendTargetBlood !== undefined
        ? perMod.spendTargetBlood
        : !hasPerTargetModifiersMap && isPrimarySlot
        ? toggles.extraBloodDiceSpent ?? toggles.spendTargetBlood ?? 0
        : 0;
    const resolvedExtraInfection =
      explicitDec?.extraInfectionDiceSpent !== undefined
        ? explicitDec.extraInfectionDiceSpent
        : perMod?.spendTargetInfection !== undefined
        ? perMod.spendTargetInfection
        : !hasPerTargetModifiersMap && isPrimarySlot
        ? toggles.extraInfectionDiceSpent ?? toggles.spendTargetInfection
        : undefined;
    const resolvedTargetBlessing =
      explicitDec?.targetBlessingSpent !== undefined
        ? explicitDec.targetBlessingSpent
        : perMod?.spendTargetBlessings !== undefined
        ? perMod.spendTargetBlessings
        : !hasPerTargetModifiersMap && isPrimarySlot
        ? toggles.targetBlessingSpent ?? toggles.spendTargetBlessings ?? 0
        : 0;
    const resolvedManualInjDice =
      explicitDec?.manualInjuryDiceMod !== undefined
        ? explicitDec.manualInjuryDiceMod
        : perMod?.manualInjuryDiceMod !== undefined
        ? perMod.manualInjuryDiceMod
        : !hasPerTargetModifiersMap
        ? toggles.manualInjuryDiceMod ?? 0
        : 0;
    const resolvedManualFlatMod =
      explicitDec?.manualFlatInjuryMod !== undefined
        ? explicitDec.manualFlatInjuryMod
        : perMod?.manualFlatInjuryMod !== undefined
        ? perMod.manualFlatInjuryMod
        : !hasPerTargetModifiersMap
        ? toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0
        : 0;

    const tDecision: PerTargetInjuryDecision = {
      ...(explicitDec ?? {}),
      useBloodbath: resolvedUseBloodbath,
      extraBloodDiceSpent: resolvedExtraBlood,
      ...(resolvedExtraInfection !== undefined
        ? { extraInfectionDiceSpent: resolvedExtraInfection }
        : {}),
      targetBlessingSpent: resolvedTargetBlessing,
      manualInjuryDiceMod: resolvedManualInjDice,
      manualFlatInjuryMod: resolvedManualFlatMod,
      serpentMoonSinSpent:
        explicitDec?.serpentMoonSinSpent ??
        (isPrimarySlot ? toggles.serpentMoonSinSpent : 0),
      serpentMoonAlreadyPaid:
        explicitDec?.serpentMoonAlreadyPaid ??
        (isPrimarySlot ? toggles.serpentMoonAlreadyPaid : false),
      oracleBeastCloakUsed: explicitDec?.oracleBeastCloakUsed ?? false,
      naamahriteOpponentIgnoreArmour:
        explicitDec?.naamahriteOpponentIgnoreArmour ??
        toggles.naamahriteOpponentIgnoreArmour,
    };

    // Account for live markers on this victim at the moment of its Injury Roll
    // (including any pre-roll attacker spending if the attacker splashed themselves).
    const priorDelta = deltaMap.get(slot.profile.id);
    const liveVictimBlood = Math.max(
      0,
      Math.round(
        (slot.state.markers.blood ?? 0) + (priorDelta?.markerDeltas.blood ?? 0)
      )
    );
    const liveVictimInfection = Math.max(
      0,
      Math.round(
        (slot.state.markers.infection ?? 0) +
          (priorDelta?.markerDeltas.infection ?? 0)
      )
    );
    const liveVictimBlessing = Math.max(
      0,
      Math.round(
        (slot.state.markers.blessing ?? 0) +
          (priorDelta?.markerDeltas.blessing ?? 0)
      )
    );
    const liveSlotState: UnitState =
      liveVictimBlood !== (slot.state.markers.blood ?? 0) ||
      liveVictimInfection !== (slot.state.markers.infection ?? 0) ||
      liveVictimBlessing !== (slot.state.markers.blessing ?? 0)
        ? {
            ...slot.state,
            markers: {
              ...slot.state.markers,
              blood: liveVictimBlood,
              infection: liveVictimInfection,
              blessing: liveVictimBlessing,
            },
          }
        : slot.state;

    const def = buildTargetDefenseProfile({
      state,
      ruleset,
      attackerProfile,
      attackerFactionId,
      attackerKws,
      attackerTokens,
      attackerDucatWeregild: attackerMetrics.costDucats,
      action,
      targetProfile: slot.profile,
      targetState: liveSlotState,
      isLongRange: preview.legality.isLongRange,
      isPrimaryDirectOrScatterBaseTarget: slot.getsDirectOrScatterBaseBonus,
      impactPoint:
        blastOutcome?.blastCenter ??
        preview.targetPoint ??
        (effectiveTargetUnit
          ? { x: effectiveTargetUnit.state.x, y: effectiveTargetUnit.state.y }
          : null),
      subAttackIndex0: subIdx0,
      toggles: {
        ...toggles,
        useBloodMagic:
          effectiveBloodMagicActive && (subIdx > 1 || bloodMagicCastSpent),
        useSurgicalStrike: effectiveSurgicalStrikeActive,
        useVileFerment: effectiveVileFermentActive,
        useBloodbath: tDecision.useBloodbath,
        extraBloodDiceSpent: tDecision.extraBloodDiceSpent,
        targetBlessingSpent: tDecision.targetBlessingSpent,
        manualInjuryDiceMod: tDecision.manualInjuryDiceMod,
        manualInjuryFlatMod: tDecision.manualFlatInjuryMod,
        serpentMoonSinSpent: tDecision.serpentMoonSinSpent,
        serpentMoonAlreadyPaid: tDecision.serpentMoonAlreadyPaid,
        naamahriteOpponentIgnoreArmour:
          tDecision.naamahriteOpponentIgnoreArmour,
      },
    });

    // Lust Naamahrite Scourge: if opponent declined IGNORE ARMOUR, +1 Sin on attacker
    if (
      action.isNaamahriteScourge &&
      !tDecision.naamahriteOpponentIgnoreArmour
    ) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "sin", 1);
    }

    // Deduct Serpent Moon Sin if defender Sorcerer cast it (skip if already paid via interruptStack `spendGoeticSpellCost`)
    const serpentSin = tDecision.serpentMoonAlreadyPaid
      ? 0
      : Math.min(def.serpentMoonMaxSin, tDecision.serpentMoonSinSpent ?? 0);
    if (serpentSin > 0) {
      const sValid =
        tDecision.serpentMoonSinDeductions &&
        tDecision.serpentMoonSinDeductions.length > 0
          ? validateSinDeductions(
              state,
              ruleset,
              slot.profile.side,
              slot.profile.id,
              serpentSin,
              tDecision.serpentMoonSinDeductions
            )
          : null;
      const sDeds = sValid?.ok
        ? sValid.deductions
        : planDefaultSinDeductions(
            state,
            ruleset,
            slot.profile.side,
            slot.profile.id,
            serpentSin
          ).deductions;
      let remS = serpentSin;
      for (const sd of sDeds) {
        if (remS <= 0) break;
        const take = Math.min(remS, sd.amount);
        if (take > 0) {
          addMarkerDelta(getOrCreateDelta(deltaMap, sd.unitId), "sin", -take);
          remS -= take;
        }
      }
    }

    // Deduct Oracle Beast Cloak (3 Sin, once/Turn) if used
    const useOracle = Boolean(
      tDecision.oracleBeastCloakUsed && def.oracleBeastCloakAvailable
    );
    if (useOracle) {
      const oValid =
        tDecision.oracleCloakSinDeductions &&
        tDecision.oracleCloakSinDeductions.length > 0
          ? validateSinDeductions(
              state,
              ruleset,
              slot.profile.side,
              slot.profile.id,
              3,
              tDecision.oracleCloakSinDeductions
            )
          : null;
      const oDeds = oValid?.ok
        ? oValid.deductions
        : planDefaultSinDeductions(
            state,
            ruleset,
            slot.profile.side,
            slot.profile.id,
            3
          ).deductions;
      let remO = 3;
      for (const sd of oDeds) {
        if (remO <= 0) break;
        const take = Math.min(remO, sd.amount);
        if (take > 0) {
          addMarkerDelta(getOrCreateDelta(deltaMap, sd.unitId), "sin", -take);
          remO -= take;
        }
      }
      if (remO === 0) {
        getOrCreateDelta(deltaMap, slot.profile.id).setOracleCloakUsedTurn =
          state.turn;
      }
    }

    const critBonus = slot.isPrimaryCritEligible ? def.critBonusInjuryDice : 0;
    const netFlat = slot.isPrimaryCritEligible
      ? def.netInjuryOnCrit.netFlatMod
      : def.netInjuryOnNormal.netFlatMod;

    const directBloodCount = action.isRainingBlood
      ? 1
      : action.isDispassionateGaze
      ? slot.state.flags.includes("activated")
        ? 2
        : 1
      : action.isNecroticGaze
      ? computeNecroticGazeBloodDelta(slot.state.markers.blood ?? 0)
      : null;

    // Mortal Suffering (Base Court) OR Avaritian Audit (Greed DEMONIC vs enemy worth >= effective Weregild Threshold)
    const isAvaritianAttacker = isAvaritianAuditActiveForAttacker(
      state,
      ruleset.catalog,
      attackerProfile,
      attackerKws,
      action.actionMode
    );
    const allowMortal =
      preview.mortalSufferingAvailable &&
      slot.profile.side !== attackerProfile.side &&
      (!isAvaritianAttacker ||
        evaluateTargetWeregildStatus(state, ruleset, slot.profile, slot.state)
          .atOrAboveThreshold);
    const mortalConvertedRequested = allowMortal
      ? isAvaritianAttacker
        ? Math.min(1, Math.max(0, Math.round(tDecision.mortalSufferingSinConverted ?? 0)))
        : tDecision.mortalSufferingSinConverted ?? 0
      : 0;

    const attackHasEffectiveFire =
      action.parsed.hasFire ||
      (action.isMeleeAttack &&
        action.actionMode !== "torture" &&
        unitHasApollyonsEmber(attackerProfile, ruleset.catalog));
    const liveTargetPool = getTargetInjuryMarkerPool(
      slot.profile,
      liveSlotState,
      ruleset.catalog,
      def.bloodbathCost,
      Boolean(tDecision.useBloodbath)
    );
    const usedBloodbath = Boolean(
      tDecision.useBloodbath && liveTargetPool.bloodbathAvailable
    );
    const attackerHasOverindulgenceForTarget =
      slot.profile.side !== attackerProfile.side &&
      sideHasOverindulgence(
        state,
        ruleset.catalog,
        attackerProfile.side,
        attackerProfile
      );
    const resolvedTargetSpend = resolveTargetInjuryMarkerSpend({
      pool: liveTargetPool,
      usedBloodbath,
      requestedBlood: tDecision.extraBloodDiceSpent,
      requestedInfection: tDecision.extraInfectionDiceSpent,
      attackerHasOverindulgence: attackerHasOverindulgenceForTarget,
    });
    const effectiveExtraBloodDiceSpent = resolvedTargetSpend.totalExtraDice;

    // Trenchant Galero (`Trenchant Defense`, Rulebook p. 75): when Injury Roll has SHRAPNEL,
    // place 1 BLESSING MARKER beside bearer BEFORE the Injury Roll is resolved (max 6).
    let trenchantGaleroPreBlessingGranted = false;
    let effectiveLiveVictimBlessing = liveVictimBlessing;
    const trenchantAlreadyGranted = Boolean(
      preStep1?.skipTrenchantGaleroPreBlessingIds?.includes(slot.profile.id)
    );
    if (
      !trenchantAlreadyGranted &&
      shouldTrenchantGaleroGrantPreInjuryBlessing(
        slot.profile,
        ruleset.catalog,
        action.parsed.hasShrapnel
      )
    ) {
      const maxBless = ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
      if (effectiveLiveVictimBlessing < maxBless) {
        addMarkerDelta(getOrCreateDelta(deltaMap, slot.profile.id), "blessing", 1);
        effectiveLiveVictimBlessing += 1;
        trenchantGaleroPreBlessingGranted = true;
      }
    }

    const isMuradSplashDown = Boolean(
      action.isMuradBombard && !slot.getsDirectOrScatterBaseBonus
    );
    const isEffectiveDeadly = Boolean(
      action.parsed.hasDeadly ||
        def.infernalStrikeDeadly ||
        def.muradDirectDeadly
    );

    // Tank-Splitter Sword `Melt Armour` (Prussia p. 17): pre-set 1 Injury die to '6' before rolling the rest
    let effectiveManualInjuryDice = tDecision.manualInjuryDice;
    if (
      def.meltArmourActive &&
      (!effectiveManualInjuryDice || effectiveManualInjuryDice.length === 0) &&
      !action.isTormentorChain &&
      action.actionMode !== "torture" &&
      !isMuradSplashDown &&
      directBloodCount === null
    ) {
      const meltKeep = getInjuryKeepCount({
        isBloodbath: usedBloodbath,
        isDeadly: isEffectiveDeadly,
        isTortureInstrument: Boolean(action.isTortureInstrument),
      });
      const clampedExtraBlood = Math.max(
        0,
        Math.min(liveTargetPool.maxExtraDice, Math.round(effectiveExtraBloodDiceSpent))
      );
      const clampedTargetBless = Math.max(
        0,
        Math.min(effectiveLiveVictimBlessing, Math.round(tDecision.targetBlessingSpent ?? 0))
      );
      const meltDiceMod =
        def.baseInjuryDiceMod + critBonus + clampedExtraBlood - clampedTargetBless;
      effectiveManualInjuryDice = rollMeltArmourInjuryDice(meltKeep, meltDiceMod, rng);
    }

    // Lance of Asmoday Ranged non-Crit Success `Yours to Take` (Court Compendium p. 27):
    // Before making the Injury Roll, pull target up to D6" straight toward attacker (`allowUpwardClimb: true`).
    let pulledTo: { x: number; y: number; z: number; movedInches: number } | null =
      null;
    let forcedPullFallSummary: CombatLogTargetSummary["forcedPullFall"];
    let forcedMoveTelemetry: string | null = null;
    const preInjuryForcedNotes: string[] = [];
    const preInjuryDelta = getOrCreateDelta(deltaMap, slot.profile.id);
    const applyForcedDisplacementResult = (
      disp: RulesetForcedDisplacementResult,
      notesTarget: string[],
      opts?: { recordPull?: boolean; triggerRetreatFreeStrikes?: boolean }
    ): void => {
      if (disp.notes.length > 0) {
        notesTarget.push(...disp.notes);
      }
      if (disp.telemetryTag && !forcedMoveTelemetry) {
        forcedMoveTelemetry = disp.telemetryTag;
      }
      if (disp.moved && disp.movedTo) {
        preInjuryDelta.movedTo = { ...disp.movedTo };
        preInjuryDelta.forcedMovedByUnitId = attackerId;
        if (!preInjuryDelta.removeFlags.includes("dug_in")) {
          preInjuryDelta.removeFlags.push("dug_in");
        }
        if (opts?.recordPull) {
          pulledTo = {
            x: disp.movedTo.x,
            y: disp.movedTo.y,
            z: disp.movedTo.z,
            movedInches: disp.movedInches,
          };
        }
        if (opts?.triggerRetreatFreeStrikes) {
          preInjuryDelta.triggersRetreatFreeStrikes = true;
        }
        for (const [mk, mv] of Object.entries(disp.fallMarkerDeltas)) {
          addMarkerDelta(preInjuryDelta, mk, mv);
        }
        for (const f of disp.fallAddFlags) {
          if (f && !preInjuryDelta.addFlags.includes(f)) {
            preInjuryDelta.addFlags.push(f);
          }
        }
        if (disp.fallRollLogEntries.length > 0) {
          rollLogEntries.push(...disp.fallRollLogEntries);
        }
        if (disp.fallSummary && !forcedPullFallSummary) {
          forcedPullFallSummary = disp.fallSummary;
        }
      }
    };

    if (
      action.isLanceOfAsmoday &&
      action.isRangedAttack &&
      actionRoll.outcome === "SUCCESS" &&
      slot.profile.id === effectiveTargetUnit?.profile.id
    ) {
      const pullDist =
        tDecision.lancePullInches ??
        tDecision.forcedMoveDistanceOverride ??
        Math.floor(rng() * 6) + 1;
      if (pullDist > 0) {
        const rawPulled = computeStraightLinePullDestination({
          board: state.board,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          losRules: ruleset.los,
          attackerProfile,
          attackerState,
          targetProfile: slot.profile,
          targetState: slot.state,
          allUnits,
          pullDistanceInches: Math.min(6, pullDist),
        });
        const lancePull = resolveRulesetForcedDisplacement({
          state,
          ruleset,
          targetProfile: slot.profile,
          targetState: slot.state,
          targetIsDown: slot.state.flags.includes("down"),
          distanceInches: Math.min(6, pullDist),
          direction: "pull_toward",
          originPoint: { x: attackerState.x, y: attackerState.y },
          sourceLabel: "Yours to Take (Lance of Asmoday)",
          allowUpwardClimb: true,
          allowDownwardDrop: true,
          forbidEnemyEngagementZone: false,
          allowWhenDown: false,
          rawDestOverride: { x: rawPulled.x, y: rawPulled.y, z: rawPulled.z },
          blockers: buildActiveBlockersExcluding(slot.profile.id),
          manualFallInjuryDice: tDecision.manualPullFallInjuryDice,
          rng,
        });
        applyForcedDisplacementResult(lancePull, preInjuryForcedNotes, {
          recordPull: true,
        });
      }
    }

    // Red Brigade p. 10 (`Atonement Bell` — Channelled Sorrow):
    // On hit, do NOT make an Injury Roll; instead move target D3" in a straight line (handled via interruptStack).
    if (action.isAtonementBell) {
      logTargets.push({
        unitId: slot.profile.id,
        code: slot.profile.code,
        name: slot.profile.name,
        outcome: "NO_EFFECT",
        outcomeLabel: 'Channelled Sorrow (D3" Forced Move)',
        bloodPlaced: 0,
        isFriendlySplash: slot.isFriendlySplash,
        notes: [
          'Channelled Sorrow: Hit! Skip Injury Roll — move target up to D3" in any straight-line direction.',
        ],
      });
      continue;
    }

    const injury = resolveTargetInjury({
      rulesetDice: ruleset.dice,
      targetCurrentBlood: liveTargetPool.effectiveEngineBloodPool,
      targetCurrentBlessing: effectiveLiveVictimBlessing,
      targetIsAlreadyDown: slot.state.flags.includes("down"),
      targetIsActiveInActivation:
        state.activeActivation?.unitId === slot.profile.id,
      useBloodbath: Boolean(tDecision.useBloodbath),
      bloodbathCostDiscount: def.bloodbathCostDiscount,
      extraBloodDiceSpent: effectiveExtraBloodDiceSpent,
      targetBlessingSpent: tDecision.targetBlessingSpent ?? 0,
      baseInjuryDiceMod: def.baseInjuryDiceMod + critBonus,
      netFlatMod: netFlat,
      isDeadly: isEffectiveDeadly,
      isTortureInstrument: Boolean(action.isTortureInstrument),
      doubleRollBloodMarkers: Boolean(
        action.isTortureInstrument || action.isDemonicAuraGrenade
      ),
      forceMinorHitNoRoll: Boolean(action.isTormentorChain),
      forceTakenDownNoRoll:
        action.actionMode === "torture" || isMuradSplashDown,
      directBloodPlacementNoRoll: directBloodCount,
      hasFire: attackHasEffectiveFire,
      hasGas: action.parsed.hasGas,
      hasShrapnel: action.parsed.hasShrapnel,
      targetNegatesFire: def.negatesFire,
      targetNegatesGas: def.negatesGas,
      targetNegatesShrapnel: def.negatesShrapnel,
      targetIsGolem: def.isGolem,
      targetHasUnspentTough: def.hasUnspentTough,
      targetHasStandfast: def.hasStandfast,
      targetInSoporificSmog: def.inSoporificSmog,
      naamahriteMinorAsNoEffect: Boolean(
        action.isNaamahriteScourge && tDecision.naamahriteOpponentIgnoreArmour
      ),
      oracleBeastCloakUsed: useOracle,
      mortalSufferingSinConverted: mortalConvertedRequested,
      perversionSinStripped: def.perversionAvailable
        ? tDecision.perversionSinStripped ?? 0
        : 0,
      targetCurrentSin: slot.state.markers.sin ?? 0,
      manualInjuryDice: effectiveManualInjuryDice,
      rng,
    });
    if (trenchantGaleroPreBlessingGranted) {
      injury.notes.push(
        "Trenchant Defense (Trenchant Galero): +1 Blessing before SHRAPNEL Injury Roll"
      );
    }
    if (def.meltArmourActive) {
      injury.notes.push("Melt Armour (Tank-Splitter Sword): 1 Injury die pre-set to 6");
    }

    // War Prophet / Lazarist Prophet `Memento Mori` (TP p. 8 / PSA p. 22):
    // First Out of Action result on the Injury Table is treated as No Effect (not Down, 0 Injury-table Blood).
    let triggeredMementoMori = false;
    if (def.hasUnusedMementoMori && injury.finalOutcome === "OUT_OF_ACTION") {
      triggeredMementoMori = true;
      injury.finalOutcome = "NO_EFFECT";
      injury.outcomeLabel = "No Effect (Memento Mori!)";
      injury.appliesOoaFlag = false;
      injury.appliesDownFlag = false;
      injury.endsTargetActivation = false;
      injury.rollBloodGenerated = 0;
      let riderBlood = 0;
      if (attackHasEffectiveFire && !def.negatesFire) riderBlood += 1;
      if (action.parsed.hasGas && !def.negatesGas) riderBlood += 1;
      if (action.parsed.hasShrapnel && !def.negatesShrapnel) riderBlood += 1;
      injury.riderBloodGenerated = riderBlood;
      injury.finalBloodPlacedOnTarget = riderBlood;
      injury.notes.push(
        "Memento Mori: first Out of Action treated as No Effect (0 Injury-table Blood)"
      );
    }

    if (injury.allDice.length > 0) {
      rollLogEntries.push({
        id: makeCombatId("roll"),
        timestamp: Date.now(),
        turn: state.turn,
        mode: usedBloodbath ? "bloodbath" : "injury",
        actorLabel: `[${slot.profile.code}] Injury vs ${action.shortLabel}`,
        diceMod: injury.totalInjuryDiceMod,
        armourMod: Math.min(0, netFlat),
        flatMod: Math.max(0, netFlat),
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
      });
    }

    // Apply target marker & flag deltas
    const tDelta = getOrCreateDelta(deltaMap, slot.profile.id);
    if (injury.bloodSpentFromTarget > 0) {
      if (resolvedTargetSpend.totalBloodSpent > 0) {
        addMarkerDelta(tDelta, "blood", -resolvedTargetSpend.totalBloodSpent);
      }
      if (resolvedTargetSpend.totalInfectionSpent > 0) {
        addMarkerDelta(
          tDelta,
          "infection",
          -resolvedTargetSpend.totalInfectionSpent
        );
      }
    }
    if (injury.blessingSpentFromTarget > 0) {
      addMarkerDelta(tDelta, "blessing", -injury.blessingSpentFromTarget);
    }
    const inflictsInfection = attackInflictsInfectionMarkers(
      action.sourceId,
      action.parsed.hasInfectionMarkers,
      actionRoll.isCrit
    );
    const targetIsEireBerserker = unitHasEireBerserker(slot.profile, ruleset.catalog);
    const targetHasWrathOfGod = unitHasPilgrimBloodMarkerImmunity(
      slot.profile,
      ruleset.catalog
    );
    const bloodPlacedOnTarget =
      inflictsInfection || targetIsEireBerserker || targetHasWrathOfGod
        ? 0
        : injury.finalBloodPlacedOnTarget;
    if (
      (targetIsEireBerserker || targetHasWrathOfGod) &&
      !inflictsInfection &&
      injury.finalBloodPlacedOnTarget > 0
    ) {
      injury.notes.push(
        targetHasWrathOfGod
          ? "Wrath of God: immune to BLOOD MARKERS (0 placed)"
          : "Berserker: immune to BLOOD MARKERS (0 placed)"
      );
    }
    const infectionPlacedOnTarget = inflictsInfection
      ? injury.finalBloodPlacedOnTarget
      : 0;
    if (bloodPlacedOnTarget > 0) {
      addMarkerDelta(tDelta, "blood", bloodPlacedOnTarget);
    }
    if (infectionPlacedOnTarget > 0) {
      addMarkerDelta(tDelta, "infection", infectionPlacedOnTarget);
      injury.notes.push(
        `INFECTION MARKERS: +${infectionPlacedOnTarget} Infection`
      );
    }
    if (injury.perversionSinStripped > 0) {
      addMarkerDelta(tDelta, "sin", -injury.perversionSinStripped);
    }
    if (injury.appliesDownFlag) {
      tDelta.addFlags.push("down");
      tDelta.removeFlags.push("dug_in");
    }
    if (injury.appliesOoaFlag) {
      tDelta.addFlags.push("ooa");
      tDelta.removeFlags.push("dug_in");
    }
    if (injury.spendsToughFlag) {
      tDelta.addFlags.push("tough_spent");
    }
    if (triggeredMementoMori && !tDelta.addFlags.includes("memento_mori_spent")) {
      tDelta.addFlags.push("memento_mori_spent");
    }

    // Penitent's Phylactery (`Repudiation of Sin`, PSA p. 17):
    // Melee Attacks targeting HERETIC, THE COURT, or BLACK GRAIL place 1 extra BLOOD MARKER after the Injury Roll (even on No Effect).
    const slotEffFac = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      slot.profile
    );
    const slotKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      slotEffFac,
      slot.profile
    );
    if (
      !injury.appliesOoaFlag &&
      shouldPenitentsPhylacteryPlaceExtraBlood(
        attackerProfile,
        slotKws,
        action.isMeleeAttack,
        action.actionMode === "torture",
        ruleset.catalog
      )
    ) {
      addMarkerDelta(tDelta, "blood", 1);
      injury.notes.push(
        "Repudiation of Sin (Penitent's Phylactery): +1 extra Blood Marker"
      );
    }

    // Witchburner `Found Guilty` (Mercenaries p. 6):
    // After resolving an Injury Roll for Gavel of Justice or Divine Judgement against a Fallen Warband model,
    // place 1 extra BLOOD MARKER even on No Effect (independent of NEGATE FIRE).
    if (
      !injury.appliesOoaFlag &&
      directBloodCount === null &&
      shouldFoundGuiltyPlaceExtraBlood({
        state,
        catalog: ruleset.catalog,
        attackerProfile,
        targetProfile: slot.profile,
        sourceId: action.sourceId,
      })
    ) {
      addMarkerDelta(tDelta, "blood", 1);
      injury.notes.push("Found Guilty: +1 extra Blood Marker vs Fallen Warband");
    }

    // Hellbound Soul Contract `Fiery Exodus` (Rulebook p. 40): when taken OoA, +1 Blood to each enemy within 1" without NEGATE FIRE
    if (injury.appliesOoaFlag) {
      const fieryVictims = findHellboundSoulContractVictims(
        state,
        ruleset,
        slot.profile,
        slot.state
      );
      if (fieryVictims.length > 0) {
        for (const v of fieryVictims) {
          addMarkerDelta(getOrCreateDelta(deltaMap, v.unitId), "blood", 1);
        }
        injury.notes.push('Fiery Exodus: +1 Blood to adjacent enemies (≤1")');
      }
    }

    // Dark Blessing (Heretic Wretched, HL p. 11 / HNR p. 29): when taken OoA, +1 Blessing (max 6) to nearest friendly ELITE HERETIC
    if (injury.appliesOoaFlag) {
      const darkRec = findDarkBlessingRecipient(
        state,
        ruleset,
        slot.profile,
        slot.state
      );
      if (darkRec) {
        const curB =
          (state.units[darkRec.unitId]?.markers.blessing ?? 0) +
          (deltaMap.get(darkRec.unitId)?.markerDeltas.blessing ?? 0);
        if (curB < 6) {
          addMarkerDelta(getOrCreateDelta(deltaMap, darkRec.unitId), "blessing", 1);
        }
        injury.notes.push(
          `Dark Blessing: +1 Blessing to nearest friendly ELITE HERETIC [${darkRec.code}]`
        );
      }
    }

    // Armour of Cobar `Lead to Death` (Rulebook p. 67): +1 Blessing (max 6) whenever another friendly model is taken OoA
    if (injury.appliesOoaFlag) {
      const cobarBearers = findFriendlyArmourOfCobarBearers(
        state,
        ruleset,
        slot.profile.side,
        slot.profile.id
      );
      for (const cb of cobarBearers) {
        const curB =
          (state.units[cb.unitId]?.markers.blessing ?? 0) +
          (deltaMap.get(cb.unitId)?.markerDeltas.blessing ?? 0);
        if (curB < 6) {
          addMarkerDelta(getOrCreateDelta(deltaMap, cb.unitId), "blessing", 1);
        }
        injury.notes.push(
          `Lead to Death (Armour of Cobar): +1 Blessing on [${cb.code}]`
        );
      }
    }

    // The Mark of Cain `Retribution` (Rulebook p. 73): when an ACTION places N Blood on bearer, place N Blood on acting model
    if (
      bloodPlacedOnTarget > 0 &&
      slot.profile.id !== attackerId &&
      unitHasTheMarkOfCain(slot.profile, ruleset.catalog)
    ) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "blood",
        bloodPlacedOnTarget
      );
      injury.notes.push(
        `Retribution (The Mark of Cain): +${bloodPlacedOnTarget} Blood on [${attackerProfile.code}]`
      );
    }

    // Coin Hammer `Rune of Mammon` (Knights of Avarice, HL p. 16): +1 Blessing (max 6) on attacker when Injury places 1+ Blood
    if (
      bloodPlacedOnTarget > 0 &&
      unitHasCoinHammerWeapon(action.sourceId, action.shortLabel)
    ) {
      const curB =
        (state.units[attackerId]?.markers.blessing ?? 0) +
        (deltaMap.get(attackerId)?.markerDeltas.blessing ?? 0);
      if (curB < 6) {
        addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blessing", 1);
      }
      injury.notes.push(
        `Rune of Mammon (Coin Hammer): +1 Blessing on [${attackerProfile.code}]`
      );
    }

    // M8B.3b: Envy `Usurper's Saw-Wire` (`Bitterly Unsatisfying`, Court p. 31):
    // Taking an enemy Out of Action with De-Coronate places +2 SIN MARKERS on attacker.
    if (
      action.isUsurpersSawWire &&
      injury.appliesOoaFlag &&
      slot.profile.side !== attackerProfile.side
    ) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "sin", 2);
      injury.notes.push(
        `Bitterly Unsatisfying (Usurper's Saw-Wire): +2 SIN on [${attackerProfile.code}]`
      );
    }

    // The Leviathan Shoal `Chosen Sons` (HNR p. 38): first Melee OoA grants TOUGH to Anointed Heretic Raider for rest of game
    if (
      injury.appliesOoaFlag &&
      shouldTriggerChosenSonsTough(
        state,
        ruleset,
        attackerProfile,
        attackerState,
        slot.profile,
        action.isMeleeAttack
      )
    ) {
      const atkDelta = getOrCreateDelta(deltaMap, attackerId);
      if (!atkDelta.addFlags.includes("chosen_sons_tough")) {
        atkDelta.addFlags.push("chosen_sons_tough");
      }
      injury.notes.push(
        `Chosen Sons: [${attackerProfile.code}] gained TOUGH for the rest of the game`
      );
    }

    // Sacred Affliction `Blessed Millstone` (`Weighted with Sin`, PSA p. 16):
    // On first Melee OoA kill of an enemy, unburden -> Move changes from -1" to +1" and reverts to normal +1 InjD Punishing Millstones.
    if (
      !input.deferPilgrimKillChoicesToPostDamage &&
      injury.appliesOoaFlag &&
      shouldTriggerBlessedMillstoneUnburden(
        attackerProfile,
        attackerState,
        slot.profile,
        action.isMeleeAttack,
        ruleset.catalog
      )
    ) {
      const atkDelta = getOrCreateDelta(deltaMap, attackerId);
      if (!atkDelta.addFlags.includes("millstone_freed")) {
        atkDelta.addFlags.push("millstone_freed");
      }
      injury.notes.push(
        `Weighted with Sin (Blessed Millstone): [${attackerProfile.code}] unburdened (+1" Move)`
      );
    }

    // Knights of Saint Lazarus `Knightly Code` (PSA p. 41):
    // On Melee OoA kill of enemy: +1 Blessing on Leper-Knight if slain foe had ELITE, else remove 1 Blood from self or ally within 3".
    if (!input.deferPilgrimKillChoicesToPostDamage && injury.appliesOoaFlag) {
      const knightlyEffect = resolveKnightlyCodeKillEffect(
        state,
        ruleset,
        attackerProfile,
        attackerState,
        slot.profile,
        slotKws,
        action.isMeleeAttack
      );
      if (knightlyEffect?.kind === "blessing") {
        const curB =
          (state.units[knightlyEffect.targetUnitId]?.markers.blessing ?? 0) +
          (deltaMap.get(knightlyEffect.targetUnitId)?.markerDeltas.blessing ?? 0);
        if (curB < 6) {
          addMarkerDelta(
            getOrCreateDelta(deltaMap, knightlyEffect.targetUnitId),
            "blessing",
            1
          );
        }
        injury.notes.push(
          `Knightly Code: slain ELITE → +1 Blessing on [${knightlyEffect.targetCode}]`
        );
      } else if (knightlyEffect?.kind === "heal_blood") {
        addMarkerDelta(
          getOrCreateDelta(deltaMap, knightlyEffect.targetUnitId),
          "blood",
          -1
        );
        injury.notes.push(
          `Knightly Code: −1 Blood from [${knightlyEffect.targetCode}]`
        );
      }
    }

    if (preInjuryForcedNotes.length > 0) {
      injury.notes.unshift(...preInjuryForcedNotes);
    }

    const targetIsOoaAfterInjury =
      injury.appliesOoaFlag || tDelta.addFlags.includes("ooa");
    const targetIsDownAfterInjury =
      slot.state.flags.includes("down") ||
      injury.appliesDownFlag ||
      tDelta.addFlags.includes("down");
    const targetFactionIdForDisp = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      slot.profile
    );
    const targetEffKwsForDisp = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      targetFactionIdForDisp,
      slot.profile
    );

    // Unified Post-Injury Straight-Line Knockbacks (`allowUpwardClimb: false`)
    // 1. Light of Samael (Court Pride p. 17): D6" away, <=40mm, even if Down
    if (action.isLightOfSamael && !targetIsOoaAfterInjury) {
      const pushDist =
        tDecision.forcedMoveDistanceOverride ?? Math.floor(rng() * 6) + 1;
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: pushDist,
        direction: "push_away",
        originPoint: { x: attackerState.x, y: attackerState.y },
        sourceLabel: "Light of Samael",
        maxBaseDiameterMm: 40,
        allowUpwardClimb: false,
        allowDownwardDrop: true,
        forbidEnemyEngagementZone: false,
        allowWhenDown: true,
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes);
    }

    // 2. Rocket-Propelled Grenade `Disposable Rocket` (Rulebook p. 73): D6" straight away
    if (action.isRocketPropelledGrenade && !targetIsOoaAfterInjury) {
      const pushDist =
        tDecision.forcedMoveDistanceOverride ?? Math.floor(rng() * 6) + 1;
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: pushDist,
        direction: "push_away",
        originPoint: { x: attackerState.x, y: attackerState.y },
        sourceLabel: "Rocket-Propelled Grenade",
        allowUpwardClimb: false,
        allowDownwardDrop: true,
        forbidEnemyEngagementZone: false,
        allowWhenDown: false,
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes);
    }

    // 3. Sultanate Grand Cannon / Mobile Sultanate Grand Cannon `Unstoppable Object` (Rulebook p. 72 / Sultanate p. 21): D6" away, even if Down
    if (action.isSultanateGrandCannon && !targetIsOoaAfterInjury) {
      const pushDist =
        tDecision.forcedMoveDistanceOverride ?? Math.floor(rng() * 6) + 1;
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: pushDist,
        direction: "push_away",
        originPoint: { x: attackerState.x, y: attackerState.y },
        sourceLabel: action.shortLabel,
        allowUpwardClimb: false,
        allowDownwardDrop: true,
        forbidEnemyEngagementZone: false,
        allowWhenDown: true,
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes);
    }

    // 4. Sea Hag Infernal Bomb `Mighty Explosion` (Naval Raiders p. 34):
    // D3" per hit model (even if Down): direct/base-scatter hit -> away from Sea Hag; splash -> radially away from landed blast point.
    if (action.isInfernalBomb && !targetIsOoaAfterInjury) {
      const pushDist =
        tDecision.forcedMoveDistanceOverride ?? Math.floor(rng() * 3) + 1;
      const blastCenter =
        blastOutcome?.blastCenter ??
        preview.targetPoint ?? { x: attackerState.x, y: attackerState.y };
      const originPt = slot.getsDirectOrScatterBaseBonus
        ? { x: attackerState.x, y: attackerState.y }
        : { x: blastCenter.x, y: blastCenter.y };
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: pushDist,
        direction: "push_away",
        originPoint: originPt,
        sourceLabel: "Mighty Explosion (Infernal Bomb)",
        allowUpwardClimb: false,
        allowDownwardDrop: true,
        forbidEnemyEngagementZone: false,
        allowWhenDown: true,
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes);
    }

    // 5. Combat Biologist Vivisector `Inflict Pain` (Mercenaries p. 9):
    // Crit vs non-ARTIFICIAL <=40mm: D3" straight away (`allowUpwardClimb: false`, `allowDownwardDrop: false`,
    // `forbidEnemyEngagementZone: true`, Retreat Free Strikes preserved).
    if (
      action.isVivisector &&
      action.isMeleeAttack &&
      actionRoll.isCrit &&
      !targetIsOoaAfterInjury &&
      !targetEffKwsForDisp.has("ARTIFICIAL")
    ) {
      const pushDist =
        tDecision.forcedMoveDistanceOverride ?? Math.floor(rng() * 3) + 1;
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: pushDist,
        direction: "push_away",
        originPoint: { x: attackerState.x, y: attackerState.y },
        sourceLabel: "Inflict Pain (Vivisector)",
        maxBaseDiameterMm: 40,
        allowUpwardClimb: false,
        allowDownwardDrop: false,
        forbidEnemyEngagementZone: true,
        allowWhenDown: false,
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes, {
        triggerRetreatFreeStrikes:
          disp.moved && action.actionMode !== "free_strike",
      });
    }

    // Apply Mortal Suffering +Sin to chosen friendly DEMONIC recipient (defaults to attacker if DEMONIC, else first eligible)
    if (injury.mortalSufferingSinGained > 0 && preview.mortalSufferingRecipients.length > 0) {
      const recId =
        tDecision.mortalSufferingRecipientId &&
        preview.mortalSufferingRecipients.some(
          (r) => r.unitId === tDecision.mortalSufferingRecipientId
        )
          ? tDecision.mortalSufferingRecipientId
          : preview.mortalSufferingRecipients.find((r) => r.unitId === attackerId)
              ?.unitId ?? preview.mortalSufferingRecipients[0].unitId;
      addMarkerDelta(
        getOrCreateDelta(deltaMap, recId),
        "sin",
        injury.mortalSufferingSinGained
      );
    }

    // Iron Curule of Wrath `Exterminans Omnium`: +1 Sin (capped at 6) on attacking Wrath DEMONIC model when FIRE attack causes enemy Injury Roll
    const attackerEffKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      resolveUnitEffectiveFactionId(state, ruleset.catalog, attackerProfile),
      attackerProfile
    );
    const exterminansSinGained = evaluateExterminansOmniumSinGain({
      state,
      catalog: ruleset.catalog,
      attackerProfile,
      attackerKws: attackerEffKws,
      targetSide: slot.profile.side,
      attackHasFire: attackHasEffectiveFire,
      madeInjuryRoll: injury.allDice.length > 0,
    });
    if (exterminansSinGained > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "sin",
        exterminansSinGained
      );
      injury.notes.push("Exterminans Omnium (FIRE): +1 Sin on attacker");
    }

    // 6. Tormentor Chain `Dragged Forwards` <= 12" straight-line pull on <= 40mm base (Rulebook p. 36)
    const pullReq = tDecision.tormentorPullInches ?? 0;
    if (action.isTormentorChain && pullReq > 0 && !targetIsOoaAfterInjury) {
      const rawPulled = computeStraightLinePullDestination({
        board: state.board,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        losRules: ruleset.los,
        attackerProfile,
        attackerState,
        targetProfile: slot.profile,
        targetState: slot.state,
        allUnits,
        pullDistanceInches: Math.min(12, pullReq),
      });
      const disp = resolveRulesetForcedDisplacement({
        state,
        ruleset,
        targetProfile: slot.profile,
        targetState: slot.state,
        targetIsDown: targetIsDownAfterInjury,
        distanceInches: Math.min(12, pullReq),
        direction: "pull_toward",
        originPoint: { x: attackerState.x, y: attackerState.y },
        sourceLabel: "Dragged Forwards",
        maxBaseDiameterMm: 40,
        allowUpwardClimb: true,
        allowDownwardDrop: true,
        forbidEnemyEngagementZone: false,
        allowWhenDown: true,
        rawDestOverride: { x: rawPulled.x, y: rawPulled.y, z: rawPulled.z },
        blockers: buildActiveBlockersExcluding(slot.profile.id),
        manualFallInjuryDice: tDecision.manualPullFallInjuryDice,
        rng,
      });
      applyForcedDisplacementResult(disp, injury.notes, { recordPull: true });
    }

    // Lance of Asmoday Ranged Critical `New Sensations`: primary target is also Taken Down if still standing after Injury Roll (Fix #6)
    const wasStandingBefore = !slot.state.flags.includes("down");
    let newSensationsExtraBlood = 0;
    if (
      action.isLanceOfAsmoday &&
      action.isRangedAttack &&
      actionRoll.isCrit &&
      slot.profile.id === effectiveTargetUnit?.profile.id &&
      !tDelta.addFlags.includes("ooa") &&
      !tDelta.addFlags.includes("down") &&
      wasStandingBefore
    ) {
      addMarkerDelta(tDelta, "blood", 1);
      newSensationsExtraBlood = 1;
      tDelta.addFlags.push("down");
      if (!tDelta.removeFlags.includes("dug_in")) {
        tDelta.removeFlags.push("dug_in");
      }
      injury.notes.push(
        "New Sensations (Lance of Asmoday Crit): target is Taken Down (+1 Blood & Down)"
      );
    }

    // Rulebook p. 23 & Fix #6: Post-Injury Ledge Knockdown Check (runs AFTER Oracle Beast Cloak / Standfast / Torture / New Sensations!)
    const ledgeCheckOutcome = maybeResolvePostDownLedgeKnockdown({
      targetProfile: slot.profile,
      targetState: slot.state,
      wasStandingBefore,
      tDelta,
      tDecision,
      notesOut: injury.notes,
      pendingPlacedBlood: bloodPlacedOnTarget + newSensationsExtraBlood,
      pendingPlacedInfection: infectionPlacedOnTarget,
    });
    const ledgeCheckSummary = ledgeCheckOutcome.summary;

    // Milestone 5C: Post-Injury Envy (`Potestas Negata`) & Gluttony (`Omnia Devoranda`, `Belly of the Beast`, `Eater of the Flesh`)
    const targetTakenDown =
      (tDelta.addFlags.includes("down") || ledgeCheckOutcome.deferred) &&
      !tDelta.addFlags.includes("ooa");
    const targetTakenOoa = tDelta.addFlags.includes("ooa");
    const potestasRecipients = evaluatePotestasNegataSinRecipients({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetSide: slot.profile.side,
      targetTakenDownOrOoa: (wasStandingBefore && targetTakenDown) || targetTakenOoa,
    });
    for (const rid of potestasRecipients) {
      addMarkerDelta(getOrCreateDelta(deltaMap, rid), "sin", 1);
    }
    if (potestasRecipients.length > 0) {
      injury.notes.push(
        `Potestas Negata: +1 Sin to ${potestasRecipients.length} friendly DEMONIC model(s) ≤6"`
      );
    }

    const omniaDownSinGained = evaluateOmniaDevorandaDownSinGain({
      state,
      catalog: ruleset.catalog,
      attackerProfile,
      attackerKws: attackerEffKws,
      targetId: slot.profile.id,
      wasStandingBefore,
      targetTakenDown,
    });
    if (omniaDownSinGained > 0) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "sin", omniaDownSinGained);
      injury.notes.push("Omnia Devoranda (Down): +1 Sin on attacker");
    }

    const bellyRetaliation = evaluateBellyOfTheBeastBloodRetaliation({
      catalog: ruleset.catalog,
      attackerId,
      targetProfile: slot.profile,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      bloodPlacedOnTarget: injury.finalBloodPlacedOnTarget,
    });
    if (bellyRetaliation > 0) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blood", bellyRetaliation);
      injury.notes.push("Belly of the Beast: +1 Blood on Melee attacker");
    }

    const isTrueAttackForWoundedPride =
      (action.isRangedAttack || action.isMeleeAttack) &&
      action.actionMode !== "torture" &&
      !action.isRainingBlood &&
      !action.isDispassionateGaze &&
      !action.isCharmOfAcedia;
    const woundedPrideReflected = evaluateWoundedPrideBloodReflection({
      catalog: ruleset.catalog,
      attackerId,
      attackerKws: attackerEffKws,
      targetProfile: slot.profile,
      isTrueAttack: isTrueAttackForWoundedPride,
      bloodPlacedOnTarget: injury.finalBloodPlacedOnTarget,
    });
    if (woundedPrideReflected > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "blood",
        woundedPrideReflected
      );
      injury.notes.push(
        `Wounded Pride: +${woundedPrideReflected} Blood reflected onto non-ELITE attacker`
      );
    }

    const slotEffKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      resolveUnitEffectiveFactionId(state, ruleset.catalog, slot.profile),
      slot.profile
    );
    const attackerBlockedFromBloodRemoval = Boolean(
      findOpposingDisturbingPresenceWarlock(state, ruleset, attackerId)
    );
    const liveAttackerBlood = Math.max(
      0,
      (attackerState.markers.blood ?? 0) +
        (deltaMap.get(attackerId)?.markerDeltas.blood ?? 0)
    );
    const rawEaterHeal = evaluateEaterOfTheFleshBloodHeal({
      catalog: ruleset.catalog,
      attackerProfile,
      attackerKws: attackerEffKws,
      targetId: slot.profile.id,
      targetKws: slotEffKws,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      bloodPlacedOnTarget: injury.finalBloodPlacedOnTarget,
      targetTakenOoa,
      attackerCurrentBlood: liveAttackerBlood,
    });
    const eaterHeal = attackerBlockedFromBloodRemoval ? 0 : rawEaterHeal;
    if (eaterHeal > 0) {
      addMarkerDelta(getOrCreateDelta(deltaMap, attackerId), "blood", -eaterHeal);
      injury.notes.push(`Eater of the Flesh: −${eaterHeal} Blood on attacker`);
    } else if (rawEaterHeal > 0 && attackerBlockedFromBloodRemoval) {
      injury.notes.push(
        'Disturbing Presence (≤1"): blocked Eater of the Flesh Blood removal'
      );
    }

    // Milestone 5E.2: Combat Biologist `Prize Specimens` (+1 BLESSING MARKER on Melee OoA vs DEMONIC / BLACK GRAIL)
    const prizeBlessing = evaluatePrizeSpecimensBlessingGain({
      catalog: ruleset.catalog,
      attackerProfile,
      targetSide: slot.profile.side,
      targetKws: slotEffKws,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      targetTakenOoa,
    });
    if (prizeBlessing > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "blessing",
        prizeBlessing
      );
      injury.notes.push("Prize Specimens: +1 BLESSING MARKER on Combat Biologist");
    }

    // Milestone 5D: Black Grail post-injury melee hooks (`Beelzebub's Touch`, `Pestilent`, `Pestilent Fang`, `Infected Proboscis`, `Parasite Host`)
    const liveAtkBloodAfterEater = Math.max(0, liveAttackerBlood - eaterHeal);
    const liveAtkInfection = Math.max(
      0,
      (attackerState.markers.infection ?? 0) +
        (deltaMap.get(attackerId)?.markerDeltas.infection ?? 0)
    );
    const bgPost = evaluateBlackGrailPostInjuryHooks({
      catalog: ruleset.catalog,
      attackerProfile,
      attackerCurrentBlood: liveAtkBloodAfterEater,
      attackerCurrentInfection: liveAtkInfection,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      actionSourceId: action.sourceId,
      bloodPlaced: bloodPlacedOnTarget,
      infectionPlaced: infectionPlacedOnTarget,
      skipParasiteHost: Boolean(input.deferParasiteHostToPostDamage),
    });
    if (bgPost.extraTargetInfection > 0) {
      addMarkerDelta(tDelta, "infection", bgPost.extraTargetInfection);
    }
    const effectiveBgBloodHeal = attackerBlockedFromBloodRemoval
      ? 0
      : bgPost.attackerBloodHeal;
    if (effectiveBgBloodHeal > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "blood",
        -effectiveBgBloodHeal
      );
    } else if (bgPost.attackerBloodHeal > 0 && attackerBlockedFromBloodRemoval) {
      injury.notes.push('Disturbing Presence (≤1"): blocked Blood removal on attacker');
    }
    if (bgPost.attackerInfectionHeal > 0) {
      addMarkerDelta(
        getOrCreateDelta(deltaMap, attackerId),
        "infection",
        -bgPost.attackerInfectionHeal
      );
    }
    if (bgPost.notes.length > 0) {
      injury.notes.push(
        ...bgPost.notes.filter(
          (note) =>
            !(attackerBlockedFromBloodRemoval && /−1 Blood\b/.test(note))
        )
      );
    }

    // Milestone 5E.2: Amalgam `Absorb` (Black Grail p. 16) — any model taken OoA within 1" of a live Amalgam
    if (targetTakenOoa && !slot.state.flags.includes("ooa")) {
      const pendingBloodByUnit = new Map<string, number>();
      for (const [uid, d] of deltaMap.entries()) {
        if (typeof d.markerDeltas.blood === "number") {
          pendingBloodByUnit.set(uid, d.markerDeltas.blood);
        }
      }
      const absorbHits = evaluateAmalgamAbsorbTriggers({
        state,
        ruleset,
        ooaUnitId: slot.profile.id,
        ooaProfile: slot.profile,
        ooaState: slot.state,
        extraBloodDeltaByUnit: pendingBloodByUnit,
        isBloodRemovalBlockedForUnit: (uid) =>
          Boolean(findOpposingDisturbingPresenceWarlock(state, ruleset, uid)),
      });
      for (const abs of absorbHits) {
        const absDelta = getOrCreateDelta(deltaMap, abs.amalgamId);
        if (abs.bloodHeal > 0) {
          addMarkerDelta(absDelta, "blood", -abs.bloodHeal);
          injury.notes.push(`Absorb ([${abs.code}]): −1 Blood`);
        } else if (abs.bloodBlockedByDisturbingPresence) {
          injury.notes.push(
            `Disturbing Presence: blocked Absorb Blood heal on [${abs.code}]`
          );
        }
        if (abs.refreshTough) {
          if (!absDelta.removeFlags.includes("tough_spent")) {
            absDelta.removeFlags.push("tough_spent");
          }
          injury.notes.push(`Absorb ([${abs.code}]): TOUGH refreshed (≥40mm OoA)`);
        }
      }
    }

    if (slot.hitSwapNote && !injury.notes.includes(slot.hitSwapNote)) {
      injury.notes.unshift(slot.hitSwapNote);
    }

    const netBloodPlacedOnTarget = Math.max(
      0,
      (tDelta.markerDeltas.blood ?? 0) + injury.bloodSpentFromTarget
    );
    const finalTargetOutcome = tDelta.addFlags.includes("ooa")
      ? "OUT_OF_ACTION"
      : tDelta.addFlags.includes("down") &&
        injury.finalOutcome !== "DOWN" &&
        injury.finalOutcome !== "TAKEN_DOWN"
      ? "TAKEN_DOWN"
      : injury.finalOutcome;
    const finalTargetOutcomeLabel =
      finalTargetOutcome === "OUT_OF_ACTION"
        ? "Out of Action"
        : finalTargetOutcome === "TAKEN_DOWN"
        ? "Taken Down"
        : injury.outcomeLabel;

    targetInjuries.push({
      targetProfile: slot.profile,
      isFriendlySplash: slot.isFriendlySplash,
      isMeleeChainSplash: slot.isMeleeChainSplash,
      injury,
      pulledTo,
      forcedMoveTelemetry,
    });

    const fallCausedOoA =
      ledgeCheckSummary?.fallOutcomeLabel === "Out of Action" ||
      forcedPullFallSummary?.fallOutcomeLabel === "Out of Action";
    const directAttackOoA =
      finalTargetOutcome === "OUT_OF_ACTION" &&
      (injury.appliesOoaFlag || injury.finalOutcome === "OUT_OF_ACTION" || !fallCausedOoA);

    logTargets.push({
      unitId: slot.profile.id,
      code: slot.profile.code,
      name: slot.profile.name,
      isFriendlySplash: slot.isFriendlySplash || undefined,
      isMeleeChainSplash: slot.isMeleeChainSplash || undefined,
      injuryPoolDesc: injury.poolSummary,
      injuryDice: injury.allDice.length > 0 ? injury.allDice : undefined,
      injuryFlatMod: injury.netFlatMod,
      injuryTotal: injury.allDice.length > 0 ? injury.total : undefined,
      outcome: finalTargetOutcome,
      outcomeLabel: finalTargetOutcomeLabel,
      bloodPlaced: netBloodPlacedOnTarget,
      bloodSpent: injury.bloodSpentFromTarget || undefined,
      blessingSpent: injury.blessingSpentFromTarget || undefined,
      sinGainedByAttacker:
        injury.mortalSufferingSinGained +
          exterminansSinGained +
          omniaDownSinGained || undefined,
      sinStrippedByOpponent: injury.perversionSinStripped || undefined,
      ...(usedBloodbath ? { usedBloodbath: true } : {}),
      ...(directAttackOoA ? { directAttackOoA: true } : {}),
      ...(fallCausedOoA ? { fallCausedOoA: true } : {}),
      ...(ledgeCheckSummary ? { ledgeCheck: ledgeCheckSummary } : {}),
      ...(forcedPullFallSummary
        ? { forcedPullFall: forcedPullFallSummary }
        : {}),
      ...(forcedMoveTelemetry ? { forcedMoveTelemetry } : {}),
      notes: [...injury.notes],
    });
  }

  // Lance of Asmoday Ranged Critical `New Sensations`: all OTHER enemy models within 2.0" (3D) of primary target are Taken Down (Fix #6)
  if (
    action.isLanceOfAsmoday &&
    action.isRangedAttack &&
    actionRoll.isCrit &&
    effectiveTargetUnit
  ) {
    const primaryCenterState = effectiveTargetUnit.state;
    const primaryProf = effectiveTargetUnit.profile;
    const alreadyHitIds = new Set(hitSlots.map((s) => s.profile.id));

    for (const cand of allUnits) {
      if (cand.profile.side === attackerProfile.side) continue;
      if (alreadyHitIds.has(cand.profile.id)) continue;
      if (isUnitNonBlocking(cand.state, ruleset.statusFlags)) continue;

      const g2 = measureBaseEdgeGap2D(
        {
          center: { x: primaryCenterState.x, y: primaryCenterState.y },
          rot: primaryCenterState.rot,
          base: primaryProf.base,
        },
        {
          center: { x: cand.state.x, y: cand.state.y },
          rot: cand.state.rot,
          base: cand.profile.base,
        }
      ).gap2D;
      const g3 = measureBaseEdgeGap3D(g2, primaryCenterState.z, cand.state.z);
      if (g3 > 2.0 + 1e-4) continue;

      const secDecision = input.perTargetDecisions?.[cand.profile.id];
      const secWasStanding = !cand.state.flags.includes("down");
      const secInjury = resolveTargetInjury({
        rulesetDice: ruleset.dice,
        targetCurrentBlood: cand.state.markers.blood ?? 0,
        targetCurrentBlessing: cand.state.markers.blessing ?? 0,
        targetIsAlreadyDown: !secWasStanding,
        targetIsActiveInActivation:
          state.activeActivation?.unitId === cand.profile.id,
        useBloodbath: false,
        extraBloodDiceSpent: 0,
        targetBlessingSpent: 0,
        baseInjuryDiceMod: 0,
        netFlatMod: 0,
        forceTakenDownNoRoll: true,
        perversionSinStripped: secDecision?.perversionSinStripped ?? 0,
        targetCurrentSin: cand.state.markers.sin ?? 0,
        rng,
      });

      const secDelta = getOrCreateDelta(deltaMap, cand.profile.id);
      if (secInjury.finalBloodPlacedOnTarget > 0) {
        addMarkerDelta(secDelta, "blood", secInjury.finalBloodPlacedOnTarget);
      }
      if (secInjury.perversionSinStripped > 0) {
        addMarkerDelta(secDelta, "sin", -secInjury.perversionSinStripped);
      }
      if (secInjury.appliesDownFlag) {
        secDelta.addFlags.push("down");
        secDelta.removeFlags.push("dug_in");
      }

      const secNotes = [
        `New Sensations (≤2" of [${primaryProf.code}]): Taken Down`,
        ...secInjury.notes,
      ];
      const secLedgeRes = maybeResolvePostDownLedgeKnockdown({
        targetProfile: cand.profile,
        targetState: cand.state,
        wasStandingBefore: secWasStanding,
        tDelta: secDelta,
        tDecision: secDecision,
        notesOut: secNotes,
        pendingPlacedBlood: secInjury.finalBloodPlacedOnTarget,
        pendingPlacedInfection: 0,
      });
      const secLedgeCheck = secLedgeRes.summary;

      const secOutcome = secDelta.addFlags.includes("ooa")
        ? "OUT_OF_ACTION"
        : "TAKEN_DOWN";
      targetInjuries.push({
        targetProfile: cand.profile,
        isFriendlySplash: false,
        isMeleeChainSplash: false,
        injury: secInjury,
        pulledTo: null,
      });
      logTargets.push({
        unitId: cand.profile.id,
        code: cand.profile.code,
        name: cand.profile.name,
        injuryPoolDesc: "New Sensations (Lance of Asmoday Crit)",
        outcome: secOutcome,
        outcomeLabel:
          secOutcome === "OUT_OF_ACTION" ? "Out of Action" : "Taken Down",
        bloodPlaced: Math.max(0, secDelta.markerDeltas.blood ?? 0),
        sinStrippedByOpponent: secInjury.perversionSinStripped || undefined,
        ...(secLedgeCheck ? { ledgeCheck: secLedgeCheck } : {}),
        notes: secNotes,
      });
    }
  }

  // Éire Rangers `Berserker` & Sacred Affliction `Wrath of God`: BLOOD MARKERS are NEVER placed from any source.
  // Cavalcade of the Tenth Plague `Sacrificial Lamb` (`Warded by Blood`): ignores & consumes first 1 BLOOD MARKER placed.
  for (const [uid, delta] of deltaMap.entries()) {
    const bloodAdded = delta.markerDeltas.blood ?? 0;
    if (bloodAdded > 0) {
      const pCheck = findUnitProfile(state, uid);
      const uCheck = state.units[uid];
      if (
        pCheck &&
        (unitHasEireBerserker(pCheck, ruleset.catalog) ||
          unitHasPilgrimBloodMarkerImmunity(pCheck, ruleset.catalog))
      ) {
        delete delta.markerDeltas.blood;
      } else if (
        pCheck &&
        uCheck &&
        unitHasActiveSacrificialLamb(pCheck, uCheck, ruleset.catalog) &&
        !delta.addFlags.includes("sacrificial_lamb_spent")
      ) {
        delta.addFlags.push("sacrificial_lamb_spent");
        if (bloodAdded <= 1) {
          delete delta.markerDeltas.blood;
        } else {
          delta.markerDeltas.blood = bloodAdded - 1;
        }
        const ti = targetInjuries.find((x) => x.targetProfile.id === uid);
        if (ti) {
          ti.injury.notes.push(
            "Warded by Blood (Sacrificial Lamb): ignored first 1 Blood Marker"
          );
        }
      }
    }
  }

  // 6. Determine Activation-End Triggers (Fix #10: RELOAD triggers ONLY after all X sub-attacks complete!)
  const hasReload =
    action.parsed.hasReload ||
    Boolean(action.canExcruciate && toggles.useExcruciate) ||
    puntGunOverchargeExecuted ||
    Boolean(action.canAutocannonFullAuto && toggles.useAutocannonFullAuto);

  let endsAttackerActivationReason: string | null = null;
  const attackerSelfKnockedDownOrOoa = targetInjuries.some(
    (ti) =>
      ti.targetProfile.id === attackerId &&
      (ti.injury.appliesDownFlag || ti.injury.appliesOoaFlag)
  );

  if (attackerSelfKnockedDownOrOoa) {
    endsAttackerActivationReason = "Attacker incapacitated by self-hit";
  } else if (puntGunOverchargeExecuted) {
    endsAttackerActivationReason = "Punt Gun Overcharge completed";
  } else if (
    actionRoll.endsActivationOnRiskyFail &&
    !unitHasSupremePontiffsCrucifix(attackerProfile, ruleset.catalog) &&
    !isActiveJointActivationNonRisky(state, attackerId)
  ) {
    endsAttackerActivationReason = "RISKY Success Roll failed";
  } else if (hasReload && subIdx >= subTotal) {
    endsAttackerActivationReason = "RELOAD completed";
  }

  const nextSubAttackRecommended =
    !endsAttackerActivationReason && subIdx < subTotal;

  const targetLabel = effectiveTargetUnit
    ? `[${effectiveTargetUnit.profile.code}] ${effectiveTargetUnit.profile.name}`
    : preview.targetPoint
    ? `Point (${preview.targetPoint.x.toFixed(1)}", ${preview.targetPoint.y.toFixed(1)}")`
    : "Target";

  const combatLogEntry: CombatLogEntry = {
    id: makeCombatId("cbt"),
    timestamp: Date.now(),
    turn: state.turn,
    kind: action.actionMode,
    attackerId,
    attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
    weaponOrSpellLabel: action.shortLabel,
    targetLabel,
    rangeInches: Number(preview.legality.gap3D.toFixed(2)),
    subAttackIndex: subTotal > 1 ? subIdx : undefined,
    subAttackTotal: subTotal > 1 ? subTotal : undefined,
    ...(meleeRedirect?.rolled
      ? {
          meleeRedirectRoll: {
            die: meleeRedirect.die,
            redirectedToUnitId: meleeRedirect.redirectedToUnitId,
            redirectedToLabel: meleeRedirect.redirectedToLabel,
            autoFailed: meleeRedirect.autoFailed,
          },
        }
      : {}),
    actionPoolDesc: actionRoll.poolSummary,
    actionDice: actionRoll.allDice.length > 0 ? actionRoll.allDice : undefined,
    actionTotal:
      actionRoll.outcome === "NO_ROLL" ? undefined : actionRoll.keptSum,
    actionOutcome: actionRoll.outcome,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
    ...((preStep1?.usedDivingCharge ?? preview.divingChargeBonusActive)
      ? { usedDivingCharge: true }
      : {}),
    ...((preStep1?.usedLongRangeModifier ??
      (action.isRangedAttack &&
        preview.legality.isLongRange &&
        !preview.effectiveIgnoreLongRange))
      ? { usedLongRangeModifier: true }
      : {}),
    ...((preStep1?.usedDefendedObstacle ??
      (action.isMeleeAttack &&
        preview.actionModifiers.some((m) => m.label === "Defended Obstacle")))
      ? { usedDefendedObstacle: true }
      : {}),
    ...((preStep1?.wasRiskyRoll ?? preview.isRisky)
      ? { wasRiskyRoll: true }
      : {}),
    ...(blastOutcome?.scatterApplied && blastOutcome.blastCenter
      ? {
          scatterInfo: {
            distanceInches: blastOutcome.scatterDistanceInches,
            angleDeg: blastOutcome.scatterAngleDeg,
            finalPoint: {
              x: Number(blastOutcome.blastCenter.x.toFixed(2)),
              y: Number(blastOutcome.blastCenter.y.toFixed(2)),
            },
            blocked: blastOutcome.scatterBlockedOrOffBoard,
          },
        }
      : {}),
    targets: logTargets,
    activationEndedReason: endsAttackerActivationReason,
  };

  // Tear It Down! (Rulebook p. 40): Any Field Shrine in the blast radius of a BLAST weapon is destroyed immediately
  const removedTerrainIds: string[] = [];
  if (blastOutcome?.blastCenter && action.parsed.blastRadiusInches > 0) {
    const bc = blastOutcome.blastCenter;
    const rad = action.parsed.blastRadiusInches;
    for (const piece of state.terrain) {
      if (!piece.tags.includes("field_shrine")) continue;
      const dist2D = pointInPolygon({ x: bc.x, y: bc.y }, piece.points)
        ? 0
        : distanceToPolygonEdges({ x: bc.x, y: bc.y }, piece.points);
      const shrineBaseZ = Math.max(0, piece.floorZ - 1.0);
      const dist3D = Math.hypot(dist2D, bc.z - shrineBaseZ);
      if (dist3D > rad + 1e-4) continue;
      if (!action.isDemonicAuraGrenade) {
        const shrineCenter = {
          x:
            piece.points.reduce((s, p) => s + p.x, 0) /
            Math.max(1, piece.points.length),
          y:
            piece.points.reduce((s, p) => s + p.y, 0) /
            Math.max(1, piece.points.length),
          z: piece.blockingZ,
        };
        const losToShrine = computePointToPointLoS25D({
          pointA: bc,
          pointB: shrineCenter,
          terrain: state.terrain,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          ignoreTerrainIds: new Set([piece.id]),
        });
        if (losToShrine === "BLOCKED") continue;
      }
      removedTerrainIds.push(piece.id);
    }
  }

  return {
    legal: true,
    illegalReason: null,
    actionRoll,
    meleeRedirect,
    blastOutcome,
    targetInjuries,
    unitDeltas: [...deltaMap.values()],
    ...(removedTerrainIds.length > 0 ? { removedTerrainIds } : {}),
    endsAttackerActivationReason,
    marksReloadEndAfterSequence: Boolean(hasReload && subIdx >= subTotal),
    setsCharmOfAcediaPending: false,
    consumesCharmOfAcedia: consumesCharm,
    consumesTaediumRisky: consumesTaedium,
    consumesDivingChargeBonus: preview.divingChargeBonusActive,
    ...(marksOmniaDevorandaMeleeDown
      ? { marksOmniaDevorandaMeleeDown: true }
      : {}),
    ...(appliedActivationTriggerKeys.length > 0
      ? { appliedActivationTriggerKeys }
      : {}),
    ...(bloodMagicCastSpent ? { bloodMagicCastSpent: true } : {}),
    ...(pendingManualLedgeChecks.length > 0
      ? { pendingManualLedgeChecks }
      : {}),
    ...(deferredLedgeChecks.length > 0
      ? { deferredLedgeChecks }
      : {}),
    subAttackIndex: subIdx,
    subAttackTotal: subTotal,
    nextSubAttackRecommended,
    combatLogEntry,
    rollLogEntries,
  };
}

/**
 * Resolves a direct Ranged or Melee Attack targeting an on-table `Field Shrine` terrain piece
 * (`Tear It Down!`, Rulebook p. 40): excludes the Field Shrine itself from self-blocking LoS,
 * requires no Injury Roll, and removes the Field Shrine from `state.terrain` on hit.
 */
export function executeDirectAttackAgainstFieldShrine(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  shrineTerrainId: string;
  manualActionDice?: readonly number[];
  rng?: () => number;
}): {
  legal: boolean;
  illegalReason: string | null;
  hit: boolean;
  actionRoll: ResolvedCombatActionRoll | null;
  removedTerrainIds: string[];
  combatLogEntry: CombatLogEntry | null;
  rollLogEntries: RollLogEntry[];
} {
  const { state, ruleset, attackerId, action, shrineTerrainId } = input;
  const attackerProfile = findUnitProfile(state, attackerId);
  const attackerState = state.units[attackerId];
  const shrine = state.terrain.find(
    (t) => t.id === shrineTerrainId && t.tags.includes("field_shrine")
  );
  if (!attackerProfile || !attackerState || !shrine) {
    return {
      legal: false,
      illegalReason: "Attacker or target Field Shrine not found.",
      hit: false,
      actionRoll: null,
      removedTerrainIds: [],
      combatLogEntry: null,
      rollLogEntries: [],
    };
  }

  const cx =
    shrine.points.reduce((s, p) => s + p.x, 0) /
    Math.max(1, shrine.points.length);
  const cy =
    shrine.points.reduce((s, p) => s + p.y, 0) /
    Math.max(1, shrine.points.length);
  const cz = Math.max(0, shrine.floorZ - 1.0);

  const legality = evaluateAttackTargetLegality({
    board: state.board,
    terrain: state.terrain,
    statusFlags: ruleset.statusFlags,
    losRules: ruleset.los,
    meleeRangeInches: ruleset.movement.meleeRangeInches,
    attackerProfile,
    attackerState,
    allUnits: listAllBoardUnits(state),
    isMeleeAttack: action.isMeleeAttack,
    isRangedAttack: action.isRangedAttack,
    isPistolInMelee: action.isPistolInMelee,
    rangeInches: action.rangeInches,
    requiresLoS: action.requiresLoS,
    allowGroundPointTarget: true,
    isGrenade: false,
    targetPoint: { x: cx, y: cy, z: cz + 0.5 },
    targetTerrainId: shrine.id,
    ignoreTerrainIds: new Set([shrine.id]),
  });

  if (!legality.legal) {
    return {
      legal: false,
      illegalReason: legality.reason,
      hit: false,
      actionRoll: null,
      removedTerrainIds: [],
      combatLogEntry: null,
      rollLogEntries: [],
    };
  }

  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: attackerFactionId,
    profile: attackerProfile,
  });
  const shrinePassiveRanged = evaluatePassiveRangedKeywords({
    attackerProfile,
    catalog: ruleset.catalog,
    isRangedAttack: action.isRangedAttack,
    category: action.category,
    shortLabel: action.shortLabel,
    isGrenade: action.isGrenade,
    isPistolInMelee: action.isPistolInMelee,
    hasPistol: action.parsed.hasPistol,
    hasShotgun: action.parsed.hasShotgun,
  });
  let diceMod =
    (action.isRangedAttack
      ? attackerMetrics.rangedDice ?? 0
      : attackerMetrics.meleeDice ?? 0) + action.parsed.actionDiceMod;
  if (
    action.isRangedAttack &&
    legality.isLongRange &&
    !action.parsed.hasShotgun &&
    !action.parsed.hasIgnoreLongRange &&
    !shrinePassiveRanged.ignoreLongRange
  ) {
    diceMod -= 1;
  }
  if (action.isRangedAttack && legality.isElevatedPosition) {
    diceMod += Math.max(
      getElevatedRangedDiceBonus(attackerProfile, ruleset.catalog),
      unitHasMarksmanshipOfIronWall(state, ruleset.catalog, attackerProfile)
        ? 2
        : 1
    );
  }
  if (
    attackerState.flags.includes("down") &&
    !unitHasGures(attackerProfile, ruleset.catalog)
  ) {
    diceMod -= 1;
  }
  if (attackerState.flags.includes("shell_shocked")) diceMod -= 1;

  const critThreshold = getSideCritThreshold(
    state,
    ruleset,
    attackerProfile.side,
    attackerProfile
  );
  const actionRoll = resolveCombatActionRoll({
    rulesetDice: ruleset.dice,
    rollKind: action.rollKind,
    diceMod,
    isRisky: Boolean(
      state.sideState?.[attackerProfile.side]?.shaken ||
        unitHasSevereNerveDamage(attackerProfile, ruleset.catalog)
    ),
    critTargetOverride: critThreshold,
    manualActionDice: input.manualActionDice,
    rng: input.rng,
  });

  const hit = actionRoll.isHit;
  const removedTerrainIds = hit ? [shrine.id] : [];
  const rollOutcomeLabel =
    actionRoll.outcome === "CRITICAL"
      ? "Critical"
      : actionRoll.outcome === "SUCCESS"
      ? "Success"
      : "Fail";
  const rollLogEntries: RollLogEntry[] =
    actionRoll.allDice.length > 0
      ? [
          {
            id: makeCombatId("roll"),
            timestamp: Date.now(),
            turn: state.turn,
            mode: "action",
            actorLabel: `[${attackerProfile.code}] Attack vs ${shrine.label}`,
            diceMod,
            armourMod: 0,
            flatMod: 0,
            allDice: actionRoll.allDice,
            keptSum: actionRoll.keptSum,
            total: actionRoll.keptSum,
            outcome:
              actionRoll.outcome === "CRITICAL"
                ? "CRITICAL"
                : actionRoll.outcome === "SUCCESS"
                ? "SUCCESS"
                : "FAIL",
            outcomeLabel: rollOutcomeLabel,
          },
        ]
      : [];

  const combatLogEntry: CombatLogEntry = {
    id: makeCombatId("cbt"),
    timestamp: Date.now(),
    turn: state.turn,
    kind: action.actionMode,
    attackerId,
    attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
    weaponOrSpellLabel: action.shortLabel,
    targetLabel: shrine.label,
    rangeInches: Number(legality.gap3D.toFixed(2)),
    actionPoolDesc: actionRoll.poolSummary,
    actionDice: actionRoll.allDice.length > 0 ? actionRoll.allDice : undefined,
    actionTotal:
      actionRoll.outcome === "NO_ROLL" ? undefined : actionRoll.keptSum,
    actionOutcome: actionRoll.outcome,
    targets: [],
  };

  return {
    legal: true,
    illegalReason: null,
    hit,
    actionRoll,
    removedTerrainIds,
    combatLogEntry,
    rollLogEntries,
  };
}

/**
 * Resolves a direct Ranged (`HEAVY`) or Melee Attack against an attackable scenario
 * board marker (e.g., Scenario VII Supply Cache Marker, Rulebook p. 89):
 * uses standard v1.1 `2D6` Success Roll + modifiers (`Ranged`/`Melee`, weapon `±DICE`,
 * Long Range `-1D`, Elevated `+1D`, `Down` `-1D`, `Off-Hand` `-1D`, Blessing `+1D`,
 * opponent-gated Blood/Infect `-1D`, Sloth `⚡ Taedium`, `FLAMETHROWER` auto-Success,
 * `FUMBLE <= 2` self-hit, `RELOAD`), requires `0` Injury Roll, and reports `hit: true`
 * on `SUCCESS`, `CRITICAL`, or `AUTO_SUCCESS`.
 */
export function executeDirectAttackAgainstScenarioMarker(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  markerLabel: string;
  distanceInches: number;
  isLongRange: boolean;
  isElevatedPosition: boolean;
  toggles?: CombatAttackToggles;
  manualActionDice?: readonly number[];
  rng?: () => number;
}): {
  hit: boolean;
  isFumble: boolean;
  riskyFailedEndActivation: boolean;
  actionRoll: ResolvedCombatActionRoll;
  blessingSpent: number;
  bloodSpentByOpponent: number;
  infectionSpentByOpponent: number;
  taediumTriggered: boolean;
  combatLogEntry: CombatLogEntry;
  rollLogEntries: RollLogEntry[];
} {
  const {
    state,
    ruleset,
    attackerId,
    action,
    markerLabel,
    distanceInches,
    isLongRange,
    isElevatedPosition,
    toggles,
  } = input;
  const attackerProfile = findUnitProfile(state, attackerId)!;
  const attackerState = state.units[attackerId]!;
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  const attackerMetrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: attackerFactionId,
    profile: attackerProfile,
  });
  const passiveRanged = evaluatePassiveRangedKeywords({
    attackerProfile,
    catalog: ruleset.catalog,
    isRangedAttack: action.isRangedAttack,
    category: action.category,
    shortLabel: action.shortLabel,
    isGrenade: action.isGrenade,
    isPistolInMelee: action.isPistolInMelee,
    hasPistol: action.parsed.hasPistol,
    hasShotgun: action.parsed.hasShotgun,
  });

  let diceMod =
    (action.isRangedAttack
      ? attackerMetrics.rangedDice ?? 0
      : attackerMetrics.meleeDice ?? 0) + action.parsed.actionDiceMod;

  if (
    action.isRangedAttack &&
    isLongRange &&
    !action.parsed.hasShotgun &&
    !action.parsed.hasIgnoreLongRange &&
    !passiveRanged.ignoreLongRange
  ) {
    diceMod -= 1;
  }
  if (
    action.isRangedAttack &&
    isElevatedPosition &&
    !action.parsed.hasIgnoreElevatedPosition
  ) {
    diceMod += Math.max(
      getElevatedRangedDiceBonus(attackerProfile, ruleset.catalog),
      unitHasMarksmanshipOfIronWall(state, ruleset.catalog, attackerProfile)
        ? 2
        : 1
    );
  }
  if (
    action.isMeleeAttack &&
    action.isOffHand &&
    !action.parsed.hasIgnoreOffHand
  ) {
    diceMod -= 1;
  }
  if (
    attackerState.flags.includes("down") &&
    !unitHasGures(attackerProfile, ruleset.catalog)
  ) {
    diceMod -= 1;
  }
  if (attackerState.flags.includes("shell_shocked")) {
    diceMod -= 1;
  }

  const availBless = attackerState.markers.blessing ?? 0;
  const blessingSpent = Math.max(
    0,
    Math.min(availBless, Math.round(toggles?.attackerBlessingSpent ?? 0))
  );
  const availBlood = attackerState.markers.blood ?? 0;
  const bloodSpentByOpponent = Math.max(
    0,
    Math.min(
      availBlood,
      Math.round(toggles?.attackerBloodSpentByOpponent ?? 0)
    )
  );
  const availInf = attackerState.markers.infection ?? 0;
  const infectionSpentByOpponent = Math.max(
    0,
    Math.min(
      availInf,
      Math.round(toggles?.attackerInfectionSpentByOpponent ?? 0)
    )
  );
  const manualMod = Math.max(
    -6,
    Math.min(6, Math.round(toggles?.manualActionDiceMod ?? 0))
  );
  diceMod +=
    blessingSpent -
    bloodSpentByOpponent -
    infectionSpentByOpponent +
    manualMod;

  const act =
    state.activeActivation?.unitId === attackerId
      ? state.activeActivation
      : null;
  const taediumTriggered = Boolean(
    (toggles?.useTaediumRisky || act?.taediumRiskyPending) &&
      action.rollKind === "2d6"
  );
  const isRisky = Boolean(
    action.parsed.hasRisky ||
      taediumTriggered ||
      state.sideState?.[attackerProfile.side]?.shaken ||
      unitHasSevereNerveDamage(attackerProfile, ruleset.catalog) ||
      findOpposingLanxCiborumBearer(state, ruleset, attackerId)
  );

  const critThreshold = getSideCritThreshold(
    state,
    ruleset,
    attackerProfile.side,
    attackerProfile
  );
  const rollKind: "2d6" | "auto_success" | "no_roll" =
    action.parsed.hasFlamethrower || action.rollKind === "auto_success"
      ? "auto_success"
      : action.rollKind;

  const actionRoll = resolveCombatActionRoll({
    rulesetDice: ruleset.dice,
    rollKind,
    diceMod,
    isRisky,
    hasFumble: action.parsed.hasFumble,
    critTargetOverride: critThreshold,
    manualActionDice: input.manualActionDice,
    rng: input.rng,
  });

  const isFumble = actionRoll.outcome === "FUMBLE";
  const hit =
    !isFumble &&
    (actionRoll.isHit ||
      actionRoll.outcome === "AUTO_SUCCESS" ||
      actionRoll.outcome === "SUCCESS" ||
      actionRoll.outcome === "CRITICAL");
  const riskyFailedEndActivation = Boolean(
    isFumble || (isRisky && !hit)
  );

  const rollOutcomeLabel =
    actionRoll.outcome === "AUTO_SUCCESS"
      ? "Auto-Success"
      : actionRoll.outcome === "FUMBLE"
      ? "FUMBLE!"
      : actionRoll.outcome === "CRITICAL"
      ? "Critical"
      : actionRoll.outcome === "SUCCESS"
      ? "Success"
      : "Fail";

  const rollLogEntries: RollLogEntry[] =
    actionRoll.allDice.length > 0
      ? [
          {
            id: makeCombatId("roll"),
            timestamp: Date.now(),
            turn: state.turn,
            mode: "action",
            actorLabel: `[${attackerProfile.code}] ${action.shortLabel} vs ${markerLabel}`,
            diceMod,
            armourMod: 0,
            flatMod: 0,
            allDice: actionRoll.allDice,
            keptSum: actionRoll.keptSum,
            total: actionRoll.keptSum,
            outcome:
              actionRoll.outcome === "CRITICAL"
                ? "CRITICAL"
                : actionRoll.outcome === "SUCCESS"
                ? "SUCCESS"
                : "FAIL",
            outcomeLabel: rollOutcomeLabel,
          },
        ]
      : [];

  const combatLogEntry: CombatLogEntry = {
    id: makeCombatId("cbt"),
    timestamp: Date.now(),
    turn: state.turn,
    kind: action.actionMode,
    attackerId,
    attackerLabel: `[${attackerProfile.code}] ${attackerProfile.name}`,
    weaponOrSpellLabel: action.shortLabel,
    targetLabel: markerLabel,
    rangeInches: Number(distanceInches.toFixed(2)),
    actionPoolDesc: actionRoll.poolSummary,
    actionDice: actionRoll.allDice.length > 0 ? actionRoll.allDice : undefined,
    actionTotal:
      actionRoll.outcome === "NO_ROLL" || actionRoll.outcome === "AUTO_SUCCESS"
        ? undefined
        : actionRoll.keptSum,
    actionOutcome: actionRoll.outcome,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
    usedLongRangeModifier: action.isRangedAttack && isLongRange,
    wasRiskyRoll: isRisky,
    targets: [],
  };

  return {
    hit,
    isFumble,
    riskyFailedEndActivation,
    actionRoll,
    blessingSpent,
    bloodSpentByOpponent,
    infectionSpentByOpponent,
    taediumTriggered,
    combatLogEntry,
    rollLogEntries,
  };
}

