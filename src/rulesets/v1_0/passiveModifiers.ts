import type { BaseShape, MatchState, RulesetCatalog, UnitProfile, UnitState } from "../../engine/types";
import { resolveCanonicalEquipmentId, resolveCatalogModel } from "./index";
import { isUnitUpgradePurchased, PAID_UNIT_UPGRADE_ID_SET } from "./loadoutRules";

/* Milestone 5A: Stateless v1.1 Passive Combat, Dash, Scar, Skill & Gear Hooks (one-way leaf module). */

export interface PassiveModifierTerm { label: string; value: number; }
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
interface PassiveUnitTokens {
  ids: Set<string>;
  names: Set<string>;
  advancementIds: Set<string>;
  advancementNames: Set<string>;
  grailDevoteeCount: number;
  hasHellflyHost: boolean;
}

const normId = (raw: string): string => raw.trim().toLowerCase();
const normPassiveName = (raw: string): string =>
  raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const getBaseMaxMm = (base: BaseShape): number =>
  base.kind === "round" ? base.mm : Math.max(base.widthMm, base.lengthMm);

function collectPassiveTokens(profile: UnitProfile, catalog?: RulesetCatalog): PassiveUnitTokens {
  const ids = new Set<string>();
  const names = new Set<string>();
  const advancementIds = new Set<string>();
  const advancementNames = new Set<string>();
  let grailDevoteeCount = 0;

  const push = (id?: string, name?: string) => {
    if (id) {
      const low = normId(id);
      if (low) {
        ids.add(low);
        if (low.startsWith("ij_")) ids.add(`in_${low.slice(3)}`);
        names.add(normPassiveName(id));
      }
    }
    if (name) {
      const n = normPassiveName(name);
      if (n) names.add(n);
    }
  };

  if (profile.modelId && catalog) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    if (catModel) {
      for (const aid of catModel.abilityIds ?? []) {
        if (PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) && !isUnitUpgradePurchased(profile, aid, catalog)) continue;
        push(aid, catalog.abilities[aid]?.name);
      }
      for (const eid of catModel.innateEquipment ?? []) {
        const canon = resolveCanonicalEquipmentId(catalog, eid) ?? eid;
        push(eid, catalog.equipment[canon]?.name);
        push(canon);
      }
    }
  }

  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq;
    push(eq, eq);
    if (canon !== eq) push(canon);
    if (normId(canon) === "eq_graildevotee" || normPassiveName(eq) === "grail devotee") grailDevoteeCount += 1;
  }

  const loadout = profile.loadout;
  if (loadout) {
    for (const inj of loadout.injuries ?? []) push(inj.id, inj.name);
    for (const ab of loadout.abilities ?? []) push(ab.id, ab.name);
    for (const up of loadout.upgrades ?? []) push(up.id, up.name);
    for (const adv of loadout.advancements ?? []) {
      push(adv.id, adv.name);
      const low = normId(adv.id);
      if (low) advancementIds.add(low);
      const n = normPassiveName(adv.name);
      if (n) advancementNames.add(n);
    }
    for (const eq of loadout.equipment ?? []) {
      const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id : eq.id;
      push(eq.id, eq.name);
      if (canon !== eq.id) push(canon);
      for (const aid of eq.abilityIds ?? []) push(aid, catalog?.abilities[aid]?.name);
      if (normId(canon) === "eq_graildevotee" || normPassiveName(eq.name) === "grail devotee") {
        grailDevoteeCount += Math.max(1, Math.round(eq.count ?? 1));
      }
    }
  }

  return {
    ids,
    names,
    advancementIds,
    advancementNames,
    grailDevoteeCount: Math.min(2, grailDevoteeCount),
    hasHellflyHost: ids.has("up_strain_hellflyhost") || names.has("hellfly host"),
  };
}

function hasAny(t: PassiveUnitTokens, targetIds: readonly string[], targetNames: readonly string[]): boolean {
  for (const id of targetIds) if (t.ids.has(id)) return true;
  for (const nm of targetNames) if (t.names.has(nm)) return true;
  return false;
}

function collectDefenderBaseInjuryTerms(
  tgt: PassiveUnitTokens,
  hazard: { hasFire: boolean; hasGas: boolean }
): { terms: PassiveModifierTerm[]; hasAlchemistArmour: boolean } {
  const terms: PassiveModifierTerm[] = [];
  if (hasAny(tgt, ["in_chestwound", "in_chest"], ["chest wound"])) {
    terms.push({ label: "Chest Wound (+1 INJURY DICE)", value: 1 });
  }
  if (hasAny(tgt, ["ab_artificialbody", "ab_artificiallife"], ["artificial life", "artificial body"])) {
    terms.push({ label: "Artificial Life (-1 INJURY DICE)", value: -1 });
  }
  if (hasAny(tgt, ["eq_lessermarkofcain"], ["lesser mark of cain"])) {
    terms.push({ label: "Lesser Mark of Cain (-1 INJURY DICE)", value: -1 });
  }
  if (!hazard.hasFire && !tgt.hasHellflyHost && hasAny(tgt, ["ab_undeadfortitude"], ["undead fortitude"])) {
    terms.push({ label: "Undead Fortitude (-1 INJURY DICE)", value: -1 });
  }
  if (!hazard.hasFire && hasAny(tgt, ["ab_plagueriddenflesh"], ["plague ridden flesh"])) {
    terms.push({ label: "Plague-Ridden Flesh (-2 INJURY DICE)", value: -2 });
  }
  if (hazard.hasGas && hasAny(tgt, ["ab_abioticlife"], ["abiotic life"])) {
    terms.push({ label: "Abiotic Life vs GAS (-1 INJURY DICE)", value: -1 });
  }
  const hasAlchemistArmour = hasAny(tgt, ["eq_alchemistarmour"], ["alchemist armour", "alchemist armor"]);
  return { terms, hasAlchemistArmour };
}

export function unitHasSevereNerveDamage(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasAny(collectPassiveTokens(profile, catalog), ["in_severenervedamage", "in_severe"], ["severe nerve damage"]);
}

export function unitGrantsStrongKeyword(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasAny(
    collectPassiveTokens(profile, catalog),
    ["sk_strengthofsamson", "eq_lockofsamsonshair"],
    ["strength of samson", "lock of samson s hair", "lock of samsons hair"]
  );
}

export function unitHasApollyonsEmber(profile: UnitProfile, catalog?: RulesetCatalog): boolean {
  return hasAny(collectPassiveTokens(profile, catalog), ["eq_apollyonsember"], ["apollyon s ember", "apollyons ember"]);
}

export function evaluatePassiveDashModifiers(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { diceMod: number; badges: string[] } {
  const t = collectPassiveTokens(profile, catalog);
  let diceMod = 0;
  const badges: string[] = [];
  if (hasAny(t, ["in_legwound", "in_leg"], ["leg wound"])) {
    diceMod -= 1;
    badges.push("🦵 Leg Wound −1D");
  }
  if (hasAny(t, ["sk_sprinter"], ["sprinter"])) {
    diceMod += 1;
    badges.push("🏃 Sprinter +1D");
  }
  return { diceMod, badges };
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
  return Boolean(
    input.isRangedAttack &&
      !input.isGrenade &&
      !input.isPistolInMelee &&
      !input.hasPistol &&
      !input.hasShotgun &&
      input.category !== "grenade" &&
      input.category !== "spell" &&
      input.shortLabel.toLowerCase().includes("rifle")
  );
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
  const t = collectPassiveTokens(input.attackerProfile, input.catalog);
  const hasHunter = hasAny(t, ["sk_hunter"], ["hunter"]);
  const hasSharpEyes = hasAny(t, ["sk_sharpeyes"], ["sharp eyes"]);
  const hasEyesOfTheFly = hasAny(t, ["sk_eyesofthefly"], ["eyes of the fly"]);
  const sniperScopeApplied =
    hasAny(t, ["eq_sniperscope"], ["sniper scope"]) && isRifleEligibleForSniperScope(input);
  return {
    ignoreCover: input.isRangedAttack && (hasHunter || hasEyesOfTheFly),
    ignoreLongRange: input.isRangedAttack && (hasSharpEyes || hasEyesOfTheFly || sniperScopeApplied),
    ignoreCoverMelee: hasEyesOfTheFly,
    sniperScopeApplied,
  };
}

export function getElevatedRangedDiceBonus(attackerProfile: UnitProfile, catalog?: RulesetCatalog): number {
  return hasAny(collectPassiveTokens(attackerProfile, catalog), ["sk_snipersnest"], ["sniper s nest", "snipers nest"]) ? 2 : 1;
}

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
  const out: PassiveModifierTerm[] = [];
  const atk = collectPassiveTokens(input.attackerProfile, input.catalog);
  const tgt = input.targetProfile ? collectPassiveTokens(input.targetProfile, input.catalog) : null;
  const isTrueMelee = input.isMeleeAttack && !input.isTorture;

  if ((input.isRangedAttack || isTrueMelee) && input.targetProfile && input.targetState) {
    const targetActivated =
      input.targetState.flags.includes("activated") ||
      input.state.activeActivation?.unitId === input.targetProfile.id;
    if (!targetActivated && hasAny(atk, ["sk_assassinate"], ["assassinate"])) {
      out.push({ label: "Assassinate (Target Unactivated)", value: 1 });
    }
  }

  if (isTrueMelee) {
    if (input.attackerChargedThisActivation && hasAny(atk, ["sk_relentlesscharge"], ["relentless charge"])) {
      out.push({ label: "Relentless Charge", value: 1 });
    }
    if (input.targetProfile && getBaseMaxMm(input.targetProfile.base) >= 40 - 1e-3 && hasAny(atk, ["sk_davidandgoliath"], ["david and goliath"])) {
      out.push({ label: "David and Goliath (≥40mm)", value: 1 });
    }
    if (input.targetState?.flags.includes("down") && hasAny(atk, ["sk_sadistic"], ["sadistic"])) {
      out.push({ label: "Sadistic (vs Down)", value: 1 });
    }
    if (tgt && hasAny(tgt, ["sk_parry"], ["parry"])) {
      out.push({ label: "Parry (Target)", value: -1 });
    }
  }

  if (input.isRangedAttack && tgt) {
    if (hasAny(tgt, ["sk_dodge"], ["dodge"])) out.push({ label: "Dodge (Target)", value: -1 });
    if (hasAny(tgt, ["sk_knightoftheflies"], ["knight of the flies"])) {
      out.push({ label: "Knight of the Flies (Target)", value: -1 });
    }
    const targetHasShadowStalker =
      hasAny(tgt, ["sk_shadowstalker"], ["shadow stalker"]) ||
      tgt.advancementIds.has("sk_shadowwalker") ||
      tgt.advancementNames.has("shadow walker");
    if (input.hasLongRangeModifier && targetHasShadowStalker) {
      out.push({ label: "Shadow Stalker (Long Range)", value: -1 });
    }
  }
  return out;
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
  const atk = collectPassiveTokens(input.attackerProfile, input.catalog);
  const tgt = collectPassiveTokens(input.targetProfile, input.catalog);
  const injuryDiceTerms: PassiveModifierTerm[] = [];
  let flatInjuryMod = 0;
  const flatInjuryLabels: string[] = [];

  const isTrueMelee = input.isMeleeAttack && !input.isTorture;
  const addsMeleeFire =
    isTrueMelee && hasAny(atk, ["eq_apollyonsember"], ["apollyon s ember", "apollyons ember"]);
  const effectiveHasFire = input.hasFire || addsMeleeFire;

  if (isTrueMelee) {
    if (input.isWeaponMeleeAttack && hasAny(atk, ["sk_strengthofsamson"], ["strength of samson"])) {
      injuryDiceTerms.push({ label: "Strength of Samson (+1 INJURY DICE)", value: 1 });
    }
    if (hasAny(atk, ["eq_lockofsamsonshair"], ["lock of samson s hair", "lock of samsons hair"])) {
      injuryDiceTerms.push({ label: "Lock of Samson's Hair (+1 INJURY DICE)", value: 1 });
    }
    if (input.targetState.flags.includes("down") && hasAny(atk, ["sk_sadistic"], ["sadistic"])) {
      injuryDiceTerms.push({ label: "Sadistic (vs Down)", value: 1 });
    }
    if (input.targetProfile.side !== input.attackerProfile.side && hasAny(atk, ["sk_regicidal"], ["regicidal"])) {
      if (input.targetKws.has("ELITE")) injuryDiceTerms.push({ label: "Regicidal (vs ELITE)", value: 1 });
      if (input.targetKws.has("LEADER")) {
        flatInjuryMod += 1;
        flatInjuryLabels.push("Regicidal (vs LEADER, +1)");
      }
    }
    if (atk.grailDevoteeCount > 0) {
      flatInjuryMod += atk.grailDevoteeCount;
      flatInjuryLabels.push(`Grail Devotee x${atk.grailDevoteeCount} (+${atk.grailDevoteeCount})`);
    }
  }

  const critIgnoreArmour =
    input.isRangedAttack && hasAny(atk, ["sk_headshot"], ["headshot", "head shot"]);
  const defBase = collectDefenderBaseInjuryTerms(tgt, { hasFire: effectiveHasFire, hasGas: input.hasGas });
  injuryDiceTerms.push(...defBase.terms);
  if (defBase.hasAlchemistArmour && !input.isSpellAttack && (effectiveHasFire || input.hasGas)) {
    injuryDiceTerms.push({ label: "Alchemist Armour vs FIRE/GAS (-1 INJURY DICE)", value: -1 });
  }

  return {
    injuryDiceTerms,
    flatInjuryMod,
    flatInjuryLabels,
    addsMeleeFire,
    critIgnoreArmour,
    negatesFire: defBase.hasAlchemistArmour,
    negatesGas: defBase.hasAlchemistArmour,
  };
}

export function evaluatePassiveEnvironmentalInjuryModifiers(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  hazard: { hasFire?: boolean; hasGas?: boolean } = {}
): PassiveEnvironmentalInjuryResult {
  const { terms, hasAlchemistArmour } = collectDefenderBaseInjuryTerms(
    collectPassiveTokens(profile, catalog),
    { hasFire: Boolean(hazard.hasFire), hasGas: Boolean(hazard.hasGas) }
  );
  return {
    injuryDiceMod: terms.reduce((s, t) => s + t.value, 0),
    badges: terms.map((t) => t.label),
    negatesFire: hasAlchemistArmour,
    negatesGas: hasAlchemistArmour,
  };
}
