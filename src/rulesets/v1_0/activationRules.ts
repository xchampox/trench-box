import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitCoverHugContacts,
  detectDangerousTerrainAtPosition,
  isBaseInAreaTerrain,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
} from "../../engine/geometry";
import type {
  ActiveActivationState,
  DangerousTerrainEvent,
  ForcedMoveConfig,
  LoSStatus,
  MatchState,
  Point2D,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitSpatialOverlaySpec,
  UnitState,
} from "../../engine/types";
import {
  resolveCatalogModel,
  resolveCatalogUpgrade,
  resolveEquipmentDetails,
} from "./index";
import {
  COURT_SIN_FACTION_IDS,
  detectFactionDeadlySin,
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
  type CourtDeadlySin,
} from "./loadoutRules";
import {
  evaluatePassiveDashModifiers,
  findNearbyMusicalInstrumentCarrier,
  unitGrantsStrongKeyword,
  unitHasMusicalInstrumentPassive,
  unitHasSevereNerveDamage,
} from "./passiveModifiers";
import {
  evaluateCourtActivationStartTicks,
  evaluateCourtEndActivationTicks,
  evaluateCourtOtherSinsDashModifiers,
  evaluateCourtOtherSinsPostTotemicStartTicks,
  evaluateCourtOtherSinsPreTotemicStartTicks,
  evaluateJawedBascinetRegenerateAmount,
  findGluttonousRetreatBlocker,
  findNearbySeethingHeatSaint,
  findOpposingDisturbingPresenceWarlock,
  hasUnitTriggeredStartActivationThisTurn,
  unitEffectiveNegatesFire,
  unitHasBeaconOfCorruptionPassive,
  unitHasCrownOfHellfirePassive,
  unitHasGluttonyIndolentElite,
  unitHasHellfireSpit,
  unitHasLocustGait,
  unitHasPrideful,
  unitHasProudDefiance,
  unitHasShroudOfBalakPassive,
  unitHasTotemicPassive,
  warbandHasVetitiVoluptas,
  type CourtEndTickGroup,
} from "./factions/courtPassives";
import {
  canUnstoppableUnitIgnoreEngagement,
  evaluateBlackGrailActivationStartTicks,
  evaluateBlackGrailDashModifiers,
  findFriendlyButcherBayonetBearer,
  findOpposingMaddeningBuzzingBearer,
  unitHasFrighteningSpeed,
  unitHasPapillalHide,
} from "./factions/blackGrailPassives";
import {
  evaluateIronSultanateDashModifiers,
  evaluateIronSultanateSideMoraleModifiers,
  findOpposingBannerOfDesertWindBearer,
  getBannerOfDesertWindMovePenalty,
  getHomunculusAdditionalArmShootUsage,
  isMartialProwessGreatSword,
  isMartialProwessJezzail,
  resolveIronSultanateEffectiveMove,
  unitHasGures,
  unitHasHomunculusAdditionalArmMultiShoot,
  unitHasMartialProwess,
} from "./factions/ironSultanatePassives";
import {
  evaluateNewAntiochDashModifiers,
  evaluateNewAntiochSideMoraleModifiers,
  unitHasAlbaCelticMachineArmour,
  unitHasAssaultDrill,
  unitHasBattlefieldDemolition,
  unitHasNewAntiochShockCharge,
  unitHasRedBrigadeGuardDog,
  unitHasRedBrigadeNoRetreat,
  unitHasReiverLegacy,
} from "./factions/newAntiochPassives";
import {
  evaluateHereticDashModifiers,
  findOpposingDreadHarmonyBearer,
  findOpposingGoldenCalfAltarForMover,
  findOpposingUnholyHymnsBearer,
  isUnitCurrentlyHiddenOrFaded,
  unitHasSlowAndCreeping,
  unitIsTrenchGhostsNonMercenary,
} from "./factions/hereticLegionPassives";
import {
  evaluatePilgrimDashModifiers,
  evaluatePilgrimZealousDashConstraint,
  findOpposingWrathfulCherubFaceBearer,
  getBlessedMillstoneMoveDeltaInches,
  isUnitSufferingBlessedFlockGuidanceRisky,
  unitHasGrandAnchorite,
  unitHasMementoMori,
  unitHasSacredCodeNoRetreat,
} from "./factions/trenchPilgrimsPassives";
import {
  canElitistUnitIgnoreEngagement,
  findOpposingBarbedEmbraceWarlock,
  isGoeticWarlockInHereticWarband,
  isHereticWretchedDonor,
  isVengefulScriptureWeapon,
  isWitchburnerDashBlocked,
  unitHasDignifiedConduct,
  unitHasGoeticMagick,
  unitIsUnarmedAmmoMonk,
} from "./factions/mercenariesPassives";

/* ============================================================================
 * Token / Loadout / Faction Normalization Helpers
 * ========================================================================== */

function normalizeToken(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim();
}

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase();
}

export interface CollectedUnitTokens {
  ids: Set<string>;
  names: Set<string>;
  equipmentModifiers: Set<string>;
}

/**
 * Collects all normalized IDs, display names, catalog fallback traits, and equipment modifiers
 * carried by a `UnitProfile` (supporting both Trench Companion exports and custom sandbox tokens).
 */
export function collectUnitTraitTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  rosterFaction?: string
): CollectedUnitTokens {
  const ids = new Set<string>();
  const names = new Set<string>();
  const equipmentModifiers = new Set<string>();

  const pushRaw = (id?: string, name?: string) => {
    if (id) {
      const cleanId = normalizeId(id);
      if (cleanId) {
        ids.add(cleanId);
        if (cleanId.startsWith("gl_")) {
          ids.add(`kw_${cleanId.slice(3)}`);
        } else if (cleanId.startsWith("ij_")) {
          ids.add(`in_${cleanId.slice(3)}`);
        } else if (cleanId.startsWith("up_goetic_")) {
          const strippedSin = cleanId.replace(
            /^up_goetic_(?:(?:sloth|pride|lust|wrath|envy|gluttony|greed)_)?/,
            "up_"
          );
          ids.add(strippedSin);
          ids.add(cleanId.replace(/^up_goetic_/, "up_"));
        }
        names.add(normalizeToken(id));
      }
    }
    if (name) {
      const cleanName = normalizeToken(
        name.replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
      );
      if (cleanName) {
        names.add(cleanName);
      }
    }
  };

  if (profile.modelId) {
    pushRaw(profile.modelId, profile.unitTypeLabel ?? profile.unitType);
    const catModel = catalog
      ? resolveCatalogModel(catalog, profile.modelId)
      : undefined;
    if (catModel) {
      pushRaw(catModel.id, catModel.name);
      if (catModel.factionId) pushRaw(catModel.factionId);
      for (const kw of catModel.keywords ?? []) pushRaw(kw, kw);
      for (const aid of catModel.abilityIds ?? []) {
        if (
          PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) &&
          !isUnitUpgradePurchased(profile, aid, catalog)
        ) {
          continue;
        }
        pushRaw(aid, catalog?.abilities[aid]?.name);
      }
      for (const pid of catModel.innatePowers ?? []) {
        pushRaw(
          pid,
          catalog?.upgrades[pid]?.name ?? catalog?.abilities[pid]?.name
        );
      }
      for (const eid of catModel.innateEquipment ?? []) {
        const catEq = catalog?.equipment[eid];
        pushRaw(eid, catEq?.name);
        for (const mod of catEq?.modifiers ?? []) {
          equipmentModifiers.add(normalizeToken(mod));
        }
        for (const kw of catEq?.keywords ?? []) {
          equipmentModifiers.add(normalizeToken(kw));
        }
      }
    }
  }

  pushRaw(undefined, profile.name);
  pushRaw(undefined, profile.unitType);
  if (profile.unitTypeLabel) pushRaw(undefined, profile.unitTypeLabel);
  if (rosterFaction) pushRaw(rosterFaction, rosterFaction);

  for (const kw of profile.keywords) pushRaw(kw, kw);
  for (const eq of profile.equipment ?? []) pushRaw(eq, eq);
  for (const ab of profile.abilities ?? []) pushRaw(ab, ab);

  if (profile.loadout) {
    for (const eq of profile.loadout.equipment) {
      pushRaw(eq.id, eq.name);
      for (const aid of eq.abilityIds ?? []) {
        pushRaw(aid, catalog?.abilities[aid]?.name);
      }
      if (catalog) {
        const det = resolveEquipmentDetails(catalog, eq);
        for (const mod of det.modifiers) {
          equipmentModifiers.add(normalizeToken(mod));
        }
        const catEq =
          catalog.equipment[eq.id] ?? catalog.equipment[eq.id.toLowerCase()];
        for (const aid of catEq?.abilityIds ?? []) {
          pushRaw(aid, catalog.abilities[aid]?.name);
        }
      } else if (eq.type) {
        equipmentModifiers.add(normalizeToken(eq.type));
      }
    }
    for (const ab of profile.loadout.abilities) pushRaw(ab.id, ab.name);
    for (const up of profile.loadout.upgrades) pushRaw(up.id, up.name);
    for (const adv of profile.loadout.advancements) pushRaw(adv.id, adv.name);
    for (const inj of profile.loadout.injuries) pushRaw(inj.id, inj.name);
    for (const kw of profile.loadout.keywords) pushRaw(kw.id, kw.name);
  }

  return { ids, names, equipmentModifiers };
}

function hasAnyIdOrName(
  tokens: CollectedUnitTokens,
  targetIds: readonly string[],
  targetNames: readonly string[]
): boolean {
  for (const id of targetIds) {
    if (tokens.ids.has(id.toLowerCase())) return true;
  }
  for (const name of targetNames) {
    if (tokens.names.has(normalizeToken(name))) return true;
  }
  return false;
}

/* ============================================================================
 * Core Keyword, Equipment, Ability & Subfaction Predicates
 * ========================================================================== */

export function unitHasStrong(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitGrantsStrongKeyword(profile, catalog)) return true;
  const t = collectUnitTraitTokens(profile, catalog);
  if (t.equipmentModifiers.has("strong")) return true;
  return hasAnyIdOrName(
    t,
    [
      "kw_strong",
      "ab_strong",
      "ab_amalgamstrong",
      "kw_negate_kw_heavy",
      "up_tankpalanquin",
    ],
    ["strong", "negate heavy"]
  );
}

export function unitCarriesHeavyBattlekit(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  const hasAssaultDrill = unitHasAssaultDrill(null, catalog, profile);
  const hasReiverLegacy = unitHasReiverLegacy(null, catalog, profile);
  const hasBattlefieldDemo = unitHasBattlefieldDemolition(null, catalog, profile);
  const hasMartialProwess = unitHasMartialProwess(profile, catalog);
  if (
    (hasAssaultDrill || hasReiverLegacy || hasBattlefieldDemo || hasMartialProwess) &&
    catalog
  ) {
    // Shock Trooper Assault Drill / Alba Reiver Legacy: ignores HEAVY on up to 1 Melee Weapon.
    // Combat Engineer Battlefield Demolition: ignores HEAVY on up to 1 Satchel Charge.
    // Mamluk Faris / Sipahi Martial Prowess: Great Sword does not have HEAVY.
    let ignoredOneMelee = false;
    let ignoredOneSatchel = false;
    const eqList =
      profile.loadout?.equipment && profile.loadout.equipment.length > 0
        ? profile.loadout.equipment.map((ref) => ({ id: ref.id, name: ref.name }))
        : (profile.equipment ?? []).map((raw) => ({ id: raw, name: raw }));
    for (const ref of eqList) {
      const catEq =
        catalog.equipment[ref.id] ?? catalog.equipment[ref.id.toLowerCase()];
      const mods = [
        ...(catEq?.modifiers ?? []),
        ...(catEq?.keywords ?? []),
      ].map((m) => m.toUpperCase());
      const isHeavy = mods.some((m) => m === "HEAVY" || m.includes("HEAVY"));
      if (!isHeavy) continue;
      if (
        hasMartialProwess &&
        isMartialProwessGreatSword(catEq?.id ?? ref.id, catEq?.name ?? ref.name)
      ) {
        continue;
      }
      const isSatchel =
        (catEq?.id ?? ref.id).trim().toLowerCase() === "eq_satchelcharge";
      if (hasBattlefieldDemo && isSatchel && !ignoredOneSatchel) {
        ignoredOneSatchel = true;
        continue;
      }
      const isMelee =
        catEq?.rangeInches === "melee" ||
        (catEq?.category ?? "").toLowerCase().includes("melee");
      if ((hasAssaultDrill || hasReiverLegacy) && isMelee && !ignoredOneMelee) {
        ignoredOneMelee = true;
        continue;
      }
      return true;
    }
    return false;
  }
  if (t.equipmentModifiers.has("heavy")) return true;
  return hasAnyIdOrName(t, ["kw_heavy"], ["heavy"]);
}

export function unitHasShockCharge(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasNewAntiochShockCharge(profile, catalog);
}

export function unitHasUnholyTrinket(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!uState || uState.flags.includes("unholy_trinket_spent")) return false;
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["eq_unholytrinket"], ["unholy trinket"]);
}

export function unitHasChthonicVessel(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!uState || uState.flags.includes("chthonic_vessel_spent")) return false;
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["eq_chthonicvessel"], ["chthonic vessel"]);
}

export function unitHasTooProudToFall(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(
    t,
    ["up_goetic_pride_tooproudtofall"],
    ["too proud to fall"]
  );
}

export function unitHasShadowWalker(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["up_shadowwalker", "ab_shadowwalker"], ["shadow-walker", "shadow walker"]);
}

export function unitHasDisengage(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(
    t,
    ["sk_disengage", "ab_disengage"],
    ["disengage"]
  );
}

export function unitHasBarbedEmbrace(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (
    catalog &&
    resolveBaseArchetypeModelId(catalog, profile) === "md_goeticwarlock"
  ) {
    return true;
  }
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(
    t,
    [
      "md_goeticwarlock",
      "eq_reinforcedarmourandflayingironclaws",
      "ab_barbedembrace",
    ],
    ["goetic warlock", "barbed embrace", "flaying iron claws"]
  );
}

export function unitHasSlavemaster(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["up_slavemaster"], ["slavemaster"]);
}

export function unitHasEntropysArrow(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["up_entropysarrow"], ["entropy's arrow", "entropys arrow"]);
}

export function unitHasTortureInstrument(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["eq_tortureinstrument"], ["torture instrument"]);
}

export function unitHasRestrainingMuzzle(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["eq_restrainingmuzzle"], ["restraining muzzle"]);
}

/**
 * Returns true if `profile` is an unmuzzled Silk Bed of Sloth Yoke Fiend (`Slothful`):
 * max 2 ACTIONS per Activation, and +1 DICE to Melee & Ranged Attacks against Activated targets.
 */
export function unitHasSlothful(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (resolveBaseArchetypeModelId(catalog, profile) !== "md_yokefiend") {
    return false;
  }
  if (unitHasRestrainingMuzzle(profile, catalog)) {
    return false;
  }
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  if (effFid === COURT_SIN_FACTION_IDS.sloth) {
    return true;
  }
  const t = collectUnitTraitTokens(profile, catalog, effFid ?? undefined);
  return hasAnyIdOrName(t, ["ab_slothful"], ["slothful"]);
}

/**
 * Counts distinct ACTIONS taken so far in an active `ActivationState`
 * (Move/Charge/Retreat = 1, Dash = 1, Shoot = 1, Fight/Torture = 1, plus each Cast Spell).
 */
export function countActivationActionsTaken(
  act: NonNullable<MatchState["activeActivation"]>
): number {
  let count = 0;
  if (act.movementSlot !== null) count += 1;
  if (act.dashAttempted) count += 1;
  if (act.shootUsed) count += 1;
  if (act.fightUsed) count += 1;
  count += act.spellsCastIds.length;
  count += act.appliedTriggers.filter(
    (k) =>
      k.startsWith("special_action:") &&
      !(act.fightUsed && k === "special_action:torture")
  ).length;
  return count;
}

export function unitHasLeftHandPath(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["up_lefthandpath", "ab_lefthandpath"], ["left hand path", "left-hand path"]);
}

export function isWithinOpposingChoristerAura(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  return Boolean(findOpposingUnholyHymnsBearer(state, ruleset, unitId));
}

export function unitHasBulkyD3Charge(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  state?: MatchState | null
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  // Kingdom of Alba `Celtic Machine Armour` (NA p. 18): Machine Armour rolls D6" instead of D3"
  const hasTankPalanquin = hasAnyIdOrName(
    t,
    ["eq_tankpalanquin", "up_tankpalanquin", "ab_bulkytank"],
    ["tank palanquin"]
  );
  if (
    !hasTankPalanquin &&
    (unitHasAlbaCelticMachineArmour(state, catalog, profile) ||
      hasAnyIdOrName(
        t,
        ["eq_highlandmachinearmour", "up_highlandmachinearmour", "ab_celticbulk"],
        ["celtic machine armour", "celtic machine armor"]
      ))
  ) {
    return false;
  }
  return hasAnyIdOrName(
    t,
    [
      "eq_machinearmour",
      "up_machinearmour",
      "ab_bulky",
      "eq_tankpalanquin",
      "up_tankpalanquin",
      "ab_bulkytank",
    ],
    ["machine armour", "machine armor", "tank palanquin"]
  );
}

export function unitHasSlow(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  rosterFaction?: string
): boolean {
  const t = collectUnitTraitTokens(profile, catalog, rosterFaction);
  return hasAnyIdOrName(
    t,
    [
      "kw_slow",
      "ab_slow",
      "ab_scriptureguardian_slow",
      "rl_slow",
    ],
    ["slow"]
  );
}

export function unitIgnoresDifficultTerrain(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  rosterFaction?: string,
  state?: MatchState | null
): boolean {
  if (profile.fly || unitHasLocustGait(profile, catalog)) return true;
  if (catalog && unitIsTrenchGhostsNonMercenary(state, catalog, profile)) {
    return true;
  }
  const t = collectUnitTraitTokens(profile, catalog, rosterFaction);
  return hasAnyIdOrName(
    t,
    [
      "kw_negatedifficultterrain",
      "kw_negate_kw_difficultterrain",
      "ab_assaultbeast",
      "md_helltick",
    ],
    ["negate difficult terrain", "hell tick"]
  );
}

export function unitHasShroudOfBalak(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasShroudOfBalakPassive(profile, catalog);
}

export function unitHasTough(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (unitHasMementoMori(profile, catalog)) return false;
  const t = collectUnitTraitTokens(profile, catalog);
  if (
    hasAnyIdOrName(
      t,
      ["kw_golem", "up_goetic_bodyofgold", "up_goetic_greed_bodyofgold"],
      ["golem", "body of gold"]
    )
  ) {
    return false;
  }
  if (t.equipmentModifiers.has("tough")) return true;
  if (unitHasShroudOfBalak(profile, catalog)) return true;
  return hasAnyIdOrName(t, ["kw_tough", "ab_tough"], ["tough"]);
}

export function unitHasTroopFlag(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(
    t,
    ["eq_troopflag", "up_troopflag", "ab_troopflag"],
    ["troop flag"]
  );
}

export function unitIsWretched(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  if (
    hasAnyIdOrName(
      t,
      ["md_wretched", "md_wretched_court", "md_wretchedheretic"],
      ["wretched", "wretched of the court"]
    )
  ) {
    return true;
  }
  return [...t.names].some((n) => /\bwretched\b/.test(n));
}

export function unitIsPraetorOrSorcerer(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  if (
    hasAnyIdOrName(
      t,
      ["md_praetor", "md_sorcerer", "ab_superior"],
      ["praetor", "sorcerer", "superior"]
    )
  ) {
    return true;
  }
  return [...t.names].some((n) => /\b(?:praetor|sorcerer)\b/.test(n));
}

/**
 * Returns true if `profile` has any Goetic Powers or Goetic Spells (innate or purchased).
 * Used for High Cathedra of Pride's `Non Pavebo` Sin-pool restriction (excluding other
 * friendly models with Goetic Powers while keeping 0-Goetic DEMONIC units such as
 * Yoke Fiends, Pit Locusts, and Desecrated Saints eligible as Sin batteries).
 */
export function unitHasAnyGoeticPower(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (profile.modelId && catalog) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    if ((catModel?.innatePowers?.length ?? 0) > 0) {
      return true;
    }
  }

  const isGoeticToken = (id?: string, name?: string): boolean => {
    const cleanId = id ? normalizeId(id) : "";
    if (
      cleanId.startsWith("ab_demonicaura") ||
      cleanId === "ab_auraofsin" ||
      cleanId === "ab_totemic"
    ) {
      return false;
    }
    if (
      cleanId.startsWith("up_goetic_") ||
      cleanId.startsWith("go_") ||
      cleanId === "up_bloodmagic" ||
      cleanId === "ab_bloodmagic" ||
      cleanId === "ab_burninginferno" ||
      cleanId === "up_lefthandpath" ||
      cleanId === "ab_lefthandpath" ||
      cleanId === "up_oraclebeastcloak" ||
      cleanId === "ab_oraclebeastcloak" ||
      cleanId === "up_shadowwalker" ||
      cleanId === "ab_shadowwalker" ||
      cleanId === "up_entropysarrow" ||
      cleanId === "up_goeticportal" ||
      cleanId === "ab_goeticportal" ||
      cleanId === "ab_goeticgaze" ||
      cleanId === "ab_reaperofsouls" ||
      cleanId === "ab_goeticmagick"
    ) {
      return true;
    }
    if (cleanId && catalog) {
      const catEntry =
        catalog.upgrades[cleanId] ?? catalog.abilities[cleanId];
      if (catEntry) {
        if (
          catEntry.powerKind === "spell" ||
          (cleanId.startsWith("up_") && catEntry.powerKind === "ability")
        ) {
          return true;
        }
        if (
          /goetic\s*\(|cast\s+spell\s+action|goetic\s+(?:spell|power)/i.test(
            catEntry.rulesText ?? ""
          )
        ) {
          return true;
        }
      }
    }
    if (name) {
      const normName = normalizeToken(name);
      if (
        /\bgoetic\b/.test(normName) ||
        normName === "burning inferno" ||
        normName === "blood magic" ||
        normName === "left hand path" ||
        normName === "oracle beast cloak" ||
        normName === "shadow walker" ||
        normName === "entropys arrow" ||
        normName === "light of samael" ||
        normName === "proud defiance" ||
        normName === "too proud to fall"
      ) {
        return true;
      }
    }
    return false;
  };

  const t = collectUnitTraitTokens(profile, catalog);
  for (const id of t.ids) {
    if (isGoeticToken(id)) return true;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    if (isGoeticToken(up.id, up.name)) return true;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    if (isGoeticToken(ab.id, ab.name)) return true;
  }
  for (const abName of profile.abilities ?? []) {
    if (isGoeticToken(abName, abName)) return true;
  }
  return false;
}

export function unitHasMusicalInstrument(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasMusicalInstrumentPassive(profile, catalog);
}

export function unitHasBeaconOfCorruption(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasBeaconOfCorruptionPassive(profile, catalog);
}

export function unitHasTotemic(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasTotemicPassive(profile, catalog);
}

export function unitIsDemonic(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["kw_demonic"], ["demonic"]);
}

export function unitIsElite(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["kw_elite"], ["elite"]);
}

export function unitNegatesFire(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { negates: boolean; reason: string | null } {
  if (catalog) {
    return unitEffectiveNegatesFire(null, catalog, profile);
  }
  const t = collectUnitTraitTokens(profile, catalog);
  if (hasAnyIdOrName(t, ["kw_negate_kw_fire"], ["negate fire"])) {
    return { negates: true, reason: "NEGATE FIRE" };
  }
  if (unitIsDemonic(profile, catalog)) {
    return { negates: true, reason: "DEMONIC" };
  }
  return { negates: false, reason: null };
}

export function unitIsPossessed(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["in_possessed", "ij_possessed"], ["possessed"]);
}

export function unitHasChargeOfHatred(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(
    t,
    [
      "ab_chargeofhatred",
      "up_goetic_wrath_chargeofhatred",
      "up_goetic_chargeofhatred",
    ],
    ["charge of hatred"]
  );
}

export function unitHasCrownOfHellfire(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitHasCrownOfHellfirePassive(profile, catalog);
}

export function unitRegenerateInfo(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { amount: number; hasBlessedStigmata: boolean } {
  const t = collectUnitTraitTokens(profile, catalog);
  let maxAmount = 0;

  for (const id of t.ids) {
    const m = id.match(/^(?:kw|gl|ab)_regenerate(?:_(\d+))?$/);
    if (m) {
      maxAmount = Math.max(maxAmount, m[1] ? Number.parseInt(m[1], 10) : 1);
    }
    if (id === "up_alchemicalformulae_regenerativetissue") {
      maxAmount = Math.max(maxAmount, 1);
    }
  }

  for (const name of t.names) {
    const m = name.match(/^regenerate(?:\s+(\d+))?$/);
    if (m) {
      maxAmount = Math.max(maxAmount, m[1] ? Number.parseInt(m[1], 10) : 1);
    }
    if (name === "regenerative tissue") {
      maxAmount = Math.max(maxAmount, 1);
    }
  }

  const hasBlessedStigmata = hasAnyIdOrName(
    t,
    ["ab_blessedstigmata"],
    ["blessed stigmata"]
  );

  return { amount: maxAmount, hasBlessedStigmata };
}

export type { CourtDeadlySin };

export function detectSideDeadlySin(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): CourtDeadlySin | null {
  const roster = state.rosters[side];
  if (roster.faction) {
    const resolved = ruleset.catalog.factions[roster.faction.trim().toLowerCase()];
    if (resolved) {
      // Explicit Base Court (`fc_courtofthesevenheadedserpent`) has NO Deadly Sin!
      return detectFactionDeadlySin(resolved.id);
    }
  }

  const headerHay = `${roster.faction ?? ""} ${roster.name}`.toLowerCase();
  if (/silk\s*bed\s*of\s*sloth|\bsloth\b/.test(headerHay)) return "sloth";
  if (/\bpride\b/.test(headerHay)) return "pride";
  if (/\blust\b/.test(headerHay)) return "lust";
  if (/\bwrath\b/.test(headerHay)) return "wrath";
  if (/\benvy\b/.test(headerHay)) return "envy";
  if (/\bgluttony\b/.test(headerHay)) return "gluttony";
  if (/\bgreed\b/.test(headerHay)) return "greed";

  const sins: CourtDeadlySin[] = [
    "sloth",
    "pride",
    "lust",
    "wrath",
    "envy",
    "gluttony",
    "greed",
  ];

  for (const p of roster.profiles) {
    if (!state.units[p.id]) continue;
    const pSin = detectFactionDeadlySin(
      resolveUnitEffectiveFactionId(state, ruleset.catalog, p)
    );
    if (pSin) return pSin;

    const t = collectUnitTraitTokens(p, ruleset.catalog, roster.faction);
    for (const sin of sins) {
      if (
        t.ids.has(`md_desecratedsaint_${sin}`) ||
        t.ids.has(`ab_demonicaura_${sin}`) ||
        [...t.ids].some(
          (id) =>
            id.startsWith(`up_goetic_${sin}_`) ||
            (id.startsWith("fc_courtofthesevenheadedserpent_fv_") &&
              id.includes(sin))
        )
      ) {
        return sin;
      }
    }
    if (
      t.names.has("silk bed of sloth") ||
      t.names.has("the silk bed of sloth") ||
      t.names.has("taedium operandi") ||
      t.names.has("morphean mind")
    ) {
      return "sloth";
    }
    if (
      t.names.has("non pavebo") ||
      t.names.has("high cathedra of pride") ||
      t.names.has("the high cathedra of pride") ||
      t.names.has("proud standard")
    ) {
      return "pride";
    }
  }
  return null;
}

export function warbandHasCharmOfAcedia(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): boolean {
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const t = collectUnitTraitTokens(
      p,
      ruleset.catalog,
      state.rosters[side].faction
    );
    if (
      hasAnyIdOrName(
        t,
        [
          "go_charmofacedia",
          "up_goetic_sloth_charmofacedia",
          "up_goetic_charmofacedia",
        ],
        ["charm of acedia"]
      )
    ) {
      return true;
    }
  }
  return false;
}

export function getUnitTaediumSinGain(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): 1 | 2 {
  return unitIsElite(profile, catalog) ? 2 : 1;
}

export function unitCanUseTaediumOperandi(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;
  if (!unitIsDemonic(profile, ruleset.catalog)) return false;

  const effectiveFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    profile
  );
  // Mercenaries p. 5 & p. 13: MERCENARY models do NOT gain Sloth Taedium Operandi EXCEPT Goetic Warlock (Goetic Magick)
  const effectiveKws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    effectiveFid,
    profile
  );
  if (
    effectiveKws.has("MERCENARY") &&
    !unitHasGoeticMagick(profile, ruleset.catalog)
  ) {
    return false;
  }
  if (effectiveFid) {
    return effectiveFid === COURT_SIN_FACTION_IDS.sloth;
  }

  // Generic custom token without a catalog factionId: check explicit ability token
  const t = collectUnitTraitTokens(profile, ruleset.catalog);
  return hasAnyIdOrName(
    t,
    ["ab_taediumoperandi", "up_taediumoperandi", "rl_silkbedofsloth"],
    ["taedium operandi", "silk bed of sloth"]
  );
}

/**
 * High Cathedra of Pride — `Proud Standard`:
 * As long as a friendly model carrying a `Troop Flag` in a Pride warband is on the
 * battlefield and neither `Down` nor `Out of Action`, friendly Attacks achieve a
 * Critical Success on `11+` (`critTarget - 1`) instead of `12+`.
 */
export function sideHasActiveProudStandard(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  actorProfile?: UnitProfile
): boolean {
  const actorFid = actorProfile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, actorProfile)
    : null;
  if (actorProfile) {
    const actorKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      actorFid,
      actorProfile
    );
    if (actorKws.has("MERCENARY")) {
      return false;
    }
  }
  const isPride = actorFid
    ? actorFid === COURT_SIN_FACTION_IDS.pride
    : detectSideDeadlySin(state, ruleset, side) === "pride";
  if (!isPride) return false;

  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (u.flags.includes("down")) continue;
    if (unitHasTroopFlag(p, ruleset.catalog)) {
      return true;
    }
  }
  return false;
}

export function getSideCritThreshold(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  actorProfile?: UnitProfile,
  forAttack = true,
  isMeleeAttack = false
): number {
  const baseCrit = ruleset.dice.critTarget;
  if (!forAttack) return baseCrit;
  let threshold = sideHasActiveProudStandard(state, ruleset, side, actorProfile)
    ? Math.max(2, baseCrit - 1)
    : baseCrit;
  if (
    isMeleeAttack &&
    actorProfile &&
    findFriendlyButcherBayonetBearer(state, ruleset, actorProfile.id)
  ) {
    threshold = Math.min(threshold, 11);
  }
  return threshold;
}

/**
 * Trench Crusade v1.1 `Perversion of God's Laws` Contract (Pass 5B Ready):
 *
 * CRITICAL RAW RULE: When a friendly `DEMONIC` model in a Court warband would have one
 * or more `BLOOD MARKERS` placed next to it, the **OPPONENT / ATTACKER** (NEVER the
 * defending Court player!) may instead choose, per Blood Marker dealt, to remove
 * `1 SIN MARKER` from that `DEMONIC` model rather than placing that `BLOOD MARKER`.
 *
 * `Perversion of God's Laws` is strictly an opponent/attacker-chosen Sin-drain option
 * per Blood Marker dealt — NEVER a defender-chosen damage shield.
 */
export interface PerversionOfGodsLawsOption {
  readonly choiceOwner: "opponent";
  readonly defenderCanChoose: false;
  eligible: boolean;
  targetUnitId: string;
  incomingBloodMarkers: number;
  currentSinMarkers: number;
  maxSinRemovableByOpponent: number;
}

export function evaluatePerversionOfGodsLawsOption(
  state: MatchState,
  ruleset: RulesetConstants,
  targetUnitId: string,
  incomingBloodMarkers: number
): PerversionOfGodsLawsOption {
  const incoming = Math.max(0, Math.round(incomingBloodMarkers));
  const profile =
    state.rosters.south.profiles.find((p) => p.id === targetUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === targetUnitId);
  const u = state.units[targetUnitId];
  const currentSin = Math.max(0, Math.round(u?.markers.sin ?? 0));
  const effFid = profile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, profile)
    : null;
  const effKws = profile
    ? resolveEffectiveUnitKeywords(state, ruleset.catalog, effFid, profile)
    : null;
  const mercBlocked = Boolean(
    effKws?.has("MERCENARY") &&
      profile &&
      !unitHasGoeticMagick(profile, ruleset.catalog)
  );
  const isEligibleDemonic = Boolean(
    profile && u && !mercBlocked && unitIsDemonic(profile, ruleset.catalog)
  );
  const maxRemovable = isEligibleDemonic
    ? Math.min(incoming, currentSin)
    : 0;

  return {
    choiceOwner: "opponent",
    defenderCanChoose: false,
    eligible: maxRemovable > 0,
    targetUnitId,
    incomingBloodMarkers: incoming,
    currentSinMarkers: currentSin,
    maxSinRemovableByOpponent: maxRemovable,
  };
}

export function resolveOpponentPerversionChoice(input: {
  incomingBloodMarkers: number;
  currentSinMarkers: number;
  opponentChosenSinToRemove: number;
}): {
  readonly choiceOwner: "opponent";
  bloodMarkersToPlace: number;
  sinMarkersToRemove: number;
} {
  const incoming = Math.max(0, Math.round(input.incomingBloodMarkers));
  const currentSin = Math.max(0, Math.round(input.currentSinMarkers));
  const maxRemovable = Math.min(incoming, currentSin);
  const removed = Math.max(
    0,
    Math.min(maxRemovable, Math.round(input.opponentChosenSinToRemove))
  );
  return {
    choiceOwner: "opponent",
    bloodMarkersToPlace: incoming - removed,
    sinMarkersToRemove: removed,
  };
}

/* ============================================================================
 * Proximity, Musical Instrument, Engagement & Sin Battery Helpers
 * ========================================================================== */

export interface NearbyUnitDistance {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  gap2D: number;
  gap3D: number;
}

export function getEngagedOpposingUnits(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearbyUnitDistance[] {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return [];

  const meleeRange = ruleset.movement.meleeRangeInches;
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const out: NearbyUnitDistance[] = [];

  for (const opp of state.rosters[oppSide].profiles) {
    const oppState = state.units[opp.id];
    if (!oppState || isUnitNonBlocking(oppState, ruleset.statusFlags)) continue;
    const gap2D = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: oppState.x, y: oppState.y }, rot: oppState.rot, base: opp.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, u.z, oppState.z);
    if (gap3D <= meleeRange + 1e-4) {
      out.push({
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        side: opp.side,
        gap2D,
        gap3D,
      });
    }
  }
  return out.sort((a, b) => a.gap3D - b.gap3D);
}

/**
 * Returns all live (non-OoA) friendly non-`DEMONIC` units within 1" (3D base-to-base)
 * eligible to be targeted by `Torture ACTION` (`Torture Instrument`, v1.1 Court p. 9).
 */
export function getFriendlyTortureTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): NearbyUnitDistance[] {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return [];

  const meleeRange = ruleset.movement.meleeRangeInches;
  const out: NearbyUnitDistance[] = [];

  for (const friend of state.rosters[profile.side].profiles) {
    if (friend.id === unitId) continue;
    const fState = state.units[friend.id];
    if (!fState || isUnitNonBlocking(fState, ruleset.statusFlags)) continue;
    const fFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, friend);
    const fKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      fFid,
      friend
    );
    if (fKws.has("DEMONIC") || unitIsDemonic(friend, ruleset.catalog)) continue;

    const gap2D = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: fState.x, y: fState.y }, rot: fState.rot, base: friend.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, u.z, fState.z);
    if (gap3D <= meleeRange + 1e-4) {
      out.push({
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        side: friend.side,
        gap2D,
        gap3D,
      });
    }
  }
  return out.sort((a, b) => a.gap3D - b.gap3D);
}

export function findNearbyMusicalInstrument(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  maxRadiusInches = 4.0
): NearbyUnitDistance | null {
  const found = findNearbyMusicalInstrumentCarrier(
    state,
    ruleset,
    unitId,
    maxRadiusInches
  );
  if (!found) return null;
  return {
    unitId: found.unitId,
    code: found.code,
    name: found.name,
    side: found.side,
    gap2D: found.gapInches,
    gap3D: found.gapInches,
  };
}

export function computeDashRollModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { diceMod: number; badges: string[] } {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u) return { diceMod: 0, badges: [] };

  let diceMod = 0;
  const badges: string[] = [];

  const instrument = findNearbyMusicalInstrument(state, ruleset, unitId);
  if (instrument) {
    diceMod += 1;
    badges.push(`🎺 Musical Instrument ≤4" ([${instrument.code}]) +1D`);
  }

  const seethingSaint = findNearbySeethingHeatSaint(state, ruleset, unitId);
  if (seethingSaint) {
    diceMod += 1;
    badges.push(`🔥 Seething Heat ≤8" ([${seethingSaint.code}]) +1D`);
  }

  const t = collectUnitTraitTokens(
    profile,
    ruleset.catalog,
    state.rosters[profile.side].faction
  );
  if (
    hasAnyIdOrName(
      t,
      ["up_goetic_wrath_blindrage", "up_goetic_blindrage"],
      ["blind rage"]
    )
  ) {
    diceMod += 1;
    badges.push("🔥 Blind Rage +1D");
  }
  if (hasAnyIdOrName(t, ["ab_lopingdash"], ["loping dash"])) {
    diceMod += 1;
    badges.push("🐺 Loping Dash +1D");
  }
  if (hasAnyIdOrName(t, ["ab_agile"], ["agile"])) {
    diceMod += 1;
    badges.push("🐕 Agile +1D");
  }
  if (hasAnyIdOrName(t, ["ab_fourpaws"], ["four paws"])) {
    diceMod += 1;
    badges.push("🐾 Four Paws +1D");
  }
  // Goaded Forth: Wretched of the Court gets +1D to Dash if friendly Yoke Fiend within 8" & LoS
  if (hasAnyIdOrName(t, ["ab_goadedforth"], ["goaded forth"])) {
    for (const friend of state.rosters[profile.side].profiles) {
      if (friend.id === unitId) continue;
      const fu = state.units[friend.id];
      if (!fu || isUnitNonBlocking(fu, ruleset.statusFlags)) continue;
      if (
        resolveBaseArchetypeModelId(ruleset.catalog, friend) !== "md_yokefiend" &&
        (friend.modelId ?? "").toLowerCase() !== "md_yokefiend" &&
        !/yoke\s*fiend/i.test(friend.unitType)
      ) {
        continue;
      }
      const los = computeLoS25D({
        observerProfile: profile,
        observerState: u,
        targetProfile: friend,
        targetState: fu,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [profile.id, friend.id]
        ),
      });
      if (los.gap3D <= 8.0 + 1e-4 && los.status !== "BLOCKED") {
        diceMod += 1;
        badges.push(`⛓ Goaded Forth ([${friend.code}] ≤8") +1D`);
        break;
      }
    }
  }
  const hymnsMatch = findOpposingUnholyHymnsBearer(state, ruleset, unitId);
  if (hymnsMatch) {
    diceMod -= 1;
    badges.push(
      hymnsMatch.radiusInches > 8.0
        ? '🎵 Unholy Hymns (Mounting Madness ≤12") −1D'
        : '🎵 Unholy Hymns (Enemy Chorister ≤8") −1D'
    );
  }

  if (u.flags.includes("down") && !unitHasGures(profile, ruleset.catalog)) {
    diceMod -= 1;
    badges.push("⬇ Down −1D");
  }
  if (u.flags.includes("shell_shocked")) {
    diceMod -= 1;
    badges.push("💥 Shell-shocked −1D");
  }

  const passiveDash = evaluatePassiveDashModifiers(profile, ruleset.catalog);
  diceMod += passiveDash.diceMod;
  badges.push(...passiveDash.badges);

  const courtOtherDash = evaluateCourtOtherSinsDashModifiers(
    state,
    ruleset,
    unitId
  );
  diceMod += courtOtherDash.diceMod;
  badges.push(...courtOtherDash.badges);

  const blackGrailDash = evaluateBlackGrailDashModifiers(
    state,
    ruleset,
    unitId
  );
  diceMod += blackGrailDash.diceMod;
  badges.push(...blackGrailDash.badges);

  const sultanDash = evaluateIronSultanateDashModifiers(
    state,
    ruleset,
    unitId
  );
  diceMod += sultanDash.diceMod;
  badges.push(...sultanDash.badges);

  const naDash = evaluateNewAntiochDashModifiers(state, ruleset, unitId);
  diceMod += naDash.diceMod;
  badges.push(...naDash.badges);

  const hereticDash = evaluateHereticDashModifiers(state, ruleset, unitId);
  diceMod += hereticDash.diceMod;
  badges.push(...hereticDash.badges);

  const pilgrimDash = evaluatePilgrimDashModifiers(state, ruleset, unitId, {
    alreadyHasMusicalInstrument: Boolean(instrument),
  });
  diceMod += pilgrimDash.diceMod;
  badges.push(...pilgrimDash.badges);

  return { diceMod, badges };
}

export interface PilgrimZealousDashPreviewResult {
  applies: boolean;
  exemptReason: string | null;
  visibleEnemyIds: string[];
  closestVisibleEnemyId: string | null;
  closestVisibleEnemyCode: string | null;
  closestVisibleStartGapInches: number | null;
  candidateLegal?: boolean;
  candidateViolationReason?: string | null;
}

/**
 * Evaluates Rulebook p. 26 `PILGRIM` Zealous Dash (and exemptions: Base Castigator
 * `Path of Righteousness` <=6", Saint Methodius `Anchorite Cloister`, Saint of the Salt
 * `Listen Here, Children` <=3") using 2.5D LoS at Dash start, optionally validating a
 * candidate Dash destination `(x, y, z?)`.
 */
export function evaluatePilgrimZealousDashPreview(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  candidateEnd?: { x: number; y: number; z?: number }
): PilgrimZealousDashPreviewResult {
  const baseCheck = evaluatePilgrimZealousDashConstraint(state, ruleset, unitId);
  if (!baseCheck.applies) {
    return {
      applies: false,
      exemptReason: baseCheck.exemptReason,
      visibleEnemyIds: [],
      closestVisibleEnemyId: null,
      closestVisibleEnemyCode: null,
      closestVisibleStartGapInches: null,
      ...(candidateEnd ? { candidateLegal: true, candidateViolationReason: null } : {}),
    };
  }
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return {
      applies: false,
      exemptReason: null,
      visibleEnemyIds: [],
      closestVisibleEnemyId: null,
      closestVisibleEnemyCode: null,
      closestVisibleStartGapInches: null,
      ...(candidateEnd ? { candidateLegal: true, candidateViolationReason: null } : {}),
    };
  }

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [unitId]
  );
  const visibleEnemies: Array<{
    profile: UnitProfile;
    state: UnitState;
    startGap: number;
  }> = [];

  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const los = computeLoS25D({
      observerProfile: profile,
      observerState: u,
      targetProfile: ep,
      targetState: eu,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      unitOccluders,
    });
    if (los.status !== "BLOCKED") {
      visibleEnemies.push({ profile: ep, state: eu, startGap: los.gap3D });
    }
  }

  if (visibleEnemies.length === 0) {
    return {
      applies: false,
      exemptReason: "No enemy visible at Dash start",
      visibleEnemyIds: [],
      closestVisibleEnemyId: null,
      closestVisibleEnemyCode: null,
      closestVisibleStartGapInches: null,
      ...(candidateEnd ? { candidateLegal: true, candidateViolationReason: null } : {}),
    };
  }

  visibleEnemies.sort((a, b) => a.startGap - b.startGap);
  const closest = visibleEnemies[0];

  let candidateLegal: boolean | undefined;
  let candidateViolationReason: string | null | undefined;
  if (candidateEnd) {
    const candZ = typeof candidateEnd.z === "number" ? candidateEnd.z : u.z;
    // Must not finish within <= 1" of any enemy
    let enteredEngagement = false;
    for (const ep of state.rosters[oppSide].profiles) {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const g2 = measureBaseEdgeGap2D(
        { center: { x: candidateEnd.x, y: candidateEnd.y }, rot: u.rot, base: profile.base },
        { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
      ).gap2D;
      const g3 = measureBaseEdgeGap3D(g2, candZ, eu.z);
      if (g3 <= ruleset.movement.meleeRangeInches - 1e-4) {
        enteredEngagement = true;
        break;
      }
    }

    if (enteredEngagement) {
      candidateLegal = false;
      candidateViolationReason =
        'PILGRIM Zealous Dash cannot finish within 1" of an enemy model.';
    } else {
      // Must finish strictly closer (or at least no further when already at 1" boundary) toward >= 1 start-of-Dash visible enemy
      const movedCloserToAnyVisible = visibleEnemies.some((ve) => {
        const g2 = measureBaseEdgeGap2D(
          { center: { x: candidateEnd.x, y: candidateEnd.y }, rot: u.rot, base: profile.base },
          { center: { x: ve.state.x, y: ve.state.y }, rot: ve.state.rot, base: ve.profile.base }
        ).gap2D;
        const endGap = measureBaseEdgeGap3D(g2, candZ, ve.state.z);
        return endGap <= ve.startGap + 0.05 && (endGap < ve.startGap - 0.05 || ve.startGap <= 1.15);
      });
      candidateLegal = movedCloserToAnyVisible;
      candidateViolationReason = movedCloserToAnyVisible
        ? null
        : `PILGRIM Zealous Dash: non-ELITE PILGRIM must Dash toward a start-of-Dash visible enemy (e.g. [${closest.profile.code}]).`;
    }
  }

  return {
    applies: true,
    exemptReason: null,
    visibleEnemyIds: visibleEnemies.map((v) => v.profile.id),
    closestVisibleEnemyId: closest.profile.id,
    closestVisibleEnemyCode: closest.profile.code,
    closestVisibleStartGapInches: roundCoord(closest.startGap),
    ...(candidateEnd ? { candidateLegal, candidateViolationReason } : {}),
  };
}

export interface SinBatteryCandidate {
  unitId: string;
  code: string;
  name: string;
  sinCount: number;
  isSelf: boolean;
  /** Marker pool paid by this donor (`"sin"` for Court; `"blood"` for Heretic Goetic Warlock). */
  markerId?: "sin" | "blood";
}

export interface SinDonorCandidate extends SinBatteryCandidate {
  nearestEnemyDist: number;
  hasGoeticPowers: boolean;
}

export interface SinDeductionEntry {
  unitId: string;
  amount: number;
  markerId?: "sin" | "blood";
}

export function getEligibleSinBatteries(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId?: string
): SinBatteryCandidate[] {
  const casterProfile = casterId
    ? state.rosters.south.profiles.find((p) => p.id === casterId) ??
      state.rosters.north.profiles.find((p) => p.id === casterId)
    : undefined;
  const casterFid = casterProfile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, casterProfile)
    : null;

  // Goetic Warlock `Goetic Magick` in HERETIC warbands (Mercenaries p. 13):
  // Pays Goetic Spell costs using BLOOD MARKERS on enemy models or friendly Wretched models.
  if (
    casterProfile &&
    isGoeticWarlockInHereticWarband(state, ruleset.catalog, casterProfile)
  ) {
    const oppSide: Side = side === "south" ? "north" : "south";
    const hereticOut: SinBatteryCandidate[] = [];
    for (const ep of state.rosters[oppSide].profiles) {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const blood = eu.markers.blood ?? 0;
      if (blood <= 0) continue;
      hereticOut.push({
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        sinCount: blood,
        isSelf: false,
        markerId: "blood",
      });
    }
    for (const fp of state.rosters[side].profiles) {
      const fu = state.units[fp.id];
      if (!fu || isUnitNonBlocking(fu, ruleset.statusFlags)) continue;
      if (!isHereticWretchedDonor(ruleset.catalog, fp)) continue;
      const blood = fu.markers.blood ?? 0;
      if (blood <= 0) continue;
      hereticOut.push({
        unitId: fp.id,
        code: fp.code,
        name: fp.name,
        sinCount: blood,
        isSelf: false,
        markerId: "blood",
      });
    }
    return hereticOut.sort(
      (a, b) => b.sinCount - a.sinCount || a.unitId.localeCompare(b.unitId)
    );
  }
  const deadlySin = casterFid
    ? detectFactionDeadlySin(casterFid)
    : detectSideDeadlySin(state, ruleset, side);
  const isLust =
    deadlySin === "lust" ||
    warbandHasVetitiVoluptas(state, ruleset.catalog, side, casterProfile);
  const isPride = deadlySin === "pride";
  const out: SinBatteryCandidate[] = [];

  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const sinCount = u.markers.sin ?? 0;
    if (sinCount <= 0) continue;

    // High Cathedra of Pride (`Non Pavebo`): when casting a spell, cannot spend Sin Markers
    // from OTHER friendly models that have any Goetic Powers (own Sin + 0-Goetic DEMONIC models remain valid).
    if (
      isPride &&
      casterId &&
      p.id !== casterId &&
      unitHasAnyGoeticPower(p, ruleset.catalog)
    ) {
      continue;
    }

    const eligible =
      p.id === casterId || isLust || unitIsDemonic(p, ruleset.catalog);
    if (eligible) {
      out.push({
        unitId: p.id,
        code: p.code,
        name: p.name,
        sinCount,
        isSelf: p.id === casterId,
      });
    }
  }

  return out.sort(
    (a, b) => Number(b.isSelf) - Number(a.isSelf) || b.sinCount - a.sinCount
  );
}

/**
 * Centralized v1.1 Court Sin donor resolver (Court Compendium p. 6 & p. 17):
 * - Any live deployed friendly `DEMONIC` model with `sin > 0` anywhere on the battlefield (no LoS required)
 * - Enforces High Cathedra of Pride's `Non Pavebo` restriction (caster cannot spend Sin from OTHER
 *   friendly models with Goetic Powers, while keeping own Sin + non-Goetic `DEMONIC` units eligible)
 * - Supports Lust's `Vetiti Voluptas` (non-`DEMONIC` friendly Sin) when the warband/caster is Lust
 * - Ordered **frontline-first** (closest to nearest live enemy first, preventing opponent Perversion stripping)
 */
export function getEligibleSinDonors(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId?: string
): SinDonorCandidate[] {
  const base = getEligibleSinBatteries(state, ruleset, side, casterId);
  const oppSide: Side = side === "south" ? "north" : "south";
  const liveEnemies: { x: number; y: number; z: number }[] = [];
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    liveEnemies.push({ x: eu.x, y: eu.y, z: eu.z });
  }

  const out: SinDonorCandidate[] = base.map((b) => {
    const u = state.units[b.unitId];
    const p = state.rosters[side].profiles.find((pr) => pr.id === b.unitId);
    let bestDist = 999;
    if (u && liveEnemies.length > 0) {
      for (const e of liveEnemies) {
        const d = Math.hypot(u.x - e.x, u.y - e.y, u.z - e.z);
        if (d < bestDist) bestDist = d;
      }
    }
    return {
      ...b,
      nearestEnemyDist: roundCoord(bestDist),
      hasGoeticPowers: p ? unitHasAnyGoeticPower(p, ruleset.catalog) : false,
    };
  });

  return out.sort(
    (a, b) =>
      a.nearestEnemyDist - b.nearestEnemyDist ||
      b.sinCount - a.sinCount ||
      Number(b.isSelf) - Number(a.isSelf) ||
      a.unitId.localeCompare(b.unitId)
  );
}

/**
 * Smart frontline-first Sin deduction planner shared by Human UI (Spell / Combat / Reaction chips),
 * rules execution, and Tactical AI.
 */
export function planFrontlineFirstSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  sinNeeded: number
): {
  totalAvailable: number;
  canAfford: boolean;
  donors: SinDonorCandidate[];
  deductions: SinDeductionEntry[];
} {
  const donors = getEligibleSinDonors(state, ruleset, side, casterId);
  const totalAvailable = donors.reduce((acc, d) => acc + d.sinCount, 0);
  const needed = Math.max(0, Math.round(sinNeeded));
  if (needed <= 0) {
    return { totalAvailable, canAfford: true, donors, deductions: [] };
  }
  if (totalAvailable < needed) {
    return { totalAvailable, canAfford: false, donors, deductions: [] };
  }
  let rem = needed;
  const deductions: SinDeductionEntry[] = [];
  for (const d of donors) {
    if (rem <= 0) break;
    const take = Math.min(rem, d.sinCount);
    if (take > 0) {
      deductions.push({
        unitId: d.unitId,
        amount: take,
        ...(d.markerId ? { markerId: d.markerId } : {}),
      });
      rem -= take;
    }
  }
  return { totalAvailable, canAfford: rem === 0, donors, deductions };
}

/**
 * Reconciles a `unitId -> spend` Sin allocation map against live eligible donors and a target spell cost,
 * clamping per-donor spends and topping up / trimming via frontline-first priority so total === `min(targetCost, pool)`.
 */
export function reconcileSinDonorAllocation(
  donors: readonly SinDonorCandidate[],
  targetCost: number,
  current?: Readonly<Record<string, number>>
): Record<string, number> {
  const alloc: Record<string, number> = {};
  const needed = Math.max(0, Math.round(targetCost));
  const totalPool = donors.reduce((s, d) => s + Math.max(0, d.sinCount), 0);
  const goal = Math.min(needed, totalPool);

  let sum = 0;
  for (const d of donors) {
    const raw = Math.max(0, Math.round(current?.[d.unitId] ?? 0));
    const clamped = Math.min(d.sinCount, raw);
    alloc[d.unitId] = clamped;
    sum += clamped;
  }

  // Top up missing Sin in frontline-first order
  if (sum < goal) {
    for (const d of donors) {
      if (sum >= goal) break;
      const room = d.sinCount - (alloc[d.unitId] ?? 0);
      if (room <= 0) continue;
      const add = Math.min(room, goal - sum);
      alloc[d.unitId] = (alloc[d.unitId] ?? 0) + add;
      sum += add;
    }
  }

  // Trim excess Sin from backline-first order (preserving frontline drains)
  if (sum > goal) {
    for (let i = donors.length - 1; i >= 0 && sum > goal; i--) {
      const d = donors[i];
      const cur = alloc[d.unitId] ?? 0;
      if (cur <= 0) continue;
      const drop = Math.min(cur, sum - goal);
      alloc[d.unitId] = cur - drop;
      sum -= drop;
    }
  }

  return alloc;
}

/**
 * Shifts 1 Sin of payment onto or off `clickedUnitId` while keeping the total allocation
 * equal to `targetCost` (when `pool >= targetCost`).
 */
export function shiftSinDonorSpend(
  donors: readonly SinDonorCandidate[],
  targetCost: number,
  current: Readonly<Record<string, number>>,
  clickedUnitId: string,
  delta?: 1 | -1
): Record<string, number> {
  const next = reconcileSinDonorAllocation(donors, targetCost, current);
  const target = donors.find((d) => d.unitId === clickedUnitId);
  if (!target || targetCost <= 0) return next;

  const curVal = next[clickedUnitId] ?? 0;
  const maxOnTarget = Math.min(target.sinCount, Math.round(targetCost));

  let dir: 1 | -1;
  if (delta === 1 || delta === -1) {
    dir = delta;
  } else {
    // Clicking the chip itself: shift +1 onto this donor if possible, else shift -1 off it to another donor
    dir = curVal < maxOnTarget ? 1 : -1;
  }

  if (dir === 1) {
    if (curVal >= maxOnTarget) return next;
    // Find another donor currently paying > 0 (prefer backline-most donor first)
    let sourceDonor: SinDonorCandidate | null = null;
    for (let i = donors.length - 1; i >= 0; i--) {
      const d = donors[i];
      if (d.unitId === clickedUnitId) continue;
      if ((next[d.unitId] ?? 0) > 0) {
        sourceDonor = d;
        break;
      }
    }
    if (!sourceDonor) return next;
    next[clickedUnitId] = curVal + 1;
    next[sourceDonor.unitId] = (next[sourceDonor.unitId] ?? 0) - 1;
    return next;
  }

  // dir === -1: remove 1 from clickedUnitId and move it to the highest-priority other donor with spare capacity
  if (curVal <= 0) return next;
  let sinkDonor: SinDonorCandidate | null = null;
  for (let i = 0; i < donors.length; i++) {
    const d = donors[i];
    if (d.unitId === clickedUnitId) continue;
    if ((next[d.unitId] ?? 0) < d.sinCount) {
      sinkDonor = d;
      break;
    }
  }
  if (!sinkDonor) return next;
  next[clickedUnitId] = curVal - 1;
  next[sinkDonor.unitId] = (next[sinkDonor.unitId] ?? 0) + 1;
  return next;
}

export function sinAllocationMapToDeductions(
  donors: readonly SinDonorCandidate[],
  alloc: Readonly<Record<string, number>>
): SinDeductionEntry[] {
  const out: SinDeductionEntry[] = [];
  for (const d of donors) {
    const amt = Math.max(0, Math.min(d.sinCount, Math.round(alloc[d.unitId] ?? 0)));
    if (amt > 0) {
      out.push({
        unitId: d.unitId,
        amount: amt,
        ...(d.markerId ? { markerId: d.markerId } : {}),
      });
    }
  }
  return out;
}

export function validateSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  requiredCost: number,
  deductions: readonly SinDeductionEntry[]
): { ok: boolean; reason?: string; deductions: SinDeductionEntry[] } {
  const needed = Math.max(0, Math.round(requiredCost));
  if (needed <= 0) return { ok: true, deductions: [] };

  const donors = getEligibleSinDonors(state, ruleset, side, casterId);
  const byId = new Map(donors.map((d) => [d.unitId, d]));
  const totalsByUnit = new Map<string, number>();

  for (const entry of deductions) {
    const amt = Math.round(entry.amount);
    if (amt <= 0) continue;
    const donor = byId.get(entry.unitId);
    if (!donor) {
      return {
        ok: false,
        reason: `Unit "${entry.unitId}" is not an eligible Sin donor for this caster (check DEMONIC / Pride Non Pavebo restriction).`,
        deductions: [],
      };
    }
    const nextAmt = (totalsByUnit.get(entry.unitId) ?? 0) + amt;
    if (nextAmt > donor.sinCount) {
      return {
        ok: false,
        reason: `[${donor.code}] only has ${donor.sinCount} Sin (requested ${nextAmt}).`,
        deductions: [],
      };
    }
    totalsByUnit.set(entry.unitId, nextAmt);
  }

  let total = 0;
  const clean: SinDeductionEntry[] = [];
  for (const [unitId, amount] of totalsByUnit.entries()) {
    total += amount;
    const donor = byId.get(unitId);
    clean.push({
      unitId,
      amount,
      ...(donor?.markerId ? { markerId: donor.markerId } : {}),
    });
  }
  if (total < needed) {
    return {
      ok: false,
      reason: `Selected Sin donors provide ${total} Sin, but ${needed} Sin is required.`,
      deductions: [],
    };
  }
  return { ok: true, deductions: clean };
}

/* ============================================================================
 * Charge Bonus, Movement Allowance & Stand-Up Halving Math
 * ========================================================================== */

export type ChargeBonusKind = "flat_max" | "heavy_zero" | "d3" | "d6";

export interface ChargeBonusSpec {
  kind: ChargeBonusKind;
  dieSides: 0 | 3 | 6;
  maxBonusInches: number;
  label: string;
}

/**
 * Resolves a unit's Charge Bonus mechanic:
 *  1. `Charge of Hatred`: flat `maxChargeInches` (`12"`), no roll needed.
 *  2. Non-`STRONG` carrying `HEAVY` battlekit: `+0"` bonus (`baseMove` only).
 *  3. `Machine Armour` / `Tank Palanquin` (`Bulky`): `+D3"` bonus (`1..3"`).
 *  4. Standard unit: `+D6"` bonus (`1..6"`).
 */
export function resolveUnitChargeBonusSpec(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  ruleset: RulesetConstants,
  state?: MatchState | null
): ChargeBonusSpec {
  const maxCharge = ruleset.movement.maxChargeInches;

  if (unitHasChargeOfHatred(profile, catalog)) {
    return {
      kind: "flat_max",
      dieSides: 0,
      maxBonusInches: Math.max(0, maxCharge - profile.move),
      label: `Charge of Hatred (Flat ${maxCharge}")`,
    };
  }

  if (
    !unitHasStrong(profile, catalog) &&
    unitCarriesHeavyBattlekit(profile, catalog)
  ) {
    return {
      kind: "heavy_zero",
      dieSides: 0,
      maxBonusInches: 0,
      label: 'HEAVY Battlekit (+0" Charge Bonus)',
    };
  }

  if (unitHasBulkyD3Charge(profile, catalog, state)) {
    return {
      kind: "d3",
      dieSides: 3,
      maxBonusInches: 3,
      label: 'Bulky Armour (+D3" Charge Bonus)',
    };
  }

  if (catalog && unitHasGluttonyIndolentElite(state ?? null, catalog, profile)) {
    return {
      kind: "d3",
      dieSides: 3,
      maxBonusInches: 3,
      label: 'Indolent Elites (+D3" Charge Bonus)',
    };
  }

  return {
    kind: "d6",
    dieSides: 6,
    maxBonusInches: 6,
    label: 'Standard Charge (+D6" Bonus)',
  };
}

export function unitStandsUpWithoutPenalty(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const t = collectUnitTraitTokens(profile, catalog);
  return (
    hasAnyIdOrName(
      t,
      ["ab_relentless", "sk_nimble"],
      ["relentless", "nimble"]
    ) ||
    unitHasFrighteningSpeed(profile, catalog) ||
    unitHasDignifiedConduct(profile, catalog)
  );
}

export function computeStandardMoveAllowance(
  profile: UnitProfile,
  stoodUpFromDown: boolean,
  isDownOrStayingDown = false,
  catalog?: RulesetCatalog,
  state?: MatchState | null,
  ruleset?: RulesetConstants
): number {
  if (isDownOrStayingDown) return 0;
  const millstoneDelta = getBlessedMillstoneMoveDeltaInches(
    profile,
    state?.units?.[profile.id],
    catalog
  );
  const effMove = Math.max(
    0,
    resolveIronSultanateEffectiveMove(profile, catalog) +
      millstoneDelta -
      getBannerOfDesertWindMovePenalty(state, ruleset, profile.id)
  );
  const halved =
    stoodUpFromDown && !unitStandsUpWithoutPenalty(profile, catalog);
  return roundCoord(effMove * (halved ? 0.5 : 1.0));
}

export function computeDashMoveAllowance(
  profile: UnitProfile,
  ruleset: RulesetConstants,
  stoodUpFromDown: boolean,
  rosterFaction?: string,
  isDownOrStayingDown = false,
  state?: MatchState | null
): number {
  if (isDownOrStayingDown) return 0;
  const bannerPenalty = getBannerOfDesertWindMovePenalty(state, ruleset, profile.id);
  const millstoneDelta = getBlessedMillstoneMoveDeltaInches(
    profile,
    state?.units?.[profile.id],
    ruleset.catalog
  );
  const hasSlowCreeping = unitHasSlowAndCreeping(
    state,
    ruleset.catalog,
    profile,
    rosterFaction
  );
  const rawDashMove = hasSlowCreeping
    ? 3.0
    : unitHasSlow(profile, ruleset.catalog, rosterFaction)
    ? ruleset.movement.slowDashMoveInches
    : resolveIronSultanateEffectiveMove(profile, ruleset.catalog) + millstoneDelta;
  const baseDash = Math.max(0, rawDashMove - bannerPenalty);
  const halved =
    stoodUpFromDown && !unitStandsUpWithoutPenalty(profile, ruleset.catalog);
  return roundCoord(baseDash * (halved ? 0.5 : 1.0));
}

export function computeChargeMoveAllowance(
  profile: UnitProfile,
  ruleset: RulesetConstants,
  stoodUpFromDown: boolean,
  bonusRollD6OrD3: number | null,
  isDownOrStayingDown = false,
  state?: MatchState | null
): number {
  if (isDownOrStayingDown) return 0;
  const spec = resolveUnitChargeBonusSpec(
    profile,
    ruleset.catalog,
    ruleset,
    state
  );
  const maxCharge = ruleset.movement.maxChargeInches;

  const millstoneDelta = getBlessedMillstoneMoveDeltaInches(
    profile,
    state?.units?.[profile.id],
    ruleset.catalog
  );
  const effMove = Math.max(
    0,
    resolveIronSultanateEffectiveMove(profile, ruleset.catalog) +
      millstoneDelta -
      getBannerOfDesertWindMovePenalty(state, ruleset, profile.id)
  );
  let rawTotal: number;
  if (spec.kind === "flat_max") {
    rawTotal = maxCharge;
  } else if (spec.kind === "heavy_zero") {
    rawTotal = Math.min(maxCharge, effMove);
  } else {
    const bonus = Math.max(
      1,
      Math.min(spec.dieSides, Math.round(bonusRollD6OrD3 ?? 1))
    );
    rawTotal = Math.min(maxCharge, effMove + bonus);
  }

  const halved =
    stoodUpFromDown && !unitStandsUpWithoutPenalty(profile, ruleset.catalog);
  return roundCoord(rawTotal * (halved ? 0.5 : 1.0));
}

export function computeUnitMaxThreatReachInches(
  profile: UnitProfile,
  uState: UnitState,
  ruleset: RulesetConstants,
  state?: MatchState | null
): number {
  if (isUnitNonBlocking(uState, ruleset.statusFlags)) return 0;
  const spec = resolveUnitChargeBonusSpec(
    profile,
    ruleset.catalog,
    ruleset,
    state
  );
  const maxCharge = ruleset.movement.maxChargeInches;

  const effMove = computeStandardMoveAllowance(
    profile,
    false,
    false,
    ruleset.catalog,
    state,
    ruleset
  );
  let maxRawCharge: number;
  if (spec.kind === "flat_max") {
    maxRawCharge = maxCharge;
  } else if (spec.kind === "heavy_zero") {
    maxRawCharge = Math.min(maxCharge, effMove);
  } else {
    maxRawCharge = Math.min(maxCharge, effMove + spec.maxBonusInches);
  }

  const isCurrentlyDown =
    uState.flags.includes("down") &&
    !unitStandsUpWithoutPenalty(profile, ruleset.catalog);
  const effectiveCharge = isCurrentlyDown ? maxRawCharge * 0.5 : maxRawCharge;
  return roundCoord(effectiveCharge + ruleset.movement.meleeRangeInches);
}

/* ============================================================================
 * Charge Target Candidate & Interposing 1" Screen Lane Evaluator
 * ========================================================================== */

export interface ChargeTargetCandidate {
  targetId: string;
  code: string;
  name: string;
  gap2D: number;
  gap3D: number;
  losStatus: LoSStatus;
  within12Inches: boolean;
  isVisible: boolean;
  interposingScreens: { unitId: string; code: string; name: string; minGap3D: number }[];
}

export function evaluateChargeTargetCandidates(
  state: MatchState,
  ruleset: RulesetConstants,
  chargerId: string
): ChargeTargetCandidate[] {
  const charger =
    state.rosters.south.profiles.find((p) => p.id === chargerId) ??
    state.rosters.north.profiles.find((p) => p.id === chargerId);
  const cState = state.units[chargerId];
  if (!charger || !cState) return [];

  const oppSide: Side = charger.side === "south" ? "north" : "south";
  const maxCharge = ruleset.movement.maxChargeInches;
  const meleeRange = ruleset.movement.meleeRangeInches;

  const activeEnemies = state.rosters[oppSide].profiles
    .map((p) => ({ profile: p, state: state.units[p.id] }))
    .filter(
      (x): x is { profile: UnitProfile; state: UnitState } =>
        Boolean(x.state) && !isUnitNonBlocking(x.state, ruleset.statusFlags)
    );

  const out: ChargeTargetCandidate[] = [];

  const chargeLoSOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [charger.id]
  );

  for (const enemy of activeEnemies) {
    // Hidden Death Commando / Faded Abyssal Commando cannot be chosen as Charge target
    if (isUnitCurrentlyHiddenOrFaded(state, ruleset, enemy.profile, enemy.state)) {
      continue;
    }
    const los = computeLoS25D({
      observerProfile: charger,
      observerState: cState,
      targetProfile: enemy.profile,
      targetState: enemy.state,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      unitOccluders: chargeLoSOccluders,
    });

    const isVisible =
      los.status !== "BLOCKED" ||
      unitHasPapillalHide(charger, ruleset.catalog) ||
      unitHasRedBrigadeGuardDog(charger, ruleset.catalog);
    const within12Inches = los.gap3D <= maxCharge + 1e-4;

    // Sample direct charge lane from charger center toward target center to detect interposing <1" enemy screens
    const screens: {
      unitId: string;
      code: string;
      name: string;
      minGap3D: number;
    }[] = [];

    const samples = 28;
    const screenMinGap = new Map<string, number>();

    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const candPos: Point2D = {
        x: cState.x + (enemy.state.x - cState.x) * t,
        y: cState.y + (enemy.state.y - cState.y) * t,
      };
      const candZ = cState.z + (enemy.state.z - cState.z) * t;

      const distToTarget2D = measureBaseEdgeGap2D(
        { center: candPos, rot: cState.rot, base: charger.base },
        {
          center: { x: enemy.state.x, y: enemy.state.y },
          rot: enemy.state.rot,
          base: enemy.profile.base,
        },
        48
      ).gap2D;
      const distToTarget3D = measureBaseEdgeGap3D(
        distToTarget2D,
        candZ,
        enemy.state.z
      );

      // Check other enemies before we enter melee reach of the chosen target
      if (distToTarget3D > meleeRange * 0.5) {
        for (const other of activeEnemies) {
          if (other.profile.id === enemy.profile.id) continue;
          const g2 = measureBaseEdgeGap2D(
            { center: candPos, rot: cState.rot, base: charger.base },
            {
              center: { x: other.state.x, y: other.state.y },
              rot: other.state.rot,
              base: other.profile.base,
            },
            48
          ).gap2D;
          const g3 = measureBaseEdgeGap3D(g2, candZ, other.state.z);
          if (g3 <= meleeRange - 1e-3 && g3 < distToTarget3D - 0.05) {
            const prev = screenMinGap.get(other.profile.id);
            if (prev === undefined || g3 < prev) {
              screenMinGap.set(other.profile.id, g3);
            }
          }
        }
      }

      if (distToTarget3D <= 0.05) break;
    }

    for (const [screenId, minGap3D] of screenMinGap.entries()) {
      const sp = activeEnemies.find((e) => e.profile.id === screenId);
      if (sp) {
        screens.push({
          unitId: screenId,
          code: sp.profile.code,
          name: sp.profile.name,
          minGap3D: roundCoord(minGap3D),
        });
      }
    }

    out.push({
      targetId: enemy.profile.id,
      code: enemy.profile.code,
      name: enemy.profile.name,
      gap2D: los.horizGap,
      gap3D: los.gap3D,
      losStatus: los.status,
      within12Inches,
      isVisible,
      interposingScreens: screens,
    });
  }

  return out.sort((a, b) => a.gap3D - b.gap3D);
}

/* ============================================================================
 * Start-of-Activation & End-of-Activation Hook Evaluators
 * ========================================================================== */

export interface StartActivationHookItem {
  key: string;
  kind: "apply_marker" | "warning" | "reminder";
  label: string;
  detail: string;
  markerDelta?: { unitId: string; markerId: string; delta: number; alsoBlessing?: number };
  dangerousTerrain?: DangerousTerrainEvent;
  applied: boolean;
}

export function evaluateStartOfActivationDangerousTerrain(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): DangerousTerrainEvent | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return null;

  const t = collectUnitTraitTokens(
    profile,
    ruleset.catalog,
    state.rosters[profile.side].faction
  );
  if (
    hasAnyIdOrName(
      t,
      ["kw_negate_kw_dangerousterrain", "kw_negatedangerousterrain"],
      ["negate dangerous terrain"]
    )
  ) {
    return null;
  }

  return detectDangerousTerrainAtPosition({
    pos: { x: u.x, y: u.y },
    z: u.z,
    rot: u.rot,
    base: profile.base,
    terrain: state.terrain,
    movementRules: ruleset.movement,
  });
}

export function evaluateStartOfActivationHooks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): StartActivationHookItem[] {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u) return [];

  const appliedSet = new Set(state.activeActivation?.appliedTriggers ?? []);
  const hooks: StartActivationHookItem[] = [];

  // 0. Dangerous Terrain Start-of-Activation check (>50% base inside Dangerous Terrain, Rulebook p. 25)
  const startDanger = evaluateStartOfActivationDangerousTerrain(
    state,
    ruleset,
    unitId
  );
  if (startDanger) {
    const rider = startDanger.hasFire
      ? " (FIRE)"
      : startDanger.hasGas
      ? " (GAS)"
      : startDanger.hasShrapnel
      ? " (SHRAPNEL)"
      : "";
    hooks.push({
      key: "start_dangerous_terrain",
      kind: "warning",
      label: `⚠ DANGEROUS${rider}: ${startDanger.terrainLabel}`,
      detail: `Starting Activation >50% inside ${startDanger.terrainLabel} — take a Risky Success Roll (Failure → Injury Roll${rider} & End Activation).`,
      dangerousTerrain: startDanger,
      applied: appliedSet.has("start_dangerous_terrain"),
    });
  }

  // 1. Possessed scar (>1" from all enemies)
  if (unitIsPossessed(profile, ruleset.catalog)) {
    const engaged = getEngagedOpposingUnits(state, ruleset, unitId);
    if (engaged.length === 0) {
      hooks.push({
        key: "possessed_dash",
        kind: "warning",
        label: "⚠ POSSESSED",
        detail:
          "Must take straight-line Risky Dash toward nearest visible enemy (or ≥3\" away from start) first!",
        applied: false,
      });
    }
  }

  // 2 & 3 & 4.5. Court Activation-Start Ticks (`Beacon of Corruption`, `Totemic`, Pride `Superior`)
  // Guarded per Activation & per Turn (including Proving Ground free-order mode).
  const unitFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const deadlySin = unitFid
    ? detectFactionDeadlySin(unitFid)
    : detectSideDeadlySin(state, ruleset, profile.side);
  const alreadyStartedThisTurn = hasUnitTriggeredStartActivationThisTurn(
    state,
    unitId
  );

  // 1b. Existing Infection > 0 -> +1 Infection tick (v1.1 Black Grail p. 6: FIRST, before any other abilities/keywords/special rules!)
  const curInfection = u.markers.infection ?? 0;
  const maxInfection =
    ruleset.markerTypes.find((m) => m.id === "infection")?.max ?? 6;
  const recordedInfectionTransition =
    state.activeActivation?.unitId === unitId
      ? state.activeActivation.appliedTriggers.find((t) =>
          t.startsWith("infection_tick_transition:")
        )
      : undefined;
  const infectionTickApplied =
    appliedSet.has("infection_tick") || alreadyStartedThisTurn;
  if (curInfection > 0 || recordedInfectionTransition) {
    let prevInf = curInfection;
    let nextInf = Math.min(maxInfection, curInfection + 1);
    if (recordedInfectionTransition) {
      const m = recordedInfectionTransition.match(
        /^infection_tick_transition:(\d+)->(\d+)$/
      );
      if (m) {
        prevInf = Number.parseInt(m[1], 10);
        nextInf = Number.parseInt(m[2], 10);
      }
    } else if (infectionTickApplied) {
      prevInf = Math.max(1, curInfection - 1);
      nextInf = curInfection;
    }
    hooks.push({
      key: "infection_tick",
      kind: "apply_marker",
      label: `+1 Infection (Tick ${prevInf}→${nextInf})`,
      detail: "Model with Infection Markers gains +1 Infection on activation before other abilities.",
      markerDelta: { unitId, markerId: "infection", delta: 1 },
      applied: infectionTickApplied,
    });
  }

  // 1c. Black Grail Activation-Start Ticks (`Disease Carrier` <=1" Hound & `Broken Crown` <=1" enemies)
  for (const tick of evaluateBlackGrailActivationStartTicks(
    state,
    ruleset,
    unitId
  )) {
    hooks.push({
      key: tick.key,
      kind: "apply_marker",
      label: tick.label,
      detail: tick.detail,
      markerDelta: {
        unitId: tick.unitId,
        markerId: tick.markerId,
        delta: tick.delta,
      },
      applied: appliedSet.has(tick.key) || alreadyStartedThisTurn,
    });
  }

  // 2a. Pre-Totemic Court ticks: Amass Wealth (+1 Blessing at >=3 combined markers within 8" of Greed Saint)
  for (const tick of evaluateCourtOtherSinsPreTotemicStartTicks(
    state,
    ruleset,
    unitId
  )) {
    hooks.push({
      key: tick.key,
      kind: "apply_marker",
      label: tick.label,
      detail: tick.detail,
      markerDelta: {
        unitId: tick.unitId,
        markerId: tick.markerId,
        delta: tick.delta,
      },
      applied: appliedSet.has(tick.key) || alreadyStartedThisTurn,
    });
  }

  const courtTicks = evaluateCourtActivationStartTicks({
    state,
    ruleset,
    unitId,
    isWretched: (p) => unitIsWretched(p, ruleset.catalog),
    isPrideSuperiorCarrier: (p) => {
      const pFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, p);
      const pSin = pFid
        ? detectFactionDeadlySin(pFid)
        : detectSideDeadlySin(state, ruleset, p.side);
      return (
        (pSin === "pride" && unitIsPraetorOrSorcerer(p, ruleset.catalog)) ||
        hasAnyIdOrName(collectUnitTraitTokens(p, ruleset.catalog), ["ab_superior"], ["superior"])
      );
    },
    hasLoS: (obsId, tgtId) => {
      const obsP =
        state.rosters.south.profiles.find((p) => p.id === obsId) ??
        state.rosters.north.profiles.find((p) => p.id === obsId);
      const tgtP =
        state.rosters.south.profiles.find((p) => p.id === tgtId) ??
        state.rosters.north.profiles.find((p) => p.id === tgtId);
      const obsS = state.units[obsId];
      const tgtS = state.units[tgtId];
      if (!obsP || !tgtP || !obsS || !tgtS) return false;
      const los = computeLoS25D({
        observerProfile: obsP,
        observerState: obsS,
        targetProfile: tgtP,
        targetState: tgtS,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [obsId, tgtId]
        ),
      });
      return los.status !== "BLOCKED";
    },
  });

  for (const tick of courtTicks) {
    hooks.push({
      key: tick.key,
      kind: "apply_marker",
      label: tick.label,
      detail: tick.detail,
      markerDelta: {
        unitId: tick.unitId,
        markerId: tick.markerId,
        delta: tick.delta,
      },
      applied: appliedSet.has(tick.key) || alreadyStartedThisTurn,
    });
  }

  // 3b. Post-Totemic Court ticks: Spoils of Lust (+1 Blood when enemy activates within 1" of 1+ bearers)
  for (const tick of evaluateCourtOtherSinsPostTotemicStartTicks(
    state,
    ruleset,
    unitId
  )) {
    hooks.push({
      key: tick.key,
      kind: "apply_marker",
      label: tick.label,
      detail: tick.detail,
      markerDelta: {
        unitId: tick.unitId,
        markerId: tick.markerId,
        delta: tick.delta,
      },
      applied: appliedSet.has(tick.key) || alreadyStartedThisTurn,
    });
  }

  // 4. Non Pavebo (+2 Sin when Pride ELITE Activates in Open terrain and NOT in Cover)
  if (unitIsElite(profile, ruleset.catalog) && deadlySin === "pride") {
    const minAreaOverlap =
      ruleset.movement.areaTerrainMinOverlapRatio ?? 0.5;
    const impassableTag = ruleset.movement.impassableTag || "impassable";
    const difficultTag = ruleset.movement.difficultTag || "difficult";
    const dangerousTag = ruleset.movement.dangerousTag || "dangerous";
    const freeStep = ruleset.movement.freeStepUpMaxInches;
    const footprint = {
      center: { x: u.x, y: u.y },
      rot: u.rot,
      base: profile.base,
    };

    const inNonOpenAreaTerrain = state.terrain.some(
      (piece) =>
        !piece.tags.includes(impassableTag) &&
        Math.abs(piece.floorZ - u.z) <= freeStep + 1e-4 &&
        (piece.tags.includes(difficultTag) ||
          piece.tags.includes(dangerousTag)) &&
        isBaseInAreaTerrain(footprint, piece.points, minAreaOverlap)
    );

    const isDugIn = u.flags.includes("dug_in");
    const coverContacts = computeUnitCoverHugContacts({
      unitProfile: profile,
      unitPos: u,
      terrain: state.terrain,
      contactToleranceInches: ruleset.los?.coverContactToleranceInches ?? 0.5,
      minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    });
    const inCoverArea = state.terrain.some(
      (piece) =>
        !piece.tags.includes(impassableTag) &&
        piece.partRole !== "footprint" &&
        piece.partRole !== "floor" &&
        piece.partRole !== "ladder" &&
        piece.partRole !== "breach" &&
        piece.tags.includes("cover") &&
        (piece.floorZ < -1e-5 ||
          piece.blockingZ >= u.z + (ruleset.los?.coverMinHeightInches ?? 0.5) - 1e-4) &&
        Math.abs(piece.floorZ - u.z) <=
          Math.max(freeStep, ruleset.movement.trenchFreeExitMaxInches) + 1e-4 &&
        isBaseInAreaTerrain(footprint, piece.points, minAreaOverlap)
    );

    if (!inNonOpenAreaTerrain && !isDugIn && coverContacts.length === 0 && !inCoverArea) {
      hooks.push({
        key: "non_pavebo",
        kind: "apply_marker",
        label: "+2 Sin (Non Pavebo — Open)",
        detail: "Pride ELITE starting activation in Open terrain without Cover gains +2 Sin.",
        markerDelta: { unitId, markerId: "sin", delta: 2 },
        applied: appliedSet.has("non_pavebo") || alreadyStartedThisTurn,
      });
    }
  }

  // 5b. Banner of Desert Wind (`Sandstorm`, Defenders of the Iron Wall p. 20): -1" Move when starting within 12" of standing enemy bearer
  const sandstormBearer = findOpposingBannerOfDesertWindBearer(
    state,
    ruleset,
    unitId
  );
  if (sandstormBearer || appliedSet.has("banner_desert_wind_sandstorm")) {
    hooks.push({
      key: "banner_desert_wind_sandstorm",
      kind: "warning",
      label: sandstormBearer
        ? `🌪 Sandstorm (−1" Move · ≤12" [${sandstormBearer.code}])`
        : '🌪 Sandstorm (−1" Move)',
      detail:
        'Started Activation within 12" of standing enemy Banner of Desert Wind: −1" Movement until end of Activation.',
      applied: appliedSet.has("banner_desert_wind_sandstorm"),
    });
  }

  // 5c. Goetic Warlock `Barbed Embrace` (Mercenaries p. 13): activating within 1" of enemy Goetic Warlock places +1 BLOOD MARKER
  const barbedWarlock = findOpposingBarbedEmbraceWarlock(
    state,
    ruleset,
    profile,
    u
  );
  if (barbedWarlock) {
    hooks.push({
      key: "barbed_embrace_tick",
      kind: "apply_marker",
      label: `+1 Blood (Barbed Embrace · ≤1" [${barbedWarlock.code}])`,
      detail: `Activated within 1" of enemy Goetic Warlock [${barbedWarlock.code}]: +1 BLOOD MARKER.`,
      markerDelta: { unitId, markerId: "blood", delta: 1 },
      applied: appliedSet.has("barbed_embrace_tick") || alreadyStartedThisTurn,
    });
  }

  // 6. REGENERATE N -> -N Blood (plus Jawed Bascinet REGENERATE 3 <=1" & Blessed Stigmata +1 Blessing if applicable)
  // Blocked by opposing Goetic Warlock `Disturbing Presence` within 1.0" base-edge (Mercenaries p. 13).
  const regen = unitRegenerateInfo(profile, ruleset.catalog);
  const jawedRegen = evaluateJawedBascinetRegenerateAmount(
    state,
    ruleset,
    unitId
  );
  const effectiveRegenAmount = Math.max(regen.amount, jawedRegen);
  const unitEffKws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    unitFid,
    profile
  );
  const curBlood = u.markers.blood ?? 0;
  const disturbingWarlock = findOpposingDisturbingPresenceWarlock(
    state,
    ruleset,
    unitId
  );
  if (effectiveRegenAmount > 0 && curBlood > 0 && !unitEffKws.has("GOLEM")) {
    if (disturbingWarlock) {
      hooks.push({
        key: "disturbing_presence_block",
        kind: "warning",
        label: `☠ Disturbing Presence (≤1" [${disturbingWarlock.code}]) blocks Regenerate`,
        detail: `Enemy Goetic Warlock [${disturbingWarlock.code}] within 1" prevents removing Blood Markers.`,
        applied: true,
      });
    } else {
      const removeCount = Math.min(effectiveRegenAmount, curBlood);
      const stigmataBlessing = regen.hasBlessedStigmata
        ? Math.min(regen.amount, removeCount)
        : 0;
      hooks.push({
        key: "regenerate_blood",
        kind: "apply_marker",
        label:
          stigmataBlessing > 0
            ? `−${removeCount} Blood / +${stigmataBlessing} Blessing (Regenerate)`
            : jawedRegen > regen.amount
            ? `−${removeCount} Blood (Jawed Bascinet Regenerate 3)`
            : `−${removeCount} Blood (Regenerate ${effectiveRegenAmount})`,
        detail: `Remove up to ${effectiveRegenAmount} Blood Marker(s) at start of activation.`,
        markerDelta: {
          unitId,
          markerId: "blood",
          delta: -removeCount,
          ...(stigmataBlessing > 0 ? { alsoBlessing: stigmataBlessing } : {}),
        },
        applied: appliedSet.has("regenerate_blood") || alreadyStartedThisTurn,
      });
    }
  }

  return hooks;
}

export interface EndActivationEnemyTarget {
  unitId: string;
  code: string;
  name: string;
  gap3D: number;
  negatesFire: boolean;
  negateReason: string | null;
}

export function evaluateEndOfActivationSearingFlames(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): EndActivationEnemyTarget[] {
  const groups = evaluateCourtEndActivationTicks(state, ruleset, unitId);
  const searing = groups.find((g) => g.key === "searing_flames");
  if (!searing) return [];
  return searing.targets.map((t) => ({
    unitId: t.unitId,
    code: t.code,
    name: t.name,
    gap3D: t.gapInches,
    negatesFire: t.negatesFire,
    negateReason: t.negateReason,
  }));
}

export function evaluateEndOfActivationCourtTicks(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CourtEndTickGroup[] {
  return evaluateCourtEndActivationTicks(state, ruleset, unitId);
}

/* ============================================================================
 * Action Availability, Weapon Profiles, Spells & Lockouts
 * ========================================================================== */

export interface UnitRangedWeaponOption {
  id: string;
  name: string;
  rangeLabel: string;
  isAssault: boolean;
  isHeavy: boolean;
  locked: boolean;
  lockReason: string | null;
}

export interface UnitSpellOption {
  id: string;
  name: string;
  costHint: number;
  maxCostHint?: number;
  costStep?: number;
  usageHint?: string;
  castsThisActivation: number;
  maxCastsPerActivation: number;
  locked: boolean;
  lockReason: string | null;
}

export interface ActionButtonStatus {
  enabled: boolean;
  reason: string | null;
}

export interface EvaluatedActivationEconomy {
  hasStrong: boolean;
  hasSlow: boolean;
  hasTough: boolean;
  hasShroudOfBalak: boolean;
  isSlothful: boolean;
  actionsTaken: number;
  carriesHeavy: boolean;
  taediumSinGain: 1 | 2;
  critThreshold: number;
  chargeSpec: ChargeBonusSpec;
  isEngaged: boolean;
  engagedEnemies: NearbyUnitDistance[];
  hasTortureInstrument: boolean;
  friendlyTortureTargets: NearbyUnitDistance[];
  canTortureFriendly: boolean;
  isRollForcedRisky: boolean;
  riskyReason: string | null;
  cherubMustRetreatPending: boolean;
  cherubMustRetreatReason: string | null;
  moveStatus: ActionButtonStatus;
  chargeStatus: ActionButtonStatus;
  retreatStatus: ActionButtonStatus;
  dashStatus: ActionButtonStatus;
  shootStatus: ActionButtonStatus;
  fightStatus: ActionButtonStatus;
  castSpellStatus: ActionButtonStatus;
  deferStatus: ActionButtonStatus;
  taediumStatus: ActionButtonStatus & { visible: boolean };
  rangedWeapons: UnitRangedWeaponOption[];
  knownSpells: UnitSpellOption[];
  maxCastsPerSpell: number;
}

export function extractUnitRangedWeapons(
  profile: UnitProfile,
  catalog: RulesetCatalog
): Omit<UnitRangedWeaponOption, "locked" | "lockReason">[] {
  const out: Omit<UnitRangedWeaponOption, "locked" | "lockReason">[] = [];
  const hasMartialProwess = unitHasMartialProwess(profile, catalog);
  for (const ref of profile.loadout?.equipment ?? []) {
    const det = resolveEquipmentDetails(catalog, ref);
    const catEq =
      catalog.equipment[ref.id] ?? catalog.equipment[ref.id.toLowerCase()];
    const catLower = det.category.toLowerCase();
    const isRanged =
      (typeof catEq?.rangeInches === "number" && catEq.rangeInches > 0) ||
      catLower.includes("ranged") ||
      catLower.includes("grenade") ||
      (det.rangeLabel !== null && det.rangeLabel !== "Melee");
    if (!isRanged) continue;

    const modsUpper = det.modifiers.map((m) => m.toUpperCase());
    const martialJezzail =
      hasMartialProwess && isMartialProwessJezzail(det.id, det.name);
    const isAssault =
      modsUpper.some((m) => m.includes("ASSAULT")) || martialJezzail;
    const isHeavy = modsUpper.some((m) => m.includes("HEAVY"));
    out.push({
      id: det.id,
      name: det.name,
      rangeLabel: det.rangeLabel ?? "Ranged",
      isAssault,
      isHeavy,
    });
  }
  if (unitHasHellfireSpit(profile, catalog)) {
    out.push({
      id: "ab_hellfirespit",
      name: "Hellfire Spit",
      rangeLabel: '4"',
      isAssault: true,
      isHeavy: false,
    });
  }
  return out;
}

export function extractUnitKnownSpells(
  profile: UnitProfile,
  catalog: RulesetCatalog
): {
  id: string;
  name: string;
  costHint: number;
  maxCostHint?: number;
  costStep?: number;
  usageHint?: string;
}[] {
  const out: {
    id: string;
    name: string;
    costHint: number;
    maxCostHint?: number;
    costStep?: number;
    usageHint?: string;
  }[] = [];
  const seen = new Set<string>();

  const resolveSpellUsageHint = (normId: string): string | undefined => {
    if (
      normId === "up_rainingblood" ||
      normId === "up_dispassionategaze" ||
      normId === "up_goetic_burninginferno" ||
      normId === "up_goetic_pride_lightofsamael" ||
      normId === "up_goetic_sloth_charmofacedia" ||
      normId === "up_necroticgaze"
    ) {
      return "Use in Shoot / Fight panel";
    }
    if (normId === "up_entropysarrow" || normId === "entropys_arrow") {
      return "Use via ⏳ Defer (2 Sin)";
    }
    if (normId === "up_goetic_greed_blackheart" || normId === "up_bloodmagic") {
      return "Toggle inside Shoot / Fight / Roll panel";
    }
    if (normId === "up_lefthandpath") {
      return "Use during Move / Dash (24\" Teleport)";
    }
    if (
      normId === "up_blessingoftheserpentmoon" ||
      normId === "up_oraclebeastcloak" ||
      normId === "up_shadowwalker"
    ) {
      return "Reactive spell (Injury / Retreat)";
    }
    return undefined;
  };

  const parseSinCostSpec = (
    sinCost: number | string | null | undefined,
    fallbackCost: number
  ): { min: number; max: number; step: number } => {
    if (typeof sinCost === "number" && Number.isFinite(sinCost) && sinCost >= 0) {
      const c = Math.round(sinCost);
      return { min: c, max: c, step: 1 };
    }
    if (typeof sinCost === "string") {
      const trimmed = sinCost.trim();
      const rangeMatch = trimmed.match(/^(\d+)\s*[-–]\s*(\d+)$/);
      if (rangeMatch) {
        const min = Math.max(0, Number.parseInt(rangeMatch[1], 10));
        const max = Math.max(min, Number.parseInt(rangeMatch[2], 10));
        return { min, max, step: 1 };
      }
      const slashParts = trimmed
        .split("/")
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 0);
      if (slashParts.length >= 2) {
        const min = slashParts[0];
        const max = slashParts[slashParts.length - 1];
        const step = Math.max(1, slashParts[1] - slashParts[0]);
        return { min, max, step };
      }
      const single = Number.parseInt(trimmed, 10);
      if (Number.isFinite(single) && single >= 0) {
        return { min: single, max: single, step: 1 };
      }
    }
    const c = Math.max(1, Math.round(fallbackCost));
    return { min: c, max: c, step: 1 };
  };

  const inspectEntry = (
    id: string,
    name: string,
    rulesText: string,
    powerKind?: string,
    sinCost?: number | string | null
  ) => {
    const hay = `${id} ${name} ${rulesText}`;
    if (
      powerKind !== "spell" &&
      !/goetic\s*\(|cast\s+spell\s+action|cast\s+this\s+spell/i.test(hay)
    ) {
      return;
    }
    const normId = normalizeId(id || name);
    if (seen.has(normId)) return;
    seen.add(normId);
    const costMatch = hay.match(/goetic\s*\((\d+)|cost:\s*(\d+)\s*sin/i);
    const parsedCost = costMatch
      ? Number.parseInt(costMatch[1] ?? costMatch[2], 10)
      : 1;
    const spec = parseSinCostSpec(sinCost, parsedCost);
    const usageHint = resolveSpellUsageHint(normId);
    out.push({
      id: normId,
      name,
      costHint: spec.min,
      maxCostHint: spec.max,
      costStep: spec.step,
      ...(usageHint ? { usageHint } : {}),
    });
  };

  if (profile.modelId) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    for (const pid of catModel?.innatePowers ?? []) {
      const catEntry =
        resolveCatalogUpgrade(catalog, pid) ?? catalog.abilities[pid];
      if (catEntry) {
        inspectEntry(
          catEntry.id,
          catEntry.name,
          catEntry.rulesText ?? "",
          catEntry.powerKind,
          catEntry.sinCost
        );
      }
    }
  }

  for (const up of profile.loadout?.upgrades ?? []) {
    const catUp = resolveCatalogUpgrade(catalog, up.id);
    inspectEntry(
      catUp?.id ?? up.id,
      catUp?.name ?? up.name,
      catUp?.rulesText ?? "",
      catUp?.powerKind,
      catUp?.sinCost
    );
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    const catAb =
      catalog.abilities[ab.id] ??
      catalog.abilities[ab.id.toLowerCase()] ??
      resolveCatalogUpgrade(catalog, ab.id);
    inspectEntry(
      catAb?.id ?? ab.id,
      catAb?.name ?? ab.name,
      catAb?.rulesText ?? "",
      catAb?.powerKind,
      catAb?.sinCost
    );
  }

  return out;
}

export function evaluateActivationEconomy(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    isClimbPromptOpen?: boolean;
    isOutOfActivation?: boolean;
    isRollLessAction?: boolean;
    isAlreadyRiskyAction?: boolean;
  }
): EvaluatedActivationEconomy | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  const act = state.activeActivation;
  if (!profile || !u || !act || act.unitId !== unitId) return null;

  const rosterFaction = state.rosters[profile.side].faction;
  const override = act.refereeOverride;
  const hasStrong = unitHasStrong(profile, ruleset.catalog);
  const hasSlow = unitHasSlow(profile, ruleset.catalog, rosterFaction);
  const hasTough = unitHasTough(profile, ruleset.catalog);
  const hasShroudOfBalak = unitHasShroudOfBalak(profile, ruleset.catalog);
  const isSlothful = unitHasSlothful(state, ruleset.catalog, profile);
  const actionsTaken = countActivationActionsTaken(act);
  const slothfulCapReached = isSlothful && actionsTaken >= 2;
  const slothfulCapReason =
    "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";
  const carriesHeavy = unitCarriesHeavyBattlekit(profile, ruleset.catalog);
  const taediumSinGain = getUnitTaediumSinGain(profile, ruleset.catalog);
  const critThreshold = getSideCritThreshold(
    state,
    ruleset,
    profile.side,
    profile
  );
  const chargeSpec = resolveUnitChargeBonusSpec(
    profile,
    ruleset.catalog,
    ruleset,
    state
  );

  const engagedEnemies = getEngagedOpposingUnits(state, ruleset, unitId);
  const isEngaged = engagedEnemies.length > 0;
  const unstoppableIgnoresEngagement =
    isEngaged &&
    (canUnstoppableUnitIgnoreEngagement(
      state,
      ruleset,
      unitId,
      engagedEnemies.map((e) => e.unitId)
    ) ||
      unitHasGrandAnchorite(profile, ruleset.catalog) ||
      canElitistUnitIgnoreEngagement(state, ruleset, profile, u));
  const hasTortureInstrument = unitHasTortureInstrument(
    profile,
    ruleset.catalog
  );
  const friendlyTortureTargets = hasTortureInstrument
    ? getFriendlyTortureTargets(state, ruleset, unitId)
    : [];
  const canTortureFriendly =
    hasTortureInstrument && friendlyTortureTargets.length > 0;
  const isDownLocked =
    act.downDecision === "pending" ||
    act.downDecision === "stay_down" ||
    u.flags.includes("down");

  const hasMovedOrDashed =
    act.movementSlot !== null ||
    act.moveUsedInches > 1e-4 ||
    act.dashAttempted ||
    act.dashPassed ||
    act.dashUsedInches > 1e-4;

  const sultanSideMorale = evaluateIronSultanateSideMoraleModifiers(
    state,
    ruleset,
    profile.side
  );
  const sideShaken =
    Boolean(state.sideState?.[profile.side]?.shaken) &&
    !sultanSideMorale.philosophySuppressesShakenRisky;
  const hasSevereNerveDamage = unitHasSevereNerveDamage(
    profile,
    ruleset.catalog
  );
  const maddeningBuzzBearer = findOpposingMaddeningBuzzingBearer(
    state,
    ruleset,
    unitId
  );
  const dreadHarmonyBearer = findOpposingDreadHarmonyBearer(
    state,
    ruleset,
    unitId
  );
  const blessedFlockGuidanceRisky = isUnitSufferingBlessedFlockGuidanceRisky(
    state,
    ruleset,
    unitId
  );
  const isRollForcedRisky =
    sideShaken ||
    hasSevereNerveDamage ||
    Boolean(maddeningBuzzBearer) ||
    Boolean(dreadHarmonyBearer) ||
    blessedFlockGuidanceRisky ||
    act.taediumRiskyPending;
  const riskyReason = act.taediumRiskyPending
    ? `Taedium Operandi (+${taediumSinGain} Sin)`
    : sideShaken
    ? "Warband SHAKEN"
    : hasSevereNerveDamage
    ? "Severe Nerve Damage"
    : maddeningBuzzBearer
    ? `Maddening Buzzing (≤8" [${maddeningBuzzBearer.code}])`
    : dreadHarmonyBearer
    ? `Dread Harmony (≤8" [${dreadHarmonyBearer.code}])`
    : blessedFlockGuidanceRisky
    ? 'Guidance >6"'
    : null;

  // Wrathful Cherub Face (`Cower Before The Lord`, Methodius p. 17):
  // Non-FEAR model within 1" cannot take Risky ACTIONs; if it started Activation within 1", must Retreat if legal.
  const cherubNowBearer = findOpposingWrathfulCherubFaceBearer(
    state,
    ruleset,
    unitId
  );
  const startedInCherubAura =
    act.appliedTriggers.includes("cherub_must_retreat") ||
    (act.appliedTriggers.length === 0 &&
      act.movementSlot === null &&
      !act.dashAttempted &&
      !act.shootUsed &&
      !act.fightUsed &&
      Boolean(cherubNowBearer));
  const retreatBlockCheckForCherub = getVoluntaryRetreatBlockReason(
    state,
    ruleset,
    profile,
    act,
    engagedEnemies
  );
  const cherubMustRetreatPending = Boolean(
    !override &&
      !isDownLocked &&
      !act.dashFailedEndPending &&
      !act.reloadEndPending &&
      startedInCherubAura &&
      act.movementSlot !== "retreat" &&
      retreatBlockCheckForCherub === null
  );
  const cherubMustRetreatReason = cherubMustRetreatPending
    ? `Cower Before The Lord (${cherubNowBearer ? `[${cherubNowBearer.code}] ` : ""}Wrathful Cherub Face ≤1"): must take a Retreat ACTION this Activation.`
    : null;

  const gate = (condLocked: boolean, reason: string): ActionButtonStatus => {
    if (!condLocked || override) return { enabled: true, reason: null };
    return { enabled: false, reason };
  };

  const activationEndedByRollOrReload =
    act.dashFailedEndPending || Boolean(act.reloadEndPending);
  const endReason = act.reloadEndPending
    ? "Activation ended by RELOAD weapon."
    : "Activation ended by failed Risky Roll.";

  // 1. Move
  let moveStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    moveStatus = gate(true, endReason);
  } else if (isDownLocked) {
    moveStatus = gate(true, "Unit is Down — choose Stand Up first.");
  } else if (act.movementSlot !== null && act.movementSlot !== "move") {
    moveStatus = gate(
      true,
      `Already chose ${act.movementSlot.toUpperCase()} in movement slot.`
    );
  } else if (slothfulCapReached && act.movementSlot !== "move") {
    moveStatus = gate(true, slothfulCapReason);
  } else if (cherubMustRetreatPending) {
    moveStatus = gate(
      true,
      cherubMustRetreatReason ??
        "Cower Before The Lord: must take a Retreat ACTION this Activation."
    );
  } else if (isEngaged && !unstoppableIgnoresEngagement && act.movementSlot !== "move") {
    moveStatus = gate(
      true,
      'Engaged ≤1" with enemy — must Retreat or Fight instead of Move.'
    );
  } else if (act.shootUsed && act.shootWasHeavy && !hasStrong) {
    moveStatus = gate(
      true,
      "Fired HEAVY weapon without STRONG — cannot Move afterward."
    );
  }

  // 2. Charge
  let chargeStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    chargeStatus = gate(true, endReason);
  } else if (isDownLocked) {
    chargeStatus = gate(true, "Unit is Down — choose Stand Up first.");
  } else if (act.movementSlot !== null && act.movementSlot !== "charge") {
    chargeStatus = gate(
      true,
      `Already chose ${act.movementSlot.toUpperCase()} in movement slot.`
    );
  } else if (slothfulCapReached && act.movementSlot !== "charge") {
    chargeStatus = gate(true, slothfulCapReason);
  } else if (cherubMustRetreatPending) {
    chargeStatus = gate(
      true,
      cherubMustRetreatReason ??
        "Cower Before The Lord: must take a Retreat ACTION this Activation."
    );
  } else if (isEngaged && !unstoppableIgnoresEngagement && act.movementSlot !== "charge") {
    chargeStatus = gate(true, 'Already engaged ≤1" with an enemy.');
  } else if (act.shootUsed && !act.shootWasAssault) {
    chargeStatus = gate(
      true,
      "Non-ASSAULT Shoot locks out Charge this activation."
    );
  } else if (act.shootUsed && act.shootWasHeavy && !hasStrong) {
    chargeStatus = gate(
      true,
      "Fired HEAVY weapon without STRONG — cannot Charge afterward."
    );
  }

  // 3. Retreat (shared single-source-of-truth check with canvas auto-retreat staging)
  const retreatBlockReason = getVoluntaryRetreatBlockReason(
    state,
    ruleset,
    profile,
    act,
    engagedEnemies
  );
  const retreatStatus: ActionButtonStatus = retreatBlockReason
    ? gate(true, retreatBlockReason)
    : { enabled: true, reason: null };

  // 4. Dash (symmetric HEAVY Shoot <-> Dash lockout + Shroud of Balak lockout)
  let dashStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    dashStatus = gate(true, endReason);
  } else if (isDownLocked) {
    dashStatus = gate(true, "Unit is Down — choose Stand Up first.");
  } else if (hasShroudOfBalak) {
    dashStatus = gate(true, "Shroud of Balak disables Dash.");
  } else if (isWitchburnerDashBlocked(profile, u, ruleset.catalog)) {
    dashStatus = gate(
      true,
      "Dignified Conduct: Witchburner cannot take a Dash ACTION."
    );
  } else if (slothfulCapReached && !act.dashPassed) {
    dashStatus = gate(true, slothfulCapReason);
  } else if (act.shootUsed && act.shootWasHeavy && !hasStrong) {
    dashStatus = gate(
      true,
      "Fired HEAVY weapon/grenade without STRONG — cannot Dash afterward."
    );
  } else if (cherubNowBearer && !act.dashPassed) {
    dashStatus = gate(
      true,
      `Cower Before The Lord (≤1" [${cherubNowBearer.code}] Wrathful Cherub Face): cannot take Risky Dash while within 1".`
    );
  } else if (act.dashAttempted && !act.dashPassed) {
    dashStatus = gate(true, "Dash already attempted this activation.");
  }

  // 5. Shoot & Ranged Weapon options
  const rawWeapons = extractUnitRangedWeapons(profile, ruleset.catalog);
  const weaponTemplates =
    rawWeapons.length > 0
      ? rawWeapons
      : [
          {
            id: "generic_standard_ranged",
            name: "Standard Ranged Attack",
            rangeLabel: "Ranged",
            isAssault: false,
            isHeavy: false,
          },
          {
            id: "generic_assault_ranged",
            name: "ASSAULT Ranged / Grenade",
            rangeLabel: "Assault",
            isAssault: true,
            isHeavy: false,
          },
          {
            id: "generic_heavy_ranged",
            name: "HEAVY Ranged / Artillery",
            rangeLabel: "Heavy",
            isAssault: false,
            isHeavy: true,
          },
        ];

  const rangedWeapons: UnitRangedWeaponOption[] = weaponTemplates.map((w) => {
    if (override) {
      return { ...w, locked: false, lockReason: null };
    }
    if (w.id === "ab_hellfirespit" && (u.markers.sin ?? 0) < 2) {
      return {
        ...w,
        locked: true,
        lockReason: `Hellfire Spit requires 2+ SIN MARKERS (has ${u.markers.sin ?? 0}).`,
      };
    }
    if (w.isHeavy && hasMovedOrDashed && !hasStrong) {
      return {
        ...w,
        locked: true,
        lockReason: "Moved/Dashed this activation — HEAVY Shoot requires STRONG.",
      };
    }
    if ((act.movementSlot === "charge" || act.fightUsed) && !w.isAssault) {
      return {
        ...w,
        locked: true,
        lockReason:
          "Charged/Fought this activation — only ASSAULT ranged allowed.",
      };
    }
    return { ...w, locked: false, lockReason: null };
  });

  const smgSecondBurstAvailable =
    rawWeapons.some((w) => w.id.toLowerCase() === "eq_submachinegun") &&
    act.appliedTriggers.includes("smg_first_burst_used") &&
    !act.appliedTriggers.includes("smg_second_burst_used");

  const hasAdditionalArmMultiShoot =
    unitHasHomunculusAdditionalArmMultiShoot(profile, ruleset.catalog);
  const additionalArmShootUsage = hasAdditionalArmMultiShoot
    ? getHomunculusAdditionalArmShootUsage(
        state,
        unitId,
        rawWeapons.map((w, idx) => ({ slotKey: `${w.id}#${idx}`, name: w.name }))
      )
    : null;
  const additionalArmSecondShootAvailable = Boolean(
    hasAdditionalArmMultiShoot &&
      rawWeapons.length >= 2 &&
      additionalArmShootUsage &&
      additionalArmShootUsage.usedCount < 2
  );

  const isAmmoMonkUnarmed = unitIsUnarmedAmmoMonk(profile, ruleset.catalog);
  const hasSpokenEngagedRanged = rawWeapons.some((w) =>
    isVengefulScriptureWeapon(w.id, w.name)
  );
  let shootStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    shootStatus = gate(true, endReason);
  } else if (isAmmoMonkUnarmed) {
    shootStatus = gate(
      true,
      "Mendelist Ammo Monk has no weapons and cannot attack."
    );
  } else if (isEngaged && !hasSpokenEngagedRanged) {
    shootStatus = gate(true, 'Engaged ≤1" in Melee — cannot Shoot.');
  } else if (
    act.shootUsed &&
    !smgSecondBurstAvailable &&
    !additionalArmSecondShootAvailable
  ) {
    shootStatus = gate(true, "Shoot ACTION already taken this Activation.");
  } else if (
    slothfulCapReached &&
    !smgSecondBurstAvailable &&
    !additionalArmSecondShootAvailable
  ) {
    shootStatus = gate(true, slothfulCapReason);
  } else if (
    rawWeapons.length > 0 &&
    rangedWeapons.every((w) => w.locked)
  ) {
    shootStatus = gate(
      true,
      rangedWeapons[0].lockReason ?? "All ranged weapons locked."
    );
  }

  // 6. Fight (enemy melee <= 1"; Torture ACTION lives under ★ Actions and consumes the Fight slot per Court p. 9)
  const tortureSpentFightSlot = Boolean(
    act.fightWeaponsUsed?.includes("torture") ||
      act.appliedTriggers.includes("special_action:torture")
  );
  let fightStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    fightStatus = gate(true, endReason);
  } else if (isAmmoMonkUnarmed) {
    fightStatus = gate(
      true,
      "Mendelist Ammo Monk has no weapons and cannot attack."
    );
  } else if (tortureSpentFightSlot) {
    fightStatus = gate(
      true,
      "Fight slot already spent on Torture ACTION this Activation."
    );
  } else if (slothfulCapReached && !(act.fightUsed && isEngaged)) {
    fightStatus = gate(true, slothfulCapReason);
  } else if (!isEngaged) {
    fightStatus = gate(true, 'No enemy within ≤1" Melee range.');
  } else if (act.shootUsed && !act.shootWasAssault) {
    fightStatus = gate(
      true,
      "Non-ASSAULT Shoot locks out Charge/Fight this activation."
    );
  }

  // 7. Cast Spell (with v1.1 Shroud of Balak same-spell 2nd-cast lockout rule)
  const maxCastsPerSpell = hasShroudOfBalak ? 2 : 1;
  const castCounts = new Map<string, number>();
  for (const sid of act.spellsCastIds) {
    const key = normalizeId(sid);
    castCounts.set(key, (castCounts.get(key) ?? 0) + 1);
  }
  const hasDoubleCastSameSpell = Array.from(castCounts.values()).some(
    (c) => c >= 2
  );

  const baseSpells = extractUnitKnownSpells(profile, ruleset.catalog);
  const knownSpells: UnitSpellOption[] = baseSpells.map((sp) => {
    const check = canCastDistinctSpell(
      act.spellsCastIds,
      sp.id,
      hasShroudOfBalak,
      override
    );
    return {
      ...sp,
      castsThisActivation: check.currentCount,
      maxCastsPerActivation: check.maxAllowed,
      locked: !check.allowed,
      lockReason: check.lockReason,
    };
  });

  const castSpellStatus = activationEndedByRollOrReload
    ? gate(true, endReason)
    : slothfulCapReached
    ? gate(true, slothfulCapReason)
    : hasShroudOfBalak && hasDoubleCastSameSpell
    ? gate(
        true,
        "Shroud of Balak: no further Cast Spell Actions allowed after double-casting."
      )
    : { enabled: true, reason: null };

  // 8. Defer (Entropy's Arrow)
  const hasActedYet =
    hasMovedOrDashed ||
    act.shootUsed ||
    act.fightUsed ||
    act.spellsCastIds.length > 0 ||
    act.appliedTriggers.some((k) => k.startsWith("special_action:"));
  const deferStatus = activationEndedByRollOrReload
    ? gate(true, endReason)
    : hasActedYet
    ? gate(true, "Cannot Defer after already carrying out actions.")
    : { enabled: true, reason: null };

  // 9. Taedium Operandi (+2/+1 Sin -> Next normal roll becomes Risky; rejected on Dash / Climb / Free Strike / Roll-less / Already-Risky)
  const canTaedium = unitCanUseTaediumOperandi(state, ruleset, unitId);
  const isDashOrClimbActive =
    act.activeDragMode === "dash" || Boolean(opts?.isClimbPromptOpen);
  let taediumInner: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    taediumInner = gate(true, endReason);
  } else if (opts?.isOutOfActivation) {
    taediumInner = {
      enabled: false,
      reason:
        "Rulebook p. 15: Once-per-Activation abilities cannot be used out of Activation (e.g. Free Strikes).",
    };
  } else if (opts?.isRollLessAction || act.charmOfAcediaPending) {
    taediumInner = {
      enabled: false,
      reason:
        "Taedium Operandi requires a normal Success Roll (cannot be used on roll-less or auto-Success actions).",
    };
  } else if (
    opts?.isAlreadyRiskyAction ||
    sideShaken ||
    hasSevereNerveDamage ||
    Boolean(maddeningBuzzBearer) ||
    Boolean(dreadHarmonyBearer)
  ) {
    taediumInner = {
      enabled: false,
      reason: sideShaken
        ? "Warband is SHAKEN: all Success Rolls are already Risky."
        : hasSevereNerveDamage
        ? "Severe Nerve Damage: all Success Rolls are already Risky."
        : maddeningBuzzBearer
        ? `Maddening Buzzing ([${maddeningBuzzBearer.code}] ≤8"): all Success Rolls are already Risky.`
        : dreadHarmonyBearer
        ? `Dread Harmony ([${dreadHarmonyBearer.code}] ≤8"): all Success Rolls are already Risky.`
        : "Taedium Operandi cannot be used on an already-Risky roll.",
    };
  } else if (isDashOrClimbActive) {
    // Strictly rejected during Dash/Climb even conceptually
    taediumInner = {
      enabled: false,
      reason: "Taedium Operandi cannot be used on Dash or Climb.",
    };
  } else if (
    act.appliedTriggers.includes("taedium_operandi") ||
    act.appliedTriggers.includes("sloth_taedium_operandi")
  ) {
    taediumInner = gate(true, "Taedium Operandi already used this activation.");
  }

  return {
    hasStrong,
    hasSlow,
    hasTough,
    hasShroudOfBalak,
    isSlothful,
    actionsTaken,
    carriesHeavy,
    taediumSinGain,
    critThreshold,
    chargeSpec,
    isEngaged,
    engagedEnemies,
    hasTortureInstrument,
    friendlyTortureTargets,
    canTortureFriendly,
    isRollForcedRisky,
    riskyReason,
    cherubMustRetreatPending,
    cherubMustRetreatReason,
    moveStatus,
    chargeStatus,
    retreatStatus,
    dashStatus,
    shootStatus,
    fightStatus,
    castSpellStatus,
    deferStatus,
    taediumStatus: {
      visible: canTaedium,
      ...taediumInner,
    },
    rangedWeapons,
    knownSpells,
    maxCastsPerSpell,
  };
}

export function canCastDistinctSpell(
  spellsCastIds: readonly string[],
  spellIdOrName: string,
  hasShroudOfBalak: boolean,
  refereeOverride = false
): {
  allowed: boolean;
  currentCount: number;
  maxAllowed: number;
  lockReason: string | null;
} {
  const key = normalizeId(spellIdOrName);
  // v1.1 Court p. 13: Left-Hand Path can be cast multiple times during a single Move/Dash ACTION
  if (
    key === "up_lefthandpath" ||
    key === "left-hand path" ||
    key === "left hand path"
  ) {
    const lhpCount = spellsCastIds.filter(
      (s) => normalizeId(s) === "up_lefthandpath"
    ).length;
    return {
      allowed: true,
      currentCount: lhpCount,
      maxAllowed: 99,
      lockReason: null,
    };
  }

  const counts = new Map<string, number>();
  for (const s of spellsCastIds) {
    const k = normalizeId(s);
    if (k === "up_lefthandpath") continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const totalCasts = Array.from(counts.values()).reduce((a, b) => a + b, 0);
  const currentCount = counts.get(key) ?? 0;

  if (!hasShroudOfBalak) {
    const allowed = refereeOverride || currentCount < 1;
    return {
      allowed,
      currentCount,
      maxAllowed: 1,
      lockReason: allowed ? null : "Max 1 cast of each spell per activation.",
    };
  }

  // v1.1 Shroud of Balak:
  // If the model has ONLY taken the Cast Spell ACTION once during its Activation, it can take
  // another Cast Spell ACTION to cast the SAME Goetic Spell a second time. If it does so, it
  // cannot take the Cast Spell ACTION again for the rest of that Activation.
  const hasDoubleCastAnySpell = Array.from(counts.values()).some(
    (c) => c >= 2
  );

  if (!refereeOverride && hasDoubleCastAnySpell) {
    return {
      allowed: false,
      currentCount,
      maxAllowed: currentCount >= 2 ? 2 : 0,
      lockReason:
        "Shroud of Balak: no further Cast Spell Actions allowed after double-casting.",
    };
  }

  if (currentCount === 0) {
    return {
      allowed: true,
      currentCount: 0,
      maxAllowed: totalCasts === 0 ? 2 : 1,
      lockReason: null,
    };
  }

  if (currentCount === 1) {
    if (totalCasts === 1) {
      return {
        allowed: true,
        currentCount: 1,
        maxAllowed: 2,
        lockReason: null,
      };
    }
    return {
      allowed: refereeOverride,
      currentCount: 1,
      maxAllowed: 1,
      lockReason: refereeOverride
        ? null
        : "Shroud of Balak double-cast requires only 1 Cast Spell Action taken so far.",
    };
  }

  return {
    allowed: refereeOverride,
    currentCount,
    maxAllowed: 2,
    lockReason: refereeOverride
      ? null
      : "Shroud of Balak: max 2 casts of the same spell per activation.",
  };
}

/* ============================================================================
 * Morale Phase Evaluator
 * ========================================================================== */

export interface SideMoraleEvaluation {
  side: Side;
  rosterName: string;
  totalDeployed: number;
  startingMoraleCount: number;
  shrineCount: number;
  shrineStandingBonus: number;
  effectiveTotal: number;
  downCount: number;
  ooaCount: number;
  casualties: number;
  threshold: number;
  thresholdMet: boolean;
  shaken: boolean;
  fled: boolean;
  requiresMoraleCheck: boolean;
  hasProudDefiance: boolean;
  hasGreatBanner: boolean;
  hasStandingLeader: boolean;
  suggestedDiceMod: number;
  modifierBadges: string[];
}

export function evaluateSideMoraleStatus(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): SideMoraleEvaluation {
  const roster = state.rosters[side];
  const oppSide: Side = side === "south" ? "north" : "south";

  const isTrenchCompanionProfile = (p: UnitProfile): boolean =>
    resolveBaseArchetypeModelId(ruleset.catalog, p) === "md_trenchcompanion" ||
    (p.modelId ?? "").toLowerCase() === "md_trenchcompanion";

  const isNotOfThisEarthProfile = (p: UnitProfile): boolean => {
    const t = collectUnitTraitTokens(p, ruleset.catalog, roster.faction);
    return hasAnyIdOrName(
      t,
      ["sk_notofthisearth", "ab_notofthisearth"],
      ["not of this earth"]
    );
  };

  const deployedProfiles = roster.profiles.filter(
    (p) => Boolean(state.units[p.id]) && !isTrenchCompanionProfile(p)
  );

  let downCount = 0;
  let ooaCount = 0;
  let hasProudDefiance = false;
  let hasGreatBanner = false;
  let hasStandingLeader = false;
  let liveWeightSum = 0;

  const sultanMorale = evaluateIronSultanateSideMoraleModifiers(
    state,
    ruleset,
    side
  );

  for (const p of deployedProfiles) {
    const u = state.units[p.id];
    if (!u) continue;
    const moraleWeight = isNotOfThisEarthProfile(p) ? 2 : 1;
    liveWeightSum += moraleWeight;

    const isOoA = isUnitNonBlocking(u, ruleset.statusFlags);
    if (isOoA) {
      if (!sultanMorale.isJanissaryMoraleExempt(p)) {
        ooaCount += moraleWeight;
      }
    } else {
      const isDown = u.flags.includes("down");
      if (isDown) {
        if (!sultanMorale.isJanissaryMoraleExempt(p)) {
          downCount += moraleWeight;
        }
      }

      if (unitHasProudDefiance(p, ruleset.catalog)) {
        hasProudDefiance = true;
      }
      const t = collectUnitTraitTokens(p, ruleset.catalog, roster.faction);
      if (
        hasAnyIdOrName(
          t,
          ["eq_greatbannerofnewantioch"],
          ["great banner of new antioch"]
        )
      ) {
        hasGreatBanner = true;
      }

      if (!isDown) {
        const effFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, p);
        const effKws = resolveEffectiveUnitKeywords(
          state,
          ruleset.catalog,
          effFid,
          p
        );
        if (effKws.has("LEADER") || unitHasTroopFlag(p, ruleset.catalog)) {
          hasStandingLeader = true;
        }
      }
    }
  }

  const snapshotStart = state.scenarioState?.startingMoraleCount?.[side];
  const startingMoraleCount =
    typeof snapshotStart === "number" && snapshotStart > 0
      ? snapshotStart
      : liveWeightSum;

  // If any post-deployment casualty was deleted from state.units rather than flagged OoA, count difference
  if (startingMoraleCount > liveWeightSum) {
    ooaCount += startingMoraleCount - liveWeightSum;
  }

  // Friendly on-table Field Shrines add +3 standing models each, max +9 (Rulebook p. 40)
  const shrineCount = state.terrain.filter(
    (piece) =>
      piece.tags.includes("field_shrine") &&
      piece.tags.includes(`owner_${side}`)
  ).length;
  const shrineStandingBonus = Math.min(9, shrineCount * 3);

  const effectiveTotal = startingMoraleCount + shrineStandingBonus;
  const casualties = downCount + ooaCount;
  const ratio = ruleset.morale?.casualtyThresholdRatio ?? 0.5;
  const threshold =
    effectiveTotal > 0 ? Math.ceil(effectiveTotal * ratio) : 0;
  const thresholdMet = startingMoraleCount > 0 && casualties >= threshold;
  const shaken = Boolean(state.sideState?.[side]?.shaken);
  const fled = Boolean(state.sideState?.[side]?.fled);
  const requiresMoraleCheck =
    startingMoraleCount > 0 &&
    !fled &&
    !hasProudDefiance &&
    (thresholdMet || shaken);

  let suggestedDiceMod = 0;
  const modifierBadges: string[] = [];

  if (hasStandingLeader) {
    suggestedDiceMod += 1;
    modifierBadges.push("👑 Leader / Troop Flag +1D");
  }
  const naMorale = evaluateNewAntiochSideMoraleModifiers(state, ruleset, side);
  if (naMorale.moraleDiceMod !== 0) {
    suggestedDiceMod += naMorale.moraleDiceMod;
  }
  modifierBadges.push(...naMorale.badges);

  if (sultanMorale.philosophyMoraleDiceMod > 0) {
    suggestedDiceMod += sultanMorale.philosophyMoraleDiceMod;
    modifierBadges.push("📜 Philosophy, Poetry & Theology +1D");
  }
  if (sultanMorale.hasRegimentalKasik) {
    modifierBadges.push("🥄 Regimental Kaşık (Janissaries Exempt)");
  }

  // Check opposing Black Grail terror penalty (-1 DICE unless Court or Black Grail)
  const oppHasBlackGrail = state.rosters[oppSide].profiles.some((p) => {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;
    const t = collectUnitTraitTokens(
      p,
      ruleset.catalog,
      state.rosters[oppSide].faction
    );
    return hasAnyIdOrName(
      t,
      ["kw_blackgrail", "fc_cultoftheblackgrail"],
      ["black grail", "cult of the black grail"]
    );
  });

  const ownImmuneToGrailMorale = deployedProfiles.some((p) => {
    const t = collectUnitTraitTokens(p, ruleset.catalog, roster.faction);
    return hasAnyIdOrName(
      t,
      [
        "kw_blackgrail",
        "kw_demonic",
        "fc_cultoftheblackgrail",
        "fc_courtofthesevenheadedserpent",
      ],
      ["black grail", "demonic", "court of the seven headed serpent"]
    );
  });

  if (oppHasBlackGrail && !ownImmuneToGrailMorale) {
    suggestedDiceMod -= 1;
    modifierBadges.push("☣ Black Grail Terror −1D");
  }
  if (shrineStandingBonus > 0) {
    modifierBadges.push(
      `⛪ Field Shrine ×${shrineCount} (+${shrineStandingBonus} Standing)`
    );
  }
  if (hasGreatBanner) {
    modifierBadges.push("🚩 Great Banner (Choose Pass or Flee)");
  }
  if (hasProudDefiance) {
    modifierBadges.push("👑 Proud Defiance (Exempt — Never Tests Morale)");
  }

  return {
    side,
    rosterName: roster.name,
    totalDeployed: deployedProfiles.length,
    startingMoraleCount,
    shrineCount,
    shrineStandingBonus,
    effectiveTotal,
    downCount,
    ooaCount,
    casualties,
    threshold,
    thresholdMet,
    shaken,
    fled,
    requiresMoraleCheck,
    hasProudDefiance,
    hasGreatBanner,
    hasStandingLeader,
    suggestedDiceMod,
    modifierBadges,
  };
}

/* ============================================================================
 * Engaged Retreat Auto-Staging & Rulebook p. 17 Destination Classifier
 * ========================================================================== */

/**
 * Single source of truth for whether a unit's voluntary `Retreat` ACTION is blocked.
 * Returns `null` when Retreat is legal, or a human-readable block reason string otherwise.
 */
export function getVoluntaryRetreatBlockReason(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  act: ActiveActivationState,
  engagedEnemies: readonly NearbyUnitDistance[]
): string | null {
  const u = state.units[profile.id];
  if (!u) return "Unit state missing.";
  const activationEndedByRollOrReload =
    act.dashFailedEndPending || Boolean(act.reloadEndPending);
  if (activationEndedByRollOrReload) {
    return act.reloadEndPending
      ? "Activation ended by RELOAD weapon."
      : "Activation ended by failed Risky Roll.";
  }
  const isDownLocked =
    act.downDecision === "pending" ||
    act.downDecision === "stay_down" ||
    u.flags.includes("down");
  if (isDownLocked) {
    return "Unit is Down — choose Stand Up first.";
  }
  if (act.movementSlot !== null && act.movementSlot !== "retreat") {
    return `Already chose ${act.movementSlot.toUpperCase()} in movement slot.`;
  }
  const hasStrong = unitHasStrong(profile, ruleset.catalog);
  const slothfulCapReached =
    unitHasSlothful(state, ruleset.catalog, profile) &&
    countActivationActionsTaken(act) >= 2;
  if (slothfulCapReached && act.movementSlot !== "retreat") {
    return "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";
  }
  if (engagedEnemies.length === 0 && act.movementSlot !== "retreat") {
    return 'Not engaged ≤1" with any enemy.';
  }
  const engagedTormentorEnemy = engagedEnemies.find((e) => {
    const ep =
      state.rosters.south.profiles.find((p) => p.id === e.unitId) ??
      state.rosters.north.profiles.find((p) => p.id === e.unitId);
    if (!ep) return false;
    const et = collectUnitTraitTokens(ep, ruleset.catalog);
    return hasAnyIdOrName(et, ["eq_tormentorchain"], ["tormentor chain"]);
  });
  if (engagedTormentorEnemy) {
    return `Deadly Embrace ([${engagedTormentorEnemy.code}] Tormentor Chain ≤1") blocks Retreat.`;
  }
  const engagedBarbedWarlock = engagedEnemies.find((e) => {
    const ep =
      state.rosters.south.profiles.find((p) => p.id === e.unitId) ??
      state.rosters.north.profiles.find((p) => p.id === e.unitId);
    return Boolean(ep && unitHasBarbedEmbrace(ep, ruleset.catalog));
  });
  if (engagedBarbedWarlock) {
    return `Barbed Embrace ([${engagedBarbedWarlock.code}] Goetic Warlock ≤1") blocks Retreat.`;
  }
  const gluttonousRetreatBlocker = findGluttonousRetreatBlocker(
    state,
    ruleset,
    profile.id
  );
  if (gluttonousRetreatBlocker) {
    return `Gluttonous ([${gluttonousRetreatBlocker.code}] ≤1" has Blood) blocks Retreat.`;
  }
  if (unitHasPrideful(state, ruleset.catalog, profile)) {
    return "Prideful: unmuzzled Pride Yoke Fiend cannot voluntarily take a Retreat ACTION.";
  }
  if (unitHasRedBrigadeNoRetreat(state, ruleset.catalog, profile)) {
    return "No Retreat: Red Brigade models cannot take a Retreat ACTION.";
  }
  if (unitHasSacredCodeNoRetreat(state, ruleset.catalog, profile)) {
    return "Sacred Code (Knights of Saint Lazarus): models in this Warband cannot voluntarily take a Retreat ACTION.";
  }
  if (act.shootUsed && act.shootWasHeavy && !hasStrong) {
    return "Fired HEAVY weapon without STRONG — cannot Retreat afterward.";
  }
  return null;
}

export type EngagedMoveDestinationKind =
  | "stay_engaged_move"
  | "retreat"
  | "invalid";

/**
 * Classifies a candidate destination for an active unit that started within `1"` of `>= 1` enemy
 * (Rulebook p. 17 `MOVES` & `RETREATING`):
 * - `"stay_engaged_move"`: stays `<= 1"` of EVERY initially engaged enemy (and does not enter `<= 1"` of a new enemy).
 * - `"retreat"`: finishes `> 1"` from ALL live enemy models.
 * - `"invalid"`: leaves some engaged enemy or ends `<= 1"` of a new unengaged enemy.
 */
export function classifyEngagedMoveDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  destPos: Point2D,
  destZ: number,
  destRot: number,
  initialEngagedEnemyIds: readonly string[]
): EngagedMoveDestinationKind {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  if (!profile) return "invalid";
  const meleeRange = ruleset.movement.meleeRangeInches;
  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const initialSet = new Set(initialEngagedEnemyIds);

  let staysWithinAllInitial = initialEngagedEnemyIds.length > 0;
  let engagedWithAnyAtDest = false;
  let enteredNewEnemy = false;

  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const gap2D = measureBaseEdgeGap2D(
      { center: destPos, rot: destRot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, destZ, eu.z);
    const isWithin1 = gap3D <= meleeRange + 1e-4;
    if (isWithin1) {
      engagedWithAnyAtDest = true;
      if (!initialSet.has(enemy.id)) {
        enteredNewEnemy = true;
      }
    } else if (initialSet.has(enemy.id)) {
      staysWithinAllInitial = false;
    }
  }

  if (staysWithinAllInitial && !enteredNewEnemy) {
    return "stay_engaged_move";
  }
  if (!engagedWithAnyAtDest) {
    return "retreat";
  }
  return "invalid";
}

/**
 * Checks whether an engaged active unit with an unspent Move/Charge/Retreat slot should
 * automatically stage `Retreat` instead of clamping to `0.00"` `Staged Move`.
 */
export function canAutoStageRetreatForEngagedUnit(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== unitId || act.refereeOverride) return false;
  if (act.movementSlot !== null) return false;
  if (act.activeDragMode === "dash" || act.activeDragMode === "charge") {
    return false;
  }
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  if (!profile) return false;
  const engagedNow = getEngagedOpposingUnits(state, ruleset, unitId);
  if (engagedNow.length === 0) return false;
  const canUnstoppable =
    canUnstoppableUnitIgnoreEngagement(
      state,
      ruleset,
      unitId,
      engagedNow.map((e) => e.unitId)
    ) ||
    unitHasGrandAnchorite(profile, ruleset.catalog) ||
    (state.units[unitId]
      ? canElitistUnitIgnoreEngagement(
          state,
          ruleset,
          profile,
          state.units[unitId]
        )
      : false);
  if (canUnstoppable) return false;
  const remMove = Math.max(0, roundCoord(act.moveAllowanceInches - act.moveUsedInches));
  if (remMove <= 1e-4) return false;
  return (
    getVoluntaryRetreatBlockReason(state, ruleset, profile, act, engagedNow) ===
    null
  );
}

/* ============================================================================
 * Spatial Overlay & Active Drag Allowance Builder (Feeds Rules-Agnostic Canvas)
 * ========================================================================== */

export function buildUnitSpatialOverlaySpec(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  forcedMove: ForcedMoveConfig
): UnitSpatialOverlaySpec | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return null;

  const rosterFaction = state.rosters[profile.side].faction;
  const nearEnemyGoldenCalf = Boolean(
    findOpposingGoldenCalfAltarForMover(state, ruleset, profile, u)
  );
  const ignoreDifficult =
    !nearEnemyGoldenCalf &&
    unitIgnoresDifficultTerrain(
      profile,
      ruleset.catalog,
      rosterFaction,
      state
    );
  const threatRadius = computeUnitMaxThreatReachInches(
    profile,
    u,
    ruleset
  );
  const threatLabel = `⚔ Threat ${threatRadius.toFixed(1)}"`;

  // 1. Forced Move (Push/Pull or Teleport) overrides normal activation drag spending
  if (forcedMove.active) {
    const isTeleport = forcedMove.mode === "teleport";
    return {
      innerMoveRadiusInches: null,
      outerDashRadiusInches: null,
      threatRadiusInches: threatRadius,
      threatLabel,
      activeDragAllowance: {
        maxMoveInches: 96,
        effectiveMoveCharacteristicInches: profile.move,
        modeLabel: isTeleport ? "TELEPORT" : "FORCED MOVE",
        ignoreDifficultTerrain: isTeleport ? true : ignoreDifficult,
        ignoreClimbAndFall: isTeleport,
        suppressFreeStrikes: true,
        enforceEnemyEngagementBuffer: false,
        requireEndDisengaged: false,
      },
    };
  }

  const act = state.activeActivation;

  // 2. Active Activation Unit
  if (act && act.unitId === unitId) {
    const override = act.refereeOverride;
    const isDownLocked =
      act.downDecision === "pending" ||
      act.downDecision === "stay_down" ||
      u.flags.includes("down");
    const hasShroud = unitHasShroudOfBalak(profile, ruleset.catalog);
    const witchburnerNoDash = isWitchburnerDashBlocked(
      profile,
      u,
      ruleset.catalog
    );
    const hasStrong = unitHasStrong(profile, ruleset.catalog);
    const heavyShootLockedMove =
      !override && act.shootUsed && act.shootWasHeavy && !hasStrong;

    const remMove =
      isDownLocked || heavyShootLockedMove || act.dashFailedEndPending
        ? 0
        : Math.max(0, roundCoord(act.moveAllowanceInches - act.moveUsedInches));

    const canStillDash =
      !isDownLocked &&
      !heavyShootLockedMove &&
      !act.dashFailedEndPending &&
      ((!hasShroud && !witchburnerNoDash) || override) &&
      (!act.dashAttempted || act.dashPassed);

    const remDash = canStillDash
      ? Math.max(0, roundCoord(act.dashAllowanceInches - act.dashUsedInches))
      : 0;

    const engagedAtIdle =
      act.movementSlot === null &&
      act.activeDragMode === "idle" &&
      !override
        ? getEngagedOpposingUnits(state, ruleset, unitId)
        : [];
    const canIgnoreEngagementMove = (enemies: readonly NearbyUnitDistance[]) =>
      enemies.length > 0 &&
      (canUnstoppableUnitIgnoreEngagement(
        state,
        ruleset,
        unitId,
        enemies.map((e) => e.unitId)
      ) ||
        unitHasGrandAnchorite(profile, ruleset.catalog) ||
        canElitistUnitIgnoreEngagement(state, ruleset, profile, u));

    const canAutoRetreat =
      engagedAtIdle.length > 0 &&
      !canIgnoreEngagementMove(engagedAtIdle) &&
      remMove > 1e-4 &&
      getVoluntaryRetreatBlockReason(
        state,
        ruleset,
        profile,
        act,
        engagedAtIdle
      ) === null;

    const innerTone: "move" | "charge" | "retreat" =
      act.movementSlot === "charge"
        ? "charge"
        : act.movementSlot === "retreat" || canAutoRetreat
        ? "retreat"
        : "move";

    const innerPrefix =
      act.activeDragMode === "dash"
        ? "Dash"
        : innerTone === "charge"
        ? "Charge"
        : innerTone === "retreat"
        ? "Retreat"
        : "Move";

    const activeRemPrimary =
      act.activeDragMode === "dash" ? remDash : remMove;

    const innerRadius = activeRemPrimary > 0 ? activeRemPrimary : null;
    const outerRadius =
      act.activeDragMode !== "dash" && remDash > 0 && remMove + remDash > remMove
        ? roundCoord(remMove + remDash)
        : null;

    let dragMax = activeRemPrimary;
    let modeLabel = innerPrefix;
    let enforceBuffer = !override;
    let exemptIds: readonly string[] | undefined;
    let requireDisengaged = false;

    if (act.activeDragMode === "dash") {
      dragMax = remDash;
      modeLabel = "Dash";
      enforceBuffer = !override;
    } else if (act.movementSlot === "charge" || act.activeDragMode === "charge") {
      dragMax = remMove;
      modeLabel = "Charge";
      enforceBuffer = !override;
      exemptIds = act.chargeTargetIds;
    } else if (act.movementSlot === "retreat" || act.activeDragMode === "retreat") {
      dragMax = remMove;
      modeLabel = "Retreat";
      enforceBuffer = false;
      requireDisengaged = !override;
    } else if (act.movementSlot === "move" || act.activeDragMode === "move") {
      dragMax = remMove;
      modeLabel = "Move";
      enforceBuffer = !override;
      const engagedForMoveExempt = getEngagedOpposingUnits(
        state,
        ruleset,
        unitId
      );
      if (canIgnoreEngagementMove(engagedForMoveExempt)) {
        exemptIds = engagedForMoveExempt.map((e) => e.unitId);
      }
    } else {
      // Activated but no movement slot clicked yet: auto-stage Retreat if engaged and Retreat is legal!
      const engagedNow = getEngagedOpposingUnits(state, ruleset, unitId);
      const engaged = engagedNow.length > 0;
      const canUnstoppableMove = canIgnoreEngagementMove(engagedNow);
      if (engaged && !canUnstoppableMove && !override) {
        if (canAutoRetreat) {
          dragMax = remMove;
          modeLabel = "Retreat";
          enforceBuffer = false;
          requireDisengaged = true;
        } else {
          const retreatBlocked = getVoluntaryRetreatBlockReason(
            state,
            ruleset,
            profile,
            act,
            engagedNow
          );
          dragMax = 0;
          modeLabel = retreatBlocked
            ? "Engaged (Retreat Blocked)"
            : "Engaged (Pick Retreat)";
          enforceBuffer = true;
          requireDisengaged = false;
        }
      } else {
        dragMax = remMove;
        modeLabel = "Move";
        enforceBuffer = !override;
        if (canUnstoppableMove) {
          exemptIds = engagedNow.map((e) => e.unitId);
        }
      }
    }

    const engagedForFreeStrikeCheck = getEngagedOpposingUnits(state, ruleset, unitId);
    const suppressFreeStrikesByExemption =
      engagedForFreeStrikeCheck.length > 0 &&
      (canUnstoppableUnitIgnoreEngagement(
        state,
        ruleset,
        unitId,
        engagedForFreeStrikeCheck.map((e) => e.unitId)
      ) ||
        unitHasGrandAnchorite(profile, ruleset.catalog) ||
        canElitistUnitIgnoreEngagement(state, ruleset, profile, u) ||
        unitHasDisengage(profile, ruleset.catalog) ||
        act.spellsCastIds.includes("up_shadowwalker"));

    const effectiveMoveCharacteristicInches =
      act.activeDragMode === "dash"
        ? act.dashAllowanceInches
        : act.moveAllowanceInches > 0
        ? act.moveAllowanceInches
        : computeStandardMoveAllowance(
            profile,
            act.stoodUpFromDown,
            isDownLocked,
            ruleset.catalog,
            state,
            ruleset
          );

    return {
      innerMoveRadiusInches: innerRadius,
      innerMoveLabel:
        innerRadius !== null
          ? `${innerPrefix} ${innerRadius.toFixed(1)}"`
          : undefined,
      innerMoveTone: innerTone,
      outerDashRadiusInches: outerRadius,
      outerDashLabel:
        outerRadius !== null
          ? `${innerPrefix}+Dash ${outerRadius.toFixed(1)}"`
          : undefined,
      threatRadiusInches: threatRadius,
      threatLabel,
      activeDragAllowance: {
        maxMoveInches: override ? 96 : dragMax,
        effectiveMoveCharacteristicInches,
        modeLabel,
        ignoreDifficultTerrain: ignoreDifficult,
        ignoreClimbAndFall: false,
        suppressFreeStrikes: suppressFreeStrikesByExemption,
        enforceEnemyEngagementBuffer: enforceBuffer,
        exemptEnemyTargetIds: exemptIds,
        requireEndDisengaged: requireDisengaged,
      },
    };
  }

  // 3. Idle Selected Unit (Sandbox Preview Contours)
  const isDown = u.flags.includes("down");
  const idleMove = computeStandardMoveAllowance(
    profile,
    isDown,
    false,
    ruleset.catalog,
    state,
    ruleset
  );
  const hasShroud = unitHasShroudOfBalak(profile, ruleset.catalog);
  const witchburnerNoDash = isWitchburnerDashBlocked(
    profile,
    u,
    ruleset.catalog
  );
  const idleDash =
    hasShroud || witchburnerNoDash
      ? 0
      : computeDashMoveAllowance(profile, ruleset, isDown, rosterFaction, false, state);

  return {
    innerMoveRadiusInches: idleMove > 0 ? idleMove : null,
    innerMoveLabel: isDown
      ? `Stand+Move ${idleMove.toFixed(1)}"`
      : `Move ${idleMove.toFixed(1)}"`,
    innerMoveTone: "move",
    outerDashRadiusInches:
      idleDash > 0 ? roundCoord(idleMove + idleDash) : null,
    outerDashLabel:
      idleDash > 0
        ? `Move+Dash ${roundCoord(idleMove + idleDash).toFixed(1)}"`
        : undefined,
    threatRadiusInches: threatRadius,
    threatLabel,
    activeDragAllowance: {
      maxMoveInches: idleMove,
      effectiveMoveCharacteristicInches: idleMove,
      modeLabel: "Move",
      ignoreDifficultTerrain: ignoreDifficult,
      ignoreClimbAndFall: false,
      suppressFreeStrikes: false,
      enforceEnemyEngagementBuffer: false,
      requireEndDisengaged: false,
    },
  };
}
