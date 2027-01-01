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
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "../passiveModifiers";

/* ============================================================================
 * Trench Pilgrims & Procession of the Sacred Affliction Leaf Module (M5G)
 *
 * Covers:
 * - Base Trench Pilgrims (v1.1)
 * - Cavalcade of the Tenth Plague (v1.1)
 * - War Pilgrimage of Saint Methodius (v1.1)
 * - The Procession of the Sacred Affliction (v1.1)
 * - The Knights of Saint Lazarus (v1.1)
 * - Procession of the Blessed Flock (v1.1)
 * - Core / Glory Pilgrim Battlekit (Punt Gun, Holy Grenade, Trenchant Galero,
 *   Holy Relic, Martyrdom Pills, Anti-Tank Hammer, Misericordia, IMPERVIOUS)
 *
 * Strict one-way leaf module: imports ONLY engine/types, ../index,
 * ../loadoutRules, and ../passiveModifiers.
 * ========================================================================== */

export const PILGRIM_FACTION_IDS = {
  base: "fc_trenchpilgrim",
  tenthPlague: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
  saintMethodius: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
  sacredAffliction: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
  saintLazarus:
    "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
  blessedFlock:
    "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
} as const;

/* ============================================================================
 * Co-Located 3-Set Allowlists (Aggregated by trenchCompanion.ts)
 *
 * Strict All-or-Nothing Honesty:
 * Excluded from all 3 sets (stay honestly badged `⚠ v0.1`):
 * - ab_brokenonthewheel (pre-game victim removal / phase swap)
 * - eq_fieldshrine (Tear It Down! destructible terrain / Morale tally)
 * - eq_armouredsanctum (Deployable terrain + voluntary Down prayer)
 * - eq_hornofjoshua (terrain destruction Blow Thy Horn ACTION)
 * ========================================================================== */

export const PILGRIM_SCRIPTED_IDS: readonly string[] = [
  // Base Trench Pilgrims & Sacred Affliction Abilities / Actions
  "ab_bodyguard",
  "ab_whipofgod",
  "ab_awaited",
  "ab_loudspeakersaction",
  "ab_loudspeakers",
  "ab_mementomori",
  "ab_layingonofhandsaction",
  "ab_layingonhands",
  "ab_layingonofhands",
  "ab_giftofthesacramentaction",
  "ab_giftofthesacrament",
  "ab_enforcedorthodoxyaction",
  "ab_enforcedorthodoxy",
  "ab_pathofrighteousness",
  "ab_agile",
  "ab_blessedstigmata",
  "ab_feebleflailing",
  "ab_maddash",
  "ab_knightlycode",
  "ab_wrathofgod",
  "up_wrathofgod",
  "rl_wrathofgod",
  "ab_martyrpenitent",
  "up_martyrpenitent",
  // Shared Core / Glory Pilgrim Battlekit
  "eq_blessedicon",
  "eq_puntgun",
  "eq_holyrelic",
  "eq_holygrenade",
  "eq_trenchantgalero",
  "eq_martyrdomdevice",
  "eq_minenhelm",
  "eq_writofabsolution",
  // Cavalcade of the Tenth Plague
  "ab_dayofhiswrathaction",
  "ab_dayofhiswrath",
  "rl_dayofhiswrath",
  "rl_favourofthelord",
  "ab_favourofthelord",
  "eq_hyssopweave",
  "ab_purifyingriteaction",
  "ab_purifyingrite",
  "eq_sacrificiallamb",
  "ab_wardedbyblood",
  // War Pilgrimage of Saint Methodius
  "rl_anchoritecloister",
  "ab_anchoritecloister",
  "eq_autocannon",
  "eq_gascenser",
  "eq_trenchmortar",
  "eq_trenchmortaranchoritebattlekit",
  "eq_sacredgeometry",
  "eq_grandanchorite",
  "eq_holydieselengine",
  "eq_pistonlegs",
  "ab_grindtodustaction",
  "ab_grindtodust",
  "eq_wrathfulcherubface",
  // Procession of the Sacred Affliction, Saint Lazarus & Blessed Flock
  "rl_punishingmillstones",
  "ab_punishingmillstones",
  "eq_bellsofwarding",
  "ab_gatheringcall",
  "eq_blessedmillstone",
  "ab_weightedwithsin",
  "eq_penitentsphylactery",
  "ab_repudiationofsin",
  "eq_raggedvestments",
  "ab_leapoffaith",
  "rl_sacredcode",
  "ab_sacredcode",
  "rl_flagellantflock",
  "rl_shepherdsandlambs",
  "rl_guidance",
  "ab_guidance",
];

export const PILGRIM_BAKED_IDS: readonly string[] = [
  // Pure stat/keyword Battlekit
  "eq_ironcapirote",
  "eq_communicantcross",
  "eq_greatflailscourge",
  "eq_warcross",
  "eq_holyiconarmour",
  "eq_holyiconshield",
  "eq_gasfilters",
  "eq_donkeysjawbone",
  "eq_bonebreakermace",
  "eq_catherinewheel",
  // Pure stat/keyword upgrades & roster composition rules
  "ab_zealotstrength",
  "up_zealotstrength",
  "rl_onlytherighteous",
  "rl_stolencommunicants",
  "rl_theunclean",
  "rl_anchoritearmoury",
  "rl_chasteorder",
  "rl_communicantheresy",
  "rl_mortalsin",
  "rl_blessedarmoury",
  "rl_knightlyorder",
  "rl_dishevelledprocession",
  "rl_scavengedarmoury",
];

export const PILGRIM_CAMPAIGN_IDS: readonly string[] = [
  "ab_resurrection",
  "rl_resurrection",
  "rl_bloodofthelamb",
  "rl_heavenawaits",
  "rl_followersofsaintmethodius",
  "rl_treasureinheaven",
  "eq_hallowedanchorite",
  "ab_manifoldblessings",
  "rl_followersofsaintlazarus",
];

/* ============================================================================
 * Public Types
 * ========================================================================== */

export type PilgrimSpecialActionId =
  | "laying_on_of_hands"
  | "gift_of_the_sacrament"
  | "enforced_orthodoxy"
  | "day_of_his_wrath"
  | "purifying_rite"
  | "grind_to_dust"
  | "holy_diesel_boost"
  | "detonate"
  | "words_of_absolution"
  | "loudspeakers";

export interface PilgrimModifierTerm {
  label: string;
  value: number;
}

export interface PilgrimAuraMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  radiusInches: number;
  label: string;
}

export interface PilgrimStartOfTurnTick {
  key: string;
  side: Side;
  unitId: string;
  markerId: "blessing";
  delta: number;
  label: string;
  detail: string;
}

/* ============================================================================
 * Shared Normalization, Base & Token Helpers
 * ========================================================================== */

function normId(raw: string | undefined | null): string {
  return (raw ?? "").trim().toLowerCase();
}

function normName(raw: string | undefined | null): string {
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

function findUnitProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

export function isBaseAtMostMm(base: BaseShape, maxMm: number): boolean {
  if (base.kind === "round") {
    return base.mm <= maxMm + 1e-4;
  }
  return Math.max(base.widthMm, base.lengthMm) <= maxMm + 1e-4;
}

function collectPilgrimTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  const names = new Set<string>();

  const push = (id?: string, name?: string) => {
    const lid = normId(id);
    if (lid) {
      ids.add(lid);
      const nn = normName(lid);
      if (nn) names.add(nn);
    }
    const nn = normName(name);
    if (nn) names.add(nn);
  };

  if (profile.modelId && catalog) {
    const cm = resolveCatalogModel(catalog, profile.modelId);
    if (cm) {
      for (const abId of cm.abilityIds ?? []) {
        if (
          PAID_UNIT_UPGRADE_ID_SET.has(abId.toLowerCase()) &&
          !isUnitUpgradePurchased(profile, abId, catalog)
        ) {
          continue;
        }
        push(abId, catalog.abilities[abId]?.name);
      }
      for (const innId of cm.innateEquipment ?? []) {
        const canon = resolveCanonicalEquipmentId(catalog, innId) ?? innId;
        push(innId, catalog.equipment[canon]?.name);
        push(canon);
      }
    }
  }

  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq;
    push(eq, eq);
    if (canon !== eq) push(canon);
  }
  for (const pid of profile.purchasedUpgrades ?? []) push(pid, pid);

  const l = profile.loadout;
  if (l) {
    for (const a of l.abilities ?? []) push(a.id, a.name);
    for (const u of l.upgrades ?? []) push(u.id, u.name);
    for (const adv of l.advancements ?? []) push(adv.id, adv.name);
    for (const e of l.equipment ?? []) {
      const canon = catalog
        ? resolveCanonicalEquipmentId(catalog, e.id) ?? e.id
        : e.id;
      push(e.id, e.name);
      if (canon !== e.id) push(canon);
      for (const abId of e.abilityIds ?? []) {
        push(abId, catalog?.abilities[abId]?.name);
      }
    }
  }

  return { ids, names };
}

function hasAnyToken(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  idCandidates: readonly string[],
  nameCandidates: readonly string[]
): boolean {
  const tok = collectPilgrimTokens(profile, catalog);
  for (const id of idCandidates) {
    if (tok.ids.has(id.toLowerCase())) return true;
  }
  for (const nm of nameCandidates) {
    if (tok.names.has(normName(nm))) return true;
  }
  return false;
}

/* ============================================================================
 * Rulebook p. 26 MERCENARY Exclusion & Faction Helpers
 * ========================================================================== */

export function isPilgrimMercenary(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const effFac = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, catalog, effFac, profile);
  return kws.has("MERCENARY");
}

function getEffectiveFactionId(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): string | null {
  return resolveUnitEffectiveFactionId(state, catalog, profile);
}

export function isUnitInSacredAfflictionWarband(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = getEffectiveFactionId(state, catalog, profile);
  return Boolean(
    fid && factionInheritsFrom(catalog, fid, PILGRIM_FACTION_IDS.sacredAffliction)
  );
}

export function isUnitInTenthPlagueWarband(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = getEffectiveFactionId(state, catalog, profile);
  return fid === PILGRIM_FACTION_IDS.tenthPlague;
}

export function isUnitInSaintMethodiusWarband(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = getEffectiveFactionId(state, catalog, profile);
  return fid === PILGRIM_FACTION_IDS.saintMethodius;
}

export function isUnitInSaintLazarusWarband(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = getEffectiveFactionId(state, catalog, profile);
  return fid === PILGRIM_FACTION_IDS.saintLazarus;
}

export function isUnitInBlessedFlockWarband(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = getEffectiveFactionId(state, catalog, profile);
  return fid === PILGRIM_FACTION_IDS.blessedFlock;
}

/* ============================================================================
 * Unit & Gear Identity Predicates
 * ========================================================================== */

export function unitIsAnchoriteShrine(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (
    raw === "md_anchoriteshrine" ||
    raw === "md_anchoriteshrine_saintmethodius" ||
    raw === "md_anchoriteshrine_processionofthesacredaffliction"
  ) {
    return true;
  }
  if (catalog) {
    return resolveBaseArchetypeModelId(catalog, profile) === "md_anchoriteshrine";
  }
  return /anchorite\s*shrine/i.test(profile.unitType ?? "");
}

export function unitIsBaseCastigator(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_lazaristcastigator" || raw === "md_leperknight") return false;
  if (raw === "md_castigator") return true;
  if (hasAnyToken(profile, catalog, ["ab_pathofrighteousness"], ["path of righteousness"])) {
    return true;
  }
  return false;
}

export function unitIsLazaristCastigator(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_lazaristcastigator") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_lazaristcastigator") {
    return true;
  }
  return false;
}

export function unitIsLazaristCommunicant(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_lazaristcommunicant") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_lazaristcommunicant") {
    return true;
  }
  return false;
}

export function unitIsEcclesiasticPrisoner(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (
    raw === "md_ecclesiasticprisoner" ||
    raw === "md_ecclesiasticprisoner_processionofthesacredaffliction"
  ) {
    return true;
  }
  if (catalog) {
    return resolveBaseArchetypeModelId(catalog, profile) === "md_ecclesiasticprisoner";
  }
  return /ecclesiastic\s*prisoner/i.test(profile.unitType ?? "");
}

export function unitHasMementoMori(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (
    raw === "md_warprophet" ||
    raw === "md_warprophet_tenthplague" ||
    raw === "md_lazaristprophet"
  ) {
    return true;
  }
  return hasAnyToken(profile, catalog, ["ab_mementomori"], ["memento mori"]);
}

export function unitHasUnusedMementoMori(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!uState) return false;
  return (
    unitHasMementoMori(profile, catalog) &&
    !uState.flags.includes("memento_mori_spent")
  );
}

export function unitHasMartyrPenitent(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return isUnitUpgradePurchased(profile, "ab_martyrpenitent", catalog);
}

export function unitIsEligibleForMartyrdomPills(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!isBaseAtMostMm(profile.base, 32)) return false;
  if (unitHasMartyrPenitent(profile, catalog)) return false;
  if (unitIsLazaristCommunicant(profile, catalog)) return false;
  return true;
}

export function unitHasWrathOfGod(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return isUnitUpgradePurchased(profile, "ab_wrathofgod", catalog);
}

export function unitHasPilgrimBloodMarkerImmunity(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasWrathOfGod(profile, catalog);
}

export function unitHasSacrificialLamb(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_sacrificiallamb"],
    ["sacrificial lamb"]
  );
}

export function unitHasActiveSacrificialLamb(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!uState) return false;
  if (!unitHasSacrificialLamb(profile, catalog)) return false;
  return (
    !uState.flags.includes("sacrificial_lamb_spent") &&
    !uState.flags.includes("sacrificial_lamb_declined")
  );
}

export function unitHasFeebleFlailingInfo(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): {
  hasFeebleFlailing: boolean;
  hasMinenhelmSlam: boolean;
  unarmedDicePenalty: number;
} {
  const hasFeebleFlailing =
    unitIsEcclesiasticPrisoner(profile, catalog) ||
    hasAnyToken(profile, catalog, ["ab_feebleflailing"], ["feeble flailing"]);
  if (!hasFeebleFlailing) {
    return {
      hasFeebleFlailing: false,
      hasMinenhelmSlam: false,
      unarmedDicePenalty: 0,
    };
  }
  const hasMinenhelmSlam = hasAnyToken(
    profile,
    catalog,
    ["eq_minenhelm"],
    ["minenhelm", "minenhelm slam"]
  );
  return {
    hasFeebleFlailing: true,
    hasMinenhelmSlam,
    unarmedDicePenalty: hasMinenhelmSlam ? 0 : -1,
  };
}

export function unitHasGrandAnchorite(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_grandanchorite"],
    ["grand anchorite"]
  );
}

export function unitHasHolyDieselEngine(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_holydieselengine"],
    ["holy diesel engine"]
  );
}

export function unitHasPistonLegs(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(profile, catalog, ["eq_pistonlegs"], ["piston legs"]);
}

export function unitHasWrathfulCherubFace(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_wrathfulcherubface"],
    ["wrathful cherub face"]
  );
}

export function unitHasBlessedMillstone(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_blessedmillstone"],
    ["blessed millstone"]
  );
}

export function isBlessedMillstoneFreed(
  uState: UnitState | undefined
): boolean {
  return Boolean(uState?.flags.includes("millstone_freed"));
}

export function getBlessedMillstoneMoveDeltaInches(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): number {
  if (!unitHasBlessedMillstone(profile, catalog)) return 0;
  return isBlessedMillstoneFreed(uState) ? 1 : -1;
}

export function unitHasPenitentsPhylactery(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_penitentsphylactery"],
    ["penitents phylactery", "penitent s phylactery"]
  );
}

export function unitHasRaggedVestments(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_raggedvestments"],
    ["ragged vestments"]
  );
}

/**
 * Ragged Vestments (`Leap of Faith`, PSA p. 18): +1D to Climb, Jump, Diving Charge, and Dash
 * Risky Success Rolls while bearer has NO Shield and NO Weapon with the `HEAVY` Keyword.
 */
export function unitHasRaggedVestmentsLeapOfFaith(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (!unitHasRaggedVestments(profile, catalog)) return false;
  const equipIds: string[] = [];
  for (const e of profile.loadout?.equipment ?? []) {
    equipIds.push(e.id);
  }
  for (const e of profile.equipment ?? []) {
    equipIds.push(e);
  }
  if (catalog && profile.modelId) {
    const cm = resolveCatalogModel(catalog, profile.modelId);
    for (const inn of cm?.innateEquipment ?? []) {
      equipIds.push(inn);
    }
  }
  for (const rawId of equipIds) {
    const eq = catalog ? resolveCatalogEquipment(catalog, rawId) : undefined;
    if (!eq) {
      if (/shield/i.test(rawId)) return false;
      continue;
    }
    const cat = eq.category.toLowerCase();
    if (cat === "shield") return false;
    if (
      (cat === "ranged" || cat === "melee" || cat === "grenade") &&
      (eq.keywords ?? []).some((k) => k.trim().toUpperCase() === "HEAVY")
    ) {
      return false;
    }
  }
  return true;
}

export function unitHasTrenchantGalero(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_trenchantgalero"],
    ["trenchant galero"]
  );
}

export function unitHasHyssopWeave(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(profile, catalog, ["eq_hyssopweave"], ["hyssop weave"]);
}

export function unitHasBellsOfWarding(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_bellsofwarding"],
    ["bells of warding"]
  );
}

export function unitHasWritOfAbsolution(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    ["eq_writofabsolution"],
    ["writ of absolution"]
  );
}

export function unitHasKnightlyCode(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_leperknight") return true;
  return hasAnyToken(profile, catalog, ["ab_knightlycode"], ["knightly code"]);
}

export function unitHasSacredCodeNoRetreat(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (!isUnitInSaintLazarusWarband(state, catalog, profile)) return false;
  return !isPilgrimMercenary(state, catalog, profile);
}

export function unitHasHolyGrenadeWeapon(sourceId: string | undefined): boolean {
  return normId(sourceId) === "eq_holygrenade";
}

export function isPuntGunWeapon(sourceId: string | undefined): boolean {
  return normId(sourceId) === "eq_puntgun";
}

export function isAutocannonWeapon(sourceId: string | undefined): boolean {
  return normId(sourceId) === "eq_autocannon";
}

export function isGasCenserWeapon(sourceId: string | undefined): boolean {
  return normId(sourceId) === "eq_gascenser";
}

export function isTrenchMortarWeapon(sourceId: string | undefined): boolean {
  const low = normId(sourceId);
  return (
    low === "eq_trenchmortar" || low === "eq_trenchmortaranchoritebattlekit"
  );
}

export function getTrenchMortarMinRangeInches(
  sourceId: string | undefined
): number {
  return isTrenchMortarWeapon(sourceId) ? 6.0 : 0;
}

/* ============================================================================
 * Unit Special Action Predicates
 * ========================================================================== */

export function unitHasDayOfHisWrathAction(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_warprophet_tenthplague") return true;
  if (
    isUnitInTenthPlagueWarband(state, catalog, profile) &&
    (raw === "md_warprophet" ||
      resolveBaseArchetypeModelId(catalog, profile) === "md_warprophet")
  ) {
    return true;
  }
  return hasAnyToken(
    profile,
    catalog,
    ["ab_dayofhiswrathaction", "ab_dayofhiswrath"],
    ["day of his wrath", "day of his wrath action"]
  );
}

export function unitHasLayingOnOfHandsAction(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (unitHasDayOfHisWrathAction(state, catalog, profile)) return false;
  const raw = normId(profile.modelId);
  if (raw === "md_lazaristprophet") return false;
  if (raw === "md_warprophet") return true;
  return hasAnyToken(
    profile,
    catalog,
    ["ab_layingonofhandsaction", "ab_layingonhands", "ab_layingonofhands"],
    ["laying on of hands", "laying on of hands action", "laying on hands"]
  );
}

export function unitHasGiftOfTheSacramentAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_lazaristprophet") return true;
  return hasAnyToken(
    profile,
    catalog,
    ["ab_giftofthesacramentaction", "ab_giftofthesacrament"],
    ["gift of the sacrament", "gift of the sacrament action"]
  );
}

export function unitHasEnforcedOrthodoxyAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (
    raw === "md_castigator" ||
    raw === "md_lazaristcastigator" ||
    raw === "md_leperknight"
  ) {
    return true;
  }
  return hasAnyToken(
    profile,
    catalog,
    ["ab_enforcedorthodoxyaction", "ab_enforcedorthodoxy"],
    ["enforced orthodoxy", "enforced orthodoxy action"]
  );
}

/* ============================================================================
 * Punt Gun Overcharge Eligibility (TP p. 7 / PSA p. 18)
 * ========================================================================== */

export function evaluatePuntGunOverchargeEligibility(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState
): { eligible: boolean; reason: string | null; allyCode?: string } {
  const effFac = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    effFac,
    attackerProfile
  );
  if (kws.has("STRONG")) {
    return { eligible: true, reason: null };
  }

  for (const ally of state.rosters[attackerProfile.side].profiles) {
    if (ally.id === attackerProfile.id) continue;
    const au = state.units[ally.id];
    if (!isUnitAliveOnBoard(au, ruleset.statusFlags)) continue;
    const gap = measureBaseEdgeDistanceInches(
      attackerProfile,
      attackerState,
      ally,
      au
    );
    if (gap <= 0.12 + 1e-4) {
      return { eligible: true, reason: null, allyCode: ally.code };
    }
  }

  return {
    eligible: false,
    reason:
      "Overcharge requires STRONG or base-to-base contact with a friendly model.",
  };
}

/* ============================================================================
 * PILGRIM Zealous Dash Constraint & Exemptions (Rulebook p. 26)
 * ========================================================================== */

export function evaluatePilgrimZealousDashConstraint(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { applies: boolean; exemptReason: string | null } {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) {
    return { applies: false, exemptReason: null };
  }
  const effFac = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    profile
  );
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFac, profile);
  if (!kws.has("PILGRIM") || kws.has("ELITE")) {
    return { applies: false, exemptReason: null };
  }

  // Exemption 1: Saint Methodius `Anchorite Cloister` (TP p. 15)
  if (
    isUnitInSaintMethodiusWarband(state, ruleset.catalog, profile) &&
    unitIsAnchoriteShrine(profile, ruleset.catalog)
  ) {
    return {
      applies: false,
      exemptReason: "Anchorite Cloister (Saint Methodius)",
    };
  }

  // Exemption 2: Base Castigator `Path of Righteousness` (<= 6" of friendly non-OoA md_castigator)
  // NOTE: Lazarist Castigator and Leper-Knight do NOT have Path of Righteousness!
  for (const friend of state.rosters[profile.side].profiles) {
    const fu = state.units[friend.id];
    if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    if (unitIsBaseCastigator(friend, ruleset.catalog)) {
      const gap = measureBaseEdgeDistanceInches(profile, u, friend, fu);
      if (gap <= 6.0 + 1e-4) {
        return {
          applies: false,
          exemptReason: `Path of Righteousness (≤6" [${friend.code}])`,
        };
      }
    }
    // Exemption 3: Saint of the Salt Patron Skill `Listen Here, Children` (<= 3" of friendly bearer)
    if (
      hasAnyToken(
        friend,
        ruleset.catalog,
        ["sk_listenherechildren", "ab_listenherechildren"],
        ["listen here children"]
      )
    ) {
      const gap = measureBaseEdgeDistanceInches(profile, u, friend, fu);
      if (gap <= 3.0 + 1e-4) {
        return {
          applies: false,
          exemptReason: `Listen Here, Children (≤3" [${friend.code}])`,
        };
      }
    }
  }

  return { applies: true, exemptReason: null };
}

/* ============================================================================
 * Dash & Stunt Modifiers (Mad Dash, Bells of Warding, Ragged Vestments,
 * Writ of Absolution Rhadamanthine Presence, Holy Diesel Engine)
 * ========================================================================== */

export function findNearbyBellsOfWardingBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): PilgrimAuraMatch | null {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;

  let best: PilgrimAuraMatch | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const fu = state.units[friend.id];
    if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    if (!unitHasBellsOfWarding(friend, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, friend, fu);
    if (gap <= 4.0 + 1e-4 && (!best || gap < best.gapInches)) {
      best = {
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        gapInches: gap,
        radiusInches: 4.0,
        label: `Bells of Warding (≤4" [${friend.code}])`,
      };
    }
  }
  return best;
}

export function findNearbyWritOfAbsolutionBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): PilgrimAuraMatch | null {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  if (!unitIsEcclesiasticPrisoner(profile, ruleset.catalog)) return null;
  if (u.flags.includes("martyrdom_device_spent")) return null;
  const hasMartyrdomDevice = hasAnyToken(
    profile,
    ruleset.catalog,
    ["eq_martyrdomdevice"],
    ["martyrdom device"]
  );
  if (!hasMartyrdomDevice) return null;

  let best: PilgrimAuraMatch | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const fu = state.units[friend.id];
    if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    if (!unitHasWritOfAbsolution(friend, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, friend, fu);
    if (gap <= 8.0 + 1e-4 && (!best || gap < best.gapInches)) {
      best = {
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        gapInches: gap,
        radiusInches: 8.0,
        label: `Rhadamanthine Presence (Writ ≤8" [${friend.code}])`,
      };
    }
  }
  return best;
}

export function evaluatePilgrimDashModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: { alreadyHasMusicalInstrument?: boolean; useHolyDieselBoost?: boolean }
): { diceMod: number; badges: string[]; usesHolyDieselEngine: boolean } {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u) {
    return { diceMod: 0, badges: [], usesHolyDieselEngine: false };
  }

  let diceMod = 0;
  const badges: string[] = [];

  // 1. Ecclesiastic Prisoner `Mad Dash` (+1D Dash)
  if (
    unitIsEcclesiasticPrisoner(profile, ruleset.catalog) ||
    hasAnyToken(profile, ruleset.catalog, ["ab_maddash"], ["mad dash"])
  ) {
    diceMod += 1;
    badges.push("⛓ Mad Dash +1D");
  }

  // 2. Bells of Warding `Gathering Call` (<=4", non-stacking with Musical Instrument)
  if (!opts?.alreadyHasMusicalInstrument) {
    const bells = findNearbyBellsOfWardingBearer(state, ruleset, unitId);
    if (bells) {
      diceMod += 1;
      badges.push(`🔔 Bells of Warding ≤4" ([${bells.code}]) +1D`);
    }
  }

  // 3. Ragged Vestments `Leap of Faith` (+1D Dash when no Shield & no HEAVY Weapon)
  if (unitHasRaggedVestmentsLeapOfFaith(profile, ruleset.catalog)) {
    diceMod += 1;
    badges.push("🧥 Leap of Faith (Ragged Vestments) +1D");
  }

  // 4. Writ of Absolution `Rhadamanthine Presence` (+1D Dash for Prisoner w/ Martyrdom Device <=8")
  const writ = findNearbyWritOfAbsolutionBearer(state, ruleset, unitId);
  if (writ) {
    diceMod += 1;
    badges.push(`📜 Rhadamanthine Presence ≤8" ([${writ.code}]) +1D`);
  }

  // 5. Holy Diesel Engine `Advanced Design` (optional +2D Dash & +1 Blood on Anchorite)
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;
  const dieselArmed = Boolean(
    unitHasHolyDieselEngine(profile, ruleset.catalog) &&
      (opts?.useHolyDieselBoost ||
        act?.appliedTriggers.includes("holy_diesel_dash_armed"))
  );
  if (dieselArmed) {
    diceMod += 2;
    badges.push("⛽ Holy Diesel Engine (+2D, +1 Blood)");
  }

  return { diceMod, badges, usesHolyDieselEngine: dieselArmed };
}

export function evaluatePilgrimStuntModifiers(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { diceMod: number; badges: string[] } {
  if (unitHasRaggedVestmentsLeapOfFaith(profile, catalog)) {
    return {
      diceMod: 1,
      badges: ["🧥 Leap of Faith (Ragged Vestments) +1D"],
    };
  }
  return { diceMod: 0, badges: [] };
}

/* ============================================================================
 * Wrathful Cherub Face (`Cower Before The Lord`, Methodius p. 17) &
 * Blessed Flock `Guidance` (PSA p. 44)
 * ========================================================================== */

export function findOpposingWrathfulCherubFaceBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): PilgrimAuraMatch | null {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;

  const effFac = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    profile
  );
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFac, profile);
  if (kws.has("FEAR")) return null;

  const opp = oppSideOf(profile.side);
  let best: PilgrimAuraMatch | null = null;
  for (const enemy of state.rosters[opp].profiles) {
    const eu = state.units[enemy.id];
    if (!isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    if (!unitHasWrathfulCherubFace(enemy, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, enemy, eu);
    if (gap <= 1.0 + 1e-4 && (!best || gap < best.gapInches)) {
      best = {
        unitId: enemy.id,
        code: enemy.code,
        name: enemy.name,
        gapInches: gap,
        radiusInches: 1.0,
        label: `Wrathful Cherub Face (≤1" [${enemy.code}])`,
      };
    }
  }
  return best;
}

export function unitIsUnguidedBlessedFlockCommunicantAtPosition(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return false;
  if (!isUnitInBlessedFlockWarband(state, ruleset.catalog, profile)) return false;
  if (!unitIsLazaristCommunicant(profile, ruleset.catalog)) return false;

  for (const ally of state.rosters[profile.side].profiles) {
    if (ally.id === unitId) continue;
    const au = state.units[ally.id];
    if (!isUnitAliveOnBoard(au, ruleset.statusFlags)) continue;
    if (!unitIsLazaristCastigator(ally, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, ally, au);
    if (gap <= 6.0 + 1e-4) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates whether `unitId` currently has Blessed Flock `Guidance` Risky Rolls active.
 * Latches at Activation start (`guidance_risky` vs `guidance_guided` in `appliedTriggers`)
 * so moving closer/further mid-activation preserves Activation-start RAW accurately!
 */
export function isUnitSufferingBlessedFlockGuidanceRisky(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const act =
    state.activeActivation && state.activeActivation.unitId === unitId
      ? state.activeActivation
      : null;
  if (act) {
    if (act.appliedTriggers.includes("guidance_risky")) return true;
    if (act.appliedTriggers.includes("guidance_guided")) return false;
  }
  return unitIsUnguidedBlessedFlockCommunicantAtPosition(state, ruleset, unitId);
}

/* ============================================================================
 * Combat Injury Modifiers & Post-Injury Triggers
 * ========================================================================== */

export function evaluatePilgrimInjuryModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile;
  targetState: UnitState;
  targetKws: ReadonlySet<string>;
  sourceId?: string;
  isMeleeAttack: boolean;
  isTorture: boolean;
  hasBlast: boolean;
}): { injuryTerms: PilgrimModifierTerm[] } {
  const {
    state,
    ruleset,
    attackerProfile,
    attackerState,
    targetProfile,
    targetState,
    targetKws,
    sourceId,
    isMeleeAttack,
    isTorture,
    hasBlast,
  } = input;

  const injuryTerms: PilgrimModifierTerm[] = [];

  // 1. Martyr Penitent: -1 INJURY DICE on Injury Rolls against it
  if (unitHasMartyrPenitent(targetProfile, ruleset.catalog)) {
    injuryTerms.push({ label: "Martyr Penitent", value: -1 });
  }

  // 2. Holy Grenade (`Spirit of Vengeance`, Rulebook p. 70): +1 INJURY DICE vs BLACK GRAIL or DEMONIC
  if (
    unitHasHolyGrenadeWeapon(sourceId) &&
    (targetKws.has("BLACK GRAIL") || targetKws.has("DEMONIC"))
  ) {
    injuryTerms.push({
      label: "Spirit of Vengeance (Holy Grenade)",
      value: 1,
    });
  }

  // 3. Trenchant Galero (`Trenchant Defense`, Rulebook p. 75): -1 INJURY DICE vs BLAST attacks
  if (hasBlast && unitHasTrenchantGalero(targetProfile, ruleset.catalog)) {
    injuryTerms.push({
      label: "Trenchant Defense (Trenchant Galero vs BLAST)",
      value: -1,
    });
  }

  // 4. Sacred Affliction `Punishing Millstones` & `Blessed Millstone` (PSA pp. 11, 16)
  // Excludes MERCENARY models per Rulebook p. 26!
  const targetIsDown = targetState.flags.includes("down");
  if (
    isMeleeAttack &&
    !isTorture &&
    targetIsDown &&
    isUnitInSacredAfflictionWarband(state, ruleset.catalog, attackerProfile) &&
    !isPilgrimMercenary(state, ruleset.catalog, attackerProfile)
  ) {
    const carriesWeightedMillstone =
      unitHasBlessedMillstone(attackerProfile, ruleset.catalog) &&
      !isBlessedMillstoneFreed(attackerState);
    if (carriesWeightedMillstone) {
      injuryTerms.push({
        label: "Weighted with Sin (Blessed Millstone vs Down)",
        value: 2,
      });
    } else {
      injuryTerms.push({
        label: "Punishing Millstones (vs Down)",
        value: 1,
      });
    }
  }

  return { injuryTerms };
}

export function shouldTrenchantGaleroGrantPreInjuryBlessing(
  targetProfile: UnitProfile,
  catalog: RulesetCatalog,
  hasShrapnel: boolean
): boolean {
  if (!hasShrapnel) return false;
  return unitHasTrenchantGalero(targetProfile, catalog);
}

export function shouldPenitentsPhylacteryPlaceExtraBlood(
  attackerProfile: UnitProfile,
  targetKws: ReadonlySet<string>,
  isMeleeAttack: boolean,
  isTorture: boolean,
  catalog: RulesetCatalog
): boolean {
  if (!isMeleeAttack || isTorture) return false;
  if (!unitHasPenitentsPhylactery(attackerProfile, catalog)) return false;
  return (
    targetKws.has("HERETIC") ||
    targetKws.has("THE COURT") ||
    targetKws.has("BLACK GRAIL")
  );
}

export function shouldTriggerBlessedMillstoneUnburden(
  attackerProfile: UnitProfile,
  attackerState: UnitState,
  targetProfile: UnitProfile,
  isMeleeAttack: boolean,
  catalog: RulesetCatalog
): boolean {
  if (!isMeleeAttack) return false;
  if (attackerProfile.side === targetProfile.side) return false;
  if (!unitHasBlessedMillstone(attackerProfile, catalog)) return false;
  return !isBlessedMillstoneFreed(attackerState);
}

export interface KnightlyCodeWoundedAllyOption {
  unitId: string;
  code: string;
  name: string;
  blood: number;
  isSelf: boolean;
  gap: number;
}

export interface KnightlyCodeKillOptions {
  eligible: boolean;
  canGainSelfBlessing: boolean;
  woundedAllies: KnightlyCodeWoundedAllyOption[];
}

/**
 * Collects all legal `Knightly Code` post-kill choices (PSA p. 41) for a Leper-Knight
 * that just took an enemy Out of Action with a Melee Attack:
 * - Self `+1 ✦ Blessing` if the slain enemy had `ELITE` (and Leper-Knight has `< 6` Blessings).
 * - `-1 🩸 Blood` on any live friendly model (including self) within `3"` that has removable Blood
 *   (excluding `GOLEM` models and any unit blocked by `isBloodRemovalBlocked`, e.g. `Disturbing Presence`).
 */
export function collectKnightlyCodeKillOptions(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState,
  slainEnemyProfile: UnitProfile,
  slainEnemyKws: ReadonlySet<string>,
  isMeleeAttack: boolean,
  opts?: { isBloodRemovalBlocked?: (unitId: string) => boolean }
): KnightlyCodeKillOptions {
  if (!isMeleeAttack) {
    return { eligible: false, canGainSelfBlessing: false, woundedAllies: [] };
  }
  if (attackerProfile.side === slainEnemyProfile.side) {
    return { eligible: false, canGainSelfBlessing: false, woundedAllies: [] };
  }
  if (!unitHasKnightlyCode(attackerProfile, ruleset.catalog)) {
    return { eligible: false, canGainSelfBlessing: false, woundedAllies: [] };
  }
  const maxBless =
    ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;
  const canGainSelfBlessing =
    slainEnemyKws.has("ELITE") &&
    (attackerState.markers.blessing ?? 0) < maxBless;

  const woundedAllies: KnightlyCodeWoundedAllyOption[] = [];
  for (const friend of state.rosters[attackerProfile.side].profiles) {
    const fu = state.units[friend.id];
    if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    const blood = fu.markers.blood ?? 0;
    if (blood <= 0) continue;
    const gap =
      friend.id === attackerProfile.id
        ? 0
        : measureBaseEdgeDistanceInches(attackerProfile, attackerState, friend, fu);
    if (gap > 3.0 + 1e-4) continue;
    const fFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, friend);
    const fKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, fFid, friend);
    if (fKws.has("GOLEM")) continue;
    if (opts?.isBloodRemovalBlocked?.(friend.id)) continue;
    woundedAllies.push({
      unitId: friend.id,
      code: friend.code,
      name: friend.name,
      blood,
      isSelf: friend.id === attackerProfile.id,
      gap,
    });
  }

  woundedAllies.sort(
    (a, b) =>
      b.blood - a.blood ||
      Number(b.isSelf) - Number(a.isSelf) ||
      a.gap - b.gap ||
      a.code.localeCompare(b.code)
  );

  return {
    eligible: canGainSelfBlessing || woundedAllies.length > 0,
    canGainSelfBlessing,
    woundedAllies,
  };
}

/**
 * Knights of Saint Lazarus `Knightly Code` (PSA p. 41):
 * On Melee OoA kill of an enemy model:
 * - If slain enemy had `ELITE`: place 1 BLESSING MARKER on the Leper-Knight (max 6)
 * - Otherwise: remove 1 BLOOD MARKER from the Leper-Knight or a friendly live model within 3" (preferring most Blood, self first on tie)
 */
export function resolveKnightlyCodeKillEffect(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState,
  slainEnemyProfile: UnitProfile,
  slainEnemyKws: ReadonlySet<string>,
  isMeleeAttack: boolean
):
  | { kind: "blessing"; targetUnitId: string; targetCode: string }
  | { kind: "heal_blood"; targetUnitId: string; targetCode: string }
  | null {
  const opts = collectKnightlyCodeKillOptions(
    state,
    ruleset,
    attackerProfile,
    attackerState,
    slainEnemyProfile,
    slainEnemyKws,
    isMeleeAttack
  );
  if (!opts.eligible) return null;
  if (opts.canGainSelfBlessing) {
    return {
      kind: "blessing",
      targetUnitId: attackerProfile.id,
      targetCode: attackerProfile.code,
    };
  }
  const best = opts.woundedAllies[0];
  if (!best) return null;
  return {
    kind: "heal_blood",
    targetUnitId: best.unitId,
    targetCode: best.code,
  };
}

/* ============================================================================
 * Cavalcade of the Tenth Plague `Favour of the Lord` Start-of-Turn Tick (TP p. 14)
 * ========================================================================== */

export function evaluatePilgrimStartOfTurnTicks(
  state: MatchState,
  ruleset: RulesetConstants
): PilgrimStartOfTurnTick[] {
  const ticks: PilgrimStartOfTurnTick[] = [];
  const maxBlessing =
    ruleset.markerTypes.find((m) => m.id === "blessing")?.max ?? 6;

  for (const side of ["south", "north"] as const) {
    const roster = state.rosters[side];
    const sideFactionId = roster.faction?.trim().toLowerCase() ?? "";
    const sideHasTenthPlague =
      sideFactionId === PILGRIM_FACTION_IDS.tenthPlague ||
      roster.profiles.some(
        (p) =>
          !isPilgrimMercenary(state, ruleset.catalog, p) &&
          isUnitInTenthPlagueWarband(state, ruleset.catalog, p)
      );
    if (!sideHasTenthPlague) continue;

    // Select best deployed non-OoA non-Mercenary Tenth Plague model with < 6 Blessings:
    // Priority: Hyssop Weave carrier -> War Prophet -> ELITE -> Troops
    const candidates: Array<{
      profile: UnitProfile;
      rank: number;
      curBlessing: number;
    }> = [];
    for (const p of roster.profiles) {
      const u = state.units[p.id];
      if (!isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
      if (isPilgrimMercenary(state, ruleset.catalog, p)) continue;
      // On mixed proving-ground benches, restrict to models actually belonging to Tenth Plague
      if (
        sideFactionId !== PILGRIM_FACTION_IDS.tenthPlague &&
        !isUnitInTenthPlagueWarband(state, ruleset.catalog, p)
      ) {
        continue;
      }
      const curBlessing = u.markers.blessing ?? 0;
      if (curBlessing >= maxBlessing) continue;
      const effFac = resolveUnitEffectiveFactionId(state, ruleset.catalog, p);
      const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFac, p);
      let rank = 3;
      if (unitHasHyssopWeave(p, ruleset.catalog)) {
        rank = 0;
      } else if (
        normId(p.modelId) === "md_warprophet_tenthplague" ||
        normId(p.modelId) === "md_warprophet"
      ) {
        rank = 1;
      } else if (kws.has("ELITE")) {
        rank = 2;
      }
      candidates.push({ profile: p, rank, curBlessing });
    }

    candidates.sort(
      (a, b) =>
        a.rank - b.rank ||
        a.curBlessing - b.curBlessing ||
        a.profile.code.localeCompare(b.profile.code)
    );
    const chosen = candidates[0];
    if (!chosen) continue;

    ticks.push({
      key: `favour_of_the_lord_${side}_t${state.turn}`,
      side,
      unitId: chosen.profile.id,
      markerId: "blessing",
      delta: 1,
      label: `Favour of the Lord (+1 Blessing → [${chosen.profile.code}])`,
      detail: `Cavalcade of the Tenth Plague Turn ${state.turn}: placed +1 BLESSING MARKER on [${chosen.profile.code}] ${chosen.profile.name}.`,
    });
  }

  return ticks;
}

/* ============================================================================
 * M8B.2: Whip of God, Martyrdom Device / Minenhelm / Awaited & Loudspeakers
 * ========================================================================== */

/**
 * Trench Pilgrims p. 10 / Sacred Affliction p. 28 (`Whip of God`):
 * Castigator (`md_castigator`) & Lazarist Castigator (`md_lazaristcastigator`),
 * explicitly EXCLUDED on `md_leperknight` (replaces Whip of God with Knightly Code).
 */
export function unitHasWhipOfGod(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (rawId === "md_leperknight") return false;
  if (rawId === "md_castigator" || rawId === "md_lazaristcastigator") {
    return true;
  }
  return hasAnyToken(profile, catalog, ["ab_whipofgod"], ["whip of god"]);
}

export function unitHasMartyrdomDevice(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasAnyToken(
    profile,
    catalog,
    [
      "eq_martyrdomdevice",
      "ab_martyrdomcompanion",
      "up_martyrdomcompanion",
      "up_companion_martyrdom",
    ],
    ["martyrdom device", "martyrdom companion"]
  );
}

export function unitHasMinenhelm(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasAnyToken(profile, catalog, ["eq_minenhelm"], ["minenhelm"]);
}

export function unitHasAwaited(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (
    rawId === "md_ecclesiasticprisoner" ||
    rawId === "md_ecclesiasticprisoner_processionofthesacredaffliction"
  ) {
    return true;
  }
  if (
    hasAnyToken(
      profile,
      catalog,
      [
        "ab_awaited",
        "ab_martyrdomcompanion",
        "up_martyrdomcompanion",
        "up_companion_martyrdom",
      ],
      ["awaited", "martyrdom companion"]
    )
  ) {
    return true;
  }
  return false;
}

export function unitHasLoudspeakersAction(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (
    rawId === "md_warprophet" ||
    rawId === "md_warprophet_tenthplague" ||
    rawId === "md_lazaristprophet"
  ) {
    return true;
  }
  return hasAnyToken(
    profile,
    catalog,
    ["ab_loudspeakersaction", "ab_loudspeakers"],
    ["loudspeakers", "loudspeakers action"]
  );
}
