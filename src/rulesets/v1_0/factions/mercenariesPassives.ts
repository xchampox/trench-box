import type {
  BaseShape,
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  factionInheritsFrom,
  resolveCanonicalEquipmentId,
  resolveCatalogModel,
} from "../index";
import {
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "../passiveModifiers";

/* ============================================================================
 * Mercenaries Compendium (v1.1) & Core Rulebook 1G Trench Companion (p. 74)
 * 7th & Final Canonical Book-Matched Leaf Module (Milestone 5I)
 *
 * Strict one-way leaf module: imports ONLY engine/types, ../index,
 * ../loadoutRules, and ../passiveModifiers.
 * ========================================================================== */

/* ============================================================================
 * Co-Located 3-Set Allowlists (Aggregated by trenchCompanion.ts)
 *
 * Strict All-or-Nothing Honesty — excluded from all 3 sets (stay ⚠ v0.1):
 * - Mendelist Ammo Monk `Faithful Followers` (`ab_faithfulfollowers`)
 * - Combat Biologist `Vivisector` (`eq_vivisector`: unscripted Inflict Pain cascade)
 * - Observer `Voice of God ACTION` (`ab_voiceofgodaction`; `Eye of God` live in M8B.1)
 * - Mamluk Faris `Automaton Destrier` (`ab_automatondestrier`)
 * - Goetic Warlock `Goetic Portal` (`up_goeticportal`, `ab_goeticportal`)
 * - Sin Eater `Devour the Guilty ACTION`, `Purge ACTION`, `Hunger for Sin`
 *   (`ab_devourtheguiltyaction`, `ab_purgeaction`, `ab_hungerforsin`)
 * - Trench Companion `Martyrdom Companion` (`ab_martyrdomcompanion`: `eq_martyrdomdevice` Detonate ACTION unscripted in v0.1)
 * - Trench Companion `Mercy Companion` (`ab_mercycompanion`: unscripted Down-drag clause)
 * - Simultaneous dual-unit FIRETEAM / joint-activation rules queued for v0.2
 *   (`ab_swornbrethren`, `ab_loyalbeast`, `up_loyalbeast`, `eq_trenchcompanion`)
 * ========================================================================== */

export const MERCENARIES_SCRIPTED_IDS: readonly string[] = [
  // Sister of Saint Cosmas (p. 5)
  "ab_expertmedic",
  "ab_finishthefallen",
  // Witchburner (p. 6)
  "ab_dignifiedconduct",
  "ab_divinejudgementaction",
  "ab_divinejudgement",
  "ab_elitist",
  "ab_foundguilty",
  "eq_gavelofjustice",
  // Mendelist Ammo Monk (p. 7) — Faithful Followers live in v0.2 (M8A.2)
  "ab_ammunitionsacramentaction",
  "ab_ammunitionsacrament",
  "ab_bulletoftheguidedpathsacrament",
  "ab_cartridgeofhiswrathsacrament",
  "ab_echoofhiswordsacrament",
  "ab_faithfulfollowers",
  // Communicant Anti-Tank Hunter (p. 8)
  "ab_ironfists",
  // Combat Biologist (p. 9) — Vivisector stays ⚠ v0.1 for Inflict Pain
  "ab_prizespecimens",
  // Observer (p. 10) — 100% automated (`Eye of God` M8B.1 + `Voice of God` M8B.2)
  "ab_eyeofgod",
  "ab_temporalfugue",
  "ab_voiceofgodaction",
  "ab_voiceofgod",
  "eq_spearofthesynod",
  // Scripture Guardian (p. 11)
  "ab_slow",
  "ab_scriptureguardian_slow",
  "eq_vengefulscripture",
  // Mamluk Faris (p. 12) — Sworn Brethren live in v0.2; Automaton Destrier stays ⚠ v0.1
  "ab_martialprowess",
  "ab_swornbrethren",
  "ab_swornbretheren",
  "eq_mamlukgreatsword",
  // Goetic Warlock (p. 13) — 100% automated in M8B.3a (incl. Goetic Portal)
  "ab_goeticmagick",
  "ab_disturbingpresence",
  "ab_barbedembrace",
  "eq_flayingironclaws",
  "up_necroticgaze",
  "ab_necroticgaze",
  "up_goeticportal",
  "ab_goeticportal",
  // Sin Eater (p. 14) — 100% automated in M8B.3b (Mulch, Devour, Purge, Hunger for Sin, Gluttony promotion)
  "eq_tenderisermaul",
  "ab_mulch",
  "ab_devourtheguiltyaction",
  "ab_devourtheguilty",
  "ab_purgeaction",
  "ab_purge",
  "ab_hungerforsin",
  // Core Rulebook p. 74: 1G Trench Companion — Loyal Beast live in v0.2; Mercy/Martyrdom Companion stay ⚠ v0.1
  "ab_agile",
  "ab_packloyalty",
  "ab_fierceloyalty",
  "ab_loyalbeast",
  "up_loyalbeast",
  "ab_teethandclaws",
  "ab_packmentality",
  "ab_guardian",
  "up_guardian",
  "up_companion_guardian",
  "ab_hellbeast",
  "up_hellbeast",
  "up_companion_hellbeast",
  "ab_martyrdomcompanion",
  "up_martyrdomcompanion",
  "up_companion_martyrdom",
];

export const MERCENARIES_BAKED_IDS: readonly string[] = [
  "ab_mercenary",
  "ab_specialtraining",
];

export const MERCENARIES_CAMPAIGN_IDS: readonly string[] = [
  "ab_battlefieldvivisection",
  "ab_gatherknowledge",
];

/**
 * Unscripted Mercenary/Companion IDs routed to the Mercenaries `⚠ v0.1` lore quip bucket.
 */
export const MERCENARIES_UNSCRIPTED_QUIP_IDS: ReadonlySet<string> = new Set([
  "eq_vivisector",
  "ab_automatondestrier",
  "ab_mercycompanion",
  "up_mercycompanion",
  "up_companion_mercy",
  "eq_trenchcompanion",
]);

/* ============================================================================
 * Public Types & Flag Constants
 * ========================================================================== */

export type MercenariesSpecialActionId =
  | "divine_judgement"
  | "ammunition_sacrament"
  | "voice_of_god"
  | "devour_the_guilty"
  | "purge";

export type AmmoSacramentKind = "guided" | "wrath" | "echo";

export const AMMO_SACRAMENT_FLAGS: Readonly<Record<AmmoSacramentKind, string>> = {
  guided: "ammo_sacrament_guided",
  wrath: "ammo_sacrament_wrath",
  echo: "ammo_sacrament_echo",
};

export type TenderiserMaulMode = "crushing" | "swinging";

export interface MercenariesModifierTerm {
  label: string;
  value: number;
}

export interface MercenaryAuraMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
}

export interface MercenaryInnateMeleeProfile {
  id: string;
  name: string;
  keywords: string[];
  rulesText: string;
  /** True for Communicant Anti-Tank Hunter `Iron Fists`: Off-Hand -1D on 2nd CLEAVE swing. */
  offHandOnSecondCleave?: boolean;
}

export interface VengefulScriptureUnmakingBonus {
  bloodCount: number;
  normalFlatMod: number;
  critFlatMod: number;
  critExtraInjuryDice: number;
  critIgnoreArmour: boolean;
}

export interface MercenariesInjuryModifiersResult {
  injuryDiceTerms: MercenariesModifierTerm[];
  normalFlatMod: number;
  critFlatMod: number;
  critExtraInjuryDice: number;
  critIgnoreArmour: boolean;
  flatModLabels: string[];
  critFlatModLabels: string[];
}

/* ============================================================================
 * Internal Normalization & Token Helpers
 * ========================================================================== */

function normId(raw?: string | null): string {
  return (raw ?? "").trim().toLowerCase();
}

function normName(raw?: string | null): string {
  return (raw ?? "")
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

function collectTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  const names = new Set<string>();
  const push = (id?: string | null, name?: string | null) => {
    const lid = normId(id);
    if (lid) {
      ids.add(lid);
      names.add(normName(lid));
    }
    const ln = normName(name);
    if (ln) names.add(ln);
  };

  if (profile.modelId && catalog) {
    const cm = resolveCatalogModel(catalog, profile.modelId);
    if (cm) {
      for (const aid of cm.abilityIds ?? []) {
        if (
          PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) &&
          !isUnitUpgradePurchased(profile, aid, catalog)
        ) {
          continue;
        }
        push(aid, catalog.abilities[aid]?.name);
      }
      for (const eid of cm.innateEquipment ?? []) {
        const canon = resolveCanonicalEquipmentId(catalog, eid) ?? eid;
        push(eid, catalog.equipment[canon]?.name);
        push(canon);
      }
      for (const pid of cm.innatePowers ?? []) {
        push(pid, catalog.upgrades[pid]?.name ?? catalog.abilities[pid]?.name);
      }
    }
  }
  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq;
    push(eq, eq);
    if (canon !== eq) push(canon);
  }
  for (const ab of profile.loadout?.abilities ?? []) push(ab.id, ab.name);
  for (const eq of profile.loadout?.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id : eq.id;
    push(eq.id, eq.name);
    if (canon !== eq.id) push(canon);
  }
  for (const up of profile.loadout?.upgrades ?? []) push(up.id, up.name);
  for (const pid of profile.purchasedUpgrades ?? []) push(pid, pid);

  return { ids, names };
}

function hasToken(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  targetIds: readonly string[],
  targetNames: readonly string[]
): boolean {
  const { ids, names } = collectTokens(profile, catalog);
  for (const id of targetIds) {
    if (ids.has(id.toLowerCase())) return true;
  }
  for (const nm of targetNames) {
    if (names.has(normName(nm))) return true;
  }
  return false;
}

export function isMercenariesSpecialActionId(
  actionId: string
): actionId is MercenariesSpecialActionId {
  return (
    actionId === "divine_judgement" ||
    actionId === "ammunition_sacrament" ||
    actionId === "voice_of_god" ||
    actionId === "devour_the_guilty" ||
    actionId === "purge"
  );
}

/* ============================================================================
 * 1. Witchburner (Mercenaries Compendium p. 6)
 * ========================================================================== */

export function unitHasDignifiedConduct(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_witchburner") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_dignifiedconduct"], ["dignified conduct"]);
}

/**
 * Witchburner `Dignified Conduct` (p. 6): cannot Dash unless overridden by `Possessed`.
 */
export function isWitchburnerDashBlocked(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!unitHasDignifiedConduct(profile, catalog)) return false;
  if (uState?.flags.includes("possessed")) return false;
  return true;
}

export function unitHasElitist(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_witchburner") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_elitist"], ["elitist"]);
}

/**
 * Witchburner `Elitist` (p. 6): non-ELITE enemy models cannot make Free Strikes
 * when a Witchburner retreats from within 1".
 */
export function isEnemyBlockedFromFreeStrikeByElitist(
  retreatingProfile: UnitProfile,
  strikerProfile: UnitProfile,
  state: MatchState,
  catalog: RulesetCatalog
): boolean {
  if (!unitHasElitist(retreatingProfile, catalog)) return false;
  const strikerFid = resolveUnitEffectiveFactionId(state, catalog, strikerProfile);
  const strikerKws = resolveEffectiveUnitKeywords(state, catalog, strikerFid, strikerProfile);
  return !strikerKws.has("ELITE");
}

/**
 * Witchburner `Elitist` (p. 6): may take a normal Move or Charge ACTION while engaged
 * as long as NO enemy model within 1" has the ELITE Keyword.
 */
export function canElitistUnitIgnoreEngagement(
  state: MatchState,
  ruleset: RulesetConstants,
  moverProfile: UnitProfile,
  moverState: UnitState
): boolean {
  if (!unitHasElitist(moverProfile, ruleset.catalog)) return false;
  const oppSide = oppSideOf(moverProfile.side);
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    const gap = measureBaseEdgeDistanceInches(moverProfile, moverState, opp, ou);
    if (gap <= 1.0 + 1e-4) {
      const oppFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, opp);
      const oppKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, oppFid, opp);
      if (oppKws.has("ELITE")) {
        return false;
      }
    }
  }
  return true;
}

export function unitHasDivineJudgementAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_witchburner") {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_divinejudgementaction", "ab_divinejudgement"],
    ["divine judgement", "divine judgement action"]
  );
}

export function unitHasFoundGuilty(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_witchburner") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_foundguilty"], ["found guilty"]);
}

export function isTargetPartOfFallenWarband(
  state: MatchState,
  catalog: RulesetCatalog,
  targetProfile: UnitProfile
): boolean {
  const targetFid = resolveUnitEffectiveFactionId(state, catalog, targetProfile);
  if (
    targetFid &&
    (factionInheritsFrom(catalog, targetFid, "fc_hereticlegion") ||
      factionInheritsFrom(catalog, targetFid, "fc_cultoftheblackgrail") ||
      factionInheritsFrom(catalog, targetFid, "fc_courtofthesevenheadedserpent"))
  ) {
    return true;
  }
  const baseId = resolveBaseArchetypeModelId(catalog, targetProfile);
  if (baseId === "md_goeticwarlock" || baseId === "md_sineater") {
    return true;
  }
  const kws = resolveEffectiveUnitKeywords(state, catalog, targetFid, targetProfile);
  return (
    kws.has("HERETIC") ||
    kws.has("BLACK GRAIL") ||
    kws.has("THE COURT") ||
    kws.has("DEMONIC")
  );
}

export function shouldFoundGuiltyPlaceExtraBlood(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  sourceId: string;
}): boolean {
  const { state, catalog, attackerProfile, targetProfile, sourceId } = input;
  if (!unitHasFoundGuilty(attackerProfile, catalog)) return false;
  const lowSource = normId(sourceId);
  const isQualifyingAttack =
    lowSource === "eq_gavelofjustice" ||
    lowSource === "ab_divinejudgementaction" ||
    lowSource === "divine_judgement";
  if (!isQualifyingAttack) return false;
  return isTargetPartOfFallenWarband(state, catalog, targetProfile);
}

/* ============================================================================
 * 2. Mendelist Ammo Monk (Mercenaries Compendium p. 7)
 * ========================================================================== */

export function unitIsUnarmedAmmoMonk(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_mendelistammomonk") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_mendelistammomonk") {
    return true;
  }
  return false;
}

export function unitHasAmmunitionSacramentAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitIsUnarmedAmmoMonk(profile, catalog)) return true;
  return hasToken(
    profile,
    catalog,
    ["ab_ammunitionsacramentaction", "ab_ammunitionsacrament"],
    ["ammunition sacrament", "ammunition sacrament action"]
  );
}

export function getActiveAmmoSacrament(
  uState?: Pick<UnitState, "flags"> | null
): AmmoSacramentKind | null {
  if (!uState?.flags?.length) return null;
  if (uState.flags.includes(AMMO_SACRAMENT_FLAGS.guided)) return "guided";
  if (uState.flags.includes(AMMO_SACRAMENT_FLAGS.wrath)) return "wrath";
  if (uState.flags.includes(AMMO_SACRAMENT_FLAGS.echo)) return "echo";
  return null;
}

export function stripAmmoSacramentFlags(flags: readonly string[]): string[] {
  return flags.filter(
    (f) =>
      f !== AMMO_SACRAMENT_FLAGS.guided &&
      f !== AMMO_SACRAMENT_FLAGS.wrath &&
      f !== AMMO_SACRAMENT_FLAGS.echo
  );
}

export function getAmmoSacramentDisplayName(kind: AmmoSacramentKind): string {
  if (kind === "guided") return "Bullet of the Guided Path";
  if (kind === "wrath") return "Cartridge of His Wrath";
  return "Echo of His Word";
}

/**
 * Cartridge of His Wrath (p. 7): adds `BLAST 2"` and `SHRAPNEL` to Ranged Weapons
 * that do NOT have `AUTOMATIC`, `BLAST`, `HEAVY`, or `FLAMETHROWER`.
 */
export function weaponEligibleForCartridgeOfHisWrath(
  keywords: readonly string[],
  isRangedWeapon: boolean
): boolean {
  if (!isRangedWeapon) return false;
  for (const raw of keywords) {
    const kw = raw.trim().toUpperCase();
    if (
      kw === "HEAVY" ||
      kw === "FLAMETHROWER" ||
      kw === "BLAST" ||
      kw.startsWith("BLAST ") ||
      kw === "AUTOMATIC" ||
      kw.startsWith("AUTOMATIC ") ||
      kw.startsWith("AUTOMATIC(")
    ) {
      return false;
    }
  }
  return true;
}

/* ============================================================================
 * 3. Communicant Anti-Tank Hunter (p. 8) & Trench Companion (Rulebook p. 74)
 * ========================================================================== */

export function unitHasIronFists(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (
    catalog &&
    resolveBaseArchetypeModelId(catalog, profile) === "md_communicantantitankhunter"
  ) {
    return true;
  }
  return hasToken(profile, catalog, ["ab_ironfists"], ["iron fists"]);
}

export function unitIsTrenchCompanion(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId) === "md_trenchcompanion") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_trenchcompanion") {
    return true;
  }
  return false;
}

export function unitHasGuardianTraining(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitIsTrenchCompanion(profile, catalog)) return false;
  if (isUnitUpgradePurchased(profile, "ab_guardian", catalog)) return true;
  return hasToken(
    profile,
    catalog,
    ["ab_guardian", "up_guardian", "up_companion_guardian"],
    ["guardian", "special training guardian"]
  );
}

export function unitHasHellbeastTraining(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitIsTrenchCompanion(profile, catalog)) return false;
  if (isUnitUpgradePurchased(profile, "ab_hellbeast", catalog)) return true;
  return hasToken(
    profile,
    catalog,
    ["ab_hellbeast", "up_hellbeast", "up_companion_hellbeast"],
    ["hellbeast", "special training hellbeast"]
  );
}

export function unitHasMercyCompanionTraining(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitIsTrenchCompanion(profile, catalog)) return false;
  if (isUnitUpgradePurchased(profile, "ab_mercycompanion", catalog)) return true;
  return hasToken(
    profile,
    catalog,
    ["ab_mercycompanion", "up_mercycompanion", "up_companion_mercy"],
    ["mercy companion", "special training mercy companion"]
  );
}

/**
 * Trench Companion `Guardian` (Rulebook p. 74): enemy models cannot use `INFILTRATOR`
 * to deploy within 12" (base-edge 3D) of a live Guardian, regardless of LoS.
 */
export function findBlockingEnemyGuardianForInfiltrator(
  state: MatchState,
  ruleset: RulesetConstants,
  infiltratorSide: Side,
  candidateX: number,
  candidateY: number,
  candidateZ: number,
  candidateBase: BaseShape
): MercenaryAuraMatch | null {
  const oppSide = oppSideOf(infiltratorSide);
  const virtualProfile: UnitProfile = {
    id: "__infiltrator_probe__",
    code: "INF",
    name: "Infiltrator",
    side: infiltratorSide,
    unitType: "Infiltrator",
    base: candidateBase,
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    auras: [],
    keywords: ["INFILTRATOR"],
  };
  const virtualState: UnitState = {
    x: candidateX,
    y: candidateY,
    z: candidateZ,
    rot: 0,
    markers: {},
    flags: [],
  };

  let closest: MercenaryAuraMatch | null = null;
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    if (!unitHasGuardianTraining(ep, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(virtualProfile, virtualState, ep, eu);
    if (gap <= 12.0 + 1e-4 && (!closest || gap < closest.gapInches)) {
      closest = { unitId: ep.id, code: ep.code, name: ep.name, gapInches: gap };
    }
  }
  return closest;
}

/**
 * Resolves penalty-free innate unarmed melee profile for Mercenaries & Trench Companions:
 * - Communicant Anti-Tank Hunter `Iron Fists` (p. 8): `CLEAVE 2` with Off-Hand `-1D` on 2nd swing.
 * - Trench Companion `Teeth and Claws` (Rulebook p. 74): `+0D` unarmed melee;
 *   with `Hellbeast`: `+1 DICE, GAS` (Black Grail / Knights of Avarice) or `+1 DICE, FIRE` (other Fallen).
 */
export function resolveMercenaryInnateMeleeProfile(
  state: MatchState,
  catalog: RulesetCatalog,
  profile: UnitProfile
): MercenaryInnateMeleeProfile | null {
  if (unitHasIronFists(profile, catalog)) {
    return {
      id: "ab_ironfists",
      name: "Iron Fists",
      keywords: ["CLEAVE 2"],
      rulesText:
        "Unarmed Melee Attack (CLEAVE 2; Off-Hand -1 DICE modifier applies to the 2nd swing).",
      offHandOnSecondCleave: true,
    };
  }

  if (unitIsTrenchCompanion(profile, catalog)) {
    if (unitHasHellbeastTraining(profile, catalog)) {
      const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
      const isGasHellbeast = Boolean(
        effFid &&
          (factionInheritsFrom(catalog, effFid, "fc_cultoftheblackgrail") ||
            effFid === "fc_hereticlegion_fv_knightsofavarice")
      );
      const elementalKw = isGasHellbeast ? "GAS" : "FIRE";
      return {
        id: "ab_teethandclaws",
        name: `Teeth and Claws (Hellbeast — ${elementalKw})`,
        keywords: ["+1 DICE", elementalKw],
        rulesText: `Hellbeast Melee Attack (+1 DICE, ${elementalKw}).`,
      };
    }
    return {
      id: "ab_teethandclaws",
      name: "Teeth and Claws",
      keywords: [],
      rulesText: "Unarmed Melee Attack (no Unarmed penalty).",
    };
  }

  return null;
}

/* ============================================================================
 * 4. Combat Biologist (p. 9), Observer (p. 10) & Scripture Guardian (p. 11)
 * ========================================================================== */

export function isVivisectorWeapon(
  sourceId?: string | null,
  weaponName?: string | null
): boolean {
  return normId(sourceId) === "eq_vivisector" || normName(weaponName) === "vivisector";
}

/**
 * Combat Biologist `Vivisector` `Pain Amplifier` (p. 9):
 * Lower Melee Critical Success threshold (normally 12+) by 1 per BLOOD MARKER on target,
 * floored at 7+ so 2-6 remains Failure.
 */
export function computeVivisectorCritThreshold(
  baseCritThreshold: number,
  targetBloodMarkers: number
): number {
  const blood = Math.max(0, Math.round(targetBloodMarkers));
  return Math.max(7, Math.round(baseCritThreshold) - blood);
}

export function unitHasTemporalFugue(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_observer") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_temporalfugue"], ["temporal fugue"]);
}

export function isVengefulScriptureWeapon(
  sourceId?: string | null,
  weaponName?: string | null
): boolean {
  return (
    normId(sourceId) === "eq_vengefulscripture" ||
    normName(weaponName) === "vengeful scripture"
  );
}

/**
 * Scripture Guardian `Vengeful Scripture` `Unmaking` (p. 11):
 * Count target's BLOOD MARKERS (`B`) before spending Blood on the Injury Roll:
 * - Normal Hit: `+B` INJURY MODIFIER
 * - Critical Success: `IGNORE ARMOUR`, `+B` extra INJURY DICE (on top of standard Crit `+1`),
 *   and `+(2 * B)` INJURY MODIFIER.
 */
export function computeVengefulScriptureUnmakingBonus(
  targetBloodBeforeSpend: number
): VengefulScriptureUnmakingBonus {
  const bloodCount = Math.max(0, Math.round(targetBloodBeforeSpend));
  return {
    bloodCount,
    normalFlatMod: bloodCount,
    critFlatMod: bloodCount * 2,
    critExtraInjuryDice: bloodCount,
    critIgnoreArmour: true,
  };
}

/* ============================================================================
 * 5. Goetic Warlock (p. 13) & Sin Eater (p. 14)
 * ========================================================================== */

export function unitHasGoeticMagick(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_goeticwarlock") {
    return true;
  }
  return hasToken(profile, catalog, ["ab_goeticmagick"], ["goetic magick"]);
}

export function isGoeticWarlockInHereticWarband(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (!unitHasGoeticMagick(profile, catalog)) return false;
  const fid = resolveUnitEffectiveFactionId(state, catalog, profile);
  if (!fid) return false;
  return (
    factionInheritsFrom(catalog, fid, "fc_hereticlegion") &&
    !factionInheritsFrom(catalog, fid, "fc_courtofthesevenheadedserpent")
  );
}

export function isHereticWretchedDonor(
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const raw = normId(profile.modelId);
  if (
    raw === "md_wretchedheretic" ||
    raw === "md_wretchedheretic_hereticnavalraiders" ||
    raw === "md_wretched"
  ) {
    return true;
  }
  const base = resolveBaseArchetypeModelId(catalog, profile);
  if (
    base === "md_wretchedheretic" ||
    base === "md_wretchedheretic_hereticnavalraiders" ||
    base === "md_wretched"
  ) {
    return true;
  }
  return /\bwretched\b/i.test(profile.name);
}

export function unitHasBarbedEmbraceMercenary(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_goeticwarlock") {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["eq_flayingironclaws", "ab_barbedembrace"],
    ["flaying iron claws", "barbed embrace"]
  );
}

/**
 * Goetic Warlock `Barbed Embrace` (p. 13): finds a live opposing Goetic Warlock within 1.0"
 * base-edge so activating enemies immediately gain +1 BLOOD MARKER.
 */
export function findOpposingBarbedEmbraceWarlock(
  state: MatchState,
  ruleset: RulesetConstants,
  activatingProfile: UnitProfile,
  activatingState: UnitState
): MercenaryAuraMatch | null {
  const oppSide = oppSideOf(activatingProfile.side);
  let closest: MercenaryAuraMatch | null = null;
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitHasBarbedEmbraceMercenary(opp, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(activatingProfile, activatingState, opp, ou);
    if (gap <= 1.0 + 1e-4 && (!closest || gap < closest.gapInches)) {
      closest = { unitId: opp.id, code: opp.code, name: opp.name, gapInches: gap };
    }
  }
  return closest;
}

/**
 * Goetic Warlock `Necrotic Gaze` (p. 13): on Hit/Crit, skip Injury Roll and double
 * target's BLOOD MARKERS (capped at 6), or place 1 BLOOD MARKER if target had 0.
 */
export function computeNecroticGazeBloodDelta(currentBlood: number): number {
  const cur = Math.max(0, Math.round(currentBlood));
  if (cur <= 0) return 1;
  const doubled = Math.min(6, cur * 2);
  return Math.max(0, doubled - cur);
}

export function isTenderiserMaulWeapon(
  sourceId?: string | null,
  weaponName?: string | null
): boolean {
  return (
    normId(sourceId) === "eq_tenderisermaul" ||
    normName(weaponName) === "tenderiser maul"
  );
}

export function unitIsSinEater(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId) === "md_sineater") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_sineater") {
    return true;
  }
  return false;
}

export function unitHasDevourTheGuiltyAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitIsSinEater(profile, catalog)) return true;
  return hasToken(
    profile,
    catalog,
    ["ab_devourtheguiltyaction", "ab_devourtheguilty"],
    ["devour the guilty", "devour the guilty action"]
  );
}

export function unitHasHungerForSin(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (
    !unitIsSinEater(profile, catalog) &&
    !hasToken(profile, catalog, ["ab_hungerforsin"], ["hunger for sin"])
  ) {
    return false;
  }
  const fid = resolveUnitEffectiveFactionId(state ?? null, catalog, profile);
  if (fid && factionInheritsFrom(catalog, fid, "fc_courtofthesevenheadedserpent")) {
    return true;
  }
  const sideFac = state?.rosters[profile.side]?.faction;
  if (sideFac && factionInheritsFrom(catalog, sideFac, "fc_courtofthesevenheadedserpent")) {
    return true;
  }
  return false;
}

export interface StowedVictimEntry {
  unitId: string;
  profile: UnitProfile;
  uState: UnitState;
}

/**
 * Returns the currently stowed non-OoA unit inside `carrierId`, if any.
 */
export function findStowedUnitInCarrier(
  state: MatchState,
  carrierId: string
): StowedVictimEntry | null {
  for (const side of ["south", "north"] as const) {
    for (const profile of state.rosters[side].profiles) {
      const u = state.units[profile.id];
      if (!u || u.stowedInUnitId !== carrierId) continue;
      if (u.flags.includes("ooa")) continue;
      return { unitId: profile.id, profile, uState: u };
    }
  }
  return null;
}

function getBaseMaxDiameterMm(base: BaseShape): number {
  return base.kind === "round" ? base.mm : Math.max(base.widthMm, base.lengthMm);
}

/**
 * Evaluates whether `sinEaterProfile` can legally target `targetProfile` with
 * `Devour the Guilty ACTION` (Mercenaries p. 14):
 * - Max 1 devoured model at a time
 * - Target is live on-board (not self, not stowed, not OoA)
 * - Target base is <= 40mm
 * - Base-edge gap <= 1.0"
 * - Target was NOT Purged by this Sin Eater during this same Activation
 */
export function canSinEaterDevourTarget(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  sinEaterProfile: UnitProfile;
  sinEaterState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState | undefined;
  appliedTriggers?: readonly string[];
}): { ok: boolean; reason: string | null; gapInches: number; isFriendly: boolean } {
  const {
    state,
    ruleset,
    sinEaterProfile,
    sinEaterState,
    targetProfile,
    targetState,
    appliedTriggers = [],
  } = input;
  const isFriendly = targetProfile.side === sinEaterProfile.side;
  if (targetProfile.id === sinEaterProfile.id) {
    return { ok: false, reason: "Cannot devour self.", gapInches: 0, isFriendly };
  }
  if (!isUnitAliveOnBoard(sinEaterState, ruleset.statusFlags)) {
    return { ok: false, reason: "Sin Eater is not active on the board.", gapInches: 999, isFriendly };
  }
  if (findStowedUnitInCarrier(state, sinEaterProfile.id)) {
    return {
      ok: false,
      reason: "Sin Eater already holds a devoured model (max 1).",
      gapInches: 999,
      isFriendly,
    };
  }
  if (!targetState || !isUnitAliveOnBoard(targetState, ruleset.statusFlags)) {
    return { ok: false, reason: "Target is not live on the battlefield.", gapInches: 999, isFriendly };
  }
  if (getBaseMaxDiameterMm(targetProfile.base) > 40 + 1e-4) {
    return {
      ok: false,
      reason: "Target base exceeds 40mm maximum for Devour the Guilty.",
      gapInches: 999,
      isFriendly,
    };
  }
  if (appliedTriggers.includes(`purged_this_activation:${targetProfile.id}`)) {
    return {
      ok: false,
      reason: "Cannot Devour a model Purged during this same Activation.",
      gapInches: 999,
      isFriendly,
    };
  }
  const gap = measureBaseEdgeDistanceInches(
    sinEaterProfile,
    sinEaterState,
    targetProfile,
    targetState
  );
  if (gap > 1.0 + 1e-4) {
    return {
      ok: false,
      reason: `Target is ${gap.toFixed(2)}" away (requires ≤1.0").`,
      gapInches: gap,
      isFriendly,
    };
  }
  return { ok: true, reason: null, gapInches: gap, isFriendly };
}

export function listSinEaterDevourTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  sinEaterId: string,
  appliedTriggers?: readonly string[]
): Array<{
  unitId: string;
  code: string;
  name: string;
  isFriendly: boolean;
  gapInches: number;
}> {
  const seProf =
    state.rosters.south.profiles.find((p) => p.id === sinEaterId) ??
    state.rosters.north.profiles.find((p) => p.id === sinEaterId);
  const seState = state.units[sinEaterId];
  if (!seProf || !seState || !isUnitAliveOnBoard(seState, ruleset.statusFlags)) {
    return [];
  }
  if (findStowedUnitInCarrier(state, sinEaterId)) {
    return [];
  }
  const trigs =
    appliedTriggers ??
    (state.activeActivation?.unitId === sinEaterId
      ? state.activeActivation.appliedTriggers
      : []);
  const out: Array<{
    unitId: string;
    code: string;
    name: string;
    isFriendly: boolean;
    gapInches: number;
  }> = [];
  for (const side of ["south", "north"] as const) {
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      const check = canSinEaterDevourTarget({
        state,
        ruleset,
        sinEaterProfile: seProf,
        sinEaterState: seState,
        targetProfile: p,
        targetState: u,
        appliedTriggers: trigs,
      });
      if (check.ok) {
        out.push({
          unitId: p.id,
          code: p.code,
          name: p.name,
          isFriendly: check.isFriendly,
          gapInches: check.gapInches,
        });
      }
    }
  }
  out.sort(
    (a, b) =>
      Number(a.isFriendly) - Number(b.isFriendly) ||
      a.gapInches - b.gapInches ||
      a.unitId.localeCompare(b.unitId)
  );
  return out;
}

/* ============================================================================
 * 6. Composite Combat Action & Injury Modifiers (Preview + Execution Parity)
 * ========================================================================== */

export function evaluateMercenariesAttackActionModifiers(input: {
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile?: UnitProfile | null;
  sourceId: string;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  /** 0-based sub-attack index (`0` = 1st swing, `>= 1` = 2nd+ swing). */
  subAttackIndex?: number;
  ignoresOffHand?: boolean;
}): MercenariesModifierTerm[] {
  const terms: MercenariesModifierTerm[] = [];
  const {
    catalog,
    attackerProfile,
    targetProfile,
    sourceId,
    isRangedAttack,
    isMeleeAttack,
    subAttackIndex = 0,
    ignoresOffHand = false,
  } = input;

  // Observer `Temporal Fugue` (p. 10): -1 DICE to Ranged and Melee Attacks targeting Observer
  if (
    targetProfile &&
    (isRangedAttack || isMeleeAttack) &&
    unitHasTemporalFugue(targetProfile, catalog)
  ) {
    terms.push({ label: "Temporal Fugue", value: -1 });
  }

  // Communicant Anti-Tank Hunter `Iron Fists` (p. 8): Off-Hand -1 DICE on 2nd CLEAVE swing
  // (suppressed if the model has `IGNORE OFF-HAND WEAPON`).
  if (
    isMeleeAttack &&
    normId(sourceId) === "ab_ironfists" &&
    subAttackIndex >= 1 &&
    !ignoresOffHand &&
    unitHasIronFists(attackerProfile, catalog)
  ) {
    terms.push({ label: "Off-Hand", value: -1 });
  }

  return terms;
}

export function evaluateMercenariesInjuryModifiers(input: {
  attackerState: UnitState;
  targetState: UnitState;
  sourceId: string;
  weaponName?: string;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  tenderiserMaulMode?: TenderiserMaulMode;
}): MercenariesInjuryModifiersResult {
  const injuryDiceTerms: MercenariesModifierTerm[] = [];
  const flatModLabels: string[] = [];
  const critFlatModLabels: string[] = [];
  let normalFlatMod = 0;
  let critFlatMod = 0;
  let critExtraInjuryDice = 0;
  let critIgnoreArmour = false;

  // Mendelist Ammo Monk `Echo of His Word` Sacrament (p. 7): +1 INJURY DICE on Ranged Attacks
  if (input.isRangedAttack && getActiveAmmoSacrament(input.attackerState) === "echo") {
    injuryDiceTerms.push({ label: "Echo of His Word Sacrament", value: 1 });
  }

  // Scripture Guardian `Vengeful Scripture` `Unmaking` (p. 11)
  if (isVengefulScriptureWeapon(input.sourceId, input.weaponName)) {
    const unmaking = computeVengefulScriptureUnmakingBonus(
      input.targetState.markers.blood ?? 0
    );
    if (unmaking.bloodCount > 0) {
      normalFlatMod += unmaking.normalFlatMod;
      critFlatMod += unmaking.critFlatMod;
      critExtraInjuryDice += unmaking.critExtraInjuryDice;
      flatModLabels.push(
        `Unmaking (+${unmaking.normalFlatMod} InjMod from ${unmaking.bloodCount} Blood)`
      );
      critFlatModLabels.push(
        `Unmaking Crit (+${unmaking.critFlatMod} InjMod, +${unmaking.critExtraInjuryDice} InjD, IGNORE ARMOUR)`
      );
    } else {
      critFlatModLabels.push("Unmaking Crit (IGNORE ARMOUR)");
    }
    critIgnoreArmour = true;
  }

  // Sin Eater `Tenderiser Maul` `Mulch` — Crushing Blow (+2 INJURY MODIFIER instead of +1)
  if (
    input.isMeleeAttack &&
    isTenderiserMaulWeapon(input.sourceId, input.weaponName) &&
    input.tenderiserMaulMode === "crushing"
  ) {
    normalFlatMod += 1;
    critFlatMod += 1;
    flatModLabels.push("Crushing Blow (+2 InjMod total)");
    critFlatModLabels.push("Crushing Blow (+2 InjMod total)");
  }

  return {
    injuryDiceTerms,
    normalFlatMod,
    critFlatMod,
    critExtraInjuryDice,
    critIgnoreArmour,
    flatModLabels,
    critFlatModLabels,
  };
}

/* ============================================================================
 * M8B.2: Observer `Voice of God ACTION` & Trench Companion `Martyrdom Companion`
 * ========================================================================== */

export function unitHasVoiceOfGodAction(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (
    rawId === "md_observer" ||
    resolveBaseArchetypeModelId(catalog, profile) === "md_observer"
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_voiceofgodaction", "ab_voiceofgod"],
    ["voice of god", "voice of god action"]
  );
}

export function unitHasMartyrdomCompanion(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const isCompanion =
    normId(profile.modelId) === "md_trenchcompanion" ||
    resolveBaseArchetypeModelId(catalog, profile) === "md_trenchcompanion";
  if (!isCompanion) return false;
  return hasToken(
    profile,
    catalog,
    [
      "ab_martyrdomcompanion",
      "up_martyrdomcompanion",
      "up_companion_martyrdom",
      "eq_martyrdomdevice",
    ],
    ["martyrdom companion", "martyrdom device"]
  );
}
