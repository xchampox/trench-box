import type {
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  resolveCatalogModel,
} from "../index";
import {
  isDesecratedSaintProfile,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveMergedFactionArmouryEntries,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  unitHasDignifiedConduct,
} from "../factions/mercenariesPassives";

/* ============================================================================
 * Keyword Parsing & Unit Lookup Helpers
 * ========================================================================== */

export function findUnitProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

export function listAllBoardUnits(
  state: MatchState
): Array<{ profile: UnitProfile; state: UnitState }> {
  const out: Array<{ profile: UnitProfile; state: UnitState }> = [];
  for (const side of ["south", "north"] as const) {
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (u) out.push({ profile: p, state: u });
    }
  }
  return out;
}

export interface ResolvedAmmunitionConferred {
  ammoId: string;
  keyword: string;
  label: string;
  /** Clean explicit chip attribution label (e.g. "Alchemical Ammo", "Tracer Bullets", "Corrosive Ammo", "AP Bullets", "Incendiary Ammo", "Dum-Dum Bullets"). */
  chipLabel: string;
}

const EXPLICIT_AMMO_CHIP_LABELS: Readonly<Record<string, string>> = {
  eq_alchemicalammunition: "Alchemical Ammo",
  eq_tracerbullets: "Tracer Bullets",
  eq_corrosiveammunition: "Corrosive Ammo",
  eq_armourpiercingbullets: "AP Bullets",
  eq_incendiaryammunition: "Incendiary Ammo",
  eq_contractincendiaryammunition: "Incendiary Ammo",
  eq_dumdumbullets: "Dum-Dum Bullets",
};

export function resolveAmmunitionConferredKeyword(
  catalog: RulesetCatalog,
  ammoItemId: string
): ResolvedAmmunitionConferred | null {
  const low = ammoItemId.trim().toLowerCase();
  const eq = catalog.equipment[low];
  if (low === "eq_contractincendiaryammunition") {
    return {
      ammoId: low,
      keyword: "FIRE",
      label: "Contract Incendiary",
      chipLabel: "Incendiary Ammo",
    };
  }
  if (!eq) return null;
  const chipLabel =
    EXPLICIT_AMMO_CHIP_LABELS[low] ??
    eq.name.replace(/\s+Ammunition$/i, " Ammo").trim();
  for (const raw of [...(eq.keywords ?? []), ...(eq.modifiers ?? [])]) {
    const m = raw.match(/^AMMUNITION\s*\(([^)]+)\)$/i);
    if (m) {
      return {
        ammoId: low,
        keyword: m[1].trim().toUpperCase(),
        label: eq.name.replace(/\s*Ammunition|\s*Bullets/i, "").trim(),
        chipLabel,
      };
    }
  }
  if (/incendiary/i.test(eq.name)) {
    return {
      ammoId: low,
      keyword: "FIRE",
      label: "Incendiary",
      chipLabel: "Incendiary Ammo",
    };
  }
  return null;
}

export function isWeaponEligibleForAmmunition(
  catalog: RulesetCatalog,
  weaponItemId: string,
  ammoItemId: string
): boolean {
  const wLow = weaponItemId.trim().toLowerCase();
  const aLow = ammoItemId.trim().toLowerCase();
  const wEq = catalog.equipment[wLow];
  if (!wEq) return false;
  if (!resolveAmmunitionConferredKeyword(catalog, aLow)) return false;

  // Guiding Path / Volatile Concoction special Sultanate exceptions (p. 24 / Sultanate)
  if (aLow === "eq_alchemicalammunition" || aLow === "eq_corrosiveammunition") {
    return (
      wLow === "eq_alaybozan" ||
      wLow === "eq_halberdgun" ||
      wLow === "eq_jezzail" ||
      wLow === "eq_siegejezzail"
    );
  }

  if (wEq.category.toLowerCase() !== "ranged" || typeof wEq.rangeInches !== "number") {
    return false;
  }
  const kws = new Set(
    [...(wEq.keywords ?? []), ...(wEq.modifiers ?? [])].map((k) =>
      k.trim().toUpperCase()
    )
  );
  for (const forbidden of ["BLAST", "FIRE", "GAS", "SHRAPNEL"]) {
    if (kws.has(forbidden) || [...kws].some((k) => k.startsWith(`${forbidden} `))) {
      return false;
    }
  }
  return true;
}

export interface ParsedWeaponKeywords {
  actionDiceMod: number;
  injuryDiceMod: number;
  flatInjuryMod: number;
  hasAssault: boolean;
  hasHeavy: boolean;
  hasCumbersome: boolean;
  hasPistol: boolean;
  hasShotgun: boolean;
  hasFlamethrower: boolean;
  hasCritical: boolean;
  hasDeadly: boolean;
  hasIgnoreCover: boolean;
  hasIgnoreLongRange: boolean;
  hasIgnoreElevatedPosition: boolean;
  hasIgnoreArmour: boolean;
  hasIgnoreOffHand: boolean;
  armourPiercingCount: number;
  hasFire: boolean;
  hasGas: boolean;
  hasShrapnel: boolean;
  hasInfectionMarkers: boolean;
  hasRisky: boolean;
  hasReload: boolean;
  hasFumble: boolean;
  hasScatter: boolean;
  hasBlock: boolean;
  blastRadiusInches: number;
  automaticCount: number;
  cleaveCount: number;
}

export function parseWeaponKeywords(
  keywords: readonly string[]
): ParsedWeaponKeywords {
  let actionDiceMod = 0;
  let injuryDiceMod = 0;
  let flatInjuryMod = 0;
  let hasAssault = false;
  let hasHeavy = false;
  let hasCumbersome = false;
  let hasPistol = false;
  let hasShotgun = false;
  let hasFlamethrower = false;
  let hasCritical = false;
  let hasDeadly = false;
  let hasIgnoreCover = false;
  let hasIgnoreLongRange = false;
  let hasIgnoreElevatedPosition = false;
  let hasIgnoreArmour = false;
  let hasIgnoreOffHand = false;
  let armourPiercingCount = 0;
  let hasFire = false;
  let hasGas = false;
  let hasShrapnel = false;
  let hasInfectionMarkers = false;
  let hasRisky = false;
  let hasReload = false;
  let hasFumble = false;
  let hasScatter = false;
  let hasBlock = false;
  let blastRadiusInches = 0;
  let automaticCount = 1;
  let cleaveCount = 1;

  for (const raw of keywords) {
    const kw = raw.trim().toUpperCase();
    if (!kw) continue;

    const mInjDice = kw.match(/^([+-]?\d+)\s+INJURY\s+DICE$/);
    if (mInjDice) {
      injuryDiceMod += Number.parseInt(mInjDice[1], 10);
      continue;
    }

    const mActDice = kw.match(/^([+-]?\d+)\s+DICE(?:\s+AND)?$/);
    if (mActDice) {
      actionDiceMod += Number.parseInt(mActDice[1], 10);
      continue;
    }

    const mFlatInj = kw.match(/^([+-]?\d+)\s+INJURY\s+MODIFIER$/);
    if (mFlatInj) {
      flatInjuryMod += Number.parseInt(mFlatInj[1], 10);
      continue;
    }

    const mBlast = kw.match(/^BLAST\s+(\d+(?:\.\d+)?)\s*"?$/);
    if (mBlast) {
      blastRadiusInches = Math.max(
        blastRadiusInches,
        Number.parseFloat(mBlast[1])
      );
      continue;
    }

    const mAuto = kw.match(/^AUTOMATIC\s*\(?(\d+)\)?$/);
    if (mAuto) {
      automaticCount = Math.max(automaticCount, Number.parseInt(mAuto[1], 10));
      continue;
    }

    const mCleave = kw.match(/^CLEAVE\s*\(?(\d+)\)?$/);
    if (mCleave) {
      cleaveCount = Math.max(cleaveCount, Number.parseInt(mCleave[1], 10));
      continue;
    }

    if (kw === "ASSAULT") hasAssault = true;
    else if (kw === "HEAVY") hasHeavy = true;
    else if (kw === "CUMBERSOME") hasCumbersome = true;
    else if (kw === "PISTOL") hasPistol = true;
    else if (kw === "SHOTGUN") hasShotgun = true;
    else if (kw === "FLAMETHROWER") hasFlamethrower = true;
    else if (kw === "CRITICAL") hasCritical = true;
    else if (kw === "DEADLY") hasDeadly = true;
    else if (/^IGNORES?\s+COVER$/.test(kw)) hasIgnoreCover = true;
    else if (/^IGNORES?\s+LONG\s+RANGE$/.test(kw)) hasIgnoreLongRange = true;
    else if (/^IGNORES?\s+ELEVATED(?:\s+POSITION)?$/.test(kw))
      hasIgnoreElevatedPosition = true;
    else if (/^IGNORES?\s+ARMOUR$/.test(kw)) hasIgnoreArmour = true;
    else if (/^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(kw))
      hasIgnoreOffHand = true;
    else if (kw === "ARMOUR PIERCING") armourPiercingCount += 1;
    else if (kw === "FIRE") hasFire = true;
    else if (kw === "GAS") hasGas = true;
    else if (kw === "SHRAPNEL") hasShrapnel = true;
    else if (kw === "INFECTION MARKERS" || kw === "INFECTION MARKER")
      hasInfectionMarkers = true;
    else if (kw === "RISKY") hasRisky = true;
    else if (kw === "RELOAD") hasReload = true;
    else if (kw === "FUMBLE") hasFumble = true;
    else if (kw === "SCATTER") hasScatter = true;
    else if (kw === "BLOCK") hasBlock = true;
  }

  return {
    actionDiceMod,
    injuryDiceMod,
    flatInjuryMod,
    hasAssault,
    hasHeavy,
    hasCumbersome,
    hasPistol,
    hasShotgun,
    hasFlamethrower,
    hasCritical,
    hasDeadly,
    hasIgnoreCover,
    hasIgnoreLongRange,
    hasIgnoreElevatedPosition,
    hasIgnoreArmour,
    hasIgnoreOffHand,
    armourPiercingCount,
    hasFire,
    hasGas,
    hasShrapnel,
    hasInfectionMarkers,
    hasRisky,
    hasReload,
    hasFumble,
    hasScatter,
    hasBlock,
    blastRadiusInches,
    automaticCount,
    cleaveCount,
  };
}


/* ============================================================================
 * Defender Armour Split (Fix #9: Non-IMPERVIOUS Profile/Gear vs IMPERVIOUS)
 * ========================================================================== */

export interface DefenderArmourSplit {
  nonImperviousArmourMod: number;
  imperviousArmourMod: number;
  totalArmourBeforeIgnore: number;
  labels: string[];
}

/**
 * Returns `false` when a unit cannot be moved against its will by forced-move
 * effects (e.g. Pride `Cloak of the Morningstar` or Witchburner `Dignified Conduct`).
 */
export function canUnitBeForcedMoved(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const hasCloak = (profile.loadout?.equipment ?? []).some(
    (e) =>
      e.id.trim().toLowerCase() === "eq_cloakofthemorningstar" ||
      e.name.trim().toLowerCase() === "cloak of the morningstar"
  );
  if (hasCloak) return false;
  if (unitHasDignifiedConduct(profile, catalog)) return false;
  return true;
}

export function resolveDefenderArmourSplit(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  opts?: { ignoreShieldInjuryModifiers?: boolean }
): DefenderArmourSplit {
  const { catalog } = ruleset;
  const factionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    targetProfile
  );
  const catModel = resolveCatalogModel(catalog, targetProfile.modelId);
  const isSaint = isDesecratedSaintProfile(catalog, targetProfile);

  const mergedArm = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));

  const innateEquipIds = new Set(
    (catModel?.innateEquipment ?? []).map((id) => id.toLowerCase())
  );
  const activeEquipIds = new Set<string>(innateEquipIds);
  for (const ref of targetProfile.loadout?.equipment ?? []) {
    activeEquipIds.add(ref.id.trim().toLowerCase());
  }

  // Start from printed profile armour (e.g. Desecrated Saint -3, Pit Locust -2, Hell Knight -2)
  // and subtract any innate equipment armour piece so innate gear isn't double-counted.
  let intrinsicProfileArmour =
    catModel?.armour ?? targetProfile.stats?.armour ?? targetProfile.armour ?? 0;
  if (
    isSaint &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust"
  ) {
    intrinsicProfileArmour = -2;
  }
  for (const innId of innateEquipIds) {
    const innEq = catalog.equipment[innId];
    if (!innEq) continue;
    const innCat = innEq.category.toLowerCase();
    if (innCat !== "armour" && innCat !== "shield") continue;
    const m = (innEq.keywords ?? [])
      .join(" ")
      .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (val < 0) {
        intrinsicProfileArmour = Math.min(0, intrinsicProfileArmour - val);
      }
    }
  }
  if (isSaint && activeEquipIds.has("eq_cloakofthemorningstar")) {
    intrinsicProfileArmour = 0;
  }

  // Profile-only intrinsic armour (Desecrated Saint -3, Pit Locust -2) is non-IMPERVIOUS unless unit itself has IMPERVIOUS keyword
  const unitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    factionId,
    targetProfile
  );
  const unitInnateImpervious = unitKws.has("IMPERVIOUS");

  let nonImperviousArmourMod = unitInnateImpervious
    ? 0
    : Math.min(0, intrinsicProfileArmour);
  let imperviousArmourMod = unitInnateImpervious
    ? Math.min(0, intrinsicProfileArmour)
    : 0;
  const labels: string[] = [];

  if (intrinsicProfileArmour < 0) {
    labels.push(
      unitInnateImpervious
        ? `Innate Armour (${intrinsicProfileArmour}, IMPERVIOUS)`
        : `Profile Armour (${intrinsicProfileArmour})`
    );
  }

  for (const lowId of activeEquipIds) {
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      targetProfile,
      lowId,
      armById.get(lowId)
    );
    if (!res) continue;
    const cat = res.eq.category.toLowerCase();
    if (cat !== "armour" && cat !== "shield") continue;
    if (opts?.ignoreShieldInjuryModifiers && cat === "shield") {
      labels.push(`${res.eq.name} (Bypassed by Shotel)`);
      continue;
    }
    const m = res.keywords
      .join(" ")
      .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
    const val = m ? Number.parseInt(m[1], 10) : 0;
    if (val >= 0) continue;
    const isImp = res.keywords.includes("IMPERVIOUS");
    if (isImp) {
      imperviousArmourMod += val;
      labels.push(`${res.eq.name} (${val}, IMPERVIOUS)`);
    } else {
      nonImperviousArmourMod += val;
      labels.push(`${res.eq.name} (${val})`);
    }
  }

  // Reconcile exported campaign armour overrides/injuries cleanly with non-IMPERVIOUS / IMPERVIOUS split
  // Compare against raw (uncapped) computed armour so excess/double-counted innate armour never stays inflated at -3
  if (
    !opts?.ignoreShieldInjuryModifiers &&
    targetProfile.stats &&
    typeof targetProfile.stats.armour === "number" &&
    Number.isFinite(targetProfile.stats.armour)
  ) {
    const exportedArmour = Math.max(
      ruleset.dice.armourCap,
      Math.round(targetProfile.stats.armour)
    );
    const computedRaw = nonImperviousArmourMod + imperviousArmourMod;
    const delta = exportedArmour - computedRaw;
    if (delta < 0) {
      nonImperviousArmourMod += delta;
      labels.push(`Campaign Armour Bonus (${delta})`);
    } else if (delta > 0) {
      let remaining = delta;
      if (nonImperviousArmourMod < 0) {
        const reduceNonImp = Math.min(remaining, -nonImperviousArmourMod);
        nonImperviousArmourMod += reduceNonImp;
        remaining -= reduceNonImp;
      }
      if (remaining > 0 && imperviousArmourMod < 0) {
        const reduceImp = Math.min(remaining, -imperviousArmourMod);
        imperviousArmourMod += reduceImp;
        remaining -= reduceImp;
      }
      labels.push(`Campaign Armour Penalty (+${delta})`);
    }
  }

  return {
    nonImperviousArmourMod,
    imperviousArmourMod,
    totalArmourBeforeIgnore: nonImperviousArmourMod + imperviousArmourMod,
    labels,
  };
}

export function unitHasStandfastArmour(tokens: {
  ids: ReadonlySet<string>;
  names: ReadonlySet<string>;
}): boolean {
  return (
    tokens.ids.has("eq_machinearmour") ||
    tokens.ids.has("eq_highlandmachinearmour") ||
    tokens.ids.has("eq_ducalwingedarmour") ||
    tokens.ids.has("eq_tankpalanquin") ||
    tokens.names.has("machine armour") ||
    tokens.names.has("machine armor") ||
    tokens.names.has("ducal winged armour") ||
    tokens.names.has("ducal winged armor") ||
    tokens.names.has("tank palanquin")
  );
}

export function unitHasSaintsReliquary(
  profile: UnitProfile | undefined | null
): boolean {
  if (!profile) return false;
  return (profile.loadout?.equipment ?? []).some((e) => {
    const low = e.id.trim().toLowerCase();
    const nm = e.name.trim();
    return (
      low === "eq_saintsreliquary" ||
      low === "eq_saintlyrelic" ||
      /^saint'?s\s+reliquary$/i.test(nm) ||
      /^saintly\s+relic$/i.test(nm)
    );
  });
}

export function unitIgnoresOffHandPenalty(
  attackerKws: ReadonlySet<string>,
  attackerProfile: UnitProfile
): boolean {
  if (
    attackerKws.has("IGNORE OFF-HAND") ||
    attackerKws.has("IGNORE OFF-HAND WEAPON") ||
    attackerKws.has("IGNORES OFF-HAND") ||
    attackerKws.has("IGNORES OFF-HAND WEAPON")
  ) {
    return true;
  }
  for (const kwRef of attackerProfile.loadout?.keywords ?? []) {
    const idLow = kwRef.id.trim().toLowerCase();
    const nmUp = kwRef.name.trim().toUpperCase();
    if (
      idLow === "kw_ignoremodifieroff-hand_weapon" ||
      /^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(nmUp)
    ) {
      return true;
    }
  }
  for (const abRef of attackerProfile.loadout?.abilities ?? []) {
    if (/^IGNORES?\s+OFF-?HAND(\s+WEAPON)?$/.test(abRef.name.trim().toUpperCase())) {
      return true;
    }
  }
  return false;
}

