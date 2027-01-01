import { computeInjuryOdds, type KeepDiceCount } from "../../engine/diceOdds";
import {
  areBasesOverlapping2D, baseSupportRadiusInWorldDir, collectMatchStateUnitLoSOccluders, computeLoS25D, computePointToPointLoS25D,
  distance2D, detectLedgeDropOffProximity, evaluateMovePath3D, evaluateTargetCover25D, getEffectiveSilhouetteHeight,
  isBaseOnOrInUnifiedTerrain, isUnitNonBlocking, measureBaseEdgeGap2D, measureBaseEdgeGap3D,
  polygonCentroid, roundCoord, type UnitFootprint3D,
} from "../../engine/geometry";
import { peekInterruptFrame } from "../../engine/interruptStack";
import {
  createMulberry32, doesFootprintTouchDangerousTerrain, findLegalReinforcementSpot, getAwaitingSide, getEligibleBenchUnitsForCurrentStep,
  hashSeedInput, hasUnactivatedUnitsForSide, isFootprintCleanAgainstSunkenTrenches, isUnitLockedByMorpheanMind,
  listPlaceableReinforcementUnitsForSide, oppositeSide, validateDeploymentPlacement, type EvaluatedObjectiveStatus, type ScenarioDescriptor,
} from "../../engine/matchLoop";
import type { GapJumpEvent, MatchState, Point2D, RulesetConstants, Side, UnitProfile, UnitState } from "../../engine/types";
import {
  computeDashRollModifiers, detectSideDeadlySin, evaluateActivationEconomy, evaluateChargeTargetCandidates,
  evaluatePilgrimZealousDashPreview,
  getEngagedOpposingUnits, planFrontlineFirstSinDeductions, resolveLockedChargeDestination, unitCanUseTaediumOperandi, unitHasChthonicVessel,
  unitHasSlavemaster, unitHasUnholyTrinket, unitIgnoresDifficultTerrain,
  unitIsElite, unitIsWretched, unitStandsUpWithoutPenalty,
} from "./activationRules";
import {
  buildCombatPreviewContext,
  evaluateScatterRing,
  extractUnitCombatActions,
  getPendingCombatLedgeFall,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  parseActiveAutomaticSequence,
  pickOpponentOptimalScatterCandidate,
  type CombatAttackToggles,
} from "./combatRules";
import { findPinningEnemyLionOfJabir } from "./factions/ironSultanatePassives";
import {
  findStowedUnitInCarrier,
  getActiveAmmoSacrament,
  listSinEaterDevourTargets,
  unitIsSinEater,
} from "./factions/mercenariesPassives";
import {
  listLyingKnifeCopyableKeywords,
  unitHasActiveAstragaloi,
  unitHasSpearOfApollyon,
} from "./factions/courtPassives";
import { unitHasHolyDieselEngine } from "./factions/trenchPilgrimsPassives";
import {
  didJointPartnerHitTargetEarlier,
  listEligibleJointActivationPartners,
  unitIsMendelistAmmoMonk,
} from "./fireteamRules";
import {
  computeOptimalLoudspeakersDestination,
  evaluateDirectionalForcedMovePath,
  findBestLegalTargetRingSpot,
  findBestSecretPathsArrivalSpot,
  findBestTimeSlipSpot,
  getSilverDiceRemaining,
  resolveValidForcedNextActivation,
  validateHarrowingAssaultDestination,
  validateSkirmisherEvadeDestination,
  type HitSwapCandidate,
} from "./interruptRules";
import { unitHasWindAmulet } from "./factions/ironSultanatePassives";
import { isUnitEquipmentDisabled } from "./loadoutRules";
import {
  evaluateRendTheWorldLine,
  extractUnitSpecialActions,
} from "./specialActions";
import {
  findBestSinEaterReleasePlacement,
  resolveOthismosPush,
} from "./combat/forcedDisplacement";
import {
  canCastGoeticSpell,
  collectGreedyHeartsEligibleDonors,
  findBestGoeticPortalAbductPlacement,
  findEligibleInfanticideWretchedTargets,
  listGoeticPortalAbductableEnemies,
  listUncaringGluttonyTargets,
  listWhatIsYoursIsMineTargets,
  validateGoeticPortalWarlockDestination,
} from "./goeticRules";
import { v1_0Ruleset } from "./index";
import type { MatchActionPacket } from "./matchActions";
import {
  chooseBotHighGroundSecret,
  chooseBotHuntForHeroesSecret,
  computeIchorPitApproachPoint,
  findActiveReliquariesWithin1Inch,
  findAutoSupplyCachePlacement,
  findBaseContactUnits,
  findBestSpecialInfiltratorPlacement,
  findContactedGroundDrops,
  findContactedIchorPits,
  FROM_BELOW_PIT_INITIAL_SAMPLES,
  getScenarioDescriptor,
  getUnitCarriedIchorSamples,
  isFromBelowMatch,
  isRelicHuntMatch,
  isSupplyRaidMatch,
  isUnitTouchingDzRearLongEdge,
  listAttackableSupplyCachesForUnit,
  listIchorPitPieces,
  readFromBelowData,
  readRelicHuntData,
  readSupplyRaidData,
} from "./scenarios/index";

export interface TacticalAiOptions { ruleset?: RulesetConstants; descriptor?: ScenarioDescriptor; }
export interface TacticalAiDecision { packet: MatchActionPacket; reason: string; }
export interface BloodSpendChoice {
  useBloodbath: boolean; extraBloodDiceSpent: number; totalBloodSpent: number;
  outOfActionProb: number; downProb: number;
}

/**
 * Closed-form 2D6 Blood Marker vs. Bloodbath selector.
 * Respects the v1.1 breakpoint: vs 0 effective Armour & non-TOUGH,
 * exact 3 Blood is stronger as +3 INJURY DICE (80.6% OoA) than 3-Blood Bloodbath (74.1% OoA).
 */
export function chooseOptimalBloodSpend(input: {
  ruleset: RulesetConstants; targetCurrentBlood: number; baseInjuryDiceMod: number; netFlatMod: number;
  bloodbathAvailable: boolean; bloodbathCost: number; isDeadly: boolean; targetIsGolem: boolean;
  targetHasUnspentTough: boolean; targetHasStandfast?: boolean; targetInSoporificSmog?: boolean;
}): BloodSpendChoice {
  const avail = Math.max(0, Math.round(input.targetCurrentBlood));
  let best: BloodSpendChoice = { useBloodbath: false, extraBloodDiceSpent: 0, totalBloodSpent: 0, outOfActionProb: 0, downProb: 0 };
  let bestScore = Number.NEGATIVE_INFINITY;
  const evalOpt = (useBloodbath: boolean, extraDice: number): void => {
    const spent = (useBloodbath ? input.bloodbathCost : 0) + extraDice;
    if (spent > avail) return;
    const keepCount = Math.min(4, Math.max(1, 2 + (useBloodbath ? 1 : 0) + (input.isDeadly ? 1 : 0))) as KeepDiceCount;
    const odds = computeInjuryOdds({
      rulesetDice: input.ruleset.dice, keepCount, injuryDiceMod: input.baseInjuryDiceMod + extraDice,
      netFlatMod: input.netFlatMod, isBloodbath: useBloodbath, isGolem: input.targetIsGolem,
      hasUnspentTough: input.targetHasUnspentTough, standfastDownToMinor: input.targetHasStandfast,
      soporificSmogMinorToDown: input.targetInSoporificSmog,
    });
    const score = odds.outOfActionProb * 10.0 + odds.downProb * 2.5 - spent * 0.04;
    if (score > bestScore + 1e-6) {
      bestScore = score;
      best = { useBloodbath, extraBloodDiceSpent: extraDice, totalBloodSpent: spent, outOfActionProb: odds.outOfActionProb, downProb: odds.downProb };
    }
  };
  for (let k = 0; k <= Math.min(avail, 6); k++) evalOpt(false, k);
  if (input.bloodbathAvailable && avail >= input.bloodbathCost) {
    for (let extra = 0; extra <= Math.min(avail - input.bloodbathCost, 4); extra++) evalOpt(true, extra);
  }
  return best;
}

function findUnit(state: MatchState, unitId: string): { profile: UnitProfile; uState: UnitState } | null {
  const profile = state.rosters.south.profiles.find((p) => p.id === unitId) ?? state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = profile ? state.units[profile.id] : undefined;
  return profile && uState ? { profile, uState } : null;
}

function listAliveUnits(state: MatchState, ruleset: RulesetConstants, side: Side): Array<{ profile: UnitProfile; uState: UnitState }> {
  const out: Array<{ profile: UnitProfile; uState: UnitState }> = [];
  for (const profile of state.rosters[side].profiles) {
    const uState = state.units[profile.id];
    if (uState && !isUnitNonBlocking(uState, ruleset.statusFlags)) out.push({ profile, uState });
  }
  return out;
}

function unitThreatValue(profile: UnitProfile, uState: UnitState): number {
  let val = 0.8 + (profile.ducats ?? profile.stats?.costDucats ?? 60) / 90;
  if (profile.keywords.includes("ELITE")) val += 0.45;
  if (profile.keywords.includes("LEADER")) val += 0.25;
  return uState.flags.includes("down") ? val * 0.8 : val;
}

export { planFrontlineFirstSinDeductions };

function getSideTotalSin(state: MatchState, ruleset: RulesetConstants, side: Side): number {
  return listAliveUnits(state, ruleset, side).reduce((acc, x) => acc + (x.uState.markers.sin ?? 0), 0);
}

function buildBlockersExcluding(state: MatchState, ruleset: RulesetConstants, excludeId: string): UnitFootprint3D[] {
  const out: UnitFootprint3D[] = [];
  for (const s of ["south", "north"] as const) {
    for (const { profile, uState } of listAliveUnits(state, ruleset, s)) {
      if (profile.id === excludeId) continue;
      out.push({
        id: profile.id, side: profile.side, center: { x: uState.x, y: uState.y }, rot: uState.rot, base: profile.base,
        z: uState.z, effHeight: getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags),
      });
    }
  }
  return out;
}

function isUnitControllingObjective(
  state: MatchState, profile: UnitProfile, pos: Point2D, rot: number, z: number, obj: EvaluatedObjectiveStatus
): boolean {
  const pieces = state.terrain.filter((t) => t.objectiveId === obj.objectiveId);
  if (pieces.length === 0) return distance2D(pos, obj.center) <= obj.radiusInches;
  const groupKey = pieces[0].objectiveId ?? pieces[0].compoundId ?? pieces[0].id;
  return isBaseOnOrInUnifiedTerrain({ center: pos, rot, base: profile.base }, z, groupKey, state.terrain, 0.5);
}

function decidePendingReaction(state: MatchState, side: Side, ruleset: RulesetConstants, rng: () => number): TacticalAiDecision {
  const rx = state.pendingReaction!;
  const payload = rx.payload as Record<string, unknown>;
  const target = rx.targetUnitId ? findUnit(state, rx.targetUnitId) : null;

  if (rx.kind === "combat_scatter") {
    const sc = getPendingCombatScatter(state);
    if (sc) {
      const ring = evaluateScatterRing({
        state,
        ruleset,
        attackerSide: sc.payload.finalization.attackerSide,
        originPoint: sc.payload.originPoint,
        originalTargetUnitId: sc.payload.originalTargetUnitId,
        distanceInches: sc.payload.scatterDistanceInches,
        blastRadiusInches: sc.payload.blastRadiusInches,
        blastIgnoresLoS: sc.payload.blastIgnoresLoS,
      });
      const picked = pickOpponentOptimalScatterCandidate({
        ring,
        state,
        ruleset,
        opposingSide: side,
        isBurningInferno3Sin: sc.payload.isBurningInferno3Sin,
      });
      if (!picked) {
        return {
          packet: {
            type: "resolve_combat_scatter",
            side,
            reactionId: rx.id,
            mode: "no_legal_miss",
          },
          reason: `🤖 Bot scatter ${sc.payload.scatterDistanceInches}" (0 legal LoS points — Miss)`,
        };
      }
      return {
        packet: {
          type: "resolve_combat_scatter",
          side,
          reactionId: rx.id,
          mode: "point",
          angleDeg: picked.angleDeg,
        },
        reason: `🤖 Bot scatter ${sc.payload.scatterDistanceInches}" to (${picked.point.x.toFixed(
          1
        )}", ${picked.point.y.toFixed(1)}") — ${picked.hits.length} hit(s)`,
      };
    }
  }
  if (rx.kind === "combat_pre_injury") {
    const pi = getPendingCombatPreInjury(state);
    return {
      packet: {
        type: "resolve_combat_pre_injury",
        side,
        reactionId: rx.id,
        ...(pi
          ? {
              useBloodMagic: pi.payload.botAutoPlan.useBloodMagic,
              bowOfLetheMode: pi.payload.botAutoPlan.bowOfLetheMode,
              useSurgicalStrike: pi.payload.botAutoPlan.useSurgicalStrike,
              useVileFerment: pi.payload.botAutoPlan.useVileFerment,
              perTargetModifiers: pi.payload.botAutoPlan.perTargetModifiers,
            }
          : {}),
      },
      reason: "🤖 Bot pre-Injury resolution",
    };
  }
  if (rx.kind === "combat_ledge_fall") {
    const lf = getPendingCombatLedgeFall(state);
    const chk = lf?.payload.checks[0];
    const victimState = chk ? state.units[chk.unitId] : undefined;
    const victimBless = victimState?.markers.blessing ?? 0;
    const spendBless =
      chk && victimBless > 0 && chk.ledge.dropInches >= 3.0 ? 1 : 0;
    return {
      packet: {
        type: "resolve_ledge_fall",
        side,
        reactionId: rx.id,
        ...(spendBless > 0 ? { blessingSpent: spendBless } : {}),
      },
      reason: chk
        ? `🤖 Bot Ledge Check [${chk.code}] (−${chk.ledge.dropInches.toFixed(1)}" drop)`
        : "🤖 Bot Ledge Check resolution",
    };
  }
  if (rx.kind === "combat_post_damage") {
    const pd = getPendingCombatPostDamage(state);
    const firstAlly = pd?.payload.knightlyCodeWoundedAllies?.[0];
    return {
      packet: {
        type: "resolve_combat_post_damage",
        side,
        reactionId: rx.id,
        ...(pd?.payload.parasiteHostEligible
          ? {
              parasiteHostChoice: pd.payload.parasiteCanRemoveInfection
                ? "remove_infection"
                : pd.payload.parasiteCanRemoveBlood
                ? "remove_blood"
                : "keep",
            }
          : {}),
        ...(pd?.payload.visceraSelfSacrificeEligible
          ? { visceraSelfSacrificeCount: Math.min(pd.payload.visceraMaxPump, 1) }
          : {}),
        ...(pd?.payload.blessedMillstoneEligible
          ? { blessedMillstoneChoice: "drop" }
          : {}),
        ...(pd?.payload.knightlyCodeEligible
          ? {
              knightlyCodeChoice: pd.payload.knightlyCodeCanGainSelfBlessing
                ? { kind: "blessing" }
                : firstAlly
                ? { kind: "heal_blood", targetUnitId: firstAlly.unitId }
                : { kind: "skip" },
            }
          : {}),
      },
      reason: "🤖 Bot post-damage resolution",
    };
  }
  if (rx.kind === "retreat_free_strike") {
    return {
      packet: { type: "resolve_retreat_free_strike", side, reactionId: rx.id },
      reason: "Resolve queued Retreat Free Strike",
    };
  }
  if (rx.kind === "special_action_choice") {
    const actionId = String(payload.actionId ?? "");
    if (actionId === "scenario_take_sample") {
      const opts = Array.isArray(payload.options)
        ? (payload.options as Array<{ choiceId: string; label: string }>)
        : [];
      const groundOpt = opts.find((o) => o.choiceId === "take_ground");
      const pick =
        groundOpt && /\(\+[2-9]|\(\+\d{2,}/.test(groundOpt.label)
          ? "take_ground"
          : "take_pit";
      return {
        packet: {
          type: "resolve_special_choice",
          side,
          reactionId: rx.id,
          choice: pick,
        },
        reason: `Take Sample: ${pick === "take_ground" ? "pick up dropped samples" : "scoop from Ichor Pit"}`,
      };
    }
    if (actionId === "scenario_trade_samples") {
      const rawTrade = payload.tradeAllocator as
        | { defaultSelfFinalCount?: number }
        | undefined;
      return {
        packet: {
          type: "resolve_special_choice",
          side,
          reactionId: rx.id,
          choice: "trade_split",
          tradeSelfFinalCount: Math.max(
            0,
            Math.round(rawTrade?.defaultSelfFinalCount ?? 0)
          ),
        },
        reason: "Trade Samples: apply transfer",
      };
    }
    const rawD3 = payload.d3Allocator as
      | {
          defaultStandUp?: boolean;
          defaultRemoveBlood?: number;
          defaultRemoveInfection?: number;
        }
      | undefined;
    if (
      (actionId === "arise_and_be_healed" || actionId === "ilm_al_mizan") &&
      rawD3
    ) {
      return {
        packet: {
          type: "resolve_special_choice",
          side,
          reactionId: rx.id,
          choice: "d3_allocate",
          standUp: Boolean(rawD3.defaultStandUp),
          removeBlood: Math.max(0, Math.round(rawD3.defaultRemoveBlood ?? 0)),
          removeInfection: Math.max(
            0,
            Math.round(rawD3.defaultRemoveInfection ?? 0)
          ),
        },
        reason: `${actionId === "ilm_al_mizan" ? "'Ilm al-Mīzān" : "Arise and be Healed!"}: apply optimal D3 heal`,
      };
    }
    if (actionId === "school_of_medicine") {
      const opts = Array.isArray(payload.options)
        ? (payload.options as Array<{ choiceId: string }>)
        : [];
      const pick =
        opts.find((o) => o.choiceId === "stand_up")?.choiceId ??
        opts.find((o) => o.choiceId === "remove_infection")?.choiceId ??
        opts[0]?.choiceId ??
        "remove_blood_2";
      return {
        packet: {
          type: "resolve_special_choice",
          side,
          reactionId: rx.id,
          choice: pick as "stand_up" | "remove_infection" | "remove_blood_2",
        },
        reason: `School of Medicine: ${pick}`,
      };
    }
    if (actionId === "gift_of_the_sacrament") {
      const curInf = target?.uState.markers.infection ?? 0;
      const curBlood = target?.uState.markers.blood ?? 0;
      const choice: "blood" | "infection" = curInf >= curBlood && curInf > 0 ? "infection" : "blood";
      return {
        packet: { type: "resolve_special_choice", side, reactionId: rx.id, choice },
        reason: `Gift of the Sacrament: remove ${choice}`,
      };
    }
    if (actionId === "ammunition_sacrament") {
      return {
        packet: { type: "resolve_special_choice", side, reactionId: rx.id, choice: "sacrament_echo" },
        reason: "Ammunition Sacrament: grant Echo of His Word (+1 InjD Ranged)",
      };
    }
    const choice: "stand_up" | "remove_blood" = target?.uState.flags.includes("down") ? "stand_up" : "remove_blood";
    return {
      packet: { type: "resolve_special_choice", side, reactionId: rx.id, choice },
      reason: `Treat ACTION: ${choice === "stand_up" ? "stand up ally" : "remove 1 Blood"}`,
    };
  }
  if (rx.kind === "perversion_sin_strip") {
    const maxRem = Math.max(0, Number(payload.maxRemovable ?? 0));
    const curBlood = target?.uState.markers.blood ?? 0;
    const enemyHasCasters = listAliveUnits(state, ruleset, target?.profile.side ?? oppositeSide(side)).some(
      (e) => (e.profile.loadout?.upgrades ?? []).length > 0 || e.profile.keywords.includes("ELITE")
    );
    const strip = enemyHasCasters && curBlood < 4 ? maxRem : curBlood < 2 ? maxRem : 0;
    return {
      packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "perversion_sin_strip", sinToStrip: strip },
      reason: strip > 0 ? `Perversion of God's Laws: strip ${strip} enemy Sin` : "Perversion: keep Blood on high-Blood target",
    };
  }
  if (rx.kind === "gap_jump_landing") {
    const gj = payload.gapJumpEvent as GapJumpEvent;
    const landingSide: "takeoff" | "landing" = gj.landingFallLanding.dropInches > gj.takeoffFallLanding.dropInches ? "landing" : "takeoff";
    return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "gap_jump_landing", landingSide }, reason: `Failed Gap Jump: drop enemy on ${landingSide} side` };
  }
  if (rx.kind === "oracle_beast_cloak") {
    const held = payload.heldDelta as { addFlags?: string[] } | undefined;
    const useCloak = Boolean((held?.addFlags?.includes("ooa") || held?.addFlags?.includes("down")) && target && unitIsElite(target.profile, ruleset.catalog));
    return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "oracle_beast_cloak", useOracleBeastCloak: useCloak }, reason: useCloak ? "Oracle Beast Cloak (3 Sin): negate Down/OoA" : "Decline Oracle Beast Cloak" };
  }
  if (rx.kind === "too_proud_to_fall") {
    const use = Boolean(target && (!target.uState.flags.includes("activated") || getSideTotalSin(state, ruleset, side) >= 4));
    return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "too_proud_to_fall", useTooProudToFall: use }, reason: use ? "Too Proud to Fall (2 Sin): stay standing" : "Conserve Sin (stay Down)" };
  }
  if (rx.kind === "serpent_moon_defense") {
    const spend: 0 | 2 | 4 | 6 = Number(payload.maxSinAvailable ?? 0) >= 4 ? 2 : 0;
    return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "serpent_moon_defense", serpentMoonSinSpent: spend }, reason: spend > 0 ? `Serpent Moon (${spend} Sin): -${spend / 2} Injury Modifier` : "Conserve Sin" };
  }
  if (rx.kind === "bow_of_lethe_mode") {
    const armour = target ? Math.abs(target.profile.armour ?? target.profile.stats?.armour ?? 0) : 0;
    const mode: "injury_dice" | "ignore_armour" = armour >= 2 ? "ignore_armour" : "injury_dice";
    return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "bow_of_lethe_mode", bowOfLetheMode: mode }, reason: mode === "ignore_armour" ? `Fell Arrows: IGNORE ARMOUR vs -${armour}` : "Fell Arrows: +2 INJURY DICE" };
  }
  return { packet: { type: "resolve_reaction", side, reactionId: rx.id, kind: "scatter_direction", scatterAngleDeg: Math.floor(rng() * 360) }, reason: "Resolved deterministic scatter direction" };
}

interface ScoredAttack {
  packet: Extract<MatchActionPacket, { type: "declare_attack" }>;
  utility: number;
  reason: string;
  isReload?: boolean;
}

function countJointSwitchesInCurrentActivation(state: MatchState): {
  count: number;
  lastWasSwitch: boolean;
} {
  const log = state.actionLog ?? [];
  let count = 0;
  let lastWasSwitch = false;
  for (let i = log.length - 1; i >= 0; i--) {
    const t = log[i]?.type;
    if (i === log.length - 1) {
      lastWasSwitch =
        t === "switch_fireteam_member" || t === "switch_joint_active_unit";
    }
    if (t === "start_activation") break;
    if (t === "switch_fireteam_member" || t === "switch_joint_active_unit") {
      count += 1;
    }
  }
  return { count, lastWasSwitch };
}

function evaluateBestAttackForActiveUnit(
  state: MatchState, side: Side, unitId: string, ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor, objectives: EvaluatedObjectiveStatus[], rng: () => number
): ScoredAttack | null {
  const found = findUnit(state, unitId);
  const act = state.activeActivation;
  if (!found || !act) return null;
  const { profile, uState } = found;
  const actions = extractUnitCombatActions(state, ruleset, unitId).filter((a) => a.enabled);
  if (actions.length === 0) return null;

  const oppSide = oppositeSide(side);
  const enemies = listAliveUnits(state, ruleset, oppSide);
  // Pre-cache LoS visibility per enemy once across all weapon/spell options
  const enemyLosBlocked = new Map<string, boolean>();
  const aiUnitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [profile.id]
  );
  for (const e of enemies) {
    const los = computeLoS25D({
      observerProfile: profile, observerState: uState, targetProfile: e.profile, targetState: e.uState,
      terrain: state.terrain, statusFlags: ruleset.statusFlags, infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      unitOccluders: aiUnitOccluders,
    });
    enemyLosBlocked.set(e.profile.id, los.status === "BLOCKED");
  }
  const objEnemyIds = new Set(objectives.flatMap((o) => [...o.southUnitIds, ...o.northUnitIds]));
  const canTaedium =
    detectSideDeadlySin(state, ruleset, side) === "sloth" && unitCanUseTaediumOperandi(state, ruleset, unitId) &&
    !state.sideState?.[side]?.shaken && !act.charmOfAcediaPending && !act.taediumRiskyPending && !act.appliedTriggers.includes("taedium_operandi");
  const sideSin = getSideTotalSin(state, ruleset, side);
  const hasTrinket = unitHasUnholyTrinket(profile, uState, ruleset.catalog);
  let best: ScoredAttack | null = null;

  for (const action of actions) {
    if (action.isCharmOfAcedia) {
      if (act.charmOfAcediaPending || sideSin < 2 || !actions.some((a) => a.isBurningInferno || a.actionMode === "shoot")) continue;
      const sp = planFrontlineFirstSinDeductions(state, ruleset, side, unitId, 1);
      if (sp.canAfford && (!best || 2.6 > best.utility)) {
        best = { packet: { type: "declare_attack", side, unitId, actionKey: action.actionKey, sinDeductionsOverride: sp.deductions }, utility: 2.6, reason: "Cast Charm of Acedia (1 Sin -> auto-Success)" };
      }
      continue;
    }
    if (action.actionMode === "torture") {
      if (enemies.some((e) => distance2D({ x: uState.x, y: uState.y }, { x: e.uState.x, y: e.uState.y }) <= 2.2)) continue;
      for (const fr of listAliveUnits(state, ruleset, side)) {
        if (fr.profile.id === unitId || !unitIsWretched(fr.profile, ruleset.catalog) || distance2D({ x: uState.x, y: uState.y }, { x: fr.uState.x, y: fr.uState.y }) > 2.5) continue;
        if (!buildCombatPreviewContext({ state, ruleset, attackerId: unitId, action, targetUnitId: fr.profile.id, skipMaxSpendProjection: true })?.legality.legal) continue;
        const useT = canTaedium && sideSin < 5;
        const util = 2.4 + (sideSin < 3 ? 1.0 : 0);
        if (!best || util > best.utility) {
          best = { packet: { type: "declare_attack", side, unitId, actionKey: action.actionKey, targetUnitId: fr.profile.id, toggles: useT ? { useTaediumRisky: true } : undefined }, utility: util, reason: `Torture [${fr.profile.code}] for safe Sin` };
        }
      }
      continue;
    }

    if (action.isGasCenserCloud) {
      let enemiesInCloud = 0;
      let alliesInCloud = 0;
      for (const s of ["south", "north"] as const) {
        for (const pOther of state.rosters[s].profiles) {
          if (pOther.id === unitId) continue;
          const uOther = state.units[pOther.id];
          if (!uOther || isUnitNonBlocking(uOther, ruleset.statusFlags)) continue;
          const g2 = measureBaseEdgeGap2D(
            { center: { x: uState.x, y: uState.y }, rot: uState.rot, base: profile.base },
            { center: { x: uOther.x, y: uOther.y }, rot: uOther.rot, base: pOther.base }
          ).gap2D;
          if (measureBaseEdgeGap3D(g2, uState.z, uOther.z) <= 6.0 + 1e-4) {
            if (s === side) alliesInCloud += 1;
            else enemiesInCloud += 1;
          }
        }
      }
      if (enemiesInCloud > 0) {
        const util = enemiesInCloud * 2.6 - alliesInCloud * 1.4;
        if (!best || util > best.utility) {
          best = {
            packet: { type: "declare_attack", side, unitId, actionKey: action.actionKey },
            utility: util,
            reason: `Cloud of Gas (${enemiesInCloud} enemy in 6")`,
          };
        }
      }
      continue;
    }

    let sinOverride: { unitId: string; amount: number }[] | undefined;
    if ((action.sinCostFixed ?? 0) > 0) {
      const sp = planFrontlineFirstSinDeductions(state, ruleset, side, unitId, action.sinCostFixed!);
      if (!sp.canAfford) continue;
      sinOverride = sp.deductions;
    }

    const maxRange = typeof action.rangeInches === "number" ? action.rangeInches + 2.5 : 3.2;
    for (const enemy of enemies) {
      if (action.requiresLoS && enemyLosBlocked.get(enemy.profile.id)) continue;
      if (distance2D({ x: uState.x, y: uState.y }, { x: enemy.uState.x, y: enemy.uState.y }) > maxRange) continue;
      const bowMode: "injury_dice" | "ignore_armour" | undefined = action.isBowOfLethe
        ? Math.abs(enemy.profile.armour ?? enemy.profile.stats?.armour ?? 0) >= 2 ? "ignore_armour" : "injury_dice" : undefined;
      const maulMode: "crushing" | "swinging" | undefined = action.isTenderiserMaul
        ? getEngagedOpposingUnits(state, ruleset, unitId).length >= 2
          ? "swinging"
          : "crushing"
        : undefined;
      const lyingKnifeKw: string | undefined = action.isLyingKnife
        ? listLyingKnifeCopyableKeywords(ruleset.catalog, enemy.profile)[0]?.keyword
        : undefined;
      const pv = buildCombatPreviewContext({
        state,
        ruleset,
        attackerId: unitId,
        action,
        targetUnitId: enemy.profile.id,
        skipMaxSpendProjection: true,
        toggles:
          bowMode || maulMode || lyingKnifeKw
            ? {
                ...(bowMode ? { bowOfLetheMode: bowMode } : {}),
                ...(maulMode ? { tenderiserMaulMode: maulMode } : {}),
                ...(lyingKnifeKw ? { lyingKnifeCopiedKeyword: lyingKnifeKw } : {}),
              }
            : undefined,
      });
      if (!pv?.legality.legal) continue;

      let friendlySplashPenalty = 0;
      if (pv.blastPreview) for (const h of pv.blastPreview.hits) if (h.isFriendlyToAttacker) friendlySplashPenalty += 3.5;

      const td = pv.targetDefense;
      const bloodChoice = td && (enemy.uState.markers.blood ?? 0) > 0
        ? chooseOptimalBloodSpend({
            ruleset, targetCurrentBlood: enemy.uState.markers.blood ?? 0, baseInjuryDiceMod: td.baseInjuryDiceMod,
            netFlatMod: td.netInjuryOnNormal.netFlatMod, bloodbathAvailable: td.bloodbathAvailable, bloodbathCost: td.bloodbathCost,
            isDeadly: action.parsed.hasDeadly, targetIsGolem: td.isGolem, targetHasUnspentTough: td.hasUnspentTough,
            targetHasStandfast: td.hasStandfast, targetInSoporificSmog: td.inSoporificSmog,
          }) : null;

      const wantBM = Boolean(pv.bloodMagicAvailable && sideSin >= 2 && !sinOverride && unitThreatValue(enemy.profile, enemy.uState) >= 1.7);
      const hitProb = pv.odds?.action.hitProb ?? (action.rollKind === "no_roll" ? 1 : 0.58);
      const wantT = Boolean(
        canTaedium && pv.taediumEligible && action.rollKind === "2d6" && !pv.isRisky && sideSin < 5 &&
        (hitProb >= 0.55 || hasTrinket) && (act.movementSlot !== null || action.isRangedAttack)
      );

      const finalToggles: Extract<MatchActionPacket, { type: "declare_attack" }>["toggles"] = {
        ...(bowMode ? { bowOfLetheMode: bowMode } : {}),
        ...(maulMode ? { tenderiserMaulMode: maulMode } : {}),
        ...(lyingKnifeKw ? { lyingKnifeCopiedKeyword: lyingKnifeKw } : {}),
        ...(bloodChoice?.useBloodbath ? { useBloodbath: true } : {}),
        ...(bloodChoice && bloodChoice.extraBloodDiceSpent > 0 ? { extraBloodDiceSpent: bloodChoice.extraBloodDiceSpent } : {}),
        ...(wantBM ? { useBloodMagic: true } : {}), ...(wantT ? { useTaediumRisky: true } : {}),
        ...(hasTrinket ? { useUnholyTrinketOnFail: true } : {}),
      };
      const finalPv = (bloodChoice?.useBloodbath || (bloodChoice?.extraBloodDiceSpent ?? 0) > 0 || wantBM || wantT)
        ? buildCombatPreviewContext({ state, ruleset, attackerId: unitId, action, targetUnitId: enemy.profile.id, toggles: finalToggles as CombatAttackToggles, skipMaxSpendProjection: true })
        : pv;
      if (!finalPv) continue;

      const val = unitThreatValue(enemy.profile, enemy.uState);
      let util = action.isDispassionateGaze || action.isRainingBlood
        ? (action.isDispassionateGaze && enemy.uState.flags.includes("activated") ? 2 : 1) * 1.45 * val - (action.sinCostFixed ?? 1) * 0.45
        : action.isNecroticGaze
        ? Math.max(1, Math.min(6, (enemy.uState.markers.blood ?? 0) * 2) - (enemy.uState.markers.blood ?? 0)) * hitProb * 1.3 * val
        : finalPv.odds
        ? Math.max(1, action.subAttackCount) * val * (finalPv.odds.outOfActionProb * 5.2 + finalPv.odds.downProb * 2.4 + finalPv.odds.minorHitProb * 0.9) - friendlySplashPenalty - (action.sinCostFixed ?? 0) * 0.45
        : val * 1.2 - friendlySplashPenalty;
      if (maulMode === "swinging") util *= 1.4;
      if (wantT) util += 0.45;
      const jointSharedPartnerPending = Boolean(
        state.jointActivation?.endPolicy === "shared" &&
          act.fireteamPartnerId &&
          !state.jointActivation.endedUnitIds.includes(act.fireteamPartnerId) &&
          !(act.fireteamPartnerSnapshot?.appliedTriggers ?? []).includes("ft_visited")
      );
      if (action.parsed.hasReload) {
        util -= jointSharedPartnerPending ? 2.0 : 0.35;
      }
      if (didJointPartnerHitTargetEarlier(state, unitId, enemy.profile.id)) {
        util += 1.4;
      }
      if (objEnemyIds.has(enemy.profile.id)) util += 0.9;

      if (util > 0.35 && (!best || util > best.utility + 1e-4)) {
        best = {
          packet: {
            type: "declare_attack", side, unitId, actionKey: action.actionKey, targetUnitId: enemy.profile.id,
            toggles: finalToggles, ...(sinOverride ? { sinDeductionsOverride: sinOverride } : {}),
            ...(action.parsed.hasScatter ? { scatterAngleDeg: Math.floor(rng() * 360) } : {}),
            ...(action.isTormentorChain ? { tormentorPullInches: 12 } : {}),
          },
          utility: util,
          isReload: action.parsed.hasReload,
          reason: `${action.actionMode === "fight" ? "Fight" : action.actionMode === "spell" ? "Cast" : "Shoot"} [${enemy.profile.code}] w/ ${action.shortLabel} (${Math.round((finalPv.odds?.action.hitProb ?? 1) * 100)}% hit, ${Math.round((finalPv.odds?.outOfActionProb ?? 0) * 100)}% OoA)`,
        };
      }
    }
  }

  // Scenario VII (Supply Raid): Attacker prioritizes HEAVY Ranged & Melee strikes on intact Supply Caches
  // Defender Bot NEVER targets or attacks Supply Caches!
  if (isSupplyRaidMatch(state)) {
    const sr = readSupplyRaidData(state);
    if (sr && sr.attackerSide === side) {
      for (const action of actions) {
        if (!action.isMeleeAttack && !action.isRangedAttack) continue;
        const attackableCaches = listAttackableSupplyCachesForUnit(
          state,
          ruleset,
          unitId,
          action
        );
        if (attackableCaches.length === 0) continue;
        const topCache = attackableCaches[0];
        const util = action.isMeleeAttack ? 4.4 : 3.9;
        if (!best || util > best.utility + 1e-4) {
          best = {
            packet: {
              type: "declare_attack",
              side,
              unitId,
              actionKey: action.actionKey,
              targetScenarioMarkerId: topCache.cache.id,
            },
            utility: util,
            reason: `${action.isMeleeAttack ? "Fight" : "Shoot (HEAVY)"} ${topCache.cache.label} w/ ${action.shortLabel}`,
          };
        }
      }
    }
  }

  // Low-priority Field Shrine fallback (with strict 2.5D LoS check!)
  if (!best || best.utility < 1.2) {
    const shrine = state.terrain.find((t) => t.tags.includes("field_shrine") && t.tags.includes(`owner_${oppSide}`));
    const usable = actions.find((a) => a.isRangedAttack || a.isMeleeAttack);
    if (shrine && usable) {
      const sc = polygonCentroid(shrine.points);
      const maxR = typeof usable.rangeInches === "number" ? usable.rangeInches : 1.0;
      const eyeZ = uState.z + getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags);
      if (distance2D({ x: uState.x, y: uState.y }, sc) <= maxR && computePointToPointLoS25D({
        pointA: { x: uState.x, y: uState.y, z: eyeZ }, pointB: { x: sc.x, y: sc.y, z: Math.max(0, shrine.floorZ - 0.5) },
        terrain: state.terrain, infiniteHeightTags: ruleset.los?.infiniteHeightTags, ignoreTerrainIds: new Set([shrine.id]),
      }) !== "BLOCKED") {
        const oppMorale = descriptor.evaluateMorale(state, ruleset, oppSide);
        const shrineUtil = oppMorale.casualtiesWeight + 2 >= oppMorale.threshold ? 1.5 : 0.45;
        if (!best || shrineUtil > best.utility) {
          best = { packet: { type: "declare_attack", side, unitId, actionKey: usable.actionKey, shrineTerrainId: shrine.id }, utility: shrineUtil, reason: "Target enemy Field Shrine (no priority live enemy)" };
        }
      }
    }
  }
  return best;
}

function findBestMoveDestination(input: {
  state: MatchState; side: Side; unitId: string; mode: "move" | "charge" | "retreat" | "dash";
  maxMove: number; chargeTargetId?: string | null; ruleset: RulesetConstants; objectives: EvaluatedObjectiveStatus[];
  forceMandatoryRetreat?: boolean;
}): { x: number; y: number; z: number; utilGain: number; reason: string } | null {
  const { state, side, unitId, mode, maxMove, chargeTargetId, ruleset, objectives, forceMandatoryRetreat } = input;
  const found = findUnit(state, unitId);
  if (!found || maxMove < 0.5) return null;
  const { profile, uState } = found;
  const oppSide = oppositeSide(side);
  const enemies = listAliveUnits(state, ruleset, oppSide);
  const blockers = buildBlockersExcluding(state, ruleset, unitId);
  const isPrideElite = detectSideDeadlySin(state, ruleset, side) === "pride" && unitIsElite(profile, ruleset.catalog);
  const preferRanged = (profile.rangedDice ?? -9) > (profile.meleeDice ?? -9);

  // Local-horizon ray clamping (`<= maxMove + 1.5"`) prevents costly cross-board obstacle detours!
  const rawTargets: Array<{ pt: Point2D; tag: string }> = [];
  const pushTarget = (tx: number, ty: number, tag: string): void => {
    const dx = tx - uState.x;
    const dy = ty - uState.y;
    const len = Math.hypot(dx, dy);
    const maxRay = mode === "charge" ? maxMove + 2.0 : maxMove + 1.5;
    const scale = len > maxRay && len > 1e-4 ? maxRay / len : 1;
    const pt = {
      x: roundCoord(Math.max(1.0, Math.min(state.board.width - 1.0, uState.x + dx * scale))),
      y: roundCoord(Math.max(1.0, Math.min(state.board.height - 1.0, uState.y + dy * scale))),
    };
    if (!rawTargets.some((t) => distance2D(t.pt, pt) < 1.3)) rawTargets.push({ pt, tag });
  };

  const zealousDash =
    mode === "dash"
      ? evaluatePilgrimZealousDashPreview(state, ruleset, unitId)
      : null;

  const fromBelowActive = isFromBelowMatch(state);
  const relicHuntActive = isRelicHuntMatch(state);
  const supplyRaidActive = isSupplyRaidMatch(state);
  const rhData = relicHuntActive ? readRelicHuntData(state) : null;
  const srData = supplyRaidActive ? readSupplyRaidData(state) : null;
  const fbData = fromBelowActive ? readFromBelowData(state) : null;
  const carriedSamples = fromBelowActive
    ? getUnitCarriedIchorSamples(state, unitId)
    : 0;
  const takeSampleUsed = Boolean(
    state.activeActivation?.unitId === unitId &&
      state.activeActivation.appliedTriggers.includes(
        "special_action:scenario_take_sample"
      )
  );
  const nonEmptyPits = fromBelowActive
    ? listIchorPitPieces(state).filter(
        (pit) =>
          (fbData?.pitSamplesByTerrainId[pit.id] ??
            FROM_BELOW_PIT_INITIAL_SAMPLES) > 0
      )
    : [];
  const activeDrops = fromBelowActive
    ? (fbData?.groundDrops ?? []).filter((d) => d.count > 0)
    : [];
  const supYUnit = baseSupportRadiusInWorldDir(uState.rot, profile.base, {
    x: 0,
    y: 1,
  });
  const dzRearTargetYs: number[] = [];
  if (fromBelowActive) {
    for (const dz of state.deploymentZones) {
      if (dz.points.length < 3) continue;
      const ys = dz.points.map((p) => p.y);
      if (Math.min(...ys) <= 0.05) {
        dzRearTargetYs.push(roundCoord(supYUnit + 0.02));
      }
      if (Math.max(...ys) >= state.board.height - 0.05) {
        dzRearTargetYs.push(roundCoord(state.board.height - supYUnit - 0.02));
      }
    }
    if (dzRearTargetYs.length === 0) {
      dzRearTargetYs.push(
        roundCoord(supYUnit + 0.02),
        roundCoord(state.board.height - supYUnit - 0.02)
      );
    }
  }

  if (mode === "charge" && chargeTargetId) {
    const locked = resolveLockedChargeDestination({
      state,
      ruleset,
      chargerId: unitId,
      targetUnitId: chargeTargetId,
      chargeBudget: maxMove,
    });
    const tgt = findUnit(state, chargeTargetId);
    if (locked.ok) {
      const disp = Math.hypot(
        locked.landingPos.x - uState.x,
        locked.landingPos.y - uState.y,
        locked.landingZ - uState.z
      );
      if (disp >= 0.02) {
        return {
          x: locked.landingPos.x,
          y: locked.landingPos.y,
          z: locked.landingZ,
          utilGain: locked.chargeSucceeded ? 40 : 12,
          reason: locked.chargeSucceeded
            ? `Charge [${tgt?.profile.code ?? chargeTargetId}]`
            : `Charge Failed (short by ${locked.shortByInches.toFixed(1)}") toward [${tgt?.profile.code ?? chargeTargetId}]`,
        };
      }
    }
    return null;
  } else if (mode === "dash" && zealousDash?.applies && zealousDash.closestVisibleEnemyId) {
    const tgt = findUnit(state, zealousDash.closestVisibleEnemyId);
    if (tgt) {
      const ang = Math.atan2(tgt.uState.y - uState.y, tgt.uState.x - uState.x);
      for (const off of [0, 0.25, -0.25]) {
        pushTarget(uState.x + Math.cos(ang + off) * maxMove, uState.y + Math.sin(ang + off) * maxMove, `Zealous Dash -> [${tgt.profile.code}]`);
      }
    }
  } else if (mode === "retreat") {
    const baseDir = side === "south" ? -Math.PI / 2 : Math.PI / 2;
    for (const off of [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, -(3 * Math.PI) / 4, Math.PI]) {
      pushTarget(uState.x + Math.cos(baseDir + off) * maxMove, uState.y + Math.sin(baseDir + off) * maxMove, "Retreat");
    }
  } else if (fromBelowActive) {
    // Scenario VIII: From Below tactical movement targets
    if (carriedSamples >= 1) {
      const sortedEdges = [...dzRearTargetYs].sort(
        (a, b) => Math.abs(uState.y - a) - Math.abs(uState.y - b)
      );
      const bestY = sortedEdges[0];
      pushTarget(uState.x, bestY, "Run Samples to DZ Edge");
      pushTarget(Math.max(1.5, uState.x - 2.5), bestY, "Flank to DZ Edge");
      pushTarget(
        Math.min(state.board.width - 1.5, uState.x + 2.5),
        bestY,
        "Flank to DZ Edge"
      );
    } else if (!takeSampleUsed) {
      const sortedDrops = [...activeDrops].sort(
        (a, b) =>
          distance2D({ x: uState.x, y: uState.y }, a) -
          distance2D({ x: uState.x, y: uState.y }, b)
      );
      if (sortedDrops[0]) {
        pushTarget(sortedDrops[0].x, sortedDrops[0].y, "Collect Ground Samples");
      }
      const sortedPits = [...nonEmptyPits].sort(
        (a, b) =>
          distance2D({ x: uState.x, y: uState.y }, polygonCentroid(a.points)) -
          distance2D({ x: uState.x, y: uState.y }, polygonCentroid(b.points))
      );
      if (sortedPits[0]) {
        const approach = computeIchorPitApproachPoint(
          sortedPits[0],
          { x: uState.x, y: uState.y },
          supYUnit
        );
        pushTarget(approach.x, approach.y, `Approach ${sortedPits[0].label}`);
      }
    }
    // Step-clear escape candidate when contacting a volatile pit after scooping/carrying
    const curVolatilePits = findContactedIchorPits(state, unitId, {
      nonEmptyOnly: true,
    });
    if (curVolatilePits.length > 0 && (takeSampleUsed || carriedSamples >= 1)) {
      const pc = polygonCentroid(curVolatilePits[0].points);
      const homeY = side === "south" ? 0 : state.board.height;
      const dx = uState.x - pc.x;
      const dy = uState.y - pc.y;
      const len = Math.hypot(dx, dy);
      const dirX = len > 0.1 ? dx / len : 0;
      const dirY = len > 0.1 ? dy / len : homeY < pc.y ? -1 : 1;
      const stepDist = Math.min(maxMove, 2.2);
      pushTarget(
        uState.x + dirX * stepDist,
        uState.y + dirY * stepDist,
        "Step Clear of Volatile Pit"
      );
      pushTarget(
        uState.x,
        uState.y + (side === "south" ? -stepDist : stepDist),
        "Retire Clear of Pit"
      );
    }
    const baseDir = side === "south" ? Math.PI / 2 : -Math.PI / 2;
    pushTarget(uState.x + Math.cos(baseDir) * maxMove, uState.y + Math.sin(baseDir) * maxMove, "Advance");
  } else if (relicHuntActive && rhData) {
    // Scenario III: Relic Hunt — move toward unclaimed active Reliquaries (prefer #5/#6 on Turns 3-4)
    const activeRels = rhData.reliquaries.filter((r) => r.active);
    const unclaimed = activeRels.filter((r) => r.claimedBySide === null);
    const pool = (unclaimed.length > 0 ? unclaimed : activeRels).sort((a, b) => {
      const permA = state.turn >= 2 && (a.number === 5 || a.number === 6) ? -4 : 0;
      const permB = state.turn >= 2 && (b.number === 5 || b.number === 6) ? -4 : 0;
      const dA = distance2D({ x: uState.x, y: uState.y }, a) + permA;
      const dB = distance2D({ x: uState.x, y: uState.y }, b) + permB;
      return dA - dB;
    });
    if (pool[0]) {
      pushTarget(pool[0].x, pool[0].y, `Claim ${pool[0].label}`);
      if (pool[1]) {
        pushTarget(pool[1].x, pool[1].y, `Contest ${pool[1].label}`);
      }
    }
    const baseDir = side === "south" ? Math.PI / 2 : -Math.PI / 2;
    pushTarget(uState.x + Math.cos(baseDir) * maxMove, uState.y + Math.sin(baseDir) * maxMove, "Advance");
  } else if (supplyRaidActive && srData) {
    // Scenario VII: Supply Raid — Attacker pushes toward intact Caches; Defender screens intact Caches & hunts intruders
    const intactCaches = srData.caches.filter((c) => c.intact);
    const sortedCaches = [...intactCaches].sort(
      (a, b) =>
        distance2D({ x: uState.x, y: uState.y }, a) -
        distance2D({ x: uState.x, y: uState.y }, b)
    );
    if (srData.attackerSide === side) {
      if (sortedCaches[0]) {
        pushTarget(sortedCaches[0].x, sortedCaches[0].y, `Raid ${sortedCaches[0].label}`);
      }
      if (sortedCaches[1]) {
        pushTarget(sortedCaches[1].x, sortedCaches[1].y, `Flank ${sortedCaches[1].label}`);
      }
    } else {
      if (sortedCaches[0]) {
        const homeDir = side === "south" ? -1 : 1;
        pushTarget(sortedCaches[0].x, sortedCaches[0].y + homeDir * 1.6, `Screen ${sortedCaches[0].label}`);
      }
      if (enemies[0]) {
        const nearest = [...enemies].sort(
          (a, b) =>
            distance2D({ x: uState.x, y: uState.y }, { x: a.uState.x, y: a.uState.y }) -
            distance2D({ x: uState.x, y: uState.y }, { x: b.uState.x, y: b.uState.y })
        )[0];
        if (nearest) {
          pushTarget(nearest.uState.x, nearest.uState.y, `Intercept [${nearest.profile.code}]`);
        }
      }
    }
    const baseDir = side === "south" ? Math.PI / 2 : -Math.PI / 2;
    pushTarget(uState.x + Math.cos(baseDir) * maxMove, uState.y + Math.sin(baseDir) * maxMove, "Advance");
  } else {
    const unowned = objectives.filter((o) => o.controlledBy !== side);
    const objPool = (unowned.length > 0 ? unowned : objectives).sort(
      (a, b) => distance2D({ x: uState.x, y: uState.y }, a.center) - distance2D({ x: uState.x, y: uState.y }, b.center)
    );
    if (objPool[0]) {
      pushTarget(objPool[0].center.x, objPool[0].center.y, objPool[0].label);
      const ang = Math.atan2(objPool[0].center.y - uState.y, objPool[0].center.x - uState.x);
      pushTarget(uState.x + Math.cos(ang + 0.5) * maxMove, uState.y + Math.sin(ang + 0.5) * maxMove, `Flank ${objPool[0].label}`);
    }
    const baseDir = side === "south" ? Math.PI / 2 : -Math.PI / 2;
    pushTarget(uState.x + Math.cos(baseDir) * maxMove, uState.y + Math.sin(baseDir) * maxMove, "Advance");
    for (const tp of state.terrain) {
      if (rawTargets.length >= 4) break;
      if (!tp.tags.includes("cover") || tp.tags.includes("impassable") || tp.points.length < 3) continue;
      const c = polygonCentroid(tp.points);
      if (distance2D({ x: uState.x, y: uState.y }, c) <= maxMove + 1.5) pushTarget(c.x, c.y, `Cover (${tp.label})`);
    }
  }

  const nearestEnemy = [...enemies].sort(
    (a, b) => distance2D({ x: uState.x, y: uState.y }, { x: a.uState.x, y: a.uState.y }) - distance2D({ x: uState.x, y: uState.y }, { x: b.uState.x, y: b.uState.y })
  )[0];

  const scorePos = (pos: Point2D, z: number): { score: number; note: string } => {
    let score = 0;
    let note = "Reposition";
    let minUnowned = 99;
    for (const obj of objectives) {
      const own = obj.controlledBy === side;
      const dist = distance2D(pos, obj.center);
      if (isUnitControllingObjective(state, profile, pos, uState.rot, z, obj)) { score += own ? 2.8 : 6.2; note = `Hold ${obj.label}`; }
      if (!own && dist < minUnowned) minUnowned = dist;
    }
    if (minUnowned < 99) score += Math.max(0, 3.6 - minUnowned * 0.14);

    if (mode === "charge" && chargeTargetId) {
      const tgt = findUnit(state, chargeTargetId);
      if (tgt) {
        const g2 = measureBaseEdgeGap2D({ center: pos, rot: uState.rot, base: profile.base }, { center: { x: tgt.uState.x, y: tgt.uState.y }, rot: tgt.uState.rot, base: tgt.profile.base }).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, z, tgt.uState.z);
        const isDownCarrier =
          fromBelowActive &&
          tgt.uState.flags.includes("down") &&
          getUnitCarriedIchorSamples(state, tgt.profile.id) >= 1;
        if (isDownCarrier && g2 <= 0.08 + 1e-4) {
          score += 11.5;
          note = `Charge Flush to Steal [${tgt.profile.code}]`;
        } else {
          score += g3 <= 1.0 + 1e-3 ? 8.5 : Math.max(0, 4.0 - g3 * 0.45);
          note = `Charge [${tgt.profile.code}]`;
        }
      }
    }

    if (fromBelowActive) {
      const candPose = { x: pos.x, y: pos.y, z, rot: uState.rot };
      if (carriedSamples >= 1) {
        if (isUnitTouchingDzRearLongEdge(state, unitId, candPose)) {
          score += 12.0;
          note = "Reach DZ Rear Edge (Secure)";
        } else if (dzRearTargetYs.length > 0) {
          const minEdgeDist = Math.min(
            ...dzRearTargetYs.map((ey) => Math.abs(pos.y - ey))
          );
          score += Math.max(0, 7.5 - minEdgeDist * 0.25);
          if (note === "Reposition") note = "Carry Samples to DZ Edge";
        }
      } else if (!takeSampleUsed) {
        const touchDrops = findContactedGroundDrops(state, unitId, candPose);
        if (touchDrops.length > 0) {
          score += 9.5;
          note = "Reach Dropped Samples";
        } else {
          const touchPits = findContactedIchorPits(state, unitId, {
            nonEmptyOnly: true,
            poseOverride: candPose,
          });
          if (touchPits.length > 0) {
            score += 7.0;
            note = `Reach ${touchPits[0].label}`;
          } else {
            let bestDist = 99;
            for (const d of activeDrops) {
              const dist = distance2D(pos, d);
              if (dist < bestDist) bestDist = dist;
            }
            for (const pit of nonEmptyPits) {
              const dist = distance2D(pos, polygonCentroid(pit.points));
              if (dist < bestDist) bestDist = dist;
            }
            if (bestDist < 99) {
              score += Math.max(0, 5.5 - bestDist * 0.22);
            }
          }
        }
      }

      // Avoid ending Move/Dash in contact with a volatile non-empty pit once already scooped or carrying
      if (takeSampleUsed || carriedSamples >= 1) {
        const endsInVolatile =
          findContactedIchorPits(state, unitId, {
            nonEmptyOnly: true,
            poseOverride: candPose,
          }).length > 0;
        if (endsInVolatile) {
          score -= 6.0;
        }
      }
    }
    if (relicHuntActive && rhData) {
      const candPose = { x: pos.x, y: pos.y, z, rot: uState.rot };
      const nearUnclaimed = findActiveReliquariesWithin1Inch(state, unitId, {
        unclaimedOnly: true,
        poseOverride: candPose,
      });
      if (nearUnclaimed.length > 0) {
        score += 9.5;
        note = `Within 1" of ${nearUnclaimed[0].reliquary.label}`;
      } else {
        const activeRels = rhData.reliquaries.filter((r) => r.active);
        const unclaimed = activeRels.filter((r) => r.claimedBySide === null);
        const pool = unclaimed.length > 0 ? unclaimed : activeRels;
        if (pool.length > 0) {
          const minD = Math.min(...pool.map((r) => distance2D(pos, r)));
          score += Math.max(0, 6.0 - minD * 0.22);
        }
      }
    }
    if (supplyRaidActive && srData) {
      const intactCaches = srData.caches.filter((c) => c.intact);
      if (intactCaches.length > 0) {
        const minD = Math.min(...intactCaches.map((c) => distance2D(pos, c)));
        if (srData.attackerSide === side) {
          if (minD <= 1.55) {
            score += 9.0;
            note = "In Melee of Supply Cache";
          } else {
            score += Math.max(0, 6.2 - minD * 0.22);
          }
        } else {
          score += Math.max(0, 4.2 - Math.abs(minD - 3.0) * 0.25);
        }
      }
    }
    if (nearestEnemy) {
      const d = distance2D(pos, { x: nearestEnemy.uState.x, y: nearestEnemy.uState.y });
      if (!preferRanged) score += Math.max(0, 2.2 - d * 0.08);
      if (d <= 24) {
        const candState: UnitState = { ...uState, x: pos.x, y: pos.y, z };
        if (computeLoS25D({
          observerProfile: profile, observerState: candState, targetProfile: nearestEnemy.profile, targetState: nearestEnemy.uState,
          terrain: state.terrain, statusFlags: ruleset.statusFlags,
          unitOccluders: collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags, [profile.id, nearestEnemy.profile.id]),
        }).status !== "BLOCKED") {
          if (preferRanged) score += 1.4;
          if (evaluateTargetCover25D({
            observerProfile: nearestEnemy.profile, observerState: nearestEnemy.uState, targetProfile: profile, targetState: candState,
            terrain: state.terrain, statusFlags: ruleset.statusFlags, allowDugIn: false,
            contactToleranceInches: ruleset.los?.coverContactToleranceInches ?? 0.5, minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
          }).hasCover) {
            if (isPrideElite && getSideTotalSin(state, ruleset, side) < 3) score -= 0.4;
            else { score += 1.15; if (note === "Reposition") note = "Take Cover"; }
          }
        }
      }
    }
    if (z >= 2.5 && preferRanged) score += 0.9;
    if (doesFootprintTouchDangerousTerrain({ center: pos, rot: uState.rot, base: profile.base }, state.terrain, ruleset.movement.dangerousTag)) score -= 4.5;
    return { score, note };
  };

  const curScore = scorePos({ x: uState.x, y: uState.y }, uState.z).score;
  let bestCand: { x: number; y: number; z: number; utilGain: number; reason: string } | null = null;
  const supX = baseSupportRadiusInWorldDir(uState.rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(uState.rot, profile.base, { x: 0, y: 1 });

  for (const { pt, tag } of rawTargets) {
    const ev = evaluateMovePath3D({
      rawPoints: [{ x: uState.x, y: uState.y }, pt], startZ: uState.z, rot: uState.rot, base: profile.base,
      effHeight: getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags), maxMove, effectiveMoveCharacteristic: maxMove,
      fly: profile.fly, ignoreDifficultTerrain: unitIgnoresDifficultTerrain(profile, ruleset.catalog), autoSnapZ: true, clampToMove: true,
      terrain: state.terrain, movementRules: ruleset.movement, blockers, board: state.board,
      enemyEngagementBuffer: mode === "retreat" ? undefined : {
        opposingSide: oppSide, bufferInches: ruleset.movement.meleeRangeInches,
        exemptUnitIds: mode === "charge" && chargeTargetId ? [chargeTargetId] : undefined,
      },
    });
    const lx = roundCoord(ev.landingPos.x);
    const ly = roundCoord(ev.landingPos.y);
    const lz = roundCoord(ev.landingZ);
    if (Math.hypot(lx - uState.x, ly - uState.y, lz - uState.z) < 0.45) continue;
    if (lx < supX - 1e-3 || lx > state.board.width - supX + 1e-3 || ly < supY - 1e-3 || ly > state.board.height - supY + 1e-3) continue;
    if (!isFootprintCleanAgainstSunkenTrenches({ center: { x: lx, y: ly }, rot: uState.rot, base: profile.base }, lz, state.terrain, ruleset.movement.trenchTag)) continue;
    if (blockers.some((b) => Math.abs(b.z - lz) < 2.0 && areBasesOverlapping2D({ center: { x: lx, y: ly }, rot: uState.rot, base: profile.base }, { center: b.center, rot: b.rot, base: b.base }))) continue;
    if (mode === "retreat") {
      const stillEngaged = enemies.some((e) => {
        const g2 = measureBaseEdgeGap2D(
          { center: { x: lx, y: ly }, rot: uState.rot, base: profile.base },
          { center: { x: e.uState.x, y: e.uState.y }, rot: e.uState.rot, base: e.profile.base }
        ).gap2D;
        return measureBaseEdgeGap3D(g2, lz, e.uState.z) <= ruleset.movement.meleeRangeInches + 0.02;
      });
      if (stillEngaged) continue;
    }
    if (mode === "dash" && zealousDash?.applies) {
      const checkZ = evaluatePilgrimZealousDashPreview(state, ruleset, unitId, { x: lx, y: ly, z: lz });
      if (!checkZ.candidateLegal) continue;
    }

    const risk = (ev.climbEvents.length > 0 && !profile.fly ? 2.2 : 0) + (ev.fallEvents.length > 0 && !profile.fly ? 2.5 : 0) + (ev.dangerousTerrainEvents.length > 0 ? 3.0 : 0);
    const sc = scorePos({ x: lx, y: ly }, lz);
    const gain = sc.score - risk - curScore;
    if (
      (forceMandatoryRetreat || gain > (mode === "charge" ? -0.5 : 0.25)) &&
      (!bestCand || gain > bestCand.utilGain + 1e-4)
    ) {
      bestCand = { x: pt.x, y: pt.y, z: lz, utilGain: gain, reason: `${mode === "dash" ? "Dash" : mode === "charge" ? "Charge" : mode === "retreat" ? "Retreat" : "Move"} [${profile.code}] -> ${sc.note || tag} (+${gain.toFixed(1)} util)` };
      if (!forceMandatoryRetreat && gain >= 2.8) break;
    }
  }
  return bestCand;
}

/**
 * Deterministic `Sparring Bot` resolver for any top `MatchState.interruptStack` frame
 * owned by `side` (`SKIRMISHER` evade, all 4 Hit-Swaps, `Black Grail Shield`,
 * `Observer` `Eye of God`, and `Blessed Icon` / `Unholy Trinket` *Talisman*).
 */
export function chooseBotInterruptAction(
  state: MatchState,
  side: Side,
  options?: TacticalAiOptions
): TacticalAiDecision | null {
  const top = peekInterruptFrame(state);
  if (!top || top.controllerSide !== side) return null;
  const ruleset = options?.ruleset ?? v1_0Ruleset;
  const payload = (top.payload ?? {}) as Record<string, unknown>;
  const ruleTag = String(payload.rule ?? "");

  // 1. SKIRMISHER Pre-Charge D3" Evade (p. 27)
  if (ruleTag === "skirmisher_evade") {
    const phase = String(payload.phase ?? "decide");
    const chargerId = String(payload.chargerId ?? "");
    const targetId = String(payload.targetId ?? "");
    const chargeAllowance = Number(payload.chargeAllowanceInches ?? 8);
    const charger = findUnit(state, chargerId);
    const target = findUnit(state, targetId);

    if (phase === "decide") {
      if (!charger || !target) {
        return {
          packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "hold_ground" },
          reason: "Hold ground (unit unavailable)",
        };
      }
      const gapNow = measureBaseEdgeGap2D(
        { center: { x: charger.uState.x, y: charger.uState.y }, rot: charger.uState.rot, base: charger.profile.base },
        { center: { x: target.uState.x, y: target.uState.y }, rot: target.uState.rot, base: target.profile.base }
      ).gap2D;
      const shouldEvade = gapNow <= chargeAllowance + 0.5;
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: shouldEvade ? "evade_roll" : "hold_ground",
        },
        reason: shouldEvade
          ? `Evade D3" with [${target.profile.code}] against [${charger.profile.code}] Charge`
          : `[${target.profile.code}] already beyond Charge reach — hold ground`,
      };
    }

    // Phase === "reposition": deterministically score radial evade candidates within D3" (>1" from all enemies)
    const d3 = Number(payload.rolledAllowanceInches ?? 1);
    if (!charger || !target) {
      return {
        packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "stay_put" },
        reason: "Stay put (unit unavailable)",
      };
    }
    let bestDest: { x: number; y: number; z: number; rot: number } | null = null;
    let bestScore = -1e9;
    const angles = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
    const radii = [d3, Math.max(0.5, d3 * 0.65)];

    for (const r of radii) {
      for (const deg of angles) {
        const rad = (deg * Math.PI) / 180;
        const candX = roundCoord(target.uState.x + Math.sin(rad) * r);
        const candY = roundCoord(target.uState.y + Math.cos(rad) * r);
        const check = validateSkirmisherEvadeDestination(state, ruleset, targetId, d3, {
          x: candX,
          y: candY,
          rot: target.uState.rot,
        });
        if (!check.ok) continue;

        const simState: MatchState = {
          ...state,
          units: {
            ...state.units,
            [targetId]: { ...target.uState, x: check.x, y: check.y, z: check.z, rot: check.rot },
          },
        };
        const reCands = evaluateChargeTargetCandidates(simState, ruleset, chargerId);
        const reSelf = reCands.find((c) => c.targetId === targetId);
        const createsInterposing = Boolean(reSelf && reSelf.interposingScreens.length > 0);
        const newGap = measureBaseEdgeGap2D(
          { center: { x: charger.uState.x, y: charger.uState.y }, rot: charger.uState.rot, base: charger.profile.base },
          { center: { x: check.x, y: check.y }, rot: check.rot, base: target.profile.base }
        ).gap2D;
        const pushesOutOfReach = newGap > chargeAllowance + 0.05;
        const cov = evaluateTargetCover25D({
          observerProfile: charger.profile,
          observerState: charger.uState,
          targetProfile: target.profile,
          targetState: simState.units[targetId]!,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          allowDugIn: false,
        });
        const score =
          (createsInterposing ? 100 : 0) +
          (pushesOutOfReach ? 60 : 0) +
          newGap * 10 +
          (cov.hasCover ? 8 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestDest = { x: check.x, y: check.y, z: check.z, rot: check.rot };
        }
      }
    }

    if (bestDest) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_evade",
          evadeDestination: bestDest,
        },
        reason: `Evade [${target.profile.code}] to (${bestDest.x.toFixed(1)}", ${bestDest.y.toFixed(1)}")`,
      };
    }
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "stay_put" },
      reason: `[${target.profile.code}] boxed in — stay put (0")`,
    };
  }

  // 2. Post-Hit / Pre-Injury Hit-Swaps (`Bodyguard`, `Meat Shield`, `Secrets of Takwin`, `Cadre of Flesh`)
  if (ruleTag === "hit_swap") {
    const candidates = (payload.candidates as HitSwapCandidate[] | undefined) ?? [];
    const target = findUnit(state, top.sourceUnitId);
    let bestCand: HitSwapCandidate | null = null;
    let bestDelta = 0;

    for (const c of candidates) {
      const prot = findUnit(state, c.protectorId);
      if (!prot || !target) continue;
      // Expendable screens (`Meat Shield` Wretched, `Cadre of Flesh` Ravenous, `Secrets of Takwin` Homunculus)
      // or TOUGH/high-armour Bodyguards protecting higher-value/fragile allies
      let desirability =
        unitThreatValue(target.profile, target.uState) -
        unitThreatValue(prot.profile, prot.uState);
      if (
        c.ruleKind === "meat_shield" ||
        c.ruleKind === "cadre_of_flesh" ||
        c.ruleKind === "secrets_of_takwin"
      ) {
        desirability += 1.0;
      } else {
        const protToughReady =
          prot.profile.keywords.includes("TOUGH") &&
          !prot.uState.flags.includes("tough_spent");
        if (protToughReady) desirability += 0.65;
        if ((target.uState.markers.blood ?? 0) >= 2) desirability += 0.4;
      }
      if (desirability > bestDelta) {
        bestDelta = desirability;
        bestCand = c;
      }
    }

    if (bestCand) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: `redirect:${bestCand.protectorId}`,
        },
        reason: `${bestCand.ruleLabel}: redirect hit onto [${bestCand.protectorCode}]`,
      };
    }
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "keep_target" },
      reason: `Keep hit on [${target?.profile.code ?? top.sourceUnitId}]`,
    };
  }

  // 3. `Black Grail Shield` pre-shot roll
  if (ruleTag === "black_grail_shield") {
    const def = findUnit(state, top.sourceUnitId);
    const blessAvail = def ? def.uState.markers.blessing ?? 0 : 0;
    const spendBless = blessAvail > 0 && def?.profile.keywords.includes("LEADER") ? 1 : 0;
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "roll_shield",
        ...(spendBless > 0 ? { blessingSpent: spendBless } : {}),
      },
      reason: `Roll Black Grail Shield for [${def?.profile.code ?? top.sourceUnitId}]`,
    };
  }

  // 4. `Observer` `Eye of God` failed-roll re-roll
  if (ruleTag === "eye_of_god") {
    const obs = findUnit(state, top.sourceUnitId);
    let safeToReroll = true;
    if (obs && !obs.uState.flags.includes("down")) {
      const ledge = detectLedgeDropOffProximity({
        unitPos: {
          x: obs.uState.x,
          y: obs.uState.y,
          z: obs.uState.z,
          rot: obs.uState.rot,
        },
        base: obs.profile.base,
        effHeight: getEffectiveSilhouetteHeight(obs.profile, obs.uState, ruleset.statusFlags),
        terrain: state.terrain,
        movementRules: ruleset.movement,
        board: state.board,
      });
      if (ledge && ledge.withinThreshold && ledge.dropInches >= 3.0) {
        safeToReroll = false;
      }
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: safeToReroll ? "reroll_eye_of_god" : "keep_failure",
      },
      reason: safeToReroll
        ? `Re-roll failed roll with [${obs?.profile.code ?? top.sourceUnitId}] Eye of God`
        : `Decline Eye of God near ≥3" ledge`,
    };
  }

  // 5. `Blessed Icon` / `Unholy Trinket` *Talisman* Risky-fail activation save
  if (ruleTag === "talisman_save") {
    const act = state.activeActivation;
    const hasHighValueActionsLeft = Boolean(
      act &&
        act.unitId === top.sourceUnitId &&
        (!act.shootUsed || !act.fightUsed || act.movementSlot === null)
    );
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: hasHighValueActionsLeft ? "use_talisman" : "let_end",
      },
      reason: hasHighValueActionsLeft
        ? "Pop Talisman to preserve remaining high-value actions"
        : "Save Talisman (no major actions remaining)",
    };
  }

  // 6. M8B.2: Arbitrary-Direction Straight-Line Forced Move (`Puppet Master` D6", `Parasite Grenades` 3", `Atonement Bell` D3")
  if (ruleTag === "directional_forced_move") {
    const movedUnitId = String(payload.movedUnitId ?? top.sourceUnitId);
    const maxInches = Number(payload.maxInches ?? top.forcedMoveSpec?.maxInches ?? 3);
    const moved = findUnit(state, movedUnitId);
    if (!moved) {
      return {
        packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "skip_forced_move" },
        reason: "Skip directional forced move (unit unavailable)",
      };
    }
    const isEnemy = moved.profile.side !== side;
    const descriptor =
      options?.descriptor ??
      getScenarioDescriptor(state.matchConfig?.scenarioId ?? "claim_no_mans_land");
    const objectives = descriptor.evaluateObjectives(state, ruleset);
    let bestDest: { x: number; y: number; z: number; rot: number } | null = null;
    let bestScore = 0.01;
    const angles = [0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5, 180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5];
    for (const deg of angles) {
      const rad = (deg * Math.PI) / 180;
      const candX = roundCoord(moved.uState.x + Math.sin(rad) * maxInches);
      const candY = roundCoord(moved.uState.y + Math.cos(rad) * maxInches);
      const ev = evaluateDirectionalForcedMovePath(state, ruleset, movedUnitId, maxInches, {
        x: candX,
        y: candY,
        rot: moved.uState.rot,
      });
      if (!ev.ok || ev.spentInches < 0.1) continue;
      let score = 0;
      if (isEnemy) {
        if (ev.fallEvent && ev.fallEvent.dropInches >= 3.0) score += 150 + ev.fallEvent.dropInches * 15;
        if (ev.freeStrikeEnemyIds.length > 0) score += 75 * ev.freeStrikeEnemyIds.length;
        for (const obj of objectives) {
          const dBefore = Math.hypot(moved.uState.x - obj.center.x, moved.uState.y - obj.center.y);
          const dAfter = Math.hypot(ev.x - obj.center.x, ev.y - obj.center.y);
          score += (dAfter - dBefore) * 12;
        }
        score += ev.spentInches * 2;
      } else {
        // Pull friendly model toward nearest objective / away from enemy threat without triggering Free Strikes
        if (ev.fallEvent && ev.fallEvent.dropInches >= 3.0) score -= 200;
        if (ev.freeStrikeEnemyIds.length > 0) score -= 90 * ev.freeStrikeEnemyIds.length;
        for (const obj of objectives) {
          const dBefore = Math.hypot(moved.uState.x - obj.center.x, moved.uState.y - obj.center.y);
          const dAfter = Math.hypot(ev.x - obj.center.x, ev.y - obj.center.y);
          score += (dBefore - dAfter) * 15;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestDest = { x: ev.x, y: ev.y, z: ev.z, rot: ev.rot };
      }
    }
    if (bestDest) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_forced_move",
          forcedMoveDestination: bestDest,
        },
        reason: `Forced move [${moved.profile.code}] to (${bestDest.x.toFixed(1)}", ${bestDest.y.toFixed(1)}")`,
      };
    }
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "skip_forced_move" },
      reason: `Skip forced move on [${moved.profile.code}]`,
    };
  }

  // 7. M8B.2: `Tartarus Claws` `Harrowing Assault` 3" Follow-up
  if (ruleTag === "harrowing_assault") {
    const attackerId = String(payload.attackerId ?? top.sourceUnitId);
    const victimId = String(payload.victimId ?? "");
    const atk = findUnit(state, attackerId);
    if (!atk) {
      return {
        packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "skip_harrowing" },
        reason: "Skip Harrowing Assault",
      };
    }
    let bestDest: { x: number; y: number; z: number; rot: number } | null = null;
    let bestScore = 0;
    const angles = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
    for (const r of [3.0, 2.0, 1.2]) {
      for (const deg of angles) {
        const rad = (deg * Math.PI) / 180;
        const candX = roundCoord(atk.uState.x + Math.sin(rad) * r);
        const candY = roundCoord(atk.uState.y + Math.cos(rad) * r);
        const check = validateHarrowingAssaultDestination(state, ruleset, attackerId, victimId, {
          x: candX,
          y: candY,
          rot: atk.uState.rot,
        });
        if (!check.ok) continue;
        const score = check.adjacentOtherEnemyIds.length > 0 ? 100 + check.spentInches : 0;
        if (score > bestScore) {
          bestScore = score;
          bestDest = { x: check.x, y: check.y, z: check.z, rot: check.rot };
        }
      }
    }
    if (bestDest) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_harrowing",
          evadeDestination: bestDest,
        },
        reason: `Harrowing Assault: chain-engage another enemy with [${atk.profile.code}]`,
      };
    }
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "skip_harrowing" },
      reason: `Decline Harrowing Assault (no secondary enemy within 3")`,
    };
  }

  // 8. M8B.2: `Loudspeakers` 3" Forced-Charge Chorus
  if (ruleTag === "loudspeakers_move") {
    const moverId = String(payload.moverUnitId ?? top.sourceUnitId);
    const opt = computeOptimalLoudspeakersDestination(state, ruleset, moverId);
    if (opt && opt.spentInches > 0.1) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "auto_advance_loudspeakers",
        },
        reason: `Loudspeakers: advance ${opt.spentInches.toFixed(1)}" toward nearest visible enemy`,
      };
    }
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "skip_loudspeakers" },
      reason: "Loudspeakers: stay put",
    };
  }

  // 9. M8B.3a: `Blessing of the Serpent Moon` pre-Injury interrupt
  if (ruleTag === "serpent_moon") {
    const freeByMoloch = Boolean(payload.freeByBrandOfMoloch);
    const maxSin = Number(payload.maxAffordableSin ?? 0);
    const defId = String(payload.defenderId ?? top.sourceUnitId);
    const defU = state.units[defId];
    const blood = defU?.markers.blood ?? 0;
    if (freeByMoloch && top.options.some((o) => o.id === "serpent_6")) {
      return {
        packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: "serpent_6" },
        reason: "Serpent Moon (FREE MAX): −3 Injury Modifier",
      };
    }
    const pickOpt =
      blood >= 3 && maxSin >= 6
        ? "serpent_6"
        : blood >= 2 && maxSin >= 4
        ? "serpent_4"
        : maxSin >= 2 && (blood >= 1 || top.options.some((o) => o.id === "serpent_2"))
        ? "serpent_2"
        : "skip";
    const finalOpt = top.options.some((o) => o.id === pickOpt) ? pickOpt : "skip";
    return {
      packet: { type: "resolve_interrupt", side, frameId: top.frameId, optionId: finalOpt },
      reason: finalOpt === "skip" ? "Conserve Sin (Skip Serpent Moon)" : `Cast Serpent Moon (${finalOpt})`,
    };
  }

  // 10. M8B.3a: `Oracle Beast Cloak` post-Injury interrupt (negate Down/OoA; skip Minor Hit)
  if (ruleTag === "oracle_beast_cloak") {
    const lbl = String(payload.injurySummaryLabel ?? "");
    const freeByMoloch = Boolean(payload.freeByBrandOfMoloch);
    const shouldCast = freeByMoloch || /out of action|ooa|down/i.test(lbl);
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: shouldCast ? "cast_oracle_cloak" : "accept_injury",
      },
      reason: shouldCast
        ? "Oracle Beast Cloak: negate Down/OoA → No Effect"
        : "Accept Minor Hit (conserve fuel)",
    };
  }

  // 11. M8B.3a: `Too Proud to Fall` post-Down interrupt (stay standing to preserve active turn or Elite)
  if (ruleTag === "too_proud_to_fall") {
    const defId = String(payload.defenderId ?? top.sourceUnitId);
    const defProf = findUnit(state, defId)?.profile;
    const isActive = Boolean(payload.endActivationIfDown);
    const isElite = Boolean(defProf?.keywords.some((k) => k.toUpperCase() === "ELITE"));
    const shouldCast = isActive || isElite || Boolean(payload.freeByBrandOfMoloch);
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: shouldCast ? "cast_too_proud" : "fall_down",
      },
      reason: shouldCast
        ? "Too Proud to Fall: stay standing"
        : "Decline Too Proud to Fall",
    };
  }

  // 12. M8B.3a: Greed `Fool's Reward` (`Fill Pockets`) — never take suicidal repeat Flamethrower hits
  if (ruleTag === "fools_reward_pockets") {
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "decline_pockets",
      },
      reason: "Decline Fill Pockets (avoid repeat Fool's Reward hit)",
    };
  }

  // 13. M8B.3b: `Flower of Lytos` — consume to pull enemy into melee while staying safe
  if (ruleTag === "flower_of_lytos") {
    const chargerId = String(payload.chargerId ?? top.actorUnitId ?? "");
    const targetId = String(payload.targetId ?? "");
    const pullMax = Number(payload.targetPullMaxInches ?? 0);
    const ch = findUnit(state, chargerId);
    const tg = findUnit(state, targetId);
    let wantFlower = false;
    if (ch && tg) {
      const gap = measureBaseEdgeGap2D(
        { center: { x: ch.uState.x, y: ch.uState.y }, rot: ch.uState.rot, base: ch.profile.base },
        { center: { x: tg.uState.x, y: tg.uState.y }, rot: tg.uState.rot, base: tg.profile.base }
      ).gap2D;
      wantFlower = gap <= pullMax + 0.5;
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: wantFlower ? "use_flower_of_lytos" : "normal_charge",
      },
      reason: wantFlower
        ? "Flower of Lytos: pull target into melee"
        : "Keep Flower of Lytos and charge normally",
    };
  }

  // 14. M8B.3b: `Petals of Blood Roses` — always shift BLAST off friendly DEMONIC models
  if (ruleTag === "petals_of_blood_roses") {
    const phase = String(payload.phase ?? "decide");
    if (phase === "place") {
      const defPt = payload.defaultShiftPoint as { x: number; y: number; z: number } | undefined;
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_shift",
          ...(defPt ? { shiftPoint: defPt } : {}),
        },
        reason: "Petals of Blood Roses: shift BLAST onto safest bearing",
      };
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "use_petals",
      },
      reason: "Petals of Blood Roses: roll 1D6\" to shift incoming BLAST",
    };
  }

  // 15. M8B.3b: Lust `Astrágaloi` (`Tempt Fate`) — EV-optimal <7 / >7 bet (avoids +3 Sin disaster on =7)
  if (ruleTag === "astragaloi_bet") {
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "bet_under_7",
      },
      reason: "Astrágaloi: bet <7 (highest survival EV, avoids +3 Sin risk)",
    };
  }

  // 16. M8B.3b: Lust `Naamahrite Scourge` (`As the Tyrant Made Us`) — IGNORE ARMOUR if low/0 armour, else +1 SIN
  if (ruleTag === "naamahrite_scourge") {
    const targetId = String(payload.targetId ?? top.sourceUnitId);
    const tg = findUnit(state, targetId);
    const armourVal = Math.abs(tg?.profile.armour ?? tg?.profile.stats?.armour ?? 0);
    const opt = armourVal <= 1 ? "ignore_armour" : "grant_sin";
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: opt,
      },
      reason:
        opt === "ignore_armour"
          ? "Naamahrite Scourge: accept IGNORE ARMOUR (low armour + Minor→No Effect)"
          : "Naamahrite Scourge: grant +1 SIN to preserve heavy armour",
    };
  }

  // 17. M8B.3b: Greed `Herodic Hammer` (`Press Down`) — always take free 2nd Melee Attack
  if (ruleTag === "herodic_press_down") {
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "press_down_attack",
      },
      reason: "Herodic Hammer Press Down: take bonus Melee Attack",
    };
  }

  // 18. M8B.3b: Wrath `Spear of Apollyon` (`Rend the World`) — optimal pairing (lowest on self, highest on enemies)
  if (ruleTag === "rend_the_world_pair") {
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "pair_optimal",
      },
      reason: "Spear of Apollyon: assign optimal Blood Marker pairing",
    };
  }

  // 19. M8B.4: `Temporal Assassin` — split through time onto a legal 2nd Charge target
  if (ruleTag === "temporal_assassin_split") {
    const splitOpt = top.options.find((o) => o.id.startsWith("split:"));
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: splitOpt?.id ?? "standard_charge",
      },
      reason: splitOpt
        ? "Temporal Assassin: split through time onto 2nd target"
        : "Temporal Assassin: standard single-target Charge",
    };
  }

  // 20. M8B.4: `Temporal Assassin` Target-2 <= 1.0" redeploy & `Bow of Alamut` Temporal Slipstream
  if (
    ruleTag === "temporal_assassin_redeploy" ||
    ruleTag === "temporal_slipstream"
  ) {
    const unitId = String(payload.assassinId ?? payload.attackerId ?? top.sourceUnitId);
    const anchorId = String(payload.target2Id ?? payload.targetId ?? "");
    const spot = anchorId
      ? findBestLegalTargetRingSpot(state, ruleset, unitId, anchorId, 1.0)
      : null;
    if (spot) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_evade",
          evadeDestination: spot,
        },
        reason:
          ruleTag === "temporal_slipstream"
            ? "Bow of Alamut: Temporal Slipstream blink within 1\" of target"
            : "Temporal Assassin: blink within 1\" of Target 2 for 2nd Fight",
      };
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId:
          ruleTag === "temporal_slipstream" ? "stay_put" : "skip_redeploy",
      },
      reason: "No legal ≤1\" target-ring blink spot — stay put",
    };
  }

  // 21. M8B.4: `Time Slip` (standard miss, post-SCATTER pre-BLAST, and Retreat Free Strike)
  if (ruleTag === "time_slip") {
    const assassinId = String(payload.assassinId ?? top.sourceUnitId);
    const avoidPt = (payload.landedPoint as { x: number; y: number } | undefined) ?? null;
    const spot = findBestTimeSlipSpot(state, ruleset, assassinId, avoidPt);
    if (spot) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_evade",
          evadeDestination: spot,
        },
        reason: "Time Slip: blink ≤6\" (>1\" from enemies)",
      };
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "stay_put",
      },
      reason: "Time Slip: stay put (no clear ≤6\" spot)",
    };
  }

  // 22. M8B.4: `Secret Paths` Turn 2+ 4-edge battlefield arrival (with blocked-edge pass guard)
  if (ruleTag === "secret_paths_arrival") {
    const assassinId = String(payload.assassinId ?? top.sourceUnitId);
    const prof = state.rosters[side].profiles.find((p) => p.id === assassinId);
    const desc =
      options?.descriptor ??
      getScenarioDescriptor(state.matchConfig?.scenarioId ?? "claim_no_mans_land");
    const spot = prof
      ? findBestSecretPathsArrivalSpot(state, ruleset, desc, prof)
      : null;
    if (spot) {
      return {
        packet: {
          type: "resolve_interrupt",
          side,
          frameId: top.frameId,
          optionId: "confirm_evade",
          evadeDestination: spot,
        },
        reason: `Secret Paths: arrive on battlefield edge at (${spot.x.toFixed(1)}", ${spot.y.toFixed(1)}")`,
      };
    }
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "cannot_arrive_pass",
      },
      reason: "Secret Paths: all edges blocked within 8\" — pass arrival for this Turn",
    };
  }

  // 23. M8B.4: `Silahdar` `Rapid Redeployment`
  if (ruleTag === "rapid_redeploy") {
    return {
      packet: {
        type: "resolve_interrupt",
        side,
        frameId: top.frameId,
        optionId: "skip_rapid_redeploy",
      },
      reason: "Rapid Redeployment: keep deployed positions",
    };
  }

  return {
    packet: {
      type: "resolve_interrupt",
      side,
      frameId: top.frameId,
      optionId: top.options[0]?.id ?? "",
    },
    reason: `Resolve interrupt "${top.title}"`,
  };
}

export function chooseNextMatchAction(state: MatchState, side: Side, options?: TacticalAiOptions): TacticalAiDecision {
  const ruleset = options?.ruleset ?? v1_0Ruleset;
  const descriptor = options?.descriptor ?? getScenarioDescriptor(state.matchConfig?.scenarioId ?? "claim_no_mans_land");
  const rng = createMulberry32((state.matchConfig?.seed ?? 1) ^ Math.imul((state.actionLog?.length ?? 0) + 1, 0x9e3779b1) ^ hashSeedInput(side));

  const awaiting = getAwaitingSide(state, ruleset);
  if (awaiting && awaiting !== side) throw new Error(`chooseNextMatchAction called for "${side}", but match is awaiting "${awaiting}".`);
  const botInterrupt = chooseBotInterruptAction(state, side, options);
  if (botInterrupt) return botInterrupt;
  if (state.pendingReaction) return decidePendingReaction(state, side, ruleset, rng);

  const sc = state.scenarioState;
  if (!sc || sc.phase === "game_over") throw new Error("Match is over or not initialized.");
  if (sc.phase === "terrain_review") return { packet: { type: "lock_terrain", side }, reason: "Lock battlefield and start DZ roll-off" };
  if (sc.phase === "deployment_rolloff") return { packet: { type: "resolve_dz_choice", side, swapSides: false }, reason: "Confirm Deployment Zones" };

  if (sc.phase === "pre_deploy_markers") {
    const pt =
      descriptor.findAutoPreDeployMarkerPlacement?.(state, ruleset, side) ??
      findAutoSupplyCachePlacement(state, ruleset, side);
    if (pt) {
      return {
        packet: { type: "place_scenario_marker", side, x: pt.x, y: pt.y },
        reason: `Place ${sc.preDeployMarkers?.markerKindLabel ?? "Scenario Marker"} at (${pt.x.toFixed(1)}", ${pt.y.toFixed(1)}")`,
      };
    }
    return {
      packet: { type: "auto_place_scenario_markers", side },
      reason: "Auto-place remaining scenario markers",
    };
  }

  if (sc.phase === "turn_start_reinforcements") {
    const placeable = listPlaceableReinforcementUnitsForSide(
      state,
      ruleset,
      descriptor,
      side
    );
    if (placeable.length === 0) {
      return {
        packet: { type: "auto_deploy_reinforcements", side },
        reason: "Advance Turn-start Reinforcements wave",
      };
    }
    const chosen = [...placeable].sort((a, b) => {
      const vA = (a.ducats ?? a.stats?.costDucats ?? 50) + (a.keywords.includes("ELITE") ? 40 : 0);
      const vB = (b.ducats ?? b.stats?.costDucats ?? 50) + (b.keywords.includes("ELITE") ? 40 : 0);
      return vB - vA || a.id.localeCompare(b.id);
    })[0];

    let preferNear: Point2D | null = null;
    const rh = readRelicHuntData(state);
    const sr = readSupplyRaidData(state);
    if (rh) {
      const actRel = rh.reliquaries.find((r) => r.active && r.claimedBySide === null) ?? rh.reliquaries.find((r) => r.active);
      if (actRel) preferNear = { x: actRel.x, y: actRel.y };
    } else if (sr) {
      const intact = sr.caches.find((c) => c.intact);
      if (intact) preferNear = { x: intact.x, y: intact.y };
    }

    const spot = findLegalReinforcementSpot(state, ruleset, descriptor, chosen, {
      preferNearPoint: preferNear,
    });
    if (spot) {
      return {
        packet: {
          type: "deploy_reinforcement_unit",
          side,
          unitId: chosen.id,
          x: spot.x,
          y: spot.y,
          z: spot.z,
          rot: spot.rot,
          useMartyrdomPills: true,
        },
        reason: `Deploy Reinforcement [${chosen.code}] on DZ edge (>8" from enemies)`,
      };
    }
    return {
      packet: { type: "auto_deploy_reinforcements", side },
      reason: "Auto-deploy Turn-start Reinforcements",
    };
  }

  if (sc.phase === "deployment") {
    const step = getEligibleBenchUnitsForCurrentStep(state, ruleset, descriptor);
    if (!step || step.units.length === 0) return { packet: { type: "auto_deploy_remaining", side }, reason: "Auto-deploy remaining" };
    const unit = [...step.units].sort((a, b) => a.id.localeCompare(b.id))[0];
    const cls = descriptor.classifyDeploymentUnit(state, ruleset, unit);
    const isInfil = cls.isInfiltrator;

    if (isInfil && sc.deployment?.wave === "infiltrator") {
      const bestInfil = findBestSpecialInfiltratorPlacement(state, ruleset, descriptor, unit);
      if (bestInfil) {
        return {
          packet: {
            type: "deploy_unit",
            side,
            unitId: unit.id,
            x: bestInfil.x,
            y: bestInfil.y,
            z: bestInfil.z,
            rot: bestInfil.rot,
            useNormalFallback: !bestInfil.deployedViaSpecialInfiltrator,
            useMartyrdomPills: true,
          },
          reason: bestInfil.deployedViaSpecialInfiltrator
            ? `Infiltrate [${unit.code}] covertly out of LoS (≥8" from enemies)`
            : `Deploy [${unit.code}] in ${bestInfil.tier === "own_dz" ? "Own DZ" : '+6" Infiltrator band'}`,
        };
      }
    }

    const ownDz = state.deploymentZones.find((d) => d.side === side);
    const bw = state.board.width;
    const bh = state.board.height;
    const dzMinY = ownDz ? Math.min(...ownDz.points.map((p) => p.y)) : side === "south" ? 0 : bh - 6;
    const dzMaxY = ownDz ? Math.max(...ownDz.points.map((p) => p.y)) : side === "south" ? 6 : bh;
    const useNormalFallback =
      isInfil &&
      (sc.deployment?.infiltratorMode === "normal" ||
        sc.deployment?.wave === "standard");
    const band = isInfil ? sc.deployment?.infiltratorBandInches ?? 6 : 0;
    const defaultRot = side === "south" ? 0 : 180;
    const yList = side === "south"
      ? isInfil ? [dzMaxY + band - 1.4, dzMaxY + 2.5, dzMaxY - 1.5, dzMinY + 2.0] : [dzMaxY - 1.4, (dzMinY + dzMaxY) * 0.5, dzMinY + 1.5]
      : isInfil ? [dzMinY - band + 1.4, dzMinY - 2.5, dzMinY + 1.5, dzMaxY - 2.0] : [dzMinY + 1.4, (dzMinY + dzMaxY) * 0.5, dzMaxY - 1.5];
    for (const cy of yList) {
      for (let k = 0; k <= 14; k++) {
        const frac = k % 2 === 0 ? 0.5 + (k / 28) * 0.86 : 0.5 - ((k + 1) / 28) * 0.86;
        const cx = roundCoord(Math.max(1.5, Math.min(bw - 1.5, frac * bw)));
        const res = validateDeploymentPlacement(state, ruleset, descriptor, { unitId: unit.id, x: cx, y: cy, rot: defaultRot, useNormalFallback });
        if (!res.ok) continue;
        const fp = { center: { x: cx, y: cy }, rot: res.rot, base: unit.base };
        if (!isFootprintCleanAgainstSunkenTrenches(fp, res.z, state.terrain, ruleset.movement.trenchTag) || doesFootprintTouchDangerousTerrain(fp, state.terrain, ruleset.movement.dangerousTag)) continue;
        return {
          packet: { type: "deploy_unit", side, unitId: unit.id, x: cx, y: cy, z: res.z, rot: res.rot, useNormalFallback, useMartyrdomPills: true },
          reason: `Deploy [${unit.code}] ${isInfil ? "forward in Infiltrator band" : "on frontline"}`,
        };
      }
    }
    return { packet: { type: "auto_deploy_remaining", side }, reason: `Auto-deploy [${unit.code}]` };
  }

  if (sc.phase === "post_deploy_secret") {
    if (descriptor.id === "hunt_for_heroes") {
      const pick = chooseBotHuntForHeroesSecret(state, ruleset, side);
      return {
        packet: {
          type: "select_scenario_post_deploy",
          side,
          assetUnitId: pick.assetUnitId,
          markUnitIds: pick.markUnitIds,
        },
        reason: "🤖 Bot locked Secret Marks & Asset",
      };
    }
    if (descriptor.id === "the_high_ground") {
      const pick = chooseBotHighGroundSecret(state, ruleset, side);
      return {
        packet: {
          type: "select_scenario_post_deploy",
          side,
          priorityObjectiveId: pick.priorityObjectiveId,
        },
        reason: "🤖 Bot locked Secret Top Priority Objective",
      };
    }
    return {
      packet: { type: "select_scenario_post_deploy", side },
      reason: "🤖 Bot locked Secret Intel",
    };
  }

  if (sc.phase === "initiative") {
    const init = sc.initiative!;
    if (init.morpheanMindAvailable && !init.morpheanMindDecided) {
      const enemies = listAliveUnits(state, ruleset, oppositeSide(side));
      const top = [...enemies].sort((a, b) => unitThreatValue(b.profile, b.uState) - unitThreatValue(a.profile, a.uState) || a.profile.id.localeCompare(b.profile.id))[0];
      if (top && enemies.length >= 2) {
        return { packet: { type: "morphean_mind_decision", side, giveInitiative: true, lockedEnemyUnitId: top.profile.id }, reason: `Morphean Mind: lock enemy [${top.profile.code}]` };
      }
      return { packet: { type: "morphean_mind_decision", side, giveInitiative: false }, reason: "Keep Initiative" };
    }
    return { packet: { type: "choose_first_activation", side, firstSide: side }, reason: `Take first activation on Turn ${state.turn}` };
  }

  if (sc.phase === "morale") {
    const mp = sc.moralePhase!;
    if (descriptor.moraleEnabled !== false) {
      if (!mp.orderDecided && !mp.checkedSides.south && !mp.checkedSides.north) {
        return { packet: { type: "choose_morale_order", side, firstSide: oppositeSide(side) }, reason: "Order opponent to roll Morale first" };
      }
      if (!mp.checkedSides[side]) return { packet: { type: "resolve_morale_check", side, targetSide: side, mode: "roll" }, reason: `Roll Turn ${state.turn} Morale Check` };
    }
    return { packet: { type: "score_turn_objectives", side }, reason: `Score Turn ${state.turn} Objectives` };
  }

  if (!state.activeActivation) {
    // M8B.2: Respect `forcedNextActivation` (`Hold Your Fire!` / `Voice of God`)
    const forcedLock = resolveValidForcedNextActivation(state, ruleset);
    if (forcedLock && forcedLock.side === side) {
      const lockedUnit = findUnit(state, forcedLock.unitId);
      if (lockedUnit) {
        const eligiblePartners = listEligibleJointActivationPartners(
          state,
          ruleset,
          lockedUnit.profile.id
        );
        const chosenPartner = eligiblePartners[0] ?? null;
        return {
          packet: {
            type: "start_activation",
            side,
            unitId: lockedUnit.profile.id,
            ...(chosenPartner ? { jointPartnerUnitId: chosenPartner.partnerId } : {}),
          },
          reason: `Forced Activation (${forcedLock.reason ?? "Turn Hijack"}): [${lockedUnit.profile.code}]`,
        };
      }
    }
    const alive = listAliveUnits(state, ruleset, side).filter(
      (x) => !x.uState.flags.includes("activated") && !isUnitLockedByMorpheanMind(state, ruleset, x.profile.id).locked
    );
    const nonDef = alive.filter((x) => !x.uState.flags.includes("deferred"));
    const pool = nonDef.length > 0 ? nonDef : alive;
    if (pool.length === 0) {
      // M8B.4: Check ready Turn 2+ off-board Secret Paths reserves before concluding turn
      const readyReserveId = Object.entries(state.offBoardReserves ?? {}).find(
        ([uid, entry]) =>
          Boolean(entry) &&
          entry.side === side &&
          !state.units[uid] &&
          state.turn >= entry.minTurn &&
          entry.blockedTurn !== state.turn
      )?.[0];
      if (readyReserveId) {
        const rp = state.rosters[side].profiles.find((p) => p.id === readyReserveId);
        return {
          packet: {
            type: "start_activation",
            side,
            unitId: readyReserveId,
          },
          reason: `Activate [${rp?.code ?? readyReserveId}] from Secret Paths Reserve`,
        };
      }
      if (!hasUnactivatedUnitsForSide(state, ruleset, "south") && !hasUnactivatedUnitsForSide(state, ruleset, "north")) {
        return { packet: { type: "begin_morale_phase", side }, reason: "Advance to Morale Phase" };
      }
      throw new Error(`No ready units for ${side}.`);
    }
    const chosen = [...pool].sort((a, b) => unitThreatValue(b.profile, b.uState) - unitThreatValue(a.profile, a.uState) || a.profile.id.localeCompare(b.profile.id))[0];
    const eligiblePartners = listEligibleJointActivationPartners(state, ruleset, chosen.profile.id);
    const chosenPartner = eligiblePartners[0] ?? null;
    return {
      packet: {
        type: "start_activation",
        side,
        unitId: chosen.profile.id,
        ...(chosenPartner ? { jointPartnerUnitId: chosenPartner.partnerId } : {}),
      },
      reason: `Activate [${chosen.profile.code}]${
        chosenPartner ? ` + ${chosenPartner.ruleLabel} [${chosenPartner.code}]` : ""
      }`,
    };
  }

  const act = state.activeActivation;
  const activeUnit = findUnit(state, act.unitId);
  const econ = activeUnit ? evaluateActivationEconomy(state, ruleset, activeUnit.profile.id) : null;
  if (!activeUnit || !econ) return { packet: { type: "end_activation", side, unitId: act.unitId }, reason: "End activation" };
  const { profile, uState } = activeUnit;

  if (act.downDecision === "pending") {
    const pinningLion = findPinningEnemyLionOfJabir(state, ruleset, profile.id);
    if (pinningLion) {
      return {
        packet: { type: "stand_up_decision", side, unitId: profile.id, decision: "stay_down" },
        reason: `[${profile.code}] stays Down (pinned by Lion of Jabir [${pinningLion.code}])`,
      };
    }
    return {
      packet: { type: "stand_up_decision", side, unitId: profile.id, decision: unitStandsUpWithoutPenalty(profile, ruleset.catalog) ? "stood_free" : "stood_half" },
      reason: `[${profile.code}] stands up from Down`,
    };
  }
  // M8B.3a: Obey Lust `Call of the Flesh` compulsion first so the Bot never stalls!
  if (econ.callOfTheFleshPending && act.movementSlot === null) {
    const comp = econ.callOfTheFleshPending;
    const caster = findUnit(state, comp.casterId);
    if (caster) {
      if (comp.requiredAction === "charge" && econ.chargeStatus.enabled) {
        return {
          packet: {
            type: "declare_charge",
            side,
            unitId: profile.id,
            targetUnitId: caster.profile.id,
          },
          reason: `Call of the Flesh: compulsory Charge toward [${caster.profile.code}]`,
        };
      }
      const cotfObjectives = descriptor.evaluateObjectives(state, ruleset);
      if (comp.requiredAction === "retreat" && econ.retreatStatus.enabled) {
        const ret = findBestMoveDestination({
          state,
          side,
          unitId: profile.id,
          mode: "retreat",
          maxMove: act.moveAllowanceInches,
          ruleset,
          objectives: cotfObjectives,
          forceMandatoryRetreat: true,
        });
        if (ret) {
          return {
            packet: {
              type: "move_unit",
              side,
              unitId: profile.id,
              mode: "retreat",
              x: ret.x,
              y: ret.y,
              z: ret.z,
            },
            reason: `Call of the Flesh: compulsory Retreat toward [${caster.profile.code}]`,
          };
        }
      }
      if (comp.requiredAction === "move" && econ.moveStatus.enabled) {
        const mv = findBestMoveDestination({
          state,
          side,
          unitId: profile.id,
          mode: "move",
          maxMove: act.moveAllowanceInches,
          ruleset,
          objectives: cotfObjectives,
        });
        if (mv) {
          return {
            packet: {
              type: "move_unit",
              side,
              unitId: profile.id,
              mode: "move",
              x: mv.x,
              y: mv.y,
              z: mv.z,
            },
            reason: `Call of the Flesh: compulsory Move toward [${caster.profile.code}]`,
          };
        }
      }
    }
  }

  // M8B.3a: Brand of Moloch `Infanticide ACTION` before casting an expensive spell
  if (
    !act.appliedTriggers.includes("special_action:infanticide") &&
    !act.appliedTriggers.includes("brand_of_moloch_free_spell") &&
    econ.castSpellStatus.enabled
  ) {
    const wretcheds = findEligibleInfanticideWretchedTargets(state, ruleset, profile.id);
    if (wretcheds.length > 0 && getSideTotalSin(state, ruleset, side) < 3) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "infanticide",
          targetUnitId: wretcheds[0].unitId,
        },
        reason: `Infanticide ACTION: sacrifice [${wretcheds[0].code}] for FREE MAX Goetic Spell`,
      };
    }
  }

  // M8B.3b: Sin Eater `Purge ACTION` (onto >=3" ledge drops) & `Devour the Guilty ACTION`
  if (unitIsSinEater(profile, ruleset.catalog)) {
    const stowed = findStowedUnitInCarrier(state, profile.id);
    if (stowed && !act.appliedTriggers.includes("special_action:purge")) {
      // Purge an enemy onto a >=3.0" ledge drop if available, or purge a friendly ally so it can activate
      const isEnemyVictim = stowed.profile.side !== side;
      const bestSpot = findBestSinEaterReleasePlacement({
        state,
        ruleset,
        carrierId: profile.id,
        victimId: stowed.unitId,
        preferLedgeDrop: isEnemyVictim,
      });
      const shouldPurge =
        Boolean(bestSpot) &&
        ((isEnemyVictim &&
          bestSpot!.dropInches >= ruleset.movement.fallMinDropInches - 1e-4) ||
          (!isEnemyVictim && !stowed.uState.flags.includes("activated")));
      if (shouldPurge && bestSpot) {
        return {
          packet: {
            type: "unit_special_action",
            side,
            unitId: profile.id,
            actionId: "purge",
            targetPoint: { x: bestSpot.x, y: bestSpot.y, z: bestSpot.z },
            preferLedgeDrop: isEnemyVictim,
          },
          reason: isEnemyVictim
            ? `Purge [${stowed.profile.code}] off ${bestSpot.dropInches.toFixed(1)}" ledge`
            : `Purge friendly [${stowed.profile.code}] so it can activate`,
        };
      }
    }
    if (!stowed && !act.appliedTriggers.includes("special_action:devour_the_guilty")) {
      const devourEnemies = listSinEaterDevourTargets(
        state,
        ruleset,
        profile.id,
        act.appliedTriggers
      ).filter((t) => !t.isFriendly);
      if (devourEnemies.length > 0) {
        // Prioritize 5-Blood instant kills or high-value ELITE targets
        const ranked = [...devourEnemies].sort((a, b) => {
          const au = state.units[a.unitId];
          const bu = state.units[b.unitId];
          const ap = findUnit(state, a.unitId)?.profile;
          const bp = findUnit(state, b.unitId)?.profile;
          const aScore =
            ((au?.markers.blood ?? 0) >= 5 ? 50 : 0) +
            (ap && unitIsElite(ap, ruleset.catalog) ? 25 : 0) +
            (au?.markers.blood ?? 0) * 3;
          const bScore =
            ((bu?.markers.blood ?? 0) >= 5 ? 50 : 0) +
            (bp && unitIsElite(bp, ruleset.catalog) ? 25 : 0) +
            (bu?.markers.blood ?? 0) * 3;
          return bScore - aScore || a.gapInches - b.gapInches;
        });
        return {
          packet: {
            type: "unit_special_action",
            side,
            unitId: profile.id,
            actionId: "devour_the_guilty",
            targetUnitId: ranked[0]!.unitId,
          },
          reason: `Devour the Guilty: swallow [${ranked[0]!.code}]`,
        };
      }
    }
  }

  const m8b3bLiveEnemies = state.rosters[oppositeSide(side)].profiles
    .map((ep) => ({ profile: ep, uState: state.units[ep.id] }))
    .filter(
      (e): e is { profile: UnitProfile; uState: UnitState } =>
        Boolean(e.uState && !isUnitNonBlocking(e.uState, ruleset.statusFlags))
    );

  // M8B.3b: Lust `Astrágaloi` (`Tempt Fate ACTION` — once/game vs enemy <=6")
  if (
    !act.appliedTriggers.includes("special_action:tempt_fate") &&
    unitHasActiveAstragaloi(profile, uState, ruleset.catalog)
  ) {
    const tfTarget = m8b3bLiveEnemies.find(
      (e) =>
        measureBaseEdgeGap3D(
          measureBaseEdgeGap2D(
            { center: { x: uState.x, y: uState.y }, rot: uState.rot, base: profile.base },
            { center: { x: e.uState.x, y: e.uState.y }, rot: e.uState.rot, base: e.profile.base }
          ).gap2D,
          uState.z,
          e.uState.z
        ) <= 6.0 + 1e-3
    );
    if (tfTarget) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "tempt_fate",
          targetUnitId: tfTarget.profile.id,
        },
        reason: `Astrágaloi Tempt Fate on [${tfTarget.profile.code}]`,
      };
    }
  }

  // M8B.3b: Wrath `Spear of Apollyon` (`Rend the World ACTION` — replaces Fight if >=2 enemies lined up)
  if (
    !act.fightUsed &&
    !act.appliedTriggers.includes("special_action:rend_the_world") &&
    unitHasSpearOfApollyon(profile, ruleset.catalog) &&
    getSideTotalSin(state, ruleset, side) >= 2
  ) {
    let bestRend: { pt: { x: number; y: number; z: number }; enemyCount: number; sinCount: number } | null =
      null;
    const availSin = getSideTotalSin(state, ruleset, side);
    for (const e of m8b3bLiveEnemies) {
      const lineEv = evaluateRendTheWorldLine({
        state,
        ruleset,
        actorId: profile.id,
        targetPoint: { x: e.uState.x, y: e.uState.y, z: e.uState.z },
      });
      if (!lineEv.ok) continue;
      const hitEnemies = lineEv.touchedModels.filter((m) => !m.isFriendly).length;
      if (hitEnemies >= 2 && (!bestRend || hitEnemies > bestRend.enemyCount)) {
        bestRend = {
          pt: lineEv.endPoint,
          enemyCount: hitEnemies,
          sinCount: Math.min(availSin, hitEnemies + 1),
        };
      }
    }
    if (bestRend) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "rend_the_world",
          targetPoint: bestRend.pt,
          sinCount: bestRend.sinCount,
        },
        reason: `Spear of Apollyon Rend the World (${bestRend.enemyCount} enemies lined up, ${bestRend.sinCount} Sin)`,
      };
    }
  }

  // M8B.3a: New Cast Spell ACTION Goetic Spells (Uncaring Gluttony, Greedy Hearts, What is Yours is Mine, Goetic Portal)
  if (econ.castSpellStatus.enabled) {
    if (canCastGoeticSpell(state, ruleset, profile.id, "up_uncaringgluttony").canCast) {
      const ugTargets = listUncaringGluttonyTargets(state, ruleset, profile.id);
      if (ugTargets.length > 0) {
        return {
          packet: {
            type: "cast_goetic_spell",
            side,
            unitId: profile.id,
            spellId: "up_uncaringgluttony",
            targetUnitId: ugTargets[0].unitId,
            targetEquipmentId: ugTargets[0].eligibleEquipment[0].id,
          },
          reason: `Cast Uncaring Gluttony: disable ${ugTargets[0].eligibleEquipment[0].name} on [${ugTargets[0].code}]`,
        };
      }
    }
    if (canCastGoeticSpell(state, ruleset, profile.id, "up_greedyhearts").canCast) {
      const ghDonors = collectGreedyHeartsEligibleDonors(state, ruleset, profile.id);
      const totalAvail = ghDonors.reduce(
        (s, d) => s + d.available.blessing + d.available.sin + d.available.blood + d.available.infection,
        0
      );
      if (totalAvail >= 2) {
        return {
          packet: {
            type: "cast_goetic_spell",
            side,
            unitId: profile.id,
            spellId: "up_greedyhearts",
          },
          reason: `Cast Greedy Hearts (steal ${Math.min(6, totalAvail)} markers within 3")`,
        };
      }
    }
    if (canCastGoeticSpell(state, ruleset, profile.id, "up_whatisyoursismine").canCast) {
      const wiymTargets = listWhatIsYoursIsMineTargets(state, ruleset, profile.id).filter(
        (t) => t.side !== side && t.available.blessing + t.available.sin >= 1
      );
      if (wiymTargets.length > 0) {
        return {
          packet: {
            type: "cast_goetic_spell",
            side,
            unitId: profile.id,
            spellId: "up_whatisyoursismine",
            targetUnitId: wiymTargets[0].unitId,
            tier: 1,
          },
          reason: `Cast What is Yours is Mine on [${wiymTargets[0].code}]`,
        };
      }
    }
    if (canCastGoeticSpell(state, ruleset, profile.id, "up_goeticportal").canCast) {
      const abductables = listGoeticPortalAbductableEnemies(state, ruleset, profile.id);
      if (abductables.length > 0) {
        // Try to portal to an elevated ledge within 6" to drop the <=32mm enemy!
        for (const angle of [0, 45, 90, 135, 180, 225, 270, 315]) {
          const rad = (angle * Math.PI) / 180;
          const cand = {
            x: roundCoord(uState.x + Math.cos(rad) * 5.0),
            y: roundCoord(uState.y + Math.sin(rad) * 5.0),
          };
          const wCheck = validateGoeticPortalWarlockDestination({
            state,
            ruleset,
            warlockId: profile.id,
            candidatePos: cand,
          });
          if (!wCheck.valid || wCheck.destPos.z < 3.0) continue;
          const drop = findBestGoeticPortalAbductPlacement({
            state,
            ruleset,
            warlockId: profile.id,
            warlockNewPos: wCheck.destPos,
            abductUnitId: abductables[0].unitId,
            preferLedgeDrop: true,
          });
          if (drop?.valid && drop.triggersFallInjury) {
            return {
              packet: {
                type: "cast_goetic_spell",
                side,
                unitId: profile.id,
                spellId: "up_goeticportal",
                destPos: wCheck.destPos,
                abductUnitId: abductables[0].unitId,
                abductDestPos: { x: drop.placementPos.x, y: drop.placementPos.y },
              },
              reason: `Goetic Portal: abduct [${abductables[0].code}] off ${drop.dropInches.toFixed(1)}" ledge`,
            };
          }
        }
      }
    }
  }

  if (
    unitHasWindAmulet(profile, ruleset.catalog) &&
    !isUnitEquipmentDisabled(uState, "eq_windamulet") &&
    !uState.flags.includes("wind_amulet_spent") &&
    act.movementSlot === null &&
    act.moveUsedInches < 1e-4 &&
    !act.dashAttempted &&
    !act.shootUsed &&
    !act.fightUsed &&
    act.spellsCastIds.length === 0 &&
    !act.appliedTriggers.some(
      (t) =>
        t.startsWith("special_action:") ||
        t === "first_action_charge" ||
        t === "first_action_non_charge"
    )
  ) {
    const nearestEnemy = listAliveUnits(
      state,
      ruleset,
      side === "south" ? "north" : "south"
    ).sort(
      (a, b) =>
        distance2D({ x: uState.x, y: uState.y }, { x: a.uState.x, y: a.uState.y }) -
        distance2D({ x: uState.x, y: uState.y }, { x: b.uState.x, y: b.uState.y })
    )[0];
    if (nearestEnemy) {
      const gap = distance2D(
        { x: uState.x, y: uState.y },
        { x: nearestEnemy.uState.x, y: nearestEnemy.uState.y }
      );
      if (gap > 6.5 && gap <= 14.0) {
        return {
          packet: { type: "use_wind_amulet", side, unitId: profile.id },
          reason: `[${profile.code}] activates Wind Amulet (+3" Movement)`,
        };
      }
    }
  }

  if (unitHasChthonicVessel(profile, uState, ruleset.catalog) && getSideTotalSin(state, ruleset, side) < 4) {
    return { packet: { type: "break_vessel", side, unitId: profile.id }, reason: `[${profile.code}] breaks Chthonic Vessel (+2 Sin)` };
  }
  if (unitHasSlavemaster(profile, ruleset.catalog) && !act.spellsCastIds.includes("up_slavemaster") && getSideTotalSin(state, ruleset, side) >= 2) {
    const yf = listAliveUnits(state, ruleset, side).find(
      (x) => (x.profile.modelId ?? "").toLowerCase() === "md_yokefiend" && distance2D({ x: uState.x, y: uState.y }, { x: x.uState.x, y: x.uState.y }) <= 18.0
    );
    const engagedToYf = yf ? getEngagedOpposingUnits(state, ruleset, yf.profile.id) : [];
    if (yf && engagedToYf.length > 0) {
      const sp = planFrontlineFirstSinDeductions(state, ruleset, side, profile.id, 2);
      if (sp.canAfford) {
        return {
          packet: { type: "cast_slavemaster", side, unitId: profile.id, yokeFiendId: yf.profile.id, command: "fight", targetUnitId: engagedToYf[0].unitId, sinDeductions: sp.deductions },
          reason: `Cast Slavemaster: [${yf.profile.code}] fights [${engagedToYf[0].code}]`,
        };
      }
    }
  }

  const fromBelowMatch = isFromBelowMatch(state);
  const tryFromBelowScenarioAction = (): TacticalAiDecision | null => {
    if (!fromBelowMatch || act.dashFailedEndPending || act.reloadEndPending) {
      return null;
    }
    const carriedNow = getUnitCarriedIchorSamples(state, profile.id);
    // 1. Secure Samples immediately when touching North/South DZ rear long edge
    if (
      carriedNow >= 1 &&
      !act.appliedTriggers.includes("special_action:scenario_secure_samples") &&
      isUnitTouchingDzRearLongEdge(state, profile.id)
    ) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "scenario_secure_samples",
        },
        reason: `Secure ${carriedNow} Ichor Sample(s) at DZ rear edge (+${carriedNow} VP)`,
      };
    }
    // 2. Steal Samples opportunistically from any Down enemy carrier in base contact
    if (!act.appliedTriggers.includes("special_action:scenario_steal_samples")) {
      const downCarrier = findBaseContactUnits(
        state,
        ruleset,
        profile.id,
        "enemy"
      ).find(
        (c) =>
          c.uState.flags.includes("down") &&
          getUnitCarriedIchorSamples(state, c.profile.id) >= 1
      );
      if (downCarrier) {
        return {
          packet: {
            type: "unit_special_action",
            side,
            unitId: profile.id,
            actionId: "scenario_steal_samples",
            targetUnitId: downCarrier.profile.id,
          },
          reason: `Steal Ichor Samples from Down [${downCarrier.profile.code}]`,
        };
      }
    }
    // 3. Take Sample from ground drop(s) or non-empty Ichor Pit
    if (!act.appliedTriggers.includes("special_action:scenario_take_sample")) {
      const drops = findContactedGroundDrops(state, profile.id);
      if (drops.length > 0) {
        return {
          packet: {
            type: "unit_special_action",
            side,
            unitId: profile.id,
            actionId: "scenario_take_sample",
            takeSource: "ground",
          },
          reason: `Pick up dropped Ichor Sample(s) with [${profile.code}]`,
        };
      }
      const pits = findContactedIchorPits(state, profile.id, {
        nonEmptyOnly: true,
      });
      if (pits.length > 0) {
        const canStepClear =
          (act.movementSlot === null && !act.moveActionClosed && act.moveAllowanceInches >= 1.2) ||
          (!act.dashAttempted && !act.dashActionClosed && act.dashAllowanceInches >= 1.2) ||
          (act.dashPassed && !act.dashActionClosed && act.dashUsedInches < 0.05);
        const curBlood = uState.markers.blood ?? 0;
        if (canStepClear || curBlood <= 3 || state.turn >= state.maxTurns) {
          return {
            packet: {
              type: "unit_special_action",
              side,
              unitId: profile.id,
              actionId: "scenario_take_sample",
              takeSource: "pit",
            },
            reason: `Take Ichor Sample from ${pits[0].label} with [${profile.code}]`,
          };
        }
      }
    }
    return null;
  };

  const immediateFromBelow = tryFromBelowScenarioAction();
  if (immediateFromBelow) return immediateFromBelow;

  // Scenario III (Relic Hunt): Claim Reliquary ACTION immediately when within 1" of an unclaimed Reliquary
  if (
    isRelicHuntMatch(state) &&
    !act.dashFailedEndPending &&
    !act.reloadEndPending &&
    !act.appliedTriggers.includes("special_action:scenario_claim_reliquary")
  ) {
    const nearRels = findActiveReliquariesWithin1Inch(state, profile.id, {
      unclaimedOnly: true,
    });
    if (nearRels.length > 0) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "scenario_claim_reliquary",
          reliquaryId: nearRels[0].reliquary.id,
          targetUnitId: nearRels[0].reliquary.id,
        },
        reason: `Claim ${nearRels[0].reliquary.label} with [${profile.code}]`,
      };
    }
  }

  // Continue any in-progress AUTOMATIC N ranged burst BEFORE moving, casting spells, or ending activation!
  const activeAutoSeq = parseActiveAutomaticSequence(act.appliedTriggers);
  if (
    activeAutoSeq &&
    !act.dashFailedEndPending &&
    !act.reloadEndPending &&
    !econ.isEngaged
  ) {
    const autoAction = extractUnitCombatActions(state, ruleset, profile.id, {
      activeSequenceActionKey: activeAutoSeq.actionKey,
    }).find((a) => a.actionKey === activeAutoSeq.actionKey && a.enabled);
    if (autoAction) {
      const oppSide = oppositeSide(side);
      const enemies = listAliveUnits(state, ruleset, oppSide);
      const spread = autoAction.automaticSpreadInches ?? 6;
      const prevProf = activeAutoSeq.previousTargetUnitId
        ? findUnit(state, activeAutoSeq.previousTargetUnitId)?.profile ??
          state.rosters[oppSide].profiles.find(
            (p) => p.id === activeAutoSeq.previousTargetUnitId
          ) ??
          null
        : null;
      const anchorPos = activeAutoSeq.previousTargetPos;
      const prevTgtId = activeAutoSeq.previousTargetUnitId;
      let bestFollowUp: ScoredAttack | null = null;

      for (const enemy of enemies) {
        if (
          autoAction.focusedFireSameTargetOnly &&
          prevTgtId &&
          enemy.profile.id !== prevTgtId
        ) {
          continue;
        }
        if (
          prevTgtId &&
          enemy.profile.id !== prevTgtId &&
          anchorPos
        ) {
          const dist2D = prevProf
            ? measureBaseEdgeGap2D(
                { center: { x: anchorPos.x, y: anchorPos.y }, rot: 0, base: prevProf.base },
                { center: { x: enemy.uState.x, y: enemy.uState.y }, rot: enemy.uState.rot, base: enemy.profile.base }
              ).gap2D
            : distance2D(anchorPos, { x: enemy.uState.x, y: enemy.uState.y });
          const dist3D = measureBaseEdgeGap3D(dist2D, anchorPos.z, enemy.uState.z);
          if (dist3D > spread + 1e-4) continue;
        }
        const followToggles: CombatAttackToggles = {
          ...(prevTgtId ? { previousTargetId: prevTgtId } : {}),
        };
        const pv = buildCombatPreviewContext({
          state,
          ruleset,
          attackerId: profile.id,
          action: autoAction,
          targetUnitId: enemy.profile.id,
          toggles: followToggles,
          skipMaxSpendProjection: true,
        });
        if (!pv?.legality.legal) continue;

        const td = pv.targetDefense;
        const bloodChoice =
          td && (enemy.uState.markers.blood ?? 0) > 0
            ? chooseOptimalBloodSpend({
                ruleset,
                targetCurrentBlood: enemy.uState.markers.blood ?? 0,
                baseInjuryDiceMod: td.baseInjuryDiceMod,
                netFlatMod: td.netInjuryOnNormal.netFlatMod,
                bloodbathAvailable: td.bloodbathAvailable,
                bloodbathCost: td.bloodbathCost,
                isDeadly: autoAction.parsed.hasDeadly,
                targetIsGolem: td.isGolem,
                targetHasUnspentTough: td.hasUnspentTough,
                targetHasStandfast: td.hasStandfast,
                targetInSoporificSmog: td.inSoporificSmog,
              })
            : null;
        const finalToggles: Extract<MatchActionPacket, { type: "declare_attack" }>["toggles"] = {
          ...(bloodChoice?.useBloodbath ? { useBloodbath: true } : {}),
          ...(bloodChoice && bloodChoice.extraBloodDiceSpent > 0
            ? { extraBloodDiceSpent: bloodChoice.extraBloodDiceSpent }
            : {}),
        };
        const val = unitThreatValue(enemy.profile, enemy.uState);
        const util =
          val *
            ((pv.odds?.outOfActionProb ?? 0) * 5.2 +
              (pv.odds?.downProb ?? 0) * 2.4 +
              (pv.odds?.minorHitProb ?? 0.3) * 0.9) +
          (enemy.profile.id === prevTgtId ? 0.15 : 0);
        if (!bestFollowUp || util > bestFollowUp.utility + 1e-4) {
          bestFollowUp = {
            packet: {
              type: "declare_attack",
              side,
              unitId: profile.id,
              actionKey: autoAction.actionKey,
              targetUnitId: enemy.profile.id,
              ...(Object.keys(finalToggles).length > 0 ? { toggles: finalToggles } : {}),
            },
            utility: util,
            reason: `Shoot [${enemy.profile.code}] w/ ${autoAction.shortLabel} (${activeAutoSeq.nextSubAttackIndex}/${activeAutoSeq.subAttackTotal} AUTOMATIC follow-up)`,
          };
        }
      }
      if (bestFollowUp) {
        return { packet: bestFollowUp.packet, reason: bestFollowUp.reason };
      }
    }
  }

  const ja = state.jointActivation;
  const jointPartnerId =
    ja?.unitIds.find((id) => id !== profile.id) ?? act.fireteamPartnerId ?? null;
  const jointPartnerEnded = Boolean(
    !jointPartnerId || ja?.endedUnitIds.includes(jointPartnerId)
  );
  const jointPartner =
    jointPartnerId && !jointPartnerEnded ? findUnit(state, jointPartnerId) : null;
  const jointPartnerCanSwitch = Boolean(
    jointPartner &&
      !isUnitNonBlocking(jointPartner.uState, ruleset.statusFlags) &&
      !jointPartner.uState.flags.includes("down") &&
      Boolean(act.fireteamPartnerSnapshot)
  );
  const switchStats = countJointSwitchesInCurrentActivation(state);
  const canSwitchJointPartner =
    jointPartnerCanSwitch &&
    switchStats.count < 3 &&
    !switchStats.lastWasSwitch;

  // Faithful Followers combo: Mendelist Ammo Monk blesses co-activating shooter BEFORE shooter fires!
  if (
    ja &&
    jointPartner &&
    !act.dashFailedEndPending &&
    !act.reloadEndPending
  ) {
    const monkGap2D = measureBaseEdgeGap2D(
      { center: { x: uState.x, y: uState.y }, rot: uState.rot, base: profile.base },
      {
        center: { x: jointPartner.uState.x, y: jointPartner.uState.y },
        rot: jointPartner.uState.rot,
        base: jointPartner.profile.base,
      }
    ).gap2D;
    const monkGap3D = measureBaseEdgeGap3D(monkGap2D, uState.z, jointPartner.uState.z);
    if (
      unitIsMendelistAmmoMonk(profile) &&
      !act.appliedTriggers.includes("special_action:ammunition_sacrament") &&
      !getActiveAmmoSacrament(jointPartner.uState) &&
      monkGap3D <= 1.0 + 1e-4 &&
      computeLoS25D({
        observerProfile: profile,
        observerState: uState,
        targetProfile: jointPartner.profile,
        targetState: jointPartner.uState,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      }).status !== "BLOCKED"
    ) {
      return {
        packet: {
          type: "unit_special_action",
          side,
          unitId: profile.id,
          actionId: "ammunition_sacrament",
          targetUnitId: jointPartner.profile.id,
          ammoSacramentMode: "echo",
        },
        reason: `Faithful Followers: [${profile.code}] grants Ammunition Sacrament to [${jointPartner.profile.code}]`,
      };
    }
    if (
      unitIsMendelistAmmoMonk(profile) &&
      act.appliedTriggers.includes("special_action:ammunition_sacrament") &&
      canSwitchJointPartner &&
      !(act.fireteamPartnerSnapshot?.shootUsed)
    ) {
      return {
        packet: {
          type: "switch_joint_active_unit",
          side,
          unitId: jointPartner.profile.id,
        },
        reason: `Switch back to blessed [${jointPartner.profile.code}] to shoot`,
      };
    }
    if (
      unitIsMendelistAmmoMonk(jointPartner.profile) &&
      canSwitchJointPartner &&
      !act.shootUsed &&
      !getActiveAmmoSacrament(uState) &&
      !(act.fireteamPartnerSnapshot?.appliedTriggers ?? []).includes(
        "special_action:ammunition_sacrament"
      ) &&
      monkGap3D <= 1.0 + 1e-4 &&
      extractUnitCombatActions(state, ruleset, profile.id).some(
        (a) => a.enabled && a.isRangedAttack
      )
    ) {
      return {
        packet: {
          type: "switch_joint_active_unit",
          side,
          unitId: jointPartner.profile.id,
        },
        reason: `Faithful Followers: switch to [${jointPartner.profile.code}] to apply Ammunition Sacrament first`,
      };
    }
  }

  const canStillAct =
    !act.shootUsed || econ.isEngaged || (econ.fightStatus.enabled && !act.fightUsed) || (act.movementSlot === null && !act.moveActionClosed) ||
    (act.movementSlot === "charge" && !act.moveActionClosed && act.moveUsedInches < 0.05) || (!act.dashAttempted && !act.dashActionClosed) ||
    (act.dashPassed && !act.dashActionClosed && act.dashUsedInches < 0.05) || econ.knownSpells.some((s) => !s.locked);
  const trySwitchFireteam = (): TacticalAiDecision | null => {
    if (!canSwitchJointPartner || !jointPartner) return null;
    const ps = act.fireteamPartnerSnapshot!;
    if (!ps.appliedTriggers.includes("ft_visited")) {
      return {
        packet: {
          type: "switch_joint_active_unit",
          side,
          unitId: jointPartner.profile.id,
        },
        reason: `Switch joint partner → [${jointPartner.profile.code}]`,
      };
    }
    return null;
  };
  if (!canStillAct) return trySwitchFireteam() ?? { packet: { type: "end_activation", side, unitId: profile.id }, reason: `End activation for [${profile.code}]` };

  const objectives = descriptor.evaluateObjectives(state, ruleset);
  // M8B.2: Start-of-Activation Compulsory Charge (`Tarnished Armour` Target of Wrath / Wrath Yoke Fiend `Wrathful`)
  if (
    econ.compulsoryChargeTargetIds.length > 0 &&
    act.movementSlot === null &&
    econ.chargeStatus.enabled
  ) {
    const compulsoryTargetId = econ.compulsoryChargeTargetIds[0];
    const ct = findUnit(state, compulsoryTargetId);
    return {
      packet: {
        type: "declare_charge",
        side,
        unitId: profile.id,
        targetUnitId: compulsoryTargetId,
      },
      reason: `Compulsory Charge [${profile.code}] → [${ct?.profile.code ?? compulsoryTargetId}]`,
    };
  }
  if (econ.cherubMustRetreatPending && act.movementSlot === null && econ.retreatStatus.enabled) {
    const ret = findBestMoveDestination({
      state,
      side,
      unitId: profile.id,
      mode: "retreat",
      maxMove: act.moveAllowanceInches,
      ruleset,
      objectives,
      forceMandatoryRetreat: true,
    });
    if (ret) {
      return {
        packet: { type: "move_unit", side, unitId: profile.id, mode: "retreat", x: ret.x, y: ret.y, z: ret.z },
        reason: `Cower Before The Lord Mandatory Retreat [${profile.code}]`,
      };
    }
  }
  const onControlledObj = objectives.some((o) => o.controlledBy === side && isUnitControllingObjective(state, profile, { x: uState.x, y: uState.y }, uState.rot, uState.z, o));
  const bestAttack = evaluateBestAttackForActiveUnit(state, side, profile.id, ruleset, descriptor, objectives, rng);

  if (econ.isEngaged) {
    if (act.movementSlot === null && econ.retreatStatus.enabled && (profile.rangedDice ?? -9) > (profile.meleeDice ?? -9) && canCastGoeticSpell(state, ruleset, profile.id, "up_shadowwalker").canCast) {
      const ret = findBestMoveDestination({ state, side, unitId: profile.id, mode: "retreat", maxMove: act.moveAllowanceInches, ruleset, objectives });
      if (ret) return { packet: { type: "move_unit", side, unitId: profile.id, mode: "retreat", x: ret.x, y: ret.y, z: ret.z, useShadowWalker: true }, reason: `Shadow-Walker Retreat [${profile.code}]` };
    }
    if (bestAttack) return { packet: bestAttack.packet, reason: bestAttack.reason };
  }
  // Defer RELOAD attacks in a shared joint activation until the unvisited partner acts first!
  if (
    bestAttack?.isReload &&
    ja?.endPolicy === "shared" &&
    canSwitchJointPartner &&
    jointPartner &&
    !(act.fireteamPartnerSnapshot?.appliedTriggers ?? []).includes("ft_visited")
  ) {
    return {
      packet: {
        type: "switch_joint_active_unit",
        side,
        unitId: jointPartner.profile.id,
      },
      reason: `Defer RELOAD attack — switch to partner [${jointPartner.profile.code}] first`,
    };
  }
  if (bestAttack && (act.movementSlot !== null || bestAttack.utility >= 2.2 || (econ.carriesHeavy && !econ.hasStrong))) {
    return { packet: bestAttack.packet, reason: bestAttack.reason };
  }

  if (act.movementSlot === null && !act.moveActionClosed && act.moveAllowanceInches >= 0.5 && !onControlledObj) {
    if (econ.chargeStatus.enabled) {
      const cands = evaluateChargeTargetCandidates(state, ruleset, profile.id).filter(
        (c) => c.eligible && c.gap3D <= Math.min(12, act.moveAllowanceInches + 3.5)
      );
      const downCarrierCand = fromBelowMatch
        ? cands.find((c) => {
            const tu = state.units[c.targetId];
            return Boolean(
              tu?.flags.includes("down") &&
                getUnitCarriedIchorSamples(state, c.targetId) >= 1
            );
          })
        : undefined;
      if (downCarrierCand) {
        return {
          packet: {
            type: "declare_charge",
            side,
            unitId: profile.id,
            targetUnitId: downCarrierCand.targetId,
            targetUnitIds: [downCarrierCand.targetId],
          },
          reason: `Declare Charge [${profile.code}] -> Down carrier [${downCarrierCand.code}] to Steal Samples`,
        };
      }
      if ((profile.meleeDice ?? -9) >= (profile.rangedDice ?? -9) && cands.length > 0) {
        return {
          packet: {
            type: "declare_charge",
            side,
            unitId: profile.id,
            targetUnitId: cands[0].targetId,
            targetUnitIds: [cands[0].targetId],
          },
          reason: `Declare Charge [${profile.code}] -> [${cands[0].code}] (${cands[0].gap3D.toFixed(1)}")`,
        };
      }
    }
    if (econ.moveStatus.enabled) {
      const moveDest = findBestMoveDestination({ state, side, unitId: profile.id, mode: "move", maxMove: act.moveAllowanceInches, ruleset, objectives });
      if (moveDest) return { packet: { type: "move_unit", side, unitId: profile.id, mode: "move", x: moveDest.x, y: moveDest.y, z: moveDest.z }, reason: moveDest.reason };
    }
  } else if (act.movementSlot === "charge" && !act.moveActionClosed && act.moveUsedInches < 0.05 && (act.declaredChargeTargetId || act.chargeTargetIds.length > 0)) {
    const chargeTgtId = act.declaredChargeTargetId ?? act.chargeTargetIds[0];
    const chDest = findBestMoveDestination({ state, side, unitId: profile.id, mode: "charge", maxMove: act.moveAllowanceInches, chargeTargetId: chargeTgtId, ruleset, objectives });
    if (chDest) return { packet: { type: "move_unit", side, unitId: profile.id, mode: "charge", x: chDest.x, y: chDest.y, z: chDest.z }, reason: chDest.reason };
  }

  // Iron Wall Kalkan `Othismos ACTION`: Brazen Bull evaluates bull-rush push near >0.5" terrain slam or >=3" ledge drop
  if (act.movementSlot === null && !act.dashAttempted) {
    const othOpt = extractUnitSpecialActions(state, ruleset, profile.id).find(
      (s) => s.actionId === "othismos" && s.enabled && s.legalTargets.length > 0
    );
    if (othOpt) {
      for (const tgt of othOpt.legalTargets) {
        const tgtFound = findUnit(state, tgt.unitId);
        if (!tgtFound) continue;
        const blockers = buildBlockersExcluding(state, ruleset, profile.id).filter(
          (b) => b.id !== tgt.unitId
        );
        const simOth = resolveOthismosPush({
          state,
          ruleset,
          bullProfile: profile,
          bullState: uState,
          enemyProfile: tgtFound.profile,
          enemyState: tgtFound.uState,
          maxMoveInches: act.moveAllowanceInches,
          blockersExcludingBoth: blockers,
          rng: () => 0.5,
        });
        if (
          simOth.ok &&
          !simOth.immune &&
          (simOth.terrainSlamTriggered || simOth.fallDropInches >= 3.0)
        ) {
          return {
            packet: {
              type: "unit_special_action",
              side,
              unitId: profile.id,
              actionId: "othismos",
              targetUnitId: tgt.unitId,
            },
            reason: `Othismos push [${profile.code}] → [${tgtFound.profile.code}] (${
              simOth.terrainSlamTriggered ? "terrain slam" : `-${simOth.fallDropInches.toFixed(1)}" ledge fall`
            })`,
          };
        }
      }
    }
  }

  // M8B.2: Martyrdom Device `Detonate` & Writ `Words of Absolution` positive-trade heuristic
  const m8b2Specials = extractUnitSpecialActions(state, ruleset, profile.id);
  const scoreBlastAt = (origin: Point2D, originZ: number, excludeUnitId: string | null) => {
    let enemyVal = 0;
    let enemyCount = 0;
    let friendlyVal = 0;
    for (const s of ["south", "north"] as const) {
      for (const p of state.rosters[s].profiles) {
        if (p.id === excludeUnitId) continue;
        const u = state.units[p.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        const d = Math.hypot(u.x - origin.x, u.y - origin.y, u.z - originZ);
        if (d > 3.2) continue;
        const val = unitThreatValue(p, u);
        if (p.side !== side) {
          enemyVal += val;
          enemyCount += 1;
        } else {
          friendlyVal += val;
        }
      }
    }
    return { enemyCount, netTrade: enemyVal - friendlyVal };
  };
  const detOpt = m8b2Specials.find((s) => s.actionId === "detonate" && s.enabled);
  if (detOpt) {
    const trade = scoreBlastAt({ x: uState.x, y: uState.y }, uState.z, profile.id);
    if (trade.enemyCount >= 1 && trade.netTrade > unitThreatValue(profile, uState) * 0.5) {
      return {
        packet: { type: "unit_special_action", side, unitId: profile.id, actionId: "detonate" },
        reason: `Detonate Martyrdom Device [${profile.code}] (${trade.enemyCount} enemy hit, positive trade)`,
      };
    }
  }
  const woaOpt = m8b2Specials.find(
    (s) => s.actionId === "words_of_absolution" && s.enabled && s.legalTargets.length > 0
  );
  if (woaOpt) {
    for (const tgt of woaOpt.legalTargets) {
      let origin: Point2D | null = null;
      let oz = 0;
      let excl: string | null = null;
      if (tgt.unitId.startsWith("marker:")) {
        const mId = tgt.unitId.slice("marker:".length);
        const mkr = state.scenarioMarkers.find((m) => m.id === mId);
        if (mkr) {
          origin = { x: mkr.x, y: mkr.y };
          oz = mkr.z;
        }
      } else {
        const tu = state.units[tgt.unitId];
        if (tu) {
          origin = { x: tu.x, y: tu.y };
          oz = tu.z;
          excl = tgt.unitId;
        }
      }
      if (!origin) continue;
      const trade = scoreBlastAt(origin, oz, excl);
      if (trade.enemyCount >= 1 && trade.netTrade > 0.4) {
        return {
          packet: {
            type: "unit_special_action",
            side,
            unitId: profile.id,
            actionId: "words_of_absolution",
            targetUnitId: tgt.unitId,
          },
          reason: `Words of Absolution → ${tgt.code} (${trade.enemyCount} enemy hit, positive trade)`,
        };
      }
    }
  }

  if (bestAttack) return { packet: bestAttack.packet, reason: bestAttack.reason };

  if (!act.dashAttempted && !econ.isEngaged && econ.dashStatus.enabled && act.dashAllowanceInches >= 1.5 && !onControlledObj) {
    const nearUnownedObj = objectives.some((o) => o.controlledBy !== side && distance2D({ x: uState.x, y: uState.y }, o.center) <= act.dashAllowanceInches + 4.5);
    const wantsFromBelowDash =
      fromBelowMatch &&
      (getUnitCarriedIchorSamples(state, profile.id) >= 1 ||
        findContactedIchorPits(state, profile.id, { nonEmptyOnly: true }).length > 0 ||
        (readFromBelowData(state)?.groundDrops ?? []).some(
          (d) =>
            d.count > 0 &&
            distance2D({ x: uState.x, y: uState.y }, d) <=
              act.dashAllowanceInches + 2.5
        ));
    const dashMods = computeDashRollModifiers(state, ruleset, profile.id);
    if ((nearUnownedObj || wantsFromBelowDash) && (dashMods.diceMod >= 0 || act.charmOfAcediaPending || unitHasHolyDieselEngine(profile, ruleset.catalog))) {
      const useDiesel = unitHasHolyDieselEngine(profile, ruleset.catalog) && dashMods.diceMod < 1;
      const useSilverDash =
        !act.charmOfAcediaPending &&
        dashMods.diceMod <= 0 &&
        getSilverDiceRemaining(state, side, ruleset) > 0;
      return {
        packet: {
          type: "attempt_dash",
          side,
          unitId: profile.id,
          ...(useDiesel ? { useHolyDieselBoost: true } : {}),
          ...(useSilverDash ? { usePieceOfSilver: true } : {}),
          ...(unitHasUnholyTrinket(profile, uState, ruleset.catalog) ? { useUnholyTrinketOnFail: true } : {}),
        },
        reason: wantsFromBelowDash
          ? `Attempt Risky Dash [${profile.code}] (From Below objective/escape)`
          : `Attempt Risky Dash [${profile.code}] toward Objective`,
      };
    }
  } else if (act.dashPassed && !act.dashActionClosed && !econ.isEngaged && act.dashUsedInches < 0.05) {
    const dashDest = findBestMoveDestination({ state, side, unitId: profile.id, mode: "dash", maxMove: act.dashAllowanceInches, ruleset, objectives });
    if (dashDest) return { packet: { type: "move_unit", side, unitId: profile.id, mode: "dash", x: dashDest.x, y: dashDest.y, z: dashDest.z }, reason: dashDest.reason };
  }

  return trySwitchFireteam() ?? { packet: { type: "end_activation", side, unitId: profile.id }, reason: `End activation for [${profile.code}]` };
}
