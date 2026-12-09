#!/usr/bin/env node
/**
 * Milestone 2 Pass 1 — Reusable Trench Crusade v1.0 Catalog Compiler
 *
 * Merges reference data from:
 *  - docs/ref-data/trenchcompaniondatasnapshot/data (canonical Trench Companion IDs & v1.0 stats/bases)
 *  - docs/ref-data/trenchcrusadedata/data/data (v1.0.2 glossary definitions & supplement entries)
 *  - Live Trench Companion v1.0 delta entries (sin-split Desecrated Saints, Totemic, Soporific Smog, Beacon of Corruption)
 *
 * Emits a clean, compact, deterministic JSON file at src/rulesets/v1_0/catalog.json.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const CONSTANTS_PATH = path.join(ROOT_DIR, "src/rulesets/v1_0/constants.json");
const OUTPUT_PATH = path.join(ROOT_DIR, "src/rulesets/v1_0/catalog.json");

const TCS_DIR = path.join(ROOT_DIR, "docs/ref-data/trenchcompaniondatasnapshot/data");
const TCD_DIR = path.join(ROOT_DIR, "docs/ref-data/trenchcrusadedata/data/data");

function readJson(relOrAbsPath) {
  const full = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.join(ROOT_DIR, relOrAbsPath);
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

/* ============================================================================
 * 1. Canonical ID & Faction Normalization
 * ========================================================================== */

const FACTION_ID_ALIASES = {
  fc_court: "fc_courtofthesevenheadedserpent",
  fc_blackgrail: "fc_cultoftheblackgrail",
};

function normalizeFactionId(rawId) {
  if (!rawId || typeof rawId !== "string" || rawId === "fc_none") return undefined;
  return FACTION_ID_ALIASES[rawId] ?? rawId;
}

function normalizeKeywordId(rawId) {
  if (!rawId || typeof rawId !== "string") return "";
  if (rawId.startsWith("gl_")) {
    return "kw_" + rawId.slice(3);
  }
  return rawId;
}

function normalizeInjuryId(rawId) {
  if (!rawId || typeof rawId !== "string") return "";
  if (rawId.startsWith("ij_")) {
    return "in_" + rawId.slice(3);
  }
  return rawId;
}

/* ============================================================================
 * 2. Plain-Text Rules AST Cleaner
 * ========================================================================== */

function stripMarkup(str) {
  if (!str || typeof str !== "string") return "";
  return str
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2013|\u2014/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function getNodeDescType(tags) {
  if (!tags) return { descType: "default", isLore: false };
  if (Array.isArray(tags)) {
    let descType = "default";
    let isLore = false;
    for (const t of tags) {
      if (t && t.tag_name === "desc_type" && typeof t.val === "string") {
        descType = t.val;
      }
      if (t && (t.tag_name === "lore" || t.val === "lore")) {
        isLore = true;
      }
    }
    return { descType, isLore };
  }
  if (typeof tags === "object") {
    const descType = typeof tags.desc_type === "string" ? tags.desc_type : "default";
    const isLore = Boolean(tags.lore);
    return { descType, isLore };
  }
  return { descType: "default", isLore: false };
}

/**
 * Flattens nested TCS / TCD description arrays into clean, compact plain text,
 * excluding pure lore/flavour nodes and resolving TCD addon references when provided.
 */
function flattenDescription(nodes, tcdAddonLookup = null, depth = 0) {
  if (!nodes || depth > 8) return "";
  if (typeof nodes === "string") return stripMarkup(nodes);
  if (!Array.isArray(nodes)) {
    if (typeof nodes === "object") {
      return flattenDescription([nodes], tcdAddonLookup, depth);
    }
    return "";
  }

  const parts = [];
  for (const node of nodes) {
    if (!node) continue;
    if (typeof node === "string") {
      const cleaned = stripMarkup(node);
      if (cleaned) parts.push(cleaned);
      continue;
    }
    if (typeof node !== "object") continue;

    const { descType, isLore } = getNodeDescType(node.tags);
    if (isLore || descType === "gap") continue;

    if (descType === "addon") {
      const addonId = typeof node.content === "string" ? node.content.trim() : "";
      if (addonId && tcdAddonLookup && tcdAddonLookup.has(addonId)) {
        const addon = tcdAddonLookup.get(addonId);
        const subText = flattenDescription(addon.description, tcdAddonLookup, depth + 1);
        if (subText) {
          parts.push(`${stripMarkup(addon.name)}: ${subText}`);
        }
      }
      continue;
    }

    const own = stripMarkup(node.content ?? "");
    const sub = flattenDescription(node.subcontent, tcdAddonLookup, depth + 1);

    if (descType === "effect" && own.toLowerCase() === "rule:") {
      if (sub) parts.push(sub);
      continue;
    }

    if (descType === "subeffect") {
      if (own && sub) {
        const sep = own.endsWith(":") ? " " : ": ";
        parts.push(`${own}${sep}${sub}`);
      } else if (own) {
        parts.push(own);
      } else if (sub) {
        parts.push(sub);
      }
      continue;
    }

    if (own && sub) {
      parts.push(`${own} ${sub}`);
    } else if (own) {
      parts.push(own);
    } else if (sub) {
      parts.push(sub);
    }
  }

  return parts
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}

/* ============================================================================
 * 3. Base Shapes, Silhouette Height & Verified Official v1.0 Base Map
 * ========================================================================== */

const round = (mm) => ({ kind: "round", mm });
const oval = (a, b) => ({
  kind: "oval",
  widthMm: Math.min(a, b),
  lengthMm: Math.max(a, b),
});

/**
 * Explicit verified Official v1.0 base overrides & guarantees.
 * Fixes legacy playtest values in TCD (e.g. Lord of Tumours 40->50,
 * Mechanised Heavy Infantry 32->40, Artillery Witch 25->32) and explicitly
 * locks key models across all factions.
 */
const VERIFIED_BASE_OVERRIDES = {
  // Court of the Seven-Headed Serpent
  md_praetor: round(50),
  md_sorcerer: round(50),
  md_hunterofthelefthandpath: round(32),
  md_hellknight: round(40),
  md_desecratedsaint: round(60),
  md_desecratedsaint_sloth: round(60),
  md_desecratedsaint_pride: round(60),
  md_desecratedsaint_lust: round(60),
  md_desecratedsaint_wrath: round(60),
  md_desecratedsaint_envy: round(60),
  md_desecratedsaint_gluttony: round(60),
  md_desecratedsaint_greed: round(60),
  md_pitlocust: oval(30, 60),
  md_yokefiend: round(32),
  md_wretched: round(25),
  md_wretched_court: round(25),
  md_wretchedheretic: round(25),

  // Heretic Legion
  md_hereticpriest: round(32),
  md_hereticdeathcommando: round(32),
  md_deathcommando: round(32),
  md_hereticchorister: round(32),
  md_heretichorister: round(32),
  md_heretichorister_barbedwirebanshee: round(32),
  md_barbedwirebanshee: round(32),
  md_heretictrooper: round(25),
  md_heretictrooper_mine: round(25),
  md_anointedheavyinfantry: round(32),
  md_annointedheavyinfantry: round(32),
  md_annointedheavyinfantry_trenchghost: round(32),
  md_warwolfassaultbeast: round(50),
  md_artillerywitch: round(32),
  md_artillerywitch_gaswitch: round(32),
  md_artillerywitch_fv_knightsofavarice: round(32),

  // Principality of New Antioch
  md_lieutenant: round(32),
  md_trenchcleric: round(32),
  md_sniperpriest: round(25),
  md_yeoman: round(25),
  md_yeoman_survivor: round(25),
  md_shocktrooper: round(25),
  md_shocktroopers: round(25),
  md_shocktrooper_alba: round(25),
  md_shocktroopersstostruppenofthefreestateofprussia: round(25),
  md_combatengineer: round(25),
  md_combatmedic: round(25),
  md_mechanisedheavyinfantry: round(40),
  md_heavymechanisedinfantry: round(40),
  md_mechanisedheavyinfantry_alba: round(40),
  md_mechanisedheavyinfantry_abyssianna: round(40),
  md_mechanisedheavyinfantry_fv_kingdomofalbaassaultdetachment: round(40),

  // Trench Pilgrims
  md_warprophet: round(32),
  md_castigator: round(32),
  md_communicant: round(40),
  md_crimsoncommunicant: round(40),
  md_communicantantitankhunter: round(40),
  md_trenchpilgrim: round(25),
  md_trenchpilgrim_martyr: round(25),
  md_ecclesiasticprisoner: round(25),
  md_ecclesiasticprisoner_sacredaffliction: round(25),
  md_stigmaticnun: round(25),
  md_stigmaticnun_saintmethodius: round(32),
  md_anchoriteshrine: round(60),
  md_anchoriteshrine_saintmethodius: round(60),
  md_anchoriteshrine_warpilgramageofstmethodius: round(60),

  // Iron Sultanate
  md_yuzbasicaptain: round(32),
  md_jabireanalchemist: round(32),
  md_alchemist: round(32),
  md_sultanateassassin: round(32),
  md_sultanatemasterassassin: round(32),
  md_sultanateassassin_mv_masterassassin: round(32),
  md_azeb: round(25),
  md_azebs: round(25),
  md_azeb_mv_acolyte: round(25),
  md_assassinacolyte: round(25),
  md_sultanatesapper: round(25),
  md_janissaries: round(32),
  md_janissaries_mv_dervish: round(32),
  md_dervish: round(32),
  md_lionofjabir: round(50),
  md_lionsofjabir: oval(30, 60),
  md_brazenbull: round(60),
  md_takwincreation: round(25),
  md_takwincreation_golem: round(25),
  md_homunculus: round(25),

  // Cult of the Black Grail
  md_lordoftumors: round(50),
  md_lordoftumours: round(50),
  md_lordoftumors_hunger: round(50),
  md_plagueknight: round(32),
  md_plagueknight_executor: round(32),
  md_plagueknight_butcherknight: round(40),
  md_plagueknight_fv_dirgeofthegreathegemon: round(32),
  md_executor: round(32),
  md_corpseguard: round(32),
  md_corpseguard_husk: round(32),
  md_houndsoftheblackgrail: oval(30, 60),
  md_houndsoftheblackgrail_prowler: oval(30, 60),
  md_houndoftheblackgrail: oval(30, 60),
  md_grailthrall: round(25),
  md_grailthrall_hunger: round(25),
  md_grailthrall_cradle_hunger: round(25),
  md_ravenous: round(25),
  md_cradleravenous: round(25),
  md_heraldofbeelzebub: round(40),
  md_amalgam: round(60),
  md_matagothag: round(60),
  md_gregorigula: round(60),
  md_gergorigula: round(60),

  // Mercenaries & Campaign Bosses
  md_sineater: round(50),
  md_goeticwarlock: round(40),
  md_goeticwarlock_mv_knightsofavarice: round(40),
  md_scriptureguardian: round(40),
  md_witchburner: round(32),
  md_witchburnergeneral: round(32),
  md_observer: round(32),
  md_combatbiologist: round(32),
  md_mendelistammomonk: round(25),
  md_mamlukfaris: round(32),
  md_mamlukfaris_mv_sipahi: round(32),
  md_sipahi: round(32),
  md_trenchdog: round(25),
  md_guarddog: round(25),
  md_mercydog: round(25),
  md_hellhound: round(25),
  md_martyrdomdog: round(25),
  md_trenchdog_attackdog: round(25),
  md_trenchdog_guarddog: round(25),
  md_trenchdog_hellhound: round(25),
  md_trenchdog_martyrdomdog: round(25),
  md_trenchdog_mercydog: round(25),
  md_wardog: round(25),
  md_helltick: round(25),
  md_beastofnomansland: oval(80, 120),
  md_thebeastofnomansland: oval(80, 120),
  md_thedragon: round(120),
  md_dragon: round(120),
};

/**
 * Weapon/banner-stripped measured physical STL body heights in inches (1" = 25.4mm).
 * Emitted as optional `silhouetteHeight` on CatalogModelEntry in catalog.json; models
 * without an entry omit `silhouetteHeight` and fall back to `ruleset.baseCatalog` defaults.
 */
const VERIFIED_SILHOUETTE_INCHES = {
  // 1.05"
  md_trenchdog: 1.05,
  md_guarddog: 1.05,
  md_mercydog: 1.05,
  md_hellhound: 1.05,
  md_wardog: 1.05,
  md_martyrdomdog: 1.05,
  md_houndsoftheblackgrail: 1.05,
  md_houndsoftheblackgrail_prowler: 1.05,
  md_houndoftheblackgrail: 1.05,

  // 1.40"
  md_wretched: 1.4,
  md_wretched_court: 1.4,
  md_wretchedheretic: 1.4,
  md_grailthrall: 1.4,
  md_grailthrall_hunger: 1.4,
  md_grailthrall_cradle_hunger: 1.4,
  md_ravenous: 1.4,
  md_cradleravenous: 1.4,
  md_azeb: 1.4,
  md_azebs: 1.4,
  md_azeb_mv_acolyte: 1.4,
  md_assassinacolyte: 1.4,
  md_sultanatesapper: 1.4,
  md_sultanateassassin: 1.4,
  md_sultanateassassin_mv_masterassassin: 1.4,
  md_sultanatemasterassassin: 1.4,
  md_janissaries: 1.4,
  md_janissaries_mv_dervish: 1.4,
  md_dervish: 1.4,
  md_mamlukfaris: 1.4,
  md_stigmaticnun: 1.4,
  md_stigmaticnun_saintmethodius: 1.4,
  md_trenchpilgrim: 1.4,
  md_ecclesiasticprisoner: 1.4,
  md_yeoman: 1.4,
  md_shocktrooper: 1.4,
  md_shocktroopers: 1.4,
  md_combatengineer: 1.4,
  md_combatmedic: 1.4,
  md_heretictrooper: 1.4,
  md_sniperpriest: 1.4,

  // 1.55"
  md_hunterofthelefthandpath: 1.55,
  md_deathcommando: 1.55,
  md_hereticdeathcommando: 1.55,
  md_warprophet: 1.55,
  md_hereticpriest: 1.55,
  md_castigator: 1.55,
  md_trenchcleric: 1.55,
  md_lieutenant: 1.55,
  md_alchemist: 1.55,
  md_jabireanalchemist: 1.55,

  // 1.65"
  md_corpseguard: 1.65,
  md_corpseguard_husk: 1.65,
  md_anointedheavyinfantry: 1.65,
  md_annointedheavyinfantry: 1.65,
  md_hereticchorister: 1.65,
  md_heretichorister: 1.65,

  // 1.70"
  md_yokefiend: 1.7,
  md_pitlocust: 1.7,
  md_lionofjabir: 1.7,
  md_lionsofjabir: 1.7,

  // 1.90"
  md_takwincreation_golem: 1.9,

  // 2.15"
  md_hellknight: 2.15,
  md_plagueknight: 2.15,
  md_plagueknight_butcherknight: 2.15,
  md_scriptureguardian: 2.15,
  md_mechanisedheavyinfantry: 2.15,
  md_heavymechanisedinfantry: 2.15,

  // 2.30" / 2.35" / 2.40"
  md_sineater: 2.3,
  md_communicant: 2.35,
  md_warwolfassaultbeast: 2.4,

  // 2.80" / 2.90"
  md_artillerywitch: 2.8,
  md_sorcerer: 2.9,

  // 3.05" / 3.15" / 3.35"
  md_lordoftumors: 3.05,
  md_lordoftumours: 3.05,
  md_lordoftumors_hunger: 3.05,
  md_amalgam: 3.15,
  md_brazenbull: 3.35,

  // 3.20"
  md_matagothag: 3.2,
  md_gergorigula: 3.2,
  md_gregorigula: 3.2,

  // 3.55"
  md_praetor: 3.55,

  // 3.95"
  md_anchoriteshrine: 3.95,
  md_anchoriteshrine_saintmethodius: 3.95,
  md_anchoriteshrine_warpilgramageofstmethodius: 3.95,

  // 4.00"
  md_desecratedsaint: 4.0,
  md_desecratedsaint_sloth: 4.0,
  md_desecratedsaint_pride: 4.0,
  md_desecratedsaint_lust: 4.0,
  md_desecratedsaint_wrath: 4.0,
  md_desecratedsaint_envy: 4.0,
  md_desecratedsaint_gluttony: 4.0,
  md_desecratedsaint_greed: 4.0,
};

const VERIFIED_FLY_OVERRIDES = new Set([
  "md_gergorigula",
  "md_gregorigula",
]);

function parseRawBaseArray(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (raw.length === 1 && typeof raw[0] === "number" && raw[0] > 0) {
    return round(raw[0]);
  }
  if (
    raw.length >= 2 &&
    typeof raw[0] === "number" &&
    typeof raw[1] === "number" &&
    raw[0] > 0 &&
    raw[1] > 0
  ) {
    if (raw[0] === raw[1]) return round(raw[0]);
    return oval(raw[0], raw[1]);
  }
  return null;
}

/**
 * Fallback archetype matcher used only if a model has neither an explicit
 * VERIFIED_BASE_OVERRIDES entry nor a valid raw `base` array in reference JSON.
 */
function inferFallbackBase(modelId, modelName) {
  const hay = `${modelId ?? ""} ${modelName ?? ""}`.toLowerCase();
  if (/locust|hound.*grail|cavalry/.test(hay)) return { base: oval(30, 60), mapped: true };
  if (/desecrated\s*saint|anchorite|shrine|brazen\s*bull|amalgam|matagot|gula|altar/.test(hay)) {
    return { base: round(60), mapped: true };
  }
  if (/praetor|sorcerer|war\s*wolf|lion.*jabir|sin\s*eater|tumou?r/.test(hay)) {
    return { base: round(50), mapped: true };
  }
  if (/hell\s*knight|mechani[sz]ed|communicant|warlock|herald|scripture\s*guardian/.test(hay)) {
    return { base: round(40), mapped: true };
  }
  if (/wretched|dog|hellhound|thrall|ravenous|yeoman|trooper|pilgrim|prisoner|nun|azeb|sapper|medic|engineer|sniper|monk|peasant|tick|homunculus|takwin/.test(hay)) {
    return { base: round(25), mapped: true };
  }
  if (/yoke\s*fiend|hunter|priest|cleric|lieutenant|prophet|castigator|janissar|alchemist|assassin|captain|anointed|annointed|chorister|banshee|plague\s*knight|executor|corpse\s*guard|witch|observer|faris|sipahi|dervish|silahdar|biologist/.test(hay)) {
    return { base: round(32), mapped: true };
  }
  return { base: round(32), mapped: false };
}

/* ============================================================================
 * 4. Verified Persistent Board Auras
 * ========================================================================== */

const VERIFIED_ABILITY_AURAS = {
  ab_totemic: { radiusInches: 1, label: "Totemic" },
  ab_demonicaura_sloth: { radiusInches: 8, label: "Soporific Smog" },
  ab_soporificsmog: { radiusInches: 8, label: "Soporific Smog" },
  ab_demonicaura_pride: { radiusInches: 8, label: "Aura of Pride" },
  ab_demonicaura_wrath: { radiusInches: 8, label: "Seething Heat" },
  ab_seethingheat: { radiusInches: 8, label: "Seething Heat" },
  ab_demonicaura_gluttony: { radiusInches: 8, label: "Aura of Famine" },
  ab_demonicaura_lust: { radiusInches: 4, label: "Aura of Lust" },
  ab_demonicaura_envy: { radiusInches: 12, label: "Aura of Envy" },
  ab_demonicaura_greed: { radiusInches: 12, label: "Aura of Greed" },
  ab_fanfare: { radiusInches: 4, label: "Fanfare" },
  ab_angelicfanfare: { radiusInches: 4, label: "Angelic Fanfare" },
  ab_albabagpipes: { radiusInches: 8, label: "Bagpipes" },
  ab_bagpipes: { radiusInches: 8, label: "Bagpipes" },
  ab_unholyhymns: { radiusInches: 8, label: "Unholy Hymns" },
  ab_deathwail: { radiusInches: 8, label: "Death Wail" },
  ab_onwardschristiansoldiers: { radiusInches: 8, label: "Onward!" },
  ab_onwardchristiansoldiers: { radiusInches: 8, label: "Onward!" },
  ab_maddeningbuzzing: { radiusInches: 8, label: "Maddening Buzz" },
  ab_frenziedfollowers: { radiusInches: 8, label: "Frenzied Followers" },
  ab_cadreofflesh: { radiusInches: 3, label: "Cadre of Flesh" },
  ab_illusions: { radiusInches: 3, label: "Illusions" },
  ab_sinisterwhispers: { radiusInches: 3, label: "Sinister Whispers" },
  ab_hackandhew: { radiusInches: 3, label: "Hack and Hew" },
  ab_searingflames: { radiusInches: 1, label: "Searing Flames" },
  ab_locusofdespair: { radiusInches: 1, label: "Locus of Despair" },
  ab_diseasecarrier: { radiusInches: 1, label: "Disease Carrier" },
  ab_guarddog: { radiusInches: 12, label: "Guard Dog" },
  ab_binoculars: { radiusInches: 16, label: "Binoculars" },
  ab_sandstorm: { radiusInches: 24, label: "Sandstorm" },
};

const VERIFIED_UPGRADE_AURAS = {
  up_goetic_sloth_daemoniummeridianum: { radiusInches: 6, label: "Daemonium" },
  up_daemoniummeridianum: { radiusInches: 6, label: "Daemonium" },
  up_maddeningbuzz: { radiusInches: 8, label: "Maddening Buzz" },
};

const VERIFIED_EQUIPMENT_AURAS = {
  eq_musicalinstrument: { radiusInches: 4, label: "Fanfare" },
  eq_carnyx: { radiusInches: 4, label: "Fanfare" },
  eq_angelicinstrument: { radiusInches: 4, label: "Angelic Fanfare" },
  eq_bagpipes: { radiusInches: 8, label: "Bagpipes" },
  eq_goldencalfaltar: { radiusInches: 3, label: "Illusions" },
  eq_urnofbitterashes: { radiusInches: 3, label: "Sinister Whispers" },
  eq_butcherbayonet: { radiusInches: 3, label: "Hack and Hew" },
  eq_crownofhellfire: { radiusInches: 1, label: "Searing Flames" },
  eq_brokencrown: { radiusInches: 1, label: "Locus of Despair" },
  eq_binoculars: { radiusInches: 16, label: "Binoculars" },
  eq_bannerofdesertwind: { radiusInches: 24, label: "Sandstorm" },
};

/* ============================================================================
 * 5. Main Compilation Pipeline
 * ========================================================================== */

function sortRecord(rec) {
  const sorted = {};
  for (const key of Object.keys(rec).sort()) {
    sorted[key] = rec[key];
  }
  return sorted;
}

function parseFirstNumber(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (Array.isArray(val) && val.length > 0 && typeof val[0] === "number") {
    return val[0];
  }
  if (typeof val === "string") {
    const m = val.match(/-?\d+/);
    if (m) return Number(m[0]);
  }
  return undefined;
}

function buildCatalog() {
  const constants = readJson(CONSTANTS_PATH);

  // Raw Reference Datasets
  const tcsFactions = readJson(path.join(TCS_DIR, "faction/faction.json"));
  const tcsFactionVariants = readJson(path.join(TCS_DIR, "faction/factionvariant.json"));
  const tcsFactionModels = readJson(path.join(TCS_DIR, "relationships/factionmodelrelationship.json"));
  const tcsModels = readJson(path.join(TCS_DIR, "units/model.json"));
  const tcsModelVariants = readJson(path.join(TCS_DIR, "units/modelvariant.json"));
  const tcsEquipment = readJson(path.join(TCS_DIR, "collectable/equipment.json"));
  const tcsAbilities = readJson(path.join(TCS_DIR, "units/ability.json"));
  const tcsUpgrades = readJson(path.join(TCS_DIR, "units/upgrade.json"));
  const tcsSkills = readJson(path.join(TCS_DIR, "skill/skill.json"));
  const tcsInjuries = readJson(path.join(TCS_DIR, "skill/injury.json"));
  const tcsKeywords = readJson(path.join(TCS_DIR, "general/keyword.json"));
  const tcsGlossary = readJson(path.join(TCS_DIR, "general/glossary.json"));

  const tcdFactions = readJson(path.join(TCD_DIR, "player/factions.json"));
  const tcdModels = readJson(path.join(TCD_DIR, "player/models.json"));
  const tcdEquipment = readJson(path.join(TCD_DIR, "player/equipment.json"));
  const tcdAddons = readJson(path.join(TCD_DIR, "player/addons.json"));
  const tcdUpgrades = readJson(path.join(TCD_DIR, "player/upgrades.json"));
  const tcdSkills = readJson(path.join(TCD_DIR, "general/skills.json"));
  const tcdInjuries = readJson(path.join(TCD_DIR, "general/injuries.json"));
  const tcdGlossary = readJson(path.join(TCD_DIR, "references/glossary.json"));

  const tcdAddonLookup = new Map(tcdAddons.map((a) => [a.id, a]));

  /* ------------------------------------------------------------------------
   * A. Factions
   * ---------------------------------------------------------------------- */
  const factions = {};
  for (const f of tcsFactions) {
    factions[f.id] = { id: f.id, name: stripMarkup(f.name) };
  }
  for (const fv of tcsFactionVariants) {
    factions[fv.id] = {
      id: fv.id,
      name: stripMarkup(fv.name),
      ...(fv.base_id ? { parentId: normalizeFactionId(fv.base_id) } : {}),
    };
  }
  for (const f of tcdFactions) {
    const normId = normalizeFactionId(f.id);
    if (normId && !factions[normId]) {
      factions[normId] = { id: normId, name: stripMarkup(f.name) };
    }
  }

  /* ------------------------------------------------------------------------
   * B. Keywords (kw_*) — Prefer patched TCD v1.0.2 glossary descriptions,
   *    supplemented by TCS keyword.json & glossary.json
   * ---------------------------------------------------------------------- */
  const keywords = {};
  for (const kw of [...tcsKeywords, ...tcsGlossary]) {
    const id = normalizeKeywordId(kw.id);
    if (!id) continue;
    keywords[id] = {
      id,
      name: stripMarkup(kw.name).toUpperCase(),
      rulesText: flattenDescription(kw.description),
    };
  }
  for (const gl of tcdGlossary) {
    const id = normalizeKeywordId(gl.id);
    if (!id) continue;
    const patchedText = flattenDescription(gl.description, tcdAddonLookup);
    const existing = keywords[id];
    keywords[id] = {
      id,
      name: existing?.name || stripMarkup(gl.name).toUpperCase(),
      rulesText: patchedText || existing?.rulesText || "",
    };
  }

  function resolveKeywordLabel(kwId) {
    const norm = normalizeKeywordId(kwId);
    if (keywords[norm]?.name) return keywords[norm].name;
    return stripMarkup(kwId.replace(/^(kw_|gl_)/, "").replace(/_/g, " ")).toUpperCase();
  }

  /* ------------------------------------------------------------------------
   * C. Abilities (ab_*) — Merge TCS ability.json + TCD addons.json + live v1.0 delta
   * ---------------------------------------------------------------------- */
  const abilities = {};
  for (const ab of tcdAddons) {
    if (!ab.id) continue;
    const aura = VERIFIED_ABILITY_AURAS[ab.id];
    abilities[ab.id] = {
      id: ab.id,
      name: stripMarkup(ab.name),
      rulesText: flattenDescription(ab.description, tcdAddonLookup),
      ...(aura ? { aura } : {}),
    };
  }
  for (const ab of tcsAbilities) {
    if (!ab.id) continue;
    const tcsText = flattenDescription(ab.description);
    const prev = abilities[ab.id];
    const aura = VERIFIED_ABILITY_AURAS[ab.id] ?? prev?.aura;
    abilities[ab.id] = {
      id: ab.id,
      name: stripMarkup(ab.name) || prev?.name || ab.id,
      rulesText: tcsText || prev?.rulesText || "",
      ...(aura ? { aura } : {}),
    };
  }

  // Live Trench Companion v1.0 delta abilities
  abilities.ab_totemic = {
    id: "ab_totemic",
    name: "Totemic",
    rulesText:
      'If a friendly model with the DEMONIC Keyword is Activated while it is within 1" of a friendly Desecrated Saint, place 1 SIN MARKER next to the friendly model before it carries out any Actions.',
    aura: VERIFIED_ABILITY_AURAS.ab_totemic,
  };
  const slothRulesText =
    abilities.ab_demonicaura_sloth?.rulesText ||
    'Enemy models within 8" of this Desecrated Saint treat Minor Hit results as Down results. The aura affects enemy models that normally treat Down results as a Minor Hit result (such as models wearing Machine Armour).';
  abilities.ab_demonicaura_sloth = {
    id: "ab_demonicaura_sloth",
    name: "Soporific Smog (Aura of Sloth)",
    rulesText: slothRulesText,
    aura: VERIFIED_ABILITY_AURAS.ab_demonicaura_sloth,
  };
  abilities.ab_soporificsmog = {
    id: "ab_soporificsmog",
    name: "Soporific Smog",
    rulesText: slothRulesText,
    aura: VERIFIED_ABILITY_AURAS.ab_soporificsmog,
  };
  const wrathRulesText =
    abilities.ab_demonicaura_wrath?.rulesText ||
    'Add +1 DICE to rolls for Melee Attacks and the Risky Success Roll for taking a Dash ACTION for friendly models that are within 8" of this Desecrated Saint (including the Desecrated Saint themselves).';
  abilities.ab_demonicaura_wrath = {
    id: "ab_demonicaura_wrath",
    name: "Seething Heat (Aura of Wrath)",
    rulesText: wrathRulesText,
    aura: VERIFIED_ABILITY_AURAS.ab_demonicaura_wrath,
  };
  abilities.ab_seethingheat = {
    id: "ab_seethingheat",
    name: "Seething Heat",
    rulesText: wrathRulesText,
    aura: VERIFIED_ABILITY_AURAS.ab_seethingheat,
  };
  if (!abilities.ab_beaconofcorruption) {
    abilities.ab_beaconofcorruption = {
      id: "ab_beaconofcorruption",
      name: "Beacon of Corruption",
      rulesText:
        "When this model is Activated, place 1 SIN MARKER next to it before it carries out any Actions.",
    };
  }

  /* ------------------------------------------------------------------------
   * D. Upgrades (up_*)
   * ---------------------------------------------------------------------- */
  const upgrades = {};
  for (const up of tcdUpgrades) {
    if (!up.id) continue;
    const aura = VERIFIED_UPGRADE_AURAS[up.id];
    upgrades[up.id] = {
      id: up.id,
      name: stripMarkup(up.name),
      rulesText: flattenDescription(up.description, tcdAddonLookup),
      ...(aura ? { aura } : {}),
    };
  }
  for (const up of tcsUpgrades) {
    if (!up.id) continue;
    const prev = upgrades[up.id];
    const tcsText = flattenDescription(up.description);
    const aura = VERIFIED_UPGRADE_AURAS[up.id] ?? prev?.aura;
    upgrades[up.id] = {
      id: up.id,
      name: stripMarkup(up.name) || prev?.name || up.id,
      rulesText: tcsText || prev?.rulesText || "",
      ...(aura ? { aura } : {}),
    };
  }

  /* ------------------------------------------------------------------------
   * E. Advancements / Skills (sk_*, es_*) & Injuries (in_*)
   * ---------------------------------------------------------------------- */
  const advancements = {};
  for (const sk of tcdSkills) {
    if (!sk.id) continue;
    advancements[sk.id] = {
      id: sk.id,
      name: stripMarkup(sk.name),
      rulesText: flattenDescription(sk.description, tcdAddonLookup),
    };
  }
  for (const sk of tcsSkills) {
    if (!sk.id) continue;
    const prev = advancements[sk.id];
    const tcsText = flattenDescription(sk.description);
    advancements[sk.id] = {
      id: sk.id,
      name: stripMarkup(sk.name) || prev?.name || sk.id,
      rulesText: tcsText || prev?.rulesText || "",
    };
  }

  const injuries = {};
  for (const inj of tcdInjuries) {
    const id = normalizeInjuryId(inj.id);
    if (!id) continue;
    injuries[id] = {
      id,
      name: stripMarkup(inj.name),
      rulesText: flattenDescription(inj.description, tcdAddonLookup),
    };
  }
  for (const inj of tcsInjuries) {
    const id = normalizeInjuryId(inj.id);
    if (!id) continue;
    const prev = injuries[id];
    const tcsText = flattenDescription(inj.description);
    injuries[id] = {
      id,
      name: stripMarkup(inj.name) || prev?.name || id,
      rulesText: tcsText || prev?.rulesText || "",
    };
  }

  /* ------------------------------------------------------------------------
   * F. Equipment (eq_*)
   * ---------------------------------------------------------------------- */
  const tcdEquipMap = new Map(tcdEquipment.map((e) => [e.id, e]));
  const equipment = {};

  function parseTcdRange(rawRange, category) {
    if (!rawRange || typeof rawRange !== "string") {
      return category === "melee" ? "melee" : null;
    }
    const trimmed = rawRange.trim();
    if (/^melee$/i.test(trimmed)) return "melee";
    const nums = [...trimmed.matchAll(/\d+/g)].map((m) => Number(m[0]));
    if (nums.length > 0) return Math.max(...nums);
    return category === "melee" ? "melee" : null;
  }

  // 1. Process TCS equipment (canonical Trench Companion IDs + official v1.0 distances/abilities)
  for (const eq of tcsEquipment) {
    if (!eq.id) continue;
    const tcdMatch = tcdEquipMap.get(eq.id);
    const category = (eq.category || tcdMatch?.category || "equipment").toLowerCase();

    // Handedness / equipType
    let equipType = null;
    const handsMelee = eq.stats?.hands_melee;
    const handsRanged = eq.stats?.hands_ranged;
    const hands = typeof handsRanged === "number" ? handsRanged : handsMelee;
    if (typeof hands === "number" && hands > 0) {
      equipType = `${hands}-Handed`;
    } else if (tcdMatch?.equip_type) {
      equipType = stripMarkup(tcdMatch.equip_type);
    }

    // Range
    let rangeInches = null;
    if (typeof eq.distance === "number" && eq.distance > 0) {
      rangeInches = eq.distance;
    } else if (category === "melee" || eq.stats?.melee) {
      rangeInches = "melee";
    } else if (tcdMatch?.range) {
      rangeInches = parseTcdRange(tcdMatch.range, category);
    }

    // Modifiers & keyword tags summary
    const modSet = new Set();
    if (equipType) modSet.add(equipType);
    if (Array.isArray(eq.modifiers)) {
      for (const m of eq.modifiers) {
        const cleaned = stripMarkup(m);
        if (cleaned) modSet.add(cleaned);
      }
    }
    const autoVal = eq.contextdata?.automatic_mod?.val?.[0];
    if (typeof autoVal === "number" && autoVal > 1) {
      modSet.add(`Automatic ${autoVal}`);
    }
    const flatInj = eq.contextdata?.injury_flat_mod?.modifiers?.[0];
    if (typeof flatInj === "number" && flatInj !== 0) {
      modSet.add(`${flatInj > 0 ? "+" : ""}${flatInj} Injury Mod`);
    }
    if (Array.isArray(eq.keywords)) {
      for (const kwId of eq.keywords) {
        if (kwId === "kw_held") continue;
        modSet.add(resolveKeywordLabel(kwId));
      }
    }
    if (Array.isArray(tcdMatch?.modifiers)) {
      for (const m of tcdMatch.modifiers) {
        const cleaned = stripMarkup(m);
        if (cleaned && !(autoVal && /^\d+\s*attacks?$/i.test(cleaned))) {
          modSet.add(cleaned);
        }
      }
    }

    const abilityIds = Array.isArray(eq.abilities)
      ? eq.abilities.filter((a) => typeof a === "string" && a.length > 0)
      : [];

    // Rules text: own TCS description -> linked ability texts -> TCD description fallback
    let rulesText = flattenDescription(eq.description);
    if (!rulesText && abilityIds.length > 0) {
      rulesText = abilityIds
        .map((aid) => {
          const ab = abilities[aid];
          if (!ab || !ab.rulesText) return "";
          return abilityIds.length > 1 ? `${ab.name}: ${ab.rulesText}` : ab.rulesText;
        })
        .filter(Boolean)
        .join(" ");
    }
    if (!rulesText && tcdMatch?.description) {
      rulesText = flattenDescription(tcdMatch.description, tcdAddonLookup);
    }

    // Aura: explicit equipment map or first aura-bearing linked ability
    let aura = VERIFIED_EQUIPMENT_AURAS[eq.id];
    if (!aura) {
      for (const aid of abilityIds) {
        if (abilities[aid]?.aura) {
          aura = abilities[aid].aura;
          break;
        }
      }
    }

    equipment[eq.id] = {
      id: eq.id,
      name: stripMarkup(eq.name),
      category,
      ...(equipType ? { equipType } : {}),
      rangeInches,
      modifiers: [...modSet],
      rulesText,
      ...(abilityIds.length > 0 ? { abilityIds } : {}),
      ...(aura ? { aura } : {}),
    };
  }

  // 2. Supplement with TCD-only equipment (e.g. v1.0.2 Warbands of Trench Crusade items)
  for (const eq of tcdEquipment) {
    if (!eq.id || equipment[eq.id]) continue;
    const category = (eq.category || "equipment").toLowerCase();
    const equipType = eq.equip_type ? stripMarkup(eq.equip_type) : null;
    const rangeInches = parseTcdRange(eq.range, category);

    const modSet = new Set();
    if (equipType) modSet.add(equipType);
    if (Array.isArray(eq.tags)) {
      for (const t of eq.tags) {
        if (t?.tag_name && t.tag_name !== "desc_type") {
          modSet.add(stripMarkup(t.tag_name).toUpperCase());
        }
      }
    }
    if (Array.isArray(eq.modifiers)) {
      for (const m of eq.modifiers) {
        const cleaned = stripMarkup(m);
        if (cleaned) modSet.add(cleaned);
      }
    }

    const aura = VERIFIED_EQUIPMENT_AURAS[eq.id];
    equipment[eq.id] = {
      id: eq.id,
      name: stripMarkup(eq.name),
      category,
      ...(equipType ? { equipType } : {}),
      rangeInches,
      modifiers: [...modSet],
      rulesText: flattenDescription(eq.description, tcdAddonLookup),
      ...(aura ? { aura } : {}),
    };
  }

  /* ------------------------------------------------------------------------
   * G. Models (md_*)
   * ---------------------------------------------------------------------- */
  const modelFactionMap = new Map();
  for (const rel of tcsFactionModels) {
    if (!rel.model_id || !Array.isArray(rel.faction_id) || rel.faction_id.length === 0) {
      continue;
    }
    // Prefer a base faction ID (without _fv_/_fc_ subfaction suffix) when available
    const baseFaction = rel.faction_id.find((fid) => !fid.includes("_fv_") && !fid.includes("_fc_"));
    const chosen = normalizeFactionId(baseFaction ?? rel.faction_id[0]);
    if (chosen && !modelFactionMap.has(rel.model_id)) {
      modelFactionMap.set(rel.model_id, chosen);
    }
  }

  const tcsBaseModelMap = new Map(tcsModels.map((m) => [m.id, m]));
  const models = {};
  const unmappedModelIds = [];

  function resolveVerifiedModelBase(modelId, modelName, rawBaseArr) {
    if (VERIFIED_BASE_OVERRIDES[modelId]) {
      return VERIFIED_BASE_OVERRIDES[modelId];
    }
    const parsed = parseRawBaseArray(rawBaseArr);
    if (parsed) {
      return parsed;
    }
    const fallback = inferFallbackBase(modelId, modelName);
    if (!fallback.mapped) {
      unmappedModelIds.push(modelId);
      console.warn(`[WARN] Unmapped model base for "${modelId}" (${modelName}); defaulting to 32mm round.`);
    }
    return fallback.base;
  }

  function resolveVerifiedSilhouette(modelId, parentBaseId, base) {
    if (typeof VERIFIED_SILHOUETTE_INCHES[modelId] === "number") {
      return VERIFIED_SILHOUETTE_INCHES[modelId];
    }
    if (
      parentBaseId &&
      typeof VERIFIED_SILHOUETTE_INCHES[parentBaseId] === "number" &&
      models[parentBaseId] &&
      JSON.stringify(models[parentBaseId].base) === JSON.stringify(base)
    ) {
      return VERIFIED_SILHOUETTE_INCHES[parentBaseId];
    }
    return undefined;
  }

  // 1. TCS base models
  for (const m of tcsModels) {
    if (!m.id) continue;
    const name = stripMarkup(m.name);
    const base = resolveVerifiedModelBase(m.id, name, m.stats?.base);
    const silhouetteHeight = resolveVerifiedSilhouette(m.id, null, base);
    const defaultMove = parseFirstNumber(m.stats?.movement);
    const kwIds = Array.isArray(m.keywords) ? m.keywords : [];
    const fly =
      VERIFIED_FLY_OVERRIDES.has(m.id) ||
      m.stats?.movetype === 1 ||
      kwIds.includes("kw_flying");
    const rangedDice = typeof m.stats?.ranged === "number" ? m.stats.ranged : null;
    const meleeDice = typeof m.stats?.melee === "number" ? m.stats.melee : null;
    const armour = typeof m.stats?.armour === "number" ? m.stats.armour : 0;
    const kwLabels = [...new Set(kwIds.map(resolveKeywordLabel))];
    if (fly && !kwLabels.includes("FLYING")) kwLabels.push("FLYING");
    const abilityIds = Array.isArray(m.abilities)
      ? [...new Set(m.abilities.filter((a) => typeof a === "string"))]
      : [];
    if (m.id === "md_desecratedsaint" && !abilityIds.includes("ab_totemic")) {
      abilityIds.unshift("ab_totemic");
    }
    if (m.id === "md_matagothag") {
      for (const reqAb of ["ab_frenziedfollowers", "ab_cadreofflesh"]) {
        if (!abilityIds.includes(reqAb)) abilityIds.push(reqAb);
      }
    }

    const factionId = modelFactionMap.get(m.id);
    models[m.id] = {
      id: m.id,
      name,
      ...(factionId ? { factionId } : {}),
      base,
      ...(typeof silhouetteHeight === "number" ? { silhouetteHeight } : {}),
      ...(typeof defaultMove === "number" ? { defaultMove } : {}),
      ...(fly ? { fly: true } : {}),
      rangedDice,
      meleeDice,
      armour,
      ...(kwLabels.length > 0 ? { keywords: kwLabels } : {}),
      ...(abilityIds.length > 0 ? { abilityIds } : {}),
    };
  }

  // 2. TCS model variants (inheriting from base_id)
  for (const v of tcsModelVariants) {
    if (!v.id) continue;
    const parent = tcsBaseModelMap.get(v.base_id);
    const mergedStats = { ...(parent?.stats ?? {}), ...(v.stats ?? {}) };
    const name = stripMarkup(v.name || parent?.name || v.id);
    const base = resolveVerifiedModelBase(v.id, name, mergedStats.base);
    const silhouetteHeight = resolveVerifiedSilhouette(v.id, v.base_id, base);
    const defaultMove = parseFirstNumber(mergedStats.movement);

    const cutKw = new Set(Array.isArray(v.cut_keywords) ? v.cut_keywords : []);
    const kwIds = [
      ...((parent?.keywords ?? []).filter((k) => !cutKw.has(k))),
      ...(Array.isArray(v.keywords) ? v.keywords : []),
    ];
    const fly =
      VERIFIED_FLY_OVERRIDES.has(v.id) ||
      mergedStats.movetype === 1 ||
      kwIds.includes("kw_flying");
    const rangedDice = typeof mergedStats.ranged === "number" ? mergedStats.ranged : null;
    const meleeDice = typeof mergedStats.melee === "number" ? mergedStats.melee : null;
    const armour = typeof mergedStats.armour === "number" ? mergedStats.armour : 0;
    const kwLabels = [...new Set(kwIds.map(resolveKeywordLabel))];
    if (fly && !kwLabels.includes("FLYING")) kwLabels.push("FLYING");

    const cutAb = new Set(Array.isArray(v.cut_abilities) ? v.cut_abilities : []);
    const abilityIds = [
      ...new Set([
        ...((parent?.abilities ?? []).filter((a) => !cutAb.has(a))),
        ...(Array.isArray(v.new_abilities) ? v.new_abilities : []),
        ...(Array.isArray(v.abilities) ? v.abilities : []),
      ]),
    ];

    const factionId = modelFactionMap.get(v.id) ?? modelFactionMap.get(v.base_id);
    models[v.id] = {
      id: v.id,
      name,
      ...(factionId ? { factionId } : {}),
      base,
      ...(typeof silhouetteHeight === "number" ? { silhouetteHeight } : {}),
      ...(typeof defaultMove === "number" ? { defaultMove } : {}),
      ...(fly ? { fly: true } : {}),
      rangedDice,
      meleeDice,
      armour,
      ...(kwLabels.length > 0 ? { keywords: kwLabels } : {}),
      ...(abilityIds.length > 0 ? { abilityIds } : {}),
    };
  }

  // 3. TCD-only models (supplement models & alternate canonical IDs)
  for (const m of tcdModels) {
    if (!m.id || models[m.id]) continue;
    const name = stripMarkup(m.name);
    const base = resolveVerifiedModelBase(m.id, name, m.base);
    const silhouetteHeight = resolveVerifiedSilhouette(m.id, null, base);
    const defaultMove = parseFirstNumber(m.movement);

    const kwIds = Array.isArray(m.tags)
      ? m.tags
          .map((t) => (typeof t?.val === "string" && t.val ? t.val : t?.tag_name ? `kw_${t.tag_name}` : ""))
          .filter(Boolean)
      : [];
    const fly =
      VERIFIED_FLY_OVERRIDES.has(m.id) ||
      Boolean(m.eventtags?.flying) ||
      kwIds.some((k) => k.includes("flying"));
    const rangedNum = parseFirstNumber(m.ranged);
    const meleeNum = parseFirstNumber(m.melee);
    const armourNum = parseFirstNumber(m.armour);
    const kwLabels = [...new Set(kwIds.map(resolveKeywordLabel))];
    if (fly && !kwLabels.includes("FLYING")) kwLabels.push("FLYING");

    const abilityIds = Array.isArray(m.abilities)
      ? [
          ...new Set(
            m.abilities
              .filter((a) => getNodeDescType(a?.tags).descType === "addon" && typeof a?.content === "string")
              .map((a) => a.content.trim())
              .filter(Boolean)
          ),
        ]
      : [];
    if (m.id === "md_gregorigula" && abilityIds.length === 0 && models.md_gergorigula?.abilityIds) {
      abilityIds.push(...models.md_gergorigula.abilityIds);
    }

    const factionId = normalizeFactionId(m.faction_id);
    models[m.id] = {
      id: m.id,
      name,
      ...(factionId ? { factionId } : {}),
      base,
      ...(typeof silhouetteHeight === "number" ? { silhouetteHeight } : {}),
      ...(typeof defaultMove === "number" ? { defaultMove } : {}),
      ...(fly ? { fly: true } : {}),
      rangedDice: typeof rangedNum === "number" ? rangedNum : null,
      meleeDice: typeof meleeNum === "number" ? meleeNum : null,
      armour: typeof armourNum === "number" ? armourNum : 0,
      ...(kwLabels.length > 0 ? { keywords: kwLabels } : {}),
      ...(abilityIds.length > 0 ? { abilityIds } : {}),
    };
  }

  // 4. Live Trench Companion v1.0 sin-split Desecrated Saint IDs & canonical aliases
  const saintTemplate = models.md_desecratedsaint;
  const SAINT_SINS = [
    { sin: "sloth", title: "Sloth", auraAb: "ab_demonicaura_sloth" },
    { sin: "pride", title: "Pride", auraAb: "ab_demonicaura_pride" },
    { sin: "lust", title: "Lust", auraAb: "ab_demonicaura_lust" },
    { sin: "wrath", title: "Wrath", auraAb: "ab_demonicaura_wrath" },
    { sin: "envy", title: "Envy", auraAb: "ab_demonicaura_envy" },
    { sin: "gluttony", title: "Gluttony", auraAb: "ab_demonicaura_gluttony" },
    { sin: "greed", title: "Greed", auraAb: "ab_demonicaura_greed" },
  ];
  for (const { sin, title, auraAb } of SAINT_SINS) {
    const id = `md_desecratedsaint_${sin}`;
    const base = VERIFIED_BASE_OVERRIDES[id];
    const silhouetteHeight = VERIFIED_SILHOUETTE_INCHES[id];
    models[id] = {
      ...saintTemplate,
      id,
      name: `Desecrated Saint of ${title}`,
      factionId: "fc_courtofthesevenheadedserpent",
      base,
      ...(typeof silhouetteHeight === "number" ? { silhouetteHeight } : {}),
      abilityIds: ["ab_totemic", auraAb, "ab_annihilator"],
    };
  }

  // Ensure common canonical alias IDs exist when referenced directly
  if (!models.md_alchemist && models.md_jabireanalchemist) {
    models.md_alchemist = {
      ...models.md_jabireanalchemist,
      id: "md_alchemist",
      silhouetteHeight: VERIFIED_SILHOUETTE_INCHES.md_alchemist,
    };
  }
  if (!models.md_heavymechanisedinfantry && models.md_mechanisedheavyinfantry) {
    models.md_heavymechanisedinfantry = {
      ...models.md_mechanisedheavyinfantry,
      id: "md_heavymechanisedinfantry",
      silhouetteHeight: VERIFIED_SILHOUETTE_INCHES.md_heavymechanisedinfantry,
    };
  }

  const catalog = {
    rulesetId: constants.id,
    factions: sortRecord(factions),
    models: sortRecord(models),
    equipment: sortRecord(equipment),
    abilities: sortRecord(abilities),
    upgrades: sortRecord(upgrades),
    advancements: sortRecord(advancements),
    injuries: sortRecord(injuries),
    keywords: sortRecord(keywords),
  };

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(catalog, null, 2) + "\n", "utf8");

  const sizeKb = (fs.statSync(OUTPUT_PATH).size / 1024).toFixed(1);
  console.log(`[build:catalog] Wrote ${path.relative(ROOT_DIR, OUTPUT_PATH)} (${sizeKb} KB)`);
  console.log(
    `[build:catalog] Counts: factions=${Object.keys(catalog.factions).length}, ` +
      `models=${Object.keys(catalog.models).length}, ` +
      `equipment=${Object.keys(catalog.equipment).length}, ` +
      `abilities=${Object.keys(catalog.abilities).length}, ` +
      `upgrades=${Object.keys(catalog.upgrades).length}, ` +
      `advancements=${Object.keys(catalog.advancements).length}, ` +
      `injuries=${Object.keys(catalog.injuries).length}, ` +
      `keywords=${Object.keys(catalog.keywords).length}`
  );
  console.log(`[build:catalog] Unmapped model base fallbacks: ${unmappedModelIds.length}`);
  if (unmappedModelIds.length > 0) {
    process.exitCode = 1;
  }
}

buildCatalog();
