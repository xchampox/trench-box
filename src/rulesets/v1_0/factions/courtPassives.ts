import type {
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  resolveCanonicalEquipmentId,
  resolveCatalogEquipment,
  resolveCatalogModel,
} from "../index";
import {
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  detectFactionDeadlySin,
  isDesecratedSaintProfile,
  isUnitEquipmentDisabled,
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveCravenVassalagePledge,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
  unitHasCravenVassalage,
} from "../loadoutRules";
import {
  findNearbyMusicalInstrumentCarrier,
  isUnitAliveOnBoard,
  isWithinBaseEdgeInches,
  measureBaseEdgeDistanceInches,
  unitHasMusicalInstrumentPassive,
  type SubfactionGrantedUnitAbility,
} from "../passiveModifiers";

/* ============================================================================
 * The Court of the Seven-Headed Serpent — Unified Book-Matched Leaf Module
 * Covers Base Court + all Seven Deadly Sins (Sloth, Pride, Wrath, Greed,
 * Lust, Envy, Gluttony). One-way leaf imports ONLY.
 * ========================================================================== */

// Backward-compatible re-exports for cross-faction helpers relocated to passiveModifiers.ts
export {
  findNearbyMusicalInstrumentCarrier,
  isUnitAliveOnBoard,
  isWithinBaseEdgeInches,
  measureBaseEdgeDistanceInches,
  unitHasMusicalInstrumentPassive,
};

/* ============================================================================
 * Shared Court Helpers & Co-Located Allowlists
 * ========================================================================== */

/** Backward-compatible subset covering Greed, Lust, Envy & Gluttony scripted IDs. */
export const COURT_OTHER_SINS_SCRIPTED_IDS: readonly string[] = [
  "ab_amasswealth",
  "ab_demonicaura_greed",
  "rl_avaritianaudit",
  "ab_greedy",
  "eq_40boreringgun",
  "eq_queensbones",
  "ab_lustful",
  "ab_penetratinggaze",
  "ab_demonicaura_lust",
  "eq_spoilsoflust",
  "ab_enviousfury",
  "rl_potestasnegata",
  "rl_conspicuousconsumption",
  "eq_tawdryfinery",
  "eq_pyritemirrorpavise",
  "ab_mockingreflection",
  "ab_mockingreflectionaction",
  "up_meatshield",
  "ab_meatshield",
  "up_goetic_envy_meatshield",
  "rl_omniadevoranda",
  "rl_overindulgence",
  "rl_starvingmassesindolentelites",
  "ab_gluttonous",
  "up_bellyofthebeast",
  "up_goetic_bellyofthebeast",
  "up_goetic_gluttony_bellyofthebeast",
  "up_eateroftheflesh",
  "up_goetic_eateroftheflesh",
  "up_goetic_gluttony_eateroftheflesh",
  "eq_jawedbascinet",
  "eq_meatycleaver",
  // M8B.3a: Greed, Lust, Envy & Gluttony Goetic Spells + Horn of Luxuria + Brand of Moloch + Craven Vassalage
  "up_exquisitepain",
  "up_goetic_exquisitepain",
  "up_goetic_lust_exquisitepain",
  "up_covetedposition",
  "up_goetic_covetedposition",
  "up_goetic_envy_covetedposition",
  "up_whatisyoursismine",
  "up_goetic_whatisyoursismine",
  "up_goetic_envy_whatisyoursismine",
  "up_greedyhearts",
  "up_goetic_greedyhearts",
  "up_goetic_greed_greedyhearts",
  "up_foolsreward",
  "up_goetic_foolsreward",
  "up_goetic_greed_foolsreward",
  "up_calloftheflesh",
  "up_goetic_calloftheflesh",
  "up_goetic_lust_calloftheflesh",
  "up_uncaringgluttony",
  "up_goetic_uncaringgluttony",
  "up_goetic_gluttony_uncaringgluttony",
  "eq_hornofluxuria",
  "up_hornofluxuria",
  "ab_blackserenade",
  "ab_raptinpleasure",
  "eq_brandofmoloch",
  "ab_infanticideaction",
  "ab_infanticide",
  "eq_cravenvassalage",
  "up_cravenvassalage",
  "ab_agentofchange",
  "ab_asimulacrumofpower",
  // M8B.3b: Remaining Court Active Battlekit & Variant Gear Sweep (all Court Battlekit 100% live; only up_undocreation parked for M8C.1)
  "eq_floweroflytos",
  "ab_lotuseater",
  "eq_petalsofbloodroses",
  "ab_gloriousadvance",
  "eq_astrgaloi",
  "ab_temptfateaction",
  "ab_temptfate",
  "ab_asthetyrantmadeus",
  "eq_spearofapollyon",
  "ab_rendtheworldaction",
  "ab_rendtheworld",
  "eq_lanxciborumexquisitorum",
  "ab_irresistibledelights",
  "eq_herodichammer",
  "ab_beneathme",
  "ab_pressdown",
  "eq_lyingknife",
  "ab_mercurialblade",
  "eq_usurperssawwire",
  "ab_decoronateaction",
  "ab_decoronate",
  "ab_bitterlyunsatisfying",
];

/** Backward-compatible subset covering Greed, Lust, Envy & Gluttony campaign-only IDs. */
export const COURT_OTHER_SINS_CAMPAIGN_IDS: readonly string[] = [
  "eq_esausbargain",
  "rl_mammonitetradenetwork",
  "rl_theprinceofgreed",
  "rl_enviouseyes",
];

/** Complete Court of the Seven-Headed Serpent fully scripted in-match allowlist. */
export const COURT_SCRIPTED_IDS: readonly string[] = [
  // Base Court, Sloth, Pride & Wrath abilities
  "ab_annihilator",
  "ab_beaconofcorruption",
  "ab_bloodmagic",
  "ab_burninginferno",
  "ab_demonicaura_pride",
  "ab_demonicaura_sloth",
  "ab_demonicaura_wrath",
  "ab_disturbingpresence",
  "ab_exterminansomnium",
  "ab_gloriouslight",
  "ab_glorylost",
  "ab_goadedforth",
  "ab_hellfirespit",
  "ab_insectilestingers",
  "ab_lefthandpath",
  "ab_oppressivebrilliance",
  "ab_oraclebeastcloak",
  "ab_poisonstingers",
  "ab_poisonstingers_wrath",
  "ab_prideful",
  "ab_relentless",
  "ab_searingflames",
  "ab_seethingheat",
  "ab_slothful",
  "ab_soporificsmog",
  "ab_superior",
  "ab_taediumoperandi",
  "ab_totemic",
  "ab_witchknight",
  "ab_wrathful",
  "rl_exterminansomnium",
  "rl_goeticabilities",
  "rl_goeticspells",
  "rl_mortalsuffering",
  "rl_nonpavebo",
  "rl_perversionofgodslaws",
  "rl_proudstandard",
  "rl_sinmarkers",

  // Court Goetic powers & upgrades
  "up_goetic_burninginferno",
  "up_burninginferno",
  "up_rainingblood",
  "up_goetic_rainingblood",
  "up_dispassionategaze",
  "up_goetic_sloth_dispassionategaze",
  "up_goetic_sloth_charmofacedia",
  "up_charmofacedia",
  "up_goetic_charmofacedia",
  "up_goetic_sloth_entropysarrow",
  "up_entropysarrow",
  "up_goetic_greed_blackheart",
  "up_goetic_blackheart",
  "up_blackheart",
  "up_goetic_greed_bodyofgold",
  "up_goetic_bodyofgold",
  "up_bodyofgold",
  "up_goetic_wrath_blindrage",
  "up_goetic_blindrage",
  "up_blindrage",
  "up_goetic_pride_lightofsamael",
  "up_lightofsamael",
  "up_goetic_pride_prouddefiance",
  "up_goetic_prouddefiance",
  "up_prouddefiance",
  "up_goetic_pride_tooproudtofall",
  "up_tooproudtofall",
  "up_goetic_pride_woundedpride",
  "up_goetic_woundedpride",
  "up_woundedpride",
  "up_bloodmagic",
  "up_goetic_bloodmagic",
  "up_blessingoftheserpentmoon",
  "up_goetic_blessingoftheserpentmoon",
  "up_infernalchallenge",
  "up_goetic_infernalchallenge",
  "up_lefthandpath",
  "up_goetic_lefthandpath",
  "up_oraclebeastcloak",
  "up_goetic_oraclebeastcloak",
  "up_shadowwalker",
  "up_goetic_shadowwalker",
  "ab_shadowwalker",
  "up_shroudofbalak",
  "up_hellfirespit",
  "up_slavemaster",
  "ab_slavemaster",

  // Court Battlekit & Glory items
  "eq_iscariotsrope",
  "eq_pyritemirrorpavise",
  "ab_mockingreflection",
  "ab_mockingreflectionaction",
  "eq_ophidianrifle",
  "eq_desidianmatchlock",
  "eq_tortureinstrument",
  "eq_headtaker",
  "eq_ironmaidenflail",
  "eq_jawsofiron",
  "eq_ruinouspernach",
  "eq_naamahritescourge",
  "eq_bowoflethe",
  "eq_fiendboundgatlinggun",
  "eq_demonicauragrenade",
  "eq_cloakofthemorningstar",
  "eq_crownofhellfire",
  "eq_gloriouslight",
  "eq_locustgait",
  "eq_shroudofbalak",
  "eq_restrainingmuzzle",
  "eq_koraktorthegreattomeofhell",

  // Greed, Lust, Envy & Gluttony
  ...COURT_OTHER_SINS_SCRIPTED_IDS,
];

/** Court rules whose entire v1.1 effect is baked into profile stats, keywords, or roster slots. */
export const COURT_BAKED_IDS: readonly string[] = [
  "ab_goeticpower",
  "ab_goetics_sorcerer",
  "rl_silkbedofsloth",
];

/** Court campaign/exploration/roster-only bookkeeping rules requiring no in-match trigger. */
export const COURT_CAMPAIGN_IDS: readonly string[] = [
  "ab_chattel",
  "rl_goeticpowers",
  ...COURT_OTHER_SINS_CAMPAIGN_IDS,
];

export interface CourtModifierTerm {
  label: string;
  value: number;
}

export interface CourtStartTick {
  key: "beacon_of_corruption" | "totemic_sin" | "pride_superior";
  label: string;
  detail: string;
  unitId: string;
  markerId: "sin";
  delta: number;
}

export interface CourtEndTickTarget {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  negatesFire: boolean;
  negateReason: string | null;
}

export interface CourtEndTickGroup {
  key: "searing_flames" | "oppressive_brilliance";
  sourceLabel: string;
  targets: CourtEndTickTarget[];
}

export interface UnitDucatValuation {
  totalDucats: number;
  hasDucatCost: boolean;
}

export interface TargetWeregildStatus {
  totalDucats: number;
  hasDucatCost: boolean;
  baseThreshold: number;
  effectiveThreshold: number;
  halvedBySaint: { unitId: string; code: string; name: string; gapInches: number } | null;
  atOrAboveThreshold: boolean;
}

export interface CourtOtherSinsStartTick {
  key: "amass_wealth_blessing" | "spoils_of_lust_blood";
  label: string;
  detail: string;
  unitId: string;
  markerId: "blessing" | "blood";
  delta: number;
}

export interface CourtStartOfTurnTick {
  key: string;
  side: Side;
  unitId: string;
  markerId: "sin";
  delta: number;
  label: string;
  detail: string;
}

interface CourtTokenBag {
  ids: Set<string>;
  names: Set<string>;
}

interface NearestSideMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
}

interface NearestFriendlyMatch {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  gapInches: number;
}

function normId(raw: string): string {
  return raw.trim().toLowerCase();
}

function normName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function oppSideOf(side: Side): Side {
  return side === "south" ? "north" : "south";
}

function findUnitProfileById(state: MatchState, unitId: string): UnitProfile | undefined {
  const southProfile = state.rosters.south.profiles.find((profile) => profile.id === unitId);
  if (southProfile) {
    return southProfile;
  }
  return state.rosters.north.profiles.find((profile) => profile.id === unitId);
}

function baseDiameterMm(profile: UnitProfile): number {
  if (profile.base.kind === "round") {
    return profile.base.mm;
  }
  return Math.min(profile.base.widthMm, profile.base.lengthMm);
}

function collectCourtTokens(profile: UnitProfile, catalog?: RulesetCatalog): CourtTokenBag {
  const ids = new Set<string>();
  const names = new Set<string>();

  const pushToken = (id?: string, name?: string) => {
    if (id) {
      const lowered = normId(id);
      if (lowered) {
        ids.add(lowered);
        if (lowered.startsWith("up_goetic_")) {
          ids.add(
            lowered.replace(
              /^up_goetic_(?:(?:sloth|pride|lust|wrath|envy|gluttony|greed)_)?/,
              "up_"
            )
          );
          ids.add(lowered.replace(/^up_goetic_/, "up_"));
        }
        names.add(normName(lowered));
      }
    }
    if (name) {
      const normalized = normName(name);
      if (normalized) {
        names.add(normalized);
      }
    }
  };

  if (profile.modelId && catalog) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    if (catModel) {
      pushToken(catModel.id, catModel.name);
      for (const abilityId of catModel.abilityIds ?? []) {
        const isUnpurchasedPaidUpgrade =
          PAID_UNIT_UPGRADE_ID_SET.has(abilityId.toLowerCase()) &&
          !isUnitUpgradePurchased(profile, abilityId, catalog);
        if (isUnpurchasedPaidUpgrade) {
          continue;
        }
        pushToken(abilityId, catalog.abilities[abilityId]?.name);
      }
      for (const powerId of catModel.innatePowers ?? []) {
        const powerName = catalog.upgrades[powerId]?.name ?? catalog.abilities[powerId]?.name;
        pushToken(powerId, powerName);
      }
      for (const equipId of catModel.innateEquipment ?? []) {
        const canonicalId = resolveCanonicalEquipmentId(catalog, equipId) ?? equipId;
        pushToken(equipId, catalog.equipment[canonicalId]?.name);
        pushToken(canonicalId);
      }
    }
  }

  for (const keyword of profile.keywords ?? []) {
    pushToken(keyword, keyword);
  }
  for (const ability of profile.abilities ?? []) {
    pushToken(ability, ability);
  }
  for (const equip of profile.equipment ?? []) {
    const canonicalId = catalog ? resolveCanonicalEquipmentId(catalog, equip) ?? equip : equip;
    pushToken(equip, equip);
    if (canonicalId !== equip) {
      pushToken(canonicalId);
    }
  }

  const loadout = profile.loadout;
  if (loadout) {
    for (const equip of loadout.equipment ?? []) {
      const canonicalId = catalog
        ? resolveCanonicalEquipmentId(catalog, equip.id) ?? equip.id
        : equip.id;
      pushToken(equip.id, equip.name);
      if (canonicalId !== equip.id) {
        pushToken(canonicalId);
      }
      for (const abilityId of equip.abilityIds ?? []) {
        pushToken(abilityId, catalog?.abilities[abilityId]?.name);
      }
    }
    for (const ability of loadout.abilities ?? []) {
      pushToken(ability.id, ability.name);
    }
    for (const upgrade of loadout.upgrades ?? []) {
      pushToken(upgrade.id, upgrade.name);
    }
    for (const keyword of loadout.keywords ?? []) {
      pushToken(keyword.id, keyword.name);
    }
  }

  return { ids, names };
}

export function hasUnitToken(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  ids: readonly string[],
  names: readonly string[]
): boolean {
  const bag = collectCourtTokens(profile, catalog);
  for (const id of ids) {
    if (bag.ids.has(id)) {
      return true;
    }
  }
  for (const name of names) {
    if (bag.names.has(name)) {
      return true;
    }
  }
  return false;
}

function hasRestrainingMuzzle(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasUnitToken(profile, catalog, ["eq_restrainingmuzzle"], ["restraining muzzle"]);
}

function hasSinYokeTrait(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile,
  sinFactionId: string,
  abilityId: string,
  abilityName: string
): boolean {
  if (hasRestrainingMuzzle(profile, catalog)) {
    return false;
  }
  if (hasUnitToken(profile, catalog, [abilityId], [abilityName])) {
    return true;
  }
  return (
    resolveBaseArchetypeModelId(catalog, profile) === "md_yokefiend" &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === sinFactionId
  );
}

function findNearestSideMatch(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  refProfile: UnitProfile,
  refState: UnitState,
  maxRangeInches: number,
  predicate: (candidate: UnitProfile, candidateState: UnitState) => boolean
): NearestSideMatch | null {
  let best: NearestSideMatch | null = null;

  for (const candidate of state.rosters[side].profiles) {
    const candidateState = state.units[candidate.id];
    if (!isUnitAliveOnBoard(candidateState, ruleset.statusFlags)) {
      continue;
    }
    if (!predicate(candidate, candidateState)) {
      continue;
    }

    const gapInches = measureBaseEdgeDistanceInches(
      refProfile,
      refState,
      candidate,
      candidateState
    );
    if (gapInches <= maxRangeInches + 1e-6 && (!best || gapInches < best.gapInches)) {
      best = {
        unitId: candidate.id,
        code: candidate.code,
        name: candidate.name,
        gapInches,
      };
    }
  }

  return best;
}

function findNearestFriendlyMatch(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  maxRadiusInches: number,
  predicate: (friend: UnitProfile, friendState: UnitState) => boolean
): NearestFriendlyMatch | null {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return null;
  }

  let best: NearestFriendlyMatch | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const friendState = state.units[friend.id];
    if (!isUnitAliveOnBoard(friendState, ruleset.statusFlags)) {
      continue;
    }
    if (!predicate(friend, friendState)) {
      continue;
    }

    const gapInches = measureBaseEdgeDistanceInches(profile, unitState, friend, friendState);
    if (gapInches <= maxRadiusInches + 1e-6 && (!best || gapInches < best.gapInches)) {
      best = {
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        side: friend.side,
        gapInches,
      };
    }
  }

  return best;
}

export function unitEffectiveNegatesFire(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): { negates: boolean; reason: string | null } {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );

  if (effectiveKeywords.has("NEGATE FIRE")) {
    return { negates: true, reason: "NEGATE FIRE" };
  }
  if (effectiveKeywords.has("DEMONIC")) {
    return { negates: true, reason: "DEMONIC" };
  }
  return { negates: false, reason: null };
}

/**
 * True if `unitId` already triggered `start_activation` in the current Turn
 * (prevents Proving Ground re-selection Sin farming).
 */
export function hasUnitTriggeredStartActivationThisTurn(
  state: MatchState,
  unitId: string
): boolean {
  const actionLog = state.actionLog ?? [];
  for (let i = actionLog.length - 1; i >= 0; i--) {
    const entry = actionLog[i];
    if (entry.type === "end_turn" || entry.type === "score_turn_objectives") {
      break;
    }
    if (entry.type === "start_activation" && entry.unitId === unitId) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * Base Court
 * Beacon of Corruption, Totemic, Annihilator, Crown of Hellfire, Headtaker,
 * Glory Lost, Goaded Forth, Relentless, Infernal Challenge, Locust Gait &
 * Hellfire Spit. (Headtaker, Glory Lost, Goaded Forth & Relentless IDs live
 * in COURT_SCRIPTED_IDS and execute in combatRules.ts / activationRules.ts.)
 * ========================================================================== */

export function unitHasBeaconOfCorruptionPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (resolveCravenVassalagePledge(profile, catalog) === "leviathan") {
    return true;
  }
  return hasUnitToken(profile, catalog, ["ab_beaconofcorruption"], ["beacon of corruption"]);
}

export function unitHasTotemicPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(profile, catalog, ["ab_totemic"], ["totemic"]);
}

export function unitHasCrownOfHellfirePassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_crownofhellfire", "ab_searingflames"],
    ["crown of hellfire", "searing flames"]
  );
}

export function unitHasAnnihilator(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && isDesecratedSaintProfile(catalog, profile)) {
    return true;
  }
  return hasUnitToken(profile, catalog, ["ab_annihilator"], ["annihilator"]);
}

export function unitHasInfernalChallenge(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["up_infernalchallenge", "up_goetic_infernalchallenge"],
    ["infernal challenge"]
  );
}

export function unitHasLocustGait(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    hasUnitToken(profile, catalog, ["eq_locustgait"], ["locust gait"]) ||
    unitHasCravenVassalage(profile, catalog)
  );
}

export function unitHasHellfireSpit(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return (
    resolveBaseArchetypeModelId(catalog, profile) === "md_pitlocust" &&
    isUnitUpgradePurchased(profile, "ab_hellfirespit", catalog)
  );
}

export function unitHasDisturbingPresence(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId ?? "") === "md_goeticwarlock") {
    return true;
  }
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_goeticwarlock") {
    return true;
  }
  return hasUnitToken(profile, catalog, ["ab_disturbingpresence"], ["disturbing presence"]);
}

/**
 * Disturbing Presence (Goetic Warlock, Mercenaries p. 13):
 * Opponents cannot remove BLOOD MARKERS from models they own while those models
 * are within `1"` base-edge of a live Goetic Warlock.
 */
export function findOpposingDisturbingPresenceWarlock(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearestSideMatch | null {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return null;
  }
  return findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    1.0,
    (opponent) => unitHasDisturbingPresence(opponent, ruleset.catalog)
  );
}

export function isJawsOfIronWeapon(sourceId: string): boolean {
  return normId(sourceId) === "eq_jawsofiron";
}

/**
 * Jaws of Iron (`Snap Shut`, Court p. 8): If a Ranged Attack made with Jaws of Iron
 * is a Success or Critical Success, the attacker adds `+1 DICE` to Melee Attacks
 * targeting that same model during the same Activation.
 */
export function unitHasJawsOfIronMeleeBonus(
  state: MatchState,
  attackerId: string,
  targetId: string
): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== attackerId || !act.shootUsed) {
    return false;
  }
  if (act.appliedTriggers.includes(`jaws_of_iron_hit:${targetId}`)) {
    return true;
  }
  const log = state.combatLog ?? [];
  for (const entry of log) {
    if (entry.turn !== state.turn || entry.attackerId !== attackerId || entry.kind !== "shoot") {
      continue;
    }
    if (
      (entry.actionOutcome === "SUCCESS" || entry.actionOutcome === "CRITICAL") &&
      /jaws of iron/i.test(entry.weaponOrSpellLabel) &&
      entry.targets.some((t) => t.unitId === targetId)
    ) {
      return true;
    }
  }
  return false;
}

export function is40BoreRingGunWeapon(sourceId: string): boolean {
  return normId(sourceId) === "eq_40boreringgun";
}

/**
 * 40-Bore Ring Gun (`Coin Song`, Greed p. 23): When making 2 Ranged Attacks
 * during a Shoot ACTION, place 1 BLESSING MARKER on the attacker if BOTH
 * Success Rolls were a Success or Critical Success.
 */
export function evaluateCoinSongBlessingGain(input: {
  state: MatchState;
  attackerId: string;
  sourceId: string;
  subAttackIndex: number;
  actionOutcome: string | undefined;
}): number {
  if (!is40BoreRingGunWeapon(input.sourceId) || input.subAttackIndex !== 2) {
    return 0;
  }
  if (input.actionOutcome !== "SUCCESS" && input.actionOutcome !== "CRITICAL") {
    return 0;
  }
  const act = input.state.activeActivation;
  if (act && act.unitId === input.attackerId) {
    if (act.appliedTriggers.includes("ringgun_shot1_hit")) {
      return 1;
    }
    if (act.appliedTriggers.includes("ringgun_shot1_miss")) {
      return 0;
    }
  }
  const log = input.state.combatLog ?? [];
  for (const entry of log) {
    if (
      entry.turn !== input.state.turn ||
      entry.attackerId !== input.attackerId ||
      entry.kind !== "shoot"
    ) {
      continue;
    }
    if (/40-bore ring/i.test(entry.weaponOrSpellLabel)) {
      if (
        (entry.subAttackIndex ?? 1) === 1 &&
        (entry.actionOutcome === "SUCCESS" || entry.actionOutcome === "CRITICAL")
      ) {
        return 1;
      }
      return 0;
    }
  }
  return 0;
}

export function isRuinousPernachWeapon(sourceId: string): boolean {
  return normId(sourceId) === "eq_ruinouspernach";
}

/**
 * Ruinous Pernach (`Crushed Plate`, Wrath p. 38): If the FIRST Melee Attack a
 * model makes during its Activation uses the Ruinous Pernach, subsequent Melee
 * Attacks it makes against the same target during that Activation gain ARMOUR PIERCING.
 */
export function unitHasRuinousPernachCrushedPlateActive(
  state: MatchState,
  attackerId: string,
  targetId: string,
  targetCode?: string
): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== attackerId || !act.fightUsed) {
    return false;
  }
  if (act.appliedTriggers.includes(`ruinous_pernach_target:${targetId}`)) {
    return true;
  }
  if (act.appliedTriggers.includes("first_melee_not_pernach")) {
    return false;
  }

  const realFightSlots = (act.fightWeaponsUsed ?? []).filter(
    (s) => s !== "torture" && !s.toLowerCase().startsWith("ab_trample")
  );
  if (realFightSlots.length === 0 || !realFightSlots[0].toLowerCase().startsWith("eq_ruinouspernach")) {
    return false;
  }

  const log = state.combatLog ?? [];
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.turn !== state.turn || entry.attackerId !== attackerId || entry.kind !== "fight") {
      continue;
    }
    if (/trample/i.test(entry.weaponOrSpellLabel)) {
      continue;
    }
    if (!/ruinous pernach/i.test(entry.weaponOrSpellLabel)) {
      return false;
    }
    if (entry.targets.some((t) => t.unitId === targetId)) {
      return true;
    }
    if (targetCode && entry.targetLabel.startsWith(`[${targetCode}]`)) {
      return true;
    }
    return false;
  }

  return false;
}

/* ============================================================================
 * Silk Bed of Sloth
 * (Soporific Smog, Taedium Operandi, Slothful & Sloth Goetic spells are
 * catalogued in COURT_SCRIPTED_IDS and run in combatRules / activationRules.)
 * ========================================================================== */

export function unitHasShroudOfBalakPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_shroudofbalak", "up_shroudofbalak"],
    ["shroud of balak"]
  );
}

/* ============================================================================
 * High Cathedra of Pride
 * ========================================================================== */

export function unitHasGloriousLight(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_gloriouslight", "ab_gloriouslight"],
    ["glorious light"]
  );
}

export function unitHasProudDefiance(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["up_prouddefiance", "up_goetic_prouddefiance", "up_goetic_pride_prouddefiance"],
    ["proud defiance"]
  );
}

export function unitHasWoundedPride(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["up_woundedpride", "up_goetic_woundedpride", "up_goetic_pride_woundedpride"],
    ["wounded pride"]
  );
}

/**
 * Wounded Pride (Pride p. 17): After an attack made by a model without the ELITE
 * Keyword causes any number of BLOOD MARKERS to be placed next to a model with
 * this Goetic Ability, place the same number of BLOOD MARKERS next to the attacker.
 */
export function evaluateWoundedPrideBloodReflection(input: {
  catalog?: RulesetCatalog;
  attackerId: string;
  attackerKws: ReadonlySet<string>;
  targetProfile: UnitProfile;
  isTrueAttack: boolean;
  bloodPlacedOnTarget: number;
}): number {
  if (!input.isTrueAttack || input.bloodPlacedOnTarget <= 0) {
    return 0;
  }
  if (input.targetProfile.id === input.attackerId) {
    return 0;
  }
  if (input.attackerKws.has("ELITE")) {
    return 0;
  }
  if (!unitHasWoundedPride(input.targetProfile, input.catalog)) {
    return 0;
  }
  return Math.max(0, Math.round(input.bloodPlacedOnTarget));
}

export function unitHasPrideful(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return hasSinYokeTrait(
    state,
    catalog,
    profile,
    COURT_SIN_FACTION_IDS.pride,
    "ab_prideful",
    "prideful"
  );
}

export function unitHasOppressiveBrilliance(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    hasUnitToken(
      profile,
      catalog,
      ["ab_oppressivebrilliance", "ab_demonicaura_pride"],
      ["oppressive brilliance"]
    )
  ) {
    return true;
  }
  return (
    isDesecratedSaintProfile(catalog, profile) &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.pride
  );
}

/**
 * High Cathedra of Pride `Burning Shame` (Court Compendium p. 17):
 * When a non-Mercenary model in a High Cathedra of Pride Warband makes a Retreat move,
 * the opposing player can place 1 BLESSING MARKER next to any live model in their Warband.
 */
export function evaluatePrideBurningShameOnRetreat(
  state: MatchState,
  ruleset: RulesetConstants,
  retreatingUnitId: string
): { recipientUnitId: string; recipientCode: string; note: string } | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === retreatingUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === retreatingUnitId);
  if (!profile) return null;
  const effFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  if (effFid !== COURT_SIN_FACTION_IDS.pride) return null;
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFid, profile);
  if (kws.has("MERCENARY")) return null;

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const maxBlessing =
    ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
  const candidates: Array<{
    unitId: string;
    code: string;
    rank: number;
    curBlessing: number;
  }> = [];
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!ou || !isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    const curBlessing = ou.markers.blessing ?? 0;
    if (curBlessing >= maxBlessing) continue;
    const oppFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, opp);
    const oppKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, oppFid, opp);
    const rank = oppKws.has("LEADER") ? 0 : oppKws.has("ELITE") ? 1 : 2;
    candidates.push({ unitId: opp.id, code: opp.code, rank, curBlessing });
  }
  candidates.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.curBlessing - b.curBlessing ||
      a.code.localeCompare(b.code)
  );
  const chosen = candidates[0];
  if (!chosen) return null;
  return {
    recipientUnitId: chosen.unitId,
    recipientCode: chosen.code,
    note: `Burning Shame (Pride Retreat): +1 Blessing → [${chosen.code}]`,
  };
}

/* ============================================================================
 * Iron Curule of Wrath
 * ========================================================================== */

export function unitIsWrathPitLocust(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (resolveBaseArchetypeModelId(catalog, profile) !== "md_pitlocust") {
    return false;
  }
  if (resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath) {
    return true;
  }
  return hasUnitToken(profile, catalog, ["ab_poisonstingers_wrath"], []);
}

export function unitHasSeethingHeat(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    hasUnitToken(
      profile,
      catalog,
      ["ab_seethingheat", "ab_demonicaura_wrath"],
      ["seething heat"]
    )
  ) {
    return true;
  }
  return (
    isDesecratedSaintProfile(catalog, profile) &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath
  );
}

/**
 * Mercenaries Compendium p. 5 & p. 13:
 * Standard `MERCENARY` models (e.g. non-promoted Sin Eater, Scripture Guardian) do NOT
 * inherit Court warband/variant rules. `Goetic Warlock` (`Goetic Magick`, p. 13) is the
 * explicit exception: in Court warbands it gains `Mortal Suffering` + `Perversion of
 * God's Law` (or the Court Variant's replacement rule for `Mortal Suffering`).
 */
export function isNonGoeticWarlockCourtMercenary(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, catalog, effFid, profile);
  if (!kws.has("MERCENARY")) {
    return false;
  }
  if (resolveBaseArchetypeModelId(catalog, profile) === "md_goeticwarlock") {
    return false;
  }
  return !hasUnitToken(profile, catalog, ["ab_goeticmagick"], ["goetic magick"]);
}

export function unitHasExterminansOmnium(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (isNonGoeticWarlockCourtMercenary(state, catalog, profile)) {
    return false;
  }
  if (resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath) {
    return true;
  }
  return hasUnitToken(
    profile,
    catalog,
    ["rl_exterminansomnium", "ab_exterminansomnium"],
    ["exterminans omnium"]
  );
}

export function findNearbySeethingHeatSaint(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  maxRadiusInches = 8.0
): NearestFriendlyMatch | null {
  return findNearestFriendlyMatch(
    state,
    ruleset,
    unitId,
    maxRadiusInches,
    (friend) => unitHasSeethingHeat(state, ruleset.catalog, friend)
  );
}

export function evaluateCourtMeleeAttackModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile
): CourtModifierTerm[] {
  const seethingSaint = findNearbySeethingHeatSaint(state, ruleset, attackerProfile.id);
  if (!seethingSaint) {
    return [];
  }
  return [{ label: `Seething Heat (≤8" [${seethingSaint.code}])`, value: 1 }];
}

/**
 * Exterminans Omnium (Wrath p. 37): +1 Sin (capped at 6 by caller) on a Wrath
 * DEMONIC attacker whenever a FIRE attack causes an enemy Injury Roll.
 */
export function evaluateExterminansOmniumSinGain(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerKws: ReadonlySet<string>;
  targetSide: Side;
  attackHasFire: boolean;
  madeInjuryRoll: boolean;
}): number {
  if (!input.madeInjuryRoll || !input.attackHasFire) {
    return 0;
  }
  if (input.targetSide === input.attackerProfile.side) {
    return 0;
  }
  if (!input.attackerKws.has("DEMONIC")) {
    return 0;
  }
  if (!unitHasExterminansOmnium(input.state, input.catalog, input.attackerProfile)) {
    return 0;
  }
  return 1;
}

/* ============================================================================
 * Golden Seat of Greed (computeUnitDucatValuation & Weregild)
 * ========================================================================== */

export function unitHasAmassWealth(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    hasUnitToken(
      profile,
      catalog,
      ["ab_amasswealth", "ab_demonicaura_greed"],
      ["amass wealth"]
    )
  ) {
    return true;
  }
  return (
    isDesecratedSaintProfile(catalog, profile) &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.greed
  );
}

export function unitHasAvaritianAudit(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (isNonGoeticWarlockCourtMercenary(state, catalog, profile)) {
    return false;
  }
  if (resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.greed) {
    return true;
  }
  return hasUnitToken(profile, catalog, ["rl_avaritianaudit"], ["avaritian audit"]);
}

export function unitHasGreedy(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return hasSinYokeTrait(
    state,
    catalog,
    profile,
    COURT_SIN_FACTION_IDS.greed,
    "ab_greedy",
    "greedy"
  );
}

export function unitHasQueensBones(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(profile, catalog, ["eq_queensbones"], ["queen s bones", "queens bones"]);
}

export function getBaseWeregildThreshold(turn: number): number {
  const clampedTurn = Math.max(1, Math.floor(turn || 1));
  if (clampedTurn === 1) {
    return 100;
  }
  if (clampedTurn === 2) {
    return 80;
  }
  if (clampedTurn === 3) {
    return 60;
  }
  return 40;
}

export function computeUnitDucatValuation(
  state: MatchState | null | undefined,
  ruleset: RulesetConstants,
  profile: UnitProfile
): UnitDucatValuation {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  let catalogDucats = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId: effectiveFactionId,
    profile,
  }).costDucats;

  if (!profile.loadout?.equipment?.length && profile.equipment?.length) {
    for (const rawEquip of profile.equipment) {
      const catEquip = resolveCatalogEquipment(ruleset.catalog, rawEquip);
      if (
        catEquip &&
        catEquip.currency !== "glory" &&
        typeof catEquip.cost === "number" &&
        catEquip.cost > 0
      ) {
        catalogDucats += Math.round(catEquip.cost);
      }
    }
  }

  const explicitRaw = profile.stats?.costDucats ?? profile.ducats;
  const explicitDucats =
    typeof explicitRaw === "number" && Number.isFinite(explicitRaw)
      ? Math.max(0, Math.round(explicitRaw))
      : 0;
  const totalDucats = Math.max(catalogDucats, explicitDucats);
  return { totalDucats, hasDucatCost: totalDucats > 0 };
}

export function findAmassWealthHalvingSaint(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): NearestSideMatch | null {
  return findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(targetProfile.side),
    targetProfile,
    targetState,
    8.0,
    (opponent) => unitHasAmassWealth(state, ruleset.catalog, opponent)
  );
}

export function evaluateTargetWeregildStatus(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): TargetWeregildStatus {
  const valuation = computeUnitDucatValuation(state, ruleset, targetProfile);
  const baseThreshold = getBaseWeregildThreshold(state.turn);
  const halvedBySaint = findAmassWealthHalvingSaint(state, ruleset, targetProfile, targetState);
  const effectiveThreshold = halvedBySaint ? Math.floor(baseThreshold / 2) : baseThreshold;

  return {
    totalDucats: valuation.totalDucats,
    hasDucatCost: valuation.hasDucatCost,
    baseThreshold,
    effectiveThreshold,
    halvedBySaint,
    atOrAboveThreshold: valuation.hasDucatCost && valuation.totalDucats >= effectiveThreshold,
  };
}

export function isAvaritianAuditActiveForAttacker(
  state: MatchState,
  catalog: RulesetCatalog,
  attackerProfile: UnitProfile,
  attackerKws: ReadonlySet<string>,
  actionMode: string
): boolean {
  if (actionMode === "free_strike" || actionMode === "torture") {
    return false;
  }
  if (state.activeActivation && state.activeActivation.unitId !== attackerProfile.id) {
    return false;
  }
  return attackerKws.has("DEMONIC") && unitHasAvaritianAudit(state, catalog, attackerProfile);
}

/* ============================================================================
 * Flesh Divan of Lust
 * ========================================================================== */

export function unitHasLustful(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return hasSinYokeTrait(
    state,
    catalog,
    profile,
    COURT_SIN_FACTION_IDS.lust,
    "ab_lustful",
    "lustful"
  );
}

export function unitHasPenetratingGaze(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    hasUnitToken(
      profile,
      catalog,
      ["ab_penetratinggaze", "ab_demonicaura_lust"],
      ["penetrating gaze"]
    )
  ) {
    return true;
  }
  return (
    isDesecratedSaintProfile(catalog, profile) &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.lust
  );
}

export function unitHasSpoilsOfLust(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(profile, catalog, ["eq_spoilsoflust"], ["spoils of lust"]);
}

export function warbandHasVetitiVoluptas(
  state: MatchState,
  catalog: RulesetCatalog,
  side: Side,
  caster?: UnitProfile
): boolean {
  const isLustUnit = (profile: UnitProfile): boolean =>
    detectFactionDeadlySin(resolveUnitEffectiveFactionId(state, catalog, profile)) === "lust" ||
    hasUnitToken(profile, catalog, ["rl_vetitivoluptas"], ["vetiti voluptas"]);

  if (caster && isLustUnit(caster)) {
    return true;
  }
  if (detectFactionDeadlySin(state.rosters[side].faction) === "lust") {
    return true;
  }
  return state.rosters[side].profiles.some(isLustUnit);
}

export function findOpposingPenetratingGazeSaint(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): NearestSideMatch | null {
  return findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(targetProfile.side),
    targetProfile,
    targetState,
    4.0,
    (opponent) => unitHasPenetratingGaze(state, ruleset.catalog, opponent)
  );
}

export function isOutnumberedByOpposingLustfulYokeFiends(
  state: MatchState,
  ruleset: RulesetConstants,
  actorProfile: UnitProfile,
  actorState: UnitState
): boolean {
  let opposingYokeFiendCount = 0;
  let hasLustfulYokeFiend = false;

  for (const opponent of state.rosters[oppSideOf(actorProfile.side)].profiles) {
    const oppState = state.units[opponent.id];
    if (!isUnitAliveOnBoard(oppState, ruleset.statusFlags)) {
      continue;
    }
    if (!isWithinBaseEdgeInches(actorProfile, actorState, opponent, oppState, 1.0)) {
      continue;
    }
    if (resolveBaseArchetypeModelId(ruleset.catalog, opponent) === "md_yokefiend") {
      opposingYokeFiendCount += 1;
      if (unitHasLustful(state, ruleset.catalog, opponent)) {
        hasLustfulYokeFiend = true;
      }
    }
  }

  if (!hasLustfulYokeFiend || opposingYokeFiendCount <= 0) {
    return false;
  }

  let nearbyOtherAllies = 0;
  for (const friend of state.rosters[actorProfile.side].profiles) {
    if (friend.id === actorProfile.id) {
      continue;
    }
    const friendState = state.units[friend.id];
    if (
      isUnitAliveOnBoard(friendState, ruleset.statusFlags) &&
      isWithinBaseEdgeInches(actorProfile, actorState, friend, friendState, 1.0)
    ) {
      nearbyOtherAllies += 1;
    }
  }

  return opposingYokeFiendCount > nearbyOtherAllies;
}

export function evaluateCourtOtherSinsSuccessRollPenalty(
  state: MatchState,
  ruleset: RulesetConstants,
  actorProfile: UnitProfile,
  actorState: UnitState
): CourtModifierTerm | null {
  if (!isOutnumberedByOpposingLustfulYokeFiends(state, ruleset, actorProfile, actorState)) {
    return null;
  }
  return { label: 'Lustful (Yoke Fiends ≤1")', value: -1 };
}

/* ============================================================================
 * Black Klismos of Envy
 * ========================================================================== */

export function unitIsEnvyHellKnight(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return (
    resolveBaseArchetypeModelId(catalog, profile) === "md_hellknight" &&
    resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.envy
  );
}

export function unitHasPotestasNegata(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (isNonGoeticWarlockCourtMercenary(state, catalog, profile)) {
    return false;
  }
  if (resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.envy) {
    return true;
  }
  return hasUnitToken(profile, catalog, ["rl_potestasnegata"], ["potestas negata"]);
}

export function evaluatePotestasNegataSinRecipients(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetSide: Side;
  targetTakenDownOrOoa: boolean;
}): string[] {
  const { state, ruleset, attackerProfile, attackerState, targetSide, targetTakenDownOrOoa } =
    input;

  if (!targetTakenDownOrOoa || targetSide === attackerProfile.side) {
    return [];
  }
  if (!unitHasPotestasNegata(state, ruleset.catalog, attackerProfile)) {
    return [];
  }

  const recipientIds: string[] = [];
  for (const friend of state.rosters[attackerProfile.side].profiles) {
    if (friend.id === attackerProfile.id) {
      continue;
    }
    const friendState = state.units[friend.id];
    if (!isUnitAliveOnBoard(friendState, ruleset.statusFlags)) {
      continue;
    }

    const friendFactionId = resolveUnitEffectiveFactionId(state, ruleset.catalog, friend);
    const friendKeywords = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      friendFactionId,
      friend
    );
    if (
      friendKeywords.has("DEMONIC") &&
      isWithinBaseEdgeInches(attackerProfile, attackerState, friend, friendState, 6.0)
    ) {
      recipientIds.push(friend.id);
    }
  }

  return recipientIds;
}

/* ============================================================================
 * Hungering Throne of Gluttony
 * ========================================================================== */

export function unitHasTawdryFinery(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(profile, catalog, ["eq_tawdryfinery"], ["tawdry finery"]);
}

export function unitHasOmniaDevoranda(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (isNonGoeticWarlockCourtMercenary(state, catalog, profile)) {
    return false;
  }
  if (resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.gluttony) {
    return true;
  }
  return hasUnitToken(profile, catalog, ["rl_omniadevoranda"], ["omnia devoranda"]);
}

export function unitHasGluttonous(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return hasSinYokeTrait(
    state,
    catalog,
    profile,
    COURT_SIN_FACTION_IDS.gluttony,
    "ab_gluttonous",
    "gluttonous"
  );
}

export function unitHasBellyOfTheBeast(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["up_bellyofthebeast", "up_goetic_bellyofthebeast", "up_goetic_gluttony_bellyofthebeast"],
    ["belly of the beast"]
  );
}

export function unitHasEaterOfTheFlesh(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["up_eateroftheflesh", "up_goetic_eateroftheflesh", "up_goetic_gluttony_eateroftheflesh"],
    ["eater of the flesh"]
  );
}

export function unitHasJawedBascinet(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(profile, catalog, ["eq_jawedbascinet"], ["jawed bascinet"]);
}

/**
 * Overindulgence (Gluttony p. 33): When a Hungering Throne of Gluttony player
 * spends `>= 1` Blood Marker next to an enemy model, they MUST spend the
 * maximum amount possible.
 */
export function sideHasOverindulgence(
  state: MatchState,
  catalog: RulesetCatalog,
  side: Side,
  actingProfile?: UnitProfile | null
): boolean {
  if (detectFactionDeadlySin(state.rosters[side].faction) === "gluttony") {
    return true;
  }
  if (actingProfile) {
    return (
      resolveUnitEffectiveFactionId(state, catalog, actingProfile) ===
        COURT_SIN_FACTION_IDS.gluttony ||
      hasUnitToken(actingProfile, catalog, ["rl_overindulgence"], ["overindulgence"])
    );
  }
  return state.rosters[side].profiles.some(
    (profile) =>
      resolveUnitEffectiveFactionId(state, catalog, profile) ===
        COURT_SIN_FACTION_IDS.gluttony ||
      hasUnitToken(profile, catalog, ["rl_overindulgence"], ["overindulgence"])
  );
}

export function clampOverindulgenceEnemyBloodSpend(
  requested: number,
  maxSpendable: number,
  hasOverindulgence: boolean
): number {
  const safeMax = Math.max(0, Math.round(maxSpendable));
  const clamped = Math.max(0, Math.min(safeMax, Math.round(requested)));
  if (hasOverindulgence && clamped >= 1) {
    return safeMax;
  }
  return clamped;
}

export function unitIsGluttonyWarbandMember(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const isGluttony =
    effectiveFactionId === COURT_SIN_FACTION_IDS.gluttony ||
    hasUnitToken(
      profile,
      catalog,
      ["rl_starvingmassesindolentelites"],
      ["starving masses indolent elites"]
    );
  if (!isGluttony) {
    return false;
  }
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  return !effectiveKeywords.has("MERCENARY");
}

export function unitHasGluttonyStarvingDash(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (!unitIsGluttonyWarbandMember(state, catalog, profile)) {
    return false;
  }
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  return !effectiveKeywords.has("ELITE");
}

export function unitHasGluttonyIndolentElite(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (!unitIsGluttonyWarbandMember(state, catalog, profile)) {
    return false;
  }
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  return effectiveKeywords.has("ELITE");
}

export function evaluateJawedBascinetRegenerateAmount(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): number {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (
    !profile ||
    !isUnitAliveOnBoard(unitState, ruleset.statusFlags) ||
    !unitHasJawedBascinet(profile, ruleset.catalog)
  ) {
    return 0;
  }
  const engagedEnemy = findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    1.0,
    () => true
  );
  return engagedEnemy ? 3 : 0;
}

export function findGluttonousRetreatBlocker(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { unitId: string; code: string; name: string } | null {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (
    !profile ||
    !isUnitAliveOnBoard(unitState, ruleset.statusFlags) ||
    !unitHasGluttonous(state, ruleset.catalog, profile)
  ) {
    return null;
  }

  const bloodiedEnemy = findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    1.0,
    (_opp, oppState) => (oppState.markers.blood ?? 0) >= 1
  );
  if (!bloodiedEnemy) {
    return null;
  }
  return {
    unitId: bloodiedEnemy.unitId,
    code: bloodiedEnemy.code,
    name: bloodiedEnemy.name,
  };
}

export function evaluateOmniaDevorandaMeleeDownSinGain(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerKws: ReadonlySet<string>;
  isMeleeAttack: boolean;
  isTorture: boolean;
  targetIsDown: boolean;
}): number {
  if (!input.isMeleeAttack || input.isTorture || !input.targetIsDown) {
    return 0;
  }
  if (!input.attackerKws.has("DEMONIC")) {
    return 0;
  }
  if (!unitHasOmniaDevoranda(input.state, input.catalog, input.attackerProfile)) {
    return 0;
  }
  const alreadyTriggeredThisActivation =
    input.state.activeActivation?.unitId === input.attackerProfile.id &&
    input.state.activeActivation.appliedTriggers.includes("omnia_devoranda_melee_down");
  if (alreadyTriggeredThisActivation) {
    return 0;
  }
  return 1;
}

export function evaluateOmniaDevorandaDownSinGain(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerKws: ReadonlySet<string>;
  targetId: string;
  wasStandingBefore: boolean;
  targetTakenDown: boolean;
}): number {
  if (!input.wasStandingBefore || !input.targetTakenDown) {
    return 0;
  }
  if (input.targetId === input.attackerProfile.id) {
    return 0;
  }
  if (!input.attackerKws.has("DEMONIC")) {
    return 0;
  }
  if (!unitHasOmniaDevoranda(input.state, input.catalog, input.attackerProfile)) {
    return 0;
  }
  return 1;
}

export function evaluateBellyOfTheBeastBloodRetaliation(input: {
  catalog: RulesetCatalog;
  attackerId: string;
  targetProfile: UnitProfile;
  isMeleeAttack: boolean;
  isTorture: boolean;
  bloodPlacedOnTarget: number;
}): number {
  if (!input.isMeleeAttack || input.isTorture || input.bloodPlacedOnTarget <= 0) {
    return 0;
  }
  if (input.targetProfile.id === input.attackerId) {
    return 0;
  }
  if (!unitHasBellyOfTheBeast(input.targetProfile, input.catalog)) {
    return 0;
  }
  return 1;
}

export function evaluateEaterOfTheFleshBloodHeal(input: {
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerKws: ReadonlySet<string>;
  targetId: string;
  targetKws: ReadonlySet<string>;
  isMeleeAttack: boolean;
  isTorture: boolean;
  bloodPlacedOnTarget: number;
  targetTakenOoa: boolean;
  attackerCurrentBlood: number;
}): number {
  if (!input.isMeleeAttack || input.isTorture) {
    return 0;
  }
  if (input.targetId === input.attackerProfile.id) {
    return 0;
  }
  if (input.attackerCurrentBlood <= 0 || input.attackerKws.has("GOLEM")) {
    return 0;
  }
  if (!unitHasEaterOfTheFlesh(input.attackerProfile, input.catalog)) {
    return 0;
  }
  if (input.targetKws.has("BLACK GRAIL") || input.targetKws.has("DEMONIC")) {
    return 0;
  }

  const healBudget = input.targetTakenOoa
    ? 3
    : Math.max(0, Math.round(input.bloodPlacedOnTarget));
  return Math.min(input.attackerCurrentBlood, healBudget);
}

/* ============================================================================
 * Unified Court Activation, Turn & Combat Evaluators
 * ========================================================================== */

export function evaluateCourtActivationStartTicks(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  isWretched: (profile: UnitProfile) => boolean;
  isPrideSuperiorCarrier: (profile: UnitProfile) => boolean;
  hasLoS?: (observerId: string, targetId: string) => boolean;
}): CourtStartTick[] {
  const { state, ruleset, unitId, isWretched, isPrideSuperiorCarrier, hasLoS } = input;
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return [];
  }

  const ticks: CourtStartTick[] = [];
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    effectiveFactionId,
    profile
  );

  if (unitHasBeaconOfCorruptionPassive(profile, ruleset.catalog)) {
    ticks.push({
      key: "beacon_of_corruption",
      label: "+1 Sin (Beacon of Corruption)",
      detail: "Place 1 Sin Marker on this unit at start of activation.",
      unitId,
      markerId: "sin",
      delta: 1,
    });
  }

  // Totemic (Court p. 15; Core Rulebook pp. 12 & 15 "friendly models" / "within" includes self)
  if (effectiveKeywords.has("DEMONIC")) {
    const saint = state.rosters[profile.side].profiles.find((friend) => {
      const friendState = state.units[friend.id];
      return (
        isUnitAliveOnBoard(friendState, ruleset.statusFlags) &&
        unitHasTotemicPassive(friend, ruleset.catalog) &&
        isWithinBaseEdgeInches(profile, unitState, friend, friendState, 1.0)
      );
    });
    if (saint) {
      ticks.push({
        key: "totemic_sin",
        label: `+1 Sin (Totemic ≤1" [${saint.code}])`,
        detail: `Activated DEMONIC unit within 1" of [${saint.code}] ${saint.name}.`,
        unitId,
        markerId: "sin",
        delta: 1,
      });
    }
  }

  if (isPrideSuperiorCarrier(profile)) {
    let nearestWretched: { profile: UnitProfile; gap: number } | null = null;
    for (const checkSide of ["south", "north"] as const) {
      for (const other of state.rosters[checkSide].profiles) {
        if (other.id === unitId) {
          continue;
        }
        const otherState = state.units[other.id];
        if (!isUnitAliveOnBoard(otherState, ruleset.statusFlags) || !isWretched(other)) {
          continue;
        }
        const gap = measureBaseEdgeDistanceInches(profile, unitState, other, otherState);
        if (gap > 18.0 + 1e-6) {
          continue;
        }
        if (hasLoS && !hasLoS(unitId, other.id)) {
          continue;
        }
        if (!nearestWretched || gap < nearestWretched.gap) {
          nearestWretched = { profile: other, gap };
        }
      }
    }
    if (nearestWretched) {
      ticks.push({
        key: "pride_superior",
        label: `+1 Sin (Superior ≤18" LoS [${nearestWretched.profile.code}])`,
        detail: `Pride Praetor/Sorcerer within 18" and in LoS of Wretched [${nearestWretched.profile.code}] ${nearestWretched.profile.name} (${nearestWretched.gap.toFixed(1)}").`,
        unitId,
        markerId: "sin",
        delta: 1,
      });
    }
  }

  return ticks;
}

export function evaluateCourtEndActivationTicks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CourtEndTickGroup[] {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return [];
  }

  const enemySide = oppSideOf(profile.side);
  const collectEnemiesWithin = (radius: number, checkFireNegation: boolean): CourtEndTickTarget[] => {
    const targets: CourtEndTickTarget[] = [];
    for (const opponent of state.rosters[enemySide].profiles) {
      const oppState = state.units[opponent.id];
      if (!isUnitAliveOnBoard(oppState, ruleset.statusFlags)) {
        continue;
      }
      const gapInches = measureBaseEdgeDistanceInches(profile, unitState, opponent, oppState);
      if (gapInches > radius + 1e-6) {
        continue;
      }
      const fireNegation = checkFireNegation
        ? unitEffectiveNegatesFire(state, ruleset.catalog, opponent)
        : { negates: false, reason: null };
      targets.push({
        unitId: opponent.id,
        code: opponent.code,
        name: opponent.name,
        gapInches,
        negatesFire: fireNegation.negates,
        negateReason: fireNegation.reason,
      });
    }
    return targets;
  };

  const groups: CourtEndTickGroup[] = [];
  if (unitHasCrownOfHellfirePassive(profile, ruleset.catalog)) {
    const targets = collectEnemiesWithin(1.0, true);
    if (targets.length > 0) {
      groups.push({
        key: "searing_flames",
        sourceLabel: "Crown of Hellfire (Searing Flames)",
        targets,
      });
    }
  }
  if (unitHasOppressiveBrilliance(state, ruleset.catalog, profile)) {
    const targets = collectEnemiesWithin(8.0, false);
    if (targets.length > 0) {
      groups.push({
        key: "oppressive_brilliance",
        sourceLabel: "Oppressive Brilliance",
        targets,
      });
    }
  }
  return groups;
}

export function evaluateCourtOtherSinsPreTotemicStartTicks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CourtOtherSinsStartTick[] {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return [];
  }

  const combinedMarkers =
    (unitState.markers.blood ?? 0) +
    (unitState.markers.blessing ?? 0) +
    (unitState.markers.infection ?? 0) +
    (unitState.markers.sin ?? 0);
  if (combinedMarkers < 3) {
    return [];
  }

  const greedSaint = findNearestSideMatch(
    state,
    ruleset,
    profile.side,
    profile,
    unitState,
    8.0,
    (friend) => unitHasAmassWealth(state, ruleset.catalog, friend)
  );
  if (!greedSaint) {
    return [];
  }

  return [
    {
      key: "amass_wealth_blessing",
      label: `+1 Blessing (Amass Wealth ≤8" [${greedSaint.code}])`,
      detail: `Activated with ${combinedMarkers} combined markers within 8" of Greed Saint [${greedSaint.code}] (before Totemic).`,
      unitId,
      markerId: "blessing",
      delta: 1,
    },
  ];
}

export function evaluateCourtOtherSinsPostTotemicStartTicks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CourtOtherSinsStartTick[] {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return [];
  }

  const bearer = findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    1.0,
    (opponent) => unitHasSpoilsOfLust(opponent, ruleset.catalog)
  );
  if (!bearer) {
    return [];
  }

  return [
    {
      key: "spoils_of_lust_blood",
      label: `+1 Blood (Spoils of Lust ≤1" [${bearer.code}])`,
      detail: `Activated within 1" of enemy [${bearer.code}] carrying Spoils of Lust.`,
      unitId,
      markerId: "blood",
      delta: 1,
    },
  ];
}

export function evaluateCourtStartOfTurnTicks(
  state: MatchState,
  ruleset: RulesetConstants
): CourtStartOfTurnTick[] {
  const ticks: CourtStartOfTurnTick[] = [];

  for (const side of ["south", "north"] as const) {
    const liveProfiles = state.rosters[side].profiles.filter((profile) =>
      isUnitAliveOnBoard(state.units[profile.id], ruleset.statusFlags)
    );

    const envyKnights = liveProfiles.filter((profile) =>
      unitIsEnvyHellKnight(state, ruleset.catalog, profile)
    );
    if (envyKnights.length > 0) {
      let fewestSinKnight = envyKnights[0];
      let fewestSinCount = state.units[fewestSinKnight.id]?.markers.sin ?? 0;
      for (let i = 1; i < envyKnights.length; i++) {
        const sinCount = state.units[envyKnights[i].id]?.markers.sin ?? 0;
        if (sinCount < fewestSinCount) {
          fewestSinKnight = envyKnights[i];
          fewestSinCount = sinCount;
        }
      }
      ticks.push({
        key: `court_sot_envy_${side}_t${state.turn}`,
        side,
        unitId: fewestSinKnight.id,
        markerId: "sin",
        delta: 1,
        label: `+1 Sin (Envy Hell Knight [${fewestSinKnight.code}])`,
        detail: `Turn ${state.turn} start: fewest-Sin Envy Hell Knight [${fewestSinKnight.code}] gains +1 Sin.`,
      });
    }

    const isGluttonySide =
      detectFactionDeadlySin(state.rosters[side].faction) === "gluttony" ||
      liveProfiles.some(
        (profile) =>
          resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ===
          COURT_SIN_FACTION_IDS.gluttony
      );

    if (state.turn === 1 && isGluttonySide && liveProfiles.length > 0) {
      const tawdryBearer = liveProfiles.find((profile) =>
        unitHasTawdryFinery(profile, ruleset.catalog)
      );
      let chosen = tawdryBearer ?? liveProfiles[0];
      if (!tawdryBearer) {
        let highestDucats = -1;
        for (const profile of liveProfiles) {
          const ducats = computeUnitDucatValuation(state, ruleset, profile).totalDucats;
          if (ducats > highestDucats) {
            highestDucats = ducats;
            chosen = profile;
          }
        }
      }
      const detail = tawdryBearer
        ? `Turn 1 Conspicuous Consumption: Tawdry Finery bearer [${chosen.code}] gains +2 Sin.`
        : `Turn 1 Conspicuous Consumption: highest Ducat model [${chosen.code}] gains +2 Sin.`;
      ticks.push({
        key: `court_sot_gluttony_${side}_t1`,
        side,
        unitId: chosen.id,
        markerId: "sin",
        delta: 2,
        label: `+2 Sin (Conspicuous Consumption [${chosen.code}])`,
        detail,
      });
    }
  }

  return ticks;
}

export function evaluateCourtOtherSinsAttackActionModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
}): CourtModifierTerm[] {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerState,
    targetProfile,
    targetState,
    isRangedAttack,
    isMeleeAttack,
    isTorture,
  } = input;

  const terms: CourtModifierTerm[] = [];
  const lustPenalty = evaluateCourtOtherSinsSuccessRollPenalty(
    state,
    ruleset,
    attackerProfile,
    attackerState
  );
  if (lustPenalty) {
    terms.push(lustPenalty);
  }

  const isTrueMelee = isMeleeAttack && !isTorture;
  if (!isRangedAttack && !isTrueMelee) {
    return terms;
  }

  if (
    isTrueMelee &&
    targetProfile &&
    unitHasJawsOfIronMeleeBonus(state, attackerProfile.id, targetProfile.id)
  ) {
    terms.push({ label: "Jaws of Iron (Snap Shut)", value: 1 });
  }

  if (unitHasGreedy(state, ruleset.catalog, attackerProfile)) {
    const nearbyFriendly = findNearestSideMatch(
      state,
      ruleset,
      attackerProfile.side,
      attackerProfile,
      attackerState,
      3.0,
      (friend) => friend.id !== attackerProfile.id
    );
    if (nearbyFriendly) {
      terms.push({ label: 'Greedy (Friendly ≤3")', value: -1 });
    }
  }

  if (targetProfile && targetState && targetProfile.side !== attackerProfile.side) {
    const queensBonesBearer = findNearestSideMatch(
      state,
      ruleset,
      attackerProfile.side,
      attackerProfile,
      attackerState,
      1.0,
      (friend) => unitHasQueensBones(friend, ruleset.catalog)
    );
    if (
      queensBonesBearer &&
      evaluateTargetWeregildStatus(state, ruleset, targetProfile, targetState).atOrAboveThreshold
    ) {
      terms.push({ label: `Queen's Bones (≤1" [${queensBonesBearer.code}])`, value: 1 });
    }
  }

  if (
    unitIsEnvyHellKnight(state, ruleset.catalog, attackerProfile) &&
    (attackerState.markers.sin ?? 0) >= 3
  ) {
    terms.push({ label: "Envious Fury (3+ Sin)", value: 1 });
  }

  if (isRangedAttack && targetProfile && targetState) {
    const tawdryBearer = findNearestSideMatch(
      state,
      ruleset,
      targetProfile.side,
      targetProfile,
      targetState,
      3.0,
      (friend) => unitHasTawdryFinery(friend, ruleset.catalog)
    );
    if (tawdryBearer) {
      terms.push({ label: `Tawdry Finery (≤3" [${tawdryBearer.code}])`, value: -1 });
    }
  }

  return terms;
}

export function evaluateCourtOtherSinsDashModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { diceMod: number; badges: string[] } {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !unitState) {
    return { diceMod: 0, badges: [] };
  }

  let diceMod = 0;
  const badges: string[] = [];

  if (unitHasGluttonyStarvingDash(state, ruleset.catalog, profile)) {
    diceMod += 1;
    badges.push("🍖 Starving Masses +1D");
  }
  if (isOutnumberedByOpposingLustfulYokeFiends(state, ruleset, profile, unitState)) {
    diceMod -= 1;
    badges.push('💋 Lustful (Yoke Fiends ≤1") −1D');
  }

  return { diceMod, badges };
}

export function evaluateCourtOtherSinsMeleeInjuryModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  targetState: UnitState;
  isMeleeAttack: boolean;
  isTorture: boolean;
  targetIsDown: boolean;
  actionSourceId?: string;
  /** 0-based sub-attack index (`0` = 1st swing, `>= 1` = 2nd+ swing). */
  subAttackIndex0?: number;
}): { injuryTerms: CourtModifierTerm[]; extraArmourPiercing: number } {
  const {
    state,
    ruleset,
    attackerProfile,
    targetProfile,
    targetState,
    isMeleeAttack,
    isTorture,
    targetIsDown,
    actionSourceId,
    subAttackIndex0 = 0,
  } = input;

  const injuryTerms: CourtModifierTerm[] = [];
  let extraArmourPiercing = 0;
  if (!isMeleeAttack || isTorture) {
    return { injuryTerms, extraArmourPiercing };
  }

  if (
    unitHasGreedy(state, ruleset.catalog, attackerProfile) &&
    targetProfile.side !== attackerProfile.side &&
    evaluateTargetWeregildStatus(state, ruleset, targetProfile, targetState).atOrAboveThreshold
  ) {
    extraArmourPiercing += 1;
  }

  const pernachSubsequentSwing =
    Boolean(actionSourceId && isRuinousPernachWeapon(actionSourceId)) &&
    subAttackIndex0 >= 1 &&
    !state.activeActivation?.appliedTriggers.includes("first_melee_not_pernach");

  if (
    pernachSubsequentSwing ||
    unitHasRuinousPernachCrushedPlateActive(
      state,
      attackerProfile.id,
      targetProfile.id,
      targetProfile.code
    )
  ) {
    extraArmourPiercing += 1;
  }

  if (unitHasGluttonous(state, ruleset.catalog, attackerProfile)) {
    const isSmallerBase = baseDiameterMm(targetProfile) < baseDiameterMm(attackerProfile);
    if (targetIsDown || isSmallerBase) {
      const label = isSmallerBase
        ? "Gluttonous (Smaller Base)"
        : "Gluttonous (Target Down)";
      injuryTerms.push({ label, value: 1 });
    }
  }

  return { injuryTerms, extraArmourPiercing };
}

/**
 * Lists Court subfaction recruitment abilities granted by the active Deadly Sin warband entry
 * (unmuzzled Yoke Fiend Sin traits, Pride Superior, Lust Mutual Satisfaction, Envy Envious Fury,
 * Sloth Witch Knight, Wrath Pit Locust Insectile Stingers swap, and Desecrated Saint Demonic Aura
 * replacements for base Aura of Sin).
 */
export function listCourtSubfactionGrantedUnitAbilities(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): SubfactionGrantedUnitAbility[] {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const sin = detectFactionDeadlySin(effectiveFactionId);
  if (!sin) {
    return [];
  }

  const baseModelId = resolveBaseArchetypeModelId(catalog, profile);
  const granted: SubfactionGrantedUnitAbility[] = [];

  // 1. Unmuzzled Court Yoke Fiends (Court Compendium pp. 17-39)
  if (baseModelId === "md_yokefiend" && !hasRestrainingMuzzle(profile, catalog)) {
    switch (sin) {
      case "pride":
        granted.push({
          id: "ab_prideful",
          name: "Prideful",
          rulesText:
            "Gains NEGATE FEAR and cannot voluntarily take a Retreat ACTION.",
          scripted: true,
        });
        break;
      case "greed":
        granted.push({
          id: "ab_greedy",
          name: "Greedy",
          rulesText:
            'Suffers -1 DICE to Attacks while within 3" of a friendly model; gains ARMOUR PIERCING on Melee Attacks against enemies at or above the Weregild Threshold.',
          scripted: true,
        });
        break;
      case "lust":
        granted.push({
          id: "ab_lustful",
          name: "Lustful",
          rulesText:
            'Cannot equip Armour or Shields; enemy models within 1" suffer -1 DICE on Success Rolls when outnumbered by friendly Yoke Fiends within 1".',
          scripted: true,
        });
        break;
      case "envy":
        granted.push({
          id: "ab_envious",
          name: "Envious",
          rulesText:
            'Must Dash toward a visible enemy; opponents cannot spend Blood Markers for -DICE on Melee Attacks while another friendly Yoke Fiend is within 1".',
          scripted: false,
          unscriptedNote:
            "Mandatory Dash pathing toward visible enemies and adjacent Yoke Fiend Blood-spend blocking are tracked manually in v0.1.",
        });
        break;
      case "gluttony":
        granted.push({
          id: "ab_gluttonous",
          name: "Gluttonous",
          rulesText:
            'Cannot Retreat while an enemy within 1" has any Blood Markers; Melee Attacks gain +1 INJURY DICE against Down or smaller-base targets.',
          scripted: true,
        });
        break;
      case "wrath":
        granted.push({
          id: "ab_wrathful",
          name: "Wrathful",
          rulesText:
            'Gains NEGATE DIFFICULT TERRAIN; if unengaged when Activated with a visible enemy within 12", its first Action must Charge the closest visible enemy.',
          scripted: true,
        });
        break;
      case "sloth":
        granted.push({
          id: "ab_slothful",
          name: "Slothful",
          rulesText:
            "Limited to at most 2 Actions per Activation; gains +1 DICE on Attacks against targets that have already Activated this Turn.",
          scripted: true,
        });
        break;
    }
  }

  // 2. Pride Praetor & Sorcerer: Superior (Court p. 16)
  if (
    sin === "pride" &&
    (baseModelId === "md_praetor" || baseModelId === "md_sorcerer")
  ) {
    granted.push({
      id: "ab_superior",
      name: "Superior",
      rulesText:
        'Places +1 SIN MARKER on this model when Activated within 18" and Line of Sight of any Wretched model (friend or foe).',
      scripted: true,
    });
  }

  // 3. Lust Wretched: Mutual Satisfaction (Court p. 24)
  if (sin === "lust" && baseModelId === "md_wretched") {
    granted.push({
      id: "ab_mutualsatisfaction",
      name: "Mutual Satisfaction",
      rulesText:
        "May take Wrack with Pain at an Altar of Torment; gains +2 DICE and opponents cannot spend Blood Markers for -DICE on Torture ACTIONs.",
      scripted: false,
      unscriptedNote:
        "Altar of Torment Wrack with Pain and Torture ACTION +2D / Blood-spend immunity are tracked manually in v0.1.",
    });
  }

  // 4. Envy Hell Knights: Envious Fury (Court p. 28)
  if (sin === "envy" && baseModelId === "md_hellknight") {
    granted.push({
      id: "ab_enviousfury",
      name: "Envious Fury",
      rulesText:
        "At Turn start, the friendly Envy Hell Knight with the fewest Sin Markers gains +1 Sin; gains +1 DICE on Attacks while holding 3 or more Sin Markers.",
      scripted: true,
    });
  }

  // 5. Sloth Hell Knights: Witch Knight (Court p. 39)
  if (sin === "sloth" && baseModelId === "md_hellknight") {
    granted.push({
      id: "ab_witchknight",
      name: "Witch Knight",
      rulesText:
        "May take 1 additional Goetic Power and gains a Ranged Characteristic of +1 DICE.",
      scripted: true,
    });
  }

  // 6. Wrath Pit Locusts: FIRE replaces SHRAPNEL on Insectile Stingers (Court p. 36)
  if (unitIsWrathPitLocust(state, catalog, profile)) {
    granted.push({
      id: "ab_poisonstingers_wrath",
      name: "Insectile Stingers (Wrath)",
      rulesText:
        "Unarmed Melee Attack with CLEAVE 2 and FIRE (replaces SHRAPNEL in the Iron Curule of Wrath).",
      replacesIds: ["ab_insectilestingers"],
      replacesNames: ["insectile stingers"],
      scripted: true,
    });
  }

  // 7. Variant Desecrated Saints: Chair Demonic Aura replaces base Aura of Sin
  if (isDesecratedSaintProfile(catalog, profile)) {
    const replacesIds = ["ab_auraofsin"];
    const replacesNames = ["aura of sin"];
    switch (sin) {
      case "pride":
        granted.push({
          id: "ab_demonicaura_pride",
          name: "Oppressive Brilliance",
          rulesText:
            'Replaces Aura of Sin: at Activation end, enemy models within 6" suffer 1 Blood Marker unless they negate FIRE.',
          replacesIds,
          replacesNames,
          scripted: true,
        });
        break;
      case "greed":
        granted.push({
          id: "ab_demonicaura_greed",
          name: "Amass Wealth",
          rulesText:
            'Replaces Aura of Sin: friendly models Activating within 8" gain +1 Blessing; halves Weregild Threshold for enemies within 8".',
          replacesIds,
          replacesNames,
          scripted: true,
        });
        break;
      case "lust":
        granted.push({
          id: "ab_demonicaura_lust",
          name: "Penetrating Gaze",
          rulesText:
            'Replaces Aura of Sin: negates non-IMPERVIOUS Armour and Shields on enemy models within 8".',
          replacesIds,
          replacesNames,
          scripted: true,
        });
        break;
      case "envy":
        granted.push({
          id: "ab_demonicaura_envy",
          name: "Maw of Comparison",
          rulesText:
            'Replaces Aura of Sin: enemies within 6" cannot Charge models already engaged with another ally and ignore engaged allies for proximity rules.',
          replacesIds,
          replacesNames,
          scripted: false,
          unscriptedNote:
            '6" Charge restriction and engaged-ally proximity disruption are tracked manually in v0.1.',
        });
        break;
      case "gluttony":
        granted.push({
          id: "ab_demonicaura_gluttony",
          name: "Leeching Presence",
          rulesText:
            'Replaces Aura of Sin: while touching a terrain piece up to 8"×8", enemy models touching the same piece suffer -1 DICE on Success Rolls.',
          replacesIds,
          replacesNames,
          scripted: false,
          unscriptedNote:
            'Shared terrain piece (≤8"×8") -1D aura is tracked manually in v0.1.',
        });
        break;
      case "wrath":
        granted.push({
          id: "ab_demonicaura_wrath",
          name: "Seething Heat",
          rulesText:
            'Replaces Aura of Sin: friendly models within 8" gain +1 DICE on Melee Attacks.',
          replacesIds,
          replacesNames,
          scripted: true,
        });
        break;
      case "sloth":
        granted.push({
          id: "ab_demonicaura_sloth",
          name: "Soporific Smog",
          rulesText:
            'Replaces Aura of Sin: enemy models within 6" are taken Down on Minor Hit Injury results.',
          replacesIds,
          replacesNames,
          scripted: true,
        });
        break;
    }
  }

  return granted;
}

/**
 * Court p. 15 (`Aura of Sin`): Base Court Desecrated Saint aura (6").
 * Enemy models within 6" do not count friendly models as friendly models for abilities.
 * Variant Sin Desecrated Saints replace `Aura of Sin` with their Sin aura.
 */
export function findOpposingAuraOfSinSaint(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): UnitProfile | null {
  const targetProf =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const targetState = state.units[unitId];
  if (!targetProf || !targetState) return null;
  if (!isUnitAliveOnBoard(targetState, ruleset.statusFlags)) return null;

  const enemySide: Side = targetProf.side === "south" ? "north" : "south";
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const isSaint = isDesecratedSaintProfile(ruleset.catalog, enemy);
    const enemyFactionId = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      enemy
    );
    const sin = detectFactionDeadlySin(enemyFactionId);
    const hasExplicitAuraOfSin =
      (enemy.abilities ?? []).some((a) => a.toLowerCase() === "ab_auraofsin") ||
      (enemy.loadout?.abilities ?? []).some(
        (a) =>
          a.id.toLowerCase() === "ab_auraofsin" ||
          a.name.toLowerCase().trim() === "aura of sin"
      );
    // Variant Sins replace Aura of Sin on Desecrated Saints
    const hasActiveAuraOfSin =
      (isSaint && sin === null) || (!isSaint && hasExplicitAuraOfSin);
    if (!hasActiveAuraOfSin) continue;

    if (
      isWithinBaseEdgeInches(targetProf, targetState, enemy, eu, 6.0)
    ) {
      return enemy;
    }
  }
  return null;
}

/* ============================================================================
 * M8B.2: Iscariot's Rope, Pyrite Mirror Pavise & Wrath Unmuzzled `Wrathful`
 * ========================================================================== */

export function unitHasIscariotsRope(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_iscariotsrope"],
    ["iscariot s rope", "iscariots rope"]
  );
}

export function unitHasPyriteMirrorPavise(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_pyritemirrorpavise"],
    ["pyrite mirror pavise", "mocking reflection"]
  );
}

export function unitHasWrathful(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  return hasSinYokeTrait(
    state,
    catalog,
    profile,
    COURT_SIN_FACTION_IDS.wrath,
    "ab_wrathful",
    "wrathful"
  );
}

/* ============================================================================
 * M8B.3b: Remaining Court Active Battlekit & Variant Gear Sweep Helpers
 * (`Flower of Lytos`, `Petals of Blood Roses`, `Astrágaloi`, `Spear of Apollyon`,
 *  `Lanx Ciborum Exquisitorum`, `Herodic Hammer`, `Lying Knife`, `Usurper's Saw-Wire`)
 * ========================================================================== */

function unitHasActiveCourtEquipment(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog,
  canonicalId: string,
  normalizedName: string
): boolean {
  if (uState && isUnitEquipmentDisabled(uState, canonicalId, catalog)) {
    return false;
  }
  return hasUnitToken(profile, catalog, [canonicalId], [normalizedName]);
}

/** `Flower of Lytos` (`eq_floweroflytos`, Sloth p. 42 — `CONSUMABLE`): active & unspent. */
export function unitHasActiveFlowerOfLytos(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  if (uState?.flags.includes("flower_of_lytos_spent")) return false;
  return unitHasActiveCourtEquipment(
    profile,
    uState,
    catalog,
    "eq_floweroflytos",
    "flower of lytos"
  );
}

/** `Petals of Blood Roses` (`eq_petalsofbloodroses`, Pride p. 19): active Equipment. */
export function unitHasActivePetalsOfBloodRoses(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  return unitHasActiveCourtEquipment(
    profile,
    uState,
    catalog,
    "eq_petalsofbloodroses",
    "petals of blood roses"
  );
}

export interface PetalsOfBloodRosesMatch {
  bearerId: string;
  bearerCode: string;
  bearerName: string;
  defenderSide: Side;
  protectedDemonicIds: string[];
}

/**
 * `Petals of Blood Roses` (`Glorious Advance`, Pride p. 19):
 * Returns the defending bearer if >= 1 hit friendly `DEMONIC` model is within `3.0"`
 * (base-edge) of an alive friendly model carrying active `eq_petalsofbloodroses`.
 */
export function findEligiblePetalsOfBloodRosesBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  hitUnitIds: readonly string[],
  attackerSide?: Side
): PetalsOfBloodRosesMatch | null {
  if (hitUnitIds.length === 0) return null;
  const hitSet = new Set(hitUnitIds);

  // Evaluate defending side first if attackerSide is known, else both sides
  const sidesToCheck: Side[] = attackerSide
    ? [oppSideOf(attackerSide), attackerSide]
    : ["south", "north"];

  for (const side of sidesToCheck) {
    const bearers: Array<{ profile: UnitProfile; uState: UnitState }> = [];
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
      if (unitHasActivePetalsOfBloodRoses(p, u, ruleset.catalog)) {
        bearers.push({ profile: p, uState: u });
      }
    }
    if (bearers.length === 0) continue;

    for (const bearer of bearers) {
      const protectedDemonicIds: string[] = [];
      for (const p of state.rosters[side].profiles) {
        if (!hitSet.has(p.id)) continue;
        const u = state.units[p.id];
        if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
        const kws = resolveEffectiveUnitKeywords(
          state,
          ruleset.catalog,
          resolveUnitEffectiveFactionId(state, ruleset.catalog, p),
          p
        );
        if (!kws.has("DEMONIC")) continue;
        const gap = measureBaseEdgeDistanceInches(bearer.profile, bearer.uState, p, u);
        if (gap <= 3.0 + 1e-4) {
          protectedDemonicIds.push(p.id);
        }
      }
      if (protectedDemonicIds.length > 0) {
        return {
          bearerId: bearer.profile.id,
          bearerCode: bearer.profile.code,
          bearerName: bearer.profile.name,
          defenderSide: side,
          protectedDemonicIds,
        };
      }
    }
  }
  return null;
}

/** `Astrágaloi` (`eq_astrgaloi`, Lust p. 27 — once/game `Tempt Fate ACTION`). */
export function unitHasActiveAstragaloi(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  if (uState?.flags.includes("astragaloi_spent")) return false;
  return unitHasActiveCourtEquipment(
    profile,
    uState,
    catalog,
    "eq_astrgaloi",
    "astragaloi"
  );
}

/** `Spear of Apollyon` (`eq_spearofapollyon`, Wrath p. 38 — `Rend the World ACTION`). */
export function unitHasSpearOfApollyon(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasUnitToken(
    profile,
    catalog,
    ["eq_spearofapollyon"],
    ["spear of apollyon"]
  );
}

/** `Lanx Ciborum Exquisitorum` (`eq_lanxciborumexquisitorum`, Gluttony p. 35 — `HELD, REGENERATE 6`). */
export function unitHasActiveLanxCiborum(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  return unitHasActiveCourtEquipment(
    profile,
    uState,
    catalog,
    "eq_lanxciborumexquisitorum",
    "lanx ciborum exquisitorum"
  );
}

/**
 * `Lanx Ciborum Exquisitorum` (`Irresistible Delights`, Gluttony p. 35):
 * Returns the nearest alive enemy bearer within `8.0"` base-edge when `unitId`
 * does NOT have `BLACK GRAIL` or `DEMONIC` (turning Success Rolls into Risky Success Rolls).
 */
export function findOpposingLanxCiborumBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearestSideMatch | null {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return null;
  }
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    resolveUnitEffectiveFactionId(state, ruleset.catalog, profile),
    profile
  );
  if (kws.has("BLACK GRAIL") || kws.has("DEMONIC")) {
    return null;
  }
  return findNearestSideMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    8.0,
    (opp, oppState) => unitHasActiveLanxCiborum(opp, oppState, ruleset.catalog)
  );
}

/**
 * `Lanx Ciborum Exquisitorum` (`Irresistible Delights`, Gluttony p. 35):
 * Lists all live on-board models (friend or foe, excluding self) within `8.0"` of the
 * activating bearer that lack `BLACK GRAIL` and `DEMONIC` (must make a 3" forced pull toward bearer).
 */
export function listLanxCiborumActivationPullTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  bearerId: string
): Array<{ unitId: string; code: string; name: string; gapInches: number }> {
  const bearerProf = findUnitProfileById(state, bearerId);
  const bearerU = state.units[bearerId];
  if (!bearerProf || !bearerU || !isUnitAliveOnBoard(bearerU, ruleset.statusFlags)) {
    return [];
  }
  if (!unitHasActiveLanxCiborum(bearerProf, bearerU, ruleset.catalog)) {
    return [];
  }

  const out: Array<{ unitId: string; code: string; name: string; gapInches: number }> = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === bearerId) continue;
      const u = state.units[p.id];
      if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
      const kws = resolveEffectiveUnitKeywords(
        state,
        ruleset.catalog,
        resolveUnitEffectiveFactionId(state, ruleset.catalog, p),
        p
      );
      if (kws.has("BLACK GRAIL") || kws.has("DEMONIC")) continue;
      const gap = measureBaseEdgeDistanceInches(bearerProf, bearerU, p, u);
      if (gap <= 8.0 + 1e-4) {
        out.push({ unitId: p.id, code: p.code, name: p.name, gapInches: gap });
      }
    }
  }
  out.sort((a, b) => a.gapInches - b.gapInches || a.unitId.localeCompare(b.unitId));
  return out;
}

/** `Herodic Hammer` (`eq_herodichammer`, Greed p. 23). */
export function isHerodicHammerWeapon(
  sourceId?: string | null,
  weaponName?: string | null
): boolean {
  return (
    normId(sourceId ?? "") === "eq_herodichammer" ||
    normName(weaponName ?? "") === "herodic hammer"
  );
}

/**
 * `Herodic Hammer` (`Beneath Me`, Greed p. 23):
 * `+1 INJURY DICE` against enemy models worth fewer total Ducats than the attacker
 * (models without a Ducat cost — pure-Glory Mercenaries — are excluded per p. 21/23).
 */
export function evaluateHerodicHammerBeneathMeBonus(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  targetProfile: UnitProfile
): { applies: boolean; attackerDucats: number; targetDucats: number } {
  const atkVal = computeUnitDucatValuation(state, ruleset, attackerProfile);
  const tgtVal = computeUnitDucatValuation(state, ruleset, targetProfile);
  const applies =
    atkVal.hasDucatCost &&
    tgtVal.hasDucatCost &&
    tgtVal.totalDucats < atkVal.totalDucats;
  return {
    applies,
    attackerDucats: atkVal.totalDucats,
    targetDucats: tgtVal.totalDucats,
  };
}

/**
 * `Herodic Hammer` (`Press Down`, Greed p. 23):
 * Target must lack `ELITE` and be mounted on a base of `<= 32mm`.
 */
export function isTargetEligibleForHerodicPressDown(
  state: MatchState,
  catalog: RulesetCatalog,
  targetProfile: UnitProfile
): boolean {
  const kws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    resolveUnitEffectiveFactionId(state, catalog, targetProfile),
    targetProfile
  );
  if (kws.has("ELITE")) return false;
  const maxMm =
    targetProfile.base.kind === "round"
      ? targetProfile.base.mm
      : Math.max(targetProfile.base.widthMm, targetProfile.base.lengthMm);
  return maxMm <= 32 + 1e-4;
}

/** `Lying Knife` (`eq_lyingknife`, Envy p. 31 — `Mercurial Blade`). */
export function isLyingKnifeWeapon(
  sourceId?: string | null,
  weaponName?: string | null
): boolean {
  return (
    normId(sourceId ?? "") === "eq_lyingknife" ||
    normName(weaponName ?? "") === "lying knife"
  );
}

export interface LyingKnifeCopyableKeywordOption {
  weaponId: string;
  weaponName: string;
  keyword: string;
  priority: number;
}

const LYING_KNIFE_KEYWORD_PRIORITY: Readonly<Record<string, number>> = {
  "IGNORE ARMOUR": 100,
  DEADLY: 95,
  "+2 INJURY DICE": 92,
  "+2 INJURY MODIFIER": 90,
  "+1 INJURY DICE": 88,
  "ARMOUR PIERCING": 85,
  CRITICAL: 82,
  "+2 DICE": 80,
  "+1 DICE": 78,
  "+1 INJURY MODIFIER": 75,
  FIRE: 70,
  GAS: 70,
  SHRAPNEL: 68,
  "INFECTION MARKERS": 68,
  "CLEAVE 2": 65,
  "CLEAVE 3": 66,
  BLOCK: 55,
  FEAR: 50,
  ASSAULT: 40,
};

const LYING_KNIFE_SKIP_STRUCTURAL = new Set([
  "1-HANDED",
  "2-HANDED",
  "MELEE",
  "INNATE",
  "HEAVY",
  "CUMBERSOME",
  "RISKY",
  "SHIELD COMBO",
  "LIMIT",
  "CONSUMABLE",
  "HELD",
  "UNWIELDY",
  "-1 DICE",
  "-1 INJURY DICE",
  "-1 INJURY MODIFIER",
]);

/**
 * `Lying Knife` (`Mercurial Blade`, Envy p. 31):
 * Lists every copyable Keyword present on Melee Weapons equipped by `targetProfile`,
 * ordered by combat utility (highest-impact keywords first).
 */
export function listLyingKnifeCopyableKeywords(
  catalog: RulesetCatalog,
  targetProfile: UnitProfile
): LyingKnifeCopyableKeywordOption[] {
  const out: LyingKnifeCopyableKeywordOption[] = [];
  const seen = new Set<string>();

  const inspectEquipId = (rawId: string, rawName?: string): void => {
    const canon = resolveCanonicalEquipmentId(catalog, rawId) ?? rawId;
    const eq = resolveCatalogEquipment(catalog, canon);
    if (!eq) return;
    const isMelee =
      eq.category === "melee" ||
      eq.meleeCapable === true ||
      eq.rangeInches === "melee" ||
      /melee/i.test(eq.range ?? "");
    if (!isMelee) return;

    const kws = new Set<string>();
    for (const k of eq.keywords ?? []) {
      const up = k.trim().toUpperCase();
      if (up) kws.add(up);
    }
    for (const m of eq.modifiers ?? []) {
      const up = m.trim().toUpperCase();
      if (up) kws.add(up);
    }
    for (const kw of kws) {
      if (LYING_KNIFE_SKIP_STRUCTURAL.has(kw)) continue;
      if (/^LIMIT\b|^RANGE\b/i.test(kw)) continue;
      const key = `${eq.id}:${kw}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        weaponId: eq.id,
        weaponName: rawName?.trim() || eq.name,
        keyword: kw,
        priority: LYING_KNIFE_KEYWORD_PRIORITY[kw] ?? 30,
      });
    }
  };

  if (targetProfile.modelId) {
    const cm = resolveCatalogModel(catalog, targetProfile.modelId);
    for (const eid of cm?.innateEquipment ?? []) inspectEquipId(eid);
  }
  for (const eq of targetProfile.equipment ?? []) inspectEquipId(eq);
  for (const eq of targetProfile.loadout?.equipment ?? []) {
    inspectEquipId(eq.id, eq.name);
  }

  out.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.keyword.localeCompare(b.keyword) ||
      a.weaponName.localeCompare(b.weaponName)
  );
  return out;
}

/** `Usurper's Saw-Wire` (`eq_usurperssawwire`, Envy p. 31 — once/game `De-Coronate`). */
export function unitHasActiveUsurpersSawWire(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  if (uState?.flags.includes("usurpers_sawwire_spent")) return false;
  return unitHasActiveCourtEquipment(
    profile,
    uState,
    catalog,
    "eq_usurperssawwire",
    "usurper s saw wire"
  );
}

/**
 * `Usurper's Saw-Wire` (`De-Coronate`, Envy p. 31):
 * `+2 INJURY DICE` if target has `ELITE` or is on a base >= attacker's base.
 */
export function isUsurpersSawWireBonusEligible(
  state: MatchState,
  catalog: RulesetCatalog,
  attackerProfile: UnitProfile,
  targetProfile: UnitProfile
): boolean {
  const kws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    resolveUnitEffectiveFactionId(state, catalog, targetProfile),
    targetProfile
  );
  if (kws.has("ELITE")) return true;
  return baseDiameterMm(targetProfile) >= baseDiameterMm(attackerProfile) - 1e-4;
}
