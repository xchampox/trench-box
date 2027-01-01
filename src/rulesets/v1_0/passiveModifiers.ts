import type {
  BaseShape,
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  Side,
  StatusFlagDef,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import { resolveCanonicalEquipmentId, resolveCatalogModel } from "./index";
import {
  isUnitEquipmentDisabled,
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
} from "./loadoutRules";

/* ============================================================================
 * Cross-Faction Stateless v1.1 Passive Modifiers & Shared Armoury Hooks
 * One-way leaf module: imports ONLY engine/types, ./index, and ./loadoutRules.
 * ========================================================================== */

export const MUSICAL_INSTRUMENT_SCRIPTED_IDS: readonly string[] = [
  "eq_musicalinstrument",
  "ab_fanfare",
  "ab_angelicfanfare",
];

export const CORE_GEAR_SCRIPTED_IDS: readonly string[] = [
  "eq_binoculars",
  "eq_mountaineerkit",
  "ab_surveytheland",
  "ab_ropesandpitons",
  "kw_fireteam",
  "kw_skirmisher",
  "eq_pieceofsilver",
  "eq_blessedicon",
  "eq_unholytrinket",
  "sk_necromanticward",
  "ab_necromanticward",
  "sk_giftedfamiliar",
  "ab_giftedfamiliar",
  "eq_bestialskincloak",
  "ab_spiritofthebeast",
];

/* ============================================================================
 * Public & Internal Types
 * ========================================================================== */

export interface PassiveModifierTerm {
  label: string;
  value: number;
}

export interface PassiveRangedKeywordFlags {
  ignoreCover: boolean;
  ignoreLongRange: boolean;
  ignoreCoverMelee: boolean;
  sniperScopeApplied: boolean;
}

export interface PassiveCombatInjuryResult {
  injuryDiceTerms: PassiveModifierTerm[];
  flatInjuryMod: number;
  flatInjuryLabels: string[];
  addsMeleeFire: boolean;
  critIgnoreArmour: boolean;
  negatesFire: boolean;
  negatesGas: boolean;
}

export interface PassiveEnvironmentalInjuryResult {
  injuryDiceMod: number;
  badges: string[];
  negatesFire: boolean;
  negatesGas: boolean;
}

export interface NearbyFriendlyMatch {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  gapInches: number;
}

export interface SubfactionGrantedUnitAbility {
  id: string;
  name: string;
  rulesText: string;
  /** Optional ability IDs replaced/hidden on the datasheet (e.g. `ab_auraofsin`, `ab_bodyguard`). */
  replacesIds?: readonly string[];
  /** Optional normalized ability names replaced/hidden on the datasheet. */
  replacesNames?: readonly string[];
  /** True when fully scripted in-match (no `⚠ v0.1` badge); false emits an honest `⚠ v0.1` badge. */
  scripted: boolean;
  /** Concise note shown inside the expandable row when `scripted === false`. */
  unscriptedNote?: string;
}

interface PassiveUnitTokens {
  ids: Set<string>;
  names: Set<string>;
  advancementIds: Set<string>;
  advancementNames: Set<string>;
  grailDevoteeCount: number;
  hasHellflyHost: boolean;
}

/* ============================================================================
 * Shared Geometry, Liveness & Token Normalization Helpers
 * ========================================================================== */

const MM_PER_INCH = 25.4;

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase();
}

function normalizePassiveName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getBaseMaxMm(base: BaseShape): number {
  if (base.kind === "round") {
    return base.mm;
  }
  return Math.max(base.widthMm, base.lengthMm);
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

/**
 * Base-edge-to-base-edge distance in inches (`Math.max(0, hypot(dx, dy) - rA - rB)`
 * for round bases, extending to 3D distance whenever Z elevations differ).
 */
export function measureBaseEdgeDistanceInches(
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
  const radiusA = directionalRadiusInches(profileA.base, stateA.rot, dx, dy);
  const radiusB = directionalRadiusInches(profileB.base, stateB.rot, -dx, -dy);
  const gap2D = Math.max(0, Math.hypot(dx, dy) - radiusA - radiusB);
  const dz = stateB.z - stateA.z;

  if (Math.abs(dz) < 1e-6) {
    return gap2D;
  }
  return Math.hypot(gap2D, dz);
}

export function isWithinBaseEdgeInches(
  profileA: UnitProfile,
  stateA: UnitState,
  profileB: UnitProfile,
  stateB: UnitState,
  rangeInches: number
): boolean {
  return measureBaseEdgeDistanceInches(profileA, stateA, profileB, stateB) <= rangeInches + 1e-6;
}

export function isUnitAliveOnBoard(
  uState: UnitState | undefined,
  statusFlags: readonly StatusFlagDef[]
): uState is UnitState {
  if (!uState) {
    return false;
  }
  if (uState.stowedInUnitId) {
    return false;
  }
  for (const flag of statusFlags) {
    if (flag.nonBlocking && uState.flags.includes(flag.id)) {
      return false;
    }
  }
  return !uState.flags.includes("ooa");
}

function findUnitProfileById(state: MatchState, unitId: string): UnitProfile | undefined {
  const southMatch = state.rosters.south.profiles.find((profile) => profile.id === unitId);
  if (southMatch) {
    return southMatch;
  }
  return state.rosters.north.profiles.find((profile) => profile.id === unitId);
}

function collectPassiveTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  uState?: UnitState | null
): PassiveUnitTokens {
  const ids = new Set<string>();
  const names = new Set<string>();
  const advancementIds = new Set<string>();
  const advancementNames = new Set<string>();
  let grailDevoteeCount = 0;

  const pushToken = (id?: string, name?: string) => {
    if (id) {
      const loweredId = normalizeId(id);
      if (loweredId) {
        ids.add(loweredId);
        if (loweredId.startsWith("ij_")) {
          ids.add(`in_${loweredId.slice(3)}`);
        }
        names.add(normalizePassiveName(id));
      }
    }
    if (name) {
      const normalizedName = normalizePassiveName(name);
      if (normalizedName) {
        names.add(normalizedName);
      }
    }
  };

  if (profile.modelId && catalog) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    if (catModel) {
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
        if (isUnitEquipmentDisabled(uState, equipId, catalog)) continue;
        const canonicalId = resolveCanonicalEquipmentId(catalog, equipId) ?? equipId;
        pushToken(equipId, catalog.equipment[canonicalId]?.name);
        pushToken(canonicalId);
      }
    }
  }

  for (const ability of profile.abilities ?? []) {
    pushToken(ability, ability);
  }

  for (const equip of profile.equipment ?? []) {
    if (isUnitEquipmentDisabled(uState, equip, catalog)) continue;
    const canonicalId = catalog ? resolveCanonicalEquipmentId(catalog, equip) ?? equip : equip;
    pushToken(equip, equip);
    if (canonicalId !== equip) {
      pushToken(canonicalId);
    }
    if (normalizeId(canonicalId) === "eq_graildevotee" || normalizePassiveName(equip) === "grail devotee") {
      grailDevoteeCount += 1;
    }
  }

  const loadout = profile.loadout;
  if (loadout) {
    for (const injury of loadout.injuries ?? []) {
      pushToken(injury.id, injury.name);
    }
    for (const ability of loadout.abilities ?? []) {
      pushToken(ability.id, ability.name);
    }
    for (const upgrade of loadout.upgrades ?? []) {
      pushToken(upgrade.id, upgrade.name);
    }
    for (const advancement of loadout.advancements ?? []) {
      pushToken(advancement.id, advancement.name);
      const loweredAdvId = normalizeId(advancement.id);
      if (loweredAdvId) {
        advancementIds.add(loweredAdvId);
      }
      const normalizedAdvName = normalizePassiveName(advancement.name);
      if (normalizedAdvName) {
        advancementNames.add(normalizedAdvName);
      }
    }
    for (const equip of loadout.equipment ?? []) {
      if (isUnitEquipmentDisabled(uState, equip.id, catalog)) continue;
      const canonicalId = catalog ? resolveCanonicalEquipmentId(catalog, equip.id) ?? equip.id : equip.id;
      pushToken(equip.id, equip.name);
      if (canonicalId !== equip.id) {
        pushToken(canonicalId);
      }
      for (const abilityId of equip.abilityIds ?? []) {
        pushToken(abilityId, catalog?.abilities[abilityId]?.name);
      }
      if (
        normalizeId(canonicalId) === "eq_graildevotee" ||
        normalizePassiveName(equip.name) === "grail devotee"
      ) {
        grailDevoteeCount += Math.max(1, Math.round(equip.count ?? 1));
      }
    }
  }

  return {
    ids,
    names,
    advancementIds,
    advancementNames,
    grailDevoteeCount: Math.min(2, grailDevoteeCount),
    hasHellflyHost:
      (ids.has("up_strain_hellflyhost") ||
        ids.has("up_hellflyhost") ||
        names.has("hellfly host")) &&
      !(
        ids.has("up_hellflyhostfavoured") ||
        ids.has("ab_hellflyhostfavoured") ||
        names.has("hellfly host favoured") ||
        names.has("hellfly host favored")
      ),
  };
}

function hasAnyToken(
  tokens: PassiveUnitTokens,
  targetIds: readonly string[],
  targetNames: readonly string[]
): boolean {
  for (const id of targetIds) {
    if (tokens.ids.has(id)) {
      return true;
    }
  }
  for (const name of targetNames) {
    if (tokens.names.has(name)) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * Cross-Faction Armoury: Musical Instrument (4.0" Non-Cumulative +1D Dash)
 * ========================================================================== */

export function unitHasMusicalInstrumentPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  uState?: UnitState | null
): boolean {
  const tokens = collectPassiveTokens(profile, catalog, uState);
  return hasAnyToken(
    tokens,
    ["eq_musicalinstrument", "eq_carnyx", "eq_bagpipes", "ab_fanfare", "ab_angelicfanfare"],
    ["musical instrument", "carnyx", "bagpipes", "fanfare", "angelic fanfare"]
  );
}

/**
 * Finds the nearest standing friendly carrier of Musical Instrument / Fanfare within
 * `maxRadiusInches` (default `4.0"` base-edge, including self). Non-cumulative by design.
 */
export function findNearbyMusicalInstrumentCarrier(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  maxRadiusInches = 4.0
): NearbyFriendlyMatch | null {
  const profile = findUnitProfileById(state, unitId);
  const unitState = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(unitState, ruleset.statusFlags)) {
    return null;
  }

  let nearest: NearbyFriendlyMatch | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const friendState = state.units[friend.id];
    if (!isUnitAliveOnBoard(friendState, ruleset.statusFlags)) {
      continue;
    }
    if (friendState.flags.includes("down")) {
      continue;
    }
    if (!unitHasMusicalInstrumentPassive(friend, ruleset.catalog, friendState)) {
      continue;
    }

    const gapInches = measureBaseEdgeDistanceInches(profile, unitState, friend, friendState);
    if (gapInches <= maxRadiusInches + 1e-6 && (!nearest || gapInches < nearest.gapInches)) {
      nearest = {
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        side: friend.side,
        gapInches,
      };
    }
  }

  return nearest;
}

/* ============================================================================
 * Standalone Cross-Faction Passive Predicates
 * ========================================================================== */

export function unitHasBinoculars(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  uState?: UnitState | null
): boolean {
  const tokens = collectPassiveTokens(profile, catalog, uState);
  return hasAnyToken(
    tokens,
    ["eq_binoculars", "ab_surveytheland"],
    ["binoculars", "survey the land"]
  );
}

export function unitHasMountaineerKitPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  uState?: UnitState | null
): boolean {
  const tokens = collectPassiveTokens(profile, catalog, uState);
  return hasAnyToken(
    tokens,
    ["eq_mountaineerkit", "ab_mountaineer", "ab_ropesandpitons"],
    ["mountaineer kit", "mountaineer", "ropes and pitons"]
  );
}

export function evaluatePassiveClimbModifiers(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { diceMod: number; badges: string[] } {
  if (unitHasMountaineerKitPassive(profile, catalog)) {
    return { diceMod: 1, badges: ["🧗 Mountaineer Kit +1D"] };
  }
  return { diceMod: 0, badges: [] };
}

export interface InfiltratorExclusionMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  sourceLabel: string;
}

/**
 * Unified 16" enemy `INFILTRATOR` deployment exclusion helper (Rulebook p. 39 `Binoculars`:
 * `Survey the Land`, plus optional faction-specific 16" blockers such as Red Brigade `Guard Dog`).
 * Callers exempt placements wholly inside the deployer's own Deployment Zone.
 */
export function findBlockingEnemyInfiltratorExclusion16(
  state: MatchState,
  ruleset: RulesetConstants,
  deployerProfile: UnitProfile,
  candidatePose: { x: number; y: number; z: number; rot: number },
  extraChecker?: (
    enemyProfile: UnitProfile,
    catalog?: RulesetCatalog
  ) => string | null
): InfiltratorExclusionMatch | null {
  const oppSide: Side = deployerProfile.side === "south" ? "north" : "south";
  const virtualDeployerState: UnitState = {
    x: candidatePose.x,
    y: candidatePose.y,
    z: candidatePose.z,
    rot: candidatePose.rot,
    markers: {},
    flags: [],
  };

  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;

    let sourceLabel: string | null = null;
    if (unitHasBinoculars(ep, ruleset.catalog)) {
      sourceLabel = "Binoculars";
    }
    if (!sourceLabel && extraChecker) {
      sourceLabel = extraChecker(ep, ruleset.catalog);
    }
    if (!sourceLabel) continue;

    const gap = measureBaseEdgeDistanceInches(
      deployerProfile,
      virtualDeployerState,
      ep,
      eu
    );
    if (gap < 16.0 - 1e-4) {
      return {
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        gapInches: Number(gap.toFixed(1)),
        sourceLabel,
      };
    }
  }
  return null;
}

export function findBlockingEnemyBinocularsForInfiltrator(
  state: MatchState,
  ruleset: RulesetConstants,
  deployerProfile: UnitProfile,
  candidatePose: { x: number; y: number; z: number; rot: number }
): InfiltratorExclusionMatch | null {
  return findBlockingEnemyInfiltratorExclusion16(
    state,
    ruleset,
    deployerProfile,
    candidatePose
  );
}

export function unitHasSevereNerveDamage(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["in_severenervedamage", "in_severe"],
    ["severe nerve damage"]
  );
}

export function unitGrantsStrongKeyword(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["sk_strengthofsamson", "eq_lockofsamsonshair"],
    ["strength of samson", "lock of samson s hair", "lock of samsons hair"]
  );
}

export function unitHasApollyonsEmber(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["eq_apollyonsember"],
    ["apollyon s ember", "apollyons ember"]
  );
}

/**
 * Shared v1.1 `Trample ACTION` predicate (Iron Sultanate p. 16 Brazen Bull &
 * Cult of the Black Grail p. 16 Amalgam): once per Activation, make an unarmed
 * `IGNORE ARMOUR` Melee Attack targeting an enemy model that is `Down`.
 */
export function unitHasTrampleAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const modelId = normalizeId(profile.modelId ?? "");
  if (modelId === "md_brazenbull" || modelId === "md_amalgam") {
    return true;
  }
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["ab_trampleaction", "ab_trample"],
    ["trample", "trample action"]
  );
}

/**
 * Shared v1.1 `Gunslinger` Skill predicate (Rulebook p. 56; Red Brigade Lieutenant +5D):
 * - All weapons with the `PISTOL` keyword gain `ASSAULT` and `IGNORE OFF-HAND WEAPON`.
 * - When equipped with 2 `PISTOL` weapons, may take a `Shoot ACTION` with one and then
 *   immediately take a `Shoot ACTION` with the other.
 */
export function unitHasGunslinger(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (isUnitUpgradePurchased(profile, "ab_gunslinger", catalog)) {
    return true;
  }
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["sk_gunslinger", "ab_gunslinger", "up_gunslinger"],
    ["gunslinger"]
  );
}

/**
 * Campaign Skill `Champion` (Rulebook p. 56):
 * Melee Weapons without the `CLEAVE` Keyword used by this model gain `CLEAVE 2`,
 * with `-1 DICE` on the Success Roll for the second Melee Attack made with each
 * Melee Weapon that gains the `CLEAVE` Keyword.
 */
export function unitHasChampion(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasAnyToken(
    collectPassiveTokens(profile, catalog),
    ["sk_champion"],
    ["champion"]
  );
}

export function getElevatedRangedDiceBonus(
  attackerProfile: UnitProfile,
  catalog?: RulesetCatalog
): number {
  const hasSnipersNest = hasAnyToken(
    collectPassiveTokens(attackerProfile, catalog),
    ["sk_snipersnest"],
    ["sniper s nest", "snipers nest"]
  );
  return hasSnipersNest ? 2 : 1;
}

export function isRifleEligibleForSniperScope(input: {
  category?: string;
  shortLabel: string;
  isRangedAttack: boolean;
  isGrenade?: boolean;
  isPistolInMelee?: boolean;
  hasPistol?: boolean;
  hasShotgun?: boolean;
}): boolean {
  if (!input.isRangedAttack) {
    return false;
  }
  if (input.isGrenade || input.isPistolInMelee || input.hasPistol || input.hasShotgun) {
    return false;
  }
  if (input.category === "grenade" || input.category === "spell") {
    return false;
  }
  return input.shortLabel.toLowerCase().includes("rifle");
}

/* ============================================================================
 * Dash & Ranged Keyword Modifiers
 * ========================================================================== */

export function unitHasLegWoundPassive(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const tokens = collectPassiveTokens(profile, catalog);
  return hasAnyToken(tokens, ["in_legwound", "in_leg"], ["leg wound"]);
}

export function evaluatePassiveDashModifiers(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { diceMod: number; badges: string[] } {
  const tokens = collectPassiveTokens(profile, catalog);
  let diceMod = 0;
  const badges: string[] = [];

  if (hasAnyToken(tokens, ["in_legwound", "in_leg"], ["leg wound"])) {
    diceMod -= 1;
    badges.push("🦵 Leg Wound −1D");
  }
  if (hasAnyToken(tokens, ["sk_sprinter"], ["sprinter"])) {
    diceMod += 1;
    badges.push("🏃 Sprinter +1D");
  }

  return { diceMod, badges };
}

export function evaluatePassiveRangedKeywords(input: {
  attackerProfile: UnitProfile;
  catalog?: RulesetCatalog;
  isRangedAttack: boolean;
  category?: string;
  shortLabel: string;
  isGrenade?: boolean;
  isPistolInMelee?: boolean;
  hasPistol?: boolean;
  hasShotgun?: boolean;
}): PassiveRangedKeywordFlags {
  const tokens = collectPassiveTokens(input.attackerProfile, input.catalog);
  const hasHunter = hasAnyToken(tokens, ["sk_hunter"], ["hunter"]);
  const hasSharpEyes = hasAnyToken(tokens, ["sk_sharpeyes"], ["sharp eyes"]);
  const hasEyesOfTheFly = hasAnyToken(tokens, ["sk_eyesofthefly"], ["eyes of the fly"]);
  const sniperScopeApplied =
    hasAnyToken(tokens, ["eq_sniperscope"], ["sniper scope"]) &&
    isRifleEligibleForSniperScope(input);

  return {
    ignoreCover: input.isRangedAttack && (hasHunter || hasEyesOfTheFly),
    ignoreLongRange: input.isRangedAttack && (hasSharpEyes || hasEyesOfTheFly || sniperScopeApplied),
    ignoreCoverMelee: hasEyesOfTheFly,
    sniperScopeApplied,
  };
}

/* ============================================================================
 * Attack Action Modifiers (Scars, Skills & Cross-Faction Gear)
 * ========================================================================== */

export function evaluatePassiveAttackActionModifiers(input: {
  state: MatchState;
  catalog?: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  hasLongRangeModifier: boolean;
  attackerChargedThisActivation: boolean;
}): PassiveModifierTerm[] {
  const terms: PassiveModifierTerm[] = [];
  const attackerTokens = collectPassiveTokens(
    input.attackerProfile,
    input.catalog,
    input.state.units[input.attackerProfile.id]
  );
  const targetTokens = input.targetProfile
    ? collectPassiveTokens(
        input.targetProfile,
        input.catalog,
        input.targetState ?? input.state.units[input.targetProfile.id]
      )
    : null;
  const isTrueMelee = input.isMeleeAttack && !input.isTorture;

  if ((input.isRangedAttack || isTrueMelee) && input.targetProfile && input.targetState) {
    const targetActivated =
      input.targetState.flags.includes("activated") ||
      input.state.activeActivation?.unitId === input.targetProfile.id;
    if (!targetActivated && hasAnyToken(attackerTokens, ["sk_assassinate"], ["assassinate"])) {
      terms.push({ label: "Assassinate (Target Unactivated)", value: 1 });
    }
  }

  if (isTrueMelee) {
    if (
      input.attackerChargedThisActivation &&
      hasAnyToken(attackerTokens, ["sk_relentlesscharge"], ["relentless charge"])
    ) {
      terms.push({ label: "Relentless Charge", value: 1 });
    }

    if (
      input.targetProfile &&
      getBaseMaxMm(input.targetProfile.base) >= 40 - 1e-3 &&
      hasAnyToken(attackerTokens, ["sk_davidandgoliath"], ["david and goliath"])
    ) {
      terms.push({ label: "David and Goliath (≥40mm)", value: 1 });
    }

    if (
      input.targetState?.flags.includes("down") &&
      hasAnyToken(attackerTokens, ["sk_sadistic"], ["sadistic"])
    ) {
      terms.push({ label: "Sadistic (vs Down)", value: 1 });
    }

    if (targetTokens && hasAnyToken(targetTokens, ["sk_parry"], ["parry"])) {
      terms.push({ label: "Parry (Target)", value: -1 });
    }
  }

  if (input.isRangedAttack && targetTokens) {
    if (hasAnyToken(targetTokens, ["sk_dodge"], ["dodge"])) {
      terms.push({ label: "Dodge (Target)", value: -1 });
    }
    if (hasAnyToken(targetTokens, ["sk_knightoftheflies"], ["knight of the flies"])) {
      terms.push({ label: "Knight of the Flies (Target)", value: -1 });
    }

    const targetHasShadowStalker =
      hasAnyToken(targetTokens, ["sk_shadowstalker"], ["shadow stalker"]) ||
      targetTokens.advancementIds.has("sk_shadowwalker") ||
      targetTokens.advancementNames.has("shadow walker");
    if (input.hasLongRangeModifier && targetHasShadowStalker) {
      terms.push({ label: "Shadow Stalker (Long Range)", value: -1 });
    }
  }

  return terms;
}

/* ============================================================================
 * Combat & Environmental Injury Modifiers
 * ========================================================================== */

function collectDefenderBaseInjuryTerms(
  targetTokens: PassiveUnitTokens,
  hazard: { hasFire: boolean; hasGas: boolean },
  modelId?: string
): { terms: PassiveModifierTerm[]; hasAlchemistArmour: boolean } {
  const terms: PassiveModifierTerm[] = [];
  const lowModelId = (modelId ?? "").trim().toLowerCase();

  if (hasAnyToken(targetTokens, ["in_chestwound", "in_chest"], ["chest wound"])) {
    terms.push({ label: "Chest Wound", value: 1 });
  }
  if (
    hasAnyToken(
      targetTokens,
      ["ab_artificialbody", "ab_artificiallife"],
      ["artificial life", "artificial body"]
    )
  ) {
    terms.push({ label: "Artificial Life", value: -1 });
  }
  if (hasAnyToken(targetTokens, ["eq_lessermarkofcain"], ["lesser mark of cain"])) {
    terms.push({ label: "Lesser Mark of Cain", value: -1 });
  }
  if (
    !hazard.hasFire &&
    !targetTokens.hasHellflyHost &&
    hasAnyToken(targetTokens, ["ab_undeadfortitude"], ["undead fortitude"])
  ) {
    terms.push({ label: "Undead Fortitude", value: -1 });
  }
  if (
    !hazard.hasFire &&
    hasAnyToken(targetTokens, ["ab_plagueriddenflesh"], ["plague ridden flesh"])
  ) {
    terms.push({ label: "Plague-Ridden Flesh", value: -2 });
  }
  if (
    hazard.hasGas &&
    (hasAnyToken(targetTokens, ["ab_abioticlife"], ["abiotic life"]) ||
      lowModelId === "md_seahag" ||
      lowModelId === "md_artillerywitch" ||
      lowModelId === "md_artillerywitch_gaswitch")
  ) {
    terms.push({ label: "Abiotic Life vs GAS", value: -1 });
  }

  const hasAlchemistArmour = hasAnyToken(
    targetTokens,
    ["eq_alchemistarmour"],
    ["alchemist armour", "alchemist armor"]
  );
  return { terms, hasAlchemistArmour };
}

export function evaluatePassiveCombatInjuryModifiers(input: {
  catalog?: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  targetState: UnitState;
  targetKws: ReadonlySet<string>;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
  isWeaponMeleeAttack: boolean;
  isSpellAttack: boolean;
  hasFire: boolean;
  hasGas: boolean;
}): PassiveCombatInjuryResult {
  const attackerTokens = collectPassiveTokens(input.attackerProfile, input.catalog);
  const targetTokens = collectPassiveTokens(
    input.targetProfile,
    input.catalog,
    input.targetState
  );
  const injuryDiceTerms: PassiveModifierTerm[] = [];
  let flatInjuryMod = 0;
  const flatInjuryLabels: string[] = [];

  const isTrueMelee = input.isMeleeAttack && !input.isTorture;
  const addsMeleeFire =
    isTrueMelee &&
    hasAnyToken(attackerTokens, ["eq_apollyonsember"], ["apollyon s ember", "apollyons ember"]);
  const effectiveHasFire = input.hasFire || addsMeleeFire;

  if (isTrueMelee) {
    if (
      input.isWeaponMeleeAttack &&
      hasAnyToken(attackerTokens, ["sk_strengthofsamson"], ["strength of samson"])
    ) {
      injuryDiceTerms.push({ label: "Strength of Samson", value: 1 });
    }
    if (
      hasAnyToken(
        attackerTokens,
        ["eq_lockofsamsonshair"],
        ["lock of samson s hair", "lock of samsons hair"]
      )
    ) {
      injuryDiceTerms.push({ label: "Lock of Samson's Hair", value: 1 });
    }
    if (
      input.targetState.flags.includes("down") &&
      hasAnyToken(attackerTokens, ["sk_sadistic"], ["sadistic"])
    ) {
      injuryDiceTerms.push({ label: "Sadistic (vs Down)", value: 1 });
    }
    if (
      input.targetProfile.side !== input.attackerProfile.side &&
      hasAnyToken(attackerTokens, ["sk_regicidal"], ["regicidal"])
    ) {
      if (input.targetKws.has("ELITE")) {
        injuryDiceTerms.push({ label: "Regicidal (vs ELITE)", value: 1 });
      }
      if (input.targetKws.has("LEADER")) {
        flatInjuryMod += 1;
        flatInjuryLabels.push("Regicidal (vs LEADER, +1)");
      }
    }
    if (attackerTokens.grailDevoteeCount > 0) {
      flatInjuryMod += attackerTokens.grailDevoteeCount;
      flatInjuryLabels.push(
        `Grail Devotee x${attackerTokens.grailDevoteeCount} (+${attackerTokens.grailDevoteeCount})`
      );
    }
  }

  const critIgnoreArmour =
    input.isRangedAttack &&
    hasAnyToken(attackerTokens, ["sk_headshot"], ["headshot", "head shot"]);

  const defenderBase = collectDefenderBaseInjuryTerms(
    targetTokens,
    {
      hasFire: effectiveHasFire,
      hasGas: input.hasGas,
    },
    input.targetProfile.modelId
  );
  injuryDiceTerms.push(...defenderBase.terms);

  if (
    defenderBase.hasAlchemistArmour &&
    !input.isSpellAttack &&
    (effectiveHasFire || input.hasGas)
  ) {
    injuryDiceTerms.push({ label: "Alchemist Armour vs FIRE/GAS", value: -1 });
  }

  return {
    injuryDiceTerms,
    flatInjuryMod,
    flatInjuryLabels,
    addsMeleeFire,
    critIgnoreArmour,
    negatesFire: defenderBase.hasAlchemistArmour,
    negatesGas: defenderBase.hasAlchemistArmour,
  };
}

export function unitHasSurgicalStrike(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const tokens = collectPassiveTokens(profile, catalog);
  return hasAnyToken(tokens, ["sk_surgicalstrike"], ["surgical strike"]);
}

export function unitHasRuinousGospelAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const tokens = collectPassiveTokens(profile, catalog);
  return hasAnyToken(
    tokens,
    ["sk_silveredtongue", "sk_ruinousgospelaction", "ab_ruinousgospel"],
    ["silvered tongue", "ruinous gospel", "ruinous gospel action"]
  );
}

export function evaluatePassiveEnvironmentalInjuryModifiers(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  hazard: { hasFire?: boolean; hasGas?: boolean } = {}
): PassiveEnvironmentalInjuryResult {
  const { terms, hasAlchemistArmour } = collectDefenderBaseInjuryTerms(
    collectPassiveTokens(profile, catalog),
    {
      hasFire: Boolean(hazard.hasFire),
      hasGas: Boolean(hazard.hasGas),
    },
    profile.modelId
  );

  const injuryDiceMod = terms.reduce((sum, term) => sum + term.value, 0);
  const badges = terms.map((term) => {
    const sign = term.value > 0 ? "+" : "";
    return `${term.label} ${sign}${term.value} InjD`;
  });

  return {
    injuryDiceMod,
    badges,
    negatesFire: hasAlchemistArmour,
    negatesGas: hasAlchemistArmour,
  };
}
