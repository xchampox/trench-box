import {
  computeActionOdds,
  computeInjuryOdds,
} from "../../engine/diceOdds";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitToPointLoS25D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
} from "../../engine/geometry";
import type {
  MatchState,
  RulesetConstants,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  collectUnitTraitTokens,
  countActivationActionsTaken,
  evaluateActivationEconomy,
  getFriendlyTortureTargets,
  listUnitKnownSpells,
  unitHasChthonicVessel,
  unitHasSlothful,
  unitHasTortureInstrument,
} from "./activationRules";
import {
  resolveDefenderArmourSplit,
  unitHasStandfastArmour,
} from "./combatRules";
import { isActiveJointActivationNonRisky } from "./fireteamRules";
import {
  checkHideOrFadeTerrainEligibility,
  checkSharkToothBloodFrenzyEligibility,
  computePriceOfGreedInjuryDiceBonus,
  evaluateBlasphemousStaffRollBonus,
  findOpposingBarbedWireBanshee,
  findOpposingUnholyHymnsBearer,
  unitHasFadeAction,
  unitHasHideAction,
  unitHasPriceOfGreedAction,
  unitHasPuppetMasterAction,
  unitHasSharkToothTalisman,
  type HereticSpecialActionId,
} from "./factions/hereticLegionPassives";
import {
  evaluateNewAntiochSpecialActionRollBonus,
  unitHasActiveHolyWaterOfLalibela,
  unitHasAriseAndBeHealedAction,
  unitHasAwaySerpentsAction,
  unitHasBlessedPsalmAction,
  unitHasFortifyAction,
  unitHasGodIsWithUsAction,
  unitHasHoldYourFireAction,
  unitHasMediKit,
  unitHasSniperAimAction,
  unitHasSupremePontiffsCrucifix,
  type NewAntiochSpecialActionId,
} from "./factions/newAntiochPassives";
import {
  unitHasAlInbiqKit,
  unitHasIronWallKalkan,
  unitHasSchoolOfMedicine,
  type IronSultanateSpecialActionId,
} from "./factions/ironSultanatePassives";
import {
  findOpposingWrathfulCherubFaceBearer,
  isBaseAtMostMm,
  isUnitSufferingBlessedFlockGuidanceRisky,
  unitHasDayOfHisWrathAction,
  unitHasEnforcedOrthodoxyAction,
  unitHasGiftOfTheSacramentAction,
  unitHasHolyDieselEngine,
  unitHasHyssopWeave,
  unitHasLayingOnOfHandsAction,
  unitHasLoudspeakersAction,
  unitHasMartyrdomDevice,
  unitHasMinenhelm,
  unitHasPistonLegs,
  unitHasWritOfAbsolution,
  type PilgrimSpecialActionId,
} from "./factions/trenchPilgrimsPassives";
import {
  getOpponentSpendableSuccessRollPools,
  resolveOpponentSuccessRollMarkerSpend,
  unitHasCommandBereavedAction,
  unitIsBereaved,
} from "./factions/blackGrailPassives";
import {
  findOpposingDisturbingPresenceWarlock,
  findOpposingLanxCiborumBearer,
  unitHasActiveAstragaloi,
  unitHasPyriteMirrorPavise,
  unitHasSpearOfApollyon,
} from "./factions/courtPassives";
import {
  findStowedUnitInCarrier,
  listSinEaterDevourTargets,
  unitHasAmmunitionSacramentAction,
  unitHasDevourTheGuiltyAction,
  unitHasDivineJudgementAction,
  unitHasMartyrdomCompanion,
  unitHasMercyCompanionTraining,
  unitHasTemporalFugue,
  unitHasVoiceOfGodAction,
  unitIsSinEater,
  type MercenariesSpecialActionId,
} from "./factions/mercenariesPassives";
import {
  computeUnitWeregildAndStats,
  isUnitEquipmentDisabled,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import {
  unitHasRuinousGospelAction,
  unitHasTrampleAction,
} from "./passiveModifiers";
import {
  findBaseContactUnits,
  findContactedGroundDrops,
  findContactedIchorPits,
  getUnitCarriedIchorSamples,
  isFromBelowMatch,
  isUnitTouchingDzRearLongEdge,
  SCENARIO_CONTACT_TOLERANCE_INCHES,
} from "./scenarios/fromBelow";
import {
  findEligibleInfanticideWretchedTargets,
  resolveGoeticFuelPool,
  unitHasActiveBrandOfMoloch,
} from "./goeticRules";
import {
  findActiveReliquariesWithin1Inch,
  isRelicHuntMatch,
  RELIC_HUNT_CLAIM_RANGE_INCHES,
} from "./scenarios/relicHunt";

export type ScenarioSpecialActionId =
  | "scenario_take_sample"
  | "scenario_trade_samples"
  | "scenario_steal_samples"
  | "scenario_secure_samples"
  | "scenario_claim_reliquary";

export type UnitSpecialActionKey =
  | "torture"
  | "trample"
  | "break_vessel"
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

const SPECIAL_ACTION_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  torture: "Torture",
  trample: "Trample",
  break_vessel: "Break Vessel",
  infanticide: "Infanticide",
  tempt_fate: "Tempt Fate",
  rend_the_world: "Rend the World",
  aim: "Aim",
  fortify: "Fortify",
  god_is_with_us: "God is With Us!",
  arise_and_be_healed: "Arise and be Healed!",
  blessed_psalm: "Blessed Psalm",
  away_serpents: "Away Serpents!",
  treat: "Treat",
  hold_your_fire: "Hold Your Fire!",
  hide: "Hide",
  fade: "Fade",
  price_of_greed: "Price of Greed",
  puppet_master: "Puppet Master",
  blood_frenzy: "Blood Frenzy",
  laying_on_of_hands: "Laying on of Hands",
  gift_of_the_sacrament: "Gift of the Sacrament",
  enforced_orthodoxy: "Enforced Orthodoxy",
  day_of_his_wrath: "Day of His Wrath",
  purifying_rite: "Purifying Rite",
  grind_to_dust: "Grind to Dust",
  holy_diesel_boost: "Holy Diesel Engine",
  detonate: "Detonate",
  words_of_absolution: "Words of Absolution",
  loudspeakers: "Loudspeakers",
  divine_judgement: "Divine Judgement",
  ammunition_sacrament: "Ammunition Sacrament",
  voice_of_god: "Voice of God",
  devour_the_guilty: "Devour the Guilty",
  purge: "Purge",
  command_bereaved: "Command Bereaved",
  ruinous_gospel: "Ruinous Gospel",
  mocking_reflection: "Mocking Reflection",
  ilm_al_mizan: "'Ilm al-Mīzān",
  school_of_medicine: "School of Medicine",
  othismos: "Othismos",
  scenario_take_sample: "Take Sample",
  scenario_trade_samples: "Trade Samples",
  scenario_steal_samples: "Steal Samples",
  scenario_secure_samples: "Secure Samples",
  scenario_claim_reliquary: "Claim Reliquary",
};

/**
 * Returns the clean human-readable display label for any Special ACTION ID
 * (never leaking raw `snake_case` IDs like `laying_on_of_hands` into toasts or logs).
 */
export function getSpecialActionDisplayName(actionId: string): string {
  const direct = SPECIAL_ACTION_DISPLAY_NAMES[actionId];
  if (direct) return direct;
  return actionId
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export type SpecialChoiceOptionId =
  | "blood"
  | "infection"
  | "keep"
  | "remove_blood"
  | "remove_blood_2"
  | "remove_infection"
  | "stand_up"
  | "d3_allocate"
  | "sacrament_guided"
  | "sacrament_wrath"
  | "sacrament_echo"
  | "take_pit"
  | "take_ground"
  | "trade_split";

export interface PendingTradeSamplesAllocator {
  selfCode: string;
  allyCode: string;
  totalSamples: number;
  initialSelfCount: number;
  defaultSelfFinalCount: number;
}

export interface PendingD3HealAllocator {
  d3Roll: number;
  rollBreakdown: string;
  targetIsDown: boolean;
  canStandUp: boolean;
  standUpBlockedReason?: string | null;
  removableBlood: number;
  bloodBlockedReason?: string | null;
  removableInfection: number;
  defaultStandUp: boolean;
  defaultRemoveBlood: number;
  defaultRemoveInfection: number;
}

export interface PendingSpecialActionChoice {
  reactionId: string;
  actionId:
    | "gift_of_the_sacrament"
    | "treat"
    | "ammunition_sacrament"
    | "school_of_medicine"
    | "arise_and_be_healed"
    | "ilm_al_mizan"
    | "scenario_take_sample"
    | "scenario_trade_samples";
  actorUnitId: string;
  targetUnitId: string;
  outcome: "SUCCESS" | "CRITICAL";
  removeAmount: number;
  rollBreakdown?: string;
  d3Allocator?: PendingD3HealAllocator;
  tradeAllocator?: PendingTradeSamplesAllocator;
  options: Array<{
    choiceId: SpecialChoiceOptionId;
    label: string;
  }>;
}

/**
 * Extracts an active post-roll `special_action_choice` (`Gift of the Sacrament`,
 * `Treat ACTION`, `Ammunition Sacrament`, `School of Medicine`, `Arise and be Healed!`,
 * or `'Ilm al-Mīzān`) stored on `state.pendingReaction`. Fully JSON-serializable
 * and Undo/Redo-backed without mutating the frozen `src/engine/` layer.
 */
export function getPendingSpecialChoice(
  state: MatchState
): PendingSpecialActionChoice | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "special_action_choice") return null;
  const payload = rx.payload as Record<string, unknown>;
  const actionId = payload.actionId;
  if (
    actionId !== "gift_of_the_sacrament" &&
    actionId !== "treat" &&
    actionId !== "ammunition_sacrament" &&
    actionId !== "school_of_medicine" &&
    actionId !== "arise_and_be_healed" &&
    actionId !== "ilm_al_mizan" &&
    actionId !== "scenario_take_sample" &&
    actionId !== "scenario_trade_samples"
  ) {
    return null;
  }
  const targetUnitId =
    rx.targetUnitId ??
    (typeof payload.targetUnitId === "string" ? payload.targetUnitId : null);
  if (!targetUnitId) return null;
  const outcome: "SUCCESS" | "CRITICAL" =
    payload.outcome === "CRITICAL" ? "CRITICAL" : "SUCCESS";
  const removeAmount =
    typeof payload.removeAmount === "number" && Number.isFinite(payload.removeAmount)
      ? Math.max(1, Math.round(payload.removeAmount))
      : 1;
  const rollBreakdown =
    typeof payload.rollBreakdown === "string" ? payload.rollBreakdown : undefined;
  const rawD3 = payload.d3Allocator as Partial<PendingD3HealAllocator> | undefined;
  const d3Allocator: PendingD3HealAllocator | undefined =
    rawD3 &&
    typeof rawD3 === "object" &&
    typeof rawD3.d3Roll === "number"
      ? {
          d3Roll: Math.max(1, Math.min(3, Math.round(rawD3.d3Roll))),
          rollBreakdown:
            typeof rawD3.rollBreakdown === "string" ? rawD3.rollBreakdown : "",
          targetIsDown: Boolean(rawD3.targetIsDown),
          canStandUp: Boolean(rawD3.canStandUp),
          standUpBlockedReason:
            typeof rawD3.standUpBlockedReason === "string"
              ? rawD3.standUpBlockedReason
              : null,
          removableBlood: Math.max(0, Math.round(rawD3.removableBlood ?? 0)),
          bloodBlockedReason:
            typeof rawD3.bloodBlockedReason === "string"
              ? rawD3.bloodBlockedReason
              : null,
          removableInfection: Math.max(
            0,
            Math.round(rawD3.removableInfection ?? 0)
          ),
          defaultStandUp: Boolean(rawD3.defaultStandUp),
          defaultRemoveBlood: Math.max(
            0,
            Math.round(rawD3.defaultRemoveBlood ?? 0)
          ),
          defaultRemoveInfection: Math.max(
            0,
            Math.round(rawD3.defaultRemoveInfection ?? 0)
          ),
        }
      : undefined;
  const rawTrade = payload.tradeAllocator as
    | Partial<PendingTradeSamplesAllocator>
    | undefined;
  const tradeAllocator: PendingTradeSamplesAllocator | undefined =
    rawTrade &&
    typeof rawTrade === "object" &&
    typeof rawTrade.totalSamples === "number"
      ? {
          selfCode: typeof rawTrade.selfCode === "string" ? rawTrade.selfCode : "",
          allyCode: typeof rawTrade.allyCode === "string" ? rawTrade.allyCode : "",
          totalSamples: Math.max(1, Math.round(rawTrade.totalSamples)),
          initialSelfCount: Math.max(0, Math.round(rawTrade.initialSelfCount ?? 0)),
          defaultSelfFinalCount: Math.max(
            0,
            Math.round(rawTrade.defaultSelfFinalCount ?? 0)
          ),
        }
      : undefined;
  const rawOptions = Array.isArray(payload.options) ? payload.options : [];
  const options = rawOptions.filter(
    (o): o is { choiceId: SpecialChoiceOptionId; label: string } =>
      Boolean(o) &&
      typeof o === "object" &&
      typeof (o as { choiceId?: unknown }).choiceId === "string" &&
      typeof (o as { label?: unknown }).label === "string"
  );
  if (options.length === 0 && !d3Allocator && !tradeAllocator) return null;
  return {
    reactionId: rx.id,
    actionId,
    actorUnitId: rx.actorUnitId,
    targetUnitId,
    outcome,
    removeAmount,
    ...(rollBreakdown ? { rollBreakdown } : {}),
    ...(d3Allocator ? { d3Allocator } : {}),
    ...(tradeAllocator ? { tradeAllocator } : {}),
    options,
  };
}

export interface SpecialActionTargetCandidate {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  isSelf: boolean;
  isDown: boolean;
  blood: number;
  infection: number;
  blessing: number;
  armourFlat: number;
}

export interface EquipmentActionGrant {
  pillLabel: string;
  actionId: UnitSpecialActionKey | null;
  sourceName: string;
  tooltip: string;
  tone: "action" | "dash" | "cover";
}

/**
 * Canonical bidirectional Gear -> Action grant lookup used by `Inspector` Battlekit
 * cards (`rightSidebar.ts`) so players immediately see which piece of gear unlocks
 * an active `★ Action`, Dash toggle, or deployment cover effect.
 */
export function resolveEquipmentActionGrant(
  eqId: string,
  eqName?: string
): EquipmentActionGrant | null {
  const id = (eqId || "").trim().toLowerCase();
  const name = (eqName || "").trim().toLowerCase();

  if (id === "eq_pistonlegs" || /\bpiston\s+legs\b/i.test(name)) {
    return {
      pillLabel: "★ Grind to Dust",
      actionId: "grind_to_dust",
      sourceName: "Piston Legs",
      tooltip:
        'Unlocks ★ Grind to Dust ACTION in ★ Actions (unarmed Melee Attack vs Down ≤32mm enemy within 1", +1 InjD).',
      tone: "action",
    };
  }
  if (id === "eq_medikit" || /\bmedi-?kit\b/i.test(name)) {
    return {
      pillLabel: "★ Treat",
      actionId: "treat",
      sourceName: "Medi-kit",
      tooltip:
        'Unlocks ★ Treat ACTION in ★ Actions (remove 1 Blood Marker or Stand Up a Down ally within 1").',
      tone: "action",
    };
  }
  if (
    id === "eq_alinbiqkit" ||
    /\bal-?inb[iī]q\s+kit\b/i.test(name)
  ) {
    return {
      pillLabel: "★ 'Ilm al-Mīzān",
      actionId: "ilm_al_mizan",
      sourceName: "Al-inbīq Kit",
      tooltip:
        'Unlocks ★ \'Ilm al-Mīzān ACTION in ★ Actions (D3 Heal / Stand Up friendly ARTIFICIAL model within 6" & LoS).',
      tone: "action",
    };
  }
  if (
    id === "eq_holydieselengine" ||
    /\bholy\s+diesel\s+engine\b/i.test(name)
  ) {
    return {
      pillLabel: "🔥 Holy Diesel Dash",
      actionId: "holy_diesel_boost",
      sourceName: "Holy Diesel Engine",
      tooltip:
        "Unlocks 🔥 Holy Diesel (+2D / +1 Blood) inline Risky Dash toggle and ★ Actions boost.",
      tone: "dash",
    };
  }
  if (
    id === "eq_tortureinstrument" ||
    /\btorture\s+instrument\b/i.test(name)
  ) {
    return {
      pillLabel: "★ Torture",
      actionId: "torture",
      sourceName: "Torture Instrument",
      tooltip:
        'Unlocks ★ Torture ACTION in ★ Actions (friendly non-DEMONIC ≤1" → +1 Sin & Down; consumes Fight slot).',
      tone: "action",
    };
  }
  if (id === "eq_martyrdomdevice" || /\bmartyrdom\s+device\b/i.test(name)) {
    return {
      pillLabel: "💣 ★ Detonate",
      actionId: "detonate",
      sourceName: "Martyrdom Device",
      tooltip:
        'Unlocks ★ Detonate ACTION in ★ Actions (3" LoS SHRAPNEL blast, +1 InjD within 1", 4D6 self-blast or automatic OoA with Minenhelm).',
      tone: "action",
    };
  }
  if (id === "eq_writofabsolution" || /\bwrit\s+of\s+absolution\b/i.test(name)) {
    return {
      pillLabel: "📜 ★ Words of Absolution",
      actionId: "words_of_absolution",
      sourceName: "Writ of Absolution",
      tooltip:
        'Unlocks ★ Words of Absolution ACTION (detonate Martyrdom Device / fallen Marker within 8") and +1D Dash for Prisoners within 8".',
      tone: "action",
    };
  }
  if (id === "eq_pyritemirrorpavise" || /\bpyrite\s+mirror\s+pavise\b/i.test(name)) {
    return {
      pillLabel: "🪞 ★ Mocking Reflection",
      actionId: "mocking_reflection",
      sourceName: "Pyrite Mirror Pavise",
      tooltip:
        'Unlocks ★ Mocking Reflection ACTION (copy any non-Battlekit Entry/Goetic/Skill ACTION from an enemy within 1").',
      tone: "action",
    };
  }
  if (
    id === "eq_shovel" ||
    id === "eq_maridshovel" ||
    /\bshovel\b/i.test(name)
  ) {
    return {
      pillLabel: "⛏ Cover Start",
      actionId: null,
      sourceName: eqName?.trim() || "Shovel",
      tooltip:
        "Starts deployed in COVER (Dug In) until the model moves; also usable as a Melee Weapon.",
      tone: "cover",
    };
  }
  if (
    id === "eq_martyrdompills" ||
    /\bmartyrdom\s+pills\b/i.test(name)
  ) {
    return {
      pillLabel: "★ Martyrdom Pills",
      actionId: null,
      sourceName: "Martyrdom Pills",
      tooltip:
        "Activation start toggle: activates Martyrdom Pills (ignore FEAR, -1 INJURY DICE against incoming Injury Rolls).",
      tone: "action",
    };
  }
  if (
    id === "eq_brandofmoloch" ||
    /\bbrand\s+of\s+moloch\b/i.test(name)
  ) {
    return {
      pillLabel: "★ Infanticide",
      actionId: "infanticide",
      sourceName: "Brand of Moloch",
      tooltip:
        'Unlocks ★ Infanticide ACTION in ★ Actions (sacrifice 1 friendly Wretched ≤1" -> next Goetic Spell this Activation costs 0 and variable spells cast at MAX).',
      tone: "action",
    };
  }
  if (id === "eq_astrgaloi" || /\bastr[aá]galoi\b/i.test(name)) {
    return {
      pillLabel: "🎲 ★ Tempt Fate",
      actionId: "tempt_fate",
      sourceName: "Astrágaloi",
      tooltip:
        'Unlocks once/game ★ Tempt Fate ACTION (enemy ≤6": opponent bets <7, =7, or >7 on 2D6; awards +1/+3 Sin or +1 Blessing & Down on wrong bet).',
      tone: "action",
    };
  }
  if (
    id === "eq_spearofapollyon" ||
    /\bspear\s+of\s+apollyon\b/i.test(name)
  ) {
    return {
      pillLabel: "⚡ ★ Rend the World",
      actionId: "rend_the_world",
      sourceName: "Spear of Apollyon",
      tooltip:
        'Unlocks ★ Rend the World ACTION (replaces Fight: 12" 1mm LoS line; spend N friendly Sin, roll N D6, pair 1 die per touched model incl. self -> Blood Markers).',
      tone: "action",
    };
  }
  if (
    id === "eq_floweroflytos" ||
    /\bflower\s+of\s+lytos\b/i.test(name)
  ) {
    return {
      pillLabel: "🌸 Charge Pull",
      actionId: null,
      sourceName: "Flower of Lytos",
      tooltip:
        "Consumable on Charge: after rolling Charge Bonus, stay put and pull the declared target toward you (up to M + Bonus\"). You still count as charging.",
      tone: "action",
    };
  }
  if (
    id === "eq_petalsofbloodroses" ||
    /\bpetals\s+of\s+blood\s+roses\b/i.test(name)
  ) {
    return {
      pillLabel: "🌹 BLAST Shift",
      actionId: null,
      sourceName: "Petals of Blood Roses",
      tooltip:
        'Reactive interrupt: when a friendly DEMONIC model ≤3" is hit by a Ranged BLAST attack, roll 1D6 and shift the BLAST center exactly that many inches (to a point with LoS to the original target).',
      tone: "action",
    };
  }
  if (
    id === "eq_lanxciborumexquisitorum" ||
    /\blanx\s+ciborum\b/i.test(name)
  ) {
    return {
      pillLabel: '🍽 8" Pull + Regen 6',
      actionId: null,
      sourceName: "Lanx Ciborum Exquisitorum",
      tooltip:
        'HELD, REGENERATE 6. Enemy non-BLACK GRAIL/non-DEMONIC models ≤8" suffer Risky rolls; on Activation, all non-BLACK GRAIL/non-DEMONIC models ≤8" make a 3" forced move directly toward bearer.',
      tone: "action",
    };
  }
  if (
    id === "eq_usurperssawwire" ||
    /\busurper'?s\s+saw-?wire\b/i.test(name)
  ) {
    return {
      pillLabel: "🪚 Fight: De-Coronate",
      actionId: null,
      sourceName: "Usurper's Saw-Wire",
      tooltip:
        "Once/game Fight option (replaces Melee Weapons): +2 INJURY DICE vs ELITE or bases >= attacker; +2 SIN on attacker if target taken Out of Action.",
      tone: "action",
    };
  }
  if (
    id === "eq_chthonicvessel" ||
    /\bchthonic\s+vessel\b/i.test(name)
  ) {
    return {
      pillLabel: "★ Break Vessel",
      actionId: "break_vessel",
      sourceName: "Chthonic Vessel",
      tooltip:
        "Unlocks ★ Break Chthonic Vessel in ★ Actions (consumable: gain +2 SIN MARKERS on this model).",
      tone: "action",
    };
  }
  if (
    id === "eq_sharktoothtalisman" ||
    /\bshark\s+tooth\s+talisman\b/i.test(name)
  ) {
    return {
      pillLabel: "★ Blood Frenzy",
      actionId: "blood_frenzy",
      sourceName: "Shark Tooth Talisman",
      tooltip:
        "Unlocks ★ Blood Frenzy in ★ Actions (consumable: +1D Melee Attacks for rest of Activation).",
      tone: "action",
    };
  }
  if (id === "eq_hyssopweave" || /\bhyssop\s+weave\b/i.test(name)) {
    return {
      pillLabel: "★ Purifying Rite",
      actionId: "purifying_rite",
      sourceName: "Hyssop Weave",
      tooltip:
        'Unlocks ★ Purifying Rite in ★ Actions (pass 1 BLESSING MARKER to a friendly PILGRIM within 6" & LoS).',
      tone: "action",
    };
  }
  return null;
}

export interface UnitSpecialActionOption {
  actionId: UnitSpecialActionKey;
  dispatchKind:
    | "combat_torture"
    | "combat_trample"
    | "break_vessel"
    | "unit_special_action";
  name: string;
  shortLabel: string;
  dropdownLabel: string;
  /** Equipment or ability name granting this action (rendered as `via <sourceLabel>` provenance). */
  sourceLabel?: string;
  summary: string;
  targetKind: "self" | "friendly" | "friendly_self" | "friendly_other" | "enemy" | "any_other";
  rangeInches: number | null;
  requiresLoS: boolean;
  requiresRoll: boolean;
  isRisky: boolean;
  baseDiceMod: number;
  modifierBadges: string[];
  usedThisActivation: boolean;
  enabled: boolean;
  lockReason: string | null;
  legalTargets: SpecialActionTargetCandidate[];
  supportsTreatMode?: boolean;
  supportsSacramentMode?: boolean;
  supportsManualD3?: boolean;
  supportsInjuryRoll?: boolean;
}

export interface SpecialActionRollPreview {
  effectiveDiceMod: number;
  requiresRoll: boolean;
  isRisky: boolean;
  autoPassByCharm: boolean;
  hitProb: number;
  critProb: number;
  riskyEndProb: number;
  modifierBadges: string[];
  priceOfGreedInjury: {
    targetCode: string;
    armourFlat: number;
    normalBonusDice: number;
    critBonusDice: number;
    minorHitProb: number;
    downProb: number;
    outOfActionProb: number;
  } | null;
}

function findUnitProfileInState(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function measureUnitGap3D(
  pA: UnitProfile,
  uA: UnitState,
  pB: UnitProfile,
  uB: UnitState
): number {
  if (pA.id === pB.id) return 0;
  const g2 = measureBaseEdgeGap2D(
    { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
    { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
  ).gap2D;
  return roundCoord(measureBaseEdgeGap3D(g2, uA.z, uB.z));
}

function collectTargetCandidates(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  actorProfile: UnitProfile;
  actorState: UnitState;
  sideFilter: "friendly" | "enemy" | "any";
  includeSelf: boolean;
  maxRangeInches: number | null;
  requiresLoS?: boolean;
}): SpecialActionTargetCandidate[] {
  const {
    state,
    ruleset,
    actorProfile,
    actorState,
    sideFilter,
    includeSelf,
    maxRangeInches,
    requiresLoS = false,
  } = input;
  const targetSides: Array<"south" | "north"> =
    sideFilter === "any"
      ? ["south", "north"]
      : sideFilter === "friendly"
      ? [actorProfile.side]
      : [actorProfile.side === "south" ? "north" : "south"];
  const unitOccluders = requiresLoS
    ? collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags, [
        actorProfile.id,
      ])
    : [];

  const out: SpecialActionTargetCandidate[] = [];
  for (const targetSide of targetSides) {
    for (const tp of state.rosters[targetSide].profiles) {
      const isSelf = tp.id === actorProfile.id;
      if (isSelf && !includeSelf) continue;
      const tu = state.units[tp.id];
      if (!tu || isUnitNonBlocking(tu, ruleset.statusFlags)) continue;
      const gap = measureUnitGap3D(actorProfile, actorState, tp, tu);
      if (maxRangeInches !== null && gap > maxRangeInches + 1e-4) continue;
      if (requiresLoS && !isSelf) {
        const los = computeLoS25D({
          observerProfile: actorProfile,
          observerState: actorState,
          targetProfile: tp,
          targetState: tu,
          terrain: state.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders,
        });
        if (los.status === "BLOCKED") continue;
      }
      const armourSplit = resolveDefenderArmourSplit(state, ruleset, tp);
      const armourFlat = Math.max(
        ruleset.dice.armourCap,
        armourSplit.totalArmourBeforeIgnore
      );
      out.push({
        unitId: tp.id,
        code: tp.code,
        name: tp.name,
        gapInches: gap,
        isSelf,
        isDown: tu.flags.includes("down"),
        blood: tu.markers.blood ?? 0,
        infection: tu.markers.infection ?? 0,
        blessing: tu.markers.blessing ?? 0,
        armourFlat,
      });
    }
  }

  out.sort((a, b) => a.gapInches - b.gapInches || a.code.localeCompare(b.code));
  return out;
}

/**
 * Discovers all unit-owned scripted special `ACTION`s for `unitId` (Court `Torture ACTION` &
 * `Chthonic Vessel`, New Antioch / Prussia / Papal / Abyssinia / Éire `Aim`, `Fortify`,
 * `God is With Us!`, `Arise and be Healed!`, `Blessed Psalm`, `Away Serpents!`, `Treat`,
 * and Heretic / Naval Raider `Hide`, `Fade`, `Price of Greed`, `Blood Frenzy`), returning
 * both currently-available and temporarily-locked/spent actions with clear lock reasons.
 */
export function extractUnitSpecialActions(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: { skipMockingReflection?: boolean }
): UnitSpecialActionOption[] {
  const profile = findUnitProfileInState(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return [];

  const { catalog } = ruleset;
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;
  const override = Boolean(act?.refereeOverride);
  const actEnded = Boolean(
    act && (act.dashFailedEndPending || act.reloadEndPending)
  );
  const actEndedReason = act?.reloadEndPending
    ? "Reload completed — Activation has ended."
    : "Failed Risky roll — Activation has ended.";
  const isSlothful = unitHasSlothful(state, catalog, profile);
  const actionsTaken = act ? countActivationActionsTaken(act) : 0;
  const slothfulCapReached = Boolean(act && isSlothful && actionsTaken >= 2);
  const slothfulCapReason =
    "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";

  const staffBonus = evaluateBlasphemousStaffRollBonus(
    profile,
    catalog,
    "special_action"
  );
  const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, profile.id)
    ? -1
    : 0;
  const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
  const downPen = u.flags.includes("down") ? -1 : 0;

  const computeCommonRollContext = (
    baseMod: number,
    baseBadges: string[],
    requiresRoll: boolean
  ): { diceMod: number; badges: string[] } => {
    if (!requiresRoll) {
      return { diceMod: 0, badges: [...baseBadges] };
    }
    const badges = [...baseBadges];
    let mod = baseMod;
    if (staffBonus.diceMod !== 0) {
      mod += staffBonus.diceMod;
      badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    }
    if (hymnsPen !== 0) {
      mod += hymnsPen;
      badges.push("Unholy Hymns -1D");
    }
    if (shellShockPen !== 0) {
      mod += shellShockPen;
      badges.push("Shell-Shocked -1D");
    }
    if (downPen !== 0) {
      mod += downPen;
      badges.push("Down -1D");
    }
    return { diceMod: mod, badges };
  };

  const out: UnitSpecialActionOption[] = [];

  const isSpecialActionUsed = (key: string): boolean =>
    Boolean(act?.appliedTriggers.includes(`special_action:${key}`));

  // 1. Court: Torture ACTION (Torture Instrument — routed via ★ Actions, consumes Fight slot per Court p. 9)
  if (unitHasTortureInstrument(profile, catalog)) {
    const used =
      isSpecialActionUsed("torture") ||
      Boolean(act?.fightWeaponsUsed?.includes("torture"));
    const fightAlreadySpent = Boolean(act?.fightUsed);
    const lockedByNonAssaultShoot = Boolean(
      act?.shootUsed && !act.shootWasAssault
    );
    const friendlyTargets = getFriendlyTortureTargets(state, ruleset, unitId);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Torture ACTION already taken this Activation.";
      } else if (fightAlreadySpent) {
        enabled = false;
        lockReason =
          "Fight ACTION already taken this Activation (Torture replaces Fight).";
      } else if (lockedByNonAssaultShoot) {
        enabled = false;
        lockReason =
          "Cannot take Torture ACTION after a non-ASSAULT Shoot ACTION (replaces Fight).";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (friendlyTargets.length === 0) {
        enabled = false;
        lockReason = 'No live friendly non-DEMONIC model within ≤1".';
      }
    }
    const candidates: SpecialActionTargetCandidate[] = friendlyTargets
      .map((t) => {
        const tp = findUnitProfileInState(state, t.unitId);
        const tu = state.units[t.unitId];
        if (!tp || !tu) return null;
        return {
          unitId: tp.id,
          code: tp.code,
          name: tp.name,
          gapInches: t.gap3D,
          isSelf: false,
          isDown: tu.flags.includes("down"),
          blood: tu.markers.blood ?? 0,
          infection: tu.markers.infection ?? 0,
          blessing: tu.markers.blessing ?? 0,
          armourFlat: 0,
        };
      })
      .filter((x): x is SpecialActionTargetCandidate => x !== null);

    out.push({
      actionId: "torture",
      dispatchKind: "combat_torture",
      name: "Torture",
      shortLabel: "Torture Instrument",
      dropdownLabel: "[ACTION] Torture • via Torture Instrument",
      sourceLabel: "Torture Instrument",
      summary: 'Friendly non-DEMONIC ≤1" → +1 Sin & Down (consumes Fight slot)',
      targetKind: "friendly_other",
      rangeInches: 1,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ['Friendly non-DEMONIC ≤1"'],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: candidates,
    });
  }

  // 1b. Amalgam / Brazen Bull: Trample ACTION (Grail p. 16 / Sultanate p. 16 / Core Rulebook p. 17)
  // Separate Warband Entry ACTION taken once per Activation IN ADDITION TO Fight; targets ANY Down enemy ≤1" (no ≤32mm cap).
  if (unitHasTrampleAction(profile, catalog)) {
    const trampleMetrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: resolveUnitEffectiveFactionId(state, catalog, profile),
      profile,
    });
    if (trampleMetrics.meleeDice !== null) {
      const used =
        isSpecialActionUsed("trample") ||
        Boolean(act?.fightWeaponsUsed?.includes("ab_trampleaction#0"));
      const downTargets = collectTargetCandidates({
        state,
        ruleset,
        actorProfile: profile,
        actorState: u,
        sideFilter: "enemy",
        includeSelf: false,
        maxRangeInches: 1.0,
        requiresLoS: true,
      }).filter((cand) => cand.isDown);
      let enabled = true;
      let lockReason: string | null = null;
      if (!override) {
        if (actEnded) {
          enabled = false;
          lockReason = actEndedReason;
        } else if (used) {
          enabled = false;
          lockReason = "Trample ACTION already taken this Activation.";
        } else if (slothfulCapReached) {
          enabled = false;
          lockReason = slothfulCapReason;
        } else if (downTargets.length === 0) {
          enabled = false;
          lockReason = 'Requires a Down enemy within ≤1".';
        }
      }
      out.push({
        actionId: "trample",
        dispatchKind: "combat_trample",
        name: "Trample ACTION",
        shortLabel: "Trample",
        dropdownLabel: '[ACTION] Trample • via Trample Ability (Down Enemy ≤1", IGNORE ARMOUR)',
        sourceLabel: "Trample Ability",
        summary:
          'Separate ACTION (usable alongside Fight): unarmed Melee Attack with IGNORE ARMOUR vs any Down enemy within 1".',
        targetKind: "enemy",
        rangeInches: 1,
        requiresLoS: true,
        requiresRoll: true,
        isRisky: false,
        baseDiceMod: trampleMetrics.meleeDice,
        modifierBadges: ["IGNORE ARMOUR", 'Down Enemy ≤1"'],
        usedThisActivation: used,
        enabled,
        lockReason,
        legalTargets: downTargets,
        supportsInjuryRoll: true,
      });
    }
  }

  // 2. Court: Chthonic Vessel (Break Vessel for +2 Sin)
  const ownsChthonicVessel = (profile.loadout?.equipment ?? []).some(
    (e) =>
      e.id.toLowerCase() === "eq_chthonicvessel" ||
      /chthonic\s+vessel/i.test(e.name)
  );
  if (ownsChthonicVessel) {
    const available = unitHasChthonicVessel(profile, u, catalog);
    const used = u.flags.includes("chthonic_vessel_spent");
    let enabled = available && !actEnded;
    let lockReason: string | null = null;
    if (actEnded) {
      lockReason = actEndedReason;
    } else if (used || !available) {
      enabled = false;
      lockReason = "Chthonic Vessel already broken this game.";
    }
    out.push({
      actionId: "break_vessel",
      dispatchKind: "break_vessel",
      name: "Break Chthonic Vessel",
      shortLabel: "Chthonic Vessel",
      dropdownLabel: "[ACTION] Break Vessel • via Chthonic Vessel (+2 Sin)",
      sourceLabel: "Chthonic Vessel",
      summary: "Consumable: Shatter vessel to gain +2 Sin on this model.",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["+2 Sin (Consumable)"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  // Brand of Moloch — `Infanticide ACTION` (Envy, Court p. 31)
  if (unitHasActiveBrandOfMoloch(profile, u, catalog)) {
    const used = isSpecialActionUsed("infanticide");
    const wretchedTargets = findEligibleInfanticideWretchedTargets(
      state,
      ruleset,
      unitId
    );
    const legalTargets: SpecialActionTargetCandidate[] = wretchedTargets.map((w) => {
      const wu = state.units[w.unitId];
      const wp = findUnitProfileInState(state, w.unitId);
      return {
        unitId: w.unitId,
        code: w.code,
        name: w.name,
        gapInches: w.gapInches,
        isSelf: w.unitId === unitId,
        isDown: Boolean(wu?.flags.includes("down")),
        blood: wu?.markers.blood ?? 0,
        infection: wu?.markers.infection ?? 0,
        blessing: wu?.markers.blessing ?? 0,
        armourFlat: wp?.stats?.armour ?? 0,
      };
    });
    let enabled = !actEnded && !used && legalTargets.length > 0;
    let lockReason: string | null = null;
    if (actEnded) lockReason = actEndedReason;
    else if (used) lockReason = "Infanticide ACTION already taken this Activation.";
    else if (legalTargets.length === 0) {
      lockReason = 'Requires a friendly Wretched of the Court within 1.0".';
    }
    out.push({
      actionId: "infanticide",
      dispatchKind: "unit_special_action",
      name: "Infanticide ACTION",
      shortLabel: "Infanticide",
      dropdownLabel: '[ACTION] Infanticide • via Brand of Moloch (FREE MAX Spell)',
      sourceLabel: "Brand of Moloch",
      summary:
        'Pick 1 friendly Wretched of the Court ≤1" -> take it Out of Action; your next Goetic Spell this Activation costs 0 (variable spells auto-cast at MAX).',
      targetKind: "friendly_other",
      rangeInches: 1.0,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["FREE MAX Goetic Spell"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets,
    });
  }

  // M8B.3b: Lust `Astrágaloi` — `Tempt Fate ACTION` (Court p. 27, once/game, enemy ≤6")
  if (unitHasActiveAstragaloi(profile, u, catalog)) {
    const used = isSpecialActionUsed("tempt_fate") || u.flags.includes("astragaloi_spent");
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 6.0,
      requiresLoS: false,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Astrágaloi Tempt Fate ACTION already used this game (once/game).";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No enemy model within 6.0" for Tempt Fate.';
      }
    }
    out.push({
      actionId: "tempt_fate",
      dispatchKind: "unit_special_action",
      name: "Tempt Fate ACTION",
      shortLabel: "Tempt Fate",
      dropdownLabel: '🎲 [ACTION] Tempt Fate (≤6" Enemy, Once/Game) • via Astrágaloi',
      sourceLabel: "Astrágaloi",
      summary:
        'Once/game: target 1 enemy ≤6"; opponent bets <7, =7, or >7 on plain 2D6. Wrong <7/>7: +1 Sin & target Down; Correct <7/>7: +1 Sin; Correct =7: +1 Blessing on target; Wrong =7: +3 Sin & target Down.',
      targetKind: "enemy",
      rangeInches: 6.0,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["Once/Game", "Opponent Bets 2D6"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
    });
  }

  // M8B.3b: Wrath `Spear of Apollyon` — `Rend the World ACTION` (Court p. 38, replaces Fight)
  if (unitHasSpearOfApollyon(profile, catalog)) {
    const used = isSpecialActionUsed("rend_the_world");
    const fightSpent = Boolean(act?.fightUsed);
    const fuelPool = resolveGoeticFuelPool(state, ruleset, profile.side, unitId);
    const visibleTargets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "any",
      includeSelf: true,
      maxRangeInches: 12.0,
      requiresLoS: true,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used || fightSpent) {
        enabled = false;
        lockReason = "Rend the World replaces Fight ACTION (already used this Activation).";
      } else if (fuelPool.totalAvailable < 1) {
        enabled = false;
        lockReason = "Requires at least 1 friendly SIN MARKER to spend.";
      }
    }
    out.push({
      actionId: "rend_the_world",
      dispatchKind: "unit_special_action",
      name: "Rend the World ACTION",
      shortLabel: "Rend the World",
      dropdownLabel: '⚡ [ACTION] Rend the World (12" 1mm Line, Replaces Fight) • via Spear of Apollyon',
      sourceLabel: "Spear of Apollyon",
      summary:
        'Replaces Fight ACTION: trace a 1mm line up to 12" to a visible point, spend N>=1 friendly SIN MARKERS, roll N D6, and pair 1 die per touched model (incl. >=1 die on self) to place that many BLOOD MARKERS.',
      targetKind: "any_other",
      rangeInches: 12.0,
      requiresLoS: true,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: [
        "Replaces Fight",
        `Sin Pool: ${fuelPool.totalAvailable}`,
        '12" 1mm LoS Line',
      ],
      usedThisActivation: used || fightSpent,
      enabled,
      lockReason,
      legalTargets: visibleTargets,
    });
  }

  // Helper for New Antioch / Prussia / Papal / Abyssinia / Éire special actions
  const pushNewAntiochAction = (spec: {
    actionId: NewAntiochSpecialActionId;
    name: string;
    shortLabel: string;
    sourceLabel?: string;
    dropdownLabel?: string;
    summary: string;
    targetKind: UnitSpecialActionOption["targetKind"];
    rangeInches: number | null;
    requiresLoS?: boolean;
    legalTargets?: SpecialActionTargetCandidate[];
    extraLockReason?: string | null;
    supportsTreatMode?: boolean;
    supportsManualD3?: boolean;
  }) => {
    const used = isSpecialActionUsed(spec.actionId);
    const bonus = evaluateNewAntiochSpecialActionRollBonus({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      actionId: spec.actionId,
      targetProfile:
        spec.legalTargets && spec.legalTargets.length > 0
          ? findUnitProfileInState(state, spec.legalTargets[0].unitId) ?? null
          : null,
    });
    const rollCtx = computeCommonRollContext(
      bonus.diceMod,
      bonus.badges,
      bonus.requiresRoll
    );
    const legalTargets = spec.legalTargets ?? [];

    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = `${spec.name} already taken this Activation.`;
    } else if (slothfulCapReached && !override) {
      enabled = false;
      lockReason = slothfulCapReason;
    } else if (spec.extraLockReason) {
      enabled = false;
      lockReason = spec.extraLockReason;
    } else if (spec.targetKind !== "self" && legalTargets.length === 0) {
      enabled = false;
      lockReason =
        spec.rangeInches !== null
          ? `No legal target within ${spec.rangeInches}".`
          : "No legal target available.";
    }

    out.push({
      actionId: spec.actionId,
      dispatchKind: "unit_special_action",
      name: spec.name,
      shortLabel: spec.shortLabel,
      dropdownLabel:
        spec.dropdownLabel ??
        (spec.sourceLabel
          ? `[ACTION] ${spec.shortLabel} • via ${spec.sourceLabel}`
          : `[ACTION] ${spec.name}`),
      ...(spec.sourceLabel ? { sourceLabel: spec.sourceLabel } : {}),
      summary: spec.summary,
      targetKind: spec.targetKind,
      rangeInches: spec.rangeInches,
      requiresLoS: Boolean(spec.requiresLoS),
      requiresRoll: bonus.requiresRoll,
      isRisky: bonus.isRisky,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets,
      supportsTreatMode: spec.supportsTreatMode,
      supportsManualD3: spec.supportsManualD3,
    });
  };

  // 3. New Antioch / Prussia / Papal / Abyssinia / Éire Special ACTIONs (5F)
  if (unitHasSniperAimAction(profile, catalog)) {
    pushNewAntiochAction({
      actionId: "aim",
      name: "Aim ACTION",
      shortLabel: "Aim",
      summary: "+2 DICE to Ranged Attack Success Rolls for rest of Activation.",
      targetKind: "self",
      rangeInches: null,
    });
  }

  if (unitHasFortifyAction(profile, catalog)) {
    pushNewAntiochAction({
      actionId: "fortify",
      name: "Fortify ACTION",
      shortLabel: "Fortify",
      summary: "Counts as in COVER until this model moves.",
      targetKind: "self",
      rangeInches: null,
    });
  }

  if (unitHasGodIsWithUsAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 6,
    });
    pushNewAntiochAction({
      actionId: "god_is_with_us",
      name: "God is With Us! ACTION",
      shortLabel: "God is With Us!",
      summary: 'Place +1 BLESSING MARKER on self or friendly model within 6".',
      targetKind: "friendly_self",
      rangeInches: 6,
      legalTargets: targets,
    });
  }

  if (unitHasAriseAndBeHealedAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 3,
    });
    pushNewAntiochAction({
      actionId: "arise_and_be_healed",
      name: "Arise and be Healed! ACTION",
      shortLabel: "Arise & Heal",
      summary: 'Stand up self/ally within 3" and remove D3 Infection/Blood.',
      targetKind: "friendly_self",
      rangeInches: 3,
      legalTargets: targets,
      supportsManualD3: true,
    });
  }

  if (unitHasBlessedPsalmAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: null,
    });
    const extraLock =
      (u.markers.blessing ?? 0) < 1
        ? "Requires at least 1 BLESSING MARKER on this model."
        : null;
    pushNewAntiochAction({
      actionId: "blessed_psalm",
      name: "Blessed Psalm ACTION",
      shortLabel: "Blessed Psalm",
      summary: "Transfer 1 BLESSING MARKER from this model to another ally.",
      targetKind: "friendly_other",
      rangeInches: null,
      legalTargets: targets,
      extraLockReason: extraLock,
    });
  }

  if (unitHasAwaySerpentsAction(state, catalog, profile)) {
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 12,
    });
    pushNewAntiochAction({
      actionId: "away_serpents",
      name: "Away Serpents! ACTION",
      shortLabel: "Away Serpents!",
      summary: 'Knock an enemy model within 12" Down (RISKY).',
      targetKind: "enemy",
      rangeInches: 12,
      legalTargets: targets,
    });
  }

  const hasActiveMediKit =
    unitHasMediKit(profile, catalog) &&
    !isUnitEquipmentDisabled(u, "eq_medikit", catalog);
  if (
    hasActiveMediKit ||
    unitHasMercyCompanionTraining(profile, catalog)
  ) {
    const rawTargets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 1,
    });
    const targets = rawTargets.filter((cand) => {
      const tp = findUnitProfileInState(state, cand.unitId);
      const tu = state.units[cand.unitId];
      if (!tp || !tu) return false;
      const isDown = tu.flags.includes("down");
      if (isDown) return true;
      const tFid = resolveUnitEffectiveFactionId(state, catalog, tp);
      const tKws = resolveEffectiveUnitKeywords(state, catalog, tFid, tp);
      const blockedFromBloodRemoval =
        tKws.has("GOLEM") ||
        findOpposingDisturbingPresenceWarlock(state, ruleset, cand.unitId) !== null;
      return !blockedFromBloodRemoval;
    });
    const treatSource = hasActiveMediKit
      ? "Medi-kit"
      : "Mercy Companion Training";
    pushNewAntiochAction({
      actionId: "treat",
      name: "Treat ACTION (Medi-kit)",
      shortLabel: "Treat",
      sourceLabel: treatSource,
      dropdownLabel: `[ACTION] Treat • via ${treatSource}`,
      summary: 'Remove 1 Blood or stand up a Down ally within 1".',
      targetKind: "friendly_self",
      rangeInches: 1,
      legalTargets: targets,
      supportsTreatMode: true,
    });
  }

  // 4. Heretic Legions & Naval Raiders Special ACTIONs (5H)
  if (unitHasHideAction(profile, catalog)) {
    const used = isSpecialActionUsed("hide");
    const elig = checkHideOrFadeTerrainEligibility(
      state,
      catalog,
      profile,
      u,
      "hide"
    );
    const rollCtx = computeCommonRollContext(1, ["Hide +1D"], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Hide ACTION already taken this Activation.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason = elig.reason ?? 'Requires touching terrain >= 0.5" tall.';
    }
    out.push({
      actionId: "hide",
      dispatchKind: "unit_special_action",
      name: "Hide ACTION",
      shortLabel: "Hide",
      dropdownLabel: "[ACTION] Hide (+1D, RISKY)",
      summary: "Become Hidden from direct Ranged/Charge targeting (+1D, RISKY).",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  if (unitHasFadeAction(profile, catalog)) {
    const used = isSpecialActionUsed("fade");
    const elig = checkHideOrFadeTerrainEligibility(
      state,
      catalog,
      profile,
      u,
      "fade"
    );
    const rollCtx = computeCommonRollContext(1, ["Fade +1D"], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Fade ACTION already taken this Activation.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason =
        elig.reason ?? 'Requires touching Water or >= 0.5" Cover terrain.';
    }
    out.push({
      actionId: "fade",
      dispatchKind: "unit_special_action",
      name: "Fade ACTION",
      shortLabel: "Fade",
      dropdownLabel: "[ACTION] Fade (+1D, RISKY)",
      summary: "Become Hidden in Water or Cover terrain (+1D, RISKY).",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  if (unitHasPriceOfGreedAction(state, catalog, profile)) {
    const used = isSpecialActionUsed("price_of_greed");
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 12,
      requiresLoS: true,
    });
    const rollCtx = computeCommonRollContext(
      0,
      ["Price of Greed (RISKY)"],
      true
    );
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Price of Greed ACTION already taken this Activation.";
    } else if (targets.length === 0) {
      enabled = false;
      lockReason = 'No live enemy model within 12" and Line of Sight.';
    }
    out.push({
      actionId: "price_of_greed",
      dispatchKind: "unit_special_action",
      name: "Price of Greed ACTION",
      shortLabel: "Price of Greed",
      dropdownLabel: "[ACTION] Price of Greed (RISKY)",
      summary:
        'Enemy ≤12" & LoS: Injury Roll with +|Armour| InjD (+1D extra on Crit).',
      targetKind: "enemy",
      rangeInches: 12,
      requiresLoS: true,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsInjuryRoll: true,
    });
  }

  if (unitHasSharkToothTalisman(profile, catalog)) {
    const used =
      isSpecialActionUsed("blood_frenzy") ||
      u.flags.includes("shark_tooth_spent");
    const elig = checkSharkToothBloodFrenzyEligibility(state, ruleset, unitId);
    let enabled = true;
    let lockReason: string | null = null;
    if (actEnded) {
      enabled = false;
      lockReason = actEndedReason;
    } else if (used) {
      enabled = false;
      lockReason = "Shark Tooth Talisman already spent.";
    } else if (!elig.eligible) {
      enabled = false;
      lockReason = elig.reason ?? "No Bloodied model in range.";
    }
    out.push({
      actionId: "blood_frenzy",
      dispatchKind: "unit_special_action",
      name: "Blood Frenzy (Shark Tooth)",
      shortLabel: "Blood Frenzy",
      dropdownLabel: "[ACTION] Blood Frenzy • via Shark Tooth Talisman",
      sourceLabel: "Shark Tooth Talisman",
      summary: "Consumable (No Roll): +1D Melee Attacks for rest of Activation.",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["+1D Melee (No Roll)"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  // --- Trench Pilgrims & Sacred Affliction Special ACTIONs (M5G) ---
  const cherubBlocker = findOpposingWrathfulCherubFaceBearer(
    state,
    ruleset,
    unitId
  );
  const guidanceRisky = isUnitSufferingBlessedFlockGuidanceRisky(
    state,
    ruleset,
    unitId
  );
  const pilgrimRollPenalties = () => {
    const staffBonus = evaluateBlasphemousStaffRollBonus(
      profile,
      catalog,
      "special_action"
    );
    const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, unitId)
      ? -1
      : 0;
    const shellPen = u.flags.includes("shell_shocked") ? -1 : 0;
    const downPen = u.flags.includes("down") ? -1 : 0;
    const badges: string[] = [];
    if (staffBonus.diceMod !== 0) badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    if (hymnsPen !== 0) badges.push("Unholy Hymns -1D");
    if (shellPen !== 0) badges.push("Shell-Shocked -1D");
    if (downPen !== 0) badges.push("Down -1D");
    return {
      mod: staffBonus.diceMod + hymnsPen + shellPen + downPen,
      badges,
    };
  };

  // 1. War Prophet `Laying on of Hands ACTION` (TP p. 8; replaced by Day of His Wrath in Tenth Plague)
  if (unitHasLayingOnOfHandsAction(state, catalog, profile)) {
    const used = isSpecialActionUsed("laying_on_of_hands");
    const pen = pilgrimRollPenalties();
    const isRisky = guidanceRisky;
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 6.0,
      requiresLoS: false,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (isRisky && cherubBlocker) {
        enabled = false;
        lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked.`;
      } else if (used) {
        enabled = false;
        lockReason = "Laying on of Hands already used this Activation.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly model within 6".';
      }
    }
    out.push({
      actionId: "laying_on_of_hands",
      dispatchKind: "unit_special_action",
      name: "Laying on of Hands ACTION",
      shortLabel: "Laying on of Hands",
      dropdownLabel: '[ACTION] Laying on of Hands (6" Heal 1/3 Blood)',
      summary:
        'Success Roll targeting self or friendly model within 6": Success removes 1 Blood Marker; Critical Success removes 3 Blood Markers.',
      targetKind: "friendly_self",
      rangeInches: 6.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky,
      baseDiceMod: pen.mod,
      modifierBadges: pen.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
    });
  }

  // 2. Lazarist Prophet `Gift of the Sacrament ACTION` (PSA p. 21)
  if (unitHasGiftOfTheSacramentAction(profile, catalog)) {
    const used = isSpecialActionUsed("gift_of_the_sacrament");
    const pen = pilgrimRollPenalties();
    const isRisky = guidanceRisky;
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 6.0,
      requiresLoS: false,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (isRisky && cherubBlocker) {
        enabled = false;
        lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked.`;
      } else if (used) {
        enabled = false;
        lockReason = "Gift of the Sacrament already used this Activation.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly model within 6".';
      }
    }
    out.push({
      actionId: "gift_of_the_sacrament",
      dispatchKind: "unit_special_action",
      name: "Gift of the Sacrament ACTION",
      shortLabel: "Gift of the Sacrament",
      dropdownLabel: '[ACTION] Gift of the Sacrament (6" Heal Blood / Infection)',
      summary:
        'Success Roll targeting self or friendly model within 6": Success removes 1 Blood or 1 Infection Marker; Critical Success removes 3 Blood or 3 Infection Markers.',
      targetKind: "friendly_self",
      rangeInches: 6.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky,
      baseDiceMod: pen.mod,
      modifierBadges: pen.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsSacramentMode: true,
    });
  }

  // 3. Castigator / Lazarist Castigator / Leper-Knight `Enforced Orthodoxy ACTION` (TP p. 10 / PSA p. 27)
  if (unitHasEnforcedOrthodoxyAction(profile, catalog)) {
    const used = isSpecialActionUsed("enforced_orthodoxy");
    const pen = pilgrimRollPenalties();
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (cherubBlocker) {
        enabled = false;
        lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked.`;
      } else if (used) {
        enabled = false;
        lockReason = "Enforced Orthodoxy already used this Activation.";
      }
    }
    out.push({
      actionId: "enforced_orthodoxy",
      dispatchKind: "unit_special_action",
      name: "Enforced Orthodoxy ACTION",
      shortLabel: "Enforced Orthodoxy",
      dropdownLabel: '[ACTION] Enforced Orthodoxy (8" Stand Up, +1D RISKY)',
      summary:
        'Risky Success Roll (+1 DICE): all unpinned friendly Down models within 8" immediately stand up at no movement cost.',
      targetKind: "self",
      rangeInches: 8.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: 1 + pen.mod,
      modifierBadges: ["Enforced Orthodoxy +1D", ...pen.badges],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  // 4. Cavalcade of the Tenth Plague War Prophet `Day of His Wrath ACTION` (TP p. 14)
  if (unitHasDayOfHisWrathAction(state, catalog, profile)) {
    const used = isSpecialActionUsed("day_of_his_wrath");
    const pen = pilgrimRollPenalties();
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 3.0,
      requiresLoS: false,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (cherubBlocker) {
        enabled = false;
        lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked.`;
      } else if (used) {
        enabled = false;
        lockReason = "Day of His Wrath already used this Activation.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No enemy model within 3".';
      }
    }
    out.push({
      actionId: "day_of_his_wrath",
      dispatchKind: "unit_special_action",
      name: "Day of His Wrath ACTION",
      shortLabel: "Day of His Wrath",
      dropdownLabel: '[ACTION] Day of His Wrath (3" IGNORE ARMOUR, RISKY)',
      summary:
        'Risky Success Roll targeting 1 enemy within 3": Success inflicts an IGNORE ARMOUR Injury Roll (+1 INJURY DICE on Critical Success).',
      targetKind: "enemy",
      rangeInches: 3.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: pen.mod,
      modifierBadges: ["IGNORE ARMOUR", ...pen.badges],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsInjuryRoll: true,
    });
  }

  // 5. Cavalcade of the Tenth Plague `Hyssop Weave` (`Purifying Rite ACTION`, TP p. 14)
  if (unitHasHyssopWeave(profile, catalog)) {
    const used = isSpecialActionUsed("purifying_rite");
    const hasBlessing = (u.markers.blessing ?? 0) >= 1;
    const rawFriendly = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: 6.0,
      requiresLoS: true,
    });
    const maxBless = ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
    const targets = rawFriendly.filter((cand) => {
      if (cand.blessing >= maxBless) return false;
      const cp = findUnitProfileInState(state, cand.unitId);
      if (!cp) return false;
      const cf = resolveUnitEffectiveFactionId(state, catalog, cp);
      const ck = resolveEffectiveUnitKeywords(state, catalog, cf, cp);
      return ck.has("PILGRIM");
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Purifying Rite already used this Activation.";
      } else if (!hasBlessing) {
        enabled = false;
        lockReason = "Requires at least 1 BLESSING MARKER on bearer.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly PILGRIM (<6 Blessings) within 6" & LoS.';
      }
    }
    out.push({
      actionId: "purifying_rite",
      dispatchKind: "unit_special_action",
      name: "Purifying Rite ACTION (Hyssop Weave)",
      shortLabel: "Purifying Rite",
      dropdownLabel: '[ACTION] Purifying Rite • via Hyssop Weave (Pass 1 Blessing ≤6" LoS)',
      sourceLabel: "Hyssop Weave",
      summary:
        'No Roll: move 1 BLESSING MARKER from bearer to another friendly PILGRIM within 6" & LoS.',
      targetKind: "friendly_other",
      rangeInches: 6.0,
      requiresLoS: true,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["No Roll (Pass 1 Blessing)"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
    });
  }

  // 6. Saint Methodius `Piston Legs` (`Grind to Dust ACTION`, TP p. 17)
  if (unitHasPistonLegs(profile, catalog)) {
    const used = isSpecialActionUsed("grind_to_dust");
    const pen = pilgrimRollPenalties();
    const effFac = resolveUnitEffectiveFactionId(state, catalog, profile);
    const metrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: effFac,
      profile,
    });
    const meleeStat = metrics.meleeDice ?? 0;
    const rawEnemies = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 1.0,
      requiresLoS: true,
    });
    const targets = rawEnemies.filter((cand) => {
      if (!cand.isDown) return false;
      const cp = findUnitProfileInState(state, cand.unitId);
      return Boolean(cp && isBaseAtMostMm(cp.base, 32));
    });
    const isRisky = guidanceRisky;
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (isRisky && cherubBlocker) {
        enabled = false;
        lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked.`;
      } else if (used) {
        enabled = false;
        lockReason = "Grind to Dust already used this Activation.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'Requires a Down enemy on a ≤32mm base within 1".';
      }
    }
    out.push({
      actionId: "grind_to_dust",
      dispatchKind: "unit_special_action",
      name: "Grind to Dust ACTION (Piston Legs)",
      shortLabel: "Grind to Dust",
      dropdownLabel: '[ACTION] Grind to Dust • via Piston Legs (≤1" Down ≤32mm, +1 InjD)',
      sourceLabel: "Piston Legs",
      summary:
        'Unarmed Melee Attack (+2D Melee, +1 INJURY DICE vs Down; distinct from Fight) targeting 1 Down enemy on a ≤32mm base within 1".',
      targetKind: "enemy",
      rangeInches: 1.0,
      requiresLoS: true,
      requiresRoll: true,
      isRisky,
      baseDiceMod: meleeStat + pen.mod,
      modifierBadges: [
        ...(meleeStat !== 0 ? [`Melee ${meleeStat > 0 ? `+${meleeStat}` : meleeStat}D`] : []),
        "+1 InjD vs Down",
        ...pen.badges,
      ],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsInjuryRoll: true,
    });
  }

  // 7. Saint Methodius `Holy Diesel Engine` (`Advanced Design`, TP p. 17)
  if (unitHasHolyDieselEngine(profile, catalog)) {
    const alreadyArmed = Boolean(
      act?.appliedTriggers.includes("holy_diesel_dash_armed")
    );
    const dashDone = Boolean(act?.dashAttempted);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (dashDone) {
        enabled = false;
        lockReason = "Dash has already been attempted this Activation.";
      } else if (alreadyArmed) {
        enabled = false;
        lockReason = "Holy Diesel Engine Dash boost is already armed (+2D / +1 Blood).";
      }
    }
    out.push({
      actionId: "holy_diesel_boost",
      dispatchKind: "unit_special_action",
      name: "Holy Diesel Engine (+2D Dash)",
      shortLabel: "Holy Diesel Boost",
      dropdownLabel: "[BOOST] Holy Diesel Dash • via Holy Diesel Engine (+2D Dash, +1 Blood)",
      sourceLabel: "Holy Diesel Engine",
      summary:
        "No Roll: arm Advanced Design for this Activation's Dash ACTION (+2 DICE to Dash Roll, places 1 BLOOD MARKER on Anchorite).",
      targetKind: "self",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["+2D Dash / +1 Blood"],
      usedThisActivation: alreadyArmed,
      enabled,
      lockReason,
      legalTargets: [],
    });
  }

  // --- Mercenaries Compendium Special ACTIONs (M5I) ---

  // 1. Witchburner `Divine Judgement ACTION` (Mercenaries p. 6):
  // Separate ACTION (does NOT spend Shoot), requires >1" from enemies, 18" Ranged Attack
  // (+0D Ranged stat + modifiers, FIRE, IGNORE COVER, IGNORE LONG RANGE, no LoS required);
  // Out of Action Injury results become Down instead (without consuming TOUGH).
  if (unitHasDivineJudgementAction(profile, catalog)) {
    const used = isSpecialActionUsed("divine_judgement");
    const pen = pilgrimRollPenalties();
    const isRisky = guidanceRisky;
    const isEngaged = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 1.0,
      requiresLoS: false,
    }).length > 0;
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 18.0,
      requiresLoS: false,
    });
    const wbMetrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: resolveUnitEffectiveFactionId(state, catalog, profile),
      profile,
    });
    const rangedStat = wbMetrics.rangedDice ?? 0;
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Divine Judgement already used this Activation.";
      } else if (isEngaged) {
        enabled = false;
        lockReason = 'Cannot use Divine Judgement while engaged within 1" of an enemy.';
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No enemy model within 18".';
      }
    }
    out.push({
      actionId: "divine_judgement",
      dispatchKind: "unit_special_action",
      name: "Divine Judgement ACTION",
      shortLabel: "Divine Judgement",
      dropdownLabel: '[ACTION] Divine Judgement (18" No-LoS, FIRE, OoA→Down)',
      summary:
        'Separate ACTION (does not spend Shoot): 18" Ranged Attack (FIRE, IGNORE COVER, IGNORE LONG RANGE, no LoS); Out of Action becomes Down without spending TOUGH; Found Guilty adds +1 Blood vs Fallen.',
      targetKind: "enemy",
      rangeInches: 18.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky,
      baseDiceMod: rangedStat + pen.mod,
      modifierBadges: [
        ...(rangedStat !== 0 ? [`Ranged ${rangedStat > 0 ? `+${rangedStat}` : rangedStat}D`] : []),
        "FIRE • IGNORE COVER • IGNORE LONG RANGE",
        ...pen.badges,
      ],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsInjuryRoll: true,
    });
  }

  // 2. Mendelist Ammo Monk `Ammunition Sacrament ACTION` (Mercenaries p. 7):
  // Risky Success Roll (0D base — -1D Ranged/Melee stats do NOT apply to non-attack Success Rolls).
  // On Success/Crit, pick 1 friendly model within 1" and in LoS and grant 1 Sacrament until the end of its next Activation.
  if (unitHasAmmunitionSacramentAction(profile, catalog)) {
    const used = isSpecialActionUsed("ammunition_sacrament");
    const pen = pilgrimRollPenalties();
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: 1.0,
      requiresLoS: true,
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Ammunition Sacrament already used this Activation.";
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly model within 1" and Line of Sight.';
      }
    }
    out.push({
      actionId: "ammunition_sacrament",
      dispatchKind: "unit_special_action",
      name: "Ammunition Sacrament ACTION",
      shortLabel: "Ammunition Sacrament",
      dropdownLabel: '[ACTION] Ammunition Sacrament (≤1" LoS Ally, RISKY)',
      summary:
        'Risky Success Roll (0D base): on Success, grant 1 friendly model within 1" & LoS an Ammunition Sacrament (Guided Path / Cartridge of His Wrath / Echo of His Word) until the end of its next Activation.',
      targetKind: "friendly_other",
      rangeInches: 1.0,
      requiresLoS: true,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: pen.mod,
      modifierBadges: ["0D Base (Non-Attack Roll)", ...pen.badges],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
    });
  }

  // --- Iron Sultanate & House of Wisdom Heal Special ACTIONs (M6H.3) ---
  const hasHolyWaterBonus = unitHasActiveHolyWaterOfLalibela(profile, u, catalog);

  // 1. Al-inbīq Kit: `'Ilm al-Mīzān ACTION` (Sultanate p. 8)
  if (unitHasAlInbiqKit(profile, catalog)) {
    const used = isSpecialActionUsed("ilm_al_mizan");
    const isEngaged =
      collectTargetCandidates({
        state,
        ruleset,
        actorProfile: profile,
        actorState: u,
        sideFilter: "enemy",
        includeSelf: false,
        maxRangeInches: 1.0,
        requiresLoS: false,
      }).length > 0;
    const rawFriendly = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: 6.0,
      requiresLoS: true,
    });
    const targets = rawFriendly.filter((cand) => {
      const cp = findUnitProfileInState(state, cand.unitId);
      if (!cp) return false;
      const cf = resolveUnitEffectiveFactionId(state, catalog, cp);
      const ck = resolveEffectiveUnitKeywords(state, catalog, cf, cp);
      return ck.has("ARTIFICIAL");
    });
    const baseMod = hasHolyWaterBonus ? 1 : 0;
    const baseBadges = hasHolyWaterBonus
      ? ["💧 Holy Water of Lalibela +1D"]
      : [];
    const rollCtx = computeCommonRollContext(baseMod, baseBadges, true);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "'Ilm al-Mīzān ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (isEngaged) {
        enabled = false;
        lockReason = 'Cannot use \'Ilm al-Mīzān while engaged within 1" of an enemy.';
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly ARTIFICIAL model within 6" & Line of Sight.';
      }
    }
    out.push({
      actionId: "ilm_al_mizan",
      dispatchKind: "unit_special_action",
      name: "'Ilm al-Mīzān ACTION (Al-inbīq Kit)",
      shortLabel: "'Ilm al-Mīzān",
      dropdownLabel: "[ACTION] 'Ilm al-Mīzān • via Al-inbīq Kit (6\" LoS ARTIFICIAL, D3 Heal, RISKY)",
      sourceLabel: "Al-inbīq Kit",
      summary:
        'Risky Success Roll (>1" from enemies): stand up 1 friendly ARTIFICIAL model within 6" & LoS and remove up to D3 Blood/Infection.',
      targetKind: "friendly_other",
      rangeInches: 6.0,
      requiresLoS: true,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
      supportsManualD3: true,
    });
  }

  // 2. House of Wisdom: `School of Medicine ACTION` (Sultanate p. 22)
  if (unitHasSchoolOfMedicine(profile, catalog)) {
    const used = isSpecialActionUsed("school_of_medicine");
    const targets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 1.0,
      requiresLoS: false,
    });
    const baseMod = 1 + (hasHolyWaterBonus ? 1 : 0);
    const baseBadges = [
      "🩺 School of Medicine +1D",
      ...(hasHolyWaterBonus ? ["💧 Holy Water of Lalibela +1D"] : []),
    ];
    const rollCtx = computeCommonRollContext(baseMod, baseBadges, true);
    const isRisky = guidanceRisky;
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "School of Medicine ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (targets.length === 0) {
        enabled = false;
        lockReason = 'No friendly model within 1".';
      }
    }
    out.push({
      actionId: "school_of_medicine",
      dispatchKind: "unit_special_action",
      name: "School of Medicine ACTION",
      shortLabel: "School of Medicine",
      dropdownLabel: '[ACTION] School of Medicine (+1D, ≤1" Heal / Stand Up)',
      summary:
        'Normal Success Roll (+1D): remove up to 2 Blood, remove 1 Infection, or Stand Up a Down ally within 1".',
      targetKind: "friendly_self",
      rangeInches: 1.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky,
      baseDiceMod: rollCtx.diceMod,
      modifierBadges: rollCtx.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: targets,
    });
  }

  // 3. Defenders of the Iron Wall: `Othismos ACTION` (`Iron Wall Kalkan`, Sultanate p. 20)
  // Brazen Bull equipped with Iron Wall Kalkan touching 1 enemy on <=40mm base, replacing Move/Dash/Charge.
  const isBrazenBull =
    (profile.modelId ?? "").trim().toLowerCase() === "md_brazenbull" ||
    resolveBaseArchetypeModelId(catalog, profile) === "md_brazenbull";
  if (isBrazenBull && unitHasIronWallKalkan(profile, catalog)) {
    const used =
      isSpecialActionUsed("othismos") ||
      Boolean(act?.appliedTriggers.includes("othismos_used"));
    const movementSlotAlreadySpent = Boolean(
      act &&
        (act.movementSlot !== null ||
          act.moveUsedInches > 1e-4 ||
          act.dashAttempted ||
          act.dashUsedInches > 1e-4)
    );
    const enemyTargets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 0.12,
      requiresLoS: false,
    }).filter((t) => {
      const tp =
        state.rosters.south.profiles.find((p) => p.id === t.unitId) ??
        state.rosters.north.profiles.find((p) => p.id === t.unitId);
      const tu = state.units[t.unitId];
      if (!tp || !tu) return false;
      if (tu.flags.includes("down")) return false;
      return isBaseAtMostMm(tp.base, 40);
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Othismos ACTION already taken this Activation.";
      } else if (u.flags.includes("down")) {
        enabled = false;
        lockReason = "Stand Up before taking Othismos ACTION.";
      } else if (movementSlotAlreadySpent) {
        enabled = false;
        lockReason =
          "Othismos replaces Move, Dash, and Charge (already used this Activation).";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (enemyTargets.length === 0) {
        enabled = false;
        lockReason =
          "Requires base contact with a standing enemy on a ≤40mm base.";
      }
    }
    out.push({
      actionId: "othismos",
      dispatchKind: "unit_special_action",
      name: "Othismos ACTION",
      shortLabel: "Othismos",
      dropdownLabel: '[ACTION] Othismos (Iron Wall Kalkan Push ≤40mm)',
      summary:
        'Replaces Move/Dash/Charge: push contacted ≤40mm enemy straight up to Bull Movement; >0.5" terrain slam triggers Injury Roll.',
      targetKind: "enemy",
      rangeInches: 0.12,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["🛡 Iron Wall Kalkan", "No Roll"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: enemyTargets,
      sourceLabel: "Iron Wall Kalkan",
    });
  }

  // Enforce shared Holy Water of Lalibela (+1D) bonus on Pilgrims heal actions (`laying_on_of_hands`, `gift_of_the_sacrament`)
  if (hasHolyWaterBonus) {
    for (const item of out) {
      if (
        (item.actionId === "laying_on_of_hands" ||
          item.actionId === "gift_of_the_sacrament") &&
        !item.modifierBadges.some((b) => /Holy Water/i.test(b))
      ) {
        item.baseDiceMod += 1;
        item.modifierBadges.push("💧 Holy Water of Lalibela +1D");
      }
    }
  }

  // Enforce Wrathful Cherub Face (`Cower Before The Lord`) on any previously built Risky special action
  if (cherubBlocker && !override) {
    for (const item of out) {
      if (item.isRisky && item.enabled) {
        item.enabled = false;
        item.lockReason = `Cower Before The Lord (≤1" [${cherubBlocker.code}]): Risky ACTION blocked while within 1".`;
      }
    }
  }

  // Scenario VIII: From Below — 4 Roll-Free Scenario ★ Actions (Rulebook p. 91)
  if (isFromBelowMatch(state)) {
    const selfSamples = getUnitCarriedIchorSamples(state, unitId);

    // 1. Take Sample ACTION
    {
      const used = isSpecialActionUsed("scenario_take_sample");
      const nonEmptyPits = findContactedIchorPits(state, unitId, {
        nonEmptyOnly: true,
      });
      const anyPits = findContactedIchorPits(state, unitId, {
        nonEmptyOnly: false,
      });
      const drops = findContactedGroundDrops(state, unitId);
      const dropTotal = drops.reduce((s, d) => s + d.count, 0);
      let enabled = true;
      let lockReason: string | null = null;
      if (!override) {
        if (actEnded) {
          enabled = false;
          lockReason = actEndedReason;
        } else if (used) {
          enabled = false;
          lockReason = "Take Sample ACTION already taken this Activation.";
        } else if (slothfulCapReached) {
          enabled = false;
          lockReason = slothfulCapReason;
        } else if (nonEmptyPits.length === 0 && drops.length === 0) {
          enabled = false;
          lockReason =
            anyPits.length > 0
              ? `${anyPits[0].label} is depleted (0/6 samples).`
              : "Move into contact with a non-empty Ichor Pit or dropped Sample.";
        }
      }
      const badgeList = ["Roll-Free"];
      if (nonEmptyPits.length > 0) badgeList.push("Pit +1");
      if (dropTotal > 0) badgeList.push(`Ground +${dropTotal}`);
      out.push({
        actionId: "scenario_take_sample",
        dispatchKind: "unit_special_action",
        name: "Take Sample",
        shortLabel: "Take Sample",
        dropdownLabel: "🧪 [ACTION] Take Sample • via From Below",
        sourceLabel: "From Below",
        summary:
          "Take 1 Ichor Sample from a contacted non-empty Ichor Pit, or pick up all contacted dropped Samples (no roll).",
        targetKind: "self",
        rangeInches: null,
        requiresLoS: false,
        requiresRoll: false,
        isRisky: false,
        baseDiceMod: 0,
        modifierBadges: badgeList,
        usedThisActivation: used,
        enabled,
        lockReason,
        legalTargets: [],
      });
    }

    // 2. Trade Samples ACTION
    {
      const used = isSpecialActionUsed("scenario_trade_samples");
      const contactAllies = findBaseContactUnits(state, ruleset, unitId, "friendly");
      const eligibleAllies = contactAllies.filter(
        (c) => selfSamples + getUnitCarriedIchorSamples(state, c.profile.id) >= 1
      );
      let enabled = true;
      let lockReason: string | null = null;
      if (!override) {
        if (actEnded) {
          enabled = false;
          lockReason = actEndedReason;
        } else if (used) {
          enabled = false;
          lockReason = "Trade Samples ACTION already taken this Activation.";
        } else if (slothfulCapReached) {
          enabled = false;
          lockReason = slothfulCapReason;
        } else if (eligibleAllies.length === 0) {
          enabled = false;
          lockReason =
            contactAllies.length > 0
              ? "Neither model carries any Ichor Samples to trade."
              : "Move into base contact with a friendly model carrying or receiving Samples.";
        }
      }
      out.push({
        actionId: "scenario_trade_samples",
        dispatchKind: "unit_special_action",
        name: "Trade Samples",
        shortLabel: "Trade Samples",
        dropdownLabel: "🧪 [ACTION] Trade Samples • via From Below",
        sourceLabel: "From Below",
        summary:
          "Swap any number of carried Ichor Sample Markers with a friendly model in base contact (standing or Down; no roll).",
        targetKind: "friendly_other",
        rangeInches: SCENARIO_CONTACT_TOLERANCE_INCHES,
        requiresLoS: false,
        requiresRoll: false,
        isRisky: false,
        baseDiceMod: 0,
        modifierBadges: ["Roll-Free", "Base Contact"],
        usedThisActivation: used,
        enabled,
        lockReason,
        legalTargets: eligibleAllies.map((c) => ({
          unitId: c.profile.id,
          code: c.profile.code,
          name: `${c.profile.name} (🧪${getUnitCarriedIchorSamples(
            state,
            c.profile.id
          )})`,
          gapInches: c.gap2D,
          isSelf: false,
          isDown: c.uState.flags.includes("down"),
          blood: c.uState.markers.blood ?? 0,
          infection: c.uState.markers.infection ?? 0,
          blessing: c.uState.markers.blessing ?? 0,
          armourFlat: 0,
        })),
      });
    }

    // 3. Steal Samples ACTION
    {
      const used = isSpecialActionUsed("scenario_steal_samples");
      const contactEnemies = findBaseContactUnits(state, ruleset, unitId, "enemy");
      const eligibleDownCarriers = contactEnemies.filter(
        (c) =>
          c.uState.flags.includes("down") &&
          getUnitCarriedIchorSamples(state, c.profile.id) >= 1
      );
      let enabled = true;
      let lockReason: string | null = null;
      if (!override) {
        if (actEnded) {
          enabled = false;
          lockReason = actEndedReason;
        } else if (used) {
          enabled = false;
          lockReason = "Steal Samples ACTION already taken this Activation.";
        } else if (slothfulCapReached) {
          enabled = false;
          lockReason = slothfulCapReason;
        } else if (eligibleDownCarriers.length === 0) {
          enabled = false;
          lockReason =
            "Requires base contact with a Down enemy model carrying ≥1 Ichor Sample.";
        }
      }
      out.push({
        actionId: "scenario_steal_samples",
        dispatchKind: "unit_special_action",
        name: "Steal Samples",
        shortLabel: "Steal Samples",
        dropdownLabel: "🧪 [ACTION] Steal Samples • via From Below",
        sourceLabel: "From Below",
        summary:
          "Pick up carried Ichor Sample Markers from a Down enemy model in base contact (no roll).",
        targetKind: "enemy",
        rangeInches: SCENARIO_CONTACT_TOLERANCE_INCHES,
        requiresLoS: false,
        requiresRoll: false,
        isRisky: false,
        baseDiceMod: 0,
        modifierBadges: ["Roll-Free", "Down Enemy Contact"],
        usedThisActivation: used,
        enabled,
        lockReason,
        legalTargets: eligibleDownCarriers.map((c) => ({
          unitId: c.profile.id,
          code: c.profile.code,
          name: `${c.profile.name} (🧪${getUnitCarriedIchorSamples(
            state,
            c.profile.id
          )})`,
          gapInches: c.gap2D,
          isSelf: false,
          isDown: true,
          blood: c.uState.markers.blood ?? 0,
          infection: c.uState.markers.infection ?? 0,
          blessing: c.uState.markers.blessing ?? 0,
          armourFlat: 0,
        })),
      });
    }

    // 4. Secure Samples ACTION
    {
      const used = isSpecialActionUsed("scenario_secure_samples");
      const touchingRearEdge = isUnitTouchingDzRearLongEdge(state, unitId);
      let enabled = true;
      let lockReason: string | null = null;
      if (!override) {
        if (actEnded) {
          enabled = false;
          lockReason = actEndedReason;
        } else if (used) {
          enabled = false;
          lockReason = "Secure Samples ACTION already taken this Activation.";
        } else if (slothfulCapReached) {
          enabled = false;
          lockReason = slothfulCapReason;
        } else if (selfSamples <= 0) {
          enabled = false;
          lockReason = "Carrying 0 Ichor Samples to secure.";
        } else if (!touchingRearEdge) {
          enabled = false;
          lockReason =
            "Touch the North or South rear board edge in a Deployment Zone to secure Samples.";
        }
      }
      out.push({
        actionId: "scenario_secure_samples",
        dispatchKind: "unit_special_action",
        name: "Secure Samples",
        shortLabel: "Secure Samples",
        dropdownLabel: `🧪 [ACTION] Secure Samples (${selfSamples}) • via From Below`,
        sourceLabel: "From Below",
        summary:
          "While touching the North or South rear long board edge in a Deployment Zone, remove carried Ichor Samples to score +1 VP each (no roll).",
        targetKind: "self",
        rangeInches: null,
        requiresLoS: false,
        requiresRoll: false,
        isRisky: false,
        baseDiceMod: 0,
        modifierBadges: ["Roll-Free", `+${selfSamples} VP`],
        usedThisActivation: used,
        enabled,
        lockReason,
        legalTargets: [],
      });
    }
  }

  // Scenario III: Relic Hunt — Claim Reliquary ACTION (Rulebook p. 81)
  if (isRelicHuntMatch(state)) {
    const used = isSpecialActionUsed("scenario_claim_reliquary");
    const unclaimedNear = findActiveReliquariesWithin1Inch(state, unitId, {
      unclaimedOnly: true,
    });
    const anyNear = findActiveReliquariesWithin1Inch(state, unitId, {
      unclaimedOnly: false,
    });
    const staffBonus = evaluateBlasphemousStaffRollBonus(
      profile,
      ruleset.catalog,
      "special_action"
    );
    const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, profile.id)
      ? -1
      : 0;
    const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
    const downPen = u.flags.includes("down") ? -1 : 0;
    const baseDiceMod = staffBonus.diceMod + hymnsPen + shellShockPen + downPen;
    const badges: string[] = [
      state.turn >= 4 ? "+2 VP (T4)" : "+1 VP (Max 4/Turn)",
    ];
    if (staffBonus.diceMod !== 0) badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    if (hymnsPen !== 0) badges.push("Unholy Hymns -1D");
    if (shellShockPen !== 0) badges.push("Shell-Shocked -1D");
    if (downPen !== 0) badges.push("Down -1D");

    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Claim Reliquary ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (unclaimedNear.length === 0) {
        enabled = false;
        lockReason =
          anyNear.length > 0
            ? `${anyNear[0].reliquary.label} has already been claimed this Turn.`
            : 'Move within 1" of an unclaimed Reliquary Marker to claim it.';
      }
    }
    out.push({
      actionId: "scenario_claim_reliquary",
      dispatchKind: "unit_special_action",
      name: "Claim Reliquary",
      shortLabel: "Claim Reliquary",
      dropdownLabel: "⛪ [ACTION] Claim Reliquary • via Relic Hunt",
      sourceLabel: "Relic Hunt",
      summary:
        'Take a Success Roll (7+) while within 1" of an unclaimed Reliquary Marker (+1 VP up to 4/Turn on T1–T3, +2 VP on T4).',
      targetKind: "friendly_other",
      rangeInches: RELIC_HUNT_CLAIM_RANGE_INCHES,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: false,
      baseDiceMod,
      modifierBadges: badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: unclaimedNear.map((entry) => ({
        unitId: entry.reliquary.id,
        code: `REL${entry.reliquary.number}`,
        name: entry.reliquary.label,
        gapInches: entry.gapInches,
        isSelf: false,
        isDown: false,
        blood: 0,
        infection: 0,
        blessing: 0,
        armourFlat: 0,
      })),
    });
  }

  // Helper: check turn-hijack eligibility (alive, !activated, not deferred while non-deferred allies remain)
  const isHijackEligible = (tpId: string): boolean => {
    const tp = findUnitProfileInState(state, tpId);
    const tu = state.units[tpId];
    if (!tp || !tu || isUnitNonBlocking(tu, ruleset.statusFlags)) return false;
    if (tu.flags.includes("activated")) return false;
    if (tu.flags.includes("deferred")) {
      const hasNonDef = state.rosters[tp.side].profiles.some((o) => {
        const ou = state.units[o.id];
        return (
          ou &&
          !isUnitNonBlocking(ou, ruleset.statusFlags) &&
          !ou.flags.includes("activated") &&
          !ou.flags.includes("deferred")
        );
      });
      if (hasNonDef) return false;
    }
    return true;
  };

  // M8B.2: New Antioch / Prussia `Hold Your Fire! ACTION` (Lieutenant & Hauptmann; excluded on Éire Lieutenant)
  if (unitHasHoldYourFireAction(profile, catalog)) {
    const used = isSpecialActionUsed("hold_your_fire");
    const visibleEnemies = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: null,
      requiresLoS: true,
    }).filter((c) => isHijackEligible(c.unitId));
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Hold Your Fire! ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (visibleEnemies.length === 0) {
        enabled = false;
        lockReason = "No visible unactivated enemy model eligible to Activate.";
      }
    }
    out.push({
      actionId: "hold_your_fire",
      dispatchKind: "unit_special_action",
      name: "Hold Your Fire!",
      shortLabel: "Hold Your Fire!",
      dropdownLabel: "🎯 [ACTION] Hold Your Fire! • via Lieutenant/Hauptmann",
      sourceLabel: "Hold Your Fire!",
      summary:
        "No Roll: pick 1 visible unactivated enemy; ends Activation immediately and forces opponent to Activate that model next.",
      targetKind: "enemy",
      rangeInches: null,
      requiresLoS: true,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: ["No Roll", "Ends Activation"],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: visibleEnemies,
    });
  }

  // M8B.2: Observer `Voice of God ACTION` (Mercenaries p. 10)
  if (unitHasVoiceOfGodAction(profile, catalog)) {
    const used = isSpecialActionUsed("voice_of_god");
    const allUnactivated = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "any",
      includeSelf: false,
      maxRangeInches: null,
      requiresLoS: false,
    }).filter((c) => isHijackEligible(c.unitId));
    const rc = computeCommonRollContext(0, ["Risky ACTION", "Board-wide"], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Voice of God ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (allUnactivated.length === 0) {
        enabled = false;
        lockReason = "No unactivated models remain on the battlefield.";
      }
    }
    out.push({
      actionId: "voice_of_god",
      dispatchKind: "unit_special_action",
      name: "Voice of God",
      shortLabel: "Voice of God",
      dropdownLabel: "👁 [RISKY] Voice of God • via Observer",
      sourceLabel: "Observer",
      summary:
        "Risky Roll: on 7+, pick ANY unactivated model (friend or foe, no LoS); ends Observer's Activation and chosen model Activates immediately.",
      targetKind: "any_other",
      rangeInches: null,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rc.diceMod,
      modifierBadges: rc.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: allUnactivated,
    });
  }

  // M8B.3b: Sin Eater `Devour the Guilty ACTION` & `Purge ACTION` (Mercenaries p. 14)
  if (unitHasDevourTheGuiltyAction(profile, catalog) || unitIsSinEater(profile, catalog)) {
    const stowed = findStowedUnitInCarrier(state, unitId);
    const devourUsed = isSpecialActionUsed("devour_the_guilty");
    const purgeUsed = isSpecialActionUsed("purge");

    // 1. Devour the Guilty ACTION (when stomach is empty)
    const rawDevourTargets = listSinEaterDevourTargets(
      state,
      ruleset,
      unitId,
      act?.appliedTriggers ?? []
    );
    const devourCandidates: SpecialActionTargetCandidate[] = rawDevourTargets.map((t) => {
      const tu = state.units[t.unitId];
      const tp = findUnitProfileInState(state, t.unitId);
      return {
        unitId: t.unitId,
        code: t.code,
        name: `${t.name}${t.isFriendly ? " (Ally +1D)" : " (Enemy · Risky)"}`,
        gapInches: t.gapInches,
        isSelf: false,
        isDown: Boolean(tu?.flags.includes("down")),
        blood: tu?.markers.blood ?? 0,
        infection: tu?.markers.infection ?? 0,
        blessing: tu?.markers.blessing ?? 0,
        armourFlat: tp?.stats?.armour ?? 0,
      };
    });
    const firstDevourIsFriendly = rawDevourTargets[0]?.isFriendly ?? false;
    const devourRc = computeCommonRollContext(
      firstDevourIsFriendly ? 1 : 0,
      [
        '≤1" • ≤40mm Base',
        firstDevourIsFriendly ? "Friendly (+1D Non-Risky)" : "Enemy (Risky)",
      ],
      true
    );
    let devourEnabled = true;
    let devourLock: string | null = null;
    if (!override) {
      if (actEnded) {
        devourEnabled = false;
        devourLock = actEndedReason;
      } else if (devourUsed) {
        devourEnabled = false;
        devourLock = "Devour the Guilty ACTION already taken this Activation.";
      } else if (stowed) {
        devourEnabled = false;
        devourLock = `Already holding [${stowed.profile.code}] (max 1 devoured model).`;
      } else if (devourCandidates.length === 0) {
        devourEnabled = false;
        devourLock = 'No eligible ≤40mm model within 1.0" (not purged this Activation).';
      }
    }
    out.push({
      actionId: "devour_the_guilty",
      dispatchKind: "unit_special_action",
      name: "Devour the Guilty ACTION",
      shortLabel: "Devour the Guilty",
      dropdownLabel: '🦷 [ACTION] Devour the Guilty (≤1" ≤40mm Friend/Foe) • via Sin Eater',
      sourceLabel: "Sin Eater",
      summary:
        'Pick 1 model ≤40mm within 1.0" (Enemy: Risky Roll; Friendly: +1D non-Risky). On 7+, stow it off-board (counts as Down for Initiative/Morale, grants REGENERATE 1, +1 Blood per Sin Eater Activation → instant OoA at 6).',
      targetKind: "any_other",
      rangeInches: 1.0,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: !firstDevourIsFriendly,
      baseDiceMod: devourRc.diceMod,
      modifierBadges: devourRc.badges,
      usedThisActivation: devourUsed,
      enabled: devourEnabled,
      lockReason: devourLock,
      legalTargets: devourCandidates,
    });

    // 2. Purge ACTION (when holding a devoured model)
    let purgeEnabled = true;
    let purgeLock: string | null = null;
    if (!override) {
      if (actEnded) {
        purgeEnabled = false;
        purgeLock = actEndedReason;
      } else if (purgeUsed) {
        purgeEnabled = false;
        purgeLock = "Purge ACTION already taken this Activation.";
      } else if (!stowed) {
        purgeEnabled = false;
        purgeLock = "No devoured model currently inside Sin Eater.";
      }
    }
    out.push({
      actionId: "purge",
      dispatchKind: "unit_special_action",
      name: "Purge ACTION",
      shortLabel: "Purge",
      dropdownLabel: stowed
        ? `🤮 [ACTION] Purge [${stowed.profile.code}] (Deploy Down ≤1" / Ledge Drop)`
        : '🤮 [ACTION] Purge (Deploy Devoured Model Down ≤1")',
      sourceLabel: "Sin Eater",
      summary:
        'Deploy the devoured model Down within 1.0" of the Sin Eater (may be within 1.0" of enemies and may be dropped off a ledge to trigger a Fall). Cannot re-Devour the same model this Activation.',
      targetKind: "self",
      rangeInches: 1.0,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: stowed
        ? [`Stowed: [${stowed.profile.code}]`, "Deploy Down ≤1\" (Fall OK)"]
        : ["Empty Stomach"],
      usedThisActivation: purgeUsed,
      enabled: purgeEnabled,
      lockReason: purgeLock,
      legalTargets: [
        {
          unitId,
          code: profile.code,
          name: stowed
            ? `Release [${stowed.profile.code}] (${stowed.uState.markers.blood ?? 0} Blood)`
            : profile.name,
          gapInches: 0,
          isSelf: true,
          isDown: u.flags.includes("down"),
          blood: u.markers.blood ?? 0,
          infection: u.markers.infection ?? 0,
          blessing: u.markers.blessing ?? 0,
          armourFlat: 0,
        },
      ],
    });
  }

  // M8B.2: Dirge of the Lost Hegemon `Command Bereaved ACTION` (Black Grail p. 17)
  if (unitHasCommandBereavedAction(state, catalog, profile)) {
    const used = isSpecialActionUsed("command_bereaved");
    const turnFlag = `bereaved_commanded_turn_${state.turn}`;
    const oppSide = profile.side === "south" ? "north" : "south";
    const totalEnemyInfection = state.rosters[oppSide].profiles.reduce((sum, ep) => {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return sum;
      return sum + Math.max(0, Math.round(eu.markers.infection ?? 0));
    }, 0);
    const bereavedCandidates = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: false,
      maxRangeInches: 18.0,
      requiresLoS: false,
    }).filter((c) => {
      const bp = findUnitProfileInState(state, c.unitId);
      const bu = state.units[c.unitId];
      return Boolean(
        bp &&
          bu &&
          unitIsBereaved(bp, catalog) &&
          !bu.flags.includes(turnFlag)
      );
    });
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Command Bereaved ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (totalEnemyInfection <= 0) {
        enabled = false;
        lockReason = "Requires at least 1 enemy INFECTION MARKER on the battlefield.";
      } else if (bereavedCandidates.length === 0) {
        enabled = false;
        lockReason = 'No uncommanded friendly Bereaved within 18".';
      }
    }
    out.push({
      actionId: "command_bereaved",
      dispatchKind: "unit_special_action",
      name: "Command Bereaved",
      shortLabel: "Command Bereaved",
      dropdownLabel: "☣ [ACTION] Command Bereaved • via Hegemon's Will",
      sourceLabel: "Hegemon's Will",
      summary:
        'Remove N enemy INFECTION MARKERS to issue 1 out-of-activation Command (Move/Charge/Shoot/Fight) to each of up to N Bereaved within 18" (max 1/Turn each).',
      targetKind: "friendly_other",
      rangeInches: 18,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: [`${totalEnemyInfection} Enemy Infect`, `${bereavedCandidates.length} Bereaved ≤18"`],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: bereavedCandidates,
    });
  }

  // M8B.2: Patron Skill `Silvered Tongue` — `Ruinous Gospel ACTION` (Rulebook p. 45)
  if (unitHasRuinousGospelAction(profile, catalog)) {
    const used = isSpecialActionUsed("ruinous_gospel");
    const adjacentEnemies = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "enemy",
      includeSelf: false,
      maxRangeInches: 1.0,
      requiresLoS: false,
    });
    const rc = computeCommonRollContext(0, ["Success Roll (Non-Risky)", 'Enemy ≤1"'], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Ruinous Gospel ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (adjacentEnemies.length === 0) {
        enabled = false;
        lockReason = 'No enemy model within ≤1".';
      }
    }
    out.push({
      actionId: "ruinous_gospel",
      dispatchKind: "unit_special_action",
      name: "Ruinous Gospel",
      shortLabel: "Ruinous Gospel",
      dropdownLabel: "🗣 [ACTION] Ruinous Gospel • via Silvered Tongue",
      sourceLabel: "Silvered Tongue",
      summary:
        'Success Roll (not Risky): on 7+, force 1 enemy within 1" to make 1 single Melee Attack against itself (no −DICE marker spend on enemy roll).',
      targetKind: "enemy",
      rangeInches: 1,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: false,
      baseDiceMod: rc.diceMod,
      modifierBadges: rc.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: adjacentEnemies,
    });
  }

  // M8B.2: Court Envy `Pyrite Mirror Pavise` — `Mocking Reflection ACTION` (Court p. 31)
  if (!opts?.skipMockingReflection && unitHasPyriteMirrorPavise(profile, catalog)) {
    const used = isSpecialActionUsed("mocking_reflection");
    const copyable = listMockingReflectionCopyableActions(state, ruleset, unitId);
    const enemyTargetsMap = new Map<string, SpecialActionTargetCandidate>();
    for (const item of copyable) {
      if (enemyTargetsMap.has(item.sourceEnemyId)) continue;
      const ep = findUnitProfileInState(state, item.sourceEnemyId);
      const eu = state.units[item.sourceEnemyId];
      if (!ep || !eu) continue;
      enemyTargetsMap.set(item.sourceEnemyId, {
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        gapInches: measureUnitGap3D(profile, u, ep, eu),
        isSelf: false,
        isDown: eu.flags.includes("down"),
        blood: eu.markers.blood ?? 0,
        infection: eu.markers.infection ?? 0,
        blessing: eu.markers.blessing ?? 0,
        armourFlat: 0,
      });
    }
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Mocking Reflection ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (copyable.length === 0) {
        enabled = false;
        lockReason =
          'No enemy within ≤1" has a copyable Warband Entry, Goetic Power, or Skill ACTION (Battlekit excluded).';
      }
    }
    out.push({
      actionId: "mocking_reflection",
      dispatchKind: "unit_special_action",
      name: "Mocking Reflection",
      shortLabel: "Mocking Reflection",
      dropdownLabel: "🪞 [ACTION] Mocking Reflection • via Pyrite Mirror Pavise",
      sourceLabel: "Pyrite Mirror Pavise",
      summary:
        'Copy & immediately execute 1 Warband Entry, Goetic Power, or Skill ACTION (not Battlekit) from an enemy within 1".',
      targetKind: "enemy",
      rangeInches: 1,
      requiresLoS: false,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: [`${copyable.length} Copyable Action(s)`],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: Array.from(enemyTargetsMap.values()),
    });
  }

  // M8B.2: Heretic Priest / Heretic Captain `Puppet Master ACTION` (Heretic Legions p. 8; excluded on Avarice Priest)
  if (unitHasPuppetMasterAction(profile, catalog)) {
    const used = isSpecialActionUsed("puppet_master");
    const visibleModels = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "any",
      includeSelf: false,
      maxRangeInches: 12.0,
      requiresLoS: true,
    }).filter((c) => !c.isDown);
    const rc = computeCommonRollContext(0, ["Risky ACTION", '12" LoS • D6"'], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Puppet Master ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (visibleModels.length === 0) {
        enabled = false;
        lockReason = 'No visible standing model (friend or foe) within 12".';
      }
    }
    out.push({
      actionId: "puppet_master",
      dispatchKind: "unit_special_action",
      name: "Puppet Master",
      shortLabel: "Puppet Master",
      dropdownLabel: "🎭 [RISKY] Puppet Master • via Heretic Priest",
      sourceLabel: "Puppet Master",
      summary:
        'Risky Roll: on 7+, force 1 visible standing model within 12" up to D6" in a straight line in any direction.',
      targetKind: "any_other",
      rangeInches: 12,
      requiresLoS: true,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rc.diceMod,
      modifierBadges: rc.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: visibleModels,
    });
  }

  // M8B.2: Trench Pilgrims `Martyrdom Device` — `Detonate ACTION` (Pilgrims p. 12 / PSA p. 34-35 / Companion)
  if (
    (unitHasMartyrdomDevice(profile, catalog) ||
      unitHasMartyrdomCompanion(profile, catalog)) &&
    !u.flags.includes("martyrdom_device_spent")
  ) {
    const used = isSpecialActionUsed("detonate");
    const hasMinenhelm = unitHasMinenhelm(profile, catalog);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Martyrdom Device already detonated.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      }
    }
    out.push({
      actionId: "detonate",
      dispatchKind: "unit_special_action",
      name: "Detonate",
      shortLabel: hasMinenhelm ? "Detonate (Minenhelm)" : "Detonate",
      dropdownLabel: hasMinenhelm
        ? "💣 [ACTION] Detonate (Minenhelm) • via Martyrdom Device"
        : "💣 [ACTION] Detonate • via Martyrdom Device",
      sourceLabel: hasMinenhelm ? "Martyrdom Device + Minenhelm" : "Martyrdom Device",
      summary: hasMinenhelm
        ? 'Auto-hits all other visible models within 3" (SHRAPNEL, +2 InjD within 1"); bearer automatically taken OoA (Awaited exempt from Morale).'
        : 'Auto-hits all other visible models within 3" (SHRAPNEL, +1 InjD within 1"); bearer suffers 4D6 summed Injury Roll.',
      targetKind: "self",
      rangeInches: 3,
      requiresLoS: true,
      requiresRoll: false,
      isRisky: false,
      baseDiceMod: 0,
      modifierBadges: [
        '3" LoS SHRAPNEL',
        hasMinenhelm ? '+2 InjD ≤1" • Auto-OoA' : '+1 InjD ≤1" • 4D6 Self',
      ],
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [
        {
          unitId: profile.id,
          code: profile.code,
          name: profile.name,
          gapInches: 0,
          isSelf: true,
          isDown: u.flags.includes("down"),
          blood: u.markers.blood ?? 0,
          infection: u.markers.infection ?? 0,
          blessing: u.markers.blessing ?? 0,
          armourFlat: 0,
        },
      ],
    });
  }

  // M8B.2: `Writ of Absolution` — `Words of Absolution ACTION` (Rulebook p. 75)
  if (unitHasWritOfAbsolution(profile, catalog)) {
    const used = isSpecialActionUsed("words_of_absolution");
    const unitDeviceTargets = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 8.0,
      requiresLoS: false,
    }).filter((c) => {
      const tp = findUnitProfileInState(state, c.unitId);
      const tu = state.units[c.unitId];
      return Boolean(
        tp &&
          tu &&
          (unitHasMartyrdomDevice(tp, catalog) ||
            unitHasMartyrdomCompanion(tp, catalog)) &&
          !tu.flags.includes("martyrdom_device_spent")
      );
    });
    const markerTargets: SpecialActionTargetCandidate[] = [];
    for (const m of state.scenarioMarkers) {
      if (
        m.controlledBy !== profile.side ||
        !m.id.startsWith("martyrdom_marker_")
      ) {
        continue;
      }
      const dist2D = Math.hypot(m.x - u.x, m.y - u.y);
      const gap = Math.max(0, roundCoord(Math.hypot(dist2D, m.z - u.z)));
      if (gap <= 8.0 + 1e-4) {
        markerTargets.push({
          unitId: `marker:${m.id}`,
          code: "💣MKR",
          name: m.label,
          gapInches: gap,
          isSelf: false,
          isDown: false,
          blood: 0,
          infection: 0,
          blessing: 0,
          armourFlat: 0,
        });
      }
    }
    const allTargets = [...unitDeviceTargets, ...markerTargets].sort(
      (a, b) => a.gapInches - b.gapInches || a.code.localeCompare(b.code)
    );
    const rc = computeCommonRollContext(0, ["Success Roll", '8" Range'], true);
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Words of Absolution ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (allTargets.length === 0) {
        enabled = false;
        lockReason =
          'No friendly unspent Martyrdom Device or fallen Martyrdom Device Marker within 8".';
      }
    }
    out.push({
      actionId: "words_of_absolution",
      dispatchKind: "unit_special_action",
      name: "Words of Absolution",
      shortLabel: "Words of Absolution",
      dropdownLabel: "📜 [ACTION] Words of Absolution • via Writ of Absolution",
      sourceLabel: "Writ of Absolution",
      summary:
        'Success Roll (7+): immediately detonate 1 friendly unspent Martyrdom Device or fallen Martyrdom Device Marker within 8".',
      targetKind: "friendly",
      rangeInches: 8,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: false,
      baseDiceMod: rc.diceMod,
      modifierBadges: rc.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: allTargets,
    });
  }

  // M8B.2: War Prophet / Lazarist Prophet `Loudspeakers ACTION` (Trench Pilgrims p. 8 / PSA p. 22)
  if (unitHasLoudspeakersAction(profile, catalog)) {
    const used = isSpecialActionUsed("loudspeakers");
    const nearbyAllies = collectTargetCandidates({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      sideFilter: "friendly",
      includeSelf: true,
      maxRangeInches: 8.0,
      requiresLoS: false,
    }).filter((c) => !c.isDown);
    const rc = computeCommonRollContext(
      2,
      ["Loudspeakers +2D", "Risky ACTION", '8" Chorus'],
      true
    );
    let enabled = true;
    let lockReason: string | null = null;
    if (!override) {
      if (actEnded) {
        enabled = false;
        lockReason = actEndedReason;
      } else if (used) {
        enabled = false;
        lockReason = "Loudspeakers ACTION already taken this Activation.";
      } else if (slothfulCapReached) {
        enabled = false;
        lockReason = slothfulCapReason;
      } else if (nearbyAllies.length === 0) {
        enabled = false;
        lockReason = 'No standing friendly models within 8".';
      }
    }
    out.push({
      actionId: "loudspeakers",
      dispatchKind: "unit_special_action",
      name: "Loudspeakers",
      shortLabel: "Loudspeakers",
      dropdownLabel: "📢 [RISKY +2D] Loudspeakers • via War Prophet",
      sourceLabel: "Loudspeakers",
      summary:
        'Risky Roll (+2D): on 7+, friendly standing models within 8" may each make a 3" forced move toward their nearest visible enemy (may enter ≤1" counting as charging).',
      targetKind: "self",
      rangeInches: 8,
      requiresLoS: false,
      requiresRoll: true,
      isRisky: true,
      baseDiceMod: rc.diceMod,
      modifierBadges: rc.badges,
      usedThisActivation: used,
      enabled,
      lockReason,
      legalTargets: [
        {
          unitId: profile.id,
          code: profile.code,
          name: profile.name,
          gapInches: 0,
          isSelf: true,
          isDown: u.flags.includes("down"),
          blood: u.markers.blood ?? 0,
          infection: u.markers.infection ?? 0,
          blessing: u.markers.blessing ?? 0,
          armourFlat: 0,
        },
      ],
    });
  }

  // M8B.2 Global Activation Economy Gates for ★ Actions:
  // 1. Compulsory Start-of-Activation Charge (`Target of Wrath` / `Wrathful`) locks out ★ Actions until Charge is declared.
  // 2. `Wrathful Cherub Face` (`Cower Before The Lord`) forbids ALL Risky ★ Actions while ≤1" of the Shrine.
  if (!override) {
    const econ = act ? evaluateActivationEconomy(state, ruleset, unitId) : null;
    const cherubNow = findOpposingWrathfulCherubFaceBearer(state, ruleset, unitId);
    const hasCompulsoryCharge = Boolean(
      econ && econ.compulsoryChargeTargetIds.length > 0 && econ.compulsoryChargeReason
    );
    for (const item of out) {
      if (hasCompulsoryCharge && item.enabled) {
        item.enabled = false;
        item.lockReason = econ!.compulsoryChargeReason;
      } else if (
        cherubNow &&
        item.enabled &&
        item.requiresRoll &&
        (item.isRisky || Boolean(econ?.isRollForcedRisky))
      ) {
        item.enabled = false;
        item.lockReason = `Cower Before The Lord (≤1" [${cherubNow.code}] Wrathful Cherub Face): cannot take Risky ACTIONS while within 1".`;
      }
    }
  }

  return out;
}

/* ============================================================================
 * M8B.2: `Pyrite Mirror Pavise` (`Mocking Reflection ACTION`, Court p. 31)
 * Lists all copyable Warband Entry, Goetic Power, and Skill `ACTION`s from
 * enemies within 1.0", strictly EXCLUDING Battlekit-granted `ACTION`s.
 * ========================================================================== */

const MOCKING_REFLECTION_EXCLUDED_BATTLEKIT_ACTIONS = new Set<string>([
  "treat",
  "torture",
  "break_vessel",
  "detonate",
  "words_of_absolution",
  "mocking_reflection",
  "ilm_al_mizan",
  "othismos",
  "purifying_rite",
  "grind_to_dust",
  "holy_diesel_boost",
  "blood_frenzy",
  "scenario_take_sample",
  "scenario_trade_samples",
  "scenario_steal_samples",
  "scenario_secure_samples",
  "scenario_claim_reliquary",
]);

export interface MockingReflectionCopyableAction {
  copyKey: string;
  kind: "special_action" | "goetic_spell";
  actionId: string;
  label: string;
  sourceEnemyId: string;
  sourceEnemyCode: string;
  sinCost?: number;
}

export function listMockingReflectionCopyableActions(
  state: MatchState,
  ruleset: RulesetConstants,
  actorId: string
): MockingReflectionCopyableAction[] {
  const actor = findUnitProfileInState(state, actorId);
  const actorU = state.units[actorId];
  if (!actor || !actorU || isUnitNonBlocking(actorU, ruleset.statusFlags)) {
    return [];
  }
  const oppSide = actor.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  const results: MockingReflectionCopyableAction[] = [];
  const seenKeys = new Set<string>();

  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const gap = measureUnitGap3D(actor, actorU, enemy, eu);
    if (gap > meleeRange + 1e-4) continue;

    // 1. Entry & Skill Special ACTIONs (explicitly excluding Battlekit ACTIONs!)
    const enemySpecials = extractUnitSpecialActions(state, ruleset, enemy.id, {
      skipMockingReflection: true,
    });
    for (const sp of enemySpecials) {
      if (MOCKING_REFLECTION_EXCLUDED_BATTLEKIT_ACTIONS.has(sp.actionId)) {
        continue;
      }
      const key = `special:${sp.actionId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push({
        copyKey: key,
        kind: "special_action",
        actionId: sp.actionId,
        label: `${sp.name} (from [${enemy.code}])`,
        sourceEnemyId: enemy.id,
        sourceEnemyCode: enemy.code,
      });
    }

    // 2. Enemy Goetic Powers (`Cast Spell ACTION` spells)
    const enemySpells = listUnitKnownSpells(enemy, ruleset.catalog);
    for (const spell of enemySpells) {
      const key = `spell:${spell.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push({
        copyKey: key,
        kind: "goetic_spell",
        actionId: spell.id,
        label: `${spell.name} [Goetic, ${spell.costHint} Sin] (from [${enemy.code}])`,
        sourceEnemyId: enemy.id,
        sourceEnemyCode: enemy.code,
        sinCost: spell.costHint,
      });
    }
  }

  return results;
}

/**
 * Computes exact live Success / Crit / Risky-End / Injury odds for a selected special `ACTION`.
 */
export function previewUnitSpecialActionRoll(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  option: UnitSpecialActionOption;
  targetUnitId?: string | null;
  attackerBlessingSpent?: number;
  attackerBloodSpentByOpponent?: number;
  attackerInfectionSpentByOpponent?: number;
  manualActionDiceMod?: number;
}): SpecialActionRollPreview {
  const {
    state,
    ruleset,
    unitId,
    option,
    targetUnitId,
    attackerBlessingSpent = 0,
    attackerBloodSpentByOpponent = 0,
    attackerInfectionSpentByOpponent,
    manualActionDiceMod = 0,
  } = input;
  const profile = findUnitProfileInState(state, unitId);
  const u = state.units[unitId];
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;

  if (!option.requiresRoll || !profile || !u) {
    return {
      effectiveDiceMod: 0,
      requiresRoll: false,
      isRisky: false,
      autoPassByCharm: false,
      hitProb: 1,
      critProb: 0,
      riskyEndProb: 0,
      modifierBadges: [...option.modifierBadges],
      priceOfGreedInjury: null,
    };
  }

  // Re-evaluate target-sensitive bonus (e.g. Away Serpents +1D vs 50mm+ or Treat Holy Water)
  let baseDiceMod = option.baseDiceMod;
  let badges = [...option.modifierBadges];
  const targetP = targetUnitId
    ? findUnitProfileInState(state, targetUnitId)
    : undefined;
  const targetU = targetP ? state.units[targetP.id] : undefined;

  if (
    option.dispatchKind === "unit_special_action" &&
    option.actionId !== "hide" &&
    option.actionId !== "fade" &&
    option.actionId !== "price_of_greed" &&
    option.actionId !== "puppet_master" &&
    option.actionId !== "blood_frenzy" &&
    option.actionId !== "laying_on_of_hands" &&
    option.actionId !== "gift_of_the_sacrament" &&
    option.actionId !== "enforced_orthodoxy" &&
    option.actionId !== "day_of_his_wrath" &&
    option.actionId !== "purifying_rite" &&
    option.actionId !== "grind_to_dust" &&
    option.actionId !== "holy_diesel_boost" &&
    option.actionId !== "detonate" &&
    option.actionId !== "words_of_absolution" &&
    option.actionId !== "loudspeakers" &&
    option.actionId !== "divine_judgement" &&
    option.actionId !== "ammunition_sacrament" &&
    option.actionId !== "voice_of_god" &&
    option.actionId !== "devour_the_guilty" &&
    option.actionId !== "purge" &&
    option.actionId !== "tempt_fate" &&
    option.actionId !== "rend_the_world" &&
    option.actionId !== "command_bereaved" &&
    option.actionId !== "ruinous_gospel" &&
    option.actionId !== "mocking_reflection" &&
    option.actionId !== "ilm_al_mizan" &&
    option.actionId !== "school_of_medicine" &&
    option.actionId !== "scenario_take_sample" &&
    option.actionId !== "scenario_trade_samples" &&
    option.actionId !== "scenario_steal_samples" &&
    option.actionId !== "scenario_secure_samples" &&
    option.actionId !== "scenario_claim_reliquary" &&
    option.actionId !== "torture" &&
    option.actionId !== "trample" &&
    option.actionId !== "break_vessel" &&
    option.actionId !== "othismos" &&
    option.actionId !== "infanticide"
  ) {
    const bonus = evaluateNewAntiochSpecialActionRollBonus({
      state,
      ruleset,
      actorProfile: profile,
      actorState: u,
      actionId: option.actionId,
      targetProfile: targetP ?? null,
    });
    const staffBonus = evaluateBlasphemousStaffRollBonus(
      profile,
      ruleset.catalog,
      "special_action"
    );
    const hymnsPen = findOpposingUnholyHymnsBearer(state, ruleset, profile.id)
      ? -1
      : 0;
    const shellShockPen = u.flags.includes("shell_shocked") ? -1 : 0;
    const downPen = u.flags.includes("down") ? -1 : 0;
    baseDiceMod =
      bonus.diceMod +
      staffBonus.diceMod +
      hymnsPen +
      shellShockPen +
      downPen;
    badges = [...bonus.badges];
    if (staffBonus.diceMod !== 0) badges.push(`Blasphemous Staff +${staffBonus.diceMod}D`);
    if (hymnsPen !== 0) badges.push("Unholy Hymns -1D");
    if (shellShockPen !== 0) badges.push("Shell-Shocked -1D");
    if (downPen !== 0) badges.push("Down -1D");
  }

  if (
    option.actionId === "divine_judgement" &&
    targetP &&
    unitHasTemporalFugue(targetP, ruleset.catalog)
  ) {
    baseDiceMod -= 1;
    badges.push("Temporal Fugue -1D");
  }

  // Sin Eater `Devour the Guilty`: Enemy = Risky (0D base); Friendly = Non-Risky (+1D base)
  let effectiveIsRisky = option.isRisky;
  if (option.actionId === "devour_the_guilty" && targetP) {
    const isFriendlyTarget = targetP.side === profile.side;
    const optionWasFriendly = option.isRisky === false;
    if (isFriendlyTarget !== optionWasFriendly) {
      baseDiceMod += isFriendlyTarget ? 1 : -1;
      effectiveIsRisky = !isFriendlyTarget;
      badges = badges.filter(
        (b) => !/Friendly \(\+1D|Enemy \(Risky/i.test(b)
      );
      badges.push(
        isFriendlyTarget ? "Friendly (+1D Non-Risky)" : "Enemy (Risky)"
      );
    }
  }
  if (findOpposingLanxCiborumBearer(state, ruleset, unitId)) {
    effectiveIsRisky = true;
    if (!badges.some((b) => /Irresistible Delights/i.test(b))) {
      badges.push("Irresistible Delights (Risky)");
    }
  }

  const bless = Math.max(
    0,
    Math.min(u.markers.blessing ?? 0, Math.round(attackerBlessingSpent))
  );
  const pools = getOpponentSpendableSuccessRollPools({
    state,
    profile,
    uState: u,
    catalog: ruleset.catalog,
    isMeleeAttack: option.actionId === "grind_to_dust" || option.actionId === "trample",
  });
  const spent = resolveOpponentSuccessRollMarkerSpend({
    pools,
    requestedBlood: attackerBloodSpentByOpponent,
    requestedInfection: attackerInfectionSpentByOpponent,
  });
  const effectiveDiceMod =
    baseDiceMod +
    bless -
    spent.bloodSpent -
    spent.infectionSpent +
    Math.round(manualActionDiceMod);

  const autoPassByCharm = Boolean(act?.charmOfAcediaPending);
  const nonRiskyByPlutocracy = isActiveJointActivationNonRisky(state, unitId);
  const suppressRiskyEnd =
    unitHasSupremePontiffsCrucifix(profile, ruleset.catalog) ||
    nonRiskyByPlutocracy;

  const actOdds = computeActionOdds({
    rulesetDice: ruleset.dice,
    diceMod: effectiveDiceMod,
    autoSuccess: autoPassByCharm,
    isRisky: effectiveIsRisky && !suppressRiskyEnd,
  });

  let priceOfGreedInjury: SpecialActionRollPreview["priceOfGreedInjury"] = null;
  if (option.actionId === "price_of_greed" && targetP && targetU) {
    const armourSplit = resolveDefenderArmourSplit(state, ruleset, targetP);
    const armourFlat = Math.max(
      ruleset.dice.armourCap,
      armourSplit.totalArmourBeforeIgnore
    );
    const normalBonusDice = computePriceOfGreedInjuryDiceBonus(armourFlat, false);
    const critBonusDice = computePriceOfGreedInjuryDiceBonus(armourFlat, true);
    const bansheeBonus = findOpposingBarbedWireBanshee(
      state,
      ruleset,
      targetP,
      targetU
    )
      ? 1
      : 0;
    const tFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, targetP);
    const tKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      tFid,
      targetP
    );
    const tTokens = collectUnitTraitTokens(
      targetP,
      ruleset.catalog,
      tFid ?? undefined
    );
    const commonInj = {
      rulesetDice: ruleset.dice,
      keepCount: 2 as const,
      netFlatMod: armourFlat,
      targetIsAlreadyDown: targetU.flags.includes("down"),
      targetIsGolem: tKws.has("GOLEM"),
      targetHasUnspentTough:
        tKws.has("TOUGH") && !targetU.flags.includes("tough_spent"),
      targetHasStandfast: unitHasStandfastArmour(tTokens),
      targetInSoporificSmog: false,
      naamahriteMinorAsNoEffect: false,
      oracleBeastCloakUsed: false,
    };
    const normInj = computeInjuryOdds({
      ...commonInj,
      injuryDiceMod: normalBonusDice + bansheeBonus,
    });
    const critInj = computeInjuryOdds({
      ...commonInj,
      injuryDiceMod: critBonusDice + bansheeBonus,
    });
    priceOfGreedInjury = {
      targetCode: targetP.code,
      armourFlat,
      normalBonusDice,
      critBonusDice,
      minorHitProb:
        actOdds.normalHitProb * normInj.minorHitProb +
        actOdds.critProb * critInj.minorHitProb,
      downProb:
        actOdds.normalHitProb * normInj.downProb +
        actOdds.critProb * critInj.downProb,
      outOfActionProb:
        actOdds.normalHitProb * normInj.outOfActionProb +
        actOdds.critProb * critInj.outOfActionProb,
    };
  }

  return {
    effectiveDiceMod,
    requiresRoll: true,
    isRisky: effectiveIsRisky && !nonRiskyByPlutocracy,
    autoPassByCharm,
    hitProb: actOdds.hitProb,
    critProb: actOdds.critProb,
    riskyEndProb: actOdds.riskyEndActivationProb,
    modifierBadges: badges,
    priceOfGreedInjury,
  };
}

export interface RendTheWorldTouchedModel {
  unitId: string;
  code: string;
  name: string;
  side: "south" | "north";
  isSelf: boolean;
  isFriendly: boolean;
  distAlongLineInches: number;
}

export interface RendTheWorldLineEvaluation {
  ok: boolean;
  reason: string | null;
  origin: { x: number; y: number; z: number };
  endPoint: { x: number; y: number; z: number };
  lengthInches: number;
  touchedModels: RendTheWorldTouchedModel[];
}

/**
 * `Spear of Apollyon` (`Rend the World ACTION`, Wrath p. 38):
 * Traces a `1mm` (`~0.04"` -> `0.02"` half-width) straight line up to `12.0"` long
 * from `actorId` to `targetPoint` (which must be in 2.5D Line of Sight of `actorId`)
 * and collects every live on-board model (`friend or foe`, ALWAYS including the wielder)
 * whose base footprint intersects the line.
 */
export function evaluateRendTheWorldLine(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  actorId: string;
  targetPoint: { x: number; y: number; z?: number };
}): RendTheWorldLineEvaluation {
  const { state, ruleset, actorId, targetPoint } = input;
  const actorProf = findUnitProfileInState(state, actorId);
  const actorU = state.units[actorId];
  const empty = (reason: string): RendTheWorldLineEvaluation => ({
    ok: false,
    reason,
    origin: { x: actorU?.x ?? 0, y: actorU?.y ?? 0, z: actorU?.z ?? 0 },
    endPoint: {
      x: roundCoord(targetPoint.x),
      y: roundCoord(targetPoint.y),
      z: roundCoord(targetPoint.z ?? actorU?.z ?? 0),
    },
    lengthInches: 0,
    touchedModels: [],
  });

  if (!actorProf || !actorU || isUnitNonBlocking(actorU, ruleset.statusFlags)) {
    return empty("Wielder is not live on the battlefield.");
  }

  const endPt = {
    x: roundCoord(targetPoint.x),
    y: roundCoord(targetPoint.y),
    z: roundCoord(targetPoint.z ?? actorU.z),
  };
  if (
    endPt.x < 0 ||
    endPt.x > state.board.width ||
    endPt.y < 0 ||
    endPt.y > state.board.height
  ) {
    return empty("Target point lies outside the battlefield.");
  }

  const actorRad = Math.max(
    getBaseRadiiInches(actorProf.base).rx,
    getBaseRadiiInches(actorProf.base).ry
  );
  const dx = endPt.x - actorU.x;
  const dy = endPt.y - actorU.y;
  const dz = endPt.z - actorU.z;
  const centerDist2D = Math.hypot(dx, dy);
  const edgeDist2D = Math.max(0, centerDist2D - actorRad);
  const dist3D = Math.hypot(edgeDist2D, dz);
  if (dist3D > 12.0 + 0.05) {
    return empty(`Target point is ${dist3D.toFixed(2)}" away (max 12.0").`);
  }

  const losTerrain = computeUnitToPointLoS25D({
    observerProfile: actorProf,
    observerState: actorU,
    targetPoint: { x: endPt.x, y: endPt.y, z: endPt.z },
    terrain: state.terrain,
    statusFlags: ruleset.statusFlags,
    infiniteHeightTags: ruleset.los?.infiniteHeightTags,
  });
  if (losTerrain.status === "BLOCKED") {
    return empty("Target point is not in 2.5D Line of Sight of the wielder.");
  }

  // 1mm wide line -> 0.5mm (~0.02") half-width
  const HALF_LINE_WIDTH_INCHES = 0.02;
  const segLen2 = dx * dx + dy * dy;

  const touched: RendTheWorldTouchedModel[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      if (p.id === actorId) {
        touched.push({
          unitId: p.id,
          code: p.code,
          name: p.name,
          side: p.side,
          isSelf: true,
          isFriendly: true,
          distAlongLineInches: 0,
        });
        continue;
      }
      const t =
        segLen2 > 1e-8
          ? Math.max(
              0,
              Math.min(1, ((u.x - actorU.x) * dx + (u.y - actorU.y) * dy) / segLen2)
            )
          : 0;
      const closestX = actorU.x + dx * t;
      const closestY = actorU.y + dy * t;
      const distToCenter = Math.hypot(u.x - closestX, u.y - closestY);
      const uRad = Math.max(
        getBaseRadiiInches(p.base).rx,
        getBaseRadiiInches(p.base).ry
      );
      if (distToCenter <= uRad + HALF_LINE_WIDTH_INCHES + 1e-4) {
        touched.push({
          unitId: p.id,
          code: p.code,
          name: p.name,
          side: p.side,
          isSelf: false,
          isFriendly: p.side === actorProf.side,
          distAlongLineInches: roundCoord(t * centerDist2D),
        });
      }
    }
  }

  touched.sort(
    (a, b) =>
      Number(b.isSelf) - Number(a.isSelf) ||
      a.distAlongLineInches - b.distAlongLineInches ||
      a.unitId.localeCompare(b.unitId)
  );

  return {
    ok: true,
    reason: null,
    origin: { x: actorU.x, y: actorU.y, z: actorU.z },
    endPoint: endPt,
    lengthInches: roundCoord(centerDist2D),
    touchedModels: touched,
  };
}

/**
 * Computes the optimal default `Rend the World` die pairing:
 * - Strictly assigns the LOWEST rolled die to the attacking wielder (`>= 1` die mandatory on self).
 * - Assigns the HIGHEST remaining dice to enemy models touched by the line.
 * - Assigns any leftover lowest dice to other friendly models only if more dice remain than enemies.
 */
export function buildOptimalRendTheWorldPairings(
  actorId: string,
  touchedModels: readonly RendTheWorldTouchedModel[],
  rolledDice: readonly number[]
): Array<{ unitId: string; dieIndex: number; dieValue: number }> {
  const pairCount = Math.min(rolledDice.length, touchedModels.length);
  if (pairCount <= 0) return [];

  const indexedDice = rolledDice
    .map((val, idx) => ({ dieIndex: idx, dieValue: val }))
    .sort((a, b) => a.dieValue - b.dieValue || a.dieIndex - b.dieIndex);

  const selfModel = touchedModels.find((m) => m.unitId === actorId);
  const enemies = touchedModels.filter((m) => !m.isFriendly);
  const allies = touchedModels.filter((m) => m.isFriendly && m.unitId !== actorId);

  const out: Array<{ unitId: string; dieIndex: number; dieValue: number }> = [];
  const usedDice = new Set<number>();

  // 1. Mandatory >= 1 die on the attacking wielder (lowest die!)
  if (selfModel) {
    const low = indexedDice[0]!;
    out.push({
      unitId: selfModel.unitId,
      dieIndex: low.dieIndex,
      dieValue: low.dieValue,
    });
    usedDice.add(low.dieIndex);
  }

  // 2. Highest remaining dice -> enemy models
  const remainingHighFirst = [...indexedDice]
    .filter((d) => !usedDice.has(d.dieIndex))
    .sort((a, b) => b.dieValue - a.dieValue || a.dieIndex - b.dieIndex);

  let enemyIdx = 0;
  for (const d of remainingHighFirst) {
    if (out.length >= pairCount || enemyIdx >= enemies.length) break;
    out.push({
      unitId: enemies[enemyIdx]!.unitId,
      dieIndex: d.dieIndex,
      dieValue: d.dieValue,
    });
    usedDice.add(d.dieIndex);
    enemyIdx += 1;
  }

  // 3. Any remaining lowest dice -> friendly allies touched by the line
  const remainingLowFirst = indexedDice.filter((d) => !usedDice.has(d.dieIndex));
  let allyIdx = 0;
  for (const d of remainingLowFirst) {
    if (out.length >= pairCount || allyIdx >= allies.length) break;
    out.push({
      unitId: allies[allyIdx]!.unitId,
      dieIndex: d.dieIndex,
      dieValue: d.dieValue,
    });
    usedDice.add(d.dieIndex);
    allyIdx += 1;
  }

  return out;
}
