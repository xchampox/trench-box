import type {
  BaseShape,
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  Side,
  StatusFlagDef,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import { resolveCanonicalEquipmentId, resolveCatalogModel } from "../index";
import {
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import type { SubfactionGrantedUnitAbility } from "../passiveModifiers";

/* ============================================================================
 * Cult of the Black Grail, Dirge of the Lost Hegemon & The Great Hunger
 * One-way leaf module: imports ONLY engine/types, ../index, and ../loadoutRules.
 * ========================================================================== */

/* ============================================================================
 * Co-Located Allowlists & Types
 * ========================================================================== */

export const BLACK_GRAIL_SCRIPTED_IDS: readonly string[] = [
  "eq_plagueblade",
  "eq_blackgrailshield",
  "eq_beelzebubsaxe",
  "eq_putridshotgun",
  "eq_corruptionbelcher",
  "eq_infestedrifle",
  "eq_compoundeyeshelmet",
  "eq_brokencrown",
  "eq_urnofthebitterashes",
  "eq_pestilentfang",
  "eq_butcherbayonet",
  "eq_gluttonousarsenal",
  "ab_infectedproboscis",
  "ab_bodyguard",
  "ab_cadreofflesh",
  "ab_beelzebubstouch",
  "ab_crushingblows",
  "ab_diseasecarrier",
  "ab_frighteningspeed",
  "ab_teethandclaws",
  "ab_infestedcarcasses",
  "up_infestedcarcasses",
  "ab_maddeningbuzzing",
  "up_maddeningbuzzing",
  "ab_maddeningbuzz",
  "up_maddeningbuzz",
  "ab_overwhelminghorde",
  "ab_gluttonoushorde",
  "ab_corpulent",
  "ab_parasitehost",
  "ab_parasitictick",
  "ab_morewormthanman",
  "ab_pestilent",
  "ab_frenziedfollowers",
  "ab_gnashingandtearing",
  "ab_gnashingandwailing",
  "ab_plagueriddenflesh",
  "ab_trample",
  "ab_trampleaction",
  "ab_absorb",
  "ab_unstoppable",
  "rl_desiccatedhusks",
  "rl_terrifying",
  "ab_terrifying",
  "up_strain_rottencutters",
  "up_strain_tapewormthrong",
  "up_strain_hellflyhost",
  "up_hellflyhost",
  "up_strain_leechgrip",
  "up_strain_lockjawbite",
  "up_strain_papillalhide",
  "up_plagueknightrankplaguealmoner",
  "up_plagueknightrankofferocity",
  "ab_commandbereavedaction",
  "ab_commandbereaved",
  "rl_hegemonswill",
  "eq_parasitegrenades",
];

export const BLACK_GRAIL_BAKED_IDS: readonly string[] = [
  "up_unendingstarvation",
  "up_strain_unendingstarvation",
  "up_plagueknightrankcompanionofthefly",
  "ab_plagueknightranks",
];

export const BLACK_GRAIL_CAMPAIGN_IDS: readonly string[] = [
  "up_plagueknightrankrottencross",
  "up_plagueknightrankbutcherking",
  "ab_curseoncreation",
  "ab_unholygut",
  "rl_dishonoured",
  "rl_thebereaved",
  "rl_theexecutor",
  "rl_thefallen",
  "rl_hegemonslastblessing",
  "rl_thelost",
  "rl_butcherknights",
  "rl_cradleoffilth",
  "rl_excruciatinghunger",
  "rl_thegreatmaw",
  "rl_spawnofgluttony",
];

export interface BlackGrailModifierTerm {
  label: string;
  value: number;
}

export interface BlackGrailStartTick {
  key: string;
  label: string;
  detail: string;
  unitId: string;
  markerId: "infection";
  delta: number;
}

export interface BlackGrailInnateMeleeProfile {
  id: string;
  name: string;
  keywords: string[];
  rulesText: string;
}

export interface OpponentSuccessRollMarkerPools {
  rawBlood: number;
  rawInfection: number;
  bloodMax: number;
  infectionMax: number;
  bloodBlockedReason: string | null;
  infectionBlockedReason: string | null;
}

export interface TargetInjuryMarkerPool {
  blood: number;
  infection: number;
  totalForBloodbath: number;
  bloodbathAvailable: boolean;
  bloodForBloodbath: number;
  infectionForBloodbath: number;
  maxExtraBloodDice: number;
  maxExtraInfectionDice: number;
  maxExtraDice: number;
  effectiveEngineBloodPool: number;
  bloodExtraBlocked: boolean;
  infectionExtraBlocked: boolean;
}

export interface ResolvedTargetInjuryMarkerSpend {
  extraBloodSpent: number;
  extraInfectionSpent: number;
  totalBloodSpent: number;
  totalInfectionSpent: number;
  totalExtraDice: number;
}

export interface MarkerSpendSplit {
  bloodSpent: number;
  infectionSpent: number;
}

export interface AmalgamAbsorbTriggerResult {
  amalgamId: string;
  code: string;
  name: string;
  bloodHeal: number;
  bloodBlockedByDisturbingPresence: boolean;
  refreshTough: boolean;
}

interface NearestMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
}

/* ============================================================================
 * Shared Geometry, Liveness & Token Helpers
 * ========================================================================== */

const MM_PER_INCH = 25.4;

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

function baseMaxMm(base: BaseShape): number {
  if (base.kind === "round") {
    return base.mm;
  }
  return Math.max(base.widthMm, base.lengthMm);
}

function findProfile(state: MatchState, unitId: string): UnitProfile | undefined {
  const southMatch = state.rosters.south.profiles.find((profile) => profile.id === unitId);
  if (southMatch) {
    return southMatch;
  }
  return state.rosters.north.profiles.find((profile) => profile.id === unitId);
}

function directionalRadiusInches(
  base: BaseShape,
  rotDeg: number,
  dx: number,
  dy: number
): number {
  if (base.kind === "round") {
    return (base.mm * 0.5) / MM_PER_INCH;
  }

  const rx = (base.widthMm * 0.5) / MM_PER_INCH;
  const ry = (base.lengthMm * 0.5) / MM_PER_INCH;
  if (Math.hypot(dx, dy) < 1e-9) {
    return Math.min(rx, ry);
  }

  const theta = Math.atan2(dy, dx) - (rotDeg * Math.PI) / 180;
  const denom = Math.hypot(ry * Math.cos(theta), rx * Math.sin(theta));
  if (denom > 1e-9) {
    return (rx * ry) / denom;
  }
  return Math.min(rx, ry);
}

function measureBaseEdgeInches(
  profileA: UnitProfile,
  stateA: UnitState,
  profileB: UnitProfile,
  stateB: UnitState
): number {
  if (profileA.id === profileB.id) {
    return 0;
  }

  const dx = stateB.x - stateA.x;
  const dy = stateB.y - stateA.y;
  const dz = stateB.z - stateA.z;
  const radiusA = directionalRadiusInches(profileA.base, stateA.rot, dx, dy);
  const radiusB = directionalRadiusInches(profileB.base, stateB.rot, -dx, -dy);
  const gap2D = Math.max(0, Math.hypot(dx, dy) - radiusA - radiusB);

  if (Math.abs(dz) < 1e-6) {
    return gap2D;
  }
  return Math.hypot(gap2D, dz);
}

function isAlive(
  uState: UnitState | undefined,
  statusFlags: readonly StatusFlagDef[]
): uState is UnitState {
  if (!uState || uState.flags.includes("ooa")) {
    return false;
  }
  return !statusFlags.some((flag) => flag.nonBlocking && uState.flags.includes(flag.id));
}

function collectTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  const names = new Set<string>();

  const pushToken = (id?: string, name?: string) => {
    if (id) {
      const lowered = normId(id);
      if (lowered) {
        ids.add(lowered);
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

  const catModel =
    profile.modelId && catalog ? resolveCatalogModel(catalog, profile.modelId) : undefined;
  if (catModel && catalog) {
    for (const abilityId of catModel.abilityIds ?? []) {
      const isUnpurchasedPaidUpgrade =
        PAID_UNIT_UPGRADE_ID_SET.has(abilityId.toLowerCase()) &&
        !isUnitUpgradePurchased(profile, abilityId, catalog);
      if (isUnpurchasedPaidUpgrade) {
        continue;
      }
      pushToken(abilityId, catalog.abilities[abilityId]?.name);
    }
    for (const equipId of catModel.innateEquipment ?? []) {
      const canonicalId = resolveCanonicalEquipmentId(catalog, equipId) ?? equipId;
      pushToken(equipId, catalog.equipment[canonicalId]?.name);
      pushToken(canonicalId);
    }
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
  for (const upgradeId of profile.purchasedUpgrades ?? []) {
    pushToken(upgradeId, upgradeId);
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
  }

  return { ids, names };
}

function hasToken(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  ids: readonly string[],
  names: readonly string[]
): boolean {
  const bag = collectTokens(profile, catalog);
  return ids.some((id) => bag.ids.has(id)) || names.some((name) => bag.names.has(name));
}

function findNearestMatch(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  refProfile: UnitProfile,
  refState: UnitState,
  radiusInches: number,
  predicate: (candidate: UnitProfile, candidateState: UnitState) => boolean
): NearestMatch | null {
  let best: NearestMatch | null = null;

  for (const candidate of state.rosters[side].profiles) {
    const candidateState = state.units[candidate.id];
    if (!isAlive(candidateState, ruleset.statusFlags)) {
      continue;
    }
    if (!predicate(candidate, candidateState)) {
      continue;
    }

    const gapInches = measureBaseEdgeInches(refProfile, refState, candidate, candidateState);
    if (gapInches <= radiusInches + 1e-6 && (!best || gapInches < best.gapInches)) {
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

/* ============================================================================
 * Unit Trait, Equipment, Plague Knight Rank & Great Hunger Strain Predicates
 * ========================================================================== */

export function unitHasDiseaseCarrier(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_diseasecarrier"], ["disease carrier"]);
}

export function unitHasBrokenCrown(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_brokencrown"], ["broken crown"]);
}

export function unitHasUrnOfBitterAshes(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_urnofthebitterashes"],
    ["urn of the bitter ashes", "urn of bitter ashes"]
  );
}

export function unitHasCompoundEyesHelmet(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_compoundeyeshelmet"], ["compound eyes helmet"]);
}

export function unitHasFrighteningSpeed(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_frighteningspeed"], ["frightening speed"]);
}

export function unitHasFrenziedFollowers(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_frenziedfollowers"], ["frenzied followers"]);
}

export function unitHasOverwhelmingHorde(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_overwhelminghorde"], ["overwhelming horde"]);
}

export function unitHasGluttonousHorde(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_gluttonoushorde"], ["gluttonous horde"]);
}

export function unitHasCorpulent(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_corpulent"], ["corpulent"]);
}

export function unitHasAbsorb(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "") === "md_amalgam") {
    return true;
  }
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_amalgam") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_absorb"], ["absorb"]);
}

export function unitHasUnstoppable(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "") === "md_amalgam") {
    return true;
  }
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_amalgam") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_unstoppable"], ["unstoppable"]);
}

/**
 * Unstoppable (Amalgam, Black Grail p. 16): Enemy models mounted on a base of
 * `<= 32mm` cannot make Free Strikes against an Amalgam.
 */
export function isEnemyBlockedFromFreeStrikeByUnstoppable(
  attackerProfile: UnitProfile,
  targetProfile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitHasUnstoppable(targetProfile, catalog)) {
    return false;
  }
  return baseMaxMm(attackerProfile.base) <= 32 + 1e-3;
}

/**
 * Unstoppable (Amalgam, Black Grail p. 16): An Amalgam can take a standard
 * `Move` or `Charge` ACTION while engaged if every enemy model within `1"` is
 * mounted on a base of `<= 32mm`.
 */
export function canUnstoppableUnitIgnoreEngagement(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  engagedEnemyIds: readonly string[]
): boolean {
  if (engagedEnemyIds.length === 0) {
    return false;
  }
  const profile = findProfile(state, unitId);
  if (!profile || !unitHasUnstoppable(profile, ruleset.catalog)) {
    return false;
  }
  for (const enemyId of engagedEnemyIds) {
    const enemyProf = findProfile(state, enemyId);
    if (!enemyProf) {
      return false;
    }
    if (baseMaxMm(enemyProf.base) > 32 + 1e-3) {
      return false;
    }
  }
  return true;
}

/**
 * Absorb (Amalgam, Black Grail p. 16): Whenever ANY model (friend or foe) within
 * `1"` base-edge of a live Amalgam is taken Out of Action, remove `1` Blood Marker
 * from the Amalgam (unless blocked by opponent Disturbing Presence), and if the
 * OoA model is on a `>= 40mm` base and the Amalgam's `TOUGH` was spent, refresh `TOUGH`.
 */
export function evaluateAmalgamAbsorbTriggers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  ooaUnitId: string;
  ooaProfile: UnitProfile;
  ooaState: UnitState;
  extraBloodDeltaByUnit?: ReadonlyMap<string, number>;
  isBloodRemovalBlockedForUnit?: (unitId: string) => boolean;
}): AmalgamAbsorbTriggerResult[] {
  const { state, ruleset, ooaUnitId, ooaProfile, ooaState } = input;
  const ooaIsLarge = baseMaxMm(ooaProfile.base) >= 40 - 1e-3;
  const results: AmalgamAbsorbTriggerResult[] = [];

  for (const side of ["south", "north"] as const) {
    for (const candidate of state.rosters[side].profiles) {
      if (candidate.id === ooaUnitId) {
        continue;
      }
      const candState = state.units[candidate.id];
      if (!isAlive(candState, ruleset.statusFlags)) {
        continue;
      }
      if (!unitHasAbsorb(candidate, ruleset.catalog)) {
        continue;
      }
      if (measureBaseEdgeInches(ooaProfile, ooaState, candidate, candState) > 1.0 + 1e-6) {
        continue;
      }

      const curBlood = Math.max(
        0,
        (candState.markers.blood ?? 0) + (input.extraBloodDeltaByUnit?.get(candidate.id) ?? 0)
      );
      const blocked = Boolean(input.isBloodRemovalBlockedForUnit?.(candidate.id));
      const bloodHeal = curBlood >= 1 && !blocked ? 1 : 0;
      const bloodBlockedByDisturbingPresence = curBlood >= 1 && blocked;
      const refreshTough = ooaIsLarge && candState.flags.includes("tough_spent");

      if (bloodHeal > 0 || bloodBlockedByDisturbingPresence || refreshTough) {
        results.push({
          amalgamId: candidate.id,
          code: candidate.code,
          name: candidate.name,
          bloodHeal,
          bloodBlockedByDisturbingPresence,
          refreshTough,
        });
      }
    }
  }

  return results;
}

export function unitHasParasiteHost(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_parasitehost", "ab_parasitictick"], ["parasite host"]);
}

export function unitHasMoreWormThanMan(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "") === "md_corpseguard_husk") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_morewormthanman"], ["more worm than man"]);
}

export function unitHasInfectedProboscis(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_infectedproboscis"], ["infected proboscis"]);
}

export function unitHasBeelzebubsTouch(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["ab_beelzebubstouch"],
    ["beelzebub s touch", "beelzebubs touch"]
  );
}

export function unitHasCrushingBlows(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_crushingblows"], ["crushing blows"]);
}

export function unitHasPestilent(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["ab_pestilent"], ["pestilent"]);
}

export function unitHasGnashingAndTearing(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["ab_gnashingandtearing", "ab_gnashingandwailing"],
    ["gnashing and tearing"]
  );
}

export function unitHasTeethAndClaws(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "").startsWith("md_houndsoftheblackgrail")) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_teethandclaws"], ["teeth and claws", "teeth claws"]);
}

export function unitHasButcherBayonet(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_butcherbayonet"], ["butcher bayonet"]);
}

export function unitHasPlagueAlmoner(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_plagueknightrankplaguealmoner"], ["plague almoner"]);
}

export function unitHasKnightOfTwinCleavers(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_plagueknightrankofferocity"],
    ["knight of twin cleavers"]
  );
}

export function unitHasRottenCutters(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_strain_rottencutters"], ["rotten cutters"]);
}

export function unitHasTapewormThrong(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_strain_tapewormthrong"], ["tapeworm throng"]);
}

export function unitHasHellflyHost(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_strain_hellflyhost", "up_hellflyhost"],
    ["hellfly host"]
  );
}

export function unitHasHellflyHostFavoured(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_hellflyhostfavoured", "ab_hellflyhostfavoured"],
    ["hellfly host favoured", "hellfly host favored"]
  );
}

/**
 * Hellfly Host (Grail Compendium p. 13 / Great Hunger p. 11) removes `Undead Fortitude`
 * unless `Hellfly Host Favoured` (Blessings of Beelzebub) restores it.
 */
export function shouldHideUndeadFortitude(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitHasHellflyHost(profile, catalog) &&
    !unitHasHellflyHostFavoured(profile, catalog)
  );
}

/**
 * Lists Black Grail subfaction recruitment abilities granted by variant entries
 * (currently Great Hunger Desiccated Husk `More Worm Than Man` replacing `Bodyguard`).
 */
export function listBlackGrailSubfactionGrantedUnitAbilities(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): SubfactionGrantedUnitAbility[] {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const baseModelId = resolveBaseArchetypeModelId(catalog, profile);
  const isGreatHungerHusk =
    unitHasMoreWormThanMan(profile, catalog) ||
    (effectiveFactionId === "fc_cultoftheblackgrail_fv_thegreathunger" &&
      baseModelId === "md_corpseguard");

  if (!isGreatHungerHusk) {
    return [];
  }

  return [
    {
      id: "ab_morewormthanman",
      name: "More Worm Than Man",
      rulesText:
        "Replaces Bodyguard: opponents cannot spend this Desiccated Husk's Infection Markers except to convert an Injury Roll into a Bloodbath.",
      replacesIds: ["ab_bodyguard"],
      replacesNames: ["bodyguard"],
      scripted: true,
    },
  ];
}

export function unitHasLeechGrip(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_strain_leechgrip"], ["leech grip"]);
}

export function unitHasLockjawBite(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_strain_lockjawbite"], ["lockjaw bite"]);
}

export function unitHasPapillalHide(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_strain_papillalhide"], ["papillal hide"]);
}

export function unitHasUnendingStarvation(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_unendingstarvation", "up_strain_unendingstarvation"],
    ["unending starvation"]
  );
}

export function unitHasInfestedCarcasses(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (catalog && isUnitUpgradePurchased(profile, "ab_infestedcarcasses", catalog)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_infestedcarcasses", "up_infestedcarcasses"],
    ["infested carcasses"]
  );
}

export function unitHasMaddeningBuzzing(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (catalog && isUnitUpgradePurchased(profile, "ab_maddeningbuzzing", catalog)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_maddeningbuzzing", "up_maddeningbuzzing", "ab_maddeningbuzz", "up_maddeningbuzz"],
    ["maddening buzzing", "maddening buzz"]
  );
}

/* ============================================================================
 * Unarmed / Innate Melee Profiles & Extra Melee Keywords
 * ========================================================================== */

export function resolveBlackGrailInnateMeleeProfile(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  chargedThisActivation: boolean
): BlackGrailInnateMeleeProfile | null {
  if (unitHasInfectedProboscis(profile, catalog)) {
    return {
      id: "ab_infectedproboscis",
      name: "Infected Proboscis",
      keywords: ["INFECTION MARKERS"],
      rulesText:
        "Unarmed Melee with INFECTION MARKERS; removes 1 Blood from Herald on placing Infection.",
    };
  }
  if (unitHasPestilent(profile, catalog)) {
    return {
      id: "ab_pestilent",
      name: "Pestilent Claws",
      keywords: ["INFECTION MARKERS", "CRITICAL"],
      rulesText: "Unarmed Melee with INFECTION MARKERS and CRITICAL (+1 extra Infection).",
    };
  }
  if (unitHasGnashingAndTearing(profile, catalog)) {
    const cleaveKeyword = chargedThisActivation ? "CLEAVE 3" : "CLEAVE 2";
    return {
      id: "ab_gnashingandtearing",
      name: "Gnashing and Tearing",
      keywords: ["+1 INJURY DICE", "INFECTION MARKERS", cleaveKeyword],
      rulesText: `Unarmed Melee with +1 INJURY DICE, INFECTION MARKERS, and ${cleaveKeyword}.`,
    };
  }
  if (unitHasGluttonousHorde(profile, catalog)) {
    return {
      id: "ab_gluttonoushorde",
      name: "Gluttonous Horde",
      keywords: ["CRITICAL"],
      rulesText: 'Unarmed Melee with CRITICAL (+1D per other friendly model within 3").',
    };
  }
  if (unitHasOverwhelmingHorde(profile, catalog)) {
    return {
      id: "ab_overwhelminghorde",
      name: "Overwhelming Horde",
      keywords: [],
      rulesText: 'Unarmed Melee (+1D per other friendly model within 3").',
    };
  }
  if (unitHasTeethAndClaws(profile, catalog)) {
    return {
      id: "ab_teethandclaws",
      name: "Teeth & Claws",
      keywords: [],
      rulesText: "Penalty-free unarmed Melee Attack.",
    };
  }
  return null;
}

export function collectBlackGrailExtraMeleeKeywords(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  itemId: string
): string[] {
  const keywords: string[] = [];
  if (unitHasInfestedCarcasses(profile, catalog) || normId(itemId) === "eq_gluttonousarsenal") {
    keywords.push("INFECTION MARKERS");
  }
  if (unitHasMoreWormThanMan(profile, catalog)) {
    keywords.push("CRITICAL");
  }
  if (unitHasRottenCutters(profile, catalog)) {
    keywords.push("CLEAVE 2");
  }
  if (unitHasKnightOfTwinCleavers(profile, catalog)) {
    keywords.push("SHRAPNEL");
  }
  return keywords;
}

export function attackInflictsInfectionMarkers(
  sourceId: string,
  hasInfectionKeyword: boolean,
  isCrit: boolean
): boolean {
  if (hasInfectionKeyword) {
    return true;
  }
  return normId(sourceId) === "eq_infestedrifle" && isCrit;
}

export function isPestilentFangMeleeAttack(sourceId: string, isMelee: boolean): boolean {
  return isMelee && normId(sourceId) === "eq_pestilentfang";
}

/* ============================================================================
 * Activation-Start Ticks & Retreat Triggers
 * ========================================================================== */

export function evaluateBlackGrailActivationStartTicks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): BlackGrailStartTick[] {
  const profile = findProfile(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags)) {
    return [];
  }

  const enemySide = oppSideOf(profile.side);
  const ticks: BlackGrailStartTick[] = [];

  const hound = findNearestMatch(
    state,
    ruleset,
    enemySide,
    profile,
    unitState,
    1.0,
    (opponent) => unitHasDiseaseCarrier(opponent, ruleset.catalog)
  );
  if (hound) {
    ticks.push({
      key: "disease_carrier",
      unitId,
      markerId: "infection",
      delta: 1,
      label: `+1 Infection (Disease Carrier ≤1" [${hound.code}])`,
      detail: `Activated within 1" of enemy Grail Hound [${hound.code}] ${hound.name}.`,
    });
  }

  if (unitHasBrokenCrown(profile, ruleset.catalog)) {
    for (const opponent of state.rosters[enemySide].profiles) {
      const oppState = state.units[opponent.id];
      if (!isAlive(oppState, ruleset.statusFlags)) {
        continue;
      }
      if (measureBaseEdgeInches(profile, unitState, opponent, oppState) > 1.0 + 1e-6) {
        continue;
      }
      ticks.push({
        key: `broken_crown_${opponent.id}`,
        unitId: opponent.id,
        markerId: "infection",
        delta: 1,
        label: `+1 Infection → [${opponent.code}] (Broken Crown ≤1")`,
        detail: `Locus of Despair placed 1 Infection Marker on enemy [${opponent.code}] ${opponent.name} within 1".`,
      });
    }
  }

  return ticks;
}

export function evaluateBlackGrailRetreatMarkers(
  state: MatchState,
  ruleset: RulesetConstants,
  retreatingUnitId: string
): { bloodDelta: number; infectionDelta: number; notes: string[] } {
  const profile = findProfile(state, retreatingUnitId);
  const unitState = state.units[retreatingUnitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags)) {
    return { bloodDelta: 0, infectionDelta: 0, notes: [] };
  }

  let bloodDelta = 0;
  let infectionDelta = 0;
  const notes: string[] = [];

  for (const opponent of state.rosters[oppSideOf(profile.side)].profiles) {
    const oppState = state.units[opponent.id];
    if (!isAlive(oppState, ruleset.statusFlags)) {
      continue;
    }
    if (measureBaseEdgeInches(profile, unitState, opponent, oppState) > 1.0 + 1e-6) {
      continue;
    }

    if (unitHasLeechGrip(opponent, ruleset.catalog)) {
      bloodDelta += 1;
      notes.push(`Leech Grip ([${opponent.code}]): +1 Blood`);
    }
    if (unitHasLockjawBite(opponent, ruleset.catalog)) {
      infectionDelta += 1;
      notes.push(`Lockjaw Bite ([${opponent.code}]): +1 Infection`);
    }
  }

  return { bloodDelta, infectionDelta, notes };
}

/* ============================================================================
 * Radial Auras, Baked-Stat Guard & Combat / Dash / Injury Modifiers
 * ========================================================================== */

export function findOpposingMaddeningBuzzingBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearestMatch | null {
  const profile = findProfile(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags)) {
    return null;
  }
  return findNearestMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    8.0,
    (opponent) => unitHasMaddeningBuzzing(opponent, ruleset.catalog)
  );
}

export function findFriendlyButcherBayonetBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearestMatch | null {
  const profile = findProfile(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags)) {
    return null;
  }
  return findNearestMatch(
    state,
    ruleset,
    profile.side,
    profile,
    unitState,
    3.0,
    (friend) => unitHasButcherBayonet(friend, ruleset.catalog)
  );
}

export function evaluateBlackGrailDashModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { diceMod: number; badges: string[] } {
  const profile = findProfile(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags)) {
    return { diceMod: 0, badges: [] };
  }

  let diceMod = 0;
  const badges: string[] = [];

  if (unitHasFrighteningSpeed(profile, ruleset.catalog)) {
    diceMod += 1;
    badges.push("🐕 Frightening Speed +1D");
  }

  const hag = findNearestMatch(
    state,
    ruleset,
    profile.side,
    profile,
    unitState,
    8.0,
    (friend) => unitHasFrenziedFollowers(friend, ruleset.catalog)
  );
  if (hag) {
    diceMod += 1;
    badges.push(`🪰 Frenzied Followers (≤8" [${hag.code}]) +1D`);
  }

  return { diceMod, badges };
}

export function isCompoundEyesRangedStatBaked(
  profile: UnitProfile,
  catalog: RulesetCatalog,
  currentRangedStat: number | null
): boolean {
  if (currentRangedStat === null || !unitHasCompoundEyesHelmet(profile, catalog)) {
    return false;
  }

  const catModel = resolveCatalogModel(catalog, profile.modelId);
  let injuryPenalty = 0;
  let advancementBonus = 0;

  for (const injury of profile.loadout?.injuries ?? []) {
    const lowered = normId(injury.id);
    if (
      lowered === "in_lostaneye" ||
      lowered === "in_lostan" ||
      /^lost an eye\b/i.test(injury.name)
    ) {
      const countMatch = injury.name.match(/\((?:x|×)(\d+)\)/i);
      const count = countMatch ? Math.max(1, Number.parseInt(countMatch[1], 10)) : 1;
      injuryPenalty += count;
    }
  }

  for (const advancement of profile.loadout?.advancements ?? []) {
    const lowered = normId(advancement.id);
    if (
      lowered === "sk_rangedproficiency" ||
      lowered === "sk_marksman" ||
      /^ranged proficiency\b/i.test(advancement.name)
    ) {
      const countMatch = advancement.name.match(/\((?:x|×)(\d+)\)/i);
      const count = countMatch ? Math.max(1, Number.parseInt(countMatch[1], 10)) : 1;
      advancementBonus += count;
    }
  }

  const hasCompanionOfTheFly = hasToken(
    profile,
    catalog,
    ["up_plagueknightrankcompanionofthefly"],
    ["knight companion of the fly"]
  );
  const catalogMelee = catModel?.meleeDice ?? 0;
  const effectiveMelee = profile.stats?.meleeDice ?? profile.meleeDice ?? catalogMelee;
  const companionRangedBonus = hasCompanionOfTheFly && effectiveMelee <= catalogMelee ? 1 : 0;

  const expectedUnbakedRanged =
    (catModel?.rangedDice ?? 0) - injuryPenalty + advancementBonus + companionRangedBonus;
  return currentRangedStat > expectedUnbakedRanged;
}

export function evaluateBlackGrailAttackActionModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  isLongRange: boolean;
  attackerBaseRangedStat?: number | null;
}): { terms: BlackGrailModifierTerm[]; stripBakedCompoundEyesFromBaseStat: boolean } {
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
    isLongRange,
  } = input;

  const terms: BlackGrailModifierTerm[] = [];
  let stripBakedCompoundEyesFromBaseStat = false;

  if (isRangedAttack && unitHasCompoundEyesHelmet(attackerProfile, ruleset.catalog)) {
    stripBakedCompoundEyesFromBaseStat = isCompoundEyesRangedStatBaked(
      attackerProfile,
      ruleset.catalog,
      input.attackerBaseRangedStat ?? null
    );
    terms.push({ label: "Compound Eyes Helmet", value: 1 });
  }

  if (isRangedAttack && targetProfile && targetState) {
    const southUrnBearer = findNearestMatch(
      state,
      ruleset,
      "south",
      targetProfile,
      targetState,
      3.0,
      (unit) => unitHasUrnOfBitterAshes(unit, ruleset.catalog)
    );
    const urnBearer =
      southUrnBearer ??
      findNearestMatch(state, ruleset, "north", targetProfile, targetState, 3.0, (unit) =>
        unitHasUrnOfBitterAshes(unit, ruleset.catalog)
      );
    if (urnBearer) {
      terms.push({ label: `Urn of Bitter Ashes (≤3" [${urnBearer.code}])`, value: -1 });
    }

    if (!isLongRange && unitHasTapewormThrong(targetProfile, ruleset.catalog)) {
      const attackerFactionId = resolveUnitEffectiveFactionId(
        state,
        ruleset.catalog,
        attackerProfile
      );
      const attackerKeywords = resolveEffectiveUnitKeywords(
        state,
        ruleset.catalog,
        attackerFactionId,
        attackerProfile
      );
      if (!attackerKeywords.has("NEGATE FEAR")) {
        terms.push({ label: "Tapeworm Throng (Short Range)", value: -1 });
      }
    }
  }

  const isTrueMelee = isMeleeAttack && !isTorture;
  const hasHordeTrait =
    unitHasOverwhelmingHorde(attackerProfile, ruleset.catalog) ||
    unitHasGluttonousHorde(attackerProfile, ruleset.catalog);
  if (isTrueMelee && hasHordeTrait) {
    let nearbyAllies = 0;
    for (const friend of state.rosters[attackerProfile.side].profiles) {
      if (friend.id === attackerProfile.id) {
        continue;
      }
      const friendState = state.units[friend.id];
      if (
        isAlive(friendState, ruleset.statusFlags) &&
        measureBaseEdgeInches(attackerProfile, attackerState, friend, friendState) <= 3.0 + 1e-6
      ) {
        nearbyAllies += 1;
      }
    }
    if (nearbyAllies > 0) {
      const traitName = unitHasGluttonousHorde(attackerProfile, ruleset.catalog)
        ? "Gluttonous Horde"
        : "Overwhelming Horde";
      const noun = nearbyAllies === 1 ? "ally" : "allies";
      terms.push({ label: `${traitName} (${nearbyAllies} ${noun} ≤3")`, value: nearbyAllies });
    }
  }

  return { terms, stripBakedCompoundEyesFromBaseStat };
}

export function evaluateBlackGrailInjuryModifiers(
  targetProfile: UnitProfile,
  catalog?: RulesetCatalog
): BlackGrailModifierTerm[] {
  if (!unitHasCorpulent(targetProfile, catalog)) {
    return [];
  }
  return [{ label: "Corpulent", value: -2 }];
}

export function getBlackGrailBloodbathDiscount(
  attackerProfile: UnitProfile,
  catalog?: RulesetCatalog
): number {
  return unitHasPlagueAlmoner(attackerProfile, catalog) ? 1 : 0;
}

/* ============================================================================
 * Blood + Infection Combined Spending & More Worm Than Man / Ruinous Masticating
 * ========================================================================== */

/**
 * Cockroach Vitality / Mendelist Chemicals (Rulebook Campaign Skills):
 * Opponents cannot spend this model's BLOOD MARKERS for `+1 INJURY DICE`
 * (they may still spend them to convert an Injury Roll into a Bloodbath).
 */
export function unitHasBloodExtraInjurySpendBlocker(
  profile: UnitProfile,
  _catalog?: RulesetCatalog
): boolean {
  const advs = profile.loadout?.advancements;
  if (advs && advs.length > 0) {
    for (let i = 0; i < advs.length; i++) {
      const lid = normId(advs[i].id);
      if (lid === "sk_cockroachvitality" || lid === "sk_mendelistchemicals") {
        return true;
      }
      const nm = normName(advs[i].name);
      if (nm === "cockroach vitality" || nm === "mendelist chemicals") {
        return true;
      }
    }
  }
  const abs = profile.loadout?.abilities;
  if (abs && abs.length > 0) {
    for (let i = 0; i < abs.length; i++) {
      const lid = normId(abs[i].id);
      if (lid === "sk_cockroachvitality" || lid === "sk_mendelistchemicals") {
        return true;
      }
    }
  }
  return false;
}

/**
 * Ruinous Masticating (The Great Hunger p. 6 — Eternal Appetence Turn Effect):
 * While active for a Great Hunger model with `2+ INFECTION MARKERS`, opponents
 * cannot spend its Infection Markers to add `-DICE` to its Melee Attack rolls.
 */
export function unitHasRuinousMasticatingActive(
  state: MatchState | null | undefined,
  profile: UnitProfile,
  uState: UnitState,
  catalog?: RulesetCatalog
): boolean {
  const rawInfection = Math.max(0, Math.round(uState.markers.infection ?? 0));
  if (rawInfection < 2) {
    return false;
  }
  if (uState.flags.includes("ruinous_masticating")) {
    return true;
  }
  if (
    state?.activeActivation?.unitId === profile.id &&
    state.activeActivation.appliedTriggers.includes("ruinous_masticating")
  ) {
    return true;
  }
  if ((state?.sidePools?.[profile.side]?.ruinous_masticating ?? 0) > 0) {
    const effFid = catalog
      ? resolveUnitEffectiveFactionId(state ?? null, catalog, profile)
      : profile.factionId;
    if (effFid === "fc_cultoftheblackgrail_fv_thegreathunger") {
      return true;
    }
  }
  return hasToken(
    profile,
    catalog,
    ["rl_ruinousmasticating", "ab_ruinousmasticating"],
    ["ruinous masticating"]
  );
}

export function getOpponentSpendableSuccessRollPools(input: {
  state?: MatchState | null;
  profile: UnitProfile;
  uState: UnitState;
  catalog?: RulesetCatalog;
  isMeleeAttack?: boolean;
  isBloodBlocked?: boolean;
}): OpponentSuccessRollMarkerPools {
  const rawBlood = Math.max(0, Math.round(input.uState.markers.blood ?? 0));
  const rawInfection = Math.max(0, Math.round(input.uState.markers.infection ?? 0));
  const bloodBlockedReason = input.isBloodBlocked
    ? "Opponents cannot spend Blood Markers to penalize this roll."
    : null;
  const bloodMax = input.isBloodBlocked ? 0 : rawBlood;

  let infectionMax = input.isBloodBlocked ? 0 : rawInfection;
  let infectionBlockedReason: string | null = input.isBloodBlocked
    ? bloodBlockedReason
    : null;

  if (rawInfection > 0 && unitHasMoreWormThanMan(input.profile, input.catalog)) {
    infectionMax = 0;
    infectionBlockedReason =
      "More Worm Than Man: opponents cannot spend a Desiccated Husk's Infection Markers except for Bloodbath.";
  } else if (
    input.isMeleeAttack &&
    rawInfection >= 2 &&
    unitHasRuinousMasticatingActive(input.state, input.profile, input.uState, input.catalog)
  ) {
    infectionMax = 0;
    infectionBlockedReason =
      "Ruinous Masticating: opponents cannot spend Infection Markers for -DICE on Melee Attacks while this model has 2+ Infection.";
  }

  return {
    rawBlood,
    rawInfection,
    bloodMax,
    infectionMax,
    bloodBlockedReason,
    infectionBlockedReason,
  };
}

/**
 * Resolves opponent `-1D` Blood & Infection Marker spends on a Success Roll:
 * - When `requestedInfection` is explicitly provided (`!== undefined`), Blood and Infection
 *   are clamped independently to their own pools (`0..bloodMax`, `0..infectionMax`).
 * - When `requestedInfection` is omitted (`undefined`, legacy callers), `requestedBlood`
 *   draws Blood first and spills any remainder into `infectionMax`.
 * - Gluttony `Overindulgence` forces spending maximum **BLOOD MARKERS** specifically
 *   whenever any Blood Marker is spent (never forcing Infection Markers).
 */
export function resolveOpponentSuccessRollMarkerSpend(input: {
  pools: OpponentSuccessRollMarkerPools;
  requestedBlood?: number;
  requestedInfection?: number;
  oppHasOverindulgence?: boolean;
}): MarkerSpendSplit {
  const { pools, oppHasOverindulgence = false } = input;
  const rawReqBlood = Math.max(0, Math.round(input.requestedBlood ?? 0));

  if (input.requestedInfection !== undefined) {
    const reqInf = Math.max(0, Math.round(input.requestedInfection));
    const bloodSpent =
      oppHasOverindulgence && rawReqBlood >= 1 && pools.bloodMax > 0
        ? pools.bloodMax
        : Math.min(pools.bloodMax, rawReqBlood);
    const infectionSpent = Math.min(pools.infectionMax, reqInf);
    return { bloodSpent, infectionSpent };
  }

  // Legacy single-pool caller (requestedInfection omitted)
  const totalMax = pools.bloodMax + pools.infectionMax;
  const clampedTotal =
    oppHasOverindulgence && rawReqBlood >= 1 && pools.bloodMax > 0
      ? Math.max(pools.bloodMax, Math.min(totalMax, rawReqBlood))
      : Math.min(totalMax, rawReqBlood);
  const bloodSpent = Math.min(pools.bloodMax, clampedTotal);
  const infectionSpent = Math.min(pools.infectionMax, Math.max(0, clampedTotal - bloodSpent));
  return { bloodSpent, infectionSpent };
}

export function getOpponentSpendableSuccessRollMax(
  profile: UnitProfile,
  uState: UnitState,
  catalog?: RulesetCatalog
): number {
  const pools = getOpponentSpendableSuccessRollPools({ profile, uState, catalog });
  return pools.bloodMax + pools.infectionMax;
}

export function getTargetInjuryMarkerPool(
  profile: UnitProfile,
  uState: UnitState,
  catalog: RulesetCatalog | undefined,
  bloodbathCost: number,
  useBloodbath: boolean
): TargetInjuryMarkerPool {
  const blood = Math.max(0, Math.round(uState.markers.blood ?? 0));
  const infection = Math.max(0, Math.round(uState.markers.infection ?? 0));
  const totalForBloodbath = blood + infection;
  const bloodbathAvailable = totalForBloodbath >= bloodbathCost;
  const hasMoreWorm = infection > 0 && unitHasMoreWormThanMan(profile, catalog);
  const bloodExtraBlocked = blood > 0 && unitHasBloodExtraInjurySpendBlocker(profile, catalog);

  let bloodForBloodbath = 0;
  let infectionForBloodbath = 0;
  if (useBloodbath && bloodbathAvailable) {
    if (hasMoreWorm) {
      // Desiccated Husk (`More Worm Than Man`): Infection can only fuel Bloodbath, so spend
      // Infection toward Bloodbath first and preserve Blood for optional `+1 InjD`.
      infectionForBloodbath = Math.min(infection, bloodbathCost);
      bloodForBloodbath = Math.min(blood, Math.max(0, bloodbathCost - infectionForBloodbath));
    } else {
      // Default: allocate Bloodbath from non-ticking Blood first, then Infection for remainder.
      bloodForBloodbath = Math.min(blood, bloodbathCost);
      infectionForBloodbath = Math.min(infection, Math.max(0, bloodbathCost - bloodForBloodbath));
    }
  }

  const remainingBlood = Math.max(0, blood - bloodForBloodbath);
  const remainingInfection = Math.max(0, infection - infectionForBloodbath);
  const maxExtraBloodDice = bloodExtraBlocked ? 0 : remainingBlood;
  const maxExtraInfectionDice = hasMoreWorm ? 0 : remainingInfection;
  const maxExtraDice = maxExtraBloodDice + maxExtraInfectionDice;
  const effectiveEngineBloodPool =
    useBloodbath && bloodbathAvailable ? bloodbathCost + maxExtraDice : maxExtraDice;

  return {
    blood,
    infection,
    totalForBloodbath,
    bloodbathAvailable,
    bloodForBloodbath,
    infectionForBloodbath,
    maxExtraBloodDice,
    maxExtraInfectionDice,
    maxExtraDice,
    effectiveEngineBloodPool,
    bloodExtraBlocked,
    infectionExtraBlocked: hasMoreWorm,
  };
}

/**
 * Resolves target Injury marker spends (`Bloodbath` + extra `+1 InjD` Blood & Infection):
 * - When `requestedInfection` is explicitly provided (`!== undefined`), extra Blood and
 *   extra Infection clamp independently to `pool.maxExtraBloodDice` and `pool.maxExtraInfectionDice`.
 * - When `requestedInfection` is omitted (legacy callers), `requestedBlood` draws extra Blood
 *   first and spills any remainder into `pool.maxExtraInfectionDice`.
 * - Gluttony `Overindulgence` forces spending maximum **BLOOD MARKERS** specifically
 *   whenever Bloodbath or any Blood spend is chosen (never forcing Infection Markers).
 */
export function resolveTargetInjuryMarkerSpend(input: {
  pool: TargetInjuryMarkerPool;
  usedBloodbath: boolean;
  requestedBlood?: number;
  requestedInfection?: number;
  attackerHasOverindulgence?: boolean;
}): ResolvedTargetInjuryMarkerSpend {
  const { pool, usedBloodbath, attackerHasOverindulgence = false } = input;
  const bbBlood = usedBloodbath ? pool.bloodForBloodbath : 0;
  const bbInfection = usedBloodbath ? pool.infectionForBloodbath : 0;
  const rawReqBlood = Math.max(0, Math.round(input.requestedBlood ?? 0));

  let extraBloodSpent = 0;
  let extraInfectionSpent = 0;

  if (input.requestedInfection !== undefined) {
    const rawReqInf = Math.max(0, Math.round(input.requestedInfection));
    extraBloodSpent =
      attackerHasOverindulgence &&
      (usedBloodbath || rawReqBlood >= 1) &&
      pool.maxExtraBloodDice > 0
        ? pool.maxExtraBloodDice
        : Math.min(pool.maxExtraBloodDice, rawReqBlood);
    extraInfectionSpent = Math.min(pool.maxExtraInfectionDice, rawReqInf);
  } else {
    // Legacy single-pool caller
    const forcedMinBlood =
      attackerHasOverindulgence &&
      (usedBloodbath || rawReqBlood >= 1) &&
      pool.maxExtraBloodDice > 0
        ? pool.maxExtraBloodDice
        : 0;
    const clampedTotal = Math.max(
      forcedMinBlood,
      Math.min(pool.maxExtraDice, rawReqBlood)
    );
    extraBloodSpent = Math.min(pool.maxExtraBloodDice, clampedTotal);
    extraInfectionSpent = Math.min(
      pool.maxExtraInfectionDice,
      Math.max(0, clampedTotal - extraBloodSpent)
    );
  }

  return {
    extraBloodSpent,
    extraInfectionSpent,
    totalBloodSpent: Math.min(pool.blood, bbBlood + extraBloodSpent),
    totalInfectionSpent: Math.min(pool.infection, bbInfection + extraInfectionSpent),
    totalExtraDice: extraBloodSpent + extraInfectionSpent,
  };
}

export function formatBloodbathMixLabel(
  pool: TargetInjuryMarkerPool,
  bloodbathCost: number,
  bbDiceLabel: string
): string {
  const previewBbBlood = pool.bloodbathAvailable
    ? pool.infectionExtraBlocked
      ? Math.min(pool.blood, Math.max(0, bloodbathCost - Math.min(pool.infection, bloodbathCost)))
      : Math.min(pool.blood, bloodbathCost)
    : 0;
  const previewBbInf = pool.bloodbathAvailable
    ? Math.max(0, bloodbathCost - previewBbBlood)
    : 0;

  if (pool.bloodbathAvailable && previewBbBlood > 0 && previewBbInf > 0) {
    return `Bloodbath (${previewBbBlood}🩸+${previewBbInf}☣ → ${bbDiceLabel})`;
  }
  if (pool.bloodbathAvailable && previewBbInf > 0 && previewBbBlood === 0) {
    return `Bloodbath (${previewBbInf}☣ → ${bbDiceLabel})`;
  }
  return `Bloodbath (${bloodbathCost}/${pool.totalForBloodbath}→${bbDiceLabel})`;
}

/* ============================================================================
 * Post-Injury Melee Hooks
 * ========================================================================== */

export function evaluateBlackGrailPostInjuryHooks(input: {
  catalog?: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerCurrentBlood: number;
  attackerCurrentInfection: number;
  isMeleeAttack: boolean;
  isTorture: boolean;
  actionSourceId: string;
  bloodPlaced: number;
  infectionPlaced: number;
  skipParasiteHost?: boolean;
}): {
  extraTargetInfection: number;
  attackerBloodHeal: number;
  attackerInfectionHeal: number;
  notes: string[];
} {
  const {
    catalog,
    attackerProfile,
    isMeleeAttack,
    isTorture,
    actionSourceId,
    bloodPlaced,
    infectionPlaced,
    skipParasiteHost = false,
  } = input;

  if (!isMeleeAttack || isTorture) {
    return {
      extraTargetInfection: 0,
      attackerBloodHeal: 0,
      attackerInfectionHeal: 0,
      notes: [],
    };
  }

  let extraTargetInfection = 0;
  let attackerBloodHeal = 0;
  let attackerInfectionHeal = 0;
  const notes: string[] = [];

  if ((bloodPlaced > 0 || infectionPlaced > 0) && unitHasBeelzebubsTouch(attackerProfile, catalog)) {
    extraTargetInfection += 1;
    notes.push("Beelzebub's Touch: +1 extra Infection Marker");
  }
  if (infectionPlaced > 0 && unitHasPestilent(attackerProfile, catalog)) {
    extraTargetInfection += 1;
    notes.push("Pestilent: +1 extra Infection Marker");
  }
  if (bloodPlaced > 0 && isPestilentFangMeleeAttack(actionSourceId, isMeleeAttack)) {
    extraTargetInfection += 1;
    notes.push("Pestilent Fang (Gnashing Blow): +1 Infection Marker");
  }

  const totalInfectionPlaced = infectionPlaced + extraTargetInfection;
  let remainingBlood = Math.max(0, Math.round(input.attackerCurrentBlood));
  let remainingInfection = Math.max(0, Math.round(input.attackerCurrentInfection));

  if (
    totalInfectionPlaced > 0 &&
    remainingBlood > 0 &&
    unitHasInfectedProboscis(attackerProfile, catalog)
  ) {
    attackerBloodHeal += 1;
    remainingBlood -= 1;
    notes.push("Infected Proboscis: −1 Blood on Herald");
  }

  if (
    !skipParasiteHost &&
    (bloodPlaced > 0 || totalInfectionPlaced > 0) &&
    unitHasParasiteHost(attackerProfile, catalog)
  ) {
    if (remainingInfection > 0) {
      attackerInfectionHeal += 1;
      remainingInfection -= 1;
      notes.push("Parasite Host: −1 Infection on Corpse Guard");
    } else if (remainingBlood > 0) {
      attackerBloodHeal += 1;
      remainingBlood -= 1;
      notes.push("Parasite Host: −1 Blood on Corpse Guard");
    }
  }

  return {
    extraTargetInfection,
    attackerBloodHeal,
    attackerInfectionHeal,
    notes,
  };
}

/* ============================================================================
 * M8B.2: Dirge `Command Bereaved ACTION` & `Parasite Grenades`
 * ========================================================================== */

export function unitIsBereaved(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId ?? "");
  if (rawId === "md_grailthrall_bereaved") return true;
  if (normName(profile.name).includes("bereaved")) return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_grailthrall_bereaved") {
    return true;
  }
  return false;
}

export function unitHasCommandBereavedAction(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    hasToken(
      profile,
      catalog,
      ["ab_commandbereavedaction", "ab_commandbereaved", "rl_hegemonswill"],
      ["command bereaved", "command bereaved action", "hegemon s will"]
    )
  ) {
    return true;
  }
  const effFac = normId(resolveUnitEffectiveFactionId(state, catalog, profile) ?? "");
  const isDirge = effFac === "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon";
  if (!isDirge) return false;
  const rawId = normId(profile.modelId ?? "");
  const baseId = normId(resolveBaseArchetypeModelId(catalog, profile) ?? "");
  return (
    rawId === "md_plagueknight_executor" ||
    rawId === "md_plagueknight" ||
    baseId === "md_plagueknight"
  );
}

export function isParasiteGrenadesWeapon(
  sourceId: string | undefined | null,
  weaponName?: string | null
): boolean {
  const sid = normId(sourceId ?? "");
  if (sid === "eq_parasitegrenades") return true;
  return normName(weaponName ?? "").includes("parasite grenade");
}

export function unitHasParasiteGrenades(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_parasitegrenades"],
    ["parasite grenades", "parasite grenade"]
  );
}
