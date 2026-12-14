import type { DiceRulesConfig } from "./types";

/* ============================================================================
 * Pure Closed-Form Dice Pool Combinatorics (Zero Monte Carlo, Exact Rational/Float64)
 * ----------------------------------------------------------------------------
 * Supports k-best / k-worst of N D6 sums for k in {1, 2, 3, 4}:
 *   k = 1: Torture Instrument Injury (1D6)
 *   k = 2: Standard Action / Injury (2D6) or Torture Instrument + Bloodbath (2D6)
 *   k = 3: Bloodbath (3D6) or DEADLY (3D6)
 *   k = 4: DEADLY + Bloodbath (4D6)
 * ========================================================================== */

export type KeepDiceCount = 1 | 2 | 3 | 4;

export const MAX_COMBINATORICS_DICE_MOD = 12;

const FACTORIALS: readonly number[] = (() => {
  const f = [1];
  for (let i = 1; i <= 20; i++) {
    f.push(f[i - 1] * i);
  }
  return f;
})();

const PMF_CACHE = new Map<string, ReadonlyMap<number, number>>();

function clampDiceMod(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(
    -MAX_COMBINATORICS_DICE_MOD,
    Math.min(MAX_COMBINATORICS_DICE_MOD, Math.round(raw))
  );
}

/**
 * Exact probability mass function P(KeptSum = s) for rolling `N = keepCount + |signedDiceMod|`
 * fair D6 dice and summing the `keepCount` highest (`signedDiceMod >= 0`) or lowest (`signedDiceMod < 0`).
 *
 * Enumerates the C(N + 5, 5) 6-face count compositions (c1..c6) with exact multinomial weights
 * and memoizes every `(keepCount, signedDiceMod)` pair (<0.05ms cold, <0.001ms cached).
 */
export function getOrderStatSumPmf(
  keepCount: KeepDiceCount,
  signedDiceMod: number
): ReadonlyMap<number, number> {
  const k = Math.max(1, Math.min(4, Math.round(keepCount))) as KeepDiceCount;
  const mod = clampDiceMod(signedDiceMod);
  const cacheKey = `${k}:${mod}`;
  const cached = PMF_CACHE.get(cacheKey);
  if (cached) return cached;

  const totalDice = k + Math.abs(mod);
  const keepHighest = mod >= 0;
  const totalFact = FACTORIALS[totalDice];
  const invTotalOutcomes = Math.pow(6, -totalDice);

  const pmf = new Map<number, number>();
  const counts = [0, 0, 0, 0, 0, 0];

  const accumulateComposition = (): void => {
    const denom =
      FACTORIALS[counts[0]] *
      FACTORIALS[counts[1]] *
      FACTORIALS[counts[2]] *
      FACTORIALS[counts[3]] *
      FACTORIALS[counts[4]] *
      FACTORIALS[counts[5]];
    const prob = (totalFact / denom) * invTotalOutcomes;

    let rem = k;
    let sum = 0;
    if (keepHighest) {
      for (let faceIdx = 5; faceIdx >= 0 && rem > 0; faceIdx--) {
        const take = Math.min(rem, counts[faceIdx]);
        sum += take * (faceIdx + 1);
        rem -= take;
      }
    } else {
      for (let faceIdx = 0; faceIdx < 6 && rem > 0; faceIdx++) {
        const take = Math.min(rem, counts[faceIdx]);
        sum += take * (faceIdx + 1);
        rem -= take;
      }
    }

    pmf.set(sum, (pmf.get(sum) ?? 0) + prob);
  };

  const enumerate = (faceIdx: number, remaining: number): void => {
    if (faceIdx === 5) {
      counts[5] = remaining;
      accumulateComposition();
      return;
    }
    for (let c = 0; c <= remaining; c++) {
      counts[faceIdx] = c;
      enumerate(faceIdx + 1, remaining - c);
    }
  };

  enumerate(0, totalDice);

  // Normalize tiny IEEE-754 drift so total probability is exact 1.0
  let totalProb = 0;
  for (const p of pmf.values()) totalProb += p;
  if (totalProb > 0 && Math.abs(totalProb - 1) > 1e-15) {
    for (const [s, p] of pmf.entries()) {
      pmf.set(s, p / totalProb);
    }
  }

  PMF_CACHE.set(cacheKey, pmf);
  return pmf;
}

export interface ActionOddsInput {
  rulesetDice: DiceRulesConfig;
  diceMod: number;
  successTargetOverride?: number;
  critTargetOverride?: number;
  /** Flamethrower / Charm of Acedia / Roll-less spell: auto-Success, cannot Crit, cannot Fumble. */
  autoSuccess?: boolean;
  canCrit?: boolean;
  /** FUMBLE keyword: kept Success Roll <= 2 triggers self-hit on attacker. */
  hasFumble?: boolean;
  /** RISKY / Taedium Operandi: any Failure ends the attacker's Activation. */
  isRisky?: boolean;
  /** Shooting into Melee: 1D6 pre-roll (1-3 redirects to friendly in 1" or misses, 4-6 targets original enemy). */
  shootingIntoMelee?: boolean;
}

export interface ActionOddsResult {
  diceMod: number;
  poolSize: number;
  keepDirection: "highest" | "lowest";
  successTarget: number;
  critTarget: number;
  /** Raw Action Roll probabilities (given the attack reaches the Success Roll against target). */
  rawHitProb: number;
  rawNormalHitProb: number;
  rawCritProb: number;
  rawFailProb: number;
  rawFumbleProb: number;
  /** Gate probability of reaching the intended target (`0.5` when Shooting into Melee, else `1.0`). */
  meleeGateReachTargetProb: number;
  friendlyRedirectRiskProb: number;
  /** Effective probabilities of hitting the intended target after Shooting-into-Melee gate. */
  hitProb: number;
  normalHitProb: number;
  critProb: number;
  failOrRedirectProb: number;
  fumbleProb: number;
  riskyEndActivationProb: number;
  pmf: ReadonlyMap<number, number>;
}

export function computeActionOdds(input: ActionOddsInput): ActionOddsResult {
  const mod = clampDiceMod(input.diceMod);
  const successTarget =
    input.successTargetOverride ?? input.rulesetDice.successTarget;
  const critTarget = input.critTargetOverride ?? input.rulesetDice.critTarget;
  const canCrit = input.canCrit ?? !input.autoSuccess;
  const gate = input.shootingIntoMelee ? 0.5 : 1.0;
  const redirectProb = input.shootingIntoMelee ? 0.5 : 0;

  if (input.autoSuccess) {
    const single = new Map<number, number>([[successTarget, 1]]);
    return {
      diceMod: mod,
      poolSize: 0,
      keepDirection: "highest",
      successTarget,
      critTarget,
      rawHitProb: 1,
      rawNormalHitProb: 1,
      rawCritProb: 0,
      rawFailProb: 0,
      rawFumbleProb: 0,
      meleeGateReachTargetProb: gate,
      friendlyRedirectRiskProb: redirectProb,
      hitProb: gate,
      normalHitProb: gate,
      critProb: 0,
      failOrRedirectProb: 1 - gate,
      fumbleProb: 0,
      riskyEndActivationProb: 0,
      pmf: single,
    };
  }

  const pmf = getOrderStatSumPmf(2, mod);
  let rawCritProb = 0;
  let rawNormalHitProb = 0;
  let rawFailProb = 0;
  let rawFumbleProb = 0;

  for (const [sum, prob] of pmf.entries()) {
    if (canCrit && sum >= critTarget) {
      rawCritProb += prob;
    } else if (sum >= successTarget) {
      rawNormalHitProb += prob;
    } else {
      rawFailProb += prob;
      if (input.hasFumble && sum <= 2) {
        rawFumbleProb += prob;
      }
    }
  }

  const rawHitProb = rawNormalHitProb + rawCritProb;
  const hitProb = gate * rawHitProb;
  const normalHitProb = gate * rawNormalHitProb;
  const critProb = gate * rawCritProb;
  // Note: When shooting into melee redirects onto a valid friendly model, the Success Roll is still made
  // against that friendly model (so Fumble/Risky can still trigger if a valid friendly redirect exists).
  // For expected self-fumble / risky-end odds on the roll itself, rawFumbleProb & rawFailProb apply whenever a roll occurs.
  const fumbleProb = input.hasFumble ? rawFumbleProb : 0;
  const riskyEndActivationProb = input.isRisky ? rawFailProb : 0;

  return {
    diceMod: mod,
    poolSize: 2 + Math.abs(mod),
    keepDirection: mod >= 0 ? "highest" : "lowest",
    successTarget,
    critTarget,
    rawHitProb,
    rawNormalHitProb,
    rawCritProb,
    rawFailProb,
    rawFumbleProb,
    meleeGateReachTargetProb: gate,
    friendlyRedirectRiskProb: redirectProb,
    hitProb,
    normalHitProb,
    critProb,
    failOrRedirectProb: 1 - hitProb,
    fumbleProb,
    riskyEndActivationProb,
    pmf,
  };
}

export interface InjuryOddsInput {
  rulesetDice: DiceRulesConfig;
  keepCount: KeepDiceCount;
  injuryDiceMod: number;
  /** Net flat Injury Modifier (already summed and negative-capped at `rulesetDice.armourCap`, e.g. -3). */
  netFlatMod: number;
  isBloodbath?: boolean;
  /** Tormentor Chain: always causes Minor Hit without rolling. */
  forceMinorHit?: boolean;
  /** Torture ACTION: causes target to be Taken Down without an Injury Roll. */
  forceTakenDown?: boolean;
  /** Raining Blood / Dispassionate Gaze: places Blood Markers directly with no Injury Roll. */
  forceBloodOnly?: boolean;
  /** Sloth Desecrated Saint Soporific Smog (8"): Minor Hit becomes Down (overriding Standfast). */
  soporificSmogMinorToDown?: boolean;
  /** Machine Armour Standfast: Down becomes Minor Hit (unless overridden by Soporific Smog). */
  standfastDownToMinor?: boolean;
  /** Lust Naamahrite Scourge when opponent opts into IGNORE ARMOUR: Minor Hit counts as No Effect. */
  minorCountsAsNoEffect?: boolean;
  /** GOLEM keyword: Out of Action becomes Down unless Bloodbath. */
  isGolem?: boolean;
  /** Unspent TOUGH keyword: Out of Action becomes Down. */
  hasUnspentTough?: boolean;
  /** Oracle Beast Cloak post-roll reaction active: forces No Effect. */
  oracleBeastCloakActive?: boolean;
}

export interface InjuryOddsResult {
  keepCount: KeepDiceCount;
  injuryDiceMod: number;
  poolSize: number;
  netFlatMod: number;
  noEffectProb: number;
  minorHitProb: number;
  downProb: number;
  /** Natural Down probability (7-8 Down or Smog Minor->Down), excluding 9+ Tough-strip conversions. */
  regularDownProb: number;
  /** Probability of rolling 9+ (OoA bracket) against an unspent TOUGH target, stripping TOUGH and taking it Down. */
  stripToughProb: number;
  outOfActionProb: number;
  pmf: ReadonlyMap<number, number>;
}

export function computeInjuryOdds(input: InjuryOddsInput): InjuryOddsResult {
  const k = input.keepCount;
  const mod = clampDiceMod(input.injuryDiceMod);
  const flat = Math.round(input.netFlatMod);

  if (input.oracleBeastCloakActive || input.forceBloodOnly) {
    return {
      keepCount: k,
      injuryDiceMod: mod,
      poolSize: 0,
      netFlatMod: flat,
      noEffectProb: 1,
      minorHitProb: 0,
      downProb: 0,
      regularDownProb: 0,
      stripToughProb: 0,
      outOfActionProb: 0,
      pmf: new Map([[0, 1]]),
    };
  }

  if (input.forceTakenDown) {
    return {
      keepCount: k,
      injuryDiceMod: mod,
      poolSize: 0,
      netFlatMod: flat,
      noEffectProb: 0,
      minorHitProb: 0,
      downProb: 1,
      regularDownProb: 1,
      stripToughProb: 0,
      outOfActionProb: 0,
      pmf: new Map([[input.rulesetDice.injuryBrackets.downMax, 1]]),
    };
  }

  if (input.forceMinorHit) {
    const minorBecomesDown = Boolean(input.soporificSmogMinorToDown);
    return {
      keepCount: k,
      injuryDiceMod: mod,
      poolSize: 0,
      netFlatMod: flat,
      noEffectProb: 0,
      minorHitProb: minorBecomesDown ? 0 : 1,
      downProb: minorBecomesDown ? 1 : 0,
      regularDownProb: minorBecomesDown ? 1 : 0,
      stripToughProb: 0,
      outOfActionProb: 0,
      pmf: new Map([[input.rulesetDice.injuryBrackets.minorMax, 1]]),
    };
  }

  const rawPmf = getOrderStatSumPmf(k, mod);
  const shiftedPmf = new Map<number, number>();
  const { noEffectMax, minorMax, downMax } = input.rulesetDice.injuryBrackets;

  let noEffectProb = 0;
  let minorHitProb = 0;
  let downProb = 0;
  let regularDownProb = 0;
  let stripToughProb = 0;
  let outOfActionProb = 0;

  for (const [keptSum, prob] of rawPmf.entries()) {
    const total = keptSum + flat;
    shiftedPmf.set(total, (shiftedPmf.get(total) ?? 0) + prob);

    let outcome: "NO_EFFECT" | "MINOR_HIT" | "DOWN" | "OUT_OF_ACTION";
    if (total <= noEffectMax) {
      outcome = "NO_EFFECT";
    } else if (total <= minorMax) {
      outcome = "MINOR_HIT";
    } else if (total <= downMax) {
      outcome = "DOWN";
    } else {
      outcome = "OUT_OF_ACTION";
    }

    // 1. Out of Action defenses: GOLEM (unless Bloodbath), then TOUGH
    let triggeredToughStrip = false;
    if (outcome === "OUT_OF_ACTION") {
      if (input.isGolem && !input.isBloodbath) {
        outcome = "DOWN";
      } else if (input.hasUnspentTough) {
        outcome = "DOWN";
        triggeredToughStrip = true;
      }
    }

    // 2. Minor / Down conversions (Soporific Smog overrides Machine Armour Standfast)
    if (outcome === "MINOR_HIT" && input.minorCountsAsNoEffect) {
      outcome = "NO_EFFECT";
    } else if (outcome === "MINOR_HIT" && input.soporificSmogMinorToDown) {
      outcome = "DOWN";
    } else if (
      outcome === "DOWN" &&
      input.standfastDownToMinor &&
      !input.soporificSmogMinorToDown
    ) {
      outcome = "MINOR_HIT";
    }

    if (triggeredToughStrip) {
      stripToughProb += prob;
    }

    if (outcome === "NO_EFFECT") noEffectProb += prob;
    else if (outcome === "MINOR_HIT") minorHitProb += prob;
    else if (outcome === "DOWN") {
      downProb += prob;
      if (!triggeredToughStrip) {
        regularDownProb += prob;
      }
    } else outOfActionProb += prob;
  }

  return {
    keepCount: k,
    injuryDiceMod: mod,
    poolSize: k + Math.abs(mod),
    netFlatMod: flat,
    noEffectProb,
    minorHitProb,
    downProb,
    regularDownProb,
    stripToughProb,
    outOfActionProb,
    pmf: shiftedPmf,
  };
}

export interface CombinedAttackOddsInput {
  action: ActionOddsInput;
  /** Conditional Injury spec on a Normal Success (Crit adds `critBonusInjuryDice` to `injuryDiceMod`). */
  injuryOnNormalHit: InjuryOddsInput;
  /** Default +1 INJURY DICE on Critical (+2 with CRITICAL weapon keyword; 0 if primary target exempt). */
  critBonusInjuryDice?: number;
  /** Some weapons (e.g. Sniper Rifle Bull's Eye, Incendiary Grenade Liquid Fire) gain IGNORE ARMOUR on Crit, changing `netFlatMod`. */
  critNetFlatModOverride?: number;
  /** Optional side-by-side Bloodbath comparison Injury spec (when target has >= 6 Blood, or >= 3 if Down). */
  bloodbathInjuryOnNormalHit?: InjuryOddsInput | null;
}

export interface CombinedAttackOddsResult {
  action: ActionOddsResult;
  injuryOnNormalHit: InjuryOddsResult;
  injuryOnCritHit: InjuryOddsResult;
  /** Overall probability of missing / redirecting away from target. */
  missOrRedirectProb: number;
  /** Overall probability of hitting target AND rolling No Effect on Injury. */
  hitNoEffectProb: number;
  /** Overall probability of hitting target AND causing Minor Hit. */
  minorHitProb: number;
  /** Overall probability of hitting target AND taking target Down (including Tough-strip conversions). */
  downProb: number;
  /** Overall probability of hitting target AND causing non-Tough Down (7-8 Down / Smog). */
  regularDownProb: number;
  /** Overall probability of hitting target AND rolling 9+ to strip unspent TOUGH (taking target Down). */
  stripToughProb: number;
  /** Overall probability of hitting target AND taking target Out of Action (Kill). */
  outOfActionProb: number;
  /** Combined Down + Out of Action probability. */
  incapacitateProb: number;
  /** Optional Bloodbath Kill/Down comparison if Bloodbath is available on target. */
  bloodbathComparison?: {
    downProb: number;
    regularDownProb: number;
    stripToughProb: number;
    outOfActionProb: number;
    incapacitateProb: number;
  } | null;
}

export function computeCombinedAttackOdds(
  input: CombinedAttackOddsInput
): CombinedAttackOddsResult {
  const action = computeActionOdds(input.action);
  const critBonus = input.critBonusInjuryDice ?? 1;

  const injuryOnNormalHit = computeInjuryOdds(input.injuryOnNormalHit);
  const injuryOnCritHit = computeInjuryOdds({
    ...input.injuryOnNormalHit,
    injuryDiceMod: input.injuryOnNormalHit.injuryDiceMod + critBonus,
    netFlatMod:
      input.critNetFlatModOverride ?? input.injuryOnNormalHit.netFlatMod,
  });

  const pNorm = action.normalHitProb;
  const pCrit = action.critProb;
  const missOrRedirectProb = action.failOrRedirectProb;

  const hitNoEffectProb =
    pNorm * injuryOnNormalHit.noEffectProb +
    pCrit * injuryOnCritHit.noEffectProb;
  const minorHitProb =
    pNorm * injuryOnNormalHit.minorHitProb +
    pCrit * injuryOnCritHit.minorHitProb;
  const downProb =
    pNorm * injuryOnNormalHit.downProb + pCrit * injuryOnCritHit.downProb;
  const regularDownProb =
    pNorm * injuryOnNormalHit.regularDownProb +
    pCrit * injuryOnCritHit.regularDownProb;
  const stripToughProb =
    pNorm * injuryOnNormalHit.stripToughProb +
    pCrit * injuryOnCritHit.stripToughProb;
  const outOfActionProb =
    pNorm * injuryOnNormalHit.outOfActionProb +
    pCrit * injuryOnCritHit.outOfActionProb;

  let bloodbathComparison: CombinedAttackOddsResult["bloodbathComparison"] =
    null;
  if (input.bloodbathInjuryOnNormalHit) {
    const bbNorm = computeInjuryOdds(input.bloodbathInjuryOnNormalHit);
    const bbCrit = computeInjuryOdds({
      ...input.bloodbathInjuryOnNormalHit,
      injuryDiceMod: input.bloodbathInjuryOnNormalHit.injuryDiceMod + critBonus,
      netFlatMod:
        input.critNetFlatModOverride ??
        input.bloodbathInjuryOnNormalHit.netFlatMod,
    });
    const bbDown = pNorm * bbNorm.downProb + pCrit * bbCrit.downProb;
    const bbRegDown =
      pNorm * bbNorm.regularDownProb + pCrit * bbCrit.regularDownProb;
    const bbStripTough =
      pNorm * bbNorm.stripToughProb + pCrit * bbCrit.stripToughProb;
    const bbOoa =
      pNorm * bbNorm.outOfActionProb + pCrit * bbCrit.outOfActionProb;
    bloodbathComparison = {
      downProb: bbDown,
      regularDownProb: bbRegDown,
      stripToughProb: bbStripTough,
      outOfActionProb: bbOoa,
      incapacitateProb: bbDown + bbOoa,
    };
  }

  return {
    action,
    injuryOnNormalHit,
    injuryOnCritHit,
    missOrRedirectProb,
    hitNoEffectProb,
    minorHitProb,
    downProb,
    regularDownProb,
    stripToughProb,
    outOfActionProb,
    incapacitateProb: downProb + outOfActionProb,
    bloodbathComparison,
  };
}

export function formatOddsPercent(prob: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(prob) ? prob : 0));
  const pct = clamped * 100;
  if (pct > 0 && pct < 1) return "<1%";
  if (pct > 99 && pct < 100) return "99%";
  return `${Math.round(pct)}%`;
}
