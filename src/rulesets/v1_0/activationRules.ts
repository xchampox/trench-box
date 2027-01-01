import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeBaseSupportAtElevation,
  computeLoS25D,
  computeUnitCoverHugContacts,
  detectDangerousTerrainAtPosition,
  distance2D,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  evaluateMovePath3D,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  getStackedWalkableFloorsAtPoint,
  getTerrainFloorAtPoint,
  isBaseInAreaTerrain,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  isUnitOutOfAction,
  isUnitStowed,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  pointInPolygon,
  roundCoord,
  type EvaluatedMovePath3D,
  type UnitFootprint3D,
} from "../../engine/geometry";
import { isFootprintCleanAgainstSunkenTrenches } from "../../engine/matchLoop";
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
  TerrainPiece,
  UnitProfile,
  UnitSpatialOverlaySpec,
  UnitState,
} from "../../engine/types";
import {
  resolveCatalogModel,
  resolveEquipmentDetails,
  v1_0Ruleset,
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
  unitHasLegWoundPassive,
  unitHasMountaineerKitPassive,
  unitHasSevereNerveDamage,
  type SubfactionGrantedUnitAbility,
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
  findOpposingLanxCiborumBearer,
  hasUnitTriggeredStartActivationThisTurn,
  listCourtSubfactionGrantedUnitAbilities,
  listLanxCiborumActivationPullTargets,
  unitHasActiveLanxCiborum,
  unitHasGluttonyIndolentElite,
  unitHasHellfireSpit,
  unitHasLocustGait,
  unitHasPrideful,
  unitHasProudDefiance,
  unitHasShroudOfBalakPassive,
  unitHasWrathful,
  type CourtEndTickGroup,
} from "./factions/courtPassives";
import {
  canUnstoppableUnitIgnoreEngagement,
  evaluateBlackGrailActivationStartTicks,
  evaluateBlackGrailDashModifiers,
  findFriendlyButcherBayonetBearer,
  findOpposingMaddeningBuzzingBearer,
  listBlackGrailSubfactionGrantedUnitAbilities,
  unitHasFrighteningSpeed,
  unitHasHellflyHost,
  unitHasPapillalHide,
  unitHasUnendingStarvation,
} from "./factions/blackGrailPassives";
import {
  evaluateIronSultanateDashModifiers,
  evaluateIronSultanateSideMoraleModifiers,
  findOpposingBannerOfDesertWindBearer,
  getBannerOfDesertWindMovePenalty,
  getHomunculusAdditionalArmShootUsage,
  isMartialProwessGreatSword,
  isMartialProwessJezzail,
  unitHasGures,
  unitHasHomunculusAdditionalArmMultiShoot,
  unitHasMartialProwess,
  unitHasThunderboltOfAlamut,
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
  buildGoldenCalfAltarDifficultTerrainOverlays,
  evaluateHereticDashModifiers,
  findOpposingDreadHarmonyBearer,
  findOpposingGoldenCalfAltarForMover,
  findOpposingUnholyHymnsBearer,
  isUnitCurrentlyHiddenOrFaded,
  isWaterTerrainPiece,
  unitHasAbyssalArmour,
  unitHasHereticLevitate,
  unitHasSlowAndCreeping,
  unitHasTarnishedArmour,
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
  unitHasWhipOfGod,
} from "./factions/trenchPilgrimsPassives";
import {
  canElitistUnitIgnoreEngagement,
  findOpposingBarbedEmbraceWarlock,
  findStowedUnitInCarrier,
  isVengefulScriptureWeapon,
  isWitchburnerDashBlocked,
  unitHasDignifiedConduct,
  unitHasGoeticMagick,
  unitHasHungerForSin,
  unitIsSinEater,
  unitIsUnarmedAmmoMonk,
} from "./factions/mercenariesPassives";
import {
  canCastDistinctSpell,
  getEligibleSinBatteries,
  getEligibleSinDonors,
  listUnitKnownSpells,
  NON_CAST_SPELL_ACTION_IDS,
  planFrontlineFirstSinDeductions,
  resolveCanonicalSpellId,
  spellUsesCastSpellAction,
  unitHasAnyGoeticPower,
  unitKnowsSpell,
  validateSinDeductions,
  type SinBatteryCandidate,
  type SinDeductionEntry,
  type SinDonorCandidate,
  type UnitKnownSpellSummary,
} from "./goeticRules";
import { isUnitEquipmentDisabled } from "./loadoutRules";

export {
  canCastDistinctSpell,
  getEligibleSinBatteries,
  getEligibleSinDonors,
  listUnitKnownSpells,
  NON_CAST_SPELL_ACTION_IDS,
  planFrontlineFirstSinDeductions,
  resolveCanonicalSpellId,
  spellUsesCastSpellAction,
  unitHasAnyGoeticPower,
  unitKnowsSpell,
  validateSinDeductions,
  type SinBatteryCandidate,
  type SinDeductionEntry,
  type SinDonorCandidate,
  type UnitKnownSpellSummary,
};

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
  if (isUnitEquipmentDisabled(uState, "eq_unholytrinket", catalog)) return false;
  const t = collectUnitTraitTokens(profile, catalog);
  return hasAnyIdOrName(t, ["eq_unholytrinket"], ["unholy trinket"]);
}

export function unitHasChthonicVessel(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog?: RulesetCatalog
): boolean {
  if (!uState || uState.flags.includes("chthonic_vessel_spent")) return false;
  if (isUnitEquipmentDisabled(uState, "eq_chthonicvessel", catalog)) return false;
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
// `unitHasAnyGoeticPower` is now provided by `./goeticRules` and re-exported above.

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
  const ev = evaluateMove(state, unitId, { ruleset, intent: "dash" });
  return { diceMod: ev.dashDiceMod, badges: ev.dashBadges };
}

function computeDashRollModifiersInternal(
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

// `SinBatteryCandidate`, `SinDonorCandidate`, `SinDeductionEntry`, `getEligibleSinBatteries`,
// `getEligibleSinDonors`, and `planFrontlineFirstSinDeductions` live in `./goeticRules`.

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
        ...(d.markerId === "blood" ? { markerId: "blood" as const } : {}),
      });
    }
  }
  return out;
}

// `validateSinDeductions` lives in `./goeticRules` and is re-exported above.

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
    const effBase = resolveEffectiveUnitMoveCharacteristic(
      profile,
      catalog,
      state
    ).effectiveMoveCharacteristicInches;
    return {
      kind: "flat_max",
      dieSides: 0,
      maxBonusInches: Math.max(0, maxCharge - effBase),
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

export interface EffectiveMoveCharacteristicBreakdown {
  charBaseInches: number;
  effectiveMoveCharacteristicInches: number;
  unbakedDeltaApplied: boolean;
  modifiers: Array<{ label: string; deltaInches: number }>;
}

/**
 * Resolves a unit's effective printed/passive Movement Characteristic (`Hellfly Host` /
 * `Locust Gait` `6"/Flying`, Lust Desecrated Saint `8"/Flying`, `Thunderbolt of Alamut` `+2"`,
 * `Unending Starvation` `+1"`, and `Leg Wound` `-2"`).
 *
 * Applies unbaked characteristic deltas ONLY when `Math.abs(profile.move - charBase) < 0.01`
 * (unbaked catalog baseline), so imported campaign models combining Move advancements with
 * `Leg Wound` (e.g. `6" + 1" - 2" = 5"`) or TC pre-baked exports never double-dip.
 */
export function resolveEffectiveUnitMoveCharacteristic(
  profile: UnitProfile,
  catalog?: RulesetCatalog,
  state?: MatchState | null
): EffectiveMoveCharacteristicBreakdown {
  const catModel = catalog ? resolveCatalogModel(catalog, profile.modelId) : undefined;
  const effFid =
    state && catalog
      ? resolveUnitEffectiveFactionId(state, catalog, profile)
      : undefined;
  const baseModelId = (catModel?.id ?? profile.modelId ?? "").trim().toLowerCase();
  const isLustSaint =
    baseModelId === "md_desecratedsaint_lust" ||
    (baseModelId.startsWith("md_desecratedsaint") &&
      effFid === COURT_SIN_FACTION_IDS.lust);
  const rawCatalogBase = isLustSaint
    ? 8
    : catModel?.movement ?? catModel?.defaultMove ?? profile.move;
  const hasArmourOfTheFly =
    (profile.loadout?.equipment ?? []).some(
      (e) =>
        e.id.trim().toLowerCase() === "eq_armourofthefly" ||
        /armour of the fly/i.test(e.name)
    ) ||
    (profile.equipment ?? []).some(
      (e) =>
        e.trim().toLowerCase() === "eq_armourofthefly" ||
        /armour of the fly/i.test(e)
    );
  const hasHellfly = unitHasHellflyHost(profile, catalog);
  const hasLocust = unitHasLocustGait(profile, catalog);
  const hasFlyReplacement = hasArmourOfTheFly || hasHellfly || hasLocust;
  const charBaseInches = hasArmourOfTheFly
    ? Math.max(8, rawCatalogBase)
    : hasHellfly || hasLocust
    ? Math.max(6, rawCatalogBase)
    : rawCatalogBase;

  const hasThunderbolt = unitHasThunderboltOfAlamut(profile, catalog);
  const hasStarvation = unitHasUnendingStarvation(profile, catalog);
  const hasLegWound = unitHasLegWoundPassive(profile, catalog);

  const modifiers: Array<{ label: string; deltaInches: number }> = [];
  let charDelta = 0;
  if (hasThunderbolt) {
    charDelta += 2;
    modifiers.push({ label: 'Thunderbolt of Alamut (+2")', deltaInches: 2 });
  }
  if (hasStarvation) {
    charDelta += 1;
    modifiers.push({ label: 'Unending Starvation (+1")', deltaInches: 1 });
  }
  if (hasLegWound) {
    charDelta -= 2;
    modifiers.push({ label: 'Leg Wound (-2")', deltaInches: -2 });
  }

  const atUnbakedBaseline =
    Math.abs(profile.move - charBaseInches) < 0.01 ||
    (hasFlyReplacement &&
      (Math.abs(profile.move - rawCatalogBase) < 0.01 ||
        (!hasLegWound && profile.move < charBaseInches)));
  let effectiveMoveCharacteristicInches = atUnbakedBaseline
    ? Math.max(0, roundCoord(charBaseInches + charDelta))
    : roundCoord(Math.max(0, profile.move));

  // Wind Amulet (`Gusts of Wind`, Sultanate p. 10): +3" Movement Characteristic for the rest of the Activation
  if (
    state?.activeActivation?.unitId === profile.id &&
    state.activeActivation.appliedTriggers.includes("wind_amulet_active")
  ) {
    effectiveMoveCharacteristicInches = roundCoord(
      effectiveMoveCharacteristicInches + 3
    );
    modifiers.push({ label: 'Wind Amulet (+3")', deltaInches: 3 });
  }

  return {
    charBaseInches,
    effectiveMoveCharacteristicInches,
    unbakedDeltaApplied:
      (atUnbakedBaseline &&
        (charDelta !== 0 ||
          (hasFlyReplacement && Math.abs(profile.move - charBaseInches) >= 0.01))) ||
      Boolean(
        state?.activeActivation?.unitId === profile.id &&
          state.activeActivation.appliedTriggers.includes("wind_amulet_active")
      ),
    modifiers,
  };
}

/**
 * Unified read-only resolver for subfaction-granted unit recruitment abilities across
 * Court of the Seven-Headed Serpent and Cult of the Black Grail / Great Hunger.
 */
export function listSubfactionGrantedUnitAbilities(
  state: MatchState | null,
  catalog: RulesetCatalog,
  profile: UnitProfile
): SubfactionGrantedUnitAbility[] {
  return [
    ...listCourtSubfactionGrantedUnitAbilities(state, catalog, profile),
    ...listBlackGrailSubfactionGrantedUnitAbilities(state, catalog, profile),
  ];
}

export function unitCanBlindChargeWithoutLoS(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitHasPapillalHide(profile, catalog) ||
    unitHasRedBrigadeGuardDog(profile, catalog)
  );
}

export type MoveEvaluationIntent = "move" | "dash" | "charge" | "retreat";

export interface EvaluateMoveOptions {
  fromPoseOverride?: { x: number; y: number; z: number; rot?: number };
  toPoseOverride?: { x: number; y: number; z: number; rot?: number };
  intent?: MoveEvaluationIntent;
  ruleset?: RulesetConstants;
  stoodUpFromDown?: boolean;
  isDownOrStayingDown?: boolean;
  chargeBonusRoll?: number | null;
}

export interface MoveEvaluationResult {
  unitId: string;
  originPose: { x: number; y: number; z: number; rot: number };
  requestedIntent: MoveEvaluationIntent;
  resolvedIntent: MoveEvaluationIntent;
  autoRoutedToRetreat: boolean;
  baseCatalogMoveInches: number;
  effectiveMoveCharacteristicInches: number;
  blessedMillstoneDeltaInches: number;
  bannerOfDesertWindPenaltyInches: number;
  bannerOfDesertWindBearerCode: string | null;
  standUpHalved: boolean;
  moveModifiers: Array<{ label: string; deltaInches: number }>;
  standardAllowanceInches: number;
  retreatAllowanceInches: number;
  rawDashAllowanceInches: number;
  dashAllowanceInches: number;
  dashEligible: boolean;
  dashBlockedReason: string | null;
  dashCanLeaveEngagement: boolean;
  dashLeavesEngagementBlocked: boolean;
  dashFixedOverride: "slow_3in" | "slow_and_creeping_3in" | null;
  dashIsRisky: boolean;
  hasLopingDash: boolean;
  dashDiceMod: number;
  dashBadges: string[];
  zealousDash: PilgrimZealousDashPreviewResult;
  chargeBonusSpec: ChargeBonusSpec;
  chargeAllowanceInches: number;
  chargeMaxAllowanceInches: number;
  maxThreatReachInches: number;
  canBlindChargeWithoutLoS: boolean;
  baseIgnoresDifficultTerrain: boolean;
  ignoresDifficultTerrain: boolean;
  goldenCalfDifficultApplied: boolean;
  abyssalArmourWaterOpen: boolean;
  autoPassClimbAndJump: boolean;
  immuneToFallInjury: boolean;
  hasMountaineerKit: boolean;
  engagedEnemies: NearbyUnitDistance[];
  isEngagedAtStart: boolean;
  ignoresEngagement: boolean;
  exemptEngagementEnemyIds: string[];
  retreatLocked: boolean;
  retreatLockReason: string | null;
  intentAllowed: boolean;
  intentBlockedReason: string | null;
  activeAllowanceInches: number;
}

function evaluateProfileMoveAllowancesCore(input: {
  profile: UnitProfile;
  uState?: UnitState;
  state?: MatchState | null;
  ruleset: RulesetConstants;
  rosterFaction?: string;
  stoodUpFromDown: boolean;
  isDownOrStayingDown: boolean;
  bannerPenaltyOverride?: number;
  chargeBonusRoll?: number | null;
}): {
  charBreakdown: EffectiveMoveCharacteristicBreakdown;
  millstoneDelta: number;
  bannerPenalty: number;
  standUpHalved: boolean;
  standardAllowanceInches: number;
  rawDashAllowanceInches: number;
  dashFixedOverride: "slow_3in" | "slow_and_creeping_3in" | null;
  chargeSpec: ChargeBonusSpec;
  chargeAllowanceInches: number;
  chargeMaxAllowanceInches: number;
  maxThreatReachInches: number;
} {
  const {
    profile,
    uState,
    state,
    ruleset,
    rosterFaction,
    stoodUpFromDown,
    isDownOrStayingDown,
    bannerPenaltyOverride,
    chargeBonusRoll,
  } = input;
  const catalog = ruleset.catalog;
  const charBreakdown = resolveEffectiveUnitMoveCharacteristic(
    profile,
    catalog,
    state
  );
  const millstoneDelta = getBlessedMillstoneMoveDeltaInches(
    profile,
    uState,
    catalog
  );
  const bannerPenalty =
    typeof bannerPenaltyOverride === "number"
      ? bannerPenaltyOverride
      : getBannerOfDesertWindMovePenalty(state, ruleset, profile.id);
  const standUpHalved =
    stoodUpFromDown && !unitStandsUpWithoutPenalty(profile, catalog);
  const halveMult = standUpHalved ? 0.5 : 1.0;

  const effUnscaledMove = Math.max(
    0,
    charBreakdown.effectiveMoveCharacteristicInches +
      millstoneDelta -
      bannerPenalty
  );
  const standardAllowanceInches = isDownOrStayingDown
    ? 0
    : roundCoord(effUnscaledMove * halveMult);

  const hasSlowCreeping = unitHasSlowAndCreeping(
    state ?? null,
    catalog,
    profile,
    rosterFaction
  );
  const hasSlow = unitHasSlow(profile, catalog, rosterFaction);
  const dashFixedOverride: "slow_3in" | "slow_and_creeping_3in" | null =
    hasSlowCreeping
      ? "slow_and_creeping_3in"
      : hasSlow
      ? "slow_3in"
      : null;
  const rawDashBase = hasSlowCreeping
    ? 3.0
    : hasSlow
    ? ruleset.movement.slowDashMoveInches
    : charBreakdown.effectiveMoveCharacteristicInches + millstoneDelta;
  const rawDashAllowanceInches = isDownOrStayingDown
    ? 0
    : roundCoord(Math.max(0, rawDashBase - bannerPenalty) * halveMult);

  const chargeSpec = resolveUnitChargeBonusSpec(
    profile,
    catalog,
    ruleset,
    state
  );
  const maxCharge = ruleset.movement.maxChargeInches;
  let rawChargeMax: number;
  let rawChargeRolled: number;
  if (chargeSpec.kind === "flat_max") {
    rawChargeMax = maxCharge;
    rawChargeRolled = maxCharge;
  } else if (chargeSpec.kind === "heavy_zero") {
    rawChargeMax = Math.min(maxCharge, effUnscaledMove);
    rawChargeRolled = rawChargeMax;
  } else {
    rawChargeMax = Math.min(
      maxCharge,
      effUnscaledMove + chargeSpec.maxBonusInches
    );
    if (typeof chargeBonusRoll === "number" && Number.isFinite(chargeBonusRoll)) {
      const clampedBonus = Math.max(
        1,
        Math.min(chargeSpec.dieSides, Math.round(chargeBonusRoll))
      );
      rawChargeRolled = Math.min(maxCharge, effUnscaledMove + clampedBonus);
    } else {
      rawChargeRolled = rawChargeMax;
    }
  }

  const chargeMaxAllowanceInches = isDownOrStayingDown
    ? 0
    : roundCoord(rawChargeMax * halveMult);
  const chargeAllowanceInches = isDownOrStayingDown
    ? 0
    : roundCoord(rawChargeRolled * halveMult);

  const isCurrentlyDownForThreat =
    Boolean(uState?.flags.includes("down")) &&
    !unitStandsUpWithoutPenalty(profile, catalog);
  const maxThreatReachInches =
    uState && isUnitNonBlocking(uState, ruleset.statusFlags)
      ? 0
      : roundCoord(
          rawChargeMax * (isCurrentlyDownForThreat ? 0.5 : 1.0) +
            ruleset.movement.meleeRangeInches
        );

  return {
    charBreakdown,
    millstoneDelta,
    bannerPenalty,
    standUpHalved,
    standardAllowanceInches,
    rawDashAllowanceInches,
    dashFixedOverride,
    chargeSpec,
    chargeAllowanceInches,
    chargeMaxAllowanceInches,
    maxThreatReachInches,
  };
}

/**
 * Pure read-only unified movement evaluator for `Move`, `Dash`, `Charge`, `Retreat`,
 * engagement / auto-Retreat routing, Difficult Terrain, and climb/vertical modifiers.
 *
 * Uses a zero-allocation shallow virtual `MatchState` when `options.fromPoseOverride`
 * is provided so live canvas hover/drag ghosts and resolved movements cannot drift.
 */
export function evaluateMove(
  state: MatchState,
  unitId: string,
  options?: EvaluateMoveOptions
): MoveEvaluationResult {
  const ruleset = options?.ruleset ?? v1_0Ruleset;
  const requestedIntent: MoveEvaluationIntent = options?.intent ?? "move";
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const currentState = state.units[unitId];

  if (!profile || !currentState) {
    const fallbackSpec: ChargeBonusSpec = {
      kind: "d6",
      dieSides: 6,
      maxBonusInches: 6,
      label: 'Standard Charge (+D6" Bonus)',
    };
    return {
      unitId,
      originPose: {
        x: roundCoord(options?.fromPoseOverride?.x ?? 0),
        y: roundCoord(options?.fromPoseOverride?.y ?? 0),
        z: roundCoord(options?.fromPoseOverride?.z ?? 0),
        rot: roundCoord(options?.fromPoseOverride?.rot ?? 0),
      },
      requestedIntent,
      resolvedIntent: requestedIntent,
      autoRoutedToRetreat: false,
      baseCatalogMoveInches: 0,
      effectiveMoveCharacteristicInches: 0,
      blessedMillstoneDeltaInches: 0,
      bannerOfDesertWindPenaltyInches: 0,
      bannerOfDesertWindBearerCode: null,
      standUpHalved: false,
      moveModifiers: [],
      standardAllowanceInches: 0,
      retreatAllowanceInches: 0,
      rawDashAllowanceInches: 0,
      dashAllowanceInches: 0,
      dashEligible: false,
      dashBlockedReason: "Unit not deployed.",
      dashCanLeaveEngagement: false,
      dashLeavesEngagementBlocked: false,
      dashFixedOverride: null,
      dashIsRisky: true,
      hasLopingDash: false,
      dashDiceMod: 0,
      dashBadges: [],
      zealousDash: {
        applies: false,
        exemptReason: null,
        visibleEnemyIds: [],
        closestVisibleEnemyId: null,
        closestVisibleEnemyCode: null,
        closestVisibleStartGapInches: null,
      },
      chargeBonusSpec: fallbackSpec,
      chargeAllowanceInches: 0,
      chargeMaxAllowanceInches: 0,
      maxThreatReachInches: 0,
      canBlindChargeWithoutLoS: false,
      baseIgnoresDifficultTerrain: false,
      ignoresDifficultTerrain: false,
      goldenCalfDifficultApplied: false,
      abyssalArmourWaterOpen: false,
      autoPassClimbAndJump: false,
      immuneToFallInjury: false,
      hasMountaineerKit: false,
      engagedEnemies: [],
      isEngagedAtStart: false,
      ignoresEngagement: false,
      exemptEngagementEnemyIds: [],
      retreatLocked: true,
      retreatLockReason: "Unit not deployed.",
      intentAllowed: false,
      intentBlockedReason: "Unit not deployed.",
      activeAllowanceInches: 0,
    };
  }

  const fromPose = options?.fromPoseOverride;
  const virtualUnit: UnitState = fromPose
    ? {
        ...currentState,
        x: roundCoord(fromPose.x),
        y: roundCoord(fromPose.y),
        z: roundCoord(fromPose.z),
        rot:
          typeof fromPose.rot === "number"
            ? roundCoord(fromPose.rot)
            : currentState.rot,
      }
    : currentState;
  // Guard 3: strictly shallow virtual state clone (zero structuredClone)
  const evalState: MatchState = fromPose
    ? {
        ...state,
        units: {
          ...state.units,
          [unitId]: virtualUnit,
        },
      }
    : state;

  const rosterFaction = evalState.rosters[profile.side].faction;
  const act =
    evalState.activeActivation && evalState.activeActivation.unitId === unitId
      ? evalState.activeActivation
      : null;

  const defaultStoodUp = act
    ? act.stoodUpFromDown
    : virtualUnit.flags.includes("down");
  const stoodUpFromDown =
    options?.stoodUpFromDown !== undefined
      ? options.stoodUpFromDown
      : defaultStoodUp;
  const defaultDownLocked = act
    ? act.downDecision === "pending" ||
      act.downDecision === "stay_down" ||
      virtualUnit.flags.includes("down")
    : false;
  const isDownOrStayingDown =
    options?.isDownOrStayingDown !== undefined
      ? options.isDownOrStayingDown
      : defaultDownLocked;

  const liveBannerBearer = findOpposingBannerOfDesertWindBearer(
    evalState,
    ruleset,
    unitId
  );
  const bannerPenalty = fromPose
    ? liveBannerBearer
      ? 1
      : 0
    : getBannerOfDesertWindMovePenalty(evalState, ruleset, unitId);

  const core = evaluateProfileMoveAllowancesCore({
    profile,
    uState: virtualUnit,
    state: evalState,
    ruleset,
    rosterFaction,
    stoodUpFromDown,
    isDownOrStayingDown,
    bannerPenaltyOverride: bannerPenalty,
    chargeBonusRoll: options?.chargeBonusRoll,
  });

  const moveModifiers = [...core.charBreakdown.modifiers];
  if (core.millstoneDelta !== 0) {
    moveModifiers.push({
      label:
        core.millstoneDelta > 0
          ? 'Blessed Millstone Freed (+1")'
          : 'Blessed Millstone (-1")',
      deltaInches: core.millstoneDelta,
    });
  }
  if (core.bannerPenalty > 0) {
    moveModifiers.push({
      label: liveBannerBearer
        ? `Banner of Desert Wind ≤12" ([${liveBannerBearer.code}] -1")`
        : 'Banner of Desert Wind (-1")',
      deltaInches: -core.bannerPenalty,
    });
  }

  // Engagement & Retreat Locks at origin pose
  const engagedEnemies = getEngagedOpposingUnits(evalState, ruleset, unitId);
  const isEngagedAtStart = engagedEnemies.length > 0;
  const ignoresEngagement =
    isEngagedAtStart &&
    (canUnstoppableUnitIgnoreEngagement(
      evalState,
      ruleset,
      unitId,
      engagedEnemies.map((e) => e.unitId)
    ) ||
      unitHasGrandAnchorite(profile, ruleset.catalog) ||
      canElitistUnitIgnoreEngagement(
        evalState,
        ruleset,
        profile,
        virtualUnit
      ));
  const exemptEngagementEnemyIds = ignoresEngagement
    ? engagedEnemies.map((e) => e.unitId)
    : [];

  const intrinsicRetreatLock = getIntrinsicRetreatLockReason(
    evalState,
    ruleset,
    profile,
    engagedEnemies
  );
  const activeRetreatLock =
    act && isEngagedAtStart && !fromPose
      ? getVoluntaryRetreatBlockReason(
          evalState,
          ruleset,
          profile,
          act,
          engagedEnemies
        )
      : null;
  const retreatLockReason = intrinsicRetreatLock ?? activeRetreatLock;
  const retreatLocked = retreatLockReason !== null;

  // Dash eligibility, overrides & roll modifiers
  const tokens = collectUnitTraitTokens(
    profile,
    ruleset.catalog,
    rosterFaction
  );
  const hasLopingDash = hasAnyIdOrName(
    tokens,
    ["ab_lopingdash"],
    ["loping dash"]
  );
  const sultanMorale = evaluateIronSultanateSideMoraleModifiers(
    evalState,
    ruleset,
    profile.side
  );
  const sideShaken =
    Boolean(evalState.sideState?.[profile.side]?.shaken) &&
    !sultanMorale.philosophySuppressesShakenRisky;
  const isRollForcedRisky =
    sideShaken ||
    unitHasSevereNerveDamage(profile, ruleset.catalog) ||
    Boolean(findOpposingMaddeningBuzzingBearer(evalState, ruleset, unitId)) ||
    Boolean(findOpposingDreadHarmonyBearer(evalState, ruleset, unitId)) ||
    Boolean(findOpposingLanxCiborumBearer(evalState, ruleset, unitId)) ||
    isUnitSufferingBlessedFlockGuidanceRisky(evalState, ruleset, unitId) ||
    Boolean(act?.taediumRiskyPending);
  const dashIsRisky = !hasLopingDash || isRollForcedRisky;

  const hasShroud = unitHasShroudOfBalak(profile, ruleset.catalog);
  const witchburnerNoDash = isWitchburnerDashBlocked(
    profile,
    virtualUnit,
    ruleset.catalog
  );
  const cherubNowBearer = findOpposingWrathfulCherubFaceBearer(
    evalState,
    ruleset,
    unitId
  );
  const hasStrong = unitHasStrong(profile, ruleset.catalog);
  const heavyShootLocked =
    Boolean(act && !act.refereeOverride && act.shootUsed && act.shootWasHeavy && !hasStrong);

  let dashBlockedReason: string | null = null;
  if (isDownOrStayingDown) {
    dashBlockedReason = "Unit is Down — choose Stand Up first.";
  } else if (hasShroud) {
    dashBlockedReason = "Shroud of Balak disables Dash.";
  } else if (witchburnerNoDash) {
    dashBlockedReason =
      "Dignified Conduct: Witchburner cannot take a Dash ACTION.";
  } else if (heavyShootLocked) {
    dashBlockedReason =
      "Fired HEAVY weapon/grenade without STRONG — cannot Dash afterward.";
  } else if (cherubNowBearer && !(act && act.dashPassed)) {
    dashBlockedReason = `Cower Before The Lord (≤1" [${cherubNowBearer.code}] Wrathful Cherub Face): cannot take Risky Dash while within 1".`;
  } else if (act && !act.refereeOverride && act.dashAttempted && !act.dashPassed) {
    dashBlockedReason = "Dash already attempted this activation.";
  }

  const zealousDash = evaluatePilgrimZealousDashPreview(
    evalState,
    ruleset,
    unitId,
    options?.toPoseOverride
  );
  const dashMods = computeDashRollModifiersInternal(evalState, ruleset, unitId);

  // Destination engagement check when toPoseOverride is provided
  const toPose = options?.toPoseOverride;
  let dashLeavesEngagementBlocked = false;
  let engagedDestKind: EngagedMoveDestinationKind | null = null;
  if (toPose && isEngagedAtStart && !ignoresEngagement) {
    engagedDestKind = classifyEngagedMoveDestination(
      evalState,
      ruleset,
      unitId,
      { x: toPose.x, y: toPose.y },
      toPose.z,
      typeof toPose.rot === "number" ? toPose.rot : virtualUnit.rot,
      engagedEnemies.map((e) => e.unitId)
    );
    const staysEngagedWithAllInitial = engagedEnemies.every((eng) => {
      const ep =
        evalState.rosters.south.profiles.find((p) => p.id === eng.unitId) ??
        evalState.rosters.north.profiles.find((p) => p.id === eng.unitId);
      const eu = evalState.units[eng.unitId];
      if (!ep || !eu) return true;
      const g2 = measureBaseEdgeGap2D(
        {
          center: { x: toPose.x, y: toPose.y },
          rot: typeof toPose.rot === "number" ? toPose.rot : virtualUnit.rot,
          base: profile.base,
        },
        { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
      ).gap2D;
      return (
        measureBaseEdgeGap3D(g2, toPose.z, eu.z) <=
        ruleset.movement.meleeRangeInches + 1e-4
      );
    });
    if (!staysEngagedWithAllInitial) {
      dashLeavesEngagementBlocked = true;
    }
  }

  const hasSlashingAttackDashRetreat = Boolean(
    evalState.activeActivation?.unitId === unitId &&
      evalState.activeActivation.appliedTriggers.includes("slashing_attack_active")
  );
  const dashCanLeaveEngagement =
    !isEngagedAtStart || ignoresEngagement || hasSlashingAttackDashRetreat;
  if (
    !dashBlockedReason &&
    requestedIntent === "dash" &&
    dashLeavesEngagementBlocked &&
    !hasSlashingAttackDashRetreat
  ) {
    dashBlockedReason =
      'Dash cannot be used to leave ≤1" engagement (use Retreat instead).';
  }
  if (
    !dashBlockedReason &&
    requestedIntent === "dash" &&
    isEngagedAtStart &&
    hasSlashingAttackDashRetreat &&
    toPose &&
    engagedDestKind === "invalid"
  ) {
    dashBlockedReason =
      'Slashing Attack Dash-Retreat must finish >1" from all enemy models.';
  }
  if (
    !dashBlockedReason &&
    requestedIntent === "dash" &&
    toPose &&
    zealousDash.applies &&
    zealousDash.candidateLegal === false
  ) {
    dashBlockedReason =
      zealousDash.candidateViolationReason ??
      "PILGRIM Zealous Dash destination illegal.";
  }

  const dashEligible = dashBlockedReason === null;
  const dashAllowanceInches =
    hasShroud || witchburnerNoDash || isDownOrStayingDown
      ? 0
      : core.rawDashAllowanceInches;

  // Difficult Terrain, Water, Golden Calf & Vertical / Mountaineer Kit
  const originPoint = {
    x: virtualUnit.x,
    y: virtualUnit.y,
    z: virtualUnit.z,
    rot: virtualUnit.rot,
  };
  const destPoint = toPose
    ? {
        x: roundCoord(toPose.x),
        y: roundCoord(toPose.y),
        z: roundCoord(toPose.z),
        rot:
          typeof toPose.rot === "number"
            ? roundCoord(toPose.rot)
            : virtualUnit.rot,
      }
    : originPoint;
  const goldenCalfMatch = findOpposingGoldenCalfAltarForMover(
    evalState,
    ruleset,
    profile,
    destPoint,
    originPoint
  );
  const goldenCalfDifficultApplied = Boolean(goldenCalfMatch);
  const baseIgnoresDifficultTerrain = unitIgnoresDifficultTerrain(
    profile,
    ruleset.catalog,
    rosterFaction,
    evalState
  );
  const ignoresDifficultTerrain = goldenCalfDifficultApplied
    ? false
    : baseIgnoresDifficultTerrain;
  const hasAbyssal = unitHasAbyssalArmour(profile, ruleset.catalog);
  const abyssalArmourWaterOpen =
    hasAbyssal && evalState.terrain.some((t) => isWaterTerrainPiece(t));
  const hasLev = unitHasHereticLevitate(profile, ruleset.catalog);
  const effFid = resolveUnitEffectiveFactionId(
    evalState,
    ruleset.catalog,
    profile
  );
  const effKws = resolveEffectiveUnitKeywords(
    evalState,
    ruleset.catalog,
    effFid,
    profile
  );
  const immuneToFallInjury = Boolean(
    profile.fly || effKws.has("FLYING") || hasLev
  );
  const hasMountaineerKit = unitHasMountaineerKitPassive(
    profile,
    ruleset.catalog
  );

  // Intent routing & validation (Move -> Retreat when engaged without exemption)
  let resolvedIntent: MoveEvaluationIntent = requestedIntent;
  let autoRoutedToRetreat = false;
  let intentAllowed = true;
  let intentBlockedReason: string | null = null;

  if (requestedIntent === "move") {
    if (isDownOrStayingDown) {
      intentAllowed = false;
      intentBlockedReason = "Unit is Down — choose Stand Up first.";
    } else if (heavyShootLocked) {
      intentAllowed = false;
      intentBlockedReason =
        "Fired HEAVY weapon without STRONG — cannot Move afterward.";
    } else if (isEngagedAtStart && !ignoresEngagement) {
      if (engagedDestKind === "stay_engaged_move") {
        resolvedIntent = "move";
        autoRoutedToRetreat = false;
      } else {
        resolvedIntent = "retreat";
        if (retreatLocked) {
          autoRoutedToRetreat = false;
          intentAllowed = false;
          intentBlockedReason = retreatLockReason;
        } else if (engagedDestKind === "invalid") {
          autoRoutedToRetreat = true;
          intentAllowed = false;
          intentBlockedReason =
            'Retreat must finish >1" from all enemy models.';
        } else {
          autoRoutedToRetreat = true;
          intentAllowed = core.standardAllowanceInches > 1e-4;
          if (!intentAllowed) {
            intentBlockedReason = "No Move/Retreat allowance remaining.";
          }
        }
      }
    }
  } else if (requestedIntent === "retreat") {
    if (isDownOrStayingDown) {
      intentAllowed = false;
      intentBlockedReason = "Unit is Down — choose Stand Up first.";
    } else if (!isEngagedAtStart) {
      intentAllowed = false;
      intentBlockedReason = 'Not engaged ≤1" with any enemy.';
    } else if (retreatLocked) {
      intentAllowed = false;
      intentBlockedReason = retreatLockReason;
    } else if (toPose && engagedDestKind && engagedDestKind !== "retreat") {
      intentAllowed = false;
      intentBlockedReason = 'Retreat must finish >1" from all enemy models.';
    }
  } else if (requestedIntent === "dash") {
    if (!dashEligible) {
      intentAllowed = false;
      intentBlockedReason = dashBlockedReason;
    } else if (!isEngagedAtStart || ignoresEngagement) {
      intentAllowed = true;
    } else if (!toPose) {
      // Engaged unit without Grand Anchorite / Unstoppable / Elitist cannot Dash out of engagement
      intentAllowed = false;
      intentBlockedReason =
        'Dash cannot be used to leave ≤1" engagement (use Retreat instead).';
    }
  } else if (requestedIntent === "charge") {
    if (isDownOrStayingDown) {
      intentAllowed = false;
      intentBlockedReason = "Unit is Down — choose Stand Up first.";
    } else if (heavyShootLocked) {
      intentAllowed = false;
      intentBlockedReason =
        "Fired HEAVY weapon without STRONG — cannot Charge afterward.";
    } else if (isEngagedAtStart && !ignoresEngagement) {
      intentAllowed = false;
      intentBlockedReason = 'Already engaged ≤1" with an enemy.';
    }
  }

  const retreatAllowanceInches = core.standardAllowanceInches;
  const activeAllowanceInches = !intentAllowed
    ? 0
    : resolvedIntent === "dash"
    ? dashAllowanceInches
    : resolvedIntent === "charge"
    ? core.chargeAllowanceInches
    : resolvedIntent === "retreat"
    ? retreatAllowanceInches
    : core.standardAllowanceInches;

  return {
    unitId,
    originPose: originPoint,
    requestedIntent,
    resolvedIntent,
    autoRoutedToRetreat,
    baseCatalogMoveInches: core.charBreakdown.charBaseInches,
    effectiveMoveCharacteristicInches:
      core.charBreakdown.effectiveMoveCharacteristicInches,
    blessedMillstoneDeltaInches: core.millstoneDelta,
    bannerOfDesertWindPenaltyInches: core.bannerPenalty,
    bannerOfDesertWindBearerCode: liveBannerBearer?.code ?? null,
    standUpHalved: core.standUpHalved,
    moveModifiers,
    standardAllowanceInches: core.standardAllowanceInches,
    retreatAllowanceInches,
    rawDashAllowanceInches: core.rawDashAllowanceInches,
    dashAllowanceInches,
    dashEligible,
    dashBlockedReason,
    dashCanLeaveEngagement,
    dashLeavesEngagementBlocked,
    dashFixedOverride: core.dashFixedOverride,
    dashIsRisky,
    hasLopingDash,
    dashDiceMod: dashMods.diceMod,
    dashBadges: dashMods.badges,
    zealousDash,
    chargeBonusSpec: core.chargeSpec,
    chargeAllowanceInches: core.chargeAllowanceInches,
    chargeMaxAllowanceInches: core.chargeMaxAllowanceInches,
    maxThreatReachInches: core.maxThreatReachInches,
    canBlindChargeWithoutLoS: unitCanBlindChargeWithoutLoS(
      profile,
      ruleset.catalog
    ),
    baseIgnoresDifficultTerrain,
    ignoresDifficultTerrain,
    goldenCalfDifficultApplied,
    abyssalArmourWaterOpen,
    autoPassClimbAndJump: hasLev,
    immuneToFallInjury,
    hasMountaineerKit,
    engagedEnemies,
    isEngagedAtStart,
    ignoresEngagement,
    exemptEngagementEnemyIds,
    retreatLocked,
    retreatLockReason,
    intentAllowed,
    intentBlockedReason,
    activeAllowanceInches,
  };
}

export function computeStandardMoveAllowance(
  profile: UnitProfile,
  stoodUpFromDown: boolean,
  isDownOrStayingDown = false,
  catalog?: RulesetCatalog,
  state?: MatchState | null,
  ruleset?: RulesetConstants
): number {
  const rs =
    ruleset ??
    (catalog ? { ...v1_0Ruleset, catalog } : v1_0Ruleset);
  if (state && state.units[profile.id]) {
    return evaluateMove(state, profile.id, {
      ruleset: rs,
      intent: "move",
      stoodUpFromDown,
      isDownOrStayingDown,
    }).standardAllowanceInches;
  }
  return evaluateProfileMoveAllowancesCore({
    profile,
    uState: state?.units?.[profile.id],
    state,
    ruleset: rs,
    stoodUpFromDown,
    isDownOrStayingDown,
  }).standardAllowanceInches;
}

export function computeDashMoveAllowance(
  profile: UnitProfile,
  ruleset: RulesetConstants,
  stoodUpFromDown: boolean,
  rosterFaction?: string,
  isDownOrStayingDown = false,
  state?: MatchState | null
): number {
  if (state && state.units[profile.id]) {
    return evaluateMove(state, profile.id, {
      ruleset,
      intent: "dash",
      stoodUpFromDown,
      isDownOrStayingDown,
    }).rawDashAllowanceInches;
  }
  return evaluateProfileMoveAllowancesCore({
    profile,
    uState: state?.units?.[profile.id],
    state,
    ruleset,
    rosterFaction,
    stoodUpFromDown,
    isDownOrStayingDown,
  }).rawDashAllowanceInches;
}

export function computeChargeMoveAllowance(
  profile: UnitProfile,
  ruleset: RulesetConstants,
  stoodUpFromDown: boolean,
  bonusRollD6OrD3: number | null,
  isDownOrStayingDown = false,
  state?: MatchState | null
): number {
  const effectiveRoll = bonusRollD6OrD3 ?? 1;
  if (state && state.units[profile.id]) {
    return evaluateMove(state, profile.id, {
      ruleset,
      intent: "charge",
      stoodUpFromDown,
      isDownOrStayingDown,
      chargeBonusRoll: effectiveRoll,
    }).chargeAllowanceInches;
  }
  return evaluateProfileMoveAllowancesCore({
    profile,
    uState: state?.units?.[profile.id],
    state,
    ruleset,
    stoodUpFromDown,
    isDownOrStayingDown,
    chargeBonusRoll: effectiveRoll,
  }).chargeAllowanceInches;
}

export function computeUnitMaxThreatReachInches(
  profile: UnitProfile,
  uState: UnitState,
  ruleset: RulesetConstants,
  state?: MatchState | null
): number {
  if (state && state.units[profile.id]) {
    return evaluateMove(state, profile.id, {
      ruleset,
      intent: "charge",
    }).maxThreatReachInches;
  }
  return evaluateProfileMoveAllowancesCore({
    profile,
    uState,
    state,
    ruleset,
    stoodUpFromDown: false,
    isDownOrStayingDown: false,
  }).maxThreatReachInches;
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
  /** True when RAW v1.1 (p. 18) permits declaring this enemy as the Charge target. */
  eligible: boolean;
  /** Human-readable reason when `eligible === false` (e.g. `Blocked by interposing [HT1]`). */
  ineligibleReason: string | null;
  /** True when the charger lacked initial 2.5D LoS to this enemy, but it interposes on a visible enemy's shortest route (p. 18). */
  legalViaInterposingRedirect?: boolean;
  interposingScreens: { unitId: string; code: string; name: string; minGap3D: number }[];
}

export interface TemporalAssassinActivationState {
  active: boolean;
  target2Id: string | null;
  weaponId: string | null;
  weaponSlotKey: string | null;
  phase2Active: boolean;
  completed: boolean;
}

export function getTemporalAssassinActivationState(
  act: MatchState["activeActivation"] | null | undefined
): TemporalAssassinActivationState {
  if (!act) {
    return {
      active: false,
      target2Id: null,
      weaponId: null,
      weaponSlotKey: null,
      phase2Active: false,
      completed: false,
    };
  }
  let target2Id: string | null = null;
  let weaponId: string | null = null;
  let weaponSlotKey: string | null = null;
  let phase2Active = false;
  let completed = false;
  for (const trig of act.appliedTriggers) {
    if (trig.startsWith("temporal_assassin_target2:")) {
      target2Id = trig.slice("temporal_assassin_target2:".length) || null;
    } else if (trig.startsWith("temporal_assassin_weapon:")) {
      weaponId = trig.slice("temporal_assassin_weapon:".length) || null;
    } else if (trig.startsWith("temporal_assassin_weapon_slot:")) {
      weaponSlotKey = trig.slice("temporal_assassin_weapon_slot:".length) || null;
    } else if (trig.startsWith("temporal_assassin_phase2:")) {
      phase2Active = true;
    } else if (trig === "temporal_assassin_completed") {
      completed = true;
    }
  }
  return {
    active: Boolean(target2Id) && !completed,
    target2Id,
    weaponId,
    weaponSlotKey,
    phase2Active,
    completed,
  };
}

export function evaluateChargeTargetCandidates(
  state: MatchState,
  ruleset: RulesetConstants,
  chargerId: string,
  opts?: { nonInterposingTargetIds?: readonly string[] }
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

  const chargeMoveEval = evaluateMove(state, chargerId, {
    ruleset,
    intent: "charge",
  });
  const canBlindCharge = chargeMoveEval.canBlindChargeWithoutLoS;
  const alreadyEngagedLocked =
    chargeMoveEval.isEngagedAtStart && !chargeMoveEval.ignoresEngagement;
  const effHeight = getEffectiveSilhouetteHeight(
    charger,
    cState,
    ruleset.statusFlags
  );

  const chargeLoSOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [charger.id]
  );

  interface RawChargeCandidate {
    targetId: string;
    code: string;
    name: string;
    gap2D: number;
    gap3D: number;
    losStatus: LoSStatus;
    within12Inches: boolean;
    isVisible: boolean;
    interposingScreens: {
      unitId: string;
      code: string;
      name: string;
      minGap3D: number;
      encounterDist: number;
    }[];
  }

  const rawList: RawChargeCandidate[] = [];

  const traceInterposingScreensForEnemy = (enemy: {
    profile: UnitProfile;
    state: UnitState;
  }) => {
    let routePts: Point2D[] = [
      { x: cState.x, y: cState.y },
      { x: enemy.state.x, y: enemy.state.y },
    ];
    let routeZs: number[] = [cState.z, enemy.state.z];
    if (!charger.fly) {
      const routeEval = evaluateMovePath3D({
        rawPoints: routePts,
        startZ: cState.z,
        rot: cState.rot,
        base: charger.base,
        effHeight,
        maxMove: maxCharge + 4,
        effectiveMoveCharacteristic: maxCharge + 4,
        preferredTargetZ: enemy.state.z,
        fly: false,
        ignoreDifficultTerrain: chargeMoveEval.ignoresDifficultTerrain,
        autoSnapZ: true,
        clampToMove: false,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: [],
        board: state.board,
      });
      if (routeEval.clampedPath.length >= 2) {
        routePts = routeEval.clampedPath;
        routeZs = routeEval.clampedPath.map((pt, idx) => {
          if (idx === 0) return cState.z;
          if (idx === routeEval.clampedPath.length - 1) return enemy.state.z;
          return roundCoord(
            getTerrainFloorAtPoint(
              pt,
              state.terrain,
              ruleset.movement.impassableTag || "impassable"
            )
          );
        });
      }
    }

    const chargerMaxR = Math.max(
      getBaseRadiiInches(charger.base).rx,
      getBaseRadiiInches(charger.base).ry
    );
    const nonInterposingSet = new Set(opts?.nonInterposingTargetIds ?? []);
    const otherRadii = activeEnemies
      .filter(
        (o) => o.profile.id !== enemy.profile.id && !nonInterposingSet.has(o.profile.id)
      )
      .map((o) => ({
        other: o,
        maxR: Math.max(
          getBaseRadiiInches(o.profile.base).rx,
          getBaseRadiiInches(o.profile.base).ry
        ),
      }));

    const screenMap = new Map<
      string,
      { minGap3D: number; encounterDist: number }
    >();
    let accumDist = 0;
    let reachedTargetContact = false;

    for (let segIdx = 0; segIdx < routePts.length - 1 && !reachedTargetContact; segIdx++) {
      const a = routePts[segIdx];
      const b = routePts[segIdx + 1];
      const zA = routeZs[segIdx] ?? cState.z;
      const zB = routeZs[segIdx + 1] ?? enemy.state.z;
      const segLen = distance2D(a, b);
      const steps = Math.max(6, Math.min(28, Math.ceil(segLen * 3)));

      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const candPos: Point2D = {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        };
        const candZ = zA + (zB - zA) * t;
        const alongDist = accumDist + segLen * t;

        const distToTarget2D = measureBaseEdgeGap2D(
          { center: candPos, rot: cState.rot, base: charger.base },
          {
            center: { x: enemy.state.x, y: enemy.state.y },
            rot: enemy.state.rot,
            base: enemy.profile.base,
          },
          32
        ).gap2D;
        const distToTarget3D = measureBaseEdgeGap3D(
          distToTarget2D,
          candZ,
          enemy.state.z
        );

        if (distToTarget3D <= 0.05) {
          reachedTargetContact = true;
          break;
        }

        if (distToTarget3D > 0.15) {
          for (const entry of otherRadii) {
            const { other, maxR } = entry;
            const fastDist = distance2D(candPos, other.state);
            if (fastDist - chargerMaxR - maxR > meleeRange + 0.1) continue;
            const g2 = measureBaseEdgeGap2D(
              { center: candPos, rot: cState.rot, base: charger.base },
              {
                center: { x: other.state.x, y: other.state.y },
                rot: other.state.rot,
                base: other.profile.base,
              },
              32
            ).gap2D;
            const g3 = measureBaseEdgeGap3D(g2, candZ, other.state.z);
            if (g3 <= meleeRange - 1e-3 && g3 < distToTarget3D - 0.05) {
              const prev = screenMap.get(other.profile.id);
              if (!prev) {
                screenMap.set(other.profile.id, {
                  minGap3D: g3,
                  encounterDist: alongDist,
                });
              } else if (g3 < prev.minGap3D) {
                prev.minGap3D = g3;
              }
            }
          }
        }
      }
      accumDist += segLen;
    }

    return [...screenMap.entries()]
      .sort((a, b) => a[1].encounterDist - b[1].encounterDist || a[1].minGap3D - b[1].minGap3D)
      .map(([screenId, info]) => {
        const sp = activeEnemies.find((e) => e.profile.id === screenId)!;
        return {
          unitId: screenId,
          code: sp.profile.code,
          name: sp.profile.name,
          minGap3D: roundCoord(info.minGap3D),
          encounterDist: info.encounterDist,
        };
      });
  };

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

    const isVisible = los.status !== "BLOCKED" || canBlindCharge;
    const within12Inches = los.gap3D <= maxCharge + 1e-4;

    // Only trace 2.5D interposer routes for visible enemies within 12" (invisible interposers are traced lazily in Pass 2)
    const screens =
      within12Inches && isVisible
        ? traceInterposingScreensForEnemy(enemy)
        : [];

    rawList.push({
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

  // Pass 2 (Rulebook p. 18 — Interposing Enemy Models):
  // If a visible enemy E within 12" has its shortest route obstructed within 1" by interposing enemy I
  // (also within 12"), E is ineligible and I becomes a legal Charge target even without initial 2.5D LoS.
  const redirectedInterposerIds = new Set<string>();
  const rawById = new Map(rawList.map((r) => [r.targetId, r]));
  const lazyTracedIds = new Set<string>();
  for (const cand of rawList) {
    if (!cand.within12Inches || !cand.isVisible || cand.interposingScreens.length === 0) {
      continue;
    }
    for (const scr of cand.interposingScreens) {
      const scrCand = rawById.get(scr.unitId);
      if (!scrCand || !scrCand.within12Inches) continue;
      if (!scrCand.isVisible && !lazyTracedIds.has(scr.unitId)) {
        lazyTracedIds.add(scr.unitId);
        const scrEnemy = activeEnemies.find((e) => e.profile.id === scr.unitId);
        if (scrEnemy) {
          scrCand.interposingScreens = traceInterposingScreensForEnemy(scrEnemy);
        }
      }
      if (scrCand.interposingScreens.length === 0) {
        redirectedInterposerIds.add(scr.unitId);
        break;
      }
    }
  }

  const out: ChargeTargetCandidate[] = rawList.map((r) => {
    const cleanScreens = r.interposingScreens.map(
      ({ unitId, code, name, minGap3D }) => ({ unitId, code, name, minGap3D })
    );
    const legalViaInterposingRedirect =
      !alreadyEngagedLocked &&
      !r.isVisible &&
      r.within12Inches &&
      cleanScreens.length === 0 &&
      redirectedInterposerIds.has(r.targetId);

    let eligible = true;
    let ineligibleReason: string | null = null;
    if (alreadyEngagedLocked) {
      eligible = false;
      ineligibleReason = 'Already engaged ≤1" with an enemy.';
    } else if (!r.within12Inches) {
      eligible = false;
      ineligibleReason = 'Beyond 12" Charge range.';
    } else if (!r.isVisible && !legalViaInterposingRedirect) {
      eligible = false;
      ineligibleReason = "No 2.5D Line of Sight.";
    } else if (cleanScreens.length > 0) {
      eligible = false;
      ineligibleReason = `Blocked by interposing [${cleanScreens[0].code}]`;
    }

    return {
      targetId: r.targetId,
      code: r.code,
      name: r.name,
      gap2D: r.gap2D,
      gap3D: r.gap3D,
      losStatus: r.losStatus,
      within12Inches: r.within12Inches,
      isVisible: r.isVisible,
      eligible,
      ineligibleReason,
      ...(legalViaInterposingRedirect ? { legalViaInterposingRedirect: true } : {}),
      interposingScreens: cleanScreens,
    };
  });

  return out.sort(
    (a, b) =>
      Number(b.eligible) - Number(a.eligible) ||
      a.gap3D - b.gap3D ||
      a.targetId.localeCompare(b.targetId)
  );
}

/* ============================================================================
 * RAW v1.1 Target-Locked Charge Destination Resolver (Rulebook pp. 18, 22)
 * ========================================================================== */

export interface ResolveLockedChargeInput {
  state: MatchState;
  ruleset: RulesetConstants;
  chargerId: string;
  targetUnitId: string;
  chargeBudget: number;
  desiredPos?: Point2D | null;
  desiredZ?: number | null;
  desiredRot?: number | null;
  preferClimbDown?: boolean;
  ignoreDifficultTerrain?: boolean;
  terrainOverride?: readonly TerrainPiece[];
}

export interface ResolvedLockedChargeResult {
  ok: boolean;
  reason?: string;
  landingPos: Point2D;
  landingZ: number;
  rot: number;
  spentInches: number;
  firstContactCost?: number;
  slidArcCost?: number;
  isRimSlide?: boolean;
  gapToTarget3D: number;
  gapToTarget2D: number;
  chargeSucceeded: boolean;
  shortByInches: number;
  isRimSlideMultiCharge: boolean;
  isDivingCharge: boolean;
  engagedEnemyIds: string[];
  evalPath: EvaluatedMovePath3D | null;
}

/**
 * Shared ruleset helper that constructs the effective movement terrain array for `unit`:
 * - Strips `"difficult"` from water terrain pieces when `Abyssal Armour` applies.
 * - Appends dynamic `3"` Difficult Terrain overlays around opposing `Golden Calf Altar` bearers.
 * Returns `state.terrain` (exact reference, zero allocation) when no dynamic override applies.
 */
export function buildEffectiveMoveTerrainForUnit(
  state: MatchState,
  unit: UnitProfile,
  ruleset: RulesetConstants,
  moveEval?: { abyssalArmourWaterOpen?: boolean } | null
): TerrainPiece[] {
  const abyssalWaterOpen =
    moveEval?.abyssalArmourWaterOpen ??
    (unitHasAbyssalArmour(unit, ruleset.catalog) &&
      state.terrain.some((t) => isWaterTerrainPiece(t)));
  const goldenCalfOverlays = buildGoldenCalfAltarDifficultTerrainOverlays(
    state,
    ruleset,
    unit.side
  );
  if (!abyssalWaterOpen && goldenCalfOverlays.length === 0) {
    return state.terrain;
  }
  const baseTerrain = abyssalWaterOpen
    ? state.terrain.map((t) =>
        isWaterTerrainPiece(t)
          ? { ...t, tags: t.tags.filter((tag) => tag !== "difficult") }
          : t
      )
    : state.terrain;
  return goldenCalfOverlays.length > 0
    ? [...baseTerrain, ...goldenCalfOverlays]
    : baseTerrain;
}

export function resolveLockedChargeDestination(
  input: ResolveLockedChargeInput
): ResolvedLockedChargeResult {
  const { state, ruleset, chargerId, targetUnitId, chargeBudget } = input;
  const charger =
    state.rosters.south.profiles.find((p) => p.id === chargerId) ??
    state.rosters.north.profiles.find((p) => p.id === chargerId);
  const cState = state.units[chargerId];
  const target =
    state.rosters.south.profiles.find((p) => p.id === targetUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === targetUnitId);
  const tState = state.units[targetUnitId];

  if (!charger || !cState || !target || !tState) {
    return {
      ok: false,
      reason: "Charger or declared Charge target not found on battlefield.",
      landingPos: cState ? { x: cState.x, y: cState.y } : { x: 0, y: 0 },
      landingZ: cState?.z ?? 0,
      rot: cState?.rot ?? 0,
      spentInches: 0,
      gapToTarget3D: 99,
      gapToTarget2D: 99,
      chargeSucceeded: false,
      shortByInches: 99,
      isRimSlideMultiCharge: false,
      isDivingCharge: false,
      engagedEnemyIds: [],
      evalPath: null,
    };
  }

  const oppSide: Side = charger.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches;
  const rot = normalizeDegrees(input.desiredRot ?? cState.rot);
  const effHeight = getEffectiveSilhouetteHeight(
    charger,
    cState,
    ruleset.statusFlags
  );
  const terrain =
    input.terrainOverride ??
    buildEffectiveMoveTerrainForUnit(state, charger, ruleset);
  const ignoreDifficultTerrain =
    input.ignoreDifficultTerrain ??
    evaluateMove(state, chargerId, { ruleset, intent: "charge" })
      .ignoresDifficultTerrain;

  const blockers: UnitFootprint3D[] = [];
  for (const side of ["south", "north"] as const) {
    for (const p of state.rosters[side].profiles) {
      if (p.id === chargerId) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      blockers.push({
        id: p.id,
        side: p.side,
        center: { x: u.x, y: u.y },
        rot: u.rot,
        base: p.base,
        z: u.z,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
      });
    }
  }

  const activeEnemies = state.rosters[oppSide].profiles
    .map((p) => ({ profile: p, state: state.units[p.id] }))
    .filter(
      (x): x is { profile: UnitProfile; state: UnitState } =>
        Boolean(x.state) && !isUnitNonBlocking(x.state, ruleset.statusFlags)
    );

  const supX = baseSupportRadiusInWorldDir(rot, charger.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, charger.base, { x: 0, y: 1 });

  const isPoseValid = (pos: Point2D, z: number): boolean => {
    if (
      pos.x < supX - 1e-3 ||
      pos.x > state.board.width - supX + 1e-3 ||
      pos.y < supY - 1e-3 ||
      pos.y > state.board.height - supY + 1e-3
    ) {
      return false;
    }
    if (
      !isFootprintCleanAgainstSunkenTrenches(
        { center: pos, rot, base: charger.base },
        z,
        terrain,
        ruleset.movement.trenchTag
      )
    ) {
      return false;
    }
    for (const b of blockers) {
      if (Math.abs(b.z - z) >= 2.0) continue;
      if (
        areBasesOverlapping2D(
          { center: pos, rot, base: charger.base },
          { center: b.center, rot: b.rot, base: b.base }
        )
      ) {
        return false;
      }
    }
    return true;
  };

  const measureEngagedEnemies = (pos: Point2D, z: number): string[] => {
    const out: string[] = [];
    for (const e of activeEnemies) {
      const g2 = measureBaseEdgeGap2D(
        { center: pos, rot, base: charger.base },
        {
          center: { x: e.state.x, y: e.state.y },
          rot: e.state.rot,
          base: e.profile.base,
        }
      ).gap2D;
      if (measureBaseEdgeGap3D(g2, z, e.state.z) <= meleeRange + 1e-4) {
        out.push(e.profile.id);
      }
    }
    return out;
  };

  const temporalAct =
    state.activeActivation?.unitId === chargerId
      ? getTemporalAssassinActivationState(state.activeActivation)
      : null;
  const defaultExemptIds =
    temporalAct?.active && temporalAct.target2Id
      ? [targetUnitId, temporalAct.target2Id]
      : [targetUnitId];

  const evaluateRawPoints = (
    rawPoints: Point2D[],
    opts?: {
      preferredTargetZ?: number | null;
      exemptIds?: string[];
      maxMoveOverride?: number;
    }
  ) => {
    const ev = evaluateMovePath3D({
      rawPoints,
      startZ: cState.z,
      rot,
      base: charger.base,
      effHeight,
      maxMove: opts?.maxMoveOverride ?? chargeBudget,
      effectiveMoveCharacteristic: chargeBudget,
      preferredTargetZ: opts?.preferredTargetZ ?? tState.z,
      preferClimbDown: input.preferClimbDown,
      fly: charger.fly,
      ignoreDifficultTerrain,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [...terrain],
      movementRules: ruleset.movement,
      blockers,
      board: state.board,
      enemyEngagementBuffer: {
        opposingSide: oppSide,
        bufferInches: meleeRange,
        exemptUnitIds: opts?.exemptIds ?? defaultExemptIds,
      },
    });
    const lp = { x: roundCoord(ev.landingPos.x), y: roundCoord(ev.landingPos.y) };
    const lz = roundCoord(ev.landingZ);
    const valid = isPoseValid(lp, lz);
    const g2 = measureBaseEdgeGap2D(
      { center: lp, rot, base: charger.base },
      { center: { x: tState.x, y: tState.y }, rot: tState.rot, base: target.base }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, lz, tState.z);
    return {
      ev,
      landingPos: lp,
      landingZ: lz,
      valid,
      gap2D: roundCoord(g2),
      gap3D: roundCoord(g3),
      spentInches: roundCoord(ev.clampedEffectiveDist),
      engagedEnemyIds: measureEngagedEnemies(lp, lz),
    };
  };

  // Step A: Trace canonical shortest route directly toward target `T`
  const directEval = evaluateRawPoints(
    [
      { x: cState.x, y: cState.y },
      { x: tState.x, y: tState.y },
    ],
    { preferredTargetZ: tState.z }
  );

  // Also test exact 0.00" base-contact rim points along the approach direction (and tiny fan around it
  // in case a corner/ally slightly clips the exact center-to-center ray)
  const approachVec = {
    x: cState.x - tState.x,
    y: cState.y - tState.y,
  };
  const baseApproachAngle = Math.atan2(approachVec.y, approachVec.x);
  const cRadii = getBaseRadiiInches(charger.base);
  const tRadii = getBaseRadiiInches(target.base);
  const contactDistApprox = Math.max(cRadii.rx, cRadii.ry) + Math.max(tRadii.rx, tRadii.ry) + 0.015;

  let bestCanonical = directEval;
  if (!(bestCanonical.valid && bestCanonical.gap3D <= 0.06)) {
    const fanDegs = [0, 12, -12, 26, -26];
    for (const deg of fanDegs) {
      const ang = baseApproachAngle + (deg * Math.PI) / 180;
      const candPt: Point2D = {
        x: roundCoord(tState.x + Math.cos(ang) * contactDistApprox),
        y: roundCoord(tState.y + Math.sin(ang) * contactDistApprox),
      };
      const candEval = evaluateRawPoints(
        [{ x: cState.x, y: cState.y }, candPt],
        { preferredTargetZ: tState.z }
      );
      if (!candEval.valid) continue;
      const candInContact = candEval.gap3D <= 0.06;
      const bestInContact = bestCanonical.valid && bestCanonical.gap3D <= 0.06;

      if (!bestCanonical.valid) {
        bestCanonical = candEval;
      } else if (candInContact && bestInContact) {
        if (candEval.spentInches < bestCanonical.spentInches - 0.02) {
          bestCanonical = candEval;
        }
      } else if (candInContact && !bestInContact) {
        bestCanonical = candEval;
      } else if (
        !bestInContact &&
        candEval.gap3D < bestCanonical.gap3D - 0.02
      ) {
        bestCanonical = candEval;
      }
      if (bestCanonical.valid && bestCanonical.gap3D <= 0.06 && deg === 0) {
        break;
      }
    }
  }

  // Step B: Check RAW v1.1 legal exceptions / continuations for explicit `desiredPos`:
  // 1) Diving Charge (p. 22): >= 3.0" Jump Down landing within 1.0" of target `T`
  // 2) Continuous 0.00" Base-Contact Rim-Slide (p. 18): after reaching initial shortest-route
  //    0.00" contact (`firstContactCost`), allow sliding continuously CW or CCW along T's 0.00"
  //    contact ring up to `remainingBudget = chargeBudget - firstContactCost`, clamping cleanly
  //    against impassable walls, non_standable barriers, board edges, unit overlaps, sunken-trench
  //    rim straddles, and untraversable elevation cliffs. Supports both single-target positioning
  //    wraps AND `Suicidal Bravery` multi-enemy tags in one unified continuous solver.
  const minDiveDrop =
    ruleset.movement.divingChargeMinDropInches ??
    ruleset.movement.fallMinDropInches ??
    3.0;

  if (input.desiredPos) {
    const desiredPt: Point2D = {
      x: roundCoord(input.desiredPos.x),
      y: roundCoord(input.desiredPos.y),
    };

    // Exception 1: Diving Charge (>= 3.0" drop within 1.0" of declared target T)
    const desiredEval = evaluateRawPoints(
      [{ x: cState.x, y: cState.y }, desiredPt],
      { preferredTargetZ: input.desiredZ ?? tState.z }
    );
    const dropInches = roundCoord(cState.z - desiredEval.landingZ);
    if (
      desiredEval.valid &&
      dropInches >= minDiveDrop - 1e-4 &&
      desiredEval.gap3D <= meleeRange + 1e-4
    ) {
      return {
        ok: true,
        landingPos: desiredEval.landingPos,
        landingZ: desiredEval.landingZ,
        rot,
        spentInches: desiredEval.spentInches,
        firstContactCost: desiredEval.spentInches,
        slidArcCost: 0,
        isRimSlide: false,
        gapToTarget3D: desiredEval.gap3D,
        gapToTarget2D: desiredEval.gap2D,
        chargeSucceeded: true,
        shortByInches: 0,
        isRimSlideMultiCharge: false,
        isDivingCharge: true,
        engagedEnemyIds: desiredEval.engagedEnemyIds,
        evalPath: desiredEval.ev,
      };
    }

    // Unified Continuous 0.00" Base-Contact Rim-Slide (single-target + Suicidal Bravery multi-charge)
    const firstContactPos = bestCanonical.landingPos;
    const firstContactZ = bestCanonical.landingZ;
    const firstContactCost = bestCanonical.spentInches;
    const remainingBudget = roundCoord(chargeBudget - firstContactCost);
    const distDesiredToTargetCenter = distance2D(desiredPt, {
      x: tState.x,
      y: tState.y,
    });
    const distDesiredToFirstContact = distance2D(desiredPt, firstContactPos);

    // Preserve deterministic default when Sparring Bot, matchFuzzer, or a direct click targets the enemy center
    if (
      bestCanonical.valid &&
      bestCanonical.gap3D <= 0.08 &&
      remainingBudget > 0.02 &&
      distDesiredToTargetCenter > 0.15 &&
      distDesiredToFirstContact > 0.04
    ) {
      const startAngle = Math.atan2(
        firstContactPos.y - tState.y,
        firstContactPos.x - tState.x
      );
      const desiredAngle = Math.atan2(
        desiredPt.y - tState.y,
        desiredPt.x - tState.x
      );
      let deltaAngle = desiredAngle - startAngle;
      while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
      while (deltaAngle <= -Math.PI) deltaAngle += Math.PI * 2;

      if (Math.abs(deltaAngle) >= 0.02) {
        const impassableTag = ruleset.movement.impassableTag || "impassable";
        const difficultTag = ruleset.movement.difficultTag || "difficult";
        const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
        const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
        const openClimbMax = ruleset.movement.trenchFreeExitMaxInches ?? 3.0;
        const fallMinDrop = ruleset.movement.fallMinDropInches ?? 3.0;
        const minAreaOverlap =
          ruleset.movement.areaTerrainMinOverlapRatio ?? 0.5;
        const maxOverhang = Math.max(
          0,
          Math.min(1, ruleset.movement.maxLedgeOverhangRatio ?? 0.4)
        );
        const minSupportRatio = 1 - maxOverhang;

        const computeContactRingPointAtAngle = (theta: number): Point2D => {
          const cosT = Math.cos(theta);
          const sinT = Math.sin(theta);
          const rC = baseSupportRadiusInWorldDir(rot, charger.base, {
            x: -cosT,
            y: -sinT,
          });
          const rT = baseSupportRadiusInWorldDir(tState.rot, target.base, {
            x: cosT,
            y: sinT,
          });
          let dist = rC + rT + 0.004;
          for (let iter = 0; iter < 3; iter++) {
            const probe: Point2D = {
              x: tState.x + cosT * dist,
              y: tState.y + sinT * dist,
            };
            const g2 = measureBaseEdgeGap2D(
              { center: probe, rot, base: charger.base },
              {
                center: { x: tState.x, y: tState.y },
                rot: tState.rot,
                base: target.base,
              }
            ).gap2D;
            const err = g2 - 0.004;
            if (Math.abs(err) <= 0.002) break;
            dist = Math.max(0.05, dist - err);
          }
          return {
            x: roundCoord(tState.x + cosT * dist),
            y: roundCoord(tState.y + sinT * dist),
          };
        };

        const evaluateArcPoseAtAngle = (
          theta: number,
          prevZ: number
        ):
          | {
              ok: true;
              pt: Point2D;
              z: number;
              gap2D: number;
              gap3D: number;
            }
          | { ok: false } => {
          const pt = computeContactRingPointAtAngle(theta);
          if (
            pt.x < supX - 1e-3 ||
            pt.x > state.board.width - supX + 1e-3 ||
            pt.y < supY - 1e-3 ||
            pt.y > state.board.height - supY + 1e-3
          ) {
            return { ok: false };
          }

          const stackedFloors = getStackedWalkableFloorsAtPoint(
            pt,
            effHeight,
            terrain,
            ruleset.movement
          );
          const candidateFloors =
            stackedFloors.length > 0
              ? stackedFloors
              : [getTerrainFloorAtPoint(pt, terrain, impassableTag)];
          let candZ = candidateFloors[0];
          let bestFloorScore = Number.POSITIVE_INFINITY;
          for (const f of candidateFloors) {
            const score =
              Math.abs(f - prevZ) + Math.abs(f - tState.z) * 0.25;
            if (score < bestFloorScore) {
              bestFloorScore = score;
              candZ = f;
            }
          }
          candZ = roundCoord(candZ);

          const dz = candZ - prevZ;
          if (!charger.fly) {
            if (dz > openClimbMax + 1e-4) return { ok: false };
            if (dz < -(fallMinDrop - 1e-4)) return { ok: false };
          }

          const g2 = measureBaseEdgeGap2D(
            { center: pt, rot, base: charger.base },
            {
              center: { x: tState.x, y: tState.y },
              rot: tState.rot,
              base: target.base,
            }
          ).gap2D;
          const g3 = measureBaseEdgeGap3D(g2, candZ, tState.z);
          if (g3 > 0.09) return { ok: false };

          const fp = { center: pt, rot, base: charger.base };
          if (
            !isFootprintCleanAgainstSunkenTrenches(
              fp,
              candZ,
              terrain,
              ruleset.movement.trenchTag
            )
          ) {
            return { ok: false };
          }

          for (const b of blockers) {
            if (Math.abs(b.z - candZ) >= 2.0) continue;
            if (
              areBasesOverlapping2D(fp, {
                center: b.center,
                rot: b.rot,
                base: b.base,
              })
            ) {
              return { ok: false };
            }
          }

          for (const piece of terrain) {
            if (piece.points.length < 3) continue;
            if (piece.tags.includes("smoke")) continue;
            if (
              piece.undersideZ !== undefined &&
              candZ + effHeight <= piece.undersideZ + 1e-4
            ) {
              continue;
            }
            const isImp =
              piece.tags.includes(impassableTag) &&
              doesImpassableOrBarrierBlockAtZ(
                piece,
                candZ,
                effHeight,
                impassableTag
              );
            const isBar =
              isNonStandableBarrierPiece(piece) &&
              doesPieceSolidMassOverlapUnitZ(piece, candZ, effHeight);
            const isSheer =
              !piece.tags.some((t) => slopeTags.includes(t)) &&
              !piece.tags.includes("ladder") &&
              piece.floorZ > candZ + freeStep + 1e-4;
            if (!isImp && !isBar && !isSheer) continue;
            if (
              pointInPolygon(pt, piece.points) ||
              areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
            ) {
              return { ok: false };
            }
          }

          if (candZ > 0.05) {
            const sup = computeBaseSupportAtElevation(
              pt,
              rot,
              charger.base,
              candZ,
              terrain,
              ruleset.movement
            );
            if (sup.supportedRatio < minSupportRatio - 1e-3) {
              return { ok: false };
            }
          }

          return {
            ok: true,
            pt,
            z: candZ,
            gap2D: roundCoord(g2),
            gap3D: roundCoord(g3),
          };
        };

        const computeArcStepCost = (
          fromPt: Point2D,
          fromZ: number,
          toPt: Point2D,
          toZ: number
        ): { horiz: number; cost: number; inDifficult: boolean } => {
          const horiz = distance2D(fromPt, toPt);
          const dz = toZ - fromZ;
          const inDifficult =
            !ignoreDifficultTerrain &&
            !charger.fly &&
            terrain.some(
              (piece) =>
                piece.points.length >= 3 &&
                piece.tags.includes(difficultTag) &&
                Math.abs(piece.floorZ - toZ) <= freeStep + 1e-4 &&
                isBaseInAreaTerrain(
                  { center: toPt, rot, base: charger.base },
                  piece.points,
                  minAreaOverlap
                )
            );
          const horizCost = inDifficult ? horiz * 2 : horiz;
          const vertCost =
            !charger.fly && dz > freeStep + 1e-4 ? dz : 0;
          return { horiz, cost: horizCost + vertCost, inDifficult };
        };

        const avgRingR = Math.max(
          0.25,
          distance2D(firstContactPos, { x: tState.x, y: tState.y })
        );
        // Step size strictly <= 0.05" along the contact ring arc
        const stepRad = Math.min(0.045 / avgRingR, Math.abs(deltaAngle));
        const numSteps = Math.max(
          1,
          Math.ceil(Math.abs(deltaAngle) / Math.max(1e-4, stepRad))
        );
        const dTheta = deltaAngle / numSteps;

        let lastValidAngle = startAngle;
        let lastValidPos = firstContactPos;
        let lastValidZ = firstContactZ;
        let lastGap2D = bestCanonical.gap2D;
        let lastGap3D = bestCanonical.gap3D;
        let accumArcCost = 0;
        let accumHorizDist = 0;
        let traversedDifficultOnArc = false;
        let wasClampedOnArc = false;
        const arcWaypoints: Point2D[] = [firstContactPos];
        const arcSampledPoses: Array<{ pt: Point2D; z: number }> = [];

        for (let k = 1; k <= numSteps; k++) {
          const theta = startAngle + dTheta * k;
          const evPose = evaluateArcPoseAtAngle(theta, lastValidZ);
          if (!evPose.ok) {
            // Bisect between lastValidAngle and blocked theta for smooth flush clamping
            let lo = lastValidAngle;
            let hi = theta;
            let bestSub: {
              angle: number;
              pt: Point2D;
              z: number;
              gap2D: number;
              gap3D: number;
              horiz: number;
              cost: number;
              inDifficult: boolean;
            } | null = null;
            for (let iter = 0; iter < 6; iter++) {
              const mid = (lo + hi) * 0.5;
              const subEv = evaluateArcPoseAtAngle(mid, lastValidZ);
              if (subEv.ok) {
                const subStep = computeArcStepCost(
                  lastValidPos,
                  lastValidZ,
                  subEv.pt,
                  subEv.z
                );
                if (accumArcCost + subStep.cost <= remainingBudget + 1e-4) {
                  lo = mid;
                  bestSub = {
                    angle: mid,
                    pt: subEv.pt,
                    z: subEv.z,
                    gap2D: subEv.gap2D,
                    gap3D: subEv.gap3D,
                    horiz: subStep.horiz,
                    cost: subStep.cost,
                    inDifficult: subStep.inDifficult,
                  };
                } else {
                  hi = mid;
                }
              } else {
                hi = mid;
              }
            }
            if (bestSub) {
              accumArcCost += bestSub.cost;
              accumHorizDist += bestSub.horiz;
              if (bestSub.inDifficult) traversedDifficultOnArc = true;
              lastValidAngle = bestSub.angle;
              lastValidPos = bestSub.pt;
              lastValidZ = bestSub.z;
              lastGap2D = bestSub.gap2D;
              lastGap3D = bestSub.gap3D;
              arcWaypoints.push(bestSub.pt);
              arcSampledPoses.push({ pt: bestSub.pt, z: bestSub.z });
            }
            wasClampedOnArc = true;
            break;
          }

          const step = computeArcStepCost(
            lastValidPos,
            lastValidZ,
            evPose.pt,
            evPose.z
          );
          if (accumArcCost + step.cost > remainingBudget + 1e-4) {
            // Bisect between lastValidAngle and theta to consume exact remainingBudget
            let lo = lastValidAngle;
            let hi = theta;
            let bestSub: {
              angle: number;
              pt: Point2D;
              z: number;
              gap2D: number;
              gap3D: number;
              horiz: number;
              cost: number;
              inDifficult: boolean;
            } | null = null;
            for (let iter = 0; iter < 6; iter++) {
              const mid = (lo + hi) * 0.5;
              const subEv = evaluateArcPoseAtAngle(mid, lastValidZ);
              if (subEv.ok) {
                const subStep = computeArcStepCost(
                  lastValidPos,
                  lastValidZ,
                  subEv.pt,
                  subEv.z
                );
                if (accumArcCost + subStep.cost <= remainingBudget + 1e-4) {
                  lo = mid;
                  bestSub = {
                    angle: mid,
                    pt: subEv.pt,
                    z: subEv.z,
                    gap2D: subEv.gap2D,
                    gap3D: subEv.gap3D,
                    horiz: subStep.horiz,
                    cost: subStep.cost,
                    inDifficult: subStep.inDifficult,
                  };
                } else {
                  hi = mid;
                }
              } else {
                hi = mid;
              }
            }
            if (bestSub) {
              accumArcCost += bestSub.cost;
              accumHorizDist += bestSub.horiz;
              if (bestSub.inDifficult) traversedDifficultOnArc = true;
              lastValidAngle = bestSub.angle;
              lastValidPos = bestSub.pt;
              lastValidZ = bestSub.z;
              lastGap2D = bestSub.gap2D;
              lastGap3D = bestSub.gap3D;
              arcWaypoints.push(bestSub.pt);
              arcSampledPoses.push({ pt: bestSub.pt, z: bestSub.z });
            }
            wasClampedOnArc = true;
            break;
          }

          accumArcCost += step.cost;
          accumHorizDist += step.horiz;
          if (step.inDifficult) traversedDifficultOnArc = true;
          lastValidAngle = theta;
          lastValidPos = evPose.pt;
          lastValidZ = evPose.z;
          lastGap2D = evPose.gap2D;
          lastGap3D = evPose.gap3D;
          arcSampledPoses.push({ pt: evPose.pt, z: evPose.z });
          if (
            k === numSteps ||
            distance2D(arcWaypoints[arcWaypoints.length - 1], evPose.pt) >= 0.14
          ) {
            arcWaypoints.push(evPose.pt);
          }
        }

        if (accumHorizDist > 0.02) {
          const lastWp = arcWaypoints[arcWaypoints.length - 1];
          if (!lastWp || distance2D(lastWp, lastValidPos) > 1e-3) {
            arcWaypoints.push(lastValidPos);
          }
          const totalEffective = roundCoord(
            Math.min(chargeBudget, firstContactCost + accumArcCost)
          );
          const totalHoriz = roundCoord(
            bestCanonical.ev.horizLength + accumHorizDist
          );
          const baseClampedPath =
            bestCanonical.ev.clampedPath.length > 0
              ? bestCanonical.ev.clampedPath
              : [{ x: cState.x, y: cState.y }, firstContactPos];
          const mergedClampedPath = [
            ...baseClampedPath,
            ...arcWaypoints.slice(1),
          ];

          // Preserve dangerous terrain detection along the slid contact arc
          const dangerousEvents = [...bestCanonical.ev.dangerousTerrainEvents];
          const seenDangerIds = new Set(
            dangerousEvents.map((ev) => ev.terrainId)
          );
          const hazardTagSet = new Set(bestCanonical.ev.traversedHazardTags);
          for (const sample of arcSampledPoses) {
            const dEv = detectDangerousTerrainAtPosition({
              pos: sample.pt,
              z: sample.z,
              rot,
              base: charger.base,
              terrain,
              movementRules: ruleset.movement,
            });
            if (dEv && !seenDangerIds.has(dEv.terrainId)) {
              seenDangerIds.add(dEv.terrainId);
              dangerousEvents.push(dEv);
              const pieceTags =
                terrain.find((tp) => tp.id === dEv.terrainId)?.tags ?? [];
              for (const tag of pieceTags) hazardTagSet.add(tag);
            }
          }

          const mergedEvalPath: EvaluatedMovePath3D = {
            ...bestCanonical.ev,
            landingPos: lastValidPos,
            landingZ: lastValidZ,
            desiredEndZ: lastValidZ,
            horizLength: totalHoriz,
            effectiveMoveDist: totalEffective,
            clampedEffectiveDist: totalEffective,
            isClamped: wasClampedOnArc,
            overshoot: 0,
            clampedPath: mergedClampedPath,
            routedPath: mergedClampedPath,
            overshootPath: [],
            dangerousTerrainEvents: dangerousEvents,
            traversedHazardTags: Array.from(hazardTagSet),
            traversedDifficultPenalty:
              bestCanonical.ev.traversedDifficultPenalty ||
              traversedDifficultOnArc,
          };

          const engagedAtSlide = measureEngagedEnemies(
            lastValidPos,
            lastValidZ
          );
          return {
            ok: true,
            landingPos: lastValidPos,
            landingZ: lastValidZ,
            rot,
            spentInches: totalEffective,
            firstContactCost: roundCoord(firstContactCost),
            slidArcCost: roundCoord(accumArcCost),
            isRimSlide: true,
            gapToTarget3D: lastGap3D,
            gapToTarget2D: lastGap2D,
            chargeSucceeded: true,
            shortByInches: 0,
            isRimSlideMultiCharge: engagedAtSlide.some(
              (id) => id !== targetUnitId
            ),
            isDivingCharge: false,
            engagedEnemyIds: engagedAtSlide,
            evalPath: mergedEvalPath,
          };
        }
      }
    }
  }

  // Canonical shortest-route Charge result (either 0.00" contact, <= 1.0" engagement, or Failed Charge advance)
  const canonicalDrop = roundCoord(cState.z - bestCanonical.landingZ);
  const chargeSucceeded = bestCanonical.gap3D <= meleeRange + 1e-4;
  const shortByInches = chargeSucceeded
    ? 0
    : roundCoord(Math.max(0.1, bestCanonical.gap3D - meleeRange));

  return {
    ok: bestCanonical.valid,
    ...(bestCanonical.valid
      ? {}
      : { reason: "No standable position along shortest Charge route." }),
    landingPos: bestCanonical.landingPos,
    landingZ: bestCanonical.landingZ,
    rot,
    spentInches: bestCanonical.spentInches,
    firstContactCost: bestCanonical.spentInches,
    slidArcCost: 0,
    isRimSlide: false,
    gapToTarget3D: bestCanonical.gap3D,
    gapToTarget2D: bestCanonical.gap2D,
    chargeSucceeded,
    shortByInches,
    isRimSlideMultiCharge: false,
    isDivingCharge: chargeSucceeded && canonicalDrop >= minDiveDrop - 1e-4,
    engagedEnemyIds: bestCanonical.engagedEnemyIds,
    evalPath: bestCanonical.ev,
  };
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
  //     (when Warlock is in Base Court with `Mortal Suffering` and < 6 Sin, converts to +1 SIN MARKER on the Warlock).
  const barbedWarlock = findOpposingBarbedEmbraceWarlock(
    state,
    ruleset,
    profile,
    u
  );
  if (barbedWarlock) {
    const oppSide: Side = profile.side === "south" ? "north" : "south";
    const warlockProf = state.rosters[oppSide].profiles.find(
      (p) => p.id === barbedWarlock.unitId
    );
    const warlockU = state.units[barbedWarlock.unitId];
    const warlockFid = warlockProf
      ? resolveUnitEffectiveFactionId(state, ruleset.catalog, warlockProf)
      : null;
    const maxSin = ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
    const usesCourtMortalSuffering = Boolean(
      warlockProf &&
        warlockU &&
        warlockFid === "fc_courtofthesevenheadedserpent" &&
        (warlockU.markers.sin ?? 0) < maxSin
    );
    if (usesCourtMortalSuffering) {
      hooks.push({
        key: "barbed_embrace_tick",
        kind: "apply_marker",
        label: `+1 Sin (Barbed Embrace · Mortal Suffering → [${barbedWarlock.code}])`,
        detail: `Activated within 1" of Court Goetic Warlock [${barbedWarlock.code}]: Mortal Suffering converts +1 Blood into +1 SIN MARKER on [${barbedWarlock.code}].`,
        markerDelta: { unitId: barbedWarlock.unitId, markerId: "sin", delta: 1 },
        applied: appliedSet.has("barbed_embrace_tick") || alreadyStartedThisTurn,
      });
    } else {
      hooks.push({
        key: "barbed_embrace_tick",
        kind: "apply_marker",
        label: `+1 Blood (Barbed Embrace · ≤1" [${barbedWarlock.code}])`,
        detail: `Activated within 1" of enemy Goetic Warlock [${barbedWarlock.code}]: +1 BLOOD MARKER.`,
        markerDelta: { unitId, markerId: "blood", delta: 1 },
        applied: appliedSet.has("barbed_embrace_tick") || alreadyStartedThisTurn,
      });
    }
  }

  // 6. REGENERATE N -> -N Blood (plus Jawed Bascinet REGENERATE 3 <=1", Sin Eater REGENERATE 1 while full, & Blessed Stigmata +1 Blessing)
  // Blocked by opposing Goetic Warlock `Disturbing Presence` within 1.0" base-edge (Mercenaries p. 13).
  const regen = unitRegenerateInfo(profile, ruleset.catalog);
  const jawedRegen = evaluateJawedBascinetRegenerateAmount(
    state,
    ruleset,
    unitId
  );
  const stowedInSinEater = unitIsSinEater(profile, ruleset.catalog)
    ? findStowedUnitInCarrier(state, unitId)
    : null;
  const sinEaterRegen = stowedInSinEater ? 1 : 0;
  const lanxRegen = unitHasActiveLanxCiborum(profile, u, ruleset.catalog) ? 6 : 0;
  const effectiveRegenAmount = Math.max(
    regen.amount,
    jawedRegen,
    sinEaterRegen,
    lanxRegen
  );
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
            : lanxRegen >= effectiveRegenAmount && lanxRegen > regen.amount
            ? `−${removeCount} Blood (Lanx Ciborum Regenerate 6)`
            : jawedRegen > regen.amount && jawedRegen >= sinEaterRegen
            ? `−${removeCount} Blood (Jawed Bascinet Regenerate 3)`
            : sinEaterRegen > regen.amount
            ? `−${removeCount} Blood (Sin Eater Regenerate 1)`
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

  // 7. Sin Eater (`Hunger for Sin` + Start-of-Activation Digestion, Mercenaries p. 14)
  if (stowedInSinEater) {
    if (unitHasHungerForSin(state, ruleset.catalog, profile)) {
      hooks.push({
        key: "sin_eater_hunger_for_sin",
        kind: "apply_marker",
        label: "+2 Sin (Hunger for Sin)",
        detail: `Court Warband Sin Eater with devoured [${stowedInSinEater.profile.code}] gains +2 SIN MARKERS at start of Activation.`,
        markerDelta: { unitId, markerId: "sin", delta: 2 },
        applied:
          appliedSet.has("sin_eater_hunger_for_sin") || alreadyStartedThisTurn,
      });
    }
    const nextBloodPreview = Math.min(
      6,
      (stowedInSinEater.uState.markers.blood ?? 0) + 1
    );
    hooks.push({
      key: "sin_eater_digestion",
      kind: "apply_marker",
      label: `🦷 +1 Blood on [${stowedInSinEater.profile.code}] (Digestion → ${nextBloodPreview}/6${
        nextBloodPreview >= 6 ? " ☠ OoA!" : ""
      })`,
      detail: `Devoured [${stowedInSinEater.profile.code}] suffers +1 BLOOD MARKER at start of Sin Eater Activation (immediate Out of Action at 6 Blood, bypassing TOUGH/GOLEM).`,
      markerDelta: {
        unitId: stowedInSinEater.unitId,
        markerId: "blood",
        delta: 1,
      },
      applied: appliedSet.has("sin_eater_digestion") || alreadyStartedThisTurn,
    });
  }

  // 8. Lanx Ciborum Exquisitorum (`Irresistible Delights`, Gluttony p. 35):
  // On Activation, all live models within 8" without BLACK GRAIL or DEMONIC make a 3" forced pull toward bearer.
  const lanxPullTargets = listLanxCiborumActivationPullTargets(
    state,
    ruleset,
    unitId
  );
  if (lanxPullTargets.length > 0) {
    hooks.push({
      key: "lanx_irresistible_delights",
      kind: "warning",
      label: `🍽 Irresistible Delights: pulls ${lanxPullTargets.length} model${
        lanxPullTargets.length === 1 ? "" : "s"
      } 3" toward [${profile.code}]`,
      detail: `Models within 8" without BLACK GRAIL or DEMONIC (${lanxPullTargets
        .map((t) => `[${t.code}]`)
        .join(", ")}) must make a 3" forced move directly toward [${profile.code}].`,
      applied:
        appliedSet.has("lanx_irresistible_delights") || alreadyStartedThisTurn,
    });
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

export interface UnitSpellOption extends UnitKnownSpellSummary {
  castsThisActivation: number;
  maxCastsPerActivation: number;
  locked: boolean;
  lockReason: string | null;
}

export interface ActionButtonStatus {
  enabled: boolean;
  reason: string | null;
  bypassedByOverride?: boolean;
  rawLockReason?: string | null;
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
  compulsoryChargeTargetIds: string[];
  compulsoryChargeReason: string | null;
  callOfTheFleshPending?: {
    casterId: string;
    casterCode: string;
    requiredAction: "move" | "charge" | "retreat";
    reason: string;
  } | null;
  hasFriendlyWhipOfGodTarget: boolean;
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

// `NON_CAST_SPELL_ACTION_IDS`, `resolveCanonicalSpellId`, `spellUsesCastSpellAction`,
// `listUnitKnownSpells`, and `unitKnowsSpell` live in `./goeticRules` and are re-exported above.

/** Backward-compatible alias for `listUnitKnownSpells`. */
export function extractUnitKnownSpells(
  profile: UnitProfile,
  catalog: RulesetCatalog
): UnitKnownSpellSummary[] {
  return listUnitKnownSpells(profile, catalog);
}

/**
 * Returns `true` when `unitId` is an Attacker model in Scenario VII (*Supply Raid*)
 * standing within `1.0"` (`|Δz| <= 1.0"`) of an intact Supply Cache Marker so `Fight`
 * unlocks without needing a `Charge` or enemy engagement (Rulebook pp. 77, 89).
 */
export function hasAttackableScenarioMarkerInMelee(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  if (!state.scenarioState || state.matchConfig?.scenarioId !== "supply_raid") {
    return false;
  }
  const sr = (
    state.scenarioState.customData as
      | { supplyRaid?: { attackerSide?: Side } }
      | undefined
  )?.supplyRaid;
  if (!sr?.attackerSide) return false;
  const profile =
    state.rosters[sr.attackerSide].profiles.find((p) => p.id === unitId);
  const u = profile ? state.units[profile.id] : undefined;
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return false;
  }
  const markers = state.scenarioState.scenarioMarkers ?? [];
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  for (const m of markers) {
    if (Math.abs(u.z - m.z) > 1.0 + 1e-4) continue;
    const dx = m.x - u.x;
    const dy = m.y - u.y;
    const centerDist = Math.hypot(dx, dy);
    const dir =
      centerDist > 1e-6
        ? { x: dx / centerDist, y: dy / centerDist }
        : { x: 1, y: 0 };
    const unitR = baseSupportRadiusInWorldDir(u.rot, profile.base, dir);
    if (Math.max(0, centerDist - unitR - m.radiusInches) <= meleeRange + 1e-4) {
      return true;
    }
  }
  return false;
}

export type MovementClosureTriggerKind =
  | "continue_move"
  | "continue_dash"
  | "move"
  | "charge"
  | "retreat"
  | "dash"
  | "shoot"
  | "fight"
  | "cast_spell"
  | "special_action";

/**
 * RAW v1.1 Non-BG3 Movement & Dash Action Closure (*Rulebook p. 17*):
 * - Once a model commits movement on a `Move` ACTION (`moveUsedInches > 0`) and starts or
 *   resolves any other discrete `ACTION` (`Dash`, `Shoot`, `Fight`, `Cast Spell ACTION`, or
 *   `★ Special Action`), `moveActionClosed` becomes `true` and leftover `Move` inches expire.
 * - Once a model passes a `Dash` ACTION (`dashAttempted && dashPassed`) and starts or resolves
 *   any other discrete `ACTION` (`Move`/`Charge`/`Retreat`, `Shoot`, `Fight`, `Cast Spell ACTION`,
 *   or `★ Special Action`), `dashActionClosed` becomes `true` even at `0"` moved (no banking).
 * - Uninterrupted continuations (`continue_move`, `continue_dash`, Sheer `Climb`, Gap `Jump`,
 *   `Left-Hand Path`, and non-Action roll modifiers) preserve the active movement slot.
 */
export function closeInProgressMovementActions(
  act: ActiveActivationState | null | undefined,
  triggeringActionKind: MovementClosureTriggerKind
): void {
  if (!act) return;
  const isMoveSlotContinuation =
    triggeringActionKind === "continue_move" ||
    triggeringActionKind === "move" ||
    triggeringActionKind === "charge" ||
    triggeringActionKind === "retreat";
  const isDashSlotContinuation =
    triggeringActionKind === "continue_dash" ||
    triggeringActionKind === "dash";

  if (!isMoveSlotContinuation && (act.moveUsedInches ?? 0) > 1e-4) {
    act.moveActionClosed = true;
    if (act.activeDragMode === "move") {
      act.activeDragMode = "idle";
    }
  }
  if (!isDashSlotContinuation && act.dashAttempted && act.dashPassed) {
    act.dashActionClosed = true;
    if (act.activeDragMode === "dash") {
      act.activeDragMode = "idle";
    }
  }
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
  const lanxRiskyBearer = findOpposingLanxCiborumBearer(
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
    Boolean(lanxRiskyBearer) ||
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
    : lanxRiskyBearer
    ? `Irresistible Delights (≤8" [${lanxRiskyBearer.code}])`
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

  // M8B.2 Start-of-Activation Compulsions: `Tarnished Armour` (`Target of Wrath`) & Wrath Yoke Fiend `Wrathful`
  let compulsoryChargeTargetIds: string[] = [];
  let compulsoryChargeReason: string | null = null;
  const noActionTakenYet =
    !override &&
    !isDownLocked &&
    !act.dashFailedEndPending &&
    !act.reloadEndPending &&
    act.movementSlot === null &&
    !act.dashAttempted &&
    !act.shootUsed &&
    !act.fightUsed &&
    act.spellsCastIds.length === 0 &&
    !act.appliedTriggers.some((k) => k.startsWith("special_action:"));

  if (noActionTakenYet && !isEngaged) {
    const tarnishedTrigger = act.appliedTriggers.find((t) =>
      t.startsWith("tarnished_must_charge:")
    );
    const wrathfulTrigger = act.appliedTriggers.find((t) =>
      t.startsWith("wrathful_must_charge:")
    );
    if (tarnishedTrigger) {
      const tid = tarnishedTrigger.slice("tarnished_must_charge:".length).trim();
      const tProf =
        state.rosters.south.profiles.find((p) => p.id === tid) ??
        state.rosters.north.profiles.find((p) => p.id === tid);
      const tU = tid ? state.units[tid] : undefined;
      if (tProf && tU && !isUnitNonBlocking(tU, ruleset.statusFlags)) {
        compulsoryChargeTargetIds = [tid];
        compulsoryChargeReason = `Target of Wrath (Tarnished Armour on [${tProf.code}]): first ACTION must be a Charge targeting [${tProf.code}].`;
      }
    } else if (wrathfulTrigger) {
      const ids = wrathfulTrigger
        .slice("wrathful_must_charge:".length)
        .split(",")
        .map((s) => s.trim())
        .filter((tid) => {
          const tU = state.units[tid];
          return Boolean(tU && !isUnitNonBlocking(tU, ruleset.statusFlags));
        });
      if (ids.length > 0) {
        const codes = ids
          .map((tid) => {
            const p =
              state.rosters.south.profiles.find((x) => x.id === tid) ??
              state.rosters.north.profiles.find((x) => x.id === tid);
            return p ? `[${p.code}]` : tid;
          })
          .join(" / ");
        compulsoryChargeTargetIds = ids;
        compulsoryChargeReason = `Wrathful (Unmuzzled Wrath Yoke Fiend): first ACTION must be a Charge targeting closest visible enemy ${codes}.`;
      }
    } else {
      // Live fallback if activation was constructed directly in sandbox/tests without start_activation triggers
      const liveCompulsion = evaluateCompulsoryStartOfActivationCharge(
        state,
        ruleset,
        unitId
      );
      if (liveCompulsion) {
        compulsoryChargeTargetIds = liveCompulsion.targetIds;
        compulsoryChargeReason = liveCompulsion.reason;
      }
    }
  }
  // M8B.3a: Lust `Call of the Flesh` first-ACTION compulsion (Court p. 25)
  let callOfTheFleshPending: EvaluatedActivationEconomy["callOfTheFleshPending"] =
    null;
  if (noActionTakenYet) {
    const cotfTrigger = act.appliedTriggers.find((t) =>
      t.startsWith("call_of_the_flesh_move:")
    );
    if (cotfTrigger) {
      const casterId = cotfTrigger.slice("call_of_the_flesh_move:".length).trim();
      const casterProf =
        state.rosters.south.profiles.find((p) => p.id === casterId) ??
        state.rosters.north.profiles.find((p) => p.id === casterId);
      const casterU = casterId ? state.units[casterId] : undefined;
      if (casterProf && casterU && !isUnitNonBlocking(casterU, ruleset.statusFlags)) {
        const retLock = getVoluntaryRetreatBlockReason(
          state,
          ruleset,
          profile,
          act,
          engagedEnemies
        );
        if (isEngaged && retLock === null) {
          callOfTheFleshPending = {
            casterId,
            casterCode: casterProf.code,
            requiredAction: "retreat",
            reason: `Call of the Flesh ([${casterProf.code}]): engaged ≤1" — first ACTION must be Retreat as close to [${casterProf.code}] as possible.`,
          };
        } else if (!isEngaged) {
          const gap2 = measureBaseEdgeGap2D(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
            { center: { x: casterU.x, y: casterU.y }, rot: casterU.rot, base: casterProf.base }
          ).gap2D;
          const gap3 = measureBaseEdgeGap3D(gap2, u.z, casterU.z);
          const occluders = collectMatchStateUnitLoSOccluders(
            state,
            ruleset.statusFlags
          );
          const los = computeLoS25D({
            observerProfile: profile,
            observerState: u,
            targetProfile: casterProf,
            targetState: casterU,
            terrain: state.terrain,
            statusFlags: ruleset.statusFlags,
            infiniteHeightTags: ruleset.los?.infiniteHeightTags,
            unitOccluders: occluders,
          });
          if (gap3 <= ruleset.movement.maxChargeInches + 1e-4 && los.status !== "BLOCKED") {
            callOfTheFleshPending = {
              casterId,
              casterCode: casterProf.code,
              requiredAction: "charge",
              reason: `Call of the Flesh ([${casterProf.code}]): within 12" & LoS — first ACTION must be Charge targeting [${casterProf.code}].`,
            };
            compulsoryChargeTargetIds = [casterId];
            compulsoryChargeReason = callOfTheFleshPending.reason;
          } else {
            callOfTheFleshPending = {
              casterId,
              casterCode: casterProf.code,
              requiredAction: "move",
              reason: `Call of the Flesh ([${casterProf.code}]): first ACTION must be Move as close to [${casterProf.code}] as possible.`,
            };
          }
        }
      }
    }
  }

  const compulsoryChargePending =
    !override &&
    compulsoryChargeTargetIds.length > 0 &&
    Boolean(compulsoryChargeReason);
  const cotfBlocksNonMove = Boolean(
    !override && callOfTheFleshPending && callOfTheFleshPending.requiredAction !== "charge"
  );

  const gate = (condLocked: boolean, reason: string): ActionButtonStatus => {
    if (!condLocked) return { enabled: true, reason: null };
    if (override) {
      return {
        enabled: true,
        reason: null,
        bypassedByOverride: true,
        rawLockReason: reason,
      };
    }
    return {
      enabled: false,
      reason,
      bypassedByOverride: false,
      rawLockReason: reason,
    };
  };

  const activationEndedByRollOrReload =
    act.dashFailedEndPending || Boolean(act.reloadEndPending);
  const endReason = act.reloadEndPending
    ? "Activation ended by RELOAD weapon."
    : "Activation ended by failed Risky Roll.";
  const othismosUsedThisActivation = act.appliedTriggers.includes("othismos_used");

  // 1. Move
  let moveStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    moveStatus = gate(true, endReason);
  } else if (othismosUsedThisActivation) {
    moveStatus = gate(true, "Replaced by Othismos ACTION this Activation.");
  } else if (isDownLocked) {
    moveStatus = gate(true, "Unit is Down — choose Stand Up first.");
  } else if (act.moveActionClosed) {
    moveStatus = gate(
      true,
      "Move Action already completed before another Action"
    );
  } else if (act.movementSlot !== null && act.movementSlot !== "move") {
    moveStatus = gate(
      true,
      `Already chose ${act.movementSlot.toUpperCase()} in movement slot.`
    );
  } else if (slothfulCapReached && act.movementSlot !== "move") {
    moveStatus = gate(true, slothfulCapReason);
  } else if (compulsoryChargePending) {
    moveStatus = gate(
      true,
      compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
    );
  } else if (
    cotfBlocksNonMove &&
    callOfTheFleshPending?.requiredAction !== "move"
  ) {
    moveStatus = gate(true, callOfTheFleshPending!.reason);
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
  } else if (othismosUsedThisActivation) {
    chargeStatus = gate(true, "Replaced by Othismos ACTION this Activation.");
  } else if (isDownLocked) {
    chargeStatus = gate(true, "Unit is Down — choose Stand Up first.");
  } else if (act.movementSlot !== null && act.movementSlot !== "charge") {
    chargeStatus = gate(
      true,
      `Already chose ${act.movementSlot.toUpperCase()} in movement slot.`
    );
  } else if (slothfulCapReached && act.movementSlot !== "charge") {
    chargeStatus = gate(true, slothfulCapReason);
  } else if (compulsoryChargePending) {
    // Charge is the required compulsory action — keep enabled
  } else if (cotfBlocksNonMove) {
    chargeStatus = gate(true, callOfTheFleshPending!.reason);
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
  const retreatBlockReason = compulsoryChargePending
    ? compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
    : cotfBlocksNonMove && callOfTheFleshPending?.requiredAction !== "retreat"
    ? callOfTheFleshPending!.reason
    : getVoluntaryRetreatBlockReason(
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
  } else if (othismosUsedThisActivation) {
    dashStatus = gate(true, "Replaced by Othismos ACTION this Activation.");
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
  } else if (compulsoryChargePending) {
    dashStatus = gate(
      true,
      compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
    );
  } else if (cotfBlocksNonMove) {
    dashStatus = gate(true, callOfTheFleshPending!.reason);
  } else if (cherubNowBearer && !act.dashPassed) {
    dashStatus = gate(
      true,
      `Cower Before The Lord (≤1" [${cherubNowBearer.code}] Wrathful Cherub Face): cannot take Risky Dash while within 1".`
    );
  } else if (act.dashActionClosed) {
    dashStatus = gate(true, "Dash Action already completed");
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
  } else if (compulsoryChargePending) {
    shootStatus = gate(
      true,
      compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
    );
  } else if (cotfBlocksNonMove) {
    shootStatus = gate(true, callOfTheFleshPending!.reason);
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

  // 6. Fight (enemy melee <= 1" OR intact Supply Cache <= 1" for Attacker in Supply Raid)
  const hasMeleeMarkerTarget = hasAttackableScenarioMarkerInMelee(
    state,
    ruleset,
    unitId
  );
  const hasFriendlyWhipOfGodTarget =
    unitHasWhipOfGod(profile, ruleset.catalog) &&
    state.rosters[profile.side].profiles.some((ally) => {
      if (ally.id === profile.id) return false;
      const au = state.units[ally.id];
      if (!au || isUnitNonBlocking(au, ruleset.statusFlags)) return false;
      const g2 = measureBaseEdgeGap2D(
        { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
        { center: { x: au.x, y: au.y }, rot: au.rot, base: ally.base }
      ).gap2D;
      return (
        measureBaseEdgeGap3D(g2, u.z, au.z) <=
        (ruleset.movement.meleeRangeInches ?? 1.0) + 1e-4
      );
    });
  const tortureSpentFightSlot = Boolean(
    act.fightWeaponsUsed?.includes("torture") ||
      act.appliedTriggers.includes("special_action:torture")
  );
  let fightStatus: ActionButtonStatus = { enabled: true, reason: null };
  if (activationEndedByRollOrReload) {
    fightStatus = gate(true, endReason);
  } else if (compulsoryChargePending) {
    fightStatus = gate(
      true,
      compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
    );
  } else if (cotfBlocksNonMove) {
    fightStatus = gate(true, callOfTheFleshPending!.reason);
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
  } else if (
    slothfulCapReached &&
    !(act.fightUsed && (isEngaged || hasMeleeMarkerTarget || hasFriendlyWhipOfGodTarget))
  ) {
    fightStatus = gate(true, slothfulCapReason);
  } else if (
    act.movementSlot === "charge" &&
    act.chargeSucceeded === false
  ) {
    fightStatus = gate(
      true,
      'Charge failed (did not reach ≤1" of declared target) — cannot Fight.'
    );
  } else if (!isEngaged && !hasMeleeMarkerTarget && !hasFriendlyWhipOfGodTarget) {
    fightStatus = gate(true, 'No enemy within ≤1" Melee range.');
  } else if (act.shootUsed && !act.shootWasAssault) {
    fightStatus = gate(
      true,
      "Non-ASSAULT Shoot locks out Charge/Fight this activation."
    );
  } else if (override && act.fightUsed) {
    fightStatus = {
      enabled: true,
      reason: null,
      bypassedByOverride: true,
      rawLockReason: "Fight ACTION already taken this Activation.",
    };
  }

  // 7. Cast Spell (with v1.1 Shroud of Balak same-spell 2nd-cast lockout rule on Cast Spell ACTION spells ONLY)
  const maxCastsPerSpell = hasShroudOfBalak ? 2 : 1;
  const actionCastCounts = new Map<string, number>();
  for (const sid of act.spellsCastIds) {
    const key = resolveCanonicalSpellId(sid, ruleset.catalog) ?? normalizeId(sid);
    if (!spellUsesCastSpellAction(key, ruleset.catalog)) continue;
    actionCastCounts.set(key, (actionCastCounts.get(key) ?? 0) + 1);
  }
  const hasDoubleCastSameSpell = Array.from(actionCastCounts.values()).some(
    (c) => c >= 2
  );

  const baseSpells = listUnitKnownSpells(profile, ruleset.catalog);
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
    : compulsoryChargePending
    ? gate(
        true,
        compulsoryChargeReason ?? "Must declare compulsory Charge as first ACTION."
      )
    : cotfBlocksNonMove
    ? gate(true, callOfTheFleshPending!.reason)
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
    compulsoryChargeTargetIds,
    compulsoryChargeReason,
    callOfTheFleshPending,
    hasFriendlyWhipOfGodTarget,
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

// `canCastDistinctSpell` lives in `./goeticRules` and is re-exported above.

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

  const offBoardReserveIds = Object.entries(state.offBoardReserves ?? {})
    .filter(([, entry]) => entry?.side === side)
    .map(([uid]) => uid);
  const queuedSet = new Set([
    ...(state.scenarioState?.reinforcementQueueBySide?.[side] ?? []),
    ...offBoardReserveIds,
  ]);
  const deployedProfiles = roster.profiles.filter(
    (p) =>
      (Boolean(state.units[p.id]) || queuedSet.has(p.id)) &&
      !isTrenchCompanionProfile(p)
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
    const moraleWeight = isNotOfThisEarthProfile(p) ? 2 : 1;
    if (!u) {
      // Queued off-board Reinforcement: counts toward total Warband model count (neither Down nor OoA),
      // but does NOT count as an on-table standing Leader / Great Banner / Proud Defiance.
      if (queuedSet.has(p.id)) {
        liveWeightSum += moraleWeight;
      }
      continue;
    }
    liveWeightSum += moraleWeight;

    const isStowed = isUnitStowed(u) && !isUnitOutOfAction(u, ruleset.statusFlags);
    const isOoA = isUnitOutOfAction(u, ruleset.statusFlags);
    if (isOoA) {
      if (
        !sultanMorale.isJanissaryMoraleExempt(p) &&
        !u.flags.includes("awaited_morale_exempt")
      ) {
        ooaCount += moraleWeight;
      }
    } else if (isStowed) {
      // Stowed off-board model counts as Down for Morale Checks (neither OoA nor standing on table)
      if (!sultanMorale.isJanissaryMoraleExempt(p)) {
        downCount += moraleWeight;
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
  const whipOfGodDice = Math.max(
    0,
    Math.round(state.sidePools?.[side]?.whipOfGodMoraleDice ?? 0)
  );
  if (whipOfGodDice > 0) {
    suggestedDiceMod += whipOfGodDice;
    modifierBadges.push(`⛓ Whip of God +${whipOfGodDice}D`);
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

export function getIntrinsicRetreatLockReason(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  engagedEnemies: readonly NearbyUnitDistance[]
): string | null {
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
  return null;
}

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
  const intrinsicLock = getIntrinsicRetreatLockReason(
    state,
    ruleset,
    profile,
    engagedEnemies
  );
  if (intrinsicLock) {
    return intrinsicLock;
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
  const remMove = Math.max(
    0,
    roundCoord(act.moveAllowanceInches - act.moveUsedInches)
  );
  if (remMove <= 1e-4) return false;
  const moveEval = evaluateMove(state, unitId, { ruleset, intent: "move" });
  return moveEval.autoRoutedToRetreat && moveEval.intentAllowed;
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

  const baseMoveEval = evaluateMove(state, unitId, { ruleset, intent: "move" });
  const ignoreDifficult = baseMoveEval.ignoresDifficultTerrain;
  const rawEffectiveTerrain = buildEffectiveMoveTerrainForUnit(
    state,
    profile,
    ruleset,
    baseMoveEval
  );
  const effectiveTerrain =
    rawEffectiveTerrain !== state.terrain ? rawEffectiveTerrain : undefined;
  const threatRadius = baseMoveEval.maxThreatReachInches;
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
        ...(!isTeleport && effectiveTerrain ? { effectiveTerrain } : {}),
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

    const liveMoveAllowance =
      act.movementSlot === "charge"
        ? act.moveAllowanceInches
        : baseMoveEval.standardAllowanceInches;
    const liveDashAllowance = baseMoveEval.dashAllowanceInches;

    const moveClosed = !override && Boolean(act.moveActionClosed);
    const dashClosed = !override && Boolean(act.dashActionClosed);

    const remMove =
      isDownLocked || heavyShootLockedMove || act.dashFailedEndPending || moveClosed
        ? 0
        : Math.max(0, roundCoord(liveMoveAllowance - act.moveUsedInches));

    const canStillDash =
      !isDownLocked &&
      !heavyShootLockedMove &&
      !act.dashFailedEndPending &&
      !dashClosed &&
      ((!hasShroud && !witchburnerNoDash) || override) &&
      (!act.dashAttempted || act.dashPassed);

    const remDash = canStillDash
      ? Math.max(0, roundCoord(liveDashAllowance - act.dashUsedInches))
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
        ? liveDashAllowance
        : liveMoveAllowance > 0
        ? liveMoveAllowance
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
        ...(effectiveTerrain ? { effectiveTerrain } : {}),
      },
    };
  }

  // 3. Idle Selected Unit (Sandbox Preview Contours)
  const isDown = u.flags.includes("down");
  const idleEval = evaluateMove(state, unitId, {
    ruleset,
    intent: "move",
    stoodUpFromDown: isDown,
    isDownOrStayingDown: false,
  });
  const idleMove = idleEval.standardAllowanceInches;
  const idleDash = idleEval.dashAllowanceInches;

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
      ...(effectiveTerrain ? { effectiveTerrain } : {}),
    },
  };
}

/* ============================================================================
 * M8B.2 Start-of-Activation Charge Compulsions:
 *  - `Tarnished Armour` (`eq_tarnishedarmour`, Heretic Legions p. 16 — Target of Wrath)
 *  - Wrath Unmuzzled Yoke Fiend `Wrathful` (`ab_wrathful`, Court p. 36)
 * ========================================================================== */

export interface CompulsoryChargeEvaluation {
  kind: "tarnished_armour" | "wrathful";
  targetIds: string[];
  reason: string;
}

export function findCompulsoryTarnishedArmourChargeTarget(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CompulsoryChargeEvaluation | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return null;
  if (u.flags.includes("down")) return null;

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;

  // Must start unengaged (> 1.0" from all enemies)
  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    if (measureBaseEdgeGap3D(g2, u.z, eu.z) <= meleeRange + 1e-4) {
      return null;
    }
  }

  const effFac = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, effFac, profile);
  const carriesHeavy = unitCarriesHeavyBattlekit(profile, ruleset.catalog);
  const hasStrong = kws.has("STRONG") || unitGrantsStrongKeyword(profile, ruleset.catalog);
  const moveEval = evaluateMove(state, unitId, {
    ruleset,
    intent: "charge",
    stoodUpFromDown: false,
    isDownOrStayingDown: false,
  });
  const baseM = Math.max(0, moveEval.standardAllowanceInches);
  const maxChargeReach =
    carriesHeavy && !hasStrong ? baseM : Math.min(12.0, baseM + 6.0);
  if (maxChargeReach <= 1e-4) return null;

  const unitOccluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  const effTerrain = buildEffectiveMoveTerrainForUnit(state, profile, ruleset);

  let best: { target: UnitProfile; gap: number } | null = null;
  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    if (!unitHasTarnishedArmour(enemy, ruleset.catalog)) continue;

    const g2 = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(g2, u.z, eu.z);
    if (gap3D > 12.0 + 1e-4) continue;

    // Must be in Line of Sight
    const los = computeLoS25D({
      observerProfile: profile,
      observerState: u,
      targetProfile: enemy,
      targetState: eu,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags ?? ["infinite_height"],
      unitOccluders,
    });
    if (los.status === "BLOCKED") continue;

    // Exclude Diving Charge (>= 3" drop) or Jump Down (> 1" drop off ledge)
    if (u.z - eu.z > (ruleset.movement.freeStepUpMaxInches ?? 1.0) + 1e-4 && !profile.fly) {
      continue;
    }

    // Build blockers excluding mover and target
    const blockers: UnitFootprint3D[] = [];
    for (const s of ["south", "north"] as const) {
      for (const other of state.rosters[s].profiles) {
        if (other.id === profile.id || other.id === enemy.id) continue;
        const ou = state.units[other.id];
        if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
        blockers.push({
          id: other.id,
          side: other.side,
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: other.base,
          z: ou.z,
          effHeight: getEffectiveSilhouetteHeight(other, ou, ruleset.statusFlags),
        });
      }
    }

    // Compute contact point just outside enemy base rim toward mover
    const dx = eu.x - u.x;
    const dy = eu.y - u.y;
    const cDist = Math.hypot(dx, dy);
    const rSelf = getBaseRadiiInches(profile.base).rx;
    const rTgt = getBaseRadiiInches(enemy.base).rx;
    const contactDist = Math.max(0, cDist - (rSelf + rTgt + 0.02));
    const destPt: Point2D =
      cDist > 1e-4
        ? { x: u.x + (dx / cDist) * contactDist, y: u.y + (dy / cDist) * contactDist }
        : { x: u.x, y: u.y };

    const pathRes = evaluateMovePath3D({
      rawPoints: [{ x: u.x, y: u.y }, destPt],
      startZ: u.z,
      preferredTargetZ: eu.z,
      rot: u.rot,
      base: profile.base,
      effHeight: getEffectiveSilhouetteHeight(profile, u, ruleset.statusFlags),
      maxMove: maxChargeReach,
      fly: Boolean(profile.fly),
      autoSnapZ: true,
      clampToMove: true,
      terrain: effTerrain ?? state.terrain,
      movementRules: ruleset.movement,
      blockers,
      board: state.board,
    });

    // Must not cross Dangerous Terrain, sheer Climb, Jump, Jump Down, or Diving Charge
    const hasDangerous = pathRes.dangerousTerrainEvents.length > 0;
    const hasSheerClimb = pathRes.climbEvents.some(
      (c) => c.requiresRiskyRoll !== false && (c.edgeKind ?? "sheer") === "sheer"
    );
    const hasGapJump = pathRes.gapJumpEvents.length > 0;
    const hasFallOrDrop =
      pathRes.fallEvents.length > 0 ||
      (!profile.fly &&
        u.z - pathRes.landingZ >
          (ruleset.movement.freeStepUpMaxInches ?? 1.0) + 1e-4);
    if (hasDangerous || hasSheerClimb || hasGapJump || hasFallOrDrop) continue;

    // Must actually reach within <= 1.0" melee range within maxChargeReach
    const landG2 = measureBaseEdgeGap2D(
      { center: pathRes.landingPos, rot: u.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const landG3 = measureBaseEdgeGap3D(landG2, pathRes.landingZ, eu.z);
    if (
      landG3 <= meleeRange + 0.08 &&
      pathRes.effectiveMoveDist <= maxChargeReach + 0.08
    ) {
      if (!best || gap3D < best.gap - 1e-4) {
        best = { target: enemy, gap: gap3D };
      }
    }
  }

  if (!best) return null;
  return {
    kind: "tarnished_armour",
    targetIds: [best.target.id],
    reason: `Target of Wrath (Tarnished Armour on [${best.target.code}]): first ACTION must be a Charge targeting [${best.target.code}].`,
  };
}

export function findCompulsoryWrathfulChargeTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CompulsoryChargeEvaluation | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const u = state.units[unitId];
  if (!profile || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return null;
  if (u.flags.includes("down")) return null;
  if (!unitHasWrathful(state, ruleset.catalog, profile)) return null;

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;

  // Must start unengaged (> 1.0" from enemies)
  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    if (measureBaseEdgeGap3D(g2, u.z, eu.z) <= meleeRange + 1e-4) {
      return null;
    }
  }

  const unitOccluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  const visibleEnemies: Array<{ profile: UnitProfile; gap: number }> = [];
  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const gap3D = measureBaseEdgeGap3D(g2, u.z, eu.z);
    if (gap3D > 12.0 + 1e-4) continue;
    const los = computeLoS25D({
      observerProfile: profile,
      observerState: u,
      targetProfile: enemy,
      targetState: eu,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags ?? ["infinite_height"],
      unitOccluders,
    });
    if (los.status === "BLOCKED") continue;
    visibleEnemies.push({ profile: enemy, gap: roundCoord(gap3D) });
  }

  if (visibleEnemies.length === 0) return null;
  visibleEnemies.sort((a, b) => a.gap - b.gap);
  const minGap = visibleEnemies[0].gap;
  const tied = visibleEnemies.filter((e) => e.gap <= minGap + 0.05);
  const codes = tied.map((e) => `[${e.profile.code}]`).join(" / ");
  return {
    kind: "wrathful",
    targetIds: tied.map((e) => e.profile.id),
    reason: `Wrathful (Unmuzzled Wrath Yoke Fiend): first ACTION must be a Charge targeting closest visible enemy ${codes}.`,
  };
}

export function evaluateCompulsoryStartOfActivationCharge(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): CompulsoryChargeEvaluation | null {
  return (
    findCompulsoryTarnishedArmourChargeTarget(state, ruleset, unitId) ??
    findCompulsoryWrathfulChargeTargets(state, ruleset, unitId)
  );
}
