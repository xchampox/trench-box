import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { resolveEquipmentActionGrant } from "../src/rulesets/v1_0/specialActions.ts";

const CATALOG_PATH = path.resolve(
  process.cwd(),
  "src/rulesets/v1_0/catalog.json"
);

/**
 * Canonical pre-M6H.5 HEAD non-prose SHA-256 digest of `catalog.json`.
 * Computed by blanking only targeted prose string fields and normalizing the
 * two malformed recruitment-line equipment `.name` OCR currency placeholders
 * (`<GLORY>` -> `Glory`, `<DUCATS>` -> `Ducats`) on `eq_gloryitemscosting5gloryorless`
 * and `eq_trenchcompanionpurchasedwithducats`, then recursively sorting all
 * object keys and hashing the canonical UTF-8 JSON.
 */
const EXPECTED_NON_PROSE_SHA256 =
  "0c29faaa485d7d5fae72113a3742fdd0d564b8f7b4e5284b92cd3f30b4c0948f";

const EXPECTED_COLLECTION_COUNTS = {
  factions: 34,
  models: 117,
  equipment: 268,
  abilities: 186,
  upgrades: 77,
  advancements: 111,
  injuries: 22,
  keywords: 72,
} as const;

type AnyRecord = Record<string, any>;

function loadCatalog(): AnyRecord {
  const raw = fs.readFileSync(CATALOG_PATH, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(raw) as AnyRecord;
}

function stripProseForDigest(cat: AnyRecord): AnyRecord {
  const clone = structuredClone(cat);
  for (const ab of Object.values(clone.abilities ?? {}) as AnyRecord[]) {
    if (typeof ab.rulesText === "string") ab.rulesText = "";
  }
  for (const adv of Object.values(clone.advancements ?? {}) as AnyRecord[]) {
    if (typeof adv.rulesText === "string") adv.rulesText = "";
  }
  for (const [eid, eq] of Object.entries(clone.equipment ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    if (typeof eq.rulesText === "string") eq.rulesText = "";
    if (Array.isArray(eq.specialRules)) {
      eq.specialRules = eq.specialRules.map((s: unknown) =>
        typeof s === "string" ? "" : s
      );
    }
    if (
      (eid === "eq_gloryitemscosting5gloryorless" ||
        eid === "eq_trenchcompanionpurchasedwithducats") &&
      typeof eq.name === "string"
    ) {
      eq.name = eq.name
        .replace(/\s*<DUCATS>\s*\./g, " Ducats.")
        .replace(/<DUCATS>/g, "Ducats")
        .replace(/<GLORY>/g, "Glory");
    }
  }
  for (const fac of Object.values(clone.factions ?? {}) as AnyRecord[]) {
    if (Array.isArray(fac.specialRules)) {
      for (const sr of fac.specialRules as AnyRecord[]) {
        if (sr && typeof sr.rulesText === "string") sr.rulesText = "";
      }
    }
  }
  for (const inj of Object.values(clone.injuries ?? {}) as AnyRecord[]) {
    if (typeof inj.rulesText === "string") inj.rulesText = "";
  }
  for (const kw of Object.values(clone.keywords ?? {}) as AnyRecord[]) {
    if (typeof kw.rulesText === "string") kw.rulesText = "";
  }
  for (const up of Object.values(clone.upgrades ?? {}) as AnyRecord[]) {
    if (typeof up.rulesText === "string") up.rulesText = "";
    if (up.sinScaling && typeof up.sinScaling === "object") {
      for (const tier of Object.values(up.sinScaling) as AnyRecord[]) {
        if (tier && typeof tier.notes === "string") tier.notes = "";
      }
    }
  }
  return clone;
}

function canonicalize(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(canonicalize);
  if (val && typeof val === "object") {
    const out: AnyRecord = {};
    for (const k of Object.keys(val as AnyRecord).sort()) {
      out[k] = canonicalize((val as AnyRecord)[k]);
    }
    return out;
  }
  return val;
}

function collectAllProseEntries(
  cat: AnyRecord
): Array<{ loc: string; collection: string; text: string }> {
  const out: Array<{ loc: string; collection: string; text: string }> = [];
  for (const [id, a] of Object.entries(cat.abilities ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `abilities.${id}.rulesText`,
      collection: "abilities",
      text: String(a.rulesText ?? ""),
    });
  }
  for (const [id, a] of Object.entries(cat.advancements ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `advancements.${id}.rulesText`,
      collection: "advancements",
      text: String(a.rulesText ?? ""),
    });
  }
  for (const [id, i] of Object.entries(cat.injuries ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `injuries.${id}.rulesText`,
      collection: "injuries",
      text: String(i.rulesText ?? ""),
    });
  }
  for (const [id, k] of Object.entries(cat.keywords ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `keywords.${id}.rulesText`,
      collection: "keywords",
      text: String(k.rulesText ?? ""),
    });
  }
  for (const [id, u] of Object.entries(cat.upgrades ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `upgrades.${id}.rulesText`,
      collection: "upgrades",
      text: String(u.rulesText ?? ""),
    });
    if (u.sinScaling && typeof u.sinScaling === "object") {
      for (const [sk, tier] of Object.entries(u.sinScaling) as [
        string,
        AnyRecord,
      ][]) {
        if (typeof tier?.notes === "string") {
          out.push({
            loc: `upgrades.${id}.sinScaling.${sk}.notes`,
            collection: "upgrades",
            text: tier.notes,
          });
        }
      }
    }
  }
  for (const [id, e] of Object.entries(cat.equipment ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    out.push({
      loc: `equipment.${id}.rulesText`,
      collection: "equipment",
      text: String(e.rulesText ?? ""),
    });
    if (Array.isArray(e.specialRules)) {
      e.specialRules.forEach((sr: unknown, idx: number) => {
        out.push({
          loc: `equipment.${id}.specialRules[${idx}]`,
          collection: "equipment",
          text: String(sr ?? ""),
        });
      });
    }
  }
  for (const [fid, f] of Object.entries(cat.factions ?? {}) as [
    string,
    AnyRecord,
  ][]) {
    if (Array.isArray(f.specialRules)) {
      f.specialRules.forEach((sr: AnyRecord, idx: number) => {
        out.push({
          loc: `factions.${fid}.specialRules[${idx}].rulesText`,
          collection: "factions",
          text: String(sr?.rulesText ?? ""),
        });
      });
    }
  }
  return out;
}

describe("M6H.5 — catalog.json Flavor-Prose Trim, Mechanical Summary Hygiene & Non-Prose SHA-256 Lock", () => {
  const catalog = loadCatalog();
  const rawJson = JSON.stringify(catalog);

  it("1. matches exact pre-M6H.5 HEAD non-prose SHA-256 digest and exact collection counts", () => {
    for (const [col, expectedCount] of Object.entries(
      EXPECTED_COLLECTION_COUNTS
    )) {
      assert.equal(
        Object.keys(catalog[col] ?? {}).length,
        expectedCount,
        `Top-level collection '${col}' count must remain ${expectedCount}`
      );
    }

    assert.equal(
      catalog.equipment.eq_gloryitemscosting5gloryorless.name,
      "Glory Items costing 5 Glory or less."
    );
    assert.equal(
      catalog.equipment.eq_trenchcompanionpurchasedwithducats.name,
      "Trench Companion purchased with Ducats."
    );

    const canonical = JSON.stringify(
      canonicalize(stripProseForDigest(catalog))
    );
    const actualDigest = crypto
      .createHash("sha256")
      .update(canonical, "utf8")
      .digest("hex");

    assert.equal(
      actualDigest,
      EXPECTED_NON_PROSE_SHA256,
      "Non-prose structural SHA-256 digest must match pre-M6H.5 HEAD identically (0 IDs, names, costs, limits, stats, keywords, ranges, types, or modifiers altered)"
    );
  });

  it("2. enforces 0 verbatim lore lead-ins/epigraphs, 0 raw OCR tags, 0 artist initials, UTF-8 diacritics, and 350px Inspector length bounds", () => {
    const bannedLoreAndBookPhrases = [
      "Surah 14:18",
      "mightiest of their enemies",
      "ritual dance of these Dervishes",
      "dizzying heights of the Iron Wall",
      "hidden truths of the Universe",
      "based on that of a predatory bird",
      "painfully aware of its artificial existence",
      "student of Ibn Sina",
      "musculature of the Homunculus is reinforced",
      "size is increased into vast proportions",
      "alluring beauty or horrifying visage",
      "do not use their eyesight to aim",
      "knowledge of anatomy and physiology",
      "touched by a higher power",
      "famed warrior-hunters",
      "improbable tall tales",
      "mindless hunger of the Lord of Flies",
      "living tattoo or a rune",
      "specifically designed to overcome enemy shields",
      "festering famine and expulsive consumption",
      "loping cannibals",
      "sworn guardians of the House of Wisdom",
      "double-strength Sapper detachments",
      "trained to use Siege Jezzails in pairs",
      "personal bodyguards of the Sultan",
      "reinforce areas under severe pressure",
      "studied long and hard the sciences",
      "unbreakable bonds",
      "warriors of the Court are empowered",
      "criss-cross No Man's Land",
      "orders their warband to stop shooting",
      "hard as iron, which makes their fists",
    ];

    const lowerRaw = rawJson.toLowerCase();
    for (const phrase of bannedLoreAndBookPhrases) {
      assert.equal(
        lowerRaw.includes(phrase.toLowerCase()),
        false,
        `catalog.json must not contain verbatim lore phrase: "${phrase}"`
      );
    }

    assert.equal(
      /<DUCATS>|<GLORY>/i.test(rawJson),
      false,
      "catalog.json must contain 0 raw <DUCATS> or <GLORY> OCR placeholders"
    );
    assert.equal(
      rawJson.includes("▶"),
      false,
      "catalog.json must contain 0 raw PDF cross-reference arrows (▶)"
    );

    // UTF-8 diacritic preservation
    for (const token of [
      "Yüzbaşı",
      "Al-inbīq",
      "'Ilm al-Mīzān",
      "Anqā",
      "Fāris",
      "Éire",
      "M.U.R.A.D.",
      "Kaşık",
      "Güreş",
      "Mehterân",
      "Astrágaloi",
    ]) {
      assert.ok(
        rawJson.includes(token),
        `catalog.json must preserve UTF-8 diacritic token "${token}"`
      );
    }

    const proseEntries = collectAllProseEntries(catalog);
    const trailingArtistRx = /(?:^|\s)(?:MF|MG|MK|MM|VP|LM|MH|JB|TE|JR|E)\s*$/;
    const secondPersonBookRx =
      /\b(?:if you do so|if they do so|if it does so|you must take a|say that the)\b/i;

    const maxLenByCollection: Record<string, number> = {
      abilities: 450,
      upgrades: 420,
      keywords: 400,
      advancements: 220,
      injuries: 220,
      equipment: 600,
      factions: 900,
    };

    for (const entry of proseEntries) {
      assert.equal(
        trailingArtistRx.test(entry.text),
        false,
        `Standalone trailing PDF artist-initial artifact found in ${entry.loc}: "${entry.text}"`
      );
      assert.equal(
        secondPersonBookRx.test(entry.text),
        false,
        `Verbatim second-person rulebook phrasing found in ${entry.loc}: "${entry.text.slice(0, 120)}"`
      );
      assert.equal(
        /\bAI\b/.test(entry.text),
        false,
        `Prose must never contain standalone "AI" label (${entry.loc})`
      );

      const cap = maxLenByCollection[entry.collection];
      assert.ok(
        entry.text.length <= cap,
        `${entry.loc} length ${entry.text.length} exceeds concise 350px Inspector summary bound (${cap})`
      );
    }
  });

  it("3. preserves critical mechanical clauses across factions and Gear <-> Action provenance", () => {
    const mubarizun = String(catalog.abilities.ab_mubarizun?.rulesText ?? "");
    assert.ok(
      mubarizun.includes("+1 INJURY DICE") && mubarizun.includes("TOUGH")
    );

    const whirling = String(
      catalog.abilities.ab_whirlingdervishes?.rulesText ?? ""
    );
    assert.ok(
      whirling.includes("-1 DICE") && /Ranged Attack/i.test(whirling)
    );

    const ironWallMarks = String(
      catalog.abilities.rl_marksmanshipoftheironwall?.rulesText ?? ""
    );
    assert.ok(
      ironWallMarks.includes("+2 DICE") &&
        ironWallMarks.includes("+1 DICE") &&
        ironWallMarks.includes("Elevated Position")
    );

    const houseSecrets = (
      catalog.factions.fc_ironsultanate_fv_houseofwisdom?.specialRules ?? []
    ).find((r: AnyRecord) => r.name === "Secrets of the House of Wisdom");
    const secretsText = String(houseSecrets?.rulesText ?? "");
    assert.ok(
      secretsText.includes("Philosophy, Poetry and Theology") &&
        secretsText.includes("NEGATE FEAR") &&
        secretsText.includes("+1 DICE") &&
        secretsText.includes("Morale") &&
        secretsText.includes("Shaken") &&
        secretsText.includes("fleeing") &&
        secretsText.includes("School of Medicine") &&
        secretsText.includes("Cartography & Geometry") &&
        secretsText.includes("Secrets of Takwin") &&
        secretsText.includes("Chemistry & Alchemy")
    );

    const hawkEyes = String(
      catalog.upgrades.up_alchemicalformulae_hawkeyes?.rulesText ?? ""
    );
    assert.ok(
      hawkEyes.includes("+1 DICE") &&
        hawkEyes.includes("Hypnotic Eyes") &&
        hawkEyes.includes("Two Heads")
    );

    const sealOfSolomon = String(
      catalog.upgrades.up_alchemicalformulae_sealofsolomon?.rulesText ?? ""
    );
    assert.ok(
      sealOfSolomon.includes("Takwin Homunculus") &&
        sealOfSolomon.includes("Equipment") &&
        sealOfSolomon.includes("Iron Sultanate Armoury")
    );

    const desertBanner = String(
      catalog.equipment.eq_bannerofdesertwind?.rulesText ?? ""
    );
    assert.ok(
      desertBanner.includes("Sandstorm") &&
        desertBanner.includes('12"') &&
        desertBanner.includes('-1"') &&
        desertBanner.includes("Down")
    );

    const murad = String(catalog.equipment.eq_muradbombard?.rulesText ?? "");
    assert.ok(
      murad.includes("Echoing Blast") &&
        murad.includes("DEADLY") &&
        murad.includes('BLAST 3"') &&
        murad.includes("Down") &&
        /no Injury Roll/i.test(murad)
    );

    const alchArmour = String(
      catalog.equipment.eq_alchemistarmour?.rulesText ?? ""
    );
    assert.ok(
      alchArmour.includes("FIRE") &&
        alchArmour.includes("GAS") &&
        alchArmour.includes("-1 INJURY DICE") &&
        alchArmour.includes("IGNORE ARMOUR")
    );

    const engArmour = String(
      catalog.equipment.eq_engineerbodyarmour?.rulesText ?? ""
    );
    assert.ok(
      engArmour.includes("SHRAPNEL") &&
        engArmour.includes("-1 INJURY DICE") &&
        engArmour.includes("IGNORE ARMOUR")
    );

    const inferno = String(
      catalog.upgrades.up_goetic_burninginferno?.rulesText ?? ""
    );
    assert.ok(
      /Cast Spell ACTION/i.test(inferno) &&
        inferno.includes('36"') &&
        inferno.includes('BLAST 1"') &&
        inferno.includes('BLAST 2"') &&
        inferno.includes('BLAST 3"') &&
        inferno.includes("ARMOUR PIERCING") &&
        inferno.includes("FIRE") &&
        inferno.includes("SCATTER") &&
        inferno.includes("IGNORE ARMOUR")
    );

    const shroudUp = String(catalog.upgrades.up_shroudofbalak?.rulesText ?? "");
    const shroudEq = String(catalog.equipment.eq_shroudofbalak?.rulesText ?? "");
    for (const txt of [shroudUp, shroudEq]) {
      assert.ok(
        txt.includes("Dash") &&
          /Cast Spell ACTION/i.test(txt) &&
          /same/i.test(txt)
      );
    }

    const parasite = String(catalog.abilities.ab_parasitehost?.rulesText ?? "");
    assert.ok(
      parasite.includes("Melee Attack") &&
        parasite.includes("BLOOD") &&
        parasite.includes("INFECTION") &&
        /remove/i.test(parasite)
    );

    // Gear <-> Action provenance via resolveEquipmentActionGrant
    const alInbiq = catalog.equipment.eq_alinbqkit;
    assert.equal(
      resolveEquipmentActionGrant(alInbiq.id, alInbiq.name)?.actionId,
      "ilm_al_mizan"
    );
    const medikit = catalog.equipment.eq_medikit;
    assert.equal(
      resolveEquipmentActionGrant(medikit.id, medikit.name)?.actionId,
      "treat"
    );
    const torture = catalog.equipment.eq_tortureinstrument;
    assert.equal(
      resolveEquipmentActionGrant(torture.id, torture.name)?.actionId,
      "torture"
    );
    const maridShovel = catalog.equipment.eq_maridshovel;
    assert.equal(
      resolveEquipmentActionGrant(maridShovel.id, maridShovel.name)?.tone,
      "cover"
    );
    const pistonLegs = catalog.equipment.eq_pistonlegs;
    assert.equal(
      resolveEquipmentActionGrant(pistonLegs.id, pistonLegs.name)?.actionId,
      "grind_to_dust"
    );
    const diesel = catalog.equipment.eq_holydieselengine;
    assert.equal(
      resolveEquipmentActionGrant(diesel.id, diesel.name)?.actionId,
      "holy_diesel_boost"
    );
  });
});
