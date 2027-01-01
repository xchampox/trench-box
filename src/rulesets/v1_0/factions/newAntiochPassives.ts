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
import {
  factionInheritsFrom,
  resolveCanonicalEquipmentId,
  resolveCatalogEquipment,
  resolveCatalogModel,
} from "../index";
import {
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import { unitHasGunslinger } from "../passiveModifiers";

/* ============================================================================
 * Principality of New Antioch, Free State of Prussia & The Red Brigade
 * Unified Book-Matched Leaf Module (Milestone 5F)
 *
 * Covers:
 * - Base Principality of New Antioch (v1.1)
 * - Expeditionary Forces of Abyssinia (v1.1)
 * - Papal States Intervention Force (v1.1)
 * - Éire Rangers (v1.1)
 * - Kingdom of Alba Assault Detachment (v1.1)
 * - Free State of Prussia (v1.1)
 * - The Red Brigade (v1.0.2, Trench Dogs anchored to p. 8)
 *
 * Strict one-way leaf module: imports ONLY engine/types, ../index,
 * ../loadoutRules, and ../passiveModifiers.
 * ========================================================================== */

export const NEW_ANTIOCH_FACTION_IDS = {
  base: "fc_newantioch",
  prussia: "fc_newantioch_fv_freestateofprussia",
  abyssinia: "fc_newantioch_fv_expeditionaryforcesofabyssinia",
  papal: "fc_newantioch_fv_papalstatesinterventionforce",
  eire: "fc_newantioch_fv_eirerangers",
  alba: "fc_newantioch_fv_kingdomofalbaassaultdetachment",
  redBrigade: "fc_newantioch_fv_theredbrigade",
} as const;

/* ============================================================================
 * Co-Located 3-Set Allowlists (Aggregated by trenchCompanion.ts)
 *
 * Strict All-or-Nothing Honesty:
 * Excluded from all 3 sets (stay honestly badged ⚠ v0.1):
 * - Set Mine (`ab_setmineaction`, `ab_setmine`, `ab_minesetting`)
 * - Defuse Mine (`ab_defusemine`)
 * - Flanking (`ab_flanking`, `up_flanking`, `rl_flankingability`)
 * - Wear and Tear (`rl_wearandtear`, `ab_wearandtear`)
 * - Grenade Harness (`ab_grenadeharness`)
 * - Mercy Dog (`ab_mercydog`, `up_mercydog`)
 * ========================================================================== */

export const NEW_ANTIOCH_SCRIPTED_IDS: readonly string[] = [
  // Equipment & Relics
  "eq_atonementbell",
  "ab_channelledsorrow",
  "eq_bloodcloak",
  "eq_engineerbodyarmour",
  "eq_holysmoke",
  "eq_tanksplittersword",
  "eq_shotel",
  "eq_anfarrowarriorscrown",
  "eq_holywateroflalibela",
  "eq_tabot",
  "eq_supremepontiffscrucifix",
  "eq_redbanner",
  "eq_medikit",
  "eq_carnyx",
  "eq_bagpipes",
  "eq_armourpiercingbullets",
  "eq_dumdumbullets",
  "eq_lochaberaxe",
  // Base NA & Shared Prussia Unit Abilities
  "ab_absolutefaith",
  "ab_aimaction",
  "ab_aim",
  "ab_onwardchristiansoldiers",
  "ab_onwardschristiansoldiers",
  "ab_godiswithusaction",
  "ab_godiswithus",
  "ab_holdyourfireaction",
  "ab_holdyourfire",
  "ab_shockcharge",
  "ab_assaultdrill",
  "ab_reiverlegacy",
  "ab_battlefielddemolition",
  "ab_fortifyaction",
  "ab_fortify",
  "ab_expertmedic",
  "ab_finishthefallen",
  // Prussia, Abyssinia, Papal, Éire, Alba & Red Brigade Scripted Abilities/Upgrades
  "ab_rapidassault",
  "up_rapidassault",
  "ab_athleticism",
  "ab_chewa",
  "up_chewa",
  "ab_blessedpsalmaction",
  "ab_blessedpsalm",
  "ab_ariseandbehealed",
  "ab_ariseandbehealedaction",
  "ab_fianna",
  "up_fianna",
  "rl_fianna",
  "rl_looseformation",
  "ab_berserker",
  "up_berserker",
  "ab_awayserpentsaction",
  "ab_awayserpents",
  "ab_carnyx",
  "up_carnyx",
  "ab_bagpipes",
  "up_bagpipes",
  "ab_fourpaws",
  "ab_teethandclaws",
  "ab_attackdog",
  "up_attackdog",
  "ab_guarddog",
  "up_guarddog",
  "ab_strengththroughpain",
  "sk_gunslinger",
  "ab_gunslinger",
  "up_gunslinger",
  // Faction/Variant Scripted Rules (including M8A.2 v0.2 Fireteam & Loyal Hound rules)
  "rl_newantiochfireteams",
  "rl_expertfireteams",
  "ab_loyalhound",
  "up_loyalhound",
  "rl_concentratedattack",
  "rl_mastersofthegrenade",
  "rl_shortrangemarksmanship",
  "rl_hitandruntactics",
  "rl_brave",
  "rl_celticmachinearmour",
  "rl_rampantcharge",
  "rl_noretreat",
];

export const NEW_ANTIOCH_BAKED_IDS: readonly string[] = [
  "ab_trenchmoles",
  "ab_trenchmole",
  "up_trenchmoles",
  "up_trenchmole",
  "ab_forwardpositions",
  "up_forwardpositions",
  "up_swissguard",
  "ab_swissguard",
  "rl_swissguard",
  "rl_lector",
  "rl_abyssinianhealers",
  "rl_chieftainpanoply",
  "rl_faithofethiopia",
  "rl_guardiansoflalibela",
  "rl_weaponsofmobilewarfare",
  "rl_warriornobles",
  "rl_farfromhome",
  "rl_supremeblessing",
  "rl_anointedammunition",
  "rl_lightinfantry",
  "rl_stronginfaith",
  "rl_dumdumammunition",
  "rl_highlandstrength",
  "rl_lightlyarmoured",
  "rl_meleefocused",
  "rl_strainedsupply",
  "rl_displeasureofthechurch",
  "rl_furyofsainternest",
  "ab_thedogsofwar",
  "ab_specialtraining",
];

export const NEW_ANTIOCH_CAMPAIGN_IDS: readonly string[] = [
  "rl_specialistforce",
  "rl_followersofsaintpatrick",
  "rl_rememberthefallen",
  "rl_gloryhounds",
  "rl_coldsteel",
  "rl_claymoresmiths",
];

/* ============================================================================
 * Public Types
 * ========================================================================== */

export interface NewAntiochModifierTerm {
  label: string;
  value: number;
}

export interface NewAntiochInnateMeleeProfile {
  id: string;
  name: string;
  keywords: string[];
  rulesText: string;
}

export interface NewAntiochAttackActionResult {
  terms: NewAntiochModifierTerm[];
  stripBakedMeleeCount: number;
}

export interface NewAntiochInjuryResult {
  injuryTerms: NewAntiochModifierTerm[];
  meltArmourActive: boolean;
  shotelBypassShield: boolean;
  negatesShrapnel: boolean;
}

export interface NewAntiochSideMoraleResult {
  moraleDiceMod: number;
  badges: string[];
}

export interface NewAntiochNegateFearAuraMatch {
  unitId: string;
  code: string;
  name: string;
  sourceLabel: string;
  gapInches: number;
}

export type NewAntiochSpecialActionId =
  | "aim"
  | "god_is_with_us"
  | "fortify"
  | "treat"
  | "blessed_psalm"
  | "arise_and_be_healed"
  | "away_serpents"
  | "hold_your_fire";

export interface MeltArmourInjuryOddsInput {
  rulesetDice: RulesetConstants["dice"];
  keepCount: 1 | 2 | 3 | 4;
  injuryDiceMod: number;
  netFlatMod: number;
  isBloodbath?: boolean;
  forceMinorHit?: boolean;
  forceTakenDown?: boolean;
  forceBloodOnly?: boolean;
  soporificSmogMinorToDown?: boolean;
  standfastDownToMinor?: boolean;
  minorCountsAsNoEffect?: boolean;
  isGolem?: boolean;
  hasUnspentTough?: boolean;
  oracleBeastCloakActive?: boolean;
}

export interface MeltArmourInjuryOddsResult {
  keepCount: 1 | 2 | 3 | 4;
  injuryDiceMod: number;
  poolSize: number;
  netFlatMod: number;
  noEffectProb: number;
  minorHitProb: number;
  downProb: number;
  regularDownProb: number;
  stripToughProb: number;
  outOfActionProb: number;
  pmf: Map<number, number>;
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

export function getBaseMaxDiameterMm(base: BaseShape): number {
  if (base.kind === "round") {
    return base.mm;
  }
  return Math.max(base.widthMm, base.lengthMm);
}

function findProfile(state: MatchState, unitId: string): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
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
  stateA: { x: number; y: number; z: number; rot: number },
  profileB: UnitProfile,
  stateB: { x: number; y: number; z: number; rot: number }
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

/* ============================================================================
 * Mercenary Exclusion & New Antioch Variant Membership
 * ========================================================================== */

/**
 * Returns true if `profile` is a `MERCENARY` lacking the `NEW ANTIOCH` keyword.
 * Per v1.1 Mercenaries rules, such models do NOT inherit warband-wide New Antioch
 * faction/variant rules (e.g. Masters of the Grenade, Hit & Run Tactics, Rampant Charge,
 * No Retreat, Short-Range Marksmanship, Celtic Machine Armour).
 */
export function isPureMercenaryWithoutNewAntioch(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  const kws = catalog
    ? resolveEffectiveUnitKeywords(state, catalog, effFid, profile)
    : new Set((profile.keywords ?? []).map((k) => k.trim().toUpperCase()));
  return kws.has("MERCENARY") && !kws.has("NEW ANTIOCH");
}

export function unitIsNonMercenaryNewAntiochVariant(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile,
  variantFactionId: string
): boolean {
  if (!catalog) {
    return false;
  }
  if (isPureMercenaryWithoutNewAntioch(state, catalog, profile)) {
    return false;
  }
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  if (variantFactionId === NEW_ANTIOCH_FACTION_IDS.base) {
    return Boolean(
      effFid && factionInheritsFrom(catalog, effFid, NEW_ANTIOCH_FACTION_IDS.base)
    );
  }
  return effFid === variantFactionId;
}

/* ============================================================================
 * Base New Antioch & Shared Prussia Unit Predicates
 * ========================================================================== */

export function unitHasAbsoluteFaith(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_sniperpriest" || rawMid === "md_sniperpriest_freestateofprussia") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_absolutefaith"], ["absolute faith"]);
}

export function unitHasSniperAimAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_sniperpriest" || rawMid === "md_sniperpriest_freestateofprussia") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_aimaction", "ab_aim"], ["aim", "aim action"]);
}

export function unitHasSniperAimActive(state: MatchState, unitId: string): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== unitId) {
    return false;
  }
  return act.appliedTriggers.includes("sniper_aim_active");
}

/**
 * `Onward Christian Soldiers!` (8" NEGATE FEAR aura to friendly NEW ANTIOCH models):
 * Explicitly checks resolved ability presence so Éire Rangers Trench Clerics (who replace
 * it under `Strong in Faith`) NEVER project it!
 */
export function unitHasOnwardChristianSoldiers(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_trenchcleric_eire") {
    return false;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : rawMid;
  if (
    effFid === NEW_ANTIOCH_FACTION_IDS.eire &&
    (baseId === "md_trenchcleric" || rawMid === "md_trenchcleric")
  ) {
    return false;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_onwardchristiansoldiers", "ab_onwardschristiansoldiers"],
    ["onward christian soldiers", "onwards christian soldiers"]
  );
}

/**
 * `God is With Us! ACTION` (Risky; +1 Blessing to self or friendly within 6"):
 * Abyssinia Holy Warriors replace `God is With Us!` with `Blessed Psalm` + `Arise and be Healed!`.
 */
export function unitHasGodIsWithUsAction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_holywarrior") {
    return false;
  }
  if (
    rawMid === "md_trenchcleric" ||
    rawMid === "md_trenchcleric_eire" ||
    rawMid === "md_trenchcleric_lector" ||
    rawMid === "md_feldkaplan"
  ) {
    return true;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  if (
    effFid === NEW_ANTIOCH_FACTION_IDS.abyssinia &&
    hasToken(profile, catalog, ["ab_blessedpsalmaction", "ab_blessedpsalm"], ["blessed psalm", "blessed psalm action"])
  ) {
    return false;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_godiswithusaction", "ab_godiswithus"],
    ["god is with us", "god is with us action"]
  );
}

export function unitHasNewAntiochShockCharge(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_shocktrooper" ||
    rawMid === "md_shocktrooper_alba" ||
    rawMid === "md_stosstruppen"
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_shockcharge"], ["shock charge"]);
}

/**
 * Base New Antioch `Assault Drill` (NEGATE HEAVY on 1 Melee Weapon):
 * NOT on Prussian Stosstruppen (Prussia p. 27), and replaced by `Reiver Legacy` on Alba Shock Troopers.
 */
export function unitHasAssaultDrill(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_stosstruppen" || rawMid === "md_shocktrooper_alba") {
    return false;
  }
  if (unitHasReiverLegacy(state, catalog, profile)) {
    return false;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  if (effFid === NEW_ANTIOCH_FACTION_IDS.prussia && rawMid === "md_shocktrooper") {
    return false;
  }
  return hasToken(profile, catalog, ["ab_assaultdrill"], ["assault drill"]);
}

export function unitHasReiverLegacy(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_shocktrooper_alba") {
    return true;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : rawMid;
  if (
    effFid === NEW_ANTIOCH_FACTION_IDS.alba &&
    baseId === "md_shocktrooper" &&
    !isPureMercenaryWithoutNewAntioch(state, catalog, profile)
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_reiverlegacy"], ["reiver legacy"]);
}

/**
 * Base NA Combat Engineer `Battlefield Demolition` (NEGATE HEAVY on 1 Satchel Charge):
 * Checked by resolved ability presence so Prussian Combat Engineers (who lack it per Prussia pp. 29-30)
 * do NOT get it!
 */
export function unitHasBattlefieldDemolition(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_combatengineer_freestateofprussia") {
    return false;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  if (effFid === NEW_ANTIOCH_FACTION_IDS.prussia && rawMid === "md_combatengineer") {
    return false;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_battlefielddemolition"],
    ["battlefield demolition"]
  );
}

export function unitHasFortifyAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_combatengineer" ||
    rawMid === "md_combatengineer_freestateofprussia"
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_fortifyaction", "ab_fortify"],
    ["fortify", "fortify action"]
  );
}

export function unitHasFortifyCover(uState: UnitState | undefined): boolean {
  return Boolean(uState?.flags.includes("fortified"));
}

export function unitHasEngineerBodyArmour(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_combatengineer" ||
    rawMid === "md_combatengineer_freestateofprussia"
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    [
      "eq_engineerbodyarmour",
      "eq_engineerbodyarmourandashovelthathastheinnatekeyword",
    ],
    ["engineer body armour", "engineer body armor"]
  );
}

export function unitHasMediKit(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_combatmedic" ||
    rawMid === "md_combatmedic_freestateofprussia"
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["eq_medikit"], ["medi kit", "medikit"]);
}

export function unitHasExpertMedic(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_combatmedic" ||
    rawMid === "md_combatmedic_freestateofprussia"
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_expertmedic"], ["expert medic"]);
}

export function unitHasFinishTheFallen(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_combatmedic" ||
    rawMid === "md_combatmedic_freestateofprussia"
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_finishthefallen"], ["finish the fallen"]);
}

/* ============================================================================
 * Free State of Prussia (v1.1)
 * ========================================================================== */

export function getPrussiaGrenadeRangeBonus(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): number {
  return unitIsNonMercenaryNewAntiochVariant(
    state,
    catalog,
    profile,
    NEW_ANTIOCH_FACTION_IDS.prussia
  )
    ? 4
    : 0;
}

export function unitHasRapidAssault(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (isUnitUpgradePurchased(profile, "ab_rapidassault", catalog)) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_rapidassault", "up_rapidassault"],
    ["rapid assault"]
  );
}

export function unitCarriesHolySmoke(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_holysmoke"], ["holy smoke"]);
}

export function unitHasActiveHolySmoke(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (uState?.flags.includes("holy_smoke")) {
    return true;
  }
  if (uState?.flags.includes("holy_smoke_declined")) {
    return false;
  }
  return unitCarriesHolySmoke(profile, catalog);
}

export function isTankSplitterSwordWeapon(
  weaponId: string | undefined | null,
  weaponName?: string | null
): boolean {
  const low = normId(weaponId ?? "");
  const nm = normName(weaponName ?? "");
  return (
    low === "eq_tanksplittersword" ||
    nm === "tank splitter sword" ||
    nm === "tanksplitter sword"
  );
}

/**
 * Prussia p. 17: `Tank-Splitter Sword` ignores `Dragonslayer` when resolving Injury/Skill interactions.
 */
export function isExemptFromDragonslayer(
  weaponId: string | undefined | null,
  weaponName?: string | null
): boolean {
  return isTankSplitterSwordWeapon(weaponId, weaponName);
}

/**
 * Prussia p. 17 `Melt Armour` eligibility check:
 * Triggers on Injury Rolls when target has protective Armour Characteristic `<= -1`,
 * wears any Armour item, or carries any Shield. Does NOT trigger on 0-Armour targets
 * with no Armour item and no Shield.
 */
export function targetTriggersTankSplitterMeltArmour(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  targetProfile: UnitProfile,
  targetTotalArmourBeforeIgnore: number
): boolean {
  if (targetTotalArmourBeforeIgnore <= -1) {
    return true;
  }
  const printedArmour =
    targetProfile.stats?.armour ??
    targetProfile.armour ??
    (catalog ? resolveCatalogModel(catalog, targetProfile.modelId)?.armour : 0) ??
    0;
  if (printedArmour <= -1) {
    return true;
  }

  const checkEqId = (rawId: string): boolean => {
    if (!catalog) return false;
    const eq = resolveCatalogEquipment(catalog, rawId);
    if (!eq) return false;
    const cat = eq.category.toLowerCase();
    const et = (eq.equipType ?? eq.type ?? "").toLowerCase();
    return cat === "armour" || cat === "shield" || et === "armour" || et === "shield";
  };

  for (const ref of targetProfile.loadout?.equipment ?? []) {
    if (checkEqId(ref.id)) return true;
  }
  for (const eqStr of targetProfile.equipment ?? []) {
    if (checkEqId(eqStr)) return true;
  }
  const catModel = catalog ? resolveCatalogModel(catalog, targetProfile.modelId) : undefined;
  for (const innId of catModel?.innateEquipment ?? []) {
    if (checkEqId(innId)) return true;
  }

  // Also check `state` unused param lint-cleanly
  void state;
  return false;
}

/**
 * Exact closed-form binomial helper C(n, k).
 */
function nChooseK(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let res = 1;
  const kk = Math.min(k, n - k);
  for (let i = 1; i <= kk; i++) {
    res = (res * (n - kk + i)) / i;
  }
  return res;
}

/**
 * Computes exact PMF of keeping the highest `keepK` (or lowest `keepK`) dice from `numDice` fair d6s.
 * Runs in O(numDice * keepK * 6 * sumRange) with exact closed-form probabilities (no Monte Carlo).
 */
function exactOrderStatSumPmf(
  numDice: number,
  keepK: number,
  direction: "highest" | "lowest"
): Map<number, number> {
  if (keepK <= 0 || numDice <= 0) {
    return new Map([[0, 1]]);
  }
  const effKeep = Math.min(numDice, keepK);
  const faces = direction === "highest" ? [6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6];

  // DP state keyed by `${remDice}:${remSlots}:${sum}` -> count of ordered die tuples
  let dp = new Map<string, number>([[`${numDice}:${effKeep}:0`, 1]]);
  for (const face of faces) {
    const next = new Map<string, number>();
    const isLastFace = face === faces[faces.length - 1];
    for (const [key, ways] of dp.entries()) {
      const [remStr, slotStr, sumStr] = key.split(":");
      const rem = Number(remStr);
      const slots = Number(slotStr);
      const curSum = Number(sumStr);

      const minC = isLastFace ? rem : 0;
      const maxC = rem;
      for (let c = minC; c <= maxC; c++) {
        const mult = nChooseK(rem, c);
        const take = Math.min(c, slots);
        const nKey = `${rem - c}:${slots - take}:${curSum + take * face}`;
        next.set(nKey, (next.get(nKey) ?? 0) + ways * mult);
      }
    }
    dp = next;
  }

  const totalOutcomes = Math.pow(6, numDice);
  const pmf = new Map<number, number>();
  for (const [key, ways] of dp.entries()) {
    const sum = Number(key.split(":")[2]);
    pmf.set(sum, (pmf.get(sum) ?? 0) + ways / totalOutcomes);
  }
  return pmf;
}

/**
 * Exact closed-form Injury Odds combinatorics for `Tank-Splitter Sword` (`Melt Armour`, Prussia p. 17):
 * Pre-sets 1 die of the Injury pool (`poolSize = keepCount + |injuryDiceMod|`) to `6` before rolling
 * the remaining `poolSize - 1` dice, then applies standard highest/lowest keep and injury brackets.
 */
export function computeMeltArmourInjuryOddsExact(
  input: MeltArmourInjuryOddsInput
): MeltArmourInjuryOddsResult {
  const {
    rulesetDice,
    keepCount,
    injuryDiceMod,
    netFlatMod,
    forceMinorHit,
    forceTakenDown,
    forceBloodOnly,
    soporificSmogMinorToDown,
    standfastDownToMinor,
    minorCountsAsNoEffect,
    isGolem,
    hasUnspentTough,
    oracleBeastCloakActive,
  } = input;

  const poolSize = keepCount + Math.abs(injuryDiceMod);

  // Forced no-roll outcomes mirror standard computeInjuryOdds
  if (forceMinorHit || forceTakenDown || forceBloodOnly) {
    const pmf = new Map<number, number>([[0, 1]]);
    const minorHitProb = forceMinorHit || forceBloodOnly ? 1 : 0;
    const downProb = forceTakenDown ? 1 : 0;
    return {
      keepCount,
      injuryDiceMod,
      poolSize,
      netFlatMod,
      noEffectProb: 0,
      minorHitProb,
      downProb,
      regularDownProb: downProb,
      stripToughProb: 0,
      outOfActionProb: 0,
      pmf,
    };
  }

  const remainingToRoll = Math.max(0, poolSize - 1);
  let rawSumPmf: Map<number, number>;
  if (injuryDiceMod >= 0) {
    // Pre-set '6' is always kept among highest `keepCount` dice; roll remaining and keep highest `keepCount - 1`.
    const subPmf = exactOrderStatSumPmf(remainingToRoll, keepCount - 1, "highest");
    rawSumPmf = new Map<number, number>();
    for (const [s, p] of subPmf.entries()) {
      const total = s + 6 + netFlatMod;
      rawSumPmf.set(total, (rawSumPmf.get(total) ?? 0) + p);
    }
  } else {
    // Pre-set '6' is >= every rolled die, and `remainingToRoll >= keepCount`, so keeping lowest `keepCount`
    // always keeps the lowest `keepCount` of the `remainingToRoll` rolled dice (dropping the pre-set 6).
    const subPmf = exactOrderStatSumPmf(remainingToRoll, keepCount, "lowest");
    rawSumPmf = new Map<number, number>();
    for (const [s, p] of subPmf.entries()) {
      const total = s + netFlatMod;
      rawSumPmf.set(total, (rawSumPmf.get(total) ?? 0) + p);
    }
  }

  const { noEffectMax, minorMax, downMax } = rulesetDice.injuryBrackets;
  let noEffectProb = 0;
  let minorHitProb = 0;
  let regularDownProb = 0;
  let stripToughProb = 0;
  let outOfActionProb = 0;

  for (const [total, prob] of rawSumPmf.entries()) {
    let bracket: "NO_EFFECT" | "MINOR_HIT" | "DOWN" | "OUT_OF_ACTION";
    if (total <= noEffectMax) {
      bracket = "NO_EFFECT";
    } else if (total <= minorMax) {
      bracket = "MINOR_HIT";
    } else if (total <= downMax) {
      bracket = "DOWN";
    } else {
      bracket = "OUT_OF_ACTION";
    }

    if (bracket === "MINOR_HIT" && soporificSmogMinorToDown) {
      bracket = "DOWN";
    }
    if (bracket === "MINOR_HIT" && minorCountsAsNoEffect) {
      bracket = "NO_EFFECT";
    }
    if (oracleBeastCloakActive && (bracket === "DOWN" || bracket === "OUT_OF_ACTION")) {
      bracket = "MINOR_HIT";
    }
    if (bracket === "DOWN" && (standfastDownToMinor || isGolem)) {
      bracket = "MINOR_HIT";
    }

    if (bracket === "OUT_OF_ACTION" && hasUnspentTough) {
      stripToughProb += prob;
    } else if (bracket === "OUT_OF_ACTION") {
      outOfActionProb += prob;
    } else if (bracket === "DOWN") {
      regularDownProb += prob;
    } else if (bracket === "MINOR_HIT") {
      minorHitProb += prob;
    } else {
      noEffectProb += prob;
    }
  }

  return {
    keepCount,
    injuryDiceMod,
    poolSize,
    netFlatMod,
    noEffectProb,
    minorHitProb,
    downProb: regularDownProb + stripToughProb,
    regularDownProb,
    stripToughProb,
    outOfActionProb,
    pmf: rawSumPmf,
  };
}

/**
 * Live Injury Roll die generator for `Tank-Splitter Sword` (`Melt Armour`):
 * Sets 1 die to `6` before rolling the remaining `poolSize - 1` dice.
 */
export function rollMeltArmourInjuryDice(
  keepCount: 1 | 2 | 3 | 4,
  injuryDiceMod: number,
  rng: () => number
): number[] {
  const poolSize = keepCount + Math.abs(injuryDiceMod);
  const remaining = Math.max(0, poolSize - 1);
  const dice: number[] = [6];
  for (let i = 0; i < remaining; i++) {
    dice.push(Math.floor(rng() * 6) + 1);
  }
  return dice;
}

/* ============================================================================
 * Abyssinia, Papal States, Éire Rangers & Kingdom of Alba (v1.1)
 * ========================================================================== */

export function unitHasChewa(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (isUnitUpgradePurchased(profile, "ab_chewa", catalog)) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_chewa", "up_chewa"], ["chewa"]);
}

export function countChewaAdjacentFriendlies(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  targetProfile: UnitProfile,
  targetState: UnitState
): number {
  let count = 0;
  for (const friend of state.rosters[attackerProfile.side].profiles) {
    if (friend.id === attackerProfile.id) continue;
    const fu = state.units[friend.id];
    if (!isAlive(fu, ruleset.statusFlags)) continue;
    const gap = measureBaseEdgeInches(friend, fu, targetProfile, targetState);
    if (gap <= 1.0 + 1e-4) {
      count += 1;
      if (count >= 2) return 2;
    }
  }
  return count;
}

export function unitGetsAbyssiniaShortRangeMarksmanship(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile,
  opts: {
    isRangedAttack: boolean;
    isLongRange: boolean;
    isGrenade: boolean;
    isHeavy: boolean;
  }
): boolean {
  if (!opts.isRangedAttack || opts.isLongRange || opts.isGrenade || opts.isHeavy) {
    return false;
  }
  if (
    !unitIsNonMercenaryNewAntiochVariant(
      state,
      catalog,
      profile,
      NEW_ANTIOCH_FACTION_IDS.abyssinia
    )
  ) {
    return false;
  }
  const baseId = catalog
    ? resolveBaseArchetypeModelId(catalog, profile)
    : normId(profile.modelId ?? "");
  return baseId === "md_lieutenant" || baseId === "md_yeoman";
}

export function isShotelWeapon(
  weaponId: string | undefined | null,
  weaponName?: string | null
): boolean {
  return normId(weaponId ?? "") === "eq_shotel" || normName(weaponName ?? "") === "shotel";
}

export function unitHasAnfarro(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_anfarrowarriorscrown"],
    ["anfarro warriors crown", "anfarro"]
  );
}

export function unitCarriesHolyWaterOfLalibela(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_holywateroflalibela"],
    ["holy water of lalibela"]
  );
}

export function unitHasActiveHolyWaterOfLalibela(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (uState?.flags.includes("holy_water_lalibela")) {
    return true;
  }
  if (uState?.flags.includes("holy_water_declined")) {
    return false;
  }
  return unitCarriesHolyWaterOfLalibela(profile, catalog);
}

export function unitHasTabot(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_tabot"], ["tabot"]);
}

export function findLiveFriendlyTabotBearers(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): UnitProfile[] {
  const out: UnitProfile[] = [];
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!isAlive(u, ruleset.statusFlags)) continue;
    if (unitHasTabot(p, ruleset.catalog)) {
      out.push(p);
    }
  }
  return out;
}

export function unitHasBlessedPsalmAction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  if (normId(profile.modelId ?? "") === "md_holywarrior") {
    return true;
  }
  void state;
  return hasToken(
    profile,
    catalog,
    ["ab_blessedpsalmaction", "ab_blessedpsalm"],
    ["blessed psalm", "blessed psalm action"]
  );
}

export function unitHasAriseAndBeHealedAction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (
    rawMid === "md_holywarrior" ||
    rawMid === "md_trenchcleric_lector" ||
    rawMid === "md_trenchcleric_eire"
  ) {
    return true;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : rawMid;
  if (
    baseId === "md_trenchcleric" &&
    (effFid === NEW_ANTIOCH_FACTION_IDS.papal || effFid === NEW_ANTIOCH_FACTION_IDS.eire)
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_ariseandbehealed", "ab_ariseandbehealedaction"],
    ["arise and be healed", "arise and be healed action"]
  );
}

export function unitHasSupremePontiffsCrucifix(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_supremepontiffscrucifix", "eq_supremepontiffcrucifix"],
    ["supreme pontiff s crucifix", "supreme pontiffs crucifix"]
  );
}

export function unitHasEireBerserker(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (isUnitUpgradePurchased(profile, "ab_berserker", catalog)) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_berserker", "up_berserker"], ["berserker"]);
}

export function unitGetsEireHitAndRunTactics(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  targetProfile: UnitProfile
): boolean {
  return unitIsNonMercenaryNewAntiochVariant(
    state,
    catalog,
    targetProfile,
    NEW_ANTIOCH_FACTION_IDS.eire
  );
}

export function unitHasAwaySerpentsAction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_trenchcleric_eire") {
    return true;
  }
  const effFid = catalog ? resolveUnitEffectiveFactionId(state, catalog, profile) : null;
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : rawMid;
  if (effFid === NEW_ANTIOCH_FACTION_IDS.eire && baseId === "md_trenchcleric") {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_awayserpentsaction", "ab_awayserpents"],
    ["away serpents", "away serpents action"]
  );
}

export function unitHasBagpipes(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_bagpipes", "ab_bagpipes", "up_bagpipes"],
    ["bagpipes"]
  );
}

export function unitHasAlbaCelticMachineArmour(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  if (
    !unitIsNonMercenaryNewAntiochVariant(
      state,
      catalog,
      profile,
      NEW_ANTIOCH_FACTION_IDS.alba
    )
  ) {
    return false;
  }
  return hasToken(
    profile,
    catalog,
    [
      "eq_machinearmour",
      "eq_highlandmachinearmour",
      "up_machinearmour",
      "up_highlandmachinearmour",
    ],
    ["machine armour", "machine armor", "celtic machine armour", "celtic machine armor"]
  );
}

export function unitHasAlbaRampantCharge(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  return unitIsNonMercenaryNewAntiochVariant(
    state,
    catalog,
    profile,
    NEW_ANTIOCH_FACTION_IDS.alba
  );
}

/**
 * Checks whether a live friendly bearer within 8" (base-edge 3D) grants `NEGATE FEAR`
 * via either:
 * - `Onward Christian Soldiers!` (Trench Cleric / Feldkaplan / Holy Warrior -> friendly `NEW ANTIOCH` models; NOT Éire Trench Cleric)
 * - Kingdom of Alba `Bagpipes` (8" aura to any friendly model)
 */
export function findFriendlyNewAntiochNegateFearAura(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NewAntiochNegateFearAuraMatch | null {
  const profile = findProfile(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !isAlive(uState, ruleset.statusFlags)) {
    return null;
  }
  const effFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const unitKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFid, profile);
  const isNewAntiochUnit = unitKws.has("NEW ANTIOCH");

  let best: NewAntiochNegateFearAuraMatch | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const fu = state.units[friend.id];
    if (!isAlive(fu, ruleset.statusFlags)) continue;

    let sourceLabel: string | null = null;
    if (unitHasBagpipes(friend, ruleset.catalog)) {
      sourceLabel = "Bagpipes";
    } else if (
      isNewAntiochUnit &&
      unitHasOnwardChristianSoldiers(state, ruleset.catalog, friend)
    ) {
      sourceLabel = "Onward Christian Soldiers!";
    }
    if (!sourceLabel) continue;

    const gap = measureBaseEdgeInches(profile, uState, friend, fu);
    if (gap <= 8.0 + 1e-4 && (!best || gap < best.gapInches)) {
      best = {
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        sourceLabel,
        gapInches: gap,
      };
    }
  }
  return best;
}

/* ============================================================================
 * The Red Brigade (v1.0.2 — Trench Dogs Anchored to p. 8, Ignoring Draft p. 9)
 * ========================================================================== */

export function unitHasRedBrigadeNoRetreat(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile
): boolean {
  return unitIsNonMercenaryNewAntiochVariant(
    state,
    catalog,
    profile,
    NEW_ANTIOCH_FACTION_IDS.redBrigade
  );
}

export function unitHasRedBanner(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_redbanner"], ["red banner"]);
}

export function unitIsRedBrigadeTrenchDog(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : rawMid;
  return (
    rawMid === "md_trenchdogsoftheredbrigade" ||
    baseId === "md_trenchdogsoftheredbrigade"
  );
}

export function unitHasRedBrigadeTeethAndClaws(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitIsRedBrigadeTrenchDog(profile, catalog)) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_teethandclaws"], ["teeth and claws"]);
}

export function unitHasRedBrigadeAttackDog(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitIsRedBrigadeTrenchDog(profile, catalog)) {
    return false;
  }
  if (isUnitUpgradePurchased(profile, "ab_attackdog", catalog)) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_attackdog", "up_attackdog"], ["attack dog"]);
}

export function unitHasRedBrigadeGuardDog(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitIsRedBrigadeTrenchDog(profile, catalog)) {
    return false;
  }
  if (isUnitUpgradePurchased(profile, "ab_guarddog", catalog)) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_guarddog", "up_guarddog"], ["guard dog"]);
}

export function unitCannotFireEquippedGrenades(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitIsRedBrigadeTrenchDog(profile, catalog);
}

export function unitHasStrengthThroughPain(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawMid = normId(profile.modelId ?? "");
  if (rawMid === "md_crimsoncommunicant") {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_strengththroughpain"],
    ["strength through pain"]
  );
}

/**
 * Red Brigade `Guard Dog` (p. 8): Enemy models cannot use `INFILTRATOR` to deploy
 * within 16" (base-edge 3D) of a live Guard Dog, regardless of LoS.
 */
export function findBlockingEnemyGuardDogForInfiltrator(
  state: MatchState,
  ruleset: RulesetConstants,
  deployerProfile: UnitProfile,
  candidatePose: { x: number; y: number; z: number; rot: number }
): { unitId: string; code: string; name: string; gapInches: number } | null {
  const oppSide = oppSideOf(deployerProfile.side);
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!isAlive(eu, ruleset.statusFlags)) continue;
    if (!unitHasRedBrigadeGuardDog(ep, ruleset.catalog)) continue;
    const gap = measureBaseEdgeInches(deployerProfile, candidatePose, ep, eu);
    if (gap < 16.0 - 1e-4) {
      return {
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        gapInches: Number(gap.toFixed(1)),
      };
    }
  }
  return null;
}

/* ============================================================================
 * Unified Combat, Dash, Morale & Special Action Evaluators
 * ========================================================================== */

/**
 * Checks whether the opponent is prohibited from spending the attacker's `BLOOD MARKERS`
 * to add `-DICE` to this attack's Success Roll:
 * - Sniper Priest `Absolute Faith` (Ranged attacks only; Melee unaffected)
 * - Crimson Communicant `Strength through Pain` (Fight ACTION Success Rolls only; Ranged unaffected)
 */
export function unitBlocksOpponentBloodSpendOnAttack(
  attackerProfile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  opts: {
    isRangedAttack: boolean;
    isMeleeAttack: boolean;
    actionMode: string;
  }
): boolean {
  if (opts.isRangedAttack && unitHasAbsoluteFaith(attackerProfile, catalog)) {
    return true;
  }
  if (
    opts.actionMode === "fight" &&
    unitHasStrengthThroughPain(attackerProfile, catalog)
  ) {
    return true;
  }
  return false;
}

export function resolveNewAntiochInnateMeleeProfile(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): NewAntiochInnateMeleeProfile | null {
  if (unitHasRedBrigadeTeethAndClaws(profile, catalog)) {
    return {
      id: "ab_teethandclaws",
      name: "Teeth and Claws",
      keywords: [],
      rulesText: "Unarmed Melee Attack without unarmed penalties.",
    };
  }
  return null;
}

export function evaluateNewAntiochDashModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { diceMod: number; badges: string[] } {
  const profile = findProfile(state, unitId);
  if (!profile) {
    return { diceMod: 0, badges: [] };
  }
  let diceMod = 0;
  const badges: string[] = [];
  if (unitHasRapidAssault(profile, ruleset.catalog)) {
    diceMod += 1;
    badges.push("⚡ Rapid Assault +1D");
  }
  return { diceMod, badges };
}

/**
 * Counts how many `+1` Melee bonuses from `Anfarro` and `Attack Dog` are ALREADY baked
 * into `attackerBaseMeleeStat` (TC export guard so neither ever double-dips!).
 */
function computeExpectedBaseMeleeWithoutAnfarroOrAttackDog(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): number {
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);

  let base = catModel?.meleeDice ?? 0;
  if (
    baseId === "md_mechanisedheavyinfantry" &&
    effFid === NEW_ANTIOCH_FACTION_IDS.alba
  ) {
    base = 1;
  }

  let advBonus = 0;
  for (const adv of profile.loadout?.advancements ?? []) {
    const low = normId(adv.id);
    const nm = normName(adv.name);
    if (low === "sk_meleeproficiency" || nm.startsWith("melee proficiency")) {
      const mult = adv.name.match(/\((?:x|×)(\d+)\)/i);
      advBonus += mult ? Math.max(1, Number.parseInt(mult[1], 10)) : 1;
    }
  }

  let injPenalty = 0;
  for (const inj of profile.loadout?.injuries ?? []) {
    const low = normId(inj.id);
    const nm = normName(inj.name);
    if (
      low === "in_muscledamage" ||
      low === "in_muscle" ||
      low === "in_handwound" ||
      low === "in_hand" ||
      nm.startsWith("muscle damage") ||
      nm.startsWith("hand wound")
    ) {
      const mult = inj.name.match(/\((?:x|×)(\d+)\)/i);
      injPenalty += mult ? Math.max(1, Number.parseInt(mult[1], 10)) : 1;
    }
  }

  return base + advBonus - injPenalty;
}

export function evaluateNewAntiochAttackActionModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  actionMode: string;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  isGrenade: boolean;
  isHeavy: boolean;
  isLongRange: boolean;
  attackerBaseMeleeStat?: number | null;
}): NewAntiochAttackActionResult {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerState,
    targetProfile,
    targetState,
    actionMode,
    isRangedAttack,
    isMeleeAttack,
    isTorture,
    isGrenade,
    isHeavy,
    isLongRange,
    attackerBaseMeleeStat,
  } = input;
  const { catalog } = ruleset;
  const terms: NewAntiochModifierTerm[] = [];
  let stripBakedMeleeCount = 0;

  // 1. Sniper Priest `Aim ACTION` (+2D Ranged Success Rolls for rest of Activation)
  if (isRangedAttack && unitHasSniperAimActive(state, attackerProfile.id)) {
    terms.push({ label: "Aim ACTION", value: 2 });
  }

  // 2. Abyssinia `Short-Range Marksmanship` (+1D Short Range Ranged on Lieutenant / Yeomen, non-Grenade, non-HEAVY)
  if (
    unitGetsAbyssiniaShortRangeMarksmanship(state, catalog, attackerProfile, {
      isRangedAttack,
      isLongRange,
      isGrenade,
      isHeavy,
    })
  ) {
    terms.push({ label: "Short-Range Marksmanship", value: 1 });
  }

  // 3. Melee modifiers (excluding Torture)
  const isTrueMelee = isMeleeAttack && !isTorture;
  if (isTrueMelee) {
    // Abyssinia `Chewa` (+1D per OTHER friendly model within 1" of target, max +2D)
    if (targetProfile && targetState && unitHasChewa(attackerProfile, catalog)) {
      const bonus = countChewaAdjacentFriendlies(
        state,
        ruleset,
        attackerProfile,
        targetProfile,
        targetState
      );
      if (bonus > 0) {
        terms.push({ label: `Chewa (+${bonus} Adjacent Allies)`, value: bonus });
      }
    }

    // TC baked-stat guard for `Anfarro (Warriors Crown)` (+1D Melee) and `Attack Dog` (+1D Melee)
    const hasAnfarro = unitHasAnfarro(attackerProfile, catalog);
    const hasAttackDog = unitHasRedBrigadeAttackDog(attackerProfile, catalog);
    const totalExpectedItemMeleeBonus = (hasAnfarro ? 1 : 0) + (hasAttackDog ? 1 : 0);
    if (totalExpectedItemMeleeBonus > 0 && typeof attackerBaseMeleeStat === "number") {
      const expectedUnbaked = computeExpectedBaseMeleeWithoutAnfarroOrAttackDog(
        state,
        catalog,
        attackerProfile
      );
      const alreadyBaked = Math.max(
        0,
        Math.min(totalExpectedItemMeleeBonus, attackerBaseMeleeStat - expectedUnbaked)
      );
      stripBakedMeleeCount = alreadyBaked;
      if (hasAnfarro) {
        terms.push({ label: "Anfarro (Warriors Crown)", value: 1 });
      }
      if (hasAttackDog) {
        terms.push({ label: "Attack Dog", value: 1 });
      }
    }

    // Red Brigade Crimson Communicant `Strength through Pain` (+1D Melee per BLOOD MARKER on self)
    if (unitHasStrengthThroughPain(attackerProfile, catalog)) {
      const ownBlood = Math.max(0, Math.round(attackerState.markers.blood ?? 0));
      if (ownBlood > 0) {
        terms.push({
          label: `Strength through Pain (${ownBlood} Blood)`,
          value: ownBlood,
        });
      }
    }

    // Éire Rangers `Hit & Run Tactics` (-1D on enemy Melee Attacks targeting a retreating Éire model)
    if (
      actionMode === "free_strike" &&
      targetProfile &&
      unitGetsEireHitAndRunTactics(state, catalog, targetProfile)
    ) {
      terms.push({ label: "Hit & Run Tactics (Retreat)", value: -1 });
    }
  }

  return { terms, stripBakedMeleeCount };
}

export function evaluateNewAntiochInjuryModifiers(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  targetState: UnitState;
  targetKws: ReadonlySet<string>;
  targetTotalArmourBeforeIgnore: number;
  weaponId: string;
  weaponName: string;
  isMeleeAttack: boolean;
  isTorture: boolean;
  hasShrapnel: boolean;
}): NewAntiochInjuryResult {
  const {
    state,
    catalog,
    attackerProfile,
    targetProfile,
    targetState,
    targetKws,
    targetTotalArmourBeforeIgnore,
    weaponId,
    weaponName,
    isMeleeAttack,
    isTorture,
    hasShrapnel,
  } = input;

  const injuryTerms: NewAntiochModifierTerm[] = [];
  const isTrueMelee = isMeleeAttack && !isTorture;

  // 1. Combat Engineer `Engineer Body Armour` (`Ballistic Box Armour`, NA p. 12):
  // -1 INJURY DICE to incoming SHRAPNEL Injury Rolls even if IGNORE ARMOUR applies, plus NEGATE SHRAPNEL.
  const hasEngArmour = unitHasEngineerBodyArmour(targetProfile, catalog);
  if (hasEngArmour && hasShrapnel) {
    injuryTerms.push({
      label: "Ballistic Box Armour (vs SHRAPNEL)",
      value: -1,
    });
  }

  // 2. Combat Medic `Finish the Fallen` (NA p. 13):
  // +1 INJURY DICE on Melee Attacks vs Down targets lacking BLACK GRAIL and DEMONIC.
  if (
    isTrueMelee &&
    targetState.flags.includes("down") &&
    !targetKws.has("BLACK GRAIL") &&
    !targetKws.has("DEMONIC") &&
    unitHasFinishTheFallen(attackerProfile, catalog)
  ) {
    injuryTerms.push({ label: "Finish the Fallen (vs Down)", value: 1 });
  }

  // 3. Free State of Prussia `Holy Smoke` (Prussia p. 15):
  // -1 INJURY DICE on Injury Rolls for attacks that hit the Feldkaplan.
  if (unitHasActiveHolySmoke(targetProfile, targetState, catalog)) {
    injuryTerms.push({ label: "Holy Smoke", value: -1 });
  }

  // 4. Free State of Prussia `Tank-Splitter Sword` (`Melt Armour`, Prussia p. 17)
  const meltArmourActive =
    isTrueMelee &&
    isTankSplitterSwordWeapon(weaponId, weaponName) &&
    targetTriggersTankSplitterMeltArmour(
      state,
      catalog,
      targetProfile,
      targetTotalArmourBeforeIgnore
    );

  // 5. Abyssinia `Shotel` (`Bypass Shield`, NA p. 15)
  const shotelBypassShield = isTrueMelee && isShotelWeapon(weaponId, weaponName);

  return {
    injuryTerms,
    meltArmourActive,
    shotelBypassShield,
    negatesShrapnel: hasEngArmour,
  };
}

export function evaluateNewAntiochEnvironmentalInjuryModifiers(
  profile: UnitProfile,
  _uState: UnitState | undefined,
  catalog: RulesetCatalog | undefined,
  hazard: { hasShrapnel?: boolean } = {}
): { injuryDiceMod: number; badges: string[]; negatesShrapnel: boolean } {
  let injuryDiceMod = 0;
  const badges: string[] = [];
  const hasEngArmour = unitHasEngineerBodyArmour(profile, catalog);
  if (hasEngArmour && hazard.hasShrapnel) {
    injuryDiceMod -= 1;
    badges.push("🛡 Ballistic Box Armour vs SHRAPNEL −1 InjD");
  }
  return {
    injuryDiceMod,
    badges,
    negatesShrapnel: hasEngArmour,
  };
}

export function evaluateNewAntiochSideMoraleModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): NewAntiochSideMoraleResult {
  let moraleDiceMod = 0;
  const badges: string[] = [];
  const roster = state.rosters[side];
  const rosterFac = roster.faction
    ? ruleset.catalog.factions[roster.faction]?.id ?? roster.faction
    : null;

  // Kingdom of Alba `Brave` (NA p. 18): +1 DICE to Alba Morale Checks
  const isAlbaSide =
    rosterFac === NEW_ANTIOCH_FACTION_IDS.alba ||
    roster.profiles.some(
      (p) =>
        resolveUnitEffectiveFactionId(state, ruleset.catalog, p) ===
        NEW_ANTIOCH_FACTION_IDS.alba
    );
  if (isAlbaSide) {
    moraleDiceMod += 1;
    badges.push("🏴 Brave (Alba) +1D");
  }

  // Red Brigade `Red Banner` (`Blood of Martyrs`, Red Brigade p. 7):
  // +2 DICE to Morale Checks while bearer is on the battlefield and neither Down nor Out of Action.
  const standingRedBannerBearer = roster.profiles.find((p) => {
    const u = state.units[p.id];
    if (!isAlive(u, ruleset.statusFlags) || u.flags.includes("down")) {
      return false;
    }
    return unitHasRedBanner(p, ruleset.catalog);
  });
  if (standingRedBannerBearer) {
    moraleDiceMod += 2;
    badges.push(`🚩 Red Banner ([${standingRedBannerBearer.code}]) +2D`);
  }

  return { moraleDiceMod, badges };
}

/**
 * Evaluates New Antioch / Prussia / Abyssinia / Éire special ACTION roll modifiers
 * (Aim +2D, Expert Medic +2D on Treat, Holy Water of Lalibela +1D on Blood/Infection-removing actions,
 * Away Serpents! -1D vs >=40mm base).
 */
export function evaluateNewAntiochSpecialActionRollBonus(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  actorProfile: UnitProfile;
  actorState: UnitState;
  actionId: NewAntiochSpecialActionId;
  targetProfile?: UnitProfile | null;
}): { diceMod: number; badges: string[]; isRisky: boolean; requiresRoll: boolean } {
  const { ruleset, actorProfile, actorState, actionId, targetProfile } = input;
  const { catalog } = ruleset;

  if (actionId === "blessed_psalm") {
    return { diceMod: 0, badges: ["Blessed Psalm (No Roll)"], isRisky: false, requiresRoll: false };
  }
  if (actionId === "hold_your_fire") {
    return { diceMod: 0, badges: ["Hold Your Fire! (No Roll)"], isRisky: false, requiresRoll: false };
  }

  let diceMod = 0;
  const badges: string[] = [];

  if (actionId === "aim") {
    diceMod += 2;
    badges.push("🎯 Aim +2D");
  } else if (actionId === "treat") {
    if (unitHasExpertMedic(actorProfile, catalog)) {
      diceMod += 2;
      badges.push("🩺 Expert Medic +2D");
    }
    if (unitHasActiveHolyWaterOfLalibela(actorProfile, actorState, catalog)) {
      diceMod += 1;
      badges.push("💧 Holy Water of Lalibela +1D");
    }
  } else if (actionId === "arise_and_be_healed") {
    if (unitHasActiveHolyWaterOfLalibela(actorProfile, actorState, catalog)) {
      diceMod += 1;
      badges.push("💧 Holy Water of Lalibela +1D");
    }
  } else if (actionId === "away_serpents") {
    if (targetProfile && getBaseMaxDiameterMm(targetProfile.base) >= 40 - 1e-3) {
      diceMod -= 1;
      badges.push("🐍 Target ≥40mm −1D");
    }
  }

  return { diceMod, badges, isRisky: true, requiresRoll: true };
}

/** Re-exported convenience reference for Gunslinger checks in callers. */
export { unitHasGunslinger };

/* ============================================================================
 * M8B.2: Hold Your Fire! (`ab_holdyourfireaction`) & Atonement Bell (`eq_atonementbell`)
 * ========================================================================== */

/**
 * New Antioch p. 9 / Prussia p. 19 (`Hold Your Fire! ACTION`):
 * Available on Lieutenant (`md_lieutenant`, `md_lieutenant_alba`) and Prussian
 * Hauptmann (`md_hauptmann`), explicitly EXCLUDED on Éire `md_lieutenant_eire`
 * (*Loose Formation* replaces Hold Your Fire! with SKIRMISHER).
 */
export function unitHasHoldYourFireAction(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId ?? "");
  if (rawId === "md_lieutenant_eire") return false;
  if (
    rawId === "md_lieutenant" ||
    rawId === "md_lieutenant_alba" ||
    rawId === "md_hauptmann"
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_holdyourfireaction", "ab_holdyourfire"],
    ["hold your fire", "hold your fire action"]
  );
}

export function isAtonementBellWeapon(
  sourceId: string | undefined | null,
  weaponName?: string | null
): boolean {
  const sid = normId(sourceId ?? "");
  if (sid === "eq_atonementbell") return true;
  return normName(weaponName ?? "") === "atonement bell";
}

export function unitHasAtonementBell(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_atonementbell", "ab_channelledsorrow"],
    ["atonement bell", "channelled sorrow"]
  );
}
