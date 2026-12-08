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
        silhouetteHeight:
          typeof m.silhouetteHeight === "number" && Number.isFinite(m.silhouetteHeight)
            ? m.silhouetteHeight
            : 1.5,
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
  })),
  terrainPresets: rawConstants.terrainPresets.map((t) => ({
    id: t.id,
    label: t.label,
    floorZ: t.floorZ,
    blockingZ: t.blockingZ,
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

function lookupSilhouetteHeight(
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
  matchedModelId: string | null;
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
      return {
        base: cloneBaseShape(direct.base),
        silhouetteHeight: direct.silhouetteHeight,
        matchedModelId: direct.id,
      };
    }

    // Strip variant / subfaction / sin suffixes progressively (e.g. md_desecratedsaint_custom -> md_desecratedsaint)
    const lowerId = rawId.toLowerCase();
    for (const marker of ["_mv_", "_fv_"]) {
      const idx = lowerId.indexOf(marker);
      if (idx > 3) {
        const root = lowerId.slice(0, idx);
        if (models[root]) {
          return {
            base: cloneBaseShape(models[root].base),
            silhouetteHeight: models[root].silhouetteHeight,
            matchedModelId: models[root].id,
          };
        }
      }
    }

    const parts = lowerId.split("_");
    while (parts.length > 2) {
      parts.pop();
      const candidateId = parts.join("_");
      if (models[candidateId]) {
        return {
          base: cloneBaseShape(models[candidateId].base),
          silhouetteHeight: models[candidateId].silhouetteHeight,
          matchedModelId: models[candidateId].id,
        };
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
        return {
          base: cloneBaseShape(m.base),
          silhouetteHeight: m.silhouetteHeight,
          matchedModelId: m.id,
        };
      }
      if (!strippedMatch && strippedNorm && mNorm === strippedNorm) {
        strippedMatch = m;
      }
    }

    if (strippedMatch) {
      return {
        base: cloneBaseShape(strippedMatch.base),
        silhouetteHeight: strippedMatch.silhouetteHeight,
        matchedModelId: strippedMatch.id,
      };
    }
  }

  const fallbackBase = inferArchetypeBaseFallback(rawId, rawName);
  return {
    base: fallbackBase,
    silhouetteHeight: lookupSilhouetteHeight(fallbackBase, ruleset.baseCatalog),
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

  const collectByAbilityId = (abilityId: string) => {
    const ab = catalog.abilities[abilityId];
    if (ab?.aura) pushAura(ab.aura);
  };

  const collectByEquipment = (eq: CatalogEquipmentDef) => {
    if (eq.aura) pushAura(eq.aura);
    if (eq.abilityIds) {
      for (const aid of eq.abilityIds) {
        collectByAbilityId(aid);
      }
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
      pushAura(ab.aura);
      continue;
    }

    const up = catalog.upgrades[token] ?? catalog.upgrades[lower];
    if (up) {
      pushAura(up.aura);
      continue;
    }

    const adv = catalog.advancements[token] ?? catalog.advancements[lower];
    if (adv) {
      pushAura(adv.aura);
      continue;
    }

    // 2. Fallback normalized display-name lookup
    const normName = normalizeLookupKey(token);
    const byName = auraIndex.byNormalizedName.get(normName);
    if (byName) {
      for (const aura of byName) {
        pushAura(aura);
      }
    }
  }

  return [...collected.values()].sort(
    (a, b) => a.radiusInches - b.radiusInches || a.label.localeCompare(b.label)
  );
}
