import {
  computeNetInjuryModifier,
  evaluateAttackTargetLegality,
  getBloodbathMarkerCost,
  getInjuryKeepCount,
  resolveBlastAndScatterTargets,
  resolveGroundPointElevationZ,
  type AttackTargetLegalityResult,
  type CombatModifierTerm,
  type NetInjuryModifierBreakdown,
  type ResolvedBlastOutcome,
} from "../../../engine/combat";
import {
  computeCombinedAttackOdds,
  computeInjuryOdds,
  type CombinedAttackOddsResult,
  type InjuryOddsInput,
  type InjuryOddsResult,
} from "../../../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitToPointLoS25D,
  detectLedgeDropOffProximity,
  distance2D,
  evaluateTargetCover25D,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInBase,
  pointInPolygon,
  roundCoord,
  type TargetCoverEvaluation25D,
} from "../../../engine/geometry";
import { sanitizeLedgeDropOffLanding } from "../../../engine/matchLoop";
import type {
  LedgeDropProximity,
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  canUnitUseConcentratedAttack,
  getPatronBloodbathDiscount,
  isActiveJointActivationNonRisky,
} from "../fireteamRules";
import {
  collectUnitTraitTokens,
  getSideCritThreshold,
  getTemporalAssassinActivationState,
  unitHasSlothful,
  unitKnowsSpell,
} from "../activationRules";
import {
  canCastGoeticSpell,
  isBestialSkinCloakAvailableThisTurn,
} from "../goeticRules";
import {
  resolveCatalogModel,
  v1_0Ruleset,
} from "../index";
import {
  computeUnitWeregildAndStats,
  COURT_BASE_FACTION_ID,
  COURT_SIN_FACTION_IDS,
  isDesecratedSaintProfile,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
  resolveUnitToughStatus,
  type UnitToughResolution,
} from "../loadoutRules";
import {
  evaluatePassiveAttackActionModifiers,
  evaluatePassiveCombatInjuryModifiers,
  evaluatePassiveRangedKeywords,
  getElevatedRangedDiceBonus,
  unitHasSevereNerveDamage,
  unitHasSurgicalStrike,
} from "../passiveModifiers";
import {
  evaluateCourtMeleeAttackModifiers,
  evaluateCourtOtherSinsAttackActionModifiers,
  evaluateCourtOtherSinsMeleeInjuryModifiers,
  evaluateHerodicHammerBeneathMeBonus,
  evaluateTargetWeregildStatus,
  findOpposingLanxCiborumBearer,
  findOpposingPenetratingGazeSaint,
  is40BoreRingGunWeapon,
  isAvaritianAuditActiveForAttacker,
  isUsurpersSawWireBonusEligible,
  listLyingKnifeCopyableKeywords,
  sideHasOverindulgence,
  unitHasExterminansOmnium,
  unitHasGloriousLight,
  unitHasInfernalChallenge,
} from "../factions/courtPassives";
import {
  evaluateBlackGrailAttackActionModifiers,
  evaluateBlackGrailInjuryModifiers,
  findOpposingMaddeningBuzzingBearer,
  getBlackGrailBloodbathDiscount,
  getOpponentSpendableSuccessRollPools,
  getTargetInjuryMarkerPool,
  isEnemyBlockedFromFreeStrikeByUnstoppable,
  isPestilentFangMeleeAttack,
  resolveOpponentSuccessRollMarkerSpend,
  resolveTargetInjuryMarkerSpend,
  unitHasCompoundEyesHelmet,
} from "../factions/blackGrailPassives";
import {
  evaluateIronSultanateAttackActionModifiers,
  evaluateIronSultanateInjuryModifiers,
  evaluateIronSultanateSideMoraleModifiers,
  unitHasGures,
  unitHasMarksmanshipOfIronWall,
  unitHasTakwinAnqaBird,
} from "../factions/ironSultanatePassives";
import {
  computeMeltArmourInjuryOddsExact,
  evaluateNewAntiochAttackActionModifiers,
  evaluateNewAntiochInjuryModifiers,
  findFriendlyNewAntiochNegateFearAura,
  unitBlocksOpponentBloodSpendOnAttack,
  unitHasAlbaRampantCharge,
  unitHasFortifyCover,
  unitHasSupremePontiffsCrucifix,
} from "../factions/newAntiochPassives";
import {
  evaluateHereticAttackActionModifiers,
  evaluateHereticInjuryModifiers,
  findOpposingDreadHarmonyBearer,
  findOpposingUnholyHymnsBearer,
  getTankPalanquinVirtualElevationBonus,
  isUnitCurrentlyHiddenOrFaded,
  unitHasAbyssalArmourWaterCover,
} from "../factions/hereticLegionPassives";
import {
  evaluatePilgrimInjuryModifiers,
  evaluatePuntGunOverchargeEligibility,
  findOpposingWrathfulCherubFaceBearer,
  isUnitSufferingBlessedFlockGuidanceRisky,
  unitHasMementoMori,
  unitHasUnusedMementoMori,
  unitHasWhipOfGod,
  unitIsEligibleForMartyrdomPills,
} from "../factions/trenchPilgrimsPassives";
import {
  computeVivisectorCritThreshold,
  evaluateMercenariesAttackActionModifiers,
  evaluateMercenariesInjuryModifiers,
  unitHasGoeticMagick,
  type TenderiserMaulMode,
} from "../factions/mercenariesPassives";
import {
  findUnitProfile,
  listAllBoardUnits,
  parseWeaponKeywords,
  type DefenderArmourSplit,
  canUnitBeForcedMoved,
  resolveDefenderArmourSplit,
  unitHasStandfastArmour,
  unitHasSaintsReliquary,
  unitIgnoresOffHandPenalty,
} from "./keywordsAndArmour";
import {
  type UnitCombatActionOption,
  extractUnitCombatActions,
  planDefaultSinDeductions,
} from "./actionExtractor";

/* ============================================================================
 * Tactical Combat Preview & Exact Closed-Form Odds Builder
 * ========================================================================== */

export interface PerTargetInjuryModifiers {
  spendTargetBlood?: number;
  spendTargetInfection?: number;
  spendTargetBlessings?: number;
  useBloodbath?: boolean;
  manualInjuryDiceMod?: number;
  manualFlatInjuryMod?: number;
}

export interface CombatAttackToggles {
  /** Attacker markers & spells */
  attackerBlessingSpent?: number;
  attackerBloodSpentByOpponent?: number;
  attackerInfectionSpentByOpponent?: number;
  manualActionDiceMod?: number;
  /** Optional `-2` modifier applied after a successful `Black Grail Shield` pre-shot contest roll. */
  blackGrailShieldPenalty?: number;
  /** Internal marker preventing `Black Grail Shield` from re-prompting on the same sub-attack. */
  blackGrailShieldResolved?: boolean;
  /** Optional `Piece of Silver` fixed `6` pre-roll substitution on Step 1 Action Success Roll (never Injury/Bloodbath). */
  usePieceOfSilver?: boolean;
  useBlackHeart?: boolean; // 1 Sin -> +1 DICE
  /** `Bestial Skin Cloak` (Rulebook p. 68, 1/Turn): +1D to Melee Attack Success Roll. */
  useBestialSkinCloakHit?: boolean;
  /** `Bestial Skin Cloak` (Rulebook p. 68, 1/Turn): +1 INJURY DICE to Melee Attack Injury Roll. */
  useBestialSkinCloakInjury?: boolean;
  useCharmOfAcedia?: boolean; // auto-Success if active on activation
  useTaediumRisky?: boolean; // +0 DICE, +2/+1 Sin + RISKY (Sloth DEMONIC only; disabled out of activation & on roll-less spells)
  useBloodMagic?: boolean; // 1 Sin -> +1 INJURY DICE on all hits
  useSurgicalStrike?: boolean; // Melee once/Activation -> IGNORE ARMOUR
  useVileFerment?: boolean; // Vomitus (-2 Infection on Gregori Gula) -> +1 INJURY MODIFIER
  useExcruciate?: boolean; // Fiendbound Gatling Gun -> AUTOMATIC 2, RELOAD
  usePuntGunOvercharge?: boolean; // Punt Gun -> BLAST 3", RELOAD, +1 Blood & immediate end Activation
  useAutocannonFullAuto?: boolean; // Autocannon -> AUTOMATIC 5, RISKY, RELOAD
  bowOfLetheMode?: "injury_dice" | "ignore_armour";
  tenderiserMaulMode?: TenderiserMaulMode;
  /** Target unit IDs already swung at during an ongoing `Swinging Blow` Fight ACTION (at most 1 attack per enemy ≤1"). */
  alreadyAttackedTargetIds?: readonly string[];
  ironMaidenCrushedInside?: boolean;
  /** Target markers, reactions & manual overrides (legacy single-target fields) */
  useBloodbath?: boolean;
  extraBloodDiceSpent?: number; // Spent ON TOP OF Bloodbath cost (Fix #9)
  extraInfectionDiceSpent?: number; // Optional separate Infection spend ON TOP OF Bloodbath cost
  spendTargetBlood?: number; // Alias for extraBloodDiceSpent
  spendTargetInfection?: number; // Alias for extraInfectionDiceSpent
  targetBlessingSpent?: number;
  spendTargetBlessings?: number; // Alias for targetBlessingSpent
  manualInjuryDiceMod?: number;
  manualInjuryFlatMod?: number;
  manualFlatInjuryMod?: number; // Alias for manualInjuryFlatMod
  /** Per-target injury modifiers keyed by target `unitId` (supports multi-target BLAST / splash). */
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  serpentMoonSinSpent?: 0 | 2 | 4 | 6;
  serpentMoonAlreadyPaid?: boolean;
  oracleBeastCloakPreview?: boolean;
  naamahriteOpponentIgnoreArmour?: boolean;
  /** M8B.3b (`Lying Knife` — *Mercurial Blade*): explicit Keyword copied from a target's Melee Weapon. */
  lyingKnifeCopiedKeyword?: string;
  /** sequential multi-attack tracking */
  previousTargetId?: string | null;
  lockedSameTargetId?: string | null;
  /** M8B.2: Optional Whip of God friendly-target `-1 INJURY DICE` toggle (defaults true when striking friendly). */
  whipOfGodReduceInjury?: boolean;
  /** M8B.2 (Rulebook pp. 13, 15): Out-of-activation command context disables once-per-Activation abilities & never ends active turn-owner. */
  isOutOfActivationCommand?: boolean;
  /** M8B.2 (Rulebook p. 15): Forced enemy Success Roll forbids spending Blood/Infection markers for `-DICE`. */
  forbidEnemyMarkerDebuffs?: boolean;
  /** M8B.2 (`Ruinous Gospel`): Permit single self-targeted Melee Attack against self. */
  allowSelfTargetMelee?: boolean;
}

export interface FlatInjuryPresentationBreakdown {
  ignoreArmourNormal: boolean;
  ignoreArmourOnCrit: boolean;
  armourPiercingCount: number;
  nonImperviousArmourMod: number;
  imperviousArmourMod: number;
  nonImperviousNegatedByPenetratingGaze: boolean;
  armourLabels: string[];
  activeArmourBeforeAp: number;
  effectiveApApplied: number;
  /** Optional explicit AP source attribution (e.g. `"Corrosive Ammo"` or `"AP Bullets"`). */
  apSourceLabel?: string;
  apSourceAmmoId?: string;
  weaponFlatTerms: { label: string; value: number; title?: string }[];
  defenderReactionFlatMod: number;
  manualFlatMod: number;
  netFlatMod: number;
  rawUncappedTotal: number;
  wasCappedAtArmourCap: boolean;
}

export interface MaxSpendOddsProjection {
  downProb: number;
  regularDownProb: number;
  stripToughProb: number;
  outOfActionProb: number;
  downOrKillProb: number;
  nukeSources: string[];
}

export interface TargetDefenseProfile {
  unitId: string;
  isDemonic: boolean;
  isGolem: boolean;
  hasToughKeyword: boolean;
  hasUnspentTough: boolean;
  toughStatus?: UnitToughResolution["status"];
  toughBlockerReason?: string | null;
  hasUnusedMementoMori: boolean;
  hasStandfast: boolean;
  inSoporificSmog: boolean;
  negatesFire: boolean;
  negatesGas: boolean;
  negatesShrapnel: boolean;
  cannotBeForcedMoved: boolean;
  armourSplit: DefenderArmourSplit;
  netInjuryOnNormal: NetInjuryModifierBreakdown;
  netInjuryOnCrit: NetInjuryModifierBreakdown;
  injuryModifiers: CombatModifierTerm[];
  baseInjuryDiceMod: number;
  critBonusInjuryDice: number;
  bloodbathAvailable: boolean;
  bloodbathCost: number;
  bloodbathCostDiscount: number;
  concentratedAttackActive?: boolean;
  bloodForBloodbath?: number;
  infectionForBloodbath?: number;
  maxExtraBloodDice: number;
  maxExtraInfectionDice?: number;
  bloodExtraBlocked?: boolean;
  infectionExtraBlocked?: boolean;
  serpentMoonMaxSin: 0 | 2 | 4 | 6;
  oracleBeastCloakAvailable: boolean;
  perversionAvailable: boolean;
  meltArmourActive?: boolean;
  infernalStrikeDeadly?: boolean;
  muradDirectDeadly?: boolean;
  infernalBombDuckApplied?: boolean;
  /** Pure presentation metadata describing the exact active flat Injury contributors (zero effect on math). */
  flatInjuryPresentation?: FlatInjuryPresentationBreakdown;
}

export interface CombatPreviewContext {
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  action: UnitCombatActionOption;
  targetUnit: { profile: UnitProfile; state: UnitState } | null;
  targetPoint: { x: number; y: number; z: number } | null;
  legality: AttackTargetLegalityResult;
  cover: TargetCoverEvaluation25D;
  critThreshold: number;
  proudStandardActive: boolean;
  actionModifiers: CombatModifierTerm[];
  totalActionDiceMod: number;
  effectiveRollKind: "2d6" | "auto_success" | "no_roll";
  isRisky: boolean;
  taediumEligible: boolean;
  taediumSinGain: 1 | 2;
  taediumIsOn: boolean;
  taediumArmedFromBar: boolean;
  blackHeartAvailable: boolean;
  blackHeartFreeByMoloch?: boolean;
  bloodMagicAvailable: boolean;
  bloodMagicFreeByMoloch?: boolean;
  bestialSkinCloakAvailable?: boolean;
  mortalSufferingAvailable: boolean;
  mortalSufferingRecipients: { unitId: string; code: string; name: string }[];
  divingChargeBonusActive: boolean;
  targetLedgeDrop: LedgeDropProximity | null;
  blastPreview: ResolvedBlastOutcome | null;
  targetDefense: TargetDefenseProfile | null;
  odds: CombinedAttackOddsResult | null;
  maxSpendOdds?: MaxSpendOddsProjection | null;
  /** True when attacker/weapon ignores Long Range penalties (weapon keyword, Grenade, or passive trait). */
  effectiveIgnoreLongRange?: boolean;
  /** Ordered per-victim injury & combined odds breakdowns (1+ targets, enemies before caught friendlies). */
  affectedTargets?: AffectedTargetInjuryPreview[];
}

export function isTargetInOpposingSlothSoporificSmog(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): boolean {
  const oppSide: Side = targetProfile.side === "south" ? "north" : "south";

  for (const opp of state.rosters[oppSide].profiles) {
    const os = state.units[opp.id];
    if (!os || isUnitNonBlocking(os, ruleset.statusFlags)) continue;
    const oppTokens = collectUnitTraitTokens(opp, ruleset.catalog, state.rosters[oppSide].faction);
    const hasSoporific =
      oppTokens.ids.has("ab_soporificsmog") ||
      oppTokens.ids.has("ab_demonicaura_sloth") ||
      oppTokens.names.has("soporific smog") ||
      (isDesecratedSaintProfile(ruleset.catalog, opp) &&
        resolveUnitEffectiveFactionId(state, ruleset.catalog, opp) ===
          COURT_SIN_FACTION_IDS.sloth);
    if (!hasSoporific) continue;
    const g2 = measureBaseEdgeGap2D(
      {
        center: { x: targetState.x, y: targetState.y },
        rot: targetState.rot,
        base: targetProfile.base,
      },
      { center: { x: os.x, y: os.y }, rot: os.rot, base: opp.base }
    );
    const g3 = measureBaseEdgeGap3D(g2.gap2D, targetState.z, os.z);
    if (g3 <= 8.0 + 1e-4) return true;
  }
  return false;
}

function getFriendlyYokeFiendTotalSin(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): number {
  let total = 0;
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (resolveBaseArchetypeModelId(ruleset.catalog, p) === "md_yokefiend") {
      total += Math.max(0, u.markers.sin ?? 0);
    }
  }
  return total;
}

export function buildTargetDefenseProfile(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerFactionId: string | null;
  attackerKws: ReadonlySet<string>;
  attackerTokens: ReturnType<typeof collectUnitTraitTokens>;
  attackerDucatWeregild: number;
  action: UnitCombatActionOption;
  targetProfile: UnitProfile;
  targetState: UnitState;
  isLongRange: boolean;
  isPrimaryDirectOrScatterBaseTarget: boolean;
  impactPoint?: { x: number; y: number } | null;
  toggles: CombatAttackToggles;
  /** 0-based sub-attack index (`0` = 1st swing, `>= 1` = 2nd+ swing). */
  subAttackIndex0?: number;
}): TargetDefenseProfile {
  const {
    state,
    ruleset,
    attackerProfile,
    action,
    targetProfile,
    targetState,
    isLongRange,
    isPrimaryDirectOrScatterBaseTarget,
    toggles,
  } = input;
  const { catalog } = ruleset;
  const targetFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    targetProfile
  );
  const targetMetrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: targetFactionId,
    profile: targetProfile,
  });
  const targetKws = new Set(targetMetrics.keywords);
  const targetTokens = collectUnitTraitTokens(
    targetProfile,
    catalog,
    targetFactionId ?? undefined
  );

  const isDemonic = targetKws.has("DEMONIC");
  const isGolem = targetKws.has("GOLEM");
  const hasMementoMoriTrait = unitHasMementoMori(targetProfile, catalog);
  const toughRes = resolveUnitToughStatus(
    state,
    catalog,
    targetFactionId,
    targetProfile,
    targetState
  );
  const hasToughKeyword = !hasMementoMoriTrait && targetKws.has("TOUGH");
  const hasUnspentTough =
    hasToughKeyword && !targetState.flags.includes("tough_spent");
  const hasUnusedMementoMori = unitHasUnusedMementoMori(
    targetProfile,
    targetState,
    catalog
  );
  const hasStandfast = unitHasStandfastArmour(targetTokens);
  const inSoporificSmog = isTargetInOpposingSlothSoporificSmog(
    state,
    ruleset,
    targetProfile,
    targetState
  );
  const passiveRanged = evaluatePassiveRangedKeywords({
    attackerProfile,
    catalog,
    isRangedAttack: action.isRangedAttack,
    category: action.category,
    shortLabel: action.shortLabel,
    isGrenade: action.isGrenade,
    isPistolInMelee: action.isPistolInMelee,
    hasPistol: action.parsed.hasPistol,
    hasShotgun: action.parsed.hasShotgun,
  });
  const passiveInjury = evaluatePassiveCombatInjuryModifiers({
    catalog,
    attackerProfile,
    targetProfile,
    targetState,
    targetKws,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    isWeaponMeleeAttack:
      action.isMeleeAttack &&
      action.category === "melee" &&
      action.actionMode !== "torture" &&
      !action.sourceId.startsWith("ab_"),
    isSpellAttack: action.actionMode === "spell",
    hasFire: action.parsed.hasFire,
    hasGas: action.parsed.hasGas,
  });

  const sultanInjury = evaluateIronSultanateInjuryModifiers({
    catalog,
    attackerProfile,
    targetProfile,
    targetIsDown: targetState.flags.includes("down"),
    targetHasTough: hasToughKeyword,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    isSpellAttack: action.actionMode === "spell",
    hasFire: action.parsed.hasFire || passiveInjury.addsMeleeFire,
    hasGas: action.parsed.hasGas,
  });

  const rawNegatesFire =
    isDemonic ||
    targetKws.has("NEGATE FIRE") ||
    passiveInjury.negatesFire ||
    sultanInjury.negatesFire;
  const negatesFire = sultanInjury.unfetteredFlame ? false : rawNegatesFire;
  const negatesGas =
    isGolem ||
    targetKws.has("NEGATE GAS") ||
    targetTokens.ids.has("eq_gasmask") ||
    passiveInjury.negatesGas ||
    sultanInjury.negatesGas;
  const baseArmourSplit = resolveDefenderArmourSplit(state, ruleset, targetProfile);
  const naInjury = evaluateNewAntiochInjuryModifiers({
    state,
    catalog,
    attackerProfile,
    targetProfile,
    targetState,
    targetKws,
    targetTotalArmourBeforeIgnore: baseArmourSplit.totalArmourBeforeIgnore,
    weaponId: action.sourceId,
    weaponName: action.shortLabel,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    hasShrapnel: action.parsed.hasShrapnel,
  });
  const hereticInjury = evaluateHereticInjuryModifiers({
    state,
    ruleset,
    attackerProfile,
    targetProfile,
    targetState,
    isRangedAttack: action.isRangedAttack,
    isInfernalBomb: Boolean(action.isInfernalBomb),
    getsDirectOrScatterBaseBonus: isPrimaryDirectOrScatterBaseTarget,
    impactPoint: input.impactPoint ?? null,
  });
  const negatesShrapnel =
    targetKws.has("NEGATE SHRAPNEL") ||
    targetTokens.ids.has("eq_combathelmet") ||
    unitHasCompoundEyesHelmet(targetProfile, catalog) ||
    naInjury.negatesShrapnel;
  const cannotBeForcedMoved = !canUnitBeForcedMoved(targetProfile, catalog);

  const armourSplit = naInjury.shotelBypassShield
    ? resolveDefenderArmourSplit(state, ruleset, targetProfile, {
        ignoreShieldInjuryModifiers: true,
      })
    : baseArmourSplit;
  const targetIsDown = targetState.flags.includes("down");
  const targetIsActivated = targetState.flags.includes("activated");

  // Build Injury Dice modifier terms
  const injuryModifiers: CombatModifierTerm[] = [];
  if (action.parsed.injuryDiceMod !== 0) {
    injuryModifiers.push({
      label: `Weapon (${action.shortLabel})`,
      value: action.parsed.injuryDiceMod,
    });
  }

  const bowMode = toggles.bowOfLetheMode ?? "injury_dice";
  if (action.isBowOfLethe && bowMode === "injury_dice") {
    injuryModifiers.push({ label: "Fell Arrows", value: 2 });
  }

  if (action.isMeleeAttack && targetIsDown) {
    injuryModifiers.push({ label: "Melee vs Down", value: 1 });
  }

  if (
    action.isRangedAttack &&
    action.parsed.hasShotgun &&
    isLongRange &&
    !action.parsed.hasIgnoreLongRange &&
    !passiveRanged.ignoreLongRange
  ) {
    injuryModifiers.push({ label: "Shotgun Long Range", value: -1 });
  }

  if (action.isHeavyShotgun && !isLongRange) {
    injuryModifiers.push({
      label: "Tungsten-Orichalcum Shot (Short Range)",
      value: 1,
    });
  }

  if (
    action.isMeleeAttack &&
    action.actionMode !== "torture" &&
    hasToughKeyword &&
    unitHasInfernalChallenge(attackerProfile, catalog)
  ) {
    injuryModifiers.push({ label: "Infernal Challenge (vs TOUGH)", value: 1 });
  }

  // Milestone 5C: Greed (`Greedy` AP vs Weregild) & Gluttony (`Gluttonous` +1 INJURY DICE vs Down or smaller base)
  const courtOtherMeleeInjury = evaluateCourtOtherSinsMeleeInjuryModifiers({
    state,
    ruleset,
    attackerProfile,
    targetProfile,
    targetState,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    targetIsDown,
    actionSourceId: action.sourceId,
    subAttackIndex0: input.subAttackIndex0 ?? 0,
  });
  for (const term of courtOtherMeleeInjury.injuryTerms) {
    injuryModifiers.push(term);
  }

  if (toggles.useBloodMagic) {
    injuryModifiers.push({ label: "Blood Magic (1 Sin)", value: 1 });
  }

  // Martyrdom Pills (`<= 32mm` base, Rulebook p. 40; no effect on Martyr Penitent or Lazarist Communicant): -1 INJURY DICE
  const targetHasMartyrdomPills =
    targetState.flags.includes("martyrdom_pills") &&
    unitIsEligibleForMartyrdomPills(targetProfile, catalog);
  if (targetHasMartyrdomPills) {
    injuryModifiers.push({
      label: "Martyrdom Pills",
      value: -1,
    });
  }

  for (const term of passiveInjury.injuryDiceTerms) {
    injuryModifiers.push(term);
  }
  for (const term of sultanInjury.injuryTerms) {
    injuryModifiers.push(term);
  }
  for (const term of evaluateBlackGrailInjuryModifiers(targetProfile, catalog)) {
    injuryModifiers.push(term);
  }
  for (const term of naInjury.injuryTerms) {
    injuryModifiers.push(term);
  }
  for (const term of hereticInjury.injuryTerms) {
    injuryModifiers.push(term);
  }
  const effectiveHasBlastForDefense =
    action.parsed.blastRadiusInches > 0 ||
    Boolean(action.canPuntGunOvercharge && toggles.usePuntGunOvercharge);
  const pilgrimInjury = evaluatePilgrimInjuryModifiers({
    state,
    ruleset,
    attackerProfile,
    attackerState: state.units[attackerProfile.id] ?? targetState,
    targetProfile,
    targetState,
    targetKws,
    sourceId: action.sourceId,
    isMeleeAttack: action.isMeleeAttack,
    isTorture: action.actionMode === "torture",
    hasBlast: effectiveHasBlastForDefense,
  });
  for (const term of pilgrimInjury.injuryTerms) {
    injuryModifiers.push(term);
  }
  // Whip of God (TP p. 10 / PSA p. 28): striking a friendly model applies optional -1 INJURY DICE (default ON)
  if (
    action.isMeleeAttack &&
    action.actionMode === "fight" &&
    targetProfile.side === attackerProfile.side &&
    targetProfile.id !== attackerProfile.id &&
    unitHasWhipOfGod(attackerProfile, catalog) &&
    toggles.whipOfGodReduceInjury !== false
  ) {
    injuryModifiers.push({
      label: "Whip of God (Friendly)",
      value: -1,
    });
  }
  const mercInjury = evaluateMercenariesInjuryModifiers({
    attackerState: state.units[attackerProfile.id] ?? targetState,
    targetState,
    sourceId: action.sourceId,
    weaponName: action.shortLabel,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
    tenderiserMaulMode: toggles.tenderiserMaulMode ?? "crushing",
  });
  for (const term of mercInjury.injuryDiceTerms) {
    injuryModifiers.push(term);
  }

  // M8B.3b: Herodic Hammer `Beneath Me` (Greed p. 23): +1 INJURY DICE vs enemies worth fewer Ducats
  if (action.isHerodicHammer) {
    const bm = evaluateHerodicHammerBeneathMeBonus(
      state,
      ruleset,
      attackerProfile,
      targetProfile
    );
    if (bm.applies) {
      injuryModifiers.push({
        label: `Beneath Me (${bm.targetDucats}D < ${bm.attackerDucats}D)`,
        value: 1,
      });
    }
  }

  // M8B.3b: Usurper's Saw-Wire `De-Coronate` (Envy p. 31): +2 INJURY DICE vs ELITE or base >= attacker
  if (
    action.isUsurpersSawWire &&
    isUsurpersSawWireBonusEligible(
      state,
      ruleset.catalog,
      attackerProfile,
      targetProfile
    )
  ) {
    injuryModifiers.push({
      label: "De-Coronate (ELITE / ≥Base)",
      value: 2,
    });
  }

  if (
    toggles.useBestialSkinCloakInjury &&
    action.isMeleeAttack &&
    action.actionMode !== "torture"
  ) {
    injuryModifiers.push({
      label: "Bestial Skin Cloak (+1 InjD)",
      value: 1,
    });
  }

  if (toggles.manualInjuryDiceMod) {
    injuryModifiers.push({
      label: "Manual Injury Dice",
      value: Math.round(toggles.manualInjuryDiceMod),
    });
  }

  const baseInjuryDiceMod = injuryModifiers.reduce((s, t) => s + t.value, 0);
  const critBonusInjuryDice = !isPrimaryDirectOrScatterBaseTarget
    ? 0
    : (action.parsed.hasCritical ? 2 : 1) + mercInjury.critExtraInjuryDice;

  // Flat Injury Modifiers + IGNORE ARMOUR / ARMOUR PIERCING
  let weaponFlatMod = action.parsed.flatInjuryMod + passiveInjury.flatInjuryMod;
  if (action.isHeadtaker && !targetIsActivated) {
    weaponFlatMod += 2;
  }
  if (action.isDesidianMatchlock && targetIsActivated) {
    weaponFlatMod += 1;
  }
  if (action.isVomitus && toggles.useVileFerment) {
    weaponFlatMod += 1;
  }

  const apCount =
    action.parsed.armourPiercingCount + courtOtherMeleeInjury.extraArmourPiercing;

  // Fix #8: 3-Sin Burning Inferno applies IGNORE ARMOUR ONLY on direct hit target or scatter-base hit!
  const burningInferno3Ignore = Boolean(
    action.isBurningInferno &&
      action.sinCostFixed === 3 &&
      isPrimaryDirectOrScatterBaseTarget
  );

  const surgicalStrikeIgnore = Boolean(
    toggles.useSurgicalStrike &&
      !toggles.isOutOfActivationCommand &&
      action.isMeleeAttack &&
      action.actionMode !== "torture"
  );

  const ignoreArmourNormal = Boolean(
    action.parsed.hasIgnoreArmour ||
      (action.isBowOfLethe && bowMode === "ignore_armour") ||
      (action.isMisericordia && targetIsDown) ||
      (action.isIronMaidenFlail && toggles.ironMaidenCrushedInside) ||
      (action.isNaamahriteScourge && toggles.naamahriteOpponentIgnoreArmour) ||
      burningInferno3Ignore ||
      surgicalStrikeIgnore
  );

  const ignoreArmourOnCrit = Boolean(
    ignoreArmourNormal ||
      (isPrimaryDirectOrScatterBaseTarget &&
        (action.isSniperRifle ||
          action.isIncendiaryGrenade ||
          isPestilentFangMeleeAttack(action.sourceId, action.isMeleeAttack) ||
          passiveInjury.critIgnoreArmour ||
          mercInjury.critIgnoreArmour))
  );

  // Blessing of the Serpent Moon (Sorcerer defender: 2/4/6 Sin -> -1/-2/-3 INJURY MODIFIER; Brand of Moloch -> FREE 6)
  let serpentMoonMaxSin: 0 | 2 | 4 | 6 = 0;
  const smCheck = canCastGoeticSpell(
    state,
    ruleset,
    targetProfile.id,
    "up_blessingoftheserpentmoon",
    { requestedTier: 2 }
  );
  if (smCheck.canCast) {
    if (smCheck.freeByBrandOfMoloch || smCheck.totalAvailableFuel >= 6) {
      serpentMoonMaxSin = 6;
    } else if (smCheck.totalAvailableFuel >= 4) {
      serpentMoonMaxSin = 4;
    } else if (smCheck.totalAvailableFuel >= 2) {
      serpentMoonMaxSin = 2;
    }
  }
  const actualSerpentSin = toggles.serpentMoonAlreadyPaid
    ? Math.min(6, Math.max(0, toggles.serpentMoonSinSpent ?? 0))
    : Math.min(serpentMoonMaxSin, toggles.serpentMoonSinSpent ?? 0);
  const rawDefenderReactionFlatMod = -Math.floor(actualSerpentSin / 2);

  // Lust Desecrated Saint `Penetrating Gaze` (<=4.0"): strips enemy negative -INJURY MODIFIERS unless IMPERVIOUS
  const penetratingSaint = findOpposingPenetratingGazeSaint(
    state,
    ruleset,
    targetProfile,
    targetState
  );
  const targetModelIsImpervious = targetKws.has("IMPERVIOUS");
  const effectiveNonImperviousArmourMod =
    penetratingSaint && !targetModelIsImpervious
      ? 0
      : armourSplit.nonImperviousArmourMod;
  const defenderReactionFlatMod =
    penetratingSaint && !targetModelIsImpervious && rawDefenderReactionFlatMod < 0
      ? 0
      : rawDefenderReactionFlatMod;
  if (penetratingSaint && !targetModelIsImpervious) {
    armourSplit.nonImperviousArmourMod = 0;
    armourSplit.totalArmourBeforeIgnore = armourSplit.imperviousArmourMod;
    armourSplit.labels.push(
      `Penetrating Gaze (≤4" [${penetratingSaint.code}]: non-IMPERVIOUS negated)`
    );
  }

  const manualFlatMod =
    toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0;

  const netInjuryOnNormal = computeNetInjuryModifier({
    rulesetDice: ruleset.dice,
    nonImperviousArmourMod: effectiveNonImperviousArmourMod,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    ignoreArmour: ignoreArmourNormal,
    armourPiercingCount: apCount,
    weaponFlatMod: weaponFlatMod + mercInjury.normalFlatMod,
    defenderReactionFlatMod,
    manualFlatMod,
  });

  const netInjuryOnCrit = computeNetInjuryModifier({
    rulesetDice: ruleset.dice,
    nonImperviousArmourMod: effectiveNonImperviousArmourMod,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    ignoreArmour: ignoreArmourOnCrit,
    armourPiercingCount: apCount,
    weaponFlatMod: weaponFlatMod + mercInjury.critFlatMod,
    defenderReactionFlatMod,
    manualFlatMod,
  });

  // Pure presentation metadata for itemized flat Injury chips (does NOT alter any calculation above)
  const weaponFlatTerms: { label: string; value: number; title?: string }[] = [];
  if (action.parsed.flatInjuryMod !== 0) {
    weaponFlatTerms.push({
      label: action.shortLabel,
      value: action.parsed.flatInjuryMod,
    });
  }
  if (action.isHeadtaker && !targetIsActivated) {
    weaponFlatTerms.push({ label: "Headtaker", value: 2 });
  }
  if (action.isDesidianMatchlock && targetIsActivated) {
    weaponFlatTerms.push({ label: "Desidian Matchlock", value: 1 });
  }
  if (action.isVomitus && toggles.useVileFerment) {
    weaponFlatTerms.push({ label: "Vile Ferment (-2☣)", value: 1 });
  }
  let passiveParsedSum = 0;
  for (const rawLbl of passiveInjury.flatInjuryLabels) {
    const mComma = rawLbl.match(/^(.*?)\s*,\s*([+-]\d+)\s*\)$/);
    const mParen = !mComma
      ? rawLbl.match(/^(.*?)\s*\(\s*([+-]\d+)\s*\)$/)
      : null;
    if (mComma) {
      const val = Number.parseInt(mComma[2], 10);
      if (Number.isFinite(val) && val !== 0) {
        const cleanLbl = mComma[1].includes("(")
          ? `${mComma[1].trim()})`
          : mComma[1].trim();
        weaponFlatTerms.push({ label: cleanLbl, value: val, title: rawLbl });
        passiveParsedSum += val;
      }
    } else if (mParen) {
      const val = Number.parseInt(mParen[2], 10);
      if (Number.isFinite(val) && val !== 0) {
        weaponFlatTerms.push({
          label: mParen[1].trim(),
          value: val,
          title: rawLbl,
        });
        passiveParsedSum += val;
      }
    }
  }
  const passiveRemainder = passiveInjury.flatInjuryMod - passiveParsedSum;
  if (passiveRemainder !== 0) {
    weaponFlatTerms.push({ label: "Passive Bonus", value: passiveRemainder });
  }
  let mercParsedSum = 0;
  for (const rawLbl of mercInjury.flatModLabels) {
    const mUnmaking = rawLbl.match(/^Unmaking\s*\(\s*([+-]\d+)\s+InjMod/i);
    if (mUnmaking) {
      const val = Number.parseInt(mUnmaking[1], 10);
      if (Number.isFinite(val) && val !== 0) {
        weaponFlatTerms.push({ label: "Unmaking", value: val, title: rawLbl });
        mercParsedSum += val;
      }
      continue;
    }
    if (/^Crushing Blow\b/i.test(rawLbl)) {
      weaponFlatTerms.push({
        label: "Crushing Blow",
        value: 1,
        title: rawLbl,
      });
      mercParsedSum += 1;
    }
  }
  const mercRemainder = mercInjury.normalFlatMod - mercParsedSum;
  if (mercRemainder !== 0) {
    weaponFlatTerms.push({ label: "Weapon Bonus", value: mercRemainder });
  }
  const activeArmourBeforeAp =
    (ignoreArmourNormal ? 0 : Math.min(0, Math.round(effectiveNonImperviousArmourMod))) +
    Math.min(0, Math.round(armourSplit.imperviousArmourMod));
  const effectiveApApplied =
    activeArmourBeforeAp < 0
      ? Math.min(Math.max(0, Math.round(apCount)), -activeArmourBeforeAp)
      : 0;
  const ammoAddedAp = action.appliedAmmo?.addedArmourPiercing ?? 0;
  const apSourceLabel =
    ammoAddedAp > 0 && action.appliedAmmo
      ? action.appliedAmmo.chipLabel
      : undefined;
  const apSourceAmmoId =
    ammoAddedAp > 0 && action.appliedAmmo
      ? action.appliedAmmo.ammoId
      : undefined;
  const flatInjuryPresentation: FlatInjuryPresentationBreakdown = {
    ignoreArmourNormal,
    ignoreArmourOnCrit,
    armourPiercingCount: apCount,
    nonImperviousArmourMod: effectiveNonImperviousArmourMod,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    nonImperviousNegatedByPenetratingGaze: Boolean(
      penetratingSaint && !targetModelIsImpervious
    ),
    armourLabels: [...armourSplit.labels],
    activeArmourBeforeAp,
    effectiveApApplied,
    ...(apSourceLabel ? { apSourceLabel } : {}),
    ...(apSourceAmmoId ? { apSourceAmmoId } : {}),
    weaponFlatTerms,
    defenderReactionFlatMod,
    manualFlatMod: Math.round(manualFlatMod),
    netFlatMod: netInjuryOnNormal.netFlatMod,
    rawUncappedTotal: netInjuryOnNormal.rawUncappedTotal,
    wasCappedAtArmourCap: netInjuryOnNormal.wasCappedAtArmourCap,
  };

  const concentratedAttackActive = canUnitUseConcentratedAttack({
    state,
    catalog,
    attackerProfile,
    targetId: targetProfile.id,
    targetIsDown,
  });
  const concentratedAttackDiscount = concentratedAttackActive ? 3 : 0;
  const martyrdomDiscount = targetHasMartyrdomPills ? 1 : 0;
  const plagueAlmonerDiscount = getBlackGrailBloodbathDiscount(
    attackerProfile,
    catalog
  );
  const patronBloodbathDiscount = getPatronBloodbathDiscount({
    attackerProfile,
    targetState,
    isRangedAttack: action.isRangedAttack,
    isMeleeAttack: action.isMeleeAttack,
  });
  const bloodbathCostDiscount =
    concentratedAttackDiscount +
    martyrdomDiscount +
    plagueAlmonerDiscount +
    patronBloodbathDiscount;
  const bbCost = getBloodbathMarkerCost(targetIsDown, bloodbathCostDiscount);
  const markerPool = getTargetInjuryMarkerPool(
    targetProfile,
    targetState,
    catalog,
    bbCost,
    Boolean(toggles.useBloodbath)
  );
  const bloodbathAvailable = markerPool.bloodbathAvailable;
  const maxExtraBloodDice = markerPool.maxExtraBloodDice;
  const maxExtraInfectionDice = markerPool.maxExtraInfectionDice;

  // Oracle Beast Cloak (3 Sin, once per Turn, blocked by Bestial Skin Cloak)
  const oracleCheck = canCastGoeticSpell(
    state,
    ruleset,
    targetProfile.id,
    "up_oraclebeastcloak"
  );
  const oracleBeastCloakAvailable = oracleCheck.canCast;

  // Perversion of God's Laws: opponent choice whenever DEMONIC Court target (or Goetic Warlock in Court) has >= 1 Sin
  const targetIsNonWarlockMerc =
    targetKws.has("MERCENARY") && !unitHasGoeticMagick(targetProfile, catalog);
  const perversionAvailable =
    isDemonic && !targetIsNonWarlockMerc && (targetState.markers.sin ?? 0) > 0;

  return {
    unitId: targetProfile.id,
    isDemonic,
    isGolem,
    hasToughKeyword,
    hasUnspentTough,
    toughStatus: toughRes.status,
    toughBlockerReason: toughRes.blockerReason,
    hasUnusedMementoMori,
    hasStandfast,
    inSoporificSmog,
    negatesFire,
    negatesGas,
    negatesShrapnel,
    cannotBeForcedMoved,
    armourSplit,
    netInjuryOnNormal,
    netInjuryOnCrit,
    injuryModifiers,
    baseInjuryDiceMod,
    critBonusInjuryDice,
    bloodbathAvailable,
    bloodbathCost: bbCost,
    bloodbathCostDiscount,
    ...(concentratedAttackActive ? { concentratedAttackActive: true } : {}),
    bloodForBloodbath: markerPool.bloodForBloodbath,
    infectionForBloodbath: markerPool.infectionForBloodbath,
    maxExtraBloodDice,
    maxExtraInfectionDice,
    bloodExtraBlocked: markerPool.bloodExtraBlocked,
    infectionExtraBlocked: markerPool.infectionExtraBlocked,
    serpentMoonMaxSin,
    oracleBeastCloakAvailable,
    perversionAvailable,
    meltArmourActive: naInjury.meltArmourActive,
    infernalStrikeDeadly: hereticInjury.infernalStrikeDeadly,
    muradDirectDeadly: Boolean(
      action.isMuradBombard && isPrimaryDirectOrScatterBaseTarget
    ),
    infernalBombDuckApplied: hereticInjury.infernalBombDuckApplied,
    flatInjuryPresentation,
  };
}

function computeMaxSpendProjectionForTarget(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  action: UnitCombatActionOption;
  targetProfile: UnitProfile;
  targetState: UnitState;
  defense: TargetDefenseProfile;
  isPrimaryDirectOrScatterBaseTarget: boolean;
  bloodMagicAvailable: boolean;
  toggles: CombatAttackToggles;
  actionOddsInput: {
    rulesetDice: RulesetConstants["dice"];
    diceMod: number;
    critTargetOverride: number;
    autoSuccess: boolean;
    canCrit: boolean;
    hasFumble: boolean;
    isRisky: boolean;
    shootingIntoMelee: boolean;
  };
  baseInjOddsInput: InjuryOddsInput;
  baseCombinedOdds: CombinedAttackOddsResult;
}): MaxSpendOddsProjection | null {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerState,
    action,
    targetProfile,
    targetState,
    defense,
    isPrimaryDirectOrScatterBaseTarget,
    bloodMagicAvailable,
    toggles,
    actionOddsInput,
    baseInjOddsInput,
    baseCombinedOdds,
  } = input;

  // Enemy targets with an actual Injury Roll only (never friendly splash, never Torture/Tormentor/Oracle/M.U.R.A.D. Down-only splash)
  if (targetProfile.side === attackerProfile.side) return null;
  const isMuradSplashDown = Boolean(
    action.isMuradBombard && !isPrimaryDirectOrScatterBaseTarget
  );
  if (
    action.isCharmOfAcedia ||
    action.isTormentorChain ||
    action.actionMode === "torture" ||
    action.isRainingBlood ||
    action.isDispassionateGaze ||
    action.isNecroticGaze ||
    (action.rollKind === "no_roll" && !action.isGasCenserCloud) ||
    isMuradSplashDown ||
    baseInjOddsInput.oracleBeastCloakActive
  ) {
    return null;
  }

  const { catalog } = ruleset;
  const isEffectiveDeadly = Boolean(
    action.parsed.hasDeadly ||
      defense.infernalStrikeDeadly ||
      defense.muradDirectDeadly
  );
  const baseKeep = getInjuryKeepCount({
    isBloodbath: false,
    isDeadly: isEffectiveDeadly,
    isTortureInstrument: Boolean(action.isTortureInstrument),
  });
  const bbKeep = getInjuryKeepCount({
    isBloodbath: true,
    isDeadly: isEffectiveDeadly,
    isTortureInstrument: Boolean(action.isTortureInstrument),
  });

  // 1. Check unlocked & affordable Step 2 attacker buffs
  const step1SinNeeded =
    (action.sinCostFixed ?? 0) + (toggles.useBlackHeart ? 1 : 0);
  const canAddBloodMagic = Boolean(
    bloodMagicAvailable &&
      !toggles.useBloodMagic &&
      planDefaultSinDeductions(
        state,
        ruleset,
        attackerProfile.side,
        attackerProfile.id,
        step1SinNeeded + 1
      ).canAfford
  );

  const act =
    state.activeActivation?.unitId === attackerProfile.id
      ? state.activeActivation
      : null;
  const canAddSurgicalStrike = Boolean(
    action.isMeleeAttack &&
      !toggles.useSurgicalStrike &&
      unitHasSurgicalStrike(attackerProfile, catalog) &&
      !(act?.appliedTriggers ?? []).includes("surgical_strike_used") &&
      defense.armourSplit.nonImperviousArmourMod < 0 &&
      !defense.flatInjuryPresentation?.ignoreArmourNormal
  );

  const canAddVileFerment = Boolean(
    action.isVomitus &&
      !toggles.useVileFerment &&
      (attackerState.markers.infection ?? 0) >= 2
  );

  const extraAtkDiceBase = canAddBloodMagic ? 1 : 0;
  const extraAtkFlatBase = canAddVileFerment ? 1 : 0;
  const baseAtkSources: string[] = [];
  if (canAddBloodMagic) baseAtkSources.push("Blood Magic");
  if (canAddSurgicalStrike) baseAtkSources.push("Surgical");
  if (canAddVileFerment) baseAtkSources.push("Vile Ferment");

  const computeFlatWithIgnoreArmour = (
    fallbackFlat: number,
    isCrit: boolean
  ): number => {
    const meta = defense.flatInjuryPresentation;
    const nonImp = defense.armourSplit.nonImperviousArmourMod;
    if (!meta) {
      return fallbackFlat + (nonImp < 0 ? -nonImp : 0);
    }
    const ignoreArm = isCrit ? meta.ignoreArmourOnCrit : meta.ignoreArmourNormal;
    if (ignoreArm || nonImp >= 0) return fallbackFlat;
    const weaponFlatSum = meta.weaponFlatTerms.reduce((s, t) => s + t.value, 0);
    return computeNetInjuryModifier({
      rulesetDice: ruleset.dice,
      nonImperviousArmourMod: nonImp,
      imperviousArmourMod: meta.imperviousArmourMod,
      ignoreArmour: true,
      armourPiercingCount: action.parsed.armourPiercingCount,
      weaponFlatMod: weaponFlatSum,
      defenderReactionFlatMod: meta.defenderReactionFlatMod,
      manualFlatMod: meta.manualFlatMod,
    }).netFlatMod;
  };

  interface BuffVariant {
    extraDice: number;
    normalFlat: number;
    critFlat: number;
    sources: string[];
  }

  const baseNormFlat =
    (canAddSurgicalStrike
      ? computeFlatWithIgnoreArmour(defense.netInjuryOnNormal.netFlatMod, false)
      : defense.netInjuryOnNormal.netFlatMod) + extraAtkFlatBase;
  const baseCritFlat =
    (canAddSurgicalStrike
      ? computeFlatWithIgnoreArmour(defense.netInjuryOnCrit.netFlatMod, true)
      : defense.netInjuryOnCrit.netFlatMod) + extraAtkFlatBase;

  const buffVariants: BuffVariant[] = [];
  if (action.isBowOfLethe) {
    // Baseline Bow of Lethe defaults to "injury_dice" (+2 InjD); also test switching to "ignore_armour"
    const curMode = toggles.bowOfLetheMode ?? "injury_dice";
    if (curMode === "injury_dice") {
      buffVariants.push({
        extraDice: extraAtkDiceBase,
        normalFlat: baseNormFlat,
        critFlat: baseCritFlat,
        sources: [...baseAtkSources],
      });
      if (defense.armourSplit.nonImperviousArmourMod < 0) {
        buffVariants.push({
          extraDice: extraAtkDiceBase - 2,
          normalFlat:
            computeFlatWithIgnoreArmour(
              defense.netInjuryOnNormal.netFlatMod,
              false
            ) + extraAtkFlatBase,
          critFlat:
            computeFlatWithIgnoreArmour(
              defense.netInjuryOnCrit.netFlatMod,
              true
            ) + extraAtkFlatBase,
          sources: [...baseAtkSources, "Fell Arrows (IgnArm)"],
        });
      }
    } else {
      buffVariants.push({
        extraDice: extraAtkDiceBase,
        normalFlat: baseNormFlat,
        critFlat: baseCritFlat,
        sources: [...baseAtkSources],
      });
      buffVariants.push({
        extraDice: extraAtkDiceBase + 2,
        normalFlat: baseNormFlat,
        critFlat: baseCritFlat,
        sources: [...baseAtkSources, "Fell Arrows (+2 InjD)"],
      });
    }
  } else {
    buffVariants.push({
      extraDice: extraAtkDiceBase,
      normalFlat: baseNormFlat,
      critFlat: baseCritFlat,
      sources: [...baseAtkSources],
    });
  }

  // 2. Target marker spend options: Max +N InjD vs Bloodbath (+ leftover markers)
  const poolNoBb = getTargetInjuryMarkerPool(
    targetProfile,
    targetState,
    catalog,
    defense.bloodbathCost,
    false
  );
  const poolBb = defense.bloodbathAvailable
    ? getTargetInjuryMarkerPool(
        targetProfile,
        targetState,
        catalog,
        defense.bloodbathCost,
        true
      )
    : null;

  interface MarkerVariant {
    useBloodbath: boolean;
    keepCount: ReturnType<typeof getInjuryKeepCount>;
    markerExtraDice: number;
    sources: string[];
  }

  const markerVariants: MarkerVariant[] = [
    {
      useBloodbath: false,
      keepCount: baseKeep,
      markerExtraDice:
        poolNoBb.maxExtraBloodDice + poolNoBb.maxExtraInfectionDice,
      sources: [
        ...(poolNoBb.maxExtraBloodDice > 0
          ? [`${poolNoBb.maxExtraBloodDice}🩸`]
          : []),
        ...(poolNoBb.maxExtraInfectionDice > 0
          ? [`${poolNoBb.maxExtraInfectionDice}☣`]
          : []),
      ],
    },
  ];
  if (poolBb) {
    markerVariants.push({
      useBloodbath: true,
      keepCount: bbKeep,
      markerExtraDice: poolBb.maxExtraBloodDice + poolBb.maxExtraInfectionDice,
      sources: [
        "Bloodbath",
        ...(poolBb.maxExtraBloodDice > 0
          ? [`+${poolBb.maxExtraBloodDice}🩸`]
          : []),
        ...(poolBb.maxExtraInfectionDice > 0
          ? [`+${poolBb.maxExtraInfectionDice}☣`]
          : []),
      ],
    });
  }

  const hasAnyBoost =
    baseAtkSources.length > 0 ||
    buffVariants.some((b) => b.sources.length > 0) ||
    markerVariants.some((m) => m.sources.length > 0);
  if (!hasAnyBoost) return null;

  const targetBlessSpentInBase = Math.max(
    0,
    defense.baseInjuryDiceMod - baseInjOddsInput.injuryDiceMod
  );
  const crucifix =
    unitHasSupremePontiffsCrucifix(attackerProfile, catalog) ||
    isActiveJointActivationNonRisky(state, attackerProfile.id);
  const melt = Boolean(defense.meltArmourActive);
  const memento = defense.hasUnusedMementoMori;

  let bestCombined: CombinedAttackOddsResult | null = null;
  let bestSources: string[] = [];

  for (const bv of buffVariants) {
    for (const mv of markerVariants) {
      const combinedSources = [...mv.sources, ...bv.sources];
      if (combinedSources.length === 0) continue;
      const candInjInput: InjuryOddsInput = {
        ...baseInjOddsInput,
        keepCount: mv.keepCount,
        injuryDiceMod:
          defense.baseInjuryDiceMod +
          mv.markerExtraDice +
          bv.extraDice -
          targetBlessSpentInBase,
        netFlatMod: bv.normalFlat,
        isBloodbath: mv.useBloodbath,
      };
      const cand = computeCombinedAttackOddsForDefense(
        {
          action: actionOddsInput,
          injuryOnNormalHit: candInjInput,
          critBonusInjuryDice: defense.critBonusInjuryDice,
          critNetFlatModOverride: bv.critFlat,
        },
        melt,
        crucifix,
        memento
      );

      if (!bestCombined) {
        bestCombined = cand;
        bestSources = combinedSources;
        continue;
      }
      const candDownKill = cand.downProb + cand.outOfActionProb;
      const bestDownKill = bestCombined.downProb + bestCombined.outOfActionProb;
      const betterKill = cand.outOfActionProb > bestCombined.outOfActionProb + 1e-6;
      const tiedKill = Math.abs(cand.outOfActionProb - bestCombined.outOfActionProb) <= 1e-6;
      const betterDownKill = candDownKill > bestDownKill + 1e-6;
      const tiedDownKill = Math.abs(candDownKill - bestDownKill) <= 1e-6;
      const betterStrip = cand.stripToughProb > bestCombined.stripToughProb + 1e-6;
      const tiedStrip = Math.abs(cand.stripToughProb - bestCombined.stripToughProb) <= 1e-6;
      if (
        betterKill ||
        (tiedKill && betterDownKill) ||
        (tiedKill && tiedDownKill && betterStrip) ||
        (tiedKill &&
          tiedDownKill &&
          tiedStrip &&
          combinedSources.length < bestSources.length)
      ) {
        bestCombined = cand;
        bestSources = combinedSources;
      }
    }
  }

  if (!bestCombined) return null;
  const baseKillPct = Math.round(baseCombinedOdds.outOfActionProb * 100);
  const maxKillPct = Math.round(bestCombined.outOfActionProb * 100);
  const baseDownOrKillPct = Math.round(
    (baseCombinedOdds.downProb + baseCombinedOdds.outOfActionProb) * 100
  );
  const maxDownOrKillPct = Math.round(
    (bestCombined.downProb + bestCombined.outOfActionProb) * 100
  );
  const baseStripPct = Math.round(baseCombinedOdds.stripToughProb * 100);
  const maxStripPct = Math.round(bestCombined.stripToughProb * 100);

  if (
    maxKillPct <= baseKillPct &&
    maxDownOrKillPct <= baseDownOrKillPct &&
    maxStripPct <= baseStripPct
  ) {
    return null;
  }

  return {
    downProb: bestCombined.downProb,
    regularDownProb: bestCombined.regularDownProb,
    stripToughProb: bestCombined.stripToughProb,
    outOfActionProb: bestCombined.outOfActionProb,
    downOrKillProb: bestCombined.downProb + bestCombined.outOfActionProb,
    nukeSources: bestSources,
  };
}

function computeInjuryOddsForDefense(
  input: InjuryOddsInput,
  meltArmourActive: boolean
): InjuryOddsResult {
  if (!meltArmourActive) {
    return computeInjuryOdds(input);
  }
  return computeMeltArmourInjuryOddsExact(input);
}

function applyMementoMoriToInjuryOdds(
  odds: InjuryOddsResult,
  hasUnusedMementoMori: boolean
): InjuryOddsResult {
  if (!hasUnusedMementoMori || odds.outOfActionProb <= 0) return odds;
  return {
    ...odds,
    noEffectProb: odds.noEffectProb + odds.outOfActionProb,
    outOfActionProb: 0,
  };
}

function computeCombinedAttackOddsForDefense(
  params: Parameters<typeof computeCombinedAttackOdds>[0],
  meltArmourActive: boolean,
  suppressRiskyActivationEnd = false,
  hasUnusedMementoMori = false
): CombinedAttackOddsResult {
  const base = computeCombinedAttackOdds(params);
  const action = suppressRiskyActivationEnd
    ? { ...base.action, riskyEndActivationProb: 0 }
    : base.action;
  const finalize = (res: CombinedAttackOddsResult): CombinedAttackOddsResult => {
    if (!hasUnusedMementoMori) return res;
    return {
      ...res,
      injuryOnNormalHit: applyMementoMoriToInjuryOdds(
        res.injuryOnNormalHit,
        true
      ),
      injuryOnCritHit: applyMementoMoriToInjuryOdds(res.injuryOnCritHit, true),
      hitNoEffectProb: res.hitNoEffectProb + res.outOfActionProb,
      outOfActionProb: 0,
      incapacitateProb: res.downProb,
      bloodbathComparison: res.bloodbathComparison
        ? {
            ...res.bloodbathComparison,
            outOfActionProb: 0,
            incapacitateProb: res.bloodbathComparison.downProb,
          }
        : null,
    };
  };
  if (!meltArmourActive) {
    return finalize(suppressRiskyActivationEnd ? { ...base, action } : base);
  }
  const injNorm = computeMeltArmourInjuryOddsExact(params.injuryOnNormalHit);
  const critInput: InjuryOddsInput = {
    ...params.injuryOnNormalHit,
    injuryDiceMod:
      params.injuryOnNormalHit.injuryDiceMod + (params.critBonusInjuryDice ?? 1),
    netFlatMod:
      params.critNetFlatModOverride ?? params.injuryOnNormalHit.netFlatMod,
  };
  const injCrit = computeMeltArmourInjuryOddsExact(critInput);
  const hitNoEffectProb =
    action.normalHitProb * injNorm.noEffectProb +
    action.critProb * injCrit.noEffectProb;
  const minorHitProb =
    action.normalHitProb * injNorm.minorHitProb +
    action.critProb * injCrit.minorHitProb;
  const regularDownProb =
    action.normalHitProb * injNorm.regularDownProb +
    action.critProb * injCrit.regularDownProb;
  const stripToughProb =
    action.normalHitProb * injNorm.stripToughProb +
    action.critProb * injCrit.stripToughProb;
  const downProb = regularDownProb + stripToughProb;
  const outOfActionProb =
    action.normalHitProb * injNorm.outOfActionProb +
    action.critProb * injCrit.outOfActionProb;
  let bloodbathComparison: CombinedAttackOddsResult["bloodbathComparison"] = null;
  if (params.bloodbathInjuryOnNormalHit && base.bloodbathComparison) {
    const bbNorm = computeMeltArmourInjuryOddsExact(
      params.bloodbathInjuryOnNormalHit
    );
    const bbCrit = computeMeltArmourInjuryOddsExact({
      ...params.bloodbathInjuryOnNormalHit,
      injuryDiceMod:
        params.bloodbathInjuryOnNormalHit.injuryDiceMod +
        (params.critBonusInjuryDice ?? 1),
      netFlatMod:
        params.critNetFlatModOverride ??
        params.bloodbathInjuryOnNormalHit.netFlatMod,
    });
    const bbRegDown =
      action.normalHitProb * bbNorm.regularDownProb +
      action.critProb * bbCrit.regularDownProb;
    const bbStripTough =
      action.normalHitProb * bbNorm.stripToughProb +
      action.critProb * bbCrit.stripToughProb;
    const bbDown = bbRegDown + bbStripTough;
    const bbOoa =
      action.normalHitProb * bbNorm.outOfActionProb +
      action.critProb * bbCrit.outOfActionProb;
    bloodbathComparison = {
      downProb: bbDown,
      regularDownProb: bbRegDown,
      stripToughProb: bbStripTough,
      outOfActionProb: bbOoa,
      incapacitateProb: bbDown + bbOoa,
    };
  }
  return finalize({
    ...base,
    action,
    injuryOnNormalHit: injNorm,
    injuryOnCritHit: injCrit,
    hitNoEffectProb,
    minorHitProb,
    downProb,
    regularDownProb,
    stripToughProb,
    outOfActionProb,
    incapacitateProb: downProb + outOfActionProb,
    bloodbathComparison,
  });
}

export interface LockedTenderiserMaulState {
  lockedMode: TenderiserMaulMode | null;
  attackedTargetIds: string[];
}

/**
 * Inspects `state.activeActivation.appliedTriggers` for `attackerId` to recover
 * any locked `Tenderiser Maul` `Mulch` mode (`"crushing" | "swinging"`) and enemy
 * unit IDs already swung at in the current `Fight ACTION` (Mercenaries p. 14).
 */
export function getLockedTenderiserMaulState(
  state: MatchState,
  attackerId: string
): LockedTenderiserMaulState {
  const act = state.activeActivation;
  if (!act || act.unitId !== attackerId) {
    return { lockedMode: null, attackedTargetIds: [] };
  }
  let lockedMode: TenderiserMaulMode | null = null;
  const attackedTargetIds: string[] = [];
  for (const trig of act.appliedTriggers) {
    if (trig === "mulch_mode:swinging") {
      lockedMode = "swinging";
    } else if (trig === "mulch_mode:crushing") {
      lockedMode = "crushing";
    } else if (trig.startsWith("mulch_hit:")) {
      const uid = trig.slice("mulch_hit:".length);
      if (uid && !attackedTargetIds.includes(uid)) {
        attackedTargetIds.push(uid);
      }
    }
  }
  return { lockedMode, attackedTargetIds };
}

function resolveEffectiveTenderiserMaulModeZeroBased(input: {
  state: MatchState;
  attackerId: string;
  requestedMode?: TenderiserMaulMode;
  subAttackIndex0: number;
}): {
  mode: TenderiserMaulMode;
  locked: boolean;
  lockedMode: TenderiserMaulMode | null;
  attackedTargetIds: string[];
} {
  const lockedState = getLockedTenderiserMaulState(input.state, input.attackerId);
  if (lockedState.lockedMode) {
    return {
      mode: lockedState.lockedMode,
      locked: true,
      lockedMode: lockedState.lockedMode,
      attackedTargetIds: lockedState.attackedTargetIds,
    };
  }
  if (input.subAttackIndex0 >= 1) {
    return {
      mode: "swinging",
      locked: true,
      lockedMode: "swinging",
      attackedTargetIds: lockedState.attackedTargetIds,
    };
  }
  return {
    mode: input.requestedMode ?? "crushing",
    locked: false,
    lockedMode: null,
    attackedTargetIds: lockedState.attackedTargetIds,
  };
}

/**
 * Resolves the effective `Tenderiser Maul` `Mulch` mode for 1-based UI/executor callers:
 * - Once attack 1 resolves (either via `appliedTriggers` or `subAttackIndex >= 2`),
 *   the mode is strictly locked for the rest of the `Fight ACTION` (ignoring any
 *   mid-action `"crushing"` override during `Swinging Blow`).
 */
export function resolveEffectiveTenderiserMaulMode(input: {
  state: MatchState;
  attackerId: string;
  requestedMode?: TenderiserMaulMode;
  subAttackIndex?: number;
}): {
  mode: TenderiserMaulMode;
  locked: boolean;
  lockedMode: TenderiserMaulMode | null;
  attackedTargetIds: string[];
} {
  const subAttackIndex0 = Math.max(
    0,
    Math.trunc((input.subAttackIndex ?? 1) - 1)
  );
  return resolveEffectiveTenderiserMaulModeZeroBased({
    state: input.state,
    attackerId: input.attackerId,
    requestedMode: input.requestedMode,
    subAttackIndex0,
  });
}

export interface EvaluateAttackInput {
  state: MatchState;
  attackerId: string;
  targetUnitId?: string | null;
  action?: UnitCombatActionOption | string | null;
  ruleset?: RulesetConstants;
  attackerPoseOverride?: { x: number; y: number; z: number; rot?: number };
  targetPoseOverride?: { x: number; y: number; z: number; rot?: number };
  /**
   * 0-based sub-attack index (`0` = first swing/shot, `>= 1` = second+ swing/shot).
   * Defaults to `0`.
   */
  subAttackIndex?: number;
  targetPoint?: { x: number; y: number; z?: number } | null;
  toggles?: CombatAttackToggles;
  /** Used when Shooting-into-Melee redirects a Ranged Attack onto an engaged friendly model. */
  allowFriendlyRedirectTarget?: boolean;
  /** Skips multi-unit BLAST / Ledge / affectedTargets raycasts for high-frequency hover sightlines. */
  lightweightSightlineOnly?: boolean;
  /** Skips read-only Max Spend hover-card projection (used by headless bot / execution callers). */
  skipMaxSpendProjection?: boolean;
}

export interface AttackEvaluationResult extends CombatPreviewContext {
  /** 0-based sub-attack index (`0` = first swing/shot, `>= 1` = second+ swing/shot). */
  subAttackIndex: number;
  coverEffect: "none" | "penalty" | "inverted" | "ignored";
  hasElevatedBonus: boolean;
  ignoresLongRange: boolean;
  isSolidLine: boolean;
  coinSongSecondShot: boolean;
  factionRangedPreviewModifiers: CombatModifierTerm[];
  factionRangedPreviewDiceMod: number;
}

/**
 * Pure read-only unified combat attack evaluator shared across `CombatPanel` / `XcomHoverCard`
 * (`buildCombatPreviewContext`), `moveLosRules.ts` drag-ghost sightlines, `subAttackExecutor.ts`
 * (including Shooting-into-Melee friendly redirects), and `retreatFreeStrikes.ts`.
 *
 * - Supports shallow-cloned `attackerPoseOverride` and `targetPoseOverride` (zero `structuredClone`).
 * - All internal multi-swing checks (`Iron Fists`, `sk_champion`, `Off-Hand`, `Ruinous Pernach`,
 *   `40-Bore Ring Gun`, `Tenderiser Maul`) are 100% `0`-based (`0` = swing 1, `>= 1` = swing 2+).
 */
/**
 * `Lying Knife` (`Mercurial Blade`, Envy p. 31):
 * Resolves the copied Keyword from one of `targetProfile`'s equipped Melee Weapons
 * and returns a shallow copy of `action` with that Keyword cumulatively merged.
 */
export function applyLyingKnifeMercurialBlade(
  action: UnitCombatActionOption,
  catalog: RulesetConstants["catalog"],
  targetProfile: UnitProfile | undefined,
  requestedKeyword?: string
): { action: UnitCombatActionOption; copiedKeyword: string | null; sourceWeaponName: string | null } {
  if (!action.isLyingKnife || !targetProfile) {
    return { action, copiedKeyword: null, sourceWeaponName: null };
  }
  const options = listLyingKnifeCopyableKeywords(catalog, targetProfile);
  if (options.length === 0) {
    return { action, copiedKeyword: null, sourceWeaponName: null };
  }
  const req = (requestedKeyword ?? "").trim().toUpperCase();
  const chosen = req
    ? options.find((o) => o.keyword.toUpperCase() === req) ?? options[0]!
    : options[0]!;
  const mergedKws = [...action.keywords, chosen.keyword];
  const mergedParsed = parseWeaponKeywords(mergedKws);
  return {
    action: {
      ...action,
      keywords: mergedKws,
      parsed: mergedParsed,
    },
    copiedKeyword: chosen.keyword,
    sourceWeaponName: chosen.weaponName,
  };
}

export function evaluateAttack(
  input: EvaluateAttackInput
): AttackEvaluationResult | null {
  const ruleset = input.ruleset ?? v1_0Ruleset;
  const { attackerId } = input;
  const subAttackIndex0 = Math.max(
    0,
    Math.trunc(input.subAttackIndex ?? 0)
  );

  const rawAttackerProfile = findUnitProfile(input.state, attackerId);
  const rawAttackerState = input.state.units[attackerId];
  if (!rawAttackerProfile || !rawAttackerState) return null;

  const rawTargetProfile = input.targetUnitId
    ? findUnitProfile(input.state, input.targetUnitId)
    : undefined;
  const rawTargetState =
    rawTargetProfile && input.state.units[rawTargetProfile.id]
      ? input.state.units[rawTargetProfile.id]
      : undefined;

  // Guard 3: strictly shallow virtual `evalState` for pose overrides (zero structuredClone)
  const atkPose = input.attackerPoseOverride;
  const tgtPose = input.targetPoseOverride;
  let state: MatchState = input.state;
  if (atkPose || (tgtPose && rawTargetProfile && rawTargetState)) {
    const nextUnits: Record<string, UnitState> = { ...input.state.units };
    if (atkPose) {
      const movedXY =
        Math.abs(atkPose.x - rawAttackerState.x) > 1e-4 ||
        Math.abs(atkPose.y - rawAttackerState.y) > 1e-4;
      const nextFlags =
        movedXY && rawAttackerState.flags.includes("dug_in")
          ? rawAttackerState.flags.filter((f) => f !== "dug_in")
          : rawAttackerState.flags;
      nextUnits[attackerId] = {
        ...rawAttackerState,
        x: roundCoord(atkPose.x),
        y: roundCoord(atkPose.y),
        z: roundCoord(atkPose.z),
        rot:
          typeof atkPose.rot === "number"
            ? roundCoord(atkPose.rot)
            : rawAttackerState.rot,
        flags: nextFlags,
      };
    }
    if (tgtPose && rawTargetProfile && rawTargetState) {
      const movedTgtXY =
        Math.abs(tgtPose.x - rawTargetState.x) > 1e-4 ||
        Math.abs(tgtPose.y - rawTargetState.y) > 1e-4;
      const nextTgtFlags =
        movedTgtXY && rawTargetState.flags.includes("dug_in")
          ? rawTargetState.flags.filter((f) => f !== "dug_in")
          : rawTargetState.flags;
      nextUnits[rawTargetProfile.id] = {
        ...rawTargetState,
        x: roundCoord(tgtPose.x),
        y: roundCoord(tgtPose.y),
        z: roundCoord(tgtPose.z),
        rot:
          typeof tgtPose.rot === "number"
            ? roundCoord(tgtPose.rot)
            : rawTargetState.rot,
        flags: nextTgtFlags,
      };
    }
    state = {
      ...input.state,
      units: nextUnits,
    };
  }

  let resolvedAction: UnitCombatActionOption | null = null;
  if (input.action && typeof input.action === "object") {
    resolvedAction = input.action;
  } else {
    const candidates = extractUnitCombatActions(state, ruleset, attackerId, {
      ignoreActivationLocks: true,
    });
    if (typeof input.action === "string" && input.action.trim().length > 0) {
      const key = input.action.trim().toLowerCase();
      resolvedAction =
        candidates.find(
          (a) =>
            a.actionKey.toLowerCase() === key ||
            a.sourceId.toLowerCase() === key ||
            a.slotKey.toLowerCase() === key
        ) ?? null;
    } else {
      resolvedAction =
        candidates.find((a) => a.enabled && (a.isRangedAttack || a.isMeleeAttack)) ??
        candidates[0] ??
        null;
    }
  }
  if (!resolvedAction) return null;
  const rawAction = resolvedAction;

  const rawToggles = input.toggles ?? {};
  const effectiveMaul = rawAction.isTenderiserMaul
    ? resolveEffectiveTenderiserMaulModeZeroBased({
        state,
        attackerId,
        requestedMode: rawToggles.tenderiserMaulMode,
        subAttackIndex0,
      })
    : null;
  const toggles: CombatAttackToggles = effectiveMaul
    ? { ...rawToggles, tenderiserMaulMode: effectiveMaul.mode }
    : rawToggles;
  const attackerProfile = rawAttackerProfile;
  const attackerState = state.units[attackerId];
  if (!attackerProfile || !attackerState) return null;

  const { catalog } = ruleset;
  const targetProfilePre = input.targetUnitId
    ? findUnitProfile(state, input.targetUnitId)
    : undefined;
  const lyingKnifeResolved = rawAction.isLyingKnife
    ? applyLyingKnifeMercurialBlade(
        rawAction,
        catalog,
        targetProfilePre,
        toggles.lyingKnifeCopiedKeyword
      )
    : null;
  const action = lyingKnifeResolved ? lyingKnifeResolved.action : rawAction;
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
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
    catalog,
    attackerFactionId ?? undefined
  );

  const targetProfile = input.targetUnitId
    ? findUnitProfile(state, input.targetUnitId)
    : undefined;
  const targetState =
    targetProfile && state.units[targetProfile.id]
      ? state.units[targetProfile.id]
      : undefined;
  const targetUnit =
    targetProfile && targetState
      ? { profile: targetProfile, state: targetState }
      : null;

  const targetPoint =
    !targetUnit && input.targetPoint
      ? {
          x: input.targetPoint.x,
          y: input.targetPoint.y,
          z:
            typeof input.targetPoint.z === "number"
              ? input.targetPoint.z
              : resolveGroundPointElevationZ(
                  input.targetPoint,
                  state.terrain,
                  ruleset.los
                ),
        }
      : null;

  let targetIsDemonic = false;
  let targetKws = new Set<string>();
  if (targetUnit) {
    const tFid = resolveUnitEffectiveFactionId(
      state,
      catalog,
      targetUnit.profile
    );
    targetKws = resolveEffectiveUnitKeywords(
      state,
      catalog,
      tFid,
      targetUnit.profile
    );
    targetIsDemonic = targetKws.has("DEMONIC");
  }

  const prevProfile = toggles.previousTargetId
    ? findUnitProfile(state, toggles.previousTargetId)
    : undefined;
  const prevUnit =
    prevProfile && state.units[prevProfile.id]
      ? { profile: prevProfile, state: state.units[prevProfile.id] }
      : null;

  const allUnits = listAllBoardUnits(state);

  const puntOverchargeOn = Boolean(
    action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
  );
  const effectiveBlastRadiusInches = puntOverchargeOn
    ? 3
    : action.parsed.blastRadiusInches;

  const legality = action.isGasCenserCloud
    ? {
        legal: true,
        reason: null as string | null,
        gap2D: 0,
        gap3D: 0,
        losStatus: "CLEAR" as const,
        isLongRange: false,
        isElevatedPosition: false,
        attackerEngagedWithEnemy: false,
        shootingIntoMelee: {
          applies: false,
          engagedFriendlyIds: [] as string[],
          validRedirectFriendlyIds: [] as string[],
        },
      }
    : evaluateAttackTargetLegality({
        board: state.board,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        losRules: ruleset.los,
        meleeRangeInches: ruleset.movement.meleeRangeInches,
        attackerProfile,
        attackerState,
        allUnits,
        isMeleeAttack: action.isMeleeAttack,
        isRangedAttack: action.isRangedAttack,
        isPistolInMelee: action.isPistolInMelee,
        targetsFriendlyNonDemonicOnly: action.actionMode === "torture",
        targetIsDemonic,
        rangeInches: action.rangeInches,
        requiresLoS: action.requiresLoS,
        allowGroundPointTarget:
          action.allowGroundPointTarget || puntOverchargeOn,
        isGrenade: action.isGrenade,
        targetUnit,
        targetPoint,
        previousTargetUnit: prevUnit,
        maxSpreadFromPreviousInches: action.automaticSpreadInches,
        lockedSameTargetId: toggles.lockedSameTargetId ?? null,
      });

  // Helper to compute exact 3D gap & LoS when an engaged/friendly-target ranged override bypasses
  // `evaluateAttackTargetLegality`'s early return (which leaves gap2D/gap3D at 0).
  const computeTrueTargetGapAndLos = (
    tgt: { profile: UnitProfile; state: UnitState }
  ) => {
    const g2 = measureBaseEdgeGap2D(
      {
        center: { x: attackerState.x, y: attackerState.y },
        rot: attackerState.rot,
        base: attackerProfile.base,
      },
      {
        center: { x: tgt.state.x, y: tgt.state.y },
        rot: tgt.state.rot,
        base: tgt.profile.base,
      }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, attackerState.z, tgt.state.z);
    const los = computeLoS25D({
      observerProfile: attackerProfile,
      observerState: attackerState,
      targetProfile: tgt.profile,
      targetState: tgt.state,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      unitOccluders: collectMatchStateUnitLoSOccluders(
        state,
        ruleset.statusFlags,
        [attackerProfile.id, tgt.profile.id]
      ),
    });
    return { gap2D: g2, gap3D: g3, losStatus: los.status };
  };

  const elevThresholdForGeo = ruleset.los?.elevatedAdvantageInches ?? 3.0;
  if (
    targetUnit &&
    (input.allowFriendlyRedirectTarget ||
      (legality.attackerEngagedWithEnemy && legality.gap3D === 0))
  ) {
    const trueGeo = computeTrueTargetGapAndLos(targetUnit);
    legality.gap2D = trueGeo.gap2D;
    legality.gap3D = trueGeo.gap3D;
    legality.losStatus = trueGeo.losStatus;
    legality.isLongRange =
      typeof action.rangeInches === "number" &&
      trueGeo.gap3D > action.rangeInches * 0.5 + 1e-4;
    legality.isElevatedPosition =
      !action.parsed.hasIgnoreElevatedPosition &&
      attackerState.z - targetUnit.state.z >= elevThresholdForGeo - 1e-4;
    if (input.allowFriendlyRedirectTarget) {
      legality.legal = trueGeo.losStatus !== "BLOCKED";
      legality.reason =
        trueGeo.losStatus === "BLOCKED"
          ? "Line of Sight to redirected friendly target is BLOCKED."
          : null;
    }
  }

  // Vengeful Scripture (`Spoken`, Mercenaries p. 11): may fire while within 1" of enemies,
  // in which case it MUST target an enemy within 1" and does NOT roll Shooting-into-Melee randomisation.
  if (action.isVengefulScripture && legality.attackerEngagedWithEnemy) {
    if (
      targetUnit &&
      targetUnit.profile.side !== attackerProfile.side &&
      !isUnitNonBlocking(targetUnit.state, ruleset.statusFlags)
    ) {
      const trueGeo = computeTrueTargetGapAndLos(targetUnit);
      legality.gap2D = trueGeo.gap2D;
      legality.gap3D = trueGeo.gap3D;
      legality.losStatus = trueGeo.losStatus;
      legality.isLongRange =
        typeof action.rangeInches === "number" &&
        trueGeo.gap3D > action.rangeInches * 0.5 + 1e-4;
      if (
        trueGeo.gap3D <= ruleset.movement.meleeRangeInches + 1e-4 &&
        trueGeo.losStatus !== "BLOCKED"
      ) {
        legality.legal = true;
        legality.reason = null;
        legality.shootingIntoMelee = {
          applies: false,
          engagedFriendlyIds: [],
          validRedirectFriendlyIds: [],
        };
      } else {
        legality.legal = false;
        legality.reason =
          trueGeo.losStatus === "BLOCKED"
            ? "Line of Sight to target is BLOCKED."
            : 'Spoken (Vengeful Scripture): while within 1" of an enemy, must target an enemy within 1".';
      }
    } else {
      legality.legal = false;
      legality.reason =
        'Spoken (Vengeful Scripture): while within 1" of an enemy, must target an enemy within 1".';
    }
  }

  // Goetic Warlock `Necrotic Gaze` (Mercenaries p. 13): 24" Ranged Attack targeting ANY model (friend or foe),
  // usable even while within 1" of enemies without Shooting-into-Melee randomisation.
  if (action.isNecroticGaze && targetUnit) {
    if (targetUnit.profile.id === attackerProfile.id) {
      legality.legal = false;
      legality.reason = "Necrotic Gaze cannot target the caster itself.";
    } else if (isUnitNonBlocking(targetUnit.state, ruleset.statusFlags)) {
      legality.legal = false;
      legality.reason = "Target is Out of Action.";
    } else {
      const trueGeo = computeTrueTargetGapAndLos(targetUnit);
      legality.gap2D = trueGeo.gap2D;
      legality.gap3D = trueGeo.gap3D;
      legality.losStatus = trueGeo.losStatus;
      legality.isLongRange = trueGeo.gap3D > 12.0 + 1e-4;
      if (trueGeo.losStatus === "BLOCKED") {
        legality.legal = false;
        legality.reason = "Line of Sight to target is BLOCKED.";
      } else if (trueGeo.gap3D > 24.0 + 1e-4) {
        legality.legal = false;
        legality.reason = `Target is out of Necrotic Gaze 24" range (${trueGeo.gap3D.toFixed(1)}").`;
      } else {
        legality.legal = true;
        legality.reason = null;
        legality.shootingIntoMelee = {
          applies: false,
          engagedFriendlyIds: [],
          validRedirectFriendlyIds: [],
        };
      }
    }
  }

  // M8B.3a: `Call of the Flesh` (Lust, Court p. 25) turn-long attack ban against the spellcaster
  if (
    targetUnit &&
    (action.isRangedAttack || action.isMeleeAttack) &&
    attackerState.flags.includes(
      `forbid_attack_target:${targetUnit.profile.id}:${state.turn}`
    )
  ) {
    legality.legal = false;
    legality.reason = `Call of the Flesh: [${attackerProfile.code}] cannot target [${targetUnit.profile.code}] with Ranged or Melee Attacks this Turn.`;
  }

  // M8B.2: `Whip of God` friendly melee targeting (Castigator / Lazarist Castigator ≤1" friendly non-self)
  if (
    action.isMeleeAttack &&
    action.actionMode === "fight" &&
    targetUnit &&
    targetUnit.profile.side === attackerProfile.side &&
    targetUnit.profile.id !== attackerProfile.id &&
    unitHasWhipOfGod(attackerProfile, catalog)
  ) {
    if (isUnitNonBlocking(targetUnit.state, ruleset.statusFlags)) {
      legality.legal = false;
      legality.reason = "Target is Out of Action.";
    } else {
      const trueGeo = computeTrueTargetGapAndLos(targetUnit);
      legality.gap2D = trueGeo.gap2D;
      legality.gap3D = trueGeo.gap3D;
      legality.losStatus = trueGeo.losStatus;
      if (trueGeo.gap3D <= (ruleset.movement.meleeRangeInches ?? 1.0) + 1e-4) {
        legality.legal = true;
        legality.reason = null;
      } else {
        legality.legal = false;
        legality.reason = `Whip of God: friendly target [${targetUnit.profile.code}] is beyond 1.0" (${trueGeo.gap3D.toFixed(1)}").`;
      }
    }
  }

  // M8B.2: `Ruinous Gospel` self-targeted Melee Attack (`allowSelfTargetMelee`)
  if (
    toggles.allowSelfTargetMelee &&
    action.isMeleeAttack &&
    targetUnit &&
    targetUnit.profile.id === attackerProfile.id
  ) {
    legality.gap2D = 0;
    legality.gap3D = 0;
    legality.losStatus = "CLEAR";
    legality.legal = !isUnitNonBlocking(targetUnit.state, ruleset.statusFlags);
    legality.reason = legality.legal ? null : "Target is Out of Action.";
  }

  // M8B.2: `Tartarus Claws` `Harrowing Assault` bonus Fight must target a different enemy than the downed/killed victim
  if (
    legality.legal &&
    action.isMeleeAttack &&
    targetUnit &&
    state.activeActivation?.unitId === attackerProfile.id
  ) {
    const haBonus = state.activeActivation.appliedTriggers.find((t) =>
      t.startsWith("harrowing_assault_bonus_fight:")
    );
    if (haBonus) {
      const excludedVictimId = haBonus.slice("harrowing_assault_bonus_fight:".length);
      if (excludedVictimId && targetUnit.profile.id === excludedVictimId) {
        legality.legal = false;
        legality.reason =
          "Harrowing Assault bonus Fight ACTION must target a different enemy model.";
      }
    }
    const temporalSt = getTemporalAssassinActivationState(state.activeActivation);
    if (legality.legal && temporalSt.phase2Active && temporalSt.target2Id) {
      if (targetUnit.profile.id !== temporalSt.target2Id) {
        legality.legal = false;
        legality.reason =
          "Temporal Assassin Fight 2 must target the chosen 2nd Charge target.";
      }
    } else if (
      legality.legal &&
      temporalSt.active &&
      !temporalSt.phase2Active &&
      state.activeActivation.declaredChargeTargetId
    ) {
      if (targetUnit.profile.id !== state.activeActivation.declaredChargeTargetId) {
        legality.legal = false;
        legality.reason =
          "Temporal Assassin Fight 1 must target the 1st Charge target.";
      }
    }
  }

  // Trench Mortar (`High Trajectory`, TP p. 17): target model or ground point cannot be within 6"
  if (
    legality.legal &&
    action.minRangeInches &&
    action.minRangeInches > 0 &&
    (targetUnit || targetPoint) &&
    legality.gap3D < action.minRangeInches - 1e-4
  ) {
    legality.legal = false;
    legality.reason = `High Trajectory (${action.shortLabel}): target cannot be within ${action.minRangeInches}" (${legality.gap3D.toFixed(1)}").`;
  }

  // Punt Gun (`Overcharge`, TP p. 7 / PSA p. 18): requires STRONG or base-to-base contact with friendly model
  if (legality.legal && puntOverchargeOn) {
    const ocCheck = evaluatePuntGunOverchargeEligibility(
      state,
      ruleset,
      attackerProfile,
      attackerState
    );
    if (!ocCheck.eligible) {
      legality.legal = false;
      legality.reason =
        ocCheck.reason ??
        "Overcharge requires STRONG or base-to-base contact with a friendly model.";
    }
  }

  // Ground-Point Self-Cylinder Exclusion: never let a unit whose base footprint contains
  // a `BLAST` ground target point `(x, y)` block True LoS to the ground directly beneath its own base.
  if (targetPoint && !targetUnit && legality.losStatus === "BLOCKED") {
    const excludedIds = new Set<string>([attackerProfile.id]);
    for (const u of allUnits) {
      if (u.profile.id === attackerProfile.id) continue;
      if (isUnitNonBlocking(u.state, ruleset.statusFlags)) continue;
      const { rx, ry } = getBaseRadiiInches(u.profile.base);
      const baseRadius = Math.max(rx, ry);
      if (
        distance2D(u.state, targetPoint) <= baseRadius + 1e-4 ||
        pointInBase(
          targetPoint,
          { x: u.state.x, y: u.state.y },
          u.state.rot,
          u.profile.base
        )
      ) {
        excludedIds.add(u.profile.id);
      }
    }
    if (excludedIds.size > 1) {
      const effectiveIgnore = new Set<string>();
      for (const piece of state.terrain) {
        if (
          piece.tags.includes("targetable_terrain") &&
          pointInPolygon({ x: targetPoint.x, y: targetPoint.y }, piece.points)
        ) {
          effectiveIgnore.add(piece.id);
        }
      }
      const ptLoS = computeUnitToPointLoS25D({
        observerProfile: attackerProfile,
        observerState: attackerState,
        targetPoint,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        ignoreTerrainIds:
          effectiveIgnore.size > 0 ? effectiveIgnore : undefined,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          excludedIds
        ),
      });
      if (ptLoS.status !== "BLOCKED") {
        legality.losStatus = ptLoS.status;
        if (
          !legality.legal &&
          legality.reason === "Line of Sight to target point is BLOCKED."
        ) {
          legality.legal = true;
          legality.reason = null;
        }
      }
    }
  }

  if (
    legality.legal &&
    action.actionMode === "free_strike" &&
    targetUnit &&
    !state.activeActivation?.refereeOverride &&
    isEnemyBlockedFromFreeStrikeByUnstoppable(
      attackerProfile,
      targetUnit.profile,
      catalog
    )
  ) {
    legality.legal = false;
    legality.reason =
      "Unstoppable: models on ≤32mm bases cannot make Free Strikes against an Amalgam.";
  }

  if (
    legality.legal &&
    action.isTrampleAction &&
    targetUnit &&
    !state.activeActivation?.refereeOverride &&
    !targetUnit.state.flags.includes("down")
  ) {
    legality.legal = false;
    legality.reason = "Trample ACTION must target an enemy model that is Down.";
  }

  // Sin Eater `Tenderiser Maul` `Mulch` lock (Mercenaries p. 14):
  // - `Crushing Blow` finishes after 1 single-target attack;
  // - `Swinging Blow` makes at most 1 Melee Attack against each enemy within 1" (never hitting the same enemy twice).
  if (
    legality.legal &&
    action.isTenderiserMaul &&
    effectiveMaul &&
    !state.activeActivation?.refereeOverride
  ) {
    if (effectiveMaul.lockedMode === "crushing") {
      legality.legal = false;
      legality.reason =
        "Crushing Blow already completed this Fight ACTION (1 single-target attack).";
    } else if (effectiveMaul.mode === "swinging" && targetUnit) {
      const alreadyHit = new Set<string>([
        ...effectiveMaul.attackedTargetIds,
        ...(toggles.alreadyAttackedTargetIds ?? []),
      ]);
      if (alreadyHit.has(targetUnit.profile.id)) {
        legality.legal = false;
        legality.reason =
          'Swinging Blow can only make 1 Melee Attack against each enemy within 1".';
      }
    }
  }

  // Hidden Death Commando / Faded Abyssal Commando cannot be chosen as direct target of a Ranged Attack (BLAST/AoE still hits)
  if (
    legality.legal &&
    action.isRangedAttack &&
    targetUnit &&
    !state.activeActivation?.refereeOverride &&
    isUnitCurrentlyHiddenOrFaded(state, ruleset, targetUnit.profile, targetUnit.state)
  ) {
    legality.legal = false;
    legality.reason =
      "Target is Hidden/Faded and cannot be chosen as the direct target of a Ranged Attack (BLAST/AoE still hits).";
  }

  // Tank Palanquin `Death From On High` (HL p. 14): +3" virtual attacker elevation for Ranged Elevated Position (+1D)
  if (
    action.isRangedAttack &&
    !action.parsed.hasIgnoreElevatedPosition &&
    targetUnit &&
    !legality.isElevatedPosition
  ) {
    const palanquinElev = getTankPalanquinVirtualElevationBonus(
      attackerProfile,
      catalog
    );
    if (
      palanquinElev > 0 &&
      attackerState.z + palanquinElev - targetUnit.state.z >=
        (ruleset.los?.elevatedAdvantageInches ?? 3.0) - 1e-4
    ) {
      legality.isElevatedPosition = true;
    }
  }

  // Strict Cover / Defended Obstacle AND-logic (Fix #1) + 360° Shovel `Dug In` & unit/equipment `COVER` Keyword (Rulebook pp. 25, 41)
  const baseCover: TargetCoverEvaluation25D = targetUnit
    ? evaluateTargetCover25D({
        observerProfile: attackerProfile,
        observerState: attackerState,
        targetProfile: targetUnit.profile,
        targetState: targetUnit.state,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        allowDugIn: true,
        contactToleranceInches:
          ruleset.los?.coverContactToleranceInches ??
          ruleset.los?.coverContactEpsilonInches ??
          0.5,
        minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      })
    : {
        hasCover: false,
        reason: null,
        terrainId: null,
        terrainLabel: null,
      };
  const targetHasFortify = Boolean(targetUnit && unitHasFortifyCover(targetUnit.state));
  const targetHasAbyssalWaterCover = Boolean(
    targetUnit &&
      unitHasAbyssalArmourWaterCover(
        state,
        catalog,
        targetUnit.profile,
        targetUnit.state
      )
  );
  const cover: TargetCoverEvaluation25D =
    !baseCover.hasCover &&
    targetUnit &&
    (targetKws.has("COVER") || targetHasFortify || targetHasAbyssalWaterCover)
      ? {
          hasCover: true,
          reason: "dug_in",
          terrainId: null,
          terrainLabel: targetHasFortify
            ? "Fortified (COVER)"
            : targetHasAbyssalWaterCover
            ? "Abyssal Armour (Water Cover)"
            : "COVER Keyword",
        }
      : baseCover;

  // Action Dice Modifier Breakdown
  const actionModifiers: CombatModifierTerm[] = [];
  const divingChargeBonusActive = Boolean(
    action.isMeleeAttack &&
      state.activeActivation?.unitId === attackerId &&
      state.activeActivation.divingChargeBonusPending
  );

  let previewEffectiveIgnoreLongRange = Boolean(
    action.parsed.hasIgnoreLongRange
  );
  let previewEffectiveIgnoreCover = Boolean(action.parsed.hasIgnoreCover);
  const factionRangedPreviewModifiers: CombatModifierTerm[] = [];

  if (action.rollKind === "2d6") {
    const baseStat = action.isRangedAttack
      ? attackerMetrics.rangedDice ?? 0
      : attackerMetrics.meleeDice ?? 0;
    if (baseStat !== 0) {
      actionModifiers.push({
        label: action.isRangedAttack ? "Ranged Stat" : "Melee Stat",
        value: baseStat,
      });
    }

    const ammoActionDice = action.appliedAmmo?.addedActionDiceMod ?? 0;
    const weaponIntrinsicActionDice = action.parsed.actionDiceMod - ammoActionDice;
    if (weaponIntrinsicActionDice !== 0) {
      actionModifiers.push({
        label: `Weapon (${action.shortLabel})`,
        value: weaponIntrinsicActionDice,
      });
    }
    if (ammoActionDice !== 0 && action.appliedAmmo) {
      actionModifiers.push({
        label: action.appliedAmmo.chipLabel,
        value: ammoActionDice,
      });
    }

    // Ranged Modifiers
    const passiveRanged = evaluatePassiveRangedKeywords({
      attackerProfile,
      catalog,
      isRangedAttack: action.isRangedAttack,
      category: action.category,
      shortLabel: action.shortLabel,
      isGrenade: action.isGrenade,
      isPistolInMelee: action.isPistolInMelee,
      hasPistol: action.parsed.hasPistol,
      hasShotgun: action.parsed.hasShotgun,
    });
    const effectiveIgnoreCover =
      action.parsed.hasIgnoreCover || passiveRanged.ignoreCover;
    const effectiveIgnoreLongRange =
      action.parsed.hasIgnoreLongRange || passiveRanged.ignoreLongRange;
    previewEffectiveIgnoreCover = effectiveIgnoreCover;
    previewEffectiveIgnoreLongRange = effectiveIgnoreLongRange;

    if (action.isRangedAttack) {
      if (
        typeof toggles.blackGrailShieldPenalty === "number" &&
        toggles.blackGrailShieldPenalty !== 0
      ) {
        actionModifiers.push({
          label: "Black Grail Shield",
          value: Math.round(toggles.blackGrailShieldPenalty),
        });
      }
      if (legality.isElevatedPosition) {
        const snipersElev = getElevatedRangedDiceBonus(attackerProfile, catalog);
        const ironWallElev = unitHasMarksmanshipOfIronWall(
          state,
          catalog,
          attackerProfile
        )
          ? 2
          : 1;
        const elevBonus = Math.max(snipersElev, ironWallElev);
        actionModifiers.push({
          label:
            snipersElev > 1
              ? 'Elevated (+3.0"+, Sniper\'s Nest)'
              : ironWallElev > 1
              ? 'Elevated (+3.0"+, Marksmanship of the Iron Wall)'
              : 'Elevated (+3.0"+)',
          value: elevBonus,
        });
      }

      if (cover.hasCover) {
        const targetReliquaryIgnoresCover = unitHasSaintsReliquary(
          targetUnit?.profile
        );
        if (action.isOphidianRifle) {
          actionModifiers.push({
            label: "Ophidian Inversion (Cover)",
            value: 1,
          });
        } else if (!effectiveIgnoreCover && !targetReliquaryIgnoresCover) {
          actionModifiers.push({ label: "Cover", value: -1 });
        }
      }

      if (legality.isLongRange) {
        if (action.isOphidianRifle) {
          actionModifiers.push({
            label: "Ophidian Inversion (Long Range)",
            value: 1,
          });
        } else if (!action.parsed.hasShotgun && !effectiveIgnoreLongRange) {
          actionModifiers.push({ label: "Long Range", value: -1 });
        }
      }

      // Silenced Pistol `Silent`: +1 DICE if attacker is in contact with >=0.5" terrain between attacker and target
      if (action.isSilencedPistol && targetUnit) {
        const attackerHasInterposingCover = evaluateTargetCover25D({
          observerProfile: targetUnit.profile,
          observerState: targetUnit.state,
          targetProfile: attackerProfile,
          targetState: attackerState,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          allowDugIn: false,
          contactToleranceInches:
            ruleset.los?.coverContactToleranceInches ??
            ruleset.los?.coverContactEpsilonInches ??
            0.5,
          minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        });
        if (attackerHasInterposingCover.hasCover) {
          actionModifiers.push({ label: "Silent (Behind Cover)", value: 1 });
        }
      }
    }

    // Melee Modifiers (ONLY when `isMeleeAttack`, so PISTOL in Fight/Free Strike is exempt per Fix #6!)
    if (action.isMeleeAttack) {
      if (divingChargeBonusActive) {
        actionModifiers.push({ label: "Diving Charge", value: 1 });
      }
      if (
        cover.hasCover &&
        !action.parsed.hasIgnoreCover &&
        !passiveRanged.ignoreCoverMelee &&
        !attackerKws.has("IGNORE DEFENDED OBSTACLE") &&
        !unitHasAlbaRampantCharge(state, catalog, attackerProfile) &&
        !unitHasSaintsReliquary(targetUnit?.profile)
      ) {
        actionModifiers.push({ label: "Defended Obstacle", value: -1 });
      }

      if (
        action.isOffHand &&
        !action.parsed.hasIgnoreOffHand &&
        !unitIgnoresOffHandPenalty(attackerKws, attackerProfile)
      ) {
        actionModifiers.push({ label: "Off-Hand Weapon", value: -1 });
      }

      if (
        targetKws.has("FEAR") &&
        !attackerKws.has("FEAR") &&
        !attackerKws.has("NEGATE FEAR")
      ) {
        // Onward Christian Soldiers! (8" NEW ANTIOCH, excluding Éire Clerics) & Alba Bagpipes (8" friendly)
        const grantedNegateFear = Boolean(
          findFriendlyNewAntiochNegateFearAura(state, ruleset, attackerProfile.id)
        );
        if (!grantedNegateFear) {
          actionModifiers.push({ label: "FEAR", value: -1 });
        }
      }

      const attackerChargedThisTurn =
        state.activeActivation?.unitId === attackerId &&
        state.activeActivation.movementSlot === "charge" &&
        state.activeActivation.chargeSucceeded !== false;
      const targetHasBlock = Boolean(
        targetUnit &&
          (targetKws.has("BLOCK") ||
            (targetUnit.profile.loadout?.equipment ?? []).some((e) => {
              const catEq = catalog.equipment[e.id.toLowerCase()];
              return (catEq?.keywords ?? []).some(
                (k) => k.toUpperCase() === "BLOCK"
              );
            }))
      );
      if (attackerChargedThisTurn && targetHasBlock) {
        actionModifiers.push({ label: "BLOCK (vs Charge)", value: -1 });
      }
    } else if (
      action.isPistolInMelee &&
      action.isOffHand &&
      !action.parsed.hasIgnoreOffHand &&
      !unitIgnoresOffHandPenalty(attackerKws, attackerProfile)
    ) {
      actionModifiers.push({ label: "Off-Hand Weapon", value: -1 });
    }

    if (attackerState.flags.includes("shell_shocked")) {
      actionModifiers.push({ label: "Shell-shocked", value: -1 });
    }

    // Milestone 5A: Stateless campaign skill action dice modifiers
    const hasLongRangeModifier = Boolean(
      action.isRangedAttack &&
        legality.isLongRange &&
        !action.isOphidianRifle &&
        !action.isGrenade &&
        !effectiveIgnoreLongRange
    );
    const attackerChargedThisActivation = Boolean(
      state.activeActivation?.unitId === attackerId &&
        state.activeActivation.movementSlot === "charge" &&
        state.activeActivation.chargeSucceeded !== false
    );
    for (const term of evaluatePassiveAttackActionModifiers({
      state,
      catalog,
      attackerProfile,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      hasLongRangeModifier,
      attackerChargedThisActivation,
    })) {
      actionModifiers.push(term);
    }

    // Fix #4: Passive Court Combat Dice Modifiers
    const attackerBaseId = resolveBaseArchetypeModelId(
      catalog,
      attackerProfile
    );
    const hasMuzzle = attackerTokens.ids.has("eq_restrainingmuzzle");

    if (attackerBaseId === "md_yokefiend") {
      if (action.isRangedAttack && hasMuzzle) {
        // Guard against double-dipping if an exported/saved Yoke Fiend profile already has +1D baked into rangedDice
        const yokeCatModel = resolveCatalogModel(catalog, attackerProfile.modelId);
        let rangedInjuryPenalty = 0;
        for (const inj of attackerProfile.loadout?.injuries ?? []) {
          const low = inj.id.trim().toLowerCase();
          const nm = inj.name.trim().toLowerCase();
          if (low === "in_lostaneye" || low === "in_lostan" || /^lost an eye\b/.test(nm)) {
            const mult = inj.name.match(/\((?:x|×)(\d+)\)/i);
            rangedInjuryPenalty += mult ? Math.max(1, Number.parseInt(mult[1], 10)) : 1;
          }
        }
        let rangedAdvBonus = 0;
        for (const adv of attackerProfile.loadout?.advancements ?? []) {
          const low = adv.id.trim().toLowerCase();
          const nm = adv.name.trim().toLowerCase();
          if (
            low === "sk_rangedproficiency" ||
            low === "sk_marksman" ||
            /^ranged proficiency\b/.test(nm)
          ) {
            const mult = adv.name.match(/\((?:x|×)(\d+)\)/i);
            rangedAdvBonus += mult ? Math.max(1, Number.parseInt(mult[1], 10)) : 1;
          }
        }
        const expectedUnmuzzledBase =
          (yokeCatModel?.rangedDice ?? 0) - rangedInjuryPenalty + rangedAdvBonus;
        if (baseStat > expectedUnmuzzledBase) {
          // Strip the already-baked +1 from Ranged Stat so Brought to Heel appears cleanly once (+1D total, never +2D)
          const rIdx = actionModifiers.findIndex((m) => m.label === "Ranged Stat");
          if (rIdx >= 0) {
            const adjusted = actionModifiers[rIdx].value - 1;
            if (adjusted === 0) {
              actionModifiers.splice(rIdx, 1);
            } else {
              actionModifiers[rIdx] = {
                ...actionModifiers[rIdx],
                value: adjusted,
              };
            }
          }
        }
        actionModifiers.push({
          label: "Brought to Heel (Muzzle)",
          value: 1,
        });
      }
      if (
        action.isMeleeAttack &&
        getFriendlyYokeFiendTotalSin(state, ruleset, attackerProfile.side) >= 3
      ) {
        actionModifiers.push({ label: "Glory Lost (3+ Yoke Sin)", value: 1 });
      }
      if (
        unitHasSlothful(state, catalog, attackerProfile) &&
        targetUnit?.state.flags.includes("activated")
      ) {
        actionModifiers.push({
          label: "Slothful (Target Activated)",
          value: 1,
        });
      }
    }

    // Milestone 5C: Greed (Greedy / Queen's Bones), Lust (Lustful), Envy (Hell Knight 3+ Sin), Gluttony (Tawdry Finery)
    const courtOtherActionMods = evaluateCourtOtherSinsAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
    });
    for (const term of courtOtherActionMods) {
      actionModifiers.push(term);
      if (action.isRangedAttack) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    // Milestone 5D: Black Grail (Compound Eyes Helmet with baked-stat guard, Overwhelming/Gluttonous Horde, Urn of Bitter Ashes, Tapeworm Throng)
    const bgActionMods = evaluateBlackGrailAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      isLongRange: legality.isLongRange,
      attackerBaseRangedStat: action.isRangedAttack ? baseStat : null,
    });
    if (bgActionMods.stripBakedCompoundEyesFromBaseStat) {
      const rIdx = actionModifiers.findIndex((m) => m.label === "Ranged Stat");
      if (rIdx >= 0) {
        const adjusted = actionModifiers[rIdx].value - 1;
        if (adjusted === 0) actionModifiers.splice(rIdx, 1);
        else actionModifiers[rIdx] = { ...actionModifiers[rIdx], value: adjusted };
      }
    }
    for (const term of bgActionMods.terms) {
      actionModifiers.push(term);
      if (action.isRangedAttack) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    if (action.isMeleeAttack && action.actionMode !== "torture") {
      for (const term of evaluateCourtMeleeAttackModifiers(
        state,
        ruleset,
        attackerProfile
      )) {
        actionModifiers.push(term);
      }
      if (
        attackerBaseId !== "md_yokefiend" &&
        attackerTokens.ids.has("ab_glorylost") &&
        getFriendlyYokeFiendTotalSin(state, ruleset, attackerProfile.side) >= 3
      ) {
        actionModifiers.push({ label: "Glory Lost (3+ Yoke Sin)", value: 1 });
      }
    }

    if (targetProfile && unitHasGloriousLight(targetProfile, catalog)) {
      actionModifiers.push({
        label: "Glorious Light (Target)",
        value: -1,
      });
    }

    // Death Commando Stealth Generator: -1D to Ranged Attacks targeting this model
    // Heretic Chorister Unholy Hymns: -1D to Success Rolls for enemy models within 8" (or 12" with Mounting Madness; replaced on Banshee & Leviathal Chorus)
    const hymnsMatch = findOpposingUnholyHymnsBearer(state, ruleset, attackerId);
    if (hymnsMatch) {
      actionModifiers.push({
        label:
          hymnsMatch.radiusInches > 8.0
            ? 'Unholy Hymns (Mounting Madness ≤12")'
            : 'Unholy Hymns (≤8")',
        value: -1,
      });
    }

    // Milestone 5E: Iron Sultanate (Siege Jezzail Teams, Cloak of Alamut, Counter-Charge, Whirling Dervishes, Mirage of Time, Hypnotic Eyes, Güreş)
    const targetHasCoverPenalty = Boolean(
      action.isRangedAttack &&
        cover.hasCover &&
        !action.isOphidianRifle &&
        !effectiveIgnoreCover &&
        !unitHasSaintsReliquary(targetUnit?.profile)
    );
    for (const term of evaluateIronSultanateAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      weaponId: action.sourceId,
      weaponSlotKey: action.slotKey,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      isElevated: legality.isElevatedPosition,
      targetHasCoverPenalty,
      mirrorWeaponAmmoAndElevatedForMoveLoS: false,
    })) {
      actionModifiers.push(term);
    }
    if (action.isRangedAttack) {
      for (const term of evaluateIronSultanateAttackActionModifiers({
        state,
        ruleset,
        attackerProfile,
        attackerState,
        targetProfile: targetUnit?.profile ?? null,
        targetState: targetUnit?.state ?? null,
        weaponId: action.sourceId,
        weaponSlotKey: action.slotKey,
        isRangedAttack: true,
        isMeleeAttack: false,
        isTorture: false,
        isElevated: Boolean(
          legality.isElevatedPosition &&
            !action.parsed.hasIgnoreElevatedPosition
        ),
        targetHasCoverPenalty,
        mirrorWeaponAmmoAndElevatedForMoveLoS: true,
      })) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    // Milestone 5F: New Antioch, Prussia, Abyssinia, Éire, Alba & Red Brigade Attack Action Modifiers
    const naActionMods = evaluateNewAntiochAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      actionMode: action.actionMode,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
      isGrenade: action.isGrenade,
      isHeavy: action.parsed.hasHeavy,
      isLongRange: legality.isLongRange,
      attackerBaseMeleeStat: action.isMeleeAttack ? baseStat : null,
    });
    if (naActionMods.stripBakedMeleeCount > 0) {
      const mIdx = actionModifiers.findIndex((m) => m.label === "Melee Stat");
      if (mIdx >= 0) {
        const adjusted = actionModifiers[mIdx].value - naActionMods.stripBakedMeleeCount;
        if (adjusted === 0) actionModifiers.splice(mIdx, 1);
        else actionModifiers[mIdx] = { ...actionModifiers[mIdx], value: adjusted };
      }
    }
    for (const term of naActionMods.terms) {
      actionModifiers.push(term);
      if (action.isRangedAttack) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    // Milestone 5H: Heretic Legions & Naval Raiders Attack Action Modifiers (Stealth Generator, Mist-Shrouded, Slow & Creeping Free Strike, Wretched Chorus, Feeding Frenzy, Blood Frenzy)
    const hereticActionMods = evaluateHereticAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      actionMode: action.actionMode,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
    });
    for (const term of hereticActionMods.terms) {
      actionModifiers.push(term);
      if (action.isRangedAttack) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    // Campaign Skill `Champion` (Rulebook p. 56): -1 DICE on 2nd+ Melee Attack (0-based subAttackIndex0 >= 1) with a weapon that gained CLEAVE 2
    if (
      action.isMeleeAttack &&
      action.championGrantedCleave &&
      subAttackIndex0 >= 1
    ) {
      actionModifiers.push({ label: "Champion (2nd CLEAVE)", value: -1 });
    }

    // Milestone 5I: Mercenaries Attack Action Modifiers (Observer Temporal Fugue -1D, Communicant Anti-Tank Hunter Iron Fists 2nd CLEAVE swing -1D at 0-based subAttackIndex0 >= 1)
    const attackerIgnoresOffHand =
      action.parsed.hasIgnoreOffHand ||
      unitIgnoresOffHandPenalty(attackerKws, attackerProfile);
    for (const term of evaluateMercenariesAttackActionModifiers({
      catalog,
      attackerProfile,
      targetProfile: targetUnit?.profile ?? null,
      sourceId: action.sourceId,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      subAttackIndex: subAttackIndex0,
      ignoresOffHand: attackerIgnoresOffHand,
    })) {
      actionModifiers.push(term);
      if (action.isRangedAttack) {
        factionRangedPreviewModifiers.push(term);
      }
    }

    // Attacker Down, Markers & Reactions
    if (
      attackerState.flags.includes("down") &&
      !unitHasGures(attackerProfile, catalog)
    ) {
      actionModifiers.push({ label: "Attacker Down", value: -1 });
    }

    // Sniper Priest Absolute Faith (Ranged) & Crimson Communicant Strength through Pain (Fight):
    // opponent cannot spend attacker's Blood Markers for -DICE
    const immuneToBloodPenalty = unitBlocksOpponentBloodSpendOnAttack(
      attackerProfile,
      catalog,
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
      catalog,
      isMeleeAttack: action.isMeleeAttack,
      isBloodBlocked: immuneToBloodPenalty,
    });
    const oppSideForOverindulgence: Side =
      attackerProfile.side === "south" ? "north" : "south";
    const oppHasOverindulgence = sideHasOverindulgence(
      state,
      catalog,
      oppSideForOverindulgence,
      targetUnit?.profile ?? null
    );
    const atkSpend = toggles.forbidEnemyMarkerDebuffs
      ? { bloodSpent: 0, infectionSpent: 0 }
      : resolveOpponentSuccessRollMarkerSpend({
          pools: atkPools,
          requestedBlood: toggles.attackerBloodSpentByOpponent,
          requestedInfection: toggles.attackerInfectionSpentByOpponent,
          oppHasOverindulgence,
        });
    if (atkSpend.bloodSpent > 0) {
      actionModifiers.push({
        label: `Blood Spent on Attacker (${atkSpend.bloodSpent})`,
        value: -atkSpend.bloodSpent,
      });
    }
    if (atkSpend.infectionSpent > 0) {
      actionModifiers.push({
        label: `Infection Spent on Attacker (${atkSpend.infectionSpent})`,
        value: -atkSpend.infectionSpent,
      });
    }

    const atkBlessSpent = Math.max(
      0,
      Math.min(
        attackerState.markers.blessing ?? 0,
        Math.round(toggles.attackerBlessingSpent ?? 0)
      )
    );
    if (atkBlessSpent > 0) {
      actionModifiers.push({
        label: `Attacker Blessing (${atkBlessSpent})`,
        value: atkBlessSpent,
      });
    }

    if (toggles.useBlackHeart) {
      actionModifiers.push({ label: "Black Heart", value: 1 });
    }

    if (
      toggles.useBestialSkinCloakHit &&
      action.isMeleeAttack &&
      action.actionMode !== "torture" &&
      isBestialSkinCloakAvailableThisTurn(
        state,
        attackerProfile,
        attackerState,
        catalog
      )
    ) {
      actionModifiers.push({ label: "Bestial Skin Cloak (1/Turn)", value: 1 });
    }

    if (toggles.manualActionDiceMod) {
      actionModifiers.push({
        label: "Manual Dice Mod",
        value: Math.round(toggles.manualActionDiceMod),
      });
    }
  }

  const totalActionDiceMod = actionModifiers.reduce((s, t) => s + t.value, 0);

  // Court v1.1 Sloth `Taedium Operandi` (Compendium p. 40):
  // - Strictly Silk Bed of Sloth (`COURT_SIN_FACTION_IDS.sloth`) + friendly `DEMONIC` model
  // - Adds 0 DICE to the Success Roll; converts a normal Success Roll into a RISKY Success Roll
  //   and immediately places +2 Sin (ELITE) or +1 Sin (non-ELITE) at the Success Roll step (before Injury Rolls!)
  // - Shares once-per-Activation lock (`taedium_operandi`) with ActivationBar; disabled out-of-activation & on roll-less/already-risky rolls.
  const attackerIsSloth = attackerFactionId === COURT_SIN_FACTION_IDS.sloth;
  const attackerIsDemonic = attackerKws.has("DEMONIC");
  const taediumSinGain: 1 | 2 = attackerKws.has("ELITE") ? 2 : 1;
  const activeActForAttacker =
    state.activeActivation?.unitId === attackerId
      ? state.activeActivation
      : null;
  const taediumArmedFromBar = Boolean(
    activeActForAttacker?.taediumRiskyPending
  );
  const taediumAlreadyUsed = Boolean(
    activeActForAttacker &&
      (activeActForAttacker.appliedTriggers.includes("taedium_operandi") ||
        activeActForAttacker.appliedTriggers.includes(
          "sloth_taedium_operandi"
        )) &&
      !activeActForAttacker.taediumRiskyPending
  );

  const charmActive = Boolean(
    action.rollKind === "2d6" &&
      (toggles.useCharmOfAcedia ??
        Boolean(activeActForAttacker?.charmOfAcediaPending))
  );

  const sultanSideMorale = evaluateIronSultanateSideMoraleModifiers(
    state,
    ruleset,
    attackerProfile.side
  );
  const sideShaken =
    Boolean(state.sideState?.[attackerProfile.side]?.shaken) &&
    !sultanSideMorale.philosophySuppressesShakenRisky;
  const hasSevereNerveDamage = unitHasSevereNerveDamage(
    attackerProfile,
    catalog
  );
  const inMaddeningBuzzing = Boolean(
    findOpposingMaddeningBuzzingBearer(state, ruleset, attackerId)
  );
  const inDreadHarmony = Boolean(
    findOpposingDreadHarmonyBearer(state, ruleset, attackerId)
  );
  const inLanxIrresistibleDelights = Boolean(
    findOpposingLanxCiborumBearer(state, ruleset, attackerId)
  );
  const inBlessedFlockGuidance = isUnitSufferingBlessedFlockGuidanceRisky(
    state,
    ruleset,
    attackerId
  );
  const autocannonFullAutoOn = Boolean(
    action.canAutocannonFullAuto && toggles.useAutocannonFullAuto
  );
  const targetHasAnqaBird = Boolean(
    action.isMeleeAttack &&
      action.actionMode !== "torture" &&
      targetUnit &&
      unitHasTakwinAnqaBird(targetUnit.profile, catalog)
  );

  const taediumEligible =
    attackerIsSloth &&
    attackerIsDemonic &&
    action.actionMode !== "free_strike" &&
    action.rollKind === "2d6" &&
    !action.parsed.hasRisky &&
    !autocannonFullAutoOn &&
    !sideShaken &&
    !hasSevereNerveDamage &&
    !inMaddeningBuzzing &&
    !inDreadHarmony &&
    !inLanxIrresistibleDelights &&
    !inBlessedFlockGuidance &&
    !charmActive &&
    Boolean(activeActForAttacker) &&
    !taediumAlreadyUsed;

  const taediumIsOn =
    taediumEligible &&
    Boolean(toggles.useTaediumRisky ?? taediumArmedFromBar);

  const effectiveRollKind: "2d6" | "auto_success" | "no_roll" =
    action.rollKind === "no_roll"
      ? "no_roll"
      : action.rollKind === "auto_success" || charmActive
      ? "auto_success"
      : "2d6";

  const nonRiskyByPlutocracy = isActiveJointActivationNonRisky(state, attackerId);
  const isRisky =
    !nonRiskyByPlutocracy &&
    effectiveRollKind === "2d6" &&
    (action.parsed.hasRisky ||
      autocannonFullAutoOn ||
      sideShaken ||
      hasSevereNerveDamage ||
      inMaddeningBuzzing ||
      inDreadHarmony ||
      inLanxIrresistibleDelights ||
      inBlessedFlockGuidance ||
      targetHasAnqaBird ||
      taediumIsOn);

  // Wrathful Cherub Face (`Cower Before The Lord`, Methodius p. 17):
  // Non-FEAR model within 1" of opposing Wrathful Cherub Face Anchorite cannot take any ACTION requiring a Risky Success Roll.
  if (legality.legal && isRisky) {
    const cherubBearer = findOpposingWrathfulCherubFaceBearer(
      state,
      ruleset,
      attackerId
    );
    if (cherubBearer) {
      legality.legal = false;
      legality.reason = `Cower Before The Lord (≤1" [${cherubBearer.code}] Wrathful Cherub Face): cannot take Risky ACTIONs while within 1".`;
    }
  }

  const isAttackAction =
    action.isRangedAttack ||
    (action.isMeleeAttack && action.actionMode !== "torture");
  let critThreshold = getSideCritThreshold(
    state,
    ruleset,
    attackerProfile.side,
    attackerProfile,
    isAttackAction,
    action.isMeleeAttack && action.actionMode !== "torture"
  );
  // Combat Biologist `Vivisector` `Pain Amplifier` (Mercenaries p. 9):
  // Lower Melee Critical Success threshold by 1 per BLOOD MARKER on target (floored at 7+).
  if (action.isVivisector && targetUnit) {
    critThreshold = computeVivisectorCritThreshold(
      critThreshold,
      targetUnit.state.markers.blood ?? 0
    );
  }
  const proudStandardActive = critThreshold < ruleset.dice.critTarget;

  // Spell reaction availability (accounting for primary spell Sin cost first,
  // plus +2/+1 Sin credited at the Success Roll step by Taedium BEFORE Injury Rolls!)
  const baseSpellSinCost = action.sinCostFixed ?? 0;
  const sinAvailAfterBase =
    planDefaultSinDeductions(
      state,
      ruleset,
      attackerProfile.side,
      attackerId,
      1
    ).totalAvailable - baseSpellSinCost;

  const bhSpellCheck = canCastGoeticSpell(
    state,
    ruleset,
    attackerId,
    "up_goetic_greed_blackheart",
    { excludePrimaryTargetId: targetUnit?.profile.id ?? null }
  );
  const blackHeartFreeByMoloch = Boolean(
    bhSpellCheck.freeByBrandOfMoloch && baseSpellSinCost === 0
  );
  const blackHeartAvailable = Boolean(
    effectiveRollKind === "2d6" &&
      bhSpellCheck.canCast &&
      (blackHeartFreeByMoloch || sinAvailAfterBase >= 1)
  );
  const effectiveBlackHeart = Boolean(
    toggles.useBlackHeart && blackHeartAvailable
  );

  const maxSinPerUnit =
    ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
  const curAttackerSin = Math.max(0, attackerState.markers.sin ?? 0);
  const pendingTaediumSinCredit =
    taediumIsOn && !taediumArmedFromBar
      ? Math.max(
          0,
          Math.min(maxSinPerUnit, curAttackerSin + taediumSinGain) -
            curAttackerSin
        )
      : 0;

  const bloodMagicAlreadyCast = Boolean(
    state.activeActivation?.unitId === attackerId &&
      !state.activeActivation.refereeOverride &&
      state.activeActivation.spellsCastIds.includes("up_bloodmagic")
  );
  const attackerKnowsBloodMagic = unitKnowsSpell(
    attackerProfile,
    catalog,
    "up_bloodmagic"
  );
  const bmSpellCheck = canCastGoeticSpell(
    state,
    ruleset,
    attackerId,
    "up_bloodmagic",
    { excludePrimaryTargetId: targetUnit?.profile.id ?? null }
  );
  const bloodMagicFreeByMoloch = Boolean(
    bmSpellCheck.freeByBrandOfMoloch &&
      baseSpellSinCost === 0 &&
      !effectiveBlackHeart
  );
  const sinAvailBeforeInjury =
    sinAvailAfterBase -
    (effectiveBlackHeart && !blackHeartFreeByMoloch ? 1 : 0) +
    pendingTaediumSinCredit;
  const bloodMagicAvailable = Boolean(
    action.actionMode !== "torture" &&
      !action.isRainingBlood &&
      !action.isDispassionateGaze &&
      !action.isNecroticGaze &&
      attackerKnowsBloodMagic &&
      !bloodMagicAlreadyCast &&
      (bmSpellCheck.canCast ||
        bloodMagicFreeByMoloch ||
        (pendingTaediumSinCredit > 0 && sinAvailBeforeInjury >= 1))
  );
  const bestialSkinCloakAvailable = Boolean(
    action.isMeleeAttack &&
      action.actionMode !== "torture" &&
      isBestialSkinCloakAvailableThisTurn(
        state,
        attackerProfile,
        attackerState,
        catalog
      )
  );

  // Mortal Suffering (Base Court ONLY; excludes non-Warlock MERCENARY per Page 5 & Page 13)
  // OR Greed `Avaritian Audit` (friendly DEMONIC activation vs Weregild-qualifying enemy)
  const attackerIsNonWarlockMerc =
    attackerKws.has("MERCENARY") && !unitHasGoeticMagick(attackerProfile, catalog);
  const isBaseCourtOnly =
    !attackerIsNonWarlockMerc &&
    attackerFactionId === COURT_BASE_FACTION_ID &&
    !unitHasExterminansOmnium(state, catalog, attackerProfile);
  const isAvaritianAudit =
    !isBaseCourtOnly &&
    isAvaritianAuditActiveForAttacker(
      state,
      catalog,
      attackerProfile,
      attackerKws,
      action.actionMode
    );
  const mortalSufferingRecipients: {
    unitId: string;
    code: string;
    name: string;
  }[] = [];
  if (isBaseCourtOnly) {
    for (const f of state.rosters[attackerProfile.side].profiles) {
      const fs = state.units[f.id];
      if (!fs || isUnitNonBlocking(fs, ruleset.statusFlags)) continue;
      const fKws = resolveEffectiveUnitKeywords(
        state,
        catalog,
        attackerFactionId,
        f
      );
      if (fKws.has("MERCENARY") && !unitHasGoeticMagick(f, catalog)) continue;
      if (fKws.has("DEMONIC")) {
        mortalSufferingRecipients.push({
          unitId: f.id,
          code: f.code,
          name: f.name,
        });
      }
    }
  } else if (isAvaritianAudit) {
    mortalSufferingRecipients.push({
      unitId: attackerProfile.id,
      code: attackerProfile.code,
      name: attackerProfile.name,
    });
  }

  // Direct-hit BLAST preview (showing exact splash & 1" friendly melee chain-splash!)
  const blastPreview =
    !input.lightweightSightlineOnly &&
    effectiveBlastRadiusInches > 0 &&
    (targetUnit || targetPoint)
      ? resolveBlastAndScatterTargets({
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
          blastRadiusInches: effectiveBlastRadiusInches,
          blastIgnoresLoS: action.isDemonicAuraGrenade,
          hasScatter: action.parsed.hasScatter,
          successTarget: ruleset.dice.successTarget,
          actionOutcome: "SUCCESS",
          actionKeptSum: ruleset.dice.successTarget,
          primaryTargetUnit: targetUnit,
          originalTargetPoint: targetPoint,
        })
      : null;

  const avaritianHasQualifyingTarget =
    isAvaritianAudit &&
    (Boolean(
      targetUnit &&
        targetUnit.profile.side !== attackerProfile.side &&
        evaluateTargetWeregildStatus(
          state,
          ruleset,
          targetUnit.profile,
          targetUnit.state
        ).atOrAboveThreshold
    ) ||
      Boolean(
        blastPreview?.hits.some((h) => {
          if (h.isFriendlyToAttacker) return false;
          const ep = findUnitProfile(state, h.unitId);
          const es = ep ? state.units[ep.id] : undefined;
          return Boolean(
            ep &&
              es &&
              evaluateTargetWeregildStatus(state, ruleset, ep, es)
                .atOrAboveThreshold
          );
        })
      ));

  const mortalSufferingAvailable =
    mortalSufferingRecipients.length > 0 &&
    action.actionMode !== "torture" &&
    (isBaseCourtOnly || avaritianHasQualifyingTarget);

  // Target Defense & Exact Closed-Form Odds
  // If targeting a ground point with BLAST, preview odds against the primary enemy caught in the blast (if any)
  let oddsTargetUnit = targetUnit;
  let isPrimaryForOdds = Boolean(targetUnit);
  if (!oddsTargetUnit && blastPreview) {
    const firstEnemy = blastPreview.hits.find((h) => !h.isFriendlyToAttacker);
    if (firstEnemy) {
      const ep = findUnitProfile(state, firstEnemy.unitId);
      const es = ep ? state.units[ep.id] : undefined;
      if (ep && es) {
        oddsTargetUnit = { profile: ep, state: es };
        isPrimaryForOdds = firstEnemy.getsDirectOrScatterBaseHitBonus;
      }
    }
  }

  let targetDefense: TargetDefenseProfile | null = null;
  let odds: CombinedAttackOddsResult | null = null;
  let maxSpendOdds: MaxSpendOddsProjection | null = null;

  if (oddsTargetUnit) {
    const ptMod = toggles.perTargetModifiers?.[oddsTargetUnit.profile.id];
    const hasPtMap = Boolean(
      toggles.perTargetModifiers &&
        Object.keys(toggles.perTargetModifiers).length > 0
    );
    const effUseBbToggle =
      ptMod?.useBloodbath !== undefined
        ? ptMod.useBloodbath
        : !hasPtMap
        ? Boolean(toggles.useBloodbath)
        : false;
    const effExtraBloodReq =
      ptMod?.spendTargetBlood !== undefined
        ? ptMod.spendTargetBlood
        : !hasPtMap
        ? toggles.extraBloodDiceSpent ?? toggles.spendTargetBlood ?? 0
        : 0;
    const effExtraInfectionReq =
      ptMod?.spendTargetInfection !== undefined
        ? ptMod.spendTargetInfection
        : !hasPtMap
        ? toggles.extraInfectionDiceSpent ?? toggles.spendTargetInfection
        : undefined;
    const effTargetBlessReq =
      ptMod?.spendTargetBlessings !== undefined
        ? ptMod.spendTargetBlessings
        : !hasPtMap
        ? toggles.targetBlessingSpent ?? toggles.spendTargetBlessings ?? 0
        : 0;
    const effManualInjDice =
      ptMod?.manualInjuryDiceMod !== undefined
        ? ptMod.manualInjuryDiceMod
        : !hasPtMap
        ? toggles.manualInjuryDiceMod ?? 0
        : 0;
    const effManualFlatMod =
      ptMod?.manualFlatInjuryMod !== undefined
        ? ptMod.manualFlatInjuryMod
        : !hasPtMap
        ? toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0
        : 0;

    targetDefense = buildTargetDefenseProfile({
      state,
      ruleset,
      attackerProfile,
      attackerFactionId,
      attackerKws,
      attackerTokens,
      attackerDucatWeregild: attackerMetrics.costDucats,
      action,
      targetProfile: oddsTargetUnit.profile,
      targetState: oddsTargetUnit.state,
      isLongRange: legality.isLongRange,
      isPrimaryDirectOrScatterBaseTarget: isPrimaryForOdds,
      impactPoint:
        targetPoint ??
        (targetUnit
          ? { x: targetUnit.state.x, y: targetUnit.state.y }
          : null),
      subAttackIndex0,
      toggles: {
        ...toggles,
        useBloodMagic: Boolean(toggles.useBloodMagic && bloodMagicAvailable),
        useBloodbath: effUseBbToggle,
        extraBloodDiceSpent: effExtraBloodReq,
        targetBlessingSpent: effTargetBlessReq,
        manualInjuryDiceMod: effManualInjDice,
        manualInjuryFlatMod: effManualFlatMod,
      },
    });

    const curBless = oddsTargetUnit.state.markers.blessing ?? 0;
    const useBb = Boolean(
      effUseBbToggle && targetDefense.bloodbathAvailable
    );
    const oddsPool = getTargetInjuryMarkerPool(
      oddsTargetUnit.profile,
      oddsTargetUnit.state,
      catalog,
      targetDefense.bloodbathCost,
      useBb
    );
    const attackerHasOverindulgenceForOdds =
      oddsTargetUnit.profile.side !== attackerProfile.side &&
      sideHasOverindulgence(state, catalog, attackerProfile.side, attackerProfile);
    const resolvedOddsSpend = resolveTargetInjuryMarkerSpend({
      pool: oddsPool,
      usedBloodbath: useBb,
      requestedBlood: effExtraBloodReq,
      requestedInfection: effExtraInfectionReq,
      attackerHasOverindulgence: attackerHasOverindulgenceForOdds,
    });
    const extraBlood = resolvedOddsSpend.totalExtraDice;
    const blessSpent = Math.max(
      0,
      Math.min(curBless, Math.round(effTargetBlessReq))
    );

    const isMuradSplashDown = Boolean(
      action.isMuradBombard && !isPrimaryForOdds
    );
    const isEffectiveDeadly = Boolean(
      action.parsed.hasDeadly ||
        targetDefense.infernalStrikeDeadly ||
        targetDefense.muradDirectDeadly
    );
    const keepCount = getInjuryKeepCount({
      isBloodbath: useBb,
      isDeadly: isEffectiveDeadly,
      isTortureInstrument: Boolean(action.isTortureInstrument),
    });

    const baseInjOdds: InjuryOddsInput = {
      rulesetDice: ruleset.dice,
      keepCount,
      injuryDiceMod:
        targetDefense.baseInjuryDiceMod + extraBlood - blessSpent,
      netFlatMod: targetDefense.netInjuryOnNormal.netFlatMod,
      isBloodbath: useBb,
      forceMinorHit: Boolean(action.isTormentorChain),
      forceTakenDown: action.actionMode === "torture" || isMuradSplashDown,
      forceBloodOnly: Boolean(
        action.isRainingBlood || action.isDispassionateGaze || action.isNecroticGaze
      ),
      soporificSmogMinorToDown: targetDefense.inSoporificSmog,
      standfastDownToMinor: targetDefense.hasStandfast,
      minorCountsAsNoEffect: Boolean(
        action.isNaamahriteScourge && toggles.naamahriteOpponentIgnoreArmour
      ),
      isGolem: targetDefense.isGolem,
      hasUnspentTough: targetDefense.hasUnspentTough,
      oracleBeastCloakActive: Boolean(toggles.oracleBeastCloakPreview),
    };

    let bbComparisonSpec: InjuryOddsInput | null = null;
    if (!useBb && targetDefense.bloodbathAvailable && !action.isTormentorChain && action.actionMode !== "torture" && !isMuradSplashDown && (action.rollKind !== "no_roll" || action.isGasCenserCloud)) {
      const bbExtra = getTargetInjuryMarkerPool(
        oddsTargetUnit.profile,
        oddsTargetUnit.state,
        catalog,
        targetDefense.bloodbathCost,
        true
      ).maxExtraDice;
      bbComparisonSpec = {
        ...baseInjOdds,
        keepCount: getInjuryKeepCount({
          isBloodbath: true,
          isDeadly: isEffectiveDeadly,
          isTortureInstrument: Boolean(action.isTortureInstrument),
        }),
        injuryDiceMod:
          targetDefense.baseInjuryDiceMod + bbExtra - blessSpent,
        isBloodbath: true,
      };
    }

    const actionOddsSpec = {
      rulesetDice: ruleset.dice,
      diceMod: totalActionDiceMod,
      critTargetOverride: critThreshold,
      autoSuccess: effectiveRollKind !== "2d6",
      canCrit: effectiveRollKind === "2d6",
      hasFumble: action.parsed.hasFumble,
      isRisky,
      shootingIntoMelee: legality.shootingIntoMelee.applies,
    };

    odds = computeCombinedAttackOddsForDefense(
      {
        action: actionOddsSpec,
        injuryOnNormalHit: baseInjOdds,
        critBonusInjuryDice: targetDefense.critBonusInjuryDice,
        critNetFlatModOverride: targetDefense.netInjuryOnCrit.netFlatMod,
        bloodbathInjuryOnNormalHit: bbComparisonSpec,
      },
      Boolean(targetDefense.meltArmourActive),
      unitHasSupremePontiffsCrucifix(attackerProfile, catalog) ||
        nonRiskyByPlutocracy,
      targetDefense.hasUnusedMementoMori
    );

    const skipMaxSpend = input.skipMaxSpendProjection ?? true;
    if (!input.lightweightSightlineOnly && !skipMaxSpend && odds) {
      maxSpendOdds = computeMaxSpendProjectionForTarget({
        state,
        ruleset,
        attackerProfile,
        attackerState,
        action,
        targetProfile: oddsTargetUnit.profile,
        targetState: oddsTargetUnit.state,
        defense: targetDefense,
        isPrimaryDirectOrScatterBaseTarget: isPrimaryForOdds,
        bloodMagicAvailable,
        toggles,
        actionOddsInput: actionOddsSpec,
        baseInjOddsInput: baseInjOdds,
        baseCombinedOdds: odds,
      });
    }
  } else if (targetPoint) {
    // Ground-point targeting with 0 models inside blast radius: still compute Action roll odds
    odds = computeCombinedAttackOdds({
      action: {
        rulesetDice: ruleset.dice,
        diceMod: totalActionDiceMod,
        critTargetOverride: critThreshold,
        autoSuccess: effectiveRollKind !== "2d6",
        canCrit: effectiveRollKind === "2d6",
        hasFumble: action.parsed.hasFumble,
        isRisky,
        shootingIntoMelee: false,
      },
      injuryOnNormalHit: {
        rulesetDice: ruleset.dice,
        keepCount: 2,
        injuryDiceMod: 0,
        netFlatMod: 0,
        forceBloodOnly: true,
      },
      critBonusInjuryDice: 0,
    });
  }

  const targetLedgeDrop: LedgeDropProximity | null = (() => {
    if (
      input.lightweightSightlineOnly ||
      !targetUnit ||
      targetUnit.state.flags.includes("down")
    ) {
      return null;
    }
    const targetUnitPos = {
      x: targetUnit.state.x,
      y: targetUnit.state.y,
      z: targetUnit.state.z,
      rot: targetUnit.state.rot,
    };
    const targetEffH = getEffectiveSilhouetteHeight(
      targetUnit.profile,
      targetUnit.state,
      ruleset.statusFlags
    );
    const targetBlockers = allUnits
      .filter(
        (u) =>
          u.profile.id !== targetUnit.profile.id &&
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
    const rawLedge = detectLedgeDropOffProximity({
      unitPos: targetUnitPos,
      base: targetUnit.profile.base,
      effHeight: targetEffH,
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers: targetBlockers,
      board: state.board,
    });
    return sanitizeLedgeDropOffLanding({
      ledge: rawLedge,
      unitPos: targetUnitPos,
      base: targetUnit.profile.base,
      effHeight: targetEffH,
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers: targetBlockers,
      board: state.board,
    });
  })();

  const basePreview: CombatPreviewContext = {
    attackerProfile,
    attackerState,
    action,
    targetUnit,
    targetPoint,
    legality,
    cover,
    critThreshold,
    proudStandardActive,
    actionModifiers,
    totalActionDiceMod,
    effectiveRollKind,
    isRisky,
    taediumEligible,
    taediumSinGain,
    taediumIsOn,
    taediumArmedFromBar,
    blackHeartAvailable,
    blackHeartFreeByMoloch,
    bloodMagicAvailable,
    bloodMagicFreeByMoloch,
    bestialSkinCloakAvailable,
    mortalSufferingAvailable,
    mortalSufferingRecipients,
    divingChargeBonusActive,
    targetLedgeDrop,
    blastPreview,
    targetDefense,
    odds,
    maxSpendOdds,
    effectiveIgnoreLongRange: previewEffectiveIgnoreLongRange,
  };

  if (!input.lightweightSightlineOnly) {
    basePreview.affectedTargets = buildAffectedTargetInjuryPreviews({
      state,
      ruleset,
      preview: basePreview,
      perTargetModifiers: toggles.perTargetModifiers,
      toggles,
      oracleBeastCloakUsed: Boolean(toggles.oracleBeastCloakPreview),
      subAttackIndex0,
      skipMaxSpendProjection: input.skipMaxSpendProjection ?? true,
    });
  }

  const targetHasSaintsReliquary = unitHasSaintsReliquary(targetUnit?.profile);
  const passiveRangedForFlags =
    action.rollKind !== "2d6"
      ? evaluatePassiveRangedKeywords({
          attackerProfile,
          catalog,
          isRangedAttack: action.isRangedAttack,
          category: action.category,
          shortLabel: action.shortLabel,
          isGrenade: action.isGrenade,
          isPistolInMelee: action.isPistolInMelee,
          hasPistol: action.parsed.hasPistol,
          hasShotgun: action.parsed.hasShotgun,
        })
      : null;
  const fullIgnoreCover =
    previewEffectiveIgnoreCover || Boolean(passiveRangedForFlags?.ignoreCover);
  const fullIgnoreLongRange = Boolean(
    previewEffectiveIgnoreLongRange ||
      passiveRangedForFlags?.ignoreLongRange ||
      action.isOphidianRifle ||
      action.isGrenade ||
      action.isTormentorChain ||
      action.parsed.hasShotgun ||
      action.rollKind === "no_roll"
  );
  const coverEffect: "none" | "penalty" | "inverted" | "ignored" =
    !cover.hasCover
      ? "none"
      : action.isOphidianRifle
      ? "inverted"
      : fullIgnoreCover ||
        action.rollKind === "no_roll" ||
        targetHasSaintsReliquary
      ? "ignored"
      : "penalty";
  const hasElevatedBonus = Boolean(
    legality.isElevatedPosition &&
      action.isRangedAttack &&
      !action.parsed.hasIgnoreElevatedPosition &&
      action.rollKind !== "no_roll"
  );
  const isSolidLine = !legality.isLongRange || fullIgnoreLongRange;
  const coinSongSecondShot =
    is40BoreRingGunWeapon(action.sourceId) && subAttackIndex0 === 1;
  const factionRangedPreviewDiceMod = factionRangedPreviewModifiers.reduce(
    (sum, t) => sum + t.value,
    0
  );

  return {
    ...basePreview,
    subAttackIndex: subAttackIndex0,
    coverEffect,
    hasElevatedBonus,
    ignoresLongRange: fullIgnoreLongRange,
    isSolidLine,
    coinSongSecondShot,
    factionRangedPreviewModifiers,
    factionRangedPreviewDiceMod,
  };
}

/**
 * 1-based UI / Legacy Preview Wrapper (`subAttackIndex`: `1` = swing 1, `2` = swing 2).
 * Converts `subAttackIndex` strictly at this wrapper boundary into 0-based `evaluateAttack`.
 */
export function buildCombatPreviewContext(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  targetUnitId?: string | null;
  targetPoint?: { x: number; y: number; z: number } | null;
  toggles?: CombatAttackToggles;
  subAttackIndex?: number;
  skipMaxSpendProjection?: boolean;
}): CombatPreviewContext | null {
  const subAttackIndex0 = Math.max(
    0,
    Math.trunc((input.subAttackIndex ?? 1) - 1)
  );
  return evaluateAttack({
    state: input.state,
    ruleset: input.ruleset,
    attackerId: input.attackerId,
    action: input.action,
    targetUnitId: input.targetUnitId,
    targetPoint: input.targetPoint,
    toggles: input.toggles,
    subAttackIndex: subAttackIndex0,
    skipMaxSpendProjection: input.skipMaxSpendProjection ?? false,
  });
}

export interface AffectedTargetInjuryPreview {
  unitId: string;
  profile: UnitProfile;
  state: UnitState;
  isPrimaryTarget: boolean;
  isFriendlyToAttacker: boolean;
  isMeleeChainSplash: boolean;
  getsDirectOrScatterBaseHitBonus: boolean;
  distanceFromCenter3D: number;
  isDown: boolean;
  hasUnspentTough: boolean;
  bloodMarkers: number;
  rawBloodMarkers: number;
  infectionMarkers: number;
  blessingMarkers: number;
  defense: TargetDefenseProfile;
  clampedModifiers: Required<PerTargetInjuryModifiers>;
  conditionalInjuryOdds: InjuryOddsResult;
  combinedOdds: CombinedAttackOddsResult;
  maxSpendOdds?: MaxSpendOddsProjection | null;
}

/**
 * Computes the ordered list of currently affected target units for a locked combat preview:
 * - Primary / closest enemy first, then remaining enemies, then any caught friendly units.
 * - Evaluates each victim's independent `TargetDefenseProfile`, clamped `PerTargetInjuryModifiers`,
 *   and conditional-on-hit `InjuryOddsResult` via `computeInjuryOdds`.
 */
export function buildAffectedTargetInjuryPreviews(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  preview: CombatPreviewContext;
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  toggles?: CombatAttackToggles;
  oracleBeastCloakUsed?: boolean;
  subAttackIndex0?: number;
  skipMaxSpendProjection?: boolean;
}): AffectedTargetInjuryPreview[] {
  const { state, ruleset, preview } = input;
  const { attackerProfile, action } = preview;
  const toggles = input.toggles ?? {};
  const perMap = input.perTargetModifiers ?? toggles.perTargetModifiers ?? {};

  if (
    action.isCharmOfAcedia ||
    action.actionMode === "torture" ||
    action.isRainingBlood ||
    action.isDispassionateGaze
  ) {
    return [];
  }

  interface RawSlot {
    profile: UnitProfile;
    state: UnitState;
    isPrimaryTarget: boolean;
    isFriendlyToAttacker: boolean;
    isMeleeChainSplash: boolean;
    getsDirectOrScatterBaseHitBonus: boolean;
    distanceFromCenter3D: number;
  }

  const rawSlots: RawSlot[] = [];

  const effPreviewBlastRadius =
    action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
      ? 3
      : action.parsed.blastRadiusInches;

  if (action.isGasCenserCloud) {
    // Cloud of Gas (TP p. 16): hits ALL other live models (friend or foe) within 6" regardless of LoS
    for (const s of ["south", "north"] as const) {
      for (const prof of state.rosters[s].profiles) {
        if (prof.id === attackerProfile.id) continue;
        const uState = state.units[prof.id];
        if (!uState || isUnitNonBlocking(uState, ruleset.statusFlags)) continue;
        const gap2D = measureBaseEdgeGap2D(
          {
            center: { x: preview.attackerState.x, y: preview.attackerState.y },
            rot: preview.attackerState.rot,
            base: attackerProfile.base,
          },
          {
            center: { x: uState.x, y: uState.y },
            rot: uState.rot,
            base: prof.base,
          }
        ).gap2D;
        const gap3D = measureBaseEdgeGap3D(gap2D, preview.attackerState.z, uState.z);
        if (gap3D <= 6.0 + 1e-4) {
          rawSlots.push({
            profile: prof,
            state: uState,
            isPrimaryTarget: false,
            isFriendlyToAttacker: prof.side === attackerProfile.side,
            isMeleeChainSplash: false,
            getsDirectOrScatterBaseHitBonus: false,
            distanceFromCenter3D: gap3D,
          });
        }
      }
    }
  } else if (effPreviewBlastRadius > 0 && preview.blastPreview) {
    for (const h of preview.blastPreview.hits) {
      const prof = findUnitProfile(state, h.unitId);
      const uState = prof ? state.units[prof.id] : undefined;
      if (!prof || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
        continue;
      }
      rawSlots.push({
        profile: prof,
        state: uState,
        isPrimaryTarget: h.isPrimaryTarget,
        isFriendlyToAttacker: h.isFriendlyToAttacker,
        isMeleeChainSplash: h.isMeleeChainSplash,
        getsDirectOrScatterBaseHitBonus: h.getsDirectOrScatterBaseHitBonus,
        distanceFromCenter3D: h.distanceFromCenter3D,
      });
    }
  } else if (preview.targetUnit) {
    const uState = preview.targetUnit.state;
    if (!isUnitNonBlocking(uState, ruleset.statusFlags)) {
      rawSlots.push({
        profile: preview.targetUnit.profile,
        state: uState,
        isPrimaryTarget: true,
        isFriendlyToAttacker:
          preview.targetUnit.profile.side === attackerProfile.side,
        isMeleeChainSplash: false,
        getsDirectOrScatterBaseHitBonus: true,
        distanceFromCenter3D: 0,
      });
    }
  }

  rawSlots.sort((a, b) => {
    // 1. Enemies before caught friendlies
    if (a.isFriendlyToAttacker !== b.isFriendlyToAttacker) {
      return a.isFriendlyToAttacker ? 1 : -1;
    }
    // 2. Primary targeted unit first
    if (a.isPrimaryTarget !== b.isPrimaryTarget) {
      return a.isPrimaryTarget ? -1 : 1;
    }
    // 3. Direct / scatter-base hit bonus next
    if (a.getsDirectOrScatterBaseHitBonus !== b.getsDirectOrScatterBaseHitBonus) {
      return a.getsDirectOrScatterBaseHitBonus ? -1 : 1;
    }
    // 4. Closest to blast center first
    if (Math.abs(a.distanceFromCenter3D - b.distanceFromCenter3D) > 1e-4) {
      return a.distanceFromCenter3D - b.distanceFromCenter3D;
    }
    // 5. Deterministic code tie-break
    return a.profile.code.localeCompare(b.profile.code);
  });

  const { catalog } = ruleset;
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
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
    catalog,
    attackerFactionId ?? undefined
  );

  const clampModInt = (val: number | undefined, min: number, max: number): number => {
    const n = typeof val === "number" && Number.isFinite(val) ? Math.round(val) : 0;
    return Math.max(min, Math.min(max, n));
  };

  const hasAnyPerMapEntries = Object.keys(perMap).length > 0;
  return rawSlots.map((slot) => {
    const rawMod = perMap[slot.profile.id] ?? {};
    const useLegacyFallback = !hasAnyPerMapEntries && rawSlots.length === 1;
    const reqUseBloodbath =
      rawMod.useBloodbath !== undefined
        ? Boolean(rawMod.useBloodbath)
        : useLegacyFallback
        ? Boolean(toggles.useBloodbath)
        : false;
    const reqSpendBlood =
      rawMod.spendTargetBlood !== undefined
        ? rawMod.spendTargetBlood
        : useLegacyFallback
        ? toggles.extraBloodDiceSpent ?? toggles.spendTargetBlood ?? 0
        : 0;
    const reqSpendInfection =
      rawMod.spendTargetInfection !== undefined
        ? rawMod.spendTargetInfection
        : useLegacyFallback
        ? toggles.extraInfectionDiceSpent ?? toggles.spendTargetInfection
        : undefined;
    const reqSpendBless =
      rawMod.spendTargetBlessings !== undefined
        ? rawMod.spendTargetBlessings
        : useLegacyFallback
        ? toggles.targetBlessingSpent ?? toggles.spendTargetBlessings ?? 0
        : 0;
    const reqManualInjDice =
      rawMod.manualInjuryDiceMod !== undefined
        ? rawMod.manualInjuryDiceMod
        : useLegacyFallback
        ? toggles.manualInjuryDiceMod ?? 0
        : 0;
    const reqManualFlatMod =
      rawMod.manualFlatInjuryMod !== undefined
        ? rawMod.manualFlatInjuryMod
        : useLegacyFallback
        ? toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0
        : 0;
    const curBless = Math.max(0, Math.round(slot.state.markers.blessing ?? 0));
    const manualInjDice = clampModInt(reqManualInjDice, -6, 6);
    const manualFlatMod = clampModInt(reqManualFlatMod, -6, 6);
    const serpentSin = slot.isPrimaryTarget
      ? toggles.serpentMoonSinSpent ?? 0
      : 0;

    // First compute defense with requested Bloodbath flag so `bloodbathAvailable` & `bloodbathCost` are exact
    const defense = buildTargetDefenseProfile({
      state,
      ruleset,
      attackerProfile,
      attackerFactionId,
      attackerKws,
      attackerTokens,
      attackerDucatWeregild: attackerMetrics.costDucats,
      action,
      targetProfile: slot.profile,
      targetState: slot.state,
      isLongRange: preview.legality.isLongRange,
      isPrimaryDirectOrScatterBaseTarget: slot.getsDirectOrScatterBaseHitBonus,
      impactPoint:
        preview.targetPoint ??
        (preview.targetUnit
          ? { x: preview.targetUnit.state.x, y: preview.targetUnit.state.y }
          : null),
      subAttackIndex0: input.subAttackIndex0 ?? 0,
      toggles: {
        ...toggles,
        useBloodMagic: Boolean(toggles.useBloodMagic && preview.bloodMagicAvailable),
        useBloodbath: reqUseBloodbath,
        extraBloodDiceSpent: reqSpendBlood,
        targetBlessingSpent: reqSpendBless,
        manualInjuryDiceMod: manualInjDice,
        manualInjuryFlatMod: manualFlatMod,
        serpentMoonSinSpent: serpentSin,
      },
    });

    const useBloodbath = Boolean(
      reqUseBloodbath && defense.bloodbathAvailable
    );
    const slotPool = getTargetInjuryMarkerPool(
      slot.profile,
      slot.state,
      catalog,
      defense.bloodbathCost,
      useBloodbath
    );
    const attackerHasOverindulgenceForSlot =
      slot.profile.side !== attackerProfile.side &&
      sideHasOverindulgence(state, catalog, attackerProfile.side, attackerProfile);
    const resolvedSlotSpend = resolveTargetInjuryMarkerSpend({
      pool: slotPool,
      usedBloodbath: useBloodbath,
      requestedBlood: reqSpendBlood,
      requestedInfection: reqSpendInfection,
      attackerHasOverindulgence: attackerHasOverindulgenceForSlot,
    });
    const spendTargetBlood = resolvedSlotSpend.extraBloodSpent;
    const spendTargetInfection = resolvedSlotSpend.extraInfectionSpent;
    const spendTargetBlessings = clampModInt(
      reqSpendBless,
      0,
      curBless
    );

    const isMuradSplashDown = Boolean(
      action.isMuradBombard && !slot.getsDirectOrScatterBaseHitBonus
    );
    const isEffectiveDeadly = Boolean(
      action.parsed.hasDeadly ||
        defense.infernalStrikeDeadly ||
        defense.muradDirectDeadly
    );
    const keepCount = getInjuryKeepCount({
      isBloodbath: useBloodbath,
      isDeadly: isEffectiveDeadly,
      isTortureInstrument: Boolean(action.isTortureInstrument),
    });

    const baseInjOddsInput: InjuryOddsInput = {
      rulesetDice: ruleset.dice,
      keepCount,
      injuryDiceMod:
        defense.baseInjuryDiceMod +
        resolvedSlotSpend.totalExtraDice -
        spendTargetBlessings,
      netFlatMod: defense.netInjuryOnNormal.netFlatMod,
      isBloodbath: useBloodbath,
      forceMinorHit: Boolean(action.isTormentorChain),
      forceTakenDown: isMuradSplashDown,
      forceBloodOnly: false,
      soporificSmogMinorToDown: defense.inSoporificSmog,
      standfastDownToMinor: defense.hasStandfast,
      minorCountsAsNoEffect: Boolean(
        action.isNaamahriteScourge && toggles.naamahriteOpponentIgnoreArmour
      ),
      isGolem: defense.isGolem,
      hasUnspentTough: defense.hasUnspentTough,
      oracleBeastCloakActive: Boolean(
        slot.isPrimaryTarget && input.oracleBeastCloakUsed
      ),
    };

    const conditionalInjuryOdds = computeInjuryOddsForDefense(
      baseInjOddsInput,
      Boolean(defense.meltArmourActive)
    );

    let bbComparisonSpec: InjuryOddsInput | null = null;
    if (
      !useBloodbath &&
      defense.bloodbathAvailable &&
      !action.isTormentorChain &&
      !isMuradSplashDown &&
      (action.rollKind !== "no_roll" || action.isGasCenserCloud)
    ) {
      const bbExtra = getTargetInjuryMarkerPool(
        slot.profile,
        slot.state,
        catalog,
        defense.bloodbathCost,
        true
      ).maxExtraDice;
      bbComparisonSpec = {
        ...baseInjOddsInput,
        keepCount: getInjuryKeepCount({
          isBloodbath: true,
          isDeadly: isEffectiveDeadly,
          isTortureInstrument: Boolean(action.isTortureInstrument),
        }),
        injuryDiceMod:
          defense.baseInjuryDiceMod + bbExtra - spendTargetBlessings,
        isBloodbath: true,
      };
    }

    const slotActionOddsSpec = {
      rulesetDice: ruleset.dice,
      diceMod: preview.totalActionDiceMod,
      critTargetOverride: preview.critThreshold,
      autoSuccess: preview.effectiveRollKind !== "2d6",
      canCrit: preview.effectiveRollKind === "2d6",
      hasFumble: action.parsed.hasFumble,
      isRisky: preview.isRisky,
      shootingIntoMelee: preview.legality.shootingIntoMelee.applies,
    };

    const combinedOdds = computeCombinedAttackOddsForDefense(
      {
        action: slotActionOddsSpec,
        injuryOnNormalHit: baseInjOddsInput,
        critBonusInjuryDice: defense.critBonusInjuryDice,
        critNetFlatModOverride: defense.netInjuryOnCrit.netFlatMod,
        bloodbathInjuryOnNormalHit: bbComparisonSpec,
      },
      Boolean(defense.meltArmourActive),
      unitHasSupremePontiffsCrucifix(attackerProfile, catalog) ||
        isActiveJointActivationNonRisky(state, attackerProfile.id),
      defense.hasUnusedMementoMori
    );

    const slotMaxSpendOdds = input.skipMaxSpendProjection
      ? null
      : computeMaxSpendProjectionForTarget({
      state,
      ruleset,
      attackerProfile,
      attackerState: preview.attackerState,
      action,
      targetProfile: slot.profile,
      targetState: slot.state,
      defense,
      isPrimaryDirectOrScatterBaseTarget: slot.getsDirectOrScatterBaseHitBonus,
      bloodMagicAvailable: preview.bloodMagicAvailable,
      toggles,
      actionOddsInput: slotActionOddsSpec,
      baseInjOddsInput,
      baseCombinedOdds: combinedOdds,
    });

    return {
      unitId: slot.profile.id,
      profile: slot.profile,
      state: slot.state,
      isPrimaryTarget: slot.isPrimaryTarget,
      isFriendlyToAttacker: slot.isFriendlyToAttacker,
      isMeleeChainSplash: slot.isMeleeChainSplash,
      getsDirectOrScatterBaseHitBonus: slot.getsDirectOrScatterBaseHitBonus,
      distanceFromCenter3D: slot.distanceFromCenter3D,
      isDown: slot.state.flags.includes("down"),
      hasUnspentTough: defense.hasUnspentTough,
      bloodMarkers: slotPool.totalForBloodbath,
      rawBloodMarkers: slotPool.blood,
      infectionMarkers: slotPool.infection,
      blessingMarkers: curBless,
      defense: {
        ...defense,
        bloodForBloodbath: slotPool.bloodForBloodbath,
        infectionForBloodbath: slotPool.infectionForBloodbath,
        maxExtraBloodDice: slotPool.maxExtraBloodDice,
        maxExtraInfectionDice: slotPool.maxExtraInfectionDice,
        bloodExtraBlocked: slotPool.bloodExtraBlocked,
        infectionExtraBlocked: slotPool.infectionExtraBlocked,
      },
      clampedModifiers: {
        spendTargetBlood,
        spendTargetInfection,
        spendTargetBlessings,
        useBloodbath,
        manualInjuryDiceMod: manualInjDice,
        manualFlatInjuryMod: manualFlatMod,
      },
      conditionalInjuryOdds,
      combinedOdds,
      maxSpendOdds: slotMaxSpendOdds,
    };
  });
}

