import type {
  AuraSpec,
  BaseCatalogEntry,
  BaseShape,
  CatalogArmouryEntry,
  CatalogEquipmentDef,
  CatalogFactionDef,
  CatalogFactionSpecialRule,
  CatalogGlobalBattlekitRule,
  CatalogModelDef,
  CatalogModelVariantOverride,
  CatalogRuleEntry,
  CatalogSinScalingTier,
  EquipmentRange,
  RulesCurrency,
  RulesetCatalog,
  RulesetConstants,
  TerrainPresetDef,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
} from "../../engine/types";
import rawCatalogJson from "./catalog.json";
import rawConstants from "./constants.json";
import { TERRAIN_PREFABS_V1_1 } from "./terrainPrefabs";

function parseBaseShape(raw: {
  kind: string;
  mm?: number;
  widthMm?: number;
  lengthMm?: number;
}): BaseShape {
  if (raw.kind === "round" && typeof raw.mm === "number") {
    return { kind: "round", mm: raw.mm };
  }
  if (
    raw.kind === "oval" &&
    typeof raw.widthMm === "number" &&
    typeof raw.lengthMm === "number"
  ) {
    return { kind: "oval", widthMm: raw.widthMm, lengthMm: raw.lengthMm };
  }
  throw new Error(`Invalid base shape in ruleset data: ${JSON.stringify(raw)}`);
}

function cloneBaseShape(base: BaseShape): BaseShape {
  return base.kind === "round"
    ? { kind: "round", mm: base.mm }
    : { kind: "oval", widthMm: base.widthMm, lengthMm: base.lengthMm };
}

function parseAuraSpec(raw: unknown): AuraSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as { radiusInches?: unknown; label?: unknown };
  if (
    typeof candidate.radiusInches === "number" &&
    Number.isFinite(candidate.radiusInches) &&
    candidate.radiusInches > 0 &&
    typeof candidate.label === "string" &&
    candidate.label.trim().length > 0
  ) {
    return {
      radiusInches: candidate.radiusInches,
      label: candidate.label.trim(),
    };
  }
  return undefined;
}

function parseCurrency(raw: unknown): RulesCurrency | null | undefined {
  if (raw === "ducats" || raw === "glory") return raw;
  if (raw === null) return null;
  return undefined;
}

function parseRuleEntryDict(rawDict: unknown): Record<string, CatalogRuleEntry> {
  const out: Record<string, CatalogRuleEntry> = {};
  if (!rawDict || typeof rawDict !== "object") return out;
  for (const [key, val] of Object.entries(rawDict as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const entry = val as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id : key;
    const aura = parseAuraSpec(entry.aura);
    const currency = parseCurrency(entry.currency);
    let sinScaling: Record<string, CatalogSinScalingTier> | undefined;
    if (entry.sinScaling && typeof entry.sinScaling === "object") {
      sinScaling = {};
      for (const [sk, sv] of Object.entries(
        entry.sinScaling as Record<string, unknown>
      )) {
        if (!sv || typeof sv !== "object") continue;
        const tier = sv as Record<string, unknown>;
        sinScaling[sk] = {
          keywords: Array.isArray(tier.keywords)
            ? tier.keywords.filter((x): x is string => typeof x === "string")
            : [],
          ...(Array.isArray(tier.conditionalKeywords)
            ? {
                conditionalKeywords: tier.conditionalKeywords.filter(
                  (x): x is string => typeof x === "string"
                ),
              }
            : {}),
          ...(typeof tier.notes === "string" ? { notes: tier.notes } : {}),
        };
      }
    }
    out[key] = {
      id,
      name: typeof entry.name === "string" ? entry.name : id,
      rulesText: typeof entry.rulesText === "string" ? entry.rulesText : "",
      ...(typeof entry.factionId === "string" && entry.factionId.trim()
        ? { factionId: entry.factionId.trim() }
        : {}),
      ...(aura ? { aura } : {}),
      ...(entry.powerKind === "spell" ||
      entry.powerKind === "ability" ||
      entry.powerKind === "upgrade"
        ? { powerKind: entry.powerKind }
        : {}),
      ...(typeof entry.cost === "number" || entry.cost === null
        ? { cost: entry.cost }
        : {}),
      ...(currency !== undefined ? { currency } : {}),
      ...(typeof entry.sinCost === "string" || entry.sinCost === null
        ? { sinCost: entry.sinCost }
        : {}),
      ...(Array.isArray(entry.stipulations)
        ? {
            stipulations: entry.stipulations.filter(
              (x): x is string => typeof x === "string"
            ),
          }
        : {}),
      ...(sinScaling ? { sinScaling } : {}),
      ...(typeof entry.rulesVersion === "string"
        ? { rulesVersion: entry.rulesVersion }
        : {}),
      ...(typeof entry.sourcePdf === "string"
        ? { sourcePdf: entry.sourcePdf }
        : {}),
    };
  }
  return out;
}

function parseEquipmentRange(raw: unknown): EquipmentRange {
  if (raw === "melee") return "melee";
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  return null;
}

function loadRulesetCatalog(raw: unknown, fallbackRulesetId: string): RulesetCatalog {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  const factions: Record<string, CatalogFactionDef> = {};
  if (obj.factions && typeof obj.factions === "object") {
    for (const [k, v] of Object.entries(obj.factions as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const f = v as Record<string, unknown>;
      const id = typeof f.id === "string" ? f.id : k;
      const extendsId =
        typeof f.extends === "string"
          ? f.extends
          : typeof f.parentId === "string"
            ? f.parentId
            : undefined;
      const parentId =
        typeof f.parentId === "string" ? f.parentId : extendsId;
      factions[k] = {
        id,
        name: typeof f.name === "string" ? f.name : id,
        ...(parentId ? { parentId } : {}),
        ...(extendsId ? { extends: extendsId } : {}),
        ...(typeof f.rulesVersion === "string"
          ? { rulesVersion: f.rulesVersion }
          : {}),
        ...(typeof f.sourcePdf === "string" ? { sourcePdf: f.sourcePdf } : {}),
        ...(Array.isArray(f.excludedUnitIds)
          ? {
              excludedUnitIds: f.excludedUnitIds.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(Array.isArray(f.promotedMercenaryIds)
          ? {
              promotedMercenaryIds: f.promotedMercenaryIds.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(typeof f.disallowMercenaries === "boolean"
          ? { disallowMercenaries: f.disallowMercenaries }
          : {}),
        ...(typeof f.providesFullRoster === "boolean"
          ? { providesFullRoster: f.providesFullRoster }
          : {}),
        ...(Array.isArray(f.specialRules)
          ? {
              specialRules: f.specialRules as CatalogFactionSpecialRule[],
            }
          : {}),
        ...(Array.isArray(f.armoury)
          ? { armoury: f.armoury as CatalogArmouryEntry[] }
          : {}),
        ...(Array.isArray(f.globalBattlekitRules)
          ? {
              globalBattlekitRules:
                f.globalBattlekitRules as CatalogGlobalBattlekitRule[],
            }
          : {}),
      };
    }
  }

  const models: Record<string, CatalogModelDef> = {};
  if (obj.models && typeof obj.models === "object") {
    for (const [k, v] of Object.entries(obj.models as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const m = v as Record<string, unknown>;
      const id = typeof m.id === "string" ? m.id : k;
      const base = parseBaseShape(
        m.base as { kind: string; mm?: number; widthMm?: number; lengthMm?: number }
      );
      const currency = parseCurrency(m.currency);
      models[k] = {
        id,
        name: typeof m.name === "string" ? m.name : id,
        ...(typeof m.factionId === "string" ? { factionId: m.factionId } : {}),
        ...(typeof m.replacesUnitId === "string"
          ? { replacesUnitId: m.replacesUnitId }
          : {}),
        ...(typeof m.isMercenary === "boolean"
          ? { isMercenary: m.isMercenary }
          : {}),
        ...(Array.isArray(m.availableToFactionIds)
          ? {
              availableToFactionIds: m.availableToFactionIds.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        base,
        ...(typeof m.silhouetteHeight === "number" &&
        Number.isFinite(m.silhouetteHeight)
          ? { silhouetteHeight: m.silhouetteHeight }
          : {}),
        ...(typeof m.defaultMove === "number" ? { defaultMove: m.defaultMove } : {}),
        ...(typeof m.movement === "number" ? { movement: m.movement } : {}),
        ...(m.movementType === "infantry" || m.movementType === "flying"
          ? { movementType: m.movementType }
          : {}),
        ...(typeof m.fly === "boolean" ? { fly: m.fly } : {}),
        rangedDice: typeof m.rangedDice === "number" ? m.rangedDice : null,
        meleeDice: typeof m.meleeDice === "number" ? m.meleeDice : null,
        ...(typeof m.armour === "number" ? { armour: m.armour } : {}),
        ...(typeof m.cost === "number" || m.cost === null
          ? { cost: m.cost }
          : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(typeof m.limit === "string" || m.limit === null
          ? { limit: m.limit }
          : {}),
        ...(Array.isArray(m.keywords)
          ? { keywords: m.keywords.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(Array.isArray(m.abilityIds)
          ? { abilityIds: m.abilityIds.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(Array.isArray(m.innateEquipment)
          ? {
              innateEquipment: m.innateEquipment.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(Array.isArray(m.innatePowers)
          ? {
              innatePowers: m.innatePowers.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(typeof m.goeticSlots === "number"
          ? { goeticSlots: m.goeticSlots }
          : {}),
        ...(typeof m.rulesVersion === "string"
          ? { rulesVersion: m.rulesVersion }
          : {}),
        ...(typeof m.sourcePdf === "string" ? { sourcePdf: m.sourcePdf } : {}),
        ...(m.variantOverrides && typeof m.variantOverrides === "object"
          ? {
              variantOverrides: m.variantOverrides as Record<
                string,
                CatalogModelVariantOverride
              >,
            }
          : {}),
      };
    }
  }

  const equipment: Record<string, CatalogEquipmentDef> = {};
  if (obj.equipment && typeof obj.equipment === "object") {
    for (const [k, v] of Object.entries(obj.equipment as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const e = v as Record<string, unknown>;
      const id = typeof e.id === "string" ? e.id : k;
      const aura = parseAuraSpec(e.aura);
      const currency = parseCurrency(e.currency);
      equipment[k] = {
        id,
        name: typeof e.name === "string" ? e.name : id,
        category: typeof e.category === "string" ? e.category : "equipment",
        ...(typeof e.equipType === "string" || e.equipType === null
          ? { equipType: e.equipType }
          : {}),
        ...(typeof e.type === "string" || e.type === null
          ? { type: e.type }
          : {}),
        ...(typeof e.hands === "number" || e.hands === null
          ? { hands: e.hands }
          : {}),
        rangeInches: parseEquipmentRange(e.rangeInches),
        ...(typeof e.range === "string" || e.range === null
          ? { range: e.range }
          : {}),
        ...(typeof e.meleeCapable === "boolean"
          ? { meleeCapable: e.meleeCapable }
          : {}),
        modifiers: Array.isArray(e.modifiers)
          ? e.modifiers.filter((x): x is string => typeof x === "string")
          : [],
        ...(Array.isArray(e.keywords)
          ? {
              keywords: e.keywords.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(Array.isArray(e.specialRules)
          ? {
              specialRules: e.specialRules.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(Array.isArray(e.stipulations)
          ? {
              stipulations: e.stipulations.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        ...(typeof e.cost === "number" || e.cost === null
          ? { cost: e.cost }
          : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(typeof e.limit === "number" || e.limit === null
          ? { limit: e.limit }
          : {}),
        rulesText: typeof e.rulesText === "string" ? e.rulesText : "",
        ...(Array.isArray(e.abilityIds)
          ? { abilityIds: e.abilityIds.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(aura ? { aura } : {}),
        ...(typeof e.rulesVersion === "string"
          ? { rulesVersion: e.rulesVersion }
          : {}),
        ...(typeof e.sourcePdf === "string" ? { sourcePdf: e.sourcePdf } : {}),
      };
    }
  }

  return {
    rulesetId: typeof obj.rulesetId === "string" ? obj.rulesetId : fallbackRulesetId,
    factions,
    models,
    equipment,
    abilities: parseRuleEntryDict(obj.abilities),
    upgrades: parseRuleEntryDict(obj.upgrades),
    advancements: parseRuleEntryDict(obj.advancements),
    injuries: parseRuleEntryDict(obj.injuries),
    keywords: parseRuleEntryDict(obj.keywords),
  };
}

export const v1_0Catalog: RulesetCatalog = loadRulesetCatalog(
  rawCatalogJson,
  rawConstants.id
);

export const v1_0Ruleset: RulesetConstants = {
  id: rawConstants.id,
  label: rawConstants.label,
  boardSizes: rawConstants.boardSizes.map((b) => ({
    id: b.id,
    label: b.label,
    width: b.width,
    height: b.height,
    isDefault: Boolean(b.isDefault),
  })),
  baseCatalog: rawConstants.baseCatalog.map((entry) => ({
    id: entry.id,
    label: entry.label,
    base: parseBaseShape(entry.base),
    silhouetteHeight: entry.silhouetteHeight,
  })),
  markerTypes: rawConstants.markerTypes.map((m) => ({
    id: m.id,
    label: m.label,
    color: m.color,
    max: m.max,
  })),
  statusFlags: rawConstants.statusFlags.map((f) => ({
    id: f.id,
    label: f.label,
    halvesHeight: Boolean(f.halvesHeight),
    ...("nonBlocking" in f && Boolean(f.nonBlocking)
      ? { nonBlocking: true }
      : {}),
  })),
  terrainPresets: rawConstants.terrainPresets.map((t) => ({
    id: t.id,
    label: t.label,
    floorZ: t.floorZ,
    blockingZ: t.blockingZ,
    ...("defaultShape" in t && typeof t.defaultShape === "string"
      ? { defaultShape: t.defaultShape as TerrainPresetDef["defaultShape"] }
      : {}),
    tags: [...t.tags],
  })),
  terrainPrefabs: TERRAIN_PREFABS_V1_1.map((prefab) =>
    structuredClone(prefab)
  ),
  dice: {
    successTarget: rawConstants.dice.successTarget,
    critTarget: rawConstants.dice.critTarget,
    armourCap: rawConstants.dice.armourCap,
    injuryBrackets: {
      noEffectMax: rawConstants.dice.injuryBrackets.noEffectMax,
      minorMax: rawConstants.dice.injuryBrackets.minorMax,
      downMax: rawConstants.dice.injuryBrackets.downMax,
    },
  },
  movement: {
    meleeRangeInches: rawConstants.movement.meleeRangeInches,
    freeStepUpMaxInches: rawConstants.movement.freeStepUpMaxInches,
    trenchFreeExitMaxInches: rawConstants.movement.trenchFreeExitMaxInches,
    fallMinDropInches: rawConstants.movement.fallMinDropInches,
    fallBonusDicePerInches: rawConstants.movement.fallBonusDicePerInches,
    maxChargeInches: rawConstants.movement.maxChargeInches,
    difficultTerrainMultiplier:
      rawConstants.movement.difficultTerrainMultiplier ?? 2.0,
    difficultTag: rawConstants.movement.difficultTag ?? "difficult",
    impassableTag: rawConstants.movement.impassableTag ?? "impassable",
    freeClimbBaseWidth: rawConstants.movement.freeClimbBaseWidth ?? true,
    maxLedgeOverhangRatio:
      rawConstants.movement.maxLedgeOverhangRatio ?? 0.4,
    areaTerrainMinOverlapRatio:
      (rawConstants.movement as Record<string, unknown>)
        .areaTerrainMinOverlapRatio as number | undefined ?? 0.5,
    gapSqueezeRatio:
      (rawConstants.movement as Record<string, unknown>).gapSqueezeRatio as
        | number
        | undefined ?? 0.5,
    slowDashMoveInches: rawConstants.movement.slowDashMoveInches ?? 3.0,
    slopeTags: [...rawConstants.movement.slopeTags],
    trenchTag: rawConstants.movement.trenchTag,
    trenchWallTags: Array.isArray(
      (rawConstants.movement as Record<string, unknown>).trenchWallTags
    )
      ? [
          ...((rawConstants.movement as { trenchWallTags: string[] })
            .trenchWallTags),
        ]
      : [rawConstants.movement.trenchTag, "trench_wall"],
    climbingDeviceTags: Array.isArray(
      (rawConstants.movement as Record<string, unknown>).climbingDeviceTags
    )
      ? [
          ...((rawConstants.movement as { climbingDeviceTags: string[] })
            .climbingDeviceTags),
        ]
      : ["ladder", "stairs", "ramp", "climb_device"],
    raisedGroundTag:
      ((rawConstants.movement as Record<string, unknown>).raisedGroundTag as
        | string
        | undefined) ?? "raised_ground",
    steepRaisedGroundMinInches:
      ((rawConstants.movement as Record<string, unknown>)
        .steepRaisedGroundMinInches as number | undefined) ?? 3.0,
    gapJumpMinDepthInches:
      ((rawConstants.movement as Record<string, unknown>)
        .gapJumpMinDepthInches as number | undefined) ?? 1.0,
    gapJumpMaxMoveRatio:
      ((rawConstants.movement as Record<string, unknown>)
        .gapJumpMaxMoveRatio as number | undefined) ?? 0.5,
    divingChargeMinDropInches:
      ((rawConstants.movement as Record<string, unknown>)
        .divingChargeMinDropInches as number | undefined) ?? 3.0,
    ledgeFallProximityInches:
      ((rawConstants.movement as Record<string, unknown>)
        .ledgeFallProximityInches as number | undefined) ?? 1.0,
    dangerousTag:
      ((rawConstants.movement as Record<string, unknown>).dangerousTag as
        | string
        | undefined) ?? "dangerous",
  },
  morale: {
    casualtyThresholdRatio:
      rawConstants.morale?.casualtyThresholdRatio ?? 0.5,
  },
  los: {
    infiniteHeightTags: Array.isArray(
      (rawConstants as Record<string, unknown>).los &&
        ((rawConstants as Record<string, unknown>).los as Record<string, unknown>)
          .infiniteHeightTags
    )
      ? [
          ...(((rawConstants as Record<string, unknown>).los as {
            infiniteHeightTags: string[];
          }).infiniteHeightTags),
        ]
      : ["smoke"],
    coverTag:
      ((rawConstants as Record<string, unknown>).los as
        | { coverTag?: string }
        | undefined)?.coverTag ?? "cover",
    coverContactToleranceInches:
      ((rawConstants as Record<string, unknown>).los as
        | {
            coverContactToleranceInches?: number;
            coverContactEpsilonInches?: number;
          }
        | undefined)?.coverContactToleranceInches ??
      ((rawConstants as Record<string, unknown>).los as
        | { coverContactEpsilonInches?: number }
        | undefined)?.coverContactEpsilonInches ??
      0.5,
    coverContactEpsilonInches:
      ((rawConstants as Record<string, unknown>).los as
        | {
            coverContactToleranceInches?: number;
            coverContactEpsilonInches?: number;
          }
        | undefined)?.coverContactToleranceInches ??
      ((rawConstants as Record<string, unknown>).los as
        | { coverContactEpsilonInches?: number }
        | undefined)?.coverContactEpsilonInches ??
      0.5,
    coverMinHeightInches:
      ((rawConstants as Record<string, unknown>).los as
        | { coverMinHeightInches?: number }
        | undefined)?.coverMinHeightInches ?? 0.5,
    elevatedAdvantageInches:
      ((rawConstants as Record<string, unknown>).los as
        | { elevatedAdvantageInches?: number }
        | undefined)?.elevatedAdvantageInches ?? 3.0,
  },
  catalog: v1_0Catalog,
};

const RULESET_REGISTRY: Record<string, RulesetConstants> = {
  [v1_0Ruleset.id]: v1_0Ruleset,
};

export function getRuleset(id?: string): RulesetConstants {
  if (id && RULESET_REGISTRY[id]) {
    return RULESET_REGISTRY[id];
  }
  return v1_0Ruleset;
}

export function getRulesetCatalog(id?: string): RulesetCatalog {
  return getRuleset(id).catalog;
}

/* ============================================================================
 * Hidden Legacy ID Alias Resolvers & Faction Roster Inheritance
 * ========================================================================== */

const LEGACY_FACTION_ID_ALIASES: Readonly<Record<string, string>> = {
  fc_newantioch_fv_kingdomofalbaassaultdetatchment:
    "fc_newantioch_fv_kingdomofalbaassaultdetachment",
  fc_newantioch_fc_stortruppenofthefreestateofprussia:
    "fc_newantioch_fv_freestateofprussia",
  fc_ironsultanate_fv_fidaiofalamut: "fc_ironsultanate_fv_assassinsofalamut",
  fc_principalityofnewantioch: "fc_newantioch",
  fc_trenchpilgrims: "fc_trenchpilgrim",
  fc_hereticlegions: "fc_hereticlegion",
  fc_sultanateoftheironwall: "fc_ironsultanate",
};

const LEGACY_MODEL_ID_ALIASES: Readonly<Record<string, string>> = {
  md_wretched_court: "md_wretched",
  md_shocktroopers: "md_shocktrooper",
  md_shocktrooper_fv_kingdomofalba: "md_shocktrooper_alba",
  md_shocktroopers_alba: "md_shocktrooper_alba",
  md_heavymechanisedinfantry: "md_mechanisedheavyinfantry",
  md_heavymechanisedinfantry_fv_kingdomofalba: "md_mechanisedheavyinfantry_alba",
  md_lieutenant_fv_kingdomofalba: "md_lieutenant_alba",
  md_lieutenant_fv_eirerangers: "md_lieutenant_eire",
  md_trenchcleric_eirerangers: "md_trenchcleric_eire",
  md_trenchcleric_fv_eirerangers: "md_trenchcleric_eire",
  md_trenchcleric_expiditiaryforces_holywarriors: "md_holywarrior",
  md_yeoman_survivor: "md_yeoman",
  md_trenchdog: "md_trenchcompanion",
  md_gergorigula: "md_gregorigula",
  md_grailthrall_hunger: "md_ravenous",
  md_houndsoftheblackgrail_prowler: "md_houndsoftheblackgrail",
  md_takwincreation_golem: "md_homunculus",
  md_takwincreation: "md_homunculus",
  md_alchemist: "md_jabireanalchemist",
  md_yuzbasi: "md_yuzbasicaptain",
  md_yuzbasicaptain_mv_silahdar: "md_silahdar",
  md_mamlukfaris_mv_sipahi: "md_sipahi",
  md_janissaries_mv_officer: "md_janissaries",
  md_lionofjabir: "md_lionsofjabir",
  md_azebs: "md_azeb",
  md_azeb_mv_acolyte: "md_azeb",
  md_janissaries_mv_dervish: "md_dervish",
  md_sultanateassassin_mv_masterassassin: "md_masterassassin",
  md_sultanatemasterassassin: "md_masterassassin",
  md_lordoftumours: "md_lordoftumors",
  md_annointedheavyinfantry: "md_anointedheavyinfantry",
  md_heretichorister: "md_hereticchorister",
  md_deathcommando: "md_hereticdeathcommando",
  md_wretched_hereticnavalraiders: "md_wretchedheretic_hereticnavalraiders",
};

export const LEGACY_EQUIPMENT_ID_ALIASES: Readonly<Record<string, string>> = {
  eq_swordaxe: "eq_sword",
  eq_sword_axe: "eq_sword",
  eq_greatswordaxe: "eq_greatsword",
  eq_greatsword_axe: "eq_greatsword",
  eq_greathammermaul: "eq_greathammer",
  eq_greathammer_maul: "eq_greathammer",
  eq_doublehandedbluntweapon: "eq_greathammer",
  eq_flailscourge: "eq_flail",
  eq_flail_scourge: "eq_flail",
  eq_scourgewhipflail: "eq_flail",
  eq_fraggrenades: "eq_grenades",
  eq_fraggrenade: "eq_grenades",
  eq_sacrificialknife: "eq_sacrificialblade",
  eq_knifedagger: "eq_trenchknife",
  eq_trenchpolearm: "eq_polearm",
  eq_antimaterialrifle: "eq_antimaterielrifle",
  eq_pistolrevolver: "eq_pistol",
  eq_boltrifle: "eq_boltactionrifle",
  eq_infernalbrandmark: "eq_infernalbrand",
  eq_artillerywitchinfernalbomb: "eq_infernalbomb",
  eq_warwolfchainmaw: "eq_chainsawmouth",
  eq_warwolfshreddingclaws: "eq_shreddingclaws",
  eq_trenchdog: "eq_trenchcompanion",
  eq_masterworksjezzail: "eq_masterworkjezzail",
  eq_supremepontiffcrucifix: "eq_supremepontiffscrucifix",
  eq_serpent_assault_gun: "eq_serpentassaultgun",
  eq_engineerbodyarmourandashovelthathastheinnatekeyword: "eq_engineerbodyarmour",
  eq_semiautomaticriflebayonetlug: "eq_semiautomaticrifle",
  eq_gasmaskhellboundsoul: "eq_gasmask",
  eq_contractincendiaryammunition: "eq_incendiaryammunition",
  eq_gasbomb: "eq_gasbombs",
  eq_trenchmortaranchoritebattlekit: "eq_trenchmortar",
};

export const LEGACY_INJURY_ID_ALIASES: Readonly<Record<string, string>> = {
  in_chestwound: "in_chest",
  in_muscledamage: "in_muscle",
  in_handwound: "in_hand",
  in_headwound: "in_head",
  in_legwound: "in_leg",
  in_minorwound: "in_minor",
  in_darkmemory: "in_dark",
  in_bitterlessons: "in_bitter",
  in_expensivetreatment: "in_expensive",
  in_severenervedamage: "in_severe",
  in_lostarm: "in_lost",
  in_lostaneye: "in_lostan",
  in_facialscar: "in_prominent",
  in_fullrecovery: "in_fullrecovery",
};

export const LEGACY_ABILITY_ID_ALIASES: Readonly<Record<string, string>> = {
  ab_aim: "ab_aimaction",
  ab_ammunitionsacrament: "ab_ammunitionsacramentaction",
  ab_theammunitionsacrement: "ab_ammunitionsacramentaction",
  ab_ariseandbehealedaction: "ab_ariseandbehealed",
  ab_awayserpents: "ab_awayserpentsaction",
  ab_blessedpsalm: "ab_blessedpsalmaction",
  ab_devourtheguilty: "ab_devourtheguiltyaction",
  ab_divinejudgement: "ab_divinejudgementaction",
  ab_elementalchange: "ab_elementalchangeaction",
  ab_enforcedorthodoxy: "ab_enforcedorthodoxyaction",
  ab_fortify: "ab_fortifyaction",
  ab_godiswithus: "ab_godiswithusaction",
  ab_gnashingandwailing: "ab_gnashingandtearing",
  ab_hereticlegionnaire: "ab_hereticlegionnaires",
  ab_hereticraiderlegionnaire: "ab_hereticraiderlegionnaires",
  ab_hide: "ab_hideaction",
  ab_fade: "ab_fadeaction",
  ab_priceofgreed: "ab_priceofgreedaction",
  ab_holdyourfire: "ab_holdyourfireaction",
  ab_layingonhands: "ab_layingonofhandsaction",
  ab_layingonofhands: "ab_layingonofhandsaction",
  ab_giftofthesacrament: "ab_giftofthesacramentaction",
  ab_dayofhiswrath: "ab_dayofhiswrathaction",
  ab_purifyingrite: "ab_purifyingriteaction",
  ab_grindtodust: "ab_grindtodustaction",
  ab_livingbatteringram: "ab_livingbatteringramaction",
  ab_loudspeakers: "ab_loudspeakersaction",
  ab_maddeningbuzz: "ab_maddeningbuzzing",
  ab_minesetting: "ab_setmineaction",
  ab_setmine: "ab_setmineaction",
  ab_motherscall: "ab_motherscallaction",
  ab_onwardschristiansoldiers: "ab_onwardchristiansoldiers",
  ab_parasitictick: "ab_parasitehost",
  ab_puppetmaster: "ab_puppetmasteraction",
  ab_ravenousinfection: "ab_ravenousinfectionaction",
  ab_swornbretheren: "ab_swornbrethren",
  ab_temporalfuge: "ab_temporalfugue",
  ab_trample: "ab_trampleaction",
  ab_trenchmole: "ab_trenchmoles",
  ab_voiceofgod: "ab_voiceofgodaction",
};

export const LEGACY_UPGRADE_ID_ALIASES: Readonly<Record<string, string>> = {
  up_strain_unendingstarvation: "up_unendingstarvation",
  up_maddeningbuzz: "up_maddeningbuzzing",
  up_zealotstrength: "ab_zealotstrength",
  up_martyrpenitent: "ab_martyrpenitent",
  up_wrathofgod: "ab_wrathofgod",
};

export const LEGACY_ADVANCEMENT_ID_ALIASES: Readonly<Record<string, string>> = {
  sk_closequartercombat: "sk_closequarterscombat",
  sk_shadowwalker: "sk_shadowstalker",
  sk_patronskill_end: "sk_patronskill",
};

export function resolveCanonicalEquipmentId(
  catalog: RulesetCatalog,
  itemId: string | undefined | null
): string | undefined {
  if (!itemId) return undefined;
  const trimmed = itemId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const aliased = LEGACY_EQUIPMENT_ID_ALIASES[lower];
  if (aliased && catalog.equipment[aliased]) {
    return catalog.equipment[aliased].id;
  }
  const direct = catalog.equipment[trimmed] ?? catalog.equipment[lower];
  return direct?.id ?? aliased ?? trimmed;
}

export function resolveCatalogEquipment(
  catalog: RulesetCatalog,
  itemId: string | undefined | null
): CatalogEquipmentDef | undefined {
  if (!itemId) return undefined;
  const trimmed = itemId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const aliased = LEGACY_EQUIPMENT_ID_ALIASES[lower];
  return (
    catalog.equipment[trimmed] ??
    catalog.equipment[lower] ??
    (aliased ? catalog.equipment[aliased] : undefined)
  );
}

export function resolveCatalogAbility(
  catalog: RulesetCatalog,
  abilityId: string | undefined | null
): CatalogRuleEntry | undefined {
  if (!abilityId) return undefined;
  const trimmed = abilityId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const direct = catalog.abilities[trimmed] ?? catalog.abilities[lower];
  if (direct) return direct;
  const aliased = LEGACY_ABILITY_ID_ALIASES[lower];
  if (aliased && catalog.abilities[aliased]) {
    return catalog.abilities[aliased];
  }
  if (lower.startsWith("ab_") && !lower.endsWith("action")) {
    const withAction = `${lower}action`;
    if (catalog.abilities[withAction]) return catalog.abilities[withAction];
  }
  if (lower.startsWith("rl_")) {
    const asAb = `ab_${lower.slice(3)}`;
    if (catalog.abilities[asAb]) return catalog.abilities[asAb];
    const asAbAlias = LEGACY_ABILITY_ID_ALIASES[asAb];
    if (asAbAlias && catalog.abilities[asAbAlias]) {
      return catalog.abilities[asAbAlias];
    }
  }
  return undefined;
}

export function resolveCatalogUpgrade(
  catalog: RulesetCatalog,
  upgradeId: string | undefined | null
): CatalogRuleEntry | undefined {
  if (!upgradeId) return undefined;
  const trimmed = upgradeId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const direct = catalog.upgrades[trimmed] ?? catalog.upgrades[lower];
  if (direct) return direct;
  const aliased = LEGACY_UPGRADE_ID_ALIASES[lower];
  if (aliased && catalog.upgrades[aliased]) return catalog.upgrades[aliased];
  if (lower === "up_goetic_blackheart" || lower === "up_blackheart") {
    if (catalog.upgrades.up_goetic_greed_blackheart) {
      return catalog.upgrades.up_goetic_greed_blackheart;
    }
  }
  if (lower.startsWith("up_goetic_")) {
    const strippedSin = lower.replace(
      /^up_goetic_(?:(?:sloth|pride|lust|wrath|envy|gluttony|greed)_)?/,
      "up_"
    );
    if (catalog.upgrades[strippedSin]) return catalog.upgrades[strippedSin];
    const strippedGoetic = lower.replace(/^up_goetic_/, "up_");
    if (catalog.upgrades[strippedGoetic]) return catalog.upgrades[strippedGoetic];
  }
  if (lower.startsWith("ab_")) {
    const asUp = `up_${lower.slice(3)}`;
    if (catalog.upgrades[asUp]) return catalog.upgrades[asUp];
    const asGoetic = `up_goetic_${lower.slice(3)}`;
    if (catalog.upgrades[asGoetic]) return catalog.upgrades[asGoetic];
  }
  return undefined;
}

export function resolveCatalogAdvancement(
  catalog: RulesetCatalog,
  advancementId: string | undefined | null
): CatalogRuleEntry | undefined {
  if (!advancementId) return undefined;
  const trimmed = advancementId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const direct = catalog.advancements[trimmed] ?? catalog.advancements[lower];
  if (direct) return direct;
  const aliased = LEGACY_ADVANCEMENT_ID_ALIASES[lower];
  if (aliased && catalog.advancements[aliased]) {
    return catalog.advancements[aliased];
  }
  return undefined;
}

export function resolveCatalogInjury(
  catalog: RulesetCatalog,
  injuryId: string | undefined | null
): CatalogRuleEntry | undefined {
  if (!injuryId) return undefined;
  const trimmed = injuryId.trim();
  if (!trimmed) return undefined;
  let lower = trimmed.toLowerCase();
  if (lower.startsWith("ij_")) {
    lower = `in_${lower.slice(3)}`;
  }
  const aliased = LEGACY_INJURY_ID_ALIASES[lower];
  return (
    catalog.injuries[trimmed] ??
    catalog.injuries[lower] ??
    (aliased ? catalog.injuries[aliased] : undefined)
  );
}

export function resolveCatalogFaction(
  catalog: RulesetCatalog,
  factionId: string | undefined | null
): CatalogFactionDef | undefined {
  if (!factionId) return undefined;
  const trimmed = factionId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const aliased = LEGACY_FACTION_ID_ALIASES[lower];
  return (
    catalog.factions[trimmed] ??
    catalog.factions[lower] ??
    (aliased ? catalog.factions[aliased] : undefined)
  );
}

export function resolveCatalogModel(
  catalog: RulesetCatalog,
  modelId: string | undefined | null
): CatalogModelDef | undefined {
  if (!modelId) return undefined;
  const trimmed = modelId.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const aliased = LEGACY_MODEL_ID_ALIASES[lower];
  return (
    catalog.models[trimmed] ??
    catalog.models[lower] ??
    (aliased ? catalog.models[aliased] : undefined)
  );
}

/**
 * Returns the chainable inheritance lineage `[factionId, parentId, rootId, ...]`
 * following `extends` / `parentId` links (cycle-safe, supports multi-level nesting).
 */
export function getFactionAncestryChain(
  catalog: RulesetCatalog,
  factionId: string | undefined | null
): string[] {
  if (!factionId) return [];
  const resolvedStart = resolveCatalogFaction(catalog, factionId);
  let curr: string | undefined = resolvedStart?.id ?? factionId.trim();
  if (!curr) return [];
  const chain: string[] = [];
  const seen = new Set<string>();
  while (curr && !seen.has(curr)) {
    seen.add(curr);
    chain.push(curr);
    const def: CatalogFactionDef | undefined = resolveCatalogFaction(
      catalog,
      curr
    );
    const nextParent = def?.extends ?? def?.parentId;
    curr = nextParent
      ? resolveCatalogFaction(catalog, nextParent)?.id ?? nextParent
      : undefined;
  }
  return chain;
}

export function factionInheritsFrom(
  catalog: RulesetCatalog,
  factionId: string | undefined | null,
  ancestorId: string
): boolean {
  if (!factionId || !ancestorId) return false;
  const resolvedAncestor =
    resolveCatalogFaction(catalog, ancestorId)?.id ?? ancestorId.trim();
  return getFactionAncestryChain(catalog, factionId).includes(resolvedAncestor);
}

export const MERCENARIES_FILTER_ID = "__mercenaries__";

export interface ResolvedFactionRoster {
  inFactionModels: CatalogModelDef[];
  mercenaryModels: CatalogModelDef[];
}

export function isMercenaryCatalogModel(model: CatalogModelDef): boolean {
  return Boolean(model.isMercenary || !model.factionId);
}

/**
 * Resolves the clean recruitment roster and eligible Mercenaries for a selected
 * faction/variant (or `""` for All Factions & Mercenaries, or `"__mercenaries__"`):
 * - Variant-modified units (`replacesUnitId`) replace their parent unit cleanly.
 * - Variant recruitment exclusions (`excludedUnitIds`) strip forbidden parent units.
 * - Sibling subfactions never bleed into parent or sibling dropdowns.
 * - Promoted Mercenaries (`promotedMercenaryIds`, e.g. Goetic Warlock in Greed,
 *   Sin Eater in Gluttony) move into `inFactionModels` without duplicating in `mercenaryModels`.
 */
export function resolveFactionRosterModels(
  catalog: RulesetCatalog,
  selectedFactionId: string | undefined | null
): ResolvedFactionRoster {
  const allModels = Object.values(catalog.models);
  const sortByName = (a: CatalogModelDef, b: CatalogModelDef) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

  const rawSelection = (selectedFactionId ?? "").trim();

  if (rawSelection === MERCENARIES_FILTER_ID) {
    return {
      inFactionModels: [],
      mercenaryModels: allModels.filter(isMercenaryCatalogModel).sort(sortByName),
    };
  }

  if (!rawSelection) {
    return {
      inFactionModels: allModels
        .filter((m) => !isMercenaryCatalogModel(m))
        .sort(sortByName),
      mercenaryModels: allModels.filter(isMercenaryCatalogModel).sort(sortByName),
    };
  }

  const targetFaction = resolveCatalogFaction(catalog, rawSelection);
  if (!targetFaction) {
    return { inFactionModels: [], mercenaryModels: [] };
  }

  const chain = getFactionAncestryChain(catalog, targetFaction.id);
  const topDown = [...chain].reverse(); // [rootId, ..., targetFaction.id]

  let startIdx = 0;
  for (let i = 0; i < topDown.length; i++) {
    if (catalog.factions[topDown[i]]?.providesFullRoster) {
      startIdx = i;
    }
  }

  const rosterMap = new Map<string, CatalogModelDef>();
  const promotedMercs = new Set<string>();

  for (let idx = startIdx; idx < topDown.length; idx++) {
    const stepFid = topDown[idx];
    const stepDef = catalog.factions[stepFid];
    const stepExcluded = new Set<string>(
      (stepDef?.excludedUnitIds ?? []).map(
        (eid) => resolveCatalogModel(catalog, eid)?.id ?? eid
      )
    );

    // 1. Remove any inherited unit excluded at this variant tier
    for (const [slotKey, existing] of [...rosterMap.entries()]) {
      if (
        stepExcluded.has(slotKey) ||
        stepExcluded.has(existing.id) ||
        (existing.replacesUnitId && stepExcluded.has(existing.replacesUnitId))
      ) {
        rosterMap.delete(slotKey);
      }
    }

    // 2. Add or replace units owned directly by this tier
    const tierModels = allModels
      .filter((m) => !isMercenaryCatalogModel(m) && m.factionId === stepFid)
      .sort((a, b) => a.id.localeCompare(b.id));

    for (const m of tierModels) {
      if (stepExcluded.has(m.id)) continue;

      if (idx > startIdx && m.replacesUnitId) {
        const canonReplaces =
          resolveCatalogModel(catalog, m.replacesUnitId)?.id ?? m.replacesUnitId;
        if (stepExcluded.has(canonReplaces)) continue;

        let matchedSlotKey: string | undefined;
        if (rosterMap.has(canonReplaces)) {
          matchedSlotKey = canonReplaces;
        } else {
          for (const [k, existing] of rosterMap.entries()) {
            if (
              existing.id === canonReplaces ||
              existing.replacesUnitId === canonReplaces
            ) {
              matchedSlotKey = k;
              break;
            }
          }
        }
        rosterMap.set(matchedSlotKey ?? canonReplaces, m);
      } else {
        rosterMap.set(m.id, m);
      }
    }

    // 3. Promote explicitly recruited Mercenaries into the in-faction roster
    for (const rawMercId of stepDef?.promotedMercenaryIds ?? []) {
      const mercModel = resolveCatalogModel(catalog, rawMercId);
      const canonMercId = mercModel?.id ?? rawMercId;
      promotedMercs.add(canonMercId);
      if (mercModel && !stepExcluded.has(canonMercId)) {
        rosterMap.set(canonMercId, mercModel);
      }
    }
  }

  const inFactionModels = [...rosterMap.values()].sort(sortByName);

  const disallowMercs = topDown.some((fid) =>
    Boolean(catalog.factions[fid]?.disallowMercenaries)
  );
  if (disallowMercs) {
    return { inFactionModels, mercenaryModels: [] };
  }

  const allExcluded = new Set<string>(
    topDown.flatMap((fid) =>
      (catalog.factions[fid]?.excludedUnitIds ?? []).map(
        (eid) => resolveCatalogModel(catalog, eid)?.id ?? eid
      )
    )
  );

  const topDownSet = new Set<string>(topDown);
  const mercenaryModels = allModels
    .filter((m) => {
      if (!isMercenaryCatalogModel(m)) return false;
      if (promotedMercs.has(m.id) || allExcluded.has(m.id)) return false;
      if (m.availableToFactionIds && m.availableToFactionIds.length > 0) {
        return m.availableToFactionIds.some((af) => {
          const canonAf = resolveCatalogFaction(catalog, af)?.id ?? af;
          return topDownSet.has(canonAf);
        });
      }
      return true;
    })
    .sort(sortByName);

  return { inFactionModels, mercenaryModels };
}

/* ============================================================================
 * Model Base & Unit Aura Resolvers (for Warband Importer & Smart Assist)
 * ========================================================================== */

function normalizeLookupKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function lookupBaseCatalogSilhouetteHeight(
  base: BaseShape,
  baseCatalog: readonly BaseCatalogEntry[]
): number {
  for (const entry of baseCatalog) {
    if (
      base.kind === "round" &&
      entry.base.kind === "round" &&
      entry.base.mm === base.mm
    ) {
      return entry.silhouetteHeight;
    }
    if (
      base.kind === "oval" &&
      entry.base.kind === "oval" &&
      entry.base.widthMm === base.widthMm &&
      entry.base.lengthMm === base.lengthMm
    ) {
      return entry.silhouetteHeight;
    }
  }
  if (base.kind === "round") {
    if (base.mm >= 80) return 4.0;
    if (base.mm >= 60) return 3.0;
    if (base.mm >= 50) return 2.5;
    if (base.mm >= 40) return 2.0;
    return 1.5;
  }
  return base.lengthMm >= 100 ? 4.0 : 1.75;
}

function inferArchetypeBaseFallback(
  modelId?: string | null,
  modelName?: string | null
): BaseShape {
  const hay = `${modelId ?? ""} ${modelName ?? ""}`.toLowerCase();
  if (/locust|hound.*grail|cavalry/.test(hay)) {
    return { kind: "oval", widthMm: 30, lengthMm: 60 };
  }
  if (/desecrated\s*saint|anchorite|shrine|brazen\s*bull|amalgam|matagot|gula|altar/.test(hay)) {
    return { kind: "round", mm: 60 };
  }
  if (/praetor|sorcerer|war\s*wolf|lion.*jabir|sin\s*eater|tumou?r/.test(hay)) {
    return { kind: "round", mm: 50 };
  }
  if (/hell\s*knight|mechani[sz]ed|communicant|warlock|herald|scripture\s*guardian/.test(hay)) {
    return { kind: "round", mm: 40 };
  }
  if (
    /wretched|dog|hellhound|thrall|ravenous|yeoman|trooper|pilgrim|prisoner|nun|azeb|sapper|medic|engineer|sniper|monk|peasant|tick|homunculus|takwin/.test(
      hay
    )
  ) {
    return { kind: "round", mm: 25 };
  }
  return { kind: "round", mm: 32 };
}

export interface ResolvedModelBase {
  base: BaseShape;
  silhouetteHeight: number;
  explicitSilhouetteHeight?: number;
  matchedModelId: string | null;
}

function buildResolvedFromCatalogModel(
  m: CatalogModelDef,
  baseCatalog: readonly BaseCatalogEntry[]
): ResolvedModelBase {
  const base = cloneBaseShape(m.base);
  const explicit =
    typeof m.silhouetteHeight === "number" && Number.isFinite(m.silhouetteHeight)
      ? m.silhouetteHeight
      : undefined;
  return {
    base,
    silhouetteHeight:
      explicit ?? lookupBaseCatalogSilhouetteHeight(base, baseCatalog),
    ...(explicit !== undefined ? { explicitSilhouetteHeight: explicit } : {}),
    matchedModelId: m.id,
  };
}

/**
 * Resolves any Trench Companion `modelId` (and/or display `modelName`) to its
 * exact `BaseShape` and `silhouetteHeight` derived from the active ruleset.
 */
export function resolveModelBase(
  modelId?: string | null,
  modelName?: string | null,
  rulesetId?: string
): ResolvedModelBase {
  const ruleset = getRuleset(rulesetId);
  const { models } = ruleset.catalog;

  const rawId = typeof modelId === "string" ? modelId.trim() : "";
  if (rawId) {
    const direct = resolveCatalogModel(ruleset.catalog, rawId);
    if (direct) {
      return buildResolvedFromCatalogModel(direct, ruleset.baseCatalog);
    }

    // Strip variant / subfaction / sin suffixes progressively (e.g. md_desecratedsaint_custom -> md_desecratedsaint)
    const lowerId = rawId.toLowerCase();
    for (const marker of ["_mv_", "_fv_"]) {
      const idx = lowerId.indexOf(marker);
      if (idx > 3) {
        const root = lowerId.slice(0, idx);
        const rootMatch = resolveCatalogModel(ruleset.catalog, root);
        if (rootMatch) {
          return buildResolvedFromCatalogModel(
            rootMatch,
            ruleset.baseCatalog
          );
        }
      }
    }

    const parts = lowerId.split("_");
    while (parts.length > 2) {
      parts.pop();
      const candidateId = parts.join("_");
      const candidateMatch = resolveCatalogModel(ruleset.catalog, candidateId);
      if (candidateMatch) {
        return buildResolvedFromCatalogModel(
          candidateMatch,
          ruleset.baseCatalog
        );
      }
    }
  }

  const rawName = typeof modelName === "string" ? modelName.trim() : "";
  if (rawName) {
    const targetNorm = normalizeLookupKey(rawName);
    const strippedNorm = normalizeLookupKey(
      rawName.replace(/\([^)]*\)/g, "").replace(/\bof\s+(sloth|pride|lust|wrath|envy|gluttony|greed)\b/gi, "")
    );
    let strippedMatch: CatalogModelDef | null = null;

    for (const m of Object.values(models)) {
      const mNorm = normalizeLookupKey(m.name);
      if (mNorm === targetNorm) {
        return buildResolvedFromCatalogModel(m, ruleset.baseCatalog);
      }
      if (!strippedMatch && strippedNorm && mNorm === strippedNorm) {
        strippedMatch = m;
      }
    }

    if (strippedMatch) {
      return buildResolvedFromCatalogModel(strippedMatch, ruleset.baseCatalog);
    }
  }

  const fallbackBase = inferArchetypeBaseFallback(rawId, rawName);
  return {
    base: fallbackBase,
    silhouetteHeight: lookupBaseCatalogSilhouetteHeight(
      fallbackBase,
      ruleset.baseCatalog
    ),
    matchedModelId: null,
  };
}

interface CatalogAuraIndex {
  byNormalizedName: Map<string, AuraSpec[]>;
}

const AURA_INDEX_CACHE = new WeakMap<RulesetCatalog, CatalogAuraIndex>();

function getCatalogAuraIndex(catalog: RulesetCatalog): CatalogAuraIndex {
  const cached = AURA_INDEX_CACHE.get(catalog);
  if (cached) return cached;

  const byNormalizedName = new Map<string, AuraSpec[]>();
  const registerName = (rawName: string, aura: AuraSpec) => {
    const keys = new Set<string>();
    const full = normalizeLookupKey(rawName);
    if (full) keys.add(full);
    // Also index parenthetical splits, e.g. "Soporific Smog (Aura of Sloth)" -> "soporific smog" & "aura of sloth"
    const parenMatch = rawName.match(/^([^(]+)\(([^)]+)\)/);
    if (parenMatch) {
      const left = normalizeLookupKey(parenMatch[1]);
      const right = normalizeLookupKey(parenMatch[2]);
      if (left) keys.add(left);
      if (right) keys.add(right);
    }

    for (const key of keys) {
      const list = byNormalizedName.get(key) ?? [];
      list.push(aura);
      byNormalizedName.set(key, list);
    }
  };

  for (const eq of Object.values(catalog.equipment)) {
    const eqAuras: AuraSpec[] = [];
    if (eq.aura) eqAuras.push(eq.aura);
    if (eq.abilityIds) {
      for (const aid of eq.abilityIds) {
        const abAura = catalog.abilities[aid]?.aura;
        if (abAura) eqAuras.push(abAura);
      }
    }
    for (const aura of eqAuras) {
      registerName(eq.name, aura);
    }
  }

  for (const dict of [
    catalog.abilities,
    catalog.upgrades,
    catalog.advancements,
  ]) {
    for (const entry of Object.values(dict)) {
      if (entry.aura) {
        registerName(entry.name, entry.aura);
        registerName(entry.aura.label, entry.aura);
      }
    }
  }

  const index: CatalogAuraIndex = { byNormalizedName };
  AURA_INDEX_CACHE.set(catalog, index);
  return index;
}

/**
 * Resolves a unit's persistent board auras from any mix of canonical Trench Companion
 * IDs (`md_*`, `eq_*`, `ab_*`, `up_*`, `sk_*`) and/or display names, deduplicating
 * overlapping sources (e.g. `eq_musicalinstrument` + `ab_fanfare` -> single 4" Fanfare).
 */
export function resolveUnitAuras(
  idsAndNames: readonly string[],
  rulesetId?: string
): AuraSpec[] {
  const catalog = getRulesetCatalog(rulesetId);
  const auraIndex = getCatalogAuraIndex(catalog);
  const collected = new Map<string, AuraSpec>();

  const pushAura = (aura?: AuraSpec) => {
    if (!aura) return;
    const dedupeKey = `${aura.radiusInches}::${aura.label.trim().toLowerCase()}`;
    if (!collected.has(dedupeKey)) {
      collected.set(dedupeKey, {
        radiusInches: aura.radiusInches,
        label: aura.label.trim(),
      });
    }
  };

  const pushByNormalizedName = (rawName?: string) => {
    if (!rawName) return;
    const byName = auraIndex.byNormalizedName.get(normalizeLookupKey(rawName));
    if (byName) {
      for (const aura of byName) {
        pushAura(aura);
      }
    }
  };

  const collectByAbilityId = (abilityId: string) => {
    const ab = resolveCatalogAbility(catalog, abilityId);
    if (ab?.aura) {
      pushAura(ab.aura);
    } else if (ab?.name) {
      pushByNormalizedName(ab.name);
    }
  };

  const collectByEquipment = (eq: CatalogEquipmentDef) => {
    const beforeSize = collected.size;
    if (eq.aura) pushAura(eq.aura);
    if (eq.abilityIds) {
      for (const aid of eq.abilityIds) {
        collectByAbilityId(aid);
      }
    }
    if (collected.size === beforeSize) {
      pushByNormalizedName(eq.name);
    }
  };

  for (const rawToken of idsAndNames) {
    if (typeof rawToken !== "string") continue;
    const token = rawToken.trim();
    if (!token) continue;

    // 1. Direct ID lookup across models, equipment, abilities, upgrades, advancements
    const model = resolveCatalogModel(catalog, token);
    if (model) {
      if (model.abilityIds) {
        for (const aid of model.abilityIds) {
          collectByAbilityId(aid);
        }
      }
      continue;
    }

    const eq = resolveCatalogEquipment(catalog, token);
    if (eq) {
      collectByEquipment(eq);
      continue;
    }

    const ab = resolveCatalogAbility(catalog, token);
    if (ab) {
      if (ab.aura) pushAura(ab.aura);
      else pushByNormalizedName(ab.name);
      continue;
    }

    const up = resolveCatalogUpgrade(catalog, token);
    if (up) {
      if (up.aura) pushAura(up.aura);
      else pushByNormalizedName(up.name);
      continue;
    }

    const adv = resolveCatalogAdvancement(catalog, token);
    if (adv) {
      if (adv.aura) pushAura(adv.aura);
      else pushByNormalizedName(adv.name);
      continue;
    }

    // 2. Fallback normalized display-name lookup
    pushByNormalizedName(token);
  }

  return [...collected.values()].sort(
    (a, b) => a.radiusInches - b.radiusInches || a.label.localeCompare(b.label)
  );
}

/* ============================================================================
 * Live Catalog Datasheet Lookup Helpers (Render-Time Resolution, Zero State Bloat)
 * ========================================================================== */

export type CatalogRuleDictKind =
  | "abilities"
  | "upgrades"
  | "advancements"
  | "injuries"
  | "keywords";

export interface ResolvedEquipmentDetails {
  id: string;
  name: string;
  category: string;
  rangeLabel: string | null;
  modifiers: string[];
  rulesText: string;
  aura?: AuraSpec;
}

export interface ResolvedRuleDetails {
  id: string;
  name: string;
  rulesText: string;
  aura?: AuraSpec;
}

interface CatalogNameLookupIndex {
  equipmentByNormName: Map<string, CatalogEquipmentDef>;
  rulesByKindAndNormName: Record<
    CatalogRuleDictKind,
    Map<string, CatalogRuleEntry>
  >;
}

const NAME_LOOKUP_CACHE = new WeakMap<RulesetCatalog, CatalogNameLookupIndex>();

function stripCountSuffix(rawName: string): string {
  return rawName.replace(/\s*\((?:x|×)\d+\)\s*$/i, "").trim();
}

function getCatalogNameLookupIndex(
  catalog: RulesetCatalog
): CatalogNameLookupIndex {
  const cached = NAME_LOOKUP_CACHE.get(catalog);
  if (cached) return cached;

  const equipmentByNormName = new Map<string, CatalogEquipmentDef>();
  for (const eq of Object.values(catalog.equipment)) {
    const key = normalizeLookupKey(eq.name);
    if (key && (!equipmentByNormName.has(key) || eq.rulesText)) {
      equipmentByNormName.set(key, eq);
    }
  }

  const buildRuleMap = (
    dict: Record<string, CatalogRuleEntry>
  ): Map<string, CatalogRuleEntry> => {
    const map = new Map<string, CatalogRuleEntry>();
    for (const entry of Object.values(dict)) {
      const keys = [normalizeLookupKey(entry.name)];
      const parenMatch = entry.name.match(/^([^(]+)\(([^)]+)\)/);
      if (parenMatch) {
        keys.push(
          normalizeLookupKey(parenMatch[1]),
          normalizeLookupKey(parenMatch[2])
        );
      }
      for (const k of keys) {
        if (!k) continue;
        const existing = map.get(k);
        if (!existing || (!existing.rulesText && entry.rulesText) || (!existing.aura && entry.aura)) {
          map.set(k, entry);
        }
      }
    }
    return map;
  };

  const index: CatalogNameLookupIndex = {
    equipmentByNormName,
    rulesByKindAndNormName: {
      abilities: buildRuleMap(catalog.abilities),
      upgrades: buildRuleMap(catalog.upgrades),
      advancements: buildRuleMap(catalog.advancements),
      injuries: buildRuleMap(catalog.injuries),
      keywords: buildRuleMap(catalog.keywords),
    },
  };
  NAME_LOOKUP_CACHE.set(catalog, index);
  return index;
}

export function resolveEquipmentDetails(
  catalog: RulesetCatalog,
  ref: UnitLoadoutEquipmentRef
): ResolvedEquipmentDetails {
  const nameIndex = getCatalogNameLookupIndex(catalog);
  const auraIndex = getCatalogAuraIndex(catalog);

  const rawId = ref.id.trim();
  const cleanRefName = stripCountSuffix(ref.name.trim());
  const matched =
    resolveCatalogEquipment(catalog, rawId) ??
    nameIndex.equipmentByNormName.get(normalizeLookupKey(cleanRefName));

  let rangeLabel: string | null = null;
  if (matched) {
    if (matched.rangeInches === "melee") {
      rangeLabel = "Melee";
    } else if (typeof matched.rangeInches === "number" && matched.rangeInches > 0) {
      rangeLabel = `${matched.rangeInches}"`;
    }
  }
  if (!rangeLabel && ref.type) {
    if (ref.type.toLowerCase() === "melee") {
      rangeLabel = "Melee";
    }
  }

  const modifiers: string[] = matched
    ? [...matched.modifiers]
    : ref.type
    ? [ref.type]
    : [];

  const linkedAbilityIds = [
    ...new Set([...(matched?.abilityIds ?? []), ...(ref.abilityIds ?? [])]),
  ];

  let aura: AuraSpec | undefined = matched?.aura;
  if (!aura) {
    for (const aid of linkedAbilityIds) {
      const ab = catalog.abilities[aid] ?? catalog.abilities[aid.toLowerCase()];
      if (ab?.aura) {
        aura = ab.aura;
        break;
      }
    }
  }
  if (!aura) {
    const byName = auraIndex.byNormalizedName.get(
      normalizeLookupKey(matched?.name ?? cleanRefName)
    );
    if (byName && byName.length > 0) {
      aura = byName[0];
    }
  }

  const textParts: string[] = [];
  if (matched?.rulesText) {
    textParts.push(matched.rulesText);
  }
  for (const aid of ref.abilityIds ?? []) {
    const ab = catalog.abilities[aid] ?? catalog.abilities[aid.toLowerCase()];
    if (ab?.rulesText) {
      const alreadyIncluded = textParts.some((t) =>
        t.toLowerCase().includes(ab.rulesText.slice(0, 32).toLowerCase())
      );
      if (!alreadyIncluded) {
        textParts.push(`${ab.name}: ${ab.rulesText}`);
      }
    }
  }

  return {
    id: matched?.id ?? (rawId || cleanRefName),
    name: ref.name.trim() || matched?.name || rawId,
    category: matched?.category ?? ref.type?.toLowerCase() ?? "equipment",
    rangeLabel,
    modifiers,
    rulesText: textParts.join(" ").trim(),
    ...(aura ? { aura } : {}),
  };
}

export function resolveRuleEntryDetails(
  catalog: RulesetCatalog,
  kind: CatalogRuleDictKind,
  ref: UnitLoadoutEntryRef
): ResolvedRuleDetails {
  const nameIndex = getCatalogNameLookupIndex(catalog);
  const auraIndex = getCatalogAuraIndex(catalog);
  const dict = catalog[kind];

  const rawId = ref.id.trim();
  const lowerId = rawId.toLowerCase();
  let aliasId = lowerId;
  if (kind === "abilities") {
    aliasId = LEGACY_ABILITY_ID_ALIASES[aliasId] ?? aliasId;
  } else if (kind === "upgrades") {
    aliasId = LEGACY_UPGRADE_ID_ALIASES[aliasId] ?? aliasId;
  } else if (kind === "advancements") {
    aliasId = LEGACY_ADVANCEMENT_ID_ALIASES[aliasId] ?? aliasId;
  } else if (kind === "injuries") {
    if (lowerId.startsWith("ij_")) {
      aliasId = `in_${lowerId.slice(3)}`;
    }
    aliasId = LEGACY_INJURY_ID_ALIASES[aliasId] ?? aliasId;
  } else if (kind === "keywords" && lowerId.startsWith("gl_")) {
    aliasId = `kw_${lowerId.slice(3)}`;
  }

  const cleanName = stripCountSuffix(ref.name.trim());
  const normName = normalizeLookupKey(cleanName);
  const strippedNumericAlias = aliasId.replace(/_-?\d+$/, "");
  const strippedParamName = normalizeLookupKey(
    cleanName.replace(/\s*\(?[+-]?\d+\)?\s*$/, "")
  );

  let matched: CatalogRuleEntry | undefined =
    (kind === "abilities" ? resolveCatalogAbility(catalog, rawId) : undefined) ??
    (kind === "upgrades" ? resolveCatalogUpgrade(catalog, rawId) : undefined) ??
    (kind === "advancements"
      ? resolveCatalogAdvancement(catalog, rawId)
      : undefined) ??
    (kind === "injuries" ? resolveCatalogInjury(catalog, rawId) : undefined) ??
    dict[rawId] ??
    dict[lowerId] ??
    dict[aliasId] ??
    dict[strippedNumericAlias] ??
    nameIndex.rulesByKindAndNormName[kind].get(normName) ??
    (strippedParamName
      ? nameIndex.rulesByKindAndNormName[kind].get(strippedParamName)
      : undefined);

  // Cross-dictionary fallback if Trench Companion categorizes a trait across abilities/upgrades/keywords
  if (!matched) {
    const fallbackKinds: CatalogRuleDictKind[] =
      kind === "abilities"
        ? ["upgrades", "keywords"]
        : kind === "upgrades"
        ? ["abilities", "keywords"]
        : kind === "keywords"
        ? ["abilities"]
        : [];
    for (const fbKind of fallbackKinds) {
      const fbDict = catalog[fbKind];
      matched =
        (fbKind === "abilities"
          ? resolveCatalogAbility(catalog, rawId)
          : fbKind === "upgrades"
          ? resolveCatalogUpgrade(catalog, rawId)
          : undefined) ??
        fbDict[rawId] ??
        fbDict[lowerId] ??
        nameIndex.rulesByKindAndNormName[fbKind].get(normName);
      if (matched) break;
    }
  }

  let aura = matched?.aura;
  if (
    !aura &&
    (kind === "abilities" || kind === "upgrades" || kind === "advancements")
  ) {
    const byName = auraIndex.byNormalizedName.get(
      normalizeLookupKey(matched?.name ?? cleanName)
    );
    if (byName && byName.length > 0) {
      aura = byName[0];
    }
  }

  // Override Trench Companion's misnamed export label "Martydom Dog" on ab_rapidredeployment
  const trimmedRefName = ref.name.trim();
  const isRapidRedepBugLabel =
    (lowerId === "ab_rapidredeployment" ||
      matched?.id === "ab_rapidredeployment") &&
    /^martyr?dom\s+dog$/i.test(trimmedRefName);
  const resolvedDisplayName = isRapidRedepBugLabel
    ? matched?.name || "Rapid Redeployment"
    : trimmedRefName || matched?.name || rawId;

  let resolvedRulesText = matched?.rulesText ?? "";
  if (!resolvedRulesText && kind === "keywords") {
    const negMatch = lowerId.match(/^kw_negate_kw_([a-z0-9_-]+)$/);
    if (negMatch) {
      const targetKw = negMatch[1].replace(/[_-]+/g, " ").toUpperCase();
      resolvedRulesText = `Ignores the effect of the ${targetKw} keyword.`;
    }
  }

  return {
    id: matched?.id ?? (rawId || cleanName),
    name: resolvedDisplayName,
    rulesText: resolvedRulesText,
    ...(aura ? { aura } : {}),
  };
}

export function resolveKeywordRefFromLabel(
  catalog: RulesetCatalog,
  rawIdOrLabel: string
): UnitLoadoutEntryRef {
  const trimmed = rawIdOrLabel.trim();
  if (!trimmed) return { id: "", name: "" };
  const lower = trimmed.toLowerCase();
  const alias = lower.startsWith("gl_") ? `kw_${lower.slice(3)}` : lower;
  const direct = catalog.keywords[trimmed] ?? catalog.keywords[alias];
  if (direct) {
    return { id: direct.id, name: direct.name };
  }
  const byName = getCatalogNameLookupIndex(catalog).rulesByKindAndNormName.keywords.get(
    normalizeLookupKey(trimmed)
  );
  if (byName) {
    return { id: byName.id, name: byName.name };
  }
  return {
    id: `kw_${normalizeLookupKey(trimmed).replace(/\s+/g, "_")}`,
    name: trimmed.toUpperCase(),
  };
}

/**
 * Extracts initial deploy markers granted by parameterized unit keywords
 * (e.g. `"kw_blessed_1"` / `"BLESSED 2"` / `"BLESSED (1)"` -> `{ blessing: N }`, clamped `0..max`).
 */
export function extractInitialKeywordMarkers(
  rawKeywords: readonly (string | { id?: string; name?: string })[],
  ruleset: RulesetConstants
): Record<string, number> {
  let blessedTotal = 0;

  for (const item of rawKeywords) {
    let rawId = "";
    let rawName = "";
    if (typeof item === "string") {
      rawName = item.trim();
      rawId = rawName;
    } else if (item && typeof item === "object") {
      rawId = typeof item.id === "string" ? item.id.trim() : "";
      rawName = typeof item.name === "string" ? item.name.trim() : "";
    }
    if (!rawId && !rawName) continue;

    const idMatch = rawId.match(/^(?:kw|gl)_blessed_(\d+)$/i);
    if (idMatch) {
      blessedTotal += Number.parseInt(idMatch[1], 10);
      continue;
    }

    const nameMatch = rawName.match(/^blessed\s*\(?(\d+)\)?(?:\s*\((?:x|×)(\d+)\))?$/i);
    if (nameMatch) {
      const val = Number.parseInt(nameMatch[1], 10);
      const mult = nameMatch[2] ? Number.parseInt(nameMatch[2], 10) : 1;
      blessedTotal += val * Math.max(1, mult);
    }
  }

  const out: Record<string, number> = {};
  if (blessedTotal > 0) {
    const blessingDef = ruleset.markerTypes.find((m) => m.id === "blessing");
    const max = blessingDef?.max ?? 6;
    out.blessing = Math.max(0, Math.min(max, Math.round(blessedTotal)));
  }
  return out;
}

export * from "./activationRules";
export * from "./goeticRules";
export * from "./fireteamRules";
export * from "./interruptRules";
export * from "./diceToastFormat";
export * from "./specialActions";
export * from "./leftHandPathRules";
export * from "./loadoutRules";
export * from "./combatRules";
export * from "./moveLosRules";
export * from "./scoutRules";
export * from "./terrainPrefabs";
export * from "./stuntRules";
export * from "./mapGen";
export * from "./starterPresets";
export * from "./scenarios/index";
export * from "./matchActions";
export * from "./tacticalAi";
export * from "./bugReport";
export * from "./sparringController";
export * from "./provingGrounds";
export * from "./passiveModifiers";
export * from "./factions/courtPassives";
export * from "./factions/blackGrailPassives";
export * from "./factions/ironSultanatePassives";
export * from "./factions/newAntiochPassives";
export * from "./factions/hereticLegionPassives";
export * from "./factions/trenchPilgrimsPassives";
export * from "./factions/mercenariesPassives";
