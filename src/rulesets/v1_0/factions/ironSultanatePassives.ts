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
import { unitHasMusicalInstrumentPassive } from "../passiveModifiers";

/* ============================================================================
 * The Iron Sultanate — Unified Book-Matched Leaf Module
 * Covers Base Iron Sultanate, Defenders of the Iron Wall, The House of Wisdom
 * (Takwin Homunculus / Sublime Gate), and Assassins of Alamut.
 * One-way leaf module: imports ONLY engine/types, ../index, ../loadoutRules,
 * and ../passiveModifiers (for shared cross-faction Musical Instrument).
 * ========================================================================== */

/* ============================================================================
 * Faction Constants, Co-Located Allowlists & Types
 * ========================================================================== */

export const IRON_SULTANATE_FACTION_IDS = {
  base: "fc_ironsultanate",
  alamut: "fc_ironsultanate_fv_assassinsofalamut",
  ironWall: "fc_ironsultanate_fv_defendersoftheironwall",
  houseOfWisdom: "fc_ironsultanate_fv_houseofwisdom",
} as const;

export const IRON_SULTANATE_SCRIPTED_IDS: readonly string[] = [
  "eq_alchemicalammunition",
  "eq_corrosiveammunition",
  "eq_alchemicalfire",
  "eq_alinbqkit",
  "eq_cloakofalamut",
  "eq_maridshovel",
  "eq_fireshield",
  "eq_ironwallkalkan",
  "ab_othismos",
  "ab_othismosaction",
  "eq_regimentalkasik",
  "eq_takwinanqbird",
  "eq_takwinanqabird",
  "eq_bannerofdesertwind",
  "eq_goldenkhanjar",
  "eq_kilij",
  "eq_titanzulfiqar",
  "eq_halberdgun",
  "eq_alaybozan",
  "ab_countercharge",
  "ab_martialprowess",
  "ab_mehteran",
  "ab_janissaryveteran",
  "ab_mubarizun",
  "ab_pin",
  "ab_prizespecimens",
  "ab_pummellingblows",
  "ab_trample",
  "ab_trampleaction",
  "rl_marksmanshipoftheironwall",
  "rl_siegejezzailteams",
  "rl_sappercorps",
  "rl_sapperscorps",
  "up_alchemicalformulae_additionalarm",
  "up_alchemicalformulae_regenerativetissue",
  "up_alchemicalformulae_startlingspeed",
  "up_alchemicalformulae_hypnoticeyes",
  "up_alchemicalformulae_elementalresistance",
  "up_alchemicalformulae_enslavedmind",
  "up_philosophypoetryandtheology",
  "ab_philosophypoetryandtheology",
  "up_schoolofmedicine",
  "ab_schoolofmedicine",
  "up_alchemicalformulae_secretsoftakwin",
  "up_secretsoftakwin",
  "ab_secretsoftakwin",
  "up_cartographyandgeometry",
  "ab_cartographyandgeometry",
  "ab_lightskirmishers",
  "up_lightskirmishers",
  "up_skirmisher",
  "sk_gures",
  "sk_janissarytraining",
  "ab_whirlingdervishes",
  "up_mirageoftime",
  "up_thunderboltofalamut",
  "up_hallucinogendisguise",
  "ab_hallucinogendisguise",
  "up_secretpaths",
  "ab_secretpaths",
  "ab_temporalassassin",
  "ab_timeslip",
  "eq_bowofalamut",
  "ab_temporalslipstream",
  "eq_assassinsdagger",
  "ab_slashingattack",
  "eq_windamulet",
  "eq_hashashinleaf",
  "eq_elixirofalkhidr",
  "ab_rapidredeployment",
  "ab_forwardpositions",
  "rl_killingsquad",
];

export type IronSultanateSpecialActionId =
  | "ilm_al_mizan"
  | "school_of_medicine"
  | "othismos";

export function isIronSultanateSpecialActionId(
  id: string
): id is IronSultanateSpecialActionId {
  return (
    id === "ilm_al_mizan" ||
    id === "school_of_medicine" ||
    id === "othismos"
  );
}

export const IRON_SULTANATE_BAKED_IDS: readonly string[] = [
  "ab_limitedupgrades",
  "up_infiltrator",
  "up_alchemicalformulae_gargantuansize",
  "up_alchemicalformulae_hawkeyes",
  "up_alchemicalformulae_inhumanstrength",
  "up_alchemicalformulae_terrifyingappearance",
  "up_alchemicalformulae_sealofsolomon",
  "up_alchemicalformulae_humanhands",
  "up_alchemicalformulae_massivesize",
  "up_alchemicalformulae_wings",
  "up_alchemicalformulae_twoheads",
  "rl_alchemists",
  "rl_assassinacolytes",
  "rl_dervishes",
  "rl_kavasses",
  "rl_nobleguardians",
  "rl_prideofjabir",
  "rl_privateventure",
  "rl_farfromthesublimegate",
  "rl_janissaryofficers",
  "rl_sipahi",
  "rl_alamutalone",
  "rl_flockofassassins",
  "rl_masterassassin",
];

export const IRON_SULTANATE_CAMPAIGN_IDS: readonly string[] = [
  "ab_recreation",
  "rl_artofassassination",
  "rl_secretsofthehouseofwisdom",
  "rl_silahdar",
  "rl_takwinhomunculus",
  "rl_weaponcollections",
  "sk_importedwares",
  "sk_sultansfavour",
  "sk_swordofallah",
];

export const SULTANATE_JEZZAIL_AMMO_ELIGIBLE_IDS: ReadonlySet<string> = new Set([
  "eq_alaybozan",
  "eq_halberdgun",
  "eq_jezzail",
  "eq_siegejezzail",
]);

export interface IronSultanateModifierTerm {
  label: string;
  value: number;
}

export interface IronSultanateInnateMeleeProfile {
  id: string;
  name: string;
  keywords: string[];
  rulesText: string;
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
    for (const advancement of loadout.advancements ?? []) {
      pushToken(advancement.id, advancement.name);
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
  predicate: (candidate: UnitProfile, candidateState: UnitState) => boolean,
  excludeSelf = false
): NearestMatch | null {
  let best: NearestMatch | null = null;

  for (const candidate of state.rosters[side].profiles) {
    if (excludeSelf && candidate.id === refProfile.id) {
      continue;
    }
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
 * Archetype, Gear & Sub-Faction Trait Predicates
 * ========================================================================== */

export function isSultanateJezzailAmmoEligibleWeapon(weaponId: string): boolean {
  return SULTANATE_JEZZAIL_AMMO_ELIGIBLE_IDS.has(normId(weaponId));
}

export function unitIsSilahdar(profile: UnitProfile): boolean {
  const modelId = normId(profile.modelId ?? "");
  return modelId === "md_silahdar" || modelId === "md_yuzbasicaptain_mv_silahdar";
}

export function unitIsDervish(profile: UnitProfile): boolean {
  const modelId = normId(profile.modelId ?? "");
  return modelId === "md_dervish" || modelId === "md_janissaries_mv_dervish";
}

export function unitIsSipahi(profile: UnitProfile): boolean {
  const modelId = normId(profile.modelId ?? "");
  return modelId === "md_sipahi" || modelId === "md_mamlukfaris_mv_sipahi";
}

export function unitIsSultanateSapper(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "") === "md_sultanatesapper") {
    return true;
  }
  return Boolean(catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_sultanatesapper");
}

// Base Iron Sultanate Gear & Unit Traits
export function unitHasAlInbiqKit(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_alinbqkit", "eq_alinbiqkit"],
    ["al inbiq kit", "al inbq kit", "alinbiq kit", "al inbiq"]
  );
}

export function unitHasSchoolOfMedicine(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_schoolofmedicine", "ab_schoolofmedicine", "sk_schoolofmedicine"],
    ["school of medicine"]
  );
}

export function unitHasAlchemicalFire(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_alchemicalfire"], ["alchemical fire"]);
}

export function unitHasCloakOfAlamut(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_cloakofalamut"], ["cloak of alamut"]);
}

export function unitHasFireShield(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_fireshield"], ["fire shield"]);
}

export function unitHasIronWallKalkan(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_ironwallkalkan"], ["iron wall kalkan"]);
}

export function unitHasRegimentalKasik(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["eq_regimentalkasik"], ["regimental kasik"]);
}

export function unitHasTakwinAnqaBird(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_takwinanqbird", "eq_takwinanqabird"],
    ["takwin anqa bird"]
  );
}

export function unitHasBannerOfDesertWind(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_bannerofdesertwind"],
    ["banner of desert wind", "banner of the desert wind"]
  );
}

export function unitHasMartialProwess(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (unitIsSipahi(profile)) {
    return true;
  }
  const modelId = normId(profile.modelId ?? "");
  if (modelId === "md_mamlukfaris") {
    return true;
  }
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_mamlukfaris") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_martialprowess"], ["martial prowess"]);
}

export function isMartialProwessGreatSword(itemId: string, itemName?: string): boolean {
  const lowered = normId(itemId);
  if (
    lowered === "eq_greatsword" ||
    lowered === "eq_greatswordaxe" ||
    lowered === "eq_greatsword_axe" ||
    lowered === "eq_mamlukgreatsword"
  ) {
    return true;
  }
  if (itemName) {
    const normalized = normName(itemName);
    return normalized === "great sword" || normalized === "greatsword" || normalized === "great sword axe";
  }
  return false;
}

export function isMartialProwessJezzail(itemId: string, itemName?: string): boolean {
  const lowered = normId(itemId);
  if (lowered === "eq_jezzail") {
    return true;
  }
  if (itemName) {
    return normName(itemName) === "jezzail";
  }
  return false;
}

export function unitHasPrizeSpecimens(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  const modelId = normId(profile.modelId ?? "");
  if (modelId === "md_combatbiologist") {
    return true;
  }
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_combatbiologist") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_prizespecimens"], ["prize specimens"]);
}

export function evaluatePrizeSpecimensBlessingGain(input: {
  catalog?: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetSide: Side;
  targetKws: ReadonlySet<string>;
  isMeleeAttack: boolean;
  isTorture: boolean;
  targetTakenOoa: boolean;
}): number {
  if (!input.isMeleeAttack || input.isTorture || !input.targetTakenOoa) {
    return 0;
  }
  if (input.targetSide === input.attackerProfile.side) {
    return 0;
  }
  if (!input.targetKws.has("DEMONIC") && !input.targetKws.has("BLACK GRAIL")) {
    return 0;
  }
  if (!unitHasPrizeSpecimens(input.attackerProfile, input.catalog)) {
    return 0;
  }
  return 1;
}

export function unitHasCounterCharge(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (unitIsDervish(profile)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_countercharge", "sk_janissarytraining"],
    ["counter charge", "janissary training"]
  );
}

export function unitHasMehteran(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (hasToken(profile, catalog, ["ab_mehteran"], ["mehteran"])) {
    return true;
  }
  if (catalog && isUnitUpgradePurchased(profile, "ab_janissaryveteran", catalog)) {
    return true;
  }
  const modelId = normId(profile.modelId ?? "");
  return (
    modelId === "md_janissaries" ||
    modelId === "md_janissaries_mv_officer" ||
    modelId === "md_faris"
  );
}

export function unitHasMubarizun(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (unitIsSilahdar(profile)) {
    return false;
  }
  return hasToken(profile, catalog, ["ab_mubarizun"], ["mubarizun"]);
}

export function unitHasLionPin(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (normId(profile.modelId ?? "") === "md_lionsofjabir") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_pin"], ["pin"]);
}

// House of Wisdom & Takwin Homunculus Formulae
export function unitHasPummellingBlows(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  const modelId = normId(profile.modelId ?? "");
  if (modelId === "md_homunculus" || modelId === "md_takwincreation_golem") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_pummellingblows"], ["pummelling blows"]);
}

export function unitHasHomunculusAdditionalArm(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["up_alchemicalformulae_additionalarm"], ["additional arm"]);
}

export function unitHasHomunculusHumanHands(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["up_alchemicalformulae_humanhands"], ["human hands"]);
}

export function unitHasHomunculusAdditionalArmMultiFight(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitHasHomunculusHumanHands(profile, catalog) &&
    unitHasHomunculusAdditionalArm(profile, catalog)
  );
}

export function unitHasHomunculusAdditionalArmMultiShoot(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitHasHomunculusHumanHands(profile, catalog) &&
    unitHasHomunculusAdditionalArm(profile, catalog)
  );
}

/**
 * Tracks distinct ranged weapon slots fired during the current Activation by a
 * Takwin Homunculus with `Human Hands` + `Additional Arm` (up to 2 Ranged Weapons
 * in a single `Shoot ACTION`, even if `AUTOMATIC`).
 * Uses both `activeActivation.appliedTriggers` (`additional_arm_shoot:<slotKey>`)
 * and `state.combatLog` (for single-Undo UI commits without touching `src/engine/`).
 */
export function getHomunculusAdditionalArmShootUsage(
  state: MatchState,
  unitId: string,
  equippedRangedSlots: ReadonlyArray<{ slotKey: string; name: string }>
): { usedSlotKeys: Set<string>; usedCount: number } {
  const act = state.activeActivation;
  if (!act || act.unitId !== unitId || !act.shootUsed) {
    return { usedSlotKeys: new Set<string>(), usedCount: 0 };
  }

  const usedSlotKeys = new Set<string>();
  const prefix = "additional_arm_shoot:";
  for (const trig of act.appliedTriggers) {
    if (trig.startsWith(prefix)) {
      const slotKey = trig.slice(prefix.length);
      if (slotKey) {
        usedSlotKeys.add(slotKey);
      }
    }
  }
  if (usedSlotKeys.size > 0) {
    return { usedSlotKeys, usedCount: usedSlotKeys.size };
  }

  // Fallback for UI atomic commits: inspect current-turn Shoot sequences in `state.combatLog`
  const log = state.combatLog ?? [];
  const usedIndices = new Set<number>();
  let sequenceCount = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.turn !== state.turn || entry.attackerId !== unitId || entry.kind !== "shoot") {
      continue;
    }
    if ((entry.subAttackIndex ?? 1) !== 1) {
      continue;
    }
    sequenceCount += 1;
    const entryLabelNorm = normName(entry.weaponOrSpellLabel.split("[")[0].split("(")[0]);
    const matchIdx = equippedRangedSlots.findIndex(
      (slot, idx) =>
        !usedIndices.has(idx) &&
        (entryLabelNorm === normName(slot.name) ||
          normName(entry.weaponOrSpellLabel).startsWith(normName(slot.name)))
    );
    if (matchIdx >= 0) {
      usedIndices.add(matchIdx);
      usedSlotKeys.add(equippedRangedSlots[matchIdx].slotKey);
    }
  }

  return {
    usedSlotKeys,
    usedCount: Math.max(usedSlotKeys.size, sequenceCount),
  };
}

export function unitHasStartlingSpeed(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_alchemicalformulae_startlingspeed"],
    ["startling speed"]
  );
}

export function unitHasHypnoticEyes(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_alchemicalformulae_hypnoticeyes"], ["hypnotic eyes"]);
}

export function unitHasElementalResistance(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_alchemicalformulae_elementalresistance"],
    ["elemental resistance"]
  );
}

export function unitHasPhilosophyPoetryTheology(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_philosophypoetryandtheology", "ab_philosophypoetryandtheology"],
    ["philosophy poetry and theology"]
  );
}

export function unitHasGures(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["sk_gures"], ["gures"]);
}

// Assassins of Alamut
export function unitHasWhirlingDervishes(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  if (unitIsDervish(profile)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_whirlingdervishes"],
    ["whirling dervishes", "whirling dervish"]
  );
}

export function unitHasMirageOfTime(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasToken(profile, catalog, ["up_mirageoftime"], ["mirage of time"]);
}

export function unitHasThunderboltOfAlamut(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["up_thunderboltofalamut"], ["thunderbolt of alamut"]);
}

export function unitIsSultanateAssassinOrMaster(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId ?? "");
  if (
    raw === "md_sultanateassassin" ||
    raw === "md_masterassassin" ||
    raw === "md_sultanateassassin_mv_masterassassin"
  ) {
    return true;
  }
  if (catalog) {
    const base = resolveBaseArchetypeModelId(catalog, profile);
    if (base === "md_sultanateassassin" || base === "md_masterassassin") {
      return true;
    }
  }
  return false;
}

export function unitHasTemporalAssassin(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitIsSultanateAssassinOrMaster(profile, catalog) ||
    hasToken(profile, catalog, ["ab_temporalassassin"], ["temporal assassin"])
  );
}

export function unitHasTimeSlip(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitIsSultanateAssassinOrMaster(profile, catalog) ||
    hasToken(profile, catalog, ["ab_timeslip"], ["time slip"])
  );
}

export function unitHasBowOfAlamut(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_bowofalamut", "ab_temporalslipstream"],
    ["bow of alamut", "temporal slipstream"]
  );
}

export function unitHasAssassinsDagger(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_assassinsdagger", "ab_slashingattack"],
    ["assassin s dagger", "assassins dagger", "slashing attack"]
  );
}

export function unitHasHallucinogenDisguise(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_hallucinogendisguise", "ab_hallucinogendisguise"],
    ["hallucinogen disguise"]
  );
}

export function unitHasSecretPaths(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_secretpaths", "ab_secretpaths"],
    ["secret paths"]
  );
}

export function unitHasWindAmulet(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_windamulet"], ["wind amulet"]);
}

export function unitHasHashashinLeaf(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_hashashinleaf"], ["hashashin leaf"]);
}

export function unitHasElixirOfAlKhidr(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_elixirofalkhidr"], ["elixir of al khidr"]);
}

export function unitHasCartographyAndGeometry(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_cartographyandgeometry", "ab_cartographyandgeometry"],
    ["cartography and geometry", "cartography geometry"]
  );
}

export function unitHasRapidRedeployment(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitIsSilahdar(profile) ||
    hasToken(profile, catalog, ["ab_rapidredeployment"], ["rapid redeployment"])
  );
}

export function unitHasSapperForwardPositions(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitIsSultanateSapper(profile, catalog) ||
    hasToken(profile, catalog, ["ab_forwardpositions"], ["forward positions"])
  );
}

export function unitHasEnslavedMind(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["up_alchemicalformulae_enslavedmind"],
    ["enslaved mind"]
  );
}

// Defenders of the Iron Wall
export function unitIsDefendersOfIronWallMember(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const effectiveFactionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  if (effectiveFactionId !== IRON_SULTANATE_FACTION_IDS.ironWall) {
    return false;
  }
  const effectiveKeywords = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  return !effectiveKeywords.has("MERCENARY") || unitIsSipahi(profile);
}

export function unitHasMarksmanshipOfIronWall(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (unitIsDefendersOfIronWallMember(state, catalog, profile)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["rl_marksmanshipoftheironwall"],
    ["marksmanship of the iron wall"]
  );
}

export function unitHasSiegeJezzailTeams(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (unitIsDefendersOfIronWallMember(state, catalog, profile)) {
    return true;
  }
  return hasToken(profile, catalog, ["rl_siegejezzailteams"], ["siege jezzail teams"]);
}

export function unitHasIronWallSapperCorpsClimbBonus(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (!unitIsSultanateSapper(profile, catalog)) {
    return false;
  }
  if (unitIsDefendersOfIronWallMember(state, catalog, profile)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["rl_sappercorps", "rl_sapperscorps"],
    ["sapper corps", "sappers corps"]
  );
}

/* ============================================================================
 * Unbound Jezzail Ammunition Auto-Resolution (Zero Double-Dip)
 * ========================================================================== */

function listCarriedEquipmentIds(profile: UnitProfile, catalog?: RulesetCatalog): string[] {
  const carried: string[] = [];

  for (const equipRef of profile.loadout?.equipment ?? []) {
    const canonicalId = catalog
      ? resolveCanonicalEquipmentId(catalog, equipRef.id) ?? equipRef.id
      : equipRef.id;
    const count = Math.max(1, Math.round(equipRef.count ?? 1));
    for (let i = 0; i < count; i++) {
      carried.push(normId(canonicalId));
    }
  }

  if (carried.length === 0) {
    for (const rawEquip of profile.equipment ?? []) {
      const canonicalId = catalog
        ? resolveCanonicalEquipmentId(catalog, rawEquip) ?? rawEquip
        : rawEquip;
      carried.push(normId(canonicalId));
    }
  }

  return carried;
}

export function resolveUnboundSultanateJezzailAmmoId(
  profile: UnitProfile,
  uState: UnitState | undefined,
  weaponId: string,
  slotKey: string,
  catalog?: RulesetCatalog
): "eq_alchemicalammunition" | "eq_corrosiveammunition" | null {
  const loweredWeaponId = normId(weaponId);
  if (!isSultanateJezzailAmmoEligibleWeapon(loweredWeaponId)) {
    return null;
  }

  const boundMap = uState?.boundAmmunition ?? {};
  if (boundMap[slotKey] || boundMap[weaponId] || boundMap[loweredWeaponId]) {
    return null;
  }

  const carriedIds = listCarriedEquipmentIds(profile, catalog);
  const remainingAmmos = carriedIds.filter(
    (id): id is "eq_alchemicalammunition" | "eq_corrosiveammunition" =>
      id === "eq_alchemicalammunition" || id === "eq_corrosiveammunition"
  );
  if (remainingAmmos.length === 0) {
    return null;
  }

  const boundOtherWeapons = new Set<string>();
  for (const [weaponKey, ammoValue] of Object.entries(boundMap)) {
    const loweredAmmo = normId(ammoValue) as
      | "eq_alchemicalammunition"
      | "eq_corrosiveammunition";
    const matchIndex = remainingAmmos.indexOf(loweredAmmo);
    if (matchIndex >= 0) {
      remainingAmmos.splice(matchIndex, 1);
    }
    boundOtherWeapons.add(normId(weaponKey.split("#")[0]));
  }
  if (remainingAmmos.length === 0) {
    return null;
  }

  const eligibleUnboundWeapons = Array.from(
    new Set(
      carriedIds.filter(
        (id) => isSultanateJezzailAmmoEligibleWeapon(id) && !boundOtherWeapons.has(id)
      )
    )
  );
  const weaponIndex = eligibleUnboundWeapons.indexOf(loweredWeaponId);
  if (weaponIndex >= 0 && weaponIndex < remainingAmmos.length) {
    return remainingAmmos[weaponIndex];
  }
  return null;
}

export function weaponHasActiveAlchemicalAmmunition(
  profile: UnitProfile,
  uState: UnitState | undefined,
  weaponId: string,
  slotKey: string,
  catalog?: RulesetCatalog
): boolean {
  const loweredWeaponId = normId(weaponId);
  if (!isSultanateJezzailAmmoEligibleWeapon(loweredWeaponId)) {
    return false;
  }

  const boundMap = uState?.boundAmmunition ?? {};
  const explicitBinding = boundMap[slotKey] ?? boundMap[weaponId] ?? boundMap[loweredWeaponId];
  if (explicitBinding) {
    return normId(explicitBinding) === "eq_alchemicalammunition";
  }

  return (
    resolveUnboundSultanateJezzailAmmoId(
      profile,
      uState,
      loweredWeaponId,
      slotKey,
      catalog
    ) === "eq_alchemicalammunition"
  );
}

/* ============================================================================
 * Innate Melee, First-Action Charge & Combat / Injury / Dash / Morale Hooks
 * ========================================================================== */

export function resolveIronSultanateInnateMeleeProfile(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): IronSultanateInnateMeleeProfile | null {
  if (!unitHasPummellingBlows(profile, catalog)) {
    return null;
  }

  const hasAdditionalArm = unitHasHomunculusAdditionalArm(profile, catalog);
  return {
    id: "ab_pummellingblows",
    name: "Pummelling Blows",
    keywords: hasAdditionalArm ? ["CLEAVE 2"] : [],
    rulesText: hasAdditionalArm
      ? "Penalty-free unarmed Melee Attack with CLEAVE 2 (Additional Arm)."
      : "Penalty-free unarmed Melee Attack.",
  };
}

export function wasChargeFirstActionInActivation(state: MatchState, unitId: string): boolean {
  const active = state.activeActivation;
  if (
    !active ||
    active.unitId !== unitId ||
    active.movementSlot !== "charge" ||
    active.chargeSucceeded === false
  ) {
    return false;
  }
  if (active.appliedTriggers.includes("first_action_charge")) {
    return true;
  }
  if (active.appliedTriggers.includes("first_action_non_charge")) {
    return false;
  }
  return !active.dashAttempted && !active.shootUsed && active.spellsCastIds.length === 0;
}

export function evaluateIronSultanateAttackActionModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  weaponId: string;
  weaponSlotKey?: string;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  isElevated?: boolean;
  targetHasCoverPenalty?: boolean;
  mirrorWeaponAmmoAndElevatedForMoveLoS?: boolean;
}): IronSultanateModifierTerm[] {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerState,
    targetProfile,
    targetState,
    weaponId,
    isRangedAttack,
    isMeleeAttack,
    isTorture,
  } = input;

  const catalog = ruleset.catalog;
  const terms: IronSultanateModifierTerm[] = [];

  if (isRangedAttack) {
    if (input.mirrorWeaponAmmoAndElevatedForMoveLoS) {
      if (
        weaponHasActiveAlchemicalAmmunition(
          attackerProfile,
          attackerState,
          weaponId,
          input.weaponSlotKey ?? "",
          catalog
        )
      ) {
        terms.push({ label: "Alchemical Ammunition", value: 1 });
      }

      const hasSnipersNest = hasToken(
        attackerProfile,
        catalog,
        ["sk_snipersnest"],
        ["sniper s nest", "snipers nest"]
      );
      if (
        input.isElevated &&
        unitHasMarksmanshipOfIronWall(state, catalog, attackerProfile) &&
        !hasSnipersNest
      ) {
        terms.push({ label: "Marksmanship of the Iron Wall (Elevated +2D)", value: 1 });
      }
    }

    if (
      normId(weaponId) === "eq_siegejezzail" &&
      unitHasSiegeJezzailTeams(state, catalog, attackerProfile)
    ) {
      const adjacentAlly = findNearestMatch(
        state,
        ruleset,
        attackerProfile.side,
        attackerProfile,
        attackerState,
        1.0,
        () => true,
        true
      );
      if (adjacentAlly) {
        terms.push({ label: `Siege Jezzail Teams (≤1" [${adjacentAlly.code}])`, value: 1 });
      }
    }

    if (targetProfile) {
      if (input.targetHasCoverPenalty && unitHasCloakOfAlamut(targetProfile, catalog)) {
        terms.push({ label: "Cloak of Alamut (Cover)", value: -1 });
      }
      if (unitHasWhirlingDervishes(targetProfile, catalog)) {
        terms.push({ label: "Whirling Dervishes (Target)", value: -1 });
      }
      if (unitHasMirageOfTime(targetProfile, catalog)) {
        terms.push({ label: "Mirage of Time (Target)", value: -1 });
      }
    }
  }

  if (isMeleeAttack && !isTorture) {
    if (
      unitHasCounterCharge(attackerProfile, catalog) &&
      wasChargeFirstActionInActivation(state, attackerProfile.id)
    ) {
      terms.push({ label: "Counter-Charge (First Action Charge)", value: 1 });
    }
    if (targetState?.flags.includes("down") && unitHasGures(attackerProfile, catalog)) {
      terms.push({ label: "Güreş (vs Down)", value: 1 });
    }
    if (targetProfile) {
      if (unitHasMirageOfTime(targetProfile, catalog)) {
        terms.push({ label: "Mirage of Time (Target)", value: -1 });
      }
      if (unitHasHypnoticEyes(targetProfile, catalog)) {
        const attackerBaseModel = resolveBaseArchetypeModelId(catalog, attackerProfile);
        const attackerFactionId = resolveUnitEffectiveFactionId(state, catalog, attackerProfile);
        const attackerKeywords = resolveEffectiveUnitKeywords(
          state,
          catalog,
          attackerFactionId,
          attackerProfile
        );
        const isBlindOrExempt =
          attackerBaseModel === "md_sniperpriest" ||
          /sniper\s*priest/i.test(`${attackerProfile.name} ${attackerProfile.unitType}`) ||
          attackerKeywords.has("BLACK GRAIL");
        if (!isBlindOrExempt) {
          terms.push({ label: "Hypnotic Eyes (Target)", value: -1 });
        }
      }
    }
  }

  return terms;
}

export function evaluateIronSultanateInjuryModifiers(input: {
  catalog?: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  targetIsDown: boolean;
  targetHasTough: boolean;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  isSpellAttack: boolean;
  hasFire: boolean;
  hasGas: boolean;
}): {
  injuryTerms: IronSultanateModifierTerm[];
  unfetteredFlame: boolean;
  negatesFire: boolean;
  negatesGas: boolean;
} {
  const {
    catalog,
    attackerProfile,
    targetProfile,
    isRangedAttack,
    isMeleeAttack,
    isTorture,
    isSpellAttack,
    hasFire,
    hasGas,
  } = input;

  const injuryTerms: IronSultanateModifierTerm[] = [];

  if (!isTorture && input.targetHasTough && unitHasMubarizun(attackerProfile, catalog)) {
    injuryTerms.push({ label: "Mubarizun (vs TOUGH)", value: 1 });
  }
  if (isMeleeAttack && !isTorture && input.targetIsDown && unitHasGures(attackerProfile, catalog)) {
    injuryTerms.push({ label: "Güreş (vs Down)", value: 1 });
  }

  const hasFireShield = unitHasFireShield(targetProfile, catalog);
  const hasElementalResistance = unitHasElementalResistance(targetProfile, catalog);

  if (hasFire && !isSpellAttack && hasFireShield) {
    injuryTerms.push({ label: "Fire Shield vs FIRE", value: -1 });
  }
  if ((hasFire || hasGas) && hasElementalResistance) {
    injuryTerms.push({ label: "Elemental Resistance vs FIRE/GAS", value: -1 });
  }

  return {
    injuryTerms,
    unfetteredFlame: isRangedAttack && unitHasAlchemicalFire(attackerProfile, catalog),
    negatesFire: hasFireShield || hasElementalResistance,
    negatesGas: hasElementalResistance,
  };
}

export function evaluateIronSultanateEnvironmentalInjuryModifiers(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  hazard: { hasFire?: boolean; hasGas?: boolean } = {}
): { injuryDiceMod: number; badges: string[]; negatesFire: boolean; negatesGas: boolean } {
  const hasFireShield = unitHasFireShield(profile, catalog);
  const hasElementalResistance = unitHasElementalResistance(profile, catalog);
  let injuryDiceMod = 0;
  const badges: string[] = [];

  if (hazard.hasFire && hasFireShield) {
    injuryDiceMod -= 1;
    badges.push("Fire Shield vs FIRE -1 InjD");
  }
  if ((hazard.hasFire || hazard.hasGas) && hasElementalResistance) {
    injuryDiceMod -= 1;
    badges.push("Elemental Resistance vs FIRE/GAS -1 InjD");
  }

  return {
    injuryDiceMod,
    badges,
    negatesFire: hasFireShield || hasElementalResistance,
    negatesGas: hasElementalResistance,
  };
}

export function evaluateIronSultanateDashModifiers(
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

  if (unitHasMehteran(profile, ruleset.catalog)) {
    const musician = findNearestMatch(
      state,
      ruleset,
      profile.side,
      profile,
      unitState,
      4.0,
      (friend, friendState) =>
        !friendState.flags.includes("down") &&
        (unitHasMusicalInstrumentPassive(friend, ruleset.catalog) ||
          unitHasRegimentalKasik(friend, ruleset.catalog))
    );
    if (musician) {
      diceMod += 1;
      badges.push(`🥁 Mehterân (≤4" [${musician.code}]) +1D`);
    }
  }

  if (unitHasStartlingSpeed(profile, ruleset.catalog)) {
    diceMod += 1;
    badges.push("⚡ Startling Speed +1D");
  }
  if (unitHasThunderboltOfAlamut(profile, ruleset.catalog)) {
    diceMod += 1;
    badges.push("⚡ Thunderbolt of Alamut +1D");
  }

  return { diceMod, badges };
}

export function findOpposingBannerOfDesertWindBearer(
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
    12.0,
    (opponent, opponentState) =>
      !opponentState.flags.includes("down") &&
      unitHasBannerOfDesertWind(opponent, ruleset.catalog)
  );
}

/**
 * Sandstorm (`Banner of Desert Wind`, Defenders of the Iron Wall p. 20):
 * Models starting an Activation within 12" of a standing enemy bearer have `-1"`
 * subtracted from their Movement Characteristic until the end of the Activation.
 */
export function getBannerOfDesertWindMovePenalty(
  state: MatchState | null | undefined,
  ruleset: RulesetConstants | undefined,
  unitId: string
): number {
  if (!state || !ruleset) {
    return 0;
  }
  const act = state.activeActivation;
  if (act && act.unitId === unitId) {
    if (act.appliedTriggers.includes("banner_desert_wind_sandstorm")) {
      return 1;
    }
    if (act.appliedTriggers.includes("banner_desert_wind_clear")) {
      return 0;
    }
  }
  return findOpposingBannerOfDesertWindBearer(state, ruleset, unitId) ? 1 : 0;
}

export function findPinningEnemyLionOfJabir(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearestMatch | null {
  const profile = findProfile(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isAlive(unitState, ruleset.statusFlags) || baseMaxMm(profile.base) > 40 + 1e-3) {
    return null;
  }
  return findNearestMatch(
    state,
    ruleset,
    oppSideOf(profile.side),
    profile,
    unitState,
    1.0,
    (opponent) => unitHasLionPin(opponent, ruleset.catalog)
  );
}

export function findEngagedAnqaBirdBearer(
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
    1.0,
    (opponent) => unitHasTakwinAnqaBird(opponent, ruleset.catalog)
  );
}

export function evaluateIronSultanateSideMoraleModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): {
  hasRegimentalKasik: boolean;
  isJanissaryMoraleExempt: (profile: UnitProfile) => boolean;
  philosophyMoraleDiceMod: number;
  philosophySuppressesShakenRisky: boolean;
} {
  let hasRegimentalKasik = false;
  let philosophyMoraleDiceMod = 0;
  let philosophySuppressesShakenRisky = false;

  for (const profile of state.rosters[side].profiles) {
    const unitState = state.units[profile.id];
    if (!isAlive(unitState, ruleset.statusFlags)) {
      continue;
    }
    if (unitHasRegimentalKasik(profile, ruleset.catalog)) {
      hasRegimentalKasik = true;
    }
    if (unitHasPhilosophyPoetryTheology(profile, ruleset.catalog)) {
      philosophySuppressesShakenRisky = true;
      if (!unitState.flags.includes("down")) {
        philosophyMoraleDiceMod = 1;
      }
    }
  }

  return {
    hasRegimentalKasik,
    isJanissaryMoraleExempt: (profile: UnitProfile) => {
      if (!hasRegimentalKasik) {
        return false;
      }
      const modelId = normId(profile.modelId ?? "");
      return (
        modelId.startsWith("md_janissaries") ||
        resolveBaseArchetypeModelId(ruleset.catalog, profile) === "md_janissaries"
      );
    },
    philosophyMoraleDiceMod,
    philosophySuppressesShakenRisky,
  };
}
