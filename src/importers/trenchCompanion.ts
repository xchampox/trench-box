import type { DeployWarbandUnitInput } from "../engine/state";
import type {
  BaseShape,
  RulesetConstants,
  UnitAura,
  UnitCombatStats,
  UnitLoadout,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
} from "../engine/types";
import {
  COURT_SIN_FACTION_IDS,
  extractInitialKeywordMarkers,
  lookupBaseCatalogSilhouetteHeight,
  resolveCatalogFaction,
  resolveCatalogModel,
  resolveFactionFromNameHint,
  resolveModelBase,
  resolveUnitAuras,
  type CourtDeadlySin,
} from "../rulesets/v1_0";

export interface StagedWarbandModel {
  stagingIndex: number;
  checked: boolean;
  code: string;
  codeManuallyEdited: boolean;
  customName: string;
  modelId: string;
  modelName: string;
  base: BaseShape;
  silhouetteHeight: number;
  explicitSilhouetteHeight?: number;
  move: number;
  fly: boolean;
  auras: UnitAura[];
  keywords: string[];
  initialMarkers: Record<string, number>;
  stats: UnitCombatStats;
  loadout: UnitLoadout;
}

export interface ParsedTrenchCompanionWarband {
  warbandId: string;
  warbandUrl?: string;
  warbandName: string;
  inferredFactionId?: string;
  inferredFactionName?: string;
  ducatBank: number;
  gloryBank: number;
  ducatRating: number;
  gloryRating: number;
  models: StagedWarbandModel[];
}

export type ParseWarbandResult =
  | { ok: true; warband: ParsedTrenchCompanionWarband }
  | { ok: false; error: string; isMatchStatePayload?: boolean };

const CODE_STOP_WORDS = new Set([
  "OF",
  "THE",
  "AND",
  "A",
  "AN",
  "IN",
  "ON",
  "AT",
  "TO",
  "FOR",
  "WITH",
  "BY",
  "FROM",
]);

const MACHINE_ARMOUR_IDS = new Set([
  "eq_machinearmour",
  "eq_highlandmachinearmour",
  "up_machinearmour",
  "up_highlandmachinearmour",
]);

const MACHINE_ARMOUR_NAMES = new Set([
  "machine armour",
  "machine armor",
  "celtic machine armour",
  "celtic machine armor",
]);

function normalizeAsciiAlphaNumWords(raw: string): string[] {
  const ascii = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toUpperCase();
  return ascii.split(/[^A-Z0-9]+/).filter((w) => w.length > 0);
}

/**
 * Derives a clean 2–3 character uppercase alphanumeric stem from a custom model name,
 * capping strictly to at most the first 2–3 content-word initials even on 100–130 char lore names:
 * - 1 word: first 2 chars ("Wretched" -> "WR", "''Sniper''" -> "SN")
 * - 2 content words: 2 initials ("Big Boss" -> "BB", "S******er" -> "SE")
 * - 3+ content words: 3 initials ("Desecrated Saint of Sloth" -> "DSS", 128-char lore name -> 3 chars)
 */
export function deriveTokenCodeStem(
  customName: string,
  fallbackModelName = "Unit"
): string {
  const extract = (input: string): string | null => {
    const words = normalizeAsciiAlphaNumWords(input);
    if (words.length === 0) return null;
    if (words.length === 1) {
      return words[0].length >= 2 ? words[0].slice(0, 2) : words[0];
    }
    const filtered = words.filter((w) => !CODE_STOP_WORDS.has(w));
    const chosen = filtered.length >= 2 ? filtered : words;
    if (chosen.length >= 3) {
      return `${chosen[0][0]}${chosen[1][0]}${chosen[2][0]}`;
    }
    return `${chosen[0][0]}${chosen[1][0]}`;
  };

  const primary = extract(customName);
  const secondary = extract(fallbackModelName);

  if (primary && primary.length >= 2) {
    return primary.slice(0, 3);
  }
  if (primary && primary.length === 1) {
    const pad = secondary && secondary.length > 0 ? secondary[0] : "U";
    return `${primary}${pad}`.slice(0, 3);
  }
  if (secondary && secondary.length >= 2) {
    return secondary.slice(0, 3);
  }
  return "UN";
}

/**
 * Generates clean, unique 2–3 character alphanumeric token codes across a roster batch,
 * numbering duplicates cleanly ("WR1", "WR2", "DS1", "DS2") while keeping unique stems short
 * ("BB", "SN", "DSS") and avoiding collisions with `existingBoardCodes`.
 */
export function generateSmartTokenCodes(
  items: readonly { name: string; modelName: string }[],
  existingBoardCodes?: Iterable<string>
): string[] {
  const used = new Set<string>();
  if (existingBoardCodes) {
    for (const c of existingBoardCodes) {
      const clean = c.trim().toUpperCase();
      if (clean) used.add(clean);
    }
  }

  const stems = items.map((item) =>
    deriveTokenCodeStem(item.name, item.modelName)
  );
  const prefixBatchCounts = new Map<string, number>();
  const stemBatchCounts = new Map<string, number>();
  for (const stem of stems) {
    stemBatchCounts.set(stem, (stemBatchCounts.get(stem) ?? 0) + 1);
    const pref = stem.slice(0, 2);
    prefixBatchCounts.set(pref, (prefixBatchCounts.get(pref) ?? 0) + 1);
  }

  const nextNumByPrefix = new Map<string, number>();
  const codes: string[] = [];

  for (const stem of stems) {
    const isDuplicateInBatch = (stemBatchCounts.get(stem) ?? 0) > 1;
    if (!isDuplicateInBatch && !used.has(stem)) {
      used.add(stem);
      codes.push(stem.slice(0, 3));
      continue;
    }

    const numPrefix = stem.slice(0, 2);
    let n = nextNumByPrefix.get(numPrefix) ?? 1;
    while (used.has(`${numPrefix}${n}`)) {
      n++;
    }
    const numbered = `${numPrefix}${n}`;
    used.add(numbered);
    nextNumByPrefix.set(numPrefix, n + 1);
    codes.push(numbered);
  }

  return codes;
}

/**
 * Recomputes token codes for all unedited staged models against a fresh set of
 * `existingBoardCodes` (e.g. when toggling Target Side or Replace vs Append mode),
 * preserving any codes the user manually customized.
 */
export function refreshAutoStagedCodes(
  models: StagedWarbandModel[],
  existingBoardCodes: Iterable<string>
): void {
  const reserved = new Set<string>();
  for (const c of existingBoardCodes) {
    const clean = c.trim().toUpperCase();
    if (clean) reserved.add(clean);
  }
  for (const m of models) {
    if (m.codeManuallyEdited && m.code.trim()) {
      reserved.add(m.code.trim().toUpperCase());
    }
  }

  const autoModels = models.filter((m) => !m.codeManuallyEdited);
  const freshCodes = generateSmartTokenCodes(
    autoModels.map((m) => ({ name: m.customName, modelName: m.modelName })),
    reserved
  );
  for (let i = 0; i < autoModels.length; i++) {
    autoModels[i].code = freshCodes[i];
  }
}

function parseNonNegInt(raw: unknown, fallback = 0): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  if (typeof raw === "string" && raw.trim()) {
    const n = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return fallback;
}

/**
 * Parses Trench Companion dice stats ("+3", "-1", "0", "-", null) into `number | null`.
 */
export function parseNullableStatDice(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed === "-" ||
      trimmed === "–" ||
      trimmed === "—" ||
      /^n\/?a$/i.test(trimmed)
    ) {
      return null;
    }
    const m = trimmed.match(/^[+-]?\d+/);
    if (m) {
      const parsed = Number.parseInt(m[0], 10);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

export function parseStatArmour(raw: unknown): number {
  const parsed = parseNullableStatDice(raw);
  return parsed ?? 0;
}

/**
 * Parses Trench Companion `"stat-move"` (e.g. `"8\"/Flying"`, `"6\"/Infantry"`)
 * combined with model keywords (`"kw_flying"` / `"FLYING"`) into `{ move, fly }`.
 */
export function parseMoveAndFly(
  rawStatMove: unknown,
  keywords: readonly UnitLoadoutEntryRef[],
  fallbackMove = 6,
  fallbackFly = false
): { move: number; fly: boolean } {
  let move = fallbackMove;
  let moveStr = "";

  if (typeof rawStatMove === "number" && Number.isFinite(rawStatMove)) {
    move = Math.max(0, rawStatMove);
  } else if (typeof rawStatMove === "string") {
    moveStr = rawStatMove.trim();
    const numMatch = moveStr.match(/\d+(?:\.\d+)?/);
    if (numMatch) {
      const val = Number.parseFloat(numMatch[0]);
      if (Number.isFinite(val) && val >= 0) {
        move = val;
      }
    }
  }

  const hasMoveFlying = /flying/i.test(moveStr);
  const hasExplicitInfantry = /infantry/i.test(moveStr);
  const hasKeywordFlying = keywords.some((kw) => {
    const idLower = kw.id.toLowerCase();
    const nameUpper = kw.name.toUpperCase();
    return (
      idLower === "kw_flying" ||
      idLower === "gl_flying" ||
      nameUpper === "FLYING" ||
      nameUpper === "FLY"
    );
  });

  const fly =
    hasMoveFlying ||
    hasKeywordFlying ||
    (!moveStr && !hasExplicitInfantry && fallbackFly);

  return { move, fly };
}

function parseEntryRefArray(
  rawArr: unknown,
  idKey: string,
  nameKey: string,
  options?: { preserveDuplicateCounts?: boolean; normalizePrefix?: "injury" | "keyword" }
): UnitLoadoutEntryRef[] {
  if (!Array.isArray(rawArr)) return [];

  const grouped = new Map<
    string,
    { id: string; baseName: string; count: number }
  >();

  for (const rawItem of rawArr) {
    let rawId = "";
    let rawName = "";

    if (typeof rawItem === "string") {
      rawName = rawItem.trim();
      rawId = rawName;
    } else if (rawItem && typeof rawItem === "object") {
      const rec = rawItem as Record<string, unknown>;
      rawId = typeof rec[idKey] === "string" ? (rec[idKey] as string).trim() : "";
      rawName =
        typeof rec[nameKey] === "string" ? (rec[nameKey] as string).trim() : "";
    }

    if (!rawId && !rawName) continue;

    if (options?.normalizePrefix === "injury" && rawId.toLowerCase().startsWith("ij_")) {
      rawId = `in_${rawId.slice(3)}`;
    } else if (
      options?.normalizePrefix === "keyword" &&
      rawId.toLowerCase().startsWith("gl_")
    ) {
      rawId = `kw_${rawId.slice(3)}`;
    }

    const id = rawId || rawName;
    const baseName = rawName || rawId;
    const dedupeKey = (rawId || rawName).toLowerCase();

    const existing = grouped.get(dedupeKey);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(dedupeKey, { id, baseName, count: 1 });
    }
  }

  const out: UnitLoadoutEntryRef[] = [];
  for (const item of grouped.values()) {
    const displayName =
      options?.preserveDuplicateCounts && item.count > 1
        ? `${item.baseName} (×${item.count})`
        : item.baseName;
    out.push({
      id: item.id,
      name: displayName,
    });
  }
  return out;
}

function parseEquipmentArray(rawArr: unknown): {
  equipment: UnitLoadoutEquipmentRef[];
  auraTokens: string[];
} {
  if (!Array.isArray(rawArr)) {
    return { equipment: [], auraTokens: [] };
  }

  const auraTokens: string[] = [];
  const grouped = new Map<
    string,
    {
      id: string;
      name: string;
      type?: string;
      count: number;
      abilityIds: Set<string>;
    }
  >();

  for (const rawItem of rawArr) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const rec = rawItem as Record<string, unknown>;

    const rawId =
      typeof rec["equipment-id"] === "string"
        ? (rec["equipment-id"] as string).trim()
        : "";
    const rawName =
      typeof rec["equipment-name"] === "string"
        ? (rec["equipment-name"] as string).trim()
        : "";
    const rawType =
      typeof rec["equipment-type"] === "string"
        ? (rec["equipment-type"] as string).trim()
        : "";

    if (!rawId && !rawName) continue;

    if (rawId) auraTokens.push(rawId);
    if (rawName) auraTokens.push(rawName);

    const abilityIds = new Set<string>();
    const rawEqAbilities = rec["equipment-abilities"];
    if (Array.isArray(rawEqAbilities)) {
      for (const rawAb of rawEqAbilities) {
        if (!rawAb || typeof rawAb !== "object") continue;
        const abRec = rawAb as Record<string, unknown>;
        const abId =
          typeof abRec["ability-id"] === "string"
            ? (abRec["ability-id"] as string).trim()
            : "";
        const abName =
          typeof abRec["ability-name"] === "string"
            ? (abRec["ability-name"] as string).trim()
            : "";
        if (abId) {
          abilityIds.add(abId);
          auraTokens.push(abId);
        }
        if (abName) {
          auraTokens.push(abName);
        }
      }
    }

    const id = rawId || rawName;
    const name = rawName || rawId;
    const groupKey = (rawId || rawName).toLowerCase();

    const existing = grouped.get(groupKey);
    if (existing) {
      existing.count += 1;
      for (const aid of abilityIds) {
        existing.abilityIds.add(aid);
      }
      if (!existing.type && rawType) {
        existing.type = rawType;
      }
    } else {
      grouped.set(groupKey, {
        id,
        name,
        ...(rawType ? { type: rawType } : {}),
        count: 1,
        abilityIds,
      });
    }
  }

  const equipment: UnitLoadoutEquipmentRef[] = [];
  for (const item of grouped.values()) {
    const entry: UnitLoadoutEquipmentRef = {
      id: item.id,
      name: item.name,
    };
    if (item.type) {
      entry.type = item.type;
    }
    if (item.count > 1) {
      entry.count = item.count;
    }
    if (item.abilityIds.size > 0) {
      entry.abilityIds = [...item.abilityIds];
    }
    equipment.push(entry);
  }

  return { equipment, auraTokens };
}

function hasMachineArmourUpgrade(
  equipment: readonly UnitLoadoutEquipmentRef[],
  upgrades: readonly UnitLoadoutEntryRef[]
): boolean {
  for (const eq of equipment) {
    if (
      MACHINE_ARMOUR_IDS.has(eq.id.toLowerCase()) ||
      MACHINE_ARMOUR_NAMES.has(eq.name.toLowerCase())
    ) {
      return true;
    }
  }
  for (const up of upgrades) {
    if (
      MACHINE_ARMOUR_IDS.has(up.id.toLowerCase()) ||
      MACHINE_ARMOUR_NAMES.has(up.name.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}

function extractRawKeywordInputs(
  rawArr: unknown,
  fallbackKeywords?: readonly string[]
): (string | { id?: string; name?: string })[] {
  if (Array.isArray(rawArr) && rawArr.length > 0) {
    const out: (string | { id?: string; name?: string })[] = [];
    for (const item of rawArr) {
      if (typeof item === "string") {
        out.push(item);
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const id =
          typeof rec["keyword-id"] === "string"
            ? (rec["keyword-id"] as string).trim()
            : "";
        const name =
          typeof rec["keyword-name"] === "string"
            ? (rec["keyword-name"] as string).trim()
            : "";
        if (id || name) out.push({ id, name });
      }
    }
    return out;
  }
  return fallbackKeywords ? [...fallbackKeywords] : [];
}

/**
 * Parses and validates a raw Trench Companion warband JSON string 1-to-1 into
 * staged warband models ready for pre-deploy inspection.
 */
export function parseTrenchCompanionWarband(
  rawJson: string,
  ruleset: RulesetConstants,
  existingBoardCodes?: Iterable<string>
): ParseWarbandResult {
  const trimmed = rawJson.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    return {
      ok: false,
      error:
        "JSON input is empty. Export/copy a warband JSON from Trench Companion and paste it here.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON syntax";
    return {
      ok: false,
      error: `Malformed JSON: ${msg}`,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      error: "Expected a JSON object exported from Trench Companion.",
    };
  }

  const root = parsed as Record<string, unknown>;

  // Guard against accidentally pasting a Trench Box MatchState / STATE JSON payload
  if (
    root.schemaVersion === 1 ||
    ("rosters" in root && "units" in root && "board" in root)
  ) {
    return {
      ok: false,
      isMatchStatePayload: true,
      error:
        "This looks like a Trench Box Match State (.tc-match.json / STATE) rather than a Trench Companion warband export. Use 'Paste STATE' or 'Import File' in Card 4 (Save & State Bridge) to load a match save.",
    };
  }

  if (!Array.isArray(root.models)) {
    return {
      ok: false,
      error:
        "Unrecognized JSON payload: missing top-level \"models\" array from Trench Companion warband export.",
    };
  }

  if (root.models.length === 0) {
    return {
      ok: false,
      error: "This Trench Companion warband export contains 0 models.",
    };
  }

  const warbandId =
    typeof root["warband-id"] === "string" && root["warband-id"].trim()
      ? (root["warband-id"] as string).trim()
      : "tc_warband";
  const warbandUrl =
    typeof root["warband-url"] === "string" && root["warband-url"].trim()
      ? (root["warband-url"] as string).trim()
      : undefined;
  const warbandName =
    typeof root["warband-name"] === "string" && root["warband-name"].trim()
      ? (root["warband-name"] as string).trim()
      : "Imported Warband";

  const ducatBank = parseNonNegInt(root["ducat-bank"], 0);
  const gloryBank = parseNonNegInt(root["glory-bank"], 0);
  const ducatRating = parseNonNegInt(root["ducat-rating"], 0);
  const gloryRating = parseNonNegInt(root["glory-rating"], 0);

  const factionTally = new Map<string, number>();
  const subfactionTally = new Map<string, number>();
  const draftModels: Omit<StagedWarbandModel, "code">[] = [];

  const bumpSubfactionIfVariant = (fid: string | undefined | null) => {
    if (!fid) return;
    const fDef = ruleset.catalog.factions[fid];
    if (fDef && (fDef.extends || fDef.parentId)) {
      subfactionTally.set(fDef.id, (subfactionTally.get(fDef.id) ?? 0) + 1);
    }
  };

  const inspectTokenForSubfaction = (rawId: string | undefined) => {
    if (!rawId) return;
    const low = rawId.trim().toLowerCase();
    if (!low) return;
    if (
      low === "eq_shroudofbalak" ||
      low === "up_shroudofbalak" ||
      low === "ab_witchknight" ||
      low === "up_dispassionategaze" ||
      low === "ab_taediumoperandi"
    ) {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.sloth);
      return;
    }
    if (low === "eq_gloriouslight") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.pride);
      return;
    }
    if (low === "eq_naamahritescourge") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.lust);
      return;
    }
    if (low === "eq_ironmaidenflail" || low === "up_eateroftheflesh") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.gluttony);
      return;
    }
    if (low === "ab_hellfirespit") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.wrath);
      return;
    }
    for (const [sin, fid] of Object.entries(COURT_SIN_FACTION_IDS) as Array<
      [CourtDeadlySin, string]
    >) {
      if (
        low === `md_desecratedsaint_${sin}` ||
        low === `ab_demonicaura_${sin}` ||
        low.startsWith(`up_goetic_${sin}_`)
      ) {
        bumpSubfactionIfVariant(fid);
        return;
      }
    }
    const catUp = ruleset.catalog.upgrades[low];
    if (catUp?.factionId) {
      bumpSubfactionIfVariant(catUp.factionId);
    }
  };

  for (let idx = 0; idx < root.models.length; idx++) {
    const rawModel = root.models[idx];
    if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) {
      return {
        ok: false,
        error: `Invalid model object at models[${idx}].`,
      };
    }

    const m = rawModel as Record<string, unknown>;
    const rawModelId =
      typeof m["model-id"] === "string" ? (m["model-id"] as string).trim() : "";
    const catalogDirect = rawModelId
      ? resolveCatalogModel(ruleset.catalog, rawModelId)
      : undefined;

    const rawModelName =
      typeof m["model-name"] === "string"
        ? (m["model-name"] as string).trim()
        : "";
    const modelName =
      rawModelName || catalogDirect?.name || rawModelId || `Model ${idx + 1}`;

    const rawCustomName =
      typeof m.name === "string" ? (m.name as string).trim() : "";
    const customName = rawCustomName || modelName;

    // Resolve official v1.0 base & silhouette height
    const resolvedBase = resolveModelBase(rawModelId, modelName, ruleset.id);
    const matchedCatalogModel =
      catalogDirect ??
      (resolvedBase.matchedModelId
        ? ruleset.catalog.models[resolvedBase.matchedModelId]
        : undefined);

    if (matchedCatalogModel?.factionId) {
      const fid = matchedCatalogModel.factionId;
      factionTally.set(fid, (factionTally.get(fid) ?? 0) + 1);
      bumpSubfactionIfVariant(fid);
    }

    // Parse equipment, abilities, upgrades, advancements, injuries, keywords
    const { equipment, auraTokens: eqAuraTokens } = parseEquipmentArray(
      m.equipment
    );
    const abilities = parseEntryRefArray(
      m.abilities,
      "ability-id",
      "ability-name"
    );
    const upgrades = parseEntryRefArray(
      m.upgrades,
      "upgrade-id",
      "upgrade-name"
    );
    const advancements = parseEntryRefArray(
      m.advancements,
      "advancement-id",
      "advancement-name",
      { preserveDuplicateCounts: true }
    );
    const injuries = parseEntryRefArray(
      m.injuries,
      "injury-id",
      "injury-name",
      { preserveDuplicateCounts: true, normalizePrefix: "injury" }
    );
    const keywordRefs = parseEntryRefArray(
      m.keywords,
      "keyword-id",
      "keyword-name",
      { normalizePrefix: "keyword" }
    );

    for (const eq of equipment) inspectTokenForSubfaction(eq.id);
    for (const ab of abilities) inspectTokenForSubfaction(ab.id);
    for (const up of upgrades) inspectTokenForSubfaction(up.id);

    // Edge-case check: Machine Armour upgrades <40mm round bases to 40mm round
    let base: BaseShape = resolvedBase.base;
    const explicitSilhouetteHeight =
      matchedCatalogModel?.silhouetteHeight ??
      resolvedBase.explicitSilhouetteHeight;
    if (
      base.kind === "round" &&
      base.mm < 40 &&
      hasMachineArmourUpgrade(equipment, upgrades)
    ) {
      base = { kind: "round", mm: 40 };
    }
    const silhouetteHeight =
      explicitSilhouetteHeight ??
      lookupBaseCatalogSilhouetteHeight(base, ruleset.baseCatalog);

    // Seed initial Blessing markers from kw_blessed_N / BLESSED N keywords
    const initialMarkers = extractInitialKeywordMarkers(
      extractRawKeywordInputs(m.keywords, matchedCatalogModel?.keywords),
      ruleset
    );

    // Parse Move + Fly
    const { move, fly } = parseMoveAndFly(
      m["stat-move"],
      keywordRefs,
      matchedCatalogModel?.defaultMove ?? 6,
      Boolean(matchedCatalogModel?.fly)
    );

    // Parse Combat Stats & Cost
    const meleeDice = parseNullableStatDice(m["stat-melee"]);
    const rangedDice = parseNullableStatDice(m["stat-ranged"]);
    const armour = parseStatArmour(m["stat-armour"]);

    const costObj =
      m.cost && typeof m.cost === "object" && !Array.isArray(m.cost)
        ? (m.cost as Record<string, unknown>)
        : {};
    const costDucats = parseNonNegInt(costObj.ducats, 0);
    const costGlory = parseNonNegInt(costObj.glory, 0);

    // Resolve deduplicated persistent board auras across all IDs + trimmed names
    const auraLookupTokens: string[] = [];
    if (rawModelId) auraLookupTokens.push(rawModelId);
    if (resolvedBase.matchedModelId) {
      auraLookupTokens.push(resolvedBase.matchedModelId);
    }
    auraLookupTokens.push(...eqAuraTokens);
    for (const entry of abilities) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    for (const entry of upgrades) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    for (const entry of advancements) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    const auras = resolveUnitAuras(auraLookupTokens, ruleset.id);

    const keywordLabels = keywordRefs.map((k) => k.name.toUpperCase());
    if (fly && !keywordLabels.includes("FLYING")) {
      keywordLabels.push("FLYING");
    }

    draftModels.push({
      stagingIndex: idx,
      checked: true,
      codeManuallyEdited: false,
      customName,
      modelId: rawModelId || resolvedBase.matchedModelId || "",
      modelName,
      base,
      silhouetteHeight,
      ...(explicitSilhouetteHeight !== undefined
        ? { explicitSilhouetteHeight }
        : {}),
      move,
      fly,
      auras,
      keywords: keywordLabels,
      initialMarkers,
      stats: {
        meleeDice,
        rangedDice,
        armour,
        costDucats,
        costGlory,
      },
      loadout: {
        equipment,
        abilities,
        upgrades,
        advancements,
        injuries,
        keywords: keywordRefs,
      },
    });
  }

  const codes = generateSmartTokenCodes(
    draftModels.map((m) => ({ name: m.customName, modelName: m.modelName })),
    existingBoardCodes
  );

  const stagedModels: StagedWarbandModel[] = draftModels.map((m, idx) => ({
    ...m,
    code: codes[idx],
  }));

  let inferredFactionId: string | undefined;

  // 1. Check explicit root faction / subfaction / variant fields first
  for (const key of [
    "subfaction-id",
    "variant-id",
    "subfaction",
    "variant",
    "faction-id",
    "faction",
  ]) {
    const rawVal = root[key];
    if (typeof rawVal === "string" && rawVal.trim()) {
      const resolved =
        resolveCatalogFaction(ruleset.catalog, rawVal.trim())?.id ??
        resolveFactionFromNameHint(ruleset.catalog, rawVal.trim());
      if (resolved) {
        inferredFactionId = resolved;
        break;
      }
    }
  }

  // 2. Tally base faction across models
  let bestBaseFid: string | undefined;
  let bestTally = 0;
  for (const [fid, count] of factionTally.entries()) {
    if (count > bestTally) {
      bestTally = count;
      bestBaseFid = fid;
    }
  }

  // 3. Check warband name hint for a specific subfaction variant
  if (!inferredFactionId || !ruleset.catalog.factions[inferredFactionId]?.extends) {
    const fromWarbandName = resolveFactionFromNameHint(
      ruleset.catalog,
      warbandName
    );
    if (fromWarbandName) {
      const fDef = ruleset.catalog.factions[fromWarbandName];
      if (
        !inferredFactionId ||
        (fDef &&
          (fDef.extends === (inferredFactionId ?? bestBaseFid) ||
            fDef.parentId === (inferredFactionId ?? bestBaseFid)))
      ) {
        inferredFactionId = fromWarbandName;
      }
    }
  }

  // 4. Prefer a detected subfaction variant (e.g. Silk Bed of Sloth) over its parent base faction
  if (!inferredFactionId || !ruleset.catalog.factions[inferredFactionId]?.extends) {
    const parentTarget = inferredFactionId ?? bestBaseFid;
    let bestSubFid: string | undefined;
    let bestSubCount = 0;
    for (const [sfid, count] of subfactionTally.entries()) {
      const sfDef = ruleset.catalog.factions[sfid];
      if (
        !parentTarget ||
        sfDef?.extends === parentTarget ||
        sfDef?.parentId === parentTarget
      ) {
        if (count > bestSubCount) {
          bestSubCount = count;
          bestSubFid = sfid;
        }
      }
    }
    if (bestSubFid) {
      inferredFactionId = bestSubFid;
    }
  }

  if (!inferredFactionId) {
    inferredFactionId = bestBaseFid;
  }

  // 5. Apply Sloth `Witch Knight` (+1 DICE Ranged) to staged Sloth Hell Knights if exported with 0D
  if (inferredFactionId === COURT_SIN_FACTION_IDS.sloth) {
    for (const sm of stagedModels) {
      if (
        sm.modelId.toLowerCase() === "md_hellknight" &&
        (sm.stats.rangedDice === null || sm.stats.rangedDice < 1)
      ) {
        sm.stats.rangedDice = 1;
      }
    }
  }

  const inferredFactionName = inferredFactionId
    ? resolveCatalogFaction(ruleset.catalog, inferredFactionId)?.name
    : undefined;

  return {
    ok: true,
    warband: {
      warbandId,
      ...(warbandUrl ? { warbandUrl } : {}),
      warbandName,
      ...(inferredFactionId ? { inferredFactionId } : {}),
      ...(inferredFactionName ? { inferredFactionName } : {}),
      ducatBank,
      gloryBank,
      ducatRating,
      gloryRating,
      models: stagedModels,
    },
  };
}

export function stagedModelToDeployUnit(
  model: StagedWarbandModel
): DeployWarbandUnitInput {
  return {
    code: model.code.trim() || deriveTokenCodeStem(model.customName, model.modelName),
    name: model.customName,
    unitType: model.modelName,
    unitTypeLabel: model.modelName,
    ...(model.modelId ? { modelId: model.modelId } : {}),
    base: structuredClone(model.base),
    silhouetteHeight: model.silhouetteHeight,
    move: model.move,
    fly: model.fly,
    keywords: [...model.keywords],
    auras: model.auras.map((a) => ({ ...a })),
    ...(Object.keys(model.initialMarkers).length > 0
      ? { initialMarkers: { ...model.initialMarkers } }
      : {}),
    stats: structuredClone(model.stats),
    loadout: structuredClone(model.loadout),
  };
}
