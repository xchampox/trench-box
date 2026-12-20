import {
  computeNetInjuryModifier,
  computeStraightLinePullDestination,
  evaluateAttackTargetLegality,
  getBloodbathMarkerCost,
  getInjuryKeepCount,
  isBaseEligibleForMaxDiameterMm,
  resolveBlastAndScatterTargets,
  resolveCombatActionRoll,
  resolveGroundPointElevationZ,
  resolveShootingIntoMeleePreRoll,
  resolveTargetInjury,
  type AttackTargetLegalityResult,
  type CombatModifierTerm,
  type NetInjuryModifierBreakdown,
  type ResolvedBlastOutcome,
  type ResolvedCombatActionRoll,
  type ResolvedTargetInjury,
} from "../../engine/combat";
import {
  computeCombinedAttackOdds,
  computeInjuryOdds,
  type CombinedAttackOddsResult,
  type InjuryOddsInput,
  type InjuryOddsResult,
} from "../../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computePointToPointLoS25D,
  computeUnitToPointLoS25D,
  detectLedgeDropOffProximity,
  distance2D,
  distanceToPolygonEdges,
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
  type UnitFootprint3D,
} from "../../engine/geometry";
import type {
  CombatActionMenuGroup,
  CombatActionMode,
  CombatLogEntry,
  CombatLogTargetSummary,
  LedgeDropProximity,
  MatchState,
  RollLogEntry,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  canCastDistinctSpell,
  collectUnitTraitTokens,
  countActivationActionsTaken,
  getEngagedOpposingUnits,
  getFriendlyTortureTargets,
  getSideCritThreshold,
  planFrontlineFirstSinDeductions,
  unitHasDisengage,
  unitHasShroudOfBalak,
  unitHasSlothful,
  validateSinDeductions,
} from "./activationRules";
import { factionInheritsFrom, resolveCatalogModel } from "./index";
import {
  computeUnitWeregildAndStats,
  COURT_BASE_FACTION_ID,
  COURT_SIN_FACTION_IDS,
  isDesecratedSaintProfile,
  resolveBaseArchetypeModelId,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveMergedFactionArmouryEntries,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import {
  evaluateUnitStuntModifiers,
  executeV1FallingInjury,
  executeV1LedgeKnockdown,
} from "./stuntRules";
import {
  evaluatePassiveAttackActionModifiers,
  evaluatePassiveCombatInjuryModifiers,
  evaluatePassiveRangedKeywords,
  getElevatedRangedDiceBonus,
  unitHasApollyonsEmber,
  unitHasChampion,
  unitHasSevereNerveDamage,
  unitHasTrampleAction,
} from "./passiveModifiers";
import {
  clampOverindulgenceEnemyBloodSpend,
  evaluateBellyOfTheBeastBloodRetaliation,
  evaluateCoinSongBlessingGain,
  evaluateCourtMeleeAttackModifiers,
  evaluateCourtOtherSinsAttackActionModifiers,
  evaluateCourtOtherSinsMeleeInjuryModifiers,
  evaluateEaterOfTheFleshBloodHeal,
  evaluateExterminansOmniumSinGain,
  evaluateOmniaDevorandaDownSinGain,
  evaluateOmniaDevorandaMeleeDownSinGain,
  evaluatePotestasNegataSinRecipients,
  evaluatePrideBurningShameOnRetreat,
  evaluateTargetWeregildStatus,
  evaluateWoundedPrideBloodReflection,
  findOpposingDisturbingPresenceWarlock,
  findOpposingPenetratingGazeSaint,
  is40BoreRingGunWeapon,
  isAvaritianAuditActiveForAttacker,
  isJawsOfIronWeapon,
  isRuinousPernachWeapon,
  sideHasOverindulgence,
  unitHasAnnihilator,
  unitHasExterminansOmnium,
  unitHasGloriousLight,
  unitHasHellfireSpit,
  unitHasInfernalChallenge,
  unitIsWrathPitLocust,
} from "./factions/courtPassives";
import {
  attackInflictsInfectionMarkers,
  collectBlackGrailExtraMeleeKeywords,
  evaluateAmalgamAbsorbTriggers,
  evaluateBlackGrailAttackActionModifiers,
  evaluateBlackGrailInjuryModifiers,
  evaluateBlackGrailPostInjuryHooks,
  evaluateBlackGrailRetreatMarkers,
  findOpposingMaddeningBuzzingBearer,
  getBlackGrailBloodbathDiscount,
  getOpponentSpendableSuccessRollMax,
  getTargetInjuryMarkerPool,
  isEnemyBlockedFromFreeStrikeByUnstoppable,
  isPestilentFangMeleeAttack,
  resolveBlackGrailInnateMeleeProfile,
  splitOpponentSuccessRollSpend,
  splitTargetInjuryMarkerSpend,
  unitHasCompoundEyesHelmet,
  unitHasCrushingBlows,
} from "./factions/blackGrailPassives";
import {
  evaluateIronSultanateAttackActionModifiers,
  evaluateIronSultanateInjuryModifiers,
  evaluateIronSultanateSideMoraleModifiers,
  evaluatePrizeSpecimensBlessingGain,
  getHomunculusAdditionalArmShootUsage,
  isMartialProwessGreatSword,
  isMartialProwessJezzail,
  resolveIronSultanateInnateMeleeProfile,
  resolveUnboundSultanateJezzailAmmoId,
  unitHasGures,
  unitHasHomunculusAdditionalArmMultiFight,
  unitHasHomunculusAdditionalArmMultiShoot,
  unitHasMarksmanshipOfIronWall,
  unitHasMartialProwess,
  unitHasTakwinAnqaBird,
} from "./factions/ironSultanatePassives";
import {
  computeMeltArmourInjuryOddsExact,
  evaluateNewAntiochAttackActionModifiers,
  evaluateNewAntiochInjuryModifiers,
  findFriendlyNewAntiochNegateFearAura,
  getPrussiaGrenadeRangeBonus,
  resolveNewAntiochInnateMeleeProfile,
  rollMeltArmourInjuryDice,
  unitBlocksOpponentBloodSpendOnAttack,
  unitCannotFireEquippedGrenades,
  unitHasAlbaRampantCharge,
  unitHasAssaultDrill,
  unitHasBattlefieldDemolition,
  unitHasEireBerserker,
  unitHasFortifyCover,
  unitHasGunslinger,
  unitHasReiverLegacy,
  unitHasSupremePontiffsCrucifix,
} from "./factions/newAntiochPassives";
import {
  evaluateHereticAttackActionModifiers,
  evaluateHereticInjuryModifiers,
  findDarkBlessingRecipient,
  findFriendlyArmourOfCobarBearers,
  findHellboundSoulContractVictims,
  findOpposingDreadHarmonyBearer,
  findOpposingUnholyHymnsBearer,
  getTankPalanquinVirtualElevationBonus,
  isUnitCurrentlyHiddenOrFaded,
  shouldTriggerChosenSonsTough,
  STEALTH_FLAGS,
  unitHasAbyssalArmourWaterCover,
  unitHasCoinHammerWeapon,
  unitHasStealthFlag,
  unitHasTheMarkOfCain,
} from "./factions/hereticLegionPassives";
import {
  evaluatePilgrimInjuryModifiers,
  evaluatePuntGunOverchargeEligibility,
  findOpposingWrathfulCherubFaceBearer,
  getTrenchMortarMinRangeInches,
  isAutocannonWeapon,
  isGasCenserWeapon,
  isPuntGunWeapon,
  isUnitSufferingBlessedFlockGuidanceRisky,
  resolveKnightlyCodeKillEffect,
  shouldPenitentsPhylacteryPlaceExtraBlood,
  shouldTrenchantGaleroGrantPreInjuryBlessing,
  shouldTriggerBlessedMillstoneUnburden,
  unitHasActiveSacrificialLamb,
  unitHasFeebleFlailingInfo,
  unitHasGrandAnchorite,
  unitHasMementoMori,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasUnusedMementoMori,
  unitIsEligibleForMartyrdomPills,
} from "./factions/trenchPilgrimsPassives";
import {
  computeNecroticGazeBloodDelta,
  computeVivisectorCritThreshold,
  evaluateMercenariesAttackActionModifiers,
  evaluateMercenariesInjuryModifiers,
  getActiveAmmoSacrament,
  isEnemyBlockedFromFreeStrikeByElitist,
  isGoeticWarlockInHereticWarband,
  isTenderiserMaulWeapon,
  isVengefulScriptureWeapon,
  isVivisectorWeapon,
  resolveMercenaryInnateMeleeProfile,
  shouldFoundGuiltyPlaceExtraBlood,
  unitHasDignifiedConduct,
  unitHasGoeticMagick,
  unitIsUnarmedAmmoMonk,
  weaponEligibleForCartridgeOfHisWrath,
  type TenderiserMaulMode,
} from "./factions/mercenariesPassives";

/* ============================================================================
 * Keyword Parsing & Unit Lookup Helpers
 * ========================================================================== */

function findUnitProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function listAllBoardUnits(
  state: MatchState
): Array<{ profile: UnitProfile; state: UnitState }> {
  const out: Array<{ profile: UnitProfile; state: UnitState }> = [];
  for (const side of ["south", "north"] as const) {
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (u) out.push({ profile: p, state: u });
    }
  }
  return out;
}

export function resolveAmmunitionConferredKeyword(
  catalog: RulesetCatalog,
  ammoItemId: string
): { keyword: string; label: string } | null {
  const low = ammoItemId.trim().toLowerCase();
  const eq = catalog.equipment[low];
  if (low === "eq_contractincendiaryammunition") {
    return { keyword: "FIRE", label: "Contract Incendiary" };
  }
  if (!eq) return null;
  for (const raw of [...(eq.keywords ?? []), ...(eq.modifiers ?? [])]) {
    const m = raw.match(/^AMMUNITION\s*\(([^)]+)\)$/i);
    if (m) {
      return {
        keyword: m[1].trim().toUpperCase(),
        label: eq.name.replace(/\s*Ammunition|\s*Bullets/i, "").trim(),
      };
    }
  }
  if (/incendiary/i.test(eq.name)) {
    return { keyword: "FIRE", label: "Incendiary" };
  }
  return null;
}

export function isWeaponEligibleForAmmunition(
  catalog: RulesetCatalog,
  weaponItemId: string,
  ammoItemId: string
): boolean {
  const wLow = weaponItemId.trim().toLowerCase();
  const aLow = ammoItemId.trim().toLowerCase();
  const wEq = catalog.equipment[wLow];
  if (!wEq) return false;
  if (!resolveAmmunitionConferredKeyword(catalog, aLow)) return false;

  // Guiding Path / Volatile Concoction special Sultanate exceptions (p. 24 / Sultanate)
  if (aLow === "eq_alchemicalammunition" || aLow === "eq_corrosiveammunition") {
    return (
      wLow === "eq_alaybozan" ||
      wLow === "eq_halberdgun" ||
      wLow === "eq_jezzail" ||
      wLow === "eq_siegejezzail"
    );
  }

  if (wEq.category.toLowerCase() !== "ranged" || typeof wEq.rangeInches !== "number") {
    return false;
  }
  const kws = new Set(
    [...(wEq.keywords ?? []), ...(wEq.modifiers ?? [])].map((k) =>
      k.trim().toUpperCase()
    )
  );
  for (const forbidden of ["BLAST", "FIRE", "GAS", "SHRAPNEL"]) {
    if (kws.has(forbidden) || [...kws].some((k) => k.startsWith(`${forbidden} `))) {
      return false;
    }
  }
  return true;
}

export interface ParsedWeaponKeywords {
  actionDiceMod: number;
  injuryDiceMod: number;
  flatInjuryMod: number;
  hasAssault: boolean;
  hasHeavy: boolean;
  hasCumbersome: boolean;
  hasPistol: boolean;
  hasShotgun: boolean;
  hasFlamethrower: boolean;
  hasCritical: boolean;
  hasDeadly: boolean;
  hasIgnoreCover: boolean;
  hasIgnoreLongRange: boolean;
  hasIgnoreElevatedPosition: boolean;
  hasIgnoreArmour: boolean;
  hasIgnoreOffHand: boolean;
  armourPiercingCount: number;
  hasFire: boolean;
  hasGas: boolean;
  hasShrapnel: boolean;
  hasInfectionMarkers: boolean;
  hasRisky: boolean;
  hasReload: boolean;
  hasFumble: boolean;
  hasScatter: boolean;
  hasBlock: boolean;
  blastRadiusInches: number;
  automaticCount: number;
  cleaveCount: number;
}

export function parseWeaponKeywords(
  keywords: readonly string[]
): ParsedWeaponKeywords {
  let actionDiceMod = 0;
  let injuryDiceMod = 0;
  let flatInjuryMod = 0;
  let hasAssault = false;
  let hasHeavy = false;
  let hasCumbersome = false;
  let hasPistol = false;
  let hasShotgun = false;
  let hasFlamethrower = false;
  let hasCritical = false;
  let hasDeadly = false;
  let hasIgnoreCover = false;
  let hasIgnoreLongRange = false;
  let hasIgnoreElevatedPosition = false;
  let hasIgnoreArmour = false;
  let hasIgnoreOffHand = false;
  let armourPiercingCount = 0;
  let hasFire = false;
  let hasGas = false;
  let hasShrapnel = false;
  let hasInfectionMarkers = false;
  let hasRisky = false;
  let hasReload = false;
  let hasFumble = false;
  let hasScatter = false;
  let hasBlock = false;
  let blastRadiusInches = 0;
  let automaticCount = 1;
  let cleaveCount = 1;

  for (const raw of keywords) {
    const kw = raw.trim().toUpperCase();
    if (!kw) continue;

    const mInjDice = kw.match(/^([+-]?\d+)\s+INJURY\s+DICE$/);
    if (mInjDice) {
      injuryDiceMod += Number.parseInt(mInjDice[1], 10);
      continue;
    }

    const mActDice = kw.match(/^([+-]?\d+)\s+DICE(?:\s+AND)?$/);
    if (mActDice) {
      actionDiceMod += Number.parseInt(mActDice[1], 10);
      continue;
    }

    const mFlatInj = kw.match(/^([+-]?\d+)\s+INJURY\s+MODIFIER$/);
    if (mFlatInj) {
      flatInjuryMod += Number.parseInt(mFlatInj[1], 10);
      continue;
    }

    const mBlast = kw.match(/^BLAST\s+(\d+(?:\.\d+)?)\s*"?$/);
    if (mBlast) {
      blastRadiusInches = Math.max(
        blastRadiusInches,
        Number.parseFloat(mBlast[1])
      );
      continue;
    }

    const mAuto = kw.match(/^AUTOMATIC\s*\(?(\d+)\)?$/);
    if (mAuto) {
      automaticCount = Math.max(automaticCount, Number.parseInt(mAuto[1], 10));
      continue;
    }

    const mCleave = kw.match(/^CLEAVE\s*\(?(\d+)\)?$/);
    if (mCleave) {
      cleaveCount = Math.max(cleaveCount, Number.parseInt(mCleave[1], 10));
      continue;
    }

    if (kw === "ASSAULT") hasAssault = true;
    else if (kw === "HEAVY") hasHeavy = true;
    else if (kw === "CUMBERSOME") hasCumbersome = true;
    else if (kw === "PISTOL") hasPistol = true;
    else if (kw === "SHOTGUN") hasShotgun = true;
    else if (kw === "FLAMETHROWER") hasFlamethrower = true;
    else if (kw === "CRITICAL") hasCritical = true;
    else if (kw === "DEADLY") hasDeadly = true;
    else if (/^IGNORES?\s+COVER$/.test(kw)) hasIgnoreCover = true;
    else if (/^IGNORES?\s+LONG\s+RANGE$/.test(kw)) hasIgnoreLongRange = true;
    else if (/^IGNORES?\s+ELEVATED(?:\s+POSITION)?$/.test(kw))
      hasIgnoreElevatedPosition = true;
    else if (/^IGNORES?\s+ARMOUR$/.test(kw)) hasIgnoreArmour = true;
    else if (/^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(kw))
      hasIgnoreOffHand = true;
    else if (kw === "ARMOUR PIERCING") armourPiercingCount += 1;
    else if (kw === "FIRE") hasFire = true;
    else if (kw === "GAS") hasGas = true;
    else if (kw === "SHRAPNEL") hasShrapnel = true;
    else if (kw === "INFECTION MARKERS" || kw === "INFECTION MARKER")
      hasInfectionMarkers = true;
    else if (kw === "RISKY") hasRisky = true;
    else if (kw === "RELOAD") hasReload = true;
    else if (kw === "FUMBLE") hasFumble = true;
    else if (kw === "SCATTER") hasScatter = true;
    else if (kw === "BLOCK") hasBlock = true;
  }

  return {
    actionDiceMod,
    injuryDiceMod,
    flatInjuryMod,
    hasAssault,
    hasHeavy,
    hasCumbersome,
    hasPistol,
    hasShotgun,
    hasFlamethrower,
    hasCritical,
    hasDeadly,
    hasIgnoreCover,
    hasIgnoreLongRange,
    hasIgnoreElevatedPosition,
    hasIgnoreArmour,
    hasIgnoreOffHand,
    armourPiercingCount,
    hasFire,
    hasGas,
    hasShrapnel,
    hasInfectionMarkers,
    hasRisky,
    hasReload,
    hasFumble,
    hasScatter,
    hasBlock,
    blastRadiusInches,
    automaticCount,
    cleaveCount,
  };
}

/* ============================================================================
 * Unit Combat Action Extractor (Shoot, Fight, Free Strike, Torture, Goetic Spells)
 * ========================================================================== */

export interface UnitCombatActionOption {
  actionKey: string;
  actionMode: CombatActionMode;
  sourceId: string;
  slotKey: string;
  label: string;
  shortLabel: string;
  category: "ranged" | "melee" | "grenade" | "spell" | "torture" | "unarmed";
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isPistolInMelee: boolean;
  isGrenade: boolean;
  isOffHand: boolean;
  rangeInches: number | "melee";
  rangeDisplay: string;
  requiresLoS: boolean;
  allowGroundPointTarget: boolean;
  rollKind: "2d6" | "auto_success" | "no_roll";
  keywords: string[];
  parsed: ParsedWeaponKeywords;
  rulesText: string;
  /** Multi-attack / multi-target traits */
  subAttackCount: number;
  focusedFireSameTargetOnly: boolean;
  automaticSpreadInches: number | null;
  maxTargetsCount: number;
  /** Special weapon / spell flags */
  sinCostFixed?: number;
  sinCostMin?: number;
  sinCostMax?: number;
  canExcruciate?: boolean;
  canPuntGunOvercharge?: boolean;
  puntGunOverchargeEligible?: boolean;
  puntGunOverchargeReason?: string | null;
  canAutocannonFullAuto?: boolean;
  isGasCenserCloud?: boolean;
  minRangeInches?: number;
  isBowOfLethe?: boolean;
  isOphidianRifle?: boolean;
  isHeadtaker?: boolean;
  isDesidianMatchlock?: boolean;
  isHeavyShotgun?: boolean;
  isTormentorChain?: boolean;
  isTortureInstrument?: boolean;
  isDemonicAuraGrenade?: boolean;
  isInfernalBomb?: boolean;
  isIncendiaryGrenade?: boolean;
  isSniperRifle?: boolean;
  isMisericordia?: boolean;
  isAntiTankHammer?: boolean;
  isIronMaidenFlail?: boolean;
  isNaamahriteScourge?: boolean;
  isLanceOfAsmoday?: boolean;
  isSilencedPistol?: boolean;
  isSubmachineGun?: boolean;
  isBurningInferno?: boolean;
  isRainingBlood?: boolean;
  isDispassionateGaze?: boolean;
  isCharmOfAcedia?: boolean;
  isLightOfSamael?: boolean;
  isSatchelCharge?: boolean;
  isRocketPropelledGrenade?: boolean;
  isTrampleAction?: boolean;
  isVengefulScripture?: boolean;
  isVivisector?: boolean;
  isTenderiserMaul?: boolean;
  isNecroticGaze?: boolean;
  isIronFists?: boolean;
  /** True when Campaign Skill `Champion` (Rulebook p. 56) granted `CLEAVE 2` to this Melee Weapon (-1D on 2nd swing). */
  championGrantedCleave?: boolean;
  /** Availability within current activation */
  enabled: boolean;
  disabledReason: string | null;
}

export function planDefaultSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  sinNeeded: number
): {
  totalAvailable: number;
  canAfford: boolean;
  deductions: { unitId: string; amount: number; markerId?: "sin" | "blood" }[];
} {
  const plan = planFrontlineFirstSinDeductions(
    state,
    ruleset,
    side,
    casterId,
    sinNeeded
  );
  return {
    totalAvailable: plan.totalAvailable,
    canAfford: plan.canAfford,
    deductions: plan.deductions,
  };
}

/**
 * Filters a unit's extracted combat actions strictly for the active menu group:
 * - `"shoot"`: Ranged Shoot actions ONLY (never `torture`, `fight`, or `spell`)
 * - `"fight"`: Melee Fight actions ONLY (`Torture ACTION` is a distinct named `ACTION` under `★ Actions`)
 * - `"free_strike"`: Free Strike actions ONLY
 * - `"spell"`: Cast Spell actions ONLY
 * - `"all"`: All actions (Sandbox / generic Attack)
 */
export function filterCombatActionsForMenuGroup(
  actions: readonly UnitCombatActionOption[],
  menuGroup: CombatActionMenuGroup
): UnitCombatActionOption[] {
  switch (menuGroup) {
    case "shoot":
      return actions.filter((a) => a.actionMode === "shoot");
    case "fight":
      return actions.filter((a) => a.actionMode === "fight");
    case "free_strike":
      return actions.filter((a) => a.actionMode === "free_strike");
    case "spell":
      return actions.filter((a) => a.actionMode === "spell");
    case "all":
    default:
      return [...actions];
  }
}

function isUnitTouchingFriendlyModel(
  state: MatchState,
  ruleset: RulesetConstants,
  unitProfile: UnitProfile,
  unitState: UnitState
): boolean {
  for (const f of state.rosters[unitProfile.side].profiles) {
    if (f.id === unitProfile.id) continue;
    const fs = state.units[f.id];
    if (!fs || isUnitNonBlocking(fs, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      {
        center: { x: unitState.x, y: unitState.y },
        rot: unitState.rot,
        base: unitProfile.base,
      },
      { center: { x: fs.x, y: fs.y }, rot: fs.rot, base: f.base }
    );
    const g3 = measureBaseEdgeGap3D(g2.gap2D, unitState.z, fs.z);
    if (g3 <= 0.08) return true;
  }
  return false;
}

function buildStateWithPendingSinDeltas(
  state: MatchState,
  ruleset: RulesetConstants,
  deltaMap: ReadonlyMap<string, { markerDeltas: Record<string, number> }>
): MatchState {
  const maxSin = ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
  let changed = false;
  const nextUnits: Record<string, UnitState> = { ...state.units };
  for (const [uid, delta] of deltaMap.entries()) {
    const dSin = delta.markerDeltas.sin ?? 0;
    if (!dSin || !nextUnits[uid]) continue;
    const cur = nextUnits[uid].markers.sin ?? 0;
    const nextSin = Math.max(0, Math.min(maxSin, Math.round(cur + dSin)));
    const nextMarkers = { ...nextUnits[uid].markers };
    if (nextSin <= 0) delete nextMarkers.sin;
    else nextMarkers.sin = nextSin;
    nextUnits[uid] = {
      ...nextUnits[uid],
      markers: nextMarkers,
    };
    changed = true;
  }
  return changed ? { ...state, units: nextUnits } : state;
}

export function extractUnitCombatActions(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    freeStrikeOnly?: boolean;
    ignoreActivationLocks?: boolean;
    /** Keeps an ongoing AUTOMATIC / CLEAVE weapon enabled across sub-attacks 2..N */
    activeSequenceActionKey?: string;
  }
): UnitCombatActionOption[] {
  const profile = findUnitProfile(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return [];
  }

  const { catalog } = ruleset;
  // Mendelist Ammo Monk (Mercenaries p. 7): carries no weapons and cannot attack or make Free Strikes
  if (unitIsUnarmedAmmoMonk(profile, catalog)) {
    return [];
  }
  const factionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const metrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId,
    profile,
  });
  const unitKws = new Set(metrics.keywords);
  const baseModelId = resolveBaseArchetypeModelId(catalog, profile);
  const isSaint = unitHasAnnihilator(profile, catalog);
  const hasStrong = unitKws.has("STRONG") || unitKws.has("NEGATE HEAVY");

  const act =
    state.activeActivation?.unitId === unitId ? state.activeActivation : null;
  const refereeOverride = Boolean(
    opts?.ignoreActivationLocks || act?.refereeOverride
  );
  const freeStrikeOnly = Boolean(opts?.freeStrikeOnly);
  const isSlothful = unitHasSlothful(state, catalog, profile);
  const slothfulCapReached = Boolean(
    !refereeOverride &&
      act &&
      isSlothful &&
      countActivationActionsTaken(act) >= 2
  );
  const slothfulCapReason =
    "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";

  const engagedEnemies = getEngagedOpposingUnits(state, ruleset, unitId);
  const isEngaged = engagedEnemies.length > 0;

  // Gather active equipment instances (starter innate + loadout.equipment)
  const mergedArm = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));
  const catModel = resolveCatalogModel(catalog, profile.modelId);

  interface EquippedInstance {
    slotKey: string;
    eqId: string;
    name: string;
    category: string;
    rangeInches: number | "melee" | null;
    rangeLabel: string;
    meleeCapable: boolean;
    keywords: string[];
    rulesText: string;
  }

  const equipped: EquippedInstance[] = [];
  const seenInnate = new Set<string>();

  const chargedThisActivation = Boolean(
    act && act.unitId === unitId && act.movementSlot === "charge"
  );
  const bgInnateMelee = resolveBlackGrailInnateMeleeProfile(
    profile,
    catalog,
    chargedThisActivation
  );
  const sultanInnateMelee = resolveIronSultanateInnateMeleeProfile(
    profile,
    catalog
  );
  const newAntiochInnateMelee = resolveNewAntiochInnateMeleeProfile(
    profile,
    catalog
  );

  const hasRealMeleeWeapon = (profile.loadout?.equipment ?? []).some((ref) => {
    const lid = ref.id.trim().toLowerCase();
    if (lid === "eq_unarmed_nopenalty") return false;
    const eq = catalog.equipment[lid];
    return Boolean(eq && (eq.category.toLowerCase() === "melee" || eq.meleeCapable));
  });

  for (let idx = 0; idx < (profile.loadout?.equipment ?? []).length; idx++) {
    const ref = profile.loadout!.equipment[idx];
    const lowId = ref.id.trim().toLowerCase();
    // Ignore synthetic Trench Companion unarmed stub on Pit Locust, bespoke Black Grail innate melee profiles,
    // or a Homunculus carrying real Melee Weapons (Compendium p. 25: cannot use Pummelling Blows if armed with Melee Weapons)
    if (
      lowId === "eq_unarmed_nopenalty" &&
      (baseModelId === "md_pitlocust" ||
        bgInnateMelee !== null ||
        newAntiochInnateMelee !== null ||
        (sultanInnateMelee !== null && hasRealMeleeWeapon))
    ) {
      continue;
    }
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      ref.id,
      armById.get(lowId),
      ref.name
    );
    if (!res) continue;
    if (res.isStarterInnate) seenInnate.add(res.eq.id.toLowerCase());
    const count = Math.max(1, Math.round(ref.count ?? 1));
    const copies = res.eq.category === "grenade" ? 1 : count;
    for (let c = 0; c < copies; c++) {
      equipped.push({
        slotKey: `${res.eq.id}#${idx}_${c}`,
        eqId: res.eq.id,
        name: copies > 1 ? `${res.eq.name} #${c + 1}` : res.eq.name,
        category: res.eq.category.toLowerCase(),
        rangeInches: res.eq.rangeInches,
        rangeLabel:
          res.eq.range ??
          (typeof res.eq.rangeInches === "number"
            ? `${res.eq.rangeInches}"`
            : "Melee"),
        meleeCapable: Boolean(
          res.eq.meleeCapable || res.eq.category.toLowerCase() === "melee"
        ),
        keywords: res.keywords,
        rulesText: res.eq.rulesText,
      });
    }
  }

  const isMethodiusAnchoriteSwapped =
    factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
    (resolveBaseArchetypeModelId(catalog, profile) === "md_anchoriteshrine" ||
      (profile.modelId?.trim().toLowerCase() ?? "") ===
        "md_anchoriteshrine_saintmethodius") &&
    equipped.some((e) => {
      const lid = e.eqId.toLowerCase();
      return (
        lid === "eq_antimaterielrifle" ||
        lid === "eq_autocannon" ||
        lid === "eq_gascenser" ||
        lid === "eq_heavyflamethrower" ||
        lid === "eq_puntgun" ||
        lid === "eq_trenchmortar"
      );
    });

  for (const innId of catModel?.innateEquipment ?? []) {
    if (seenInnate.has(innId.toLowerCase())) continue;
    if (isMethodiusAnchoriteSwapped && innId.toLowerCase() === "eq_catherinewheel") {
      continue;
    }
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      innId,
      armById.get(innId.toLowerCase())
    );
    if (!res) continue;
    equipped.push({
      slotKey: `${res.eq.id}#innate`,
      eqId: res.eq.id,
      name: res.eq.name,
      category: res.eq.category.toLowerCase(),
      rangeInches: res.eq.rangeInches,
      rangeLabel:
        res.eq.range ??
        (typeof res.eq.rangeInches === "number"
          ? `${res.eq.rangeInches}"`
          : "Melee"),
      meleeCapable: Boolean(
        res.eq.meleeCapable || res.eq.category.toLowerCase() === "melee"
      ),
      keywords: res.keywords,
      rulesText: res.eq.rulesText,
    });
  }

  const actions: UnitCombatActionOption[] = [];
  const boundAmmoMap = uState.boundAmmunition ?? {};

  // Martial Prowess (Mamluk Faris / Sipahi, Mercenaries p. 12):
  // Great Sword loses HEAVY; Jezzail gains ASSAULT and SHIELD COMBO.
  if (unitHasMartialProwess(profile, catalog)) {
    for (const item of equipped) {
      if (isMartialProwessGreatSword(item.eqId, item.name)) {
        item.keywords = item.keywords.filter(
          (k) => k.trim().toUpperCase() !== "HEAVY"
        );
      }
      if (isMartialProwessJezzail(item.eqId, item.name)) {
        if (!item.keywords.some((k) => k.trim().toUpperCase() === "ASSAULT")) {
          item.keywords = [...item.keywords, "ASSAULT"];
        }
        if (
          !item.keywords.some((k) => k.trim().toUpperCase() === "SHIELD COMBO")
        ) {
          item.keywords = [...item.keywords, "SHIELD COMBO"];
        }
      }
    }
  }

  // New Antioch / Alba / Combat Engineer HEAVY exemptions + Prussia Masters of the Grenade + Gunslinger:
  const hasAssaultDrillOrReiver =
    unitHasAssaultDrill(state, catalog, profile) ||
    unitHasReiverLegacy(state, catalog, profile);
  const hasBattlefieldDemo = unitHasBattlefieldDemolition(state, catalog, profile);
  const prussiaGrenadeBonus = getPrussiaGrenadeRangeBonus(state, catalog, profile);
  const hasGunslinger = unitHasGunslinger(profile, catalog);
  let ignoredOneMeleeHeavy = false;
  let ignoredOneSatchelHeavy = false;

  for (const item of equipped) {
    const lowItemId = item.eqId.toLowerCase();
    const isItemHeavy = item.keywords.some((k) => k.trim().toUpperCase() === "HEAVY");
    if (
      hasAssaultDrillOrReiver &&
      isItemHeavy &&
      !ignoredOneMeleeHeavy &&
      (item.meleeCapable || item.category === "melee")
    ) {
      item.keywords = item.keywords.filter(
        (k) => k.trim().toUpperCase() !== "HEAVY"
      );
      ignoredOneMeleeHeavy = true;
    }
    if (
      hasBattlefieldDemo &&
      isItemHeavy &&
      !ignoredOneSatchelHeavy &&
      lowItemId === "eq_satchelcharge"
    ) {
      item.keywords = item.keywords.filter(
        (k) => k.trim().toUpperCase() !== "HEAVY"
      );
      ignoredOneSatchelHeavy = true;
    }
    if (
      prussiaGrenadeBonus > 0 &&
      item.category === "grenade" &&
      typeof item.rangeInches === "number"
    ) {
      item.rangeInches += prussiaGrenadeBonus;
      item.rangeLabel = `${item.rangeInches}"`;
    }
    if (
      hasGunslinger &&
      item.keywords.some((k) => k.trim().toUpperCase() === "PISTOL")
    ) {
      if (!item.keywords.some((k) => k.trim().toUpperCase() === "ASSAULT")) {
        item.keywords = [...item.keywords, "ASSAULT"];
      }
      if (
        !item.keywords.some(
          (k) => k.trim().toUpperCase() === "IGNORE OFF-HAND WEAPON"
        )
      ) {
        item.keywords = [...item.keywords, "IGNORE OFF-HAND WEAPON"];
      }
    }
  }

  const getWeaponKeywordsWithBoundAmmo = (item: {
    slotKey: string;
    eqId: string;
    name: string;
    keywords: string[];
  }): { keywords: string[]; ammoBadge: string | null } => {
    const ammoId =
      boundAmmoMap[item.slotKey] ??
      boundAmmoMap[item.eqId] ??
      boundAmmoMap[item.eqId.toLowerCase()] ??
      resolveUnboundSultanateJezzailAmmoId(
        profile,
        uState,
        item.eqId,
        item.slotKey,
        catalog
      );
    if (!ammoId) return { keywords: item.keywords, ammoBadge: null };
    const conferred = resolveAmmunitionConferredKeyword(catalog, ammoId);
    if (!conferred) return { keywords: item.keywords, ammoBadge: null };
    if (item.keywords.includes(conferred.keyword)) {
      return { keywords: item.keywords, ammoBadge: conferred.label };
    }
    return {
      keywords: [...item.keywords, conferred.keyword],
      ammoBadge: `${conferred.label}: ${conferred.keyword}`,
    };
  };

  // -------------------------------------------------------------------------
  // 1. RANGED (`Shoot`) ACTIONS
  // -------------------------------------------------------------------------
  if (!freeStrikeOnly && metrics.rangedDice !== null) {
    const rangedItems = equipped.filter(
      (item) =>
        typeof item.rangeInches === "number" &&
        !(item.category === "grenade" && unitCannotFireEquippedGrenades(profile, catalog))
    );
    const hasAdditionalArmMultiShoot =
      unitHasHomunculusAdditionalArmMultiShoot(profile, catalog);
    const additionalArmShootUsage = hasAdditionalArmMultiShoot
      ? getHomunculusAdditionalArmShootUsage(
          state,
          unitId,
          rangedItems.map((it) => ({ slotKey: it.slotKey, name: it.name }))
        )
      : null;

    // Gunslinger (Rulebook p. 56; Red Brigade Lieutenant +5D): with 2 PISTOL weapons, may Shoot with both
    const pistolRangedSlots = hasGunslinger
      ? rangedItems.filter((it) =>
          it.keywords.some((k) => k.trim().toUpperCase() === "PISTOL")
        )
      : [];
    const gunslingerUsedPistolSlots = new Set<string>(
      (act?.appliedTriggers ?? [])
        .filter((t) => t.startsWith("gunslinger_pistol_shoot:"))
        .map((t) => t.slice("gunslinger_pistol_shoot:".length))
    );
    const gunslingerHasDualPistols = hasGunslinger && pistolRangedSlots.length >= 2;

    for (const item of rangedItems) {
      if (typeof item.rangeInches !== "number") continue;
      const lowId = item.eqId.toLowerCase();
      const withAmmo = getWeaponKeywordsWithBoundAmmo(item);
      const activeSacrament = getActiveAmmoSacrament(uState);
      const isRangedWeaponCategory = item.category === "ranged";
      const effectiveKeywords = [...withAmmo.keywords];
      let sacramentBadge: string | null = null;
      if (activeSacrament === "guided" && isRangedWeaponCategory) {
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "IGNORE COVER")) {
          effectiveKeywords.push("IGNORE COVER");
        }
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "IGNORE LONG RANGE")) {
          effectiveKeywords.push("IGNORE LONG RANGE");
        }
        sacramentBadge = "Guided Path";
      } else if (
        activeSacrament === "wrath" &&
        weaponEligibleForCartridgeOfHisWrath(effectiveKeywords, isRangedWeaponCategory)
      ) {
        effectiveKeywords.push('BLAST 2"');
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "SHRAPNEL")) {
          effectiveKeywords.push("SHRAPNEL");
        }
        sacramentBadge = 'Cartridge of Wrath (BLAST 2")';
      } else if (activeSacrament === "echo" && isRangedWeaponCategory) {
        sacramentBadge = "Echo of Word (+1 InjD)";
      }
      const parsed = parseWeaponKeywords(effectiveKeywords);
      const isGrenade = item.category === "grenade";
      const isFocusedFire =
        lowId === "eq_automaticrifle" ||
        /focused fire/i.test(item.rulesText);
      const canExcruciate =
        lowId === "eq_fiendboundgatlinggun" &&
        (hasStrong ||
          isUnitTouchingFriendlyModel(state, ruleset, profile, uState));
      const canPuntGunOvercharge = isPuntGunWeapon(lowId);
      const puntOverchargeCheck = canPuntGunOvercharge
        ? evaluatePuntGunOverchargeEligibility(state, ruleset, profile, uState)
        : null;
      const canAutocannonFullAuto = isAutocannonWeapon(lowId);
      const isGasCenserCloud = isGasCenserWeapon(lowId);
      const minRangeInches = getTrenchMortarMinRangeInches(lowId);

      const actionKey = `shoot:${item.slotKey}`;
      const isOngoingSequence = opts?.activeSequenceActionKey === actionKey;
      const smgSecondAvailable =
        lowId === "eq_submachinegun" &&
        (act?.appliedTriggers ?? []).includes("smg_first_burst_used") &&
        !(act?.appliedTriggers ?? []).includes("smg_second_burst_used");
      const additionalArmSlotAlreadyUsed = Boolean(
        additionalArmShootUsage?.usedSlotKeys.has(item.slotKey)
      );
      const additionalArmSecondAvailable = Boolean(
        hasAdditionalArmMultiShoot &&
          additionalArmShootUsage &&
          additionalArmShootUsage.usedCount < 2 &&
          !additionalArmSlotAlreadyUsed
      );
      const gunslingerSecondPistolAvailable = Boolean(
        gunslingerHasDualPistols &&
          parsed.hasPistol &&
          gunslingerUsedPistolSlots.size === 1 &&
          !gunslingerUsedPistolSlots.has(item.slotKey)
      );

      let enabled = true;
      let disabledReason: string | null = null;
      const isSatchelCharge = lowId === "eq_satchelcharge";
      const isRocketPropelledGrenade = lowId === "eq_rocketpropelledgrenade";

      if (!act?.refereeOverride && isSatchelCharge && uState.flags.includes("satchel_charge_spent")) {
        enabled = false;
        disabledReason = "Satchel Charge has already been expended this match.";
      } else if (!act?.refereeOverride && isRocketPropelledGrenade && uState.flags.includes("rpg_spent")) {
        enabled = false;
        disabledReason =
          "Rocket-Propelled Grenade has already been expended this match.";
      } else if (!refereeOverride) {
        if (isEngaged && lowId !== "eq_vengefulscripture") {
          enabled = false;
          disabledReason = 'Cannot Shoot while engaged within 1" of an enemy.';
        } else if (act) {
          if (act.reloadEndPending || act.dashFailedEndPending) {
            enabled = false;
            disabledReason = "Activation has ended.";
          } else if (
            !isOngoingSequence &&
            act.shootUsed &&
            !smgSecondAvailable &&
            !additionalArmSecondAvailable &&
            !gunslingerSecondPistolAvailable
          ) {
            enabled = false;
            disabledReason = additionalArmSlotAlreadyUsed
              ? "This Ranged Weapon already fired during this Shoot ACTION (Additional Arm)."
              : hasAdditionalArmMultiShoot &&
                additionalArmShootUsage &&
                additionalArmShootUsage.usedCount >= 2
              ? "Shoot ACTION complete (Additional Arm 2/2 Ranged Weapons used)."
              : "Shoot ACTION already taken this Activation.";
          } else if (
            slothfulCapReached &&
            !isOngoingSequence &&
            !smgSecondAvailable &&
            !additionalArmSecondAvailable &&
            !gunslingerSecondPistolAvailable
          ) {
            enabled = false;
            disabledReason = slothfulCapReason;
          } else if (
            (act.movementSlot === "charge" || act.fightUsed) &&
            !parsed.hasAssault
          ) {
            enabled = false;
            disabledReason =
              "Requires ASSAULT to Shoot in the same Activation as Charge or Fight.";
          } else if (
            parsed.hasHeavy &&
            !hasStrong &&
            (act.movementSlot !== null || act.dashAttempted)
          ) {
            enabled = false;
            disabledReason =
              "HEAVY weapon cannot Shoot in the same Activation as moving/dashing (without STRONG).";
          }
        }
      }

      const labelBadges = [withAmmo.ammoBadge, sacramentBadge].filter(Boolean);
      actions.push({
        actionKey,
        actionMode: "shoot",
        sourceId: item.eqId,
        slotKey: item.slotKey,
        label:
          labelBadges.length > 0
            ? `${item.name} [${labelBadges.join(" • ")}] (${item.rangeInches}")`
            : `${item.name} (${item.rangeInches}")`,
        shortLabel: item.name,
        category: isGrenade ? "grenade" : "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade,
        isOffHand: false,
        rangeInches: item.rangeInches,
        rangeDisplay:
          minRangeInches > 0
            ? `${minRangeInches}"–${item.rangeInches}"`
            : isGasCenserCloud
            ? `${item.rangeInches}" Cloud (No LoS)`
            : `${item.rangeInches}"`,
        requiresLoS: !isGasCenserCloud,
        allowGroundPointTarget:
          !isGrenade &&
          !isGasCenserCloud &&
          (parsed.blastRadiusInches > 0 || canPuntGunOvercharge),
        rollKind: isGasCenserCloud
          ? "no_roll"
          : parsed.hasFlamethrower
          ? "auto_success"
          : "2d6",
        keywords: effectiveKeywords,
        parsed,
        rulesText: item.rulesText,
        subAttackCount: parsed.automaticCount,
        focusedFireSameTargetOnly: isFocusedFire,
        automaticSpreadInches: parsed.automaticCount > 1 ? 6 : null,
        maxTargetsCount: 1,
        canExcruciate,
        canPuntGunOvercharge,
        puntGunOverchargeEligible: puntOverchargeCheck?.eligible,
        puntGunOverchargeReason: puntOverchargeCheck?.reason,
        canAutocannonFullAuto,
        isGasCenserCloud,
        ...(minRangeInches > 0 ? { minRangeInches } : {}),
        isBowOfLethe: lowId === "eq_bowoflethe",
        isOphidianRifle: lowId === "eq_ophidianrifle",
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isHeavyShotgun: lowId === "eq_heavyshotgun",
        isTormentorChain: lowId === "eq_tormentorchain",
        isDemonicAuraGrenade: lowId === "eq_demonicauragrenade",
        isInfernalBomb: lowId === "eq_infernalbomb",
        isIncendiaryGrenade: lowId === "eq_incendiarygrenades",
        isSniperRifle: lowId === "eq_sniperrifle",
        isSilencedPistol: lowId === "eq_silencedpistol",
        isSubmachineGun: lowId === "eq_submachinegun",
        isLanceOfAsmoday: lowId === "eq_lanceofasmoday",
        isSatchelCharge,
        isRocketPropelledGrenade,
        isVengefulScripture: isVengefulScriptureWeapon(lowId, item.name),
        enabled,
        disabledReason,
      });
    }

    // Fix #3: Wrath Pit Locust purchased `Hellfire Spit` (`4"`, ASSAULT, FIRE, FLAMETHROWER at 2+ Sin)
    if (unitHasHellfireSpit(profile, catalog)) {
      const kws = ["ASSAULT", "FIRE", "FLAMETHROWER"];
      const parsed = parseWeaponKeywords(kws);
      const ownSin = uState.markers.sin ?? 0;
      let enabled = true;
      let disabledReason: string | null = null;

      const hfActionKey = "shoot:ab_hellfirespit";
      const hfOngoing = opts?.activeSequenceActionKey === hfActionKey;
      if (!refereeOverride) {
        if (ownSin < 2) {
          enabled = false;
          disabledReason = `Hellfire Spit requires 2+ SIN MARKERS next to this Pit Locust (has ${ownSin}).`;
        } else if (isEngaged) {
          enabled = false;
          disabledReason = 'Cannot Shoot while engaged within 1" of an enemy.';
        } else if (!hfOngoing && act?.shootUsed) {
          enabled = false;
          disabledReason = "Shoot ACTION already taken this Activation.";
        }
      }

      actions.push({
        actionKey: "shoot:ab_hellfirespit",
        actionMode: "shoot",
        sourceId: "ab_hellfirespit",
        slotKey: "ab_hellfirespit",
        label: 'Hellfire Spit (4")',
        shortLabel: "Hellfire Spit",
        category: "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 4,
        rangeDisplay: '4"',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "auto_success",
        keywords: kws,
        parsed,
        rulesText:
          'If this Pit Locust has 2+ SIN MARKERS, make a 4" Ranged Attack (ASSAULT, FIRE, FLAMETHROWER).',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        enabled,
        disabledReason,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. MELEE (`Fight` & `Free Strike`) + `PISTOL` IN MELEE + `Torture ACTION`
  // -------------------------------------------------------------------------
  const mode: CombatActionMode = freeStrikeOnly ? "free_strike" : "fight";
  const usedSlotList = act?.fightWeaponsUsed ?? [];
  const usedSlots = new Set(usedSlotList);

  // Determine how many melee weapon slots can still swing in this Fight Action:
  // - Free Strike: 1 weapon total
  // - Desecrated Saint (`Annihilator`): 1 separate Fight Action per equipped Melee Weapon (no Off-Hand)
  // - Standard model: Primary weapon + optional 2nd Off-Hand 1H weapon (max 2 slots unless Shovel replaces all)
  const meleeCandidates = equipped.filter(
    (e) =>
      e.meleeCapable ||
      parseWeaponKeywords(e.keywords).hasPistol ||
      e.eqId.toLowerCase() === "eq_shovel" ||
      e.eqId.toLowerCase() === "eq_maridshovel"
  );

  // Add Pit Locust innate `Insectile Stingers` (Fix #3: Wrath swaps SHRAPNEL -> FIRE)
  if (baseModelId === "md_pitlocust") {
    const isWrath = unitIsWrathPitLocust(state, catalog, profile);
    meleeCandidates.push({
      slotKey: "ab_insectilestingers#innate",
      eqId: "ab_insectilestingers",
      name: isWrath
        ? "Insectile Stingers (Wrath)"
        : "Insectile Stingers",
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: isWrath ? ["CLEAVE 2", "FIRE"] : ["CLEAVE 2", "SHRAPNEL"],
      rulesText: isWrath
        ? "CLEAVE 2, FIRE (Wrath replaces SHRAPNEL with FIRE)."
        : "CLEAVE 2, SHRAPNEL.",
    });
  }

  // Add Mercenary/Companion (including Hellbeast), Black Grail / Great Hunger, Takwin Homunculus, or Red Brigade Trench Dog innate penalty-free melee profiles when no Melee Weapon is equipped
  const mercInnateMelee = resolveMercenaryInnateMeleeProfile(state, catalog, profile);
  const innateUnarmedMelee =
    mercInnateMelee ?? bgInnateMelee ?? sultanInnateMelee ?? newAntiochInnateMelee;
  if (innateUnarmedMelee && !meleeCandidates.some((e) => e.meleeCapable)) {
    meleeCandidates.push({
      slotKey: `${innateUnarmedMelee.id}#innate`,
      eqId: innateUnarmedMelee.id,
      name: innateUnarmedMelee.name,
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: [...innateUnarmedMelee.keywords],
      rulesText: innateUnarmedMelee.rulesText,
    });
  }

  // Lord of Tumours / Great Maw `Crushing Blows`: CLEAVE 2 Melee Attack usable with or without Melee Weapons
  if (unitHasCrushingBlows(profile, catalog)) {
    meleeCandidates.push({
      slotKey: "ab_crushingblows#innate",
      eqId: "ab_crushingblows",
      name: "Crushing Blows",
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: ["CLEAVE 2"],
      rulesText:
        "CLEAVE 2 Melee Attack usable even if carrying other Melee Weapons.",
    });
  }

  const checkMeleeSlotAvailability = (
    slotKey: string,
    isShovel: boolean,
    candidateActionKey: string
  ): { enabled: boolean; reason: string | null; isOffHand: boolean } => {
    if (!isEngaged && !refereeOverride) {
      return {
        enabled: false,
        reason: 'No opposing model within 1" melee reach.',
        isOffHand: false,
      };
    }
    if (freeStrikeOnly || refereeOverride || !act) {
      return { enabled: true, reason: null, isOffHand: false };
    }
    if (act.reloadEndPending || act.dashFailedEndPending) {
      return {
        enabled: false,
        reason: "Activation has ended.",
        isOffHand: false,
      };
    }
    if (
      slothfulCapReached &&
      !act.fightUsed &&
      opts?.activeSequenceActionKey !== candidateActionKey
    ) {
      return {
        enabled: false,
        reason: slothfulCapReason,
        isOffHand: false,
      };
    }
    if (act.shootUsed && !act.shootWasAssault) {
      return {
        enabled: false,
        reason: "Cannot Fight after a non-ASSAULT Shoot ACTION.",
        isOffHand: false,
      };
    }
    if (opts?.activeSequenceActionKey === candidateActionKey) {
      const idx = usedSlotList.indexOf(slotKey);
      return {
        enabled: true,
        reason: null,
        isOffHand: !isSaint && idx === 1,
      };
    }
    if (
      usedSlots.has("torture") ||
      act.appliedTriggers.includes("special_action:torture")
    ) {
      return {
        enabled: false,
        reason: "Fight slot already spent on Torture ACTION this Activation.",
        isOffHand: false,
      };
    }
    if (usedSlots.has(slotKey)) {
      return {
        enabled: false,
        reason: "This weapon has already attacked in Fight this Activation.",
        isOffHand: false,
      };
    }
    if (usedSlots.has("eq_shovel_used") || (isShovel && [...usedSlots].some((s) => s !== "torture"))) {
      return {
        enabled: false,
        reason: "Shovel replaces all other Melee Weapons in Fight.",
        isOffHand: false,
      };
    }
    if (isSaint) {
      // Annihilator: 1 separate Fight Action per equipped Melee Weapon, never Off-Hand
      return { enabled: true, reason: null, isOffHand: false };
    }
    // Exclude Trample ACTION & Torture ACTION slots from standard Fight weapon slot budget & Off-Hand count
    const regularFightUsedSlots = [...usedSlots].filter(
      (s) => s !== "ab_trampleaction#0" && s !== "torture"
    );
    const hasAdditionalArmMulti = unitHasHomunculusAdditionalArmMultiFight(
      profile,
      catalog
    );
    const maxFightSlots = hasAdditionalArmMulti
      ? Math.max(2, meleeCandidates.length)
      : 2;
    if (regularFightUsedSlots.length >= maxFightSlots) {
      return {
        enabled: false,
        reason: "Fight ACTION complete (Primary + Off-Hand used).",
        isOffHand: true,
      };
    }
    return {
      enabled: true,
      reason: null,
      isOffHand: hasAdditionalArmMulti
        ? maxFightSlots > 1 && regularFightUsedSlots.length === maxFightSlots - 1
        : regularFightUsedSlots.length === 1,
    };
  };

  let addedAnyMeleeOption = false;
  const attackerHasApollyonsEmber = unitHasApollyonsEmber(profile, catalog);
  const attackerHasChampion = unitHasChampion(profile, catalog);

  for (const item of meleeCandidates) {
    const lowId = item.eqId.toLowerCase();
    const isShovel = lowId === "eq_shovel";
    const isMaridShovel = lowId === "eq_maridshovel";
    const baseParsed = parseWeaponKeywords(item.keywords);
    const meleeActionKey = `${mode}:melee:${item.slotKey}`;
    const slotAvail = checkMeleeSlotAvailability(
      isShovel ? "eq_shovel_used" : item.slotKey,
      isShovel,
      meleeActionKey
    );

    // A) Melee Swing (for melee weapons, Shovel, Marid Shovel [Trench Club], and dual-purpose `12"/Melee` weapons)
    if ((item.meleeCapable || isShovel || isMaridShovel) && metrics.meleeDice !== null) {
      addedAnyMeleeOption = true;
      let effectiveKws = isMaridShovel ? [] : [...item.keywords];
      // Flail/Scourge `Unwieldy`: loses `+1 DICE` when used Off-Hand!
      if (
        slotAvail.isOffHand &&
        (lowId === "eq_flail" || /unwieldy/i.test(item.rulesText))
      ) {
        effectiveKws = effectiveKws.filter(
          (k) => k.trim().toUpperCase() !== "+1 DICE"
        );
      }
      if (
        attackerHasApollyonsEmber &&
        !effectiveKws.some((k) => k.trim().toUpperCase() === "FIRE")
      ) {
        effectiveKws.push("FIRE");
      }
      for (const bgKw of collectBlackGrailExtraMeleeKeywords(
        profile,
        catalog,
        item.eqId
      )) {
        if (!effectiveKws.some((k) => k.trim().toUpperCase() === bgKw.toUpperCase())) {
          effectiveKws.push(bgKw);
        }
      }
      if (
        lowId === "eq_unarmed_nopenalty" &&
        sultanInnateMelee &&
        sultanInnateMelee.keywords.length > 0
      ) {
        for (const sKw of sultanInnateMelee.keywords) {
          if (!effectiveKws.some((k) => k.trim().toUpperCase() === sKw.toUpperCase())) {
            effectiveKws.push(sKw);
          }
        }
      }
      // Campaign Skill `Champion` (Rulebook p. 56): Melee Weapons without CLEAVE gain CLEAVE 2 (-1D on 2nd swing)
      const isTrueMeleeWeapon =
        item.category === "melee" &&
        !item.slotKey.endsWith("#innate") &&
        !lowId.startsWith("eq_unarmed");
      const alreadyHasCleave = effectiveKws.some((k) =>
        /^CLEAVE\b/i.test(k.trim())
      );
      const championGrantedCleave =
        attackerHasChampion && isTrueMeleeWeapon && !alreadyHasCleave;
      if (championGrantedCleave) {
        effectiveKws.push("CLEAVE 2");
      }
      const parsed = parseWeaponKeywords(effectiveKws);

      actions.push({
        actionKey: meleeActionKey,
        actionMode: mode,
        sourceId: item.eqId,
        slotKey: isShovel ? "eq_shovel_used" : item.slotKey,
        label: slotAvail.isOffHand
          ? `${item.name} [Off-Hand]`
          : baseParsed.hasPistol && item.category === "ranged"
          ? `${item.name} [Melee Club]`
          : item.name,
        shortLabel: item.name,
        category: "melee",
        isRangedAttack: false,
        isMeleeAttack: true,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: slotAvail.isOffHand,
        rangeInches: "melee",
        rangeDisplay: 'Melee (1")',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: effectiveKws,
        parsed,
        rulesText: item.rulesText,
        subAttackCount: parsed.cleaveCount,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        isHeadtaker: lowId === "eq_headtaker",
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isTortureInstrument: lowId === "eq_tortureinstrument",
        isMisericordia: lowId === "eq_misericordia",
        isAntiTankHammer: lowId === "eq_antitankhammer",
        isIronMaidenFlail: lowId === "eq_ironmaidenflail",
        isNaamahriteScourge: lowId === "eq_naamahritescourge",
        isVivisector: isVivisectorWeapon(lowId, item.name),
        isTenderiserMaul: isTenderiserMaulWeapon(lowId, item.name),
        isIronFists: lowId === "ab_ironfists",
        championGrantedCleave,
        enabled: slotAvail.enabled,
        disabledReason: slotAvail.reason,
      });
    }

    // B) Fix #6: `PISTOL` used in `Fight` or `Free Strike` makes a SINGLE RANGED ATTACK (`Ranged` stat, no `FEAR`)
    if (baseParsed.hasPistol && metrics.rangedDice !== null) {
      addedAnyMeleeOption = true;
      const withAmmo = getWeaponKeywordsWithBoundAmmo(item);
      const pistolParsed = parseWeaponKeywords(withAmmo.keywords);
      const pistolActionKey = `${mode}:pistol:${item.slotKey}`;
      const pistolAvail = checkMeleeSlotAvailability(
        item.slotKey,
        false,
        pistolActionKey
      );
      actions.push({
        actionKey: pistolActionKey,
        actionMode: mode,
        sourceId: item.eqId,
        slotKey: item.slotKey,
        label: pistolAvail.isOffHand
          ? `${item.name} [PISTOL Shot ≤1", Off-Hand]`
          : `${item.name} [PISTOL Shot ≤1"]`,
        shortLabel: `${item.name} (Pistol)`,
        category: "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: true,
        isGrenade: false,
        isOffHand: pistolAvail.isOffHand,
        rangeInches: ruleset.movement.meleeRangeInches,
        rangeDisplay: '≤1" Ranged (PISTOL)',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: withAmmo.keywords,
        parsed: { ...pistolParsed, automaticCount: 1, cleaveCount: 1 },
        rulesText: item.rulesText,
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isSilencedPistol: lowId === "eq_silencedpistol",
        enabled: pistolAvail.enabled,
        disabledReason: pistolAvail.reason,
      });
    }
  }

  // Unarmed Fallback when no melee weapons exist
  if (!addedAnyMeleeOption && metrics.meleeDice !== null) {
    const feebleInfo = unitHasFeebleFlailingInfo(profile, catalog);
    const unarmedKws = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? attackerHasApollyonsEmber
          ? ["FIRE"]
          : []
        : attackerHasApollyonsEmber
        ? ["-1 DICE", "FIRE"]
        : ["-1 DICE"]
      : attackerHasApollyonsEmber
      ? ["-1 DICE", "-1 INJURY DICE", "FIRE"]
      : ["-1 DICE", "-1 INJURY DICE"];
    for (const bgKw of collectBlackGrailExtraMeleeKeywords(
      profile,
      catalog,
      "unarmed"
    )) {
      if (!unarmedKws.some((k) => k.trim().toUpperCase() === bgKw.toUpperCase())) {
        unarmedKws.push(bgKw);
      }
    }
    const unarmedKey = `${mode}:unarmed`;
    const slotAvail = checkMeleeSlotAvailability("unarmed#0", false, unarmedKey);
    const unarmedLabel = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam (Unarmed)"
        : "Feeble Flailing (Unarmed, -1D)"
      : "Unarmed Strike (-1D / -1 InjD)";
    const unarmedShortLabel = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam"
        : "Feeble Flailing"
      : "Unarmed";
    const unarmedRules = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam: unarmed Melee Attack with no Feeble Flailing -1 DICE penalty."
        : "Feeble Flailing: unarmed Melee Attack (-1 DICE on Success Roll)."
      : "Unarmed Melee Attack (-1 DICE, -1 INJURY DICE).";
    if (!slotAvail.isOffHand) {
      actions.push({
        actionKey: unarmedKey,
        actionMode: mode,
        sourceId: "unarmed",
        slotKey: "unarmed#0",
        label: unarmedLabel,
        shortLabel: unarmedShortLabel,
        category: "unarmed",
        isRangedAttack: false,
        isMeleeAttack: true,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: "melee",
        rangeDisplay: 'Melee (1")',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: unarmedKws,
        parsed: parseWeaponKeywords(unarmedKws),
        rulesText: unarmedRules,
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        enabled: slotAvail.enabled,
        disabledReason: slotAvail.reason,
      });
    }
  }

  // Trample ACTION (Brazen Bull, Sultanate p. 16 & Amalgam, Black Grail p. 16):
  // Once per Activation, unarmed Melee Attack with IGNORE ARMOUR targeting a Down enemy within 1".
  if (
    !freeStrikeOnly &&
    unitHasTrampleAction(profile, catalog) &&
    metrics.meleeDice !== null
  ) {
    const trampleSlotKey = "ab_trampleaction#0";
    const hasDownEngagedEnemy = getEngagedOpposingUnits(
      state,
      ruleset,
      unitId
    ).some((e) => state.units[e.unitId]?.flags.includes("down"));
    let trampleEnabled = true;
    let trampleReason: string | null = null;

    if (!refereeOverride) {
      if (act && (act.reloadEndPending || act.dashFailedEndPending)) {
        trampleEnabled = false;
        trampleReason = "Activation has ended.";
      } else if (slothfulCapReached) {
        trampleEnabled = false;
        trampleReason = slothfulCapReason;
      } else if (usedSlots.has(trampleSlotKey)) {
        trampleEnabled = false;
        trampleReason = "Trample ACTION already taken this Activation.";
      } else if (!hasDownEngagedEnemy) {
        trampleEnabled = false;
        trampleReason = 'Requires a Down enemy within ≤1".';
      }
    }

    const trampleKeywords = ["IGNORE ARMOUR"];
    actions.push({
      actionKey: "fight:trample:ab_trampleaction#0",
      actionMode: "fight",
      sourceId: "ab_trampleaction",
      slotKey: trampleSlotKey,
      label: 'Trample ACTION (Down Enemy ≤1", IGNORE ARMOUR)',
      shortLabel: "Trample",
      category: "melee",
      isRangedAttack: false,
      isMeleeAttack: true,
      isPistolInMelee: false,
      isGrenade: false,
      isOffHand: false,
      rangeInches: "melee",
      rangeDisplay: 'Down Enemy ≤1"',
      requiresLoS: true,
      allowGroundPointTarget: false,
      rollKind: "2d6",
      keywords: trampleKeywords,
      parsed: parseWeaponKeywords(trampleKeywords),
      rulesText:
        'Once per Activation, make an unarmed Melee Attack with IGNORE ARMOUR targeting an enemy model within 1" that is Down.',
      subAttackCount: 1,
      focusedFireSameTargetOnly: false,
      automaticSpreadInches: null,
      maxTargetsCount: 1,
      isTrampleAction: true,
      enabled: trampleEnabled,
      disabledReason: trampleReason,
    });
  }

  // Torture ACTION (friendly non-DEMONIC within 1" — routed via ★ Actions, consumes Fight slot per Court p. 9)
  if (
    !freeStrikeOnly &&
    equipped.some((e) => e.eqId.toLowerCase() === "eq_tortureinstrument") &&
    metrics.meleeDice !== null
  ) {
    const friendlyTortureTargets = getFriendlyTortureTargets(
      state,
      ruleset,
      unitId
    );
    const tortureAlreadyTaken = Boolean(
      act &&
        (act.appliedTriggers.includes("special_action:torture") ||
          usedSlots.has("torture"))
    );
    const fightAlreadySpent = Boolean(act?.fightUsed);
    const lockedByNonAssaultShoot = Boolean(
      act?.shootUsed && !act.shootWasAssault
    );
    let tortureEnabled = true;
    let tortureReason: string | null = null;

    if (!refereeOverride) {
      if (act && (act.reloadEndPending || act.dashFailedEndPending)) {
        tortureEnabled = false;
        tortureReason = "Activation has ended.";
      } else if (tortureAlreadyTaken) {
        tortureEnabled = false;
        tortureReason = "Torture ACTION already taken this Activation.";
      } else if (fightAlreadySpent) {
        tortureEnabled = false;
        tortureReason =
          "Fight ACTION already taken this Activation (Torture replaces Fight).";
      } else if (lockedByNonAssaultShoot) {
        tortureEnabled = false;
        tortureReason =
          "Cannot take Torture ACTION after a non-ASSAULT Shoot ACTION (replaces Fight).";
      } else if (slothfulCapReached) {
        tortureEnabled = false;
        tortureReason = slothfulCapReason;
      } else if (friendlyTortureTargets.length === 0) {
        tortureEnabled = false;
        tortureReason = 'No live friendly non-DEMONIC model within ≤1".';
      }
    }

    actions.push({
      actionKey: "torture:eq_tortureinstrument",
      actionMode: "torture",
      sourceId: "eq_tortureinstrument",
      slotKey: "torture",
      label: 'Torture Instrument (Friendly non-DEMONIC ≤1" → +1 Sin & Down)',
      shortLabel: "Torture Instrument",
      category: "torture",
      isRangedAttack: false,
      isMeleeAttack: true,
      isPistolInMelee: false,
      isGrenade: false,
      isOffHand: false,
      rangeInches: "melee",
      rangeDisplay: 'Friendly ≤1"',
      requiresLoS: true,
      allowGroundPointTarget: false,
      rollKind: "2d6",
      keywords: [],
      parsed: parseWeaponKeywords([]),
      rulesText:
        'Target a friendly non-DEMONIC model within 1". On Success/Crit: place 1 SIN MARKER on attacker and target is taken Down (no Injury Roll).',
      subAttackCount: 1,
      focusedFireSameTargetOnly: false,
      automaticSpreadInches: null,
      maxTargetsCount: 1,
      isTortureInstrument: true,
      enabled: tortureEnabled,
      disabledReason: tortureReason,
    });
  }

  // -------------------------------------------------------------------------
  // 3. OFFENSIVE & SELF-BUFF COMBAT GOETIC SPELLS (`Cast Spell`)
  // -------------------------------------------------------------------------
  if (!freeStrikeOnly) {
    const tokens = collectUnitTraitTokens(
      profile,
      catalog,
      factionId ?? undefined
    );
    const hasPower = (id: string, nameNorm: string): boolean => {
      if (tokens.ids.has(id) || tokens.names.has(nameNorm)) return true;
      const abAlias = `ab_${id.replace(/^up_(?:goetic_)?/, "")}`;
      return tokens.ids.has(abAlias);
    };

    const hasShroud = unitHasShroudOfBalak(profile, catalog);
    const checkSpellEnabled = (
      spellId: string,
      sinNeeded: number,
      needsRangedStat = false,
      candidateActionKey?: string
    ): { enabled: boolean; reason: string | null } => {
      if (needsRangedStat && metrics.rangedDice === null) {
        return {
          enabled: false,
          reason: "Caster has no Ranged characteristic.",
        };
      }
      if (needsRangedStat && isEngaged && !refereeOverride) {
        return {
          enabled: false,
          reason: 'Cannot make a Ranged Spell Attack while engaged within 1".',
        };
      }
      if (
        !refereeOverride &&
        act &&
        (!candidateActionKey || opts?.activeSequenceActionKey !== candidateActionKey)
      ) {
        if (slothfulCapReached) {
          return {
            enabled: false,
            reason: slothfulCapReason,
          };
        }
        const castCheck = canCastDistinctSpell(
          act.spellsCastIds,
          spellId,
          hasShroud,
          refereeOverride
        );
        if (!castCheck.allowed) {
          return {
            enabled: false,
            reason:
              castCheck.lockReason ??
              "This spell was already cast this Activation.",
          };
        }
      }
      const sinPlan = planDefaultSinDeductions(
        state,
        ruleset,
        profile.side,
        unitId,
        sinNeeded
      );
      if (!sinPlan.canAfford) {
        return {
          enabled: false,
          reason: `Requires ${sinNeeded} SIN MARKER(S) (${sinPlan.totalAvailable} available).`,
        };
      }
      return { enabled: true, reason: null };
    };

    // Burning Inferno (1, 2, or 3 Sin)
    if (hasPower("up_goetic_burninginferno", "burning inferno")) {
      for (const tier of [1, 2, 3] as const) {
        const kws =
          tier === 1
            ? ['BLAST 1"', "FIRE", "SCATTER"]
            : tier === 2
            ? ["ARMOUR PIERCING", 'BLAST 2"', "FIRE", "SCATTER"]
            : ["ARMOUR PIERCING", 'BLAST 3"', "FIRE", "SCATTER"];
        const avail = checkSpellEnabled("up_goetic_burninginferno", tier, true);
        actions.push({
          actionKey: `spell:up_goetic_burninginferno:${tier}`,
          actionMode: "spell",
          sourceId: "up_goetic_burninginferno",
          slotKey: `up_goetic_burninginferno:${tier}`,
          label: `Burning Inferno (${tier} Sin — BLAST ${tier}")`,
          shortLabel: `Burning Inferno (${tier} Sin)`,
          category: "spell",
          isRangedAttack: true,
          isMeleeAttack: false,
          isPistolInMelee: false,
          isGrenade: false,
          isOffHand: false,
          rangeInches: 36,
          rangeDisplay: '36"',
          requiresLoS: true,
          allowGroundPointTarget: true,
          rollKind: "2d6",
          keywords: kws,
          parsed: parseWeaponKeywords(kws),
          rulesText:
            tier === 3
              ? '36" Ranged Spell (ARMOUR PIERCING, BLAST 3", FIRE, SCATTER; IGNORE ARMOUR on directly hit target or model whose base the target point scatters onto).'
              : `36" Ranged Spell (${kws.join(", ")}).`,
          subAttackCount: 1,
          focusedFireSameTargetOnly: false,
          automaticSpreadInches: null,
          maxTargetsCount: 1,
          sinCostFixed: tier,
          sinCostMin: 1,
          sinCostMax: 3,
          isBurningInferno: true,
          enabled: avail.enabled,
          disabledReason: avail.reason,
        });
      }
    }

    // Raining Blood (1-3 Sin, 18", No LoS, No Roll)
    if (hasPower("up_rainingblood", "raining blood")) {
      for (const tier of [1, 2, 3] as const) {
        const avail = checkSpellEnabled("up_rainingblood", tier, false);
        actions.push({
          actionKey: `spell:up_rainingblood:${tier}`,
          actionMode: "spell",
          sourceId: "up_rainingblood",
          slotKey: `up_rainingblood:${tier}`,
          label: `Raining Blood (${tier} Sin — ${tier} Target${tier > 1 ? "s" : ""} ≤18", No LoS)`,
          shortLabel: `Raining Blood (${tier} Sin)`,
          category: "spell",
          isRangedAttack: false,
          isMeleeAttack: false,
          isPistolInMelee: false,
          isGrenade: false,
          isOffHand: false,
          rangeInches: 18,
          rangeDisplay: '18" (No LoS)',
          requiresLoS: false,
          allowGroundPointTarget: false,
          rollKind: "no_roll",
          keywords: [],
          parsed: parseWeaponKeywords([]),
          rulesText: `Target up to ${tier} enemy model(s) within 18" (no LoS required): place 1 BLOOD MARKER on each.`,
          subAttackCount: 1,
          focusedFireSameTargetOnly: false,
          automaticSpreadInches: null,
          maxTargetsCount: tier,
          sinCostFixed: tier,
          sinCostMin: 1,
          sinCostMax: 3,
          isRainingBlood: true,
          enabled: avail.enabled,
          disabledReason: avail.reason,
        });
      }
    }

    // Dispassionate Gaze (1 Sin, 12", LoS, No Roll: 1 Blood, or 2 if target already Activated)
    if (hasPower("up_dispassionategaze", "dispassionate gaze")) {
      const avail = checkSpellEnabled("up_dispassionategaze", 1, false);
      actions.push({
        actionKey: "spell:up_dispassionategaze:1",
        actionMode: "spell",
        sourceId: "up_dispassionategaze",
        slotKey: "up_dispassionategaze:1",
        label: 'Dispassionate Gaze (1 Sin — 12" LoS, 1–2 Blood)',
        shortLabel: "Dispassionate Gaze",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 12,
        rangeDisplay: '12" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Target 1 enemy model within 12" and LoS: place 1 BLOOD MARKER (or 2 if target has already Activated this Turn).',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 1,
        isDispassionateGaze: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }

    // Charm of Acedia (1 Sin self-buff: next Success Roll this Activation is auto-Success)
    if (hasPower("up_goetic_sloth_charmofacedia", "charm of acedia")) {
      const avail = checkSpellEnabled(
        "up_goetic_sloth_charmofacedia",
        1,
        false
      );
      actions.push({
        actionKey: "spell:up_goetic_sloth_charmofacedia:1",
        actionMode: "spell",
        sourceId: "up_goetic_sloth_charmofacedia",
        slotKey: "up_goetic_sloth_charmofacedia:1",
        label: "Charm of Acedia (1 Sin — Next Roll Auto-Success)",
        shortLabel: "Charm of Acedia",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 0,
        rangeDisplay: "Self",
        requiresLoS: false,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          "Next Success Roll or Risky Success Roll made for this spellcaster this Activation is automatically a Success.",
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 0,
        sinCostFixed: 1,
        isCharmOfAcedia: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }

    // Light of Samael (2 Sin, 24" LoS, No Roll -> direct Injury Roll + D6" straight-line push if <=40mm)
    if (hasPower("up_goetic_pride_lightofsamael", "light of samael")) {
      const avail = checkSpellEnabled("up_goetic_pride_lightofsamael", 2, false);
      actions.push({
        actionKey: "spell:up_goetic_pride_lightofsamael:2",
        actionMode: "spell",
        sourceId: "up_goetic_pride_lightofsamael",
        slotKey: "up_goetic_pride_lightofsamael:2",
        label: 'Light of Samael (2 Sin — 24" LoS Injury + D6" Push)',
        shortLabel: "Light of Samael",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 24,
        rangeDisplay: '24" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Pick an enemy within 24" in LoS: roll an Injury Roll; if not OoA and <=40mm base, push D6" directly away.',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 2,
        isLightOfSamael: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }
    // Goetic Warlock `Necrotic Gaze` (Cost 0, 24" LoS Ranged Attack, friend or foe, usable while engaged without randomisation, doubles Blood max 6 or +1 if 0)
    if (hasPower("up_necroticgaze", "necrotic gaze")) {
      const avail = checkSpellEnabled("up_necroticgaze", 0, false);
      const rangedMissing = metrics.rangedDice === null;
      actions.push({
        actionKey: "spell:up_necroticgaze:0",
        actionMode: "spell",
        sourceId: "up_necroticgaze",
        slotKey: "up_necroticgaze:0",
        label: 'Necrotic Gaze (0 Cost — 24" LoS, Double Blood)',
        shortLabel: "Necrotic Gaze",
        category: "spell",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 24,
        rangeDisplay: '24" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Cost 0 Cast Spell ACTION: 24" Ranged Attack targeting any model (friend or foe), usable while engaged without randomisation. On Hit, skip Injury Roll and double target BLOOD MARKERS (max 6), or place 1 if at 0.',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 0,
        isNecroticGaze: true,
        enabled: rangedMissing ? false : avail.enabled,
        disabledReason: rangedMissing
          ? "Caster has no Ranged characteristic."
          : avail.reason,
      });
    }
  }

  return actions;
}

/* ============================================================================
 * Defender Armour Split (Fix #9: Non-IMPERVIOUS Profile/Gear vs IMPERVIOUS)
 * ========================================================================== */

export interface DefenderArmourSplit {
  nonImperviousArmourMod: number;
  imperviousArmourMod: number;
  totalArmourBeforeIgnore: number;
  labels: string[];
}

/**
 * Returns `false` when a unit cannot be moved against its will by forced-move
 * effects (e.g. Pride `Cloak of the Morningstar` or Witchburner `Dignified Conduct`).
 */
export function canUnitBeForcedMoved(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const hasCloak = (profile.loadout?.equipment ?? []).some(
    (e) =>
      e.id.trim().toLowerCase() === "eq_cloakofthemorningstar" ||
      e.name.trim().toLowerCase() === "cloak of the morningstar"
  );
  if (hasCloak) return false;
  if (unitHasDignifiedConduct(profile, catalog)) return false;
  return true;
}

export function resolveDefenderArmourSplit(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  opts?: { ignoreShieldInjuryModifiers?: boolean }
): DefenderArmourSplit {
  const { catalog } = ruleset;
  const factionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    targetProfile
  );
  const catModel = resolveCatalogModel(catalog, targetProfile.modelId);
  const isSaint = isDesecratedSaintProfile(catalog, targetProfile);

  const mergedArm = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));

  const innateEquipIds = new Set(
    (catModel?.innateEquipment ?? []).map((id) => id.toLowerCase())
  );
  const activeEquipIds = new Set<string>(innateEquipIds);
  for (const ref of targetProfile.loadout?.equipment ?? []) {
    activeEquipIds.add(ref.id.trim().toLowerCase());
  }

  // Start from printed profile armour (e.g. Desecrated Saint -3, Pit Locust -2, Hell Knight -2)
  // and subtract any innate equipment armour piece so innate gear isn't double-counted.
  let intrinsicProfileArmour =
    catModel?.armour ?? targetProfile.stats?.armour ?? targetProfile.armour ?? 0;
  if (
    isSaint &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust"
  ) {
    intrinsicProfileArmour = -2;
  }
  for (const innId of innateEquipIds) {
    const innEq = catalog.equipment[innId];
    if (!innEq) continue;
    const innCat = innEq.category.toLowerCase();
    if (innCat !== "armour" && innCat !== "shield") continue;
    const m = (innEq.keywords ?? [])
      .join(" ")
      .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (val < 0) {
        intrinsicProfileArmour = Math.min(0, intrinsicProfileArmour - val);
      }
    }
  }
  if (isSaint && activeEquipIds.has("eq_cloakofthemorningstar")) {
    intrinsicProfileArmour = 0;
  }

  // Profile-only intrinsic armour (Desecrated Saint -3, Pit Locust -2) is non-IMPERVIOUS unless unit itself has IMPERVIOUS keyword
  const unitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    factionId,
    targetProfile
  );
  const unitInnateImpervious = unitKws.has("IMPERVIOUS");

  let nonImperviousArmourMod = unitInnateImpervious
    ? 0
    : Math.min(0, intrinsicProfileArmour);
  let imperviousArmourMod = unitInnateImpervious
    ? Math.min(0, intrinsicProfileArmour)
    : 0;
  const labels: string[] = [];

  if (intrinsicProfileArmour < 0) {
    labels.push(
      unitInnateImpervious
        ? `Innate Armour (${intrinsicProfileArmour}, IMPERVIOUS)`
        : `Profile Armour (${intrinsicProfileArmour})`
    );
  }

  for (const lowId of activeEquipIds) {
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      targetProfile,
      lowId,
      armById.get(lowId)
    );
    if (!res) continue;
    const cat = res.eq.category.toLowerCase();
    if (cat !== "armour" && cat !== "shield") continue;
    if (opts?.ignoreShieldInjuryModifiers && cat === "shield") {
      labels.push(`${res.eq.name} (Bypassed by Shotel)`);
      continue;
    }
    const m = res.keywords
      .join(" ")
      .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
    const val = m ? Number.parseInt(m[1], 10) : 0;
    if (val >= 0) continue;
    const isImp = res.keywords.includes("IMPERVIOUS");
    if (isImp) {
      imperviousArmourMod += val;
      labels.push(`${res.eq.name} (${val}, IMPERVIOUS)`);
    } else {
      nonImperviousArmourMod += val;
      labels.push(`${res.eq.name} (${val})`);
    }
  }

  // Reconcile exported campaign armour overrides/injuries cleanly with non-IMPERVIOUS / IMPERVIOUS split
  // Compare against raw (uncapped) computed armour so excess/double-counted innate armour never stays inflated at -3
  if (
    !opts?.ignoreShieldInjuryModifiers &&
    targetProfile.stats &&
    typeof targetProfile.stats.armour === "number" &&
    Number.isFinite(targetProfile.stats.armour)
  ) {
    const exportedArmour = Math.max(
      ruleset.dice.armourCap,
      Math.round(targetProfile.stats.armour)
    );
    const computedRaw = nonImperviousArmourMod + imperviousArmourMod;
    const delta = exportedArmour - computedRaw;
    if (delta < 0) {
      nonImperviousArmourMod += delta;
      labels.push(`Campaign Armour Bonus (${delta})`);
    } else if (delta > 0) {
      let remaining = delta;
      if (nonImperviousArmourMod < 0) {
        const reduceNonImp = Math.min(remaining, -nonImperviousArmourMod);
        nonImperviousArmourMod += reduceNonImp;
        remaining -= reduceNonImp;
      }
      if (remaining > 0 && imperviousArmourMod < 0) {
        const reduceImp = Math.min(remaining, -imperviousArmourMod);
        imperviousArmourMod += reduceImp;
        remaining -= reduceImp;
      }
      labels.push(`Campaign Armour Penalty (+${delta})`);
    }
  }

  return {
    nonImperviousArmourMod,
    imperviousArmourMod,
    totalArmourBeforeIgnore: nonImperviousArmourMod + imperviousArmourMod,
    labels,
  };
}

export function unitHasStandfastArmour(tokens: {
  ids: ReadonlySet<string>;
  names: ReadonlySet<string>;
}): boolean {
  return (
    tokens.ids.has("eq_machinearmour") ||
    tokens.ids.has("eq_highlandmachinearmour") ||
    tokens.ids.has("eq_ducalwingedarmour") ||
    tokens.ids.has("eq_tankpalanquin") ||
    tokens.names.has("machine armour") ||
    tokens.names.has("machine armor") ||
    tokens.names.has("ducal winged armour") ||
    tokens.names.has("ducal winged armor") ||
    tokens.names.has("tank palanquin")
  );
}

export function unitHasSaintsReliquary(
  profile: UnitProfile | undefined | null
): boolean {
  if (!profile) return false;
  return (profile.loadout?.equipment ?? []).some((e) => {
    const low = e.id.trim().toLowerCase();
    const nm = e.name.trim();
    return (
      low === "eq_saintsreliquary" ||
      low === "eq_saintlyrelic" ||
      /^saint'?s\s+reliquary$/i.test(nm) ||
      /^saintly\s+relic$/i.test(nm)
    );
  });
}

function unitIgnoresOffHandPenalty(
  attackerKws: ReadonlySet<string>,
  attackerProfile: UnitProfile
): boolean {
  if (
    attackerKws.has("IGNORE OFF-HAND") ||
    attackerKws.has("IGNORE OFF-HAND WEAPON") ||
    attackerKws.has("IGNORES OFF-HAND") ||
    attackerKws.has("IGNORES OFF-HAND WEAPON")
  ) {
    return true;
  }
  for (const kwRef of attackerProfile.loadout?.keywords ?? []) {
    const idLow = kwRef.id.trim().toLowerCase();
    const nmUp = kwRef.name.trim().toUpperCase();
    if (
      idLow === "kw_ignoremodifieroff-hand_weapon" ||
      /^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(nmUp)
    ) {
      return true;
    }
  }
  for (const abRef of attackerProfile.loadout?.abilities ?? []) {
    if (/^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(abRef.name.trim().toUpperCase())) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * Tactical Combat Preview & Exact Closed-Form Odds Builder
 * ========================================================================== */

export interface PerTargetInjuryModifiers {
  spendTargetBlood?: number;
  spendTargetBlessings?: number;
  useBloodbath?: boolean;
  manualInjuryDiceMod?: number;
  manualFlatInjuryMod?: number;
}

export interface CombatAttackToggles {
  /** Attacker markers & spells */
  attackerBlessingSpent?: number;
  attackerBloodSpentByOpponent?: number;
  manualActionDiceMod?: number;
  useBlackHeart?: boolean; // 1 Sin -> +1 DICE
  useCharmOfAcedia?: boolean; // auto-Success if active on activation
  useTaediumRisky?: boolean; // +0 DICE, +2/+1 Sin + RISKY (Sloth DEMONIC only; disabled out of activation & on roll-less spells)
  useBloodMagic?: boolean; // 1 Sin -> +1 INJURY DICE on all hits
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
  spendTargetBlood?: number; // Alias for extraBloodDiceSpent
  targetBlessingSpent?: number;
  spendTargetBlessings?: number; // Alias for targetBlessingSpent
  manualInjuryDiceMod?: number;
  manualInjuryFlatMod?: number;
  manualFlatInjuryMod?: number; // Alias for manualInjuryFlatMod
  /** Per-target injury modifiers keyed by target `unitId` (supports multi-target BLAST / splash). */
  perTargetModifiers?: Readonly<Record<string, PerTargetInjuryModifiers>>;
  serpentMoonSinSpent?: 0 | 2 | 4 | 6;
  oracleBeastCloakPreview?: boolean;
  naamahriteOpponentIgnoreArmour?: boolean;
  /** sequential multi-attack tracking */
  previousTargetId?: string | null;
  lockedSameTargetId?: string | null;
}

export interface TargetDefenseProfile {
  unitId: string;
  isDemonic: boolean;
  isGolem: boolean;
  hasToughKeyword: boolean;
  hasUnspentTough: boolean;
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
  maxExtraBloodDice: number;
  serpentMoonMaxSin: 0 | 2 | 4 | 6;
  oracleBeastCloakAvailable: boolean;
  perversionAvailable: boolean;
  meltArmourActive?: boolean;
  infernalStrikeDeadly?: boolean;
  infernalBombDuckApplied?: boolean;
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
  bloodMagicAvailable: boolean;
  mortalSufferingAvailable: boolean;
  mortalSufferingRecipients: { unitId: string; code: string; name: string }[];
  divingChargeBonusActive: boolean;
  targetLedgeDrop: LedgeDropProximity | null;
  blastPreview: ResolvedBlastOutcome | null;
  targetDefense: TargetDefenseProfile | null;
  odds: CombinedAttackOddsResult | null;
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
}): TargetDefenseProfile {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerFactionId,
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

  const apCount =
    action.parsed.armourPiercingCount + courtOtherMeleeInjury.extraArmourPiercing;

  // Fix #8: 3-Sin Burning Inferno applies IGNORE ARMOUR ONLY on direct hit target or scatter-base hit!
  const burningInferno3Ignore = Boolean(
    action.isBurningInferno &&
      action.sinCostFixed === 3 &&
      isPrimaryDirectOrScatterBaseTarget
  );

  const ignoreArmourNormal = Boolean(
    action.parsed.hasIgnoreArmour ||
      (action.isBowOfLethe && bowMode === "ignore_armour") ||
      (action.isMisericordia && targetIsDown) ||
      (action.isIronMaidenFlail && toggles.ironMaidenCrushedInside) ||
      (action.isNaamahriteScourge && toggles.naamahriteOpponentIgnoreArmour) ||
      burningInferno3Ignore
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

  // Blessing of the Serpent Moon (Sorcerer defender: 2/4/6 Sin -> -1/-2/-3 INJURY MODIFIER)
  let serpentMoonMaxSin: 0 | 2 | 4 | 6 = 0;
  if (
    targetTokens.ids.has("up_blessingoftheserpentmoon") ||
    targetTokens.names.has("blessing of the serpent moon")
  ) {
    const sinPool = planDefaultSinDeductions(
      state,
      ruleset,
      targetProfile.side,
      targetProfile.id,
      1
    ).totalAvailable;
    if (sinPool >= 6) serpentMoonMaxSin = 6;
    else if (sinPool >= 4) serpentMoonMaxSin = 4;
    else if (sinPool >= 2) serpentMoonMaxSin = 2;
  }
  const actualSerpentSin = Math.min(
    serpentMoonMaxSin,
    toggles.serpentMoonSinSpent ?? 0
  );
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

  const netInjuryOnNormal = computeNetInjuryModifier({
    rulesetDice: ruleset.dice,
    nonImperviousArmourMod: effectiveNonImperviousArmourMod,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    ignoreArmour: ignoreArmourNormal,
    armourPiercingCount: apCount,
    weaponFlatMod: weaponFlatMod + mercInjury.normalFlatMod,
    defenderReactionFlatMod,
    manualFlatMod: toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0,
  });

  const netInjuryOnCrit = computeNetInjuryModifier({
    rulesetDice: ruleset.dice,
    nonImperviousArmourMod: effectiveNonImperviousArmourMod,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    ignoreArmour: ignoreArmourOnCrit,
    armourPiercingCount: apCount,
    weaponFlatMod: weaponFlatMod + mercInjury.critFlatMod,
    defenderReactionFlatMod,
    manualFlatMod: toggles.manualInjuryFlatMod ?? toggles.manualFlatInjuryMod ?? 0,
  });

  const attackerKwsForConcentrated = resolveEffectiveUnitKeywords(
    state,
    catalog,
    attackerFactionId,
    attackerProfile
  );
  const partnerId =
    state.activeActivation?.unitId === attackerProfile.id
      ? state.activeActivation.fireteamPartnerId ?? null
      : null;
  const partnerHitEarlier = Boolean(
    partnerId &&
      (state.activeActivation?.jointHitTargetIds ?? []).includes(
        `${partnerId}:${targetProfile.id}`
      )
  );
  const concentratedAttackDiscount =
    !targetIsDown &&
    partnerHitEarlier &&
    attackerKwsForConcentrated.has("FIRETEAM") &&
    !attackerKwsForConcentrated.has("MERCENARY") &&
    (attackerKwsForConcentrated.has("NEW ANTIOCH") ||
      factionInheritsFrom(catalog, attackerFactionId, "fc_newantioch"))
      ? 3
      : 0;
  const martyrdomDiscount = targetHasMartyrdomPills ? 1 : 0;
  const plagueAlmonerDiscount = getBlackGrailBloodbathDiscount(
    attackerProfile,
    catalog
  );
  const bloodbathCostDiscount =
    concentratedAttackDiscount + martyrdomDiscount + plagueAlmonerDiscount;
  const bbCost = getBloodbathMarkerCost(targetIsDown, bloodbathCostDiscount);
  const markerPool = getTargetInjuryMarkerPool(
    targetProfile,
    targetState,
    catalog,
    bbCost,
    Boolean(toggles.useBloodbath)
  );
  const bloodbathAvailable = markerPool.bloodbathAvailable;
  const maxExtraBloodDice = markerPool.maxExtraDice;

  // Oracle Beast Cloak (3 Sin, once per Turn)
  const hasOracleCloak =
    targetTokens.ids.has("up_oraclebeastcloak") ||
    targetTokens.ids.has("ab_oraclebeastcloak") ||
    targetTokens.names.has("oracle beast cloak");
  const oracleSinPlan = hasOracleCloak
    ? planDefaultSinDeductions(
        state,
        ruleset,
        targetProfile.side,
        targetProfile.id,
        3
      )
    : null;
  const oracleBeastCloakAvailable = Boolean(
    hasOracleCloak &&
      targetState.oracleCloakUsedTurn !== state.turn &&
      oracleSinPlan?.canAfford
  );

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
    maxExtraBloodDice,
    serpentMoonMaxSin,
    oracleBeastCloakAvailable,
    perversionAvailable,
    meltArmourActive: naInjury.meltArmourActive,
    infernalStrikeDeadly: hereticInjury.infernalStrikeDeadly,
    infernalBombDuckApplied: hereticInjury.infernalBombDuckApplied,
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

/**
 * Resolves the effective `Tenderiser Maul` `Mulch` mode for preview & execution:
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
  const lockedState = getLockedTenderiserMaulState(input.state, input.attackerId);
  if (lockedState.lockedMode) {
    return {
      mode: lockedState.lockedMode,
      locked: true,
      lockedMode: lockedState.lockedMode,
      attackedTargetIds: lockedState.attackedTargetIds,
    };
  }
  if ((input.subAttackIndex ?? 1) >= 2) {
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

export function buildCombatPreviewContext(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  targetUnitId?: string | null;
  targetPoint?: { x: number; y: number; z: number } | null;
  toggles?: CombatAttackToggles;
  subAttackIndex?: number;
}): CombatPreviewContext | null {
  const { state, ruleset, attackerId, action } = input;
  const rawToggles = input.toggles ?? {};
  const effectiveMaul = action.isTenderiserMaul
    ? resolveEffectiveTenderiserMaulMode({
        state,
        attackerId,
        requestedMode: rawToggles.tenderiserMaulMode,
        subAttackIndex: input.subAttackIndex,
      })
    : null;
  const toggles: CombatAttackToggles = effectiveMaul
    ? { ...rawToggles, tenderiserMaulMode: effectiveMaul.mode }
    : rawToggles;
  const attackerProfile = findUnitProfile(state, attackerId);
  const attackerState = state.units[attackerId];
  if (!attackerProfile || !attackerState) return null;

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

    if (action.parsed.actionDiceMod !== 0) {
      actionModifiers.push({
        label: `Weapon (${action.shortLabel})`,
        value: action.parsed.actionDiceMod,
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
    previewEffectiveIgnoreLongRange = effectiveIgnoreLongRange;

    if (action.isRangedAttack) {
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
        state.activeActivation.movementSlot === "charge";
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
        state.activeActivation.movementSlot === "charge"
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
    for (const term of evaluateCourtOtherSinsAttackActionModifiers({
      state,
      ruleset,
      attackerProfile,
      attackerState,
      targetProfile: targetUnit?.profile ?? null,
      targetState: targetUnit?.state ?? null,
      isRangedAttack: action.isRangedAttack,
      isMeleeAttack: action.isMeleeAttack,
      isTorture: action.actionMode === "torture",
    })) {
      actionModifiers.push(term);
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
    }

    // Campaign Skill `Champion` (Rulebook p. 56): -1 DICE on 2nd Melee Attack with a weapon that gained CLEAVE 2
    if (
      action.isMeleeAttack &&
      action.championGrantedCleave &&
      (input.subAttackIndex ?? 1) >= 2
    ) {
      actionModifiers.push({ label: "Champion (2nd CLEAVE)", value: -1 });
    }

    // Milestone 5I: Mercenaries Attack Action Modifiers (Observer Temporal Fugue -1D, Communicant Anti-Tank Hunter Iron Fists 2nd CLEAVE swing -1D)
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
      subAttackIndex: input.subAttackIndex ?? 1,
      ignoresOffHand: attackerIgnoresOffHand,
    })) {
      actionModifiers.push(term);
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
    const atkSpendableMax = getOpponentSpendableSuccessRollMax(
      attackerProfile,
      attackerState,
      catalog
    );
    const oppSideForOverindulgence: Side =
      attackerProfile.side === "south" ? "north" : "south";
    const oppHasOverindulgence = sideHasOverindulgence(
      state,
      catalog,
      oppSideForOverindulgence
    );
    const atkBloodSpent = immuneToBloodPenalty
      ? 0
      : clampOverindulgenceEnemyBloodSpend(
          toggles.attackerBloodSpentByOpponent ?? 0,
          atkSpendableMax,
          oppHasOverindulgence
        );
    if (atkBloodSpent > 0) {
      actionModifiers.push({
        label: `Blood Spent on Attacker (${atkBloodSpent})`,
        value: -atkBloodSpent,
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
      actionModifiers.push({ label: "Black Heart (1 Sin)", value: 1 });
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

  const isRisky =
    effectiveRollKind === "2d6" &&
    (action.parsed.hasRisky ||
      autocannonFullAutoOn ||
      sideShaken ||
      hasSevereNerveDamage ||
      inMaddeningBuzzing ||
      inDreadHarmony ||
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

  const hasBlackHeart =
    attackerTokens.ids.has("up_goetic_greed_blackheart") ||
    attackerTokens.names.has("black heart");
  const blackHeartAvailable =
    effectiveRollKind === "2d6" && hasBlackHeart && sinAvailAfterBase >= 1;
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

  const hasBloodMagic =
    attackerTokens.ids.has("up_bloodmagic") ||
    attackerTokens.ids.has("ab_bloodmagic") ||
    attackerTokens.names.has("blood magic");
  const bloodMagicCastAllowed =
    !activeActForAttacker ||
    canCastDistinctSpell(
      activeActForAttacker.spellsCastIds,
      "up_bloodmagic",
      unitHasShroudOfBalak(attackerProfile, catalog),
      activeActForAttacker.refereeOverride
    ).allowed;
  const sinAvailBeforeInjury =
    sinAvailAfterBase -
    (effectiveBlackHeart ? 1 : 0) +
    pendingTaediumSinCredit;
  const bloodMagicAvailable =
    action.actionMode !== "torture" &&
    !action.isRainingBlood &&
    !action.isDispassionateGaze &&
    hasBloodMagic &&
    bloodMagicCastAllowed &&
    sinAvailBeforeInjury >= 1;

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
    effectiveBlastRadiusInches > 0 && (targetUnit || targetPoint)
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
    const remBlood = oddsPool.maxExtraDice;
    const attackerHasOverindulgenceForOdds =
      oddsTargetUnit.profile.side !== attackerProfile.side &&
      sideHasOverindulgence(state, catalog, attackerProfile.side);
    const extraBlood =
      attackerHasOverindulgenceForOdds && (useBb || effExtraBloodReq >= 1)
        ? remBlood
        : Math.max(0, Math.min(remBlood, Math.round(effExtraBloodReq)));
    const blessSpent = Math.max(
      0,
      Math.min(curBless, Math.round(effTargetBlessReq))
    );

    const keepCount = getInjuryKeepCount({
      isBloodbath: useBb,
      isDeadly: Boolean(
        action.parsed.hasDeadly || targetDefense.infernalStrikeDeadly
      ),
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
      forceTakenDown: action.actionMode === "torture",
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
    if (!useBb && targetDefense.bloodbathAvailable && !action.isTormentorChain && action.actionMode !== "torture" && action.rollKind !== "no_roll") {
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
          isDeadly: action.parsed.hasDeadly,
          isTortureInstrument: Boolean(action.isTortureInstrument),
        }),
        injuryDiceMod:
          targetDefense.baseInjuryDiceMod + bbExtra - blessSpent,
        isBloodbath: true,
      };
    }

    odds = computeCombinedAttackOddsForDefense(
      {
        action: {
          rulesetDice: ruleset.dice,
          diceMod: totalActionDiceMod,
          critTargetOverride: critThreshold,
          autoSuccess: effectiveRollKind !== "2d6",
          canCrit: effectiveRollKind === "2d6",
          hasFumble: action.parsed.hasFumble,
          isRisky,
          shootingIntoMelee: legality.shootingIntoMelee.applies,
        },
        injuryOnNormalHit: baseInjOdds,
        critBonusInjuryDice: targetDefense.critBonusInjuryDice,
        critNetFlatModOverride: targetDefense.netInjuryOnCrit.netFlatMod,
        bloodbathInjuryOnNormalHit: bbComparisonSpec,
      },
      Boolean(targetDefense.meltArmourActive),
      unitHasSupremePontiffsCrucifix(attackerProfile, catalog),
      targetDefense.hasUnusedMementoMori
    );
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

  const targetLedgeDrop: LedgeDropProximity | null =
    targetUnit && !targetUnit.state.flags.includes("down")
      ? detectLedgeDropOffProximity({
          unitPos: {
            x: targetUnit.state.x,
            y: targetUnit.state.y,
            z: targetUnit.state.z,
            rot: targetUnit.state.rot,
          },
          base: targetUnit.profile.base,
          effHeight: getEffectiveSilhouetteHeight(
            targetUnit.profile,
            targetUnit.state,
            ruleset.statusFlags
          ),
          terrain: state.terrain,
          movementRules: ruleset.movement,
          blockers: allUnits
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
            })),
          board: state.board,
        })
      : null;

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
    bloodMagicAvailable,
    mortalSufferingAvailable,
    mortalSufferingRecipients,
    divingChargeBonusActive,
    targetLedgeDrop,
    blastPreview,
    targetDefense,
    odds,
    effectiveIgnoreLongRange: previewEffectiveIgnoreLongRange,
  };

  basePreview.affectedTargets = buildAffectedTargetInjuryPreviews({
    state,
    ruleset,
    preview: basePreview,
    perTargetModifiers: toggles.perTargetModifiers,
    toggles,
    oracleBeastCloakUsed: Boolean(toggles.oracleBeastCloakPreview),
  });

  return basePreview;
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
  blessingMarkers: number;
  defense: TargetDefenseProfile;
  clampedModifiers: Required<PerTargetInjuryModifiers>;
  conditionalInjuryOdds: InjuryOddsResult;
  combinedOdds: CombinedAttackOddsResult;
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
    const maxExtraBlood = slotPool.maxExtraDice;
    const attackerHasOverindulgenceForSlot =
      slot.profile.side !== attackerProfile.side &&
      sideHasOverindulgence(state, catalog, attackerProfile.side);
    const spendTargetBlood =
      attackerHasOverindulgenceForSlot && (useBloodbath || reqSpendBlood >= 1)
        ? maxExtraBlood
        : clampModInt(reqSpendBlood, 0, maxExtraBlood);
    const spendTargetBlessings = clampModInt(
      reqSpendBless,
      0,
      curBless
    );

    const keepCount = getInjuryKeepCount({
      isBloodbath: useBloodbath,
      isDeadly: Boolean(
        action.parsed.hasDeadly || defense.infernalStrikeDeadly
      ),
      isTortureInstrument: Boolean(action.isTortureInstrument),
    });

    const baseInjOddsInput: InjuryOddsInput = {
      rulesetDice: ruleset.dice,
      keepCount,
      injuryDiceMod:
        defense.baseInjuryDiceMod + spendTargetBlood - spendTargetBlessings,
      netFlatMod: defense.netInjuryOnNormal.netFlatMod,
      isBloodbath: useBloodbath,
      forceMinorHit: Boolean(action.isTormentorChain),
      forceTakenDown: false,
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
      action.rollKind !== "no_roll"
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
          isDeadly: action.parsed.hasDeadly,
          isTortureInstrument: Boolean(action.isTortureInstrument),
        }),
        injuryDiceMod:
          defense.baseInjuryDiceMod + bbExtra - spendTargetBlessings,
        isBloodbath: true,
      };
    }

    const combinedOdds = computeCombinedAttackOddsForDefense(
      {
        action: {
          rulesetDice: ruleset.dice,
          diceMod: preview.totalActionDiceMod,
          critTargetOverride: preview.critThreshold,
          autoSuccess: preview.effectiveRollKind !== "2d6",
          canCrit: preview.effectiveRollKind === "2d6",
          hasFumble: action.parsed.hasFumble,
          isRisky: preview.isRisky,
          shootingIntoMelee: preview.legality.shootingIntoMelee.applies,
        },
        injuryOnNormalHit: baseInjOddsInput,
        critBonusInjuryDice: defense.critBonusInjuryDice,
        critNetFlatModOverride: defense.netInjuryOnCrit.netFlatMod,
        bloodbathInjuryOnNormalHit: bbComparisonSpec,
      },
      Boolean(defense.meltArmourActive),
      unitHasSupremePontiffsCrucifix(attackerProfile, catalog),
      defense.hasUnusedMementoMori
    );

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
      blessingMarkers: curBless,
      defense: {
        ...defense,
        maxExtraBloodDice: maxExtraBlood,
      },
      clampedModifiers: {
        spendTargetBlood,
        spendTargetBlessings,
        useBloodbath,
        manualInjuryDiceMod: manualInjDice,
        manualFlatInjuryMod: manualFlatMod,
      },
      conditionalInjuryOdds,
      combinedOdds,
    };
  });
}

/* ============================================================================
 * Deterministic Combat Sub-Attack Executor (Produces Atomic State Commit Plan)
 * ========================================================================== */

export interface PerTargetInjuryDecision {
  useBloodbath?: boolean;
  extraBloodDiceSpent?: number;
  targetBlessingSpent?: number;
  manualInjuryDiceMod?: number;
  manualFlatInjuryMod?: number;
  serpentMoonSinSpent?: 0 | 2 | 4 | 6;
  serpentMoonSinDeductions?: readonly { unitId: string; amount: number }[];
  oracleBeastCloakUsed?: boolean;
  oracleCloakSinDeductions?: readonly { unitId: string; amount: number }[];
  mortalSufferingSinConverted?: number;
  mortalSufferingRecipientId?: string;
  perversionSinStripped?: number;
  naamahriteOpponentIgnoreArmour?: boolean;
  tormentorPullInches?: number;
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
  rng?: () => number;
}

export interface UnitCombatStateDelta {
  unitId: string;
  markerDeltas: Record<string, number>;
  addFlags: string[];
  removeFlags: string[];
  setOracleCloakUsedTurn?: number;
  movedTo?: { x: number; y: number; z: number };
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
  const { state, ruleset, attackerId, action } = input;
  const rawToggles = input.toggles ?? {};
  const rng = input.rng ?? Math.random;
  const subIdx = input.subAttackIndex ?? 1;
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
    const sinDeductions =
      input.sinDeductionsOverride ??
      planDefaultSinDeductions(
        state,
        ruleset,
        attackerProfile.side,
        attackerId,
        action.sinCostFixed ?? 1
      ).deductions;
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

  const preview = buildCombatPreviewContext({
    state,
    ruleset,
    attackerId,
    action,
    targetUnitId: input.targetUnitId,
    targetPoint: input.targetPoint,
    toggles,
    subAttackIndex: subIdx,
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
  const atkSpendableMax = getOpponentSpendableSuccessRollMax(
    attackerProfile,
    attackerState,
    ruleset.catalog
  );
  const oppSideForResolveOverindulgence: Side =
    attackerProfile.side === "south" ? "north" : "south";
  const oppHasResolveOverindulgence = sideHasOverindulgence(
    state,
    ruleset.catalog,
    oppSideForResolveOverindulgence
  );
  const atkBloodSpent = immuneToBloodPenalty
    ? 0
    : clampOverindulgenceEnemyBloodSpend(
        toggles.attackerBloodSpentByOpponent ?? 0,
        atkSpendableMax,
        oppHasResolveOverindulgence
      );
  if (atkBloodSpent > 0) {
    const atkSplit = splitOpponentSuccessRollSpend(
      attackerProfile,
      attackerState,
      ruleset.catalog,
      atkBloodSpent
    );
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
  }

  let preRollSinCostToPay = subIdx === 1 ? action.sinCostFixed ?? 0 : 0;
  if (
    toggles.useBlackHeart &&
    preview.blackHeartAvailable &&
    preview.effectiveRollKind === "2d6"
  ) {
    preRollSinCostToPay += 1;
  }

  // Carry any unused portion of `sinDeductionsOverride` forward to Blood Magic (e.g. normal weapon + Blood Magic)
  let remainingOverrideForBloodMagic: { unitId: string; amount: number }[] = [];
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
  let effectiveTargetUnit = preview.targetUnit;
  let effectiveActionDiceMod = preview.totalActionDiceMod;
  let meleeRedirect: ExecutedCombatSubAttackPlan["meleeRedirect"] = null;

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
        // Re-evaluate Action Dice modifier against the redirected friendly model (Cover/Long Range/Elevation)
        const redLos = computeLoS25D({
          observerProfile: attackerProfile,
          observerState: attackerState,
          targetProfile: redProf,
          targetState: redState,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(
            state,
            ruleset.statusFlags,
            [attackerProfile.id, redProf.id]
          ),
        });
        const redBaseCover = evaluateTargetCover25D({
          observerProfile: attackerProfile,
          observerState: attackerState,
          targetProfile: redProf,
          targetState: redState,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          los: redLos,
          allowDugIn: true,
          contactToleranceInches:
            ruleset.los?.coverContactToleranceInches ??
            ruleset.los?.coverContactEpsilonInches ??
            0.5,
          minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        });
        const redFid = resolveUnitEffectiveFactionId(
          state,
          ruleset.catalog,
          redProf
        );
        const redKws = resolveEffectiveUnitKeywords(
          state,
          ruleset.catalog,
          redFid,
          redProf
        );
        const redCoverHasCover =
          redBaseCover.hasCover ||
          redKws.has("COVER") ||
          unitHasFortifyCover(redState);
        const redLong =
          typeof action.rangeInches === "number" &&
          redLos.gap3D > action.rangeInches * 0.5 + 1e-4;
        const redPalanquinElev = getTankPalanquinVirtualElevationBonus(
          attackerProfile,
          ruleset.catalog
        );
        const redElev =
          !action.parsed.hasIgnoreElevatedPosition &&
          attackerState.z + redPalanquinElev - redState.z >=
            (ruleset.los?.elevatedAdvantageInches ?? 3.0) - 1e-4;

        // Adjust cover/range/elev differences relative to original preview
        let diff = 0;
        if (redElev !== preview.legality.isElevatedPosition) {
          diff += redElev ? 1 : -1;
        }
        if (redCoverHasCover !== preview.cover.hasCover) {
          if (action.isOphidianRifle) diff += redCoverHasCover ? 1 : -1;
          else if (
            !action.parsed.hasIgnoreCover &&
            !unitHasSaintsReliquary(redProf)
          )
            diff += redCoverHasCover ? -1 : 1;
        }
        if (redLong !== preview.legality.isLongRange) {
          if (action.isOphidianRifle) diff += redLong ? 1 : -1;
          else if (
            !action.parsed.hasShotgun &&
            !action.parsed.hasIgnoreLongRange
          ) {
            diff += redLong ? -1 : 1;
          }
        }
        effectiveActionDiceMod += diff;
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
  const consumesCharm = Boolean(
    action.rollKind === "2d6" &&
      (toggles.useCharmOfAcedia ??
        (state.activeActivation?.unitId === attackerId &&
          state.activeActivation.charmOfAcediaPending))
  );
  const consumesTaedium = Boolean(!consumesCharm && preview.taediumIsOn);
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

  const actionRoll = resolveCombatActionRoll({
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
  const puntGunOverchargeExecuted = Boolean(
    action.canPuntGunOvercharge && toggles.usePuntGunOvercharge
  );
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
  let marksOmniaDevorandaMeleeDown = false;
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
  interface ResolvedHitSlot {
    profile: UnitProfile;
    state: UnitState;
    isPrimaryCritEligible: boolean;
    getsDirectOrScatterBaseBonus: boolean;
    isFriendlySplash: boolean;
    isMeleeChainSplash: boolean;
  }

  const hitSlots: ResolvedHitSlot[] = [];
  let blastOutcome: ResolvedBlastOutcome | null = null;
  const allUnits = listAllBoardUnits(state);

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
  } else if (actionRoll.isHit && effectiveTargetUnit) {
    hitSlots.push({
      profile: effectiveTargetUnit.profile,
      state: effectiveTargetUnit.state,
      isPrimaryCritEligible: actionRoll.isCrit,
      getsDirectOrScatterBaseBonus: true,
      isFriendlySplash:
        effectiveTargetUnit.profile.side === attackerProfile.side,
      isMeleeChainSplash: false,
    });

    // Multi-target Raining Blood (2-3 Sin)
    if (action.isRainingBlood && (input.extraTargetUnitIds?.length ?? 0) > 0) {
      const seen = new Set<string>([effectiveTargetUnit.profile.id]);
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

  // 5. Resolve Injury & Riders for Each Hit Target (deducting `Blood Magic` 1 Sin right before Injury Rolls!)
  const effectiveBloodMagicActive = Boolean(
    toggles.useBloodMagic &&
      preview.bloodMagicAvailable &&
      hitSlots.length > 0
  );
  let bloodMagicCastSpent = false;
  if (effectiveBloodMagicActive && subIdx === 1) {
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
        for (const sd of checkBm.deductions) {
          if (remBm <= 0) break;
          const take = Math.min(remBm, sd.amount);
          if (take > 0) {
            addMarkerDelta(getOrCreateDelta(deltaMap, sd.unitId), "sin", -take);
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
      const bmPlan = planDefaultSinDeductions(
        stateAfterRoll,
        ruleset,
        attackerProfile.side,
        attackerId,
        1
      );
      if (bmPlan.canAfford) {
        for (const sd of bmPlan.deductions) {
          addMarkerDelta(
            getOrCreateDelta(deltaMap, sd.unitId),
            "sin",
            -sd.amount
          );
        }
        bloodMagicCastSpent = true;
      }
    }
  }

  const targetInjuries: ExecutedCombatSubAttackPlan["targetInjuries"] = [];
  const logTargets: CombatLogTargetSummary[] = [];
  const pendingManualLedgeChecks: PendingManualLedgeCheck[] = [];

  const buildActiveBlockersExcluding = (
    excludeUnitId: string
  ): UnitFootprint3D[] =>
    allUnits
      .filter(
        (u) =>
          u.profile.id !== excludeUnitId &&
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

  const maybeResolvePostDownLedgeKnockdown = (opts: {
    targetProfile: UnitProfile;
    targetState: UnitState;
    wasStandingBefore: boolean;
    tDelta: UnitCombatStateDelta;
    tDecision?: PerTargetInjuryDecision;
    notesOut: string[];
  }): CombatLogTargetSummary["ledgeCheck"] | undefined => {
    const {
      targetProfile,
      targetState,
      wasStandingBefore,
      tDelta,
      tDecision,
      notesOut,
    } = opts;
    if (!wasStandingBefore) return undefined;
    if (tDelta.addFlags.includes("ooa") || !tDelta.addFlags.includes("down")) {
      return undefined;
    }

    const checkPos = tDelta.movedTo ?? {
      x: targetState.x,
      y: targetState.y,
      z: targetState.z,
    };
    const ledge = detectLedgeDropOffProximity({
      unitPos: {
        x: checkPos.x,
        y: checkPos.y,
        z: checkPos.z,
        rot: targetState.rot,
      },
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
    });

    if (!ledge || !ledge.withinThreshold) return undefined;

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
      return undefined;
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
    if (!ledgeRes || !ledgeRes.actionRoll) return undefined;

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
    if (ledgeRes.relocateTo) {
      tDelta.movedTo = {
        x: ledgeRes.relocateTo.x,
        y: ledgeRes.relocateTo.y,
        z: ledgeRes.relocateTo.z,
      };
      if (!tDelta.removeFlags.includes("dug_in")) {
        tDelta.removeFlags.push("dug_in");
      }
    }
    rollLogEntries.push(...ledgeRes.rollLogEntries);
    notesOut.push(...ledgeRes.notes);

    return {
      rolledDice: ledgeRes.actionRoll.allDice,
      total: ledgeRes.actionRoll.keptSum,
      passed: ledgeRes.passed,
      ...(ledgeRes.passed
        ? {}
        : {
            dropInches: ledge.dropInches,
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
            relocatedTo: ledgeRes.relocateTo ?? undefined,
          }),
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
      targetBlessingSpent: resolvedTargetBlessing,
      manualInjuryDiceMod: resolvedManualInjDice,
      manualFlatInjuryMod: resolvedManualFlatMod,
      serpentMoonSinSpent:
        explicitDec?.serpentMoonSinSpent ??
        (isPrimarySlot ? toggles.serpentMoonSinSpent : 0),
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
      toggles: {
        ...toggles,
        useBloodMagic:
          effectiveBloodMagicActive && (subIdx > 1 || bloodMagicCastSpent),
        useBloodbath: tDecision.useBloodbath,
        extraBloodDiceSpent: tDecision.extraBloodDiceSpent,
        targetBlessingSpent: tDecision.targetBlessingSpent,
        manualInjuryDiceMod: tDecision.manualInjuryDiceMod,
        manualInjuryFlatMod: tDecision.manualFlatInjuryMod,
        serpentMoonSinSpent: tDecision.serpentMoonSinSpent,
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

    // Deduct Serpent Moon Sin if defender Sorcerer cast it
    const serpentSin = Math.min(
      def.serpentMoonMaxSin,
      tDecision.serpentMoonSinSpent ?? 0
    );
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
      sideHasOverindulgence(state, ruleset.catalog, attackerProfile.side);
    const effectiveExtraBloodDiceSpent =
      attackerHasOverindulgenceForTarget &&
      (usedBloodbath || (tDecision.extraBloodDiceSpent ?? 0) >= 1)
        ? liveTargetPool.maxExtraDice
        : tDecision.extraBloodDiceSpent ?? 0;

    // Trenchant Galero (`Trenchant Defense`, Rulebook p. 75): when Injury Roll has SHRAPNEL,
    // place 1 BLESSING MARKER beside bearer BEFORE the Injury Roll is resolved (max 6).
    let trenchantGaleroPreBlessingGranted = false;
    let effectiveLiveVictimBlessing = liveVictimBlessing;
    if (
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

    // Tank-Splitter Sword `Melt Armour` (Prussia p. 17): pre-set 1 Injury die to '6' before rolling the rest
    let effectiveManualInjuryDice = tDecision.manualInjuryDice;
    if (
      def.meltArmourActive &&
      (!effectiveManualInjuryDice || effectiveManualInjuryDice.length === 0) &&
      !action.isTormentorChain &&
      action.actionMode !== "torture" &&
      directBloodCount === null
    ) {
      const meltKeep = getInjuryKeepCount({
        isBloodbath: usedBloodbath,
        isDeadly: action.parsed.hasDeadly,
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
      isDeadly: Boolean(action.parsed.hasDeadly || def.infernalStrikeDeadly),
      isTortureInstrument: Boolean(action.isTortureInstrument),
      doubleRollBloodMarkers: Boolean(
        action.isTortureInstrument || action.isDemonicAuraGrenade
      ),
      forceMinorHitNoRoll: Boolean(action.isTormentorChain),
      forceTakenDownNoRoll: action.actionMode === "torture",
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
      const spentSplit = splitTargetInjuryMarkerSpend(
        slot.profile,
        liveSlotState,
        ruleset.catalog,
        injury.bloodSpentFromTarget,
        usedBloodbath,
        def.bloodbathCost
      );
      if (spentSplit.bloodSpent > 0) {
        addMarkerDelta(tDelta, "blood", -spentSplit.bloodSpent);
      }
      if (spentSplit.infectionSpent > 0) {
        addMarkerDelta(tDelta, "infection", -spentSplit.infectionSpent);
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
    if (injury.appliesOoaFlag) {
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

    // Light of Samael push: if not OoA and <=40mm and not immovable, push D6" straight away from caster
    if (
      action.isLightOfSamael &&
      !injury.appliesOoaFlag &&
      !def.cannotBeForcedMoved &&
      isBaseEligibleForMaxDiameterMm(slot.profile, 40)
    ) {
      const pushDist = Math.floor(rng() * 6) + 1;
      const dx = slot.state.x - attackerState.x;
      const dy = slot.state.y - attackerState.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const farAnchor = {
          ...attackerState,
          x: slot.state.x + (dx / len) * (pushDist + 10),
          y: slot.state.y + (dy / len) * (pushDist + 10),
        };
        const pushed = computeStraightLinePullDestination({
          board: state.board,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          losRules: ruleset.los,
          attackerProfile,
          attackerState: farAnchor,
          targetProfile: slot.profile,
          targetState: slot.state,
          allUnits,
          pullDistanceInches: pushDist,
        });
        if (pushed.movedInches > 1e-3) {
          tDelta.movedTo = { x: pushed.x, y: pushed.y, z: pushed.z };
          tDelta.removeFlags.push("dug_in");
          injury.notes.push(`Light of Samael: pushed ${pushed.movedInches.toFixed(1)}" away`);
        }
      }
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

    // Tormentor Chain `Dragged Forwards` <= 12" straight-line pull on <= 40mm base (+ Falling check if pulled off >= 3.0" ledge, Fix #6)
    let pulledTo: {
      x: number;
      y: number;
      z: number;
      movedInches: number;
    } | null = null;
    let forcedPullFallSummary: CombatLogTargetSummary["forcedPullFall"];
    const pullReq = tDecision.tormentorPullInches ?? 0;
    if (
      action.isTormentorChain &&
      pullReq > 0 &&
      !injury.appliesOoaFlag &&
      !def.cannotBeForcedMoved &&
      isBaseEligibleForMaxDiameterMm(slot.profile, 40)
    ) {
      pulledTo = computeStraightLinePullDestination({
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
      if (pulledTo.movedInches > 1e-3) {
        tDelta.movedTo = {
          x: pulledTo.x,
          y: pulledTo.y,
          z: pulledTo.z,
        };
        tDelta.removeFlags.push("dug_in");
        injury.notes.push(
          `Dragged Forwards: pulled ${pulledTo.movedInches.toFixed(1)}" toward attacker`
        );

        const pullDropInches = roundCoord(
          Math.max(0, slot.state.z - pulledTo.z)
        );
        if (pullDropInches >= ruleset.movement.fallMinDropInches - 1e-6) {
          const pullFall = executeV1FallingInjury(
            state,
            ruleset,
            slot.profile.id,
            {
              dropInches: pullDropInches,
              fallLandingPos: { x: pulledTo.x, y: pulledTo.y },
              fallLandingZ: pulledTo.z,
            },
            {
              manualInjuryDice: tDecision.manualPullFallInjuryDice,
              rng,
            }
          );
          if (pullFall) {
            for (const [mk, mv] of Object.entries(pullFall.markerDeltas)) {
              addMarkerDelta(tDelta, mk, mv);
            }
            for (const f of pullFall.addFlags) {
              if (f && !tDelta.addFlags.includes(f)) {
                tDelta.addFlags.push(f);
              }
            }
            rollLogEntries.push(...pullFall.rollLogEntries);
            injury.notes.push(...pullFall.notes);
            forcedPullFallSummary = {
              dropInches: pullDropInches,
              fallInjuryDice:
                pullFall.injuryResult && pullFall.injuryResult.allDice.length > 0
                  ? pullFall.injuryResult.allDice
                  : undefined,
              fallInjuryTotal:
                pullFall.injuryResult && pullFall.injuryResult.allDice.length > 0
                  ? pullFall.injuryResult.total
                  : undefined,
              fallOutcomeLabel:
                pullFall.injuryResult?.outcomeLabel ?? "No Fall Injury Roll",
              immuneToFallInjury: pullFall.skippedRoll,
            };
          }
        }
      }
    }

    // Lance of Asmoday Ranged Critical `New Sensations`: primary target is also Taken Down if still standing after Injury Roll (Fix #6)
    const wasStandingBefore = !slot.state.flags.includes("down");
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
      tDelta.addFlags.push("down");
      if (!tDelta.removeFlags.includes("dug_in")) {
        tDelta.removeFlags.push("dug_in");
      }
      injury.notes.push(
        "New Sensations (Lance of Asmoday Crit): target is Taken Down (+1 Blood & Down)"
      );
    }

    // Rulebook p. 23 & Fix #6: Post-Injury Ledge Knockdown Check (runs AFTER Oracle Beast Cloak / Standfast / Torture / New Sensations!)
    const ledgeCheckSummary = maybeResolvePostDownLedgeKnockdown({
      targetProfile: slot.profile,
      targetState: slot.state,
      wasStandingBefore,
      tDelta,
      tDecision,
      notesOut: injury.notes,
    });

    // Milestone 5C: Post-Injury Envy (`Potestas Negata`) & Gluttony (`Omnia Devoranda`, `Belly of the Beast`, `Eater of the Flesh`)
    const targetTakenDown = tDelta.addFlags.includes("down") && !tDelta.addFlags.includes("ooa");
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
    });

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
      ...(ledgeCheckSummary ? { ledgeCheck: ledgeCheckSummary } : {}),
      ...(forcedPullFallSummary
        ? { forcedPullFall: forcedPullFallSummary }
        : {}),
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
      const secLedgeCheck = maybeResolvePostDownLedgeKnockdown({
        targetProfile: cand.profile,
        targetState: cand.state,
        wasStandingBefore: secWasStanding,
        tDelta: secDelta,
        tDecision: secDecision,
        notesOut: secNotes,
      });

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
    !unitHasSupremePontiffsCrucifix(attackerProfile, ruleset.catalog)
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

/* ============================================================================
 * Deterministic Retreat Free Strike Execution (Rulebook pp. 9, 15, 18, 23, 27)
 * ========================================================================== */

export interface RetreatFreeStrikeStepSummary {
  strikerId: string;
  strikerCode: string;
  weaponLabel: string;
  swingsResolved: number;
  haltedRetreat: boolean;
  outcomeSummary: string;
}

export interface RetreatFreeStrikesResult {
  exemptReason: string | null;
  onRetreatNotes: string[];
  strikes: RetreatFreeStrikeStepSummary[];
  haltedByDownOrOoa: boolean;
  haltedReason: string | null;
  combatLogEntries: CombatLogEntry[];
  rollLogEntries: RollLogEntry[];
}

function clampAndAdjustDraftMarker(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  markerId: string,
  delta: number
): void {
  const u = draft.units[unitId];
  if (!u || delta === 0) return;
  const maxVal = ruleset.markerTypes.find((m) => m.id === markerId)?.max ?? 6;
  const next = Math.max(0, Math.min(maxVal, (u.markers[markerId] ?? 0) + delta));
  if (next === 0) {
    delete u.markers[markerId];
  } else {
    u.markers[markerId] = next;
  }
}

function applyCombatUnitDeltaToDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  delta: UnitCombatStateDelta
): void {
  const u = draft.units[delta.unitId];
  if (!u) return;
  for (const [markerId, amount] of Object.entries(delta.markerDeltas)) {
    clampAndAdjustDraftMarker(draft, ruleset, delta.unitId, markerId, Number(amount));
  }
  const flagSet = new Set(u.flags);
  for (const f of delta.removeFlags) flagSet.delete(f);
  for (const f of delta.addFlags) flagSet.add(f);
  if (flagSet.has("ooa")) flagSet.delete("down");
  u.flags = [...flagSet];
  if (delta.movedTo) {
    u.x = roundCoord(delta.movedTo.x);
    u.y = roundCoord(delta.movedTo.y);
    u.z = roundCoord(delta.movedTo.z);
  }
}

/**
 * Selects the single best eligible Free Strike weapon for `strikerId` against `retreatingUnitId`:
 * - Prefers 1 best legal Melee Weapon / innate unarmed attack (applying `CLEAVE (X)`, no Off-Hand).
 * - Only if no legal Melee attack exists, picks 1 best `PISTOL` making a single `<= 1"` Ranged Attack
 *   (ignoring `AUTOMATIC (X)` per Rulebook p. 27).
 */
export function selectBestFreeStrikeAction(
  state: MatchState,
  ruleset: RulesetConstants,
  strikerId: string,
  retreatingUnitId: string
): UnitCombatActionOption | null {
  const rawOptions = extractUnitCombatActions(state, ruleset, strikerId, {
    freeStrikeOnly: true,
  }).filter((a) => a.enabled);
  if (rawOptions.length === 0) return null;

  const legalScored: Array<{
    action: UnitCombatActionOption;
    isMelee: boolean;
    score: number;
  }> = [];

  for (const action of rawOptions) {
    const preview = buildCombatPreviewContext({
      state,
      ruleset,
      attackerId: strikerId,
      action,
      targetUnitId: retreatingUnitId,
    });
    if (!preview || !preview.legality.legal) continue;
    const odds = preview.odds;
    const expectedThreatPerSwing = odds
      ? odds.outOfActionProb * 3.0 +
        odds.downProb * 1.5 +
        odds.minorHitProb * 0.5 +
        odds.action.hitProb * 0.1
      : 0.1;
    const swings = action.isPistolInMelee ? 1 : Math.max(1, action.subAttackCount);
    const isRangedPistolDual =
      action.parsed.hasPistol &&
      ruleset.catalog.equipment[action.sourceId]?.category === "ranged";
    legalScored.push({
      action,
      isMelee:
        action.isMeleeAttack && !action.isPistolInMelee && !isRangedPistolDual,
      score: expectedThreatPerSwing * swings,
    });
  }

  if (legalScored.length === 0) return null;
  const meleePool = legalScored.filter((c) => c.isMelee);
  const pool =
    meleePool.length > 0
      ? meleePool
      : legalScored.filter((c) => c.action.isPistolInMelee);
  if (pool.length === 0) return null;

  pool.sort(
    (a, b) =>
      b.score - a.score ||
      b.action.subAttackCount - a.action.subAttackCount ||
      a.action.actionKey.localeCompare(b.action.actionKey)
  );
  return pool[0].action;
}

export interface RetreatFreeStrikeQueueItem {
  strikerId: string;
  strikerCode: string;
  strikerName: string;
  actionKey: string;
  weaponLabel: string;
  subAttackIndex: number;
  subAttackTotal: number;
}

export interface PendingRetreatFreeStrikePayload {
  retreatingUnitId: string;
  retreatingSide: Side;
  destination: { x: number; y: number; z: number; rot: number };
  preferClimbDown?: boolean;
  onRetreatHooksApplied: boolean;
  onRetreatNotes: string[];
  strikesQueue: RetreatFreeStrikeQueueItem[];
  currentIndex: number;
  anyRollMade: boolean;
  resolvedSummaries: string[];
}

export interface PendingRetreatFreeStrikeInfo {
  reactionId: string;
  awaitingSide: Side;
  retreatingUnitId: string;
  retreatingSide: Side;
  destination: { x: number; y: number; z: number; rot: number };
  preferClimbDown?: boolean;
  onRetreatHooksApplied: boolean;
  onRetreatNotes: string[];
  strikesQueue: RetreatFreeStrikeQueueItem[];
  currentIndex: number;
  totalStrikes: number;
  currentStrike: RetreatFreeStrikeQueueItem | null;
  anyRollMade: boolean;
  resolvedSummaries: string[];
}

export function getPendingRetreatFreeStrike(
  state: MatchState
): PendingRetreatFreeStrikeInfo | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "retreat_free_strike" || !rx.payload) return null;
  const p = rx.payload as Partial<PendingRetreatFreeStrikePayload>;
  if (
    typeof p.retreatingUnitId !== "string" ||
    (p.retreatingSide !== "south" && p.retreatingSide !== "north") ||
    !p.destination ||
    typeof p.destination.x !== "number" ||
    typeof p.destination.y !== "number" ||
    !Array.isArray(p.strikesQueue)
  ) {
    return null;
  }
  const strikesQueue = p.strikesQueue.filter(
    (s): s is RetreatFreeStrikeQueueItem =>
      Boolean(
        s &&
          typeof s === "object" &&
          typeof s.strikerId === "string" &&
          typeof s.actionKey === "string"
      )
  );
  const currentIndex =
    typeof p.currentIndex === "number" && Number.isFinite(p.currentIndex)
      ? Math.max(0, Math.trunc(p.currentIndex))
      : 0;
  return {
    reactionId: rx.id,
    awaitingSide: rx.awaitingSide,
    retreatingUnitId: p.retreatingUnitId,
    retreatingSide: p.retreatingSide,
    destination: {
      x: p.destination.x,
      y: p.destination.y,
      z: typeof p.destination.z === "number" ? p.destination.z : 0,
      rot: typeof p.destination.rot === "number" ? p.destination.rot : 0,
    },
    preferClimbDown: Boolean(p.preferClimbDown),
    onRetreatHooksApplied: Boolean(p.onRetreatHooksApplied),
    onRetreatNotes: Array.isArray(p.onRetreatNotes)
      ? p.onRetreatNotes.filter((n): n is string => typeof n === "string")
      : [],
    strikesQueue,
    currentIndex,
    totalStrikes: strikesQueue.length,
    currentStrike: strikesQueue[currentIndex] ?? null,
    anyRollMade: Boolean(p.anyRollMade),
    resolvedSummaries: Array.isArray(p.resolvedSummaries)
      ? p.resolvedSummaries.filter((n): n is string => typeof n === "string")
      : [],
  };
}

/**
 * Applies one-time on-retreat hooks (`Leech Grip` / `Lockjaw Bite`, Pride `Burning Shame`)
 * to `draft` and returns human-readable notes. Call exactly once per Retreat execution.
 */
export function applyRetreatOnLeaveHooks(
  draft: MatchState,
  ruleset: RulesetConstants,
  retreatingUnitId: string
): string[] {
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return [];
  }

  const onRetreatNotes: string[] = [];
  const retreatGrail = evaluateBlackGrailRetreatMarkers(
    draft,
    ruleset,
    retreatingUnitId
  );
  if (
    retreatGrail.bloodDelta > 0 &&
    !unitHasEireBerserker(retreatingProfile, ruleset.catalog) &&
    !unitHasPilgrimBloodMarkerImmunity(retreatingProfile, ruleset.catalog)
  ) {
    let effBlood = retreatGrail.bloodDelta;
    if (
      unitHasActiveSacrificialLamb(
        retreatingProfile,
        retreatingState,
        ruleset.catalog
      )
    ) {
      if (!retreatingState.flags.includes("sacrificial_lamb_spent")) {
        retreatingState.flags.push("sacrificial_lamb_spent");
      }
      effBlood = Math.max(0, effBlood - 1);
      onRetreatNotes.push(
        "Warded by Blood (Sacrificial Lamb): ignored first 1 Blood Marker"
      );
    }
    if (effBlood > 0) {
      clampAndAdjustDraftMarker(
        draft,
        ruleset,
        retreatingUnitId,
        "blood",
        effBlood
      );
    }
  }
  if (retreatGrail.infectionDelta > 0) {
    clampAndAdjustDraftMarker(
      draft,
      ruleset,
      retreatingUnitId,
      "infection",
      retreatGrail.infectionDelta
    );
  }
  onRetreatNotes.push(...retreatGrail.notes);

  const burningShame = evaluatePrideBurningShameOnRetreat(
    draft,
    ruleset,
    retreatingUnitId
  );
  if (burningShame) {
    clampAndAdjustDraftMarker(
      draft,
      ruleset,
      burningShame.recipientUnitId,
      "blessing",
      1
    );
    onRetreatNotes.push(burningShame.note);
  }
  return onRetreatNotes;
}

/**
 * Pure read-only collector of all eligible Retreat Free Strike swings (including `CLEAVE X`
 * multi-swings such as `Iron Fists` or `Champion`, and single-shot `PISTOL`s) from enemies
 * within `<= 1"` of `retreatingUnitId`. Returns `strikesQueue: []` when `0` enemies can strike.
 */
export function collectEligibleRetreatFreeStrikes(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  shadowWalkerActive?: boolean;
}): {
  exemptReason: string | null;
  strikesQueue: RetreatFreeStrikeQueueItem[];
} {
  const { state, ruleset, retreatingUnitId, shadowWalkerActive } = input;
  const retreatingProfile = findUnitProfile(state, retreatingUnitId);
  const retreatingState = state.units[retreatingUnitId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return { exemptReason: null, strikesQueue: [] };
  }

  const hasActiveShadowWalker = Boolean(
    shadowWalkerActive ||
      (state.activeActivation?.unitId === retreatingUnitId &&
        state.activeActivation.spellsCastIds.includes("up_shadowwalker"))
  );
  if (unitHasDisengage(retreatingProfile, ruleset.catalog)) {
    return { exemptReason: "Disengage (no Free Strikes)", strikesQueue: [] };
  }
  if (hasActiveShadowWalker) {
    return { exemptReason: "Shadow-Walker (no Free Strikes)", strikesQueue: [] };
  }
  if (unitHasGrandAnchorite(retreatingProfile, ruleset.catalog)) {
    return {
      exemptReason: "Impossible to Stop (Grand Anchorite — no Free Strikes)",
      strikesQueue: [],
    };
  }

  const engagedEnemies = getEngagedOpposingUnits(
    state,
    ruleset,
    retreatingUnitId
  );
  const strikesQueue: RetreatFreeStrikeQueueItem[] = [];

  for (const enemy of engagedEnemies) {
    const eu = state.units[enemy.unitId];
    const ep = findUnitProfile(state, enemy.unitId);
    if (!eu || !ep || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    if (
      isEnemyBlockedFromFreeStrikeByUnstoppable(
        ep,
        retreatingProfile,
        ruleset.catalog
      ) ||
      isEnemyBlockedFromFreeStrikeByElitist(
        retreatingProfile,
        ep,
        state,
        ruleset.catalog
      ) ||
      unitIsUnarmedAmmoMonk(ep, ruleset.catalog)
    ) {
      continue;
    }

    const bestAction = selectBestFreeStrikeAction(
      state,
      ruleset,
      ep.id,
      retreatingUnitId
    );
    if (!bestAction) continue;

    // PISTOL free strike is strictly 1 single Ranged Attack (Rulebook p. 27, ignoring AUTOMATIC X);
    // Melee weapon free strike applies CLEAVE (X) swings (Rulebook p. 18), never Multiple Melee Weapons.
    const totalSwings = bestAction.isPistolInMelee
      ? 1
      : Math.max(1, bestAction.subAttackCount);
    for (let subIdx = 1; subIdx <= totalSwings; subIdx++) {
      strikesQueue.push({
        strikerId: ep.id,
        strikerCode: ep.code,
        strikerName: ep.name,
        actionKey: bestAction.actionKey,
        weaponLabel: bestAction.shortLabel,
        subAttackIndex: subIdx,
        subAttackTotal: totalSwings,
      });
    }
  }

  return { exemptReason: null, strikesQueue };
}

export interface ResolveSingleRetreatFreeStrikeResult {
  ok: boolean;
  reason?: string;
  haltedByDownOrOoa: boolean;
  haltedReason: string | null;
  outcomeSummary: string;
  action: UnitCombatActionOption | null;
  plan: ExecutedCombatSubAttackPlan | null;
}

/**
 * Resolves a single queued Retreat Free Strike swing against `retreatingUnitId`, mutating `draft`
 * in place with full attacker/target marker spends, Bloodbath, manual modifiers, and physical dice.
 */
export function resolveSingleRetreatFreeStrike(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  strike: RetreatFreeStrikeQueueItem;
  toggles?: CombatAttackToggles;
  manualActionDice?: number[] | null;
  manualInjuryDice?: number[] | null;
  rng?: () => number;
}): ResolveSingleRetreatFreeStrikeResult {
  const { draft, ruleset, retreatingUnitId, strike, toggles, manualActionDice, manualInjuryDice, rng } =
    input;
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  const ep = findUnitProfile(draft, strike.strikerId);
  const eu = draft.units[strike.strikerId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return {
      ok: false,
      reason: "Retreating model is no longer active on the battlefield.",
      haltedByDownOrOoa: true,
      haltedReason: null,
      outcomeSummary: "Out of Action",
      action: null,
      plan: null,
    };
  }
  if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) {
    return {
      ok: false,
      reason: "Striker is no longer active on the battlefield.",
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Skipped",
      action: null,
      plan: null,
    };
  }

  const fsActions = extractUnitCombatActions(draft, ruleset, ep.id, {
    freeStrikeOnly: true,
  });
  const action =
    fsActions.find((a) => a.actionKey === strike.actionKey && a.enabled) ??
    selectBestFreeStrikeAction(draft, ruleset, ep.id, retreatingUnitId);
  if (!action) {
    return {
      ok: false,
      reason: `[${ep.code}] has no legal Free Strike action.`,
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Skipped",
      action: null,
      plan: null,
    };
  }

  const perTargetDecisions: Record<string, PerTargetInjuryDecision> = {
    [retreatingUnitId]: {
      useBloodbath: toggles?.useBloodbath,
      extraBloodDiceSpent:
        toggles?.extraBloodDiceSpent ?? toggles?.spendTargetBlood,
      targetBlessingSpent:
        toggles?.targetBlessingSpent ?? toggles?.spendTargetBlessings,
      manualInjuryDiceMod: toggles?.manualInjuryDiceMod,
      manualFlatInjuryMod:
        toggles?.manualFlatInjuryMod ?? toggles?.manualInjuryFlatMod,
      ...(manualInjuryDice ? { manualInjuryDice } : {}),
    },
  };

  const fsPlan = executeCombatSubAttack({
    state: draft,
    ruleset,
    attackerId: ep.id,
    action,
    targetUnitId: retreatingUnitId,
    toggles,
    perTargetDecisions,
    manualActionDice: manualActionDice ?? undefined,
    subAttackIndex: strike.subAttackIndex,
    subAttackTotal: strike.subAttackTotal,
    rng,
  });

  if (!fsPlan.legal) {
    return {
      ok: false,
      reason: fsPlan.illegalReason ?? "Free Strike is not legal.",
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Illegal",
      action,
      plan: fsPlan,
    };
  }

  for (const delta of fsPlan.unitDeltas) {
    applyCombatUnitDeltaToDraft(draft, ruleset, delta);
  }
  if (fsPlan.combatLogEntry) {
    draft.combatLog = [
      fsPlan.combatLogEntry,
      ...(draft.combatLog ?? []),
    ].slice(0, 40);
  }
  if (fsPlan.rollLogEntries.length > 0) {
    draft.rollLog = [...fsPlan.rollLogEntries, ...draft.rollLog].slice(0, 30);
  }

  const tgtOutcome = fsPlan.combatLogEntry.targets[0]?.outcomeLabel;
  const outcomeSummary =
    tgtOutcome ?? fsPlan.combatLogEntry.actionOutcome ?? "Miss";

  const curRet = draft.units[retreatingUnitId];
  const haltedByDownOrOoa = Boolean(
    !curRet ||
      curRet.flags.includes("down") ||
      isUnitNonBlocking(curRet, ruleset.statusFlags)
  );
  const statusWord =
    !curRet || isUnitNonBlocking(curRet, ruleset.statusFlags)
      ? "Out of Action"
      : "Down";
  const haltedReason = haltedByDownOrOoa
    ? `[${ep.code}] Free Strike (${action.shortLabel}) took [${retreatingProfile.code}] ${statusWord} — Retreat halted & Activation ended.`
    : null;

  return {
    ok: true,
    haltedByDownOrOoa,
    haltedReason,
    outcomeSummary,
    action,
    plan: fsPlan,
  };
}

/**
 * Deterministically resolves on-retreat hooks (`Leech Grip` / `Lockjaw Bite`, Pride `Burning Shame`)
 * and sequential Free Strikes from all eligible enemies within `1"` (and LoS) of `retreatingUnitId`.
 * Mutates `draft` in place and halts immediately (leaving `retreatingUnitId` unmoved) if any strike
 * takes the retreating model `Down` or `Out of Action` (Rulebook pp. 9, 15, 18, 23, 27).
 */
export function executeRetreatFreeStrikes(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  shadowWalkerActive?: boolean;
  rngFactory?: (salt: string) => () => number;
}): RetreatFreeStrikesResult {
  const { draft, ruleset, retreatingUnitId, shadowWalkerActive, rngFactory } =
    input;
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  const empty: RetreatFreeStrikesResult = {
    exemptReason: null,
    onRetreatNotes: [],
    strikes: [],
    haltedByDownOrOoa: false,
    haltedReason: null,
    combatLogEntries: [],
    rollLogEntries: [],
  };
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return empty;
  }

  // 1. Preserve on-retreat hooks before Free Strikes:
  //    - Black Grail / Great Hunger (`Leech Grip` +1 Blood, `Lockjaw Bite` +1 Infection)
  //    - High Cathedra of Pride (`Burning Shame` +1 Blessing to opponent)
  const onRetreatNotes = applyRetreatOnLeaveHooks(
    draft,
    ruleset,
    retreatingUnitId
  );

  // 2. Collect eligible Free Strike queue (honoring Disengage, Shadow-Walker, Grand Anchorite, Unstoppable, Elitist, Ammo Monk)
  const collected = collectEligibleRetreatFreeStrikes({
    state: draft,
    ruleset,
    retreatingUnitId,
    shadowWalkerActive,
  });
  if (collected.exemptReason) {
    return {
      ...empty,
      exemptReason: collected.exemptReason,
      onRetreatNotes,
    };
  }

  // 3. Sequentially resolve all queued Free Strikes
  const strikeSummaryByStriker = new Map<
    string,
    {
      strikerId: string;
      strikerCode: string;
      weaponLabel: string;
      swingsResolved: number;
      haltedRetreat: boolean;
      outcomes: string[];
    }
  >();
  const combatLogEntries: CombatLogEntry[] = [];
  const rollLogEntries: RollLogEntry[] = [];
  let haltedByDownOrOoa = false;
  let haltedReason: string | null = null;

  for (const item of collected.strikesQueue) {
    const rng = rngFactory
      ? rngFactory(`freestrike_${item.strikerId}_s${item.subAttackIndex}`)
      : Math.random;
    const res = resolveSingleRetreatFreeStrike({
      draft,
      ruleset,
      retreatingUnitId,
      strike: item,
      rng,
    });
    if (!res.ok || !res.plan) continue;

    if (res.plan.combatLogEntry) {
      combatLogEntries.push(res.plan.combatLogEntry);
    }
    if (res.plan.rollLogEntries.length > 0) {
      rollLogEntries.push(...res.plan.rollLogEntries);
    }

    let rec = strikeSummaryByStriker.get(item.strikerId);
    if (!rec) {
      rec = {
        strikerId: item.strikerId,
        strikerCode: item.strikerCode,
        weaponLabel: item.weaponLabel,
        swingsResolved: 0,
        haltedRetreat: false,
        outcomes: [],
      };
      strikeSummaryByStriker.set(item.strikerId, rec);
    }
    rec.swingsResolved += 1;
    rec.outcomes.push(res.outcomeSummary);
    if (res.haltedByDownOrOoa) {
      rec.haltedRetreat = true;
      haltedByDownOrOoa = true;
      haltedReason = res.haltedReason;
      break;
    }
  }

  const strikes: RetreatFreeStrikeStepSummary[] = [
    ...strikeSummaryByStriker.values(),
  ].map((r) => ({
    strikerId: r.strikerId,
    strikerCode: r.strikerCode,
    weaponLabel: r.weaponLabel,
    swingsResolved: r.swingsResolved,
    haltedRetreat: r.haltedRetreat,
    outcomeSummary: r.outcomes.join(", "),
  }));

  return {
    exemptReason: null,
    onRetreatNotes,
    strikes,
    haltedByDownOrOoa,
    haltedReason,
    combatLogEntries,
    rollLogEntries,
  };
}
