import type {
  AuraSpec,
  BaseCatalogEntry,
  BaseShape,
  CatalogEquipmentDef,
  CatalogFactionDef,
  CatalogModelDef,
  CatalogRuleEntry,
  EquipmentRange,
  RulesetCatalog,
  RulesetConstants,
  TerrainPresetDef,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
} from "../../engine/types";
import rawCatalogJson from "./catalog.json";
import rawConstants from "./constants.json";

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

function parseRuleEntryDict(rawDict: unknown): Record<string, CatalogRuleEntry> {
  const out: Record<string, CatalogRuleEntry> = {};
  if (!rawDict || typeof rawDict !== "object") return out;
  for (const [key, val] of Object.entries(rawDict as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const entry = val as {
      id?: unknown;
      name?: unknown;
      rulesText?: unknown;
      aura?: unknown;
    };
    const id = typeof entry.id === "string" ? entry.id : key;
    const aura = parseAuraSpec(entry.aura);
    out[key] = {
      id,
      name: typeof entry.name === "string" ? entry.name : id,
      rulesText: typeof entry.rulesText === "string" ? entry.rulesText : "",
      ...(aura ? { aura } : {}),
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
      const f = v as { id?: unknown; name?: unknown; parentId?: unknown };
      const id = typeof f.id === "string" ? f.id : k;
      factions[k] = {
        id,
        name: typeof f.name === "string" ? f.name : id,
        ...(typeof f.parentId === "string" ? { parentId: f.parentId } : {}),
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
      models[k] = {
        id,
        name: typeof m.name === "string" ? m.name : id,
        ...(typeof m.factionId === "string" ? { factionId: m.factionId } : {}),
        base,
        ...(typeof m.silhouetteHeight === "number" &&
        Number.isFinite(m.silhouetteHeight)
          ? { silhouetteHeight: m.silhouetteHeight }
          : {}),
        ...(typeof m.defaultMove === "number" ? { defaultMove: m.defaultMove } : {}),
        ...(typeof m.fly === "boolean" ? { fly: m.fly } : {}),
        rangedDice: typeof m.rangedDice === "number" ? m.rangedDice : null,
        meleeDice: typeof m.meleeDice === "number" ? m.meleeDice : null,
        ...(typeof m.armour === "number" ? { armour: m.armour } : {}),
        ...(Array.isArray(m.keywords)
          ? { keywords: m.keywords.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(Array.isArray(m.abilityIds)
          ? { abilityIds: m.abilityIds.filter((x): x is string => typeof x === "string") }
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
      equipment[k] = {
        id,
        name: typeof e.name === "string" ? e.name : id,
        category: typeof e.category === "string" ? e.category : "equipment",
        ...(typeof e.equipType === "string" || e.equipType === null
          ? { equipType: e.equipType }
          : {}),
        rangeInches: parseEquipmentRange(e.rangeInches),
        modifiers: Array.isArray(e.modifiers)
          ? e.modifiers.filter((x): x is string => typeof x === "string")
          : [],
        rulesText: typeof e.rulesText === "string" ? e.rulesText : "",
        ...(Array.isArray(e.abilityIds)
          ? { abilityIds: e.abilityIds.filter((x): x is string => typeof x === "string") }
          : {}),
        ...(aura ? { aura } : {}),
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
      rawConstants.movement.maxLedgeOverhangRatio ?? 0.35,
    slowDashMoveInches: rawConstants.movement.slowDashMoveInches ?? 3.0,
    slopeTags: [...rawConstants.movement.slopeTags],
    trenchTag: rawConstants.movement.trenchTag,
  },
  morale: {
    casualtyThresholdRatio:
      rawConstants.morale?.casualtyThresholdRatio ?? 0.5,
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
    const direct = models[rawId] ?? models[rawId.toLowerCase()];
    if (direct) {
      return buildResolvedFromCatalogModel(direct, ruleset.baseCatalog);
    }

    // Strip variant / subfaction / sin suffixes progressively (e.g. md_desecratedsaint_custom -> md_desecratedsaint)
    const lowerId = rawId.toLowerCase();
    for (const marker of ["_mv_", "_fv_"]) {
      const idx = lowerId.indexOf(marker);
      if (idx > 3) {
        const root = lowerId.slice(0, idx);
        if (models[root]) {
          return buildResolvedFromCatalogModel(models[root], ruleset.baseCatalog);
        }
      }
    }

    const parts = lowerId.split("_");
    while (parts.length > 2) {
      parts.pop();
      const candidateId = parts.join("_");
      if (models[candidateId]) {
        return buildResolvedFromCatalogModel(
          models[candidateId],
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
    const ab = catalog.abilities[abilityId] ?? catalog.abilities[abilityId.toLowerCase()];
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

    const lower = token.toLowerCase();

    // 1. Direct ID lookup across models, equipment, abilities, upgrades, advancements
    const model = catalog.models[token] ?? catalog.models[lower];
    if (model) {
      if (model.abilityIds) {
        for (const aid of model.abilityIds) {
          collectByAbilityId(aid);
        }
      }
      continue;
    }

    const eq = catalog.equipment[token] ?? catalog.equipment[lower];
    if (eq) {
      collectByEquipment(eq);
      continue;
    }

    const ab = catalog.abilities[token] ?? catalog.abilities[lower];
    if (ab) {
      if (ab.aura) pushAura(ab.aura);
      else pushByNormalizedName(ab.name);
      continue;
    }

    const up = catalog.upgrades[token] ?? catalog.upgrades[lower];
    if (up) {
      if (up.aura) pushAura(up.aura);
      else pushByNormalizedName(up.name);
      continue;
    }

    const adv = catalog.advancements[token] ?? catalog.advancements[lower];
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
  const lowerId = rawId.toLowerCase();
  const cleanRefName = stripCountSuffix(ref.name.trim());
  const matched =
    catalog.equipment[rawId] ??
    catalog.equipment[lowerId] ??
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
  if (kind === "injuries" && lowerId.startsWith("ij_")) {
    aliasId = `in_${lowerId.slice(3)}`;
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

  return {
    id: matched?.id ?? (rawId || cleanName),
    name: ref.name.trim() || matched?.name || rawId,
    rulesText: matched?.rulesText ?? "",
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
