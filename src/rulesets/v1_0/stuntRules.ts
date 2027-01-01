import {
  computeNetInjuryModifier,
  resolveTargetInjury,
} from "../../engine/combat";
import {
  detectLedgeDropOffProximity,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../../engine/geometry";
import { sanitizeLedgeDropOffLanding } from "../../engine/matchLoop";
import {
  resolveDangerousTerrainStunt,
  resolveDivingChargeStunt,
  resolveFallingInjuryStunt,
  resolveGapJumpStunt,
  resolveLedgeKnockdownStunt,
  resolveSheerClimbStunt,
  type EnvironmentalTargetDefenseSpec,
  type ResolvedStuntOutcome,
  type StuntKind,
} from "../../engine/stunts";
import type {
  ClimbEvent,
  DangerousTerrainEvent,
  GapJumpEvent,
  LedgeDropProximity,
  MatchState,
  Point2D,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  collectUnitTraitTokens,
  isWithinOpposingChoristerAura,
  reconcileSinDonorAllocation,
  sinAllocationMapToDeductions,
} from "./activationRules";
import { formatDiceRollBreakdown } from "./diceToastFormat";
import {
  resolveDefenderArmourSplit,
  unitHasStandfastArmour,
} from "./combat/keywordsAndArmour";
import { planDefaultSinDeductions } from "./combat/actionExtractor";
import { isTargetInOpposingSlothSoporificSmog } from "./combat/previewAndOdds";
import {
  canCastGoeticSpell,
  hasBrandOfMolochFreeSpell,
  unitHasActiveBestialSkinCloak,
} from "./goeticRules";
import {
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import { unitHasDignifiedConduct } from "./factions/mercenariesPassives";
import {
  evaluatePassiveClimbModifiers,
  evaluatePassiveEnvironmentalInjuryModifiers,
} from "./passiveModifiers";
import {
  evaluateCourtOtherSinsSuccessRollPenalty,
  findOpposingPenetratingGazeSaint,
  sideHasOverindulgence,
} from "./factions/courtPassives";
import {
  evaluateBlackGrailInjuryModifiers,
  findOpposingMaddeningBuzzingBearer,
  getOpponentSpendableSuccessRollPools,
  resolveOpponentSuccessRollMarkerSpend,
  unitHasCompoundEyesHelmet,
  unitHasFrighteningSpeed,
} from "./factions/blackGrailPassives";
import {
  evaluateIronSultanateEnvironmentalInjuryModifiers,
  unitHasGures,
  unitHasIronWallSapperCorpsClimbBonus,
} from "./factions/ironSultanatePassives";
import { isActiveJointActivationNonRisky } from "./fireteamRules";
import {
  evaluateNewAntiochEnvironmentalInjuryModifiers,
  unitHasEireBerserker,
  unitHasSupremePontiffsCrucifix,
  unitIsRedBrigadeTrenchDog,
} from "./factions/newAntiochPassives";
import {
  evaluateBlasphemousStaffRollBonus,
  evaluateHereticEnvironmentalInjuryModifiers,
  findOpposingDreadHarmonyBearer,
  findOpposingUnholyHymnsBearer,
  unitHasBoardingAxe,
  unitHasHereticLevitate,
} from "./factions/hereticLegionPassives";
import {
  evaluatePilgrimStuntModifiers,
  isUnitSufferingBlessedFlockGuidanceRisky,
  unitHasActiveSacrificialLamb,
  unitHasMartyrPenitent,
  unitHasPilgrimBloodMarkerImmunity,
  unitHasUnusedMementoMori,
} from "./factions/trenchPilgrimsPassives";

/* ============================================================================
 * Trench Crusade v1.1 Verticality & Hazard Trait Predicates
 * ========================================================================== */

function normalizeNormName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim();
}

function findUnit(
  state: MatchState,
  unitId: string
): { profile: UnitProfile; state: MatchState["units"][string] } | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = profile ? state.units[profile.id] : undefined;
  return profile && uState ? { profile, state: uState } : null;
}

export function unitHasFreeStandUpFromDown(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return (
    t.ids.has("ab_relentless") ||
    t.ids.has("sk_nimble") ||
    t.names.has("relentless") ||
    t.names.has("nimble") ||
    unitHasFrighteningSpeed(profile, catalog) ||
    unitHasDignifiedConduct(profile, catalog)
  );
}

export function unitHasMountaineerKit(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return (
    t.ids.has("eq_mountaineerkit") ||
    t.ids.has("ab_mountaineer") ||
    t.names.has("mountaineer kit") ||
    t.names.has("mountaineer")
  );
}

export function unitHasAthletic(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return t.ids.has("sk_athletic") || t.names.has("athletic");
}

export function unitHasAgile(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return t.ids.has("ab_agile") || t.names.has("agile");
}

export function unitHasFourPaws(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitIsRedBrigadeTrenchDog(profile, catalog)) {
    return true;
  }
  const t = collectUnitTraitTokens(profile, catalog);
  return t.ids.has("ab_fourpaws") || t.names.has("four paws");
}

export function unitHasLevitate(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasHereticLevitate(profile, catalog);
}

export function unitHasBlackHeart(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  factionId?: string | null
): boolean {
  const t = collectUnitTraitTokens(profile, catalog, factionId ?? undefined);
  return (
    t.ids.has("up_goetic_greed_blackheart") ||
    t.names.has("black heart")
  );
}

export function unitIsImmuneToFallInjury(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile
): boolean {
  if (profile.fly) return true;
  if (unitHasLevitate(profile, ruleset.catalog)) return true;
  const fid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    fid,
    profile
  );
  return kws.has("FLYING");
}

export function unitNegatesDangerousTerrain(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile
): boolean {
  const t = collectUnitTraitTokens(profile, ruleset.catalog);
  if (
    t.ids.has("kw_negate_kw_dangerousterrain") ||
    t.ids.has("kw_negatedangerousterrain") ||
    t.names.has(normalizeNormName("negate dangerous terrain"))
  ) {
    return true;
  }
  const fid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    fid,
    profile
  );
  return kws.has("NEGATE DANGEROUS TERRAIN");
}

/* ============================================================================
 * Environmental Defender Profile & Stunt Modifier Evaluator
 * ========================================================================== */

export interface StuntRollOptions {
  blessingSpent?: number;
  bloodSpentByOpponent?: number;
  infectionSpentByOpponent?: number;
  manualActionDiceMod?: number;
  manualInjuryDiceMod?: number;
  manualInjuryFlatMod?: number;
  useBlackHeart?: boolean;
  sinDeductionsOverride?: ReadonlyArray<{ unitId: string; amount: number }>;
  targetBlessingSpentForInjury?: number;
  useBloodbathOnInjury?: boolean;
  extraBloodDiceSpentForInjury?: number;
  oracleBeastCloakUsed?: boolean;
  perversionSinStripped?: number;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  manualInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function buildEnvironmentalTargetDefenseSpec(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    overrideAlreadyDown?: boolean;
    targetBlessingSpent?: number;
    useBloodbath?: boolean;
    extraBloodDiceSpent?: number;
    manualFlatMod?: number;
    oracleBeastCloakUsed?: boolean;
    perversionSinStripped?: number;
  }
): EnvironmentalTargetDefenseSpec | null {
  const found = findUnit(state, unitId);
  if (!found) return null;
  const { profile, state: uState } = found;
  const { catalog } = ruleset;
  const fid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, catalog, fid, profile);
  const tokens = collectUnitTraitTokens(profile, catalog, fid ?? undefined);

  const isDemonic = kws.has("DEMONIC");
  const isGolem = kws.has("GOLEM");
  const hasUnspentTough =
    kws.has("TOUGH") && !uState.flags.includes("tough_spent");
  const hasStandfast = unitHasStandfastArmour(tokens);
  const inSoporificSmog = isTargetInOpposingSlothSoporificSmog(
    state,
    ruleset,
    profile,
    uState
  );
  const passiveEnvDefense = evaluatePassiveEnvironmentalInjuryModifiers(
    profile,
    catalog
  );
  const sultanEnvDefense = evaluateIronSultanateEnvironmentalInjuryModifiers(
    profile,
    catalog
  );
  const negatesFire =
    isDemonic ||
    kws.has("NEGATE FIRE") ||
    passiveEnvDefense.negatesFire ||
    sultanEnvDefense.negatesFire;
  const negatesGas =
    isGolem ||
    kws.has("NEGATE GAS") ||
    tokens.ids.has("eq_gasmask") ||
    passiveEnvDefense.negatesGas ||
    sultanEnvDefense.negatesGas;
  const naEnvDefense = evaluateNewAntiochEnvironmentalInjuryModifiers(
    profile,
    uState,
    catalog
  );
  const negatesShrapnel =
    kws.has("NEGATE SHRAPNEL") ||
    tokens.ids.has("eq_combathelmet") ||
    unitHasCompoundEyesHelmet(profile, catalog) ||
    naEnvDefense.negatesShrapnel;
  const armourSplit = resolveDefenderArmourSplit(state, ruleset, profile);
  const penetratingSaint = findOpposingPenetratingGazeSaint(
    state,
    ruleset,
    profile,
    uState
  );
  const effNonImperviousArmour =
    penetratingSaint && !kws.has("IMPERVIOUS")
      ? 0
      : armourSplit.nonImperviousArmourMod;

  const hasOracle =
    tokens.ids.has("up_oraclebeastcloak") ||
    tokens.names.has("oracle beast cloak");
  const canAffordOracle =
    hasOracle &&
    !unitHasActiveBestialSkinCloak(profile, uState, catalog) &&
    uState.oracleCloakUsedTurn !== state.turn &&
    (hasBrandOfMolochFreeSpell(state, profile.id) ||
      planDefaultSinDeductions(state, ruleset, profile.side, profile.id, 3)
        .canAfford);

  const isAlreadyDown =
    opts?.overrideAlreadyDown ?? uState.flags.includes("down");

  return {
    targetCurrentBlood: uState.markers.blood ?? 0,
    targetCurrentBlessing: uState.markers.blessing ?? 0,
    targetCurrentSin: uState.markers.sin ?? 0,
    targetIsAlreadyDown: isAlreadyDown,
    targetIsActiveInActivation: state.activeActivation?.unitId === profile.id,
    nonImperviousArmourMod: effNonImperviousArmour,
    imperviousArmourMod: armourSplit.imperviousArmourMod,
    manualFlatMod: opts?.manualFlatMod ?? 0,
    targetBlessingSpent: opts?.targetBlessingSpent ?? 0,
    useBloodbath: Boolean(opts?.useBloodbath),
    extraBloodDiceSpent: opts?.extraBloodDiceSpent ?? 0,
    targetNegatesFire: negatesFire,
    targetNegatesGas: negatesGas,
    targetNegatesShrapnel: negatesShrapnel,
    targetIsGolem: isGolem,
    targetHasUnspentTough: hasUnspentTough,
    targetHasStandfast: hasStandfast,
    targetInSoporificSmog: inSoporificSmog,
    oracleBeastCloakUsed: Boolean(
      opts?.oracleBeastCloakUsed && canAffordOracle
    ),
    perversionSinStripped: isDemonic ? opts?.perversionSinStripped ?? 0 : 0,
  };
}

export interface EvaluatedUnitStuntModifiers {
  diceMod: number;
  badges: string[];
  autoPassClimbAndJump: boolean;
  fallInjuryDiceMod: number;
  fallInjuryBadges: string[];
  immuneToFallInjury: boolean;
  negatesDangerousTerrain: boolean;
  actualBlessingSpent: number;
  actualBloodSpent: number;
  actualInfectionSpent: number;
  unholyHymnsApplied: boolean;
  charmOfAcediaActive: boolean;
  blackHeartAvailable: boolean;
  blackHeartApplied: boolean;
  sinDeductions: Array<{ unitId: string; amount: number }>;
}

export function evaluateUnitStuntModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  stuntKind: StuntKind,
  opts?: {
    blessingSpent?: number;
    bloodSpentByOpponent?: number;
    infectionSpentByOpponent?: number;
    manualActionDiceMod?: number;
    useBlackHeart?: boolean;
    sinDeductionsOverride?: ReadonlyArray<{ unitId: string; amount: number }>;
    /** For Ledge Knockdown: evaluated BEFORE triggering Down applies, so false for standing models! */
    overrideIsDown?: boolean;
  }
): EvaluatedUnitStuntModifiers {
  const found = findUnit(state, unitId);
  if (!found) {
    return {
      diceMod: 0,
      badges: [],
      autoPassClimbAndJump: false,
      fallInjuryDiceMod: 0,
      fallInjuryBadges: [],
      immuneToFallInjury: false,
      negatesDangerousTerrain: false,
      actualBlessingSpent: 0,
      actualBloodSpent: 0,
      actualInfectionSpent: 0,
      unholyHymnsApplied: false,
      charmOfAcediaActive: false,
      blackHeartAvailable: false,
      blackHeartApplied: false,
      sinDeductions: [],
    };
  }

  const { profile, state: uState } = found;
  const { catalog } = ruleset;
  const fid = resolveUnitEffectiveFactionId(state, catalog, profile);

  let diceMod = 0;
  const badges: string[] = [];

  const hasMountaineer = unitHasMountaineerKit(profile, catalog);
  const hasAthletic = unitHasAthletic(profile, catalog);
  const hasAgile = unitHasAgile(profile, catalog);
  const hasFourPaws = unitHasFourPaws(profile, catalog);
  const hasLevitate = unitHasLevitate(profile, catalog);
  const hasBlackHeart = unitHasBlackHeart(profile, catalog, fid);

  if (stuntKind === "sheer_climb") {
    const passiveClimb = evaluatePassiveClimbModifiers(profile, catalog);
    if (passiveClimb.diceMod !== 0) {
      diceMod += passiveClimb.diceMod;
      badges.push(...passiveClimb.badges);
    } else if (hasMountaineer) {
      diceMod += 1;
      badges.push("🧗 Mountaineer Kit +1D");
    }
    if (unitHasBoardingAxe(profile, catalog)) {
      diceMod += 1;
      badges.push("🪓 Boarding Axe +1D");
    }
    if (hasAthletic) {
      diceMod += 1;
      badges.push("🏃 Athletic +1D");
    }
    if (hasAgile) {
      diceMod += 1;
      badges.push("🐕 Agile +1D");
    }
    if (hasFourPaws) {
      diceMod += 1;
      badges.push("🐾 Four Paws +1D");
    }
    if (unitHasIronWallSapperCorpsClimbBonus(state, catalog, profile)) {
      diceMod += 1;
      badges.push("⛏ Sapper Corps +1D");
    }
    const pilgrimStunt = evaluatePilgrimStuntModifiers(profile, catalog);
    if (pilgrimStunt.diceMod !== 0) {
      diceMod += pilgrimStunt.diceMod;
      badges.push(...pilgrimStunt.badges);
    }
  } else if (stuntKind === "gap_jump") {
    if (hasAthletic) {
      diceMod += 1;
      badges.push("🏃 Athletic +1D");
    }
    if (hasAgile) {
      diceMod += 1;
      badges.push("🐕 Agile +1D");
    }
    if (hasFourPaws) {
      diceMod += 1;
      badges.push("🐾 Four Paws +1D");
    }
    const pilgrimStunt = evaluatePilgrimStuntModifiers(profile, catalog);
    if (pilgrimStunt.diceMod !== 0) {
      diceMod += pilgrimStunt.diceMod;
      badges.push(...pilgrimStunt.badges);
    }
  } else if (stuntKind === "diving_charge") {
    // Base Diving Charge Risky Success Roll is 2D6 (0D base; Melee stat applies to next Melee Attack, NOT here!)
    if (hasAthletic) {
      diceMod += 1;
      badges.push("🏃 Athletic +1D");
    }
    if (hasAgile) {
      diceMod += 1;
      badges.push("🐕 Agile +1D");
    }
    const pilgrimStunt = evaluatePilgrimStuntModifiers(profile, catalog);
    if (pilgrimStunt.diceMod !== 0) {
      diceMod += pilgrimStunt.diceMod;
      badges.push(...pilgrimStunt.badges);
    }
  }

  const isSuccessRollStunt = stuntKind !== "falling_injury";
  const hymnsMatch = isSuccessRollStunt
    ? findOpposingUnholyHymnsBearer(state, ruleset, unitId)
    : null;
  const unholyHymnsApplied = Boolean(
    hymnsMatch || (isSuccessRollStunt && isWithinOpposingChoristerAura(state, ruleset, unitId))
  );
  if (unholyHymnsApplied) {
    diceMod -= 1;
    badges.push(
      hymnsMatch && hymnsMatch.radiusInches > 8.0
        ? '🎵 Unholy Hymns (Mounting Madness ≤12") −1D'
        : '🎵 Unholy Hymns (≤8") −1D'
    );
  }
  if (isSuccessRollStunt) {
    const staffBonus = evaluateBlasphemousStaffRollBonus(
      profile,
      catalog,
      stuntKind === "sheer_climb"
        ? "climb"
        : stuntKind === "gap_jump"
        ? "jump"
        : stuntKind === "diving_charge"
        ? "diving_charge"
        : stuntKind === "dangerous_terrain"
        ? "dangerous_terrain"
        : "ledge_save"
    );
    if (staffBonus.diceMod !== 0 && staffBonus.badge) {
      diceMod += staffBonus.diceMod;
      badges.push(staffBonus.badge);
    }
    const lustPenalty = evaluateCourtOtherSinsSuccessRollPenalty(
      state,
      ruleset,
      profile,
      uState
    );
    if (lustPenalty) {
      diceMod += lustPenalty.value;
      badges.push(`💋 ${lustPenalty.label} −1D`);
    }
    const buzzBearer = findOpposingMaddeningBuzzingBearer(state, ruleset, unitId);
    if (buzzBearer) {
      badges.push(`🪰 Maddening Buzzing (≤8" [${buzzBearer.code}]) RISKY`);
    }
    const dreadBearer = findOpposingDreadHarmonyBearer(state, ruleset, unitId);
    if (dreadBearer) {
      badges.push(`🔔 Dread Harmony (≤8" [${dreadBearer.code}]) RISKY`);
    }
    if (isUnitSufferingBlessedFlockGuidanceRisky(state, ruleset, unitId)) {
      badges.push('⚠ Guidance >6" RISKY');
    }
  }

  const charmOfAcediaActive = Boolean(
    isSuccessRollStunt &&
      state.activeActivation?.unitId === unitId &&
      state.activeActivation.charmOfAcediaPending
  );

  const isDown = opts?.overrideIsDown ?? uState.flags.includes("down");
  if (isDown && !unitHasGures(profile, catalog)) {
    diceMod -= 1;
    badges.push("⬇ Down −1D");
  }
  if (uState.flags.includes("shell_shocked")) {
    diceMod -= 1;
    badges.push("💥 Shell-shocked −1D");
  }

  const bhCheck =
    isSuccessRollStunt && !charmOfAcediaActive && hasBlackHeart
      ? canCastGoeticSpell(state, ruleset, unitId, "up_goetic_greed_blackheart")
      : null;
  const sinDonors = bhCheck?.donors ?? [];
  const blackHeartAvailable = Boolean(bhCheck?.canCast);
  let blackHeartApplied = false;
  let sinDeductions: Array<{ unitId: string; amount: number; markerId?: "sin" | "blood" }> = [];
  if (opts?.useBlackHeart && blackHeartAvailable && bhCheck) {
    blackHeartApplied = true;
    diceMod += 1;
    if (bhCheck.freeByBrandOfMoloch) {
      badges.push("🖤 Black Heart (FREE • Brand of Moloch) +1D");
    } else {
      const fuelWord = bhCheck.fuelKind === "blood" ? "Blood" : "Sin";
      badges.push(`🖤 Black Heart (1 ${fuelWord}) +1D`);
      const preferredAlloc: Record<string, number> = {};
      for (const d of opts.sinDeductionsOverride ?? []) {
        if (d.amount > 0) {
          preferredAlloc[d.unitId] =
            (preferredAlloc[d.unitId] ?? 0) + Math.round(d.amount);
        }
      }
      const reconciled = reconcileSinDonorAllocation(
        sinDonors,
        1,
        Object.keys(preferredAlloc).length > 0 ? preferredAlloc : undefined
      );
      sinDeductions = sinAllocationMapToDeductions(sinDonors, reconciled);
    }
  }

  const actualBlessingSpent = Math.max(
    0,
    Math.min(
      uState.markers.blessing ?? 0,
      Math.round(opts?.blessingSpent ?? 0)
    )
  );
  if (actualBlessingSpent > 0) {
    diceMod += actualBlessingSpent;
    badges.push(`✨ Blessing +${actualBlessingSpent}D`);
  }

  const stuntPools = getOpponentSpendableSuccessRollPools({
    state,
    profile,
    uState,
    catalog,
    isMeleeAttack: false,
  });
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const stuntSpend = resolveOpponentSuccessRollMarkerSpend({
    pools: stuntPools,
    requestedBlood: opts?.bloodSpentByOpponent,
    requestedInfection: opts?.infectionSpentByOpponent,
    oppHasOverindulgence: sideHasOverindulgence(state, catalog, oppSide),
  });
  const actualBloodSpent = stuntSpend.bloodSpent;
  const actualInfectionSpent = stuntSpend.infectionSpent;
  if (actualBloodSpent > 0) {
    diceMod -= actualBloodSpent;
    badges.push(`🩸 Blood −${actualBloodSpent}D`);
  }
  if (actualInfectionSpent > 0) {
    diceMod -= actualInfectionSpent;
    badges.push(`☣ Infect −${actualInfectionSpent}D`);
  }

  const manualMod = Math.round(opts?.manualActionDiceMod ?? 0);
  if (manualMod !== 0) {
    diceMod += manualMod;
    badges.push(`Manual ${manualMod > 0 ? `+${manualMod}` : manualMod}D`);
  }

  let fallInjuryDiceMod = 0;
  const fallInjuryBadges: string[] = [];
  if (hasAthletic) {
    fallInjuryDiceMod -= 1;
    fallInjuryBadges.push("🏃 Athletic −1 INJURY DICE");
  }
  if (hasFourPaws) {
    fallInjuryDiceMod -= 1;
    fallInjuryBadges.push("🐾 Four Paws −1 INJURY DICE");
  }
  const passiveFall = evaluatePassiveEnvironmentalInjuryModifiers(
    profile,
    catalog,
    { hasFire: false, hasGas: false }
  );
  fallInjuryDiceMod += passiveFall.injuryDiceMod;
  fallInjuryBadges.push(...passiveFall.badges);
  for (const bgTerm of evaluateBlackGrailInjuryModifiers(profile, catalog)) {
    fallInjuryDiceMod += bgTerm.value;
    fallInjuryBadges.push(`${bgTerm.label} ${bgTerm.value} InjD`);
  }
  const hereticEnv = evaluateHereticEnvironmentalInjuryModifiers(
    state,
    ruleset,
    profile,
    uState
  );
  if (hereticEnv.injuryDiceMod !== 0) {
    fallInjuryDiceMod += hereticEnv.injuryDiceMod;
    fallInjuryBadges.push(...hereticEnv.badges);
  }
  if (unitHasMartyrPenitent(profile, catalog)) {
    fallInjuryDiceMod -= 1;
    fallInjuryBadges.push("Martyr Penitent −1 InjD");
  }

  const immuneToFallInjury = unitIsImmuneToFallInjury(state, ruleset, profile);
  if (immuneToFallInjury) {
    fallInjuryBadges.push("🪽 Fall Injury Immune");
  }
  const negatesDangerousTerrain = unitNegatesDangerousTerrain(
    state,
    ruleset,
    profile
  );

  return {
    diceMod,
    badges,
    autoPassClimbAndJump: hasLevitate,
    fallInjuryDiceMod,
    fallInjuryBadges,
    immuneToFallInjury,
    negatesDangerousTerrain,
    actualBlessingSpent,
    actualBloodSpent,
    actualInfectionSpent,
    unholyHymnsApplied,
    charmOfAcediaActive,
    blackHeartAvailable,
    blackHeartApplied,
    sinDeductions,
  };
}

/* ============================================================================
 * Diving Charge Eligibility Checker (Fix #5: Base-of-Drop `<= 1.0"` & Perched FLYING)
 * ========================================================================== */

export interface DivingChargeEligibility {
  eligible: boolean;
  dropInches: number;
  landingPos: Point2D;
  landingZ: number;
  targetIdsWithinMelee: string[];
  targetLabels: string[];
  isPerchedFlyer: boolean;
}

export function checkDivingChargeEligibility(
  state: MatchState,
  ruleset: RulesetConstants,
  chargerId: string,
  input: {
    dropInches: number;
    fallLandingPos: Point2D;
    fallLandingZ: number;
    chargerRot?: number;
    forceChargeContext?: boolean;
  }
): DivingChargeEligibility {
  const found = findUnit(state, chargerId);
  if (!found) {
    return {
      eligible: false,
      dropInches: input.dropInches,
      landingPos: input.fallLandingPos,
      landingZ: input.fallLandingZ,
      targetIdsWithinMelee: [],
      targetLabels: [],
      isPerchedFlyer: false,
    };
  }

  const { profile: chargerProfile, state: chargerState } = found;
  const act =
    state.activeActivation?.unitId === chargerId ? state.activeActivation : null;
  const isCharging =
    Boolean(input.forceChargeContext) ||
    act?.movementSlot === "charge" ||
    act?.activeDragMode === "charge";

  const minDrop =
    ruleset.movement.divingChargeMinDropInches ??
    ruleset.movement.fallMinDropInches ??
    3.0;
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  const isPerchedFlyer = unitIsImmuneToFallInjury(
    state,
    ruleset,
    chargerProfile
  );

  if (!isCharging || input.dropInches < minDrop - 1e-4) {
    return {
      eligible: false,
      dropInches: input.dropInches,
      landingPos: input.fallLandingPos,
      landingZ: input.fallLandingZ,
      targetIdsWithinMelee: [],
      targetLabels: [],
      isPerchedFlyer,
    };
  }

  const oppSide: Side = chargerProfile.side === "south" ? "north" : "south";
  const declaredSet =
    act && act.chargeTargetIds.length > 0
      ? new Set(act.chargeTargetIds)
      : null;

  const rot = input.chargerRot ?? chargerState.rot;
  const targetIdsWithinMelee: string[] = [];
  const targetLabels: string[] = [];

  for (const enemy of state.rosters[oppSide].profiles) {
    if (declaredSet && !declaredSet.has(enemy.id)) continue;
    const eState = state.units[enemy.id];
    if (!eState || isUnitNonBlocking(eState, ruleset.statusFlags)) continue;

    // Fix #5: Measure strictly from `fallLandingPos` right at the base of the >= 3.0" drop!
    const g2 = measureBaseEdgeGap2D(
      {
        center: input.fallLandingPos,
        rot,
        base: chargerProfile.base,
      },
      {
        center: { x: eState.x, y: eState.y },
        rot: eState.rot,
        base: enemy.base,
      }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, input.fallLandingZ, eState.z);
    if (g3 <= meleeRange + 1e-4) {
      targetIdsWithinMelee.push(enemy.id);
      targetLabels.push(`[${enemy.code}] ${enemy.name}`);
    }
  }

  return {
    eligible: targetIdsWithinMelee.length > 0,
    dropInches: input.dropInches,
    landingPos: input.fallLandingPos,
    landingZ: input.fallLandingZ,
    targetIdsWithinMelee,
    targetLabels,
    isPerchedFlyer,
  };
}

/* ============================================================================
 * High-Level v1.1 Stunt Executors
 * ========================================================================== */

function applyNewAntiochStuntPostGuards(
  outcome: ResolvedStuntOutcome,
  profile: UnitProfile,
  catalog: RulesetCatalog,
  uState?: MatchState["units"][string],
  infectionSpentForAction = 0,
  state?: MatchState,
  unitId?: string
): ResolvedStuntOutcome {
  let result = outcome;
  if (infectionSpentForAction > 0) {
    result = {
      ...result,
      markerDeltas: {
        ...result.markerDeltas,
        infection: (result.markerDeltas.infection ?? 0) - infectionSpentForAction,
      },
    };
  }
  // War Prophet / Lazarist Prophet `Memento Mori`: first OoA on Injury Table -> No Effect
  if (
    uState &&
    result.addFlags.includes("ooa") &&
    unitHasUnusedMementoMori(profile, uState, catalog)
  ) {
    result = {
      ...result,
      addFlags: [
        ...result.addFlags.filter((f) => f !== "ooa"),
        "memento_mori_spent",
      ],
      endsActivation: false,
      notes: [
        ...result.notes,
        "Memento Mori: first Out of Action treated as No Effect",
      ],
    };
  }
  // Éire Rangers `Berserker` & Sacred Affliction `Wrath of God`: BLOOD MARKERS are never placed from any source
  if (
    unitHasEireBerserker(profile, catalog) ||
    unitHasPilgrimBloodMarkerImmunity(profile, catalog)
  ) {
    const markerDeltas = { ...result.markerDeltas };
    if ((markerDeltas.blood ?? 0) > 0) {
      delete markerDeltas.blood;
    }
    result = {
      ...result,
      markerDeltas,
      ...(result.extraAlreadyDownBloodFromTrigger
        ? { extraAlreadyDownBloodFromTrigger: 0 }
        : {}),
    };
  } else if (
    uState &&
    (result.markerDeltas.blood ?? 0) > 0 &&
    unitHasActiveSacrificialLamb(profile, uState, catalog)
  ) {
    const markerDeltas = { ...result.markerDeltas };
    const curB = markerDeltas.blood ?? 0;
    if (curB <= 1) delete markerDeltas.blood;
    else markerDeltas.blood = curB - 1;
    result = {
      ...result,
      markerDeltas,
      addFlags: result.addFlags.includes("sacrificial_lamb_spent")
        ? result.addFlags
        : [...result.addFlags, "sacrificial_lamb_spent"],
      notes: [
        ...result.notes,
        "Warded by Blood (Sacrificial Lamb): ignored first 1 Blood Marker",
      ],
    };
  }
  // Papal States `Supreme Pontiff's Crucifix` & Bank of Mammon `Plutocracy` (joint activation only):
  // failed Risky Success Rolls do not end Activation (still ends if the model was knocked Down or OoA)
  if (
    result.endsActivation &&
    !result.addFlags.includes("down") &&
    !result.addFlags.includes("ooa")
  ) {
    if (state && unitId && isActiveJointActivationNonRisky(state, unitId)) {
      result = {
        ...result,
        endsActivation: false,
        notes: [
          ...result.notes,
          "Plutocracy (Joint Activation): Risky roll treated as normal Success Roll",
        ],
      };
    } else if (unitHasSupremePontiffsCrucifix(profile, catalog)) {
      result = {
        ...result,
        endsActivation: false,
        notes: [
          ...result.notes,
          "Supreme Pontiff's Crucifix: failed Risky roll does not end Activation",
        ],
      };
    }
  }
  const diceBits: string[] = [];
  if (result.actionRoll && result.actionRoll.allDice.length > 0) {
    const b = formatDiceRollBreakdown({
      allDice: result.actionRoll.allDice,
      poolDesc: result.actionRoll.poolSummary,
      total: result.actionRoll.keptSum,
      mode: "action",
    });
    if (b) diceBits.push(b);
  }
  if (result.injuryResult && result.injuryResult.allDice.length > 0) {
    const b = formatDiceRollBreakdown({
      allDice: result.injuryResult.allDice,
      netDiceDiff: result.injuryResult.totalInjuryDiceMod,
      poolDesc: result.injuryResult.poolSummary,
      total: result.injuryResult.total,
      mode: result.injuryResult.poolSummary.toLowerCase().includes("bloodbath")
        ? "bloodbath"
        : "injury",
    });
    if (b) diceBits.push(`Inj ${b}`);
  }
  if (diceBits.length > 0 && !result.summary.includes("[")) {
    result = {
      ...result,
      summary: `${result.summary} (${diceBits.join(" | ")})`,
    };
  }
  return result;
}

export function executeV1SheerClimb(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  climbEvent: ClimbEvent,
  opts?: StuntRollOptions
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  if (!found) return null;
  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "sheer_climb",
    opts
  );
  return applyNewAntiochStuntPostGuards(
    resolveSheerClimbStunt({
      rulesetDice: ruleset.dice,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      climbEvent,
      actionDiceMod: mods.diceMod,
      autoPassClimbAndJump: mods.autoPassClimbAndJump,
      bloodSpentForAction: mods.actualBloodSpent,
      blessingSpentForAction: mods.actualBlessingSpent,
      manualActionDice: opts?.manualActionDice,
      fixedActionDieValues: opts?.fixedActionDieValues,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

export function executeV1GapJump(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  gapEvent: GapJumpEvent,
  opts?: StuntRollOptions & { failedFallSide?: "takeoff" | "landing" }
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "gap_jump",
    opts
  );
  return applyNewAntiochStuntPostGuards(
    resolveGapJumpStunt({
      rulesetDice: ruleset.dice,
      movementRules: ruleset.movement,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      gapEvent,
      actionDiceMod: mods.diceMod,
      autoPassClimbAndJump: mods.autoPassClimbAndJump,
      immuneToFallInjury: mods.immuneToFallInjury,
      traitFallInjuryDiceMod: mods.fallInjuryDiceMod,
      manualInjuryDiceMod: opts?.manualInjuryDiceMod,
      failedFallSide: opts?.failedFallSide,
      bloodSpentForAction: mods.actualBloodSpent,
      blessingSpentForAction: mods.actualBlessingSpent,
      defense,
      manualActionDice: opts?.manualActionDice,
      fixedActionDieValues: opts?.fixedActionDieValues,
      manualFallInjuryDice: opts?.manualInjuryDice,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

export function executeV1FallingInjury(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  fallSpec: {
    dropInches: number;
    fallLandingPos?: Point2D;
    fallLandingZ?: number;
    spentInchesAtDrop?: number;
  },
  opts?: StuntRollOptions & { overrideAlreadyDown?: boolean }
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    overrideAlreadyDown: opts?.overrideAlreadyDown,
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "falling_injury",
    opts
  );
  return applyNewAntiochStuntPostGuards(
    resolveFallingInjuryStunt({
      rulesetDice: ruleset.dice,
      movementRules: ruleset.movement,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      dropInches: fallSpec.dropInches,
      fallLandingPos: fallSpec.fallLandingPos,
      fallLandingZ: fallSpec.fallLandingZ,
      spentInchesAtDrop: fallSpec.spentInchesAtDrop,
      immuneToFallInjury: mods.immuneToFallInjury,
      traitFallInjuryDiceMod: mods.fallInjuryDiceMod,
      manualInjuryDiceMod: opts?.manualInjuryDiceMod,
      defense,
      manualInjuryDice: opts?.manualInjuryDice,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

export function executeV1DivingCharge(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  diveSpec: {
    dropInches: number;
    landingPos: Point2D;
    landingZ: number;
    spentInchesAtLanding?: number;
  },
  opts?: StuntRollOptions
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "diving_charge",
    opts
  );
  const autoSuccessByCharm = mods.charmOfAcediaActive;
  const extraMarkerDeductions =
    !autoSuccessByCharm && mods.blackHeartApplied && mods.sinDeductions.length > 0
      ? mods.sinDeductions.map((d) => ({
          unitId: d.unitId,
          markerId: (d as { markerId?: string }).markerId ?? "sin",
          amount: d.amount,
        }))
      : undefined;
  return applyNewAntiochStuntPostGuards(
    resolveDivingChargeStunt({
      rulesetDice: ruleset.dice,
      movementRules: ruleset.movement,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      dropInches: diveSpec.dropInches,
      landingPos: diveSpec.landingPos,
      landingZ: diveSpec.landingZ,
      spentInchesAtLanding: diveSpec.spentInchesAtLanding,
      actionDiceMod: mods.diceMod,
      autoSuccessByCharm,
      immuneToFallInjury: mods.immuneToFallInjury,
      traitFallInjuryDiceMod: mods.fallInjuryDiceMod,
      manualInjuryDiceMod: opts?.manualInjuryDiceMod,
      bloodSpentForAction: mods.actualBloodSpent,
      blessingSpentForAction: mods.actualBlessingSpent,
      extraMarkerDeductions,
      defense,
      manualActionDice: opts?.manualActionDice,
      fixedActionDieValues: opts?.fixedActionDieValues,
      manualFallInjuryDice: opts?.manualInjuryDice,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

export function executeV1LedgeKnockdown(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  ledge: LedgeDropProximity,
  opts?: StuntRollOptions & {
    applyTriggeringDownDirectly?: boolean;
    /** Current blood on target right before Ledge check (accounting for any blood spent/dealt in the triggering hit). */
    currentBloodOverride?: number;
    currentBlessingOverride?: number;
    currentSinOverride?: number;
  }
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const wasAlreadyDown = found?.state.flags.includes("down") ?? false;
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    overrideAlreadyDown: wasAlreadyDown,
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  if (typeof opts?.currentBloodOverride === "number") {
    defense.targetCurrentBlood = Math.max(0, opts.currentBloodOverride);
  }
  if (typeof opts?.currentBlessingOverride === "number") {
    defense.targetCurrentBlessing = Math.max(0, opts.currentBlessingOverride);
  }
  if (typeof opts?.currentSinOverride === "number") {
    defense.targetCurrentSin = Math.max(0, opts.currentSinOverride);
  }

  // Rulebook p. 23: Ledge save is rolled BEFORE the model is marked Down -> overrideIsDown = wasAlreadyDown (false for standing models!)
  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "ledge_knockdown",
    {
      ...opts,
      overrideIsDown: wasAlreadyDown,
    }
  );

  return applyNewAntiochStuntPostGuards(
    resolveLedgeKnockdownStunt({
      rulesetDice: ruleset.dice,
      movementRules: ruleset.movement,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      ledge,
      actionDiceMod: mods.diceMod,
      immuneToFallInjury: mods.immuneToFallInjury,
      traitFallInjuryDiceMod: mods.fallInjuryDiceMod,
      manualFallInjuryDiceMod: opts?.manualInjuryDiceMod,
      bloodSpentForSave: mods.actualBloodSpent,
      blessingSpentForSave: mods.actualBlessingSpent,
      applyTriggeringDownDirectly: opts?.applyTriggeringDownDirectly,
      defenseBeforeTriggeringDown: defense,
      manualLedgeSaveDice: opts?.manualActionDice,
      manualFallInjuryDice: opts?.manualInjuryDice,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

export function executeV1DangerousTerrain(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  hazard: DangerousTerrainEvent,
  triggerPhase: "activation_start" | "move_entry",
  opts?: StuntRollOptions
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  const mods = evaluateUnitStuntModifiers(
    state,
    ruleset,
    unitId,
    "dangerous_terrain",
    opts
  );
  const passiveHazard = evaluatePassiveEnvironmentalInjuryModifiers(
    found.profile,
    ruleset.catalog,
    { hasFire: hazard.hasFire, hasGas: hazard.hasGas }
  );
  const sultanHazard = evaluateIronSultanateEnvironmentalInjuryModifiers(
    found.profile,
    ruleset.catalog,
    { hasFire: hazard.hasFire, hasGas: hazard.hasGas }
  );
  const naHazard = evaluateNewAntiochEnvironmentalInjuryModifiers(
    found.profile,
    found.state,
    ruleset.catalog,
    { hasShrapnel: Boolean((hazard as { hasShrapnel?: boolean }).hasShrapnel) }
  );
  return applyNewAntiochStuntPostGuards(
    resolveDangerousTerrainStunt({
      rulesetDice: ruleset.dice,
      actorLabel: `[${found.profile.code}] ${found.profile.name}`,
      turn: state.turn,
      hazard,
      triggerPhase,
      actionDiceMod: mods.diceMod,
      negatesDangerousTerrain: mods.negatesDangerousTerrain,
      manualInjuryDiceMod:
        Math.round(opts?.manualInjuryDiceMod ?? 0) +
        passiveHazard.injuryDiceMod +
        sultanHazard.injuryDiceMod +
        naHazard.injuryDiceMod,
      bloodSpentForAction: mods.actualBloodSpent,
      blessingSpentForAction: mods.actualBlessingSpent,
      defense,
      manualActionDice: opts?.manualActionDice,
      fixedActionDieValues: opts?.fixedActionDieValues,
      manualInjuryDice: opts?.manualInjuryDice,
      rng: opts?.rng,
    }),
    found.profile,
    ruleset.catalog,
    found.state,
    mods.actualInfectionSpent,
    state,
    unitId
  );
}

/**
 * Un-keyworded Environmental Injury Roll (e.g. Scenario VIII *From Below*
 * Volatile Reaction at End of Activation or on Forced Move into a non-empty Ichor Pit):
 * - Applies normal Armour, passive environmental Injury modifiers, `TOUGH`, `GOLEM`,
 *   `Down`-on-`Down` (+2 Blood), `Memento Mori`, and Ledge-Fall check if knocked `Down`.
 * - Carries 0 weapon damage keywords (`FIRE`/`GAS`/`SHRAPNEL`/`IGNORE ARMOUR` = false).
 * - `NEGATE DANGEROUS TERRAIN` does NOT bypass it.
 */
export function executeV1VolatileReactionInjury(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  sourceLabel = "Volatile Reaction (Ichor Pit)",
  opts?: StuntRollOptions
): ResolvedStuntOutcome | null {
  const found = findUnit(state, unitId);
  const defense = buildEnvironmentalTargetDefenseSpec(state, ruleset, unitId, {
    targetBlessingSpent: opts?.targetBlessingSpentForInjury,
    useBloodbath: opts?.useBloodbathOnInjury,
    extraBloodDiceSpent: opts?.extraBloodDiceSpentForInjury,
    manualFlatMod: opts?.manualInjuryFlatMod,
    oracleBeastCloakUsed: opts?.oracleBeastCloakUsed,
    perversionSinStripped: opts?.perversionSinStripped,
  });
  if (!found || !defense) return null;

  const { profile, state: uState } = found;
  const { catalog } = ruleset;
  const passiveEnv = evaluatePassiveEnvironmentalInjuryModifiers(profile, catalog, {
    hasFire: false,
    hasGas: false,
  });
  const sultanEnv = evaluateIronSultanateEnvironmentalInjuryModifiers(
    profile,
    catalog,
    { hasFire: false, hasGas: false }
  );
  const naEnv = evaluateNewAntiochEnvironmentalInjuryModifiers(
    profile,
    uState,
    catalog,
    { hasShrapnel: false }
  );
  const hereticEnv = evaluateHereticEnvironmentalInjuryModifiers(
    state,
    ruleset,
    profile,
    uState
  );
  const bgMod = evaluateBlackGrailInjuryModifiers(profile, catalog).reduce(
    (s, t) => s + t.value,
    0
  );
  const martyrMod = unitHasMartyrPenitent(profile, catalog) ? -1 : 0;

  const baseInjuryDiceMod =
    Math.round(opts?.manualInjuryDiceMod ?? 0) +
    passiveEnv.injuryDiceMod +
    sultanEnv.injuryDiceMod +
    naEnv.injuryDiceMod +
    hereticEnv.injuryDiceMod +
    bgMod +
    martyrMod;

  const modBreakdown = computeNetInjuryModifier({
    rulesetDice: ruleset.dice,
    nonImperviousArmourMod: defense.nonImperviousArmourMod,
    imperviousArmourMod: defense.imperviousArmourMod,
    ignoreArmour: false,
    armourPiercingCount: 0,
    weaponFlatMod: 0,
    defenderReactionFlatMod: defense.defenderReactionFlatMod,
    manualFlatMod: defense.manualFlatMod,
  });

  const injury = resolveTargetInjury({
    rulesetDice: ruleset.dice,
    targetCurrentBlood: defense.targetCurrentBlood,
    targetCurrentBlessing: defense.targetCurrentBlessing,
    targetCurrentSin: defense.targetCurrentSin,
    targetIsAlreadyDown: defense.targetIsAlreadyDown,
    targetIsActiveInActivation: defense.targetIsActiveInActivation,
    useBloodbath: Boolean(defense.useBloodbath),
    extraBloodDiceSpent: defense.extraBloodDiceSpent ?? 0,
    targetBlessingSpent: defense.targetBlessingSpent ?? 0,
    baseInjuryDiceMod,
    netFlatMod: modBreakdown.netFlatMod,
    hasFire: false,
    hasGas: false,
    hasShrapnel: false,
    targetNegatesFire: defense.targetNegatesFire,
    targetNegatesGas: defense.targetNegatesGas,
    targetNegatesShrapnel: defense.targetNegatesShrapnel,
    targetIsGolem: defense.targetIsGolem,
    targetHasUnspentTough: defense.targetHasUnspentTough,
    targetHasStandfast: defense.targetHasStandfast,
    targetInSoporificSmog: defense.targetInSoporificSmog,
    naamahriteMinorAsNoEffect: defense.naamahriteMinorAsNoEffect,
    oracleBeastCloakUsed: defense.oracleBeastCloakUsed,
    perversionSinStripped: defense.perversionSinStripped,
    manualInjuryDice: opts?.manualInjuryDice,
    rng: opts?.rng,
  });

  const markerDeltas: Record<string, number> = {};
  const addFlags: string[] = [];
  if (injury.bloodSpentFromTarget > 0) {
    markerDeltas.blood = (markerDeltas.blood ?? 0) - injury.bloodSpentFromTarget;
  }
  if (injury.blessingSpentFromTarget > 0) {
    markerDeltas.blessing =
      (markerDeltas.blessing ?? 0) - injury.blessingSpentFromTarget;
  }
  if (injury.perversionSinStripped > 0) {
    markerDeltas.sin = (markerDeltas.sin ?? 0) - injury.perversionSinStripped;
  }
  if (injury.finalBloodPlacedOnTarget > 0) {
    markerDeltas.blood =
      (markerDeltas.blood ?? 0) + injury.finalBloodPlacedOnTarget;
  }
  if (defense.oracleBeastCloakUsed) {
    markerDeltas.sin = (markerDeltas.sin ?? 0) - 3;
  }
  for (const k of Object.keys(markerDeltas)) {
    if (markerDeltas[k] === 0) delete markerDeltas[k];
  }
  if (injury.spendsToughFlag) addFlags.push("tough_spent");
  if (injury.appliesDownFlag) addFlags.push("down");
  if (injury.appliesOoaFlag) addFlags.push("ooa");
  const endsActivation =
    defense.targetIsActiveInActivation &&
    (injury.appliesDownFlag || injury.appliesOoaFlag || injury.endsTargetActivation);
  if (endsActivation && !addFlags.includes("activated")) {
    addFlags.push("activated");
  }

  const rollLogEntries =
    injury.allDice.length > 0
      ? [
          {
            id: `volatile_inj_${Date.now().toString(36)}_${Math.random()
              .toString(36)
              .slice(2, 7)}`,
            timestamp: Date.now(),
            turn: Math.max(1, Math.round(state.turn)),
            mode: (injury.keepCount >= 3 ? "bloodbath" : "injury") as
              | "injury"
              | "bloodbath",
            actorLabel: `[${profile.code}] ${profile.name} • ${sourceLabel}`.slice(
              0,
              220
            ),
            diceMod: injury.totalInjuryDiceMod,
            armourMod: Math.round(modBreakdown.survivingArmourMod),
            flatMod:
              Math.round(defense.defenderReactionFlatMod ?? 0) +
              Math.round(defense.manualFlatMod ?? 0),
            allDice: injury.allDice.map((d) => ({ ...d })),
            keptSum: injury.keptSum,
            total: injury.total,
            outcome: (injury.finalOutcome === "OUT_OF_ACTION"
              ? "OUT_OF_ACTION"
              : injury.finalOutcome === "DOWN"
              ? "DOWN"
              : injury.finalOutcome === "MINOR_HIT"
              ? "MINOR_HIT"
              : "NO_EFFECT") as
              | "NO_EFFECT"
              | "MINOR_HIT"
              | "DOWN"
              | "OUT_OF_ACTION",
            outcomeLabel: injury.outcomeLabel,
          },
        ]
      : [];

  let outcome = applyNewAntiochStuntPostGuards(
    {
      kind: "dangerous_terrain",
      passed: !injury.appliesDownFlag && !injury.appliesOoaFlag,
      skippedRoll: false,
      actionRoll: null,
      injuryResult: injury,
      relocateTo: null,
      markerDeltas,
      addFlags,
      removeFlags: [],
      ...(defense.oracleBeastCloakUsed
        ? { setOracleCloakUsedTurn: Math.max(1, Math.round(state.turn)) }
        : {}),
      setsDivingChargeBonusPending: false,
      endsActivation,
      summary: `${sourceLabel}: ${injury.outcomeLabel}${
        injury.finalBloodPlacedOnTarget > 0
          ? ` (+${injury.finalBloodPlacedOnTarget} Blood)`
          : ""
      }`,
      notes: [
        `${sourceLabel}: rolled ${injury.total} (${injury.outcomeLabel})`,
        ...injury.notes,
      ],
      rollLogEntries,
    },
    profile,
    catalog,
    uState,
    0
  );

  // If the Injury Roll newly knocks the model Down (not OoA) while near a >= 3" ledge, check Ledge Fall
  if (
    outcome.addFlags.includes("down") &&
    !outcome.addFlags.includes("ooa") &&
    !uState.flags.includes("down")
  ) {
    const uPos = { x: uState.x, y: uState.y, z: uState.z, rot: uState.rot };
    const uEffH = getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags);
    const uBlockers = [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ]
      .filter((p) => p.id !== unitId)
      .map((p) => ({ p, s: state.units[p.id] }))
      .filter(
        (x): x is { p: typeof x.p; s: NonNullable<typeof x.s> } =>
          Boolean(x.s) && !isUnitNonBlocking(x.s, ruleset.statusFlags)
      )
      .map(({ p, s }) => ({
        id: p.id,
        side: p.side,
        center: { x: s.x, y: s.y },
        rot: s.rot,
        base: p.base,
        z: s.z,
        effHeight: getEffectiveSilhouetteHeight(p, s, ruleset.statusFlags),
      }));
    const ledge = sanitizeLedgeDropOffLanding({
      ledge: detectLedgeDropOffProximity({
        unitPos: uPos,
        base: profile.base,
        effHeight: uEffH,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: uBlockers,
        board: state.board,
      }),
      unitPos: uPos,
      base: profile.base,
      effHeight: uEffH,
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers: uBlockers,
      board: state.board,
    });
    if (ledge) {
      const ledgeRes = executeV1LedgeKnockdown(state, ruleset, unitId, ledge, {
        rng: opts?.rng,
        applyTriggeringDownDirectly: false,
        currentBloodOverride: Math.max(
          0,
          (uState.markers.blood ?? 0) + (outcome.markerDeltas.blood ?? 0)
        ),
      });
      if (ledgeRes) {
        const mergedDeltas: Record<string, number> = { ...outcome.markerDeltas };
        for (const [k, v] of Object.entries(ledgeRes.markerDeltas)) {
          mergedDeltas[k] = (mergedDeltas[k] ?? 0) + v;
          if (mergedDeltas[k] === 0) delete mergedDeltas[k];
        }
        if (ledgeRes.extraAlreadyDownBloodFromTrigger) {
          mergedDeltas.blood =
            (mergedDeltas.blood ?? 0) + ledgeRes.extraAlreadyDownBloodFromTrigger;
        }
        const mergedFlags = Array.from(
          new Set([...outcome.addFlags, ...ledgeRes.addFlags])
        );
        outcome = {
          ...outcome,
          markerDeltas: mergedDeltas,
          addFlags: mergedFlags,
          relocateTo: ledgeRes.relocateTo ?? outcome.relocateTo,
          notes: [...outcome.notes, ...ledgeRes.notes],
          rollLogEntries: [...outcome.rollLogEntries, ...ledgeRes.rollLogEntries],
          summary: `${outcome.summary} • ${ledgeRes.summary}`,
        };
      }
    }
  }

  return outcome;
}
